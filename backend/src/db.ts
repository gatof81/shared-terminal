/**
 * db.ts — the backend's database: one local SQLite file (`DB_PATH`).
 *
 * The connection lives in a worker thread (dbWorker.ts): one connection, one
 * statement at a time, in the order the calls were made. This side normalises
 * the parameters, bounds the queue and tells a statement that was not applied
 * from one whose outcome is unknown.
 *
 * The backend process never opens the database, its `-wal` or its `-shm`
 * through `fs` — `stat` only. Closing ANY descriptor of those files drops
 * every POSIX lock SQLite holds on them in the whole process (#865, T0).
 */

import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { logger } from "./logger.js";

interface DbQueryResult<T = Record<string, unknown>> {
	results: T[];
	success: boolean;
	meta: { changes: number; duration: number; last_row_id: number };
}

// Process-local counter of every `dbQuery` call, surfaced via
// `GET /api/admin/stats` (#241). Resets on every backend restart. Bumped at
// the top of `dbQuery` so failed calls are counted too. A fresh boot starts
// above zero: `migrateDb()` runs its ledger check before the first request.
let dbCallsSinceBoot = 0;

/** Read-only counter accessor for the admin stats endpoint. */
export function getDbCallsSinceBoot(): number {
	return dbCallsSinceBoot;
}

/** Test seam: reset the counter so cases don't bleed into each
 *  other. Production code never calls this. */
export function __resetDbCallsForTests(): void {
	dbCallsSinceBoot = 0;
}

// ── Errors ──────────────────────────────────────────────────────────────────

/** What SQLite said, when it was SQLite. */
interface SqliteErrorInfo {
	code?: string;
	errcode?: number;
}

/**
 * The statement was NOT applied: SQLite refused it, or it never reached
 * SQLite. Every other error from `dbQuery` leaves it unknown whether the
 * statement ran — callers whose correctness depends on that distinction must
 * treat those as ambiguous.
 */
export class DbStatementError extends Error {
	readonly code?: string;
	readonly errcode?: number;
	constructor(message: string, info: SqliteErrorInfo = {}) {
		super(message);
		this.name = "DbStatementError";
		this.code = info.code;
		this.errcode = info.errcode;
	}
}

// SQL text only — never params, which can carry decrypted secret values on
// the session_configs paths.
function outcomeUnknown(why: string, sql: string, info: SqliteErrorInfo = {}): Error {
	return Object.assign(new Error(`database: outcome unknown (${why}) for: ${sql.slice(0, 120)}`), {
		code: info.code,
		errcode: info.errcode,
	});
}

// ── Engine ──────────────────────────────────────────────────────────────────

/**
 * SQLite up to 3.51.2 can corrupt a WAL database that two connections
 * checkpoint at once (sqlite.org/wal.html §11). 3.53.0 rather than 3.51.3:
 * 3.52.0 predates that fix in the calendar and was withdrawn.
 */
const MIN_SQLITE = [3, 53, 0];

/** Throws unless this Node's SQLite is one the backend may run on. */
export function assertEngine(
	version = process.versions.sqlite,
	hasBackup = typeof (createRequire(__filename)("node:sqlite") as { backup?: unknown }).backup ===
		"function",
): void {
	const v = (version ?? "").split(".").map(Number);
	const diff = MIN_SQLITE.map((n, i) => (v[i] ?? 0) - n).find((d) => d !== 0) ?? 0;
	if (!(diff >= 0))
		throw new Error(`SQLite ${version ?? "?"} is too old: ${MIN_SQLITE.join(".")} or later`);
	if (!hasBackup) throw new Error("this Node's node:sqlite has no backup()");
}

// ── Worker connection ───────────────────────────────────────────────────────

/** Calls sent and not answered; past it a call is refused before being sent. */
const MAX_PENDING = 1000;
/** No answer for this long, with calls waiting: the worker is stuck. */
const STALL_MS = 30_000;
const STALL_TICKS = 5;
const WAL_WARN_BYTES = 64 * 1024 * 1024;
const WAL_CHECK_MS = 60_000;

interface Answer {
	id: number;
	results?: unknown[];
	meta?: DbQueryResult["meta"];
	error?: SqliteErrorInfo & { message: string; notApplied: boolean; fatal: boolean };
	closed?: true;
	note?: string | null;
}
interface Pending {
	sql: string;
	resolve: (a: Answer) => void;
	reject: (err: Error) => void;
}
interface Connection {
	path: string;
	worker: Worker;
	pending: Map<number, Pending>;
	nextId: number;
	watch: NodeJS.Timeout | null;
	walTimer: NodeJS.Timeout;
	stallMs: number;
	/** Ticks since the last answer, while a call waits. */
	quietTicks: number;
}

let conn: Connection | null = null;
let opening: Promise<Connection> | null = null;
/** Why nothing is accepted any more (closed, or the worker failed); null = open on demand. */
let refused: string | null = null;

/**
 * The end of the process after a failure that leaves outcomes unknown: Docker
 * restarts it and the existing recovery settles them. `stuck`: abort, because
 * `process.exit()` waits for the worker and one inside a SQLite call never
 * ends; a signal to itself would be ignored, this process being PID 1.
 */
let die = (stuck: boolean): void => {
	if (stuck) process.abort();
	process.exit(1);
};

/** Test seam: what happens instead of ending the process. */
export function __setDieForTests(fn: (stuck: boolean) => void): void {
	die = fn;
}

/** Test seam: the live worker. */
export function __workerForTests(): Worker | null {
	return conn?.worker ?? null;
}

// dist has the .js; under tsx and vitest only the .ts exists.
function workerFile(): string {
	const js = join(__dirname, "dbWorker.js");
	return existsSync(js) ? js : join(__dirname, "dbWorker.ts");
}

export interface OpenOptions {
	/** Defaults to `DB_PATH`. */
	path?: string;
	/** Create the file; refused if it (or a `-wal`/`-shm` of it) exists. Only `db:init` and the tests. */
	create?: boolean;
	stallMs?: number;
}

/**
 * Open the database. A missing file is an error and nothing is created; the
 * server calls this first at boot, a CLI may leave it to its first `dbQuery`.
 */
export function openDb(opts: OpenOptions = {}): Promise<void> {
	refused = null;
	opening ??= connect(opts).then(
		(c) => {
			conn = c;
			return c;
		},
		(err: unknown) => {
			opening = null;
			throw err;
		},
	);
	return opening.then(() => undefined);
}

async function connect(opts: OpenOptions): Promise<Connection> {
	const path = opts.path ?? process.env.DB_PATH ?? "";
	if (!isAbsolute(path)) throw new Error("DB_PATH must be set to the database's absolute path");
	assertEngine();
	const create = opts.create === true;
	if (create)
		for (const f of [path, `${path}-wal`, `${path}-shm`])
			if (existsSync(f)) throw new Error(`${f} already exists: nothing was created`);
	const url = pathToFileURL(path);
	url.searchParams.set("mode", create ? "rwc" : "rw");
	const worker = new Worker(workerFile(), { workerData: { url: url.href, create } });
	await new Promise<void>((resolve, reject) => {
		const ended = () => reject(new Error("the database worker ended while opening"));
		worker.once("error", reject);
		worker.once("exit", ended);
		worker.once("message", (m: { ready?: true; openError?: string }) => {
			// One by one: removeAllListeners() would also take the Worker's own.
			worker.off("error", reject);
			worker.off("exit", ended);
			if (m.ready) resolve();
			else reject(new Error(`cannot open ${path}: ${m.openError ?? "?"}`));
		});
	});
	const c: Connection = {
		path,
		worker,
		pending: new Map(),
		nextId: 1,
		watch: null,
		walTimer: setInterval(() => void checkWal(c), WAL_CHECK_MS).unref(),
		stallMs: opts.stallMs ?? STALL_MS,
		quietTicks: 0,
	};
	worker.on("message", (a: Answer) => onAnswer(c, a));
	worker.on("messageerror", (err) => broken(c, `unreadable answer: ${err.message}`, false));
	worker.on("error", (err) => broken(c, `worker error: ${(err as Error).message}`, false));
	worker.on("exit", (code) => broken(c, `worker ended (${code})`, false));
	// Referenced only while a call waits, so a CLI ends by itself.
	worker.unref();
	logger.info(`[db] ${path} open (SQLite ${process.versions.sqlite})`);
	return c;
}

/**
 * Stop accepting calls, answer every one already sent, checkpoint and close.
 * Nothing is accepted afterwards.
 */
export async function closeDb(): Promise<void> {
	refused = "the database is closed";
	const o = opening;
	opening = null;
	const c = await o?.catch(() => null);
	if (!c || conn !== c) return;
	const exited = new Promise((ok) => c.worker.once("exit", ok));
	const a = await send(c, "(close)", { close: true });
	c.worker.ref();
	if (a.note) logger.warn(`[db] close: ${a.note}`);
	await exited;
}

/** This connection is over: nothing it still emits counts. */
function release(c: Connection): void {
	clearInterval(c.walTimer);
	if (c.watch) clearInterval(c.watch);
	if (conn === c) {
		conn = null;
		opening = null;
	}
}

function send(c: Connection, sql: string, body: object): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const id = c.nextId++;
		c.pending.set(id, { sql, resolve, reject });
		if (c.pending.size === 1) {
			c.worker.ref();
			watchAnswers(c);
		}
		c.worker.postMessage({ id, ...body });
	});
}

/**
 * Counted in ticks, not by the clock: after this thread (or the whole VM) was
 * paused, an interval fires once, so the answers waiting in the port are read
 * before the next tick.
 */
function watchAnswers(c: Connection): void {
	c.quietTicks = 0;
	c.watch = setInterval(() => {
		if (++c.quietTicks >= STALL_TICKS) broken(c, `no answer in ${c.stallMs} ms`, true);
	}, c.stallMs / STALL_TICKS);
}

function onAnswer(c: Connection, a: Answer): void {
	const p = c.pending.get(a.id);
	if (!p) return;
	c.pending.delete(a.id);
	c.quietTicks = 0;
	if (c.pending.size === 0) {
		if (c.watch) clearInterval(c.watch);
		c.watch = null;
		c.worker.unref();
	}
	// Now, not when closeDb() resumes: the thread's exit can be the next event.
	if (a.closed) release(c);
	const e = a.error;
	if (!e) p.resolve(a);
	else if (e.notApplied) p.reject(new DbStatementError(`database query failed: ${e.message}`, e));
	else {
		p.reject(outcomeUnknown(e.message, p.sql, e));
		if (e.fatal) broken(c, `${e.message} (errcode ${e.errcode ?? "?"})`, false);
	}
}

/** The worker is gone, stuck or must not run anything more: whatever was sent has an unknown outcome. */
function broken(c: Connection, why: string, stuck: boolean): void {
	if (conn !== c) return;
	refused = "the database worker failed";
	release(c);
	logger.error(
		`[db] ${why}: ${c.pending.size} more call(s) with an unknown outcome — ending the process`,
	);
	for (const p of c.pending.values()) p.reject(outcomeUnknown(why, p.sql));
	c.pending.clear();
	die(stuck);
}

// ── WAL size ────────────────────────────────────────────────────────────────

/** Bytes in the `-wal` file; null when there is none. */
export async function getWalBytes(): Promise<number | null> {
	if (!conn) return null;
	try {
		return (await stat(`${conn.path}-wal`)).size;
	} catch {
		return null;
	}
}

/** The main database file's size (`stat` only: never opened through `fs`), or null. */
export async function getDbFileBytes(): Promise<number | null> {
	if (!conn) return null;
	try {
		return (await stat(conn.path)).size;
	} catch {
		return null;
	}
}

// An automatic checkpoint that fails (disk full, I/O) tells nobody: the
// statement that triggered it succeeded. A WAL that keeps growing is the sign.
let walWarned = false;
async function checkWal(c: Connection): Promise<void> {
	if (conn !== c) return;
	const bytes = (await getWalBytes()) ?? 0;
	if (bytes > WAL_WARN_BYTES && !walWarned)
		logger.warn(
			`[db] the WAL is ${bytes} bytes (over ${WAL_WARN_BYTES}): checkpoints may be failing`,
		);
	walWarned = bytes > WAL_WARN_BYTES;
}

// ── Queries ─────────────────────────────────────────────────────────────────

/**
 * Parameters, in this one place: JSON (undefined ⇒ NULL). A boolean is refused
 * (no caller sends one). A number is bound as REAL, integers too, as every
 * row already stored was: an INTEGER column stores it as an integer, but a
 * TEXT one stores '5.0' and `7 / ?` is not an integer division (#865,
 * OPS-RESULT 2). U+0000 becomes the visible U+2400 (␀): node:sqlite cuts a
 * TEXT there when it reads it.
 * Refusing it would fail writes of text nobody controls — an agent's answer,
 * a command's output — and every parameter gets it, searches included.
 */
function normaliseParams(params: unknown[]): Array<string | number | null> {
	let values: unknown[];
	try {
		values = JSON.parse(JSON.stringify(params)) as unknown[];
	} catch (err) {
		throw new DbStatementError(`database query failed: parameters: ${(err as Error).message}`);
	}
	return values.map((v, i) => {
		if (typeof v === "string") return v.split("\0").join("␀");
		if (v === null || typeof v === "number") return v;
		throw new DbStatementError(`database query failed: parameter ${i + 1} is not a scalar`);
	});
}

/**
 * Execute a single SQL statement.
 * Returns the results array for SELECT, or meta for INSERT/UPDATE/DELETE.
 */
export async function dbQuery<T = Record<string, unknown>>(
	sql: string,
	params?: unknown[],
): Promise<DbQueryResult<T>> {
	dbCallsSinceBoot++;
	const bound = normaliseParams(params ?? []);
	if (!conn && !refused) {
		try {
			await openDb();
		} catch (err) {
			throw new DbStatementError(`database query failed: ${(err as Error).message}`);
		}
	}
	// Refused here = never sent = not applied.
	if (refused || !conn)
		throw new DbStatementError(`database query failed: ${refused ?? "not open"}`);
	if (conn.pending.size >= MAX_PENDING)
		throw new DbStatementError(`database query failed: ${MAX_PENDING} calls already waiting`);
	const a = await send(conn, sql, { sql, params: bound });
	return { results: (a.results ?? []) as T[], success: true, meta: a.meta! };
}

/** Execute multiple SQL statements (for migrations), one after the other, each on its own. */
export async function dbBatch(statements: string[]): Promise<void> {
	for (const sql of statements) {
		const trimmed = sql.trim();
		if (!trimmed) continue;
		await dbQuery(trimmed);
	}
}

// ── Migrations ──────────────────────────────────────────────────────────────
//
// #349 — versioned, ledger-tracked migrations. Earlier revisions replayed
// every statement on every boot (CREATE TABLE IF NOT EXISTS + try/catch'd
// ALTERs). That stayed correct only for as long as every statement was
// hand-audited to be idempotent, burned ~30 statements per boot, and
// couldn't distinguish "applied" from "not yet applied" for anything
// imperative. Each migration now runs once and is recorded in
// `schema_migrations`.
//
// Rules for authors:
//   - APPEND ONLY. Never renumber, reorder, or edit an entry that has
//     shipped — deployed ledgers already reference those versions.
//   - Versions 1–11 predate the ledger and MUST STAY IDEMPOTENT: a
//     pre-ledger deployment upgrading to this code already has the whole
//     schema in place but an EMPTY ledger, so every one of them re-runs
//     exactly once against the existing schema before being recorded.
//   - Keep NEW migrations idempotent too where feasible: `dbQuery` has no
//     transaction across calls, so a crash between apply() and the
//     ledger INSERT re-runs that migration on the next boot.
//
// The table/column design rationale comments live with the migration that
// introduced them — they are the durable documentation for the schema.

export interface Migration {
	version: number;
	description: string;
	apply: () => Promise<void>;
	/**
	 * Pre-existing columns this migration rewrites ON PURPOSE (a backfill).
	 * `db:migrate-check` keeps every other column of every row byte-identical
	 * and the row counts equal, but leaves these out of the hash and only
	 * reports how many rows changed. Undeclared, any change to existing data
	 * fails the release gate — which is the point: declaring is a decision.
	 */
	changes?: ReadonlyArray<{ table: string; column: string }>;
	/**
	 * New tables this migration FILLS from existing data on purpose — a
	 * derived index (v40's FTS5 table and its shadow tables), never data of
	 * its own. `db:migrate-check` lets exactly these start non-empty and
	 * reports their rows; every other new table must still be empty.
	 */
	derived?: readonly string[];
	/**
	 * Tables and columns this migration REMOVES on purpose (data of retired
	 * features, the owner's decision). `db:migrate-check` lets exactly these
	 * disappear and reports them; any other table or column that goes is still
	 * a failure — the net against an accidental loss stays.
	 */
	drops?: {
		tables?: readonly string[];
		columns?: Readonly<Record<string, readonly string[]>>;
	};
}

/** ALTER TABLE … ADD COLUMN, tolerating "already exists". SQLite has no
 *  ADD COLUMN IF NOT EXISTS, so the swallowed duplicate-column error IS
 *  the idempotency mechanism for the pre-ledger migrations (see rules
 *  above). Any other error propagates. */
