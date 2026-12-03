/**
 * acp/shared.ts — shared files (#894 R-C, v35 `shared_files`): what an agent
 * shares with `st share` so the person sees it in the topic and the
 * project's library. Stored by the PROJECT, not in a session: cleaning a
 * work or deleting the agent's session leaves it where it was.
 *
 * Content-addressed: `<WORKSPACE_ROOT>/.shared/<sha256>`, one file per
 * content. Order of a write: the upload (multer, `.tmp-uploads`, same
 * filesystem) is hashed, fsynced and renamed to its name, the directory
 * fsynced, and only THEN the row is inserted — with the project's quota in
 * the same statement. So every row has its file; a failure after the rename
 * (the quota lost to a concurrent share, the database refusing) leaves a
 * file without a row, which the explicit collection (`collect`) removes.
 * Nothing unlinks a file outside that collection: another share may have just
 * renamed the same content and be about to insert its row.
 *
 * Nothing here logs content: ids, names and sizes only.
 */

import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { dbQuery } from "../db.js";
import { sanitiseUploadName } from "../dockerManager.js";
import { logger } from "../logger.js";
import { IMAGE_MIME_BY_EXT } from "../routes/files.js";
import { redactorFor } from "./projectSecrets.js";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
export const SHA256_RE = /^[0-9a-f]{64}$/;
/** One file at most (video, when it comes, gets its own). */
export const SHARED_MAX_BYTES = 25 * 1024 * 1024;
/** Per project (and per owner for direct messages), live rows: ACP_SHARED_QUOTA_MB. */
export const SHARED_DEFAULT_QUOTA_MB = 2048;
/**
 * A file the collection finds without a row is left alone while it is this
 * young: a share renames its content BEFORE it inserts the row (and a share
 * of content already stored refreshes the file's mtime by renaming over it).
 */
export const COLLECT_GRACE_MS = 60 * 60 * 1000;
/** Attachments of one message at most. */
export const MAX_ATTACHMENTS = 10;
/** Library page size, and its cap. */
export const LIBRARY_PAGE = 50;
/** Logically deleted rows are kept this long before the collection drops them (ACP_SHARED_RETAIN_DAYS). */
export const SHARED_DEFAULT_RETAIN_DAYS = 30;

interface SharedType {
	mime: string;
	/** Read as text for the secret check. */
	text: boolean;
}

// The types v1 accepts, by lowercase extension. A Map (the key comes from a
// file name: `constructor` must miss). Video is a later step: one more entry
// and its own size cap.
export const SHARED_TYPES: ReadonlyMap<string, SharedType> = new Map<string, SharedType>([
	...[...IMAGE_MIME_BY_EXT].map(
		([ext, mime]) => [ext, { mime, text: ext === "svg" }] as [string, SharedType],
	),
	["pdf", { mime: "application/pdf", text: false }],
	["md", { mime: "text/markdown", text: true }],
	["txt", { mime: "text/plain", text: true }],
	["log", { mime: "text/plain", text: true }],
	["json", { mime: "application/json", text: true }],
	["csv", { mime: "text/csv", text: true }],
	["zip", { mime: "application/zip", text: false }],
]);

export function sharedTypeOf(name: string): SharedType | null {
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return null;
	return SHARED_TYPES.get(name.slice(dot + 1).toLowerCase()) ?? null;
}

export class SharedError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

export interface SharedRow {
	id: number;
	owner_user_id: string;
	project_id: string | null;
	message_id: number | null;
	conversation_id: string | null;
	author_agent_id: string | null;
	author_name: string | null;
	name: string;
	mime: string;
	size: number;
	sha256: string;
	created_at: string;
	deleted_at: string | null;
}

/** What the API answers about one. `ref` is what goes in a message: `shared:<id>`. */
export function sharedView(r: SharedRow) {
	return {
		id: r.id,
		ref: `shared:${r.id}`,
		name: r.name,
		mime: r.mime,
		size: r.size,
		projectId: r.project_id,
		messageId: r.message_id,
		conversationId: r.conversation_id,
		author: r.author_name,
		createdAt: r.created_at,
	};
}

