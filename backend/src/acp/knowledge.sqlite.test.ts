/**
 * acp/knowledge.sqlite.test.ts — the project's knowledge (#523, Etapa 6 spec
 * v2 §4 + addendum 1) on the real database module and the real router:
 * isolation by credential (25.01 ★, 25.02), verification and what is offered
 * (25.04 ★), content rules — secrets, the daily cap, versions — (25.05), the
 * purge (25.08), similar entries, the archived project, the FTS index's
 * integrity and the plans of the frequent reads.
 */

import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { knowledgeSearchIndexOk } from "../dbSnapshot.js";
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

let captured: Array<{ sql: string; params: unknown[] }> | null = null;
vi.mock("../db.js", async (orig) => {
	const real = (await orig()) as typeof import("../db.js");
	return {
		...real,
		dbQuery: (sql: string, params: unknown[] = []) => {
			if (captured && /\bknowledge\b/.test(sql) && /^\s*(SELECT|WITH)/i.test(sql))
				captured.push({ sql, params });
			return real.dbQuery(sql, params);
		},
	};
});

const OWNER = "u-owner";
const OTHER = "u-other";
const SID = {
	dev: "22222222-2222-4222-8222-222222222222",
	qa: "33333333-3333-4333-8333-333333333333",
	ext: "55555555-5555-4555-8555-555555555555",
	solo: "66666666-6666-4666-8666-666666666666",
	alien: "44444444-4444-4444-8444-444444444444",
};
const SECRET = "s3cr3t-value-for-knowledge";

let testDb: TestDb;
let db: DatabaseSyncT;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
const agentIds: Record<string, string> = {};
const frames: Array<{ type: string }> = [];

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	vi.stubEnv("ACP_KNOWLEDGE_DAILY", "1000");
	testDb = await openTestDb();
	db = testDb.db;
	for (const [id, name] of [
		[OWNER, "owner"],
		[OTHER, "other"],
	])
		db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(id, name);
	for (const [k, sid] of Object.entries(SID))
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, k === "alien" ? OTHER : OWNER, k, `st-${sid.slice(0, 12)}`);
	for (const [pid, owner] of [
		["p-1", OWNER],
		["p-2", OWNER],
		["p-old", OWNER],
		["p-x", OTHER],
	])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, owner, `Proyecto ${pid}`, `c-${pid}`);
	const { AcpAgents, acpConfigFromEnv } = await import("./agents.js");
	const { AcpWorks } = await import("./works.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
	const { acpRouterDeps } = await import("../routes/acpRouter.testutil.js");
	acp = new AcpAgents(acpConfigFromEnv("/nonexistent", 3001), {} as never);
	for (const [name, sid, owner, projectId] of [
		["developer", SID.dev, OWNER, "p-1"],
		["qa", SID.qa, OWNER, "p-1"],
		["externo", SID.ext, OWNER, "p-2"],
		["solo", SID.solo, OWNER, undefined],
		["ajeno", SID.alien, OTHER, "p-x"],
	] as const) {
		const a = await acp.create(sid, owner, name, projectId ? { projectId } : {});
		agentIds[name] = a.agent_id;
	}
	acp.onEvent((o, e) => {
		if (o === OWNER && e.type === "knowledge") frames.push(e);
	});
	const app = express();
	app.use(express.json());
	app.use("/api/acp", buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never))));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
	const s = await call(owner, "POST", "/projects/p-1/secrets", { name: "API_KEY", value: SECRET });
	expect(s.status).toBeLessThan(300);
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	vi.unstubAllEnvs();
});

afterEach(() => {
	db.exec("DELETE FROM knowledge");
	db.exec("DELETE FROM knowledge_events");
	db.exec("DELETE FROM knowledge_offers");
	db.exec("DELETE FROM tasks");
	db.exec("UPDATE agent_messages SET state = 'done' WHERE state IN ('running', 'pending')");
	db.exec("UPDATE projects SET archived_at = NULL");
});

type Who = { user: string } | { agent: string };
const owner: Who = { user: OWNER };
const as = (agent: string): Who => ({ agent });
// The session credential of the conversation-less key: what `running` claims.
const tokenOf = (agent: string) => acp.tokenFor(agentIds[agent] as string, "c:");

