import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, migrateDb, openDb } from "./db.js";
import { D1Reader, decodeSql, encodeSql, importD1 } from "./importD1.js";

const { DatabaseSync } = createRequire(__filename)("node:sqlite") as typeof import("node:sqlite");

// ── A simulated D1 ──────────────────────────────────────────────────────────

type Override = (sql: string, n: number) => Response | undefined;

/** Cloudflare's HTTP envelope over a SQLite file. Keeps what was sent. */
function fakeD1(db: DatabaseSyncT, override: Override = () => undefined) {
	const sent: string[] = [];
	const fetchImpl = (async (url: string, init: RequestInit) => {
		expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/d1/database/dbid/query");
		expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-SECRET");
		const { sql, params } = JSON.parse(init.body as string) as { sql: string; params: string[] };
		sent.push(sql);
		const special = override(sql, sent.length);
		if (special) return special;
		// Only what is ASCII text (or null, or a count) may travel: nothing below is D1's JSON of a value.
		const results = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
		return Response.json({
			success: true,
			errors: [],
			result: [
				{
					success: true,
					results,
					meta: { rows_read: results.length, rows_written: 0, changed_db: false },
				},
			],
		});
	}) as unknown as typeof fetch;
	return { sent, fetchImpl };
}

const refused = (status: number, code: number, message: string) =>
	Response.json({ success: false, errors: [{ code, message }], result: [] }, { status });

// ── Fixture: the real schema, real triggers, awkward values ─────────────────

let root: string;
let source: string;

beforeAll(async () => {
	root = mkdtempSync(path.join(tmpdir(), "st-import-test-"));
	source = path.join(root, "d1.sqlite");
	await openDb({ path: source, create: true });
	await migrateDb();
	await closeDb();
	const db = new DatabaseSync(source);
	db.exec(`
		CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID;
		INSERT INTO _cf_KV VALUES ('a', x'00');
		CREATE TABLE inert (a, "odd ""name" TEXT DEFAULT ('x'), i INTEGER, UNIQUE (a, i));
		CREATE INDEX idx_inert ON inert (i) WHERE i > 0;
		CREATE TRIGGER trg_inert AFTER INSERT ON inert BEGIN INSERT INTO inert_log (what) VALUES ('fired'); END;
		CREATE TABLE inert_log (id INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT);
		CREATE TABLE emptied (id INTEGER PRIMARY KEY AUTOINCREMENT);
		INSERT INTO emptied VALUES (41); DELETE FROM emptied;
		INSERT INTO inert (rowid, a, "odd ""name", i) VALUES
			(-7, 5, 'five', 1), (3, 5.0, '5.0', 9007199254740993), (4, '5.0', 'a' || char(0) || 'b', -9223372036854775808),
			(10, x'', '', 9223372036854775807), (11, x'00ff', CAST(x'fffe41' AS TEXT), NULL), (12, '', 'ñ€😀', 1.5),
			(13, 0.1, char(10) || '''"', 0), (14, -1e300, NULL, 2), (15, 5e-324, NULL, 3), (16, '5', NULL, 'not a number');
		INSERT INTO users (id, username, password_hash) VALUES ('u1', 'ana', 'VALUE-hash');
		INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p1', 'u1', 'VALUE-project', 'c1', 'h');
	`);
	// More than one page, with gaps in the keys.
	const add = db.prepare(
		"INSERT INTO agent_messages (id, owner_user_id, from_id, to_id, kind, body, state) VALUES (?, 'u1', 'u1', 1, 'request', ?, 'done')",
	);
	const a = db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name) VALUES ('s1', 'u1', 'n', 'c')",
	);
	a.run();
	for (let i = 1; i <= 130; i++) add.run(i * 3, `VALUE-body ${i} \u0000 ${"x".repeat(i * 20)}`);
	db.close();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let dir: string;
