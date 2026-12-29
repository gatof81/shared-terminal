/**
 * acp/messageTemplates.sqlite.test.ts — message templates (v42, #938) through
 * the REAL /api/acp router on the real database module: owner-only, the cap
 * and the name's uniqueness per scope decided in the statement, a project
 * that is not the owner's, `uses`, and the reads by index.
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

/** Every statement on message_templates, while set. */
let captured: Array<{ sql: string; params: unknown[] }> | null = null;
vi.mock("../db.js", async (orig) => {
	const real = (await orig()) as typeof import("../db.js");
	return {
		...real,
		dbQuery: (sql: string, params: unknown[] = []) => {
			if (captured && /message_templates/.test(sql)) captured.push({ sql, params });
			return real.dbQuery(sql, params as never);
		},
	};
});

const OWNER = "u-owner";
const OTHER = "u-other";
const SID = "a1b2c3d4-0000-4000-8000-000000000001";
let testDb: TestDb;
let db: DatabaseSyncT;
let server: http.Server;
let base = "";
let agentToken = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	for (const [id, name] of [
		[OWNER, "owner"],
		[OTHER, "other"],
	])
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(id, name);
	for (const [pid, owner, archived] of [
		["p-1", OWNER, null],
		["p-2", OWNER, null],
		["p-old", OWNER, "2026-01-01T00:00:00.000Z"],
		["p-x", OTHER, null],
	])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, archived_at) VALUES (?, ?, ?, ?, 'h', ?)",
		).run(pid, owner, `Proyecto ${pid}`, `c-${pid}`, archived);
	db.prepare(
		"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'dev', ?, 'running')",
	).run(SID, OWNER, `st-${SID.slice(0, 12)}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	const acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	const dev = await acp.create(SID, OWNER, "dev", { projectId: "p-1" });
	agentToken = acp.tokenFor(dev.agent_id, "c:");
	const app = express();
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never))));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

async function call(who: string, method: string, path: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (who === "agent") headers.authorization = `Bearer ${agentToken}`;
	else headers["x-test-user"] = who;
	const res = await realFetch(base + path, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}
const create = (body: unknown, who = OWNER) => call(who, "POST", "/message-templates", body);

describe("message templates (v42)", () => {
	it("a refusal carries its detail to the answer (#1513)", async () => {
		const { MessageTemplates, TemplateError } = await import("./messageTemplates.js");
		const spy = vi
			.spyOn(MessageTemplates.prototype, "list")
			.mockRejectedValueOnce(new TemplateError(409, "probe", { limit: 7 }));
		try {
			expect(await call(OWNER, "GET", "/message-templates")).toEqual({
				status: 409,
				body: { error: "probe", limit: 7 },
			});
		} finally {
			spy.mockRestore();
		}
	});
	it("creates global and project ones; a name is unique per scope, not across scopes", async () => {
		const g = await create({ name: "  Revisión de PR ", body: "Revisá ‹PR›\ncon calma" });
		expect(g.status).toBe(201);
		expect(g.body).toMatchObject({
			name: "Revisión de PR",
			body: "Revisá ‹PR›\ncon calma",
			projectId: null,
			projectName: null,
			projectArchived: false,
			uses: 0,
		});
		expect((await create({ name: "Revisión de PR", body: "otra" })).body.error).toBe("name-taken");
		const p = await create({ name: "Revisión de PR", body: "del proyecto", projectId: "p-1" });
		expect([p.status, p.body.projectName]).toEqual([201, "Proyecto p-1"]);
		expect((await create({ name: "Revisión de PR", body: "x", projectId: "p-1" })).body.error).toBe(
			"name-taken",
		);
		// Another owner may use the same name.
		expect((await create({ name: "Revisión de PR", body: "x" }, OTHER)).status).toBe(201);
	});

	it("validates name, body and project: someone else's or an archived project is the same 404", async () => {
		const bad = async (b: unknown) => (await create(b)).body.error;
		expect(await bad({ name: "", body: "x" })).toBe("invalid-name");
		expect(await bad({ name: "a".repeat(61), body: "x" })).toBe("invalid-name");
		expect(await bad({ name: "a\nb", body: "x" })).toBe("invalid-name");
		expect(await bad({ name: 7, body: "x" })).toBe("invalid-name");
		expect(await bad({ name: "ok", body: "   " })).toBe("invalid-body");
		expect(await bad({ name: "ok", body: "x".repeat(8001) })).toBe("invalid-body");
		expect(await bad({ name: "ok", body: "a\u0000b" })).toBe("invalid-body");
		expect(await bad({ name: "ok", body: "x", projectId: 3 })).toBe("invalid-project");
		expect(await bad({ name: "ok", body: "x", projectId: "p-x" })).toBe("project-not-found");
		expect(await bad({ name: "ok", body: "x", projectId: "p-old" })).toBe("project-not-found");
		expect((await create({ name: "a".repeat(60), body: "x".repeat(8000) })).status).toBe(201);
	});

	it("is owner-only: an agent's credential gets 403, another owner sees none and touches none", async () => {
		expect((await call("agent", "GET", "/message-templates")).body.error).toBe("owner-only");
		expect((await create({ name: "x", body: "y" }, "agent")).status).toBe(403);
		const mine = (await call(OWNER, "GET", "/message-templates")).body.templates;
		const theirs = (await call(OTHER, "GET", "/message-templates")).body.templates;
		expect(theirs.map((t: { name: string }) => t.name)).toEqual(["Revisión de PR"]);
		const id = mine[0].id;
		expect((await call(OTHER, "PATCH", `/message-templates/${id}`, { name: "z" })).status).toBe(
			404,
		);
		expect((await call(OTHER, "POST", `/message-templates/${id}/use`)).status).toBe(404);
		expect((await call(OTHER, "DELETE", `/message-templates/${id}`)).status).toBe(404);
		for (const raw of ["0", "-1", "1e1", "01", "abc", "9007199254740993"])
			expect((await call(OWNER, "DELETE", `/message-templates/${raw}`)).status).toBe(404);
	});

	it("edits in place; renaming onto a taken name in the target scope is 409 and changes nothing", async () => {
		const a = (await create({ name: "Uno", body: "1" })).body;
		await create({ name: "Dos", body: "2", projectId: "p-2" });
		const r = await call(OWNER, "PATCH", `/message-templates/${a.id}`, { body: "uno nuevo" });
		expect([r.status, r.body.name, r.body.body]).toEqual([200, "Uno", "uno nuevo"]);
		expect(
			(await call(OWNER, "PATCH", `/message-templates/${a.id}`, { name: "Dos", projectId: "p-2" }))
				.body.error,
		).toBe("name-taken");
		expect(
			(await call(OWNER, "PATCH", `/message-templates/${a.id}`, { projectId: "p-x" })).body.error,
		).toBe("project-not-found");
		const moved = await call(OWNER, "PATCH", `/message-templates/${a.id}`, { projectId: "p-2" });
		expect([moved.body.projectId, moved.body.name, moved.body.body]).toEqual([
			"p-2",
			"Uno",
			"uno nuevo",
		]);
		const back = await call(OWNER, "PATCH", `/message-templates/${a.id}`, { projectId: null });
		expect(back.body.projectId).toBeNull();
	});

	it("`use` counts and orders the list; a template of an archived project stays, marked", async () => {
		const list = async () =>
			(await call(OWNER, "GET", "/message-templates")).body.templates as Array<{
				id: number;
				name: string;
				uses: number;
			}>;
		const dos = (await list()).find((t) => t.name === "Dos") as { id: number };
		expect((await call(OWNER, "POST", `/message-templates/${dos.id}/use`)).body).toEqual({
			uses: 1,
		});
		expect((await call(OWNER, "POST", `/message-templates/${dos.id}/use`)).body).toEqual({
			uses: 2,
		});
		expect((await list())[0].name).toBe("Dos");
		db.prepare(
			"UPDATE projects SET archived_at = '2026-02-01T00:00:00.000Z' WHERE project_id = 'p-2'",
		).run();
		const kept = (await list()).find((t) => t.id === dos.id) as unknown as {
			projectArchived: boolean;
		};
		expect(kept.projectArchived).toBe(true);
		// Unchanged scope: still editable.
		expect((await call(OWNER, "PATCH", `/message-templates/${dos.id}`, { body: "z" })).status).toBe(
			200,
		);
		expect((await call(OWNER, "DELETE", `/message-templates/${dos.id}`)).status).toBe(204);
		expect((await call(OWNER, "DELETE", `/message-templates/${dos.id}`)).status).toBe(404);
	});

	it("the cap is 100 per owner, in the statement", async () => {
		const have = (await call(OWNER, "GET", "/message-templates")).body.templates.length;
		await Promise.all(
			Array.from({ length: 100 - have + 5 }, (_, i) => create({ name: `n${i}`, body: "x" })),
		);
		const r = await call(OWNER, "GET", "/message-templates");
		expect([r.body.templates.length, r.body.limit]).toEqual([100, 100]);
		expect((await create({ name: "otra", body: "x" })).body.error).toBe("limit-reached");
	});

	it("reads go by index: the owner's list and the name check never scan the table", async () => {
		db.exec("ANALYZE");
		captured = [];
		await call(OWNER, "GET", "/message-templates");
		await create({ name: "n0", body: "x" });
		const sqls = captured.filter((c) => /^\s*SELECT/i.test(c.sql));
		captured = null;
		expect(sqls.length).toBeGreaterThanOrEqual(2);
		for (const { sql, params } of sqls) {
			const plan = db
				.prepare(`EXPLAIN QUERY PLAN ${sql}`)
				.all(...(params as Array<string | number | null>))
				.map((r) => String((r as { detail: string }).detail));
			expect(plan.join("\n")).not.toMatch(/SCAN t\b|SCAN message_templates/);
		}
	});
});
