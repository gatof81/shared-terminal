/**
 * acp/managerMemory.sqlite.test.ts — «Borrar» one memory of the Manager and
 * the two closes of 8B.1-a (spec-8b1a §2; plan-pruebas-8b1 BM4–BM6, BM8, BM9),
 * through the REAL router and the REAL write script (run here by python3 as
 * the container would run it). The host bind mount is a temp tree
 * (WORKSPACE_ROOT); only Docker is fake: `execCapture` runs the argv locally
 * with the container's state directory mapped to that same tree.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { CLAUDE_STATE_DIR, RUNNER_STATE_DIR } from "./agentDisk.js";

const ROOT = vi.hoisted(() => {
	const fs = require("node:fs") as typeof import("node:fs");
	const p = require("node:path") as typeof import("node:path");
	const o = require("node:os") as typeof import("node:os");
	const dir = fs.realpathSync(fs.mkdtempSync(p.join(o.tmpdir(), "st-mgr-memory-")));
	process.env.WORKSPACE_ROOT = dir;
	return dir;
});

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
const SID = "d1b2c3d4-0000-4000-8000-000000000001";
const DEV_SID = "d1b2c3d4-0000-4000-8000-000000000002";
const state = path.join(ROOT, SID, ".st", "claude-state");
const mem = path.join(state, "projects", "-home-developer-workspace", "memory");
const outside = path.join(ROOT, "fuera.md");
const runner = path.join(ROOT, SID, ".st", "acp");
/** Runs before each exec of the fake container (a turn that starts mid-purge). */
let onExec: ((args: string[]) => void) | null = null;
let testDb: TestDb;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
const tokens: Record<string, string> = {};
let running = true;
const realFetch = globalThis.fetch;

