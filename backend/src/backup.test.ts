/**
 * backup.test.ts — backup and restore against real files: the database
 * through the real module's schema, tar for the workspaces.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// No imported helpers inside vi.hoisted — it runs before every import in
// this file is initialised (same trap dockerManager.uploads.test.ts
// documents). Plain string + Node globals only; the dir is created in
// beforeAll below.
const WORKSPACE_ROOT = vi.hoisted(() => {
	const dir = `/tmp/st-backup-ws-${process.pid}-${Date.now()}`;
	process.env.WORKSPACE_ROOT = dir;
	// Base64 key so decryptSecret has something to chew on in the
	// key-check tests (value irrelevant — encryptSecret round-trips).
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
	return dir;
});

import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import { classifyTarStderr, findEncryptedBlob, runBackup, runRestore } from "./backup.js";
import { closeDb, initDb, MIGRATIONS, migrateDb, openDb } from "./db.js";
import { logger } from "./logger.js";
import { _clearKeyCacheForTesting, encryptSecret } from "./secrets.js";

const { DatabaseSync } = createRequire(__filename)("node:sqlite") as typeof import("node:sqlite");
const LATEST = Math.max(...MIGRATIONS.map((m) => m.version));

type Row = Record<string, string | number | null>;
const DEFAULTS: Record<string, (r: Row) => Row> = {
	users: () => ({ username: "owner", password_hash: "x" }),
	sessions: (r) => ({
		user_id: "u1",
		name: String(r.session_id),
		container_name: `st-${r.session_id}`,
		container_id: `c-${r.session_id}`,
	}),
};

/** A migrated, empty database; each test works on its own copy. */
let template: string;
let dbDir: string;
/** The database a backup reads. */
let source: string;
/** Where a restore installs; nothing there until it does. */
let target: string;

