/**
 * importD1.ts — one-off import of the D1 database into a new SQLite file (#865).
 * Deleted with the rest of D1 once the cutover is over.
 *
 *   npm run db:import-d1      (DB_PATH, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, D1_DATABASE_ID)
 *
 * The backend must be stopped. D1 is only read. Everything is built and checked
 * in `<DB_PATH>.import-<time>`; only a GO gives it the name DB_PATH, so a run
 * that stopped, was killed or ended NO-GO leaves nothing the backend can open.
 *
 * Output is counts, hashes, object names, schema text and verdicts only — never
 * a row's value. Exit: 0 GO; 1 NO-GO or stopped; 2 refused before starting.
 */

import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	fsyncSync,
	linkSync,
	mkdtempSync,
	openSync,
	rmSync,
	unlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import { pathToFileURL } from "node:url";

// Not an import: vitest's resolver does not know `node:sqlite`.
const { DatabaseSync } = createRequire(__filename)("node:sqlite") as typeof import("node:sqlite");

// ── D1, read only ───────────────────────────────────────────────────────────

/** Nothing else is sent after this. */
export class Stopped extends Error {}
/** D1 refused that one statement (HTTP 400, code 7500, not about a limit). */
export class StatementRefused extends Stopped {}

type Row = Record<string, string | number | null>;
type Read = (sql: string, params?: string[]) => Promise<Row[]>;

const D1_TIMEOUT_MS = 30_000;
/** Safety stop, far above what the import reads (about three times the rows). */
const MAX_ROWS_READ = 200_000;

interface D1Answer {
	success?: boolean;
	errors?: Array<{ code?: number; message?: string }>;
	result?: Array<{
		success?: boolean;
		results?: Row[];
		meta?: { rows_read?: number; rows_written?: number; changed_db?: boolean };
	}>;
}

export class D1Reader {
	requests = 0;
	rowsRead = 0;
	rowsWritten = 0;
	private stopped = false;

	constructor(
		private readonly cred: { account: string; token: string; database: string },
		private readonly fetchImpl: typeof fetch = fetch,
	) {}

	/**
	 * One SELECT. No retry of anything: whatever is not a complete answer stops
	 * the run (429 and the daily quota among them), and only a refusal of the
	 * statement itself lets the caller go on.
	 */
	readonly read: Read = async (sql, params = []) => {
		// A single statement that starts with SELECT cannot write.
		if (!/^SELECT\s/.test(sql) || sql.includes(";"))
			throw new Stopped("refused locally: only a single SELECT may be sent to D1");
		if (this.stopped) throw new Stopped("already stopped");
		this.stopped = true;
		if (this.rowsRead >= MAX_ROWS_READ)
			throw new Stopped(`read cap reached (${this.rowsRead} of ${MAX_ROWS_READ} rows)`);
		this.requests++;
		let status: number;
		let body: D1Answer | null;
		try {
			const res = await this.fetchImpl(
				`https://api.cloudflare.com/client/v4/accounts/${this.cred.account}/d1/database/${this.cred.database}/query`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${this.cred.token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ sql, params }),
					redirect: "error",
					signal: AbortSignal.timeout(D1_TIMEOUT_MS),
				},
			);
			status = res.status;
			const text = await res.text();
			try {
				body = JSON.parse(text) as D1Answer;
			} catch {
				body = null;
			}
		} catch (err) {
			throw new Stopped(`D1 did not answer (${(err as Error).name})`);
		}
		for (const r of body?.result ?? []) {
			this.rowsRead += r.meta?.rows_read ?? 0;
			this.rowsWritten += r.meta?.rows_written ?? 0;
		}
		const r = body?.result?.[0];
		if (status !== 200 || body?.success !== true) {
			const errors = body?.errors ?? [];
			const said = errors
				.map((e) => `${e.code ?? "?"} ${String(e.message ?? "").slice(0, 200)}`)
				.join("; ");
			const why = `D1 answered HTTP ${status}${said ? `: ${said}` : ""}`;
			// D1 uses 7500 for the daily limit and for an ordinary SQL refusal.
			const refusal =
				status === 400 &&
				errors.length > 0 &&
				errors.every(
					(e) =>
						e.code === 7500 &&
						!/limit|quota|exceeded|too many requests/i.test(String(e.message ?? "")),
				);
			if (!refusal) throw new Stopped(why);
			this.stopped = false;
			throw new StatementRefused(why);
		}
		if (body.result?.length !== 1 || r?.success === false || !Array.isArray(r?.results))
			throw new Stopped("D1's answer has no result set");
		if (typeof r.meta?.rows_read !== "number")
			throw new Stopped("D1's answer does not say how many rows it read");
		if (r.meta.rows_written || r.meta?.changed_db === true)
			throw new Stopped("D1 reports that a read changed the database");
		this.stopped = false;
		return r.results;
	};
}

