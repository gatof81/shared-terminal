/**
 * acp/continuation.sqlite.test.ts — 6B's protections and reading (#520, spec v2
 * §1.1, §1.2, §1.6) on the real database module and router: «actionable for
 * @x» and why not, `readyTasks` on /agents, `st task next`'s route, the
 * continuity mode of a project (only the person changes it; the effective one
 * is the lowest of it, automation and the stop), `scope-approved` on a story,
 * and the reads by index. Nothing here delivers (that is #521).
 */

import { mkdtempSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";

vi.mock("../auth.js", async (orig) => {
	const real = (await orig()) as Record<string, unknown>;
	return {
		...real,
		requireAuth: (
			req: { headers: Record<string, string | undefined>; userId?: string },
			res: { status: (n: number) => { json: (b: unknown) => void } },
			next: () => void,
		) => {
			const u = req.headers["x-test-user"];
			if (!u) return void res.status(401).json({ error: "unauthenticated" });
			req.userId = u;
			next();
		},
	};
});

/** Every statement, while set (the plans). */
let captured: Array<{ sql: string; params: unknown[] }> | null = null;
vi.mock("../db.js", async (orig) => {
	const real = (await orig()) as typeof import("../db.js");
	return {
		...real,
		dbQuery: (sql: string, params: unknown[] = []) => {
			captured?.push({ sql, params });
			return real.dbQuery(sql, params as never);
		},
	};
});

const OWNER = "u-owner";
const PID = "p-c";
const SID = "c0c0c0c0-0000-4000-8000-000000000001";
const SID2 = "c0c0c0c0-0000-4000-8000-000000000002";
let testDb: TestDb;
let db: DatabaseSyncT;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
const tokens: Record<string, string> = {};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	// This file's own claim pause (#513), never another run's /tmp.
	vi.stubEnv(
		"ST_CLAIM_PAUSE_FILE",
		path.join(mkdtempSync(path.join(tmpdir(), "cont-pause-")), "pause.json"),
	);
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Cont', 'c-cont', 'h')",
	).run(PID, OWNER);
	for (const sid of [SID, SID2])
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'a', ?, 'running')",
		).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	const dev = await acp.create(SID, OWNER, "dev", { projectId: PID });
	await acp.create(SID2, OWNER, "qa", { projectId: PID });
	tokens.dev = acp.tokenFor(dev.agent_id, "c:");
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never))));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

beforeEach(() => {
	for (const t of [
		"task_events",
		"task_links",
		"external_waits",
		"agent_questions",
		"agent_messages",
	])
		db.exec(`DELETE FROM ${t}`);
	db.exec("DELETE FROM tasks");
	db.exec("DELETE FROM automation_stop");
	db.prepare(
		"UPDATE projects SET automation = 'off', continuation = 'off' WHERE project_id = ?",
	).run(PID);
});

