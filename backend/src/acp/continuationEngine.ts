/**
 * acp/continuationEngine.ts — continuity's deliveries (6B, #521; spec v2
 * §1.3–1.5, adenda 2; inv-continuidad §3 a, a.1, a.2). An agent goes on by
 * itself only with work already authorised, on an EVENT, never on a clock:
 *
 * - E1 — a task becomes actionable (created or assigned or reopened under an
 *   approved scope, unblocked, budget raised, the scope of its root or a story
 *   above it approved): to its assignee, ONLY if it has nothing running or
 *   queued (else nothing is written: its E2 finds it). The last dependency
 *   closed or removed is `task-deps`'s event (db.ts), which follows the same
 *   rule and destination at delivery (externalWaits.ts) — not a second message.
 * - E2 — an agent's message ends and leaves it with nothing queued: its next
 *   actionable task (priority, then age). Never after a recovery report, never
 *   with an `uncertain` run of it unreviewed.
 * - E3 — an authorised task goes to `review` with an agent reviewer: «revisá
 *   #N» to the reviewer, once per version, in the task's topic.
 * - E4 — the backend starts (after a deploy, whether the kit paused the claims
 *   or not — it does not yet): one per agent with something actionable and
 *   nothing queued; the key is the start.
 *
 * Each is ONE internal wait row (`external_waits.kind = 'continuation'`, born
 * `met`), written by one INSERT that re-checks the rule (acp/continuation.ts),
 * the idle agent, the project's effective continuity and the key — and
 * delivered by the waits' delivery pass, like `task-deps`: the same budget,
 * held results in Pendientes, the server-wide stop. `observe` records «se
 * habría entregado a @x» and delivers nothing; `off` writes nothing. Its key
 * (`outcome_sha`) is the event: E1/E3 by the task's version, E2 by the message
 * that ended, E4 by the start — the delivery's `clientId` is built from it, so
 * a repeated event never sends twice.
 */

import { dbQuery } from "../db.js";
import { logger } from "../logger.js";
import type { AcpAgents, AcpEvent, MessageRow } from "./agents.js";
import { ACTIONABLE_SQL, type Budgets } from "./continuation.js";

export type ContinuationEvent = "E1" | "E2" | "E3" | "E4";
/**
 * Why now (ux-detalle §4.1's line 2), a code — never text from the task:
 * E1 `scope-approved` | `assigned` | `created` | `reopened` | `unblocked` |
 * `budget`; E2 `next`; E3 `review`; E4 `restart`.
 */
export type ContinuationReasonCode =
	| "scope-approved"
	| "assigned"
	| "created"
	| "reopened"
	| "unblocked"
	| "budget"
	| "next"
	| "review"
	| "restart";

/** What the message carries (ux-detalle §9), stored as the wait's `outcome_json`. */
export interface ContinuationJson {
	kind: "continuation";
	event: ContinuationEvent;
	reasonCode: ContinuationReasonCode;
	/** What the reason names: the approved root/story, the message that ended, the start. */
	ref: string | null;
	actor: string | null;
	taskId: number;
	version: number;
	destination: "work" | "task-topic";
	title: string;
}

/** The task_events kinds that start E1 for the task they are on. */
const E1_EVENTS: Record<string, ContinuationReasonCode> = {
	created: "created",
	assigned: "assigned",
	reopened: "reopened",
	status: "reopened",
	unblocked: "unblocked",
	budget: "budget",
};

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
// The agent has nothing running or queued, no unreviewed interrupted run, and no
// continuation still to deliver (two events before the first delivery are one).
const IDLE = `NOT EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_inbox
		WHERE m.owner_user_id = ?1 AND m.to_id = g.name AND m.state IN ('pending', 'running'))
	AND NOT EXISTS (SELECT 1 FROM agent_messages m INDEXED BY idx_agent_messages_inbox
		WHERE m.owner_user_id = ?1 AND m.to_id = g.name AND m.state = 'uncertain' AND m.reviewed_at IS NULL)
	AND NOT EXISTS (SELECT 1 FROM external_waits y INDEXED BY idx_external_waits_undelivered
		WHERE y.delivery IS NULL AND y.state IN ('met', 'expired') AND y.kind = 'continuation' AND y.agent_id = g.agent_id)`;
