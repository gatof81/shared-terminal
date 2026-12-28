/**
 * acp/continuation.ts — continuity's protections and reading (6B, #520; spec
 * v2 §1.1, §1.2, §1.6; inv-continuidad §2.3, §6.3). Nothing here delivers:
 * it says whether a task is «actionable for @x» and why not, how many are, which
 * one comes next, and in what mode the project goes on by itself.
 *
 * ONE rule (`ACTIONABLE_SQL`), read by everything that needs it — the count of
 * ready tasks per agent (`/agents`), `st task next`, the reason in «Ahora» and,
 * with #521, the delivery itself — so the interface never says something the
 * backend does not do (ux-detalle R6, as waitReason.ts mirrors the claim).
 *
 * The project's mode is NOT part of «actionable» (adenda 1, §1.6: «N tareas
 * listas» informs most when continuity is off); it is applied on top, by
 * whoever delivers or explains.
 */

import { dbQuery } from "../db.js";
import { intFromEnv } from "../envInt.js";

export type ContinuationMode = "off" | "observe" | "active";
export const CONTINUATION_MODES: readonly ContinuationMode[] = ["off", "observe", "active"];

/** Continuations per agent and day (spec v2 §1.1): past it, held (#521). */
export function maxContinuationsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
	return intFromEnv(env, "ACP_MAX_CONTINUATIONS", 20, 0);
}

/**
 * Why continuity is effectively less than what the project chose: the lowest
 * of `continuation`, `automation` and the server-wide stop wins.
 */
type ContinuationLimit = "automation-off" | "automation-observe" | "stopped" | null;

export function effectiveContinuation(
	continuation: ContinuationMode,
	automation: ContinuationMode,
	stopped: boolean,
): { mode: ContinuationMode; effective: ContinuationMode; limitedBy: ContinuationLimit } {
	const rank = (m: ContinuationMode) => CONTINUATION_MODES.indexOf(m);
	if (stopped && continuation !== "off")
		return { mode: continuation, effective: "off", limitedBy: "stopped" };
	if (rank(automation) < rank(continuation))
		return {
			mode: continuation,
			effective: automation,
			limitedBy: automation === "off" ? "automation-off" : "automation-observe",
		};
	return { mode: continuation, effective: continuation, limitedBy: null };
}

/**
 * Why a task is not actionable for its assignee — the FIRST that applies, in
 * the order of spec v2 §1.2 and ux-detalle §4.3 — or null: actionable.
 * - `container`: an epic or a story is coordinated, not carried out.
 * - `not-open`: not todo/doing (review is the reviewer's turn; done is done).
 * - `no-scope`: no scope approved on its root nor on a story above it (a root
 *   itself never is: nothing above it approved it). `detail` = the root.
 * - `no-assignee`: none, or not an agent of the task's project.
 * - `blocked`, `dependency` (`detail` = the first open dep), `budget` (the
 *   task's or the root's).
 * - `question` (open, on a message of it), `external-wait` (open, of it),
 *   `interrupted` (an `uncertain` run of it not reviewed), `in-progress` (a
 *   message of it pending or running), `held` (a continuation of it held and
 *   not seen by the person yet, #521).
 */
export type NotActionable =
	| "container"
	| "not-open"
	| "no-scope"
	| "no-assignee"
	| "blocked"
	| "dependency"
	| "budget"
	| "question"
	| "external-wait"
	| "interrupted"
	| "in-progress"
	| "held";

interface Actionability {
	taskId: number;
	assignee: string | null;
	/** null = actionable. */
	reason: NotActionable | null;
	/** `no-scope`: the root's id; `dependency`: the open dep's id; else null. */
	detail: number | null;
	version: number;
	priority: "low" | "normal" | "high";
	projectId: string;
	title: string;
}

/**
 * The agent is busy for a continuation (#1515): a message of it pending or
 * running, or an interrupted run of it nobody reviewed — on ANY task, not
 * only this one (that per-task case is ACTIONABLE_SQL's `in-progress` /
 * `interrupted`). The engine (continuationEngine.ts IDLE), the delivery gate
 * (externalWaits.ts `busy`) and the board's `assignee-busy` (tasks.ts) all use
 * this one fragment: with a copy each, the board said «ready» for a task whose
 * agent had an unreviewed interrupted run, and the engine never wrote its
 * continuation. `owner` and `agent` are SQL expressions (a parameter or a
 * column). continuationEngine.sqlite.test.ts compares the board and the engine.
 */
// Two EXISTS, not one with an OR on state: each keeps the index's seek by state.
export const agentBusySql = (owner: string, agent: string) =>
	`(EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_inbox
		WHERE m.owner_user_id = ${owner} AND m.to_id = ${agent} AND m.state IN ('pending', 'running'))
	OR EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_inbox
		WHERE m.owner_user_id = ${owner} AND m.to_id = ${agent} AND m.state = 'uncertain' AND m.reviewed_at IS NULL))`;

