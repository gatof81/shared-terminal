/**
 * acp/shared.sqlite.test.ts — shared files (#894 R-C) on the real database
 * module and the real router: who may share and read, the quota at its edge,
 * the file-before-row order, the secret check, the collection, and the real
 * `st share` / `st shared get`.
 */

import { createHash } from "node:crypto";
import { existsSync, promises as fs, mkdtempSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
const OTHER = "u-other";
const SID = {
	dev: "22222222-2222-4222-8222-222222222222",
	qa: "33333333-3333-4333-8333-333333333333",
	ext: "55555555-5555-4555-8555-555555555555",
	solo: "66666666-6666-4666-8666-666666666666",
	alien: "44444444-4444-4444-8444-444444444444",
};
const QUOTA = 64 * 1024;

let testDb: TestDb;
let db: DatabaseSyncT;
let root: string;
let server: http.Server;
let base = "";
let acp: import("./agents.js").AcpAgents;
let store: import("./shared.js").SharedStore;
const agentIds: Record<string, string> = {};

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	testDb = await openTestDb();
	db = testDb.db;
	root = mkdtempSync(path.join(os.tmpdir(), "st-shared-ws-"));
	// The real purgeWorkspace (the hard delete case) works under this root.
	vi.stubEnv("WORKSPACE_ROOT", root);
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
	const { SharedStore } = await import("./shared.js");
	const { buildAcpRouter } = await import("../routes/acp.js");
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
	store = new SharedStore(root, QUOTA);
	const app = express();
	app.use("/api/acp", buildAcpRouter(acp, new AcpWorks(acp.config, {} as never), store));
	server = app.listen(0);
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/acp`;
});

afterAll(async () => {
	server?.close();
	await testDb?.close();
	await fs.rm(root, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

afterEach(async () => {
	// Every case starts from an empty store and no running message.
	db.exec("DELETE FROM shared_files");
	db.exec("UPDATE agent_messages SET state = 'done' WHERE state IN ('running', 'pending')");
	db.exec("DELETE FROM project_secrets");
	(await import("./projectSecrets.js"))._clearRedactorsForTesting();
	await fs.rm(path.join(root, ".shared"), { recursive: true, force: true });
	await fs.rm(path.join(root, ".tmp-uploads"), { recursive: true, force: true });
});

const sessionToken = (agent: string) => acp.tokenFor(agentIds[agent] as string, "c:");
const runnerToken = (agent: string) => acp.tokenFor(agentIds[agent] as string);

/** A message from the person to `agent` (in `projectId`, or direct), claimed by its runner: running. */
async function running(agent: string, projectId?: string, ownerId = OWNER): Promise<number> {
	const sent = await fetch(`${base}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json", "x-test-user": ownerId },
		body: JSON.stringify({ to: agent, body: "compartí algo", ...(projectId ? { projectId } : {}) }),
	});
	expect(sent.status).toBe(201);
	const claim = await fetch(`${base}/runner/claim`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${runnerToken(agent)}` },
		body: JSON.stringify({ contract: 2 }),
	});
	expect(claim.status).toBe(200);
	return ((await claim.json()) as { id: number }).id;
}

async function share(agent: string, name: string, content: string | Buffer, token?: string) {
	const form = new FormData();
	form.append("file", new Blob([content]), name);
	const res = await fetch(`${base}/shared`, {
		method: "POST",
		headers: { authorization: `Bearer ${token ?? sessionToken(agent)}` },
		body: form,
	});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

type Who = { user: string } | { agent: string };
async function read(who: Who, id: unknown, suffix = "") {
	const res = await fetch(`${base}/shared/${id}${suffix}`, {
		headers:
			"user" in who
				? { "x-test-user": who.user }
				: { authorization: `Bearer ${sessionToken(who.agent)}` },
	});
	return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
}

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const sharedFiles = async () =>
	(await fs.readdir(path.join(root, ".shared")).catch(() => [] as string[])).filter(
		(f) => !f.startsWith("."),
	);
const tmpFiles = async () =>
	fs.readdir(path.join(root, ".tmp-uploads")).catch(() => [] as string[]);

describe("st share — writing", () => {
	it("an agent with a running message shares into that message's project, topic and message", async () => {
		const msg = await running("developer", "p-1");
		const r = await share("developer", "captura.png", "PNGDATA");
		expect(r.status).toBe(201);
		expect(r.body).toMatchObject({
			ref: `shared:${r.body.id}`,
			name: "captura.png",
			mime: "image/png",
			size: 7,
			projectId: "p-1",
			messageId: msg,
			author: "developer",
		});
		expect(await sharedFiles()).toEqual([sha("PNGDATA")]);
		expect(await tmpFiles()).toEqual([]);
		const row = db.prepare("SELECT * FROM shared_files WHERE id = ?").get(r.body.id as number) as {
			author_agent_id: string;
			sha256: string;
		};
		expect(row.author_agent_id).toBe(agentIds.developer);
		expect(row.sha256).toBe(sha("PNGDATA"));
	});

	it("without a running message nothing is read or stored (409 execution-ended)", async () => {
		const r = await share("developer", "a.txt", "hola");
		expect(r).toEqual({ status: 409, body: { error: "execution-ended" } });
		expect(await sharedFiles()).toEqual([]);
		expect(await tmpFiles()).toEqual([]);
	});

	it("the person does not share through this route in PR1, and the runner's own token is refused", async () => {
		const res = await fetch(`${base}/shared`, {
			method: "POST",
			headers: { "x-test-user": OWNER },
		});
		expect(res.status).toBe(403);
		await running("developer", "p-1");
		expect((await share("developer", "a.txt", "x", runnerToken("developer"))).status).toBe(403);
	});

	it("refuses a type outside the list and leaves no temporary file", async () => {
		await running("developer", "p-1");
		const r = await share("developer", "script.sh", "echo hi");
		expect(r.status).toBe(415);
		expect(r.body.error).toBe("unsupported-type");
		expect(await tmpFiles()).toEqual([]);
		expect(await sharedFiles()).toEqual([]);
	});

	it("the same content is stored once; each share is its own record", async () => {
		await running("developer", "p-1");
		const a = await share("developer", "uno.txt", "igual");
		const b = await share("developer", "dos.txt", "igual");
		expect([a.status, b.status]).toEqual([201, 201]);
		expect(a.body.id).not.toBe(b.body.id);
		expect(await sharedFiles()).toEqual([sha("igual")]);
	});

	it("a direct message stores with project NULL", async () => {
		await running("solo");
		const r = await share("solo", "nota.md", "# hola");
		expect(r.status).toBe(201);
		expect(r.body.projectId).toBeNull();
	});
});

describe("quota", () => {
	it("reaching the quota exactly is allowed; one byte past it is refused with nothing left behind", async () => {
		await running("developer", "p-1");
		const fill = Buffer.alloc(QUOTA - 10, 1);
		expect((await share("developer", "a.zip", fill)).status).toBe(201);
		expect((await share("developer", "b.txt", "0123456789")).status).toBe(201);
		const over = await share("developer", "c.txt", "x");
		expect(over.status).toBe(413);
		expect(over.body).toMatchObject({
			error: "quota-exceeded",
			quotaBytes: QUOTA,
			usedBytes: QUOTA,
			bytes: 1,
		});
		expect(await sharedFiles()).toHaveLength(2);
		expect(await tmpFiles()).toEqual([]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM shared_files").get()).toEqual({ n: 2 });
	});

	it("the quota is per project: another project and logically deleted rows do not count", async () => {
		await running("developer", "p-1");
		const full = await share("developer", "a.zip", Buffer.alloc(QUOTA, 2));
		expect(full.status).toBe(201);
		await running("externo", "p-2");
		expect((await share("externo", "b.txt", "otro proyecto")).status).toBe(201);
		expect((await share("developer", "c.txt", "x")).status).toBe(413);
		expect(await store.remove(OWNER, full.body.id as number)).toBe(true);
		expect((await share("developer", "c.txt", "x")).status).toBe(201);
	});

	it("an insert that loses the quota after the rename leaves a file without a row, never a row without a file", async () => {
		await running("developer", "p-1");
		expect((await share("developer", "a.zip", Buffer.alloc(QUOTA, 3))).status).toBe(201);
		// The pre-check sees room (a concurrent delete it raced with); the INSERT decides.
		const spy = vi.spyOn(store, "usedBytes").mockResolvedValueOnce(0);
		const r = await share("developer", "late.txt", "tarde");
		spy.mockRestore();
		expect(r.status).toBe(413);
		expect(r.body.error).toBe("quota-exceeded");
		expect(await sharedFiles()).toContain(sha("tarde"));
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM shared_files WHERE sha256 = ?").get(sha("tarde")),
		).toEqual({
			n: 0,
		});
		expect(await tmpFiles()).toEqual([]);
		// The collection removes it once past the grace, and never a named one.
		const later = Date.now() + 2 * 60 * 60 * 1000;
		const dry = await store.collect({ retainDays: 30, write: false, now: later });
		expect(dry).toMatchObject({ filesRemoved: 1, bytesRemoved: 5 });
		expect(await sharedFiles()).toHaveLength(2);
		// mtime: the real clock decides the second check, so age the file.
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		await fs.utimes(path.join(root, ".shared", sha("tarde")), old, old);
		const wet = await store.collect({ retainDays: 30, write: true });
		expect(wet).toMatchObject({ rowsDropped: 0, filesRemoved: 1, filesYoung: 0 });
		expect(await sharedFiles()).toEqual([sha(Buffer.alloc(QUOTA, 3))]);
	});
});

describe("secrets", () => {
	it("a text file with a live secret value is refused; a binary one is not checked", async () => {
		const { ProjectSecrets } = await import("./projectSecrets.js");
		await new ProjectSecrets().create(OWNER, "p-1", {
			name: "DEMO_TOKEN",
			value: "s3cr3t-valor-largo",
		});
		await running("developer", "p-1");
		const r = await share("developer", "log.txt", "token=s3cr3t-valor-largo\n");
		expect(r).toEqual({ status: 422, body: { error: "contains-secret" } });
		expect(await sharedFiles()).toEqual([]);
		expect(await tmpFiles()).toEqual([]);
		expect((await share("developer", "x.svg", "<svg>s3cr3t-valor-largo</svg>")).status).toBe(422);
		expect((await share("developer", "ok.txt", "sin secretos")).status).toBe(201);
	});
});

describe("reading", () => {
	it("the owner and an agent of the project read it, as a sandboxed download", async () => {
		await running("developer", "p-1");
		const r = await share("developer", "informe.md", "# Informe");
		for (const who of [{ user: OWNER }, { agent: "qa" }, { agent: "developer" }]) {
			const got = await read(who, r.body.id);
			expect(got.status).toBe(200);
			expect(got.body.toString()).toBe("# Informe");
			expect(got.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
			expect(got.headers.get("content-disposition")).toBe('attachment; filename="informe.md"');
			expect(got.headers.get("x-content-type-options")).toBe("nosniff");
			expect(got.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
			expect(got.headers.get("cache-control")).toBe("private, no-store");
		}
		const meta = await read({ agent: "qa" }, r.body.id, "/meta");
		expect(JSON.parse(meta.body.toString())).toMatchObject({ name: "informe.md", size: 9 });
	});

	it("an agent of another project, another owner, or an id that is not one: the same 404", async () => {
		await running("developer", "p-1");
		const r = await share("developer", "a.png", "PNG");
		for (const [who, id] of [
			[{ agent: "externo" }, r.body.id],
			[{ agent: "solo" }, r.body.id],
			[{ agent: "ajeno" }, r.body.id],
			[{ user: OTHER }, r.body.id],
			[{ user: OWNER }, 999999],
			[{ user: OWNER }, "01"],
			[{ user: OWNER }, "abc"],
		] as Array<[Who, unknown]>) {
			const got = await read(who, id);
			expect(got.status, JSON.stringify(who)).toBe(404);
			expect((await read(who, id, "/meta")).status).toBe(404);
		}
	});

	it("a direct share: the owner and the agent that shared it, nobody else", async () => {
		await running("solo");
		const r = await share("solo", "nota.txt", "privado");
		expect((await read({ user: OWNER }, r.body.id)).status).toBe(200);
		expect((await read({ agent: "solo" }, r.body.id)).status).toBe(200);
		expect((await read({ agent: "developer" }, r.body.id)).status).toBe(404);
	});

	it("deleted (by the person only) is gone from every read; its content stays for the collection", async () => {
		await running("developer", "p-1");
		const r = await share("developer", "a.txt", "borrame");
		const asAgent = await fetch(`${base}/shared/${r.body.id}`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${sessionToken("developer")}` },
		});
		expect(asAgent.status).toBe(403);
		const del = await fetch(`${base}/shared/${r.body.id}`, {
			method: "DELETE",
			headers: { "x-test-user": OWNER },
		});
		expect(del.status).toBe(204);
		expect((await read({ user: OWNER }, r.body.id)).status).toBe(404);
		expect(
			(
				await fetch(`${base}/shared/${r.body.id}`, {
					method: "DELETE",
					headers: { "x-test-user": OWNER },
				})
			).status,
		).toBe(404);
		expect(await sharedFiles()).toEqual([sha("borrame")]);
	});

	it("a row whose content is missing answers 404 content-missing", async () => {
		await running("developer", "p-1");
		const r = await share("developer", "a.txt", "se pierde");
		await fs.rm(path.join(root, ".shared", sha("se pierde")));
		const got = await read({ user: OWNER }, r.body.id);
		expect(got.status).toBe(404);
		expect(JSON.parse(got.body.toString())).toEqual({ error: "content-missing" });
	});
});

