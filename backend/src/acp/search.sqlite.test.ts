/**
 * acp/search.sqlite.test.ts — Release 3 (#147) on the real database module
 * and the real router: the v40 search index kept in step with
 * `agent_messages` by its triggers (checked against the content table by
 * FTS5's integrity-check after an edit, a settle and a topic's deletion),
 * the owner scope of a search, what the person's text may do to MATCH, the
 * marks (saved, pinned with its cap) and a topic's page around a message.
 */

import { randomUUID } from "node:crypto";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { messageSearchIndexOk } from "../dbSnapshot.js";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { ftsQuery, HIT_CLOSE, HIT_OPEN, PINS_PER_TOPIC } from "./search.js";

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
	app.use("/api/acp", buildAcpRouter(acp, new AcpWorks(acp.config, {} as never)));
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
const ids = (r: { body: { results: Array<{ id: number }> } }) => r.body.results.map((h) => h.id);

describe("ftsQuery: the person's text is never FTS5 syntax", () => {
	it("quotes every term, doubles quotes, makes the last one (≥ 2 chars) a prefix", () => {
		expect(ftsQuery("hola mundo")).toBe('"hola" "mundo"*');
		expect(ftsQuery('a "b" OR NOT c*')).toBe('"a" """b""" "OR" "NOT" "c*"*');
		expect(ftsQuery("deploy x")).toBe('"deploy" "x"');
		expect(ftsQuery("body:secreto NEAR(a b)")).toBe('"body:secreto" "NEAR(a" "b)"*');
	});
	it("drops pieces with no letter or digit; nothing left is no query", () => {
		expect(ftsQuery("-- hola ...")).toBe('"hola"*');
		expect(ftsQuery("  -- ** ")).toBeNull();
	});
	it("every shape it produces is valid MATCH input", () => {
		for (const q of ['"x', 'a"b', "(((", "body:", "^a", "a AND", "NEAR(", "ñandú*"]) {
			const m = ftsQuery(`${q} palabra`);
			expect(() =>
				db.prepare("SELECT rowid FROM agent_messages_fts WHERE agent_messages_fts MATCH ?").all(m),
			).not.toThrow();
		}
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

		// Edit while pending: the old words are gone, the new ones found.
		const e = await call("POST", `/messages/${id}/edit`, { body: "texto corregido berenjena" });
		expect(e.status).toBe(200);
		expect(indexOk()).toBe(true);
		expect(ids(await search("q=zanahoria"))).toEqual([]);
		expect(ids(await search("q=berenjena"))).toEqual([id]);

		// Claimed and settled: the agent's answer is searchable, and says so.
		const runner = acp.tokenFor(agentIds.dev as string);
		const claim = await call("POST", "/runner/claim", { contract: 2 }, { token: runner });
		expect(claim.body.id).toBe(id);
		const done = await call(
			"POST",
			`/runner/messages/${id}/result`,
			{ state: "done", text: "Listo: la remolacha quedó lista." },
			{ token: runner },
		);
		expect(done.status).toBe(200);
		expect(indexOk()).toBe(true);
		const hit = await search("q=remolacha");
		expect(ids(hit)).toEqual([id]);
		expect(hit.body.results[0]).toMatchObject({
			in: "result",
			conversationId: conv,
			projectId: "p-1",
		});
		expect(hit.body.results[0].snippet).toContain(`${HIT_OPEN}remolacha${HIT_CLOSE}`);

		// The topic deleted for good: its messages leave the index with it.
		expect((await call("POST", `/conversations/${conv}/archive`)).status).toBe(200);
		expect((await call("DELETE", `/conversations/${conv}`)).status).toBe(204);
		expect(db.prepare("SELECT 1 FROM agent_messages WHERE id = ?").get(id)).toBeUndefined();
		expect(indexOk()).toBe(true);
		expect(ids(await search("q=berenjena"))).toEqual([]);
	});

	it("a change the index missed IS detected (the check is not vacuous)", () => {
		const id = row(OWNER, "palabra intacta");
		db.exec("DROP TRIGGER trg_agent_messages_fts_update");
		try {
			db.prepare("UPDATE agent_messages SET body = 'otra cosa' WHERE id = ?").run(id);
			expect(indexOk()).toBe(false);
			// What 'rebuild' (the migration's step) makes of it.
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

describe("GET /search", () => {
	let c1: string;
	let c2: string;
	beforeAll(async () => {
		c1 = await topic("p-1", "Uno");
		c2 = await topic("p-2", "Dos");
	});

	it("only the owner's messages, whatever the index holds", async () => {
		const mine = row(OWNER, "clave compartida murciélago", { project: "p-1", conv: c1 });
		const theirs = row(OTHER, "clave compartida murciélago", { project: "p-x" });
		expect(ids(await search("q=murcielago"))).toEqual([mine]);
		expect(ids(await search("q=murcielago", OTHER))).toEqual([theirs]);
		// Another owner's project or topic is a 404, not an empty page.
		expect((await search("q=murcielago&projectId=p-x")).status).toBe(404);
		const foreign = await topic("p-x", "Ajeno", OTHER);
		expect((await search(`q=murcielago&conversationId=${foreign}`)).status).toBe(404);
	});

	it("by project and by topic; accents and case do not matter; the last term is a prefix", async () => {
		const a = row(OWNER, "Migración del índice", { project: "p-1", conv: c1 });
		const b = row(OWNER, "migracion pendiente", { project: "p-2", conv: c2 });
		const archive = row(OWNER, "migraciones viejas", { project: "p-1" });
		// Case and accents folded; "migracion" is also a prefix of "migraciones".
		expect(ids(await search("q=MIGRACION"))).toEqual([archive, b, a]);
		expect(ids(await search("q=migracion%20del"))).toEqual([a]);
		expect(ids(await search("q=migra"))).toEqual([archive, b, a]);
		expect(ids(await search("q=migra&projectId=p-1"))).toEqual([archive, a]);
		expect(ids(await search(`q=migra&conversationId=${c2}`))).toEqual([b]);
		const r = await search("q=indice migr");
		expect(ids(r)).toEqual([a]);
		expect(r.body.results[0]).toMatchObject({
			in: "body",
			conversationTitle: "Uno",
			archived: false,
			from: "owner",
			to: "dev",
		});
	});

	it("the snippet marks the ORIGINAL text: accents, case and the whole word of a prefix", async () => {
		const id = row(OWNER, "La canción quedó bien; falta la Grabación final del episodio.");
		for (const q of ["grabacion", "GRABAC", "grabación"]) {
			const r = await search(`q=${encodeURIComponent(q)}`);
			expect(ids(r)).toEqual([id]);
			// The marks surround the stored word exactly — tilde and capital kept —
			// and the earlier accented word on the same line is left alone.
			expect(r.body.results[0].snippet).toBe(
				`La canción quedó bien; falta la ${HIT_OPEN}Grabación${HIT_CLOSE} final del episodio.`,
			);
		}
		// Two terms: each one marked where it is.
		const two = await search("q=cancion%20grabacion");
		expect(two.body.results[0].snippet).toBe(
			`La ${HIT_OPEN}canción${HIT_CLOSE} quedó bien; falta la ${HIT_OPEN}Grabación${HIT_CLOSE} final del episodio.`,
		);
	});

	it("pages newest first by `before`", async () => {
		const made = Array.from({ length: 35 }, (_, i) => row(OWNER, `paginado número ${i}`));
		const first = await search("q=paginado");
		expect(ids(first)).toEqual(made.slice(5).reverse());
		expect(first.body.next).toBe(made[5]);
		const second = await search(`q=paginado&before=${first.body.next}`);
		expect(ids(second)).toEqual(made.slice(0, 5).reverse());
		expect(second.body.next).toBeNull();
	});

	it("an archived topic's messages are found, marked archived", async () => {
		const c = await topic("p-1", "Viejo");
		const id = row(OWNER, "archivado ornitorrinco", { project: "p-1", conv: c });
		expect((await call("POST", `/conversations/${c}/archive`)).status).toBe(200);
		const r = await search("q=ornitorrinco");
		expect(ids(r)).toEqual([id]);
		expect(r.body.results[0].archived).toBe(true);
	});

	it("refuses bad input; an agent's credential is not the owner", async () => {
		expect((await search("q=a")).status).toBe(400);
		expect((await search("")).status).toBe(400);
		expect((await search("q=--%20**")).status).toBe(400);
		expect((await search(`q=${"x".repeat(201)}`)).status).toBe(400);
		expect((await search("q=hola&before=abc")).status).toBe(400);
		const token = acp.tokenFor(agentIds.dev as string, "c:");
		expect((await call("GET", "/search?q=hola", undefined, { token })).status).toBe(403);
	});
});

describe("marks: saved and pinned", () => {
	let c: string;
	beforeAll(async () => {
		c = await topic("p-1", "Marcas");
	});

	it("save: idempotent, listed newest first, cleared; events go out", async () => {
		const a = row(OWNER, "guardado uno", { project: "p-1", conv: c });
		const b = row(OWNER, "guardado dos", { project: "p-1" });
		expect((await call("PUT", `/messages/${a}/marks/saved`)).status).toBe(201);
		expect((await call("PUT", `/messages/${a}/marks/saved`)).status).toBe(200);
		expect((await call("PUT", `/messages/${b}/marks/saved`)).status).toBe(201);
		const list = await call("GET", "/saved");
		expect(list.body.items.map((i: { messageId: number }) => i.messageId)).toEqual([b, a]);
		expect(list.body.items[1]).toMatchObject({
			kind: "saved",
			conversationId: c,
			conversationTitle: "Marcas",
			excerpt: "guardado uno",
		});
		expect(events.filter((e) => e.ev.type === "mark")).toHaveLength(2);
		expect((await call("DELETE", `/messages/${a}/marks/saved`)).status).toBe(204);
		expect((await call("DELETE", `/messages/${a}/marks/saved`)).status).toBe(204);
		expect(
			(await call("GET", "/saved")).body.items.map((i: { messageId: number }) => i.messageId),
		).toEqual([b]);
		expect(events.filter((e) => e.ev.type === "mark").at(-1)?.ev).toMatchObject({
			messageId: a,
			kind: "saved",
			marked: false,
		});
	});

	it("a message of another owner, or none, is a 404; an agent cannot mark", async () => {
		const theirs = row(OTHER, "ajeno");
		expect((await call("PUT", `/messages/${theirs}/marks/saved`)).status).toBe(404);
		expect((await call("PUT", "/messages/999999/marks/pinned")).status).toBe(404);
		expect((await call("PUT", `/messages/${theirs}/marks/other`)).status).toBe(400);
		const token = acp.tokenFor(agentIds.dev as string, "c:");
		const mine = row(OWNER, "mío");
		expect((await call("PUT", `/messages/${mine}/marks/saved`, undefined, { token })).status).toBe(
			403,
		);
	});

	it("pins: only in a topic, at most PINS_PER_TOPIC, in its feed with the page's marks", async () => {
		const loose = row(OWNER, "sin tema", { project: "p-1" });
		expect((await call("PUT", `/messages/${loose}/marks/pinned`)).body.error).toBe("not-in-topic");
		const many = Array.from({ length: PINS_PER_TOPIC + 1 }, (_, i) =>
			row(OWNER, `fijado ${i}`, { project: "p-1", conv: c }),
		);
		for (const id of many.slice(0, PINS_PER_TOPIC))
			expect((await call("PUT", `/messages/${id}/marks/pinned`)).status).toBe(201);
		const over = await call("PUT", `/messages/${many.at(-1)}/marks/pinned`);
		expect(over).toMatchObject({ status: 409, body: { error: "pin-limit" } });
		// Already pinned is not over the cap.
		expect((await call("PUT", `/messages/${many[0]}/marks/pinned`)).status).toBe(200);
		await call("PUT", `/messages/${many[0]}/marks/saved`);

		const pins = await call("GET", `/conversations/${c}/pins`);
		expect(pins.body.map((p: { messageId: number }) => p.messageId)).toEqual(
			many.slice(0, PINS_PER_TOPIC),
		);
		const feed = await call("GET", `/conversations/${c}/feed`);
		expect(feed.body.pins).toHaveLength(PINS_PER_TOPIC);
		expect(feed.body.marks[String(many[0])].sort()).toEqual(["pinned", "saved"]);
		expect(feed.body.marks[String(many.at(-1))]).toBeUndefined();
	});

	it("a message deleted for good takes its marks (cascade)", async () => {
		const c2 = await topic("p-1", "Se va");
		const id = row(OWNER, "efímero", { project: "p-1", conv: c2 });
		await call("PUT", `/messages/${id}/marks/pinned`);
		await call("PUT", `/messages/${id}/marks/saved`);
		await call("POST", `/conversations/${c2}/archive`);
		expect((await call("DELETE", `/conversations/${c2}`)).status).toBe(204);
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM message_marks WHERE message_id = ?").get(id),
		).toEqual({ n: 0 });
		expect(indexOk()).toBe(true);
	});
});

describe("a topic's page around a message (a link to it)", () => {
	it("around: the message and its neighbours; after: what follows; one page selector at a time", async () => {
		const c = await topic("p-1", "Largo");
		const made = Array.from({ length: 250 }, (_, i) =>
			row(OWNER, `m${i}`, { project: "p-1", conv: c }),
		);
		const at = made[120] as number;
		const page = await call("GET", `/conversations/${c}/feed?around=${at}`);
		const got = page.body.messages.map((m: { id: number }) => m.id);
		expect(got).toEqual(made.slice(71, 171));
		expect(got).toContain(at);
		const next = await call("GET", `/conversations/${c}/feed?after=${got.at(-1)}`);
		expect(next.body.messages.map((m: { id: number }) => m.id)).toEqual(made.slice(171, 250));
		// The newest end: around the last message is only older ones and it.
		const end = await call("GET", `/conversations/${c}/feed?around=${made.at(-1)}`);
		expect(end.body.messages.map((m: { id: number }) => m.id)).toEqual(made.slice(200));
		expect((await call("GET", `/conversations/${c}/feed?around=${at}&before=${at}`)).status).toBe(
			400,
		);
		expect((await call("GET", `/conversations/${c}/feed?around=x`)).status).toBe(400);
	});
});
