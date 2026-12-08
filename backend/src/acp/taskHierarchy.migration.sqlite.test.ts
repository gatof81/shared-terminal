/**
 * v45 (Etapa 5E, #1022 Addendum 1) on data written with the v42 schema: the
 * migration adds columns and backfills them — no rebuild of `tasks`, every id,
 * version, event and the id sequence kept — and rebuilds `task_links` with its
 * new CHECK in steps that can be cut short and run again.
 */

import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";

let t: TestDb;
let db: DatabaseSync;
const O = "u-1";

type Row = Record<string, unknown>;
const tasks = () => db.prepare("SELECT * FROM tasks ORDER BY id").all() as Row[];
const pick = (rows: Row[], cols: string[]) =>
	rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
const V29_COLS = [
	"id",
	"parent_id",
	"title",
	"status",
	"version",
	"coordinator",
	"origin_key",
	"budget_used",
	"requests_used",
	"done_at",
];

beforeAll(async () => {
	t = await openTestDb({ migrate: false });
	db = t.db;
	const { MIGRATIONS } = await import("../db.js");
	for (const m of MIGRATIONS) if (m.version <= 42) await m.apply();
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'u', 'x')").run(O);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p', ?, 'P', 'c', 'h')",
	).run(O);
	const ins = db.prepare(
		`INSERT INTO tasks (owner_user_id, project_id, parent_id, title, status, coordinator, origin_key, done_at, budget_used, requests_used, created_by, updated_by)
		 VALUES (?, 'p', ?, ?, ?, ?, ?, ?, ?, ?, 'owner', 'owner') RETURNING id`,
	);
	const id = (...a: unknown[]) => (ins.get(O, ...(a as never[])) as { id: number }).id;
	const goal = id(null, "Objetivo", "todo", "arq", "c:x", null, 0, 0);
	const parent = id(null, "Con hijas", "doing", "arq", null, null, 3, 0);
	const done = id(parent, "Hecha", "done", null, null, "2026-11-01T00:00:00.000Z", 0, 2);
	const open = id(parent, "Abierta", "todo", null, null, null, 0, 1);
	id(null, "Suelta", "done", "dev", null, "2026-11-02T00:00:00.000Z", 0, 0);
	db.prepare(
		"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'dep', ?, 'owner'), (?, ?, 'pr', '12', 'owner')",
	).run(O, open, String(done), O, parent);
	expect(goal).toBe(1);
	// A deleted last row: AUTOINCREMENT must never hand its id out again.
	const gone = id(null, "Borrada", "todo", null, null, null, 0, 0);
	db.prepare("DELETE FROM task_events WHERE task_id = ?").run(gone);
	db.prepare("DELETE FROM tasks WHERE id = ?").run(gone);
});

afterAll(async () => {
	await t?.close();
});

describe("v45 migration on v42 data", () => {
	it("keeps every row, version, link and event; backfills type, root, resolution; writes no history", async () => {
		const before = pick(tasks(), V29_COLS);
		const links = db.prepare("SELECT * FROM task_links ORDER BY task_id, kind").all();
		const events = db.prepare("SELECT * FROM task_events ORDER BY id").all();
		const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tasks'").get();
		const { applyTaskHierarchy } = await import("../db.js");
		await applyTaskHierarchy();
		const after = tasks();
		expect(pick(after, V29_COLS)).toEqual(before);
		expect(db.prepare("SELECT * FROM task_links ORDER BY task_id, kind").all()).toEqual(links);
		expect(db.prepare("SELECT * FROM task_events ORDER BY id").all()).toEqual(events);
		expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tasks'").get()).toEqual(seq);
		// Named columns: this connection's `*` may still be the v42 table's.
		expect(
			db.prepare("SELECT id, type, root_id, resolution, archived_at FROM tasks ORDER BY id").all(),
		).toEqual([
			{ id: 1, type: "epic", root_id: 1, resolution: null, archived_at: null },
			{ id: 2, type: "epic", root_id: 2, resolution: null, archived_at: null },
			{ id: 3, type: "task", root_id: 2, resolution: "done", archived_at: null },
			{ id: 4, type: "task", root_id: 2, resolution: null, archived_at: null },
			{ id: 5, type: "task", root_id: 5, resolution: "done", archived_at: null },
		]);
		// The new link kinds are accepted, the old CHECK is gone, the trigger is back.
		db.prepare(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, 4, 'relates', '5', 'owner')",
		).run(O);
		expect(
			(db.prepare("SELECT version FROM tasks WHERE id = 4").get() as { version: number }).version,
		).toBe(3); // 2 after its dep, before v45
		expect(() =>
			db
				.prepare(
					"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, 4, 'nope', '5', 'owner')",
				)
				.run(O),
		).toThrow(/CHECK/);
		// A new row takes the next id, never the deleted one's.
		const n = db
			.prepare(
				"INSERT INTO tasks (owner_user_id, project_id, title, created_by, updated_by) VALUES (?, 'p', 'nueva', 'o', 'o') RETURNING id",
			)
			.get(O) as { id: number };
		expect(n.id).toBe(7);
		expect(db.prepare("SELECT root_id FROM tasks WHERE id = 7").get()).toEqual({ root_id: 7 });
	});

	it("runs again over itself, and finishes a rebuild cut short between the copy and the rename", async () => {
		const { applyTaskHierarchy } = await import("../db.js");
		const links = db.prepare("SELECT * FROM task_links ORDER BY task_id, kind").all();
		await applyTaskHierarchy();
		expect(db.prepare("SELECT * FROM task_links ORDER BY task_id, kind").all()).toEqual(links);
		// Cut after the old table was dropped: only the copy is left.
		db.exec("ALTER TABLE task_links RENAME TO task_links_v45");
		await applyTaskHierarchy();
		expect(db.prepare("SELECT * FROM task_links ORDER BY task_id, kind").all()).toEqual(links);
		expect(
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE name IN ('task_links_v45', 'trg_task_link_added') ORDER BY name",
				)
				.all(),
		).toEqual([{ name: "trg_task_link_added" }]);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
	});

	it("reports what the data already breaks of the new rules, and corrects nothing (G3)", async () => {
		const { applyTaskHierarchy } = await import("../db.js");
		// Rows the writes of v45 refuse, as v42 data could hold them.
		db.prepare("UPDATE tasks SET status = 'done' WHERE id = 2").run();
		const dep = db.prepare(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'dep', ?, 'owner')",
		);
		dep.run(O, 4, "2");
		dep.run(O, 1, "5");
		dep.run(O, 5, "1");
		const report = await applyTaskHierarchy();
		expect(report).toEqual({ doneWithOpen: [2], depCycles: [1, 5], depOnAncestor: [4] });
		expect(db.prepare("SELECT status FROM tasks WHERE id = 2").get()).toEqual({ status: "done" });
	});
});
