/**
 * routes/files.ts — the Workspace Explorer (Files view).
 *
 *   GET /sessions/:id/fs/list?path=<dir>      one directory level (JSON)
 *   GET /sessions/:id/fs/preview?path=<file>  bounded text preview / kind sniff (JSON)
 *   GET /sessions/:id/fs/raw?path=<image>     image bytes for inline preview
 *   GET /sessions/:id/fs/search · /fs/archive name search · tar.gz download
 *   PUT /fs/file · POST /fs/entry|rename|upload|batch · DELETE /fs/entry
 *                                             writes (workspaceWrite.ts: INSIDE the
 *                                             running container, never on the host)
 *
 * Each takes an optional `work=<id>`: the root is then that work's
 * worktree and nothing else (routes/workRoot.ts); `list` answers the
 * work's view (branch, dir, base, ports, state) alongside the entries.
 *
 * Full-file download stays on the existing `GET /sessions/:id/files`
 * route (#358, routes/sessions.ts); both go through workspaceFiles.ts.
 *
 * Authorization is OWNER-ONLY (`assertOwnedBy`), matching that download
 * route — deliberately NOT `assertCanObserve`. The observe tier lets a
 * group lead watch a terminal the owner can see them watching (and every
 * attach is audit-logged); arbitrary workspace reads would be a silent,
 * unlogged widening of what a lead can see. Admins are excluded for the
 * same reason: `assertCanOperate` grants terminal/exec drive, but there is
 * no audit row for "admin read file X". Widening either is a product
 * decision for a follow-up, with an observe-log story attached.
 *
 * Every READ goes to the host bind mount — no docker exec — so stopped and
 * soft-deleted sessions (workspace preserved) are browsable too.
 */

import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { Request, Response, Router } from "express";
import express from "express";
import multer from "multer";
import type { AuthedRequest } from "../auth.js";
import { requireAuth } from "../auth.js";
import { InFlightLimiter } from "../inFlightLimiter.js";
import { logger } from "../logger.js";
import { ARCHIVE_MAX_BYTES, archiveSource, planArchive } from "../workspaceArchive.js";
import {
	contentDispositionFilename,
	isRestrictedPath,
	listWorkspaceDir,
	openWorkspaceFile,
	readHead,
	validateRelPathParam,
	type WorkspaceFsError,
	walkWorkspace,
} from "../workspaceFiles.js";
import {
	BATCH_MAX_ITEMS,
	batchWorkspace,
	createWorkspaceEntry,
	deleteWorkspaceEntry,
	normaliseWritePath,
	REPLACE_MAX_BYTES,
	renameWorkspaceEntry,
	WorkspaceWriteError,
	WRITE_MAX_BYTES,
	type WriteTarget,
	writeWorkspaceFile,
} from "../workspaceWrite.js";
import { holdSlotUntilWorkAndResponseEnd, isDockerNotRunning } from "./git.js";
import { assertOwnedByOr404, handleSessionError, type RouteContext } from "./shared.js";
import { resolveWorkParam } from "./workRoot.js";

// Max entries returned for one directory level. Big enough for any
// directory a human browses; a 100k-entry cache dir gets the first 2000
// plus `truncated: true` instead of a multi-MB JSON body.
export const MAX_DIR_ENTRIES = 2000;

// Text preview cap. 1 MiB of source is ~25k lines — past the point where
// an in-browser highlighted view is pleasant — while keeping the JSON
// response and the server-side read buffer small. Larger files preview
// their head with `truncated: true`; the full file is one Download away.
export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;

// Inline image cap. Screenshots and diagrams are well under this; a
// 200 MB TIFF-as-PNG shouldn't be pushed through the backend and decoded
// in a phone browser just because someone clicked it.
export const IMAGE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;

// How far into the file to look for a NUL when deciding text vs binary.
// Same heuristic (and ballpark window) git and `file` use.
const BINARY_SNIFF_BYTES = 8000;

// Inline-previewable image types, keyed by lowercase extension. An
// allowlist — the `raw` route refuses anything else, so it can never be
// coaxed into serving e.g. HTML with a renderable content type. A Map,
// not an object literal: the key comes from a user-controlled filename,
// and `x.constructor` / `x.__proto__` must miss rather than resolve to
// an inherited Object.prototype member.
export const IMAGE_MIME_BY_EXT = new Map<string, string>([
	["png", "image/png"],
	["jpg", "image/jpeg"],
	["jpeg", "image/jpeg"],
	["gif", "image/gif"],
	["webp", "image/webp"],
	["avif", "image/avif"],
	["bmp", "image/bmp"],
	["ico", "image/x-icon"],
	["svg", "image/svg+xml"],
]);

export function imageMimeFor(name: string): string | null {
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return null;
	return IMAGE_MIME_BY_EXT.get(name.slice(dot + 1).toLowerCase()) ?? null;
}

