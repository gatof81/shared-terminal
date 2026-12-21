/**
 * acpInvariants.ts — the ACP consistency invariants (E5 #201) as READ-ONLY
 * queries over a database file, for the lab and for a restored copy of
 * production:
 *
 *   npm run acp:invariants -- <db.sqlite> [--snapshot] [--json] [--counts]
 *                             [--project <pid>] [--now <ISO>]
 *
 * The file is opened `mode=ro` (a live lab database in WAL is read as a reader
 * among others; nothing is written, no lock is held past a statement), or with
 * `--snapshot` also `immutable=1` (a backup's `db.sqlite`, a file on read-only
 * media — never a live one: immutable ignores the WAL).
 *
 * Each check has a CLASS:
 *   - `violation`: a state the code must never produce (a lost or doubled
 *     message, a counter behind its rows…). Exit 1 when any is found.
 *   - `blocked`: an operational block — consistent rows, but nothing will move
 *     them without someone acting (a stale `creating` work, a `doing` task with
 *     nothing alive behind it, a queue that does not drain).
 *   - `waiting`: a legitimate wait, listed for context (a stopped session's
 *     queue, an interruption the person has not reviewed, a cleanup that waits
 *     for the person).
 *   - `info`: worth knowing, not wrong by itself.
 *
 * What the database cannot see is not judged here: whether a runner process is
 * alive (that is the watchdog's probe and `/agents`' `runnerDown`), the
 * slot's in-memory `held` session, git's real state of a work.
 *
 * Output: ids, states, slots, ages and agent names — never a message body, a
 * result, a title or any other text written by a person or an agent. With
 * `--project`, only that project's findings are detailed and every other one
 * is counted (a restored production copy shares only aggregate numbers of the
 * other projects); `--counts` details none.
 *
 * Exit: 0 no violation, 1 violations found, 2 refused (usage, unreadable file,
 * not an ACP database).
 */

import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./dbSnapshot.js";

export type InvariantClass = "violation" | "blocked" | "waiting" | "info";

export interface Thresholds {
	/** A work `creating` for longer than this is stuck (the POST that made it ended long ago). */
	creatingMinutes: number;
	/** A work `cleanup-pending` for longer than this is reported as blocked (else waiting). */
	cleanupHours: number;
	/** A message pending for longer than this, with its agent idle, is a queue that does not drain. */
	stallMinutes: number;
	/** A message running for longer than this is listed (a long turn, or a runner nobody checked). */
	runningHours: number;
	/** A `doing` task with nothing alive behind it, untouched for longer than this. */
	idleHours: number;
	/** An answered question not delivered within this, its message running. */
	undeliveredMinutes: number;
	/** ACP_MAX_RUNNING of the deployment: a queue stalled at the global cap is not blocked. */
	maxRunning: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
	creatingMinutes: 10,
	cleanupHours: 24,
	stallMinutes: 30,
	runningHours: 6,
	idleHours: 2,
	undeliveredMinutes: 5,
	maxRunning: 6,
};

export interface Finding {
	/** What it is about: `m:<id>`, `q:<id>`, `w:<id>`, `t:<id>`, `a:<agent>`, `s:<agent>/<slot>`. */
	ref: string;
	/** The project it belongs to (agent's or task's); null = none. */
	project: string | null;
	/** Facts only: ids, states, slots, ages. */
	facts: Record<string, string | number | null>;
}

export interface CheckResult {
	code: string;
	class: InvariantClass;
	what: string;
	count: number;
	/** Detailed findings (filtered by `--project`, empty with `--counts`). */
	findings: Finding[];
	/** Findings not detailed (other projects, or `--counts`). */
	undetailed: number;
}

export interface Report {
	file: string;
	now: string;
	totals: { running: number; pending: number; agents: number };
	checks: CheckResult[];
	violations: number;
}

interface Check {
	code: string;
	class: InvariantClass | ((row: Row) => InvariantClass);
	what: string;
	sql: string;
	ref: (row: Row) => string;
}

type Row = Record<string, string | number | null>;

// Every age in minutes against `?1` (now). julianday() reads both the ISO
// strings with `Z` the ACP tables write and the `YYYY-MM-DD HH:MM:SS` of
// datetime('now').
const AGE = (col: string) => `CAST(ROUND((julianday(?1) - julianday(${col})) * 1440) AS INTEGER)`;
const KEY = (m: string) =>
	`COALESCE('w:' || ${m}.context, 'c:' || COALESCE(${m}.conversation_id, ''))`;