let dbPath: string;
let d1: DatabaseSyncT;
let lines: string[];
beforeEach(() => {
	dir = mkdtempSync(path.join(root, "out-"));
	dbPath = path.join(dir, "db.sqlite");
	d1 = new DatabaseSync(source);
	// Any write to "D1" would fail the request.
	d1.exec("PRAGMA query_only = 1");
	lines = [];
	return () => d1.close();
});

const env = () => ({
	DB_PATH: dbPath,
	CLOUDFLARE_ACCOUNT_ID: "acc",
	CLOUDFLARE_API_TOKEN: "tok-SECRET",
	D1_DATABASE_ID: "dbid",
});
const run = (
	fetchImpl: typeof fetch,
	more: { beforeVerify?: (file: string) => void } = {},
): Promise<number> => importD1(env(), { fetchImpl, out: (l) => lines.push(l), ...more });
const report = () => lines.join("\n");
const all = (db: DatabaseSyncT, sql: string) => db.prepare(sql).all();

/** Edit the unverified file. */
const tamper = (sql: string) => ({
	beforeVerify: (file: string) => {
		const db = new DatabaseSync(file);
		db.exec("PRAGMA foreign_keys = OFF");
		db.exec(sql);
		db.close();
	},
});

const expectNoGo = (why: RegExp) => {
	expect(report()).toMatch(why);
	expect(lines[lines.length - 1]).toMatch(/^VERDICT: NO-GO/);
	expect(existsSync(dbPath)).toBe(false);
	expect(report()).not.toContain("VALUE-");
	expect(report()).not.toContain("tok-SECRET");
};

