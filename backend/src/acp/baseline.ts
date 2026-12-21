/**
 * baseline.ts — Etapa 5's baseline (#204, issue #1019 §5A·E), read off a
 * database FILE, never the live one:
 *
 *   npm run -s db:baseline -- <db.sqlite> [--since ISO] [--until ISO] [--json] [--names]
 *
 * `<db.sqlite>` is a closed copy (a backup's or a restored one), opened
 * `mode=ro&immutable=1` like every snapshot (dbSnapshot.ts); a file with a
 * `-wal` next to it is refused, since immutable would silently skip it.
 *
 * Output is numbers only. No statement here selects a message body, a
 * result, a question, an answer, a title, a note or a link's ref: the
 * one-line/acknowledgement heuristic is computed INSIDE SQLite and only its
 * booleans come out. Projects and agents are shown as short ids unless
 * `--names` is given (the person's own deployment).
 *
 * What each figure is — exact, estimated, not available — is said next to it
 * (`EXACT`/`EST` in the text report, `quality` in JSON) and argued in the
 * report on #1019. Membership: a message is in the range when it was CREATED
 * in it; a question likewise; a gap when it STARTED in it; slot use is the
 * overlap of each run with the range. "Now" for a copy is its newest
 * timestamp, not the wall clock (a restored copy is not live).
 *
 * Project of a run: the message's scope (`project_id`) or, for a direct one,
 * the recipient agent's CURRENT project (no history of moves is kept: EST).
 */

import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openSnapshot } from "../dbSnapshot.js";
import { parseDbUtc } from "../dbTime.js";
import { COUNTERS, type Counts, modelUsageOf } from "./metrics.js";

// ── Statistics ──────────────────────────────────────────────────────────────

export interface Dist {
	n: number;
	p50: number | null;
	p90: number | null;
	max: number | null;
	sum: number;
}

/** Nearest-rank percentiles; p50 is metrics.ts's lower median, so the two agree. */
export function dist(values: number[]): Dist {
	if (!values.length) return { n: 0, p50: null, p90: null, max: null, sum: 0 };
	const s = [...values].sort((a, b) => a - b);
	const at = (p: number) => s[Math.max(0, Math.ceil(p * s.length) - 1)];
	return {
		n: s.length,
		p50: at(0.5),
		p90: at(0.9),
		max: s[s.length - 1],
		sum: s.reduce((a, b) => a + b, 0),
	};
}

// ── Rows (only what is measured; no text) ───────────────────────────────────

interface MsgRow {
	id: number;
	from_id: string;
	to_id: string;
	kind: "request" | "reply";
	state: string;
	attempts: number;
	created_at: string;
	started_at: string | null;
	finished_at: string | null;
	cancelled_at: string | null;
	reviewed_at: string | null;
	recovery_of: number | null;
	task_id: number | null;
	project: string | null;
	usage_json: string | null;
	/** The result exists and is one line (computed in SQL). */
	one_line: number;
	/** One line, ≤ 160 chars and an acknowledgement word (computed in SQL). */
	ack: number;
	/** The run's result was a reply text at all. */
	has_result: number;
	requeued_note: number;
	/** v47: a wait's result delivered to the agent (from `system`), counted by the budget trigger. */
	wait_id: number | null;
}

// Words of an acknowledgement, matched on the lower-cased (ASCII) one-line
// result. A heuristic: it is an ESTIMATE and is labelled so.
const ACK_WORDS = [
	"recibido",
	"entendido",
	"anotado",
	"listo",
	"de acuerdo",
	"perfecto",
	"gracias",
	"queda claro",
	"tomo nota",
	"sin cambios",
	"nada que agregar",
	"acknowledged",
	"noted",
	"👍",
];
const ACK_LEN = 160;

const ONE_LINE =
	"(m.result_text IS NOT NULL AND trim(m.result_text) != '' AND instr(trim(m.result_text), char(10)) = 0)";
