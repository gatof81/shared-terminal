/**
 * projects/directory.sqlite.test.ts — projects on the real
 * database module (a throwaway SQLite file), through the real migrations and router: create (idempotent by
 * clientRequestId, per-owner limit), list (ACP agent counts, archived hidden),
 * rename, shared instructions (#1709), reference branch (#1710), archive (its agents leave it), owner-only.
 */

import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

let db: DatabaseSyncT;
let testDb: TestDb;
const realFetch = globalThis.fetch;
const OWNER = "u-owner";
const OTHER = "u-other";
let base = "";
let server: http.Server;

beforeAll(async () => {
	testDb = await openTestDb();
	db = testDb.db;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')").run(OWNER);
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'other', 'x')").run(OTHER);
	const { ProjectDirectory } = await import("./directory.js");
	const { registerProjectRoutes } = await import("../routes/projects.js");
	const router = express.Router();
	const pass = (_req: unknown, _res: unknown, next: () => void) => next();
	registerProjectRoutes(router, {
		projects: new ProjectDirectory(),
		limiters: { projectIp: pass },
	} as never);
	const app = express();
	app.use(express.json());
	app.use("/api", router);
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
});

async function call(user: string | null, method: string, path: string, body?: unknown) {
	const res = await realFetch(base + path, {
		method,
		headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("projects (ACP)", () => {
	it("create is idempotent by clientRequestId; a different name under the same id is a conflict", async () => {
		const a = await call(OWNER, "POST", "/projects", { name: "Web", clientRequestId: id(1) });
		expect(a.status).toBe(201);
		expect(a.body).toMatchObject({ name: "Web", agentCount: 0, replayed: false });
		const b = await call(OWNER, "POST", "/projects", { name: "Web", clientRequestId: id(1) });
		expect(b.body).toMatchObject({ projectId: a.body.projectId, replayed: true });
		expect(
			(await call(OWNER, "POST", "/projects", { name: "Otro", clientRequestId: id(1) })).body.error,
		).toBe("idempotency-conflict");
		expect(
			(await call(OWNER, "POST", "/projects", { name: "", clientRequestId: id(2) })).status,
		).toBe(400);
		expect(
			(await call(null, "POST", "/projects", { name: "x", clientRequestId: id(3) })).status,
		).toBe(401);
	});

	it("list counts the project's ACP agents; archive hides it and its agents leave it; owner-only", async () => {
		const p = (await call(OWNER, "POST", "/projects", { name: "Equipo", clientRequestId: id(10) }))
			.body;
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES ('s-1', ?, 's', 'st-s1', 'running')",
		).run(OWNER);
		db.prepare(
			"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id) VALUES ('a-1', 's-1', ?, 'dev', 'rt', ?)",
		).run(OWNER, p.projectId);
		const list = (await call(OWNER, "GET", "/projects")).body;
		expect(
			list.projects.find((x: { projectId: string }) => x.projectId === p.projectId).agentCount,
		).toBe(1);
		expect((await call(OTHER, "GET", "/projects")).body.projects).toEqual([]);
		expect((await call(OTHER, "DELETE", `/projects/${p.projectId}`)).status).toBe(404);
		expect((await call(OWNER, "DELETE", `/projects/${p.projectId}`)).status).toBe(204);
		expect(
			(await call(OWNER, "GET", "/projects")).body.projects.some(
				(x: { projectId: string }) => x.projectId === p.projectId,
			),
		).toBe(false);
		expect(db.prepare("SELECT project_id FROM acp_agents WHERE agent_id = 'a-1'").get()).toEqual({
			project_id: null,
		});
		expect((await call(OWNER, "DELETE", `/projects/${p.projectId}`)).status).toBe(404);
	});

	it("rename: one live project, same name rules, owner-only; the id, its agents and messages stay", async () => {
		const p = (await call(OWNER, "POST", "/projects", { name: "Viejo", clientRequestId: id(20) }))
			.body;
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES ('s-2', ?, 's', 'st-s2', 'running')",
		).run(OWNER);
		db.prepare(
			"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id) VALUES ('a-2', 's-2', ?, 'arq', 'rt', ?)",
		).run(OWNER, p.projectId);
		db.prepare(
			"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id) VALUES (?, 'owner', 'arq', 'request', 'hola', 'done', ?)",
		).run(OWNER, p.projectId);

		const r = await call(OWNER, "PATCH", `/projects/${p.projectId}`, { name: "  Nuevo  " });
		expect(r.status).toBe(200);
		expect(r.body).toEqual({
			projectId: p.projectId,
			name: "Nuevo",
			createdAt: p.createdAt,
			agentCount: 1,
			instructions: "",
			referenceBranch: "",
			lead: null,
		});
		expect(
			(await call(OWNER, "GET", "/projects")).body.projects.find(
				(x: { projectId: string }) => x.projectId === p.projectId,
			).name,
		).toBe("Nuevo");
		expect(db.prepare("SELECT project_id FROM acp_agents WHERE agent_id = 'a-2'").get()).toEqual({
			project_id: p.projectId,
		});
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE project_id = ?").get(p.projectId),
		).toEqual({ n: 1 });
		// Repeating it (a lost answer) changes nothing.
		expect((await call(OWNER, "PATCH", `/projects/${p.projectId}`, { name: "Nuevo" })).status).toBe(
			200,
		);
		// A replay of the creation still finds the project (by request hash, not by name).
		expect(
			(await call(OWNER, "POST", "/projects", { name: "Viejo", clientRequestId: id(20) })).body,
		).toMatchObject({ projectId: p.projectId, replayed: true });

		for (const body of [
			{ name: "" },
			{ name: "   " },
			{ name: 7 },
			{ name: "x".repeat(81) },
			{ name: "a\u0007b" },
			{ name: "ok", archived: true },
			[],
		]) {
			const bad = await call(OWNER, "PATCH", `/projects/${p.projectId}`, body);
			expect(bad.status, JSON.stringify(body)).toBe(400);
		}
		expect((await call(OTHER, "PATCH", `/projects/${p.projectId}`, { name: "ajeno" })).status).toBe(
			404,
		);
		expect((await call(OWNER, "PATCH", "/projects/not-an-id", { name: "x" })).status).toBe(404);
		expect((await call(null, "PATCH", `/projects/${p.projectId}`, { name: "x" })).status).toBe(401);
		expect(db.prepare("SELECT name FROM projects WHERE project_id = ?").get(p.projectId)).toEqual({
			name: "Nuevo",
		});

		expect((await call(OWNER, "DELETE", `/projects/${p.projectId}`)).status).toBe(204);
		expect(
			(await call(OWNER, "PATCH", `/projects/${p.projectId}`, { name: "Archivado" })).status,
		).toBe(404);
	});

	it("instructions (#1709): set, replaced and emptied by the owner only, up to 4 000 characters; the name stays", async () => {
		const p = (await call(OWNER, "POST", "/projects", { name: "Guía", clientRequestId: id(30) }))
			.body;
		expect(p.instructions).toBe("");
		const set = (instructions: unknown, user: string | null = OWNER) =>
			call(user, "PATCH", `/projects/${p.projectId}`, { instructions });
		const stored = () =>
			(db
				.prepare("SELECT name, instructions FROM projects WHERE project_id = ?")
				.get(p.projectId) as { name: string; instructions: string }) ?? null;

		// Markdown as written: CRLF to LF, trailing blanks gone, indentation and tabs kept.
		const r = await set("# Reglas\r\n\n- Usá pnpm\n\t- siempre  \n\n");
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({
			name: "Guía",
			instructions: "# Reglas\n\n- Usá pnpm\n\t- siempre",
		});
		expect(stored()).toEqual({ name: "Guía", instructions: "# Reglas\n\n- Usá pnpm\n\t- siempre" });
		expect(
			(await call(OWNER, "GET", "/projects")).body.projects.find(
				(x: { projectId: string }) => x.projectId === p.projectId,
			).instructions,
		).toBe("# Reglas\n\n- Usá pnpm\n\t- siempre");
		// The limit is in characters, not bytes: 4 000 «ñ» fit, one more does not.
		expect((await set("ñ".repeat(4000))).status).toBe(200);
		const over = await set("ñ".repeat(4001));
		expect(over.status).toBe(400);
		expect(over.body.error).toBe("invalid-instructions");
		for (const bad of [7, null, ["x"], "a\u0007b", "a\u202eb", "a\u2028b", "\ud800"])
			expect((await set(bad)).status, JSON.stringify(bad)).toBe(400);
		expect(stored()?.instructions).toBe("ñ".repeat(4000));
		// Name and instructions in one write; an empty body is refused.
		expect(
			(
				await call(OWNER, "PATCH", `/projects/${p.projectId}`, {
					name: "Guía 2",
					instructions: "otra",
				})
			).body,
		).toMatchObject({ name: "Guía 2", instructions: "otra" });
		expect((await call(OWNER, "PATCH", `/projects/${p.projectId}`, {})).status).toBe(400);
		// Only the owner's cookie: another person gets the same 404, no cookie a 401.
		expect((await set("ajeno", OTHER)).status).toBe(404);
		expect((await set("sin cookie", null)).status).toBe(401);
		expect(stored()?.instructions).toBe("otra");
		// Emptied: «none» again.
		expect((await set("   \n")).body.instructions).toBe("");
		expect(stored()).toEqual({ name: "Guía 2", instructions: "" });
	});
	it("reference branch (#1710): a branch name or '' (the remote's default), the owner only; what the agents' sync and works read", async () => {
		const { projectReferenceBranch } = await import("./directory.js");
		const p = (await call(OWNER, "POST", "/projects", { name: "Ramas", clientRequestId: id(31) }))
			.body;
		expect(p.referenceBranch).toBe("");
		const set = (referenceBranch: unknown, user: string | null = OWNER) =>
			call(user, "PATCH", `/projects/${p.projectId}`, { referenceBranch });
		const stored = () =>
			(
				db
					.prepare("SELECT name, instructions, reference_branch FROM projects WHERE project_id = ?")
					.get(p.projectId) as Record<string, string>
			).reference_branch;

		const r = await set("  develop ");
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ name: "Ramas", instructions: "", referenceBranch: "develop" });
		expect(stored()).toBe("develop");
		expect(await projectReferenceBranch(OWNER, p.projectId)).toBe("develop");
		expect((await set("release/2027.1")).body.referenceBranch).toBe("release/2027.1");
		// Never an option, a range, a ref of another kind or origin/HEAD under another name.
		for (const bad of [
			7,
			null,
			"-x",
			".x",
			"a..b",
			"a//b",
			"a/.b",
			"a@{1}",
			"a/",
			"a.",
			"a.lock",
			"a.lock/b",
			"HEAD",
			"a b",
			"a;b",
			"ñandú",
			"x".repeat(201),
		])
			expect((await set(bad)).body.error, JSON.stringify(bad)).toBe("invalid-reference-branch");
		expect(stored()).toBe("release/2027.1");
		// Another person: the same 404, and their reads see nothing of it.
		expect((await set("otra", OTHER)).status).toBe(404);
		expect(await projectReferenceBranch(OTHER, p.projectId)).toBe("");
		// Emptied: the remote's default again.
		expect((await set("")).body.referenceBranch).toBe("");
		expect(await projectReferenceBranch(OWNER, p.projectId)).toBe("");
		// No project (the personal space, an agent outside one) and an archived one: ''.
		await set("develop");
		expect(await projectReferenceBranch(OWNER, null)).toBe("");
		expect((await call(OWNER, "DELETE", `/projects/${p.projectId}`)).status).toBe(204);
		expect(await projectReferenceBranch(OWNER, p.projectId)).toBe("");
	});
});