async function call(who: string, method: string, path: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (tokens[who]) headers.authorization = `Bearer ${tokens[who]}`;
	else headers["x-test-user"] = who;
	const res = await fetch(base + path, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}

function task(
	title: string,
	o: {
		parent?: number;
		type?: string;
		assignee?: string | null;
		status?: string;
		priority?: string;
		createdBy?: string;
	} = {},
): number {
	return (
		db
			.prepare(
				`INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, assignee, status, priority, created_by, updated_by)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
			)
			.get(
				OWNER,
				PID,
				o.parent ?? null,
				o.type ?? "task",
				title,
				o.assignee === undefined ? "dev" : o.assignee,
				o.status ?? "todo",
				o.priority ?? "normal",
				o.createdBy ?? "owner",
				o.createdBy ?? "owner",
			) as { id: number }
	).id;
}
const approve = (id: number) =>
	db
		.prepare(
			"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data) VALUES (?, ?, 'owner', 'scope-approved', '{}')",
		)
		.run(OWNER, id);
const message = (to: string, state: string, taskId: number | null, extra = "") =>
	Number(
		db
			.prepare(
				`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, task_id${extra ? ", reviewed_at" : ""})
				 VALUES (?, 'owner', ?, 'request', 'x', ?, ?, ?${extra ? ", NULL" : ""}) RETURNING id`,
			)
			.get(OWNER, to, state, PID, taskId).id,
	);
const rule = async (ids: number[]) => {
	const { actionability } = await import("./continuation.js");
	return actionability(OWNER, ids, acp.config);
};
const reasonOf = async (id: number) => (await rule([id])).get(id)?.reason;

describe("«actionable for @x» (#520, spec v2 §1.2)", () => {
	// Fila 22.02 ★: nothing outside an approved scope is ever actionable.
	it("22.02 ★: no scope approved on the root nor on a story above it ⇒ never actionable", async () => {
		const root = task("Objetivo", { type: "epic", assignee: null });
		const t = task("T", { parent: root });
		expect(await reasonOf(t)).toBe("no-scope");
		expect((await rule([t])).get(t)?.detail).toBe(root);
		// A root itself never is (nothing above it approved it), approved or not.
		approve(root);
		expect(await reasonOf(root)).toBe("container");
		const lone = task("Raíz suelta de un agente", { createdBy: "dev" });
		approve(lone);
		expect(await reasonOf(lone)).toBe("no-scope");
		expect(await reasonOf(t)).toBeNull();
	});

	it("a story's approval authorises its subtree only", async () => {
		const root = task("Épica", { type: "epic", assignee: null });
		const s1 = task("Historia 1", { parent: root, type: "story", assignee: "qa" });
		const s2 = task("Historia 2", { parent: root, type: "story", assignee: "qa" });
		const a = task("A", { parent: s1 });
		const bug = task("Bug de A", { parent: a, type: "bug" });
		const b = task("B", { parent: s2 });
		approve(s1);
		expect(await reasonOf(a)).toBeNull();
		expect(await reasonOf(bug)).toBeNull();
		expect(await reasonOf(b)).toBe("no-scope");
		expect(await reasonOf(s1)).toBe("container");
	});

	it("each reason, in the order of §1.2 (the first that applies)", async () => {
		const root = task("Raíz", { type: "epic", assignee: null });
		approve(root);
		const t = task("T", { parent: root });
		expect(await reasonOf(t)).toBeNull();
		const set = (sql: string, ...p: unknown[]) => db.prepare(sql).run(...(p as never[]));
		set("UPDATE tasks SET status = 'review' WHERE id = ?", t);
		expect(await reasonOf(t)).toBe("not-open");
		set("UPDATE tasks SET status = 'doing', assignee = NULL WHERE id = ?", t);
		expect(await reasonOf(t)).toBe("no-assignee");
		set("UPDATE tasks SET assignee = 'nadie' WHERE id = ?", t);
		expect(await reasonOf(t)).toBe("no-assignee");
		set("UPDATE tasks SET assignee = 'dev', blocked_reason = 'espera' WHERE id = ?", t);
		expect(await reasonOf(t)).toBe("blocked");
		set("UPDATE tasks SET blocked_reason = NULL WHERE id = ?", t);
		const dep = task("Dep", { parent: root, assignee: "qa" });
		set(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'dep', ?, 'owner')",
			OWNER,
			t,
			String(dep),
		);
		expect(await rule([t])).toMatchObject(new Map([[t, { reason: "dependency", detail: dep }]]));
		set("UPDATE tasks SET status = 'done' WHERE id = ?", dep);
		set("UPDATE tasks SET requests_used = 40 WHERE id = ?", t);
		expect(await reasonOf(t)).toBe("budget");
		set("UPDATE tasks SET requests_used = 0 WHERE id = ?", t);
		set("UPDATE tasks SET budget_used = 150 WHERE id = ?", root);
		expect(await reasonOf(t)).toBe("budget");
		set("UPDATE tasks SET budget_used = 0 WHERE id = ?", root);
		const run = message("dev", "running", t);
		set(
			"INSERT INTO agent_questions (owner_user_id, agent, message_id, state, request) VALUES (?, 'dev', ?, 'open', '{}')",
			OWNER,
			run,
		);
		expect(await reasonOf(t)).toBe("question");
		set("DELETE FROM agent_questions");
		set(
			`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, task_id, kind, ref, expires_at)
			 SELECT ?, ?, agent_id, 'dev', ?, 'pr-merged', '9', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day') FROM acp_agents WHERE name = 'dev'`,
			OWNER,
			PID,
			t,
		);
		expect(await reasonOf(t)).toBe("external-wait");
		set("UPDATE external_waits SET state = 'cancelled'");
		set("UPDATE agent_messages SET state = 'uncertain' WHERE id = ?", run);
		expect(await reasonOf(t)).toBe("interrupted");
		set(
			"UPDATE agent_messages SET reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
			run,
		);
		message("dev", "pending", t);
		expect(await reasonOf(t)).toBe("in-progress");
		set("UPDATE agent_messages SET state = 'done' WHERE state = 'pending'");
		expect(await reasonOf(t)).toBeNull();
	});
});

