/**
 * acp/sinRepo.sqlite.test.ts — Etapa 0 · E0·3 (#1688): what a services team
 * whose project has NO GitHub repo and whose agents' workspace is NOT a git
 * checkout can do today. Characterization only: it pins the current
 * behaviour so Etapa 1 sees what it changes; a refusal pinned here is a
 * known limitation (docs/design/colaboracion-proyectos/etapa-0/equipo-sin-repo.md),
 * not a requirement to keep.
 *
 * The real /api/acp router on the real database module; the works' container
 * scripts run for real (sh + git) against a throwaway directory standing in
 * for the agent's workspace, so `not-a-repo` and the `git init` way out are
 * git's own answers, not a stub's. Synthetic data only (marker SINREPO-E0).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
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

const OWNER = "u-owner";
const PID = "p-marketing";
const MARK = "SINREPO-E0";
const SID = {
	coord: "5e5e5e5e-0000-4000-8000-000000000001",
	redactor: "5e5e5e5e-0000-4000-8000-000000000002",
};
const genv = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@t",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@t",
};
let testDb: TestDb;
let db: DatabaseSyncT;
let root: string;
/** The agents' workspace: a plain directory (no `.git`) unless a case makes it one. */
let ws: string;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let reader: import("./externalWaits.js").WaitReader;
let engine: import("./continuationEngine.js").ContinuationEngine;
let WORKSPACE = "";
const ids: Record<string, string> = {};

