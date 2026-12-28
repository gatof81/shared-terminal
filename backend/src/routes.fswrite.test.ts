/**
 * routes.fswrite.test.ts — `PUT /sessions/:id/fs/file` (#895): the write
 * route's contract with a fake Docker whose `execCapture` answers as the
 * container script would. The script itself runs against the real image in
 * fsWrite.smoke.ts.
 */

import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// uploads.ts derives the upload temp dir from WORKSPACE_ROOT when it loads.
vi.hoisted(() => {
	process.env.WORKSPACE_ROOT = `/tmp/st-fswrite-test-${process.pid}`;
});
const authStubs = vi.hoisted(() => {
	const requireAuth = (
		req: { userId?: string; headers: Record<string, string | undefined> },
		res: { status: (n: number) => { json: (b: unknown) => void } },
		next: () => void,
	) => {
		const user = req.headers["x-test-user"];
		if (!user) {
			res.status(401).json({ error: "Authentication required" });
			return;
		}
		req.userId = user;
		next();
	};
	return {
		requireAuth,
		requireAdmin: requireAuth,
		AUTH_COOKIE_NAME: "st_token",
		setAuthCookie: () => {},
		clearAuthCookie: () => {},
		extractTokenFromCookieHeader: () => null,
		verifyJwt: () => null,
		hasAnyUsers: async () => true,
		isUserAdmin: async () => false,
		registerUser: () => {},
		loginUser: () => {},
		listInvites: async () => [] as unknown[],
		createInvite: () => {},
		revokeInvite: () => {},
		InvalidCredentialsError: class extends Error {},
		UsernameTakenError: class extends Error {},
		InviteRequiredError: class extends Error {},
		InviteQuotaExceededError: class extends Error {},
	};
});
vi.mock("./auth.js", () => authStubs);

const dbStubs = vi.hoisted(() => {
	const sessionRows = new Map<string, Record<string, unknown>>();
	const row = (
		session_id: string,
		user_id: string,
		status: string,
		container_id: string | null,
	) => ({
		session_id,
		user_id,
		name: session_id,
		status,
		container_id,
		container_name: `st-${session_id}`,
		cols: 80,
		rows: 24,
		env_vars: "{}",
		created_at: "2026-01-01 00:00:00",
		last_connected_at: null,
		external_ref: null,
	});
	for (const [id, user, status, cid] of [
		["sess-1", "u1", "running", "ctr-1"],
		["sess-2", "u2", "running", "ctr-2"],
		["sess-stopped", "u1", "stopped", null],
		// Row says running but the container id is gone (reconcile lag).
		["sess-limbo", "u1", "running", null],
	] as const) {
		sessionRows.set(id, row(id, user, status, cid));
	}
	return {
		sessionRows,
		dbQuery: async (sql: string, params: unknown[] = []) => {
			const hit = /FROM sessions WHERE session_id = \?/.test(sql)
				? sessionRows.get(String(params[0]))
				: undefined;
			return {
				results: hit ? [hit] : [],
				meta: { changes: 0 },
			};
		},
	};
});
vi.mock("./db.js", () => dbStubs);

import { createHash } from "node:crypto";
import type { BootstrapBroadcaster } from "./bootstrap.js";
import type { DockerManager } from "./dockerManager.js";
import { FS_WRITE_PATH_RE, uploadName, WRITE_IN_FLIGHT_PER_USER } from "./routes/files.js";
import { buildRouter } from "./routes.js";
import { SessionManager } from "./sessionManager.js";
import { FS_WRITE_SCRIPT, WRITE_MAX_BYTES } from "./workspaceWrite.js";

type Capture = {
	stdout: Buffer;
	stderr: Buffer;
	exitCode: number | null;
	truncated: boolean;
	timedOut: boolean;
};
type ExecCall = {
	sessionId: string;
	argv: string[];
	opts: { containerId?: string; cwd?: string; stdin?: Buffer };
};
const json = (v: unknown, extra: Partial<Capture> = {}): Capture => ({
	stdout: Buffer.from(`${JSON.stringify(v)}\n`),
	stderr: Buffer.alloc(0),
	exitCode: 0,
	truncated: false,
	timedOut: false,
	...extra,
});
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const BASE = sha("old");
const WS = "/home/developer/workspace";