function withDb<T>(file: string, fn: (db: DatabaseSyncT) => T): T {
	const db = new DatabaseSync(file);
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
function seed(table: string, rows: Row[], file = source): void {
	withDb(file, (db) => {
		for (const r of rows) {
			const row: Row = { ...DEFAULTS[table]?.(r), ...r };
			const cols = Object.keys(row);
			db.prepare(
				`INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
			).run(...Object.values(row));
		}
	});
}
/**
 * Changes one byte of `key` inside the b-tree page of the `table` index that
 * holds it: the file still opens and its row counts are what they were, and
 * only SQLite's integrity_check sees the index no longer match its table
 * ("row N missing from index"). The damage a sha/size/count check cannot see.
 */
async function damageIndexKey(file: string, table: string, key: string): Promise<void> {
	const { roots, pageSize } = withDb(file, (db) => ({
		roots: (
			db
				.prepare("SELECT rootpage FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
				.all(table) as Array<{
				rootpage: number;
			}>
		).map((r) => r.rootpage),
		pageSize: (db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size,
	}));
	const bytes = await fs.readFile(file);
	const page = roots
		.map((root) => bytes.subarray((root - 1) * pageSize, root * pageSize))
		.find((p) => p.includes(Buffer.from(key)));
	if (!page) throw new Error(`${key} is in no index page of ${table}`);
	const last = page.indexOf(Buffer.from(key)) + key.length - 1;
	page[last] = (page[last]! + 1) & 255;
	await fs.writeFile(file, bytes);
	expect(withDb(file, (db) => db.prepare("PRAGMA integrity_check").all())).not.toEqual([
		{ integrity_check: "ok" },
	]);
	expect(withDb(file, (db) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).all())).not.toEqual([
		{ n: 0 },
	]);
}

const all = (sql: string, file = target) =>
	withDb(file, (db) =>
		db
			.prepare(sql)
			.all()
			.map((r) => ({ ...(r as Row) })),
	);
/** From here on DB_PATH names a file that does not exist: a new host. */
const newHost = () => {
	process.env.DB_PATH = target;
};
/** Databases a restore replaced and kept. */
const replaced = async () =>
	(await fs.readdir(path.dirname(target)))
		.filter((f) => f.startsWith("db.sqlite.replaced-"))
		.map((f) => path.join(path.dirname(target), f));
const manifestOf = async () =>
	JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf-8"));
const patchManifest = async (fn: (m: Awaited<ReturnType<typeof manifestOf>>) => void) => {
	const m = await manifestOf();
	fn(m);
	await fs.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(m));
};

let outDir: string;

/**
 * A run that never reaches afterAll (killed, interrupted, a crashed fork)
 * leaves its /tmp/st-backup-ws-<pid>-<ts> behind: a whole run cleans its own
 * (#382). Its pid is in the name, so one whose process is gone is swept here.
 */
async function sweepStaleRoots(): Promise<void> {
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch (err) {
			// EPERM: it exists, under another user.
			return (err as NodeJS.ErrnoException).code === "EPERM";
		}
	};
	for (const name of await fs.readdir("/tmp").catch(() => [] as string[])) {
		const m = /^st-backup-ws-(\d+)-\d+$/.exec(name);
		if (!m || path.join("/tmp", name) === WORKSPACE_ROOT || alive(Number(m[1]))) continue;
		await fs.rm(path.join("/tmp", name), { recursive: true, force: true });
	}
}

beforeAll(async () => {
	await sweepStaleRoots();
	await fs.mkdir(WORKSPACE_ROOT, { recursive: true });
	template = path.join(mkdtempSync(path.join(os.tmpdir(), "st-backup-tpl-")), "db.sqlite");
	process.env.DB_PATH = template;
	await initDb();
});

afterAll(async () => {
	await fs.rm(path.dirname(template), { recursive: true, force: true });
	await fs.rm(WORKSPACE_ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
	dbDir = mkdtempSync(path.join(os.tmpdir(), "st-backup-db-"));
	source = path.join(dbDir, "source", "db.sqlite");
	target = path.join(dbDir, "target", "db.sqlite");
	await fs.mkdir(path.dirname(source));
	await fs.mkdir(path.dirname(target));
	await fs.copyFile(template, source);
	process.env.DB_PATH = source;
	outDir = mkdtempSync(path.join(os.tmpdir(), "st-backup-out-"));
	// runBackup requires an EMPTY dir; mkdtemp gives us one, but it must
	// not pre-create workspaces/ — runBackup does that itself.
	await fs.rm(outDir, { recursive: true });
});

afterEach(async () => {
	await fs.rm(outDir, { recursive: true, force: true });
	await fs.rm(dbDir, { recursive: true, force: true });
	for (const entry of await fs.readdir(WORKSPACE_ROOT)) {
		await fs.rm(path.join(WORKSPACE_ROOT, entry), { recursive: true, force: true });
	}
});

async function seedWorkspace(sid: string, files: Record<string, string>): Promise<void> {
	for (const [rel, content] of Object.entries(files)) {
		const p = path.join(WORKSPACE_ROOT, rel);
		await fs.mkdir(path.dirname(p), { recursive: true });
		await fs.writeFile(p, content);
	}
	void sid;
}

async function stop(p: ChildProcess): Promise<void> {
	const gone = p.exitCode !== null || p.signalCode !== null;
	const exited = new Promise((ok) => p.once("exit", ok));
	p.kill("SIGKILL");
	if (!gone) await exited;
}

/** Another process with `file` open as the backend has it: one write done, idle since. */
async function holdOpen(file: string, sql: string): Promise<ChildProcess> {
	const p = spawn(process.execPath, [
		"--disable-warning=ExperimentalWarning",
		"-e",
		`const { DatabaseSync } = require("node:sqlite");
		const db = new DatabaseSync(process.argv[1]);
		db.prepare("PRAGMA journal_mode = WAL").all();
		db.exec(process.argv[2]);
		console.log("open");
		setInterval(() => db, 1000);`,
		file,
		sql,
	]);
	await new Promise((ok, ko) => {
		p.stdout.once("data", ok);
		p.once("exit", ko);
	});
	return p;
}

describe("runBackup", () => {
	it("writes a verified database, tars workspaces + uploads, manifest last", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [
			{ session_id: "s1", status: "running" },
			{ session_id: "s2", status: "stopped" },
		]);
		await seedWorkspace("s1", {
			"s1/hello.txt": "hola",
			"s1/sub/deep.txt": "deep",
			".uploads/s1/file.bin": "upload",
		});
		// s2 has no workspace dir at all — must be skipped, not fail.

		const manifest = await runBackup(outDir);

		const snapshot = path.join(outDir, "db.sqlite");
		const bytes = await fs.readFile(snapshot);
		expect(manifest).toMatchObject({
			version: 2,
			schemaVersion: LATEST,
			database: { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
			tables: { users: 1, sessions: 2, templates: 0, schema_migrations: MIGRATIONS.length },
		});
		// One file, not in WAL mode (header bytes 18 and 19), nothing beside it.
		expect([bytes[18], bytes[19]]).toEqual([1, 1]);
		expect((await fs.readdir(outDir)).sort()).toEqual(["db.sqlite", "manifest.json", "workspaces"]);
		expect(manifest.workspaces.s1?.fileCount).toBeGreaterThanOrEqual(3);
		expect(manifest.workspaces.s2).toBeUndefined();
		const listing = execFileSync("tar", [
			"-tzf",
			path.join(outDir, "workspaces", "s1.tar.gz"),
		]).toString();
		expect(listing).toContain("s1/hello.txt");
		expect(listing).toContain(".uploads/s1/file.bin");
		expect(await manifestOf()).toEqual(manifest);
	});

	it("a database that does not verify fails the backup: no manifest", async () => {
		seed("users", [{ id: "u1" }]);
		withDb(source, (db) => {
			db.exec("PRAGMA foreign_keys = OFF");
			db.exec("INSERT INTO session_configs (session_id) VALUES ('nobody')");
		});
		await expect(runBackup(outDir)).rejects.toThrow(/foreign_key_check: 1 violation/);
		expect(existsSync(path.join(outDir, "manifest.json"))).toBe(false);
	});

	it("a database whose index does not match its table fails the backup: no manifest", async () => {
		seed("users", [{ id: "u-integrity", username: "integrity-probe" }]);
		await damageIndexKey(source, "users", "integrity-probe");
		await expect(runBackup(outDir)).rejects.toThrow(/integrity_check failed/);
		expect(existsSync(path.join(outDir, "manifest.json"))).toBe(false);
	});

	it("a missing database is an error and is not created", async () => {
		newHost();
		await expect(runBackup(outDir)).rejects.toThrow();
		expect(existsSync(target)).toBe(false);
		expect(existsSync(path.join(outDir, "manifest.json"))).toBe(false);
	});

	it("while another process writes without pause: one instant of it, whole", async () => {
		// Each transaction adds one row to each of two tables.
		const writer = spawn(process.execPath, [
			"--disable-warning=ExperimentalWarning",
			"-e",
			`const { DatabaseSync } = require("node:sqlite");
			const db = new DatabaseSync(process.argv[1]);
			db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000");
			const u = db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)");
			const g = db.prepare("INSERT INTO templates (id, owner_user_id, name, config) VALUES (?, ?, 'n', '{}')");
			for (let i = 0; ; i++) {
				db.exec("BEGIN IMMEDIATE");
				u.run("w" + i, "w" + i, "x".repeat(500));
				g.run("t" + i, "w" + i);
				db.exec("COMMIT");
				if (i === 200) console.log("going");
			}`,
			source,
		]);
		try {
			await new Promise((ok, ko) => {
				writer.stdout.once("data", ok);
				writer.once("exit", ko);
			});
			const m1 = await runBackup(outDir);
			const m2 = await runBackup(path.join(outDir, "..", `${path.basename(outDir)}-2`));
			for (const m of [m1, m2]) {
				expect(m.tables.users).toBeGreaterThan(200);
				expect(m.tables.users).toBe(m.tables.templates);
			}
			expect(m2.tables.users).toBeGreaterThan(m1.tables.users!);
		} finally {
			await stop(writer);
			await fs.rm(`${outDir}-2`, { recursive: true, force: true });
		}
	});

	it("refuses a non-empty output dir", async () => {
		await fs.mkdir(outDir, { recursive: true });
		await fs.writeFile(path.join(outDir, "junk"), "x");
		await expect(runBackup(outDir)).rejects.toThrow(/not empty/);
	});
});

describe("backup permissions (#562)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});
	async function entries(
		dir: string,
	): Promise<Array<{ p: string; dir: boolean; mode: number; gid: number }>> {
		const out: Array<{ p: string; dir: boolean; mode: number; gid: number }> = [];
		const walk = async (p: string) => {
			const st = await fs.lstat(p);
			out.push({
				p: path.relative(dir, p) || ".",
				dir: st.isDirectory(),
				mode: st.mode & 0o7777,
				gid: st.gid,
			});
			if (st.isDirectory()) for (const n of await fs.readdir(p)) await walk(path.join(p, n));
		};
		await walk(dir);
		return out;
	}
	async function fullBackup(dir = outDir): Promise<void> {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "stopped" }]);
		await seedWorkspace("s1", { "s1/hello.txt": "hola" });
		await runBackup(dir);
	}
	// The group mode is for dailies only: the name the cron rotates and mirrors.
	const daily = () => path.join(outDir, "2026-11-10T08-17-01-903Z");
	const supplementaryGid = () => {
		const primary = process.getgid?.() ?? 0;
		return (process.getgroups?.() ?? []).find((g) => g !== primary) ?? primary;
	};

	it("without BACKUP_GROUP_GID every entry is 0700/0600: nothing for group or others", async () => {
		vi.stubEnv("BACKUP_GROUP_GID", "");
		await fullBackup();
		const all = await entries(outDir);
		expect(all.some((e) => e.p.endsWith(".tar.gz"))).toBe(true);
		expect(all.some((e) => e.p === "manifest.json")).toBe(true);
		for (const e of all) expect([e.p, e.mode]).toEqual([e.p, e.dir ? 0o700 : 0o600]);
	});

	it("with BACKUP_GROUP_GID every entry of a daily is 0750/0640 in that group", async () => {
		// A supplementary group when the runner has one (CI does), so a missing
		// chown shows; and a 077 umask, under which every create lands at
		// 0700/0600, so a missing chmod shows on every single entry.
		const gid = supplementaryGid();
		vi.stubEnv("BACKUP_GROUP_GID", String(gid));
		const prev = process.umask(0o077);
		try {
			await fullBackup(daily());
		} finally {
			process.umask(prev);
		}
		for (const e of await entries(daily())) {
			expect([e.p, e.mode, e.gid]).toEqual([e.p, e.dir ? 0o750 : 0o640, gid]);
		}
	});

	it("with BACKUP_GROUP_GID a backup that is not a daily (pre-*) stays 0700/0600, group untouched", async () => {
		const gid = supplementaryGid();
		vi.stubEnv("BACKUP_GROUP_GID", String(gid));
		const pre = path.join(outDir, "pre-2a676db-20261110T150000Z");
		const prev = process.umask(0o022);
		try {
			await fullBackup(pre);
		} finally {
			process.umask(prev);
		}
		const primary = process.getgid?.() ?? 0;
		for (const e of await entries(pre)) {
			expect([e.p, e.mode]).toEqual([e.p, e.dir ? 0o700 : 0o600]);
			if (gid !== primary) expect([e.p, e.gid]).not.toEqual([e.p, gid]);
		}
	});

	it("a first pre-* backup that creates .backups gives it the group mode, not root-only", async () => {
		const gid = supplementaryGid();
		vi.stubEnv("BACKUP_GROUP_GID", String(gid));
		const parent = path.join(outDir, ".backups");
		await fullBackup(path.join(parent, "pre-abc"));
		const st = await fs.lstat(parent);
		expect([st.mode & 0o7777, st.gid]).toEqual([0o750, gid]);
		expect((await fs.lstat(path.join(parent, "pre-abc"))).mode & 0o7777).toBe(0o700);
	});

	it("a malformed BACKUP_GROUP_GID refuses before anything is created", async () => {
		vi.stubEnv("BACKUP_GROUP_GID", "backup");
		await expect(runBackup(outDir)).rejects.toThrow(/numeric group id/);
		await expect(fs.access(outDir)).rejects.toThrow();
	});

	it("secures the parent it creates, and leaves an existing parent alone", async () => {
		vi.stubEnv("BACKUP_GROUP_GID", "");
		const parent = path.join(outDir, ".backups");
		await runBackup(path.join(parent, "a"));
		expect((await fs.lstat(parent)).mode & 0o7777).toBe(0o700);
		await fs.chmod(parent, 0o755);
		await runBackup(path.join(parent, "b"));
		expect((await fs.lstat(parent)).mode & 0o7777).toBe(0o755);
		expect((await fs.lstat(path.join(parent, "b"))).mode & 0o7777).toBe(0o700);
	});

	it("refuses an outDir owned by someone else", async () => {
		vi.stubEnv("BACKUP_GROUP_GID", "");
		await fs.mkdir(outDir);
		const me = process.getuid?.() ?? 0;
		const spy = vi.spyOn(process, "getuid").mockReturnValue(me + 1);
		try {
			await expect(runBackup(outDir)).rejects.toThrow(/not owned by uid/);
		} finally {
			spy.mockRestore();
		}
		expect(await fs.readdir(outDir)).toEqual([]);
	});

	it("warns when the parent is open to others but the output is root-only", async () => {
		const parent = path.join(outDir, ".backups");
		await fs.mkdir(parent, { recursive: true });
		await fs.chmod(parent, 0o755);
		const warn = vi.spyOn(logger, "warn");
		try {
			vi.stubEnv("BACKUP_GROUP_GID", "");
			await runBackup(path.join(parent, "a"));
			expect(
				warn.mock.calls.some((c) =>
					/readable by others but BACKUP_GROUP_GID is unset/.test(String(c[0])),
				),
			).toBe(true);
			warn.mockClear();
			vi.stubEnv("BACKUP_GROUP_GID", String(process.getgid?.() ?? 0));
			await runBackup(path.join(parent, "b"));
			expect(warn.mock.calls.some((c) => /BACKUP_GROUP_GID is unset/.test(String(c[0])))).toBe(
				false,
			);
		} finally {
			warn.mockRestore();
		}
	});

	it("a secured backup restores as before", async () => {
		vi.stubEnv("BACKUP_GROUP_GID", "");
		await fullBackup();
		newHost();
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"), { recursive: true });
		await runRestore(outDir);
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);
		expect(await fs.readFile(path.join(WORKSPACE_ROOT, "s1", "hello.txt"), "utf-8")).toBe("hola");
	});
});

describe("push_subscriptions (#560)", () => {
	const SUB = {
		id: "p1",
		user_id: "u1",
		endpoint: "https://push.example/send/abc",
		p256dh: "BPub",
		auth: "secret-auth",
		created_at: "2026-11-01 10:00:00",
	};
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	async function backupWithSub(vapid: string | undefined): Promise<void> {
		seed("users", [{ id: "u1" }]);
		seed("push_subscriptions", [SUB]);
		vi.stubEnv("VAPID_PUBLIC_KEY", vapid ?? "");
		await runBackup(outDir);
		newHost();
	}
	const pushWarnings = (warn: { mock: { calls: unknown[][] } }) =>
		warn.mock.calls.map((c) => String(c[0])).filter((m) => /another VAPID key/.test(m));

	it("round-trips, with the backup's VAPID public key in the manifest", async () => {
		await backupWithSub("BKeyA");
		const m = await manifestOf();
		expect(m.tables.push_subscriptions).toBe(1);
		expect(m.vapidPublicKey).toBe("BKeyA");
		await runRestore(outDir);
		expect(all("SELECT * FROM push_subscriptions")).toEqual([expect.objectContaining(SUB)]);
	});

	it("warns when the subscriptions were created for another VAPID key, and still restores them", async () => {
		await backupWithSub("BKeyA");
		const warn = vi.spyOn(logger, "warn");
		try {
			vi.stubEnv("VAPID_PUBLIC_KEY", "BKeyB");
			await runRestore(outDir, { force: true });
			expect(pushWarnings(warn)).toHaveLength(1);
			expect(pushWarnings(warn)[0]).toMatch(/VAPID_PUBLIC_KEY differs/);
			expect(all("SELECT id FROM push_subscriptions")).toEqual([{ id: "p1" }]);

			warn.mockClear();
			vi.stubEnv("VAPID_PUBLIC_KEY", "");
			await runRestore(outDir, { force: true });
			expect(pushWarnings(warn)[0]).toMatch(
				/VAPID is not configured here, so nothing will be sent/,
			);

			warn.mockClear();
			vi.stubEnv("VAPID_PUBLIC_KEY", "BKeyA");
			await runRestore(outDir, { force: true });
			expect(pushWarnings(warn)).toHaveLength(0);
		} finally {
			warn.mockRestore();
		}
	});

	it("does not warn about keys when the backup recorded none", async () => {
		await backupWithSub(undefined);
		const warn = vi.spyOn(logger, "warn");
		try {
			vi.stubEnv("VAPID_PUBLIC_KEY", "BKeyB");
			await runRestore(outDir);
			expect(pushWarnings(warn)).toHaveLength(0);
		} finally {
			warn.mockRestore();
		}
	});
});

describe("runRestore", () => {
	async function makeBackup(): Promise<void> {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "running" }]);
		await seedWorkspace("s1", { "s1/hello.txt": "hola" });
		await runBackup(outDir);
		// Wipe the "source" workspace so extraction is observable.
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"), { recursive: true });
		newHost();
	}

	it("base and workspaces (.st/acp included) come back together, sessions stopped, and nothing to migrate", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [
			{ session_id: "s1", status: "running" },
			{ session_id: "s2", status: "terminated" },
		]);
		seed("acp_agents", [
			{
				agent_id: "a1",
				session_id: "s1",
				owner_user_id: "u1",
				name: "dev",
				runtime: "r",
				model: "m",
			},
		]);
		await seedWorkspace("s1", {
			"s1/hello.txt": "hola",
			"s1/.st/acp/session.json": '{"id":"x"}',
			"s1/.st/acp/msg-7.log": "line\n",
		});
		// Some history and a deletion: AUTOINCREMENT must not go back.
		withDb(source, (db) => {
			const m = db.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state) VALUES ('u1', 'owner', 'dev', 'request', ?, 'done')",
			);
			m.run("uno");
			m.run("dos");
			db.exec("DELETE FROM agent_messages WHERE id = 2");
		});
		await runBackup(outDir);
		const before = all("SELECT * FROM agent_messages", source);
		const ledger = all("SELECT * FROM schema_migrations ORDER BY version", source);
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"), { recursive: true });
		newHost();

		await runRestore(outDir);

		expect((await fs.readdir(path.dirname(target))).sort()).toEqual(["db.sqlite"]);
		expect(all("SELECT session_id, status, container_id FROM sessions ORDER BY 1")).toEqual([
			{ session_id: "s1", status: "stopped", container_id: null },
			{ session_id: "s2", status: "terminated", container_id: "c-s2" },
		]);
		expect(all("SELECT * FROM agent_messages")).toEqual(before);
		const ws = (f: string) => fs.readFile(path.join(WORKSPACE_ROOT, "s1", f), "utf-8");
		expect(await ws("hello.txt")).toBe("hola");
		expect(await ws(".st/acp/session.json")).toBe('{"id":"x"}');
		expect(await ws(".st/acp/msg-7.log")).toBe("line\n");

		// As the server starts.
		await openDb({ path: target });
		try {
			await migrateDb();
		} finally {
			await closeDb();
		}
		expect(all("SELECT * FROM schema_migrations ORDER BY version")).toEqual(ledger);
		expect(all("SELECT seq FROM sqlite_sequence WHERE name = 'agent_messages'")).toEqual([
			{ seq: 2 },
		]);
	});

	it("tarballs are gzip level 1 (#1730) and restore byte for byte", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "running" }]);
		const body = "línea de código\n".repeat(4096);
		await seedWorkspace("s1", { "s1/src/a.ts": body, "s1/hello.txt": "hola" });
		await runBackup(outDir);
		// XFL, byte 8 of the gzip header: 4 = fastest (-1); tar -z's level 6 writes 0.
		const tarball = await fs.readFile(path.join(outDir, "workspaces", "s1.tar.gz"));
		expect([tarball[0], tarball[1], tarball[8]]).toEqual([0x1f, 0x8b, 4]);
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"), { recursive: true });
		newHost();

		await runRestore(outDir);

		const ws = (f: string) => fs.readFile(path.join(WORKSPACE_ROOT, "s1", f), "utf-8");
		expect(await ws("src/a.ts")).toBe(body);
		expect(await ws("hello.txt")).toBe("hola");
	});

	it("refuses a backup newer than this code, a pre-4C one and an unknown manifest", async () => {
		await makeBackup();
		await patchManifest((m) => {
			m.schemaVersion = LATEST + 1;
		});
		await noWrites(() => runRestore(outDir), /is NEWER than this code's/);
		await patchManifest((m) => {
			m.version = 1;
		});
		await noWrites(() => runRestore(outDir), /tagged `pre-4c`/);
		await patchManifest((m) => {
			m.version = 3;
		});
		await noWrites(() => runRestore(outDir), /not a backup manifest this code understands/);
	});

	it("refuses a dir without manifest.json (interrupted backup)", async () => {
		await fs.mkdir(outDir, { recursive: true });
		await expect(runRestore(outDir)).rejects.toThrow(/manifest\.json/);
	});

	it("an existing database is replaced only with --force: none of its rows stay", async () => {
		await makeBackup();
		await fs.copyFile(template, target);
		seed("users", [{ id: "other", username: "other" }], target);
		await noWrites(() => runRestore(outDir), /not empty .* --force/s);
		const info = vi.spyOn(logger, "info");
		await runRestore(outDir, { force: true });
		const logged = info.mock.calls.map((c) => String(c[0])).join("\n");
		info.mockRestore();
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);
		// …in the live file: the replaced one is kept whole, and named.
		const [kept, ...more] = await replaced();
		expect(more).toEqual([]);
		expect(all("SELECT id FROM users", kept)).toEqual([{ id: "other" }]);
		expect(all("PRAGMA integrity_check", kept)).toEqual([{ integrity_check: "ok" }]);
		expect(logged).toContain(`kept as ${kept}`);
	});

	it("a rename that fails leaves the database live, under one name", async () => {
		await makeBackup();
		await fs.copyFile(template, target);
		const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("EIO"));
		try {
			await expect(runRestore(outDir, { force: true })).rejects.toThrow("EIO");
		} finally {
			rename.mockRestore();
		}
		expect(await fs.readdir(path.dirname(target))).toEqual(["db.sqlite"]);
	});

	it("leaves nothing of the previous installation: a killed writer's -wal and -shm are gone", async () => {
		await makeBackup();
		await fs.copyFile(template, target);
		const writer = await holdOpen(
			target,
			"INSERT INTO users (id, username, password_hash) VALUES ('wal', 'wal', 'x')",
		);
		await stop(writer);
		expect(existsSync(`${target}-wal`)).toBe(true);
		await runRestore(outDir, { force: true });
		const [kept] = await replaced();
		expect((await fs.readdir(path.dirname(target))).sort()).toEqual([
			"db.sqlite",
			path.basename(kept!),
		]);
		// What was only in the -wal is in the kept file.
		expect(all("SELECT id FROM users", kept)).toEqual([{ id: "wal" }]);
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);

		// A -wal with no database beside it would be replayed into the new one.
		const orphan = path.join(dbDir, "orphan.sqlite");
		await fs.copyFile(template, orphan);
		const w2 = await holdOpen(
			orphan,
			"INSERT INTO users (id, username, password_hash) VALUES ('wal', 'wal', 'x')",
		);
		await stop(w2);
		await fs.rm(target);
		await fs.rm(kept!);
		await fs.copyFile(`${orphan}-wal`, `${target}-wal`);
		await noWrites(() => runRestore(outDir), /--force/);
		await runRestore(outDir, { force: true });
		expect(await fs.readdir(path.dirname(target))).toEqual(["db.sqlite"]);
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);
	});

	it("refuses while another process has the database open, idle, with and without --force", async () => {
		await makeBackup();
		await fs.copyFile(template, target);
		const backend = await holdOpen(
			target,
			"INSERT INTO users (id, username, password_hash) VALUES ('live', 'live', 'x')",
		);
		try {
			await noWrites(() => runRestore(outDir), /--force/);
			await noWrites(() => runRestore(outDir, { force: true }), /is open in another process/);
			expect(all("SELECT id FROM users")).toEqual([{ id: "live" }]);
		} finally {
			await stop(backend);
		}
		await runRestore(outDir, { force: true });
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);
	});

	it("refuses while the real module has the database open, with --force", async () => {
		await makeBackup();
		await fs.copyFile(template, target);
		await openDb({ path: target });
		try {
			await noWrites(() => runRestore(outDir, { force: true }), /is open in another process/);
		} finally {
			await closeDb();
		}
		await runRestore(outDir, { force: true });
	});

	it("a target that is not a database: says what to do by hand, with --force too", async () => {
		await makeBackup();
		await fs.writeFile(target, "this is not a database ".repeat(100));
		await noWrites(
			() => runRestore(outDir, { force: true }),
			/cannot tell whether .* errcode 26.*move that file .* by hand/s,
		);
	});

	it("nobody can open the target while its workspaces are being extracted", async () => {
		await makeBackup();
		await fs.copyFile(template, target);
		const info = vi.spyOn(logger, "info");
		let seen: unknown = null;
		info.mockImplementation((m: unknown) => {
			if (!/^\[restore\] workspace s1/.test(String(m))) return;
			try {
				execFileSync(
					process.execPath,
					[
						"-e",
						'new (require("node:sqlite").DatabaseSync)(process.argv[1]).prepare("PRAGMA journal_mode = WAL").all()',
						target,
					],
					{ stdio: "pipe" },
				);
				seen = "opened";
			} catch (err) {
				seen = String((err as { stderr: Buffer }).stderr);
			}
		});
		try {
			await runRestore(outDir, { force: true });
		} finally {
			info.mockRestore();
		}
		expect(seen).toMatch(/database is locked/);
	});

	it("a restore that fails while extracting installs no database on a new host", async () => {
		await makeBackup();
		// A file where the workspace's directory goes.
		await fs.writeFile(path.join(WORKSPACE_ROOT, "s1"), "");
		await fs.chmod(WORKSPACE_ROOT, 0o500);
		try {
			await expect(runRestore(outDir)).rejects.toThrow();
		} finally {
			await fs.chmod(WORKSPACE_ROOT, 0o700);
		}
		expect(await fs.readdir(path.dirname(target))).toEqual([]);
		// The same command is the way forward.
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"));
		await runRestore(outDir);
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);
	});

	it.each([
		[
			"one byte changed",
			async (f: string) => {
				const b = await fs.readFile(f);
				b[b.length - 10] = (b[b.length - 10]! + 1) & 255;
				await fs.writeFile(f, b);
			},
			/sha256/,
		],
		["cut short", (f: string) => fs.truncate(f, 8192), /is 8192 bytes, the manifest says/],
		["missing", (f: string) => fs.rm(f), /database was refused/],
		[
			"with a -wal beside it",
			(f: string) => fs.writeFile(`${f}-wal`, "x"),
			/db\.sqlite-wal is next to/,
		],
	])("a snapshot that is not the manifest's (%s) refuses before any write", async (_n, damage, error) => {
		await makeBackup();
		await damage(path.join(outDir, "db.sqlite"));
		await noWrites(() => runRestore(outDir), error);
	});

	it("a manifest that counts other rows refuses before any write", async () => {
		await makeBackup();
		await patchManifest((m) => {
			m.tables.users = 2;
		});
		await noWrites(() => runRestore(outDir), /users: 1 row\(s\), the manifest says 2/);
	});

	it("a snapshot the manifest describes but SQLite finds damaged refuses before any write", async () => {
		seed("users", [{ id: "u-integrity", username: "integrity-probe" }]);
		await runBackup(outDir);
		newHost();
		const snapshot = path.join(outDir, "db.sqlite");
		await damageIndexKey(snapshot, "users", "integrity-probe");
		const bytes = await fs.readFile(snapshot);
		await patchManifest((m) => {
			m.database.sha256 = createHash("sha256").update(bytes).digest("hex");
			m.database.bytes = bytes.length;
		});
		await noWrites(() => runRestore(outDir), /integrity_check failed/);
	});

	it("aborts before any write when the key can't decrypt a sampled secret — even with --force", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "stopped" }]);
		const blob = encryptSecret("super-secret");
		seed("session_configs", [
			{
				session_id: "s1",
				env_vars_json: JSON.stringify([{ name: "K", type: "secret", ...blob }]),
			},
		]);
		await runBackup(outDir);
		newHost();
		const key = process.env.SECRETS_ENCRYPTION_KEY;
		process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
		_clearKeyCacheForTesting();
		try {
			await noWrites(() => runRestore(outDir, { force: true }), /SECRETS_ENCRYPTION_KEY/);
		} finally {
			process.env.SECRETS_ENCRYPTION_KEY = key;
			_clearKeyCacheForTesting();
		}
		await runRestore(outDir);
		expect(all("SELECT id FROM users")).toEqual([{ id: "u1" }]);
	});

	it("samples the project secrets (#892) too: a key that can't decrypt them aborts before any write", async () => {
		seed("users", [{ id: "u1" }]);
		seed("projects", [
			{
				project_id: "p1",
				owner_user_id: "u1",
				name: "P",
				client_request_id: "c",
				request_hash: "h",
			},
		]);
		const blob = encryptSecret("demo-password");
		seed("project_secrets", [{ project_id: "p1", owner_user_id: "u1", name: "DEMO", ...blob }]);
		await runBackup(outDir);
		newHost();
		const key = process.env.SECRETS_ENCRYPTION_KEY;
		process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
		_clearKeyCacheForTesting();
		try {
			await noWrites(() => runRestore(outDir, { force: true }), /SECRETS_ENCRYPTION_KEY/);
		} finally {
			process.env.SECRETS_ENCRYPTION_KEY = key;
			_clearKeyCacheForTesting();
		}
		await runRestore(outDir);
		expect(all("SELECT name, ciphertext FROM project_secrets")).toEqual([
			{ name: "DEMO", ciphertext: blob.ciphertext },
		]);
	});

	it("rejects a tampered workspace tarball with out-of-scope paths", async () => {
		await makeBackup();
		// Craft a tarball whose entries escape the sid prefix.
		const evilDir = mkdtempSync(path.join(os.tmpdir(), "st-evil-"));
		await fs.mkdir(path.join(evilDir, "other"), { recursive: true });
		await fs.writeFile(path.join(evilDir, "other", "planted.txt"), "evil");
		execFileSync("tar", [
			"-czf",
			path.join(outDir, "workspaces", "s1.tar.gz"),
			"-C",
			evilDir,
			"other",
		]);
		await expect(runRestore(outDir)).rejects.toThrow(/out-of-scope/);
		await fs.rm(evilDir, { recursive: true, force: true });
	});

	// What the backup's own files can tell is decided before the first write,
	// so a damaged backup never leaves one half restored.
	const dirState = async () => {
		const out: string[] = [];
		for (const d of [path.dirname(target), WORKSPACE_ROOT]) {
			for (const e of (await fs.readdir(d)).sort()) {
				const st = await fs.lstat(path.join(d, e));
				// A reader may touch -wal and -shm; the database and the rest may not change.
				out.push(/-(wal|shm)$/.test(e) ? e : `${e} ${st.ino} ${st.size} ${st.mtimeMs}`);
			}
		}
		return out;
	};
	async function noWrites(run: () => Promise<void>, error: RegExp): Promise<void> {
		const before = await dirState();
		await expect(run()).rejects.toThrow(error);
		expect(await dirState()).toEqual(before);
	}

	it("a tampered workspace tarball refuses before any write", async () => {
		await makeBackup();
		const evilDir = mkdtempSync(path.join(os.tmpdir(), "st-evil-"));
		await fs.mkdir(path.join(evilDir, "other"), { recursive: true });
		execFileSync("tar", [
			"-czf",
			path.join(outDir, "workspaces", "s1.tar.gz"),
			"-C",
			evilDir,
			"other",
		]);
		await noWrites(() => runRestore(outDir), /out-of-scope/);
		await fs.rm(evilDir, { recursive: true, force: true });
	});

	it("`..` inside a file name is not a path segment: backed up and restored", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "stopped" }]);
		const files = {
			"s1/a..b.patch": "in the workspace",
			"s1/..d/...": "dots at the edges",
			".uploads/s1/a..b.patch": "uploaded",
		};
		await seedWorkspace("s1", files);
		// A hard link's target is read from the listing too.
		await fs.link(
			path.join(WORKSPACE_ROOT, "s1", "a..b.patch"),
			path.join(WORKSPACE_ROOT, "s1", "c..d.patch"),
		);
		await runBackup(outDir);
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"), { recursive: true });
		await fs.rm(path.join(WORKSPACE_ROOT, ".uploads", "s1"), { recursive: true });
		newHost();
		await runRestore(outDir);
		for (const [f, body] of Object.entries(files)) {
			expect(await fs.readFile(path.join(WORKSPACE_ROOT, f), "utf8")).toBe(body);
		}
		const ino = async (f: string) => (await fs.lstat(path.join(WORKSPACE_ROOT, "s1", f))).ino;
		expect(await ino("c..d.patch")).toBe(await ino("a..b.patch"));
	});

	it.each([
		["s1/../x", /non-canonical member/],
		["s1/..", /non-canonical member/],
		[".uploads/s1/../s2/x", /non-canonical member/],
		["../s1/x", /out-of-scope/],
		["..", /out-of-scope/],
	])("a member %s refuses before any write", async (member, error) => {
		await makeBackup();
		const src = mkdtempSync(path.join(os.tmpdir(), "st-evil-"));
		await fs.writeFile(path.join(src, "evil"), "evil");
		const tar = path.join(outDir, "workspaces", "s1.tar.gz");
		execFileSync("tar", ["-czPf", tar, "-C", src, `--transform=s|^evil$|${member}|`, "evil"]);
		expect(execFileSync("tar", ["-tzPf", tar], { encoding: "utf8" })).toBe(`${member}\n`);
		await noWrites(() => runRestore(outDir), error);
		await fs.rm(src, { recursive: true, force: true });
	});

	it("a truncated workspace tarball refuses before any write", async () => {
		await makeBackup();
		const tar = path.join(outDir, "workspaces", "s1.tar.gz");
		const bytes = await fs.readFile(tar);
		await fs.writeFile(tar, bytes.subarray(0, Math.floor(bytes.length / 2)));
		await noWrites(() => runRestore(outDir), /./);
	});

	it("a workspace the manifest lists without its tarball refuses before any write", async () => {
		await makeBackup();
		await fs.rm(path.join(outDir, "workspaces", "s1.tar.gz"));
		await noWrites(
			() => runRestore(outDir),
			/s1\.tar\.gz is in the manifest but not in the backup/,
		);
	});

	// tar makes a hard link with link(2) against whatever the target names
	// under WORKSPACE_ROOT: a member `s1/x link to s2/secret` would put the
	// OTHER session's file, same inode, inside s1's bind mount.
	it("a hard link to a file that is not in the tarball refuses before any write, and links nothing", async () => {
		await makeBackup();
		const src = mkdtempSync(path.join(os.tmpdir(), "st-evil-hl-"));
		await fs.mkdir(path.join(src, "s1"));
		await fs.mkdir(path.join(src, "s2"));
		await fs.writeFile(path.join(src, "s2", "secret"), "x");
		await fs.link(path.join(src, "s2", "secret"), path.join(src, "s1", "x"));
		// s2 first, so s1/x is the link member; then s2 is taken out of the archive.
		const plain = path.join(src, "evil.tar");
		execFileSync("tar", ["-cf", plain, "-C", src, "s2", "s1"]);
		execFileSync("tar", ["--delete", "-f", plain, "s2"]);
		const tar = path.join(outDir, "workspaces", "s1.tar.gz");
		await fs.writeFile(tar, execFileSync("gzip", ["-c", plain]));
		expect(
			execFileSync("tar", ["-tvzf", tar], { env: { ...process.env, LC_ALL: "C" } }).toString(),
		).toMatch(/^h.* s1\/x link to s2\/secret$/m);
		// The victim, live on the destination.
		await seedWorkspace("s2", { "s2/secret": "theirs" });
		await noWrites(() => runRestore(outDir), /hard link "s1\/x" does not point at an earlier file/);
		expect(await fs.stat(path.join(WORKSPACE_ROOT, "s1", "x")).catch(() => null)).toBeNull();
		expect((await fs.stat(path.join(WORKSPACE_ROOT, "s2", "secret"))).nlink).toBe(1);
		await fs.rm(src, { recursive: true, force: true });
	});

	// "Earlier in the tarball" is not "extracted earlier": the live pass
	// excludes `.st-control` and the revocation markers, so a link to such a
	// member would be made against the destination's LIVE file — or fail the
	// extraction after every table was written (A's review of #670).
	it.each([
		[".st-control/s1/recreate-attempt.json"],
		[".conversations/s1/REVOKED"],
		[".conversations/s1/c1.events.jsonl"],
	])("a hard link to %s — a member, but not the session's content — refuses before any write", async (target) => {
		await makeBackup();
		const src = mkdtempSync(path.join(os.tmpdir(), "st-evil-hl2-"));
		await fs.mkdir(path.join(src, "s1"));
		await fs.mkdir(path.dirname(path.join(src, target)), { recursive: true });
		await fs.writeFile(path.join(src, target), "{}");
		await fs.link(path.join(src, target), path.join(src, "s1", "x"));
		const tar = path.join(outDir, "workspaces", "s1.tar.gz");
		// The target's tree first, so `s1/x` is the link member.
		execFileSync("tar", ["-czf", tar, "-C", src, target.split("/").slice(0, 2).join("/"), "s1"]);
		expect(
			execFileSync("tar", ["-tvzf", tar], { env: { ...process.env, LC_ALL: "C" } }).toString(),
		).toContain(`s1/x link to ${target}`);
		// The destination's live file the link would have been made against.
		await seedWorkspace("s1", { [target]: "live" });
		await noWrites(() => runRestore(outDir), /hard link "s1\/x" does not point at an earlier file/);
		expect((await fs.stat(path.join(WORKSPACE_ROOT, target))).nlink).toBe(1);
		expect(await fs.stat(path.join(WORKSPACE_ROOT, "s1", "x")).catch(() => null)).toBeNull();
		await fs.rm(src, { recursive: true, force: true });
	});

	it("hard links inside a workspace (files and symlinks) back up and restore still linked", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "stopped" }]);
		await seedWorkspace("s1", {
			"s1/a.txt": "same",
			"s1/link to/odd name": "odd",
			"s1/ñandú.txt": "utf-8",
		});
		const ws = path.join(WORKSPACE_ROOT, "s1");
		await fs.link(path.join(ws, "a.txt"), path.join(ws, "b.txt"));
		await fs.link(path.join(ws, "link to", "odd name"), path.join(ws, "link to", "x link to y"));
		await fs.link(path.join(ws, "ñandú.txt"), path.join(ws, "ñandú 2.txt"));
		await fs.symlink("a.txt", path.join(ws, "l1"));
		await fs.link(path.join(ws, "l1"), path.join(ws, "l2"));
		await runBackup(outDir);
		await fs.rm(ws, { recursive: true });
		newHost();
		await runRestore(outDir);
		const ino = async (f: string) => (await fs.lstat(path.join(ws, f))).ino;
		expect(await ino("b.txt")).toBe(await ino("a.txt"));
		expect(await ino("link to/x link to y")).toBe(await ino("link to/odd name"));
		expect(await ino("ñandú 2.txt")).toBe(await ino("ñandú.txt"));
		expect(await ino("l2")).toBe(await ino("l1"));
		expect(await fs.readFile(path.join(ws, "b.txt"), "utf8")).toBe("same");
	});

	it("a tarball that is not the one the manifest counted refuses before any write", async () => {
		await makeBackup();
		// A valid, in-scope tarball of the same session — just not this backup's.
		const src = mkdtempSync(path.join(os.tmpdir(), "st-stale-"));
		await fs.mkdir(path.join(src, "s1"));
		await fs.writeFile(path.join(src, "s1", "older.txt"), "an older copy");
		await fs.writeFile(path.join(src, "s1", "more.txt"), "x");
		execFileSync("tar", ["-czf", path.join(outDir, "workspaces", "s1.tar.gz"), "-C", src, "s1"]);
		await noWrites(
			() => runRestore(outDir),
			/s1\.tar\.gz has 3 entries in \d+ bytes, the manifest says 2 in \d+ — refusing/,
		);
		await fs.rm(src, { recursive: true, force: true });
	});
});

// ── Live-session tar outcomes ──────────────────────────────────────────────
//
// GNU tar's concurrent-change diagnostics can't be produced on demand by a
// real race without flakiness, so a `tar` shim on PATH runs the REAL tar
// first (the archive is genuine) and then, for --create only, sources a
// per-test control snippet that injects tar's stderr/exit status — or
// damages the archive. Everything else (verification, restore) runs the
// real tar untouched.
describe("runBackup with a live workspace", () => {
	let shimDir: string;
	let ctlPath: string;
	let savedPath: string | undefined;

	beforeAll(async () => {
		const realTar = execFileSync("sh", ["-c", "command -v tar"]).toString().trim();
		shimDir = mkdtempSync(path.join(os.tmpdir(), "st-tar-shim-"));
		ctlPath = path.join(shimDir, "ctl.sh");
		await fs.writeFile(
			path.join(shimDir, "tar"),
			`#!/bin/sh\nif [ "$1" = "-I" ] && [ -f "${ctlPath}" ]; then\n\t"${realTar}" "$@" || exit $?\n\t. "${ctlPath}"\nfi\nexec "${realTar}" "$@"\n`,
			{ mode: 0o755 },
		);
		savedPath = process.env.PATH;
		process.env.PATH = `${shimDir}:${savedPath ?? ""}`;
	});

	afterAll(async () => {
		process.env.PATH = savedPath;
		await fs.rm(shimDir, { recursive: true, force: true });
	});

	beforeEach(async () => {
		await fs.rm(ctlPath, { force: true });
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "running" }]);
		await seedWorkspace("s1", {
			"s1/hello.txt": "hola",
			"s1/.claude/projects/p/log.jsonl": "{}\n",
		});
	});

	const inject = (snippet: string): Promise<void> => fs.writeFile(ctlPath, snippet);
	const hasManifest = (): Promise<boolean> =>
		fs.access(path.join(outDir, "manifest.json")).then(
			() => true,
			() => false,
		);

	it("accepts exit 1 when every stderr line is a concurrent change, records it, and restores", async () => {
		await inject(
			"printf 'tar: s1/.claude/projects/p/log.jsonl: file changed as we read it\\n" +
				"tar: s1/.claude/tmp1: File removed before we read it\\n" +
				"tar: s1/big: File shrank by 4096 bytes; padding with zeros\\n' >&2; exit 1\n",
		);

		const manifest = await runBackup(outDir);

		expect(await hasManifest()).toBe(true);
		const ws = manifest.workspaces.s1;
		expect(ws?.fileCount).toBeGreaterThanOrEqual(3);
		expect(ws?.concurrentChanges).toEqual({
			count: 3,
			paths: [
				{ path: "s1/.claude/projects/p/log.jsonl", kind: "changed" },
				{ path: "s1/.claude/tmp1", kind: "removed" },
				{ path: "s1/big", kind: "shrank" },
			],
			truncated: false,
		});
		// Restorable: the real tarball round-trips.
		await fs.rm(path.join(WORKSPACE_ROOT, "s1"), { recursive: true });
		newHost();
		await runRestore(outDir);
		expect(await fs.readFile(path.join(WORKSPACE_ROOT, "s1", "hello.txt"), "utf-8")).toBe("hola");
	});

	it("caps the recorded paths and marks the list truncated", async () => {
		await inject(
			'i=0; while [ $i -lt 150 ]; do echo "tar: s1/f$i: file changed as we read it" >&2; i=$((i+1)); done; exit 1\n',
		);
		const manifest = await runBackup(outDir);
		const cc = manifest.workspaces.s1?.concurrentChanges;
		expect(cc?.count).toBe(150);
		expect(cc?.paths).toHaveLength(100);
		expect(cc?.truncated).toBe(true);
	});

	it("a clean run records no concurrentChanges", async () => {
		const manifest = await runBackup(outDir);
		expect(manifest.workspaces.s1).toBeDefined();
		expect(manifest.workspaces.s1?.concurrentChanges).toBeUndefined();
	});

	it.each([
		[
			"a read error mixed with a concurrent change",
			"printf 'tar: s1/a: file changed as we read it\\ntar: s1/b: Cannot open: Permission denied\\n' >&2; exit 1\n",
		],
		["exit 1 with no diagnostic at all", "exit 1\n"],
		[
			"exit 2 even if every line looks like a concurrent change",
			"printf 'tar: s1/a: file changed as we read it\\n' >&2; exit 2\n",
		],
		["a signal", "kill -TERM $$\n"],
		[
			"exit 1 + concurrent change but a damaged archive",
			"truncate -s 100 \"$4\"; printf 'tar: s1/a: file changed as we read it\\n' >&2; exit 1\n",
		],
	])("fails without a manifest on %s", async (_label, snippet) => {
		await inject(snippet);
		await expect(runBackup(outDir)).rejects.toThrow();
		expect(await hasManifest()).toBe(false);
	});

	// Real tar, real error: an unreadable file is exit 2 ("Cannot open"),
	// never tolerated. Root reads mode-000 files, so the case is moot there.
	it.skipIf(process.getuid?.() === 0)(
		"fails without a manifest on an unreadable file",
		async () => {
			const p = path.join(WORKSPACE_ROOT, "s1", "locked.txt");
			await fs.writeFile(p, "x");
			await fs.chmod(p, 0o000);
			try {
				await expect(runBackup(outDir)).rejects.toThrow(/Cannot open: Permission denied/);
				expect(await hasManifest()).toBe(false);
			} finally {
				await fs.chmod(p, 0o600);
			}
		},
	);
});

