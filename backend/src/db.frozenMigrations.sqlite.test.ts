/**
 * db.frozenMigrations.sqlite.test.ts — the SQL of a shipped migration is
 * fixed text (#1527). v45's rank triggers and v47's / v52's task-deps
 * triggers were built from helpers the runtime shares (TASK_RANK_SQL,
 * waitDeliverySql): a change made for the runtime would have rewritten them
 * in silence, and a database created by initDb would get other triggers than
 * one migrated in production — the append-only rule broken unseen.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

// sha256 of each trigger's `sqlite_master.sql`, from a database migrated by
// main @ 1a137c6d — before the text was written out. Equal after: the
// freeze changed no byte of the schema.
const SHIPPED: Record<string, string> = {
	trg_task_rank_insert: "841ffff4202e2ecc56cace418abdf42c3b4846c0f633cb3554823054df0ead59",
	trg_task_rank_update: "7d6f12f34fc86c1b4235442ece799b7412886ffedf9059082ee272d7dbb7e05d",
	trg_task_deps_met: "1a99580733f85f4f77549392cb11a18114c43e1013ad77b50a33f9410e7f0b36",
	trg_task_deps_unlinked: "ad142eb5fda30eceb7b3ce8261474611da20338f11ea2e2a1c5ca9dc3df2bc19",
};

let t: TestDb;
beforeAll(async () => {
	t = await openTestDb();
});
afterAll(async () => {
	await t?.close();
});

describe("shipped migrations are fixed text (#1527)", () => {
	it("v45, v47 and v52 leave exactly the triggers they shipped with", () => {
		const rows = t.db
			.prepare(
				`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name IN (${Object.keys(
					SHIPPED,
				)
					.map(() => "?")
					.join(", ")}) ORDER BY name`,
			)
			.all(...Object.keys(SHIPPED)) as Array<{ name: string; sql: string }>;
		expect(
			Object.fromEntries(
				rows.map((r) => [r.name, createHash("sha256").update(r.sql).digest("hex")]),
			),
		).toEqual(SHIPPED);
	});

	it("db.ts takes no SQL from the runtime: no import from acp/, no shared rank helper", () => {
		const src = readFileSync(path.join(__dirname, "db.ts"), "utf8");
		const imports = [...src.matchAll(/^import\s+(?!type\b)[^;]*?\sfrom\s+"([^"]+)";/gms)].map(
			(m) => m[1],
		);
		expect(imports.filter((i) => i?.includes("/acp/"))).toEqual([]);
		expect(src).not.toMatch(/\bTASK_RANK_SQL\b/);
	});
});
