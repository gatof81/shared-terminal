// budgetModel.ts — the one place of a budget's words and of the «Ampliar»
// dialog's steps (I-14, ux-e7-especificacion §4.2). The 80 % itself is the
// backend's (`warn`): this module only labels it, and no screen computes its
// own version of either.

import type { AcpTask, TaskBudget } from "./api.js";
import type { Board } from "./taskModel.js";

/** What one raise may add (the backend's `bad-add` bounds). */
export const ADD_MIN = 1;
export const ADD_MAX = 10_000;

/** «80 %»: the label of a percentage the backend already decided is worth saying. */
export function percentText(used: number, limit: number): string {
	return `${limit > 0 ? Math.floor((used * 100) / limit) : 100} %`;
}

/** The state a budget is in, said in words as well as by tone (COL-3). */
export function budgetTone(b: TaskBudget | null | undefined): "spent" | "warn" | null {
	if (!b || b.limit === null) return null;
	if (b.exhausted) return "spent";
	return b.warn ? "warn" : null;
}

export interface Step {
	key: "half" | "double";
	add: number;
	/** «+75 (+50 %)», «+150 (×2)». */
	label: string;
}

/** +50 % (`ceil(limit / 2)`) and ×2 (the limit); none when the limit is not known or adds nothing. */
export function budgetSteps(limit: number | null): Step[] {
	if (limit === null || limit < 1) return [];
	const half = Math.min(ADD_MAX, Math.ceil(limit / 2));
	const double = Math.min(ADD_MAX, limit);
	const out: Step[] = [];
	if (half < double) out.push({ key: "half", add: half, label: `+${half} (+50 %)` });
	out.push({ key: "double", add: double, label: `+${double} (×2)` });
	return out;
}

/** «Otro…»: a whole number between ADD_MIN and ADD_MAX, else null. */
export function parseAdd(text: string): number | null {
	const t = text.trim();
	if (!/^\d+$/.test(t)) return null;
	const n = Number(t);
	return n >= ADD_MIN && n <= ADD_MAX ? n : null;
}

/** Another spent cap tied to the one being raised (§4.2 point 5), with its ×2. */
export interface LinkedCap {
	task: AcpTask;
	scope: "goal" | "task";
	used: number;
	limit: number;
	add: number;
}

/**
 * What else is spent in the same decision: from a root, every open task of
 * its subtree (itself included) whose own cap is spent; from a task, its root
 * when the root's budget is. Read from the board as far as it is known.
 */
export function linkedCaps(t: AcpTask, scope: "goal" | "task", b: Board): LinkedCap[] {
	const cap = (task: AcpTask, s: "goal" | "task", x: TaskBudget): LinkedCap => ({
		task,
		scope: s,
		used: x.used,
		limit: x.limit as number,
		add: Math.min(ADD_MAX, Math.max(ADD_MIN, x.limit as number)),
	});
	if (scope === "task") {
		const root = t.parentId === null ? t : b.tasks.get(t.rootId);
		return root?.budget?.exhausted && root.budget.limit !== null && root.status !== "done"
			? [cap(root, "goal", root.budget)]
			: [];
	}
	return [...b.tasks.values()]
		.filter(
			(x) =>
				x.rootId === t.id &&
				x.status !== "done" &&
				x.taskBudget?.exhausted === true &&
				x.taskBudget.limit !== null,
		)
		.sort((x, y) => x.id - y.id)
		.map((x) => cap(x, "task", x.taskBudget as TaskBudget));
}