// ── Exact values ────────────────────────────────────────────────────────────

/** 2^62: scaling a double by it is exact. */
const SCALE = "4611686018427387904";

export function ident(name: string): string {
	return `"${name.replace(/"/g, '""')}"`;
}

/**
 * SQL that turns a value into ASCII text holding its storage class and every
 * bit of it: neither D1's JSON nor node:sqlite ever carries the value itself
 * (JSON has no 5.0, node:sqlite cuts a TEXT at a NUL). A REAL becomes its
 * integer part and its fraction × 2^62, both exact; SQLite's own decimal text
 * is not the same in every version. What does not fit that (|x| ≥ 2^63, or
 * bits below 2^-62) falls to the decimal text, where a rounding shows up as a
 * hash difference, never as a silent change. Only the sign of -0.0 is lost,
 * which SQL cannot tell from 0.0 (and D1 never stored from a bound value).
 */
export function encodeSql(c: string): string {
	const frac = `((${c} - CAST(${c} AS INTEGER)) * ${SCALE})`;
	return `CASE typeof(${c})
		WHEN 'null' THEN 'n'
		WHEN 'integer' THEN 'i' || CAST(${c} AS TEXT)
		WHEN 'text' THEN 't' || hex(CAST(${c} AS BLOB))
		WHEN 'blob' THEN 'b' || hex(${c})
		ELSE CASE WHEN abs(${c}) < 9223372036854775807 AND ${frac} = CAST(${frac} AS INTEGER)
			THEN 'r' || CAST(CAST(${c} AS INTEGER) AS TEXT) || '_' || CAST(CAST(${frac} AS INTEGER) AS TEXT)
			ELSE 'R' || printf('%!.17g', ${c}) END
		END`.replace(/\s+/g, " ");
}

/** The inverse, over a bound parameter. */
export function decodeSql(p: string): string {
	return `CASE substr(${p}, 1, 1)
		WHEN 'i' THEN CAST(substr(${p}, 2) AS INTEGER)
		WHEN 't' THEN CAST(unhex(substr(${p}, 2)) AS TEXT)
		WHEN 'b' THEN unhex(substr(${p}, 2))
		WHEN 'r' THEN CAST(substr(${p}, 2, instr(${p}, '_') - 2) AS INTEGER)
			+ CAST(substr(${p}, instr(${p}, '_') + 1) AS INTEGER) / CAST(${SCALE} AS REAL)
		WHEN 'R' THEN CAST(substr(${p}, 2) AS REAL)
		END`.replace(/\s+/g, " ");
}

// ── Reading a table, the same way on both sides ─────────────────────────────

const PAGE_ROWS = 50;

interface Table {
	name: string;
	columns: string[];
}

/** Every row as [rowid, ...columns], encoded, paged by rowid (so a page reads only its own rows). */
async function eachRow(read: Read, t: Table, row: (values: string[]) => void): Promise<void> {
	const cols = [
		"CAST(rowid AS TEXT) AS k",
		...t.columns.map((c, i) => `${encodeSql(ident(c))} AS c${i}`),
	].join(", ");
	let after: string | null = null;
	for (;;) {
		// The cursor travels as text: D1 binds a JSON number as REAL.
		const page: Row[] = await read(
			`SELECT ${cols} FROM ${ident(t.name)}${after === null ? "" : " WHERE rowid > CAST(?1 AS INTEGER)"} ORDER BY rowid LIMIT ${PAGE_ROWS}`,
			after === null ? [] : [after],
		);
		for (const r of page) {
			const values = [r.k, ...t.columns.map((_, i) => r[`c${i}`])];
			for (const v of values)
				if (typeof v !== "string") throw new Stopped(`${t.name}: an answer lacks a column`);
			row(values as string[]);
		}
		if (page.length < PAGE_ROWS) return;
		after = page[page.length - 1].k as string;
	}
}