afterAll(async () => {
	await fs.rm(process.env.WORKSPACE_ROOT as string, { recursive: true, force: true });
});

let execCalls: ExecCall[];
// Per mode (`resolve` | `write`): what the script answers.
let answers: Record<string, (argv: string[], stdin?: Buffer) => Capture | Promise<Capture>>;

function makeFakeDocker(): DockerManager {
	return {
		execCapture: vi.fn(async (sessionId: string, argv: string[], opts: ExecCall["opts"]) => {
			execCalls.push({ sessionId, argv, opts });
			const a = answers[argv[4] as string];
			if (!a) throw new Error(`unscripted: ${argv.slice(4).join(" ")}`);
			return a(argv, opts.stdin);
		}),
	} as unknown as DockerManager;
}

let server: http.Server | null = null;
let baseUrl = "";

beforeEach(async () => {
	execCalls = [];
	answers = {
		resolve: (argv) => json({ ok: true, rels: argv.slice(6) }),
		write: (argv, stdin) =>
			json({
				ok: true,
				rel: argv[7],
				sha256: sha(stdin ?? ""),
				size: stdin?.length,
				mtimeNs: "1796000000000000000",
			}),
	};
	const sessions = new SessionManager();
	const router = buildRouter(sessions, makeFakeDocker(), {} as BootstrapBroadcaster, {
		login: { ipMax: 1000, ipWindowMs: 60_000, usernameMax: 1000, usernameWindowMs: 60_000 },
		register: { ipMax: 1000, ipWindowMs: 60_000 },
		invitesCreate: { ipMax: 1000, ipWindowMs: 60_000 },
		invitesList: { ipMax: 1000, ipWindowMs: 60_000 },
		invitesRevoke: { ipMax: 1000, ipWindowMs: 60_000 },
		fileUpload: { ipMax: 1000, ipWindowMs: 60_000 },
		logout: { ipMax: 1000, ipWindowMs: 60_000 },
		authStatus: { ipMax: 1000, ipWindowMs: 60_000 },
		adminStats: { ipMax: 1000, ipWindowMs: 60_000 },
		adminAction: { ipMax: 1000, ipWindowMs: 60_000 },
		exec: { ipMax: 1000, ipWindowMs: 60_000 },
		fileWrite: { ipMax: 1000, ipWindowMs: 60_000 },
	});
	const app = express();
	// As index.ts: the global 100 KB parser leaves the write route alone.
	const globalJson = express.json();
	app.use((req, res, next) =>
		FS_WRITE_PATH_RE.test(req.path) ? next() : globalJson(req, res, next),
	);
	app.use("/api", router);
	const s = http.createServer(app);
	server = s;
	await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
	baseUrl = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
});

afterEach(async () => {
	const s = server;
	server = null;
	if (s) await new Promise<void>((r) => s.close(() => r()));
});

