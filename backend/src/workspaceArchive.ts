/**
 * workspaceArchive.ts — folder (and selection) download as tar.gz (#895).
 *
 * Read on the HOST, like every Files read: each file through
 * `openWorkspaceFile` (realpath + `O_NOFOLLOW` + the `/proc/self/fd` proof),
 * each directory through `walkWorkspace` (the same proof per level, never
 * following a symlink). Nothing restricted goes in: restricted entries are
 * never descended into and are counted (`excluded`). Symlinks and special
 * files are left out too — a link inside the archive could point anywhere
 * on the machine that extracts it.
 *
 * The tar is written here (ustar + a PAX record for long or non-ASCII
 * names), not by the system `tar`: no argv built from workspace names, no
 * process that could follow a link, and every byte comes from an fd that
 * was proved to be inside the workspace. Streamed through zlib with
 * backpressure; a file is written at the size fstat gave when it was
 * opened (cut or zero-padded if it changes meanwhile), so the tar stays
 * well-formed whatever the agent does during the download.
 */

import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import {
	isRestrictedPath,
	openWorkspaceFile,
	type WalkEntry,
	type WorkspaceFsError,
	walkWorkspace,
} from "./workspaceFiles.js";

/** Bytes of file content one archive may carry (the design's tope, 512 MiB). */
export const ARCHIVE_MAX_BYTES = 512 * 1024 * 1024;
/** Entries one archive request may walk. */
export const ARCHIVE_MAX_ENTRIES = 100_000;
const ARCHIVE_WALK_MS = 10_000;

export interface ArchivePlan {
	ok: true;
	/** Files and directories, in archive order, with their name inside the tar. */
	entries: { rel: string; name: string; type: "file" | "dir"; size: number; mtime: Date }[];
	files: number;
	bytes: number;
	/** Restricted entries, symlinks and special files left out. */
	excluded: number;
	/** The walk hit its entry or time cap: the plan is not the whole selection. */
	truncated: boolean;
	tooLarge: boolean;
}

/**
 * What the archive of `paths` would hold. Each path's entries are named
 * under its own last segment (`src/lib` → `lib/…`); the root ("") under
 * `rootName`. Fails with the first path's read error (404, 403).
 */
export async function planArchive(
	sessionId: string,
	paths: string[],
	opts: { work?: string; rootName: string },
): Promise<ArchivePlan | WorkspaceFsError> {
	const plan: ArchivePlan = {
		ok: true,
		entries: [],
		files: 0,
		bytes: 0,
		excluded: 0,
		truncated: false,
		tooLarge: false,
	};
	const deadline = Date.now() + ARCHIVE_WALK_MS;
	for (const p of paths) {
		let base = "";
		let prefix = "";
		const add = (e: WalkEntry): boolean => {
			if (e.type !== "file" && e.type !== "dir") {
				plan.excluded++;
				return true;
			}
			const tail = e.rel === base ? "" : base === "" ? e.rel : e.rel.slice(base.length + 1);
			plan.entries.push({
				rel: e.rel,
				name: tail === "" ? prefix : `${prefix}/${tail}`,
				type: e.type,
				size: e.size,
				mtime: e.mtime,
			});
			if (e.type === "file") {
				plan.files++;
				plan.bytes += e.size;
				if (plan.bytes > ARCHIVE_MAX_BYTES) {
					plan.tooLarge = true;
					return false;
				}
			}
			return true;
		};
		const r = await walkWorkspace(sessionId, p, {
			work: opts.work,
			maxEntries: Math.max(0, ARCHIVE_MAX_ENTRIES - plan.entries.length),
			deadline,
			onStart: (start) => {
				base = start.rel;
				prefix = base === "" ? opts.rootName : (base.split("/").pop() as string);
				add(start);
			},
			visit: add,
		});
		if (!r.ok) return r;
		plan.excluded += r.excluded;
		if (plan.tooLarge) break;
		if (r.truncated) plan.truncated = true;
	}
	return plan;
}