// 0 off · 1 observe · 2 active: the lowest of the project's continuity and automation.
const RANK = (col: string) => `CASE ${col} WHEN 'off' THEN 0 WHEN 'observe' THEN 1 ELSE 2 END`;
const EFFECTIVE = `MIN(${RANK("p.continuation")}, ${RANK("p.automation")})`;
const STOPPED = "EXISTS (SELECT 1 FROM automation_stop)";

/** Where a continuation of `taskId` for `agent` goes (adenda 2): a work of it, or null = the task's topic. */
export async function continuationDestination(
	ownerUserId: string,
	taskId: number,
	agentId: string,
): Promise<string | null> {
	// 1. An active work of the agent linked by hand to the task (the newest).
	const linked = await dbQuery<{ id: string }>(
		`SELECT w.id FROM task_links l CROSS JOIN agent_works w ON w.owner_user_id = l.owner_user_id AND w.id = l.ref
		 WHERE l.task_id = ? AND l.kind = 'work' AND l.owner_user_id = ? AND w.agent_id = ? AND w.state = 'active'
		 ORDER BY w.created_at DESC LIMIT 1`,
		[taskId, ownerUserId, agentId],
	);
	if (linked.results[0]) return linked.results[0].id;
	// 2. The work of the last message of that task to that agent, if still active.
	const last = await dbQuery<{ context: string | null }>(
		`SELECT m.context FROM agent_messages m INDEXED BY idx_agent_messages_task
		 CROSS JOIN acp_agents g ON g.owner_user_id = m.owner_user_id AND g.name = m.to_id
		 WHERE m.owner_user_id = ? AND m.task_id = ? AND g.agent_id = ?
		 ORDER BY m.id DESC LIMIT 1`,
		[ownerUserId, taskId, agentId],
	);
	const ctx = last.results[0]?.context ?? null;
	if (!ctx) return null;
	const w = await dbQuery<{ id: string }>(
		"SELECT id FROM agent_works WHERE owner_user_id = ? AND id = ? AND agent_id = ? AND state = 'active'",
		[ownerUserId, ctx, agentId],
	);
	return w.results[0]?.id ?? null;
}

/**
 * The topic of the scope approval above a task that has none (#564): a root the
 * person created from the Board has no conversation, and neither do its
 * children, so their continuations went to no topic — only the task's history
 * and «Esperas» showed them. The approval names the person's message or the
 * question they answered, both of which live in a conversation: the nearest
 * approved ancestor (a story before its root), its latest approval, if that
 * topic is still open. Null when there is none (approved from the Board with
 * neither), as before.
 */
export async function scopeApprovalTopic(
	ownerUserId: string,
	taskId: number,
): Promise<string | null> {
	const r = await dbQuery<{ conversation_id: string }>(
		`WITH RECURSIVE up(id, depth) AS (SELECT ?2, 0
			UNION ALL SELECT t.parent_id, up.depth + 1 FROM up CROSS JOIN tasks t ON t.owner_user_id = ?1 AND t.id = up.id
			WHERE t.parent_id IS NOT NULL AND up.depth < 4)
		 SELECT m.conversation_id FROM up
		 CROSS JOIN task_events e INDEXED BY idx_task_events_task
			ON e.owner_user_id = ?1 AND e.task_id = up.id AND e.kind = 'scope-approved'
		 LEFT JOIN agent_questions q ON q.owner_user_id = ?1 AND q.id = json_extract(e.data, '$.question')
		 CROSS JOIN agent_messages m ON m.owner_user_id = ?1
			AND m.id = COALESCE(json_extract(e.data, '$.message'), q.message_id)
		 CROSS JOIN conversations c ON c.owner_user_id = ?1 AND c.id = m.conversation_id AND c.archived_at IS NULL
		 ORDER BY up.depth, e.id DESC LIMIT 1`,
		[ownerUserId, taskId],
	);
	return r.results[0]?.conversation_id ?? null;
}

export class ContinuationEngine {
	private readonly queue = new Map<string, Promise<void>>();

	constructor(
		private readonly acp: AcpAgents,
		/** Delivers what was just written (the waits' delivery pass), so it does not wait for the next round. */
		private readonly deliver: () => Promise<void>,
	) {}

