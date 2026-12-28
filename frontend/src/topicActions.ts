// topicActions.ts — what is done to ONE topic from anywhere it shows (its
// header's ⋯, a row of Pendientes' Actividad, «Ordenar conversaciones»):
// archive, silence, and the words for why the server left a topic as it was
// (#893 R-B: `{done, skipped: [{id, reasons, taskIds?}]}` of a batch, and the
// single route's 409 `in-use {reasons, taskIds?}`).
//
// A refusal is never a toast: the person has to read it and act on it, so
// archiving a topic in use answers with an alertDialog whose lines each lead
// where to act (the same shape «Eliminar definitivamente» uses).

import { refreshInbox } from "./acpInboxStore.js";
import {
	type AcpConversation,
	acpArchiveConversation,
	acpMute,
	acpPin,
	type BatchSkip,
	type SkipReason,
} from "./api.js";
import { type AlertLine, alertDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { openInbox } from "./inboxOpen.js";
import { dropConversation, patchConversation } from "./projectRail.js";
import { navigateProject } from "./router.js";
import { linkSpec, primaryReason, reasonsText, reasonText } from "./topicReasons.js";

/** The topic as an action needs it. */
export type TopicRef = Pick<AcpConversation, "id" | "title" | "projectId">;

export interface ReasonLink {
	label: string;
	run: () => void;
}

/** Where a reason is acted on: its task, Pendientes, or the topic. */
export function linkFor(
	t: Pick<TopicRef, "id" | "projectId">,
	r: SkipReason,
	taskIds?: readonly number[],
): ReasonLink | null {
	const spec = linkSpec(r, taskIds);
	if (!spec) return null;
	const to = spec.to;
	return {
		label: spec.label,
		run: () => {
			if (to === "inbox") openInbox();
			else if (to === "topic")
				navigateProject({ projectId: t.projectId, page: "conversation", conversationId: t.id });
			else if (to === "board") navigateProject({ projectId: t.projectId, page: "tasks" });
			else navigateProject({ projectId: t.projectId, page: "tasks", taskId: to.task });
		},
	};
}

/** One topic's line of a batch's result: its reasons and ONE way to act (the most pressing). */
export function skipLine(t: TopicRef, s: Omit<BatchSkip, "id">): AlertLine {
	const first = primaryReason(s.reasons);
	const link = first ? linkFor(t, first, s.taskIds) : null;
	return {
		text: `${t.title}: ${reasonsText(s.reasons, s.taskIds)}`,
		...(link
			? { link: { ...link, ariaLabel: `${link.label.replace(" ›", "")}: «${t.title}»` } }
			: {}),
	};
}

/** The 409 `in-use` of one topic: a line per reason, each with where to act. */
export function inUseLines(
	t: TopicRef,
	body: { reasons?: string[]; taskIds?: number[] },
): AlertLine[] {
	return ((body.reasons ?? []) as SkipReason[]).map((r) => {
		const link = linkFor(t, r, body.taskIds);
		return { text: reasonText(r, body.taskIds?.length ?? 1), ...(link ? { link } : {}) };
	});
}

/** «Todavía no se puede archivar / eliminar»: the topic's reasons, readable, with their links. */
export function inUseDialog(
	verb: "archivar" | "eliminar",
	t: TopicRef,
	body: { reasons?: string[]; taskIds?: number[] },
): Promise<void> {
	return alertDialog({
		title: `Todavía no se puede ${verb}`,
		message: `«${t.title}» tiene cosas en curso:`,
		lines: inUseLines(t, body),
		after: "Cuando terminen, volvé a intentarlo.",
		okLabel: "Entendido",
	});
}

/**
 * Archives ONE topic (the route retries a `retry` once itself). In use: the
 * dialog with its reasons; gone: a toast and the row leaves. True when archived.
 */
export async function archiveTopic(t: TopicRef): Promise<boolean> {
	try {
		const row = await acpArchiveConversation(t.id);
		patchConversation(row);
		showToast("Conversación archivada");
		refreshInbox();
		return true;
	} catch (err) {
		const e = err as {
			status?: number;
			code?: string;
			body?: { reasons?: string[]; taskIds?: number[] };
		};
		if (e.code === "in-use") await inUseDialog("archivar", t, e.body ?? {});
		else if (e.status === 404) {
			dropConversation(t.id);
			showToast("Ese tema ya no existe", true);
			refreshInbox();
		} else
			showToast(
				e.status === undefined
					? "No se pudo conectar. Volvé a intentar."
					: `No se pudo archivar (${e.code ?? e.status}).`,
				true,
			);
		return false;
	}
}

export const MUTED_TOAST =
	"Tema silenciado: sus resultados no aparecen en Actividad. Dentro del tema vas a seguir viendo lo nuevo. Las preguntas y las interrupciones se muestran y avisan siempre.";

/** Silence (or not) ONE topic. True when the server took it. */
export async function muteTopic(t: TopicRef, muted: boolean): Promise<boolean> {
	try {
		const row = await acpMute(t.id, muted);
		patchConversation(row);
		showToast(muted ? MUTED_TOAST : `«${t.title}» ya no está silenciado`);
		refreshInbox(0);
		return true;
	} catch (err) {
		const e = err as { status?: number; code?: string };
		if (e.status === 404) {
			dropConversation(t.id);
			showToast("Ese tema ya no existe", true);
		} else
			showToast(
				e.status === undefined
					? "No se pudo conectar. Volvé a intentar."
					: `No se pudo ${muted ? "silenciar" : "dejar de silenciar"} (${e.code ?? e.status}).`,
				true,
			);
		return false;
	}
}

/**
 * Pin (or unpin) ONE topic (#147): first in the rail, in the order pinned.
 * True when the server took it. An archived topic cannot be pinned.
 */
export async function pinTopic(t: TopicRef, pinned: boolean): Promise<boolean> {
	try {
		patchConversation(await acpPin(t.id, pinned));
		return true;
	} catch (err) {
		const e = err as { status?: number; code?: string };
		if (e.status === 404) {
			dropConversation(t.id);
			showToast("Ese tema ya no existe", true);
		} else
			showToast(
				e.code === "conversation-archived"
					? "Un tema archivado no se fija."
					: e.status === undefined
						? "No se pudo conectar. Volvé a intentar."
						: `No se pudo ${pinned ? "fijar" : "desfijar"} (${e.code ?? e.status}).`,
				true,
			);
		return false;
	}
}
