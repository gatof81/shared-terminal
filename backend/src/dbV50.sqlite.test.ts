import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

// v50 (#335): `external_waits` rebuilt to add outcome 'unavailable' — rows,
// AUTOINCREMENT sequence, indexes and the triggers of OTHER tables that name it survive.
let t: TestDb;
const OLD =
	"CHECK (outcome IN ('success', 'failure', 'closed', 'timeout', 'not-found', 'not-started'))";
const NEW =
	"CHECK (outcome IN ('success', 'failure', 'closed', 'timeout', 'not-found', 'not-started', 'unavailable'))";

beforeAll(async () => {
	t = await openTestDb();
});
afterAll(async () => {
	await t?.close();
});

describe("v50 rebuildExternalWaitsOutcome", () => {
	it("adds 'unavailable' keeping rows, ids, indexes and triggers; a second run changes nothing", async () => {
		const { db } = t;
		const deps = () =>
			db
				.prepare(
					"SELECT type, name FROM sqlite_master WHERE sql IS NOT NULL AND ((type = 'index' AND tbl_name = 'external_waits') OR (type = 'trigger' AND sql LIKE '%external_waits%')) ORDER BY type, name",
				)
				.all();
		// Back to the pre-v50 shape (as a v49 database has it), with rows.
		const before = deps();
		const saved = db
			.prepare(
				"SELECT type, sql FROM sqlite_master WHERE sql IS NOT NULL AND ((type = 'index' AND tbl_name = 'external_waits') OR (type = 'trigger' AND sql LIKE '%external_waits%'))",
			)
			.all() as Array<{ type: string; sql: string }>;
		const sql = (
			db.prepare("SELECT sql FROM sqlite_master WHERE name = 'external_waits'").get() as {
				sql: string;
			}
		).sql;
		expect(sql).toContain(NEW);
		db.exec("BEGIN");
		for (const n of before.filter((d) => (d as { type: string }).type === "trigger"))
			db.exec(`DROP TRIGGER "${(n as { name: string }).name}"`);
		db.exec(
			sql
				.replace(NEW, OLD)
				.replace(/CREATE TABLE (IF NOT EXISTS )?"?external_waits"?/, "CREATE TABLE ew_old"),
		);
		db.exec("DROP TABLE external_waits");
		db.exec("ALTER TABLE ew_old RENAME TO external_waits");
		for (const d of saved.filter((x) => x.type === "index")) db.exec(d.sql);
		for (const d of saved.filter((x) => x.type === "trigger")) db.exec(d.sql);
		db.exec("COMMIT");
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES ('u1', 'u1', 'x')").run();
		const ins = db.prepare(
			"INSERT INTO external_waits (owner_user_id, project_id, kind, ref, expires_at) VALUES ('u1', 'p', 'run', ?, '2999-01-01T00:00:00Z') RETURNING id",
		);
		const ids = [1, 2, 3].map((n) => (ins.get(String(n)) as { id: number }).id);
		db.prepare("DELETE FROM external_waits WHERE id = ?").run(ids[2]);
		expect(() =>
			db.prepare("UPDATE external_waits SET outcome = 'unavailable' WHERE id = ?").run(ids[0]),
		).toThrow(/CHECK/);

		const { rebuildExternalWaitsOutcome } = await import("./db.js");
		await rebuildExternalWaitsOutcome();
		const after = (
			db.prepare("SELECT sql FROM sqlite_master WHERE name = 'external_waits'").get() as {
				sql: string;
			}
		).sql;
		expect(after).toContain(NEW);
		expect(after).not.toContain("external_waits_v50");
		expect(db.prepare("SELECT id, ref FROM external_waits ORDER BY id").all()).toEqual([
			{ id: ids[0], ref: "1" },
			{ id: ids[1], ref: "2" },
		]);
		expect(deps()).toEqual(before);
		// Ids are never reused: the next one follows the deleted one.
		expect((ins.get("4") as { id: number }).id).toBe((ids[2] as number) + 1);
		db.prepare("UPDATE external_waits SET state = 'met', outcome = 'unavailable' WHERE id = ?").run(
			ids[0],
		);
		await rebuildExternalWaitsOutcome();
		expect(deps()).toEqual(before);
	});
});