	private get budgets(): Budgets {
		return this.acp.config;
	}

	/** Listens to the in-process events: a task changed (E1, E3), a message ended (E2). */
	start(): () => void {
		return this.acp.onEvent((owner, ev) => this.onEvent(owner, ev));
	}

	private onEvent(ownerUserId: string, ev: AcpEvent): void {
		if (ev.type === "task") {
			const id = Number((ev.task as { id?: unknown }).id);
			if (Number.isSafeInteger(id))
				this.serial(ownerUserId, () => this.taskChanged(ownerUserId, id));
		} else if (ev.type === "message") {
			const m = ev.message;
			if (m.state === "done" || m.state === "failed" || m.state === "uncertain")
				this.serial(ownerUserId, () => this.messageEnded(ownerUserId, m));
		}
	}

	/** One owner's evaluations in order, never two at once (each reads what the last wrote). */
	private serial(ownerUserId: string, fn: () => Promise<void>): void {
		const prev = this.queue.get(ownerUserId) ?? Promise.resolve();
		const next = prev
			.then(fn)
			.then(() => this.deliver())
			.catch((err) => logger.warn(`[continuation] ${(err as Error).message}`));
		this.queue.set(ownerUserId, next);
		void next.finally(() => {
			if (this.queue.get(ownerUserId) === next) this.queue.delete(ownerUserId);
		});
	}

	/** Resolves once every queued evaluation ran (tests). */
	async settled(): Promise<void> {
		while (this.queue.size) await Promise.all([...this.queue.values()]);
	}

	// ── E1 / E3: a task changed ───────────────────────────────────────────

	private async taskChanged(ownerUserId: string, taskId: number): Promise<void> {
		const last = await dbQuery<{ id: number; kind: string; actor: string; data: string | null }>(
			`SELECT id, kind, actor, data FROM task_events INDEXED BY idx_task_events_task
			 WHERE owner_user_id = ? AND task_id = ? AND kind != 'continuation' ORDER BY id DESC LIMIT 1`,
			[ownerUserId, taskId],
		);
		const e = last.results[0];
		if (!e) return;
		if (e.kind === "scope-approved")
			return this.subtree(ownerUserId, taskId, "scope-approved", e.actor, undefined);
		const t = (
			await dbQuery<{
				status: string;
				reviewer: string | null;
				assignee: string | null;
				parent_id: number | null;
			}>(
				"SELECT status, reviewer, assignee, parent_id FROM tasks WHERE id = ? AND owner_user_id = ?",
				[taskId, ownerUserId],
			)
		).results[0];
		if (!t) return;
		// E3: to review, with a reviewer who is an agent (the person sees it in Pendientes).
		if (e.kind === "status" && t.status === "review" && t.reviewer) {
			const data = e.data ? (JSON.parse(e.data) as { status?: [string, string] }) : {};
			if (data.status?.[1] === "review")
				await this.write(ownerUserId, taskId, t.reviewer, "E3", "review", null, e.actor);
			return;
		}
		const code = E1_EVENTS[e.kind];
		// A budget raise is keyed by its event, not by the task's version: a raise
		// does not move the version, and the task it unblocks usually had its E1 at
		// that same version already (before it spent the budget) — the version key
		// would swallow it. Each raise is one event: at most one delivery per task and raise.
		const budgetKey = e.kind === "budget" ? `E1:budget:e${e.id}` : undefined;
		// The goal's budget is on the root, which has no assignee (or not theirs):
		// what it unblocks is its subtree — like an approved scope (#538, 22.01).
		if (e.kind === "budget" && t.parent_id === null)
			return this.subtree(ownerUserId, taskId, "budget", e.actor, budgetKey);
		if (!code || !t.assignee) return;
		if (e.kind === "status") {
			const data = e.data ? (JSON.parse(e.data) as { status?: [string, string] }) : {};
			// Back to todo/doing from review (the reviewer returned it): it is the assignee's again.
			if (!(data.status?.[0] === "review" && ["todo", "doing"].includes(data.status?.[1] ?? "")))
				return;
		}
		await this.write(ownerUserId, taskId, t.assignee, "E1", code, null, e.actor, budgetKey);
	}