async function addColumnIfMissing(table: string, columnDef: string): Promise<void> {
	try {
		await dbQuery(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`);
	} catch (err) {
		if (!/duplicate column name|already exists/i.test((err as Error).message)) {
			throw err;
		}
	}
}

/**
 * v51 (#412). Data of retired features nothing reads or writes: the P3a
 * agent directory (retired 2026-11-18) and the conversation capture
 * (2026-11-22). The order is the drop order (children first). Older backups
 * still carry them; a restore migrates them away at the next boot.
 */
export const RETIRED_TABLES = [
	"agent_bindings",
	"project_agent_creations",
	"project_agents",
	"conversation_user_meta",
	"claude_conversations",
] as const;
export const RETIRED_SESSION_COLUMNS = [
	"ingest_token_hash",
	"ingest_token_hash_suspended",
	"conversation_requested",
	"revocation_seq",
	"recreate_fence",
] as const;

/** Exported for tests (ledger bookkeeping asserts against the count).
 *  Order within the array is the application order for a fresh DB and
 *  mirrors the pre-ledger boot sequence exactly. */
export const MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		description:
			"baseline schema: users, sessions, invite_codes, sessions_port_mappings, templates, groups, observe log, session_configs",
		apply: async () => {
			await dbBatch([
				// `is_admin` (0/1) gates invite-mint and revoke (#50). The
				// bootstrap-register path INSERTs is_admin=1; every other account
				// defaults to 0. Auto-promotion of an existing earliest-created
				// user happens AFTER the dbBatch (see migration block below) so a
				// pre-existing single-user deploy doesn't get locked out of
				// minting after the column is added.
				`CREATE TABLE IF NOT EXISTS users (
		                        id          TEXT PRIMARY KEY,
		                        username    TEXT UNIQUE NOT NULL,
		                        password_hash TEXT NOT NULL,
		                        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
		                        is_admin    INTEGER NOT NULL DEFAULT 0
		                )`,
				// `sessions` must follow `users` — the FK on user_id references
				// users(id), and these statements run sequentially. Don't reorder
				// without also handling deferred-FK semantics.
				// FK on user_id (#20): foreign keys are enforced on every
				// connection, so this is load-bearing once user
				// deletion lands. ON DELETE CASCADE: deleting a user purges their
				// sessions atomically, no orphan rows. Pre-existing tables
				// (created before this migration) won't pick up the FK — SQLite
				// has no ADD CONSTRAINT, only table rebuild — so existing
				// deployments need a manual rebuild if they want enforcement on
				// rows that already exist. Documented as a known limitation in
				// the issue.
				`CREATE TABLE IF NOT EXISTS sessions (
		                        session_id      TEXT PRIMARY KEY,
		                        user_id         TEXT NOT NULL,
		                        name            TEXT NOT NULL,
		                        status          TEXT NOT NULL DEFAULT 'running',
		                        container_id    TEXT,
		                        container_name  TEXT NOT NULL,
		                        cols            INTEGER NOT NULL DEFAULT 120,
		                        rows            INTEGER NOT NULL DEFAULT 36,
		                        env_vars        TEXT NOT NULL DEFAULT '{}',
		                        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
		                        last_connected_at TEXT,
		                        bootstrap_log   TEXT,
		                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_sessions_user
		                        ON sessions(user_id, status)`,
				// Invite-only registration. The first user is allowed to register
				// without an invite (bootstrap); every subsequent register must
				// claim a row here. Atomic claim is enforced by an UPDATE …
				// WHERE used_at IS NULL with `meta.changes === 1` check, so two
				// concurrent registers can't redeem the same code. expires_at
				// bounds how long an unredeemed code stays valid (NULL = never).
				//
				// `code_hash` (SHA-256 hex of the plaintext) is stored at rest;
				// the plaintext is only returned to the minter once at creation
				// time and never persisted (#49). `code_prefix` is the first
				// 4 hex chars of the plaintext — leaks 16 bits but lets the
				// minter recognise their own codes in the list ("oh, the one
				// starting `ab12` is for bob"); 48 bits of secret remain.
				`CREATE TABLE IF NOT EXISTS invite_codes (
		                        code_hash   TEXT PRIMARY KEY,
		                        code_prefix TEXT NOT NULL,
		                        created_by  TEXT NOT NULL,
		                        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
		                        used_by     TEXT,
		                        used_at     TEXT,
		                        expires_at  TEXT
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_invite_codes_creator
		                        ON invite_codes(created_by)`,
				// Session configuration is 1:1 with `sessions.session_id` and is
				// bound at create time (see epic #184 / issue #185). Every column
				// is nullable so a bare `POST /api/sessions` with no config still
				// produces a valid sessions row without forcing a config row to
				// exist; today there's no FK from sessions → session_configs, only
				// the reverse, so a missing config row is the legitimate "no
				// config supplied" state. ON DELETE CASCADE on the FK keeps the
				// table garbage-free when a hard-delete drops the parent.
				//
				// Structured columns where the field has a defined scalar shape;
				// JSON columns for repeating sub-records (repos, ports, env vars)
				// because storing them relationally would require a child table
				// per shape and #184 deliberately defers that scope. Each child
				// issue (#186 env, #188 repos, #190 ports, #191 hooks, #194
				// resources) hardens validation when its UI lands.
				//
				// `bootstrapped_at` gates the one-shot postCreate hook (PR 185b):
				// NULL = not yet run; set to an ISO timestamp on success. The
				// runner uses an UPDATE … WHERE bootstrapped_at IS NULL with
				// `meta.changes === 1` to make the gate atomic across concurrent
				// `start()` calls (e.g. two browser tabs racing to revive a stopped
				// session). See PR 185b for the runner.
				//
				// IMPORTANT — `bootstrapped_at` MUST stay nullable with no
				// DEFAULT. If a `DEFAULT (datetime('now'))` were added (or `NOT
				// NULL` without an explicit insert column), every freshly-
				// persisted config row would land with `bootstrapped_at` already
				// set, the runner's `WHERE bootstrapped_at IS NULL` predicate
				// would never match, and the one-shot postCreate hook would
				// silently never fire — a data-loss-class silent failure for
				// users who expected their repo to be cloned / bootstrap to have
				// run. `created_at` directly below is the only column on this
				// table that legitimately uses `NOT NULL DEFAULT (datetime('now'))`.
				// `persistSessionConfig` deliberately omits `bootstrapped_at`
				// from its INSERT column list to preserve the NULL-on-create
				// invariant; `sessionConfig.test.ts` locks this with an explicit
				// SQL-shape assertion.
				// #190 PR 190b — runtime port mappings, distinct from the
				// declarative `session_configs.ports_json` config. The kernel
				// hands Docker a random ephemeral host port at `container.start()`
				// (we pass `-p 0:<container>`); we read it back via `inspect`
				// and persist it here so the dispatcher (190c) can answer
				// `Host: p<container>-<sessionId>.<base>` requests without
				// re-inspecting on every hit.
				//
				// Rebuilt on every container start (including reconcile() after
				// a backend restart — the host port is still bound by the
				// running container, we just need to re-discover the mapping).
				// ON DELETE CASCADE on the FK keeps the table garbage-free
				// when a hard-delete drops the parent. Composite primary key
				// (session_id, container_port) catches a duplicate container_port
				// at the DB layer if validation ever lets one through (the
				// schema's `superRefine` already rejects it at ingest, but
				// defence-in-depth is cheap here).
				`CREATE TABLE IF NOT EXISTS sessions_port_mappings (
		                        session_id      TEXT NOT NULL,
		                        container_port  INTEGER NOT NULL,
		                        host_port       INTEGER NOT NULL,
		                        is_public       INTEGER NOT NULL DEFAULT 0,
		                        PRIMARY KEY (session_id, container_port),
		                        FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_port_mappings_session
		                        ON sessions_port_mappings(session_id)`,
				// Templates: per-user reusable session-config presets. The
				// `config` column is a JSON blob with the same shape as
				// `session_configs` minus secret values — `secret`-typed env
				// entries collapse to `secret-slot` markers, and `auth.pat` /
				// `auth.ssh.privateKey` ciphertexts are dropped (only the
				// "isSet" intent is preserved). `Use template` flow re-prompts
				// for those values; the schema's existing `secret-slot`
				// rejection on `POST /sessions` (added in #186) is the
				// regression guard if a client misbehaves and submits a
				// template-shape config directly.
				//
				// `owner_user_id` has no FK to `users` because the listing
				// endpoint already filters on `owner_user_id`. A future user-deletion
				// path will need to drop owned templates explicitly (same
				// shape as `session_configs.session_id`'s lack-of-CASCADE in
				// the early sessions table).
				`CREATE TABLE IF NOT EXISTS templates (
		                        id              TEXT PRIMARY KEY,
		                        owner_user_id   TEXT NOT NULL,
		                        name            TEXT NOT NULL,
		                        description     TEXT,
		                        config          TEXT NOT NULL,
		                        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
		                        updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_templates_owner
		                        ON templates(owner_user_id)`,
				// User groups for the tech-lead role (#201). A group is an admin-
				// created collection of users with one designated "lead" who can
				// observe (read-only) the sessions of every member. The lead is
				// implicitly inserted into `user_group_members` on group create
				// so "sessions visible to user X" reduces to "X's own ∪ sessions
				// of any group where X is the lead" with a single JOIN.
				//
				// `lead_user_id` carries `ON DELETE RESTRICT` rather than
				// CASCADE: deleting a user who's still leading a group should
				// fail loudly at the DB layer so an admin has to reassign the
				// lead before the user can be removed — silent CASCADE would
				// leave the group leaderless (lead_user_id NULL would require
				// a nullable column we don't want) or orphaned. v1 has no
				// user-deletion API, so this is forward-looking defense.
				//
				// `user_group_members` rows CASCADE on either side: deleting a
				// group nukes its membership rows; deleting a user removes them
				// from every group they were in. Composite primary key catches
				// duplicate (group, user) at the DB layer (defence-in-depth
				// against a future racy add-member path).
				//
				// idx_group_members_user covers the lead-of-which-groups lookup
				// — `WHERE user_id = ?` in `assertCanObserve` (#201b). Without
				// it that becomes a table scan per auth check on the observe
				// path; same shape as the other per-user indexes in this file.
				`CREATE TABLE IF NOT EXISTS user_groups (
		                        id              TEXT PRIMARY KEY,
		                        name            TEXT NOT NULL,
		                        description     TEXT,
		                        lead_user_id    TEXT NOT NULL,
		                        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
		                        updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
		                        FOREIGN KEY (lead_user_id) REFERENCES users(id) ON DELETE RESTRICT
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_user_groups_lead
		                        ON user_groups(lead_user_id)`,
				`CREATE TABLE IF NOT EXISTS user_group_members (
		                        group_id        TEXT NOT NULL,
		                        user_id         TEXT NOT NULL,
		                        added_at        TEXT NOT NULL DEFAULT (datetime('now')),
		                        PRIMARY KEY (group_id, user_id),
		                        FOREIGN KEY (group_id) REFERENCES user_groups(id) ON DELETE CASCADE,
		                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_group_members_user
		                        ON user_group_members(user_id)`,
				// Observe-mode audit log (#201d). One row per WS observe-attach:
				// INSERT on attach open, UPDATE ended_at on close. The owner can
				// see who watched their session, admins / leads can see their
				// own observation history. Without this trail, the role would be
				// the kind of design that gets called out a year later when an
				// incident asks "who else was in this user's session?" Cost is
				// two statements per observe attach (INSERT open, UPDATE close)
				// + the index reads behind the two list endpoints.
				//
				// `owner_user_id` is DENORMALISED at insert time — not a FK.
				// Rationale: the owner is recoverable via `session_id → sessions.user_id`
				// at read time, but storing it here preserves audit fidelity if
				// the session row is later hard-deleted (CASCADE below) and
				// preserves it for forensic queries that JOIN on observer + owner
				// without re-resolving the session.
				//
				// `ON DELETE CASCADE` on `session_id` is the locked-in tradeoff
				// from the issue: hard-deleting a session purges its observe log
				// too. Favours operational tidiness over retention. If retention
				// matters for compliance, switch to `ON DELETE SET NULL` and add
				// a periodic purge; revisit only when a real requirement surfaces.
				//
				// `ON DELETE CASCADE` on `observer_user_id` is forward-looking
				// (v1 has no user-delete API). When that lands, a deleted user's
				// observation history vanishes with them — same shape as the
				// session FK above. The owner-side denormalised column is
				// deliberately unaffected: an observer who watched a session
				// owned by a since-deleted user still has their own log entry
				// preserved, with `owner_user_id` as a tombstone reference.
				//
				// Two indexes cover both list endpoints:
				//   - `idx_observe_log_session` powers `GET /api/sessions/:id/observe-log`
				//   - `idx_observe_log_observer` powers a forward-looking
				//     "history of sessions I've observed" view per observer.
				// `listAll` (admin cross-user) walks the table newest-first
				// without an index hit — fine at v1 scale; revisit if the log
				// grows past the hard cap.
				`CREATE TABLE IF NOT EXISTS session_observe_log (
		                        id                TEXT PRIMARY KEY,
		                        observer_user_id  TEXT NOT NULL,
		                        session_id        TEXT NOT NULL,
		                        owner_user_id     TEXT NOT NULL,
		                        started_at        TEXT NOT NULL DEFAULT (datetime('now')),
		                        ended_at          TEXT,
		                        FOREIGN KEY (observer_user_id) REFERENCES users(id) ON DELETE CASCADE,
		                        FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
		                )`,
				`CREATE INDEX IF NOT EXISTS idx_observe_log_session
		                        ON session_observe_log(session_id)`,
				`CREATE INDEX IF NOT EXISTS idx_observe_log_observer
		                        ON session_observe_log(observer_user_id)`,
				`CREATE TABLE IF NOT EXISTS session_configs (
		                        session_id              TEXT PRIMARY KEY,
		                        workspace_strategy      TEXT,
		                        cpu_limit               INTEGER,
		                        mem_limit               INTEGER,
		                        idle_ttl_seconds        INTEGER,
		                        post_create_cmd         TEXT,
		                        post_start_cmd          TEXT,
		                        repos_json              TEXT,
		                        ports_json              TEXT,
		                        allow_privileged_ports  INTEGER,
		                        env_vars_json           TEXT,
		                        auth_json               TEXT,
		                        git_identity_json       TEXT,
		                        dotfiles_json           TEXT,
		                        agent_seed_json         TEXT,
		                        write_env_file          INTEGER,
		                        bootstrapped_at         TEXT,
		                        created_at              TEXT NOT NULL DEFAULT (datetime('now')),
		                        FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
		                )`,
			]);
		},
	},
	{
		// ALTER for any table that pre-dates the expires_at column (e.g. a
		// dev DB that ran the original migration before this column
		// existed). CREATE TABLE in v1 already includes the column for
		// fresh deploys, so this is a no-op there.
		version: 2,
		description: "invite_codes.expires_at",
		apply: () => addColumnIfMissing("invite_codes", "expires_at TEXT"),
	},
	{
		// #50 — `is_admin` gates invite mint/revoke. The auto-promotion of
		// an existing earliest-created user is v10, kept AFTER the column
		// ALTERs (same relative order as the pre-ledger boot sequence) so
		// a pre-existing single-user deploy isn't locked out of minting.
		version: 3,
		description: "users.is_admin (#50)",
		apply: () => addColumnIfMissing("users", "is_admin INTEGER NOT NULL DEFAULT 0"),
	},
	{
		// #188 PR 188b — encrypted repo-clone credentials (PAT / SSH key +
		// known_hosts) on session_configs.
		version: 4,
		description: "session_configs.auth_json (#188)",
		apply: () => addColumnIfMissing("session_configs", "auth_json TEXT"),
	},
	{
		// #191 PR 191a — lifecycle-hook columns: gitIdentity / dotfiles /
		// agentSeed JSON blobs. The bootstrap stages that consume these
		// landed in 191b.
		version: 5,
		description: "session_configs lifecycle-hook columns (#191)",
		apply: async () => {
			for (const column of ["git_identity_json", "dotfiles_json", "agent_seed_json"] as const) {
				await addColumnIfMissing("session_configs", `${column} TEXT`);
			}
		},
	},
	{
		// #190 PR 190c — the dispatcher's auth gate, stored per-row
		// (rather than re-derived from `session_configs.ports_json` on
		// every request) so the dispatcher's hot path is one indexed point
		// read. Pre-existing rows default to 0 (auth required) — the
		// safest fallback for rows written before the column existed.
		version: 6,
		description: "sessions_port_mappings.is_public (#190)",
		apply: () =>
			addColumnIfMissing("sessions_port_mappings", "is_public INTEGER NOT NULL DEFAULT 0"),
	},
	{
		// #190 PR 190a — 0/1 toggle read at spawn to grant
		// CAP_NET_BIND_SERVICE. NULL on pre-existing rows rehydrates to
		// undefined, identical to the post-migration "off" state.
		version: 7,
		description: "session_configs.allow_privileged_ports (#190)",
		apply: () => addColumnIfMissing("session_configs", "allow_privileged_ports INTEGER"),
	},
	{
		// #274 — captures the last bootstrap pipeline output so the user
		// can inspect a failed session after the WS modal closes. Lives on
		// `sessions` (not `session_configs`) because bare-create sessions
		// with no config row still benefit from capturing postCreate
		// output.
		version: 8,
		description: "sessions.bootstrap_log (#274)",
		apply: () => addColumnIfMissing("sessions", "bootstrap_log TEXT"),
	},
	{
		// #277 — when 1, the bootstrap stage materialises a `.env` file in
		// the container workspace from config.envVars. Default NULL = off.
		version: 9,
		description: "session_configs.write_env_file (#277)",
		apply: () => addColumnIfMissing("session_configs", "write_env_file INTEGER"),
	},
	{
		// Auto-promote the earliest-created user when no admin exists yet
		// (#50). Idempotent by construction (the NOT EXISTS guard). On a
		// truly empty users table the inner SELECT is null → no-op, and
		// the bootstrap-register path sets is_admin=1 directly when the
		// first account lands. Behavioural note vs the pre-ledger world:
		// this used to re-run on EVERY boot; as a recorded migration it
		// runs once. The only scenario that loses anything is an operator
		// manually demoting every admin in the database and expecting a restart to
		// re-promote — which was surprising magic, not a contract.
		version: 10,
		description: "auto-promote earliest user to admin when none exists (#50)",
		apply: async () => {
			await dbQuery(
				"UPDATE users SET is_admin = 1 " +
					"WHERE NOT EXISTS (SELECT 1 FROM users WHERE is_admin = 1) " +
					"AND id = (SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1)",
			);
		},
	},
	{
		// #49 — pre-existing `invite_codes` tables with the old plaintext
		// `code` column need a rebuild. SQLite has no built-in
		// sha256(), so a non-empty table can't be migrated purely in SQL:
		//   - Empty old shape: drop + recreate inline with the new
		//     (code_hash, code_prefix, …) shape.
		//   - Non-empty old shape: refuse and log recovery steps. This
		//     codebase had no production invites at migration time, so the
		//     loud-fail path is never expected to trip.
		// `PRAGMA table_info` is SELECT-shaped in SQLite: its rows
		// come under `results`.
		version: 11,
		description: "rebuild empty pre-#49 invite_codes to hashed-at-rest shape",
		apply: async () => {
			const cols = await dbQuery<{ name: string }>("PRAGMA table_info(invite_codes)");
			const colNames = new Set(cols.results.map((r) => r.name));
			const isOldShape = colNames.has("code") && !colNames.has("code_hash");
			// Empty PRAGMA = the table doesn't exist AT ALL. Reachable when a
			// prior run of this migration crashed between the DROP and the
			// CREATE below (no transaction makes them
			// atomic). Pre-ledger, the every-boot baseline replay recreated
			// the table on the next boot; with the ledger, v1 never re-runs,
			// so v11 itself must self-heal or invite_codes stays gone forever
			// and every invite call fails with "no such table" (review
			// round-1 BLOCKER).
			const isMissing = colNames.size === 0;
			if (!isOldShape && !isMissing) return;
			if (isMissing) {
				logger.warn(
					"[db] invite_codes table missing (prior v11 crash between DROP and CREATE?) — recreating",
				);
			} else {
				const rowCount = await dbQuery<{ n: number }>("SELECT COUNT(*) AS n FROM invite_codes");
				const n = rowCount.results[0]?.n ?? 0;
				if (n > 0) {
					throw new Error(
						`invite_codes still has the pre-#49 schema with ${n} row(s). ` +
							"Rebuild manually: dump the rows, hash each `code` to SHA-256 hex, " +
							"and re-INSERT into the new (code_hash, code_prefix, …) shape.",
					);
				}
				logger.warn("[db] migrating empty pre-#49 invite_codes table to hashed-at-rest shape");
			}
			await dbQuery("DROP TABLE IF EXISTS invite_codes");
			await dbQuery(
				`CREATE TABLE invite_codes (
                                code_hash   TEXT PRIMARY KEY,
                                code_prefix TEXT NOT NULL,
                                created_by  TEXT NOT NULL,
                                created_at  TEXT NOT NULL DEFAULT (datetime('now')),
                                used_by     TEXT,
                                used_at     TEXT,
                                expires_at  TEXT
                        )`,
			);
			await dbQuery(
				"CREATE INDEX IF NOT EXISTS idx_invite_codes_creator ON invite_codes(created_by)",
			);
		},
	},
	{
		// #202 — per-user quota overrides. NULL means "use the deployment
		// default" (MAX_ACTIVE_SESSIONS_PER_USER for the count; the
		// USER_MAX_TOTAL_CPU / USER_MAX_TOTAL_MEM env vars for the
		// budgets, unlimited when those are unset). Units mirror the
		// session_configs columns: nano-CPUs and bytes, so the admin
		// PATCH and the create-time check never unit-convert.
		version: 12,
		description: "per-user quota override columns on users (#202)",
		apply: async () => {
			// PRAGMA-guarded like v11: the three ALTERs are independent
			// calls with no transaction, so a transient between them
			// leaves the version unrecorded with SOME columns present. An
			// unguarded re-run would then fail forever on "duplicate
			// column" — bricking startup until someone hand-repairs the
			// schema. Skipping the already-present columns makes the
			// re-run converge instead.
			const info = await dbQuery<{ name: string }>("PRAGMA table_info(users)");
			const cols = new Set(info.results.map((c) => c.name));
			if (!cols.has("max_sessions")) {
				await dbQuery("ALTER TABLE users ADD COLUMN max_sessions INTEGER");
			}
			if (!cols.has("max_total_cpu")) {
				await dbQuery("ALTER TABLE users ADD COLUMN max_total_cpu INTEGER");
			}
			if (!cols.has("max_total_mem")) {
				await dbQuery("ALTER TABLE users ADD COLUMN max_total_mem INTEGER");
			}
		},
	},
	{
		version: 13,
		description:
			"session_observe_log.mode — distinguish observe from admin-operate (#admin-operate)",
		apply: async () => {
			// The observe-log is now dual-purpose: read-only observation
			// (mode='observe') AND an admin driving someone else's session
			// (mode='operate'). Backfill existing rows to 'observe' — every
			// row written before this migration was a read-only attach.
			// PRAGMA-guarded so a re-run after a transient converges instead
			// of failing forever on duplicate-column (same shape as v12).
			const info = await dbQuery<{ name: string }>("PRAGMA table_info(session_observe_log)");
			const cols = new Set(info.results.map((c) => c.name));
			if (!cols.has("mode")) {
				await dbQuery(
					"ALTER TABLE session_observe_log ADD COLUMN mode TEXT NOT NULL DEFAULT 'observe'",
				);
			}
		},
	},
	{
		version: 14,
		description: "push_subscriptions — Web Push endpoints per user (#355)",
		apply: async () => {
			// One row per (user, browser endpoint). `endpoint` is UNIQUE so
			// re-subscribing upserts (pushSubscriptions.upsertSubscription).
			// No FK to users: a subscription outliving a user row is harmless
			// (sends just find no user); the DELETE-on-410 prune keeps it
			// clean. CREATE TABLE IF NOT EXISTS is idempotent, so a re-run
			// after a transient is safe.
			await dbQuery(
				`CREATE TABLE IF NOT EXISTS push_subscriptions (
					id         TEXT PRIMARY KEY,
					user_id    TEXT NOT NULL,
					endpoint   TEXT NOT NULL UNIQUE,
					p256dh     TEXT NOT NULL,
					auth       TEXT NOT NULL,
					created_at TEXT NOT NULL DEFAULT (datetime('now'))
				)`,
			);
			await dbQuery(
				"CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)",
			);
		},
	},
	{
		// #418 — opaque external reference (e.g. an Agent Hub project
		// binding). Client data, never interpreted by the backend; NULL =
		// unset. No index: the exact-match list filter is a rare
		// reconcile-shaped read over tables that are hundreds of rows at
		// v1 scale, not a hot path. addColumnIfMissing's swallowed
		// duplicate-column error makes a re-run after a transient converge.
		version: 15,
		description: "sessions.external_ref — opaque client metadata (#418)",
		apply: () => addColumnIfMissing("sessions", "external_ref TEXT"),
	},
	{
		// Phase 3 (docs/CONVERSATION.md §3.3, §2.4) — conversation metadata
		// and the per-session capture columns. `claude_conversations` holds
		// what the list endpoint and a cold backend need; the events file
		// on the host is the source of truth and is never mirrored here.
		// The three `sessions` columns carry the REQUESTED capture state
		// and the ingest token hash (plus the suspended copy a hot
		// disable keeps so a re-enable without restart can restore it).
		// All statements idempotent (IF NOT EXISTS / addColumnIfMissing) so
		// a crash between apply() and the ledger INSERT converges.
		version: 16,
		description: "claude_conversations + sessions capture columns (Phase 3 / 3.0b)",
		apply: async () => {
			await dbQuery(
				`CREATE TABLE IF NOT EXISTS claude_conversations (
					session_id        TEXT PRIMARY KEY,
					st_session_id     TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
					kind              TEXT NOT NULL,
					parent_session_id TEXT,
					parent_inferred   INTEGER NOT NULL DEFAULT 0,
					title             TEXT,
					tab_id            TEXT,
					pane_id           TEXT,
					status            TEXT NOT NULL,
					status_evidence   TEXT NOT NULL,
					status_at         TEXT NOT NULL,
					started_at        TEXT NOT NULL,
					ended_at          TEXT,
					end_reason        TEXT,
					last_event_at     TEXT NOT NULL,
					last_prompt_id    TEXT,
					last_seq          INTEGER NOT NULL DEFAULT 0,
					claude_version    TEXT,
					events_bytes      INTEGER NOT NULL DEFAULT 0,
					events_count      INTEGER NOT NULL DEFAULT 0,
					gaps_count        INTEGER NOT NULL DEFAULT 0
				)`,
			);
			await dbQuery(
				"CREATE INDEX IF NOT EXISTS idx_claude_conv_st ON claude_conversations(st_session_id, last_event_at)",
			);
			await addColumnIfMissing("sessions", "ingest_token_hash TEXT");
			await addColumnIfMissing("sessions", "ingest_token_hash_suspended TEXT");
			await addColumnIfMissing("sessions", "conversation_requested INTEGER NOT NULL DEFAULT 0");
		},
	},
	{
		// 3.0d audit A1: every revocation (API disable, emergency CLI, `--all`)
		// increments it in the same statement, and `PATCH {enabled:true}`
		// writes the row only if it is still the value it read at its start — so
		// a revocation that lands while an enable is in flight is never
		// overwritten, across processes, without a lock.
		version: 17,
		description: "sessions.revocation_seq — revocations vs a concurrent enable (3.0d)",
		apply: () => addColumnIfMissing("sessions", "revocation_seq INTEGER NOT NULL DEFAULT 0"),
	},
	{
		// CONVERSATION.md §6.2 (v1.8): the owner's custom title and archive
		// flag. A table of its own, never columns on claude_conversations:
		// the capture upserts those rows (creation, heartbeat, releases) and
		// must not be able to touch — or race — what the owner wrote. Keyed
		// per ST session, so a CLI `--resume` (same cid) keeps it and a
		// recreation of the container does not matter.
		version: 18,
		description: "conversation_user_meta — owner rename/archive (contract v1.8 §6.2)",
		apply: async () => {
			await dbQuery(
				`CREATE TABLE IF NOT EXISTS conversation_user_meta (
					st_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
					cid           TEXT NOT NULL,
					custom_title  TEXT,
					archived_at   TEXT,
					updated_at    TEXT NOT NULL,
					PRIMARY KEY (st_session_id, cid)
				)`,
			);
		},
	},
	{
		// P3a — project & agent directory (docs/PROJECTS.md). Additive: four
		// new tables, two triggers, no existing column touched, so an older
		// backend that later boots on this schema just ignores it.
		version: 19,
		description: "projects, project_agents, agent_bindings (P3a directory)",
		apply: async () => {
			for (const sql of PROJECT_DIRECTORY_DDL) await dbQuery(sql);
		},
	},
	{
		// CONVERSATION.md §2.7.4 (v1.9.4, #627): the recreation's commit fence.
		// The step-4 CAS and the rollback's `casBack` apply only while the row
		// still carries the generation the attempt recorded BEFORE sending
		// them, and bump it when they apply. A recovery that must decide
		// "the row is still on O, so N can go" first bumps the generation in its
		// own statement: from then on a statement the dead process left in
		// flight can no longer land, so removing N can never leave the row
		// pointing at a removed container. Additive, default 0: an older
		// backend never reads or writes it (its CAS ignores the fence — the
		// reason a record it wrote stays blocked, §2.7.7).
		version: 20,
		description: "sessions.recreate_fence — recreation commit fence (contract v1.9.4, #627)",
		apply: () => addColumnIfMissing("sessions", "recreate_fence INTEGER NOT NULL DEFAULT 0"),
	},
	{
		// Additive: two new tables, no existing column touched.
		version: 21,
		description: "acp_agents + agent_messages — ACP agents and their durable inbox (experimental)",
		apply: () => dbBatch([...ACP_AGENTS_DDL]),
	},
	{
		// Additive like v21: columns NULL/0 on existing rows mean exactly what
		// v21 did (no project, a person's message, no idempotency key).
		version: 22,
		description: "ACP agents in projects — message scope, hop depth, client ids; agent questions",
		apply: async () => {
			await addColumnIfMissing("acp_agents", "project_id TEXT");
			await addColumnIfMissing("agent_messages", "project_id TEXT");
			await addColumnIfMissing("agent_messages", "depth INTEGER NOT NULL DEFAULT 0");
			await addColumnIfMissing("agent_messages", "client_id TEXT");
			await dbBatch([...ACP_PROJECTS_DDL]);
		},
	},
	{
		// Additive: NULL on existing rows = "default" (the CLI decides), which
		// is what every agent ran before the column existed.
		version: 23,
		description: "acp_agents.effort — per-agent reasoning effort (applied by the runner)",
		apply: () => addColumnIfMissing("acp_agents", "effort TEXT"),
	},
	{
		// Additive: NULL context = the default one (the workspace checkout, the
		// only one there was), max_concurrency 1 = one slot (what every agent ran).
		// A message running across the upgrade was taken by the only runner there
		// was: slot 1, so that runner's restart judges it as its own.
		version: 24,
		description: "ACP slots — execution context per message, the slot that took it, per-agent cap",
		apply: async () => {
			await addColumnIfMissing("acp_agents", "max_concurrency INTEGER NOT NULL DEFAULT 1");
			await addColumnIfMissing("agent_messages", "context TEXT");
			await addColumnIfMissing("agent_messages", "from_context TEXT");
			await addColumnIfMissing("agent_messages", "slot INTEGER");
			await dbBatch([...ACP_SLOTS_DDL]);
		},
	},
	{
		// Additive: NULL root_id = the message is its own root (every row before
		// it was a chain of its own for the new budget, which only counts rows
		// that carry a root).
		version: 25,
		description:
			"ACP chains — root message of an agent chain; a reply returns to the asker's depth",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "root_id INTEGER");
			await dbBatch([...ACP_CHAIN_DDL]);
		},
	},
	{
		version: 26,
		description: "agent_works — a named execution context is a work: worktree, branch, ports",
		apply: () => dbBatch([...ACP_WORKS_DDL]),
	},
	{
		// Additive: NULL conversation_id = what every message was before (the
		// Archive: direct chats and the old Project Chat), team 0, not reviewed.
		version: 27,
		description: "ACP conversations — topics per project; a message's conversation, team, review",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "conversation_id TEXT");
			await addColumnIfMissing("agent_messages", "team INTEGER NOT NULL DEFAULT 0");
			await addColumnIfMissing("agent_messages", "reviewed_at TEXT");
			await addColumnIfMissing("agent_messages", "recovery_of INTEGER");
			await addColumnIfMissing("agent_works", "conversation_id TEXT");
			await dbBatch([...ACP_CONVERSATIONS_DDL]);
		},
	},
	{
		version: 28,
		description:
			"ACP read indexes — unread, needs-action and open questions without the owner's history",
		apply: () => dbBatch([...ACP_READ_INDEXES_DDL]),
	},
	{
		// Additive: three new tables; NULL task_id = what every message was before.
		version: 29,
		description: "ACP tasks — goals, tasks, links and their history; a message's task",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "task_id INTEGER");
			await dbBatch([...ACP_TASKS_DDL]);
		},
	},
	{
		version: 30,
		description: "session_configs.pids_limit — a session's PidsLimit (NULL = default)",
		apply: async () => {
			await addColumnIfMissing("session_configs", "pids_limit INTEGER");
		},
	},
	{
		// Additive: 0 = the main checkout runs one message at a time (what every
		// agent did); NULL = never cancelled / edited.
		version: 31,
		description:
			"ACP parallel conversations per agent; a pending message's cancellation and edition",
		apply: async () => {
			await addColumnIfMissing("acp_agents", "parallel_conversations INTEGER NOT NULL DEFAULT 0");
			await addColumnIfMissing("agent_messages", "cancelled_at TEXT");
			await addColumnIfMissing("agent_messages", "edited_at TEXT");
		},
	},
	{
		// The last message each slot started (the claim's affinity), without the
		// agent's history. Its own version: databases of the labs already record v31.
		version: 32,
		description: "ACP claim index — the last message each slot of an agent started",
		apply: async () => {
			await dbQuery(
				"CREATE INDEX IF NOT EXISTS idx_agent_messages_slot ON agent_messages(owner_user_id, to_id, slot, started_at, id) WHERE slot IS NOT NULL",
			);
		},
	},
	{
		// A muted topic's results leave the inbox's unseen results and their
		// count (#893); questions and interruptions are never muted.
		version: 33,
		description: "ACP conversations: muted_at",
		apply: async () => {
			await addColumnIfMissing("conversations", "muted_at TEXT");
		},
	},
	{
		// Per-project secrets for agents (#892): AES-GCM by secrets.ts, the
		// value never leaves the backend except to a running agent session.
		version: 34,
		description: "ACP project secrets",
		apply: async () => {
			await dbQuery(`CREATE TABLE IF NOT EXISTS project_secrets (
				project_id    TEXT NOT NULL REFERENCES projects(project_id),
				owner_user_id TEXT NOT NULL REFERENCES users(id),
				name          TEXT NOT NULL,
				ciphertext    TEXT NOT NULL,
				iv            TEXT NOT NULL,
				tag           TEXT NOT NULL,
				created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
				updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
				PRIMARY KEY (project_id, name)
			)`);
			// Archiving a project ends its secrets in the same statement: no agent
			// can read them afterwards, and an archived project is out of reach of
			// every route, so they would otherwise stay in the database and every
			// later backup with no way to delete them.
			await dbQuery(`CREATE TRIGGER IF NOT EXISTS trg_project_secrets_archive
				AFTER UPDATE OF archived_at ON projects WHEN NEW.archived_at IS NOT NULL
				BEGIN
					DELETE FROM project_secrets WHERE project_id = NEW.project_id;
				END`);
		},
	},
	{
		version: 35,
		description: "ACP shared files (R-C)",
		apply: async () => {
			for (const sql of SHARED_FILES_DDL) await dbQuery(sql);
		},
	},
	{
		// Archiving a project archives its topics in the same statement (#893,
		// OPS-RESULT UX-1: 251 of 252 unseen results sat in live topics of
		// archived projects), and the topics left live by earlier archives are
		// archived now. Idempotent; nothing is deleted.
		version: 36,
		description: "ACP: archiving a project archives its conversations",
		changes: [{ table: "conversations", column: "archived_at" }],
		apply: async () => {
			await dbQuery(`CREATE TRIGGER IF NOT EXISTS trg_conversations_project_archive
				AFTER UPDATE OF archived_at ON projects WHEN NEW.archived_at IS NOT NULL
				BEGIN
					UPDATE conversations SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
					WHERE project_id = NEW.project_id AND archived_at IS NULL;
				END`);
			await dbQuery(
				`UPDATE conversations SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				 WHERE archived_at IS NULL
				 AND project_id IN (SELECT project_id FROM projects WHERE archived_at IS NOT NULL)`,
			);
		},
	},
	{
		// Which kinds of notice each device (subscription) receives (#893):
		// JSON {question, uncertain, goal, session}; NULL = all on.
		version: 37,
		description: "push_subscriptions.prefs — notice kinds per device",
		apply: async () => {
			await addColumnIfMissing("push_subscriptions", "prefs TEXT");
		},
	},
	{
		version: 38,
		description: "ACP token usage a run's adapter reported (agent_messages.usage_json)",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "usage_json TEXT");
		},
	},
	{
		// The library's «Eliminados» (#894 Adjuntos II): a project's deleted
		// rows newest first, and their bytes, by the twin of the live index.
		version: 39,
		description: "ACP shared files: index of the deleted ones",
		apply: async () => {
			await dbQuery(`CREATE INDEX IF NOT EXISTS idx_shared_files_deleted
				ON shared_files(owner_user_id, project_id, id) WHERE deleted_at IS NOT NULL`);
		},
	},
	{
		// Release 3 (#147): message search, saved messages, pinned topics. The full-text index is BUILT from every existing message
		// here (a write over the whole history, derived only): `derived`.
		version: 40,
		description: "ACP: full-text search of messages (FTS5), saved messages, pinned topics",
		derived: [
			"agent_messages_fts",
			"agent_messages_fts_config",
			"agent_messages_fts_data",
			"agent_messages_fts_docsize",
			"agent_messages_fts_idx",
		],
		apply: async () => {
			// Before the DDL: the unpin trigger names the column.
			await addColumnIfMissing("conversations", "pinned_at TEXT");
			for (const sql of MESSAGE_SEARCH_DDL) await dbQuery(sql);
		},
	},
	{
		// Agent metrics (#148, acp/metrics.ts): an owner's messages finished
		// in a window, one range. No other index bounds by `finished_at` (a
		// message created months ago can finish today after a requeue, so an
		// `id` range cannot stand in). Partial: pending/running rows stay out.
		version: 41,
		description: "agent_messages: finished messages by time (metrics)",
		apply: async () => {
			await dbQuery(
				"CREATE INDEX IF NOT EXISTS idx_agent_messages_finished ON agent_messages(owner_user_id, finished_at) WHERE finished_at IS NOT NULL",
			);
		},
	},
	{
		// Message templates (Release 5, #938; acp/messageTemplates.ts): the
		// person's reusable texts for the composer, global (`project_id` NULL)
		// or of one project. A name is unique per owner and scope; NULLs are
		// distinct in a UNIQUE constraint, so the index is on IFNULL(project_id,
		// '') — and it is also the index of the owner's list (its prefix).
		version: 42,
		description: "ACP: message templates",
		apply: async () => {
			await dbQuery(`CREATE TABLE IF NOT EXISTS message_templates (
				id            INTEGER PRIMARY KEY AUTOINCREMENT,
				owner_user_id TEXT NOT NULL REFERENCES users(id),
				project_id    TEXT REFERENCES projects(project_id),
				name          TEXT NOT NULL,
				body          TEXT NOT NULL,
				uses          INTEGER NOT NULL DEFAULT 0,
				created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
				updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
			)`);
			await dbQuery(`CREATE UNIQUE INDEX IF NOT EXISTS idx_message_templates_name
				ON message_templates(owner_user_id, IFNULL(project_id, ''), name)`);
		},
	},
	{
		// How many times the person requeued an interrupted run (#204): the
		// requeue leaves `uncertain` and its note is overwritten when the run
		// ends, so without it an interruption that was requeued is invisible
		// (and `attempts > 1` mixes it with a runner's release). Incremented in
		// requeue()'s own UPDATE.
		version: 43,
		description: "agent_messages.requeues (interruptions the person requeued)",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "requeues INTEGER NOT NULL DEFAULT 0");
		},
	},
	{
		// Stage 5B (#1019 spec v1, acp/externalWaits.ts): explicit waits on
		// GitHub state, the project's repo and automation mode, and the
		// append-only record of what the reader saw.
		// Numbered by release order (#1019): R-5A = v43, R-5B = v44, R-5E = v45.
		version: 44,
		description: "ACP: external waits (GitHub state) and project automation",
		apply: async () => {
			for (const col of [
				"repo TEXT",
				"automation TEXT NOT NULL DEFAULT 'off' CHECK (automation IN ('off', 'observe', 'active'))",
				"read_state TEXT",
				"read_reason TEXT",
				"read_at TEXT",
				"last_read_at TEXT",
			])
				await addColumnIfMissing("projects", col);
			for (const sql of EXTERNAL_WAITS_DDL) await dbQuery(sql);
		},
	},
	{
		// Etapa 5E (#1022, Addendum 1): epic / story / task / bug — see ACP_TASK_HIERARCHY_DDL.
		// The backfill writes only new columns; `task_links` is rebuilt with the same rows.
		version: 45,
		description:
			"ACP tasks: hierarchy (type, root, resolution, archive) and relates/duplicates links",
		apply: async () => {
			await applyTaskHierarchy();
		},
	},
	{
		// Notices (E5 #217, acp/agents.ts `send`): an agent's request sent with
		// `notice` is worked as usual and its result stays on the row, but the
		// reply that would wake its sender is not written — the trigger below is
		// v29's plus `NEW.notice = 0`. An unfinished one is still told
		// (noticeUnfinished, unchanged). v46: v43 = 5A, v44 = 5B's waits, v45 = 5E; the array stays ascending (v45 and v46 touch different tables, so their order does not matter).
		version: 46,
		description: "agent_messages: notices (no reply to the sender)",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "notice INTEGER NOT NULL DEFAULT 0");
			for (const sql of ACP_NOTICE_DDL) await dbQuery(sql);
		},
	},
	{
		// Stage 5C (#1019 spec v1 §7–§11, #1022 task-deps): delivery of a wait's
		// result, the server-wide stop, held results — see EXTERNAL_WAITS_V47.
		version: 47,
		description: "ACP: external wait delivery (5C), task-deps waits, automation stop",
		apply: async () => {
			await addColumnIfMissing("agent_messages", "wait_id INTEGER");
			await addColumnIfMissing("agent_messages", "wait_json TEXT");
			for (const sql of EXTERNAL_WAITS_V47_DDL) await dbQuery(sql);
		},
	},
	{
		// #345: a topic with a wait not yet delivered (open, or closed with its
		// result still to send) cannot be archived or deleted (conversations.ts
		// `wait-open`). That guard runs per topic in every archive/delete batch,
		// so it reads by (owner, topic), never the server's waits. Open waits
		// have delivery NULL too (it is set only after the close); cancelled
		// ones stay in it, few per topic, and the state column skips them.
		version: 48,
		description: "ACP: index of a topic's undelivered external waits",
		apply: async () => {
			await dbQuery(
				`CREATE INDEX IF NOT EXISTS idx_external_waits_conv_undelivered
				 ON external_waits(owner_user_id, conversation_id, state) WHERE delivery IS NULL`,
			);
		},
	},
	{
		// #338: how a project verifies `st wait deploy <sha>` — see DEPLOY_SOURCE_DDL.
		version: 49,
		description:
			"projects: deploy source (server | github + environment); unconfigured deploy waits cancelled",
		apply: async () => {
			await addColumnIfMissing(
				"projects",
				"deploy_source TEXT CHECK (deploy_source IN ('server', 'github'))",
			);
			await addColumnIfMissing("projects", "deploy_env TEXT");
			for (const sql of DEPLOY_SOURCE_DDL) await dbQuery(sql);
		},
	},
	{
		// #303: a repo changed after a wait met but before its result was sent
		// would deliver it with links built from the NEW repo — see EXTERNAL_WAITS_V50_DDL.
		version: 50,
		description: "ACP: a repo change also suppresses met waits not yet delivered",
		apply: async () => {
			for (const sql of EXTERNAL_WAITS_V50_DDL) await dbQuery(sql);
		},
	},
	{
		// #412: the owner authorised dropping the data of the retired P3a agent
		// directory (2026-11-18) and conversation capture (2026-11-22) — see
		// RETIRED_TABLES. Its own release (R41), after a migrate-check on a
		// production copy.
		version: 51,
		description:
			"Drop the retired P3a directory and conversation-capture tables and sessions columns",
		drops: { tables: RETIRED_TABLES, columns: { sessions: RETIRED_SESSION_COLUMNS } },
		apply: async () => {
			// Children before their parent: with foreign_keys=ON, dropping a
			// table that another still references fails (agent_bindings →
			// project_agents). IF EXISTS: a second run is a no-op.
			for (const t of RETIRED_TABLES) await dbQuery(`DROP TABLE IF EXISTS ${t}`);
			// DROP COLUMN without rebuilding `sessions`: none of these is in an
			// index, a CHECK, a foreign key, a trigger or a view (they were plain
			// ADD COLUMNs). Only the ones still there, so the run is idempotent.
			const have = new Set(
				(
					await dbQuery<{ name: string }>("SELECT name FROM pragma_table_info('sessions')")
				).results.map((r) => r.name),
			);
			for (const c of RETIRED_SESSION_COLUMNS)
				if (have.has(c)) await dbQuery(`ALTER TABLE sessions DROP COLUMN ${c}`);
		},
	},
	{
		// #506: removing a task's last open dep tells its assignee like closing it — see TASK_DEPS_UNLINKED_DDL.
		version: 52,
		description: "ACP: removing a task's last open dependency is a task-deps notice too",
		apply: async () => {
			for (const sql of TASK_DEPS_UNLINKED_DDL) await dbQuery(sql);
		},
	},
	{
		// #512 (Etapa 6 spec v2 §3): the agent's note per task, and whether each
		// message's session was given a [st-contexto] block (its text apart) —
		// see TASK_NOTE_V53_DDL.
		version: 53,
		description:
			"ACP: agent note per task (st task note) and the context block sent with a message",
		apply: async () => {
			await addColumnIfMissing("tasks", "agent_note TEXT");
			await addColumnIfMissing("tasks", "agent_note_at TEXT");
			await addColumnIfMissing("tasks", "agent_note_by TEXT");
			await addColumnIfMissing("tasks", "agent_note_message INTEGER");
			await addColumnIfMissing("agent_messages", "context_sent INTEGER NOT NULL DEFAULT 0");
			for (const sql of TASK_NOTE_V53_DDL) await dbQuery(sql);
		},
	},
	{
		// #520 (spec v2 §1.1): continuity's mode per project, off by default — see CONTINUATION_DDL.
		version: 54,
		description:
			"ACP: projects.continuation (off|observe|active) and the index of open tasks by assignee",
		apply: async () => {
			await addColumnIfMissing(
				"projects",
				"continuation TEXT NOT NULL DEFAULT 'off' CHECK (continuation IN ('off', 'observe', 'active'))",
			);
			for (const sql of CONTINUATION_DDL) await dbQuery(sql);
		},
	},
	{
		// The last rebuild of `external_waits` for a new kind (#521, #522) — see rebuildExternalWaits.
		version: 55,
		description:
			"ACP: external_waits rebuilt without closed lists in kind, outcome and held_reason (they live in code)",
		apply: async () => {
			await rebuildExternalWaits();
		},
	},
	{
		// #521: a continuation leaves its event in the task's history — see CONTINUATION_EVENT_DDL.
		version: 56,
		description: "ACP: a continuation (6B) is recorded in its task's history",
		apply: async () => {
			for (const sql of CONTINUATION_EVENT_DDL) await dbQuery(sql);
		},
	},
	{
		// #523 (Etapa 6 spec v2 §4): the project's knowledge — see KNOWLEDGE_DDL.
		// v53 is #512's (#1199), v54 #1203's, v55 #1206's, v56 #1207's. The FTS index is built
		// from an empty table.
		version: 57,
		description: "ACP: knowledge entries (project and global), their history and their FTS5 index",
		derived: [
			"knowledge_fts",
			"knowledge_fts_config",
			"knowledge_fts_data",
			"knowledge_fts_docsize",
			"knowledge_fts_idx",
		],
		apply: async () => {
			for (const sql of KNOWLEDGE_DDL) await dbQuery(sql);
		},
	},
	{
		// #987 (Etapa 7, D-4): a request cancelled before it ran gives back what
		// its INSERT spent — see CANCEL_REFUND_DDL.
		version: 58,
		description: "ACP: a request cancelled before it ran gives its task's and goal's budget back",
		apply: async () => {
			for (const sql of CANCEL_REFUND_DDL) await dbQuery(sql);
		},
	},
	{
		// #964 (Etapa 7, I-14): a root's 80 % notice — which limit its push went
		// out for (`budget_warned_limit`: once per root and limit, across
		// restarts) and which limit the person said «Está bien así» to
		// (`budget_warn_dismissed_limit`). Both NULL until then; acp/budgets.ts.
		version: 59,
		description: "ACP: a root's 80 % budget notice, sent and dismissed per limit",
		apply: async () => {
			await addColumnIfMissing("tasks", "budget_warned_limit INTEGER");
			await addColumnIfMissing("tasks", "budget_warn_dismissed_limit INTEGER");
		},
	},
	{
		// Etapa 8B (#1079; spec-8b.md §4.1 and spec-8b-ajustes.md §3, §5, §6): the
		// Manager's persistence — see MANAGER_8B_DDL. Additive only: every new
		// column's default is what the existing rows already were.
		version: 60,
		description:
			"ACP: the Manager (8B) — agent profile, personal space, authorised projects with their marker, home screen",
		apply: async () => {
			await addColumnIfMissing("projects", "kind TEXT NOT NULL DEFAULT 'project'");
			await addColumnIfMissing("acp_agents", "profile TEXT NOT NULL DEFAULT 'developer'");
			await addColumnIfMissing("acp_agents", "context_epoch INTEGER NOT NULL DEFAULT 0");
			await addColumnIfMissing("agent_messages", "profile_attempt INTEGER");
			await addColumnIfMissing("users", "home_screen TEXT NOT NULL DEFAULT 'overview'");
			for (const sql of MANAGER_8B_DDL) await dbQuery(sql);
		},
	},
	{
		// Etapa 8B.1-a (#1352, spec-8b1a §1): the person's Manager profile — see
		// MANAGER_PROFILE_DDL. A new table only: no existing row changes.
		version: 61,
		description: "ACP: the Manager's profile (name, colour, how it talks), one row per person",
		apply: async () => {
			for (const sql of MANAGER_PROFILE_DDL) await dbQuery(sql);
		},
	},
	{
		// Etapa 8D (#1407, spec-8d §3): the Manager writes first only at an hour
		// the person declared. Columns only, each default what a row of before
		// already meant: `proactive` 0 is «off until the person turns it on»
		// (rule 1), so a migrated profile schedules nothing. The values (HH:MM,
		// the days, the 500 bytes, the digest outside the quiet window) live in
		// code like the rest of the profile (acp/managerProfile.ts), the route
		// being the only writer. `external_waits.label` is the person's text of
		// a reminder (rule 5); NULL on every wait of before.
		version: 62,
		description:
			"ACP: the Manager writes first (8D) — switch, digest rule and quiet hours in the profile, a wait's label",
		apply: async () => {
			await addColumnIfMissing("manager_profile", "proactive INTEGER NOT NULL DEFAULT 0");
			// When `proactive` last changed; NULL = never turned on («Avisos»'s first
			// state, and «En pausa desde …» once turned off).
			await addColumnIfMissing("manager_profile", "proactive_at TEXT");
			await addColumnIfMissing("manager_profile", "digest_on INTEGER NOT NULL DEFAULT 0");
			await addColumnIfMissing("manager_profile", "digest_time TEXT NOT NULL DEFAULT '08:00'");
			await addColumnIfMissing("manager_profile", "digest_days TEXT NOT NULL DEFAULT '1234567'");
			await addColumnIfMissing("manager_profile", "digest_cover TEXT NOT NULL DEFAULT ''");
			await addColumnIfMissing("manager_profile", "quiet_from TEXT NOT NULL DEFAULT '22:00'");
			await addColumnIfMissing("manager_profile", "quiet_to TEXT NOT NULL DEFAULT '08:00'");
			await addColumnIfMissing("external_waits", "label TEXT");
			// When a reminder's or a digest's push went out (8D·4, acp/push.ts): the
			// deduplication in the base — claimed by one UPDATE, so neither a restart
			// nor two rounds at once notify the same delivery twice. A snooze clears it.
			await addColumnIfMissing("external_waits", "notified_at TEXT");
			// One open digest per person, guaranteed by the base and not by the
			// reconciliation that arms it (ExternalWaits.reconcileDigest): two
			// rounds at once, or a round and a save, cannot leave two.
			await dbQuery(
				`CREATE UNIQUE INDEX IF NOT EXISTS idx_external_waits_one_digest
				 ON external_waits(owner_user_id) WHERE kind = 'digest' AND state = 'open'`,
			);
		},
	},
];

