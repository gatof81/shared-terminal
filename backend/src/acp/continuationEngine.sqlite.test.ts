/**
 * acp/continuationEngine.sqlite.test.ts — continuity's deliveries (6B, #521) on
 * the real database module, router, delivery pass and events: E1–E4, the
 * mode, the guards (§1.2), the destination (adenda 2), the holds (loop, daily
 * cap, budget), task-deps under the same rule, and an agent dispatching itself
 * into its own work (23.05).
 */

import type http from "node:http";
import type { AddressInfo } from "node:net";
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

const OWNER = "u-owner";
const PID = "p-e";
const SIDS = {
	dev: "e1e1e1e1-0000-4000-8000-000000000001",
	qa: "e1e1e1e1-0000-4000-8000-000000000002",
};
let testDb: TestDb;
let db: DatabaseSyncT;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let engine: import("./continuationEngine.js").ContinuationEngine;
let reader: import("./externalWaits.js").WaitReader;
let delivering = true;
const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, repo) VALUES (?, ?, 'E', 'c-e', 'h', 'o/r')",
	).run(PID, OWNER);
	for (const sid of Object.values(SIDS))
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'a', ?, 'running')",
		).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	const { WaitReader } = await import("./externalWaits.js");
	const { ContinuationEngine } = await import("./continuationEngine.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	for (const [name, sid] of Object.entries(SIDS)) {
		ids[name] = (await acp.create(sid, OWNER, name, { projectId: PID })).agent_id;
		tokens[`${name}:runner`] = acp.tokenFor(ids[name]);
		tokens[name] = acp.tokenFor(ids[name], "c:");
	}
	reader = new WaitReader(acp, (() => Promise.reject(new Error("no network"))) as never);
	engine = new ContinuationEngine(acp, () =>
		delivering ? reader.deliverPending() : Promise.resolve(),
	);
	engine.start();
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