function put(
	body: unknown,
	opts: { sessionId?: string; user?: string | null; query?: string; type?: string } = {},
): Promise<Response> {
	const headers: Record<string, string> = { "content-type": opts.type ?? "application/json" };
	if (opts.user !== null) headers["x-test-user"] = opts.user ?? "u1";
	return fetch(`${baseUrl}/api/sessions/${opts.sessionId ?? "sess-1"}/fs/file${opts.query ?? ""}`, {
		method: "PUT",
		headers,
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}
const good = (extra: Record<string, unknown> = {}) => ({
	path: "src/a.ts",
	content: "new",
	baseHash: BASE,
	...extra,
});

describe("PUT /sessions/:id/fs/file (#895)", () => {
	it("resolves, then writes inside the owner's container: fixed script, root and path as argv, content on stdin", async () => {
		const res = await put(good());
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			path: "src/a.ts",
			sha256: sha("new"),
			size: 3,
			mtime: new Date(1796000000000).toISOString(),
		});
		expect(execCalls.map((c) => c.argv.slice(4))).toEqual([
			["resolve", WS, "src/a.ts"],
			["write", WS, "src/a.ts", "src/a.ts", BASE, "3", sha("new"), String(WRITE_MAX_BYTES)],
		]);
		for (const c of execCalls) {
			expect(c.argv.slice(0, 4)).toEqual(["python3", "-I", "-c", FS_WRITE_SCRIPT]);
			expect(c.sessionId).toBe("sess-1");
			expect(c.opts.containerId).toBe("ctr-1");
		}
		expect(execCalls[0]?.opts.stdin).toBeUndefined();
		expect(execCalls[1]?.opts.stdin?.toString()).toBe("new");
	});

	it("keeps bytes exact: CRLF, BOM and multi-byte text reach stdin unchanged", async () => {
		const content = "\uFEFFlínea 1\r\nlínea 2\r\n";
		expect((await put(good({ content }))).status).toBe(200);
		expect(execCalls[1]?.opts.stdin?.equals(Buffer.from(content, "utf8"))).toBe(true);
	});

	it("a body over the global 100 KB parser's limit is still accepted (own parser), 1 MiB is the cap", async () => {
		expect((await put(good({ content: "a".repeat(WRITE_MAX_BYTES) }))).status).toBe(200);
		const big = await put(good({ content: "a".repeat(WRITE_MAX_BYTES + 1) }));
		expect(big.status).toBe(413);
		expect(execCalls).toHaveLength(2);
	});

	it("refuses anything but JSON (text/plain skips the CSRF preflight) and bad fields, before any exec", async () => {
		expect((await put(JSON.stringify(good()), { type: "text/plain" })).status).toBe(400);
		for (const b of [
			good({ path: undefined }),
			good({ path: "/etc/passwd" }),
			good({ path: "../sess-2/a" }),
			good({ path: "." }),
			good({ path: "a/../.." }),
			good({ content: 3 }),
			good({ content: "\uD800x" }),
			good({ baseHash: "abc" }),
		])
			expect((await put(b)).status).toBe(400);
		expect(execCalls).toEqual([]);
	});

	it("foreign = missing, unauthenticated = 401, a restricted path = 403 — no exec", async () => {
		expect((await put(good(), { sessionId: "sess-2" })).status).toBe(404);
		expect((await put(good(), { sessionId: "nope" })).status).toBe(404);
		expect((await put(good(), { user: null })).status).toBe(401);
		for (const p of [".env", ".ssh/id_rsa", ".git/config", ".st/acp/x", "a/.git/hooks/pre-commit"])
			expect((await put(good({ path: p }))).status).toBe(403);
		expect(execCalls).toEqual([]);
	});

	it("a stopped session (or one with no container) is 409 session-not-running", async () => {
		for (const sid of ["sess-stopped", "sess-limbo"]) {
			const r = await put(good(), { sessionId: sid });
			expect(r.status).toBe(409);
			expect((await r.json()).code).toBe("session-not-running");
		}
		expect(execCalls).toEqual([]);
	});

	it("a path that RESOLVES somewhere restricted is refused before the write exec", async () => {
		answers.resolve = () => json({ ok: true, rels: [".ssh/authorized_keys"] });
		const r = await put(good({ path: "docs/authorized_keys" }));
		expect(r.status).toBe(403);
		expect((await r.json()).code).toBe("restricted");
		expect(execCalls.map((c) => c.argv[4])).toEqual(["resolve"]);
	});

	it("passes the resolved path to the write, which must find the same", async () => {
		answers.resolve = () => json({ ok: true, rels: ["real/a.ts"] });
		await put(good({ path: "link/a.ts" }));
		expect(execCalls[1]?.argv.slice(4, 8)).toEqual(["write", WS, "link/a.ts", "real/a.ts"]);
	});

	it("stale: 409 with the current hash; the script's other refusals keep their code", async () => {
		const now = sha("theirs");
		answers.write = () => json({ ok: false, error: "stale", sha256: now });
		let r = await put(good());
		expect(r.status).toBe(409);
		expect(await r.json()).toMatchObject({ code: "stale", sha256: now });
		for (const [error, status] of [
			["symlink", 409],
			["not-a-file", 409],
			["moved", 409],
			["not-found", 404],
			["outside-workspace", 403],
			["incomplete-input", 502],
			["io-error", 502],
		] as const) {
			answers.write = () => json({ ok: false, error });
			r = await put(good());
			expect(r.status).toBe(status);
			expect((await r.json()).code).toBe(
				error === "incomplete-input" || error === "io-error" ? "write-failed" : error,
			);
		}
	});

	it("no answer from the write (cut, timeout, container gone) is outcome-unknown, never success", async () => {
		for (const a of [
			() => json({}, { stdout: Buffer.alloc(0), exitCode: null }),
			() => json({ ok: true }, { exitCode: 124, timedOut: true }),
			() => {
				throw Object.assign(new Error("socket hang up"), {});
			},
		]) {
			answers.write = a;
			const r = await put(good());
			expect(r.status).toBe(502);
			expect((await r.json()).code).toBe("outcome-unknown");
		}
	});

	it("work=<id> writes under the work's worktree only when the work is active", async () => {
		// The db stub knows no works: an unknown work is the same 404 as a foreign session.
		expect((await put(good(), { query: "?work=w1" })).status).toBe(404);
		expect(execCalls).toEqual([]);
	});

	it("holds at most WRITE_IN_FLIGHT_PER_USER writes per user until their execs end", async () => {
		const gates: Array<() => void> = [];
		answers.resolve = (argv) =>
			new Promise<Capture>((resolve) =>
				gates.push(() => resolve(json({ ok: true, rels: argv.slice(6) }))),
			);
		const pending = Array.from({ length: WRITE_IN_FLIGHT_PER_USER }, () => put(good()));
		while (gates.length < WRITE_IN_FLIGHT_PER_USER) await new Promise((r) => setTimeout(r, 5));
		const busy = await put(good());
		expect(busy.status).toBe(429);
		for (const g of gates) g();
		for (const p of await Promise.all(pending)) expect(p.status).toBe(200);
	});
});