interface Digest {
	rows: number;
	hash: string;
}

async function digest(read: Read, t: Table): Promise<Digest> {
	const h = createHash("sha256").update(JSON.stringify([t.name, t.columns]));
	let rows = 0;
	await eachRow(read, t, (values) => {
		h.update(`\n${JSON.stringify(values)}`);
		rows++;
	});
	return { rows, hash: h.digest("hex") };
}

async function count(read: Read, table: string): Promise<number> {
	return Number((await read(`SELECT COUNT(*) AS n FROM ${ident(table)}`))[0]?.n);
}

// ── Schema ──────────────────────────────────────────────────────────────────

interface SchemaObject {
	type: string;
	name: string;
	tbl: string;
	sql: string;
}
interface Schema {
	objects: SchemaObject[];
	/** Names left out: Cloudflare's and SQLite's own tables. */
	internal: string[];
	hasSequence: boolean;
}

const internalName = (n: string) => /^(_cf_|sqlite_)/i.test(n);

async function readSchema(read: Read): Promise<Schema> {
	const rows = await read("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid");
	const s: Schema = { objects: [], internal: [], hasSequence: false };
	for (const r of rows) {
		const o = { type: String(r.type), name: String(r.name), tbl: String(r.tbl_name) };
		if (o.type === "table" && internalName(o.name)) s.internal.push(o.name);
		if (o.name === "sqlite_sequence") s.hasSequence = true;
		// sql is NULL for the index of a UNIQUE or PRIMARY KEY: it comes with its table.
		if (r.sql === null || internalName(o.name) || internalName(o.tbl)) continue;
		s.objects.push({ ...o, sql: String(r.sql) });
	}
	return s;
}

const key = (o: SchemaObject) => `${o.type} ${o.name}`;

/** Names present on one side only, or whose `text` differs. */
function compareSchemas(
	a: SchemaObject[],
	b: SchemaObject[],
	text: (sql: string) => string,
): { onlyA: string[]; onlyB: string[]; differ: Array<[string, string, string]> } {
	const inB = new Map(b.map((o) => [key(o), o]));
	const inA = new Set(a.map(key));
	const differ: Array<[string, string, string]> = [];
	for (const o of a) {
		const other = inB.get(key(o));
		if (other && (text(o.sql) !== text(other.sql) || o.tbl !== other.tbl))
			differ.push([key(o), text(o.sql), text(other.sql)]);
	}
	return {
		onlyA: a.filter((o) => !inB.has(key(o))).map(key),
		onlyB: b.filter((o) => !inA.has(key(o))).map(key),
		differ,
	};
}

/** Layout only: spaces, optional quotes around names. */
const loose = (sql: string) =>
	sql
		.replace(/\s+/g, " ")
		.replace(/\s*([(),])\s*/g, "$1")
		.replace(/"(\w+)"/g, "$1")
		.trim();

function columnsOf(db: DatabaseSyncT, table: string): string[] {
	return (
		db.prepare(`PRAGMA table_xinfo(${ident(table)})`).all() as Array<{
			name: string;
			hidden: number;
		}>
	).map((c) => {
		if (c.hidden !== 0) throw new Stopped(`${table}: generated column, not supported`);
		if (/^(rowid|_rowid_|oid)$/i.test(c.name))
			throw new Stopped(`${table}: a column named ${c.name}, not supported`);
		return c.name;
	});
}

/** What `migrateDb()` gives on an empty file, in a directory of its own. */
async function freshSchema(): Promise<{
	objects: SchemaObject[];
	columns: Map<string, string[]>;
	versions: number[];
}> {
	const dir = mkdtempSync(join(tmpdir(), "st-import-"));
	const file = join(dir, "fresh.sqlite");
	const { MIGRATIONS, closeDb, migrateDb, openDb } = await import("./db.js");
	try {
		await openDb({ path: file, create: true });
		await migrateDb();
		await closeDb();
		const db = new DatabaseSync(file);
		try {
			const { objects } = await readSchema(readLocal(db));
			const tables = objects.filter((o) => o.type === "table");
			return {
				objects,
				columns: new Map(tables.map((o) => [o.name, columnsOf(db, o.name)])),
				versions: MIGRATIONS.map((m) => m.version),
			};
		} finally {
			db.close();
		}
	} finally {
		await closeDb().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
	}
}

