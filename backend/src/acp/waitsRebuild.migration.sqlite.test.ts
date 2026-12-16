/**
 * v55 on data written with the v54 schema: `external_waits` rebuilt without the
 * closed lists in `kind`, `outcome` and `held_reason` (they live in code). Every
 * row, the id sequence, the table's 12 indexes and 6 triggers kept exactly;
 * the nine triggers of OTHER tables that write it still do, each checked with a
 * real write; the steps can be cut short and run again; and every value the
 * triggers write is in the lists the code keeps.
 */

import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";

let t: TestDb;
let db: DatabaseSync;
const O = "u-1";
const SID = "dddddddd-0000-4000-8000-000000000001";
const SID2 = "dddddddd-0000-4000-8000-000000000002";
let dev = "";
let qa = "";
let refs = 1000;

type Row = Record<string, unknown>;
const waits = () => db.prepare("SELECT * FROM external_waits ORDER BY id").all() as Row[];
const ownDdl = () =>
	db
		.prepare(
			"SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'external_waits' AND sql IS NOT NULL AND type != 'table' ORDER BY type, name",
		)
		.all() as Array<{ type: string; name: string; sql: string }>;
const writers = () =>
	db
		.prepare(
			"SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name != 'external_waits' AND sql LIKE '%external_waits%' ORDER BY name",
		)
		.all() as Array<{ name: string; tbl_name: string; sql: string }>;
const seq = () => db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'external_waits'").all();
const open = (o: {
	agentId?: string | null;
	agent?: string | null;
	project?: string;
	task?: number | null;
	context?: string | null;
	kind?: string;
	ref?: string;
}) =>
	Number(
		(
			db
				.prepare(
					`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, context, task_id, kind, ref, expires_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day')) RETURNING id`,
				)
				.get(
					O,
					o.project ?? "p",
					o.agentId === undefined ? dev : o.agentId,
					o.agent === undefined ? "dev" : o.agent,
					o.context ?? null,
					o.task ?? null,
					o.kind ?? "pr-merged",
					o.ref ?? String(++refs),
				) as { id: number }
		).id,
	);
const stateOf = (id: number) =>
	db.prepare("SELECT state, reason FROM external_waits WHERE id = ?").get(id);