// ── Create, rename, delete, upload (#895 PR 2) ───────────────────────────────

function send(
	method: string,
	route: string,
	body?: unknown,
	opts: { sessionId?: string; user?: string | null; noUploadHeader?: boolean } = {},
): Promise<Response> {
	const headers: Record<string, string> = {};
	if (body !== undefined && !(body instanceof FormData))
		headers["content-type"] = "application/json";
	if (opts.user !== null) headers["x-test-user"] = opts.user ?? "u1";
	if (body instanceof FormData && !opts.noUploadHeader) headers["x-st-upload"] = "1";
	return fetch(`${baseUrl}/api/sessions/${opts.sessionId ?? "sess-1"}/fs/${route}`, {
		method,
		headers,
		body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
	});
}
const ok = () => json({ ok: true });
const modes = () => execCalls.map((c) => c.argv[4]);

describe("POST /fs/entry", () => {
	it("creates an empty file or a directory, never over anything", async () => {
		answers.create = ok;
		let r = await send("POST", "entry", { path: "src/new.ts", type: "file" });
		expect(r.status).toBe(201);
		expect(await r.json()).toEqual({ path: "src/new.ts", type: "file" });
		expect(execCalls[1]?.argv.slice(4)).toEqual([
			"create",
			WS,
			"src/new.ts",
			"src/new.ts",
			"file",
			"0",
			sha(""),
		]);
		expect(execCalls[1]?.opts.stdin?.length).toBe(0);
		r = await send("POST", "entry", { path: "src/d", type: "dir" });
		expect(r.status).toBe(201);
		expect(execCalls[3]?.argv[8]).toBe("dir");
		answers.create = () => json({ ok: false, error: "exists" });
		r = await send("POST", "entry", { path: "src/new.ts", type: "file" });
		expect(r.status).toBe(409);
		expect((await r.json()).code).toBe("exists");
	});

	it("refuses a bad type, the root, a restricted path, a stopped session — no exec", async () => {
		expect((await send("POST", "entry", { path: "a", type: "link" })).status).toBe(400);
		expect((await send("POST", "entry", { path: ".", type: "dir" })).status).toBe(400);
		expect((await send("POST", "entry", { path: ".git/hooks/x", type: "file" })).status).toBe(403);
		expect(
			(await send("POST", "entry", { path: "a", type: "dir" }, { sessionId: "sess-stopped" }))
				.status,
		).toBe(409);
		expect(
			(await send("POST", "entry", { path: "a", type: "dir" }, { sessionId: "sess-2" })).status,
		).toBe(404);
		expect(execCalls).toEqual([]);
	});
});

