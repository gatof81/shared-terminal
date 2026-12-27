/**
 * sqliteTypes.ts — the `node:sqlite` types the backend codes against: the real
 * ones minus `get()` and `iterate()`.
 *
 * Those two stop at the first row, so the statement is not run to its end and
 * a COMMIT that failed is reported as a success (#865, T0): only `all()` and
 * `run()` are allowed. @types/node 22 types both, so the narrowing has to live
 * here; Biome's `noRestrictedImports` (biome.json) keeps every module but the
 * two that construct a connection (dbWorker.ts, dbSnapshot.ts) from importing
 * the unnarrowed types straight from `node:sqlite`.
 */

import type * as NodeSqlite from "node:sqlite";

export type StatementSync = Omit<NodeSqlite.StatementSync, "get" | "iterate">;

export type DatabaseSync = Omit<NodeSqlite.DatabaseSync, "prepare"> & {
	prepare(sql: string): StatementSync;
};
