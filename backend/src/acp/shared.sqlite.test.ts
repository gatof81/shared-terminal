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
	// The limiter is per caller and minute; these cases share far more than 30.
	vi.stubEnv("ACP_SHARE_PER_MINUTE", "10000");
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
	store = new SharedStore(root, QUOTA);
	const app = express();
	app.use(
		"/api/acp",
		buildAcpRouter(acpRouterDeps(acp, new AcpWorks(acp.config, {} as never), { shared: store })),
	);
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
	db.exec("DELETE FROM message_attachments");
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
		body: JSON.stringify({ contract: 4 }),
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

	it("the runner's own token is refused", async () => {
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
		expect((await store.deleteMany(OWNER, "p-1", [full.body.id as number])).done).toEqual([
			full.body.id,
		]);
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
		const del = (who: Record<string, string>) =>
			fetch(`${base}/projects/p-1/shared/delete`, {
				method: "POST",
				headers: { "content-type": "application/json", ...who },
				body: JSON.stringify({ ids: [r.body.id] }),
			});
		expect((await del({ authorization: `Bearer ${sessionToken("developer")}` })).status).toBe(403);
		const ok = await del({ "x-test-user": OWNER });
		expect(await ok.json()).toEqual({ done: [r.body.id], skipped: [] });
		expect((await read({ user: OWNER }, r.body.id)).status).toBe(404);
		expect((await read({ agent: "developer" }, r.body.id)).status).toBe(404);
		expect(await (await del({ "x-test-user": OWNER })).json()).toEqual({
			done: [],
			skipped: [{ id: r.body.id, reason: "already-deleted" }],
		});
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
		await store.deleteMany(OWNER, "p-1", [r.body.id as number]);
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
			expect(bad.err).toMatch(
				/tipo de archivo no admitido; se admiten: .*\bwebm\b.*\(unsupported-type\)/,
			);
			const missing = await st("developer", "share", path.join(dir, "no-esta.png"));
			expect(missing.code).toBe(1);
			expect(missing.err).toBe(`st: no existe el archivo ${path.join(dir, "no-esta.png")}\n`);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
	it("st shared get to its default place drops downloads older than a week (#379)", async () => {
		await running("developer", "p-1");
		const dir = mkdtempSync(path.join(os.tmpdir(), "st-share-cli-"));
		const base = "/tmp/st-shared";
		const oldOne = path.join(base, `zz-test-old-${process.pid}`);
		const newOne = path.join(base, `zz-test-new-${process.pid}`);
		let got = "";
		try {
			await fs.writeFile(path.join(dir, "nota.md"), "hola");
			const s = await st("developer", "share", path.join(dir, "nota.md"));
			const id = /compartido #(\d+)/.exec(s.out)?.[1];
			await fs.mkdir(oldOne, { recursive: true });
			await fs.mkdir(newOne, { recursive: true });
			const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
			await fs.utimes(oldOne, weekAgo, weekAgo);
			const g = await st("qa", "shared", "get", String(id));
			expect(g.code, g.err).toBe(0);
			got = g.out.trim();
			expect(await fs.readFile(got, "utf8")).toBe("hola");
			await expect(fs.stat(oldOne)).rejects.toThrow();
			expect((await fs.stat(newOne)).isDirectory()).toBe(true);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
			await fs.rm(oldOne, { recursive: true, force: true });
			await fs.rm(newOne, { recursive: true, force: true });
			if (got) await fs.rm(path.dirname(got), { recursive: true, force: true });
		}
	});
});