export interface SharePut {
	ownerUserId: string;
	projectId: string | null;
	messageId: number | null;
	conversationId: string | null;
	/** null = the person. */
	author: { agentId: string; name: string } | null;
	/** The upload's temporary file (removed or renamed here, whatever the outcome). */
	tmpPath: string;
	originalName: string;
}

export interface CollectReport {
	rowsDropped: number;
	filesRemoved: number;
	bytesRemoved: number;
	/** Files kept although no row names them: younger than COLLECT_GRACE_MS. */
	filesYoung: number;
	/** Entries of `.shared` that are not `<64 hex>` regular files: never touched. */
	foreign: string[];
}

export class SharedStore {
	constructor(
		readonly workspaceRoot: string,
		readonly quotaBytes: number,
	) {}

	static fromEnv(workspaceRoot: string): SharedStore {
		const mb = Number(process.env.ACP_SHARED_QUOTA_MB ?? SHARED_DEFAULT_QUOTA_MB);
		if (!Number.isFinite(mb) || mb <= 0)
			throw new Error("ACP_SHARED_QUOTA_MB must be a positive number");
		return new SharedStore(workspaceRoot, Math.floor(mb * 1024 * 1024));
	}

	get dir(): string {
		return path.join(this.workspaceRoot, ".shared");
	}

	/** Where multer writes the upload: same filesystem as `dir`, swept at boot. */
	get tmpDir(): string {
		return path.join(this.workspaceRoot, ".tmp-uploads");
	}

	fileOf(sha256: string): string {
		if (!SHA256_RE.test(sha256)) throw new Error("not a sha256");
		return path.join(this.dir, sha256);
	}

	async put(p: SharePut): Promise<SharedRow> {
		try {
			return await this.#put(p);
		} finally {
			// Renamed ⇒ ENOENT; any refusal before ⇒ the upload goes.
			await fs.unlink(p.tmpPath).catch(() => undefined);
		}
	}