describe("POST /fs/rename", () => {
	it("resolves both sides, then renames with the resolved pair", async () => {
		answers.rename = ok;
		const r = await send("POST", "rename", { from: "a.ts", to: "lib/a.ts" });
		expect(r.status).toBe(200);
		expect(await r.json()).toEqual({ from: "a.ts", to: "lib/a.ts" });
		expect(execCalls.map((c) => c.argv.slice(4))).toEqual([
			["resolve", WS, "a.ts", "lib/a.ts"],
			["rename", WS, "a.ts", "lib/a.ts", "a.ts", "lib/a.ts"],
		]);
	});

	it("either side restricted, as asked or as resolved, is 403 before the rename", async () => {
		expect((await send("POST", "rename", { from: ".env", to: "env.txt" })).status).toBe(403);
		expect((await send("POST", "rename", { from: "a", to: ".ssh/a" })).status).toBe(403);
		expect(execCalls).toEqual([]);
		answers.resolve = () => json({ ok: true, rels: ["a", ".git/a"] });
		expect((await send("POST", "rename", { from: "a", to: "docs/a" })).status).toBe(403);
		expect(modes()).toEqual(["resolve"]);
	});

	it("exists and invalid keep their code", async () => {
		for (const [error, status] of [
			["exists", 409],
			["invalid", 400],
			["not-found", 404],
		] as const) {
			answers.rename = () => json({ ok: false, error });
			const r = await send("POST", "rename", { from: "a", to: "b" });
			expect(r.status).toBe(status);
			expect((await r.json()).code).toBe(error);
		}
	});
});

describe("restricted pairs (.config of .config/gh): never moved or deleted whole", () => {
	it("renaming the head of a pair is restricted, as asked or as resolved, before the rename", async () => {
		answers.rename = ok;
		let r = await send("POST", "rename", { from: ".config", to: "cfg" });
		expect(r.status).toBe(403);
		expect((await r.json()).code).toBe("restricted");
		answers.resolve = () => json({ ok: true, rels: [".CONFIG", "cfg"] });
		r = await send("POST", "rename", { from: "link", to: "cfg" });
		expect(r.status).toBe(403);
		expect(modes()).toEqual(["resolve", "resolve"]);
	});

	it("a recursive delete of the head is restricted before the delete; a non-recursive one (empty dir) is not", async () => {
		answers.delete = ok;
		const r = await send("DELETE", "entry?path=.config&recursive=true");
		expect(r.status).toBe(403);
		expect((await r.json()).code).toBe("restricted");
		expect(modes()).toEqual(["resolve"]);
		expect((await send("DELETE", "entry?path=.config")).status).toBe(200);
	});

	it("a pair deeper in the tree (the script's walk) is restricted too", async () => {
		answers.delete = () => json({ ok: false, error: "restricted" });
		const r = await send("DELETE", "entry?path=proj&recursive=true");
		expect(r.status).toBe(403);
		expect((await r.json()).code).toBe("restricted");
	});
});

