/**
 * personalSpace.ts — the person's Manager (Etapa 8B): which agent it is, its
 * session and its personal space (spec-8b-ajustes §9.3). The space is a
 * project row the backend keeps out of `GET /projects`; the interface shows
 * it only as «Manager» (`#/manager`, ux-manager §11.1), never as a project.
 *
 * A leaf (no app imports), like projectDirectory.ts and router.ts, which
 * both read it. Written by every read of `GET /api/acp/agents`
 * (acpRegistry.ts): the agent with `profile: "manager"` is the Manager and
 * its `projectId` is the space's id.
 */

export interface ManagerRef {
	name: string;
	sessionId: string;
	spaceId: string;
}

/** What the interface calls it, in every place a project's name would go. */
export const MANAGER_LABEL = "Manager";

let manager: ManagerRef | null = null;
let known = false;

/** From a read of the agents: the Manager, or null when the person has none. True when it changed. */
export function setManager(m: ManagerRef | null): boolean {
	const before = JSON.stringify(manager);
	manager = m ? { name: m.name, sessionId: m.sessionId, spaceId: m.spaceId } : null;
	const changed = !known || before !== JSON.stringify(manager);
	known = true;
	return changed;
}

export function managerRef(): ManagerRef | null {
	return manager;
}

/** The agents were read at least once: before that, «no Manager» is unknown. */
export function managerKnown(): boolean {
	return known;
}

export function isPersonalSpace(projectId: string | null | undefined): boolean {
	return manager !== null && projectId === manager.spaceId;
}

export function isManagerAgent(name: string | null | undefined): boolean {
	return manager !== null && name === manager.name;
}

export function isManagerSession(sessionId: string | null | undefined): boolean {
	return manager !== null && sessionId === manager.sessionId;
}

/** Logout: nothing of the previous account's Manager stays. */
export function resetManager(): void {
	manager = null;
	known = false;
}