// Every task with each of its ancestors and itself (anc, id), whatever the
// depth: the hierarchy is one level in 4B and several in 5E.
const DESCS = `WITH RECURSIVE descs(anc, id) AS (SELECT id, id FROM tasks
	UNION ALL SELECT d.anc, c.id FROM descs d JOIN tasks c ON c.parent_id = d.id)`;
// What the budget counters hold (besides `kind = 'request'`): an agent's
// request and, since v47, a wait's result delivered from `system`, as
// trg_task_request_counted counts them at INSERT.
// Minus what v58's trg_task_request_refunded gave back: one cancelled with no
// attempt (#1094). A row cancelled so before v58 kept its spend: the counter
// is then ahead of the rows, `budget-overcounted` (info), never a violation.
const COUNTED = (m: string) =>
	`(${m}.from_id NOT IN ('owner', 'system') OR ${m}.wait_id IS NOT NULL)
	AND NOT (${m}.cancelled_at IS NOT NULL AND ${m}.attempts = 0)`;
// An agent's row for a message addressed to it.
const AGENT_OF = (m: string) =>
	`acp_agents a ON a.owner_user_id = ${m}.owner_user_id AND a.name = ${m}.to_id`;

function checks(t: Thresholds): Check[] {
	return [
		// ── Messages ──────────────────────────────────────────────────────
		{
			code: "message-to-no-agent",
			// A request: its sender (the person, or an agent told the answer
			// arrives by itself) waits for it. A reply: its addressee is gone and
			// nobody waits for it. Either way a new agent taking the name fails it
			// at create (AcpAgents.create → failInbox) instead of running it.
			class: (r) => (r.kind === "reply" ? "info" : "violation"),
			what: "pending/running message addressed to an agent that does not exist: nobody will ever claim or settle it (a request: the person may cancel it; a reply: nobody waits for it)",
			sql: `SELECT m.id, m.state, m.kind, m.from_id AS sender, m.to_id AS agent, m.project_id AS project, ${AGE("m.created_at")} AS age_min
				FROM agent_messages m
				WHERE m.state IN ('pending', 'running')
				AND NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = m.owner_user_id AND a.name = m.to_id)`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "running-malformed",
			class: "violation",
			what: "running message without a slot, a start time or an attempt: no runner can find it as its own",
			sql: `SELECT m.id, m.to_id AS agent, m.slot, m.attempts, m.started_at IS NULL AS no_start, a.project_id AS project
				FROM agent_messages m JOIN ${AGENT_OF("m")}
				WHERE m.state = 'running' AND (m.slot IS NULL OR m.started_at IS NULL OR m.attempts < 1)`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "slot-doubled",
			class: "violation",
			what: "more than one running message in one slot (only transient inside `interrupt`)",
			sql: `SELECT m.to_id AS agent, m.slot, COUNT(*) AS n, group_concat(m.id) AS ids, a.project_id AS project
				FROM agent_messages m JOIN ${AGENT_OF("m")}
				WHERE m.state = 'running' AND m.slot IS NOT NULL
				GROUP BY m.owner_user_id, m.to_id, m.slot HAVING COUNT(*) > 1`,
			ref: (r) => `s:${r.agent}/${r.slot}`,
		},
		{
			code: "key-doubled",
			class: "violation",
			what: "two running messages of one agent in the same session key (one ACP session, two runs)",
			sql: `SELECT m.to_id AS agent, ${KEY("m")} AS key, COUNT(*) AS n, group_concat(m.id) AS ids, a.project_id AS project
				FROM agent_messages m JOIN ${AGENT_OF("m")}
				WHERE m.state = 'running'
				GROUP BY m.owner_user_id, m.to_id, ${KEY("m")} HAVING COUNT(*) > 1`,
			ref: (r) => `a:${r.agent}`,
		},
		{
			code: "checkout-doubled",
			class: "violation",
			what: "two running messages in the main checkout of an agent without parallel conversations",
			sql: `SELECT m.to_id AS agent, COUNT(*) AS n, group_concat(m.id) AS ids, a.project_id AS project
				FROM agent_messages m JOIN ${AGENT_OF("m")}
				WHERE m.state = 'running' AND m.context IS NULL AND a.parallel_conversations = 0
				GROUP BY m.owner_user_id, m.to_id HAVING COUNT(*) > 1`,
			ref: (r) => `a:${r.agent}`,
		},
		{
			code: "request-unanswered",
			class: "violation",
			what: "an agent's request ended (done/failed/uncertain) with no reply: its sender, told the answer arrives by itself, waits for ever",
			// A notice done has no reply by design (v46: nobody is woken); an
			// unfinished one is still told (noticeUnfinished), so only `done` is excluded.
			sql: `SELECT m.id, m.state, m.from_id AS sender, m.to_id AS agent, a.project_id AS project, ${AGE("m.finished_at")} AS age_min
				FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.from_id
				WHERE m.kind = 'request' AND m.state IN ('done', 'failed', 'uncertain') AND m.cancelled_at IS NULL
				AND NOT (m.notice = 1 AND m.state = 'done')
				AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.owner_user_id = m.owner_user_id AND x.reply_to = m.id AND x.kind = 'reply')`,
			ref: (r) => `m:${r.id}`,
		},
		{
			// A cancel from the very session that sent the request writes no
			// notice by design (routes/acp.ts `senderKnows`: it knows, a notice
			// would only start another run); the database does not record who
			// cancelled, so this cannot tell that case from a missing notice.
			code: "cancelled-request-unanswered",
			class: "info",
			what: "an agent's request cancelled with no reply: expected when its own sending session cancelled it (st cancel); a cancel by anyone else writes a notice",
			sql: `SELECT m.id, m.from_id AS sender, m.to_id AS agent, m.attempts, a.project_id AS project, ${AGE("m.cancelled_at")} AS age_min
				FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.from_id
				WHERE m.kind = 'request' AND m.state = 'failed' AND m.cancelled_at IS NOT NULL
				AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.owner_user_id = m.owner_user_id AND x.reply_to = m.id AND x.kind = 'reply')`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "running-slot-over-cap",
			class: "blocked",
			what: "running in a slot past the agent's cap (lowered while it ran): only that slot's runner recovers it; it holds its key and a place of the cap",
			sql: `SELECT m.id, m.to_id AS agent, m.slot, a.max_concurrency AS cap, s.status AS session, a.project_id AS project, ${AGE("m.started_at")} AS age_min
				FROM agent_messages m JOIN ${AGENT_OF("m")} LEFT JOIN sessions s ON s.session_id = a.session_id
				WHERE m.state = 'running' AND m.slot > a.max_concurrency`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "running-session-down",
			class: (r) => (r.session === "stopped" ? "waiting" : "blocked"),
			what: "running while the agent's session is not running: recovered (uncertain + report) when the session starts; never, if it is terminated or gone",
			sql: `SELECT m.id, m.to_id AS agent, m.slot, COALESCE(s.status, 'missing') AS session, a.project_id AS project, ${AGE("m.started_at")} AS age_min
				FROM agent_messages m JOIN ${AGENT_OF("m")} LEFT JOIN sessions s ON s.session_id = a.session_id
				WHERE m.state = 'running' AND COALESCE(s.status, 'missing') <> 'running'`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "running-long",
			class: "info",
			what: `running for more than ${t.runningHours} h in a running session: a long turn or a task it waits on — or a runner to check (st agents / the watchdog)`,
			sql: `SELECT m.id, m.to_id AS agent, m.slot, a.project_id AS project, ${AGE("m.started_at")} AS age_min,
					EXISTS (SELECT 1 FROM agent_questions q WHERE q.owner_user_id = m.owner_user_id AND q.message_id = m.id AND q.state IN ('open', 'answered')) AS asks
				FROM agent_messages m JOIN ${AGENT_OF("m")} JOIN sessions s ON s.session_id = a.session_id
				WHERE m.state = 'running' AND s.status = 'running' AND ${AGE("m.started_at")} > ${t.runningHours * 60}`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "queue-stalled",
			class: "blocked",
			what: `pending for more than ${t.stallMinutes} min while its agent runs nothing, its session runs and the backend is under its cap: the runner is not claiming (down, waiting for a login, or stuck)`,
			sql: `SELECT a.name AS agent, COUNT(*) AS pending, MIN(m.id) AS oldest, a.project_id AS project, MAX(${AGE("m.created_at")}) AS age_min
				FROM agent_messages m JOIN ${AGENT_OF("m")} JOIN sessions s ON s.session_id = a.session_id
				WHERE m.state = 'pending' AND s.status = 'running' AND ${AGE("m.created_at")} > ${t.stallMinutes}
				AND NOT EXISTS (SELECT 1 FROM agent_messages r WHERE r.owner_user_id = m.owner_user_id AND r.to_id = m.to_id AND r.state = 'running')
				AND (SELECT COUNT(*) FROM agent_messages g WHERE g.state = 'running') < ${t.maxRunning}
				GROUP BY m.owner_user_id, m.to_id`,
			ref: (r) => `a:${r.agent}`,
		},
		{
			code: "pending-session-down",
			class: (r) => (r.session === "stopped" ? "waiting" : "blocked"),
			what: "pending for an agent whose session is not running: waits for the session to start (never, if terminated or gone)",
			sql: `SELECT a.name AS agent, COALESCE(s.status, 'missing') AS session, COUNT(*) AS pending, MIN(m.id) AS oldest, a.project_id AS project, MAX(${AGE("m.created_at")}) AS age_min
				FROM agent_messages m JOIN ${AGENT_OF("m")} LEFT JOIN sessions s ON s.session_id = a.session_id
				WHERE m.state = 'pending' AND COALESCE(s.status, 'missing') <> 'running'
				GROUP BY m.owner_user_id, m.to_id`,
			ref: (r) => `a:${r.agent}`,
		},
		{
			code: "uncertain-unreviewed",
			class: "waiting",
			what: "interrupted run the person has not reviewed (Pendientes): never resent by itself",
			sql: `SELECT m.id, m.to_id AS agent, COALESCE(m.project_id, a.project_id) AS project, ${AGE("m.finished_at")} AS age_min
				FROM agent_messages m LEFT JOIN ${AGENT_OF("m")}
				WHERE m.state = 'uncertain' AND m.reviewed_at IS NULL`,
			ref: (r) => `m:${r.id}`,
		},
		// ── Questions ─────────────────────────────────────────────────────
		{
			code: "question-message-not-running",
			class: "violation",
			what: "open/answered question whose message no longer runs: nobody waits for its answer (a runner restart should have orphaned it)",
			sql: `SELECT q.id, q.state, q.agent, q.message_id, m.state AS message_state, a.project_id AS project, ${AGE("q.created_at")} AS age_min
				FROM agent_questions q JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
				LEFT JOIN acp_agents a ON a.owner_user_id = q.owner_user_id AND a.name = q.agent
				WHERE q.state IN ('open', 'answered') AND m.state <> 'running'`,
			ref: (r) => `q:${r.id}`,
		},
		{
			code: "question-unlinked",
			class: "blocked",
			what: "open/answered question tied to no message, older than the stall threshold: shown nowhere but Pendientes; orphaned only by slot 1's next start",
			sql: `SELECT q.id, q.state, q.agent, a.project_id AS project, ${AGE("q.created_at")} AS age_min
				FROM agent_questions q LEFT JOIN acp_agents a ON a.owner_user_id = q.owner_user_id AND a.name = q.agent
				WHERE q.state IN ('open', 'answered') AND q.message_id IS NULL AND ${AGE("q.created_at")} > ${t.stallMinutes}`,
			ref: (r) => `q:${r.id}`,
		},
		{
			code: "question-undelivered",
			class: "blocked",
			what: `answered more than ${t.undeliveredMinutes} min ago, its message running in a running session, not delivered: the runner is not polling it`,
			sql: `SELECT q.id, q.agent, q.message_id, a.project_id AS project, ${AGE("q.answered_at")} AS age_min
				FROM agent_questions q JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
				JOIN acp_agents a ON a.owner_user_id = q.owner_user_id AND a.name = q.agent JOIN sessions s ON s.session_id = a.session_id
				WHERE q.state = 'answered' AND m.state = 'running' AND s.status = 'running' AND ${AGE("q.answered_at")} > ${t.undeliveredMinutes}`,
			ref: (r) => `q:${r.id}`,
		},
		// ── Works ─────────────────────────────────────────────────────────
		{
			code: "work-creating-stale",
			class: "blocked",
			what: `work 'creating' for more than ${t.creatingMinutes} min: no reconciler; the same POST again decides by git's real state, or it needs a hand`,
			sql: `SELECT w.id, a.name AS agent, w.note IS NOT NULL AS has_note, w.project_id AS project, ${AGE("w.created_at")} AS age_min
				FROM agent_works w LEFT JOIN acp_agents a ON a.agent_id = w.agent_id
				WHERE w.state = 'creating' AND ${AGE("w.created_at")} > ${t.creatingMinutes}`,
			ref: (r) => `w:${r.id}`,
		},
		{
			code: "work-cleanup-pending",
			class: (r) => ((r.age_min as number) > t.cleanupHours * 60 ? "blocked" : "waiting"),
			what: `work 'cleanup-pending' (a doubt left it; the person decides) — blocked past ${t.cleanupHours} h`,
			sql: `SELECT w.id, a.name AS agent, w.project_id AS project, ${AGE("COALESCE(w.closed_at, w.created_at)")} AS age_min
				FROM agent_works w LEFT JOIN acp_agents a ON a.agent_id = w.agent_id
				WHERE w.state = 'cleanup-pending'`,
			ref: (r) => `w:${r.id}`,
		},
		{
			code: "work-not-active-with-messages",
			class: "violation",
			what: "pending/running message in a work that is not active: it runs in a closed work (whose worktree may be gone) or never",
			sql: `SELECT m.id, m.state, m.kind, w.id AS work, w.state AS work_state, a.name AS agent, w.project_id AS project
				FROM agent_messages m JOIN ${AGENT_OF("m")}
				JOIN agent_works w ON w.owner_user_id = m.owner_user_id AND w.id = m.context AND w.agent_id = a.agent_id
				WHERE m.state IN ('pending', 'running') AND w.state NOT IN ('active', 'creating')`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "message-in-unknown-work",
			class: "violation",
			what: "pending/running message whose context names no work of its agent",
			sql: `SELECT m.id, m.state, m.context AS work, a.name AS agent, a.project_id AS project
				FROM agent_messages m JOIN ${AGENT_OF("m")}
				WHERE m.state IN ('pending', 'running') AND m.context IS NOT NULL
				AND NOT EXISTS (SELECT 1 FROM agent_works w WHERE w.owner_user_id = m.owner_user_id AND w.id = m.context AND w.agent_id = a.agent_id)`,
			ref: (r) => `m:${r.id}`,
		},
		{
			code: "work-agent-gone",
			class: "blocked",
			what: "active/creating work whose agent is gone or whose session is terminated: nothing will run, close or clean it",
			sql: `SELECT w.id, w.state, COALESCE(s.status, 'missing') AS session, w.project_id AS project, ${AGE("w.created_at")} AS age_min
				FROM agent_works w LEFT JOIN acp_agents a ON a.agent_id = w.agent_id LEFT JOIN sessions s ON s.session_id = a.session_id
				WHERE w.state IN ('active', 'creating') AND (a.agent_id IS NULL OR COALESCE(s.status, 'missing') IN ('terminated', 'missing'))`,
			ref: (r) => `w:${r.id}`,
		},
		// ── Slots and affinity ────────────────────────────────────────────
		{
			code: "affinity-closed-work",
			class: "info",
			what: "a slot's latest started message is of a work no longer active: the slot may still hold that session (the runner closes it when idle, told by X-ST-Release)",
			sql: `SELECT a.name AS agent, h.slot, h.context AS work, w.state AS work_state, a.project_id AS project
				FROM acp_agents a JOIN json_each('[1,2,3,4]') k ON k.value <= a.max_concurrency
				JOIN agent_messages h ON h.id = (SELECT x.id FROM agent_messages x
					WHERE x.owner_user_id = a.owner_user_id AND x.to_id = a.name AND x.slot = k.value
					ORDER BY x.started_at DESC, x.id DESC LIMIT 1)
				JOIN agent_works w ON w.owner_user_id = a.owner_user_id AND w.id = h.context AND w.agent_id = a.agent_id
				WHERE w.state NOT IN ('active', 'creating')`,
			ref: (r) => `s:${r.agent}/${r.slot}`,
		},
		// ── Tasks ─────────────────────────────────────────────────────────
		{
			code: "task-doing-idle",
			class: "blocked",
			what: `task 'doing', not blocked, untouched for more than ${t.idleHours} h, with no message pending/running, no active work and no open question — its own or its subtree's: it seems to advance with nothing alive behind it`,
			sql: `${DESCS} SELECT t.id, t.assignee, t.parent_id, t.project_id AS project, ${AGE("t.updated_at")} AS age_min
				FROM tasks t
				WHERE t.status = 'doing' AND t.blocked_reason IS NULL AND ${AGE("t.updated_at")} > ${t.idleHours * 60}
				AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.owner_user_id = t.owner_user_id
					AND m.task_id IN (SELECT d.id FROM descs d WHERE d.anc = t.id)
					AND (m.state IN ('pending', 'running')
						OR EXISTS (SELECT 1 FROM agent_questions q WHERE q.owner_user_id = m.owner_user_id AND q.message_id = m.id AND q.state IN ('open', 'answered'))))
				AND NOT EXISTS (SELECT 1 FROM task_links l JOIN agent_works w ON w.owner_user_id = l.owner_user_id AND w.id = l.ref
					WHERE l.owner_user_id = t.owner_user_id AND l.kind = 'work' AND w.state IN ('active', 'creating')
					AND l.task_id IN (SELECT d.id FROM descs d WHERE d.anc = t.id))`,
			ref: (r) => `t:${r.id}`,
		},
		{
			code: "task-blocked-deps-done",
			class: "blocked",
			what: "open task still blocked while every task it depends on is done",
			sql: `SELECT t.id, t.status, t.assignee, COUNT(*) AS deps, t.project_id AS project, ${AGE("t.updated_at")} AS age_min
				FROM tasks t JOIN task_links l ON l.owner_user_id = t.owner_user_id AND l.task_id = t.id AND l.kind = 'dep'
				LEFT JOIN tasks d ON d.owner_user_id = t.owner_user_id AND d.id = CAST(l.ref AS INTEGER)
				WHERE t.status <> 'done' AND t.blocked_reason IS NOT NULL
				GROUP BY t.id HAVING SUM(COALESCE(d.status, '') = 'done') = COUNT(*)`,
			ref: (r) => `t:${r.id}`,
		},
		{
			code: "task-dep-missing",
			class: "violation",
			what: "dependency link to a task that does not exist (or is another owner's)",
			sql: `SELECT t.id, l.ref AS dep, t.project_id AS project
				FROM tasks t JOIN task_links l ON l.owner_user_id = t.owner_user_id AND l.task_id = t.id AND l.kind = 'dep'
				WHERE NOT EXISTS (SELECT 1 FROM tasks d WHERE d.owner_user_id = t.owner_user_id AND d.id = CAST(l.ref AS INTEGER))`,
			ref: (r) => `t:${r.id}`,
		},
		{
			code: "task-done-contradiction",
			class: "blocked",
			what: "task 'done' with a message pending/running, an active work or an open question (the board says `contradiction`)",
			sql: `SELECT t.id, t.project_id AS project,
					(SELECT COUNT(*) FROM agent_messages m WHERE m.owner_user_id = t.owner_user_id AND m.task_id = t.id AND m.state IN ('pending', 'running')) AS active,
					(SELECT COUNT(*) FROM task_links l JOIN agent_works w ON w.owner_user_id = l.owner_user_id AND w.id = l.ref
						WHERE l.owner_user_id = t.owner_user_id AND l.task_id = t.id AND l.kind = 'work' AND w.state IN ('active', 'creating')) AS works,
					(SELECT COUNT(*) FROM agent_questions q JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
						WHERE q.owner_user_id = t.owner_user_id AND q.state = 'open' AND m.task_id = t.id) AS questions
				FROM tasks t WHERE t.status = 'done' AND (active > 0 OR works > 0 OR questions > 0)`,
			ref: (r) => `t:${r.id}`,
		},
		{
			code: "task-requests-undercounted",
			class: "violation",
			what: "requests_used behind the agent requests recorded in the task: the task budget lets more through than it should",
			sql: `SELECT t.id, t.requests_used AS counter, n.recorded, t.project_id AS project FROM tasks t
				JOIN (SELECT owner_user_id, task_id, COUNT(*) AS recorded FROM agent_messages
					WHERE task_id IS NOT NULL AND kind = 'request' AND ${COUNTED("agent_messages")}
					GROUP BY owner_user_id, task_id) n ON n.owner_user_id = t.owner_user_id AND n.task_id = t.id
				WHERE t.requests_used < n.recorded`,
			ref: (r) => `t:${r.id}`,
		},
		{
			code: "goal-budget-undercounted",
			class: "violation",
			what: "a root's budget_used behind the agent requests recorded in its subtree: the goal budget lets more through",
			sql: `${DESCS} SELECT t.id, t.budget_used AS counter, n.recorded, t.project_id AS project FROM tasks t
				JOIN (SELECT d.anc AS root, COUNT(*) AS recorded
					FROM descs d JOIN agent_messages m ON m.task_id = d.id
					WHERE m.kind = 'request' AND ${COUNTED("m")}
					GROUP BY d.anc) n ON n.root = t.id
				WHERE t.parent_id IS NULL AND t.budget_used < n.recorded`,
			ref: (r) => `t:${r.id}`,
		},
		{
			// Both counters grow in the same trigger, so a root's budget_used is
			// the sum of its subtree's requests_used — what moving a subtree
			// between roots transfers (5E reparent: SUM(requests_used), never a
			// recount of messages). Deleted messages do not break it; only a
			// counter written by hand would.
			code: "goal-budget-vs-tree",
			class: "violation",
			what: "a root's budget_used differs from the sum of its subtree's requests_used: moving part of it to another root would transfer the wrong consumption",
			sql: `${DESCS} SELECT t.id, t.budget_used AS counter, s.tree, t.project_id AS project FROM tasks t
				JOIN (SELECT d.anc AS root, SUM(x.requests_used) AS tree FROM descs d JOIN tasks x ON x.id = d.id GROUP BY d.anc) s
					ON s.root = t.id
				WHERE t.parent_id IS NULL AND t.budget_used <> s.tree`,
			ref: (r) => `t:${r.id}`,
		},
		{
			code: "budget-overcounted",
			class: "info",
			what: "a task's counter ahead of its recorded requests: legitimate when topics were deleted for good (their messages went, the spend stays) or a request was cancelled unrun before v58 (no refund then)",
			sql: `SELECT t.id, t.requests_used AS counter,
					(SELECT COUNT(*) FROM agent_messages m WHERE m.owner_user_id = t.owner_user_id AND m.task_id = t.id
						AND m.kind = 'request' AND ${COUNTED("m")}) AS recorded, t.project_id AS project
				FROM tasks t WHERE t.requests_used > recorded`,
			ref: (r) => `t:${r.id}`,
		},
		{
			// Deleting an agent hands nothing over: its roots keep its name. The
			// person can still act on them (and `handoff`); an agent cannot coordinate.
			code: "root-coordinator-gone",
			class: "info",
			what: "open root whose coordinator agent no longer exists: no agent coordinates it until the person hands it over or closes it",
			sql: `SELECT t.id, t.coordinator, t.project_id AS project FROM tasks t
				WHERE t.parent_id IS NULL AND t.status <> 'done' AND t.coordinator IS NOT NULL
					-- Nobody needs to inherit an archived root (always done today: archive
					-- asks for done, reopening for not archived) or one of an archived project.
					AND t.archived_at IS NULL
					AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.project_id = t.project_id AND p.archived_at IS NOT NULL)
					AND NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = t.owner_user_id AND a.name = t.coordinator)`,
			ref: (r) => `t:${r.id}`,
		},
		{
			// The hierarchy (v45) is kept by the writing statements and the rank
			// triggers: a row here means one of them was bypassed or broken.
			code: "task-rank",
			class: "violation",
			what: "element whose parent is not of a greater rank (epic > story > task > bug), or whose root_id is not its top ancestor",
			sql: `WITH RECURSIVE up(id, top) AS (
					SELECT id, id FROM tasks WHERE parent_id IS NULL
					UNION ALL SELECT c.id, up.top FROM up CROSS JOIN tasks c ON c.parent_id = up.id)
				SELECT c.id, 'rank' AS problem, c.type, p.id AS parent, p.type AS parent_type, NULL AS root_id, NULL AS top,
					c.project_id AS project
				FROM tasks c JOIN tasks p ON p.id = c.parent_id
				WHERE ${RANK("p.type")} <= ${RANK("c.type")}
				UNION ALL
				SELECT t.id, 'root', t.type, t.parent_id, NULL, t.root_id, up.top, t.project_id
				FROM tasks t LEFT JOIN up ON up.id = t.id
				-- A root may keep root_id NULL (read as its own id, as the baseline does).
				WHERE up.top IS NULL OR COALESCE(t.root_id, t.id) != up.top`,
			ref: (r) => `t:${r.id}`,
		},
	];
}