describe("collection", () => {
	it("a row deleted inside the window keeps its file; past it the row and the file go", async () => {
		await running("developer", "p-1");
		const r = await share("developer", "a.txt", "viejo");
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		await fs.utimes(path.join(root, ".shared", sha("viejo")), old, old);
		await store.remove(OWNER, r.body.id as number);
		expect(await store.collect({ retainDays: 30, write: true })).toMatchObject({
			rowsDropped: 0,
			filesRemoved: 0,
		});
		expect(await sharedFiles()).toEqual([sha("viejo")]);
		db.prepare("UPDATE shared_files SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(
			r.body.id as number,
		);
		expect(await store.collect({ retainDays: 30, write: true })).toMatchObject({
			rowsDropped: 1,
			filesRemoved: 1,
			bytesRemoved: 5,
		});
		expect(await sharedFiles()).toEqual([]);
	});

	it("content another live row names survives the deletion of one of its rows", async () => {
		await running("developer", "p-1");
		const a = await share("developer", "a.txt", "compartido");
		await share("developer", "b.txt", "compartido");
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		await fs.utimes(path.join(root, ".shared", sha("compartido")), old, old);
		db.prepare("UPDATE shared_files SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(
			a.body.id as number,
		);
		expect(await store.collect({ retainDays: 30, write: true })).toMatchObject({
			rowsDropped: 1,
			filesRemoved: 0,
		});
		expect(await sharedFiles()).toEqual([sha("compartido")]);
	});

	it("leaves what is not a <sha256> file alone", async () => {
		await fs.mkdir(path.join(root, ".shared", "sub"), { recursive: true });
		await fs.writeFile(path.join(root, ".shared", "notes.txt"), "x");
		const r = await store.collect({ retainDays: 30, write: true, now: Date.now() + 1e9 });
		expect(r.foreign).toEqual(["notes.txt", "sub"]);
		expect(existsSync(path.join(root, ".shared", "notes.txt"))).toBe(true);
	});
});

