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

/**
 * How the person named it and its colour (8B.1-a, `manager_profile`): read
 * with the agents (acpStatusFeed.ts). The defaults are the backend's, so a
 * person who never saved a profile sees «Manager» in the rose it always had.
 */
export interface ManagerIdentity {
	displayName: string;
	hue: number;
}
export const DEFAULT_MANAGER_NAME = "Manager";
/** `agentHue("manager")` before 8B.1-a (the backend's DEFAULT_MANAGER_HUE). */
export const DEFAULT_MANAGER_HUE = 341;
const DEFAULT_IDENTITY: ManagerIdentity = {
	displayName: DEFAULT_MANAGER_NAME,
	hue: DEFAULT_MANAGER_HUE,
};

let manager: ManagerRef | null = null;
let identity: ManagerIdentity = DEFAULT_IDENTITY;
/**
 * Whether the backend has the profile (8B.1-a): Pages publishes this
 * frontend before the backend's deploy, and a backend of 8B answers 404 to
 * `/manager/profile`. False: «Manager» in its colour of today, no Perfil, no
 * name saved at the create — and never asked again on this page. Null: not
 * known yet.
 */
let profileSupported: boolean | null = null;
let known = false;
/** What `setManager` last reported: a new name or colour counts as a change too. */
let reported = "";

/** From a read of the agents: the Manager, or null when the person has none. True when it changed. */
export function setManager(m: ManagerRef | null): boolean {
	manager = m ? { name: m.name, sessionId: m.sessionId, spaceId: m.spaceId } : null;
	const now = JSON.stringify([manager, identity]);
	const changed = !known || reported !== now;
	reported = now;
	known = true;
	return changed;
}

/**
 * From a read of the profile. The screens hear it with the next
 * `setManager` (the agents' read it travels with), never on its own.
 */
export function setManagerIdentity(i: ManagerIdentity): void {
	identity = { displayName: i.displayName, hue: i.hue };
}

export function setManagerProfileSupported(on: boolean): void {
	profileSupported = on;
}

export function managerProfileSupported(): boolean | null {
	return profileSupported;
}

/** What the interface calls it, in every place a project's name would go: the name the person gave it. */
export function managerLabel(): string {
	return identity.displayName;
}

export function managerHue(): number {
	return identity.hue;
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * The avatar's letter: the first grapheme that is a letter or a digit, in
 * upper case («Ñandú» → «Ñ», «#2 Ada» → «2»); with none, the first grapheme.
 * By grapheme, not by code unit: an accent written apart or an emoji is one
 * piece, never half of one (ux-8b1a-detalle §2).
 */
export function nameInitial(name: string): string {
	const parts = [...new Intl.Segmenter("es", { granularity: "grapheme" }).segment(name.trim())].map(
		(g) => g.segment,
	);
	const first = parts.find((g) => LETTER_OR_DIGIT.test(g)) ?? parts[0] ?? "";
	return first.toLocaleUpperCase("es");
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
	identity = DEFAULT_IDENTITY;
	profileSupported = null;
	known = false;
	reported = "";
}
