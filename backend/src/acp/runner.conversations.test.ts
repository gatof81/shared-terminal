/**
 * acp/runner.conversations.test.ts — the REAL runner (acp-runtime/runner.mjs)
 * driving the deterministic test adapter (acp-runtime/test-agent.mjs) against
 * the REAL /api/acp router on an in-memory SQLite, with no
 * Docker: runner processes on the host, their state in a temp dir.
 *
 * What it pins (B2, v27): a slot keeps one ACP session per conversation —
 * resumed on demand, its own count when alternating —, opens nothing at
 * start, never closes a session with an open task (the next conversation
 * waits), a message to an agent busy in another topic waits `pending` and
 * runs after, and after a restart the interrupted message is reported on in
 * its own conversation's session. And two defects of the runner (#757): a
 * prompt refused because the adapter lost the session (-32002) goes back to
 * pending and runs after a reopen; a `turn` task the adapter opens with no
 * message running holds nothing and is dropped when the slot changes session.
 * And the shared skills (4A): installed into ~/.claude/skills at start
 * without touching another skill, reported in /agents; a resumed session
 * whose file names another protocol gets the current one once. And slots
 * (4.5): two conversations of one agent at once, each in its own session with
 * its own credential, whatever slot runs it. And a runner of another build
 * (deploy, rollback) runs nothing. And the project's shared instructions
 * (#1709): in the protocol, once per change, replaced and withdrawn; and the
 * protocol after a deploy — idle, with an open task, after a compaction.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
	closeSync,
	existsSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prepareDrain } from "../httpDrain.js";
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

const RUNTIME = path.resolve(__dirname, "../../../acp-runtime");
const OWNER = "u-owner";
const PID = "p-r";
const realFetch = globalThis.fetch;
let db: DatabaseSyncT;
let testDb: TestDb;
let server: http.Server;
let acp: import("./agents.js").AcpAgents;
let startDrain: () => void;
let url = "";
let tmp = "";
const tokens: Record<string, string> = {};
const runners = new Map<string, ChildProcess>();
const logs = new Map<string, string>();

const stateOf = (name: string) => path.join(tmp, name, "state");

/** One slot's runner of an agent, as `ensureRunner` launches it (without the restart loop). */
function startRunner(
	name: string,
	slot = 1,
	home = path.join(tmp, name, "home"),
	file = path.join(RUNTIME, "runner.mjs"),
	extraEnv: Record<string, string> = {},
	out?: number,
) {
	const ws = path.join(tmp, name, "workspace");
	const argv = ["--no-warnings", file, ...(slot === 1 ? [] : [String(slot)])];
	const p = spawn(process.execPath, argv, {
		env: {
			...process.env,
			HOME: home,
			ST_URL: url,
			ST_TOKEN: tokens[name],
			ST_AGENT: name,
			ACP_AGENT_CMD: path.join(tmp, "agent"),
			AGENT_CWD: ws,
			RUNNER_STATE: stateOf(name),
			// /tmp/st-tmp and /tmp/st-attach of the test's own: slot 1 prunes them at start.
			RUNNER_TMP: path.join(tmp, name, "tmp"),
			PATH: `${path.join(RUNTIME, "bin")}:${process.env.PATH}`,
			...extraEnv,
		},
		stdio: ["ignore", out ?? "pipe", out ?? "pipe"],
	});
	const keep = (b: Buffer) => logs.set(name, (logs.get(name) ?? "") + b.toString());
	p.stdout?.on("data", keep);
	p.stderr?.on("data", keep);
	runners.set(slot === 1 ? name : `${name}#${slot}`, p);
	return p;
}

async function call(method: string, p: string, body?: unknown) {
	const res = await realFetch(`${url}/api/acp${p}`, {
		method,
		headers: { "content-type": "application/json", "x-test-user": OWNER },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
type Msg = import("./agents.js").MessageRow;
const msg = (id: number) =>
	db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as unknown as Msg;
async function until<T>(
	what: string,
	fn: () => T | null | undefined | false,
	ms = 30_000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = fn();
		if (v) return v;
		if (Date.now() > end)
			throw new Error(`timed out waiting for ${what}\n${[...logs.values()].join("\n")}`);
		await new Promise((ok) => setTimeout(ok, 200));
	}
}
const settled = (id: number, ms?: number) =>
	until(
		`#${id} settled`,
		() => {
			const m = msg(id);
			return ["done", "failed", "uncertain"].includes(m.state) ? m : null;
		},
		ms,
	);
// The LAST one: a reply's answer quotes the other agent's, count included.
const count = (m: Msg) =>
	Number([...(m.result_text ?? "").matchAll(/sesión ACP: (\d+)/g)].at(-1)?.[1] ?? Number.NaN);
const post = async (to: string, body: string, conversationId: string) =>
	(await call("POST", "/messages", { to, body, conversationId })).body as Msg;

let A = "";
let B = "";
let activityHold = false;
let activityMaxHeld = 0;
const held: import("express").Response[] = [];

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Runner', 'c-r', 'h')",
	).run(PID, OWNER);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	tmp = mkdtempSync(path.join(tmpdir(), "st-runner-conv-"));
	writeFileSync(
		path.join(tmp, "agent"),
		`#!/bin/sh\nexec "${process.execPath}" "${path.join(RUNTIME, "test-agent.mjs")}" "$@"\n`,
		{ mode: 0o755 },
	);
	for (const [i, name] of ["rc", "rd", "rp", "rv", "rw", "rl", "rb", "rg", "ri", "ry"].entries()) {
		const sid = `b0000000-0000-4000-8000-00000000000${i}`;
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
		const a = await acp.create(sid, OWNER, name, { projectId: PID, runtime: "st-test-agent" });
		tokens[name] = acp.tokenFor(a.agent_id);
	}
	const app = express();
	// #1523: while `activityHold` is set, rc's activity posts get no answer (a backend that
	// does not respond); how many wait at once is the measure.
	app.use("/api/acp/runner/activity", (req, res, next) => {
		if (!activityHold || req.headers.authorization !== `Bearer ${tokens.rc}`) return next();
		held.push(res);
		activityMaxHeld = Math.max(activityMaxHeld, held.filter((r) => !r.writableEnded).length);
	});
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never))));
	server = app.listen(0, "127.0.0.1");
	startDrain = prepareDrain(server);
	await new Promise((ok) => server.once("listening", ok));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const conv = async (n: number, title: string) =>
		(
			await call("POST", "/conversations", {
				projectId: PID,
				title,
				clientRequestId: `d0000000-0000-4000-8000-00000000000${n}`,
			})
		).body.id as string;
	A = await conv(1, "Tema A");
	B = await conv(2, "Tema B");
	// rc's ~/.claude/skills before its runner: a skill of its own (never
	// touched) and one a
	// previous runner installed that left the package (removed).
	const skills = path.join(tmp, "rc", "home", ".claude", "skills");
	mkdirSync(path.join(skills, "propia"), { recursive: true });
	writeFileSync(path.join(skills, "propia", "SKILL.md"), "mía\n");
	mkdirSync(path.join(skills, "retirada"), { recursive: true });
	writeFileSync(path.join(skills, "retirada", "SKILL.md"), "vieja\n");
	writeFileSync(path.join(skills, "retirada", ".st-managed"), "");
	startRunner("rc");
	startRunner("rd");
}, 30_000);

