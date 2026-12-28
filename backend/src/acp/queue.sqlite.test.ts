/**
 * acp/queue.sqlite.test.ts — a message that still waits (v31): cancelling it,
 * changing its text and why it waits, on the real database module and router
 * (Docker is a stub).
 *
 * What it pins: the claim and the cancel never both win; a cancelled message is
 * terminal and quiet; a group changes only what had not started; an edit keeps
 * the place in the queue; who may do what.
 */

import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import type { MessageRow } from "./agents.js";
import {
	CLAIM_PAUSE_MS,
	claimPause,
	clearClaimPauseAtBoot,
	pauseClaims,
	resumeClaims,
} from "./claimPause.js";

vi.mock("../auth.js", async (orig) => ({
	...((await orig()) as Record<string, unknown>),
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
}));

const OWNER = "u-owner";
const PID = "p-q";
const AGENTS = ["ana", "beto", "caro"];
let testDb: TestDb;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let conv = "";
const ids: Record<string, string> = {};
const SIDS: Record<string, string> = {};
/** An agent's credential: its runner's, or its session's in the topic. */
const token = (agent: string, runner = false) =>
	runner ? acp.tokenFor(ids[agent]) : acp.tokenFor(ids[agent], `c:${conv}`);
const pushed: MessageRow[] = [];

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	// This file's own claim pause (#513), never another run's /tmp.
	vi.stubEnv(
		"ST_CLAIM_PAUSE_FILE",
		path.join(mkdtempSync(path.join(tmpdir(), "queue-pause-")), "pause.json"),
	);
	testDb = await openTestDb();
	for (const u of [OWNER, "u-other"])
		testDb.db
			.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')")
			.run(u, u);
	testDb.db
		.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Cola', 'c-q', 'h')",
		)
		.run(PID, OWNER);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	acp.onEvent((_o, ev) => {
		if (ev.type === "message") pushed.push(ev.message);
	});
	for (const [i, name] of AGENTS.entries()) {
		const sid = `90000000-0000-4000-8000-00000000000${i}`;
		testDb.db
			.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
			)
			.run(sid, OWNER, name, `st-${name}`);
		const a = await acp.create(sid, OWNER, name, { projectId: PID });
		ids[name] = a.agent_id;
		SIDS[name] = sid;
	}
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never))));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
	conv = (
		await call("owner", "POST", "/conversations", {
			projectId: PID,
			title: "Cola",
			clientRequestId: "c0000000-0000-4000-8000-00000000000a",
		})
	).body.id;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

// Nothing waits or runs between tests.
beforeEach(() => {
	testDb.db.prepare("DELETE FROM agent_messages").run();
	pushed.length = 0;
});

