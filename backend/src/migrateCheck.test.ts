/**
 * migrateCheck.ts — the release gate for a migration against a real backup
 * directory of an older schema: PASS on intact data, FAIL on every check it
 * promises, no network, and nothing of a row's content in what it prints.
 */
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectSnapshot, RefusedError } from "./dbSnapshot.js";
import { formatReport, runMigrateCheck } from "./migrateCheck.js";

const SECRET = "SENTINEL-secret-value-0f9e8d7c";
const U1 = "u-1";
const U2 = "u-2";
const S1 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const S2 = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";

let dir: string;
const realFetch = globalThis.fetch;
let netCalls: string[];

const { DatabaseSync } = createRequire(__filename)("node:sqlite") as typeof import("node:sqlite");

/** A backup of a database at `version`, through the real ledger path, holding these rows. */
async function writeBackup(tables: Record<string, Array<Record<string, unknown>>>, version = 19) {
	const { MIGRATIONS, closeDb, migrateDb, openDb } = await import("./db.js");
	const file = path.join(dir, "db.sqlite");
	await openDb({ path: file, create: true });
	// openDb({ create: true }) has made the ledger.
	const db = new DatabaseSync(file);
	// Recorded beforehand, the versions above it are not applied.
	const hold = db.prepare(
		"INSERT INTO schema_migrations (version, description) VALUES (?, 'held')",
	);
	for (const m of MIGRATIONS) if (m.version > version) hold.run(m.version);
	await migrateDb();
	db.prepare("DELETE FROM schema_migrations WHERE version > ?").run(version);
	for (const [name, rows] of Object.entries(tables))
		for (const r of rows)
			db.prepare(
				`INSERT INTO ${name} (${Object.keys(r).join(", ")}) VALUES (${Object.keys(r)
					.map(() => "?")
					.join(", ")})`,
			).run(...Object.values(r));
	await closeDb();
	db.exec("PRAGMA journal_mode = DELETE");
	db.close();
	const { sha256, bytes, schemaVersion, tables: counts } = await inspectSnapshot(file);
	await fs.writeFile(
		path.join(dir, "manifest.json"),
		JSON.stringify({
			version: 2,
			createdAt: "2026-11-13T10:00:00.000Z",
			schemaVersion,
			database: { sha256, bytes },
			tables: counts,
			workspaces: {},
		}),
	);
}

/** A v19 backup with secrets in the columns that hold them in production. */
function fixture() {
	return {
		users: [
			{ id: U1, username: "owner", password_hash: `bcrypt-${SECRET}`, is_admin: 1 },
			{ id: U2, username: "other", password_hash: "x", is_admin: 0 },
		],
		sessions: [
			{
				session_id: S1,
				user_id: U1,
				name: "demo",
				container_name: "st-0a1b2c3d-4e5",
				status: "stopped",
				container_id: "o".repeat(64),
				env_vars: JSON.stringify({ TOKEN: SECRET }),
				conversation_requested: 1,
				ingest_token_hash: `h-${SECRET}`,
				revocation_seq: 3,
			},
			{
				session_id: S2,
				user_id: U2,
				name: "dev",
				container_name: "st-1b2c3d4e-5f6",
				status: "running",
				container_id: null,
				env_vars: "{}",
			},
		],
		session_configs: [
			{
				session_id: S1,
				env_vars_json: JSON.stringify([{ name: "K", type: "secret", value: SECRET }]),
				ports_json: "[]",
				cpu_limit: 2_000_000_000,
			},
		],
		sessions_port_mappings: [
			{ session_id: S2, container_port: 3000, host_port: 3000, is_public: 0 },
		],
	};
}

beforeEach(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), "st-migrate-check-"));
	netCalls = [];
	// Anything that reaches the real network layer is recorded and refused.
	globalThis.fetch = vi.fn(async (url: string | URL) => {
		netCalls.push(String(url));
		throw new Error("network used");
	}) as typeof fetch;
	vi.stubEnv("DB_PATH", "");
});
afterEach(async () => {
	globalThis.fetch = realFetch;
	vi.unstubAllEnvs();
	await fs.rm(dir, { recursive: true, force: true });
});