afterAll(async () => {
	for (const p of runners.values()) p.kill("SIGKILL");
	// The adapters die with their stdin; give them a moment before the dir goes.
	await new Promise((ok) => setTimeout(ok, 300));
	server?.close();
	await testDb?.close();
	rmSync(tmp, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

describe("runner: one ACP session per conversation (B2)", () => {
	it("opens nothing at start; alternating two conversations, each keeps its own session and count", async () => {
		// Started and idle: no session file yet (nothing opened just to be closed).
		await until("runner rc claiming", () => (logs.get("rc") ?? "").includes("starting slot 1"));
		await new Promise((ok) => setTimeout(ok, 1_500));
		expect(existsSync(path.join(stateOf("rc"), "session.json"))).toBe(false);
		const a1 = await settled((await post("rc", "uno", A)).id);
		const b1 = await settled((await post("rc", "uno", B)).id);
		const a2 = await settled((await post("rc", "dos", A)).id);
		const b2 = await settled((await post("rc", "dos", B)).id);
		expect([a1, b1, a2, b2].map((m) => m.state)).toEqual(["done", "done", "done", "done"]);
		expect([count(a1), count(b1), count(a2), count(b2)]).toEqual([1, 1, 2, 2]);
		// session/new carries promptSuggestions: false (#1171); the fake adapter says when it is on.
		for (const m of [a1, b1]) expect(m.result_text).not.toContain("sugerencias de prompt activas");
		expect(readdirSync(path.join(stateOf("rc"), "conv")).sort()).toEqual(
			[`${A}.json`, `${B}.json`].sort(),
		);
		expect(existsSync(path.join(stateOf("rc"), "session.json"))).toBe(false);
	}, 60_000);

	it("each turn's usage carries the effort the adapter ran it with (#984)", async () => {
		const efforts = (m: Msg) =>
			(JSON.parse(m.usage_json ?? "[]") as { effort?: string | null }[]).map((e) => e.effort);
		const plain = await settled((await post("rc", "sin esfuerzo", A)).id);
		expect(efforts(plain)).toEqual(["default"]);
		await acp.setModelEffort(OWNER, "rc", { effort: "high" });
		const pinned = await settled((await post("rc", "con esfuerzo", A)).id);
		expect(efforts(pinned)).toEqual(["high"]);
		await acp.setModelEffort(OWNER, "rc", { effort: null });
		expect(efforts(await settled((await post("rc", "de vuelta", A)).id))).toEqual(["default"]);
	}, 60_000);

	it("a message to an agent busy in another conversation waits pending and runs after", async () => {
		const busy = await post("rc", "esperá 3", A);
		await until("busy running", () => msg(busy.id).state === "running");
		const next = await post("rc", "después", B);
		await new Promise((ok) => setTimeout(ok, 1_000));
		expect(msg(next.id).state).toBe("pending");
		const agents = (await call("GET", "/agents")).body as Array<Record<string, unknown>>;
		expect(agents.find((a) => a.name === "rc")).toMatchObject({
			runningIn: [{ id: busy.id, conversationId: A }],
			queue: [{ id: next.id, conversationId: B }],
		});
		const [d1, d2] = [await settled(busy.id), await settled(next.id)];
		expect(d2.started_at && d1.finished_at && d2.started_at >= d1.finished_at).toBe(true);
		expect(count(d2)).toBe(3); // B's third, in B's session
	}, 60_000);

	it("never closes a session with an open task: the next conversation waits until it ends", async () => {
		const pers = await settled((await post("rc", "persistente 5: consultá a @rd: tarde", A)).id);
		expect(pers.state).toBe("done");
		const next = await post("rc", "tras el proceso", B);
		await new Promise((ok) => setTimeout(ok, 2_500));
		expect(msg(next.id).state).toBe("pending"); // A's session holds a live task
		// …and /agents says so: held in A by a process («proceso en curso»).
		const held = (await call("GET", "/agents")).body.find(
			(x: { name: string }) => x.name === "rc",
		).heldBy;
		expect(held).toMatchObject([{ conversationId: A, work: null }]);
		const d = await settled(next.id);
		expect(
			Date.parse(d.started_at as string) - Date.parse(pers.finished_at as string),
		).toBeGreaterThanOrEqual(4_000);
		expect(
			(await call("GET", "/agents")).body.find((x: { name: string }) => x.name === "rc").heldBy,
		).toEqual([]);
		// The process outlived its message: its st send was refused, nothing reached @rd.
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE body = 'tarde'").get(),
		).toEqual({ n: 0 });
	}, 60_000);

	// #511: `st keep` (a file the runner reads, no backend).
	it("st keep: an unknown id is refused and writes nothing; a kept task closes the message; --drop waits for it again", async () => {
		const keepFile = path.join(stateOf("rc"), "keep", "1.json");
		const bad = await settled((await post("rc", 'st: keep no-existe "un servidor"', A)).id);
		expect(String(bad.result_text)).toContain("no es una tarea en segundo plano abierta");
		expect(String(bad.result_text)).toContain("exit 1");
		expect(existsSync(keepFile)).toBe(false);
		// Kept: the message closes once idle, with the task still running.
		const p = await settled((await post("rc", "proceso 30", A)).id);
		expect(p.state).toBe("done");
		expect(Date.parse(p.finished_at as string) - Date.parse(p.started_at as string)).toBeLessThan(
			5_000,
		);
		const [id] = Object.keys(JSON.parse(readFileSync(keepFile, "utf8")));
		expect(String(p.note)).toContain(`persistent (still running): ${id} «sleep»`);
		const listed = await settled((await post("rc", "st: keep", A)).id);
		expect(String(listed.result_text)).toContain(`${id} · shell · sleep 30 · retenida: «sleep»`);
		// Dropped: the message that drops it waits for the task again.
		const drop = await post("rc", `st: keep --drop ${id}`, A);
		await new Promise((ok) => setTimeout(ok, 4_000));
		expect(msg(drop.id).state).toBe("running");
		expect(JSON.parse(readFileSync(keepFile, "utf8"))).toEqual({});
		const d = await settled(drop.id, 60_000);
		expect(d.state).toBe("done");
		expect(Date.parse(d.finished_at as string)).toBeGreaterThanOrEqual(
			Date.parse(p.started_at as string) + 29_000,
		);
	}, 90_000);

	it("a consult and its reply stay in the conversation; the reply runs in that conversation's session", async () => {
		const m = await settled((await post("rc", "consultá a @rd: ¿hola?", B)).id);
		const consult = await until(
			"consult",
			() =>
				db
					.prepare(
						"SELECT * FROM agent_messages WHERE from_id = 'rc' AND to_id = 'rd' AND body = '¿hola?'",
					)
					.get() as Msg | undefined,
		);
		expect(consult.conversation_id).toBe(B);
		await settled(consult.id);
		const reply = await until(
			"reply",
			() =>
				db
					.prepare("SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply'")
					.get(consult.id) as Msg | undefined,
		);
		expect(reply.conversation_id).toBe(B);
		const r = await settled(reply.id);
		expect(count(r)).toBe(count(m) + 1);
	}, 60_000);

	it("after a runner restart the interrupted message is uncertain and its report runs in its conversation's session", async () => {
		const before = count(await settled((await post("rc", "antes", A)).id));
		const long = await post("rc", "esperá 30", A);
		await until("long running", () => msg(long.id).state === "running");
		await new Promise((ok) => setTimeout(ok, 500));
		runners.get("rc")?.kill("SIGKILL");
		await new Promise((ok) => setTimeout(ok, 500));
		startRunner("rc");
		const u = await settled(long.id);
		expect(u.state).toBe("uncertain");
		const report = await until(
			"report",
			() =>
				db.prepare("SELECT * FROM agent_messages WHERE recovery_of = ?").get(long.id) as
					| Msg
					| undefined,
		);
		expect(report).toMatchObject({ from_id: "system", conversation_id: A, project_id: PID });
		const r = await settled(report.id);
		// The new runner reopened A with session/resume: the option travels there too (#1171).
		expect(r.result_text).not.toContain("sugerencias de prompt activas");
		// A's session: the interrupted prompt and the report both counted there.
		expect(count(r)).toBe(before + 2);
		expect(msg(long.id).attempts).toBe(1);
		const b = await settled((await post("rc", "sigo", B)).id);
		expect(count(b)).toBeGreaterThan(3);
	}, 90_000);
});

// E5 #201: a turn cut mid-way by the adapter (or the Claude process under it)
// dying is never settled by the runner that saw it: it exits, and its restart
// recovers the message like after a runner kill — `uncertain` and the report,
// in the message's session, so the orphan turn is closed by the report and
// not by the next message.
describe("runner: a turn cut by the adapter goes through the recovery", () => {
	for (const [cmd, note] of [
		["adaptador muere", "adapter exited"],
		["error de prompt", "prompt error"],
	] as const)
		it(`${cmd}: left running, the restarted runner marks it uncertain and sends the report`, async () => {
			const before = count(await settled((await post("rc", "antes del corte", A)).id));
			const exited = new Promise((ok) => runners.get("rc")?.once("exit", ok));
			const cut = await post("rc", cmd, A);
			await exited;
			// Nothing settled it: it waits, running, for the recovery.
			expect(msg(cut.id).state).toBe("running");
			startRunner("rc");
			const u = await settled(cut.id);
			expect(u.state).toBe("uncertain");
			expect(u.note).toContain(note);
			expect(u.attempts).toBe(1);
			const report = await until(
				"report",
				() =>
					db.prepare("SELECT * FROM agent_messages WHERE recovery_of = ?").get(cut.id) as
						| Msg
						| undefined,
			);
			expect(report).toMatchObject({ from_id: "system", conversation_id: A });
			const r = await settled(report.id);
			expect(r.state).toBe("done");
			// The report ran in A's session, right after the cut prompt.
			expect(count(r)).toBe(before + 2);
		}, 90_000);
});

describe("runner: the [st-check] prompt refused (#1522)", () => {
	afterAll(() => {
		runners.get("rb")?.kill("SIGKILL");
	});

	it("is a cut turn: left running, the restarted runner marks it uncertain; the slot is not held forever", async () => {
		const flag = path.join(stateOf("rb"), "test-agent", "fail-check");
		mkdirSync(path.dirname(flag), { recursive: true });
		writeFileSync(flag, "");
		const p = startRunner("rb", 1, undefined, undefined, { BG_CHECK_MS: "1000" });
		const exited = new Promise((ok) => p.once("exit", ok));
		const m = await post("rb", "segundo plano 30", A);
		await until("check asked", () => (logs.get("rb") ?? "").includes("asking about 1 open task"));
		// Swallowed, the refusal left promptOpen set: the message never settled and the runner
		// held its slot until the adapter died.
		await Promise.race([
			exited,
			new Promise((_, no) =>
				setTimeout(() => no(new Error(`runner still holds #${m.id}`)), 10_000),
			),
		]);
		expect(msg(m.id).state).toBe("running");
		rmSync(flag);
		startRunner("rb");
		const u = await settled(m.id);
		expect(u.state).toBe("uncertain");
		expect(u.note).toContain("check error");
	}, 60_000);
});

describe("runner: the activity feed while the backend does not answer (#1523)", () => {
	it("one post in flight at a time, never a new one per second", async () => {
		activityHold = true;
		try {
			// A tool call that takes 3 s: its start and its end go out in different ticks.
			const m = await settled((await post("rc", "esperá 3", A)).id);
			expect(m.state).toBe("done");
			await new Promise((ok) => setTimeout(ok, 1_500));
			expect(held.length).toBeGreaterThan(0);
			expect(activityMaxHeld).toBe(1);
		} finally {
			activityHold = false;
			for (const r of held.splice(0)) if (!r.writableEnded) r.status(204).end();
		}
	}, 60_000);
});

describe("runner: what the adapter does on its own (#757)", () => {
	it("a prompt refused because the adapter lost the session goes back to pending and runs after a reopen", async () => {
		const died = await settled((await post("rc", "morí", A)).id);
		expect(died.state).toBe("done");
		await new Promise((ok) => setTimeout(ok, 500)); // the session is gone from the adapter
		const next = await settled((await post("rc", "después de morir", A)).id);
		expect(next.state).toBe("done");
		expect(next.attempts).toBe(2); // refused once (nothing ran), then run in the resumed session
		expect(count(next)).toBe(count(died) + 1);
		expect(logs.get("rc")).toContain(`message #${next.id}: back to pending`);
	}, 60_000);

	it("refused again right after the reopen, the message is uncertain with the note", async () => {
		const flag = path.join(stateOf("rc"), "test-agent", "lose-sessions");
		mkdirSync(path.dirname(flag), { recursive: true });
		writeFileSync(flag, "");
		try {
			const m = await settled((await post("rc", "nunca corre", B)).id);
			expect(m.state).toBe("uncertain");
			expect(m.note).toContain("tampoco estaba tras reabrirla");
			expect(m.attempts).toBe(2);
		} finally {
			rmSync(flag);
		}
		expect((await settled((await post("rc", "vuelve", B)).id)).state).toBe("done");
	}, 60_000);

	it("a turn the adapter opens with no message running holds nothing: the next message, of another conversation, closes done", async () => {
		const first = await settled((await post("rc", "turno huérfano", A)).id);
		expect(first.state).toBe("done");
		await until("orphan turn", () =>
			/task turn-\S+ \(turn\) spawned — no current message/.test(logs.get("rc") ?? ""),
		);
		const next = await settled((await post("rc", "otro tema", B)).id, 15_000);
		expect(next.state).toBe("done");
		expect(logs.get("rc")).toMatch(/dropped task\(s\) with no message of the session left: turn-/);
		expect(
			(await call("GET", "/agents")).body.find((x: { name: string }) => x.name === "rc").heldBy,
		).toEqual([]);
	}, 60_000);
});

describe("runner: the log under a message's id may be another message's (a restore reuses ids)", () => {
	const CREATED = "2026-11-30T12:00:00.000Z";
	const OTHER = "2026-11-29T12:00:00.000Z";
	const logDir = () => path.join(stateOf("rd"), "log");
	const oldResult = { state: "done", text: "respuesta vieja", stopReason: "end_turn", note: null };
	/** A message `running` in rd's slot with nobody on it, and the log found under its id; then rd starts. */
	async function found(
		prompt: Record<string, unknown>,
		rest: unknown[] = [{ settled: oldResult }],
		cut = "",
	) {
		runners.get("rd")?.kill("SIGKILL");
		await new Promise((ok) => setTimeout(ok, 300));
		const id = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, slot)
					 VALUES (?, 'owner', 'rd', 'request', 'pedido nuevo', 'running', 1, ?, ?, 1)`,
				)
				.run(OWNER, CREATED, CREATED).lastInsertRowid,
		);
		mkdirSync(logDir(), { recursive: true });
		const file = path.join(logDir(), `m-${id}.ndjson`);
		const text = `${[{ prompt: id, ...prompt }, ...rest].map((l) => `${JSON.stringify(l)}\n`).join("")}${cut}`;
		writeFileSync(file, text);
		startRunner("rd");
		return { m: await settled(id), file, text };
	}

	it("another message's settled log: released, run as new, and that log kept under another name", async () => {
		const { m, file, text } = await found({ createdAt: OTHER });
		expect(m).toMatchObject({ state: "done", attempts: 2 });
		expect(m.result_text).toContain("pedido nuevo");
		expect(m.result_text).not.toContain("respuesta vieja");
		const own = readFileSync(file, "utf8");
		expect(JSON.parse(own.split("\n")[0])).toMatchObject({ prompt: m.id, createdAt: CREATED });
		expect(own).not.toContain("respuesta vieja");
		const kept = readdirSync(logDir()).filter((f) => f.startsWith(`m-${m.id}.other-`));
		expect(kept).toHaveLength(1);
		expect(readFileSync(path.join(logDir(), kept[0]), "utf8")).toBe(text);
	}, 60_000);

	it("another message's log with no settle: released too, never uncertain", async () => {
		const { m } = await found({ createdAt: OTHER }, [{ promptResult: "end_turn" }]);
		expect(m).toMatchObject({ state: "done", attempts: 2 });
	}, 60_000);

	it("its own settled log: posted again as written", async () => {
		const { m, file, text } = await found({ createdAt: CREATED });
		expect(m).toMatchObject({ state: "done", attempts: 1, result_text: "respuesta vieja" });
		expect(readFileSync(file, "utf8")).toBe(text);
	}, 60_000);

	it("a log that cannot be read (a line cut short): uncertain, whatever the rest says, and the runner goes on", async () => {
		// Cut after a settle, and the prompt's own line cut (skipping it would release and rerun).
		for (const [rest, cut] of [
			[[{ settled: oldResult }], '{"t":1,"upd'],
			[[{ released: "x" }], '{"t":1,"prom\n{"t":2,"promptResult":"end_turn"}\n'],
			[[], "\0\0\0"],
		] as Array<[unknown[], string]>) {
			const { m } = await found({ createdAt: CREATED }, rest, cut);
			expect(m).toMatchObject({ state: "uncertain", attempts: 1, result_text: null });
			expect(m.note).toContain("log cannot be read");
			const report = await until(
				"report",
				() =>
					db
						.prepare(
							"SELECT * FROM agent_messages WHERE recovery_of = ? AND state IN ('done', 'failed', 'uncertain')",
						)
						.get(m.id) as Msg | undefined,
			);
			expect(report.state).toBe("done");
		}
	}, 90_000);

	// E5 #201: a report that is itself cut gets no report of its own — one that
	// kept failing would otherwise chain reports, a restart each, for ever.
	it("a recovery report cut mid-turn: uncertain, and no report of the report", async () => {
		runners.get("rd")?.kill("SIGKILL");
		await new Promise((ok) => setTimeout(ok, 300));
		const orig = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, finished_at)
					 VALUES (?, 'owner', 'rd', 'request', 'el interrumpido', 'uncertain', 1, ?)`,
				)
				.run(OWNER, CREATED).lastInsertRowid,
		);
		const id = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, slot, recovery_of)
					 VALUES (?, 'system', 'rd', 'request', '[st-recovery] …', 'running', 1, ?, ?, 1, ?)`,
				)
				.run(OWNER, CREATED, CREATED, orig).lastInsertRowid,
		);
		mkdirSync(logDir(), { recursive: true });
		writeFileSync(
			path.join(logDir(), `m-${id}.ndjson`),
			`${JSON.stringify({ prompt: id, createdAt: CREATED })}\n${JSON.stringify({ abandoned: "prompt error: boom" })}\n`,
		);
		startRunner("rd");
		const m = await settled(id);
		expect(m.state).toBe("uncertain");
		expect(m.note).toContain("prompt error: boom");
		await new Promise((ok) => setTimeout(ok, 1_500));
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE recovery_of = ?").get(id),
		).toEqual({
			n: 0,
		});
	}, 60_000);

	it("a log with no date (an earlier runner's) is its own", async () => {
		const { m } = await found({});
		expect(m).toMatchObject({ state: "done", attempts: 1, result_text: "respuesta vieja" });
		const u = await found({}, []);
		expect(u.m).toMatchObject({ state: "uncertain", attempts: 1 });
	}, 60_000);
});

describe("runner: shared skills and the protocol of a resumed session (4A)", () => {
	const rcAgent = async () =>
		(await call("GET", "/agents")).body.find((x: { name: string }) => x.name === "rc") as {
			skills: { hash: string | null; names: string[]; error: string | null } | null;
		};

	it("installs only the packaged skills into ~/.claude/skills and reports their hash", async () => {
		const skills = path.join(tmp, "rc", "home", ".claude", "skills");
		// rc started (and reported) in beforeAll and has run messages since.
		const { skills: reported } = await rcAgent();
		expect(reported).toMatchObject({ names: ["coordinar"], error: null });
		expect(reported?.hash).toMatch(/^[0-9a-f]{12}$/);
		expect(readFileSync(path.join(skills, "coordinar", "SKILL.md"), "utf8")).toBe(
			readFileSync(path.join(RUNTIME, "skills", "coordinar", "SKILL.md"), "utf8"),
		);
		expect(readFileSync(path.join(skills, "propia", "SKILL.md"), "utf8")).toBe("mía\n");
		expect(existsSync(path.join(skills, "retirada"))).toBe(false);
	});

	it("a slot ≥ 2 installs and reports nothing (the slots share HOME and start together)", async () => {
		const before = (await rcAgent()).skills;
		const home = path.join(tmp, "rc-slot2-home");
		const p = startRunner("rc", 2, home);
		try {
			await until("slot 2 started", () => (logs.get("rc") ?? "").includes("starting slot 2"));
			await new Promise((ok) => setTimeout(ok, 1_000));
			expect(existsSync(path.join(home, ".claude", "skills"))).toBe(false);
			expect((await rcAgent()).skills).toEqual(before);
		} finally {
			p.kill("SIGKILL");
		}
	}, 30_000);

	it("a resumed session whose file names another protocol gets the current one once", async () => {
		const sessionFile = path.join(stateOf("rc"), "conv", `${A}.json`);
		const sessionInfo = () =>
			JSON.parse(readFileSync(sessionFile, "utf8")) as { sessionId: string; protocol?: string };
		const updates = () =>
			(
				JSON.parse(
					readFileSync(
						path.join(stateOf("rc"), "test-agent", `session-${sessionInfo().sessionId}.json`),
						"utf8",
					),
				) as { protocolUpdates?: number }
			).protocolUpdates ?? 0;
		// Every session opened by this runner was given its protocol.
		const current = sessionInfo().protocol;
		expect(current).toMatch(/^[0-9a-f]{12}$/);
		expect(updates()).toBe(0);
		// The slot is in B's session; A's file as a runner before 4A left it.
		expect((await settled((await post("rc", "en B", B)).id)).state).toBe("done");
		const { protocol: _, ...old } = sessionInfo();
		writeFileSync(sessionFile, JSON.stringify(old));
		const a = await settled((await post("rc", "en A", A)).id);
		expect(a.state).toBe("done");
		expect(a.result_text).toContain("en A"); // the update is not part of the message
		expect(updates()).toBe(1);
		expect(sessionInfo().protocol).toBe(current);
		// Given once: leaving and resuming again sends nothing more.
		await settled((await post("rc", "en B otra vez", B)).id);
		await settled((await post("rc", "en A otra vez", A)).id);
		expect(updates()).toBe(1);
	}, 60_000);
});

describe("runner: the agent's instructions changed (~/.claude/CLAUDE.md, #938)", () => {
	const instructions = () => path.join(tmp, "rc", "home", ".claude", "CLAUDE.md");
	const session = () => {
		const { sessionId } = JSON.parse(
			readFileSync(path.join(stateOf("rc"), "conv", `${A}.json`), "utf8"),
		) as { sessionId: string };
		return JSON.parse(
			readFileSync(path.join(stateOf("rc"), "test-agent", `session-${sessionId}.json`), "utf8"),
		) as { instructionsDelivered?: number };
	};
	const delivered = () => session().instructionsDelivered ?? 0;
	const reopened = () =>
		((logs.get("rc") ?? "").match(/instructions changed: reopened/g) ?? []).length;

	it("the next message of the open session gets the change once, in the same session (context kept)", async () => {
		const first = await settled((await post("rc", "antes del cambio", A)).id);
		const [d0, r0] = [delivered(), reopened()];
		writeFileSync(instructions(), "# Instrucciones\n\nNuevas.\n");
		const next = await settled((await post("rc", "después del cambio", A)).id);
		expect(next.state).toBe("done");
		expect(count(next)).toBe(count(first) + 1); // the same ACP session, its history kept
		expect([delivered(), reopened()]).toEqual([d0 + 1, r0 + 1]);
		// Once: the next message, with nothing changed, runs in the open session.
		const again = await settled((await post("rc", "sin cambios", A)).id);
		expect(count(again)).toBe(count(next) + 1);
		expect([delivered(), reopened()]).toEqual([d0 + 1, r0 + 1]);
	}, 60_000);

	it("never with an open task: the session stays as it is until the task ends", async () => {
		const pers = await settled((await post("rc", "persistente 12: consultá a @rd: tarde", A)).id);
		expect(pers.state).toBe("done");
		const [d0, r0] = [delivered(), reopened()];
		writeFileSync(instructions(), "# Instrucciones\n\nOtra vez.\n");
		const held = await settled((await post("rc", "con la tarea abierta", A)).id);
		expect(held.state).toBe("done");
		expect([delivered(), reopened()]).toEqual([d0, r0]);
		// The task ended: the next message reopens and gets it.
		const ended = (logs.get("rc") ?? "").split("-> completed").length;
		await until(
			"the task ended",
			() => (logs.get("rc") ?? "").split("-> completed").length > ended,
		);
		const after = await settled((await post("rc", "tarea terminada", A)).id);
		expect(count(after)).toBe(count(held) + 1);
		expect([delivered(), reopened()]).toEqual([d0 + 1, r0 + 1]);
	}, 60_000);
});

// #1705: the Claude account's connectors are off in the session's env unless
// the agent's setting turns them on; a change reopens the session (resumed,
// context kept) on its next message, like a protocol change.
describe("runner: the Claude account's connectors (#1705)", () => {
	const reopened = () =>
		((logs.get("rc") ?? "").match(/account connectors changed: reopened/g) ?? []).length;

	it("off by default; on with the setting, in the same session; off again", async () => {
		const off = await settled((await post("rc", "sin conectores", A)).id);
		expect(off.result_text).toContain("conectores de la cuenta apagados");
		const r0 = reopened();
		expect((await call("PATCH", "/agents/rc", { accountConnectors: true })).status).toBe(200);
		try {
			const on = await settled((await post("rc", "con conectores", A)).id);
			expect(on.state).toBe("done");
			expect(on.result_text).toContain("conectores de la cuenta encendidos");
			expect(count(on)).toBe(count(off) + 1); // resumed: the history kept
			expect(reopened()).toBe(r0 + 1);
			// Nothing changed: no reopen.
			const again = await settled((await post("rc", "siguen", A)).id);
			expect(again.result_text).toContain("conectores de la cuenta encendidos");
			expect(reopened()).toBe(r0 + 1);
		} finally {
			await call("PATCH", "/agents/rc", { accountConnectors: false });
		}
		const back = await settled((await post("rc", "apagados otra vez", A)).id);
		expect(back.result_text).toContain("conectores de la cuenta apagados");
		expect(reopened()).toBe(r0 + 2);
	}, 60_000);
});

describe("runner: interchangeable slots, conversations in parallel (4.5)", () => {
	const state = (f: string) => JSON.parse(readFileSync(path.join(stateOf("rp"), f), "utf8"));
	const start = (slot: number) => startRunner("rp", slot);
	const kill = (slot: number) => runners.get(slot === 1 ? "rp" : `rp#${slot}`)?.kill("SIGKILL");
	const consultOf = (body: string) =>
		until("consult", () =>
			db.prepare("SELECT * FROM agent_messages WHERE body = ?").get(body),
		) as Promise<Msg>;
	const parallel = (on: boolean) => call("PATCH", "/agents/rp", { parallelConversations: on });

	it("two conversations at once, each in its own session and speaking for its own message", async () => {
		await acp.setMaxConcurrency(OWNER, "rp", 2);
		await parallel(true);
		start(1);
		start(2);
		await until("both waiting", () => acp.waitingClaims >= 3);
		const a = await post("rp", "esperá 4", A);
		await until("A running", () => msg(a.id).state === "running");
		const b = await post("rp", "consultá a @rd: desde B en paralelo", B);
		const db1 = await settled(b.id);
		expect(msg(a.id).state).toBe("running"); // B did not wait for A
		expect(db1.slot).not.toBe(msg(a.id).slot);
		// Its send is B's though A runs too (no adapter has the runner's token).
		expect((await consultOf("desde B en paralelo")).conversation_id).toBe(B);
		const a2 = await post("rp", "consultá a @rd: desde A", A);
		await settled(a.id);
		const da2 = await settled(a2.id);
		expect((await consultOf("desde A")).conversation_id).toBe(A);
		// Affinity: A stayed in its slot, and its session counts on.
		expect(da2.slot).toBe(msg(a.id).slot);
		expect([count(await settled(a.id)), count(da2)]).toEqual([1, 2]);
		for (const [conv, m] of [
			[A, da2],
			[B, db1],
		] as Array<[string, Msg]>)
			expect(state(`conv/${conv}.json`).slot).toBe(m.slot);
	}, 60_000);

	it("a process that outlived its message holds its slot only: the other conversations run in the other", async () => {
		const pers = await settled((await post("rp", "persistente 8: consultá a @rd: tarde rp", A)).id);
		const t0 = Date.now();
		const other = await settled((await post("rp", "mientras tanto", B)).id);
		expect(other.state).toBe("done");
		expect(other.slot).not.toBe(pers.slot);
		expect(Date.now() - t0).toBeLessThan(7_000);
		await until("process ended", () => /task \S+ -> completed/.test(logs.get("rp") ?? ""));
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE body = 'tarde rp'").get(),
		).toEqual({ n: 0 });
	}, 60_000);

	it("both slots restarted mid-run: each message uncertain, never resent, each report in its own conversation", async () => {
		await until(
			"rp idle",
			() =>
				!db
					.prepare(
						"SELECT 1 FROM agent_messages WHERE to_id = 'rp' AND state IN ('pending','running')",
					)
					.get(),
		);
		const a = await post("rp", "esperá 30", A);
		const b = await post("rp", "esperá 30", B);
		await until(
			"both running",
			() => msg(a.id).state === "running" && msg(b.id).state === "running",
		);
		await new Promise((ok) => setTimeout(ok, 500));
		kill(1);
		kill(2);
		await new Promise((ok) => setTimeout(ok, 500));
		// One at a time meanwhile: each report has its interrupted run's place all the same.
		await parallel(false);
		start(1);
		start(2);
		for (const [m, conv] of [
			[a, A],
			[b, B],
		] as Array<[Msg, string]>) {
			expect(await settled(m.id)).toMatchObject({ state: "uncertain", attempts: 1 });
			const report = await until(
				"report",
				() =>
					db
						.prepare("SELECT * FROM agent_messages WHERE recovery_of = ? AND state = 'done'")
						.get(m.id) as Msg | undefined,
			);
			expect(report).toMatchObject({ conversation_id: conv, slot: m.slot ?? msg(m.id).slot });
		}
	}, 90_000);

	it("a cap lowered to one: the slot past it closes its session and the other takes that conversation, with its history and credential", async () => {
		await parallel(true);
		const b = await settled((await post("rp", "antes", B)).id);
		const a = await settled((await post("rp", "antes", A)).id);
		expect(new Set([a.slot, b.slot])).toEqual(new Set([1, 2]));
		const two = a.slot === 2 ? { m: a, conv: A } : { m: b, conv: B };
		await call("PATCH", "/agents/rp", { maxConcurrency: 1 });
		await until("released", () =>
			new RegExp(`released \\(slot past the cap\\) the session c:${two.conv}`).test(
				logs.get("rp") ?? "",
			),
		);
		const next = await settled((await post("rp", "consultá a @rd: del otro slot", two.conv)).id);
		expect(next.slot).toBe(1);
		expect(count(next)).toBe(count(two.m) + 1);
		expect((await consultOf("del otro slot")).conversation_id).toBe(two.conv);
		// Raised again: slot 2 opens what it takes afresh, never a stale copy.
		await call("PATCH", "/agents/rp", { maxConcurrency: 2 });
		const last = await settled((await post("rp", "sigue", two.conv)).id);
		expect(count(last)).toBeGreaterThan(count(next));
	}, 60_000);

	it("one slot runs works and conversations in a row, each with its environment", async () => {
		await call("PATCH", "/agents/rp", { maxConcurrency: 1 });
		const agent = (await acp.byName(OWNER, "rp")) as { agent_id: string };
		mkdirSync(path.join(tmp, "rp", "workspace", ".st", "ctx", "w-uno"), { recursive: true });
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'w-uno', ?, ?, 'work/w-uno', 20000, 'active', 'owner')",
		).run(OWNER, agent.agent_id, PID);
		const w = (
			await call("POST", "/messages", {
				to: "rp",
				body: "consultá a @rd: desde el trabajo",
				conversationId: A,
				work: "w-uno",
			})
		).body as Msg;
		const c = await post("rp", "fuera del trabajo", A);
		const [dw, dc] = [await settled(w.id), await settled(c.id)];
		expect([dw.slot, dc.slot]).toEqual([1, 1]);
		expect(dw.result_text).toContain("trabajo w-uno");
		expect(dc.result_text).toContain("trabajo -");
		expect(await consultOf("desde el trabajo")).toMatchObject({
			conversation_id: A,
			from_context: "w-uno",
		});
	}, 60_000);

	it("no two adapters ever had the same session open (I2), through all of the above", () => {
		const seen = path.join(stateOf("rp"), "test-agent", "violations.ndjson");
		expect(existsSync(seen) ? readFileSync(seen, "utf8") : "").toBe("");
	});
});