// «ok» only as the whole text or its first word: as a substring it is in «token».
const ACK_SQL = `(${ONE_LINE} AND length(trim(m.result_text)) <= ${ACK_LEN} AND (${[
	"lower(trim(m.result_text)) IN ('ok', 'ok.', 'ok!')",
	"lower(trim(m.result_text)) LIKE 'ok %'",
	"lower(trim(m.result_text)) LIKE 'ok,%'",
	"lower(trim(m.result_text)) LIKE 'ok.%'",
	...ACK_WORDS.map((w) => `lower(m.result_text) LIKE '%${w.replace(/'/g, "''")}%'`),
].join(" OR ")}))`;

type Origin = "person" | "agent" | "reply" | "system";
const originOf = (m: Pick<MsgRow, "kind" | "from_id">): Origin =>
	m.kind === "reply"
		? "reply"
		: m.from_id === "owner"
			? "person"
			: m.from_id === "system"
				? "system"
				: "agent";

const ms = (raw: string, ctx: string) => parseDbUtc(raw, ctx).getTime();

// ── Report shape ────────────────────────────────────────────────────────────

type Quality = "exact" | "estimate";
interface Figure<T> {
	quality: Quality;
	value: T;
	why?: string;
}
const exact = <T>(value: T, why?: string): Figure<T> => ({
	quality: "exact",
	value,
	...(why ? { why } : {}),
});
const est = <T>(value: T, why: string): Figure<T> => ({ quality: "estimate", value, why });

interface Tokens extends Counts {
	reported: number;
	missing: number;
}

export interface ScopeReport {
	runs: {
		byOrigin: Record<Origin, number>;
		waitMs: Figure<Record<Origin | "all", Dist>>;
		waitExcludedRetried: number;
		runMs: Figure<Record<Origin | "all", Dist>>;
		uncertainRunMs: Figure<Dist>;
		cancelled: number;
	};
	agentRequests: {
		total: Figure<number>;
		withoutTask: number;
		perTask: Figure<Dist>;
		perGoal: Figure<Dist>;
		runsPerGoal: Figure<Dist>;
	};
	results: Figure<
		Record<Origin, { results: number; oneLine: number; ack: number; ackOutputTokens: number }>
	>;
	interruptions: {
		uncertainNow: Figure<number>;
		uncertainUnreviewed: Figure<number>;
		recoveryReports: Figure<number>;
		requeuedKnown: Figure<number>;
		retried: Figure<number>;
	};
	questions: {
		byState: Figure<Record<string, number>>;
		answerMs: Figure<Dist>;
		openAgeMs: Figure<Dist>;
	};
	tokens: {
		perTask: Figure<Record<string, Dist>>;
		perGoal: Figure<Record<string, Dist>>;
		outsideTasks: Tokens;
	};
	externalGaps: {
		tasksWithLink: Figure<number>;
		gapMs: Figure<Dist>;
		byResumer: Figure<Record<Origin, Dist>>;
		byStatusAtStart: Figure<Record<string, Dist>>;
		openGapMs: Figure<Dist>;
	};
}

export interface SlotUse {
	agent: string;
	project: string | null;
	maxConcurrency: number;
	spanMs: number;
	busyMs: number;
	uncertainBusyMs: number;
	utilisation: Figure<number | null>;
	peakConcurrent: number;
}

export interface BaselineReport {
	file?: string;
	schemaVersion: number;
	range: { since: string; until: string; snapshotNow: string };
	consistency: {
		requestsUsedMismatch: Figure<{ tasks: number; checked: number }>;
		budgetUsedMismatch: Figure<{ goals: number; checked: number }>;
		messagesWithoutKnownAgent: number;
	};
	aggregate: ScopeReport;
	projects: Record<string, ScopeReport>;
	slots: SlotUse[];
}

// ── Build ───────────────────────────────────────────────────────────────────

export interface BaselineOptions {
	since?: string;
	until?: string;
	/** Show project and agent names instead of short ids. */
	names?: boolean;
}

const NO_PROJECT = "(sin proyecto)";

export function computeBaseline(db: DatabaseSync, opts: BaselineOptions = {}): BaselineReport {
	const schemaVersion = Number(
		(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").all()[0] as { v: number | null })
			.v ?? 0,
	);
	const cols = new Set(
		(db.prepare("PRAGMA table_info(agent_messages)").all() as Array<{ name: string }>).map(
			(c) => c.name,
		),
	);
	for (const c of ["usage_json", "cancelled_at", "task_id", "recovery_of", "reviewed_at"])
		if (!cols.has(c)) throw new RefusedError(`schema v${schemaVersion} has no agent_messages.${c}`);

	// ── Labels ──
	const projects = db.prepare("SELECT project_id, name FROM projects").all() as Array<{
		project_id: string;
		name: string;
	}>;
	const agents = db
		.prepare("SELECT name, project_id, max_concurrency, created_at FROM acp_agents")
		.all() as Array<{
		name: string;
		project_id: string | null;
		max_concurrency: number;
		created_at: string;
	}>;
	const projectName = new Map(projects.map((p) => [p.project_id, p.name]));
	const label = (pid: string | null) =>
		pid === null ? NO_PROJECT : opts.names ? (projectName.get(pid) ?? pid) : pid.slice(0, 8);
	const agentProject = new Map(agents.map((a) => [a.name, a.project_id]));
	const agentLabel = (name: string) => {
		if (opts.names) return name;
		const i = [...agentProject.keys()].sort().indexOf(name);
		return i < 0 ? "agent-?" : `agent-${i + 1}`;
	};

	// ── Messages (no text: two booleans computed in SQLite) ──
	const msgs = db
		.prepare(
			`SELECT m.id, m.from_id, m.to_id, m.kind, m.state, m.attempts, m.created_at, m.started_at, m.finished_at,
				m.cancelled_at, m.reviewed_at, m.recovery_of, m.task_id, m.project_id AS project, m.usage_json,
				${ONE_LINE} AS one_line, ${ACK_SQL} AS ack,
				(m.result_text IS NOT NULL AND trim(m.result_text) != '') AS has_result,
				(m.note IS 'requeued by owner') AS requeued_note,
				${cols.has("wait_id") ? "m.wait_id" : "NULL"} AS wait_id
			 FROM agent_messages m ORDER BY m.id`,
		)
		.all() as unknown as MsgRow[];
	for (const m of msgs) if (m.project === null) m.project = agentProject.get(m.to_id) ?? null;

	const stamps = msgs
		.flatMap((m) => [m.created_at, m.finished_at, m.started_at])
		.filter((x): x is string => !!x);
	const nowMs = stamps.length
		? Math.max(...stamps.map((s) => ms(s, "agent_messages")))
		: Date.now();
	const sinceMs = opts.since ? ms(opts.since, "--since") : 0;
	const untilMs = opts.until ? ms(opts.until, "--until") : nowMs;
	const inRange = (t: number) => t >= sinceMs && t <= untilMs;

	// v45 nests up to four levels and keeps each row's root in `root_id`;
	// before it a task had at most a parent, which was the root.
	const hasRootId =
		db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'root_id'").all().length > 0;
	const tasks = db
		.prepare(
			`SELECT id, parent_id, ${hasRootId ? "COALESCE(root_id, id)" : "COALESCE(parent_id, id)"} AS root,
				project_id, status, requests_used, budget_used, created_at FROM tasks`,
		)
		.all() as Array<{
		id: number;
		parent_id: number | null;
		root: number;
		project_id: string;
		status: string;
		requests_used: number;
		budget_used: number;
		created_at: string;
	}>;
	const taskById = new Map(tasks.map((t) => [t.id, t]));
	const rootOf = (id: number) => taskById.get(id)?.root ?? id;
	const byId = new Map(msgs.map((m) => [m.id, m]));

	// ── Consistency: the budget counters against the rows they count ──
	// trg_task_request_counted counts at INSERT an agent's request and (v47) a
	// wait's result delivered from `system` (`wait_id`); since v58 one
	// cancelled with no attempt gives it back (#1094), so it is not a row the
	// counters hold. A mismatch means rows were removed (a deleted topic), a
	// request was cancelled unrun before v58 (no refund then) or the counter
	// drifted: the count is then the counter's, not the rows'.
	const reqRows = new Map<number, number>();
	for (const m of msgs)
		if (
			m.task_id !== null &&
			m.kind === "request" &&
			((m.from_id !== "owner" && m.from_id !== "system") || m.wait_id !== null) &&
			!(m.cancelled_at !== null && m.attempts === 0)
		)
			reqRows.set(m.task_id, (reqRows.get(m.task_id) ?? 0) + 1);
	let reqMismatch = 0;
	const goalRows = new Map<number, number>();
	for (const [tid, n] of reqRows) goalRows.set(rootOf(tid), (goalRows.get(rootOf(tid)) ?? 0) + n);
	for (const t of tasks) if ((reqRows.get(t.id) ?? 0) !== t.requests_used) reqMismatch++;
	let goalMismatch = 0;
	const roots = tasks.filter((t) => t.parent_id === null);
	for (const t of roots) if ((goalRows.get(t.id) ?? 0) !== t.budget_used) goalMismatch++;

	// ── Questions ──
	const questions = db
		.prepare(
			`SELECT q.state, q.created_at, q.answered_at, q.agent, m.project_id AS project
			 FROM agent_questions q LEFT JOIN agent_messages m ON m.id = q.message_id`,
		)
		.all() as Array<{
		state: string;
		created_at: string;
		answered_at: string | null;
		agent: string;
		project: string | null;
	}>;
	for (const q of questions) if (q.project === null) q.project = agentProject.get(q.agent) ?? null;

	// ── External gaps ──
	const links = db
		.prepare("SELECT task_id, kind, created_at FROM task_links WHERE kind IN ('pr', 'external')")
		.all() as Array<{ task_id: number; kind: string; created_at: string }>;
	const firstLink = new Map<number, number>();
	for (const l of links) {
		const t = ms(l.created_at, "task_links.created_at");
		const cur = firstLink.get(l.task_id);
		if (cur === undefined || t < cur) firstLink.set(l.task_id, t);
	}
	const events = db
		.prepare(
			`SELECT task_id, kind, created_at,
				json_extract(data, '$.status') AS created_status,
				json_extract(data, '$.status[1]') AS new_status,
				json_type(data, '$.blockedReason') AS blocked_type,
				json_extract(data, '$.blockedReason[1]') IS NOT NULL AS blocked_now
			 FROM task_events WHERE task_id IN (SELECT task_id FROM task_links WHERE kind IN ('pr', 'external'))
			 ORDER BY id`,
		)
		.all() as Array<{
		task_id: number;
		kind: string;
		created_at: string;
		created_status: string | null;
		new_status: string | null;
		blocked_type: string | null;
		blocked_now: number;
	}>;
	/** The task's status (with `blocked` folded in) at an instant, replayed from its events. */
	const statusAt = (taskId: number, t: number): string => {
		let status = "todo";
		let blocked = false;
		for (const e of events) {
			if (e.task_id !== taskId) continue;
			if (ms(e.created_at, "task_events.created_at") > t) break;
			if (e.kind === "created" && typeof e.created_status === "string") status = e.created_status;
			else if (e.new_status) status = e.new_status;
			if (e.blocked_type === "array") blocked = !!e.blocked_now;
		}
		return blocked && status !== "done" ? "blocked" : status;
	};
	interface Gap {
		taskId: number;
		project: string | null;
		start: number;
		ms: number;
		resumer: Origin | null;
		status: string;
	}
	const gaps: Gap[] = [];
	for (const taskId of firstLink.keys()) {
		const task = taskById.get(taskId);
		if (!task) continue;
		const linked = firstLink.get(taskId) ?? 0;
		const own = msgs
			.filter((m) => m.task_id === taskId && !(m.cancelled_at && !m.started_at))
			.sort((a, b) => ms(a.created_at, "c") - ms(b.created_at, "c"));
		// Walk the messages by creation, keeping the latest end of anything in
		// flight: a gap is a stretch where none of the task's messages waited or ran.
		let busyUntil: number | null = null;
		for (const m of own) {
			const c = ms(m.created_at, "agent_messages.created_at");
			if (busyUntil !== null && c > busyUntil && busyUntil >= linked) {
				const status = statusAt(taskId, busyUntil);
				if (status !== "done")
					gaps.push({
						taskId,
						project: task.project_id,
						start: busyUntil,
						ms: c - busyUntil,
						resumer: originOf(m),
						status,
					});
			}
			const end = m.finished_at ? ms(m.finished_at, "agent_messages.finished_at") : nowMs;
			busyUntil = Math.max(busyUntil ?? end, end);
		}
		// Nothing resumed it (yet): an open gap, if the task is not closed.
		if (busyUntil !== null && busyUntil < nowMs && busyUntil >= linked) {
			const status = statusAt(taskId, nowMs);
			if (status !== "done")
				gaps.push({
					taskId,
					project: task.project_id,
					start: busyUntil,
					ms: nowMs - busyUntil,
					resumer: null,
					status,
				});
		}
	}

	// ── Per scope ──
	const scope = (pred: (project: string | null) => boolean): ScopeReport => {
		const ms_ = msgs.filter(
			(m) => pred(m.project) && inRange(ms(m.created_at, "agent_messages.created_at")),
		);
		const origins: Origin[] = ["person", "agent", "reply", "system"];
		const zero = () => Object.fromEntries(origins.map((o) => [o, 0])) as Record<Origin, number>;
		const byOrigin = zero();
		const wait: Record<Origin | "all", number[]> = {
			person: [],
			agent: [],
			reply: [],
			system: [],
			all: [],
		};
		const run: Record<Origin | "all", number[]> = {
			person: [],
			agent: [],
			reply: [],
			system: [],
			all: [],
		};
		const uncertainRun: number[] = [];
		let retriedOut = 0;
		let cancelled = 0;
		const results = Object.fromEntries(
			origins.map((o) => [o, { results: 0, oneLine: 0, ack: 0, ackOutputTokens: 0 }]),
		) as Record<Origin, { results: number; oneLine: number; ack: number; ackOutputTokens: number }>;
		for (const m of ms_) {
			if (m.cancelled_at) {
				cancelled++;
				continue;
			}
			const o = originOf(m);
			byOrigin[o]++;
			if (m.started_at) {
				const s = ms(m.started_at, "agent_messages.started_at");
				if (m.attempts === 1) {
					const w = s - ms(m.created_at, "agent_messages.created_at");
					wait[o].push(w);
					wait.all.push(w);
				} else retriedOut++;
				if (m.finished_at && (m.state === "done" || m.state === "failed")) {
					const d = ms(m.finished_at, "agent_messages.finished_at") - s;
					run[o].push(d);
					run.all.push(d);
				} else if (m.finished_at && m.state === "uncertain")
					uncertainRun.push(ms(m.finished_at, "agent_messages.finished_at") - s);
			}
			if (m.state === "done" && m.has_result) {
				results[o].results++;
				if (m.one_line) results[o].oneLine++;
				if (m.ack) {
					results[o].ack++;
					results[o].ackOutputTokens += sumModels(m.usage_json).output ?? 0;
				}
			}
		}
		const dists = (r: Record<Origin | "all", number[]>) =>
			Object.fromEntries(Object.entries(r).map(([k, v]) => [k, dist(v)])) as Record<
				Origin | "all",
				Dist
			>;

		// Agent → agent requests, per task and per goal.
		const agentReq = ms_.filter((m) => originOf(m) === "agent");
		const perTask = new Map<number, number>();
		const perGoal = new Map<number, number>();
		const runsPerGoal = new Map<number, number>();
		for (const m of agentReq)
			if (m.task_id !== null) {
				perTask.set(m.task_id, (perTask.get(m.task_id) ?? 0) + 1);
				perGoal.set(rootOf(m.task_id), (perGoal.get(rootOf(m.task_id)) ?? 0) + 1);
			}
		for (const m of ms_)
			if (m.task_id !== null && !m.cancelled_at && m.started_at)
				runsPerGoal.set(rootOf(m.task_id), (runsPerGoal.get(rootOf(m.task_id)) ?? 0) + 1);

		// Tokens per task / goal: sums of model_usage (metrics.ts's one source).
		const tokTask = new Map<number, Counts>();
		const tokGoal = new Map<number, Counts>();
		const outside: Tokens = { reported: 0, missing: 0 };
		for (const m of ms_) {
			if (m.cancelled_at || !m.finished_at) continue;
			const t = m.usage_json ? sumModels(m.usage_json) : null;
			if (m.task_id === null) {
				if (t && Object.keys(t).length) {
					outside.reported++;
					addCounts(outside, t);
				} else outside.missing++;
				continue;
			}
			if (!t || !Object.keys(t).length) continue;
			addCounts(entry(tokTask, m.task_id), t);
			addCounts(entry(tokGoal, rootOf(m.task_id)), t);
		}
		const tokDist = (mp: Map<number, Counts>) =>
			Object.fromEntries(
				COUNTERS.map((k) => [
					k,
					dist([...mp.values()].flatMap((c) => (c[k] === undefined ? [] : [c[k] as number]))),
				]),
			);

		// Interruptions.
		const recoveries = ms_.filter((m) => m.recovery_of !== null);
		const requeuedKnown = new Set<number>();
		for (const r of recoveries) {
			const o = r.recovery_of === null ? undefined : byId.get(r.recovery_of);
			// An `uncertain` row leaves that state only by the person's requeue.
			if (o && o.state !== "uncertain") requeuedKnown.add(o.id);
		}
		for (const m of ms_)
			if (m.requeued_note && (m.state === "pending" || m.state === "running"))
				requeuedKnown.add(m.id);

		// Questions.
		const qs = questions.filter(
			(q) => pred(q.project) && inRange(ms(q.created_at, "agent_questions.created_at")),
		);
		const qStates: Record<string, number> = {};
		for (const q of qs) qStates[q.state] = (qStates[q.state] ?? 0) + 1;

		// Gaps.
		const gs = gaps.filter((g) => pred(g.project) && inRange(g.start));
		const closed = gs.filter((g) => g.resumer !== null);
		const byResumer = Object.fromEntries(
			origins.map((o) => [o, dist(closed.filter((g) => g.resumer === o).map((g) => g.ms))]),
		) as Record<Origin, Dist>;
		const statuses = [...new Set(closed.map((g) => g.status))].sort();

		return {
			runs: {
				byOrigin,
				waitMs: exact(dists(wait), "started_at − created_at, first attempts only"),
				waitExcludedRetried: retriedOut,
				runMs: exact(
					dists(run),
					"finished_at − started_at of done/failed; a retried message: its last attempt",
				),
				uncertainRunMs: est(
					dist(uncertainRun),
					"the end is when the interruption was DETECTED, not when the run stopped",
				),
				cancelled,
			},
			agentRequests: {
				total: exact(agentReq.length),
				withoutTask: agentReq.filter((m) => m.task_id === null).length,
				perTask: exact(dist([...perTask.values()]), "tasks with ≥ 1 agent request"),
				perGoal: exact(dist([...perGoal.values()]), "goals (root tasks) with ≥ 1 agent request"),
				runsPerGoal: exact(
					dist([...runsPerGoal.values()]),
					"every run in the goal's tasks, any origin",
				),
			},
			results: est(
				results,
				`one line; ack = one line ≤ ${ACK_LEN} chars with an acknowledgement word (heuristic)`,
			),
			interruptions: {
				uncertainNow: exact(ms_.filter((m) => m.state === "uncertain").length),
				uncertainUnreviewed: exact(
					ms_.filter((m) => m.state === "uncertain" && !m.reviewed_at).length,
				),
				recoveryReports: exact(
					recoveries.length,
					"interruptions found by a runner restart (interrupt())",
				),
				requeuedKnown: est(
					requeuedKnown.size,
					"LOWER BOUND: a requeue is recorded nowhere; known only when its interruption had a recovery report, or still in flight",
				),
				retried: exact(
					ms_.filter((m) => m.attempts > 1).length,
					"attempts > 1: a release OR a requeue, indistinguishable",
				),
			},
			questions: {
				byState: exact(qStates),
				answerMs: exact(
					dist(
						qs.flatMap((q) =>
							q.answered_at ? [ms(q.answered_at, "a") - ms(q.created_at, "c")] : [],
						),
					),
					"answered_at − created_at",
				),
				openAgeMs: exact(
					dist(qs.filter((q) => q.state === "open").map((q) => nowMs - ms(q.created_at, "c"))),
				),
			},
			tokens: {
				perTask: exact(
					tokDist(tokTask),
					"model_usage summed per task (tasks with ≥ 1 reported run)",
				),
				perGoal: exact(tokDist(tokGoal), "model_usage summed over the goal's tasks"),
				outsideTasks: outside,
			},
			externalGaps: {
				tasksWithLink: exact(
					new Set(gs.map((g) => g.taskId)).size,
					"tasks with a pr/external link and ≥ 1 gap",
				),
				gapMs: est(
					dist(closed.map((g) => g.ms)),
					"idle stretch of a linked task (nothing waiting or running) until the next message; attribution to the external event is NOT recorded",
				),
				byResumer: est(byResumer, "who sent the message that resumed it"),
				byStatusAtStart: est(
					Object.fromEntries(
						statuses.map((s) => [s, dist(closed.filter((g) => g.status === s).map((g) => g.ms))]),
					),
					"task status replayed from task_events at the gap's start",
				),
				openGapMs: est(
					dist(gs.filter((g) => g.resumer === null).map((g) => g.ms)),
					"not resumed by the snapshot's end",
				),
			},
		};
	};

	const projectKeys = [
		...new Set([...msgs.map((m) => m.project), ...tasks.map((t) => t.project_id)]),
	];
	const perProject: Record<string, ScopeReport> = {};
	for (const p of projectKeys.sort((a, b) => label(a).localeCompare(label(b))))
		perProject[label(p)] = scope((x) => x === p);

	// ── Slot use per agent ──
	const slots: SlotUse[] = agents
		.map((a) => {
			const start = Math.max(sinceMs, ms(a.created_at, "acp_agents.created_at"));
			const span = Math.max(0, untilMs - start);
			let busy = 0;
			let uncertainBusy = 0;
			const edges: Array<[number, number]> = [];
			for (const m of msgs) {
				if (m.to_id !== a.name || !m.started_at) continue;
				const s = ms(m.started_at, "agent_messages.started_at");
				const e =
					m.finished_at && m.state !== "running" && m.state !== "pending"
						? ms(m.finished_at, "f")
						: nowMs;
				const o = Math.max(0, Math.min(e, untilMs) - Math.max(s, start));
				if (!o) continue;
				if (m.state === "uncertain") uncertainBusy += o;
				else busy += o;
				edges.push([Math.max(s, start), 1], [Math.min(e, untilMs), -1]);
			}
			edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
			let cur = 0;
			let peak = 0;
			for (const [, d] of edges) {
				cur += d;
				peak = Math.max(peak, cur);
			}
			const cap = span * a.max_concurrency;
			return {
				agent: agentLabel(a.name),
				project: label(a.project_id),
				maxConcurrency: a.max_concurrency,
				spanMs: span,
				busyMs: busy,
				uncertainBusyMs: uncertainBusy,
				utilisation: est(
					cap ? busy / cap : null,
					"busy (done/failed/running, last attempts) ÷ (range × CURRENT max_concurrency); container downtime counts as capacity",
				),
				peakConcurrent: peak,
			};
		})
		.sort((x, y) => x.project.localeCompare(y.project) || x.agent.localeCompare(y.agent));

	return {
		schemaVersion,
		range: {
			since: new Date(sinceMs).toISOString(),
			until: new Date(untilMs).toISOString(),
			snapshotNow: new Date(nowMs).toISOString(),
		},
		consistency: {
			requestsUsedMismatch: exact(
				{ tasks: reqMismatch, checked: tasks.length },
				"tasks.requests_used vs the agent-request rows that name the task (all time)",
			),
			budgetUsedMismatch: exact(
				{ goals: goalMismatch, checked: roots.length },
				"tasks.budget_used vs the agent-request rows of the goal's tasks (all time)",
			),
			messagesWithoutKnownAgent: msgs.filter((m) => !agentProject.has(m.to_id)).length,
		},
		aggregate: scope(() => true),
		projects: perProject,
		slots,
	};
}

function sumModels(raw: string | null): Counts {
	const models = raw ? modelUsageOf(raw) : null;
	const out: Counts = {};
	if (models) for (const c of models.values()) addCounts(out, c);
	return out;
}

function entry(map: Map<number, Counts>, key: number): Counts {
	const c = map.get(key) ?? {};
	map.set(key, c);
	return c;
}

function addCounts(into: Counts, c: Counts): void {
	for (const k of COUNTERS) if (c[k] !== undefined) into[k] = (into[k] ?? 0) + (c[k] as number);
}

// ── Text report ─────────────────────────────────────────────────────────────

const fmtMs = (v: number | null) => {
	if (v === null) return "—";
	const s = v / 1000;
	if (s < 60) return `${s.toFixed(1)}s`;
	if (s < 3600) return `${(s / 60).toFixed(1)}min`;
	if (s < 86_400) return `${(s / 3600).toFixed(1)}h`;
	return `${(s / 86_400).toFixed(1)}d`;
};
const q = (f: { quality: Quality }) => (f.quality === "exact" ? "EXACT" : "EST");
const dms = (d: Dist) =>
	`n=${d.n} p50=${fmtMs(d.p50)} p90=${fmtMs(d.p90)} max=${fmtMs(d.max)} sum=${fmtMs(d.n ? d.sum : null)}`;
const dn = (d: Dist) =>
	`n=${d.n} p50=${d.p50 ?? "—"} p90=${d.p90 ?? "—"} max=${d.max ?? "—"} sum=${d.sum}`;

function formatScope(name: string, s: ScopeReport): string[] {
	const out = [`## ${name}`];
	const r = s.runs;
	out.push(
		`runs by origin: ${Object.entries(r.byOrigin)
			.map(([k, v]) => `${k}=${v}`)
			.join(" ")} (cancelled ${r.cancelled})`,
	);
	for (const k of ["all", "person", "agent", "reply", "system"] as const) {
		out.push(`  wait[${k}] ${q(r.waitMs)} ${dms(r.waitMs.value[k])}`);
		out.push(`  run [${k}] ${q(r.runMs)} ${dms(r.runMs.value[k])}`);
	}
	out.push(`  wait: ${r.waitExcludedRetried} retried messages left out`);
	out.push(`  uncertain run ${q(r.uncertainRunMs)} ${dms(r.uncertainRunMs.value)}`);
	const a = s.agentRequests;
	out.push(`agent→agent requests ${q(a.total)} ${a.total.value} (without task ${a.withoutTask})`);
	out.push(`  per task ${dn(a.perTask.value)}`);
	out.push(`  per goal ${dn(a.perGoal.value)}`);
	out.push(`  runs per goal ${dn(a.runsPerGoal.value)}`);
	out.push(
		`results ${q(s.results)}: ${Object.entries(s.results.value)
			.map(
				([k, v]) =>
					`${k} ${v.results} (one-line ${v.oneLine}, ack ${v.ack}, ack output tokens ${v.ackOutputTokens})`,
			)
			.join(" · ")}`,
	);
	const i = s.interruptions;
	out.push(
		`interruptions: uncertain ${i.uncertainNow.value} (unreviewed ${i.uncertainUnreviewed.value}) EXACT · recovery reports ${i.recoveryReports.value} EXACT · requeued ≥ ${i.requeuedKnown.value} EST · attempts>1 ${i.retried.value} EXACT`,
	);
	const qq = s.questions;
	out.push(
		`questions EXACT: ${
			Object.entries(qq.byState.value)
				.map(([k, v]) => `${k}=${v}`)
				.join(" ") || "none"
		}`,
	);
	out.push(`  time to answer ${dms(qq.answerMs.value)}`);
	out.push(`  open, age ${dms(qq.openAgeMs.value)}`);
	for (const [k, d] of Object.entries(s.tokens.perGoal.value))
		out.push(`tokens/goal ${k} EXACT ${dn(d)}`);
	for (const [k, d] of Object.entries(s.tokens.perTask.value))
		out.push(`tokens/task ${k} EXACT ${dn(d)}`);
	out.push(
		`tokens outside tasks: reported ${s.tokens.outsideTasks.reported} missing ${s.tokens.outsideTasks.missing}`,
	);
	const g = s.externalGaps;
	out.push(`external gaps EST: tasks ${g.tasksWithLink.value}`);
	out.push(`  gap ${dms(g.gapMs.value)}`);
	for (const [k, d] of Object.entries(g.byResumer.value))
		if (d.n) out.push(`  resumed by ${k} ${dms(d)}`);
	for (const [k, d] of Object.entries(g.byStatusAtStart.value))
		out.push(`  status at start ${k} ${dms(d)}`);
	out.push(`  open (not resumed) ${dms(g.openGapMs.value)}`);
	return out;
}