/** SQL: a task type's rank (epic 4 > story 3 > task 2 > bug 1), as `acp/tasks.ts` orders them. */
function RANK(col: string): string {
	return `(CASE ${col} WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END)`;
}

/** Opens `file` read-only (`snapshot`: immutable too). Refuses a missing file instead of creating one. */
export function openReadOnly(file: string, snapshot = false): DatabaseSync {
	if (!existsSync(file)) throw new RefusedError(`no such file: ${file}`);
	return openDatabase(file, snapshot ? { mode: "ro", immutable: "1" } : { mode: "ro" });
}

export class RefusedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RefusedError";
	}
}

const REQUIRED_TABLES = [
	"acp_agents",
	"agent_messages",
	"agent_questions",
	"agent_works",
	"tasks",
	"task_links",
	"sessions",
];

export function checkInvariants(
	db: DatabaseSync,
	opts: {
		file?: string;
		now?: string;
		project?: string | null;
		counts?: boolean;
		thresholds?: Partial<Thresholds>;
	} = {},
): Report {
	const tables = new Set(
		(
			db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
				name: string;
			}>
		).map((t) => t.name),
	);
	const missing = REQUIRED_TABLES.filter((t) => !tables.has(t));
	if (missing.length)
		throw new RefusedError(`not an ACP database (missing: ${missing.join(", ")})`);
	const t = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
	const now = opts.now ?? new Date().toISOString();
	const out: CheckResult[] = [];
	for (const c of checks(t)) {
		const rows = (
			c.sql.includes("?1") ? db.prepare(c.sql).all(now) : db.prepare(c.sql).all()
		) as Row[];
		// A dynamic class splits one check into one result per class.
		const byClass = new Map<InvariantClass, Row[]>();
		for (const r of rows) {
			const k = typeof c.class === "function" ? c.class(r) : c.class;
			byClass.set(k, [...(byClass.get(k) ?? []), r]);
		}
		for (const [cls, list] of byClass) {
			const shown = list.filter(
				(r) => !opts.counts && (opts.project == null || r.project === opts.project),
			);
			out.push({
				code: c.code,
				class: cls,
				what: c.what,
				count: list.length,
				findings: shown.map((r) => ({
					ref: c.ref(r),
					project: (r.project as string | null) ?? null,
					facts: Object.fromEntries(Object.entries(r).filter(([k]) => k !== "project")),
				})),
				undetailed: list.length - shown.length,
			});
		}
	}
	const order: InvariantClass[] = ["violation", "blocked", "waiting", "info"];
	out.sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class));
	const n = (sql: string) => Number((db.prepare(sql).all() as Array<{ n: number }>)[0]?.n ?? 0);
	return {
		file: opts.file ?? "",
		now,
		totals: {
			running: n("SELECT COUNT(*) AS n FROM agent_messages WHERE state = 'running'"),
			pending: n("SELECT COUNT(*) AS n FROM agent_messages WHERE state = 'pending'"),
			agents: n("SELECT COUNT(*) AS n FROM acp_agents"),
		},
		checks: out,
		violations: out.filter((c) => c.class === "violation").reduce((s, c) => s + c.count, 0),
	};
}