// ── The new file ────────────────────────────────────────────────────────────

function openLocal(file: string, mode: "rwc" | "ro"): DatabaseSyncT {
	const url = pathToFileURL(file);
	url.searchParams.set("mode", mode);
	return new DatabaseSync(url);
}

function readLocal(db: DatabaseSyncT): Read {
	return async (sql, params = []) => db.prepare(sql).all(...params) as Row[];
}

type Sequence = Map<string, string>;

async function readSequence(read: Read, tables: Set<string>): Promise<Sequence> {
	const rows = await read(`SELECT name, ${encodeSql("seq")} AS seq FROM sqlite_sequence`);
	return new Map(
		rows.filter((r) => tables.has(String(r.name))).map((r) => [String(r.name), String(r.seq)]),
	);
}

/** D1's sequences; null when D1 refuses to show the table (the import then keeps MAX(rowid)). */
async function d1Sequence(read: Read, s: Schema): Promise<Sequence | null> {
	if (!s.hasSequence) return new Map();
	try {
		return await readSequence(read, tableNames(s));
	} catch (err) {
		if (err instanceof StatementRefused) return null;
		throw err;
	}
}

function tableNames(s: Schema): Set<string> {
	return new Set(s.objects.filter((o) => o.type === "table").map((o) => o.name));
}

async function copy(read: Read, file: string, at: (where: string) => void): Promise<void> {
	const schema = await readSchema(read);
	const tables = schema.objects.filter((o) => o.type === "table");
	for (const o of tables)
		if (/^CREATE\s+VIRTUAL\b/i.test(o.sql) || /\bWITHOUT\s+ROWID\b/i.test(o.sql))
			throw new Stopped(`${o.name}: a virtual or WITHOUT ROWID table, not supported`);
	const sequence = await d1Sequence(read, schema);
	const db = openLocal(file, "rwc");
	try {
		// One file, no -wal beside it: the backend turns WAL on when it opens it.
		db.exec("PRAGMA journal_mode = DELETE");
		db.exec("PRAGMA synchronous = FULL");
		// Rows arrive table by table; foreign_key_check judges them at the end.
		db.exec("PRAGMA foreign_keys = OFF");
		db.exec("BEGIN");
		for (const o of tables) {
			at(key(o));
			db.exec(o.sql);
		}
		for (const o of tables) {
			at(`rows of ${o.name}`);
			const t = { name: o.name, columns: columnsOf(db, o.name) };
			const insert = db.prepare(
				`INSERT INTO ${ident(t.name)} (${["rowid", ...t.columns.map(ident)].join(", ")}) VALUES (${["CAST(?1 AS INTEGER)", ...t.columns.map((_, i) => decodeSql(`?${i + 2}`))].join(", ")})`,
			);
			await eachRow(read, t, (values) => void insert.run(...values));
		}
		if (sequence && (await readSchema(readLocal(db))).hasSequence) {
			at("sqlite_sequence");
			db.exec("DELETE FROM sqlite_sequence");
			const add = db.prepare(
				`INSERT INTO sqlite_sequence (name, seq) VALUES (?1, ${decodeSql("?2")})`,
			);
			for (const [name, seq] of sequence) add.run(name, seq);
		}
		// Last, so that no trigger fires on a copied row.
		for (const type of ["index", "view", "trigger"])
			for (const o of schema.objects)
				if (o.type === type) {
					at(key(o));
					db.exec(o.sql);
				}
		at("commit");
		db.exec("COMMIT");
	} finally {
		db.close();
	}
}

// ── Verification ────────────────────────────────────────────────────────────