	/**
	 * E1 for what unblocks a whole subtree — a scope approved, a goal's budget
	 * raised: one per assignee, its next actionable task in that subtree.
	 */
	private async subtree(
		ownerUserId: string,
		rootId: number,
		code: "scope-approved" | "budget",
		actor: string,
		key: string | undefined,
	): Promise<void> {
		const sub = await dbQuery<{ id: number; assignee: string | null }>(
			`WITH RECURSIVE s(id) AS (SELECT c.id FROM tasks c WHERE c.owner_user_id = ?1 AND c.parent_id = ?2
				UNION ALL SELECT c.id FROM s CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = s.id)
			 SELECT t.id, t.assignee FROM s CROSS JOIN tasks t ON t.id = s.id
			 WHERE t.status IN ('todo', 'doing') AND t.type IN ('task', 'bug') AND t.assignee IS NOT NULL
			 ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.created_at, t.id`,
			[ownerUserId, rootId],
		);
		const done = new Set<string>();
		for (const t of sub.results) {
			if (!t.assignee || done.has(t.assignee)) continue;
			if (await this.write(ownerUserId, t.id, t.assignee, "E1", code, String(rootId), actor, key))
				done.add(t.assignee);
		}
	}

	// ── E2: a message ended ───────────────────────────────────────────────

	private async messageEnded(ownerUserId: string, m: MessageRow): Promise<void> {
		// Never after a recovery report: what was interrupted, the person decides (§5).
		if ((m as MessageRow & { recovery_of?: number | null }).recovery_of) return;
		const next = await this.nextActionable(ownerUserId, m.to_id);
		if (next !== null)
			await this.write(ownerUserId, next, m.to_id, "E2", "next", String(m.id), null);
	}

	/** The agent's next actionable task (priority, then age), or null. */
	private async nextActionable(ownerUserId: string, agent: string): Promise<number | null> {
		const r = await dbQuery<{ id: number; reason: string | null }>(
			`WITH cand(id) AS (SELECT t.id FROM tasks t INDEXED BY idx_tasks_assignee_open
				WHERE t.owner_user_id = ?1 AND t.assignee = ?4 AND t.status IN ('todo', 'doing'))
			 ${ACTIONABLE_SQL}
			 ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.created_at, t.id`,
			[ownerUserId, this.budgets.taskBudget, this.budgets.goalBudget, agent],
		);
		return r.results.find((x) => x.reason === null)?.id ?? null;
	}

	// ── E4: the backend started ───────────────────────────────────────────

	/**
	 * One per agent with something actionable and nothing queued; `startKey` makes a repeat a no-op.
	 * Never rejects (the boot fires it and moves on): a failure is logged, and one agent's
	 * does not cut the pass for the agents after it.
	 */
	async afterStart(startKey: string): Promise<void> {
		try {
			const agents = await dbQuery<{ owner_user_id: string; name: string }>(
				"SELECT owner_user_id, name FROM acp_agents WHERE project_id IS NOT NULL ORDER BY owner_user_id, name",
			);
			for (const a of agents.results) {
				try {
					const next = await this.nextActionable(a.owner_user_id, a.name);
					if (next !== null)
						await this.write(a.owner_user_id, next, a.name, "E4", "restart", startKey, null);
				} catch (err) {
					logger.warn(`[continuation] E4 for @${a.name} failed: ${(err as Error).message}`);
				}
			}
			await this.deliver();
		} catch (err) {
			logger.warn(`[continuation] E4 after start failed: ${(err as Error).message}`);
		}
	}

	// ── The write ─────────────────────────────────────────────────────────

