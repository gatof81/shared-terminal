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
/** One file at most, by type: video has its own (SHARED_VIDEO_MAX_BYTES). */
export const SHARED_MAX_BYTES = 25 * 1024 * 1024;
/** Default of ACP_SHARED_VIDEO_MAX_MB. */
export const SHARED_DEFAULT_VIDEO_MAX_MB = 95;
/**
 * One mp4, webm or mov at most (Adjuntos II), ACP_SHARED_VIDEO_MAX_MB (95). Not
 * 100: the person's uploads cross Cloudflare, which refuses a request body
 * past 100 MB (decimal) with its own 413 — and 100 MiB plus the multipart's
 * overhead is ~104.9 MB. An agent's `st share` goes over the sessions
 * network, not the proxy, but keeps the same cap: what an agent shares, the
 * person must be able to upload again.
 */
export const SHARED_VIDEO_MAX_BYTES = (() => {
	const mb = Number(process.env.ACP_SHARED_VIDEO_MAX_MB ?? SHARED_DEFAULT_VIDEO_MAX_MB);
	if (!Number.isFinite(mb) || mb <= 0)
		throw new Error("ACP_SHARED_VIDEO_MAX_MB must be a positive number");
	return Math.floor(mb * 1024 * 1024);
})();
/** What the upload itself lets through: the largest per-type cap; `put` applies the file's own. */
export const SHARED_UPLOAD_MAX_BYTES = Math.max(SHARED_MAX_BYTES, SHARED_VIDEO_MAX_BYTES);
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
/** Ids in one delete / restore batch at most. */
export const SHARED_BATCH_MAX = 200;
/** Logically deleted rows are kept this long before the collection drops them (ACP_SHARED_RETAIN_DAYS). */
export const SHARED_DEFAULT_RETAIN_DAYS = 30;

/** The library's type filter: what a file is, for the person. */
export const SHARED_KINDS = ["image", "video", "document", "other"] as const;
export type SharedKind = (typeof SHARED_KINDS)[number];

interface SharedType {
	mime: string;
	kind: SharedKind;
	/** Read as text for the secret check. */
	text: boolean;
	maxBytes: number;
}

const type = (mime: string, kind: SharedKind, text = false, maxBytes = SHARED_MAX_BYTES) => ({
	mime,
	kind,
	text,
	maxBytes,
});

// The types accepted, by lowercase extension. A Map (the key comes from a
// file name: `constructor` must miss).
export const SHARED_TYPES: ReadonlyMap<string, SharedType> = new Map<string, SharedType>([
	...[...IMAGE_MIME_BY_EXT].map(
		([ext, mime]) => [ext, type(mime, "image", ext === "svg")] as [string, SharedType],
	),
	["mp4", type("video/mp4", "video", false, SHARED_VIDEO_MAX_BYTES)],
	["webm", type("video/webm", "video", false, SHARED_VIDEO_MAX_BYTES)],
	// What an iPhone records and hands over (#147: the owner's upload was
	// refused). Like every type here, by extension only: no type's content is
	// checked, it is always served as a sandboxed attachment. Its codec is
	// often HEVC, which some browsers cannot play: the viewer says so.
	["mov", type("video/quicktime", "video", false, SHARED_VIDEO_MAX_BYTES)],
	["pdf", type("application/pdf", "document")],
	["md", type("text/markdown", "document", true)],
	["txt", type("text/plain", "document", true)],
	["log", type("text/plain", "document", true)],
	["json", type("application/json", "document", true)],
	["csv", type("text/csv", "document", true)],
	["zip", type("application/zip", "other")],
]);

/** The mime types of a kind (a row stores its mime, derived from the name at write). */
const mimesOf = (kind: SharedKind): string[] => [
	...new Set([...SHARED_TYPES.values()].filter((t) => t.kind === kind).map((t) => t.mime)),
];

export function kindOfMime(mime: string): SharedKind {
	for (const t of SHARED_TYPES.values()) if (t.mime === mime) return t.kind;
	return "other";
}

