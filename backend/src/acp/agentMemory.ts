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
	frontmatter: { name: string | null; description: string | null; type: string | null };
	/** The body without its frontmatter; null when not shown (too large, not UTF-8). */
	text: string | null;
	/** 0-based indexes of `text`'s lines that speak of authorisations or permissions. */
	flaggedLines: number[];
	unreadable: "too-large" | "not-text" | null;
}

export function flaggedLines(text: string): number[] {
	return text.split("\n").flatMap((l, i) => (FLAG_RE.test(l) ? [i] : []));
}

/** `---\n…\n---` at the top: name, description and type (top-level or under `metadata:`). */
export function splitFrontmatter(raw: string): { front: MemoryFile["frontmatter"]; body: string } {
	const front: MemoryFile["frontmatter"] = { name: null, description: null, type: null };
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
	if (!m) return { front, body: raw };
	for (const line of (m[1] as string).split(/\r?\n/)) {
		const kv = /^\s*(name|description|type)\s*:\s*(.*)$/.exec(line);
		if (!kv) continue;
		const key = kv[1] as keyof MemoryFile["frontmatter"];
		const value = (kv[2] as string).trim().replace(/^(["'])(.*)\1$/, "$2");
		if (front[key] === null && value) front[key] = value;
	}
	return { front, body: raw.slice(m[0].length) };
}

export async function readAgentMemory(
	ownerUserId: string,
	sessionId: string,
): Promise<{ dir: string; files: MemoryFile[]; readAt: string; truncated: boolean }> {
	const readAt = new Date().toISOString();
	const projects = await listWorkspaceDir(sessionId, BASE, {
		maxEntries: MAX_PROJECT_DIRS,
		allowRestricted: true,
	});
	// No `projects/` yet: an agent that never saved anything.
	if (!projects.ok) return { dir: "~/.claude/projects", files: [], readAt, truncated: false };
	const redact = await redactorFor(ownerUserId);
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
						frontmatter: { name: null, description: null, type: null },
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
			const { front, body } = raw === null ? { front: null, body: null } : splitFrontmatter(raw);
			const text = body === null ? null : redact(body);
			files.push({
				...base,
				size: opened.size,
				mtime: opened.mtime.toISOString(),
				frontmatter: front
					? {
							name: front.name && redact(front.name),
							description: front.description && redact(front.description),
							type: front.type,
						}
					: { name: null, description: null, type: null },
				text,
				flaggedLines: text === null ? [] : flaggedLines(text),
				unreadable: raw === null ? "not-text" : null,
			});
		}
	}
	// ux-detalle §7.2's order: files with flagged lines, then MEMORY.md, then by name.
	const rank = (f: MemoryFile) => (f.flaggedLines.length ? 0 : f.file === "MEMORY.md" ? 1 : 2);
	files.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
	return { dir: "~/.claude/projects/*/memory", files, readAt, truncated };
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
