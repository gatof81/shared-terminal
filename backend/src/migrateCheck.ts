/**
 * migrateCheck.ts — release gate for a schema migration, run by the
 * operator against REAL data without that data leaving the host:
 *
 *   npm run db:migrate-check -- <backupDir>
 *
 * `<backupDir>` is a directory written by `npm run backup`. The check:
 *
 *   1. verifies its `db.sqlite` against the manifest, as `restore` does;
 *   2. copies it to a private temporary file (removed at the end);
 *   3. records, per table, the row count and a SHA-256 over every row;
 *   4. runs the real `migrateDb()` on the copy, which applies the pending
 *      migrations;
 *   5. checks: counts and hashes (of the pre-existing columns) unchanged,
 *      every pending migration in `schema_migrations`, new tables empty, no
 *      foreign key violation, `integrity_check` ok.
 *
 * A pending migration that rewrites existing data on purpose declares the
 * columns (`Migration.changes`): those are left out of the hash, the count
 * must still match and every other column stays identical, and the report
 * says how many rows changed — the number only.
 *
 * Output is counts, hashes and verdicts ONLY — never a row, a column value
 * or an SQLite error that could echo one (`env_vars`, secret blobs and
 * password hashes are in these tables). No network, never `DB_PATH`.
 * Read-only on the backup directory.
 *
 * Exit: 0 PASS, 1 FAIL, 2 refused (usage, unreadable or unsuitable backup).
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readManifest, verifyBackupDatabase } from "./backup.js";
import { closeDb, MIGRATIONS, type Migration, migrateDb, openDb } from "./db.js";
import {
	fkViolations,
	integrityOk,
	knowledgeSearchIndexOk,
	messageSearchIndexOk,
	openDatabase,
	openSnapshot,
	quoteIdent,
	tableNames,
} from "./dbSnapshot.js";

// ── Report ──────────────────────────────────────────────────────────────────

export class RefusedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RefusedError";
	}
}

export interface TableCheck {
	name: string;
	rowsBefore: number;
	rowsAfter: number;
	hashBefore: string;
	hashAfter: string;
	/** Columns the pending migrations declare they rewrite, left out of the hash. */
	declared: string[];
	/** Columns the pending migrations declare they drop (`drops`), left out of the hash. */
	droppedColumns: string[];
	/** The table itself is dropped by a pending migration's `drops`. */
	dropped: boolean;
	/** Rows whose pre-existing content changed; null when nothing is declared on the table. */
	rowsChanged: number | null;
	ok: boolean;
}

export interface CheckReport {
	ok: boolean;
	backupCreatedAt: string;
	schemaFrom: number;
	schemaTo: number;
	/** Wall clock of the pending migrations on the copy (the boot's delay before it serves). */
	migrateMs: number;
	tables: TableCheck[];
	/** Tables that did not exist at the backup's schema, with their row count after the migration (must be 0). */
	newTables: Array<{ name: string; rows: number; derived?: true }>;
	ledger: { versions: number; max: number };
	foreignKeys: number;
	integrity: string;
	failures: string[];
}

// ── The check ───────────────────────────────────────────────────────────────

export interface CheckOptions {
	/** The migration run on the copy; defaults to the real `migrateDb`. Tests inject one. */
	migrate?: () => Promise<void>;
	/** The migrations judged (latest, ledger, declarations); defaults to `MIGRATIONS`. Tests inject one. */
	migrations?: readonly Migration[];
}

/** The ledger is judged apart: it must change. */
const LEDGER = "schema_migrations";