/**
 * v61 (Etapa 8B.1-a, #1352). One row per person, keyed by the person and not
 * by the agent: it survives deleting and recreating the Manager. Without a
 * row every value is its default (acp/managerProfile.ts), so a Manager of
 * before runs as it did without a data migration — and the defaults here are
 * the same ones, for a row the first PUT inserts with only some fields.
 *
 * Like `profile` and `kind` in v60, the closed lists (style, detail,
 * initiative) and the name rules live in code, not in CHECKs: the route
 * validates every write and is the only writer (AcpAgents.setManagerProfile).
 */
const MANAGER_PROFILE_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS manager_profile (
		owner_user_id TEXT PRIMARY KEY REFERENCES users(id),
		display_name  TEXT NOT NULL DEFAULT 'Manager',
		hue           INTEGER NOT NULL DEFAULT 341,
		style         TEXT NOT NULL DEFAULT 'directo',
		detail        TEXT NOT NULL DEFAULT 'normal',
		initiative    TEXT NOT NULL DEFAULT 'sugiere',
		instructions  TEXT NOT NULL DEFAULT '',
		timezone      TEXT NOT NULL DEFAULT 'UTC',
		updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	)`,
];

/**
 * v58 (#987). `trg_task_request_counted` spends the task's and the goal's
 * budget in the INSERT; a request cancelled while still `pending` and never
 * attempted (`attempts = 0`: nothing of it reached the agent) gives that back,
 * in the cancel's own UPDATE (`AcpAgents.cancel`), with the same condition
 * the counter used. One that had an attempt keeps its cost: it may have run.
 * The transition `cancelled_at` NULL → set happens once, so a repeated cancel
 * refunds nothing more; `> 0` keeps a counter a reparent already moved
 * (tasks.ts) from going negative.
 *
 * Cancelling cannot get around a limit: a refunded request never ran, and the
 * next one is checked against the cap in its INSERT like any other. Nor the
 * loop guard: `ACP_MAX_CHAIN` counts the chain's request ROWS, cancelled
 * ones included, not these counters.
 */
const CANCEL_REFUND_DDL: readonly string[] = [
	`CREATE TRIGGER IF NOT EXISTS trg_task_request_refunded
	AFTER UPDATE OF cancelled_at ON agent_messages
	WHEN OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL AND NEW.attempts = 0
		AND NEW.task_id IS NOT NULL AND NEW.kind = 'request' AND (NEW.from_id NOT IN ('owner', 'system') OR NEW.wait_id IS NOT NULL)
	BEGIN
		UPDATE tasks SET requests_used = requests_used - 1
		WHERE id = NEW.task_id AND owner_user_id = NEW.owner_user_id AND requests_used > 0;
		UPDATE tasks SET budget_used = budget_used - 1
		WHERE owner_user_id = NEW.owner_user_id AND budget_used > 0
			AND id = (SELECT COALESCE(t.root_id, t.id) FROM tasks t WHERE t.id = NEW.task_id AND t.owner_user_id = NEW.owner_user_id);
	END`,
];

/**
 * v60 (Etapa 8B, #1079). The Manager is an ACP agent with `profile = 'manager'`
 * living in its owner's personal space, a `projects` row with
 * `kind = 'personal'`; `manager_projects` is the list of common projects it may
 * read, each row with its "what changed" marker. `profile` and `kind` carry no
 * CHECK list: like `external_waits` since v55, the values live in code, and a
 * value the code does not know is simply not a common project / not a profile
 * it runs (deny by default).
 *
 * Most of this is not a business rule the routes could hold alone: it is what
 * keeps a backend that predates 8B (a code rollback over the migrated database,
 * spec-8b-ajustes §3) from running the Manager as an ordinary agent — the
 * development protocol, every tool, sends open — or from turning its space into
 * a common project. That code knows none of these columns, so the guards live
 * in the data:
 *
 * - `kind` and `profile` never change, and a Manager never leaves its space
 *   (`IS NOT`, not `<>`: archiving a project sets its agents' `project_id` to
 *   NULL, and `<>` against NULL is not true — the old archive of the space
 *   must abort whole).
 * - Only its owner's Manager lives in a personal space, and a Manager is born
 *   in its owner's space (its `project_id` is immutable, so it is set by the
 *   INSERT). One space and one Manager per owner: the two partial unique
 *   indexes, which also make the creation idempotent under concurrency.
 * - A personal space has no repo, no deploy source, and its automation and
 *   continuation stay `off`: nothing of the GitHub reader or the continuation
 *   engine ever reaches it, under any code.
 * - The profile guard (ajustes §3.2): a message to a non-developer agent passes
 *   to `running` only if `profile_attempt` equals its `attempts`. The claim
 *   and the interruption report (acp/agents.ts, the only two doors to
 *   `running`) write it in the same statement; older code bumps `attempts`
 *   without it, so they never match and its claim aborts — the message stays
 *   queued, the error line in its log is the alarm. Compared with `attempts`,
 *   not a fixed flag, so a message the new code claimed and requeued is not
 *   "already marked" for an older claim. Never fires for the new code, so the
 *   claim and `waitReason` still say the same (queue.sqlite.test.ts).
 * - The marker (ajustes §5, M2/M3): `GET /changes?since=last` leaves its new
 *   bound in `pending_cursor` with the id and attempt of the Manager's running
 *   message; it becomes `cursor` in the very statement that marks that message
 *   `done` with that same attempt. Failed, uncertain, cancelled, requeued and
 *   finished in another attempt never confirm, and the interruption report is
 *   another message, so it never matches either.
 */
const MANAGER_8B_DDL: readonly string[] = [
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_personal ON projects(owner_user_id) WHERE kind = 'personal'",
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_acp_agents_manager ON acp_agents(owner_user_id) WHERE profile = 'manager'",
	`CREATE TRIGGER IF NOT EXISTS trg_project_kind_fixed
	BEFORE UPDATE OF kind ON projects
	WHEN NEW.kind IS NOT OLD.kind
	BEGIN
		SELECT RAISE(ABORT, 'project-kind-fixed');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_personal_space_new
	BEFORE INSERT ON projects
	WHEN NEW.kind = 'personal' AND (NEW.repo IS NOT NULL OR NEW.deploy_source IS NOT NULL
		OR NEW.automation IS NOT 'off' OR NEW.continuation IS NOT 'off')
	BEGIN
		SELECT RAISE(ABORT, 'personal-space-fixed');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_personal_space_fixed
	BEFORE UPDATE OF repo, automation, continuation, deploy_source ON projects
	WHEN OLD.kind = 'personal' AND (NEW.repo IS NOT OLD.repo OR NEW.automation IS NOT OLD.automation
		OR NEW.continuation IS NOT OLD.continuation OR NEW.deploy_source IS NOT OLD.deploy_source)
	BEGIN
		SELECT RAISE(ABORT, 'personal-space-fixed');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_agent_profile_fixed
	BEFORE UPDATE OF profile ON acp_agents
	WHEN NEW.profile IS NOT OLD.profile
	BEGIN
		SELECT RAISE(ABORT, 'agent-profile-fixed');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_manager_project_fixed
	BEFORE UPDATE OF project_id ON acp_agents
	WHEN OLD.profile = 'manager' AND NEW.project_id IS NOT OLD.project_id
	BEGIN
		SELECT RAISE(ABORT, 'manager-project-fixed');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_personal_space_agent_new
	BEFORE INSERT ON acp_agents
	WHEN (NEW.profile = 'manager' AND NOT EXISTS (SELECT 1 FROM projects p
			WHERE p.project_id = NEW.project_id AND p.owner_user_id = NEW.owner_user_id AND p.kind = 'personal'))
		OR (NEW.profile IS NOT 'manager' AND EXISTS (SELECT 1 FROM projects p
			WHERE p.project_id = NEW.project_id AND p.kind = 'personal'))
	BEGIN
		SELECT RAISE(ABORT, 'personal-space-manager-only');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_personal_space_agent_moved
	BEFORE UPDATE OF project_id ON acp_agents
	WHEN NEW.profile IS NOT 'manager' AND EXISTS (SELECT 1 FROM projects p
		WHERE p.project_id = NEW.project_id AND p.kind = 'personal')
	BEGIN
		SELECT RAISE(ABORT, 'personal-space-manager-only');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_manager_profile_claim
	BEFORE UPDATE OF state ON agent_messages
	WHEN NEW.state = 'running' AND OLD.state IS NOT 'running' AND NEW.profile_attempt IS NOT NEW.attempts
		AND EXISTS (SELECT 1 FROM acp_agents a
			WHERE a.owner_user_id = NEW.owner_user_id AND a.name = NEW.to_id AND a.profile <> 'developer')
	BEGIN
		SELECT RAISE(ABORT, 'manager-profile-required');
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_manager_profile_report
	BEFORE INSERT ON agent_messages
	WHEN NEW.state = 'running' AND NEW.profile_attempt IS NOT NEW.attempts
		AND EXISTS (SELECT 1 FROM acp_agents a
			WHERE a.owner_user_id = NEW.owner_user_id AND a.name = NEW.to_id AND a.profile <> 'developer')
	BEGIN
		SELECT RAISE(ABORT, 'manager-profile-required');
	END`,
	`CREATE TABLE IF NOT EXISTS manager_projects (
		owner_user_id          TEXT NOT NULL REFERENCES users(id),
		project_id             TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
		cursor                 TEXT,
		cursor_at              TEXT,
		cursor_conversation_id TEXT,
		pending_cursor         TEXT,
		pending_message_id     INTEGER,
		pending_attempt        INTEGER,
		PRIMARY KEY (owner_user_id, project_id)
	)`,
	// Archiving is revoking (ajustes §4.2): the authorisation goes in the
	// archive's own statement, whatever code archives, so no read and no PUT
	// ever sees a row of an archived project. Unarchiving gives nothing back —
	// the person authorises it again, and its marker starts from zero (M6).
	`CREATE TRIGGER IF NOT EXISTS trg_manager_project_archived
	AFTER UPDATE OF archived_at ON projects
	WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL
	BEGIN
		DELETE FROM manager_projects WHERE project_id = NEW.project_id AND owner_user_id = NEW.owner_user_id;
	END`,
	// The confirmation below runs on every message that ends `done`: by this
	// index it touches nothing unless a marker waits on exactly that message.
	`CREATE INDEX IF NOT EXISTS idx_manager_projects_pending
	ON manager_projects(owner_user_id, pending_message_id) WHERE pending_message_id IS NOT NULL`,
	`CREATE TRIGGER IF NOT EXISTS trg_manager_cursor_confirm
	AFTER UPDATE OF state ON agent_messages
	WHEN NEW.state = 'done' AND OLD.state IS NOT 'done'
	BEGIN
		UPDATE manager_projects
		SET cursor = pending_cursor,
			cursor_at = COALESCE(NEW.finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
			cursor_conversation_id = NEW.conversation_id,
			pending_cursor = NULL, pending_message_id = NULL, pending_attempt = NULL
		WHERE owner_user_id = NEW.owner_user_id AND pending_message_id = NEW.id
			AND pending_attempt = NEW.attempts;
	END`,
];

/**
 * v56 (#521, ux-detalle §4.1 «Historial de la tarea»). `task_events` is written
 * only by triggers: a continuation (acp/continuationEngine.ts, an internal wait
 * of kind `continuation`) leaves `continuation` on its task in the same
 * statement — who it went to, the event, why, the task's version and what the
 * mode made of it (`delivery` NULL = to deliver, `suppressed` = observing,
 * `stopped`). Not a progress event (the loop rule skips it), and it bumps no
 * version.
 */
const CONTINUATION_EVENT_DDL: readonly string[] = [
	`CREATE TRIGGER IF NOT EXISTS trg_continuation_event
	AFTER INSERT ON external_waits
	WHEN NEW.kind = 'continuation' AND NEW.task_id IS NOT NULL
	BEGIN
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.task_id, 'system', 'continuation',
			json_object('agent', NEW.agent, 'event', json_extract(NEW.outcome_json, '$.event'),
				'reasonCode', json_extract(NEW.outcome_json, '$.reasonCode'), 'ref', json_extract(NEW.outcome_json, '$.ref'),
				'version', json_extract(NEW.outcome_json, '$.version'), 'destination', json_extract(NEW.outcome_json, '$.destination'),
				'delivery', NEW.delivery, 'wait', NEW.id),
			NEW.created_at);
	END`,
];

/**
 * v53 (#512). A task's note is replaced on every write; its history is
 * `task_events` (kind `note`, the whole text), written by this trigger in the
 * statement that wrote the note — `st task note` and `st task handoff` alike.
 * The note is not a state change: it does not bump the task's version, so a
 * note never makes a concurrent change of the task `stale`.
 */
const TASK_NOTE_V53_DDL = [
	// What [st-contexto] block a message's session was given, apart from the
	// row: up to 3.5 KB that the feeds and /ws/acp would otherwise carry on
	// every message (the row says only `context_sent`); read on demand
	// (GET /messages/:id/context) by primary key.
	`CREATE TABLE IF NOT EXISTS message_context (
		owner_user_id TEXT NOT NULL,
		message_id    INTEGER NOT NULL,
		text          TEXT NOT NULL,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		PRIMARY KEY (owner_user_id, message_id)
	) WITHOUT ROWID`,
	// It goes with its message (a definitive deletion, #13).
	`CREATE TRIGGER IF NOT EXISTS trg_message_context_delete AFTER DELETE ON agent_messages
	WHEN OLD.context_sent = 1
	BEGIN
		DELETE FROM message_context WHERE owner_user_id = OLD.owner_user_id AND message_id = OLD.id;
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_task_note
	AFTER UPDATE OF agent_note ON tasks
	WHEN NEW.agent_note IS NOT NULL AND (OLD.agent_note IS NOT NEW.agent_note OR OLD.agent_note_at IS NOT NEW.agent_note_at)
	BEGIN
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.agent_note_by, 'note',
			json_object('note', NEW.agent_note, 'messageId', NEW.agent_note_message), NEW.agent_note_at);
	END`,
];

/**
 * v55. `external_waits.kind`, `outcome` and `held_reason` had a closed list in
 * a CHECK: a new kind of wait (`continuation` #521, `comment` #522), a new
 * outcome (`partial`) or a new held reason (`agent-daily-cap`) cost a rebuild
 * of the table, its 12 indexes and 6 triggers. Rebuilt ONCE more, with "not
 * empty" instead: the lists live in code (externalWaits.ts WAIT_KINDS,
 * WAIT_OUTCOMES, HELD_REASONS) and a test checks that every value a trigger or
 * the code writes is in them. `state` and `delivery` keep their CHECK: they are
 * the wait's state machine, which no new kind changes.
 *
 * Steps that can each be cut short and the migration run again (v45's
 * pattern): (1) the table's own index and trigger SQL saved in a side table,
 * BEFORE anything is dropped; (2) the copy built from the table's CURRENT SQL
 * (every column added since v44 included), every row copied by name, the id
 * sequence carried over (AUTOINCREMENT never hands out the id of a deleted
 * wait again), then the old table dropped; (3) the copy renamed into place —
 * with `legacy_alter_table` on for that statement only: the nine triggers of
 * OTHER tables that write it (tasks, agent_works, projects, acp_agents,
 * task_links) name `external_waits`, which does not exist between the drop
 * and the rename, and a modern RENAME checks the whole schema and refuses;
 * they need no rewrite (the new table has that name); (4) the saved indexes
 * and triggers recreated exactly, and the side table dropped.
 */
export async function rebuildExternalWaits(
	/** Tests only: stop right after this step, as a cut run would (the next run must finish it). */
	stopAfter?: "drop" | "rename",
): Promise<void> {
	const sqlOf = async (name: string) =>
		(
			await dbQuery<{ sql: string }>(
				"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
				[name],
			)
		).results[0]?.sql ?? null;
	const SIDE = "external_waits_v55_ddl";
	const cur = await sqlOf("external_waits");
	if (cur !== null && /kind\s+TEXT NOT NULL CHECK \(kind IN/.test(cur)) {
		await dbQuery(
			`CREATE TABLE IF NOT EXISTS ${SIDE} (name TEXT PRIMARY KEY, type TEXT NOT NULL, sql TEXT NOT NULL)`,
		);
		await dbQuery(
			`INSERT OR IGNORE INTO ${SIDE} (name, type, sql)
			 SELECT name, type, sql FROM sqlite_master
			 WHERE tbl_name = 'external_waits' AND type IN ('index', 'trigger') AND sql IS NOT NULL`,
		);
		const relaxed = cur
			.replace(
				/^CREATE TABLE (?:IF NOT EXISTS )?"?external_waits"?/,
				"CREATE TABLE external_waits_v55",
			)
			.replace(/CHECK \(kind IN \([^)]*\)\)/, "CHECK (kind != '')")
			.replace(/CHECK \(outcome IN \([^)]*\)\)/, "CHECK (outcome != '')")
			.replace(/CHECK \(held_reason IN \([^)]*\)\)/, "CHECK (held_reason != '')");
		if (
			/CHECK \((kind|outcome|held_reason) IN/.test(relaxed) ||
			!relaxed.startsWith("CREATE TABLE external_waits_v55")
		)
			throw new Error("v55: external_waits is not the table this migration knows");
		const cols = (
			await dbQuery<{ name: string }>(
				"SELECT name FROM pragma_table_info('external_waits') ORDER BY cid",
			)
		).results
			.map((c) => `"${c.name}"`)
			.join(", ");
		await dbQuery("DROP TABLE IF EXISTS external_waits_v55");
		await dbQuery(relaxed);
		await dbQuery(`INSERT INTO external_waits_v55 (${cols}) SELECT ${cols} FROM external_waits`);
		// The copy's sequence is the old one, never its own max(id): a deleted wait's id stays used.
		await dbQuery(
			`UPDATE sqlite_sequence SET seq = (SELECT MAX(seq) FROM sqlite_sequence WHERE name IN ('external_waits', 'external_waits_v55'))
			 WHERE name = 'external_waits_v55'`,
		);
		// Every row was deleted at some point (no copy, no sequence row of its own): the old one, as is.
		await dbQuery(
			`INSERT INTO sqlite_sequence (name, seq) SELECT 'external_waits_v55', seq FROM sqlite_sequence
			 WHERE name = 'external_waits' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'external_waits_v55')`,
		);
		await dbQuery("DROP TABLE external_waits");
		if (stopAfter === "drop") return;
	}
	if ((await sqlOf("external_waits")) === null && (await sqlOf("external_waits_v55")) !== null) {
		await dbQuery("PRAGMA legacy_alter_table = ON");
		try {
			await dbQuery("ALTER TABLE external_waits_v55 RENAME TO external_waits");
		} finally {
			await dbQuery("PRAGMA legacy_alter_table = OFF");
		}
		if (stopAfter === "rename") return;
	}
	if ((await sqlOf(SIDE)) !== null) {
		const saved = await dbQuery<{ name: string; type: string; sql: string }>(
			`SELECT name, type, sql FROM ${SIDE} ORDER BY type, name`,
		);
		// Exactly as they were (their stored SQL); one already back from a cut run is skipped.
		for (const x of saved.results) {
			const there = await dbQuery("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?", [
				x.type,
				x.name,
			]);
			if (!there.results.length) await dbQuery(x.sql);
		}
		await dbQuery(`DROP TABLE ${SIDE}`);
	}
}

/**
 * v54 (#520, spec v2 §1.1–1.2). `projects.continuation`: whether an agent goes
 * on by itself with work already authorised — `off` (the default), `observe`
 * (records what it would have asked) or `active`; the effective mode is the
 * lowest of it, `automation` and the server-wide stop (acp/continuation.ts).
 * The index: an agent's open tasks (todo/doing), what «actionable for @x»
 * starts from on every `/agents` read — by owner AND assignee, not the
 * project's whole board.
 */
const CONTINUATION_DDL: readonly string[] = [
	`CREATE INDEX IF NOT EXISTS idx_tasks_assignee_open ON tasks(owner_user_id, assignee, id)
		WHERE status IN ('todo', 'doing')`,
];

/**
 * v57 (#523, acp/knowledge.ts). KNOWLEDGE: what the person and a project's
 * agents learned and want the next session to find.
 *
 * - `knowledge`: one entry. `project_id` NULL = global (only the person
 *   writes it). `state`: current · unverified · superseded · invalidated.
 *   `verified_by` 'owner' (the person) or an agent; the person's own entries
 *   are born verified by her. `supersedes`: on the INSERT of a replacement,
 *   the entry it replaces — `trg_knowledge_supersede` marks that one in the
 *   same statement. `version` guards every write (409 `stale`).
 * - `knowledge_events`: the history, written ONLY by triggers in the
 *   statement that changed the entry (append-only: an UPDATE is refused, and
 *   a DELETE only once its entry is gone). A purge (DELETE of the entry, the
 *   person only) drops the history with it and leaves one `purged` event
 *   with no text.
 * - `knowledge_fts`: FTS5 with external content on title and text, kept by
 *   three triggers in the writing statement, exactly like v40's
 *   `agent_messages_fts` (a removal sends 'delete' with the OLD values);
 *   `knowledgeSearchIndexOk` (dbSnapshot.ts) checks it, db:migrate-check too.
 *   The filters (owner, project) are not in the index: every read joins the
 *   entry by primary key and filters there, in the same statement.
 */
const KNOWLEDGE_DDL = [
	`CREATE TABLE IF NOT EXISTS knowledge (
		id             INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id  TEXT NOT NULL,
		project_id     TEXT,
		title          TEXT NOT NULL,
		text           TEXT NOT NULL,
		category       TEXT NOT NULL CHECK (category IN ('decision', 'procedure', 'fact', 'constraint', 'known-issue', 'preference')),
		state          TEXT NOT NULL CHECK (state IN ('current', 'unverified', 'superseded', 'invalidated')),
		superseded_by  INTEGER,
		supersedes     INTEGER,
		invalid_reason TEXT,
		source_kind    TEXT NOT NULL DEFAULT 'none' CHECK (source_kind IN ('message', 'task', 'pr', 'file', 'url', 'none')),
		source_ref     TEXT,
		external       INTEGER NOT NULL DEFAULT 0,
		author         TEXT NOT NULL,
		created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		updated_by     TEXT NOT NULL,
		verified_at    TEXT,
		verified_by    TEXT,
		version        INTEGER NOT NULL DEFAULT 1
	)`,
	// A project's list (and the global one: project_id NULL), newest change first.
	"CREATE INDEX IF NOT EXISTS idx_knowledge_project ON knowledge(owner_user_id, project_id, updated_at)",
	// Entries offered with a task (#524): by their source task.
	"CREATE INDEX IF NOT EXISTS idx_knowledge_task ON knowledge(owner_user_id, source_ref) WHERE source_kind = 'task'",
	`CREATE TABLE IF NOT EXISTS knowledge_events (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id TEXT NOT NULL,
		knowledge_id  INTEGER NOT NULL,
		project_id    TEXT,
		actor         TEXT NOT NULL,
		kind          TEXT NOT NULL,
		data          TEXT,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	)`,
	"CREATE INDEX IF NOT EXISTS idx_knowledge_events_entry ON knowledge_events(owner_user_id, knowledge_id, id)",
	// An agent's writes today (the daily cap).
	"CREATE INDEX IF NOT EXISTS idx_knowledge_events_actor ON knowledge_events(owner_user_id, actor, created_at)",
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_events_no_update BEFORE UPDATE ON knowledge_events
	BEGIN SELECT RAISE(ABORT, 'knowledge history is append-only'); END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_events_no_delete BEFORE DELETE ON knowledge_events
	WHEN EXISTS (SELECT 1 FROM knowledge k WHERE k.id = OLD.knowledge_id)
	BEGIN SELECT RAISE(ABORT, 'knowledge history is append-only'); END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_created AFTER INSERT ON knowledge
	BEGIN
		INSERT INTO knowledge_events (owner_user_id, knowledge_id, project_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.project_id, NEW.author, 'created',
			json_object('title', NEW.title, 'text', NEW.text, 'category', NEW.category, 'state', NEW.state,
				'supersedes', NEW.supersedes), NEW.created_at);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_supersede AFTER INSERT ON knowledge
	WHEN NEW.supersedes IS NOT NULL
	BEGIN
		UPDATE knowledge SET state = 'superseded', superseded_by = NEW.id, updated_at = NEW.created_at,
			updated_by = NEW.author, version = version + 1
		WHERE id = NEW.supersedes AND owner_user_id = NEW.owner_user_id;
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_changed AFTER UPDATE ON knowledge
	WHEN OLD.version IS NOT NEW.version
	BEGIN
		INSERT INTO knowledge_events (owner_user_id, knowledge_id, project_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.project_id, NEW.updated_by,
			CASE
				WHEN NEW.state = 'superseded' AND OLD.state != 'superseded' THEN 'superseded'
				WHEN NEW.state = 'invalidated' AND OLD.state != 'invalidated' THEN 'invalidated'
				WHEN NEW.verified_at IS NOT OLD.verified_at AND NEW.verified_at IS NOT NULL THEN 'verified'
				ELSE 'edited'
			END,
			json_object('title', CASE WHEN NEW.title IS NOT OLD.title THEN NEW.title END,
				'text', CASE WHEN NEW.text IS NOT OLD.text THEN NEW.text END,
				'category', CASE WHEN NEW.category IS NOT OLD.category THEN NEW.category END,
				'state', json_array(OLD.state, NEW.state),
				'supersededBy', NEW.superseded_by, 'reason', NEW.invalid_reason),
			NEW.updated_at);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_purged AFTER DELETE ON knowledge
	BEGIN
		DELETE FROM knowledge_events WHERE owner_user_id = OLD.owner_user_id AND knowledge_id = OLD.id;
		INSERT INTO knowledge_events (owner_user_id, knowledge_id, project_id, actor, kind)
		VALUES (OLD.owner_user_id, OLD.id, OLD.project_id, 'owner', 'purged');
	END`,
	`CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
		title, text,
		content = 'knowledge', content_rowid = 'id',
		tokenize = 'unicode61 remove_diacritics 2'
	)`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_fts_insert AFTER INSERT ON knowledge
	BEGIN
		INSERT INTO knowledge_fts (rowid, title, text) VALUES (NEW.id, NEW.title, NEW.text);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_fts_delete AFTER DELETE ON knowledge
	BEGIN
		INSERT INTO knowledge_fts (knowledge_fts, rowid, title, text) VALUES ('delete', OLD.id, OLD.title, OLD.text);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_fts_update AFTER UPDATE OF title, text ON knowledge
	WHEN OLD.title IS NOT NEW.title OR OLD.text IS NOT NEW.text
	BEGIN
		INSERT INTO knowledge_fts (knowledge_fts, rowid, title, text) VALUES ('delete', OLD.id, OLD.title, OLD.text);
		INSERT INTO knowledge_fts (rowid, title, text) VALUES (NEW.id, NEW.title, NEW.text);
	END`,
	"INSERT INTO knowledge_fts (knowledge_fts) VALUES ('rebuild')",
	// What [st-contexto] offered with each message (#524, 25.07): ids only, so a
	// purged entry stays counted («Entrada purgada») without its text.
	`CREATE TABLE IF NOT EXISTS knowledge_offers (
		owner_user_id TEXT NOT NULL,
		message_id    INTEGER NOT NULL,
		knowledge_id  INTEGER NOT NULL,
		agent         TEXT NOT NULL,
		task_id       INTEGER,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		PRIMARY KEY (owner_user_id, message_id, knowledge_id)
	) WITHOUT ROWID`,
	// An entry's «Ofrecida» (count and last), by the entry.
	"CREATE INDEX IF NOT EXISTS idx_knowledge_offers_entry ON knowledge_offers(owner_user_id, knowledge_id, created_at)",
	// They go with their message (a definitive deletion, #13).
	`CREATE TRIGGER IF NOT EXISTS trg_knowledge_offers_message_delete AFTER DELETE ON agent_messages
	WHEN OLD.context_sent = 1
	BEGIN
		DELETE FROM knowledge_offers WHERE owner_user_id = OLD.owner_user_id AND message_id = OLD.id;
	END`,
];

/**
 * v50 (#303). The repo-changed trigger cancelled only `open` waits. A wait
 * already met whose result is still to send (`delivery` NULL: the delivery
 * pass runs after the reading pass, and retries a refused send next round)
 * names a PR or run of the OLD repo, and its message would be built with the
 * new repo's links. Now the same statement suppresses those too, with a note.
 */
const EXTERNAL_WAITS_V50_DDL = [
	"DROP TRIGGER IF EXISTS trg_external_waits_repo_changed",
	`CREATE TRIGGER trg_external_waits_repo_changed
	AFTER UPDATE OF repo ON projects
	WHEN NEW.repo IS NOT OLD.repo
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'repo-changed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE project_id = NEW.project_id AND state = 'open';
		UPDATE external_waits SET delivery = 'suppressed',
			delivery_note = 'cambió el repositorio del proyecto antes de entregarse: no se entrega'
		WHERE project_id = NEW.project_id AND state IN ('met', 'expired') AND delivery IS NULL;
	END`,
];

/**
 * v49 (#338). A deploy wait used to compare the sha with THIS backend's build
 * (`ST_BUILD_SHA`) in every project: in another project's repo that commit
 * does not exist, so the wait stayed open for ever and showed our build. Now
 * the person chooses per project (`projects.deploy_source`): `server` (the old
 * meaning, «this backend runs it»), `github` (the latest successful deployment
 * of `deploy_env`), or NULL — then `st wait deploy` is refused. Nothing is set
 * to `server` here: the owner picks it. Open deploy waits of a project with no
 * source cannot be met: cancelled (not delivered, cancelled never is). A
 * change of source or environment cancels the open deploy waits too — they
 * were declared against what the project no longer verifies.
 */
const DEPLOY_SOURCE_DDL = [
	`UPDATE external_waits SET state = 'cancelled', reason = 'deploy-not-configured', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	 WHERE state = 'open' AND kind = 'deploy'
	 AND (SELECT p.deploy_source FROM projects p WHERE p.project_id = external_waits.project_id) IS NULL`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_deploy_source_changed
	AFTER UPDATE OF deploy_source, deploy_env ON projects
	WHEN NEW.deploy_source IS NOT OLD.deploy_source OR NEW.deploy_env IS NOT OLD.deploy_env
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'deploy-source-changed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE project_id = NEW.project_id AND state = 'open' AND kind = 'deploy';
	END`,
];

