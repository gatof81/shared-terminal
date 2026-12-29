/**
 * acp/search.sqlite.test.ts — Release 3 (#147, design #141 search.md) on the
 * real database module and the real router: the v40 search index kept in
 * step with `agent_messages` by its triggers (checked against the content
 * table by FTS5's integrity-check after an edit, a settle and a topic's
 * deletion), the grouped search and its scope (owner, project, archived),
 * ranges on the ORIGINAL text, the topic's search bar, saved messages (a
 * deleted one stays), pinned topics and a topic's page around a message.
 */

import { randomUUID } from "node:crypto";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { messageSearchIndexOk } from "../dbSnapshot.js";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { foldedMatches, ftsQuery, snippetOf } from "./searchText.js";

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
const SID = {
	dev: "22222222-2222-4222-8222-222222222222",
	qa: "33333333-3333-4333-8333-333333333333",
	alien: "44444444-4444-4444-8444-444444444444",
};

let testDb: TestDb;
let db: DatabaseSyncT;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
const agentIds: Record<string, string> = {};
const events: Array<{ owner: string; ev: { type: string } & Record<string, unknown> }> = [];

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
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
		["dev", SID.dev, OWNER, "p-1"],
		["qa", SID.qa, OWNER, "p-2"],
		["ajeno", SID.alien, OTHER, "p-x"],
	] as const) {
		const a = await acp.create(sid, owner, name, { projectId });
		agentIds[name] = a.agent_id;
	}
	acp.onEvent((owner, ev) => events.push({ owner, ev: ev as never }));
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

beforeEach(() => {
	events.length = 0;
});