// #373: a work closed while its session keeps a process the agent left
// running (kept with st keep) — the slot ends that process, by process group, and
// is free again; while the work is active, the process is never touched.
describe("runner: a closed work's session is closed with its tasks (#373)", () => {
	const groupAlive = (pgid: number) => {
		try {
			process.kill(-pgid, 0);
			return true;
		} catch {
			return false;
		}
	};
	let pgid = 0;
	afterAll(() => {
		// The shutdown test below counts the claims that wait: this runner is done.
		runners.get("rw")?.kill("SIGKILL");
		if (pgid && groupAlive(pgid)) process.kill(-pgid, "SIGKILL");
	});

	it("active work: the persistent group holds the slot and is not touched; closed: it is ended and the slot runs the next message", async () => {
		const agent = (await acp.byName(OWNER, "rw")) as { agent_id: string };
		mkdirSync(path.join(tmp, "rw", "workspace", ".st", "ctx", "w-grupo"), { recursive: true });
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'w-grupo', ?, ?, 'work/w-grupo', 20000, 'active', 'owner')",
		).run(OWNER, agent.agent_id, PID);
		startRunner("rw", 1, undefined, undefined, { KILL_GRACE_MS: "1000" });
		const g = (
			await call("POST", "/messages", {
				to: "rw",
				body: "grupo",
				conversationId: A,
				work: "w-grupo",
			})
		).body as Msg;
		expect((await settled(g.id)).state).toBe("done");
		pgid = JSON.parse(
			readFileSync(path.join(stateOf("rw"), "test-agent", "groups.ndjson"), "utf8").trim(),
		).pgid;
		const next = await post("rw", "después del trabajo", B);
		// Active work: well past several claims (each one says `open`), the group lives and the
		// slot keeps the work's key.
		await new Promise((ok) => setTimeout(ok, 3_000));
		expect(groupAlive(pgid)).toBe(true);
		expect(msg(next.id).state).toBe("pending");
		expect(
			(await call("GET", "/agents")).body.find((x: { name: string }) => x.name === "rw").heldBy,
		).toMatchObject([{ work: "w-grupo" }]);
		db.prepare("UPDATE agent_works SET state = 'closed' WHERE id = 'w-grupo'").run();
		const d = await settled(next.id);
		expect(d.state).toBe("done");
		// SIGTERM is ignored by the whole group: only the SIGKILL after the grace ended it.
		expect(groupAlive(pgid)).toBe(false);
		const log = logs.get("rw") ?? "";
		expect(log).toContain(`process group ${pgid}: still alive after 1000 ms, SIGKILL`);
		expect(log).toMatch(
			/work w-grupo closed: ended 1 task\(s\) \[grp-\S+ \(st keep\) grupo\], 1 process group\(s\)/,
		);
		expect(
			(await call("GET", "/agents")).body.find((x: { name: string }) => x.name === "rw").heldBy,
		).toEqual([]);
	}, 60_000);
});

