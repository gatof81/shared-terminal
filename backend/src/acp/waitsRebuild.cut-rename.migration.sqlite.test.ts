/**
 * v55 cut short after its "rename" step (#1206 review): the next run finishes it —
 * every row, the id sequence, the 12 indexes and 6 triggers as a whole run leaves
 * them, and no leftover copy or side table.
 */

import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";

let t: TestDb;
let db: DatabaseSync;
const O = "u-1";

const waits = () => db.prepare("SELECT * FROM external_waits ORDER BY id").all();
const ownDdl = () =>
	db
		.prepare(
			"SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'external_waits' AND sql IS NOT NULL AND type != 'table' ORDER BY type, name",
		)
		.all();
const seq = () => db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'external_waits'").all();
const names = (like: string) =>
	(
		db.prepare("SELECT name FROM sqlite_master WHERE name LIKE ?").all(like) as Array<{
			name: string;
		}>
	).map((r) => r.name);

beforeAll(async () => {
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
	t = await openTestDb({ migrate: false });
	db = t.db;
	const { MIGRATIONS } = await import("../db.js");
	for (const m of MIGRATIONS) if (m.version <= 54) await m.apply();
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'u', 'x')").run(O);
	db.prepare(
		"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES ('p', ?, 'p', 'c', 'h')",
	).run(O);
	const ins = db.prepare(
		"INSERT INTO external_waits (owner_user_id, project_id, kind, ref, expires_at) VALUES (?, 'p', ?, ?, '2030-01-01T00:00:00.000Z') RETURNING id",
	);
	ins.run(O, "pr-merged", "1");
	ins.run(O, "run", "2");
	const gone = ins.get(O, "pr-checks", "3") as { id: number };
	db.prepare("DELETE FROM external_wait_events WHERE wait_id = ?").run(gone.id);
	db.prepare("DELETE FROM external_waits WHERE id = ?").run(gone.id);
});

afterAll(async () => {
	await t?.close();
	vi.unstubAllEnvs();
});

describe("v55 cut after «rename»", () => {
	it("the next run finishes it as a whole run would", async () => {
		const rows = waits();
		const ids = seq();
		const ddl = ownDdl();
		expect(ddl).toHaveLength(18);
		const { rebuildExternalWaits } = await import("../db.js");
		await rebuildExternalWaits("rename");
		// Cut between the rename and the recreation: the table in place, its indexes and triggers missing.
		expect(names("external_waits")).toEqual(["external_waits"]);
		expect(ownDdl()).toEqual([]);
		expect(names("external_waits_v55%")).toEqual(["external_waits_v55_ddl"]);
		await rebuildExternalWaits();
		expect(waits()).toEqual(rows);
		expect(seq()).toEqual(ids);
		expect(ownDdl()).toEqual(ddl);
		expect(names("external_waits_v55%")).toEqual([]);
	});
});
