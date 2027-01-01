/**
 * backup.ts — operator-level backup + restore of the whole deployment (#240).
 *
 * A backup is a directory containing:
 *   - db.sqlite            a verified copy of the whole database (dbSnapshot.ts)
 *   - workspaces/<sid>.tar.gz   the session workspace AND its uploads dir
 *                               (paths relative to WORKSPACE_ROOT, so restore
 *                               is a plain untar at the same root)
 *   - shared.tar.gz        the shared files the database names (`.shared/<sha256>`,
 *                          #894 R-C); absent when it names none
 *   - manifest.json        written LAST — its presence marks a complete run
 *
 * Backup runs as a process of its own while the server works. Restore needs
 * the server stopped (it checks, see lockTarget): it replaces the database
 * file, it does not merge. Two guards:
 *   - refuses an existing target database unless --force;
 *   - refuses a SECRETS_ENCRYPTION_KEY that can't decrypt a sample
 *     `secret`-typed blob of the snapshot — NO --force override, because a
 *     mismatched key silently corrupts every secret entry with no rotation
 *     path (see docs/SECRETS_ENCRYPTION_KEY.md). One decrypt round-trip up
 *     front, before any write.
 *
 * Both directions are host-shell tools (npm run backup / restore inside the
 * backend container), NOT API surface — dumping every credential hash and
 * ciphertext over HTTP would be a new attack surface for zero operational
 * gain. gzip, not zstd as #240 sketched: the session image and the backend
 * image both ship tar+gzip already, and adding a zstd dependency for the
 * compression delta on code-heavy workspaces isn't worth a new binary.
 * Level 1, not 6 (#1730, TAR_CREATE): faster, somewhat larger, same format.
 *
 * Running sessions are NOT quiesced: the database is one consistent
 * instant, but workspaces tar'd under load after it are point-in-time-ish,
 * same caveat every file-level backup has. Files tar reports as changed/removed/shrunk while it read
 * them are tolerated and listed per workspace in the manifest
 * (`concurrentChanges`) — see createTarball for exactly what is accepted.
 * Restore lands every previously-`running` session as `stopped` with
 * container_id NULL — the destination host has none of the source's
 * containers, which is exactly what reconcile() would conclude at next boot.
 */

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
	backupPerms,
	hardenBackups,
	parseHardenArgs,
	permsForBackup,
	secure,
} from "./backupPerms.js";
import { assertEngine, MIGRATIONS } from "./db.js";
import {
	inspectSnapshot,
	openDatabase,
	openSnapshot,
	SIDECARS,
	SNAPSHOT_FILE,
	type SnapshotFacts,
	takeSnapshot,
	verifySnapshot,
} from "./dbSnapshot.js";
import { logger } from "./logger.js";
import { decryptSecret, type EncryptedSecret } from "./secrets.js";
import type { DatabaseSync } from "./sqliteTypes.js";

const execFileP = promisify(execFile);

const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT ?? "/var/shared-terminal/workspaces";
// The shape of a session id as a path component.
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// What the removed conversation capture and container recreation left on
// disk. Nothing reads it any more, but it is the owner's data: a backup still
// carries it, and a restore keeps it out of the live tree (see restoreAll).
// `.conversations/<sid>/REVOKED|LIFTED` were per-session revocation markers,
// `.conversations/REVOKED_ALL` the global one.
const CONTROL_DIR = ".st-control";
const REVOKED_FILE = "REVOKED";
const LIFTED_FILE = "LIFTED";
const REVOKED_ALL_FILE = "REVOKED_ALL";

interface BackupManifest {
	version: 2;
	createdAt: string;
	schemaVersion: number;
	/** `db.sqlite`, as verified when it was written. */
	database: Pick<SnapshotFacts, "sha256" | "bytes">;
	/** Rows per table of `db.sqlite`. */
	tables: Record<string, number>;
	workspaces: Record<string, WorkspaceEntry>;
	/** `.conversations/REVOKED_ALL` existed: copied to `<backup>/REVOKED_ALL`
	 *  (inert data; a restore leaves it there). */
	globalRevocation?: true;
	/** `shared.tar.gz`: every `.shared/<sha256>` a `shared_files` row of the
	 *  snapshot names (absent = none). */
	shared?: {
		fileCount: number;
		tarBytes: number;
		/** Named by a row of the snapshot but absent from `.shared` when the
		 *  backup ran: not in the tarball, and the only absence restore accepts. */
		missing?: string[];
	};
	/** VAPID_PUBLIC_KEY when the backup was taken (public; absent = push not
	 *  configured). The subscriptions only work under the keypair they were
	 *  created for: restore warns on a mismatch. */
	vapidPublicKey?: string;
}

interface WorkspaceEntry {
	fileCount: number;
	tarBytes: number;
	/** Present only when tar reported files changing under it (a live
	 *  session): the tarball is structurally valid and restorable, but
	 *  the listed paths may hold a mix of old and new content, a
	 *  zero-padded tail, or be missing. Absent ⇔ no change was reported. */
	concurrentChanges?: {
		count: number;
		/** First CONCURRENT_PATHS_MAX entries, in tar's report order. */
		paths: Array<{ path: string; kind: ConcurrentChangeKind }>;
		truncated: boolean;
	};
}

type ConcurrentChangeKind = "changed" | "removed" | "shrank";

/** The database file of this deployment. */
function dbPath(): string {
	const p = process.env.DB_PATH ?? "";
	if (!path.isAbsolute(p)) throw new Error("DB_PATH must be set to the database's absolute path");
	return p;
}

// ── Backup ──────────────────────────────────────────────────────────────────

