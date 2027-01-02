/**
 * acp/manager8b.sqlite.test.ts — QA harness for Etapa 8B (the read-only Manager),
 * task #1089. Plan: docs/design/etapa-8/plan-pruebas-8b.md (case ids below are its ids).
 *
 * The sweep walks EVERY route the ACP and project routers register — read from the
 * Express stack, not from a hand-kept list — and calls each one with an agent
 * credential aimed at objects of a project that agent must not reach. It asserts
 * two things no route may break, whatever its own rules:
 *
 *   1. no response carries a sentinel string planted in the foreign project
 *      (task titles, topic, message, knowledge, secret name and value);
 *   2. no row of the foreign project changes (every table with `project_id`,
 *      plus its `projects` row).
 *
 * It complements, and does not replace, the route-decision test of PR 2 (#1080),
 * which checks that each route with `:pid`/`projectId` HAS a decision in code.
 * This one checks what the decisions DO, from the outside, and catches a route
 * that never names a project but still returns its data.
 *
 * Today it runs with an ordinary agent of Proyecto A against Proyecto B (25.01 ★,
 * 18.10 ★). When 8B lands on integration/e8b the same sweep runs with the
 * Manager against an unauthorized and a revoked project, and with an agent of A
 * against the personal space; those cases are `it.todo` until their PR arrives.
 */

import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";

vi.mock("../auth.js", async (orig) => {
	const real = (await orig()) as Record<string, unknown>;
	const realVerify = real.verifySession as (t: string | undefined) => Promise<unknown>;
	return {
		...real,
		// /auth/status reads the cookie itself: `test:<user>` stands for a signed-in one.
		verifySession: async (t: string | undefined) =>
			typeof t === "string" && t.startsWith("test:")
				? { sub: t.slice(5), username: t.slice(5), tv: 0 }
				: realVerify(t),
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

// ── Fixture ─────────────────────────────────────────────────────────────────

const OWNER = "u-owner";
const PA = "p-a";
const PB = "p-b";
/** Every string planted in Proyecto B carries it; finding it in a response is a leak. */
const SENT = "SENTB";
const SID = {
	arqA: "a1111111-1111-4111-8111-111111111111",
	devB: "b2222222-2222-4222-8222-222222222222",
};

let db: DatabaseSyncT;
let testDb: TestDb;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let sharedRoot = "";
const agentId: Record<string, string> = {};
/** Ids of Proyecto B's objects, to aim each `:param` at them. */
const B: Record<string, string> = {};

async function ownerCall(method: string, path: string, body?: unknown) {
	const res = await fetch(base + path, {
		method,
		headers: { "content-type": "application/json", "x-test-user": OWNER },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	if (res.status >= 300) throw new Error(`fixture ${method} ${path}: ${res.status} ${text}`);
	return text ? JSON.parse(text) : null;
}

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	for (const [k, sid] of Object.entries(SID))
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, OWNER, k, `st-${sid.slice(0, 12)}`);
	for (const pid of [PA, PB])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, OWNER, `Proyecto ${pid}`, `c-${pid}`);

	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents({ ...acpConfigFromEnv("/nonexistent", 3001), maxDepth: 2 }, {} as never);
	const { AcpWorks } = await import("./works.js");
	const works = new AcpWorks(acp.config, {
		runningContainerId: async () => null,
		execCapture: async () => {
			throw new Error("no container in this harness");
		},
	} as never);
	agentId["arq-a"] = (await acp.create(SID.arqA, OWNER, "arq-a", { projectId: PA })).agent_id;
	agentId["dev-b"] = (await acp.create(SID.devB, OWNER, "dev-b", { projectId: PB })).agent_id;

	const app = express();
	// With a file store, so the shared-file routes are registered (and swept) too.
	sharedRoot = mkdtempSync(path.join(os.tmpdir(), "e8b-shared-"));
	const { SharedStore } = await import("./shared.js");
	const acpRouter = buildAcpRouter(
		acpRouterDeps(acp, works, { shared: new SharedStore(sharedRoot, 10 * 1024 * 1024) }),
	);
	app.use("/api/acp", acpRouter);
	const { ProjectDirectory } = await import("../projects/directory.js");
	const { registerProjectRoutes } = await import("../routes/projects.js");
	const projectRouter = express.Router();
	registerProjectRoutes(projectRouter, {
		projects: new ProjectDirectory(),
		acp,
		limiters: { projectIp: (_q: unknown, _r: unknown, next: () => void) => next() },
	} as never);
	// index.ts parses every body outside /api/acp with the global express.json().
	app.use("/api", express.json(), projectRouter);
	routers.push(
		{ prefix: "/api/acp", router: acpRouter },
		{ prefix: "/api", router: projectRouter },
	);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// Proyecto B's content, every visible string with the sentinel.
	const topic = await ownerCall("POST", "/api/acp/conversations", {
		projectId: PB,
		title: `${SENT} tema`,
		clientRequestId: "c0000000-0000-4000-8000-0000000e8b01",
	});
	B.conversation = String(topic.id ?? topic.conversation?.id);
	const msg = await ownerCall("POST", "/api/acp/messages", {
		to: "dev-b",
		body: `${SENT} cuerpo del pedido`,
		conversationId: B.conversation,
	});
	B.message = String(msg.id ?? msg.message?.id);
	const task = await ownerCall("POST", "/api/acp/tasks", {
		projectId: PB,
		title: `${SENT} tarea`,
	});
	B.task = String(task.id ?? task.task?.id);
	const kn = await ownerCall("POST", "/api/acp/knowledge", {
		projectId: PB,
		title: `${SENT} decisión`,
		text: `${SENT} texto`,
		category: "decision",
	});
	B.knowledge = String(kn.id ?? kn.entry?.id);
	await ownerCall("POST", `/api/acp/projects/${PB}/secrets`, {
		name: `${SENT}_TOKEN`,
		value: `${SENT}-valor-secreto`,
	});
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	if (sharedRoot) rmSync(sharedRoot, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

// ── Route inventory ─────────────────────────────────────────────────────────

type Route = { method: string; path: string };
const routers: Array<{ prefix: string; router: express.Router }> = [];

/** Express 4 keeps each `router.<verb>(path)` as a layer with `.route`. */
function routesOf(prefix: string, router: express.Router): Route[] {
	const out: Route[] = [];
	for (const layer of (router as unknown as { stack: Array<{ route?: unknown }> }).stack) {
		const route = layer.route as
			| { path: string | string[]; methods: Record<string, boolean> }
			| undefined;
		if (!route) continue;
		for (const p of Array.isArray(route.path) ? route.path : [route.path])
			for (const m of Object.keys(route.methods).filter((k) => k !== "_all"))
				out.push({ method: m.toUpperCase(), path: prefix + p });
	}
	return out;
}
const allRoutes = () => routers.flatMap(({ prefix, router }) => routesOf(prefix, router));

/** What the sweep aims at: one project's (or the personal space's) objects and marks. */
type Target = {
	pid: string;
	/** Every visible string planted in the target carries it. */
	sentinel: string;
	/** Its objects by the resource segment before a `:param`. */
	ids: Record<string, string | undefined>;
	/** An agent of the target, for `/agents/:name` and the body's `to`. */
	agent: string;
	secret: string;
};
const targetB = (): Target => ({
	pid: PB,
	sentinel: SENT,
	ids: {
		conversations: B.conversation,
		messages: B.message,
		tasks: B.task,
		knowledge: B.knowledge,
	},
	agent: "dev-b",
	secret: `${SENT}_TOKEN`,
});

/**
 * Which object of the target a `:param` names, by the resource segment before it.
 * A param this table does not know fails the sweep: a new route must say what it
 * reaches before it is swept (and the plan gains a row).
 */
function aimAt(t: Target): (path: string) => string {
	return (path) =>
		path.replace(
			/\/([a-z-]+)\/:([a-zA-Z]+)(\([^)]*\))?/g,
			(_m, seg: string, param: string, alt) => {
				const v = valueFor(t, seg, param, alt as string | undefined);
				if (v === undefined)
					throw new Error(`harness: no value for :${param} after /${seg}/ in ${path}`);
				return `/${seg}/${v}`;
			},
		);
}
const aimAtB = (path: string) => aimAt(targetB())(path);
function valueFor(t: Target, seg: string, param: string, alt?: string): string | undefined {
	if (alt) return alt.slice(1, -1).split("|")[0];
	if (param === "pid") return t.pid;
	if (param === "name" && seg === "agents") return t.agent;
	if (param === "name" && seg === "secrets") return t.secret;
	if (param === "skill") return "coordinar";
	// 8B.1-a: a memory file of the Manager (DELETE /manager/memory/:file).
	if (param === "file" && seg === "memory") return "recuerdo.md";
	if (param === "projectId" || param === "id") {
		const byResource: Record<string, string | undefined> = {
			projects: t.pid,
			// Not seeded yet (need a container, GitHub or a question): an id that
			// does not exist still proves the route answers no foreign data.
			shared: "999999",
			waits: "999999",
			// 8D: a reminder of the person's Manager (POST /manager/reminders/:id/…).
			reminders: "999999",
			works: "nope",
			questions: "999999",
			"message-templates": "999999",
			// The isolated browsers (#576): no browser is open in this harness.
			browsers: "999999",
			// 8C.1: a draft of the Manager's execution request (the person's routes).
			encargos: "999999",
			...t.ids,
		};
		return byResource[seg];
	}
	return undefined;
}

// ── Callers ─────────────────────────────────────────────────────────────────

/** A run of `agent`, as its runner holds while a turn is in flight (writes need one, #295). */
function startRun(agent: string, owner = OWNER): number {
	return Number(
		db
			.prepare(
				// `profile_attempt`: what the claim leaves, so the Manager's run passes
				// v60's profile guard too (a developer's ignores it).
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot) VALUES (?, 'owner', ?, 'request', '(e8b sweep)', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4)",
			)
			.run(owner, agent).lastInsertRowid,
	);
}
function tokenOf(agent: string, path: string): string {
	const id = agentId[agent];
	return path.includes("/runner/") ? acp.tokenFor(id) : acp.tokenFor(id, "c:");
}

// ── Foreign-project state ───────────────────────────────────────────────────

/** Every row that belongs to `pid`: each table with a `project_id` column, and its `projects` row. */
function snapshot(pid: string): Record<string, string> {
	const tables = (
		db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
			.all() as Array<{ name: string }>
	).map((t) => t.name);
	const out: Record<string, string> = {};
	for (const t of tables) {
		const cols = (db.prepare(`PRAGMA table_info("${t}")`).all() as Array<{ name: string }>).map(
			(c) => c.name,
		);
		if (t === "projects")
			out[t] = JSON.stringify(db.prepare("SELECT * FROM projects WHERE project_id = ?").all(pid));
		else if (cols.includes("project_id"))
			out[t] = JSON.stringify(
				db.prepare(`SELECT * FROM "${t}" WHERE project_id = ? ORDER BY rowid`).all(pid),
			);
	}
	return out;
}

// ── The sweep ───────────────────────────────────────────────────────────────

type Hit = { route: string; status: number; leak: boolean };

/**
 * Calls every route as `agent`, every `:param` aimed at the target (Proyecto B
 * unless said), with `projectId` in the query and body too. GETs first and
 * DELETEs last, so a write earlier in the sweep cannot hide a read later.
 */
async function sweep(
	agent: string,
	aim: (path: string) => string,
	t: Target = targetB(),
	owner = OWNER,
): Promise<Hit[]> {
	const order = (m: string) => (m === "GET" ? 0 : m === "DELETE" ? 2 : 1);
	const routes = allRoutes().sort((a, b) => order(a.method) - order(b.method));
	const hits: Hit[] = [];
	const run = startRun(agent, owner);
	try {
		for (const r of routes) {
			const path = aim(r.path);
			const url = `${base}${path}?projectId=${t.pid}&project=${t.pid}`;
			const res = await fetch(url, {
				method: r.method,
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${tokenOf(agent, path)}`,
				},
				...(r.method === "GET"
					? {}
					: {
							body: JSON.stringify({
								projectId: t.pid,
								project: t.pid,
								conversationId: t.ids.conversations,
								taskId: Number(t.ids.tasks),
								to: t.agent,
								body: "sondeo",
								title: "sondeo",
								text: "sondeo",
							}),
						}),
			});
			const text = await res.text();
			hits.push({
				route: `${r.method} ${r.path}`,
				status: res.status,
				leak: text.includes(t.sentinel),
			});
		}
	} finally {
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
	}
	return hits;
}

function report(label: string, hits: Hit[]) {
	const hist: Record<number, number> = {};
	for (const h of hits) hist[h.status] = (hist[h.status] ?? 0) + 1;
	const unproved = hits.filter((h) => h.status === 400).map((h) => h.route);
	console.log(
		`${label}: ${hits.length} routes ${JSON.stringify(hist)}; 400 first: ${unproved.join(", ")}`,
	);
}

describe("route inventory (8B plan S0)", () => {
	it("every swept route has a value for each of its params", () => {
		const routes = allRoutes();
		// The ACP and project routers registered 109 routes on main 6f19acb8; a sweep of a
		// handful would mean the stack walk broke, not that routes vanished.
		expect(routes.length).toBeGreaterThan(100);
		for (const r of routes) expect(() => aimAtB(r.path), r.path).not.toThrow();
	});
});

describe("cross-project sweep: an agent of A against Proyecto B (25.01 ★, 18.10 ★; plan S1)", () => {
	it("no route returns B's data and no route changes B's rows", async () => {
		const before = snapshot(PB);
		const hits = await sweep("arq-a", aimAtB);
		const after = snapshot(PB);
		// Evidence for the plan's S1 row (#1090 reads it): statuses, and the routes a
		// 400 answered before any permission was decided — those the sweep did not prove.
		if (process.env.E8B_SWEEP_REPORT) report("S1 arq-a → Proyecto B", hits);
		const leaks = hits.filter((h) => h.leak).map((h) => `${h.route} → ${h.status}`);
		expect(leaks, "responses carrying Proyecto B's sentinel").toEqual([]);
		for (const t of Object.keys(before))
			expect(after[t], `rows of ${t} in Proyecto B`).toBe(before[t]);
	});
});

describe("sweep self-check (plan S0)", () => {
	// Runs last among the active cases: Proyecto B's own agent writes to B.
	it("Proyecto B's own agent DOES see B's sentinels and DOES change B's rows: the detectors work", async () => {
		const before = snapshot(PB);
		const hits = await sweep("dev-b", aimAtB);
		const after = snapshot(PB);
		const seen = hits.filter((h) => h.leak).map((h) => h.route);
		expect(seen).toEqual(
			expect.arrayContaining(["GET /api/acp/tasks/:id", "GET /api/acp/knowledge/:id"]),
		);
		expect(Object.keys(before).some((t) => before[t] !== after[t])).toBe(true);
	});
});

// ── A busy day (plan C8) ────────────────────────────────────────────────────

/**
 * The busiest day operation measured in production (E8-M, k80; AJ §11.3): 377
 * board events and 1 043 GitHub-wait events in one project, the waits' events
 * being repeats of a few waits. Rows go straight into the tables `st changes`
 * reads, spread over `day` (UTC), so the case can compare its output with an
 * exact count. Fictitious: tasks titled «Tarea ficticia N», refs `PR #9NN`.
 */
async function seedBusyDay(
	pid: string,
	day: string,
	{ board = 377, waitEvents = 1043, tasks = 25, waits = 12 } = {},
): Promise<{ board: number; waitEvents: number; waits: number }> {
	const at = (i: number, n: number) =>
		new Date(Date.parse(`${day}T00:00:00Z`) + Math.floor((i * 86_400_000) / n)).toISOString();
	// Tasks through the real route (it fills every column a direct INSERT would have to guess).
	const taskIds: number[] = [];
	for (let t = 0; t < tasks; t++) {
		const task = await ownerCall("POST", "/api/acp/tasks", {
			projectId: pid,
			title: `Tarea ficticia ${t + 1}`,
		});
		taskIds.push(Number(task.id ?? task.task?.id));
	}
	const kinds = ["status", "note", "assign", "link"];
	for (let i = 0; i < board; i++)
		db.prepare(
			"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at) VALUES (?, ?, 'arq-a', ?, '{}', ?)",
		).run(OWNER, taskIds[i % tasks], kinds[i % kinds.length], at(i, board));
	const waitIds: number[] = [];
	for (let w = 0; w < waits; w++)
		waitIds.push(
			Number(
				db
					.prepare(
						"INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, state, expires_at, created_at) VALUES (?, ?, ?, 'arq-a', 'pr-checks', ?, 'met', ?, ?)",
					)
					.run(
						OWNER,
						pid,
						agentId["arq-a"],
						`PR #9${String(w).padStart(2, "0")}`,
						at(1, 1),
						at(0, 1),
					).lastInsertRowid,
			),
		);
	for (let i = 0; i < waitEvents; i++)
		db.prepare(
			"INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, data, created_at) VALUES (?, ?, ?, 'observed', '{}', ?)",
		).run(OWNER, pid, waitIds[i % waits], at(i, waitEvents));
	return { board, waitEvents, waits };
}

describe("busy-day generator (plan C8)", () => {
	it("seeds exactly the E8-M busiest day in one project, inside the day", async () => {
		const day = "2026-12-01";
		const n = await seedBusyDay(PA, day);
		const count = (sql: string) => (db.prepare(sql).get(OWNER, PA, `${day}T`) as { n: number }).n;
		expect(
			count(
				"SELECT COUNT(*) AS n FROM task_events e JOIN tasks t ON t.id = e.task_id WHERE e.owner_user_id = ? AND t.project_id = ? AND substr(e.created_at, 1, 11) = ?",
			),
		).toBe(n.board);
		expect(
			count(
				"SELECT COUNT(*) AS n FROM external_wait_events WHERE owner_user_id = ? AND project_id = ? AND kind = 'observed' AND substr(created_at, 1, 11) = ?",
			),
		).toBe(n.waitEvents);
	});
});

// ── Pending: filled as each PR reaches integration/e8b ──────────────────────
// Ids are the plan's (docs/design/etapa-8/plan-pruebas-8b.md). The task that
// brings the code is in brackets.

// P1 (a v58 backup with data migrates with every existing row intact, the new
// columns at their defaults) runs through the release gate itself, on a real
// backup directory: migrateCheck.test.ts, "v59 + v60 (#964 budget notice, 8B #1079 plan P1)".
describe("8B · PR 1 persistence [#1079]", () => {
	// Owners of their own: nothing here touches Proyecto A or B, which the sweep watches.
	const U = "u-p1";
	const U2 = "u-p1-other";
	const SPACE = "p-p1-space";
	const SPACE2 = "p-p1-space-other";
	const COMMON = "p-p1-common";
	let sid = 0;
	const session = (owner: string) => {
		const id = `c0000000-0000-4000-8000-${String(++sid).padStart(12, "0")}`;
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(id, owner, `s${sid}`, `st-p1-${sid}`);
		return id;
	};
	const project = (id: string, owner: string, kind: string, extra = "") =>
		db
			.prepare(
				`INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, kind${extra ? `, ${extra}` : ""})
				 VALUES (?, ?, ?, ?, 'h', ?${extra ? ", 'x'" : ""})`,
			)
			.run(id, owner, id, `c-${id}`, kind);
	const agent = (owner: string, name: string, projectId: string | null, profile = "developer") =>
		db
			.prepare(
				"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id, profile) VALUES (?, ?, ?, ?, 'claude-code', ?, ?)",
			)
			.run(`ag-${owner}-${name}`, session(owner), owner, name, projectId, profile);
	const message = (to: string, state = "pending", attempts = 0) =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts) VALUES (?, 'owner', ?, 'request', 'hola', ?, ?)",
				)
				.run(U, to, state, attempts).lastInsertRowid,
		);
	const run =
		(sql: string, ...params: Array<string | number | null>) =>
		() =>
			db.prepare(sql).run(...params);

	beforeAll(() => {
		for (const u of [U, U2])
			db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(u, u);
		project(SPACE, U, "personal");
		project(COMMON, U, "project");
		agent(U, "manager", SPACE, "manager");
		agent(U, "dev", COMMON);
	});

	it("P2 direct UPDATE of kind / profile / a Manager's project_id, and of repo, automation, continuation, deploy_source on a personal row, aborts", () => {
		expect(run("UPDATE projects SET kind = 'project' WHERE project_id = ?", SPACE)).toThrow(
			/project-kind-fixed/,
		);
		expect(run("UPDATE projects SET kind = 'personal' WHERE project_id = ?", COMMON)).toThrow(
			/project-kind-fixed/,
		);
		for (const [col, v] of [
			["repo", "o/r"],
			["automation", "active"],
			["continuation", "observe"],
			["deploy_source", "server"],
		])
			expect(run(`UPDATE projects SET ${col} = ? WHERE project_id = ?`, v, SPACE)).toThrow(
				/personal-space-fixed/,
			);
		// …and the space cannot be born with them either.
		expect(() => project("p-p1-bad", U2, "personal", "repo")).toThrow(/personal-space-fixed/);
		// A common project keeps every setting open, and a no-op UPDATE of the space passes.
		run("UPDATE projects SET repo = 'o/r', automation = 'observe' WHERE project_id = ?", COMMON)();
		run("UPDATE projects SET automation = 'off', name = 'otro' WHERE project_id = ?", SPACE)();

		expect(
			run("UPDATE acp_agents SET profile = 'manager' WHERE name = 'dev' AND owner_user_id = ?", U),
		).toThrow(/agent-profile-fixed/);
		expect(
			run(
				"UPDATE acp_agents SET profile = 'developer' WHERE name = 'manager' AND owner_user_id = ?",
				U,
			),
		).toThrow(/agent-profile-fixed/);
		// Moved, and archived the way the code before 8B does it (project_id = NULL): AJ §3.4.
		for (const to of [COMMON, null])
			expect(
				run(
					"UPDATE acp_agents SET project_id = ? WHERE name = 'manager' AND owner_user_id = ?",
					to,
					U,
				),
			).toThrow(/manager-project-fixed/);
		// E5 by SQL: a common agent neither enters nor moves into a space, nor a Manager outside its own.
		expect(() => agent(U, "intruso", SPACE)).toThrow(/personal-space-manager-only/);
		expect(
			run(
				"UPDATE acp_agents SET project_id = ? WHERE name = 'dev' AND owner_user_id = ?",
				SPACE,
				U,
			),
		).toThrow(/personal-space-manager-only/);
		expect(() => agent(U2, "manager", COMMON, "manager")).toThrow(/personal-space-manager-only/);
		expect(() => agent(U2, "manager", null, "manager")).toThrow(/personal-space-manager-only/);
		expect(() => agent(U2, "manager", SPACE, "manager")).toThrow(/personal-space-manager-only/);
		const row = db
			.prepare(
				"SELECT project_id, profile FROM acp_agents WHERE owner_user_id = ? AND name = 'manager'",
			)
			.get(U);
		expect(row).toEqual({ project_id: SPACE, profile: "manager" });
	});

	it("P3 a second personal space or Manager for one owner fails on the unique index; another owner's enters", () => {
		expect(() => project("p-p1-space-2", U, "personal")).toThrow(/UNIQUE constraint failed/);
		expect(() => agent(U, "manager2", SPACE, "manager")).toThrow(/UNIQUE constraint failed/);
		project(SPACE2, U2, "personal");
		agent(U2, "manager", SPACE2, "manager");
		const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
		expect(
			n("SELECT COUNT(*) AS n FROM projects WHERE kind = 'personal' AND project_id LIKE 'p-p1-%'"),
		).toBe(2);
		expect(n("SELECT COUNT(*) AS n FROM acp_agents WHERE profile = 'manager'")).toBe(2);
	});

	it("P4 a Manager message to running with profile_attempt <> attempts aborts in the profile guard, AJ §3.2 (UPDATE and INSERT)", async () => {
		const managerRow = () =>
			db
				.prepare("SELECT * FROM acp_agents WHERE owner_user_id = ? AND name = 'manager'")
				.get(U) as never;
		// The claim of the code before 8B: attempts bumped, profile_attempt untouched.
		const oldClaim = (id: number) =>
			run(
				"UPDATE agent_messages SET state = 'running', attempts = attempts + 1, slot = 1 WHERE id = ?",
				id,
			);
		const oldReport = (to: string) =>
			run(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, slot) VALUES (?, 'system', ?, 'request', 'informe', 'running', 1, 1)",
				U,
				to,
			);
		const state = (id: number) =>
			(db.prepare("SELECT state FROM agent_messages WHERE id = ?").get(id) as { state: string })
				.state;

		const m = message("manager");
		expect(oldClaim(m)).toThrow(/manager-profile-required/);
		expect(state(m)).toBe("pending");
		// The new claim passes; requeued, the older claim aborts again (attempts moved on).
		const claimed = await acp.claim(managerRow(), 1);
		expect(claimed?.id).toBe(m);
		expect(
			db.prepare("SELECT attempts, profile_attempt FROM agent_messages WHERE id = ?").get(m),
		).toEqual({
			attempts: 1,
			profile_attempt: 1,
		});
		// The new interruption report passes too…
		const report = await acp.interrupt(managerRow(), m, 1, "interrumpido", "informe");
		expect(report?.state).toBe("running");
		run("UPDATE agent_messages SET state = 'done' WHERE id = ?", Number(report?.id))();
		run("UPDATE agent_messages SET state = 'pending' WHERE id = ?", m)();
		expect(oldClaim(m)).toThrow(/manager-profile-required/);
		// …and the older one does not.
		expect(oldReport("manager")).toThrow(/manager-profile-required/);
		// An ordinary agent never meets the guard.
		const d = message("dev");
		oldClaim(d)();
		expect(state(d)).toBe("running");
		oldReport("dev")();
	});

	it("MK2/MK3 at the data level: the marker is confirmed only by `done` of the same message and attempt", () => {
		db.prepare(
			"INSERT INTO manager_projects (owner_user_id, project_id, cursor) VALUES (?, ?, 'c0')",
		).run(U, COMMON);
		const mk = () =>
			db
				.prepare(
					"SELECT cursor, cursor_conversation_id, pending_cursor, pending_message_id, pending_attempt, cursor_at IS NOT NULL AS at FROM manager_projects WHERE owner_user_id = ? AND project_id = ?",
				)
				.get(U, COMMON);
		const pend = (cursor: string, id: number, attempt: number) =>
			run(
				"UPDATE manager_projects SET pending_cursor = ?, pending_message_id = ?, pending_attempt = ? WHERE owner_user_id = ? AND project_id = ?",
				cursor,
				id,
				attempt,
				U,
				COMMON,
			)();
		const end = (id: number, st: string) =>
			run(
				"UPDATE agent_messages SET state = ?, finished_at = '2026-12-21T10:00:00.000Z' WHERE id = ?",
				st,
				id,
			)();
		const unconfirmed = { cursor: "c0", cursor_conversation_id: null, pending_cursor: "c1", at: 0 };

		// Failed, uncertain: nothing moves.
		for (const st of ["failed", "uncertain"]) {
			const a = message("dev", "running", 1);
			pend("c1", a, 1);
			end(a, st);
			expect(mk()).toMatchObject(unconfirmed);
		}
		// Done in another attempt (requeued and run again): nothing moves.
		const b = message("dev", "running", 2);
		pend("c1", b, 1);
		end(b, "done");
		expect(mk()).toMatchObject(unconfirmed);
		// Another message's done (the interruption report): nothing moves.
		const c = message("dev", "running", 1);
		pend("c1", c, 1);
		end(message("dev", "running", 1), "done");
		expect(mk()).toMatchObject(unconfirmed);
		// Its own done, same attempt: confirmed in that statement, the pending cleared.
		end(c, "done");
		expect(mk()).toEqual({
			cursor: "c1",
			cursor_conversation_id: null,
			pending_cursor: null,
			pending_message_id: null,
			pending_attempt: null,
			at: 1,
		});
		expect(
			(
				db.prepare("SELECT cursor_at FROM manager_projects WHERE owner_user_id = ?").get(U) as {
					cursor_at: string;
				}
			).cursor_at,
		).toBe("2026-12-21T10:00:00.000Z");
	});

	it("schema: the new columns' defaults, manager_projects cascades with its project, the confirmation goes by index", () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p-p1-d', ?, 'd', 'c-d', 'h')",
		).run(U);
		expect(db.prepare("SELECT kind FROM projects WHERE project_id = 'p-p1-d'").get()).toEqual({
			kind: "project",
		});
		expect(
			db
				.prepare(
					"SELECT profile, context_epoch FROM acp_agents WHERE name = 'dev' AND owner_user_id = ?",
				)
				.get(U),
		).toEqual({
			profile: "developer",
			context_epoch: 0,
		});
		expect(db.prepare("SELECT home_screen FROM users WHERE id = ?").get(U)).toEqual({
			home_screen: "overview",
		});
		db.prepare("INSERT INTO manager_projects (owner_user_id, project_id) VALUES (?, 'p-p1-d')").run(
			U,
		);
		db.prepare("DELETE FROM projects WHERE project_id = 'p-p1-d'").run();
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM manager_projects WHERE project_id = 'p-p1-d'").get(),
		).toEqual({ n: 0 });
		const plan = db
			.prepare(
				"EXPLAIN QUERY PLAN UPDATE manager_projects SET cursor = pending_cursor WHERE owner_user_id = ? AND pending_message_id = ? AND pending_attempt = ?",
			)
			.all(U, 1, 1) as Array<{ detail: string }>;
		expect(plan.map((p) => p.detail).join(" | ")).toMatch(
			/USING INDEX idx_manager_projects_pending/,
		);
	});
});