/** D1 read again from the start, against the finished file. Returns the reasons for a NO-GO. */
async function verify(read: Read, file: string, out: (line: string) => void): Promise<string[]> {
	const bad: string[] = [];
	const db = openLocal(file, "ro");
	try {
		const local = readLocal(db);
		const [there, here] = [await readSchema(read), await readSchema(local)];
		const exact = compareSchemas(there.objects, here.objects, (s) => s);
		const diffs = [
			...exact.onlyA.map((n) => `${n}: only in D1`),
			...exact.onlyB.map((n) => `${n}: only in the file`),
			...exact.differ.map(([n]) => `${n}: not the same definition`),
		];
		const per = (type: string) => here.objects.filter((o) => o.type === type).length;
		out(
			`schema, D1 = file: ${diffs.length === 0 ? "yes" : "NO"} (${per("table")} tables, ${per("index")} indexes, ${per("trigger")} triggers, ${per("view")} views)`,
		);
		out(`left out (internal): ${there.internal.join(", ") || "none"}`);
		bad.push(...diffs.map((d) => `schema: ${d}`));

		out("");
		out("table | rows D1 | rows file | sha256 D1 | sha256 file | equal");
		for (const name of tableNames(there)) {
			if (!tableNames(here).has(name)) continue;
			const t = { name, columns: columnsOf(db, name) };
			const [a, b] = [await digest(read, t), await digest(local, t)];
			// Counted by SQLite too: the digests share the paging.
			const [na, nb] = [await count(read, name), await count(local, name)];
			const ok = a.hash === b.hash && a.rows === b.rows && na === a.rows && nb === b.rows;
			out(`${name} | ${na} | ${nb} | ${a.hash} | ${b.hash} | ${ok ? "yes" : "NO"}`);
			if (!ok) bad.push(`${name}: rows or content differ`);
		}
		out("");

		const tables = tableNames(there);
		const seq = await d1Sequence(read, there);
		const mine = here.hasSequence ? await readSequence(local, tables) : new Map<string, string>();
		if (seq === null)
			out(
				`sqlite_sequence: D1 REFUSED the read; the file has MAX(rowid) per AUTOINCREMENT table (${mine.size}) — an id deleted in D1 may be used again`,
			);
		else {
			const all = new Set([...seq.keys(), ...mine.keys()]);
			const differ = [...all].filter((n) => seq.get(n) !== mine.get(n));
			out(
				`sqlite_sequence, D1 = file: ${differ.length === 0 ? "yes" : "NO"} (${seq.size} in D1, ${mine.size} in the file)`,
			);
			bad.push(...differ.map((n) => `sqlite_sequence: ${n} differs`));
		}

		const fresh = await freshSchema();
		const versions = tableNames(here).has("schema_migrations")
			? (
					await local("SELECT CAST(version AS TEXT) AS v FROM schema_migrations ORDER BY version")
				).map((r) => Number(r.v))
			: [];
		const sameLedger = JSON.stringify(versions) === JSON.stringify(fresh.versions);
		out(
			`ledger = this build's migrations: ${sameLedger ? "yes" : "NO"} (${versions.length} recorded, last ${versions[versions.length - 1] ?? "none"}; build ${fresh.versions.length}, last ${fresh.versions[fresh.versions.length - 1]})`,
		);
		if (!sameLedger) bad.push("ledger: not this build's migrations");

		// Against a migrateDb() from scratch. Something missing is a NO-GO: the
		// code needs it. The rest is D1's own history (ALTERs at the end of a
		// table, inert tables), copied verbatim on purpose and shown.
		const f = compareSchemas(fresh.objects, here.objects, loose);
		out(
			`schema against a fresh migrateDb(): ${f.onlyA.length} missing, ${f.onlyB.length} extra, ${f.differ.length} not the same text`,
		);
		for (const n of f.onlyA) {
			out(`  missing: ${n}`);
			bad.push(`fresh schema: ${n} is missing`);
		}
		for (const n of f.onlyB) out(`  extra: ${n}`);
		for (const [n, wanted, got] of f.differ) {
			out(`  differs: ${n}`);
			out(`    fresh: ${wanted}`);
			out(`    file:  ${got}`);
			if (!n.startsWith("table ")) continue;
			const name = n.slice("table ".length);
			const has = new Set(columnsOf(db, name));
			for (const c of fresh.columns.get(name) ?? [])
				if (!has.has(c)) bad.push(`fresh schema: ${name} lacks the column ${c}`);
		}

		const integrity = db.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
		const sound = integrity.length === 1 && integrity[0].integrity_check === "ok";
		out(`integrity_check: ${sound ? "ok" : `NO (${integrity.length} message(s))`}`);
		if (!sound) bad.push("integrity_check: not ok");
		const fk = db.prepare("PRAGMA foreign_key_check").all() as Array<{ table: string }>;
		out(`foreign_key_check: ${fk.length} violation(s)`);
		for (const name of new Set(fk.map((v) => v.table)))
			bad.push(`foreign_key_check: ${fk.filter((v) => v.table === name).length} in ${name}`);
	} finally {
		db.close();
	}
	return bad;
}

