/**
 * continuationModel.ts — what the interface says about continuity (6B; #526,
 * ux-detalle §4). Pure: every word is built from the STRUCTURED fields the
 * backend gives (a continuation wait's `result`, a message's `wait_json`, the
 * automation page's `continuation`), never from a message's text (§4.1).
 */

import type { AutomationMode, ContinuationInfo, ExternalWait } from "./api.js";

/** A continuation as the backend stores it (`outcome_json`) and the message carries it (`wait_json`). */
export interface Continuation {
	event: "E1" | "E2" | "E3" | "E4";
	reasonCode: string;
	ref: string | null;
	actor: string | null;
	taskId: number;
	version: number | null;
	destination: "work" | "task-topic" | null;
	title: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The continuation of a wait (its `result`) or a delivered message (`wait_json`); null if it is not one. */
export function continuationOf(v: unknown): Continuation | null {
	const o = v as Record<string, unknown> | null;
	if (!o || typeof o !== "object") return null;
	const event = o.event;
	const taskId = Number(o.taskId);
	if (!(event === "E1" || event === "E2" || event === "E3" || event === "E4")) return null;
	if (!Number.isSafeInteger(taskId) || taskId <= 0) return null;
	const version = Number(o.version);
	const dest = o.destination;
	return {
		event,
		reasonCode: str(o.reasonCode) ?? "",
		ref: str(o.ref),
		actor: str(o.actor),
		taskId,
		version: Number.isSafeInteger(version) ? version : null,
		destination: dest === "work" || dest === "task-topic" ? dest : null,
		title: str(o.title),
	};
}

/** The continuation of a wait row of kind `continuation`, from its result. */
export function waitContinuation(w: Pick<ExternalWait, "kind" | "result">): Continuation | null {
	return w.kind === "continuation" ? continuationOf(w.result) : null;
}

/**
 * Why it went on (ux-detalle §4.1, line 2), WITHOUT «porque»: «se cerró #21»,
 * «pasó a revisión (versión 3)». An actor `owner` is the person («se la asignaste»).
 */
export function continuationWhy(c: Continuation): string {
	switch (c.reasonCode) {
		case "scope-approved":
			return c.ref ? `aprobaste el alcance de #${c.ref}` : "aprobaste el alcance";
		case "assigned":
			return c.actor && c.actor !== "owner" ? `@${c.actor} se la asignó` : "se la asignaste";
		case "created":
			return "se creó asignada";
		case "reopened":
			return "volvió a estar abierta";
		case "unblocked":
			return "se desbloqueó";
		case "budget":
			return "se le amplió el presupuesto";
		case "next":
			return "terminó lo anterior y es su próxima tarea lista";
		case "review":
			return c.version !== null ? `pasó a revisión (versión ${c.version})` : "pasó a revisión";
		case "restart":
			return "el servidor volvió a arrancar";
		default:
			return "cambió su estado";
	}
}

/** What it asks: «seguir con #22 «Optimizar CI»» or, for a review (E3), «revisar #22 «…»». */
export function continuationWhat(c: Continuation): string {
	const title = c.title ? ` «${c.title}»` : "";
	return `${c.event === "E3" ? "revisar" : "seguir con"} #${c.taskId}${title}`;
}

/** The note's line 1 (§4.1): «Shared Terminal · @dev sigue con #22», «… @qa revisa #22». */
export function continuationHead(c: Continuation, agent: string): string {
	return `Shared Terminal · @${agent} ${c.event === "E3" ? "revisa" : "sigue con"} #${c.taskId}`;
}

/** The note's line 2 (§4.1): «porque se cerró #21», plus the destination when there is no work. */
export function continuationLine(c: Continuation): string {
	const noWork =
		c.destination === "task-topic" && c.event !== "E3"
			? " · sin trabajo enlazado: lo crea y sigue ahí"
			: "";
	return `porque ${continuationWhy(c)}${noWork}`;
}

/** What became of it, for the record's row (§4.4) and its tone. */
export function continuationResult(
	w: Pick<ExternalWait, "delivery" | "heldReason" | "deliveryNote">,
): { text: string; tone: "ok" | "warn" | "off" | "muted" } {
	switch (w.delivery) {
		case "delivered":
			return { text: "entregada", tone: "ok" };
		case "held":
			return {
				text:
					w.heldReason === "agent-daily-cap"
						? "retenida: tope de 24\u00a0h"
						: w.heldReason === "loop"
							? "retenida: sin avances"
							: w.heldReason === "task-budget" || w.heldReason === "goal-budget"
								? "retenida: sin presupuesto"
								: "retenida",
				tone: "warn",
			};
		case "stopped":
			return { text: "no se entregó: se detuvo todo en el servidor", tone: "muted" };
		case "suppressed":
			// Observing: «continuidad observando: se habría entregado a @x».
			if (w.deliveryNote?.startsWith("continuidad observando"))
				// The record's other «se habría entregado» uses the hollow dot: the same fact, the same sign.
				return { text: "se habría entregado (observando)", tone: "off" };
			// The backend's note already says why («no se entregó: la tarea no está bajo…»).
			return { text: w.deliveryNote ?? "no se entregó", tone: "muted" };
		default:
			return { text: "por entregar", tone: "muted" };
	}
}

/** The «why» line under the chosen mode, when the automation or the stop limit it (§4.4). */
export function continuationLimit(c: Pick<ContinuationInfo, "limitedBy">): string | null {
	switch (c.limitedBy) {
		case "automation-observe":
			return "Ahora solo observa: la Automatización está en Observando.";
		case "automation-off":
			return "Ahora no pide nada: la Automatización está apagada.";
		case "stopped":
			return "Ahora no pide nada: se detuvo todo en el servidor.";
		default:
			return null;
	}
}

/**
 * «Últimas 24 h: @dev 12 de 20 · @qa 20 de 20 (tope)» — the backend counts a
 * moving window, so the line says so (correction over ux-detalle's «Hoy»). null: none.
 */
export function continuationUsage(
	c: Pick<ContinuationInfo, "today" | "dailyCap" | "windowHours">,
): string | null {
	const used = c.today.filter((u) => u.used > 0);
	if (!used.length) return null;
	const parts = used.map(
		(u) => `@${u.agent} ${u.used} de ${c.dailyCap}${u.used >= c.dailyCap ? " (tope)" : ""}`,
	);
	return `Últimas ${c.windowHours}\u00a0h: ${parts.join(" · ")}`;
}

/** The mode's word, as the toast says it. */
export function modeWord(m: AutomationMode): string {
	return m === "off" ? "apagada" : m === "observe" ? "observando" : "activa";
}

/** A delivered continuation of a `system` message (its `wait_json`), or null. */
export function deliveredContinuation(m: {
	from_id: string;
	wait_json?: string | null;
}): Continuation | null {
	if (m.from_id !== "system" || !m.wait_json) return null;
	try {
		const o = JSON.parse(m.wait_json) as { kind?: unknown };
		return o?.kind === "continuation" ? continuationOf(o) : null;
	} catch {
		return null;
	}
}

// ── Equipo and «Ahora» (§4.2, §4.3) ─────────────────────────────────────────

/** «1 tarea lista», «3 tareas listas»; null when none (§4.2: a suffix of «disponible»). */
export function readyText(n: number | undefined): string | null {
	if (!n || n <= 0) return null;
	return n === 1 ? "1 tarea lista" : `${n} tareas listas`;
}

/** A held continuation's short why, the record's words (§4.3 b, adenda of @designer). */
export function heldShort(heldReason: string | null | undefined): string | null {
	switch (heldReason) {
		case "loop":
			return "sin avances";
		case "agent-daily-cap":
			return "tope de 24 h";
		case "task-budget":
		case "goal-budget":
			return "sin presupuesto";
		default:
			return null;
	}
}

/** What a run started by a continuation adds to its line in «Ahora» (§4.3 a). */
export function startedByText(
	s:
		| { kind: "continuation"; event: string | null; reasonCode: string | null; ref: string | null }
		| { kind: "request"; from: string }
		| undefined,
): string | null {
	if (s?.kind !== "continuation") return null;
	const c = continuationOf({ ...s, taskId: 1 });
	return c ? `siguió solo: ${continuationWhy(c)}` : null;
}

/**
 * «Ahora» when nothing runs (§4.3 b): the line of the backend's reason code —
 * the same rule the delivery uses. `pendientes`: the line ends in «Pendientes ›».
 * null: the code has no line of its own (a container, not open, in progress).
 */
export function nowReasonText(
	c: { reason: string; detail: number | null; heldReason?: string | null },
	ctx: {
		assignee: string | null;
		titleOf: (taskId: number) => string | null;
		waitText: string | null;
	},
): { text: string; pendientes: boolean } | null {
	const who = ctx.assignee ? `@${ctx.assignee}` : "el responsable";
	const t = (text: string) => ({ text, pendientes: false });
	switch (c.reason) {
		case "no-scope": {
			const root = c.detail !== null ? ctx.titleOf(c.detail) : null;
			return t(
				root
					? `No sigue sola: falta que apruebes el alcance de «${root}».`
					: "No sigue sola: falta que apruebes su alcance.",
			);
		}
		case "no-assignee":
			return t("No sigue sola: no tiene responsable.");
		case "blocked":
			return t("No sigue sola mientras esté bloqueada.");
		case "dependency":
			return t(
				c.detail !== null
					? `No sigue sola: espera a #${c.detail}.`
					: "No sigue sola: espera a otra tarea.",
			);
		case "budget":
			return t("No sigue sola: no tiene presupuesto.");
		case "question":
			return t("No sigue sola mientras espere tu respuesta.");
		case "external-wait":
			return t(`No sigue sola mientras espere ${ctx.waitText ?? "algo externo"}.`);
		case "interrupted":
			return t("No sigue sola hasta que revises la ejecución interrumpida.");
		case "held": {
			const why = heldShort(c.heldReason);
			return {
				text: `No sigue sola hasta que des por vista su continuación retenida${why ? ` (${why})` : ""}`,
				pendientes: true,
			};
		}
		case "assignee-busy":
			return t(`${who} la retoma cuando termine lo que tiene en curso.`);
		case "off":
			return t(
				`Nadie está trabajando en ella. La continuidad está apagada en este proyecto: ${who} la empieza cuando se lo pidan.`,
			);
		case "observe":
			return t(
				`Nadie está trabajando en ella. La continuidad está observando: registra que se la habría pedido a ${who}, sin pedírsela.`,
			);
		case "ready":
			return t(`Shared Terminal está por pedírsela a ${who}.`);
		default:
			return null;
	}
}