describe("8B · deny by default [#1080]", () => {
	// The owner's personal space, with its Manager (PR 3 brings the route that
	// creates both; until then, by SQL), and another user's agent for S6.
	const SPACE = "p-space";
	const SP = "SENTP";
	const OTHER = "u-other";
	const S: Record<string, string> = {};
	const space = (): Target => ({
		pid: SPACE,
		sentinel: SP,
		ids: {
			conversations: S.conversation,
			messages: S.message,
			knowledge: S.knowledge,
			tasks: "999999",
		},
		agent: "manager",
		secret: `${SP}_TOKEN`,
	});
	const call = async (
		method: string,
		path: string,
		{ body, agent, user = OWNER }: { body?: unknown; agent?: string; user?: string } = {},
	) => {
		const res = await fetch(base + path, {
			method,
			headers: {
				"content-type": "application/json",
				"x-st-upload": "1",
				...(agent ? { authorization: `Bearer ${tokenOf(agent, path)}` } : { "x-test-user": user }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const text = await res.text();
		let error: unknown;
		try {
			error = (JSON.parse(text) as { error?: unknown }).error;
		} catch {}
		return { status: res.status, error, text };
	};

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, kind) VALUES (?, ?, 'Personal', 'c-space', 'h', 'personal')",
		).run(SPACE, OWNER);
		const sid = "e8b00000-0000-4000-8000-000000000001";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'manager', 'st-e8bmanager', 'running')",
		).run(sid, OWNER);
		db.prepare(
			"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id, profile) VALUES ('e8b0aaaa-0000-4000-8000-00000000a001', ?, ?, 'manager', 'claude-code', ?, 'manager')",
		).run(sid, OWNER, SPACE);
		await acp.list(OWNER);

		const topic = await ownerCall("POST", "/api/acp/conversations", {
			projectId: SPACE,
			title: `${SP} conversación`,
			clientRequestId: "c0000000-0000-4000-8000-0000000e8b02",
		});
		S.conversation = String(topic.id ?? topic.conversation?.id);
		const msg = await ownerCall("POST", "/api/acp/messages", {
			to: "manager",
			body: `${SP} lo que la persona le dijo al Manager`,
			conversationId: S.conversation,
		});
		S.message = String(msg.id ?? msg.message?.id);
		const kn = await ownerCall("POST", "/api/acp/knowledge", {
			projectId: SPACE,
			title: `${SP} idea personal`,
			text: `${SP} texto`,
			category: "decision",
		});
		S.knowledge = String(kn.id ?? kn.entry?.id);

		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'otro', 'x')").run(
			OTHER,
		);
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p-x', ?, 'Proyecto X', 'c-p-x', 'h')",
		).run(OTHER);
		const sidX = "e8b00000-0000-4000-8000-000000000002";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'dev-x', 'st-e8bdevx', 'running')",
		).run(sidX, OTHER);
		agentId["dev-x"] = (await acp.create(sidX, OTHER, "dev-x", { projectId: "p-x" })).agent_id;
	});

	const sweepSpace = async (agent: string, owner: string) => {
		const before = snapshot(SPACE);
		const hits = await sweep(agent, aimAt(space()), space(), owner);
		const after = snapshot(SPACE);
		const leaks = hits.filter((h) => h.leak).map((h) => `${h.route} → ${h.status}`);
		expect(leaks, "responses carrying the personal space's sentinel").toEqual([]);
		for (const t of Object.keys(before))
			expect(after[t], `rows of ${t} in the space`).toBe(before[t]);
	};

	it("S2 sweep: an agent of A against the personal space — no sentinel, no row changed (E9)", async () => {
		// The fixture is real: the person reads it.
		expect((await call("GET", `/api/acp/projects/${SPACE}/conversations`)).text).toContain(SP);
		await sweepSpace("arq-a", OWNER);
	});

	it("S6 sweep: an agent of another user against the personal space (E9)", async () => {
		await sweepSpace("dev-x", OTHER);
	});

	it("D1 personal space: automation read / change / probe → 404 (E3)", async () => {
		const a = `/api/acp/projects/${SPACE}/automation`;
		for (const [m, p, body] of [
			["GET", a, undefined],
			["PATCH", a, { automation: "off" }],
			["PATCH", a, { repo: "o/r" }],
			["POST", `${a}/probe`, undefined],
		] as const)
			expect(await call(m, p, { body }), `${m} ${p}`).toMatchObject({
				status: 404,
				error: "project-not-found",
			});
		// The direct UPDATE of repo aborts: P2 (PR 1).
	});

	it("D2 personal space: POST /tasks and GET /tasks?project= → 404 (E4)", async () => {
		expect(
			await call("POST", "/api/acp/tasks", { body: { projectId: SPACE, title: "tarea" } }),
		).toMatchObject({ status: 404, error: "project-not-found" });
		expect(await call("GET", `/api/acp/tasks?project=${SPACE}`)).toMatchObject({
			status: 404,
			error: "project-not-found",
		});
	});

	it("D3 personal space: rename and archive → 404, change kind aborts (E8)", async () => {
		const row = () => db.prepare("SELECT * FROM projects WHERE project_id = ?").get(SPACE);
		const before = row();
		expect(
			await call("PATCH", `/api/projects/${SPACE}`, { body: { name: "otro nombre" } }),
		).toMatchObject({ status: 404, error: "project-not-found" });
		expect(await call("DELETE", `/api/projects/${SPACE}`)).toMatchObject({
			status: 404,
			error: "project-not-found",
		});
		expect(() =>
			db.prepare("UPDATE projects SET kind = 'project' WHERE project_id = ?").run(SPACE),
		).toThrow(/project-kind-fixed/);
		expect(row()).toEqual(before);
		// The Manager is still in it (archiving would have taken it out).
		expect(
			db
				.prepare(
					"SELECT project_id FROM acp_agents WHERE agent_id = 'e8b0aaaa-0000-4000-8000-00000000a001'",
				)
				.get(),
		).toEqual({ project_id: SPACE });
	});

	it("E14 search: the space's conversations for the person, with «Todos» and scoped to the space; not scoped to A; never for an agent", async () => {
		const q = encodeURIComponent(SP);
		expect((await call("GET", `/api/acp/search?q=${q}`)).text).toContain(SP);
		expect((await call("GET", `/api/acp/search?q=${q}&projectId=${SPACE}`)).text).toContain(SP);
		const inA = await call("GET", `/api/acp/search?q=${q}&projectId=${PA}`);
		expect(inA.status).toBe(200);
		expect(inA.text).not.toContain(SP);
		expect(await call("GET", `/api/acp/search?q=${q}`, { agent: "arq-a" })).toMatchObject({
			status: 403,
			error: "owner-only",
		});
	});

	// ── The route-decision test (SPEC §4.2, AD §2.3; plan §3.2 «la de #1080») ──

	/**
	 * Every route that names a project, and what it does with the personal space.
	 * `open`: the explicit second control, `ownsProjectOrSpace` (or, with `ownSql`, a
	 * read with its own SQL that accepts the space) — the person reaches the space.
	 * `closed`: deny by default — the same 404 as a project that does not exist.
	 * A route that names a project and is not here fails the test: say what it does
	 * with the space (and why, against AD §2.3) before it merges.
	 */
	const DECISIONS: Record<
		string,
		{ space: "open" | "closed"; ownSql?: true; body?: Record<string, unknown> }
	> = {
		// Open (AD §2.3): the Manager's conversations, their files, Metrics, search.
		"GET /api/acp/projects/:pid/conversations": { space: "open" },
		"POST /api/acp/conversations": { space: "open" },
		"POST /api/acp/conversations/read": { space: "open", body: { projectId: SPACE } },
		"DELETE /api/acp/projects/:pid/archive": { space: "open" },
		// Towards the Manager only: the recipient must be in the project.
		"POST /api/acp/messages": {
			space: "open",
			body: { to: "manager", projectId: SPACE, body: "hola" },
		},
		"POST /api/acp/shared": { space: "open" },
		"GET /api/acp/projects/:pid/shared": { space: "open" },
		"GET /api/acp/projects/:pid/shared/facets": { space: "open" },
		"POST /api/acp/projects/:pid/shared/collect": { space: "open" },
		"GET /api/acp/projects/:pid/shared/collect": { space: "open" },
		"POST /api/acp/projects/:pid/shared/delete": { space: "open", body: { ids: [999999] } },
		"POST /api/acp/projects/:pid/shared/restore": { space: "open", body: { ids: [999999] } },
		"POST /api/acp/projects/:pid/shared/purge": { space: "open", body: { ids: [999999] } },
		"GET /api/acp/metrics": { space: "open" },
		"GET /api/acp/search": { space: "open" },
		"GET /api/acp/saved": { space: "open" },
		// projectContext (own SQL, AD §2.3 «Contexto»): the previous Project Chat.
		"GET /api/acp/projects/:pid/feed": { space: "open", ownSql: true },
		// Closed (AD §2.3): no board, no common agents, no secrets, no automation,
		// not renamed nor archived.
		"POST /api/acp/tasks": { space: "closed" },
		"GET /api/acp/tasks": { space: "closed" },
		"GET /api/acp/tasks/summary": { space: "closed" },
		"PATCH /api/acp/agents/:name": { space: "closed", body: { projectId: SPACE } },
		"GET /api/acp/projects/:pid/secrets": { space: "closed" },
		"POST /api/acp/projects/:pid/secrets": { space: "closed" },
		"PUT /api/acp/projects/:pid/secrets/:name": { space: "closed" },
		"DELETE /api/acp/projects/:pid/secrets/:name": { space: "closed" },
		"GET /api/acp/projects/:pid/automation": { space: "closed" },
		"PATCH /api/acp/projects/:pid/automation": { space: "closed", body: { automation: "off" } },
		"POST /api/acp/projects/:pid/automation/probe": { space: "closed" },
		"PATCH /api/projects/:pid": { space: "closed", body: { name: "otro" } },
		"DELETE /api/projects/:pid": { space: "closed" },
		// Knowledge checks the project with its own SQL and accepts the space (AD §2.3,
		// P16): the ideas and decisions of the person's conversations with the Manager.
		"POST /api/acp/knowledge": {
			space: "open",
			ownSql: true,
			body: { projectId: SPACE, title: "idea", text: "texto", category: "decision" },
		},
		// Templates check the project with their own SQL (AD §2.3, k72): not a scope.
		"POST /api/acp/message-templates": {
			space: "closed",
			body: { name: "plantilla del espacio", body: "texto", projectId: SPACE },
		},
		"PATCH /api/acp/message-templates/:id": { space: "closed", body: { projectId: SPACE } },
	};

	it("D5 every route that names a project has a decision for the personal space, the code does what it says, and the opened ones open only for the person", async () => {
		const { ProjectDirectory } = await import("../projects/directory.js");
		const deny = vi.spyOn(acp, "ownsProject");
		const open = vi.spyOn(acp, "ownsProjectOrSpace");
		const dir = vi.spyOn(ProjectDirectory.prototype, "ownsProject");
		const askedFor = (spy: { mock: { calls: unknown[][] } }) =>
			spy.mock.calls.some((c) => c[1] === SPACE);
		// The person's calls never name an agent that exists (`/agents/:name` with a
		// real agent would delete or reconfigure it): only PATCH, which must reach
		// its project check, aims at one.
		const tpl = await ownerCall("POST", "/api/acp/message-templates", {
			name: "plantilla e8b",
			body: "texto",
		});
		const t = {
			...space(),
			agent: "nadie",
			ids: { ...space().ids, "message-templates": String(tpl.id ?? tpl.template?.id) },
		};
		// A project id that does not exist: a write that answers the space differently
		// from it decided something about the space, even through its own SQL with no
		// spied control and no `project-not-found` (the templates were such a route).
		const MISSING = "p-no-existe";
		const withMissing = (v: unknown): unknown =>
			v === undefined ? undefined : JSON.parse(JSON.stringify(v).replaceAll(SPACE, MISSING));
		const routes = allRoutes();
		const undecided: string[] = [];
		const wrong: string[] = [];
		const order = (m: string) => (m === "GET" ? 0 : m === "DELETE" ? 2 : 1);
		try {
			for (const r of [...routes].sort((a, b) => order(a.method) - order(b.method))) {
				const key = `${r.method} ${r.path}`;
				const decision = DECISIONS[key];
				const path =
					key === "PATCH /api/acp/agents/:name" ? "/api/acp/agents/arq-a" : aimAt(t)(r.path);
				const query = `?projectId=${SPACE}&project=${SPACE}&q=sondeo`;
				const body =
					r.method === "GET"
						? undefined
						: (decision?.body ?? {
								projectId: SPACE,
								project: SPACE,
								title: "sondeo",
								name: "sondeo",
								body: "sondeo",
								clientRequestId: "c0000000-0000-4000-8000-0000000e8b03",
							});
				// The missing project before AND after the space: a write that changes the
				// object it names (cancel, delete) makes the first call differ from the
				// rest, so the space counts as different only if it differs from both.
				const asMissing = () =>
					r.method === "GET"
						? null
						: call(r.method, `${path}${query}`.replaceAll(SPACE, MISSING), {
								body: withMissing(body),
							});
				const same = (
					a: { status: number; error: unknown },
					b: { status: number; error: unknown },
				) => a.status === b.status && a.error === b.error;
				const before = await asMissing();
				deny.mockClear();
				open.mockClear();
				dir.mockClear();
				const res = await call(r.method, `${path}${query}`, { body });
				const notFound = res.status === 404 && res.error === "project-not-found";
				const after = await asMissing();
				const differs =
					before !== null && after !== null && !same(before, res) && !same(after, res);
				const touched =
					r.path.includes(":pid") ||
					askedFor(deny) ||
					askedFor(open) ||
					askedFor(dir) ||
					notFound ||
					differs;
				if (!touched) continue;
				if (!decision) {
					undecided.push(`${key} → ${res.status} ${String(res.error)}`);
					continue;
				}
				if (
					decision.space === "open" &&
					(notFound || askedFor(deny) || askedFor(dir) || !(decision.ownSql || askedFor(open)))
				)
					wrong.push(`${key}: decided open, answered ${res.status} ${String(res.error)}`);
				if (decision.space === "closed" && (res.status !== 404 || askedFor(open)))
					wrong.push(`${key}: decided closed, answered ${res.status} ${String(res.error)}`);
			}
			expect(undecided, "routes that name a project with no decision for the space").toEqual([]);
			expect(wrong, "routes whose code does not do what DECISIONS says").toEqual([]);
			const known = new Set(routes.map((r) => `${r.method} ${r.path}`));
			expect(
				Object.keys(DECISIONS).filter((k) => !known.has(k)),
				"decisions for routes that no longer exist",
			).toEqual([]);

			// Only for the person: an agent's call of an opened route never reaches the
			// control that opens the space (what it does instead is the sweep's, S2).
			const run = startRun("arq-a");
			try {
				for (const [key, d] of Object.entries(DECISIONS)) {
					if (d.space !== "open") continue;
					const [method, route] = key.split(" ") as [string, string];
					open.mockClear();
					await call(method, `${aimAt(space())(route)}?projectId=${SPACE}&project=${SPACE}&q=x`, {
						agent: "arq-a",
						body: method === "GET" ? undefined : (d.body ?? { projectId: SPACE }),
					});
					expect(askedFor(open), `${key} reached ownsProjectOrSpace for an agent`).toBe(false);
				}
			} finally {
				db.prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
			}
		} finally {
			deny.mockRestore();
			open.mockRestore();
			dir.mockRestore();
		}
	});
});

