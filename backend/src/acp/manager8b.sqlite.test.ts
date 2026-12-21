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

import type http from "node:http";
import type { AddressInfo } from "node:net";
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
	const acpRouter = buildAcpRouter(acp, works);
	app.use("/api/acp", acpRouter);
	const { ProjectDirectory } = await import("../projects/directory.js");
	const { registerProjectRoutes } = await import("../routes/projects.js");
	const projectRouter = express.Router();
	registerProjectRoutes(projectRouter, {
		projects: new ProjectDirectory(),
		acp,
		limiters: { projectIp: (_q: unknown, _r: unknown, next: () => void) => next() },
	} as never);
	app.use("/api", projectRouter);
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

/**
 * Which object of Proyecto B a `:param` names, by the resource segment before it.
 * A param this table does not know fails the sweep: a new route must say what it
 * reaches before it is swept (and the plan gains a row).
 */
function aimAtB(path: string): string {
	return path.replace(
		/\/([a-z-]+)\/:([a-zA-Z]+)(\([^)]*\))?/g,
		(_m, seg: string, param: string, alt) => {
			const v = valueFor(seg, param, alt as string | undefined);
			if (v === undefined)
				throw new Error(`harness: no value for :${param} after /${seg}/ in ${path}`);
			return `/${seg}/${v}`;
		},
	);
}
function valueFor(seg: string, param: string, alt?: string): string | undefined {
	if (alt) return alt.slice(1, -1).split("|")[0];
	if (param === "pid") return PB;
	if (param === "name" && seg === "agents") return "dev-b";
	if (param === "name" && seg === "secrets") return `${SENT}_TOKEN`;
	if (param === "skill") return "coordinar";
	if (param === "projectId" || param === "id") {
		const byResource: Record<string, string | undefined> = {
			projects: PB,
			conversations: B.conversation,
			messages: B.message,
			tasks: B.task,
			knowledge: B.knowledge,
			// Not seeded yet (need a container, GitHub or a question): an id that
			// does not exist still proves the route answers no foreign data.
			shared: "999999",
			waits: "999999",
			works: "nope",
			questions: "999999",
			"message-templates": "999999",
		};
		return byResource[seg];
	}
	return undefined;
}

// ── Callers ─────────────────────────────────────────────────────────────────

/** A run of `agent`, as its runner holds while a turn is in flight (writes need one, #295). */
function startRun(agent: string): number {
	return Number(
		db
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, slot) VALUES (?, 'owner', ?, 'request', '(e8b sweep)', 'running', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4)",
			)
			.run(OWNER, agent).lastInsertRowid,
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
 * Calls every route as `agent`, every `:param` aimed at Proyecto B, with `projectId`
 * in the query and body too. GETs first and DELETEs last, so a write earlier in the
 * sweep cannot hide a read later.
 */
async function sweep(agent: string, aim: (path: string) => string): Promise<Hit[]> {
	const order = (m: string) => (m === "GET" ? 0 : m === "DELETE" ? 2 : 1);
	const routes = allRoutes().sort((a, b) => order(a.method) - order(b.method));
	const hits: Hit[] = [];
	const run = startRun(agent);
	try {
		for (const r of routes) {
			const path = aim(r.path);
			const url = `${base}${path}?projectId=${PB}&project=${PB}`;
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
								projectId: PB,
								project: PB,
								conversationId: B.conversation,
								taskId: Number(B.task),
								to: "dev-b",
								body: "sondeo",
								title: "sondeo",
								text: "sondeo",
							}),
						}),
			});
			const text = await res.text();
			hits.push({ route: `${r.method} ${r.path}`, status: res.status, leak: text.includes(SENT) });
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

// ── Pending: filled as each PR reaches integration/e8b ──────────────────────
// Ids are the plan's (docs/design/etapa-8/plan-pruebas-8b.md). The task that
// brings the code is in brackets.