	async #put(p: SharePut): Promise<SharedRow> {
		const name = sanitiseUploadName(p.originalName);
		const type = sharedTypeOf(name);
		if (!type)
			throw new SharedError(415, "unsupported-type", { allowed: [...SHARED_TYPES.keys()] });
		const size = (await fs.stat(p.tmpPath)).size;
		if (size > SHARED_MAX_BYTES)
			throw new SharedError(413, "too-large", { maxBytes: SHARED_MAX_BYTES, bytes: size });
		// A text file carrying a live secret's value is refused, not redacted:
		// its bytes are the content address, and a rewritten file is not what
		// the agent shared.
		if (type.text) {
			const text = await fs.readFile(p.tmpPath, "utf8");
			const redact = await redactorFor(p.ownerUserId);
			if (redact(text) !== text) throw new SharedError(422, "contains-secret");
		}
		// Before any rename: a share over the quota leaves nothing behind in the
		// usual case. The INSERT below is what decides.
		const used = await this.usedBytes(p.ownerUserId, p.projectId);
		if (used + size > this.quotaBytes)
			throw new SharedError(413, "quota-exceeded", {
				quotaBytes: this.quotaBytes,
				usedBytes: used,
				bytes: size,
			});
		const sha256 = await this.#store(p.tmpPath);
		const r = await dbQuery<SharedRow>(
			`INSERT INTO shared_files (owner_user_id, project_id, message_id, conversation_id,
				author_agent_id, author_name, name, mime, size, sha256)
			 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			 WHERE (SELECT COALESCE(SUM(size), 0) FROM shared_files
				WHERE owner_user_id = ? AND project_id IS ? AND deleted_at IS NULL) + ? <= ?
			 RETURNING *`,
			[
				p.ownerUserId,
				p.projectId,
				p.messageId,
				p.conversationId,
				p.author?.agentId ?? null,
				p.author?.name ?? null,
				name,
				type.mime,
				size,
				sha256,
				p.ownerUserId,
				p.projectId,
				size,
				this.quotaBytes,
			],
		);
		const row = r.results[0];
		if (!row) {
			// Lost to a concurrent share: the file stays for the collection.
			throw new SharedError(413, "quota-exceeded", {
				quotaBytes: this.quotaBytes,
				usedBytes: await this.usedBytes(p.ownerUserId, p.projectId),
				bytes: size,
			});
		}
		logger.info(
			`[acp] shared #${row.id} ${row.name} (${row.size} bytes) by ${row.author_name ? `@${row.author_name}` : "the person"}`,
		);
		return row;
	}

	/** Hash, fsync, rename to its content name, fsync the directory. Returns the sha256. */
	async #store(tmpPath: string): Promise<string> {
		const hash = createHash("sha256");
		await new Promise<void>((resolve, reject) => {
			createReadStream(tmpPath)
				.on("data", (c) => hash.update(c))
				.on("error", reject)
				.on("end", resolve);
		});
		const sha256 = hash.digest("hex");
		const fh = await fs.open(tmpPath, "r");
		try {
			await fh.sync();
		} finally {
			await fh.close();
		}
		await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
		await fs.chmod(tmpPath, 0o600);
		// Over an existing copy too: same bytes, and the fresh mtime keeps the
		// collection off it until this share's row is in.
		await fs.rename(tmpPath, this.fileOf(sha256));
		const dh = await fs.open(this.dir, "r");
		try {
			await dh.sync();
		} finally {
			await dh.close();
		}
		return sha256;
	}

	async usedBytes(ownerUserId: string, projectId: string | null): Promise<number> {
		const r = await dbQuery<{ used: number }>(
			`SELECT COALESCE(SUM(size), 0) AS used FROM shared_files
			 WHERE owner_user_id = ? AND project_id IS ? AND deleted_at IS NULL`,
			[ownerUserId, projectId],
		);
		return Number(r.results[0]?.used ?? 0);
	}

	/** A live (not deleted) one of this owner. */
	async get(ownerUserId: string, id: number): Promise<SharedRow | null> {
		const r = await dbQuery<SharedRow>(
			"SELECT * FROM shared_files WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL",
			[id, ownerUserId],
		);
		return r.results[0] ?? null;
	}

	/**
	 * What the person attaches to a message: live files of theirs in the
	 * message's scope (`projectId` NULL = a direct message). Throws on any id
	 * that is not one: nothing is sent with a missing attachment.
	 */
	async attachable(
		ownerUserId: string,
		raw: unknown,
		projectId: string | null,
	): Promise<SharedRow[]> {
		if (
			!Array.isArray(raw) ||
			raw.length > MAX_ATTACHMENTS ||
			!raw.every((x) => Number.isSafeInteger(x) && (x as number) > 0)
		)
			throw new SharedError(400, "bad-attachments", { max: MAX_ATTACHMENTS });
		const ids = [...new Set(raw as number[])];
		if (!ids.length) return [];
		const r = await dbQuery<SharedRow>(
			`SELECT * FROM shared_files WHERE owner_user_id = ? AND deleted_at IS NULL
			 AND id IN (${ids.map(() => "?").join(", ")}) ORDER BY id`,
			[ownerUserId, ...ids],
		);
		const missing = ids.filter((id) => !r.results.some((x) => x.id === id));
		if (missing.length) throw new SharedError(404, "attachment-not-found", { ids: missing });
		const away = r.results.filter((x) => x.project_id !== projectId).map((x) => x.id);
		if (away.length) throw new SharedError(400, "attachment-other-scope", { ids: away });
		return r.results;
	}

	/**
	 * Attaches files to a post (its `client_id`), BEFORE its messages are
	 * written: a runner that claims one at once finds them. Idempotent (a
	 * retried send attaches again).
	 */
	async attach(ownerUserId: string, clientId: string, files: SharedRow[]): Promise<void> {
		if (!files.length) return;
		await dbQuery(
			`INSERT OR IGNORE INTO message_attachments (owner_user_id, client_id, shared_id)
			 VALUES ${files.map(() => "(?, ?, ?)").join(", ")}`,
			files.flatMap((f) => [ownerUserId, clientId, f.id]),
		);
	}

	/** After the send: the file's own message and topic are the first it went with (the library's «ir al mensaje»). */
	async sentWith(
		ownerUserId: string,
		messageId: number,
		conversationId: string | null,
		files: SharedRow[],
	) {
		if (!files.length) return;
		await dbQuery(
			`UPDATE shared_files SET message_id = COALESCE(message_id, ?), conversation_id = COALESCE(conversation_id, ?)
			 WHERE owner_user_id = ? AND id IN (${files.map(() => "?").join(", ")})`,
			[messageId, conversationId, ownerUserId, ...files.map((f) => f.id)],
		);
	}

	/** A message's live attachments (by its post's client id), in upload order. */
	async attachmentsOf(ownerUserId: string, clientId: string | null): Promise<SharedRow[]> {
		if (clientId === null) return [];
		const r = await dbQuery<SharedRow>(
			`SELECT s.* FROM message_attachments a JOIN shared_files s ON s.id = a.shared_id
			 WHERE a.owner_user_id = ? AND a.client_id = ? AND s.deleted_at IS NULL ORDER BY s.id`,
			[ownerUserId, clientId],
		);
		return r.results;
	}

	/** Attached to a message addressed to this agent (its read rule for the person's files). */
	async attachedTo(ownerUserId: string, agentName: string, sharedId: number): Promise<boolean> {
		const r = await dbQuery(
			`SELECT 1 FROM message_attachments a JOIN agent_messages m
				ON m.owner_user_id = a.owner_user_id AND m.client_id = a.client_id AND m.to_id = ?
				-- an agent chooses its own client ids: only the person's posts carry attachments
				AND m.from_id = 'owner'
			 WHERE a.shared_id = ? AND a.owner_user_id = ? LIMIT 1`,
			[agentName, sharedId, ownerUserId],
		);
		return r.results.length > 0;
	}

	/** The project's library, newest first, a page at a time (`before` = the last id seen). */
	async library(ownerUserId: string, projectId: string, before: number | null, limit: number) {
		const r = await dbQuery<SharedRow & { conversation_title: string | null }>(
			`SELECT s.*, c.title AS conversation_title FROM shared_files s
			 LEFT JOIN conversations c ON c.id = s.conversation_id AND c.owner_user_id = s.owner_user_id
			 WHERE s.owner_user_id = ? AND s.project_id = ? AND s.deleted_at IS NULL AND s.id < ?
			 ORDER BY s.id DESC LIMIT ?`,
			[ownerUserId, projectId, before ?? Number.MAX_SAFE_INTEGER, limit + 1],
		);
		const rows = r.results.slice(0, limit);
		return {
			items: rows.map((x) => ({ ...sharedView(x), conversationTitle: x.conversation_title })),
			nextBefore: r.results.length > limit ? (rows.at(-1)?.id ?? null) : null,
		};
	}

	/** Logical deletion: out of every read; the content stays for the collection. */
	async remove(ownerUserId: string, id: number): Promise<boolean> {
		const r = await dbQuery<{ id: number }>(
			`UPDATE shared_files SET deleted_at = ${NOW}
			 WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL RETURNING id`,
			[id, ownerUserId],
		);
		if (r.results[0]) logger.info(`[acp] shared #${id} deleted`);
		return r.results.length > 0;
	}

	/**
	 * The explicit collection (`npm run shared:collect`, dry run unless
	 * `write`): rows deleted more than `retainDays` ago are dropped, then every
	 * `<sha256>` file that no remaining row names and that is older than
	 * COLLECT_GRACE_MS is removed. A row deleted inside the window keeps its
	 * file: a backup whose snapshot predates the deletion still finds it.
	 */
	async collect(opts: {
		retainDays: number;
		write: boolean;
		now?: number;
	}): Promise<CollectReport> {
		const now = opts.now ?? Date.now();
		const cutoff = new Date(now - opts.retainDays * 86_400_000).toISOString();
		const dropped = opts.write
			? await dbQuery<{ id: number }>(
					"DELETE FROM shared_files WHERE deleted_at IS NOT NULL AND deleted_at < ? RETURNING id",
					[cutoff],
				)
			: await dbQuery<{ id: number }>(
					"SELECT id FROM shared_files WHERE deleted_at IS NOT NULL AND deleted_at < ?",
					[cutoff],
				);
		const report: CollectReport = {
			rowsDropped: dropped.results.length,
			filesRemoved: 0,
			bytesRemoved: 0,
			filesYoung: 0,
			foreign: [],
		};
		const entries = await fs.readdir(this.dir).catch((err: NodeJS.ErrnoException) => {
			if (err.code === "ENOENT") return [] as string[];
			throw err;
		});
		for (const entry of entries.sort()) {
			const file = path.join(this.dir, entry);
			const st = await fs.lstat(file);
			if (!SHA256_RE.test(entry) || !st.isFile()) {
				report.foreign.push(entry);
				continue;
			}
			// Named by a row that survives this collection (in a dry run the rows it
			// would drop are not counted as naming anything).
			const named = await dbQuery(
				`SELECT 1 FROM shared_files WHERE sha256 = ?
				 AND NOT (deleted_at IS NOT NULL AND deleted_at < ?) LIMIT 1`,
				[entry, cutoff],
			);
			if (named.results.length) continue;
			if (now - st.mtimeMs < COLLECT_GRACE_MS) {
				report.filesYoung++;
				continue;
			}
			if (opts.write) {
				// A share may rename the same content over this name at any moment
				// (then insert its row). Moved aside first, the file in hand is the
				// one that gets removed; if it is a share's fresh copy (its mtime),
				// it goes back. A share renaming after the move creates a new file.
				const aside = path.join(this.dir, `.collect-${entry}`);
				await fs.rename(file, aside);
				if (Date.now() - (await fs.lstat(aside)).mtimeMs < COLLECT_GRACE_MS) {
					await fs.rename(aside, file);
					report.filesYoung++;
					continue;
				}
				await fs.unlink(aside);
			}
			report.filesRemoved++;
			report.bytesRemoved += st.size;
		}
		return report;
	}
}