const docker = {
	runningContainerId: vi.fn(async (name: string) =>
		running && (name === `st-${SID.slice(0, 12)}` || name === `st-${DEV_SID.slice(0, 12)}`)
			? "cid-1"
			: null,
	),
	execCapture: vi.fn(
		async (_sid: string, argv: string[], opts: { maxBytes: number; stdin?: Buffer }) => {
			const args = argv.map((a) =>
				a === CLAUDE_STATE_DIR ? state : a === RUNNER_STATE_DIR ? runner : a,
			);
			onExec?.(args);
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
	vi.stubEnv("ACP_INSTRUCTIONS_PER_MINUTE", "600");
	vi.stubEnv("ACP_SKILLS_PER_MINUTE", "600");
	testDb = await openTestDb();
	const db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	for (const [sid, name] of [
		[SID, "manager"],
		[DEV_SID, "dev"],
	])
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, OWNER, name, `st-${(sid as string).slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { AgentDisk } = await import("./agentDisk.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	const m = await acp.create(SID, OWNER, "manager", { profile: "manager" });
	const d = await acp.create(DEV_SID, OWNER, "dev");
	tokens.manager = acp.tokenFor(m.agent_id, "c:");
	tokens.dev = acp.tokenFor(d.agent_id, "c:");
	const app = express();
	app.use(
		"/api/acp",
		buildAcpRouter(
			acpRouterDeps(acp, new AcpWorks(acp.config, {} as never), {
				disk: new AgentDisk(docker),
				// A common agent's skills list (BM8); the Manager's route refuses before using it.
				skills: {
					list: async () => [],
					show: async () => ({}),
					install: async () => ({}),
					remove: async () => {},
				} as never,
			}),
		),
	);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	rmSync(ROOT, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

const INDEX = [
	"- [Trato](trato.md) — de vos, frases cortas\r\n",
	"- [A](a.md) — la corta\n",
	"- [AA](aa.md) — la larga\n",
	"Una línea suelta sin enlace\n",
].join("");

beforeEach(() => {
	running = true;
	onExec = null;
	rmSync(state, { recursive: true, force: true });
	rmSync(runner, { recursive: true, force: true });
	mkdirSync(mem, { recursive: true });
	writeFileSync(path.join(mem, "MEMORY.md"), INDEX);
	for (const f of ["trato.md", "a.md", "aa.md"])
		writeFileSync(path.join(mem, f), `---\nname: ${f}\n---\nx\n`);
	writeFileSync(path.join(state, "settings.json"), "{}");
	writeFileSync(path.join(state, ".credentials.json"), "{}");
	writeFileSync(outside, "el destino de un enlace\n");
	db().prepare("DELETE FROM agent_messages").run();
});
const db = () => testDb.db;

async function call(who: string, method: string, p: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (who === "owner") headers["x-test-user"] = OWNER;
	else headers.authorization = `Bearer ${tokens[who]}`;
	const res = await realFetch(base + p, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const del = (file: string, who = "owner") => call(who, "DELETE", `/manager/memory/${file}`);
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

describe("«Borrar» one memory of the Manager (8B.1-a BM4–BM6)", () => {
	it("BM4 the file goes, and only its line of the index; every other byte stays", async () => {
		const r = await del("a.md");
		expect(r).toEqual({ status: 200, body: { file: "a.md", deleted: true, index: "updated" } });
		expect(existsSync(path.join(mem, "a.md"))).toBe(false);
		expect(existsSync(path.join(mem, "aa.md"))).toBe(true);
		expect(readFileSync(path.join(mem, "MEMORY.md"), "utf8")).toBe(
			INDEX.replace("- [A](a.md) — la corta\n", ""),
		);
		// No epoch raised: an open conversation may keep it until «Reiniciar contexto».
		expect((await call("owner", "GET", "/manager")).body.contextEpoch).toBe(0);
		// Already gone and no line left: 404.
		expect(await del("a.md")).toMatchObject({ status: 404, body: { error: "memory-not-found" } });
	});

	it("BM4 a repeat completes a delete whose index step had not run", async () => {
		rmSync(path.join(mem, "trato.md"));
		expect(await del("trato.md")).toEqual({
			status: 200,
			body: { file: "trato.md", deleted: false, index: "updated" },
		});
		expect(readFileSync(path.join(mem, "MEMORY.md"), "utf8")).not.toContain("trato.md");
	});

	it("BM5 what is not a memory: refused, and nothing outside the memory folder changes", async () => {
		symlinkSync(outside, path.join(mem, "enlace.md"));
		const before = [
			sha(outside),
			sha(path.join(state, "settings.json")),
			sha(path.join(mem, "MEMORY.md")),
		];
		for (const [file, status] of [
			["..%2F..%2Fsettings.json", 400],
			["..%2F.credentials.json", 400],
			["MEMORY.md", 400],
			["settings.json", 400],
			[".oculto.md", 400],
			["a..md", 400],
			["nada.md", 404],
		] as const)
			expect((await del(file)).status, file).toBe(status);
		expect([
			sha(outside),
			sha(path.join(state, "settings.json")),
			sha(path.join(mem, "MEMORY.md")),
		]).toEqual(before);
		// A symlink: the link goes, never what it points at.
		expect((await del("enlace.md")).status).toBe(200);
		expect(existsSync(path.join(mem, "enlace.md"))).toBe(false);
		expect(lstatSync(outside).isFile()).toBe(true);
		expect(sha(outside)).toBe(before[0]);
	});

	it("BM6 busy with a turn in course, a stopped session refuses, and an agent's ST_TOKEN — the Manager's too — is 403", async () => {
		const run = db()
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot) VALUES (?, 'owner', 'manager', 'request', 'x', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1)",
			)
			.run(OWNER).lastInsertRowid;
		expect(await del("a.md")).toMatchObject({ status: 409, body: { error: "busy" } });
		db().prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
		running = false;
		expect(await del("a.md")).toMatchObject({ status: 409, body: { error: "session-stopped" } });
		running = true;
		for (const who of ["manager", "dev"])
			expect(await del("a.md", who), who).toMatchObject({
				status: 403,
				body: { error: "owner-only" },
			});
		expect(existsSync(path.join(mem, "a.md"))).toBe(true);
		expect(readFileSync(path.join(mem, "MEMORY.md"), "utf8")).toBe(INDEX);
	});
});

describe("the closes of 8B.1-a (BM8, BM9)", () => {
	it("BM8 the skills route refuses the Manager for every method; a common agent reaches it", async () => {
		for (const [method, p] of [
			["GET", "/agents/manager/skills"],
			["GET", "/agents/manager/skills/coordinar"],
			["POST", "/agents/manager/skills"],
			["DELETE", "/agents/manager/skills/coordinar"],
		])
			expect(
				await call("owner", method, p, method === "POST" ? {} : undefined),
				`${method} ${p}`,
			).toMatchObject({
				status: 403,
				body: { error: "manager-no-skills" },
			});
		expect((await call("owner", "GET", "/agents/dev/skills")).status).toBe(200);
	});

	it("BM9 the Manager's instructions take 4 096 bytes of UTF-8, not one more (a multibyte character at the edge too); a common agent stays at 1 MiB", async () => {
		const put = (agent: string, content: string) =>
			call("owner", "PUT", `/agents/${agent}/instructions`, { content, baseHash: null });
		expect((await put("manager", "a".repeat(4096))).status).toBe(200);
		rmSync(path.join(state, "CLAUDE.md"));
		expect(await put("manager", "a".repeat(4097))).toMatchObject({
			status: 413,
			body: { error: "too-large", max: 4096 },
		});
		// 4 094 + «ñ» (2 bytes) = 4 096; 4 095 + «ñ» = 4 097.
		expect((await put("manager", `${"a".repeat(4094)}ñ`)).status).toBe(200);
		rmSync(path.join(state, "CLAUDE.md"));
		expect((await put("manager", `${"a".repeat(4095)}ñ`)).status).toBe(413);
		const devState = path.join(ROOT, DEV_SID, ".st", "claude-state");
		mkdirSync(devState, { recursive: true });
		// The fake maps the container's state dir to the Manager's tree: here only
		// the cap matters, and a common agent passes it.
		expect((await put("dev", "a".repeat(5000))).status).toBe(200);
	});
});

// ── The purge, with the real script (8B.1-b §6; medicion-purga-8b1b §4, §7.1) ──

describe("«Reiniciar memoria completa» purges transcripts and runner files (B1, B2, B5, B7, B9, B10)", () => {
	const U1 = "0a1b2c3d-0000-4000-8000-000000000001";
	const U2 = "0a1b2c3d-0000-4000-8000-000000000002";
	const U3 = "0a1b2c3d-0000-4000-8000-000000000003";
	const U4 = "0a1b2c3d-0000-4000-8000-000000000004";
	const U5 = "0a1b2c3d-0000-4000-8000-000000000005";
	const U6 = "0a1b2c3d-0000-4000-8000-000000000006";
	const P = "projects/-home-developer-workspace";
	const outsideDir = path.join(ROOT, "fuera-dir");
	const devState = path.join(ROOT, DEV_SID, ".st", "claude-state");
	const put = (dir: string, rel: string, text = `centinela ${rel}\n`) => {
		mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		writeFileSync(path.join(dir, rel), text);
	};
	/** In the list (§4): T1, T2, R1, R2. */
	const GOES = {
		claude: [`${P}/${U1}.jsonl`, `${P}/${U2}.jsonl`, `${P}/${U1}`],
		runner: [
			"log/m-6.ndjson",
			"log/m-7.other-1735480000000.ndjson",
			`conv/${U3}.json`,
			"session.json",
		],
	};
	/** Next to it, measured without conversation text or not of the list: every byte stays. */
	const STAYS = {
		claude: [
			`${P}/notas.jsonl`,
			`${P}/${U1}.txt`,
			`${P}/${U1.toUpperCase()}.jsonl`,
			`${P}/${U1}.jsonl.bak`,
			`projects/otro/${U2}.json`,
			"sessions/123.json",
			"sessions/123.abc.key",
			`session-env/${U1}/x`,
			"shell-snapshots/snapshot-bash-1-x.sh",
			"backups/.claude.json.backup.1",
			"settings.json",
			"CLAUDE.md",
			".credentials.json",
			"skills/coordinar/SKILL.md",
		],
		runner: [
			"keep/1.live.json",
			"ctx/e8b1b.json",
			"log/notas.txt",
			"log/m-6.ndjson.bak",
			"log/m-x.ndjson",
			"conv/notas.json",
			`conv/${U3}.jsonl`,
		],
	};
	const seed = () => {
		for (const rel of GOES.claude.filter((r) => r.endsWith(".jsonl"))) put(state, rel);
		put(state, `${P}/${U1}/tool-results/x.txt`);
		put(state, `${P}/${U1}/subagents/agent-1.jsonl`);
		for (const rel of GOES.runner) put(runner, rel);
		for (const rel of STAYS.claude) put(state, rel);
		for (const rel of STAYS.runner) put(runner, rel);
		// Another agent's transcript, in its own workspace.
		put(devState, `${P}/${U1}.jsonl`);
	};
	const hashes = () => ({
		claude: STAYS.claude.map((r) => sha(path.join(state, r))),
		runner: STAYS.runner.map((r) => sha(path.join(runner, r))),
		dev: sha(path.join(devState, `${P}/${U1}.jsonl`)),
	});
	const reset = () =>
		call("owner", "POST", "/manager/reset", { scope: "memory", confirm: "reiniciar" });
	const gone = (dir: string, rel: string) => !existsSync(path.join(dir, rel));

	beforeEach(() => {
		rmSync(outsideDir, { recursive: true, force: true });
		rmSync(devState, { recursive: true, force: true });
	});

	it("B10 the list, by exact pattern: T1, T2, R1, R2 — no more, no less", async () => {
		const {
			T1_TRANSCRIPT,
			T2_SESSION_DIR,
			R1_MESSAGE_LOG,
			R2_CONVERSATION,
			R2_SESSION_FILE,
			purgeEntries,
		} = await import("./managerPurge.js");
		const table: Array<[RegExp, string, boolean]> = [
			[T1_TRANSCRIPT, `${U1}.jsonl`, true],
			[T1_TRANSCRIPT, `${U1.toUpperCase()}.jsonl`, false],
			[T1_TRANSCRIPT, `${U1}.json`, false],
			[T1_TRANSCRIPT, `${U1}.jsonl.bak`, false],
			[T1_TRANSCRIPT, "notas.jsonl", false],
			[T1_TRANSCRIPT, `x${U1}.jsonl`, false],
			[T2_SESSION_DIR, U1, true],
			[T2_SESSION_DIR, "memory", false],
			[T2_SESSION_DIR, `${U1}x`, false],
			[R1_MESSAGE_LOG, "m-6.ndjson", true],
			[R1_MESSAGE_LOG, "m-7.other-1735480000000.ndjson", true],
			[R1_MESSAGE_LOG, "m-x.ndjson", false],
			[R1_MESSAGE_LOG, "m-6.ndjson.bak", false],
			[R1_MESSAGE_LOG, "m-6.other-.ndjson", false],
			[R1_MESSAGE_LOG, "notas.txt", false],
			[R2_CONVERSATION, `${U3}.json`, true],
			[R2_CONVERSATION, `${U3}.jsonl`, false],
			[R2_CONVERSATION, "notas.json", false],
		];
		for (const [re, name, hit] of table) expect(re.test(name), `${re} ${name}`).toBe(hit);
		expect(R2_SESSION_FILE).toBe("session.json");
		seed();
		const { entries, truncated } = await purgeEntries(SID);
		expect(truncated).toBe(false);
		expect(entries.map((e) => `${e.root}:${e.rel}`).sort()).toEqual(
			[...GOES.claude.map((r) => `claude:${r}`), ...GOES.runner.map((r) => `runner:${r}`)].sort(),
		);
	});

	it("B1 everything of the list goes, inside the container; every other byte stays, another agent's too", async () => {
		seed();
		const before = hashes();
		const r = await reset();
		expect(r).toMatchObject({
			status: 200,
			body: { scope: "memory", memoryFilesDeleted: 4, sessionFilesDeleted: 7 },
		});
		for (const rel of GOES.claude) expect(gone(state, rel), rel).toBe(true);
		for (const rel of GOES.runner) expect(gone(runner, rel), rel).toBe(true);
		expect(hashes()).toEqual(before);
		// The folders stay: the runner and Claude Code write in them again.
		for (const d of [path.join(state, P), path.join(runner, "log"), path.join(runner, "conv")])
			expect(lstatSync(d).isDirectory()).toBe(true);
		// A repeat finds nothing: 0, done.
		expect(await reset()).toMatchObject({ status: 200, body: { sessionFilesDeleted: 0 } });
	});

	it("B2 a symlink is never followed: the link goes, its target stays; a link inside a session folder too", async () => {
		put(outsideDir, "keep.txt");
		symlinkSync(outside, path.join(state, P, `${U4}.jsonl`), "file");
		mkdirSync(path.join(state, P, U5), { recursive: true });
		symlinkSync(outsideDir, path.join(state, P, U5, "tool-results"), "dir");
		// A link where a session folder would be is not a folder: it is not in the list.
		symlinkSync(outsideDir, path.join(state, P, U6), "dir");
		mkdirSync(path.join(runner, "log"), { recursive: true });
		symlinkSync(outside, path.join(runner, "log", "m-9.ndjson"), "file");
		const before = [sha(outside), sha(path.join(outsideDir, "keep.txt"))];
		expect(await reset()).toMatchObject({ status: 200, body: { sessionFilesDeleted: 3 } });
		expect(gone(state, `${P}/${U4}.jsonl`)).toBe(true);
		expect(gone(state, `${P}/${U5}`)).toBe(true);
		expect(gone(runner, "log/m-9.ndjson")).toBe(true);
		expect(lstatSync(path.join(state, P, U6)).isSymbolicLink()).toBe(true);
		expect([sha(outside), sha(path.join(outsideDir, "keep.txt"))]).toEqual(before);
	});

	it("B5 busy or a stopped session: refused before anything goes", async () => {
		seed();
		const run = db()
			.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot) VALUES (?, 'owner', 'manager', 'request', 'x', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1)",
			)
			.run(OWNER).lastInsertRowid;
		expect(await reset()).toMatchObject({ status: 409, body: { error: "busy" } });
		db().prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
		running = false;
		expect(await reset()).toMatchObject({ status: 409, body: { error: "session-stopped" } });
		running = true;
		for (const rel of GOES.runner) expect(gone(runner, rel), rel).toBe(false);
		for (const rel of GOES.claude) expect(gone(state, rel), rel).toBe(false);
		expect(existsSync(path.join(mem, "MEMORY.md"))).toBe(true);
	});

	it("B7 a turn that starts during the purge stops it: 409 busy with what went; its m-<n>.ndjson stays; a repeat completes", async () => {
		seed();
		let run = 0;
		// The turn starts as the transcripts' batch runs, before the runner's.
		onExec = (args) => {
			if (run === 0 && args.includes("batch") && args.includes(state))
				run = Number(
					db()
						.prepare(
							"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot) VALUES (?, 'owner', 'manager', 'request', 'x', 'running', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1)",
						)
						.run(OWNER).lastInsertRowid,
				);
		};
		const e0 = (await call("owner", "GET", "/manager")).body.contextEpoch as number;
		expect(await reset()).toMatchObject({
			status: 409,
			body: { error: "busy", step: "purge", contextEpoch: e0 + 1, sessionFilesDeleted: 3 },
		});
		for (const rel of GOES.claude) expect(gone(state, rel), rel).toBe(true);
		for (const rel of GOES.runner) expect(gone(runner, rel), rel).toBe(false);
		db().prepare("DELETE FROM agent_messages WHERE id = ?").run(run);
		expect(await reset()).toMatchObject({ status: 200, body: { sessionFilesDeleted: 4 } });
		for (const rel of GOES.runner) expect(gone(runner, rel), rel).toBe(true);
	});

	it("B3 a folder of the list that cannot be listed (not a directory) is purge-failed, never «done»", async () => {
		put(runner, "log", "no soy una carpeta\n");
		put(runner, `conv/${U3}.json`);
		expect(await reset()).toMatchObject({
			status: 502,
			body: { error: "purge-failed", step: "purge", sessionFilesDeleted: 1, sessionFilesLeft: 0 },
		});
		expect(gone(runner, `conv/${U3}.json`)).toBe(true);
		expect(readFileSync(path.join(runner, "log"), "utf8")).toBe("no soy una carpeta\n");
	});

	it("B9 past one listing (200 a folder): every file goes, in several passes", async () => {
		for (let i = 1; i <= 450; i++) put(runner, `log/m-${i}.ndjson`, "x\n");
		put(runner, "log/notas.txt");
		expect(await reset()).toMatchObject({ status: 200, body: { sessionFilesDeleted: 450 } });
		expect(readdirSync(path.join(runner, "log"))).toEqual(["notas.txt"]);
	});
});