describe("DELETE /fs/entry", () => {
	it("deletes; recursive only when asked as recursive=true", async () => {
		answers.delete = ok;
		expect((await send("DELETE", "entry?path=src/old")).status).toBe(200);
		expect((await send("DELETE", "entry?path=src/old&recursive=true")).status).toBe(200);
		expect((await send("DELETE", "entry?path=src/old&recursive=1")).status).toBe(200);
		expect(execCalls.filter((c) => c.argv[4] === "delete").map((c) => c.argv[8])).toEqual([
			"0",
			"1",
			"0",
		]);
	});

	it("the root, .git and .st themselves are refused without an exec; a tree holding them is 409 protected", async () => {
		for (const q of ["", "?path=", "?path=.", "?path=.git", "?path=.st", "?path=sub/.git"])
			expect([400, 403]).toContain((await send("DELETE", `entry${q}`)).status);
		expect(execCalls).toEqual([]);
		answers.delete = () => json({ ok: false, error: "protected" });
		const r = await send("DELETE", "entry?path=vendor&recursive=true");
		expect(r.status).toBe(409);
		expect((await r.json()).code).toBe("protected");
		answers.delete = () => json({ ok: false, error: "not-empty" });
		expect((await send("DELETE", "entry?path=vendor")).status).toBe(409);
	});

	it("a cut delete is outcome-unknown", async () => {
		answers.delete = () => json({}, { stdout: Buffer.alloc(0), exitCode: null });
		const r = await send("DELETE", "entry?path=x");
		expect(r.status).toBe(502);
		expect((await r.json()).code).toBe("outcome-unknown");
	});
});

describe("uploadName", () => {
	it("takes the last component and refuses what can't be an entry", () => {
		expect(uploadName("informe ñ.md")).toBe("informe ñ.md");
		expect(uploadName("C:\\x\\a.txt")).toBe("a.txt");
		expect(uploadName("../../etc/passwd")).toBe("passwd");
		for (const bad of ["", ".", "..", "dir/", "a\0b", "é".repeat(128)])
			expect(uploadName(bad)).toBeNull();
	});
});