// ── Run ─────────────────────────────────────────────────────────────────────

/**
 * Errors of node:sqlite can quote a value (a CHECK, a RAISE, a definition):
 * only their code is shown.
 */
function reason(err: unknown): string {
	if (err instanceof Stopped) return err.message;
	const e = err as Error & { code?: string; errcode?: number };
	return e.errcode === undefined ? (e.code ?? e.name) : `SQLite error ${e.errcode}`;
}

/** The verified file becomes DB_PATH; never over something that appeared meanwhile. */
function install(file: string, dbPath: string): void {
	linkSync(file, dbPath);
	try {
		const dir = openSync(dirname(dbPath), "r");
		try {
			fsyncSync(dir);
		} finally {
			closeSync(dir);
		}
		unlinkSync(file);
	} catch (err) {
		unlinkSync(dbPath);
		throw err;
	}
}

export async function importD1(
	env: NodeJS.ProcessEnv,
	opts: {
		fetchImpl?: typeof fetch;
		out?: (line: string) => void;
		/** Test seam: between the copy and its verification. */
		beforeVerify?: (file: string) => void;
	} = {},
): Promise<number> {
	const out = opts.out ?? ((line: string) => console.log(line));
	const refuse = (why: string): number => {
		out(`REFUSED: ${why}. Nothing was created.`);
		return 2;
	};
	const names = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "D1_DATABASE_ID"] as const;
	for (const n of names) if (!env[n]) return refuse(`${n} is not set`);
	const dbPath = env.DB_PATH ?? "";
	if (!isAbsolute(dbPath)) return refuse("DB_PATH must be the database's absolute path");
	for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`])
		if (existsSync(f)) return refuse(`${f} already exists`);
	if (!existsSync(dirname(dbPath))) return refuse(`${dirname(dbPath)} does not exist`);
	const { assertEngine } = await import("./db.js");
	try {
		assertEngine();
	} catch (err) {
		return refuse((err as Error).message);
	}

	const started = Date.now();
	const file = `${dbPath}.import-${new Date(started).toISOString().replace(/[:.]/g, "-")}`;
	const d1 = new D1Reader(
		{
			account: env.CLOUDFLARE_ACCOUNT_ID ?? "",
			token: env.CLOUDFLARE_API_TOKEN ?? "",
			database: env.D1_DATABASE_ID ?? "",
		},
		opts.fetchImpl,
	);
	out(`D1 import into ${dbPath} (SQLite ${process.versions.sqlite})`);
	let bad: string[];
	let step = "copy";
	try {
		await copy(d1.read, file, (where) => {
			step = `copy (${where})`;
		});
		opts.beforeVerify?.(file);
		step = "verification";
		bad = await verify(d1.read, file, out);
		step = "installation";
		if (bad.length === 0) install(file, dbPath);
	} catch (err) {
		bad = [`stopped during the ${step}: ${reason(err)}`];
	}
	out(
		`D1: ${d1.requests} requests, ${d1.rowsRead} rows read, ${d1.rowsWritten} rows written; ${((Date.now() - started) / 1000).toFixed(1)} s`,
	);
	if (bad.length === 0) {
		out(`VERDICT: GO — ${dbPath} is ready`);
		return 0;
	}
	for (const b of bad) out(`  - ${b}`);
	const left = existsSync(file) ? `; what was built is ${file}` : "";
	out(
		`VERDICT: NO-GO — ${existsSync(dbPath) ? `${dbPath} is not from this run` : `there is no ${dbPath}`}${left}`,
	);
	return 1;
}

if (require.main === module) {
	// The report is the output; the migrations of the fresh schema are noise.
	process.env.LOG_LEVEL ??= "warn";
	importD1(process.env).then(
		(code) => {
			process.exitCode = code;
		},
		(err: unknown) => {
			console.error(`import failed: ${reason(err)}`);
			process.exitCode = 1;
		},
	);
}