export function formatBaseline(r: BaselineReport): string {
	const out = [
		`# Etapa 5 baseline${r.file ? ` — ${r.file}` : ""}`,
		`schema v${r.schemaVersion} · range ${r.range.since} → ${r.range.until} · snapshot now ${r.range.snapshotNow}`,
		`consistency: requests_used mismatch ${r.consistency.requestsUsedMismatch.value.tasks}/${r.consistency.requestsUsedMismatch.value.checked} tasks · budget_used mismatch ${r.consistency.budgetUsedMismatch.value.goals}/${r.consistency.budgetUsedMismatch.value.checked} goals · messages to a deleted agent ${r.consistency.messagesWithoutKnownAgent}`,
		"",
		...formatScope("aggregate", r.aggregate),
	];
	for (const [name, s] of Object.entries(r.projects))
		out.push("", ...formatScope(`project ${name}`, s));
	out.push("", "## slots (EST)");
	for (const s of r.slots)
		out.push(
			`  ${s.project} ${s.agent} cap ${s.maxConcurrency}: busy ${fmtMs(s.busyMs)} of ${fmtMs(s.spanMs)} → ${s.utilisation.value === null ? "—" : `${(s.utilisation.value * 100).toFixed(1)}%`} · uncertain ${fmtMs(s.uncertainBusyMs)} · peak ${s.peakConcurrent}`,
		);
	return out.join("\n");
}