/**
 * v44. EXTERNAL WAITS (acp/externalWaits.ts, #1019 spec v1).
 *
 * - `external_waits`: one row per wait an agent declared while a message of
 *   it ran: what (`kind`, `ref` — never a repo: the repo is the project's),
 *   for whom (agent, session key = `context`/`conversation_id`, task, chain
 *   root) and how it ended. `state` open → met (with `outcome` success |
 *   failure | closed) | expired (`outcome` timeout) | cancelled (with a typed
 *   `reason`). `declared_sha` is the head first read, `head_sha` the current
 *   one; `read_error` the last failed read (retried next round); `reviewed_at`
 *   is «Dar por vista» on a held result (5C). `delivery` is what happened to the result:
 *   `suppressed` (observe/off: recorded, never delivered — not later either),
 *   `held` / `delivered` (5C). Declaring is idempotent: one OPEN row per
 *   (owner, agent, kind, ref, task).
 * - `external_wait_events`: append-only, written ONLY by the triggers below in
 *   the statement that made each change — declared, observed (the reader's
 *   summary changed), head-changed (the previous head's evaluation stays
 *   here and wakes nobody), met, expired, cancelled. Carries `project_id` so the
 *   project's record pages by its own index.
 * - The table has its FINAL shape for 5C already (#1019 review of #1043): v44
 *   was never deployed, so 5C's values are in its CHECKs now and v47 only adds
 *   columns elsewhere, indexes and triggers — no rebuild. 5C-only: kind
 *   `task-deps` (internal, no declaring message, `agent` NULL when its task has
 *   no agent assignee), outcome `not-started` (Actions did not start), delivery
 *   `stopped` (closed under the server-wide stop), `held_reason` /
 *   `held_detail` (why a result went to Pendientes).
 * - Cancellation, in the statement that closes what the wait belongs to: a
 *   task marked done, a work leaving `active`, the project archived or its repo
 *   changed, the agent deleted or moved to another project.
 */