describe("limits and plans", () => {
	it("25 MiB per file, 95 MiB for mp4 and webm; past that the upload itself stops", async () => {
		const { SHARED_VIDEO_MAX_BYTES: cap } = await import("./shared.js");
		// Under Cloudflare's 100 MB request body, with room for the multipart.
		expect(cap).toBe(95 * 1024 * 1024);
		await running("developer", "p-1");
		const { SHARED_MAX_BYTES, SHARED_VIDEO_MAX_BYTES } = await import("./shared.js");
		// The quota is 64 KiB here: a size cap must answer before the quota.
		const zip = await share("developer", "big.zip", Buffer.alloc(SHARED_MAX_BYTES + 1));
		expect([zip.status, zip.body]).toEqual([
			413,
			{ error: "too-large", maxBytes: SHARED_MAX_BYTES, bytes: SHARED_MAX_BYTES + 1 },
		]);
		const webm = await share("developer", "rec.webm", Buffer.alloc(SHARED_MAX_BYTES + 1));
		expect([webm.status, webm.body.error]).toEqual([413, "quota-exceeded"]);
		const huge = await share("developer", "rec.mp4", Buffer.alloc(SHARED_VIDEO_MAX_BYTES + 1));
		expect([huge.status, huge.body]).toEqual([
			413,
			{ error: "too-large", maxBytes: SHARED_VIDEO_MAX_BYTES },
		]);
		expect(await tmpFiles()).toEqual([]);
	});

	it("video types: mp4, webm and mov, with their mime", async () => {
		await running("developer", "p-1");
		const a = await share("developer", "grabación del login.webm", "WEBM");
		expect(a.body).toMatchObject({ name: "grabacion_del_login.webm", mime: "video/webm" });
		const b = await share("developer", "Demo.MP4", "MP4");
		expect(b.body).toMatchObject({ name: "Demo.MP4", mime: "video/mp4" });
		const c = await share("developer", "IMG_0042.MOV", "MOV");
		expect(c.body).toMatchObject({ name: "IMG_0042.MOV", mime: "video/quicktime" });
		const { SHARED_TYPES, SHARED_VIDEO_MAX_BYTES } = await import("./shared.js");
		// The video kind and its cap, as mp4.
		expect(SHARED_TYPES.get("mov")).toEqual({
			...SHARED_TYPES.get("mp4"),
			mime: "video/quicktime",
		});
		expect(SHARED_TYPES.get("mov")?.maxBytes).toBe(SHARED_VIDEO_MAX_BYTES);
	});

	it("a mov from the person (an iPhone's video): accepted as video", async () => {
		const r = await upload("IMG_1234.MOV", "MOV", "?projectId=p-1");
		expect(r.status).toBe(201);
		expect(r.body).toMatchObject({ name: "IMG_1234.MOV", mime: "video/quicktime" });
		// The refusal of a type names what is accepted, mov among them.
		const bad = await upload("clip.avi", "AVI", "?projectId=p-1");
		expect(bad.status).toBe(415);
		expect(bad.body.allowed).toEqual(expect.arrayContaining(["mp4", "webm", "mov"]));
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

// ── PR2: the person's attachments and the library ──────────────────────────

const CONV = "c0ffee00-0000-4000-8000-000000000001";

async function upload(name: string, content: string | Buffer, query = "", header = true) {
	const form = new FormData();
	form.append("file", new Blob([content]), name);
	const res = await fetch(`${base}/shared${query}`, {
		method: "POST",
		headers: { "x-test-user": OWNER, ...(header ? { "x-st-upload": "1" } : {}) },
		body: form,
	});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
async function post(
	body: Record<string, unknown>,
	who: Record<string, string> = { "x-test-user": OWNER },
) {
	const res = await fetch(`${base}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json", ...who },
		body: JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
async function claim(agent: string) {
	const res = await fetch(`${base}/runner/claim`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${runnerToken(agent)}` },
		body: JSON.stringify({ contract: 4 }),
	});
	return {
		status: res.status,
		body: res.status === 200 ? ((await res.json()) as Record<string, unknown>) : null,
	};
}

describe("the person's uploads", () => {
	beforeAll(() => {
		db.prepare(
			"INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, 'p-1', 'Login roto', 'cr-1', 'h')",
		).run(CONV, OWNER);
	});

	it("needs the X-ST-Upload header (a multipart POST is otherwise not preflighted)", async () => {
		const r = await upload("a.png", "PNG", "?projectId=p-1", false);
		expect(r).toEqual({ status: 403, body: { error: "upload-header-required" } });
		expect(await tmpFiles()).toEqual([]);
	});

	it("stores into a project, a topic (its project) or the direct bucket, authored by the person", async () => {
		const p = await upload("a.png", "PNG", "?projectId=p-1");
		expect(p.status).toBe(201);
		expect(p.body).toMatchObject({
			projectId: "p-1",
			author: null,
			messageId: null,
			conversationId: null,
		});
		const c = await upload("b.png", "PNG2", `?conversationId=${CONV}`);
		expect(c.body).toMatchObject({ projectId: "p-1", conversationId: CONV });
		const d = await upload("c.txt", "directo");
		expect(d.body).toMatchObject({ projectId: null });
	});

	it("refuses a project or topic that is not the person's, before reading the body", async () => {
		expect((await upload("a.png", "x", "?projectId=p-x")).status).toBe(404);
		expect((await upload("a.png", "x", "?conversationId=nope")).status).toBe(404);
		expect((await upload("a.png", "x", `?conversationId=${CONV}&projectId=p-2`)).status).toBe(400);
		expect(await sharedFiles()).toEqual([]);
	});
});

describe("attachments on a message", () => {
	it("the claim lists them, the recipient reads them, the file records its message and topic", async () => {
		const a = await upload("captura.png", "IMG", `?conversationId=${CONV}`);
		const b = await upload("notas.md", "# notas", `?conversationId=${CONV}`);
		const sent = await post({
			to: "developer",
			conversationId: CONV,
			body: "",
			clientId: "client-att-1",
			attachments: [a.body.id, b.body.id],
		});
		expect(sent.status).toBe(201);
		const c = await claim("developer");
		expect(c.body?.id).toBe(sent.body.id);
		expect(c.body?.attachments).toEqual([
			{ id: a.body.id, name: "captura.png", mime: "image/png", size: 3 },
			{ id: b.body.id, name: "notas.md", mime: "text/markdown", size: 7 },
		]);
		// What the runner does, with the claim's session credential.
		const got = await fetch(`${base}/shared/${a.body.id}`, {
			headers: { authorization: `Bearer ${c.body?.sessionToken}` },
		});
		expect(got.status).toBe(200);
		expect(
			db
				.prepare("SELECT message_id, conversation_id FROM shared_files WHERE id = ?")
				.get(a.body.id as number),
		).toEqual({ message_id: sent.body.id, conversation_id: CONV });
	});

	it("a team post: every recipient's claim lists them", async () => {
		const a = await upload("x.png", "TEAM", `?conversationId=${CONV}`);
		const sent = await post({
			team: true,
			conversationId: CONV,
			body: "miren",
			clientId: "client-team-1",
			attachments: [a.body.id],
		});
		expect(sent.status).toBe(201);
		for (const agent of ["developer", "qa"]) {
			const c = await claim(agent);
			expect((c.body?.attachments as unknown[]).length, agent).toBe(1);
		}
	});

	it("a direct attachment: the recipient reads it, another agent does not", async () => {
		const a = await upload("privado.txt", "solo para vos");
		const sent = await post({
			to: "solo",
			body: "mirá",
			clientId: "client-direct-1",
			attachments: [a.body.id],
		});
		expect(sent.status).toBe(201);
		expect((await claim("solo")).body?.attachments).toHaveLength(1);
		expect((await read({ agent: "solo" }, a.body.id)).status).toBe(200);
		expect((await read({ agent: "developer" }, a.body.id)).status).toBe(404);
	});

	it("#209: a name taken again does not inherit the attachments sent to the earlier agent", async () => {
		const sids = ["f4000000-0000-4000-8000-000000000001", "f4000000-0000-4000-8000-000000000002"];
		const make = async (sid: string) => {
			db.prepare(
				"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, 'reusado', ?, 'running')",
			).run(sid, OWNER, `st-${sid.slice(0, 12)}`);
			agentIds.reusado = (await acp.create(sid, OWNER, "reusado", {})).agent_id;
		};
		await make(sids[0] as string);
		const a = await upload("privado.txt", "para el primero");
		expect(
			(
				await post({
					to: "reusado",
					body: "mirá",
					clientId: "client-reused-1",
					attachments: [a.body.id],
				})
			).status,
		).toBe(201);
		expect((await claim("reusado")).body?.attachments).toHaveLength(1);
		expect((await read({ agent: "reusado" }, a.body.id)).status).toBe(200);
		// Before the new agent: its creation is second-grained.
		db.prepare(
			"UPDATE agent_messages SET state = 'done', created_at = '2026-01-01T00:00:00.000Z' WHERE client_id = 'client-reused-1'",
		).run();
		db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sids[0]);
		await make(sids[1] as string);
		await running("reusado");
		expect((await read({ agent: "reusado" }, a.body.id, "/meta")).status).toBe(404);
		expect((await read({ agent: "reusado" }, a.body.id)).status).toBe(404);
		expect((await read({ user: OWNER }, a.body.id)).status).toBe(200);
	});

	it("refuses what cannot be attached, before anything is sent", async () => {
		const inP1 = await upload("a.png", "P1", "?projectId=p-1");
		const direct = await upload("b.txt", "D");
		const m = (clientId: string | undefined, attachments: unknown, extra = {}) => ({
			to: "developer",
			projectId: "p-1",
			body: "x",
			...(clientId ? { clientId } : {}),
			...(attachments === undefined ? {} : { attachments }),
			...extra,
		});
		const cases: Array<[Record<string, unknown>, number, string]> = [
			[m(undefined, [inP1.body.id]), 400, "client-id-required"],
			[m("client-bad-1", "1"), 400, "bad-attachments"],
			[m("client-bad-2", [999999]), 404, "attachment-not-found"],
			[m("client-bad-3", [direct.body.id]), 400, "attachment-other-scope"],
			[
				{ to: "solo", body: "x", clientId: "client-bad-4", attachments: [inP1.body.id] },
				400,
				"attachment-other-scope",
			],
			[m("client-bad-5", undefined, { body: "" }), 400, "empty-body"],
		];
		for (const [body, status, error] of cases) {
			const r = await post(body);
			expect([r.status, r.body.error], error).toEqual([status, error]);
		}
		await store.deleteMany(OWNER, "p-1", [inP1.body.id as number]);
		const gone = await post(m("client-bad-6", [inP1.body.id]));
		expect(gone.body.error).toBe("attachment-not-found");
		expect(
			db
				.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE client_id LIKE 'client-bad-%'")
				.get(),
		).toEqual({ n: 0 });
	});

	it("an agent cannot attach, nor borrow the person's attachments by reusing a client id", async () => {
		const a = await upload("a.png", "P", "?projectId=p-1");
		const own = await post({
			to: "developer",
			projectId: "p-1",
			body: "x",
			clientId: "client-own-1",
			attachments: [a.body.id],
		});
		expect(own.status).toBe(201);
		await running("qa", "p-1");
		const qa = { authorization: `Bearer ${sessionToken("qa")}` };
		const tried = await post(
			{ to: "developer", body: "x", clientId: "client-agt-1", attachments: [a.body.id] },
			qa,
		);
		expect(tried.body.error).toBe("attachments-owner-only");
		// The person's client id, from an agent, to another recipient.
		await running("externo", "p-2");
		const borrowed = await post(
			{ to: "solo", body: "x", clientId: "client-own-1" },
			{ authorization: `Bearer ${sessionToken("externo")}` },
		);
		expect(borrowed.status).toBe(201);
		const c = await claim("solo");
		expect(c.body?.attachments).toEqual([]);
		expect((await read({ agent: "solo" }, a.body.id)).status).toBe(404);
	});
});

describe("the library", () => {
	it("newest first, a page at a time, with author, message and topic; deleted ones out; owner only", async () => {
		await running("developer", "p-1");
		const ids: number[] = [];
		for (let i = 0; i < 5; i++)
			ids.push((await share("developer", `f${i}.txt`, `contenido ${i}`)).body.id as number);
		const mine = await upload("mio.png", "IMG", `?conversationId=${CONV}`);
		await store.deleteMany(OWNER, "p-1", [ids[2] as number]);
		type Page = { items: Array<Record<string, unknown>>; nextBefore: number | null };
		const page = async (q: string, who: Record<string, string> = { "x-test-user": OWNER }) => {
			const res = await fetch(`${base}/projects/p-1/shared${q}`, { headers: who });
			return { status: res.status, body: (await res.json()) as Page };
		};
		const p1 = await page("?limit=3");
		expect(p1.body.items.map((x) => x.id)).toEqual([mine.body.id, ids[4], ids[3]]);
		expect(p1.body.items[0]).toMatchObject({
			author: null,
			conversationId: CONV,
			conversationTitle: "Login roto",
		});
		expect(p1.body.items[1]).toMatchObject({
			author: "developer",
			name: "f4.txt",
			mime: "text/plain",
			size: 11,
		});
		const p2 = await page(`?limit=3&before=${p1.body.nextBefore}`);
		expect(p2.body.items.map((x) => x.id)).toEqual([ids[1], ids[0]]);
		expect(p2.body.nextBefore).toBeNull();
		expect((await page("", { authorization: `Bearer ${sessionToken("developer")}` })).status).toBe(
			403,
		);
		const res = await fetch(`${base}/projects/p-x/shared`, { headers: { "x-test-user": OWNER } });
		expect(res.status).toBe(404);
	});

	it("the library's page and the attachment lookups go by an index", () => {
		const plan = (sql: string, ...params: Array<string | number | null>) =>
			(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
				.map((r) => r.detail)
				.join(" | ");
		const lib = plan(
			`SELECT s.*, c.title AS conversation_title FROM shared_files s
			 LEFT JOIN conversations c ON c.id = s.conversation_id AND c.owner_user_id = s.owner_user_id
			 WHERE s.owner_user_id = ? AND s.project_id = ? AND s.deleted_at IS NULL AND s.id < ?
			 ORDER BY s.id DESC LIMIT ?`,
			OWNER,
			"p-1",
			1e9,
			51,
		);
		expect(lib).toMatch(
			/SEARCH s USING INDEX idx_shared_files_project \(owner_user_id=\? AND project_id=\? AND id<\?\)/,
		);
		expect(lib).not.toMatch(/TEMP B-TREE|SCAN/);
		const byPost = plan(
			`SELECT s.* FROM message_attachments a JOIN shared_files s ON s.id = a.shared_id
			 WHERE a.owner_user_id = ? AND a.client_id = ? AND s.deleted_at IS NULL ORDER BY s.id`,
			OWNER,
			"c",
		);
		expect(byPost).not.toMatch(/SCAN/);
		const toAgent = plan(
			`SELECT 1 FROM message_attachments a JOIN agent_messages m
				ON m.owner_user_id = a.owner_user_id AND m.client_id = a.client_id AND m.to_id = ? AND m.from_id = 'owner'
			 WHERE a.shared_id = ? AND a.owner_user_id = ? LIMIT 1`,
			"solo",
			1,
			OWNER,
		);
		expect(toAgent).not.toMatch(/SCAN/);
	});
});

// ── Adjuntos II: the library's search, filters, space, batches, collection ──

describe("Adjuntos II — the library", () => {
	const CONV2 = "c0ffee00-0000-4000-8000-000000000002";
	beforeAll(() => {
		db.prepare(
			"INSERT OR IGNORE INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, 'p-1', 'Login roto', 'cr-1', 'h')",
		).run(CONV, OWNER);
		db.prepare(
			"INSERT OR IGNORE INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash) VALUES (?, ?, 'p-1', 'Pagos', 'cr-2', 'h')",
		).run(CONV2, OWNER);
	});
	type Lib = {
		items: Array<Record<string, unknown>>;
		nextBefore: number | null;
		total: number;
		usedBytes: number;
		deletedBytes: number;
		quotaBytes: number;
		retentionDays: number;
	};
	const lib = async (q = "", pid = "p-1") => {
		const res = await fetch(`${base}/projects/${pid}/shared${q}`, {
			headers: { "x-test-user": OWNER },
		});
		return { status: res.status, body: (await res.json()) as Lib };
	};
	const names = (l: Lib) => l.items.map((x) => x.name);
	const batch = async (verb: "delete" | "restore" | "purge", ids: unknown, pid = "p-1") => {
		const res = await fetch(`${base}/projects/${pid}/shared/${verb}`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-test-user": OWNER },
			body: JSON.stringify({ ids }),
		});
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};

	/** A small library: the person's in a topic, the developer's in another, qa's without one. */
	async function seed() {
		const mine = await upload("Captura del botón.png", "IMG1", `?conversationId=${CONV}`);
		await running("developer", "p-1");
		const rec = await share("developer", "grabación-login.webm", "VID1");
		const notes = await share("developer", "notas login.md", "nota");
		// As if shared from a message of the topic «Pagos».
		db.prepare("UPDATE shared_files SET conversation_id = ? WHERE id IN (?, ?)").run(
			CONV2,
			rec.body.id as number,
			notes.body.id as number,
		);
		db.exec("UPDATE agent_messages SET state = 'done' WHERE state = 'running'");
		await running("qa", "p-1");
		const zip = await share("qa", "evidencia.zip", "ZIP1");
		return {
			mine: mine.body.id as number,
			rec: rec.body.id as number,
			notes: notes.body.id as number,
			zip: zip.body.id as number,
		};
	}

	it("q: lowercase, accents and spaces folded to what the stored names are", async () => {
		await seed();
		expect(names((await lib("?q=BOTÓN")).body)).toEqual(["Captura_del_boton.png"]);
		expect(names((await lib(`?q=${encodeURIComponent("grabación")}`)).body)).toEqual([
			"grabacion-login.webm",
		]);
		expect(names((await lib("?q=notas%20login")).body)).toEqual(["notas_login.md"]);
		expect(names((await lib("?q=login")).body)).toEqual(["notas_login.md", "grabacion-login.webm"]);
		const none = (await lib("?q=nada")).body;
		expect([none.items, none.total]).toEqual([[], 0]);
	});

	it("type, author (_me = the person) and topic (_none) combine; total counts every match", async () => {
		await seed();
		expect(names((await lib("?type=video")).body)).toEqual(["grabacion-login.webm"]);
		expect(names((await lib("?type=image")).body)).toEqual(["Captura_del_boton.png"]);
		expect(names((await lib("?type=document")).body)).toEqual(["notas_login.md"]);
		expect(names((await lib("?type=other")).body)).toEqual(["evidencia.zip"]);
		expect(names((await lib("?author=_me")).body)).toEqual(["Captura_del_boton.png"]);
		expect(names((await lib("?author=developer")).body)).toEqual([
			"notas_login.md",
			"grabacion-login.webm",
		]);
		expect(names((await lib("?topic=_none")).body)).toEqual(["evidencia.zip"]);
		expect(names((await lib(`?topic=${CONV2}&author=developer&type=video&q=login`)).body)).toEqual([
			"grabacion-login.webm",
		]);
		const paged = (await lib("?author=developer&limit=1")).body;
		expect([names(paged), paged.total]).toEqual([["notas_login.md"], 2]);
		const next = (await lib(`?author=developer&limit=1&before=${paged.nextBefore}`)).body;
		expect([names(next), next.nextBefore]).toEqual([["grabacion-login.webm"], null]);
		for (const bad of ["?type=audio", "?author=Bad", "?author=_you", "?deleted=yes", "?q=x&q=y"])
			expect((await lib(bad)).status, bad).toBe(400);
	});

	it("the space: live bytes (the quota's), deleted bytes, the quota and the window", async () => {
		const s = await seed();
		const l = (await lib()).body;
		expect(l).toMatchObject({
			usedBytes: 16,
			deletedBytes: 0,
			quotaBytes: QUOTA,
			retentionDays: 30,
		});
		await batch("delete", [s.rec]);
		expect((await lib()).body).toMatchObject({ usedBytes: 12, deletedBytes: 4, total: 3 });
	});

	it("facets: authors (the person first), topics newest first, kinds — deleted files and departed agents included", async () => {
		const s = await seed();
		await batch("delete", [s.zip]);
		const res = await fetch(`${base}/projects/p-1/shared/facets`, {
			headers: { "x-test-user": OWNER },
		});
		expect(await res.json()).toEqual({
			authors: [null, "developer", "qa"],
			topics: [
				{ id: CONV2, title: "Pagos" },
				{ id: CONV, title: "Login roto" },
			],
			hasNoTopic: true,
			types: ["image", "video", "document", "other"],
		});
		const other = await fetch(`${base}/projects/p-x/shared/facets`, {
			headers: { "x-test-user": OWNER },
		});
		expect(other.status).toBe(404);
	});

	it("delete: one batch, with why each id was not deleted; the deleted ones list with their window", async () => {
		const s = await seed();
		await running("externo", "p-2");
		const away = (await share("externo", "otro.txt", "otro")).body.id as number;
		const r = await batch("delete", [s.rec, s.notes, away, 999999, s.rec]);
		expect(r.body).toEqual({
			done: [s.rec, s.notes],
			skipped: [
				{ id: away, reason: "forbidden" },
				{ id: 999999, reason: "not-found" },
			],
		});
		expect((await batch("delete", [s.rec])).body.skipped).toEqual([
			{ id: s.rec, reason: "already-deleted" },
		]);
		const del = (await lib("?deleted=1")).body;
		expect(names(del)).toEqual(["notas_login.md", "grabacion-login.webm"]);
		const row = del.items[0] as Record<string, string>;
		expect(row.deletedBy).toBeNull();
		expect(row.restorable).toBe(true);
		expect(Date.parse(row.restorableUntil) - Date.parse(row.deletedAt)).toBe(30 * 86_400_000);
		expect(names((await lib("?deleted=1&type=video")).body)).toEqual(["grabacion-login.webm"]);
		for (const bad of [[], [0], ["1"], Array.from({ length: 201 }, (_, i) => i + 1)])
			expect((await batch("delete", bad)).status).toBe(400);
		expect((await batch("delete", [s.rec], "p-x")).status).toBe(404);
	});

	it("restore: inside the window and the quota; expired, not deleted and another project's say why", async () => {
		const s = await seed();
		await batch("delete", [s.rec, s.notes, s.zip]);
		db.prepare("UPDATE shared_files SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(
			s.zip,
		);
		const r = await batch("restore", [s.rec, s.notes, s.zip, s.mine, 999999]);
		expect(r.body).toMatchObject({
			done: [s.rec, s.notes],
			skipped: [
				{ id: s.zip, reason: "expired" },
				{ id: s.mine, reason: "not-deleted" },
				{ id: 999999, reason: "not-found" },
			],
		});
		const expired = (await lib("?deleted=1")).body.items[0] as Record<string, unknown>;
		expect([expired.name, expired.restorable]).toEqual(["evidencia.zip", false]);
		expect(names((await lib()).body)).toContain("grabacion-login.webm");
	});

	it("restore against the quota: what fits comes back, smallest first; the rest says quota-exceeded and what is left", async () => {
		await running("developer", "p-1");
		const kib = 1024;
		const big = (await share("developer", "a.zip", Buffer.alloc(40 * kib, 1))).body.id as number;
		await batch("delete", [big]);
		const small = (await share("developer", "b.zip", Buffer.alloc(20 * kib, 2))).body.id as number;
		const mid = (await share("developer", "c.zip", Buffer.alloc(30 * kib, 3))).body.id as number;
		await batch("delete", [small, mid]);
		// 20 + 30 fit in 64 KiB; 40 more would not.
		expect((await batch("restore", [big, small, mid])).body).toEqual({
			done: [small, mid],
			skipped: [{ id: big, reason: "quota-exceeded" }],
			freeBytes: 14 * kib,
		});
		// Exactly to the quota is allowed.
		await batch("delete", [mid]);
		expect((await batch("restore", [big])).body).toMatchObject({ done: [big], freeBytes: 4 * kib });
	});

	it("«Liberar espacio»: the preview frees nothing; the write drops the project's expired rows and the content no other row names", async () => {
		const s = await seed();
		await running("externo", "p-2");
		// The same content in another project, also deleted and expired: its row
		// keeps the file although this project's collection drops its own row.
		const twin = (await share("externo", "copia.zip", "ZIP1")).body.id as number;
		await batch("delete", [twin], "p-2");
		await batch("delete", [s.rec, s.zip, s.notes]);
		db.prepare(
			`UPDATE shared_files SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE id IN (${s.rec}, ${s.zip}, ${twin})`,
		).run();
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		for (const c of ["VID1", "ZIP1"]) await fs.utimes(path.join(root, ".shared", sha(c)), old, old);
		const call = (method: string, q = "") =>
			fetch(`${base}/projects/p-1/shared/collect${q}`, {
				method,
				headers: { "x-test-user": OWNER },
			}).then(async (r) => ({ status: r.status, body: await r.json() }));
		expect(await call("GET")).toEqual({ status: 400, body: { error: "dry-run-only" } });
		expect(await call("GET", "?dryRun=1")).toEqual({ status: 200, body: { files: 2, bytes: 4 } });
		expect(await sharedFiles()).toHaveLength(4);
		expect(await call("POST")).toEqual({ status: 200, body: { files: 2, bytes: 4 } });
		expect((await sharedFiles()).sort()).toEqual([sha("IMG1"), sha("nota"), sha("ZIP1")].sort());
		// The rows inside the window and the other project's stay.
		expect(names((await lib("?deleted=1")).body)).toEqual(["notas_login.md"]);
		expect(names((await lib("?deleted=1", "p-2")).body)).toEqual(["copia.zip"]);
		expect(await call("POST")).toEqual({ status: 200, body: { files: 0, bytes: 0 } });
		const agent = await fetch(`${base}/projects/p-1/shared/collect`, {
			method: "POST",
			headers: { authorization: `Bearer ${sessionToken("developer")}` },
		});
		expect(agent.status).toBe(403);
	});

	it("«Eliminar definitivamente»: only deleted rows, the content freed as the collection does, a twin's content kept, idempotent", async () => {
		const s = await seed();
		await running("externo", "p-2");
		// The same content as `zip` in another project: purging `zip` must not take it.
		const twin = (await share("externo", "copia.zip", "ZIP1")).body.id as number;
		await batch("delete", [s.rec, s.zip, s.notes]);
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		for (const c of ["VID1", "ZIP1", "nota"])
			await fs.utimes(path.join(root, ".shared", sha(c)), old, old);

		const r = await batch("purge", [s.rec, s.zip, s.mine, twin, 999999]);
		expect(r.status).toBe(200);
		expect(r.body).toEqual({
			done: [s.rec, s.zip],
			skipped: [
				{ id: s.mine, reason: "not-deleted" },
				{ id: twin, reason: "forbidden" },
				{ id: 999999, reason: "not-found" },
			].sort((a, b) => a.id - b.id),
			// VID1's 4 bytes; ZIP1 stays (the twin names it).
			freedBytes: 4,
			pendingBytes: 0,
		});
		expect(await sharedFiles()).not.toContain(sha("VID1"));
		expect(await sharedFiles()).toContain(sha("ZIP1"));
		expect(await sharedFiles()).toContain(sha("IMG1"));
		// The twin still reads; the purged ids read as a collected one: 404.
		const read = (id: number) =>
			fetch(`${base}/shared/${id}`, { headers: { "x-test-user": OWNER } }).then((x) => x.status);
		expect(await read(twin)).toBe(200);
		expect(await read(s.rec)).toBe(404);
		expect(names((await lib("?deleted=1")).body)).toEqual(["notas_login.md"]);
		// Again: nothing changes, each id says why.
		expect((await batch("purge", [s.rec, s.zip])).body).toEqual({
			done: [],
			skipped: [
				{ id: s.rec, reason: "not-found" },
				{ id: s.zip, reason: "not-found" },
			],
			freedBytes: 0,
			pendingBytes: 0,
		});
	});

	it("purge: a content less than an hour old keeps its row (too-recent, retryAfter), never counted as freed", async () => {
		await running("developer", "p-1");
		const fresh = (await share("developer", "recien.zip", "FRESCO")).body.id as number;
		await batch("delete", [fresh]);
		const r = await batch("purge", [fresh]);
		expect(r.body).toMatchObject({ done: [], freedBytes: 0, pendingBytes: 0 });
		const skip = (r.body.skipped as Array<{ id: number; reason: string; retryAfter: string }>)[0];
		expect(skip).toMatchObject({ id: fresh, reason: "too-recent" });
		expect(Date.parse(skip.retryAfter)).toBeGreaterThan(Date.now() + 50 * 60 * 1000);
		expect(await sharedFiles()).toContain(sha("FRESCO"));
		expect(names((await lib("?deleted=1")).body)).toContain("recien.zip");
		// Once old enough, it goes.
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		await fs.utimes(path.join(root, ".shared", sha("FRESCO")), old, old);
		expect((await batch("purge", [fresh])).body).toMatchObject({ done: [fresh], freedBytes: 6 });
	});

	it("purge: the person only; another owner's project is a 404; bad ids are 400", async () => {
		const s = await seed();
		await batch("delete", [s.rec]);
		const agent = await fetch(`${base}/projects/p-1/shared/purge`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${sessionToken("developer")}`,
			},
			body: JSON.stringify({ ids: [s.rec] }),
		});
		expect(agent.status).toBe(403);
		expect((await batch("purge", [s.rec], "p-x")).status).toBe(404);
		expect((await batch("purge", [])).status).toBe(400);
		expect(names((await lib("?deleted=1")).body)).toContain("grabacion-login.webm");
	});

	it("the filtered page, its count, the space and the facets go by an index", async () => {
		const { libraryWhere } = await import("./shared.js");
		const plan = (sql: string, params: Array<string | number>) =>
			(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
				.map((r) => r.detail)
				.join(" | ");
		for (const deleted of [false, true]) {
			const w = libraryWhere(
				{ q: "login", kind: "video", author: "developer", topic: CONV, deleted },
				OWNER,
				"p-1",
			);
			const idx = deleted ? "idx_shared_files_deleted" : "idx_shared_files_project";
			const page = plan(
				`SELECT s.*, c.title AS conversation_title FROM shared_files s
				 LEFT JOIN conversations c ON c.id = s.conversation_id AND c.owner_user_id = s.owner_user_id
				 WHERE ${w.sql} AND s.id < ? ORDER BY s.id DESC LIMIT ?`,
				[...w.params, 1e9, 51],
			);
			expect(page).toMatch(
				new RegExp(
					`SEARCH s USING INDEX ${idx} \\(owner_user_id=\\? AND project_id=\\? AND id<\\?\\)`,
				),
			);
			expect(page).not.toMatch(/TEMP B-TREE|SCAN/);
			const count = plan(`SELECT COUNT(*) AS n FROM shared_files s WHERE ${w.sql}`, w.params);
			expect(count).toMatch(new RegExp(`USING INDEX ${idx}`));
			expect(count).not.toMatch(/SCAN/);
		}
		const space = plan(
			`SELECT
				(SELECT COALESCE(SUM(size), 0) FROM shared_files
				 WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NULL) AS used,
				(SELECT COALESCE(SUM(size), 0) FROM shared_files
				 WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NOT NULL) AS deleted`,
			[OWNER, "p-1", OWNER, "p-1"],
		);
		expect(space).toMatch(/idx_shared_files_project/);
		expect(space).toMatch(/idx_shared_files_deleted/);
		expect(space).not.toMatch(/SCAN shared_files/);
	});
});
