/**
 * acp/agentMemory.ts — the agent's native memory, read only (#525, Etapa 6
 * spec v2 §4.5 with addendum 1; ux-detalle §7.2).
 *
 * Claude Code keeps an agent's memory in `~/.claude/projects/<project>/memory/`,
 * and `~/.claude` is `<workspace>/.st/claude-state` (the session's bind mount):
 * one memory per agent, common to its slots and works. The person reads it to
 * see what the agent relies on — above all, permissions it believes it was
 * given in a chat (4.5: those move to the agent's instructions).
 *
 * Read on the HOST bind mount with workspaceFiles' opener (lexical
 * containment, realpath of the parent, O_NOFOLLOW, the /proc/self/fd proof
 * of what was opened, a size cap): no docker exec, so it works with the
 * session stopped, and nothing here writes. `.st` is on the credential
 * denylist of the Files view; this internal read skips that list for this
 * one tree, never from a request path — the route names only the agent.
 *
 * Each file: its name, the frontmatter's name / description / type, its body
 * through the project's secret redaction (agent text, ACP_AGENTS §4d), its
 * date, and the indexes of the body's lines that speak of authorisations or
 * permissions (`flaggedLines`, ux-detalle §7.2's list of roots).
 */

import { listWorkspaceDir, openWorkspaceFile, readHead } from "../workspaceFiles.js";
import { redactorFor } from "./projectSecrets.js";

const BASE = ".st/claude-state/projects";
/** A memory file larger than this is listed, not read (ux-detalle §7.2: «Es muy grande…»). */
export const MEMORY_FILE_MAX = 1024 * 1024;
const MAX_FILES = 200;
const MAX_PROJECT_DIRS = 500;

/**
 * ux-detalle §7.2, as written: case-insensitive, by root. A presentation
 * heuristic — the view says it can miss and over-mark.
 */
const FLAG_RE =
	/autoriz|permis|permit|aprob|\bgo\b|sin preguntar|sin pedir|sin confirm|authori|allow|approv|bypass/i;

export interface MemoryFile {
	/** Relative to `~/.claude`: `projects/<project>/memory/<file>.md`. */
	path: string;
	file: string;
	size: number;
	mtime: string;
	frontmatter: Frontmatter;
	/**
	 * The conversation the memory was written in (8B.1-a): the session that
	 * Claude Code stamped (`originSessionId`) is the one the runner's file of
	 * that conversation names now. Null when there is no stamp, it is not a
	 * session id, or no conversation's file names it (another context epoch,
	 * a deleted conversation): «sin origen».
	 */
	originConversationId: string | null;
	/** The body without its frontmatter; null when not shown (too large, not UTF-8). */
	text: string | null;
	/** 0-based indexes of `text`'s lines that speak of authorisations or permissions. */
	flaggedLines: number[];
	unreadable: "too-large" | "not-text" | null;
}

export function flaggedLines(text: string): number[] {
	return text.split("\n").flatMap((l, i) => (FLAG_RE.test(l) ? [i] : []));
}