// Deploy: a runner of before 4.5 is still there when the new backend answers
// its claim, and so is the new one when the backend is rolled back.
describe("runner: one of another build never runs a message", () => {
	afterAll(() => {
		for (const s of ["rv", "rv#2"]) runners.get(s)?.kill("SIGKILL");
	});
	const old = () => {
		const dir = path.join(tmp, "rv-st");
		mkdirSync(dir, { recursive: true });
		const file = path.join(dir, "runner.mjs");
		// What the runner imports goes beside it, as the package installs it.
		for (const f of [
			"authWait.mjs",
			"checkout.mjs",
			"header.mjs",
			"manager.mjs",
			"prune.mjs",
			"reference.sh",
		])
			writeFileSync(path.join(dir, f), readFileSync(path.join(RUNTIME, f)));
		const now = readFileSync(path.join(RUNTIME, "runner.mjs"), "utf8");
		// The claim of before: no contract.
		const before = now.replace("\t\t\tcontract: CONTRACT,\n", "");
		expect(before).not.toBe(now);
		writeFileSync(file, before);
		return { file, upgrade: () => writeFileSync(file, now) };
	};

	it("the old one claims nothing and hands over once its file changes; the message runs with its credential", async () => {
		await acp.setMaxConcurrency(OWNER, "rv", 2);
		const { file, upgrade } = old();
		const start = (slot: number) => startRunner("rv", slot, path.join(tmp, "rv", "home"), file);
		const ps = [start(1), start(2)];
		const exits = ps.map((p) => new Promise<number | null>((ok) => p.once("exit", ok)));
		await until("both started", () => (logs.get("rv") ?? "").includes("starting slot 2"));
		const m = await post("rv", "credencial", A);
		await new Promise((ok) => setTimeout(ok, 5_000));
		expect(msg(m.id)).toMatchObject({ state: "pending", attempts: 0 });
		upgrade();
		expect(await Promise.all(exits)).toEqual([0, 0]);
		start(1);
		start(2);
		const d = await settled(m.id);
		expect(d).toMatchObject({ state: "done", attempts: 1 });
		expect(d.result_text).toContain("claim 403 · running 403 · agents 200");
	}, 60_000);
});

