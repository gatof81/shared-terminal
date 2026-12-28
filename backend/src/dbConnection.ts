/**
 * dbConnection.ts — the connection to the backend's database: one local SQLite file (`DB_PATH`).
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

// `results` and the `dbQuery` export are read by the ops kit installed on the
// host (ops/kit/lib/common.sh, 06-acp-acceptance.sh) against a new image: the
// kit there is older than the image, so renaming either breaks its verify.
interface DbQueryResult<T = Record<string, unknown>> {
	results: T[];
	/** Rows the statement wrote (not those its triggers wrote); 0 for a read or DDL. */
	meta: { changes: number };
}

// Statements sent through `dbQuery` since this process started (failed ones
// too: bumped before anything else), surfaced in `GET /api/admin/stats` → db.
// The tasks acceptance (experiments/acp-agents/tasks-acceptance.mjs, S13/S14)
// measures its deltas: the same statements with 50 and 500 tasks, none at rest.
let dbCallsSinceBoot = 0;

export function getDbCallsSinceBoot(): number {
	return dbCallsSinceBoot;
}

/** Test seam: reset the counter so cases don't bleed into each other. */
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

interface OpenOptions {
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

/** Execute a single SQL statement: its rows (RETURNING included) and how many it wrote. */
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
	return { results: (a.results ?? []) as T[], meta: a.meta! };
}