describe("importD1", () => {
	it("GO: every value, key, sequence and object arrives identical", async () => {
		const { sent, fetchImpl } = fakeD1(d1);
		expect(await run(fetchImpl), report()).toBe(0);
		expect(lines[lines.length - 1]).toMatch(/^VERDICT: GO/);
		expect(readdirSync(dir)).toEqual(["db.sqlite"]);
		for (const sql of sent) expect(sql).toMatch(/^SELECT /);

		const db = new DatabaseSync(dbPath);
		for (const t of [
			"inert",
			"inert_log",
			"users",
			"projects",
			"agent_messages",
			"schema_migrations",
		]) {
			const cols = (all(d1, `PRAGMA table_info(${t})`) as Array<{ name: string }>).map(
				(c) => `"${c.name.replace(/"/g, '""')}"`,
			);
			// Independent of the importer's own encoding.
			const sql = `SELECT rowid AS r, ${cols.map((c, i) => `typeof(${c}) AS t${i}, hex(CAST(${c} AS BLOB)) AS h${i}, quote(${c}) AS q${i}`).join(", ")} FROM ${t} ORDER BY rowid`;
			expect(all(db, sql)).toEqual(all(d1, sql));
		}
		expect(
			all(
				db,
				'SELECT typeof(a) t, quote(a) q, hex("odd ""name") h, CAST(i AS TEXT) i FROM inert WHERE rowid IN (3, 4) ORDER BY rowid',
			).map((r) => ({ ...(r as object) })),
		).toEqual([
			{ t: "real", q: "5.0", h: "352E30", i: "9007199254740993" },
			{ t: "text", q: "'5.0'", h: "610062", i: "-9223372036854775808" },
		]);
		const master =
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE '%\\_cf\\_%' ESCAPE '\\' ORDER BY type, name";
		expect(all(db, master)).toEqual(all(d1, master));
		const seq = "SELECT * FROM sqlite_sequence ORDER BY name";
		expect(all(db, seq)).toEqual(all(d1, seq));
		expect(all(db, "SELECT seq FROM sqlite_sequence WHERE name = 'emptied'")).toMatchObject([
			{ seq: 41 },
		]);
		// No trigger fired on a copied row.
		expect(all(db, "SELECT * FROM inert_log")).toHaveLength(10);
		db.close();

		// The backend's own guard accepts it, and there is nothing to migrate.
		await openDb({ path: dbPath });
		await migrateDb();
		await closeDb();
	});

	it("the report has counts and hashes, the rows spent, and no value", async () => {
		const { fetchImpl } = fakeD1(d1);
		expect(await run(fetchImpl)).toBe(0);
		expect(report()).toMatch(/^agent_messages \| 130 \| 130 \| ([0-9a-f]{64}) \| \1 \| yes$/m);
		expect(report()).toMatch(/left out \(internal\): .*_cf_KV/);
		expect(report()).toMatch(/extra: table inert$/m);
		expect(report()).toMatch(/D1: \d+ requests, [1-9]\d* rows read, 0 rows written/);
		expect(report()).not.toContain("VALUE-");
		expect(report()).not.toContain("tok-SECRET");
	});

	for (const [what, sql, why] of [
		[
			"a changed value",
			"UPDATE agent_messages SET body = body || ' ' WHERE id = 9",
			/agent_messages: rows or content differ/,
		],
		[
			"5 for 5.0",
			"UPDATE inert SET a = 6 WHERE rowid = -7; UPDATE inert SET a = 5 WHERE rowid = 3",
			/inert: rows or content differ/,
		],
		[
			"text after a NUL",
			'UPDATE inert SET "odd ""name" = \'a\' WHERE rowid = 4',
			/inert: rows or content differ/,
		],
		["a missing row", "DELETE FROM users", /users: rows or content differ/],
		["a missing index", "DROP INDEX idx_inert", /index idx_inert: only in D1/],
		[
			"an extra trigger",
			"CREATE TRIGGER tx AFTER INSERT ON users BEGIN SELECT 1; END",
			/trigger tx: only in the file/,
		],
		[
			"a sequence",
			"UPDATE sqlite_sequence SET seq = 40 WHERE name = 'emptied'",
			/sqlite_sequence: emptied differs/,
		],
	] as const)
		it(`NO-GO: ${what} differs`, async () => {
			const { fetchImpl } = fakeD1(d1);
			expect(await run(fetchImpl, tamper(sql))).toBe(1);
			expectNoGo(why);
			expect(readdirSync(dir)).toEqual([expect.stringMatching(/^db\.sqlite\.import-/)]);
		});

	for (const [what, sql, why] of [
		[
			"a foreign key violation",
			"INSERT INTO sessions (session_id, user_id, name, container_name) VALUES ('s2', 'nobody', 'n', 'c')",
			/foreign_key_check: 1 in sessions/,
		],
		[
			"a migration not applied",
			"DELETE FROM schema_migrations WHERE version = 30",
			/ledger: not this build's migrations/,
		],
		[
			"an object the build needs",
			"DROP INDEX idx_sessions_user",
			/fresh schema: index idx_sessions_user is missing/,
		],
		[
			"a column the build needs",
			"ALTER TABLE sessions DROP COLUMN external_ref",
			/fresh schema: sessions lacks the column external_ref/,
		],
	] as const)
		it(`NO-GO: D1 itself has ${what}`, async () => {
			const copy = path.join(dir, "src.sqlite");
			d1.exec("PRAGMA query_only = 0");
			d1.exec(`VACUUM INTO '${copy}'`);
			const src = new DatabaseSync(copy);
			src.exec("PRAGMA foreign_keys = OFF");
			if (sql.includes("external_ref")) src.exec("DROP INDEX IF EXISTS idx_sessions_external_ref");
			src.exec(sql);
			const { fetchImpl } = fakeD1(src);
			expect(await run(fetchImpl)).toBe(1);
			src.close();
			expectNoGo(why);
		});

	it("NO-GO: D1 changed during the import", async () => {
		const { fetchImpl } = fakeD1(d1);
		const other = new DatabaseSync(source);
		const code = await run(fetchImpl, {
			beforeVerify: () => other.exec("UPDATE users SET username = 'VALUE-new'"),
		});
		other.exec("UPDATE users SET username = 'ana'");
		other.close();
		expect(code).toBe(1);
		expectNoGo(/users: rows or content differ/);
	});

	it("never replaces a file that appeared meanwhile", async () => {
		const { fetchImpl } = fakeD1(d1);
		const code = await run(fetchImpl, { beforeVerify: () => writeFileSync(dbPath, "other") });
		expect(code).toBe(1);
		expect(report()).toMatch(/stopped during the installation: EEXIST/);
		expect(readdirSync(dir)).toContain("db.sqlite");
	});
});

