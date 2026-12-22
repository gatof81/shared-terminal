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
 *   knowledge (`invalidated`, rows kept).
 *
 * Order: check → delete files → archive knowledge → raise the epoch. There is
 * no transaction across a docker exec and the database, so the order is what
 * makes a cut safe: a failure stops there, is reported, and leaves the epoch
 * where it was; each step is idempotent, so repeating the reset completes it.
 * Conversations, the list of projects, model, effort, instructions and markers
 * are never touched.
 */

import { logger } from "../logger.js";
import type { AcpAgents, AgentRow } from "./agents.js";

/** The native memory of an agent, as the reset needs it (AgentDisk + agentMemory in production). */
export interface ManagerMemoryFiles {
	/** Whether its session container is running (the delete runs inside it). */
	running(agent: AgentRow): Promise<boolean>;
	/** Its memory entries (files and directories), relative to `~/.claude`. */
	entries(agent: AgentRow): Promise<MemoryEntry[]>;
	/** Deletes one (a directory with what it holds); false when it was already gone. */
	remove(agent: AgentRow, entry: MemoryEntry): Promise<boolean>;
}

export interface MemoryEntry {
	rel: string;
	dir: boolean;
}

export interface ManagerKnowledge {
	archiveSpace(ownerUserId: string, spaceId: string, reason: string): Promise<number>;
}

export type ResetScope = "context" | "memory";

export class ManagerResetError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

export const RESET_CONFIRM = "reiniciar";
export const RESET_REASON = "reinicio de memoria";
/** Listing passes: each lists at most 200 files per folder (agentMemory.ts). */
const MAX_PASSES = 20;

export interface ResetResult {
	scope: ResetScope;
	contextEpoch: number;
	memoryFilesDeleted: number;
	knowledgeArchived: number;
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
	const raised = await deps.acp.raiseContextEpoch(m);
	if (!raised) throw new ManagerResetError(409, "busy", { memoryFilesDeleted, knowledgeArchived });
	return { scope, contextEpoch: raised.context_epoch, memoryFilesDeleted, knowledgeArchived };
}