// ── Restore extraction errors (#841) ───────────────────────────────────────
//
// A full disk can't be produced on demand, so a `tar` shim runs the real
// tar for everything except an extraction, which prints what GNU tar prints
// on ENOSPC — one line per member, far past Node's default 1 MiB buffer,
// which once turned the cause into "stderr maxBuffer length exceeded".
describe("runRestore when tar fails extracting", () => {
	let shimDir: string;
	let savedPath: string | undefined;

	beforeAll(async () => {
		const realTar = execFileSync("sh", ["-c", "command -v tar"]).toString().trim();
		shimDir = mkdtempSync(path.join(os.tmpdir(), "st-tar-shim-"));
		await fs.writeFile(
			path.join(shimDir, "tar"),
			`#!/bin/sh\nif [ "$1" = "-xzf" ]; then\n\ti=0\n\twhile [ $i -lt 40000 ]; do\n\t\techo "tar: s1/file-$i: Cannot write: No space left on device" >&2\n\t\ti=$((i+1))\n\tdone\n\texit 2\nfi\nexec "${realTar}" "$@"\n`,
			{ mode: 0o755 },
		);
	});

	afterAll(async () => {
		await fs.rm(shimDir, { recursive: true, force: true });
	});

	afterEach(() => {
		process.env.PATH = savedPath;
	});

	it("says what tar said, cut to its first lines", async () => {
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: "s1", status: "stopped" }]);
		await seedWorkspace("s1", { "s1/hello.txt": "hola" });
		await runBackup(outDir);
		newHost();
		savedPath = process.env.PATH;
		process.env.PATH = `${shimDir}:${savedPath ?? ""}`;

		const err = await runRestore(outDir).then(
			() => undefined,
			(e: unknown) => e as Error,
		);
		expect(err?.message).toMatch(/s1\.tar\.gz failed \(exit 2\)/);
		expect(err?.message).toMatch(/s1\/file-0: Cannot write: No space left on device/);
		expect(err?.message).toMatch(/\(… 39995 more lines\)$/);
		expect(err?.message).not.toMatch(/maxBuffer/);
		expect(await fs.readdir(path.dirname(target))).toEqual([]);
	});
});

