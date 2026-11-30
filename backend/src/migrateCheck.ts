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
import { closeDb, MIGRATIONS, migrateDb, openDb } from "./db.js";
import { fkViolations, integrityOk, openSnapshot, quoteIdent, tableNames } from "./dbSnapshot.js";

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
	ok: boolean;
}

export interface CheckReport {
	ok: boolean;
	backupCreatedAt: string;
	schemaFrom: number;
	schemaTo: number;
	tables: TableCheck[];
	/** Tables that did not exist at the backup's schema, with their row count after the migration (must be 0). */
	newTables: Array<{ name: string; rows: number }>;
	ledger: { versions: number; max: number };
	foreignKeys: number;
	integrity: string;
	failures: string[];
}

// ── The check ───────────────────────────────────────────────────────────────

export interface CheckOptions {
	/** The migration run on the copy; defaults to the real `migrateDb`. Tests inject one. */
	migrate?: () => Promise<void>;
}

/** The ledger is judged apart: it must change. */
const LEDGER = "schema_migrations";

export async function runMigrateCheck(
	backupDir: string,
	opts: CheckOptions = {},
): Promise<CheckReport> {
	const { manifest, snapshot } = await readBackup(backupDir);
	const latest = Math.max(...MIGRATIONS.map((m) => m.version));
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

		// Before.
		db = openSnapshot(file);
		const columns = new Map<string, string[]>();
		const tables: TableCheck[] = [];
		for (const name of tableNames(db)) {
			const cols = columnsOf(db, name);
			columns.set(name, cols);
			if (name === LEDGER) continue;
			const { rows, hash } = digest(db, name, cols);
			tables.push({
				name,
				rowsBefore: rows,
				rowsAfter: 0,
				hashBefore: hash,
				hashAfter: "",
				ok: true,
			});
		}
		db.close();
		db = null;

		// The migration under test, as a deployment runs it.
		await openDb({ path: file });
		try {
			await (opts.migrate ?? migrateDb)();
		} finally {
			await closeDb(); // checkpoints: the file alone is the whole database again
		}

		// After.
		db = openSnapshot(file);
		const failures: string[] = [];
		const after = new Set(tableNames(db));
		for (const t of tables) {
			if (!after.has(t.name)) {
				t.ok = false;
				failures.push(`${t.name}: the table is gone`);
				continue;
			}
			const kept = columnsOf(db, t.name);
			if (!columns.get(t.name)!.every((c) => kept.includes(c))) {
				t.ok = false;
				failures.push(`${t.name}: a pre-existing column is gone`);
				continue;
			}
			const { rows, hash } = digest(db, t.name, columns.get(t.name)!);
			t.rowsAfter = rows;
			t.hashAfter = hash;
			if (rows !== t.rowsBefore || hash !== t.hashBefore) {
				t.ok = false;
				failures.push(`${t.name}: content of the pre-existing columns changed`);
			}
		}
		// Tables the pending migrations create start empty: a migration that
		// copied or invented rows would show up here.
		const newTables: Array<{ name: string; rows: number }> = [];
		for (const name of after) {
			if (columns.has(name)) continue;
			const [r] = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(name)}`).all() as Array<{
				n: number;
			}>;
			const rows = r?.n ?? 0;
			newTables.push({ name, rows });
			if (rows !== 0) failures.push(`${name}: new table has ${rows} row(s) after the migration`);
		}
		const versions = (
			db.prepare(`SELECT version FROM ${LEDGER}`).all() as Array<{ version: number }>
		).map((r) => r.version);
		for (const m of MIGRATIONS)
			if (m.version > manifest.schemaVersion && !versions.includes(m.version))
				failures.push(`schema_migrations: v${m.version} not recorded`);
		const foreignKeys = fkViolations(db);
		if (foreignKeys > 0)
			failures.push(`foreign_key_check: ${foreignKeys} violation(s) after the migration`);
		const integrity = integrityOk(db) ? "ok" : "not ok";
		if (integrity !== "ok") failures.push("integrity_check: not ok");

		const ledger = { versions: versions.length, max: Math.max(0, ...versions) };
		return {
			ok: failures.length === 0,
			backupCreatedAt: manifest.createdAt,
			schemaFrom: manifest.schemaVersion,
			schemaTo: ledger.max,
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

function columnsOf(db: DatabaseSync, table: string): string[] {
	return (db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>)
		.map((c) => c.name)
		.sort();
}

/**
 * Rows and a SHA-256 over the given columns, in an order that depends on them
 * alone. Type and bytes of each value: node:sqlite reads a TEXT only up to its
 * first NUL, and an integer past 2^53 not at all.
 */
function digest(db: DatabaseSync, table: string, cols: string[]): { rows: number; hash: string } {
	const values = cols.flatMap((c) => [
		`typeof(${quoteIdent(c)})`,
		`CAST(${quoteIdent(c)} AS BLOB)`,
	]);
	const rows = db
		.prepare(
			`SELECT ${values.map((v, i) => `${v} AS v${i}`).join(", ")} FROM ${quoteIdent(table)} ORDER BY ${values.map((_, i) => i + 1).join(", ")}`,
		)
		.all() as Array<Record<string, string | Uint8Array | null>>;
	const h = createHash("sha256");
	h.update(`${table}\n${cols.join(",")}\n`);
	for (const r of rows)
		for (const [i] of values.entries()) {
			const v = r[`v${i}`] ?? "";
			h.update(`${v.length}:`);
			h.update(v);
		}
	return { rows: rows.length, hash: h.digest("hex") };
}

// ── Output ──────────────────────────────────────────────────────────────────

/** Counts, hashes and verdicts only. */
export function formatReport(dir: string, r: CheckReport): string {
	const out: string[] = [];
	out.push(`migrate-check: ${dir}`);
	out.push(`  backup of ${r.backupCreatedAt}, schema v${r.schemaFrom} → v${r.schemaTo}`);
	const w = Math.max(...r.tables.map((t) => t.name.length), 5);
	for (const t of r.tables) {
		out.push(
			`  ${t.name.padEnd(w)}  rows ${t.rowsBefore} → ${t.rowsAfter}  sha256 ${t.hashBefore} → ${t.hashAfter === t.hashBefore ? "same" : t.hashAfter}  ${t.ok ? "OK" : "FAIL"}`,
		);
	}
	out.push(`  schema_migrations: ${r.ledger.versions} version(s), max v${r.ledger.max}`);
	for (const t of r.newTables)
		out.push(`  new table ${t.name}: ${t.rows} row(s)  ${t.rows === 0 ? "OK" : "FAIL"}`);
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
