// askManager.ts — «Preguntarle a Ada sobre esto» (8B.1-b §4, ux-8b1b-detalle
// §8): the item of a task's, a topic's and a PR's ⋯ that opens the Manager's
// draft with a question written and unsent. Nothing new is allowed by it:
// the field says what the person already sees, and the Manager answers with
// its usual reads, which the backend limits to the projects marked for it.
// The draft itself is acpConversation's (openManagerDraft), which hands it
// over here at load: this module stays a leaf, so the topic's menu there and
// the task's (taskActions, which acpConversation reaches through acpInbox)
// use it without an import cycle.

import type { MenuItem } from "./components/actionMenu.js";
import { managerInfo, readManagerInfo } from "./managerTopic.js";
import { isPersonalSpace, managerLabel, managerRef } from "./personalSpace.js";

export const ASK_MANAGER = "ask-manager";

// What it reads is read once the Manager is known (or renamed), wherever the
// page is: a board opened straight from its address must already know on its
// first ⋯. A failed read is tried again with the next change of the agents;
// its own pages read it again on their own.
if (typeof window !== "undefined")
	window.addEventListener("st:acp-agents", () => {
		if (managerRef() && !managerInfo()) void readManagerInfo();
	});

/**
 * When the elements of project `projectId` may be asked about — there is a
 * Manager, what it reads is known and this project is among it: the
 * project's name and the Manager's space (where its draft opens). Null
 * otherwise; the item is then not drawn (never drawn disabled).
 */
export function askableProject(projectId: string): { project: string; space: string } | null {
	const m = managerRef();
	if (!m || isPersonalSpace(projectId)) return null;
	// Pure: it runs on every paint of a task's detail, so a read from here
	// would loop on a failing one (its answer repaints the detail).
	const info = managerInfo();
	if (!info) return null;
	const project = info.projects.find((p) => p.projectId === projectId)?.name;
	return project ? { project, space: m.spaceId } : null;
}

/** The menu item (its own group, as a menu's last one). */
export function askManagerItem(): MenuItem {
	const name = managerLabel();
	return {
		id: ASK_MANAGER,
		label: `Preguntarle a ${name} sobre esto`,
		hint: `Escribe la pregunta en una conversación nueva con ${name}; no se envía sola.`,
		sepBefore: true,
	};
}

let openDraft: ((space: string, text: string) => void) | null = null;

/** acpConversation's, once loaded. */
export function setDraftOpener(fn: (space: string, text: string) => void): void {
	openDraft = fn;
}

/** The draft of space `space` with `text` written in it, unsent (never in the address). */
export function askManager(space: string, text: string): void {
	openDraft?.(space, text);
}

export const askTaskText = (id: number, title: string) => `¿Qué pasa con #${id} «${title}»?`;
export const askTopicText = (title: string, project: string) =>
	`¿Qué pasa con el tema «${title}» de ${project}?`;
/** `pr`: «PR #12» (taskParts.prLabel). */
export const askPrText = (pr: string, project: string) => `¿Cómo viene el ${pr} de ${project}?`;
