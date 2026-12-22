/**
 * acp/budgets.ts — the 80 % notice of a budget and what a budget was spent on
 * (Etapa 7, I-14: docs/design/etapa-7/ux-e7-especificacion.md §4.1).
 *
 * The threshold lives here and only here: the backend sends `warn` already
 * computed, and no screen works out its own 80 %.
 */

import { dbQuery } from "../db.js";

/**
 * The spec's `BUDGET_WARN_RATIO = 0.8`, as a whole percentage so SQL and JS
 * compare integers: `used ≥ ceil(0.8 × limit)` is `used × 100 ≥ limit × 80`
 * for whole numbers, with no floating point between the two.
 */
export const BUDGET_WARN_PERCENT = 80;

/** In notice: at or past 80 % of the limit, and not spent yet (spent is the other signal). */
export function budgetWarn(used: number, limit: number): boolean {
	return used < limit && used * 100 >= limit * BUDGET_WARN_PERCENT;
}

/** `budgetWarn` in SQL, over two expressions of the same row (each parenthesised: a sum is one). */
export function budgetWarnSql(used: string, limit: string): string {
	return `((${used}) < (${limit}) AND (${used}) * 100 >= (${limit}) * ${BUDGET_WARN_PERCENT})`;
}

/**
 * The crossing of a root's 80 %, after a request that counted against it
 * (`trg_task_request_counted`): it marks the root as told for its current
 * limit and returns it, or nothing. One statement, so of several requests
 * crossing at once exactly one gets the row; persisted, so a restart tells
 * nothing twice; per limit, so a refunded cancel (240 → 239) crossing again
 * with the same limit is no new crossing, and a raised limit is.
 * `?3` = ACP_GOAL_BUDGET, the limit of a root without its own.
 */
export const WARN_CROSSED_SQL = `UPDATE tasks SET budget_warned_limit = COALESCE(budget_limit, ?3)
	WHERE owner_user_id = ?1
		AND id = (SELECT COALESCE(t.root_id, t.id) FROM tasks t WHERE t.id = ?2 AND t.owner_user_id = ?1)
		AND ${budgetWarnSql("budget_used", "COALESCE(budget_limit, ?3)")}
		AND budget_warned_limit IS NOT COALESCE(budget_limit, ?3)
	RETURNING *`;

/** What a budget was spent on (§4.1 «Desglose del gasto»). */
export interface Spend {
	work: number;
	coordination: number;
	waits: number;
	other: number;
	/** Only on a root: the three tasks of its subtree that spent the most. */
	top?: Array<{ id: number; title: string; used: number }>;
}

/**
 * The spend of a root (`scope: "goal"`, its whole subtree, against its
 * `budget_used`) or of a task (`"task"`, its own, against `requests_used`).
 *
 * Each row `trg_task_request_counted` counts goes to one category, in this
 * order — the same as `budget.cjs` of 7A·9: a wait's delivery or a
 * continuation (`wait_id`), then a notice, then any other agent request.
 * A request cancelled before any attempt is left out: since v58 its budget
 * is given back, so it is not in `used` either — and one from before v58,
 * still counted, falls in `other` with what was deleted or drifted
 * (`other = used − the three`, never below 0; the comparison of baseline.ts).
 */
export async function spendOf(
	ownerUserId: string,
	task: { id: number; parent_id: number | null; budget_used: number; requests_used: number },
): Promise<Spend> {
	const root = task.parent_id === null;
	// The subtree by `idx_tasks_parent`, each task's rows by `idx_agent_messages_task`.
	const r = await dbQuery<{ waits: number; coordination: number; work: number }>(
		`WITH RECURSIVE sub(id) AS (SELECT ?2 UNION ALL
			SELECT c.id FROM sub CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = sub.id AND ?3 = 1)
		 SELECT COALESCE(SUM(m.wait_id IS NOT NULL), 0) AS waits,
			COALESCE(SUM(m.wait_id IS NULL AND m.notice = 1), 0) AS coordination,
			COALESCE(SUM(m.wait_id IS NULL AND m.notice = 0), 0) AS work
		 FROM sub CROSS JOIN agent_messages m ON m.owner_user_id = ?1 AND m.task_id = sub.id
		 WHERE m.kind = 'request' AND (m.from_id NOT IN ('owner', 'system') OR m.wait_id IS NOT NULL)
			AND NOT (m.cancelled_at IS NOT NULL AND m.attempts = 0)`,
		[ownerUserId, task.id, root ? 1 : 0],
	);
	const x = r.results[0];
	const work = Number(x?.work ?? 0);
	const coordination = Number(x?.coordination ?? 0);
	const waits = Number(x?.waits ?? 0);
	const used = root ? task.budget_used : task.requests_used;
	const out: Spend = {
		work,
		coordination,
		waits,
		other: Math.max(0, used - (work + coordination + waits)),
	};
	if (root) {
		const top = await dbQuery<{ id: number; title: string; used: number }>(
			`WITH RECURSIVE sub(id) AS (SELECT ?2 UNION ALL
				SELECT c.id FROM sub CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = sub.id)
			 SELECT t.id, t.title, t.requests_used AS used FROM sub CROSS JOIN tasks t ON t.id = sub.id
			 WHERE t.owner_user_id = ?1 AND t.requests_used > 0
			 ORDER BY t.requests_used DESC, t.id LIMIT 3`,
			[ownerUserId, task.id],
		);
		out.top = top.results.map((t) => ({ id: t.id, title: t.title, used: Number(t.used) }));
	}
	return out;
}
