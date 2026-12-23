// waitsModel.ts — the one meaning of «te esperan» (I-15, ux-e7-especificacion
// §3): what waits for the person is either a DECISION (an open question, a
// task in review with no reviewer, an interruption whose report is not
// finished, a spent budget) or something only TO SEE (a held or unreadable
// result, an interruption with its report finished). Nothing is in both; the
// agents' new results are in neither. The header's badge, Resumen, a
// project's pill, the rail's line under «Tablero» and «Te esperan» all count
// with this module, from Pendientes' copy (acpInboxStore) — only the scope
// changes: every project, or one.

import { reportState } from "./acpModel.js";
import type { AcpGoal, AcpInbox } from "./api.js";

export interface Waits {
	decisions: number;
	toSee: number;
}

/** An interrupted run is a decision until its report is finished (then it is only to see). */
export function interruptionDecides(box: AcpInbox | null, messageId: number): boolean {
	const report = box?.reports.find((r) => r.recovery_of === messageId);
	return reportState(report) !== "done";
}

/**
 * The inbox without its 80 % rows (`state: "warn"`, #964 A): until this app
 * has their row and tone (#964 B), every screen here reads a budget row as
 * spent — «sin presupuesto» and a decision. Applied once, where the store
 * reads /inbox, so Pendientes, the counters and Resumen agree.
 */
export function withoutBudgetWarnings(box: AcpInbox): AcpInbox {
	return { ...box, budgets: (box.budgets ?? []).filter((b) => b.state !== "warn") };
}

/**
 * What waits, over every project (`projectId` undefined) or one. Everywhere
 * the server's real totals say more than its pages list, what is not listed
 * counts as a decision: in doubt, the most urgent.
 */
export function inboxWaits(box: AcpInbox | null, projectId?: string): Waits {
	if (!box) return { decisions: 0, toSee: 0 };
	const all = projectId === undefined;
	const mine = (pid: string | null | undefined) => all || pid === projectId;
	const interrupted = box.action.interrupted.filter((m) => mine(m.project_id));
	const reported = interrupted.filter((m) => !interruptionDecides(box, m.id)).length;
	const questions = all
		? (box.totals?.questions ?? box.action.questions.length)
		: box.action.questions.filter((q) => mine(q.project_id)).length;
	// Past the page (INBOX_MAX) the server says only how many: decisions.
	const interruptions = all ? (box.totals?.interrupted ?? interrupted.length) : interrupted.length;
	const approvals = (box.tasksAwaiting ?? [])
		.filter((t) => mine(t.projectId))
		.reduce((n, t) => n + t.count, 0);
	const budgets = (box.budgets ?? []).filter((b) => mine(b.projectId)).length;
	const auto = box.automation;
	const held =
		(auto?.held ?? []).filter((w) => mine(w.projectId)).length +
		(auto?.unreadable ?? []).filter((u) => mine(u.projectId)).length;
	return {
		decisions: questions + interruptions - reported + approvals + budgets,
		toSee: held + reported,
	};
}

/**
 * The decisions of one goal's subtree (Resumen, I-16 §5.2), by the same rule:
 * an interruption is one until its report is finished.
 */
export function goalDecisions(g: AcpGoal, box: AcpInbox | null): number {
	const w = g.waits;
	const cut = w.interrupted.filter((id) => interruptionDecides(box, id)).length;
	return w.questions + w.approvals + w.budgets + cut;
}

/** «1 decisión» / «3 decisiones». */
export function decisionsText(n: number): string {
	return n === 1 ? "1 decisión" : `${n} decisiones`;
}

/** «5 para ver». */
export function toSeeText(n: number): string {
	return `${n} para ver`;
}

/** The badge's accessible name: it holds the number the badge shows (WCAG 2.5.3). */
export function badgeName(w: Waits): string {
	const parts = [
		w.decisions ? decisionsText(w.decisions) : "",
		w.toSee ? toSeeText(w.toSee) : "",
	].filter(Boolean);
	return parts.length ? `Pendientes: ${parts.join(" y ")}` : "Pendientes: nada pendiente";
}