describe("runner: the Manager profile fails closed (8B, ajustes §2, #1084)", () => {
	// The adapter a Manager may run on (MANAGER_ADAPTERS): the test adapter says it is that one.
	const LISTED = JSON.stringify({
		name: "@agentclientprotocol/claude-agent-acp",
		version: "0.108.0",
	});
	let space = "";
	let C1 = "";
	let C2 = "";
	const rows: Record<string, import("./agents.js").AgentRow> = {};
	const homeOf = (name: string) => path.join(tmp, name, "home");
	const memoryOf = (name: string) =>
		path.join(
			homeOf(name),
			".claude",
			"projects",
			path.join(tmp, name, "workspace").replace(/[^A-Za-z0-9]/g, "-"),
			"memory",
		);
	const manager = async (name: string, n: number) => {
		const sid = `b0000000-0000-4000-8000-0000000001${n}0`;
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, OWNER, name, `st-${sid.slice(0, 12)}`);
		rows[name] = await acp.create(sid, OWNER, name, {
			profile: "manager",
			runtime: "st-test-agent",
		});
		tokens[name] = acp.tokenFor(rows[name].agent_id);
	};
	const failedNote = async (name: string, conv: string) => {
		const m = await settled((await post(name, "hola", conv)).id);
		expect(m.state).toBe("failed");
		return String(m.note);
	};

	beforeAll(async () => {
		await manager("rm", 1);
		space = rows.rm.project_id as string;
		const conv = async (n: number) =>
			(
				await call("POST", "/conversations", {
					projectId: space,
					title: `Manager ${n}`,
					clientRequestId: `d0000000-0000-4000-8000-0000000001${n}0`,
				})
			).body.id as string;
		[C1, C2] = [await conv(1), await conv(2)];
	});
	afterAll(() => {
		for (const s of ["rm", "rh", "rk"]) runners.get(s)?.kill("SIGKILL");
	});

	it("new session (B9a, B7): the profile's options, protocol and pinned memory dir; the packaged skills removed; a file with no profile is not resumed", async () => {
		// A session file from before 8B (no profile, no epoch): a Manager never resumes it.
		mkdirSync(path.join(stateOf("rm"), "conv"), { recursive: true });
		writeFileSync(
			path.join(stateOf("rm"), "conv", `${C1}.json`),
			JSON.stringify({ sessionId: "00000000-0000-4000-8000-000000000000", cwd: "x", slot: null }),
		);
		startRunner("rm", 1, homeOf("rm"), undefined, { TEST_AGENT_INFO: LISTED });
		const m = await settled((await post("rm", "hola", C1)).id);
		expect(m.state).toBe("done");
		expect(count(m)).toBe(1);
		expect(m.result_text).toContain(
			`perfil: herramientas Bash,Read,Write,Edit · mcp estricto · hook sí · memoria ${memoryOf("rm")} · protocolo Manager · skills empaquetadas no`,
		);
		expect(m.result_text).toContain("conectores de la cuenta apagados");
		expect(existsSync(memoryOf("rm"))).toBe(true);
		expect(
			JSON.parse(readFileSync(path.join(stateOf("rm"), "conv", `${C1}.json`), "utf8")),
		).toMatchObject({
			profile: "manager",
			epoch: 0,
		});
		// Installed at start (slot 1 does not know the profile yet), removed at the first claim.
		expect(existsSync(path.join(homeOf("rm"), ".claude", "skills", "coordinar"))).toBe(false);
		const agent = (await call("GET", "/agents")).body.find(
			(x: { name: string }) => x.name === "rm",
		);
		expect(agent.skills).toMatchObject({ names: [], hash: null });
	}, 60_000);

	it("session/resume (B9b) and a runner restart (B9c): the same options again, the context kept", async () => {
		expect(count(await settled((await post("rm", "otra", C1)).id))).toBe(2);
		runners.get("rm")?.kill("SIGKILL");
		startRunner("rm", 1, homeOf("rm"), undefined, { TEST_AGENT_INFO: LISTED });
		const m = await settled((await post("rm", "tras reiniciar", C1)).id);
		expect(count(m)).toBe(3);
		expect(m.result_text).toContain("perfil: herramientas Bash,Read,Write,Edit");
		expect(logs.get("rm")).toContain(`(c:${C1})`);
		// #1705: a Manager never gets the account's connectors, on resume either.
		expect(m.result_text).toContain("conectores de la cuenta apagados");
		expect((await call("PATCH", "/agents/rm", { accountConnectors: true })).status).toBe(409);
	}, 60_000);

	it("8B.1-a the person's profile: name and zone reach the session; a change reaches it once, on the next message", async () => {
		const sessionId = () =>
			(
				JSON.parse(readFileSync(path.join(stateOf("rm"), "conv", `${C1}.json`), "utf8")) as {
					sessionId: string;
				}
			).sessionId;
		const protocolUpdates = () =>
			(
				JSON.parse(
					readFileSync(
						path.join(stateOf("rm"), "test-agent", `session-${sessionId()}.json`),
						"utf8",
					),
				) as { protocolUpdates?: number }
			).protocolUpdates ?? 0;
		const before = await settled((await post("rm", "sin perfil", C1)).id);
		expect(before.result_text).toContain("nombre Manager · zona UTC");
		const updates = protocolUpdates();
		await acp.setManagerProfile(OWNER, { displayName: "Ada", timezone: "Europe/Madrid" });
		try {
			// Same conversation, same session (resumed, not new): the new text once, the new env.
			const changed = await settled((await post("rm", "con perfil", C1)).id);
			expect(changed.state).toBe("done");
			expect(changed.result_text).toContain("zona Europe/Madrid");
			expect(count(changed)).toBe(count(before) + 1);
			expect(protocolUpdates()).toBe(updates + 1);
			const again = await settled((await post("rm", "otra vez", C1)).id);
			expect(protocolUpdates()).toBe(updates + 1);
			expect(again.result_text).toContain("zona Europe/Madrid");
		} finally {
			db.prepare("DELETE FROM manager_profile WHERE owner_user_id = ?").run(OWNER);
		}
	}, 90_000);

	it("an interrupted turn: the report opens its session with the profile too", async () => {
		const exited = new Promise((ok) => runners.get("rm")?.once("exit", ok));
		const cut = await post("rm", "adaptador muere", C1);
		await exited;
		startRunner("rm", 1, homeOf("rm"), undefined, { TEST_AGENT_INFO: LISTED });
		expect((await settled(cut.id)).state).toBe("uncertain");
		const report = await until(
			"report",
			() =>
				db.prepare("SELECT * FROM agent_messages WHERE recovery_of = ?").get(cut.id) as
					| Msg
					| undefined,
		);
		const r = await settled(report.id);
		expect(r.state).toBe("done");
		expect(r.result_text).toContain("perfil: herramientas Bash,Read,Write,Edit");
	}, 90_000);

	it("a new context epoch («Reiniciar contexto»): every conversation starts a new session, never resumed", async () => {
		expect(count(await settled((await post("rm", "en C2", C2)).id))).toBe(1);
		// The reset route is #1083's: here, the column and the row the claim reads.
		db.prepare("UPDATE acp_agents SET context_epoch = 1 WHERE agent_id = ?").run(rows.rm.agent_id);
		acp.current(rows.rm).context_epoch = 1;
		const c1 = await settled((await post("rm", "tras el reinicio", C1)).id);
		const c2 = await settled((await post("rm", "tras el reinicio", C2)).id);
		expect([count(c1), count(c2)]).toEqual([1, 1]);
		for (const c of [C1, C2])
			expect(
				JSON.parse(readFileSync(path.join(stateOf("rm"), "conv", `${c}.json`), "utf8")).epoch,
			).toBe(1);
		expect(count(await settled((await post("rm", "y sigue", C1)).id))).toBe(2);
	}, 90_000);

	it("an adapter outside MANAGER_ADAPTERS (B10d): failed with its note, no session opened", async () => {
		runners.get("rm")?.kill("SIGKILL");
		const files = () =>
			readdirSync(path.join(stateOf("rm"), "conv")).map(
				(f) => statSync(path.join(stateOf("rm"), "conv", f)).mtimeMs,
			);
		const before = files();
		startRunner("rm", 1, homeOf("rm"));
		expect(await failedNote("rm", C1)).toContain(
			"perfil del Manager no aplicable: adaptador st-test-agent@0 fuera de la lista probada",
		);
		expect(files()).toEqual(before);
		runners.get("rm")?.kill("SIGKILL");
	}, 60_000);

	it("its hook missing from the runtime (B10c): failed with its note", async () => {
		const dir = path.join(tmp, "rh-st");
		mkdirSync(dir, { recursive: true });
		for (const f of [
			"authWait.mjs",
			"checkout.mjs",
			"header.mjs",
			"manager.mjs",
			"prune.mjs",
			"reference.sh",
			"runner.mjs",
		])
			writeFileSync(path.join(dir, f), readFileSync(path.join(RUNTIME, f)));
		const p = startRunner("rm", 1, homeOf("rm"), path.join(dir, "runner.mjs"), {
			TEST_AGENT_INFO: LISTED,
		});
		try {
			expect(await failedNote("rm", C2)).toContain(
				`perfil del Manager no aplicable: falta el hook ${path.join(dir, "manager-hook.mjs")}`,
			);
		} finally {
			p.kill("SIGKILL");
		}
	}, 60_000);

	it("a profile the runner does not know (B10b): failed, nothing sent to the adapter", async () => {
		const sid = "b0000000-0000-4000-8000-000000000190";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'rk', 'st-rk', 'running')",
		).run(sid, OWNER);
		const a = await acp.create(sid, OWNER, "rk", { projectId: PID, runtime: "st-test-agent" });
		tokens.rk = acp.tokenFor(a.agent_id);
		// What a backend of after 8B could name: v60's triggers keep the column fixed, so by hand.
		db.exec("DROP TRIGGER IF EXISTS trg_agent_profile_fixed");
		db.prepare("UPDATE acp_agents SET profile = 'Manager' WHERE agent_id = ?").run(a.agent_id);
		acp.current(a).profile = "Manager";
		startRunner("rk", 1, homeOf("rk"), undefined, { TEST_AGENT_INFO: LISTED });
		expect(await failedNote("rk", A)).toContain("perfil no aplicable: desconocido («Manager»)");
		expect(existsSync(path.join(stateOf("rk"), "conv"))).toBe(false);
	}, 60_000);

	it("a developer (B10g) runs as before: no profile options, its protocol", async () => {
		const m = await settled((await post("rc", "como siempre", A)).id);
		expect(m.state).toBe("done");
		expect(m.result_text).not.toContain("perfil:");
		expect(
			JSON.parse(readFileSync(path.join(stateOf("rc"), "conv", `${A}.json`), "utf8")),
		).toMatchObject({
			profile: "developer",
			epoch: 0,
		});
	}, 60_000);
});