export function formatReport(r: Report): string {
	const lines = [
		`ACP invariants — ${r.file} at ${r.now}`,
		`agents ${r.totals.agents} · running ${r.totals.running} · pending ${r.totals.pending}`,
		"",
	];
	if (!r.checks.length) lines.push("No findings.");
	for (const c of r.checks) {
		lines.push(`[${c.class.toUpperCase()}] ${c.code} — ${c.count}`);
		lines.push(`  ${c.what}`);
		for (const f of c.findings)
			lines.push(
				`  - ${f.ref}${f.project ? ` (project ${f.project})` : ""}: ${Object.entries(f.facts)
					.map(([k, v]) => `${k}=${v}`)
					.join(" ")}`,
			);
		if (c.undetailed) lines.push(`  (+${c.undetailed} not detailed)`);
	}
	lines.push("", r.violations ? `FAIL: ${r.violations} violation(s)` : "PASS: no violation");
	return lines.join("\n");
}

// ── CLI ──────────────────────────────────────────────────────────────────────

const USAGE =
	"usage: npm run acp:invariants -- <db.sqlite> [--snapshot] [--json] [--counts] [--project <pid>] [--now <ISO>]";

export function parseArgs(argv: string[]): {
	file: string;
	snapshot: boolean;
	json: boolean;
	counts: boolean;
	project: string | null;
	now: string | undefined;
} {
	let file: string | null = null;
	const o = {
		snapshot: false,
		json: false,
		counts: false,
		project: null as string | null,
		now: undefined as string | undefined,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--snapshot") o.snapshot = true;
		else if (a === "--json") o.json = true;
		else if (a === "--counts") o.counts = true;
		else if (a === "--project" || a === "--now") {
			const v = argv[++i];
			if (!v) throw new RefusedError(USAGE);
			if (a === "--project") o.project = v;
			else if (Number.isNaN(Date.parse(v))) throw new RefusedError(`bad --now: ${v}`);
			else o.now = new Date(v).toISOString();
		} else if (a.startsWith("-") || file !== null) throw new RefusedError(USAGE);
		else file = a;
	}
	if (file === null) throw new RefusedError(USAGE);
	return { file, ...o };
}

function main(argv: string[]): number {
	let db: DatabaseSync | null = null;
	try {
		const a = parseArgs(argv);
		db = openReadOnly(a.file, a.snapshot);
		const r = checkInvariants(db, {
			file: a.file,
			now: a.now,
			project: a.project,
			counts: a.counts,
		});
		process.stdout.write(`${a.json ? JSON.stringify(r, null, 2) : formatReport(r)}\n`);
		return r.violations ? 1 : 0;
	} catch (err) {
		// Our own refusals, or SQLite's open/schema errors: never a row's content.
		process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
		return 2;
	} finally {
		db?.close();
	}
}

if (typeof require !== "undefined" && require.main === module)
	process.exitCode = main(process.argv.slice(2));