export interface Frontmatter {
	name: string | null;
	description: string | null;
	type: string | null;
	/** What Claude Code stamps under `metadata:` (8B.1-a): the session that wrote it, and when. Text, cut; never a path. */
	originSessionId: string | null;
	modified: string | null;
}
const emptyFront = (): Frontmatter => ({
	name: null,
	description: null,
	type: null,
	originSessionId: null,
	modified: null,
});
// A stamp is shown, never used as a path: cut so a 10 kB one cannot stretch the page.
const STAMP_MAX = 64;
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `---\n…\n---` at the top: name, description and type (top-level or under `metadata:`), and the two stamps. */
export function splitFrontmatter(raw: string): { front: Frontmatter; body: string } {
	const front = emptyFront();
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
	if (!m) return { front, body: raw };
	for (const line of (m[1] as string).split(/\r?\n/)) {
		const kv = /^\s*(name|description|type|originSessionId|modified)\s*:\s*(.*)$/.exec(line);
		if (!kv) continue;
		const key = kv[1] as keyof Frontmatter;
		let value = (kv[2] as string).trim().replace(/^(["'])(.*)\1$/, "$2");
		if (key === "originSessionId" || key === "modified") value = value.slice(0, STAMP_MAX);
		if (front[key] === null && value) front[key] = value;
	}
	return { front, body: raw.slice(m[0].length) };
}

/** The index Claude Code keeps (`MEMORY.md`), as read — cut past this, and said so. */
export const MEMORY_INDEX_MAX = 64 * 1024;

export interface MemoryIndex {
	/** Relative to `~/.claude`. */
	path: string;
	/** As written, through the secret redaction; the first MEMORY_INDEX_MAX bytes when `truncated`. */
	text: string;
	truncated: boolean;
}

export async function readAgentMemory(
	ownerUserId: string,
	sessionId: string,
): Promise<{
	dir: string;
	files: MemoryFile[];
	index: MemoryIndex | null;
	readAt: string;
	truncated: boolean;
}> {
	const readAt = new Date().toISOString();
	const projects = await listWorkspaceDir(sessionId, BASE, {
		maxEntries: MAX_PROJECT_DIRS,
		allowRestricted: true,
	});
	// No `projects/` yet: an agent that never saved anything.
	if (!projects.ok)
		return { dir: "~/.claude/projects", files: [], index: null, readAt, truncated: false };
	const redact = await redactorFor(ownerUserId);
	const origins = await sessionConversations(sessionId);
	let index: MemoryIndex | null = null;
	const files: MemoryFile[] = [];
	let truncated = projects.truncated;
	for (const p of projects.entries) {
		if (p.type !== "dir") continue;
		const dir = `${BASE}/${p.name}/memory`;
		const listed = await listWorkspaceDir(sessionId, dir, {
			maxEntries: MAX_FILES,
			allowRestricted: true,
		});
		if (!listed.ok) continue;
		truncated ||= listed.truncated;
		for (const e of listed.entries) {
			if (e.type !== "file" || !e.name.endsWith(".md")) continue;
			if (files.length >= MAX_FILES) {
				truncated = true;
				break;
			}
			const rel = `${dir}/${e.name}`;
			const opened = await openWorkspaceFile(sessionId, rel, {
				maxBytes: MEMORY_FILE_MAX,
				allowRestricted: true,
			});
			const base = { path: rel.slice(".st/claude-state/".length), file: e.name };
			if (!opened.ok) {
				if (opened.status === 413)
					files.push({
						...base,
						size: e.size ?? 0,
						mtime: e.mtime ?? readAt,
						frontmatter: emptyFront(),
						originConversationId: null,
						text: null,
						flaggedLines: [],
						unreadable: "too-large",
					});
				continue;
			}
			let raw: string | null = null;
			try {
				const { bytes } = await readHead(opened.handle, MEMORY_FILE_MAX, opened.size);
				raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} catch {
				raw = null;
			} finally {
				await opened.handle.close().catch(() => {});
			}
			// The index, whole (a cut index is read up to its cap): the view shows it as it is.
			if (e.name === "MEMORY.md" && index === null && raw !== null)
				index = {
					path: base.path,
					text: redact(cutUtf8(raw, MEMORY_INDEX_MAX)),
					truncated: Buffer.byteLength(raw) > MEMORY_INDEX_MAX,
				};
			const { front, body } = raw === null ? { front: null, body: null } : splitFrontmatter(raw);
			const text = body === null ? null : redact(body);
			const origin = front?.originSessionId ?? null;
			files.push({
				...base,
				size: opened.size,
				mtime: opened.mtime.toISOString(),
				frontmatter: front
					? {
							name: front.name && redact(front.name),
							description: front.description && redact(front.description),
							type: front.type,
							originSessionId: origin && redact(origin),
							modified: front.modified && redact(front.modified),
						}
					: emptyFront(),
				originConversationId:
					origin && SESSION_ID_RE.test(origin) ? (origins.get(origin) ?? null) : null,
				text,
				flaggedLines: text === null ? [] : flaggedLines(text),
				unreadable: raw === null ? "not-text" : null,
			});
		}
	}
	// ux-detalle §7.2's order: files with flagged lines, then MEMORY.md, then by name.
	const rank = (f: MemoryFile) => (f.flaggedLines.length ? 0 : f.file === "MEMORY.md" ? 1 : 2);
	files.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
	return { dir: "~/.claude/projects/*/memory", files, index, readAt, truncated };
}

/** The first `max` bytes of `s`, never cutting a character. */
function cutUtf8(s: string, max: number): string {
	const b = Buffer.from(s, "utf8");
	if (b.length <= max) return s;
	return new TextDecoder("utf-8").decode(b.subarray(0, max)).replace(/\uFFFD$/, "");
}

// The runner's file of each conversation (`.st/acp/conv/<id>.json`, acp-runtime/runner.mjs
// `sessionFile`) names the ACP session it runs in: read here the same way as the
// memory, names and the one field only, to tell which conversation wrote a memory.
const RUNNER_CONV_DIR = ".st/acp/conv";
const CONV_FILE_RE = /^([0-9a-zA-Z-]{1,64})\.json$/;
const CONV_FILE_MAX = 16 * 1024;
async function sessionConversations(sessionId: string): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	const listed = await listWorkspaceDir(sessionId, RUNNER_CONV_DIR, {
		maxEntries: MAX_FILES,
		allowRestricted: true,
	});
	if (!listed.ok) return out;
	for (const e of listed.entries) {
		const m = CONV_FILE_RE.exec(e.name);
		if (e.type !== "file" || !m) continue;
		const opened = await openWorkspaceFile(sessionId, `${RUNNER_CONV_DIR}/${e.name}`, {
			maxBytes: CONV_FILE_MAX,
			allowRestricted: true,
		});
		if (!opened.ok) continue;
		try {
			const { bytes } = await readHead(opened.handle, CONV_FILE_MAX, opened.size);
			const id = (JSON.parse(Buffer.from(bytes).toString("utf8")) as { sessionId?: unknown })
				.sessionId;
			if (typeof id === "string" && SESSION_ID_RE.test(id)) out.set(id, m[1] as string);
		} catch {
			// Not the runner's JSON: no origin from it.
		} finally {
			await opened.handle.close().catch(() => {});
		}
	}
	return out;
}

/**
 * Every entry of the agent's memory folders (`projects/<p>/memory/*`), as
 * paths relative to `~/.claude`: what «Reiniciar memoria completa» deletes
 * (acp/managerReset.ts). Read on the host bind mount, names only; the delete
 * itself runs inside the container. A directory counts too (`dir`): the
 * agent may have written `memory/notas/x.md`, and the reset deletes it whole.
 */
export async function memoryEntries(sessionId: string): Promise<{ rel: string; dir: boolean }[]> {
	const projects = await listWorkspaceDir(sessionId, BASE, {
		maxEntries: MAX_PROJECT_DIRS,
		allowRestricted: true,
	});
	if (!projects.ok) return [];
	const out: { rel: string; dir: boolean }[] = [];
	for (const p of projects.entries) {
		if (p.type !== "dir") continue;
		const dir = `${BASE}/${p.name}/memory`;
		const listed = await listWorkspaceDir(sessionId, dir, {
			maxEntries: MAX_FILES,
			allowRestricted: true,
		});
		if (!listed.ok) continue;
		for (const e of listed.entries)
			out.push({
				rel: `${dir}/${e.name}`.slice(".st/claude-state/".length),
				dir: e.type === "dir",
			});
	}
	return out;
}

/**
 * The bytes of one file of `~/.claude` (`rel` as `memoryEntries` gives it),
 * read like the memory: on the host bind mount, never following a link.
 * Null when there is none or it is not a regular file under the cap.
 */
export async function readStateFile(sessionId: string, rel: string): Promise<Buffer | null> {
	const opened = await openWorkspaceFile(sessionId, `.st/claude-state/${rel}`, {
		maxBytes: MEMORY_FILE_MAX,
		allowRestricted: true,
	});
	if (!opened.ok) return null;
	try {
		const { bytes } = await readHead(opened.handle, MEMORY_FILE_MAX, opened.size);
		return Buffer.from(bytes);
	} finally {
		await opened.handle.close().catch(() => {});
	}
}
