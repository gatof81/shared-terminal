/**
 * acp/waitRow.ts — an `external_waits` row: its closed lists, its UI view and
 * the `wait` frame, and `closingWaits`, which `AcpAgents` and the routes wrap
 * around a write whose trigger may close waits.
 *
 * A leaf on purpose (#1515): `agents.ts` needs `closingWaits` and `digest.ts`
 * the view, while `externalWaits.ts` needs both of them; with these in
 * externalWaits.ts the modules formed import cycles. Only types come from
 * agents.ts here (erased at runtime), so nothing above imports back.
 */

import { dbQuery } from "../db.js";
import { logger } from "../logger.js";
import type { ExternalWait } from "../wire.js";
import type { AcpAgents } from "./agents.js";

// The closed lists of `external_waits` (v55: not in a CHECK any more — a new
// kind no longer costs a rebuild of the table). Every value a trigger or this
// code writes is one of these: a test (externalWaits.sqlite.test.ts, «the lists of external_waits») checks it.
/** Every kind a wait row may have (internal ones included). */
export const STORED_WAIT_KINDS = [
	"pr-checks",
	"pr-merged",
	"run",
	"deploy",
	"task-deps",
	"continuation",
	"comment",
	// 8D (spec-8d §3): written by the backend — `digest` from the profile, `at`
	// by its own route — never declared by an agent (not in WAIT_KINDS).
	"digest",
	"at",
	// 8C.1 (spec-8c1 §3.2): a person's request's joint wait, opened by the
	// Manager's `st send --joint` (acp/encargoWaits.ts), never declarable.
	"encargos",
] as const;
export type WaitKind = (typeof STORED_WAIT_KINDS)[number];

/** `not-found`: the PR or run does not exist (a mistyped number) — not «the checks failed». */
/** `not-started`: GitHub Actions did not start (`startup_failure`) — not a failed check. */
export const WAIT_OUTCOMES = [
	"success",
	"failure",
	"closed",
	"timeout",
	"not-found",
	"not-started",
	"partial",
] as const;
export type Outcome = (typeof WAIT_OUTCOMES)[number];
/** Why a result that should have gone to the agent went to Pendientes (v47). */
/** `chain-budget`: a delivery outside any task whose chain (root) spent ACP_MAX_CHAIN. */
export const HELD_REASONS = [
	"no-recipient",
	"task-budget",
	"goal-budget",
	"chain-budget",
	"loop",
	"agent-daily-cap",
] as const;
export type HeldReason = (typeof HELD_REASONS)[number];
/** no-recipient's detail: why there is nobody safe to deliver to. */
export type HeldDetail =
	| "work-inactive"
	| "agent-left"
	| "task-done"
	| "session-ended"
	| "no-assignee"
	| "topic-archived";

export interface WaitRow {
	id: number;
	owner_user_id: string;
	project_id: string;
	/** NULL only on a `task-deps` wait whose task has no assignee that is an agent of the project. */
	agent_id: string | null;
	agent: string | null;
	context: string | null;
	conversation_id: string | null;
	task_id: number | null;
	root_id: number | null;
	/** The declaring message; NULL on an internal `task-deps` wait. */
	message_id: number | null;
	kind: WaitKind;
	ref: string;
	state: "open" | "met" | "expired" | "cancelled";
	/**
	 * Why it was cancelled (typed): task-done, work-closed, project-archived,
	 * repo-changed, agent-left-project, agent-deleted, cancelled-by-agent,
	 * cancelled-by-owner, deploy-source-changed, deploy-not-configured (v49).
	 */
	reason: string | null;
	declared_sha: string | null;
	head_sha: string | null;
	observed: string | null;
	checked_at: string | null;
	read_error: string | null;
	outcome: Outcome | null;
	outcome_sha: string | null;
	outcome_json: string | null;
	outcome_at: string | null;
	/** `stopped`: closed while the server-wide stop was on; like `suppressed`, never delivered later. */
	delivery: "suppressed" | "stopped" | "held" | "delivered" | null;
	delivery_note: string | null;
	delivered_message_id: number | null;
	held_reason: HeldReason | null;
	held_detail: HeldDetail | null;
	reviewed_at: string | null;
	created_at: string;
	expires_at: string;
	closed_at: string | null;
	/** 8D (v62): a reminder's text (`at`), redacted; NULL for every other kind. */
	label: string | null;
}

export const parseJson = (s: string | null): unknown => {
	if (s === null) return null;
	try {
		return JSON.parse(s);
	} catch {
		return null;
	}
};

/** The passed / skipped / neutral counts of a «checks» result for the UI (#399); null each when absent. */
export function checkCounts(res: unknown): {
	passed: number | null;
	skipped: number | null;
	neutral: number | null;
} {
	const r = (res ?? {}) as Record<string, unknown>;
	const n = (k: string) => (typeof r[k] === "number" ? (r[k] as number) : null);
	return { passed: n("passedCount"), skipped: n("skippedCount"), neutral: n("neutralCount") };
}