const EXTERNAL_WAITS_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS external_waits (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id TEXT NOT NULL REFERENCES users(id),
		project_id    TEXT NOT NULL,
		agent_id      TEXT,
		agent         TEXT,
		context       TEXT,
		conversation_id TEXT,
		task_id       INTEGER,
		root_id       INTEGER,
		message_id    INTEGER,
		kind          TEXT NOT NULL CHECK (kind IN ('pr-checks', 'pr-merged', 'run', 'deploy', 'task-deps')),
		ref           TEXT NOT NULL,
		state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'met', 'expired', 'cancelled')),
		reason        TEXT,
		declared_sha  TEXT,
		head_sha      TEXT,
		observed      TEXT,
		checked_at    TEXT,
		read_error    TEXT,
		outcome       TEXT CHECK (outcome IN ('success', 'failure', 'closed', 'timeout', 'not-found', 'not-started')),
		outcome_sha   TEXT,
		outcome_json  TEXT,
		outcome_at    TEXT,
		reviewed_at   TEXT,
		delivery      TEXT CHECK (delivery IN ('suppressed', 'stopped', 'held', 'delivered')),
		delivery_note TEXT,
		delivered_message_id INTEGER,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		expires_at    TEXT NOT NULL,
		closed_at     TEXT,
		held_reason   TEXT CHECK (held_reason IN ('no-recipient', 'task-budget', 'goal-budget', 'chain-budget', 'loop')),
		held_detail   TEXT
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS idx_external_waits_one_open
		ON external_waits(owner_user_id, agent_id, kind, ref, IFNULL(task_id, 0)) WHERE state = 'open'`,
	// The reader's walk and expiry: the few open ones.
	"CREATE INDEX IF NOT EXISTS idx_external_waits_open ON external_waits(project_id, id) WHERE state = 'open'",
	"CREATE INDEX IF NOT EXISTS idx_external_waits_open_task ON external_waits(owner_user_id, task_id) WHERE state = 'open'",
	"CREATE INDEX IF NOT EXISTS idx_external_waits_open_owner ON external_waits(owner_user_id, agent_id) WHERE state = 'open'",
	"CREATE INDEX IF NOT EXISTS idx_external_waits_agent ON external_waits(owner_user_id, agent_id, id)",
	"CREATE INDEX IF NOT EXISTS idx_external_waits_held ON external_waits(owner_user_id, id) WHERE delivery = 'held' AND reviewed_at IS NULL",
	// Ajustes' record (a project's closed waits) and a task's «Esperas».
	"CREATE INDEX IF NOT EXISTS idx_external_waits_project ON external_waits(owner_user_id, project_id, id)",
	"CREATE INDEX IF NOT EXISTS idx_external_waits_task ON external_waits(owner_user_id, task_id, id) WHERE task_id IS NOT NULL",
	// Pendientes' «no se puede leer GitHub» rows: the few unreadable projects.
	"CREATE INDEX IF NOT EXISTS idx_projects_unreadable ON projects(owner_user_id, project_id) WHERE read_state = 'unreadable'",
	`CREATE TABLE IF NOT EXISTS external_wait_events (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id TEXT NOT NULL,
		project_id    TEXT NOT NULL,
		wait_id       INTEGER NOT NULL,
		kind          TEXT NOT NULL,
		sha           TEXT,
		data          TEXT,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	)`,
	"CREATE INDEX IF NOT EXISTS idx_external_wait_events_project ON external_wait_events(owner_user_id, project_id, id)",
	"CREATE INDEX IF NOT EXISTS idx_external_wait_events_wait ON external_wait_events(wait_id, id)",
	`CREATE TRIGGER IF NOT EXISTS trg_external_wait_declared
	AFTER INSERT ON external_waits
	BEGIN
		INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.project_id, NEW.id, 'declared',
			json_object('agent', NEW.agent, 'kind', NEW.kind, 'ref', NEW.ref, 'taskId', NEW.task_id, 'messageId', NEW.message_id),
			NEW.created_at);
	END`,
	// A new head: the old head's last evaluation is kept here, and wakes nobody.
	`CREATE TRIGGER IF NOT EXISTS trg_external_wait_head
	AFTER UPDATE OF head_sha ON external_waits
	WHEN OLD.head_sha IS NOT NULL AND NEW.head_sha IS NOT OLD.head_sha
	BEGIN
		INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, sha, data)
		VALUES (NEW.owner_user_id, NEW.project_id, NEW.id, 'head-changed', OLD.head_sha,
			json_object('from', OLD.head_sha, 'to', NEW.head_sha, 'lastObserved', json(OLD.observed)));
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_wait_observed
	AFTER UPDATE OF observed ON external_waits
	WHEN NEW.state = 'open' AND NEW.observed IS NOT NULL AND NEW.observed IS NOT OLD.observed
	BEGIN
		INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, sha, data)
		VALUES (NEW.owner_user_id, NEW.project_id, NEW.id, 'observed', NEW.head_sha, json(NEW.observed));
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_wait_closed
	AFTER UPDATE OF state ON external_waits
	WHEN OLD.state = 'open' AND NEW.state != 'open'
	BEGIN
		INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, sha, data, created_at)
		VALUES (NEW.owner_user_id, NEW.project_id, NEW.id, NEW.state, NEW.outcome_sha,
			json_object('outcome', NEW.outcome, 'reason', NEW.reason, 'delivery', NEW.delivery, 'note', NEW.delivery_note,
				'result', json(NEW.outcome_json)),
			COALESCE(NEW.closed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_task_done
	AFTER UPDATE OF status ON tasks
	WHEN NEW.status = 'done' AND OLD.status != 'done'
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'task-done', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE owner_user_id = NEW.owner_user_id AND task_id = NEW.id AND state = 'open';
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_work_closed
	AFTER UPDATE OF state ON agent_works
	WHEN OLD.state IN ('creating', 'active') AND NEW.state NOT IN ('creating', 'active')
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'work-closed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE owner_user_id = NEW.owner_user_id AND agent_id = NEW.agent_id AND context = NEW.id AND state = 'open';
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_project_archived
	AFTER UPDATE OF archived_at ON projects
	WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'project-archived', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE project_id = NEW.project_id AND state = 'open';
	END`,
	// A wait names a PR or run of THE project's repo: another repo makes it meaningless.
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_repo_changed
	AFTER UPDATE OF repo ON projects
	WHEN NEW.repo IS NOT OLD.repo
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'repo-changed', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE project_id = NEW.project_id AND state = 'open';
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_agent_moved
	AFTER UPDATE OF project_id ON acp_agents
	WHEN NEW.project_id IS NOT OLD.project_id
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'agent-left-project', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE owner_user_id = NEW.owner_user_id AND agent_id = NEW.agent_id AND state = 'open';
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_external_waits_agent_deleted
	AFTER DELETE ON acp_agents
	BEGIN
		UPDATE external_waits SET state = 'cancelled', reason = 'agent-deleted', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE owner_user_id = OLD.owner_user_id AND agent_id = OLD.agent_id AND state = 'open';
	END`,
];

/**
 * v47. DELIVERY OF A WAIT'S RESULT (5C, #1019 spec v1 §7–§11; #1022 task-deps).
 *
 * `external_waits` already has 5C's shape since v44 (never deployed before 5C):
 * - kind `task-deps`: an INTERNAL wait, written already met by
 *   `trg_task_deps_met` when the last open `dep` of a task closes, for its
 *   assignee; `ref` = the unblocked task, `outcome_sha` = the dep that closed
 *   it. No declaring message (`message_id` NULL) and, for a task with no
 *   assignee who is an agent of the project, no agent (held: no-recipient).
 * - outcome `not-started`: GitHub Actions did not start (`startup_failure`),
 *   reported as such and never as a failed check.
 * - `held_reason` (no-recipient | task-budget | goal-budget | chain-budget | loop) and
 *   `held_detail` (no-recipient's: work-inactive | agent-left | task-done |
 *   session-ended | no-assignee | topic-archived, #345): why a result that should have been
 *   delivered went to Pendientes instead. Held is final.
 * - delivery `stopped`: closed while the server-wide stop was on (never
 *   delivered on resuming, like `suppressed`, but told apart in the UI).
 * A met/expired wait with `delivery` NULL is a delivery still to make: the
 * reader's delivery pass sends it (acp/externalWaits.ts `deliverPending`) —
 * the closing statement already decided `suppressed` for a project that was
 * not `active` (or the server stopped), so nothing met while observing is
 * delivered later.
 *
 * `agent_messages.wait_id` / `wait_json`: the delivered message's wait and its
 * structured summary as delivered (`{id, kind, ref, outcome, outcomeSha,
 * failed, total, result: [{name, conclusion, url}]}`): the UI's variant is
 * chosen by it, never by the text. Such a request counts against the task's
 * and the goal's budget like an agent's (`trg_task_request_counted`).
 *
 * `automation_stop`: the server-wide stop (one row = stopped, admin). The
 * reader keeps reading and recording; nothing is delivered.
 */
// The delivery and note of v47's and v52's internal wait, written out: the text
// acp/waitDelivery.ts gave for ("t.project_id", "a.name") when they shipped. A
// shipped migration's SQL never comes from a runtime helper: a change to the
// helper would silently rewrite it, and a database created by initDb would get
// other triggers than one migrated in production (#1527).

const EXTERNAL_WAITS_V47_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS automation_stop (
		id         INTEGER PRIMARY KEY CHECK (id = 1),
		stopped_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		stopped_by TEXT NOT NULL
	)`,
	// The delivery pass: the few results still to deliver.
	"CREATE INDEX IF NOT EXISTS idx_external_waits_undelivered ON external_waits(id) WHERE delivery IS NULL AND state IN ('met', 'expired')",
	// The loop rule (§8): the last deliveries of one reference to one task.
	// Pendientes: a deploy that never arrived, until the person sees it (whatever its delivery).
	`CREATE INDEX IF NOT EXISTS idx_external_waits_deploy_expired ON external_waits(owner_user_id, id)
		WHERE kind = 'deploy' AND state = 'expired' AND reviewed_at IS NULL`,
	`CREATE INDEX IF NOT EXISTS idx_external_waits_delivered
		ON external_waits(owner_user_id, agent_id, kind, ref, IFNULL(task_id, 0), id) WHERE delivery = 'delivered'`,
	// A wait that is born met (task-deps) has its close in the record too.
	`CREATE TRIGGER IF NOT EXISTS trg_external_wait_born_closed
	AFTER INSERT ON external_waits
	WHEN NEW.state != 'open'
	BEGIN
		INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, sha, data, created_at)
		VALUES (NEW.owner_user_id, NEW.project_id, NEW.id, NEW.state, NEW.outcome_sha,
			json_object('outcome', NEW.outcome, 'delivery', NEW.delivery, 'note', NEW.delivery_note, 'heldReason', NEW.held_reason,
				'result', json(NEW.outcome_json)),
			COALESCE(NEW.closed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
	END`,
	// What the delivery pass decided, after the close: delivered (with the message), held (why) or suppressed.
	`CREATE TRIGGER IF NOT EXISTS trg_external_wait_delivery
	AFTER UPDATE OF delivery ON external_waits
	WHEN OLD.delivery IS NULL AND NEW.delivery IS NOT NULL AND OLD.state != 'open'
	BEGIN
		INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, sha, data)
		VALUES (NEW.owner_user_id, NEW.project_id, NEW.id, NEW.delivery, NEW.outcome_sha,
			json_object('note', NEW.delivery_note, 'heldReason', NEW.held_reason, 'heldDetail', NEW.held_detail,
				'messageId', NEW.delivered_message_id));
	END`,
	// v45's counter, plus a wait's delivery: it spends the task's and the goal's budget (§7).
	"DROP TRIGGER IF EXISTS trg_task_request_counted",
	`CREATE TRIGGER IF NOT EXISTS trg_task_request_counted
	AFTER INSERT ON agent_messages
	WHEN NEW.task_id IS NOT NULL AND NEW.kind = 'request' AND (NEW.from_id NOT IN ('owner', 'system') OR NEW.wait_id IS NOT NULL)
	BEGIN
		UPDATE tasks SET requests_used = requests_used + 1 WHERE id = NEW.task_id AND owner_user_id = NEW.owner_user_id;
		UPDATE tasks SET budget_used = budget_used + 1
		WHERE owner_user_id = NEW.owner_user_id
			AND id = (SELECT COALESCE(t.root_id, t.id) FROM tasks t WHERE t.id = NEW.task_id AND t.owner_user_id = NEW.owner_user_id);
	END`,
	// #1022: the last open dep of a task closed ⇒ an internal wait, already met,
	// for its assignee, delivered by the same pass as GitHub's (once, with
	// budget, only in an `active` project; recorded in `observe`, nothing in `off`). No assignee that is an agent of the
	// project ⇒ held, no-recipient, by the delivery pass (it emits the frame and the
	// push; a trigger cannot). In the statement that closed the dep.
	`CREATE TRIGGER IF NOT EXISTS trg_task_deps_met
	AFTER UPDATE OF status ON tasks
	WHEN NEW.status = 'done' AND OLD.status != 'done'
	BEGIN
		INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, context, conversation_id, task_id, root_id, message_id,
			kind, ref, state, outcome, outcome_sha, outcome_json, outcome_at, delivery, delivery_note, held_reason, held_detail, expires_at, closed_at)
		SELECT t.owner_user_id, t.project_id, a.agent_id, a.name, NULL, t.conversation_id, t.id, NULL, NULL,
			'task-deps', CAST(t.id AS TEXT), 'met', 'success', CAST(NEW.id AS TEXT),
			json_object('task', t.id, 'unblockedBy', NEW.id, 'assignee', t.assignee),
			strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
			-- No agent assignee: left to deliver all the same; the delivery pass holds it
			-- (no-recipient / no-assignee) and that emits the frame and the push.
			CASE WHEN EXISTS (SELECT 1 FROM automation_stop) THEN 'stopped' WHEN (SELECT p.automation FROM projects p WHERE p.project_id = t.project_id) = 'active' THEN NULL ELSE 'suppressed' END, CASE WHEN (SELECT p.automation FROM projects p WHERE p.project_id = t.project_id) = 'active' AND NOT EXISTS (SELECT 1 FROM automation_stop) THEN NULL
			WHEN EXISTS (SELECT 1 FROM automation_stop) THEN 'automatización detenida en el servidor: no se entrega'
			WHEN (SELECT p.automation FROM projects p WHERE p.project_id = t.project_id) = 'observe' THEN 'modo observación: se habría entregado a @' || COALESCE(a.name, '(nadie)')
			ELSE 'automatización apagada: no se entrega' END, NULL, NULL,
			strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		FROM task_links l
		JOIN tasks t ON t.id = l.task_id AND t.owner_user_id = l.owner_user_id
		-- An «off» project reads nothing and records nothing new (review of #1043).
		JOIN projects p ON p.project_id = t.project_id AND p.archived_at IS NULL AND p.automation != 'off'
		LEFT JOIN acp_agents a ON a.owner_user_id = t.owner_user_id AND a.name = t.assignee AND a.project_id = t.project_id
		WHERE l.kind = 'dep' AND l.ref = CAST(NEW.id AS TEXT) AND l.owner_user_id = NEW.owner_user_id
			AND t.status != 'done'
			AND NOT EXISTS (SELECT 1 FROM task_links d JOIN tasks o ON o.id = CAST(d.ref AS INTEGER) AND o.owner_user_id = d.owner_user_id
				WHERE d.task_id = t.id AND d.kind = 'dep' AND d.owner_user_id = t.owner_user_id AND o.status != 'done');
	END`,
];

/**
 * v52 (#506). `trg_task_deps_met` (v47) tells a task's assignee when its last
 * open dep CLOSES; removing that dep (`st task unlink <id> dep <otra>`) left
 * the task just as free and said nothing. The same internal wait now comes
 * from the DELETE: same kind, ref and `outcome_sha` (the dep removed), so the
 * delivery's `clientId` is the same key — once per task and dep — and the same
 * pass delivers, holds or records it. Only when the removed dep was still open
 * (a done one was not holding anything) and none is left. Not when the one who
 * removed it is the assignee itself (`updated_by`, written by tasks.unlink just
 * before the DELETE): it already knows, and the notice would spend a request of
 * the task's budget to tell it. `removed` in `outcome_json` changes the text.
 * A rebuild of `task_links` drops this trigger with the table: recreate it.
 */
const TASK_DEPS_UNLINKED_DDL: readonly string[] = [
	`CREATE TRIGGER IF NOT EXISTS trg_task_deps_unlinked
	AFTER DELETE ON task_links
	WHEN OLD.kind = 'dep'
	BEGIN
		INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, context, conversation_id, task_id, root_id, message_id,
			kind, ref, state, outcome, outcome_sha, outcome_json, outcome_at, delivery, delivery_note, held_reason, held_detail, expires_at, closed_at)
		SELECT t.owner_user_id, t.project_id, a.agent_id, a.name, NULL, t.conversation_id, t.id, NULL, NULL,
			'task-deps', CAST(t.id AS TEXT), 'met', 'success', CAST(o.id AS TEXT),
			json_object('task', t.id, 'unblockedBy', o.id, 'assignee', t.assignee, 'removed', json('true')),
			strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
			CASE WHEN EXISTS (SELECT 1 FROM automation_stop) THEN 'stopped' WHEN (SELECT p.automation FROM projects p WHERE p.project_id = t.project_id) = 'active' THEN NULL ELSE 'suppressed' END, CASE WHEN (SELECT p.automation FROM projects p WHERE p.project_id = t.project_id) = 'active' AND NOT EXISTS (SELECT 1 FROM automation_stop) THEN NULL
			WHEN EXISTS (SELECT 1 FROM automation_stop) THEN 'automatización detenida en el servidor: no se entrega'
			WHEN (SELECT p.automation FROM projects p WHERE p.project_id = t.project_id) = 'observe' THEN 'modo observación: se habría entregado a @' || COALESCE(a.name, '(nadie)')
			ELSE 'automatización apagada: no se entrega' END, NULL, NULL,
			strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		FROM tasks t
		JOIN tasks o ON o.id = CAST(OLD.ref AS INTEGER) AND o.owner_user_id = OLD.owner_user_id AND o.status != 'done'
		JOIN projects p ON p.project_id = t.project_id AND p.archived_at IS NULL AND p.automation != 'off'
		LEFT JOIN acp_agents a ON a.owner_user_id = t.owner_user_id AND a.name = t.assignee AND a.project_id = t.project_id
		WHERE t.id = OLD.task_id AND t.owner_user_id = OLD.owner_user_id AND t.status != 'done'
			AND t.updated_by IS NOT t.assignee
			AND NOT EXISTS (SELECT 1 FROM task_links d JOIN tasks q ON q.id = CAST(d.ref AS INTEGER) AND q.owner_user_id = d.owner_user_id
				WHERE d.task_id = t.id AND d.kind = 'dep' AND d.owner_user_id = t.owner_user_id AND q.status != 'done');
	END`,
];

/**
 * v40. SEARCH, SAVED MESSAGES, PINNED TOPICS (acp/search.ts, #147).
 *
 * - `agent_messages_fts`: an FTS5 index with EXTERNAL content: it stores
 *   only the index, the text is read back from `agent_messages` by rowid
 *   (= `id`). `unicode61 remove_diacritics 2`: "busqueda" finds "búsqueda".
 *   Columns: `body` (what was sent) and `result_text` (the agent's answer).
 *   Only messages: topic and task titles and file names are small tables,
 *   searched folded in the backend (no index of their own).
 * - An external-content index is only as right as the commands it is fed:
 *   SQLite never looks at the content table by itself. So the three
 *   triggers run inside the statement that writes the message (no write path
 *   can forget them) and a removal sends FTS5's 'delete' with the OLD values
 *   exactly as they were indexed — any other text leaves stale tokens that
 *   nothing detects but `messageSearchIndexOk` (dbSnapshot.ts;
 *   acp/search.sqlite.test.ts runs it after an edit, a settle and a topic
 *   deletion; db:migrate-check after the migration). The UPDATE trigger
 *   fires only when one of the two columns really changed: the claim and
 *   the state changes never touch the index.
 * - 'rebuild' fills it from every existing message; it runs AFTER the
 *   triggers exist, so even a write between two of these statements ends
 *   in an index that matches the table. Idempotent (a re-run rebuilds).
 * - The filters (owner, project, topic, archived) are NOT in the index: a
 *   search joins `agent_messages` by its primary key and filters there, so a
 *   match of another owner's message never leaves the database.
 *
 * `saved_messages`: what the person saved. NO foreign key on purpose: a
 * message deleted for good (a topic's deletion, emptying the Archive) stays
 * in the list as "ya no existe" until the person removes it — so the row
 * keeps the message's project and topic, copied when saved (a message never
 * changes either: no statement updates them), for the per-project list.
 * Ids are AUTOINCREMENT: a deleted message's id is never reused.
 *
 * `conversations.pinned_at`: a topic the person pinned (first in the rail,
 * in pin order). Archiving unpins it — by trigger, so the batch archive and
 * a project's archive (v36's trigger archives its topics) do it too — and
 * nothing re-pins it.
 */
export const MESSAGE_SEARCH_DDL: readonly string[] = [
	`CREATE VIRTUAL TABLE IF NOT EXISTS agent_messages_fts USING fts5(
		body, result_text,
		content = 'agent_messages', content_rowid = 'id',
		tokenize = 'unicode61 remove_diacritics 2'
	)`,
	`CREATE TRIGGER IF NOT EXISTS trg_agent_messages_fts_insert AFTER INSERT ON agent_messages
	BEGIN
		INSERT INTO agent_messages_fts (rowid, body, result_text) VALUES (NEW.id, NEW.body, NEW.result_text);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_agent_messages_fts_delete AFTER DELETE ON agent_messages
	BEGIN
		INSERT INTO agent_messages_fts (agent_messages_fts, rowid, body, result_text)
		VALUES ('delete', OLD.id, OLD.body, OLD.result_text);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_agent_messages_fts_update AFTER UPDATE OF body, result_text ON agent_messages
	WHEN OLD.body IS NOT NEW.body OR OLD.result_text IS NOT NEW.result_text
	BEGIN
		INSERT INTO agent_messages_fts (agent_messages_fts, rowid, body, result_text)
		VALUES ('delete', OLD.id, OLD.body, OLD.result_text);
		INSERT INTO agent_messages_fts (rowid, body, result_text) VALUES (NEW.id, NEW.body, NEW.result_text);
	END`,
	"INSERT INTO agent_messages_fts (agent_messages_fts) VALUES ('rebuild')",
	`CREATE TABLE IF NOT EXISTS saved_messages (
		owner_user_id   TEXT NOT NULL,
		message_id      INTEGER NOT NULL,
		project_id      TEXT,
		conversation_id TEXT,
		created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		PRIMARY KEY (owner_user_id, message_id)
	)`,
	"CREATE INDEX IF NOT EXISTS idx_saved_messages_owner ON saved_messages(owner_user_id, created_at, message_id)",
	"CREATE INDEX IF NOT EXISTS idx_saved_messages_project ON saved_messages(owner_user_id, project_id, created_at, message_id)",
	`CREATE TRIGGER IF NOT EXISTS trg_conversations_unpin_on_archive
	AFTER UPDATE OF archived_at ON conversations
	WHEN NEW.archived_at IS NOT NULL AND NEW.pinned_at IS NOT NULL
	BEGIN
		UPDATE conversations SET pinned_at = NULL WHERE id = NEW.id;
	END`,
];

/**
 * v35. SHARED FILES (acp/shared.ts, #894 R-C): what an agent shares with
 * `st share` (and, later, what the person attaches). The content lives once
 * per sha256 at `<WORKSPACE_ROOT>/.shared/<sha256>`, written BEFORE its row:
 * every row names a file, a file may lack a row (a failed insert, a deleted
 * row) until the explicit collection removes it.
 *
 * - `project_id` NULL: shared in a direct message; read only by the owner and
 *   the agent that shared it (`author_agent_id`).
 * - `message_id` / `conversation_id`: the message it was shared from and its
 *   topic — no foreign keys: a topic's definitive deletion removes those
 *   messages, and the file stays in the project's library.
 * - `author_agent_id` / `author_name`: the agent (id for the read rule, name
 *   as it was); both NULL = the person.
 * - `deleted_at`: logical deletion; the row stays inside the backup window so
 *   a backup taken before the deletion still finds its file.
 * - The partial index serves the per-project quota (SUM of live rows) and the
 *   library's page (newest first by id: ids only grow, so id order is date
 *   order); `idx_shared_files_sha` the collection's "is it named".
 * - `message_attachments`: what the person attached to a post, by the post's
 *   `client_id` (a team post is one message per recipient under one id).
 *   Written BEFORE the messages, so no claim can find a message without
 *   them. The claim lists them; an agent may read a file attached to a
 *   message addressed to it.
 */
export const SHARED_FILES_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS shared_files (
		id              INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id   TEXT NOT NULL REFERENCES users(id),
		project_id      TEXT REFERENCES projects(project_id),
		message_id      INTEGER,
		conversation_id TEXT,
		author_agent_id TEXT,
		author_name     TEXT,
		name            TEXT NOT NULL,
		mime            TEXT NOT NULL,
		size            INTEGER NOT NULL CHECK (size >= 0),
		sha256          TEXT NOT NULL CHECK (length(sha256) = 64),
		created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		deleted_at      TEXT
	)`,
	`CREATE INDEX IF NOT EXISTS idx_shared_files_project
		ON shared_files(owner_user_id, project_id, id) WHERE deleted_at IS NULL`,
	"CREATE INDEX IF NOT EXISTS idx_shared_files_sha ON shared_files(sha256)",
	`CREATE TABLE IF NOT EXISTS message_attachments (
		owner_user_id TEXT NOT NULL,
		client_id     TEXT NOT NULL,
		shared_id     INTEGER NOT NULL,
		PRIMARY KEY (owner_user_id, client_id, shared_id)
	) WITHOUT ROWID`,
	"CREATE INDEX IF NOT EXISTS idx_message_attachments_shared ON message_attachments(shared_id)",
];