// Last in the file: it closes the server, as index.ts does on SIGTERM.
describe("runner: what it writes stays bounded (#311, #379)", () => {
	it("its own log past 16 MiB keeps one copy; message logs untouched for 30 days and /tmp entries for 7 go, never a running message's nor an open work's", async () => {
		const dir = path.join(stateOf("rl"), "log");
		mkdirSync(dir, { recursive: true });
		const running = Number(
			(
				db
					.prepare(
						`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, slot)
						 VALUES (?, 'owner', 'rl', 'request', 'x', 'running', 1, datetime('now'), 2) RETURNING id`,
					)
					.get(OWNER) as { id: number }
			).id,
		);
		const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
		const file = (n: string, age?: Date) => {
			writeFileSync(path.join(dir, n), "{}\n");
			if (age) utimesSync(path.join(dir, n), age, age);
			return path.join(dir, n);
		};
		const settledOld = file("m-900001.ndjson", old);
		const asideOld = file("m-900001.other-5.ndjson", old);
		const recent = file("m-900002.ndjson");
		const runningOld = file(`m-${running}.ndjson`, old);
		// /tmp/st-tmp (#539): a week untouched goes, except an open work's (its
		// worktree is in the checkout) and a running message's; nothing is followed.
		const t = path.join(tmp, "rl", "tmp");
		const outside = path.join(tmp, "rl", "outside");
		mkdirSync(outside, { recursive: true });
		writeFileSync(path.join(outside, "keep.txt"), "x");
		mkdirSync(path.join(tmp, "rl", "workspace", ".st", "ctx", "w-open"), { recursive: true });
		const entry = (root: string, n: string, link?: string) => {
			const e = path.join(t, root, n);
			mkdirSync(e, { recursive: true });
			writeFileSync(path.join(e, "f"), "12345");
			if (link) {
				symlinkSync(link, path.join(e, "out"));
				lutimesSync(path.join(e, "out"), old, old);
			}
			for (const f of [path.join(e, "f"), e]) utimesSync(f, old, old);
			return e;
		};
		const tmpOld = entry("st-tmp", "900003", outside);
		const tmpRecent = path.join(t, "st-tmp", "900004");
		mkdirSync(tmpRecent);
		const tmpWork = entry("st-tmp", "w-open");
		const tmpRunning = entry("st-tmp", String(running));
		const attachOld = entry("st-attach", "900003");
		const attachRunning = entry("st-attach", String(running));
		const own = path.join(tmp, "rl", "st-acp-runner.log");
		writeFileSync(own, Buffer.alloc(17 * 1024 * 1024, 97));
		const fd = openSync(own, "a");
		const p = startRunner("rl", 1, undefined, undefined, {}, fd);
		closeSync(fd);
		try {
			await until(
				"old message logs removed",
				() => !existsSync(settledOld) && !existsSync(asideOld),
				20_000,
			).catch((err: Error) => {
				throw new Error(`${err.message.split("\n")[0]}\n${readFileSync(own, "utf8").slice(-3000)}`);
			});
			expect(existsSync(recent)).toBe(true);
			expect(existsSync(runningOld)).toBe(true);
			await until(
				"old tmp entries removed",
				() => !existsSync(tmpOld) && !existsSync(attachOld),
				20_000,
			);
			for (const kept of [tmpRecent, tmpWork, tmpRunning, attachRunning])
				expect(existsSync(kept), kept).toBe(true);
			expect(readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("x");
			expect(statSync(`${own}.1`).size).toBe(17 * 1024 * 1024);
			expect(statSync(own).size).toBeLessThan(1024 * 1024);
			// It keeps writing at the new end of the emptied file.
			expect(readFileSync(own, "utf8")).toContain("message log(s) older than 30 days removed");
			expect(readFileSync(own, "utf8")).toContain(
				"st-tmp: 1 entry older than 7 days removed, 5 bytes freed",
			);
		} finally {
			p.kill("SIGKILL");
			db.prepare("UPDATE agent_messages SET state = 'failed' WHERE id = ?").run(running);
		}
	}, 30_000);
});

describe("runner: [st-contexto] when a session opens, and after a compaction (#512)", () => {
	const blocksOf = (conv: string) => {
		const { sessionId } = JSON.parse(
			readFileSync(path.join(stateOf("rc"), "conv", `${conv}.json`), "utf8"),
		) as { sessionId: string };
		return (
			(
				JSON.parse(
					readFileSync(path.join(stateOf("rc"), "test-agent", `session-${sessionId}.json`), "utf8"),
				) as { contextBlocks?: string[] }
			).contextBlocks ?? []
		);
	};

	it("the first prompt of a new session gets the task and the note; the next one nothing; an idle compaction brings it back once", async () => {
		const C = (
			await call("POST", "/conversations", {
				projectId: PID,
				title: "Tema C",
				clientRequestId: "d0000000-0000-4000-8000-000000000003",
			})
		).body.id as string;
		const task = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, type, title, status, assignee, created_by, updated_by) VALUES (?, ?, 'task', 'Contexto al reanudar', 'doing', 'rc', 'owner', 'owner')",
				)
				.run(OWNER, PID).lastInsertRowid,
		);
		const note = "Decisiones: vía (A).\nDescartado: el hook.\nPróximo paso: el test.";
		expect((await call("POST", `/tasks/${task}/note`, { note })).status).toBe(200);
		const send = async (body: string) =>
			(await call("POST", "/messages", { to: "rc", body, conversationId: C, task })).body as Msg;

		const first = await settled((await send("uno")).id);
		expect(first.state).toBe("done");
		const [b1] = blocksOf(C);
		expect(b1).toMatch(/^\[st-contexto\] .* al abrir la sesión \(mensaje #\d+\)/);
		expect(b1).toContain(`Tarea #${task} · task · doing · «Contexto al reanudar»`);
		expect(b1).toContain("Nota del agente, sin verificar,");
		expect(b1).toContain(note);
		// What the session was given, on the message; and not part of it.
		expect(first.context_sent).toBe(1);
		expect((await call("GET", `/messages/${first.id}/context`)).body).toEqual({ text: b1 });
		expect(first.result_text).not.toContain("st-contexto");

		const second = await settled((await send("dos")).id);
		expect(blocksOf(C)).toHaveLength(1);
		expect(second.context_sent).toBe(0);
		expect((await call("GET", `/messages/${second.id}/context`)).status).toBe(404);

		// The adapter compacts the idle session, between messages.
		await settled((await send("compactá en 1")).id);
		await until("the compaction seen", () =>
			(logs.get("rc") ?? "").includes(`session c:${C} compacted`),
		);
		const after = await settled((await send("cuatro")).id);
		const blocks = blocksOf(C);
		expect(blocks).toHaveLength(2);
		expect(blocks[1]).toContain("después de que se compactó la conversación");
		expect((await call("GET", `/messages/${after.id}/context`)).body).toEqual({ text: blocks[1] });
		// Once.
		await settled((await send("cinco")).id);
		expect(blocksOf(C)).toHaveLength(2);
		// A compaction known only by the adapter's `_meta` mark counts too.
		const marks = () =>
			((logs.get("rc") ?? "").match(new RegExp(`session c:${C} compacted`, "g")) ?? []).length;
		const before = marks();
		await settled((await send("compactá en 1 sin título")).id);
		await until("the _meta compaction seen", () => marks() > before);
		await settled((await send("seis")).id);
		expect(blocksOf(C)).toHaveLength(3);
	}, 60_000);
});