// The agent's container for works: the real script, run by sh in `ws`.
const container = {
	runningContainerId: async (name: string) => `cid-${name}`,
	execCapture: async (_sid: string, cmd: string[]) => {
		const [script, , ...args] = cmd.slice(2);
		const r = spawnSync("sh", ["-c", script.replaceAll(WORKSPACE, ws), "sh", ...args], {
			env: genv,
		});
		return {
			stdout: r.stdout,
			stderr: r.stderr,
			exitCode: r.status ?? 1,
			truncated: false,
			timedOut: false,
		};
	},
};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	vi.stubEnv("ACP_SHARE_PER_MINUTE", "10000");
	testDb = await openTestDb();
	db = testDb.db;
	root = mkdtempSync(path.join(os.tmpdir(), "st-sinrepo-"));
	ws = path.join(root, "workspace");
	mkdirSync(path.join(ws, ".st"), { recursive: true });
	vi.stubEnv("WORKSPACE_ROOT", path.join(root, "store"));
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	// The project as the person creates it: a name, nothing else (repo NULL).
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, 'Marketing', 'c-mkt', 'h')",
	).run(PID, OWNER);
	for (const sid of Object.values(SID))
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'a', ?, 'running')",
		).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const works = await import("./works.js");
	WORKSPACE = works.WORKSPACE;
	const { SharedStore } = await import("./shared.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	const { WaitReader } = await import("./externalWaits.js");
	const { ContinuationEngine } = await import("./continuationEngine.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	for (const [name, sid] of Object.entries(SID))
		ids[name] = (await acp.create(sid, OWNER, name, { projectId: PID })).agent_id;
	// No network: a GitHub read would fail the case.
	reader = new WaitReader(acp, (() => Promise.reject(new Error("no network"))) as never);
	engine = new ContinuationEngine(acp, () => reader.deliverPending());
	engine.start();
	const app = express();
	app.use(
		"/api/acp",
		buildAcpRouter(
			acpRouterDeps(acp, new works.AcpWorks(acp.config, container as never), {
				shared: new SharedStore(path.join(root, "store"), 64 * 1024 * 1024),
			}),
		),
	);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	rmSync(root, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

beforeEach(async () => {
	await engine.settled();
	db.exec("UPDATE agent_messages SET state = 'done' WHERE state IN ('running', 'pending')");
	db.prepare(
		"UPDATE projects SET automation = 'off', continuation = 'off' WHERE project_id = ?",
	).run(PID);
});

/** The person (x-test-user), a runner (`@x:runner`) or a session (`@x`, `@x@<conv>`). */
async function call(who: string, method: string, p: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	const m = /^@([a-z]+)(:runner)?(?:@(.+))?$/.exec(who);
	if (m) {
		const id = ids[m[1] as string] as string;
		headers.authorization = `Bearer ${m[2] ? acp.tokenFor(id) : acp.tokenFor(id, `c:${m[3] ?? ""}`)}`;
	} else headers["x-test-user"] = who;
	const res = await fetch(base + p, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const claim = (agent: string, slot = 1) =>
	call(`@${agent}:runner`, "POST", "/runner/claim", { contract: 4, slot });
const topic = async (title: string) => {
	const r = await call(OWNER, "POST", "/conversations", {
		projectId: PID,
		title,
		clientRequestId: randomUUID(),
	});
	expect(r.status, JSON.stringify(r.body)).toBe(201);
	return r.body.id as string;
};
/** The person asks `agent` in a new topic; its runner claims it: running. */
async function running(agent: string, title: string) {
	const conv = await topic(title);
	const sent = await call(OWNER, "POST", "/messages", {
		to: agent,
		body: `${MARK} ${title}`,
		conversationId: conv,
	});
	expect(sent.status, JSON.stringify(sent.body)).toBe(201);
	const c = await claim(agent);
	expect(c.status, JSON.stringify(c.body)).toBe(200);
	return { conv, id: c.body.id as number };
}
const git = (...a: string[]) => execFileSync("git", ["-C", ws, ...a], { env: genv }).toString();

describe("E0·3: a project with no repo and a workspace that is not a git checkout", () => {
	it("topics and sessions: the person's topic, a request to a teammate inside it and the reply stay in the project and the topic", async () => {
		const { conv, id } = await running("coord", "Campaña ficticia");
		const claimed = db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id) as Record<
			string,
			unknown
		>;
		expect(claimed).toMatchObject({ project_id: PID, conversation_id: conv, context: null });
		const ask = await call(`@coord@${conv}`, "POST", "/messages", {
			to: "redactor",
			body: `${MARK} un texto de prueba`,
		});
		expect(ask.status, JSON.stringify(ask.body)).toBe(201);
		expect(ask.body).toMatchObject({ project_id: PID, conversation_id: conv });
		const c = await claim("redactor");
		expect(c.body.id).toBe(ask.body.id);
		const done = await call("@redactor:runner", "POST", `/runner/messages/${c.body.id}/result`, {
			state: "done",
			text: `${MARK} listo`,
			attempt: c.body.attempts,
		});
		expect(done.status).toBe(200);
		const reply = db
			.prepare("SELECT to_id, project_id, conversation_id FROM agent_messages WHERE reply_to = ?")
			.get(ask.body.id);
		expect(reply).toEqual({ to_id: "coord", project_id: PID, conversation_id: conv });
	});

	it("tasks, goals, knowledge and the library work; a PR link is only text", async () => {
		const { conv } = await running("coord", "Tablero");
		const as = `@coord@${conv}`;
		const goal = await call(as, "POST", "/tasks", { title: `${MARK} objetivo`, goal: true });
		expect(goal.status, JSON.stringify(goal.body)).toBe(201);
		const t = await call(as, "POST", "/tasks", {
			title: `${MARK} pieza`,
			parentId: goal.body.id,
			assignee: "redactor",
		});
		expect(t.status, JSON.stringify(t.body)).toBe(201);
		expect(t.body).toMatchObject({ projectId: PID, assignee: "redactor" });
		// `pr` is a free reference: nothing reads GitHub to accept it.
		const link = await call(as, "POST", `/tasks/${t.body.id}/links`, {
			version: t.body.version,
			kind: "pr",
			ref: "12",
		});
		expect(link.status, JSON.stringify(link.body)).toBe(200);

		const k = await call(as, "POST", "/knowledge", {
			title: `${MARK} tono de la marca ficticia`,
			text: "Frases cortas.",
			category: "decision",
		});
		expect([k.status, k.body.projectId, k.body.state]).toEqual([201, PID, "unverified"]);
		const found = await call(as, "GET", `/knowledge?q=${encodeURIComponent("tono")}`);
		expect(JSON.stringify(found.body)).toContain(MARK);

		const form = new FormData();
		form.append("file", new Blob([`${MARK} borrador`]), "borrador.md");
		const up = await fetch(`${base}/shared`, {
			method: "POST",
			headers: { authorization: `Bearer ${acp.tokenFor(ids.coord as string, `c:${conv}`)}` },
			body: form,
		});
		const shared = (await up.json()) as Record<string, unknown>;
		expect(up.status, JSON.stringify(shared)).toBe(201);
		expect(shared).toMatchObject({ projectId: PID });
		const lib = await call(OWNER, "GET", `/projects/${PID}/shared`);
		expect(JSON.stringify(lib.body)).toContain("borrador.md");
	});

	it("GitHub waits are refused (no-repo, deploy-not-configured); `link pr --wait` keeps the link and refuses the wait", async () => {
		const { conv } = await running("coord", "Esperas");
		const as = `@coord@${conv}`;
		for (const [kind, ref] of [
			["pr-checks", "7"],
			["pr-merged", "7"],
			["run", "7"],
			["comment", "7/redactor"],
		]) {
			const r = await call(as, "POST", "/waits", { kind, ref });
			expect([kind, r.status, r.body.error]).toEqual([kind, 409, "no-repo"]);
		}
		const dep = await call(as, "POST", "/waits", { kind: "deploy", ref: "a".repeat(40) });
		expect([dep.status, dep.body.error]).toEqual([409, "deploy-not-configured"]);
		const t = await call(as, "POST", "/tasks", { title: `${MARK} con espera`, assignee: "coord" });
		const lw = await call(as, "POST", `/tasks/${t.body.id}/links`, {
			version: t.body.version,
			kind: "pr",
			ref: "9",
			wait: "checks",
		});
		expect([lw.status, lw.body.error, lw.body.linked]).toEqual([409, "no-repo", true]);
		expect(db.prepare("SELECT kind, ref FROM task_links WHERE task_id = ?").all(t.body.id)).toEqual(
			[{ kind: "pr", ref: "9" }],
		);
	});

	it("the GitHub round never reads it: with automation on and no open wait, no `unreadable/no-repo` in Pendientes", async () => {
		db.prepare(
			"UPDATE projects SET automation = 'active', continuation = 'active' WHERE project_id = ?",
		).run(PID);
		await reader.tick();
		expect(
			db.prepare("SELECT read_state, read_reason FROM projects WHERE project_id = ?").get(PID),
		).toEqual({ read_state: null, read_reason: null });
	});

	it("continuity and task-deps deliver with no repo; the continuation still suggests `st work new`", async () => {
		db.prepare(
			"UPDATE projects SET automation = 'active', continuation = 'active' WHERE project_id = ?",
		).run(PID);
		const epic = await call(OWNER, "POST", "/tasks", {
			title: `${MARK} épica`,
			projectId: PID,
			type: "epic",
		});
		expect(epic.status, JSON.stringify(epic.body)).toBe(201);
		const ok = await call(OWNER, "POST", `/tasks/${epic.body.id}/scope-approved`, {
			version: epic.body.version,
		});
		expect(ok.body.recorded).toBe(true);
		const first = await call(OWNER, "POST", "/tasks", {
			title: `${MARK} primera`,
			parentId: epic.body.id,
			assignee: "redactor",
		});
		await engine.settled();
		const cont = db
			.prepare(
				"SELECT delivery, delivered_message_id FROM external_waits WHERE kind = 'continuation' AND task_id = ?",
			)
			.get(first.body.id) as { delivery: string; delivered_message_id: number };
		expect(cont.delivery).toBe("delivered");
		const body = String(
			(
				db
					.prepare("SELECT body FROM agent_messages WHERE id = ?")
					.get(cont.delivered_message_id) as {
					body: string;
				}
			).body,
		);
		expect(body).toContain(`Seguí con la tarea #${first.body.id}`);
		// What the text suggests next, and the agent cannot do here (see the works case).
		expect(body).toContain("st work new @vos");

		// A dependency closing tells the assignee (an internal wait, no GitHub).
		const blocked = await call(OWNER, "POST", "/tasks", {
			title: `${MARK} bloqueada`,
			parentId: epic.body.id,
			assignee: "redactor",
		});
		const dep = await call(OWNER, "POST", "/tasks", {
			title: `${MARK} previa`,
			parentId: epic.body.id,
			assignee: "coord",
		});
		const v = (id: number) =>
			(db.prepare("SELECT version FROM tasks WHERE id = ?").get(id) as { version: number }).version;
		const l = await call(OWNER, "POST", `/tasks/${blocked.body.id}/links`, {
			version: v(blocked.body.id),
			kind: "dep",
			ref: String(dep.body.id),
		});
		expect(l.status, JSON.stringify(l.body)).toBe(200);
		const d = await call(OWNER, "PATCH", `/tasks/${dep.body.id}`, {
			version: v(dep.body.id),
			status: "done",
		});
		expect(d.status, JSON.stringify(d.body)).toBe(200);
		await reader.deliverPending();
		const w = db
			.prepare("SELECT delivery FROM external_waits WHERE kind = 'task-deps' AND ref = ?")
			.get(String(blocked.body.id));
		expect(w).toEqual({ delivery: "delivered" });
		expect(db.prepare("SELECT read_state FROM projects WHERE project_id = ?").get(PID)).toEqual({
			read_state: null,
		});
	});

	it("two topics, two slots, no parallel_conversations: the second waits for the main checkout (the only way out, a work, needs git)", async () => {
		const r = await call(OWNER, "PATCH", "/agents/redactor", { maxConcurrency: 2 });
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		try {
			for (const title of ["Producto A", "Producto B"]) {
				const conv = await topic(`Slots ${title}`);
				expect(
					(
						await call(OWNER, "POST", "/messages", {
							to: "redactor",
							body: MARK,
							conversationId: conv,
						})
					).status,
				).toBe(201);
			}
			expect((await claim("redactor", 1)).status).toBe(200);
			expect((await claim("redactor", 2)).status).toBe(204);
			const agents = (await call(OWNER, "GET", "/agents")).body as Array<{
				name: string;
				queue: Array<{ wait?: { reason: string } }>;
			}>;
			const q = agents.find((a) => a.name === "redactor")?.queue ?? [];
			expect(q.map((m) => m.wait?.reason)).toContain("checkout-busy");
		} finally {
			await call(OWNER, "PATCH", "/agents/redactor", { maxConcurrency: 1 });
		}
	});

	it("works: `not-a-repo` on a plain directory; `git init` alone gives `bad-base`; one commit and no remote makes one, which CLEAN removes only back at its base", async () => {
		const { conv } = await running("coord", "Trabajos");
		const as = `@coord@${conv}`;
		const make = (id: string) => call(as, "POST", "/works", { agent: "redactor", id });
		const plain = await make("pieza-1");
		expect([plain.status, plain.body.error]).toEqual([409, "not-a-repo"]);

		git("init", "-q", "-b", "main");
		writeFileSync(path.join(ws, ".st/.gitignore"), "*\n");
		const empty = await make("pieza-2");
		expect([empty.status, empty.body.error, empty.body.base]).toEqual([400, "bad-base", "HEAD"]);

		git("commit", "-q", "--allow-empty", "-m", "init");
		const made = await make("pieza-3");
		expect(made.status, JSON.stringify(made.body)).toBe(201);
		expect(made.body).toMatchObject({ id: "pieza-3", branch: "work/pieza-3" });
		expect(git("worktree", "list")).toContain(".st/ctx/pieza-3");

		// Cleaning it with no remote (the real CLEAN script): refused while anything
		// is uncommitted or committed; removed once the work is back at its base.
		const { CLEAN } = await import("./works.js");
		const clean = (id: string, baseSha: string, mode: string) => {
			const text = CLEAN.replaceAll(WORKSPACE, ws).replace(
				"for p in /proc/[0-9]*; do",
				'for p in $(for q in /proc/[0-9]*; do [ -O "$q" ] && readlink "$q/cwd" >/dev/null 2>&1 && [ -r "$q/environ" ] && echo "$q"; done); do',
			);
			const r = spawnSync("sh", ["-c", text, "sh", id, baseSha, mode], { env: genv });
			return r.stdout.toString().trim().split("\n").filter(Boolean);
		};
		const dir = path.join(ws, ".st/ctx/pieza-3");
		const baseSha = git("rev-parse", "HEAD").trim();
		// A deliverable left in the worktree (it should have gone to the library).
		writeFileSync(path.join(dir, "guion.md"), `${MARK}\n`);
		expect(clean("pieza-3", baseSha, "check").join(" ")).toContain("cambios sin commitear");
		// Committed: no remote to prove it published, so never removable.
		execFileSync("git", ["-C", dir, "add", "guion.md"], { env: genv });
		execFileSync("git", ["-C", dir, "commit", "-q", "-m", "guion"], { env: genv });
		expect(clean("pieza-3", baseSha, "check").join(" ")).toContain("git ls-remote origin falló");
		// Back at its base: removed.
		execFileSync("git", ["-C", dir, "reset", "-q", "--hard", baseSha], { env: genv });
		expect(clean("pieza-3", baseSha, "remove")).toEqual(["removed"]);
	});
});