export type PreviewResponse =
	| {
			kind: "text";
			path: string;
			name: string;
			size: number;
			mtime: string;
			content: string;
			truncated: boolean;
			/** sha256 of the file's bytes — only for a whole file (not truncated): the edit's `baseHash`. */
			sha256?: string;
			/**
			 * The bytes start with a UTF-8 BOM, which `content` leaves out (the
			 * decoder strips it): an editor puts it back on save so the file keeps it.
			 */
			bom?: true;
	  }
	| { kind: "image"; path: string; name: string; size: number; mtime: string; mime: string }
	| {
			kind: "binary";
			path: string;
			name: string;
			size: number;
			mtime: string;
			reason: "binary" | "too-large";
	  };

/** Text-vs-binary decision + decode for a preview head. Exported for tests. */
export function decodePreview(
	bytes: Buffer,
	truncated: boolean,
): { kind: "text"; content: string; bom: boolean } | { kind: "binary" } {
	if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { kind: "binary" };
	try {
		// fatal: invalid UTF-8 → binary rather than a screen of U+FFFD.
		// stream: when we cut the file mid-way, the last 1-3 bytes may be
		// an incomplete multi-byte sequence; streaming mode holds them
		// back instead of treating the cut as corruption.
		const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
			stream: truncated,
		});
		const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
		return { kind: "text", content, bom };
	} catch {
		return { kind: "binary" };
	}
}

function sendFsError(res: Response, err: WorkspaceFsError): void {
	res.status(err.status).json({ error: err.error });
}

// Concurrency caps (see inFlightLimiter.ts for why a per-minute rate limit
// alone doesn't bound memory). Text previews buffer up to 1 MiB plus its
// JSON encoding, so they get the tighter process-wide cap; image streams
// hold only an fd and a stream highWaterMark each, so more may run.
export const PREVIEW_IN_FLIGHT_PER_USER = 4;
export const PREVIEW_IN_FLIGHT_TOTAL = 16;
export const RAW_IN_FLIGHT_PER_USER = 4;
export const RAW_IN_FLIGHT_TOTAL = 32;
// Listings: bodies are smaller (≤2000 entries, a few hundred KB) but the
// tree fires one per expanded folder on refresh, so a bit more headroom.
export const LIST_IN_FLIGHT_PER_USER = 6;
export const LIST_IN_FLIGHT_TOTAL = 32;
// Writes: two docker execs each, the slot held until both ended (a docker
// exec can't be cancelled — same discipline as the Git view).
export const WRITE_IN_FLIGHT_PER_USER = 2;
export const WRITE_IN_FLIGHT_TOTAL = 8;

// Search by name: bounded by results, entries read and time.
export const SEARCH_MAX_RESULTS = 200;
export const SEARCH_MAX_ENTRIES = 50_000;
export const SEARCH_MS = 3_000;
export const ARCHIVE_IN_FLIGHT_PER_USER = 1;
export const ARCHIVE_IN_FLIGHT_TOTAL = 4;

// Upload into a folder: the uploads route's caps — and the largest file an
// upload may replace (REPLACE_MAX_BYTES, the script's own constant).
export const FS_UPLOAD_MAX_BYTES = REPLACE_MAX_BYTES;
export const FS_UPLOAD_MAX_FILES = 8;

// The write route's own JSON parser (index.ts skips the global 100 KB one
// for it): 1 MiB of UTF-8 may grow up to 6× as JSON escapes (\u0001).
export const FS_WRITE_BODY_LIMIT = 7 * WRITE_MAX_BYTES;
/** The path index.ts must leave to the route's own parser. */
export const FS_WRITE_PATH_RE = /^\/api\/sessions\/[^/]+\/fs\/file$/;

// A JSON string may carry a lone surrogate, which no UTF-8 encodes: refused
// rather than silently written as U+FFFD.
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const WRITE_ERROR_STATUS: Record<WorkspaceWriteError["code"], number> = {
	"outside-workspace": 403,
	restricted: 403,
	"not-found": 404,
	symlink: 409,
	"not-a-file": 409,
	stale: 409,
	// The parent changed between resolving and writing: nothing written, retry.
	moved: 409,
	exists: 409,
	"not-empty": 409,
	// A recursive delete of a tree holding `.git` or `.st`: refused whole.
	protected: 409,
	// A directory moved into its own subtree.
	invalid: 400,
	"write-failed": 502,
	// The file may or may not have been replaced: re-read before deciding.
	"outcome-unknown": 502,
};

/**
 * Take a slot and hold it until the RESPONSE is done — `finish` (last byte
 * handed to the OS) or `close` (client went away / socket destroyed),
 * whichever fires; release is idempotent. Not until the handler returns:
 * `res.json(body)` only queues a 1 MiB+ body, and a client that doesn't
 * drain keeps it in memory long after the handler is gone, so releasing
 * in a `finally` would let the same user stack up unbounded pending
 * responses. Error paths (4xx/5xx JSON) also end in finish/close, so
 * every early return is covered without a per-branch release.
 *
 * Returns "gone" WITHOUT acquiring when the response is already over.
 * Callers run this after awaiting authorization (a database call); a
 * client that disconnects during that await has already fired `close`,
 * so a listener registered now would never run and the slot would leak
 * for good — repeated cancels would pin the user (and the global pool)
 * at 429. Checked synchronously right before acquiring, with no await in
 * between, so nothing can close the response in the gap.
 */