describe("runner: the main checkout follows the remote's default branch (#1706)", () => {
	const gitEnv = {
		...process.env,
		GIT_AUTHOR_NAME: "t",
		GIT_AUTHOR_EMAIL: "t@t",
		GIT_COMMITTER_NAME: "t",
		GIT_COMMITTER_EMAIL: "t@t",
	};
	const git = (cwd: string, ...a: string[]) =>
		execFileSync("git", ["-C", cwd, ...a], { env: gitEnv, stdio: ["ignore", "pipe", "pipe"] })
			.toString()
			.trim();
	const ws = () => path.join(tmp, "rg", "workspace");
	const seed = () => path.join(tmp, "rg", "seed");
	const push = (text: string) => {
		writeFileSync(path.join(seed(), "CLAUDE.md"), text);
		git(seed(), "commit", "-qam", text.trim());
		git(seed(), "push", "-q", "origin", "HEAD:main");
		return git(seed(), "rev-parse", "HEAD");
	};
	const sessionOfA = () => {
		const { sessionId } = JSON.parse(
			readFileSync(path.join(stateOf("rg"), "conv", `${A}.json`), "utf8"),
		) as { sessionId: string };
		return JSON.parse(
			readFileSync(path.join(stateOf("rg"), "test-agent", `session-${sessionId}.json`), "utf8"),
		) as { instructionsDelivered?: number };
	};
	const checkout = async () =>
		(
			(await call("GET", "/agents")).body as Array<{
				name: string;
				checkout: { state: string; reason: string | null; summary: string } | null;
			}>
		).find((a) => a.name === "rg")?.checkout;

	it("advances when clean (the resume reads the repo's new CLAUDE.md once), and says once why when it cannot", async () => {
		const remote = path.join(tmp, "rg", "remote.git");
		mkdirSync(path.join(tmp, "rg"), { recursive: true });
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
		execFileSync("git", ["clone", "-q", remote, seed()], { stdio: "ignore" });
		writeFileSync(path.join(seed(), "CLAUDE.md"), "v1\n");
		git(seed(), "add", ".");
		git(seed(), "commit", "-qm", "v1");
		git(seed(), "push", "-q", "origin", "HEAD:main");
		execFileSync("git", ["clone", "-q", remote, ws()], { stdio: "ignore" });
		// A stale checkout before the first message: opening the session brings it up to date.
		const v2 = push("v2\n");
		startRunner("rg", 1, undefined, undefined, { CHECKOUT_EVERY_MS: "0" });
		const first = await settled((await post("rg", "hola", A)).id);
		expect(first.state).toBe("done");
		expect(first.result_text).not.toContain("checkout movido"); // a new session's first turn only records
		expect(git(ws(), "rev-parse", "HEAD")).toBe(v2);
		expect((await checkout())?.state).toBe("updated");
		expect(sessionOfA().instructionsDelivered ?? 0).toBe(0); // a new session read v2 at its start

		// The repo's CLAUDE.md moves while the session is open: the next turn
		// syncs, and the session is resumed (history kept) and reads it once.
		const v3 = push("v3\n");
		const next = await settled((await post("rg", "después del cambio", A)).id);
		expect(git(ws(), "rev-parse", "HEAD")).toBe(v3);
		// #1721: what the sync brought between the two turns, said once.
		expect(next.result_text).toContain(
			`checkout movido: desde tu último turno tu checkout avanzó de ${v2.slice(0, 8)} a ${v3.slice(0, 8)} (1 commit); cambiaron 1 archivo: CLAUDE.md · `,
		);
		expect(count(next)).toBe(count(first) + 1);
		expect(sessionOfA().instructionsDelivered).toBe(1);
		expect(logs.get("rg")).toMatch(/instructions changed: reopened/);
		const same = await settled((await post("rg", "sin cambios", A)).id);
		expect(same.result_text).not.toContain("checkout movido");
		expect(count(same)).toBe(count(next) + 1);
		expect(sessionOfA().instructionsDelivered).toBe(1);

		// A local change in a tracked file: nothing moves; the header says it once.
		writeFileSync(path.join(ws(), "CLAUDE.md"), "local\n");
		push("v4\n");
		const behind = await settled((await post("rg", "con cambios locales", A)).id);
		expect(git(ws(), "rev-parse", "HEAD")).toBe(v3);
		expect(readFileSync(path.join(ws(), "CLAUDE.md"), "utf8")).toBe("local\n");
		expect(behind.result_text).toContain(
			"checkout atrasado 1: hay cambios sin commitear en archivos versionados",
		);
		expect(await checkout()).toMatchObject({ state: "behind", reason: "dirty" });
		expect((await checkout())?.summary).toMatch(/^atrasado · 1 commit detrás de origin\/main/);
		const again = await settled((await post("rg", "otra vez", A)).id);
		expect(again.result_text).not.toContain("checkout atrasado");
	}, 60_000);

	it("the project's reference branch (#1710) reaches the sync with the message: a checkout on main is never switched, and the reason names it", async () => {
		// The project names develop (Ajustes): the checkout, on main, is on another branch.
		git(seed(), "push", "-q", "origin", "HEAD:develop");
		const head = git(ws(), "rev-parse", "HEAD");
		db.prepare("UPDATE projects SET reference_branch = 'develop' WHERE project_id = ?").run(PID);
		try {
			await settled((await post("rg", "con referencia", A)).id);
			expect(await checkout()).toMatchObject({ state: "behind", reason: "other-branch" });
			expect((await checkout())?.summary).toContain("1 commit detrás de origin/develop");
			expect((await checkout())?.summary).toContain(
				"en otra rama: está en main, la referencia del proyecto es develop; no se toca ni se cambia de rama",
			);
			expect([
				git(ws(), "rev-parse", "HEAD"),
				git(ws(), "symbolic-ref", "--short", "HEAD"),
			]).toEqual([head, "main"]);
		} finally {
			db.prepare("UPDATE projects SET reference_branch = '' WHERE project_id = ?").run(PID);
		}
	}, 60_000);

	it("an instructions file that changes on every turn: at most one reopen per message, none repeated, history kept, no loop", async () => {
		const reopened = () =>
			((logs.get("rg") ?? "").match(/instructions changed: reopened/g) ?? []).length;
		// Back to clean: the next message syncs (v4) and reopens once for it.
		execFileSync("git", ["-C", ws(), "checkout", "--", "CLAUDE.md"]);
		let last = await settled((await post("rg", "limpio", A)).id);
		for (let k = 1; k <= 3; k++) {
			const [r0, d0] = [reopened(), sessionOfA().instructionsDelivered ?? 0];
			// The turn writes a rule: the NEXT message reopens, once.
			const m = await settled((await post("rg", `escribí .claude/rules/r.md: turno ${k}`, A)).id);
			expect(m.state).toBe("done");
			expect(m.attempts).toBe(1);
			expect(count(m)).toBe(count(last) + 1); // one prompt per message: none repeated, history kept
			expect(reopened() - r0).toBeLessThanOrEqual(1);
			expect((sessionOfA().instructionsDelivered ?? 0) - d0).toBe(reopened() - r0);
			if (k > 1) expect(reopened() - r0).toBe(1);
			last = m;
		}
		// The last write reopens the next message once; after it, nothing more.
		const r0 = reopened();
		last = await settled((await post("rg", "sin escribir", A)).id);
		expect(reopened()).toBe(r0 + 1);
		const quiet = await settled((await post("rg", "sin escribir otra vez", A)).id);
		expect(reopened()).toBe(r0 + 1);
		expect(count(quiet)).toBe(count(last) + 1);
		runners.get("rg")?.kill("SIGKILL");
	}, 90_000);

	it("a work's checkout too (#1721): what moved between turns, lockfiles named; a change that is no advance in other words; the agent's own commits are not news", async () => {
		startRunner("rg", 1, undefined, undefined, { CHECKOUT_EVERY_MS: "0" });
		const agent = (await acp.byName(OWNER, "rg")) as { agent_id: string };
		const wd = path.join(ws(), ".st", "ctx", "w-mov");
		execFileSync("git", ["clone", "-q", path.join(tmp, "rg", "remote.git"), wd], {
			stdio: "ignore",
		});
		db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by) VALUES (?, 'w-mov', ?, ?, 'work/w-mov', 20000, 'active', 'owner')",
		).run(OWNER, agent.agent_id, PID);
		const inWork = async (body: string) =>
			settled(
				(
					(await call("POST", "/messages", { to: "rg", body, conversationId: A, work: "w-mov" }))
						.body as Msg
				).id,
			);
		expect((await inWork("primero")).result_text).not.toContain("checkout movido");
		const before = git(wd, "rev-parse", "HEAD");
		mkdirSync(path.join(seed(), "frontend"), { recursive: true });
		writeFileSync(path.join(seed(), "frontend", "package-lock.json"), "{}\n");
		writeFileSync(path.join(seed(), "a.txt"), "a\n");
		git(seed(), "add", ".");
		git(seed(), "commit", "-qm", "deps");
		git(seed(), "push", "-q", "origin", "HEAD:main");
		git(wd, "pull", "-q", "--ff-only");
		const after = git(wd, "rev-parse", "HEAD");
		expect((await inWork("después del pull")).result_text).toContain(
			`checkout movido: desde tu último turno tu checkout avanzó de ${before.slice(0, 8)} a ${after.slice(0, 8)} (1 commit); cambiaron 2 archivos: a.txt, frontend/package-lock.json; entre ellos archivos de dependencias (frontend/package-lock.json): lo instalado puede no corresponder · `,
		);
		git(wd, "reset", "-q", "--hard", before);
		expect((await inWork("después del reset")).result_text).toContain(
			`checkout movido: desde tu último turno tu checkout cambió de ${after.slice(0, 8)} a ${before.slice(0, 8)} sin avanzar (un rebase, un reset u otra rama); cambiaron 2 archivos`,
		);
		// Its own commit, inside the turn: the next turn says nothing.
		expect((await inWork("commit b.txt: propio")).state).toBe("done");
		expect(git(wd, "rev-parse", "HEAD")).not.toBe(before);
		expect((await inWork("sin cambios")).result_text).not.toContain("checkout movido");
		// A session resumed from before #1721 (its file has no `lastHead` at all):
		// told once, generically, where the checkout is now; then as any other.
		const file = path.join(stateOf("rg"), "ctx", "w-mov.json");
		const { lastHead: _, ...legacy } = JSON.parse(readFileSync(file, "utf8")) as Record<
			string,
			unknown
		>;
		writeFileSync(file, JSON.stringify(legacy));
		const now = git(wd, "rev-parse", "HEAD");
		const old = await inWork("sesión vieja");
		expect(old.result_text).toContain(
			`checkout movido: esta sesión es anterior al registro de su commit: tu checkout está ahora en ${now.slice(0, 8)} y pudo haber cambiado desde tu último turno · `,
		);
		expect(count(old)).toBeGreaterThan(1); // the same session, resumed — not a new one
		expect((await inWork("y después")).result_text).not.toContain("checkout movido");
		runners.get("rg")?.kill("SIGKILL");
	}, 90_000);
});

