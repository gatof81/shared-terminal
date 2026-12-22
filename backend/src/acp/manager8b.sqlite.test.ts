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

import { mkdtempSync, rmSync } from "node:fs";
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
	const acpRouter = buildAcpRouter(acp, works, new SharedStore(sharedRoot, 10 * 1024 * 1024));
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
	if (param === "projectId" || param === "id") {
		const byResource: Record<string, string | undefined> = {
			projects: t.pid,
			// Not seeded yet (need a container, GitHub or a question): an id that
			// does not exist still proves the route answers no foreign data.
			shared: "999999",
			waits: "999999",
			works: "nope",
			questions: "999999",
			"message-templates": "999999",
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
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, slot) VALUES (?, 'owner', ?, 'request', '(e8b sweep)', 'running', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4)",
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
// backup directory: migrateCheck.test.ts, "v59 (8B #1079, plan P1)".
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
	/** A run of the Manager as its claim leaves it: v59's profile guard wants `profile_attempt`. */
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

	it("N2 Manager sends a request or notice to any agent → 403 (AJ §9.3), no row", async () => {
		const run = managerRun();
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
					).toMatchObject({ status: 403, error: "manager-no-send" });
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
				cookie: `st_token=${jwt.sign({ sub: OWNER }, secret)}`,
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
	// The runner's contract (ajustes §2) is PR 6's: plan B10e/B10g, task #1084.
	it.todo("B10e new backend + runner on contract 2 → 204 for every agent");
	it.todo("B10g a developer agent claims as today on contract 3");
});

describe("8B · authorized reads, marker and revocation [#1082]", () => {
	it.todo("S3 sweep: Manager against an UNAUTHORIZED project (its name and id as sentinels too)");
	it.todo(
		"S4 sweep: Manager against an AUTHORIZED project — sentinels only on L1–L6, no row changed (N3)",
	);
	it.todo("S5 sweep: Manager right after revocation — as S3 (RV1)");
	it.todo(
		"L1–L6 each opened read: authorized / unauthorized / revoked; L6 = only itself and authorized agents",
	);
	it.todo("L7 owner-only routes stay 403 owner-only for the Manager");
	it.todo(
		"L8 changing the list with an archived, personal, foreign or missing project → 404, nothing written",
	);
	it.todo(
		"L9 search, feeds, shared download, others' waits, inbox stay closed with an authorized project",
	);
	it.todo("N4 answer a question, approve scope, requeue, raise a budget → 403");
	it.todo("N7 the person's Manager routes (AJ §9.3) with any agent token → 403 owner-only");
	it.todo("SF-01..SF-20 each surface of plan §3.1 in its three variants");
	it.todo("C1 GET /changes: every oracle event once, labelled; AJ §9.5 errors; plans by index");
	it.todo(
		"C7 7-day period over 100 000 task_events: median measured and recorded (sets the 50 ms / 40 000-row threshold, AJ §11.1)",
	);
	it.todo(
		"C8 st changes over seedBusyDay(): ≤ 100 lines per section, one line per wait, the cut declared with total, breakdown by kind and the exact period; the marker still confirms (AJ §11.3)",
	);
	it.todo("MK1 the marker never writes the person's read marks");
	it.todo("MK2 the read leaves a pending bound; the marker moves only on done of that message");
	it.todo(
		"MK3 failed / uncertain / requeued / cancelled / interruption report do not move the cursor",
	);
	it.todo("MK4 several reads in one turn: all from cursor, the last bound stays");
	it.todo("MK5 a period and the overview neither read nor move the marker");
	it.todo("MK6 no marker: current state and last 24 h, said so");
	it.todo("MK7 invalid marker: said so, repeated, not confirmed until next delivered");
	it.todo("MK10 two turns at once: only the last pending_message_id confirms");
	it.todo("MK11 two conversations: the second reads after the first and names it");
	it.todo("MK12 re-authorizing starts the marker from zero");
	it.todo("MK13 revoking deletes the row and its marker");
	it.todo("RV2 revoked by direct SQL mid-turn: the next read of that turn is 404 (no cache)");
	it.todo("RV6 re-authorize: reads are back");
	it.todo("RV7 archiving an authorized project revokes it");
	it.todo("RV8 only the person reads or replaces the list; a change publishes { type: agents }");
	it.todo("RV9 revoking deletes nothing of the space");
});

describe("8B · account and the two resets [#1083]", () => {
	it.todo("F5 home screen: default overview, stored per user, AJ §9.1 errors");
	it.todo("M2 reset context: contextEpoch up; nothing else changes");
	it.todo(
		"M3 reset memory: native memory deleted, space knowledge invalidated (rows kept); nothing else",
	);
	it.todo("M4 each AJ §9.3 reset error: nothing changed");
	it.todo("M5 cut half-way: error reported, epoch not raised, retry completes");
	it.todo("M7 after M3 nothing archived reaches [st-contexto] or st know search");
});