describe("reading it (#520): /agents, st task next, the task's reason, the mode", () => {
	it("claimPause on /agents: only `until` while a deploy's pause holds, null otherwise (#526 §6.1)", async () => {
		const { pauseClaims, resumeClaims } = await import("./claimPause.js");
		const pauses = async () =>
			((await call(OWNER, "GET", "/agents")).body as Array<{ claimPause: unknown }>).map(
				(a) => a.claimPause,
			);
		expect(new Set(await pauses())).toEqual(new Set([null]));
		const p = pauseClaims("u-admin");
		try {
			for (const got of await pauses()) expect(got).toEqual({ until: p.until });
			// The agent's own view says it too (its project's agents, whole).
			const mine = (await call("dev", "GET", "/agents")).body as Array<Record<string, unknown>>;
			expect(mine.find((a) => a.name === "dev")?.claimPause).toEqual({ until: p.until });
		} finally {
			resumeClaims();
		}
		expect(new Set(await pauses())).toEqual(new Set([null]));
	});

	it("readyTasks counts WITHOUT the mode; next is by priority, then age; «Ahora»'s reason adds busy and the mode", async () => {
		const root = task("Raíz", { type: "epic", assignee: null });
		approve(root);
		const old = task("Vieja", { parent: root });
		const urgent = task("Urgente", { parent: root, priority: "high" });
		task("Sin alcance", {});
		const ready = async () =>
			Object.fromEntries(
				(
					(await call(OWNER, "GET", "/agents")).body as Array<{ name: string; readyTasks: number }>
				).map((a) => [a.name, a.readyTasks]),
			);
		// Continuity off (the default): the count still says 2.
		expect(await ready()).toEqual({ dev: 2, qa: 0 });
		const next = await call("dev", "GET", "/tasks/next");
		expect(next.body).toMatchObject({
			agent: "dev",
			ready: 2,
			next: { id: urgent, title: "Urgente", priority: "high" },
			continuation: { mode: "off", effective: "off", limitedBy: null },
		});
		// The person names the agent.
		expect((await call(OWNER, "GET", "/tasks/next?agent=@dev")).body.next.id).toBe(urgent);
		expect((await call(OWNER, "GET", "/tasks/next")).body.error).toBe("agent-required");
		const reason = async (id: number) =>
			(await call(OWNER, "GET", `/tasks/${id}`)).body.task?.continuation ??
			(await call(OWNER, "GET", `/tasks/${id}`)).body.continuation;
		expect(await reason(old)).toEqual({ reason: "off", detail: null });
		db.prepare(
			"UPDATE projects SET automation = 'active', continuation = 'observe' WHERE project_id = ?",
		).run(PID);
		expect(await reason(old)).toEqual({ reason: "observe", detail: null });
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		expect(await reason(old)).toEqual({ reason: "ready", detail: null });
		const other = message("dev", "running", null);
		expect(await reason(old)).toEqual({ reason: "assignee-busy", detail: null });
		// Busy is not part of «actionable»: the count and `next` do not change.
		expect(await ready()).toEqual({ dev: 2, qa: 0 });
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(other);
		expect(await reason(root)).toBeUndefined();
	});

	it("the project's mode: off by default, only the person changes it; effective = the lowest with automation and the stop", async () => {
		const auto = async () => (await call(OWNER, "GET", `/projects/${PID}/automation`)).body;
		expect((await auto()).continuation).toMatchObject({
			mode: "off",
			effective: "off",
			limitedBy: null,
			dailyCap: 20,
			today: [],
		});
		// An agent never changes it (refused before or by the owner-only check).
		const byAgent = await call("dev", "PATCH", `/projects/${PID}/automation`, {
			continuation: "active",
		});
		expect([403, 409]).toContain(byAgent.status);
		expect((await auto()).continuation.mode).toBe("off");
		expect(
			(await call(OWNER, "PATCH", `/projects/${PID}/automation`, { continuation: "siempre" })).body
				.error,
		).toBe("bad-continuation");
		const set = await call(OWNER, "PATCH", `/projects/${PID}/automation`, {
			continuation: "active",
		});
		expect(set.body.continuation).toMatchObject({
			mode: "active",
			effective: "off",
			limitedBy: "automation-off",
		});
		await call(OWNER, "PATCH", `/projects/${PID}/automation`, { automation: "observe" });
		expect((await auto()).continuation).toMatchObject({
			effective: "observe",
			limitedBy: "automation-observe",
		});
		await call(OWNER, "PATCH", `/projects/${PID}/automation`, { automation: "active" });
		expect((await auto()).continuation).toMatchObject({ effective: "active", limitedBy: null });
		db.prepare("INSERT INTO automation_stop (id, stopped_by) VALUES (1, 'owner')").run();
		expect((await auto()).continuation).toMatchObject({ effective: "off", limitedBy: "stopped" });
	});

	it("scope-approved on a story: by the person, or by the story's assignee; never on a task", async () => {
		const root = task("Raíz", { type: "epic", assignee: null });
		const story = task("Historia", { parent: root, type: "story", assignee: "qa" });
		const t = task("T", { parent: story });
		const v = (id: number) =>
			(db.prepare("SELECT version FROM tasks WHERE id = ?").get(id) as { version: number }).version;
		const bad = await call(OWNER, "POST", `/tasks/${t}/scope-approved`, { version: v(t) });
		expect(bad.body).toMatchObject({ error: "not-approvable", type: "task" });
		// An agent that neither is its assignee nor controls it is refused.
		const run = message("dev", "running", null);
		db.prepare(
			"UPDATE agent_messages SET slot = 1, started_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(run);
		expect(
			(await call("dev", "POST", `/tasks/${story}/scope-approved`, { version: v(story) })).body
				.error,
		).toBe("not-coordinator");
		const ok = await call(OWNER, "POST", `/tasks/${story}/scope-approved`, { version: v(story) });
		expect(ok.body.recorded).toBe(true);
		expect(await reasonOf(t)).toBeNull();
	});

	// Every read of the rule goes by an index of the task or of the agent, never the whole board or history.
	it("the reads of /agents and st task next are bounded (EXPLAIN)", async () => {
		const root = task("Raíz", { type: "epic", assignee: null });
		approve(root);
		for (let i = 0; i < 5; i++) task(`T${i}`, { parent: root });
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			await call(OWNER, "GET", "/agents");
			await call("dev", "GET", "/tasks/next");
		} finally {
			captured = null;
		}
		const rules = got.filter((s) => /idx_tasks_assignee_open/.test(s.sql));
		expect(rules.length).toBeGreaterThanOrEqual(2);
		const SCAN =
			/^SCAN (?!json_each\b|\(subquery-|cand\b|CONSTANT ROW$)|USING (?:COVERING )?INDEX \w+ \(owner_user_id=\?\)$/;
		if (process.env.PLAN_DUMP)
			for (const s of rules)
				console.log(
					(
						db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...(s.params as never[])) as Array<{
							detail: string;
						}>
					)
						.map((r) => r.detail)
						.join("\n"),
				);
		const bad = rules.flatMap((s) =>
			(
				db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...(s.params as never[])) as Array<{
					detail: string;
				}>
			)
				.map((r) => r.detail)
				.filter((l) => SCAN.test(l))
				.map((l) => `${l}  ←  ${s.sql.replace(/\s+/g, " ").slice(0, 120)}`),
		);
		expect(bad).toEqual([]);
	});
});
