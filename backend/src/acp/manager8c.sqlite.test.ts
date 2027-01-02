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

/** 8C.1: each project's mode, as Ajustes' three-mode selector saves it. */
async function setModes(modes: Record<string, 0 | 2 | 3>) {
	const r = await call("PUT", "/api/acp/manager/projects", {
		body: { projectIds: [PA, PB, PC], modes },
	});
	expect(r.status, r.text).toBe(200);
}

/** 8C.1: an execution request — the draft and the person's confirmation — as one send of 8C. */
async function sendExecution(
	turn: { send: (b: Record<string, unknown>) => Promise<Res> },
	body: Record<string, unknown>,
) {
	const d = await turn.send({ ...body, type: "ejecucion" });
	expect(d.status, d.text).toBe(202);
	const c = await call("POST", `/api/acp/encargos/${(d.json.draft as { id: number }).id}/confirm`);
	expect(c.status, c.text).toBe(201);
	return c;
}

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
	// A 3 survives sendProjectIds (8C.1 V7): every case starts in mode 2.
	await setModes({ [PA]: 2, [PB]: 2, [PC]: 2 });
});

// ── Permiso de encargar (§4.10) ─────────────────────────────────────────────

describe("8C · asking is a permission apart from reading", () => {
	it("P1 a project on the list starts with asking off: every send is 403 manager-send-off, the reads as before", async () => {
		expect((await setList([], [])).status).toBe(200);
		expect((await setList([PA, PB])).status).toBe(200);
		const m = await call("GET", "/api/acp/manager");
		expect(m.json.projects).toEqual([
			{ projectId: PA, name: "Proyecto A", mode: 0, canSend: false },
			{ projectId: PB, name: "Proyecto B", mode: 0, canSend: false },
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
			{ projectId: PA, name: "Proyecto A", mode: 0, canSend: false },
			{ projectId: PB, name: "Proyecto B", mode: 2, canSend: true },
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
		// 8C.1: a send without --type is a consulta, and the claim says so.
		expect(got).toMatchObject({ id: r.json.id, encargo: "consulta", conversation: { id: x.id } });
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
		// 8C.1: a goal takes an execution request (T2 is the same under a consulta).
		await setModes({ [PA]: 3, [PB]: 3 });
		const turn = await managerTurn();
		await sendExecution(turn, { to: "arq-a", body: "objetivo A" });
		await sendExecution(turn, { to: "arq-b", body: "objetivo B" });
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
		await setModes({ [PA]: 3 });
		const turn = await managerTurn();
		await sendExecution(turn, { to: "arq-a", body: "planificá" });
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
		expect(out.out).toContain("encargo (consulta) a @arq-b · Proyecto B · en cola");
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
		expect(agents.out).toContain(
			"@arq-a · Proyecto A (responsable) · puede encargar: consulta y propuesta",
		);
		expect(agents.out).toContain("@arq-b · Proyecto B · puede encargar: no");
		const overview = await stCli(turn.run.sessionToken, "overview");
		expect(overview.out).toMatch(
			/Proyecto A · .* · puede encargar: consulta y propuesta · responsable @arq-a/,
		);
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

// ── 8C.1: tipo de encargo, modos y borradores (spec-8c1 §2, §7) ──────────────

const managerRows = (t: string) =>
	rows(
		"SELECT id, from_id, kind, body, wait_id, wait_json, reply_to, note FROM agent_messages WHERE conversation_id = ? AND to_id = 'manager' ORDER BY id",
		t,
	);
/** What woke the Manager in T after its turn: replies, notices and Shared Terminal's requests. */
const wakeUps = (t: string, after: number) =>
	managerRows(t).filter(
		(m) =>
			Number(m.id) > after &&
			(m.kind === "reply" || (m.from_id === "system" && m.wait_id !== null)),
	);
const goalOf = (m: Claimed, title = "Objetivo") =>
	call("POST", "/api/acp/tasks", { token: m.sessionToken, body: { goal: true, title } });
const workOf = (m: Claimed, id: string) =>
	call("POST", "/api/acp/works", { token: m.sessionToken, body: { agent: "dev-a", id } });
const tasksN = () => count("SELECT COUNT(*) AS n FROM tasks");
const worksN = () => count("SELECT COUNT(*) AS n FROM agent_works");
const confirm = (id: unknown, opts: { token?: string } = {}) =>
	call("POST", `/api/acp/encargos/${id}/confirm`, opts);
const discard = (id: unknown) => call("POST", `/api/acp/encargos/${id}/discard`);
const lastId = () => count("SELECT COALESCE(MAX(id), 0) AS n FROM agent_messages");

describe("8C.1 · el tipo de encargo", () => {
	it("T1 a send without --type is a consulta, in the row and in the claim; a propuesta too; a notice has none, and a type with a notice is 400", async () => {
		const turn = await managerTurn();
		const c = await turn.send({ to: "arq-a", body: "¿cómo va?" });
		const p = await turn.send({ to: "arq-b", body: "proponé", type: "propuesta" });
		const n = await turn.send({ to: "arq-c", body: "aviso", notice: true });
		expect([c.status, p.status, n.status]).toEqual([201, 201, 201]);
		expect([c.json.request_type, p.json.request_type, n.json.request_type]).toEqual([
			"consulta",
			"propuesta",
			null,
		]);
		expect(
			await turn.send({ to: "arq-c", body: "x", notice: true, type: "consulta" }),
		).toMatchObject({
			status: 400,
			error: "bad-type",
		});
		expect(await turn.send({ to: "arq-c", body: "x", type: "hacelo" })).toMatchObject({
			status: 400,
			error: "bad-type",
		});
		await turn.end();
		expect(await claim("arq-a")).toMatchObject({ id: c.json.id, encargo: "consulta" });
		expect(await claim("arq-b")).toMatchObject({ id: p.json.id, encargo: "propuesta" });
		expect(await claim("arq-c")).toMatchObject({ id: n.json.id, encargo: false });
	});

	it("T2 under a consulta, a propuesta or only a notice the recipient opens no goal and no work: 409 encargo-no-implementation, nothing written", async () => {
		for (const sent of [{}, { type: "propuesta" }, { notice: true }]) {
			drain();
			const turn = await managerTurn();
			expect((await turn.send({ to: "arq-a", body: "mirá", ...sent })).status).toBe(201);
			await turn.end();
			const a = (await claim("arq-a")) as Claimed;
			const [t0, w0] = [tasksN(), worksN()];
			const type = "type" in sent ? "propuesta" : "consulta";
			expect(await goalOf(a), JSON.stringify(sent)).toMatchObject({
				status: 409,
				error: "encargo-no-implementation",
				json: { type },
			});
			expect(await workOf(a, `w-t2-${type}`)).toMatchObject({
				status: 409,
				error: "encargo-no-implementation",
				json: { type },
			});
			expect([tasksN(), worksN()]).toEqual([t0, w0]);
			await settle("arq-a", a);
		}
	});

	it("T2b only a notice to a project in mode 2 enables nothing: the goal is refused; the person's own goal under a consulta passes", async () => {
		const turn = await managerTurn();
		expect((await turn.send({ to: "arq-a", body: "aviso", notice: true })).status).toBe(201);
		const c = await turn.send({ to: "arq-b", body: "consulta" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		expect(a.encargo).toBe(false);
		expect(await goalOf(a)).toMatchObject({
			status: 409,
			error: "encargo-no-implementation",
			json: { type: "consulta" },
		});
		await settle("arq-a", a);
		// The person, from the request in X (it resolves to R): hers to open.
		expect(
			await call("POST", "/api/acp/tasks", {
				body: { projectId: PB, title: "De la persona", originMessageId: c.json.id },
			}),
		).toMatchObject({ status: 201, json: { originKey: `m:${turn.root}` } });
	});

	it("T2c an execution of the same root and project that no longer stands — cancelled, or failed in the queue when the mode dropped — enables nothing: the consulta's goal and work are refused", async () => {
		for (const variant of ["cancelled", "mode-off"] as const) {
			drain();
			await setModes({ [PA]: 3 });
			const turn = await managerTurn();
			const exec = await sendExecution(turn, { to: "dev-a", body: "hacelo" });
			if (variant === "cancelled")
				expect((await call("POST", `/api/acp/messages/${exec.json.id}/cancel`)).status).toBe(200);
			else await setModes({ [PA]: 2 });
			expect(row(exec.json.id), variant).toMatchObject({ state: "failed", started_at: null });
			// The same root and project: the one request there no longer holds the place.
			const q = await turn.send({ to: "arq-a", body: "¿cómo va?", again: true });
			expect(q.status, q.text).toBe(201);
			await turn.end();
			const a = (await claim("arq-a")) as Claimed;
			expect(a.encargo).toBe("consulta");
			const [t0, w0] = [tasksN(), worksN()];
			expect(await goalOf(a), variant).toMatchObject({
				status: 409,
				error: "encargo-no-implementation",
				json: { type: "consulta" },
			});
			expect(await workOf(a, `w-t2c-${variant}`), variant).toMatchObject({
				status: 409,
				error: "encargo-no-implementation",
				json: { type: "consulta" },
			});
			expect([tasksN(), worksN()]).toEqual([t0, w0]);
			await settle("arq-a", a);
		}
	});

	it("T3 under an execution request, and under one of 8C without a type, the goal and the work pass as today", async () => {
		await setModes({ [PA]: 3 });
		const turn = await managerTurn();
		await sendExecution(turn, { to: "arq-a", body: "hacelo" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		expect(a.encargo).toBe("ejecucion");
		expect(await goalOf(a)).toMatchObject({ status: 201 });
		// No container in this harness: the work fails past the check, never on it.
		expect((await workOf(a, "w-t3")).error).not.toBe("encargo-no-implementation");
		await settle("arq-a", a);

		drain();
		const old = await managerTurn();
		const sent = await old.send({ to: "arq-b", body: "de 8C" });
		db.prepare("UPDATE agent_messages SET request_type = NULL WHERE id = ?").run(
			Number(sent.json.id),
		);
		await old.end();
		const b = (await claim("arq-b")) as Claimed;
		expect(b.encargo).toBe(true);
		expect(await goalOf(b)).toMatchObject({ status: 201 });
		await settle("arq-b", b);
	});

	it("T4 --type ejecucion to a project in «Consulta y pide propuestas»: 403 manager-execution-off, neither a row nor a draft", async () => {
		const turn = await managerTurn();
		const n = lastId();
		expect(await turn.send({ to: "arq-a", body: "hacelo", type: "ejecucion" })).toMatchObject({
			status: 403,
			error: "manager-execution-off",
			json: { project: "Proyecto A" },
		});
		expect(lastId()).toBe(n);
		await turn.end();
	});

	it("T5 with the mode: 202 and a draft in T — no message in the project, no topic", async () => {
		await setModes({ [PA]: 3 });
		const turn = await managerTurn();
		const before = topics();
		const inA = count("SELECT COUNT(*) AS n FROM agent_messages WHERE project_id = ?", PA);
		const cmd = {
			to: "arq-a",
			body: "Implementá el cambio X",
			type: "ejecucion",
			clientId: "k-t5-draft",
		};
		const r = await turn.send(cmd);
		expect(r.status, r.text).toBe(202);
		expect(r.json.draft).toMatchObject({
			to: "arq-a",
			projectId: PA,
			type: "ejecucion",
			body: "Implementá el cambio X",
			rootId: turn.root,
			conversationId: turn.t,
			state: "live",
		});
		expect(topics()).toBe(before);
		expect(count("SELECT COUNT(*) AS n FROM agent_messages WHERE project_id = ?", PA)).toBe(inA);
		const d = row((r.json.draft as { id: number }).id);
		expect(d).toMatchObject({
			from_id: "system",
			to_id: "manager",
			state: "done",
			conversation_id: turn.t,
		});
		// The same command again in the turn: the same draft.
		const again = await turn.send(cmd);
		expect((again.json.draft as { id: number }).id).toBe(d.id);
		const cards = await call("GET", `/api/acp/conversations/${turn.t}/encargos`);
		expect(cards.json.drafts).toEqual([expect.objectContaining({ id: d.id, state: "live" })]);
		await turn.end();
	});

	it("T6 the person confirms: one request with the exact text at the turn's depth + 1; twice, the same row; the Manager or an agent → 403", async () => {
		await setModes({ [PA]: 3 });
		const turn = await managerTurn();
		const r = await turn.send({ to: "arq-a", body: "Texto exacto", type: "ejecucion" });
		const id = (r.json.draft as { id: number }).id;
		for (const token of [turn.run.sessionToken, acp.tokenFor(agentId["arq-a"] as string, "c:")])
			expect(await confirm(id, { token })).toMatchObject({ status: 403, error: "owner-only" });
		await turn.end();
		const c = await confirm(id);
		expect(c.status, c.text).toBe(201);
		expect(row(c.json.id)).toMatchObject({
			from_id: "manager",
			to_id: "arq-a",
			body: "Texto exacto",
			request_type: "ejecucion",
			root_id: turn.root,
			reply_conversation_id: turn.t,
			depth: 1,
			client_id: `draft:${id}`,
		});
		expect(await confirm(id)).toMatchObject({
			status: 200,
			json: { id: c.json.id, replayed: true },
		});
		expect(
			count("SELECT COUNT(*) AS n FROM agent_messages WHERE client_id = ?", `draft:${id}`),
		).toBe(1);
		expect((await call("GET", `/api/acp/conversations/${turn.t}/encargos`)).json.drafts).toEqual([
			expect.objectContaining({ id, state: "confirmed", confirmedId: c.json.id }),
		]);
	});

	it("T7 confirming with the mode lowered, the project off the list, T archived, the budget spent or at 25 h: refused, nothing goes", async () => {
		const draftIn = async (t?: string) => {
			await setModes({ [PA]: 3 });
			const turn = await managerTurn(t);
			const r = await turn.send({ to: "arq-a", body: `x ${Math.random()}`, type: "ejecucion" });
			await turn.end();
			return { id: (r.json.draft as { id: number }).id, turn };
		};
		const out = () =>
			count("SELECT COUNT(*) AS n FROM agent_messages WHERE client_id LIKE 'draft:%'");
		const n = out();
		let d = await draftIn();
		await setModes({ [PA]: 2 });
		expect(await confirm(d.id)).toMatchObject({ status: 403, error: "manager-execution-off" });
		d = await draftIn();
		expect((await setList([PB, PC], [PB, PC])).status).toBe(200);
		expect(await confirm(d.id)).toMatchObject({ status: 409, error: "manager-revoked" });
		expect((await setList([PA, PB, PC], [PA, PB, PC])).status).toBe(200);
		d = await draftIn();
		expect((await call("POST", `/api/acp/conversations/${d.turn.t}/archive`)).status).toBe(200);
		expect(await confirm(d.id)).toMatchObject({ status: 409, error: "conversation-archived" });
		d = await draftIn();
		const prev = acp.config.maxChain;
		(acp.config as { maxChain: number }).maxChain = 0;
		try {
			expect(await confirm(d.id)).toMatchObject({ status: 409, error: "chain-budget" });
		} finally {
			(acp.config as { maxChain: number }).maxChain = prev;
		}
		d = await draftIn();
		db.prepare(
			"UPDATE agent_messages SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-25 hours') WHERE id = ?",
		).run(d.id);
		expect(await confirm(d.id)).toMatchObject({ status: 409, error: "draft-expired" });
		expect(out()).toBe(n);
	});

	it("T9 a draft from a turn that is not the person's message, to a project with no request under R: refused when written (#1773)", async () => {
		await setModes({ [PA]: 3, [PB]: 3 });
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "estado" });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		await settle("arq-a", a, "done", "A bien");
		const reply = (await claim("manager")) as Claimed;
		const n = lastId();
		expect(
			await call("POST", "/api/acp/messages", {
				token: reply.sessionToken,
				body: { to: "arq-b", body: "ahora B", type: "ejecucion" },
			}),
		).toMatchObject({ status: 403, error: "manager-not-person-turn" });
		expect(lastId()).toBe(n);
		await settle("manager", reply);
	});

	it("T8 after migrating: 8C's can_send = 1 reads and stays 2, none is 3; a request of 8C keeps no type", async () => {
		const { MIGRATIONS } = await import("../migrations.js");
		const turn = await managerTurn();
		const old = await turn.send({ to: "arq-b", body: "de 8C" });
		await turn.end();
		db.prepare("UPDATE agent_messages SET request_type = NULL WHERE id = ?").run(
			Number(old.json.id),
		);
		db.prepare("UPDATE manager_projects SET can_send = 1 WHERE project_id = ?").run(PA);
		expect((await call("GET", "/api/acp/manager")).json.projects).toContainEqual(
			expect.objectContaining({ projectId: PA, mode: 2, canSend: true }),
		);
		await MIGRATIONS.find((m) => m.version === 69)?.apply();
		expect(rows("SELECT project_id, can_send FROM manager_projects ORDER BY project_id")).toEqual([
			{ project_id: PA, can_send: 2 },
			{ project_id: PB, can_send: 2 },
			{ project_id: PC, can_send: 2 },
		]);
		expect(row(old.json.id).request_type).toBeNull();
	});

	it("V7 PUT: sendProjectIds keeps a 3 and never raises to 3; what it leaves out goes to 0; modes only of the list", async () => {
		await setModes({ [PA]: 3, [PB]: 0 });
		expect((await setList([PA, PB, PC], [PA, PB])).status).toBe(200);
		const modes = async () =>
			(
				(await call("GET", "/api/acp/manager")).json.projects as Array<{
					projectId: string;
					mode: number;
				}>
			).map((p) => p.mode);
		expect(await modes()).toEqual([3, 2, 0]);
		expect(
			await call("PUT", "/api/acp/manager/projects", {
				body: { projectIds: [PA], modes: { [PB]: 3 } },
			}),
		).toMatchObject({ status: 400, error: "bad-projects" });
		expect(
			await call("PUT", "/api/acp/manager/projects", {
				body: { projectIds: [PA, PB, PC], modes: { [PA]: 1 } },
			}),
		).toMatchObject({ status: 400, error: "bad-projects" });
		expect(await modes()).toEqual([3, 2, 0]);
	});

	it("V6 confirm against discard, and two confirms at once: one request or none, never two", async () => {
		await setModes({ [PA]: 3 });
		for (const race of ["discard", "confirm"]) {
			drain();
			const turn = await managerTurn();
			const r = await turn.send({ to: "arq-a", body: `carrera ${race}`, type: "ejecucion" });
			await turn.end();
			const id = (r.json.draft as { id: number }).id;
			const [x, y] = await Promise.all([
				confirm(id),
				race === "discard" ? discard(id) : confirm(id),
			]);
			const sent = count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE client_id = ?",
				`draft:${id}`,
			);
			if (race === "confirm") {
				expect(sent).toBe(1);
				expect([x.status, y.status].sort()).toEqual([200, 201]);
			} else if (x.status === 201) {
				expect(sent).toBe(1);
				expect(y).toMatchObject({ status: 409, error: "draft-not-live" });
			} else {
				expect(sent).toBe(0);
				expect(x).toMatchObject({ status: 409, error: "draft-discarded" });
			}
		}
	});

	it("a new draft for the same root and project replaces the live one; lowering the mode fails a queued execution with a notice in T", async () => {
		await setModes({ [PA]: 3 });
		const turn = await managerTurn();
		const one = await turn.send({ to: "arq-a", body: "primero", type: "ejecucion" });
		const two = await turn.send({ to: "arq-a", body: "segundo", type: "ejecucion" });
		const [d1, d2] = [one, two].map((r) => (r.json.draft as { id: number }).id);
		expect(await confirm(d1)).toMatchObject({
			status: 409,
			error: "draft-discarded",
			json: { state: "replaced" },
		});
		const c = await confirm(d2);
		expect(c.status).toBe(201);
		await turn.end();
		await setModes({ [PA]: 2 });
		expect(row(c.json.id)).toMatchObject({ state: "failed", note: "manager-execution-off" });
		expect(managerRows(turn.t).filter((m) => m.reply_to === c.json.id)).toHaveLength(1);
	});
});

// ── 8C.1: la espera conjunta (spec-8c1 §3, §7) ──────────────────────────────

describe("8C.1 · la espera conjunta", () => {
	const round = async () => {
		const { EncargoWaits } = await import("./encargoWaits.js");
		await new EncargoWaits(acp).round();
	};
	const waitOf = (root: number) =>
		db
			.prepare("SELECT * FROM external_waits WHERE kind = 'encargos' AND ref = ? ORDER BY id DESC")
			.get(String(root)) as Record<string, unknown>;
	const joint3 = async (within?: number) => {
		const turn = await managerTurn();
		const sent: Res[] = [];
		for (const to of ["arq-a", "arq-b", "arq-c"])
			sent.push(
				await turn.send({ to, body: `¿estado? ${to}`, joint: true, ...(within ? { within } : {}) }),
			);
		return { turn, ids: sent.map((r) => Number(r.json.id)), sent };
	};

	it("J1 --joint to A, B and C answered C, A, B: nothing reaches the Manager until the last; then one message with the three results", async () => {
		const { turn, ids, sent } = await joint3();
		expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
		expect(sent[0]?.json.joint).toMatchObject({ opened: true });
		expect(sent[2]?.json.joint).toMatchObject({
			opened: false,
			waitId: (sent[0]?.json.joint as { waitId: number }).waitId,
		});
		await turn.end();
		const mark = lastId();
		for (const name of ["arq-c", "arq-a", "arq-b"]) {
			await settle(name, (await claim(name)) as Claimed, "done", `resultado de ${name}`);
			await round();
			if (name !== "arq-b") expect(wakeUps(turn.t, mark)).toEqual([]);
		}
		const woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		const body = String(woke[0]?.body);
		expect(body).toMatch(
			new RegExp(`^Espera conjunta de tu pedido #${turn.root}: todos terminaron \\(3 de 3\\)\\.`),
		);
		for (const [i, name] of ["arq-a", "arq-b", "arq-c"].entries())
			expect(body).toContain(`@${name} · #${ids[i]} · respondió:\nresultado de ${name}`);
		expect(waitOf(turn.root)).toMatchObject({
			state: "met",
			reason: "all",
			delivery: "delivered",
			delivered_message_id: woke[0]?.id,
		});
		// It is a turn of the model under R, with its wait: the chain counts it.
		expect(row(woke[0]?.id)).toMatchObject({
			state: "pending",
			root_id: turn.root,
			client_id: `encargos:${waitOf(turn.root).id}`,
		});
		const m = (await claim("manager")) as Claimed;
		expect(m.id).toBe(woke[0]?.id);
		await settle("manager", m);
	});

	it("J2 A answers, B fails, C does not and the deadline passes: one wake-up naming the three; C's later answer comes apart", async () => {
		const { turn, ids } = await joint3(30);
		await turn.end();
		const mark = lastId();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A listo");
		await settle("arq-b", (await claim("arq-b")) as Claimed, "failed", "se rompió");
		const c = (await claim("arq-c")) as Claimed;
		await round();
		expect(wakeUps(turn.t, mark)).toEqual([]);
		db.prepare(
			"UPDATE external_waits SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'encargos' AND ref = ?",
		).run(String(turn.root));
		await round();
		const woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		const body = String(woke[0]?.body);
		expect(body).toContain("venció el plazo (2 de 3)");
		expect(body).toContain(`#${ids[0]} · respondió:\nA listo`);
		expect(body).toContain(`#${ids[1]} · falló`);
		expect(body).toContain(
			`#${ids[2]} · sin respuesta: sigue trabajando. Si termina, te llega aparte.`,
		);
		expect(waitOf(turn.root)).toMatchObject({
			state: "expired",
			reason: "deadline",
			delivery: "delivered",
		});
		await settle("arq-c", c, "done", "C tarde");
		const late = wakeUps(turn.t, mark);
		expect(late).toHaveLength(2);
		expect(late[1]).toMatchObject({ kind: "reply", reply_to: ids[2] });
		expect(String(late[1]?.body)).toContain("C tarde");
	});

	it("J3 A ends while the Manager's turn still sends to B: it does not close until the turn ends", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		await round();
		expect(waitOf(turn.root).state).toBe("open");
		await turn.send({ to: "arq-b", body: "B", joint: true });
		await settle("arq-b", (await claim("arq-b")) as Claimed, "done", "B");
		await round();
		expect(waitOf(turn.root).state).toBe("open");
		await turn.end();
		await round();
		expect(waitOf(turn.root)).toMatchObject({ state: "met", delivery: "delivered" });
	});

	it("J4 / J13 the pass run twice, and a round cut after the close (and after the message): one wake-up", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		await turn.end();
		const mark = lastId();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		// Cut after the close: closed, delivery NULL, no message.
		db.prepare(
			"UPDATE external_waits SET state = 'met', reason = 'all', closed_at = '2027-01-01T00:00:00.000Z' WHERE kind = 'encargos' AND ref = ?",
		).run(String(turn.root));
		expect(wakeUps(turn.t, mark)).toEqual([]);
		// T stays in use while the wake-up is to write.
		expect(await call("POST", `/api/acp/conversations/${turn.t}/archive`)).toMatchObject({
			status: 409,
			json: { reasons: ["wait-open"] },
		});
		await round();
		await round();
		expect(wakeUps(turn.t, mark)).toHaveLength(1);
		// Cut after the message, before `delivered`.
		db.prepare("UPDATE external_waits SET delivery = NULL WHERE kind = 'encargos' AND ref = ?").run(
			String(turn.root),
		);
		await round();
		expect(wakeUps(turn.t, mark)).toHaveLength(1);
		expect(waitOf(turn.root).delivery).toBe("delivered");
	});

	it("J5 a restart with one queued and one running: the running one is uncertain and counts; the queued one goes on; one wake-up at the end", async () => {
		const turn = await managerTurn();
		const q = await turn.send({ to: "arq-a", body: "en cola", joint: true });
		const r = await turn.send({ to: "arq-b", body: "corriendo", joint: true });
		await turn.end();
		const mark = lastId();
		await settle("arq-b", (await claim("arq-b")) as Claimed, "uncertain", "se reinició el backend");
		await round();
		expect(wakeUps(turn.t, mark)).toEqual([]);
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A bien");
		await round();
		const woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		expect(String(woke[0]?.body)).toContain(`#${r.json.id} · incierto`);
		expect(String(woke[0]?.body)).toContain(`#${q.json.id} · respondió:\nA bien`);
	});

	it("J6 A off the list with its request running: A is in the block without its text; the Manager gets nothing of A", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		await turn.send({ to: "arq-b", body: "B", joint: true });
		await turn.end();
		const mark = lastId();
		const a = (await claim("arq-a")) as Claimed;
		expect((await setList([PB, PC], [PB, PC])).status).toBe(200);
		await settle("arq-a", a, "done", "secreto de A");
		await settle("arq-b", (await claim("arq-b")) as Claimed, "done", "B");
		await round();
		const woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		expect(String(woke[0]?.body)).toContain("salió de tu lista");
		expect(JSON.stringify(managerRows(turn.t))).not.toContain("secreto de A");
	});

	it("J7 the person cancels every request before it starts: the wait is cancelled, no turn of the Manager", async () => {
		const { turn, ids } = await joint3();
		await turn.end();
		const mark = lastId();
		for (const id of ids)
			expect((await call("POST", `/api/acp/messages/${id}/cancel`)).status).toBe(200);
		await round();
		expect(waitOf(turn.root)).toMatchObject({ state: "cancelled", delivery: null });
		expect(wakeUps(turn.t, mark)).toEqual([]);
	});

	it("J8 «Consolidar ahora»: a wake-up with what there is, reason owner; twice, one; an agent → 403", async () => {
		const { turn, ids } = await joint3();
		await turn.end();
		const mark = lastId();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		const wake = (token?: string) =>
			call("POST", `/api/acp/conversations/${turn.t}/encargos/wake`, {
				body: { rootId: turn.root },
				...(token ? { token } : {}),
			});
		expect(await wake(acp.tokenFor(agentId.manager as string, `c:${turn.t}`))).toMatchObject({
			status: 403,
		});
		expect(await wake()).toMatchObject({
			status: 200,
			json: { wait: { state: "met", reason: "owner" } },
		});
		expect(await wake()).toMatchObject({ status: 200, json: { wait: { state: "met" } } });
		const woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		expect(String(woke[0]?.body)).toContain("lo pidió la persona (1 de 3)");
		expect(String(woke[0]?.body)).toContain(`#${ids[1]} · sin respuesta: en cola`);
		// What ends after the close comes apart, as in 8C.
		await settle("arq-b", (await claim("arq-b")) as Claimed, "done", "B");
		expect(wakeUps(turn.t, mark)).toHaveLength(2);
	});

	it("J11 a consulta to A and an execution draft to B: the live draft holds; confirmed and done, one wake-up with both; discarded, it closes with A; only a draft discarded: cancelled", async () => {
		await setModes({ [PB]: 3 });
		// Confirmed.
		let turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		let d = await turn.send({ to: "arq-b", body: "hacé B", type: "ejecucion", joint: true });
		expect(d.json.joint).toMatchObject({ opened: false });
		await turn.end();
		let mark = lastId();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		await round();
		expect(waitOf(turn.root).state).toBe("open");
		expect((await confirm((d.json.draft as { id: number }).id)).status).toBe(201);
		await settle("arq-b", (await claim("arq-b")) as Claimed, "done", "B hecho");
		await round();
		let woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		expect(String(woke[0]?.body)).toContain("todos terminaron (2 de 2)");
		expect(String(woke[0]?.body)).toContain("B hecho");
		// Discarded.
		drain();
		turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		d = await turn.send({ to: "arq-b", body: "hacé B", type: "ejecucion", joint: true });
		await turn.end();
		mark = lastId();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		expect((await discard((d.json.draft as { id: number }).id)).status).toBe(200);
		await round();
		woke = wakeUps(turn.t, mark);
		expect(woke).toHaveLength(1);
		expect(String(woke[0]?.body)).toContain("todos terminaron (1 de 1)");
		// Only a draft, discarded.
		drain();
		turn = await managerTurn();
		d = await turn.send({ to: "arq-b", body: "solo B", type: "ejecucion", joint: true });
		await turn.end();
		mark = lastId();
		await round();
		expect(waitOf(turn.root).state).toBe("open");
		expect((await discard((d.json.draft as { id: number }).id)).status).toBe(200);
		await round();
		expect(waitOf(turn.root)).toMatchObject({ state: "cancelled" });
		expect(wakeUps(turn.t, mark)).toEqual([]);
	});

	it("V5 a live draft whose project leaves the list: confirming is refused, nothing goes, and the wait it held is released", async () => {
		await setModes({ [PB]: 3 });
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		const d = await turn.send({ to: "arq-b", body: "hacé B", type: "ejecucion", joint: true });
		await turn.end();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		expect((await setList([PA, PC], [PA, PC])).status).toBe(200);
		expect(await confirm((d.json.draft as { id: number }).id)).toMatchObject({ status: 409 });
		expect(
			count(
				"SELECT COUNT(*) AS n FROM agent_messages WHERE to_id = 'arq-b' AND root_id = ?",
				turn.root,
			),
		).toBe(0);
		// A draft whose project left the list no longer holds the wait.
		await round();
		expect(waitOf(turn.root).state).not.toBe("open");
	});

	it("J10 archiving T with the wait open: 409 in-use; the wait cannot be cancelled by the Manager nor the person", async () => {
		const turn = await managerTurn();
		const s = await turn.send({ to: "arq-a", body: "A", joint: true });
		const waitId = (s.json.joint as { waitId: number }).waitId;
		expect(
			await call("POST", `/api/acp/waits/${waitId}/cancel`, { token: turn.run.sessionToken }),
		).toMatchObject({ status: 409, error: "joint-wait" });
		await turn.end();
		expect(await call("POST", `/api/acp/waits/${waitId}/cancel`)).toMatchObject({
			status: 409,
			error: "joint-wait",
		});
		const r = await call("POST", `/api/acp/conversations/${turn.t}/archive`);
		expect(r).toMatchObject({ status: 409, error: "in-use" });
		expect(r.json.reasons).toContain("wait-open");
	});

	it("J12 a result that ends between the close and the block, and one after the wake-up: each reaches the Manager exactly once", async () => {
		const turn = await managerTurn();
		const a = await turn.send({ to: "arq-a", body: "A", joint: true });
		const b = await turn.send({ to: "arq-b", body: "B", joint: true });
		await turn.end();
		const mark = lastId();
		const ra = (await claim("arq-a")) as Claimed;
		const rb = (await claim("arq-b")) as Claimed;
		// Closed by the deadline (step 1 only), then A ends, then the pass resumes.
		db.prepare(
			"UPDATE external_waits SET state = 'expired', reason = 'deadline', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE kind = 'encargos' AND ref = ?",
		).run(String(turn.root));
		await settle("arq-a", ra, "done", "texto-de-A");
		await round();
		await settle("arq-b", rb, "done", "texto-de-B");
		const all = JSON.stringify(managerRows(turn.t).filter((m) => Number(m.id) > mark));
		expect(all.split("texto-de-A").length - 1).toBe(1);
		expect(all.split("texto-de-B").length - 1).toBe(1);
		const woke = wakeUps(turn.t, mark).find((m) => m.from_id === "system");
		expect(String(woke?.body)).toContain(
			`#${a.json.id} · terminó después del cierre: te llega aparte.`,
		);
		expect(String(woke?.body)).toContain(`#${b.json.id} · sin respuesta`);
	});

	it("J13 a result already delivered before the wait opened goes in the block as «ya te llegó aparte», without its text", async () => {
		const turn = await managerTurn();
		const a = await turn.send({ to: "arq-a", body: "A" });
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "texto-de-A");
		expect(managerRows(turn.t).filter((m) => m.reply_to === a.json.id)).toHaveLength(1);
		const b = await turn.send({ to: "arq-b", body: "B", joint: true });
		await turn.end();
		const mark = lastId();
		await settle("arq-b", (await claim("arq-b")) as Claimed, "done", "texto-de-B");
		await round();
		const woke = wakeUps(turn.t, mark).find((m) => m.from_id === "system");
		const body = String(woke?.body);
		expect(body).toContain(`#${a.json.id} · respondió antes de la espera: ya te llegó aparte.`);
		expect(body).not.toContain("texto-de-A");
		expect(body).not.toContain("después del cierre");
		expect(body).toContain("texto-de-B");
		expect(b.status).toBe(201);
	});

	it("J14 the wake-up with R's budget spent: written anyway and counted; the --again after it is 409 chain-budget", async () => {
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "A", joint: true });
		await turn.end();
		const mark = lastId();
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		const spent = await acp.chainRequests(OWNER, turn.root);
		const prev = acp.config.maxChain;
		(acp.config as { maxChain: number }).maxChain = spent;
		try {
			await round();
			expect(wakeUps(turn.t, mark)).toHaveLength(1);
			expect(await acp.chainRequests(OWNER, turn.root)).toBe(spent + 1);
			const m = (await claim("manager")) as Claimed;
			expect(
				await call("POST", "/api/acp/messages", {
					token: m.sessionToken,
					body: { to: "arq-a", body: "otra", again: true },
				}),
			).toMatchObject({ status: 409, error: "chain-budget" });
			await settle("manager", m);
		} finally {
			(acp.config as { maxChain: number }).maxChain = prev;
		}
	});

	it("--within: 5 min to 24 h (400 bad-within), only with --joint (400 within-needs-joint); a later send does not move the deadline", async () => {
		const turn = await managerTurn();
		expect(await turn.send({ to: "arq-a", body: "x", within: 30 })).toMatchObject({
			status: 400,
			error: "within-needs-joint",
		});
		for (const bad of [
			{ joint: true, within: 4 },
			{ joint: true, within: 1441 },
			{ joint: true, within: "2h" },
		])
			expect(
				await turn.send({ to: "arq-a", body: "x", ...bad }),
				JSON.stringify(bad),
			).toMatchObject({ status: 400, error: "bad-within" });
		const one = await turn.send({ to: "arq-a", body: "A", joint: true, within: 15 });
		const two = await turn.send({ to: "arq-b", body: "B", joint: true, within: 600 });
		const [j1, j2] = [one, two].map((r) => r.json.joint as { expiresAt: string });
		expect(j2?.expiresAt).toBe(j1?.expiresAt);
		const mins = (Date.parse(String(j1?.expiresAt)) - Date.now()) / 60_000;
		expect(mins).toBeGreaterThan(14);
		expect(mins).toBeLessThanOrEqual(15);
		await turn.end();
	});

	it("awaitingOwner: an open question in a message of R in A says so on the card; off the list, not in the Manager's read", async () => {
		const turn = await managerTurn();
		const s = await turn.send({ to: "arq-a", body: "A", joint: true });
		await turn.end();
		const a = (await claim("arq-a")) as Claimed;
		const q = await call("POST", "/api/acp/runner/questions", {
			token: runnerToken("arq-a"),
			body: { messageId: a.id, request: { message: "¿Apruebo?" } },
		});
		expect(q.status).toBe(201);
		const cards = (await call("GET", `/api/acp/conversations/${turn.t}/encargos`)).json
			.encargos as Array<Record<string, unknown>>;
		expect(cards.find((e) => e.id === s.json.id)).toMatchObject({
			awaitingOwner: true,
			type: "consulta",
		});
		expect(waitOf(turn.root).state).toBe("open");
		expect((await setList([PB, PC], [PB, PC])).status).toBe(200);
		const mine = (await call("GET", "/api/acp/manager/encargos")).json.encargos as Array<
			Record<string, unknown>
		>;
		expect(mine.find((e) => e.id === s.json.id)).toMatchObject({ awaitingOwner: false });
		await settle("arq-a", a);
	});

	it("st send --joint --within and st encargos: the wait and the draft said; --stats counts without text", async () => {
		await setModes({ [PB]: 3 });
		const since = new Date().toISOString();
		const turn = await managerTurn();
		const sent = await stCli(
			turn.run.sessionToken,
			"send",
			"@arq-a",
			"--joint",
			"--within",
			"30m",
			"¿estado?",
		);
		expect(sent.out, sent.err).toMatch(
			/mensaje #\d+ para @arq-a: pending .*consulta\) · espera conjunta #\d+ abierta hasta /,
		);
		const draft = await stCli(
			turn.run.sessionToken,
			"send",
			"@arq-b",
			"--type",
			"ejecucion",
			"--joint",
			"hacelo",
		);
		expect(draft.out, draft.err).toMatch(
			/borrador #\d+ de encargo de ejecución para @arq-b .*no salió · espera conjunta #\d+ \(ya abierta: rige su plazo\)/,
		);
		const list = await stCli(turn.run.sessionToken, "encargos");
		expect(list.out).toMatch(
			/borrador #\d+ de ejecución a @arq-b · Proyecto B · espera la confirmación/,
		);
		expect(list.out).toMatch(
			new RegExp(`espera conjunta #\\d+ del pedido #${turn.root}: abierta hasta`),
		);
		const stats = await stCli(turn.run.sessionToken, "encargos", "--stats", "--since", since);
		expect(stats.out, stats.err).toContain("borradores: 0 confirmados");
		expect(stats.out).toContain("1 vivos");
		expect(stats.out).not.toContain("¿estado?");
		await turn.end();
	});
});

// ── 8C.1: vuelta a la imagen de 8C sobre la base en v69 (spec-8c1 §9.5, R1) ──

describe("8C.1 · rollback to 8C's code over the v69 data", () => {
	// 8C's own statements (origin/main before 8C.1), verbatim where they decide:
	// what it lets the Manager send, what its expiry closes and how.
	const sendable8c = (project: string) =>
		count(
			`SELECT COUNT(*) AS n FROM manager_projects mp CROSS JOIN projects p ON p.project_id = mp.project_id
			 WHERE mp.owner_user_id = ? AND mp.project_id = ? AND mp.can_send = 1
			 AND p.owner_user_id = ? AND p.archived_at IS NULL AND p.kind = 'project'`,
			OWNER,
			project,
			OWNER,
		);

	it("R1 modes 2 and 3 are off for 8C; a queued consulta still opens no goal (the trigger); a draft is a done row nobody claims; an open wait expires without a delivery", async () => {
		await setModes({ [PA]: 2, [PB]: 3 });
		expect([sendable8c(PA), sendable8c(PB)]).toEqual([0, 0]);
		const turn = await managerTurn();
		await turn.send({ to: "arq-a", body: "consulta", joint: true });
		await turn.send({ to: "arq-b", body: "hacé", type: "ejecucion" });
		await turn.end();
		// The goal's refusal is in the data: an INSERT as 8C's tasks.create writes it.
		expect(() =>
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, type, title, origin_key, origin_message_id, created_by, updated_by) VALUES (?, ?, 'epic', 'g', ?, ?, 'arq-a', 'arq-a')",
				)
				.run(OWNER, PA, `m:${turn.root}`, turn.root),
		).toThrow(/encargo-no-implementation/);
		// The draft: nothing of it is queued for anyone.
		expect(await claim("arq-b")).toBeNull();
		// 8C's expiry closes every kind but 'at' and 'digest', delivery decided by the
		// personal space's mode ('off'): suppressed, never delivered by its generic pass.
		db.prepare(
			"UPDATE external_waits SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'encargos' AND ref = ?",
		).run(String(turn.root));
		db.prepare(
			`UPDATE external_waits SET state = 'expired', outcome = 'timeout', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				delivery = CASE WHEN EXISTS (SELECT 1 FROM automation_stop) THEN 'stopped'
					WHEN (SELECT p.automation FROM projects p WHERE p.project_id = external_waits.project_id) = 'active' THEN NULL ELSE 'suppressed' END
			 WHERE state = 'open' AND kind NOT IN ('at', 'digest') AND expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
		).run();
		expect(waitOf8c(turn.root)).toMatchObject({ state: "expired", delivery: "suppressed" });
		// What ends after it comes back one by one, as in 8C.
		await settle("arq-a", (await claim("arq-a")) as Claimed, "done", "A");
		expect(managerRows(turn.t).some((m) => m.kind === "reply")).toBe(true);
	});
});
const waitOf8c = (root: number) =>
	db
		.prepare("SELECT * FROM external_waits WHERE kind = 'encargos' AND ref = ?")
		.get(String(root)) as Record<string, unknown>;