describe("POST /fs/upload", () => {
	const form = (files: Array<[string, string]>) => {
		const f = new FormData();
		for (const [name, content] of files) f.append("files", new Blob([content]), name);
		return f;
	};

	it("writes each file into the folder through stdin; one refusal does not stop the others", async () => {
		const seen: Record<string, string> = {};
		answers.create = (argv, stdin) => {
			if (argv[6] === "docs/taken.txt") return json({ ok: false, error: "exists" });
			seen[argv[6] as string] = stdin?.toString() ?? "";
			return ok();
		};
		const r = await send(
			"POST",
			"upload?path=docs",
			form([
				["informe ñ.md", "uno"],
				["taken.txt", "dos"],
				[".env", "SECRET=1"],
			]),
		);
		expect(r.status).toBe(201);
		expect(await r.json()).toEqual({
			done: ["docs/informe ñ.md"],
			skipped: [
				{ name: "taken.txt", reason: "exists" },
				{ name: ".env", reason: "restricted" },
			],
		});
		expect(seen).toEqual({ "docs/informe ñ.md": "uno" });
		const create = execCalls.find(
			(c) => c.argv[6] === "docs/informe ñ.md" && c.argv[4] === "create",
		);
		// `hash`: a taken name answers with the file's sha256 (#147).
		expect(create?.argv.slice(8)).toEqual(["file", "3", sha("uno"), "hash"]);
	});

	it("«Reemplazar» (#147): exists carries the sha256; with baseHashes the file goes through the write (25 MB cap), stale per file", async () => {
		const there = sha("viejo");
		answers.create = (argv) =>
			argv[6] === "docs/a.txt" ? json({ ok: false, error: "exists", sha256: there }) : ok();
		const first = await send("POST", "upload?path=docs", form([["a.txt", "nuevo"]]));
		expect(await first.json()).toEqual({
			done: [],
			skipped: [{ name: "a.txt", reason: "exists", sha256: there }],
		});

		execCalls = [];
		const again = form([
			["a.txt", "nuevo"],
			["b.txt", "otro"],
		]);
		again.append("baseHashes", JSON.stringify({ "a.txt": there }));
		const r = await send("POST", "upload?path=docs", again);
		expect(r.status).toBe(201);
		expect(await r.json()).toEqual({ done: ["docs/a.txt", "docs/b.txt"], skipped: [] });
		const write = execCalls.find((c) => c.argv[4] === "write");
		expect(write?.argv.slice(5)).toEqual([
			WS,
			"docs/a.txt",
			"docs/a.txt",
			there,
			"5",
			sha("nuevo"),
			String(25 * 1024 * 1024),
		]);
		expect(write?.opts.stdin?.toString()).toBe("nuevo");
		// b.txt (not in baseHashes) is still a create, never over anything.
		expect(execCalls.filter((c) => c.argv[4] === "create").map((c) => c.argv[6])).toEqual([
			"docs/b.txt",
		]);

		// Changed since: stale with the current hash, the file left alone.
		answers.write = () => json({ ok: false, error: "stale", sha256: sha("otra versión") });
		const stale = form([["a.txt", "nuevo"]]);
		stale.append("baseHashes", JSON.stringify({ "a.txt": there }));
		expect(await (await send("POST", "upload?path=docs", stale)).json()).toEqual({
			done: [],
			skipped: [{ name: "a.txt", reason: "stale", sha256: sha("otra versión") }],
		});
	});

	it("a bad baseHashes is 400 before any write", async () => {
		answers.create = ok;
		for (const bad of ["no-json", "[]", JSON.stringify({ "a.txt": "abc" }), "null"]) {
			execCalls = [];
			const f = form([["a.txt", "x"]]);
			f.append("baseHashes", bad);
			expect((await send("POST", "upload", f)).status).toBe(400);
			expect(execCalls.filter((c) => c.argv[4] !== "resolve")).toEqual([]);
		}
		// A second text field is refused by multer (one field at most).
		const two = form([["a.txt", "x"]]);
		two.append("baseHashes", "{}");
		two.append("other", "1");
		expect((await send("POST", "upload", two)).status).toBe(400);
	});

	it("into the root without a path; foreign = 404 before any byte is read; no files = 400", async () => {
		answers.create = ok;
		const r = await send("POST", "upload", form([["a.txt", "a"]]));
		expect(await r.json()).toEqual({ done: ["a.txt"], skipped: [] });
		expect(
			(await send("POST", "upload", form([["a.txt", "a"]]), { sessionId: "sess-2" })).status,
		).toBe(404);
		expect((await send("POST", "upload?path=docs", new FormData())).status).toBe(400);
		expect((await send("POST", "upload?path=.ssh", form([["k", "k"]]))).status).toBe(403);
		const stopped = await send("POST", "upload", form([["a.txt", "a"]]), {
			sessionId: "sess-stopped",
		});
		expect(stopped.status).toBe(409);
		expect((await stopped.json()).code).toBe("session-not-running");
	});

	it("refuses a multipart POST without X-ST-Upload (no preflight = CSRF) before any byte", async () => {
		answers.create = ok;
		const r = await send("POST", "upload", form([["a.txt", "a"]]), { noUploadHeader: true });
		expect(r.status).toBe(403);
		expect((await r.json()).code).toBe("upload-header-required");
		expect(execCalls).toHaveLength(0);
	});
});

