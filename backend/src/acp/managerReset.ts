/**
 * acp/managerReset.ts — the Manager's two resets (spec-8b §4.6, ajustes §6;
 * `POST /api/acp/manager/reset`, ajustes §9.3).
 *
 * - «Reiniciar contexto» (`context`): +1 on `acp_agents.context_epoch`. The
 *   claim carries the number with every message and the runner opens a new
 *   ACP session whenever the one saved for a conversation has another number
 *   (#1084). That reaches EVERY conversation, the idle and the resumable ones
 *   too, without walking them and without the session running.
 * - «Reiniciar memoria completa» (`memory`): the same, after deleting the
 *   native memory files (inside the container) and archiving the space's
 *   knowledge (`invalidated`, rows kept); then it purges the transcripts of
 *   its sessions and the runner's logs and session files (spec-8b1b §6, the
 *   fixed list of acp/managerPurge.ts).
 *
 * Order: check → delete memory files → archive knowledge → raise the epoch →
 * purge. There is no transaction across a docker exec and the database, so
 * the order is what makes a cut safe: a failure stops there, is reported, and
 * each step is idempotent, so repeating the reset completes it. A cut before
 * the epoch leaves the epoch where it was. The epoch goes up BEFORE the purge
 * (medicion-purga-8b1b §6, D2): from then on no old session is resumed, so a
 * purge cut half-way leaves no conversation pointing at a deleted transcript,
 * and a message claimed during it opens a new session.
 * Conversations, the list of projects, model, effort, instructions and markers
 * are never touched.
 */

import { logger } from "../logger.js";
import type { StateRoot } from "./agentDisk.js";
import type { AcpAgents, AgentRow } from "./agents.js";
import type { PurgeEntry, PurgeListing } from "./managerPurge.js";

/** The native memory of an agent, as the reset needs it (AgentDisk + agentMemory in production). */
export interface ManagerMemoryFiles {
	/** Whether its session container is running (the delete runs inside it). */
	running(agent: AgentRow): Promise<boolean>;
	/** Its memory entries (files and directories), relative to `~/.claude`. */
	entries(agent: AgentRow): Promise<MemoryEntry[]>;
	/** Deletes one (a directory with what it holds); false when it was already gone. */
	remove(agent: AgentRow, entry: MemoryEntry): Promise<boolean>;
	/** What the purge takes (acp/managerPurge.ts `purgeEntries`). */
	purgeEntries(agent: AgentRow): Promise<PurgeListing>;
	/** Deletes those of one root, inside the container; how many went. */
	purge(agent: AgentRow, root: StateRoot, rels: string[]): Promise<number>;
}

export interface MemoryEntry {
	rel: string;
	dir: boolean;
}

interface ManagerKnowledge {
	archiveSpace(ownerUserId: string, spaceId: string, reason: string): Promise<number>;
}

type ResetScope = "context" | "memory";

export class ManagerResetError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

const RESET_CONFIRM = "reiniciar";
const RESET_REASON = "reinicio de memoria";
/** Listing passes: each lists at most 200 files per folder (agentMemory.ts). */
const MAX_PASSES = 20;

interface ResetResult {
	scope: ResetScope;
	contextEpoch: number;
	memoryFilesDeleted: number;
	knowledgeArchived: number;
	/** Transcripts, runner logs and session files the purge deleted. */
	sessionFilesDeleted: number;
}