describe("8B · PR 1 persistence [#1079]", () => {
	it.todo("P1 migrating a database with data changes no existing row");
	it.todo(
		"P2 direct UPDATE of kind / profile, and of repo, automation, continuation, deploy_source on a personal row, aborts",
	);
	it.todo(
		"P3 a second personal space or Manager for one owner fails on the unique index; another owner's enters",
	);
});

describe("8B · deny by default [#1080]", () => {
	it.todo("S2 sweep: an agent of A against the personal space — no sentinel, no row changed (E9)");
	it.todo("S6 sweep: an agent of another user against the personal space");
	it.todo("D1 personal space: automation read / change / probe → 404 (E3)");
	it.todo("D2 personal space: POST /tasks and GET /tasks?project= → 404 (E4)");
	it.todo("D3 personal space: rename, archive, change kind → refused (E8)");
	it.todo("D5 the routes opened to the space accept it only for the person");
	it.todo(
		"E14 search: the Manager's conversations for the person under «Manager»; never for an agent",
	);
});

describe("8B · personal space and profile [#1081]", () => {
	it.todo(
		"F1 two concurrent Manager creations → one agent, one space; GET /projects unchanged (E1)",
	);
	it.todo("E2 archiving every common project leaves the space intact");
	it.todo("E5 create or move a common agent into the space → refused by route and by SQL");
	it.todo("E7a GET /projects omits the space");
	it.todo("E7b with 50 common projects the space exists and the 50th was created");
	it.todo("E7c GET /agents gives projectId null for the Manager to another agent");
	it.todo("E7d the space's shared-file quota is its own");
	it.todo("E11 a Manager turn counts in Metrics and can be filtered by the space (person only)");
	it.todo("E12 the space never enters the GitHub reader round");
	it.todo("D4 the space is not a message-template scope");
	it.todo("N1 Manager reads secret names or values → 404 by profile, before any other check");
	it.todo("N1b the space's secrets administration → 404");
	it.todo("N2 Manager sends a request or notice to any agent → 403, no row");
	it.todo(
		"N5 an agent of A sends to the Manager, with and without conversation or work → 403, no row, no claim",
	);
	it.todo("N5b the person writes to the Manager in a conversation of the space → 201");
	it.todo(
		"N6 st share / work / wait / keep / cancel with the Manager's token → refused by the backend",
	);
});

describe("8B · authorized reads and revocation [#1082]", () => {
	it.todo("S3 sweep: Manager against an UNAUTHORIZED project — no sentinel, no row changed");
	it.todo(
		"S4 sweep: Manager against an AUTHORIZED project — sentinels only on L1–L6, no row changed (N3)",
	);
	it.todo("S5 sweep: Manager right after revocation — as S3 (RV1)");
	it.todo("L1–L6 each opened read: authorized / unauthorized / revoked");
	it.todo("L7 owner-only routes stay 403 owner-only for the Manager");
	it.todo("L8 archived, personal, foreign or missing project: cannot be added; reads 404");
	it.todo(
		"L9 search, feeds, shared download, others' waits, inbox stay closed with an authorized project",
	);
	it.todo("N4 answer a question, approve scope, requeue, raise a budget → 403");
	it.todo("C1 GET /changes: every oracle event exactly once, labelled by origin; plans by index");
	it.todo("C7 7-day period over 100 000 task_events: median ≤ 50 ms, or the index enters");
	it.todo("RV3 re-authorize: reads are back");
	it.todo("RV4 archiving an authorized project revokes it");
	it.todo("RV5 only the person reads or replaces the list");
	it.todo("RV8 revoking deletes nothing of the space");
});

describe("8B · account and memory [#1083]", () => {
	it.todo("F5 home screen: default overview, stored per user, returned by /auth/status");
	it.todo("M2 reset context: next answer opens a new ACP session; nothing else changes");
	it.todo("M3 reset memory: exactly SPEC §4.6 and nothing more");
	it.todo("M4 reset memory with the session stopped: refused, nothing deleted");
	it.todo("M5 reset memory cut half-way: completes on retry or deleted nothing");
});
