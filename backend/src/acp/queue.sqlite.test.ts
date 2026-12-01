/**
 * acp/queue.sqlite.test.ts — a message that still waits (v31): cancelling it and
 * changing its text, on the real database module and router (Docker is a stub).
 *
 * What it pins: the claim and the cancel never both win; a cancelled message is
 * terminal and quiet; a group changes only what had not started; an edit keeps
 * the place in the queue; who may do what.
 */

import { execFile } from "node:child_process";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import type { MessageRow } from "./agents.js";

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
const tokens: Record<string, string> = {};
const pushed: MessageRow[] = [];

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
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
		tokens[name] = acp.tokenFor(a.agent_id);
	}
	const app = express();
	app.use("/api/acp", buildAcpRouter(acp, new AcpWorks(acp.config, {} as never)));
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
			...(person ? { "x-test-user": person } : { authorization: `Bearer ${tokens[who]}` }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const post = async (to: string | string[], body = "hacé algo", extra: object = {}) =>
	(await call("owner", "POST", "/messages", { to, body, conversationId: conv, ...extra })).body;
const claim = (agent: string) => call(agent, "POST", "/runner/claim");
const settle = (agent: string, id: number, state = "done") =>
	call(agent, "POST", `/runner/messages/${id}/result`, { state, text: "ok" });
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
			const cancel = () => call("owner", "POST", `/messages/${m.id}/cancel`);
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
	});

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
							ST_TOKEN: tokens.ana,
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

	it("a cancelled message leaves the board's activity and spends what it spent", async () => {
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
		expect(after.budget).toEqual(before.budget);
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