describe("the real st CLI", () => {
	async function st(agent: string, ...args: string[]) {
		const { execFile } = await import("node:child_process");
		const bin = new URL("../../../acp-runtime/bin/st", import.meta.url).pathname;
		return new Promise<{ code: number; out: string; err: string }>((resolve) =>
			execFile(
				process.execPath,
				[bin, ...args],
				{
					env: {
						...process.env,
						ST_URL: base.replace(/\/api\/acp$/, ""),
						ST_TOKEN: sessionToken(agent),
						ST_AGENT: agent,
					},
				},
				(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
			),
		);
	}

	it("st share prints the reference; st shared get downloads it", async () => {
		await running("developer", "p-1");
		const dir = mkdtempSync(path.join(os.tmpdir(), "st-share-cli-"));
		try {
			await fs.writeFile(path.join(dir, "pantalla.png"), "PNGBYTES");
			const s = await st(
				"developer",
				"share",
				path.join(dir, "pantalla.png"),
				"--alt",
				"Login con error",
			);
			expect(s.code, s.err).toBe(0);
			const id = /compartido #(\d+)/.exec(s.out)?.[1];
			expect(s.out).toContain(`![Login con error](shared:${id})`);
			const g = await st("qa", "shared", "get", String(id), path.join(dir, "bajado"));
			expect(g.code, g.err).toBe(0);
			expect(await fs.readFile(path.join(dir, "bajado", "pantalla.png"), "utf8")).toBe("PNGBYTES");
			const refused = await st(
				"developer",
				"share",
				path.join(dir, "pantalla.png").replace(".png", ".exe"),
			);
			expect(refused.code).not.toBe(0);
			await fs.writeFile(path.join(dir, "x.sh"), "echo");
			const bad = await st("developer", "share", path.join(dir, "x.sh"));
			expect(bad.code).toBe(1);
			expect(bad.err).toContain("tipo de archivo no admitido (unsupported-type");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe("limits and plans", () => {
	it("a file past 25 MiB is refused by the upload itself", async () => {
		await running("developer", "p-1");
		const { SHARED_MAX_BYTES } = await import("./shared.js");
		const r = await share("developer", "big.zip", Buffer.alloc(SHARED_MAX_BYTES + 1));
		expect(r.status).toBe(413);
		expect(r.body.error).toBe("too-large");
		expect(await tmpFiles()).toEqual([]);
	});

	it("the quota's sum and the collection's lookup go by an index", () => {
		const plan = (sql: string, ...params: Array<string | null>) =>
			(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
				.map((r) => r.detail)
				.join(" | ");
		const quota = plan(
			"SELECT COALESCE(SUM(size), 0) AS used FROM shared_files WHERE owner_user_id = ? AND project_id IS ? AND deleted_at IS NULL",
			OWNER,
			"p-1",
		);
		expect(quota).toMatch(
			/USING (COVERING )?INDEX idx_shared_files_project \(owner_user_id=\? AND project_id=\?\)/,
		);
		const named = plan(
			"SELECT 1 FROM shared_files WHERE sha256 = ? AND NOT (deleted_at IS NOT NULL AND deleted_at < ?) LIMIT 1",
			"a".repeat(64),
			"2000",
		);
		expect(named).toMatch(/USING INDEX idx_shared_files_sha \(sha256=\?\)/);
	});
});

describe("Adenda 1: what is shared outlives the agent's session", () => {
	it("a hard delete of the agent's session (rows and workspace) leaves the file readable", async () => {
		const sid = "77777777-7777-4777-8777-777777777777";
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'efimero', 'st-777777777777', 'running')",
		).run(sid, OWNER);
		const a = await acp.create(sid, OWNER, "efimero", { projectId: "p-1" });
		agentIds.efimero = a.agent_id;
		await fs.mkdir(path.join(root, sid, ".st", "ctx", "un-trabajo"), { recursive: true });
		await running("efimero", "p-1");
		const r = await share("efimero", "captura.png", "BYTES-DE-LA-CAPTURA");
		expect(r.status).toBe(201);
		// What a hard delete does: the session's directories, then its row (the agent's cascades).
		const { DockerManager } = await import("../dockerManager.js");
		await new DockerManager({} as never).purgeWorkspace(sid);
		db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sid);
		expect(existsSync(path.join(root, sid))).toBe(false);
		expect(
			db.prepare("SELECT COUNT(*) AS n FROM acp_agents WHERE agent_id = ?").get(a.agent_id),
		).toEqual({ n: 0 });
		const got = await read({ user: OWNER }, r.body.id);
		expect(got.status).toBe(200);
		expect(got.body.toString()).toBe("BYTES-DE-LA-CAPTURA");
		expect((await read({ agent: "qa" }, r.body.id)).status).toBe(200);
	});
});
