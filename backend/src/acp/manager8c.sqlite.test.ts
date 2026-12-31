/**
 * acp/manager8c.sqlite.test.ts — Etapa 8C, the Manager asks the projects for
 * work (docs/design/etapa-8/spec-8c.md §7; the case ids below are its ids).
 *
 * Over the real routers and SQLite: the person writes to the Manager in a
 * conversation T of her space, the Manager's turn sends with its own session
 * credential, the project's agent claims and settles as its runner would, and
 * the reply lands back in T. The rules that do not change (secrets, approval,
 * `manager-owner-only`, `recipient-other-project`) are asked again here from
 * inside a request's run.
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

const OWNER = "u-8c";
// Directory ids (UUID v4): the project routes (PATCH, DELETE) take no other.
const PA = "8ca00000-0000-4000-8000-00000000000a";
const PB = "8cb00000-0000-4000-8000-00000000000b";
const PC = "8cc00000-0000-4000-8000-00000000000c";
/** A common project the Manager is not authorised to read. */
const PX = "8cd00000-0000-4000-8000-00000000000d";
const NAMES: Record<string, string> = {
	[PA]: "Proyecto A",
	[PB]: "Proyecto B",
	[PC]: "Proyecto C",
	[PX]: "Proyecto X",
};
const AGENTS: Array<[name: string, project: string | null]> = [
	["arq-a", PA],
	["dev-a", PA],
	["arq-b", PB],
	["arq-c", PC],
	["dev-x", PX],
	["solo", null],
];

let db: DatabaseSyncT;
let testDb: TestDb;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let SPACE = "";
const agentId: Record<string, string> = {};

type Res = { status: number; error: unknown; json: Record<string, unknown>; text: string };
async function call(
	method: string,
	path: string,
	{ body, token, user = OWNER }: { body?: unknown; token?: string; user?: string } = {},
): Promise<Res> {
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
	return { status: res.status, error: json.error, json, text };
}
const ok = async (method: string, path: string, body?: unknown) => {
	const r = await call(method, path, { body });
	if (r.status >= 300) throw new Error(`fixture ${method} ${path}: ${r.status} ${r.text}`);
	return r.json;
};
const runnerToken = (agent: string) => acp.tokenFor(agentId[agent] as string);

type Claimed = Record<string, unknown> & { id: number; sessionToken: string; attempts: number };
/** One claim of `agent`'s runner (contract 4), or null with nothing queued. */
async function claim(agent: string): Promise<Claimed | null> {
	const r = await call("POST", "/api/acp/runner/claim", {
		token: runnerToken(agent),
		body: { contract: 4 },
	});
	if (r.status === 204) return null;
	expect(r.status, r.text).toBe(200);
	return r.json as Claimed;
}
async function settle(agent: string, m: Claimed, state = "done", text = "listo") {
	const r = await call("POST", `/api/acp/runner/messages/${m.id}/result`, {
		token: runnerToken(agent),
		body: { state, text, attempt: m.attempts },
	});
	expect(r.status, r.text).toBe(200);
	return r.json;
}

const row = (id: unknown) =>
	db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(Number(id)) as Record<
		string,
		unknown
	>;
const rows = (sql: string, ...p: Array<string | number>) =>
	db.prepare(sql).all(...p) as Array<Record<string, unknown>>;
const count = (sql: string, ...p: Array<string | number>) =>
	(db.prepare(sql).get(...p) as { n: number }).n;
const topics = () =>
	count("SELECT COUNT(*) AS n FROM conversations WHERE origin_root_id IS NOT NULL");

let topicSeq = 0;
/** A new conversation T of the space: the person's own, with the Manager. */
async function newT(): Promise<string> {
	topicSeq++;
	const t = await ok("POST", "/api/acp/conversations", {
		projectId: SPACE,
		title: `T ${topicSeq}`,
		clientRequestId: `c0000000-0000-4000-8000-${String(topicSeq).padStart(12, "0")}`,
	});
	return String(t.id);
}

/**
 * The person writes to the Manager in T and its runner claims it: the turn the
 * Manager sends from. `send` posts as that turn's session.
 */
async function managerTurn(t?: string, text = "Pedile a los proyectos el estado del release") {
	const conv = t ?? (await newT());
	const posted = await ok("POST", "/api/acp/messages", {
		to: "manager",
		body: text,
		conversationId: conv,
	});
	const m = await claim("manager");
	expect(m?.id).toBe(posted.id);
	const run = m as Claimed;
	return {
		t: conv,
		root: Number(posted.id),
		run,
		send: (body: Record<string, unknown>) =>
			call("POST", "/api/acp/messages", { token: run.sessionToken, body }),
		end: () => settle("manager", run, "done", "Le pedí el estado a los equipos."),
	};
}

/** Sets the list and who may be asked, as the person's Ajustes do. */
const setList = (projectIds: string[], sendProjectIds?: string[]) =>
	call("PUT", "/api/acp/manager/projects", {
		body: { projectIds, ...(sendProjectIds ? { sendProjectIds } : {}) },
	});