export function holdSlotUntilResponseEnds(
	slots: InFlightLimiter,
	userId: string,
	res: Response,
): "held" | "busy" | "gone" {
	if (res.destroyed || res.writableEnded || res.socket?.destroyed) return "gone";
	const release = slots.tryAcquire(userId);
	if (release === null) return "busy";
	res.once("finish", release);
	res.once("close", release);
	return "held";
}

/** Acquire or answer: true = proceed; false = response already handled. */
function takeSlot(slots: InFlightLimiter, userId: string, res: Response): boolean {
	const outcome = holdSlotUntilResponseEnds(slots, userId, res);
	// "gone": the client left — nobody to answer, and no work worth doing.
	if (outcome === "busy") sendBusy(res);
	return outcome === "held";
}

function sendNotRunning(res: Response): void {
	res.status(409).json({
		error: "Session is not running — start it to change files",
		code: "session-not-running",
	});
}

function sendWriteError(res: Response, err: WorkspaceWriteError): void {
	res.status(WRITE_ERROR_STATUS[err.code]).json({
		error: err.code,
		code: err.code,
		...(err.currentSha256 ? { sha256: err.currentSha256 } : {}),
	});
}

function sendBusy(res: Response): void {
	res.setHeader("Retry-After", "1");
	res.status(429).json({ error: "Too many file requests in progress, try again shortly" });
}

