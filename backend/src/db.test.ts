/**
 * db.test.ts — the SQLite engine: parameters and results, what counts as "not
 * applied" and what as "outcome unknown", the bounded queue, a worker that
 * dies or stops answering, opening and closing; and the migration ledger.
 */

import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	__resetDbCallsForTests,
	__setDieForTests,
	__workerForTests,
	assertEngine,
	closeDb,
	DbStatementError,
	dbQuery,
	getDbCallsSinceBoot,
	getWalBytes,
	initDb,
	MIGRATIONS,
	migrateDb,
	openDb,
	RETIRED_SESSION_COLUMNS,
} from "./db.js";

const { DatabaseSync } = createRequire(__filename)("node:sqlite") as typeof import("node:sqlite");

let dir: string;
let file: string;
const die = vi.fn<(stuck: boolean) => void>();

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "st-dbtest-"));
	file = path.join(dir, "db.sqlite");
	die.mockReset();
	__setDieForTests(die);
});
afterEach(async () => {
	await closeDb();
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

const create = (opts: { stallMs?: number } = {}) => openDb({ path: file, create: true, ...opts });
const failure = (p: Promise<unknown>) =>
	p.then(
		() => {
			throw new Error("expected a rejection");
		},
		(e: Error & { code?: string; errcode?: number }) => e,
	);
/** A second connection, as a restart would see the file. */
function peek<T = Record<string, unknown>>(sql: string): T[] {
	const db = new DatabaseSync(file);
	db.exec("PRAGMA busy_timeout = 5000"); // a thread that is ending may be closing its own
	try {
		return db.prepare(sql).all() as T[];
	} finally {
		db.close();
	}
}
// Seconds, not for ever: a thread inside SQLite cannot be stopped from outside.
const LONG =
	"WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 10000000) SELECT COUNT(*) FROM c";

describe("parameters and results", () => {
	beforeEach(async () => {
		await create();
		await dbQuery("CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b)");
	});

	it("binds numbers as REAL, integers too, undefined as NULL", async () => {
		const { results } = await dbQuery(
			"SELECT typeof(?) AS i, ? AS n, typeof(?) AS u, typeof(?) AS s, 7 / ? AS d",
			[5, 5, undefined, "x", 2],
		);
		expect(results).toEqual([{ i: "real", n: 5, u: "null", s: "text", d: 3.5 }]);
		await dbQuery("INSERT INTO t (a, id) VALUES (?, ?)", [5, 7]);
		expect((await dbQuery("SELECT a, id, typeof(id) AS ty FROM t")).results).toEqual([
			{ a: "5.0", id: 7, ty: "integer" },
		]);
	});

	it("replaces U+0000 in text with ␀, in what is written and in what is searched", async () => {
		await dbQuery("INSERT INTO t (a, b) VALUES (?, ?)", ["a\0b", "\0\0"]);
		expect((await dbQuery("SELECT a, b FROM t WHERE a = ?", ["a\0b"])).results).toEqual([
			{ a: "a␀b", b: "␀␀" },
		]);
	});

	it("refuses a missing parameter as not applied, and no complete call", async () => {
		const short: Array<[string, unknown[]]> = [
			["INSERT INTO t (a, b) VALUES (?, ?)", ["x"]],
			["INSERT INTO t (a) SELECT ? WHERE ? IN (?, ?)", ["x", 1, 1]],
			["INSERT INTO t (a, b) VALUES (?2, ?1)", ["x"]],
			["SELECT * FROM t LIMIT ? OFFSET ?", [1]],
			["SELECT ?", []],
		];
		for (const [sql, params] of short) {
			expect(await failure(dbQuery(sql, params)), sql).toBeInstanceOf(DbStatementError);
			// Once more: the count is remembered.
			expect(await failure(dbQuery(sql, params)), sql).toBeInstanceOf(DbStatementError);
		}
		expect((await dbQuery("SELECT * FROM t")).results).toEqual([]);
		const complete: Array<[string, unknown[]]> = [
			["SELECT ?1 AS a, ?1 AS b WHERE ?2 = ?2", ["x", 1]],
			["SELECT '?:@$' AS a", []],
			["SELECT 1 WHERE 0 AND ? = 1", [1]],
			["SELECT a FROM t WHERE a LIKE ? AND id IN (?, ?) LIMIT ?", ["x%", 1, 2, 5]],
			["SELECT value FROM json_each(?)", ["[1]"]],
			["INSERT INTO t (id, a) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET a = ?", [1, "x", "y"]],
			["UPDATE t SET a = ? WHERE id = (SELECT MAX(id) FROM t WHERE b IS ?)", ["z", null]],
			["EXPLAIN QUERY PLAN SELECT * FROM t WHERE id = ?", [1]],
		];
		for (const [sql, params] of complete)
			await expect(dbQuery(sql, params), sql).resolves.toHaveProperty("results");
	});

	it("refuses a second statement whole: neither is applied; a trigger's body is one", async () => {
		const two = "INSERT INTO t (a) VALUES ('1'); INSERT INTO t (a) VALUES ('2')";
		expect(await failure(dbQuery(two))).toBeInstanceOf(DbStatementError);
		expect((await dbQuery("SELECT * FROM t")).results).toEqual([]);
		await dbQuery(
			"CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET b = 1; UPDATE t SET b = 2; END;",
		);
		await dbQuery("  INSERT INTO t (a) VALUES ('1') ;  ");
		expect((await dbQuery("SELECT b FROM t")).results).toEqual([{ b: 2 }]);
	});

	it("refuses a boolean, a parameter that is not a scalar, or too many, as not applied", async () => {
		for (const params of [[true], [false], [{ a: 1 }], [[1]], [BigInt(1)], [new Uint8Array(1)]])
			expect(await failure(dbQuery("INSERT INTO t (a) VALUES (?)", params))).toBeInstanceOf(
				DbStatementError,
			);
		const extra = await failure(dbQuery("INSERT INTO t (a) VALUES (?)", [1, 2]));
		expect(extra).toBeInstanceOf(DbStatementError);
		expect(extra.errcode).toBe(25);
		expect((await dbQuery("SELECT * FROM t")).results).toEqual([]);
	});

	it("reports the changes of a write only, RETURNING included", async () => {
		const ins = await dbQuery("INSERT INTO t (a) VALUES (?), (?)", ["x", "y"]);
		expect(ins).toEqual({ results: [], meta: { changes: 2 } });
		expect((await dbQuery("SELECT COUNT(*) AS n FROM t")).meta.changes).toBe(0);
		const upd = await dbQuery("UPDATE t SET b = 1 WHERE id = 2 RETURNING id, b");
		expect(upd).toMatchObject({ results: [{ id: 2, b: 1 }], meta: { changes: 1 } });
		expect((await dbQuery("UPDATE t SET b = 1 WHERE id = 99 RETURNING id")).meta.changes).toBe(0);
		expect((await dbQuery("UPDATE t SET b = 1 WHERE id = 99")).meta.changes).toBe(0);
		expect((await dbQuery("CREATE TABLE u (a)")).meta.changes).toBe(0);
		expect((await dbQuery("DELETE FROM t")).meta.changes).toBe(2);
	});

	it("an integer past 2^53 is an unknown outcome (the write that returned it did apply)", async () => {
		const err = await failure(dbQuery("INSERT INTO t (b) VALUES (9007199254740993) RETURNING b"));
		expect(err).not.toBeInstanceOf(DbStatementError);
		expect((await dbQuery("SELECT COUNT(*) AS n FROM t")).results).toEqual([{ n: 1 }]);
		expect(die).not.toHaveBeenCalled();
	});

	it("counts every call, failed ones included", async () => {
		__resetDbCallsForTests();
		await dbQuery("SELECT 1");
		await failure(dbQuery("SELECT nope"));
		expect(getDbCallsSinceBoot()).toBe(2);
	});

	it("answers in the order of the calls, with foreign keys on", async () => {
		const done: number[] = [];
		await Promise.all(
			Array.from({ length: 50 }, (_, i) =>
				dbQuery("INSERT INTO t (id) VALUES (?)", [i + 1]).then(() => done.push(i)),
			),
		);
		expect(done).toEqual([...done].sort((a, b) => a - b));
		expect((await dbQuery("PRAGMA foreign_keys")).results).toEqual([{ foreign_keys: 1 }]);
		expect((await dbQuery("PRAGMA synchronous")).results).toEqual([{ synchronous: 2 }]);
		expect((await dbQuery("PRAGMA busy_timeout")).results).toEqual([{ timeout: 5000 }]);
	});
});

describe("not applied vs outcome unknown", () => {
	it("constraint, syntax and missing table are not applied, and carry code and errcode", async () => {
		await create();
		await dbQuery("CREATE TABLE t (a UNIQUE)");
		await dbQuery("INSERT INTO t VALUES (1)");
		const cases: Array<[string, number]> = [
			["INSERT INTO t VALUES (1)", 2067],
			["INSERT INTO nope VALUES (1)", 1],
			["INSERT INTO", 1],
		];
		for (const [sql, errcode] of cases) {
			const err = await failure(dbQuery(sql));
			expect(err, sql).toBeInstanceOf(DbStatementError);
			expect([err.code, err.errcode], sql).toEqual(["ERR_SQLITE_ERROR", errcode]);
		}
		expect((await failure(dbQuery("INSERT INTO t VALUES (1)"))).message).toMatch(
			/UNIQUE constraint failed: t\.a/,
		);
		expect(die).not.toHaveBeenCalled();
		expect((await dbQuery("SELECT COUNT(*) AS n FROM t")).results).toEqual([{ n: 1 }]);
	});

	it("a full database is unknown: nothing sent after it runs, nothing else is accepted, and the process ends", async () => {
		await create();
		await dbQuery("CREATE TABLE t (a)");
		await dbQuery("PRAGMA max_page_count = 1");
		const full = failure(dbQuery("INSERT INTO t VALUES (zeroblob(1000000))"));
		const queued = failure(dbQuery("INSERT INTO t VALUES (1)"));
		const err = await full;
		expect(err).not.toBeInstanceOf(DbStatementError);
		expect([err.code, err.errcode]).toEqual(["ERR_SQLITE_ERROR", 13]);
		expect(await queued).not.toBeInstanceOf(DbStatementError);
		expect(die).toHaveBeenCalledOnce();
		expect(die).toHaveBeenCalledWith(false);
		expect(await failure(dbQuery("SELECT 1"))).toBeInstanceOf(DbStatementError);
		expect(peek("SELECT * FROM t")).toEqual([]);
	});

	it("the message names the statement and never a parameter", async () => {
		await create();
		await dbQuery("CREATE TABLE t (a)");
		await dbQuery("PRAGMA max_page_count = 1");
		const err = await failure(
			dbQuery("INSERT INTO t VALUES (? || zeroblob(1000000))", ["s3cret-value"]),
		);
		expect(err.message).toMatch(/INSERT INTO t/);
		expect(err.message).not.toContain("s3cret");
	});

	it("a worker that dies leaves every sent call unknown and ends the process", async () => {
		await create();
		const calls = [failure(dbQuery(LONG)), failure(dbQuery("SELECT 1"))];
		__workerForTests()?.emit("error", new Error("boom"));
		for (const err of await Promise.all(calls)) {
			expect(err).not.toBeInstanceOf(DbStatementError);
			expect(err.message).toMatch(/outcome unknown/);
		}
		expect(die).toHaveBeenCalledOnce();
		expect(die).toHaveBeenCalledWith(false);
		expect(await failure(dbQuery("SELECT 1"))).toBeInstanceOf(DbStatementError);
	});

	it("a worker that ends by itself does too", async () => {
		await create();
		await __workerForTests()?.terminate();
		expect(die).toHaveBeenCalledOnce();
		expect(die).toHaveBeenCalledWith(false);
		expect(await failure(dbQuery("SELECT 1"))).toBeInstanceOf(DbStatementError);
	});

	it("a worker that does not answer does too, as stuck", async () => {
		await create({ stallMs: 250 });
		const err = await failure(dbQuery(LONG));
		expect(err).not.toBeInstanceOf(DbStatementError);
		expect(err.message).toMatch(/no answer in 250 ms/);
		expect(die).toHaveBeenCalledOnce();
		expect(die).toHaveBeenCalledWith(true);
	});
});

describe("queue", () => {
	it("past its bound a call is refused before being sent: not applied", async () => {
		await create();
		await dbQuery("CREATE TABLE t (a)");
		const sent = Array.from({ length: 1000 }, (_, i) => dbQuery("INSERT INTO t VALUES (?)", [i]));
		const over = await failure(dbQuery("INSERT INTO t VALUES (-1)"));
		expect(over).toBeInstanceOf(DbStatementError);
		expect(over.message).toMatch(/already waiting/);
		await Promise.all(sent);
		expect((await dbQuery("SELECT COUNT(*) AS n, MIN(a) AS m FROM t")).results).toEqual([
			{ n: 1000, m: 0 },
		]);
	});
});

describe("open and close", () => {
	it("a missing file or directory refuses to open and creates nothing", async () => {
		await expect(openDb({ path: file })).rejects.toThrow(/cannot open/);
		expect(readdirSync(dir)).toEqual([]);
		await expect(openDb({ path: path.join(dir, "no", "db.sqlite") })).rejects.toThrow(
			/cannot open/,
		);
		await expect(openDb({ path: path.join(dir, "no", "db.sqlite"), create: true })).rejects.toThrow(
			/cannot open/,
		);
		expect(readdirSync(dir)).toEqual([]);
	});

	it("so does an empty file: not an initialised database", async () => {
		writeFileSync(file, "");
		await expect(openDb({ path: file })).rejects.toThrow(/not an initialised database/);
	});

	it("DB_PATH must be set and absolute; a call that could not open is not applied", async () => {
		for (const p of ["", "db.sqlite"]) {
			vi.stubEnv("DB_PATH", p);
			await expect(openDb()).rejects.toThrow(/DB_PATH/);
		}
		expect(await failure(dbQuery("SELECT 1"))).toBeInstanceOf(DbStatementError);
	});

	it("db:init creates the whole schema once; a later run and a leftover -wal are refused", async () => {
		vi.stubEnv("DB_PATH", file);
		await initDb();
		expect(readdirSync(dir)).toEqual(["db.sqlite"]);
		expect(peek("SELECT COUNT(*) AS n FROM schema_migrations")).toEqual([{ n: MIGRATIONS.length }]);
		const before = statSync(file);
		await expect(initDb()).rejects.toThrow(/already exists/);
		expect(statSync(file).mtimeMs).toBe(before.mtimeMs);
		rmSync(file);
		writeFileSync(`${file}-wal`, "x");
		await expect(initDb()).rejects.toThrow(/already exists/);
		expect(existsSync(file)).toBe(false);
	});

	it("opens on demand for a command-line tool", async () => {
		vi.stubEnv("DB_PATH", file);
		await initDb();
		// What a new process has: nothing opened, nothing closed.
		vi.resetModules();
		const fresh = await import("./db.js");
		expect((await fresh.dbQuery("SELECT 1 AS one")).results).toEqual([{ one: 1 }]);
		await fresh.closeDb();
	});

	it("closing answers every call already sent, accepts no more, and leaves one file", async () => {
		await create();
		await dbQuery("CREATE TABLE t (a)");
		const sent = Array.from({ length: 200 }, (_, i) => dbQuery("INSERT INTO t VALUES (?)", [i]));
		expect(await getWalBytes()).toBeGreaterThan(0);
		const closing = closeDb();
		const late = await failure(dbQuery("INSERT INTO t VALUES (-1)"));
		expect(late).toBeInstanceOf(DbStatementError);
		await closing;
		await Promise.all(sent);
		expect(readdirSync(dir)).toEqual(["db.sqlite"]);
		expect(peek("SELECT COUNT(*) AS n, MIN(a) AS m FROM t")).toEqual([{ n: 200, m: 0 }]);
		expect(die).not.toHaveBeenCalled();
		expect(await failure(dbQuery("SELECT 1"))).toBeInstanceOf(DbStatementError);
		await closeDb();
	});

	it("requires a SQLite without the WAL-reset bug, and backup()", () => {
		expect(() => assertEngine()).not.toThrow();
		for (const v of ["3.53.0", "3.54.1", "4.0.0"])
			expect(() => assertEngine(v, true), v).not.toThrow();
		for (const v of ["3.52.0", "3.51.3", "3.45.1", "", "x.y.z"])
			expect(() => assertEngine(v, true), v).toThrow(/too old/);
		expect(() => assertEngine("3.54.1", false)).toThrow(/backup/);
	});
});

// ── Migration ledger (#349) ─────────────────────────────────────────────────
describe("migrateDb ledger (#349)", () => {
	const recorded = async () =>
		(
			await dbQuery<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version")
		).results.map((r) => r.version);
	const ALL = MIGRATIONS.map((m) => m.version);
	const forget = (version: number) =>
		dbQuery("DELETE FROM schema_migrations WHERE version = ?", [version]);

	beforeEach(async () => {
		await create();
		await migrateDb();
	});

	it("applies every migration on a fresh DB and records each in schema_migrations", async () => {
		expect(await recorded()).toEqual(ALL);
	});

	it("skips everything when all versions are applied (1-call steady state)", async () => {
		const spies = MIGRATIONS.map((m) => vi.spyOn(m, "apply"));
		__resetDbCallsForTests();
		await migrateDb();
		expect(getDbCallsSinceBoot()).toBe(1);
		for (const s of spies) expect(s).not.toHaveBeenCalled();
		expect(await recorded()).toEqual(ALL);
		for (const s of spies) s.mockRestore();
	});

	it("applies only the pending suffix when partially recorded", async () => {
		const spies = MIGRATIONS.map((m) => vi.spyOn(m, "apply"));
		await forget(ALL[ALL.length - 1]!);
		await migrateDb();
		expect(spies.map((s) => s.mock.calls.length)).toEqual(
			ALL.map((_, i) => +(i === ALL.length - 1)),
		);
		expect(await recorded()).toEqual(ALL);
		for (const s of spies) s.mockRestore();
	});

	it("v51 drops the retired tables and sessions columns with their data; FKs and integrity clean; a second run is a no-op (#412)", async () => {
		const tables = async () =>
			(
				await dbQuery<{ name: string }>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_bindings', 'project_agent_creations', 'project_agents', 'conversation_user_meta', 'claude_conversations') ORDER BY name",
				)
			).results.map((r) => r.name);
		const sessionCols = async () =>
			(
				await dbQuery<{ name: string }>("SELECT name FROM pragma_table_info('sessions')")
			).results.map((r) => r.name);
		// Back to v50, the retired tables and columns recreated as their migrations left them.
		await forget(51);
		await dbQuery(
			"CREATE TABLE claude_conversations (st_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, cid TEXT NOT NULL, PRIMARY KEY (st_session_id, cid))",
		);
		await dbQuery(
			"CREATE TABLE conversation_user_meta (st_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, cid TEXT NOT NULL, PRIMARY KEY (st_session_id, cid))",
		);
		await dbQuery("CREATE TABLE project_agents (agent_id TEXT PRIMARY KEY)");
		await dbQuery(
			"CREATE TABLE agent_bindings (agent_id TEXT NOT NULL REFERENCES project_agents(agent_id), st_session_id TEXT)",
		);
		await dbQuery("CREATE TABLE project_agent_creations (id INTEGER PRIMARY KEY)");
		for (const c of [
			"ingest_token_hash TEXT",
			"ingest_token_hash_suspended TEXT",
			"conversation_requested INTEGER NOT NULL DEFAULT 0",
			"revocation_seq INTEGER NOT NULL DEFAULT 0",
			"recreate_fence INTEGER NOT NULL DEFAULT 0",
		])
			await dbQuery(`ALTER TABLE sessions ADD COLUMN ${c}`);
		await dbQuery("INSERT INTO users (id, username, password_hash) VALUES ('u', 'u', 'x')");
		await dbQuery(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status, ingest_token_hash, conversation_requested, revocation_seq) VALUES ('s', 'u', 'n', 'st-s', 'stopped', 'h', 1, 3)",
		);
		await dbQuery("INSERT INTO claude_conversations VALUES ('s', 'c')");
		await dbQuery("INSERT INTO conversation_user_meta VALUES ('s', 'c')");
		await dbQuery("INSERT INTO project_agents VALUES ('a')");
		await dbQuery("INSERT INTO agent_bindings VALUES ('a', 's')");
		await dbQuery("INSERT INTO project_agent_creations VALUES (1)");
		expect(await tables()).toHaveLength(5);

		await migrateDb();
		expect(await tables()).toEqual([]);
		const cols = await sessionCols();
		for (const c of RETIRED_SESSION_COLUMNS) expect(cols).not.toContain(c);
		// The session itself is untouched, only those columns are gone.
		expect((await dbQuery("SELECT session_id, name, status FROM sessions")).results).toEqual([
			{ session_id: "s", name: "n", status: "stopped" },
		]);
		expect((await dbQuery("PRAGMA foreign_key_check")).results).toEqual([]);
		expect((await dbQuery("PRAGMA integrity_check")).results).toEqual([{ integrity_check: "ok" }]);
		expect(await recorded()).toEqual(ALL);

		// A second run over the migrated base: nothing to drop, no error.
		await forget(51);
		await migrateDb();
		expect(await tables()).toEqual([]);
		expect(await sessionCols()).toEqual(cols);
		expect(await recorded()).toEqual(ALL);
	});

	// Round-1 BLOCKER regression: a prior v11 crash between DROP and CREATE
	// leaves invite_codes absent; the re-run must RECREATE it, not skip.
	it("v11 recreates invite_codes when the table is missing entirely", async () => {
		await dbQuery("DROP TABLE invite_codes");
		await forget(11);
		await migrateDb();
		const cols = (await dbQuery<{ name: string }>("PRAGMA table_info(invite_codes)")).results;
		expect(cols.map((c) => c.name)).toContain("code_hash");
		expect(await recorded()).toEqual(ALL);
	});

	// v12's three ALTERs are separate statements; a failure between them leaves
	// the ledger unrecorded with SOME columns present. The re-run must add only
	// the missing ones — an unguarded re-run dies on "duplicate column" forever.
	it("v12 re-run after a partial application adds only the missing columns", async () => {
		await dbQuery("ALTER TABLE users DROP COLUMN max_total_cpu");
		await dbQuery("ALTER TABLE users DROP COLUMN max_total_mem");
		await forget(12);
		await migrateDb();
		const cols = (await dbQuery<{ name: string }>("PRAGMA table_info(users)")).results.map(
			(c) => c.name,
		);
		expect(cols).toEqual(
			expect.arrayContaining(["max_sessions", "max_total_cpu", "max_total_mem"]),
		);
		expect(await recorded()).toEqual(ALL);
	});

	it("v71 (#1870) adds the seven continuity columns, with their defaults, to a v70 database", async () => {
		const added = [
			["agent_messages", "provenance"],
			["agent_messages", "thread_choice"],
			["conversations", "private_at"],
			["projects", "purpose"],
			["projects", "purpose_proposal"],
			["manager_profile", "identity"],
			["manager_profile", "challenge"],
		] as const;
		for (const [t, c] of added) await dbQuery(`ALTER TABLE ${t} DROP COLUMN ${c}`);
		await forget(71);
		await migrateDb();
		const info = async (t: string) =>
			(
				await dbQuery<{ name: string; type: string; notnull: number; dflt_value: string | null }>(
					`PRAGMA table_info(${t})`,
				)
			).results;
		const got: Record<string, unknown> = {};
		for (const [t, c] of added) {
			const col = (await info(t)).find((x) => x.name === c);
			got[`${t}.${c}`] = col && [col.type, col.notnull, col.dflt_value];
		}
		expect(got).toEqual({
			"agent_messages.provenance": ["TEXT", 0, null],
			"agent_messages.thread_choice": ["TEXT", 0, null],
			"conversations.private_at": ["TEXT", 0, null],
			"projects.purpose": ["TEXT", 1, "''"],
			"projects.purpose_proposal": ["TEXT", 0, null],
			"manager_profile.identity": ["TEXT", 1, "''"],
			"manager_profile.challenge": ["TEXT", 1, "'motivo'"],
		});
		expect(await recorded()).toEqual(ALL);
	});

	it("versions are unique and strictly ascending (append-only guard)", () => {
		expect(ALL).toEqual([...ALL].sort((a, b) => a - b));
		expect(new Set(ALL).size).toBe(ALL.length);
	});
});