// Each test runs whole migrations (v19/v35 → latest) on the CPU, several of
// them per test: 0.3–1.2 s on an idle CI runner, past the default 5 s on a
// loaded one (run 50885900869, #1101), and longer with every migration added.
// A timeout here is worse than a slow test: vitest does not stop the body, which
// keeps driving db.ts's single connection and fails the next tests with
// "already exists", "database is closed" or "database is locked".
describe("db:migrate-check (release gate)", () => {
	it("PASS on intact v19 data: counts and hashes unchanged, every pending migration recorded, FKs clean", async () => {
		await writeBackup(fixture());
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect(r.ok).toBe(true);
		expect(r.schemaFrom).toBe(19);
		expect(r.schemaTo).toBe(71);
		const by = Object.fromEntries(r.tables.map((t) => [t.name, t]));
		expect(by.users).toMatchObject({
			rowsBefore: 2,
			rowsAfter: 2,
			ok: true,
		});
		expect(by.sessions).toMatchObject({ rowsBefore: 2, rowsAfter: 2, ok: true });
		// v51 (#412): the retired columns go as declared — the rest of every row unchanged —
		// and so do the retired tables this schema had.
		expect(by.sessions.droppedColumns).toEqual(
			expect.arrayContaining(["ingest_token_hash", "conversation_requested", "revocation_seq"]),
		);
		for (const t of r.tables.filter((x) => x.dropped))
			expect([
				"claude_conversations",
				"conversation_user_meta",
				"project_agents",
				"agent_bindings",
				"project_agent_creations",
			]).toContain(t.name);
		expect(r.tables.filter((x) => x.dropped).length).toBeGreaterThan(0);
		expect(formatReport(dir, r)).toMatch(/dropped as declared/);
		expect(by.sessions?.hashAfter).toBe(by.sessions?.hashBefore);
		expect(by.sessions?.hashBefore).toMatch(/^[0-9a-f]{64}$/);
		expect(by.templates).toMatchObject({ rowsBefore: 0, ok: true });
		expect(by.schema_migrations).toBeUndefined();
		expect(r.foreignKeys).toBe(0);
		expect(r.integrity).toBe("ok");
		expect(netCalls).toEqual([]);
		const text = formatReport(dir, r);
		expect(text).toMatch(/\nPASS$/);
		expect(text).not.toContain(SECRET);
		expect(text).not.toContain("owner");
	});

	it("FAIL when the migration changes pre-existing content (the hash catches a single value)", async () => {
		await writeBackup(fixture());
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery("UPDATE sessions SET status = 'running' WHERE session_id = ?", [S1]);
			},
		});
		expect(r.ok).toBe(false);
		const s = r.tables.find((t) => t.name === "sessions");
		expect(s?.ok).toBe(false);
		expect(s?.rowsAfter).toBe(s?.rowsBefore);
		expect(s?.hashAfter).not.toBe(s?.hashBefore);
		expect(r.failures).toContain("sessions: content of the pre-existing columns changed");
		expect(formatReport(dir, r)).toMatch(/\nFAIL$/);
	});

	it("FAIL when a row disappears", async () => {
		await writeBackup(fixture());
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery("DELETE FROM sessions_port_mappings");
			},
		});
		expect(r.ok).toBe(false);
		expect(r.tables.find((t) => t.name === "sessions_port_mappings")).toMatchObject({
			rowsBefore: 1,
			rowsAfter: 0,
			ok: false,
		});
	});

	it("FAIL when the pending migrations are not applied", async () => {
		await writeBackup(fixture());
		const r = await runMigrateCheck(dir, { migrate: async () => undefined });
		expect(r.ok).toBe(false);
		expect(r.failures).toEqual(
			expect.arrayContaining([
				"schema_migrations: v20 not recorded",
				"schema_migrations: v25 not recorded",
			]),
		);
	});

	it("FAIL when the migration leaves a foreign-key violation, rows in a new table, or drops a table", async () => {
		await writeBackup(fixture());
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery("PRAGMA foreign_keys = OFF");
				await dbQuery(
					"INSERT INTO agent_works (owner_user_id, id, agent_id, branch, port_base, state, created_by) VALUES ('nobody', 'w', 'a', 'b', 20000, 'active', 'x')",
				);
				await dbQuery("DROP TABLE templates");
			},
		});
		expect(r.ok).toBe(false);
		expect(r.failures).toEqual(
			expect.arrayContaining([
				"templates: the table is gone",
				"agent_works: new table has 1 row(s) after the migration",
				expect.stringMatching(/^foreign_key_check: \d+ violation/),
			]),
		);
	});

	it("the hash sees what node:sqlite does not read: past a NUL, past 2^53, and the type", async () => {
		const f = fixture();
		(f.sessions[0] as Record<string, unknown>).name = `a\0${SECRET}`;
		(f.session_configs[0] as Record<string, unknown>).cpu_limit = 2n ** 60n;
		await writeBackup(f);
		expect((await runMigrateCheck(dir)).failures).toEqual([]);
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery("UPDATE sessions SET name = 'a' || char(0) || 'b' WHERE name LIKE 'a%'");
				await dbQuery("UPDATE session_configs SET cpu_limit = cpu_limit + 1");
			},
		});
		expect(r.failures).toEqual([
			"session_configs: content of the pre-existing columns changed",
			"sessions: content of the pre-existing columns changed",
		]);
	});

	it("PASS from a v20 backup to the latest (v60): data unchanged, the ACP tables new and empty", async () => {
		await writeBackup(fixture(), 20);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect(r.ok).toBe(true);
		expect(r.schemaFrom).toBe(20);
		expect(r.schemaTo).toBe(71);
		expect(r.newTables).toEqual(
			expect.arrayContaining([
				{ name: "acp_agents", rows: 0 },
				{ name: "agent_messages", rows: 0 },
			]),
		);
		expect(netCalls).toEqual([]);
	});

	it("refuses a backup already at the build's latest migration, a directory without a manifest, and a manifest or a database that is not what it says", async () => {
		// At the latest schema the sessions columns v51 dropped no longer exist.
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(f, 71);
		await expect(runMigrateCheck(dir)).rejects.toThrow(RefusedError);
		await expect(runMigrateCheck(dir)).rejects.toThrow(/BEFORE deploying/);
		await fs.appendFile(path.join(dir, "db.sqlite"), "x");
		await expect(runMigrateCheck(dir)).rejects.toThrow(/the manifest says/);
		await expect(runMigrateCheck(dir)).rejects.toThrow(RefusedError);
		await fs.rm(path.join(dir, "manifest.json"));
		await expect(runMigrateCheck(dir)).rejects.toThrow(/no readable manifest.json/);
		await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify({ version: 3 }));
		await expect(runMigrateCheck(dir)).rejects.toThrow(
			/not a backup manifest this code understands/,
		);
		expect(netCalls).toEqual([]);
	});

	it("PASS from a v21 backup with ACP rows to v25: existing agents and messages unchanged, new columns empty", async () => {
		const t = fixture() as Record<string, Array<Record<string, unknown>>>;
		t.acp_agents = [
			{
				agent_id: "0c9e2f00-0000-4000-8000-000000000001",
				session_id: S1,
				owner_user_id: U1,
				name: "asistente",
				runtime: "claude-acp-0.108.0",
				model: "claude-sonnet-5-5",
				created_at: "2026-11-17 23:40:00",
			},
		];
		t.agent_messages = [
			{
				id: 1,
				owner_user_id: U1,
				from_id: "owner",
				to_id: "asistente",
				kind: "request",
				reply_to: null,
				body: `hola ${SECRET}`,
				state: "pending",
				attempts: 3,
				created_at: "2026-11-17T23:41:00.000Z",
				started_at: null,
				finished_at: null,
				result_text: null,
				stop_reason: null,
				note: "agent not authenticated",
			},
		];
		await writeBackup(t, 21);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect(r.ok).toBe(true);
		expect(r.schemaFrom).toBe(21);
		expect(r.schemaTo).toBe(71);
		const acp = r.tables.filter((x) => x.name === "acp_agents" || x.name === "agent_messages");
		expect(
			acp.map((x) => [x.name, x.rowsBefore, x.rowsAfter, x.hashBefore === x.hashAfter]),
		).toEqual([
			["acp_agents", 1, 1, true],
			["agent_messages", 1, 1, true],
		]);
		expect(JSON.stringify(r)).not.toContain(SECRET);
		expect(netCalls).toEqual([]);
	});

	it("v45 (task hierarchy) on v42 tasks: PASS — every pre-existing column of tasks, task_links and task_events unchanged; task_links rebuilt with the same rows", async () => {
		const t = fixture() as Record<string, Array<Record<string, unknown>>>;
		t.projects = [
			{
				project_id: "p1",
				owner_user_id: U1,
				name: "P",
				client_request_id: "c1",
				request_hash: "h",
			},
		];
		const task = (id: number, parent: number | null, extra: Record<string, unknown> = {}) => ({
			id,
			owner_user_id: U1,
			project_id: "p1",
			parent_id: parent,
			title: `t${id}-${SECRET}`,
			created_by: "owner",
			updated_by: "owner",
			...extra,
		});
		t.tasks = [
			task(1, null, { coordinator: "arq", origin_key: "c:x", budget_used: 3 }),
			task(2, 1, { status: "done", done_at: "2026-11-30T00:00:00.000Z", requests_used: 2 }),
			task(3, 1, { requests_used: 1 }),
			task(4, null),
		];
		t.task_links = [
			{ owner_user_id: U1, task_id: 3, kind: "dep", ref: "2", created_by: "owner" },
			{ owner_user_id: U1, task_id: 1, kind: "pr", ref: "12", created_by: "owner" },
		];
		t.task_events = [
			{ owner_user_id: U1, task_id: 1, actor: "owner", kind: "created", data: "{}" },
		];
		await writeBackup(t, 42);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect(r.ok).toBe(true);
		expect([r.schemaFrom, r.schemaTo]).toEqual([42, 71]);
		const of = (n: string) => r.tables.find((x) => x.name === n);
		for (const n of ["tasks", "task_links", "task_events"])
			expect([
				of(n)?.rowsBefore === of(n)?.rowsAfter,
				of(n)?.hashBefore === of(n)?.hashAfter,
			]).toEqual([true, true]);
		expect(of("tasks")?.rowsAfter).toBe(4);
		expect(r.newTables.map((x) => x.name)).not.toContain("task_links_v45");
		expect(JSON.stringify(r)).not.toContain(SECRET);
	});

	it("v47 rebuilds external_waits from a v46 backup: every row and its hash unchanged", async () => {
		const t: Record<string, Array<Record<string, unknown>>> = fixture();
		t.projects = [
			{
				project_id: "p",
				owner_user_id: U1,
				name: "P",
				client_request_id: "c",
				request_hash: "h",
				repo: "o/r",
			},
		];
		const wait = (id: number, state: string, outcome: string | null) => ({
			id,
			owner_user_id: U1,
			project_id: "p",
			agent_id: "a",
			agent: "dev",
			message_id: 1,
			kind: "pr-checks",
			ref: String(id),
			state,
			outcome,
			delivery: state === "open" ? null : "suppressed",
			expires_at: "2099-01-01T00:00:00.000Z",
		});
		t.external_waits = [wait(1, "open", null), wait(2, "met", "failure")];
		await writeBackup(t, 46);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([46, 71]);
		const w = r.tables.find((x) => x.name === "external_waits");
		expect([w?.rowsBefore, w?.rowsAfter, w?.hashBefore === w?.hashAfter]).toEqual([2, 2, true]);
		expect(r.newTables.map((x) => x.name)).toContain("automation_stop");
		expect(r.newTables.map((x) => x.name)).not.toContain("external_waits_v47");
	});

	it("a declared rewrite (v36 conversations.archived_at): PASS with the declaration, FAIL without it, only the count of changed rows", async () => {
		const t = fixture() as Record<string, Array<Record<string, unknown>>>;
		const project = (id: string, archived: string | null) => ({
			project_id: id,
			owner_user_id: U1,
			name: `p-${SECRET}`,
			client_request_id: `r-${id}`,
			request_hash: "h",
			archived_at: archived,
		});
		t.projects = [project("p-live", null), project("p-gone", "2026-11-20 10:00:00")];
		const topic = (id: string, pid: string, archived: string | null) => ({
			id,
			owner_user_id: U1,
			project_id: pid,
			title: `t-${SECRET}`,
			client_request_id: `c-${id}`,
			request_hash: "h",
			archived_at: archived,
		});
		t.conversations = [
			topic("c-1", "p-gone", null), // the one v36 archives
			topic("c-2", "p-gone", "2026-11-20T10:00:00.000Z"),
			topic("c-3", "p-live", null),
		];
		await writeBackup(t, 35);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect(r.ok).toBe(true);
		const conv = r.tables.find((x) => x.name === "conversations");
		expect(conv).toMatchObject({
			rowsBefore: 3,
			rowsAfter: 3,
			declared: ["archived_at"],
			rowsChanged: 1,
			ok: true,
		});
		expect(conv?.hashAfter).toBe(conv?.hashBefore);
		expect(r.tables.find((x) => x.name === "projects")?.rowsChanged).toBeNull();
		const text = formatReport(dir, r);
		expect(text).toContain("declared archived_at: 1 row(s) changed");
		expect(text).toMatch(/\nPASS$/);
		expect(text).not.toContain(SECRET);
		expect(text).not.toContain("c-1");

		const { MIGRATIONS } = await import("./db.js");
		const undeclared = MIGRATIONS.map((m) => ({ ...m, changes: undefined }));
		const f = await runMigrateCheck(dir, { migrations: undeclared });
		expect(f.ok).toBe(false);
		expect(f.failures).toEqual(["conversations: content of the pre-existing columns changed"]);

		// The declaration covers that column only: anything else still fails.
		const { migrateDb, dbQuery } = await import("./db.js");
		const g = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery("UPDATE conversations SET title = 'x' WHERE id = 'c-3'");
			},
		});
		expect(g.failures).toEqual(["conversations: content of the pre-existing columns changed"]);
		expect(g.tables.find((x) => x.name === "conversations")?.rowsChanged).toBe(2);
	});

	it("v40 builds the search index from existing messages: derived tables PASS non-empty, an index that does not match FAILS", async () => {
		const t: Record<string, Array<Record<string, unknown>>> = fixture();
		t.agent_messages = [1, 2, 3].map((n) => ({
			owner_user_id: U1,
			from_id: "owner",
			to_id: "dev",
			kind: "request",
			body: `búsqueda ${n} ${SECRET}`,
			state: "done",
			result_text: n === 2 ? `respuesta ${SECRET}` : null,
		}));
		await writeBackup(t, 39);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		expect(r.ok).toBe(true);
		expect(r.tables.find((x) => x.name === "agent_messages")).toMatchObject({
			rowsBefore: 3,
			rowsAfter: 3,
			ok: true,
		});
		const fts = r.newTables.filter((x) => x.name.startsWith("agent_messages_fts"));
		expect(fts.map((x) => x.name).sort()).toEqual([
			"agent_messages_fts",
			"agent_messages_fts_config",
			"agent_messages_fts_data",
			"agent_messages_fts_docsize",
			"agent_messages_fts_idx",
		]);
		expect(fts.every((x) => x.derived === true)).toBe(true);
		expect(fts.find((x) => x.name === "agent_messages_fts")?.rows).toBe(3);
		// saved_messages is new and NOT derived: empty.
		expect(r.newTables.find((x) => x.name === "saved_messages")).toEqual({
			name: "saved_messages",
			rows: 0,
		});
		expect(r.migrateMs).toBeGreaterThanOrEqual(0);
		const text = formatReport(dir, r);
		expect(text).toContain("derived OK");
		expect(text).toMatch(/schema v39 → v71 in \d+ ms/);
		expect(text).not.toContain(SECRET);

		// An index entry for a message that is not there: only the content check sees it.
		const { migrateDb, dbQuery } = await import("./db.js");
		const g = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery(
					"INSERT INTO agent_messages_fts (rowid, body, result_text) VALUES (999, 'fantasma', NULL)",
				);
			},
		});
		expect(g.failures).toEqual(["agent_messages_fts: the index does not match agent_messages"]);
	});

	it("v57 (#523, 25.03): the knowledge tables arrive empty, its index derived; an index that does not match FAILS", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(f, 52);
		const r = await runMigrateCheck(dir);
		expect(r.failures).toEqual([]);
		for (const name of ["knowledge", "knowledge_events"])
			expect(r.newTables.find((x) => x.name === name)).toEqual({ name, rows: 0 });
		const fts = r.newTables.filter((x) => x.name.startsWith("knowledge_fts"));
		expect(fts).toHaveLength(5);
		expect(fts.every((x) => x.derived === true)).toBe(true);
		const { migrateDb, dbQuery } = await import("./db.js");
		const g = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				await dbQuery(
					"INSERT INTO knowledge_fts (rowid, title, text) VALUES (999, 'fantasma', 'x')",
				);
			},
		});
		expect(g.failures).toEqual(["knowledge_fts: the index does not match knowledge"]);
	});

	it("v59 + v60 (#964 budget notice, 8B #1079 plan P1): a v58 backup gets both migrations, with every existing row intact and the new columns at their defaults", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(
			{
				...f,
				projects: [
					{
						project_id: "p-1",
						owner_user_id: U1,
						name: "Proyecto A",
						client_request_id: "c-1",
						request_hash: "h",
						repo: "o/r",
						automation: "active",
					},
				],
				acp_agents: [
					{
						agent_id: "ag-1",
						session_id: S1,
						owner_user_id: U1,
						name: "dev-a",
						runtime: "claude-code",
						project_id: "p-1",
					},
				],
				agent_messages: [
					{
						owner_user_id: U1,
						from_id: "owner",
						to_id: "dev-a",
						kind: "request",
						body: "hola",
						state: "running",
						attempts: 2,
						project_id: "p-1",
					},
				],
			} as never,
			58,
		);
		let after: Record<string, unknown> = {};
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				const one = async (sql: string) => (await dbQuery(sql)).results;
				after = {
					projects: await one("SELECT kind FROM projects"),
					agents: await one("SELECT profile, context_epoch FROM acp_agents"),
					messages: await one("SELECT profile_attempt FROM agent_messages"),
					users: await one("SELECT DISTINCT home_screen FROM users"),
					budgetColumns: (await one("PRAGMA table_info(tasks)"))
						.map((c) => (c as { name: string }).name)
						.filter((n) => n.startsWith("budget_warn")),
					// Both numbers recorded: migrateDb decides by number, so two
					// migrations sharing one would leave the second unapplied in silence.
					applied: await one(
						"SELECT version FROM schema_migrations WHERE version > 58 ORDER BY version",
					),
				};
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([58, 71]);
		for (const name of ["projects", "acp_agents", "agent_messages", "users"])
			expect(r.tables.find((t) => t.name === name)).toMatchObject({ ok: true, rowsChanged: null });
		expect(r.newTables.find((t) => t.name === "manager_projects")).toEqual({
			name: "manager_projects",
			rows: 0,
		});
		expect(after).toEqual({
			projects: [{ kind: "project" }],
			agents: [{ profile: "developer", context_epoch: 0 }],
			messages: [{ profile_attempt: null }],
			users: [{ home_screen: "overview" }],
			budgetColumns: ["budget_warned_limit", "budget_warn_dismissed_limit"],
			applied: [
				{ version: 59 },
				{ version: 60 },
				{ version: 61 },
				{ version: 62 },
				{ version: 63 },
				{ version: 64 },
				{ version: 65 },
				{ version: 66 },
				{ version: 67 },
				{ version: 68 },
				{ version: 69 },
				{ version: 70 },
				{ version: 71 },
			],
		});
	});

	it("v61 (8B.1-a #1352): a v60 backup with a Manager gets the profile table, empty, every row intact; the Manager reads its defaults", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(
			{
				...f,
				projects: [
					{
						project_id: "p-space",
						owner_user_id: U1,
						name: "Espacio",
						client_request_id: "c-space",
						request_hash: "h",
						kind: "personal",
					},
				],
				acp_agents: [
					{
						agent_id: "ag-m",
						session_id: S1,
						owner_user_id: U1,
						name: "ada",
						runtime: "claude-code",
						project_id: "p-space",
						profile: "manager",
						context_epoch: 2,
					},
				],
				manager_projects: [],
			} as never,
			60,
		);
		let after: Record<string, unknown> = {};
		const { migrateDb, dbQuery } = await import("./db.js");
		const { AcpAgents } = await import("./acp/agents.js");
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				const one = async (sql: string) => (await dbQuery(sql)).results;
				const acp = new AcpAgents({} as never, {} as never);
				after = {
					agents: await one("SELECT name, profile, context_epoch, project_id FROM acp_agents"),
					rows: await one("SELECT COUNT(*) AS n FROM manager_profile"),
					profile: await acp.managerProfile(U1),
					applied: await one(
						"SELECT version FROM schema_migrations WHERE version > 60 ORDER BY version",
					),
				};
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([60, 71]);
		for (const name of ["projects", "acp_agents", "users", "sessions"])
			expect(r.tables.find((t) => t.name === name)).toMatchObject({ ok: true, rowsChanged: null });
		expect(r.newTables).toEqual([{ name: "manager_profile", rows: 0 }]);
		expect(after).toEqual({
			agents: [{ name: "ada", profile: "manager", context_epoch: 2, project_id: "p-space" }],
			rows: [{ n: 0 }],
			profile: {
				displayName: "Manager",
				hue: 341,
				style: "directo",
				detail: "normal",
				initiative: "sugiere",
				instructions: "",
				timezone: "UTC",
				proactive: false,
				proactiveAt: null,
				digestOn: false,
				digestTime: "08:00",
				digestDays: [1, 2, 3, 4, 5, 6, 7],
				digestCover: "",
				quietFrom: "22:00",
				quietTo: "08:00",
				updatedAt: null,
			},
			applied: [
				{ version: 61 },
				{ version: 62 },
				{ version: 63 },
				{ version: 64 },
				{ version: 65 },
				{ version: 66 },
				{ version: 67 },
				{ version: 68 },
				{ version: 69 },
				{ version: 70 },
				{ version: 71 },
			],
		});
	});

	it("v62 (8D #1407): a real v61 database with a Manager and a saved profile gets the columns at their defaults, every saved value intact", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		const V62_COLUMNS: Array<[string, string]> = [
			["manager_profile", "proactive"],
			["manager_profile", "proactive_at"],
			["manager_profile", "digest_on"],
			["manager_profile", "digest_time"],
			["manager_profile", "digest_days"],
			["manager_profile", "digest_cover"],
			["manager_profile", "quiet_from"],
			["manager_profile", "quiet_to"],
			["external_waits", "label"],
			["external_waits", "notified_at"],
		];
		await writeBackup(
			{
				...f,
				projects: [
					{
						project_id: "p-space",
						owner_user_id: U1,
						name: "Espacio",
						client_request_id: "c-space",
						request_hash: "h",
						kind: "personal",
					},
				],
				acp_agents: [
					{
						agent_id: "ag-m",
						session_id: S1,
						owner_user_id: U1,
						name: "ada",
						runtime: "claude-code",
						project_id: "p-space",
						profile: "manager",
						context_epoch: 1,
					},
				],
				manager_profile: [
					{
						owner_user_id: U1,
						display_name: "Ada",
						hue: 200,
						style: "cercano",
						detail: "breve",
						initiative: "pregunta",
						instructions: "Hablame corto.\nSin emojis.",
						timezone: "Europe/Madrid",
						updated_at: "2026-12-20T10:00:00.000Z",
					},
				],
			} as never,
			61,
		);
		let after: Record<string, unknown> = {};
		const { migrateDb, dbQuery } = await import("./db.js");
		const { AcpAgents } = await import("./acp/agents.js");
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				const one = async (sql: string) => (await dbQuery(sql)).results;
				const acp = new AcpAgents({} as never, {} as never);
				const cols = async (t: string) =>
					(await one(`SELECT name FROM pragma_table_info('${t}')`)).map(
						(c) => (c as { name: string }).name,
					);
				const before = [...(await cols("manager_profile")), ...(await cols("external_waits"))];
				// writeBackup holds v62 back, so the backup is R49's schema: none of its columns yet.
				expect(before.filter((c) => V62_COLUMNS.some(([, x]) => x === c))).toEqual([]);
				await migrateDb();
				after = {
					agents: await one("SELECT name, profile, context_epoch FROM acp_agents"),
					present: [...(await cols("manager_profile")), ...(await cols("external_waits"))].filter(
						(c) => V62_COLUMNS.some(([, x]) => x === c),
					),
					profile: await acp.managerProfile(U1),
					digestIndex: await one(
						"SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_external_waits_one_digest'",
					),
					applied: await one(
						"SELECT version FROM schema_migrations WHERE version > 61 ORDER BY version",
					),
				};
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([61, 71]);
		for (const name of ["manager_profile", "external_waits", "acp_agents", "projects"])
			expect(r.tables.find((t) => t.name === name)).toMatchObject({ ok: true, rowsChanged: null });
		expect(r.newTables).toEqual([]);
		expect(after).toEqual({
			agents: [{ name: "ada", profile: "manager", context_epoch: 1 }],
			present: V62_COLUMNS.map(([, c]) => c),
			profile: {
				displayName: "Ada",
				hue: 200,
				style: "cercano",
				detail: "breve",
				initiative: "pregunta",
				instructions: "Hablame corto.\nSin emojis.",
				timezone: "Europe/Madrid",
				// Off until the person turns it on (spec-8d rule 1): a migrated profile schedules nothing.
				proactive: false,
				proactiveAt: null,
				digestOn: false,
				digestTime: "08:00",
				digestDays: [1, 2, 3, 4, 5, 6, 7],
				digestCover: "",
				quietFrom: "22:00",
				quietTo: "08:00",
				updatedAt: "2026-12-20T10:00:00.000Z",
			},
			digestIndex: [{ name: "idx_external_waits_one_digest" }],
			applied: [
				{ version: 62 },
				{ version: 63 },
				{ version: 64 },
				{ version: 65 },
				{ version: 66 },
				{ version: 67 },
				{ version: 68 },
				{ version: 69 },
				{ version: 70 },
				{ version: 71 },
			],
		});
	});

	it("v63 (E9·S1 #1483): a v62 backup's users get token_version 0, every row intact", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(f, 62);
		let after: unknown[] = [];
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				after = (await dbQuery("SELECT DISTINCT token_version FROM users")).results;
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([62, 71]);
		expect(r.tables.find((t) => t.name === "users")).toMatchObject({ ok: true, rowsChanged: null });
		expect(after).toEqual([{ token_version: 0 }]);
	});

	it("v64 (#1705): a v63 backup's agents get account_connectors 0, every row intact", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(
			{
				...f,
				acp_agents: [
					{
						agent_id: "ag-1705",
						session_id: S1,
						owner_user_id: U1,
						name: "arq",
						runtime: "claude-acp-0.108.0",
					},
				],
			} as never,
			63,
		);
		let after: unknown[] = [];
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				after = (await dbQuery("SELECT name, account_connectors FROM acp_agents")).results;
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([63, 71]);
		expect(r.tables.find((t) => t.name === "acp_agents")).toMatchObject({
			ok: true,
			rowsBefore: 1,
			rowsChanged: null,
		});
		expect(after).toEqual([{ name: "arq", account_connectors: 0 }]);
	});

	it("v65 (#1709): a v64 backup's projects get empty instructions, every row intact", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(
			{
				...f,
				projects: [
					{
						project_id: "p-1",
						owner_user_id: U1,
						name: "Proyecto A",
						client_request_id: "c-1",
						request_hash: "h",
					},
				],
			} as typeof f,
			64,
		);
		let after: unknown[] = [];
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				after = (await dbQuery("SELECT DISTINCT instructions FROM projects")).results;
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([64, 71]);
		expect(r.tables.find((t) => t.name === "projects")).toMatchObject({
			ok: true,
			rowsChanged: null,
		});
		expect(after).toEqual([{ instructions: "" }]);
	});

	it("v66 (#1710): a v65 backup's projects get an empty reference branch, every row intact", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(
			{
				...f,
				projects: [
					{
						project_id: "p-1",
						owner_user_id: U1,
						name: "Proyecto A",
						client_request_id: "c-1",
						request_hash: "h",
					},
				],
			} as typeof f,
			65,
		);
		let after: unknown[] = [];
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				after = (await dbQuery("SELECT DISTINCT reference_branch FROM projects")).results;
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([65, 71]);
		expect(r.tables.find((t) => t.name === "projects")).toMatchObject({
			ok: true,
			rowsChanged: null,
		});
		expect(after).toEqual([{ reference_branch: "" }]);
	});

	it("v68 (#1751): a v67 backup gets the columns of 8C at their defaults, every row intact", async () => {
		const f = fixture();
		const { RETIRED_SESSION_COLUMNS } = await import("./db.js");
		const retired = new Set<string>(RETIRED_SESSION_COLUMNS);
		f.sessions = f.sessions.map(
			(r) =>
				Object.fromEntries(
					Object.entries(r).filter(([k]) => !retired.has(k)),
				) as (typeof f.sessions)[number],
		);
		await writeBackup(f, 67);
		let after: unknown[] = [];
		const { migrateDb, dbQuery } = await import("./db.js");
		const r = await runMigrateCheck(dir, {
			migrate: async () => {
				await migrateDb();
				after = (
					await dbQuery(
						"SELECT (SELECT COUNT(*) FROM pragma_table_info('agent_messages') WHERE name = 'reply_conversation_id') AS m, (SELECT COUNT(*) FROM pragma_table_info('conversations') WHERE name = 'origin_root_id') AS c, (SELECT COUNT(*) FROM pragma_table_info('manager_projects') WHERE name = 'can_send') AS s, (SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name = 'lead') AS l",
					)
				).results;
			},
		});
		expect(r.failures).toEqual([]);
		expect([r.schemaFrom, r.schemaTo]).toEqual([67, 71]);
		expect(r.tables.every((t) => t.ok && t.rowsChanged === null)).toBe(true);
		expect(after).toEqual([{ m: 1, c: 1, s: 1, l: 1 }]);
	});

	it("a declaration of an already-applied migration exempts nothing", async () => {
		await writeBackup(fixture());
		const { MIGRATIONS, migrateDb, dbQuery } = await import("./db.js");
		const migrations = MIGRATIONS.map((m) =>
			m.version === 5 ? { ...m, changes: [{ table: "sessions", column: "status" }] } : m,
		);
		const r = await runMigrateCheck(dir, {
			migrations,
			migrate: async () => {
				await migrateDb();
				await dbQuery("UPDATE sessions SET status = 'running' WHERE session_id = ?", [S1]);
			},
		});
		expect(r.failures).toEqual(["sessions: content of the pre-existing columns changed"]);
		expect(r.tables.find((x) => x.name === "sessions")).toMatchObject({
			declared: [],
			rowsChanged: null,
		});
	});

	it("never writes into the backup directory", async () => {
		await writeBackup(fixture());
		const before = (await fs.readdir(dir)).sort();
		const stats = await Promise.all(before.map((f) => fs.stat(path.join(dir, f))));
		await runMigrateCheck(dir);
		expect((await fs.readdir(dir)).sort()).toEqual(before);
		const after = await Promise.all(before.map((f) => fs.stat(path.join(dir, f))));
		expect(after.map((s) => s.mtimeMs)).toEqual(stats.map((s) => s.mtimeMs));
	});
}, 30_000);
