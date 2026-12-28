/**
 * dbWorker.ts — the one thread that holds the SQLite connection (db.ts talks
 * to it). One connection, one statement at a time, in arrival order.
 *
 * No relative imports and only erasable TypeScript: in dev and in the tests
 * Node itself loads this file (type stripping, as ESM); in dist it is
 * CommonJS. `import`, never `require`, works in both. (`import type` is
 * erased, so the one relative import below is not one at run time.)
 */

import { DatabaseSync as NativeDatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { DatabaseSync, StatementSync } from "./sqliteTypes.js";

// db.ts binds only what normaliseParams leaves: strings, numbers and null.
type Params = Array<string | number | null>;
type Request = { id: number; sql: string; params: Params } | { id: number; close: true };
type Row = Record<string, unknown>;

/**
 * Base result codes SQLite gives only for a statement it did not apply: ERROR,
 * READONLY, TOOBIG, CONSTRAINT, MISMATCH, RANGE. An allowlist: every other
 * code (I/O, FULL, BUSY, CORRUPT, …) leaves the outcome unknown — an fsync
 * that fails at commit (1034) reads as "absent" on this connection and as
 * applied after a restart (#865, T0).
 */
const NOT_APPLIED = new Set([1, 8, 18, 19, 20, 25]);
/**
 * SQLITE_CORRUPT_VTAB (267, an extended code of CORRUPT): the one virtual
 * table that can raise it here is the message search index (FTS5, v40) —
 * derived data, rebuilt with 'rebuild' (docs/DEPLOYMENT.md). It is raised
 * while the statement runs or at its commit's xSync, before SQLite commits,
 * so the statement is rolled back whole: not applied. Stopping the backend
 * for it would turn a damaged index into a backend that dies at every
 * search; a plain CORRUPT (11, the database itself) still stops it.
 */
const CORRUPT_VTAB = 267;

/** Statements whose parameter count is remembered. */
const COUNTS_MAX = 1000;

const port = parentPort;
if (!port) throw new Error("dbWorker runs only as a worker thread");
const { url, create } = workerData as { url: string; create: boolean };

function open(): DatabaseSync {
	// `url` carries mode=rw (rwc only for db:init): a missing file is an error
	// and nothing is created.
	const db: DatabaseSync = new NativeDatabaseSync(new URL(url));
	const pragma = (sql: string) => db.prepare(`PRAGMA ${sql}`).all()[0] as Row | undefined;
	// Must stay the first statement: it takes the locks the restore's guard
	// looks for (a connection that has read nothing yet is invisible to it).
	const mode = pragma("journal_mode = WAL")?.journal_mode;
	if (mode !== "wal") throw new Error(`journal_mode is ${String(mode)}, expected wal`);
	pragma("synchronous = FULL");
	pragma("foreign_keys = ON");
	pragma("busy_timeout = 5000");
	// A file this opens to create is initialised from the start: the ledger
	// `migrateDb` reads is what tells an initialised database from any other.
	if (create)
		db.prepare(
			`CREATE TABLE schema_migrations (
                        version     INTEGER PRIMARY KEY,
                        description TEXT NOT NULL,
                        applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
                )`,
		).run();
	else if (
		db
			.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
			.all().length === 0
	)
		throw new Error("the file is not an initialised database (no schema_migrations table)");
	return db;
}

let db: DatabaseSync;
try {
	db = open();
	port.postMessage({ ready: true });
	serve();
} catch (err) {
	// Not listening on the port, so the thread ends here.
	port.postMessage({ openError: (err as Error).message });
}

/** Integers come back as bigint so that none is lost or thrown on silently; past 2^53 it is an error. */
function toNumbers(row: Row): Row {
	for (const k in row) {
		const v = row[k];
		if (typeof v !== "bigint") continue;
		const n = Number(v);
		if (!Number.isSafeInteger(n)) throw new Error(`integer out of the safe range in column ${k}`);
		row[k] = n;
	}
	return row;
}

function serve(): void {
	const counters = db.prepare("SELECT total_changes() AS total, changes() AS changes");
	const read = () => counters.all()[0] as { total: number; changes: number };

	/**
	 * How many parameters the statement reads. node:sqlite binds a missing one
	 * as NULL and does not expose the count; EXPLAIN shows each read as a
	 * `Variable` opcode with its number, never above the real count, so this
	 * may miss one the optimiser dropped and cannot refuse a complete call.
	 */
	const counts = new Map<string, number>();
	const parametersOf = (sql: string): number => {
		if (!/[?:@$]/.test(sql)) return 0;
		let n = counts.get(sql);
		if (n !== undefined) return n;
		n = 0;
		try {
			for (const op of db.prepare(`EXPLAIN ${sql}`).all() as Array<{ opcode: string; p1: number }>)
				if (op.opcode === "Variable") n = Math.max(n, op.p1);
		} catch {
			// No plan to read (an EXPLAIN itself): nothing to check.
		}
		if (counts.size >= COUNTS_MAX) counts.clear();
		counts.set(sql, n);
		return n;
	};

	const answer = (id: number, sql: string, params: Params): void => {
		let stmt: StatementSync;
		try {
			stmt = db.prepare(sql);
		} catch (err) {
			fail(id, err, true, false);
			return;
		}
		// prepare() keeps the first statement and drops the rest without a word.
		if (sql.slice(stmt.sourceSQL.length).trim() !== "") {
			fail(id, new Error("more than one statement"), true, false);
			return;
		}
		const wanted = parametersOf(sql);
		if (params.length < wanted) {
			fail(id, new Error(`${params.length} parameter(s) for ${wanted}`), true, false);
			return;
		}
		let rows: Row[];
		let before: ReturnType<typeof read>;
		let after: ReturnType<typeof read>;
		try {
			stmt.setReadBigInts(true);
			before = read();
			// Only all() and run(): get() and iterate() do not run the statement to
			// its end, so a commit that failed is reported as a success (#865, T0).
			if (stmt.columns().length > 0) rows = stmt.all(...params) as Row[];
			else {
				stmt.run(...params);
				rows = [];
			}
			after = read();
		} catch (err) {
			const errcode = (err as { errcode?: number }).errcode;
			const notApplied =
				errcode !== undefined && (NOT_APPLIED.has(errcode & 255) || errcode === CORRUPT_VTAB);
			fail(id, err, notApplied, !notApplied);
			return;
		}
		let results: Row[];
		try {
			results = rows.map(toNumbers);
		} catch (err) {
			// It ran, and the connection is sound: only its answer cannot be given.
			fail(id, err, false, false);
			return;
		}
		// Rows its triggers wrote are not in `changes`.
		// `changes()` keeps the previous write's count across reads and DDL.
		const wrote = after.total !== before.total;
		port!.postMessage({
			id,
			results,
			meta: { changes: wrote ? after.changes : 0 },
		});
	};

	// An Error loses `code` and `errcode` when it crosses the thread.
	const fail = (id: number, err: unknown, notApplied: boolean, fatal: boolean): void => {
		const e = err as Error & { code?: string; errcode?: number };
		port!.postMessage({
			id,
			error: { message: e.message, code: e.code, errcode: e.errcode, notApplied, fatal },
		});
		// Nothing more may run on this connection: a write after a commit that
		// failed at fsync decides that commit's fate. The process exits and the
		// restart's recovery settles it once.
		if (!fatal) return;
		stopped = true;
		port!.close();
	};

	// close() alone still delivers what is already in the port.
	let stopped = false;
	port!.on("message", (m: Request) => {
		if (stopped) return;
		if ("sql" in m) {
			answer(m.id, m.sql, m.params);
			return;
		}
		// Every accepted statement was sent before this, so it has been answered.
		let note: string | null = null;
		try {
			const r = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all()[0] as { busy: number };
			if (r.busy) note = "checkpoint busy (another connection is open)";
			db.close();
		} catch (err) {
			note = (err as Error).message;
		}
		port!.postMessage({ id: m.id, closed: true, note });
		port!.close();
	});
}