/**
 * The rule, over the tasks of `cand(id)` (a CTE the caller writes, by index).
 * ?1 = owner, ?2 = ACP_TASK_BUDGET, ?3 = ACP_GOAL_BUDGET. Every test is by key or
 * by an index of the task: its (at most three) ancestors by primary key, their events by
 * idx_task_events_task, its links by the primary key, its messages by
 * idx_agent_messages_task_active / _unreviewed, its waits by
 * idx_external_waits_open_task, its questions by idx_agent_questions_message.
 */
export const ACTIONABLE_SQL = `
	SELECT t.id, t.assignee, t.version, t.priority, t.project_id, t.title, t.created_at,
		t.scoped, t.status, t.reviewer, t.conversation_id,
		CASE
			WHEN t.type NOT IN ('task', 'bug') THEN 'container'
			WHEN t.status NOT IN ('todo', 'doing') THEN 'not-open'
			WHEN NOT t.scoped THEN 'no-scope'
			WHEN t.assignee IS NULL OR NOT EXISTS (SELECT 1 FROM acp_agents g
				WHERE g.owner_user_id = ?1 AND g.name = t.assignee AND g.project_id = t.project_id) THEN 'no-assignee'
			WHEN t.blocked_reason IS NOT NULL THEN 'blocked'
			WHEN t.open_dep IS NOT NULL THEN 'dependency'
			WHEN t.requests_used >= COALESCE(t.requests_limit, ?2)
				OR (SELECT r.budget_used >= COALESCE(r.budget_limit, ?3) FROM tasks r WHERE r.id = COALESCE(t.root_id, t.id)) THEN 'budget'
			WHEN EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_task_active
				CROSS JOIN agent_questions q ON q.owner_user_id = ?1 AND q.message_id = m.id AND q.state = 'open'
				WHERE m.owner_user_id = ?1 AND m.task_id = t.id AND m.state IN ('pending', 'running')) THEN 'question'
			WHEN EXISTS (SELECT 1 FROM external_waits w INDEXED BY idx_external_waits_open_task
				WHERE w.owner_user_id = ?1 AND w.task_id = t.id AND w.state = 'open') THEN 'external-wait'
			WHEN EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_task_unreviewed
				WHERE m.owner_user_id = ?1 AND m.task_id = t.id AND m.state = 'uncertain' AND m.reviewed_at IS NULL) THEN 'interrupted'
			WHEN EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_task_active
				WHERE m.owner_user_id = ?1 AND m.task_id = t.id AND m.state IN ('pending', 'running')) THEN 'in-progress'
			-- A continuation of it held (loop, daily cap, budget…) that the person has
			-- not seen: nothing goes on with it until then — else it would stay «the
			-- next» and every event would write another held one (#1207 review).
			WHEN EXISTS (SELECT 1 FROM external_waits h INDEXED BY idx_external_waits_task
				WHERE h.owner_user_id = ?1 AND h.task_id = t.id AND h.kind = 'continuation'
					AND h.delivery = 'held' AND h.reviewed_at IS NULL) THEN 'held'
		END AS reason,
		CASE WHEN NOT t.scoped THEN COALESCE(t.root_id, t.id) ELSE t.open_dep END AS detail
	FROM (SELECT t.*,
			-- Authorised: an ancestor has the person's scope approval — an event only
			-- a root or a story can have (tasks.scopeApproved) — looked up by its id
			-- (a bug's ancestors are at most three: epic > story > task > bug).
			EXISTS (SELECT 1 FROM task_events e INDEXED BY idx_task_events_task
				WHERE e.owner_user_id = ?1 AND e.task_id IN (t.g1, t.g2, t.g3) AND e.kind = 'scope-approved') AS scoped
		FROM (SELECT t.*,
				t.parent_id AS g1,
				(SELECT p.parent_id FROM tasks p WHERE p.id = t.parent_id) AS g2,
				(SELECT q.parent_id FROM tasks q WHERE q.id = (SELECT p.parent_id FROM tasks p WHERE p.id = t.parent_id)) AS g3,
				(SELECT MIN(d.id) FROM task_links l CROSS JOIN tasks d ON d.id = CAST(l.ref AS INTEGER) AND d.owner_user_id = ?1
					WHERE l.task_id = t.id AND l.kind = 'dep' AND d.status != 'done') AS open_dep
			FROM cand CROSS JOIN tasks t ON t.id = cand.id AND t.owner_user_id = ?1) t) t`;

interface Row {
	id: number;
	assignee: string | null;
	version: number;
	priority: "low" | "normal" | "high";
	project_id: string;
	title: string;
	created_at: string;
	reason: NotActionable | null;
	detail: number | null;
}