describe("stops", () => {
	const stopping: Array<[string, () => Response, RegExp]> = [
		[
			"the daily quota (7500)",
			() => refused(400, 7500, "Exceeded maximum D1 daily read limit"),
			/7500 Exceeded/,
		],
		["429", () => refused(429, 10000, "Rate limited"), /HTTP 429/],
		["a 5xx with code 7500", () => refused(500, 7500, "internal"), /HTTP 500/],
		["an answer that is not JSON", () => new Response("<html>", { status: 200 }), /HTTP 200/],
		[
			"no result set",
			() => Response.json({ success: true, errors: [], result: [] }),
			/no result set/,
		],
		[
			"a read that says it wrote",
			() =>
				Response.json({
					success: true,
					result: [{ success: true, results: [], meta: { rows_read: 1, rows_written: 1 } }],
				}),
			/changed the database/,
		],
	];
	for (const [what, answer, why] of stopping)
		for (const at of [1, 12, 60])
			it(`${what} at request ${at}: nothing else is sent`, async () => {
				const { sent, fetchImpl } = fakeD1(d1, (_, n) => (n === at ? answer() : undefined));
				expect(await run(fetchImpl)).toBe(1);
				expect(sent).toHaveLength(at);
				expectNoGo(why);
			});

	it("no answer: nothing else is sent", async () => {
		let calls = 0;
		const code = await run((() => {
			calls++;
			return Promise.reject(new TypeError("fetch failed tok-SECRET"));
		}) as typeof fetch);
		expect([code, calls]).toEqual([1, 1]);
		expectNoGo(/did not answer/);
	});

	it("a refused sqlite_sequence falls back to MAX(rowid) and says so", async () => {
		const { fetchImpl } = fakeD1(d1, (sql) =>
			sql.includes("FROM sqlite_sequence")
				? refused(400, 7500, "not authorized: SQLITE_AUTH")
				: undefined,
		);
		expect(await run(fetchImpl), report()).toBe(0);
		expect(report()).toMatch(/sqlite_sequence: D1 REFUSED the read; the file has MAX\(rowid\)/);
		const db = new DatabaseSync(dbPath);
		expect(all(db, "SELECT seq FROM sqlite_sequence WHERE name = 'agent_messages'")).toMatchObject([
			{ seq: 390 },
		]);
		db.close();
	});

	it("a quota error on sqlite_sequence is not that fallback", async () => {
		const { sent, fetchImpl } = fakeD1(d1, (sql) =>
			sql.includes("FROM sqlite_sequence") ? refused(400, 7500, "daily limit exceeded") : undefined,
		);
		expect(await run(fetchImpl)).toBe(1);
		expect(sent).toHaveLength(2);
		expectNoGo(/daily limit/);
	});
});