// ── CLI ─────────────────────────────────────────────────────────────────────

export class RefusedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RefusedError";
	}
}

/** Opens a closed copy read-only; a live file (with a `-wal`) is refused. */
export function openCopy(file: string, exists: (p: string) => boolean): DatabaseSync {
	if (!exists(file)) throw new RefusedError(`${file}: not found`);
	if (exists(`${file}-wal`))
		throw new RefusedError(
			`${file}-wal exists: use a backup's db.sqlite or a restored copy, not a live database`,
		);
	return openSnapshot(file);
}

export function parseArgs(argv: string[]): { file: string; json: boolean } & BaselineOptions {
	const out: { file?: string; json: boolean } & BaselineOptions = { json: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--json") out.json = true;
		else if (a === "--names") out.names = true;
		else if (a === "--since" || a === "--until") {
			const v = argv[++i];
			if (!v || Number.isNaN(Date.parse(v))) throw new RefusedError(`${a} needs an ISO date`);
			out[a === "--since" ? "since" : "until"] = new Date(v).toISOString();
		} else if (!out.file && !a.startsWith("--")) out.file = a;
		else throw new RefusedError(`unknown argument ${a}`);
	}
	if (!out.file)
		throw new RefusedError(
			"usage: db:baseline -- <db.sqlite> [--since ISO] [--until ISO] [--json] [--names]",
		);
	return out as { file: string; json: boolean } & BaselineOptions;
}

/* c8 ignore start — argv shell */
if (typeof require !== "undefined" && require.main === module) {
	try {
		const args = parseArgs(process.argv.slice(2));
		const { existsSync } = require("node:fs") as typeof import("node:fs");
		const db = openCopy(path.resolve(args.file), existsSync);
		const report = { file: path.basename(args.file), ...computeBaseline(db, args) };
		db.close();
		process.stdout.write(
			`${args.json ? JSON.stringify(report, null, 2) : formatBaseline(report)}\n`,
		);
	} catch (err) {
		// Refusals are this tool's words. Every statement here is fixed and binds
		// no value, so an SQLite error names a column or table, not a row.
		process.stderr.write(
			`baseline: REFUSED — ${err instanceof RefusedError ? err.message : `unexpected ${(err as Error)?.name ?? "error"}: ${(err as Error)?.message?.slice(0, 200)}`}\n`,
		);
		process.exit(2);
	}
}
/* c8 ignore stop */