const view = (r: Row): Actionability => ({
	taskId: r.id,
	assignee: r.assignee,
	reason: r.reason,
	// `detail` names a root (no-scope) or a dep (dependency); for any other reason it means nothing.
	detail: r.reason === "no-scope" || r.reason === "dependency" ? (r.detail ?? null) : null,
	version: r.version,
	priority: r.priority,
	projectId: r.project_id,
	title: r.title,
});

/** The budgets the rule compares with (AcpConfig's). */
export interface Budgets {
	taskBudget: number;
	goalBudget: number;
}

/** The rule for these tasks (any state): one row each, by id. */
export async function actionability(
	ownerUserId: string,
	taskIds: number[],
	b: Budgets,
): Promise<Map<number, Actionability>> {
	if (!taskIds.length) return new Map();
	const r = await dbQuery<Row>(
		`WITH cand(id) AS (SELECT value FROM json_each(?4)) ${ACTIONABLE_SQL}`,
		[ownerUserId, b.taskBudget, b.goalBudget, JSON.stringify(taskIds)],
	);
	return new Map(r.results.map((x) => [x.id, view(x)]));
}

/**
 * The open tasks (todo/doing) assigned to these agents, with the rule — by
 * idx_tasks_assignee_open, never the whole board. Ordered as «next» reads
 * them: priority (high first), then the oldest.
 */
async function ofAssignees(
	ownerUserId: string,
	agents: string[],
	b: Budgets,
): Promise<Actionability[]> {
	if (!agents.length) return [];
	const r = await dbQuery<Row>(
		`WITH cand(id) AS (SELECT t.id FROM tasks t INDEXED BY idx_tasks_assignee_open
			WHERE t.owner_user_id = ?1 AND t.assignee IN (SELECT value FROM json_each(?4)) AND t.status IN ('todo', 'doing'))
		 ${ACTIONABLE_SQL}
		 ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.created_at, t.id`,
		[ownerUserId, b.taskBudget, b.goalBudget, JSON.stringify(agents)],
	);
	return r.results.map(view);
}

/** Ready tasks per agent (adenda 1: WITHOUT the project's mode). */
export async function readyCounts(
	ownerUserId: string,
	agents: string[],
	b: Budgets,
): Promise<Map<string, number>> {
	const out = new Map<string, number>(agents.map((a) => [a, 0]));
	for (const t of await ofAssignees(ownerUserId, agents, b))
		if (t.reason === null && t.assignee) out.set(t.assignee, (out.get(t.assignee) ?? 0) + 1);
	return out;
}

/** The agent's next actionable task (priority, then age), or null. */
export async function nextFor(
	ownerUserId: string,
	agent: string,
	b: Budgets,
): Promise<{ next: Actionability | null; ready: number }> {
	const all = (await ofAssignees(ownerUserId, [agent], b)).filter((t) => t.reason === null);
	return { next: all[0] ?? null, ready: all.length };
}

/** The continuity row of a project (Automatización): its modes, the cap and today's use per agent. */
export async function continuationOf(
	ownerUserId: string,
	p: { project_id: string; continuation: ContinuationMode; automation: ContinuationMode },
	stopped: boolean,
	dailyCap: number,
) {
	// Continuations DELIVERED per agent in the last 24 h (a moving window, not the
	// calendar day): what the daily cap counts. One recorded while observing is
	// not one used — else observing would spend the cap and stop recording.
	const used = await dbQuery<{ agent: string; n: number }>(
		`SELECT agent, COUNT(*) AS n FROM external_waits INDEXED BY idx_external_waits_project
		 WHERE owner_user_id = ? AND project_id = ? AND kind = 'continuation' AND agent IS NOT NULL
			AND delivery = 'delivered' AND closed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')
		 GROUP BY agent ORDER BY agent`,
		[ownerUserId, p.project_id],
	);
	return {
		...effectiveContinuation(p.continuation, p.automation, stopped),
		dailyCap,
		/** `today` is the last 24 h, moving: the interface says «últimas 24 h». */
		windowHours: 24,
		today: used.results.map((u) => ({ agent: u.agent, used: Number(u.n) })),
	};
}

/**
 * Whether task `taskId` is under an approved scope (its root, or a story above
 * it) — §1.2's first condition alone, without the queue's: what lets an agent
 * dispatch itself into a work for it (#521, adenda 2 §1.5).
 */
export async function scopedTask(
	ownerUserId: string,
	taskId: number,
	b: Budgets,
): Promise<boolean> {
	const r = await dbQuery<{ scoped: number }>(`WITH cand(id) AS (SELECT ?4) ${ACTIONABLE_SQL}`, [
		ownerUserId,
		b.taskBudget,
		b.goalBudget,
		taskId,
	]);
	return Boolean(r.results[0]?.scoped);
}