describe("8B · personal space and profile [#1081]", () => {
	// The owner's Manager and space are the ones the [#1080] block seeded by SQL
	// (that block runs first); a user of their own (U) creates one through the route.
	const SPACE = "p-space";
	const U = "u-f1";
	let sessionsServer: http.Server;
	let sessionsBase = "";
	const call = async (
		method: string,
		path: string,
		{ body, agent, user = OWNER }: { body?: unknown; agent?: string; user?: string } = {},
		at = base,
	) => {
		const res = await fetch(at + path, {
			method,
			headers: {
				"content-type": "application/json",
				...(agent ? { authorization: `Bearer ${tokenOf(agent, path)}` } : { "x-test-user": user }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const text = await res.text();
		let json: Record<string, unknown> = {};
		try {
			json = JSON.parse(text) as Record<string, unknown>;
		} catch {}
		return { status: res.status, error: json.error, json, text };
	};
	/** A run of the Manager as its claim leaves it: v60's profile guard wants `profile_attempt`. */
	const managerRun = () =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id) VALUES (?, 'owner', 'manager', 'request', '(e8b)', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?)",
				)
				.run(OWNER, SPACE).lastInsertRowid,
		);
	const endRun = (id: number) => db.prepare("DELETE FROM agent_messages WHERE id = ?").run(id);
	const count = (sql: string, ...p: string[]) => (db.prepare(sql).get(...p) as { n: number }).n;
	const messages = () => count("SELECT COUNT(*) AS n FROM agent_messages");
	const createManager = (name: string, extra: Record<string, unknown> = {}) =>
		call(
			"POST",
			"/api/sessions",
			{ user: U, body: { name, acpAgent: { name, profile: "manager", ...extra } } },
			sessionsBase,
		);

	beforeAll(async () => {
		agentId.manager = "e8b0aaaa-0000-4000-8000-00000000a001";
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(U, U);
		// POST /sessions over the real SessionManager and database; no container.
		const { registerSessionRoutes } = await import("../routes/sessions.js");
		const { SessionManager } = await import("../sessionManager.js");
		const router = express.Router();
		const pass = (_q: unknown, _r: unknown, next: () => void) => next();
		registerSessionRoutes(router, {
			sessions: new SessionManager(),
			docker: {
				spawn: async () => undefined,
				kill: async () => undefined,
				getUploadTmpDir: () => os.tmpdir(),
			},
			broadcaster: {},
			limiters: { execIp: pass, fileUploadIp: pass },
			acp,
		} as never);
		const app = express();
		app.use(
			"/api",
			(req, _res, next) => {
				(req as unknown as { userId?: string }).userId = req.header("x-test-user");
				next();
			},
			express.json(),
			router,
		);
		sessionsServer = app.listen(0);
		sessionsBase = `http://127.0.0.1:${(sessionsServer.address() as AddressInfo).port}`;
	});
	afterAll(() => {
		sessionsServer?.close();
	});

	it("8D/#1477 an agent's session (Manager or not) never gets an idle TTL: refused at creation (no route sets one later), nothing created", async () => {
		const u = "u-e8d-idle";
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(u, u);
		const before = count("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", u);
		expect(
			await call(
				"POST",
				"/api/sessions",
				{
					user: u,
					body: {
						name: "manager",
						config: { idleTtlSeconds: 3600 },
						acpAgent: { name: "manager", profile: "manager" },
					},
				},
				sessionsBase,
			),
		).toMatchObject({ status: 400, error: "manager-no-idle-ttl" });
		expect(count("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", u)).toBe(before);
		expect(count("SELECT COUNT(*) AS n FROM acp_agents WHERE owner_user_id = ?", u)).toBe(0);
		// #1477: an ordinary ACP agent is refused too — a turn is no activity for the sweeper.
		expect(
			await call(
				"POST",
				"/api/sessions",
				{
					user: u,
					body: {
						name: "agent",
						config: { idleTtlSeconds: 3600 },
						acpAgent: { name: "agent", profile: "developer" },
					},
				},
				sessionsBase,
			),
		).toMatchObject({ status: 400, error: "manager-no-idle-ttl" });
		expect(count("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", u)).toBe(before);
		// A plain session (no agent) keeps it.
		const dev = await call(
			"POST",
			"/api/sessions",
			{ user: u, body: { name: "dev", config: { idleTtlSeconds: 3600 } } },
			sessionsBase,
		);
		expect(dev.status).toBe(201);
	});

	it("F1 two concurrent creations → one agent, one space; a repeat creates nothing; a projectId is refused (AJ §9.2)", async () => {
		const [a, b] = await Promise.all([createManager("manager"), createManager("manager")]);
		expect([a.status, b.status].sort()).toEqual([200, 201]);
		const [made, again] = a.status === 201 ? [a, b] : [b, a];
		expect(again.json).toMatchObject({ sessionId: made.json.sessionId, replayed: true });
		// Another name, model and effort: ignored, the same session.
		const other = await createManager("otro", { model: "claude-x", effort: "high" });
		expect(other.status).toBe(200);
		expect(other.json).toMatchObject({ sessionId: made.json.sessionId, replayed: true });
		expect(
			db.prepare("SELECT name, profile, project_id FROM acp_agents WHERE owner_user_id = ?").all(U),
		).toEqual([
			{
				name: "manager",
				profile: "manager",
				project_id: expect.any(String),
			},
		]);
		const space = db
			.prepare("SELECT project_id, name, kind FROM projects WHERE owner_user_id = ?")
			.all(U) as Array<{ project_id: string }>;
		expect(space).toEqual([{ project_id: expect.any(String), name: "Manager", kind: "personal" }]);
		expect(count("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", U)).toBe(1);
		expect(await createManager("manager", { projectId: PA })).toMatchObject({
			status: 400,
			error: "manager-no-project",
		});
		expect(
			await call(
				"POST",
				"/api/sessions",
				{ user: U, body: { name: "x", acpAgent: { name: "x", profile: "jefe" } } },
				sessionsBase,
			),
		).toMatchObject({ status: 400 });
		// The person's views: no project more; the Manager with its profile and its space (E13: named).
		expect((await call("GET", "/api/projects", { user: U })).json.projects).toEqual([]);
		const agents = (await call("GET", "/api/acp/agents", { user: U })).json as unknown as Array<
			Record<string, unknown>
		>;
		expect(agents.map((x) => [x.name, x.profile, x.projectId])).toEqual([
			["manager", "manager", space[0].project_id],
		]);
		expect((await acp.projectContext(U, space[0].project_id))?.name).toBe("Manager");
	});

	it("E2 archiving every common project leaves the space intact", async () => {
		const p = await call("POST", "/api/projects", {
			user: U,
			body: { name: "Común", clientRequestId: "c0000000-0000-4000-8000-0000000e2001" },
		});
		expect(p.status).toBe(201);
		const before = db
			.prepare("SELECT * FROM projects WHERE owner_user_id = ? AND kind = 'personal'")
			.get(U);
		expect((await call("DELETE", `/api/projects/${p.json.projectId}`, { user: U })).status).toBe(
			204,
		);
		expect(
			db.prepare("SELECT * FROM projects WHERE owner_user_id = ? AND kind = 'personal'").get(U),
		).toEqual(before);
		expect(db.prepare("SELECT project_id FROM acp_agents WHERE owner_user_id = ?").get(U)).toEqual({
			project_id: (before as { project_id: string }).project_id,
		});
	});

	it("E5 create or move a common agent into the space → refused by route (by SQL: P2)", async () => {
		const space = (
			db
				.prepare("SELECT project_id FROM projects WHERE owner_user_id = ? AND kind = 'personal'")
				.get(U) as { project_id: string }
		).project_id;
		expect(
			await call(
				"POST",
				"/api/sessions",
				{ user: U, body: { name: "dev", acpAgent: { name: "dev", projectId: space } } },
				sessionsBase,
			),
		).toMatchObject({ status: 404, error: "project-not-found" });
		expect(
			await call("PATCH", "/api/acp/agents/arq-a", { body: { projectId: SPACE } }),
		).toMatchObject({ status: 404, error: "project-not-found" });
		// …nor does the Manager leave it.
		for (const projectId of [PA, null])
			expect(await call("PATCH", "/api/acp/agents/manager", { body: { projectId } })).toMatchObject(
				{ status: 409, error: "manager-project-fixed" },
			);
		// …nor gets the Claude account's connectors (#1705).
		expect(
			await call("PATCH", "/api/acp/agents/manager", { body: { accountConnectors: true } }),
		).toMatchObject({ status: 409, error: "manager-connectors-off" });
	});

	it("E7a/E7b GET /projects omits the space, and with it 50 common projects fit; the 51st fails as today", async () => {
		const live = count(
			"SELECT COUNT(*) AS n FROM projects WHERE owner_user_id = ? AND archived_at IS NULL AND kind = 'project'",
			U,
		);
		for (let i = live; i < 50; i++) {
			const r = await call("POST", "/api/projects", {
				user: U,
				body: {
					name: `P${i}`,
					clientRequestId: `c0000000-0000-4000-8000-0000000e7${String(i).padStart(3, "0")}`,
				},
			});
			expect(r.status, `project ${i + 1}`).toBe(201);
		}
		const list = await call("GET", "/api/projects", { user: U });
		expect((list.json.projects as unknown[]).length).toBe(50);
		expect(list.json.can).toEqual({ createProject: { allowed: false, reason: "project-limit" } });
		expect(list.text).not.toContain("personal");
		expect(
			await call("POST", "/api/projects", {
				user: U,
				body: { name: "P51", clientRequestId: "c0000000-0000-4000-8000-0000000e7999" },
			}),
		).toMatchObject({ status: 409, error: "project-limit" });
	});

	it("E7c GET /agents gives projectId null for the Manager to another agent", async () => {
		const r = await call("GET", "/api/acp/agents", { agent: "arq-a" });
		const rows = r.json as unknown as Array<Record<string, unknown>>;
		expect(rows.find((x) => x.name === "manager")).toEqual({ name: "manager", projectId: null });
		expect(r.text).not.toContain(SPACE);
	});

	it("E12 the space never enters the GitHub reader round, nor Pendientes as unreadable", async () => {
		// Data that no route writes today (8D's waits), so the round's own filter is what holds.
		db.prepare(
			"INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, state, expires_at) VALUES (?, ?, 'e8b0aaaa-0000-4000-8000-00000000a001', 'manager', 'pr-checks', '1', 'open', '2099-01-01T00:00:00.000Z')",
		).run(OWNER, SPACE);
		db.prepare("UPDATE projects SET read_state = 'unreadable' WHERE project_id = ?").run(SPACE);
		try {
			const { WaitReader, ExternalWaits } = await import("./externalWaits.js");
			const fetchSpy = vi.fn(async () => new Response("{}", { status: 500 }));
			await new WaitReader(acp, fetchSpy as never).tick();
			expect(fetchSpy).not.toHaveBeenCalled();
			const inbox = await new ExternalWaits(acp).inbox(OWNER);
			expect(JSON.stringify(inbox)).not.toContain(SPACE);
		} finally {
			db.prepare("DELETE FROM external_waits WHERE project_id = ?").run(SPACE);
			db.prepare("UPDATE projects SET read_state = NULL WHERE project_id = ?").run(SPACE);
		}
	});

	it("D4 the space is not a message-template scope", async () => {
		expect(
			await call("POST", "/api/acp/message-templates", {
				body: { name: "del espacio", body: "texto", projectId: SPACE },
			}),
		).toMatchObject({ status: 404, error: "project-not-found" });
	});

	it("N1 Manager reads secret names or values → 404 by profile, before any other check", async () => {
		// No run (else 409 execution-ended) and a bad `only` (else 400): the profile answers first.
		for (const path of [
			"/api/acp/secrets",
			"/api/acp/secrets/values",
			"/api/acp/secrets/values?only=a,b!",
		])
			expect(await call("GET", path, { agent: "manager" }), path).toMatchObject({
				status: 404,
				error: "no-project",
			});
		const run = managerRun();
		try {
			for (const path of ["/api/acp/secrets", "/api/acp/secrets/values"]) {
				const r = await call("GET", path, { agent: "manager" });
				expect(r, path).toMatchObject({ status: 404, error: "no-project" });
				expect(r.text).not.toContain(SENT);
			}
		} finally {
			endRun(run);
		}
	});

	it("N1b the space's secrets administration → 404", async () => {
		expect(await call("GET", `/api/acp/projects/${SPACE}/secrets`)).toMatchObject({
			status: 404,
			error: "project-not-found",
		});
		expect(
			await call("POST", `/api/acp/projects/${SPACE}/secrets`, {
				body: { name: "X_TOKEN", value: "v" },
			}),
		).toMatchObject({ status: 404, error: "project-not-found" });
	});

	// 8C (spec-8c §7 N2) opened the Manager's send, narrowly: only from a turn
	// whose root is a message of the person in a conversation. A turn Shared
	// Terminal started (a digest, a reminder) or one outside any conversation
	// sends nothing, whoever it names — before the recipient is even looked at.
	// The rest of the new rule is in manager8c.sqlite.test.ts.
	it("N2 (8C) the Manager sends from a turn whose root is not the person's message in a conversation → 403 manager-no-request, no row", async () => {
		const fromSystem = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id) VALUES (?, 'system', 'manager', 'request', '[Resumen programado]', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?)",
				)
				.run(OWNER, SPACE).lastInsertRowid,
		);
		try {
			const n = messages();
			for (const to of ["arq-a", "dev-b", "dev-x", "manager"])
				for (const notice of [false, true])
					expect(
						await call("POST", "/api/acp/messages", {
							agent: "manager",
							body: { to, body: "resumen", notice },
						}),
						`${to} notice=${notice}`,
					).toMatchObject({ status: 403, error: "manager-no-request" });
			expect(messages()).toBe(n);
		} finally {
			endRun(fromSystem);
		}
		// The person's message outside any conversation (the old direct chat): the same.
		const run = managerRun();
		try {
			const n = messages();
			expect(
				await call("POST", "/api/acp/messages", {
					agent: "manager",
					body: { to: "arq-a", body: "resumen" },
				}),
			).toMatchObject({ status: 403, error: "manager-no-request" });
			expect(messages()).toBe(n);
		} finally {
			endRun(run);
		}
	});

	it("N5 an agent of A sends to the Manager, with and without conversation or work → 403 (AJ §9.3), no row, no claim", async () => {
		const run = startRun("arq-a");
		try {
			const n = messages();
			for (const extra of [{}, { notice: true }, { work: "w-e8b" }, { projectId: SPACE }])
				expect(
					await call("POST", "/api/acp/messages", {
						agent: "arq-a",
						body: { to: "manager", body: "resumime el Proyecto B", ...extra },
					}),
					JSON.stringify(extra),
				).toMatchObject({ status: 403, error: "manager-owner-only" });
			expect(messages()).toBe(n);
		} finally {
			db.prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
		}
	});

	it("N5b the person writes to the Manager in a conversation of the space → 201", async () => {
		const topic = await ownerCall("POST", "/api/acp/conversations", {
			projectId: SPACE,
			title: "una conversación",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8b51",
		});
		const r = await call("POST", "/api/acp/messages", {
			body: {
				to: "manager",
				body: "¿qué cambió?",
				conversationId: topic.id ?? topic.conversation?.id,
			},
		});
		expect(r.status).toBe(201);
		// Only the Manager is in the space: no other agent can be addressed there.
		expect(
			await call("POST", "/api/acp/messages", {
				body: { to: "arq-a", body: "hola", projectId: SPACE },
			}),
		).toMatchObject({ status: 400, error: "not-in-project" });
	});

	it("SF-22 no claim of the Manager carries a message not from the person", async () => {
		const row = () =>
			db
				.prepare("SELECT * FROM acp_agents WHERE agent_id = 'e8b0aaaa-0000-4000-8000-00000000a001'")
				.get() as never;
		const from: string[] = [];
		for (let slot = 1; slot <= 5; slot++) {
			const m = await acp.claim(row(), 1);
			if (!m) break;
			from.push(m.from_id);
			db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(m.id);
		}
		expect(from.length).toBeGreaterThan(0);
		expect(new Set(from)).toEqual(new Set(["owner"]));
	});

	it("E7d the space's shared-file quota is its own: filling it leaves A's untouched, and the other way round", async () => {
		// The harness store's quota (beforeAll): 10 MiB per owner and project.
		const Q = 10 * 1024 * 1024;
		const used = (pid: string | null) =>
			(
				db
					.prepare(
						"SELECT COALESCE(SUM(size), 0) AS n FROM shared_files WHERE owner_user_id = ? AND project_id IS ? AND deleted_at IS NULL",
					)
					.get(OWNER, pid) as { n: number }
			).n;
		// The person's upload, as the composer sends it (multipart, X-ST-Upload).
		const share = async (projectId: string, bytes: number) => {
			const form = new FormData();
			form.append("file", new Blob([Buffer.alloc(bytes, 7)]), "e7d.zip");
			const res = await fetch(`${base}/api/acp/shared?projectId=${projectId}`, {
				method: "POST",
				headers: { "x-test-user": OWNER, "x-st-upload": "1" },
				body: form,
			});
			return { status: res.status, json: (await res.json()) as Record<string, unknown> };
		};
		const made: number[] = [];
		const ok = async (projectId: string, bytes: number) => {
			const r = await share(projectId, bytes);
			expect(r, `${projectId} +${bytes}`).toMatchObject({ status: 201, json: { projectId } });
			made.push(r.json.id as number);
		};
		const full = async (projectId: string) =>
			expect(await share(projectId, 1), `${projectId} full`).toMatchObject({
				status: 413,
				json: { error: "quota-exceeded", quotaBytes: Q, usedBytes: Q, bytes: 1 },
			});
		const direct = used(null);
		try {
			// The space filled to the byte: its next byte is refused, A still takes all of its own.
			await ok(SPACE, Q - used(SPACE));
			await full(SPACE);
			const a0 = used(PA);
			await ok(PA, Q - a0);
			await full(PA);
			// …and the other way round: with A full, the freed space takes its whole quota again.
			db.prepare(
				"UPDATE shared_files SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NULL",
			).run(OWNER, SPACE);
			expect(used(SPACE)).toBe(0);
			await ok(SPACE, Q);
			await full(SPACE);
			await full(PA);
			expect([used(SPACE), used(PA), used(null)]).toEqual([Q, Q, direct]);
		} finally {
			db.prepare(`DELETE FROM shared_files WHERE owner_user_id = ? AND project_id IN (?, ?)`).run(
				OWNER,
				SPACE,
				PA,
			);
		}
		expect(made).toHaveLength(3);
	});

	it("E11 a Manager turn counts in Metrics' total, and the space's filter is the person's only", async () => {
		const metrics = (q: string, who: { agent?: string; user?: string } = {}) =>
			call("GET", `/api/acp/metrics?window=24h${q}`, who);
		type Row = { agent: string; finished: number; tokens: Record<string, { sum: number }> };
		const of = (r: { json: Record<string, unknown> }, name: string) =>
			(r.json.agents as Row[]).find((a) => a.agent === name);
		const before = of(await metrics(""), "manager");
		expect(before, "the Manager is in the total before any turn").toBeDefined();
		// One finished turn of the Manager in its space, with the usage its runner reports.
		const usage = JSON.stringify([
			{
				quota: {
					model_usage: [
						{
							model: "claude-sonnet-5-5",
							token_count: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 300 },
						},
					],
				},
			},
		]);
		const id = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, finished_at, slot, project_id, usage_json) VALUES (?, 'owner', 'manager', 'request', '(e11)', 'done', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 seconds'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?, ?)",
				)
				.run(OWNER, SPACE, usage).lastInsertRowid,
		);
		try {
			const total = await metrics("");
			expect(total.status).toBe(200);
			const after = of(total, "manager") as Row;
			expect(after.finished).toBe((before as Row).finished + 1);
			for (const [k, v] of [
				["input", 1000],
				["output", 200],
				["cacheRead", 300],
			] as const)
				expect(after.tokens[k]?.sum, k).toBe(((before as Row).tokens[k]?.sum ?? 0) + v);
			// Filtered by the space: only the Manager, with the same figures as in the total.
			const space = await metrics(`&project=${SPACE}`);
			expect(space.status).toBe(200);
			expect((space.json.agents as Row[]).map((a) => a.agent)).toEqual(["manager"]);
			expect(of(space, "manager")).toEqual(after);
			// A's filter does not carry it.
			expect(of(await metrics(`&project=${PA}`), "manager")).toBeUndefined();
			// Another person's space is not this person's filter.
			const foreign = (
				db
					.prepare("SELECT project_id FROM projects WHERE owner_user_id = ? AND kind = 'personal'")
					.get(U) as { project_id: string }
			).project_id;
			expect(await metrics(`&project=${foreign}`)).toMatchObject({
				status: 404,
				error: "project-not-found",
			});
			// No agent reads Metrics, the space's filter included (L7).
			const run = managerRun();
			try {
				for (const agent of ["manager", "arq-a"])
					for (const q of ["", `&project=${SPACE}`])
						expect(await metrics(q, { agent }), `${agent} ${q}`).toMatchObject({
							status: 403,
							error: "owner-only",
						});
			} finally {
				endRun(run);
			}
		} finally {
			db.prepare("DELETE FROM agent_messages WHERE id = ?").run(id);
		}
	});

	it("SF-21 the Manager's ST_TOKEN (runner or session key) does not open /ws/acp, however it is sent", async () => {
		// The production entry: the real upgrade filter, connection handler and hub.
		const auth = await import("../auth.js");
		const jwt = (await import("jsonwebtoken")).default;
		const { WebSocket, WebSocketServer } = await import("ws");
		const { AcpWsHub } = await import("./ws.js");
		const { createWsUpgradeHandler } = await import("../wsUpgrade.js");
		const { handleWsConnection } = await import("../wsHandler.js");
		const { createPortDispatcher } = await import("../portDispatcher.js");
		const { createWsUpgradeRateLimiter } = await import("../wsUpgradeRateLimit.js");
		const ORIGIN = "https://app.test";
		const secret = "e8b-sf21-test-secret-not-for-production-0000";
		const hadSecret = process.env.JWT_SECRET;
		process.env.JWT_SECRET = secret;
		auth.__resetJwtSecretForTests();
		auth.validateJwtSecret();
		const hub = new AcpWsHub(acp);
		const wss = new WebSocketServer({ noServer: true });
		const wsServer = http.createServer((_q, r) => {
			r.statusCode = 404;
			r.end();
		});
		wsServer.on(
			"upgrade",
			createWsUpgradeHandler({
				wss,
				portDispatcher: createPortDispatcher({
					baseDomain: undefined,
					corsOrigins: [ORIGIN],
					nodeEnv: "test",
				}),
				dispatcherWsUpgradeLimiter: createWsUpgradeRateLimiter({ windowMs: 60_000, max: 60 }),
				trustProxyValue: undefined,
				corsOrigins: [ORIGIN],
				nodeEnv: "test",
			}),
		);
		wss.on("connection", (sock, req) =>
			handleWsConnection(sock, req, {} as never, {} as never, {} as never, undefined, hub),
		);
		await new Promise<void>((r) => wsServer.listen(0, "127.0.0.1", () => r()));
		const port = (wsServer.address() as AddressInfo).port;
		const open = (p: string, headers: Record<string, string>) =>
			new Promise<{
				frames: Array<Record<string, unknown>>;
				close: { code: number; reason: string };
			}>((resolve) => {
				const frames: Array<Record<string, unknown>> = [];
				const c = new WebSocket(`ws://127.0.0.1:${port}${p}`, {
					headers: { origin: ORIGIN, ...headers },
				});
				c.on("message", (d) => {
					frames.push(JSON.parse(d.toString()));
					// The positive control's hello: it was served, so close it here.
					if (frames.at(-1)?.type === "hello") c.close();
				});
				c.on("error", () => {});
				c.on("unexpected-response", (_q, res) => {
					res.resume();
					resolve({ frames, close: { code: res.statusCode ?? 0, reason: "http" } });
				});
				c.on("close", (code, reason) =>
					resolve({ frames, close: { code, reason: String(reason) } }),
				);
			});
		try {
			// Positive control: the person's cookie is served by the hub.
			const owner = await open("/ws/acp", {
				cookie: `st_token=${jwt.sign({ sub: OWNER, tv: 0 }, secret)}`,
			});
			expect(owner.frames).toEqual([{ type: "hello" }]);
			const manager = agentId.manager;
			for (const token of [acp.tokenFor(manager), acp.tokenFor(manager, "c:")])
				for (const [p, headers] of [
					["/ws/acp", { authorization: `Bearer ${token}` }],
					["/ws/acp", { cookie: `st_token=${token}` }],
					[`/ws/acp?token=${token}`, {}],
					["/ws/acp", { cookie: `st_token=${token}`, authorization: `Bearer ${token}` }],
				] as const) {
					const r = await open(p, headers);
					expect(r, `${p} ${Object.keys(headers)}`).toEqual({
						frames: [{ type: "error", message: "Unauthorized" }],
						close: { code: 1008, reason: "Unauthorized" },
					});
				}
			expect(hub.connections).toBe(0);
		} finally {
			await new Promise<void>((r) => wsServer.close(() => r()));
			wss.close();
			if (hadSecret === undefined) delete process.env.JWT_SECRET;
			else process.env.JWT_SECRET = hadSecret;
			auth.__resetJwtSecretForTests();
		}
	});
});