export function waitView(w: WaitRow) {
	const result = parseJson(w.outcome_json) as {
		failed?: unknown[];
		failedCount?: number;
		total?: number;
		hiddenFailure?: boolean;
	} | null;
	return {
		id: w.id,
		projectId: w.project_id,
		agent: w.agent,
		context: w.context,
		conversationId: w.conversation_id,
		taskId: w.task_id,
		messageId: w.message_id,
		kind: w.kind,
		ref: w.ref,
		state: w.state,
		reason: w.reason,
		declaredSha: w.declared_sha,
		headSha: w.head_sha,
		observed: parseJson(w.observed),
		checkedAt: w.checked_at,
		readError: w.read_error,
		outcome: w.outcome,
		outcomeSha: w.outcome_sha,
		outcomeAt: w.outcome_at,
		// The list keeps at most 10 (CHECKS_MAX); `failedCount` is the real number.
		// A check this token cannot see failed: how many is not known.
		failed: result?.hiddenFailure
			? null
			: typeof result?.failedCount === "number"
				? result.failedCount
				: Array.isArray(result?.failed)
					? result.failed.length
					: null,
		total: typeof result?.total === "number" ? result.total : null,
		// #399: «pasaron» apart from skipped and neutral (null = a result without the counts).
		...checkCounts(result),
		result,
		delivery: w.delivery,
		deliveryNote: w.delivery_note,
		heldReason: w.held_reason,
		heldDetail: w.held_detail,
		deliveredMessageId: w.delivered_message_id,
		reviewedAt: w.reviewed_at,
		...(w.kind === "at" ? { label: w.label } : {}),
		createdAt: w.created_at,
		expiresAt: w.expires_at,
		closedAt: w.closed_at,
	} satisfies ExternalWait;
}
export type WaitView = ReturnType<typeof waitView>;

export const publishWait = (acp: AcpAgents, w: WaitRow) =>
	acp.emit(w.owner_user_id, { type: "wait", projectId: w.project_id, wait: waitView(w) });

/** Which open waits a statement may close by a v44 trigger (task done, work closed, …). */
export type WaitScope =
	| { projectId: string }
	| { ownerUserId: string; agentId: string; context?: string }
	| { ownerUserId: string; taskId: number }
	| { ownerUserId: string; agentName: string }
	| { sessionId: string };

function openWaitsQuery(s: WaitScope): [string, unknown[]] {
	const base = "SELECT id, state, delivery FROM external_waits";
	// A project's: its open waits, and the met ones still to send — a repo
	// change suppresses those too (v50, #303).
	if ("projectId" in s)
		return [
			`${base} INDEXED BY idx_external_waits_open WHERE project_id = ?1 AND state = 'open'
			 UNION ${base} INDEXED BY idx_external_waits_undelivered
				WHERE delivery IS NULL AND state IN ('met', 'expired') AND project_id = ?1`,
			[s.projectId],
		];
	if ("taskId" in s)
		return [
			`${base} INDEXED BY idx_external_waits_open_task WHERE owner_user_id = ? AND task_id = ? AND state = 'open'`,
			[s.ownerUserId, s.taskId],
		];
	if ("agentName" in s)
		return [
			`${base} INDEXED BY idx_external_waits_open_owner WHERE owner_user_id = ?1
				AND agent_id = (SELECT agent_id FROM acp_agents WHERE owner_user_id = ?1 AND name = ?2) AND state = 'open'`,
			[s.ownerUserId, s.agentName],
		];
	if ("sessionId" in s)
		return [
			`${base} INDEXED BY idx_external_waits_open_owner
				WHERE owner_user_id = (SELECT owner_user_id FROM acp_agents WHERE session_id = ?1)
				AND agent_id = (SELECT agent_id FROM acp_agents WHERE session_id = ?1) AND state = 'open'`,
			[s.sessionId],
		];
	return [
		`${base} INDEXED BY idx_external_waits_open_owner WHERE owner_user_id = ? AND agent_id = ? AND state = 'open'${
			s.context === undefined ? "" : " AND context IS ?"
		}`,
		s.context === undefined ? [s.ownerUserId, s.agentId] : [s.ownerUserId, s.agentId, s.context],
	];
}

/**
 * Runs `write` — a statement whose v44 trigger may cancel open waits — and
 * pushes a `wait` frame for each one it closed. The trigger writes in the
 * statement and says nothing, so without this a client keeps showing the wait
 * open (its card, the task's detail, the agent "esperando GitHub") until it
 * reloads. The ids are read BEFORE the write (afterwards the trigger's rows
 * are indistinguishable from earlier cancellations); a wait declared between
 * the read and the write is closed without a frame — the next read shows it.
 * The frames are best-effort: the write already happened, so a failure to
 * read them back is logged, never thrown.
 */
export async function closingWaits<T>(
	acp: AcpAgents | undefined,
	scope: WaitScope,
	write: () => Promise<T>,
): Promise<T> {
	if (!acp) return write();
	const [sql, params] = openWaitsQuery(scope);
	const before = new Map(
		(
			await dbQuery<{ id: number; state: string; delivery: string | null }>(sql, params)
		).results.map((r) => [r.id, `${r.state}/${r.delivery}`]),
	);
	const out = await write();
	if (before.size) {
		const ids = [...before.keys()];
		await dbQuery<WaitRow>(
			`SELECT * FROM external_waits WHERE id IN (${ids.map(() => "?").join(", ")})`,
			ids,
		).then(
			(r) => {
				// What the write changed: an open wait it closed or settled (the
				// access diagnosis meets one as not-found, #335), a met one it
				// suppressed (a repo change, v50). A met one still to send that it
				// did not touch says nothing (#303).
				for (const w of r.results)
					if (before.get(w.id) !== `${w.state}/${w.delivery}`) publishWait(acp, w);
			},
			(err: Error) => logger.warn(`[waits] frames for closed waits failed: ${err.message}`),
		);
	}
	return out;
}
