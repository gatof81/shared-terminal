/**
 * searchIndex.ts — check or repair the message search index (v40,
 * `agent_messages_fts`), an operator tool run with the backend STOPPED:
 *
 *   docker compose stop app
 *   docker compose run --rm --no-deps app npm run -s db:search-index -- check
 *   docker compose run --rm --no-deps app npm run -s db:search-index -- rebuild
 *   docker compose start app
 *
 * `check`: FTS5's 'integrity-check' WITH rank 1 — the index compared with
 * `agent_messages` row by row (without rank 1 an out-of-step index passes).
 * `rebuild`: the index rebuilt from every message (what migration v40 did),
 * then checked. The index is derived data: rebuilding loses nothing.
 *
 * Stopped, because the rebuild is one write transaction over every message:
 * a backend writing meanwhile would wait on it (busy_timeout) and its
 * requests time out. Prints a verdict only, never a row.
 * Exit: 0 ok, 1 out of step / failed, 2 no index (a database before v40).
 */

import { DbStatementError, dbQuery } from "./db.js";

/** SQLITE_CORRUPT_VTAB: how FTS5 reports an index that does not match (not fatal: dbWorker.ts). */
const CORRUPT_VTAB = 267;

export async function searchIndexState(): Promise<"ok" | "out-of-step" | "absent"> {
	const t = await dbQuery(
		"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_messages_fts'",
	);
	if (t.results.length === 0) return "absent";
	try {
		await dbQuery(
			"INSERT INTO agent_messages_fts (agent_messages_fts, rank) VALUES ('integrity-check', 1)",
		);
		return "ok";
	} catch (err) {
		if (err instanceof DbStatementError && err.errcode === CORRUPT_VTAB) return "out-of-step";
		throw err;
	}
}

export async function rebuildSearchIndex(): Promise<void> {
	await dbQuery("INSERT INTO agent_messages_fts (agent_messages_fts) VALUES ('rebuild')");
}

if (typeof require !== "undefined" && require.main === module) {
	const verb = process.argv[2];
	const run = async (): Promise<number> => {
		if (verb !== "check" && verb !== "rebuild") {
			console.error("usage: npm run db:search-index -- check | rebuild");
			return 2;
		}
		const { closeDb, openDb } = await import("./db.js");
		await openDb();
		try {
			if ((await searchIndexState()) === "absent") {
				console.log("no search index (a database before v40): start the backend to migrate");
				return 2;
			}
			if (verb === "rebuild") {
				const started = Date.now();
				await rebuildSearchIndex();
				console.log(`rebuilt in ${Date.now() - started} ms`);
			}
			const state = await searchIndexState();
			console.log(state === "ok" ? "search index: ok" : "search index: OUT OF STEP — run rebuild");
			return state === "ok" ? 0 : 1;
		} finally {
			await closeDb();
		}
	};
	run().then(
		(code) => process.exit(code),
		(err) => {
			console.error((err as Error).message);
			process.exit(1);
		},
	);
}