/** `who`: "owner", "other" (another person) or an agent. */
async function call(who: string, method: string, path: string, body?: unknown) {
	const person = who === "owner" ? OWNER : who === "other" ? "u-other" : null;
	const res = await fetch(base + path, {
		method,
		headers: {
			"content-type": "application/json",
			...(person
				? { "x-test-user": person }
				: { authorization: `Bearer ${token(who, path.startsWith("/runner/"))}` }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const post = async (to: string | string[], body = "hacé algo", extra: object = {}) =>
	(await call("owner", "POST", "/messages", { to, body, conversationId: conv, ...extra })).body;
const claim = (agent: string) => call(agent, "POST", "/runner/claim", { contract: 4 });
const settle = (agent: string, id: number, state = "done") =>
	call(agent, "POST", `/runner/messages/${id}/result`, {
		state,
		text: "ok",
		attempt: row(id).attempts,
	});
const row = (id: number) =>
	testDb.db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as unknown as MessageRow;
const repliesTo = (id: number) =>
	testDb.db
		.prepare("SELECT * FROM agent_messages WHERE reply_to = ? ORDER BY id")
		.all(id) as unknown as MessageRow[];
const topic = async () =>
	(await call("owner", "GET", `/projects/${PID}/conversations`)).body.find(
		(c: { id: string }) => c.id === conv,
	);

describe("cancelling a message that waits (v31)", () => {
	it("it ends failed + cancelled_at, is pushed, never runs, is never requeued, and alarms nobody", async () => {
		const first = await post("ana", "uno");
		const second = await post("ana", "dos");
		const r = await call("owner", "POST", `/messages/${first.id}/cancel`);
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ id: first.id, state: "failed", attempts: 0, note: null });
		expect(r.body.cancelled_at).toBe(r.body.finished_at);
		expect(pushed.at(-1)).toMatchObject({ id: first.id, cancelled_at: r.body.cancelled_at });
		expect((await claim("ana")).body.id).toBe(second.id);
		await settle("ana", second.id, "failed");
		expect((await claim("ana")).status).toBe(204);

		expect((await call("owner", "POST", `/messages/${first.id}/requeue`)).status).toBe(409);
		expect((await call("owner", "POST", `/messages/${first.id}/review`)).body).toEqual({
			error: "not-uncertain",
			state: "failed",
		});
		const inbox = (await call("owner", "GET", "/inbox")).body;
		expect(inbox.count).toBe(0);
		expect(inbox.results).toEqual([]);
		expect(await topic()).toMatchObject({ unread: 0, needsAction: false });
		// A message of the person's gets no notice.
		expect(repliesTo(first.id)).toEqual([]);
		// Again: it is over, and how.
		const again = await call("owner", "POST", `/messages/${first.id}/cancel`);
		expect(again.status).toBe(409);
		expect(again.body).toEqual({
			error: "not-pending",
			id: first.id,
			to_id: "ana",
			state: "failed",
			cancelled_at: r.body.cancelled_at,
		});
	});

	it("a message that started, or is over, is 409 with its state and unchanged", async () => {
		const m = await post("ana");
		await claim("ana");
		const running = row(m.id);
		for (const path of ["cancel", "edit"]) {
			const r = await call("owner", "POST", `/messages/${m.id}/${path}`, { body: "otra cosa" });
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({ error: "not-pending", state: "running", cancelled_at: null });
		}
		expect(row(m.id)).toEqual(running);
		await settle("ana", m.id, "uncertain");
		expect((await call("owner", "POST", `/messages/${m.id}/cancel`)).body.state).toBe("uncertain");
	});

	it("N claims racing the cancel: one side wins, and a cancelled message is taken by nobody, ever", async () => {
		const won = { claim: 0, cancel: 0 };
		for (let i = 0; i < 60; i++) {
			const m = await post("ana", `carrera ${i}`);
			// With a body, as the claim: parsing one takes a turn, and the race would have one winner.
			const cancel = () => call("owner", "POST", `/messages/${m.id}/cancel`, {});
			const all = await Promise.all(
				// The cancel among the claims, at a place that moves each round.
				Array.from({ length: 8 }, (_, k) => (k === i % 8 ? cancel() : claim("ana"))),
			);
			const cancelled = all[i % 8];
			const taken = all.filter((r, k) => k !== i % 8 && r.status === 200);
			if (cancelled.status === 200) {
				won.cancel++;
				expect(taken).toEqual([]);
				expect((await claim("ana")).status).toBe(204);
				expect(row(m.id)).toMatchObject({ state: "failed", attempts: 0, started_at: null });
			} else {
				won.claim++;
				expect(cancelled.body).toMatchObject({ error: "not-pending", state: "running" });
				expect(taken.map((r) => r.body.id)).toEqual([m.id]);
				expect(row(m.id).cancelled_at).toBeNull();
				await settle("ana", m.id);
			}
		}
		// Both orders really happened.
		expect(Math.min(won.claim, won.cancel)).toBeGreaterThan(0);
		// 60 rounds of 8 requests: the 5 s default is tight on a loaded machine.
	}, 30_000);

	it("a group: only what had not started; nothing left to cancel is 409", async () => {
		const { messages } = await post(["ana", "beto", "caro"], "todos", { clientId: "grupo-cola-1" });
		const [a, b, c] = messages as MessageRow[];
		const alone = await post("beto", "aparte");
		expect((await claim("beto")).body.id).toBe(b.id);
		const r = await call("owner", "POST", `/messages/${b.id}/cancel`, { group: true });
		expect(r.status).toBe(200);
		expect(r.body.changed.map((m: MessageRow) => [m.id, m.state])).toEqual([
			[a.id, "failed"],
			[c.id, "failed"],
		]);
		expect(r.body.notPending).toEqual([
			{ error: "not-pending", id: b.id, to_id: "beto", state: "running", cancelled_at: null },
		]);
		expect(row(alone.id).state).toBe("pending");
		const again = await call("owner", "POST", `/messages/${a.id}/cancel`, { group: true });
		expect(again.status).toBe(409);
		expect(again.body).toMatchObject({ error: "not-pending", id: a.id, state: "failed" });
		expect(again.body.notPending).toHaveLength(3);
		// Without a clientId the group is the message itself.
		const own = await call("owner", "POST", `/messages/${alone.id}/cancel`, { group: true });
		expect(own.body.changed.map((m: MessageRow) => m.id)).toEqual([alone.id]);
		// One row of a group without `group`.
		const g2 = await post(["ana", "caro"], "dos", { clientId: "grupo-cola-2" });
		await call("owner", "POST", `/messages/${g2.messages[0].id}/cancel`);
		expect(row(g2.messages[1].id).state).toBe("pending");
		// The send retried: the cancelled row, not a new message.
		const retry = await post(["ana", "caro"], "dos", { clientId: "grupo-cola-2" });
		expect(retry.replayed).toBe(true);
		expect(retry.messages[0]).toMatchObject({ id: g2.messages[0].id, state: "failed" });
	});

	it("an agent's request cancelled by the person: the sender is told once, quietly", async () => {
		const top = await post("ana", "coordiná");
		await claim("ana");
		const req = (await call("ana", "POST", "/messages", { to: "beto", body: "consulta" })).body;
		await call("owner", "POST", `/conversations/${conv}/read`, { at: new Date().toISOString() });
		const before = (await topic()).unread;
		await new Promise((ok) => setTimeout(ok, 5));
		expect((await call("owner", "POST", `/messages/${req.id}/cancel`)).status).toBe(200);
		const [notice, ...more] = repliesTo(req.id);
		expect(more).toEqual([]);
		expect(notice).toMatchObject({
			from_id: "beto",
			to_id: "ana",
			state: "pending",
			note: "unfinished:cancelled",
			conversation_id: conv,
			depth: 0,
		});
		expect(notice.body).toContain(
			"fue cancelado antes de empezar: no se ejecutó. No hay respuesta",
		);
		expect(pushed.some((m) => m.id === notice.id)).toBe(true);
		expect((await topic()).unread).toBe(before);
		// It runs like any reply; cancelling again writes no other.
		await settle("ana", top.id);
		expect((await claim("ana")).body.id).toBe(notice.id);
		await settle("ana", notice.id);
		await call("owner", "POST", `/messages/${req.id}/cancel`);
		expect(repliesTo(req.id)).toHaveLength(1);
		expect((await call("ana", "GET", "/messages")).body.length).toBeGreaterThan(0);
	});

	it("a notice a crash left out is written by the same call again; a request that had run before says so", async () => {
		await post("ana");
		await claim("ana");
		const req = (await call("ana", "POST", "/messages", { to: "beto", body: "consulta" })).body;
		await claim("beto");
		await settle("beto", req.id, "uncertain");
		await call("owner", "POST", `/messages/${req.id}/requeue`);
		await call("owner", "POST", `/messages/${req.id}/cancel`);
		const notices = () => repliesTo(req.id).filter((m) => m.note === "unfinished:cancelled");
		expect(notices()).toHaveLength(1);
		// An interrupted attempt came before: it does not claim that nothing ran.
		expect(notices()[0].body).toContain("en la cola; pudo haberse ejecutado antes");
		expect(notices()[0].body).not.toContain("no se ejecutó");
		expect((await call("owner", "GET", "/inbox")).body.count).toBe(0);
		testDb.db.prepare("DELETE FROM agent_messages WHERE id = ?").run(notices()[0].id);
		expect((await call("owner", "POST", `/messages/${req.id}/cancel`)).status).toBe(409);
		expect(notices()).toHaveLength(1);
	});

	it("an agent cancels only the requests it sent, and the session that sent one gets no notice", async () => {
		const top = await post("ana", "coordiná");
		await claim("ana");
		const req = (await call("ana", "POST", "/messages", { to: "beto", body: "consulta" })).body;
		expect((await call("beto", "POST", `/messages/${req.id}/cancel`)).body.error).toBe(
			"not-sender",
		);
		expect((await call("caro", "POST", `/messages/${req.id}/cancel`)).status).toBe(404);
		expect((await call("other", "POST", `/messages/${req.id}/cancel`)).status).toBe(404);
		expect((await call("ana", "POST", `/messages/${top.id}/cancel`)).body.error).toBe("not-sender");
		expect((await call("ana", "POST", `/messages/${req.id}/edit`, { body: "x" })).status).toBe(403);
		expect(row(req.id).state).toBe("pending");

		const st = (...args: string[]) =>
			new Promise<{ code: number; out: string; err: string }>((resolve) =>
				execFile(
					process.execPath,
					[new URL("../../../acp-runtime/bin/st", import.meta.url).pathname, ...args],
					{
						env: {
							...process.env,
							ST_URL: base.replace(/\/api\/acp$/, ""),
							ST_TOKEN: token("ana"),
							ST_AGENT: "ana",
						},
					},
					(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
				),
			);
		expect((await st("cancel", String(req.id))).out).toBe(
			`mensaje #${req.id} para @beto: cancelado, no se ejecutó\n`,
		);
		expect(repliesTo(req.id)).toEqual([]);
		expect((await st("list")).out).toContain(`#${req.id} request @ana -> @beto cancelado`);
		const again = await st("cancel", `#${req.id}`);
		expect(again.code).toBe(1);
		expect(again.err).toMatch(/ya no está en cola.*not-pending/);

		// From another session of the same agent (its run over): the notice comes.
		const other = (await call("ana", "POST", "/messages", { to: "beto", body: "otra" })).body;
		await settle("ana", top.id);
		expect((await call("ana", "POST", `/messages/${other.id}/cancel`)).status).toBe(200);
		expect(repliesTo(other.id).map((m) => m.note)).toEqual(["unfinished:cancelled"]);
	});

	it("a reply is not cancelled or edited; an agent's request and one with an attempt are not edited", async () => {
		const top = await post("ana");
		await claim("ana");
		const req = (await call("ana", "POST", "/messages", { to: "beto", body: "consulta" })).body;
		const edit = (id: number) =>
			call("owner", "POST", `/messages/${id}/edit`, { body: "x", group: true });
		expect((await edit(req.id)).body).toMatchObject({ error: "not-editable", state: "pending" });
		await claim("beto");
		await settle("beto", req.id);
		const [reply] = repliesTo(req.id);
		for (const who of ["owner", "ana"])
			expect((await call(who, "POST", `/messages/${reply.id}/cancel`)).status).toBe(
				who === "owner" ? 409 : 403,
			);
		expect((await call("owner", "POST", `/messages/${reply.id}/cancel`)).body.error).toBe(
			"not-cancellable",
		);
		expect((await edit(reply.id)).body.error).toBe("not-editable");
		expect(row(reply.id)).toEqual(reply);
		await settle("ana", top.id, "uncertain");
		await call("owner", "POST", `/messages/${top.id}/requeue`);
		expect((await edit(top.id)).body).toMatchObject({ error: "not-editable", state: "pending" });
		expect(row(top.id).body).toBe(top.body);
		expect((await call("owner", "POST", `/messages/${top.id}/cancel`)).status).toBe(200);
	});

	it("a cancelled message leaves the board's activity and, never attempted, gives its budget back", async () => {
		const origin = await post("ana", "objetivo", { clientId: "cola-objetivo" });
		await claim("ana");
		const goal = (await call("ana", "POST", "/tasks", { title: "Cola", goal: true })).body;
		const req = (
			await call("ana", "POST", "/messages", { to: "beto", body: "parte", task: goal.id })
		).body;
		const task = async () => {
			const t = (await call("owner", "GET", `/tasks/${goal.id}`)).body;
			return t.task ?? t;
		};
		const queued = (t: { activity: Array<{ kind: string; messageId?: number }> }) =>
			t.activity.filter((a) => a.messageId === req.id).map((a) => a.kind);
		const before = await task();
		expect(queued(before)).toEqual(["queued"]);
		await call("owner", "POST", `/messages/${req.id}/cancel`);
		const after = await task();
		expect(queued(after)).toEqual([]);
		// v58 (#987): it never ran, so what its INSERT spent is back.
		expect(after.budget).toEqual({ ...before.budget, used: before.budget.used - 1 });
		// The notice is a reply in the task: the sender's run, not the cancelled one's.
		expect(repliesTo(req.id)[0].task_id).toBe(goal.id);
		await settle("ana", origin.id);
	});
});

describe("editing a message that waits (v31)", () => {
	it("the same row in the same place, with its new text; the person only", async () => {
		const first = await post("ana", "uno");
		const second = await post("ana", "dos");
		const r = await call("owner", "POST", `/messages/${first.id}/edit`, { body: "uno, corregido" });
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({
			id: first.id,
			state: "pending",
			body: "uno, corregido",
			created_at: first.created_at,
		});
		expect(r.body.edited_at).toMatch(/Z$/);
		expect(pushed.at(-1)).toMatchObject({ id: first.id, body: "uno, corregido" });
		expect((await claim("ana")).body).toMatchObject({ id: first.id, body: "uno, corregido" });
		await settle("ana", first.id);
		expect((await claim("ana")).body.id).toBe(second.id);
		expect(testDb.db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get()).toEqual({ n: 2 });
	});

	it("a group: those not started; the others keep the text they run with", async () => {
		const { messages } = await post(["ana", "beto"], "viejo", { clientId: "grupo-cola-3" });
		await claim("ana");
		const r = await call("owner", "POST", `/messages/${messages[0].id}/edit`, {
			body: "nuevo",
			group: true,
		});
		expect(r.body.changed.map((m: MessageRow) => [m.to_id, m.body])).toEqual([["beto", "nuevo"]]);
		expect(r.body.notPending).toMatchObject([{ to_id: "ana", state: "running" }]);
		expect(row(messages[0].id)).toMatchObject({ body: "viejo", edited_at: null });
	});

	it("an edit racing the claim: what runs is the text the row ends with", async () => {
		for (let i = 0; i < 30; i++) {
			const m = await post("ana", "antes");
			const edit = () => call("owner", "POST", `/messages/${m.id}/edit`, { body: "después" });
			const [x, y] = await Promise.all(i % 2 ? [claim("ana"), edit()] : [edit(), claim("ana")]);
			const [taken, edited] = i % 2 ? [x, y] : [y, x];
			expect(taken.body.id).toBe(m.id);
			expect(taken.body.body).toBe(edited.status === 200 ? "después" : "antes");
			expect(row(m.id).body).toBe(taken.body.body);
			await settle("ana", m.id);
		}
	});

	it("bad input is refused and changes nothing", async () => {
		const m = await post("ana", "uno");
		const edit = (body: unknown, id: number | string = m.id) =>
			call("owner", "POST", `/messages/${id}/edit`, body);
		expect((await edit({ body: "  " })).body.error).toBe("empty-body");
		expect((await edit({})).body.error).toBe("empty-body");
		expect((await edit({ body: "x".repeat(acp.config.maxMessageBytes + 1) })).status).toBe(413);
		expect((await edit({ body: "x", group: "sí" })).body.error).toBe("bad-group");
		expect((await edit({ body: "x" }, 999_999)).status).toBe(404);
		expect((await edit({ body: "x" }, "abc")).status).toBe(404);
		expect((await call("other", "POST", `/messages/${m.id}/edit`, { body: "x" })).status).toBe(404);
		expect(row(m.id)).toMatchObject({ body: "uno", edited_at: null });
	});
});

describe("why a message waits (wait)", () => {
	const waits = async (name: string) => {
		const a = (await call("owner", "GET", "/agents")).body.find(
			(x: { name: string }) => x.name === name,
		);
		return a.queue.map((q: { wait: unknown }) => q.wait);
	};
	const agent = async (name: string) =>
		(await acp.list(OWNER)).find((a) => a.name === name) as import("./agents.js").AgentRow;

	it("from what runs, what is asked and who is there, on /agents and the topic's feed", async () => {
		const first = await post("ana");
		expect(await waits("ana")).toEqual([{ reason: "starting" }]);
		await claim("ana");
		const second = await post("ana");
		const by = { messageId: first.id, conversationId: conv, work: null };
		expect(await waits("ana")).toEqual([{ reason: "session-busy", by }]);
		const q = await call("ana", "POST", "/runner/questions", {
			messageId: first.id,
			request: { message: "¿A o B?" },
		});
		expect(await waits("ana")).toEqual([
			{ reason: "waiting-owner", by: { ...by, questionId: q.body.id } },
		]);
		const feed = (await call("owner", "GET", `/conversations/${conv}/feed`)).body;
		const ana = feed.agents.find((a: { name: string }) => a.name === "ana");
		expect(ana.queue).toEqual([
			{
				id: second.id,
				conversationId: conv,
				work: null,
				taskId: null,
				since: second.created_at,
				wait: { reason: "waiting-owner", by: { ...by, questionId: q.body.id } },
			},
		]);
		expect(ana.questions).toEqual([{ id: q.body.id, messageId: first.id, conversationId: conv }]);
		testDb.db.prepare("DELETE FROM agent_questions").run();

		acp.pushActivity(await agent("ana"), [{ kind: "auth", state: "required" }]);
		expect(await waits("ana")).toEqual([{ reason: "login-needed" }]);
		acp.pushActivity(await agent("ana"), [{ kind: "turn", phase: "answered" }]);
		testDb.db.prepare("UPDATE sessions SET status = 'stopped' WHERE session_id = ?").run(SIDS.ana);
		expect(await waits("ana")).toEqual([{ reason: "runner-down" }]);
		testDb.db.prepare("UPDATE sessions SET status = 'running' WHERE session_id = ?").run(SIDS.ana);
		// Silent for long: a run is no death, an idle runner is.
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
		try {
			expect((await waits("ana"))[0].reason).toBe("session-busy");
			await settle("ana", first.id);
			vi.setSystemTime(Date.now() + 80_000);
			expect(await waits("ana")).toEqual([{ reason: "starting" }]);
			vi.setSystemTime(Date.now() + 20_000);
			expect(await waits("ana")).toEqual([{ reason: "runner-down" }]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("says `starting` of exactly what the real claims take, in order", async () => {
		// A repeatable pseudo-random sequence (mulberry32).
		let seed = 45;
		const rnd = (n: number) => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) % n;
		};
		const uuid = (n: number) => `c0000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
		const places: Array<{ context: string | null; conversation_id: string | null }> = [
			...[1, 2, 3].map((n) => ({ context: null, conversation_id: uuid(n) })),
			{ context: null, conversation_id: null },
			{ context: "wa", conversation_id: uuid(1) },
			{ context: "wb", conversation_id: null },
		];
		for (const n of [1, 2, 3])
			testDb.db
				.prepare(
					"INSERT OR IGNORE INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, ?, 't', ?, 'h')",
				)
				.run(uuid(n), OWNER, PID, uuid(n));
		const add = (p: (typeof places)[number], state: string, slot: number | null, at = "") =>
			Number(
				testDb.db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, context, conversation_id, slot, started_at) VALUES (?, 'owner', 'caro', 'request', 'x', ?, ?, ?, ?, ?)",
					)
					.run(OWNER, state, p.context, p.conversation_id, slot, at || null).lastInsertRowid,
			);
		const { sessionKey } = await import("./agents.js");
		const caps = acp.config.maxRunning;
		const seen: Record<string, number> = {};
		try {
			for (let round = 0; round < 250; round++) {
				testDb.db.prepare("DELETE FROM agent_messages").run();
				const max = 1 + rnd(4);
				const parallel = rnd(2);
				testDb.db
					.prepare(
						"UPDATE acp_agents SET max_concurrency = ?, parallel_conversations = ? WHERE agent_id = ?",
					)
					.run(max, parallel, ids.caro);
				const caro = await agent("caro");
				const free: number[] = [];
				const used = new Set<string>();
				let checkout = false;
				const holds = new Map<number, (typeof places)[number]>();
				for (let slot = 1; slot <= 4; slot++) {
					acp.setHeld(caro, slot, null);
					const p = places[rnd(places.length)];
					const key = sessionKey(p);
					// What the slot ran last: one slot per key, as the claim leaves it.
					const what = used.has(key) ? 0 : rnd(4);
					if (what) used.add(key);
					const at = `2026-11-0${slot}T00:00:00.000Z`;
					const blocked = p.context === null && checkout && !parallel;
					if (what === 1 && !blocked && (slot <= max || rnd(2))) {
						if (p.context === null) checkout = true;
						add(p, "running", slot, at);
						continue;
					}
					if (what) add(p, "done", slot, at);
					if (slot > max) continue;
					free.push(slot);
					if (what === 3) {
						holds.set(slot, p);
						acp.setHeld(caro, slot, {
							conversationId: p.context === null ? p.conversation_id : null,
							work: p.context,
							since: "",
						});
					}
				}
				const running = testDb.db
					.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE state = 'running'")
					.get() as { n: number };
				// Other suites' runs are not in this count: the cap follows what runs here.
				const known = (acp as unknown as { runningIds: Set<number> }).runningIds;
				known.clear();
				acp.config.maxRunning = rnd(4) ? 6 : running.n + rnd(2);
				const pending = Array.from({ length: 1 + rnd(5) }, () =>
					add(places[rnd(places.length)], "pending", null),
				);
				// #513: now and then a deploy's claim pause — every one waits for it, no claim takes.
				if (rnd(6) === 0) pauseClaims("test");
				else resumeClaims();
				const reasons = (await waits("caro")) as Array<{ reason: string }>;
				expect(reasons).toHaveLength(pending.length);
				for (const w of reasons) seen[w.reason] = (seen[w.reason] ?? 0) + 1;
				const state = `round ${round}: ${JSON.stringify(reasons)}`;

				const tryClaim = (slot: number) => {
					const h = holds.get(slot);
					return acp.claim(caro, slot, h ? sessionKey(h) : null);
				};
				for (const id of pending.filter((_, i) => reasons[i].reason === "starting")) {
					// Some free slot takes exactly it (which one is affinity's).
					let taken = false;
					for (const slot of free) {
						const m = await tryClaim(slot);
						if (m?.id === id) taken = true;
						else if (m) {
							testDb.db
								.prepare(
									"UPDATE agent_messages SET state = 'pending', slot = NULL, started_at = NULL, attempts = 0 WHERE id = ?",
								)
								.run(m.id);
							known.delete(m.id);
						}
						if (taken) break;
					}
					expect(taken, `${state}: #${id}`).toBe(true);
				}
				for (const slot of free) expect(await tryClaim(slot), state).toBeNull();
			}
		} finally {
			resumeClaims();
			acp.config.maxRunning = caps;
			for (const slot of [1, 2, 3, 4]) acp.setHeld(await agent("caro"), slot, null);
		}
		// The rounds really visited every reason that comes from the claim.
		for (const r of [
			"starting",
			"session-busy",
			"checkout-busy",
			"agent-full",
			"global-full",
			"slot-held",
			"claims-paused",
		])
			expect(seen[r] ?? 0, r).toBeGreaterThan(5);
	}, 30_000);

	// #513: what runs ends, what waits stays pending; lifted (or expired), the claim takes it.
	it("a claim pause: nothing starts, nothing is cancelled; it ends lifted or by itself", async () => {
		testDb.db.prepare("DELETE FROM agent_messages").run();
		const first = await post("ana");
		expect((await claim("ana")).body).toMatchObject({ id: first.id });
		const second = await post("ana", "otro");
		pauseClaims("kit");
		try {
			expect(await waits("ana")).toEqual([{ reason: "claims-paused" }]);
			await settle("ana", first.id);
			expect((await claim("ana")).status).toBe(204);
			expect(await waits("ana")).toEqual([{ reason: "claims-paused" }]);
			const row = testDb.db
				.prepare("SELECT state, attempts, cancelled_at FROM agent_messages WHERE id = ?")
				.get(second.id);
			expect(row).toEqual({ state: "pending", attempts: 0, cancelled_at: null });
		} finally {
			resumeClaims();
		}
		expect(await waits("ana")).toEqual([{ reason: "starting" }]);
		// Expired: an order 30 min old no longer holds.
		pauseClaims("kit", Date.now() - CLAIM_PAUSE_MS - 1);
		expect(claimPause()).toBeNull();
		expect((await claim("ana")).body).toMatchObject({ id: second.id });
		await settle("ana", second.id);
		// A new backend starts without it.
		pauseClaims("kit");
		clearClaimPauseAtBoot();
		expect(claimPause()).toBeNull();
	});
});
