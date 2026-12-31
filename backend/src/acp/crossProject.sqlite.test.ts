/**
 * acp/crossProject.sqlite.test.ts — characterization of the boundary between
 * projects as it is TODAY (Etapa 0, #1686): the real migrations and router over
 * a throwaway SQLite file, Docker refused, the caller `x-test-user` (person) or
 * a real `acp1.` agent token.
 *
 * Two groups, on purpose apart (docs/design/colaboracion-proyectos/etapa-0/caracterizacion.md):
 *
 * - «se conserva»: what Etapa 1 must keep. A failure here is a regression.
 * - «cambia en la Etapa 1»: today's behavior, pinned so its change is a visible
 *   diff; it is NOT a requirement. The stage that changes it rewrites that case
 *   to the new rule — never restores the old one. The detail is in task #1686.
 *
 * What another file already pins is referenced from the table, not repeated
 * here. Names and values are synthetic («Producto A», «Marketing»,
 * «Multimedia», SINTETICO-…).
 */

import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

// ── Every write publishes (CLAUDE.md → Invariants), as in acp.sqlite.test.ts ───
const PUBLISHED_TABLE =
	/^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(agent_messages|agent_questions|acp_agents)\b/i;
const EVENTS_OF: Record<string, readonly string[]> = {
	agent_messages: ["message", "deleted"],
	agent_questions: ["question", "deleted"],
	acp_agents: ["agents", "deleted"],
};
const writes: Array<{ table: string; sql: string; at: number }> = [];
const published: string[] = [];
vi.mock("../db.js", async (orig) => {
	const real = (await orig()) as typeof import("../db.js");
	return {
		...real,
		dbQuery: async (sql: string, params: unknown[] = []) => {
			const r = await real.dbQuery(sql, params);
			const t = PUBLISHED_TABLE.exec(sql);
			if (t && Number(r.meta?.changes ?? 0) > 0)
				writes.push({ table: t[1].toLowerCase(), sql, at: published.length });
			return r;
		},
	};
});

const OWNER = "u-owner";
const PA = "p-producto-a";
const PM = "p-marketing";
// A real directory id (UUID v4): the archive route takes no other.
const PMM = "d0000000-0000-4000-8000-0000000000a3";
const AGENTS: Array<[name: string, sid: string, project: string | null]> = [
	["a-lead", "c1000000-0000-4000-8000-000000000001", PA],
	["a-dev", "c1000000-0000-4000-8000-000000000002", PA],
	["m-svc", "c1000000-0000-4000-8000-000000000003", PM],
	["m-dev", "c1000000-0000-4000-8000-000000000006", PM],
	["mm-svc", "c1000000-0000-4000-8000-000000000004", PMM],
	["suelto", "c1000000-0000-4000-8000-000000000005", null],
];