const task = (title: string, parent: number | null = null, assignee: string | null = "dev") =>
	(
		db
			.prepare(
				`INSERT INTO tasks (owner_user_id, project_id, parent_id, title, assignee, created_by, updated_by)
				 VALUES (?, 'p', ?, ?, ?, 'owner', 'owner') RETURNING id`,
			)
			.get(O, parent, title, assignee) as { id: number }
	).id;

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	t = await openTestDb({ migrate: false });
	db = t.db;
	const { MIGRATIONS } = await import("../db.js");
	for (const m of MIGRATIONS) if (m.version <= 54) await m.apply();
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'u', 'x')").run(O);
	for (const p of ["p", "p2"])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, repo, automation, deploy_source) VALUES (?, ?, ?, ?, 'h', 'o/r', 'active', 'server')",
		).run(p, O, p, `c-${p}`);
	for (const sid of [SID, SID2])
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'a', ?, 'running')",
		).run(sid, O, `st-${sid.slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	dev = (await acp.create(SID, O, "dev", { projectId: "p" })).agent_id;
	qa = (await acp.create(SID2, O, "qa", { projectId: "p" })).agent_id;
	// Rows of every shape the table holds, and a deleted last one (its id must never come back).
	open({});
	const met = open({ kind: "pr-checks", ref: "2" });
	db.prepare(
		`UPDATE external_waits SET state = 'met', outcome = 'failure', outcome_sha = ?, outcome_json = '{"failed":1}',
			outcome_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
			delivery = 'held', held_reason = 'loop', delivery_note = 'x' WHERE id = ?`,
	).run("a".repeat(40), met);
	open({ kind: "deploy", ref: "b".repeat(40), context: null });
	const gone = open({ ref: "99" });
	db.prepare("DELETE FROM external_wait_events WHERE wait_id = ?").run(gone);
	db.prepare("DELETE FROM external_waits WHERE id = ?").run(gone);
});

afterAll(async () => {
	await t?.close();
	vi.unstubAllEnvs();
});

describe("v55: external_waits rebuilt without closed lists", () => {
	it("keeps every row, the sequence, its 12 indexes and 6 triggers exactly; the other tables' 9 writers stay", async () => {
		const rows = waits();
		const ids = seq();
		const ddl = ownDdl();
		const others = writers();
		expect(ddl.filter((x) => x.type === "index")).toHaveLength(12);
		expect(ddl.filter((x) => x.type === "trigger")).toHaveLength(6);
		expect(others).toHaveLength(9);
		// A run cut short before: a stray copy is dropped and made again.
		db.exec("CREATE TABLE external_waits_v55 (stray INTEGER)");
		const { MIGRATIONS } = await import("../db.js");
		const v55 = MIGRATIONS.find((m) => m.version === 55);
		await v55?.apply();
		expect(waits()).toEqual(rows);
		expect(seq()).toEqual(ids);
		expect(ownDdl()).toEqual(ddl);
		expect(writers()).toEqual(others);
		const sql = (
			db.prepare("SELECT sql FROM sqlite_master WHERE name = 'external_waits'").get() as {
				sql: string;
			}
		).sql;
		expect(sql).not.toMatch(/CHECK \((kind|outcome|held_reason) IN/);
		expect(sql).toMatch(/CHECK \(state IN/);
		expect(sql).toMatch(/CHECK \(delivery IN/);
		expect(
			db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'external_waits_v55%'").all(),
		).toEqual([]);
		// A second run is a no-op.
		await v55?.apply();
		expect(waits()).toEqual(rows);
		expect(ownDdl()).toEqual(ddl);
		// The deleted id is not handed out again.
		expect(open({ ref: "100" })).toBeGreaterThan(Math.max(...rows.map((r) => Number(r.id))) + 1);
	});

	it("a new kind, outcome or held reason needs no migration; an empty one is still refused", () => {
		const id = open({ kind: "continuation", ref: "7" });
		db.prepare(
			"UPDATE external_waits SET outcome = 'partial', held_reason = 'agent-daily-cap' WHERE id = ?",
		).run(id);
		expect(() => open({ kind: "" })).toThrow(/CHECK/);
		expect(() =>
			db.prepare("UPDATE external_waits SET state = 'whatever' WHERE id = ?").run(id),
		).toThrow(/CHECK/);
		db.prepare("DELETE FROM external_waits WHERE id = ?").run(id);
	});

	it("each of the nine triggers of other tables still writes it (a real write each)", () => {
		// tasks: done cancels its open waits.
		const tk = task("T");
		const w1 = open({ task: tk });
		db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(tk);
		expect(stateOf(w1)).toEqual({ state: "cancelled", reason: "task-done" });
		// agent_works: closing cancels its waits.
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'wk', ?, 'p', 'work/wk', 20000, 'active', 'owner')",
		).run(O, dev);
		const w2 = open({ context: "wk" });
		db.prepare("UPDATE agent_works SET state = 'closed' WHERE id = 'wk'").run();
		expect(stateOf(w2)).toEqual({ state: "cancelled", reason: "work-closed" });
		// projects: a new deploy source cancels the open deploy waits, a new repo every open one.
		const w3 = open({ kind: "deploy", ref: "c".repeat(40) });
		db.prepare("UPDATE projects SET deploy_source = NULL WHERE project_id = 'p'").run();
		expect(stateOf(w3)).toEqual({ state: "cancelled", reason: "deploy-source-changed" });
		const w4 = open({});
		db.prepare("UPDATE projects SET repo = 'o/otro' WHERE project_id = 'p'").run();
		expect(stateOf(w4)).toEqual({ state: "cancelled", reason: "repo-changed" });
		// tasks: the last open dep closed, or removed, writes a met task-deps wait.
		const blocked = task("Bloqueada");
		const d1 = task("Dep 1", null, "qa");
		const d2 = task("Dep 2", null, "qa");
		const link = db.prepare(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'dep', ?, 'owner')",
		);
		link.run(O, blocked, String(d1));
		db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(d1);
		const deps = () =>
			db
				.prepare(
					"SELECT outcome_sha FROM external_waits WHERE kind = 'task-deps' AND ref = ? ORDER BY id",
				)
				.all(String(blocked));
		expect(deps()).toEqual([{ outcome_sha: String(d1) }]);
		link.run(O, blocked, String(d2));
		db.prepare("DELETE FROM task_links WHERE task_id = ? AND ref = ?").run(blocked, String(d2));
		expect(deps()).toEqual([{ outcome_sha: String(d1) }, { outcome_sha: String(d2) }]);
		// acp_agents: moving to another project, or being deleted, cancels its open waits.
		const w5 = open({ agentId: qa, agent: "qa" });
		db.prepare("UPDATE acp_agents SET project_id = 'p2' WHERE agent_id = ?").run(qa);
		expect(stateOf(w5)).toEqual({ state: "cancelled", reason: "agent-left-project" });
		const w6 = open({ agentId: qa, agent: "qa", project: "p2" });
		db.prepare("DELETE FROM acp_agents WHERE agent_id = ?").run(qa);
		expect(stateOf(w6)).toEqual({ state: "cancelled", reason: "agent-deleted" });
		// projects: archiving cancels its open waits.
		const w7 = open({});
		db.prepare(
			"UPDATE projects SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE project_id = 'p'",
		).run();
		expect(stateOf(w7)).toEqual({ state: "cancelled", reason: "project-archived" });
	});

	it("every kind, outcome and held reason the table holds is in the lists the code keeps", async () => {
		const { STORED_WAIT_KINDS, WAIT_OUTCOMES, HELD_REASONS } = await import("./externalWaits.js");
		const distinct = (col: string) =>
			(
				db
					.prepare(`SELECT DISTINCT ${col} AS v FROM external_waits WHERE ${col} IS NOT NULL`)
					.all() as Array<{
					v: string;
				}>
			).map((r) => r.v);
		expect(STORED_WAIT_KINDS).toEqual(expect.arrayContaining(distinct("kind")));
		expect(WAIT_OUTCOMES).toEqual(expect.arrayContaining(distinct("outcome")));
		expect(HELD_REASONS).toEqual(expect.arrayContaining(distinct("held_reason")));
	});
});
