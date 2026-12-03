/**
 * filesAgents.ts — which agent is working in the context Files shows (#895
 * R-D, Adenda 1): a message of the session's agent running in this
 * workspace — the principal one or the same work. No request of its own:
 * the registry (acpRegistry.ts) is patched live by /ws/acp («running» /
 * final), and the agents list (acpStatusFeed.ts) says in which work each
 * running message is. When the registry knows of a running message the
 * list does not place yet, the shared read is asked for (debounced).
 *
 * Limit (said in the design): a `claude` someone runs by hand in the
 * Terminal is not seen; the hash check on save still is the protection.
 */

import { acpEntry } from "./acpRegistry.js";
import { acpAgentsList, onAcpAgentsRead, requestAcpAgentsRead } from "./acpStatusFeed.js";

export interface Working {
	agent: string;
	/** The running messages in this context: «until @x ends this message». */
	run: string;
}

/** The agent working in `work` (null: the principal workspace) of `sessionId`, or null. */
export function workingIn(sessionId: string | null, work: string | null): Working | null {
	if (sessionId === null) return null;
	const entry = acpEntry(sessionId);
	if (!entry || entry.running.length === 0) return null;
	const info = acpAgentsList()?.find((a) => a.sessionId === sessionId);
	const refs = info?.runningIn ?? [];
	const known = new Set(refs.map((r) => r.id));
	if (entry.running.some((id) => !known.has(id))) requestAcpAgentsRead();
	const here = refs.filter((r) => (r.work ?? null) === work && entry.running.includes(r.id));
	if (here.length === 0) return null;
	return { agent: entry.name, run: here.map((r) => r.id).join(",") };
}

/** Run `fn` on every change that may change the answer (live frames, list reads). */
export function onWorkingChange(fn: () => void): void {
	if (typeof window !== "undefined") {
		window.addEventListener("st:acp-status", fn);
		window.addEventListener("st:acp-agents", fn);
	}
	onAcpAgentsRead(fn);
}
