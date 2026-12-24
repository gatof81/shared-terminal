// goalBalance.ts — a goal's Balance (I-16, ux-e7-especificacion §5.1): how
// long it has been open, the tokens its subtree's adapters reported and its
// bugs split into corrections and findings; and a goal's line in Resumen.
// Text only: no chart, no cost.

import type { AcpGoal, AcpTask, TaskTokens } from "./api.js";
import { percentText } from "./budgetModel.js";
import { duration, tokens } from "./metricsModel.js";

export interface BugCount {
	fixes: number;
	findings: number;
	/** The tree came cut: the counts are a floor («al menos»). */
	truncated: boolean;
}

/**
 * Convention O6 (7A·5): a bug is a CORRECTION when whoever opened it reviews
 * the task it hangs from — the person when no one does — or controls it: the
 * root's coordinator, or the assignee of an epic or story that contains it,
 * as the tree stands now. The board does not let a reviewer who does not
 * coordinate open a bug under the task it reviews; whoever controls it does
 * (bug #1097), so leaving them out would say «0 corrections» after several
 * rounds. The other side, accepted: a bug the coordinator opens on its own
 * counts as a correction too. Any other bug of the subtree is a FINDING.
 */
export function bugCount(tasks: readonly AcpTask[], truncated: boolean): BugCount {
	const byId = new Map(tasks.map((t) => [t.id, t]));
	let fixes = 0;
	let findings = 0;
	for (const b of tasks) {
		if (b.type !== "bug") continue;
		const parent = b.parentId === null ? undefined : byId.get(b.parentId);
		if (parent && fixedBy(parent, b.createdBy, byId)) fixes++;
		else findings++;
	}
	return { fixes, findings, truncated };
}

function fixedBy(task: AcpTask, by: string, byId: ReadonlyMap<number, AcpTask>): boolean {
	if ((task.reviewer ?? "owner") === by) return true;
	const root = byId.get(task.rootId);
	if (root?.coordinator === by) return true;
	for (
		let a: AcpTask | undefined = task;
		a;
		a = a.parentId === null ? undefined : byId.get(a.parentId)
	)
		if ((a.type === "epic" || a.type === "story") && a.assignee === by) return true;
	return false;
}

/** A number never parts from its word at a line break (U+00A0), as in Métricas. */
const plural = (n: number, one: string, many: string) => `${n}\u00a0${n === 1 ? one : many}`;

/** «Abierta hace 4 d 1 h» / «Se cerró en 6 d 3 h». */
export function openedText(t: Pick<AcpTask, "createdAt" | "doneAt">, now: number): string {
	const from = Date.parse(t.createdAt);
	if (t.doneAt) return `Se cerró en ${duration(Math.max(0, Date.parse(t.doneAt) - from))}`;
	return `Abierta hace ${duration(Math.max(0, now - from))}`;
}

/** «2,8 M tokens de salida en 358 mensajes» and, apart, «sin dato en 12». */
export function tokensText(t: TaskTokens | undefined): { main: string; missing: string | null } {
	const missing = t?.missing ? `sin dato en\u00a0${t.missing}` : null;
	if (!t || t.output === undefined) return { main: "Tokens de salida: sin dato", missing };
	return {
		main: `${tokens(t.output)} tokens de salida en ${plural(t.reported, "mensaje", "mensajes")}`,
		missing,
	};
}

/** «24 bugs: 8 correcciones · 16 hallazgos», «al menos …» when cut, «Sin bugs». */
export function bugsText(c: BugCount): string {
	const total = c.fixes + c.findings;
	if (total === 0) return c.truncated ? "Ningún bug en lo leído" : "Sin bugs";
	const head = `${c.truncated ? "Al menos " : ""}${plural(total, "bug", "bugs")}`;
	return `${head}: ${plural(c.fixes, "corrección", "correcciones")} · ${plural(c.findings, "hallazgo", "hallazgos")}`;
}

// ── A goal's line in Resumen (§5.2) ─────────────────────────────────────────

/** «12 de 30 hechas»; nothing for a goal with no tasks yet. */
export function goalProgressText(g: Pick<AcpGoal, "total" | "done">): string | null {
	return g.total > 0 ? `${g.done} de ${g.total} hechas` : null;
}

/**
 * «240 de 300 pedidos», with its word when it says something: «(80 %)» at or
 * past the notice, «(agotado)» spent — the state is never told by color alone.
 * The backend decides `warn` and `exhausted`; the percentage is only its label.
 */
export function goalBudgetText(b: AcpGoal["budget"]): { text: string; warn: boolean } {
	const base = `${b.used} de ${b.limit} pedidos`;
	if (b.exhausted) return { text: `${base} (agotado)`, warn: true };
	if (b.warn) return { text: `${base} (${percentText(b.used, b.limit)})`, warn: true };
	return { text: base, warn: false };
}
