/**
 * dbSnapshot.ts — a complete copy of the database as ONE closed file, what a
 * backup stores (`db.sqlite`), a restore installs and migrateCheck works on.
 *
 * A snapshot is in rollback-journal mode and nobody writes it, so it is always
 * opened read-only and immutable: no lock, no `-wal`/`-shm` next to it.
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DatabaseSync as DatabaseSyncT } from "./sqliteTypes.js";

// Through require: Vite's resolver (vitest 2) does not know `node:sqlite` as a builtin.
const { DatabaseSync, backup } = createRequire(__filename)(
	"node:sqlite",
) as typeof import("node:sqlite");

export const SNAPSHOT_FILE = "db.sqlite";

/** What SQLite may keep next to a database file. */
export const SIDECARS = ["-wal", "-shm", "-journal"] as const;

export interface SnapshotFacts {
	sha256: string;
	bytes: number;
	schemaVersion: number;
	/** Rows per table: every table of the file, the ledger included. */
	tables: Record<string, number>;
}

/** A CLI's refusal (exit 2): the input is not what it can work on; nothing was changed. */
export class RefusedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RefusedError";
	}
}

function openNative(file: string, query: Record<string, string>) {
	const url = pathToFileURL(file);
	for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
	return new DatabaseSync(url);
}

export const openDatabase = (file: string, query: Record<string, string>): DatabaseSyncT =>
	openNative(file, query);

export const openSnapshot = (file: string): DatabaseSyncT =>
	openDatabase(file, { mode: "ro", immutable: "1" });

export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export function tableNames(db: DatabaseSyncT): string[] {
	const rows = db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
		)
		.all() as Array<{ name: string }>;
	return rows.map((r) => r.name);
}

/** SQLite's own verdict on the whole file; never its text, which could quote data. */
export function integrityOk(db: DatabaseSyncT): boolean {
	const rows = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>;
	return rows.length === 1 && rows[0]?.integrity_check === "ok";
}

/**
 * Whether the message search index (v40) matches `agent_messages` row by row;
 * null when the file has no index (before v40). FTS5's 'integrity-check' WITH
 * rank 1: without it (and in `PRAGMA integrity_check`) an external-content
 * index is checked only against itself, and one that missed an update still
 * passes — verified on SQLite 3.53. It is an INSERT, so `db` must be a
 * writable connection of its own: never through `dbQuery`, where the
 * mismatch (SQLITE_CORRUPT_VTAB) would stop the backend.
 */
export function messageSearchIndexOk(db: DatabaseSyncT): boolean | null {
	return ftsIndexOk(db, "agent_messages_fts");
}

/** The same check for v57's `knowledge_fts` (acp/knowledge.ts). */
export function knowledgeSearchIndexOk(db: DatabaseSyncT): boolean | null {
	return ftsIndexOk(db, "knowledge_fts");
}

// An external-content FTS5 index against its content table: FTS5's own
// 'integrity-check' with rank 1 compares the index with the content (rank 0
// checks only the index's internal structure). null = no such index (a
// database before its migration).
function ftsIndexOk(
	db: DatabaseSyncT,
	table: "agent_messages_fts" | "knowledge_fts",
): boolean | null {
	const t = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").all(table);
	if (t.length === 0) return null;
	try {
		db.prepare(`INSERT INTO ${table} (${table}, rank) VALUES ('integrity-check', 1)`).run();
		return true;
	} catch (err) {
		// SQLITE_CORRUPT_VTAB exactly: a plain CORRUPT (11) is the database itself,
		// not the index — no rebuild repairs it, so it is thrown, not "out of step".
		if ((err as { errcode?: number }).errcode === 267) return false;
		throw err;
	}
}

export const fkViolations = (db: DatabaseSyncT): number =>
	db.prepare("PRAGMA foreign_key_check").all().length;

async function sha256File(file: string): Promise<string> {
	const h = createHash("sha256");
	for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
	return h.digest("hex");
}

/**
 * Copy the live database (a server may be writing it) into `dest`. `rate: -1`
 * = one step: with several, each write in between starts the copy over, and
 * under a steady writer it never ends (#865, T0).
 */
export async function takeSnapshot(source: string, dest: string): Promise<void> {
	// backup() takes the native connection, not the narrowed type.
	const src = openNative(source, { mode: "ro" });
	try {
		await backup(src, dest, { rate: -1 });
	} finally {
		src.close();
	}
	// The copy comes out in WAL mode, and opening it would change what is beside it.
	const copy = openDatabase(dest, { mode: "rw" });
	try {
		const [r] = copy.prepare("PRAGMA journal_mode = DELETE").all() as Array<{
			journal_mode: string;
		}>;
		if (r?.journal_mode !== "delete") throw new Error("the snapshot stayed in WAL mode");
	} finally {
		copy.close();
	}
}

/** Everything a snapshot must be, read from the file; throws on anything wrong. */
export async function inspectSnapshot(file: string): Promise<SnapshotFacts> {
	// Immutable ignores them, so what SQLite would make of the file with them is unknown.
	const beside = SIDECARS.map((s) => file + s).find((f) => existsSync(f));
	if (beside !== undefined) throw new Error(`${path.basename(beside)} is next to the snapshot`);
	const bytes = (await fs.stat(file)).size;
	const sha256 = await sha256File(file);
	const db = openSnapshot(file);
	try {
		if (!integrityOk(db)) throw new Error("integrity_check failed");
		const fks = fkViolations(db);
		if (fks > 0) throw new Error(`foreign_key_check: ${fks} violation(s)`);
		const tables: Record<string, number> = {};
		for (const t of tableNames(db)) {
			const [r] = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(t)}`).all() as Array<{
				n: number;
			}>;
			tables[t] = r?.n ?? 0;
		}
		if (!("schema_migrations" in tables)) throw new Error("no schema_migrations table");
		const [v] = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").all() as Array<{
			v: number | null;
		}>;
		return { sha256, bytes, schemaVersion: v?.v ?? 0, tables };
	} finally {
		db.close();
	}
}

/** `inspectSnapshot`, plus: it is the one the manifest describes. */
export async function verifySnapshot(file: string, want: SnapshotFacts): Promise<void> {
	const bytes = (await fs.stat(file)).size;
	if (bytes !== want.bytes) {
		throw new Error(`${SNAPSHOT_FILE} is ${bytes} bytes, the manifest says ${want.bytes}`);
	}
	if ((await sha256File(file)) !== want.sha256) {
		throw new Error(`${SNAPSHOT_FILE} is not the file the manifest describes (sha256)`);
	}
	const got = await inspectSnapshot(file);
	if (got.schemaVersion !== want.schemaVersion) {
		throw new Error(
			`${SNAPSHOT_FILE} is schema v${got.schemaVersion}, the manifest says v${want.schemaVersion}`,
		);
	}
	for (const t of new Set([...Object.keys(got.tables), ...Object.keys(want.tables)])) {
		if (got.tables[t] !== want.tables[t]) {
			throw new Error(
				`${t}: ${got.tables[t] ?? "no table"} row(s), the manifest says ${want.tables[t] ?? "no table"}`,
			);
		}
	}
}
