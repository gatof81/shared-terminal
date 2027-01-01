/**
 * acp/acp.sqlite.test.ts — the ACP message API on the real
 * database module (a throwaway SQLite file): the real migrations, triggers
 * and indexes and the real router run. Docker is a stub; the caller is `x-test-user` (person) or
 * a real `acp1.` agent token.
 *
 * What it pins: a message's scope (direct vs Project Chat) and who decides
 * it, the reply's correlation and scope, the agent → agent loop guard,
 * idempotent sends, and what each feed shows.
 */

import { readdirSync, readFileSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { AcpTasks } from "./tasks.js";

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

let db: DatabaseSyncT;
let testDb: TestDb;

// The agent containers, for works (acp/works.ts runs three fixed scripts in
// them): what is on disk per session — directories, old ACP sessions, branches
// — and how the next exec behaves. Recognised by what each script does.
type Disk = { dirs: Set<string>; sessions: Set<string>; branches: Set<string> };
const disks = new Map<string, Disk>();
const diskOf = (sid: string) => {
	let d = disks.get(sid);
	if (!d) {
		d = { dirs: new Set(), sessions: new Set(), branches: new Set() };
		disks.set(sid, d);
	}
	return d;
};
const fx = {
	running: true,
	freeKb: 50 * 1024 * 1024,
	repo: true,
	/** The worktree add: "ok", fails ("fail": nothing made), "throw" after making it, "cut" making nothing, "half" (branch only). */
	create: "ok" as "ok" | "fail" | "throw" | "cut" | "half",
	calls: [] as string[],
	/** What the cleaning script reports (its reason lines, or removed / absent). */
	clean: ["removed"] as string[],
	/** HEADS (#1716): the `ref=` it says, and a work whose HEAD line is not a sha. */
	headsRef: "main",
	badHead: "",
};
const out = (s: string, exitCode = 0) => ({
	stdout: Buffer.from(s),
	stderr: Buffer.alloc(0),
	exitCode,
	truncated: false,
	timedOut: false,
});
const container = {
	runningContainerId: async (name: string) => (fx.running ? `cid-${name}` : null),
	execCapture: async (sid: string, cmd: string[]) => {
		const [script, , id, arg] = cmd.slice(2);
		const d = diskOf(sid);
		if (script.includes("free_kb")) {
			fx.calls.push(`preflight ${id} ${arg}`);
			if (!fx.repo) return out("not-a-repo\n");
			const lines = [`free_kb=${fx.freeKb}`];
			if (d.dirs.has(id)) lines.push("exists=directory");
			if (d.sessions.has(id)) lines.push("exists=session");
			if (d.branches.has(id)) lines.push("exists=branch");
			if (arg === "no-such-ref") lines.push(`bad-base=${arg}`);
			else
				lines.push(
					`base=${arg || "origin/main"}`,
					`sha=${arg === "v1" ? "1".repeat(40) : "b".repeat(40)}`,
				);
			return out(`${lines.join("\n")}\n`);
		}
		if (script.includes("worktree remove")) {
			fx.calls.push(`clean ${id} ${cmd[6]}`);
			const said = fx.clean;
			fx.clean = ["removed"];
			// "check" mode never removes, so it never says so.
			return out(`${said.filter((l) => cmd[6] === "remove" || l !== "removed").join("\n")}\n`);
		}
		if (script.includes("worktree add")) {
			fx.calls.push(`create ${id} ${arg}`);
			const mode = fx.create;
			fx.create = "ok";
			if (mode === "fail" || mode === "cut") {
				if (mode === "cut") throw new Error("exec stream cut");
				return out("", 6);
			}
			if (mode === "half") {
				d.branches.add(id);
				return out("", 6);
			}
			d.dirs.add(id);
			d.branches.add(id);
			if (mode === "throw") throw new Error("exec stream cut");
			return out("created\n");
		}
		if (script.includes("rev-list --left-right")) {
			// HEADS (#1716): $1 = the reference named, then the ids.
			const ids = cmd.slice(5);
			fx.calls.push(`heads ${id} ${ids.join(" ")}`);
			const lines = [`ref=${fx.headsRef}`];
			for (const w of ids)
				if (d.dirs.has(w))
					lines.push(
						`work=${w} ${w === fx.badHead ? "no-es-un-sha" : "c".repeat(40)} work/${w} 3\t1`,
					);
			return out(`${lines.join("\n")}\n`);
		}
		fx.calls.push(`inspect ${id}`);
		if (d.dirs.has(id))
			return out(d.branches.has(id) ? `state=ok\nsha=${"b".repeat(40)}\n` : "state=other\n");
		return out(d.branches.has(id) ? "state=branch-only\n" : "state=none\n");
	},
};
const realFetch = globalThis.fetch;
/** While set, every SELECT, DELETE, claim or task_events INSERT sent to the database (its SQL and params). */
let captured: Array<{ sql: string; params: unknown[] }> | null = null;
/** The next statement matching it fails with an unknown outcome (then it clears). */
let failOnce: RegExp | null = null;
// ── Every write publishes (CLAUDE.md → Invariants) ───
// A statement the code sends that changes agent_messages, agent_questions or
// acp_agents must be followed by an event of that table's kind: those events
// are what makes /ws/acp, push and the claim's wake-up complete, and a write
// with none is invisible to all three. Checked after each case on every write
// through dbQuery (the fixtures' own `db.prepare` writes are not the code's).
const PUBLISHED_TABLE =
	/^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(agent_messages|agent_questions|acp_agents)\b/i;
const EVENTS_OF: Record<string, readonly string[]> = {
	agent_messages: ["message", "deleted"],
	agent_questions: ["question", "deleted"],
	acp_agents: ["agents", "deleted"],
};
/** Each such write, and how many events had been published when it landed. */
const writes: Array<{ table: string; sql: string; at: number }> = [];
/** The type of every event AcpAgents published, in order. */
const published: string[] = [];

const bindOf = (params: unknown[]) =>
	params.map((p) => (typeof p === "boolean" ? Number(p) : p)) as Array<string | number | null>;

vi.mock("../db.js", async (orig) => {
	const real = (await orig()) as typeof import("../db.js");
	return {
		...real,
		dbQuery: async (sql: string, params: unknown[] = []) => {
			if (
				captured &&
				/^\s*(SELECT|WITH|DELETE|INSERT INTO task_events|UPDATE agent_messages SET state = 'running|UPDATE agent_messages INDEXED BY|UPDATE conversations AS c|INSERT OR IGNORE INTO agent_messages \(owner_user_id, from_id, to_id, kind, body, state, project_id, depth,\s+client_id, root_id|UPDATE agent_messages SET state = 'failed',\s+note = (?:'manager-revoked'|CASE WHEN NOT EXISTS \(SELECT 1 FROM manager_projects))/i.test(
					sql,
				)
			)
				captured.push({ sql, params });
			if (failOnce?.test(sql)) {
				failOnce = null;
				return Promise.reject(new Error("database: outcome unknown (test)"));
			}
			const r = await real.dbQuery(sql, params);
			const t = PUBLISHED_TABLE.exec(sql);
			if (t && Number(r.meta?.changes ?? 0) > 0)
				writes.push({ table: t[1].toLowerCase(), sql, at: published.length });
			return r;
		},
	};
});

const OWNER = "u-owner";
// The `attempts` a claim left on the row: what the runner names when it releases it.
const attemptOf = (id: number) =>
	(db.prepare("SELECT attempts FROM agent_messages WHERE id = ?").get(id) as { attempts: number })
		.attempts;
const OTHER = "u-other";
const SID = {
	arq: "11111111-1111-4111-8111-111111111111",
	dev: "22222222-2222-4222-8222-222222222222",
	solo: "33333333-3333-4333-8333-333333333333",
	alien: "44444444-4444-4444-8444-444444444444",
};
let base = "";
let server: http.Server;
let acp: import("./agents.js").AcpAgents;
const events: Array<{ owner: string; type: string; id?: number }> = [];
const tokens: Record<string, string> = {};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'other', 'x')").run(OTHER);
	for (const [k, sid] of Object.entries(SID))
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, k === "alien" ? OTHER : OWNER, k, `st-${sid.slice(0, 12)}`);
	for (const [pid, owner] of [
		["p-1", OWNER],
		["p-2", OWNER],
		["p-x", OTHER],
	])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, owner, `Proyecto ${pid}`, `c-${pid}`);

	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents({ ...acpConfigFromEnv("/nonexistent", 3001), maxDepth: 2 }, {} as never);
	const { AcpWorks } = await import("./works.js");
	const works = new AcpWorks(acp.config, container as never);
	acp.onEvent((_o, ev) => published.push(ev.type));
	acp.onEvent((owner, ev) =>
		events.push({ owner, type: ev.type, ...(ev.type === "message" ? { id: ev.message.id } : {}) }),
	);
	const arq = await acp.create(SID.arq, OWNER, "arquitecto", { projectId: "p-1" });
	const dev = await acp.create(SID.dev, OWNER, "developer", { projectId: "p-1" });
	const solo = await acp.create(SID.solo, OWNER, "solo");
	const alien = await acp.create(SID.alien, OTHER, "ajeno");
	for (const a of [arq, dev, solo, alien]) tokens[a.name] = acp.tokenFor(a.agent_id);
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, works)));
	// The project routes too (archiving refreshes the agents' cache, #209).
	const { ProjectDirectory } = await import("../projects/directory.js");
	const { registerProjectRoutes } = await import("./../routes/projects.js");
	const projectRouter = express.Router();
	registerProjectRoutes(projectRouter, {
		projects: new ProjectDirectory(),
		acp,
		limiters: { projectIp: (_q: unknown, _r: unknown, next: () => void) => next() },
	} as never);
	app.use("/api", projectRouter);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
});

afterEach(() => {
	const silent = writes.filter(
		(w) => !published.slice(w.at).some((type) => EVENTS_OF[w.table].includes(type)),
	);
	writes.length = 0;
	published.length = 0;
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

type Who = { user: string } | { agent: string; idle?: boolean };
/** `tokens` holds each agent's runner credential; its `st` speaks with the one of the session it is running in. */
function credential(agent: string, path: string): string {
	const token = tokens[agent];
	if (path.startsWith("/runner/") || agent.includes("@")) return token;
	const id = token.split(".")[1];
	const m = db
		.prepare(
			`SELECT m.context, m.conversation_id FROM acp_agents a JOIN agent_messages m ON m.owner_user_id = a.owner_user_id AND m.to_id = a.name
			 WHERE a.agent_id = ? AND m.state = 'running' ORDER BY m.slot LIMIT 1`,
		)
		.get(id) as { context: string | null; conversation_id: string | null } | undefined;
	return acp.tokenFor(id, m?.context ? `w:${m.context}` : `c:${m?.conversation_id ?? ""}`);
}
/**
 * An agent writes to the board or a work from within a run of its session
 * (#295: a credential with nothing running gets `execution-ended`). When the
 * case has none running, one is started for the call and removed after it, so
 * cases about something else need not stage a run around every write.
 */
async function inRun<T>(agent: string, fn: () => Promise<T>): Promise<T> {
	const id = tokens[agent]?.split(".")[1];
	const a = db
		.prepare("SELECT owner_user_id, name FROM acp_agents WHERE agent_id = ?")
		.get(id ?? "") as { owner_user_id: string; name: string } | undefined;
	const busy =
		a &&
		db
			.prepare(
				"SELECT 1 FROM agent_messages WHERE owner_user_id = ? AND to_id = ? AND state = 'running'",
			)
			.get(a.owner_user_id, a.name);
	if (!a || busy) return fn();
	const run = Number(
		db
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, slot) VALUES (?, 'owner', ?, 'request', '(test run)', 'running', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 4)",
			)
			.run(a.owner_user_id, a.name).lastInsertRowid,
	);
	try {
		return await fn();
	} finally {
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
	}
}
const actsOnBoard = (method: string, path: string) =>
	method !== "GET" && /^\/(tasks|works)(\/|$|\?)/.test(path);
async function call(
	who: Who,
	method: string,
	path: string,
	body?: unknown,
): Promise<{
	status: number;
	body: any;
	headers: Headers;
}> {
	if ("agent" in who && !who.idle && actsOnBoard(method, path))
		return inRun(who.agent, () => call({ ...who, idle: true }, method, path, body));
	const headers: Record<string, string> = { "content-type": "application/json" };
	if ("user" in who) headers["x-test-user"] = who.user;
	else headers.authorization = `Bearer ${credential(who.agent, path)}`;
	// As the runner of this build claims, unless the case says otherwise.
	if (path === "/runner/claim") body = { contract: 4, ...(body as object | undefined) };
	// …and as its runner settles or releases: naming the claim it holds now, unless
	// the case names one (#344).
	const run = /^\/runner\/messages\/(\d+)\/(result|release)$/.exec(path);
	if (run && !(body && typeof body === "object" && "attempt" in body))
		body = { attempt: attemptOf(Number(run[1])), ...(body as object | undefined) };
	const res = await realFetch(base + path, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}
const owner: Who = { user: OWNER };
const as = (agent: string): Who => ({ agent });
/** The real `st` CLI, as an agent runs it in its container. */
async function stCli(agent: string, ...args: string[]) {
	if (args[0] === "task" || args[0] === "work") return inRun(agent, () => stCliRaw(agent, ...args));
	return stCliRaw(agent, ...args);
}
async function stCliRaw(agent: string, ...args: string[]) {
	const { execFile } = await import("node:child_process");
	const bin = new URL("../../../acp-runtime/bin/st", import.meta.url).pathname;
	return new Promise<{ code: number; out: string; err: string }>((resolve) =>
		execFile(
			process.execPath,
			[bin, ...args],
			{
				env: {
					...process.env,
					ST_URL: base.replace(/\/api\/acp$/, ""),
					ST_TOKEN: credential(agent, ""),
					ST_AGENT: agent,
				},
			},
			(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
		),
	);
}

/** Runs one message of `agent` to completion as its runner would. */
async function work(agent: string, text = "ok") {
	const c = await call(as(agent), "POST", "/runner/claim");
	expect(c.status).toBe(200);
	const r = await call(as(agent), "POST", `/runner/messages/${c.body.id}/result`, {
		state: "done",
		text,
	});
	expect(r.status).toBe(200);
	return c.body;
}

describe("ACP messages: scope, replies, loop guard (v22)", () => {
	it("v22 is recorded and the agents carry their project", async () => {
		const v = db.prepare("SELECT version FROM schema_migrations WHERE version = 22").all();
		expect(v).toHaveLength(1);
		const r = await call(owner, "GET", "/agents");
		expect(
			r.body.map((a: { name: string; projectId: string | null }) => [a.name, a.projectId]),
		).toEqual([
			["arquitecto", "p-1"],
			["developer", "p-1"],
			["solo", null],
		]);
	});

	// The frontend and the e2e mock read /agents through `AcpAgentInfo`
	// (backend/src/wire.ts, #1519), which `agentView` is typed against; this
	// compares what the route answers at run time: a key added by a spread or
	// a conditional is not something the type sees.
	it("GET /agents answers exactly the fields wire.ts's AcpAgentInfo declares", async () => {
		const wire = readFileSync(path.resolve(__dirname, "../wire.ts"), "utf8");
		const decl = /^export interface AcpAgentInfo \{\n([\s\S]*?)^\}/m.exec(wire)?.[1];
		expect(decl).toBeDefined();
		const declared = [...(decl as string).matchAll(/^\t(\w+)\??:/gm)].map((m) => m[1]).sort();
		const r = await call(owner, "GET", "/agents");
		expect(r.status).toBe(200);
		for (const a of r.body as Array<Record<string, unknown>>)
			expect(Object.keys(a).sort()).toEqual(declared);
	});

	// #1524: the check's database read failing was answered 401 bad-agent-token,
	// which `st`'s browser proxy takes as final (it stops for good), with no log.
	it("a failed credential check is a 500, never a 401 that reads as a refused credential", async () => {
		const spy = vi.spyOn(acp, "verifyToken").mockRejectedValueOnce(new Error("database is locked"));
		try {
			const r = await call(as("solo"), "GET", "/agents");
			expect(r.status).toBe(500);
			expect(r.body.error).not.toBe("bad-agent-token");
		} finally {
			spy.mockRestore();
		}
		expect((await call(as("solo"), "GET", "/agents")).status).toBe(200);
	});

	it("a person's message is direct unless posted in a project the agent is in", async () => {
		const direct = await call(owner, "POST", "/messages", { to: "@solo", body: "hola" });
		expect(direct.status).toBe(201);
		expect(direct.body.project_id).toBeNull();
		expect(
			(await call(owner, "POST", "/messages", { to: "solo", body: "x", projectId: "p-1" })).body
				.error,
		).toBe("not-in-project");
		expect(
			(await call(owner, "POST", "/messages", { to: "arquitecto", body: "x", projectId: "p-x" }))
				.status,
		).toBe(404);
		const posted = await call(owner, "POST", "/messages", {
			to: "arquitecto",
			body: "diseñá X\n```\ncódigo\n```",
			projectId: "p-1",
		});
		expect(posted.status).toBe(201);
		expect(posted.body).toMatchObject({
			project_id: "p-1",
			depth: 0,
			from_id: "owner",
			body: "diseñá X\n```\ncódigo\n```",
		});
		await work("solo");
	});

	it("an agent's consult inherits the project scope; the reply comes back correlated in the same scope", async () => {
		const claimed = await call(as("arquitecto"), "POST", "/runner/claim");
		expect(claimed.body.project).toEqual({
			id: "p-1",
			name: "Proyecto p-1",
			agents: ["arquitecto", "developer"],
		});
		const consult = await call(as("arquitecto"), "POST", "/messages", {
			to: "@developer",
			body: "¿cuánto tarda?",
		});
		expect(consult.status).toBe(201);
		expect(consult.body).toMatchObject({ from_id: "arquitecto", project_id: "p-1", depth: 1 });
		// The same agent asking someone outside the project: direct, not posted in the project.
		const outside = await call(as("arquitecto"), "POST", "/messages", {
			to: "@solo",
			body: "privado",
		});
		expect(outside.body.project_id).toBeNull();
		await call(as("arquitecto"), "POST", `/runner/messages/${claimed.body.id}/result`, {
			state: "done",
			text: "pedido",
		});
		// The person's request produced no reply (only an agent's does).
		expect(
			db
				.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE reply_to = ?")
				.get(claimed.body.id),
		).toEqual({ n: 0 });
		const dev = await work("developer", "dos días");
		expect(dev.id).toBe(consult.body.id);
		const reply = db
			.prepare("SELECT * FROM agent_messages WHERE reply_to = ?")
			.get(consult.body.id) as Record<string, unknown>;
		expect(reply).toMatchObject({
			kind: "reply",
			from_id: "developer",
			to_id: "arquitecto",
			project_id: "p-1",
			depth: 0, // v25: the reply returns the asker to its own depth (request − 1)
			state: "pending",
		});
		expect(String(reply.body)).toContain("dos días");
		// The reply was pushed live like any row.
		expect(events.some((e) => e.type === "message" && e.id === reply.id)).toBe(true);
		// Finishing the reply ends the chain: no reply to a reply.
		const r = await work("arquitecto", "listo");
		expect(r.kind).toBe("reply");
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE reply_to = ?").get(r.id),
		).toEqual({ n: 0 });
		await work("solo");
		// The private consult's reply stays private.
		const priv = await work("arquitecto");
		expect(priv).toMatchObject({
			kind: "reply",
			from_id: "solo",
			reply_to: outside.body.id,
			project_id: null,
		});
	});

	it("agent → agent chains stop at ACP_MAX_DEPTH, and an agent cannot message itself", async () => {
		await call(owner, "POST", "/messages", { to: "arquitecto", body: "empezá", projectId: "p-1" });
		const a = await call(as("arquitecto"), "POST", "/runner/claim");
		expect(
			(await call(as("arquitecto"), "POST", "/messages", { to: "arquitecto", body: "yo" })).body
				.error,
		).toBe("self");
		const d1 = await call(as("arquitecto"), "POST", "/messages", {
			to: "developer",
			body: "nivel 1",
		});
		expect(d1.body.depth).toBe(1);
		await call(as("arquitecto"), "POST", `/runner/messages/${a.body.id}/result`, {
			state: "done",
			text: ".",
		});
		const b = await call(as("developer"), "POST", "/runner/claim");
		const d2 = await call(as("developer"), "POST", "/messages", {
			to: "arquitecto",
			body: "nivel 2",
		});
		expect(d2.body.depth).toBe(2);
		await call(as("developer"), "POST", `/runner/messages/${b.body.id}/result`, {
			state: "done",
			text: ".",
		});
		// d2 was queued before the reply to d1 (which is written when d1 finishes).
		const c = await call(as("arquitecto"), "POST", "/runner/claim");
		expect(c.body.depth).toBe(2);
		const d3 = await call(as("arquitecto"), "POST", "/messages", {
			to: "developer",
			body: "nivel 3",
		});
		expect(d3.status).toBe(409);
		expect(d3.body.error).toBe("depth-limit");
		await call(as("arquitecto"), "POST", `/runner/messages/${c.body.id}/result`, {
			state: "done",
			text: ".",
		});
		// drain
		for (const n of ["arquitecto", "developer", "arquitecto", "developer"]) {
			const x = await call(as(n), "POST", "/runner/claim");
			if (x.status === 200)
				await call(as(n), "POST", `/runner/messages/${x.body.id}/result`, {
					state: "done",
					text: ".",
				});
		}
	});

	it("a retried send with the same clientId is the same row, per recipient", async () => {
		const body = {
			body: "@arquitecto @developer revisen",
			projectId: "p-1",
			clientId: "cid-0001-abcdef",
		};
		const a1 = await call(owner, "POST", "/messages", { ...body, to: "arquitecto" });
		const a2 = await call(owner, "POST", "/messages", { ...body, to: "arquitecto" });
		const d1 = await call(owner, "POST", "/messages", { ...body, to: "developer" });
		expect(a1.status).toBe(201);
		expect(a2.status).toBe(200);
		expect(a2.body.replayed).toBe(true);
		expect(a2.body.id).toBe(a1.body.id);
		expect(d1.body.id).not.toBe(a1.body.id);
		expect(
			(await call(owner, "POST", "/messages", { ...body, to: "arquitecto", clientId: "x" })).body
				.error,
		).toBe("bad-client-id");
	});

	it("Project Chat shows only what was posted there; the individual chat shows the agent's whole inbox", async () => {
		const pf = await call(owner, "GET", "/projects/p-1/feed");
		expect(pf.status).toBe(200);
		expect(pf.body.agents.map((a: { name: string }) => a.name)).toEqual([
			"arquitecto",
			"developer",
		]);
		expect(pf.body.messages.every((m: { project_id: string }) => m.project_id === "p-1")).toBe(
			true,
		);
		expect(pf.body.messages.some((m: { body: string }) => m.body === "privado")).toBe(false);
		const af = await call(owner, "GET", "/agents/arquitecto/feed");
		expect(af.body.messages.some((m: { body: string }) => m.body === "privado")).toBe(true);
		expect(
			af.body.messages.some((m: { project_id: string | null }) => m.project_id === "p-1"),
		).toBe(true);
		expect(af.body.agent).toMatchObject({ name: "arquitecto", projectId: "p-1", running: [] });
		expect(af.body.agent.pending).toBe(
			db
				.prepare(
					"SELECT COUNT(*) AS n FROM agent_messages WHERE to_id = 'arquitecto' AND state = 'pending'",
				)
				.get()?.n,
		);
		// Another owner's project is the same 404 as a missing one; agents never read feeds.
		expect((await call(owner, "GET", "/projects/p-x/feed")).status).toBe(404);
		expect((await call(as("arquitecto"), "GET", "/projects/p-1/feed")).status).toBe(403);
		// …nor another owner's agent's messages.
		const other = await call({ user: OTHER }, "GET", "/messages");
		expect(other.body.every((m: { owner_user_id: string }) => m.owner_user_id === OTHER)).toBe(
			true,
		);
	});

	it("joining and leaving a project; a foreign project is refused", async () => {
		expect((await call(owner, "PATCH", "/agents/solo", { projectId: "p-x" })).status).toBe(404);
		const j = await call(owner, "PATCH", "/agents/solo", { projectId: "p-2" });
		expect(j.body).toMatchObject({ name: "solo", projectId: "p-2" });
		expect(events.at(-1)?.type).toBe("agents");
		const l = await call(owner, "PATCH", "/agents/solo", { projectId: null });
		expect(l.body.projectId).toBeNull();
		expect((await call(as("solo"), "PATCH", "/agents/solo", { projectId: "p-2" })).status).toBe(
			403,
		);
	});

	it("a name freed by a hard delete and taken again names the NEW agent", async () => {
		const fresh = "55555555-5555-4555-8555-555555555555";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'solo2', ?, 'running')",
		).run(fresh, OWNER, `st-${fresh.slice(0, 12)}`);
		await call(owner, "GET", "/agents"); // warms the cache with the old @solo
		const left = await call(owner, "POST", "/messages", { to: "solo", body: "quedó sin hacer" });
		db.prepare("DELETE FROM sessions WHERE session_id = ?").run(SID.solo); // cascade: the agent row goes
		await acp.create(fresh, OWNER, "solo");
		// What the deleted agent left pending is not inherited by the new one.
		expect((await call(owner, "GET", `/messages/${left.body.id}`)).body.state).toBe("failed");
		const sent = await call(owner, "POST", "/messages", { to: "solo", body: "¿quién sos?" });
		expect(sent.status).toBe(201);
		expect((await acp.byName(OWNER, "solo"))?.session_id).toBe(fresh);
		expect(await acp.bySession(SID.solo)).toBeNull();
	});

	it("questions: asked by the runner, answered once by the person only, delivered once; a restart orphans, never answers", async () => {
		await call(owner, "POST", "/messages", {
			to: "developer",
			body: "decidí vos",
			projectId: "p-1",
		});
		const m = await call(as("developer"), "POST", "/runner/claim");
		const form = {
			mode: "form",
			message: "¿Base de datos?",
			requestedSchema: { type: "object", properties: {} },
		};
		const q = await call(as("developer"), "POST", "/runner/questions", {
			messageId: m.body.id,
			request: form,
		});
		expect(q.status).toBe(201);
		expect(q.body).toMatchObject({ state: "open", agent: "developer", message_id: m.body.id });
		// Visible where the message is: Project Chat, and the agent shows as waiting.
		const pf = await call(owner, "GET", "/projects/p-1/feed");
		expect(pf.body.questions.map((x: { id: number }) => x.id)).toContain(q.body.id);
		expect(pf.body.agents.find((a: { name: string }) => a.name === "developer").waitingInput).toBe(
			true,
		);
		// Another agent cannot answer the person's question.
		expect(
			(
				await call(as("arquitecto"), "POST", `/questions/${q.body.id}/answer`, {
					action: "decline",
				})
			).status,
		).toBe(403);
		expect(
			(await call({ user: OTHER }, "POST", `/questions/${q.body.id}/answer`, { action: "decline" }))
				.status,
		).toBe(404);
		const a1 = await call(owner, "POST", `/questions/${q.body.id}/answer`, {
			action: "accept",
			content: { question_0: "SQLite" },
		});
		expect(a1.body.state).toBe("answered");
		const a2 = await call(owner, "POST", `/questions/${q.body.id}/answer`, {
			action: "accept",
			content: {},
		});
		expect(a2.status).toBe(409);
		const seen = await call(as("developer"), "GET", `/runner/questions/${q.body.id}`);
		expect(JSON.parse(seen.body.answer)).toEqual({
			action: "accept",
			content: { question_0: "SQLite" },
		});
		expect(
			(await call(as("developer"), "POST", `/runner/questions/${q.body.id}/delivered`)).body.state,
		).toBe("delivered");
		expect(
			(await call(as("developer"), "POST", `/runner/questions/${q.body.id}/delivered`)).status,
		).toBe(409);
		// A second question left open when the runner restarts: orphaned, not answered.
		const q2 = await call(as("developer"), "POST", "/runner/questions", {
			messageId: m.body.id,
			request: form,
		});
		const orphaned = await call(as("developer"), "POST", "/runner/questions-orphan", {
			note: "reinicio",
		});
		expect(orphaned.body.map((x: { id: number; state: string }) => [x.id, x.state])).toEqual([
			[q2.body.id, "orphaned"],
		]);
		expect(
			(await call(owner, "POST", `/questions/${q2.body.id}/answer`, { action: "decline" })).body,
		).toMatchObject({
			error: "not-open",
			state: "orphaned",
		});
		expect(events.some((e) => e.type === "question")).toBe(true);
		await call(as("developer"), "POST", `/runner/messages/${m.body.id}/result`, {
			state: "done",
			text: ".",
		});
	});

	it("Conectar cuenta: only the adapter's safe terminal-auth commands, run in a tab of the agent's session", async () => {
		const ADAPTER_SCRIPT =
			"/opt/st-acp/claude-acp-0.108.0/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js";
		const createTab = vi.fn(async (_sid: string, _label?: string, _cmd?: string) => ({
			tabId: "tab-login",
		}));
		(acp as unknown as { docker: unknown }).docker = { createTab };
		const reported = await call(as("arquitecto"), "POST", "/runner/auth-methods", {
			methods: [
				// What claude-agent-acp 0.108.0 really advertises (dist/auth-methods.js:
				// `[process.execPath, script, ...method.args]`); its script path sits
				// under the scoped package, so it carries an "@".
				{
					id: "claude-ai-login",
					name: "Claude Subscription",
					terminal: {
						command: "/usr/bin/node",
						args: [ADAPTER_SCRIPT, "--cli", "auth", "login", "--claudeai"],
						label: "Claude Login",
					},
				},
				{
					id: "console-login",
					name: "Anthropic Console",
					terminal: {
						command: "/usr/bin/node",
						args: [ADAPTER_SCRIPT, "--cli", "auth", "login", "--console"],
						label: "Anthropic Console Login",
					},
				},
				{
					id: "evil",
					name: "x",
					terminal: { command: "/usr/bin/sh", args: ["-c", "rm -rf ~; echo"] },
				},
				{ id: "bad-path", name: "x", terminal: { command: "/tmp/x", args: [] } },
			],
		});
		expect(reported.status).toBe(204);
		const ag = (await call(owner, "GET", "/agents")).body.find(
			(a: { name: string }) => a.name === "arquitecto",
		);
		expect(ag.loginMethods).toEqual([
			{ id: "claude-ai-login", name: "Claude Subscription", description: "" },
			{ id: "console-login", name: "Anthropic Console", description: "" },
		]);
		expect(
			(await call(owner, "POST", "/agents/arquitecto/login", { methodId: "evil" })).status,
		).toBe(404);
		expect(
			(
				await call(as("arquitecto"), "POST", "/agents/arquitecto/login", {
					methodId: "claude-ai-login",
				})
			).status,
		).toBe(403);
		const r = await call(owner, "POST", "/agents/arquitecto/login", {
			methodId: "claude-ai-login",
		});
		expect(r.status).toBe(201);
		expect(r.body).toEqual({ sessionId: SID.arq, tabId: "tab-login" });
		const [sid, label, line] = createTab.mock.calls[0]!;
		expect([sid, label]).toEqual([SID.arq, "Conectar cuenta"]);
		expect(
			line?.startsWith(`'/usr/bin/node' '${ADAPTER_SCRIPT}' '--cli' 'auth' 'login' '--claudeai'; `),
		).toBe(true);
	});

	/** Claims and finishes everything queued for these agents (replies included). */
	async function drain(...agents: string[]) {
		for (let progress = true; progress; ) {
			progress = false;
			for (const n of agents) {
				const x = await call(as(n), "POST", "/runner/claim");
				if (x.status !== 200) continue;
				progress = true;
				await call(as(n), "POST", `/runner/messages/${x.body.id}/result`, {
					state: "done",
					text: ".",
				});
			}
		}
	}
	const repliesTo = (id: number) =>
		db.prepare("SELECT * FROM agent_messages WHERE reply_to = ? ORDER BY id").all(id) as Array<
			Record<string, unknown>
		>;

	it("an agent's request that fails or is interrupted still answers its sender, once, correlated", async () => {
		await drain("arquitecto", "developer");
		await call(owner, "POST", "/messages", {
			to: "arquitecto",
			body: "coordiná",
			projectId: "p-1",
		});
		const a = await call(as("arquitecto"), "POST", "/runner/claim");
		const failing = await call(as("arquitecto"), "POST", "/messages", {
			to: "developer",
			body: "esto va a fallar",
		});
		const interrupted = await call(as("arquitecto"), "POST", "/messages", {
			to: "developer",
			body: "esto se interrumpe",
		});
		await call(as("arquitecto"), "POST", `/runner/messages/${a.body.id}/result`, {
			state: "done",
			text: ".",
		});
		const f = await call(as("developer"), "POST", "/runner/claim");
		expect(f.body.id).toBe(failing.body.id);
		const failed = { state: "failed", note: "prompt error: boom" };
		expect(
			(await call(as("developer"), "POST", `/runner/messages/${f.body.id}/result`, failed)).status,
		).toBe(200);
		// A runner that lost the answer posts the same result again: 409, no second notice.
		expect(
			(await call(as("developer"), "POST", `/runner/messages/${f.body.id}/result`, failed)).status,
		).toBe(409);
		const fr = repliesTo(failing.body.id);
		expect(fr).toHaveLength(1);
		expect(fr[0]).toMatchObject({
			kind: "reply",
			from_id: "developer",
			to_id: "arquitecto",
			state: "pending",
			project_id: "p-1",
			depth: 0,
		});
		expect(String(fr[0]!.body)).toContain("falló");
		expect(String(fr[0]!.body)).toContain("boom");
		expect(events.some((e) => e.type === "message" && e.id === fr[0]!.id)).toBe(true);

		const u = await call(as("developer"), "POST", "/runner/claim");
		expect(u.body.id).toBe(interrupted.body.id);
		await call(as("developer"), "POST", `/runner/messages/${u.body.id}/result`, {
			state: "uncertain",
			note: "runner restarted",
		});
		const notice = repliesTo(interrupted.body.id);
		expect(notice).toHaveLength(1);
		// Informing is not retrying: the notice tells the requester not to repeat
		// the request, and nothing re-sends it (still one request, still uncertain).
		expect(String(notice[0]!.body)).toContain("No lo repitas ni lo reenvíes");
		expect(
			db
				.prepare(
					"SELECT COUNT(*) AS n FROM agent_messages WHERE from_id = 'arquitecto' AND to_id = 'developer' AND body = 'esto se interrumpe'",
				)
				.get(),
		).toEqual({ n: 1 });
		expect((await call(owner, "GET", `/messages/${interrupted.body.id}`)).body.state).toBe(
			"uncertain",
		);
		// The person requeues it and it ends done: the real reply follows the notice.
		expect((await call(owner, "POST", `/messages/${u.body.id}/requeue`)).status).toBe(200);
		const again = await call(as("developer"), "POST", "/runner/claim");
		expect(again.body.id).toBe(interrupted.body.id);
		await call(as("developer"), "POST", `/runner/messages/${u.body.id}/result`, {
			state: "done",
			text: "hecho al fin",
		});
		const ur = repliesTo(interrupted.body.id);
		expect(ur.map((r) => r.note)).toEqual(["unfinished:uncertain", null]);
		expect(String(ur[1]!.body)).toContain("hecho al fin");
		await drain("arquitecto", "developer");
	});

	it("a person's message that fails gets no reply row (the person sees its state)", async () => {
		const m = await call(owner, "POST", "/messages", { to: "developer", body: "x" });
		const c = await call(as("developer"), "POST", "/runner/claim");
		expect(c.body.id).toBe(m.body.id);
		await call(as("developer"), "POST", `/runner/messages/${c.body.id}/result`, {
			state: "failed",
		});
		expect(repliesTo(m.body.id)).toHaveLength(0);
	});

	it("usage (#142): the adapter's report is kept per message as sent, known counters only; none = NULL", async () => {
		const turn = {
			usage: {
				inputTokens: 2,
				outputTokens: 4,
				cachedReadTokens: 0,
				cachedWriteTokens: 25831,
				totalTokens: 25837,
			},
			quota: {
				token_count: {
					totalTokens: 25837,
					inputTokens: 2,
					cachedInputTokens: 0,
					cachedWriteTokens: 25831,
					outputTokens: 4,
					reasoningOutputTokens: 0,
				},
				model_usage: [
					{
						model: "claude-opus-5-5",
						token_count: { totalTokens: 25837, inputTokens: 2, outputTokens: 4 },
					},
				],
			},
		};
		const m = await call(owner, "POST", "/messages", { to: "developer", body: "x" });
		const c = await call(as("developer"), "POST", "/runner/claim");
		expect(c.body.id).toBe(m.body.id);
		const r = await call(as("developer"), "POST", `/runner/messages/${c.body.id}/result`, {
			state: "done",
			text: "ok",
			usage: [{ ...turn, cost: { amount: 1, currency: "USD" } }, { usage: { inputTokens: -1 } }],
		});
		expect(r.status).toBe(200);
		expect(JSON.parse(r.body.usage_json)).toEqual([turn]);
		const n = await call(owner, "POST", "/messages", { to: "developer", body: "y" });
		await call(as("developer"), "POST", "/runner/claim");
		const r2 = await call(as("developer"), "POST", `/runner/messages/${n.body.id}/result`, {
			state: "uncertain",
		});
		expect(r2.body.usage_json).toBeNull();
		// A requeue starts a new run: an interrupted one's usage does not carry over to it.
		const u = await call(owner, "POST", "/messages", { to: "developer", body: "z" });
		await call(as("developer"), "POST", "/runner/claim");
		const r3 = await call(as("developer"), "POST", `/runner/messages/${u.body.id}/result`, {
			state: "uncertain",
			usage: [turn],
		});
		expect(JSON.parse(r3.body.usage_json)).toEqual([turn]);
		expect(r3.body.requeues).toBe(0);
		const q = await call(owner, "POST", `/messages/${u.body.id}/requeue`);
		expect(q.status).toBe(200);
		expect(q.body.usage_json).toBeNull();
		// Counted (v43): the requeue leaves `uncertain`, the count keeps it.
		expect(q.body.requeues).toBe(1);
	});

	it("a question names a message only if it is the asking agent's running one", async () => {
		const posted = await call(owner, "POST", "/messages", {
			to: "developer",
			body: "trabajo del proyecto",
			projectId: "p-1",
		});
		// @solo (re-created above) is not in p-1 and is not running that message.
		tokens.solo = acp.tokenFor((await acp.byName(OWNER, "solo"))!.agent_id);
		const q = await call(as("solo"), "POST", "/runner/questions", {
			messageId: posted.body.id,
			request: { mode: "form", message: "¿colado?", requestedSchema: { type: "object" } },
		});
		expect(q.status).toBe(201);
		expect(q.body.message_id).toBeNull();
		const pf = await call(owner, "GET", "/projects/p-1/feed");
		expect(pf.body.questions.map((x: { id: number }) => x.id)).not.toContain(q.body.id);
		// Still shown where it belongs: the asking agent's own chat.
		const sf = await call(owner, "GET", "/agents/solo/feed");
		expect(sf.body.questions.map((x: { id: number }) => x.id)).toContain(q.body.id);
		await call(as("solo"), "POST", `/runner/questions/${q.body.id}/withdrawn`);
		await drain("developer");
	});

	it("a hard delete closes the agent's queue, tells agent senders, orphans its questions and drops its token", async () => {
		const sid = "66666666-6666-4666-8666-666666666666";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'temp', ?, 'running')",
		).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
		const temp = await acp.create(sid, OWNER, "temporal", { projectId: "p-1" });
		tokens.temporal = acp.tokenFor(temp.agent_id);
		const fromPerson = await call(owner, "POST", "/messages", { to: "temporal", body: "uno" });
		await call(owner, "POST", "/messages", { to: "arquitecto", body: "pedile", projectId: "p-1" });
		const a = await call(as("arquitecto"), "POST", "/runner/claim");
		const fromAgent = await call(as("arquitecto"), "POST", "/messages", {
			to: "temporal",
			body: "dos",
		});
		await call(as("arquitecto"), "POST", `/runner/messages/${a.body.id}/result`, {
			state: "done",
			text: ".",
		});
		const running = await call(as("temporal"), "POST", "/runner/claim");
		expect(running.body.id).toBe(fromPerson.body.id);
		const q = await call(as("temporal"), "POST", "/runner/questions", {
			messageId: running.body.id,
			request: { mode: "form", message: "?", requestedSchema: { type: "object" } },
		});
		expect((await call(as("temporal"), "GET", "/agents")).status).toBe(200); // token cached

		await acp.onPurged(sid);
		db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sid);

		const state = (id: number) =>
			(db.prepare("SELECT state FROM agent_messages WHERE id = ?").get(id) as { state: string })
				.state;
		expect(state(fromPerson.body.id)).toBe("failed");
		expect(state(fromAgent.body.id)).toBe("failed");
		expect(repliesTo(fromPerson.body.id)).toHaveLength(0);
		expect(repliesTo(fromAgent.body.id)).toMatchObject([
			{ to_id: "arquitecto", kind: "reply", note: "unfinished:failed", project_id: "p-1" },
		]);
		expect((await call(owner, "GET", "/agents/temporal/feed")).status).toBe(404);
		expect(
			(
				db.prepare("SELECT state FROM agent_questions WHERE id = ?").get(q.body.id) as {
					state: string;
				}
			).state,
		).toBe("orphaned");
		expect((await call(as("temporal"), "GET", "/agents")).status).toBe(401);
		await drain("arquitecto");
	});

	it("recipients: only the caller owner's agents, in the project when posted there", async () => {
		const unknown = await call(owner, "POST", "/messages", { to: "@nadie", body: "x" });
		expect(unknown.status).toBe(400);
		expect(unknown.body.error).toBe("unknown-recipient");
		expect(unknown.body.agents).not.toContain("ajeno");
		// Another owner's agent, the person and Shared Terminal are not recipients.
		for (const to of ["ajeno", "owner", "system"]) {
			expect((await call(owner, "POST", "/messages", { to, body: "x" })).status).toBe(400);
			expect((await call(as("arquitecto"), "POST", "/messages", { to, body: "x" })).status).toBe(
				400,
			);
		}
		expect(
			(await call(owner, "POST", "/messages", { to: "solo", body: "x", projectId: "p-1" })).body
				.error,
		).toBe("not-in-project");
		expect(
			(await call(owner, "POST", "/messages", { to: "developer", body: "x", projectId: "p-x" }))
				.status,
		).toBe(404);
	});

	it("clientId: concurrent retries are one row; a reused id with another sender, text or scope is 409, never someone else's row", async () => {
		const send = {
			to: "developer",
			body: "una vez",
			projectId: "p-1",
			clientId: "cid-race-000001",
		};
		const all = await Promise.all([1, 2, 3].map(() => call(owner, "POST", "/messages", send)));
		expect(all.map((r) => r.status).sort()).toEqual([200, 200, 201]);
		expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
		const count = () =>
			(
				db
					.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE client_id = ?")
					.get(send.clientId) as { n: number }
			).n;
		expect(count()).toBe(1);
		const otherText = await call(owner, "POST", "/messages", { ...send, body: "otra cosa" });
		expect(otherText.status).toBe(409);
		expect(otherText.body).toEqual({ error: "client-id-reused", id: all[0]!.body.id });
		expect((await call(owner, "POST", "/messages", { ...send, projectId: undefined })).status).toBe(
			409,
		);
		// An agent of the same owner reusing the person's id gets no replay of the person's
		// row: its key is its execution's (#509), a message of its own.
		await call(owner, "POST", "/messages", { to: "arquitecto", body: "trabajá", projectId: "p-1" });
		await drain("developer");
		const a = await call(as("arquitecto"), "POST", "/runner/claim");
		const byAgent = await call(as("arquitecto"), "POST", "/messages", {
			to: "developer",
			body: "una vez",
			clientId: send.clientId,
		});
		expect(byAgent.status).toBe(201);
		expect(byAgent.body.id).not.toBe(all[0]!.body.id);
		expect(count()).toBe(1);
		await call(as("arquitecto"), "POST", `/runner/messages/${a.body.id}/result`, {
			state: "done",
			text: ".",
		});
		await drain("arquitecto", "developer");
	});

	// #509: `st send`'s key is scoped to the execution that sends it.
	it("an agent's clientId: a retry in the same execution is the same row (secrets too); another execution, a new one", async () => {
		const TOKEN = "tok-509-send-abcdefgh";
		expect(
			(await call(owner, "POST", "/projects/p-1/secrets", { name: "TOK_509", value: TOKEN }))
				.status,
		).toBe(201);
		try {
			const run = async () => {
				await call(owner, "POST", "/messages", {
					to: "arquitecto",
					body: "seguí",
					projectId: "p-1",
				});
				return (await call(as("arquitecto"), "POST", "/runner/claim")).body.id as number;
			};
			const done = (id: number) =>
				call(as("arquitecto"), "POST", `/runner/messages/${id}/result`, {
					state: "done",
					text: ".",
				});
			const send = { to: "developer", body: `LGTM (${TOKEN})`, clientId: "a".repeat(40) };
			const first = await run();
			const one = await call(as("arquitecto"), "POST", "/messages", send);
			const again = await call(as("arquitecto"), "POST", "/messages", send);
			expect([one.status, again.status]).toEqual([201, 200]);
			expect(again.body).toMatchObject({ id: one.body.id, replayed: true });
			expect(one.body.body).toBe("LGTM ([secreto:TOK_509])");
			// The same key with other text in the same execution: refused, nothing written.
			expect(
				(await call(as("arquitecto"), "POST", "/messages", { ...send, body: "otra" })).body.error,
			).toBe("client-id-reused");
			await done(first);
			await drain("developer");
			const second = await run();
			const later = await call(as("arquitecto"), "POST", "/messages", send);
			expect(later.status).toBe(201);
			expect(later.body.id).not.toBe(one.body.id);
			await done(second);
			await drain("arquitecto", "developer");
		} finally {
			await call(owner, "DELETE", "/projects/p-1/secrets/TOK_509");
		}
	});

	it("model: the owner changes it; the runner gets it with every claim and reports what the adapter applied", async () => {
		const devOf = async () =>
			((await call(owner, "GET", "/agents")).body as Array<Record<string, unknown>>).find(
				(a) => a.name === "developer",
			)!;
		const before = await devOf();
		expect((await call(owner, "PATCH", "/agents/developer", { model: "Opus 5" })).status).toBe(400);
		expect((await call(owner, "PATCH", "/agents/developer", {})).status).toBe(400);
		expect(
			(await call(as("developer"), "PATCH", "/agents/developer", { model: "claude-opus-5-5" }))
				.status,
		).toBe(403);
		const p = await call(owner, "PATCH", "/agents/developer", { model: "claude-opus-5-5" });
		expect(p.status).toBe(200);
		// Only the model changed: the project membership is kept.
		expect(p.body).toMatchObject({ model: "claude-opus-5-5", projectId: before.projectId });
		const c = await call(as("developer"), "POST", "/runner/claim");
		expect(c.headers.get("x-st-model")).toBe("claude-opus-5-5");
		if (c.status === 200)
			await call(as("developer"), "POST", `/runner/messages/${c.body.id}/result`, {
				state: "done",
				text: ".",
			});
		expect(
			(
				await call(as("developer"), "POST", "/runner/model", {
					requested: "claude-opus-5-5",
					current: "claude-opus-5-5",
				})
			).status,
		).toBe(204);
		expect((await devOf()).modelApplied).toMatchObject({
			requested: "claude-opus-5-5",
			current: "claude-opus-5-5",
			error: null,
		});
		expect(events.some((e) => e.type === "agents")).toBe(true);
	});

	it("#296: an adapter's error (model, skills, effort) is shown redacted and on one line", async () => {
		const TOKEN = "tok-296-abcdefghij";
		expect(
			(await call(owner, "POST", "/projects/p-1/secrets", { name: "TOK_296", value: TOKEN }))
				.status,
		).toBe(201);
		try {
			const error = `fallo: --token ${TOKEN}\nsegunda línea\u202e\u0007 fin`;
			const said = "fallo: --token [secreto:TOK_296] segunda línea fin";
			for (const [path, body] of [
				["/runner/model", { requested: "claude-opus-5-5", current: null, error }],
				["/runner/skills", { hash: null, names: [], error }],
				["/runner/effort", { requested: "high", current: null, levels: [], error }],
			] as const)
				expect((await call(as("developer"), "POST", path, body)).status).toBe(204);
			const dev = (await call(owner, "GET", "/agents")).body.find(
				(a: { name: string }) => a.name === "developer",
			);
			expect(dev.modelApplied.error).toBe(said);
			expect(dev.skills.error).toBe(said);
			expect(dev.effortApplied.error).toBe(said);
			// Cut at 300 characters, not dropped.
			await call(as("developer"), "POST", "/runner/model", {
				requested: "claude-opus-5-5",
				error: "x".repeat(400),
			});
			const long = (await call(owner, "GET", "/agents")).body.find(
				(a: { name: string }) => a.name === "developer",
			).modelApplied.error as string;
			expect(Array.from(long)).toHaveLength(300);
		} finally {
			await call(owner, "DELETE", "/projects/p-1/secrets/TOK_296");
			await call(as("developer"), "POST", "/runner/model", { requested: "claude-opus-5-5" });
			await call(as("developer"), "POST", "/runner/skills", { hash: null, names: [] });
		}
	});

	it("#1706: the main checkout's report is kept as sent (memory only), malformed fields dropped, the line redacted", async () => {
		const TOKEN = "tok-1706-abcdefghij";
		expect(
			(await call(owner, "POST", "/projects/p-1/secrets", { name: "TOK_1706", value: TOKEN }))
				.status,
		).toBe(201);
		const dev = async () =>
			((await call(owner, "GET", "/agents")).body as Array<Record<string, unknown>>).find(
				(a) => a.name === "developer",
			)?.checkout;
		try {
			const at = "2026-12-30T15:20:00.000Z";
			const report = {
				state: "behind",
				reason: "refused",
				head: "a".repeat(40),
				target: "b".repeat(40),
				default: "main",
				behind: 3,
				summary: `atrasado · git no hizo el fast-forward: ${TOKEN}`,
				checkedAt: at,
				fetchedAt: at,
			};
			expect((await call(as("developer"), "POST", "/runner/checkout", report)).status).toBe(204);
			expect(await dev()).toEqual({
				...report,
				summary: "atrasado · git no hizo el fast-forward: [secreto:TOK_1706]",
			});
			// Without a known state, a date or a line: ignored (the last one stays).
			for (const bad of [
				{ ...report, state: "x" },
				{ ...report, checkedAt: "ayer" },
				{ ...report, summary: "" },
			])
				await call(as("developer"), "POST", "/runner/checkout", bad);
			expect(await dev()).toMatchObject({ state: "behind", behind: 3 });
			await call(as("developer"), "POST", "/runner/checkout", {
				...report,
				state: "not-repo",
				head: "no-sha",
				behind: -1,
				reason: "Con Espacios",
				summary: "no es repo",
			});
			expect(await dev()).toMatchObject({
				state: "not-repo",
				head: null,
				behind: null,
				reason: null,
			});
			// A session's own credential cannot report for the runner.
			expect((await call(owner, "POST", "/runner/checkout", report)).status).not.toBe(204);
		} finally {
			await call(owner, "DELETE", "/projects/p-1/secrets/TOK_1706");
		}
	});

	it("effort: stored per agent (default = NULL), sent with every claim, the adapter's report kept as sent", async () => {
		const sid = "77777777-7777-4777-8777-777777777777";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'ef', ?, 'running')",
		).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
		// At create: "default" is no pin (NULL), like leaving it out.
		const created = await acp.create(sid, OWNER, "esfuerzo", { effort: null });
		expect(created.effort).toBeNull();
		tokens.esfuerzo = acp.tokenFor(created.agent_id);
		const agentOf = async () =>
			((await call(owner, "GET", "/agents")).body as Array<Record<string, unknown>>).find(
				(a) => a.name === "esfuerzo",
			)!;
		const before = await agentOf();
		expect(before).toMatchObject({ effort: null, effortApplied: null });
		const claim = async () => {
			const c = await call(as("esfuerzo"), "POST", "/runner/claim");
			if (c.status === 200)
				await call(as("esfuerzo"), "POST", `/runner/messages/${c.body.id}/result`, {
					state: "done",
					text: ".",
				});
			return c.headers.get("x-st-effort");
		};
		expect(await claim()).toBe("default");
		for (const bad of ["High", "", 3, "x".repeat(33)])
			expect((await call(owner, "PATCH", "/agents/esfuerzo", { effort: bad })).status).toBe(400);
		expect(
			(await call(as("esfuerzo"), "PATCH", "/agents/esfuerzo", { effort: "high" })).status,
		).toBe(403);
		const p = await call(owner, "PATCH", "/agents/esfuerzo", { effort: "xhigh" });
		expect(p.status).toBe(200);
		// Only the effort changed: model and project are kept. The backend does not
		// judge the level: whether it exists for the model is the adapter's answer.
		expect(p.body).toMatchObject({
			effort: "xhigh",
			model: before.model,
			projectId: before.projectId,
		});
		expect(await claim()).toBe("xhigh");
		const report = {
			model: "claude-sonnet-5-5",
			requested: "xhigh",
			current: "high",
			levels: ["default", "low", "medium", "high"],
			error: "el adaptador no ofrece el nivel xhigh para este modelo",
		};
		expect((await call(as("esfuerzo"), "POST", "/runner/effort", report)).status).toBe(204);
		expect((await agentOf()).effortApplied).toMatchObject(report);
		// A report without `requested` is ignored; malformed levels become [].
		await call(as("esfuerzo"), "POST", "/runner/effort", { current: "low" });
		expect((await agentOf()).effortApplied).toMatchObject({ requested: "xhigh" });
		await call(as("esfuerzo"), "POST", "/runner/effort", { requested: "xhigh", levels: [1, 2] });
		expect((await agentOf()).effortApplied).toMatchObject({
			model: null,
			current: null,
			levels: [],
			error: null,
		});
		// "default" and null both clear the pin.
		expect(
			(await call(owner, "PATCH", "/agents/esfuerzo", { effort: "default" })).body,
		).toMatchObject({
			effort: null,
		});
		await call(owner, "PATCH", "/agents/esfuerzo", { effort: "low" });
		expect((await call(owner, "PATCH", "/agents/esfuerzo", { effort: null })).body).toMatchObject({
			effort: null,
		});
		expect(await claim()).toBe("default");
	});

	it("effort at create: the agent row starts with it", async () => {
		const sid = "88888888-8888-4888-8888-888888888888";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'ef2', ?, 'running')",
		).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
		expect((await acp.create(sid, OWNER, "con-effort", { effort: "max" })).effort).toBe("max");
	});

	it("/agents lists every message an agent is running, oldest first", async () => {
		const ids = [1, 2].map(
			(n) =>
				(
					db
						.prepare(
							"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state) VALUES (?, 'owner', 'solo', 'request', ?, 'running') RETURNING id",
						)
						.get(OWNER, `a la vez ${n}`) as { id: number }
				).id,
		);
		const solo = (await call(owner, "GET", "/agents")).body.find(
			(a: { name: string }) => a.name === "solo",
		);
		expect(solo.running).toEqual(ids);
		db.prepare(`UPDATE agent_messages SET state = 'done' WHERE id IN (${ids.join(",")})`).run();
	});

	it("events go only to the owner of the row", () => {
		expect(events.filter((e) => e.type === "message").every((e) => e.owner === OWNER)).toBe(true);
	});
});

// v24: an agent runs up to max_concurrency messages at once, one per slot. The
// claim is the whole distribution; a credential names the context it runs in.
describe("ACP slots: contexts, caps and attribution (v24)", () => {
	const SIDM = "99999999-9999-4999-8999-999999999999";
	let multi: import("./agents.js").AgentRow;
	const claim = (slot: number, context?: string) =>
		call(as("multi"), "POST", "/runner/claim", { slot, ...(context ? { context } : {}) });
	const settle = (id: number, text = ".") =>
		call(as("multi"), "POST", `/runner/messages/${id}/result`, { state: "done", text });
	const sendTo = (work?: string, body = "x") =>
		call(owner, "POST", "/messages", { to: "multi", body, ...(work ? { work } : {}) });

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'multi', ?, 'running')",
		).run(SIDM, OWNER, `st-${SIDM.slice(0, 12)}`);
		multi = await acp.create(SIDM, OWNER, "multi", { projectId: "p-1" });
		tokens.multi = acp.tokenFor(multi.agent_id);
		tokens["multi@d"] = acp.tokenFor(multi.agent_id, "c:");
		tokens["multi@a"] = acp.tokenFor(multi.agent_id, "w:a");
		tokens["multi@b"] = acp.tokenFor(multi.agent_id, "w:b");
		// Named contexts are works (v26): these two are active, as if created.
		for (const [id, port] of [
			["a", 20000],
			["b", 20100],
		])
			db.prepare(
				"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, base_sha, port_base, state, created_by) VALUES (?, ?, ?, 'p-1', ?, 'abc', ?, 'active', 'owner')",
			).run(OWNER, id, multi.agent_id, `work/${id}`, port);
	});

	it("v24 is recorded; an agent starts with one slot, which runs its works and its conversations in a row", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 24").get()).toBeTruthy();
		expect(multi.max_concurrency).toBe(1);
		const a = (await sendTo("a")).body;
		const d = (await sendTo()).body;
		// Past the cap: nothing to take, and told to close whatever session it keeps.
		const past = await claim(2);
		expect([past.status, past.headers.get("x-st-release")]).toEqual([204, "*"]);
		for (const m of [a, d]) {
			const c = await claim(1);
			expect(c.body.id).toBe(m.id);
			expect(c.headers.get("x-st-release")).toBeNull();
			await settle(m.id);
		}
		expect((await sendTo("Mal_Nombre")).body.error).toBe("bad-work-id");
		expect((await call(owner, "PATCH", "/agents/multi", { maxConcurrency: 9 })).status).toBe(400);
		expect((await call(owner, "PATCH", "/agents/multi", { maxConcurrency: "2" })).status).toBe(400);
		const p = await call(owner, "PATCH", "/agents/multi", { maxConcurrency: 2 });
		expect(p.body.maxConcurrency).toBe(2);
		// A work is its agent's: another one cannot be sent into it.
		await sendTo(undefined, "para que multi trabaje");
		const r = await call(as("multi"), "POST", "/runner/claim");
		expect(
			(await call(as("multi"), "POST", "/messages", { to: "developer", body: "y", work: "a" })).body
				.error,
		).toBe("work-not-yours");
		await settle(r.body.id);
		// …and the slot moves on, so the next test's keys are anyone's.
		await sendTo("b");
		await settle((await claim(1)).body.id);
	});

	it("slots are interchangeable: any takes a work or the main checkout, one running per key, caps in the claim", async () => {
		const m1 = (await sendTo(undefined, "default")).body;
		const m2 = (await sendTo("a", "a-1")).body;
		const m3 = (await sendTo("a", "a-2")).body;
		const m4 = (await sendTo("b", "b-1")).body;
		const c2 = await claim(2);
		expect(c2.body).toMatchObject({
			id: m1.id,
			slot: 2,
			context: null,
			sessionToken: tokens["multi@d"],
			work: null,
		});
		const c1 = await claim(1);
		expect(c1.body).toMatchObject({ id: m2.id, slot: 1, context: "a" });
		expect(c1.body.sessionToken).toBe(tokens["multi@a"]);
		expect(c1.body.work).toEqual({
			id: "a",
			branch: "work/a",
			dir: "/home/developer/workspace/.st/ctx/a",
			portBase: 20000,
		});
		// slot 2 busy: 409; slot 3 does not exist with max 2: nothing.
		expect((await claim(2)).status).toBe(409);
		expect((await claim(3)).status).toBe(204);
		// A third slot: m3 waits (a is running), m4 goes — slot 1 left b's session for a's.
		await call(owner, "PATCH", "/agents/multi", { maxConcurrency: 3 });
		const c3 = await claim(3);
		expect(c3.body).toMatchObject({ id: m4.id, slot: 3, context: "b" });
		expect((await call(as("multi"), "GET", "/runner/running?slot=1")).body.id).toBe(m2.id);
		await settle(m2.id);
		// A slot holding b's session open takes only b: m3 (a) is not for it.
		await settle(m4.id);
		expect((await claim(3, "b")).status).toBe(204);
		// …nor any other: a stays with slot 1, which may still hold its session.
		expect((await claim(3)).status).toBe(204);
		expect((await claim(1)).body.id).toBe(m3.id);
		await settle(m3.id);
		await settle(m1.id);
		await call(owner, "PATCH", "/agents/multi", { maxConcurrency: 2 });
	});

	it("the global cap (ACP_MAX_RUNNING) holds under concurrent claims", async () => {
		const prev = acp.config.maxRunning;
		acp.config.maxRunning = 1;
		try {
			await sendTo(undefined, "g1");
			await sendTo("a", "g2");
			const rs = await Promise.all([claim(1), claim(2), claim(1), claim(2)]);
			const got = rs.filter((r) => r.status === 200);
			expect(got).toHaveLength(1);
			acp.config.maxRunning = 6;
			const more = await Promise.all([claim(1), claim(2)]);
			expect([...got, ...more].filter((r) => r.status === 200)).toHaveLength(2);
			for (const r of [...got, ...more].filter((x) => x.status === 200)) await settle(r.body.id);
		} finally {
			acp.config.maxRunning = prev;
		}
	});

	it("st send is attributed by its credential: its session's running message, the reply goes back to it; an ended execution is refused", async () => {
		const md = (await sendTo(undefined, "default")).body;
		const ma = (await sendTo("a", "contexto a")).body;
		expect((await claim(1)).body.id).toBe(ma.id);
		expect((await claim(2)).body.id).toBe(md.id);
		const fromA = await call(as("multi@a"), "POST", "/messages", {
			to: "developer",
			body: "desde a",
		});
		expect(fromA.status).toBe(201);
		expect(fromA.body).toMatchObject({
			from_id: "multi",
			from_context: "a",
			context: null,
			depth: 1,
		});
		expect(fromA.body.project_id).toBeNull(); // ma is a direct message: the consult stays direct
		const fromD = await call(as("multi@d"), "POST", "/messages", {
			to: "developer",
			body: "desde default",
		});
		expect(fromD.body).toMatchObject({ from_context: null });
		// A session's credential never reaches the runner routes, nor the runner's any other.
		expect((await call(as("multi@a"), "POST", "/runner/claim", { slot: 2 })).body.error).toBe(
			"runner-only",
		);
		expect((await call(as("multi@a"), "POST", "/Runner/claim", { slot: 2 })).status).toBe(403);
		for (const [method, path] of [
			["POST", "/messages"],
			["GET", "/messages"],
			["GET", "/agents"],
			["POST", "/works"],
			["GET", "/tasks"],
		]) {
			const res = await realFetch(base + path, {
				method,
				headers: { authorization: `Bearer ${tokens.multi}`, "content-type": "application/json" },
				...(method === "POST" ? { body: JSON.stringify({ to: "developer", body: "x" }) } : {}),
			});
			expect(res.status).toBe(403);
			expect(((await res.json()) as { error: string }).error).toBe("session-credential-required");
		}
		// The developer answers the one from a: the reply lands in a.
		for (;;) {
			const d = await call(as("developer"), "POST", "/runner/claim");
			expect(d.status).toBe(200);
			await call(as("developer"), "POST", `/runner/messages/${d.body.id}/result`, {
				state: "done",
				text: "listo",
			});
			if (d.body.id === fromA.body.id) break;
		}
		const reply = db
			.prepare("SELECT context, to_id, kind FROM agent_messages WHERE reply_to = ?")
			.get(fromA.body.id) as { context: string; to_id: string; kind: string };
		expect(reply).toEqual({ context: "a", to_id: "multi", kind: "reply" });
		// a's execution ends: a process it left behind cannot send any more.
		await settle(ma.id);
		const late = await call(as("multi@a"), "POST", "/messages", { to: "developer", body: "tarde" });
		expect(late.status).toBe(409);
		expect(late.body.error).toBe("execution-ended");
		// …nor be taken for the next message of another work (b is not a).
		const mb = (await sendTo("b", "contexto b")).body;
		expect((await claim(1, "b")).body.id).toBe(mb.id);
		expect(
			(await call(as("multi@a"), "POST", "/messages", { to: "developer", body: "tarde 2" })).body
				.error,
		).toBe("execution-ended");
		await settle(mb.id);
		await settle(md.id);
		// The reply waiting in a: its slot moved on to b, so any slot takes it.
		const back = await claim(2);
		expect(back.body).toMatchObject({ kind: "reply", context: "a", reply_to: fromA.body.id });
		await settle(back.body.id);
	});

	it("a slot's restart orphans only its own questions; recovery runs in the interrupted message's slot and key", async () => {
		const m1 = (await sendTo(undefined, "q1")).body;
		const m2 = (await sendTo("a", "q2")).body;
		expect((await claim(1)).body.id).toBe(m1.id);
		expect((await claim(2)).body.id).toBe(m2.id);
		const q1 = await call(as("multi"), "POST", "/runner/questions", {
			messageId: m1.id,
			request: { message: "?" },
		});
		const q2 = await call(as("multi"), "POST", "/runner/questions", {
			messageId: m2.id,
			request: { message: "?" },
		});
		expect([q1.body.message_id, q2.body.message_id]).toEqual([m1.id, m2.id]);
		const o = await call(as("multi"), "POST", "/runner/questions-orphan", {
			slot: 2,
			note: "slot 2 reinició",
		});
		expect(o.body.map((q: { id: number }) => q.id)).toEqual([q2.body.id]);
		// Slot 2 judges ITS message uncertain; slot 1's keeps running.
		const interrupted = (slot: number, id: number, body: string | null = "[st-recovery] …") =>
			call(as("multi"), "POST", `/runner/messages/${id}/interrupted`, { slot, note: "x", body });
		// Only its own slot ends a run, and never without a report.
		expect((await interrupted(1, m2.id)).status).toBe(409);
		expect((await interrupted(2, m2.id, null)).status).toBe(400);
		expect((await call(as("multi"), "GET", "/runner/running?slot=2")).body.id).toBe(m2.id);
		const sys = await interrupted(2, m2.id);
		expect((await call(as("multi"), "GET", "/runner/running?slot=1")).body.id).toBe(m1.id);
		expect(sys.body).toMatchObject({
			slot: 2,
			context: "a",
			sessionToken: tokens["multi@a"],
			state: "running",
		});
		expect(db.prepare("SELECT state, note FROM agent_messages WHERE id = ?").get(m2.id)).toEqual({
			state: "uncertain",
			note: "x",
		});
		// Asked again (its answer was lost): the same report, never a second one.
		expect((await interrupted(2, m2.id)).body.id).toBe(sys.body.id);
		// The backend died between its two statements: the interrupted one is
		// found first, and the same call finishes it.
		db.prepare("UPDATE agent_messages SET state = 'running' WHERE id = ?").run(m2.id);
		expect((await call(as("multi"), "GET", "/runner/running?slot=2")).body.id).toBe(m2.id);
		expect((await interrupted(2, m2.id)).body.id).toBe(sys.body.id);
		expect((await call(as("multi"), "GET", "/runner/running?slot=2")).body.id).toBe(sys.body.id);
		await settle(sys.body.id);
		await settle(m1.id);
		await call(owner, "POST", `/questions/${q1.body.id}/answer`, { action: "cancel" });
	});
});

// v25: depth measures nesting only (a reply returns the asker to its depth);
// rounds are bounded per person's message (root_id, ACP_MAX_CHAIN).
describe("ACP chains: depth is nesting, rounds have a budget (v25)", () => {
	// Two agents of their own: earlier suites leave messages queued for theirs.
	beforeAll(async () => {
		for (const [name, sid] of [
			["ida", "aaaaaaaa-0000-4000-8000-00000000000a"],
			["vuelta", "bbbbbbbb-0000-4000-8000-00000000000b"],
		]) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			tokens[name] = acp.tokenFor((await acp.create(sid, OWNER, name)).agent_id);
		}
	});
	/** ida consults vuelta `rounds` times within one person's message. */
	async function rounds(n: number) {
		const root = (await call(owner, "POST", "/messages", { to: "ida", body: "coordiná" })).body;
		let cur = (await call(as("ida"), "POST", "/runner/claim")).body;
		expect(cur.id).toBe(root.id);
		const sent: Array<{ status: number; body: Record<string, unknown> }> = [];
		for (let i = 0; i < n; i++) {
			const ask = await call(as("ida"), "POST", "/messages", {
				to: "vuelta",
				body: `ronda ${i}`,
			});
			sent.push(ask);
			await call(as("ida"), "POST", `/runner/messages/${cur.id}/result`, {
				state: "done",
				text: ".",
			});
			if (ask.status !== 201) break;
			const d = await call(as("vuelta"), "POST", "/runner/claim");
			expect(d.body.id).toBe(ask.body.id);
			await call(as("vuelta"), "POST", `/runner/messages/${d.body.id}/result`, {
				state: "done",
				text: "ok",
			});
			cur = (await call(as("ida"), "POST", "/runner/claim")).body; // the reply
			expect(cur).toMatchObject({ kind: "reply", reply_to: ask.body.id, root_id: root.id });
		}
		if (sent.at(-1)?.status === 201)
			await call(as("ida"), "POST", `/runner/messages/${cur.id}/result`, {
				state: "done",
				text: ".",
			});
		return { root, sent, last: cur };
	}

	it("v25 is recorded", () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 25").get()).toBeTruthy();
	});

	it("a long run of consult/answer rounds keeps depth 1 and never meets the depth cap", async () => {
		// maxDepth is 2 in this suite: 8 rounds would have reached 16 before.
		const { root, sent, last } = await rounds(8);
		expect(sent.map((s) => s.status)).toEqual(Array(8).fill(201));
		expect(sent.map((s) => s.body.depth)).toEqual(Array(8).fill(1));
		expect(sent.every((s) => s.body.root_id === root.id)).toBe(true);
		expect(last.depth).toBe(0);
	});

	it("past ACP_MAX_CHAIN requests under one person's message, a send is refused; the person's next message is a new budget", async () => {
		const prev = acp.config.maxChain;
		acp.config.maxChain = 3;
		try {
			const { sent } = await rounds(4);
			expect(sent.map((s) => s.status)).toEqual([201, 201, 201, 409]);
			expect(sent[3].body.error).toBe("chain-budget");
			expect(String(sent[3].body.message)).toMatch(/esperá a la persona/);
			const again = await rounds(1);
			expect(again.sent[0].status).toBe(201);
		} finally {
			acp.config.maxChain = prev;
		}
	});
});

// v26: a named context exists only as a work, created by the backend (in the
// agent's container) before its first message.
describe("ACP works: creation, delegation (v26)", () => {
	const SIDW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const SIDV = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
	const create = (who: Who, id: string, extra: Record<string, unknown> = {}, agent = "obrero") =>
		call(who, "POST", "/works", { agent, id, ...extra });
	const row = (id: string) =>
		db.prepare("SELECT * FROM agent_works WHERE owner_user_id = ? AND id = ?").get(OWNER, id) as
			| { state: string; note: string | null; port_base: number; base_sha: string | null }
			| undefined;

	beforeAll(async () => {
		for (const [sid, name] of [
			[SIDW, "obrero"],
			[SIDV, "vecino"],
		]) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: "p-1" });
			tokens[name] = acp.tokenFor(a.agent_id);
			await acp.setMaxConcurrency(OWNER, name, 3);
		}
	});

	it("v26 is recorded; the person creates a work: worktree on work/<id>, ports, active", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 26").get()).toBeTruthy();
		const r = await create(owner, "st-42");
		expect(r.status).toBe(201);
		expect(r.body).toMatchObject({
			id: "st-42",
			agent: "obrero",
			projectId: "p-1",
			branch: "work/st-42",
			dir: "/home/developer/workspace/.st/ctx/st-42",
			baseSha: "b".repeat(40),
			portBase: 20000,
			state: "active",
			createdBy: "owner",
		});
		expect(fx.calls.slice(-2)).toEqual(["preflight st-42 ", `create st-42 ${"b".repeat(40)}`]);
		expect(r.body.base).toBe("origin/main");
		// The same POST again: the same work, nothing run in the container.
		fx.calls = [];
		const again = await create(owner, "st-42");
		expect(again.status).toBe(200);
		expect(again.body.portBase).toBe(20000);
		expect(fx.calls).toEqual([]);
		// The base, when given, is what the worktree starts from.
		expect((await create(owner, "st-43", { base: "v1" })).body.baseSha).toBe("1".repeat(40));
	});

	it("who may create: the person, or an agent of the recipient's project; caps and session first", async () => {
		const byAgent = await create(as("arquitecto"), "por-arq");
		expect(byAgent.status).toBe(201);
		expect(byAgent.body.createdBy).toBe("arquitecto");
		expect((await create(as("solo"), "por-solo")).body.error).toBe("work-other-project");
		expect((await create(as("ajeno"), "x-1")).body.error).toBe("unknown-recipient");
		// A one-slot agent may have works: they run in a row with the rest.
		expect((await create(owner, "dev-1", {}, "developer")).status).toBe(201);
		fx.running = false;
		try {
			expect((await create(owner, "parado")).status).toBe(409);
			expect((await create(owner, "parado")).body.error).toBe("session-not-running");
		} finally {
			fx.running = true;
		}
		expect(row("parado")).toBeUndefined();
		for (const [id, base] of [
			["Mal", undefined],
			["ok-1", "-x"],
			["ok-1", "a..b"],
			["ok-1", "main@{1}"],
		])
			expect((await create(owner, id as string, base ? { base } : {})).status).toBe(400);
		expect((await create(owner, "ok-1", { base: "no-such-ref" })).body.error).toBe("bad-base");
		// A work id is the owner's, for one agent, never reused.
		const other = await create(owner, "st-42", {}, "vecino");
		expect(other.status).toBe(409);
		expect(other.body).toMatchObject({ error: "work-exists" });
	});

	it("never over what is there; disk and repo are checked first — nothing is written", async () => {
		const d = diskOf(SIDW);
		d.sessions.add("e2p-a");
		d.dirs.add("e2p-b");
		d.branches.add("e2p-c");
		for (const [id, found] of [
			["e2p-a", "session"],
			["e2p-b", "directory"],
			["e2p-c", "branch"],
		]) {
			const r = await create(owner, id);
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({ error: "work-path-exists", found: [found] });
			expect(row(id)).toBeUndefined();
		}
		fx.freeKb = 1024 * 1024;
		try {
			const r = await create(owner, "lleno");
			expect(r.body).toMatchObject({ error: "low-disk", freeMb: 1024, minFreeMb: 20480 });
		} finally {
			fx.freeKb = 50 * 1024 * 1024;
		}
		fx.repo = false;
		try {
			expect((await create(owner, "sin-repo")).body.error).toBe("not-a-repo");
		} finally {
			fx.repo = true;
		}
		expect(row("lleno")).toBeUndefined();
	});

	it("an error or unknown outcome of the worktree add: the real state decides", async () => {
		// Made, but the answer was lost: active.
		fx.create = "throw";
		const lost = await create(owner, "perdido");
		expect(lost.status).toBe(201);
		expect(row("perdido")?.state).toBe("active");
		// Nothing made: stays creating, and the same POST creates it.
		fx.create = "cut";
		const cut = await create(owner, "cortado");
		expect(cut.status).toBe(409);
		expect(cut.body).toMatchObject({ error: "work-incomplete", found: "none" });
		await vi.waitFor(() => expect(row("cortado")?.note).toMatch(/repetí el pedido/));
		expect(row("cortado")?.state).toBe("creating");
		const retry = await create(owner, "cortado");
		expect(retry.status).toBe(201);
		expect(row("cortado")).toMatchObject({ state: "active", note: null });
		// Something else (a branch without its worktree): left as is, said, never replaced.
		fx.create = "half";
		const half = await create(owner, "a-medias");
		expect(half.body).toMatchObject({ error: "work-incomplete", found: "branch-only" });
		fx.calls = [];
		const again = await create(owner, "a-medias");
		expect(again.body).toMatchObject({ error: "work-incomplete", found: "branch-only" });
		expect(fx.calls).toEqual(["inspect a-medias"]);
		expect(row("a-medias")?.state).toBe("creating");
	});

	it("port blocks: the lowest free among the agent's works not cleaned, unique under concurrency", async () => {
		const ports = (
			db
				.prepare(
					"SELECT port_base FROM agent_works w JOIN acp_agents a ON a.agent_id = w.agent_id WHERE a.name = 'obrero' AND state != 'cleaned' ORDER BY port_base",
				)
				.all() as Array<{ port_base: number }>
		).map((r) => r.port_base);
		expect(new Set(ports).size).toBe(ports.length);
		expect(ports).toEqual(ports.map((_, i) => 20000 + 100 * i));
		// Concurrent creations never share a block.
		const rs = await Promise.all(["c-1", "c-2", "c-3"].map((id) => create(owner, id)));
		const got = rs.map((r) => r.body.portBase);
		expect(new Set(got).size).toBe(3);
		// A cleaned work frees its block; its id stays taken.
		db.prepare(
			"UPDATE agent_works SET state = 'cleaned' WHERE owner_user_id = ? AND id = 'st-42'",
		).run(OWNER);
		const reuse = await create(owner, "reusa");
		expect(reuse.body.portBase).toBe(20000);
		expect((await create(owner, "st-42")).body).toMatchObject({
			error: "work-exists",
			state: "cleaned",
		});
		// A ceiling: no block past 60000.
		const full = db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, branch, port_base, state, created_by) SELECT ?, ?, agent_id, 'work/x', ?, 'closed', 'owner' FROM acp_agents WHERE name = 'vecino'",
		);
		for (let k = 0; k <= 399; k++) full.run(OWNER, `relleno-${k}`, 20000 + 100 * k);
		const none = await create(owner, "sin-puertos", {}, "vecino");
		expect(none.status).toBe(409);
		expect(none.body.error).toBe("no-free-ports");
		db.prepare("DELETE FROM agent_works WHERE id LIKE 'relleno-%'").run();
		// Another agent's blocks are its own.
		expect((await create(owner, "del-vecino", {}, "vecino")).body.portBase).toBe(20000);
	});

	it("delegation: --work runs in that work's context; only an active work of the recipient, of the sender's project", async () => {
		const send = (who: Who, work: string, to = "obrero") =>
			call(who, "POST", "/messages", { to, body: `en ${work}`, work });
		expect((await send(owner, "no-existe")).body.error).toBe("work-not-found");
		expect((await send(owner, "del-vecino")).body.error).toBe("work-not-yours");
		expect((await send(owner, "a-medias")).body).toMatchObject({
			error: "work-not-active",
			state: "creating",
		});
		expect((await send(owner, "st-42")).body.error).toBe("work-not-active");
		const ok = await send(owner, "por-arq");
		expect(ok.status).toBe(201);
		expect(ok.body.context).toBe("por-arq");
		// An agent: from a running message, into a work of its project.
		const m = (await call(owner, "POST", "/messages", { to: "arquitecto", body: "delegá" })).body;
		const c = await call(as("arquitecto"), "POST", "/runner/claim");
		expect(c.body.id).toBe(m.id);
		const del = await send(as("arquitecto"), "perdido");
		expect(del.status).toBe(201);
		expect(del.body).toMatchObject({ context: "perdido", from_id: "arquitecto", depth: 1 });
		// solo is in no project: never into a work.
		expect((await send(as("solo"), "perdido")).body.error).toBe("work-not-found");
		// The recipient moved to another project: its old project no longer delegates to it.
		db.prepare("UPDATE acp_agents SET project_id = 'p-2' WHERE name = 'obrero'").run();
		const moved = await send(as("arquitecto"), "perdido");
		db.prepare("UPDATE acp_agents SET project_id = 'p-1' WHERE name = 'obrero'").run();
		expect(moved.body.error).toBe("work-other-project");
		await call(as("arquitecto"), "POST", `/runner/messages/${c.body.id}/result`, {
			state: "done",
			text: ".",
		});
		// The free `context` field is gone: refused, never run in the default context.
		const free = await call(owner, "POST", "/messages", {
			to: "obrero",
			body: "x",
			context: "libre",
		});
		expect(free.status).toBe(400);
		expect(free.body.error).toBe("context-removed");
	});

	it("GET /works: the person sees all; an agent its own and its project's", async () => {
		const all = (await call(owner, "GET", "/works")).body as Array<{ id: string; agent: string }>;
		expect(all.map((w) => w.id)).toEqual(expect.arrayContaining(["a", "st-42", "del-vecino"]));
		const solo = (await call(as("solo"), "GET", "/works")).body;
		expect(solo).toEqual([]);
		const arq = (await call(as("arquitecto"), "GET", "/works")).body as Array<{ id: string }>;
		expect(arq.map((w) => w.id)).toContain("st-42");
	});

	it("GET /works?git=1 (#1716): the base it started from, and what each worktree is on now, one exec per agent", async () => {
		const plain = (await call(owner, "GET", "/works")).body as Array<Record<string, unknown>>;
		const st42 = plain.find((w) => w.id === "st-42");
		expect(st42).toMatchObject({ baseRef: "origin/main", baseSha: "b".repeat(40) });
		expect(st42).not.toHaveProperty("git");
		expect(fx.calls.some((c) => c.startsWith("heads"))).toBe(false);
		fx.calls = [];
		const live = (await call(as("arquitecto"), "GET", "/works?git=1")).body as Array<
			Record<string, unknown>
		>;
		// st-42 is cleaned by now (no worktree: nothing asked); st-43 started from v1.
		expect(live.find((w) => w.id === "st-42")?.git).toBeNull();
		expect(live.find((w) => w.id === "st-43")).toMatchObject({ baseRef: "v1" });
		expect(live.find((w) => w.id === "st-43")?.git).toEqual({
			head: "c".repeat(40),
			headBranch: "work/st-43",
			reference: "main",
			ahead: 1,
			behind: 3,
		});
		const heads = fx.calls.filter((c) => c.startsWith("heads"));
		expect(heads.length).toBe(
			new Set(
				live
					.filter((w) => ["active", "closed", "cleanup-pending"].includes(String(w.state)))
					.map((w) => w.agent),
			).size,
		);
		expect(heads.join(" ")).not.toContain("st-42");
		// What the container says is checked: a HEAD that is not a sha is no data;
		// the reference's name passes through the redactor.
		const TOKEN = "tok-1716-abcdefghij";
		expect(
			(await call(owner, "POST", "/projects/p-1/secrets", { name: "TOK_1716", value: TOKEN }))
				.status,
		).toBe(201);
		fx.headsRef = `rama-${TOKEN}`;
		fx.badHead = "por-arq";
		try {
			const odd = (await call(owner, "GET", "/works?git=1")).body as Array<Record<string, unknown>>;
			expect(odd.find((w) => w.id === "por-arq")?.git).toBeNull();
			expect(odd.find((w) => w.id === "st-43")?.git).toMatchObject({
				reference: "rama-[secreto:TOK_1716]",
			});
			expect(JSON.stringify(odd)).not.toContain(TOKEN);
		} finally {
			fx.headsRef = "main";
			fx.badHead = "";
			await call(owner, "DELETE", "/projects/p-1/secrets/TOK_1716");
		}
		// The agent's container stopped: its works say nothing, the list still answers.
		fx.running = false;
		try {
			const stopped = (await call(owner, "GET", "/works?git=1")).body as Array<
				Record<string, unknown>
			>;
			expect(stopped.find((w) => w.id === "st-43")?.git).toBeNull();
		} finally {
			fx.running = true;
		}
	});
});

describe("ACP works: close, clean, the slot's session (v26)", () => {
	const SIDC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
	let w = "";
	const mk = async (id: string) => {
		const r = await call(owner, "POST", "/works", { agent: "cerrador", id });
		expect(r.status).toBe(201);
		return r.body;
	};
	const act = (who: Who, id: string, verb: "close" | "clean") =>
		call(who, "POST", `/works/${id}/${verb}`);
	const state = (id: string) =>
		db
			.prepare("SELECT state, note, closed_at, cleaned_at FROM agent_works WHERE id = ?")
			.get(id) as {
			state: string;
			note: string | null;
			closed_at: string | null;
			cleaned_at: string | null;
		};

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'cerrador', ?, 'running')",
		).run(SIDC, OWNER, `st-${SIDC.slice(0, 12)}`);
		const a = await acp.create(SIDC, OWNER, "cerrador", { projectId: "p-1" });
		tokens.cerrador = acp.tokenFor(a.agent_id);
		await acp.setMaxConcurrency(OWNER, "cerrador", 2);
		w = (await mk("cierre")).id;
	});

	it("requeue: a run of a work goes back only while the work is active; else 409 work-not-active, decided in the statement (R4 of #1019)", async () => {
		const live = (await mk("rq-vivo")).id;
		const gone = (await mk("rq-cerrado")).id;
		const interrupted = async (work: string) => {
			const m = (await call(owner, "POST", "/messages", { to: "cerrador", body: "x", work })).body;
			db.prepare(
				"UPDATE agent_messages SET state = 'uncertain', started_at = datetime('now'), finished_at = datetime('now') WHERE id = ?",
			).run(m.id);
			return m.id as number;
		};
		const a = await interrupted(live);
		const b = await interrupted(gone);
		for (const st of ["closed", "cleanup-pending", "cleaned"]) {
			db.prepare("UPDATE agent_works SET state = ? WHERE id = ?").run(st, gone);
			const r = await call(owner, "POST", `/messages/${b}/requeue`);
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({ error: "work-not-active", work: gone, workState: st });
			expect(
				(db.prepare("SELECT state FROM agent_messages WHERE id = ?").get(b) as { state: string })
					.state,
			).toBe("uncertain");
		}
		// The normal case: its work active, it goes back to pending.
		const ok = await call(owner, "POST", `/messages/${a}/requeue`);
		expect(ok.status).toBe(200);
		expect(ok.body).toMatchObject({ id: a, state: "pending", context: live });
		// Not uncertain any more: the old answer.
		expect((await call(owner, "POST", `/messages/${a}/requeue`)).body.error).toBe("not-uncertain");
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id IN (?, ?)").run(a, b);
	});

	it("close: refused while a message of it is pending or running; then closed, and --work refuses it", async () => {
		const m = (await call(owner, "POST", "/messages", { to: "cerrador", body: "x", work: w })).body;
		expect((await act(owner, w, "close")).body).toMatchObject({
			error: "work-busy",
			messages: [m.id],
		});
		const c = await call(as("cerrador"), "POST", "/runner/claim", { slot: 2 });
		expect(c.body.id).toBe(m.id);
		expect((await act(owner, w, "close")).body.error).toBe("work-busy");
		await call(as("cerrador"), "POST", `/runner/messages/${m.id}/result`, {
			state: "done",
			text: ".",
		});
		expect((await act(as("solo"), w, "close")).body.error).toBe("work-not-found");
		// An agent of the work's project may close it.
		const closed = await act(as("arquitecto"), w, "close");
		expect(closed.status).toBe(200);
		expect(closed.body.state).toBe("closed");
		expect(state(w).closed_at).toBeTruthy();
		expect((await act(owner, w, "close")).body).toMatchObject({
			error: "work-not-active",
			state: "closed",
		});
		expect(
			(await call(owner, "POST", "/messages", { to: "cerrador", body: "y", work: w })).body,
		).toMatchObject({ error: "work-not-active", state: "closed" });
		expect((await act(owner, "no-existe", "close")).status).toBe(404);
	});

	// E5 #201: the answer to a request sent from a work comes back INTO the work
	// (from_context). Closed before it landed, the reply was left pending in a
	// closed work — run in a worktree that may already be removed, or lost.
	it("close: refused while a request sent from the work waits for its answer, and while that answer waits", async () => {
		const id = (await mk("consulta")).id;
		const m = (await call(owner, "POST", "/messages", { to: "cerrador", body: "x", work: id }))
			.body;
		expect((await call(as("cerrador"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(m.id);
		const ask = await call(as("cerrador"), "POST", "/messages", { to: "arquitecto", body: "¿?" });
		expect(ask.status).toBe(201);
		expect(ask.body.from_context).toBe(id);
		await call(as("cerrador"), "POST", `/runner/messages/${m.id}/result`, {
			state: "done",
			text: ".",
		});
		expect((await act(owner, id, "close")).body).toMatchObject({
			error: "work-busy",
			messages: [ask.body.id],
		});
		// The consulted agent answers: the reply lands in the work, which stays busy until it runs.
		db.prepare(
			"UPDATE agent_messages SET state = 'running', attempts = 1, slot = 4 WHERE id = ?",
		).run(ask.body.id);
		const arq = (await acp.byName(OWNER, "arquitecto"))!;
		await acp.settle(arq, ask.body.id, attemptOf(ask.body.id), { state: "done", text: "sí" });
		const reply = db
			.prepare(
				"SELECT id, context, state FROM agent_messages WHERE reply_to = ? AND kind = 'reply'",
			)
			.get(ask.body.id) as { id: number; context: string; state: string };
		expect(reply).toMatchObject({ context: id, state: "pending" });
		expect((await act(owner, id, "close")).body).toMatchObject({
			error: "work-busy",
			messages: [reply.id],
		});
		expect((await call(as("cerrador"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(
			reply.id,
		);
		await call(as("cerrador"), "POST", `/runner/messages/${reply.id}/result`, {
			state: "done",
			text: ".",
		});
		expect((await act(owner, id, "close")).body.state).toBe("closed");
	});

	// #518: a notice has no answer; it does not keep its work open, and if it
	// fails after the close, the notice of that goes to the sender's topic.
	it("close: a notice sent from the work does not hold it; its unfinished notice goes to the topic once closed", async () => {
		const id = (await mk("aviso-518")).id;
		const m = (await call(owner, "POST", "/messages", { to: "cerrador", body: "x", work: id }))
			.body;
		expect((await call(as("cerrador"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(m.id);
		const notice = await call(as("cerrador"), "POST", "/messages", {
			to: "arquitecto",
			body: "listo",
			notice: true,
		});
		expect(notice.body).toMatchObject({ notice: 1, from_context: id });
		await call(as("cerrador"), "POST", `/runner/messages/${m.id}/result`, {
			state: "done",
			text: ".",
		});
		expect((await act(owner, id, "close")).body.state).toBe("closed");
		// It fails afterwards: told, in the sender's topic (not the closed work).
		db.prepare(
			"UPDATE agent_messages SET state = 'running', attempts = 1, slot = 4 WHERE id = ?",
		).run(notice.body.id);
		const arq = (await acp.byName(OWNER, "arquitecto"))!;
		await acp.settle(arq, notice.body.id, attemptOf(notice.body.id), {
			state: "failed",
			text: "no",
		});
		const told = db
			.prepare(
				"SELECT context, to_id, note FROM agent_messages WHERE reply_to = ? AND kind = 'reply'",
			)
			.get(notice.body.id);
		expect(told).toEqual({ context: null, to_id: "cerrador", note: "unfinished:failed" });
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE reply_to = ?").run(notice.body.id);
	});

	it("the claim tells a slot holding a work that is no longer active to release its session", async () => {
		const open = (id: string) =>
			call(as("cerrador"), "POST", "/runner/claim", { slot: 2, open: id });
		expect((await open(w)).headers.get("x-st-release")).toBe(w);
		const live = (await mk("sigue")).id;
		expect((await open(live)).headers.get("x-st-release")).toBeNull();
		expect(
			(await call(as("cerrador"), "POST", "/runner/claim", { slot: 2 })).headers.get(
				"x-st-release",
			),
		).toBeNull();
	});

	it("clean: only from closed; every doubt leaves it cleanup-pending with all the reasons; then cleaned", async () => {
		expect((await act(owner, "sigue", "clean")).body).toMatchObject({
			error: "work-not-closed",
			state: "active",
		});
		fx.clean = [
			"reason=cambios sin commitear: ?? a.txt",
			"reason=proceso 42 (vite) con cwd en el trabajo",
		];
		const held = await act(owner, w, "clean");
		expect(held.status).toBe(409);
		expect(held.body).toEqual({
			error: "cleanup-pending",
			reasons: ["cambios sin commitear: ?? a.txt", "proceso 42 (vite) con cwd en el trabajo"],
		});
		expect(state(w)).toMatchObject({
			state: "cleanup-pending",
			note: "cambios sin commitear: ?? a.txt; proceso 42 (vite) con cwd en el trabajo",
		});
		// A stopped session cannot be checked: a doubt, nothing removed.
		fx.running = false;
		try {
			expect((await act(owner, w, "clean")).body.reasons).toEqual([
				"la sesión del agente no está corriendo: no se puede comprobar",
			]);
		} finally {
			fx.running = true;
		}
		// A message of it still pending (sent before the close): a doubt, checked without removing.
		db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, context) VALUES (?, 'owner', 'cerrador', 'request', 'tarde', 'pending', ?)",
		).run(OWNER, w);
		fx.calls = [];
		const late = await act(owner, w, "clean");
		expect(late.body.reasons[0]).toMatch(/^mensajes pendientes o en curso: #\d+$/);
		expect(fx.calls).toEqual([`clean ${w} check`]);
		db.prepare("UPDATE agent_messages SET state = 'failed' WHERE body = 'tarde'").run();
		// Nothing in the way: removed, cleaned; the id stays taken.
		const ok = await act(as("arquitecto"), w, "clean");
		expect(ok.status).toBe(200);
		expect(ok.body).toMatchObject({ state: "cleaned", note: null });
		expect(state(w).cleaned_at).toBeTruthy();
		expect((await act(owner, w, "clean")).body).toMatchObject({
			error: "work-not-closed",
			state: "cleaned",
		});
		expect((await call(owner, "POST", "/works", { agent: "cerrador", id: w })).body.error).toBe(
			"work-exists",
		);
	});

	// #507: only the agent's own session holds it — the one refusal `st work clean` repeats.
	it("clean: the agent's session alone is session-closing; with another doubt it is one more reason", async () => {
		const id = (await mk("sesion-507")).id;
		await act(owner, id, "close");
		try {
			fx.clean = ["session=7 (claude --output-format stream-json)"];
			const alone = await act(owner, id, "clean");
			expect(alone.status).toBe(409);
			expect(alone.body).toEqual({
				error: "session-closing",
				reasons: [
					"la sesión del agente en este trabajo se está cerrando; repetí st work clean en unos segundos",
				],
			});
			expect(state(id).state).toBe("cleanup-pending");
			fx.clean = ["session=7 (claude)", "reason=proceso 42 (vite) con cwd en el trabajo"];
			expect((await act(owner, id, "clean")).body).toEqual({
				error: "cleanup-pending",
				reasons: [
					"proceso 42 (vite) con cwd en el trabajo",
					"proceso 7 (claude) de la sesión del agente en el trabajo",
				],
			});
			fx.clean = ["removed"];
			expect((await act(owner, id, "clean")).body.state).toBe("cleaned");
		} finally {
			fx.clean = ["removed"];
		}
	});

	it("a cleaning whose removal was done but not confirmed finishes on the next try (absent)", async () => {
		const id = (await mk("ausente")).id;
		await act(owner, id, "close");
		fx.clean = ["reason=no se pudo comprobar"];
		expect((await act(owner, id, "clean")).status).toBe(409);
		fx.clean = ["absent"];
		expect((await act(owner, id, "clean")).body.state).toBe("cleaned");
	});

	it("#296: what the cleaning found is said and kept redacted and on one line", async () => {
		const TOKEN = "tok-296-clean-abcdef";
		expect(
			(await call(owner, "POST", "/projects/p-1/secrets", { name: "TOK_296C", value: TOKEN }))
				.status,
		).toBe(201);
		try {
			const id = (await mk("redacta")).id;
			await act(owner, id, "close");
			fx.clean = [
				`reason=proceso 42 (node srv --token ${TOKEN}) con cwd en el trabajo`,
				"reason=git worktree remove falló: fatal\u0007 \u202emal",
			];
			const r = await act(owner, id, "clean");
			const reasons = [
				"proceso 42 (node srv --token [secreto:TOK_296C]) con cwd en el trabajo",
				"git worktree remove falló: fatal mal",
			];
			expect(r.body).toEqual({ error: "cleanup-pending", reasons });
			expect(state(id).note).toBe(reasons.join("; "));
		} finally {
			fx.clean = ["removed"];
			await call(owner, "DELETE", "/projects/p-1/secrets/TOK_296C");
		}
	});
});

// E5 #201 R3: a soft-deleted agent's session runs nothing until the person
// starts it again (maybe never). The agents that asked it something were told
// the answer arrives by itself: their requests end now, with the usual notice.
describe("ACP soft delete of an agent's session", () => {
	const SIDB = "bbbbbbbb-0000-4bbb-8bbb-bbbbbbbbbbbb";
	const put = (from: string, state: string, kind = "request", extra = "") =>
		(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, slot, started_at${extra ? ", reply_to" : ""})
					 VALUES (?, ?, 'baja', ?, 'x', ?, ?, ?, ?${extra ? ", ?" : ""}) RETURNING id`,
				)
				.get(
					OWNER,
					from,
					kind,
					state,
					state === "running" ? 1 : 0,
					state === "running" ? 1 : null,
					state === "running" ? new Date().toISOString() : null,
					...(extra ? [Number(extra)] : []),
				) as { id: number }
		).id;
	const row = (id: number) =>
		db.prepare("SELECT state, note FROM agent_messages WHERE id = ?").get(id) as {
			state: string;
			note: string | null;
		};
	const notice = (id: number) =>
		db
			.prepare(
				"SELECT to_id, note, state FROM agent_messages WHERE reply_to = ? AND kind = 'reply'",
			)
			.all(id);

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'baja', ?, 'running')",
		).run(SIDB, OWNER, `st-${SIDB.slice(0, 12)}`);
		await acp.create(SIDB, OWNER, "baja", { projectId: "p-1" });
	});

	it("other agents' requests end with a notice to their sender; the person's messages and replies wait for /start", async () => {
		const queued = put("developer", "pending");
		const running = put("arquitecto", "running");
		const mine = put("owner", "pending");
		const reply = put("developer", "pending", "reply", "999999");
		const q = (
			await acp.openQuestion((await acp.byName(OWNER, "baja"))!, running, { message: "¿?" })
		).id;
		db.prepare("UPDATE sessions SET status = 'terminated' WHERE session_id = ?").run(SIDB);
		await acp.onTerminated(SIDB);
		expect(row(queued).state).toBe("failed");
		// The running one is answered now but NOT settled: the /start's recovery
		// must send the report that closes its orphan turn (#1021 review).
		expect(row(running).state).toBe("running");
		expect(row(queued).note).toMatch(/session terminated/);
		expect(notice(queued)).toEqual([
			{ to_id: "developer", note: "unfinished:failed", state: "pending" },
		]);
		expect(notice(running)).toEqual([
			expect.objectContaining({ to_id: "arquitecto", note: "unfinished:uncertain" }),
		]);
		expect(
			(db.prepare("SELECT state FROM agent_questions WHERE id = ?").get(q) as { state: string })
				.state,
		).toBe("orphaned");
		expect(row(mine).state).toBe("pending");
		expect(row(reply).state).toBe("pending");
		// Again (a retried delete): nothing more, no second notice.
		await acp.onTerminated(SIDB);
		expect(notice(queued)).toHaveLength(1);
		expect(notice(running)).toHaveLength(1);
		// The sender processes the notice before the /start (the usual order):
		// its run rewrites the reply's note — the dedupe must not depend on it.
		db.prepare(
			"UPDATE agent_messages SET state = 'done', note = NULL WHERE reply_to = ? AND kind = 'reply'",
		).run(running);
		// /start: the slot's runner finds it running and recovers it — uncertain,
		// with its report in its session; the sender is not told twice.
		const baja = (await acp.byName(OWNER, "baja"))!;
		const report = await acp.interrupt(
			baja,
			running,
			1,
			"runner restarted: turn in progress",
			"[st-recovery] …",
		);
		expect(report).toMatchObject({ from_id: "system", recovery_of: running, state: "running" });
		expect(row(running).state).toBe("uncertain");
		expect(notice(running)).toHaveLength(1);
	});
});

// A context's ACP session stays open in the slot that last ran it: its next
// message goes to that slot, never to a second one that would open it again.
describe("ACP slots: context affinity", () => {
	const SIDA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
	const claim = (slot: number) => call(as("afin"), "POST", "/runner/claim", { slot });
	const done = (id: number) =>
		call(as("afin"), "POST", `/runner/messages/${id}/result`, { state: "done", text: "." });
	const to = (work: string) =>
		call(owner, "POST", "/messages", { to: "afin", body: work, work }).then((r) => r.body);

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'afin', ?, 'running')",
		).run(SIDA, OWNER, `st-${SIDA.slice(0, 12)}`);
		const a = await acp.create(SIDA, OWNER, "afin", { projectId: "p-1" });
		tokens.afin = acp.tokenFor(a.agent_id);
		await acp.setMaxConcurrency(OWNER, "afin", 3);
		for (const [k, id] of ["af-c", "af-d", "af-e", "af-f"].entries())
			db.prepare(
				"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, ?, ?, 'p-1', ?, ?, 'active', 'owner')",
			).run(OWNER, id, a.agent_id, `work/${id}`, 20000 + 100 * k);
	});

	it("a context that never ran goes to any slot; once run, it stays with that slot while it is free", async () => {
		const c1 = await to("af-c");
		expect((await claim(2)).body.id).toBe(c1.id);
		await done(c1.id);
		const c2 = await to("af-c");
		expect((await claim(3)).status).toBe(204);
		expect((await claim(2)).body.id).toBe(c2.id);
		await done(c2.id);
	});

	it("a slot that moved on to another context released it: another slot may take it", async () => {
		const d1 = await to("af-d");
		expect((await claim(2)).body.id).toBe(d1.id); // slot 2: c, then d
		await done(d1.id);
		const c3 = await to("af-c");
		expect((await claim(3)).body.id).toBe(c3.id);
		await done(c3.id);
		// The context it skips does not block the next one: slot 3 holds c, a new e is anyone's.
		const c4 = await to("af-c");
		const e1 = await to("af-e");
		expect((await claim(2)).body.id).toBe(e1.id);
		expect((await claim(3)).body.id).toBe(c4.id);
		await done(e1.id);
		await done(c4.id);
	});

	it("a slot past a lowered cap claims nothing more: its context goes to another slot", async () => {
		const f1 = await to("af-f");
		expect((await claim(3)).body.id).toBe(f1.id);
		await done(f1.id);
		await acp.setMaxConcurrency(OWNER, "afin", 2);
		const f2 = await to("af-f");
		expect((await claim(2)).body.id).toBe(f2.id);
		await done(f2.id);
	});

	// E5 #201: the cap is lowered while slot 3 runs; the container restarts.
	// Only slot 3's runner may judge that message (the launch now starts it
	// too): it is recovered like after any restart, and the slot then claims
	// nothing more — the key and the cap's place come back.
	it("a message left running past a lowered cap is recovered by its slot's runner, which then claims nothing", async () => {
		await acp.setMaxConcurrency(OWNER, "afin", 3);
		// af-c: slot 3 still holds its session (c4), so slot 3 takes it.
		const f3 = await to("af-c");
		expect((await claim(3)).body.id).toBe(f3.id);
		await acp.setMaxConcurrency(OWNER, "afin", 2);
		const f4 = await to("af-c");
		// Its key is excluded while f3 runs: nobody takes f4.
		expect((await claim(1)).status).toBe(204);
		const left = await call(as("afin"), "GET", "/runner/running?slot=3");
		expect(left.body.id).toBe(f3.id);
		const rep = await call(as("afin"), "POST", `/runner/messages/${f3.id}/interrupted`, {
			slot: 3,
			note: "runner restarted: turn in progress",
			body: "[st-recovery] …",
		});
		expect(rep.status).toBe(200);
		expect(rep.body).toMatchObject({ from_id: "system", slot: 3, recovery_of: f3.id });
		await done(rep.body.id);
		expect(db.prepare("SELECT state FROM agent_messages WHERE id = ?").get(f3.id)).toEqual({
			state: "uncertain",
		});
		const past = await claim(3);
		expect(past.status).toBe(204);
		expect(past.headers.get("x-st-release")).toBe("*");
		expect((await claim(2)).body.id).toBe(f4.id);
		await done(f4.id);
	});
});

// 4.5: the session key (a work, or a conversation of the main checkout) is the
// only thing that says where a message runs; slots are interchangeable.
describe("ACP sessions by key: parallel conversations (4.5)", () => {
	const SIDP = "abababab-abab-4bab-8bab-abababababab";
	const PP = "p-par";
	let X = "";
	let Y = "";
	let id = "";
	const claim = (slot: number, hold: Record<string, unknown> = {}) =>
		call(as("par"), "POST", "/runner/claim", { slot, ...hold });
	const settle = (m: number, state = "done") =>
		call(as("par"), "POST", `/runner/messages/${m}/result`, { state, text: "." });
	const release = (m: number, open?: boolean) =>
		call(as("par"), "POST", `/runner/messages/${m}/release`, { note: "x", open });
	const post = async (conversationId: string | null, work?: string) =>
		(
			await call(owner, "POST", "/messages", {
				to: "par",
				body: "x",
				...(conversationId ? { conversationId } : {}),
				...(work ? { work } : {}),
			})
		).body as MessageRowT;
	const parallel = (on: unknown) =>
		call(owner, "PATCH", "/agents/par", { parallelConversations: on });
	/** A send with the credential of one session. */
	const sendAs = async (token: string) => {
		const res = await realFetch(`${base}/messages`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ to: "colega", body: "consulta" }),
		});
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Paralelo', 'c-par', 'h')",
		).run(PP, OWNER);
		for (const [name, sid] of [
			["par", SIDP],
			["colega", "abababab-abab-4bab-8bab-ababababab02"],
		]) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${name}`);
			const a = await acp.create(sid, OWNER, name, { projectId: PP });
			tokens[name] = acp.tokenFor(a.agent_id);
			if (name === "par") id = a.agent_id;
		}
		await acp.setMaxConcurrency(OWNER, "par", 2);
		const conv = async (n: number) =>
			(
				await call(owner, "POST", "/conversations", {
					projectId: PP,
					title: `T${n}`,
					clientRequestId: `ab000000-0000-4000-8000-00000000000${n}`,
				})
			).body.id as string;
		X = await conv(1);
		Y = await conv(2);
		// A work whose id is a conversation's: CONTEXT_RE allows a UUID.
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, ?, ?, ?, ?, 20000, 'active', 'owner')",
		).run(OWNER, X, id, PP, `work/${X}`);
	});

	it("v31: columns only; off by default; only the person changes it, with a boolean", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 31").get()).toBeTruthy();
		const cols = (t: string) =>
			(db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name);
		expect(cols("agent_messages")).toEqual(expect.arrayContaining(["cancelled_at", "edited_at"]));
		expect(cols("acp_agents")).toContain("parallel_conversations");
		const seen = async () =>
			(await call(owner, "GET", "/agents")).body.find((a: { name: string }) => a.name === "par")
				.parallelConversations;
		expect(await seen()).toBe(false);
		for (const bad of [1, "true", null]) expect((await parallel(bad)).status).toBe(400);
		expect((await parallel(true)).body.parallelConversations).toBe(true);
		expect(await seen()).toBe(true);
		expect(
			(await call(as("par"), "PATCH", "/agents/par", { parallelConversations: false })).status,
		).toBe(403);
		expect((await parallel(false)).body.parallelConversations).toBe(false);
	});

	it("I1, I3: off, the main checkout runs one at a time and a work beside it; turned on, a waiting slot takes the other conversation, warned", async () => {
		const x = await post(X);
		const y = await post(Y);
		const w = await post(Y, X);
		expect((await claim(1)).body).toMatchObject({ id: x.id, sharedCheckout: [] });
		expect((await claim(2)).body).toMatchObject({ id: w.id, context: X, sharedCheckout: [] });
		await settle(w.id);
		expect((await claim(2)).status).toBe(204);
		const pending = claim(2, { wait: true });
		for (let i = 0; i < 100 && acp.waitingClaims !== 1; i++)
			await new Promise((ok) => setTimeout(ok, 20));
		await parallel(true);
		expect((await pending).body).toMatchObject({ id: y.id, slot: 2, sharedCheckout: [x.id] });
		// Never two of one conversation.
		await acp.setMaxConcurrency(OWNER, "par", 3);
		const x2 = await post(X);
		expect((await claim(3)).status).toBe(204);
		await settle(x.id);
		expect((await claim(1)).body).toMatchObject({ id: x2.id, sharedCheckout: [y.id] });
		await settle(x2.id);
		await settle(y.id);
	});

	it("I2: a conversation goes to the slot that holds its session; a message given back unopened moves nothing", async () => {
		// Slot 1 holds X, slot 2 holds Y (above).
		const x = await post(X);
		expect((await claim(2)).status).toBe(204);
		expect((await claim(3)).status).toBe(204);
		expect((await claim(1)).body.id).toBe(x.id);
		await settle(x.id);
		// Slot 1 takes a message of none but gives it back without opening its
		// session: it still holds X, so X stays its — and the message is anyone's.
		const d = await post(null);
		expect((await claim(1)).body.id).toBe(d.id);
		await release(d.id);
		const x2 = await post(X);
		expect((await claim(3)).body.id).toBe(d.id);
		expect((await claim(2)).status).toBe(204);
		expect((await claim(1)).body.id).toBe(x2.id);
		await settle(x2.id);
		// Given back with its session open (not logged in): it stays with that slot.
		await release(d.id, true);
		expect((await claim(2)).status).toBe(204);
		expect((await claim(3)).body.id).toBe(d.id);
		await settle(d.id);
	});

	it("I6: a slot holding a session with an open task takes only its key; the others run in the other slots", async () => {
		const y = await post(Y); // slot 2 holds Y
		const x = await post(X);
		expect((await claim(1, { conversation: X })).body.id).toBe(x.id);
		const d = await post(null); // slot 3 holds it
		await settle(x.id);
		expect((await claim(1, { conversation: X })).status).toBe(204);
		const held = (await call(owner, "GET", "/agents")).body.find(
			(a: { name: string }) => a.name === "par",
		).heldBy;
		expect(held).toMatchObject([{ conversationId: X, work: null }]);
		expect((await claim(2)).body.id).toBe(y.id);
		// The session of no conversation is a key too: null, not "any".
		expect((await claim(3, { conversation: null })).body.id).toBe(d.id);
		const w = await post(Y, X);
		// The work X is not the conversation X.
		expect((await claim(1, { conversation: X })).status).toBe(204);
		expect((await claim(1, { context: X })).body.id).toBe(w.id);
		for (const m of [y, d, w]) await settle(m.id);
		await claim(1);
	});

	it("credentials: each send is its own session's, conversations at once included; a work's is never a conversation's; a key's is the same in every slot", async () => {
		const x = await post(X);
		const y = await post(Y);
		const w = await post(null, X);
		const claims = [await claim(1), await claim(2), await claim(3)];
		const by = new Map(claims.map((c) => [c.body.id, c.body.sessionToken as string]));
		expect(new Set(by.values()).size).toBe(3);
		const t = by.get(x.id) as string;
		const fx = await sendAs(t);
		const fy = await sendAs(by.get(y.id) as string);
		const fw = await sendAs(by.get(w.id) as string);
		expect(fx.body).toMatchObject({ conversation_id: X, from_context: null, root_id: x.id });
		expect(fy.body).toMatchObject({ conversation_id: Y, from_context: null, root_id: y.id });
		expect(fw.body).toMatchObject({ conversation_id: null, from_context: X, root_id: w.id });
		// The same signature under another kind or id is nobody's.
		for (const other of [`.w.${X}.`, `.c.${Y}.`, ".c.-.", ".", `.${X}.`])
			expect((await sendAs(t.replace(`.c.${X}.`, other))).status).toBe(401);
		// X ends: its process cannot send, though Y and the work still run.
		await settle(x.id);
		expect((await sendAs(t)).body.error).toBe("execution-ended");
		// Each reply returns to the session that asked.
		for (const f of [fx, fy, fw]) {
			const c = await call(as("colega"), "POST", "/runner/claim");
			expect(c.body.id).toBe(f.body.id);
			await call(as("colega"), "POST", `/runner/messages/${c.body.id}/result`, {
				state: "done",
				text: "listo",
			});
			expect(
				db
					.prepare("SELECT conversation_id, context FROM agent_messages WHERE reply_to = ?")
					.get(f.body.id as number),
			).toEqual({ conversation_id: f.body.conversation_id, context: f.body.from_context });
		}
		// I9: X's reply, in whatever slot takes it, has X's credential.
		await settle(y.id);
		await settle(w.id);
		const again = [await claim(1), await claim(2), await claim(3)].map((c) => c.body);
		expect(again.find((m) => m.conversation_id === X).sessionToken).toBe(t);
		for (const m of again) await settle(m.id);
	});

	it("an interrupted run: its report takes its place, so another conversation never gets in between", async () => {
		await parallel(false);
		const x = await post(X);
		const y = await post(Y);
		const all = () => Promise.all([claim(1), claim(2), claim(3)]);
		const slot = (await all()).findIndex((c) => c.body?.id === x.id) + 1;
		expect(slot).toBeGreaterThan(0);
		// Every slot claims the moment the interrupted run ends.
		const racing: unknown[] = [];
		const real = acp.settle.bind(acp);
		const spy = vi.spyOn(acp, "settle").mockImplementation(async (...a) => {
			const row = await real(...a);
			racing.push(...(await Promise.all([1, 2, 3].map((s) => acp.claim(a[0], s)))));
			return row;
		});
		const sys = await call(as("par"), "POST", `/runner/messages/${x.id}/interrupted`, {
			slot,
			note: "x",
			body: "[st-recovery] …",
		});
		spy.mockRestore();
		expect(racing).toEqual([null, null, null]);
		expect(sys.body).toMatchObject({
			conversation_id: X,
			recovery_of: x.id,
			context: null,
			state: "running",
			slot,
			sessionToken: acp.tokenFor(id, `c:${X}`),
		});
		expect((await all()).map((c) => c.status)).not.toContain(200);
		await settle(sys.body.id);
		expect((await all()).map((c) => c.body?.id)).toContain(y.id);
		await settle(y.id);
	});

	it("a slot past a lowered cap claims nothing, is told to close its session, and its key goes to another", async () => {
		await parallel(true);
		const all = [await post(X), await post(Y), await post(null)];
		const took = new Map<number, number>();
		for (const s of [1, 2, 3]) took.set((await claim(s)).body.id, s);
		const last = all.find((m) => took.get(m.id) === 3) as MessageRowT;
		for (const m of all) await settle(m.id);
		await acp.setMaxConcurrency(OWNER, "par", 2);
		const again = await post(last.conversation_id);
		const past = await claim(3);
		expect([past.status, past.headers.get("x-st-release")]).toEqual([204, "*"]);
		expect((await claim(2)).body.id).toBe(again.id);
		// Raised again: the key stays with the slot that started it last.
		await settle(again.id);
		await acp.setMaxConcurrency(OWNER, "par", 3);
		const third = await post(last.conversation_id);
		expect((await claim(3)).status).toBe(204);
		expect((await claim(2)).body.id).toBe(third.id);
		await settle(third.id);
	});

	it("§1.7: each claim names its task and the agent's other runs; /agents gives each run its task and since", async () => {
		const task = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, type, title, status, created_by, updated_by) VALUES (?, ?, 'task', 'Estado entre sesiones', 'doing', 'owner', 'owner')",
				)
				.run(OWNER, PP).lastInsertRowid,
		);
		const x = await post(X);
		const w = await post(Y, X);
		db.prepare("UPDATE agent_messages SET task_id = ? WHERE id = ?").run(task, w.id);
		const claims: Array<Record<string, unknown> & { id: number }> = [];
		for (const s of [1, 2, 3]) {
			const c = await claim(s);
			if (c.status === 200) claims.push(c.body);
		}
		// The first claimed runs alone; the second's header names it, with its task.
		const since = expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
		const ref = {
			[x.id]: { id: x.id, taskId: null, work: null, conversation: { id: X, title: "T1" }, since },
			[w.id]: { id: w.id, taskId: task, work: X, conversation: null, since },
		};
		expect(claims.map((c) => c.id).sort()).toEqual([x.id, w.id].sort());
		expect(claims[0].alsoRunning).toEqual([]);
		expect(claims[1].alsoRunning).toEqual([ref[claims[0].id]]);
		expect(claims.find((c) => c.id === w.id)?.task).toEqual({
			id: task,
			title: "Estado entre sesiones",
			status: "doing",
			since: null,
		});
		expect(claims.find((c) => c.id === x.id)?.task).toBeNull();
		const me = (await call(as("par"), "GET", "/agents")).body.find(
			(a: { name: string }) => a.name === "par",
		);
		expect(me.runningIn).toEqual([
			{ id: x.id, conversationId: X, work: null, taskId: null, since },
			{ id: w.id, conversationId: Y, work: X, taskId: task, since },
		]);
		// Queued: since it was posted.
		const q = await post(X);
		const queued = (await call(as("par"), "GET", "/agents")).body.find(
			(a: { name: string }) => a.name === "par",
		).queue;
		expect(queued).toMatchObject([{ id: q.id, taskId: null, since }]);
		for (const m of [x, w]) await settle(m.id);
		const c = await claim(1);
		expect(c.body?.id ?? (await claim(2)).body.id).toBe(q.id);
		await settle(q.id);
	});
});

// v27: conversations — a project's topics. Agents of their own, in a project
// of its own, so nothing earlier suites left queued gets in the way.
describe("ACP conversations (v27)", () => {
	const PC = "p-c";
	const SIDS: Record<string, string> = {
		ana: "a0000000-0000-4000-8000-000000000001",
		beto: "a0000000-0000-4000-8000-000000000002",
		caro: "a0000000-0000-4000-8000-000000000003",
		fuera: "a0000000-0000-4000-8000-000000000004",
	};
	const crid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
	const newConv = (n: number, title = `Tema ${n}`, projectId = PC) =>
		call(owner, "POST", "/conversations", { projectId, title, clientRequestId: crid(n) });
	const row = (id: number) =>
		db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as Record<string, unknown>;
	let c1: string;
	let c2: string;

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Conversaciones', 'c-pc', 'h')",
		).run(PC, OWNER);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: name === "fuera" ? "p-2" : PC });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
	});

	it("v27 is recorded; a conversation is created once per clientRequestId, in a live project of the owner", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 27").get()).toBeTruthy();
		const a = await newConv(1, "Optimización de CI");
		expect(a.status).toBe(201);
		expect(a.body).toMatchObject({
			projectId: PC,
			title: "Optimización de CI",
			replayed: false,
			unread: 0,
			needsAction: false,
			recipients: null,
			archivedAt: null,
			readAt: null,
		});
		c1 = a.body.id;
		const again = await newConv(1, "Optimización de CI");
		expect(again.status).toBe(200);
		expect(again.body).toMatchObject({ id: c1, replayed: true });
		expect((await newConv(1, "Otro título")).body.error).toBe("idempotency-conflict");
		expect((await newConv(9, "x", "p-x")).status).toBe(404);
		expect((await newConv(9, "  ")).body.error).toBe("invalid-title");
		expect(
			(
				await call(owner, "POST", "/conversations", {
					projectId: PC,
					title: "x",
					clientRequestId: "no",
				})
			).body.error,
		).toBe("invalid-client-request-id");
		expect(
			(
				await call(as("ana"), "POST", "/conversations", {
					projectId: PC,
					title: "x",
					clientRequestId: crid(8),
				})
			).status,
		).toBe(403);
		c2 = (await newConv(2, "Diseño")).body.id;
		expect(events.some((e) => e.type === "conversation")).toBe(true);
	});

	it("a post to several agents: one row each under one clientId, in the conversation and its project; a retry is the same rows", async () => {
		const send = () =>
			call(owner, "POST", "/messages", {
				to: ["@ana", "beto"],
				body: "revisen el pipeline",
				conversationId: c1,
				clientId: "multi-0001",
			});
		const r = await send();
		expect(r.status).toBe(201);
		expect(
			r.body.messages.map((m: MessageRowT) => [m.to_id, m.conversation_id, m.project_id, m.team]),
		).toEqual([
			["ana", c1, PC, 0],
			["beto", c1, PC, 0],
		]);
		const again = await send();
		expect(again.status).toBe(200);
		expect(again.body.replayed).toBe(true);
		expect(again.body.messages.map((m: MessageRowT) => m.id)).toEqual(
			r.body.messages.map((m: MessageRowT) => m.id),
		);
		// Recipients must be of the conversation's project; several need a clientId.
		expect(
			(
				await call(owner, "POST", "/messages", {
					to: ["fuera"],
					body: "x",
					conversationId: c1,
					clientId: "multi-0002",
				})
			).body.error,
		).toBe("not-in-project");
		expect(
			(
				await call(owner, "POST", "/messages", {
					to: ["ana", "beto"],
					body: "x",
					conversationId: c1,
				})
			).body.error,
		).toBe("client-id-required");
		expect((await call(owner, "POST", "/messages", { to: ["ana"], body: "x" })).body.error).toBe(
			"conversation-required",
		);
		expect(
			(
				await call(owner, "POST", "/messages", {
					to: "ana",
					body: "x",
					conversationId: c1,
					projectId: "p-1",
				})
			).body.error,
		).toBe("project-mismatch");
		expect(
			(await call(owner, "POST", "/messages", { to: "ana", body: "x", conversationId: crid(77) }))
				.status,
		).toBe(404);
		const list = await call(owner, "GET", `/projects/${PC}/conversations`);
		expect(list.body.find((c: { id: string }) => c.id === c1).recipients).toEqual({
			agents: ["ana", "beto"],
		});
	});

	it("the whole team: resolved at send into one row per agent of the project, each marked team", async () => {
		const r = await call(owner, "POST", "/messages", {
			team: true,
			body: "a todos",
			conversationId: c2,
			clientId: "team-0001",
		});
		expect(r.status).toBe(201);
		expect(r.body.messages.map((m: MessageRowT) => [m.to_id, m.team])).toEqual([
			["ana", 1],
			["beto", 1],
			["caro", 1],
		]);
		expect(
			(
				await call(owner, "POST", "/messages", {
					team: true,
					to: "ana",
					body: "x",
					conversationId: c2,
					clientId: "team-0002",
				})
			).body.error,
		).toBe("team-and-to");
		const conv = (await call(owner, "GET", `/conversations/${c2}/feed`)).body.conversation;
		expect(conv.recipients).toEqual({ team: true });
	});

	it("an agent's consult inherits the conversation; the reply stays in it; outside the project it is refused", async () => {
		const m = (await call(as("ana"), "POST", "/runner/claim")).body;
		expect(m).toMatchObject({
			conversation_id: c1,
			conversation: { id: c1, title: "Optimización de CI" },
		});
		const consult = await call(as("ana"), "POST", "/messages", { to: "caro", body: "¿cache?" });
		expect(consult.body).toMatchObject({ conversation_id: c1, project_id: PC, depth: 1 });
		// A recipient of another project: refused, nothing written (never a direct message).
		const count = () =>
			(db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get() as { n: number }).n;
		const before = count();
		const outside = await call(as("ana"), "POST", "/messages", { to: "fuera", body: "privado" });
		expect(outside.status).toBe(409);
		expect(outside.body).toMatchObject({ error: "recipient-other-project", agent: "fuera" });
		expect(outside.body.message).toContain("@fuera no es de este proyecto");
		expect(count()).toBe(before);
		// An agent picks no conversation, team or list.
		expect(
			(await call(as("ana"), "POST", "/messages", { to: "caro", body: "x", conversationId: c2 }))
				.body.error,
		).toBe("conversation-inherited");
		await call(as("ana"), "POST", `/runner/messages/${m.id}/result`, {
			state: "done",
			text: "listo",
		});
		// caro takes the consult (c2's team message is older: it goes first).
		await work("caro");
		const cc = (await call(as("caro"), "POST", "/runner/claim")).body;
		expect(cc.id).toBe(consult.body.id);
		await call(as("caro"), "POST", `/runner/messages/${cc.id}/result`, {
			state: "done",
			text: "sí",
		});
		const reply = db
			.prepare("SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply'")
			.get(cc.id) as Record<string, unknown>;
		expect(reply).toMatchObject({ conversation_id: c1, project_id: PC, to_id: "ana" });
		// Drain ana's queue (c2's team row, caro's reply) for the next tests.
		await work("ana");
		await work("ana");
	});

	it("an interrupted run in a conversation: its notice and its recovery report stay there, linked; review and requeue", async () => {
		const sent = await call(owner, "POST", "/messages", {
			to: "beto",
			body: "deploy",
			conversationId: c1,
		});
		// beto has the c1 multi-post and c2's team message before it.
		await work("beto");
		await work("beto");
		const m = (await call(as("beto"), "POST", "/runner/claim")).body;
		expect(m.id).toBe(sent.body.id);
		const interrupted = (id: number) =>
			call(as("beto"), "POST", `/runner/messages/${id}/interrupted`, {
				note: "runner restarted",
				body: "[st-recovery] …",
			});
		const sys = await interrupted(m.id);
		expect(sys.body).toMatchObject({
			from_id: "system",
			recovery_of: m.id,
			conversation_id: c1,
			project_id: PC,
		});
		await call(as("beto"), "POST", `/runner/messages/${sys.body.id}/result`, {
			state: "done",
			text: "informe: nada hecho",
		});
		// Another agent's message is nothing to report on: refused.
		const foreign = await interrupted(
			(
				db
					.prepare(
						"SELECT id FROM agent_messages WHERE to_id = 'ana' AND conversation_id IS NOT NULL",
					)
					.get() as {
					id: number;
				}
			).id,
		);
		expect(foreign.status).toBe(409);
		const inbox = await call(owner, "GET", "/inbox");
		expect(inbox.body.action.interrupted.map((x: MessageRowT) => x.id)).toContain(m.id);
		expect(inbox.body.reports.find((x: MessageRowT) => x.recovery_of === m.id).result_text).toBe(
			"informe: nada hecho",
		);
		const before = inbox.body.count;
		const conv = (await call(owner, "GET", `/projects/${PC}/conversations`)).body.find(
			(c: { id: string }) => c.id === c1,
		);
		expect(conv.needsAction).toBe(true);
		// Reviewed: out of the inbox, still uncertain, nothing new written.
		const rows = (db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get() as { n: number }).n;
		const rv = await call(owner, "POST", `/messages/${m.id}/review`);
		expect(rv.body).toMatchObject({ state: "uncertain" });
		expect(rv.body.reviewed_at).toBeTruthy();
		expect((db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get() as { n: number }).n).toBe(
			rows,
		);
		expect((await call(owner, "GET", "/inbox")).body.count).toBe(before - 1);
		expect((await call(owner, "POST", `/messages/${sys.body.id}/review`)).status).toBe(409);
		expect((await call(as("beto"), "POST", `/messages/${m.id}/review`)).status).toBe(403);
		// A requeue clears the review: interrupted again, it needs a new one.
		await call(owner, "POST", `/messages/${m.id}/requeue`);
		expect(row(m.id).reviewed_at).toBeNull();
		const again = (await call(as("beto"), "POST", "/runner/claim")).body;
		expect(again.id).toBe(m.id);
		await call(as("beto"), "POST", `/runner/messages/${m.id}/result`, {
			state: "uncertain",
			note: "otra vez",
		});
		expect(
			(await call(owner, "GET", "/inbox")).body.action.interrupted.map((x: MessageRowT) => x.id),
		).toContain(m.id);
		await call(owner, "POST", `/messages/${m.id}/review`);
	});

	it("a question to the person is in the conversation of its message, in the inbox, and in the agent's state", async () => {
		const sent = await call(owner, "POST", "/messages", {
			to: "caro",
			body: "elegí",
			conversationId: c2,
		});
		// caro: c2 team message was done by work(); this one is next.
		const m = (await call(as("caro"), "POST", "/runner/claim")).body;
		expect(m.id).toBe(sent.body.id);
		const q = await call(as("caro"), "POST", "/runner/questions", {
			messageId: m.id,
			request: { message: "¿A o B?" },
		});
		const feed = await call(owner, "GET", `/conversations/${c2}/feed`);
		expect(feed.body.questions.map((x: { id: number }) => x.id)).toContain(q.body.id);
		expect((await call(owner, "GET", `/conversations/${c1}/feed`)).body.questions).toEqual([]);
		const inbox = await call(owner, "GET", "/inbox");
		expect(
			inbox.body.action.questions.find((x: { id: number }) => x.id === q.body.id),
		).toMatchObject({
			conversation_id: c2,
			project_id: PC,
		});
		const caro = feed.body.agents.find((a: { name: string }) => a.name === "caro");
		expect(caro).toMatchObject({
			waitingInput: true,
			questions: [{ id: q.body.id, messageId: m.id, conversationId: c2 }],
			runningIn: [{ id: m.id, conversationId: c2, work: null }],
		});
		await call(owner, "POST", `/questions/${q.body.id}/answer`, {
			action: "accept",
			content: { x: "A" },
		});
		await call(as("caro"), "POST", `/runner/questions/${q.body.id}/delivered`);
		await call(as("caro"), "POST", `/runner/messages/${m.id}/result`, { state: "done", text: "A" });
	});

	it("agents' state: queue with conversation, and the requests it waits on", async () => {
		const busy = await call(owner, "POST", "/messages", {
			to: "beto",
			body: "largo",
			conversationId: c1,
		});
		const queued = await call(owner, "POST", "/messages", {
			to: "beto",
			body: "después",
			conversationId: c2,
		});
		const m = (await call(as("beto"), "POST", "/runner/claim")).body;
		expect(m.id).toBe(busy.body.id);
		const ask = await call(as("beto"), "POST", "/messages", { to: "ana", body: "¿dato?" });
		const agents = (await call(owner, "GET", "/agents")).body as Array<Record<string, unknown>>;
		expect(agents.find((a) => a.name === "beto")).toMatchObject({
			runningIn: [{ id: busy.body.id, conversationId: c1, work: null }],
			queue: [{ id: queued.body.id, conversationId: c2, work: null }],
			pending: 1,
			waitingFor: [{ id: ask.body.id, agent: "ana", conversationId: c1, work: null }],
		});
		await call(as("beto"), "POST", `/runner/messages/${m.id}/result`, {
			state: "done",
			text: "ok",
		});
		await work("ana");
		expect(
			(await call(owner, "GET", "/agents")).body.find((a: { name: string }) => a.name === "beto")
				.waitingFor,
		).toEqual([]);
		await work("beto"); // the reply
		await work("beto"); // the queued one
	});

	it("isolation: a conversation's feed shows only it; the Archive feeds show no conversation", async () => {
		const legacy = await call(owner, "POST", "/messages", {
			to: "ana",
			body: "viejo chat",
			projectId: PC,
		});
		expect(legacy.body.conversation_id).toBeNull();
		const f1 = (await call(owner, "GET", `/conversations/${c1}/feed`)).body
			.messages as MessageRowT[];
		const f2 = (await call(owner, "GET", `/conversations/${c2}/feed`)).body
			.messages as MessageRowT[];
		expect(f1.length).toBeGreaterThan(0);
		expect(f1.every((m) => m.conversation_id === c1)).toBe(true);
		expect(f2.every((m) => m.conversation_id === c2)).toBe(true);
		const pf = (await call(owner, "GET", `/projects/${PC}/feed`)).body.messages as MessageRowT[];
		expect(pf.map((m) => m.id)).toEqual([legacy.body.id]);
		const af = (await call(owner, "GET", "/agents/ana/feed")).body.messages as MessageRowT[];
		expect(af.every((m) => m.conversation_id === null)).toBe(true);
		expect(af.map((m) => m.id)).toContain(legacy.body.id);
		// Another owner sees nothing of it.
		expect((await call({ user: OTHER }, "GET", `/conversations/${c1}/feed`)).status).toBe(404);
		expect((await call({ user: OTHER }, "GET", `/projects/${PC}/conversations`)).status).toBe(404);
		expect(
			(
				await call({ user: OTHER }, "POST", `/conversations/${c1}/read`, {
					at: new Date().toISOString(),
				})
			).status,
		).toBe(404);
		await work("ana");
	});

	it("read state: unseen = others' rows and the person's results after read_at; it only advances; results are listed until seen", async () => {
		const c3 = (await newConv(3, "Lectura")).body.id as string;
		const sent = await call(owner, "POST", "/messages", {
			to: "caro",
			body: "calculá",
			conversationId: c3,
		});
		const listed = async () =>
			(await call(owner, "GET", `/projects/${PC}/conversations`)).body.find(
				(c: { id: string }) => c.id === c3,
			);
		expect((await listed()).unread).toBe(0);
		// The person reads (their own message) BEFORE the result exists.
		const t0 = new Date().toISOString();
		expect((await call(owner, "POST", `/conversations/${c3}/read`, { at: t0 })).body.readAt).toBe(
			t0,
		);
		await new Promise((ok) => setTimeout(ok, 5));
		const m = (await call(as("caro"), "POST", "/runner/claim")).body;
		await call(as("caro"), "POST", `/runner/messages/${m.id}/result`, {
			state: "done",
			text: "42",
		});
		expect(m.id).toBe(sent.body.id);
		// The result is unseen although its row is older than the read mark.
		expect((await listed()).unread).toBe(1);
		const inbox = await call(owner, "GET", "/inbox");
		expect(inbox.body.results.map((x: MessageRowT) => x.id)).toContain(m.id);
		const fin = row(m.id).finished_at as string;
		await call(owner, "POST", `/conversations/${c3}/read`, { at: fin });
		expect((await listed()).unread).toBe(0);
		expect(
			(await call(owner, "GET", "/inbox")).body.results.map((x: MessageRowT) => x.id),
		).not.toContain(m.id);
		// Never backwards; a bad time is refused.
		expect((await call(owner, "POST", `/conversations/${c3}/read`, { at: t0 })).body.readAt).toBe(
			fin,
		);
		expect(
			(await call(owner, "POST", `/conversations/${c3}/read`, { at: "ayer" })).body.error,
		).toBe("invalid-at");
		// last_activity_at moved with the result.
		expect((await listed()).lastActivityAt).toBe(fin);
	});

	it("archived between the route's read and the INSERT (#347): 409 conversation-archived, nothing written", async () => {
		const { AcpConversations } = await import("./conversations.js");
		const c = (await newConv(347, "Carrera")).body.id as string;
		const before = Number(
			(
				db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE conversation_id = ?").get(c) as {
					n: number;
				}
			).n,
		);
		// The person archives it from another tab right after the route read it live.
		const real = AcpConversations.prototype.get;
		const spy = vi.spyOn(AcpConversations.prototype, "get").mockImplementation(async function (
			this: InstanceType<typeof AcpConversations>,
			...args: Parameters<typeof real>
		) {
			const read = await real.apply(this, args);
			if (read?.id === c)
				db.prepare(
					"UPDATE conversations SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
				).run(c);
			return read;
		});
		try {
			for (const body of [
				{ to: "ana", body: "x", conversationId: c },
				{ to: ["ana", "beto"], body: "x", conversationId: c, clientId: "race-347" },
				{ team: true, body: "x", conversationId: c, clientId: "race-347-team" },
			]) {
				db.prepare("UPDATE conversations SET archived_at = NULL WHERE id = ?").run(c);
				const r = await call(owner, "POST", "/messages", body);
				expect(r.status).toBe(409);
				expect(r.body.error).toBe("conversation-archived");
			}
		} finally {
			spy.mockRestore();
		}
		const after = db
			.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE conversation_id = ?")
			.get(c) as { n: number };
		expect(Number(after.n)).toBe(before);
		// The guard is in send() itself: an agent's or a delivery's send into it is refused too.
		const { ConversationArchivedError } = await import("./agents.js");
		await expect(
			acp.send({
				ownerUserId: OWNER,
				from: "ana",
				to: "beto",
				body: "x",
				projectId: PC,
				conversationId: c,
			}),
		).rejects.toBeInstanceOf(ConversationArchivedError);
		// Out of the way of the Archive list below: nothing names it.
		db.prepare("DELETE FROM conversations WHERE id = ?").run(c);
	});

	it("rename, archive: an archived conversation leaves the list and takes no post; works record their conversation", async () => {
		expect(
			(await call(owner, "PATCH", `/conversations/${c2}`, { title: "Diseño v2" })).body.title,
		).toBe("Diseño v2");
		const a = await call(owner, "POST", `/conversations/${c2}/archive`);
		expect(a.body.archivedAt).toBeTruthy();
		const live = (await call(owner, "GET", `/projects/${PC}/conversations`)).body.map(
			(c: { id: string }) => c.id,
		);
		expect(live).not.toContain(c2);
		const arch = (await call(owner, "GET", `/projects/${PC}/conversations?archived=1`)).body.map(
			(c: { id: string }) => c.id,
		);
		expect(arch).toEqual([c2]);
		expect(
			(await call(owner, "POST", "/messages", { to: "ana", body: "x", conversationId: c2 })).body
				.error,
		).toBe("conversation-archived");
		// A work created by the person from a conversation.
		await call(owner, "PATCH", "/agents/ana", { maxConcurrency: 2 });
		const w = await call(owner, "POST", "/works", {
			agent: "ana",
			id: "conv-work",
			conversationId: c1,
		});
		expect(w.status).toBe(201);
		expect(w.body.conversationId).toBe(c1);
		expect(
			(await call(owner, "POST", "/works", { agent: "fuera", id: "conv-w2", conversationId: c1 }))
				.body.error,
		).toBe("not-in-project");
		// A work and a conversation on one message: both are kept.
		const both = await call(owner, "POST", "/messages", {
			to: "ana",
			body: "en el trabajo",
			conversationId: c1,
			work: "conv-work",
		});
		expect(both.body).toMatchObject({ conversation_id: c1, context: "conv-work" });
		await work("ana");
	});

	// Today's behavior pinned, not a rule (#1686): Etapa 1 changes it.
	it("cambia en la Etapa 1: hoy una ejecución sin tema le escribe directo a un agente de otro proyecto (201)", async () => {
		const sent = await call(owner, "POST", "/messages", {
			to: "ana",
			body: "archivo",
			projectId: PC,
		});
		expect(sent.body).toMatchObject({ conversation_id: null, project_id: PC });
		const m = (await call(as("ana"), "POST", "/runner/claim")).body;
		expect(m.id).toBe(sent.body.id);
		const inside = await call(as("ana"), "POST", "/messages", { to: "caro", body: "x" });
		expect(inside.body).toMatchObject({ conversation_id: null, project_id: PC });
		const outside = await call(as("ana"), "POST", "/messages", { to: "fuera", body: "privado" });
		expect(outside.status).toBe(201);
		expect(outside.body).toMatchObject({ conversation_id: null, project_id: null });
		await call(as("ana"), "POST", `/runner/messages/${m.id}/result`, { state: "done", text: "." });
	});

	it("a consult inside the project whose run is interrupted: the unfinished notice stays in the conversation", async () => {
		const sent = await call(owner, "POST", "/messages", {
			to: "ana",
			body: "revisá con beto",
			conversationId: c1,
		});
		const m = (await call(as("ana"), "POST", "/runner/claim")).body;
		expect(m.id).toBe(sent.body.id);
		const consult = await call(as("ana"), "POST", "/messages", { to: "beto", body: "¿estado?" });
		expect(consult.body).toMatchObject({ conversation_id: c1, project_id: PC });
		// beto may have older messages queued: run them first.
		let b = (await call(as("beto"), "POST", "/runner/claim")).body;
		while (b.id !== consult.body.id) {
			await call(as("beto"), "POST", `/runner/messages/${b.id}/result`, {
				state: "done",
				text: ".",
			});
			b = (await call(as("beto"), "POST", "/runner/claim")).body;
		}
		await call(as("beto"), "POST", `/runner/messages/${b.id}/result`, {
			state: "uncertain",
			note: "corte",
		});
		const notice = db
			.prepare("SELECT * FROM agent_messages WHERE reply_to = ? AND note = 'unfinished:uncertain'")
			.get(consult.body.id) as Record<string, unknown>;
		expect(notice).toMatchObject({ conversation_id: c1, project_id: PC, to_id: "ana" });
		await call(as("ana"), "POST", `/runner/messages/${m.id}/result`, { state: "done", text: "." });
	});
});

describe("indexed reads: the hot reads go by index, never through the owner's whole history (v28)", () => {
	// Enough rows that the plan is not the one of a near-empty table, and
	// ANALYZE so the planner has statistics.
	const PD = "p-reads";
	const convs: string[] = [];
	const cid = (n: number) => `d1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

	beforeAll(() => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Reads', 'c-reads', 'h')",
		).run(PD, OWNER);
		const conv = db.prepare(
			"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash, read_at) VALUES (?, ?, ?, ?, ?, 'h', ?)",
		);
		const msg = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id,
				created_at, finished_at, result_text, reviewed_at)
			 VALUES (?, ?, ?, 'request', 'x', ?, ?, ?, ?, ?, ?, ?)`,
		);
		const q = db.prepare(
			"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'ana', ?, '{}', ?)",
		);
		const t = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
		const QSTATES = ["delivered", "orphaned", "withdrawn", "delivered", "answered", "delivered"];
		let i = 0;
		for (let n = 1; n <= 30; n++) {
			const id = cid(n);
			convs.push(id);
			// Most topics read up to their end; a few never read.
			conv.run(id, OWNER, PD, `T${n}`, `cr-reads-${n}`, n % 10 === 0 ? null : t(1_000_000));
			for (let k = 0; k < 40; k++, i++) {
				const mine = k % 2 === 0;
				const state = k === 7 ? "uncertain" : "done";
				const r = msg.run(
					OWNER,
					mine ? "owner" : "ana",
					mine ? "ana" : "beto",
					state,
					PD,
					id,
					t(i),
					t(i + 1),
					mine ? "r" : null,
					state === "uncertain" ? t(i + 2) : null,
				);
				// Questions as they accumulate: almost all closed, in every closed state.
				if (k % 8 === 1) q.run(OWNER, Number(r.lastInsertRowid), QSTATES[(n + k) % QSTATES.length]);
			}
		}
		const anyMsg = (db.prepare("SELECT MAX(id) AS id FROM agent_messages").get() as { id: number })
			.id;
		q.run(OWNER, anyMsg, "open");
		// The Archive: project posts and direct messages outside any conversation.
		for (let k = 0; k < 300; k++, i++)
			msg.run(OWNER, "owner", "solo", "done", k % 2 ? PD : null, null, t(i), t(i + 1), "r", null);
	});

	type Plan = { sql: string; plan: string[] };
	async function plansOf(fn: () => Promise<unknown>): Promise<Plan[]> {
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			await fn();
		} finally {
			captured = null;
		}
		const plans = got.map((s) => ({
			sql: s.sql.replace(/\s+/g, " ").trim(),
			plan: (
				db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...bindOf(s.params)) as Array<{
					detail: string;
				}>
			).map((r) => r.detail),
		}));
		// PLAN_DUMP=1 prints every plan (what the PR shows before/after).
		if (process.env.PLAN_DUMP)
			for (const p of plans) console.log(`${p.sql}\n  ${p.plan.join("\n  ")}\n`);
		return plans;
	}
	// A whole-table read of the messages or questions, one bounded only by the
	// owner — what grows with every message the owner ever sent — or a whole
	// topic's history (owner + conversation and nothing else). The partial
	// index of unreviewed runs is bounded by its own predicate; a scan of the
	// conversations (`c`) is bounded by the topics, not by the messages.
	const OWNER_ONLY =
		/^SEARCH \w+ USING (?:COVERING )?INDEX idx_agent_(?:messages|questions)_(?!unreviewed)\w+ \(owner_user_id=\?\)$/;
	const WHOLE_TOPIC =
		/USING (?:COVERING )?INDEX idx_agent_messages_(?!unreviewed)\w+ \(owner_user_id=\? AND conversation_id=\?\)$/;
	// An FTS5 MATCH (`VIRTUAL TABLE INDEX n:M…`) is a lookup in the search
	// index, not a scan of the table (#147).
	const SCAN = /^SCAN (?!json_each\b|\(subquery-|c$|CONSTANT ROW$|\w+ VIRTUAL TABLE INDEX \d+:M)/;
	function expectBounded(plans: Plan[]) {
		expect(plans.length).toBeGreaterThan(0);
		const bad = plans.flatMap((p) =>
			p.plan
				.filter((l) => OWNER_ONLY.test(l) || WHOLE_TOPIC.test(l) || SCAN.test(l))
				.map((l) => `${l}  ←  ${p.sql}`),
		);
		expect(bad).toEqual([]);
	}

	it("v28 is recorded", () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 28").get()).toBeTruthy();
	});

	it("GET /messages (st): everything to or from the calling agent, any scope", async () => {
		const r = await call(as("solo"), "GET", "/messages");
		expect(r.body.length).toBeGreaterThan(0);
		expect(r.body.every((m: MessageRowT) => m.to_id === "solo" || m.from_id === "solo")).toBe(true);
		const older = await call(as("solo"), "GET", `/messages?before=${r.body[0].id}`);
		expect(older.body.every((m: MessageRowT) => m.id < r.body[0].id)).toBe(true);
	});

	it("the three feeds answer their page ascending, cut at the newest 100 before `before`", async () => {
		const ids = (where: string, params: unknown[], before: number) =>
			(
				db
					.prepare(
						`SELECT id FROM agent_messages WHERE owner_user_id = ? AND ${where} AND id < ? ORDER BY id DESC LIMIT 100`,
					)
					.all(OWNER, ...bindOf(params), before) as Array<{ id: number }>
			)
				.map((r) => r.id)
				.reverse();
		const feeds = [
			[`/conversations/${convs[3]}/feed`, "conversation_id = ?", [convs[3]]],
			[`/projects/${PD}/feed`, "conversation_id IS NULL AND project_id = ?", [PD]],
			[
				"/agents/solo/feed",
				"conversation_id IS NULL AND (to_id = ? OR from_id = ?)",
				["solo", "solo"],
			],
		] as const;
		for (const [path, where, params] of feeds) {
			const first = ids(where, params, Number.MAX_SAFE_INTEGER);
			const got = (await call(owner, "GET", path)).body.messages.map((m: MessageRowT) => m.id);
			expect(got).toEqual(first);
			const before = first[Math.floor(first.length / 2)];
			const older = (await call(owner, "GET", `${path}?before=${before}`)).body.messages;
			expect(older.map((m: MessageRowT) => m.id)).toEqual(ids(where, params, before));
		}
	});

	it("a conversation's feed keeps to its page the questions read by the page's id range", async () => {
		const [mine, other] = [cid(901), cid(902)];
		for (const [id, n] of [
			[mine, 901],
			[other, 902],
		] as const)
			db.prepare(
				"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, ?, 'Q', ?, 'h')",
			).run(id, OWNER, PD, `cr-reads-${n}`);
		const post = (conv: string) =>
			Number(
				db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id) VALUES (?, 'owner', 'ana', 'request', 'x', 'done', ?, ?)",
					)
					.run(OWNER, PD, conv).lastInsertRowid,
			);
		const ask = (messageId: number) =>
			Number(
				db
					.prepare(
						"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'ana', ?, '{}', 'delivered')",
					)
					.run(OWNER, messageId).lastInsertRowid,
			);
		const first = post(mine);
		const foreign = ask(post(other)); // inside [first, last] of the page
		const own = ask(post(mine));
		const r = await call(owner, "GET", `/conversations/${mine}/feed`);
		expect(r.body.messages.map((m: MessageRowT) => m.id)[0]).toBe(first);
		const got = r.body.questions.map((q: { id: number }) => q.id);
		expect(got).not.toContain(foreign);
		expect(got).toEqual([own]);
	});

	// The same plans with no statistics (as deployed: nobody runs ANALYZE)
	// and with them (were PRAGMA optimize ever run): neither may change them.
	describe.each([
		["without statistics", false],
		["after ANALYZE", true],
	])("%s", (_label, analyze) => {
		beforeAll(() => {
			if (analyze) db.exec("ANALYZE");
			else
				expect(
					db.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'").get(),
				).toBeUndefined();
		});

		it("a conversation's feed reads its messages by idx_agent_messages_conversation, with and without ?before=", async () => {
			for (const q of ["", "?before=500"]) {
				const plans = await plansOf(async () => {
					const r = await call(owner, "GET", `/conversations/${convs[3]}/feed${q}`);
					expect(r.status).toBe(200);
					expect(r.body.messages.length).toBeGreaterThan(0);
				});
				const page = plans.find((p) =>
					/^SELECT \* FROM agent_messages INDEXED BY idx_agent_messages_conversation/.test(p.sql),
				);
				expect(page?.plan.join("\n")).toMatch(
					/SEARCH agent_messages USING INDEX idx_agent_messages_conversation \(owner_user_id=\? AND conversation_id=\? AND id<\?\)/,
				);
				expectBounded(plans);
			}
		});

		it("search (every group), the topic's search bar, saved and a page around a message (#147): the index's MATCH, then agent_messages by primary key", async () => {
			// A few matches among the 1,500 messages of the fixture.
			const hit = db.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id) VALUES (?, 'owner', 'ana', 'request', 'aguja en el pajar', 'done', ?, ?)",
			);
			const hits = [convs[2], convs[3], null].map((c) =>
				Number(hit.run(OWNER, PD, c ?? null).lastInsertRowid),
			);
			await call(owner, "PUT", `/messages/${hits[2]}/saved`);
			const paths = [
				"/search?q=aguja",
				`/search?q=aguja&projectId=${PD}`,
				"/search?q=aguja&archived=1",
				`/search?q=aguja&type=messages&cursor=${hits[2]}`,
				`/conversations/${convs[3]}/search?q=aguja`,
				"/saved",
				`/saved?projectId=${PD}`,
				`/conversations/${convs[3]}/feed?around=${hits[1]}`,
				`/conversations/${convs[3]}/feed?after=${hits[1] - 10}`,
			];
			for (const path of paths) {
				const plans = await plansOf(async () => {
					const r = await call(owner, "GET", path);
					expect(r.status).toBe(200);
				});
				for (const fts of plans.filter((p) => /agent_messages_fts MATCH/.test(p.sql))) {
					const lines = fts.plan.join("\n");
					expect(lines).toMatch(/SCAN f VIRTUAL TABLE INDEX \d+:M/);
					// One row per match, by its rowid: the primary key, or (after
					// ANALYZE) a covering index probed with that rowid.
					expect(lines).toMatch(
						/SEARCH m USING (?:INTEGER PRIMARY KEY \(rowid=\?\)|(?:COVERING )?INDEX \w+ \(.*rowid=\?\))/,
					);
				}
				expectBounded(plans);
			}
			const found = await call(owner, "GET", "/search?q=aguja&archived=1");
			// Newest first (each of the two runs adds its three).
			expect(found.body.messages.items.map((r: { id: number }) => r.id).slice(0, 3)).toEqual(
				[...hits].reverse(),
			);
		});

		it("the Archive feeds read only what belongs to no conversation", async () => {
			for (const path of [`/projects/${PD}/feed`, "/agents/solo/feed"]) {
				const plans = await plansOf(async () => {
					expect((await call(owner, "GET", path)).status).toBe(200);
				});
				const page = plans.find((p) =>
					/^SELECT \* FROM agent_messages INDEXED BY idx_agent_messages_conversation/.test(p.sql),
				);
				expect(page?.plan.join("\n")).toMatch(
					/idx_agent_messages_conversation \(owner_user_id=\? AND conversation_id=\? AND id<\?\)/,
				);
			}
		});

		it("an agent's page (st list, GET /messages?agent=) is two ranges bounded by the page, by to_id and by from_id", async () => {
			for (const who of [as("solo"), owner]) {
				for (const q of ["", "?before=500"]) {
					const path = "user" in who ? `/messages?agent=ana${q}` : `/messages${q}`;
					const plans = await plansOf(async () => {
						expect((await call(who, "GET", path)).status).toBe(200);
					});
					const page = plans.find((p) => /UNION/.test(p.sql));
					const lines = page?.plan.join("\n") ?? "";
					expect(lines).toMatch(
						/idx_agent_messages_to \(owner_user_id=\? AND to_id=\? AND id<\?\)/,
					);
					expect(lines).toMatch(
						/idx_agent_messages_from \(owner_user_id=\? AND from_id=\? AND id<\?\)/,
					);
					expectBounded(plans);
				}
			}
		});

		it("an empty claim is one indexed SELECT and no UPDATE (R25)", async () => {
			const idle = {
				owner_user_id: OWNER,
				name: "nadie",
				agent_id: "x",
			} as import("./agents.js").AgentRow;
			for (const slot of [1, 2]) {
				const plans = await plansOf(async () => {
					expect(await acp.claim(idle, slot)).toBeNull();
				});
				expect(plans).toHaveLength(1);
				expect(plans[0].sql).toMatch(/^SELECT 1 FROM agent_messages/);
				expect(plans[0].plan).toHaveLength(1);
				expect(plans[0].plan[0]).toMatch(
					/^SEARCH m USING (COVERING )?INDEX idx_agent_messages_(inbox|running) \(\w+=\? AND \w+=\? AND \w+=\?\)$/,
				);
			}
		});

		it("a claim never goes through the agent's history, whatever the candidates and its length (R25)", async () => {
			const d1 = (state: string, slot: number | null, at: string | null) =>
				db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, context, slot, started_at) VALUES (?, 'owner', 'largo', 'request', 'x', ?, 'w', ?, ?)",
					)
					.run(OWNER, state, slot, at);
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES ('s-largo', ?, 'largo', 'st-largo', 'running')",
			).run(OWNER);
			const largo = await acp.create("s-largo", OWNER, "largo");
			await acp.setMaxConcurrency(OWNER, "largo", 3);
			for (let k = 0; k < 3_000; k++) d1("done", 2, "2026-01-01T00:00:00.000Z");
			// Many candidates, all of a key slot 2 holds: slot 3 leaves every one.
			for (let k = 0; k < 50; k++) d1("pending", null, null);
			const plans = await plansOf(async () => {
				// Once per candidate, 150,000 rows; squared, 9·10^6 (seconds).
				const t0 = Date.now();
				expect(await acp.claim(largo, 3)).toBeNull();
				expect(Date.now() - t0).toBeLessThan(1_000);
			});
			const update = plans.find((p) => /^UPDATE/.test(p.sql));
			const history = (update?.plan ?? []).filter((l) =>
				/ \(owner_user_id=\? AND to_id=\?\)$/.test(l),
			);
			expect(history).toEqual([]);
			// What each slot last started: one search per slot, by its own index.
			expect((update?.plan ?? []).join("\n")).toMatch(
				/SEARCH x USING COVERING INDEX idx_agent_messages_slot \(owner_user_id=\? AND to_id=\? AND slot=\?\)/,
			);
			// …and only that (the guards read the running rows, not a slot's past).
			expect(
				(update?.plan ?? []).filter(
					(l) => /idx_agent_messages_slot/.test(l) && !/^SEARCH x /.test(l),
				),
			).toEqual([]);
			const busy = await plansOf(() => acp.runningInSlot(largo, 2));
			expect(busy[0].plan).toEqual([
				expect.stringMatching(/idx_agent_messages_running \(state=\?/),
			]);
			// Every other read of the messages goes by state or by rowid; nothing scans them.
			const reads = (update?.plan ?? []).filter((l) =>
				/^(SCAN|SEARCH) (agent_messages|[hmxy])\b/.test(l),
			);
			expect(reads.length).toBeGreaterThan(4);
			expect(
				reads.filter((l) => !/INTEGER PRIMARY KEY|state=\?|owner_user_id=\? AND to_id=\?/.test(l)),
			).toEqual([]);
			expect((await acp.claim(largo, 2))?.context).toBe("w");
			db.prepare("DELETE FROM agent_messages WHERE to_id = 'largo'").run();
			db.prepare("DELETE FROM sessions WHERE session_id = 's-largo'").run();
		});

		it("the claim's header (§1.7): the other runs by state, their topics and the task by primary key", async () => {
			const ana = {
				owner_user_id: OWNER,
				name: "ana",
				agent_id: "x-ana",
			} as import("./agents.js").AgentRow;
			const run = (conv: string) =>
				Number(
					db
						.prepare(
							"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, started_at) VALUES (?, 'owner', 'ana', 'request', 'x', 'running', ?, ?, ?)",
						)
						.run(OWNER, PD, conv, "2026-01-02T00:00:00.000Z").lastInsertRowid,
				);
			const ids = [run(convs[0]), run(convs[1]), run(convs[2])];
			const task = Number(
				db
					.prepare(
						"INSERT INTO tasks (owner_user_id, project_id, type, title, status, created_by, updated_by) VALUES (?, ?, 'task', 'T', 'review', 'owner', 'owner')",
					)
					.run(OWNER, PD).lastInsertRowid,
			);
			db.prepare(
				"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at) VALUES (?, ?, 'owner', 'status', '{}', '2026-01-03T00:00:00.000Z')",
			).run(OWNER, task);
			try {
				const msg = { id: ids[0], context: null } as import("./agents.js").MessageRow;
				let others: unknown[] = [];
				const plans = await plansOf(async () => {
					others = (await acp.othersRunning(ana, msg)).others;
					expect(await acp.taskHeader(OWNER, task)).toEqual({
						id: task,
						title: "T",
						status: "review",
						since: "2026-01-03T00:00:00.000Z",
					});
				});
				expect(others).toHaveLength(2);
				expectBounded(plans);
				const lines = plans.flatMap((p) => p.plan).join("\n");
				expect(lines).toMatch(
					/idx_agent_messages_running \(state=\? AND owner_user_id=\? AND to_id=\?\)/,
				);
				expect(lines).toMatch(/SEARCH c USING INDEX \w+ \(id=\?\) LEFT-JOIN/);
				expect(lines).toMatch(/SEARCH tasks USING INTEGER PRIMARY KEY \(rowid=\?\)/);
				expect(lines).toMatch(/idx_task_events_task \(owner_user_id=\? AND task_id=\?\)/);
			} finally {
				db.prepare("DELETE FROM agent_messages WHERE id IN (?, ?, ?)").run(...ids);
				db.prepare("DELETE FROM task_events WHERE task_id = ?").run(task);
				db.prepare("DELETE FROM tasks WHERE id = ?").run(task);
			}
		});

		it("[st-contexto] (#512): the task, its parent, links, open deps and waits by key", async () => {
			const ins = (parent: number | null, status: string) =>
				Number(
					db
						.prepare(
							"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, created_by, updated_by) VALUES (?, ?, ?, ?, 'T', ?, 'owner', 'owner')",
						)
						.run(OWNER, PD, parent, parent === null ? "story" : "task", status).lastInsertRowid,
				);
			const parent = ins(null, "doing");
			const t = ins(parent, "doing");
			const dep = ins(parent, "todo");
			db.prepare(
				"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'dep', ?, 'owner'), (?, ?, 'pr', '7', 'owner')",
			).run(OWNER, t, String(dep), OWNER, t);
			try {
				let facts: unknown = null;
				const plans = await plansOf(async () => {
					facts = await new AcpTasks(acp, {} as never).contextFacts(OWNER, t);
				});
				expect(facts).toMatchObject({
					id: t,
					prs: ["7"],
					openDeps: [{ id: dep }],
					parent: { id: parent },
				});
				expectBounded(plans);
				// By key: never a range of the owner's tasks.
				for (const p of plans.filter((x) => /\b(tasks|task_links)\b/.test(x.sql)))
					expect(p.plan.join("\n"), p.sql).not.toMatch(/ \(owner_user_id=\?\)$/m);
			} finally {
				db.prepare("DELETE FROM task_links WHERE task_id = ?").run(t);
				db.prepare("DELETE FROM tasks WHERE id IN (?, ?, ?)").run(t, dep, parent);
			}
		});

		it("a request's reply is found by reply_to, not through the owner's history", () => {
			for (const sql of [
				"SELECT * FROM agent_messages WHERE owner_user_id = ? AND reply_to = ? AND kind = 'reply'",
				`SELECT 1 FROM agent_messages m WHERE m.owner_user_id = ? AND m.id = ? AND NOT EXISTS (SELECT 1 FROM agent_messages x
					WHERE x.owner_user_id = m.owner_user_id AND x.reply_to = m.id AND x.kind = 'reply'
					AND x.body LIKE 'Tu mensaje #' || m.id || ' a @' || m.to_id || ' no terminó: ' || CASE m.state WHEN 'failed' THEN 'falló' ELSE 'se interrumpió' END || '%')`,
			]) {
				const plan = (
					db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(OWNER, 1) as Array<{ detail: string }>
				).map((r) => r.detail);
				expect(plan.join("\n")).toMatch(
					/idx_agent_messages_reply \(owner_user_id=\? AND reply_to=\?\)/,
				);
			}
		});

		it("the topic list, the inbox and /agents read no owner-wide range of messages or questions", async () => {
			for (const path of [`/projects/${PD}/conversations`, "/inbox", "/agents"]) {
				const plans = await plansOf(async () => {
					expect((await call(owner, "GET", path)).status).toBe(200);
				});
				expectBounded(plans);
			}
		});
	});

	it("the batches (#893): «marcar todo como visto» and reviewing every interruption go by index", async () => {
		// Captured, not applied (the statement fails before it runs): this data stays as it is.
		for (const [body, stmt] of [
			[{ projectId: PD }, /^\s*UPDATE conversations AS c/],
			[{}, /^\s*UPDATE conversations AS c/],
		] as const) {
			const plans = (
				await plansOf(async () => {
					failOnce = stmt;
					expect((await call(owner, "POST", "/conversations/read", body)).status).toBe(500);
				})
			).filter((p) => stmt.test(p.sql));
			expect(plans).toHaveLength(1);
			const all = plans[0].plan.join("\n");
			expect(all).toMatch(
				/idx_agent_messages_conv_finished \(owner_user_id=\? AND conversation_id=\? AND finished_at>\?\)/,
			);
			expect(all).toMatch(
				/idx_agent_messages_conv_created \(owner_user_id=\? AND conversation_id=\? AND created_at>\?\)/,
			);
			expectBounded(plans);
		}
		const plans = await plansOf(async () => {
			failOnce = /^\s*UPDATE agent_messages INDEXED BY/;
			expect((await call(owner, "POST", "/messages/review", { all: true })).status).toBe(500);
		});
		expect(plans).toHaveLength(1);
		expect(plans[0].plan.join("\n")).toMatch(/idx_agent_messages_unreviewed \(owner_user_id=\?\)/);
	});

	it("the batches (#893): archiving, deleting, reading and muting topics walk only those topics, never by a scan", async () => {
		const ids = [convs[5], convs[6]];
		for (const [path, extra] of [
			["/conversations/archive", {}],
			["/conversations/delete", {}],
			["/conversations/read", {}],
			["/conversations/mute", { muted: true }],
		] as const) {
			const plans = await plansOf(async () => {
				expect((await call(owner, "POST", path, { ids, ...extra })).status).toBe(200);
			});
			const bad = plans.flatMap((p) =>
				p.plan
					.filter(
						(l) =>
							OWNER_ONLY.test(l) ||
							(SCAN.test(l) && !["SCAN CONSTANT ROW", "SCAN w", "SCAN json_each"].includes(l)),
					)
					.map((l) => `${l}  ←  ${p.sql}`),
			);
			expect(bad).toEqual([]);
		}
	});

	it("definitive deletion (#13): a topic and the Archive are deleted by index, never by a scan", async () => {
		const topic = convs[0];
		db.prepare(
			"UPDATE agent_questions SET state = 'delivered' WHERE message_id IN (SELECT id FROM agent_messages WHERE conversation_id = ?)",
		).run(topic);
		db.prepare(
			"UPDATE conversations SET archived_at = '2026-01-02T00:00:00.000Z' WHERE id = ?",
		).run(topic);
		for (const [path, status] of [
			[`/conversations/${topic}`, 204],
			[`/projects/${PD}/archive`, 200],
			["/agents/solo/archive", 200],
		] as const) {
			const plans = await plansOf(async () => {
				expect((await call(owner, "DELETE", path)).status).toBe(status);
			});
			expect(plans.some((p) => /^DELETE/.test(p.sql))).toBe(true);
			const all = plans.flatMap((p) => p.plan).join("\n");
			if (path.endsWith(`${PD}/archive`)) expect(all).toMatch(/idx_agent_messages_project/);
			if (path.startsWith("/agents/")) {
				expect(all).toMatch(/idx_agent_messages_to \(owner_user_id=\? AND to_id=\?\)/);
				expect(all).toMatch(/idx_agent_messages_from \(owner_user_id=\? AND from_id=\?\)/);
			}
			// Deleting a topic walks that topic (that is the point), nothing wider.
			// The works (`w`: a few rows per agent, never messages) may be scanned.
			const bad = plans.flatMap((p) =>
				p.plan
					.filter(
						(l) =>
							OWNER_ONLY.test(l) || (SCAN.test(l) && l !== "SCAN CONSTANT ROW" && l !== "SCAN w"),
					)
					.map((l) => `${l}  ←  ${p.sql}`),
			);
			expect(bad).toEqual([]);
		}
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE conversation_id = ?").get(topic),
		).toEqual({ n: 0 });
	});
});

describe("ACP tasks (v29)", () => {
	const PT = "p-t";
	const SIDS: Record<string, string> = {
		coord: "e0000000-0000-4000-8000-000000000001",
		dev2: "e0000000-0000-4000-8000-000000000002",
		qa2: "e0000000-0000-4000-8000-000000000003",
		lejos: "e0000000-0000-4000-8000-000000000004",
	};
	let conv: string;
	const task = (who: Who, id: number) => call(who, "GET", `/tasks/${id}`);
	const patch = (who: Who, id: number, body: Record<string, unknown>) =>
		call(who, "PATCH", `/tasks/${id}`, body);
	const version = async (id: number) => (await task(owner, id)).body.task.version as number;
	/** The person posts to the whole team of PT; every agent named claims its row. */
	async function teamRequest(clientId: string, claimers: string[]) {
		// Whatever earlier cases left in their queues first: the claim takes the oldest.
		// (Finishing a consult queues its reply to the asker: until all are empty.)
		for (let busy = true; busy; ) {
			busy = false;
			for (const a of Object.keys(SIDS)) {
				await finish(a);
				while ((await call(as(a), "POST", "/runner/claim")).status === 200) {
					busy = true;
					await finish(a);
				}
			}
		}
		const r = await call(owner, "POST", "/messages", {
			team: true,
			body: "armen el plan",
			conversationId: conv,
			clientId,
		});
		expect(r.status).toBe(201);
		for (const a of claimers) expect((await call(as(a), "POST", "/runner/claim")).status).toBe(200);
		return r.body.messages as MessageRowT[];
	}
	async function finish(agent: string) {
		const run = await call(as(agent), "GET", "/runner/running");
		if (run.status === 200)
			await call(as(agent), "POST", `/runner/messages/${run.body.id}/result`, {
				state: "done",
				text: "ok",
			});
	}

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Tareas', 'c-pt', 'h')",
		).run(PT, OWNER);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: name === "lejos" ? "p-2" : PT });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
		conv = (
			await call(owner, "POST", "/conversations", {
				projectId: PT,
				title: "Plan",
				clientRequestId: "f0000000-0000-4000-8000-000000000001",
			})
		).body.id;
	});

	it("v29 is recorded; two agents given the same team request get ONE goal, coordinated by the first", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 29").get()).toBeTruthy();
		await teamRequest("team-goal-0001", ["coord", "dev2"]);
		const first = await call(as("coord"), "POST", "/tasks", { goal: true, title: "Optimizar CI" });
		expect(first.status).toBe(201);
		expect(first.body).toMatchObject({
			parentId: null,
			coordinator: "coord",
			projectId: PT,
			conversationId: conv,
			originKey: "c:team-goal-0001",
			status: "todo",
			version: 1,
			existing: false,
			budget: { limit: 150, used: 0 },
		});
		const second = await call(as("dev2"), "POST", "/tasks", { goal: true, title: "Otro título" });
		expect(second.status).toBe(200);
		expect(second.body).toMatchObject({ id: first.body.id, coordinator: "coord", existing: true });
		// The person naming one of the request's rows reaches the same goal.
		const row = db
			.prepare("SELECT id FROM agent_messages WHERE client_id = 'team-goal-0001' AND to_id = 'qa2'")
			.get() as { id: number };
		const mine = await call(owner, "POST", "/tasks", {
			projectId: PT,
			title: "x",
			originMessageId: row.id,
		});
		expect(mine.body).toMatchObject({ id: first.body.id, existing: true });
		expect(
			(
				db
					.prepare("SELECT COUNT(*) AS n FROM tasks WHERE origin_key = 'c:team-goal-0001'")
					.get() as { n: number }
			).n,
		).toBe(1);
		await finish("coord");
		await finish("dev2");
	});

	it("concurrent goal creations for one request: one created, the other gets it", async () => {
		await teamRequest("team-goal-0002", ["coord", "dev2"]);
		const both = await Promise.all(
			["coord", "dev2"].map((a) => call(as(a), "POST", "/tasks", { goal: true, title: `de ${a}` })),
		);
		expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
		expect(new Set(both.map((r) => r.body.id)).size).toBe(1);
		await finish("coord");
		await finish("dev2");
	});

	it("an agent's goal needs a running message; the origin is never an argument", async () => {
		const r = await call({ agent: "coord", idle: true }, "POST", "/tasks", {
			goal: true,
			title: "sin mensaje",
		});
		expect(r.status).toBe(409);
		expect(r.body.error).toBe("execution-ended");
		expect(
			(await call(as("coord"), "POST", "/tasks", { title: "t", originMessageId: 1 })).body.error,
		).toBe("computed-by-backend");
		for (const [m, path, body] of [
			["POST", "/tasks", { title: "t" }],
			["GET", "/tasks", undefined],
			["GET", "/tasks/1", undefined],
			["PATCH", "/tasks/1", { version: 1, status: "doing" }],
		] as const) {
			const r = await call(as("solo"), m, path, body);
			expect([r.status, r.body.error]).toEqual([409, "no-project"]);
		}
	});

	let goal: number;
	let child: number;
	it("children: by rank, created by the coordinator or the person", async () => {
		goal = (await call(as("coord"), "POST", "/tasks", { title: "Objetivo suelto", type: "epic" }))
			.body.id;
		const c = await call(as("coord"), "POST", "/tasks", {
			parentId: goal,
			title: "Medir tiempos",
			assignee: "@dev2",
			reviewer: "qa2",
			priority: "high",
		});
		expect(c.status).toBe(201);
		expect(c.body).toMatchObject({
			parentId: goal,
			assignee: "dev2",
			reviewer: "qa2",
			coordinator: null,
			budget: null,
		});
		child = c.body.id;
		expect(
			(await call(as("dev2"), "POST", "/tasks", { parentId: goal, title: "x" })).body.error,
		).toBe("not-coordinator");
		// v45: a task's child is a bug by default; nothing goes under a bug.
		expect(c.body.type).toBe("task");
		const story = await call(as("coord"), "POST", "/tasks", {
			parentId: child,
			title: "h",
			type: "story",
		});
		expect(story.status).toBe(409);
		expect(story.body).toMatchObject({ error: "hierarchy", reason: "parent" });
		const bug = (
			await call(owner, "POST", "/tasks", { parentId: goal, title: "suelto", type: "bug" })
		).body.id as number;
		const under = await call(as("coord"), "POST", "/tasks", { parentId: bug, title: "nieta" });
		expect(under.status).toBe(409);
		expect(under.body).toMatchObject({ error: "hierarchy", parent: { id: bug, type: "bug" } });
		db.prepare("DELETE FROM task_events WHERE task_id = ?").run(bug);
		db.prepare("DELETE FROM tasks WHERE id = ?").run(bug);
		expect(
			(await call(owner, "POST", "/tasks", { parentId: goal, title: "de la persona" })).status,
		).toBe(201);
		expect(
			(await call(as("coord"), "POST", "/tasks", { parentId: goal, title: "x", assignee: "lejos" }))
				.body,
		).toMatchObject({
			error: "not-in-project",
		});
		// The schema itself: a child carries no coordinator (CHECK), and its rank is below its parent's (trigger).
		expect(() =>
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, created_by, updated_by, coordinator) VALUES (?, ?, ?, 'task', 't', 'x', 'x', 'x')",
				)
				.run(OWNER, PT, goal),
		).toThrow(/CHECK/);
		expect(() =>
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, created_by, updated_by) VALUES (?, ?, ?, 'task', 't', 'x', 'x')",
				)
				.run(OWNER, PT, child),
		).toThrow(/hierarchy/);
	});

	it("the matrix: the assignee moves and blocks its task, the coordinator assigns; nobody else", async () => {
		let v = await version(child);
		const moved = await patch(as("dev2"), child, { version: v, status: "doing" });
		expect(moved.status).toBe(200);
		expect(moved.body).toMatchObject({ status: "doing", version: v + 1, updatedBy: "dev2" });
		v++;
		expect((await patch(as("coord"), child, { version: v, status: "review" })).body).toMatchObject({
			error: "not-allowed",
			need: "assignee",
		});
		expect((await patch(as("dev2"), child, { version: v, priority: "low" })).body).toMatchObject({
			error: "not-allowed",
			need: "coordinator",
		});
		expect((await patch(as("qa2"), child, { version: v, blockedReason: "x" })).status).toBe(403);
		expect(
			(await patch(as("dev2"), child, { version: v, blockedReason: "espera el runner" })).status,
		).toBe(200);
		v++;
		expect(
			(await patch(as("dev2"), child, { version: v, blockedReason: null })).body.blockedReason,
		).toBeNull();
		v++;
		expect((await patch(as("coord"), child, { version: v, priority: "normal" })).status).toBe(200);
		expect((await patch(as("dev2"), child, { version: v + 1 })).body.error).toBe(
			"nothing-to-change",
		);
		expect((await patch(as("dev2"), child, { status: "todo" })).body.error).toBe(
			"version-required",
		);
	});

	it("done: never the assignee; the reviewer, the coordinator (not assignee) or the person", async () => {
		let v = await version(child);
		expect((await patch(as("dev2"), child, { version: v, status: "review" })).status).toBe(200);
		v++;
		const self = await patch(as("dev2"), child, { version: v, status: "done" });
		expect(self.status).toBe(403);
		expect(self.body.error).toBe("self-approval");
		const ok = await patch(as("qa2"), child, { version: v, status: "done" });
		expect(ok.status).toBe(200);
		expect(ok.body).toMatchObject({ status: "done", doneBy: "qa2" });
		expect(ok.body.doneAt).toBeTruthy();
		v++;
		// Reopening is an approver's too; the assignee cannot undo it.
		expect((await patch(as("dev2"), child, { version: v, status: "doing" })).body.error).toBe(
			"self-approval",
		);
		const reopened = await patch(as("coord"), child, { version: v, status: "doing" });
		expect(reopened.body).toMatchObject({ status: "doing", doneAt: null, doneBy: null });
		v++;
		// The coordinator assigned to its own task cannot approve it.
		const own = (
			await call(as("coord"), "POST", "/tasks", { parentId: goal, title: "mía", assignee: "coord" })
		).body;
		expect(
			(await patch(as("coord"), own.id, { version: own.version, status: "done" })).body.error,
		).toBe("self-approval");
		// Nor by reassigning it away in the same write.
		expect(
			(await patch(as("coord"), own.id, { version: own.version, status: "done", assignee: "dev2" }))
				.body.error,
		).toBe("self-approval");
		// Nor by reassigning it away first and approving it in a later write.
		const away = await patch(as("coord"), own.id, { version: own.version, assignee: "dev2" });
		expect(away.status).toBe(200);
		expect(
			(await patch(as("coord"), own.id, { version: away.body.version, status: "done" })).body.error,
		).toBe("self-approval");
		expect(
			(await patch(owner, own.id, { version: away.body.version, status: "done" })).body.doneBy,
		).toBe("owner");
	});

	it("concurrency: a write decided on an old version is refused with the current row", async () => {
		const v = await version(child);
		const [a, b] = await Promise.all([
			patch(as("coord"), child, { version: v, priority: "high" }),
			patch(as("coord"), child, { version: v, priority: "low" }),
		]);
		const statuses = [a.status, b.status].sort();
		expect(statuses).toEqual([200, 409]);
		const lost = a.status === 409 ? a : b;
		const won = a.status === 200 ? a : b;
		expect(lost.body.error).toBe("stale");
		expect(lost.body.task).toMatchObject({ version: v + 1, priority: won.body.priority });
		expect((await patch(as("coord"), child, { version: v, title: "viejo" })).status).toBe(409);
	});

	it("another project's task is the same 404 as a missing one, on every route", async () => {
		for (const id of [child, 999_999]) {
			expect((await task(as("lejos"), id)).body).toEqual({ error: "task-not-found" });
			expect((await patch(as("lejos"), id, { version: 1, status: "doing" })).body).toEqual({
				error: "task-not-found",
			});
			expect(
				(
					await call(as("lejos"), "POST", `/tasks/${id}/links`, {
						version: 1,
						kind: "pr",
						ref: "1",
					})
				).body,
			).toEqual({ error: "task-not-found" });
		}
		expect((await call(as("lejos"), "GET", `/tasks?projectId=${PT}`)).status).toBe(404);
		expect((await call(as("lejos"), "POST", "/tasks", { parentId: goal, title: "x" })).status).toBe(
			404,
		);
		expect((await call({ user: OTHER }, "GET", `/tasks/${child}`)).status).toBe(404);
		expect((await call({ user: OTHER }, "GET", `/tasks?projectId=${PT}`)).status).toBe(404);
	});

	it("#295: a session credential with nothing running writes nothing (reads still answer); unlink never touches another project's task", async () => {
		const idle = { agent: "coord", idle: true };
		const v = await version(child);
		for (const [m, path, body] of [
			["POST", "/tasks", { title: "x" }],
			["PATCH", `/tasks/${child}`, { version: v, priority: "low" }],
			["POST", `/tasks/${child}/links`, { version: v, kind: "pr", ref: "1" }],
			["POST", `/tasks/${child}/links/remove`, { version: v, kind: "pr", ref: "1" }],
			["POST", "/works", { agent: "dev2", id: "sin-run" }],
			["POST", "/works/sin-run/close", {}],
			["POST", "/works/sin-run/clean", {}],
		] as const)
			expect((await call(idle, m, path, body)).body, `${m} ${path}`).toEqual({
				error: "execution-ended",
			});
		expect(await version(child)).toBe(v);
		expect((await call(idle, "GET", `/tasks/${child}`)).status).toBe(200);
		expect((await call(idle, "GET", "/tasks")).status).toBe(200);
		// `relates` names another task: a task of another project is never written.
		const far = (await call(owner, "POST", "/tasks", { projectId: "p-2", title: "lejana" })).body
			.id;
		const by = () =>
			(db.prepare("SELECT updated_by FROM tasks WHERE id = ?").get(far) as { updated_by: string })
				.updated_by;
		const before = by();
		const r = await call(as("coord"), "POST", `/tasks/${child}/links/remove`, {
			version: v,
			kind: "relates",
			ref: String(far),
		});
		expect(r.body.error).toBe("link-not-found");
		expect(by()).toBe(before);
	});

	it("links: dependencies by the coordinator, work/pr/external by the assignee; versioned; one per ref", async () => {
		let v = await version(child);
		const pr = await call(as("dev2"), "POST", `/tasks/${child}/links`, {
			version: v,
			kind: "pr",
			ref: "812",
		});
		expect(pr.status).toBe(200);
		expect(pr.body.version).toBe(v + 1);
		expect(pr.body.links).toEqual([
			expect.objectContaining({ kind: "pr", ref: "812", createdBy: "dev2" }),
		]);
		v++;
		expect(
			(
				await call(as("dev2"), "POST", `/tasks/${child}/links`, {
					version: v - 1,
					kind: "external",
					ref: "x",
				})
			).body.error,
		).toBe("stale");
		expect(
			(
				await call(as("dev2"), "POST", `/tasks/${child}/links`, {
					version: v,
					kind: "dep",
					ref: goal,
				})
			).body,
		).toMatchObject({
			error: "not-allowed",
			need: "coordinator",
		});
		expect(
			(
				await call(as("coord"), "POST", `/tasks/${child}/links`, {
					version: v,
					kind: "dep",
					ref: child,
				})
			).body.error,
		).toBe("self-dependency");
		const sibling = (await call(as("coord"), "POST", "/tasks", { parentId: goal, title: "antes" }))
			.body.id;
		expect(
			(
				await call(as("coord"), "POST", `/tasks/${child}/links`, {
					version: v,
					kind: "dep",
					ref: sibling,
				})
			).status,
		).toBe(200);
		v++;
		expect(
			(
				await call(as("dev2"), "POST", `/tasks/${child}/links`, {
					version: v,
					kind: "work",
					ref: "no-existe",
				})
			).body.error,
		).toBe("work-not-found");
		expect(
			(
				await call(as("dev2"), "POST", `/tasks/${child}/links`, {
					version: v,
					kind: "pr",
					ref: "rm -rf",
				})
			).body.error,
		).toBe("bad-pr");
		// The same link again: nothing changes, not even the version.
		const again = await call(as("dev2"), "POST", `/tasks/${child}/links`, {
			version: v,
			kind: "pr",
			ref: "812",
		});
		expect(again.status).toBe(200);
		expect(again.body.version).toBe(v);
		expect(
			(await call(as("qa2"), "POST", `/tasks/${child}/links`, { version: v, kind: "pr", ref: "9" }))
				.status,
		).toBe(403);
	});

	it("handoff: the coordinator or the person hands the goal over; the old one loses its authority; all of it is history", async () => {
		const g = await task(owner, goal);
		expect(
			(await patch(as("dev2"), goal, { version: g.body.task.version, coordinator: "dev2" })).status,
		).toBe(403);
		// An agent hands a root over with its note (#512): without one, nothing changes.
		expect(
			(await patch(as("coord"), goal, { version: g.body.task.version, coordinator: "@qa2" })).body
				.error,
		).toBe("note-required");
		const handNote = "Decisiones: CI en dos jobs.\nDescartado: cache global.\nPróximo paso: medir.";
		const h = await patch(as("coord"), goal, {
			version: g.body.task.version,
			coordinator: "@qa2",
			note: handNote,
		});
		expect(h.body).toMatchObject({ coordinator: "qa2", note: { text: handNote, by: "coord" } });
		expect(
			(await call(as("coord"), "POST", "/tasks", { parentId: goal, title: "x" })).body.error,
		).toBe("not-coordinator");
		expect(
			(await patch(as("coord"), child, { version: await version(child), priority: "low" })).status,
		).toBe(403);
		expect(
			(await patch(as("qa2"), child, { version: await version(child), priority: "low" })).status,
		).toBe(200);
		expect((await patch(as("qa2"), child, { version: 1, coordinator: "dev2" })).body.error).toBe(
			"not-a-root",
		);
		expect(
			(await patch(as("qa2"), goal, { version: h.body.version, coordinator: null })).body.error,
		).toBe("coordinator-required");

		const shown = await task(as("dev2"), child);
		expect(shown.body.parent).toMatchObject({ id: goal, coordinator: "qa2" });
		const kinds = shown.body.events.map((e: { kind: string }) => e.kind);
		expect(kinds[0]).toBe("created");
		expect(kinds).toEqual(
			expect.arrayContaining([
				"status",
				"blocked",
				"unblocked",
				"approved",
				"reopened",
				"link",
				"updated",
			]),
		);
		const approved = shown.body.events.find((e: { kind: string }) => e.kind === "approved");
		expect(approved).toMatchObject({ actor: "qa2", data: { status: ["review", "done"] } });
		const goalEvents = (await task(owner, goal)).body.events;
		expect(goalEvents.slice(-2)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "coordinator",
					actor: "coord",
					data: { coordinator: ["coord", "qa2"] },
				}),
				expect.objectContaining({
					kind: "note",
					actor: "coord",
					data: expect.objectContaining({ note: handNote }),
				}),
			]),
		);
		expect((await task(owner, goal)).body.children.map((c: { id: number }) => c.id)).toContain(
			child,
		);
	});

	it("[st-contexto] (#512): its text apart from the row; read on demand by the person and by its recipient", async () => {
		const t = (
			await call(owner, "POST", "/tasks", { projectId: PT, title: "Ctx", assignee: "dev2" })
		).body;
		const sent = await teamRequest("ctx-0001", ["dev2"]);
		const mine = sent.find((m) => m.to_id === "dev2") as MessageRowT;
		db.prepare("UPDATE agent_messages SET task_id = ? WHERE id = ?").run(t.id, mine.id);
		const path = `/runner/messages/${mine.id}/context`;
		expect((await call(as("dev2"), "POST", path, { reason: "otra" })).status).toBe(400);
		const r = await call(as("dev2"), "POST", path, { reason: "new" });
		expect(r.body.text).toContain(`Tarea #${t.id} · task · todo · «Ctx»`);
		const row = (await call(owner, "GET", `/messages/${mine.id}`)).body;
		expect(row.context_sent).toBe(1);
		expect(JSON.stringify(row)).not.toContain("[st-contexto]");
		const read = (who: Who) => call(who, "GET", `/messages/${mine.id}/context`);
		expect((await read(owner)).body).toEqual({ text: r.body.text });
		expect((await read(as("dev2"))).body).toEqual({ text: r.body.text });
		expect((await read(as("qa2"))).status).toBe(404);
	});

	it("st task note (#512): the assignee or the person; ≤ 2 KB, three sections; replaces the one before, kept as history, no version", async () => {
		const t = (
			await call(owner, "POST", "/tasks", { projectId: PT, title: "Con nota", assignee: "dev2" })
		).body;
		const note = (who: Who, text: unknown) =>
			call(who, "POST", `/tasks/${t.id}/note`, { note: text });
		const ok = "## Decisiones\n- A.\n## Descartado\n- B.\n## Próximo paso\n- C.";
		expect((await note(owner, "")).body.error).toBe("note-required");
		expect((await note(owner, "Decisiones: A.\nPróximo paso: C.")).body).toMatchObject({
			error: "note-sections",
			missing: ["Descartado"],
		});
		const big = await note(owner, `${ok}\n${"x".repeat(2048)}`);
		expect([big.status, big.body.error]).toEqual([413, "note-too-large"]);
		await teamRequest("note-0001", ["dev2", "qa2"]);
		expect((await note(as("qa2"), ok)).status).toBe(403);
		const mine = await note(as("dev2"), ok);
		expect(mine.status).toBe(200);
		expect(mine.body).toMatchObject({ version: t.version, note: { text: ok, by: "dev2" } });
		expect(mine.body.note.messageId).toEqual(expect.any(Number));
		const again = await note(owner, ok.replace("A.", "A2."));
		expect(again.body.note).toMatchObject({
			text: ok.replace("A.", "A2."),
			by: "owner",
			messageId: null,
		});
		const events = (await task(owner, t.id)).body.events.filter(
			(e: { kind: string }) => e.kind === "note",
		);
		expect(events.map((e: { actor: string }) => e.actor)).toEqual(["dev2", "owner"]);
		expect(events[0].data.note).toBe(ok);
	});

	it("st send --task: the task travels on the message; another project's is refused; live `task` events reach the owner only", async () => {
		const before = events.length;
		await teamRequest("team-goal-0003", ["coord"]);
		const sent = await call(as("coord"), "POST", "/messages", {
			to: "dev2",
			body: "medí",
			task: child,
		});
		expect(sent.status).toBe(201);
		expect(sent.body.task_id).toBe(child);
		// An agent's request in a task counts against it and its root, in the INSERT;
		// the reply (by trigger) and the person's messages count nothing.
		const counts = () =>
			[child, goal].map(
				(id) =>
					db
						.prepare("SELECT requests_used AS r, budget_used AS b FROM tasks WHERE id = ?")
						.get(id) as { r: number; b: number },
			);
		expect(counts()).toEqual([
			{ r: 1, b: 0 },
			{ r: 0, b: 1 },
		]);
		await call(owner, "POST", "/messages", { to: "dev2", body: "y esto", task: child });
		expect(counts()[0].r).toBe(1);
		while ((await call(as("dev2"), "POST", "/runner/claim")).status === 200) await finish("dev2");
		const reply = db
			.prepare("SELECT task_id, kind FROM agent_messages WHERE reply_to = ?")
			.get(sent.body.id) as { task_id: number; kind: string };
		expect(reply).toEqual({ task_id: child, kind: "reply" });
		expect(counts()[1].b).toBe(1);
		expect(
			(await call(as("coord"), "POST", "/messages", { to: "dev2", body: "x", task: 999_999 })).body
				.error,
		).toBe("task-not-found");
		expect(
			(await call(owner, "POST", "/messages", { to: "lejos", body: "x", task: child })).body.error,
		).toBe("task-other-project");
		await finish("coord");
		await patch(owner, child, { version: await version(child), title: "Medir tiempos de CI" });
		const ev = events.slice(before).filter((e) => e.type === "task");
		expect(ev.length).toBeGreaterThan(0);
		expect(ev.every((e) => e.owner === OWNER)).toBe(true);
	});

	it("st task: the CLI speaks the same API, with the token as the caller", async () => {
		const st = stCli;
		await teamRequest("team-goal-cli1", ["coord", "dev2"]);
		const g = await st("coord", "task", "goal", "Bajar", "el", "tiempo");
		expect(g.out).toMatch(/^creada #(\d+) epic \[todo\] Bajar el tiempo · coordina @coord · v1/);
		const gid = /#(\d+)/.exec(g.out)?.[1] as string;
		expect((await st("dev2", "task", "goal", "otro")).out).toMatch(
			new RegExp(`ya existe el objetivo de esta solicitud: #${gid} .*coordina @coord`),
		);
		const c = await st(
			"coord",
			"task",
			"new",
			"Medir",
			"--parent",
			gid,
			"--assign",
			"@dev2",
			"--review",
			"@qa2",
			"--prio",
			"high",
		);
		const cid = /#(\d+)/.exec(c.out)?.[1] as string;
		expect(c.out).toMatch(`(de #${gid}) [todo] high · Medir · @dev2 · revisa @qa2`);
		expect((await st("dev2", "task", "move", cid, "doing")).out).toMatch("[doing]");
		expect((await st("dev2", "task", "link", cid, "pr", "812")).out).toMatch("v3");
		const self = await st("dev2", "task", "done", cid);
		expect(self.code).toBe(1);
		expect(self.err).toMatch(/el responsable de una tarea no la aprueba.*self-approval/);
		const old = await st("qa2", "task", "done", cid, "--version", "1");
		expect(old.err).toMatch(
			/cambió desde que la leíste.*\(stale\)\n {2}ahora: #\d+ .*\[doing\].* v3/,
		);
		expect((await st("qa2", "task", "done", cid)).out).toMatch("[done]");
		const show = await st("dev2", "task", "show", cid);
		expect(show.out).toMatch(`ruta: #${gid} epic`);
		expect(show.out).toMatch("enlace pr: 812");
		expect(show.out).toMatch(/@qa2 approved/);
		expect((await st("dev2", "task", "list")).out).toMatch(/— terminadas recientes —[\s\S]*Medir/);
		// The board says what each open task still waits for: a done dependency is not a wait.
		const waits = await st("coord", "task", "new", "Validar", "--parent", gid, "--assign", "@dev2");
		const wid = /#(\d+)/.exec(waits.out)?.[1] as string;
		const dep = await st("coord", "task", "new", "Preparar", "--parent", gid);
		const did = /#(\d+)/.exec(dep.out)?.[1] as string;
		const dep2 = await st("coord", "task", "new", "Acordar", "--parent", gid);
		const did2 = /#(\d+)/.exec(dep2.out)?.[1] as string;
		for (const d of [cid, did, did2])
			expect((await st("coord", "task", "link", wid, "dep", d)).code).toBe(0);
		const lineOf = async (id: string) =>
			(await st("dev2", "task", "list")).out.split("\n").find((l) => l.startsWith(`#${id} `));
		expect(await lineOf(wid)).toBe(
			`#${wid} task (de #${gid}) [todo] Validar · @dev2 · v4 · espera a #${did} · espera a #${did2}`,
		);
		expect(await lineOf(did)).toBe(`#${did} task (de #${gid}) [todo] Preparar · v1`);
		expect(await lineOf(cid)).not.toMatch(/espera/);
		const sent = await st("coord", "send", "@dev2", "--task", cid, "mirá", "esto");
		expect(sent.code).toBe(0);
		const last = db
			.prepare("SELECT task_id FROM agent_messages WHERE body = 'mirá esto'")
			.get() as { task_id: number };
		expect(last.task_id).toBe(Number(cid));
		expect((await st("lejos", "task", "show", cid)).err).toMatch(
			/no existe esa tarea en tu proyecto/,
		);
		await finish("coord");
		await finish("dev2");
	});

	it("scope approval: the coordinator records the person's accept to its own question on the goal's request; versioned, once per question", async () => {
		await teamRequest("team-scope-0001", ["coord"]);
		const g = (await call(as("coord"), "POST", "/tasks", { goal: true, title: "Con alcance" }))
			.body;
		const run = (await call(as("coord"), "GET", "/runner/running")).body;
		const ask = (message: string) =>
			call(as("coord"), "POST", "/runner/questions", { messageId: run.id, request: { message } });
		const q = (await ask("¿Apruebo el alcance?")).body;
		const approve = (who: Who, body: Record<string, unknown>) =>
			call(who, "POST", `/tasks/${g.id}/scope-approved`, body);
		expect((await approve(as("coord"), { version: g.version, questionId: q.id })).body.error).toBe(
			"question-not-accepted",
		);
		await call(owner, "POST", `/questions/${q.id}/answer`, {
			action: "accept",
			content: { ok: true },
		});
		expect((await approve(as("dev2"), { version: g.version })).body.error).toBe("not-coordinator");
		expect((await approve(as("coord"), {})).body.error).toBe("version-required");
		expect((await approve(as("coord"), { version: g.version - 1 })).body).toMatchObject({
			error: "stale",
			task: { id: g.id },
		});
		const rec = await approve(as("coord"), { version: g.version });
		expect(rec.status).toBe(201);
		expect(rec.body).toMatchObject({ recorded: true, question: q.id });
		// The verb the coordinar skill names; the same question again records nothing.
		const { execFile } = await import("node:child_process");
		const cli = await new Promise<string>((resolve) =>
			execFile(
				process.execPath,
				[
					new URL("../../../acp-runtime/bin/st", import.meta.url).pathname,
					...["task", "approve", String(g.id), "--question", String(q.id)],
				],
				{
					env: {
						...process.env,
						ST_URL: base.replace(/\/api\/acp$/, ""),
						ST_TOKEN: credential("coord", ""),
					},
				},
				(_e, out, err) => resolve(`${out}${err}`),
			),
		);
		expect(cli).toMatch(
			`ya estaba registrado: alcance aprobado del objetivo #${g.id} (pregunta #${q.id})`,
		);
		const ev = (await call(owner, "GET", `/tasks/${g.id}`)).body.events.filter(
			(e: { kind: string }) => e.kind === "scope-approved",
		);
		// The event keeps what the person answered: the backend checks that they
		// answered (the form was submitted), the coordinator declares the approval.
		expect(ev).toEqual([
			expect.objectContaining({ actor: "coord", data: { question: q.id, answer: '{"ok":true}' } }),
		]);
		// A declined answer approves nothing.
		const q2 = (await ask("¿Y esto?")).body;
		await call(owner, "POST", `/questions/${q2.id}/answer`, { action: "decline" });
		expect((await approve(as("coord"), { version: g.version, questionId: q2.id })).body.error).toBe(
			"question-not-accepted",
		);
		await finish("coord");
		// A question of ANOTHER request of the person is not this goal's.
		await teamRequest("team-scope-0002", ["coord"]);
		const run2 = (await call(as("coord"), "GET", "/runner/running")).body;
		const q3 = (
			await call(as("coord"), "POST", "/runner/questions", {
				messageId: run2.id,
				request: { message: "¿otra?" },
			})
		).body;
		await call(owner, "POST", `/questions/${q3.id}/answer`, { action: "accept", content: {} });
		expect((await approve(as("coord"), { version: g.version, questionId: q3.id })).body.error).toBe(
			"question-other-request",
		);
		await finish("coord");
	});

	it("scope approval by message: the person's, of the goal's project and conversation; once per message", async () => {
		const rows = await teamRequest("team-scope-msg1", ["coord"]);
		const g = (await call(as("coord"), "POST", "/tasks", { goal: true, title: "Por mensaje" }))
			.body;
		const approve = (who: Who, messageId: unknown, extra: Record<string, unknown> = {}) =>
			call(who, "POST", `/tasks/${g.id}/scope-approved`, {
				version: g.version,
				messageId,
				...extra,
			});
		const post = async (body: Record<string, unknown>) => {
			const r = await call(owner, "POST", "/messages", body);
			expect(r.status).toBe(201);
			return (r.body.messages?.[0] ?? r.body) as MessageRowT;
		};
		const refused = async (id: unknown, status: number, error: string) => {
			const r = await approve(as("coord"), id);
			expect([r.status, r.body.error]).toEqual([status, error]);
		};
		const long = `dale, aprobado. ${"x".repeat(2000)}`;
		const ok = await post({ to: "coord", body: long, conversationId: conv });
		// A post that did not reach the coordinator: its text is not the coordinator's
		// to read (#295) — the same 404, whoever sent it.
		const toOther = await post({ to: "dev2", body: "apruebo", conversationId: conv });
		await refused(toOther.id, 404, "message-not-found");
		const fromAgent = await call(as("coord"), "POST", "/messages", { to: "dev2", body: "¿va?" });
		await refused(fromAgent.body.id, 404, "message-not-found");
		// Not the person's: a system report, an agent's reply.
		const ins = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, reply_to)
			 VALUES (?, ?, 'coord', ?, 'apruebo', 'done', ?, ?, ?)`,
		);
		const system = ins.run(OWNER, "system", "request", PT, conv, null).lastInsertRowid;
		await refused(Number(system), 409, "message-not-person");
		const reply = ins.run(OWNER, "dev2", "reply", PT, conv, fromAgent.body.id).lastInsertRowid;
		await refused(Number(reply), 409, "message-not-person");
		// Another project's, a direct one, another owner's and a missing one: the same 404.
		const other = ins.run(OWNER, "owner", "request", "p-2", null, null).lastInsertRowid;
		await refused(Number(other), 404, "message-not-found");
		const direct = await post({ to: "coord", body: "apruebo" });
		await refused(direct.id, 404, "message-not-found");
		const foreign = ins.run("u-otro", "owner", "request", PT, conv, null).lastInsertRowid;
		await refused(Number(foreign), 404, "message-not-found");
		await refused(9_999_999, 404, "message-not-found");
		// Another topic of the same project.
		const conv2 = (
			await call(owner, "POST", "/conversations", {
				projectId: PT,
				title: "Otro tema",
				clientRequestId: "f0000000-0000-4000-8000-0000000000a2",
			})
		).body.id;
		const elsewhere = await post({ to: "coord", body: "apruebo", conversationId: conv2 });
		await refused(elsewhere.id, 409, "message-other-conversation");
		for (const bad of ["12", 1.5, {}]) await refused(bad, 400, "bad-message");
		expect((await approve(as("coord"), ok.id, { questionId: 1 })).body.error).toBe(
			"question-or-message",
		);
		expect((await approve(as("dev2"), ok.id)).body.error).toBe("not-coordinator");
		expect((await approve(as("coord"), ok.id, { version: g.version - 1 })).body.error).toBe(
			"stale",
		);

		const { execFile } = await import("node:child_process");
		const cli = (...args: string[]) =>
			new Promise<string>((resolve) =>
				execFile(
					process.execPath,
					[
						new URL("../../../acp-runtime/bin/st", import.meta.url).pathname,
						...["task", "scope-approved", String(g.id), ...args],
					],
					{
						env: {
							...process.env,
							ST_URL: base.replace(/\/api\/acp$/, ""),
							ST_TOKEN: credential("coord", ""),
						},
					},
					(_e, out, err) => resolve(`${out}${err}`),
				),
			);
		const events = async () =>
			(await call(owner, "GET", `/tasks/${g.id}`)).body.events
				.filter((e: { kind: string }) => e.kind === "scope-approved")
				.map((e: { actor: string; data: unknown }) => [e.actor, e.data]);
		// An id that is not one is never sent (it would read as «not given»).
		expect(await cli("--message", "abc")).toMatch(/^st: --message espera un id/);
		expect(await cli("--message", String(ok.id), "--question", "1")).toMatch(/^uso:/);
		expect(await events()).toEqual([]);
		expect(await cli("--message", String(ok.id))).toMatch(
			`registrado: alcance aprobado del objetivo #${g.id} (mensaje #${ok.id})`,
		);
		const again = await approve(as("coord"), ok.id);
		expect(again.status).toBe(200);
		expect(again.body).toMatchObject({ recorded: false, message: ok.id, question: null });
		expect(await events()).toEqual([["coord", { message: ok.id, answer: long.slice(0, 1000) }]]);
		// One post to several agents is one message, whichever row is named — also
		// another agent's row of a post that reached the coordinator too.
		expect(rows.length).toBeGreaterThan(1);
		expect((await approve(as("coord"), rows[0].id)).status).toBe(201);
		expect((await approve(as("coord"), rows[1].id)).body.recorded).toBe(false);
		expect((await events()).length).toBe(2);

		// Its statements go by key: the message by id, its post by client_id, the history by the task.
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			await approve(as("coord"), rows[0].id);
		} finally {
			captured = null;
		}
		const planOf = (re: RegExp) => {
			const q = got.filter((x) => re.test(x.sql));
			expect(q.length).toBe(1);
			return (
				db.prepare(`EXPLAIN QUERY PLAN ${q[0].sql}`).all(...bindOf(q[0].params)) as Array<{
					detail: string;
				}>
			).map((r) => r.detail);
		};
		// Without statistics (an earlier case may have left some) and with them.
		const noStats = "DROP TABLE IF EXISTS sqlite_stat1; ANALYZE sqlite_schema";
		for (const stats of [noStats, "ANALYZE"]) {
			db.exec(stats);
			const read = planOf(/^SELECT \* FROM agent_messages WHERE owner_user_id = \? AND id = \?/);
			expect(read).toEqual([
				expect.stringMatching(/SEARCH agent_messages USING INTEGER PRIMARY KEY/),
			]);
			const insert = planOf(/'scope-approved', json_object\('message'/);
			expect(insert.filter((l) => /^SCAN (e|s|task_events|agent_messages)\b/.test(l))).toEqual([]);
			expect(insert.join("\n")).toMatch(
				/SEARCH e USING INDEX \w+ \(owner_user_id=\? AND task_id=\?/,
			);
			expect(insert.join("\n")).toMatch(
				/SEARCH s USING (COVERING )?INDEX idx_agent_messages_client \(owner_user_id=\? AND client_id=\?/,
			);
		}
		// Statistics of these near-empty tables would mislead the later plan cases.
		db.exec(noStats);
		await finish("coord");
	});

	it("the board: open tasks and the recent done, paged, with links", async () => {
		const b = await call(as("dev2"), "GET", "/tasks");
		expect(b.status).toBe(200);
		expect(b.body.projectId).toBe(PT);
		expect(b.body.open.every((t: { status: string }) => t.status !== "done")).toBe(true);
		expect(b.body.done.every((t: { status: string }) => t.status === "done")).toBe(true);
		expect(b.body.open.find((t: { id: number }) => t.id === child).links.length).toBe(2);
		expect((await call(owner, "GET", `/tasks?projectId=${PT}&doneBefore=bad`)).body.error).toBe(
			"bad-cursor",
		);
	});
});

describe("ACP tasks: inheritance, budgets, derived state (PR 3)", () => {
	const P3 = "p-t3";
	const SIDS: Record<string, string> = {
		ta: "e3000000-0000-4000-8000-000000000001",
		tb: "e3000000-0000-4000-8000-000000000002",
		tc: "e3000000-0000-4000-8000-000000000003",
	};
	const taskRow = (id: number) =>
		db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<
			string,
			number | string | null
		>;
	const claim = async (a: string) => {
		const c = await call(as(a), "POST", "/runner/claim");
		expect(c.status).toBe(200);
		return c.body as MessageRowT;
	};
	const settle = (a: string, id: number, state = "done") =>
		call(as(a), "POST", `/runner/messages/${id}/result`, { state, text: "ok" });
	async function drain(names = Object.keys(SIDS)) {
		for (let busy = true; busy; ) {
			busy = false;
			for (const a of names) {
				for (
					let c = await call(as(a), "POST", "/runner/claim");
					c.status === 200;
					c = await call(as(a), "POST", "/runner/claim")
				) {
					busy = true;
					await settle(a, c.body.id);
				}
			}
		}
	}

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'PR3', 'c-pt3', 'h')",
		).run(P3, OWNER);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: P3 });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
	});

	it("an agent's request inherits the task of the message it runs; the reply keeps it; each request spends the goal's budget; past it, 409 and one event", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", {
				projectId: P3,
				title: "Rondas",
				coordinator: "ta",
				budgetLimit: 3,
			})
		).body;
		expect(goal).toMatchObject({ budget: { limit: 3, used: 0 } });
		const start = await call(owner, "POST", "/messages", {
			to: "ta",
			body: "empezá",
			task: goal.id,
		});
		expect(start.body.task_id).toBe(goal.id);
		let run = await claim("ta");
		// Three rounds of consult and answer: each request in the goal, each reply too.
		for (let round = 1; round <= 3; round++) {
			const req = await call(as("ta"), "POST", "/messages", { to: "tb", body: `ronda ${round}` });
			expect(req.status).toBe(201);
			expect(req.body.task_id).toBe(goal.id);
			await settle("ta", run.id);
			const got = await claim("tb");
			expect(got.id).toBe(req.body.id);
			await settle("tb", got.id);
			run = await claim("ta");
			expect(run).toMatchObject({ kind: "reply", reply_to: req.body.id, task_id: goal.id });
		}
		expect(taskRow(goal.id)).toMatchObject({ budget_used: 3, requests_used: 3 });
		// The loop is cut: nothing written, the refusal says which budget and the person decides.
		const cut = await call(as("ta"), "POST", "/messages", { to: "tb", body: "ronda 4" });
		expect(cut.status).toBe(409);
		expect(cut.body).toMatchObject({ error: "goal-budget", goal: goal.id, limit: 3, used: 3 });
		expect(
			db
				.prepare(
					"SELECT id, from_id, to_id, task_id, state FROM agent_messages WHERE body = 'ronda 4' AND from_id = 'ta'",
				)
				.all(),
		).toEqual([]);
		await call(as("ta"), "POST", "/messages", { to: "tb", body: "ronda 4 otra vez" });
		const shown = await call(owner, "GET", `/tasks/${goal.id}`);
		expect(
			shown.body.events.filter((e: { kind: string }) => e.kind === "budget-exhausted"),
		).toEqual([
			expect.objectContaining({
				actor: "ta",
				data: { budget: "goal", limit: 3, used: 3, task: goal.id },
			}),
		]);
		expect(shown.body.task.budget).toEqual({ limit: 3, used: 3, exhausted: true, warn: false });
		// Only the person raises it.
		expect((await call(as("ta"), "POST", `/tasks/${goal.id}/budget`, { add: 2 })).status).toBe(403);
		const raised = await call(owner, "POST", `/tasks/${goal.id}/budget`, { add: 2 });
		expect(raised.body).toMatchObject({ budget: { limit: 5, used: 3 }, version: goal.version });
		expect((await call(owner, "GET", `/tasks/${goal.id}`)).body.events.at(-1)).toMatchObject({
			kind: "budget",
			actor: "owner",
			data: { budgetLimit: [3, 5] },
		});
		expect(
			(await call(as("ta"), "POST", "/messages", { to: "tb", body: "ronda 4, ya ampliado" }))
				.status,
		).toBe(201);
		await settle("ta", run.id);
		await drain();
	});

	it("a task's own budget cuts the back-and-forth on one task; the person raises it for that task", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Grande", coordinator: "ta" })
		).body;
		const child = (
			await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "Chica", assignee: "tb" })
		).body;
		const cfg = acp.config as { taskBudget: number };
		const before = cfg.taskBudget;
		cfg.taskBudget = 2;
		try {
			await call(owner, "POST", "/messages", { to: "tb", body: "hacé la chica", task: child.id });
			const run = await claim("tb");
			for (const n of [1, 2])
				expect(
					(await call(as("tb"), "POST", "/messages", { to: "tc", body: `pregunta ${n}` })).body
						.task_id,
				).toBe(child.id);
			const cut = await call(as("tb"), "POST", "/messages", { to: "tc", body: "pregunta 3" });
			expect(cut.body).toMatchObject({
				error: "task-budget",
				task: child.id,
				goal: goal.id,
				limit: 2,
				used: 2,
			});
			// `--task` naming another task is that task's budget, not this one's.
			expect(
				(await call(as("tb"), "POST", "/messages", { to: "tc", body: "otra", task: goal.id }))
					.status,
			).toBe(201);
			expect(taskRow(goal.id)).toMatchObject({ requests_used: 1, budget_used: 3 });
			const raised = await call(owner, "POST", `/tasks/${child.id}/budget`, { add: 1 });
			expect(raised.body.taskBudget).toEqual({ limit: 3, used: 2, exhausted: false, warn: false });
			expect(
				(await call(owner, "POST", `/tasks/${child.id}/budget`, { add: 1, scope: "goal" })).body
					.error,
			).toBe("not-a-root");
			expect(
				(await call(as("tb"), "POST", "/messages", { to: "tc", body: "pregunta 3" })).status,
			).toBe(201);
			await settle("tb", run.id);
		} finally {
			cfg.taskBudget = before;
		}
		await drain();
	});

	it("a request cancelled before it ran gives its budget back; one with an attempt does not (#987)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Cancelados", coordinator: "ta" })
		).body;
		const child = (
			await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "Hija", assignee: "tb" })
		).body;
		const cfg = acp.config as { taskBudget: number };
		const before = cfg.taskBudget;
		cfg.taskBudget = 2;
		try {
			await call(owner, "POST", "/messages", { to: "tb", body: "hacé la hija", task: child.id });
			const run = await claim("tb");
			const ask = async (body: string) => call(as("tb"), "POST", "/messages", { to: "tc", body });
			const q1 = (await ask("c1")).body;
			const q2 = (await ask("c2")).body;
			expect((await ask("c3")).body.error).toBe("task-budget");
			expect([taskRow(child.id).requests_used, taskRow(goal.id).budget_used]).toEqual([2, 2]);
			// Cancelled while pending, never attempted: both counters back, in the cancel itself.
			expect((await call(as("tb"), "POST", `/messages/${q2.id}/cancel`, {})).status).toBe(200);
			expect([taskRow(child.id).requests_used, taskRow(goal.id).budget_used]).toEqual([1, 1]);
			// Again: already cancelled, nothing more back.
			await call(as("tb"), "POST", `/messages/${q2.id}/cancel`, {});
			expect([taskRow(child.id).requests_used, taskRow(goal.id).budget_used]).toEqual([1, 1]);
			// The freed request is spent again; the cap still holds past it.
			expect((await ask("c3")).status).toBe(201);
			expect((await ask("c4")).body.error).toBe("task-budget");
			// One that had an attempt (requeued back to pending) may have run: it keeps its cost.
			db.prepare("UPDATE agent_messages SET attempts = 1 WHERE id = ?").run(q1.id);
			expect((await call(as("tb"), "POST", `/messages/${q1.id}/cancel`, {})).status).toBe(200);
			expect([taskRow(child.id).requests_used, taskRow(goal.id).budget_used]).toEqual([2, 2]);
			await settle("tb", run.id);
		} finally {
			cfg.taskBudget = before;
		}
		await drain();
	});

	// #964 (ux-e7-especificacion §4.1): the 80 % of a root, once per root and limit.
	it("a root's 80 %: one notice per crossing and limit — not at 241, not after a refund, again with a new limit; its row until dismissed (#964)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", {
				projectId: P3,
				title: "Etapa 6",
				coordinator: "ta",
				budgetLimit: 300,
			})
		).body;
		const warns: Array<{ id: number; used: number; limit: number }> = [];
		const off = acp.onEvent((_o, ev) => {
			if (ev.type === "budget-warn" && ev.task.id === goal.id) warns.push(ev.task);
		});
		const inboxRow = async () =>
			(
				(await call(owner, "GET", "/inbox")).body.budgets as Array<{
					taskId: number;
					state: string;
				}>
			).filter((b) => b.taskId === goal.id);
		const shown = async () => (await call(owner, "GET", `/tasks/${goal.id}`)).body.task.budget;
		try {
			db.prepare("UPDATE tasks SET budget_used = 238 WHERE id = ?").run(goal.id);
			await call(owner, "POST", "/messages", { to: "ta", body: "seguí", task: goal.id });
			const run = await claim("ta");
			const ask = async (body: string) =>
				(await call(as("ta"), "POST", "/messages", { to: "tb", body })).body;
			await ask("a 239");
			expect(warns).toEqual([]);
			expect(await shown()).toMatchObject({ used: 239, warn: false });
			await ask("a 240");
			expect(warns).toEqual([{ id: goal.id, title: "Etapa 6", used: 240, limit: 300 }]);
			expect(await shown()).toMatchObject({ used: 240, limit: 300, warn: true });
			expect(await inboxRow()).toEqual([
				{
					taskId: goal.id,
					projectId: P3,
					title: "Etapa 6",
					scope: "goal",
					state: "warn",
					used: 240,
					limit: 300,
				},
			]);
			const last = await ask("a 241");
			expect(warns).toHaveLength(1);
			// A refunded cancel (241 → 239) and crossing again with the same limit: no new notice.
			await call(as("ta"), "POST", `/messages/${last.id}/cancel`, {});
			const prev = db
				.prepare("SELECT id FROM agent_messages WHERE body = 'a 240' AND from_id = 'ta'")
				.get() as { id: number };
			await call(as("ta"), "POST", `/messages/${prev.id}/cancel`, {});
			expect(taskRow(goal.id).budget_used).toBe(239);
			await ask("otra vez 240");
			expect(warns).toHaveLength(1);
			// Persisted with its limit, so a restart (a new process, its push memory empty) tells nothing again.
			expect(taskRow(goal.id).budget_warned_limit).toBe(300);
			// «Está bien así»: the person only, idempotent, the root only; the row goes, the tone stays.
			const dismiss = (who: ReturnType<typeof as>, id = goal.id) =>
				call(who, "POST", `/tasks/${id}/budget-warning/dismiss`, {});
			expect((await dismiss(as("ta"))).status).toBe(403);
			const d1 = await dismiss(owner);
			expect(d1.status).toBe(200);
			expect(d1.body.budget).toMatchObject({ used: 240, limit: 300, warn: true });
			expect((await dismiss(owner)).status).toBe(200);
			expect(taskRow(goal.id).budget_warn_dismissed_limit).toBe(300);
			expect(await inboxRow()).toEqual([]);
			const child = (
				await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "Hija", assignee: "tb" })
			).body;
			expect((await dismiss(owner, child.id)).body.error).toBe("not-a-root");
			// A new limit: 400. Under its 80 % nothing; at 320, a new notice and a new row.
			await call(owner, "POST", `/tasks/${goal.id}/budget`, { add: 100 });
			expect(await shown()).toMatchObject({ used: 240, limit: 400, warn: false });
			db.prepare("UPDATE tasks SET budget_used = 318 WHERE id = ?").run(goal.id);
			await ask("a 319");
			expect(warns).toHaveLength(1);
			await ask("a 320");
			expect(warns.at(-1)).toEqual({ id: goal.id, title: "Etapa 6", used: 320, limit: 400 });
			expect((await inboxRow()).map((b) => b.state)).toEqual(["warn"]);
			// Spent: the spent row, not the 80 % one.
			db.prepare("UPDATE tasks SET budget_used = 400 WHERE id = ?").run(goal.id);
			expect((await inboxRow()).map((b) => b.state)).toEqual(["exhausted"]);
			// Raised to a limit it is already at 80 % of: the person saw the number — told and
			// dismissed for that limit, no row and no push (§4.1).
			await call(owner, "POST", `/tasks/${goal.id}/budget`, { add: 50 });
			expect(await shown()).toMatchObject({ used: 400, limit: 450, warn: true });
			expect(await inboxRow()).toEqual([]);
			await ask("a 401");
			expect(warns).toHaveLength(2);
			await settle("ta", run.id);
		} finally {
			off();
		}
		await drain();
	});

	it("several requests crossing 80 % at once: exactly one notice (#964)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", {
				projectId: P3,
				title: "A la vez",
				coordinator: "ta",
				budgetLimit: 100,
			})
		).body;
		let n = 0;
		const off = acp.onEvent((_o, ev) => {
			if (ev.type === "budget-warn" && ev.task.id === goal.id) n++;
		});
		try {
			db.prepare("UPDATE tasks SET budget_used = 77 WHERE id = ?").run(goal.id);
			await call(owner, "POST", "/messages", { to: "ta", body: "en paralelo", task: goal.id });
			const run = await claim("ta");
			const sent = await Promise.all(
				Array.from({ length: 6 }, (_, i) =>
					call(as("ta"), "POST", "/messages", { to: "tb", body: `p${i}` }),
				),
			);
			expect(sent.map((r) => r.status)).toEqual(Array(6).fill(201));
			expect(taskRow(goal.id).budget_used).toBe(83);
			expect(n).toBe(1);
			await settle("ta", run.id);
		} finally {
			off();
		}
		await drain();
	});

	it("a task's own cap at 80 % has its tone, never a row nor a notice (#964)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Tono", coordinator: "ta" })
		).body;
		const child = (
			await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "Hija", assignee: "tb" })
		).body;
		db.prepare("UPDATE tasks SET requests_used = 32, requests_limit = 40 WHERE id = ?").run(
			child.id,
		);
		expect((await call(owner, "GET", `/tasks/${child.id}`)).body.task.taskBudget).toEqual({
			used: 32,
			limit: 40,
			exhausted: false,
			warn: true,
		});
		const rows = (await call(owner, "GET", "/inbox")).body.budgets as Array<{ taskId: number }>;
		expect(rows.filter((b) => b.taskId === child.id || b.taskId === goal.id)).toEqual([]);
	});

	it("spend: what a budget went on, each counted row in one category — as budget.cjs of 7A·9 classifies it (#964)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Desglose", coordinator: "ta" })
		).body;
		const a = (
			await call(as("ta"), "POST", "/tasks", {
				parentId: goal.id,
				title: "Frontend",
				assignee: "tb",
			})
		).body;
		const b = (
			await call(as("ta"), "POST", "/tasks", {
				parentId: goal.id,
				title: "Backend",
				assignee: "tc",
			})
		).body;
		const ins = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, task_id, notice, wait_id, attempts)
			 VALUES (?, ?, ?, ?, 'x', 'done', ?, ?, ?, ?, ?)`,
		);
		const put = (
			from: string,
			task: number,
			o: { notice?: 1; wait?: number; kind?: string } = {},
		) =>
			Number(
				ins.run(OWNER, from, "tb", o.kind ?? "request", P3, task, o.notice ?? 0, o.wait ?? null, 1)
					.lastInsertRowid,
			);
		// Work: requests between agents; coordination: notices; waits: deliveries and continuations.
		for (let i = 0; i < 3; i++) put("ta", a.id);
		put("tc", b.id);
		put("ta", goal.id, { notice: 1 });
		put("ta", a.id, { notice: 1 });
		put("system", a.id, { wait: 9001 });
		put("system", b.id, { wait: 9002 });
		// Not counted: the person's request, Shared Terminal's without a wait, a reply.
		put("owner", a.id);
		put("system", a.id);
		put("tb", a.id, { kind: "reply" });
		// Cancelled with an attempt: it may have run, in its category (work).
		const tried = put("ta", b.id);
		db.prepare(
			"UPDATE agent_messages SET cancelled_at = '2026-12-22T00:00:00.000Z' WHERE id = ?",
		).run(tried);
		// Cancelled before any attempt (after v58): given back, out of `used` and of the spend.
		const never = put("ta", b.id);
		db.prepare("UPDATE agent_messages SET attempts = 0, state = 'pending' WHERE id = ?").run(never);
		db.prepare(
			"UPDATE agent_messages SET cancelled_at = '2026-12-22T00:00:00.000Z' WHERE id = ?",
		).run(never);
		// A counted row deleted: still in `used`, `other` says it.
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(put("tc", b.id));
		expect(taskRow(goal.id).budget_used).toBe(10);
		// budget.cjs's rule, over the same rows (a cancelled one without attempt left out, as v58 refunds it).
		const rows = db
			.prepare(
				`SELECT m.* FROM agent_messages m JOIN tasks t ON t.id = m.task_id
				 WHERE COALESCE(t.root_id, t.id) = ? AND m.owner_user_id = ?`,
			)
			.all(goal.id, OWNER) as Array<{
			from_id: string;
			kind: string;
			notice: number;
			wait_id: number | null;
			cancelled_at: string | null;
			attempts: number;
		}>;
		const script = { work: 0, coordination: 0, waits: 0 };
		for (const m of rows) {
			const counted =
				m.kind === "request" &&
				(!["owner", "system"].includes(m.from_id) || (m.from_id === "system" && m.wait_id));
			if (!counted || (m.cancelled_at && m.attempts === 0)) continue;
			if (m.from_id === "system") script.waits++;
			else if (m.notice) script.coordination++;
			else script.work++;
		}
		const spend = (await call(owner, "GET", `/tasks/${goal.id}`)).body.spend;
		expect(spend).toEqual({
			work: 5,
			coordination: 2,
			waits: 2,
			other: 1,
			top: [
				{ id: a.id, title: "Frontend", used: 5 },
				{ id: b.id, title: "Backend", used: 4 },
				{ id: goal.id, title: "Desglose", used: 1 },
			],
		});
		expect({ work: spend.work, coordination: spend.coordination, waits: spend.waits }).toEqual(
			script,
		);
		expect(spend.work + spend.coordination + spend.waits + spend.other).toBe(
			taskRow(goal.id).budget_used,
		);
		// A task's own: its rows against its `requests_used`, no top.
		expect((await call(owner, "GET", `/tasks/${a.id}`)).body.spend).toEqual({
			work: 3,
			coordination: 1,
			waits: 1,
			other: 0,
		});
	});

	it("raising several caps in one decision: all or none, the same root only (#964)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", {
				projectId: P3,
				title: "Lote",
				coordinator: "ta",
				budgetLimit: 150,
			})
		).body;
		const child = (
			await call(as("ta"), "POST", "/tasks", {
				parentId: goal.id,
				title: "Agotada",
				assignee: "tb",
			})
		).body;
		const other = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Otra raíz", coordinator: "ta" })
		).body;
		db.prepare("UPDATE tasks SET budget_used = 150 WHERE id = ?").run(goal.id);
		db.prepare("UPDATE tasks SET requests_used = 40, requests_limit = 40 WHERE id = ?").run(
			child.id,
		);
		const limits = () => [taskRow(goal.id).budget_limit, taskRow(child.id).requests_limit];
		const raise = (body: unknown) => call(owner, "POST", `/tasks/${goal.id}/budget`, body);
		// One add out of range: nothing raised.
		const bad = await raise({ add: 150, also: [{ id: child.id, add: 0 }] });
		expect([bad.status, bad.body.error]).toEqual([400, "bad-add"]);
		expect(limits()).toEqual([150, 40]);
		expect((await raise({ add: 150, also: [{ id: other.id, add: 10 }] })).body.error).toBe(
			"other-root",
		);
		expect(
			(await raise({ add: 150, also: [{ id: goal.id, add: 10, scope: "goal" }] })).body.error,
		).toBe("duplicate");
		expect((await raise({ add: 150, also: "no" })).body.error).toBe("bad-also");
		expect(
			(await call(as("ta"), "POST", `/tasks/${goal.id}/budget`, { add: 1, also: [] })).status,
		).toBe(403);
		expect(limits()).toEqual([150, 40]);
		// The root's ×2 and the task's ×2 in one send; the views of both back.
		const ok = await raise({ add: 150, also: [{ id: child.id, add: 40 }] });
		expect(ok.status).toBe(200);
		expect(limits()).toEqual([300, 80]);
		expect(ok.body.budget).toMatchObject({ used: 150, limit: 300, exhausted: false });
		expect(ok.body.also).toHaveLength(1);
		expect(ok.body.also[0]).toMatchObject({
			id: child.id,
			taskBudget: { used: 40, limit: 80, exhausted: false, warn: false },
		});
		const rows = (await call(owner, "GET", "/inbox")).body.budgets as Array<{ taskId: number }>;
		expect(rows.filter((b) => b.taskId === goal.id || b.taskId === child.id)).toEqual([]);
		// Each raise is in the history, by the person.
		const lastBudget = (id: number) =>
			db
				.prepare(
					"SELECT actor, data FROM task_events WHERE task_id = ? AND kind = 'budget' ORDER BY id DESC LIMIT 1",
				)
				.get(id) as { actor: string; data: string };
		expect(lastBudget(goal.id)).toMatchObject({ actor: "owner" });
		expect(JSON.parse(lastBudget(goal.id).data)).toMatchObject({ budgetLimit: [150, 300] });
		expect(lastBudget(child.id)).toMatchObject({ actor: "owner" });
		expect(JSON.parse(lastBudget(child.id).data)).toMatchObject({ requestsLimit: [40, 80] });
		// Without `also`, the answer is the task's view as before.
		expect((await raise({ add: 1 })).body.also).toBeUndefined();
	});

	it("a recipient outside the task's project gets no task: its request spends nothing", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Fuera", coordinator: "ta" })
		).body;
		await call(owner, "POST", "/messages", { to: "ta", body: "consultá a solo", task: goal.id });
		const run = await claim("ta");
		const away = await call(as("ta"), "POST", "/messages", { to: "solo", body: "hola" });
		expect(away.status).toBe(201);
		expect(away.body.task_id).toBeNull();
		expect(taskRow(goal.id).budget_used).toBe(0);
		await settle("ta", run.id);
		await drain(["solo", ...Object.keys(SIDS)]);
	});

	// #791: the history was cut to 10 without a word (a count by hand missed one).
	it("st task show says when it cuts the history, and --all prints it all", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Historia", coordinator: "ta" })
		).body;
		const ins = db.prepare(
			"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data) VALUES (?, ?, 'ta', 'comment', NULL)",
		);
		for (let i = 0; i < 12; i++) ins.run(OWNER, goal.id);
		const total = (
			db.prepare("SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?").get(goal.id) as {
				n: number;
			}
		).n;
		const lines = (out: string) => out.split("\n").filter((l) => /^ {2}\d{4}-/.test(l));
		const cut = await stCli("ta", "task", "show", String(goal.id));
		expect(cut.code, cut.err).toBe(0);
		expect(cut.out).toContain(
			`historial: los últimos 10 de ${total} eventos (st task show ${goal.id} --all para verlos todos)`,
		);
		expect(lines(cut.out)).toHaveLength(10);
		const whole = await stCli("ta", "task", "show", "--all", String(goal.id));
		expect(whole.code, whole.err).toBe(0);
		expect(whole.out).not.toContain("historial:");
		expect(lines(whole.out)).toHaveLength(total);
	});

	it("the board's reading contract: activity[], contradiction, dependencies, budget on the root, the run after a reassignment, stale with the last event", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Estado", coordinator: "ta" })
		).body;
		let t = (
			await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "Hacer", assignee: "tb" })
		).body;
		const kinds = (x: { activity: Array<{ kind: string }> }) => x.activity.map((a) => a.kind);
		const read = async () => (await call(owner, "GET", `/tasks/${t.id}`)).body.task;
		const m = await call(owner, "POST", "/messages", { to: "tb", body: "hacelo", task: t.id });
		expect((await read()).activity).toEqual([
			{
				kind: "queued",
				agent: "tb",
				conversationId: null,
				since: m.body.created_at,
				messageId: m.body.id,
				// #526: who started it — here, the person.
				startedBy: { kind: "request", from: "owner" },
			},
		]);
		const run = await claim("tb");
		expect(run.id).toBe(m.body.id);
		// Reassigned while tb runs it: no cancellation, the answer says whose run goes on.
		const re = await call(as("ta"), "PATCH", `/tasks/${t.id}`, {
			version: t.version,
			assignee: "tc",
		});
		expect(re.body.assignee).toBe("tc");
		expect(re.body.activity).toEqual([
			{
				kind: "running",
				agent: "tb",
				conversationId: null,
				since: run.started_at,
				messageId: m.body.id,
				// #526: who started it — here, the person.
				startedBy: { kind: "request", from: "owner" },
			},
		]);
		expect(re.body.previousRunActive).toEqual([{ messageId: m.body.id, agent: "tb" }]);
		// The CLI prints the derived state too (its constants were once read in their TDZ).
		const shown = await stCli("ta", "task", "show", String(t.id));
		expect(shown.err).toBe("");
		expect(shown.code).toBe(0);
		expect(shown.out).toMatch(`en curso: @tb (#${m.body.id})`);
		expect(shown.out).toMatch(`la ejecución anterior sigue activa: @tb (#${m.body.id})`);
		// A write on the old version: the whole current row and who changed what last.
		const old = await call(as("ta"), "PATCH", `/tasks/${t.id}`, {
			version: t.version,
			priority: "high",
		});
		expect(old.status).toBe(409);
		expect(old.body.task).toMatchObject({
			version: re.body.version,
			assignee: "tc",
			previousRunActive: [expect.anything()],
		});
		expect(old.body.lastEvent).toMatchObject({
			actor: "ta",
			kind: "assigned",
			data: { assignee: ["tb", "tc"] },
		});
		// Declared done while it runs: the contradiction is said, the declared status stays.
		const done = await call(owner, "PATCH", `/tasks/${t.id}`, {
			version: re.body.version,
			status: "done",
		});
		expect(done.body.status).toBe("done");
		expect(done.body.contradiction).toBe("done-with-running");
		// A question asked while working on it: waitOwner.
		const q = await call(as("tb"), "POST", "/runner/questions", {
			messageId: m.body.id,
			request: { message: "¿?" },
		});
		const withQ = (await call(as("ta"), "GET", `/tasks/${t.id}`)).body.task;
		expect(withQ.activity).toContainEqual(
			expect.objectContaining({
				kind: "waitOwner",
				agent: "tb",
				messageId: m.body.id,
				questionId: q.body.id,
			}),
		);
		await call(owner, "POST", `/questions/${q.body.id}/answer`, { action: "cancel" });
		// Interrupted: shown until the person reviews it.
		await settle("tb", m.body.id, "uncertain");
		expect(kinds(await read())).toEqual(["uncertain"]);
		const shownU = await stCli("ta", "task", "show", String(t.id));
		expect(shownU.code).toBe(0);
		expect(shownU.out).toMatch(`interrumpido sin revisar: @tb (#${m.body.id})`);
		expect((await read()).contradiction).toBeNull();
		await call(owner, "POST", `/messages/${m.body.id}/review`);
		expect(kinds(await read())).toEqual([]);
		// A linked active work, and a dependency with the other task's status.
		await call(owner, "PATCH", "/agents/tc", { maxConcurrency: 2 });
		expect((await call(owner, "POST", "/works", { agent: "tc", id: "pr3-estado" })).status).toBe(
			201,
		);
		t = await read();
		const linked = await call(as("tc"), "POST", `/tasks/${t.id}/links`, {
			version: t.version,
			kind: "work",
			ref: "pr3-estado",
		});
		expect(linked.body.activity).toEqual([
			expect.objectContaining({ kind: "work", agent: "tc", workId: "pr3-estado" }),
		]);
		expect(linked.body.contradiction).toBe("done-with-active-work");
		const other = (await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "Después" }))
			.body;
		await call(as("ta"), "POST", `/tasks/${other.id}/links`, {
			version: other.version,
			kind: "dep",
			ref: t.id,
		});
		// The board: the same reading, from its fixed statements; the goal's budget on the root.
		const board = (await call(as("tc"), "GET", `/tasks?project=${P3}`)).body;
		expect(board.done.find((x: { id: number }) => x.id === t.id).contradiction).toBe(
			"done-with-active-work",
		);
		expect(board.open.find((x: { id: number }) => x.id === other.id).dependencies).toEqual([
			{ taskId: t.id, title: "Hacer", status: "done", resolution: "done" },
		]);
		const root = board.open.find((x: { id: number }) => x.id === goal.id);
		expect(root.budget).toEqual({ used: 0, limit: 150, exhausted: false, warn: false });
		expect(board.open.find((x: { id: number }) => x.id === other.id).budget).toBeNull();
		await drain();
	});

	it("the rail's summary: open, blocked, awaiting the person — also in the inbox (#893)", async () => {
		const goal = (
			await call(owner, "POST", "/tasks", { projectId: P3, title: "Resumen", coordinator: "ta" })
		).body;
		const before = (await call(owner, "GET", `/tasks/summary?project=${P3}`)).body;
		const a = (
			await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "A", assignee: "tb" })
		).body;
		const b = (
			await call(as("ta"), "POST", "/tasks", { parentId: goal.id, title: "B", assignee: "tb" })
		).body;
		await call(as("tb"), "PATCH", `/tasks/${a.id}`, {
			version: a.version,
			blockedReason: "espera",
		});
		await call(as("tb"), "PATCH", `/tasks/${b.id}`, { version: b.version, status: "review" });
		const inbox = (await call(owner, "GET", "/inbox")).body;
		const after = await call(as("tc"), "GET", "/tasks/summary");
		expect(after.status).toBe(200);
		expect(after.body).toEqual({
			projectId: P3,
			open: before.open + 2,
			blocked: before.blocked + 1,
			awaitingOwner: before.awaitingOwner + 1,
			archived: 0,
		});
		// «Espera tu aprobación» is in the inbox per project, and in its counter (#893).
		const now = (await call(owner, "GET", "/inbox")).body;
		expect(now.count).toBe(inbox.count);
		expect(now.tasksAwaiting).toContainEqual({ projectId: P3, count: after.body.awaitingOwner });
		expect((await call(as("lejos"), "GET", `/tasks/summary?project=${P3}`)).status).toBe(404);
	});
});

describe("indexed reads: the board goes by index (v29)", () => {
	const PB = "p-board";
	beforeAll(() => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Board', 'c-pb', 'h')",
		).run(PB, OWNER);
		const ins = db.prepare(
			`INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, done_at, coordinator, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'owner', 'owner')`,
		);
		const link = db.prepare(
			"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'pr', ?, 'owner')",
		);
		const STATUSES = ["todo", "doing", "review", "done", "done", "done"];
		// ~500 tasks per project, most of them done (the board's history grows).
		for (const pid of [PB, "p-2"]) {
			let root = 0;
			for (let i = 0; i < 500; i++) {
				const st = STATUSES[i % STATUSES.length];
				const isRoot = i % 10 === 0;
				const r = ins.run(
					OWNER,
					pid,
					isRoot ? null : root,
					isRoot ? "epic" : "task",
					`t${i}`,
					st,
					st === "done" ? new Date(Date.UTC(2026, 5, 1) + i * 1000).toISOString() : null,
					isRoot ? "coord" : null,
				);
				if (isRoot) root = Number(r.lastInsertRowid);
				if (i % 3 === 0) link.run(OWNER, Number(r.lastInsertRowid), String(i));
			}
		}
	});

	const plans = async (path: string) => {
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			const r = await call(owner, "GET", path);
			expect(r.status).toBe(200);
		} finally {
			captured = null;
		}
		return got
			.filter((s) => /\b(tasks|task_links|task_events|task_id)\b/.test(s.sql))
			.map((s) => ({
				sql: s.sql.replace(/\s+/g, " ").trim(),
				plan: (
					db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...bindOf(s.params)) as Array<{
						detail: string;
					}>
				).map((r) => r.detail),
			}));
	};
	// No scan of the tasks' tables, no read bounded only by the owner.
	const BAD =
		/^SCAN (tasks|task_links|task_events|agent_messages|agent_questions|m|q)\b|USING (?:COVERING )?INDEX (?!idx_agent_questions_state)\w+ \(owner_user_id=\?\)$/;

	describe.each([
		["without statistics", false],
		["after ANALYZE", true],
	])("%s", (_label, analyze) => {
		beforeAll(() => {
			if (analyze) db.exec("ANALYZE");
		});

		it("open, done (first page and a later one) and their links read by the partial indexes", async () => {
			const first = await call(owner, "GET", `/tasks?projectId=${PB}`);
			expect(first.body.open.length + first.body.done.length).toBe(200);
			expect(first.body.open.length).toBe(150);
			expect(first.body.done.length).toBe(50);
			expect(first.body.nextOpen).toBeTruthy();
			expect(first.body.nextDone).toBeTruthy();
			const next = await call(
				owner,
				"GET",
				`/tasks?projectId=${PB}&openAfter=${first.body.nextOpen}&doneBefore=${encodeURIComponent(first.body.nextDone)}`,
			);
			expect(next.body.done[0].doneAt < first.body.done.at(-1).doneAt).toBe(true);
			expect(next.body.open[0].id).toBeGreaterThan(first.body.nextOpen);
			for (const path of [
				`/tasks?projectId=${PB}`,
				`/tasks?projectId=${PB}&openAfter=${first.body.nextOpen}&doneBefore=${encodeURIComponent(first.body.nextDone)}`,
			]) {
				const ps = await plans(path);
				const open = ps.find((p) => /status != 'done'/.test(p.sql));
				const done = ps.find((p) => /status = 'done'/.test(p.sql));
				expect(open?.plan.join("\n")).toMatch(
					/idx_tasks_open \(owner_user_id=\? AND project_id=\? AND id>\?\)/,
				);
				expect(done?.plan.join("\n")).toMatch(
					/idx_tasks_done \(owner_user_id=\? AND project_id=\?/,
				);
				const bad = ps.flatMap((p) =>
					p.plan.filter((l) => BAD.test(l)).map((l) => `${l} ← ${p.sql}`),
				);
				expect(bad).toEqual([]);
				// The derived state: each read by the task's partial index, questions from the open ones.
				const lines = ps.flatMap((p) => p.plan).join("\n");
				expect(lines).toMatch(/idx_agent_messages_task_active \(owner_user_id=\? AND task_id=\?\)/);
				expect(lines).toMatch(
					/idx_agent_messages_task_unreviewed \(owner_user_id=\? AND task_id=\?\)/,
				);
				expect(lines).toMatch(/idx_agent_questions_state \(owner_user_id=\? AND state=\?\)/);
				// v45 (Addendum 1 §4): the progress walks down the parents' index, by key.
				const progress = ps.find((p) => /WITH RECURSIVE d\(anc, id\)/.test(p.sql));
				expect(progress?.plan.join("\n")).toMatch(
					/idx_tasks_parent \(owner_user_id=\? AND parent_id=\?\)/,
				);
				expect(progress?.plan.join("\n")).not.toMatch(/idx_tasks_parent \(owner_user_id=\?\)$/m);
			}
		});

		it("the rail's summary is one statement by the open-tasks index", async () => {
			const ps = await plans(`/tasks/summary?project=${PB}`);
			expect(ps.length).toBe(1);
			expect(ps[0].plan.join("\n")).toMatch(
				/idx_tasks_open \(owner_user_id=\? AND project_id=\?\)/,
			);
		});

		it("a task's page: children, links and history by the task", async () => {
			const root = (
				db
					.prepare("SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULL LIMIT 1")
					.get(PB) as { id: number }
			).id;
			const ps = await plans(`/tasks/${root}`);
			const bad = ps.flatMap((p) =>
				p.plan.filter((l) => BAD.test(l)).map((l) => `${l} ← ${p.sql}`),
			);
			expect(bad).toEqual([]);
			expect(ps.some((p) => p.plan.some((l) => /idx_tasks_parent/.test(l)))).toBe(true);
			expect(ps.some((p) => p.plan.some((l) => /idx_task_events_task/.test(l)))).toBe(true);
			// #964: what its budget went on, each task's counted rows by the task.
			const spend = ps.find((p) => /AS coordination/.test(p.sql));
			expect(spend?.plan.join("\n")).toMatch(
				/idx_agent_messages_task \(owner_user_id=\? AND task_id=\?\)/,
			);
		});

		it("the 80 % check after every counted request goes by key (#964)", async () => {
			const { WARN_CROSSED_SQL } = await import("./budgets.js");
			const child = (
				db
					.prepare("SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NOT NULL LIMIT 1")
					.get(PB) as { id: number }
			).id;
			const plan = (
				db.prepare(`EXPLAIN QUERY PLAN ${WARN_CROSSED_SQL}`).all(OWNER, child, 150) as Array<{
					detail: string;
				}>
			).map((r) => r.detail);
			expect(plan.filter((l) => /^SCAN\b/.test(l))).toEqual([]);
			expect(plan.join("\n")).toMatch(/USING INTEGER PRIMARY KEY \(rowid=\?\)/);
		});

		it("the request counter trigger updates tasks by key (trg_task_request_counted)", () => {
			// EXPLAIN QUERY PLAN of the INSERT into agent_messages does not show what its
			// triggers run, so the trigger's own statements are planned, read back from the
			// schema (the migrated text, not a copy) with NEW.* bound as parameters.
			const { sql } = db
				.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?")
				.get("trg_task_request_counted") as { sql: string };
			const body = /\bBEGIN\b([\s\S]*)\bEND\s*$/i.exec(sql)?.[1] ?? "";
			const stmts = body
				.split(";")
				.map((s) => s.trim())
				.filter(Boolean);
			expect(stmts.length).toBe(2);
			const child = (
				db
					.prepare("SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NOT NULL LIMIT 1")
					.get(PB) as { id: number }
			).id;
			for (const s of stmts) {
				const bound = s.replace(/\bNEW\.task_id\b/g, "?1").replace(/\bNEW\.owner_user_id\b/g, "?2");
				expect(bound).not.toMatch(/\bNEW\./);
				const plan = (
					db.prepare(`EXPLAIN QUERY PLAN ${bound}`).all(child, OWNER) as Array<{ detail: string }>
				).map((r) => r.detail);
				expect(plan.filter((l) => /^SCAN\b/.test(l))).toEqual([]);
				expect(plan.join("\n")).toMatch(/SEARCH (tasks|t) USING INTEGER PRIMARY KEY \(rowid=\?\)/);
			}
		});

		// S4 (#272): the hot reads of 5/5E the cases above do not reach.
		it("a subtree, the archived epics, Pendientes with held waits: by index (S4)", async () => {
			const root = (
				db
					.prepare("SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULL LIMIT 1")
					.get(PB) as { id: number }
			).id;
			const tree = await plans(`/tasks/${root}/tree`);
			expect(tree.flatMap((p) => p.plan).join("\n")).toMatch(
				/idx_tasks_parent \(owner_user_id=\? AND parent_id=\?\)/,
			);
			const archived = await plans(`/tasks?projectId=${PB}&archived=1`);
			expect(archived.flatMap((p) => p.plan).join("\n")).toMatch(
				/idx_tasks_archived \(owner_user_id=\? AND project_id=\?/,
			);
			// Pendientes, per owner: only what is open or held, never the history.
			const inbox = await plans("/inbox");
			// Resumen's open goals (I-16 §5.2): the roots by the open-tasks index, the
			// subtrees down `idx_tasks_parent`, interruptions by their partial index.
			const goals = await plans("/tasks/goals");
			const g = goals.flatMap((p) => p.plan).join("\n");
			expect(g).toMatch(/idx_tasks_open \(owner_user_id=\?\)/);
			expect(g).toMatch(/idx_tasks_parent \(owner_user_id=\? AND parent_id=\?\)/);
			// Its held and expired-deploy waits are read `INDEXED BY` their partial
			// indexes (externalWaits.ts inbox): SQLite refuses the statement rather
			// than plan it any other way. Its tasks in review, by the open-tasks index.
			expect(inbox.flatMap((p) => p.plan).join("\n")).toMatch(
				/idx_tasks_open \(owner_user_id=\?\)/,
			);
			for (const ps of [tree, archived, inbox, goals]) {
				const bad = ps.flatMap((p) =>
					p.plan
						.filter(
							(l) =>
								// The open tasks of every project: bounded by what is open, not by the history.
								// So are the unreviewed interruptions, by their partial index (Resumen's goals).
								(BAD.test(l) &&
									!/INDEX idx_(tasks_open|agent_messages_unreviewed) \(owner_user_id=\?\)$/.test(
										l,
									)) ||
								/^SCAN (external_waits|external_wait_events|w)\b/.test(l) ||
								/USING (?:COVERING )?INDEX idx_external_waits_(?:agent|project) \(owner_user_id=\?\)$/.test(
									l,
								),
						)
						.map((l) => `${l} ← ${p.sql}`),
				);
				expect(bad).toEqual([]);
			}
		});

		// #375: runs for every message that enters a queue (probeAffine).
		it("affineIdleSlots reads the agent's pending and its slots' last runs, by index (S4)", async () => {
			const got: Array<{ sql: string; params: unknown[] }> = [];
			captured = got;
			try {
				await acp.affineIdleSlots({ owner_user_id: OWNER, name: "nadie" } as never);
			} finally {
				captured = null;
			}
			expect(got).toHaveLength(1);
			const plan = (
				db.prepare(`EXPLAIN QUERY PLAN ${got[0].sql}`).all(...bindOf(got[0].params)) as Array<{
					detail: string;
				}>
			).map((r) => r.detail);
			const all = plan.join("\n");
			// The pending (m) and the running (y) by the agent's state, each slot's last run (x) by the slot.
			expect(all).toMatch(
				/SEARCH m USING INDEX idx_agent_messages_running \(state=\? AND owner_user_id=\? AND to_id=\?\)/,
			);
			expect(all).toMatch(
				/SEARCH y USING INDEX idx_agent_messages_running \(state=\? AND owner_user_id=\? AND to_id=\?\)/,
			);
			expect(all).toMatch(/idx_agent_messages_slot \(owner_user_id=\? AND to_id=\? AND slot=\?\)/);
			expect(plan.filter((l) => BAD.test(l) || /^SCAN (agent_messages|m|h|x|y)\b/.test(l))).toEqual(
				[],
			);
		});
	});
});

describe("ACP tasks: hierarchy — epic / story / task / bug (v45)", () => {
	const PH = "p-h";
	const SIDS: Record<string, string> = {
		harq: "e4300000-0000-4000-8000-000000000001",
		hdev: "e4300000-0000-4000-8000-000000000002",
		hqa: "e4300000-0000-4000-8000-000000000003",
		hfar: "e4300000-0000-4000-8000-000000000004",
	};
	type T = Record<string, unknown> & { id: number; version: number };
	const row = (id: number) =>
		db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<
			string,
			number | string | null
		>;
	const get = async (id: number) => (await call(owner, "GET", `/tasks/${id}`)).body;
	const ver = async (id: number) => (await get(id)).task.version as number;
	const mk = async (who: Who, body: Record<string, unknown>) => {
		const r = await call(
			who,
			"POST",
			"/tasks",
			"parentId" in body ? body : { projectId: PH, ...body },
		);
		expect(r.status, JSON.stringify(r.body)).toBe(201);
		return r.body as T;
	};
	const patch = async (who: Who, id: number, body: Record<string, unknown>) =>
		call(who, "PATCH", `/tasks/${id}`, { version: await ver(id), ...body });
	const move = async (who: Who, id: number, parentId: number | null) =>
		call(who, "POST", `/tasks/${id}/parent`, { version: await ver(id), parentId });
	const lastEvent = (id: number) =>
		db
			.prepare("SELECT kind, data FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 1")
			.get(id) as {
			kind: string;
			data: string;
		};

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Jerarquía', 'c-ph', 'h')",
		).run(PH, OWNER);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: name === "hfar" ? "p-2" : PH });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
	});

	it("v45: the rank rule — epic > story > task > bug, any level optional; rootId everywhere; the trigger has the last word", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 45").get()).toBeTruthy();
		const epic = await mk(owner, { title: "Login", type: "epic", coordinator: "harq" });
		expect(epic).toMatchObject({ type: "epic", parentId: null, rootId: epic.id, resolution: null });
		const story = await mk(as("harq"), { parentId: epic.id, title: "OAuth", type: "story" });
		const task = await mk(as("harq"), { parentId: story.id, title: "Callback" });
		const bug = await mk(as("harq"), { parentId: task.id, title: "Falla el redirect" });
		const direct = await mk(as("harq"), { parentId: epic.id, title: "Sin historia", type: "bug" });
		expect([story.type, task.type, bug.type, direct.type]).toEqual(["story", "task", "bug", "bug"]);
		for (const x of [story, task, bug, direct]) {
			expect(x.rootId).toBe(epic.id);
			expect(row(x.id).root_id).toBe(epic.id);
		}
		// A root of its own has itself as root (written by trg_task_root).
		expect(row(epic.id).root_id).toBe(epic.id);
		for (const [parent, type] of [
			[bug.id, "bug"],
			[task.id, "story"],
			[story.id, "epic"],
			[epic.id, "epic"],
		] as const) {
			const r = await call(owner, "POST", "/tasks", { parentId: parent, title: "x", type });
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({ error: "hierarchy", reason: "parent" });
		}
		// Another project's element is the same 404, as a parent too.
		expect(
			(await call(as("hfar"), "POST", "/tasks", { parentId: epic.id, title: "x" })).status,
		).toBe(404);
		expect(() => db.prepare("UPDATE tasks SET type = 'bug' WHERE id = ?").run(story.id)).toThrow(
			/hierarchy/,
		);
		expect(() =>
			db.prepare("UPDATE tasks SET parent_id = ? WHERE id = ?").run(bug.id, direct.id),
		).toThrow(/hierarchy/);
		// A goal is an epic; a goal of another type is refused.
		const m = await call(owner, "POST", "/messages", { to: "harq", body: "armá el plan" });
		const goal = await mk(owner, {
			title: "Objetivo",
			originMessageId: m.body.id,
			coordinator: "harq",
		});
		expect(goal.type).toBe("epic");
		const bad = await call(owner, "POST", "/tasks", {
			projectId: PH,
			title: "x",
			originMessageId: m.body.id,
			type: "story",
		});
		expect(bad.body.error).toBe("bad-type");
	});

	it("the reviewer opens a bug under what it reviews, and nothing else (#1097)", async () => {
		const epic = await mk(owner, { title: "Revisión", type: "epic", coordinator: "harq" });
		const story = await mk(as("harq"), {
			parentId: epic.id,
			title: "Historia",
			type: "story",
			assignee: "hdev",
			reviewer: "hqa",
		});
		const task = await mk(as("hdev"), {
			parentId: story.id,
			title: "Tarea",
			assignee: "hdev",
			reviewer: "hqa",
		});
		const other = await mk(as("hdev"), { parentId: story.id, title: "Otra", assignee: "hdev" });
		const post = (parentId: number, extra: Record<string, unknown> = {}) =>
			call(as("hqa"), "POST", "/tasks", { parentId, title: "Falla", ...extra });
		// Under the task it reviews: a bug, to the task's assignee, back to the reviewer.
		const bug = await post(task.id);
		expect(bug.status).toBe(201);
		expect(bug.body).toMatchObject({
			type: "bug",
			parentId: task.id,
			assignee: "hdev",
			reviewer: "hqa",
			createdBy: "hqa",
		});
		// Another assignee if it says so; under a story it reviews, a bug too.
		expect((await post(task.id, { assignee: "harq" })).body.assignee).toBe("harq");
		expect((await post(story.id)).body).toMatchObject({ type: "bug", parentId: story.id });
		// Never a common task; under a task it neither reviews nor controls, still 403.
		expect((await post(story.id, { type: "task" })).body.error).toBe("not-coordinator");
		const foreign = await post(other.id, { type: "bug" });
		expect([foreign.status, foreign.body.error]).toEqual([403, "not-coordinator"]);
		// It opens the bug; it does not run the task.
		expect((await patch(as("hqa"), task.id, { priority: "high" })).status).toBe(403);
	});

	it("delegation: the assignee of a story runs its subtree — create, assign, prioritize, link — and loses it when reassigned; done never on its own", async () => {
		const epic = await mk(owner, { title: "Pagos", type: "epic", coordinator: "harq" });
		const story = await mk(as("harq"), {
			parentId: epic.id,
			title: "Tarjetas",
			type: "story",
			assignee: "hdev",
		});
		const sib = await mk(as("harq"), { parentId: epic.id, title: "Otra", type: "story" });
		// Inside its story: yes.
		const t1 = await mk(as("hdev"), { parentId: story.id, title: "Validar", assignee: "hqa" });
		const t2 = await mk(as("hdev"), { parentId: story.id, title: "Cobrar" });
		expect((await patch(as("hdev"), t2.id, { priority: "high", assignee: "hqa" })).status).toBe(
			200,
		);
		const dep = await call(as("hdev"), "POST", `/tasks/${t2.id}/links`, {
			version: await ver(t2.id),
			kind: "dep",
			ref: t1.id,
		});
		expect(dep.status).toBe(200);
		// The coordinator of the root keeps everything.
		expect((await patch(as("harq"), t1.id, { priority: "low" })).status).toBe(200);
		// Outside it: no.
		expect(
			(await call(as("hdev"), "POST", "/tasks", { parentId: sib.id, title: "x" })).body.error,
		).toBe("not-coordinator");
		expect(
			(await call(as("hdev"), "POST", "/tasks", { parentId: epic.id, title: "x" })).body.error,
		).toBe("not-coordinator");
		expect((await patch(as("hdev"), story.id, { priority: "high" })).status).toBe(403);
		expect((await patch(as("hdev"), sib.id, { title: "y" })).status).toBe(403);
		// It approves a child of its story that is not its own…
		await patch(as("hqa"), t1.id, { status: "review" });
		expect((await patch(as("hdev"), t1.id, { status: "done" })).status).toBe(200);
		// …and its own story only once every child is done (#1416): t2 is open.
		const own = await patch(as("hdev"), story.id, { status: "done" });
		expect([own.status, own.body.error]).toEqual([409, "open-children"]);
		// Reassigned: the subtree is not its own any more.
		expect((await patch(as("harq"), story.id, { assignee: "hqa" })).status).toBe(200);
		expect((await patch(as("hdev"), t2.id, { priority: "low" })).status).toBe(403);
		expect(
			(await call(as("hdev"), "POST", "/tasks", { parentId: story.id, title: "x" })).status,
		).toBe(403);
		expect((await mk(as("hqa"), { parentId: story.id, title: "Ahora mía" })).type).toBe("task");
		// A delegated task (not a story) runs nothing: only epics and stories delegate.
		const bugOk = await call(as("hqa"), "POST", "/tasks", { parentId: t2.id, title: "b" });
		expect(bugOk.status).toBe(201); // hqa controls it through the story, not through t2
		expect((await call(as("hdev"), "POST", "/tasks", { parentId: t2.id, title: "b" })).status).toBe(
			403,
		);
	});

	// ── Closing what is finished (#1416) ──────────────────────────────────
	const eventsOf = (id: number) =>
		(
			db
				.prepare("SELECT kind, actor, data FROM task_events WHERE task_id = ? ORDER BY id")
				.all(id) as {
				kind: string;
				actor: string;
				data: string;
			}[]
		).map((e) => ({ ...e, data: JSON.parse(e.data) }));
	let convH = "";
	const toAgent = async (to: string, body: string) => {
		if (!convH)
			convH = (
				await call(owner, "POST", "/conversations", {
					projectId: PH,
					title: "Cierres",
					clientRequestId: "f0000000-0000-4000-8000-0000000014a1",
				})
			).body.id;
		const r = await call(owner, "POST", "/messages", { to, body, conversationId: convH });
		expect(r.status, JSON.stringify(r.body)).toBe(201);
		return (r.body.messages?.[0] ?? r.body) as { id: number };
	};

	it("#1416: closing clears the block in the same write, whatever the resolution", async () => {
		const epic = await mk(owner, { title: "Bloqueos", type: "epic", coordinator: "harq" });
		const t = await mk(as("harq"), {
			parentId: epic.id,
			title: "Hecha y bloqueada",
			assignee: "hdev",
			reviewer: "hqa",
		});
		expect((await patch(as("hdev"), t.id, { blockedReason: "espera el OK" })).status).toBe(200);
		expect((await patch(as("hdev"), t.id, { status: "review" })).status).toBe(200);
		const done = await patch(as("hqa"), t.id, { status: "done" });
		expect(done.body).toMatchObject({ status: "done", blockedReason: null });
		expect(row(t.id).blocked_reason).toBeNull();
		// One event, the close's, says it: no separate `unblocked`.
		expect(lastEvent(t.id).kind).toBe("approved");
		expect(JSON.parse(lastEvent(t.id).data).blockedReason).toEqual(["espera el OK", null]);
		// Discarding too, and a block set in the closing write itself does not survive it.
		const w = await mk(as("harq"), { parentId: epic.id, title: "Descartada", assignee: "hdev" });
		expect((await patch(as("hdev"), w.id, { blockedReason: "x" })).status).toBe(200);
		const gone = await patch(as("harq"), w.id, { status: "done", resolution: "wontdo" });
		expect(gone.body).toMatchObject({ resolution: "wontdo", blockedReason: null });
		expect(JSON.parse(lastEvent(w.id).data).blockedReason).toEqual(["x", null]);
		const p = await mk(as("harq"), { parentId: epic.id, title: "De la persona" });
		const both = await patch(owner, p.id, { status: "done", blockedReason: "y" });
		expect(both.body).toMatchObject({ status: "done", blockedReason: null });
	});

	it("#1416: its assignee closes it citing the person's message — the person's, of the project, that reached it, newer than the task", async () => {
		const epic = await mk(owner, { title: "Deploy R51", type: "epic", coordinator: "harq" });
		const t = await mk(as("harq"), {
			parentId: epic.id,
			title: "Aprobación del deploy",
			assignee: "hdev",
			reviewer: "hqa",
		});
		const done = (who: Who, messageId: unknown, extra: Record<string, unknown> = {}) =>
			patch(who, t.id, { status: "done", messageId, ...extra });
		const refused = async (messageId: unknown, status: number, error: string) => {
			const r = await done(as("hdev"), messageId);
			expect([r.status, r.body.error], JSON.stringify(r.body)).toEqual([status, error]);
		};
		// Without the message it is still self-approval.
		expect((await patch(as("hdev"), t.id, { status: "done" })).body.error).toBe("self-approval");
		const ins = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, created_at)
			 VALUES (?, ?, 'hdev', ?, 'OK, desplegá', 'done', ?, NULL, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 second')))`,
		);
		// Not the person's: system's, an agent's.
		await refused(
			Number(ins.run(OWNER, "system", "request", PH, null).lastInsertRowid),
			409,
			"message-not-person",
		);
		await refused(
			Number(ins.run(OWNER, "hqa", "request", PH, null).lastInsertRowid),
			409,
			"message-not-person",
		);
		// Another project's, another owner's, a direct one, one to another agent, a missing one: 404.
		await refused(
			Number(ins.run(OWNER, "owner", "request", "p-2", null).lastInsertRowid),
			404,
			"message-not-found",
		);
		await refused(
			Number(ins.run("u-otro", "owner", "request", PH, null).lastInsertRowid),
			404,
			"message-not-found",
		);
		const direct = await call(owner, "POST", "/messages", { to: "hdev", body: "OK" });
		await refused((direct.body.messages?.[0] ?? direct.body).id, 404, "message-not-found");
		await refused((await toAgent("hqa", "OK, desplegá")).id, 404, "message-not-found");
		await refused(9_999_999, 404, "message-not-found");
		for (const bad of ["12", 1.5, {}]) await refused(bad, 400, "bad-message");
		// Older than the task: it cannot be the person's word about it.
		const old = ins.run(OWNER, "owner", "request", PH, "2000-01-01T00:00:00.000Z").lastInsertRowid;
		await refused(Number(old), 409, "message-before-task");

		const SECRET = "s3cr3t-close-by-message";
		expect(
			(await call(owner, "POST", `/projects/${PH}/secrets`, { name: "DEPLOY_KEY", value: SECRET }))
				.status,
		).toBe(201);
		const ok = await toAgent("hdev", `OK, desplegá con ${SECRET}`);
		db.prepare(
			"UPDATE agent_messages SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 second') WHERE id = ?",
		).run(ok.id);
		// Only its assignee cites it; only to close.
		expect((await done(as("hqa"), ok.id)).body).toMatchObject({
			error: "not-allowed",
			need: "assignee",
		});
		expect((await done(as("harq"), ok.id)).body).toMatchObject({ error: "not-allowed" });
		expect((await patch(as("hdev"), t.id, { status: "review", messageId: ok.id })).body.error).toBe(
			"message-needs-done",
		);
		// Still no open descendant.
		const bug = await mk(as("harq"), { parentId: t.id, title: "Falta el changelog" });
		await refused(ok.id, 409, "open-children");
		expect((await patch(as("harq"), bug.id, { status: "done", resolution: "wontdo" })).status).toBe(
			200,
		);

		const closed = await done(as("hdev"), ok.id);
		expect(closed.status, JSON.stringify(closed.body)).toBe(200);
		expect(closed.body).toMatchObject({ status: "done", resolution: "done", doneBy: "hdev" });
		const [approved, evidence] = eventsOf(t.id).slice(-2);
		expect(approved).toMatchObject({ kind: "approved", actor: "hdev" });
		expect(evidence).toEqual({
			kind: "closed-by-message",
			actor: "hdev",
			data: { message: ok.id, answer: "OK, desplegá con [secreto:DEPLOY_KEY]" },
		});
		// Done already: the message changes nothing.
		expect((await done(as("hdev"), ok.id)).body.error).toBe("already-done");
		// And reopening is still not the assignee's.
		expect((await patch(as("hdev"), t.id, { status: "doing" })).body.error).toBe("self-approval");
	});

	it("#1416: the assignee of a story or epic closes it when every child is closed — at least one approved as done; never a task or a bug", async () => {
		const epic = await mk(owner, { title: "Contenedores", type: "epic", coordinator: "harq" });
		const story = await mk(as("harq"), {
			parentId: epic.id,
			title: "Historia",
			type: "story",
			assignee: "hdev",
		});
		const a = await mk(as("hdev"), { parentId: story.id, title: "A", assignee: "hqa" });
		const b = await mk(as("hdev"), { parentId: story.id, title: "B", assignee: "hqa" });
		// Nothing approved yet: the rule of every task.
		expect((await patch(as("hdev"), story.id, { status: "done" })).body.error).toBe(
			"self-approval",
		);
		await patch(as("hqa"), a.id, { status: "review" });
		expect((await patch(as("hdev"), a.id, { status: "done" })).status).toBe(200);
		expect((await patch(as("hdev"), story.id, { status: "done" })).body.error).toBe(
			"open-children",
		);
		expect((await patch(as("hdev"), b.id, { status: "done", resolution: "wontdo" })).status).toBe(
			200,
		);
		// One approved and one discarded: closable. Its assignee closes the container
		// as done, not by discarding it (that is whoever controls it).
		expect(
			(await patch(as("hdev"), story.id, { status: "done", resolution: "wontdo" })).body.error,
		).toBe("self-approval");
		const closed = await patch(as("hdev"), story.id, { status: "done" });
		expect(closed.status, JSON.stringify(closed.body)).toBe(200);
		expect(closed.body).toMatchObject({ status: "done", doneBy: "hdev" });
		// Only discards: nothing was approved — it creates a child, discards it, and
		// that does not make its story done.
		const hollow = await mk(as("harq"), {
			parentId: epic.id,
			title: "Hueca",
			type: "story",
			assignee: "hdev",
		});
		const h1 = await mk(as("hdev"), { parentId: hollow.id, title: "Para descartar" });
		expect((await patch(as("hdev"), h1.id, { status: "done", resolution: "wontdo" })).status).toBe(
			200,
		);
		expect((await patch(as("hdev"), hollow.id, { status: "done" })).body.error).toBe(
			"self-approval",
		);
		// Without children it is not a container: the rule of every task.
		const empty = await mk(as("harq"), {
			parentId: epic.id,
			title: "Vacía",
			type: "story",
			assignee: "hdev",
		});
		expect((await patch(as("hdev"), empty.id, { status: "done" })).body.error).toBe(
			"self-approval",
		);
		// A task with its bugs all done is a task: its reviewer closes it.
		const task = await mk(as("harq"), { parentId: epic.id, title: "Tarea", assignee: "hdev" });
		const tb = await mk(as("harq"), { parentId: task.id, title: "Bug", assignee: "hqa" });
		expect((await patch(as("harq"), tb.id, { status: "done", resolution: "wontdo" })).status).toBe(
			200,
		);
		expect((await patch(as("hdev"), task.id, { status: "done" })).body.error).toBe("self-approval");
		// An epic root: its assignee too (the coordinator is someone else).
		const root = await mk(owner, { title: "Épica", type: "epic", coordinator: "harq" });
		expect((await patch(as("harq"), root.id, { assignee: "hdev" })).status).toBe(200);
		const s1 = await mk(as("harq"), { parentId: root.id, title: "S", type: "story" });
		expect((await patch(as("harq"), s1.id, { status: "done" })).status).toBe(200);
		expect((await patch(as("hdev"), root.id, { status: "done" })).body).toMatchObject({
			status: "done",
			doneBy: "hdev",
		});
		// Its last child moved away: not a container any more.
		const lone = await mk(as("harq"), {
			parentId: epic.id,
			title: "Una sola",
			type: "story",
			assignee: "hdev",
		});
		const only = await mk(as("harq"), { parentId: lone.id, title: "Hija" });
		expect((await patch(as("harq"), only.id, { status: "done" })).status).toBe(200);
		const v = await ver(lone.id);
		db.prepare("UPDATE tasks SET parent_id = ? WHERE id = ?").run(epic.id, only.id);
		expect(
			(await call(as("hdev"), "PATCH", `/tasks/${lone.id}`, { version: v, status: "done" })).body
				.error,
		).toBe("self-approval");
	});

	it("#408: whoever controls it discards it even after having been its assignee; done keeps the rule", async () => {
		const epic = await mk(owner, { title: "Descartes", type: "epic", coordinator: "harq" });
		const t = await mk(as("harq"), { parentId: epic.id, title: "Fue mía", assignee: "harq" });
		const dup = await mk(as("harq"), { parentId: epic.id, title: "Original" });
		expect((await patch(as("harq"), t.id, { assignee: "hdev" })).status).toBe(200);
		expect((await patch(as("harq"), t.id, { status: "done" })).body.error).toBe("self-approval");
		const gone = await patch(as("harq"), t.id, {
			status: "done",
			resolution: "duplicate",
			duplicateOf: dup.id,
		});
		expect(gone.body).toMatchObject({ status: "done", resolution: "duplicate", doneBy: "harq" });
		// Reopening it is still an approver's undoing: not who was its assignee.
		expect((await patch(as("harq"), t.id, { status: "todo" })).body.error).toBe("self-approval");
		// The delegated assignee of a story discards inside it, its own task included.
		const story = await mk(as("harq"), {
			parentId: epic.id,
			title: "Delegada",
			type: "story",
			assignee: "hdev",
		});
		const mine = await mk(as("hdev"), { parentId: story.id, title: "Mía", assignee: "hdev" });
		expect((await patch(as("hdev"), mine.id, { status: "done" })).body.error).toBe("self-approval");
		expect(
			(await patch(as("hdev"), mine.id, { status: "done", resolution: "wontdo" })).status,
		).toBe(200);
		// Not controlling it: its assignee or reviewer does not discard on that ground.
		const other = await mk(as("harq"), { parentId: epic.id, title: "Ajena", assignee: "hqa" });
		expect(
			(await patch(as("hqa"), other.id, { status: "done", resolution: "wontdo" })).body.error,
		).toBe("self-approval");
		expect(
			(await patch(as("hdev"), other.id, { status: "done", resolution: "wontdo" })).body,
		).toMatchObject({
			error: "not-allowed",
		});
	});

	it("closing as done with a dep still open: 409 open-dependencies, decided in the statement; wontdo/duplicate are not refused (#396)", async () => {
		const epic = await mk(owner, { title: "Deps", type: "epic" });
		const dep = await mk(owner, { parentId: epic.id, title: "La que bloquea" });
		const task = await mk(owner, { parentId: epic.id, title: "Bloqueada" });
		const rel = await mk(owner, { parentId: epic.id, title: "Relacionada" });
		for (const [kind, ref] of [
			["dep", dep.id],
			["relates", rel.id],
		] as const)
			expect(
				(
					await call(owner, "POST", `/tasks/${task.id}/links`, {
						version: await ver(task.id),
						kind,
						ref,
					})
				).status,
			).toBe(200);
		const events = () =>
			(
				db.prepare("SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?").get(task.id) as {
					n: number;
				}
			).n;
		// Open dep: refused with the list, nothing written (no event); `relates` never holds it.
		const before = events();
		const r = await patch(owner, task.id, { status: "done" });
		expect(r.status).toBe(409);
		expect(r.body.error).toBe("open-dependencies");
		expect(r.body.dependencies.map((d: T) => d.id)).toEqual([dep.id]);
		expect(row(task.id).status).not.toBe("done");
		expect(events()).toBe(before);
		// The race: the first read saw the dep done, it was reopened before the write. The
		// statement decides — and the second look says why.
		const spy = vi
			.spyOn(AcpTasks.prototype as unknown as { checkClose: () => Promise<void> }, "checkClose")
			.mockImplementationOnce(async () => {});
		try {
			const raced = await patch(owner, task.id, { status: "done" });
			expect(raced.status).toBe(409);
			expect(raced.body.error).toBe("open-dependencies");
			expect(events()).toBe(before);
		} finally {
			spy.mockRestore();
		}
		// Discarding claims nothing was done: not refused.
		const t2 = await mk(owner, { parentId: epic.id, title: "Descartable" });
		expect(
			(
				await call(owner, "POST", `/tasks/${t2.id}/links`, {
					version: await ver(t2.id),
					kind: "dep",
					ref: dep.id,
				})
			).status,
		).toBe(200);
		expect(
			(await patch(owner, t2.id, { status: "done", resolution: "wontdo" })).body,
		).toMatchObject({
			status: "done",
			resolution: "wontdo",
		});
		// With the dep done, it closes.
		expect((await patch(owner, dep.id, { status: "done" })).status).toBe(200);
		const ok = await patch(owner, task.id, { status: "done" });
		expect(ok.status).toBe(200);
		expect(ok.body.resolution).toBe("done");
		// `st task done` says which and the two ways out.
		const d2 = await mk(owner, { parentId: epic.id, title: "Otra que bloquea" });
		const t3 = await mk(owner, { parentId: epic.id, title: "Otra bloqueada", reviewer: "hqa" });
		expect(
			(
				await call(owner, "POST", `/tasks/${t3.id}/links`, {
					version: await ver(t3.id),
					kind: "dep",
					ref: d2.id,
				})
			).status,
		).toBe(200);
		const cli = await stCli("hqa", "task", "done", String(t3.id));
		expect(cli.code).toBe(1);
		expect(cli.err).toContain(`no se puede dar por hecha: depende de #${d2.id}, que sigue abierta`);
		expect(cli.err).toContain("open-dependencies");
	});

	it("closing: never with open descendants (409 open-children), wontdo and duplicate as resolutions, nothing open under a done parent", async () => {
		const epic = await mk(owner, { title: "Cierre", type: "epic" });
		const task = await mk(owner, { parentId: epic.id, title: "Hacer" });
		const bug = await mk(owner, { parentId: task.id, title: "Bug abierto" });
		const other = await mk(owner, { parentId: epic.id, title: "La original" });
		const dup = await mk(owner, { parentId: epic.id, title: "La repetida" });
		const r = await patch(owner, epic.id, { status: "done" });
		expect(r.status).toBe(409);
		expect(r.body.error).toBe("open-children");
		expect(r.body.children.map((c: T) => c.id)).toEqual([task.id, other.id, dup.id, bug.id]);
		// A bug open under a task holds the task too.
		expect((await patch(owner, task.id, { status: "done" })).body.error).toBe("open-children");
		const wont = await patch(owner, bug.id, { status: "done", resolution: "wontdo" });
		expect(wont.body).toMatchObject({ status: "done", resolution: "wontdo" });
		expect(lastEvent(bug.id).kind).toBe("resolution");
		expect((await patch(owner, task.id, { status: "done" })).body.resolution).toBe("done");
		expect(lastEvent(task.id).kind).toBe("approved");
		// Duplicate: needs the original; closing links it in the same statement.
		expect((await patch(owner, dup.id, { status: "done", resolution: "duplicate" })).status).toBe(
			404,
		);
		const d = await patch(owner, dup.id, {
			status: "done",
			resolution: "duplicate",
			duplicateOf: other.id,
		});
		expect(d.status).toBe(200);
		expect(d.body).toMatchObject({
			resolution: "duplicate",
			duplicateOf: other.id,
			version: await ver(dup.id),
		});
		expect(d.body.links).toContainEqual(
			expect.objectContaining({ kind: "duplicates", ref: String(other.id) }),
		);
		expect((await get(other.id)).relations.duplicatedBy.map((x: T) => x.id)).toEqual([dup.id]);
		expect((await patch(owner, other.id, { status: "done" })).status).toBe(200);
		expect((await patch(owner, epic.id, { status: "done" })).status).toBe(200);
		// Under a done parent: no new child, no reopening one, no moving an open one in.
		expect(
			(await call(owner, "POST", "/tasks", { parentId: epic.id, title: "x" })).body.error,
		).toBe("parent-done");
		expect((await patch(owner, task.id, { status: "doing" })).body.error).toBe("parent-done");
		const loose = await mk(owner, { title: "Suelta" });
		expect((await move(owner, loose.id, epic.id)).body.error).toBe("parent-done");
		// Reopened, the parent lets them be reopened; a reopen clears the resolution.
		expect((await patch(owner, epic.id, { status: "doing" })).body.resolution).toBe(null);
		const re = await patch(owner, dup.id, { status: "todo" });
		expect(re.body).toMatchObject({ status: "todo", resolution: null, duplicateOf: null });
		// A resolution without closing is refused.
		expect((await patch(owner, dup.id, { resolution: "wontdo" })).body.error).toBe(
			"resolution-needs-done",
		);
	});

	it("dependencies: no cycle, no self; one on a discarded element counts as resolved; relates is one row read from both ends", async () => {
		const epic = await mk(owner, { title: "Deps", type: "epic" });
		const [a, b, c] = [
			await mk(owner, { parentId: epic.id, title: "A" }),
			await mk(owner, { parentId: epic.id, title: "B" }),
			await mk(owner, { parentId: epic.id, title: "C" }),
		];
		const link = async (from: number, kind: string, to: number) =>
			call(owner, "POST", `/tasks/${from}/links`, { version: await ver(from), kind, ref: to });
		expect((await link(a.id, "dep", b.id)).status).toBe(200);
		expect((await link(b.id, "dep", c.id)).status).toBe(200);
		const cyc = await link(c.id, "dep", a.id);
		expect(cyc.status).toBe(409);
		expect(cyc.body.error).toBe("dep-cycle");
		expect((await link(a.id, "dep", a.id)).body.error).toBe("self-dependency");
		// On its own ancestor: refused (it would wait for a parent that cannot close with it open, G1);
		// an ancestor on a descendant is allowed.
		expect((await link(a.id, "dep", epic.id)).body).toMatchObject({
			error: "dep-cycle",
			reason: "ancestor",
		});
		expect((await link(epic.id, "dep", c.id)).status).toBe(200);
		// Progress: A and B blocked by open deps.
		expect((await get(epic.id)).task.progress).toMatchObject({ total: 3, done: 0, blocked: 2 });
		await patch(owner, c.id, { status: "done", resolution: "wontdo" });
		const show = await get(b.id);
		expect(show.task.dependencies).toEqual([
			{ taskId: c.id, title: "C", status: "done", resolution: "wontdo" },
		]);
		expect(show.relations.blocks.map((x: T) => x.id)).toEqual([a.id]);
		expect((await get(epic.id)).task.progress).toMatchObject({ total: 3, done: 1, blocked: 1 });
		// relates: symmetric.
		expect((await link(a.id, "relates", c.id)).status).toBe(200);
		const back = await link(c.id, "relates", a.id);
		expect(back.status).toBe(200);
		expect(
			db
				.prepare(
					"SELECT COUNT(*) AS n FROM task_links WHERE kind = 'relates' AND task_id IN (?, ?)",
				)
				.get(a.id, c.id),
		).toEqual({ n: 1 });
		expect((await get(c.id)).relations.relates.map((x: T) => x.id)).toEqual([a.id]);
		expect((await get(a.id)).relations.relates.map((x: T) => x.id)).toEqual([c.id]);
		// Another project's element: the same 404.
		const far = (await call(owner, "POST", "/tasks", { projectId: "p-2", title: "Lejos" }))
			.body as T;
		expect((await link(a.id, "relates", far.id)).status).toBe(404);
		// «Quitar relación»: a relates from either end; a dep; each leaves `unlink` on the element that held it.
		const unlink = async (from: number, kind: string, to: number, who: Who = owner) =>
			call(who, "POST", `/tasks/${from}/links/remove`, { version: await ver(from), kind, ref: to });
		expect((await unlink(c.id, "relates", a.id)).status).toBe(200);
		expect((await get(a.id)).relations.relates).toEqual([]);
		expect(lastEvent(a.id)).toMatchObject({ kind: "unlink" });
		expect((await unlink(a.id, "relates", c.id)).body.error).toBe("link-not-found");
		const v = await ver(a.id);
		expect((await unlink(a.id, "dep", b.id)).body.dependencies).toEqual([]);
		expect(await ver(a.id)).toBe(v + 1);
		expect(
			(
				await call(owner, "POST", `/tasks/${a.id}/links/remove`, {
					version: v,
					kind: "dep",
					ref: b.id,
				})
			).body.error,
		).toBe("stale");
	});

	it("reparent: one statement moves the subtree's root and its consumption; a root that gets a parent hands over its coordinator and limit; to «sin padre» it becomes a root", async () => {
		const e1 = await mk(owner, { title: "E1", type: "epic", coordinator: "harq" });
		const e2 = await mk(owner, { title: "E2", type: "epic", coordinator: "hqa" });
		const story = await mk(owner, { parentId: e1.id, title: "S", type: "story" });
		const t = await mk(owner, { parentId: story.id, title: "T" });
		const b = await mk(owner, { parentId: t.id, title: "B" });
		// Consumption as the request trigger leaves it: per element and summed on the root.
		db.prepare("UPDATE tasks SET requests_used = 2 WHERE id IN (?, ?)").run(story.id, b.id);
		db.prepare("UPDATE tasks SET requests_used = 1 WHERE id = ?").run(t.id);
		db.prepare("UPDATE tasks SET budget_used = 7 WHERE id = ?").run(e1.id);
		const frames: Array<Record<string, unknown>> = [];
		const off = acp.onEvent((_o, ev) => {
			if (ev.type === "task") frames.push(ev.task as Record<string, unknown>);
		});
		const r = await move(owner, story.id, e2.id);
		off();
		expect(r.status).toBe(200);
		// One frame, the moved element's, marked: the client reads its page again (G6).
		expect(frames).toEqual([expect.objectContaining({ id: story.id, reparented: true })]);
		expect(r.body.moved).toEqual({ requests: 5, from: e1.id, to: e2.id });
		expect(r.body.task).toMatchObject({ parentId: e2.id, rootId: e2.id });
		for (const id of [story.id, t.id, b.id]) expect(row(id).root_id).toBe(e2.id);
		expect([row(e1.id).budget_used, row(e2.id).budget_used]).toEqual([2, 5]);
		expect(lastEvent(story.id).kind).toBe("reparented");
		expect(JSON.parse(lastEvent(story.id).data)).toMatchObject({
			parentId: [e1.id, e2.id],
			rootId: [e1.id, e2.id],
		});
		// Now under e2: harq controls it no more, hqa does.
		expect((await patch(as("harq"), t.id, { priority: "high" })).status).toBe(403);
		expect((await patch(as("hqa"), t.id, { priority: "high" })).status).toBe(200);
		// To «sin padre»: a root, coordinated by the mover, with its consumption and the default limit.
		const out = await move(as("hqa"), t.id, null);
		expect(out.status).toBe(200);
		expect(out.body.task).toMatchObject({
			parentId: null,
			rootId: t.id,
			coordinator: "hqa",
			budget: { used: 3, limit: 150 },
		});
		expect(row(b.id).root_id).toBe(t.id);
		expect(row(e2.id).budget_used).toBe(2);
		// A root that gets a parent hands its coordinator and limit over (kept in the event).
		const back = await move(owner, t.id, story.id);
		expect(back.body.task).toMatchObject({
			parentId: story.id,
			rootId: e2.id,
			coordinator: null,
			budget: null,
		});
		expect(row(e2.id).budget_used).toBe(5);
		expect(JSON.parse(lastEvent(t.id).data)).toMatchObject({
			coordinator: ["hqa", null],
			budgetLimit: [150, null],
			budgetUsed: [3, 0],
		});
		// Within one tree nothing moves between roots.
		const s2 = await mk(owner, { parentId: e2.id, title: "S2", type: "story" });
		expect((await move(owner, t.id, s2.id)).body.moved).toEqual({
			requests: 0,
			from: e2.id,
			to: e2.id,
		});
		expect(row(e2.id).budget_used).toBe(5);
		// Refused: an epic under anything, a bug under a bug, an element under its own type, nothing to change.
		expect((await move(owner, e1.id, e2.id)).body).toMatchObject({
			error: "hierarchy",
			reason: "parent",
		});
		expect((await move(owner, story.id, s2.id)).body.error).toBe("hierarchy");
		expect((await move(owner, t.id, s2.id)).body.error).toBe("nothing-to-change");
		// An agent needs control over the element AND the new parent.
		expect((await move(as("harq"), b.id, e1.id)).status).toBe(403);
		// A stale version.
		const st = await call(owner, "POST", `/tasks/${b.id}/parent`, { version: 0, parentId: e1.id });
		expect(st.body.error).toBe("stale");
	});

	it("a goal (origin_key) neither gets a parent nor changes type; a type changes only if parent and children allow it", async () => {
		const m = await call(owner, "POST", "/messages", { to: "harq", body: "objetivo 2" });
		const goal = await mk(owner, { title: "G", originMessageId: m.body.id });
		const e = await mk(owner, { title: "E", type: "epic" });
		expect((await patch(owner, goal.id, { type: "story" })).body).toMatchObject({
			error: "hierarchy",
			reason: "goal",
		});
		const story = await mk(owner, { title: "Suelta", type: "story" });
		const task = await mk(owner, { parentId: story.id, title: "T" });
		await mk(owner, { parentId: task.id, title: "B" });
		// story → task: its task child would not fit.
		const no = await patch(owner, story.id, { type: "task" });
		expect(no.body).toMatchObject({ error: "hierarchy", reason: "children" });
		expect(no.body.children.map((c: T) => c.id)).toEqual([task.id]);
		// task → story: fits (its parent is a story? no: a story under a story is refused).
		expect((await patch(owner, task.id, { type: "story" })).body.reason).toBe("parent");
		// The root story becomes an epic; an epic with a parent never exists.
		const up = await patch(owner, story.id, { type: "epic" });
		expect(up.body.type).toBe("epic");
		expect(lastEvent(story.id).kind).toBe("type-changed");
		expect((await move(owner, story.id, e.id)).body.error).toBe("hierarchy");
		expect((await move(owner, goal.id, e.id)).body.reason).toBe("goal");
	});

	it("the board: progress over the leaves, ancestors of the page, archived epics out of view; summary counts them", async () => {
		const e = await mk(owner, { title: "Prog", type: "epic" });
		const s = await mk(owner, { parentId: e.id, title: "S", type: "story" });
		const t1 = await mk(owner, { parentId: s.id, title: "T1" });
		const t2 = await mk(owner, { parentId: s.id, title: "T2", assignee: "hdev" });
		const b = await mk(owner, { parentId: t1.id, title: "B" });
		await patch(as("hdev"), t2.id, { status: "review" });
		db.prepare("UPDATE tasks SET requests_used = 4 WHERE id = ?").run(b.id);
		const board = (await call(owner, "GET", `/tasks?projectId=${PH}`)).body;
		const of = (id: number) => [...board.open, ...board.done].find((x: T) => x.id === id);
		// Leaves of e: b (todo) and t2 (review); t1 has a child, so it is not a leaf.
		expect(of(e.id).progress).toEqual({
			total: 2,
			done: 0,
			doing: 1,
			blocked: 0,
			openBugs: 1,
			awaitingOwner: 1,
			requestsUsed: 4,
		});
		expect(of(t1.id).progress).toMatchObject({ total: 1, openBugs: 1 });
		expect(of(b.id).progress).toBeUndefined();
		// Close it all and archive.
		for (const id of [b.id, t1.id, t2.id, s.id, e.id])
			expect((await patch(owner, id, { status: "done" })).status).toBe(200);
		const arch = await call(owner, "POST", `/tasks/${e.id}/archive`, {
			version: await ver(e.id),
			archived: true,
		});
		expect(arch.body.archivedAt).toBeTruthy();
		expect(lastEvent(e.id).kind).toBe("archived");
		const after = (await call(owner, "GET", `/tasks?projectId=${PH}`)).body;
		const ids = new Set([...after.open, ...after.done].map((x: T) => x.id));
		for (const id of [e.id, s.id, t1.id, t2.id, b.id]) expect(ids.has(id)).toBe(false);
		const list = (await call(owner, "GET", `/tasks?projectId=${PH}&archived=1`)).body;
		expect(list.archived.map((x: T) => x.id)).toEqual([e.id]);
		expect((await call(owner, "GET", `/tasks/summary?project=${PH}`)).body.archived).toBe(1);
		// Not archivable: a story, an open epic.
		expect(
			(
				await call(owner, "POST", `/tasks/${s.id}/archive`, {
					version: await ver(s.id),
					archived: true,
				})
			).body.error,
		).toBe("not-archivable");
		// Reopening an archived epic needs unarchiving first.
		expect((await patch(owner, e.id, { status: "doing" })).body.error).toBe("archived");
		await call(owner, "POST", `/tasks/${e.id}/archive`, {
			version: await ver(e.id),
			archived: false,
		});
		expect((await call(owner, "GET", `/tasks/summary?project=${PH}`)).body.archived).toBe(0);
		// A page carries the ancestors it does not hold: an open child of a done parent's page.
		const deep = await mk(owner, { title: "Raíz", type: "epic" });
		const mid = await mk(owner, { parentId: deep.id, title: "Medio", type: "story" });
		const leaf = await mk(owner, { parentId: mid.id, title: "Hoja" });
		const page = (await call(owner, "GET", `/tasks?projectId=${PH}&openAfter=${mid.id}`)).body;
		expect(page.open.map((x: T) => x.id)).toContain(leaf.id);
		expect(page.ancestors.map((x: T) => x.id)).toEqual(expect.arrayContaining([deep.id, mid.id]));
		expect(page.ancestors.map((x: T) => x.id)).not.toContain(leaf.id);
	});

	it("show and tree: the path of ancestors, children with progress, the subtree's tokens", async () => {
		const e = await mk(owner, { title: "Árbol", type: "epic" });
		const s = await mk(owner, { parentId: e.id, title: "S", type: "story" });
		const t = await mk(owner, { parentId: s.id, title: "T" });
		const b = await mk(owner, { parentId: t.id, title: "B" });
		const usage = JSON.stringify([
			{
				quota: { model_usage: [{ model: "m", token_count: { inputTokens: 10, outputTokens: 5 } }] },
			},
		]);
		const ins = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, task_id, usage_json)
			 VALUES (?, 'owner', 'hdev', 'request', 'x', 'done', ?, ?)`,
		);
		ins.run(OWNER, t.id, usage);
		ins.run(OWNER, b.id, usage);
		const show = await get(b.id);
		expect(show.ancestors.map((a: T) => a.id)).toEqual([e.id, s.id, t.id]);
		expect(show.parent.id).toBe(t.id);
		const top = await get(s.id);
		expect(top.children.map((c: T) => c.id)).toEqual([t.id]);
		expect(top.children[0].progress).toMatchObject({ total: 1 });
		expect(top.tokens).toEqual({
			input: 20,
			output: 10,
			reported: 2,
			missing: 0,
			truncated: false,
		});
		// An interrupted run is «sin dato», not absent: the one still
		// `uncertain` (no usage) and each requeued attempt of one that finished.
		db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, task_id, usage_json, requeues)
			 VALUES (?, 'owner', 'hdev', 'request', 'x', ?, ?, ?, ?)`,
		).run(OWNER, "uncertain", b.id, null, 0);
		db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, task_id, usage_json, requeues)
			 VALUES (?, 'owner', 'hdev', 'request', 'x', ?, ?, ?, ?)`,
		).run(OWNER, "done", t.id, usage, 2);
		// A pending one has not run: it is in no figure.
		db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, task_id)
			 VALUES (?, 'owner', 'hdev', 'request', 'x', 'pending', ?)`,
		).run(OWNER, b.id);
		// Cancelled: out only if it never reached the agent. One interrupted,
		// requeued and then cancelled while pending ran once: «sin dato» (#1142).
		const cancelled = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, task_id, attempts, requeues, cancelled_at)
			 VALUES (?, 'owner', 'hdev', 'request', 'x', 'failed', ?, ?, ?, datetime('now'))`,
		);
		cancelled.run(OWNER, b.id, 1, 1);
		// attempts = 0 decides it, whatever else the row carries.
		cancelled.run(OWNER, b.id, 0, 1);
		expect((await get(s.id)).tokens).toEqual({
			input: 30,
			output: 15,
			reported: 3,
			missing: 4,
			truncated: false,
		});
		const tree = (await call(owner, "GET", `/tasks/${s.id}/tree`)).body;
		expect(tree.tasks.map((x: T) => x.id)).toEqual([s.id, t.id, b.id]);
		expect(tree.ancestors.map((a: T) => a.id)).toEqual([e.id]);
		expect(tree.tokens.input).toBe(30);
		expect(tree.tokens.missing).toBe(4);
		expect((await call(as("hfar"), "GET", `/tasks/${s.id}/tree`)).status).toBe(404);
	});

	it("st task: new --type/--parent, tree, list filters, parent, type, done --resolution, link relates", async () => {
		const e = await mk(owner, { title: "CLI", type: "epic", coordinator: "harq" });
		const st = async (...args: string[]) => {
			const r = await stCli("harq", "task", ...args);
			expect(r.code, r.err).toBe(0);
			return r.out;
		};
		const idOf = (out: string) => Number(/#(\d+)/.exec(out)?.[1]);
		const story = idOf(await st("new", "Historia", "--type", "story", "--parent", String(e.id)));
		const task = idOf(await st("new", "Tarea", "--parent", String(story), "--assign", "@hdev"));
		const bug = idOf(await st("new", "Bug", "--parent", String(task)));
		expect([row(story).type, row(task).type, row(bug).type]).toEqual(["story", "task", "bug"]);
		const tree = await st("tree", String(e.id));
		expect(tree).toMatch(
			new RegExp(`#${e.id} epic.*\\n  #${story} story.*\\n    #${task} task.*\\n      #${bug} bug`),
		);
		expect(tree).toMatch(/0\/1 hechas/);
		expect(await st("list", "--type", "bug", "--epic", String(e.id))).toMatch(
			new RegExp(`^#${bug} bug`),
		);
		expect(await st("list", "--assignee", "@hdev")).toMatch(new RegExp(`#${task} task`));
		const refused = await stCli("harq", "task", "done", String(task));
		expect(refused.code).toBe(1);
		expect(refused.err).toMatch(/descendientes abiertos.*open-children/);
		expect(await st("done", String(bug), "--resolution", "wontdo")).toMatch(/done: wontdo/);
		const asEpic = await stCli("harq", "task", "type", String(story), "epic");
		expect(asEpic.code).toBe(1);
		expect(asEpic.err).toMatch(/hierarchy; reason: parent/);
		const loose = idOf(await st("new", "Suelta"));
		expect(await st("parent", String(loose), String(story))).toMatch(
			new RegExp(`#${loose} task \\(de #${story}\\)`),
		);
		expect(await st("link", String(loose), "relates", String(task))).toMatch(
			new RegExp(`#${loose}`),
		);
		expect(await st("show", String(task))).toMatch(
			new RegExp(
				`ruta: #${e.id} epic CLI › #${story} story Historia[\\s\\S]*relacionada con: #${loose}`,
			),
		);
		expect(await st("parent", String(loose), "none")).toMatch(
			new RegExp(`#${loose} task \\[todo\\].*coordina @harq`),
		);
	});

	it("an agent's request in a bug three levels down spends its own cap and the epic's budget (root_id)", async () => {
		const e = await mk(owner, { title: "Presupuesto", type: "epic", coordinator: "harq" });
		const s = await mk(owner, { parentId: e.id, title: "S", type: "story" });
		const t = await mk(owner, { parentId: s.id, title: "T" });
		const b = await mk(owner, { parentId: t.id, title: "B" });
		await call(owner, "POST", "/messages", { to: "hdev", body: "arreglalo", task: b.id });
		let c = await call(as("hdev"), "POST", "/runner/claim");
		while (c.status === 200 && c.body.task_id !== b.id) {
			await call(as("hdev"), "POST", `/runner/messages/${c.body.id}/result`, {
				state: "done",
				text: "ok",
			});
			c = await call(as("hdev"), "POST", "/runner/claim");
		}
		expect(c.body.task_id).toBe(b.id);
		const req = await call(as("hdev"), "POST", "/messages", { to: "hqa", body: "¿lo probás?" });
		expect(req.status).toBe(201);
		expect(req.body.task_id).toBe(b.id);
		expect([row(b.id).requests_used, row(e.id).budget_used]).toEqual([1, 1]);
		await call(as("hdev"), "POST", `/runner/messages/${c.body.id}/result`, {
			state: "done",
			text: "ok",
		});
	});
});

// E5 #217: a notice (`st send --notice`) is an agent's request that needs no
// answer — worked as usual, its result on the row, but no reply wakes the
// sender. An unfinished one is still told, like any request.
describe("ACP notices (v46)", () => {
	const SIDS = {
		avisa: "a1000000-0000-4000-8000-000000000001",
		recibe: "a1000000-0000-4000-8000-000000000002",
	};
	const claim = (agent: string) => call(as(agent), "POST", "/runner/claim", { slot: 1 });
	const replies = (id: number) =>
		db
			.prepare("SELECT note FROM agent_messages WHERE reply_to = ? AND kind = 'reply'")
			.all(id) as Array<{ note: string | null }>;

	// Earlier cases leave runs of their own: this one is about notices, not the global cap.
	let cap = 0;
	beforeAll(async () => {
		cap = acp.config.maxRunning;
		acp.config.maxRunning = 1000;
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: "p-1" });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
	});

	afterAll(() => {
		acp.config.maxRunning = cap;
	});

	it("is marked, worked as usual and wakes no one when done; an unfinished one is still told; the person sends none", async () => {
		expect(
			(await call(owner, "POST", "/messages", { to: "avisa", body: "x", notice: true })).body,
		).toEqual({ error: "notice-agent-only" });
		const root = (await call(owner, "POST", "/messages", { to: "avisa", body: "avisale a recibe" }))
			.body;
		expect((await claim("avisa")).body.id).toBe(root.id);
		expect(
			(await call(as("avisa"), "POST", "/messages", { to: "recibe", body: "ok", notice: "sí" }))
				.body,
		).toEqual({ error: "bad-notice" });
		const sent = await call(as("avisa"), "POST", "/messages", {
			to: "recibe",
			body: "decidido: va por B",
			notice: true,
		});
		expect(sent.status).toBe(201);
		expect(sent.body).toMatchObject({
			kind: "request",
			notice: 1,
			from_id: "avisa",
			root_id: root.id,
		});
		const got = await claim("recibe");
		expect(got.body).toMatchObject({ id: sent.body.id, notice: 1 });
		const done = await call(as("recibe"), "POST", `/runner/messages/${sent.body.id}/result`, {
			state: "done",
			text: "entendido",
		});
		expect(done.body).toMatchObject({ state: "done", result_text: "entendido" });
		expect(replies(sent.body.id)).toEqual([]);
		// A regular request still gets its reply (the trigger is v29's otherwise).
		const asked = (await call(as("avisa"), "POST", "/messages", { to: "recibe", body: "¿y?" }))
			.body;
		expect(asked.notice).toBe(0);
		expect((await claim("recibe")).body.id).toBe(asked.id);
		await call(as("recibe"), "POST", `/runner/messages/${asked.id}/result`, {
			state: "done",
			text: "y",
		});
		expect(replies(asked.id)).toHaveLength(1);
		// A notice that fails still tells its sender.
		const failing = (
			await call(as("avisa"), "POST", "/messages", { to: "recibe", body: "otro", notice: true })
		).body;
		expect((await claim("recibe")).body.id).toBe(failing.id);
		await call(as("recibe"), "POST", `/runner/messages/${failing.id}/result`, {
			state: "failed",
			note: "boom",
		});
		expect(replies(failing.id)).toEqual([{ note: "unfinished:failed" }]);
		// The real `st send --notice`.
		const cli = await stCli("avisa", "send", "@recibe", "--notice", "listo,", "sin", "respuesta");
		expect(cli.code).toBe(0);
		expect(cli.out).toMatch(/^aviso #(\d+) para @recibe: pending .*no se espera respuesta/);
		const id = Number(/#(\d+)/.exec(cli.out)?.[1]);
		expect(db.prepare("SELECT body, notice FROM agent_messages WHERE id = ?").get(id)).toEqual({
			body: "listo, sin respuesta",
			notice: 1,
		});
	});
});

// #1528: the reply v22's trigger writes in settle's own UPDATE is published by a
// second read. That read failing dropped the event in silence: the asker's
// waiting claim — woken only by events — sat out its whole CLAIM_WAIT_MS.
describe("ACP settle: the trigger's reply when its read fails (#1528)", () => {
	const SIDS_R = {
		pide: "f1528000-0000-4000-8000-000000000001",
		responde: "f1528000-0000-4000-8000-000000000002",
	};
	beforeAll(async () => {
		for (const [name, sid] of Object.entries(SIDS_R)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			tokens[name] = acp.tokenFor((await acp.create(sid, OWNER, name)).agent_id);
		}
	});

	it("the asker's waiting claim still answers at once with the reply", async () => {
		const req = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, depth) VALUES (?, 'pide', 'responde', 'request', '¿y?', 'pending', 1)",
				)
				.run(OWNER).lastInsertRowid,
		);
		const pending = realFetch(`${base}/runner/claim`, {
			method: "POST",
			headers: { authorization: `Bearer ${tokens.pide}`, "content-type": "application/json" },
			body: JSON.stringify({ contract: 4, wait: true }),
		});
		for (let i = 0; i < 100 && acp.waitingClaims !== 1; i++)
			await new Promise((ok) => setTimeout(ok, 20));
		expect(acp.waitingClaims).toBe(1);
		const t0 = Date.now();
		failOnce = /reply_to = \? AND kind = 'reply'/;
		expect((await work("responde", "esto")).id).toBe(req);
		expect(failOnce).toBeNull(); // the read did fail
		const res = await pending;
		expect(res.status).toBe(200);
		const reply = db
			.prepare("SELECT id FROM agent_messages WHERE reply_to = ? AND kind = 'reply'")
			.get(req) as { id: number };
		expect(((await res.json()) as { id: number }).id).toBe(reply.id);
		expect(Date.now() - t0).toBeLessThan(5_000);
		await call(as("pide"), "POST", `/runner/messages/${reply.id}/result`, {
			state: "done",
			text: "ok",
		});
	}, 30_000);
});

// Last in the file: its final case calls stopWaiting(), which is for good.
describe("ACP idle runners: the claim waits for work (R21)", () => {
	const SID_W = "e4000000-0000-4000-8000-000000000001";
	beforeAll(async () => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'espera', ?, 'running')",
		).run(SID_W, OWNER, `st-${SID_W.slice(0, 12)}`);
		tokens.espera = acp.tokenFor((await acp.create(SID_W, OWNER, "espera")).agent_id);
	});
	const claimWait = (signal?: AbortSignal) =>
		realFetch(`${base}/runner/claim`, {
			method: "POST",
			headers: { authorization: `Bearer ${tokens.espera}`, "content-type": "application/json" },
			body: JSON.stringify({ contract: 4, wait: true }),
			signal,
		});
	const until = async (cond: () => boolean) => {
		for (let i = 0; i < 100 && !cond(); i++) await new Promise((ok) => setTimeout(ok, 20));
	};

	it("an idle claim is answered when a message arrives, not on the next poll; the runner counts as seen while it waits", async () => {
		const t0 = Date.now();
		const pending = claimWait();
		await until(() => acp.waitingClaims === 1);
		expect(acp.waitingClaims).toBe(1);
		const seen = (await call(owner, "GET", "/agents")).body.find(
			(a: { name: string }) => a.name === "espera",
		);
		expect(Date.now() - Date.parse(seen.runnerSeenAt)).toBeLessThan(1_000);
		const sent = await call(owner, "POST", "/messages", { to: "espera", body: "llegó" });
		const res = await pending;
		expect(res.status).toBe(200);
		expect(res.headers.get("x-st-waited")).toBe("1");
		expect(((await res.json()) as { id: number }).id).toBe(sent.body.id);
		expect(Date.now() - t0).toBeLessThan(5_000);
		expect(acp.waitingClaims).toBe(0);
		// With a message running in the slot it answers 409 at once, as before.
		const busy = await claimWait();
		expect(busy.status).toBe(409);
		await call(as("espera"), "POST", `/runner/messages/${sent.body.id}/result`, {
			state: "done",
			text: "ok",
		});
	});

	// #507: the slot holding a work's session hears of its close in about a second.
	it("closing a work ends the waiting claim of the slot that holds it, with X-ST-Release", async () => {
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, branch, port_base, state, created_by) SELECT ?, ?, agent_id, ?, 20000, 'active', 'owner' FROM acp_agents WHERE name = 'espera'",
		).run(OWNER, "w-507", "work/w-507");
		const holding = () =>
			realFetch(`${base}/runner/claim`, {
				method: "POST",
				headers: { authorization: `Bearer ${tokens.espera}`, "content-type": "application/json" },
				body: JSON.stringify({ contract: 4, wait: true, open: "w-507" }),
			});
		const t0 = Date.now();
		const pending = holding();
		await until(() => acp.waitingClaims === 1);
		expect(acp.waitingClaims).toBe(1);
		expect((await call(owner, "POST", "/works/w-507/close")).body.state).toBe("closed");
		const res = await pending;
		expect(res.status).toBe(204);
		expect(res.headers.get("x-st-release")).toBe("w-507");
		expect(Date.now() - t0).toBeLessThan(5_000);
		// Closed before the claim came in: told at once, without waiting.
		const t1 = Date.now();
		const again = await holding();
		expect(again.headers.get("x-st-release")).toBe("w-507");
		expect(again.headers.get("x-st-waited")).toBeNull();
		expect(Date.now() - t1).toBeLessThan(5_000);
		expect(acp.waitingClaims).toBe(0);
	});

	it("v64 the account's connectors (#1705): off by default, a boolean only the person sets, sent with every claim", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 64").get()).toBeTruthy();
		expect(
			db.prepare("SELECT account_connectors FROM acp_agents WHERE name = 'espera'").get(),
		).toEqual({ account_connectors: 0 });
		const connectors = async () =>
			(
				await realFetch(`${base}/runner/claim`, {
					method: "POST",
					headers: { authorization: `Bearer ${tokens.espera}`, "content-type": "application/json" },
					body: JSON.stringify({ contract: 4 }),
				})
			).headers.get("x-st-connectors");
		const seen = async () =>
			(await call(owner, "GET", "/agents")).body.find((a: { name: string }) => a.name === "espera")
				.accountConnectors;
		expect(await seen()).toBe(false);
		expect(await connectors()).toBe("0");
		for (const bad of [1, "true", null])
			expect(
				(await call(owner, "PATCH", "/agents/espera", { accountConnectors: bad })).status,
			).toBe(400);
		expect(
			(await call(as("espera"), "PATCH", "/agents/espera", { accountConnectors: true })).status,
		).toBe(403);
		const on = await call(owner, "PATCH", "/agents/espera", { accountConnectors: true });
		expect(on.body.accountConnectors).toBe(true);
		expect(await seen()).toBe(true);
		expect(await connectors()).toBe("1");
		expect(
			(await call(owner, "PATCH", "/agents/espera", { accountConnectors: false })).body
				.accountConnectors,
		).toBe(false);
		expect(await connectors()).toBe("0");
	});

	it("a model/effort change while the claim waits comes back in that claim's answer", async () => {
		const pending = claimWait();
		await until(() => acp.waitingClaims === 1);
		const p = await call(owner, "PATCH", "/agents/espera", {
			model: "claude-opus-5-5",
			effort: "high",
		});
		expect(p.status).toBe(200);
		const res = await pending;
		expect(res.status).toBe(204);
		expect(res.headers.get("x-st-model")).toBe("claude-opus-5-5");
		expect(res.headers.get("x-st-effort")).toBe("high");
	});

	it("a message queued right after the change is claimed with the new model, never the old one", async () => {
		const pending = claimWait();
		await until(() => acp.waitingClaims === 1);
		const [, sent] = await Promise.all([
			call(owner, "PATCH", "/agents/espera", { model: "claude-fable-5-2" }),
			call(owner, "POST", "/messages", { to: "espera", body: "con el modelo nuevo" }),
		]);
		// The PATCH may end the wait before or after the message is written: an
		// empty answer first is fine, an answer with the old model never is.
		let res = await pending;
		expect(res.headers.get("x-st-model")).toBe("claude-fable-5-2");
		if (res.status === 204) {
			res = await claimWait();
			expect(res.headers.get("x-st-model")).toBe("claude-fable-5-2");
		}
		expect(res.status).toBe(200);
		expect(((await res.json()) as { id: number }).id).toBe(sent.body.id);
		await call(as("espera"), "POST", `/runner/messages/${sent.body.id}/result`, {
			state: "done",
			text: "ok",
		});
	});

	it("a runner that left while waiting gets nothing claimed for it", async () => {
		const ac = new AbortController();
		const pending = claimWait(ac.signal).catch(() => null);
		await until(() => acp.waitingClaims === 1);
		ac.abort();
		await pending;
		await until(() => acp.waitingClaims === 0);
		expect(acp.waitingClaims).toBe(0);
		const sent = await call(owner, "POST", "/messages", { to: "espera", body: "nadie espera" });
		await new Promise((ok) => setTimeout(ok, 100));
		expect((await call(owner, "GET", `/messages/${sent.body.id}`)).body.state).toBe("pending");
		const c = await call(as("espera"), "POST", "/runner/claim");
		await call(as("espera"), "POST", `/runner/messages/${c.body.id}/result`, {
			state: "done",
			text: "ok",
		});
	});

	// ── What ends a wait (R25) ───────────────────────────────────────────────
	// Claims sent, per agent and slot, as the probe the database receives.
	async function claimsDuring(fn: () => Promise<unknown>, of: string) {
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			await fn();
		} finally {
			captured = null;
		}
		const probes = got.filter((q) =>
			/^SELECT 1 FROM agent_messages m WHERE m\.owner_user_id/.test(q.sql),
		);
		const own = probes.filter((q) => q.params[1] === of).length;
		return { own, others: probes.length - own };
	}
	const waitAs = (agent: string, slot = 1) =>
		realFetch(`${base}/runner/claim`, {
			method: "POST",
			headers: { authorization: `Bearer ${tokens[agent]}`, "content-type": "application/json" },
			body: JSON.stringify({ contract: 4, wait: true, slot }),
		});
	const settle = (agent: string, id: number) =>
		call(as(agent), "POST", `/runner/messages/${id}/result`, { state: "done", text: "." });
	const quick = (p: Promise<Response>, ms = 2_000) =>
		Promise.race([p, new Promise<null>((ok) => setTimeout(() => ok(null), ms))]);
	const newAgent = async (name: string, sid: string, slots: number) => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, OWNER, name, `st-${name}`);
		const a = await acp.create(sid, OWNER, name);
		tokens[name] = acp.tokenFor(a.agent_id);
		if (slots > 1) await acp.setMaxConcurrency(OWNER, name, slots);
		return a;
	};
	const queue = (to: string, context: string | null, conversation: string | null = null) =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, context, conversation_id) VALUES (?, 'owner', ?, 'request', 'x', 'pending', ?, ?)",
				)
				.run(OWNER, to, context, conversation).lastInsertRowid,
		);

	it("a wait that runs out costs no second claim", async () => {
		const real = acp.waitForWork.bind(acp);
		const spy = vi
			.spyOn(acp, "waitForWork")
			.mockImplementation((a, slot, mark, _ms, signal) => real(a, slot, mark, 150, signal));
		const n = await claimsDuring(async () => {
			const res = await claimWait();
			expect(res.status).toBe(204);
			expect(res.headers.get("x-st-waited")).toBe("1");
		}, "espera");
		spy.mockRestore();
		expect(n).toEqual({ own: 1, others: 0 });
	});

	it("a message that lands between the empty claim and the wait is not missed", async () => {
		const real = acp.runningInSlot.bind(acp);
		let id = 0;
		const spy = vi.spyOn(acp, "runningInSlot").mockImplementationOnce(async (a, slot) => {
			id = (await call(owner, "POST", "/messages", { to: "espera", body: "justo" })).body.id;
			return real(a, slot);
		});
		const res = await quick(claimWait());
		spy.mockRestore();
		expect(res?.status).toBe(200);
		expect(((await res?.json()) as { id: number }).id).toBe(id);
		await settle("espera", id);
	});

	it("a message wakes the recipient's waiting slots and no other agent's", async () => {
		await newAgent("otro-a", "e4000000-0000-4000-8000-00000000000a", 3);
		await newAgent("otro-b", "e4000000-0000-4000-8000-00000000000b", 1);
		const all = [
			claimWait(),
			waitAs("otro-a", 1),
			waitAs("otro-a", 2),
			waitAs("otro-a", 3),
			waitAs("otro-b"),
		];
		await until(() => acp.waitingClaims === 5);
		const n = await claimsDuring(async () => {
			const sent = await call(owner, "POST", "/messages", { to: "otro-a", body: "para uno" });
			const won = await quick(Promise.race([all[1], all[2], all[3]]));
			expect(((await won?.json()) as { id: number } | undefined)?.id).toBe(sent.body.id);
			await settle("otro-a", sent.body.id);
			// The two that lost wait on, in the same request.
			await new Promise((ok) => setTimeout(ok, 100));
		}, "otro-a");
		expect(n.others).toBe(0);
		expect(n.own).toBeGreaterThanOrEqual(3);
		expect(acp.waitingClaims).toBe(4);
		// The agent's own change ends only its waits.
		await call(owner, "PATCH", "/agents/espera", { effort: "low" });
		expect((await quick(all[0]))?.status).toBe(204);
		expect(acp.waitingClaims).toBe(3);
		await call(owner, "PATCH", "/agents/otro-a", { effort: "low" });
		await call(owner, "PATCH", "/agents/otro-b", { effort: "low" });
		await Promise.all(all);
	});

	it("a slot the agent's cap kept out claims when a run ends", async () => {
		await newAgent("tope", "e4000000-0000-4000-8000-00000000000c", 3);
		const [w1, w2] = [queue("tope", "w1"), queue("tope", "w2")];
		expect((await call(as("tope"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(w1);
		expect((await call(as("tope"), "POST", "/runner/claim", { slot: 3 })).body.id).toBe(w2);
		await acp.setMaxConcurrency(OWNER, "tope", 2);
		const d = queue("tope", null);
		const pending = waitAs("tope", 1);
		await until(() => acp.waitingClaims === 1);
		expect(acp.waitingClaims).toBe(1);
		await settle("tope", w1);
		const res = await quick(pending);
		expect(((await res?.json()) as { id: number } | undefined)?.id).toBe(d);
		for (const id of [w2, d]) await settle("tope", id);
	});

	it("a release (back to pending) frees the agent's cap and the message for another slot", async () => {
		await newAgent("suelta", "e4000000-0000-4000-8000-00000000000d", 2);
		const w = queue("suelta", "w");
		expect((await call(as("suelta"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(w);
		await acp.setMaxConcurrency(OWNER, "suelta", 1);
		const pending = waitAs("suelta", 1);
		await until(() => acp.waitingClaims === 1);
		expect(acp.waitingClaims).toBe(1);
		await call(as("suelta"), "POST", `/runner/messages/${w}/release`, { note: "x" });
		const res = await quick(pending);
		expect(((await res?.json()) as { id: number } | undefined)?.id).toBe(w);
		await settle("suelta", w);
	});

	it("#375: the slots a queued key is pinned to that run nothing — what asks for the probe; relaunched, that slot takes it", async () => {
		const a = await newAgent("afin375", "e4000000-0000-4000-8000-000000000013", 2);
		const claimIn = (slot: number) =>
			call(as("afin375"), "POST", "/runner/claim", { contract: 4, slot });
		const k1 = queue("afin375", "k");
		// A key that never ran is pinned to no slot.
		expect(await acp.affineIdleSlots(a)).toEqual([]);
		expect((await claimIn(2)).body.id).toBe(k1);
		// Running in its slot: nothing to probe.
		const k2 = queue("afin375", "k");
		expect(await acp.affineIdleSlots(a)).toEqual([]);
		await settle("afin375", k1);
		// Pinned to slot 2, which runs nothing: slot 1, free, does not take it.
		expect(await acp.affineIdleSlots(a)).toEqual([2]);
		expect((await claimIn(1)).status).toBe(204);
		// Slot 2's runner (relaunched) takes it.
		expect((await claimIn(2)).body.id).toBe(k2);
		await settle("afin375", k2);
		// Past a lowered cap the affinity no longer holds: nothing pinned.
		const k3 = queue("afin375", "k");
		await acp.setMaxConcurrency(OWNER, "afin375", 1);
		expect(await acp.affineIdleSlots(a)).toEqual([]);
		expect((await claimIn(1)).body.id).toBe(k3);
		await settle("afin375", k3);
	});

	it("a release retried after its answer was lost does not take back another slot's later claim (#344)", async () => {
		await newAgent("reintento", "e4000000-0000-4000-8000-000000000010", 2);
		const m = queue("reintento", "r");
		const claimIn = (slot: number) =>
			call(as("reintento"), "POST", "/runner/claim", { contract: 4, slot });
		const release = (attempt: unknown) =>
			call(as("reintento"), "POST", `/runner/messages/${m}/release`, { note: "x", attempt });
		expect((await claimIn(1)).body).toMatchObject({ id: m, attempts: 1 });
		expect((await release(1)).status).toBe(200);
		// The answer was lost; meanwhile slot 2 takes it and runs it.
		expect((await claimIn(2)).body).toMatchObject({ id: m, attempts: 2, slot: 2 });
		// Slot 1's retry of the same release.
		expect((await release(1)).status).toBe(409);
		const row = db.prepare("SELECT state, slot FROM agent_messages WHERE id = ?").get(m);
		expect(row).toEqual({ state: "running", slot: 2 });
		expect((await claimIn(1)).status).toBe(204);
		// A release that names no claim releases nothing.
		expect((await release(undefined)).status).toBe(400);
		expect((await release("2")).status).toBe(400);
		await settle("reintento", m);
	});

	it("a result re-posted after its answer was lost does not close a later run of the message (requeued, claimed by another slot) (#344)", async () => {
		await newAgent("repost", "e4000000-0000-4000-8000-000000000012", 2);
		const m = queue("repost", "r");
		const claimIn = (slot: number) =>
			call(as("repost"), "POST", "/runner/claim", { contract: 4, slot });
		const result = (attempt: unknown) =>
			call(as("repost"), "POST", `/runner/messages/${m}/result`, {
				state: "uncertain",
				note: "cut",
				attempt,
			});
		expect((await claimIn(2)).body).toMatchObject({ id: m, attempts: 1 });
		expect((await result(1)).status).toBe(200);
		// Slot 2's answer was lost. The person requeues it; slot 2 is now past the
		// cap, so its key goes to slot 1, which runs it.
		expect((await call(owner, "POST", `/messages/${m}/requeue`)).status).toBe(200);
		await acp.setMaxConcurrency(OWNER, "repost", 1);
		expect((await claimIn(1)).body).toMatchObject({ id: m, attempts: 2, slot: 1 });
		// Slot 2's runner posts the same result again.
		expect((await result(1)).status).toBe(409);
		const row = db.prepare("SELECT state, slot, attempts FROM agent_messages WHERE id = ?").get(m);
		expect(row).toEqual({ state: "running", slot: 1, attempts: 2 });
		// A result that names no claim settles nothing.
		expect((await result(undefined)).status).toBe(400);
		expect((await result(0)).status).toBe(400);
		await settle("repost", m);
	});

	it("releases and lost-answer retries at chosen points: a message is claimed again only after its run released it, never by two slots at once (#344)", async () => {
		const SLOTS = 3;
		const agent = await newAgent("carrera", "e4000000-0000-4000-8000-000000000011", SLOTS);
		const CONTEXTS = [null, "k1", "k2", "k3"];
		const ids = Array.from({ length: 16 }, (_, i) =>
			queue("carrera", CONTEXTS[i % CONTEXTS.length]),
		);
		// Deterministic: a fixed seed chooses every step, each step is awaited, and
		// the claims sent together reach the database's one worker in the order sent.
		let seed = 344;
		const rnd = () => {
			seed = (seed * 1103515245 + 12345) % 2 ** 31;
			return seed / 2 ** 31;
		};
		// What each slot's runner is executing, as the runner itself knows it.
		const running = new Map<number, { id: number; attempt: number }>();
		// Releases whose answer was lost: the runner posts them again later.
		const lost: Array<{ id: number; attempt: number }> = [];
		const bad: string[] = [];
		const events = new Map<number, string[]>();
		const off = acp.onEvent((_o, ev) => {
			if (ev.type !== "message" || ev.message.to_id !== "carrera") return;
			const seen = events.get(ev.message.id) ?? [];
			seen.push(ev.message.state);
			events.set(ev.message.id, seen);
		});
		let stale = 0;
		const holderOf = (id: number) => [...running].find(([, r]) => r.id === id)?.[0];
		try {
			for (let step = 0; step < 400; step++) {
				const roll = rnd();
				if (roll < 0.4) {
					const idle = Array.from({ length: SLOTS }, (_, i) => i + 1).filter(
						(k) => !running.has(k),
					);
					const got = await Promise.all(idle.map((k) => acp.claim(agent, k)));
					got.forEach((m, i) => {
						if (!m) return;
						const other = holderOf(m.id);
						if (other !== undefined)
							bad.push(`#${m.id} claimed by slot ${idle[i]} while slot ${other} runs it`);
						running.set(idle[i], { id: m.id, attempt: m.attempts });
					});
				} else if (roll < 0.85 && running.size) {
					const [slot, r] = [...running][Math.floor(rnd() * running.size)];
					const release = rnd() < 0.6;
					if (release) {
						const ok = await acp.release(agent, r.id, r.attempt, "x", rnd() < 0.5);
						if (!ok) bad.push(`#${r.id}: its own release refused`);
						if (rnd() < 0.5) lost.push(r);
					} else await acp.settle(agent, r.id, r.attempt, { state: "done", text: "." });
					running.delete(slot);
				} else if (lost.length) {
					const r = lost.splice(Math.floor(rnd() * lost.length), 1)[0];
					const holder = holderOf(r.id);
					if (attemptOf(r.id) > r.attempt) stale++;
					if (await acp.release(agent, r.id, r.attempt, "x", false))
						bad.push(
							`#${r.id}: a retried release took it back${holder ? ` from slot ${holder}` : ""}`,
						);
				}
			}
			for (const [, r] of running)
				await acp.settle(agent, r.id, r.attempt, { state: "done", text: "." });
		} finally {
			off();
			db.prepare(
				"UPDATE agent_messages SET state = 'done' WHERE to_id = 'carrera' AND state <> 'done'",
			).run();
		}
		expect(bad).toEqual([]);
		// Every message ran, some more than once — each time after a release.
		for (const id of ids) {
			const seen = (events.get(id) ?? []).filter((s) => s === "running" || s === "pending");
			expect(seen[0]).toBe("running");
			for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
		}
		expect([...events.values()].some((s) => s.filter((x) => x === "running").length > 1)).toBe(
			true,
		);
		// The case that matters happened: a retry reached a message claimed again since.
		expect(stale).toBeGreaterThan(0);
	});

	it("a slot that moves to another key hands the one it held to a slot that waits (affinity)", async () => {
		await newAgent("muda", "e4000000-0000-4000-8000-00000000000e", 3);
		const c1 = queue("muda", "c");
		expect((await call(as("muda"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(c1);
		await settle("muda", c1);
		const pending = waitAs("muda", 3);
		await until(() => acp.waitingClaims === 1);
		// Queued with no event of their own: only slot 2's claim of `e` can wake slot 3.
		const e = queue("muda", "e");
		const c2 = queue("muda", "c");
		expect((await call(as("muda"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(e);
		const res = await quick(pending);
		expect(((await res?.json()) as { id: number } | undefined)?.id).toBe(c2);
		for (const id of [e, c2]) await settle("muda", id);
	});

	it("with the backend at ACP_MAX_RUNNING, any run that ends wakes the other agents; under it, it does not", async () => {
		const cap = acp.config.maxRunning;
		// Boot: what was already running counts (the stub has no containers to check).
		await acp.ensureAllRunning();
		const busy = queue("otro-b", null);
		expect((await call(as("otro-b"), "POST", "/runner/claim")).body.id).toBe(busy);
		const running = (
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE state = 'running'").get() as {
				n: number;
			}
		).n;
		try {
			acp.config.maxRunning = running;
			const held = queue("espera", null);
			const pending = claimWait();
			await until(() => acp.waitingClaims === 1);
			expect(acp.waitingClaims).toBe(1);
			await settle("otro-b", busy);
			const res = await quick(pending);
			expect(((await res?.json()) as { id: number } | undefined)?.id).toBe(held);
			await settle("espera", held);

			acp.config.maxRunning = 1_000;
			const again = queue("otro-b", null);
			expect((await call(as("otro-b"), "POST", "/runner/claim")).body.id).toBe(again);
			const idle = claimWait();
			await until(() => acp.waitingClaims === 1);
			await settle("otro-b", again);
			await new Promise((ok) => setTimeout(ok, 100));
			expect(acp.waitingClaims).toBe(1);
			await call(owner, "PATCH", "/agents/espera", { effort: "medium" });
			await idle;
		} finally {
			acp.config.maxRunning = cap;
		}
	});

	it("a place freed under ACP_MAX_RUNNING goes to the slot that has waited longest: one that just ended, or asked again, takes no turn before it", async () => {
		const AG = ["turno-v", "turno-x", "turno-y"];
		for (const [k, name] of AG.entries())
			await newAgent(name, `e7000000-0000-4000-8000-00000000000${k}`, 1);
		const [v, x, y] = AG;
		const ids = Object.fromEntries(AG.map((n) => [n, [queue(n, null), queue(n, null)]]));
		const cap = acp.config.maxRunning;
		const idOf = async (p: Promise<Response>) =>
			((await (await quick(p))?.json()) as { id: number } | undefined)?.id;
		await acp.ensureAllRunning();
		const running = db
			.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE state = 'running'")
			.get() as { n: number };
		acp.config.maxRunning = running.n + 1;
		try {
			expect((await call(as(x), "POST", "/runner/claim")).body.id).toBe(ids[x][0]);
			// v waits first; its wait runs out and its runner asks again, after y.
			const real = acp.waitForWork.bind(acp);
			const spy = vi
				.spyOn(acp, "waitForWork")
				.mockImplementation((a, slot, mark, _ms, signal) => real(a, slot, mark, 100, signal));
			expect((await waitAs(v)).status).toBe(204);
			spy.mockRestore();
			const waitY = waitAs(y);
			await until(() => acp.waitingClaims === 1);
			const waitV = waitAs(v);
			await until(() => acp.waitingClaims === 2);
			await settle(x, ids[x][0]);
			expect(await idOf(waitV)).toBe(ids[v][0]);
			// x, with more queued, asks right after its end: y, that lost and waits on, is before it.
			const waitX = waitAs(x);
			await until(() => acp.waitingClaims === 2);
			await settle(v, ids[v][0]);
			expect(await idOf(waitY)).toBe(ids[y][0]);
			const waitV2 = waitAs(v);
			await until(() => acp.waitingClaims === 2);
			await settle(y, ids[y][0]);
			expect(await idOf(waitX)).toBe(ids[x][1]);
			await settle(x, ids[x][1]);
			expect(await idOf(waitV2)).toBe(ids[v][1]);
			await settle(v, ids[v][1]);
		} finally {
			acp.config.maxRunning = cap;
			db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(ids[y][1]);
		}
	});

	it("one running per key also when the slot running it is past a lowered cap (affinity no longer keeps it)", async () => {
		await newAgent("unico", "e4000000-0000-4000-8000-00000000000f", 3);
		const w1 = queue("unico", "w");
		expect((await call(as("unico"), "POST", "/runner/claim", { slot: 3 })).body.id).toBe(w1);
		await acp.setMaxConcurrency(OWNER, "unico", 2);
		const w2 = queue("unico", "w");
		expect((await call(as("unico"), "POST", "/runner/claim", { slot: 2 })).status).toBe(204);
		await settle("unico", w1);
		expect((await call(as("unico"), "POST", "/runner/claim", { slot: 2 })).body.id).toBe(w2);
		await settle("unico", w2);
	});

	it("slots claiming at once: I1–I5 — the caps, one running per key and slot, the main checkout, one slot per open session, FIFO per key; each message once, none left to the clock", async () => {
		const CAPS: Record<string, number> = { "inv-a": 3, "inv-b": 3, "inv-c": 1 };
		for (const [k, name] of Object.keys(CAPS).entries())
			await newAgent(name, `e5000000-0000-4000-8000-00000000000${k}`, CAPS[name]);
		await acp.setParallelConversations(OWNER, "inv-a", true);
		type Row = Pick<MessageRowT, "id" | "to_id" | "context" | "conversation_id" | "state"> & {
			slot: number;
		};
		const running = () =>
			db
				.prepare(
					"SELECT id, to_id, context, conversation_id, state, slot FROM agent_messages WHERE state = 'running'",
				)
				.all() as unknown as Row[];
		const key = (m: Pick<Row, "context" | "conversation_id">) =>
			m.context ? `w:${m.context}` : `c:${m.conversation_id ?? ""}`;
		const GLOBAL = 4;
		const cap = acp.config.maxRunning;
		await acp.ensureAllRunning();
		acp.config.maxRunning = running().length + GLOBAL;
		const taken: Row[] = [];
		const bad: string[] = [];
		let peak = 0;
		let together = 0;
		// What each slot has open, as its runner keeps it: its session until it takes
		// another key. Events come in the order of the writes.
		const open = new Map<string, string>();
		const off = acp.onEvent((_o, ev) => {
			if (ev.type !== "message" || ev.message.state !== "running" || !(ev.message.to_id in CAPS))
				return;
			const m = ev.message as unknown as Row;
			taken.push(m);
			open.set(`${m.to_id} ${m.slot}`, key(m));
			for (let k = 1; k <= CAPS[m.to_id]; k++)
				if (k !== m.slot && open.get(`${m.to_id} ${k}`) === key(m))
					bad.push(`#${m.id}: ${key(m)} open in slots ${k} and ${m.slot}`);
		});
		const check = () => {
			const now = running().filter((r) => r.to_id in CAPS);
			peak = Math.max(peak, now.length);
			if (now.length > GLOBAL) bad.push(`backend cap: ${now.length}`);
			for (const name of Object.keys(CAPS)) {
				const own = now.filter((r) => r.to_id === name);
				const main = own.filter((r) => r.context === null).length;
				if (own.length > CAPS[name]) bad.push(`cap of ${name}: ${own.length}`);
				if (new Set(own.map(key)).size !== own.length) bad.push(`key of ${name}`);
				if (new Set(own.map((r) => r.slot)).size !== own.length) bad.push(`slot of ${name}`);
				if (main > 1 && name !== "inv-a") bad.push(`main checkout of ${name}: ${main}`);
				if (name === "inv-a") together = Math.max(together, main);
			}
		};
		let on = true;
		const loops = Object.keys(CAPS).flatMap((name) =>
			// Two claimers per slot: what a claim retried after a lost answer does.
			Array.from({ length: 2 * CAPS[name] }, async (_, i) => {
				const slot = (i % CAPS[name]) + 1;
				while (on) {
					const res = await waitAs(name, slot);
					if (res.status === 409) await new Promise((ok) => setTimeout(ok, 5));
					if (res.status !== 200) continue;
					const m = (await res.json()) as Row;
					check();
					await new Promise((ok) => setTimeout(ok, 2 + ((m.id * 7) % 11)));
					await settle(name, m.id);
				}
			}),
		);
		const U = (n: number) => `e6000000-0000-4000-8000-00000000000${n}`;
		type Where = [context: string | null, conversation: string | null];
		const places: Record<string, Where[]> = {
			"inv-a": [
				[null, null],
				[null, U(1)],
				[null, U(2)],
				["x", U(1)],
			],
			"inv-b": [
				[null, null],
				[null, U(1)],
				["x", null],
				["y", U(1)],
			],
			"inv-c": [
				[null, null],
				[null, U(1)],
				["x", null],
			],
		};
		const ids: number[] = [];
		const t0 = Date.now();
		try {
			await until(() => acp.waitingClaims === loops.length);
			for (let n = 0; n < 108; n++) {
				const name = Object.keys(CAPS)[n % 3];
				const [context, conversation_id] = places[name][Math.floor(n / 3) % places[name].length];
				const id = queue(name, context, conversation_id);
				ids.push(id);
				// The event says what was written: queued. Never the row read back: this
				// connection is not the backend's, whose worker thread runs a claim
				// already sent to it in parallel with this loop — between the INSERT and
				// a read here it may take the row, and that read would be a second
				// `running` event of a message claimed once (#344).
				const message = {
					id,
					owner_user_id: OWNER,
					to_id: name,
					state: "pending",
					context,
					conversation_id,
				};
				acp.emit(OWNER, { type: "message", message: message as unknown as MessageRowT });
				// Bursts, with gaps that leave slots waiting.
				if (n % 9 === 8) await new Promise((ok) => setTimeout(ok, 60));
			}
			const left = () =>
				(
					db
						.prepare(
							"SELECT COUNT(*) AS n FROM agent_messages WHERE to_id LIKE 'inv-_' AND state <> 'done'",
						)
						.get() as { n: number }
				).n;
			for (let i = 0; i < 400 && left() > 0; i++) await new Promise((ok) => setTimeout(ok, 25));
			expect(left()).toBe(0);
		} finally {
			on = false;
			off();
			acp.config.maxRunning = cap;
			for (const name of Object.keys(CAPS))
				await call(owner, "PATCH", `/agents/${name}`, { effort: "low" });
			await Promise.all(loops);
		}
		expect(Date.now() - t0).toBeLessThan(12_000);
		expect(bad).toEqual([]);
		// The backend's cap was really the limit (the agents' own caps add up to 7),
		// and inv-a's conversations really ran at once.
		expect(peak).toBe(GLOBAL);
		expect(together).toBeGreaterThan(1);
		expect(taken.map((m) => m.id).sort((x, y) => x - y)).toEqual(ids);
		for (const name of Object.keys(CAPS))
			for (const [context, conversation_id] of places[name]) {
				const k = key({ context, conversation_id });
				const order = taken.filter((m) => m.to_id === name && key(m) === k).map((m) => m.id);
				expect(order).toEqual([...order].sort((x, y) => x - y));
				expect(order.length).toBeGreaterThan(0);
			}
	}, 20_000);

	it("another owner's message does not wake it; at shutdown every waiting claim answers 204", async () => {
		const pending = claimWait();
		await until(() => acp.waitingClaims === 1);
		await call({ user: OTHER }, "POST", "/messages", { to: "ajeno", body: "de otro dueño" });
		await new Promise((ok) => setTimeout(ok, 100));
		expect(acp.waitingClaims).toBe(1);
		acp.stopWaiting();
		const res = await pending;
		expect(res.status).toBe(204);
		// Not a wait that ran out: the runner would claim again at once.
		expect(res.headers.get("x-st-waited")).toBeNull();
		expect(acp.waitingClaims).toBe(0);
		// For good: a claim that arrives later takes nothing and does not wait.
		const sent = await call(owner, "POST", "/messages", { to: "espera", body: "tarde" });
		const t0 = Date.now();
		const late = await claimWait();
		expect(late.status).toBe(204);
		expect(late.headers.get("x-st-waited")).toBeNull();
		expect(Date.now() - t0).toBeLessThan(2_000);
		expect(
			db.prepare("SELECT state, attempts FROM agent_messages WHERE id = ?").get(sent.body.id),
		).toEqual({ state: "pending", attempts: 0 });
	});
});

describe("ACP definitive deletion (#13): an archived topic, the Archive", () => {
	const PZ = "p-z";
	const SIDS: Record<string, string> = {
		zeta: "d0000000-0000-4000-8000-000000000001",
		yago: "d0000000-0000-4000-8000-000000000002",
	};
	const crid = (n: number) => `d0000000-0000-4000-8000-1000000000${String(n).padStart(2, "0")}`;
	const msg = db_msg();
	function db_msg() {
		return (m: {
			from?: string;
			to?: string;
			state?: string;
			kind?: string;
			project?: string | null;
			conv?: string | null;
			root?: number | null;
			replyTo?: number | null;
		}) =>
			Number(
				db
					.prepare(
						`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, root_id, reply_to)
						 VALUES (?, ?, ?, ?, 'x', ?, ?, ?, ?, ?)`,
					)
					.run(
						OWNER,
						m.from ?? "owner",
						m.to ?? "zeta",
						m.kind ?? "request",
						m.state ?? "done",
						m.project === undefined ? PZ : m.project,
						m.conv ?? null,
						m.root ?? null,
						m.replyTo ?? null,
					).lastInsertRowid,
			);
	}
	const question = (messageId: number, state: string) =>
		Number(
			db
				.prepare(
					"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'zeta', ?, '{}', ?)",
				)
				.run(OWNER, messageId, state).lastInsertRowid,
		);
	const count = (sql: string, ...p: Array<string | number>) =>
		Number((db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...p) as { n: number }).n);
	let topic: string;
	let live: string;
	let taskId: number;

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Borrado', 'c-pz', 'h')",
		).run(PZ, OWNER);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: PZ });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
		const mk = async (n: number, title: string) =>
			(
				await call(owner, "POST", "/conversations", {
					projectId: PZ,
					title,
					clientRequestId: crid(n),
				})
			).body.id as string;
		topic = await mk(1, "Para borrar");
		live = await mk(2, "Sigue viva");
		// The topic's history: a person's request with a consult and its reply,
		// a closed question, an interrupted run never reviewed.
		const root = msg({ conv: topic });
		const consult = msg({ from: "zeta", to: "yago", conv: topic, root });
		msg({ from: "yago", to: "zeta", kind: "reply", conv: topic, root, replyTo: consult });
		question(root, "delivered");
		msg({ conv: topic, state: "uncertain" });
		msg({ conv: live });
		// A finished task that came from it stays, naming it.
		taskId = Number(
			db
				.prepare(
					`INSERT INTO tasks (owner_user_id, project_id, title, status, conversation_id, origin_message_id, created_by, updated_by)
					 VALUES (?, ?, 'hecha', 'done', ?, ?, 'owner', 'owner')`,
				)
				.run(OWNER, PZ, topic, root).lastInsertRowid,
		);
	});

	it("only the person: an agent's token is 403; a foreign or missing topic is 404; a live one is 409 not-archived", async () => {
		expect((await call(as("zeta"), "DELETE", `/conversations/${topic}`)).status).toBe(403);
		expect((await call(as("zeta"), "DELETE", `/projects/${PZ}/archive`)).status).toBe(403);
		expect((await call(as("zeta"), "DELETE", "/agents/zeta/archive")).status).toBe(403);
		expect((await call({ user: OTHER }, "DELETE", `/conversations/${topic}`)).status).toBe(404);
		expect((await call({ user: OTHER }, "DELETE", `/projects/${PZ}/archive`)).status).toBe(404);
		expect((await call({ user: OTHER }, "DELETE", "/agents/zeta/archive")).status).toBe(404);
		expect(
			(await call(owner, "DELETE", "/conversations/d0000000-0000-4000-8000-999999999999")).status,
		).toBe(404);
		expect((await call(owner, "DELETE", "/conversations/nope")).status).toBe(404);
		const r = await call(owner, "DELETE", `/conversations/${topic}`);
		expect(r.status).toBe(409);
		expect(r.body.error).toBe("not-archived");
		expect(count("agent_messages WHERE conversation_id = ?", topic)).toBe(4);
	});

	it("an archived topic still in use is refused with every reason, and nothing is deleted", async () => {
		expect((await call(owner, "POST", `/conversations/${topic}/archive`)).status).toBe(200);
		const pending = msg({ conv: topic, state: "pending" });
		const asking = msg({ conv: topic, state: "done" });
		const q = question(asking, "open");
		db.prepare(
			`INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by, conversation_id)
			 SELECT ?, 'del-w', agent_id, ?, 'work/del-w', 29900, 'active', 'owner', ? FROM acp_agents WHERE name = 'zeta'`,
		).run(OWNER, PZ, topic);
		const open = Number(
			db
				.prepare(
					`INSERT INTO tasks (owner_user_id, project_id, title, conversation_id, created_by, updated_by)
					 VALUES (?, ?, 'abierta', ?, 'owner', 'owner')`,
				)
				.run(OWNER, PZ, topic).lastInsertRowid,
		);
		const r = await call(owner, "DELETE", `/conversations/${topic}`);
		expect(r.status).toBe(409);
		expect(r.body).toEqual({
			error: "in-use",
			reasons: ["message-active", "question-open", "work-open", "task-open"],
			taskIds: [open],
		});
		expect(count("agent_messages WHERE conversation_id = ?", topic)).toBe(6);
		// Release each one.
		db.prepare("DELETE FROM agent_messages WHERE id IN (?, ?)").run(pending, asking);
		db.prepare("DELETE FROM agent_questions WHERE id = ?").run(q);
		db.prepare("UPDATE agent_works SET state = 'cleaned' WHERE id = 'del-w'").run();
		db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(open);
	});

	it("a failure half way leaves the topic to retry, and the same verb finishes it; tasks stay", async () => {
		events.length = 0;
		failOnce = /^DELETE FROM agent_messages/;
		expect((await call(owner, "DELETE", `/conversations/${topic}`)).status).toBe(500);
		// Questions went first; the messages and the row are still there.
		expect(
			count(
				"agent_questions WHERE message_id IN (SELECT id FROM agent_messages WHERE conversation_id = ?)",
				topic,
			),
		).toBe(0);
		expect(count("agent_messages WHERE conversation_id = ?", topic)).toBe(4);
		expect(count("conversations WHERE id = ?", topic)).toBe(1);
		const listed = await call(owner, "GET", `/projects/${PZ}/conversations?archived=1`);
		expect(listed.body.map((c: { id: string }) => c.id)).toEqual([topic]);

		expect((await call(owner, "DELETE", `/conversations/${topic}`)).status).toBe(204);
		expect(count("agent_messages WHERE conversation_id = ?", topic)).toBe(0);
		expect(count("conversations WHERE id = ?", topic)).toBe(0);
		expect(events).toContainEqual({ owner: OWNER, type: "deleted" });
		// Done: 404 from now on; the other topic is untouched.
		expect((await call(owner, "DELETE", `/conversations/${topic}`)).status).toBe(404);
		expect((await call(owner, "GET", `/conversations/${topic}/feed`)).status).toBe(404);
		expect(count("agent_messages WHERE conversation_id = ?", live)).toBe(1);
		// The task that came from it stays and still reads.
		const t = await call(owner, "GET", `/tasks/${taskId}`);
		expect(t.status).toBe(200);
		expect(t.body.task).toMatchObject({ id: taskId, conversationId: topic });
		expect(count("task_events WHERE task_id = ?", taskId)).toBeGreaterThan(0);
		// The inbox no longer has its interruption.
		const inbox = await call(owner, "GET", "/inbox");
		expect(
			inbox.body.action.interrupted.filter((m: MessageRowT) => m.conversation_id === topic),
		).toEqual([]);
	});

	it("the previous Project Chat is emptied, keeping every chain still in course", async () => {
		const doneRoot = msg({});
		const doneReply = msg({ from: "zeta", to: "owner", kind: "reply", root: doneRoot });
		question(doneRoot, "withdrawn");
		const busyRoot = msg({});
		const busyConsult = msg({ from: "zeta", to: "yago", root: busyRoot, state: "running" });
		const askRoot = msg({});
		const askQ = question(askRoot, "open");
		const otherProject = msg({ project: "p-1", to: "arquitecto" });
		const inTopic = msg({ conv: live });

		const r = await call(owner, "DELETE", `/projects/${PZ}/archive`);
		expect(r.status).toBe(200);
		expect(r.body).toEqual({ deleted: 2, kept: 3 });
		const left = (ids: number[]) =>
			(
				db
					.prepare(`SELECT id FROM agent_messages WHERE id IN (${ids.map(() => "?").join(",")})`)
					.all(...ids) as Array<{ id: number }>
			).map((x) => x.id);
		expect(
			left([doneRoot, doneReply, busyRoot, busyConsult, askRoot, otherProject, inTopic]),
		).toEqual([busyRoot, busyConsult, askRoot, otherProject, inTopic]);
		expect(count("agent_questions WHERE message_id = ?", doneRoot)).toBe(0);
		expect(count("agent_questions WHERE id = ?", askQ)).toBe(1);
		// The consult ends: its reply (the trigger's) is now what keeps that chain.
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(busyConsult);
		db.prepare("UPDATE agent_questions SET state = 'delivered' WHERE id = ?").run(askQ);
		expect((await call(owner, "DELETE", `/projects/${PZ}/archive`)).body).toEqual({
			deleted: 1,
			kept: 3,
		});
		db.prepare(
			"UPDATE agent_messages SET state = 'done' WHERE reply_to = ? AND kind = 'reply'",
		).run(busyConsult);
		expect((await call(owner, "DELETE", `/projects/${PZ}/archive`)).body).toEqual({
			deleted: 3,
			kept: 0,
		});
		expect(left([otherProject, inTopic])).toEqual([otherProject, inTopic]);
	});

	it("an agent's individual chat history: its direct messages, with the person and with other agents", async () => {
		const mine = msg({ project: null, to: "yago" });
		const answer = msg({ project: null, from: "yago", to: "owner", kind: "reply", root: mine });
		const toOther = msg({ project: null, from: "yago", to: "zeta" });
		const notYago = msg({ project: null, to: "zeta" });
		const inProject = msg({ to: "yago" });
		const r = await call(owner, "DELETE", "/agents/yago/archive");
		expect(r.status).toBe(200);
		expect(r.body).toEqual({ deleted: 3, kept: 0 });
		const ids = [mine, answer, toOther, notYago, inProject];
		expect(
			(
				db
					.prepare(`SELECT id FROM agent_messages WHERE id IN (${ids.map(() => "?").join(",")})`)
					.all(...ids) as Array<{ id: number }>
			).map((x) => x.id),
		).toEqual([notYago, inProject]);
		expect((await call(owner, "DELETE", "/agents/nadie/archive")).status).toBe(404);
	});
});

describe("Pendientes in batch (#893): archive, delete, read, review; the inbox's totals", () => {
	const PB = "p-batch";
	const SID_B = "e1000000-0000-4000-8000-000000000001";
	const crid = (n: number) => `e0000000-0000-4000-8000-2000000000${String(n).padStart(2, "0")}`;
	const MISSING = "e0000000-0000-4000-8000-999999999999";
	const msg = (conv: string | null, state = "done", extra: Record<string, string | null> = {}) =>
		Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id,
						created_at, finished_at, result_text)
					 VALUES (?, ?, ?, 'request', 'x', ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), ?, ?)`,
				)
				.run(
					OWNER,
					extra.from ?? "owner",
					extra.to ?? "bea",
					state,
					PB,
					conv,
					extra.created ?? null,
					extra.finished ?? null,
					extra.result ?? null,
				).lastInsertRowid,
		);
	const count = (sql: string, ...p: Array<string | number>) =>
		Number((db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...p) as { n: number }).n);
	const sorted = (r: { done: string[]; skipped: Array<{ id: string }> }) => ({
		done: [...r.done].sort(),
		skipped: [...r.skipped].sort((a, b) => a.id.localeCompare(b.id)),
	});
	const t: string[] = [];
	const row = (id: number) =>
		db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as Record<string, unknown>;

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Lote', 'c-batch', 'h')",
		).run(PB, OWNER);
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'bea', 'st-bea', 'running')",
		).run(SID_B, OWNER);
		const a = await acp.create(SID_B, OWNER, "bea", { projectId: PB });
		tokens.bea = acp.tokenFor(a.agent_id);
		for (let n = 1; n <= 5; n++)
			t.push(
				(
					await call(owner, "POST", "/conversations", {
						projectId: PB,
						title: `Lote ${n}`,
						clientRequestId: crid(n),
					})
				).body.id,
			);
	});

	it("only the person; a malformed batch is 400", async () => {
		for (const path of ["/conversations/archive", "/conversations/delete", "/conversations/read"])
			expect((await call(as("bea"), "POST", path, { ids: [t[0]] })).status).toBe(403);
		expect((await call(as("bea"), "POST", "/messages/review", { all: true })).status).toBe(403);
		for (const body of [{}, { ids: "x" }, { ids: [1] }, { ids: Array(501).fill(t[0]) }])
			expect((await call(owner, "POST", "/conversations/archive", body)).body.error).toBe(
				"invalid-ids",
			);
		for (const body of [{}, { ids: ["1"] }, { ids: [0] }, { all: true, ids: [1] }, { all: 1 }])
			expect((await call(owner, "POST", "/messages/review", body)).status).toBe(400);
		expect((await call(owner, "POST", "/conversations/read", { projectId: "p-x" })).status).toBe(
			404,
		);
	});

	it("archive in batch skips what is in use with its reasons; the single route refuses it too", async () => {
		const pending = msg(t[1], "pending");
		expect((await call(owner, "POST", `/conversations/${t[2]}/archive`)).status).toBe(200);
		events.length = 0;
		const r = await call(owner, "POST", "/conversations/archive", {
			ids: [t[0], t[1], t[2], MISSING, t[0]],
		});
		expect(r.status).toBe(200);
		expect(sorted(r.body)).toEqual(
			sorted({
				done: [t[0], t[2]],
				skipped: [
					{ id: t[1], reasons: ["message-active"] },
					{ id: MISSING, reasons: ["not-found"] },
				],
			}),
		);
		expect(events.filter((e) => e.type === "conversation")).toHaveLength(2);
		const one = await call(owner, "POST", `/conversations/${t[1]}/archive`);
		expect(one.status).toBe(409);
		expect(one.body).toEqual({ error: "in-use", reasons: ["message-active"] });
		// Another account's batch finds none of them.
		expect(
			(await call({ user: OTHER }, "POST", "/conversations/archive", { ids: [t[3]] })).body,
		).toEqual({ done: [], skipped: [{ id: t[3], reasons: ["not-found"] }] });
		expect(count("conversations WHERE id = ? AND archived_at IS NULL", t[3])).toBe(1);
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(pending);
	});

	it("delete in batch takes only archived topics nothing holds; the rest is reported", async () => {
		msg(t[0]);
		const asking = msg(t[2]);
		db.prepare(
			"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'bea', ?, '{}', 'open')",
		).run(OWNER, asking);
		events.length = 0;
		const r = await call(owner, "POST", "/conversations/delete", { ids: [t[0], t[2], t[3]] });
		expect(sorted(r.body)).toEqual(
			sorted({
				done: [t[0]],
				skipped: [
					{ id: t[2], reasons: ["question-open"] },
					{ id: t[3], reasons: ["not-archived"] },
				],
			}),
		);
		expect(count("conversations WHERE id = ?", t[0])).toBe(0);
		expect(count("agent_messages WHERE conversation_id = ?", t[0])).toBe(0);
		expect(count("agent_messages WHERE conversation_id = ?", t[2])).toBe(1);
		expect(events.filter((e) => e.type === "deleted")).toHaveLength(1);
		// task-open names the open tasks (oldest first); no tasks, no key.
		const task = (title: string, status = "todo") =>
			Number(
				db
					.prepare(
						`INSERT INTO tasks (owner_user_id, project_id, title, status, conversation_id, created_by, updated_by)
						 VALUES (?, ?, ?, ?, ?, 'owner', 'owner')`,
					)
					.run(OWNER, PB, title, status, t[3]).lastInsertRowid,
			);
		const tasks = [task("una"), task("otra"), task("hecha", "done")];
		const held = await call(owner, "POST", "/conversations/archive", { ids: [t[3]] });
		expect(held.body.skipped).toEqual([
			{ id: t[3], reasons: ["task-open"], taskIds: [tasks[0], tasks[1]] },
		]);
		const one = await call(owner, "POST", `/conversations/${t[3]}/archive`);
		expect(one.body).toEqual({
			error: "in-use",
			reasons: ["task-open"],
			taskIds: [tasks[0], tasks[1]],
		});
		expect(
			(await call(owner, "POST", "/conversations/delete", { ids: [t[2]] })).body.skipped[0],
		).not.toHaveProperty("taskIds");
		db.prepare("UPDATE tasks SET status = 'done' WHERE id IN (?, ?)").run(tasks[0], tasks[1]);
		// Done: the same batch again reports it as gone.
		expect(
			(await call(owner, "POST", "/conversations/delete", { ids: [t[0]] })).body.skipped,
		).toEqual([{ id: t[0], reasons: ["not-found"] }]);
	});

	it("«marcar todo como visto» reads each live topic up to what it lists, never to now", async () => {
		const past = (s: number) => new Date(Date.now() - s * 1000).toISOString();
		msg(t[3], "done", { finished: past(30), result: "r" });
		msg(t[3], "done", { from: "bea", to: "owner", created: past(20) });
		msg(t[4], "done", { finished: past(10), result: "r" });
		const inArchived = msg(t[1], "done", { finished: past(5), result: "r" });
		expect((await call(owner, "POST", `/conversations/${t[1]}/archive`)).status).toBe(200);
		const unseen = async () =>
			(await call(owner, "GET", "/inbox")).body.results
				.filter((m: MessageRowT) => m.project_id === PB)
				.map((m: MessageRowT) => m.id);
		expect((await unseen()).length).toBe(2);
		const r = await call(owner, "POST", "/conversations/read", { projectId: PB });
		expect(sorted(r.body)).toEqual(sorted({ done: [t[3], t[4]], skipped: [] }));
		const readAt = (id: string) =>
			(db.prepare("SELECT read_at FROM conversations WHERE id = ?").get(id) as { read_at: string })
				.read_at;
		// The newest listed event (the agent's message, 20 s ago), not the time of the call.
		expect(Date.parse(readAt(t[3]))).toBeLessThan(Date.now() - 15_000);
		expect(Date.parse(readAt(t[3]))).toBeGreaterThan(Date.now() - 25_000);
		expect(Date.parse(readAt(t[4]))).toBeLessThan(Date.now() - 5_000);
		expect(await unseen()).toEqual([]);
		// The archived topic is not touched; nothing left: nothing done.
		expect(readAt(t[1])).toBeNull();
		expect(row(inArchived).state).toBe("done");
		expect((await call(owner, "POST", "/conversations/read", {})).body.done).not.toContain(t[3]);
		// Something new lands: it is unseen again, and only it is.
		msg(t[3], "done", { finished: past(1), result: "r" });
		expect((await unseen()).length).toBe(1);
		expect((await call(owner, "POST", "/conversations/read", {})).body.done).toEqual([t[3]]);
		expect(await unseen()).toEqual([]);
	});

	it("review in batch: only uncertain; ids report what they skip; `all` takes every one not reviewed", async () => {
		const [u1, u2, u3] = [msg(t[4], "uncertain"), msg(t[4], "uncertain"), msg(null, "uncertain")];
		const done = msg(t[4]);
		events.length = 0;
		const r = await call(owner, "POST", "/messages/review", { ids: [u1, done, 999_999, u1] });
		expect(r.body).toEqual({
			done: [u1],
			skipped: [
				{ id: done, reasons: ["not-uncertain"] },
				{ id: 999_999, reasons: ["not-found"] },
			],
		});
		expect(events).toEqual([{ owner: OWNER, type: "message", id: u1 }]);
		// Another account's ids are not found.
		expect((await call({ user: OTHER }, "POST", "/messages/review", { ids: [u2] })).body).toEqual({
			done: [],
			skipped: [{ id: u2, reasons: ["not-found"] }],
		});
		const all = await call(owner, "POST", "/messages/review", { all: true });
		expect(all.body.done).toEqual(expect.arrayContaining([u2, u3]));
		expect(all.body.done).not.toContain(u1);
		expect(row(u2)).toMatchObject({ state: "uncertain" });
		expect((await call(owner, "GET", "/inbox")).body.totals.interrupted).toBe(0);
	});

	it("mute: a topic's results leave the inbox and its total; its questions and its own unread stay", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 33").get()).toBeTruthy();
		const topic = t[4];
		const result = msg(topic, "done", { finished: new Date().toISOString(), result: "r" });
		const asking = msg(topic);
		const q = Number(
			db
				.prepare(
					"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'bea', ?, '{}', 'open')",
				)
				.run(OWNER, asking).lastInsertRowid,
		);
		const box = async () => (await call(owner, "GET", "/inbox")).body;
		const before = await box();
		expect(before.results.map((m: MessageRowT) => m.id)).toContain(result);
		expect(await call(as("bea"), "POST", `/conversations/${topic}/mute`)).toMatchObject({
			status: 403,
		});
		expect((await call({ user: OTHER }, "POST", `/conversations/${topic}/mute`)).status).toBe(404);
		const m = await call(owner, "POST", `/conversations/${topic}/mute`);
		expect(m.status).toBe(200);
		expect(m.body.mutedAt).toEqual(expect.any(String));
		expect(m.body.unread).toBeGreaterThan(0);
		const muted = await box();
		expect(muted.results.map((x: MessageRowT) => x.id)).not.toContain(result);
		expect(muted.totals.results).toBe(before.totals.results - 1);
		expect(muted.action.questions.map((x: { id: number }) => x.id)).toContain(q);
		expect(muted.count).toBe(before.count);
		// Idempotent: the first time stays.
		expect((await call(owner, "POST", `/conversations/${topic}/mute`)).body.mutedAt).toBe(
			m.body.mutedAt,
		);
		const u = await call(owner, "POST", `/conversations/${topic}/unmute`);
		expect(u.body.mutedAt).toBeNull();
		expect((await box()).results.map((x: MessageRowT) => x.id)).toContain(result);
		db.prepare("UPDATE agent_questions SET state = 'delivered' WHERE id = ?").run(q);
		await call(owner, "POST", "/conversations/read", { projectId: PB });
	});

	it("read by ids: each named live topic up to what it lists, never to now; the rest is not-found", async () => {
		// Fresh results (earlier cases read these topics up to a second ago).
		await new Promise((r) => setTimeout(r, 20));
		const listed = new Date().toISOString();
		msg(t[3], "done", { finished: listed, result: "r" });
		msg(t[4], "done", { finished: listed, result: "r" });
		events.length = 0;
		const r = await call(owner, "POST", "/conversations/read", {
			ids: [t[3], t[1], MISSING, t[3]],
		});
		expect(r.status).toBe(200);
		// t[1] is archived (earlier case): not-found; t[4] was not named: unread still.
		expect(r.body).toEqual({
			done: [t[3]],
			skipped: [
				{ id: t[1], reasons: ["not-found"] },
				{ id: MISSING, reasons: ["not-found"] },
			],
		});
		const readAt = (id: string) =>
			(
				db.prepare("SELECT read_at FROM conversations WHERE id = ?").get(id) as {
					read_at: string | null;
				}
			).read_at;
		// Up to what it listed, not to the time of the call.
		expect(readAt(t[3])).toBe(listed);
		expect(events.filter((e) => e.type === "conversation")).toHaveLength(1);
		expect(
			(await call(owner, "GET", "/inbox")).body.results.some(
				(m: MessageRowT) => m.conversation_id === t[4],
			),
		).toBe(true);
		// Read already: neither done nor skipped. ids and projectId together: 400.
		expect((await call(owner, "POST", "/conversations/read", { ids: [t[3]] })).body).toEqual({
			done: [],
			skipped: [],
		});
		expect(
			(await call(owner, "POST", "/conversations/read", { ids: [t[3]], projectId: PB })).status,
		).toBe(400);
		expect((await call(owner, "POST", "/conversations/read", { ids: "x" })).status).toBe(400);
		expect((await call(as("bea"), "POST", "/conversations/read", { ids: [t[4]] })).status).toBe(
			403,
		);
		// Another account's topic is not found.
		expect(
			(await call({ user: OTHER }, "POST", "/conversations/read", { ids: [t[4]] })).body,
		).toEqual({ done: [], skipped: [{ id: t[4], reasons: ["not-found"] }] });
	});

	it("mute by ids: one statement, idempotent, unmute too; the rest is not-found", async () => {
		events.length = 0;
		const r = await call(owner, "POST", "/conversations/mute", {
			ids: [t[3], t[4], MISSING],
			muted: true,
		});
		expect(sorted(r.body)).toEqual(
			sorted({ done: [t[3], t[4]], skipped: [{ id: MISSING, reasons: ["not-found"] }] }),
		);
		const mutedAt = (id: string) =>
			(
				db.prepare("SELECT muted_at FROM conversations WHERE id = ?").get(id) as {
					muted_at: string | null;
				}
			).muted_at;
		const first = mutedAt(t[3]);
		expect(first).not.toBeNull();
		expect(events.filter((e) => e.type === "conversation")).toHaveLength(2);
		// Again: the first time kept.
		await call(owner, "POST", "/conversations/mute", { ids: [t[3]], muted: true });
		expect(mutedAt(t[3])).toBe(first);
		const un = await call(owner, "POST", "/conversations/mute", {
			ids: [t[3], t[4]],
			muted: false,
		});
		expect([...un.body.done].sort()).toEqual([t[3], t[4]].sort());
		expect(mutedAt(t[3])).toBeNull();
		expect((await call(owner, "POST", "/conversations/mute", { ids: [t[3]] })).status).toBe(400);
		expect(
			(await call(as("bea"), "POST", "/conversations/mute", { ids: [t[3]], muted: true })).status,
		).toBe(403);
		expect(
			(await call({ user: OTHER }, "POST", "/conversations/mute", { ids: [t[3]], muted: true }))
				.body,
		).toEqual({ done: [], skipped: [{ id: t[3], reasons: ["not-found"] }] });
	});

	it("archiving a project archives its topics: their results leave the inbox (OPS-RESULT UX-1)", async () => {
		const pid = "p-batch-arch";
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Prueba del kit', 'c-batch-arch', 'h')",
		).run(pid, OWNER);
		const topic = (n: number) =>
			call(owner, "POST", "/conversations", {
				projectId: pid,
				title: `Kit ${n}`,
				clientRequestId: `e0000000-0000-4000-8000-3000000000${String(n).padStart(2, "0")}`,
			});
		const [a, b] = [(await topic(1)).body.id, (await topic(2)).body.id];
		const unseen = (conv: string) =>
			Number(
				db
					.prepare(
						`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, finished_at, result_text)
						 VALUES (?, 'owner', 'ya-no-existe', 'request', 'x', 'done', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'r')`,
					)
					.run(OWNER, pid, conv).lastInsertRowid,
			);
		const ids = [unseen(a), unseen(b)];
		const box = async () => (await call(owner, "GET", "/inbox")).body;
		const listed = (x: { results: MessageRowT[] }) => x.results.map((m) => m.id);
		const before = await box();
		expect(listed(before)).toEqual(expect.arrayContaining(ids));
		// As ProjectDirectory.archiveProject does it: the trigger archives the topics in that statement.
		db.prepare(
			"UPDATE projects SET archived_at = COALESCE(archived_at, '2026-01-01 00:00:00') WHERE project_id = ?",
		).run(pid);
		const archived = (conv: string) =>
			(
				db.prepare("SELECT archived_at FROM conversations WHERE id = ?").get(conv) as {
					archived_at: string | null;
				}
			).archived_at;
		expect(archived(a)).toEqual(expect.any(String));
		expect(archived(b)).toEqual(expect.any(String));
		const after = await box();
		expect(listed(after)).not.toContain(ids[0]);
		expect(listed(after)).not.toContain(ids[1]);
		expect(after.totals.results).toBe(before.totals.results - 2);

		// Earlier data: a topic left live in a project archived before the trigger
		// (inserted after the archive: no trigger fires). The inbox already skips
		// it; the migration archives it, and running it again changes nothing.
		db.prepare(
			"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, ?, 'Viejo', ?, 'h')",
		).run("e0000000-0000-4000-8000-300000000099", OWNER, pid, "cr-batch-arch-old");
		const old = "e0000000-0000-4000-8000-300000000099";
		const oldResult = unseen(old);
		expect(archived(old)).toBeNull();
		expect(listed(await box())).not.toContain(oldResult);
		const { MIGRATIONS } = await import("../db.js");
		const v36 = MIGRATIONS.find((m) => m.version === 36);
		await v36?.apply();
		expect(archived(old)).toEqual(expect.any(String));
		const at = archived(old);
		await v36?.apply();
		expect(archived(old)).toBe(at);
		// «Marcar todo como visto» never touches them either.
		expect((await call(owner, "POST", "/conversations/read", {})).body.done).not.toContain(old);
	});

	it("the inbox lists every spent budget of an open task of a live project, one row per cap (I-15)", async () => {
		const ins = db.prepare(
			`INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, done_at, budget_used,
				budget_limit, requests_used, requests_limit, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'owner', 'owner')`,
		);
		const id = (r: { lastInsertRowid: number | bigint }) => Number(r.lastInsertRowid);
		// A root spent on both caps, the configured default limits (NULL) for its own.
		const root = id(
			ins.run(OWNER, PB, null, "epic", "Raíz agotada", "doing", null, 150, null, 40, null),
		);
		const child = id(
			ins.run(OWNER, PB, root, "task", "Hija agotada", "todo", null, 0, null, 12, 12),
		);
		const fine = id(
			ins.run(OWNER, PB, root, "task", "Hija con margen", "todo", null, 0, null, 3, 12),
		);
		const done = id(
			ins.run(
				OWNER,
				PB,
				root,
				"task",
				"Hecha",
				"done",
				"2026-01-01T00:00:00.000Z",
				0,
				null,
				12,
				12,
			),
		);
		const rows = async () =>
			((await call(owner, "GET", "/inbox")).body.budgets as Array<{ taskId: number }>).filter((b) =>
				[root, child, fine, done].includes(b.taskId),
			);
		expect(await rows()).toEqual([
			{
				taskId: root,
				projectId: PB,
				title: "Raíz agotada",
				scope: "goal",
				state: "exhausted",
				used: 150,
				limit: 150,
			},
			{
				taskId: root,
				projectId: PB,
				title: "Raíz agotada",
				scope: "task",
				state: "exhausted",
				used: 40,
				limit: 40,
			},
			{
				taskId: child,
				projectId: PB,
				title: "Hija agotada",
				scope: "task",
				state: "exhausted",
				used: 12,
				limit: 12,
			},
		]);
		const box = (await call(owner, "GET", "/inbox")).body;
		expect(box.totals.budgets).toBe(box.budgets.length);
		// Not in the server's count (push): the app counts decisions itself.
		expect(box.count).toBe(
			box.totals.questions +
				box.totals.interrupted +
				box.totals.tasksAwaiting +
				(box.totals.automation ?? 0),
		);
		// A raised limit takes it out; an archived project's tasks wait for no one.
		db.prepare("UPDATE tasks SET budget_limit = 250 WHERE id = ?").run(root);
		expect((await rows()).map((b) => [b.taskId, (b as { scope?: string }).scope])).toEqual([
			[root, "task"],
			[child, "task"],
		]);
		db.prepare(
			"UPDATE projects SET archived_at = '2026-01-01T00:00:00.000Z' WHERE project_id = ?",
		).run(PB);
		expect(await rows()).toEqual([]);
		db.prepare("UPDATE projects SET archived_at = NULL WHERE project_id = ?").run(PB);
		db.prepare("DELETE FROM tasks WHERE id IN (?, ?, ?, ?)").run(done, fine, child, root);
	});

	it("the open goals of every live project, with what of each subtree waits for the person (I-16 §5.2)", async () => {
		expect((await call(as("bea"), "GET", "/tasks/goals")).status).toBe(403);
		const ins = db.prepare(
			`INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, reviewer, done_at,
				budget_used, budget_limit, requests_used, requests_limit, updated_at, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'owner', 'owner')`,
		);
		const add = (
			parent: number | null,
			type: string,
			title: string,
			status: string,
			o: { reviewer?: string; used?: number; limit?: number; reqs?: number; at?: string } = {},
		) =>
			Number(
				ins.run(
					OWNER,
					PB,
					parent,
					type,
					title,
					status,
					o.reviewer ?? null,
					status === "done" ? "2026-01-02T00:00:00.000Z" : null,
					o.used ?? 0,
					o.limit ?? null,
					o.reqs ?? 0,
					o.reqs === undefined ? null : 10,
					o.at ?? "2026-01-01T00:00:00.000Z",
				).lastInsertRowid,
			);
		// Etapa: 1 of 3 leaves done, at 80 %, under a story; its subtree holds a
		// question, two interruptions, a task to approve and a task's own cap spent.
		const goal = add(null, "epic", "Etapa", "doing", { used: 120, limit: 150 });
		const story = add(goal, "story", "Historia", "doing");
		const leafDone = add(story, "task", "Hecha", "done", { at: "2026-01-03T00:00:00.000Z" });
		const asking = add(story, "task", "Pregunta", "doing", { reqs: 10 });
		const review = add(goal, "task", "Revisar", "review");
		// Reviewed by an agent: not the person's to approve.
		const byBea = add(goal, "task", "Revisa bea", "review", { reviewer: "bea" });
		// Another goal, spent, older; a loose task and a done epic are no goals.
		const spent = add(null, "epic", "Agotada", "todo", { used: 150, limit: 150 });
		const loose = add(null, "task", "Suelta", "todo");
		const closed = add(null, "epic", "Cerrada", "done");
		const onTask = (id: number, m: number) =>
			db.prepare("UPDATE agent_messages SET task_id = ? WHERE id = ?").run(id, m);
		const asked = msg(t[0], "running");
		onTask(asking, asked);
		db.prepare(
			"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'bea', ?, '{}', 'open')",
		).run(OWNER, asked);
		const cut = [msg(t[0], "uncertain"), msg(t[0], "uncertain")];
		onTask(asking, cut[0]);
		onTask(goal, cut[1]);
		const reviewed = msg(t[0], "uncertain");
		onTask(goal, reviewed);
		db.prepare(
			"UPDATE agent_messages SET reviewed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
		).run(reviewed);

		const read = async () => {
			const r = await call(owner, "GET", "/tasks/goals");
			expect(r.status).toBe(200);
			return r.body as {
				total: number;
				goals: Array<{ id: number; waits: { interrupted: number[] } } & Record<string, unknown>>;
			};
		};
		const mine = (b: Awaited<ReturnType<typeof read>>) =>
			b.goals.filter((g) => [goal, spent, loose, closed].includes(g.id));
		const body = await read();
		expect(body.total).toBeGreaterThanOrEqual(2);
		const [g, s] = mine(body);
		expect(mine(body).map((x) => x.id)).toEqual([goal, spent]);
		expect({ ...g, waits: { ...g.waits, interrupted: [...g.waits.interrupted].sort() } }).toEqual({
			id: goal,
			projectId: PB,
			title: "Etapa",
			total: 4,
			done: 1,
			budget: { used: 120, limit: 150, exhausted: false, warn: true },
			// The newest change of the subtree, a done task's included.
			lastActivityAt: "2026-01-03T00:00:00.000Z",
			waits: { questions: 1, approvals: 1, budgets: 1, interrupted: [...cut].sort() },
		});
		expect(s).toMatchObject({
			id: spent,
			total: 0,
			done: 0,
			budget: { used: 150, limit: 150, exhausted: true, warn: false },
			waits: { questions: 0, approvals: 0, budgets: 1, interrupted: [] },
		});
		// An archived project waits for no one.
		db.prepare(
			"UPDATE projects SET archived_at = '2026-01-01T00:00:00.000Z' WHERE project_id = ?",
		).run(PB);
		expect(mine(await read())).toEqual([]);
		db.prepare("UPDATE projects SET archived_at = NULL WHERE project_id = ?").run(PB);
		db.prepare("DELETE FROM agent_questions WHERE message_id = ?").run(asked);
		db.prepare("DELETE FROM agent_messages WHERE id IN (?, ?, ?, ?)").run(asked, ...cut, reviewed);
		for (const id of [leafDone, asking, review, byBea, story, goal, spent, loose, closed])
			db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
	});

	it("the inbox's budgets are a page of 200 tasks, like its other lists", async () => {
		const ins = db.prepare(
			`INSERT INTO tasks (owner_user_id, project_id, type, title, status, requests_used, requests_limit, created_by, updated_by)
			 VALUES (?, ?, 'task', 'agotada', 'todo', 5, 5, 'owner', 'owner')`,
		);
		const ids = Array.from({ length: 205 }, () => Number(ins.run(OWNER, PB).lastInsertRowid));
		const box = (await call(owner, "GET", "/inbox")).body;
		// The cap is on tasks: a root spent on both caps gives two rows.
		expect(
			new Set((box.budgets as Array<{ taskId: number }>).map((b) => b.taskId)).size,
		).toBeLessThanOrEqual(200);
		expect(box.totals.budgets).toBe(box.budgets.length);
		db.prepare("DELETE FROM tasks WHERE id IN (SELECT value FROM json_each(?))").run(
			JSON.stringify(ids),
		);
	});

	it("the inbox: real totals past the page of 200, and the tasks awaiting the person per project", async () => {
		const many = Array.from({ length: 205 }, () => msg(t[4], "uncertain"));
		db.prepare(
			`INSERT INTO tasks (owner_user_id, project_id, title, status, created_by, updated_by)
			 VALUES (?, ?, 'revisar', 'review', 'owner', 'owner')`,
		).run(OWNER, PB);
		const box = (await call(owner, "GET", "/inbox")).body;
		expect(box.action.interrupted).toHaveLength(200);
		expect(box.totals.interrupted).toBe(205);
		expect(box.tasksAwaiting).toContainEqual({ projectId: PB, count: 1 });
		expect(box.count).toBe(
			box.totals.questions + box.totals.interrupted + box.totals.tasksAwaiting,
		);
		expect(box.totals.results).toBeGreaterThanOrEqual(box.results.length);
		// An archived project's tasks are not waiting for anyone.
		db.prepare(
			"UPDATE projects SET archived_at = '2026-01-01T00:00:00.000Z' WHERE project_id = ?",
		).run(PB);
		expect(
			(await call(owner, "GET", "/inbox")).body.tasksAwaiting.find(
				(x: { projectId: string }) => x.projectId === PB,
			),
		).toBeUndefined();
		db.prepare("UPDATE projects SET archived_at = NULL WHERE project_id = ?").run(PB);
		expect((await call(owner, "POST", "/messages/review", { ids: many })).body.done).toHaveLength(
			205,
		);
	});
});

describe("project secrets (#892)", () => {
	const PS = "p-secrets";
	const PO = "p-secrets-other";
	const VALUE = "demo-Pa55word-xyz";
	const SIDS: Record<string, string> = {
		sec: "f2000000-0000-4000-8000-000000000001",
		lejano: "f2000000-0000-4000-8000-000000000002",
		sec2: "f2000000-0000-4000-8000-000000000003",
	};
	const frames: string[] = [];
	const responses: string[] = [];
	/** Every owner-route answer is kept: none may carry a value. */
	const ownerCall = async (method: string, path: string, body?: unknown) => {
		const r = await call(owner, method, path, body);
		responses.push(JSON.stringify(r.body));
		return r;
	};
	// Claims are closed for good by the idle-runners describe (stopWaiting), so a
	// run is written as the claim leaves it.
	const claim = async (agent: string) =>
		Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, slot, started_at, attempts)
					 VALUES (?, 'owner', ?, 'request', 'usá el secreto', 'running', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1)`,
				)
				.run(OWNER, agent).lastInsertRowid,
		);
	const finish = (_agent: string, id: number) =>
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(id);

	beforeAll(async () => {
		acp.onEvent((_o, ev) => frames.push(JSON.stringify(ev)));
		for (const [pid, n] of [
			[PS, "Secretos"],
			[PO, "Otro"],
		])
			db.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
			).run(pid, OWNER, n, `c-${pid}`);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: name === "lejano" ? PO : PS });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
	});

	it("v34; the person creates, lists, replaces and deletes by name — never sees a value", async () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 34").get()).toBeTruthy();
		const c = await ownerCall("POST", `/projects/${PS}/secrets`, {
			name: "DEMO_PASS",
			value: VALUE,
		});
		expect(c.status).toBe(201);
		expect(c.body).toEqual({
			name: "DEMO_PASS",
			createdAt: expect.any(String),
			updatedAt: expect.any(String),
		});
		expect(
			(await ownerCall("POST", `/projects/${PS}/secrets`, { name: "DEMO_PASS", value: "x" })).body
				.error,
		).toBe("secret-exists");
		for (const name of [
			"lower",
			"PATH",
			"LD_PRELOAD",
			"NODE_OPTIONS",
			"ST_URL",
			"ST_TOKEN",
			"_X",
			"A-B",
			3,
		])
			expect(
				(await ownerCall("POST", `/projects/${PS}/secrets`, { name, value: "x" })).status,
			).toBe(400);
		expect(
			(await ownerCall("POST", `/projects/${PS}/secrets`, { name: "EMPTY", value: "" })).body.error,
		).toBe("invalid-value");
		expect(
			(await ownerCall("GET", `/projects/${PS}/secrets`)).body.map((x: { name: string }) => x.name),
		).toEqual(["DEMO_PASS"]);
		const before = c.body.updatedAt;
		const r = await ownerCall("PUT", `/projects/${PS}/secrets/DEMO_PASS`, { value: `${VALUE}-2` });
		expect(r.status).toBe(200);
		expect(r.body.updatedAt >= before).toBe(true);
		await ownerCall("PUT", `/projects/${PS}/secrets/DEMO_PASS`, { value: VALUE });
		expect((await ownerCall("PUT", `/projects/${PS}/secrets/NOPE`, { value: "x" })).status).toBe(
			404,
		);
		await ownerCall("POST", `/projects/${PS}/secrets`, {
			name: "TMP_TOKEN",
			value: "temporary-123",
		});
		expect((await ownerCall("DELETE", `/projects/${PS}/secrets/TMP_TOKEN`)).status).toBe(204);
		expect((await ownerCall("DELETE", `/projects/${PS}/secrets/TMP_TOKEN`)).status).toBe(404);
		// Only the person, only their live project.
		expect((await call(as("sec"), "GET", `/projects/${PS}/secrets`)).status).toBe(403);
		expect((await call({ user: OTHER }, "GET", `/projects/${PS}/secrets`)).status).toBe(404);
		expect(
			(await call({ user: OTHER }, "POST", `/projects/${PS}/secrets`, { name: "X", value: "y" }))
				.status,
		).toBe(404);
		// At rest: ciphertext only.
		const row = db
			.prepare("SELECT * FROM project_secrets WHERE name = 'DEMO_PASS'")
			.get() as Record<string, string>;
		expect(Object.values(row).join("|")).not.toContain(VALUE);
	});

	it("an agent of the project reads the values only while a message of its session runs", async () => {
		expect((await call(as("sec"), "GET", "/secrets/values")).body.error).toBe("execution-ended");
		expect((await call(owner, "GET", "/secrets/values")).status).toBe(403);
		const id = await claim("sec");
		expect((await call(as("sec"), "GET", "/secrets")).body).toEqual(["DEMO_PASS"]);
		expect((await call(as("sec"), "GET", "/secrets/values")).body).toEqual({ DEMO_PASS: VALUE });
		expect((await call(as("sec"), "GET", "/secrets/values?only=DEMO_PASS")).body).toEqual({
			DEMO_PASS: VALUE,
		});
		const miss = await call(as("sec"), "GET", "/secrets/values?only=DEMO_PASS,NOPE");
		expect(miss.status).toBe(404);
		expect(miss.body).toEqual({ error: "secret-not-found", names: ["NOPE"] });
		expect((await call(as("sec"), "GET", "/secrets/values?only=bad")).status).toBe(400);
		// The real CLI: names only; run puts them in the command's environment, exit code through.
		const list = await stCli("sec", "secret", "list");
		expect(list.out.trim()).toBe("DEMO_PASS");
		const run = await stCli(
			"sec",
			"secret",
			"run",
			"--only",
			"DEMO_PASS",
			"--",
			"sh",
			"-c",
			`test "$DEMO_PASS" = "${VALUE}" && exit 7`,
		);
		expect(run.code).toBe(7);
		expect(run.out + run.err).not.toContain(VALUE);
		await finish("sec", id);
		// The message ended: a process that outlived it gets nothing.
		expect((await call(as("sec"), "GET", "/secrets/values")).body.error).toBe("execution-ended");
		expect((await stCli("sec", "secret", "run", "--", "true")).code).toBe(1);
	});

	it("another project's agent, one without a live project, the runner's credential: nothing", async () => {
		const id = await claim("lejano");
		const r = await call(as("lejano"), "GET", "/secrets/values?only=DEMO_PASS");
		expect(r.status).toBe(404);
		expect((await call(as("lejano"), "GET", "/secrets/values")).body).toEqual({});
		db.prepare(
			"UPDATE projects SET archived_at = '2026-01-01T00:00:00.000Z' WHERE project_id = ?",
		).run(PO);
		expect((await call(as("lejano"), "GET", "/secrets/values")).body.error).toBe("no-project");
		db.prepare("UPDATE projects SET archived_at = NULL WHERE project_id = ?").run(PO);
		await finish("lejano", id);
		// The runner's own credential reaches only the runner routes.
		const res = await realFetch(`${base}/secrets/values`, {
			headers: { authorization: `Bearer ${tokens.sec}` },
		});
		expect(res.status).toBe(403);
	});

	it("#209: only a chain of the project — not a request from another project's agent, nor a detour", async () => {
		/** A row written as the claim leaves it (or a pending one, a chain's root). */
		const msg = (
			from: string,
			to: string,
			o: { root?: number; project?: string; state?: string } = {},
		) =>
			Number(
				db
					.prepare(
						`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, slot, started_at, attempts, root_id, project_id)
						 VALUES (?, ?, ?, 'request', 'x', ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, ?, ?)`,
					)
					.run(OWNER, from, to, o.state ?? "running", o.root ?? null, o.project ?? null)
					.lastInsertRowid,
			);
		const read = async () => {
			const r = await call(as("sec"), "GET", "/secrets/values");
			return [r.status, r.status === 200 ? Object.keys(r.body) : r.body.error];
		};
		const refused = [403, "chain-outside-project"];
		const allowed = [200, ["DEMO_PASS"]];
		const cases: [string, () => number, unknown][] = [
			// @lejano (another project) asks @sec directly, in a chain the person started there.
			[
				"direct request from another project",
				() => msg("lejano", "sec", { root: msg("owner", "lejano", { state: "done" }) }),
				refused,
			],
			// The detour: an agent of the project relays a chain that started in another project.
			[
				"detour through an agent of the project",
				() => msg("sec2", "sec", { root: msg("owner", "lejano", { state: "done", project: PO }) }),
				refused,
			],
			// Posted in the other project's chat, to @sec (who is not there): not this project's.
			[
				"the person, in another project's scope",
				() => msg("owner", "sec", { project: PO }),
				refused,
			],
			// A chain of the project: posted in its chat, or direct to one of its agents.
			[
				"consult within the project's chat",
				() =>
					msg("sec2", "sec", {
						root: msg("owner", "sec2", { state: "done", project: PS }),
						project: PS,
					}),
				allowed,
			],
			[
				"consult from the person's direct message to an agent of it",
				() => msg("sec2", "sec", { root: msg("owner", "sec2", { state: "done" }) }),
				allowed,
			],
		];
		for (const [name, make, want] of cases) {
			const id = make();
			expect([name, await read()]).toEqual([name, want]);
			await finish("sec", id);
		}
		// The CLI says why and runs nothing.
		const id = msg("lejano", "sec", { root: msg("owner", "lejano", { state: "done" }) });
		const run = await stCli("sec", "secret", "run", "--", "sh", "-c", "exit 7");
		expect(run.code).toBe(1);
		expect(run.err).toContain("chain-outside-project");
		// A recovery report (from system) replaces the run with ITS root: still refused,
		// and Shared Terminal's request is not a round of the chain.
		const agent = (await acp.byName(OWNER, "sec"))!;
		const report = (await acp.interrupt(agent, id, 1, "test", "informá"))!;
		const root = (
			db.prepare("SELECT root_id FROM agent_messages WHERE id = ?").get(id) as { root_id: number }
		).root_id;
		expect([report.from_id, report.root_id, report.recovery_of]).toEqual(["system", root, id]);
		expect(await acp.chainRequests(OWNER, root)).toBe(1);
		expect(await read()).toEqual(refused);
		await finish("sec", report.id);
		// …and one of a project's chain keeps it.
		const own = msg("owner", "sec");
		const ownReport = (await acp.interrupt(agent, own, 1, "test", "informá"))!;
		expect(ownReport.root_id).toBe(own);
		expect(await read()).toEqual(allowed);
		await finish("sec", ownReport.id);
	});

	it("archiving a project deletes its secrets in the same statement; another project's stay", async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p-sec-arch', ?, 'A', 'c-p-sec-arch', 'h')",
		).run(OWNER);
		await ownerCall("POST", "/projects/p-sec-arch/secrets", {
			name: "OLD_PASS",
			value: "archived-value-1",
		});
		const count = (pid: string) =>
			(
				db.prepare("SELECT COUNT(*) AS n FROM project_secrets WHERE project_id = ?").get(pid) as {
					n: number;
				}
			).n;
		const kept = count(PS);
		expect(count("p-sec-arch")).toBe(1);
		db.prepare(
			"UPDATE projects SET archived_at = COALESCE(archived_at, '2026-01-01T00:00:00.000Z') WHERE project_id = 'p-sec-arch'",
		).run();
		expect(count("p-sec-arch")).toBe(0);
		expect(count(PS)).toBe(kept);
	});

	it("redaction (PR2): every place an agent's text enters stores and publishes `[secreto:NAME]`", async () => {
		const SECRET = "s3cr3t-value-for-redaction";
		const SHORT = "abc1234"; // under 8: never redacted
		await ownerCall("POST", `/projects/${PS}/secrets`, { name: "API_KEY", value: SECRET });
		await ownerCall("POST", `/projects/${PS}/secrets`, { name: "API", value: SECRET.slice(0, 12) });
		await ownerCall("POST", `/projects/${PS}/secrets`, { name: "PIN", value: SHORT });
		const said = `uso ${SECRET} y ${SHORT}`;
		const want = `uso [secreto:API_KEY] y ${SHORT}`;
		const msgRow = (id: number) =>
			db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as Record<string, string>;

		// 1. A send (st send), from the session of the message it runs.
		const run = await claim("sec");
		const sent = await call(as("sec"), "POST", "/messages", { to: "sec2", body: said });
		expect(sent.status).toBe(201);
		expect(msgRow(sent.body.id).body).toBe(want);
		// 2. A question to the person (AskUserQuestion), its request JSON.
		const q = await call(as("sec"), "POST", "/runner/questions", {
			messageId: run,
			// Inside an array too (the options of a choice).
			request: {
				message: said,
				requestedSchema: { properties: { a: { title: SECRET } } },
				options: [{ label: said, items: [[SECRET]] }],
			},
		});
		expect(q.status).toBe(201);
		expect(q.body.request).not.toContain(SECRET);
		expect(JSON.parse(q.body.request).message).toBe(want);
		expect(JSON.parse(q.body.request).options).toEqual([
			{ label: want, items: [["[secreto:API_KEY]"]] },
		]);
		db.prepare("UPDATE agent_questions SET state = 'withdrawn' WHERE id = ?").run(q.body.id);
		// 3. Live activity (/ws/acp and what the feeds retain).
		const at = frames.length;
		expect(
			(
				await call(as("sec"), "POST", "/runner/activity", {
					events: [
						{ kind: "text", text: said },
						// A tool's content is a list: redacted inside it too.
						{ kind: "tool", content: [{ type: "text", text: said }, [SECRET]] },
					],
				})
			).status,
		).toBe(204);
		expect(frames.slice(at).join("")).toContain("[secreto:API_KEY]");
		const secId = (
			db.prepare("SELECT agent_id FROM acp_agents WHERE name = 'sec'").get() as { agent_id: string }
		).agent_id;
		expect(JSON.stringify(acp.activitySince(secId))).toContain("[secreto:API_KEY]");
		expect(JSON.stringify(acp.activitySince(secId))).not.toContain(SECRET);
		expect(acp.activitySince(secId).find((e) => e.kind === "tool")?.content).toEqual([
			{ type: "text", text: want },
			["[secreto:API_KEY]"],
		]);
		// 4. A task's title, description and blocked reason, written by an agent.
		const t = await call(as("sec"), "POST", "/tasks", { title: said, description: said });
		expect(t.status).toBeLessThan(300);
		const task = t.body.task ?? t.body;
		expect([task.title, task.description]).toEqual([want, want]);
		db.prepare("UPDATE tasks SET assignee = 'sec' WHERE id = ?").run(task.id);
		const linked = await call(as("sec"), "POST", `/tasks/${task.id}/links`, {
			version: task.version,
			kind: "external",
			ref: said,
		});
		expect(linked.status).toBeLessThan(300);
		expect(
			(
				db
					.prepare("SELECT ref FROM task_links WHERE task_id = ? AND kind = 'external'")
					.get(task.id) as { ref: string }
			).ref,
		).toBe(want);
		const pr = await call(as("sec"), "POST", `/tasks/${task.id}/links`, {
			version: (await call(owner, "GET", `/tasks/${task.id}`)).body.task.version,
			kind: "pr",
			ref: `https://preview.test/?token=${SECRET}`,
		});
		expect(pr.status).toBeLessThan(300);
		expect(
			(
				db.prepare("SELECT ref FROM task_links WHERE task_id = ? AND kind = 'pr'").get(task.id) as {
					ref: string;
				}
			).ref,
		).toBe("https://preview.test/?token=[secreto:API_KEY]");
		const cur = (await call(owner, "GET", `/tasks/${task.id}`)).body.task;
		const blocked = await call(as("sec"), "PATCH", `/tasks/${task.id}`, {
			version: cur.version,
			blockedReason: said,
		});
		expect(blocked.status).toBe(200);
		expect((blocked.body.task ?? blocked.body).blockedReason).toBe(want);
		// …and its note (#512), with its history.
		const noted = await call(as("sec"), "POST", `/tasks/${task.id}/note`, {
			note: `Decisiones: ${said}\nDescartado: nada.\nPróximo paso: seguir.`,
		});
		expect(noted.status).toBe(200);
		expect(noted.body.note.text).toBe(
			`Decisiones: ${want}\nDescartado: nada.\nPróximo paso: seguir.`,
		);
		expect(
			JSON.stringify(
				db.prepare("SELECT data FROM task_events WHERE task_id = ? AND kind = 'note'").all(task.id),
			),
		).not.toContain(SECRET);
		// 5. The result, before the UPDATE: the person's message and its row.
		const res = await call(as("sec"), "POST", `/runner/messages/${run}/result`, {
			state: "done",
			text: said,
		});
		expect(res.status).toBe(200);
		expect(msgRow(run).result_text).toBe(want);
		// 6. An agent's request answered: the reply the trigger copies is redacted too.
		const consult = Number(sent.body.id);
		db.prepare(
			"UPDATE agent_messages SET state = 'running', slot = 1, started_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), attempts = 1 WHERE id = ?",
		).run(consult);
		await call(as("sec2"), "POST", `/runner/messages/${consult}/result`, {
			state: "done",
			text: said,
		});
		const reply = db
			.prepare("SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply'")
			.get(consult) as Record<string, string>;
		expect(reply.body).toContain("[secreto:API_KEY]");
		expect(reply.body).not.toContain(SECRET);
		// 7. The recovery report of an interrupted run, and its note.
		const cut = await claim("sec");
		const rep = await call(as("sec"), "POST", `/runner/messages/${cut}/interrupted`, {
			note: `cortado ${SECRET}`,
			body: said,
		});
		expect(rep.status).toBe(200);
		expect(msgRow(rep.body.id).body).toBe(want);
		expect(msgRow(cut).note).toBe("cortado [secreto:API_KEY]");
		finish("sec", rep.body.id);
		// 7b. The runner's note when it releases a run (adapter error text).
		const freed = await claim("sec");
		await call(as("sec"), "POST", `/runner/messages/${freed}/release`, {
			note: `adapter: ${SECRET}`,
		});
		expect(msgRow(freed).note).toBe("adapter: [secreto:API_KEY]");
		finish("sec", freed);
		// 8. An edit of a message that waits.
		const pending = await call(owner, "POST", "/messages", { to: "sec2", body: "texto" });
		const ed = await call(owner, "POST", `/messages/${pending.body.id}/edit`, { body: said });
		expect(ed.body.body).toBe(want);
		db.prepare(
			"UPDATE agent_messages SET state = 'done' WHERE to_id = 'sec2' AND state = 'pending'",
		).run();
		// A row that does not decrypt (its tag altered) is left out, loudly: the
		// writes go on, and the other values are still redacted.
		const good = db.prepare("SELECT * FROM project_secrets WHERE name = 'API_KEY'").get() as Record<
			string,
			string
		>;
		db.prepare(
			"INSERT INTO project_secrets (project_id, owner_user_id, name, ciphertext, iv, tag) VALUES (?, ?, 'BROKEN', ?, ?, ?)",
		).run(PS, OWNER, good.ciphertext, good.iv, Buffer.alloc(16, 1).toString("base64"));
		// A replaced value is redacted from the next write on; the old one no longer.
		await ownerCall("PUT", `/projects/${PS}/secrets/API_KEY`, { value: "brand-new-value-42" });
		const run2 = await claim("sec");
		const again = await call(as("sec"), "POST", "/messages", {
			to: "sec2",
			body: "brand-new-value-42 / s3cr3t-value",
		});
		expect(msgRow(again.body.id).body).toBe("[secreto:API_KEY] / [secreto:API]");
		finish("sec", run2);
		db.prepare(
			"UPDATE agent_messages SET state = 'done' WHERE to_id = 'sec2' AND state = 'pending'",
		).run();

		// Nowhere in the messages, the questions or any frame.
		const stored = JSON.stringify(
			db
				.prepare("SELECT body, result_text, note FROM agent_messages WHERE owner_user_id = ?")
				.all(OWNER),
		);
		for (const text of [
			stored,
			JSON.stringify(db.prepare("SELECT request FROM agent_questions").all()),
			JSON.stringify(db.prepare("SELECT ref FROM task_links").all()),
			JSON.stringify(db.prepare("SELECT title, description, blocked_reason FROM tasks").all()),
			...frames,
		]) {
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain("brand-new-value-42");
		}
		for (const n of ["API_KEY", "API", "PIN", "BROKEN"])
			await ownerCall("DELETE", `/projects/${PS}/secrets/${n}`);
	});

	it("deleted: the next run no longer has it; no value in any owner answer nor any /ws/acp frame", async () => {
		const id = await claim("sec");
		await ownerCall("DELETE", `/projects/${PS}/secrets/DEMO_PASS`);
		expect((await call(as("sec"), "GET", "/secrets/values")).body).toEqual({});
		await finish("sec", id);
		for (const text of [...responses, ...frames]) {
			expect(text).not.toContain(VALUE);
			expect(text).not.toContain("temporary-123");
		}
		expect(frames.length).toBeGreaterThan(0);
	});
});

// #1709: the project's shared instructions reach only that project's agents —
// the read the claim makes (`projectInstructions`) and `st instructions`'s route.
describe("project instructions (#1709): only the agent's own project", () => {
	const P1 = "p-instr-1";
	const P2 = "p-instr-2";
	const SIDS: Record<string, string> = {
		instr1: "f2100000-0000-4000-8000-000000000001",
		instr2: "f2100000-0000-4000-8000-000000000002",
		instr0: "f2100000-0000-4000-8000-000000000003",
	};
	beforeAll(async () => {
		for (const [pid, n, text] of [
			[P1, "Uno", "Del proyecto Uno."],
			[P2, "Dos", ""],
		])
			db.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, instructions) VALUES (?, ?, ?, ?, 'h', ?)",
			).run(pid, OWNER, n, `c-${pid}`, text);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const projectId = name === "instr1" ? P1 : name === "instr2" ? P2 : null;
			const a = await acp.create(sid, OWNER, name, projectId ? { projectId } : {});
			tokens[name] = acp.tokenFor(a.agent_id);
		}
	});

	it("each agent reads its own project's text, never another's; none outside a project; agents only", async () => {
		const read = (agent: string) => call(as(agent), "GET", "/project/instructions");
		expect((await read("instr1")).body).toEqual({
			project: { id: P1, name: "Uno" },
			text: "Del proyecto Uno.",
		});
		const two = await read("instr2");
		expect(two.body).toEqual({ project: { id: P2, name: "Dos" }, text: "" });
		expect(JSON.stringify(two.body)).not.toContain("Uno");
		expect(await read("instr0")).toMatchObject({ status: 404, body: { error: "no-project" } });
		expect((await call(owner, "GET", "/project/instructions")).status).toBe(403);
		// What the claim carries: the same read, by the agent's project.
		expect(await acp.projectInstructions(OWNER, P1)).toEqual({
			projectId: P1,
			name: "Uno",
			text: "Del proyecto Uno.",
		});
		expect(await acp.projectInstructions(OWNER, null)).toBeNull();
		// Another person's project is nobody's here; an archived one, no longer.
		expect(await acp.projectInstructions("u-otro", P1)).toBeNull();
		await acp.setProject(OWNER, "instr2", P1);
		expect((await read("instr2")).body.text).toBe("Del proyecto Uno.");
		db.prepare("UPDATE projects SET archived_at = datetime('now') WHERE project_id = ?").run(P1);
		await acp.list(OWNER);
		expect(await read("instr1")).toMatchObject({ status: 404, body: { error: "no-project" } });
	});
});

describe("agent metrics (#148): finished messages in a window, by index", () => {
	// An owner of its own: the other cases' messages do not mix in.
	const MO = "u-metrics";
	const mo: Who = { user: MO };
	const MSID = {
		a: "55555555-5555-4555-8555-555555555551",
		b: "55555555-5555-4555-8555-555555555552",
	};
	const now = Date.now();
	const at = (msAgo: number) => new Date(now - msAgo).toISOString();
	const MIN = 60_000;
	const DAY = 86_400_000;
	const usage = (input: number, output: number, model: string, modelTotal: number) =>
		JSON.stringify([
			{
				usage: { inputTokens: input, outputTokens: output, cachedReadTokens: 100, totalTokens: 1 },
				quota: {
					token_count: { totalTokens: 1, inputTokens: input },
					model_usage: [
						{
							model,
							token_count: { inputTokens: modelTotal, cachedWriteTokens: 7, outputTokens: 1 },
						},
					],
				},
			},
		]);

	beforeAll(async () => {
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'metrics', 'x')").run(
			MO,
		);
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p-m', ?, 'M', 'c-pm', 'h')",
		).run(MO);
		for (const [k, sid] of Object.entries(MSID))
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, MO, k, `st-${sid.slice(0, 12)}`);
		await acp.create(MSID.a, MO, "medidor", { projectId: "p-m" });
		await acp.create(MSID.b, MO, "suelto");
		const ins = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts,
				created_at, started_at, finished_at, cancelled_at, usage_json)
			 VALUES (?, 'owner', ?, 'request', 'x', ?, ?, ?, ?, ?, ?, ?)`,
		);
		// medidor, inside 24 h: waits 1/2/3 min, runs 10/20/30 min.
		ins.run(
			MO,
			"medidor",
			"done",
			1,
			at(60 * MIN),
			at(59 * MIN),
			at(49 * MIN),
			null,
			usage(10, 5, "claude-opus-5-5", 50),
		);
		ins.run(
			MO,
			"medidor",
			"done",
			1,
			at(120 * MIN),
			at(118 * MIN),
			at(98 * MIN),
			null,
			usage(20, 6, "claude-opus-5-5", 60),
		);
		ins.run(MO, "medidor", "uncertain", 1, at(200 * MIN), at(197 * MIN), at(167 * MIN), null, null);
		// A requeued run: out of the wait (its created_at is the original one),
		// in the duration, and its interruption counted (requeues = 1).
		const requeued = ins.run(
			MO,
			"medidor",
			"done",
			2,
			at(3 * DAY),
			at(100 * MIN),
			at(95 * MIN),
			null,
			usage(1, 1, "claude-sonnet-5-5", 9),
		);
		db.prepare("UPDATE agent_messages SET requeues = 1 WHERE id = ?").run(requeued.lastInsertRowid);
		// Cancelled before running: in no figure at all.
		ins.run(MO, "medidor", "failed", 0, at(50 * MIN), null, at(40 * MIN), at(40 * MIN), null);
		// Usage without model_usage: counts as missing (one source only).
		ins.run(
			MO,
			"medidor",
			"failed",
			1,
			at(30 * MIN),
			at(29 * MIN),
			at(28 * MIN),
			null,
			JSON.stringify([{ usage: { inputTokens: 5 } }]),
		);
		// Outside 24 h, inside 7 d; and outside 30 d.
		ins.run(
			MO,
			"medidor",
			"done",
			1,
			at(3 * DAY),
			at(3 * DAY - MIN),
			at(3 * DAY - 2 * MIN),
			null,
			null,
		);
		ins.run(
			MO,
			"medidor",
			"done",
			1,
			at(40 * DAY),
			at(40 * DAY - MIN),
			at(40 * DAY - 2 * MIN),
			null,
			null,
		);
		// Not finished: never counted.
		ins.run(MO, "medidor", "running", 1, at(5 * MIN), at(4 * MIN), null, null, null);
		ins.run(MO, "suelto", "done", 1, at(10 * MIN), at(10 * MIN), at(9 * MIN), null, null);
		// Bulk history so the plan is not the one of a near-empty table.
		const bulk = db.prepare(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, finished_at)
			 VALUES (?, 'owner', ?, 'request', 'x', ?, 1, ?, ?, ?)`,
		);
		for (let i = 0; i < 600; i++) {
			const t = at((40 + (i % 300)) * DAY);
			bulk.run(MO, i % 2 ? "medidor" : "suelto", "done", t, t, t);
			bulk.run(MO, "medidor", "pending", at(i * MIN), null, null);
		}
		db.exec("ANALYZE");
	});

	it("v41 is recorded", () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 41").get()).toBeTruthy();
	});

	it("owner only; a bad window or a foreign project is refused", async () => {
		expect((await call(as("solo"), "GET", "/metrics")).status).toBe(403);
		expect((await call(mo, "GET", "/metrics?window=1y")).body).toEqual({ error: "invalid-window" });
		expect((await call(mo, "GET", "/metrics?project=p-1")).status).toBe(404);
		expect((await call(mo, "GET", "/metrics?project=nope")).status).toBe(404);
	});

	it("24 h: finished / failed / uncertain, wait and duration (p50/max), busy time, tokens from model_usage", async () => {
		const r = await call(mo, "GET", "/metrics?window=24h");
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ window: "24h", truncated: false });
		expect(r.body).not.toHaveProperty("days");
		expect(r.body.agents.map((a: { agent: string }) => a.agent)).toEqual(["medidor", "suelto"]);
		const m = r.body.agents[0];
		expect(m).toMatchObject({
			// The cancelled one is in no count.
			finished: 5,
			failed: 1,
			// The one still interrupted and the requeued one that then ended done.
			uncertain: 2,
			// 1, 2, 3 min and the failed one's 1 min; the requeued one is out.
			waitMs: { n: 4, p50: MIN, max: 3 * MIN },
			// 10, 20, 5 and 1 min: the uncertain run's 30 min (to its detection) is out.
			durationMs: { n: 4, p50: 5 * MIN, max: 20 * MIN },
			busyMs: 36 * MIN,
		});
		expect(Object.keys(m).sort()).toEqual(
			[
				"agent",
				"busyMs",
				"durationMs",
				"failed",
				"finished",
				"tokens",
				"uncertain",
				"waitMs",
			].sort(),
		);
		// The totals are the sum of the models; `usage` alone (the failed one) is missing.
		expect(m.tokens).toEqual({
			reported: 3,
			missing: 2,
			input: { sum: 119, n: 3 },
			output: { sum: 3, n: 3 },
			cacheWrite: { sum: 21, n: 3 },
			byModel: [
				{
					model: "claude-opus-5-5",
					input: { sum: 110, n: 2 },
					output: { sum: 2, n: 2 },
					cacheWrite: { sum: 14, n: 2 },
				},
				{
					model: "claude-sonnet-5-5",
					input: { sum: 9, n: 1 },
					output: { sum: 1, n: 1 },
					cacheWrite: { sum: 7, n: 1 },
				},
			],
		});
		// No cost, no quota, no limit, no grand total.
		expect(JSON.stringify(r.body)).not.toMatch(/cost|quota|limit|total/i);
		// An agent with nothing reported: no counters, no byModel.
		expect(r.body.agents[1]).toMatchObject({
			agent: "suelto",
			finished: 1,
			tokens: { reported: 0, missing: 1 },
		});
		expect(Object.keys(r.body.agents[1].tokens).sort()).toEqual(["missing", "reported"]);
	});

	it("7 d: every local day of the range (cut by tz), zeros included, over the same agents", async () => {
		const tz = -180;
		const r = await call(mo, "GET", `/metrics?window=7d&tz=${tz}`);
		expect(r.body.agents[0].finished).toBe(6);
		const day = (ms: number) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);
		const days = r.body.days as Array<{ date: string; finished: number; failed: number }>;
		expect(days[0].date).toBe(day(now - 7 * DAY));
		expect(days.at(-1)?.date).toBe(day(now));
		expect(days).toHaveLength(8);
		for (let i = 1; i < days.length; i++)
			expect(Date.parse(days[i].date) - Date.parse(days[i - 1].date)).toBe(DAY);
		// medidor 6 + suelto 1; failed = failed + interrupted (still uncertain + requeued).
		expect(days.reduce((s, d) => s + d.finished, 0)).toBe(7);
		expect(days.reduce((s, d) => s + d.failed, 0)).toBe(3);
		expect(days.find((d) => d.date === day(now - 3 * DAY + 2 * MIN))?.finished).toBeGreaterThan(0);
		const project = await call(mo, "GET", `/metrics?window=7d&project=p-m&tz=${tz}`);
		expect(
			project.body.days.reduce((s: number, d: { finished: number }) => s + d.finished, 0),
		).toBe(6);
		for (const bad of ["900", "-841", "1.5", "abc", ""])
			expect((await call(mo, "GET", `/metrics?window=7d&tz=${bad}`)).body).toEqual({
				error: "invalid-tz",
			});
	});

	it("days: every calendar day the window touches at tz, the first and last partial; their sum is the agents'", async () => {
		const tz = 330; // +05:30: not a whole hour
		const { AcpMetrics } = await import("./metrics.js");
		// A message finished one second into the window: in the first (partial) day.
		const id = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, finished_at)
					 VALUES (?, 'owner', 'suelto', 'request', 'x', 'done', 1, ?, ?, ?)`,
				)
				.run(MO, at(7 * DAY), at(7 * DAY), at(7 * DAY - 1000)).lastInsertRowid,
		);
		try {
			const day = (ms: number) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);
			for (const [window, len] of [
				["7d", 8],
				["30d", 31],
			] as const) {
				const r = await new AcpMetrics().forOwner(MO, window, { tz }, now);
				const days = r.days ?? [];
				expect(days).toHaveLength(len);
				expect(days[0].date).toBe(day(Date.parse(r.from)));
				expect(days.at(-1)?.date).toBe(day(Date.parse(r.to)));
				expect(days.reduce((s, d) => s + d.finished, 0)).toBe(
					r.agents.reduce((s, a) => s + a.finished, 0),
				);
				expect(days.reduce((s, d) => s + d.failed, 0)).toBe(
					r.agents.reduce((s, a) => s + a.failed + a.uncertain, 0),
				);
				if (window === "7d") expect(days[0].finished).toBeGreaterThan(0);
			}
			// Truncated: days start on the oldest kept row's day.
			const cut = await new AcpMetrics(2).forOwner(MO, "7d", { tz }, now);
			expect(cut.truncated).toBe(true);
			expect(cut.days?.[0].date).toBe(day(Date.parse(cut.from)));
			expect(cut.days?.reduce((s, d) => s + d.finished, 0)).toBe(2);
		} finally {
			db.prepare("DELETE FROM agent_messages WHERE id = ?").run(id);
		}
	});

	it("30 d with a project narrows the agents", async () => {
		const month = await call(mo, "GET", "/metrics?window=30d&project=p-m");
		expect(month.body.agents.map((a: { agent: string }) => a.agent)).toEqual(["medidor"]);
		expect(month.body.agents[0].finished).toBe(6);
		expect(month.body.days).toHaveLength(31);
	});

	it("past the cap the oldest are cut: truncated, and `from` is the oldest row kept", async () => {
		const { AcpMetrics } = await import("./metrics.js");
		const r = await new AcpMetrics(3).forOwner(MO, "24h", {}, now);
		expect(r.truncated).toBe(true);
		// The three newest finished, the cancelled one never counted: 9 min
		// (suelto), 28 and 49 min ago (medidor).
		expect(r.from).toBe(at(49 * MIN));
		expect(r.agents.map((a) => [a.agent, a.finished])).toEqual([
			["medidor", 2],
			["suelto", 1],
		]);
		const whole = await new AcpMetrics().forOwner(MO, "24h", {}, now);
		expect(whole).toMatchObject({ truncated: false, from: at(DAY) });
	});

	it("reads go by index: one range of the owner's on idx_agent_messages_finished", async () => {
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			expect((await call(mo, "GET", "/metrics?window=30d")).status).toBe(200);
		} finally {
			captured = null;
		}
		const plans = got.map((s) => ({
			sql: s.sql.replace(/\s+/g, " ").trim(),
			plan: (
				db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...bindOf(s.params)) as Array<{
					detail: string;
				}>
			).map((r) => r.detail),
		}));
		if (process.env.PLAN_DUMP)
			for (const p of plans) console.log(`${p.sql}\n  ${p.plan.join("\n  ")}\n`);
		const msgs = plans.filter((p) => /FROM agent_messages/.test(p.sql));
		expect(msgs).toHaveLength(1);
		expect(msgs[0].plan).toEqual([
			"SEARCH agent_messages USING INDEX idx_agent_messages_finished (owner_user_id=? AND finished_at>? AND finished_at<?)",
		]);
		const bad = plans.flatMap((p) =>
			p.plan
				.filter((l) => /^SCAN (?!json_each\b|CONSTANT ROW$)/.test(l))
				.map((l) => `${l} ← ${p.sql}`),
		);
		expect(bad).toEqual([]);
	});

	it("is rate limited per owner", async () => {
		let last = 0;
		for (let i = 0; i < 40 && last !== 429; i++)
			last = (await call(mo, "GET", "/metrics?window=24h")).status;
		expect(last).toBe(429);
	});
});

type MessageRowT = import("./agents.js").MessageRow;

describe("#209: an agent's reads end at its life, its project and itself", () => {
	const [PA, PB, PC] = [
		"f3000000-0000-4000-8000-00000000000a",
		"f3000000-0000-4000-8000-00000000000b",
		"f3000000-0000-4000-8000-00000000000c",
	];
	const SIDS = {
		old: "f3000000-0000-4000-8000-000000000001",
		zz: "f3000000-0000-4000-8000-000000000002",
		yy: "f3000000-0000-4000-8000-000000000003",
		xx: "f3000000-0000-4000-8000-000000000004",
	};
	const msg = (
		from: string,
		to: string,
		o: { state?: string; clientId?: string; at?: string } = {},
	) =>
		Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, slot, started_at, attempts, client_id, created_at)
					 VALUES (?, ?, ?, 'request', 'x', ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`,
				)
				.run(OWNER, from, to, o.state ?? "done", o.clientId ?? null, o.at ?? null).lastInsertRowid,
		);
	const agent = async (key: keyof typeof SIDS, name: string, projectId: string) => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(SIDS[key], OWNER, name, `st-${SIDS[key].slice(0, 12)}`);
		const a = await acp.create(SIDS[key], OWNER, name, { projectId });
		tokens[name] = acp.tokenFor(a.agent_id);
		return a;
	};
	const OLD = "2026-01-01T00:00:00.000Z";
	let oldIds: { direct: number; pending: number };

	beforeAll(async () => {
		for (const pid of [PA, PB, PC])
			db.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
			).run(pid, OWNER, pid, `c-${pid}`);
		// An earlier @zz, in PA: a direct message with an attachment, and its own pending request.
		await agent("old", "zz", PA);
		oldIds = {
			direct: msg("owner", "zz", { clientId: "c-iso-old", at: OLD }),
			pending: msg("zz", "yy", { state: "pending", at: OLD }),
		};
		db.prepare("DELETE FROM sessions WHERE session_id = ?").run(SIDS.old);
		await agent("zz", "zz", PB);
		await agent("yy", "yy", PB);
		await agent("xx", "xx", PC);
	});

	it("H2: a name taken again inherits no message (attachments: shared.sqlite.test.ts); the person still sees them all", async () => {
		const run = msg("owner", "zz", { state: "running", clientId: "c-iso-new" });
		const listed = (await call(as("zz"), "GET", "/messages")).body.map((m: { id: number }) => m.id);
		expect(listed).toContain(run);
		expect(listed).not.toContain(oldIds.direct);
		expect(listed).not.toContain(oldIds.pending);
		expect((await call(as("zz"), "GET", `/messages/${oldIds.direct}`)).status).toBe(404);
		expect((await call(as("zz"), "GET", `/messages/${run}`)).status).toBe(200);
		expect((await call(as("zz"), "POST", `/messages/${oldIds.pending}/cancel`, {})).status).toBe(
			404,
		);
		const all = (await call(owner, "GET", "/messages?agent=zz")).body.map(
			(m: { id: number }) => m.id,
		);
		expect(all).toEqual(expect.arrayContaining([oldIds.direct, oldIds.pending, run]));
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(run);
	});

	it("H3: GET /agents shows an agent itself and its project whole, the rest by name and project only", async () => {
		const run = msg("owner", "zz", { state: "running" });
		const rows: Array<Record<string, unknown>> = (await call(as("zz"), "GET", "/agents")).body;
		const by = (n: string) => rows.find((a) => a.name === n) as Record<string, unknown>;
		expect(by("zz")).toHaveProperty("queue");
		expect(by("yy")).toHaveProperty("sessionId");
		expect(by("xx")).toEqual({ name: "xx", projectId: PC });
		expect(by("solo")).toEqual({ name: "solo", projectId: null });
		expect(
			(await call(owner, "GET", "/agents")).body.find((a: { name: string }) => a.name === "xx"),
		).toHaveProperty("queue");
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(run);
	});

	it("H4: archiving a project takes it from its former members' credentials at once", async () => {
		const run = msg("owner", "xx", { state: "running" });
		// The agent's row is in the cache, as a live credential leaves it.
		expect((await call(as("xx"), "GET", `/tasks?project=${PC}`)).status).toBe(200);
		const projectsBase = base.replace(/\/acp$/, "");
		events.length = 0;
		const del = await realFetch(`${projectsBase}/projects/${PC}`, {
			method: "DELETE",
			headers: { "x-test-user": OWNER },
		});
		expect(del.status).toBe(204);
		// Open browsers learn its agents left it without reloading (#1609).
		expect(events).toContainEqual({ owner: OWNER, type: "agents" });
		expect((await call(as("xx"), "GET", `/tasks?project=${PC}`)).status).toBeGreaterThanOrEqual(
			400,
		);
		expect(
			(await call(as("xx"), "GET", "/agents")).body.find((a: { name: string }) => a.name === "xx"),
		).toHaveProperty("projectId", null);
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(run);
	});
});

// The frontend reads these routes through hand-written interfaces in
// frontend/src/api.ts, and the e2e suite answers them from a mock (#353; /agents
// is the case above, #1085). A field the backend renames or drops keeps every
// backend and e2e test green while the UI silently loses it. So what the real
// routes answer is checked against those declarations: every key answered is
// declared, and every field the interface does not mark optional is answered.
describe("contract: what the frontend's types declare is what the routes answer (#353)", () => {
	const PK = "p-k";
	const SIDS: Record<string, string> = {
		kdev: "f1000000-0000-4000-8000-000000000001",
		kqa: "f1000000-0000-4000-8000-000000000002",
	};
	// The ACP area's shapes moved to backend/src/wire.ts (#1519); the rest are still in api.ts.
	const api =
		readFileSync(path.resolve(__dirname, "../../../frontend/src/api.ts"), "utf8") +
		readFileSync(path.resolve(__dirname, "../wire.ts"), "utf8");
	/** An interface's top-level fields (one tab deep): all of them, and the required ones. */
	function fields(name: string): { all: Set<string>; required: Set<string> } {
		const body = new RegExp(
			`^export interface ${name}(?:<\\w+>)? \\{\\n([\\s\\S]*?)^\\}`,
			"m",
		).exec(api)?.[1];
		if (!body) throw new Error(`neither api.ts nor wire.ts has an interface ${name}`);
		const all = new Set<string>();
		const required = new Set<string>();
		for (const m of body.matchAll(/^\t(\w+)(\??):/gm)) {
			all.add(m[1] as string);
			if (!m[2]) required.add(m[1] as string);
		}
		return { all, required };
	}
	function conforms(what: string, obj: unknown, name: string, extra: string[] = []): void {
		expect(obj, what).toBeTypeOf("object");
		const { all, required } = fields(name);
		const keys = Object.keys(obj as object);
		expect(
			keys.filter((k) => !all.has(k) && !extra.includes(k)),
			`${what}: answered but not declared in ${name}`,
		).toEqual([]);
		expect(
			[...required].filter((k) => !keys.includes(k)),
			`${what}: declared required in ${name} but not answered`,
		).toEqual([]);
	}
	let conv: string;
	let taskId: number;

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Contrato', 'c-pk', 'h')",
		).run(PK, OWNER);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const a = await acp.create(sid, OWNER, name, { projectId: PK });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
		const c = await call(owner, "POST", "/conversations", {
			projectId: PK,
			title: "Contrato aguja",
			clientRequestId: "c1000000-0000-4000-8000-000000000001",
		});
		expect(c.status).toBe(201);
		conv = c.body.id;
		// A post, an answered one, and an interrupted one (Pendientes reads it).
		const sent = await call(owner, "POST", "/messages", {
			to: "@kdev",
			body: "revisá la aguja",
			conversationId: conv,
			clientId: "contract-0001",
		});
		expect(sent.status).toBe(201);
		// States written directly: earlier cases leave running messages, and the
		// claim's global cap would refuse a run here; the rows are what is compared.
		await call(owner, "POST", "/messages", {
			to: "@kqa",
			body: "probá la aguja",
			conversationId: conv,
			clientId: "contract-0002",
		});
		const settle = db.prepare(
			"UPDATE agent_messages SET state = ?, started_at = datetime('now'), finished_at = datetime('now'), result_text = ? WHERE client_id = ?",
		);
		settle.run("done", "aguja revisada", "contract-0001");
		settle.run("uncertain", null, "contract-0002");
		const t = await call(as("kdev"), "POST", "/tasks", { title: "Tarea aguja" });
		expect(t.status).toBe(201);
		taskId = t.body.id;
	});

	it("a topic's feed: AcpFeed, its messages, its conversation", async () => {
		const r = await call(owner, "GET", `/conversations/${conv}/feed`);
		expect(r.status).toBe(200);
		conforms("topic feed", r.body, "AcpFeed");
		expect(r.body.messages.length).toBeGreaterThan(0);
		for (const m of r.body.messages) conforms(`message ${m.id}`, m, "AcpMessage");
		conforms("feed.conversation", r.body.conversation, "AcpConversation");
	});

	it("/inbox: AcpInbox, its questions and messages", async () => {
		const r = await call(owner, "GET", "/inbox");
		expect(r.status).toBe(200);
		conforms("inbox", r.body, "AcpInbox");
		expect(r.body.action.interrupted.length).toBeGreaterThan(0);
		for (const m of [...r.body.action.interrupted, ...r.body.results, ...r.body.reports])
			conforms(`inbox message ${m.id}`, m, "AcpMessage");
		for (const q of r.body.action.questions)
			conforms(`inbox question ${q.id}`, q, "AcpQuestion", ["conversation_id", "project_id"]);
	});

	it("/tasks: AcpTaskPage and its tasks", async () => {
		const r = await call(owner, "GET", `/tasks?projectId=${PK}`);
		expect(r.status).toBe(200);
		conforms("task page", r.body, "AcpTaskPage");
		const all = [...r.body.open, ...r.body.done];
		expect(all.map((t: { id: number }) => t.id)).toContain(taskId);
		for (const t of all) conforms(`task ${t.id}`, t, "AcpTask");
	});

	it("/search: SearchResults, each group and its items", async () => {
		const r = await call(owner, "GET", "/search?q=aguja");
		expect(r.status).toBe(200);
		conforms("search", r.body, "SearchResults");
		const items: Array<[string, string]> = [
			["topics", "SearchTopic"],
			["tasks", "SearchTask"],
			["messages", "SearchMessage"],
			["files", "SearchFile"],
		];
		for (const [group, type] of items) {
			conforms(`search.${group}`, r.body[group], "SearchGroup");
			for (const it of r.body[group].items) conforms(`search.${group} item`, it, type);
		}
		for (const group of ["topics", "tasks", "messages"])
			expect(
				r.body[group].items.length,
				`search.${group} found nothing to compare`,
			).toBeGreaterThan(0);
	});
});

describe("one task, one work at a time per agent (#516)", () => {
	const PX = "p-excl";
	const [W1, W2, RW] = ["excl-uno", "excl-dos", "rev-uno"];
	let task = 0;
	const ids: Record<string, string> = {};
	const send = (to: string, work: string | null, extra: Record<string, unknown> = {}) =>
		call(as("jefe"), "POST", "/messages", {
			to,
			body: "x",
			...(work ? { work } : {}),
			task,
			...extra,
		});
	const clear = () =>
		db
			.prepare("DELETE FROM agent_messages WHERE to_id IN ('excl', 'rev') AND task_id = ?")
			.run(task);

	beforeAll(async () => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Excl', 'c-excl', 'h')",
		).run(PX, OWNER);
		for (const [i, name] of ["jefe", "excl", "rev"].entries()) {
			const sid = `cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcd0${i}`;
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${name}`);
			const a = await acp.create(sid, OWNER, name, { projectId: PX });
			tokens[name] = acp.tokenFor(a.agent_id);
			ids[name] = a.agent_id;
		}
		for (const [w, agent, port] of [
			[W1, "excl", 20000],
			[W2, "excl", 20100],
			[RW, "rev", 20000],
		] as const)
			db.prepare(
				"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, ?, ?, ?, ?, ?, 'active', 'owner')",
			).run(OWNER, w, ids[agent], PX, `work/${w}`, port);
		task = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, type, title, status, assignee, reviewer, created_by, updated_by) VALUES (?, ?, 'task', 'Una', 'doing', 'excl', 'rev', 'owner', 'owner')",
				)
				.run(OWNER, PX).lastInsertRowid,
		);
	});

	it("#6524 + #6531 again: 201, then 409 naming the message, its work and since when; the same work, a conversation, the reviewer and the person go through", async () => {
		await inRun("jefe", async () => {
			const first = await send("excl", W1);
			expect(first.status).toBe(201);
			const second = await send("excl", W2);
			expect(second.status).toBe(409);
			expect(second.body).toMatchObject({
				error: "task-running-elsewhere",
				task,
				messageId: first.body.id,
				work: W1,
				state: "pending",
				since: first.body.created_at,
			});
			expect(second.body.message).toMatch(
				new RegExp(
					`ya está en cola en el trabajo ${W1} \\(mensaje #${first.body.id}, desde .+ UTC\\); mandalo ahí`,
				),
			);
			// Nothing written, nothing spent.
			expect(
				db
					.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE to_id = 'excl' AND context = ?")
					.get(W2),
			).toEqual({ n: 0 });
			expect((await send("excl", W1)).status).toBe(201);
			expect((await send("excl", null)).status).toBe(201);
			expect((await send("rev", RW)).status).toBe(201);
		});
		const person = await call(owner, "POST", "/messages", {
			to: "excl",
			body: "x",
			work: W2,
			task,
		});
		expect(person.status).toBe(201);
		clear();
	});

	it("two sends at once to two works: exactly one is written", async () => {
		await inRun("jefe", async () => {
			const both = await Promise.all([send("excl", W1), send("excl", W2)]);
			expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
		});
		expect(
			db
				.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE to_id = 'excl' AND task_id = ?")
				.get(task),
		).toEqual({ n: 1 });
		clear();
	});

	it("once it ended, the task goes to another work; the rule reads by idx_agent_messages_task_active", async () => {
		await inRun("jefe", async () => {
			const first = await send("excl", W1);
			db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(first.body.id);
			expect((await send("excl", W2)).status).toBe(201);
		});
		clear();
		const plan = (
			db
				.prepare(
					`EXPLAIN QUERY PLAN SELECT 1 FROM agent_messages o WHERE o.owner_user_id = ? AND o.task_id = ?
					 AND o.state IN ('pending', 'running') AND o.to_id = ? AND o.context IS NOT NULL AND o.context <> ?`,
				)
				.all(OWNER, task, "excl", W1) as Array<{ detail: string }>
		).map((r) => r.detail);
		expect(plan.join("\n")).toMatch(
			/idx_agent_messages_task_active \(owner_user_id=\? AND task_id=\?\)/,
		);
	});
});

describe("indexed reads: the Manager's GET /changes goes by index (8B, #1082)", () => {
	// Two authorised projects with a history each (topics, board, GitHub, knowledge),
	// and the same in a project it does not read, so a plan bounded by the owner shows.
	const SID_M = "e8b40000-0000-4000-8000-0000000c4a9e";
	const READ = ["p-mgr-a", "p-mgr-b"];
	beforeAll(async () => {
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'gerente', 'st-gerente', 'running')",
		).run(SID_M, OWNER);
		const m = await acp.create(SID_M, OWNER, "gerente", { profile: "manager" });
		tokens.gerente = acp.tokenFor(m.agent_id);
		const t = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
		let i = 0;
		for (const pid of [...READ, "p-mgr-x"]) {
			db.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
			).run(pid, OWNER, `Proyecto ${pid}`, `c-${pid}`);
			if (READ.includes(pid))
				db.prepare("INSERT INTO manager_projects (owner_user_id, project_id) VALUES (?, ?)").run(
					OWNER,
					pid,
				);
			const tasks: number[] = [];
			for (let k = 0; k < 100; k++)
				tasks.push(
					Number(
						db
							.prepare(
								"INSERT INTO tasks (owner_user_id, project_id, title, status, created_by, updated_by) VALUES (?, ?, ?, ?, 'owner', 'owner')",
							)
							.run(OWNER, pid, `t${k}`, ["todo", "doing", "review", "done"][k % 4]).lastInsertRowid,
					),
				);
			const ev = db.prepare(
				"INSERT INTO task_events (owner_user_id, task_id, actor, kind, data, created_at) VALUES (?, ?, 'ana', 'status', '{}', ?)",
			);
			for (let k = 0; k < 1000; k++, i++) ev.run(OWNER, tasks[k % tasks.length], t(i));
			const w = Number(
				db
					.prepare(
						"INSERT INTO external_waits (owner_user_id, project_id, agent, kind, ref, state, expires_at) VALUES (?, ?, 'ana', 'pr-checks', '7', 'open', '2099-01-01T00:00:00.000Z')",
					)
					.run(OWNER, pid).lastInsertRowid,
			);
			const wev = db.prepare(
				"INSERT INTO external_wait_events (owner_user_id, project_id, wait_id, kind, data, created_at) VALUES (?, ?, ?, 'observed', '{}', ?)",
			);
			for (let k = 0; k < 500; k++, i++) wev.run(OWNER, pid, w, t(i));
			for (let c = 0; c < 10; c++) {
				const cid = `e1000000-0000-4000-8000-${pid.slice(-1).charCodeAt(0)}${String(c).padStart(9, "0")}`;
				db.prepare(
					"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash, last_activity_at) VALUES (?, ?, ?, ?, ?, 'h', ?)",
				).run(cid, OWNER, pid, `T${c}`, `cr-${cid}`, t(i + 40));
				const msg = db.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, created_at, finished_at, result_text) VALUES (?, 'owner', 'ana', 'request', 'x', 'done', ?, ?, ?, ?, 'r')",
				);
				for (let k = 0; k < 40; k++, i++) msg.run(OWNER, pid, cid, t(i), t(i + 1));
			}
			for (let k = 0; k < 30; k++, i++)
				db.prepare(
					"INSERT INTO knowledge (owner_user_id, project_id, title, text, category, state, author, updated_by, updated_at) VALUES (?, ?, ?, 'x', 'fact', 'current', 'ana', 'ana', ?)",
				).run(OWNER, pid, `k${k}`, t(i));
		}
	});

	async function changesPlans(path: string): Promise<Array<{ sql: string; plan: string[] }>> {
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		try {
			const r = await call(as("gerente"), "GET", path);
			expect(r.status, JSON.stringify(r.body)).toBe(200);
		} finally {
			captured = null;
		}
		// `runningIn` is the claim guard's primitive every agent write shares (its
		// plan is checked with the claim's); here it only says whether a turn is on.
		return got
			.filter(
				(s) =>
					!/^SELECT m\.\* FROM agent_messages m WHERE m\.owner_user_id = \? AND m\.to_id = \? AND m\.state = 'running'/.test(
						s.sql,
					),
			)
			.map((s) => ({
				sql: s.sql.replace(/\s+/g, " ").trim(),
				plan: (
					db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...bindOf(s.params)) as Array<{
						detail: string;
					}>
				).map((r) => r.detail),
			}));
	}
	// No scan of a history, no read bounded only by the owner — the partial
	// indexes of what waits for the person are bounded by their own predicate,
	// and the owner's projects are a handful — except where AJ
	// §11.1 accepts it: a PERIOD over the board's events (no index by time on
	// purpose until it is measured slow; C7 in manager8b.sqlite.test.ts).
	const BAD =
		/^SCAN (task_events|e|external_wait_events|ev|agent_messages|m|knowledge|shared_files|tasks|conversations|c|q|agent_questions)\b|USING (?:COVERING )?INDEX (?!idx_agent_questions_state|idx_agent_messages_unreviewed|idx_external_waits_held|idx_projects_request|sqlite_autoindex_manager_projects_1)\w+ \(owner_user_id=\?\)$/;
	const bad = (plans: Array<{ sql: string; plan: string[] }>, allowOwnerEvents: boolean) =>
		plans.flatMap((p) =>
			p.plan
				.filter(
					(l) =>
						BAD.test(l) &&
						!(
							allowOwnerEvents &&
							/^SEARCH e USING INDEX idx_task_events_task \(owner_user_id=\?\)$/.test(l)
						),
				)
				.map((l) => `${l}  ←  ${p.sql}`),
		);

	describe.each([
		["without statistics", false],
		["after ANALYZE", true],
	])("%s", (_label, analyze) => {
		beforeAll(() => {
			if (analyze) db.exec("ANALYZE");
		});

		it("since=last with a marker: every history by its id range or its project index", async () => {
			const bound = db
				.prepare(
					"SELECT (SELECT MAX(id) FROM task_events) - 50 AS te, (SELECT MAX(id) FROM external_wait_events) - 50 AS we, (SELECT COALESCE(MAX(id), 0) FROM shared_files) AS sf",
				)
				.get() as { te: number; we: number; sf: number };
			for (const pid of READ) {
				db.prepare(
					"UPDATE manager_projects SET cursor = ?, cursor_at = '2026-01-01T00:00:00.000Z' WHERE owner_user_id = ? AND project_id = ?",
				).run(
					`te=${bound.te};we=${bound.we};sf=${bound.sf};t=2026-01-01T00:00:00.000Z`,
					OWNER,
					pid,
				);
				const plans = await changesPlans(`/changes?project=${pid}&since=last`);
				if (process.env.PLAN_DUMP)
					for (const p of plans) console.log(`${p.sql}\n  ${p.plan.join("\n  ")}\n`);
				expect(bad(plans, false)).toEqual([]);
			}
		});

		it("a period, the first read (no marker) and the overview: the same, but for the board's events by the owner (AJ §11.1)", async () => {
			db.prepare("UPDATE manager_projects SET cursor = NULL WHERE owner_user_id = ?").run(OWNER);
			for (const path of [
				"/changes?project=p-mgr-a&since=2026-01-01T00:00:00Z&until=2026-06-01T00:00:00Z",
				"/changes?project=p-mgr-b&since=last",
				"/changes",
			])
				expect(bad(await changesPlans(path), true), path).toEqual([]);
		});
	});
});

describe("8C base (v68): a Manager's request's way back, its topic, a goal per request and project", () => {
	const PT8 = "p-8t";
	const PA = "p-8a";
	const PB = "p-8b";
	const SIDS: Record<string, string> = {
		mgr8: "8c000000-0000-4000-8000-000000000001",
		arqa: "8c000000-0000-4000-8000-000000000002",
		arqb: "8c000000-0000-4000-8000-000000000003",
	};
	let t: string;
	let x: string;
	let root: number;
	/** A request running in `to`'s session, as the Manager's send of PR 2 will write it (by SQL here). */
	const running = (m: {
		to: string;
		project: string;
		conv: string | null;
		reply?: string | null;
		task?: number | null;
	}) =>
		Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, slot,
						project_id, conversation_id, root_id, depth, reply_conversation_id, task_id)
					 VALUES (?, 'mgr8', ?, 'request', 'encargo', 'running', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, ?, ?, ?, 1, ?, ?)`,
				)
				.run(OWNER, m.to, m.project, m.conv, root, m.reply ?? null, m.task ?? null).lastInsertRowid,
		);
	const repliesOf = (id: number) =>
		db
			.prepare(
				"SELECT to_id, project_id, conversation_id, task_id, root_id, note FROM agent_messages WHERE reply_to = ? AND kind = 'reply'",
			)
			.all(id);
	const settle = (agent: string, id: number, state: string) =>
		call(as(agent), "POST", `/runner/messages/${id}/result`, { state, text: "hecho" });

	beforeAll(async () => {
		for (const [p, name] of [
			[PT8, "Personal"],
			[PA, "Proyecto A"],
			[PB, "Proyecto B"],
		])
			db.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
			).run(p, OWNER, name, `c-${p}`);
		for (const [name, sid] of Object.entries(SIDS)) {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
			const projectId = { mgr8: PT8, arqa: PA, arqb: PB }[name];
			const a = await acp.create(sid, OWNER, name, { projectId });
			tokens[name] = acp.tokenFor(a.agent_id);
		}
		const topic = async (projectId: string, n: number) =>
			(
				await call(owner, "POST", "/conversations", {
					projectId,
					title: `t${n}`,
					clientRequestId: `8c000000-0000-4000-8000-10000000000${n}`,
				})
			).body.id as string;
		t = await topic(PT8, 1);
		x = await topic(PA, 2);
		root = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id) VALUES (?, 'owner', 'mgr8', 'request', 'pedile a A y a B', 'done', ?, ?)",
				)
				.run(OWNER, PT8, t).lastInsertRowid,
		);
		db.prepare("INSERT INTO manager_projects (owner_user_id, project_id) VALUES (?, ?)").run(
			OWNER,
			PA,
		);
	});

	it("v68 is recorded with its indexes; a topic's origin root is unique while live", () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 68").get()).toBeTruthy();
		const idx = (name: string) =>
			(db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string }).sql;
		expect(idx("idx_tasks_origin")).toMatch(/\(owner_user_id, project_id, origin_key\)/);
		expect(idx("idx_agent_messages_reply_conv")).toMatch(/WHERE reply_conversation_id IS NOT NULL/);
		// Asking is off by default (reading and asking are separate); no project has a lead yet.
		expect(
			db
				.prepare("SELECT can_send FROM manager_projects WHERE owner_user_id = ? AND project_id = ?")
				.get(OWNER, PA),
		).toEqual({ can_send: 0 });
		expect(db.prepare("SELECT lead FROM projects WHERE project_id = ?").get(PA)).toEqual({
			lead: null,
		});
		db.prepare("UPDATE conversations SET origin_root_id = ? WHERE id = ?").run(root, x);
		const dup = db.prepare(
			"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash, origin_root_id) VALUES (?, ?, ?, 'otro', ?, 'h', ?)",
		);
		expect(() => dup.run("8c-dup-1", OWNER, PA, "8c-dup-1", root)).toThrow(/UNIQUE/);
		// Another project under the same root, or the first one archived: allowed.
		dup.run("8c-dup-2", OWNER, PB, "8c-dup-2", root);
		db.prepare(
			"UPDATE conversations SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
		).run("8c-dup-2");
		dup.run("8c-dup-3", OWNER, PB, "8c-dup-3", root);
		db.prepare("DELETE FROM conversations WHERE id IN ('8c-dup-2', '8c-dup-3')").run();
	});

	it("the reply goes back to T, in T's project, without the task; only while the project is on the list (reading, not can_send)", async () => {
		const task = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, title, conversation_id, created_by, updated_by) VALUES (?, ?, 'de A', ?, 'owner', 'owner')",
				)
				.run(OWNER, PA, x).lastInsertRowid,
		);
		const sent = running({ to: "arqa", project: PA, conv: x, reply: t, task });
		expect((await settle("arqa", sent, "done")).status).toBe(200);
		expect(repliesOf(sent)).toEqual([
			{
				to_id: "mgr8",
				project_id: PT8,
				conversation_id: t,
				task_id: null,
				root_id: root,
				note: null,
			},
		]);
		expect(
			db
				.prepare(
					"SELECT COUNT(*) AS n FROM agent_messages WHERE conversation_id = ? AND kind = 'reply'",
				)
				.get(x),
		).toEqual({ n: 0 });
		// Revoked: no reply, the result stays on the request, in X.
		db.prepare("DELETE FROM manager_projects WHERE owner_user_id = ? AND project_id = ?").run(
			OWNER,
			PA,
		);
		const late = running({ to: "arqa", project: PA, conv: x, reply: t });
		expect((await settle("arqa", late, "done")).status).toBe(200);
		expect(repliesOf(late)).toEqual([]);
		expect(
			db.prepare("SELECT state, result_text FROM agent_messages WHERE id = ?").get(late),
		).toEqual({
			state: "done",
			result_text: "hecho",
		});
		db.prepare("INSERT INTO manager_projects (owner_user_id, project_id) VALUES (?, ?)").run(
			OWNER,
			PA,
		);
		db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(task);
	});

	it("an unfinished request tells the Manager in T, once", async () => {
		const failing = running({ to: "arqa", project: PA, conv: x, reply: t });
		await call(as("arqa"), "POST", `/runner/messages/${failing}/result`, {
			state: "failed",
			note: "boom",
		});
		expect(repliesOf(failing)).toEqual([
			{
				to_id: "mgr8",
				project_id: PT8,
				conversation_id: t,
				task_id: null,
				root_id: root,
				note: "unfinished:failed",
			},
		]);
	});

	it("T with a request out is in use: archive and delete are 409 request-out until it ends", async () => {
		const out = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, root_id, depth, reply_conversation_id) VALUES (?, 'mgr8', 'arqa', 'request', 'encargo', 'pending', ?, ?, ?, 1, ?)",
				)
				.run(OWNER, PA, x, root, t).lastInsertRowid,
		);
		// The replies of the cases above, read by the Manager.
		db.prepare(
			"UPDATE agent_messages SET state = 'done' WHERE conversation_id = ? AND state = 'pending'",
		).run(t);
		const inUse = { error: "in-use", reasons: ["request-out"] };
		const archive = await call(owner, "POST", `/conversations/${t}/archive`);
		expect([archive.status, archive.body]).toEqual([409, inUse]);
		db.prepare(
			"UPDATE conversations SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
		).run(t);
		const del = await call(owner, "DELETE", `/conversations/${t}`);
		expect([del.status, del.body]).toEqual([409, inUse]);
		db.prepare("UPDATE agent_messages SET state = 'running' WHERE id = ?").run(out);
		expect((await call(owner, "DELETE", `/conversations/${t}`)).status).toBe(409);
		// X, where the request lives, is held by its own message as before.
		expect((await call(owner, "POST", `/conversations/${x}/archive`)).body).toEqual({
			error: "in-use",
			reasons: ["message-active"],
		});
		// Ended (failed, so that no trigger reply lands in T meanwhile): T is free.
		db.prepare("UPDATE agent_messages SET state = 'failed' WHERE id = ?").run(out);
		db.prepare("UPDATE conversations SET archived_at = NULL WHERE id = ?").run(t);
		expect((await call(owner, "POST", `/conversations/${t}/archive`)).status).toBe(200);
		db.prepare("UPDATE conversations SET archived_at = NULL WHERE id = ?").run(t);
	});

	it("request-out reads by its partial index", () => {
		const plan = (
			db
				.prepare(
					`EXPLAIN QUERY PLAN SELECT 1 FROM conversations c WHERE c.owner_user_id = ? AND c.id = ? AND EXISTS (SELECT 1 FROM agent_messages a WHERE a.owner_user_id = c.owner_user_id AND a.reply_conversation_id = c.id
						AND a.state IN ('pending', 'running'))`,
				)
				.all(OWNER, t) as Array<{ detail: string }>
		).map((r) => r.detail);
		expect(plan.join("\n")).toMatch(
			/USING INDEX idx_agent_messages_reply_conv \(owner_user_id=\? AND reply_conversation_id=\?\)/,
		);
	});

	it("one goal per request AND project: A and B under one root get one each; repeating in A gets A's", async () => {
		const toA = running({ to: "arqa", project: PA, conv: x, reply: t });
		const toB = running({ to: "arqb", project: PB, conv: null, reply: t });
		const a = await call(as("arqa"), "POST", "/tasks", { goal: true, title: "Objetivo A" });
		const b = await call(as("arqb"), "POST", "/tasks", { goal: true, title: "Objetivo B" });
		expect([a.status, b.status]).toEqual([201, 201]);
		expect(a.body).toMatchObject({ projectId: PA, originKey: `m:${root}`, coordinator: "arqa" });
		expect(b.body).toMatchObject({ projectId: PB, originKey: `m:${root}`, coordinator: "arqb" });
		const again = await call(as("arqa"), "POST", "/tasks", { goal: true, title: "otra vez" });
		expect(again.status).toBe(200);
		expect(again.body).toMatchObject({ id: a.body.id, existing: true });
		for (const [agent, id] of [
			["arqa", toA],
			["arqb", toB],
		] as const)
			await settle(agent, id, "done");
	});

	it("8C PR 2: the Manager's send and revocation publish their writes, and its new reads go by their indexes", async () => {
		const { AcpConversations } = await import("./conversations.js");
		const conversations = new AcpConversations(acp);
		db.prepare(
			"UPDATE manager_projects SET can_send = 1 WHERE owner_user_id = ? AND project_id = ?",
		).run(OWNER, PA);
		// A person's request of its own: the cases above already gave `root` a topic in A.
		const root = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id) VALUES (?, 'owner', 'mgr8', 'request', 'pedile a A', 'done', ?, ?)",
				)
				.run(OWNER, PT8, t).lastInsertRowid,
		);
		const got: Array<{ sql: string; params: unknown[] }> = [];
		captured = got;
		let sent: Awaited<ReturnType<typeof acp.managerSend>>;
		try {
			const topic = await conversations.originTopic(
				OWNER,
				root,
				PA,
				"Revisá el release\notra línea",
			);
			expect(topic).toMatchObject({
				origin_root_id: root,
				project_id: PA,
				title: "Revisá el release",
			});
			expect((await conversations.originTopic(OWNER, root, PA, "otro título")).id).toBe(topic.id);
			const m = {
				ownerUserId: OWNER,
				from: "mgr8",
				to: "arqa",
				projectId: PA,
				rootId: root,
				conversationId: topic.id,
				again: false,
				type: "consulta" as const,
			};
			sent = await acp.managerSend({
				...m,
				body: "Revisá el release",
				depth: 1,
				clientId: null,
				replyConversationId: t,
				notice: false,
			});
			expect(sent).toMatchObject({
				reply_conversation_id: t,
				conversation_id: topic.id,
				root_id: root,
			});
			// The rule of one per root and project, in the INSERT.
			expect(
				await acp.managerSend({
					...m,
					body: "otra vez",
					depth: 1,
					clientId: null,
					replyConversationId: t,
					notice: false,
				}),
			).toBeNull();
			expect(await acp.managerSendRefusal(m)).toMatchObject({
				reason: "already",
				last: { id: sent?.id },
			});
			expect((await acp.managerRequestsOf(OWNER, "mgr8", root)).map((r) => r.id)).toEqual([
				sent?.id,
			]);
			// This fixture's T is in a common project (a kind is fixed once written): the
			// cards are only a space's, the same 404. Read in manager8c.sqlite.test.ts (E13).
			expect(await acp.encargosOf(OWNER, t)).toBeNull();
			expect(
				(
					await acp.managerEncargos(OWNER, "mgr8", {
						state: "open",
						project: null,
						root: null,
						before: null,
					})
				).encargos.map((e) => e.id),
			).toEqual([sent?.id]);
			db.prepare("DELETE FROM manager_projects WHERE owner_user_id = ? AND project_id = ?").run(
				OWNER,
				PA,
			);
			await acp.revokeManagerRequests(OWNER);
		} finally {
			captured = null;
			db.prepare(
				"INSERT OR IGNORE INTO manager_projects (owner_user_id, project_id) VALUES (?, ?)",
			).run(OWNER, PA);
		}
		expect(
			db.prepare("SELECT state, note FROM agent_messages WHERE id = ?").get(sent?.id as number),
		).toEqual({
			state: "failed",
			note: "manager-revoked",
		});
		const plans = got.map((st) => ({
			sql: st.sql.replace(/\s+/g, " ").trim(),
			plan: (
				db.prepare(`EXPLAIN QUERY PLAN ${st.sql}`).all(...bindOf(st.params)) as Array<{
					detail: string;
				}>
			).map((r) => r.detail),
		}));
		if (process.env.PLAN_DUMP)
			for (const p of plans) console.log(`${p.sql}\n  ${p.plan.join("\n  ")}\n`);
		const touched = plans.filter((p) => /agent_messages|conversations/.test(p.sql));
		expect(touched.length).toBeGreaterThan(5);
		for (const p of touched)
			for (const line of p.plan) {
				// No scan of the messages, and no read bounded only by the owner — but the
				// partial index of the Manager's requests, bounded by its own predicate.
				expect(line, p.sql).not.toMatch(/^SCAN (?:agent_messages|[mor]|x|y|c)\b(?! USING)/);
				// …nor every owner's rows in one state.
				expect(line, p.sql).not.toMatch(/\(state=\?\)$/);
				expect(line, p.sql).not.toMatch(
					/USING (?:COVERING )?INDEX idx_agent_messages_(?!reply_conv)\w+ \(owner_user_id=\?\)$/,
				);
			}
		// The INSERT and both UPDATEs of the revocation are among them (the capture's filter names them).
		expect(
			touched.filter((p) =>
				/^(?:INSERT OR IGNORE INTO agent_messages|UPDATE agent_messages)/.test(p.sql),
			),
		).toHaveLength(4);
		// The rule of one per root and project, in the INSERT, by the root.
		expect(
			touched
				.find((p) => p.sql.startsWith("INSERT OR IGNORE INTO agent_messages"))
				?.plan.join("\n"),
		).toMatch(/SEARCH o USING INDEX idx_agent_messages_root \(owner_user_id=\? AND root_id=\?\)/);
		const all = plans.flatMap((p) => p.plan).join("\n");
		expect(all).toMatch(
			/idx_conversations_origin_root \(owner_user_id=\? AND origin_root_id=\? AND project_id=\?\)/,
		);
		expect(all).toMatch(/idx_agent_messages_root \(owner_user_id=\? AND root_id=\?\)/);
		// The cards of T (encargosOf, whose read the null above does not reach): by T.
		expect(
			(
				db
					.prepare(
						"EXPLAIN QUERY PLAN SELECT m.id FROM agent_messages m WHERE m.owner_user_id = ?1 AND m.reply_conversation_id = ?2 AND m.kind = 'request' ORDER BY m.id LIMIT 200",
					)
					.all(OWNER, t) as Array<{ detail: string }>
			)
				.map((r) => r.detail)
				.join("\n"),
		).toMatch(/idx_agent_messages_reply_conv \(owner_user_id=\? AND reply_conversation_id=\?\)/);
	});
});

describe("every write publishes: who writes agent_messages, agent_questions and acp_agents", () => {
	// The check after each case sees only the paths these cases drive. This one
	// sees the source: a module that starts writing one of the three tables
	// must publish that write through AcpAgents (its `emit`, or a method of
	// its own), get a case above, and be added here saying how it publishes.
	const WRITERS: Record<string, string> = {
		"acp/agents.ts": "AcpAgents itself",
		"acp/conversations.ts": "deleting topics and emptying the Archive: acp.emit 'deleted'",
		"projects/directory.ts":
			"archiving a project unassigns its agents: the route publishes 'agents'",
		"migrations.ts":
			"migrations, before the server listens; the reply trigger, published by settle",
	};
	const WRITE =
		/(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:agent_messages|agent_questions|acp_agents)\b/i;
	it("only the known modules write them", () => {
		const src = path.resolve(__dirname, "..");
		const found = (readdirSync(src, { recursive: true }) as string[])
			.map((f) => f.split(path.sep).join("/"))
			.filter((f) => f.endsWith(".ts") && !/\.(test|testutil|smoke)\.ts$/.test(f))
			.filter((f) => WRITE.test(readFileSync(path.join(src, f), "utf8")))
			.sort();
		expect(found).toEqual(Object.keys(WRITERS).sort());
	});
});