export async function runBackup(outDir: string): Promise<BackupManifest> {
	// Before anything is created: a malformed BACKUP_GROUP_GID refuses here.
	// Only a daily (`20*`, what the cron mirrors) gets the group mode; a backup
	// made for one operation (`pre-*`, …) stays root-only (owner, 2026-11-10).
	const configured = backupPerms();
	const perms = permsForBackup(outDir, configured);
	const source = dbPath();
	assertEngine();
	// The parent (normally `.backups`) is secured only when this run creates
	// it; an existing one is the operator's (hardenBackups brings it in line).
	const parent = path.dirname(path.resolve(outDir));
	const parentExisted = await fs.lstat(parent).then(
		() => true,
		() => false,
	);
	await fs.mkdir(outDir, { recursive: true });
	if ((await fs.readdir(outDir)).length > 0) {
		throw new Error(`backup dir ${outDir} is not empty — refusing to mix with an existing backup`);
	}
	// An outDir (or a parent this run created) owned by someone else could be
	// opened back up by that owner once the backup is in it.
	const me = process.getuid?.() ?? 0;
	for (const d of parentExisted ? [outDir] : [outDir, parent]) {
		if ((await fs.lstat(d)).uid !== me) {
			throw new Error(`backup dir ${d} is not owned by uid ${me} — refusing`);
		}
	}
	// The parent is `.backups`, the dailies' container, so it gets the
	// configured mode whatever this backup's own name: a first `pre-*` backup
	// on a fresh host must not leave it 0700 and lock the mirror out of every
	// later daily (hardenBackups puts it in the daily class too).
	if (!parentExisted) await secure(parent, "dir", configured);
	// The signature of a copy that relied on world-readable backups: the
	// parent is open to others while this run writes root-only output. Loud,
	// because that copy now fails on every new backup (#562).
	if (configured.gid === null && parentExisted && ((await fs.lstat(parent)).mode & 0o005) !== 0) {
		logger.warn(
			`[backup] ${parent} is readable by others but BACKUP_GROUP_GID is unset: this backup is ` +
				"root-only (0700/0600). A non-root off-host copy can no longer read it — set " +
				"BACKUP_GROUP_GID (docs/DEPLOYMENT.md, Backup & restore) or run the copy as root",
		);
	}
	// The backup dir is closed BEFORE anything is written into it: a file
	// created with the umask (tar, copyFile) is never reachable through it.
	await secure(outDir, "dir", perms);
	await fs.mkdir(path.join(outDir, "workspaces"));
	await secure(path.join(outDir, "workspaces"), "dir", perms);

	const dbFile = path.join(outDir, SNAPSHOT_FILE);
	await takeSnapshot(source, dbFile);
	await secure(dbFile, "file", perms);
	// Anything wrong throws here, long before there is a manifest.
	const { sha256, bytes, schemaVersion, tables } = await inspectSnapshot(dbFile);
	logger.info(
		`[backup] ${SNAPSHOT_FILE}: ${bytes} bytes, schema v${schemaVersion}, ` +
			`${Object.keys(tables).length} table(s), ${Object.values(tables).reduce((a, b) => a + b, 0)} row(s)`,
	);

	const manifest: BackupManifest = {
		version: 2,
		createdAt: new Date().toISOString(),
		schemaVersion,
		database: { sha256, bytes },
		tables,
		workspaces: {},
		...(process.env.VAPID_PUBLIC_KEY?.trim()
			? { vapidPublicKey: process.env.VAPID_PUBLIC_KEY.trim() }
			: {}),
	};

	// Tar every session's workspace (and uploads dir when present) that
	// exists on disk. Sessions whose dir is gone (hard-deleted out-of-band,
	// different host) are skipped — the row still travels, and /start
	// on the restored deployment recreates an empty workspace.
	for (const { session_id } of readSnapshot<{ session_id: string }>(
		dbFile,
		"SELECT session_id FROM sessions ORDER BY session_id",
	)) {
		const members: string[] = [];
		for (const rel of [
			session_id,
			path.join(".uploads", session_id),
			// The removed capture's event log and the session's control dir
			// (recreation records, relay markers …): inert data, carried so
			// nothing of it is lost. Restore keeps the control dir and the
			// revocation markers out of the live tree — see restoreAll.
			path.join(".conversations", session_id),
			path.join(CONTROL_DIR, session_id),
		]) {
			try {
				await fs.access(path.join(WORKSPACE_ROOT, rel));
				members.push(rel);
			} catch {
				/* absent — fine */
			}
		}
		if (members.length === 0) continue;
		const tarPath = path.join(outDir, "workspaces", `${session_id}.tar.gz`);
		const changes = await createTarball(tarPath, members);
		await secure(tarPath, "file", perms);
		// Structural check of what was just written: gzip CRC + every tar
		// header, end to end. The listing is also the manifest's count.
		const fileCount = (await verifyTarball(tarPath)).length;
		const tarBytes = (await fs.stat(tarPath)).size;
		const entry: WorkspaceEntry = { fileCount, tarBytes };
		if (changes.length > 0) {
			entry.concurrentChanges = {
				count: changes.length,
				paths: changes.slice(0, CONCURRENT_PATHS_MAX),
				truncated: changes.length > CONCURRENT_PATHS_MAX,
			};
			logger.warn(
				`[backup] workspace ${session_id}: ${changes.length} file(s) changed while being archived — ` +
					"tarball is valid but not a consistent snapshot of them (see manifest concurrentChanges)",
			);
		}
		manifest.workspaces[session_id] = entry;
		logger.info(`[backup] workspace ${session_id}: ${fileCount} entries, ${tarBytes} bytes`);
	}

	// Shared files (#894): after the snapshot, exactly what its rows name. A
	// later share is in neither; a file the snapshot names is never removed by
	// the collection while its row lives, so a missing one is content already
	// lost. It must not cost the night's backup of everything else: it is
	// listed in the manifest (restore accepts exactly those absences, and the
	// read answers 404 content-missing as it does today) and logged.
	const shas = snapshotShas(dbFile);
	if (shas.length > 0) {
		const present: string[] = [];
		const missing: string[] = [];
		for (const sha of shas) {
			const st = await fs.lstat(path.join(WORKSPACE_ROOT, SHARED_DIR, sha)).catch(() => null);
			(st?.isFile() ? present : missing).push(sha);
		}
		for (const sha of missing)
			logger.error(
				`[backup] shared file ${sha} is named by the database but missing from ${SHARED_DIR}/`,
			);
		const tarPath = path.join(outDir, SHARED_TARBALL);
		await createSharedTarball(tarPath, present);
		await secure(tarPath, "file", perms);
		const fileCount = (await verifyTarball(tarPath)).length;
		const tarBytes = (await fs.stat(tarPath)).size;
		manifest.shared = { fileCount, tarBytes, ...(missing.length ? { missing } : {}) };
		logger.info(
			`[backup] shared files: ${fileCount}, ${tarBytes} bytes${missing.length ? `, ${missing.length} missing` : ""}`,
		);
	}

	// The old global revocation marker is not inside any session's tarball.
	try {
		await fs.copyFile(
			path.join(WORKSPACE_ROOT, ".conversations", REVOKED_ALL_FILE),
			path.join(outDir, REVOKED_ALL_FILE),
		);
		await secure(path.join(outDir, REVOKED_ALL_FILE), "file", perms);
		manifest.globalRevocation = true;
		logger.info("[backup] .conversations/REVOKED_ALL present — carried as data");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}

	// Manifest last: an interrupted run leaves a dir without manifest.json,
	// which restore refuses — no half-backup can be replayed by accident.
	await fs.writeFile(
		path.join(outDir, "manifest.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
		{ mode: perms.fileMode },
	);
	await secure(path.join(outDir, "manifest.json"), "file", perms);
	logger.info(`[backup] complete → ${outDir}`);
	return manifest;
}

function readSnapshot<T>(file: string, sql: string): T[] {
	const db = openSnapshot(file);
	try {
		return db.prepare(sql).all() as T[];
	} finally {
		db.close();
	}
}

// ── Shared files ────────────────────────────────────────────────────────────

const SHARED_DIR = ".shared";
const SHARED_TARBALL = "shared.tar.gz";
const SHARED_MEMBER_RE = /^\.shared\/[0-9a-f]{64}$/;

/** The distinct sha256 a database's `shared_files` names (none before v35). */
function snapshotShas(file: string): string[] {
	const has = readSnapshot<{ n: number }>(
		file,
		"SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'shared_files'",
	)[0]?.n;
	if (!has) return [];
	return readSnapshot<{ sha256: string }>(
		file,
		"SELECT DISTINCT sha256 FROM shared_files ORDER BY sha256",
	).map((r) => r.sha256);
}

/** `.shared/<sha>` for each, from a list file (thousands of names exceed argv). Strict: any tar complaint fails. */
async function createSharedTarball(tarPath: string, shas: string[]): Promise<void> {
	const listDir = await fs.mkdtemp(path.join(os.tmpdir(), "st-shared-list-"));
	try {
		const list = path.join(listDir, "members");
		await fs.writeFile(list, shas.map((sha) => `${SHARED_DIR}/${sha}\n`).join(""), { mode: 0o600 });
		await execFileP(
			"tar",
			[
				...TAR_CREATE,
				tarPath,
				"-C",
				WORKSPACE_ROOT,
				"--no-recursion",
				"--verbatim-files-from",
				"-T",
				list,
			],
			{ env: tarEnv(), maxBuffer: TAR_MAX_BUFFER },
		).catch((err: { stderr?: unknown; message?: string }) => {
			throw new Error(
				`tar failed for ${SHARED_TARBALL}: ${String(err.stderr || err.message).trim()}`,
			);
		});
	} finally {
		await fs.rm(listDir, { recursive: true, force: true });
	}
}

/**
 * Before the restore's first write: `shared.tar.gz` holds only regular files
 * named `.shared/<64 hex>` (no directory, no link, nothing else), the counts
 * the manifest recorded, and every sha256 the snapshot's rows name except
 * exactly those the backup recorded as already missing. Returns
 * the tarball's path, or null when the backup has none (and needs none).
 */
async function preflightShared(
	inDir: string,
	manifest: BackupManifest,
	snapshot: string,
): Promise<string | null> {
	const tarPath = path.join(inDir, SHARED_TARBALL);
	const present = existsSync(tarPath);
	const needed = snapshotShas(snapshot);
	if (!manifest.shared) {
		if (present) throw new Error(`${SHARED_TARBALL} is not in the manifest — refusing`);
		if (needed.length > 0)
			throw new Error(
				`the database names ${needed.length} shared file(s) but the backup has no ${SHARED_TARBALL} — refusing`,
			);
		return null;
	}
	if (!present) throw new Error(`${SHARED_TARBALL} is in the manifest but not in the backup`);
	const { stdout: verbose } = await execFileP("tar", ["--numeric-owner", "-tvzf", tarPath], {
		env: tarEnv(),
		maxBuffer: TAR_MAX_BUFFER,
	});
	const lines = verbose.split("\n").filter((l) => l.trim() !== "");
	const entries = await verifyTarball(tarPath);
	if (lines.length !== entries.length)
		throw new Error(`${SHARED_TARBALL}: listing mismatch — refusing`);
	entries.forEach((e, i) => {
		if (!SHARED_MEMBER_RE.test(e) || lines[i]?.[0] !== "-") {
			throw new Error(
				`${SHARED_TARBALL}: ${JSON.stringify(e)} is not a regular .shared/<sha256> file — refusing`,
			);
		}
	});
	const tarBytes = (await fs.stat(tarPath)).size;
	if (manifest.shared.fileCount !== entries.length || manifest.shared.tarBytes !== tarBytes) {
		throw new Error(
			`${SHARED_TARBALL} has ${entries.length} entries in ${tarBytes} bytes, ` +
				`the manifest says ${manifest.shared.fileCount} in ${manifest.shared.tarBytes} — refusing`,
		);
	}
	const known = manifest.shared.missing ?? [];
	if (
		!Array.isArray(known) ||
		!known.every((x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x))
	)
		throw new Error("manifest.shared.missing is not a list of sha256 — refusing");
	const have = new Set(entries.map((e) => e.slice(SHARED_DIR.length + 1)));
	const absent = new Set(known);
	const missing = needed.filter((sha) => !have.has(sha) && !absent.has(sha));
	if (known.length > 0)
		logger.warn(
			`[restore] ${known.length} shared file(s) were already missing when the backup ran; their reads answer content-missing`,
		);
	if (missing.length > 0) {
		throw new Error(
			`${SHARED_TARBALL} lacks ${missing.length} shared file(s) the database names (first: ${missing[0]}) — refusing`,
		);
	}
	return tarPath;
}

/**
 * Extracted into a staging dir beside `.shared` (same filesystem), every file
 * hashed against its name — the name IS the content — and only when all
 * match, moved into place. A file already there has the same bytes by name.
 */
async function extractShared(tarPath: string): Promise<void> {
	const dir = path.join(WORKSPACE_ROOT, SHARED_DIR);
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const staging = await fs.mkdtemp(path.join(dir, ".restoring-"));
	try {
		await extractTarball(tarPath, ["-C", staging, "--no-same-owner"]);
		// Every named file may have been missing at backup time: an empty tarball.
		const files = await fs
			.readdir(path.join(staging, SHARED_DIR))
			.catch((err: NodeJS.ErrnoException) => {
				if (err.code === "ENOENT") return [] as string[];
				throw err;
			});
		for (const sha of files) {
			const got = await sha256Of(path.join(staging, SHARED_DIR, sha));
			if (got !== sha) {
				throw new Error(`${SHARED_TARBALL}: .shared/${sha} does not hash to its name — refusing`);
			}
		}
		for (const sha of files) {
			const from = path.join(staging, SHARED_DIR, sha);
			await fs.chmod(from, 0o600);
			await fs.rename(from, path.join(dir, sha));
		}
		await sync(dir);
		logger.info(`[restore] shared files: ${files.length}`);
	} finally {
		await fs.rm(staging, { recursive: true, force: true });
	}
}

async function sha256Of(file: string): Promise<string> {
	const hash = createHash("sha256");
	await new Promise<void>((resolve, reject) => {
		createReadStream(file)
			.on("data", (c) => hash.update(c))
			.on("error", reject)
			.on("end", resolve);
	});
	return hash.digest("hex");
}

// ── Tar ─────────────────────────────────────────────────────────────────────

const CONCURRENT_PATHS_MAX = 100;

// GNU tar's --create exit status: 0 = clean, 1 = "some files differ" (a
// file changed, shrank or vanished while being read — the archive itself
// is complete and well-formed), 2 = fatal (unreadable file, write error,
// …). A live session (Claude Code rewriting ~/.claude) routinely produces
// 1, so 1 is accepted — but ONLY when every stderr line is one of the
// three concurrent-change diagnostics below. Anything else on stderr, any
// other exit status, a signal, or a 1 with no recognised line fails the
// backup: an unreadable file must never pass as "changed". LC_ALL=C pins
// the message text these patterns match.
const CONCURRENT_PATTERNS: ReadonlyArray<{ re: RegExp; kind: ConcurrentChangeKind }> = [
	{ re: /^tar: (.+): file changed as we read it$/, kind: "changed" },
	{ re: /^tar: (.+): File removed before we read it$/, kind: "removed" },
	{ re: /^tar: (.+): File shrank by \d+ bytes; padding with zeros$/, kind: "shrank" },
];

/** Classify tar's stderr. `unknown` holds every line that is not a
 *  concurrent-change diagnostic; the caller fails on any of them. */
export function classifyTarStderr(stderr: string): {
	changes: Array<{ path: string; kind: ConcurrentChangeKind }>;
	unknown: string[];
} {
	const changes: Array<{ path: string; kind: ConcurrentChangeKind }> = [];
	const unknown: string[] = [];
	for (const line of stderr.split("\n")) {
		if (line.trim() === "") continue;
		const hit = CONCURRENT_PATTERNS.map((p) => ({ m: p.re.exec(line), kind: p.kind })).find(
			(x) => x.m !== null,
		);
		if (hit?.m) changes.push({ path: hit.m[1]!, kind: hit.kind });
		else unknown.push(line);
	}
	return { changes, unknown };
}

const tarEnv = (): NodeJS.ProcessEnv => ({ ...process.env, LC_ALL: "C" });
const TAR_MAX_BUFFER = 64 * 1024 * 1024;
// gzip -1, not tar -z's default 6 (#1730): on the server the backup is bound
// by one gzip process, and level 1 trades a larger file for a much shorter
// run. Still plain .tar.gz — restore (`tar -xzf`), verifyTarball and the
// kit's checks read it, and every older backup, unchanged. `-I` and not the
// GZIP variable: gzip warns on stderr that GZIP is obsolete, and any stderr
// line classifyTarStderr does not recognise fails a live workspace's tar.
const TAR_CREATE = ["-I", "gzip -1", "-cf"];

async function createTarball(
	tarPath: string,
	members: string[],
): Promise<Array<{ path: string; kind: ConcurrentChangeKind }>> {
	try {
		await execFileP("tar", [...TAR_CREATE, tarPath, "-C", WORKSPACE_ROOT, ...members], {
			env: tarEnv(),
			maxBuffer: TAR_MAX_BUFFER,
		});
		return [];
	} catch (err) {
		const e = err as { code?: unknown; signal?: unknown; stderr?: unknown };
		const stderr = typeof e.stderr === "string" ? e.stderr : "";
		if (e.code === 1 && e.signal == null) {
			const { changes, unknown } = classifyTarStderr(stderr);
			if (unknown.length === 0 && changes.length > 0) return changes;
		}
		throw new Error(
			`tar failed for ${path.basename(tarPath)} (exit ${String(e.code)}${e.signal ? `, signal ${String(e.signal)}` : ""}): ${stderr.trim() || (err as Error).message}`,
		);
	}
}

/** Full read of the tarball (decompression + every header). Throws on
 *  any error; returns the entry list. */
async function verifyTarball(tarPath: string): Promise<string[]> {
	const { stdout } = await execFileP("tar", ["-tzf", tarPath], {
		env: tarEnv(),
		maxBuffer: TAR_MAX_BUFFER,
	}).catch((err: { stderr?: unknown; message?: string }) => {
		throw new Error(
			`tarball ${path.basename(tarPath)} failed verification: ${String(err.stderr ?? err.message).trim()}`,
		);
	});
	return stdout.split("\n").filter((l) => l !== "");
}

// ── Restore ─────────────────────────────────────────────────────────────────

/** Deep-scan a parsed JSON value for the first {ciphertext, iv, tag}
 *  triple — the EncryptedSecret shape both env-var secrets and auth
 *  credentials persist. Used to pick the key-check sample. */
export function findEncryptedBlob(value: unknown): EncryptedSecret | null {
	if (value === null || typeof value !== "object") return null;
	const obj = value as Record<string, unknown>;
	if (
		typeof obj.ciphertext === "string" &&
		typeof obj.iv === "string" &&
		typeof obj.tag === "string"
	) {
		return { ciphertext: obj.ciphertext, iv: obj.iv, tag: obj.tag };
	}
	for (const v of Object.values(obj)) {
		const found = findEncryptedBlob(v);
		if (found !== null) return found;
	}
	return null;
}

/** The manifest of a complete backup this code understands; throws otherwise. */
export async function readManifest(inDir: string): Promise<BackupManifest> {
	const raw = await fs.readFile(path.join(inDir, "manifest.json"), "utf-8").catch(() => {
		throw new Error(
			`${inDir} has no readable manifest.json — not a complete backup (interrupted run?); refusing`,
		);
	});
	let m: BackupManifest;
	try {
		m = JSON.parse(raw) as BackupManifest;
	} catch {
		throw new Error("manifest.json is not valid JSON");
	}
	if ((m as { version?: unknown } | null)?.version === 1) {
		throw new Error(
			"this backup was taken before the database became a local file (.jsonl tables): " +
				"only the code tagged `pre-4c` restores it (docs/DEPLOYMENT.md, Backup & restore)",
		);
	}
	if (
		m?.version !== 2 ||
		!Number.isInteger(m.schemaVersion) ||
		typeof m.createdAt !== "string" ||
		typeof m.database?.sha256 !== "string" ||
		typeof m.database.bytes !== "number" ||
		typeof m.tables !== "object" ||
		m.tables === null
	) {
		throw new Error("manifest.json is not a backup manifest this code understands");
	}
	return m;
}

/** `<dir>/db.sqlite` is intact and the one the manifest describes; throws otherwise. */
export async function verifyBackupDatabase(inDir: string, m: BackupManifest): Promise<string> {
	const file = path.join(inDir, SNAPSHOT_FILE);
	await verifySnapshot(file, {
		...m.database,
		schemaVersion: m.schemaVersion,
		tables: m.tables,
	}).catch((err: Error) => {
		throw new Error(`the backup's database was refused: ${err.message}`);
	});
	return file;
}

/**
 * Everything the backup's own files and the environment can tell is decided
 * before the first write; then the target is locked, the workspaces are
 * extracted and the database file is installed LAST: a restore cut short on a
 * new host leaves no database, and the backend does not start without one.
 */
export async function runRestore(inDir: string, opts: { force?: boolean } = {}): Promise<void> {
	const target = dbPath();
	assertEngine();
	const manifest = await readManifest(inDir);
	const currentVersion = Math.max(...MIGRATIONS.map((m) => m.version));
	if (manifest.schemaVersion > currentVersion) {
		throw new Error(
			`backup schema v${manifest.schemaVersion} is NEWER than this code's v${currentVersion} — ` +
				"restore with a backend at least as new as the one that produced the backup",
		);
	}
	const workspaces = await preflightWorkspaces(inDir, manifest);
	const snapshot = await verifyBackupDatabase(inDir, manifest);
	checkSecretsKey(snapshot);
	const sharedTar = await preflightShared(inDir, manifest, snapshot);

	const lock = lockTarget(target, opts.force === true);
	try {
		const staged = await stageDatabase(snapshot, target, manifest);
		try {
			// Shared first: its check (every file hashes to its name) can only run on
			// extracted bytes, and a refusal there should come before any workspace moves.
			if (sharedTar) await extractShared(sharedTar);
			await extractWorkspaces(inDir, manifest, workspaces);
			await install(staged, target);
		} finally {
			await fs.rm(staged, { force: true });
		}
	} finally {
		// The replaced file (now `.replaced-*`): closing it touches nothing of the new one.
		lock?.close();
	}
	warnVapid(manifest);
	logger.info(`[restore] complete from ${inDir} (backup of ${manifest.createdAt})`);
}

// ── Restore: the database file ──────────────────────────────────────────────

/**
 * Nobody else may have the target open, `--force` included: replacing the file
 * under a live backend would leave it writing to a deleted one. Leaving WAL
 * mode is what another connection cannot coexist with (SQLITE_BUSY); a
 * checkpoint or an exclusive transaction alone does not notice an idle one
 * (#865, T0). The transaction then keeps everyone out until the rename.
 *
 * Returns the connection holding it, or null when there is no database yet.
 * From here to the rename this process must not open the target through `fs`:
 * closing any descriptor of it drops the lock.
 */
function lockTarget(target: string, force: boolean): DatabaseSync | null {
	const present = [target, ...SIDECARS.map((s) => target + s)].filter((f) => existsSync(f));
	if (present.length === 0) return null;
	if (!force) {
		throw new Error(
			`the target is not empty (${present.join(", ")}) — pass --force to REPLACE it with the backup's database`,
		);
	}
	if (!existsSync(target)) return null;
	let db: DatabaseSync | null = null;
	try {
		db = openDatabase(target, { mode: "rw" });
		const mode = (sql: string) =>
			(db!.prepare(sql).all() as Array<{ journal_mode: string }>)[0]?.journal_mode;
		const left = mode("PRAGMA journal_mode = DELETE");
		db.exec("BEGIN EXCLUSIVE");
		// A backend that started between those two put it back in WAL mode, where
		// this transaction excludes only writers.
		if (left !== "delete" || mode("PRAGMA journal_mode") !== "delete") {
			throw Object.assign(new Error("back in WAL mode"), { errcode: 5 });
		}
		return db;
	} catch (err) {
		db?.close();
		const { errcode, message } = err as Error & { errcode?: number };
		// SQLITE_BUSY, SQLITE_LOCKED.
		if (errcode !== undefined && [5, 6].includes(errcode & 255)) {
			throw new Error(
				`${target} is open in another process — stop the backend (docker compose stop app) and anything ` +
					"else using it, and run the restore again. Nothing was changed. --force does not skip this check.",
			);
		}
		throw new Error(
			`cannot tell whether anything has ${target} open (${message}, errcode ${errcode ?? "?"}): it may not be a ` +
				"database, or be damaged. Nothing was changed. Make sure the backend is stopped, move that file and any " +
				`${SIDECARS.map((s) => path.basename(target) + s).join(", ")} next to it somewhere else by hand, and run the restore again.`,
		);
	}
}

/** The snapshot, next to the target (same filesystem, so the rename is atomic) and as it will start. */
async function stageDatabase(
	snapshot: string,
	target: string,
	manifest: BackupManifest,
): Promise<string> {
	const staged = `${target}.restoring`;
	for (const f of [staged, ...SIDECARS.map((s) => staged + s)]) await fs.rm(f, { force: true });
	try {
		await fs.copyFile(snapshot, staged);
		await fs.chmod(staged, 0o600);
		// What gets installed is this copy, not the file checked above.
		await verifySnapshot(staged, {
			...manifest.database,
			schemaVersion: manifest.schemaVersion,
			tables: manifest.tables,
		});
		const db = openDatabase(staged, { mode: "rw" });
		try {
			// The destination host has none of the source's containers — land
			// previously-running rows exactly where reconcile() would put them.
			db.prepare(
				"UPDATE sessions SET status = 'stopped', container_id = NULL WHERE status = 'running'",
			).run();
		} finally {
			db.close();
		}
		return staged;
	} catch (err) {
		await fs.rm(staged, { force: true });
		throw err;
	}
}

async function install(staged: string, target: string): Promise<void> {
	// BEFORE the rename: SQLite would replay a leftover -wal (or roll back a
	// leftover -journal) of the old file into the new one.
	for (const s of SIDECARS) await fs.rm(target + s, { force: true });
	// copyFile and chmod reach the disk with this; SQLite synced only the page
	// it changed, and nothing at all when no session was running.
	await sync(staged);
	// The database being replaced stays under another name. A link, because
	// copying would open it (see lockTarget); it is complete in that one file,
	// the guard took it out of WAL mode. Only the operator removes it.
	const kept = `${target}.replaced-${new Date().toISOString().replace(/[:.]/g, "-")}`;
	const replacing = existsSync(target);
	if (replacing) await fs.link(target, kept);
	try {
		await fs.rename(staged, target);
	} catch (err) {
		// Still the live database: a second name for it would change with it.
		if (replacing) await fs.rm(kept, { force: true });
		throw err;
	}
	await sync(path.dirname(target));
	if (replacing) logger.info(`[restore] the previous database is kept as ${kept}`);
	logger.info(`[restore] ${target} installed`);
}

async function sync(p: string): Promise<void> {
	const fh = await fs.open(p, "r");
	try {
		await fh.sync();
	} finally {
		await fh.close();
	}
}

// SECRETS_ENCRYPTION_KEY check — NO force override (a wrong key corrupts every
// secret with no rotation path). One decrypt round-trip on the first encrypted
// blob found; a backup with no secrets has nothing at stake and skips.
function checkSecretsKey(snapshot: string): void {
	const rows = readSnapshot<Record<string, unknown>>(
		snapshot,
		"SELECT env_vars_json, auth_json FROM session_configs ORDER BY session_id",
	);
	// Project secrets (#892, v34): a backup from before them has no table.
	const project = readSnapshot<{ n: number }>(
		snapshot,
		"SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'project_secrets'",
	)[0]?.n
		? readSnapshot<EncryptedSecret>(
				snapshot,
				"SELECT ciphertext, iv, tag FROM project_secrets ORDER BY project_id, name LIMIT 1",
			).map((s) => JSON.stringify(s))
		: [];
	for (const raw of [...rows.flatMap((r) => [r.env_vars_json, r.auth_json]), ...project]) {
		if (typeof raw !== "string" || raw === "") continue;
		let sample: EncryptedSecret | null = null;
		try {
			sample = findEncryptedBlob(JSON.parse(raw));
		} catch {
			/* unparseable column — it travels as it is */
		}
		if (!sample) continue;
		try {
			decryptSecret(sample);
		} catch {
			throw new Error(
				"SECRETS_ENCRYPTION_KEY does not decrypt the backup's secrets — restore aborted " +
					"before any write. The destination must run the SOURCE deployment's key; see " +
					"docs/SECRETS_ENCRYPTION_KEY.md. (Deliberately not overridable with --force.)",
			);
		}
		logger.info("[restore] SECRETS_ENCRYPTION_KEY verified against a sample secret");
		return;
	}
}

// Restored either way (the operator may still install the source's keys), but
// a subscription only accepts pushes signed by the keypair it was created
// under: another key gets 403 from the push service, which is not a "gone"
// status, so sendToUser never prunes them on its own.
function warnVapid(manifest: BackupManifest): void {
	const here = process.env.VAPID_PUBLIC_KEY?.trim() || undefined;
	const n = manifest.tables.push_subscriptions ?? 0;
	if (n === 0 || manifest.vapidPublicKey === undefined || manifest.vapidPublicKey === here) return;
	logger.warn(
		`[restore] push_subscriptions: ${n} restored subscription(s) were created for another VAPID key — ` +
			(here
				? "this deployment's VAPID_PUBLIC_KEY differs, so push services will refuse them (403, never pruned)"
				: "VAPID is not configured here, so nothing will be sent to them") +
			". Install the source's VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY, or clear the rows and have each user " +
			"turn notifications off and on (docs/DEPLOYMENT.md, Backup & restore)",
	);
}

// ── Restore: the workspaces ─────────────────────────────────────────────────

interface WorkspaceTarball {
	file: string;
	sid: string;
	tarPath: string;
	/** Its member names, as listed by the check below. */
	entries: string[];
}

/**
 * Every check a workspace tarball must pass, for ALL of them, before the
 * restore's first write. Reads only. The extraction
 * runs later on this verdict: the backup directory must
 * not change while a restore runs (it is root's, and this is an operator tool).
 */
async function preflightWorkspaces(
	inDir: string,
	manifest: BackupManifest,
): Promise<WorkspaceTarball[]> {
	// Every tarball must be a session of THIS backup, named by a session id.
	// The name becomes the allowlist prefix and the exclusion patterns of the
	// extraction: a tarball named `.conversations.tar.gz` would otherwise turn
	// `.conversations/<victim>/LIFTED` into an in-scope entry that no
	// exclusion matches, extracted over another session's file.
	const wsDir = path.join(inDir, "workspaces");
	const tarballs = await fs.readdir(wsDir).catch(() => [] as string[]);
	const out: WorkspaceTarball[] = [];
	for (const file of tarballs) {
		if (!file.endsWith(".tar.gz")) continue;
		const sid = file.slice(0, -".tar.gz".length);
		if (!SESSION_ID_RE.test(sid) || !Object.keys(manifest.workspaces ?? {}).includes(sid)) {
			throw new Error(`workspace tarball ${file} is not a session of this backup — refusing`);
		}
		const tarPath = path.join(wsDir, file);
		// Entry allowlist: a tampered tarball must not be able to write outside
		// <sid>/ or .uploads/<sid>/ under WORKSPACE_ROOT (classic tar path
		// traversal).
		// LC_ALL=C on both listings: a name from this one is searched in a line
		// of the verbose one below, and tar escapes non-ASCII bytes by locale.
		const { stdout } = await execFileP("tar", ["-tzf", tarPath], {
			env: tarEnv(),
			maxBuffer: 64 * 1024 * 1024,
		});
		const entries = stdout.split("\n").filter((l) => l.trim() !== "");
		// Canonical names only: `<sid>//` or `<sid>/./` is the same path to
		// tar but would slip past the root-type rule below as "not a root"
		// (2nd review of #520: a symlink member `<sid>//` replaced the live
		// workspace root, which Docker then bind-mounts read-write).
		const odd = entries.find((e) => path.posix.normalize(e) !== e);
		if (odd !== undefined) {
			throw new Error(
				`workspace tarball ${file}: non-canonical member ${JSON.stringify(odd)} — refusing`,
			);
		}
		const ok = entries.every(
			(e) =>
				(e === sid ||
					e.startsWith(`${sid}/`) ||
					e.startsWith(`.uploads/${sid}/`) ||
					e === `.uploads/${sid}` ||
					e.startsWith(`.conversations/${sid}/`) ||
					e === `.conversations/${sid}` ||
					e.startsWith(`${CONTROL_DIR}/${sid}/`) ||
					e === `${CONTROL_DIR}/${sid}`) &&
				// As a path segment only: `a..b` is an ordinary file name.
				!e.split("/").includes(".."),
		);
		if (!ok) {
			throw new Error(`workspace tarball ${file} contains out-of-scope paths — refusing`);
		}
		// Member TYPES, from the verbose listing (same order, one line per
		// member). The session's root dirs must be directories (a symlink
		// `<sid>` would replace the live workspace root, which Docker then
		// bind-mounts read-write) and nothing under its conversations or
		// control dir may be a link: those dirs only ever held plain files
		// written by the backend, so a link there is a tampered backup.
		// Workspace content (`<sid>/…`, uploads) keeps its links.
		// LC_ALL=C + numeric owners: the hard-link rule below reads tar's
		// " link to " text, which is translated, after a name it must find.
		const { stdout: verbose } = await execFileP("tar", ["--numeric-owner", "-tvzf", tarPath], {
			env: tarEnv(),
			maxBuffer: 64 * 1024 * 1024,
		});
		const lines = verbose.split("\n").filter((l) => l.trim() !== "");
		const types = lines.map((l) => l[0]);
		if (types.length !== entries.length) {
			throw new Error(`workspace tarball ${file}: listing mismatch — refusing`);
		}
		const roots = new Set([
			sid,
			`.uploads/${sid}`,
			`.conversations/${sid}`,
			`${CONTROL_DIR}/${sid}`,
		]);
		entries.forEach((e, i) => {
			const name = e.replace(/\/$/, "");
			const t = types[i];
			const bad = roots.has(name)
				? t !== "d"
				: (name.startsWith(`.conversations/${sid}/`) ||
						name.startsWith(`${CONTROL_DIR}/${sid}/`)) &&
					t !== "-" &&
					t !== "d";
			if (bad) {
				throw new Error(
					`workspace tarball ${file}: ${JSON.stringify(name)} is not a plain file or directory — refusing`,
				);
			}
		});
		// Hard links. tar makes one with link(2) against whatever the target
		// path names under WORKSPACE_ROOT when the member is reached — `..` and
		// a leading `/` are stripped, not refused — so `<sid>/x link to
		// <other sid>/.env` would put another session's file (same inode, read
		// AND write) inside this session's bind mount. What tar itself writes
		// for two linked files is always "link to <a member it archived
		// earlier>"; only that shape is accepted, and only among the session's
		// own content (`<sid>/…`, `.uploads/<sid>/…`). "Earlier in the tarball"
		// is not "extracted earlier": the live pass below excludes the control
		// dir and the revocation markers, so a link to one of THOSE members
		// would resolve against the destination's live file (A's review of
		// #670) — and nothing legitimate links into those directories.
		const linkable = new Set<string>();
		entries.forEach((e, i) => {
			if (types[i] === "h") {
				const at = (lines[i] as string).indexOf(` ${e} link to `);
				const target = at < 0 ? null : (lines[i] as string).slice(at + e.length + 10);
				if (target === null || !linkable.has(target)) {
					throw new Error(
						`workspace tarball ${file}: hard link ${JSON.stringify(e)} does not point at an earlier file of the session's content in the same tarball — refusing`,
					);
				}
			}
			const content = e.startsWith(`${sid}/`) || e.startsWith(`.uploads/${sid}/`);
			if (content && (types[i] === "-" || types[i] === "l")) linkable.add(e);
		});
		// What the backup counted when it wrote this tarball: a different file
		// under the same name (an older copy, a transfer that kept a stale one)
		// lists and extracts without a single error.
		const want = manifest.workspaces[sid];
		const tarBytes = (await fs.stat(tarPath)).size;
		if (
			typeof want?.fileCount === "number" &&
			typeof want.tarBytes === "number" &&
			(want.fileCount !== entries.length || want.tarBytes !== tarBytes)
		) {
			throw new Error(
				`workspace tarball ${file} has ${entries.length} entries in ${tarBytes} bytes, ` +
					`the manifest says ${want.fileCount} in ${want.tarBytes} — refusing`,
			);
		}
		out.push({ file, sid, tarPath, entries });
	}
	// A session the manifest lists must have its tarball: without it the row
	// comes back with an empty workspace and the run would still say "complete".
	for (const sid of Object.keys(manifest.workspaces ?? {})) {
		if (!out.some((w) => w.sid === sid)) {
			throw new Error(`workspace tarball ${sid}.tar.gz is in the manifest but not in the backup`);
		}
	}
	return out;
}

async function extractWorkspaces(
	inDir: string,
	manifest: BackupManifest,
	workspaces: WorkspaceTarball[],
): Promise<void> {
	// Untar workspaces: every tarball already passed preflightWorkspaces.
	let evidenceDir: string | undefined;
	for (const { sid, tarPath, entries } of workspaces) {
		// Everything EXCEPT the session's control dir and its revocation
		// markers goes to its live place. Nothing reads those any more, but
		// they describe containers and operations of the SOURCE: in the live
		// tree they would replace the destination's own copies (its data,
		// and the newer state) and be acted on again by any older backend
		// rolled back onto this host. So they are extracted, as data, to an
		// evidence dir instead. `--anchored` keeps the patterns from matching
		// the same names inside the workspace itself.
		await extractTarball(tarPath, [
			"-C",
			WORKSPACE_ROOT,
			"--anchored",
			`--exclude=${CONTROL_DIR}`,
			`--exclude=.conversations/${sid}/${REVOKED_FILE}`,
			`--exclude=.conversations/${sid}/${LIFTED_FILE}`,
		]);
		const held = entries.filter(
			(e) =>
				e.replace(/\/$/, "") === `${CONTROL_DIR}/${sid}` ||
				e === `.conversations/${sid}/${REVOKED_FILE}` ||
				e === `.conversations/${sid}/${LIFTED_FILE}`,
		);
		if (held.length > 0) {
			evidenceDir ??= await makeEvidenceDir(manifest.createdAt);
			await extractTarball(tarPath, [
				"-C",
				evidenceDir,
				"--",
				...held.map((e) => e.replace(/\/$/, "")),
			]);
		}
		logger.info(`[restore] workspace ${sid}: ${entries.length} entries`);
	}
	if (evidenceDir) {
		logger.info(
			`[restore] the backup's control dirs and revocation markers are kept as evidence in ${evidenceDir} (nothing there is live)`,
		);
	}
	if (manifest.globalRevocation === true) {
		logger.info(
			`[restore] the backup's ${REVOKED_ALL_FILE} stays in ${inDir} (inert data, not installed)`,
		);
	}
}

/**
 * `tar -xzf <tarPath> ...args`, failing with tar's own words. A failed
 * extraction (a full disk above all) prints one line PER MEMBER, so the
 * stderr gets the listings' buffer, and if it outgrows even that, Node
 * kills tar and the error says only "stderr maxBuffer length exceeded":
 * what tar did print up to then is still the cause (#841), so the message
 * is built from it, cut to its first lines plus a count of the rest.
 */
async function extractTarball(tarPath: string, args: string[]): Promise<void> {
	try {
		await execFileP("tar", ["-xzf", tarPath, ...args], {
			env: tarEnv(),
			maxBuffer: TAR_MAX_BUFFER,
		});
	} catch (err) {
		const e = err as { code?: unknown; signal?: unknown; stderr?: unknown };
		const lines = (typeof e.stderr === "string" ? e.stderr : "")
			.split("\n")
			.filter((l) => l.trim() !== "");
		const shown = lines.slice(0, TAR_ERROR_LINES).join("\n");
		const more =
			lines.length > TAR_ERROR_LINES ? `\n(… ${lines.length - TAR_ERROR_LINES} more lines)` : "";
		const how =
			e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
				? "stopped: its stderr passed the buffer"
				: `exit ${String(e.code)}${e.signal ? `, signal ${String(e.signal)}` : ""}`;
		throw new Error(
			`extracting ${path.basename(tarPath)} failed (${how}): ${shown ? shown + more : (err as Error).message}`,
		);
	}
}

const TAR_ERROR_LINES = 5;

// ── Control evidence (restore) ──────────────────────────────────────────────

/**
 * `<WORKSPACE_ROOT>/.restore-evidence/<backup>-<random>/`: where a restore
 * extracts the backup's `.st-control/<sid>` and REVOKED/LIFTED. Never read by
 * the backend; kept for the operator until removed by hand.
 */
async function makeEvidenceDir(createdAt: string): Promise<string> {
	const parent = path.join(WORKSPACE_ROOT, ".restore-evidence");
	await fs.mkdir(parent, { recursive: true, mode: 0o700 });
	const dir = path.join(
		parent,
		`${createdAt.replace(/[^0-9A-Za-z]/g, "-")}-${randomBytes(4).toString("hex")}`,
	);
	await fs.mkdir(dir, { mode: 0o700 });
	return dir;
}

// ── CLI ─────────────────────────────────────────────────────────────────────

/* c8 ignore start — argv shell exercised manually / on the host, the
 * logic above is what the tests pin. `typeof require` guard: tsc emits
 * CommonJS (require defined, main-check works) but vitest imports this
 * file as ESM where bare `require` would throw at import time. */
if (typeof require !== "undefined" && require.main === module) {
	const [mode, dir, ...rest] = process.argv.slice(2);
	const force = rest.includes("--force");
	const usage =
		"usage: node dist/backup.js backup [outDir] | restore <inDir> [--force] | harden [backupsDir] [--write]";
	const run = async (): Promise<void> => {
		if (mode === "backup") {
			const out =
				dir ??
				path.join(WORKSPACE_ROOT, ".backups", new Date().toISOString().replace(/[:.]/g, "-"));
			await runBackup(out);
		} else if (mode === "restore") {
			if (!dir) throw new Error(usage);
			await runRestore(dir, { force });
		} else if (mode === "harden") {
			// #562 — existing backups. Dry run unless --write; at most one dir.
			const parsed = parseHardenArgs(process.argv.slice(3), path.join(WORKSPACE_ROOT, ".backups"));
			if (!parsed) throw new Error(usage);
			const { root, write } = parsed;
			const perms = backupPerms();
			const r = await hardenBackups(root, perms, { write });
			for (const cls of ["daily", "private"] as const) {
				const list = r.changes.filter((c) => c.class === cls);
				console.log(
					cls === "daily"
						? `── daily (.backups and 20*): ${list.length} — mode ∩ ${perms.gid === null ? "0700/0600" : `0750/0640, group ${perms.gid}`}`
						: `── private (pre-*, st-control-*, …): ${list.length} — mode ∩ 0700/0600, group unchanged`,
				);
				for (const c of list) {
					console.log(
						`${write ? "changed" : "would change"} ${c.kind} ${c.path}: ` +
							`${c.from.mode.toString(8)}:${c.from.gid} → ${c.to.mode.toString(8)}:${c.to.gid}`,
					);
				}
			}
			for (const k of r.skipped) console.log(`skipped ${k.path} (${k.reason})`);
			for (const g of r.groupUnreadable) {
				console.log(
					`group can't read ${g} (harden never widens — open it by hand if the mirror needs it)`,
				);
			}
			console.log(
				`${r.changes.length} entr${r.changes.length === 1 ? "y" : "ies"} ${write ? "changed" : "to change (dry run; --write applies)"}, ${r.skipped.length} skipped, ${r.groupUnreadable.length} unreadable by the group`,
			);
			if (r.groupUnreadable.length > 0) process.exitCode = 2;
			// Skipped entries keep their old (possibly world-readable) modes: say so
			// on the last line and in the exit code, not only in the listing.
			if (r.skipped.length > 0) {
				console.log(
					`${r.skipped.length} entr${r.skipped.length === 1 ? "y" : "ies"} NOT hardened — handle them by hand`,
				);
				process.exitCode = 2;
			}
		} else {
			throw new Error(usage);
		}
	};
	run().catch((err) => {
		console.error((err as Error).message);
		process.exit(1);
	});
}
/* c8 ignore stop */