/**
 * A shared file's stored name: accents dropped BEFORE the upload sanitiser
 * (which turns anything outside ASCII into `_`), so «grabación.webm» is
 * stored as `grabacion.webm` and a search for «grabación» finds it.
 */
export function sharedNameOf(original: string): string {
	return sanitiseUploadName(foldAccents(original ?? ""));
}

const foldAccents = (s: string) => s.normalize("NFD").replace(/\p{M}+/gu, "");

/**
 * The library's search, made comparable with the stored names: lowercase,
 * no accents, and every run the sanitiser would collapse turned into its
 * `_` («login error» finds `login_error.png`). Matched as a substring with
 * `instr` over `lower(name)`: no LIKE wildcards to escape.
 */
export function normaliseQuery(q: string): string {
	return foldAccents(q)
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "_");
}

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

/** The library's filters (`GET /projects/:pid/shared`). */
export interface LibraryFilter {
	/** Already normalised (`normaliseQuery`), non-empty. */
	q?: string;
	kind?: SharedKind;
	/** An agent's name, or null for the person. */
	author?: string | null;
	/** A topic's id, or null for files of no topic. */
	topic?: string | null;
	/** The logically deleted ones instead of the live ones. */
	deleted?: boolean;
}

/**
 * The library's WHERE, built from the filters present only: no optional
 * `? IS NULL OR …`, which no index serves. The first three conjuncts are the
 * partial index's (live or deleted); the rest are checked on the rows it
 * yields. Exported so the EXPLAIN test runs the SQL the route sends.
 */