async function call(
	method: string,
	path: string,
	body?: unknown,
	who: { user?: string; token?: string } = { user: OWNER },
): Promise<{ status: number; body: any }> {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (who.user) headers["x-test-user"] = who.user;
	if (who.token) headers.authorization = `Bearer ${who.token}`;
	const r = await fetch(`${base}${path}`, {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await r.text();
	return { status: r.status, body: text ? JSON.parse(text) : null };
}

async function topic(projectId: string, title: string, owner = OWNER): Promise<string> {
	const r = await call(
		"POST",
		"/conversations",
		{ projectId, title, clientRequestId: randomUUID() },
		{ user: owner },
	);
	expect(r.status).toBe(201);
	return r.body.id;
}

/** A person's message in a topic, through the real route. */
async function post(to: string, conversationId: string, body: string, owner = OWNER) {
	const r = await call("POST", "/messages", { to, body, conversationId }, { user: owner });
	expect(r.status).toBe(201);
	return (Array.isArray(r.body) ? r.body[0] : r.body).id as number;
}

/** A row written straight into the table: the triggers are what is under test. */
function row(
	owner: string,
	body: string,
	opts: { conv?: string; project?: string; result?: string } = {},
) {
	return Number(
		db
			.prepare(
				`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id, result_text)
				 VALUES (?, 'owner', 'dev', 'request', ?, 'done', ?, ?, ?)`,
			)
			.run(owner, body, opts.project ?? null, opts.conv ?? null, opts.result ?? null)
			.lastInsertRowid,
	);
}

const indexOk = () => messageSearchIndexOk(db);
const search = (qs: string, owner = OWNER) =>
	call("GET", `/search?${qs}`, undefined, { user: owner });
type Hit = { id: number | string; snippet?: Snip; title?: Snip; name?: Snip };
type Snip = { text: string; matches: Array<[number, number]> };
/** The messages group's ids of a first answer, or of a group page. */
const ids = (r: { body: { messages?: { items: Hit[] }; items?: Hit[] } }) =>
	(r.body.messages ?? r.body).items?.map((h) => h.id) ?? [];
/** What each range of a snippet covers. */
const bold = (s: Snip) => s.matches.map(([a, b]) => s.text.slice(a, b));

function task(projectId: string, title: string, owner = OWNER) {
	return Number(
		db
			.prepare(
				"INSERT INTO tasks (owner_user_id, project_id, title, created_by, updated_by) VALUES (?, ?, ?, 'owner', 'owner')",
			)
			.run(owner, projectId, title).lastInsertRowid,
	);
}
function file(projectId: string | null, name: string, owner = OWNER) {
	return Number(
		db
			.prepare(
				"INSERT INTO shared_files (owner_user_id, project_id, name, mime, size, sha256) VALUES (?, ?, ?, 'text/markdown', 10, ?)",
			)
			.run(owner, projectId, name, "a".repeat(64)).lastInsertRowid,
	);
}

describe("the person's text: never FTS5 syntax; folded matches land on the original", () => {
	it("ftsQuery quotes every term, doubles quotes, every term a prefix", () => {
		expect(ftsQuery("hola mundo")).toBe('"hola"* "mundo"*');
		expect(ftsQuery('a "b" OR NOT c*')).toBe('"a"* """b"""* "OR"* "NOT"* "c*"*');
		expect(ftsQuery("body:secreto NEAR(a b)")).toBe('"body:secreto"* "NEAR(a"* "b)"*');
		expect(ftsQuery("-- hola ...")).toBe('"hola"*');
		expect(ftsQuery("  -- ** ")).toBeNull();
	});
	it("every shape it produces is valid MATCH input", () => {
		for (const q of ['"x', 'a"b', "(((", "body:", "^a", "a AND", "NEAR(", "ñandú*", "x"]) {
			const m = ftsQuery(`${q} palabra`);
			expect(() =>
				db.prepare("SELECT rowid FROM agent_messages_fts WHERE agent_messages_fts MATCH ?").all(m),
			).not.toThrow();
		}
	});
	it("foldedMatches: ranges of the original text, whole characters, every occurrence; null when a term is missing", () => {
		const t = "La canción quedó bien; falta la Grabación final.";
		const s = (m: Array<[number, number]> | null) => m?.map(([a, b]) => t.slice(a, b));
		expect(s(foldedMatches(t, ["grabacion"]))).toEqual(["Grabación"]);
		expect(s(foldedMatches(t, ["GRABAC", "cancion"]))).toEqual(["canción", "Grabac"]);
		expect(s(foldedMatches(t, ["a"]))?.length).toBeGreaterThan(5);
		expect(foldedMatches(t, ["grabacion", "nada"])).toBeNull();
		// Decomposed input (a combining accent): the mark stays inside the range.
		const nfd = "Grabación lista";
		const m = foldedMatches(nfd, ["grabacion"]);
		expect(m?.map(([a, b]) => nfd.slice(a, b))).toEqual(["Grabación"]);
		// A character that grows when folded ("İ" → "i̇" → "i").
		const tr = "İstanbul";
		expect(foldedMatches(tr, ["istanbul"])?.map(([a, b]) => tr.slice(a, b))).toEqual([tr]);
	});
	it("snippetOf: the marks become ranges; unbalanced marks give the text and none", () => {
		expect(snippetOf("a bc d")).toEqual({ text: "a bc d", matches: [[2, 4]] });
		expect(snippetOf("a bc d")).toEqual({ text: "a bc d", matches: [] });
		expect(snippetOf("a bc d")).toEqual({ text: "a bc d", matches: [] });
	});
});

describe("the index follows agent_messages (v40 triggers)", () => {
	it("v40 built the index and it matches the table", () => {
		expect(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 40").get()).toBeTruthy();
		expect(indexOk()).toBe(true);
	});

	it("an edit of a pending message, a settle and a topic's deletion leave it matching (integrity-check rank 1)", async () => {
		const conv = await topic("p-1", "Índice");
		const id = await post("dev", conv, "texto original zanahoria");
		expect(ids(await search("q=zanahoria"))).toEqual([id]);

		const e = await call("POST", `/messages/${id}/edit`, { body: "texto corregido berenjena" });
		expect(e.status).toBe(200);
		expect(indexOk()).toBe(true);
		expect(ids(await search("q=zanahoria"))).toEqual([]);
		expect(ids(await search("q=berenjena"))).toEqual([id]);

		const runner = acp.tokenFor(agentIds.dev as string);
		const claim = await call("POST", "/runner/claim", { contract: 4 }, { token: runner });
		expect(claim.body.id).toBe(id);
		const done = await call(
			"POST",
			`/runner/messages/${id}/result`,
			{ state: "done", text: "Listo: la remolacha quedó lista.", attempt: 1 },
			{ token: runner },
		);
		expect(done.status).toBe(200);
		expect(indexOk()).toBe(true);
		const hit = await search("q=remolacha");
		expect(ids(hit)).toEqual([id]);
		const item = hit.body.messages.items[0];
		expect(item).toMatchObject({ in: "result", conversationId: conv, projectId: "p-1" });
		expect(bold(item.snippet)).toEqual(["remolacha"]);

		expect((await call("POST", `/conversations/${conv}/archive`)).status).toBe(200);
		expect((await call("DELETE", `/conversations/${conv}`)).status).toBe(204);
		expect(db.prepare("SELECT 1 FROM agent_messages WHERE id = ?").get(id)).toBeUndefined();
		expect(indexOk()).toBe(true);
		expect(ids(await search("q=berenjena&archived=1"))).toEqual([]);
	});

	it("a change the index missed IS detected (the check is not vacuous)", () => {
		const id = row(OWNER, "palabra intacta");
		db.exec("DROP TRIGGER trg_agent_messages_fts_update");
		try {
			db.prepare("UPDATE agent_messages SET body = 'otra cosa' WHERE id = ?").run(id);
			expect(indexOk()).toBe(false);
			db.exec("INSERT INTO agent_messages_fts (agent_messages_fts) VALUES ('rebuild')");
			expect(indexOk()).toBe(true);
		} finally {
			db.exec(`CREATE TRIGGER trg_agent_messages_fts_update AFTER UPDATE OF body, result_text ON agent_messages
				WHEN OLD.body IS NOT NEW.body OR OLD.result_text IS NOT NEW.result_text
				BEGIN
					INSERT INTO agent_messages_fts (agent_messages_fts, rowid, body, result_text)
					VALUES ('delete', OLD.id, OLD.body, OLD.result_text);
					INSERT INTO agent_messages_fts (rowid, body, result_text) VALUES (NEW.id, NEW.body, NEW.result_text);
				END`);
		}
	});

	it("a state change does not touch the index", () => {
		const id = row(OWNER, "estado quieto");
		const before = db.prepare("SELECT COUNT(*) AS n FROM agent_messages_fts_data").get();
		db.prepare("UPDATE agent_messages SET state = 'failed', note = 'x' WHERE id = ?").run(id);
		expect(db.prepare("SELECT COUNT(*) AS n FROM agent_messages_fts_data").get()).toEqual(before);
		expect(indexOk()).toBe(true);
	});
});

describe("GET /search: groups, scope, ranges", () => {
	it("a refusal carries its detail to the answer (#1513)", async () => {
		const { AcpSearch, SearchError } = await import("./search.js");
		const spy = vi
			.spyOn(AcpSearch.prototype, "searchAll")
			.mockRejectedValueOnce(new SearchError(409, "probe", { limit: 7 }));
		try {
			expect(await call("GET", "/search?q=hola")).toEqual({
				status: 409,
				body: { error: "probe", limit: 7 },
			});
		} finally {
			spy.mockRestore();
		}
	});
	let c1: string;
	let c2: string;
	beforeAll(async () => {
		c1 = await topic("p-1", "Grabación del episodio");
		c2 = await topic("p-2", "Dos");
	});

	it("five groups in their order (#524: knowledge after tasks), each {items, total, next}; matches folded, ranges on the original", async () => {
		const t = task("p-1", "Revisar la grabación");
		const f = file("p-1", "grabacion-final.md");
		const m = row(OWNER, "La canción quedó bien; falta la Grabación final.", {
			project: "p-1",
			conv: c1,
		});
		const r = await search("q=GRABACION");
		expect(Object.keys(r.body)).toEqual(["topics", "tasks", "knowledge", "messages", "files"]);
		const topicHit = r.body.topics.items.find((x: Hit) => x.id === c1);
		expect(bold(topicHit.title)).toEqual(["Grabación"]);
		expect(topicHit).toMatchObject({
			projectId: "p-1",
			projectName: "Proyecto p-1",
			archived: false,
		});
		const taskHit = r.body.tasks.items.find((x: Hit) => x.id === t);
		expect(taskHit.title.text).toBe(`#${t} Revisar la grabación`);
		expect(bold(taskHit.title)).toEqual(["grabación"]);
		expect(taskHit).toMatchObject({ status: "todo", blocked: false });
		expect(bold(r.body.files.items.find((x: Hit) => x.id === f).name)).toEqual(["grabacion"]);
		const msg = r.body.messages.items.find((x: Hit) => x.id === m);
		// The mark covers the stored word — tilde, capital — and not the
		// accented word earlier on the line.
		expect(msg.snippet.text).toBe("La canción quedó bien; falta la Grabación final.");
		expect(bold(msg.snippet)).toEqual(["Grabación"]);
		// A task found by its id.
		expect((await search(`q=%23${t}`)).body.tasks.items.map((x: Hit) => x.id)).toEqual([t]);
	});

	it("an answer between agents is found once: on its request, never on the reply row that repeats it", async () => {
		const req = Number(
			db
				.prepare(
					`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, conversation_id)
					 VALUES (?, 'dev', 'qa', 'request', 'consulta sobre el pepino', 'running', 'p-1', ?)`,
				)
				.run(OWNER, c1).lastInsertRowid,
		);
		db.prepare(
			"UPDATE agent_messages SET state = 'done', result_text = 'el pepino está listo' WHERE id = ?",
		).run(req);
		const reply = db
			.prepare("SELECT id FROM agent_messages WHERE reply_to = ? AND kind = 'reply'")
			.get(req) as { id: number } | undefined;
		expect(reply).toBeDefined();
		// Delivered: out of dev's queue (later cases claim dev's next message).
		db.prepare("UPDATE agent_messages SET state = 'done' WHERE id = ?").run(reply?.id);
		const r = await search("q=pepino%20listo");
		expect(ids(r)).toEqual([req]);
		expect(r.body.messages.items[0]).toMatchObject({ in: "result", from: "dev", to: "qa" });
		expect(r.body.messages.total).toBe(1);
		expect((await call("GET", `/conversations/${c1}/search?q=pepino`)).body.ids).toEqual([req]);
	});

	it("only the owner's, whatever the index holds; a foreign project is a 404", async () => {
		const mine = row(OWNER, "clave compartida murciélago", { project: "p-1", conv: c1 });
		row(OTHER, "clave compartida murciélago");
		const theirsTask = task("p-x", "murciélago ajeno", OTHER);
		const r = await search("q=murcielago");
		expect(ids(r)).toEqual([mine]);
		expect(r.body.tasks.items).toEqual([]);
		expect((await search("q=murcielago", OTHER)).body.tasks.items[0].id).toBe(theirsTask);
		expect((await search("q=murcielago&projectId=p-x")).status).toBe(404);
	});

	it("project and archived scope: Archive, archived topics and projects only with archived=1; direct ones only with every project", async () => {
		const live = row(OWNER, "ámbito vivo", { project: "p-2", conv: c2 });
		const archiveMsg = row(OWNER, "ámbito del archivo", { project: "p-2" });
		const direct = row(OWNER, "ámbito directo");
		const old = await topic("p-2", "Ámbito viejo");
		const inOld = row(OWNER, "ámbito archivado", { project: "p-2", conv: old });
		expect((await call("POST", `/conversations/${old}/archive`)).status).toBe(200);

		expect(ids(await search("q=ambito"))).toEqual([direct, live]);
		expect((await search("q=ambito")).body.topics.items).toEqual([]);
		expect(ids(await search("q=ambito&projectId=p-2"))).toEqual([live]);
		const all = await search("q=ambito&archived=1");
		expect(ids(all)).toEqual([inOld, direct, archiveMsg, live]);
		const flag = Object.fromEntries(
			all.body.messages.items.map((x: { id: number; archived: boolean }) => [x.id, x.archived]),
		);
		expect(flag).toEqual({ [inOld]: true, [direct]: false, [archiveMsg]: true, [live]: false });
		expect(all.body.topics.items.map((x: Hit) => x.id)).toEqual([old]);
		expect(all.body.topics.items[0].archived).toBe(true);

		// An archived project: its tasks and files leave the default scope.
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, archived_at) VALUES ('p-old', ?, 'Viejo', 'c-p-old', 'h', '2026-01-01T00:00:00.000Z')",
		).run(OWNER);
		const oldTask = task("p-old", "ámbito de un proyecto archivado");
		const oldFile = file("p-old", "ambito-viejo.txt");
		const directFile = file(null, "ambito-directo.txt");
		const d = await search("q=ambito");
		expect(d.body.tasks.items).toEqual([]);
		expect(d.body.files.items.map((x: Hit) => x.id)).toEqual([directFile]);
		const a = await search("q=ambito&archived=1");
		expect(a.body.tasks.items.map((x: Hit) => x.id)).toEqual([oldTask]);
		expect(a.body.files.items.map((x: Hit) => x.id)).toEqual([directFile, oldFile]);
		expect((await search("q=ambito&projectId=p-2")).body.files.items).toEqual([]);
	});

	it("totals and «Ver N más»: each group from its own cursor, newest first", async () => {
		const made = Array.from({ length: 12 }, (_, i) => row(OWNER, `paginado ${i}`));
		const tasks = Array.from({ length: 7 }, (_, i) => task("p-1", `paginado ${i}`));
		const first = await search("q=paginado");
		expect(first.body.messages).toMatchObject({ total: 12, totalCapped: false });
		expect(ids(first)).toEqual(made.slice(7).reverse());
		expect(first.body.tasks.total).toBe(7);
		expect(first.body.tasks.items).toHaveLength(3);
		const more = await search(
			`q=paginado&type=messages&cursor=${first.body.messages.next}&limit=10`,
		);
		expect(more.body.items.map((x: Hit) => x.id)).toEqual(made.slice(0, 7).reverse());
		expect(more.body.next).toBeNull();
		const moreTasks = await search(`q=paginado&type=tasks&cursor=${first.body.tasks.next}&limit=3`);
		expect(moreTasks.body).toMatchObject({ total: 7, next: "6" });
		expect(moreTasks.body.items).toHaveLength(3);
		// Same updated_at: the newer id first.
		const all = [...first.body.tasks.items, ...moreTasks.body.items].map((x: Hit) => x.id);
		expect(all).toEqual(tasks.slice().reverse().slice(0, 6));
	});

	it("refuses bad input; an agent's credential is not the owner", async () => {
		expect((await search("q=a")).status).toBe(400);
		expect((await search("")).status).toBe(400);
		expect((await search("q=--%20**")).status).toBe(400);
		expect((await search(`q=${"x".repeat(201)}`)).status).toBe(400);
		expect((await search("q=hola&archived=si")).status).toBe(400);
		expect((await search("q=hola&type=otros&cursor=1")).status).toBe(400);
		expect((await search("q=hola&type=messages")).status).toBe(400);
		expect((await search("q=hola&type=messages&cursor=0")).status).toBe(400);
		expect((await search("q=hola&type=tasks&cursor=x")).status).toBe(400);
		expect((await search("q=hola&type=tasks&cursor=0&limit=51")).status).toBe(400);
		const token = acp.tokenFor(agentIds.dev as string, "c:");
		expect((await call("GET", "/search?q=hola", undefined, { token })).status).toBe(403);
	});
});

describe("the topic's search bar: GET /conversations/:id/search", () => {
	it("the ids that match, oldest first, with the total; another owner's topic is a 404", async () => {
		const c = await topic("p-1", "Barra");
		const a = row(OWNER, "shards uno", { project: "p-1", conv: c });
		row(OWNER, "nada que ver", { project: "p-1", conv: c });
		const b = row(OWNER, "más shards", { project: "p-1", conv: c });
		row(OWNER, "shards de otro tema", { project: "p-1", conv: await topic("p-1", "Otro") });
		const r = await call("GET", `/conversations/${c}/search?q=shards`);
		expect(r.body).toEqual({ ids: [a, b], total: 2, truncated: false });
		const foreign = await topic("p-x", "Ajeno", OTHER);
		expect((await call("GET", `/conversations/${foreign}/search?q=shards`)).status).toBe(404);
		expect((await call("GET", `/conversations/${c}/search?q=s`)).status).toBe(400);
	});
});

describe("saved messages", () => {
	let c: string;
	beforeAll(async () => {
		c = await topic("p-1", "Guardados");
	});

	it("save: idempotent, newest first, by project; the feed says which; events go out", async () => {
		const a = row(OWNER, "guardado uno", { project: "p-1", conv: c });
		const b = row(OWNER, "guardado dos", { project: "p-2" });
		expect((await call("PUT", `/messages/${a}/saved`)).status).toBe(201);
		expect((await call("PUT", `/messages/${a}/saved`)).status).toBe(200);
		expect((await call("PUT", `/messages/${b}/saved`)).status).toBe(201);
		const list = await call("GET", "/saved");
		expect(list.body.items.map((i: { messageId: number }) => i.messageId).slice(0, 2)).toEqual([
			b,
			a,
		]);
		expect(list.body.items.find((i: { messageId: number }) => i.messageId === a)).toMatchObject({
			conversationId: c,
			conversationTitle: "Guardados",
			projectId: "p-1",
			exists: true,
			excerpt: "guardado uno",
		});
		const p1 = await call("GET", "/saved?projectId=p-1");
		expect(p1.body.items.map((i: { messageId: number }) => i.messageId)).toContain(a);
		expect(p1.body.items.map((i: { messageId: number }) => i.messageId)).not.toContain(b);
		expect((await call("GET", "/saved?projectId=p-x")).status).toBe(404);
		expect((await call("GET", `/conversations/${c}/feed`)).body.saved).toContain(a);
		expect(events.filter((e) => e.ev.type === "saved")).toHaveLength(2);
		expect((await call("DELETE", `/messages/${a}/saved`)).status).toBe(204);
		expect((await call("DELETE", `/messages/${a}/saved`)).status).toBe(204);
		expect(events.filter((e) => e.ev.type === "saved").at(-1)?.ev).toMatchObject({
			messageId: a,
			saved: false,
		});
	});

	it("pages by `next`, ties broken by message id", async () => {
		const made = Array.from({ length: 5 }, (_, i) => row(OWNER, `página ${i}`, { project: "p-2" }));
		const at = "2026-03-01T00:00:00.000Z";
		for (const id of made)
			db.prepare(
				"INSERT INTO saved_messages (owner_user_id, message_id, project_id, created_at) VALUES (?, ?, 'p-2', ?)",
			).run(OWNER, id, at);
		const seen: number[] = [];
		let next: string | null = null;
		do {
			const r = await call(
				"GET",
				`/saved?projectId=p-2${next ? `&before=${encodeURIComponent(next)}` : ""}`,
			);
			seen.push(...r.body.items.map((i: { messageId: number }) => i.messageId));
			next = r.body.next;
		} while (next);
		expect(seen.filter((id) => made.includes(id))).toEqual(made.slice().reverse());
		expect((await call("GET", "/saved?before=nope")).status).toBe(400);
	});

	it("a message deleted for good stays saved, as «ya no existe», until removed", async () => {
		const c2 = await topic("p-1", "Se va");
		const id = row(OWNER, "efímero", { project: "p-1", conv: c2 });
		await call("PUT", `/messages/${id}/saved`);
		await call("POST", `/conversations/${c2}/archive`);
		expect((await call("DELETE", `/conversations/${c2}`)).status).toBe(204);
		const gone = (await call("GET", "/saved?projectId=p-1")).body.items.find(
			(i: { messageId: number }) => i.messageId === id,
		);
		expect(gone).toMatchObject({ exists: false, projectId: "p-1", excerpt: null });
		expect((await call("DELETE", `/messages/${id}/saved`)).status).toBe(204);
		expect(indexOk()).toBe(true);
	});

	it("another owner's message (or none) is a 404; an agent cannot save", async () => {
		const theirs = row(OTHER, "ajeno");
		expect((await call("PUT", `/messages/${theirs}/saved`)).status).toBe(404);
		expect((await call("PUT", "/messages/999999/saved")).status).toBe(404);
		expect((await call("PUT", "/messages/x/saved")).status).toBe(400);
		const token = acp.tokenFor(agentIds.dev as string, "c:");
		const mine = row(OWNER, "mío");
		expect((await call("PUT", `/messages/${mine}/saved`, undefined, { token })).status).toBe(403);
	});
});

describe("pinned topics", () => {
	it("pin keeps its first time; archiving unpins (also a project's archive); an archived topic cannot be pinned", async () => {
		const a = await topic("p-2", "Fijo A");
		const b = await topic("p-2", "Fijo B");
		const pa = await call("POST", `/conversations/${a}/pin`);
		expect(pa.status).toBe(200);
		expect(pa.body.pinnedAt).toMatch(/Z$/);
		expect((await call("POST", `/conversations/${a}/pin`)).body.pinnedAt).toBe(pa.body.pinnedAt);
		await call("POST", `/conversations/${b}/pin`);
		const list = (await call("GET", "/projects/p-2/conversations")).body as Array<{
			id: string;
			pinnedAt: string | null;
		}>;
		expect(
			list
				.filter((x) => x.pinnedAt)
				.map((x) => x.id)
				.sort(),
		).toEqual([a, b].sort());
		expect(events.some((e) => e.ev.type === "conversation")).toBe(true);

		expect((await call("POST", `/conversations/${b}/unpin`)).body.pinnedAt).toBeNull();
		await call("POST", `/conversations/${a}/archive`);
		const row = db.prepare("SELECT pinned_at FROM conversations WHERE id = ?").get(a);
		expect(row).toEqual({ pinned_at: null });
		expect((await call("POST", `/conversations/${a}/pin`)).body.error).toBe(
			"conversation-archived",
		);

		// A project's archive archives its topics (v36), which unpins them.
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p-pin', ?, 'Pin', 'c-p-pin', 'h')",
		).run(OWNER);
		const c = await topic("p-pin", "Fijo C");
		await call("POST", `/conversations/${c}/pin`);
		db.prepare(
			"UPDATE projects SET archived_at = '2026-02-01T00:00:00.000Z' WHERE project_id = 'p-pin'",
		).run();
		expect(db.prepare("SELECT pinned_at FROM conversations WHERE id = ?").get(c)).toEqual({
			pinned_at: null,
		});
		expect((await call("POST", "/conversations/nope/pin")).status).toBe(404);
	});
});