// A link bumps its task's version and leaves one event (v29). A constant: v45
// rebuilds `task_links` (a new CHECK) and the trigger goes with the table.
const TASK_LINK_ADDED_TRIGGER = `CREATE TRIGGER IF NOT EXISTS trg_task_link_added
	AFTER INSERT ON task_links
	WHEN NOT EXISTS (SELECT 1 FROM task_events e WHERE e.owner_user_id = NEW.owner_user_id AND e.task_id = NEW.task_id
		AND e.kind = 'link' AND json_extract(e.data, '$.kind') = NEW.kind AND json_extract(e.data, '$.ref') = NEW.ref)
	BEGIN
		UPDATE tasks SET version = version + 1, updated_at = NEW.created_at, updated_by = NEW.created_by
		WHERE id = NEW.task_id AND owner_user_id = NEW.owner_user_id;
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.task_id, NEW.created_by, 'link', json_object('kind', NEW.kind, 'ref', NEW.ref), NEW.created_at);
	END`;

/**
 * v29. TASKS (acp/tasks.ts, issue #794 §2–§4): what a project's agents are
 * working on, declared by them or by the person. A root (`parent_id` NULL) is
 * a goal or a loose task and carries the `coordinator`; a child has one level
 * only (its parent is a root — enforced by the creating statement) and uses
 * its root's coordinator. `status` is only what was DECLARED; what is really
 * happening is derived on read from the messages (`agent_messages.task_id`),
 * questions and linked works, and never written over it.
 *
 * - `origin_key`: the person's request a goal was created for (`c:<client_id>`
 *   of the person's root message, or `m:<id>` without one), computed by the
 *   backend from the message the agent is running — never an argument. Unique
 *   per owner: two agents given the same team request get ONE goal.
 * - `version`: every write is `UPDATE … WHERE version = ?` (409 stale).
 * - Budgets (§5): a root's `budget_limit`/`budget_used` count the agent →
 *   agent requests of the whole goal, `requests_limit` (NULL = ACP_TASK_BUDGET)
 *   /`requests_used` those of one task; only the person raises a limit.
 * - `updated_by`: the actor of the last write — what the history trigger records.
 * - `task_events` is append-only and written ONLY by these triggers, in the
 *   statement that made the change (`dbQuery` has no transaction across
 *   calls). It has no FK, and the triggers skip a creation or link whose event
 *   already exists, so rows written again into an empty schema after their
 *   events neither duplicate history nor bump a version. A new task id never
 *   has events (AUTOINCREMENT).
 * - A link is added by `INSERT … SELECT … WHERE version = ?`: its trigger bumps
 *   the task's version, so two concurrent writes on one version cannot both land.
 */