// ── The project's shared instructions (#1709) ────────────────────────────
// The runner adds them to the protocol (a section), so they travel the way a
// change of the protocol does: a new session in its system prompt, a resumed
// one in one [st-protocolo] block. Direct messages: the agent moves between
// projects here, and its main session (session.json) goes with it.
describe("runner: the project's shared instructions (#1709)", () => {
	const PID2 = "p-r2";
	const file = (name: string) => path.join(stateOf(name), "session.json");
	const saved = (name: string) =>
		JSON.parse(readFileSync(file(name), "utf8")) as {
			sessionId: string;
			protocol: string | null;
			born?: string;
			project?: string;
		};
	const adapter = (name: string) =>
		JSON.parse(
			readFileSync(
				path.join(stateOf(name), "test-agent", `session-${saved(name).sessionId}.json`),
				"utf8",
			),
		) as { system: string; protocolTexts?: string[]; protocolUpdates?: number };
	const updates = (name: string) => adapter(name).protocolTexts ?? [];
	const direct = async (to: string, body: string) =>
		settled((await call("POST", "/messages", { to, body })).body.id as number);
	const setText = (pid: string, text: string) =>
		db.prepare("UPDATE projects SET instructions = ? WHERE project_id = ?").run(text, pid);

	beforeAll(() => {
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Otro', 'c-r2', 'h2')",
		).run(PID2, OWNER);
		startRunner("ri");
	});
	afterAll(() => {
		runners.get("ri")?.kill("SIGKILL");
		setText(PID, "");
		setText(PID2, "");
	});

	it("in the system prompt of a new session; a change once, replacing the old; the same text nothing; emptied: told they no longer apply", async () => {
		setText(PID, "Usá pnpm, nunca npm.");
		expect((await direct("ri", "uno")).state).toBe("done");
		const born = adapter("ri");
		expect(born.system).toContain("[st-proyecto] Instrucciones del proyecto «Runner».");
		// The currency rule (#1717) is the universal protocol's, before the project's section.
		expect(born.system.indexOf("orientan, pero no prueban cómo está algo hoy")).toBeGreaterThan(-1);
		expect(born.system.indexOf("orientan, pero no prueban")).toBeLessThan(
			born.system.indexOf("[st-proyecto]"),
		);
		expect(born.system).toContain(
			"\nUsá pnpm, nunca npm.\n[fin de las instrucciones del proyecto]",
		);
		expect(saved("ri").project).toMatch(/^[0-9a-f]{12}$/);
		expect(saved("ri").born).toBe(saved("ri").protocol);
		// The same text: nothing is given again.
		await direct("ri", "dos");
		expect(updates("ri")).toEqual([]);

		// Replaced: one block, with the new text and not the old; the session is the same one.
		setText(PID, "Usá yarn.");
		const replaced = await direct("ri", "tres");
		expect(replaced.state).toBe("done");
		expect(count(replaced)).toBe(3);
		const [r1] = updates("ri");
		expect(updates("ri")).toHaveLength(1);
		expect(r1).toContain("[st-proyecto] Instrucciones del proyecto «Runner».");
		expect(r1).toContain("sustituyen a cualquier instrucción de proyecto que hayas recibido antes");
		expect(r1).toContain("\nUsá yarn.\n");
		expect(r1).not.toContain("pnpm");
		expect(r1).not.toContain("ya no rigen");
		expect(replaced.result_text).not.toContain("st-protocolo");
		await direct("ri", "cuatro");
		expect(updates("ri")).toHaveLength(1);

		// Emptied: the old text stays in the history, so the block says it no longer applies.
		setText(PID, "");
		await direct("ri", "cinco");
		expect(updates("ri")).toHaveLength(2);
		const gone = updates("ri")[1] as string;
		expect(gone).toContain(
			"Las instrucciones del proyecto ([st-proyecto]) que recibiste antes en esta sesión ya no rigen",
		);
		expect(gone).not.toContain("Instrucciones del proyecto «");
		expect(gone).not.toContain("yarn");
		expect(saved("ri").project).toBe("");
		await direct("ri", "seis");
		expect(updates("ri")).toHaveLength(2);
		// st instructions reads the one in force.
		expect((await direct("ri", "st: instructions")).result_text).toContain(
			"el proyecto «Runner» no tiene instrucciones compartidas",
		);
		setText(PID, "# Reglas\n- tests primero");
		expect((await direct("ri", "st: instructions")).result_text).toContain(
			"Instrucciones del proyecto «Runner»:\n# Reglas\n- tests primero",
		);
		expect(updates("ri")).toHaveLength(3);
	}, 90_000);

	it("another project's text never reaches it; moving brings the new project's once; leaving, the notice that they no longer apply", async () => {
		setText(PID, "Del proyecto Runner.");
		setText(PID2, "Del proyecto Otro.");
		await direct("ri", "en Runner");
		const before = updates("ri").length;
		expect(updates("ri").join("\n") + adapter("ri").system).not.toContain("Del proyecto Otro.");

		await acp.setProject(OWNER, "ri", PID2);
		await direct("ri", "en Otro");
		const moved = updates("ri").slice(before);
		expect(moved).toHaveLength(1);
		expect(moved[0]).toContain("Instrucciones del proyecto «Otro».");
		expect(moved[0]).toContain("Del proyecto Otro.");
		expect(moved[0]).not.toContain("Del proyecto Runner.");
		expect((await direct("ri", "st: instructions")).result_text).toContain("Del proyecto Otro.");

		await acp.setProject(OWNER, "ri", null);
		await direct("ri", "sin proyecto");
		const left = updates("ri").slice(before);
		expect(left).toHaveLength(2);
		expect(left[1]).toContain("ya no rigen");
		expect(left[1]).not.toContain("Del proyecto");
		expect((await direct("ri", "st: instructions")).result_text).toContain(
			"no estás en un proyecto vivo",
		);
		await direct("ri", "otra vez");
		expect(updates("ri").slice(before)).toHaveLength(2);
		await acp.setProject(OWNER, "ri", PID);
	}, 90_000);

	it("after a compaction the session is left with the text in force: the changed one, or the notice that none applies", async () => {
		// A new session born with A in its system prompt.
		runners.get("ri")?.kill("SIGKILL");
		rmSync(file("ri"), { force: true });
		setText(PID, "Texto A.");
		startRunner("ri");
		await direct("ri", "nace con A");
		expect(adapter("ri").system).toContain("Texto A.");
		const compact = async () => {
			const seen = () =>
				(
					(logs.get("ri") ?? "").match(/compacted: the next prompt gets \[st-protocolo\] again/g) ??
					[]
				).length;
			const before = seen();
			await direct("ri", "compactá en 1");
			await until("the compaction seen", () => seen() > before);
		};
		// Born with the text in force: a compaction resends nothing.
		const quiet = (logs.get("ri") ?? "").length;
		await direct("ri", "compactá en 1");
		await until("the compaction seen", () =>
			(logs.get("ri") ?? "").slice(quiet).includes("compacted: the next prompt gets [st-contexto]"),
		);
		await direct("ri", "sin cambios");
		expect(updates("ri")).toEqual([]);

		// Changed to B: once; compacted: B again (the system prompt still says A).
		setText(PID, "Texto B.");
		await direct("ri", "con B");
		await compact();
		await direct("ri", "tras compactar con B");
		expect(updates("ri")).toHaveLength(2);
		for (const u of updates("ri")) {
			expect(u).toContain("Texto B.");
			expect(u).not.toContain("Texto A.");
		}
		await direct("ri", "y otra");
		expect(updates("ri")).toHaveLength(2);

		// Emptied: the notice; compacted: the notice again, while the system prompt has A.
		setText(PID, "");
		await direct("ri", "sin texto");
		await compact();
		await direct("ri", "tras compactar sin texto");
		const last = updates("ri").slice(2);
		expect(last).toHaveLength(2);
		for (const u of last) {
			expect(u).toContain("ya no rigen");
			expect(u).not.toContain("Texto");
		}
	}, 120_000);

	it("a secret's value in the text reaches the agent as its placeholder", async () => {
		const value = "s3cr3t-valor-largo";
		expect(
			(await call("POST", `/projects/${PID}/secrets`, { name: "INSTR_PASS", value })).status,
		).toBe(201);
		try {
			setText(PID, `La clave de prueba es ${value}.`);
			await direct("ri", "con secreto");
			const all = updates("ri").join("\n");
			expect(all).toContain("La clave de prueba es [secreto:INSTR_PASS].");
			expect(all).not.toContain(value);
			expect((await direct("ri", "st: instructions")).result_text).not.toContain(value);
		} finally {
			await call("DELETE", `/projects/${PID}/secrets/INSTR_PASS`);
		}
	}, 60_000);
});

// ── The protocol after a deploy (#1709, «a verificar») ──────────────────────
// A deploy rewrites the runner: one idle restarts into the new build, one
// with an open task keeps the old one until the task ends. Either way the
// session it resumes was born with the old protocol, so it gets the new one
// once — and again after a compaction, which may summarize that block away
// (the system prompt stays the old one).
describe("runner: the protocol of a resumed session after a deploy", () => {
	const file = () => path.join(stateOf("ry"), "session.json");
	const saved = () =>
		JSON.parse(readFileSync(file(), "utf8")) as { sessionId: string; born?: string };
	const texts = () =>
		(
			JSON.parse(
				readFileSync(
					path.join(stateOf("ry"), "test-agent", `session-${saved().sessionId}.json`),
					"utf8",
				),
			) as { protocolTexts?: string[] }
		).protocolTexts ?? [];
	const direct = async (body: string) =>
		settled((await call("POST", "/messages", { to: "ry", body })).body.id as number);
	const OLD = "(versión anterior)";
	// The build of before: the same runner, another protocol.
	const build = () => {
		const dir = path.join(tmp, "ry-st");
		mkdirSync(dir, { recursive: true });
		for (const f of [
			"authWait.mjs",
			"checkout.mjs",
			"header.mjs",
			"manager.mjs",
			"prune.mjs",
			"reference.sh",
		])
			writeFileSync(path.join(dir, f), readFileSync(path.join(RUNTIME, f)));
		const now = readFileSync(path.join(RUNTIME, "runner.mjs"), "utf8");
		const before = now.replace("de Shared Terminal.`,", `de Shared Terminal ${OLD}.\`,`);
		expect(before).not.toBe(now);
		const runner = path.join(dir, "runner.mjs");
		writeFileSync(runner, before);
		return { runner, deploy: () => writeFileSync(runner, now) };
	};
	const start = (runner: string) => {
		const p = startRunner("ry", 1, path.join(tmp, "ry", "home"), runner);
		return new Promise<number | null>((ok) => p.once("exit", ok));
	};
	afterAll(() => {
		runners.get("ry")?.kill("SIGKILL");
	});

	it("idle: the new build's protocol once; an open task: the old session goes on untouched until it ends, then once; a compaction: once more", async () => {
		// Idle during the deploy.
		let b = build();
		let exited = start(b.runner);
		await direct("antes");
		expect(saved().born).toMatch(/^[0-9a-f]{12}$/);
		b.deploy();
		expect(await exited).toBe(0);
		start(b.runner);
		const after = await direct("después");
		expect(count(after)).toBe(2); // the same session, resumed
		expect(texts()).toHaveLength(1);
		expect(texts()[0]).toContain("Sos el agente @ry de Shared Terminal.");
		expect(texts()[0]).not.toContain(OLD);
		await direct("otra");
		expect(texts()).toHaveLength(1);
		// A compaction: the system prompt is still the old build's, the block may be gone.
		await direct("compactá en 1");
		await until("the compaction seen", () =>
			(logs.get("ry") ?? "").includes("compacted: the next prompt gets [st-protocolo] again"),
		);
		await direct("tras compactar");
		expect(texts()).toHaveLength(2);
		expect(texts()[1]).not.toContain(OLD);
		await direct("y otra");
		expect(texts()).toHaveLength(2);

		// With an open task during the deploy: a new session of the old build.
		runners.get("ry")?.kill("SIGKILL");
		rmSync(file(), { force: true });
		b = build();
		exited = start(b.runner);
		await direct("nueva");
		expect(texts()).toEqual([]);
		expect((await direct("persistente 6: consultá a @rd: tarde")).state).toBe("done");
		b.deploy();
		// Same key while the task holds the session: the old build runs it, as it is.
		const held = await direct("con la tarea abierta");
		expect(held.state).toBe("done");
		expect(texts()).toEqual([]);
		expect(await exited).toBe(0);
		start(b.runner);
		await direct("ya sin tarea");
		expect(texts()).toHaveLength(1);
		expect(texts()[0]).not.toContain(OLD);
		await direct("la última");
		expect(texts()).toHaveLength(1);
	}, 120_000);
});

describe("backend shutdown with runners connected", () => {
	it("server.close() ends well before the 10 s watchdog, one runner idle and one working", async () => {
		const busy = await post("rc", "esperá 30", A);
		await until("busy running", () => msg(busy.id).state === "running");
		for (const s of ["rp", "rp#2"]) runners.get(s)?.kill("SIGKILL");
		await until("rd waiting", () => acp.waitingClaims === 1);
		const t0 = Date.now();
		startDrain();
		acp.stopWaiting();
		await new Promise((ok) => server.close(ok));
		expect(Date.now() - t0).toBeLessThan(4_000);
		expect(msg(busy.id).state).toBe("running"); // untouched: its runner goes on
	}, 60_000);
});
