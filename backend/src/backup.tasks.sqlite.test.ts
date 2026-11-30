/**
 * backup.tasks.sqlite.test.ts — a real backup → restore of the v29 tasks:
 * goals, children, links, their history and the messages that name them, from
 * one SQLite file to a fresh one, through the real database module,
 * runBackup / runRestore, real migrations and triggers. What it pins: the restored
 * relations are the backup's, row for row — the triggers that write history
 * and bump versions on a live write add nothing while the rows are replayed.
 */

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

let db: DatabaseSyncT;
let testDb: TestDb;
let tmp: string;

beforeAll(async () => {
	tmp = await fs.mkdtemp(path.join(os.tmpdir(), "st-backup-tasks-"));
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	vi.stubEnv("WORKSPACE_ROOT", path.join(tmp, "ws"));
	await fs.mkdir(path.join(tmp, "ws"));
	testDb = await openTestDb();
	db = testDb.db;
});

afterAll(async () => {
	await testDb?.close();
	vi.unstubAllEnvs();
	await fs.rm(tmp, { recursive: true, force: true });
});

const dump = (d: DatabaseSyncT) => ({
	tasks: d.prepare("SELECT * FROM tasks ORDER BY id").all(),
	task_links: d.prepare("SELECT * FROM task_links ORDER BY task_id, kind, ref").all(),
	task_events: d.prepare("SELECT * FROM task_events ORDER BY id").all(),
	messages: d.prepare("SELECT id, task_id, reply_to FROM agent_messages ORDER BY id").all(),
});

describe("backup → restore of tasks (v29)", () => {
	it("TABLES keeps the order the v29 triggers rely on", async () => {
		const { TABLES } = await import("./backup.js");
		const at = (n: string) => TABLES.findIndex((t) => t.name === n);
		// A missing table is -1, which would pass every "before" below.
		for (const n of ["agent_messages", "task_events", "tasks", "task_links"])
			expect(at(n), n).toBeGreaterThanOrEqual(0);
		// Messages before tasks: replaying a request fires the counting trigger,
		// and the tasks restored after it land with the backup's own counters.
		expect(at("agent_messages")).toBeLessThan(at("tasks"));
		// History before tasks and links: their triggers skip what already has its event.
		expect(at("task_events")).toBeLessThan(at("tasks"));
		expect(at("tasks")).toBeLessThan(at("task_links"));
	});

	it("goals, children, links, history and the messages' task_id come back as they were", async () => {
		const { runBackup, runRestore } = await import("./backup.js");
		const U = "u-1";
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'o', 'x')").run(U);
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p', ?, 'P', 'c', 'h')",
		).run(U);
		const task = db.prepare(
			`INSERT INTO tasks (owner_user_id, project_id, parent_id, title, coordinator, origin_key, budget_limit, created_by, updated_by)
			 VALUES (?, 'p', ?, ?, ?, ?, ?, ?, ?)`,
		);
		const goal = Number(
			task.run(U, null, "Objetivo", "arq", "c:req-1", 150, "arq", "arq").lastInsertRowid,
		);
		const a = Number(task.run(U, goal, "Hija A", null, null, null, "arq", "arq").lastInsertRowid);
		const b = Number(
			task.run(U, goal, "Hija B", null, null, null, "owner", "owner").lastInsertRowid,
		);
		// Writes as the API makes them: versioned updates and links (history by trigger).
		db.prepare(
			"UPDATE tasks SET assignee = 'dev', version = version + 1, updated_by = 'arq' WHERE id = ?",
		).run(a);
		db.prepare(
			"UPDATE tasks SET status = 'done', done_at = '2026-11-26T00:00:00.000Z', done_by = 'qa', version = version + 1, updated_by = 'qa' WHERE id = ?",
		).run(b);
		const link = db.prepare(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, ?, ?, ?)",
		);
		link.run(U, a, "pr", "812", "dev");
		link.run(U, a, "dep", String(b), "arq");
		link.run(U, goal, "external", "espera a la persona", "arq");
		const msg = db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, task_id) VALUES (?, ?, ?, ?, ?, 'x', 'done', ?)",
		);
		const req = Number(msg.run(U, "arq", "dev", "request", null, a).lastInsertRowid);
		msg.run(U, "dev", "arq", "reply", req, a);
		msg.run(U, "owner", "arq", "request", null, null);

		const before = dump(db);
		expect(before.task_events.length).toBe(3 + 2 + 3);
		expect((before.tasks.find((t) => t.id === a) as { version: number }).version).toBe(4);

		const out = path.join(tmp, ".backups", "b1");
		const manifest = await runBackup(out);
		expect(manifest.tables).toMatchObject({ tasks: 3, task_links: 3, task_events: 8 });

		await testDb.close();
		testDb = await openTestDb();
		db = testDb.db;
		await runRestore(out);
		expect(dump(db)).toEqual(before);

		// --force over a target that already holds all of it (the re-run after a
		// partial restore): the request replays fire the counting trigger and
		// the task/link replays meet their events — the TABLES order is what
		// keeps counters, versions and history identical to the dump.
		expect(before.tasks.find((t) => t.id === a)).toMatchObject({ requests_used: 1 });
		expect(before.tasks.find((t) => t.id === goal)).toMatchObject({ budget_used: 1 });
		await expect(runRestore(out)).rejects.toThrow(/not empty/);
		await runRestore(out, { force: true });
		expect(dump(db)).toEqual(before);
		await runRestore(out, { force: true });
		expect(dump(db)).toEqual(before);

		// A live write after the restore still records its history and bumps the version.
		db.prepare(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'pr', '900', 'dev')",
		).run(U, a);
		const after = dump(db);
		expect(after.task_events.length).toBe(before.task_events.length + 1);
		expect((after.tasks.find((t) => t.id === a) as { version: number }).version).toBe(5);
	});
});