export const ACP_TASKS_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS tasks (
		id                INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id     TEXT NOT NULL REFERENCES users(id),
		project_id        TEXT NOT NULL REFERENCES projects(project_id),
		parent_id         INTEGER REFERENCES tasks(id),
		title             TEXT NOT NULL,
		description       TEXT NOT NULL DEFAULT '',
		assignee          TEXT,
		reviewer          TEXT,
		coordinator       TEXT,
		priority          TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
		status            TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'review', 'done')),
		blocked_reason    TEXT,
		version           INTEGER NOT NULL DEFAULT 1,
		origin_key        TEXT,
		origin_message_id INTEGER,
		conversation_id   TEXT,
		budget_limit      INTEGER,
		budget_used       INTEGER NOT NULL DEFAULT 0,
		requests_used     INTEGER NOT NULL DEFAULT 0,
		requests_limit    INTEGER,
		created_by        TEXT NOT NULL,
		updated_by        TEXT NOT NULL,
		created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		done_at           TEXT,
		done_by           TEXT,
		CHECK (parent_id IS NULL OR (coordinator IS NULL AND origin_key IS NULL AND budget_limit IS NULL))
	)`,
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_origin ON tasks(owner_user_id, origin_key) WHERE origin_key IS NOT NULL",
	"CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(owner_user_id, parent_id)",
	// The board: open tasks of a project by id, done ones newest first.
	"CREATE INDEX IF NOT EXISTS idx_tasks_open ON tasks(owner_user_id, project_id, id) WHERE status != 'done'",
	"CREATE INDEX IF NOT EXISTS idx_tasks_done ON tasks(owner_user_id, project_id, done_at, id) WHERE status = 'done'",
	`CREATE TABLE IF NOT EXISTS task_links (
		owner_user_id TEXT NOT NULL,
		task_id       INTEGER NOT NULL REFERENCES tasks(id),
		kind          TEXT NOT NULL CHECK (kind IN ('work', 'pr', 'dep', 'external')),
		ref           TEXT NOT NULL,
		created_by    TEXT NOT NULL,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		PRIMARY KEY (task_id, kind, ref)
	)`,
	// Which tasks name a work / depend on a task. Owner LAST: with it first the
	// planner took this index for a task's links (an owner-wide range).
	"CREATE INDEX IF NOT EXISTS idx_task_links_ref ON task_links(kind, ref, owner_user_id)",
	`CREATE TABLE IF NOT EXISTS task_events (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id TEXT NOT NULL,
		task_id       INTEGER NOT NULL,
		actor         TEXT NOT NULL,
		kind          TEXT NOT NULL,
		data          TEXT,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	)`,
	"CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(owner_user_id, task_id, id)",
	// A task's messages (PR 3's derived state): what is active, interrupted and
	// unreviewed, and its whole activity — each bounded by the task.
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_task ON agent_messages(owner_user_id, task_id, id) WHERE task_id IS NOT NULL",
	`CREATE INDEX IF NOT EXISTS idx_agent_messages_task_active ON agent_messages(owner_user_id, task_id)
		WHERE task_id IS NOT NULL AND state IN ('pending', 'running')`,
	`CREATE INDEX IF NOT EXISTS idx_agent_messages_task_unreviewed ON agent_messages(owner_user_id, task_id)
		WHERE task_id IS NOT NULL AND state = 'uncertain' AND reviewed_at IS NULL`,
	// R21's pending reads (released with v29): an agent's messages page
	// (`GET /messages?agent=`, what `st list` reads) is two bounded ranges —
	// to it and from it, each newest first by id — instead of every message
	// to or from it; a request's reply is found by `reply_to` (settle, the
	// unfinished notice) instead of the owner's whole history.
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_to ON agent_messages(owner_user_id, to_id, id)",
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_reply ON agent_messages(owner_user_id, reply_to) WHERE reply_to IS NOT NULL",
	`CREATE TRIGGER IF NOT EXISTS trg_task_created
	AFTER INSERT ON tasks
	WHEN NOT EXISTS (SELECT 1 FROM task_events e WHERE e.owner_user_id = NEW.owner_user_id AND e.task_id = NEW.id AND e.kind = 'created')
	BEGIN
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.created_by, 'created',
			json_object('title', NEW.title, 'parentId', NEW.parent_id, 'assignee', NEW.assignee, 'reviewer', NEW.reviewer,
				'coordinator', NEW.coordinator, 'priority', NEW.priority, 'status', NEW.status, 'originKey', NEW.origin_key),
			NEW.created_at);
	END`,
	// One event per write that changed something tracked: its headline kind and
	// every changed field as [old, new]. A bare version bump (a link) adds none.
	// The changed fields come from json_each over [field, old, new] triples, not
	// from a UNION ALL of one SELECT per field.
	`CREATE TRIGGER IF NOT EXISTS trg_task_updated
	AFTER UPDATE ON tasks
	WHEN OLD.title IS NOT NEW.title OR OLD.description IS NOT NEW.description OR OLD.assignee IS NOT NEW.assignee
		OR OLD.reviewer IS NOT NEW.reviewer OR OLD.coordinator IS NOT NEW.coordinator OR OLD.priority IS NOT NEW.priority
		OR OLD.status IS NOT NEW.status OR OLD.blocked_reason IS NOT NEW.blocked_reason OR OLD.budget_limit IS NOT NEW.budget_limit
		OR OLD.requests_limit IS NOT NEW.requests_limit
	BEGIN
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.updated_by,
			CASE
				WHEN NEW.status = 'done' AND OLD.status != 'done' THEN 'approved'
				WHEN OLD.status = 'done' AND NEW.status != 'done' THEN 'reopened'
				WHEN NEW.coordinator IS NOT OLD.coordinator THEN 'coordinator'
				WHEN NEW.assignee IS NOT OLD.assignee THEN 'assigned'
				WHEN NEW.status != OLD.status THEN 'status'
				WHEN NEW.blocked_reason IS NOT OLD.blocked_reason THEN CASE WHEN NEW.blocked_reason IS NULL THEN 'unblocked' ELSE 'blocked' END
				WHEN NEW.budget_limit IS NOT OLD.budget_limit OR NEW.requests_limit IS NOT OLD.requests_limit THEN 'budget'
				ELSE 'updated'
			END,
			(SELECT json_group_object(f, json_array(o, n)) FROM (
				SELECT json_extract(value, '$[0]') AS f, json_extract(value, '$[1]') AS o, json_extract(value, '$[2]') AS n
				FROM json_each(json_array(
					json_array('title', OLD.title, NEW.title),
					json_array('description', OLD.description, NEW.description),
					json_array('assignee', OLD.assignee, NEW.assignee),
					json_array('reviewer', OLD.reviewer, NEW.reviewer),
					json_array('coordinator', OLD.coordinator, NEW.coordinator),
					json_array('priority', OLD.priority, NEW.priority),
					json_array('status', OLD.status, NEW.status),
					json_array('blockedReason', OLD.blocked_reason, NEW.blocked_reason),
					json_array('budgetLimit', OLD.budget_limit, NEW.budget_limit),
					json_array('requestsLimit', OLD.requests_limit, NEW.requests_limit)
				))
			) WHERE o IS NOT n),
			NEW.updated_at);
	END`,
	TASK_LINK_ADDED_TRIGGER,
	// The budgets (§5): an agent's request in a task counts against that task
	// (`requests_used`) and its root (`budget_used`), in the INSERT itself. The
	// person's and the system's messages, and replies, count nothing. Counters
	// are not declared state: no version bump, no event.
	`CREATE TRIGGER IF NOT EXISTS trg_task_request_counted
	AFTER INSERT ON agent_messages
	WHEN NEW.task_id IS NOT NULL AND NEW.kind = 'request' AND NEW.from_id NOT IN ('owner', 'system')
	BEGIN
		UPDATE tasks SET requests_used = requests_used + 1 WHERE id = NEW.task_id AND owner_user_id = NEW.owner_user_id;
		UPDATE tasks SET budget_used = budget_used + 1
		WHERE owner_user_id = NEW.owner_user_id
			AND id = (SELECT COALESCE(t.parent_id, t.id) FROM tasks t WHERE t.id = NEW.task_id AND t.owner_user_id = NEW.owner_user_id);
	END`,
	// v27's reply trigger, plus the task: the reply to a request in a task is in it.
	"DROP TRIGGER IF EXISTS trg_agent_message_reply",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request'
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth, context, root_id, conversation_id, task_id)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending', NEW.project_id, MAX(NEW.depth - 1, 0), NEW.from_context, NEW.root_id, NEW.conversation_id, NEW.task_id);
	END`,
];

/**
 * v45. HIERARCHY (Etapa 5E, issue #1022 + its Addendum 1): epic / story /
 * task / bug on the same `tasks` table. No rebuild of `tasks` (a DROP and
 * RENAME with no transaction across statements, foreign keys and the id
 * sequence at stake): new columns only, every id, version and event kept.
 *
 * - `type`: epic > story > task > bug — a parent's rank is STRICTLY greater,
 *   so there is no cycle, the depth is at most 4 and no level is required.
 *   Parent and child of the same project. Checked by the writing statements
 *   and, as the last word, by the BEFORE triggers below (`RAISE` = not applied).
 * - `root_id`: the element's root (its own id for a root), so the budget check
 *   in the INSERT and the coordinator's authority stay a read by key. Written
 *   by the statement for a child and by `trg_task_root` for a root (its id is
 *   not known before the INSERT; RETURNING shows NULL then — `taskView` reads
 *   NULL as its own id). A reparent rewrites it for the whole subtree in one
 *   statement (acp/tasks.ts `reparent`).
 * - `resolution`: how a `done` element was closed — done / wontdo / duplicate
 *   (`duplicate_of` = the original, and the `duplicates` link written by
 *   `trg_task_duplicate` in the same statement). NULL while open.
 * - `archived_at`: an epic `done` taken out of the default view; reversible.
 * - `task_links.kind` gains `relates` and `duplicates`: its CHECK changes, so
 *   that table (no ids of its own, nothing references it) IS rebuilt, in
 *   restartable steps (`rebuildTaskLinks`).
 * - Backfill: a root with an `origin_key` or with children → epic; every
 *   other row stays `task`; `resolution = 'done'` on what is already done.
 *   Before the new history trigger exists, so it writes no event.
 */
export const ACP_TASK_HIERARCHY_COLUMNS: readonly string[] = [
	"type TEXT NOT NULL DEFAULT 'task' CHECK (type IN ('epic', 'story', 'task', 'bug'))",
	"root_id INTEGER",
	"resolution TEXT CHECK (resolution IN ('done', 'wontdo', 'duplicate'))",
	"duplicate_of INTEGER",
	"archived_at TEXT",
];

export const ACP_TASK_HIERARCHY_BACKFILL: readonly string[] = [
	`UPDATE tasks SET type = 'epic' WHERE parent_id IS NULL AND type = 'task'
		AND (origin_key IS NOT NULL OR EXISTS (SELECT 1 FROM tasks c WHERE c.owner_user_id = tasks.owner_user_id AND c.parent_id = tasks.id))`,
	"UPDATE tasks SET root_id = COALESCE(parent_id, id) WHERE root_id IS NULL",
	"UPDATE tasks SET resolution = 'done' WHERE status = 'done' AND resolution IS NULL",
];

const TASK_LINKS_V43 = `CREATE TABLE task_links_v45 (
		owner_user_id TEXT NOT NULL,
		task_id       INTEGER NOT NULL REFERENCES tasks(id),
		kind          TEXT NOT NULL CHECK (kind IN ('work', 'pr', 'dep', 'external', 'relates', 'duplicates')),
		ref           TEXT NOT NULL,
		created_by    TEXT NOT NULL,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		PRIMARY KEY (task_id, kind, ref)
	)`;

/**
 * `task_links` with the v45 CHECK. Each step can be cut short and the
 * migration run again: the copy is made whole before the old table is
 * dropped, and a copy without its original is renamed into place.
 */
async function rebuildTaskLinks(): Promise<void> {
	const sqlOf = async (name: string) =>
		(
			await dbQuery<{ sql: string }>(
				"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
				[name],
			)
		).results[0]?.sql ?? null;
	const cur = await sqlOf("task_links");
	if (cur !== null && !cur.includes("'relates'")) {
		await dbQuery("DROP TABLE IF EXISTS task_links_v45");
		await dbQuery(TASK_LINKS_V43);
		await dbQuery(
			`INSERT INTO task_links_v45 (owner_user_id, task_id, kind, ref, created_by, created_at)
			 SELECT owner_user_id, task_id, kind, ref, created_by, created_at FROM task_links`,
		);
		await dbQuery("DROP TABLE task_links");
	}
	if ((await sqlOf("task_links")) === null && (await sqlOf("task_links_v45")) !== null)
		await dbQuery("ALTER TABLE task_links_v45 RENAME TO task_links");
	await dbQuery(
		"CREATE INDEX IF NOT EXISTS idx_task_links_ref ON task_links(kind, ref, owner_user_id)",
	);
	await dbQuery(TASK_LINK_ADDED_TRIGGER);
}

// A type's rank in v45's triggers (a parent's strictly greater than its child's),
// written out like v47's delivery above; the runtime's copy is acp/tasks.ts's RANK_SQL.
export const ACP_TASK_HIERARCHY_DDL: readonly string[] = [
	// The archived epics of a project, newest first («Archivadas (N)»).
	`CREATE INDEX IF NOT EXISTS idx_tasks_archived ON tasks(owner_user_id, project_id, archived_at, id)
		WHERE archived_at IS NOT NULL`,
	`CREATE TRIGGER IF NOT EXISTS trg_task_rank_insert
	BEFORE INSERT ON tasks
	WHEN NEW.parent_id IS NOT NULL
	BEGIN
		SELECT RAISE(ABORT, 'hierarchy') WHERE NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = NEW.parent_id
			AND p.owner_user_id = NEW.owner_user_id AND p.project_id = NEW.project_id AND (CASE p.type WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END) > (CASE NEW.type WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END));
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_task_rank_update
	BEFORE UPDATE OF parent_id, type, project_id ON tasks
	BEGIN
		SELECT RAISE(ABORT, 'hierarchy') WHERE NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = NEW.parent_id
			AND p.owner_user_id = NEW.owner_user_id AND p.project_id = NEW.project_id AND (CASE p.type WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END) > (CASE NEW.type WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END));
		SELECT RAISE(ABORT, 'hierarchy') WHERE EXISTS (SELECT 1 FROM tasks c WHERE c.owner_user_id = NEW.owner_user_id
			AND c.parent_id = NEW.id AND (CASE c.type WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END) >= (CASE NEW.type WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END));
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_task_root
	AFTER INSERT ON tasks
	WHEN NEW.root_id IS NULL
	BEGIN
		UPDATE tasks SET root_id = COALESCE((SELECT p.root_id FROM tasks p WHERE p.id = NEW.parent_id), NEW.id) WHERE id = NEW.id;
	END`,
	// Closing as a duplicate links the original in the same statement.
	`CREATE TRIGGER IF NOT EXISTS trg_task_duplicate
	AFTER UPDATE OF resolution ON tasks
	WHEN NEW.resolution = 'duplicate' AND OLD.resolution IS NOT 'duplicate' AND NEW.duplicate_of IS NOT NULL
	BEGIN
		INSERT OR IGNORE INTO task_links (owner_user_id, task_id, kind, ref, created_by, created_at)
		VALUES (NEW.owner_user_id, NEW.id, 'duplicates', CAST(NEW.duplicate_of AS TEXT), NEW.updated_by, NEW.updated_at);
	END`,
	"DROP TRIGGER IF EXISTS trg_task_created",
	`CREATE TRIGGER IF NOT EXISTS trg_task_created
	AFTER INSERT ON tasks
	WHEN NOT EXISTS (SELECT 1 FROM task_events e WHERE e.owner_user_id = NEW.owner_user_id AND e.task_id = NEW.id AND e.kind = 'created')
	BEGIN
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.created_by, 'created',
			json_object('title', NEW.title, 'type', NEW.type, 'parentId', NEW.parent_id, 'assignee', NEW.assignee, 'reviewer', NEW.reviewer,
				'coordinator', NEW.coordinator, 'priority', NEW.priority, 'status', NEW.status, 'originKey', NEW.origin_key),
			NEW.created_at);
	END`,
	// v29's history trigger with the hierarchy's fields and headlines: a close
	// with another resolution than `done` is `resolution`, a new parent
	// `reparented` (with the coordinator and limit a root hands over, and its
	// consumption, `budgetUsed`), a new type `type-changed`.
	"DROP TRIGGER IF EXISTS trg_task_updated",
	`CREATE TRIGGER IF NOT EXISTS trg_task_updated
	AFTER UPDATE ON tasks
	WHEN OLD.title IS NOT NEW.title OR OLD.description IS NOT NEW.description OR OLD.assignee IS NOT NEW.assignee
		OR OLD.reviewer IS NOT NEW.reviewer OR OLD.coordinator IS NOT NEW.coordinator OR OLD.priority IS NOT NEW.priority
		OR OLD.status IS NOT NEW.status OR OLD.blocked_reason IS NOT NEW.blocked_reason OR OLD.budget_limit IS NOT NEW.budget_limit
		OR OLD.requests_limit IS NOT NEW.requests_limit OR OLD.type IS NOT NEW.type OR OLD.parent_id IS NOT NEW.parent_id
		OR OLD.resolution IS NOT NEW.resolution OR OLD.archived_at IS NOT NEW.archived_at
	BEGIN
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at)
		VALUES (NEW.owner_user_id, NEW.id, NEW.updated_by,
			CASE
				WHEN NEW.status = 'done' AND OLD.status != 'done' THEN
					CASE WHEN NEW.resolution IS NOT NULL AND NEW.resolution != 'done' THEN 'resolution' ELSE 'approved' END
				WHEN OLD.status = 'done' AND NEW.status != 'done' THEN 'reopened'
				WHEN NEW.parent_id IS NOT OLD.parent_id THEN 'reparented'
				WHEN NEW.type IS NOT OLD.type THEN 'type-changed'
				WHEN NEW.archived_at IS NOT OLD.archived_at THEN CASE WHEN NEW.archived_at IS NULL THEN 'unarchived' ELSE 'archived' END
				WHEN NEW.coordinator IS NOT OLD.coordinator THEN 'coordinator'
				WHEN NEW.assignee IS NOT OLD.assignee THEN 'assigned'
				WHEN NEW.status != OLD.status THEN 'status'
				WHEN NEW.blocked_reason IS NOT OLD.blocked_reason THEN CASE WHEN NEW.blocked_reason IS NULL THEN 'unblocked' ELSE 'blocked' END
				WHEN NEW.budget_limit IS NOT OLD.budget_limit OR NEW.requests_limit IS NOT OLD.requests_limit THEN 'budget'
				ELSE 'updated'
			END,
			(SELECT json_group_object(f, json_array(o, n)) FROM (
				SELECT json_extract(value, '$[0]') AS f, json_extract(value, '$[1]') AS o, json_extract(value, '$[2]') AS n
				FROM json_each(json_array(
					json_array('title', OLD.title, NEW.title),
					json_array('description', OLD.description, NEW.description),
					json_array('assignee', OLD.assignee, NEW.assignee),
					json_array('reviewer', OLD.reviewer, NEW.reviewer),
					json_array('coordinator', OLD.coordinator, NEW.coordinator),
					json_array('priority', OLD.priority, NEW.priority),
					json_array('status', OLD.status, NEW.status),
					json_array('blockedReason', OLD.blocked_reason, NEW.blocked_reason),
					json_array('budgetLimit', OLD.budget_limit, NEW.budget_limit),
					json_array('requestsLimit', OLD.requests_limit, NEW.requests_limit),
					json_array('type', OLD.type, NEW.type),
					json_array('parentId', OLD.parent_id, NEW.parent_id),
					json_array('rootId', OLD.root_id, NEW.root_id),
					json_array('budgetUsed', OLD.budget_used, NEW.budget_used),
					json_array('resolution', OLD.resolution, NEW.resolution),
					json_array('duplicateOf', OLD.duplicate_of, NEW.duplicate_of),
					json_array('archivedAt', OLD.archived_at, NEW.archived_at)
				))
			) WHERE o IS NOT n),
			NEW.updated_at);
	END`,
	// A removed link (Quitar relación): its task's version moves and the history keeps it.
	`CREATE TRIGGER IF NOT EXISTS trg_task_link_removed
	AFTER DELETE ON task_links
	BEGIN
		UPDATE tasks SET version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE id = OLD.task_id AND owner_user_id = OLD.owner_user_id;
		-- The actor: acp/tasks.ts unlink writes it on the element just before.
		INSERT INTO task_events (owner_user_id, task_id, actor, kind, data)
		VALUES (OLD.owner_user_id, OLD.task_id,
			COALESCE((SELECT updated_by FROM tasks WHERE id = OLD.task_id AND owner_user_id = OLD.owner_user_id), 'owner'),
			'unlink', json_object('kind', OLD.kind, 'ref', OLD.ref));
	END`,
	// v29's counter by the root (`root_id`), however deep the task.
	"DROP TRIGGER IF EXISTS trg_task_request_counted",
	`CREATE TRIGGER IF NOT EXISTS trg_task_request_counted
	AFTER INSERT ON agent_messages
	WHEN NEW.task_id IS NOT NULL AND NEW.kind = 'request' AND NEW.from_id NOT IN ('owner', 'system')
	BEGIN
		UPDATE tasks SET requests_used = requests_used + 1 WHERE id = NEW.task_id AND owner_user_id = NEW.owner_user_id;
		UPDATE tasks SET budget_used = budget_used + 1
		WHERE owner_user_id = NEW.owner_user_id
			AND id = (SELECT COALESCE(t.root_id, t.id) FROM tasks t WHERE t.id = NEW.task_id AND t.owner_user_id = NEW.owner_user_id);
	END`,
];

/** What existing data already breaks of the v45 rules: reported, never corrected (Addendum 2, G3). */
export interface TaskHierarchyReport {
	/** Done parents with an open child. */
	doneWithOpen: number[];
	/** Elements in a cycle of `dep`. */
	depCycles: number[];
	/** Elements with a `dep` on one of their ancestors (their parent or root, in v44 data). */
	depOnAncestor: number[];
}

const REPORT_IDS = 50;

async function taskHierarchyReport(): Promise<TaskHierarchyReport> {
	const ids = async (sql: string) =>
		(await dbQuery<{ id: number }>(sql)).results.map((r) => Number(r.id));
	return {
		doneWithOpen: await ids(`SELECT DISTINCT p.id FROM tasks p JOIN tasks c ON c.parent_id = p.id
			WHERE p.status = 'done' AND c.status != 'done' ORDER BY p.id LIMIT ${REPORT_IDS}`),
		depCycles: await ids(`WITH RECURSIVE r(start, id) AS (
				SELECT task_id, CAST(ref AS INTEGER) FROM task_links WHERE kind = 'dep'
				UNION SELECT r.start, CAST(l.ref AS INTEGER) FROM r JOIN task_links l ON l.task_id = r.id AND l.kind = 'dep')
			SELECT DISTINCT start AS id FROM r WHERE id = start ORDER BY start LIMIT ${REPORT_IDS}`),
		depOnAncestor: await ids(`WITH RECURSIVE up(task, id) AS (
				SELECT t.id, t.parent_id FROM tasks t WHERE t.parent_id IS NOT NULL
				UNION SELECT up.task, u.parent_id FROM up JOIN tasks u ON u.id = up.id WHERE u.parent_id IS NOT NULL)
			SELECT DISTINCT l.task_id AS id FROM task_links l JOIN up ON up.task = l.task_id AND up.id = CAST(l.ref AS INTEGER)
			WHERE l.kind = 'dep' ORDER BY l.task_id LIMIT ${REPORT_IDS}`),
	};
}