	/**
	 * The continuation row, if every condition holds IN the INSERT: the task
	 * actionable (E3: authorised and in review), the agent of its project, idle
	 * (E1, E2, E4), the project's effective continuity not off, and the key not
	 * written yet. `observe` writes it `suppressed` with what it would have
	 * done; the stop, `stopped`. True when a row was written.
	 */
	private async write(
		ownerUserId: string,
		taskId: number,
		agent: string,
		event: ContinuationEvent,
		reasonCode: ContinuationReasonCode,
		ref: string | null,
		actor: string | null,
		/** Overrides the event's key (a budget raise: by its task event). */
		keyOverride?: string,
	): Promise<boolean> {
		const a = await dbQuery<{ agent_id: string }>(
			"SELECT agent_id FROM acp_agents WHERE owner_user_id = ? AND name = ?",
			[ownerUserId, agent],
		);
		const agentId = a.results[0]?.agent_id;
		if (!agentId) return false;
		// E3 goes to the task's topic: a reviewer needs no work.
		const work =
			event === "E3" ? null : await continuationDestination(ownerUserId, taskId, agentId);
		// Used only when the task has no topic of its own (COALESCE below).
		const topic = await scopeApprovalTopic(ownerUserId, taskId);
		const key =
			keyOverride ?? (event === "E2" ? `E2:m${ref}` : event === "E4" ? `E4:${ref}` : `${event}:v`); // E1/E3 + version, in SQL
		const r = await dbQuery<{ id: number }>(
			`WITH cand(id) AS (SELECT ?4), act AS (${ACTIONABLE_SQL})
			 INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, context, conversation_id, task_id, root_id, message_id,
				kind, ref, state, outcome, outcome_sha, outcome_json, outcome_at, delivery, delivery_note, expires_at, closed_at)
			 SELECT ?1, act.project_id, g.agent_id, g.name, ?6, COALESCE(act.conversation_id, ?12), act.id, NULL, NULL,
				'continuation', CAST(act.id AS TEXT), 'met', 'success', k.key,
				json_object('kind', 'continuation', 'event', ?7, 'reasonCode', ?8, 'ref', ?9, 'actor', ?10,
					'taskId', act.id, 'version', act.version, 'destination', CASE WHEN ?6 IS NULL THEN 'task-topic' ELSE 'work' END,
					'title', act.title),
				${NOW},
				CASE WHEN ${STOPPED} THEN 'stopped' WHEN ${EFFECTIVE} = 2 THEN NULL ELSE 'suppressed' END,
				CASE WHEN ${STOPPED} THEN 'automatización detenida en el servidor: no se entrega'
					WHEN ${EFFECTIVE} = 2 THEN NULL
					ELSE 'continuidad observando: se habría entregado a @' || g.name END,
				${NOW}, ${NOW}
			 FROM act
			 CROSS JOIN (SELECT CASE WHEN ?11 = 'E1:v' OR ?11 = 'E3:v' THEN ?11 || (SELECT version FROM act) ELSE ?11 END AS key) k
			 CROSS JOIN acp_agents g ON g.owner_user_id = ?1 AND g.agent_id = ?5 AND g.project_id = act.project_id
			 CROSS JOIN projects p ON p.project_id = act.project_id AND p.owner_user_id = ?1 AND p.archived_at IS NULL
			 WHERE ${EFFECTIVE} > 0
				AND (CASE WHEN ?7 = 'E3' THEN act.scoped AND act.status = 'review' AND act.reviewer = g.name
					ELSE act.reason IS NULL AND act.assignee = g.name AND ${IDLE} END)
				-- Past the daily cap, ONE held continuation says so: while the person has
				-- not seen it, no other is written for that agent (#1207 review).
				AND NOT EXISTS (SELECT 1 FROM external_waits c INDEXED BY idx_external_waits_held
					WHERE c.owner_user_id = ?1 AND c.delivery = 'held' AND c.reviewed_at IS NULL
						AND c.kind = 'continuation' AND c.held_reason = 'agent-daily-cap' AND c.agent_id = g.agent_id
						AND c.closed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day'))
				AND NOT EXISTS (SELECT 1 FROM external_waits x INDEXED BY idx_external_waits_task
					WHERE x.owner_user_id = ?1 AND x.task_id = act.id AND x.kind = 'continuation' AND x.agent_id = g.agent_id
						AND x.outcome_sha = k.key)
			 RETURNING id`,
			[
				ownerUserId,
				this.budgets.taskBudget,
				this.budgets.goalBudget,
				taskId,
				agentId,
				work,
				event,
				reasonCode,
				ref,
				actor,
				key,
				topic,
			],
		);
		const id = r.results[0]?.id;
		if (id)
			logger.info(`[continuation] #${id}: ${event}/${reasonCode} task #${taskId} → @${agent}`);
		return Boolean(id);
	}
}