let testDb: TestDb;
let db: DatabaseSyncT;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
// The continuity engine and the waits' delivery pass, as production runs them.
// They act only where a project's automation and continuity are on: off by
// default, turned on by the one case that needs them.
let engine: import("./continuationEngine.js").ContinuationEngine;
const ids: Record<string, string> = {};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	for (const [pid, name] of [
		[PA, "Producto A"],
		[PM, "Marketing"],
		[PMM, "Multimedia"],
	])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, OWNER, name, `c-${pid}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	acp.onEvent((_o, ev) => published.push(ev.type));
	const { WaitReader } = await import("./externalWaits.js");
	const { ContinuationEngine } = await import("./continuationEngine.js");
	const reader = new WaitReader(acp, (() => Promise.reject(new Error("no network"))) as never);
	engine = new ContinuationEngine(acp, () => reader.deliverPending());
	engine.start();
	for (const [name, sid, projectId] of AGENTS) {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
		const a = await acp.create(sid, OWNER, name, projectId ? { projectId } : {});
		ids[name] = a.agent_id;
	}
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never))));
	// The project routes too: archiving is theirs (its agents leave in the same operation).
	const { ProjectDirectory } = await import("../projects/directory.js");
	const { registerProjectRoutes } = await import("../routes/projects.js");
	const projectRouter = express.Router();
	registerProjectRoutes(projectRouter, {
		projects: new ProjectDirectory(),
		acp,
		limiters: { projectIp: (_q: unknown, _r: unknown, next: () => void) => next() },
	} as never);
	app.use("/api", projectRouter);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
	const silent = writes.filter(
		(w) => !published.slice(w.at).some((type) => EVENTS_OF[w.table].includes(type)),
	);
	writes.length = 0;
	published.length = 0;
	// Each case starts with empty queues (a fixture write: not the code's).
	db.exec("UPDATE agent_messages SET state = 'done' WHERE state IN ('running', 'pending')");
	expect(
		silent.map((w) => `${w.table}: ${w.sql.replace(/\s+/g, " ").trim().slice(0, 140)}`),
		"a write to agent_messages / agent_questions / acp_agents that published no event",
	).toEqual([]);
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

type Who = { user: string } | { agent: string };
const owner: Who = { user: OWNER };
const as = (agent: string): Who => ({ agent });

/**
 * The credential an agent's `st` has: the one of the session key of the
 * message it runs now (`c:<topic>`, `w:<work>`); the runner's own for /runner.
 */
function credential(agent: string, path: string): string {
	const id = ids[agent] as string;
	if (path.startsWith("/runner/")) return acp.tokenFor(id);
	const m = db
		.prepare(
			"SELECT context, conversation_id FROM agent_messages WHERE owner_user_id = ? AND to_id = ? AND state = 'running' ORDER BY id LIMIT 1",
		)
		.get(OWNER, agent) as { context: string | null; conversation_id: string | null } | undefined;
	return acp.tokenFor(id, m?.context ? `w:${m.context}` : `c:${m?.conversation_id ?? ""}`);
}

async function call(who: Who, method: string, path: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if ("user" in who) headers["x-test-user"] = who.user;
	else headers.authorization = `Bearer ${credential(who.agent, path)}`;
	// As the runner of this build claims and settles (contract 4, the attempt it holds).
	if (path === "/runner/claim") body = { contract: 4, ...(body as object | undefined) };
	const run = /^\/runner\/messages\/(\d+)\/result$/.exec(path);
	if (run)
		body = {
			attempt: (
				db.prepare("SELECT attempts FROM agent_messages WHERE id = ?").get(Number(run[1])) as {
					attempts: number;
				}
			).attempts,
			...(body as object | undefined),
		};
	// Archiving a project is a project route (/api), the rest are /api/acp.
	const url = /^\/projects\/[^/]+$/.test(path) && method === "DELETE" ? "/api" : "/api/acp";
	const res = await fetch(base + url + path, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const row = (id: number) =>
	db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as Record<string, unknown>;
const replyOf = (id: number) =>
	db.prepare("SELECT * FROM agent_messages WHERE reply_to = ? ORDER BY id").all(id) as Array<
		Record<string, unknown>
	>;

/** The person writes to `agent` (in `projectId`'s Project Chat, or direct) and its runner claims it. */
async function start(agent: string, extra: Record<string, unknown> = {}) {
	const sent = await call(owner, "POST", "/messages", { to: agent, body: "arrancá", ...extra });
	expect(sent.status).toBe(201);
	const c = await call(as(agent), "POST", "/runner/claim");
	expect(c.body.id).toBe(sent.body.id);
	return c.body as Record<string, any>;
}
const settle = (agent: string, id: number, state = "done", more: Record<string, unknown> = {}) =>
	call(as(agent), "POST", `/runner/messages/${id}/result`, {
		state,
		...(state === "done" ? { text: "listo" } : { note: "corte" }),
		...more,
	});
const newTask = async (projectId: string, title: string) =>
	(await call(owner, "POST", "/tasks", { projectId, title })).body.id as number;

// ── Se conserva ─────────────────────────────────────────────────────────────

describe("se conserva: comportamiento de hoy que la Etapa 1 mantiene", () => {
	it("se conserva (B11): un texto de agente se guarda con los secretos de TODOS los proyectos de la persona redactados, en los dos sentidos", async () => {
		const A_VALUE = "SINTETICO-producto-a-0001";
		const M_VALUE = "SINTETICO-marketing-0002";
		expect(
			(await call(owner, "POST", `/projects/${PA}/secrets`, { name: "A_TOKEN", value: A_VALUE }))
				.status,
		).toBe(201);
		expect(
			(await call(owner, "POST", `/projects/${PM}/secrets`, { name: "M_TOKEN", value: M_VALUE }))
				.status,
		).toBe(201);
		try {
			const a = await start("a-dev", { projectId: PA });
			const s1 = await call(as("a-dev"), "POST", "/messages", {
				to: "a-lead",
				body: `uso ${M_VALUE}`,
			});
			expect(row(s1.body.id).body).toBe("uso [secreto:M_TOKEN]");
			await settle("a-dev", a.id, "done", { text: `${A_VALUE} ${M_VALUE}` });
			expect(row(a.id).result_text).toBe("[secreto:A_TOKEN] [secreto:M_TOKEN]");
			const m = await start("m-svc", { projectId: PM });
			const s2 = await call(as("m-svc"), "POST", "/messages", {
				to: "a-dev",
				body: `uso ${A_VALUE}`,
			});
			expect(row(s2.body.id).body).toBe("uso [secreto:A_TOKEN]");
			await settle("m-svc", m.id, "done", { text: A_VALUE });
			expect(row(m.id).result_text).toBe("[secreto:A_TOKEN]");
		} finally {
			await call(owner, "DELETE", `/projects/${PA}/secrets/A_TOKEN`);
			await call(owner, "DELETE", `/projects/${PM}/secrets/M_TOKEN`);
		}
	});

	it("se conserva (B12): GET /agents de un agente trae solo las esperas externas de su proyecto (también oculta una suya de otro proyecto); la persona ve todas", async () => {
		const ins = db.prepare(
			`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, expires_at)
			 VALUES (?, ?, ?, ?, 'pr-merged', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day'))`,
		);
		const made = [
			ins.run(OWNER, PA, ids["a-dev"], "a-dev", "101").lastInsertRowid,
			// a-dev's, of another project (declared before a move, say).
			ins.run(OWNER, PM, ids["a-dev"], "a-dev", "202").lastInsertRowid,
			ins.run(OWNER, PM, ids["m-svc"], "m-svc", "303").lastInsertRowid,
		];
		try {
			const refs = async (who: Who) => {
				const list = (await call(who, "GET", "/agents")).body as Array<{
					name: string;
					externalWaits?: Array<{ ref: string }>;
				}>;
				return Object.fromEntries(
					list
						.filter((a) => a.name === "a-dev" || a.name === "m-svc")
						.map((a) => [a.name, (a.externalWaits ?? []).map((w) => w.ref)]),
				);
			};
			expect(await refs(as("a-dev"))).toEqual({ "a-dev": ["101"], "m-svc": [] });
			expect(await refs(as("m-svc"))).toEqual({ "a-dev": [], "m-svc": ["303"] });
			expect(await refs(owner)).toEqual({ "a-dev": ["101", "202"], "m-svc": ["303"] });
		} finally {
			db.prepare(`DELETE FROM external_waits WHERE id IN (${made.join(",")})`).run();
		}
	});

	it("se conserva: un agente sin proyecto no tiene conocimiento ni tablero (409 no-project)", async () => {
		const m = await start("suelto");
		expect(m).toMatchObject({ project: null, conversation: null });
		expect((await call(as("suelto"), "GET", "/knowledge")).body.error).toBe("no-project");
		expect((await call(as("suelto"), "GET", "/tasks")).body.error).toBe("no-project");
		await settle("suelto", m.id);
	});

	it("se conserva: un pedido hacia otro proyecto lo cancela solo quien lo envió", async () => {
		const a = await start("a-dev", { projectId: PA });
		const req = (await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "medí" })).body;
		expect(row(req.id).state).toBe("pending");
		expect((await call(as("m-svc"), "POST", `/messages/${req.id}/cancel`)).body.error).toBe(
			"not-sender",
		);
		expect((await call(as("a-lead"), "POST", `/messages/${req.id}/cancel`)).status).toBe(404);
		expect(row(req.id).state).toBe("pending");
		expect((await call(as("a-dev"), "POST", `/messages/${req.id}/cancel`)).status).toBe(200);
		expect(row(req.id)).toMatchObject({ state: "failed" });
		// The session that sent it is told nothing (it knows).
		expect(replyOf(req.id)).toEqual([]);
		await settle("a-dev", a.id);
	});
});