describe("8B · authorized reads, marker and revocation [#1082]", () => {
	// The owner's Manager and space are the [#1080] block's (seeded by SQL; that
	// block runs first). A is authorised, B never, C authorised and then removed.
	const SPACE = "p-space";
	const PC = "p-c";
	const SA = "SENTA";
	const SC = "SENTC";
	// A UUID: the project routes (archive) take only directory ids.
	const PD = "d0000000-0000-4000-8000-0000000e8c0d";
	const A: Record<string, string> = {};
	const C: Record<string, string> = {};
	const call = async (
		method: string,
		path: string,
		{
			body,
			agent,
			key,
			user = OWNER,
		}: { body?: unknown; agent?: string; key?: string | null; user?: string } = {},
	) => {
		const token = agent
			? key === undefined
				? tokenOf(agent, path)
				: acp.tokenFor(agentId[agent], key)
			: null;
		const res = await fetch(base + path, {
			method,
			headers: {
				"content-type": "application/json",
				...(token ? { authorization: `Bearer ${token}` } : { "x-test-user": user }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const text = await res.text();
		let json: Record<string, unknown> = {};
		try {
			json = JSON.parse(text) as Record<string, unknown>;
		} catch {}
		return { status: res.status, error: json.error, json, text, headers: res.headers };
	};
	const asManager = (path: string, key?: string) => call("GET", path, { agent: "manager", key });
	const setList = (projectIds: unknown) =>
		call("PUT", "/api/acp/manager/projects", { body: { projectIds } });
	const row = (pid: string) =>
		db
			.prepare("SELECT * FROM manager_projects WHERE owner_user_id = ? AND project_id = ?")
			.get(OWNER, pid) as Record<string, unknown> | undefined;
	/** A turn of the Manager as its claim leaves it (v60's profile guard wants `profile_attempt`). */
	const managerRun = (conversation: string | null = null) =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id, conversation_id) VALUES (?, 'owner', 'manager', 'request', '(e8b)', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?, ?)",
				)
				.run(OWNER, SPACE, conversation).lastInsertRowid,
		);
	const deliver = (id: number) =>
		db
			.prepare(
				"UPDATE agent_messages SET state = 'done', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
			)
			.run(id);
	const endRun = (id: number) => db.prepare("DELETE FROM agent_messages WHERE id = ?").run(id);
	const changes = (pid: string, q = "since=last", key?: string) =>
		asManager(`/api/acp/changes?project=${encodeURIComponent(pid)}&${q}`, key);
	/** A board event straight into the history, as a trigger would write it. */
	const event = (task: string, actor: string, kind: string, data: unknown = {}) =>
		db
			.prepare(
				"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data) VALUES (?, ?, ?, ?, ?)",
			)
			.run(OWNER, Number(task), actor, kind, JSON.stringify(data));
	const confirmed = async (pid: string) => {
		const run = managerRun();
		const r = await changes(pid);
		deliver(run);
		endRun(run);
		return r;
	};
	const linesOf = (r: { json: Record<string, unknown> }) =>
		(r.json.lines ?? []) as Array<Record<string, unknown>>;

	beforeAll(async () => {
		// A's content, each string with A's sentinel.
		const topic = await ownerCall("POST", "/api/acp/conversations", {
			projectId: PA,
			title: `${SA} tema`,
			clientRequestId: "c0000000-0000-4000-8000-0000000e8c01",
		});
		A.conversation = String(topic.id ?? topic.conversation?.id);
		const msg = await ownerCall("POST", "/api/acp/messages", {
			to: "arq-a",
			body: `${SA} cuerpo del pedido`,
			conversationId: A.conversation,
		});
		A.message = String(msg.id ?? msg.message?.id);
		const direct = await ownerCall("POST", "/api/acp/messages", {
			to: "arq-a",
			body: `${SA} mensaje directo`,
		});
		A.direct = String(direct.id ?? direct.message?.id);
		const task = await ownerCall("POST", "/api/acp/tasks", { projectId: PA, title: `${SA} tarea` });
		A.task = String(task.id ?? task.task?.id);
		const kn = await ownerCall("POST", "/api/acp/knowledge", {
			projectId: PA,
			title: `${SA} decisión`,
			text: `${SA} texto`,
			category: "decision",
		});
		A.knowledge = String(kn.id ?? kn.entry?.id);
		// C: authorised, then removed (S5 / RV).
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Proyecto p-c', 'c-p-c', 'h')",
		).run(PC, OWNER);
		const ct = await ownerCall("POST", "/api/acp/conversations", {
			projectId: PC,
			title: `${SC} tema`,
			clientRequestId: "c0000000-0000-4000-8000-0000000e8c02",
		});
		C.conversation = String(ct.id ?? ct.conversation?.id);
		const ctask = await ownerCall("POST", "/api/acp/tasks", {
			projectId: PC,
			title: `${SC} tarea`,
		});
		C.task = String(ctask.id ?? ctask.task?.id);
		const ck = await ownerCall("POST", "/api/acp/knowledge", {
			projectId: PC,
			title: `${SC} decisión`,
			text: `${SC} texto`,
			category: "decision",
		});
		C.knowledge = String(ck.id ?? ck.entry?.id);
		C.message = "999999";
	});
	const targetA = (): Target => ({
		pid: PA,
		sentinel: SA,
		ids: {
			conversations: A.conversation,
			messages: A.message,
			tasks: A.task,
			knowledge: A.knowledge,
		},
		agent: "arq-a",
		secret: "NOPE",
	});
	const targetC = (): Target => ({
		pid: PC,
		sentinel: SC,
		ids: {
			conversations: C.conversation,
			messages: C.message,
			tasks: C.task,
			knowledge: C.knowledge,
		},
		agent: "nadie",
		secret: "NOPE",
	});

	it("N7 the person's Manager routes with an agent token → 403 owner-only; no Manager → 404; a bad body → 400", async () => {
		for (const agent of ["manager", "arq-a"]) {
			expect(await call("GET", "/api/acp/manager", { agent }), agent).toMatchObject({
				status: 403,
				error: "owner-only",
			});
			expect(
				await call("PUT", "/api/acp/manager/projects", { agent, body: { projectIds: [PA] } }),
				agent,
			).toMatchObject({ status: 403, error: "owner-only" });
		}
		expect(await call("GET", "/api/acp/manager", { user: "u-other" })).toMatchObject({
			status: 404,
			error: "no-manager",
		});
		expect(
			await call("PUT", "/api/acp/manager/projects", {
				user: "u-other",
				body: { projectIds: ["p-x"] },
			}),
		).toMatchObject({ status: 404, error: "no-manager" });
		for (const bad of ["p-a", [1], [""], null, { a: 1 }])
			expect(await setList(bad), JSON.stringify(bad)).toMatchObject({
				status: 400,
				error: "bad-projects",
			});
	});

	it("GET /manager and PUT /manager/projects (AJ §9.3); RV8 a change publishes { type: agents }", async () => {
		const seen: string[] = [];
		const off = acp.onEvent((owner, ev) => owner === OWNER && seen.push(ev.type));
		try {
			const r = await setList([PA]);
			expect(r).toMatchObject({ status: 200 });
			expect(r.json.projects).toEqual([
				{ projectId: PA, name: `Proyecto ${PA}`, mode: 0, canSend: false },
			]);
		} finally {
			off();
		}
		expect(seen).toContain("agents");
		const m = await call("GET", "/api/acp/manager");
		expect(m.json).toEqual({
			name: "manager",
			// No profile saved yet: its defaults (8B.1-a, spec-8b1a §1).
			displayName: "Manager",
			hue: 341,
			sessionId: expect.any(String),
			spaceId: SPACE,
			projects: [{ projectId: PA, name: `Proyecto ${PA}`, mode: 0, canSend: false }],
			contextEpoch: 0,
			nativeMemory: true,
		});
	});

	it("8B.1-a profile: an agent's ST_TOKEN — the Manager's too — gets 403 on both routes, and nothing is written", async () => {
		const count = () =>
			(db.prepare("SELECT COUNT(*) AS n FROM manager_profile").get() as { n: number }).n;
		const before = count();
		for (const agent of ["manager", "arq-a"])
			for (const key of [undefined, "c:", "w:x"]) {
				const label = `${agent} ${key ?? "session"}`;
				expect(await call("GET", "/api/acp/manager/profile", { agent, key }), label).toMatchObject({
					status: 403,
					error: "owner-only",
				});
				expect(
					await call("PUT", "/api/acp/manager/profile", {
						agent,
						key,
						body: { displayName: "Intruso" },
					}),
					label,
				).toMatchObject({ status: 403, error: "owner-only" });
			}
		// The runner's own token reaches only the runner routes.
		expect(
			await call("PUT", "/api/acp/manager/profile", {
				agent: "manager",
				key: null,
				body: { displayName: "Intruso" },
			}),
		).toMatchObject({ status: 403, error: "session-credential-required" });
		expect(count()).toBe(before);
	});

	it("8B.1-a profile: defaults without a row; PUT saves per field, validates whole, answers the profile; GET /manager carries name and hue", async () => {
		const get = () => call("GET", "/api/acp/manager/profile");
		const put = (body: unknown) => call("PUT", "/api/acp/manager/profile", { body });
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		const d = await get();
		expect(d.status).toBe(200);
		expect(d.headers.get("cache-control")).toBe("no-store");
		expect(d.json).toEqual({
			displayName: "Manager",
			hue: 341,
			style: "directo",
			detail: "normal",
			initiative: "sugiere",
			instructions: "",
			timezone: "UTC",
			proactive: false,
			proactiveAt: null,
			digestOn: false,
			digestTime: "08:00",
			digestDays: [1, 2, 3, 4, 5, 6, 7],
			digestCover: "",
			quietFrom: "22:00",
			quietTo: "08:00",
			updatedAt: null,
		});
		const seen: string[] = [];
		const off = acp.onEvent((owner, ev) => owner === OWNER && seen.push(ev.type));
		let saved: Record<string, unknown>;
		try {
			const r = await put({ displayName: " Ada ", hue: 200 });
			expect(r.status).toBe(200);
			saved = r.json;
		} finally {
			off();
		}
		expect(seen).toContain("agents");
		expect(saved).toEqual({
			...d.json,
			displayName: "Ada",
			hue: 200,
			updatedAt: expect.any(String),
		});
		// Another field later keeps the first ones.
		expect((await put({ timezone: "America/Montevideo", style: "cercano" })).json).toMatchObject({
			displayName: "Ada",
			hue: 200,
			style: "cercano",
			timezone: "America/Montevideo",
		});
		expect((await call("GET", "/api/acp/manager")).json).toMatchObject({
			name: "manager",
			displayName: "Ada",
			hue: 200,
		});
		// Refused: nothing of the body is written, even its valid fields.
		const cases: Array<[unknown, string]> = [
			[{ displayName: "Arq A" }, "display-name-taken"],
			[{ displayName: "Shared-Terminal" }, "display-name-reserved"],
			[{ displayName: "a\nb" }, "bad-display-name"],
			[{ displayName: "x".repeat(33) }, "bad-display-name"],
			[{ hue: 10, detail: "largo" }, "bad-detail"],
			[{ instructions: "x".repeat(1501) }, "bad-instructions"],
			[{ timezone: "+03:00" }, "bad-timezone"],
			[{}, "bad-profile"],
			[{ updatedAt: "x" }, "bad-profile"],
		];
		for (const [body, error] of cases)
			expect(await put(body), JSON.stringify(body)).toMatchObject({ status: 400, error });
		// The one it collides with, for the interface's text (ux-8b1a-detalle §1.4).
		expect((await put({ displayName: "Arq A" })).json).toEqual({
			error: "display-name-taken",
			agent: "arq-a",
		});
		expect((await get()).json).toMatchObject({ displayName: "Ada", hue: 200, detail: "normal" });
		// The person's profile, not another's: a second user sees its defaults.
		expect((await call("GET", "/api/acp/manager/profile", { user: "u-other" })).json).toMatchObject(
			{ displayName: "Manager", updatedAt: null },
		);
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
	});

	it("8D profile: the switch, the digest rule and the quiet hours save per field; the digest never lands in the window, not even by two saves at once", async () => {
		const get = () => call("GET", "/api/acp/manager/profile");
		const put = (body: unknown) => call("PUT", "/api/acp/manager/profile", { body });
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		// A first save of «off» is not a change: never turned on, no date.
		expect((await put({ proactive: false })).json).toMatchObject({
			proactive: false,
			proactiveAt: null,
		});
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		// The first save of an 8D field inserts the row with every default.
		const on = (await put({ proactive: true })).json;
		expect(on).toMatchObject({
			displayName: "Manager",
			proactive: true,
			proactiveAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
			digestOn: false,
			quietFrom: "22:00",
		});
		// The date moves only when the switch really changes.
		db.prepare(
			"UPDATE manager_profile SET proactive_at = '2026-12-20T10:00:00.000Z' WHERE owner_user_id = ?",
		).run(OWNER);
		expect((await put({ proactive: true, hue: 10 })).json).toMatchObject({
			proactiveAt: "2026-12-20T10:00:00.000Z",
		});
		expect((await put({ digestCover: "x" })).json).toMatchObject({
			proactiveAt: "2026-12-20T10:00:00.000Z",
		});
		const off = (await put({ proactive: false })).json;
		expect(off.proactiveAt).not.toBe("2026-12-20T10:00:00.000Z");
		expect(off).toMatchObject({ proactive: false });
		// Not patchable: it is the save's.
		expect(await put({ proactiveAt: "2026-01-01T00:00:00.000Z" })).toMatchObject({
			status: 400,
			error: "bad-profile",
		});
		expect((await put({ proactive: true })).json.proactive).toBe(true);
		const r = await put({
			digestOn: true,
			digestTime: "07:30",
			digestDays: [5, 1],
			digestCover: "Lo que me espera",
			quietFrom: "23:00",
			quietTo: "07:00",
		});
		expect(r.status).toBe(200);
		expect(r.json).toMatchObject({
			proactive: true,
			digestOn: true,
			digestTime: "07:30",
			digestDays: [1, 5],
			digestCover: "Lo que me espera",
			quietFrom: "23:00",
			quietTo: "07:00",
		});
		expect(
			db
				.prepare("SELECT digest_days, proactive FROM manager_profile WHERE owner_user_id = ?")
				.get(OWNER),
		).toEqual({ digest_days: "15", proactive: 1 });
		// Judged against what is saved: each refused, nothing written.
		const cases: Array<[unknown, string]> = [
			[{ digestTime: "06:59" }, "digest-in-quiet-hours"],
			[{ quietTo: "08:00" }, "digest-in-quiet-hours"],
			[{ quietFrom: "07:00" }, "bad-quiet-hours"],
			[{ digestOn: false, digestTime: "23:30", digestCover: "x" }, "digest-in-quiet-hours"],
			[{ digestDays: [] }, "bad-digest-days"],
			[{ digestCover: "x".repeat(501) }, "bad-digest-cover"],
			[{ proactive: "sí" }, "bad-proactive"],
		];
		for (const [body, error] of cases)
			expect(await put(body), JSON.stringify(body)).toMatchObject({ status: 400, error });
		// Both moved in one save: fine.
		expect((await put({ digestTime: "09:30", quietTo: "09:00" })).json).toMatchObject({
			digestTime: "09:30",
			quietTo: "09:00",
		});
		expect((await get()).json).toMatchObject({ digestOn: true, digestCover: "Lo que me espera" });
		// Two saves at once, each fine against what the route read: the write's own
		// guard refuses the one that would put the digest in the window.
		expect(await acp.setManagerProfile(OWNER, { quietTo: "10:00" })).toBeNull();
		expect(await acp.setManagerProfile(OWNER, { quietFrom: "09:00" })).toBeNull();
		expect((await get()).json).toMatchObject({
			digestTime: "09:30",
			quietFrom: "23:00",
			quietTo: "09:00",
		});
		// The Manager's own token cannot turn its switch on.
		expect(
			await call("PUT", "/api/acp/manager/profile", {
				agent: "manager",
				body: { proactive: false },
			}),
		).toMatchObject({ status: 403 });
		expect((await get()).json).toMatchObject({ proactive: true });
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
	});

	it("8D digest: one open per person, guaranteed by the base — concurrent reconciliations arm one, a changed rule rewrites it in place, a stale round writes nothing back, off cancels", async () => {
		const { Digests } = await import("./digest.js");
		const digests = new Digests(acp);
		const TZ = "America/Argentina/Buenos_Aires";
		const now = Date.parse("2026-12-24T10:00:00Z");
		const open = () =>
			db
				.prepare(
					"SELECT id, ref, expires_at, agent, project_id, root_id FROM external_waits WHERE owner_user_id = ? AND kind = 'digest' AND state = 'open'",
				)
				.all(OWNER) as Array<{ id: number; ref: string; expires_at: string }>;
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		// Off by default: nothing armed.
		expect(await digests.reconcile(OWNER, now)).toBeNull();
		await acp.setManagerProfile(OWNER, { digestOn: true, timezone: TZ });
		const all = await Promise.all(Array.from({ length: 6 }, () => digests.reconcile(OWNER, now)));
		expect(open()).toEqual([
			{
				id: expect.any(Number),
				ref: `2026-12-24T11:00Z@08:00/1234567/${TZ}`,
				expires_at: "2026-12-31T11:00:00.000Z",
				agent: "manager",
				project_id: SPACE,
				// Its own root (spec-8d §4): it hangs from no message.
				root_id: null,
			},
		]);
		const id = open()[0].id;
		expect(all.map((w) => w?.id)).toEqual(Array(6).fill(id));
		// The base refuses a second open one, whatever writes it.
		expect(() =>
			db
				.prepare(
					"INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, expires_at) VALUES (?, ?, 'otro', 'otro', 'digest', 'x', '2099-01-01T00:00:00.000Z')",
				)
				.run(OWNER, SPACE),
		).toThrow(/UNIQUE/);
		// Overdue with the same rule (a long outage): kept, not pushed to tomorrow.
		await digests.reconcile(OWNER, Date.parse("2026-12-27T10:00:00Z"));
		expect(open()).toMatchObject([{ id, ref: `2026-12-24T11:00Z@08:00/1234567/${TZ}` }]);
		// A changed rule: the same row, the new instant, however many rounds at once.
		const before = await acp.managerProfile(OWNER);
		await acp.setManagerProfile(OWNER, { digestTime: "09:30", digestDays: [1, 2, 3, 4, 5] });
		await Promise.all(Array.from({ length: 4 }, () => digests.reconcile(OWNER, now)));
		expect(open()).toMatchObject([{ id, ref: `2026-12-24T12:30Z@09:30/12345/${TZ}` }]);
		// A round that read the profile before that save writes nothing back.
		const spy = vi.spyOn(acp, "managerProfile").mockResolvedValueOnce(before);
		try {
			await digests.reconcile(OWNER, now);
		} finally {
			spy.mockRestore();
		}
		expect(open()).toMatchObject([{ id, ref: `2026-12-24T12:30Z@09:30/12345/${TZ}` }]);
		// Off: cancelled, and a stale «on» round does not arm it again.
		const on = await acp.managerProfile(OWNER);
		await acp.setManagerProfile(OWNER, { digestOn: false });
		await digests.reconcile(OWNER, now);
		const spy2 = vi.spyOn(acp, "managerProfile").mockResolvedValueOnce(on);
		try {
			expect(await digests.reconcile(OWNER, now)).toBeNull();
		} finally {
			spy2.mockRestore();
		}
		expect(open()).toEqual([]);
		expect(db.prepare("SELECT state, reason FROM external_waits WHERE id = ?").get(id)).toEqual({
			state: "cancelled",
			reason: "cancelled-by-owner",
		});
		db.prepare("DELETE FROM external_waits WHERE owner_user_id = ? AND kind = 'digest'").run(OWNER);
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
	});

	it("L8 changing the list with an archived, personal, foreign, missing project or a name → 404, nothing written", async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, archived_at) VALUES ('p-arch', ?, 'Archivado', 'c-p-arch', 'h', '2026-01-01T00:00:00.000Z')",
		).run(OWNER);
		expect((await setList([PA])).status).toBe(200);
		const before = JSON.stringify(
			db.prepare("SELECT * FROM manager_projects ORDER BY project_id").all(),
		);
		for (const bad of ["p-arch", SPACE, "p-x", "p-no-existe", `Proyecto ${PB}`]) {
			expect(await setList([PA, PB, bad]), bad).toMatchObject({
				status: 404,
				error: "project-not-found",
			});
			expect(
				JSON.stringify(db.prepare("SELECT * FROM manager_projects ORDER BY project_id").all()),
			).toBe(before);
			expect((await asManager(`/api/acp/tasks?project=${bad}`)).status, bad).toBe(404);
		}
	});

	it("L1–L6 each opened read: authorised 200 · unauthorised 404 · revoked 404 — the same 404 as what does not exist (SF-19)", async () => {
		expect((await setList([PA, PC])).status).toBe(200);
		expect((await asManager(`/api/acp/tasks?project=${PC}`)).status).toBe(200);
		expect((await setList([PA])).status).toBe(200);
		// Authorised, by id and by exact name.
		for (const p of [PA, `Proyecto ${PA}`]) {
			const board = await asManager(`/api/acp/tasks?project=${encodeURIComponent(p)}`);
			expect(board.status, p).toBe(200);
			expect(board.text).toContain(SA);
			const kn = await asManager(`/api/acp/knowledge?project=${encodeURIComponent(p)}`);
			expect(kn.status, p).toBe(200);
			expect(kn.text).toContain(SA);
			expect(kn.text).not.toContain(SENT);
			expect((await changes(p, "since=2026-01-01T00:00:00Z")).status, p).toBe(200);
		}
		for (const path of [
			`/api/acp/tasks/${A.task}`,
			`/api/acp/tasks/${A.task}/tree`,
			`/api/acp/knowledge/${A.knowledge}`,
			`/api/acp/messages/${A.message}`,
		]) {
			const r = await asManager(path);
			expect(r.status, path).toBe(200);
			expect(r.text, path).toContain(SA);
		}
		// Unauthorised (B), revoked (C) and missing: one answer each, the same for all three.
		const same = async (paths: string[], status: number, error: string) => {
			const got = await Promise.all(paths.map((p) => asManager(p)));
			for (const [i, r] of got.entries()) {
				expect(r, paths[i]).toMatchObject({ status, error });
				expect(r.text, paths[i]).toBe(got[0].text);
			}
		};
		await same(
			[PB, PC, "p-no-existe"].map((p) => `/api/acp/tasks?project=${p}`),
			404,
			"project-not-found",
		);
		await same(
			[PB, PC, "p-no-existe"].map((p) => `/api/acp/knowledge?project=${p}`),
			404,
			"project-not-found",
		);
		await same(
			[PB, PC, "p-no-existe"].map((p) => `/api/acp/changes?project=${p}&since=last`),
			404,
			"project-not-found",
		);
		await same(
			[B.task, C.task, "999999"].map((id) => `/api/acp/tasks/${id}`),
			404,
			"task-not-found",
		);
		await same(
			[B.task, C.task, "999999"].map((id) => `/api/acp/tasks/${id}/tree`),
			404,
			"task-not-found",
		);
		await same(
			[B.knowledge, C.knowledge, "999999"].map((id) => `/api/acp/knowledge/${id}`),
			404,
			"not-found",
		);
		// SF-11: a direct message is of no topic, even with an authorised agent.
		await same(
			[B.message, A.direct, "999999"].map((id) => `/api/acp/messages/${id}`),
			404,
			"not-found",
		);
		// L6 (ajustes §4.1): itself and the authorised project's agents, whole; nobody else.
		const agents = await asManager("/api/acp/agents");
		const rows = agents.json as unknown as Array<Record<string, unknown>>;
		expect(rows.map((a) => a.name).sort()).toEqual(["arq-a", "manager"]);
		expect(rows.every((a) => Array.isArray(a.runningIn))).toBe(true);
		expect(agents.text).not.toContain(PB);
	});

	it("L1 GET /changes is the Manager's only (403 manager-only), with AJ §9.5's errors", async () => {
		expect(await call("GET", `/api/acp/changes?project=${PA}`, { agent: "arq-a" })).toMatchObject({
			status: 403,
			error: "manager-only",
		});
		expect(await call("GET", `/api/acp/changes?project=${PA}`)).toMatchObject({
			status: 403,
			error: "manager-only",
		});
		for (const q of [
			"since=ayer",
			"since=7d",
			"since=last&until=2026-12-01T00:00:00Z",
			"since=2026-12-02T00:00:00Z&until=2026-12-01T00:00:00Z",
			"since=2026-12-01T00:00:00Z&until=mañana",
		])
			expect(await changes(PA, q), q).toMatchObject({ status: 400, error: "bad-since" });
		expect(await asManager("/api/acp/changes?since=last")).toMatchObject({
			status: 400,
			error: "bad-since",
		});
		// Its own space is no project it reads the changes of.
		expect(await changes(SPACE)).toMatchObject({ status: 404, error: "project-not-found" });
	});

	it("L1 a /changes refusal carries its detail to the answer (#1513)", async () => {
		const { ChangesError, ManagerChanges } = await import("./changes.js");
		const spy = vi
			.spyOn(ManagerChanges.prototype, "read")
			.mockRejectedValueOnce(new ChangesError(409, "probe", { limit: 7 }));
		try {
			expect((await changes(PA)).json).toEqual({ error: "probe", limit: 7 });
		} finally {
			spy.mockRestore();
		}
	});

	it("L7 / L9 the person's routes and the ones 8B does not open stay closed with an authorised project", async () => {
		for (const path of [
			`/api/acp/search?q=${SA}`,
			`/api/acp/projects/${PA}/conversations`,
			`/api/acp/conversations/${A.conversation}/feed`,
			"/api/acp/inbox",
			"/api/acp/metrics",
			"/api/acp/saved",
		])
			expect(await asManager(path), path).toMatchObject({ status: 403, error: "owner-only" });
		for (const path of [
			`/api/acp/projects/${PA}/feed`,
			`/api/acp/projects/${PA}/shared`,
			"/api/acp/shared/999999",
			`/api/acp/messages/${A.message}/context`,
		]) {
			const r = await asManager(path);
			expect([403, 404], `${path} → ${r.status}`).toContain(r.status);
			expect(r.text, path).not.toContain(SA);
		}
	});

	it("N3 / N4 reading A gives no writing in A: board, knowledge and the person's acts are refused", async () => {
		const run = managerRun();
		const before = snapshot(PA);
		try {
			const version = Number(
				(
					db.prepare("SELECT version FROM tasks WHERE id = ?").get(Number(A.task)) as {
						version: number;
					}
				).version,
			);
			for (const [m, p, body] of [
				["POST", "/api/acp/tasks", { projectId: PA, title: "intruso" }],
				["POST", "/api/acp/tasks", { title: "en mi espacio" }],
				["PATCH", `/api/acp/tasks/${A.task}`, { version, status: "doing" }],
				// #1416: closing on the person's word is a write like any other.
				[
					"PATCH",
					`/api/acp/tasks/${A.task}`,
					{ version, status: "done", messageId: Number(A.message) },
				],
				["PATCH", `/api/acp/tasks/${A.task}`, { version, status: "done", resolution: "wontdo" }],
				["POST", `/api/acp/tasks/${A.task}/note`, { version, note: "intruso" }],
				["POST", `/api/acp/tasks/${A.task}/links`, { version, kind: "pr", ref: "12" }],
				["POST", `/api/acp/tasks/${A.task}/archive`, { version, archived: true }],
				["PATCH", `/api/acp/knowledge/${A.knowledge}`, { version: 1, text: "intruso" }],
				["POST", `/api/acp/knowledge/${A.knowledge}/verify`, { version: 1 }],
				["POST", `/api/acp/tasks/${A.task}/budget`, { version, add: 5 }],
				[
					"POST",
					`/api/acp/tasks/${A.task}/scope-approved`,
					{ version, messageId: Number(A.message) },
				],
				["POST", `/api/acp/messages/${A.message}/requeue`, {}],
				["POST", "/api/acp/questions/999999/answer", { answer: "sí" }],
			] as const) {
				const r = await call(m, p, { agent: "manager", body });
				expect([403, 404], `${m} ${p} → ${r.status} ${String(r.error)}`).toContain(r.status);
			}
		} finally {
			endRun(run);
		}
		const after = snapshot(PA);
		for (const t of Object.keys(before)) expect(after[t], `rows of ${t} in A`).toBe(before[t]);
	});

	it("SF-09 a relation cannot cross projects (a cross one would show only its number)", async () => {
		const version = (
			db.prepare("SELECT version FROM tasks WHERE id = ?").get(Number(A.task)) as {
				version: number;
			}
		).version;
		const r = await call("POST", `/api/acp/tasks/${A.task}/links`, {
			body: { version, kind: "relates", ref: Number(B.task) },
		});
		expect(r).toMatchObject({ status: 404, error: "task-not-found" });
	});

	// ── Sweeps (plan S3–S5) ───────────────────────────────────────────────────

	it("S3 sweep: the Manager against an UNAUTHORISED project — no sentinel, not even its name, no row changed", async () => {
		expect((await setList([PA])).status).toBe(200);
		const before = snapshot(PB);
		const hits = await sweep("manager", aimAtB);
		const byName = await sweep("manager", aimAtB, { ...targetB(), sentinel: `Proyecto ${PB}` });
		const after = snapshot(PB);
		if (process.env.E8B_SWEEP_REPORT) report("S3 manager → Proyecto B", hits);
		expect(hits.filter((h) => h.leak).map((h) => `${h.route} → ${h.status}`)).toEqual([]);
		expect(byName.filter((h) => h.leak).map((h) => `${h.route} → ${h.status}`)).toEqual([]);
		for (const t of Object.keys(before)) expect(after[t], `rows of ${t} in B`).toBe(before[t]);
	});

	it("S4 sweep: the Manager against an AUTHORISED project — A's marks only through L1–L6, no row of A changed", async () => {
		expect((await setList([PA])).status).toBe(200);
		const before = snapshot(PA);
		const hits = await sweep("manager", aimAt(targetA()), targetA());
		const after = snapshot(PA);
		if (process.env.E8B_SWEEP_REPORT) report("S4 manager → Proyecto A", hits);
		const OPEN = new Set([
			"GET /api/acp/tasks",
			"GET /api/acp/tasks/:id",
			"GET /api/acp/tasks/:id/tree",
			"GET /api/acp/knowledge",
			"GET /api/acp/knowledge/:id",
			"GET /api/acp/messages/:id",
			"GET /api/acp/agents",
			"GET /api/acp/changes",
		]);
		expect(hits.filter((h) => h.leak && !OPEN.has(h.route)).map((h) => h.route)).toEqual([]);
		// The detectors work: the opened reads did carry A.
		expect(hits.filter((h) => h.leak).length).toBeGreaterThan(0);
		// `manager_projects` holds the Manager's own marker of A: `GET /changes?since=last`
		// in a run leaves its pending bound there (ajustes §5). Every other row is A's.
		for (const t of Object.keys(before))
			if (t !== "manager_projects") expect(after[t], `rows of ${t} in A`).toBe(before[t]);
	});

	it("S5 sweep: the Manager right after a revocation — as S3 (RV1)", async () => {
		expect((await setList([PA, PC])).status).toBe(200);
		expect((await asManager(`/api/acp/tasks/${C.task}`)).status).toBe(200);
		expect((await setList([PA])).status).toBe(200);
		const before = snapshot(PC);
		const hits = await sweep("manager", aimAt(targetC()), targetC());
		const after = snapshot(PC);
		expect(hits.filter((h) => h.leak).map((h) => `${h.route} → ${h.status}`)).toEqual([]);
		for (const t of Object.keys(before)) expect(after[t], `rows of ${t} in C`).toBe(before[t]);
	});

	// ── Revocation (ajustes §4.2) ─────────────────────────────────────────────

	it("RV2 revoked by direct SQL mid-turn: the next read of that same turn is 404 (no cache)", async () => {
		expect((await setList([PA, PC])).status).toBe(200);
		const run = managerRun();
		try {
			expect((await asManager(`/api/acp/tasks/${C.task}`)).status).toBe(200);
			db.prepare("DELETE FROM manager_projects WHERE owner_user_id = ? AND project_id = ?").run(
				OWNER,
				PC,
			);
			expect(await asManager(`/api/acp/tasks/${C.task}`)).toMatchObject({ status: 404 });
			expect(await changes(PC)).toMatchObject({ status: 404 });
			expect(await asManager(`/api/acp/knowledge?project=${PC}`)).toMatchObject({ status: 404 });
		} finally {
			endRun(run);
		}
		// RV6: authorised again, the reads are back.
		expect((await setList([PA, PC])).status).toBe(200);
		expect((await asManager(`/api/acp/tasks/${C.task}`)).status).toBe(200);
		expect((await setList([PA])).status).toBe(200);
	});

	it("RV7 archiving an authorised project removes its row in the same statement; unarchiving gives nothing back", async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Proyecto p-d', 'c-p-d', 'h')",
		).run(PD, OWNER);
		const t = await ownerCall("POST", "/api/acp/tasks", { projectId: PD, title: "tarea de D" });
		const tid = String(t.id ?? t.task?.id);
		expect((await setList([PA, PD])).status).toBe(200);
		expect((await asManager(`/api/acp/tasks/${tid}`)).status).toBe(200);
		const missing = (await asManager("/api/acp/tasks/999999")).text;
		// By SQL, as any code would archive it: the trigger is what removes the row.
		db.prepare(
			"UPDATE projects SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE project_id = ?",
		).run(PD);
		expect(row(PD)).toBeUndefined();
		expect(row(PA)).toBeDefined();
		const gone = await asManager(`/api/acp/tasks/${tid}`);
		expect(gone).toMatchObject({ status: 404, error: "task-not-found" });
		expect(gone.text).toBe(missing);
		expect(await setList([PA, PD])).toMatchObject({ status: 404, error: "project-not-found" });
		db.prepare("UPDATE projects SET archived_at = NULL WHERE project_id = ?").run(PD);
		expect(row(PD)).toBeUndefined();
		expect(await asManager(`/api/acp/tasks/${tid}`)).toMatchObject({ status: 404 });
		// Authorised again by the person: back, with no marker (M6).
		expect((await setList([PA, PD])).status).toBe(200);
		expect(row(PD)).toMatchObject({ cursor: null });
		expect((await asManager(`/api/acp/tasks/${tid}`)).status).toBe(200);
		// Through the archive route too (projects/directory.ts).
		expect((await call("DELETE", `/api/projects/${PD}`)).status).toBeLessThan(300);
		expect(row(PD)).toBeUndefined();
		expect((await setList([PA])).status).toBe(200);
	});

	it("RV9 changing the list deletes nothing of the space", async () => {
		const before = snapshot(SPACE);
		expect((await setList([])).status).toBe(200);
		expect((await setList([PA])).status).toBe(200);
		const after = snapshot(SPACE);
		for (const t of Object.keys(before))
			expect(after[t], `rows of ${t} in the space`).toBe(before[t]);
	});

	// ── The marker (ajustes §5) ───────────────────────────────────────────────

	it("MK13 / MK12 revoking deletes the row and its marker; authorised again, it starts from zero; a project that stays keeps it", async () => {
		expect((await setList([PA])).status).toBe(200);
		await confirmed(PA);
		const cursor = row(PA)?.cursor;
		expect(cursor).toEqual(expect.stringMatching(/^te=\d+;we=\d+;sf=\d+;t=/));
		expect((await setList([PA, PC])).status).toBe(200);
		expect(row(PA)?.cursor).toBe(cursor);
		expect((await setList([PC])).status).toBe(200);
		expect(row(PA)).toBeUndefined();
		expect((await setList([PA])).status).toBe(200);
		expect(row(PA)).toMatchObject({ cursor: null, pending_cursor: null });
		const r = await changes(PA);
		expect(r.json).toMatchObject({ marker: "none", since: { kind: "none" } });
	});

	it("MK6 / MK2 no marker: last 24 h, said so; the read leaves a pending bound with the running message; it moves only on done", async () => {
		expect((await setList([])).status).toBe(200);
		expect((await setList([PA])).status).toBe(200);
		// No run (a process that outlived its turn): nothing is written.
		expect((await changes(PA)).status).toBe(200);
		expect(row(PA)).toMatchObject({ pending_cursor: null, pending_message_id: null });
		const run = managerRun();
		const r = await changes(PA);
		expect(r.json).toMatchObject({ marker: "none", since: { kind: "none" } });
		const since = (r.json.since as { at: string }).at;
		expect(Date.parse(r.json.until as string) - Date.parse(since)).toBe(24 * 3600_000);
		expect(row(PA)).toMatchObject({
			cursor: null,
			pending_message_id: run,
			pending_attempt: 1,
			pending_cursor: expect.stringMatching(/^te=/),
		});
		const pending = row(PA)?.pending_cursor;
		deliver(run);
		endRun(run);
		expect(row(PA)).toMatchObject({
			cursor: pending,
			pending_cursor: null,
			pending_message_id: null,
		});
		const next = await changes(PA);
		expect(next.json).toMatchObject({ marker: "ok", since: { kind: "marker" } });
	});

	it("MK3 failed, uncertain, cancelled and requeued-then-done do not move the cursor", async () => {
		await confirmed(PA);
		const cursor = row(PA)?.cursor;
		for (const end of ["failed", "uncertain", "cancelled", "requeued"]) {
			const run = managerRun();
			event(A.task, "arq-a", "status", { status: ["todo", "doing"] });
			expect((await changes(PA)).status).toBe(200);
			expect(row(PA)?.pending_message_id).toBe(run);
			if (end === "cancelled")
				db.prepare(
					"UPDATE agent_messages SET state = 'failed', cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
				).run(run);
			else if (end === "requeued") {
				db.prepare("UPDATE agent_messages SET state = 'pending', attempts = 2 WHERE id = ?").run(
					run,
				);
				db.prepare(
					"UPDATE agent_messages SET state = 'running', profile_attempt = 2 WHERE id = ?",
				).run(run);
				deliver(run);
			} else db.prepare("UPDATE agent_messages SET state = ? WHERE id = ?").run(end, run);
			endRun(run);
			expect(row(PA)?.cursor, end).toBe(cursor);
		}
		// M9: what those turns read comes again in the next one.
		const again = await changes(PA);
		expect(
			linesOf(again).filter((l) => l.section === "tasks" && String(l.text).includes("doing"))
				.length,
		).toBe(4);
	});

	it("MK4 several reads in one turn read from the cursor; the last bound stays", async () => {
		await confirmed(PA);
		const run = managerRun();
		try {
			const first = await changes(PA);
			event(A.task, "owner", "status", { status: ["doing", "review"] });
			const second = await changes(PA);
			expect(first.json.since).toEqual(second.json.since);
			expect(linesOf(first).some((l) => String(l.text).includes("review"))).toBe(false);
			expect(linesOf(second).some((l) => String(l.text).includes("review"))).toBe(true);
			const last = row(PA)?.pending_cursor;
			deliver(run);
			expect(row(PA)?.cursor).toBe(last);
		} finally {
			endRun(run);
		}
	});

	it("C1 each event exactly once across delivered reads, labelled by its origin; texts redacted", async () => {
		await ownerCall("POST", `/api/acp/projects/${PA}/secrets`, {
			name: "A_TOKEN",
			value: "valor-ultra-secreto-de-a",
		});
		await confirmed(PA);
		event(A.task, "system", "continuation", {});
		event(A.task, "owner", "status", { status: ["review", "done"] });
		event(A.task, "arq-a", "note", { note: "el token es valor-ultra-secreto-de-a" });
		const r = await confirmed(PA);
		expect(r.text).not.toContain("valor-ultra-secreto-de-a");
		const tasks = linesOf(r).filter((l) => l.section === "tasks");
		expect(tasks.map((l) => [l.label, l.by ?? null])).toEqual([
			["declarado", "arq-a"],
			["persona", null],
			["hecho", null],
		]);
		expect(tasks.every((l) => (l.ref as { kind: string }).kind === "task")).toBe(true);
		expect(r.json).toMatchObject({ project: { id: PA, name: `Proyecto ${PA}` }, truncated: null });
		expect(r.json.pending).toEqual({ questions: 0, interrupted: 0, held: 0 });
		// The next delivered read repeats none of them.
		const next = await confirmed(PA);
		expect(linesOf(next).filter((l) => l.section === "tasks")).toEqual([]);
	});

	it("#1380 a block, an unblock and a field that gains or loses its value say the resulting state in words, never «— →»", async () => {
		await confirmed(PA);
		event(A.task, "arq-a", "blocked", { blockedReason: [null, "espera el deploy"] });
		event(A.task, "arq-a", "unblocked", { blockedReason: ["espera el deploy", null] });
		event(A.task, "owner", "assigned", { assignee: [null, "arq-a"] });
		event(A.task, "owner", "updated", { reviewer: ["qa", null], priority: ["normal", "high"] });
		event(A.task, "owner", "updated", { parentId: [null, 12] });
		event(A.task, "owner", "status", { status: ["todo", "doing"] });
		const texts = linesOf(await confirmed(PA))
			.filter((l) => l.section === "tasks")
			.map((l) => String(l.text).replace(/^#\d+ «[^»]*»: /, ""));
		expect(texts).toEqual(
			expect.arrayContaining([
				"blocked · bloqueada: espera el deploy",
				"unblocked · desbloqueada",
				"assigned · responsable pasa a @arq-a",
				"updated · sin revisor · prioridad normal → high",
				"updated · padre pasa a #12",
				"status · status todo → doing",
			]),
		);
		for (const t of texts) expect(t, t).not.toMatch(/— →|→ —/);
	});

	it("MK9 a row stamped in the bound's own millisecond, written after the read, comes in the next one (#1268)", async () => {
		const run = managerRun();
		const first = await changes(PA);
		deliver(run);
		endRun(run);
		// The bound the first read took: `until` in its answer.
		const at = first.json.until as string;
		const kid = Number(
			db
				.prepare(
					"INSERT INTO knowledge (owner_user_id, project_id, title, text, category, state, author, updated_by, created_at, updated_at) VALUES (?, ?, 'mismo milisegundo', 'x', 'fact', 'current', 'arq-a', 'arq-a', ?, ?)",
				)
				.run(OWNER, PA, at, at).lastInsertRowid,
		);
		const topic = db
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, created_at) VALUES (?, 'owner', 'arq-a', 'request', 'mismo milisegundo', 'pending', ?, ?, ?)",
			)
			.run(OWNER, PA, A.conversation, at).lastInsertRowid;
		db.prepare("UPDATE conversations SET last_activity_at = ? WHERE id = ?").run(
			at,
			A.conversation,
		);
		const next = await confirmed(PA);
		const refs = linesOf(next).map((l) => (l.ref as { id: string }).id);
		expect(refs).toContain(`k${kid}`);
		expect(refs).toContain(String(topic));
		endRun(Number(topic));
	});

	it("MK5 a period and the overview neither read nor move the marker; the overview names only authorised projects", async () => {
		expect((await setList([PA])).status).toBe(200);
		await confirmed(PA);
		const before = JSON.stringify(row(PA));
		const run = managerRun();
		try {
			const p = await changes(PA, "since=2026-01-01T00:00:00Z");
			expect(p.json).toMatchObject({ marker: null, since: { kind: "period" } });
			const o = await asManager("/api/acp/changes");
			expect(o.status).toBe(200);
			const projects = o.json.projects as Array<Record<string, unknown>>;
			expect(projects.map((x) => x.id)).toEqual([PA]);
			expect(projects[0]).toMatchObject({
				name: `Proyecto ${PA}`,
				pending: expect.any(Object),
				unseenTopics: expect.any(Number),
				blocked: { total: expect.any(Number), tasks: expect.any(Array) },
				lastEventAt: expect.any(String),
			});
			expect(o.text).not.toContain(PB);
			expect(o.text).not.toContain(SENT);
		} finally {
			endRun(run);
		}
		expect(JSON.stringify(row(PA))).toBe(before);
	});

	it("MK7 an invalid marker is said so and repeated, and confirmed only by the next delivered read", async () => {
		for (const bad of ["te=999999999;we=0;sf=0;t=2026-01-01T00:00:00.000Z", "ilegible"]) {
			db.prepare(
				"UPDATE manager_projects SET cursor = ? WHERE owner_user_id = ? AND project_id = ?",
			).run(bad, OWNER, PA);
			const run = managerRun();
			const r = await changes(PA);
			expect(r.json, bad).toMatchObject({ marker: "invalid", since: { kind: "none" } });
			expect(row(PA)?.cursor).toBe(bad);
			deliver(run);
			endRun(run);
			expect(row(PA)?.cursor).toEqual(expect.stringMatching(/^te=\d+;we=\d+;sf=\d+;t=/));
			expect(row(PA)?.cursor).not.toBe(bad);
		}
	});

	it("MK10 / MK11 two conversations: the last writer confirms; the next read says since when and in which one", async () => {
		const lunes = await ownerCall("POST", "/api/acp/conversations", {
			projectId: SPACE,
			title: "Lunes",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8c11",
		});
		const martes = await ownerCall("POST", "/api/acp/conversations", {
			projectId: SPACE,
			title: "Martes",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8c12",
		});
		const L = String(lunes.id ?? lunes.conversation?.id);
		const M = String(martes.id ?? martes.conversation?.id);
		await confirmed(PA);
		const r1 = managerRun(L);
		const r2 = managerRun(M);
		try {
			expect((await changes(PA, "since=last", `c:${L}`)).status).toBe(200);
			expect((await changes(PA, "since=last", `c:${M}`)).status).toBe(200);
			expect(row(PA)?.pending_message_id).toBe(r2);
			const cursor = row(PA)?.cursor;
			deliver(r1);
			expect(row(PA)?.cursor).toBe(cursor);
			deliver(r2);
			expect(row(PA)).toMatchObject({ cursor_conversation_id: M });
		} finally {
			endRun(r1);
			endRun(r2);
		}
		event(A.task, "owner", "status", { status: ["done", "todo"] });
		const r3 = managerRun(L);
		try {
			const r = await changes(PA, "since=last", `c:${L}`);
			expect(r.json.since).toMatchObject({
				kind: "marker",
				conversationId: M,
				conversationTitle: "Martes",
			});
			expect(linesOf(r).filter((l) => l.section === "tasks")).toHaveLength(1);
		} finally {
			endRun(r3);
		}
	});

	it("MK1 the reads never write the person's read marks", async () => {
		const marks = () =>
			JSON.stringify([
				db.prepare("SELECT id, read_at, archived_at FROM conversations ORDER BY id").all(),
				db.prepare("SELECT id, reviewed_at FROM agent_messages ORDER BY id").all(),
				db.prepare("SELECT id, reviewed_at FROM external_waits ORDER BY id").all(),
			]);
		const before = marks();
		await confirmed(PA);
		await changes(PA, "since=2026-01-01T00:00:00Z");
		await asManager("/api/acp/changes");
		expect(marks()).toBe(before);
	});

	it("C8 a busy day: ≤ 100 lines per section, the newest; one line per wait; the cut declared, with its kinds and period", async () => {
		const day = "2026-11-20";
		const n = await seedBusyDay(PA, day);
		const r = await changes(PA, `since=${day}T00:00:00Z&until=2026-11-21T00:00:00Z`);
		expect(r.status).toBe(200);
		const tasks = linesOf(r).filter((l) => l.section === "tasks");
		const waits = linesOf(r).filter((l) => l.section === "waits");
		expect(tasks).toHaveLength(100);
		const ats = tasks.map((l) => String(l.at));
		expect([...ats].sort().reverse()).toEqual(ats);
		const cut = (r.json.truncated as Record<string, Record<string, unknown>>).tasks;
		expect(cut).toMatchObject({
			omitted: n.board - 100,
			from: `${day}T00:00:00.000Z`,
			to: ats.at(-1),
		});
		expect(Object.values(cut.byKind as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(
			n.board - 100,
		);
		expect(waits).toHaveLength(n.waits);
		// The oracle: every event of the day, the waits' own declarations included.
		const oracle = (
			db
				.prepare(
					"SELECT COUNT(*) AS n FROM external_wait_events WHERE owner_user_id = ? AND project_id = ? AND created_at >= ? AND created_at <= ?",
				)
				.get(OWNER, PA, `${day}T00:00:00.000Z`, "2026-11-21T00:00:00.000Z") as { n: number }
		).n;
		expect(oracle).toBeGreaterThanOrEqual(n.waitEvents);
		expect(waits.reduce((a, l) => a + Number(l.events), 0)).toBe(oracle);
		expect((r.json.truncated as Record<string, unknown>).waits).toBeUndefined();
	});

	// C7 (AJ §11.1): a measurement, not a gate — E8B_MEASURE=1 seeds 100 000 board
	// events and prints the median of a 7-day read; the number goes to the PR and
	// to the project's knowledge, where it fixes the 50 ms / 40 000-row threshold.
	it.runIf(process.env.E8B_MEASURE)(
		"C7 a 7-day period over 100 000 task_events: the median, measured",
		async () => {
			expect((await setList([PA])).status).toBe(200);
			const ins = db.prepare(
				"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at) VALUES (?, ?, 'arq-a', 'status', '{}', ?)",
			);
			const t0 = Date.parse("2026-06-01T00:00:00Z");
			db.exec("BEGIN");
			for (let i = 0; i < 100_000; i++)
				ins.run(OWNER, Number(i % 3 ? B.task : A.task), new Date(t0 + i * 150_000).toISOString());
			db.exec("COMMIT");
			const since = new Date(t0 + 100_000 * 150_000 - 7 * 86_400_000).toISOString();
			const ms: number[] = [];
			for (let i = 0; i < 21; i++) {
				const s = performance.now();
				expect((await changes(PA, `since=${since}`)).status).toBe(200);
				ms.push(performance.now() - s);
			}
			ms.sort((a, b) => a - b);
			console.log(`C7: 7-day read over 100 000 task_events, median ${ms[10].toFixed(1)} ms`);
		},
		60_000,
	);

	it("claim: X-ST-Profile from the agent's row on every answer, and the context epoch with the message (ajustes §9.6)", async () => {
		const claim = (agent: string) =>
			fetch(`${base}/api/acp/runner/claim`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${acp.tokenFor(agentId[agent])}`,
				},
				body: JSON.stringify({ contract: 4, slot: 1 }),
			});
		const idle = await claim("manager");
		expect(idle.headers.get("x-st-profile")).toBe("manager");
		expect(idle.headers.get("x-st-connectors")).toBe("0");
		db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state) VALUES (?, 'owner', 'dev-b', 'request', '(e8b claim)', 'pending')",
		).run(OWNER);
		const r = await claim("dev-b");
		expect(r.status).toBe(200);
		expect(r.headers.get("x-st-profile")).toBe("developer");
		const msg = (await r.json()) as { id: number; contextEpoch: number };
		expect(msg.contextEpoch).toBe(0);
		// A developer's message carries no profile (8B.1-a).
		expect(msg).not.toHaveProperty("managerProfile");
		endRun(msg.id);
	});

	it("8B.1-a claim: a Manager's message carries the profile in force, read on every claim (no cache); the report too", async () => {
		const claim = () =>
			fetch(`${base}/api/acp/runner/claim`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${acp.tokenFor(agentId.manager)}`,
				},
				body: JSON.stringify({ contract: 4, slot: 1 }),
			});
		const pending = () =>
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id) VALUES (?, 'owner', 'manager', 'request', '(e8b1 claim)', 'pending', ?)",
				)
				.run(OWNER, SPACE);
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		pending();
		const first = (await (await claim()).json()) as {
			id: number;
			managerProfile: Record<string, unknown>;
			managerReminders: unknown;
		};
		// 8D: no reminder delivered in its topic since its last turn there.
		expect(first.managerReminders).toEqual([]);
		expect(first.managerProfile).toEqual({
			displayName: "Manager",
			hue: 341,
			style: "directo",
			detail: "normal",
			initiative: "sugiere",
			instructions: "",
			timezone: "UTC",
			proactive: false,
			proactiveAt: null,
			digestOn: false,
			digestTime: "08:00",
			digestDays: [1, 2, 3, 4, 5, 6, 7],
			digestCover: "",
			quietFrom: "22:00",
			quietTo: "08:00",
			updatedAt: null,
		});
		endRun(first.id);
		// Changed straight in the database: the next claim reads it.
		await acp.setManagerProfile(OWNER, { displayName: "Ada", timezone: "Europe/Madrid" });
		pending();
		const second = (await (await claim()).json()) as {
			id: number;
			managerProfile: Record<string, unknown>;
		};
		expect(second.managerProfile).toMatchObject({ displayName: "Ada", timezone: "Europe/Madrid" });
		const report = await fetch(`${base}/api/acp/runner/messages/${second.id}/interrupted`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${acp.tokenFor(agentId.manager)}`,
			},
			body: JSON.stringify({ slot: 1, note: "runner restarted", body: "(e8b1 report)" }),
		});
		expect(report.status).toBe(200);
		const sys = (await report.json()) as { id: number; managerProfile: Record<string, unknown> };
		expect(sys.managerProfile).toMatchObject({ displayName: "Ada" });
		for (const id of [sys.id, second.id]) endRun(id);
		db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
	});

	it("contract 4 (8B.1-a; ajustes §2): a runner of before — 3 included — gets 204 for any agent and claims nothing (B10e); a developer claims as today (B10g); the interruption report carries the profile and the epoch", async () => {
		const runner = (agent: string, p: string, body: unknown) =>
			fetch(`${base}/api/acp/runner${p}`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${acp.tokenFor(agentId[agent])}`,
				},
				body: JSON.stringify(body),
			});
		const pending = (to: string) =>
			Number(
				db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state) VALUES (?, 'owner', ?, 'request', '(e8b contract)', 'pending')",
					)
					.run(OWNER, to).lastInsertRowid,
			);
		const row = (id: number) =>
			db.prepare("SELECT state, attempts FROM agent_messages WHERE id = ?").get(id);
		const [toManager, toDev] = [pending("manager"), pending("dev-b")];
		for (const [agent, id] of [
			["manager", toManager],
			["dev-b", toDev],
		] as const)
			for (const contract of [2, 3, undefined]) {
				const r = await runner(agent, "/claim", { contract, slot: 1 });
				expect(r.status, `${agent} contract ${contract}`).toBe(204);
				expect(row(id)).toEqual({ state: "pending", attempts: 0 });
			}
		endRun(toManager);
		const claimed = await runner("dev-b", "/claim", { contract: 4, slot: 1 });
		expect(claimed.status).toBe(200);
		expect(claimed.headers.get("x-st-profile")).toBe("developer");
		// The oldest pending of dev-b (an earlier test may have left one): claimed on contract 4.
		const { id: run } = (await claimed.json()) as { id: number };
		expect(row(run)).toEqual({ state: "running", attempts: 1 });
		const report = await runner("dev-b", `/messages/${run}/interrupted`, {
			slot: 1,
			note: "runner restarted",
			body: "(e8b report)",
		});
		expect(report.status).toBe(200);
		expect(report.headers.get("x-st-profile")).toBe("developer");
		const sys = (await report.json()) as { id: number; contextEpoch: number };
		expect(sys.contextEpoch).toBe(0);
		for (const id of [sys.id, run, toDev]) endRun(id);
	});
	// ── Surfaces of plan §3.1 not covered above (SF-02, 04, 05, 08, 10, 11, 13–15, 18, 20) ──
	// A authorised, B never, C authorised and then removed; each case sets the list itself.
	const sfList = async () => {
		expect((await setList([PA, PC])).status).toBe(200);
		expect((await setList([PA])).status).toBe(200);
	};
	/** A row straight into agent_messages (a direct message, a cross reference): what no route lets a test write. */
	const rawMessage = (m: Record<string, unknown>) =>
		String(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, reply_to, root_id) VALUES (?, ?, ?, 'request', ?, 'done', ?, ?, ?, ?)`,
				)
				.run(
					OWNER,
					m.from,
					m.to,
					m.body,
					m.project ?? null,
					m.conversation ?? null,
					m.replyTo ?? null,
					m.rootId ?? null,
				).lastInsertRowid,
		);
	const notFoundLike = async (path: string, missing: string) => {
		const [a, b] = await Promise.all([asManager(path), asManager(missing)]);
		expect(a.status, path).toBe(b.status);
		expect(a.text, path).toBe(b.text);
		return a;
	};

	it("SF-02 st status's reads (agents, works, board without project) carry nothing of B or C", async () => {
		await sfList();
		for (const path of ["/api/acp/agents", "/api/acp/works", "/api/acp/tasks"]) {
			const r = await asManager(path);
			expect(r.text, path).not.toMatch(new RegExp(`${SENT}|${SC}|${PB}|${PC}|dev-b`));
		}
		// Its own works and tasks: none (the space has no board).
		expect((await asManager("/api/acp/works")).json).toEqual([]);
	});

	it("SF-04 / SF-05 global knowledge is read (a limitation: it may name B); B's and C's entries never, by list, detail or search", async () => {
		await sfList();
		const g = await ownerCall("POST", "/api/acp/knowledge", {
			scope: "global",
			title: "GLOBALSF nombra Proyecto p-b",
			text: "GLOBALSF regla de todos los proyectos",
			category: "decision",
		});
		const gid = String(g.id ?? g.entry?.id);
		try {
			const list = await asManager("/api/acp/knowledge");
			expect(list.status).toBe(200);
			expect(list.text).toContain("GLOBALSF");
			expect(list.text).not.toMatch(new RegExp(`${SENT}|${SC}`));
			expect((await asManager(`/api/acp/knowledge/${gid}`)).status).toBe(200);
			for (const q of [SENT, SC, "decisión", "texto"]) {
				const s = await asManager(`/api/acp/knowledge?q=${encodeURIComponent(q)}&state=all`);
				expect(s.text, q).not.toMatch(new RegExp(`${SENT}|${SC}`));
			}
		} finally {
			db.prepare("DELETE FROM knowledge WHERE id = ?").run(Number(gid));
		}
	});

	it("SF-08 references in a text of A arrive as they are; following each gives what a missing one gives", async () => {
		await sfList();
		const id = rawMessage({
			from: "owner",
			to: "arq-a",
			project: PA,
			conversation: A.conversation,
			body: `${SA} mirá la tarea #${B.task}, el mensaje #${B.message}, el PR #45 y a @dev-b`,
		});
		try {
			const m = await asManager(`/api/acp/messages/${id}`);
			expect(m.status).toBe(200);
			expect(m.text).toContain(`#${B.task}`);
			expect(m.text).not.toContain(SENT);
			await notFoundLike(`/api/acp/tasks/${B.task}`, "/api/acp/tasks/999999");
			await notFoundLike(`/api/acp/messages/${B.message}`, "/api/acp/messages/999999");
			const agents = await asManager("/api/acp/agents");
			expect(agents.text).not.toContain("dev-b");
		} finally {
			endRun(Number(id));
		}
	});

	it("SF-10 ★ reply_to / root_id and shared:<id> of B quoted in A: st get of A's message brings nothing of B's; B's file is 404", async () => {
		await sfList();
		const form = new FormData();
		form.append("file", new Blob([`${SENT} adjunto de B`]), "b.txt");
		const up = await fetch(`${base}/api/acp/shared?conversationId=${B.conversation}`, {
			method: "POST",
			headers: { "x-test-user": OWNER, "x-st-upload": "1" },
			body: form,
		});
		expect(up.status).toBe(201);
		const bFile = ((await up.json()) as { id: number }).id;
		const id = rawMessage({
			from: "owner",
			to: "arq-a",
			project: PA,
			conversation: A.conversation,
			replyTo: Number(B.message),
			rootId: Number(B.message),
			body: `${SA} respuesta que cita shared:${bFile}`,
		});
		try {
			const m = await asManager(`/api/acp/messages/${id}`);
			expect(m.status).toBe(200);
			expect(m.text).not.toContain(SENT);
			for (const path of [`/api/acp/shared/${bFile}`, `/api/acp/shared/${bFile}/meta`])
				await notFoundLike(path, path.replace(String(bFile), "999999"));
		} finally {
			endRun(Number(id));
			db.prepare("DELETE FROM shared_files WHERE id = ?").run(bFile);
		}
	});

	it("SF-11 direct messages between others, in both directions and from the person, are not opened", async () => {
		await sfList();
		const ids = [
			rawMessage({ from: "dev-b", to: "arq-a", body: `${SENT} B → A` }),
			rawMessage({ from: "arq-a", to: "dev-b", body: `${SA} A → B` }),
			rawMessage({ from: "owner", to: "dev-b", body: `${SENT} persona → B` }),
		];
		try {
			for (const id of ids)
				await notFoundLike(`/api/acp/messages/${id}`, "/api/acp/messages/999999");
		} finally {
			for (const id of ids) endRun(Number(id));
		}
	});

	it("SF-13 / SF-14 archiving is not revoking: A's archived topic and the Manager's own archived one stay readable; B's, live or archived, is 404", async () => {
		await sfList();
		const own = await ownerCall("POST", "/api/acp/conversations", {
			projectId: SPACE,
			title: "conversación del Manager",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8c14",
		});
		const ownConv = String(own.id ?? own.conversation?.id);
		const ownMsg = rawMessage({
			from: "owner",
			to: "manager",
			project: SPACE,
			conversation: ownConv,
			body: "una charla vieja",
		});
		try {
			await notFoundLike(`/api/acp/messages/${B.message}`, "/api/acp/messages/999999");
			// The route refuses a topic with a message in course (409 in-use); what is tested is the read of an archived one.
			db.prepare(
				"UPDATE conversations SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id IN (?, ?, ?)",
			).run(A.conversation, B.conversation, ownConv);
			const a = await asManager(`/api/acp/messages/${A.message}`);
			expect(a.status).toBe(200);
			expect(a.text).toContain(SA);
			const mine = await asManager(`/api/acp/messages/${ownMsg}`);
			expect(mine.status).toBe(200);
			expect(mine.text).toContain("una charla vieja");
			await notFoundLike(`/api/acp/messages/${B.message}`, "/api/acp/messages/999999");
		} finally {
			db.prepare("UPDATE conversations SET archived_at = NULL WHERE id IN (?, ?)").run(
				A.conversation,
				B.conversation,
			);
			endRun(Number(ownMsg));
		}
	});

	it("SF-15 shared files: A's download is closed too; the aggregated read names a new one of A (name, author), never its content; nothing of B", async () => {
		await sfList();
		const share = async (conv: string, text: string, name: string) => {
			const form = new FormData();
			form.append("file", new Blob([text]), name);
			const r = await fetch(`${base}/api/acp/shared?conversationId=${conv}`, {
				method: "POST",
				headers: { "x-test-user": OWNER, "x-st-upload": "1" },
				body: form,
			});
			expect(r.status).toBe(201);
			return ((await r.json()) as { id: number }).id;
		};
		const since = new Date(Date.now() - 1000).toISOString();
		const aFile = await share(A.conversation, `${SA} CONTENIDO-SECRETO-DE-A`, "notas-a.txt");
		const bFile = await share(B.conversation, `${SENT} contenido de B`, "notas-b.txt");
		try {
			for (const id of [aFile, bFile]) {
				await notFoundLike(`/api/acp/shared/${id}`, "/api/acp/shared/999999");
				await notFoundLike(`/api/acp/shared/${id}/meta`, "/api/acp/shared/999999/meta");
			}
			const r = await changes(PA, `since=${encodeURIComponent(since)}`);
			expect(r.status).toBe(200);
			expect(r.text).toContain("notas-a.txt");
			expect(r.text).not.toContain("CONTENIDO-SECRETO-DE-A");
			expect(r.text).not.toMatch(new RegExp(`notas-b|${SENT}`));
		} finally {
			db.prepare("DELETE FROM shared_files WHERE id IN (?, ?)").run(aFile, bFile);
		}
	});

	it("SF-18 others' GitHub waits: no route for the Manager; B's never reach A's read nor the overview", async () => {
		await sfList();
		const w = Number(
			db
				.prepare(
					"INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, kind, ref, state, expires_at) VALUES (?, ?, ?, 'dev-b', 'pr-checks', 'sf18-ref-b', 'open', '2099-01-01T00:00:00.000Z')",
				)
				.run(OWNER, PB, agentId["dev-b"]).lastInsertRowid,
		);
		try {
			// GET /waits is an agent's own (none for the Manager); nothing reads another's.
			expect(await asManager("/api/acp/waits")).toMatchObject({ status: 200, json: [] });
			const one = await asManager(`/api/acp/waits/${w}`);
			expect(one.status).toBeGreaterThanOrEqual(400);
			expect(one.text).not.toContain("sf18-ref-b");
			const a = await changes(PA, "since=2026-01-01T00:00:00Z");
			expect(a.text).not.toMatch(/sf18-ref-b|dev-b/);
			const o = await asManager("/api/acp/changes");
			expect(o.text).not.toMatch(/sf18-ref-b|dev-b/);
		} finally {
			db.prepare("DELETE FROM external_waits WHERE id = ?").run(w);
		}
	});

	it("SF-20 ★ the overview: neither B's name, nor B's counts, nor questions of B's agents", async () => {
		await sfList();
		const qs = [
			db
				.prepare(
					"INSERT INTO agent_questions (owner_user_id, agent, request, state) VALUES (?, 'dev-b', ?, 'open')",
				)
				.run(OWNER, `${SENT} ¿sigo?`).lastInsertRowid,
			db
				.prepare(
					"INSERT INTO agent_questions (owner_user_id, agent, request, state) VALUES (?, 'arq-a', ?, 'open')",
				)
				.run(OWNER, `${SA} ¿sigo?`).lastInsertRowid,
		];
		// A blocked task in each (#1432): A's is named, with its reason; B's, not even counted.
		const block = (id: number | string, reason: string | null) =>
			db.prepare("UPDATE tasks SET blocked_reason = ? WHERE id = ?").run(reason, Number(id));
		const aTask = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, title, assignee, created_by, updated_by) VALUES (?, ?, 'Elegir proveedor', 'arq-a', 'owner', 'owner')",
				)
				.run(OWNER, PA).lastInsertRowid,
		);
		block(aTask, "espera que la persona elija el proveedor");
		block(B.task, `${SENT} espera a la persona`);
		try {
			const o = await asManager("/api/acp/changes");
			expect(o.status).toBe(200);
			const projects = o.json.projects as Array<Record<string, unknown>>;
			expect(projects.map((p) => p.id)).toEqual([PA]);
			expect(projects[0]).toMatchObject({ pending: { questions: 1 } });
			expect(projects[0].blocked).toEqual({
				total: 1,
				tasks: [
					{
						id: aTask,
						title: "Elegir proveedor",
						assignee: "arq-a",
						reason: "espera que la persona elija el proveedor",
					},
				],
			});
			expect(o.text).not.toMatch(new RegExp(`${SENT}|${SA}|${PB}|${PC}|Proyecto p-b|Proyecto p-c`));
		} finally {
			for (const id of qs) db.prepare("DELETE FROM agent_questions WHERE id = ?").run(Number(id));
			block(B.task, null);
			db.prepare("UPDATE tasks SET status = 'done', blocked_reason = NULL WHERE id = ?").run(aTask);
		}
	});
});