// ── tar (ustar + PAX) ───────────────────────────────────────────────────────

const BLOCK = 512;

function octal(n: number, len: number): string {
	return `${n.toString(8).padStart(len - 1, "0")}\0`;
}

function header(name: string, size: number, mtime: Date, type: "0" | "5" | "x"): Buffer {
	const h = Buffer.alloc(BLOCK, 0);
	h.write(name, 0, 100, "utf8");
	h.write(octal(type === "5" ? 0o755 : 0o644, 8), 100, "ascii");
	h.write(octal(0, 8), 108, "ascii");
	h.write(octal(0, 8), 116, "ascii");
	h.write(octal(size, 12), 124, "ascii");
	h.write(octal(Math.max(0, Math.floor(mtime.getTime() / 1000)), 12), 136, "ascii");
	h.write("        ", 148, "ascii");
	h.write(type, 156, "ascii");
	h.write("ustar\0", 257, "ascii");
	h.write("00", 263, "ascii");
	let sum = 0;
	for (const b of h) sum += b;
	h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
	return h;
}

const pad = (n: number) => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK, 0);

/** The header(s) of one entry: a PAX `path` record first when the name doesn't fit ustar's 100 ASCII bytes. */
export function entryHeaders(name: string, size: number, mtime: Date, type: "0" | "5"): Buffer[] {
	const full = type === "5" ? `${name}/` : name;
	const bytes = Buffer.byteLength(full, "utf8");
	if (bytes <= 100 && /^[\x20-\x7e]*$/.test(full)) return [header(full, size, mtime, type)];
	// "<len> path=<name>\n", where <len> counts itself.
	const body = ` path=${full}\n`;
	const bodyLen = Buffer.byteLength(body, "utf8");
	let len = bodyLen + String(bodyLen).length;
	while (len !== bodyLen + String(len).length) len = bodyLen + String(len).length;
	const record = Buffer.from(`${len}${body}`, "utf8");
	const short = Buffer.from(full, "utf8")
		.subarray(0, 90)
		.toString("ascii")
		.replace(/[^\x20-\x7e]/g, "_");
	return [
		header(`PaxHeader/${short}`.slice(0, 100), record.length, mtime, "x"),
		record,
		pad(record.length),
		header(short, size, mtime, type),
	];
}

/**
 * The tar.gz of a plan, as a stream. A file that can no longer be opened
 * (deleted, become restricted or a link meanwhile) is skipped; one that
 * changed size is written at the size its fd reports when opened, so
 * header and content always agree.
 */
export function archiveStream(
	sessionId: string,
	plan: ArchivePlan,
	opts: { work?: string },
): NodeJS.ReadableStream {
	async function* tar(): AsyncGenerator<Buffer> {
		for (const e of plan.entries) {
			if (e.type === "dir") {
				yield* entryHeaders(e.name, 0, e.mtime, "5");
				continue;
			}
			if (isRestrictedPath(e.rel)) continue;
			const opened = await openWorkspaceFile(sessionId, e.rel, { work: opts.work });
			if (!opened.ok) continue;
			try {
				const size = opened.size;
				yield* entryHeaders(e.name, size, opened.mtime, "0");
				let written = 0;
				if (size > 0) {
					for await (const chunk of opened.handle.createReadStream({
						start: 0,
						end: size - 1,
						autoClose: false,
					}) as AsyncIterable<Buffer>) {
						written += chunk.length;
						yield chunk;
					}
				}
				// Shrunk since the fstat: zeros keep the entry its declared size.
				if (written < size) yield Buffer.alloc(size - written, 0);
				yield pad(size);
			} finally {
				await opened.handle.close().catch(() => {});
			}
		}
		yield Buffer.alloc(BLOCK * 2, 0);
	}
	return Readable.from(tar()).pipe(createGzip());
}