describe("refuses before asking D1 anything", () => {
	it("an existing file, or a -wal or -shm of it", async () => {
		for (const suffix of ["", "-wal", "-shm"]) {
			const { sent, fetchImpl } = fakeD1(d1);
			writeFileSync(`${dbPath}${suffix}`, "keep");
			expect(await run(fetchImpl)).toBe(2);
			expect(sent).toHaveLength(0);
			expect(report()).toMatch(/already exists/);
			rmSync(`${dbPath}${suffix}`);
		}
	});
	it("a missing variable, a relative DB_PATH, a missing directory", async () => {
		const { sent, fetchImpl } = fakeD1(d1);
		for (const bad of [
			{ CLOUDFLARE_API_TOKEN: "" },
			{ D1_DATABASE_ID: undefined },
			{ DB_PATH: "db.sqlite" },
			{ DB_PATH: path.join(dir, "nope", "db.sqlite") },
		])
			expect(await importD1({ ...env(), ...bad }, { fetchImpl, out: () => undefined })).toBe(2);
		expect(sent).toHaveLength(0);
		expect(readdirSync(dir)).toEqual([]);
	});
});

describe("D1Reader", () => {
	it("sends only a single SELECT", async () => {
		const { sent, fetchImpl } = fakeD1(d1);
		for (const sql of [
			"INSERT INTO users (id) VALUES ('x')",
			"UPDATE users SET id = 'x'",
			"DELETE FROM users",
			"REPLACE INTO users (id) VALUES ('x')",
			"DROP TABLE users",
			"CREATE TABLE x (a)",
			"ALTER TABLE users ADD COLUMN x",
			"PRAGMA user_version = 3",
			"PRAGMA optimize",
			"WITH a AS (SELECT 1) DELETE FROM users",
			"SELECT 1; DELETE FROM users",
			"VACUUM",
			" /* x */ DELETE FROM users",
		]) {
			const r = new D1Reader({ account: "acc", token: "tok-SECRET", database: "dbid" }, fetchImpl);
			await expect(r.read(sql), sql).rejects.toThrow(/only a single SELECT/);
		}
		expect(sent).toHaveLength(0);
	});

	it("stops at its read cap", async () => {
		const { sent, fetchImpl } = fakeD1(d1, () =>
			Response.json({
				success: true,
				result: [{ success: true, results: [], meta: { rows_read: 150_000, rows_written: 0 } }],
			}),
		);
		const r = new D1Reader({ account: "acc", token: "tok-SECRET", database: "dbid" }, fetchImpl);
		await r.read("SELECT 1");
		await r.read("SELECT 1");
		await expect(r.read("SELECT 1")).rejects.toThrow(/read cap/);
		expect(sent).toHaveLength(2);
	});
});

describe("value encoding", () => {
	it("a double survives bit by bit, and is compared exactly", () => {
		const db = new DatabaseSync(":memory:");
		const enc = db.prepare(`SELECT ${encodeSql("?1")} AS e`);
		const dec = db.prepare(`SELECT ${decodeSql("?1")} AS v`);
		const round = (x: number) => {
			const e = (enc.all(x)[0] as { e: string }).e;
			return [e[0], (dec.all(e)[0] as { v: number }).v] as const;
		};
		const fixed = [
			5,
			-5,
			0,
			0.1,
			1 / 3,
			-1.5,
			2 ** 53,
			2 ** 62,
			-(2 ** 62),
			1790000000.123,
			0.001,
			2 ** -62,
		];
		for (let i = 0; i < 5000; i++) fixed.push((Math.random() - 0.5) * 10 ** (i % 19));
		// Printed decimals, whose neighbours are one unit in the last place away.
		for (let i = 1; i < 1000; i++) fixed.push(i / 100, 1 + i * Number.EPSILON);
		const seen = new Set<string>();
		for (const x of fixed) {
			const [kind, v] = round(x);
			expect(v, String(x)).toBe(x);
			if (Math.abs(x) >= 0.001 || x === 0) expect(kind, String(x)).toBe("r");
			seen.add((enc.all(x)[0] as { e: string }).e);
		}
		expect(seen.size).toBe(new Set(fixed).size);
		// Out of that range the decimal text is used; here it still comes back.
		for (const x of [1e300, -1e21, 5e-324, 2 ** 63]) expect(round(x)).toEqual(["R", x]);
		db.close();
	});
});