describe("a topic's page around a message (a link to it)", () => {
	it("around: the message and its neighbours, with whether more lie beyond; after: what follows", async () => {
		const c = await topic("p-1", "Largo");
		const made = Array.from({ length: 250 }, (_, i) =>
			row(OWNER, `m${i}`, { project: "p-1", conv: c }),
		);
		const at = made[120] as number;
		const page = await call("GET", `/conversations/${c}/feed?around=${at}`);
		const got = page.body.messages.map((m: { id: number }) => m.id);
		expect(got).toEqual(made.slice(71, 171));
		expect(page.body.page).toEqual({ older: true, newer: true });
		const next = await call("GET", `/conversations/${c}/feed?after=${got.at(-1)}`);
		expect(next.body.messages.map((m: { id: number }) => m.id)).toEqual(made.slice(171, 250));
		expect(next.body.page).toEqual({ older: false, newer: false });
		const end = await call("GET", `/conversations/${c}/feed?around=${made.at(-1)}`);
		expect(end.body.messages.map((m: { id: number }) => m.id)).toEqual(made.slice(200));
		expect(end.body.page).toEqual({ older: true, newer: false });
		const start = await call("GET", `/conversations/${c}/feed?around=${made[0]}`);
		expect(start.body.page).toEqual({ older: false, newer: true });
		expect((await call("GET", `/conversations/${c}/feed`)).body.page).toBeUndefined();
		expect((await call("GET", `/conversations/${c}/feed?around=${at}&before=${at}`)).status).toBe(
			400,
		);
		expect((await call("GET", `/conversations/${c}/feed?around=x`)).status).toBe(400);
	});
});