describe("POST /fs/batch (#895 phase 2)", () => {
	const each =
		(map: Record<string, string | { error: string }> = {}) =>
		(argv: string[]) =>
			json({ ok: true, rels: argv.slice(6).map((r) => map[r] ?? r) });

	it("one resolve, one batch run with every item; reasons mapped to the contract", async () => {
		answers.resolveEach = each();
		answers.batch = (_argv, stdin) => {
			const items = JSON.parse(stdin?.toString() ?? "[]") as { rel: string }[];
			return json({
				ok: true,
				done: [items[0]?.rel],
				skipped: [
					{ rel: items[1]?.rel, reason: "exists" },
					{ rel: items[2]?.rel, reason: "invalid" },
					{ rel: items[3]?.rel, reason: "moved" },
				],
			});
		};
		const r = await send("POST", "batch", {
			op: "move",
			paths: ["a.ts", "b", "c", "d"],
			to: "lib",
		});
		expect(r.status).toBe(200);
		expect(await r.json()).toEqual({
			done: ["a.ts"],
			skipped: [
				{ path: "b", reason: "exists" },
				{ path: "c", reason: "into-self" },
				{ path: "d", reason: "failed" },
			],
		});
		expect(modes()).toEqual(["resolveEach", "batch"]);
		expect(execCalls[0]?.argv.slice(6)).toEqual([
			"a.ts",
			"b",
			"c",
			"d",
			"lib/a.ts",
			"lib/b",
			"lib/c",
			"lib/d",
		]);
		const items = JSON.parse(execCalls[1]?.opts.stdin?.toString() ?? "");
		expect(items[0]).toEqual({
			op: "move",
			rel: "a.ts",
			expected: "a.ts",
			to: "lib/a.ts",
			toExpected: "lib/a.ts",
		});
	});

	it("restricted items are skipped before the container, as asked or as resolved; the rest go on", async () => {
		answers.resolveEach = each({ link: ".ssh", "docs/x": { error: "not-found" } });
		answers.batch = (_argv, stdin) =>
			json({
				ok: true,
				done: (JSON.parse(stdin?.toString() ?? "[]") as { rel: string }[]).map((i) => i.rel),
				skipped: [],
			});
		const r = await send("POST", "batch", {
			op: "delete",
			paths: [".env", ".config", "link", "docs/x", "ok.txt"],
		});
		expect(await r.json()).toEqual({
			done: ["ok.txt"],
			skipped: [
				{ path: ".env", reason: "restricted" },
				{ path: ".config", reason: "restricted" },
				{ path: "link", reason: "restricted" },
				{ path: "docs/x", reason: "not-found" },
			],
		});
		const items = JSON.parse(execCalls[1]?.opts.stdin?.toString() ?? "");
		expect(items).toEqual([{ op: "delete", rel: "ok.txt", expected: "ok.txt" }]);
	});

	it("a move into the root uses the bare name; protected maps to contains-protected", async () => {
		answers.resolveEach = each();
		answers.batch = (_a, stdin) =>
			json({
				ok: true,
				done: [],
				skipped: (JSON.parse(stdin?.toString() ?? "[]") as { rel: string }[]).map((i) => ({
					rel: i.rel,
					reason: "protected",
				})),
			});
		const r = await send("POST", "batch", { op: "move", paths: ["src/a"], to: "" });
		expect(await r.json()).toEqual({
			done: [],
			skipped: [{ path: "src/a", reason: "contains-protected" }],
		});
		expect(execCalls[0]?.argv.slice(6)).toEqual(["src/a", "a"]);
	});

	it("400 for a bad op, no paths, more than 200 (too-many), a bad path or to; a restricted to is 403", async () => {
		expect((await send("POST", "batch", { op: "copy", paths: ["a"] })).status).toBe(400);
		expect((await send("POST", "batch", { op: "delete", paths: [] })).status).toBe(400);
		const many = await send("POST", "batch", {
			op: "delete",
			paths: Array.from({ length: 201 }, (_, i) => `f${i}`),
		});
		expect(many.status).toBe(400);
		expect((await many.json()).code).toBe("too-many");
		expect((await send("POST", "batch", { op: "delete", paths: ["../x"] })).status).toBe(400);
		expect((await send("POST", "batch", { op: "move", paths: ["a"], to: "/etc" })).status).toBe(
			400,
		);
		expect((await send("POST", "batch", { op: "move", paths: ["a"], to: ".git" })).status).toBe(
			403,
		);
		expect(execCalls).toEqual([]);
	});

	it("an unreadable batch answer is outcome-unknown", async () => {
		answers.resolveEach = each();
		answers.batch = () => json({}, { stdout: Buffer.alloc(0), exitCode: null });
		const r = await send("POST", "batch", { op: "delete", paths: ["a"] });
		expect(r.status).toBe(502);
		expect((await r.json()).code).toBe("outcome-unknown");
	});
});