describe("classifyTarStderr", () => {
	it("recognises only the three concurrent-change diagnostics, whole-line", () => {
		const { changes, unknown } = classifyTarStderr(
			[
				"tar: s1/a: file changed as we read it",
				"tar: s1/b: File removed before we read it",
				"tar: s1/c: File shrank by 12 bytes; padding with zeros",
				"tar: s1/d: Cannot open: Permission denied",
				"tar: s1/e: file changed as we read it (really)",
				"tar: Exiting with failure status due to previous errors",
				"",
			].join("\n"),
		);
		expect(changes.map((c) => c.kind)).toEqual(["changed", "removed", "shrank"]);
		expect(unknown).toHaveLength(3);
	});
});

describe("findEncryptedBlob", () => {
	it("finds a nested ciphertext/iv/tag triple and ignores non-matching shapes", () => {
		expect(findEncryptedBlob({ a: [{ b: { ciphertext: "c", iv: "i", tag: "t" } }] })).toEqual({
			ciphertext: "c",
			iv: "i",
			tag: "t",
		});
		expect(findEncryptedBlob({ ciphertext: "c", iv: 1, tag: "t" })).toBeNull();
		expect(findEncryptedBlob("string")).toBeNull();
		expect(findEncryptedBlob(null)).toBeNull();
	});
});