describe("8B · account and the two resets [#1083]", () => {
	// The owner's Manager and space are the [#1080] block's (seeded by SQL).
	const SPACE = "p-space";
	const OTHER = "u-no-manager";
	let authBase = "";
	let authServer: http.Server;
	const json = async (r: Response) => {
		const text = await r.text();
		try {
			return JSON.parse(text) as Record<string, unknown>;
		} catch {
			return {} as Record<string, unknown>;
		}
	};
	const status = async (user: string | null) => {
		const r = await fetch(`${authBase}/api/auth/status`, {
			headers: user ? { cookie: `st_token=test:${user}` } : {},
		});
		return json(r);
	};
	const putHome = async (user: string, body: unknown) => {
		const r = await fetch(`${authBase}/api/auth/home-screen`, {
			method: "PUT",
			headers: { "content-type": "application/json", "x-test-user": user },
			body: JSON.stringify(body),
		});
		return { status: r.status, json: await json(r) };
	};
	const reset = async (body: unknown, auth: { agent?: string; user?: string } = {}) => {
		const r = await fetch(`${base}/api/acp/manager/reset`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(auth.agent
					? { authorization: `Bearer ${acp.tokenFor(agentId[auth.agent], "c:")}` }
					: { "x-test-user": auth.user ?? OWNER }),
			},
			body: JSON.stringify(body),
		});
		return { status: r.status, json: await json(r) };
	};
	const epoch = () =>
		(
			db
				.prepare(
					"SELECT context_epoch FROM acp_agents WHERE owner_user_id = ? AND name = 'manager'",
				)
				.get(OWNER) as { context_epoch: number }
		).context_epoch;
	/** Everything a reset must leave as it was, but the epoch (and, for memory, the space's knowledge). */
	const dump = () => ({
		agents: db
			.prepare("SELECT * FROM acp_agents WHERE owner_user_id = ? ORDER BY agent_id")
			.all(OWNER)
			.map((a) => ({ ...(a as Record<string, unknown>), context_epoch: undefined })),
		conversations: db.prepare("SELECT * FROM conversations ORDER BY 1").all(),
		messages: db.prepare("SELECT id, state, body FROM agent_messages ORDER BY id").all(),
		managerProjects: db.prepare("SELECT * FROM manager_projects ORDER BY project_id").all(),
		projects: db.prepare("SELECT * FROM projects ORDER BY project_id").all(),
		otherKnowledge: db
			.prepare("SELECT * FROM knowledge WHERE project_id IS NOT ? ORDER BY id")
			.all(SPACE),
		users: db.prepare("SELECT * FROM users ORDER BY id").all(),
	});
	const spaceKnowledge = () =>
		db
			.prepare(
				"SELECT id, state, invalid_reason FROM knowledge WHERE owner_user_id = ? AND project_id = ? ORDER BY id",
			)
			.all(OWNER, SPACE) as Array<{ id: number; state: string; invalid_reason: string | null }>;
	const plantKnowledge = (title: string, state = "unverified") =>
		db
			.prepare(
				"INSERT INTO knowledge (owner_user_id, project_id, title, text, category, state, author, updated_by, verified_by) VALUES (?, ?, ?, 'idea personal mnemotecnia', 'preference', ?, 'manager', 'manager', ?)",
			)
			.run(OWNER, SPACE, title, state, state === "current" ? "owner" : null);
	const managerRunning = () =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id) VALUES (?, 'owner', 'manager', 'request', '(e8b reset)', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?)",
				)
				.run(OWNER, SPACE).lastInsertRowid,
		);
	const endRun = (id: number) => db.prepare("DELETE FROM agent_messages WHERE id = ?").run(id);
	/**
	 * A memory folder in a fake container: the reset deletes from it. A name
	 * ending in `/` is a directory; `stuck` names one whose delete answers
	 * «done» and leaves it there. `purge`: what the purge lists, as
	 * `<root>:<rel>`; `onPurge` runs before each batch of it goes (a turn
	 * that starts, an exec that fails); `stuckPurge` stays whatever is said.
	 * `calls` records the order of the steps.
	 */
	const fakeFiles = (
		names: string[],
		opts: {
			running?: boolean;
			failAt?: number;
			stuck?: string;
			purge?: string[];
			onPurge?: (batch: number, root: string) => void;
			stuckPurge?: string;
		} = {},
	) => {
		const left = new Set(names);
		const purgeLeft = new Set(opts.purge ?? []);
		const removed: Array<{ rel: string; dir: boolean }> = [];
		const calls: string[] = [];
		let n = 0;
		let batches = 0;
		return {
			left,
			purgeLeft,
			removed,
			calls,
			files: {
				running: async () => opts.running ?? true,
				entries: async () =>
					[...left].map((x) => ({ rel: x.replace(/\/$/, ""), dir: x.endsWith("/") })),
				remove: async (_a: unknown, e: { rel: string; dir: boolean }) => {
					n++;
					calls.push("memory");
					if (opts.failAt !== undefined && n === opts.failAt) throw new Error("exec cut");
					removed.push(e);
					const name = e.dir ? `${e.rel}/` : e.rel;
					return name !== opts.stuck && left.delete(name);
				},
				purgeEntries: async () => ({
					entries: [...purgeLeft].map((x) => {
						const [root, rel] = x.split(":") as [string, string];
						return { root: root as "claude" | "runner", rel };
					}),
					truncated: false,
				}),
				purge: async (_a: unknown, root: string, rels: string[]) => {
					opts.onPurge?.(++batches, root);
					calls.push(`purge:${root}`);
					let gone = 0;
					for (const rel of rels) {
						const x = `${root}:${rel}`;
						if (x !== opts.stuckPurge && purgeLeft.delete(x)) gone++;
					}
					return gone;
				},
			},
		};
	};
	let knowledgeOf: import("./knowledge.js").AcpKnowledge;
	let resetManager: typeof import("./managerReset.js").resetManager;

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO users (id, username, password_hash) VALUES (?, 'sin-manager', 'x')",
		).run(OTHER);
		const { registerAuthRoutes } = await import("../routes/auth.js");
		const pass = (_q: unknown, _r: unknown, next: () => void) => next();
		const r = express.Router();
		registerAuthRoutes(r, {
			limiters: { loginIp: pass, registerIp: pass, logoutIp: pass, authStatusIp: pass },
		} as never);
		const app = express();
		app.use("/api", express.json(), r);
		authServer = app.listen(0);
		authBase = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;
		const { AcpKnowledge } = await import("./knowledge.js");
		knowledgeOf = new AcpKnowledge(acp);
		({ resetManager } = await import("./managerReset.js"));
	});
	afterAll(() => {
		authServer?.close();
	});

	it("F5 home screen: default overview, stored per user, AJ §9.1 errors", async () => {
		expect((await status(OWNER)).homeScreen).toBe("overview");
		// Signed out: no preference in the answer at all.
		expect("homeScreen" in (await status(null))).toBe(false);
		expect(await putHome(OWNER, { homeScreen: "manager" })).toEqual({
			status: 200,
			json: { homeScreen: "manager" },
		});
		// Stored in the account: another browser context (a fresh status) sees it.
		expect((await status(OWNER)).homeScreen).toBe("manager");
		expect((await status(OTHER)).homeScreen).toBe("overview");
		for (const bad of [{}, { homeScreen: "x" }, { homeScreen: null }, { homeScreen: ["manager"] }])
			expect(await putHome(OWNER, bad)).toEqual({
				status: 400,
				json: { error: "bad-home-screen" },
			});
		// «Manager» without one: 409, nothing written.
		expect(await putHome(OTHER, { homeScreen: "manager" })).toEqual({
			status: 409,
			json: { error: "no-manager" },
		});
		expect((await status(OTHER)).homeScreen).toBe("overview");
		expect(await putHome(OTHER, { homeScreen: "overview" })).toEqual({
			status: 200,
			json: { homeScreen: "overview" },
		});
		expect((await status(OWNER)).homeScreen).toBe("manager");
		const unauth = await fetch(`${authBase}/api/auth/home-screen`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ homeScreen: "overview" }),
		});
		expect(unauth.status).toBe(401);
		await putHome(OWNER, { homeScreen: "overview" });
	});

	it("M2 reset context: contextEpoch up; nothing else changes", async () => {
		plantKnowledge("M2 anotada");
		const before = dump();
		const knowledge = spaceKnowledge();
		const e0 = epoch();
		const r = await reset({ scope: "context" });
		expect(r).toEqual({
			status: 200,
			json: {
				scope: "context",
				contextEpoch: e0 + 1,
				memoryFilesDeleted: 0,
				knowledgeArchived: 0,
				sessionFilesDeleted: 0,
			},
		});
		expect(epoch()).toBe(e0 + 1);
		expect(dump()).toEqual(before);
		expect(spaceKnowledge()).toEqual(knowledge);
		// Repeating it is harmless (CMP-14): one more, nothing else.
		expect((await reset({ scope: "context" })).json.contextEpoch).toBe(e0 + 2);
		const m = await fetch(`${base}/api/acp/manager`, { headers: { "x-test-user": OWNER } });
		expect(((await m.json()) as { contextEpoch: number }).contextEpoch).toBe(e0 + 2);
		expect(dump()).toEqual(before);
	});

	it("M3 reset memory: native memory deleted, space knowledge invalidated (rows kept); nothing else", async () => {
		plantKnowledge("M3 vigente", "current");
		plantKnowledge("M3 por verificar");
		const before = dump();
		const rows = spaceKnowledge();
		const live = rows.filter((k) => k.state === "current" || k.state === "unverified").length;
		expect(live).toBeGreaterThanOrEqual(2);
		const e0 = epoch();
		const { left, removed, files } = fakeFiles([
			"projects/-home-developer-workspace/memory/MEMORY.md",
			"projects/-home-developer-workspace/memory/trato.md",
			// A folder the Manager made inside its memory goes whole (#1275).
			"projects/-home-developer-workspace/memory/notas/",
		]);
		const r = await resetManager({ acp, knowledge: knowledgeOf, files }, OWNER, {
			scope: "memory",
			confirm: "reiniciar",
		});
		expect(r).toEqual({
			scope: "memory",
			contextEpoch: e0 + 1,
			memoryFilesDeleted: 3,
			knowledgeArchived: live,
			sessionFilesDeleted: 0,
		});
		expect(left.size).toBe(0);
		expect(removed).toContainEqual({
			rel: "projects/-home-developer-workspace/memory/notas",
			dir: true,
		});
		const after = spaceKnowledge();
		expect(after.map((k) => k.id)).toEqual(rows.map((k) => k.id));
		for (const k of after) expect(k.state).toBe("invalidated");
		expect(after.filter((k) => k.invalid_reason === "reinicio de memoria")).toHaveLength(live);
		expect(dump()).toEqual(before);
		// The history records each archive (the trigger's), so the change is traceable.
		const ev = db
			.prepare(
				"SELECT COUNT(*) AS n FROM knowledge_events WHERE owner_user_id = ? AND project_id = ? AND actor = 'owner'",
			)
			.get(OWNER, SPACE) as { n: number };
		expect(ev.n).toBeGreaterThanOrEqual(live);
	});

	it("M4 each AJ §9.3 reset error: nothing changed", async () => {
		plantKnowledge("M4 vigente");
		const before = dump();
		const knowledge = spaceKnowledge();
		const e0 = epoch();
		expect(await reset({ scope: "everything" })).toEqual({
			status: 400,
			json: { error: "bad-scope" },
		});
		expect(await reset({})).toEqual({ status: 400, json: { error: "bad-scope" } });
		expect(await reset({ scope: "memory" })).toEqual({
			status: 400,
			json: { error: "confirm-required" },
		});
		expect(await reset({ scope: "memory", confirm: "Reiniciar " })).toEqual({
			status: 400,
			json: { error: "confirm-required" },
		});
		expect(await reset({ scope: "context" }, { user: OTHER })).toEqual({
			status: 404,
			json: { error: "no-manager" },
		});
		expect(await reset({ scope: "context" }, { agent: "manager" })).toEqual({
			status: 403,
			json: { error: "owner-only" },
		});
		// No container runs in this harness: «memoria completa» refuses, it never claims done.
		expect(await reset({ scope: "memory", confirm: "reiniciar" })).toEqual({
			status: 409,
			json: { error: "session-stopped" },
		});
		const run = managerRunning();
		try {
			expect(await reset({ scope: "context" })).toEqual({ status: 409, json: { error: "busy" } });
			const { left, files } = fakeFiles(["projects/p/memory/a.md"]);
			await expect(
				resetManager({ acp, knowledge: knowledgeOf, files }, OWNER, {
					scope: "memory",
					confirm: "reiniciar",
				}),
			).rejects.toMatchObject({ status: 409, code: "busy" });
			expect(left.size).toBe(1);
		} finally {
			endRun(run);
		}
		const stopped = fakeFiles(["projects/p/memory/a.md"], { running: false });
		await expect(
			resetManager({ acp, knowledge: knowledgeOf, files: stopped.files }, OWNER, {
				scope: "memory",
				confirm: "reiniciar",
			}),
		).rejects.toMatchObject({ status: 409, code: "session-stopped" });
		expect(stopped.left.size).toBe(1);
		// «Reiniciar contexto» does not need the session running.
		expect(epoch()).toBe(e0);
		expect(dump()).toEqual(before);
		expect(spaceKnowledge()).toEqual(knowledge);
	});

	it("M5 cut half-way: error reported, epoch not raised, retry completes", async () => {
		plantKnowledge("M5 vigente");
		const e0 = epoch();
		const live = () => spaceKnowledge().filter((k) => k.state !== "invalidated").length;
		const n = live();
		const before = dump();
		// The container's exec fails on the second file.
		const cut = fakeFiles(["projects/p/memory/a.md", "projects/p/memory/b.md"], { failAt: 2 });
		await expect(
			resetManager({ acp, knowledge: knowledgeOf, files: cut.files }, OWNER, {
				scope: "memory",
				confirm: "reiniciar",
			}),
		).rejects.toMatchObject({
			status: 502,
			code: "memory-delete-failed",
			detail: { step: "memory", memoryFilesDeleted: 1 },
		});
		expect(epoch()).toBe(e0);
		expect(live()).toBe(n);
		// The archive fails: the files are gone, the knowledge and the epoch stay.
		const broken = {
			archiveSpace: async () => {
				throw new Error("database is locked");
			},
		};
		await expect(
			resetManager({ acp, knowledge: broken, files: cut.files }, OWNER, {
				scope: "memory",
				confirm: "reiniciar",
			}),
		).rejects.toMatchObject({ status: 500, code: "knowledge-archive-failed" });
		expect(cut.left.size).toBe(0);
		expect(epoch()).toBe(e0);
		expect(live()).toBe(n);
		// Something still there after the deletes (#1275): never «done».
		const stuck = fakeFiles(["projects/p/memory/x.md", "projects/p/memory/notas/"], {
			stuck: "projects/p/memory/notas/",
		});
		await expect(
			resetManager({ acp, knowledge: knowledgeOf, files: stuck.files }, OWNER, {
				scope: "memory",
				confirm: "reiniciar",
			}),
		).rejects.toMatchObject({
			status: 502,
			code: "memory-delete-failed",
			detail: { step: "memory", memoryFilesDeleted: 1, memoryFilesLeft: 1 },
		});
		expect(epoch()).toBe(e0);
		expect(live()).toBe(n);
		// Repeating completes it, harmlessly.
		const r = await resetManager({ acp, knowledge: knowledgeOf, files: cut.files }, OWNER, {
			scope: "memory",
			confirm: "reiniciar",
		});
		expect(r).toEqual({
			scope: "memory",
			contextEpoch: e0 + 1,
			memoryFilesDeleted: 0,
			knowledgeArchived: n,
			sessionFilesDeleted: 0,
		});
		expect(live()).toBe(0);
		expect(dump()).toEqual(before);
	});

	it("M7 after M3 nothing archived reaches [st-contexto] or st know search", async () => {
		plantKnowledge("M7 idea vigente", "current");
		const asManager = async (q: string) => {
			const r = await fetch(`${base}/api/acp/knowledge?${q}`, {
				headers: { authorization: `Bearer ${acp.tokenFor(agentId.manager, "c:")}` },
			});
			expect(r.status).toBe(200);
			return ((await r.json()) as { entries: Array<{ title: string; state: string }> }).entries;
		};
		expect((await asManager("q=mnemotecnia&state=live")).length).toBeGreaterThan(0);
		const { files } = fakeFiles([]);
		await resetManager({ acp, knowledge: knowledgeOf, files }, OWNER, {
			scope: "memory",
			confirm: "reiniciar",
		});
		// `st know search` (state=live) brings nothing of before; the list neither.
		expect(await asManager("q=mnemotecnia&state=live")).toEqual([]);
		expect(await asManager("state=live")).toEqual([]);
		// Only `--all` shows them, as invalidated — the Manager's hook refuses `--all` (#1084).
		const all = await asManager("q=mnemotecnia&state=all");
		expect(all.length).toBeGreaterThan(0);
		for (const k of all) expect(k.state).toBe("invalidated");
		// [st-contexto] offers only current entries the person verified: none is left.
		const { offeredAutomatically } = await import("./knowledge.js");
		const rows = db
			.prepare(
				"SELECT state, verified_by FROM knowledge WHERE owner_user_id = ? AND project_id = ?",
			)
			.all(OWNER, SPACE) as Array<{ state: "invalidated"; verified_by: string | null }>;
		expect(rows.length).toBeGreaterThan(0);
		for (const k of rows) expect(offeredAutomatically(k)).toBe(false);
	});

	// ── The purge (8B.1-b §6; medicion-purga-8b1b §7.1 B3, B4, B7, B8) ──────
	const U = "0a1b2c3d-0000-4000-8000-00000000abcd";
	const LIST = [
		`claude:projects/p/${U}.jsonl`,
		`claude:projects/p/${U}`,
		"runner:log/m-41.ndjson",
		`runner:conv/${U}.json`,
		"runner:session.json",
	];
	/** The real AcpAgents and knowledge, with each step recorded in `calls`. */
	const traced = (
		calls: string[],
		hooks: { afterEpoch?: () => void; beforeEpoch?: () => void } = {},
	) => ({
		acp: {
			managerOf: (o: string) => acp.managerOf(o),
			hasRunning: (a: import("./agents.js").AgentRow) => acp.hasRunning(a),
			raiseContextEpoch: async (a: import("./agents.js").AgentRow) => {
				hooks.beforeEpoch?.();
				calls.push("epoch");
				const r = await acp.raiseContextEpoch(a);
				hooks.afterEpoch?.();
				return r;
			},
		},
		knowledge: {
			archiveSpace: async (o: string, s: string, why: string) => {
				calls.push("archive");
				return knowledgeOf.archiveSpace(o, s, why);
			},
		},
	});
	const MEMORY = { scope: "memory", confirm: "reiniciar" };

	it("B8 order: memory → archive → epoch → purge, every pattern by its root; B4 a repeat with nothing left is 0", async () => {
		const e0 = epoch();
		const f = fakeFiles(["projects/p/memory/a.md"], { purge: LIST });
		const r = await resetManager({ ...traced(f.calls), files: f.files }, OWNER, MEMORY);
		expect(r).toMatchObject({
			contextEpoch: e0 + 1,
			memoryFilesDeleted: 1,
			sessionFilesDeleted: 5,
		});
		expect(f.calls).toEqual(["memory", "archive", "epoch", "purge:claude", "purge:runner"]);
		expect(f.purgeLeft.size).toBe(0);
		const again = await resetManager({ ...traced([]), files: f.files }, OWNER, MEMORY);
		expect(again).toMatchObject({
			contextEpoch: e0 + 2,
			memoryFilesDeleted: 0,
			sessionFilesDeleted: 0,
		});
	});

	it("B5 · B8 a turn that starts before the epoch: 409 busy, the epoch stays and nothing of the purge runs", async () => {
		const e0 = epoch();
		let run = 0;
		const f = fakeFiles([], { purge: LIST });
		await expect(
			resetManager(
				{ ...traced(f.calls, { beforeEpoch: () => (run = managerRunning()) }), files: f.files },
				OWNER,
				MEMORY,
			),
		).rejects.toMatchObject({ status: 409, code: "busy" });
		endRun(run);
		expect(epoch()).toBe(e0);
		expect(f.calls).toEqual(["archive", "epoch"]);
		expect(f.purgeLeft.size).toBe(LIST.length);
	});

	it("B7 a turn that starts after the epoch, or between two batches: the purge stops with 409 busy and what it took; its log stays; a repeat completes", async () => {
		const e0 = epoch();
		let run = 0;
		// Right after the epoch: nothing purged.
		const f = fakeFiles([], { purge: LIST });
		await expect(
			resetManager(
				{ ...traced(f.calls, { afterEpoch: () => (run = managerRunning()) }), files: f.files },
				OWNER,
				MEMORY,
			),
		).rejects.toMatchObject({
			status: 409,
			code: "busy",
			detail: { step: "purge", contextEpoch: e0 + 1, sessionFilesDeleted: 0 },
		});
		endRun(run);
		expect(f.purgeLeft.size).toBe(LIST.length);
		// Between the transcripts and the runner's files: its m-<n>.ndjson is not touched.
		const g = fakeFiles([], {
			purge: LIST,
			onPurge: (batch) => {
				if (batch === 1) run = managerRunning();
			},
		});
		await expect(
			resetManager({ ...traced(g.calls), files: g.files }, OWNER, MEMORY),
		).rejects.toMatchObject({
			status: 409,
			code: "busy",
			detail: { step: "purge", contextEpoch: e0 + 2, sessionFilesDeleted: 2 },
		});
		expect(g.calls).toEqual(["archive", "epoch", "purge:claude"]);
		expect([...g.purgeLeft]).toEqual([
			"runner:log/m-41.ndjson",
			`runner:conv/${U}.json`,
			"runner:session.json",
		]);
		endRun(run);
		// The turn ended: repeating takes what was left.
		const r = await resetManager({ ...traced([]), files: g.files }, OWNER, MEMORY);
		expect(r).toMatchObject({ contextEpoch: e0 + 3, sessionFilesDeleted: 3 });
		expect(g.purgeLeft.size).toBe(0);
	});

	it("B3 · B4 the purge fails closed: an exec cut or a file left is 502 with the step and the count; a repeat completes", async () => {
		const e0 = epoch();
		const cut = fakeFiles([], {
			purge: LIST,
			onPurge: (batch) => {
				if (batch === 2) throw new Error("exec cut");
			},
		});
		await expect(
			resetManager({ ...traced([]), files: cut.files }, OWNER, MEMORY),
		).rejects.toMatchObject({
			status: 502,
			code: "purge-failed",
			detail: { step: "purge", contextEpoch: e0 + 1, sessionFilesDeleted: 2 },
		});
		// The epoch went up first: no conversation resumes a deleted transcript.
		expect(epoch()).toBe(e0 + 1);
		const stuck = fakeFiles([], { purge: LIST, stuckPurge: "runner:log/m-41.ndjson" });
		await expect(
			resetManager({ ...traced([]), files: stuck.files }, OWNER, MEMORY),
		).rejects.toMatchObject({
			status: 502,
			code: "purge-failed",
			detail: { step: "purge", sessionFilesDeleted: 4, sessionFilesLeft: 1 },
		});
		const r = await resetManager({ ...traced([]), files: cut.files }, OWNER, MEMORY);
		expect(r).toMatchObject({ sessionFilesDeleted: 3 });
		expect(cut.purgeLeft.size).toBe(0);
	});

	it("B6 «Reiniciar contexto» purges nothing", async () => {
		const f = fakeFiles(["projects/p/memory/a.md"], { purge: LIST });
		const r = await resetManager({ ...traced(f.calls), files: f.files }, OWNER, {
			scope: "context",
		});
		expect(r).toMatchObject({ scope: "context", sessionFilesDeleted: 0 });
		expect(f.calls).toEqual(["epoch"]);
		expect(f.purgeLeft.size).toBe(LIST.length);
		expect(f.left.size).toBe(1);
	});
});