async function call(who: Who, method: string, path: string, body?: unknown) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if ("user" in who) headers["x-test-user"] = who.user;
	else headers.authorization = `Bearer ${tokenOf(who.agent)}`;
	const res = await fetch(base + path, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

/** A message from the person to `agent`, claimed by its runner: its session may write. */
async function running(agent: string, ownerId = OWNER) {
	const sent = await fetch(`${base}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json", "x-test-user": ownerId },
		body: JSON.stringify({ to: agent, body: "x" }),
	});
	expect(sent.status).toBe(201);
	const claim = await fetch(`${base}/runner/claim`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${acp.tokenFor(agentIds[agent] as string)}`,
		},
		body: JSON.stringify({ contract: 4 }),
	});
	expect(claim.status).toBe(200);
}

const entry = (over: Record<string, unknown> = {}) => ({
	title: "El deploy se verifica con «Este servidor»",
	text: "Se configura en Ajustes › Automatización.",
	category: "decision",
	...over,
});

describe("knowledge (#523)", () => {
	it("25.01 ★ / 25.02: an agent writes in its credential's project, reads its project's and the global ones; another project's is the same 404", async () => {
		const mine = await call(owner, "POST", "/knowledge", { ...entry(), projectId: "p-1" });
		expect(mine.status).toBe(201);
		expect(mine.body).toMatchObject({
			ref: `k${mine.body.id}`,
			projectId: "p-1",
			state: "current",
			author: "owner",
			verifiedBy: "owner",
			offeredAutomatically: true,
		});
		const global = await call(owner, "POST", "/knowledge", {
			...entry({ title: "Los e2e corren en la imagen de Playwright" }),
			scope: "global",
		});
		expect(global.body).toMatchObject({ projectId: null, scope: "global" });

		await running("developer");
		// The body's project is ignored: the credential says p-1.
		const dev = await call(as("developer"), "POST", "/knowledge", {
			...entry({ title: "El puerto 3001 es del backend de desarrollo", category: "fact" }),
			projectId: "p-2",
		});
		expect(dev.status).toBe(201);
		expect(dev.body).toMatchObject({
			projectId: "p-1",
			state: "unverified",
			author: "developer",
			offeredAutomatically: false,
		});
		expect(
			(
				await call(as("developer"), "POST", "/knowledge", {
					...entry({ title: "Otra cosa global" }),
					scope: "global",
				})
			).body.error,
		).toBe("global-owner-only");
		// Global entries are the person's alone.
		const v = global.body.version;
		expect(
			(
				await call(as("developer"), "PATCH", `/knowledge/${global.body.id}`, {
					version: v,
					text: "x",
				})
			).status,
		).toBe(403);
		expect(
			(
				await call(as("developer"), "POST", `/knowledge/${global.body.id}/invalidate`, {
					version: v,
				})
			).status,
		).toBe(403);

		const ids = (r: { body: { entries: Array<{ id: number }> } }) =>
			r.body.entries.map((e) => e.id).sort();
		expect(ids(await call(as("developer"), "GET", "/knowledge"))).toEqual(
			[mine.body.id, global.body.id, dev.body.id].sort(),
		);
		// Another project's agent: the globals only; the entry itself is a 404, like a foreign task.
		expect(ids(await call(as("externo"), "GET", "/knowledge"))).toEqual([global.body.id]);
		expect((await call(as("externo"), "GET", `/knowledge/${mine.body.id}`)).body.error).toBe(
			"not-found",
		);
		expect((await call(as("externo"), "GET", `/knowledge/k${global.body.id}`)).status).toBe(200);
		// Another owner's agent sees nothing of this owner, global included.
		expect((await call(as("ajeno"), "GET", `/knowledge/${global.body.id}`)).status).toBe(404);
		expect((await call(as("ajeno"), "GET", "/knowledge")).body.entries).toEqual([]);
		expect((await call(as("solo"), "GET", "/knowledge")).body.error).toBe("no-project");
		// The person reads a project's page: its entries and the global ones; `scope` narrows.
		expect(ids(await call(owner, "GET", "/knowledge?projectId=p-1&scope=global"))).toEqual([
			global.body.id,
		]);
		expect((await call(owner, "GET", "/knowledge?projectId=p-1")).body).toMatchObject({
			total: 3,
			filtered: 3,
		});
		// Writes need a running message of the session (#295), reads do not.
		db.exec("UPDATE agent_messages SET state = 'done' WHERE state = 'running'");
		expect(
			(await call(as("developer"), "POST", "/knowledge", entry({ title: "Nada" }))).body.error,
		).toBe("execution-ended");
	});

	it("25.04 ★: an agent's entry is offered only once the person verifies it; any edit not hers sends it back (P2)", async () => {
		await running("developer");
		await running("qa");
		const k = (await call(as("developer"), "POST", "/knowledge", entry({ category: "procedure" })))
			.body;
		expect(
			(await call(as("developer"), "POST", `/knowledge/${k.id}/verify`, { version: k.version }))
				.body.error,
		).toBe("self-verify");
		const byQa = await call(as("qa"), "POST", `/knowledge/${k.id}/verify`, { version: k.version });
		expect(byQa.body).toMatchObject({
			state: "current",
			verifiedBy: "qa",
			offeredAutomatically: false,
		});
		const byOwner = await call(owner, "POST", `/knowledge/${k.id}/verify`, {
			version: byQa.body.version,
		});
		expect(byOwner.body).toMatchObject({ verifiedBy: "owner", offeredAutomatically: true });
		// An agent's edit: unverified again, every verification gone.
		const edited = await call(as("qa"), "PATCH", `/knowledge/${k.id}`, {
			version: byOwner.body.version,
			text: "Otro texto.",
		});
		expect(edited.body).toMatchObject({
			state: "unverified",
			verifiedBy: null,
			verifiedAt: null,
			offeredAutomatically: false,
		});
		// The person's edit keeps the state it had; her verification makes it offered.
		const ownerEdit = await call(owner, "PATCH", `/knowledge/${k.id}`, {
			version: edited.body.version,
			text: "Texto de la persona.",
		});
		expect(ownerEdit.body.state).toBe("unverified");
		const again = await call(owner, "POST", `/knowledge/${k.id}/verify`, {
			version: ownerEdit.body.version,
		});
		expect(again.body.offeredAutomatically).toBe(true);
		// External without the person's verification: never offered, even verified by an agent.
		const ext = (
			await call(as("developer"), "POST", "/knowledge", {
				...entry({ title: "El token de GitHub no lee Deployments", category: "known-issue" }),
				source: { kind: "url", ref: "https://docs.github.com/x" },
			})
		).body;
		expect(ext.external).toBe(true);
		const extQa = await call(as("qa"), "POST", `/knowledge/${ext.id}/verify`, {
			version: ext.version,
		});
		expect(extQa.body.offeredAutomatically).toBe(false);
		// An agent cannot clear «external»: it sticks; the person can.
		const cleared = await call(as("developer"), "PATCH", `/knowledge/${ext.id}`, {
			version: extQa.body.version,
			external: false,
			text: "Reescrito.",
		});
		expect(cleared.body).toMatchObject({ external: true, state: "unverified" });
		// …and the agent whose edit made it unverified does not verify it.
		expect(
			(
				await call(as("developer"), "POST", `/knowledge/${ext.id}/verify`, {
					version: cleared.body.version,
				})
			).body.error,
		).toBe("self-verify");
		const qaEdit = await call(as("qa"), "PATCH", `/knowledge/${ext.id}`, {
			version: cleared.body.version,
			text: "Reescrito por qa.",
		});
		expect(
			(
				await call(as("qa"), "POST", `/knowledge/${ext.id}/verify`, {
					version: qaEdit.body.version,
				})
			).body.error,
		).toBe("self-verify");
		// A URL is external by nature: not even the person clears it there.
		const byPerson = await call(owner, "PATCH", `/knowledge/${ext.id}`, {
			version: qaEdit.body.version,
			external: false,
		});
		expect(byPerson.body.external).toBe(true);
		// The person clears it on a source that is not outside (an entry marked external by hand).
		const marked = (
			await call(as("developer"), "POST", "/knowledge", {
				...entry({ title: "Dato copiado de un foro", category: "fact" }),
				external: true,
				distinct: true,
			})
		).body;
		expect(marked.external).toBe(true);
		const unmarked = await call(owner, "PATCH", `/knowledge/${marked.id}`, {
			version: marked.version,
			external: false,
		});
		expect(unmarked.body.external).toBe(false);
		const shown = (await call(owner, "GET", `/knowledge/${ext.id}`)).body;
		expect(shown).toMatchObject({
			offerReason: "unverified",
			source: { kind: "url", ref: "https://docs.github.com/x" },
		});
		expect(
			shown.history.map((e: { kind: string; actor: string }) => `${e.kind}:${e.actor}`),
		).toEqual([
			"created:developer",
			"verified:qa",
			"edited:developer",
			"edited:qa",
			"edited:owner",
		]);
	});

	it("25.05: a secret's value is refused, naming it; versions; the daily cap", async () => {
		await running("developer");
		const leak = await call(
			as("developer"),
			"POST",
			"/knowledge",
			entry({ text: `usá ${SECRET}` }),
		);
		expect([leak.status, leak.body]).toEqual([
			422,
			{ error: "contains-secret", secret: "API_KEY" },
		]);
		expect(
			(
				await call(owner, "POST", "/knowledge", {
					...entry({ title: `t ${SECRET}` }),
					projectId: "p-1",
				})
			).status,
		).toBe(422);
		expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge").get()).toEqual({ n: 0 });
		const k = (await call(as("developer"), "POST", "/knowledge", entry())).body;
		await call(owner, "PATCH", `/knowledge/${k.id}`, { version: k.version, text: "cambio" });
		const stale = await call(as("developer"), "PATCH", `/knowledge/${k.id}`, {
			version: k.version,
			text: "tarde",
		});
		expect(stale.status).toBe(409);
		expect(stale.body).toMatchObject({
			error: "stale",
			knowledge: { id: k.id, version: k.version + 1 },
		});
		expect(
			(await call(as("developer"), "PATCH", `/knowledge/${k.id}`, { text: "sin versión" })).body
				.error,
		).toBe("version-required");
		expect(
			(
				await call(owner, "POST", "/knowledge", {
					...entry({ text: "x".repeat(4097) }),
					projectId: "p-1",
				})
			).status,
		).toBe(413);
		// The cap: writes of today by this agent (events not tied to a live entry, so they can be removed).
		const ins = db.prepare(
			"INSERT INTO knowledge_events (owner_user_id, knowledge_id, actor, kind) VALUES (?, 999999, 'developer', 'edited')",
		);
		for (let i = 0; i < 1000; i++) ins.run(OWNER);
		const capped = await call(as("developer"), "POST", "/knowledge", entry({ title: "Una más" }));
		expect([capped.status, capped.body.error]).toEqual([429, "daily-cap"]);
		// The person has none.
		expect(
			(
				await call(owner, "POST", "/knowledge", {
					...entry({ title: "Sin tope" }),
					projectId: "p-1",
				})
			).status,
		).toBe(201);
	});

	it("similar entries: a title that shares most words asks to choose; distinct or supersedes writes", async () => {
		const first = (await call(owner, "POST", "/knowledge", { ...entry(), projectId: "p-1" })).body;
		// Positive: the same claim in other words.
		const twin = await call(owner, "POST", "/knowledge", {
			...entry({ title: "Cómo se verifica el deploy: Este servidor" }),
			projectId: "p-1",
		});
		expect(twin.status).toBe(409);
		expect(twin.body).toMatchObject({
			error: "similar",
			similar: [{ id: first.id, ref: `k${first.id}`, state: "current", version: first.version }],
		});
		// Negative: shares a word, not the subject.
		expect(
			(
				await call(owner, "POST", "/knowledge", {
					...entry({ title: "El deploy de frontend va por Cloudflare Pages" }),
					projectId: "p-1",
				})
			).status,
		).toBe(201);
		expect(
			(
				await call(owner, "POST", "/knowledge", {
					...entry({ title: "Cómo se verifica el deploy: Este servidor" }),
					projectId: "p-1",
					distinct: true,
				})
			).status,
		).toBe(201);
		const next = await call(owner, "POST", "/knowledge", {
			...entry({ title: "El deploy se verifica con GitHub Deployments" }),
			projectId: "p-1",
			supersedes: `k${first.id}`,
			version: first.version,
		});
		expect(next.status).toBe(201);
		const old = (await call(owner, "GET", `/knowledge/${first.id}`)).body;
		expect(old).toMatchObject({
			state: "superseded",
			supersededBy: { id: next.body.id },
			offerReason: "superseded",
		});
		expect(old.history.map((e: { kind: string }) => e.kind)).toEqual(["created", "superseded"]);
		// A superseded entry is not live: no edit, no second replacement.
		expect(
			(await call(owner, "PATCH", `/knowledge/${first.id}`, { version: old.version, text: "x" }))
				.body.error,
		).toBe("not-live");
	});

	it("the detail resolves its source (#7689): task, message (gone when deleted or not an agent's own), PR and file with the project's repo, URL as stored; the list names the replacement", async () => {
		db.prepare("UPDATE projects SET repo = 'acme/app' WHERE project_id = 'p-1'").run();
		// The topic and the message written straight: the source's read is what is under test.
		const conv = "c-src-1";
		db.prepare(
			"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, 'p-1', 'Deploy R41', 'c-src-1', 'h')",
		).run(conv, OWNER);
		const msgId = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id)
					 VALUES (?, 'owner', 'qa', 'request', 'texto del mensaje que no va en la etiqueta', 'done', 'p-1', ?)`,
				)
				.run(OWNER, conv).lastInsertRowid,
		);
		const task = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, type, title, status, created_by, updated_by) VALUES (?, 'p-1', 'task', 'Optimizar el CI', 'doing', 'owner', 'owner')",
				)
				.run(OWNER).lastInsertRowid,
		);
		const make = async (title: string, source: Record<string, unknown>, projectId = "p-1") => {
			const r = await call(owner, "POST", "/knowledge", {
				...entry({ title }),
				...(projectId ? { projectId } : { scope: "global" }),
				source,
				distinct: true,
			});
			expect(r.body).toMatchObject({ title });
			return r.body.id as number;
		};
		const show = async (id: number, who: Who = owner) =>
			(await call(who, "GET", `/knowledge/${id}`)).body.source;

		expect(
			await show(await make("Fuente tarea", { kind: "task", ref: String(task) })),
		).toMatchObject({
			kind: "task",
			label: `#${task} Optimizar el CI`,
			url: null,
			gone: false,
		});
		const byMsg = await make("Fuente mensaje", { kind: "message", ref: String(msgId) });
		const src = await show(byMsg);
		expect(src).toMatchObject({
			kind: "message",
			label: "Mensaje tuyo en «Deploy R41»",
			conversationId: conv,
			gone: false,
		});
		expect(src.at).toBeTruthy();
		expect(JSON.stringify(src)).not.toContain("texto del mensaje");
		// An agent sees only a message of its own: another's is `gone`, the same as a deleted one.
		expect(await show(byMsg, as("developer"))).toEqual({
			...src,
			label: null,
			at: null,
			conversationId: null,
			gone: true,
		});
		expect((await show(byMsg, as("qa"))).gone).toBe(false);
		// A result delivered by the system names no agent.
		const sysMsg = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id)
					 VALUES (?, 'system', 'owner', 'request', 'resultado', 'done', 'p-1', ?)`,
				)
				.run(OWNER, conv).lastInsertRowid,
		);
		expect(
			await show(await make("Fuente aviso", { kind: "message", ref: String(sysMsg) })),
		).toMatchObject({ label: "Aviso de Shared Terminal en «Deploy R41»", gone: false });
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(msgId);
		expect(await show(byMsg)).toMatchObject({ gone: true, label: null });

		expect(await show(await make("Fuente PR", { kind: "pr", ref: "123" }))).toMatchObject({
			label: "PR #123",
			url: "https://github.com/acme/app/pull/123",
		});
		expect(
			await show(await make("Fuente archivo", { kind: "file", ref: "docs/guía de uso.md" })),
		).toMatchObject({
			label: "docs/guía de uso.md",
			url: "https://github.com/acme/app/blob/HEAD/docs/gu%C3%ADa%20de%20uso.md",
		});
		expect(
			await show(await make("Fuente URL", { kind: "url", ref: "https://docs.github.com/es/rest" })),
		).toMatchObject({ label: null, url: "https://docs.github.com/es/rest" });
		// Without a repo (another project, or a global entry): the reference as text.
		expect(await show(await make("PR sin repo", { kind: "pr", ref: "7" }, "p-2"))).toMatchObject({
			label: "PR #7",
			url: null,
		});
		expect(
			await show(await make("Archivo global", { kind: "file", ref: "README.md" }, "")),
		).toMatchObject({
			label: "README.md",
			url: null,
		});
		expect(await show(await make("Sin fuente", { kind: "none" }))).toMatchObject({
			kind: "none",
			ref: null,
			label: null,
			url: null,
		});

		// The list names the replacement of a superseded entry; the frame too.
		const old = (await call(owner, "GET", `/knowledge/${byMsg}`)).body;
		const next = await call(owner, "POST", "/knowledge", {
			...entry({ title: "La fuente nueva" }),
			projectId: "p-1",
			supersedes: byMsg,
			version: old.version,
		});
		expect(next.status).toBe(201);
		const listed = (await call(owner, "GET", "/knowledge?projectId=p-1&state=superseded")).body;
		expect(listed.entries).toMatchObject([
			{
				id: byMsg,
				supersededBy: { id: next.body.id, ref: `k${next.body.id}`, title: "La fuente nueva" },
			},
		]);
		const frame = frames
			.filter((f) => (f as { knowledge?: { id: number } }).knowledge?.id === byMsg)
			.at(-1) as { knowledge: { supersededBy: unknown } };
		expect(frame.knowledge.supersededBy).toMatchObject({ title: "La fuente nueva" });
	});

	it("25.08: the person's purge removes the entry with its history, leaving one event without text; an agent cannot", async () => {
		await running("developer");
		const k = (await call(as("developer"), "POST", "/knowledge", entry())).body;
		await call(as("developer"), "PATCH", `/knowledge/${k.id}`, {
			version: k.version,
			text: "texto viejo",
		});
		expect((await call(as("developer"), "DELETE", `/knowledge/${k.id}`)).body.error).toBe(
			"owner-only",
		);
		// The history is append-only while the entry lives.
		expect(() =>
			db.prepare("DELETE FROM knowledge_events WHERE knowledge_id = ?").run(k.id),
		).toThrow(/append-only/);
		expect(() =>
			db.prepare("UPDATE knowledge_events SET data = NULL WHERE knowledge_id = ?").run(k.id),
		).toThrow(/append-only/);
		const at = frames.length;
		expect((await call(owner, "DELETE", `/knowledge/${k.id}`)).status).toBe(204);
		expect(frames.slice(at)).toEqual([
			{ type: "knowledge", purged: { id: k.id, projectId: "p-1" } },
		]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge WHERE id = ?").get(k.id)).toEqual({
			n: 0,
		});
		expect(
			db.prepare("SELECT actor, kind, data FROM knowledge_events WHERE knowledge_id = ?").all(k.id),
		).toEqual([{ actor: "owner", kind: "purged", data: null }]);
		expect((await call(owner, "GET", `/knowledge/${k.id}`)).status).toBe(404);
		expect(knowledgeSearchIndexOk(db)).toBe(true);
	});

	it("an archived project's knowledge is read, never written; invalidated is kept and out of the default list", async () => {
		const k = (await call(owner, "POST", "/knowledge", { ...entry(), projectId: "p-old" })).body;
		const inv = await call(owner, "POST", `/knowledge/${k.id}/invalidate`, {
			version: k.version,
			reason: "ya no vale",
		});
		expect(inv.body.state).toBe("invalidated");
		expect((await call(owner, "GET", "/knowledge?projectId=p-old")).body.entries).toEqual([]);
		expect(
			(await call(owner, "GET", "/knowledge?projectId=p-old&state=invalidated")).body.entries,
		).toHaveLength(1);
		const live = (
			await call(owner, "POST", "/knowledge", { ...entry({ title: "Otra" }), projectId: "p-old" })
		).body;
		db.exec(
			"UPDATE projects SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE project_id = 'p-old'",
		);
		expect((await call(owner, "GET", `/knowledge/${live.id}`)).status).toBe(200);
		expect(
			(await call(owner, "PATCH", `/knowledge/${live.id}`, { version: live.version, text: "x" }))
				.body.error,
		).toBe("archived");
		expect(
			(
				await call(owner, "POST", "/knowledge", {
					...entry({ title: "Nueva" }),
					projectId: "p-old",
				})
			).body.error,
		).toBe("archived");
	});

	it("search: FTS over title and text with the match ranges; the index stays in step through edits", async () => {
		await call(owner, "POST", "/knowledge", { ...entry(), projectId: "p-1" });
		await call(owner, "POST", "/knowledge", {
			...entry({
				title: "Playwright en la imagen",
				text: "Los e2e corren en la imagen de Playwright.",
			}),
			projectId: "p-1",
		});
		const r = (await call(owner, "GET", "/knowledge?projectId=p-1&q=servidor")).body;
		expect(r.entries.map((e: { title: string }) => e.title)).toEqual([
			"El deploy se verifica con «Este servidor»",
		]);
		expect(r.entries[0].matches).toEqual([[32, 40]]);
		expect(r.filtered).toBe(1);
		// By the text only: no title range.
		expect(
			(await call(owner, "GET", "/knowledge?projectId=p-1&q=e2e")).body.entries[0].matches,
		).toEqual([]);
		expect(knowledgeSearchIndexOk(db)).toBe(true);
	});

	it("the frequent reads go by index: the list by idx_knowledge_project, a search joins by primary key", async () => {
		const rows = db.prepare(
			"INSERT INTO knowledge (owner_user_id, project_id, title, text, category, state, author, updated_by) VALUES (?, ?, ?, 'x', 'fact', 'current', 'owner', 'owner')",
		);
		for (let i = 0; i < 300; i++)
			rows.run(i % 2 ? OWNER : OTHER, i % 3 ? "p-1" : null, `entrada ${i}`);
		db.exec("ANALYZE");
		const plans = async (path: string) => {
			captured = [];
			try {
				expect((await call(owner, "GET", path)).status).toBe(200);
				return captured.map((c) =>
					(
						db
							.prepare(`EXPLAIN QUERY PLAN ${c.sql}`)
							.all(
								...(c.params.map((p) => (typeof p === "boolean" ? Number(p) : p)) as Array<
									string | number | null
								>),
							) as Array<{ detail: string }>
					)
						.map((x) => x.detail)
						.join("\n"),
				);
			} finally {
				captured = null;
			}
		};
		const listed = (await plans("/knowledge?projectId=p-1")).filter((p) =>
			/idx_knowledge|\bk\b/.test(p),
		);
		expect(listed.length).toBeGreaterThanOrEqual(3);
		for (const p of listed) {
			expect(p).toMatch(/idx_knowledge_project/);
			expect(p).not.toMatch(/^SCAN k\b/m);
		}
		// The replacement's title (#7689): a LEFT JOIN by primary key, never a scan.
		const page = listed.find((p) => /\bn\b/.test(p));
		expect(page).toMatch(/SEARCH n USING INTEGER PRIMARY KEY \(rowid=\?\)/);
		expect(page).not.toMatch(/^SCAN n\b/m);
		// The offer of [st-contexto] (every session that opens): the linked ones by
		// idx_knowledge_task, the title's matches joined by primary key.
		const t = Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, type, title, status, created_by, updated_by) VALUES (?, 'p-1', 'task', 'entrada siete del plan', 'doing', 'owner', 'owner')",
				)
				.run(OWNER).lastInsertRowid,
		);
		const { AcpKnowledge } = await import("./knowledge.js");
		captured = [];
		await new AcpKnowledge(acp).offerFor(OWNER, "p-1", t);
		const offer = captured
			.map((c) =>
				(
					db
						.prepare(`EXPLAIN QUERY PLAN ${c.sql}`)
						.all(...(c.params as Array<string | number | null>)) as Array<{ detail: string }>
				)
					.map((x) => x.detail)
					.join("\n"),
			)
			.join("\n");
		captured = null;
		expect(offer).toMatch(
			/SEARCH k USING INDEX idx_knowledge_task \(owner_user_id=\? AND source_ref=\?\)/,
		);
		expect(offer).toMatch(/SEARCH k USING INTEGER PRIMARY KEY \(rowid=\?\)/);
		expect(offer).not.toMatch(/^SCAN k\b/m);
		const search = (await plans("/knowledge?projectId=p-1&q=entrada")).join("\n");
		expect(search).toMatch(/SCAN f VIRTUAL TABLE INDEX/);
		expect(search).toMatch(/SEARCH k USING INTEGER PRIMARY KEY \(rowid=\?\)/);
		const shown = (
			await plans(
				`/knowledge/${(db.prepare("SELECT MAX(id) AS id FROM knowledge").get() as { id: number }).id}`,
			)
		).join("\n");
		expect(shown).toMatch(/SEARCH knowledge USING INTEGER PRIMARY KEY/);
	});

	it("[st-contexto] (#524, 25.07): up to five titles offered automatically — linked to the task or its ancestors, then by its title — and what was offered is recorded", async () => {
		const task = (title: string, parent: number | null, project = "p-1") =>
			Number(
				db
					.prepare(
						"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, created_by, updated_by) VALUES (?, ?, ?, ?, ?, 'doing', 'owner', 'owner')",
					)
					.run(OWNER, project, parent, parent === null ? "story" : "task", title).lastInsertRowid,
			);
		const story = task("Deploys de la etapa", null);
		const leaf = task("Verificar el deploy con el servidor", story);
		const mk = async (title: string, extra: Record<string, unknown> = {}, who: Who = owner) =>
			(
				await call(who, "POST", "/knowledge", {
					...entry({ title, text: "t" }),
					distinct: true,
					...("user" in who ? { projectId: "p-1" } : {}),
					...extra,
				})
			).body;
		const onStory = await mk("Ventana de deploy los martes", {
			source: { kind: "task", ref: String(story) },
		});
		const onLeaf = await mk("El backend se reinicia solo", {
			source: { kind: "task", ref: String(leaf) },
		});
		const byTitle = await mk("Cómo verificar un deploy en el servidor");
		// Positive by title: shares «verificar», «deploy» and «servidor» (whole words).
		// Negative: one shared word only, and prefixes that are not the words.
		const oneWord = await mk("Deploy global: avisar antes", {
			projectId: undefined,
			scope: "global",
		});
		const prefixes = await mk("Verificaciones de deploys largos");
		const global = await mk("Servidor y deploy globales", {
			projectId: undefined,
			scope: "global",
		});
		await running("developer");
		// Not offered: the agent's (unverified), the invalidated, another project's.
		await mk("Deploy: notas del agente", {}, as("developer"));
		const dead = await mk("Deploy viejo del servidor");
		await call(owner, "POST", `/knowledge/${dead.id}/invalidate`, { version: dead.version });
		await call(owner, "POST", "/knowledge", {
			...entry({ title: "Deploy del servidor en p-2", text: "t" }),
			projectId: "p-2",
			distinct: true,
		});

		const { AcpKnowledge } = await import("./knowledge.js");
		const k = new AcpKnowledge(acp);
		const offered = await k.offerFor(OWNER, "p-1", leaf);
		expect(offered.map((o) => o.id).sort()).toEqual(
			[onLeaf.id, onStory.id, byTitle.id, global.id].sort(),
		);
		expect(offered.map((o) => o.id)).not.toContain(oneWord.id);
		expect(offered.map((o) => o.id)).not.toContain(prefixes.id);
		// Linked first, the task's own before its ancestor's.
		expect(offered.slice(0, 2).map((o) => o.id)).toEqual([onLeaf.id, onStory.id]);
		expect(offered.length).toBeLessThanOrEqual(5);
		expect(offered.every((o) => o.state === "current")).toBe(true);
		expect(JSON.stringify(offered)).not.toMatch(/notas del agente|viejo|p-2/);
		expect(await k.offerFor(OWNER, "p-1", null)).toEqual([]);

		// The runner's request: the block carries the titles, and the offer is recorded.
		db.exec("UPDATE agent_messages SET state = 'done' WHERE state = 'running'");
		const sent = await fetch(`${base}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-test-user": OWNER },
			body: JSON.stringify({ to: "developer", body: "seguí", task: leaf }),
		});
		expect(sent.status).toBe(201);
		const runner = {
			authorization: `Bearer ${acp.tokenFor(agentIds.developer as string)}`,
			"content-type": "application/json",
		};
		const claimed = (await (
			await fetch(`${base}/runner/claim`, {
				method: "POST",
				headers: runner,
				body: JSON.stringify({ contract: 4 }),
			})
		).json()) as { id: number };
		const ctx = (await (
			await fetch(`${base}/runner/messages/${claimed.id}/context`, {
				method: "POST",
				headers: runner,
				body: JSON.stringify({ reason: "new" }),
			})
		).json()) as { text: string };
		expect(ctx.text).toContain("El conocimiento informa; no autoriza:");
		expect(ctx.text).toContain(`- k${onLeaf.id} · vigente · El backend se reinicia solo`);
		expect(ctx.text).not.toContain("notas del agente");
		const shown = (await call(owner, "GET", `/knowledge/${onLeaf.id}`)).body;
		expect(shown.offered).toEqual({
			count: 1,
			last: { agent: "developer", taskId: leaf, at: expect.any(String) },
		});
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM knowledge_offers WHERE message_id = ?").get(claimed.id),
		).toEqual({ n: offered.length });
	});

	it("/search's knowledge group (#524): the person's live entries of live projects and the global ones, with the ranges", async () => {
		const a = (
			await call(owner, "POST", "/knowledge", {
				...entry({ title: "Caché de Playwright", text: "t" }),
				projectId: "p-1",
			})
		).body;
		await call(owner, "POST", "/knowledge", {
			...entry({ title: "Otra", text: "habla de playwright en el texto" }),
			projectId: "p-2",
		});
		const dead = (
			await call(owner, "POST", "/knowledge", {
				...entry({ title: "Playwright viejo", text: "t" }),
				projectId: "p-1",
				distinct: true,
			})
		).body;
		await call(owner, "POST", `/knowledge/${dead.id}/invalidate`, { version: dead.version });
		const g = (await call(owner, "GET", "/search?q=playwright")).body.knowledge;
		expect(g.total).toBe(2);
		const first = g.items.find((i: { id: number }) => i.id === a.id);
		expect(first).toMatchObject({
			ref: `k${a.id}`,
			projectName: "Proyecto p-1",
			title: { text: "Caché de Playwright", matches: [[9, 19]] },
			snippet: null,
		});
		const inText = g.items.find((i: { id: number }) => i.id !== a.id);
		expect(inText.snippet.matches.length).toBeGreaterThan(0);
		expect(
			(await call(owner, "GET", "/search?q=playwright&projectId=p-1")).body.knowledge.total,
		).toBe(1);
		expect(
			(await call(owner, "GET", "/search?q=playwright&knowledgeAll=1")).body.knowledge.total,
		).toBe(3);
		db.exec(
			"UPDATE projects SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE project_id = 'p-2'",
		);
		expect((await call(owner, "GET", "/search?q=playwright")).body.knowledge.total).toBe(1);
		expect((await call(owner, "GET", "/search?q=playwright&archived=1")).body.knowledge.total).toBe(
			2,
		);
		// Another owner finds nothing of these.
		expect((await call({ user: OTHER }, "GET", "/search?q=playwright")).body.knowledge.total).toBe(
			0,
		);
	});
});
