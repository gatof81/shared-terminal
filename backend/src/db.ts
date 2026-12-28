/**
 * db.ts — the backend's database: one local SQLite file (`DB_PATH`). The
 * module everything imports: the connection (dbConnection.ts) and the schema
 * (migrations.ts), and here what joins them — apply the pending migrations,
 * create a new file.
 */

import { closeDb, dbQuery, openDb } from "./dbConnection.js";
import { logger } from "./logger.js";
import { MIGRATIONS } from "./migrations.js";

export {
	__resetDbCallsForTests,
	__setDieForTests,
	__workerForTests,
	assertEngine,
	closeDb,
	DbStatementError,
	dbQuery,
	getDbCallsSinceBoot,
	getDbFileBytes,
	getWalBytes,
	openDb,
} from "./dbConnection.js";
export {
	applyTaskHierarchy,
	MESSAGE_SEARCH_DDL,
	MIGRATIONS,
	type Migration,
	RETIRED_SESSION_COLUMNS,
	rebuildExternalWaits,
} from "./migrations.js";

/**
 * Apply every migration not yet recorded in `schema_migrations` (the worker
 * refuses a file without it; `openDb({ create: true })` makes it). Call once
 * on server startup.
 */
export async function migrateDb(): Promise<void> {
	logger.info("[db] running migrations…");
	const appliedRows = await dbQuery<{ version: number }>("SELECT version FROM schema_migrations");
	const applied = new Set(appliedRows.results.map((r) => r.version));
	let ran = 0;
	for (const m of MIGRATIONS) {
		if (applied.has(m.version)) continue;
		logger.info(`[db] applying migration ${m.version}: ${m.description}`);
		await m.apply();
		// INSERT OR IGNORE, not plain INSERT: `npm run db:migrate` racing the
		// server reads the same ledger and applies the same pending set —
		// harmless for the migrations themselves (idempotent, see the rules in
		// migrations.ts), but the second ledger write would hit the PRIMARY KEY and
		// fail that process. OR IGNORE turns the loser's write into a no-op.
		await dbQuery("INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)", [
			m.version,
			m.description,
		]);
		ran++;
	}
	logger.info(
		ran > 0
			? `[db] migrations complete (${ran} applied)`
			: "[db] migrations complete (schema up to date)",
	);
}

/** `npm run db:init`: create the database file with the whole schema. Refuses an existing one. */
export async function initDb(): Promise<void> {
	await openDb({ create: true });
	await migrateDb();
	await closeDb();
}
