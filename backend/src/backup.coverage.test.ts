/**
 * backup.coverage.test.ts — every table the migrations create is either in
 * backup.ts's TABLES (with `sinceSchema` = the migration that creates it) or
 * deliberately excluded here, with the reason. push_subscriptions went
 * unexported from #355 to #560 because nothing compared the two lists.
 *
 * Runs the real MIGRATIONS, one by one, on the real database
 * module, from an empty file.
 */

import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

/** Not backed up, on purpose. */
const EXCLUDED = new Map<string, string>([
	// The ledger: restore runs migrateDb() on the target first, which writes its own.
	["schema_migrations", "restore rebuilds it with migrateDb()"],
]);

let db: DatabaseSyncT;
let testDb: TestDb;
beforeAll(async () => {
	testDb = await openTestDb({ migrate: false });
	db = testDb.db;
});
afterAll(() => testDb?.close());

const tables = () =>
	new Set(
		(
			db
				.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
				.all() as Array<{ name: string }>
		).map((r) => r.name),
	);

describe("backup coverage", () => {
	it("backs up every migrated table, each from the migration that creates it", async () => {
		const { MIGRATIONS } = await import("./db.js");
		const { TABLES } = await import("./backup.js");
		db.exec(
			"CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, description TEXT NOT NULL, applied_at TEXT)",
		);

		const createdBy = new Map<string, number>();
		for (const m of MIGRATIONS) {
			const before = tables();
			await m.apply();
			for (const t of tables()) if (!before.has(t)) createdBy.set(t, m.version);
		}

		const backedUp = new Map(TABLES.map((t) => [t.name, t.sinceSchema ?? 1]));
		const migrated = [...tables()].filter((t) => !EXCLUDED.has(t)).sort();
		expect([...backedUp.keys()].sort()).toEqual(migrated);
		// A table without sinceSchema must come from the pre-ledger set (v1–v11),
		// which every deployment has replayed. An in-place rebuild inside one
		// migration (v11's DROP + CREATE of invite_codes) is not a new table here.
		for (const [name, since] of backedUp) {
			const v = createdBy.get(name) ?? 1;
			if (since === 1) expect(v, name).toBeLessThanOrEqual(11);
			else expect(since, name).toBe(v);
		}
	});
});
