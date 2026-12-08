/**
 * v47 (5C) on data written with the v46 schema: `external_waits` is rebuilt
 * with its new CHECKs (task-deps, not-started, held_reason) keeping every row,
 * id, event and the id sequence, in steps that can be cut short and run again;
 * the triggers of other tables that name it survive the rebuild.
 */

import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";

let t: TestDb;
let db: DatabaseSync;
const O = "u-1";
type Row = Record<string, unknown>;
const waits = () => db.prepare("SELECT * FROM external_waits ORDER BY id").all() as Row[];
let before: Row[] = [];

beforeAll(async () => {
	t = await openTestDb({ migrate: false });
	db = t.db;
	const { MIGRATIONS } = await import("../db.js");
	for (const m of MIGRATIONS) if (m.version <= 46) await m.apply();
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'u', 'x')").run(O);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, repo) VALUES ('p', ?, 'P', 'c', 'h', 'o/r')",
	).run(O);
	const task = db
		.prepare(
			"INSERT INTO tasks (owner_user_id, project_id, title, created_by, updated_by) VALUES (?, 'p', 'T', 'owner', 'owner') RETURNING id",
		)
		.get(O) as { id: number };
	const ins = db.prepare(
		`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, task_id, message_id, kind, ref, state, outcome, delivery, expires_at)
		 VALUES (?, 'p', 'ag', 'dev', ?, 1, ?, ?, ?, ?, ?, '2099-01-01T00:00:00.000Z')`,
	);
	ins.run(O, task.id, "pr-checks", "5", "open", null, null);
	ins.run(O, null, "run", "9", "met", "failure", "suppressed");
	ins.run(O, task.id, "deploy", "a".repeat(40), "expired", "timeout", "suppressed");
	// A deleted last row: AUTOINCREMENT must never hand its id out again.
	ins.run(O, null, "run", "10", "cancelled", null, null);
	db.prepare("DELETE FROM external_waits WHERE ref = '10'").run();
	before = waits();
});

afterAll(async () => {
	await t?.close();
});

describe("v47: external_waits rebuilt", () => {
	it("keeps every row and the sequence; a cut-short run finishes on the next one", async () => {
		const { MIGRATIONS } = await import("../db.js");
		const v47 = MIGRATIONS.find((m) => m.version === 47);
		if (!v47) throw new Error("no v47");
		// A run cut during the copy left a partial new table: the next run redoes it.
		db.exec("CREATE TABLE external_waits_v47 AS SELECT * FROM external_waits WHERE 0");
		await v47.apply();
		await v47.apply();
		const after = waits();
		expect(after.map(({ held_reason: _h, held_detail: _d, ...r }) => r)).toEqual(before);
		const sql = (
			db.prepare("SELECT sql FROM sqlite_master WHERE name = 'external_waits'").get() as {
				sql: string;
			}
		).sql;
		expect(sql).toContain("'task-deps'");
		expect(sql).toContain("held_reason");
		const next = db
			.prepare(
				"INSERT INTO external_waits (owner_user_id, project_id, kind, ref, state, outcome, expires_at) VALUES (?, 'p', 'task-deps', '1', 'met', 'not-started', 'x') RETURNING id",
			)
			.get(O) as { id: number };
		expect(next.id).toBe(5);
		expect(() =>
			db
				.prepare(
					"INSERT INTO external_waits (owner_user_id, project_id, kind, ref, expires_at) VALUES (?, 'p', 'nope', '1', 'x')",
				)
				.run(O),
		).toThrow(/CHECK/);
	});

	it("the triggers of other tables still cancel open waits; the indexes are back", () => {
		db.prepare("UPDATE projects SET repo = 'o/other' WHERE project_id = 'p'").run();
		expect(db.prepare("SELECT state, reason FROM external_waits WHERE ref = '5'").get()).toEqual({
			state: "cancelled",
			reason: "repo-changed",
		});
		const names = (
			db
				.prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'external_waits' ORDER BY name")
				.all() as Array<{ name: string }>
		).map((r) => r.name);
		for (const n of [
			"idx_external_waits_one_open",
			"idx_external_waits_open",
			"idx_external_waits_held",
			"idx_external_waits_undelivered",
			"idx_external_waits_delivered",
			"trg_external_wait_closed",
			"trg_external_wait_delivery",
		])
			expect(names).toContain(n);
		for (const n of ["trg_external_waits_task_done", "trg_external_waits_repo_changed"])
			expect(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = ?").get(n)).toEqual({
				x: 1,
			});
	});
});
