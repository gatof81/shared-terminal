// topicReasons.ts — the words for why the server left a topic as it was
// (#893 R-B: a batch's `skipped[].reasons`, a 409 `in-use`), and where each
// is acted on. A leaf (no DOM, no app state): topicActions.ts turns a link's
// target into a navigation.

import type { SkipReason } from "./api.js";

/** The most task ids a skipped topic carries (backend conversations.ts). */
const TASK_IDS_MAX = 5;

/** One reason, after «Título:». `n`: how many tasks, for `task-open`. */
export function reasonText(r: SkipReason, n = 1): string {
	switch (r) {
		case "message-active":
			return "tiene mensajes en cola o en curso";
		case "question-open":
			return "tiene una pregunta sin responder";
		case "work-open":
			return "tiene un trabajo sin limpiar";
		case "task-open":
			// The backend names at most TASK_IDS_MAX (5) of them (#924): 5 may be more.
			return n >= TASK_IDS_MAX
				? `tiene ${TASK_IDS_MAX} o más tareas sin terminar`
				: n > 1
					? `tiene ${n} tareas sin terminar`
					: "tiene una tarea sin terminar";
		case "wait-open":
			return "tiene una espera de GitHub sin cumplir";
		case "request-out":
			return "tiene un encargo del Manager sin terminar";
		case "not-archived":
			return "no está archivado: archivalo antes de eliminarlo";
		case "not-found":
			return "ya no existe (lo borraste en otro lado o se archivó su proyecto)";
		case "retry":
			return "cambió mientras se procesaba; se puede volver a intentar";
		case "not-uncertain":
			return "ya estaba revisada";
	}
}

/**
 * Several reasons of one topic, one sentence: «tiene un trabajo sin limpiar
 * y una tarea sin terminar» (each «tiene» said once).
 */
export function reasonsText(reasons: readonly SkipReason[], taskIds?: readonly number[]): string {
	const parts = reasons.map((r) => reasonText(r, taskIds?.length ?? 1));
	const has = parts.filter((p) => p.startsWith("tiene "));
	const rest = parts.filter((p) => !p.startsWith("tiene "));
	const said: string[] = [];
	if (has.length) {
		const tail = has.map((p, i) => (i === 0 ? p : p.slice("tiene ".length)));
		said.push(
			tail.length > 1 ? `${tail.slice(0, -1).join(", ")} y ${tail[tail.length - 1]}` : tail[0]!,
		);
	}
	return [...said, ...rest].join("; ");
}

/** Where a reason is acted on: the topic, Pendientes, a task, or the board. */
export type LinkTarget = "topic" | "inbox" | "board" | { task: number };

export function linkSpec(
	r: SkipReason,
	taskIds?: readonly number[],
): { label: string; to: LinkTarget } | null {
	switch (r) {
		case "message-active":
		case "work-open":
		case "wait-open":
			return { label: "Abrir tema ›", to: "topic" };
		case "question-open":
			return { label: "Responder ›", to: "inbox" };
		case "task-open":
			// One task: its detail. Several, or ids unknown (an older backend): the board.
			return taskIds?.length === 1
				? { label: "Ver tarea ›", to: { task: taskIds[0]! } }
				: { label: "Ver en el tablero ›", to: "board" };
		default:
			return null;
	}
}

/** The one way to act a topic's line offers: the most pressing of its reasons. */
export function primaryReason(reasons: readonly SkipReason[]): SkipReason | undefined {
	const order: SkipReason[] = [
		"question-open",
		"task-open",
		"message-active",
		"work-open",
		"wait-open",
	];
	return order.find((r) => reasons.includes(r));
}
