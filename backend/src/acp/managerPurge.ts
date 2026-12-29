/**
 * acp/managerPurge.ts — what «Reiniciar memoria completa» purges besides the
 * memory (spec-8b1b §6): the transcripts of the Manager's sessions and the
 * runner's logs and session files. The list is fixed here, by exact pattern,
 * from the lab's measurement (medicion-purga-8b1b.md §4: T1, T2, R1, R2 — no
 * more, no less); B10 in managerMemory.sqlite.test.ts pins it.
 *
 * Read like the memory (agentMemory.ts `memoryEntries`): on the host bind
 * mount, names and types only, never following a link. The delete itself
 * runs inside the container (AgentDisk `deleteStateEntries`), each root fixed
 * by the backend.
 */

import { listWorkspaceDir } from "../workspaceFiles.js";
import type { StateRoot } from "./agentDisk.js";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Inside each `~/.claude/projects/<p>/` — any `<p>`, as `memoryEntries` walks them. */
export const T1_TRANSCRIPT = new RegExp(`^${UUID}\\.jsonl$`);
/** Its session's `tool-results/` and `subagents/`: the folder goes whole. */
export const T2_SESSION_DIR = new RegExp(`^${UUID}$`);
/** `.st/acp/log/`: a message's log, and one set apart (runner.mjs `.other-<ts>`). */
export const R1_MESSAGE_LOG = /^m-\d+(\.other-\d+)?\.ndjson$/;
/**
 * `.st/acp/conv/`: a conversation's session file. It holds no text, and it
 * is here anyway (D1): one left pointing at a deleted transcript breaks that
 * conversation at every message («cannot open the session: Resource not
 * found», medicion §5.2) until the epoch changes. The epoch is raised before
 * the purge, so it is the cleanup of a file that no longer serves — and the
 * guard should the epoch ever not move.
 */
export const R2_CONVERSATION = new RegExp(`^${UUID}\\.json$`);
/** `.st/acp/session.json`: the session of a message without a conversation (same reason). */
export const R2_SESSION_FILE = "session.json";

export interface PurgeEntry {
	root: StateRoot;
	/** Relative to the root. */
	rel: string;
}

const STATE = ".st/claude-state";
const RUNNER = ".st/acp";
const MAX_PROJECT_DIRS = 500;
/** Per folder and pass, as the memory's; the reset lists again until nothing is left. */
const MAX_FILES = 200;

export interface PurgeListing {
	entries: PurgeEntry[];
	/**
	 * Some folder held more than one listing shows, or could not be listed
	 * for a reason other than not existing: what was not shown may match.
	 * The reset deletes what it got and lists again; at the end it is a
	 * failure, never «done».
	 */
	truncated: boolean;
}

type Entry = { name: string; type: string };

export async function purgeEntries(sessionId: string): Promise<PurgeListing> {
	const out: PurgeEntry[] = [];
	let truncated = false;
	const list = async (dir: string, max = MAX_FILES): Promise<Entry[]> => {
		const r = await listWorkspaceDir(sessionId, dir, { maxEntries: max, allowRestricted: true });
		if (!r.ok) {
			// Only «not there» is nothing to purge. A folder refused for another
			// reason (not a directory, out of the workspace) may still hold files
			// of the list: the reset must end in `purge-failed`, never «done».
			if (r.status !== 404) truncated = true;
			return [];
		}
		if (r.truncated) truncated = true;
		return r.entries;
	};
	// A file or a symlink (the link itself goes, never what it points at);
	// a directory only where the list names one (T2).
	const isFile = (e: Entry) => e.type === "file" || e.type === "symlink";

	for (const p of await list(`${STATE}/projects`, MAX_PROJECT_DIRS)) {
		if (p.type !== "dir") continue;
		// Only these two names inside `<p>`: `memory/` is the memory step's, and
		// any other name stays.
		for (const e of await list(`${STATE}/projects/${p.name}`))
			if (
				(isFile(e) && T1_TRANSCRIPT.test(e.name)) ||
				(e.type === "dir" && T2_SESSION_DIR.test(e.name))
			)
				out.push({ root: "claude", rel: `projects/${p.name}/${e.name}` });
	}
	for (const e of await list(`${RUNNER}/log`))
		if (isFile(e) && R1_MESSAGE_LOG.test(e.name))
			out.push({ root: "runner", rel: `log/${e.name}` });
	for (const e of await list(`${RUNNER}/conv`))
		if (isFile(e) && R2_CONVERSATION.test(e.name))
			out.push({ root: "runner", rel: `conv/${e.name}` });
	for (const e of await list(RUNNER))
		if (isFile(e) && e.name === R2_SESSION_FILE) out.push({ root: "runner", rel: e.name });
	return { entries: out, truncated };
}