export async function applyTaskHierarchy(): Promise<TaskHierarchyReport> {
	for (const c of ACP_TASK_HIERARCHY_COLUMNS) await addColumnIfMissing("tasks", c);
	await dbBatch([...ACP_TASK_HIERARCHY_BACKFILL]);
	await rebuildTaskLinks();
	await dbBatch([...ACP_TASK_HIERARCHY_DDL]);
	// The rules hold for new writes; what the data already breaks is said, not fixed (G3).
	const report = await taskHierarchyReport();
	const said = (what: string, list: number[]) =>
		list.length
			? `${what}: ${list.length}${list.length >= REPORT_IDS ? "+" : ""} (#${list.join(", #")})`
			: "";
	const lines = [
		said("done parents with an open child", report.doneWithOpen),
		said("elements in a dep cycle", report.depCycles),
		said("elements with a dep on an ancestor", report.depOnAncestor),
	].filter(Boolean);
	if (lines.length)
		logger.warn(
			`[db] v45: existing tasks that break the new rules (left as they are): ${lines.join("; ")}`,
		);
	return report;
}

/** v46: v29's reply trigger, except for a notice (`notice = 1`): its sender is not woken. */
export const ACP_NOTICE_DDL: readonly string[] = [
	"DROP TRIGGER IF EXISTS trg_agent_message_reply",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request' AND NEW.notice = 0
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth, context, root_id, conversation_id, task_id)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending', NEW.project_id, MAX(NEW.depth - 1, 0), NEW.from_context, NEW.root_id, NEW.conversation_id, NEW.task_id);
	END`,
];

/**
 * v28. Indexes only (the hot reads walked whole histories). Each serves a read
 * that runs on every change of a message:
 *
 * - `(owner, conversation, created_at)` / `(owner, conversation, finished_at)`:
 *   a topic's unread count (conversations.ts `UNREAD`) is two counts, each a
 *   range after `read_at` — a topic already read reads ≈ 0 rows instead of
 *   all of its messages. The second one also drives the inbox's results.
 * - the partial `uncertain` index: `needsAction`'s first EXISTS and the
 *   inbox's interrupted runs read only runs nobody reviewed yet.
 * - `agent_questions(owner, state)`: the open questions (`/agents`, inbox,
 *   `needsAction`) without every question the owner ever got.
 */
export const ACP_READ_INDEXES_DDL: readonly string[] = [
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_conv_created ON agent_messages(owner_user_id, conversation_id, created_at)",
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_conv_finished ON agent_messages(owner_user_id, conversation_id, finished_at)",
	`CREATE INDEX IF NOT EXISTS idx_agent_messages_unreviewed ON agent_messages(owner_user_id, conversation_id)
		WHERE state = 'uncertain' AND reviewed_at IS NULL`,
	"CREATE INDEX IF NOT EXISTS idx_agent_questions_state ON agent_questions(owner_user_id, state)",
];

/**
 * v27. A CONVERSATION is a topic of a project (acp/conversations.ts): the
 * person's messages are posted in one, and everything they set off — the
 * agents' consults, the replies, the notices of an unfinished request, the
 * questions to the person (through their message) and the recovery report
 * after an interrupted run — stays in it. `agent_messages.conversation_id`
 * NULL = the Archive (direct chats and the old Project Chat), read-only.
 *
 * - The reply trigger copies the request's conversation, as it copies its scope.
 * - `last_activity_at` is moved by triggers on every row written in the
 *   conversation and every terminal state, so no write path can forget it.
 * - `read_at`: the newest thing the person has seen in it (an ISO time, see
 *   conversations.ts for why a time and not a message id); it only advances.
 * - `recipients`: the recipients of the person's last post in it (JSON
 *   `{"agents":[…]}` or `{"team":true}`), shown again as the next post's.
 * - `team` on a message: it was sent to "the whole team", resolved at send
 *   into one row per agent of the project.
 * - `reviewed_at`: the person reviewed an `uncertain` run and chose NOT to
 *   requeue it (a requeue clears it). `recovery_of`: on the runner's system
 *   message after a restart, the interrupted message it reports on.
 */
export const ACP_CONVERSATIONS_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS conversations (
		id                TEXT PRIMARY KEY,
		owner_user_id     TEXT NOT NULL REFERENCES users(id),
		project_id        TEXT NOT NULL REFERENCES projects(project_id),
		title             TEXT NOT NULL,
		client_request_id TEXT NOT NULL,
		request_hash      TEXT NOT NULL,
		created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		last_activity_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		archived_at       TEXT,
		read_at           TEXT,
		recipients        TEXT,
		UNIQUE (owner_user_id, client_request_id)
	)`,
	"CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(owner_user_id, project_id, last_activity_at)",
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_conversation ON agent_messages(owner_user_id, conversation_id, id)",
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_recovery ON agent_messages(owner_user_id, recovery_of)",
	`CREATE TRIGGER IF NOT EXISTS trg_conversation_activity_insert
	AFTER INSERT ON agent_messages WHEN NEW.conversation_id IS NOT NULL
	BEGIN
		UPDATE conversations SET last_activity_at = MAX(last_activity_at, NEW.created_at)
		WHERE id = NEW.conversation_id AND owner_user_id = NEW.owner_user_id;
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_conversation_activity_state
	AFTER UPDATE OF state ON agent_messages
	WHEN NEW.conversation_id IS NOT NULL AND OLD.state != NEW.state AND NEW.state IN ('done', 'failed', 'uncertain')
	BEGIN
		UPDATE conversations SET last_activity_at = MAX(last_activity_at, COALESCE(NEW.finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
		WHERE id = NEW.conversation_id AND owner_user_id = NEW.owner_user_id;
	END`,
	"DROP TRIGGER IF EXISTS trg_agent_message_reply",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request'
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth, context, root_id, conversation_id)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending', NEW.project_id, MAX(NEW.depth - 1, 0), NEW.from_context, NEW.root_id, NEW.conversation_id);
	END`,
];

/**
 * v25. Depth measures NESTING only: a request an agent sends while working on
 * a message of depth d has depth d + 1, and the reply brings the asker back to
 * d (request.depth − 1) — so rounds of consult and answer between two agents
 * never pile up depth, while a chain where each consult starts another still
 * stops at ACP_MAX_DEPTH.
 *
 * `root_id` is the person's message a chain started from (copied to every
 * request and reply of the chain; NULL on the root itself and on system
 * messages). It bounds the ROUNDS: past ACP_MAX_CHAIN agent requests under one
 * root, an agent's send is refused (acp/agents.ts). A new message from the
 * person is a new root.
 */
/**
 * v26. A named execution context exists only as a WORK (acp/works.ts): the
 * backend creates its git worktree `.st/ctx/<id>` on branch `work/<id>` in the
 * agent's container before its first message. Rows are never deleted — an id
 * is never reused, not even after `cleaned`, so no old ACP session of that
 * context (`.st/acp/ctx/<id>.json`) is ever picked up again. `port_base`: the
 * work's 100 ports (20000 + 100·k), unique among the agent's works that are
 * not `cleaned` (the partial index is what makes the allocation atomic).
 */
export const ACP_WORKS_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS agent_works (
		owner_user_id TEXT NOT NULL REFERENCES users(id),
		id            TEXT NOT NULL,
		agent_id      TEXT NOT NULL REFERENCES acp_agents(agent_id) ON DELETE CASCADE,
		project_id    TEXT,
		branch        TEXT NOT NULL,
		base_sha      TEXT,
		port_base     INTEGER NOT NULL,
		state         TEXT NOT NULL CHECK (state IN ('creating', 'active', 'closed', 'cleanup-pending', 'cleaned')),
		note          TEXT,
		created_by    TEXT NOT NULL,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		closed_at     TEXT,
		cleaned_at    TEXT,
		PRIMARY KEY (owner_user_id, id)
	)`,
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_works_port ON agent_works(agent_id, port_base) WHERE state != 'cleaned'",
];

export const ACP_CHAIN_DDL: readonly string[] = [
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_root ON agent_messages(owner_user_id, root_id)",
	"DROP TRIGGER IF EXISTS trg_agent_message_reply",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request'
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth, context, root_id)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending', NEW.project_id, MAX(NEW.depth - 1, 0), NEW.from_context, NEW.root_id);
	END`,
];

/**
 * v24. An agent runs up to `max_concurrency` messages at once, one per SLOT
 * (a copy of the runner loop with its own adapter). A message's `context`
 * says where it runs: NULL = the default context (the workspace checkout, the
 * agent's ACP session of always, slot 1 only); a name = its own directory
 * `.st/ctx/<name>/` and its own ACP session (slots ≥ 2). The claim keeps one
 * running message per (agent, context), so two runs never share a checkout.
 *
 * `from_context` is the context an agent's request was sent FROM (taken from
 * its credential, never from the body): the reply goes back there, so the
 * continuation lands in the ACP session that asked. The recipient gets the
 * request in its default context.
 */
export const ACP_SLOTS_DDL: readonly string[] = [
	"UPDATE agent_messages SET slot = 1 WHERE state = 'running' AND slot IS NULL",
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_running ON agent_messages(state, owner_user_id, to_id)",
	"DROP TRIGGER IF EXISTS trg_agent_message_reply",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request'
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth, context)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending', NEW.project_id, NEW.depth, NEW.from_context);
	END`,
];

/**
 * v22. A message's `project_id` is its SCOPE, not a property of its agents:
 * NULL = a direct message (shown only in the individual chats of its two
 * ends), set = posted in that project's Project Chat. The reply the trigger
 * writes keeps the request's scope and depth, so an agent ↔ agent exchange
 * started from Project Chat stays in Project Chat, and one started in a
 * direct chat stays private.
 *
 * `depth` is the loop guard: a person's message is 0, a request an agent
 * sends while working on message M is M.depth + 1 (acp/agents.ts refuses past
 * the cap), and a reply never produces a reply — that is what ends a chain.
 *
 * `client_id` makes a send idempotent per recipient: Project Chat sends one
 * row per mentioned agent under one id, and a retried POST finds its row.
 */
export const ACP_PROJECTS_DDL: readonly string[] = [
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_project ON agent_messages(owner_user_id, project_id, id)",
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_messages_client ON agent_messages(owner_user_id, client_id, to_id) WHERE client_id IS NOT NULL",
	"CREATE INDEX IF NOT EXISTS idx_acp_agents_project ON acp_agents(owner_user_id, project_id)",
	// A question an agent asks while working on a message (ACP `elicitation/create`,
	// e.g. Claude's AskUserQuestion). `request` is the form as the adapter sent it;
	// only the person answers (`answered`, one conditional UPDATE: a second answer
	// finds nothing open). `delivered` = the runner handed it to the waiting ACP
	// request. A runner restart loses that request: whatever was open or answered
	// but not delivered becomes `orphaned` — never treated as answered.
	`CREATE TABLE IF NOT EXISTS agent_questions (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id TEXT NOT NULL,
		agent         TEXT NOT NULL,
		message_id    INTEGER,
		request       TEXT NOT NULL,
		state         TEXT NOT NULL CHECK (state IN ('open', 'answered', 'delivered', 'withdrawn', 'orphaned')),
		answer        TEXT,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		answered_at   TEXT,
		delivered_at  TEXT,
		note          TEXT
	)`,
	"CREATE INDEX IF NOT EXISTS idx_agent_questions_agent ON agent_questions(owner_user_id, agent, state)",
	"CREATE INDEX IF NOT EXISTS idx_agent_questions_message ON agent_questions(owner_user_id, message_id)",
	"DROP TRIGGER IF EXISTS trg_agent_message_reply",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request'
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending', NEW.project_id, NEW.depth);
	END`,
];

/**
 * v21. `agent_messages` is the ONE store of agent messages — person → agent
 * and agent → agent alike; the chat and (later) Project Chat read it.
 *
 * - The reply to an agent's request is written by a trigger in the same
 *   statement that records the request's result: `dbQuery` has no
 *   transaction across calls, and a death between two calls would leave a
 *   finished request whose sender never hears back.
 * - "One running message per agent" is the claim statement's own guard
 *   (acp/agents.ts), not a pre-check.
 * - `acp_agents.session_id` cascades: the agent row is the session's
 *   configuration, it goes with a hard delete. Messages carry names, not
 *   FKs, so their history survives.
 */
export const ACP_AGENTS_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS acp_agents (
		agent_id      TEXT PRIMARY KEY,
		session_id    TEXT NOT NULL UNIQUE REFERENCES sessions(session_id) ON DELETE CASCADE,
		owner_user_id TEXT NOT NULL REFERENCES users(id),
		name          TEXT NOT NULL,
		runtime       TEXT NOT NULL,
		model         TEXT,
		created_at    TEXT NOT NULL DEFAULT (datetime('now')),
		UNIQUE (owner_user_id, name)
	)`,
	`CREATE TABLE IF NOT EXISTS agent_messages (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		owner_user_id TEXT NOT NULL,
		from_id       TEXT NOT NULL,
		to_id         TEXT NOT NULL,
		kind          TEXT NOT NULL CHECK (kind IN ('request', 'reply')),
		reply_to      INTEGER,
		body          TEXT NOT NULL,
		state         TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'failed', 'uncertain')),
		attempts      INTEGER NOT NULL DEFAULT 0,
		created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
		started_at    TEXT,
		finished_at   TEXT,
		result_text   TEXT,
		stop_reason   TEXT,
		note          TEXT
	)`,
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_inbox ON agent_messages(owner_user_id, to_id, state, id)",
	"CREATE INDEX IF NOT EXISTS idx_agent_messages_from ON agent_messages(owner_user_id, from_id, id)",
	`CREATE TRIGGER IF NOT EXISTS trg_agent_message_reply
	AFTER UPDATE OF state ON agent_messages
	WHEN OLD.state = 'running' AND NEW.state = 'done' AND NEW.kind = 'request'
		AND EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = NEW.owner_user_id AND name = NEW.from_id)
	BEGIN
		INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state)
		VALUES (NEW.owner_user_id, NEW.to_id, NEW.from_id, 'reply', NEW.id,
			'Respuesta de @' || NEW.to_id || ' a tu mensaje #' || NEW.id || ':' || char(10) || char(10) || COALESCE(NEW.result_text, '(sin texto)'),
			'pending');
	END`,
];

/**
 * v19's statements, in order; each is idempotent (IF NOT EXISTS) so a crash
 * between two of them, or between apply() and the ledger INSERT, converges
 * on the next boot. Exported for the migration tests.
 *
 * Load-bearing choices (PROJECTS.md §2):
 *
 * - `agent_bindings.st_session_id` has NO foreign key to `sessions`. They
 *   are enforced, so a reference would make every hard delete of a
 *   session that was ever bound fail (history is never deleted), and
 *   `ON DELETE CASCADE` would erase the history the agent page shows. The
 *   live-binding guard on hard delete lives in the routes instead.
 *
 * - `dbQuery` has no transaction across calls, so an agent and its first
 *   binding are created by ONE statement: the INSERT into
 *   `project_agent_creations` (the durable idempotency record of the
 *   request) fires `trg_project_agent_creation`, which checks the
 *   preconditions and inserts the agent and the binding. SQLite runs a
 *   trigger inside its statement: any failure (a RAISE, the handle UNIQUE,
 *   the live-session index) rolls back the record, the agent and the
 *   binding together. There is no state "agent without its binding".
 *   The trigger's WHEN skips an agent that already exists.
 *
 * - Removing an agent is likewise one statement: the UPDATE that sets
 *   `removed_at` fires `trg_project_agent_removed`, which retires its live
 *   binding in the same statement.
 *
 * - The two partial unique indexes ARE the MVP rule "one live binding per
 *   agent and per session" (AD2): two concurrent creations on one session
 *   cannot both commit, whatever the application checked before.
 */
export const PROJECT_DIRECTORY_DDL: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS projects (
		project_id        TEXT PRIMARY KEY,
		owner_user_id     TEXT NOT NULL REFERENCES users(id),
		name              TEXT NOT NULL,
		client_request_id TEXT NOT NULL,
		request_hash      TEXT NOT NULL,
		created_at        TEXT NOT NULL DEFAULT (datetime('now')),
		archived_at       TEXT
	)`,
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_request ON projects(owner_user_id, client_request_id)",
	`CREATE TABLE IF NOT EXISTS project_agents (
		agent_id         TEXT PRIMARY KEY,
		project_id       TEXT NOT NULL REFERENCES projects(project_id),
		handle           TEXT NOT NULL,
		provider         TEXT NOT NULL DEFAULT 'claude-code' CHECK (provider IN ('claude-code')),
		role             TEXT,
		template_id      TEXT,
		template_version INTEGER,
		created_at       TEXT NOT NULL DEFAULT (datetime('now')),
		removed_at       TEXT,
		UNIQUE (project_id, handle)
	)`,
	`CREATE TABLE IF NOT EXISTS agent_bindings (
		binding_id    TEXT PRIMARY KEY,
		agent_id      TEXT NOT NULL REFERENCES project_agents(agent_id),
		epoch         INTEGER NOT NULL,
		st_session_id TEXT NOT NULL,
		state         TEXT NOT NULL CHECK (state IN ('active','draining','retired')),
		created_at    TEXT NOT NULL DEFAULT (datetime('now')),
		retired_at    TEXT,
		retire_reason TEXT,
		UNIQUE (agent_id, epoch)
	)`,
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_bindings_live_agent ON agent_bindings(agent_id) WHERE state IN ('active','draining')",
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_bindings_live_session ON agent_bindings(st_session_id) WHERE state IN ('active','draining')",
	`CREATE TABLE IF NOT EXISTS project_agent_creations (
		owner_user_id     TEXT NOT NULL,
		client_request_id TEXT NOT NULL,
		request_hash      TEXT NOT NULL,
		project_id        TEXT NOT NULL,
		agent_id          TEXT NOT NULL,
		binding_id        TEXT NOT NULL,
		st_session_id     TEXT NOT NULL,
		handle            TEXT NOT NULL,
		role              TEXT,
		created_at        TEXT NOT NULL DEFAULT (datetime('now')),
		PRIMARY KEY (owner_user_id, client_request_id)
	)`,
	// The limit (32 live agents per project) is MAX_AGENTS_PER_PROJECT in
	// projects/directory.ts; a change there needs a new migration that
	// re-creates this trigger.
	`CREATE TRIGGER IF NOT EXISTS trg_project_agent_creation
	AFTER INSERT ON project_agent_creations
	WHEN NOT EXISTS (SELECT 1 FROM project_agents WHERE agent_id = NEW.agent_id)
	BEGIN
		SELECT RAISE(ABORT, 'st:project-not-found') WHERE NOT EXISTS (
			SELECT 1 FROM projects
			WHERE project_id = NEW.project_id AND owner_user_id = NEW.owner_user_id AND archived_at IS NULL
		);
		SELECT RAISE(ABORT, 'st:session-not-found') WHERE NOT EXISTS (
			SELECT 1 FROM sessions
			WHERE session_id = NEW.st_session_id AND user_id = NEW.owner_user_id AND status != 'terminated'
		);
		SELECT RAISE(ABORT, 'st:agent-limit') WHERE (
			SELECT COUNT(*) FROM project_agents WHERE project_id = NEW.project_id AND removed_at IS NULL
		) >= 32;
		INSERT INTO project_agents (agent_id, project_id, handle, role, created_at)
		VALUES (NEW.agent_id, NEW.project_id, NEW.handle, NEW.role, NEW.created_at);
		INSERT INTO agent_bindings (binding_id, agent_id, epoch, st_session_id, state, created_at)
		VALUES (NEW.binding_id, NEW.agent_id, 1, NEW.st_session_id, 'active', NEW.created_at);
	END`,
	`CREATE TRIGGER IF NOT EXISTS trg_project_agent_removed
	AFTER UPDATE OF removed_at ON project_agents
	WHEN OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL
	BEGIN
		UPDATE agent_bindings SET state = 'retired', retired_at = NEW.removed_at, retire_reason = 'agent-removed'
		WHERE agent_id = NEW.agent_id AND state IN ('active','draining');
	END`,
];

/**
 * Apply every migration not yet recorded in `schema_migrations`.
 * Call once on server startup. Steady-state cost is two statements
 * (the ledger CREATE IF NOT EXISTS + one SELECT) — down from ~30
 * replayed statements per boot pre-#349.
 */
export async function migrateDb(): Promise<void> {
	logger.info("[db] running migrations…");
	// The ledger itself is the one statement that still replays every
	// boot — IF NOT EXISTS makes it a cheap no-op after the first.
	await dbQuery(
		`CREATE TABLE IF NOT EXISTS schema_migrations (
                        version     INTEGER PRIMARY KEY,
                        description TEXT NOT NULL,
                        applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
                )`,
	);
	const appliedRows = await dbQuery<{ version: number }>("SELECT version FROM schema_migrations");
	const applied = new Set(appliedRows.results.map((r) => r.version));
	let ran = 0;
	for (const m of MIGRATIONS) {
		if (applied.has(m.version)) continue;
		logger.info(`[db] applying migration ${m.version}: ${m.description}`);
		await m.apply();
		// INSERT OR IGNORE, not plain INSERT: two overlapping boots (rolling
		// restart, `npm run db:migrate` racing the server, tsx-watch double
		// start) both read the same ledger snapshot and both apply the
		// pending set — harmless for the migrations themselves (idempotent,
		// see rules above), but the second ledger write would hit the
		// PRIMARY KEY and crash that process's startup. OR IGNORE turns the
		// loser's write into a no-op (review round-1 SHOULD-FIX).
		await dbQuery("INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)", [
			m.version,
			m.description,
		]);
		ran++;
	}
	logger.info(
		ran > 0
			? `[db] migrations complete (${ran} applied)`
			: "[db] migrations complete (schema up to date)",
	);
}

/** `npm run db:init`: create the database file with the whole schema. Refuses an existing one. */
export async function initDb(): Promise<void> {
	await openDb({ create: true });
	await migrateDb();
	await closeDb();
}