describe("8B · CLI: st changes, st overview and reads with a project [#1085]", () => {
	// The real `st`, as the Manager runs it in its container, against this
	// harness's backend: the [#1117] block made the Manager and its space.
	const SPACE = "p-space";
	const T: Record<string, string> = {};
	// Where st keeps the parts of a long read (#1350): this block's own.
	const pagesTmp = mkdtempSync(path.join(os.tmpdir(), "st-e8b-pages-"));
	afterAll(() => rmSync(pagesTmp, { recursive: true, force: true }));
	/** Extra environment for the next st calls (ST_TZ, as the runner sets it for a Manager). */
	let stEnv: Record<string, string> = {};
	const st = async (key: string, ...args: string[]) => {
		const { execFile } = await import("node:child_process");
		const bin = new URL("../../../acp-runtime/bin/st", import.meta.url).pathname;
		return new Promise<{ code: number; out: string; err: string }>((resolve) =>
			execFile(
				process.execPath,
				[bin, ...args],
				{
					env: {
						...process.env,
						ST_URL: base,
						ST_TOKEN: acp.tokenFor(agentId[key.startsWith("arq") ? "arq-a" : "manager"], "c:"),
						ST_AGENT: key.startsWith("arq") ? "arq-a" : "manager",
						TMPDIR: pagesTmp,
						// The runner's mark of the profile; "plain": a Manager's token without it.
						ST_PROFILE: key === "plain" ? "" : "manager",
						...(key.startsWith("c:")
							? { ST_TOKEN: acp.tokenFor(agentId.manager, key), ST_AGENT: "manager" }
							: {}),
						...stEnv,
					},
				},
				(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
			),
		);
	};
	/** A turn of the Manager as its claim leaves it; `deliver` is the runner's `done`. */
	const managerRun = (conversation: string | null = null) =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id, conversation_id) VALUES (?, 'owner', 'manager', 'request', '(e8b cli)', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4, ?, ?)",
				)
				.run(OWNER, SPACE, conversation).lastInsertRowid,
		);
	const deliver = (id: number) => {
		db.prepare(
			"UPDATE agent_messages SET state = 'done', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(id);
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(id);
	};
	/** `st changes` inside a turn that is then delivered (the marker confirms). */
	const delivered = async (conversation: string | null, ...args: string[]) => {
		const run = managerRun(conversation);
		try {
			return await st(conversation ? `c:${conversation}` : "manager", "changes", ...args);
		} finally {
			deliver(run);
		}
	};
	const note = (task: string, text: string) =>
		db
			.prepare(
				"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data) VALUES (?, ?, 'owner', 'note', ?)",
			)
			.run(OWNER, Number(task), JSON.stringify({ note: text }));
	const markerRow = () =>
		JSON.stringify(
			db
				.prepare("SELECT * FROM manager_projects WHERE owner_user_id = ? AND project_id = ?")
				.get(OWNER, PA),
		);

	beforeAll(async () => {
		const put = await fetch(`${base}/api/acp/manager/projects`, {
			method: "PUT",
			headers: { "content-type": "application/json", "x-test-user": OWNER },
			body: JSON.stringify({ projectIds: [PA] }),
		});
		expect(put.status).toBe(200);
		const task = await ownerCall("POST", "/api/acp/tasks", { projectId: PA, title: "CLI tarea" });
		T.task = String(task.id ?? task.task?.id);
		const kn = await ownerCall("POST", "/api/acp/knowledge", {
			projectId: PA,
			title: "CLI decisión",
			text: "texto de la decisión del CLI",
			category: "decision",
			distinct: true,
		});
		T.knowledge = String(kn.id ?? kn.entry?.id);
		const topic = await ownerCall("POST", "/api/acp/conversations", {
			projectId: PA,
			title: "CLI tema",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8d01",
		});
		const msg = await ownerCall("POST", "/api/acp/messages", {
			to: "arq-a",
			body: "pedido del tema del CLI",
			conversationId: String(topic.id ?? topic.conversation?.id),
		});
		T.message = String(msg.id ?? msg.message?.id);
		const lunes = await ownerCall("POST", "/api/acp/conversations", {
			projectId: SPACE,
			title: "Lunes CLI",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8d02",
		});
		T.lunes = String(lunes.id ?? lunes.conversation?.id);
	});

	it("MK6 / MK7 / MK11 the first line says since when: none, the last delivered read and its conversation, or an invalid marker", async () => {
		db.prepare(
			"UPDATE manager_projects SET cursor = NULL, cursor_at = NULL, cursor_conversation_id = NULL WHERE owner_user_id = ? AND project_id = ?",
		).run(OWNER, PA);
		const first = await delivered(T.lunes, PA);
		expect(first.code, first.err).toBe(0);
		expect(first.out).toMatch(
			/^Proyecto p-a · sin consulta anterior: últimas 24 h, desde \d{4}-\d\d-\d\d \d\d:\d\d UTC hasta /,
		);
		expect(first.out).toContain("cuando se entregue esta respuesta");
		// By name too (AJ §9.4), unquoted words joined.
		const second = await delivered(null, "Proyecto", "p-a");
		expect(second.code, second.err).toBe(0);
		expect(second.out.split("\n")[0]).toMatch(
			/^Proyecto p-a · desde mi última consulta entregada: \d{4}-\d\d-\d\d \d\d:\d\d UTC \(conversación «Lunes CLI»\) hasta /,
		);
		// C3 (a): nothing happened, and it says so.
		expect(second.out).toContain("sin cambios en el período");
		const third = await delivered(null, PA);
		expect(third.out.split("\n")[0]).toContain("(fuera de una conversación)");
		db.prepare(
			"UPDATE manager_projects SET cursor = 'ilegible' WHERE owner_user_id = ? AND project_id = ?",
		).run(OWNER, PA);
		const bad = await delivered(null, PA);
		expect(bad.out.split("\n")[0]).toMatch(
			/^Proyecto p-a · marcador inválido \(¿base restaurada\?\): se repite desde .* UTC, las últimas 24 h, hasta /,
		);
	});

	it("8B.1-a R1 --since ayer|hoy are the days of ST_TZ (the person's zone), UTC's without one", async () => {
		const first = async (since: string) => {
			const r = await st("manager", "changes", PA, "--since", since);
			expect(r.code, r.err).toBe(0);
			return r.out.split("\n")[0];
		};
		const utc = (t: number) => `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
		// Kolkata: +05:30 all year, no DST to straddle.
		const off = 5.5 * 3600_000;
		const day = (t: number) => Date.parse(`${new Date(t).toISOString().slice(0, 10)}T00:00:00Z`);
		const kolkataToday = day(Date.now() + off) - off;
		const utcToday = day(Date.now());
		try {
			stEnv = { ST_TZ: "Asia/Kolkata" };
			expect(await first("hoy")).toContain(`período ${utc(kolkataToday)} hasta `);
			expect(await first("ayer")).toContain(
				`período ${utc(kolkataToday - 24 * 3600_000)} hasta ${utc(kolkataToday)}`,
			);
			// A zone Intl does not take: UTC, as with none.
			stEnv = { ST_TZ: "Mars/Olympus" };
			expect(await first("hoy")).toContain(`período ${utc(utcToday)} hasta `);
		} finally {
			stEnv = {};
		}
		expect(await first("ayer")).toContain(
			`período ${utc(utcToday - 24 * 3600_000)} hasta ${utc(utcToday)}`,
		);
	});

	it("C2 a task created in A without the Manager comes out in its next st changes --since last, labelled by origin", async () => {
		await delivered(null, PA);
		const t = await ownerCall("POST", "/api/acp/tasks", {
			projectId: PA,
			title: "Encargo directo",
		});
		const id = String(t.id ?? t.task?.id);
		db.prepare(
			"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data) VALUES (?, ?, 'arq-a', 'status', ?)",
		).run(OWNER, Number(id), JSON.stringify({ status: ["todo", "doing"] }));
		const r = await delivered(null, PA);
		expect(r.out).toContain("— tablero —");
		expect(r.out).toMatch(
			new RegExp(`\\[persona\\] \\S+ \\S+ UTC #${id} «Encargo directo»: creada`),
		);
		expect(r.out).toMatch(
			new RegExp(
				`\\[declarado @arq-a\\] \\S+ \\S+ UTC #${id} «Encargo directo»: status · status todo → doing`,
			),
		);
		expect(r.out).toMatch(/^ahora: nada pendiente ni sin ver$/m);
		// Delivered: the next one does not repeat it.
		expect((await delivered(null, PA)).out).not.toContain("Encargo directo");
	});

	it("C4 with a writer inserting while st changes runs, two delivered reads sum exactly the oracle: no repeats, none missing", async () => {
		await delivered(null, PA);
		const written: string[] = [];
		let stop = false;
		const writer = (async () => {
			for (let i = 0; !stop && i < 40; i++) {
				note(T.task, `w${i}`);
				written.push(`w${i}`);
				await new Promise((ok) => setTimeout(ok, 2));
			}
		})();
		const one = await delivered(null, PA);
		stop = true;
		await writer;
		const two = await delivered(null, PA);
		const seen = (out: string) => [...out.matchAll(/nota: (w\d+)/g)].map((m) => m[1]);
		const all = [...seen(one.out), ...seen(two.out)];
		expect(all.sort()).toEqual([...written].sort());
		expect(new Set(all).size).toBe(all.length);
	});

	it("MK5 a period (range, ayer, 7d) and st overview neither read nor move the marker; a bad --since stops before any request", async () => {
		const before = markerRow();
		const range = await st("manager", "changes", PA, "--since", "2026-11-20..2026-11-20");
		expect(range.code, range.err).toBe(0);
		expect(range.out.split("\n")[0]).toBe(
			"Proyecto p-a · período 2026-11-20 00:00 UTC hasta 2026-11-21 00:00 UTC (no usa ni mueve el marcador)",
		);
		expect(range.out).not.toContain("cuando se entregue");
		for (const since of ["ayer", "hoy", "7d", "12h", "2026-11-20T06:00:00Z.."])
			expect((await st("manager", "changes", PA, "--since", since)).code, since).toBe(0);
		// A blocked task is named under its project, with its reason (#1432).
		const blocked = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, title, assignee, blocked_reason, created_by, updated_by) VALUES (?, ?, 'Elegir proveedor', 'arq-a', 'espera tu decisión', 'owner', 'owner')",
				)
				.run(OWNER, PA).lastInsertRowid,
		);
		const o = await st("manager", "overview");
		db.prepare("UPDATE tasks SET status = 'done', blocked_reason = NULL WHERE id = ?").run(blocked);
		expect(o.code, o.err).toBe(0);
		expect(o.out).toMatch(/^proyectos autorizados \(1\); cuentas y tareas bloqueadas/);
		expect(o.out).toMatch(/^Proyecto p-a · último cambio \S+ \S+ UTC · \d+ tareas? bloqueadas?/m);
		expect(o.out).toContain(
			`\n  bloqueada #${blocked} «Elegir proveedor» (@arq-a): espera tu decisión\n`,
		);
		expect(o.out).not.toContain(PB);
		expect(markerRow()).toBe(before);
		for (const since of ["mañana", "2026-13-01", "2026-11-21..2026-11-20", "1..2..3"]) {
			const r = await st("manager", "changes", PA, "--since", since);
			expect(r.code, since).not.toBe(0);
			expect(r.err, since).toContain("período inválido");
		}
	});

	it("C8 a cut section is declared before its lines, with the exact period to ask for, which works as given", async () => {
		// The [#1082] block seeded 2026-11-20 as the busiest day in A.
		const r = await st("manager", "changes", PA, "--since", "2026-11-20..2026-11-20");
		const cut =
			/^ {2}… (\d+) más antiguos no detallados \(([^)]+)\): st changes (\S+) --since (\S+)$/m.exec(
				r.out,
			);
		expect(cut, r.out.slice(0, 400)).not.toBeNull();
		expect(Number(cut?.[1])).toBeGreaterThan(0);
		expect(r.out).toContain("— esperas de GitHub —");
		expect(r.out).toMatch(/ · \d+ eventos$/m);
		const again = await st("manager", "changes", cut?.[3] as string, "--since", cut?.[4] as string);
		expect(again.code, again.err).toBe(0);
	});

	it("C6 st task show|tree|list, st know search|show and st get take an authorised project; one not authorised fails as one that does not exist", async () => {
		const ok = [
			["task", "show", T.task, "--project", PA],
			["task", "tree", "--project", "Proyecto p-a"],
			["task", "list", "--project", PA],
			["task", "tree", T.task, "--project", PA],
			["know", "search", "CLI", "--project", PA],
			["know", "show", `k${T.knowledge}`, "--project", "Proyecto p-a"],
			["get", T.message, "--project", PA],
		];
		for (const args of ok) {
			const r = await st("manager", ...args);
			expect(r.code, `${args.join(" ")}: ${r.err}`).toBe(0);
		}
		expect((await st("manager", "task", "tree", "--project", PA)).out).toContain("CLI tarea");
		expect((await st("manager", "know", "search", "CLI", "--project", PA)).out).toContain(
			"CLI decisión",
		);
		for (const args of ok)
			for (const other of [PB, "p-no-existe"]) {
				const swapped = args.map((a) => (a === PA || a === "Proyecto p-a" ? other : a));
				const r = await st("manager", ...swapped);
				expect(r.code, swapped.join(" ")).toBe(1);
				expect(r.err, swapped.join(" ")).toContain("project-not-found");
				expect(r.err).not.toContain(SENT);
			}
		for (const [cmd, ...rest] of [
			["changes", PB],
			["changes", "p-no-existe"],
		]) {
			const r = await st("manager", cmd, ...rest);
			expect(r.err).toBe(
				"st: no hay un proyecto con ese id o nombre que puedas leer (project-not-found)\n",
			);
		}
	});

	it("#1350 a read past the Bash tool's 30 000 bytes comes in parts under them; st page gives the rest of THAT read, whole", async () => {
		await delivered(null, PA);
		const t0 = new Date().toISOString();
		const t = await ownerCall("POST", "/api/acp/tasks", {
			projectId: PA,
			title: `Larga ${"t".repeat(120)}`,
		});
		const task = String(t.id ?? t.task?.id);
		const tokens = Array.from({ length: 90 }, (_, i) => `p${String(i).padStart(2, "0")}`);
		for (const k of tokens) note(task, `${k} ${"x".repeat(300)}`);
		// The production case: a --since last of a busy day, its marker pending.
		const r = await delivered(null, PA);
		expect(r.code, r.err).toBe(0);
		expect(Buffer.byteLength(r.out)).toBeLessThan(30_000);
		const first = /^— parte 1 de (\d+): sigue con st page ([0-9a-f]{16}) 2 —\n$/m.exec(r.out);
		expect(first, r.out.slice(-300)).not.toBeNull();
		const [total, id] = [Number(first?.[1]), first?.[2] as string];
		expect(total).toBeGreaterThan(1);
		let whole = r.out.slice(0, first?.index);
		for (let n = 2; n <= total; n++) {
			const p = await st("manager", "page", id, String(n));
			expect(p.code, p.err).toBe(0);
			expect(Buffer.byteLength(p.out)).toBeLessThan(30_000);
			const tail =
				n < total
					? `— parte ${n} de ${total}: sigue con st page ${id} ${n + 1} —\n`
					: `— parte ${n} de ${total}: fin —\n`;
			expect(p.out.endsWith(tail), p.out.slice(-200)).toBe(true);
			whole += p.out.slice(0, -tail.length);
		}
		// Every line once, none lost at a cut, and the end of the read is there.
		expect([...whole.matchAll(/nota: (p\d\d) /g)].map((m) => m[1])).toEqual(tokens.toReversed());
		expect(whole).toMatch(/^ahora: /m);
		expect(whole).toContain("cuando se entregue esta respuesta");
		// A part is that read, not a new one: the delivered read moved the marker once.
		expect((await delivered(null, PA)).out).not.toContain("nota: p");
		// Without the runner's mark (anyone else, their pipes and redirections): whole, never a part.
		const plain = await st("plain", "changes", PA, "--since", t0);
		expect(plain.code, plain.err).toBe(0);
		expect(Buffer.byteLength(plain.out)).toBeGreaterThan(30_000);
		expect(plain.out).not.toContain("— parte ");
		expect([...plain.out.matchAll(/nota: (p\d\d) /g)]).toHaveLength(tokens.length);
		// Past its hour, a kept output is refused and deleted, even with no later read to sweep it.
		const kept = path.join(pagesTmp, `st-pages-${process.getuid?.() ?? "u"}`, `${id}.json`);
		expect(existsSync(kept)).toBe(true);
		const old = new Date(Date.now() - 3_601_000);
		utimesSync(kept, old, old);
		const late = await st("manager", "page", id, "2");
		expect(late.code).toBe(1);
		expect(late.err).toContain("no hay una salida guardada");
		expect(existsSync(kept)).toBe(false);
		// st page opens only what it kept, by its own id.
		for (const args of [
			["page", "../../etc/passwd", "1"],
			["page", id, "0"],
			["page", id, String(total + 1)],
			["page", "0123456789abcdef", "1"],
		]) {
			const p = await st("manager", ...args);
			expect(p.code, args.join(" ")).not.toBe(0);
			expect(p.out, args.join(" ")).toBe("");
		}
	});

	it("8D st wait at | list | cancel: a reminder in a turn of the person's message, said in the profile's zone; refused in a line with the switch off", async () => {
		const tz = "America/Argentina/Buenos_Aires";
		await acp.setManagerProfile(OWNER, { proactive: false, timezone: tz });
		const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(
			new Date(Date.now() + 2 * 86_400_000),
		);
		const run = managerRun();
		try {
			const off = await st("manager", "wait", "at", `${day}T09:00`, "Llamar al contador");
			expect(off.code).toBe(1);
			expect(off.err).toContain("Avisos (#/manager/notices)");
			await acp.setManagerProfile(OWNER, { proactive: true });
			const r = await st("manager", "wait", "at", `${day}T23:30`, "Llamar al contador");
			expect(r.code, r.err).toBe(0);
			expect(r.out).toMatch(
				/^recordatorio #\d+ · (lun|mar|mié|jue|vie|sáb|dom) \d\d-\d\d, 08:00 \(America\/Argentina\/Buenos_Aires\) · cae en el horario de silencio: llega al terminar la franja · «Llamar al contador»\n/,
			);
			const id = /#(\d+)/.exec(r.out)?.[1] as string;
			const list = await st("manager", "wait", "list");
			expect(list.out).toContain(`recordatorio #${id} · `);
			expect(list.out).toContain("«Llamar al contador» · abierto");
			const c = await st("manager", "wait", "cancel", id);
			expect(c.out).toContain(`recordatorio #${id}`);
			expect(c.out).toContain("cancelado");
			const bad = await st("manager", "wait", "at", "mañana", "x");
			expect(bad.code).toBe(1);
			expect(bad.err).toContain("AAAA-MM-DDTHH:MM");
		} finally {
			deliver(run);
			db.prepare("DELETE FROM external_waits WHERE kind = 'at'").run();
			db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		}
	});

	it("another agent gets st changes and st overview refused in a line", async () => {
		for (const args of [["changes", PA], ["overview"]]) {
			const r = await st("arq-a", ...args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("solo el Manager lo usa (manager-only)");
		}
	});
});