export function libraryWhere(
	f: LibraryFilter,
	ownerUserId: string,
	projectId: string,
): { sql: string; params: Array<string | number> } {
	const parts = [
		"s.owner_user_id = ?",
		"s.project_id = ?",
		f.deleted ? "s.deleted_at IS NOT NULL" : "s.deleted_at IS NULL",
	];
	const params: Array<string | number> = [ownerUserId, projectId];
	if (f.q) {
		parts.push("instr(lower(s.name), ?) > 0");
		params.push(f.q);
	}
	if (f.kind) {
		// "other" is whatever no named kind claims (a type added later included).
		const mimes =
			f.kind === "other"
				? SHARED_KINDS.filter((k) => k !== "other").flatMap(mimesOf)
				: mimesOf(f.kind);
		parts.push(
			`s.mime ${f.kind === "other" ? "NOT IN" : "IN"} (${mimes.map(() => "?").join(", ")})`,
		);
		params.push(...mimes);
	}
	if (f.author !== undefined) {
		if (f.author === null) parts.push("s.author_agent_id IS NULL");
		else {
			parts.push("s.author_name = ?");
			params.push(f.author);
		}
	}
	if (f.topic !== undefined) {
		if (f.topic === null) parts.push("s.conversation_id IS NULL");
		else {
			parts.push("s.conversation_id = ?");
			params.push(f.topic);
		}
	}
	return { sql: parts.join(" AND "), params };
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
		/** How long a deleted row can be restored, and is kept before the collection drops it. */
		readonly retainDays: number = SHARED_DEFAULT_RETAIN_DAYS,
	) {}

	static fromEnv(workspaceRoot: string): SharedStore {
		const mb = Number(process.env.ACP_SHARED_QUOTA_MB ?? SHARED_DEFAULT_QUOTA_MB);
		if (!Number.isFinite(mb) || mb <= 0)
			throw new Error("ACP_SHARED_QUOTA_MB must be a positive number");
		const days = Number(process.env.ACP_SHARED_RETAIN_DAYS ?? SHARED_DEFAULT_RETAIN_DAYS);
		if (!Number.isFinite(days) || days < 0)
			throw new Error("ACP_SHARED_RETAIN_DAYS must be a number ≥ 0");
		return new SharedStore(workspaceRoot, Math.floor(mb * 1024 * 1024), days);
	}

	/** Deleted before this instant ⇒ past the window: not restorable, the collection drops it. */
	cutoff(now = Date.now()): string {
		return new Date(now - this.retainDays * 86_400_000).toISOString();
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
		const name = sharedNameOf(p.originalName);
		const type = sharedTypeOf(name);
		if (!type)
			throw new SharedError(415, "unsupported-type", { allowed: [...SHARED_TYPES.keys()] });
		const size = (await fs.stat(p.tmpPath)).size;
		if (size > type.maxBytes)
			throw new SharedError(413, "too-large", { maxBytes: type.maxBytes, bytes: size });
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

	/**
	 * Attached to a message addressed to this agent (its read rule for the
	 * person's files) during its life (`since`, `agentSince`): a message to an
	 * earlier agent of the same name is not this one's (#209).
	 */
	async attachedTo(
		ownerUserId: string,
		agentName: string,
		since: string,
		sharedId: number,
	): Promise<boolean> {
		const r = await dbQuery(
			`SELECT 1 FROM message_attachments a JOIN agent_messages m
				ON m.owner_user_id = a.owner_user_id AND m.client_id = a.client_id AND m.to_id = ?
				-- an agent chooses its own client ids: only the person's posts carry attachments
				AND m.from_id = 'owner' AND m.created_at >= ?
			 WHERE a.shared_id = ? AND a.owner_user_id = ? LIMIT 1`,
			[agentName, since, sharedId, ownerUserId],
		);
		return r.results.length > 0;
	}

	/**
	 * The project's library, newest first, a page at a time (`before` = the
	 * last id seen), with the filters present; `total` counts every match.
	 * With the space it uses: `usedBytes` (live rows, what the quota counts)
	 * and `deletedBytes` (deleted rows not collected yet, still on disk).
	 */
	async library(
		ownerUserId: string,
		projectId: string,
		filter: LibraryFilter,
		before: number | null,
		limit: number,
	) {
		const where = libraryWhere(filter, ownerUserId, projectId);
		const [page, count, space] = await Promise.all([
			dbQuery<SharedRow & { conversation_title: string | null }>(
				`SELECT s.*, c.title AS conversation_title FROM shared_files s
				 LEFT JOIN conversations c ON c.id = s.conversation_id AND c.owner_user_id = s.owner_user_id
				 WHERE ${where.sql} AND s.id < ?
				 ORDER BY s.id DESC LIMIT ?`,
				[...where.params, before ?? Number.MAX_SAFE_INTEGER, limit + 1],
			),
			dbQuery<{ n: number }>(
				`SELECT COUNT(*) AS n FROM shared_files s WHERE ${where.sql}`,
				where.params,
			),
			this.space(ownerUserId, projectId),
		]);
		const rows = page.results.slice(0, limit);
		const cutoff = this.cutoff();
		return {
			items: rows.map((x) => ({
				...sharedView(x),
				conversationTitle: x.conversation_title,
				...(x.deleted_at === null
					? {}
					: {
							deletedAt: x.deleted_at,
							// Only the person deletes (an agent's is refused): null = the person, like `author`.
							deletedBy: null,
							restorableUntil: new Date(
								Date.parse(x.deleted_at) + this.retainDays * 86_400_000,
							).toISOString(),
							restorable: x.deleted_at >= cutoff,
						}),
			})),
			nextBefore: page.results.length > limit ? (rows.at(-1)?.id ?? null) : null,
			total: Number(count.results[0]?.n ?? 0),
			...space,
			quotaBytes: this.quotaBytes,
			retentionDays: this.retainDays,
		};
	}

	/** Live and deleted bytes of a project, one statement (each sum by its partial index). */
	async space(ownerUserId: string, projectId: string) {
		const r = await dbQuery<{ used: number; deleted: number }>(
			`SELECT
				(SELECT COALESCE(SUM(size), 0) FROM shared_files
				 WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NULL) AS used,
				(SELECT COALESCE(SUM(size), 0) FROM shared_files
				 WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NOT NULL) AS deleted`,
			[ownerUserId, projectId, ownerUserId, projectId],
		);
		return {
			usedBytes: Number(r.results[0]?.used ?? 0),
			deletedBytes: Number(r.results[0]?.deleted ?? 0),
		};
	}

	/**
	 * What the library's filters can offer, from every row of the project,
	 * live or deleted (an agent that left the project included): authors
	 * (null = the person) by name, topics most recent first, kinds present.
	 */
	async facets(ownerUserId: string, projectId: string) {
		const r = await dbQuery<{
			author: string | null;
			conv: string | null;
			title: string | null;
			mime: string;
			last: number;
		}>(
			`SELECT f.author_name AS author, f.conversation_id AS conv, c.title AS title, f.mime AS mime,
				MAX(f.id) AS last
			 FROM (
				SELECT author_name, conversation_id, mime, id FROM shared_files
				WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NULL
				UNION ALL
				SELECT author_name, conversation_id, mime, id FROM shared_files
				WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NOT NULL
			 ) f
			 LEFT JOIN conversations c ON c.id = f.conversation_id AND c.owner_user_id = ?
			 GROUP BY f.author_name, f.conversation_id, f.mime`,
			[ownerUserId, projectId, ownerUserId, projectId, ownerUserId],
		);
		const authors = new Set<string | null>();
		const topics = new Map<string, { id: string; title: string | null; last: number }>();
		const kinds = new Set<SharedKind>();
		for (const x of r.results) {
			authors.add(x.author);
			kinds.add(kindOfMime(x.mime));
			if (x.conv === null) continue;
			const t = topics.get(x.conv);
			if (!t || t.last < x.last) topics.set(x.conv, { id: x.conv, title: x.title, last: x.last });
		}
		return {
			// The person first, then the agents by name.
			authors: [...authors].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b))),
			topics: [...topics.values()]
				.sort((a, b) => b.last - a.last)
				.map(({ id, title }) => ({ id, title })),
			// Includes "none" when a file has no topic: the filter's «Sin tema».
			hasNoTopic: r.results.some((x) => x.conv === null),
			types: SHARED_KINDS.filter((k) => kinds.has(k)),
		};
	}

	/**
	 * Logical deletion of a batch, one statement: out of every read, the
	 * content stays for the collection. The ids not deleted come back with
	 * why: `not-found` (none of this owner's), `already-deleted`,
	 * `forbidden` (another project's or a direct one).
	 */
	async deleteMany(ownerUserId: string, projectId: string, ids: number[]) {
		const r = await dbQuery<{ id: number }>(
			`UPDATE shared_files SET deleted_at = ${NOW}
			 WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NULL
			 AND id IN (${ids.map(() => "?").join(", ")}) RETURNING id`,
			[ownerUserId, projectId, ...ids],
		);
		const done = r.results.map((x) => x.id).sort((a, b) => a - b);
		if (done.length) logger.info(`[acp] shared deleted: #${done.join(", #")}`);
		const skipped = await this.#why(ownerUserId, ids, done, (row) =>
			row.project_id !== projectId ? "forbidden" : "already-deleted",
		);
		return { done, skipped };
	}

	/**
	 * Restoring a batch, one statement: of the rows deleted inside the
	 * window, what fits in the quota comes back — smallest first, so the most
	 * files fit — and the rest says `quota-exceeded`, like a batch of R-B
	 * (what can be done is done; what cannot is listed with why). The running
	 * sum and the live sum are taken in subqueries the IN materialises before
	 * any row changes. Others: `not-found` (none of this owner's, or already
	 * dropped by a collection), `forbidden`, `not-deleted`, `expired`.
	 * `freeBytes`: the quota left after it, for «quedan 40 MB».
	 */
	async restoreMany(ownerUserId: string, projectId: string, ids: number[]) {
		const cutoff = this.cutoff();
		const inIds = `id IN (${ids.map(() => "?").join(", ")})`;
		const r = await dbQuery<{ id: number }>(
			`UPDATE shared_files SET deleted_at = NULL
			 WHERE id IN (
				SELECT id FROM (
					SELECT id, SUM(size) OVER (ORDER BY size, id) AS run FROM shared_files
					WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NOT NULL
					AND deleted_at >= ? AND ${inIds}
				)
				WHERE run + (SELECT COALESCE(SUM(size), 0) FROM shared_files
					WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NULL) <= ?
			 )
			 RETURNING id`,
			[ownerUserId, projectId, cutoff, ...ids, ownerUserId, projectId, this.quotaBytes],
		);
		const done = r.results.map((x) => x.id).sort((a, b) => a - b);
		if (done.length) logger.info(`[acp] shared restored: #${done.join(", #")}`);
		const skipped = await this.#why(ownerUserId, ids, done, (row) =>
			row.project_id !== projectId
				? "forbidden"
				: row.deleted_at === null
					? "not-deleted"
					: row.deleted_at < cutoff
						? "expired"
						: "quota-exceeded",
		);
		const { usedBytes } = await this.space(ownerUserId, projectId);
		return { done, skipped, freeBytes: Math.max(0, this.quotaBytes - usedBytes) };
	}

	/** Why each id of a batch was not done, read after the write (`not-found` when no row of the owner). */
	async #why(
		ownerUserId: string,
		ids: number[],
		done: number[],
		reason: (row: Pick<SharedRow, "id" | "project_id" | "deleted_at">) => string,
	): Promise<Array<{ id: number; reason: string }>> {
		const rest = ids.filter((id) => !done.includes(id));
		if (!rest.length) return [];
		const r = await dbQuery<Pick<SharedRow, "id" | "project_id" | "deleted_at">>(
			`SELECT id, project_id, deleted_at FROM shared_files
			 WHERE owner_user_id = ? AND id IN (${rest.map(() => "?").join(", ")})`,
			[ownerUserId, ...rest],
		);
		return rest.map((id) => {
			const row = r.results.find((x) => x.id === id);
			return { id, reason: row ? reason(row) : "not-found" };
		});
	}

	/**
	 * «Eliminar definitivamente» (#147, the person): of a batch of the
	 * project's DELETED rows, drop the rows and free their content — through
	 * `#free`, the collection's own code, never another unlink: another row
	 * (of any project) may name the same content, and then it stays.
	 *
	 * A content written less than COLLECT_GRACE_MS ago cannot be told apart
	 * from a share's fresh copy about to get its row (`#free` keeps those),
	 * and a row dropped without freeing its content would leave bytes on disk
	 * that no «Liberar espacio» reaches (only the whole-store collection
	 * does). So such a row is NOT dropped: it stays in «Eliminados» with
	 * `too-recent` and `retryAfter`, and the answer never counts bytes that
	 * were not freed. The grace is not shortened: it is what makes the
	 * collection safe against a concurrent share of the same content.
	 *
	 * Others: `not-found` (none of this owner's, or already gone — so a
	 * repeated batch changes nothing), `forbidden` (another project's or a
	 * direct one), `not-deleted` (a live row is never purged in one step).
	 * `freedBytes`: what really left the disk; `pendingBytes`: content a
	 * concurrent share made fresh between the check and the unlink (kept,
	 * left to the collection) — 0 in practice.
	 *
	 * A message's `shared:<id>` reference to a purged row reads as one the
	 * collection dropped: `GET /shared/:id` is 404. Backups are untouched: one
	 * taken before keeps the file.
	 */
	async purgeMany(ownerUserId: string, projectId: string, ids: number[], now = Date.now()) {
		const rows = (
			await dbQuery<Pick<SharedRow, "id" | "project_id" | "deleted_at" | "sha256" | "size">>(
				`SELECT id, project_id, deleted_at, sha256, size FROM shared_files
				 WHERE owner_user_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
				[ownerUserId, ...ids],
			)
		).results;
		const skipped: Array<{ id: number; reason: string; retryAfter?: string }> = [];
		const candidates = rows.filter((r) => r.project_id === projectId && r.deleted_at !== null);
		const byId = new Map(rows.map((r) => [r.id, r]));
		for (const id of ids) {
			const row = byId.get(id);
			if (!row) skipped.push({ id, reason: "not-found" });
			else if (row.project_id !== projectId) skipped.push({ id, reason: "forbidden" });
			else if (row.deleted_at === null) skipped.push({ id, reason: "not-deleted" });
		}
		// Per content: still named by a row outside the batch ⇒ the rows go, the
		// content stays; else a young file ⇒ the rows stay (too-recent).
		const drop: number[] = [];
		const bySha = new Map<string, typeof candidates>();
		for (const r of candidates) bySha.set(r.sha256, [...(bySha.get(r.sha256) ?? []), r]);
		for (const [sha, group] of bySha) {
			const mine = group.map((r) => r.id);
			const named = await dbQuery(
				`SELECT 1 FROM shared_files WHERE sha256 = ? AND id NOT IN (${mine.map(() => "?").join(", ")}) LIMIT 1`,
				[sha, ...mine],
			);
			const st = named.results.length
				? null
				: await fs.lstat(this.fileOf(sha)).catch((err: NodeJS.ErrnoException) => {
						if (err.code === "ENOENT") return null;
						throw err;
					});
			if (st && now - st.mtimeMs < COLLECT_GRACE_MS) {
				const retryAfter = new Date(st.mtimeMs + COLLECT_GRACE_MS).toISOString();
				for (const id of mine) skipped.push({ id, reason: "too-recent", retryAfter });
			} else drop.push(...mine);
		}
		let done: number[] = [];
		let freedBytes = 0;
		let pendingBytes = 0;
		if (drop.length) {
			// Guarded by itself: only this owner's deleted rows of this project.
			const gone = await dbQuery<{ id: number; sha256: string; size: number }>(
				`DELETE FROM shared_files
				 WHERE owner_user_id = ? AND project_id = ? AND deleted_at IS NOT NULL
				 AND id IN (${drop.map(() => "?").join(", ")}) RETURNING id, sha256, size`,
				[ownerUserId, projectId, ...drop],
			);
			done = gone.results.map((x) => x.id).sort((a, b) => a - b);
			// A row of the batch that changed meanwhile (restored, purged by
			// another call) is not done: say why, from what is there now.
			for (const id of drop.filter((x) => !done.includes(x)))
				skipped.push(
					...(await this.#why(ownerUserId, [id], [], (row) =>
						row.project_id !== projectId
							? "forbidden"
							: row.deleted_at === null
								? "not-deleted"
								: "not-found",
					)),
				);
			const shas = [...new Set(gone.results.map((x) => x.sha256))];
			const freed = await this.#free(shas, { now: Date.now(), write: true, notDropped: null });
			freedBytes = freed.bytesRemoved;
			// Unnamed contents of this batch that `#free` had to keep.
			for (const sha of freed.kept) {
				const size = gone.results.find((x) => x.sha256 === sha)?.size ?? 0;
				pendingBytes += size;
			}
			if (done.length)
				logger.info(
					`[acp] shared purged: #${done.join(", #")} (${freed.filesRemoved} file(s), ${freedBytes} bytes freed)`,
				);
		}
		skipped.sort((a, b) => a.id - b.id);
		return { done, skipped, freedBytes, pendingBytes };
	}

	/**
	 * Free each `<sha256>` content that no row names and that is older than
	 * COLLECT_GRACE_MS (dry run unless `write`). `notDropped`: in a dry run,
	 * the rows the caller would drop do not count as naming. `kept`: contents
	 * that no row names but were too young to free.
	 */
	async #free(
		entries: string[],
		opts: { now: number; write: boolean; notDropped: { sql: string; params: unknown[] } | null },
	) {
		const out = {
			filesRemoved: 0,
			bytesRemoved: 0,
			filesYoung: 0,
			foreign: [] as string[],
			kept: [] as string[],
		};
		for (const entry of [...entries].sort()) {
			const file = path.join(this.dir, entry);
			const st = await fs.lstat(file).catch((err: NodeJS.ErrnoException) => {
				// Gone already (another collection): nothing to free.
				if (err.code === "ENOENT") return null;
				throw err;
			});
			if (!st) continue;
			if (!SHA256_RE.test(entry) || !st.isFile()) {
				out.foreign.push(entry);
				continue;
			}
			// Named by a row that survives.
			const named = await dbQuery(
				opts.notDropped
					? `SELECT 1 FROM shared_files WHERE sha256 = ? AND NOT (${opts.notDropped.sql}) LIMIT 1`
					: "SELECT 1 FROM shared_files WHERE sha256 = ? LIMIT 1",
				opts.notDropped ? [entry, ...opts.notDropped.params] : [entry],
			);
			if (named.results.length) continue;
			if (opts.now - st.mtimeMs < COLLECT_GRACE_MS) {
				out.filesYoung++;
				out.kept.push(entry);
				continue;
			}
			if (opts.write) {
				// A share may rename the same content over this name at any moment
				// (then insert its row). Moved aside first, the file in hand is the
				// one that gets removed; if it is a share's fresh copy (its mtime),
				// it goes back. A share renaming after the move creates a new file.
				const aside = path.join(this.dir, `.collect-${entry}`);
				try {
					await fs.rename(file, aside);
				} catch (err) {
					// Another collection took it between the lstat and here.
					if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
					throw err;
				}
				if (Date.now() - (await fs.lstat(aside)).mtimeMs < COLLECT_GRACE_MS) {
					await fs.rename(aside, file);
					out.filesYoung++;
					out.kept.push(entry);
					continue;
				}
				await fs.unlink(aside);
			}
			out.filesRemoved++;
			out.bytesRemoved += st.size;
		}
		return out;
	}

	/**
	 * The explicit collection, dry run unless `write`: rows deleted more than
	 * `retainDays` ago are dropped, then every `<sha256>` file that no
	 * remaining row names and that is older than COLLECT_GRACE_MS is removed.
	 * A row deleted inside the window keeps its file: a backup whose snapshot
	 * predates the deletion still finds it.
	 *
	 * Whole store (`npm run shared:collect`): every expired row, and every
	 * file of `.shared` (orphans of failed shares included). One project
	 * (`scope`, the library's «Liberar espacio»): that project's expired rows
	 * only, and only the contents they named — freed when no row of ANY
	 * project names them any more.
	 */
	async collect(opts: {
		retainDays: number;
		write: boolean;
		now?: number;
		scope?: { ownerUserId: string; projectId: string };
	}): Promise<CollectReport> {
		const now = opts.now ?? Date.now();
		const cutoff = new Date(now - opts.retainDays * 86_400_000).toISOString();
		const drop = opts.scope
			? {
					sql: "owner_user_id = ? AND project_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?",
					params: [opts.scope.ownerUserId, opts.scope.projectId, cutoff],
				}
			: { sql: "deleted_at IS NOT NULL AND deleted_at < ?", params: [cutoff] };
		const dropped = await dbQuery<{ id: number; sha256: string }>(
			opts.write
				? `DELETE FROM shared_files WHERE ${drop.sql} RETURNING id, sha256`
				: `SELECT id, sha256 FROM shared_files WHERE ${drop.sql}`,
			drop.params,
		);
		const report: CollectReport = {
			rowsDropped: dropped.results.length,
			filesRemoved: 0,
			bytesRemoved: 0,
			filesYoung: 0,
			foreign: [],
		};
		const entries = opts.scope
			? [...new Set(dropped.results.map((x) => x.sha256))]
			: await fs.readdir(this.dir).catch((err: NodeJS.ErrnoException) => {
					if (err.code === "ENOENT") return [] as string[];
					throw err;
				});
		const freed = await this.#free(entries, {
			now,
			write: opts.write,
			// Written, the dropped rows are gone; in a dry run they are still
			// there and must not count as naming their content.
			notDropped: opts.write ? null : drop,
		});
		report.filesRemoved = freed.filesRemoved;
		report.bytesRemoved = freed.bytesRemoved;
		report.filesYoung = freed.filesYoung;
		report.foreign = freed.foreign;
		return report;
	}
}

// ── CLI ─────────────────────────────────────────────────────────────────────

/* c8 ignore start — the argv shell; `collect` above is what the tests pin. */
if (typeof require !== "undefined" && require.main === module) {
	const write = process.argv.slice(2).includes("--write");
	const root = process.env.WORKSPACE_ROOT ?? "/var/shared-terminal/workspaces";
	const run = async () => {
		const store = SharedStore.fromEnv(root);
		const retainDays = store.retainDays;
		const { closeDb, openDb } = await import("../db.js");
		await openDb();
		try {
			const r = await store.collect({ retainDays, write });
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