export async function resetManager(
	deps: {
		acp: Pick<AcpAgents, "managerOf" | "hasRunning" | "raiseContextEpoch">;
		knowledge: ManagerKnowledge;
		/** Null: no native memory (no docker here, or N′ failed: ajustes §7) — nothing to delete, no session needed. */
		files: ManagerMemoryFiles | null;
	},
	ownerUserId: string,
	body: unknown,
): Promise<ResetResult> {
	const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
	if (b.scope !== "context" && b.scope !== "memory") throw new ManagerResetError(400, "bad-scope");
	const scope: ResetScope = b.scope;
	if (scope === "memory" && b.confirm !== RESET_CONFIRM)
		throw new ManagerResetError(400, "confirm-required");
	const m = await deps.acp.managerOf(ownerUserId);
	if (!m) throw new ManagerResetError(404, "no-manager");
	if (await deps.acp.hasRunning(m)) throw new ManagerResetError(409, "busy");

	let memoryFilesDeleted = 0;
	let knowledgeArchived = 0;
	if (scope === "memory") {
		const files = deps.files;
		if (files && !(await files.running(m))) throw new ManagerResetError(409, "session-stopped");
		if (files) {
			let left: number;
			try {
				for (let pass = 0; pass < MAX_PASSES; pass++) {
					const found = await files.entries(m);
					if (found.length === 0) break;
					const before = memoryFilesDeleted;
					for (const e of found) if (await files.remove(m, e)) memoryFilesDeleted++;
					// Nothing left that this pass could remove: stop rather than spin.
					if (memoryFilesDeleted === before) break;
				}
				// The end is a check, not an assumption: whatever the loop could not
				// take (an entry it failed on silently, more than MAX_PASSES pages)
				// must not be answered as «se borra».
				left = (await files.entries(m)).length;
			} catch (err) {
				logger.error(`[acp] manager reset: memory files: ${(err as Error).message}`);
				throw new ManagerResetError(502, "memory-delete-failed", {
					step: "memory",
					memoryFilesDeleted,
				});
			}
			if (left > 0)
				throw new ManagerResetError(502, "memory-delete-failed", {
					step: "memory",
					memoryFilesDeleted,
					memoryFilesLeft: left,
				});
		}
		try {
			knowledgeArchived = await deps.knowledge.archiveSpace(
				ownerUserId,
				m.project_id as string,
				RESET_REASON,
			);
		} catch (err) {
			logger.error(`[acp] manager reset: knowledge: ${(err as Error).message}`);
			throw new ManagerResetError(500, "knowledge-archive-failed", {
				step: "knowledge",
				memoryFilesDeleted,
			});
		}
	}
	// A turn that started while the files were going: the epoch stays, the
	// person retries (what was deleted and archived stays so, harmlessly).
	// Nothing of the purge has run yet.
	const raised = await deps.acp.raiseContextEpoch(m);
	if (!raised) throw new ManagerResetError(409, "busy", { memoryFilesDeleted, knowledgeArchived });
	const done = { scope, contextEpoch: raised.context_epoch, memoryFilesDeleted, knowledgeArchived };
	const sessionFilesDeleted =
		scope === "memory" && deps.files ? await purge(deps.acp, deps.files, m, done) : 0;
	return { ...done, sessionFilesDeleted };
}

/**
 * The purge, after the epoch. A message claimed from here on runs in a new
 * session, and its log `m-<n>.ndjson` is being written: deleting it would
 * leave `judgeInterrupted` (runner.mjs) unable to tell whether the prompt
 * went out, and a runner that falls could send it again. So before every
 * batch of deletes the turn check runs again, and with a turn in course the
 * purge stops: 409 `busy` with what it took; repeating completes it.
 *
 * The window that remains — a message claimed between that check and the
 * batch's exec, whose log was already listed (a retry of an interrupted
 * message reuses its number) — is accepted (D2): closing it would need a
 * lock on the queue for the length of a docker exec, and the reset is a
 * rare, typed action of the person's.
 */
async function purge(
	acp: Pick<AcpAgents, "hasRunning">,
	files: ManagerMemoryFiles,
	m: AgentRow,
	done: Omit<ResetResult, "sessionFilesDeleted">,
): Promise<number> {
	let deleted = 0;
	const stopIfBusy = async () => {
		if (await acp.hasRunning(m))
			throw new ManagerResetError(409, "busy", {
				...done,
				step: "purge",
				sessionFilesDeleted: deleted,
			});
	};
	let left: PurgeListing;
	try {
		for (let pass = 0; pass < MAX_PASSES; pass++) {
			const { entries } = await files.purgeEntries(m);
			if (entries.length === 0) break;
			const before = deleted;
			for (const [root, rels] of byRoot(entries)) {
				await stopIfBusy();
				deleted += await files.purge(m, root, rels);
			}
			// Nothing this pass could remove: stop rather than spin.
			if (deleted === before) break;
		}
		// The end is a check, not an assumption (as the memory's): a file left,
		// or a folder whose listing was cut, is never answered as «se borra».
		left = await files.purgeEntries(m);
	} catch (err) {
		if (err instanceof ManagerResetError) throw err;
		logger.error(`[acp] manager reset: purge: ${(err as Error).message}`);
		throw new ManagerResetError(502, "purge-failed", {
			...done,
			step: "purge",
			sessionFilesDeleted: deleted,
		});
	}
	if (left.entries.length > 0 || left.truncated)
		throw new ManagerResetError(502, "purge-failed", {
			...done,
			step: "purge",
			sessionFilesDeleted: deleted,
			sessionFilesLeft: left.entries.length,
		});
	return deleted;
}

function byRoot(entries: PurgeEntry[]): Map<StateRoot, string[]> {
	const out = new Map<StateRoot, string[]>();
	for (const e of entries) out.set(e.root, [...(out.get(e.root) ?? []), e.rel]);
	return out;
}