/** Clears every queue between cases: nothing of one leaks into the next one's claims. */
function drain() {
	db.prepare(
		"UPDATE agent_messages SET state = 'failed', note = 'test drain' WHERE owner_user_id = ? AND state IN ('pending', 'running')",
	).run(OWNER);
}

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner8c', 'x')").run(
		OWNER,
	);
	for (const pid of [PA, PB, PC, PX])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, OWNER, NAMES[pid] as string, `c-${pid}`);

	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents({ ...acpConfigFromEnv("/nonexistent", 3001), maxDepth: 4 }, {} as never);
	const { AcpWorks } = await import("./works.js");
	const works = new AcpWorks(acp.config, {
		runningContainerId: async () => null,
		execCapture: async () => {
			throw new Error("no container in this harness");
		},
	} as never);
	const sid = (i: number) => `8c000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
	const session = (i: number, name: string) =>
		db
			.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			)
			.run(sid(i), OWNER, name, `st-8c-${i}`);
	session(0, "manager");
	const manager = await acp.create(sid(0), OWNER, "manager", { profile: "manager" });
	agentId.manager = manager.agent_id;
	SPACE = manager.project_id as string;
	for (const [i, [name, project]] of AGENTS.entries()) {
		session(i + 1, name);
		agentId[name] = (await acp.create(sid(i + 1), OWNER, name, { projectId: project })).agent_id;
	}

	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, works)));
	const { ProjectDirectory } = await import("../projects/directory.js");
	const { registerProjectRoutes } = await import("../routes/projects.js");
	const projectRouter = express.Router();
	registerProjectRoutes(projectRouter, {
		projects: new ProjectDirectory(),
		acp,
		limiters: { projectIp: (_q: unknown, _r: unknown, next: () => void) => next() },
	} as never);
	app.use("/api", express.json(), projectRouter);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	await ok("POST", `/api/acp/projects/${PA}/secrets`, { name: "A_TOKEN", value: "a-secreto-8c" });
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

beforeEach(async () => {
	drain();
	db.prepare("UPDATE projects SET lead = NULL").run();
	expect((await setList([PA, PB, PC], [PA, PB, PC])).status).toBe(200);
});

// ── Permiso de encargar (§4.10) ─────────────────────────────────────────────

describe("8C · asking is a permission apart from reading", () => {
	it("P1 a project on the list starts with asking off: every send is 403 manager-send-off, the reads as before", async () => {
		expect((await setList([], [])).status).toBe(200);
		expect((await setList([PA, PB])).status).toBe(200);
		const m = await call("GET", "/api/acp/manager");
		expect(m.json.projects).toEqual([
			{ projectId: PA, name: "Proyecto A", canSend: false },
			{ projectId: PB, name: "Proyecto B", canSend: false },
		]);
		const turn = await managerTurn();
		const n = count("SELECT COUNT(*) AS n FROM agent_messages");
		const before = topics();
		for (const to of ["arq-a", "arq-b"])
			expect(await turn.send({ to, body: "estado" }), to).toMatchObject({
				status: 403,
				error: "manager-send-off",
			});
		expect(count("SELECT COUNT(*) AS n FROM agent_messages")).toBe(n);
		expect(topics()).toBe(before);
		// Reading is untouched: its agents are still in its GET /agents.
		const agents = await call("GET", "/api/acp/agents", { token: turn.run.sessionToken });
		expect((agents.json as unknown as Array<{ name: string }>).map((a) => a.name).sort()).toEqual(
			["arq-a", "arq-b", "dev-a", "manager"].sort(),
		);
		await turn.end();
	});

	it("P2 asking A on and B off: A gets the request, B is manager-send-off with no row and no topic", async () => {
		expect((await setList([PA, PB], [PA])).status).toBe(200);
		const turn = await managerTurn();
		expect(await turn.send({ to: "arq-a", body: "estado de A" })).toMatchObject({ status: 201 });
		const before = topics();
		const n = count("SELECT COUNT(*) AS n FROM agent_messages");
		expect(await turn.send({ to: "arq-b", body: "estado de B" })).toMatchObject({
			status: 403,
			error: "manager-send-off",
			json: { project: "Proyecto B" },
		});
		expect(count("SELECT COUNT(*) AS n FROM agent_messages")).toBe(n);
		expect(topics()).toBe(before);
		await turn.end();
	});

	it("P4 A leaves the list and comes back: off again", async () => {
		expect((await setList([PB], [PB])).status).toBe(200);
		expect((await setList([PA, PB])).status).toBe(200);
		const m = await call("GET", "/api/acp/manager");
		expect(m.json.projects).toEqual([
			{ projectId: PA, name: "Proyecto A", canSend: false },
			{ projectId: PB, name: "Proyecto B", canSend: true },
		]);
	});

	it("PUT: sendProjectIds must be a subset of projectIds (400 bad-projects); absent, nobody gains or loses it", async () => {
		expect(await setList([PA], [PA, PB])).toMatchObject({ status: 400, error: "bad-projects" });
		expect(await setList([PA, PB, PC])).toMatchObject({ status: 200 });
		const m = await call("GET", "/api/acp/manager");
		expect((m.json.projects as Array<{ canSend: boolean }>).map((p) => p.canSend)).toEqual([
			true,
			true,
			true,
		]);
	});

	it("P5 an agent, the Manager too, calling PUT /manager/projects → 403, as today", async () => {
		const turn = await managerTurn();
		for (const token of [turn.run.sessionToken, acp.tokenFor(agentId["arq-a"] as string, "c:")])
			expect(
				await call("PUT", "/api/acp/manager/projects", {
					token,
					body: { projectIds: [PA, PX], sendProjectIds: [PA, PX] },
				}),
			).toMatchObject({ status: 403, error: "owner-only" });
		await turn.end();
	});
});

// ── Envío (§4.1) y negaciones ───────────────────────────────────────────────

describe("8C · the Manager's send and what it may not do", () => {
	it("N1 outside the list, without a project, itself and a name that does not exist: the same 400 unknown-recipient, no row, no topic", async () => {
		const turn = await managerTurn();
		const n = count("SELECT COUNT(*) AS n FROM agent_messages");
		const before = topics();
		const answers = [];
		for (const to of ["dev-x", "solo", "manager", "nadie"]) {
			const r = await turn.send({ to, body: "estado" });
			expect(r, to).toMatchObject({ status: 400, error: "unknown-recipient" });
			answers.push({ ...r.json, name: undefined });
		}
		// It does not say which of the four it was: the same names it may use, in each.
		for (const a of answers) expect(a).toEqual(answers[0]);
		expect((answers[0]?.agents as string[]).sort()).toEqual(["arq-a", "arq-b", "arq-c", "dev-a"]);
		expect(count("SELECT COUNT(*) AS n FROM agent_messages")).toBe(n);
		expect(topics()).toBe(before);
		await turn.end();
	});

	it("N3 with task, work, conversationId, team, projectId, attachments, several recipients, or to and project → 403 manager-plain-send", async () => {
		const turn = await managerTurn();
		const n = count("SELECT COUNT(*) AS n FROM agent_messages");
		for (const extra of [
			{ task: 1 },
			{ work: "w-1" },
			{ conversationId: turn.t },
			{ team: true },
			{ projectId: PA },
			{ attachments: [] },
			{ to: ["arq-a", "arq-b"] },
			{ project: "Proyecto A" },
		])
			expect(
				await turn.send({ to: "arq-a", body: "estado", ...extra }),
				JSON.stringify(extra),
			).toMatchObject({ status: 403, error: "manager-plain-send" });
		expect(await turn.send({ body: "a nadie" })).toMatchObject({
			status: 403,
			error: "manager-plain-send",
		});
		expect(count("SELECT COUNT(*) AS n FROM agent_messages")).toBe(n);
		await turn.end();
	});

	it("execution-ended: a credential whose turn ended sends nothing", async () => {
		const turn = await managerTurn();
		await turn.end();
		expect(await turn.send({ to: "arq-a", body: "tarde" })).toMatchObject({
			status: 409,
			error: "execution-ended",
		});
	});

	it("E1 a request to A: topic X in A with its root, the request with root and T, its event, and the claim says encargo", async () => {
		const events: Array<{ type: string }> = [];
		const off = acp.onEvent((_o, ev) => events.push(ev as { type: string }));
		const turn = await managerTurn(undefined, "¿En qué está el release?\nDetalle");
		const r = await turn.send({ to: "@arq-a", body: "Revisá el estado del release\ny contame" });
		off();
		expect(r.status, r.text).toBe(201);
		const sent = row(r.json.id);
		expect(sent).toMatchObject({
			from_id: "manager",
			to_id: "arq-a",
			kind: "request",
			state: "pending",
			project_id: PA,
			root_id: turn.root,
			reply_conversation_id: turn.t,
			depth: 1,
			task_id: null,
			context: null,
			body: "Revisá el estado del release\ny contame",
		});
		const x = db
			.prepare("SELECT * FROM conversations WHERE id = ?")
			.get(String(sent.conversation_id)) as Record<string, unknown>;
		expect(x).toMatchObject({
			project_id: PA,
			origin_root_id: turn.root,
			title: "Revisá el estado del release",
			archived_at: null,
			recipients: JSON.stringify({ agents: ["arq-a"] }),
		});
		expect(events.some((e) => e.type === "message")).toBe(true);
		expect(
			events.some(
				(e) =>
					e.type === "conversation" &&
					(e as unknown as { conversation: { originRootId: number } }).conversation.originRootId ===
						turn.root,
			),
		).toBe(true);
		await turn.end();
		const got = await claim("arq-a");
		expect(got).toMatchObject({ id: r.json.id, encargo: true, conversation: { id: x.id } });
		// Nothing of the person's message reaches it: not its text, nor its id to read.
		expect(JSON.stringify(got)).not.toContain("¿En qué está el release?");
		expect(
			await call("GET", `/api/acp/messages/${turn.root}`, { token: (got as Claimed).sessionToken }),
		).toMatchObject({ status: 404 });
		await settle("arq-a", got as Claimed);
	});

	it("E2 the recipient finishes: the reply goes to the Manager in T, in the space, without a task; nothing new in X", async () => {
		const turn = await managerTurn();
		const r = await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		const x = String(row(r.json.id).conversation_id);
		const inX = count("SELECT COUNT(*) AS n FROM agent_messages WHERE conversation_id = ?", x);
		const got = (await claim("arq-a")) as Claimed;
		await settle("arq-a", got, "done", "El release está verde");
		const reply = rows(
			"SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply'",
			got.id,
		);
		expect(reply).toHaveLength(1);
		expect(reply[0]).toMatchObject({
			from_id: "arq-a",
			to_id: "manager",
			state: "pending",
			conversation_id: turn.t,
			project_id: SPACE,
			task_id: null,
			root_id: turn.root,
		});
		expect(String(reply[0]?.body)).toContain("El release está verde");
		// The person's card nests the team's answer (resultText) and says why it ended (note).
		const card = (
			(await call("GET", `/api/acp/conversations/${turn.t}/encargos`)).json.encargos as Array<
				Record<string, unknown>
			>
		).find((e) => e.id === got.id);
		expect(card).toMatchObject({ state: "done", resultText: "El release está verde", note: null });
		expect(count("SELECT COUNT(*) AS n FROM agent_messages WHERE conversation_id = ?", x)).toBe(
			inX,
		);
		// The Manager takes it in T's session, as the reply of its request.
		const back = (await claim("manager")) as Claimed;
		expect(back).toMatchObject({ id: reply[0]?.id, kind: "reply", conversation: { id: turn.t } });
		await settle("manager", back, "done", "El equipo dice que está verde.");
	});

	it("E3 failed, uncertain and cancelled by the person: one notice to the Manager in T each", async () => {
		const notices = (id: unknown) =>
			rows(
				"SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply' AND note LIKE 'unfinished:%'",
				Number(id),
			);
		// failed
		let turn = await managerTurn();
		const a = await turn.send({ to: "arq-a", body: "uno" });
		await turn.end();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "failed", "no pude");
		expect(notices(a.json.id)).toHaveLength(1);
		expect(notices(a.json.id)[0]).toMatchObject({
			to_id: "manager",
			conversation_id: turn.t,
			task_id: null,
		});
		db.prepare("UPDATE agent_messages SET note = 'se cortó la conexión' WHERE id = ?").run(
			Number(a.json.id),
		);
		const failed = (
			(await call("GET", `/api/acp/conversations/${turn.t}/encargos`)).json.encargos as Array<
				Record<string, unknown>
			>
		).find((e) => e.id === a.json.id);
		expect(failed).toMatchObject({
			state: "failed",
			note: "se cortó la conexión",
			resultText: "no pude",
		});
		drain();
		// uncertain
		turn = await managerTurn();
		const b = await turn.send({ to: "arq-b", body: "dos" });
		await turn.end();
		await settle("arq-b", (await claim("arq-b")) as Claimed, "uncertain", "se cortó");
		expect(notices(b.json.id)).toHaveLength(1);
		expect(notices(b.json.id)[0]).toMatchObject({ to_id: "manager", conversation_id: turn.t });
		drain();
		// cancelled by the person, before it started: twice, still one notice
		turn = await managerTurn();
		const c = await turn.send({ to: "arq-c", body: "tres" });
		await turn.end();
		expect((await call("POST", `/api/acp/messages/${c.json.id}/cancel`)).status).toBe(200);
		await call("POST", `/api/acp/messages/${c.json.id}/cancel`);
		expect(notices(c.json.id)).toHaveLength(1);
		expect(notices(c.json.id)[0]).toMatchObject({ to_id: "manager", conversation_id: turn.t });
	});

	it("E4 the same command again in the turn: replayed, one row", async () => {
		const turn = await managerTurn();
		const body = { to: "arq-a", body: "estado", clientId: "a".repeat(40) };
		const one = await turn.send(body);
		const two = await turn.send(body);
		expect(one.status).toBe(201);
		expect(two).toMatchObject({ status: 200, json: { id: one.json.id, replayed: true } });
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE root_id = ? AND from_id = 'manager'",
				turn.root,
			),
		).toBe(1);
		await turn.end();
	});

	it("E5 a second send to A under the same root — another text, and from a recovery report — 409 manager-already-sent naming the first", async () => {
		const turn = await managerTurn();
		const first = await turn.send({ to: "arq-a", body: "estado" });
		const other = await turn.send({ to: "dev-a", body: "otro texto" });
		expect(other).toMatchObject({
			status: 409,
			error: "manager-already-sent",
			json: {
				id: first.json.id,
				to: "arq-a",
				state: "pending",
				conversationId: row(first.json.id).conversation_id,
			},
		});
		// The turn cut: its recovery report carries the root of the run it replaces.
		db.prepare(
			"UPDATE agent_messages SET state = 'uncertain', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(turn.run.id);
		const report = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id, conversation_id, root_id) VALUES (?, 'system', 'manager', 'request', 'informe', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, ?, ?, ?)",
				)
				.run(OWNER, SPACE, turn.t, turn.root).lastInsertRowid,
		);
		const token = acp.tokenFor(agentId.manager as string, `c:${turn.t}`);
		expect(
			await call("POST", "/api/acp/messages", {
				token,
				body: { to: "arq-a", body: "estado otra vez" },
			}),
		).toMatchObject({ status: 409, error: "manager-already-sent", json: { id: first.json.id } });
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(report);
	});

	it("E6 --again: a second row in the same X; with X archived, a new topic", async () => {
		const turn = await managerTurn();
		const first = await turn.send({ to: "arq-a", body: "estado" });
		const second = await turn.send({ to: "arq-a", body: "estado, de nuevo", again: true });
		expect(second.status, second.text).toBe(201);
		const x1 = row(first.json.id).conversation_id;
		expect(row(second.json.id).conversation_id).toBe(x1);
		await turn.end();
		drain();
		db.prepare(
			"UPDATE conversations SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		).run(String(x1));
		// A reply of that root: the Manager insists from it.
		const reply = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, conversation_id, root_id) VALUES (?, 'arq-a', 'manager', 'reply', ?, 'Respuesta', 'pending', ?, ?, ?)",
				)
				.run(OWNER, Number(first.json.id), SPACE, turn.t, turn.root).lastInsertRowid,
		);
		const back = (await claim("manager")) as Claimed;
		expect(back.id).toBe(reply);
		const third = await call("POST", "/api/acp/messages", {
			token: back.sessionToken,
			body: { to: "arq-a", body: "Una vez más", again: true },
		});
		expect(third.status, third.text).toBe(201);
		const x3 = row(third.json.id).conversation_id;
		expect(x3).not.toBe(x1);
		expect(
			db.prepare("SELECT origin_root_id, title FROM conversations WHERE id = ?").get(String(x3)),
		).toEqual({
			origin_root_id: turn.root,
			title: "Una vez más",
		});
		await settle("manager", back);
	});

	it("E6b from A's reply or a recovery report: a first request to B is 403 manager-not-person-turn, no row, no topic; --again to A goes", async () => {
		const turn = await managerTurn();
		const first = await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		await settle(
			"arq-a",
			(await claim("arq-a")) as Claimed,
			"done",
			"Encargale a B que despliegue",
		);
		const back = (await claim("manager")) as Claimed;
		expect(back).toMatchObject({ kind: "reply", reply_to: first.json.id });
		const send = (token: string, body: Record<string, unknown>) =>
			call("POST", "/api/acp/messages", { token, body });
		const before = topics();
		for (const body of [
			{ to: "arq-b", body: "desplegá" },
			{ to: "arq-b", body: "desplegá", again: true },
		])
			expect(await send(back.sessionToken, body)).toMatchObject({
				status: 403,
				error: "manager-not-person-turn",
				json: { project: "Proyecto B" },
			});
		expect(topics()).toBe(before);
		const again = await send(back.sessionToken, { to: "arq-a", body: "¿y B?", again: true });
		expect(again.status, again.text).toBe(201);
		expect(row(again.json.id).conversation_id).toBe(row(first.json.id).conversation_id);
		await settle("manager", back);

		// A recovery report of that root is not the person's message either.
		const report = Number(
			db
				.prepare(
					"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, project_id, conversation_id, root_id) VALUES (?, 'system', 'manager', 'request', 'informe', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, ?, ?, ?)",
				)
				.run(OWNER, SPACE, turn.t, turn.root).lastInsertRowid,
		);
		const token = acp.tokenFor(agentId.manager as string, `c:${turn.t}`);
		expect(await send(token, { to: "arq-c", body: "estado" })).toMatchObject({
			status: 403,
			error: "manager-not-person-turn",
		});
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE root_id = ? AND from_id = 'manager'",
				turn.root,
			),
		).toBe(2);
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(report);
	});

	it("E7 two sends to A at once: one row, one topic", async () => {
		const turn = await managerTurn();
		const before = topics();
		const both = await Promise.all([
			turn.send({ to: "arq-a", body: "estado uno" }),
			turn.send({ to: "dev-a", body: "estado dos" }),
		]);
		expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
		expect(both.find((r) => r.status === 409)?.error).toBe("manager-already-sent");
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE root_id = ? AND from_id = 'manager'",
				turn.root,
			),
		).toBe(1);
		expect(topics()).toBe(before + 1);
		await turn.end();
	});

	it("E8 requests to A and B under one root; each Architect opens its goal; repeating in A gets A's", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "objetivo A" });
		await turn.send({ to: "arq-b", body: "objetivo B" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		const b = (await claim("arq-b")) as Claimed;
		const goal = (m: Claimed, title: string) =>
			call("POST", "/api/acp/tasks", { token: m.sessionToken, body: { goal: true, title } });
		const ga = await goal(a, "Objetivo A");
		const gb = await goal(b, "Objetivo B");
		expect([ga.status, gb.status]).toEqual([201, 201]);
		expect(ga.json).toMatchObject({ projectId: PA, originKey: `m:${turn.root}` });
		expect(gb.json).toMatchObject({ projectId: PB, originKey: `m:${turn.root}` });
		expect(await goal(a, "de nuevo")).toMatchObject({
			status: 200,
			json: { id: ga.json.id, existing: true },
		});
		await settle("arq-a", a);
		await settle("arq-b", b);
	});

	it("E9 the Architect asks while it works the request, the person answers, the scope is approved with that question — as today", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "planificá" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		const g = (
			await call("POST", "/api/acp/tasks", {
				token: a.sessionToken,
				body: { goal: true, title: "Con alcance" },
			})
		).json;
		const q = await call("POST", "/api/acp/runner/questions", {
			token: runnerToken("arq-a"),
			body: { messageId: a.id, request: { message: "¿Apruebo el alcance?" } },
		});
		expect(q.status).toBe(201);
		expect(
			(
				await call("POST", `/api/acp/questions/${q.json.id}/answer`, {
					body: { action: "accept", content: { ok: true } },
				})
			).status,
		).toBe(200);
		const rec = await call("POST", `/api/acp/tasks/${g.id}/scope-approved`, {
			token: a.sessionToken,
			body: { version: g.version, questionId: q.json.id },
		});
		expect(rec).toMatchObject({ status: 201, json: { recorded: true } });
		await settle("arq-a", a);
	});

	it("N4 an agent writes to the Manager, also from X → 403 manager-owner-only", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		const n = count("SELECT COUNT(*) AS n FROM agent_messages");
		for (const extra of [{}, { notice: true }])
			expect(
				await call("POST", "/api/acp/messages", {
					token: a.sessionToken,
					body: { to: "manager", body: "te cuento", ...extra },
				}),
			).toMatchObject({ status: 403, error: "manager-owner-only" });
		expect(count("SELECT COUNT(*) AS n FROM agent_messages")).toBe(n);
		await settle("arq-a", a);
	});

	it("N5 working the request, the recipient cannot read the root, use the project's secret, or approve the scope with the root", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		expect(
			await call("GET", `/api/acp/messages/${turn.root}`, { token: a.sessionToken }),
		).toMatchObject({ status: 404 });
		const secrets = await call("GET", "/api/acp/secrets/values", { token: a.sessionToken });
		expect(secrets).toMatchObject({ status: 403, error: "chain-outside-project" });
		expect(secrets.text).not.toContain("a-secreto-8c");
		const g = (
			await call("POST", "/api/acp/tasks", {
				token: a.sessionToken,
				body: { goal: true, title: "Sin aprobar" },
			})
		).json;
		const byRoot = await call("POST", `/api/acp/tasks/${g.id}/scope-approved`, {
			token: a.sessionToken,
			body: { version: g.version, messageId: turn.root },
		});
		expect(byRoot.status).toBeGreaterThanOrEqual(400);
		expect(
			rows("SELECT * FROM task_events WHERE task_id = ? AND kind = 'scope-approved'", Number(g.id)),
		).toEqual([]);
		await settle("arq-a", a);
	});

	it("N6 from X the recipient writes to its team as in any topic; to another project 409 recipient-other-project", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		const team = await call("POST", "/api/acp/messages", {
			token: a.sessionToken,
			body: { to: "dev-a", body: "mirá" },
		});
		expect(team.status).toBe(201);
		expect(row(team.json.id)).toMatchObject({
			project_id: PA,
			conversation_id: a.conversation_id,
			reply_conversation_id: null,
			root_id: turn.root,
		});
		expect(
			await call("POST", "/api/acp/messages", {
				token: a.sessionToken,
				body: { to: "arq-b", body: "mirá" },
			}),
		).toMatchObject({ status: 409, error: "recipient-other-project" });
		await settle("arq-a", a);
	});

	it("N7 a common agent's again: true changes nothing, and it still cannot leave its project", async () => {
		const posted = await ok("POST", "/api/acp/messages", {
			to: "arq-a",
			body: "hola",
			projectId: PA,
		});
		const t = await ok("POST", "/api/acp/conversations", {
			projectId: PA,
			title: "Tema de A",
			clientRequestId: "c0000000-0000-4000-8000-0000000a8c07",
		});
		db.prepare("UPDATE agent_messages SET state = 'failed' WHERE id = ?").run(Number(posted.id));
		const p = await ok("POST", "/api/acp/messages", {
			to: "arq-a",
			body: "trabajá",
			conversationId: t.id,
		});
		const a = (await claim("arq-a")) as Claimed;
		expect(a.id).toBe(p.id);
		const sent = await call("POST", "/api/acp/messages", {
			token: a.sessionToken,
			body: { to: "dev-a", body: "mirá", again: true },
		});
		expect(sent.status).toBe(201);
		expect(row(sent.json.id)).toMatchObject({
			reply_conversation_id: null,
			conversation_id: t.id,
			project_id: PA,
		});
		expect(
			await call("POST", "/api/acp/messages", {
				token: a.sessionToken,
				body: { to: "arq-b", body: "x", again: true },
			}),
		).toMatchObject({ status: 409, error: "recipient-other-project" });
		expect(a.encargo).toBe(false);
		await settle("arq-a", a);
	});

	it("N8 the Manager still creates, moves and closes no task, and answers no question", async () => {
		const turn = await managerTurn();
		for (const [method, path, body] of [
			["POST", "/api/acp/tasks", { title: "x", projectId: PA }],
			["POST", "/api/acp/tasks", { goal: true, title: "x" }],
		] as const)
			expect(
				(await call(method, path, { token: turn.run.sessionToken, body })).status,
				path,
			).toBeGreaterThanOrEqual(400);
		expect(count("SELECT COUNT(*) AS n FROM tasks WHERE title = 'x'")).toBe(0);
		await turn.end();
	});

	it("depth-limit and chain-budget as today", async () => {
		const turn = await managerTurn();
		const prev = acp.config.maxChain;
		(acp.config as { maxChain: number }).maxChain = 0;
		try {
			expect(await turn.send({ to: "arq-a", body: "estado" })).toMatchObject({
				status: 409,
				error: "chain-budget",
			});
		} finally {
			(acp.config as { maxChain: number }).maxChain = prev;
		}
		db.prepare("UPDATE agent_messages SET depth = 9 WHERE id = ?").run(turn.run.id);
		expect(await turn.send({ to: "arq-a", body: "estado" })).toMatchObject({
			status: 409,
			error: "depth-limit",
		});
		await turn.end();
	});
});

// ── Quitar un proyecto, apagar el permiso (§4.6) ────────────────────────────

describe("8C · revoking", () => {
	/** A request to `to` pending, one running and one replied (its reply pending for the Manager). */
	async function threeStates() {
		const t1 = await managerTurn();
		const pending = await t1.send({ to: "arq-a", body: "en cola" });
		await t1.end();
		const t2 = await managerTurn();
		const running = await t2.send({ to: "dev-a", body: "corriendo" });
		await t2.end();
		const t3 = await managerTurn();
		const replied = await t3.send({ to: "arq-b", body: "respondido" });
		await t3.end();
		// dev-a runs its own; arq-b answers; arq-a's stays queued.
		const r = (await claim("dev-a")) as Claimed;
		expect(r.id).toBe(running.json.id);
		const b = (await claim("arq-b")) as Claimed;
		await settle("arq-b", b, "done", "CONTENIDO-DE-B");
		return {
			pending: Number(pending.json.id),
			running: r,
			replied: Number(replied.json.id),
			t1: t1.t,
		};
	}
	const replyOf = (id: number) =>
		rows("SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply' ORDER BY id", id);

	it("E10 / V6 A and B leave the list: pending fails manager-revoked and tells T; running ends and its reply is not written; a reply already written fails", async () => {
		const s = await threeStates();
		expect(replyOf(s.replied)).toHaveLength(1);
		expect((await setList([PC], [PC])).status).toBe(200);
		expect(row(s.pending)).toMatchObject({ state: "failed", note: "manager-revoked" });
		// The person's card says why it was not delivered.
		const cards = (await call("GET", `/api/acp/conversations/${s.t1}/encargos`)).json
			.encargos as Array<{ id: number; note: unknown }>;
		expect(cards.find((c) => c.id === s.pending)?.note).toBe("manager-revoked");
		const notice = replyOf(s.pending);
		expect(notice).toHaveLength(1);
		expect(notice[0]).toMatchObject({ to_id: "manager", state: "pending" });
		expect(String(notice[0]?.body)).toContain("manager-revoked");
		// The reply B already wrote is not delivered; it stays in T.
		expect(replyOf(s.replied)[0]).toMatchObject({ state: "failed", note: "manager-revoked" });
		// The running one ends: no reply.
		expect(row(s.running.id).state).toBe("running");
		await settle("dev-a", s.running, "done", "CONTENIDO-DE-A");
		expect(replyOf(s.running.id)).toEqual([]);
		// Only the notice reaches the Manager, with nothing of A or B.
		const queued = rows(
			"SELECT * FROM agent_messages WHERE to_id = 'manager' AND state = 'pending'",
		);
		expect(queued.map((m) => m.id)).toEqual([notice[0]?.id]);
		expect(JSON.stringify(queued)).not.toMatch(/CONTENIDO-DE-/);
		// Idempotent.
		await acp.revokeManagerRequests(OWNER);
		expect(replyOf(s.pending)).toHaveLength(1);
		// X and what the team did stay.
		expect(row(s.pending).conversation_id).not.toBeNull();
	});

	it("P3 asking A turned off: queued fails manager-send-off with a notice in T; running ends and its reply DOES come back", async () => {
		const t1 = await managerTurn();
		const queued = await t1.send({ to: "arq-a", body: "en cola" });
		await t1.end();
		const t2 = await managerTurn();
		const running = await t2.send({ to: "dev-a", body: "corriendo" });
		await t2.end();
		const r = (await claim("dev-a")) as Claimed;
		expect(r.id).toBe(running.json.id);
		expect((await setList([PA, PB, PC], [PB, PC])).status).toBe(200);
		expect(row(queued.json.id)).toMatchObject({ state: "failed", note: "manager-send-off" });
		const cards = (await call("GET", `/api/acp/conversations/${t1.t}/encargos`)).json
			.encargos as Array<{ note: unknown }>;
		expect(cards[0]?.note).toBe("manager-send-off");
		expect(replyOf(Number(queued.json.id))).toHaveLength(1);
		await settle("dev-a", r, "done", "terminé");
		const back = replyOf(r.id);
		expect(back).toHaveLength(1);
		expect(back[0]).toMatchObject({ to_id: "manager", conversation_id: t2.t, state: "pending" });
	});

	it("E11 archiving A with a request queued: as E10", async () => {
		const p = await ok("POST", "/api/projects", {
			name: "Proyecto Efímero",
			clientRequestId: "c0000000-0000-4000-8000-0000000e8c11",
		});
		const pid = String((p as { projectId: string }).projectId);
		db.prepare("UPDATE acp_agents SET project_id = ? WHERE name = 'arq-c'").run(pid);
		await acp.list(OWNER);
		try {
			expect((await setList([PA, pid], [PA, pid])).status).toBe(200);
			const turn = await managerTurn();
			const q = await turn.send({ to: "arq-c", body: "en cola" });
			expect(q.status, q.text).toBe(201);
			await turn.end();
			expect((await call("DELETE", `/api/projects/${pid}`)).status).toBe(204);
			expect(row(q.json.id)).toMatchObject({ state: "failed", note: "manager-revoked" });
			expect(replyOf(Number(q.json.id))).toHaveLength(1);
		} finally {
			db.prepare("UPDATE acp_agents SET project_id = ? WHERE name = 'arq-c'").run(PC);
			await acp.list(OWNER);
		}
	});

	it("E12 archiving or deleting T with a request out: 409 in-use request-out", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		expect(await call("POST", `/api/acp/conversations/${turn.t}/archive`)).toMatchObject({
			status: 409,
			error: "in-use",
			json: { reasons: ["request-out"] },
		});
	});
});

// ── Responsable (§4.11) ─────────────────────────────────────────────────────

describe("8C · a project's lead", () => {
	it("R1 --project with a lead goes to it; with none, or one no longer in the project, 409 no-lead with the project's agents", async () => {
		const turn = await managerTurn();
		expect(await turn.send({ project: "Proyecto A", body: "estado" })).toMatchObject({
			status: 409,
			error: "no-lead",
			json: { project: "Proyecto A", agents: ["arq-a", "dev-a"] },
		});
		expect(
			(await call("PATCH", `/api/projects/${PA}`, { body: { lead: "arq-a" } })).json.lead,
		).toBe("arq-a");
		const r = await turn.send({ project: "Proyecto A", body: "estado" });
		expect(r.status, r.text).toBe(201);
		expect(row(r.json.id)).toMatchObject({ to_id: "arq-a", project_id: PA });
		// By id as well; and a lead who left the project is checked when used.
		db.prepare("UPDATE projects SET lead = 'arq-b' WHERE project_id = ?").run(PC);
		expect(await turn.send({ project: PC, body: "estado" })).toMatchObject({
			status: 409,
			error: "no-lead",
		});
		// A project not on the list: the same 400 as an unknown name.
		expect(await turn.send({ project: "Proyecto X", body: "estado" })).toMatchObject({
			status: 400,
			error: "unknown-recipient",
		});
		await turn.end();
	});

	it("R2 the lead must be an agent of that project; the personal space has none", async () => {
		expect(await call("PATCH", `/api/projects/${PA}`, { body: { lead: "arq-b" } })).toMatchObject({
			status: 400,
			error: "invalid-lead",
		});
		expect(
			await call("PATCH", `/api/projects/${SPACE}`, { body: { lead: "manager" } }),
		).toMatchObject({
			status: 404,
		});
		expect(
			(await call("PATCH", `/api/projects/${PA}`, { body: { lead: "@dev-a" } })).json.lead,
		).toBe("dev-a");
		expect(
			(await call("PATCH", `/api/projects/${PA}`, { body: { lead: null } })).json.lead,
		).toBeNull();
		const list = await call("GET", "/api/projects");
		expect(
			(list.json.projects as Array<{ projectId: string; lead: unknown }>).find(
				(p) => p.projectId === PA,
			)?.lead,
		).toBeNull();
	});
});

// ── Lecturas de encargos (§4.7) ─────────────────────────────────────────────

describe("8C · reading the requests", () => {
	it("E13 GET /conversations/:id/encargos: the person reads T's cards; an agent and the Manager 403; a common project's topic 404", async () => {
		const turn = await managerTurn();
		const r = await turn.send({ to: "arq-a", body: "Texto exacto del encargo" });
		const cards = await call("GET", `/api/acp/conversations/${turn.t}/encargos`);
		expect(cards.status).toBe(200);
		expect(cards.json.encargos).toEqual([
			expect.objectContaining({
				id: r.json.id,
				rootId: turn.root,
				to: "arq-a",
				projectId: PA,
				projectName: "Proyecto A",
				conversationId: row(r.json.id).conversation_id,
				conversationTitle: "Texto exacto del encargo",
				body: "Texto exacto del encargo",
				notice: false,
				state: "pending",
				note: null,
				cancelledAt: null,
				finishedAt: null,
			}),
		]);
		for (const token of [turn.run.sessionToken, acp.tokenFor(agentId["arq-a"] as string, "c:")])
			expect(
				await call("GET", `/api/acp/conversations/${turn.t}/encargos`, { token }),
			).toMatchObject({
				status: 403,
			});
		expect(
			await call(
				"GET",
				`/api/acp/conversations/${String(row(r.json.id).conversation_id)}/encargos`,
			),
		).toMatchObject({ status: 404 });
		await turn.end();
	});

	it("C1 st encargos after a context reset and from another conversation: everything, with origin, recipient, state and result", async () => {
		const turn = await managerTurn(undefined, "¿Cómo va?");
		await turn.send({ to: "arq-a", body: "estado A" });
		await turn.send({ to: "arq-b", body: "estado B" });
		await turn.end();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A está verde");
		await settle("manager", (await claim("manager")) as Claimed, "done", "A respondió.");
		// Another conversation, after «Reiniciar contexto»: the base answers, not the memory.
		const other = await managerTurn();
		const r = await call("GET", "/api/acp/manager/encargos", { token: other.run.sessionToken });
		expect(r.status).toBe(200);
		const mine = (r.json.encargos as Array<Record<string, unknown>>).filter(
			(e) => e.rootId === turn.root,
		);
		expect(mine.map((e) => [e.to, e.state, e.resultText])).toEqual([
			["arq-b", "pending", null],
			["arq-a", "done", "A está verde"],
		]);
		expect(mine[0]?.origin).toMatchObject({ conversationId: turn.t, title: expect.any(String) });
		// Filters: open, by project, by root.
		const open = await call("GET", `/api/acp/manager/encargos?state=open&root=${turn.root}`, {
			token: other.run.sessionToken,
		});
		expect((open.json.encargos as Array<{ to: string }>).map((e) => e.to)).toEqual(["arq-b"]);
		const byProject = await call(
			"GET",
			`/api/acp/manager/encargos?project=${encodeURIComponent("Proyecto A")}&root=${turn.root}`,
			{ token: other.run.sessionToken },
		);
		expect((byProject.json.encargos as Array<{ to: string }>).map((e) => e.to)).toEqual(["arq-a"]);
		expect(
			await call("GET", "/api/acp/manager/encargos?state=otro", { token: other.run.sessionToken }),
		).toMatchObject({ status: 400 });
		// The person reads the same.
		expect((await call("GET", "/api/acp/manager/encargos")).status).toBe(200);
		// The real CLI, as the Manager runs it.
		const out = await stCli(other.run.sessionToken, "encargos", "--abiertos");
		expect(out.code, out.err).toBe(0);
		expect(out.out).toContain("encargo a @arq-b · Proyecto B · en cola");
		await other.end();
	});

	it("C2 st encargos with A off the list: A's row without its text or result", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "SECRETO-DE-TEXTO" });
		await turn.end();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "RESULTADO-DE-A");
		expect((await setList([PB], [PB])).status).toBe(200);
		const r = await call("GET", `/api/acp/manager/encargos?root=${turn.root}`, {
			token: acp.tokenFor(agentId.manager as string, "c:"),
		});
		expect(r.json.encargos).toEqual([
			expect.objectContaining({
				to: "arq-a",
				state: "done",
				body: null,
				resultText: null,
				note: null,
			}),
		]);
		expect(r.text).not.toMatch(/SECRETO-DE-TEXTO|RESULTADO-DE-A/);
	});

	it("C3 a common agent calling the Manager's read → 403", async () => {
		expect(
			await call("GET", "/api/acp/manager/encargos", {
				token: acp.tokenFor(agentId["arq-a"] as string, "c:"),
			}),
		).toMatchObject({ status: 403, error: "manager-only" });
	});

	it("st agents and st overview say who may be asked and who leads", async () => {
		db.prepare("UPDATE projects SET lead = 'arq-a' WHERE project_id = ?").run(PA);
		expect((await setList([PA, PB], [PA])).status).toBe(200);
		const turn = await managerTurn();
		const agents = await stCli(turn.run.sessionToken, "agents");
		expect(agents.out).toContain("@arq-a · Proyecto A (responsable) · puede encargar: sí");
		expect(agents.out).toContain("@arq-b · Proyecto B · puede encargar: no");
		const overview = await stCli(turn.run.sessionToken, "overview");
		expect(overview.out).toMatch(/Proyecto A · .* · puede encargar: sí · responsable @arq-a/);
		await turn.end();
	});
});

// ── Varios proyectos, fallas y reinicios ────────────────────────────────────

describe("8C · several projects, failures and restarts", () => {
	it("V1 / V10 one request to A, B and C: three topics, three rows, one root; the Manager runs nothing while it waits, and another conversation runs at once", async () => {
		const turn = await managerTurn();
		for (const to of ["arq-a", "arq-b", "arq-c"])
			expect((await turn.send({ to, body: `estado de ${to}` })).status).toBe(201);
		await turn.end();
		const sent = rows(
			"SELECT * FROM agent_messages WHERE root_id = ? AND from_id = 'manager' ORDER BY id",
			turn.root,
		);
		expect(sent.map((m) => m.project_id)).toEqual([PA, PB, PC]);
		expect(new Set(sent.map((m) => m.conversation_id)).size).toBe(3);
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE to_id = 'manager' AND state = 'running'",
			),
		).toBe(0);
		const other = await managerTurn(undefined, "otra cosa");
		expect(other.run.conversation_id).not.toBe(turn.t);
		await other.end();
	});

	it("V2 / V3 replies in the order C, A (failed), B: three wake-ups in T in that order, each header with the state of the three", async () => {
		const turn = await managerTurn();
		const ids: Record<string, number> = {};
		for (const to of ["arq-a", "arq-b", "arq-c"])
			ids[to] = Number((await turn.send({ to, body: "estado" })).json.id);
		await turn.end();
		const work = {
			a: (await claim("arq-a")) as Claimed,
			b: (await claim("arq-b")) as Claimed,
			c: (await claim("arq-c")) as Claimed,
		};
		const wake = async () => {
			const m = (await claim("manager")) as Claimed;
			expect(m.conversation).toMatchObject({ id: turn.t });
			const line = (m.managerEncargos as Array<{ id: number; project: string; state: string }>).map(
				(e) => `${e.project}:${e.state}`,
			);
			await settle("manager", m);
			return { id: m.reply_to, line };
		};
		await settle("arq-c", work.c, "done", "C bien");
		const w1 = await wake();
		await settle("arq-a", work.a, "failed", "A falló");
		const w2 = await wake();
		await settle("arq-b", work.b, "done", "B bien");
		const w3 = await wake();
		expect([w1.id, w2.id, w3.id]).toEqual([ids["arq-c"], ids["arq-a"], ids["arq-b"]]);
		expect(w1.line).toEqual(["Proyecto A:running", "Proyecto B:running", "Proyecto C:done"]);
		expect(w2.line).toEqual(["Proyecto A:failed", "Proyecto B:running", "Proyecto C:done"]);
		expect(w3.line).toEqual(["Proyecto A:failed", "Proyecto B:done", "Proyecto C:done"]);
	});

	it("V4 a restart with one queued and one running: the queued is delivered later, the running one becomes uncertain and tells T; no duplicate", async () => {
		const turn = await managerTurn();
		const q = await turn.send({ to: "arq-a", body: "en cola" });
		const r = await turn.send({ to: "arq-b", body: "corriendo" });
		await turn.end();
		const b = (await claim("arq-b")) as Claimed;
		expect(b.id).toBe(r.json.id);
		// What the runner's recovery reports after a restart: the run cut, uncertain.
		await settle("arq-b", b, "uncertain", "se reinició el backend");
		const a = (await claim("arq-a")) as Claimed;
		expect(a.id).toBe(q.json.id);
		await settle("arq-a", a, "done", "A bien");
		const toManager = rows(
			"SELECT reply_to, note FROM agent_messages WHERE to_id = 'manager' AND root_id = ? AND kind = 'reply' ORDER BY id",
			turn.root,
		);
		expect(toManager).toEqual([
			{ reply_to: r.json.id, note: "unfinished:uncertain" },
			{ reply_to: q.json.id, note: null },
		]);
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE root_id = ? AND from_id = 'manager'",
				turn.root,
			),
		).toBe(2);
	});

	it("V5 the Manager's turn cut after A and before B, retried: A is manager-already-sent, B goes — one request per project", async () => {
		const turn = await managerTurn();
		expect(
			(await turn.send({ to: "arq-a", body: "estado", clientId: "b".repeat(40) })).status,
		).toBe(201);
		// The retried turn is another execution of the same root (a recovery report).
		db.prepare("UPDATE agent_messages SET state = 'uncertain' WHERE id = ?").run(turn.run.id);
		db.prepare("UPDATE agent_messages SET state = 'pending' WHERE id = ?").run(turn.run.id);
		const again = (await claim("manager")) as Claimed;
		expect(again.id).toBe(turn.run.id);
		const send = (body: Record<string, unknown>) =>
			call("POST", "/api/acp/messages", { token: again.sessionToken, body });
		// The same command is its first row again; rewritten by the model, it is the rule's 409.
		expect(await send({ to: "arq-a", body: "estado", clientId: "b".repeat(40) })).toMatchObject({
			status: 200,
			json: { replayed: true },
		});
		expect(
			await send({ to: "arq-a", body: "estado, de nuevo", clientId: "c".repeat(40) }),
		).toMatchObject({ status: 409, error: "manager-already-sent" });
		expect((await send({ to: "arq-b", body: "estado" })).status).toBe(201);
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE root_id = ? AND from_id = 'manager'",
				turn.root,
			),
		).toBe(2);
		await settle("manager", again);
	});

	it("V7 cancelling once the recipient is working: 409 not-pending; the request goes on", async () => {
		const turn = await managerTurn();
		const r = await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		expect(await call("POST", `/api/acp/messages/${r.json.id}/cancel`)).toMatchObject({
			status: 409,
			error: "not-pending",
		});
		expect(row(r.json.id).state).toBe("running");
		await settle("arq-a", a);
	});

	it("V8 replies with the person away: the Manager takes them by itself; T is unread", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		await ok("POST", `/api/acp/conversations/${turn.t}/read`, {
			through: new Date().toISOString(),
		}).catch(() => null);
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A bien");
		const m = (await claim("manager")) as Claimed;
		expect(m.kind).toBe("reply");
		await settle("manager", m, "done", "A respondió: bien.");
		const t = (await call("GET", `/api/acp/projects/${SPACE}/conversations`)).json as unknown;
		const list = (
			Array.isArray(t) ? t : ((t as { conversations?: unknown[] }).conversations ?? [])
		) as Array<{ id: string; unread?: number }>;
		expect(list.find((c) => c.id === turn.t)?.unread).toBeGreaterThan(0);
	});

	it("V9 the Manager insisting with --again on every reply is cut at 5 per root and project (manager-too-many)", async () => {
		const turn = await managerTurn();
		const codes = [];
		for (let i = 0; i < 6; i++)
			codes.push((await turn.send({ to: "arq-a", body: `insisto ${i}`, again: i > 0 })).status);
		expect(codes).toEqual([201, 201, 201, 201, 201, 409]);
		expect(await turn.send({ to: "arq-a", body: "otra", again: true })).toMatchObject({
			status: 409,
			error: "manager-too-many",
		});
		await turn.end();
	});
});

/** The real `st` CLI with a session's credential, as the Manager's session runs it. */
async function stCli(token: string, ...args: string[]) {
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
					ST_TOKEN: token,
					ST_AGENT: "manager",
					ST_PROFILE: "manager",
				},
			},
			(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
		),
	);
}