// ── Leftover capture/control data across a backup and a restore ──────────
// The conversation capture and the container recreation are gone; what they
// left (`.conversations/<sid>`, `.st-control/<sid>`, the revocation markers)
// is data: carried by a backup, never put back into the live tree's control
// places by a restore, and never allowed to smuggle links.
describe("restore of the leftover capture/control data", () => {
	const SID = "a7246fa7-5c1e-4a52-9a5e-2b8f3f1d0c11";
	const live = (...p: string[]) => path.join(WORKSPACE_ROOT, ...p);
	const has = (p: string) =>
		fs.lstat(p).then(
			() => true,
			() => false,
		);
	const CONTROL_FILES: Record<string, string> = {
		"recreate-attempt.json": '{"state":"open"}',
		"relay.enabled": "",
		"defer-skill-seed": "",
		[`capture-attestation.${"7".repeat(64)}.json`]: '{"v":1}',
		"composer/1.json": '{"phase":"active"}',
	};

	async function backupThenLoseWorkspaceRoot(): Promise<void> {
		process.env.DB_PATH = source;
		seed("users", [{ id: "u1" }]);
		seed("sessions", [{ session_id: SID, status: "running" }]);
		await runBackup(outDir);
		for (const e of await fs.readdir(WORKSPACE_ROOT))
			await fs.rm(live(e), { recursive: true, force: true });
		newHost();
	}

	async function seedSource(): Promise<void> {
		const files: Record<string, string> = {
			[`${SID}/notes.md`]: "x",
			[`.conversations/${SID}/c1.events.jsonl`]: '{"seq":1}\n',
			[`.conversations/${SID}/REVOKED`]: '{"id":"r1"}',
			[`.conversations/${SID}/LIFTED`]: '{"lifts":"r1"}',
		};
		for (const [f, c] of Object.entries(CONTROL_FILES)) files[`.st-control/${SID}/${f}`] = c;
		await seedWorkspace(SID, files);
	}

	function evidenceDir(): Promise<string> {
		return fs.readdir(live(".restore-evidence")).then((ev) => {
			expect(ev).toHaveLength(1);
			return live(".restore-evidence", ev[0]!);
		});
	}

	it("the backup carries the event log, the control dir and the markers; restore puts only the event log back live", async () => {
		await seedSource();
		await backupThenLoseWorkspaceRoot();
		const listing = execFileSync("tar", [
			"-tzf",
			path.join(outDir, "workspaces", `${SID}.tar.gz`),
		]).toString();
		expect(listing).toContain(`.conversations/${SID}/c1.events.jsonl`);
		expect(listing).toContain(`.st-control/${SID}/recreate-attempt.json`);

		await runRestore(outDir);

		expect(await fs.readFile(live(SID, "notes.md"), "utf8")).toBe("x");
		expect(await fs.readFile(live(".conversations", SID, "c1.events.jsonl"), "utf8")).toBe(
			'{"seq":1}\n',
		);
		// Nothing of control lands live: no control dir, no revocation marker.
		expect(await has(live(".st-control", SID))).toBe(false);
		expect(await has(live(".conversations", SID, "REVOKED"))).toBe(false);
		expect(await has(live(".conversations", SID, "LIFTED"))).toBe(false);
		// …but nothing is lost: all of it is in the evidence dir, byte for byte.
		const ev = await evidenceDir();
		for (const [f, c] of Object.entries(CONTROL_FILES))
			expect(await fs.readFile(path.join(ev, ".st-control", SID, f), "utf8")).toBe(c);
		expect(await fs.readFile(path.join(ev, ".conversations", SID, "REVOKED"), "utf8")).toBe(
			'{"id":"r1"}',
		);
		expect(await fs.readFile(path.join(ev, ".conversations", SID, "LIFTED"), "utf8")).toBe(
			'{"lifts":"r1"}',
		);
	});

	it("--force over a destination keeps the destination's own control dir and markers byte for byte", async () => {
		await seedSource();
		await backupThenLoseWorkspaceRoot();
		await seedWorkspace(SID, {
			[`.st-control/${SID}/recreate-attempt.json`]: '{"state":"resolved"}',
			[`.conversations/${SID}/REVOKED`]: '{"id":"mine"}',
		});
		await runRestore(outDir, { force: true });
		expect(await fs.readFile(live(".st-control", SID, "recreate-attempt.json"), "utf8")).toBe(
			'{"state":"resolved"}',
		);
		expect(await fs.readFile(live(".conversations", SID, "REVOKED"), "utf8")).toBe('{"id":"mine"}');
		expect(await has(live(".conversations", SID, "LIFTED"))).toBe(false);
		expect(await has(live(".st-control", SID, "relay.enabled"))).toBe(false);
	});

	it("a tarball with a link under the control or conversations dir is refused before anything is extracted", async () => {
		for (const planted of [`.st-control/${SID}/recreate-attempt.json`, `.conversations/${SID}`]) {
			await seedWorkspace(SID, { [`${SID}/a.txt`]: "a" });
			await backupThenLoseWorkspaceRoot();
			const src = mkdtempSync(path.join(os.tmpdir(), "st-evil-ctl-"));
			const outside = mkdtempSync(path.join(os.tmpdir(), "st-outside-"));
			await fs.mkdir(path.join(src, SID), { recursive: true });
			await fs.mkdir(path.dirname(path.join(src, planted)), { recursive: true });
			await fs.writeFile(path.join(outside, "real.json"), "{}");
			await fs.symlink(path.join(outside, "real.json"), path.join(src, planted));
			execFileSync("tar", [
				"-czf",
				path.join(outDir, "workspaces", `${SID}.tar.gz`),
				"-C",
				src,
				SID,
				planted.split("/").slice(0, 2).join("/"),
			]);
			await expect(runRestore(outDir)).rejects.toThrow(/not a plain file or directory/);
			expect(existsSync(target)).toBe(false);
			expect(await has(live(".st-control", SID))).toBe(false);
			expect(await has(live(".conversations", SID))).toBe(false);
			await fs.rm(src, { recursive: true, force: true });
			await fs.rm(outside, { recursive: true, force: true });
			await fs.rm(outDir, { recursive: true, force: true });
		}
	});

	it.each([
		["<sid>//", (sid: string) => `${sid}//`],
		[".uploads/<sid>//", (sid: string) => `.uploads/${sid}//`],
		["<sid>/./", (sid: string) => `${sid}/./`],
		["./<sid>", (sid: string) => `./${sid}`],
	])("a non-canonical member name (%s) is refused — it would dodge the root-type rule", async (_n, nameOf) => {
		await seedWorkspace(SID, { [`${SID}/a.txt`]: "a" });
		await backupThenLoseWorkspaceRoot();
		const src = mkdtempSync(path.join(os.tmpdir(), "st-evil-canon-"));
		const outside = mkdtempSync(path.join(os.tmpdir(), "st-outside-"));
		await fs.mkdir(path.join(src, SID), { recursive: true });
		await fs.mkdir(path.join(src, ".uploads", SID), { recursive: true });
		const lnk = path.join(src, "lnk");
		await fs.symlink(outside, lnk);
		// GNU tar: --transform renames the symlink member to the odd name.
		const odd = nameOf(SID);
		execFileSync("tar", [
			"-czf",
			path.join(outDir, "workspaces", `${SID}.tar.gz`),
			"-C",
			src,
			SID,
			`.uploads/${SID}`,
			`--transform=s,^lnk$,${odd.replace(/,/g, "\\,")},`,
			"lnk",
		]);
		const listing = execFileSync("tar", ["-tzf", path.join(outDir, "workspaces", `${SID}.tar.gz`)])
			.toString()
			.split("\n");
		expect(listing).toContain(odd);
		await expect(runRestore(outDir)).rejects.toThrow(/non-canonical member/);
		expect((await fs.lstat(live(SID)).catch(() => null))?.isSymbolicLink() ?? false).toBe(false);
		await fs.rm(src, { recursive: true, force: true });
		await fs.rm(outside, { recursive: true, force: true });
	});

	it("a tarball not named after a session of this backup is refused before any write (no `.conversations.tar.gz`)", async () => {
		await seedWorkspace(SID, { [`${SID}/a.txt`]: "a" });
		await backupThenLoseWorkspaceRoot();
		const src = mkdtempSync(path.join(os.tmpdir(), "st-evil-name-"));
		await fs.mkdir(path.join(src, ".conversations", "victim"), { recursive: true });
		await fs.writeFile(path.join(src, ".conversations", "victim", "LIFTED"), '{"lifts":"x"}');
		execFileSync("tar", [
			"-czf",
			path.join(outDir, "workspaces", ".conversations.tar.gz"),
			"-C",
			src,
			".conversations",
		]);
		await expect(runRestore(outDir)).rejects.toThrow(/not a session of this backup/);
		expect(existsSync(target)).toBe(false);
		expect(await has(live(".conversations", "victim", "LIFTED"))).toBe(false);
		await fs.rm(src, { recursive: true, force: true });
	});

	it("a REVOKED_ALL present at backup time is carried in the backup and never installed", async () => {
		await seedWorkspace(SID, {
			[`${SID}/a.txt`]: "a",
			".conversations/REVOKED_ALL": '{"at":"t"}',
		});
		await backupThenLoseWorkspaceRoot();
		const m = JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf8"));
		expect(m.globalRevocation).toBe(true);
		expect(await fs.readFile(path.join(outDir, "REVOKED_ALL"), "utf8")).toBe('{"at":"t"}');
		await runRestore(outDir);
		expect(await has(live(".conversations", "REVOKED_ALL"))).toBe(false);

		// An older backup whose manifest names one but whose file is gone still restores.
		await fs.rm(path.join(outDir, "REVOKED_ALL"));
		await runRestore(outDir, { force: true });
		expect(await fs.readFile(live(SID, "a.txt"), "utf8")).toBe("a");
	});

	it("no REVOKED_ALL at backup time ⇒ none in the manifest, none restored", async () => {
		await seedWorkspace(SID, { [`${SID}/a.txt`]: "a" });
		await backupThenLoseWorkspaceRoot();
		expect(
			JSON.parse(await fs.readFile(path.join(outDir, "manifest.json"), "utf8")).globalRevocation,
		).toBeUndefined();
		await runRestore(outDir);
		expect(await has(live(".conversations", "REVOKED_ALL"))).toBe(false);
	});
});