beforeEach(async () => {
	await engine.settled();
	delivering = true;
	acp.config.maxContinuations = 20;
	for (const t of [
		"task_events",
		"task_links",
		"external_waits",
		"agent_questions",
		"agent_messages",
	])
		db.exec(`DELETE FROM ${t}`);
	db.exec("DELETE FROM tasks");
	db.exec("DELETE FROM agent_works");
	db.exec("DELETE FROM automation_stop");
	db.prepare(
		"UPDATE projects SET automation = 'active', continuation = 'active' WHERE project_id = ?",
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
const settled = () => engine.settled();
const version = (id: number) =>
	(db.prepare("SELECT version FROM tasks WHERE id = ?").get(id) as { version: number }).version;
const patch = async (id: number, body: object) => {
	const r = await call(OWNER, "PATCH", `/tasks/${id}`, { version: version(id), ...body });
	expect(r.status, JSON.stringify(r.body)).toBe(200);
	await settled();
};
const newTask = async (
	title: string,
	o: { parent?: number; type?: string; assignee?: string | null } = {},
) => {
	const r = await call(OWNER, "POST", "/tasks", {
		title,
		// A child takes its parent's project (a projectId with a parent is refused).
		...(o.parent ? { parentId: o.parent } : { projectId: PID }),
		...(o.type ? { type: o.type } : {}),
		...(o.assignee === undefined
			? { assignee: "dev" }
			: o.assignee
				? { assignee: o.assignee }
				: {}),
	});
	expect(r.status, JSON.stringify(r.body)).toBe(201);
	await settled();
	return r.body.id as number;
};
const approve = async (id: number) => {
	const r = await call(OWNER, "POST", `/tasks/${id}/scope-approved`, { version: version(id) });
	expect(r.body.recorded).toBe(true);
	await settled();
};
const conts = () =>
	db
		.prepare(
			"SELECT id, agent, task_id, context, delivery, held_reason, delivery_note, outcome_sha, outcome_json, delivered_message_id FROM external_waits WHERE kind = 'continuation' ORDER BY id",
		)
		.all() as Array<{
		id: number;
		agent: string;
		task_id: number;
		context: string | null;
		delivery: string | null;
		held_reason: string | null;
		delivery_note: string | null;
		outcome_sha: string;
		outcome_json: string;
		delivered_message_id: number | null;
	}>;
const msgOf = (id: number | null) =>
	db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as
		| Record<string, unknown>
		| undefined;
/** Runs the agent's next message to the end (the runner's claim and result). */
const runNext = async (agent: string, state = "done") => {
	const m = (await call(`${agent}:runner`, "POST", "/runner/claim", { contract: 4 })).body;
	expect(m?.id).toBeTruthy();
	await call(`${agent}:runner`, "POST", `/runner/messages/${m.id}/result`, {
		state,
		text: ".",
		attempt: m.attempts,
	});
	await settled();
	return m.id as number;
};
/** An epic with an approved scope and one task for dev under it. */
const approvedTask = async (title = "T") => {
	const root = await newTask("Raíz", { type: "epic", assignee: null });
	await approve(root);
	const t = await newTask(title, { parent: root });
	return { root, t };
};

describe("continuity's deliveries (#521)", () => {
	it("§3.1 / 22.02 ★: no scope approved ⇒ no continuation, in any mode", async () => {
		const root = await newTask("Sin aprobar", { type: "epic", assignee: null });
		await newTask("T", { parent: root });
		for (const mode of ["active", "observe"]) {
			db.prepare("UPDATE projects SET continuation = ? WHERE project_id = ?").run(mode, PID);
			await patch(root, { priority: "high" });
		}
		expect(conts()).toEqual([]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get()).toEqual({ n: 0 });
	});

	it("22.01 E1: approving the scope wakes the assignee once; delivered to the task's topic with the text to make a work", async () => {
		const { root, t } = await approvedTask();
		const [c] = conts();
		expect(c).toMatchObject({ agent: "dev", task_id: t, context: null, delivery: "delivered" });
		const json = JSON.parse(c?.outcome_json as string);
		expect(json).toMatchObject({
			kind: "continuation",
			event: "E1",
			reasonCode: "created",
			taskId: t,
			destination: "task-topic",
		});
		const m = msgOf(c?.delivered_message_id ?? null);
		expect(m).toMatchObject({ from_id: "system", to_id: "dev", task_id: t, state: "pending" });
		expect(String(m?.body)).toContain(`Seguí con la tarea #${t}`);
		expect(String(m?.body)).toContain("no una orden nueva de la persona");
		expect(String(m?.body)).toContain("st work new @vos");
		expect(JSON.parse(String(m?.wait_json))).toMatchObject({
			kind: "continuation",
			event: "E1",
			taskId: t,
		});
		// «Ahora» (#526): the queued run says it was a continuation, by its codes.
		const show = (await call(OWNER, "GET", `/tasks/${t}`)).body;
		const run = (show.task ?? show).activity.find((x: { kind: string }) => x.kind === "queued");
		expect(run?.startedBy).toEqual({
			kind: "continuation",
			event: "E1",
			reasonCode: "created",
			ref: null,
		});
		// The task's history says so (v56), and it is no progress event.
		expect(
			db
				.prepare("SELECT actor, kind FROM task_events WHERE task_id = ? AND kind = 'continuation'")
				.all(t),
		).toEqual([{ actor: "system", kind: "continuation" }]);
		// In Automatización's record even delivered (#526: «entregada»), with its structured fields.
		const log = (await call(OWNER, "GET", `/projects/${PID}/automation`)).body.log as Array<{
			kind: string;
			delivery: string;
			result: { event: string; taskId: number };
		}>;
		expect(log.find((w) => w.kind === "continuation")).toMatchObject({
			delivery: "delivered",
			result: { event: "E1", taskId: t },
		});
		// Busy with it: another change of the same kind writes nothing (its E2 will find the rest).
		await newTask("Otra", { parent: root });
		expect(conts()).toHaveLength(1);
	});

	// ux-detalle §4.1: an agent going on by itself is no news — the topic is not left unread.
	it("a continuation delivered into the task's topic does not make it unread", async () => {
		const conv = "c1c1c1c1-0000-4000-8000-000000000001";
		db.prepare(
			"INSERT OR IGNORE INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, ?, 'Tema', 'c-tema', 'h')",
		).run(conv, OWNER, PID);
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		const { t } = await approvedTask();
		db.prepare("UPDATE tasks SET conversation_id = ? WHERE id = ?").run(conv, t);
		db.prepare(
			"UPDATE conversations SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(conv);
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		await patch(t, { blockedReason: "x" });
		await patch(t, { blockedReason: null });
		const c = conts().at(-1);
		expect(msgOf(c?.delivered_message_id ?? null)).toMatchObject({ conversation_id: conv });
		const list = (await call(OWNER, "GET", `/projects/${PID}/conversations`)).body as
			| Array<{ id: string; unread: number }>
			| { conversations: Array<{ id: string; unread: number }> };
		const rows = Array.isArray(list) ? list : list.conversations;
		expect(rows.find((x) => x.id === conv)?.unread).toBe(0);
	});

	// #564: a root made from the Board has no topic, nor its children; the
	// continuation goes to the topic of the person's message that approved it.
	it("a task with no topic: the continuation goes to the topic of the scope approval; archived ⇒ none", async () => {
		const conv = "c1c1c1c1-0000-4000-8000-000000000564";
		db.prepare(
			"INSERT OR IGNORE INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, ?, 'Alcance', 'c-564', 'h')",
		).run(conv, OWNER, PID);
		db.prepare("UPDATE conversations SET archived_at = NULL WHERE id = ?").run(conv);
		const ok = db
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, body, project_id, conversation_id, kind, state) VALUES (?, 'owner', 'dev', 'dale', ?, ?, 'request', 'done') RETURNING id",
			)
			.get(OWNER, PID, conv) as { id: number };
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		const root = await newTask("Raíz", { type: "epic", assignee: null });
		const t = await newTask("T", { parent: root });
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		const r = await call(OWNER, "POST", `/tasks/${root}/scope-approved`, {
			version: version(root),
			messageId: ok.id,
		});
		expect(r.body.recorded, JSON.stringify(r.body)).toBe(true);
		await settled();
		const [c] = conts();
		expect(c).toMatchObject({ task_id: t, context: null, delivery: "delivered" });
		expect(msgOf(c?.delivered_message_id ?? null)).toMatchObject({
			conversation_id: conv,
			task_id: t,
		});
		// The topic archived: back to no topic (a send into it would be refused).
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE to_id = 'dev'").run();
		db.prepare(
			"UPDATE conversations SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
		).run(conv);
		await patch(t, { blockedReason: "x" });
		await patch(t, { blockedReason: null });
		const last = conts().at(-1);
		expect(last).toMatchObject({ task_id: t, delivery: "delivered" });
		expect(msgOf(last?.delivered_message_id ?? null)).toMatchObject({ conversation_id: null });
	});

	it("22.04 E2: the last message ends with nothing queued ⇒ its next task (priority, then age); a repeated settle sends nothing more", async () => {
		const { root } = await approvedTask("Primera");
		const urgent = await newTask("Urgente", { parent: root });
		await patch(urgent, { priority: "high" });
		const first = await runNext("dev");
		const all = conts();
		expect(all).toHaveLength(2);
		expect(all[1]).toMatchObject({
			task_id: urgent,
			outcome_sha: `E2:m${first}`,
			delivery: "delivered",
		});
		// The runner posts the same result again (#344): no second continuation.
		await call("dev:runner", "POST", `/runner/messages/${first}/result`, {
			state: "done",
			text: ".",
		});
		await settled();
		expect(conts()).toHaveLength(2);
	});

	it("§3.3: observe records «se habría entregado a @x» and delivers nothing; the stop, stopped; off, nothing", async () => {
		db.prepare("UPDATE projects SET continuation = 'observe' WHERE project_id = ?").run(PID);
		await approvedTask();
		expect(conts()).toEqual([
			expect.objectContaining({
				delivery: "suppressed",
				delivery_note: "continuidad observando: se habría entregado a @dev",
			}),
		]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get()).toEqual({ n: 0 });
		db.exec("DELETE FROM external_waits");
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		db.prepare("INSERT INTO automation_stop (id, stopped_by) VALUES (1, 'admin')").run();
		await approvedTask("Detenida");
		expect(conts().map((c) => c.delivery)).toEqual(["stopped"]);
		db.exec("DELETE FROM automation_stop");
		db.exec("DELETE FROM external_waits");
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		await approvedTask("Apagada");
		expect(conts()).toEqual([]);
	});

	it("§3.4: budget spent between the write and the delivery ⇒ held, in Pendientes", async () => {
		delivering = false;
		const { t } = await approvedTask();
		db.prepare("UPDATE tasks SET requests_used = 40 WHERE id = ?").run(t);
		await reader.deliverPending();
		expect(conts()[0]).toMatchObject({ delivery: "held", held_reason: "task-budget" });
		const inbox = (await call(OWNER, "GET", "/inbox")).body;
		expect(JSON.stringify(inbox)).toContain("continuation");
	});

	it("22.01 / #538: the goal's budget raised on the root wakes the idle assignee below, once per raise", async () => {
		const { root, t } = await approvedTask();
		await runNext("dev"); // its E1 delivered and run: the task's version is unchanged
		// The goal's budget spent: the message that ends writes no E2.
		db.prepare("UPDATE tasks SET budget_used = ? WHERE id = ?").run(acp.config.goalBudget, root);
		await runNext("dev");
		const before = conts().length;
		const raise = await call(OWNER, "POST", `/tasks/${root}/budget`, { add: 5 });
		expect(raise.status, JSON.stringify(raise.body)).toBe(200);
		await settled();
		const after = conts().slice(before);
		expect(after).toHaveLength(1);
		expect(after[0]).toMatchObject({ task_id: t, agent: "dev", delivery: "delivered" });
		expect(JSON.parse(after[0].outcome_json)).toMatchObject({
			event: "E1",
			reasonCode: "budget",
			ref: String(root),
		});
		// The same event evaluated again writes nothing.
		db.exec("UPDATE agent_messages SET state = 'done'");
		acp.emit(OWNER, { type: "task", task: { id: root } } as never);
		await settled();
		expect(conts().slice(before)).toHaveLength(1);
	});

	it("§3.5 / 22.03: three continuations of a task with no progress ⇒ the fourth held (loop); the daily cap ⇒ held", async () => {
		const { t } = await approvedTask();
		for (let i = 0; i < 3; i++) await runNext("dev");
		const all = conts();
		expect(all.slice(0, 3).map((c) => c.delivery)).toEqual(["delivered", "delivered", "delivered"]);
		expect(all[3]).toMatchObject({ task_id: t, delivery: "held", held_reason: "loop" });
		// Held and not seen: the task is no longer «actionable» — nothing more is written for it.
		const { actionability } = await import("./continuation.js");
		expect((await actionability(OWNER, [t], acp.config)).get(t)?.reason).toBe("held");
		// Something else ends for dev (its E2): nothing is written for the held task.
		await call(OWNER, "POST", "/messages", { to: "dev", body: "otra cosa", projectId: PID });
		await runNext("dev");
		expect(conts()).toHaveLength(4);
		// «Ahora» (#526) says why it was held, and which wait (for Pendientes).
		const shown = (await call(OWNER, "GET", `/tasks/${t}`)).body;
		expect((shown.task ?? shown).continuation).toEqual({
			reason: "held",
			detail: null,
			heldReason: "loop",
			waitId: all[3]?.id,
		});
		const plan = (
			db
				.prepare(
					`EXPLAIN QUERY PLAN SELECT id, task_id, held_reason FROM external_waits INDEXED BY idx_external_waits_held
					 WHERE owner_user_id = ? AND delivery = 'held' AND reviewed_at IS NULL AND kind = 'continuation'
						AND task_id IN (SELECT value FROM json_each(?)) ORDER BY id DESC`,
				)
				.all(OWNER, JSON.stringify([t])) as Array<{ detail: string }>
		).map((r) => r.detail);
		expect(plan.join(" | ")).toContain("USING INDEX idx_external_waits_held");
		// Seen («Dar por vista»): actionable again.
		db.prepare(
			"UPDATE external_waits SET reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(all[3]?.id);
		expect((await actionability(OWNER, [t], acp.config)).get(t)?.reason).toBeNull();
		// The cap: with 1 a day, the next one of another task is held.
		db.exec("DELETE FROM external_waits");
		db.exec("DELETE FROM agent_messages");
		acp.config.maxContinuations = 1;
		await approvedTask("Otra");
		await runNext("dev");
		expect(conts().map((c) => [c.delivery, c.held_reason])).toEqual([
			["delivered", null],
			["held", "agent-daily-cap"],
		]);
		// Past the cap ONE held says so: another ready task writes nothing more while it is unseen.
		const root2 = await newTask("Raíz 2", { type: "epic", assignee: null });
		await approve(root2);
		await newTask("Tercera", { parent: root2 });
		expect(conts()).toHaveLength(2);
	});

	it("§3.6: an unreviewed interrupted run, an open question or an open wait ⇒ no continuation", async () => {
		const { root, t } = await approvedTask();
		const first = conts()[0]?.delivered_message_id as number;
		// Interrupted, not reviewed: nothing more for the agent.
		const m = (await call("dev:runner", "POST", "/runner/claim", { contract: 4 })).body;
		expect(m.id).toBe(first);
		await call("dev:runner", "POST", `/runner/messages/${m.id}/result`, {
			state: "uncertain",
			text: "?",
		});
		await settled();
		await newTask("Después", { parent: root });
		expect(conts()).toHaveLength(1);
		// An open external wait on the task: not actionable.
		db.prepare(
			"UPDATE agent_messages SET reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
		).run();
		db.prepare(
			`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, task_id, kind, ref, expires_at)
			 VALUES (?, ?, ?, 'dev', ?, 'pr-merged', '5', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day'))`,
		).run(OWNER, PID, ids.dev, t);
		db.prepare("DELETE FROM tasks WHERE title = 'Después'").run();
		await patch(t, { priority: "high" });
		expect(conts()).toHaveLength(1);
	});

	// #1515: the board's «assignee-busy», the engine and the delivery gate are one
	// predicate (agentBusySql). For each state of a run of the agent outside the task,
	// a new task is «ready» on the board exactly when the engine writes its
	// continuation, and the gate then delivers it. The board is read before that
	// delivery: afterwards the delivered continuation makes the task `in-progress`.
	it("the board's «ready», the engine and the delivery agree on a busy agent, whatever its other run's state", async () => {
		const cases: Array<[string, boolean, boolean]> = [
			// [state, reviewed, busy]
			["pending", false, true],
			["running", false, true],
			["uncertain", false, true],
			["uncertain", true, false],
			["done", false, false],
			["failed", false, false],
		];
		for (const [state, reviewed, busy] of cases) {
			const { root } = await approvedTask(`Primera ${state}`);
			// The first task's continuation becomes the agent's run on no task, in this state.
			db.prepare(
				`UPDATE agent_messages SET task_id = NULL, state = ?, reviewed_at = ${
					reviewed ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" : "NULL"
				} WHERE to_id = 'dev'`,
			).run(state);
			db.exec("DELETE FROM tasks WHERE type = 'task'");
			db.exec("DELETE FROM external_waits");
			delivering = false;
			const x = await newTask(`Otra ${state}`, { parent: root });
			const shown = (await call(OWNER, "GET", `/tasks/${x}`)).body;
			const label = `${state}${reviewed ? " (revisada)" : ""}`;
			expect((shown.task ?? shown).continuation?.reason, label).toBe(
				busy ? "assignee-busy" : "ready",
			);
			await reader.deliverPending();
			expect(
				conts()
					.filter((c) => c.task_id === x)
					.map((c) => c.delivery),
				label,
			).toEqual(busy ? [] : ["delivered"]);
			delivering = true;
			db.exec("DELETE FROM agent_messages");
		}
	});

	it("22.05 E3: to review with an agent reviewer ⇒ «revisá #N», once per version, in the task's topic; the person as reviewer, none", async () => {
		const { t } = await approvedTask();
		await patch(t, { reviewer: "qa" });
		await runNext("dev");
		db.exec("DELETE FROM external_waits WHERE agent = 'dev'");
		await patch(t, { status: "review" });
		const e3 = conts().filter((c) => c.agent === "qa");
		expect(e3).toHaveLength(1);
		expect(e3[0]).toMatchObject({ context: null, delivery: "delivered" });
		expect(String(msgOf(e3[0]?.delivered_message_id ?? null)?.body)).toContain(
			`Revisá la tarea #${t}`,
		);
		// The same version again: nothing more.
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE to_id = 'qa'").run();
		await patch(t, { priority: "low" });
		expect(conts().filter((c) => c.agent === "qa")).toHaveLength(1);
	});

	it("22.06 E4: at a start of the backend, one per agent with something ready and nothing queued; the same start never twice", async () => {
		delivering = false;
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		await approvedTask();
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		expect(conts()).toEqual([]);
		delivering = true;
		await engine.afterStart("2026-12-15T10:00:00.000Z");
		await engine.afterStart("2026-12-15T10:00:00.000Z");
		expect(conts().map((c) => [c.agent, c.outcome_sha, c.delivery])).toEqual([
			["dev", "E4:2026-12-15T10:00:00.000Z", "delivered"],
		]);
	});

	// #1529: index.ts runs it as `void afterStart(…)`; a failure on one agent
	// rejected the whole pass, cut E4 for every agent after it and surfaced
	// as an unlabelled unhandledRejection.
	it("E4: a failure on one agent is logged and the rest still get theirs; afterStart never rejects", async () => {
		delivering = false;
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		const { root } = await approvedTask();
		await newTask("Para qa", { parent: root, assignee: "qa" });
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		expect(conts()).toEqual([]);
		delivering = true;
		const spy = vi
			.spyOn(
				engine as unknown as { nextActionable: () => Promise<number | null> },
				"nextActionable",
			)
			.mockRejectedValueOnce(new Error("database is locked"));
		try {
			await expect(engine.afterStart("2026-12-15T11:00:00.000Z")).resolves.toBeUndefined();
		} finally {
			spy.mockRestore();
		}
		expect(conts().map((c) => [c.agent, c.outcome_sha])).toEqual([
			["qa", "E4:2026-12-15T11:00:00.000Z"],
		]);
	});

	it("the destination: the work linked by hand; else the work of the task's last message; a closed one ⇒ held work-inactive", async () => {
		delivering = false;
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		const { t } = await approvedTask();
		db.prepare("UPDATE projects SET continuation = 'active' WHERE project_id = ?").run(PID);
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'wk-t', ?, ?, 'work/wk-t', 20000, 'active', 'owner')",
		).run(OWNER, ids.dev, PID);
		await call(OWNER, "POST", `/tasks/${t}/links`, {
			version: version(t),
			kind: "work",
			ref: "wk-t",
		});
		await settled();
		// Unblocked: E1.
		await patch(t, { blockedReason: "espera" });
		await patch(t, { blockedReason: null });
		expect(conts().at(-1)).toMatchObject({ context: "wk-t" });
		db.prepare("UPDATE agent_works SET state = 'closed' WHERE id = 'wk-t'").run();
		await reader.deliverPending();
		expect(conts().at(-1)).toMatchObject({ delivery: "held", held_reason: "no-recipient" });
	});

	it("task-deps follows the same rule (B4): not actionable ⇒ not delivered; actionable ⇒ to the assignee's work", async () => {
		const root = await newTask("Sin aprobar", { type: "epic", assignee: null });
		const blocked = await newTask("Bloqueada", { parent: root });
		const dep = await newTask("Dep", { parent: root, assignee: "qa" });
		await call(OWNER, "POST", `/tasks/${blocked}/links`, {
			version: version(blocked),
			kind: "dep",
			ref: String(dep),
		});
		await patch(dep, { status: "done" });
		await reader.deliverPending();
		const deps = db
			.prepare("SELECT delivery, delivery_note FROM external_waits WHERE kind = 'task-deps'")
			.all() as Array<{ delivery: string; delivery_note: string }>;
		// Why, said in the record (Automatización): no approved scope.
		expect(deps).toEqual([
			{
				delivery: "suppressed",
				delivery_note:
					"no se entregó: la tarea no está bajo un alcance aprobado (sin alcance aprobado no se entregan continuaciones ni el aviso de dependencias)",
			},
		]);
	});

	it("23.05: an agent dispatches itself into its own work for its task under an approved scope — a notice, counted; else 400 self", async () => {
		db.prepare("UPDATE projects SET continuation = 'off' WHERE project_id = ?").run(PID);
		const { t } = await approvedTask();
		const loose = await newTask("Sin alcance");
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'wk-self', ?, ?, 'work/wk-self', 20100, 'active', 'owner')",
		).run(OWNER, ids.dev, PID);
		// dev runs something (its session's message).
		await call(OWNER, "POST", "/messages", { to: "dev", body: "seguí", projectId: PID });
		const run = (await call("dev:runner", "POST", "/runner/claim", { contract: 4 })).body;
		tokens.devRun = acp.tokenFor(ids.dev, `c:`);
		const before = (
			db.prepare("SELECT requests_used FROM tasks WHERE id = ?").get(t) as { requests_used: number }
		).requests_used;
		const self = await call("devRun", "POST", "/messages", {
			to: "dev",
			body: "a trabajar",
			work: "wk-self",
			task: t,
		});
		expect(self.status, JSON.stringify(self.body)).toBe(201);
		expect(self.body).toMatchObject({
			context: "wk-self",
			notice: 1,
			task_id: t,
			from_id: "dev",
			to_id: "dev",
		});
		expect(self.body.depth).toBe(run.depth + 1);
		expect(
			(
				db.prepare("SELECT requests_used FROM tasks WHERE id = ?").get(t) as {
					requests_used: number;
				}
			).requests_used,
		).toBe(before + 1);
		// #516's rule applies to it too: T already queued for dev in another of its works ⇒ 409.
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'wk-other', ?, ?, 'work/wk-other', 20200, 'active', 'owner')",
		).run(OWNER, ids.dev, PID);
		const queued = db
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, task_id, context) VALUES (?, 'owner', 'dev', 'request', 'q', 'pending', ?, ?, 'wk-other') RETURNING id",
			)
			.get(OWNER, PID, t) as { id: number };
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(self.body.id);
		expect(
			(
				await call("devRun", "POST", "/messages", {
					to: "dev",
					body: "otra vez",
					work: "wk-self",
					task: t,
				})
			).body.error,
		).toBe("task-running-elsewhere");
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(queued.id);
		for (const body of [
			{ to: "dev", body: "x" },
			{ to: "dev", body: "x", work: "wk-self" },
			{ to: "dev", body: "x", work: "wk-self", task: loose },
		])
			expect((await call("devRun", "POST", "/messages", body)).body.error).toBe("self");
	});
});
