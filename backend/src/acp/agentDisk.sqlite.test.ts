/**
 * acp/agentDisk.sqlite.test.ts — the agent's instructions (#938):
 * `GET`/`PUT /api/acp/agents/:name/instructions` through the REAL router, the
 * REAL scripts (the read script and Files' write script, run here by python3
 * as the container would run them) against a temp directory standing for the
 * agent's `~/.claude`. Only Docker is fake: `execCapture` runs the argv
 * locally with the state directory mapped to the temp one.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { CLAUDE_STATE_DIR } from "./agentDisk.js";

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

const OWNER = "u-owner";
const OTHER = "u-other";
const SID = "c1b2c3d4-0000-4000-8000-000000000001";
let testDb: TestDb;
let server: http.Server;
let base = "";
let agentToken = "";
let tmp = "";
let state = "";
let running = true;
const execs: string[][] = [];
const realFetch = globalThis.fetch;

const docker = {
	runningContainerId: vi.fn(async (name: string) =>
		running && name === `st-${SID.slice(0, 12)}` ? "cid-1" : null,
	),
	execCapture: vi.fn(
		async (
			_sid: string,
			argv: string[],
			opts: { maxBytes: number; stdin?: Buffer; containerId?: string },
		) => {
			const args = argv.map((a) => (a === CLAUDE_STATE_DIR ? state : a));
			execs.push(args);
			const r = spawnSync(args[0] as string, args.slice(1), {
				input: opts.stdin,
				maxBuffer: 16 * 1024 * 1024,
			});
			return {
				stdout: r.stdout.subarray(0, opts.maxBytes),
				stderr: r.stderr,
				exitCode: r.status,
				truncated: r.stdout.length > opts.maxBytes,
				timedOut: false,
			};
		},
	),
};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	vi.stubEnv("ACP_INSTRUCTIONS_PER_MINUTE", "60");
	testDb = await openTestDb();
	const db = testDb.db;
	for (const [id, name] of [
		[OWNER, "owner"],
		[OTHER, "other"],
	])
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(id, name);
	db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'qa', ?, 'running')",
	).run(SID, OWNER, `st-${SID.slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { AgentDisk } = await import("./agentDisk.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	const acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	const qa = await acp.create(SID, OWNER, "qa");
	agentToken = acp.tokenFor(qa.agent_id, "c:");
	const app = express();
	app.use(
		"/api/acp",
		buildAcpRouter(
			acpRouterDeps(acp, new AcpWorks(acp.config, {} as never), { disk: new AgentDisk(docker) }),
		),
	);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
	tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "st-agent-disk-")));
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	rmSync(tmp, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

beforeEach(() => {
	running = true;
	state = path.join(tmp, `claude-state-${Math.random().toString(36).slice(2)}`);
	mkdirSync(state);
	execs.length = 0;
});

async function call(who: string, method: string, p: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (who === "agent") headers.authorization = `Bearer ${agentToken}`;
	else headers["x-test-user"] = who;
	const res = await realFetch(base + p, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const get = () => call(OWNER, "GET", "/agents/qa/instructions");
const put = (content: string, baseHash: string | null) =>
	call(OWNER, "PUT", "/agents/qa/instructions", { content, baseHash });
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const file = () => path.join(state, "CLAUDE.md");

describe("agent instructions (~/.claude/CLAUDE.md, #938)", () => {
	it("reads what is on disk, and writes it back with the hash it was read with", async () => {
		writeFileSync(file(), "# Hola\n\nÑandú\n");
		const r = await get();
		expect(r.status).toBe(200);
		expect(r.body).toEqual({
			exists: true,
			content: "# Hola\n\nÑandú\n",
			sha256: sha("# Hola\n\nÑandú\n"),
			size: Buffer.byteLength("# Hola\n\nÑandú\n"),
			truncated: false,
			editable: true,
		});
		const w = await put("# Nuevo\r\n", r.body.sha256);
		expect(w.body).toEqual({ sha256: sha("# Nuevo\r\n"), size: 9 });
		expect(readFileSync(file(), "utf8")).toBe("# Nuevo\r\n");
		// Only the fixed scripts, through isolated python3: no shell, nothing of
		// the request but the content (stdin) and its hash.
		for (const argv of execs) expect(argv.slice(0, 3)).toEqual(["python3", "-I", "-c"]);
	});

	it("409 stale with the current hash when the file changed since it was read (e.g. from the Terminal)", async () => {
		writeFileSync(file(), "uno\n");
		const read = (await get()).body;
		writeFileSync(file(), "dos\n");
		const w = await put("tres\n", read.sha256);
		expect([w.status, w.body]).toEqual([409, { error: "stale", sha256: sha("dos\n") }]);
		expect(readFileSync(file(), "utf8")).toBe("dos\n");
	});

	it("no file yet: baseHash null creates it; null over an existing one is stale", async () => {
		expect((await get()).body).toMatchObject({ exists: false, content: "", sha256: null });
		expect((await put("primera\n", null)).status).toBe(200);
		expect(readFileSync(file(), "utf8")).toBe("primera\n");
		const again = await put("otra\n", null);
		expect([again.status, again.body]).toEqual([409, { error: "stale", sha256: sha("primera\n") }]);
	});

	it("a symlink is never followed: CLAUDE.md, or the state directory itself", async () => {
		const target = path.join(tmp, "elsewhere.md");
		writeFileSync(target, "secreto\n");
		symlinkSync(target, file());
		expect(await get()).toEqual({ status: 409, body: { error: "not-a-file" } });
		expect((await put("x", sha("secreto\n"))).body.error).toBe("not-a-file");
		expect(readFileSync(target, "utf8")).toBe("secreto\n");
		// The state directory replaced by a link to another directory.
		const other = path.join(tmp, `other-${Math.random().toString(36).slice(2)}`);
		mkdirSync(other);
		writeFileSync(path.join(other, "CLAUDE.md"), "ajeno\n");
		rmSync(state, { recursive: true });
		symlinkSync(other, state);
		expect((await get()).body.error).toBe("unavailable");
		expect((await put("x", sha("ajeno\n"))).body.error).toBe("unavailable");
		expect(readFileSync(path.join(other, "CLAUDE.md"), "utf8")).toBe("ajeno\n");
	});

	it("past 1 MiB, or not UTF-8: shown, not editable; a write over it is stale", async () => {
		const big = Buffer.alloc(1024 * 1024 + 10, "a");
		writeFileSync(file(), big);
		const r = (await get()).body;
		expect(r).toMatchObject({ exists: true, size: big.length, truncated: true, editable: false });
		expect(r.content.length).toBe(1024 * 1024);
		expect(r.sha256).toBe(sha(big));
		expect((await put("chico", r.sha256)).body.error).toBe("stale");
		writeFileSync(file(), Buffer.from([0x61, 0xff, 0x62]));
		expect((await get()).body).toMatchObject({ editable: false, truncated: false });
	});

	it("validates the body before reaching the container", async () => {
		writeFileSync(file(), "x");
		const h = sha("x");
		const bad = async (b: unknown) =>
			(await call(OWNER, "PUT", "/agents/qa/instructions", b)).status;
		expect(await bad({ content: 1, baseHash: h })).toBe(400);
		expect(await bad({ content: "a\uD800b", baseHash: h })).toBe(400);
		expect(await bad({ content: "a", baseHash: "nope" })).toBe(400);
		expect(await bad({ content: "a" })).toBe(400);
		expect(await bad({ content: "a".repeat(1024 * 1024 + 1), baseHash: h })).toBe(413);
		expect(execs).toEqual([]);
		// Exactly 1 MiB is accepted.
		expect((await put("a".repeat(1024 * 1024), h)).status).toBe(200);
	});

	it("a stopped session is 409 session-not-running; owner only; another owner's agent is 404", async () => {
		running = false;
		expect(await get()).toEqual({ status: 409, body: { error: "session-not-running" } });
		expect((await put("x", null)).body.error).toBe("session-not-running");
		running = true;
		expect((await call("agent", "GET", "/agents/qa/instructions")).status).toBe(403);
		expect(
			(await call("agent", "PUT", "/agents/qa/instructions", { content: "x", baseHash: null }))
				.status,
		).toBe(403);
		expect((await call(OTHER, "GET", "/agents/qa/instructions")).status).toBe(404);
		expect((await call(OWNER, "GET", "/agents/nadie/instructions")).status).toBe(404);
		expect(execs).toEqual([]);
	});
	it("the large body is parsed only after authentication and the owner check", async () => {
		const big = JSON.stringify({ content: "a".repeat(2 * 1024 * 1024), baseHash: null });
		const raw = (headers: Record<string, string>) =>
			realFetch(`${base}/agents/qa/instructions`, {
				method: "PUT",
				headers: { "content-type": "application/json", ...headers },
				body: big,
			}).then((r) => r.status);
		expect(await raw({})).toBe(401);
		expect(await raw({ authorization: `Bearer ${agentToken}` })).toBe(403);
		// The owner's: parsed (7 MiB limit), then refused for its size.
		expect(await raw({ "x-test-user": OWNER })).toBe(413);
		// 1 MiB of control characters is ~6 MiB of JSON: accepted.
		writeFileSync(file(), "x");
		expect((await put("\u0001".repeat(1024 * 1024), sha("x"))).status).toBe(200);
		// Other routes keep the general limit.
		const msg = await realFetch(`${base}/message-templates`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-test-user": OWNER },
			body: big,
		});
		expect(msg.status).toBe(413);
	});

	it("reads and writes are rate-limited per caller (each is a docker exec)", async () => {
		// OTHER: a caller that made one call so far in this file; the limit is 60 here.
		const statuses: number[] = [];
		for (let i = 0; i < 61; i++)
			statuses.push((await call(OTHER, "GET", "/agents/qa/instructions")).status);
		expect(statuses.slice(0, 59).every((s) => s === 404)).toBe(true);
		const r = await call(OTHER, "PUT", "/agents/qa/instructions", { content: "x", baseHash: null });
		expect([r.status, r.body]).toEqual([429, { error: "rate-limited", scope: "instructions" }]);
		// Per caller: the owner is not affected.
		expect((await get()).status).not.toBe(429);
	});
});