describe("a damaged index never stops the backend (#147 review)", () => {
	const died: boolean[] = [];
	beforeAll(async () => {
		(await import("../db.js")).__setDieForTests((stuck) => died.push(stuck));
	});

	it("out of step (content changed and rows deleted behind it): search, settle and delete through dbQuery all answer", async () => {
		const conv = await topic("p-1", "Desfase");
		const stale = row(OWNER, "nabo viejo", { project: "p-1", conv });
		const gone = row(OWNER, "nabo borrado", { project: "p-1", conv });
		const id = await post("dev", conv, "nabo para resolver");
		// Behind the index's back: the triggers dropped, the rows changed.
		db.exec("DROP TRIGGER trg_agent_messages_fts_update");
		db.exec("DROP TRIGGER trg_agent_messages_fts_delete");
		db.prepare("UPDATE agent_messages SET body = 'otra cosa' WHERE id = ?").run(stale);
		db.prepare("DELETE FROM agent_messages WHERE id = ?").run(gone);
		const { MESSAGE_SEARCH_DDL } = await import("../db.js");
		for (const sql of MESSAGE_SEARCH_DDL.filter((q) =>
			/^\s*CREATE TRIGGER IF NOT EXISTS trg_agent_messages_fts_(update|delete)/.test(q),
		))
			db.exec(sql);
		expect(indexOk()).toBe(false);

		// A search: answers; a deleted row is never returned (the PK join).
		const r = await search("q=nabo");
		expect(r.status).toBe(200);
		expect(ids(r)).not.toContain(gone);
		// The settle (the update trigger 'delete's values the index never had).
		const runner = acp.tokenFor(agentIds.dev as string);
		expect((await call("POST", "/runner/claim", { contract: 4 }, { token: runner })).body.id).toBe(
			id,
		);
		const done = await call(
			"POST",
			`/runner/messages/${id}/result`,
			{ state: "done", text: "resuelto", attempt: 1 },
			{ token: runner },
		);
		expect(done.status).toBe(200);
		// The delete of the out-of-step row, through the real route.
		expect((await call("POST", `/conversations/${conv}/archive`)).status).toBe(200);
		expect((await call("DELETE", `/conversations/${conv}`)).status).toBe(204);
		expect(died).toEqual([]);

		// The operator's tool sees it through dbQuery — not fatal — and repairs it.
		const { searchIndexState, rebuildSearchIndex } = await import("../searchIndex.js");
		expect(await searchIndexState()).toBe("out-of-step");
		expect(died).toEqual([]);
		await rebuildSearchIndex();
		expect(await searchIndexState()).toBe("ok");
		expect(indexOk()).toBe(true);
	});

	it("structurally corrupt (SQLITE_CORRUPT_VTAB): the search fails as not applied, the backend goes on, 'rebuild' repairs it", async () => {
		for (let i = 0; i < 400; i++)
			row(OWNER, `rábano número ${i} con texto de relleno para llenar páginas`);
		const blocks = db
			.prepare("SELECT id FROM agent_messages_fts_data WHERE id > 10 AND length(block) > 1000")
			.all() as Array<{ id: number }>;
		expect(blocks.length).toBeGreaterThan(0);
		db.prepare(
			"UPDATE agent_messages_fts_data SET block = randomblob(length(block)) WHERE id > 10",
		).run();

		const r = await search("q=rabano");
		expect(r.status).toBe(500);
		expect(died).toEqual([]);
		// The database still works: another read, and a write.
		expect((await call("GET", "/saved")).status).toBe(200);
		const conv = await topic("p-1", "Después del daño");
		expect(conv).toMatch(/-/);
		expect(died).toEqual([]);

		db.exec("INSERT INTO agent_messages_fts (agent_messages_fts) VALUES ('rebuild')");
		expect(indexOk()).toBe(true);
		const fixed = await search("q=rabano");
		expect(fixed.status).toBe(200);
		expect(fixed.body.messages.total).toBe(400);
	});
});

