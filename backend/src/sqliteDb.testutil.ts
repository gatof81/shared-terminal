/**
 * sqliteDb.testutil.ts — the real database module (db.ts and its worker) on a
 * throwaway file, plus a second connection to that file for the test's own
 * setup and assertions.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";

// Loaded through require: Vite's resolver (vitest 2) does not know `node:sqlite` as a builtin.
const { DatabaseSync } = createRequire(__filename)("node:sqlite") as typeof import("node:sqlite");

export interface TestDb {
	db: DatabaseSyncT;
	file: string;
	/** Closes both connections and removes the file. */
	close: () => Promise<void>;
}

/** An empty database, or (`migrate`) one with the whole schema. One at a time: db.ts holds one connection. */
export async function openTestDb({ migrate = true } = {}): Promise<TestDb> {
	const { closeDb, d1Query, migrateDb, openDb } = await import("./db.js");
	const dir = mkdtempSync(path.join(tmpdir(), "st-db-"));
	const file = path.join(dir, "db.sqlite");
	await openDb({ path: file, create: true });
	// Nothing here survives a crash anyway.
	await d1Query("PRAGMA synchronous = OFF");
	if (migrate) await migrateDb();
	const db = new DatabaseSync(file);
	db.exec("PRAGMA busy_timeout = 5000");
	db.exec("PRAGMA synchronous = OFF");
	db.exec("PRAGMA foreign_keys = ON");
	return {
		db,
		file,
		close: async () => {
			db.close();
			await closeDb();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