// ── CLI ─────────────────────────────────────────────────────────────────────

/* c8 ignore start — the argv shell; `collect` above is what the tests pin. */
if (typeof require !== "undefined" && require.main === module) {
	const write = process.argv.slice(2).includes("--write");
	const retainDays = Number(process.env.ACP_SHARED_RETAIN_DAYS ?? SHARED_DEFAULT_RETAIN_DAYS);
	const root = process.env.WORKSPACE_ROOT ?? "/var/shared-terminal/workspaces";
	const run = async () => {
		if (!Number.isFinite(retainDays) || retainDays < 0)
			throw new Error("ACP_SHARED_RETAIN_DAYS must be a number ≥ 0");
		const { closeDb, openDb } = await import("../db.js");
		await openDb();
		try {
			const r = await SharedStore.fromEnv(root).collect({ retainDays, write });
			const verb = write ? "" : "would be ";
			console.log(
				`${r.rowsDropped} row(s) deleted more than ${retainDays} day(s) ago ${verb}dropped; ` +
					`${r.filesRemoved} file(s) (${r.bytesRemoved} bytes) ${verb}removed; ` +
					`${r.filesYoung} unnamed file(s) younger than an hour kept` +
					(write ? "" : " — dry run, --write applies"),
			);
			for (const f of r.foreign) console.log(`not a shared file, left alone: .shared/${f}`);
		} finally {
			await closeDb();
		}
	};
	run().catch((err) => {
		console.error((err as Error).message);
		process.exit(1);
	});
}
/* c8 ignore stop */