describe("the JS-filtered groups read at most GROUP_SCAN_MAX rows (last: it adds 5,001 tasks)", () => {
	it("past the cap the oldest are not searched and the group says scanCapped", async () => {
		const { GROUP_SCAN_MAX } = await import("./search.js");
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p-cap', ?, 'Tope', 'c-p-cap', 'h')",
		).run(OWNER);
		const ins = db.prepare(
			"INSERT INTO tasks (owner_user_id, project_id, title, created_by, updated_by, updated_at) VALUES (?, 'p-cap', ?, 'owner', 'owner', ?)",
		);
		db.exec("BEGIN");
		// The oldest one alone says "arcaico".
		ins.run(OWNER, "tope arcaico", "2020-01-01T00:00:00.000Z");
		for (let i = 0; i < GROUP_SCAN_MAX; i++)
			ins.run(OWNER, `tope ${i}`, `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`);
		db.exec("COMMIT");
		const old = await search("q=arcaico&projectId=p-cap");
		expect(old.body.tasks).toMatchObject({ items: [], total: 0, scanCapped: true });
		const common = await search("q=tope&projectId=p-cap");
		expect(common.body.tasks).toMatchObject({ total: GROUP_SCAN_MAX, scanCapped: true });
		expect((await search("q=tope&projectId=p-1")).body.tasks.scanCapped).toBe(false);
	});
});