export async function runMigrateCheck(
	backupDir: string,
	opts: CheckOptions = {},
): Promise<CheckReport> {
	const { manifest, snapshot } = await readBackup(backupDir);
	const migrations = opts.migrations ?? MIGRATIONS;
	const latest = Math.max(...migrations.map((m) => m.version));
	// The gate is for whatever this build adds over the backup: a backup
	// already at the build's latest version has nothing to prove.
	if (manifest.schemaVersion >= latest) {
		throw new RefusedError(
			`backup is already at schema v${manifest.schemaVersion} (≥ v${latest}, this build's latest): take the backup BEFORE deploying the migration`,
		);
	}
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "st-migrate-check-db-"));
	let db: DatabaseSync | null = null;
	try {
		const file = path.join(tmp, "db.sqlite");
		await fs.copyFile(snapshot, file);
		await fs.chmod(file, 0o600);

		// Only what the PENDING migrations declare is exempt: a declaration of
		// an already-applied migration says nothing about this run.
		const declared = new Map<string, Set<string>>();
		const dropTables = new Set<string>();
		const dropColumns = new Map<string, Set<string>>();
		for (const m of migrations)
			if (m.version > manifest.schemaVersion) {
				for (const c of m.changes ?? [])
					declared.set(c.table, (declared.get(c.table) ?? new Set()).add(c.column));
				for (const t of m.drops?.tables ?? []) dropTables.add(t);
				for (const [t, cs] of Object.entries(m.drops?.columns ?? {}))
					for (const c of cs) dropColumns.set(t, (dropColumns.get(t) ?? new Set()).add(c));
			}

		// Before.
		db = openSnapshot(file);
		const columns = new Map<string, string[]>();
		const tables: TableCheck[] = [];
		const rowsBefore = new Map<string, string[]>();
		for (const name of tableNames(db)) {
			const cols = columnsOf(db, name);
			columns.set(name, cols);
			if (name === LEDGER) continue;
			const exempt = cols.filter((c) => declared.get(name)?.has(c));
			const droppedColumns = cols.filter((c) => dropColumns.get(name)?.has(c));
			const { rows, hash } = digest(db, name, kept(cols, [...exempt, ...droppedColumns]));
			if (exempt.length > 0) rowsBefore.set(name, rowDigests(db, name, kept(cols, droppedColumns)));
			tables.push({
				name,
				rowsBefore: rows,
				rowsAfter: 0,
				hashBefore: hash,
				hashAfter: "",
				declared: exempt,
				droppedColumns,
				dropped: dropTables.has(name),
				rowsChanged: null,
				ok: true,
			});
		}
		db.close();
		db = null;

		// The migration under test, as a deployment runs it.
		await openDb({ path: file });
		const started = performance.now();
		let migrateMs: number;
		try {
			await (opts.migrate ?? migrateDb)();
			// What the deploy's boot will spend before it serves (v40 builds an index).
			migrateMs = Math.round(performance.now() - started);
		} finally {
			await closeDb(); // checkpoints: the file alone is the whole database again
		}

		// The search index a migration builds (v40) against its content, on a
		// writable connection of its own: the check is an FTS5 command (INSERT).
		const rw = openDatabase(file, {});
		let searchIndex: boolean | null;
		let knowledgeIndex: boolean | null;
		try {
			searchIndex = messageSearchIndexOk(rw);
			knowledgeIndex = knowledgeSearchIndexOk(rw);
		} finally {
			rw.close();
		}

		// After.
		db = openSnapshot(file);
		const failures: string[] = [];
		const after = new Set(tableNames(db));
		for (const t of tables) {
			if (!after.has(t.name)) {
				// Gone as a pending migration declared: reported, not a failure.
				if (t.dropped) continue;
				t.ok = false;
				failures.push(`${t.name}: the table is gone`);
				continue;
			}
			if (t.dropped) {
				t.ok = false;
				failures.push(`${t.name}: declared dropped but still there`);
				continue;
			}
			const now = columnsOf(db, t.name);
			const cols = kept(columns.get(t.name)!, t.droppedColumns);
			if (!cols.every((c) => now.includes(c))) {
				t.ok = false;
				failures.push(`${t.name}: a pre-existing column is gone`);
				continue;
			}
			const lingering = t.droppedColumns.filter((c) => now.includes(c));
			if (lingering.length) {
				t.ok = false;
				failures.push(`${t.name}: declared dropped but still there: ${lingering.join(",")}`);
				continue;
			}
			const { rows, hash } = digest(db, t.name, kept(cols, t.declared));
			t.rowsAfter = rows;
			t.hashAfter = hash;
			const before = rowsBefore.get(t.name);
			if (before) t.rowsChanged = changedRows(before, rowDigests(db, t.name, cols));
			if (rows !== t.rowsBefore || hash !== t.hashBefore) {
				t.ok = false;
				failures.push(`${t.name}: content of the pre-existing columns changed`);
			}
		}
		// Tables the pending migrations create start empty: a migration that
		// copied or invented rows would show up here. Except the derived ones a
		// pending migration declares (an index built from existing rows): their
		// rows are reported; integrity_check below also checks an FTS5 index.
		const derived = new Set(
			migrations.filter((m) => m.version > manifest.schemaVersion).flatMap((m) => m.derived ?? []),
		);
		const newTables: Array<{ name: string; rows: number; derived?: true }> = [];
		for (const name of after) {
			if (columns.has(name)) continue;
			const [r] = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(name)}`).all() as Array<{
				n: number;
			}>;
			const rows = r?.n ?? 0;
			if (derived.has(name)) {
				newTables.push({ name, rows, derived: true });
				continue;
			}
			newTables.push({ name, rows });
			if (rows !== 0) failures.push(`${name}: new table has ${rows} row(s) after the migration`);
		}
		const versions = (
			db.prepare(`SELECT version FROM ${LEDGER}`).all() as Array<{ version: number }>
		).map((r) => r.version);
		for (const m of migrations)
			if (m.version > manifest.schemaVersion && !versions.includes(m.version))
				failures.push(`schema_migrations: v${m.version} not recorded`);
		const foreignKeys = fkViolations(db);
		if (foreignKeys > 0)
			failures.push(`foreign_key_check: ${foreignKeys} violation(s) after the migration`);
		if (searchIndex === false)
			failures.push("agent_messages_fts: the index does not match agent_messages");
		if (knowledgeIndex === false)
			failures.push("knowledge_fts: the index does not match knowledge");
		const integrity = integrityOk(db) ? "ok" : "not ok";
		if (integrity !== "ok") failures.push("integrity_check: not ok");

		const ledger = { versions: versions.length, max: Math.max(0, ...versions) };
		return {
			ok: failures.length === 0,
			backupCreatedAt: manifest.createdAt,
			schemaFrom: manifest.schemaVersion,
			schemaTo: ledger.max,
			migrateMs,
			tables,
			newTables,
			ledger,
			foreignKeys,
			integrity,
			failures,
		};
	} finally {
		db?.close();
		await fs.rm(tmp, { recursive: true, force: true });
	}
}

/** Every reason here is made of names, counts and versions, never of a value. */
async function readBackup(dir: string) {
	try {
		const manifest = await readManifest(dir);
		return { manifest, snapshot: await verifyBackupDatabase(dir, manifest) };
	} catch (err) {
		throw new RefusedError((err as Error).message);
	}
}

function kept(cols: string[], exempt: string[]): string[] {
	return cols.filter((c) => !exempt.includes(c));
}

function columnsOf(db: DatabaseSync, table: string): string[] {
	return (db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>)
		.map((c) => c.name)
		.sort();
}

/**
 * Type and bytes of each value of the given columns, per row: node:sqlite
 * reads a TEXT only up to its first NUL, and an integer past 2^53 not at all.
 * Sorted on those values, so the order depends on the content alone.
 */
function rowValues(
	db: DatabaseSync,
	table: string,
	cols: string[],
): Array<Array<string | Uint8Array>> {
	const values = cols.flatMap((c) => [
		`typeof(${quoteIdent(c)})`,
		`CAST(${quoteIdent(c)} AS BLOB)`,
	]);
	const rows = db
		.prepare(
			`SELECT ${values.map((v, i) => `${v} AS v${i}`).join(", ")} FROM ${quoteIdent(table)} ORDER BY ${values.map((_, i) => i + 1).join(", ")}`,
		)
		.all() as Array<Record<string, string | Uint8Array | null>>;
	return rows.map((r) => values.map((_, i) => r[`v${i}`] ?? ""));
}

function feed(h: ReturnType<typeof createHash>, row: Array<string | Uint8Array>): void {
	for (const v of row) {
		h.update(`${v.length}:`);
		h.update(v);
	}
}

/** Rows and a SHA-256 over the given columns. */
function digest(db: DatabaseSync, table: string, cols: string[]): { rows: number; hash: string } {
	const rows = rowValues(db, table, cols);
	const h = createHash("sha256");
	h.update(`${table}\n${cols.join(",")}\n`);
	for (const r of rows) feed(h, r);
	return { rows: rows.length, hash: h.digest("hex") };
}

/** One SHA-256 per row over the given columns; never printed. */
function rowDigests(db: DatabaseSync, table: string, cols: string[]): string[] {
	return rowValues(db, table, cols).map((r) => {
		const h = createHash("sha256");
		feed(h, r);
		return h.digest("hex");
	});
}

/**
 * Rows of `before` with no identical row left in `after` (a multiset
 * difference: tables need not have a key). Counts equal, it is also the
 * number of rows the migration rewrote.
 */
function changedRows(before: string[], after: string[]): number {
	const left = new Map<string, number>();
	for (const d of after) left.set(d, (left.get(d) ?? 0) + 1);
	let changed = 0;
	for (const d of before) {
		const n = left.get(d) ?? 0;
		if (n > 0) left.set(d, n - 1);
		else changed++;
	}
	return changed;
}

// ── Output ──────────────────────────────────────────────────────────────────

/** Counts, hashes and verdicts only. */
export function formatReport(dir: string, r: CheckReport): string {
	const out: string[] = [];
	out.push(`migrate-check: ${dir}`);
	out.push(
		`  backup of ${r.backupCreatedAt}, schema v${r.schemaFrom} → v${r.schemaTo} in ${r.migrateMs} ms`,
	);
	const w = Math.max(...r.tables.map((t) => t.name.length), 5);
	for (const t of r.tables) {
		if (t.dropped) {
			out.push(
				`  ${t.name.padEnd(w)}  rows ${t.rowsBefore} → dropped as declared  ${t.ok ? "OK" : "FAIL"}`,
			);
			continue;
		}
		out.push(
			`  ${t.name.padEnd(w)}  rows ${t.rowsBefore} → ${t.rowsAfter}  sha256 ${t.hashBefore} → ${t.hashAfter === t.hashBefore ? "same" : t.hashAfter}${t.rowsChanged === null ? "" : `  declared ${t.declared.join(",")}: ${t.rowsChanged} row(s) changed`}${t.droppedColumns.length ? `  dropped as declared: ${t.droppedColumns.join(",")}` : ""}  ${t.ok ? "OK" : "FAIL"}`,
		);
	}
	out.push(`  schema_migrations: ${r.ledger.versions} version(s), max v${r.ledger.max}`);
	for (const t of r.newTables)
		out.push(
			`  new table ${t.name}: ${t.rows} row(s)  ${t.derived ? "derived OK" : t.rows === 0 ? "OK" : "FAIL"}`,
		);
	out.push(
		`  foreign_key_check: ${r.foreignKeys} violation(s) after  ${r.foreignKeys === 0 ? "OK" : "FAIL"}`,
	);
	out.push(`  integrity_check: ${r.integrity}  ${r.integrity === "ok" ? "OK" : "FAIL"}`);
	for (const f of r.failures) out.push(`  - ${f}`);
	out.push(r.ok ? "PASS" : "FAIL");
	return out.join("\n");
}

/* c8 ignore start — argv shell, exercised by hand on the host */
if (typeof require !== "undefined" && require.main === module) {
	const dir = process.argv[2];
	if (!dir || process.argv.length > 3) {
		process.stderr.write("usage: npm run db:migrate-check -- <backupDir>\n");
		process.exit(2);
	}
	const abs = path.resolve(dir);
	runMigrateCheck(abs).then(
		(r) => {
			process.stdout.write(`${formatReport(abs, r)}\n`);
			process.exit(r.ok ? 0 : 1);
		},
		(err: unknown) => {
			const refused = err instanceof RefusedError;
			// Refusals are this tool's own words; anything else is summarised
			// by class, since an unexpected error could carry a value.
			process.stderr.write(
				`migrate-check: REFUSED — ${refused ? (err as Error).message : `unexpected ${(err as Error)?.name ?? "error"}`}\n`,
			);
			process.exit(2);
		},
	);
}
/* c8 ignore stop */