// ── Cambia en la Etapa 1 ────────────────────────────────────────────────────

describe("cambia en la Etapa 1: comportamiento de hoy, fijado como está (no es requisito)", () => {
	it("hoy un agente sin proyecto le escribe directo a un agente con proyecto (201) y la respuesta vuelve directa", async () => {
		const m = await start("suelto");
		const sent = await call(as("suelto"), "POST", "/messages", { to: "a-dev", body: "¿estado?" });
		expect(sent.status).toBe(201);
		expect(sent.body).toMatchObject({ project_id: null, conversation_id: null, task_id: null });
		const c = await call(as("a-dev"), "POST", "/runner/claim");
		expect(c.body.id).toBe(sent.body.id);
		await settle("a-dev", c.body.id);
		expect(replyOf(sent.body.id)).toMatchObject([
			{ kind: "reply", to_id: "suelto", project_id: null, conversation_id: null },
		]);
		await settle("suelto", m.id);
	});

	it("hoy desde el chat individual (la persona sin proyecto ni tema, como acpThread.ts) el agente le escribe directo a otro proyecto (201)", async () => {
		// The person's post as the individual chat sends it: neither projectId nor conversationId.
		const m = await start("a-dev");
		expect(m).toMatchObject({ project_id: null, conversation_id: null });
		const sent = await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "¿estado?" });
		expect(sent.status).toBe(201);
		expect(sent.body).toMatchObject({ project_id: null, conversation_id: null, task_id: null });
		await settle("a-dev", m.id);
	});

	it("hoy un aviso (--notice) sin tema hacia otro proyecto sale directo (201)", async () => {
		const m = await start("a-dev", { projectId: PA });
		const sent = await call(as("a-dev"), "POST", "/messages", {
			to: "m-svc",
			body: "para que sepas",
			notice: true,
		});
		expect(sent.status).toBe(201);
		expect(sent.body).toMatchObject({ notice: 1, project_id: null, conversation_id: null });
		await settle("a-dev", m.id);
	});

	it("hoy el agente que trabaja un directo de otro proyecto le escribe a un compañero de su proyecto también directo (201)", async () => {
		const m = await start("a-dev", { projectId: PA });
		const direct = (await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "x" })).body;
		const c = (await call(as("m-svc"), "POST", "/runner/claim")).body;
		expect(c.id).toBe(direct.id);
		// The run has no project, so its send to Marketing is direct too.
		const inside = await call(as("m-svc"), "POST", "/messages", { to: "m-dev", body: "ayudame" });
		expect(inside.status).toBe(201);
		expect(inside.body).toMatchObject({
			project_id: null,
			conversation_id: null,
			root_id: m.id,
		});
		await settle("m-svc", c.id);
		await settle("a-dev", m.id);
	});

	it("hoy una tarea hija de una raíz creada y aprobada desde el tablero, reasignada desde un tema, despierta a su nuevo responsable sin tema; desde esa ejecución un envío a otro proyecto sale directo (201)", async () => {
		db.prepare(
			"UPDATE projects SET automation = 'active', continuation = 'active' WHERE project_id = ?",
		).run(PM);
		try {
			// From the Board: a root (coordinated by m-svc) and its child, no topic; the
			// scope approved there too, with neither a message nor a question.
			const root = (
				await call(owner, "POST", "/tasks", {
					projectId: PM,
					title: "Raíz del tablero",
					type: "epic",
					coordinator: "m-svc",
				})
			).body.id as number;
			const version = async (id: number) =>
				(await call(owner, "GET", `/tasks/${id}`)).body.task.version as number;
			expect(
				(
					await call(owner, "POST", `/tasks/${root}/scope-approved`, {
						version: await version(root),
					})
				).body.recorded,
			).toBe(true);
			const child = (
				await call(owner, "POST", "/tasks", { parentId: root, title: "Hija", assignee: "m-svc" })
			).body.id as number;
			await engine.settled();
			db.exec("UPDATE agent_messages SET state = 'done' WHERE state IN ('running', 'pending')");
			// The coordinator reassigns it from a topic of Marketing.
			const topic = await call(owner, "POST", "/conversations", {
				projectId: PM,
				title: "Tema de Marketing",
				clientRequestId: "c2000000-0000-4000-8000-000000000002",
			});
			const m = await start("m-svc", { conversationId: topic.body.id });
			expect(m.conversation_id).toBe(topic.body.id);
			const moved = await call(as("m-svc"), "PATCH", `/tasks/${child}`, {
				version: await version(child),
				assignee: "m-dev",
			});
			expect(moved.status).toBe(200);
			await settle("m-svc", m.id);
			await engine.settled();
			// E1 «assigned»: the task has no topic and scopeApprovalTopic finds none.
			const c = (await call(as("m-dev"), "POST", "/runner/claim")).body;
			expect(c).toMatchObject({
				from_id: "system",
				task_id: child,
				conversation_id: null,
				project_id: PM,
			});
			const out = await call(as("m-dev"), "POST", "/messages", { to: "a-dev", body: "¿estado?" });
			expect(out.status).toBe(201);
			expect(out.body).toMatchObject({ project_id: null, conversation_id: null, task_id: null });
			await settle("m-dev", c.id);
			await engine.settled();
		} finally {
			db.prepare(
				"UPDATE projects SET automation = 'off', continuation = 'off' WHERE project_id = ?",
			).run(PM);
		}
	});

	it("hoy el agente que trabaja un directo de otro proyecto cierra (como revisor) una tarea de su proyecto, y el task-deps de la dependiente queda en el tema de esa tarea", async () => {
		db.prepare("UPDATE projects SET automation = 'active' WHERE project_id = ?").run(PM);
		try {
			const topic = await call(owner, "POST", "/conversations", {
				projectId: PM,
				title: "Tema de Marketing B",
				clientRequestId: "c2000000-0000-4000-8000-000000000001",
			});
			expect(topic.status).toBe(201);
			const mk = async (title: string) =>
				(
					await call(owner, "POST", "/tasks", {
						projectId: PM,
						title,
						assignee: "m-dev",
						reviewer: "m-svc",
					})
				).body.id as number;
			const blocked = await mk("Dependiente (en un tema)");
			const dep = await mk("Dependencia");
			// The dependent lives in a Marketing topic (fixture: a person's task takes none).
			db.prepare("UPDATE tasks SET conversation_id = ? WHERE id = ?").run(topic.body.id, blocked);
			const version = async (id: number) =>
				(await call(owner, "GET", `/tasks/${id}`)).body.task.version as number;
			const linked = await call(owner, "POST", `/tasks/${blocked}/links`, {
				version: await version(blocked),
				kind: "dep",
				ref: String(dep),
			});
			expect(linked.status).toBeLessThan(300);
			const m = await start("a-dev", { projectId: PA });
			const direct = (await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "cerrá" }))
				.body;
			const c = (await call(as("m-svc"), "POST", "/runner/claim")).body;
			expect(c.id).toBe(direct.id);
			const done = await call(as("m-svc"), "PATCH", `/tasks/${dep}`, {
				version: await version(dep),
				status: "done",
			});
			expect(done.status).toBe(200);
			// The trigger writes the continuation for the dependent's assignee, in its
			// topic, to be delivered.
			expect(
				db
					.prepare(
						"SELECT agent, conversation_id, task_id, state, delivery FROM external_waits WHERE kind = 'task-deps' AND task_id = ?",
					)
					.all(blocked),
			).toEqual([
				{
					agent: "m-dev",
					conversation_id: topic.body.id,
					task_id: blocked,
					state: "met",
					delivery: null,
				},
			]);
			await settle("m-svc", c.id);
			await settle("a-dev", m.id);
		} finally {
			db.prepare("UPDATE projects SET automation = 'off' WHERE project_id = ?").run(PM);
			db.prepare("DELETE FROM external_waits WHERE kind = 'task-deps'").run();
		}
	});

	it("hoy una ejecución sin tema, en una tarea, le escribe directo a un agente de otro proyecto: sin proyecto, tema ni tarea, cuenta en las rondas de la raíz y corre en la clave c: del destino", async () => {
		const origin = await newTask(PA, "Origen del directo");
		await newTask(PM, "Tarea del destino");
		const budgets = () =>
			db
				.prepare(
					"SELECT id, project_id, requests_used, budget_used FROM tasks WHERE project_id IN (?, ?) ORDER BY id",
				)
				.all(PA, PM);
		const m = await start("a-dev", { projectId: PA, task: origin });
		expect(m).toMatchObject({ conversation_id: null, project_id: PA, task_id: origin });
		const before = budgets();
		const direct = await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "¿estado?" });
		expect(direct.status).toBe(201);
		// The task is not inherited (the recipient is of another project), so the
		// request spends no task's or goal's budget, of either project…
		expect(direct.body).toMatchObject({
			project_id: null,
			conversation_id: null,
			task_id: null,
			context: null,
			root_id: m.id,
		});
		expect(budgets()).toEqual(before);
		// …and what it spends is the ORIGIN root's rounds (40 outside tasks).
		expect(await acp.chainRequests(OWNER, m.id)).toBe(1);
		// The destination runs it where it runs every direct: no work, no topic, no
		// project, the `c:` session key (runner.mjs: session.json).
		const c = (await call(as("m-svc"), "POST", "/runner/claim")).body;
		expect(c).toMatchObject({
			id: direct.body.id,
			from_id: "a-dev",
			project: null,
			conversation: null,
			task: null,
			context: null,
			work: null,
		});
		expect(c.sessionToken).toBe(acp.tokenFor(ids["m-svc"] as string, "c:"));
		await settle("m-svc", c.id);
		expect(replyOf(direct.body.id)).toMatchObject([
			{ kind: "reply", to_id: "a-dev", project_id: null, conversation_id: null, task_id: null },
		]);
		await settle("a-dev", m.id);
	});

	it("hoy el aviso de «no terminó» de un directo hacia otro proyecto también es directo", async () => {
		const m = await start("a-dev", { projectId: PA });
		const direct = (await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "x" })).body;
		const c = (await call(as("m-svc"), "POST", "/runner/claim")).body;
		expect(c.id).toBe(direct.id);
		await settle("m-svc", c.id, "uncertain");
		expect(replyOf(direct.id)).toMatchObject([
			{ note: "unfinished:uncertain", to_id: "a-dev", project_id: null, conversation_id: null },
		]);
		await settle("a-dev", m.id);
	});

	it("hoy el agente que trabaja un directo de otro proyecto lee el tablero y el conocimiento de su proyecto (200) y no las tareas del origen (404)", async () => {
		const here = await newTask(PA, "Tablero de Producto A");
		await newTask(PM, "Tablero de Marketing");
		const k = await call(owner, "POST", "/knowledge", {
			projectId: PM,
			title: "Conocimiento de Marketing",
			text: "SINTETICO marketing",
			category: "decision",
		});
		expect(k.status).toBe(201);
		const m = await start("a-dev", { projectId: PA });
		const direct = (await call(as("a-dev"), "POST", "/messages", { to: "m-svc", body: "contame" }))
			.body;
		const c = (await call(as("m-svc"), "POST", "/runner/claim")).body;
		expect(c.id).toBe(direct.id);
		const board = await call(as("m-svc"), "GET", "/tasks");
		expect(board.status).toBe(200);
		expect(JSON.stringify(board.body)).toContain("Tablero de Marketing");
		expect(JSON.stringify(board.body)).not.toContain("Tablero de Producto A");
		const kn = await call(as("m-svc"), "GET", "/knowledge");
		expect(kn.status).toBe(200);
		expect(kn.body.entries.map((e: { title: string }) => e.title)).toContain(
			"Conocimiento de Marketing",
		);
		// The origin's board stays closed to it (B6).
		expect((await call(as("m-svc"), "GET", `/tasks/${here}`)).status).toBe(404);
		await settle("m-svc", c.id);
		await settle("a-dev", m.id);
	});

	it("8C (#1751): el agente que trabaja un directo de otro proyecto abre SU objetivo, en su proyecto, bajo la misma raíz", async () => {
		const inMarketing = () =>
			db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?").get(PM) as { n: number };
		const before = inMarketing();
		const m = await start("a-lead", { projectId: PA });
		const goal = await call(as("a-lead"), "POST", "/tasks", { goal: true, title: "Objetivo A" });
		expect(goal.status).toBe(201);
		const goalId = (goal.body.task ?? goal.body).id as number;
		const direct = (
			await call(as("a-lead"), "POST", "/messages", { to: "m-svc", body: "armá la campaña" })
		).body;
		const c = (await call(as("m-svc"), "POST", "/runner/claim")).body;
		expect(c.id).toBe(direct.id);
		const theirs = await call(as("m-svc"), "POST", "/tasks", {
			goal: true,
			title: "Objetivo Marketing",
		});
		expect(theirs.status).toBe(201);
		expect(theirs.body).toMatchObject({ projectId: PM, originKey: goal.body.originKey });
		expect(theirs.body.id).not.toBe(goalId);
		expect(inMarketing().n).toBe(before.n + 1);
		await settle("m-svc", c.id);
		await settle("a-lead", m.id);
	});

	// Last: Multimedia stays archived and its agent without a project.
	it("hoy lo pendiente hacia un agente de un proyecto archivado se reclama y corre con el proyecto del mensaje", async () => {
		const sent = await call(owner, "POST", "/messages", {
			to: "mm-svc",
			body: "renderizá",
			projectId: PMM,
		});
		expect(sent.body).toMatchObject({ state: "pending", project_id: PMM });
		expect((await call(owner, "DELETE", `/projects/${PMM}`)).status).toBeLessThan(300);
		expect(
			db.prepare("SELECT project_id FROM acp_agents WHERE name = 'mm-svc'").get() as {
				project_id: string | null;
			},
		).toEqual({ project_id: null });
		// The claim runs it with the message's project_id.
		const c = await call(as("mm-svc"), "POST", "/runner/claim");
		expect(c.status).toBe(200);
		expect(c.body).toMatchObject({ id: sent.body.id, project_id: PMM, state: "running" });
		await settle("mm-svc", c.body.id);
	});
});