// ── Shared files (#894 R-C) ─────────────────────────────────────────────────

describe("shared files", () => {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const A = "contenido A";
	const B = "contenido B";
	async function seedShared(contents: string[], onDisk = contents): Promise<void> {
		seed("users", [{ id: "u1" }]);
		seed(
			"shared_files",
			contents.map((c, i) => ({
				owner_user_id: "u1",
				name: `f${i}.txt`,
				mime: "text/plain",
				size: c.length,
				sha256: sha(c),
			})),
		);
		await fs.mkdir(path.join(WORKSPACE_ROOT, ".shared"), { recursive: true });
		for (const c of onDisk) await fs.writeFile(path.join(WORKSPACE_ROOT, ".shared", sha(c)), c);
	}
	/** Replaces the backup's shared.tar.gz with these members (relative to `dir`) and fixes the manifest's counts. */
	async function retar(dir: string, members: string[]): Promise<void> {
		const tar = path.join(outDir, "shared.tar.gz");
		execFileSync("tar", ["-czf", tar, "-C", dir, ...members]);
		const bytes = (await fs.stat(tar)).size;
		await patchManifest((m) => {
			m.shared = { fileCount: members.length, tarBytes: bytes };
		});
	}
	async function wipeShared(): Promise<void> {
		await fs.rm(path.join(WORKSPACE_ROOT, ".shared"), { recursive: true, force: true });
	}

	it("a backup carries every file the database names, and a restore on a clean host brings them back", async () => {
		await seedShared([A, B, A]);
		// Not named by any row: not carried.
		await fs.writeFile(path.join(WORKSPACE_ROOT, ".shared", sha("huérfano")), "huérfano");
		const m = await runBackup(outDir);
		expect(m.shared?.fileCount).toBe(2);
		expect(m.shared?.tarBytes).toBe((await fs.stat(path.join(outDir, "shared.tar.gz"))).size);
		expect((await fs.readFile(path.join(outDir, "shared.tar.gz")))[8]).toBe(4); // gzip -1 (#1730)
		await wipeShared();
		newHost();
		await runRestore(outDir);
		const got = (await fs.readdir(path.join(WORKSPACE_ROOT, ".shared"))).sort();
		expect(got).toEqual([sha(A), sha(B)].sort());
		expect(await fs.readFile(path.join(WORKSPACE_ROOT, ".shared", sha(B)), "utf8")).toBe(B);
		expect(all("SELECT sha256 FROM shared_files ORDER BY id").map((r) => r.sha256)).toEqual([
			sha(A),
			sha(B),
			sha(A),
		]);
	});

	it("a database with no shared files writes no shared tarball", async () => {
		const m = await runBackup(outDir);
		expect(m.shared).toBeUndefined();
		expect(existsSync(path.join(outDir, "shared.tar.gz"))).toBe(false);
	});

	it("a named file missing at backup time: the backup completes, lists it and logs it; restore accepts exactly that absence", async () => {
		await seedShared([A, B], [A]);
		const errors = vi.spyOn(logger, "error").mockImplementation(() => undefined);
		const m = await runBackup(outDir);
		expect(m.shared).toMatchObject({ fileCount: 1, missing: [sha(B)] });
		expect(
			errors.mock.calls.map((c) => String(c[0])).filter((l) => l.includes(sha(B))),
		).toHaveLength(1);
		errors.mockRestore();
		await wipeShared();
		newHost();
		await runRestore(outDir);
		expect(await fs.readdir(path.join(WORKSPACE_ROOT, ".shared"))).toEqual([sha(A)]);
	});

	it("every named file missing: an empty shared tarball, and the restore still completes", async () => {
		await seedShared([A], []);
		const errors = vi.spyOn(logger, "error").mockImplementation(() => undefined);
		const m = await runBackup(outDir);
		errors.mockRestore();
		expect(m.shared).toMatchObject({ fileCount: 0, missing: [sha(A)] });
		newHost();
		await runRestore(outDir);
		expect(existsSync(target)).toBe(true);
	});

	it("restore refuses an absence the manifest does not list, even beside a listed one", async () => {
		await seedShared([A, B, "C"], [A, B]);
		const errors = vi.spyOn(logger, "error").mockImplementation(() => undefined);
		await runBackup(outDir);
		errors.mockRestore();
		// The tarball loses B too: C is listed as missing, B is not.
		await retar(WORKSPACE_ROOT, [`.shared/${sha(A)}`]);
		await patchManifest((mm) => {
			mm.shared.missing = [sha("C")];
		});
		await wipeShared();
		newHost();
		await expect(runRestore(outDir)).rejects.toThrow(/lacks 1 shared file\(s\) the database names/);
		expect(existsSync(target)).toBe(false);
		await patchManifest((mm) => {
			mm.shared.missing = ["not-a-sha"];
		});
		await expect(runRestore(outDir)).rejects.toThrow(
			/manifest\.shared\.missing is not a list of sha256/,
		);
	});

	it("restore refuses a shared tarball that lacks a sha the snapshot names — before any write", async () => {
		await seedShared([A, B]);
		await runBackup(outDir);
		await retar(WORKSPACE_ROOT, [`.shared/${sha(A)}`]);
		await wipeShared();
		newHost();
		await expect(runRestore(outDir)).rejects.toThrow(/lacks 1 shared file\(s\) the database names/);
		expect(existsSync(target)).toBe(false);
		expect(existsSync(path.join(WORKSPACE_ROOT, ".shared"))).toBe(false);
	});

	it("restore refuses a member that is not a regular .shared/<sha256>", async () => {
		await seedShared([A]);
		await runBackup(outDir);
		const evil = mkdtempSync(path.join(os.tmpdir(), "st-shared-evil-"));
		try {
			await fs.mkdir(path.join(evil, ".shared"));
			await fs.writeFile(path.join(evil, ".shared", sha(A)), A);
			for (const [extra, make] of [
				[".shared/notes.txt", () => fs.writeFile(path.join(evil, ".shared", "notes.txt"), "x")],
				[
					`x/${sha(B)}`,
					async () => {
						await fs.mkdir(path.join(evil, "x"));
						await fs.writeFile(path.join(evil, "x", sha(B)), B);
					},
				],
				[`.shared/${sha(B)}`, () => fs.symlink("/etc/passwd", path.join(evil, ".shared", sha(B)))],
			] as Array<[string, () => Promise<void>]>) {
				await make();
				await retar(evil, [`.shared/${sha(A)}`, extra]);
				newHost();
				await expect(runRestore(outDir), extra).rejects.toThrow(
					/is not a regular \.shared\/<sha256> file/,
				);
				expect(existsSync(target)).toBe(false);
			}
		} finally {
			await fs.rm(evil, { recursive: true, force: true });
		}
	});

	it("restore refuses a file whose content does not hash to its name, and installs nothing", async () => {
		await seedShared([A]);
		await runBackup(outDir);
		const forged = mkdtempSync(path.join(os.tmpdir(), "st-shared-forged-"));
		try {
			await fs.mkdir(path.join(forged, ".shared"));
			await fs.writeFile(path.join(forged, ".shared", sha(A)), "otro contenido");
			await retar(forged, [`.shared/${sha(A)}`]);
		} finally {
			await fs.rm(forged, { recursive: true, force: true });
		}
		await wipeShared();
		newHost();
		await expect(runRestore(outDir)).rejects.toThrow(/does not hash to its name/);
		expect(existsSync(target)).toBe(false);
		expect(await fs.readdir(path.join(WORKSPACE_ROOT, ".shared"))).toEqual([]);
	});

	it("restore refuses a manifest without the shared tarball the database needs, and a tarball the manifest does not list", async () => {
		await seedShared([A]);
		await runBackup(outDir);
		await patchManifest((m) => {
			delete m.shared;
		});
		newHost();
		await expect(runRestore(outDir)).rejects.toThrow(/shared\.tar\.gz is not in the manifest/);
		await fs.rm(path.join(outDir, "shared.tar.gz"));
		await expect(runRestore(outDir)).rejects.toThrow(
			/names 1 shared file\(s\) but the backup has no shared\.tar\.gz/,
		);
	});
});