export function registerFileRoutes(router: Router, ctx: RouteContext): void {
	const { sessions } = ctx;
	const { fileBrowseIp, fileRawIp, fileWriteIp, fileUploadIp } = ctx.limiters;
	const { docker } = ctx;
	// Per router (not module-level) so each test's router starts empty;
	// production builds exactly one router.
	const previewSlots = new InFlightLimiter(PREVIEW_IN_FLIGHT_PER_USER, PREVIEW_IN_FLIGHT_TOTAL);
	const rawSlots = new InFlightLimiter(RAW_IN_FLIGHT_PER_USER, RAW_IN_FLIGHT_TOTAL);
	const listSlots = new InFlightLimiter(LIST_IN_FLIGHT_PER_USER, LIST_IN_FLIGHT_TOTAL);
	const writeSlots = new InFlightLimiter(WRITE_IN_FLIGHT_PER_USER, WRITE_IN_FLIGHT_TOTAL);
	// A download walks a tree and streams up to 512 MiB: one at a time per person.
	const archiveSlots = new InFlightLimiter(ARCHIVE_IN_FLIGHT_PER_USER, ARCHIVE_IN_FLIGHT_TOTAL);
	// Uploads into a folder land in a host temp dir first (never the
	// workspace), then go into the container through stdin. Same caps as
	// the uploads route; UTF-8 file names (multer's default is latin1).
	const uploadTmpDir = docker.getUploadTmpDir();
	const uploadToFolder = multer({
		storage: multer.diskStorage({
			destination: (_req, _file, cb) => {
				fs.mkdir(uploadTmpDir, { recursive: true })
					.then(() => cb(null, uploadTmpDir))
					.catch((err: Error) => cb(err, ""));
			},
			filename: (_req, _file, cb) =>
				cb(null, `fs-${Date.now().toString(36)}-${randomBytes(8).toString("hex")}`),
		}),
		defParamCharset: "utf8",
		limits: {
			fileSize: FS_UPLOAD_MAX_BYTES,
			files: FS_UPLOAD_MAX_FILES,
			// `baseHashes` (#147: «Reemplazar»): one JSON field, up to a
			// 255-byte name and a sha256 per file.
			fields: 1,
			fieldSize: FS_UPLOAD_MAX_FILES * 400,
			parts: FS_UPLOAD_MAX_FILES + 1,
			fieldNameSize: 64,
		},
	});

	// Workspace contents are private and change under the user's feet —
	// never let a shared cache or the browser's HTTP cache answer for them.
	const noStore = (res: Response) => res.setHeader("Cache-Control", "no-store");

	router.get(
		"/sessions/:id/fs/list",
		// Explicit requireAuth so these routes don't silently inherit
		// their gate from the `/sessions` prefix mount in routes.ts —
		// same reasoning as the upload/download routes.
		requireAuth,
		fileBrowseIp,
		async (req: Request, res: Response) => {
			const { userId } = req as AuthedRequest;
			const rel = validateRelPathParam(req.query.path, { allowEmpty: true });
			if (typeof rel !== "string") {
				sendFsError(res, rel);
				return;
			}
			try {
				// Ownership BEFORE any filesystem access, and foreign ==
				// missing (see assertOwnedByOr404): a probe learns nothing
				// about another workspace, not even that the session exists.
				await assertOwnedByOr404(sessions, req.params.id, userId);
				const work = await resolveWorkParam(req.query.work, req.params.id, userId);
				// A listing is up to MAX_DIR_ENTRIES lstats plus a JSON body
				// that, like a preview, sits in memory until the client
				// drains it — same slot discipline, own pool.
				if (!takeSlot(listSlots, userId, res)) return;
				const result = await listWorkspaceDir(req.params.id, rel, {
					maxEntries: MAX_DIR_ENTRIES,
					work: work?.id,
				});
				if (!result.ok) {
					sendFsError(res, result);
					return;
				}
				noStore(res);
				res.json({
					path: result.path,
					entries: result.entries,
					truncated: result.truncated,
					...(work ? { work: work.view } : {}),
				});
			} catch (err) {
				handleSessionError(err, res);
			}
		},
	);

	router.get(
		"/sessions/:id/fs/preview",
		requireAuth,
		fileBrowseIp,
		async (req: Request, res: Response) => {
			const { userId } = req as AuthedRequest;
			const rel = validateRelPathParam(req.query.path, { allowEmpty: false });
			if (typeof rel !== "string") {
				sendFsError(res, rel);
				return;
			}
			try {
				await assertOwnedByOr404(sessions, req.params.id, userId);
				const work = await resolveWorkParam(req.query.work, req.params.id, userId);
				if (!takeSlot(previewSlots, userId, res)) return;
				const opened = await openWorkspaceFile(req.params.id, rel, { work: work?.id });
				if (!opened.ok) {
					sendFsError(res, opened);
					return;
				}
				const base = {
					path: opened.rel,
					name: opened.name,
					size: opened.size,
					mtime: opened.mtime.toISOString(),
				};
				let body: PreviewResponse;
				try {
					const mime = imageMimeFor(opened.name);
					if (mime !== null) {
						// Bytes come from /fs/raw; this response only tells
						// the client it may ask for them.
						body =
							opened.size <= IMAGE_PREVIEW_MAX_BYTES
								? { kind: "image", ...base, mime }
								: { kind: "binary", ...base, reason: "too-large" };
					} else {
						// Bounded read regardless of file size — never
						// readFile() here.
						const { bytes, truncated } = await readHead(
							opened.handle,
							TEXT_PREVIEW_MAX_BYTES,
							opened.size,
						);
						const decoded = decodePreview(bytes, truncated);
						body =
							decoded.kind === "text"
								? {
										kind: "text",
										...base,
										content: decoded.content,
										truncated,
										...(decoded.bom ? { bom: true as const } : {}),
										...(truncated
											? {}
											: { sha256: createHash("sha256").update(bytes).digest("hex") }),
									}
								: { kind: "binary", ...base, reason: "binary" };
					}
				} finally {
					await opened.handle.close().catch(() => {});
				}
				noStore(res);
				res.json(body);
			} catch (err) {
				handleSessionError(err, res);
			}
		},
	);

	router.get(
		"/sessions/:id/fs/raw",
		requireAuth,
		// Own budget, separate from browsing: an image-heavy folder
		// shouldn't starve tree navigation, and vice versa.
		fileRawIp,
		async (req: Request, res: Response) => {
			const { userId } = req as AuthedRequest;
			const rel = validateRelPathParam(req.query.path, { allowEmpty: false });
			if (typeof rel !== "string") {
				sendFsError(res, rel);
				return;
			}
			try {
				await assertOwnedByOr404(sessions, req.params.id, userId);
				const work = await resolveWorkParam(req.query.work, req.params.id, userId);
				// Slot BEFORE the open so a burst can't even hold fds.
				if (!takeSlot(rawSlots, userId, res)) return;
				const opened = await openWorkspaceFile(req.params.id, rel, {
					maxBytes: IMAGE_PREVIEW_MAX_BYTES,
					work: work?.id,
				});
				if (!opened.ok) {
					sendFsError(res, opened);
					return;
				}
				// Type from the resolved leaf name — the same string the
				// preview route checks — not the raw `?path=`.
				const mime = imageMimeFor(opened.name);
				if (mime === null) {
					await opened.handle.close().catch(() => {});
					res.status(415).json({ error: "only image files can be previewed inline" });
					return;
				}
				noStore(res);
				res.setHeader("Content-Type", mime);
				res.setHeader("Content-Length", String(opened.size));
				res.setHeader("X-Content-Type-Options", "nosniff");
				// SVG is an active document when navigated to directly — and
				// with the SameSite=None auth cookie, a link to this URL would
				// render it on the API origin. The frontend only ever loads
				// these bytes into an <img> via a blob: URL (where scripts never
				// run), so lock direct navigation down hard: download instead of
				// render, and a sandboxed no-script CSP if something renders it
				// anyway.
				res.setHeader(
					"Content-Disposition",
					`attachment; filename="${contentDispositionFilename(opened.name)}"`,
				);
				res.setHeader(
					"Content-Security-Policy",
					"default-src 'none'; style-src 'unsafe-inline'; sandbox",
				);
				if (opened.size === 0) {
					await opened.handle.close().catch(() => {});
					res.end();
					return;
				}
				try {
					// Streamed from the validated fd with backpressure: memory
					// per request is one stream highWaterMark, not the image.
					// `end` pins the body to the fstat size we advertised in
					// Content-Length even if the file grows mid-stream.
					// pipeline destroys both sides (closing the fd via
					// autoClose) on read error or client abort.
					await pipeline(opened.handle.createReadStream({ start: 0, end: opened.size - 1 }), res);
				} catch (err) {
					if (!res.headersSent) {
						res.removeHeader("Content-Length");
						res.removeHeader("Content-Disposition");
						res.status(500).json({ error: "Internal server error" });
					} else {
						// Bytes already went out under a 200: kill the socket so
						// the client sees a truncated transfer, not a short EOF.
						res.destroy();
					}
					logger.warn(
						`[routes] raw preview aborted for session ${req.params.id}: ${(err as Error).message}`,
					);
				}
			} catch (err) {
				handleSessionError(err, res);
			}
		},
	);
	/**
	 * The preamble of every write route (#895): owner (foreign = missing),
	 * the requested paths not restricted, an active work if `work=` names
	 * one, a running session, a write slot held until the execs end. Then
	 * `op` runs against that target and its answer is sent; every
	 * WorkspaceWriteError keeps its code. `paths` are already normalised.
	 */
	async function serveWrite(
		req: Request,
		res: Response,
		paths: string[],
		op: (t: WriteTarget) => Promise<unknown>,
		status = 200,
	): Promise<void> {
		const { userId } = req as AuthedRequest;
		let done: (() => void) | null = null;
		try {
			await assertOwnedByOr404(sessions, req.params.id, userId);
			// The cheap early refusal; the path the container resolves is
			// checked again (workspaceWrite.ts), which is the one that holds.
			if (paths.some((p) => isRestrictedPath(p))) {
				res.status(403).json({ error: "This path is restricted", code: "restricted" });
				return;
			}
			const work = await resolveWorkParam(req.query.work, req.params.id, userId);
			// A closed work is a record now: its worktree is not written.
			if (work && work.view.state !== "active") {
				res.status(409).json({ error: "The work is not active", code: "work-not-active" });
				return;
			}
			const meta = await sessions.getOrThrow(req.params.id);
			if (meta.status !== "running" || !meta.containerId) {
				sendNotRunning(res);
				return;
			}
			const slot = holdSlotUntilWorkAndResponseEnd(writeSlots, userId, res);
			if (slot === "gone") return;
			if (slot === "busy") {
				sendBusy(res);
				return;
			}
			done = slot;
			noStore(res);
			const body = await op({
				docker,
				sessionId: req.params.id,
				containerId: meta.containerId,
				work: work?.id,
			});
			if (!res.writableEnded && !res.destroyed) res.status(status).json(body);
		} catch (err) {
			if (err instanceof WorkspaceWriteError) {
				sendWriteError(res, err);
				return;
			}
			// The resolve step could not reach the container: nothing ran.
			if (isDockerNotRunning(err)) {
				sendNotRunning(res);
				return;
			}
			logger.warn(
				`[routes] file write failed for session ${req.params.id}: ${(err as Error).message}`,
			);
			handleSessionError(err, res);
		} finally {
			done?.();
		}
	}

	/** A body/query path as a write takes it, or the 400 already sent. */
	function writePath(res: Response, raw: unknown, field: string): string | null {
		const v = validateRelPathParam(raw, { allowEmpty: false });
		const rel = typeof v === "string" ? normaliseWritePath(v) : null;
		if (rel === null)
			res.status(400).json({ error: `'${field}' must name an entry inside the workspace` });
		return rel;
	}

	/**
	 * Replace a file's content (#895): `{path, content, baseHash}`, UTF-8 text
	 * ≤ 1 MiB, `baseHash` = the preview's `sha256`. Written inside the
	 * container (workspaceWrite.ts), so the session must be running. JSON
	 * only — never `text/plain`, which would skip the CORS preflight that is
	 * this app's CSRF defence; `express.json` leaves any other type unparsed
	 * and the body check below answers 400.
	 */
	router.put(
		"/sessions/:id/fs/file",
		requireAuth,
		fileWriteIp,
		express.json({ limit: FS_WRITE_BODY_LIMIT }),
		async (req: Request, res: Response) => {
			const body = (req.body ?? {}) as { path?: unknown; content?: unknown; baseHash?: unknown };
			const rel = writePath(res, body.path, "path");
			if (rel === null) return;
			if (typeof body.content !== "string" || LONE_SURROGATE_RE.test(body.content)) {
				res.status(400).json({ error: "body field 'content' must be a UTF-8 string" });
				return;
			}
			const baseHash = body.baseHash;
			if (typeof baseHash !== "string" || !/^[0-9a-f]{64}$/.test(baseHash)) {
				res.status(400).json({ error: "body field 'baseHash' must be a sha256" });
				return;
			}
			const content = Buffer.from(body.content, "utf8");
			if (content.length > WRITE_MAX_BYTES) {
				res.status(413).json({ error: "content is larger than 1 MiB", code: "too-large" });
				return;
			}
			await serveWrite(req, res, [rel], async (t) => {
				const w = await writeWorkspaceFile(t, { rel, content, baseHash });
				return { path: w.rel, sha256: w.sha256, size: w.size, mtime: w.mtime };
			});
		},
	);

	/** Create an empty file or a directory: `{path, type: "file"|"dir"}`; `409 exists` over anything. */
	router.post("/sessions/:id/fs/entry", requireAuth, fileWriteIp, async (req, res) => {
		const body = (req.body ?? {}) as { path?: unknown; type?: unknown };
		const rel = writePath(res, body.path, "path");
		if (rel === null) return;
		if (body.type !== "file" && body.type !== "dir") {
			res.status(400).json({ error: "body field 'type' must be 'file' or 'dir'" });
			return;
		}
		const kind = body.type;
		await serveWrite(
			req,
			res,
			[rel],
			async (t) => ({ path: (await createWorkspaceEntry(t, { rel, kind })).rel, type: kind }),
			201,
		);
	});

	/**
	 * Rename or move inside the same root (the workspace, or the one work
	 * `work=` names — never across): `{from, to}`, never over an existing
	 * entry. Both sides go through the denylist, as requested and resolved.
	 */
	router.post("/sessions/:id/fs/rename", requireAuth, fileWriteIp, async (req, res) => {
		const body = (req.body ?? {}) as { from?: unknown; to?: unknown };
		const from = writePath(res, body.from, "from");
		if (from === null) return;
		const to = writePath(res, body.to, "to");
		if (to === null) return;
		await serveWrite(req, res, [from, to], (t) => renameWorkspaceEntry(t, { from, to }));
	});

	/**
	 * Delete `?path=`: a file, a symlink itself, an empty directory; a
	 * non-empty one only with an explicit `recursive=true`, and never a tree
	 * holding `.git` or `.st` (`409 protected`). The root can't be named.
	 */
	router.delete("/sessions/:id/fs/entry", requireAuth, fileWriteIp, async (req, res) => {
		const rel = writePath(res, req.query.path, "path");
		if (rel === null) return;
		const recursive = req.query.recursive === "true";
		await serveWrite(req, res, [rel], async (t) => ({
			path: (await deleteWorkspaceEntry(t, { rel, recursive })).rel,
		}));
	});

	/**
	 * Upload into the open folder (`?path=<dir>`, "" = the root): multipart
	 * `files` (≤ 8 × 25 MB, as the uploads route), each written by the same
	 * script through stdin, never over an existing name. Ownership is proved
	 * BEFORE multer reads a byte. Answer `{done: [paths], skipped: [{name,
	 * reason, sha256?}]}` — one file's refusal does not stop the others.
	 *
	 * «Reemplazar» (#147) is a second upload: a name already taken is skipped
	 * as `exists` with the sha256 of the file there (a regular file of at most
	 * 25 MB — else none, and it cannot be replaced); the client sends the file
	 * again with the multipart field `baseHashes` = JSON `{name: sha256}`, and
	 * that file goes through the editor's write (`writeWorkspaceFile`): replaced
	 * only if it still is that content, else skipped as `stale` with its
	 * current sha256 — the write's 409 contract, per file. A name in
	 * `baseHashes` is never created: a file that vanished is `not-found`.
	 */
	router.post(
		"/sessions/:id/fs/upload",
		requireAuth,
		fileWriteIp,
		async (req, res, next) => {
			// A multipart POST is a "simple" cross-site request: no preflight,
			// and the cookie (SameSite=None in production) goes with it. This
			// header makes it a preflighted one, which CORS allows only from
			// the app's origins — the CSRF defence the JSON routes get from
			// their Content-Type (as /api/acp/shared). Checked before multer
			// reads a byte.
			if (req.headers["x-st-upload"] !== "1") {
				res.status(403).json({ error: "upload-header-required", code: "upload-header-required" });
				return;
			}
			try {
				await assertOwnedByOr404(sessions, req.params.id, (req as AuthedRequest).userId);
				// Also before any byte: a stopped session would only refuse after
				// the whole upload crossed the wire (serveWrite checks again).
				const meta = await sessions.getOrThrow(req.params.id);
				if (meta.status !== "running" || !meta.containerId) {
					sendNotRunning(res);
					return;
				}
				next();
			} catch (err) {
				handleSessionError(err, res);
			}
		},
		(req, res, next) => {
			uploadToFolder.array("files", FS_UPLOAD_MAX_FILES)(req, res, (err: unknown) => {
				if (!err) {
					next();
					return;
				}
				void removeTemps(req);
				const tooBig =
					err instanceof multer.MulterError &&
					(err.code === "LIMIT_FILE_SIZE" ||
						err.code === "LIMIT_FILE_COUNT" ||
						err.code === "LIMIT_PART_COUNT");
				res
					.status(tooBig ? 413 : 400)
					.json({ error: `Upload rejected: ${(err as Error).message}` });
			});
		},
		async (req, res) => {
			try {
				const files = (req.files as Express.Multer.File[] | undefined) ?? [];
				if (files.length === 0) {
					res.status(400).json({ error: "no files provided (field 'files', multipart/form-data)" });
					return;
				}
				let dir = "";
				if (req.query.path !== undefined && req.query.path !== "") {
					const d = writePath(res, req.query.path, "path");
					if (d === null) return;
					dir = d;
				}
				let baseHashes = new Map<string, string>();
				const rawHashes = (req.body as { baseHashes?: unknown } | undefined)?.baseHashes;
				if (rawHashes !== undefined) {
					const parsed = parseBaseHashes(rawHashes);
					if (!parsed) {
						res.status(400).json({ error: "field 'baseHashes' must be a JSON {name: sha256}" });
						return;
					}
					baseHashes = parsed;
				}
				const named = files.map((f) => ({ file: f, name: uploadName(f.originalname) }));
				await serveWrite(
					req,
					res,
					dir === "" ? [] : [dir],
					async (t) => {
						const done: string[] = [];
						const skipped: { name: string; reason: string; sha256?: string }[] = [];
						for (const { file, name } of named) {
							if (name === null) {
								skipped.push({ name: file.originalname, reason: "invalid-name" });
								continue;
							}
							const rel = dir === "" ? name : `${dir}/${name}`;
							if (isRestrictedPath(rel)) {
								skipped.push({ name, reason: "restricted" });
								continue;
							}
							try {
								const content = await fs.readFile(file.path);
								const baseHash = baseHashes.get(name);
								done.push(
									baseHash === undefined
										? (
												await createWorkspaceEntry(t, {
													rel,
													kind: "file",
													content,
													hashExisting: true,
												})
											).rel
										: (
												await writeWorkspaceFile(t, {
													rel,
													content,
													baseHash,
													maxBytes: REPLACE_MAX_BYTES,
												})
											).rel,
								);
							} catch (err) {
								if (!(err instanceof WorkspaceWriteError)) throw err;
								skipped.push({
									name,
									reason: err.code,
									...(err.currentSha256 ? { sha256: err.currentSha256 } : {}),
								});
							}
						}
						return { done, skipped };
					},
					201,
				);
			} finally {
				await removeTemps(req);
			}
		},
	);

	// ── Search, folder download, batches (#895) ─────────────────────────

	/**
	 * Search by name: `?q=` (1–200 chars, case-insensitive substring of the
	 * entry's name) under `?path=` (default the root), `work=` as the reads.
	 * Host-side, through `walkWorkspace`: restricted entries are neither
	 * returned nor descended into, links are never followed. Bounded:
	 * SEARCH_MAX_RESULTS results, SEARCH_MAX_ENTRIES read, SEARCH_MS of
	 * wall clock — `truncated` says the answer is a prefix.
	 */
	router.get("/sessions/:id/fs/search", requireAuth, fileBrowseIp, async (req, res) => {
		const { userId } = req as AuthedRequest;
		const q = req.query.q;
		if (typeof q !== "string" || q.trim() === "" || q.length > 200 || q.includes("\0")) {
			res.status(400).json({ error: "query param 'q' must be 1–200 characters" });
			return;
		}
		const rel = validateRelPathParam(req.query.path, { allowEmpty: true });
		if (typeof rel !== "string") {
			sendFsError(res, rel);
			return;
		}
		try {
			await assertOwnedByOr404(sessions, req.params.id, userId);
			const work = await resolveWorkParam(req.query.work, req.params.id, userId);
			if (!takeSlot(listSlots, userId, res)) return;
			const needle = q.trim().toLowerCase();
			const results: { path: string; type: string }[] = [];
			const walked = await walkWorkspace(req.params.id, rel, {
				work: work?.id,
				maxEntries: SEARCH_MAX_ENTRIES,
				deadline: Date.now() + SEARCH_MS,
				visit: (e) => {
					const name = e.rel.split("/").pop() as string;
					if (name.toLowerCase().includes(needle)) results.push({ path: e.rel, type: e.type });
					return results.length < SEARCH_MAX_RESULTS;
				},
			});
			if (!walked.ok) {
				sendFsError(res, walked);
				return;
			}
			noStore(res);
			res.json({ results, truncated: walked.truncated });
		} catch (err) {
			handleSessionError(err, res);
		}
	});

	/**
	 * Download folders / a selection as tar.gz: `?path=` once or repeated
	 * (≤ BATCH_MAX_ITEMS; "" = the root), `work=` as the reads.
	 * `check=1` answers the plan (`{name, files, bytes, excluded, truncated,
	 * tooLarge, limit}`) for the confirmation; without it the archive
	 * streams, refused with 413 when over ARCHIVE_MAX_BYTES or when the walk
	 * hit its caps (an archive is never silently partial). Restricted
	 * entries, links and special files never go in (workspaceArchive.ts).
	 */
	router.get("/sessions/:id/fs/archive", requireAuth, fileUploadIp, async (req, res) => {
		const { userId } = req as AuthedRequest;
		const raw = req.query.path === undefined ? [""] : ([] as unknown[]).concat(req.query.path);
		if (raw.length === 0 || raw.length > BATCH_MAX_ITEMS) {
			res.status(400).json({ error: `between 1 and ${BATCH_MAX_ITEMS} paths`, code: "too-many" });
			return;
		}
		const paths: string[] = [];
		for (const r of raw) {
			const v = validateRelPathParam(r, { allowEmpty: true });
			if (typeof v !== "string") {
				sendFsError(res, v);
				return;
			}
			if (!paths.includes(v)) paths.push(v);
		}
		try {
			await assertOwnedByOr404(sessions, req.params.id, userId);
			const work = await resolveWorkParam(req.query.work, req.params.id, userId);
			if (!takeSlot(archiveSlots, userId, res)) return;
			const rootName = work ? work.id : "workspace";
			const plan = await planArchive(req.params.id, paths, { work: work?.id, rootName });
			if (!plan.ok) {
				sendFsError(res, plan);
				return;
			}
			const first = plan.entries[0]?.name.split("/")[0] ?? rootName;
			const name = `${paths.length === 1 ? first : `${rootName}-seleccion`}.tar.gz`;
			noStore(res);
			if (req.query.check === "1") {
				res.json({
					name,
					files: plan.files,
					bytes: plan.bytes,
					excluded: plan.excluded,
					truncated: plan.truncated,
					tooLarge: plan.tooLarge,
					limit: ARCHIVE_MAX_BYTES,
				});
				return;
			}
			if (plan.tooLarge || plan.truncated) {
				res.status(413).json({
					error: plan.tooLarge
						? "the selection is larger than the download limit"
						: "too many entries",
					code: plan.tooLarge ? "too-large" : "too-many-entries",
					limit: ARCHIVE_MAX_BYTES,
				});
				return;
			}
			res.setHeader("Content-Type", "application/gzip");
			res.setHeader(
				"Content-Disposition",
				`attachment; filename="${contentDispositionFilename(name)}"`,
			);
			res.setHeader("X-Content-Type-Options", "nosniff");
			try {
				// One pipeline over every stage: an error in any of them, or a
				// client that leaves, destroys the rest — the open file is
				// closed and the response ends, which frees the slot.
				await pipeline(archiveSource(req.params.id, plan, { work: work?.id }), createGzip(), res);
			} catch (err) {
				// Bytes may already be out under a 200: a cut socket, never a short EOF.
				if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
				else res.destroy();
				logger.warn(
					`[routes] archive aborted for session ${req.params.id}: ${(err as Error).message}`,
				);
			}
		} catch (err) {
			handleSessionError(err, res);
		}
	});

	/**
	 * Several entries at once (#895 phase 2): `{op: "move"|"delete", paths,
	 * to?}` → `{done, skipped: [{path, reason}]}`. ≤ BATCH_MAX_ITEMS paths
	 * (`400 too-many`); `to` is the destination folder of a move ("" = the
	 * root), in the same context. One run of the script for the lot; each
	 * item resolved and checked on its own (workspaceWrite.ts batchWorkspace).
	 */
	router.post("/sessions/:id/fs/batch", requireAuth, fileWriteIp, async (req, res) => {
		const body = (req.body ?? {}) as { op?: unknown; paths?: unknown; to?: unknown };
		const op = body.op;
		if (op !== "move" && op !== "delete") {
			res.status(400).json({ error: "body field 'op' must be 'move' or 'delete'" });
			return;
		}
		if (!Array.isArray(body.paths) || body.paths.length === 0) {
			res.status(400).json({ error: "body field 'paths' must be a non-empty array" });
			return;
		}
		if (body.paths.length > BATCH_MAX_ITEMS) {
			res.status(400).json({ error: `at most ${BATCH_MAX_ITEMS} paths`, code: "too-many" });
			return;
		}
		const paths: string[] = [];
		for (const p of body.paths) {
			const rel = writePath(res, p, "paths[]");
			if (rel === null) return;
			if (!paths.includes(rel)) paths.push(rel);
		}
		let to: string | undefined;
		if (op === "move") {
			if (body.to === "") to = "";
			else {
				const t = writePath(res, body.to, "to");
				if (t === null) return;
				to = t;
			}
		}
		await serveWrite(req, res, to ? [to] : [], (t) => batchWorkspace(t, { op, paths, to }));
	});
}

/** The temp files multer wrote for this request, removed (idempotent). */
async function removeTemps(req: Request): Promise<void> {
	const files = (req.files as Express.Multer.File[] | undefined) ?? [];
	await Promise.allSettled(files.map((f) => fs.unlink(f.path)));
}

/** `baseHashes` of a replacing upload: JSON `{name: sha256}`, at most one per file. null = invalid. */
export function parseBaseHashes(raw: unknown): Map<string, string> | null {
	if (typeof raw !== "string") return null;
	let v: unknown;
	try {
		v = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
	const out = new Map<string, string>();
	for (const [name, hash] of Object.entries(v)) {
		if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return null;
		out.set(name, hash);
	}
	return out.size <= FS_UPLOAD_MAX_FILES ? out : null;
}

/**
 * An uploaded file's name as an entry of the folder: its last component,
 * not empty, `.` or `..`, no NUL, ≤ 255 bytes. null = refused.
 */
export function uploadName(original: string): string | null {
	const base = original.split(/[\\/]/).pop() ?? "";
	if (base === "" || base === "." || base === ".." || base.includes("\0")) return null;
	if (Buffer.byteLength(base, "utf8") > 255) return null;
	return base;
}
