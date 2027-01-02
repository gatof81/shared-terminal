/**
 * acp/tasks.ts — tasks (v29, issue #794 §2–§4): what a project's agents are
 * working on. A ROOT (`parent_id` NULL) is a goal — created for one request of
 * the person, at most one per request — or a loose task; it carries the
 * coordinator. A CHILD hangs from a root (one level, enforced by the creating
 * statement) and uses its root's coordinator. A conversation creates no task
 * and a task creates no worktree: a work is only linked.
 *
 * `status` is what was DECLARED (todo / doing / review / done). What is really
 * going on is derived on read from the messages, questions and linked works
 * (DERIVED STATE below) and never written over it.
 *
 * Who may do what (the token says who the caller is, never the body):
 * - the person: everything, in any of their projects;
 * - an agent: only tasks of its own project — any other, like a missing one,
 *   is the same 404;
 *   - the coordinator (of the root): create children, title/description,
 *     assign (assignee, reviewer), priority, dependencies, hand the goal over;
 *   - the assignee: move its task between todo/doing/review, block/unblock,
 *     link a work, a PR or an external wait;
 *   - `done` (and reopening a done task): an agent that is NOT the assignee
 *     and is the task's reviewer or the coordinator. The assignee never.
 *   No state grants anything else.
 *
 * Every write names the `version` it was decided on: `UPDATE … WHERE version
 * = ?`, else 409 `stale` with the current row. A write whose permission came
 * from being the coordinator of a child's root also requires the root still
 * to have that coordinator, in the same statement. History (`task_events`)
 * is written by the v29 triggers in the statement that made each change (and,
 * for a request refused by a budget, by the one INSERT that records it).
 *
 * DERIVED STATE (`state` on every task the API shows) is read, never stored:
 * the task's messages running / queued / interrupted and not reviewed, the
 * open questions asked while working on them, its linked works' states, its
 * budgets — and what contradicts the declared status (a `done` task with a
 * run, a queued message, an active work or an open question). After a
 * reassignment there is no cancellation: a run of someone other than the
 * assignee still going is reported as `previousRunActive`, with whose it is.
 * A page derives all its tasks in four statements, each by the task.
 */

import { dbQuery } from "../db.js";
import {
	type AcpAgents,
	type AgentRow,
	type BudgetError,
	encargoNoImplementation,
	type MessageRow,
} from "./agents.js";
import { budgetWarn, budgetWarnSql, spendOf } from "./budgets.js";
import type { ContextFacts } from "./contextBlock.js";
import {
	actionability,
	agentBusySql,
	type ContinuationMode,
	effectiveContinuation,
	type NotActionable,
	nextFor,
} from "./continuation.js";
import { automationStop, ExternalWaits } from "./externalWaits.js";
import { sumTokens } from "./metrics.js";
import { redactorFor } from "./projectSecrets.js";
import { AcpRefusal } from "./refusal.js";
import { closingWaits, waitView } from "./waitRow.js";
import { WORK_ID_RE, type WorkRow } from "./works.js";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** A child `c` closed as done — approved, not discarded: what makes a container closable by its assignee. */
const APPROVED_CHILD_SQL = "c.status = 'done' AND c.resolution = 'done'";
const TITLE_MAX = 200;
const DESCRIPTION_MAX = 8000;
const REASON_MAX = 500;
const EXTERNAL_MAX = 200;
/** Board pages: open tasks by id, done ones newest first. */
// ≤ 200 tasks a page in all (#794, precisions §7): no cap on tasks per project.
const OPEN_PAGE = 150;
const DONE_PAGE = 50;
const CHILDREN_MAX = 500;
const EVENTS_MAX = 200;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching controls is the point
const UNSAFE_LINE_RE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: newlines and tabs are allowed in a description
const UNSAFE_TEXT_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
const PR_RE = /^(?:\d{1,9}|https:\/\/[^\s]{1,300})$/;
const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type TaskStatus = "todo" | "doing" | "review" | "done";
type TaskPriority = "low" | "normal" | "high";
type TaskType = "epic" | "story" | "task" | "bug";
type Resolution = "done" | "wontdo" | "duplicate";
type LinkKind = "work" | "pr" | "dep" | "external" | "relates" | "duplicates";
const STATUSES: readonly TaskStatus[] = ["todo", "doing", "review", "done"];
const PRIORITIES: readonly TaskPriority[] = ["low", "normal", "high"];
const TYPES: readonly TaskType[] = ["epic", "story", "task", "bug"];
const RESOLUTIONS: readonly Resolution[] = ["done", "wontdo", "duplicate"];
const LINK_KINDS: readonly LinkKind[] = ["work", "pr", "dep", "external", "relates", "duplicates"];
/** Links whose `ref` is another element of the project. */
const TASK_REF_KINDS: readonly LinkKind[] = ["dep", "relates", "duplicates"];
/** epic > story > task > bug: a parent's rank is strictly greater (v45). */
const RANK: Record<TaskType, number> = { epic: 4, story: 3, task: 2, bug: 1 };
/** Rows a subtree read takes at most (`tree`, the tokens of `show`). */
const SUBTREE_MAX = 500;
/** Messages whose tokens a subtree read sums at most. */
const TOKEN_ROWS_MAX = 2000;
/** Open descendants a 409 `open-children` lists at most. */
const OPEN_CHILDREN_MAX = 50;
/** The open goals Resumen reads at most (`goals`); `total` says how many there are. */
const GOALS_MAX = 100;

interface TaskRow {
	id: number;
	owner_user_id: string;
	project_id: string;
	parent_id: number | null;
	type: TaskType;
	/** The root (v45); NULL only on a root's RETURNING, before `trg_task_root` ran: its own id. */
	root_id: number | null;
	title: string;
	description: string;
	assignee: string | null;
	reviewer: string | null;
	coordinator: string | null;
	priority: TaskPriority;
	status: TaskStatus;
	blocked_reason: string | null;
	version: number;
	origin_key: string | null;
	origin_message_id: number | null;
	conversation_id: string | null;
	budget_limit: number | null;
	budget_used: number;
	requests_used: number;
	/** This task's own cap of agent requests; NULL = ACP_TASK_BUDGET. */
	requests_limit: number | null;
	/** A root's limit its 80 % push went out for (v59, acp/budgets.ts). */
	budget_warned_limit?: number | null;
	/** A root's limit the person said «Está bien así» to (v59). */
	budget_warn_dismissed_limit?: number | null;
	created_by: string;
	updated_by: string;
	created_at: string;
	updated_at: string;
	done_at: string | null;
	done_by: string | null;
	resolution: Resolution | null;
	duplicate_of: number | null;
	archived_at: string | null;
	/** The agent's note (v53, `st task note`): what only it knows — unverified. */
	agent_note?: string | null;
	agent_note_at?: string | null;
	agent_note_by?: string | null;
	/** The message that was running when it was written. */
	agent_note_message?: number | null;
}

const rootOf = (t: TaskRow) => t.root_id ?? t.id;

interface LinkRow {
	owner_user_id: string;
	task_id: number;
	kind: LinkKind;
	ref: string;
	created_by: string;
	created_at: string;
}

interface EventRow {
	id: number;
	owner_user_id: string;
	task_id: number;
	actor: string;
	kind: string;
	data: string | null;
	created_at: string;
}

/** Who is calling: the person, or an agent (its credential). */
export type TaskActor = { kind: "owner" } | { kind: "agent"; agent: AgentRow; key: string };

/** A refusal with its HTTP status, error code and what the caller needs to act on it. */
export class TaskError extends AcpRefusal {}

interface Activity {
	kind: "running" | "queued" | "uncertain" | "waitOwner" | "work" | "externalWait";
	agent: string;
	conversationId: string | null;
	since: string | null;
	messageId?: number;
	questionId?: number;
	workId?: string;
	/**
	 * `running` / `queued` (#526, ux-detalle §4.3 a): who started this run — a
	 * continuation (its structured codes, never its text) or whoever asked.
	 */
	startedBy?:
		| { kind: "continuation"; event: string | null; reasonCode: string | null; ref: string | null }
		| { kind: "request"; from: string };
	/** `externalWait`: what the task waits for outside (externalWaits.ts) and what was last seen. */
	wait?: {
		id: number;
		kind: string;
		ref: string;
		declaredSha: string | null;
		headSha: string | null;
		checkedAt: string | null;
		observed: unknown;
		automation: string;
		readState: string | null;
	};
}

/**
 * An element with children, over its LEAF descendants (v45, computed on read,
 * never written): total, done (any resolution), doing (doing or review),
 * blocked (a blocked reason or a dependency not done); over all of them: open
 * bugs, those with something waiting for the person (an open question, an
 * interruption nobody reviewed, a review with no reviewer), and the agent
 * requests of the subtree, its own included.
 */
interface Progress {
	total: number;
	done: number;
	doing: number;
	blocked: number;
	openBugs: number;
	awaitingOwner: number;
	requestsUsed: number;
}

/** Derived on read (never stored): see AcpTasks.derive. */
interface Derived {
	activity: Activity[];
	contradiction: string | null;
	dependencies: Array<{
		taskId: number;
		title: string | null;
		status: TaskStatus | null;
		resolution: Resolution | null;
	}>;
	previousRunActive: Array<{ messageId: number; agent: string }>;
	/** `warn`: at 80 % and not spent (acp/budgets.ts) — the client never computes it. */
	taskBudget: { used: number; limit: number; exhausted: boolean; warn: boolean };
	budget: { used: number; limit: number; exhausted: boolean; warn: boolean } | null;
	/** Only on an element with children. */
	progress?: Progress;
	/**
	 * #520 (ux-detalle §4.3 b): why nobody goes on with it by itself — only on a
	 * task or bug in todo/doing. `reason`: acp/continuation.ts's NotActionable,
	 * else `assignee-busy` (its agent runs or has something queued), else the
	 * project's effective continuity: `off`, `observe` or `ready` (it is next).
	 */
	continuation?: TaskContinuation;
}

/**
 * `held` also says which held continuation and why (#526, «Ahora»: «… su
 * continuación retenida (‹motivo corto›) · Pendientes ›»).
 */
interface TaskContinuation {
	reason: ContinuationReason;
	detail: number | null;
	heldReason?: string | null;
	waitId?: number;
}

type ContinuationReason = NotActionable | "assignee-busy" | "off" | "observe" | "ready";

/** Who started a run (#526): a continuation's codes from its `wait_json`, else whoever asked. */
function startedByOf(m: { from_id: string; wait_json: string | null }): Activity["startedBy"] {
	if (m.from_id === "system" && m.wait_json) {
		try {
			const w = JSON.parse(m.wait_json) as Record<string, unknown>;
			if (w.kind === "continuation") {
				const s = (v: unknown) => (typeof v === "string" ? v : null);
				return {
					kind: "continuation",
					event: s(w.event),
					reasonCode: s(w.reasonCode),
					ref: s(w.ref),
				};
			}
		} catch {}
	}
	return { kind: "request", from: m.from_id };
}

export function taskView(t: TaskRow, links?: LinkRow[], derived?: Derived) {
	return {
		id: t.id,
		projectId: t.project_id,
		parentId: t.parent_id,
		rootId: rootOf(t),
		type: t.type,
		title: t.title,
		description: t.description,
		assignee: t.assignee,
		reviewer: t.reviewer,
		coordinator: t.coordinator,
		priority: t.priority,
		status: t.status,
		blockedReason: t.blocked_reason,
		version: t.version,
		originKey: t.origin_key,
		originMessageId: t.origin_message_id,
		conversationId: t.conversation_id,
		budget: t.parent_id === null ? { limit: t.budget_limit, used: t.budget_used } : null,
		requestsUsed: t.requests_used,
		createdBy: t.created_by,
		updatedBy: t.updated_by,
		createdAt: t.created_at,
		updatedAt: t.updated_at,
		doneAt: t.done_at,
		doneBy: t.done_by,
		resolution: t.resolution,
		duplicateOf: t.duplicate_of,
		archivedAt: t.archived_at,
		note: t.agent_note
			? {
					text: t.agent_note,
					at: t.agent_note_at ?? null,
					by: t.agent_note_by ?? null,
					messageId: t.agent_note_message ?? null,
				}
			: null,
		...(derived ?? {}),
		...(links
			? {
					links: links
						.filter((l) => l.task_id === t.id)
						.map((l) => ({
							kind: l.kind,
							ref: l.ref,
							createdBy: l.created_by,
							createdAt: l.created_at,
						})),
				}
			: {}),
	};
}

function eventView(e: EventRow) {
	let data: unknown = null;
	try {
		data = e.data ? JSON.parse(e.data) : null;
	} catch {
		data = null;
	}
	return { id: e.id, actor: e.actor, kind: e.kind, data, at: e.created_at };
}

// ── Validation ─────────────────────────────────────────────────────────────

function line(v: unknown, max: number, code: string): string {
	if (typeof v !== "string") throw new TaskError(400, code);
	const t = v.normalize("NFC").trim();
	if (t.length === 0 || [...t].length > max || UNSAFE_LINE_RE.test(t))
		throw new TaskError(400, code);
	return t;
}

function text(v: unknown): string {
	if (v === undefined || v === null) return "";
	if (typeof v !== "string") throw new TaskError(400, "invalid-description");
	const t = v.normalize("NFC").trim();
	if ([...t].length > DESCRIPTION_MAX || UNSAFE_TEXT_RE.test(t))
		throw new TaskError(400, "invalid-description");
	return t;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], code: string): T {
	if (typeof v !== "string" || !list.includes(v as T))
		throw new TaskError(400, code, { allowed: list });
	return v as T;
}

/**
 * The body, with an agent's free text (title, description, blocked reason)
 * redacted of the owner's secret values (#892) before it is validated and stored.
 */
async function agentText(
	ownerUserId: string,
	actor: TaskActor,
	body: unknown,
): Promise<Record<string, unknown>> {
	const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
	if (actor.kind !== "agent") return b;
	const redact = await redactorFor(ownerUserId);
	const out = { ...b };
	for (const k of ["title", "description", "blockedReason"])
		if (typeof out[k] === "string") out[k] = redact(out[k] as string);
	return out;
}

// ── The agent's note (v53, Etapa 6 spec v2 §3) ───────────────────────────
/** A note is at most this long, in bytes (what the [st-contexto] block can carry). */
const NOTE_MAX_BYTES = 2048;
/** Its three fixed sections, each a line that starts with its name. */
const NOTE_SECTIONS = ["Decisiones", "Descartado", "Próximo paso"] as const;
const sectionRe = (name: string) => new RegExp(`(^|\\n)[\\s#*_-]*${name}\\b`, "iu");

/**
 * A note as written: required, ≤ NOTE_MAX_BYTES, with the three sections, and
 * an agent's text through `redactSecrets` (ACP_AGENTS §4d) before it is stored.
 */
async function noteText(ownerUserId: string, actor: TaskActor, v: unknown): Promise<string> {
	if (typeof v !== "string" || !v.trim())
		throw new TaskError(400, "note-required", { sections: NOTE_SECTIONS });
	const text = v.trim();
	const bytes = Buffer.byteLength(text, "utf8");
	if (bytes > NOTE_MAX_BYTES)
		throw new TaskError(413, "note-too-large", { maxBytes: NOTE_MAX_BYTES, bytes });
	const missing = NOTE_SECTIONS.filter((name) => !sectionRe(name).test(text));
	if (missing.length) throw new TaskError(400, "note-sections", { missing });
	return actor.kind === "agent" ? (await redactorFor(ownerUserId))(text) : text;
}

const actorName = (a: TaskActor) => (a.kind === "owner" ? "owner" : a.agent.name);

/** A type's rank: a parent's is strictly greater than its child's (v45's triggers hold the same rule). */
const RANK_SQL = (x: string) =>
	`(CASE ${x} WHEN 'epic' THEN 4 WHEN 'story' THEN 3 WHEN 'task' THEN 2 ELSE 1 END)`;

/**
 * Who CONTROLS an element (v45, the coordinator's powers: create children,
 * title, description, priority, assign, links between elements), as SQL:
 * agent `me` is the coordinator of the root `root`, or the assignee of an
 * epic or story among `start` and its ancestors — a delegated epic or story
 * is run by its assignee inside its subtree. For an element, `start` is its
 * parent (a root: NULL, only its coordinator); for a new child, the parent.
 * Each argument is an SQL expression; the same text guards the writes, so an
 * authority taken away between the read and the write stops the write.
 */
function ctlSql(start: string, root: string, me: string, owner: string): string {
	return `((SELECT r.coordinator FROM tasks r WHERE r.id = ${root} AND r.owner_user_id = ${owner}) IS ${me}
		OR EXISTS (WITH RECURSIVE up(id) AS (SELECT ${start} UNION ALL
				SELECT u.parent_id FROM up CROSS JOIN tasks u ON u.id = up.id WHERE u.parent_id IS NOT NULL)
			SELECT 1 FROM up CROSS JOIN tasks a ON a.id = up.id
			WHERE a.owner_user_id = ${owner} AND a.assignee = ${me} AND a.type IN ('epic', 'story')))`;
}

/** SQL: element `id` is blocked by a `dep` not done yet (#396). */
function openDepSql(id: string, owner: string): string {
	return `EXISTS (SELECT 1 FROM task_links l CROSS JOIN tasks o ON o.id = CAST(l.ref AS INTEGER)
		WHERE l.task_id = ${id} AND l.kind = 'dep' AND l.owner_user_id = ${owner} AND o.status != 'done')`;
}

/** SQL: element `id` has a descendant not done. */
function openBelowSql(id: string, owner: string): string {
	return `EXISTS (WITH RECURSIVE sub(id) AS (SELECT c.id FROM tasks c WHERE c.owner_user_id = ${owner} AND c.parent_id = ${id}
			UNION ALL SELECT c.id FROM sub CROSS JOIN tasks c ON c.owner_user_id = ${owner} AND c.parent_id = sub.id)
		SELECT 1 FROM sub CROSS JOIN tasks d ON d.id = sub.id WHERE d.status != 'done')`;
}

/** Every task has a project: an agent in none has no tasks to see or make (409, not a 404). */
function noProject(a: TaskActor): void {
	if (a.kind === "agent" && a.agent.project_id === null) throw new TaskError(409, "no-project");
}

/**
 * The consumption a move took from one root to another, from the rows its
 * statement returned: the moved subtree plus the two roots — each root
 * outside the subtree is left out (a root that moves is in it).
 */
function subtreeUsed(rows: TaskRow[], oldRoot: number, newRoot: number, moved: number): number {
	const outside = new Set([oldRoot, newRoot].filter((x) => x !== moved));
	return rows.filter((x) => !outside.has(x.id)).reduce((n, x) => n + x.requests_used, 0);
}

// ── Tasks ──────────────────────────────────────────────────────────────────

export class AcpTasks {
	constructor(
		private readonly acp: AcpAgents,
		private readonly works: { get(ownerUserId: string, id: string): Promise<WorkRow | null> },
	) {}

	private publish(row: TaskRow, links?: LinkRow[]): void {
		this.acp.emit(row.owner_user_id, { type: "task", task: taskView(row, links) });
	}

	private async row(ownerUserId: string, id: number): Promise<TaskRow | null> {
		const r = await dbQuery<TaskRow>("SELECT * FROM tasks WHERE id = ? AND owner_user_id = ?", [
			id,
			ownerUserId,
		]);
		return r.results[0] ?? null;
	}

	/**
	 * What the [st-contexto] block says of a task (acp/contextBlock.ts): the
	 * row, its parent, PRs, open dependencies and open waits — by primary key
	 * and by the task's own links.
	 */
	async contextFacts(ownerUserId: string, taskId: number): Promise<ContextFacts["task"]> {
		const t = await this.row(ownerUserId, taskId);
		if (!t) return null;
		const [parent, links, waits] = await Promise.all([
			t.parent_id === null ? null : this.row(ownerUserId, t.parent_id),
			this.linksOf(ownerUserId, [t.id]),
			new ExternalWaits(this.acp).openOfTasks(ownerUserId, [t.id]),
		]);
		const depIds = links.filter((l) => l.kind === "dep").map((l) => Number(l.ref));
		// One read by primary key per dependency (a task has few): a list read
		// lets the planner pick a range of the owner's tasks or a scan.
		const deps = (await Promise.all(depIds.map((d) => this.row(ownerUserId, d)))).flatMap((d) =>
			d && d.status !== "done" ? [{ id: d.id, title: d.title, status: d.status }] : [],
		);
		return {
			id: t.id,
			type: t.type,
			status: t.status,
			title: t.title,
			assignee: t.assignee,
			reviewer: t.reviewer,
			blockedReason: t.blocked_reason,
			parent: parent ? { id: parent.id, type: parent.type, title: parent.title } : null,
			prs: links.filter((l) => l.kind === "pr").map((l) => l.ref),
			openDeps: deps,
			waits: waits.map((w) => ({ id: w.id, kind: w.kind, ref: w.ref })),
			note: t.agent_note
				? {
						text: t.agent_note,
						at: t.agent_note_at ?? null,
						by: t.agent_note_by ?? null,
						messageId: t.agent_note_message ?? null,
					}
				: null,
		};
	}

	/**
	 * The task if the caller may see it: the person's, or one of the calling
	 * agent's project. `read`: also one of a project the Manager may read (8B,
	 * L2/L3) — only the read routes pass it; every write keeps the agent's own
	 * project (N3: reading never gives writing).
	 */
	async visible(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		read = false,
	): Promise<TaskRow | null> {
		const n = typeof id === "string" && /^\d{1,15}$/.test(id) ? Number(id) : id;
		if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0) return null;
		const t = await this.row(ownerUserId, n);
		if (!t) return null;
		if (
			actor.kind === "agent" &&
			(actor.agent.project_id === null || t.project_id !== actor.agent.project_id) &&
			!(read && (await this.acp.readableProject(actor.agent, t.project_id)) !== null)
		)
			return null;
		return t;
	}

	private async mustSee(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		read = false,
	): Promise<TaskRow> {
		noProject(actor);
		const t = await this.visible(ownerUserId, actor, id, read);
		if (!t) throw new TaskError(404, "task-not-found");
		return t;
	}

	/** An agent of the project by name (`@` optional), or null when `v` is null. */
	private async member(ownerUserId: string, projectId: string, v: unknown, field: string) {
		if (v === null) return null;
		const name = typeof v === "string" ? v.replace(/^@/, "") : "";
		const a = name ? await this.acp.byName(ownerUserId, name) : null;
		if (!a || a.project_id !== projectId)
			throw new TaskError(400, "not-in-project", { field, agent: name });
		return a.name;
	}

	/** `name` was ever this task's assignee: its history (created / assigned), read by the task. */
	private async wasAssignee(t: TaskRow, name: string): Promise<boolean> {
		const r = await dbQuery(
			`SELECT 1 FROM task_events WHERE owner_user_id = ? AND task_id = ?
			 AND ((kind = 'created' AND json_extract(data, '$.assignee') = ?)
				OR (json_extract(data, '$.assignee[0]') = ? OR json_extract(data, '$.assignee[1]') = ?))
			 LIMIT 1`,
			[t.owner_user_id, t.id, name, name, name],
		);
		return r.results.length > 0;
	}

	/** Whether agent `me` controls the children of `start` in the tree of `root` (`ctlSql`). */
	private async controls(
		ownerUserId: string,
		me: string,
		start: number | null,
		root: number,
	): Promise<boolean> {
		const r = await dbQuery<{ ok: number }>(`SELECT ${ctlSql("?3", "?2", "?4", "?1")} AS ok`, [
			ownerUserId,
			root,
			start,
			me,
		]);
		return Boolean(r.results[0]?.ok);
	}

	/** Agent `me` controls element `t` (its parent's subtree, or its own root). */
	private controlsTask(t: TaskRow, me: string | null): Promise<boolean> {
		if (me === null) return Promise.resolve(false);
		return this.controls(t.owner_user_id, me, t.parent_id, rootOf(t));
	}

	/** The descendants of `t` not done yet (the 409 `open-children` list), shallowest first. */
	private async openDescendants(t: TaskRow) {
		const r = await dbQuery<{ id: number; type: TaskType; title: string; status: TaskStatus }>(
			`WITH RECURSIVE sub(id, depth) AS (SELECT c.id, 1 FROM tasks c WHERE c.owner_user_id = ?1 AND c.parent_id = ?2
				UNION ALL SELECT c.id, sub.depth + 1 FROM sub CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = sub.id)
			 SELECT d.id, d.type, d.title, d.status FROM sub CROSS JOIN tasks d ON d.id = sub.id
			 WHERE d.status != 'done' ORDER BY sub.depth, d.id LIMIT ?3`,
			[t.owner_user_id, t.id, OPEN_CHILDREN_MAX],
		);
		return r.results;
	}

	/** `t` has a child closed as done (`APPROVED_CHILD_SQL`). */
	private async hasApprovedChild(t: TaskRow): Promise<boolean> {
		const r = await dbQuery(
			`SELECT 1 FROM tasks c WHERE c.owner_user_id = ? AND c.parent_id = ? AND ${APPROVED_CHILD_SQL} LIMIT 1`,
			[t.owner_user_id, t.id],
		);
		return r.results.length > 0;
	}

	/** The parent of `t`, or null for a root. */
	private parentOf(t: TaskRow): Promise<TaskRow | null> {
		return t.parent_id === null ? Promise.resolve(null) : this.row(t.owner_user_id, t.parent_id);
	}

	/**
	 * Type `type` for element `t`: its parent's rank must be greater and every
	 * child's smaller; a goal (a root with `origin_key`) keeps its type. 409
	 * `hierarchy` with what prevents it.
	 */
	private async checkType(t: TaskRow, type: TaskType): Promise<void> {
		if (t.origin_key !== null)
			throw new TaskError(409, "hierarchy", {
				reason: "goal",
				message: "el objetivo de una solicitud de la persona no cambia de tipo ni de padre",
			});
		const parent = await this.parentOf(t);
		if (parent && RANK[parent.type] <= RANK[type])
			throw new TaskError(409, "hierarchy", {
				reason: "parent",
				parent: { id: parent.id, type: parent.type },
				type,
			});
		const kids = await dbQuery<{ id: number; type: TaskType }>(
			`SELECT id, type FROM tasks WHERE owner_user_id = ? AND parent_id = ? AND ${RANK_SQL("type")} >= ${RANK_SQL("?")}
			 ORDER BY id LIMIT ?`,
			[t.owner_user_id, t.id, type, OPEN_CHILDREN_MAX],
		);
		if (kids.results.length)
			throw new TaskError(409, "hierarchy", { reason: "children", children: kids.results, type });
	}

	/**
	 * Closing `t`: no descendant open (409 `open-children`); and, closed as
	 * done (not discarded: wontdo/duplicate never claim the work was done), no
	 * `dep` still open (409 `open-dependencies`, #396).
	 */
	private async checkClose(t: TaskRow, asDone: boolean): Promise<void> {
		const open = await this.openDescendants(t);
		if (open.length) throw new TaskError(409, "open-children", { children: open });
		if (!asDone) return;
		const deps = await dbQuery<{ id: number; type: TaskType; title: string; status: TaskStatus }>(
			`SELECT o.id, o.type, o.title, o.status FROM task_links l CROSS JOIN tasks o ON o.id = CAST(l.ref AS INTEGER)
			 WHERE l.task_id = ? AND l.kind = 'dep' AND l.owner_user_id = ? AND o.status != 'done' ORDER BY o.id LIMIT ?`,
			[t.id, t.owner_user_id, OPEN_CHILDREN_MAX],
		);
		if (deps.results.length)
			throw new TaskError(409, "open-dependencies", { dependencies: deps.results });
	}

	/** An open element under `parent`: the parent is not done (409 `parent-done`). */
	private checkParentOpen(parent: TaskRow | null): void {
		if (parent?.status === "done")
			throw new TaskError(409, "parent-done", {
				parent: { id: parent.id, type: parent.type, title: parent.title },
				message: "el padre está terminado: reabrilo primero",
			});
	}

	/**
	 * The person's request a message belongs to: its chain's root (through the
	 * interrupted message, for the runner's recovery report). A post to several
	 * agents or to the whole team shares its `client_id` across the recipients'
	 * rows, so every agent that got it computes the same key. `c:`/`m:` keep a
	 * client id from ever equalling a message key.
	 */
	private async originOf(
		ownerUserId: string,
		msg: MessageRow,
	): Promise<{ key: string; messageId: number }> {
		let m = msg;
		if (m.from_id === "system" && m.recovery_of !== null)
			m = (await this.acp.message(ownerUserId, m.recovery_of)) ?? m;
		if (m.root_id !== null) m = (await this.acp.message(ownerUserId, m.root_id)) ?? m;
		return { key: m.client_id ? `c:${m.client_id}` : `m:${m.id}`, messageId: m.id };
	}

	/**
	 * POST /tasks. With `parentId`: a child of that element, of a type of lower
	 * rank (default `task`, or `bug` under a task), never under a done one —
	 * by whoever controls the parent (`ctlSql`) or the person. Without: a root
	 * in the caller's project — an agent's with `goal: true` is THE goal (an
	 * epic) of the person's request it is running, created once: the second
	 * agent gets the existing one (`created: false`) and its coordinator. The
	 * person creates a root in `projectId`, optionally for one of their
	 * messages (`originMessageId`, same idempotency, an epic) and with a
	 * coordinator of the project.
	 */
	async create(
		ownerUserId: string,
		actor: TaskActor,
		body: unknown,
	): Promise<{ task: TaskRow; created: boolean }> {
		const b = await agentText(ownerUserId, actor, body);
		const title = line(b.title, TITLE_MAX, "invalid-title");
		const description = text(b.description);
		const priority =
			b.priority === undefined ? "normal" : oneOf(b.priority, PRIORITIES, "bad-priority");
		const wanted =
			b.type === undefined || b.type === null ? null : oneOf(b.type, TYPES, "bad-type");
		const by = actorName(actor);
		const hasParent = b.parentId !== undefined && b.parentId !== null;
		if (hasParent) {
			for (const k of [
				"goal",
				"originMessageId",
				"coordinator",
				"projectId",
				"budgetLimit",
			] as const)
				if (b[k] !== undefined && b[k] !== null && b[k] !== false)
					throw new TaskError(400, "child-field", { field: k });
			const parent = await this.mustSee(ownerUserId, actor, b.parentId);
			const me = actor.kind === "agent" ? actor.agent.name : null;
			const ctl = me === null || (await this.controls(ownerUserId, me, parent.id, rootOf(parent)));
			// The reviewer of an element opens a bug under it (#1097): what it
			// found goes on the board where it was found, not in a message. Only
			// a bug (its default there), only under what it reviews; nothing else
			// of the subtree.
			const reviews = !ctl && parent.reviewer === me;
			const type = wanted ?? (reviews || parent.type === "task" ? "bug" : "task");
			if (RANK[parent.type] <= RANK[type])
				throw new TaskError(409, "hierarchy", {
					reason: "parent",
					parent: { id: parent.id, type: parent.type },
					type,
				});
			this.checkParentOpen(parent);
			const asReviewer = reviews && type === "bug";
			if (!ctl && !asReviewer)
				throw new TaskError(403, "not-coordinator", {
					coordinator: (await this.row(ownerUserId, rootOf(parent)))?.coordinator ?? null,
				});
			// A reviewer's bug goes by default to whoever does the reviewed element,
			// and comes back to the reviewer.
			const assignee =
				b.assignee === undefined
					? asReviewer
						? parent.assignee
						: null
					: await this.member(ownerUserId, parent.project_id, b.assignee, "assignee");
			const reviewer =
				b.reviewer === undefined
					? asReviewer
						? me
						: null
					: await this.member(ownerUserId, parent.project_id, b.reviewer, "reviewer");
			// The rank, an open parent and the caller's authority (control, or a
			// bug by the parent's reviewer), in the statement: all three still hold
			// when the child lands.
			const r = await dbQuery<TaskRow>(
				`INSERT INTO tasks (owner_user_id, project_id, parent_id, root_id, type, title, description, assignee, reviewer,
					priority, conversation_id, created_by, updated_by)
				 SELECT p.owner_user_id, p.project_id, p.id, COALESCE(p.root_id, p.id), ?10, ?3, ?4, ?5, ?6, ?7,
					p.conversation_id, ?8, ?8
				 FROM tasks p WHERE p.id = ?1 AND p.owner_user_id = ?2 AND p.status != 'done'
					AND ${RANK_SQL("p.type")} > ${RANK_SQL("?10")}
					AND (?9 = 0 OR ${ctlSql("p.id", "COALESCE(p.root_id, p.id)", "?8", "?2")}
						OR (?10 = 'bug' AND p.reviewer = ?8))
				 RETURNING *`,
				[
					parent.id,
					ownerUserId,
					title,
					description,
					assignee,
					reviewer,
					priority,
					by,
					me !== null ? 1 : 0,
					type,
				],
			);
			const child = r.results[0];
			if (!child) {
				// Something changed in between: say what, as a first read would have.
				const now = await this.row(ownerUserId, parent.id);
				if (!now) throw new TaskError(404, "task-not-found");
				if (RANK[now.type] <= RANK[type])
					throw new TaskError(409, "hierarchy", {
						reason: "parent",
						parent: { id: now.id, type: now.type },
						type,
					});
				this.checkParentOpen(now);
				throw new TaskError(403, "not-coordinator", {
					coordinator: (await this.row(ownerUserId, rootOf(now)))?.coordinator ?? null,
				});
			}
			this.publish(child);
			return { task: child, created: true };
		}

		// A root.
		let projectId: string;
		let coordinator: string | null;
		let origin: { key: string; messageId: number } | null = null;
		let conversationId: string | null = null;
		let budgetLimit = this.acp.config.goalBudget;
		if (actor.kind === "agent") {
			const a = actor.agent;
			if (a.project_id === null) throw new TaskError(409, "no-project");
			// The Manager's space has no board (E4) and it writes nowhere else (N3).
			if (a.profile === "manager") throw new TaskError(404, "project-not-found");
			if (b.projectId !== undefined && b.projectId !== null && b.projectId !== a.project_id)
				throw new TaskError(404, "project-not-found");
			if (
				b.originMessageId !== undefined ||
				b.budgetLimit !== undefined ||
				(b.coordinator !== undefined && b.coordinator !== null)
			)
				throw new TaskError(400, "computed-by-backend", {
					message:
						"el origen y el coordinador de un objetivo los fija el backend desde tu mensaje en ejecución",
				});
			projectId = a.project_id;
			coordinator = a.name;
			const cur = await this.acp.runningIn(a, actor.key);
			if (b.goal === true) {
				if (!cur)
					throw new TaskError(409, "execution-ended", {
						message:
							"the message this process was started for is no longer running: nothing was created",
					});
				origin = await this.originOf(ownerUserId, cur);
			}
			conversationId = cur?.conversation_id ?? null;
		} else {
			if (
				typeof b.projectId !== "string" ||
				!(await this.acp.ownsProject(ownerUserId, b.projectId))
			)
				throw new TaskError(404, "project-not-found");
			projectId = b.projectId;
			// The person may start a goal with another budget than ACP_GOAL_BUDGET.
			if (b.budgetLimit !== undefined) {
				const n = b.budgetLimit;
				if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 10_000)
					throw new TaskError(400, "bad-budget", { min: 0, max: 10_000 });
				budgetLimit = n;
			}
			coordinator =
				b.coordinator === undefined
					? null
					: await this.member(ownerUserId, projectId, b.coordinator, "coordinator");
			if (b.originMessageId !== undefined && b.originMessageId !== null) {
				const id = Number(b.originMessageId);
				const msg = Number.isSafeInteger(id) ? await this.acp.message(ownerUserId, id) : null;
				if (!msg) throw new TaskError(404, "message-not-found");
				if (msg.project_id !== null && msg.project_id !== projectId)
					throw new TaskError(400, "project-mismatch");
				origin = await this.originOf(ownerUserId, msg);
				conversationId = msg.conversation_id;
			}
		}
		const assignee =
			b.assignee === undefined
				? null
				: await this.member(ownerUserId, projectId, b.assignee, "assignee");
		const reviewer =
			b.reviewer === undefined
				? null
				: await this.member(ownerUserId, projectId, b.reviewer, "reviewer");
		// A goal (the person's request) is an epic; any other root, the type asked (default task).
		if (origin && wanted !== null && wanted !== "epic")
			throw new TaskError(400, "bad-type", {
				message: "un objetivo es una épica",
				allowed: ["epic"],
			});
		const type: TaskType = origin ? "epic" : (wanted ?? "task");
		const r = await dbQuery<TaskRow>(
			`INSERT INTO tasks (owner_user_id, project_id, type, title, description, assignee, reviewer, coordinator, priority,
				origin_key, origin_message_id, conversation_id, budget_limit, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
			[
				ownerUserId,
				projectId,
				type,
				title,
				description,
				assignee,
				reviewer,
				coordinator,
				priority,
				origin?.key ?? null,
				origin?.messageId ?? null,
				conversationId,
				budgetLimit,
				by,
				by,
			],
		).catch(async (err: Error) => {
			// v69's trigger (8C.1 §2.3): the Manager asked this project only a
			// consulta or a propuesta for this request — no goal, so no scope.
			if (!origin || !/encargo-no-implementation/.test(err.message)) throw err;
			const why = await this.acp.encargoRestriction(ownerUserId, origin.messageId, projectId);
			const { error: code, ...detail } = encargoNoImplementation(why ?? "consulta");
			throw new TaskError(409, code, detail);
		});
		const created = r.results[0];
		if (created) {
			this.publish(created);
			return { task: created, created: true };
		}
		// Only the origin key can conflict: the goal of that request in this project exists.
		const prior = await dbQuery<TaskRow>(
			"SELECT * FROM tasks WHERE owner_user_id = ? AND project_id = ? AND origin_key = ?",
			[ownerUserId, projectId, origin?.key ?? null],
		);
		const existing = prior.results[0];
		if (!existing) throw new Error("task insert returned nothing");
		return { task: existing, created: false };
	}

	/**
	 * A project's board: its open tasks by id (`openAfter` pages them) and its
	 * done ones newest first (`doneBefore`, the `nextDone` cursor of the previous
	 * page) — without the archived epics' trees —, with their links. Each read
	 * goes by its partial index. `ancestors`: the elements above the page's that
	 * the page does not carry (another page's), so a tree never shows a false
	 * orphan. `archived=1`: the archived epics instead (`archivedPage`).
	 */
	async board(
		ownerUserId: string,
		actor: TaskActor,
		q: {
			projectId?: unknown;
			project?: unknown;
			openAfter?: unknown;
			doneBefore?: unknown;
			archived?: unknown;
			archivedBefore?: unknown;
		},
	) {
		const projectId = await this.projectOf(ownerUserId, actor, q.projectId ?? q.project);
		if (q.archived === "1" || q.archived === true)
			return this.archivedPage(ownerUserId, projectId, q.archivedBefore);
		const after = Number(q.openAfter ?? 0);
		if (!Number.isSafeInteger(after) || after < 0) throw new TaskError(400, "bad-cursor");
		let doneAt = "9999-12-31T23:59:59.999Z";
		let doneId = Number.MAX_SAFE_INTEGER;
		if (q.doneBefore !== undefined) {
			const m = typeof q.doneBefore === "string" ? /^(.+)~(\d{1,15})$/.exec(q.doneBefore) : null;
			if (!m || !ISO_MS_RE.test(m[1])) throw new TaskError(400, "bad-cursor");
			doneAt = m[1];
			doneId = Number(m[2]);
		}
		const [open, done] = await Promise.all([
			dbQuery<TaskRow>(
				`SELECT * FROM tasks WHERE owner_user_id = ? AND project_id = ? AND status != 'done' AND id > ?
				 ORDER BY id LIMIT ?`,
				[ownerUserId, projectId, after, OPEN_PAGE + 1],
			),
			dbQuery<TaskRow>(
				`SELECT * FROM tasks WHERE owner_user_id = ? AND project_id = ? AND status = 'done' AND (done_at, id) < (?, ?)
				 AND NOT EXISTS (SELECT 1 FROM tasks r WHERE r.id = COALESCE(tasks.root_id, tasks.id) AND r.archived_at IS NOT NULL)
				 ORDER BY done_at DESC, id DESC LIMIT ?`,
				[ownerUserId, projectId, doneAt, doneId, DONE_PAGE + 1],
			),
		]);
		const openRows = open.results.slice(0, OPEN_PAGE);
		const doneRows = done.results.slice(0, DONE_PAGE);
		const ancestors = await this.ancestorsOf(ownerUserId, [...openRows, ...doneRows]);
		const all = [...openRows, ...doneRows, ...ancestors];
		const links = await this.linksOf(
			ownerUserId,
			all.map((t) => t.id),
		);
		const states = await this.derive(ownerUserId, all, links);
		const lastDone = doneRows.at(-1);
		return {
			projectId,
			open: openRows.map((t) => taskView(t, links, states.get(t.id))),
			done: doneRows.map((t) => taskView(t, links, states.get(t.id))),
			ancestors: ancestors.map((t) => taskView(t, links, states.get(t.id))),
			nextOpen: open.results.length > OPEN_PAGE ? (openRows.at(-1)?.id ?? null) : null,
			nextDone:
				done.results.length > DONE_PAGE && lastDone ? `${lastDone.done_at}~${lastDone.id}` : null,
		};
	}

	/** The ancestors of `rows` that `rows` does not include, in one statement up the parents. */
	private async ancestorsOf(ownerUserId: string, rows: TaskRow[]): Promise<TaskRow[]> {
		const parents = [
			...new Set(rows.map((t) => t.parent_id).filter((x): x is number => x !== null)),
		];
		if (!parents.length) return [];
		const have = JSON.stringify(rows.map((t) => t.id));
		const r = await dbQuery<TaskRow>(
			`WITH RECURSIVE up(id) AS (SELECT value FROM json_each(?2) UNION
				SELECT u.parent_id FROM up CROSS JOIN tasks u ON u.id = up.id WHERE u.parent_id IS NOT NULL)
			 SELECT t.* FROM up CROSS JOIN tasks t ON t.id = up.id
			 WHERE t.owner_user_id = ?1 AND t.id NOT IN (SELECT value FROM json_each(?3)) ORDER BY t.id`,
			[ownerUserId, JSON.stringify(parents), have],
		);
		return r.results;
	}

	/** «Archivadas (N)»: the archived epics, newest first (`archivedBefore` = the previous page's `nextArchived`). */
	private async archivedPage(ownerUserId: string, projectId: string, before: unknown) {
		let at = "9999-12-31T23:59:59.999Z";
		let id = Number.MAX_SAFE_INTEGER;
		if (before !== undefined) {
			const m = typeof before === "string" ? /^(.+)~(\d{1,15})$/.exec(before) : null;
			if (!m || !ISO_MS_RE.test(m[1])) throw new TaskError(400, "bad-cursor");
			at = m[1];
			id = Number(m[2]);
		}
		const r = await dbQuery<TaskRow>(
			`SELECT * FROM tasks WHERE owner_user_id = ? AND project_id = ? AND archived_at IS NOT NULL
			 AND (archived_at, id) < (?, ?) ORDER BY archived_at DESC, id DESC LIMIT ?`,
			[ownerUserId, projectId, at, id, DONE_PAGE + 1],
		);
		const rows = r.results.slice(0, DONE_PAGE);
		const links = await this.linksOf(
			ownerUserId,
			rows.map((t) => t.id),
		);
		const states = await this.derive(ownerUserId, rows, links);
		const last = rows.at(-1);
		return {
			projectId,
			archived: rows.map((t) => taskView(t, links, states.get(t.id))),
			nextArchived: r.results.length > DONE_PAGE && last ? `${last.archived_at}~${last.id}` : null,
		};
	}

	private async linksOf(ownerUserId: string, ids: number[]): Promise<LinkRow[]> {
		if (!ids.length) return [];
		const r = await dbQuery<LinkRow>(
			`SELECT * FROM task_links WHERE task_id IN (SELECT value FROM json_each(?)) AND owner_user_id = ?
			 ORDER BY task_id, kind, ref`,
			[JSON.stringify(ids), ownerUserId],
		);
		return r.results;
	}

	/**
	 * One element: its links, its parent and the path of its ancestors (root
	 * first), its direct children (with their `progress`), its relations both
	 * ways — blocked by / blocks, relates, duplicates / duplicated by —, the
	 * tokens of its subtree (capped) and its latest history.
	 */
	async show(ownerUserId: string, actor: TaskActor, id: unknown) {
		const t = await this.mustSee(ownerUserId, actor, id, true);
		const [links, children, ancestors, incoming, events, tokens, waits, spend] = await Promise.all([
			this.linksOf(ownerUserId, [t.id]),
			dbQuery<TaskRow>(
				"SELECT * FROM tasks WHERE owner_user_id = ? AND parent_id = ? ORDER BY id LIMIT ?",
				[ownerUserId, t.id, CHILDREN_MAX],
			),
			this.ancestorsOf(ownerUserId, [t]),
			// The links of other elements naming this one, by `idx_task_links_ref`.
			dbQuery<LinkRow>(
				`SELECT * FROM task_links WHERE kind IN ('dep', 'relates', 'duplicates') AND ref = ? AND owner_user_id = ?
				 ORDER BY task_id LIMIT ?`,
				[String(t.id), ownerUserId, CHILDREN_MAX],
			),
			dbQuery<EventRow>(
				`SELECT * FROM (SELECT * FROM task_events WHERE owner_user_id = ? AND task_id = ? ORDER BY id DESC LIMIT ?)
				 ORDER BY id`,
				[ownerUserId, t.id, EVENTS_MAX],
			),
			this.tokensOf(ownerUserId, t.id),
			// «Esperas» (Stage 5B): open and closed in the last 30 days. They write no task_events.
			new ExternalWaits(this.acp).ofTask(ownerUserId, t.id),
			// §4.1: what its budget went on — a root's whole subtree, a task's own.
			spendOf(ownerUserId, t),
		]);
		const kids = children.results;
		const childLinks = await this.linksOf(
			ownerUserId,
			kids.map((c) => c.id),
		);
		const states = await this.derive(ownerUserId, [t, ...kids], [...links, ...childLinks]);
		// Every element a relation names, in one read.
		const out = (k: LinkKind) => links.filter((l) => l.kind === k).map((l) => Number(l.ref));
		const into = (k: LinkKind) =>
			incoming.results.filter((l) => l.kind === k).map((l) => l.task_id);
		const named = [...new Set([...TASK_REF_KINDS.flatMap((k) => [...out(k), ...into(k)])])];
		const others = named.length
			? (
					await dbQuery<TaskRow>(
						"SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND owner_user_id = ?",
						[JSON.stringify(named), ownerUserId],
					)
				).results
			: [];
		// An agent reading a relation to another project's task gets its number
		// only (ajustes §4.1, A9): the Manager reads this project, not that one.
		const brief = (ids: number[]) =>
			ids.flatMap((i) => {
				const o = others.find((x) => x.id === i);
				if (o && actor.kind === "agent" && o.project_id !== t.project_id) return [{ id: o.id }];
				return o
					? [{ id: o.id, type: o.type, title: o.title, status: o.status, resolution: o.resolution }]
					: [];
			});
		const parent = ancestors.find((a) => a.id === t.parent_id) ?? null;
		// Root first: walk up from the parent.
		const path: TaskRow[] = [];
		for (let p = parent; p; p = ancestors.find((a) => a.id === p?.parent_id) ?? null)
			path.unshift(p);
		return {
			task: taskView(t, links, states.get(t.id)),
			parent: parent ? taskView(parent) : null,
			ancestors: path.map((a) => ({ id: a.id, type: a.type, title: a.title, status: a.status })),
			children: kids.map((c) => taskView(c, childLinks, states.get(c.id))),
			relations: {
				blockedBy: brief(out("dep")),
				blocks: brief(into("dep")),
				relates: brief([...new Set([...out("relates"), ...into("relates")])]),
				duplicates: brief(out("duplicates")),
				duplicatedBy: brief(into("duplicates")),
			},
			tokens,
			spend,
			waits: waits.map(waitView),
			events: events.results.map(eventView),
		};
	}

	/**
	 * GET /tasks/:id/tree — the element and its descendants (at most
	 * SUBTREE_MAX, shallowest first; `truncated`), each with its derived state
	 * and progress, and the subtree's tokens.
	 */
	async tree(ownerUserId: string, actor: TaskActor, id: unknown) {
		const t = await this.mustSee(ownerUserId, actor, id, true);
		const r = await dbQuery<TaskRow>(
			`WITH RECURSIVE sub(id, depth) AS (SELECT ?2, 0 UNION ALL
				SELECT c.id, sub.depth + 1 FROM sub CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = sub.id)
			 SELECT t.* FROM sub CROSS JOIN tasks t ON t.id = sub.id ORDER BY sub.depth, t.id LIMIT ?3`,
			[ownerUserId, t.id, SUBTREE_MAX + 1],
		);
		const rows = r.results.slice(0, SUBTREE_MAX);
		const [links, ancestors, tokens] = await Promise.all([
			this.linksOf(
				ownerUserId,
				rows.map((x) => x.id),
			),
			this.ancestorsOf(ownerUserId, [t]),
			this.tokensOf(ownerUserId, t.id),
		]);
		const states = await this.derive(ownerUserId, rows, links);
		const path: TaskRow[] = [];
		for (
			let p = ancestors.find((a) => a.id === t.parent_id) ?? null;
			p;
			p = ancestors.find((a) => a.id === p?.parent_id) ?? null
		)
			path.unshift(p);
		return {
			rootId: t.id,
			ancestors: path.map((a) => ({ id: a.id, type: a.type, title: a.title, status: a.status })),
			tasks: rows.map((x) => taskView(x, links, states.get(x.id))),
			truncated: r.results.length > SUBTREE_MAX,
			tokens,
		};
	}

	/**
	 * Tokens of element `id`'s subtree (Addendum 1 §4: only here and in
	 * Métricas, never on the board): the sum of what its messages' adapters
	 * reported (`usage_json`, as acp/metrics.ts reads it), over at most
	 * TOKEN_ROWS_MAX messages (`truncated`). Each message belongs to one
	 * element, so nothing counts twice.
	 */
	private async tokensOf(ownerUserId: string, id: number) {
		// An interrupted run (`uncertain`, or each one the person requeued:
		// a requeue clears its usage) spent tokens nobody reported: it is
		// `missing`, «sin dato», never left out as if it cost nothing (#986).
		// Its real usage cannot be recovered: the runner died mid-turn.
		// A cancelled message is left out only if it never reached the agent
		// (`attempts = 0`, the v58 refund's rule): one requeued and then
		// cancelled while pending did run before, so its requeues still count.
		const r = await dbQuery<{ usage_json: string | null; state: string; requeues: number }>(
			`WITH RECURSIVE sub(id) AS (SELECT ?2 UNION ALL
				SELECT c.id FROM sub CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = sub.id LIMIT ${SUBTREE_MAX})
			 SELECT m.usage_json, m.state, m.requeues FROM sub CROSS JOIN agent_messages m ON m.owner_user_id = ?1 AND m.task_id = sub.id
			 WHERE (m.usage_json IS NOT NULL OR m.state = 'uncertain' OR m.requeues > 0)
			   AND NOT (m.cancelled_at IS NOT NULL AND m.attempts = 0) LIMIT ?3`,
			[ownerUserId, id, TOKEN_ROWS_MAX + 1],
		);
		const rows = r.results.slice(0, TOKEN_ROWS_MAX);
		const sum = sumTokens(rows.flatMap((x) => (x.usage_json === null ? [] : [x.usage_json])));
		for (const x of rows) sum.missing += (x.state === "uncertain" ? 1 : 0) + x.requeues;
		return { ...sum, truncated: r.results.length > TOKEN_ROWS_MAX };
	}

	/**
	 * PATCH /tasks/:id {version, …fields}. Each field is checked against the
	 * caller's role on the row at that version (header; "controls" = `ctlSql`);
	 * the UPDATE applies only if the row is still at that version — and, for
	 * a child, while the caller still controls it, and the hierarchy's rules
	 * (rank, no open descendant at close, no reopen under a done parent) hold.
	 * `status: "done"` takes a `resolution` (done / wontdo / duplicate, with
	 * `duplicateOf`); `type` changes the type (`checkType`).
	 */
	/**
	 * The agent's note on a task (`st task note`): it replaces the one before;
	 * the history is `task_events` (trigger `trg_task_note`). Its assignee or
	 * whoever controls it, or the person. No version: a note is no state change.
	 */
	async note(ownerUserId: string, actor: TaskActor, id: unknown, body: unknown): Promise<TaskRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const t = await this.mustSee(ownerUserId, actor, id);
		if (actor.kind === "agent") {
			const me = actor.agent.name;
			if (me !== t.assignee && !(await this.controlsTask(t, me)))
				throw new TaskError(403, "not-allowed", { field: "note", need: "assignee-or-coordinator" });
		}
		const text = await noteText(ownerUserId, actor, b.note);
		const messageId =
			actor.kind === "agent"
				? ((await this.acp.runningIn(actor.agent, actor.key))?.id ?? null)
				: null;
		const r = await dbQuery<TaskRow>(
			`UPDATE tasks SET agent_note = ?, agent_note_at = ${NOW}, agent_note_by = ?, agent_note_message = ?
			 WHERE id = ? AND owner_user_id = ? RETURNING *`,
			[text, actorName(actor), messageId, t.id, ownerUserId],
		);
		const row = r.results[0];
		if (!row) throw new TaskError(404, "task-not-found");
		this.publish(row);
		return row;
	}

	async update(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		body: unknown,
	): Promise<TaskRow> {
		const b = await agentText(ownerUserId, actor, body);
		const version = b.version;
		if (typeof version !== "number" || !Number.isSafeInteger(version))
			throw new TaskError(400, "version-required");
		const t = await this.mustSee(ownerUserId, actor, id);
		const me = actor.kind === "agent" ? actor.agent.name : null;
		const ctl = await this.controlsTask(t, me);
		const isAssignee = me !== null && me === t.assignee;
		const need = (ok: boolean, field: string, role: string) => {
			if (actor.kind !== "owner" && !ok)
				throw new TaskError(403, "not-allowed", { field, need: role });
		};

		const set: string[] = [];
		const params: unknown[] = [];
		const put = (col: string, v: unknown) => {
			set.push(`${col} = ?`);
			params.push(v);
		};
		const has = (k: string) => k in b;
		let newAssignee = t.assignee;
		if (has("title")) {
			need(ctl, "title", "coordinator");
			put("title", line(b.title, TITLE_MAX, "invalid-title"));
		}
		if (has("description")) {
			need(ctl, "description", "coordinator");
			put("description", text(b.description));
		}
		if (has("priority")) {
			need(ctl, "priority", "coordinator");
			put("priority", oneOf(b.priority, PRIORITIES, "bad-priority"));
		}
		if (has("assignee")) {
			need(ctl, "assignee", "coordinator");
			newAssignee = await this.member(ownerUserId, t.project_id, b.assignee, "assignee");
			put("assignee", newAssignee);
		}
		if (has("reviewer")) {
			need(ctl, "reviewer", "coordinator");
			put("reviewer", await this.member(ownerUserId, t.project_id, b.reviewer, "reviewer"));
		}
		if (has("coordinator")) {
			if (t.parent_id !== null) throw new TaskError(400, "not-a-root", { rootId: rootOf(t) });
			// The root's own coordinator: a delegated assignee runs a subtree, not the root.
			need(me !== null && me === t.coordinator, "coordinator", "coordinator");
			const next = await this.member(ownerUserId, t.project_id, b.coordinator, "coordinator");
			// Only the person may leave a goal without an agent coordinating it.
			if (next === null && actor.kind !== "owner") throw new TaskError(400, "coordinator-required");
			put("coordinator", next);
			// An agent hands a root over with its note: what the next coordinator
			// cannot read anywhere else (spec v2 §3). In the same statement.
			if (actor.kind === "agent") {
				put("agent_note", await noteText(ownerUserId, actor, b.note));
				set.push(`agent_note_at = ${NOW}`);
				put("agent_note_by", actor.agent.name);
				put("agent_note_message", (await this.acp.runningIn(actor.agent, actor.key))?.id ?? null);
			}
		}
		// Closing clears the block in the same write (#1416): a done task waits for nothing.
		const closing = has("status") && b.status === "done" && t.status !== "done";
		if (has("blockedReason")) {
			need(isAssignee, "blockedReason", "assignee");
			const reason =
				b.blockedReason === null ? null : line(b.blockedReason, REASON_MAX, "invalid-reason");
			put("blocked_reason", closing ? null : reason);
		}
		let type: TaskType | null = null;
		if (has("type")) {
			need(ctl, "type", "coordinator");
			type = oneOf(b.type, TYPES, "bad-type");
			if (type !== t.type) {
				await this.checkType(t, type);
				put("type", type);
			} else type = null;
		}
		let to: TaskStatus | null = null;
		// Closed with resolution done: also needs every dep done (#396).
		let closingAsDone = false;
		// Closed by its assignee on the person's word (`messageId`): only the
		// closing write; the message is checked after the role, and its event is
		// written with the close.
		const byMessage = b.messageId !== undefined && b.messageId !== null;
		let evidence: MessageRow | null = null;
		// Closed by the assignee of a story or epic whose children are all done:
		// the closing statement also requires it still has one.
		let container = false;
		if (has("resolution") || has("duplicateOf"))
			if (b.status !== "done") throw new TaskError(400, "resolution-needs-done");
		if (byMessage && b.status !== "done") throw new TaskError(400, "message-needs-done");
		if (has("status")) {
			to = oneOf(b.status, STATUSES, "bad-status");
			if (to === "done" || t.status === "done") {
				const resolution = !closing
					? null
					: b.resolution === undefined || b.resolution === null
						? "done"
						: oneOf(b.resolution, RESOLUTIONS, "bad-resolution");
				if (actor.kind === "agent") {
					if (byMessage) {
						// The person decided, in a message the assignee cites (#1416): it is
						// their approval, not the assignee's.
						need(isAssignee, "messageId", "assignee");
					} else if (closing && resolution !== "done" && ctl) {
						// Discarding claims no work was done (#408): whoever controls it,
						// even after having been its assignee.
					} else if (
						closing &&
						resolution === "done" &&
						isAssignee &&
						(t.type === "story" || t.type === "epic") &&
						(await this.hasApprovedChild(t))
					) {
						// A story or epic is its children's work, each approved on its own:
						// its assignee closes it when they are all closed (checkClose and the
						// statement) and at least one was approved as done (#1416). Discards
						// alone do not count: the assignee controls its children, so it could
						// create one, discard it and close the container with nothing approved.
						container = true;
					} else {
						// Approval (and its undoing): never the assignee — the one the task
						// has, the one this same write gives it, or any it had before (a
						// coordinator could otherwise reassign its own task away and approve it).
						if (
							me === t.assignee ||
							me === newAssignee ||
							(await this.wasAssignee(t, me as string))
						)
							throw new TaskError(403, "self-approval", {
								message:
									"el responsable de una tarea no la aprueba: la aprueba su reviewer, el coordinador o la persona",
							});
						if (me !== t.reviewer && !ctl)
							throw new TaskError(403, "not-allowed", {
								field: "status",
								need: "reviewer-or-coordinator",
							});
					}
				}
				if (byMessage && closing) {
					evidence = await this.personMessage(ownerUserId, actor, t, b.messageId);
					// The person's word is about this task: never a message older than it.
					if (evidence.created_at <= t.created_at)
						throw new TaskError(409, "message-before-task", { message: evidence.id });
				}
				if (closing && resolution !== null) {
					let duplicateOf: number | null = null;
					if (resolution === "duplicate") {
						const orig = await this.visible(ownerUserId, actor, b.duplicateOf);
						if (!orig || orig.project_id !== t.project_id)
							throw new TaskError(404, "task-not-found", { duplicateOf: b.duplicateOf ?? null });
						if (orig.id === t.id) throw new TaskError(400, "self-duplicate");
						duplicateOf = orig.id;
					} else if (b.duplicateOf !== undefined && b.duplicateOf !== null)
						throw new TaskError(400, "duplicate-of-needs-duplicate");
					closingAsDone = resolution === "done";
					await this.checkClose(t, closingAsDone);
					set.push(`done_at = ${NOW}`, "done_by = ?", "resolution = ?", "duplicate_of = ?");
					params.push(actorName(actor), resolution, duplicateOf);
					if (!has("blockedReason")) set.push("blocked_reason = NULL");
				} else if (to !== "done") {
					if (t.archived_at !== null)
						throw new TaskError(409, "archived", { message: "desarchivala primero" });
					this.checkParentOpen(await this.parentOf(t));
					set.push("done_at = NULL", "done_by = NULL", "resolution = NULL", "duplicate_of = NULL");
				} else if (has("resolution") || has("duplicateOf") || byMessage)
					throw new TaskError(409, "already-done", {
						message: "reabrila para cerrarla de otra forma",
					});
			} else need(isAssignee, "status", "assignee");
			put("status", to);
		}
		if (!set.length) throw new TaskError(400, "nothing-to-change");

		// A child's controller is above it: the authority checked above must
		// still hold when the row is written (the root may have been handed
		// over, a delegated story reassigned or the element moved).
		const guard = actor.kind === "agent" && t.parent_id !== null && ctl;
		const reopening = to !== null && to !== "done" && t.status === "done";
		const n = params.length;
		const write = () =>
			dbQuery<TaskRow>(
				`UPDATE tasks SET ${set.join(", ")}, version = version + 1, updated_at = ${NOW}, updated_by = ?${n + 1}
			 WHERE id = ?${n + 2} AND owner_user_id = ?${n + 3} AND version = ?${n + 4}
				${guard ? `AND ${ctlSql("tasks.parent_id", "COALESCE(tasks.root_id, tasks.id)", `?${n + 1}`, `?${n + 3}`)}` : ""}
				${closing ? `AND NOT ${openBelowSql("tasks.id", `?${n + 3}`)}` : ""}
				${closing && closingAsDone ? `AND NOT ${openDepSql("tasks.id", `?${n + 3}`)}` : ""}
				${container ? `AND EXISTS (SELECT 1 FROM tasks c WHERE c.owner_user_id = ?${n + 3} AND c.parent_id = tasks.id AND ${APPROVED_CHILD_SQL})` : ""}
				${reopening ? "AND archived_at IS NULL AND (parent_id IS NULL OR (SELECT p.status FROM tasks p WHERE p.id = tasks.parent_id) != 'done')" : ""}
				${type !== null ? `AND origin_key IS NULL AND (parent_id IS NULL OR ${RANK_SQL("(SELECT p.type FROM tasks p WHERE p.id = tasks.parent_id)")} > ${RANK_SQL(`?${n + 5}`)})` : ""}
			 RETURNING *`,
				[...params, actorName(actor), t.id, ownerUserId, version, ...(type !== null ? [type] : [])],
			).catch((e: unknown) => {
				// The rank triggers' last word (a child of a new type's rank landed in between).
				if (/hierarchy/.test(String((e as Error)?.message))) return { results: [] as TaskRow[] };
				throw e;
			});
		// Done cancels the task's open waits (v44 trigger): say so (#1042).
		const r = closing
			? await closingWaits(this.acp, { ownerUserId, taskId: t.id }, write)
			: await write();
		const row = r.results[0];
		if (row) {
			// The person's message the close stands on, after the close's own event.
			// A second statement: an UPDATE cannot insert, and a failure between the
			// two leaves a close without its evidence — never evidence without a close.
			if (evidence)
				await dbQuery(
					`INSERT INTO task_events (owner_user_id, task_id, actor, kind, data)
					 VALUES (?, ?, ?, 'closed-by-message', json_object('message', ?, 'answer', ?))`,
					[
						ownerUserId,
						row.id,
						actorName(actor),
						evidence.id,
						(await redactorFor(ownerUserId))(evidence.body).slice(0, 1000),
					],
				);
			// Closing as a duplicate linked the original (a version later, by trigger).
			const out =
				closing && row.resolution === "duplicate"
					? ((await this.row(ownerUserId, row.id)) ?? row)
					: row;
			this.publish(out, closing ? await this.linksOf(ownerUserId, [out.id]) : undefined);
			return out;
		}
		// Nothing written: what changed in between, as the first read would have said it.
		const now = await this.row(ownerUserId, t.id);
		if (now && now.version === version) {
			if (type !== null) await this.checkType(now, type);
			if (closing) await this.checkClose(now, closingAsDone);
			if (container && !(await this.hasApprovedChild(now)))
				throw new TaskError(403, "self-approval", {
					message:
						"ya no tiene una hija aprobada como done: la aprueba su reviewer, el coordinador o la persona",
				});
			if (reopening) {
				if (now.archived_at !== null) throw new TaskError(409, "archived");
				this.checkParentOpen(await this.parentOf(now));
			}
			if (guard && !(await this.controlsTask(now, me)))
				throw new TaskError(403, "not-allowed", { need: "coordinator" });
		}
		throw await this.staleOrGone(ownerUserId, t.id);
	}

	/**
	 * POST /tasks/:id/links {version, kind, ref}. Between elements of the
	 * project — `dep` (this one is blocked by `ref`; never a cycle, 409
	 * `dep-cycle`), `duplicates`: whoever controls it; `relates` (symmetric:
	 * one row, read from both ends): it controls it or is its assignee. `work`,
	 * `pr` (a link, not an approval), `external` (a wait the system cannot
	 * see): the assignee or whoever controls it. Adding a link that is already
	 * there changes nothing.
	 */
	async link(ownerUserId: string, actor: TaskActor, id: unknown, body: unknown): Promise<TaskRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const version = b.version;
		if (typeof version !== "number" || !Number.isSafeInteger(version))
			throw new TaskError(400, "version-required");
		const kind = oneOf(b.kind, LINK_KINDS, "bad-link-kind");
		const t = await this.mustSee(ownerUserId, actor, id);
		const me = actor.kind === "agent" ? actor.agent.name : null;
		const ctl = await this.controlsTask(t, me);
		if (actor.kind === "agent") {
			const ctlOnly = kind === "dep" || kind === "duplicates";
			const ok = ctlOnly ? ctl : ctl || me === t.assignee;
			if (!ok)
				throw new TaskError(403, "not-allowed", {
					field: "links",
					need: ctlOnly ? "coordinator" : "assignee-or-coordinator",
				});
		}
		let ref: string;
		if (kind === "work") {
			ref = String(b.ref ?? "");
			const w = WORK_ID_RE.test(ref) ? await this.works.get(ownerUserId, ref) : null;
			if (!w || w.project_id !== t.project_id)
				throw new TaskError(404, "work-not-found", { work: ref });
		} else if (kind === "pr") {
			// A PR link may be any https URL, a token in its query included (#892).
			ref = String(b.ref ?? "").trim();
			if (actor.kind === "agent") ref = (await redactorFor(ownerUserId))(ref);
			if (!PR_RE.test(ref))
				throw new TaskError(400, "bad-pr", { message: "un número de PR o una URL https" });
		} else if (TASK_REF_KINDS.includes(kind)) {
			const other = await this.visible(ownerUserId, actor, b.ref);
			if (!other || other.project_id !== t.project_id)
				throw new TaskError(404, "task-not-found", { [kind === "dep" ? "dep" : "ref"]: b.ref });
			if (other.id === t.id)
				throw new TaskError(400, kind === "dep" ? "self-dependency" : "self-link");
			ref = String(other.id);
			if (kind === "dep" && (await this.depPath(ownerUserId, other.id, t.id)))
				throw new TaskError(409, "dep-cycle", {
					dep: other.id,
					message: `#${other.id} ya depende (directa o indirectamente) de #${t.id}`,
				});
			// On an ancestor: it would wait for a parent that cannot close with it open (Addendum 2, G1).
			if (kind === "dep" && (await this.isAncestor(ownerUserId, other.id, t)))
				throw new TaskError(409, "dep-cycle", {
					dep: other.id,
					reason: "ancestor",
					message: `#${other.id} contiene a #${t.id}: no puede esperarlo`,
				});
			// `relates` is one row for both ends: the other end's row counts as this one.
			if (kind === "relates") {
				const back = await dbQuery(
					"SELECT 1 FROM task_links WHERE task_id = ? AND kind = 'relates' AND ref = ? AND owner_user_id = ?",
					[other.id, String(t.id), ownerUserId],
				);
				if (back.results.length) {
					if (t.version !== version) throw await this.staleOrGone(ownerUserId, t.id);
					return t;
				}
			}
		} else {
			// An external wait is an agent's free text too (#892).
			const text =
				actor.kind === "agent" && typeof b.ref === "string"
					? (await redactorFor(ownerUserId))(b.ref)
					: b.ref;
			ref = line(text, EXTERNAL_MAX, "invalid-external");
		}

		const guard = actor.kind === "agent" && t.parent_id !== null && ctl;
		// A dependency that would close a cycle, checked in the statement (UNION:
		// stops on a cycle already there).
		const r = await dbQuery<LinkRow>(
			`INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by)
			 SELECT t.owner_user_id, t.id, ?1, ?2, ?3 FROM tasks t WHERE t.id = ?4 AND t.owner_user_id = ?5 AND t.version = ?6
				${guard ? `AND ${ctlSql("t.parent_id", "COALESCE(t.root_id, t.id)", "?3", "?5")}` : ""}
				${
					kind === "dep"
						? `AND NOT EXISTS (WITH RECURSIVE r(id) AS (SELECT CAST(?2 AS INTEGER) UNION
							SELECT CAST(l.ref AS INTEGER) FROM r CROSS JOIN task_links l ON l.task_id = r.id AND l.kind = 'dep')
						SELECT 1 FROM r WHERE r.id = t.id)`
						: ""
				}
				${
					// One row for both ends, in the statement: two opposite sends at once cannot both land.
					kind === "relates"
						? `AND NOT EXISTS (SELECT 1 FROM task_links x WHERE x.task_id = CAST(?2 AS INTEGER)
							AND x.kind = 'relates' AND x.ref = CAST(t.id AS TEXT))`
						: ""
				}
				${
					kind === "dep"
						? `AND NOT EXISTS (WITH RECURSIVE up(id) AS (SELECT t.parent_id UNION ALL
							SELECT u.parent_id FROM up CROSS JOIN tasks u ON u.id = up.id WHERE u.parent_id IS NOT NULL)
						SELECT 1 FROM up WHERE up.id = CAST(?2 AS INTEGER))`
						: ""
				}
			 ON CONFLICT DO NOTHING RETURNING *`,
			[kind, ref, actorName(actor), t.id, ownerUserId, version],
		);
		const now = await this.row(ownerUserId, t.id);
		if (!now) throw new TaskError(404, "task-not-found");
		if (!r.results[0]) {
			// Nothing inserted at the same version: the link was already there —
			// unless a cycle or the caller's authority stopped it.
			if (now.version !== version) throw await this.staleOrGone(ownerUserId, now.id);
			if (guard && !(await this.controlsTask(now, me)))
				throw await this.staleOrGone(ownerUserId, now.id);
			if (
				kind === "dep" &&
				((await this.depPath(ownerUserId, Number(ref), now.id)) ||
					(await this.isAncestor(ownerUserId, Number(ref), now)))
			)
				throw new TaskError(409, "dep-cycle", { dep: Number(ref) });
		}
		const links = await this.linksOf(ownerUserId, [now.id]);
		if (r.results[0]) this.publish(now, links);
		return now;
	}

	/**
	 * POST /tasks/:id/links/remove {version, kind, ref} — «Quitar relación»
	 * (or any link): the same roles as adding it. A `relates` is one row for
	 * both ends, so it is removed from whichever end names it. The DELETE is
	 * decided on this element's version; the v45 trigger moves the version of
	 * the element that held the row and records `unlink` there.
	 */
	async unlink(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		body: unknown,
	): Promise<TaskRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const version = b.version;
		if (typeof version !== "number" || !Number.isSafeInteger(version))
			throw new TaskError(400, "version-required");
		const kind = oneOf(b.kind, LINK_KINDS, "bad-link-kind");
		const ref = String(b.ref ?? "").trim();
		if (!ref) throw new TaskError(400, "bad-ref");
		const t = await this.mustSee(ownerUserId, actor, id);
		const me = actor.kind === "agent" ? actor.agent.name : null;
		const ctl = await this.controlsTask(t, me);
		if (actor.kind === "agent") {
			const ctlOnly = kind === "dep" || kind === "duplicates";
			if (!(ctlOnly ? ctl : ctl || me === t.assignee))
				throw new TaskError(403, "not-allowed", {
					field: "links",
					need: ctlOnly ? "coordinator" : "assignee-or-coordinator",
				});
		}
		// Who removes it, for the trigger's event: written on the element(s) that
		// may hold the row first (no version, no event: `updated_by` is not
		// tracked). A write landing in between only changes whose name the
		// history shows, never what was removed.
		await dbQuery(
			// Only within the task's project: `ref` is the caller's (#295).
			`UPDATE tasks SET updated_by = ?1 WHERE owner_user_id = ?2 AND project_id = ?6
				AND id IN (?3, CASE WHEN ?4 = 'relates' THEN CAST(?5 AS INTEGER) END)`,
			[actorName(actor), ownerUserId, t.id, kind, ref, t.project_id],
		);
		const r = await dbQuery<LinkRow>(
			`DELETE FROM task_links WHERE owner_user_id = ?1
				AND ((task_id = ?2 AND kind = ?3 AND ref = ?4)
					OR (?3 = 'relates' AND kind = 'relates' AND ref = ?6 AND task_id = CAST(?4 AS INTEGER)
						AND task_id IN (SELECT p.id FROM tasks p WHERE p.owner_user_id = ?1 AND p.project_id = ?7)))
				AND (SELECT v.version FROM tasks v WHERE v.id = ?2 AND v.owner_user_id = ?1) = ?5
			 RETURNING *`,
			// The id as text too: a JS number binds as a REAL, whose text is "7.0".
			[ownerUserId, t.id, kind, ref, version, String(t.id), t.project_id],
		);
		const now = await this.row(ownerUserId, t.id);
		if (!now) throw new TaskError(404, "task-not-found");
		if (!r.results[0]) {
			if (now.version !== version) throw await this.staleOrGone(ownerUserId, now.id);
			throw new TaskError(404, "link-not-found", { kind, ref });
		}
		for (const x of r.results) {
			const held = x.task_id === now.id ? now : await this.row(ownerUserId, x.task_id);
			if (held) this.publish(held, await this.linksOf(ownerUserId, [held.id]));
		}
		return now;
	}

	/** `anc` is a parent of `t`, or a parent of one, up to the root. */
	private async isAncestor(ownerUserId: string, anc: number, t: TaskRow): Promise<boolean> {
		if (t.parent_id === null) return false;
		const r = await dbQuery(
			`WITH RECURSIVE up(id) AS (SELECT ?2 UNION ALL
				SELECT u.parent_id FROM up CROSS JOIN tasks u ON u.id = up.id AND u.owner_user_id = ?1 WHERE u.parent_id IS NOT NULL)
			 SELECT 1 FROM up WHERE id = ?3 LIMIT 1`,
			[ownerUserId, t.parent_id, anc],
		);
		return r.results.length > 0;
	}

	/** Element `from` depends, directly or not, on `to` (or is it). */
	private async depPath(ownerUserId: string, from: number, to: number): Promise<boolean> {
		const r = await dbQuery(
			`WITH RECURSIVE r(id) AS (SELECT ?1 UNION
				SELECT CAST(l.ref AS INTEGER) FROM r CROSS JOIN task_links l ON l.task_id = r.id AND l.kind = 'dep' AND l.owner_user_id = ?3)
			 SELECT 1 FROM r WHERE r.id = ?2 LIMIT 1`,
			[from, to, ownerUserId],
		);
		return r.results.length > 0;
	}

	/**
	 * POST /tasks/:id/parent {version, parentId | null} — move an element
	 * (Addendum 1 §2–§3). The new parent: of the project, of a greater rank,
	 * not done (an open element); an epic never has one, and a goal (a root
	 * with `origin_key`) stays a root. An agent controls the element AND the
	 * new parent (or, to «sin padre», only the element).
	 *
	 * ONE statement: the element's parent, its subtree's `root_id`, and — when
	 * the root changes — the subtree's consumption (the sum of its
	 * `requests_used`) moved from the old root's `budget_used` to the new
	 * one's. A root that gets a parent hands its coordinator and limit over
	 * (the `reparented` event keeps them); an element left without a parent
	 * becomes a root with the mover as coordinator (the person: the old
	 * root's), the default limit and its subtree's consumption. Ending over a
	 * limit does not refuse the move: the next request is refused.
	 */
	async reparent(ownerUserId: string, actor: TaskActor, id: unknown, body: unknown) {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const version = b.version;
		if (typeof version !== "number" || !Number.isSafeInteger(version))
			throw new TaskError(400, "version-required");
		if (!("parentId" in b)) throw new TaskError(400, "parent-required");
		const t = await this.mustSee(ownerUserId, actor, id);
		const target = b.parentId === null ? null : await this.visible(ownerUserId, actor, b.parentId);
		if (b.parentId !== null && (!target || target.project_id !== t.project_id))
			throw new TaskError(404, "task-not-found", { parentId: b.parentId });
		if ((target?.id ?? null) === t.parent_id) throw new TaskError(400, "nothing-to-change");
		if (t.origin_key !== null)
			throw new TaskError(409, "hierarchy", {
				reason: "goal",
				message: "el objetivo de una solicitud de la persona no cambia de tipo ni de padre",
			});
		if (target && RANK[target.type] <= RANK[t.type])
			throw new TaskError(409, "hierarchy", {
				reason: "parent",
				parent: { id: target.id, type: target.type },
				type: t.type,
			});
		if (target && t.status !== "done") this.checkParentOpen(target);
		const me = actor.kind === "agent" ? actor.agent.name : null;
		if (me !== null) {
			if (!(await this.controlsTask(t, me)))
				throw new TaskError(403, "not-allowed", { field: "parentId", need: "coordinator" });
			if (target && !(await this.controls(ownerUserId, me, target.id, rootOf(target))))
				throw new TaskError(403, "not-allowed", {
					field: "parentId",
					need: "coordinator-of-parent",
				});
		}
		const oldRoot = rootOf(t);
		const newRoot = target ? rootOf(target) : t.id;
		const moves = oldRoot !== newRoot;
		// A new root: the mover coordinates it (the person: the old root's coordinator).
		const coordinator =
			target === null ? (me ?? (await this.row(ownerUserId, oldRoot))?.coordinator ?? null) : null;
		const limit = target === null ? this.acp.config.goalBudget : null;
		const r = await dbQuery<TaskRow>(
			`WITH RECURSIVE sub(id) AS (SELECT ?1 UNION ALL
					SELECT c.id FROM sub CROSS JOIN tasks c ON c.owner_user_id = ?2 AND c.parent_id = sub.id),
				used(n) AS (SELECT COALESCE(SUM(x.requests_used), 0) FROM tasks x WHERE x.id IN (SELECT id FROM sub))
			 UPDATE tasks SET
				parent_id = CASE WHEN id = ?1 THEN ?3 ELSE parent_id END,
				root_id = CASE WHEN id IN (SELECT id FROM sub) THEN ?4 ELSE root_id END,
				coordinator = CASE WHEN id = ?1 THEN ?5 ELSE coordinator END,
				budget_limit = CASE WHEN id = ?1 THEN ?6 ELSE budget_limit END,
				budget_used = CASE
					WHEN id = ?1 THEN CASE WHEN ?3 IS NULL THEN (SELECT n FROM used) ELSE 0 END
					WHEN ?7 = 1 AND id = ?8 THEN budget_used - (SELECT n FROM used)
					WHEN ?7 = 1 AND id = ?4 THEN budget_used + (SELECT n FROM used)
					ELSE budget_used END,
				version = CASE WHEN id = ?1 THEN version + 1 ELSE version END,
				updated_at = CASE WHEN id = ?1 THEN ${NOW} ELSE updated_at END,
				updated_by = CASE WHEN id = ?1 THEN ?9 ELSE updated_by END
			 WHERE owner_user_id = ?2 AND (id IN (SELECT id FROM sub) OR id IN (?8, ?4))
				AND (SELECT v.version FROM tasks v WHERE v.id = ?1 AND v.owner_user_id = ?2) = ?10
				AND (SELECT COALESCE(v.root_id, v.id) FROM tasks v WHERE v.id = ?1 AND v.owner_user_id = ?2) = ?8
				AND (?3 IS NULL OR EXISTS (SELECT 1 FROM tasks p WHERE p.id = ?3 AND p.owner_user_id = ?2
					AND COALESCE(p.root_id, p.id) = ?4 AND ${RANK_SQL("p.type")} > ${RANK_SQL("?11")}
					AND (p.status != 'done' OR ?12 = 'done')))
				${
					me !== null
						? `AND ${ctlSql("(SELECT v.parent_id FROM tasks v WHERE v.id = ?1)", "?8", "?9", "?2")}
							AND (?3 IS NULL OR ${ctlSql("?3", "?4", "?9", "?2")})`
						: ""
				}
			 RETURNING *`,
			[
				t.id,
				ownerUserId,
				target?.id ?? null,
				newRoot,
				coordinator,
				limit,
				moves ? 1 : 0,
				oldRoot,
				actorName(actor),
				version,
				t.type,
				t.status,
			],
		).catch((e: unknown) => {
			if (/hierarchy/.test(String((e as Error)?.message))) return { results: [] as TaskRow[] };
			throw e;
		});
		const moved = r.results.find((x) => x.id === t.id);
		if (!moved) {
			const now = await this.row(ownerUserId, t.id);
			if (now && now.version === version && target) {
				const p = await this.row(ownerUserId, target.id);
				if (!p) throw new TaskError(404, "task-not-found", { parentId: target.id });
				if (RANK[p.type] <= RANK[now.type])
					throw new TaskError(409, "hierarchy", {
						reason: "parent",
						parent: { id: p.id, type: p.type },
						type: now.type,
					});
				if (now.status !== "done") this.checkParentOpen(p);
			}
			throw await this.staleOrGone(ownerUserId, t.id);
		}
		// One frame, the moved element's, marked: the client reads its page again (Addendum 2, G6).
		this.acp.emit(ownerUserId, { type: "task", task: { ...taskView(moved), reparented: true } });
		return {
			task: await this.view(ownerUserId, moved),
			// The consumption that changed root: the person sees what it costs.
			moved: {
				requests: moves ? subtreeUsed(r.results, oldRoot, newRoot, t.id) : 0,
				from: oldRoot,
				to: newRoot,
			},
		};
	}

	/**
	 * POST /tasks/:id/archive {version, archived} — an epic root `done` leaves
	 * (or comes back to) the default view. The person or its coordinator.
	 */
	async archive(ownerUserId: string, actor: TaskActor, id: unknown, body: unknown) {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const version = b.version;
		if (typeof version !== "number" || !Number.isSafeInteger(version))
			throw new TaskError(400, "version-required");
		if (typeof b.archived !== "boolean") throw new TaskError(400, "archived-required");
		const t = await this.mustSee(ownerUserId, actor, id);
		if (t.type !== "epic" || t.parent_id !== null || t.status !== "done")
			throw new TaskError(409, "not-archivable", {
				message: "solo se archiva una épica terminada",
				type: t.type,
				status: t.status,
			});
		if (actor.kind === "agent" && actor.agent.name !== t.coordinator)
			throw new TaskError(403, "not-coordinator", { coordinator: t.coordinator });
		if ((t.archived_at !== null) === b.archived) {
			if (t.version !== version) throw await this.staleOrGone(ownerUserId, t.id);
			return this.view(ownerUserId, t);
		}
		const r = await dbQuery<TaskRow>(
			`UPDATE tasks SET archived_at = ${b.archived ? NOW : "NULL"}, version = version + 1, updated_at = ${NOW}, updated_by = ?
			 WHERE id = ? AND owner_user_id = ? AND version = ? AND status = 'done' RETURNING *`,
			[actorName(actor), t.id, ownerUserId, version],
		);
		const row = r.results[0];
		if (!row) throw await this.staleOrGone(ownerUserId, t.id);
		this.publish(row);
		return this.view(ownerUserId, row);
	}

	/**
	 * POST /tasks/:id/scope-approved {version, questionId? | messageId?} — the person approved
	 * the goal's scope (#794, precisions §4). There is no state for it: the
	 * coordinator asks with a question to the person (AskUserQuestion →
	 * agent_questions, in Pendientes) and, once the person has answered it, records
	 * it here — an event on the goal naming the question. A write decided on a
	 * version, like any other (409 stale), though it changes no column.
	 *
	 * What the backend verifies is that the person ANSWERED (ACP `accept` = the
	 * form was submitted, whatever option was chosen — «ajustar» too), not that
	 * they approved: the coordinator declares the approval, and the event keeps
	 * the person's answer (`answer`, its content, cut at 1000 chars) so anyone
	 * reading the history sees what was actually answered.
	 *
	 * An agent: the root's coordinator, and the question is its own, asked while
	 * working on a message of this goal's request (the chain of `origin_message_id`
	 * when the goal has one); without `questionId`, its latest answered one on
	 * the message it is running. The person may name any of their questions.
	 * Once per question.
	 *
	 * Or the person approved in a message (`messageId`): the backend verifies that
	 * the message is the person's and of this goal — its project, and its
	 * conversation when the goal has one — and the event keeps its text. Whether
	 * that text approves is, again, the coordinator's declaration. Once per message
	 * (a post to several agents is one message, whichever of its rows is named).
	 */
	async scopeApproved(ownerUserId: string, actor: TaskActor, id: unknown, body: unknown) {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const version = b.version;
		if (typeof version !== "number" || !Number.isSafeInteger(version))
			throw new TaskError(400, "version-required");
		const t = await this.mustSee(ownerUserId, actor, id);
		// A root, or a story (#520: continuity is authorised by the root's scope or
		// a story's above the task — the granularity 6B–6F are approved in).
		if (t.parent_id !== null && t.type !== "story")
			throw new TaskError(400, "not-approvable", { rootId: rootOf(t), type: t.type });
		if (t.version !== version) throw await this.staleOrGone(ownerUserId, t.id);
		if (b.messageId !== undefined && b.messageId !== null) {
			if (b.questionId !== undefined && b.questionId !== null)
				throw new TaskError(400, "question-or-message");
			return this.scopeApprovedByMessage(ownerUserId, actor, t, b.messageId);
		}
		const qid = b.questionId === undefined || b.questionId === null ? null : Number(b.questionId);
		if (qid !== null && !Number.isSafeInteger(qid)) throw new TaskError(400, "bad-question");
		type Q = {
			id: number;
			agent: string;
			state: string;
			answer: string | null;
			m_id: number | null;
			m_root: number | null;
		};
		const SEL = `SELECT q.id, q.agent, q.state, q.answer, m.id AS m_id, COALESCE(m.root_id, m.id) AS m_root
			FROM agent_questions q LEFT JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id`;
		let q: Q | undefined;
		if (actor.kind === "agent") {
			await this.mayDeclareScope(t, actor.agent.name);
			let r: { results: Q[] };
			if (qid === null) {
				const cur = await this.acp.runningIn(actor.agent, actor.key);
				if (!cur)
					throw new TaskError(409, "execution-ended", {
						message: "the message this process was started for is no longer running",
					});
				r = await dbQuery<Q>(
					`${SEL} WHERE q.owner_user_id = ? AND q.message_id = ? AND q.agent = ?
					 AND q.state IN ('answered', 'delivered') ORDER BY q.id DESC LIMIT 1`,
					[ownerUserId, cur.id, actor.agent.name],
				);
			} else
				r = await dbQuery<Q>(`${SEL} WHERE q.owner_user_id = ? AND q.id = ? AND q.agent = ?`, [
					ownerUserId,
					qid,
					actor.agent.name,
				]);
			q = r.results[0];
			if (!q) throw new TaskError(404, "question-not-found");
			// Under this goal's request: the question's message is of the chain the goal was made for.
			if (t.origin_message_id !== null && q.m_root !== t.origin_message_id)
				throw new TaskError(409, "question-other-request", { question: q.id });
		} else if (qid !== null) {
			q = (await dbQuery<Q>(`${SEL} WHERE q.owner_user_id = ? AND q.id = ?`, [ownerUserId, qid]))
				.results[0];
			if (!q) throw new TaskError(404, "question-not-found");
		}
		let answerText: string | null = null;
		if (q) {
			let action: unknown = null;
			try {
				const a = q.answer
					? (JSON.parse(q.answer) as { action?: unknown; content?: unknown })
					: null;
				action = a?.action ?? null;
				answerText = a?.content === undefined ? null : JSON.stringify(a.content).slice(0, 1000);
			} catch {}
			if ((q.state !== "answered" && q.state !== "delivered") || action !== "accept")
				throw new TaskError(409, "question-not-accepted", {
					question: q.id,
					state: q.state,
					action,
				});
		}
		const r = await dbQuery<EventRow>(
			`INSERT INTO task_events (owner_user_id, task_id, actor, kind, data)
			 SELECT ?1, ?2, ?3, 'scope-approved', json_object('question', ?4, 'answer', ?5)
			 WHERE ?4 IS NULL OR NOT EXISTS (SELECT 1 FROM task_events e WHERE e.owner_user_id = ?1 AND e.task_id = ?2
				AND e.kind = 'scope-approved' AND json_extract(e.data, '$.question') = ?4)
			 RETURNING *`,
			[ownerUserId, t.id, actorName(actor), q?.id ?? null, answerText],
		);
		if (r.results[0]) this.publish(t);
		return {
			recorded: Boolean(r.results[0]),
			question: q?.id ?? null,
			task: await this.view(ownerUserId, t),
		};
	}

	/**
	 * Who may record the person's approval as an agent: a root's coordinator; a
	 * story's assignee, or whoever controls it (the root's coordinator, the
	 * assignee of an epic above it).
	 */
	private async mayDeclareScope(t: TaskRow, me: string): Promise<void> {
		if (t.parent_id === null) {
			if (me !== t.coordinator)
				throw new TaskError(403, "not-coordinator", { coordinator: t.coordinator });
			return;
		}
		if (me !== t.assignee && !(await this.controlsTask(t, me)))
			throw new TaskError(403, "not-coordinator", { assignee: t.assignee });
	}

	/**
	 * A message of the person that `actor` cites about task `t` (scope-approved
	 * and done `--message`): the person's own request, of the task's project. Who
	 * may cite it is the caller's check; whether its text approves is the agent's
	 * declaration, kept in the event with that text.
	 */
	private async personMessage(
		ownerUserId: string,
		actor: TaskActor,
		t: TaskRow,
		messageId: unknown,
	): Promise<MessageRow> {
		if (typeof messageId !== "number" || !Number.isSafeInteger(messageId))
			throw new TaskError(400, "bad-message");
		const m = await this.acp.message(ownerUserId, messageId);
		// A direct message or another project's is the same 404 as a missing one:
		// an agent does not learn what exists outside its project.
		if (!m || m.project_id !== t.project_id) throw new TaskError(404, "message-not-found");
		// The event keeps the message's text, which the agent then reads: an agent
		// names only a post of the person that reached it (that row, or another row
		// of the same post), never one sent to another agent (#295).
		if (actor.kind === "agent" && m.to_id !== actor.agent.name) {
			const mine = m.client_id
				? await dbQuery<{ n: number }>(
						"SELECT 1 AS n FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ? AND from_id = 'owner' LIMIT 1",
						[ownerUserId, m.client_id, actor.agent.name],
					)
				: { results: [] };
			if (!mine.results.length) throw new TaskError(404, "message-not-found");
		}
		if (m.from_id !== "owner" || m.kind !== "request")
			throw new TaskError(409, "message-not-person", { message: m.id, from: m.from_id });
		return m;
	}

	private async scopeApprovedByMessage(
		ownerUserId: string,
		actor: TaskActor,
		t: TaskRow,
		messageId: unknown,
	) {
		if (actor.kind === "agent") await this.mayDeclareScope(t, actor.agent.name);
		const m = await this.personMessage(ownerUserId, actor, t, messageId);
		if (t.conversation_id !== null && m.conversation_id !== t.conversation_id)
			throw new TaskError(409, "message-other-conversation", { message: m.id });
		const r = await dbQuery<EventRow>(
			`INSERT INTO task_events (owner_user_id, task_id, actor, kind, data)
			 SELECT ?1, ?2, ?3, 'scope-approved', json_object('message', ?4, 'answer', ?5)
			 WHERE NOT EXISTS (SELECT 1 FROM task_events e WHERE e.owner_user_id = ?1 AND e.task_id = ?2
				AND e.kind = 'scope-approved' AND (json_extract(e.data, '$.message') = ?4
					OR json_extract(e.data, '$.message') IN
						(SELECT s.id FROM agent_messages s WHERE s.owner_user_id = ?1 AND s.client_id = ?6)))
			 RETURNING *`,
			[ownerUserId, t.id, actorName(actor), m.id, m.body.slice(0, 1000), m.client_id],
		);
		if (r.results[0]) this.publish(t);
		return {
			recorded: Boolean(r.results[0]),
			question: null,
			message: m.id,
			task: await this.view(ownerUserId, t),
		};
	}

	/** A task as the API answers it after a write: with its links and derived state. */
	async view(ownerUserId: string, t: TaskRow) {
		const links = await this.linksOf(ownerUserId, [t.id]);
		return taskView(t, links, (await this.derive(ownerUserId, [t], links)).get(t.id));
	}

	/**
	 * The derived state of `rows` (header) — the board's reading contract
	 * (#794, third comment): `activity[]` (running / queued / uncertain /
	 * waitOwner / work, each with its agent, conversation and since),
	 * `contradiction`, the dependencies with the other task's status, the run
	 * still going after a reassignment, the budgets (`budget` on a root), its
	 * open external waits (5B) and, on an element with children, its
	 * `progress` (v45). Seven fixed statements whatever the number of rows; no N+1.
	 */
	/**
	 * «Ahora»'s reason (#520) for the tasks and bugs in todo/doing among `rows`:
	 * the rule first (acp/continuation.ts, the one the delivery uses), then
	 * whether its agent is busy, then the project's effective continuity.
	 */
	private async continuationsOf(
		ownerUserId: string,
		rows: TaskRow[],
	): Promise<Map<number, TaskContinuation>> {
		const out = new Map<number, TaskContinuation>();
		const open = rows.filter(
			(t) =>
				(t.type === "task" || t.type === "bug") && (t.status === "todo" || t.status === "doing"),
		);
		if (!open.length) return out;
		const rule = await actionability(
			ownerUserId,
			open.map((t) => t.id),
			this.acp.config,
		);
		const ready = [...rule.values()].filter((a) => a.reason === null);
		const [busy, projects, stop] = await Promise.all([
			ready.length
				? dbQuery<{ to_id: string }>(
						`SELECT j.value AS to_id FROM json_each(?2) j WHERE ${agentBusySql("?1", "j.value")}`,
						[ownerUserId, JSON.stringify([...new Set(ready.map((a) => a.assignee))])],
					)
				: Promise.resolve({ results: [] as { to_id: string }[] }),
			ready.length
				? dbQuery<{
						project_id: string;
						continuation: ContinuationMode;
						automation: ContinuationMode;
					}>(
						"SELECT project_id, continuation, automation FROM projects WHERE owner_user_id = ? AND project_id IN (SELECT value FROM json_each(?))",
						[ownerUserId, JSON.stringify([...new Set(ready.map((a) => a.projectId))])],
					)
				: Promise.resolve({
						results: [] as {
							project_id: string;
							continuation: ContinuationMode;
							automation: ContinuationMode;
						}[],
					}),
			ready.length ? automationStop() : Promise.resolve(null),
		]);
		const busyAgents = new Set(busy.results.map((b) => b.to_id));
		const modes = new Map(
			projects.results.map((p) => [
				p.project_id,
				effectiveContinuation(p.continuation, p.automation, Boolean(stop?.stop.stopped)).effective,
			]),
		);
		// The held ones' why (#526): by the index of what Pendientes holds unseen, few rows.
		const heldIds = [...rule.values()].filter((a) => a.reason === "held").map((a) => a.taskId);
		const held = new Map<number, { id: number; held_reason: string | null }>();
		if (heldIds.length)
			for (const h of (
				await dbQuery<{ id: number; task_id: number; held_reason: string | null }>(
					`SELECT id, task_id, held_reason FROM external_waits INDEXED BY idx_external_waits_held
					 WHERE owner_user_id = ? AND delivery = 'held' AND reviewed_at IS NULL AND kind = 'continuation'
						AND task_id IN (SELECT value FROM json_each(?))
					 ORDER BY id DESC`,
					[ownerUserId, JSON.stringify(heldIds)],
				)
			).results)
				if (!held.has(h.task_id)) held.set(h.task_id, h);
		for (const [id, a] of rule) {
			const h = held.get(id);
			if (a.reason === "held") {
				out.set(id, {
					reason: "held",
					detail: null,
					heldReason: h?.held_reason ?? null,
					...(h ? { waitId: h.id } : {}),
				});
				continue;
			}
			const mode = modes.get(a.projectId) ?? "off";
			const reason: ContinuationReason =
				a.reason ??
				(a.assignee && busyAgents.has(a.assignee)
					? "assignee-busy"
					: mode === "active"
						? "ready"
						: mode);
			out.set(id, { reason, detail: a.detail });
		}
		return out;
	}

	private async derive(
		ownerUserId: string,
		rows: TaskRow[],
		links: LinkRow[],
	): Promise<Map<number, Derived>> {
		const out = new Map<number, Derived>();
		if (!rows.length) return out;
		const ids = JSON.stringify(rows.map((t) => t.id));
		const refs = (kind: LinkKind) => [
			...new Set(links.filter((l) => l.kind === kind).map((l) => l.ref)),
		];
		const workIds = refs("work");
		const depIds = refs("dep").map(Number);
		type Msg = {
			id: number;
			task_id: number;
			to_id: string;
			from_id: string;
			wait_json: string | null;
			state: string;
			conversation_id: string | null;
			created_at: string;
			started_at: string | null;
			finished_at: string | null;
		};
		const none = <T>() => Promise.resolve({ results: [] as T[] });
		const [active, interrupted, questions, works, deps, progress, waits] = await Promise.all([
			dbQuery<Msg>(
				`SELECT id, task_id, to_id, from_id, wait_json, state, conversation_id, created_at, started_at, finished_at FROM agent_messages
				 WHERE owner_user_id = ? AND task_id IN (SELECT value FROM json_each(?)) AND state IN ('pending', 'running')
				 ORDER BY id`,
				[ownerUserId, ids],
			),
			dbQuery<Msg>(
				`SELECT id, task_id, to_id, from_id, wait_json, state, conversation_id, created_at, started_at, finished_at FROM agent_messages
				 WHERE owner_user_id = ? AND task_id IN (SELECT value FROM json_each(?)) AND state = 'uncertain' AND reviewed_at IS NULL
				 ORDER BY id`,
				[ownerUserId, ids],
			),
			// From the few open questions (v28 index) to their message, never the other way.
			dbQuery<{
				id: number;
				agent: string;
				message_id: number;
				task_id: number;
				conversation_id: string | null;
				created_at: string;
			}>(
				`SELECT q.id, q.agent, q.message_id, m.task_id, m.conversation_id, q.created_at FROM agent_questions q
				 CROSS JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
				 WHERE q.owner_user_id = ? AND q.state = 'open' AND m.task_id IN (SELECT value FROM json_each(?))
				 ORDER BY q.id`,
				[ownerUserId, ids],
			),
			workIds.length
				? dbQuery<{
						id: string;
						state: string;
						agent: string | null;
						conversation_id: string | null;
						created_at: string;
					}>(
						`SELECT w.id, w.state, a.name AS agent, w.conversation_id, w.created_at FROM agent_works w
						 LEFT JOIN acp_agents a ON a.agent_id = w.agent_id
						 WHERE w.owner_user_id = ? AND w.id IN (SELECT value FROM json_each(?))`,
						[ownerUserId, JSON.stringify(workIds)],
					)
				: none<{
						id: string;
						state: string;
						agent: string | null;
						conversation_id: string | null;
						created_at: string;
					}>(),
			depIds.length
				? dbQuery<{ id: number; title: string; status: TaskStatus; resolution: Resolution | null }>(
						"SELECT id, title, status, resolution FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND owner_user_id = ?",
						[JSON.stringify(depIds), ownerUserId],
					)
				: none<{ id: number; title: string; status: TaskStatus; resolution: Resolution | null }>(),
			this.progressOf(ownerUserId, ids),
			new ExternalWaits(this.acp).openOfTasks(
				ownerUserId,
				rows.map((t) => t.id),
			),
		]);
		const work = new Map(works.results.map((w) => [w.id, w]));
		const dep = new Map(deps.results.map((d) => [d.id, d]));
		const cfg = this.acp.config;
		const continuations = await this.continuationsOf(ownerUserId, rows);
		for (const t of rows) {
			const of = <T extends { task_id: number }>(l: T[]) => l.filter((x) => x.task_id === t.id);
			const activity: Activity[] = [
				...of(active.results).map((m) => ({
					kind: m.state === "running" ? ("running" as const) : ("queued" as const),
					agent: m.to_id,
					conversationId: m.conversation_id,
					since: m.state === "running" ? m.started_at : m.created_at,
					messageId: m.id,
					startedBy: startedByOf(m),
				})),
				...of(interrupted.results).map((m) => ({
					kind: "uncertain" as const,
					agent: m.to_id,
					conversationId: m.conversation_id,
					since: m.finished_at,
					messageId: m.id,
				})),
				...of(questions.results).map((q) => ({
					kind: "waitOwner" as const,
					agent: q.agent,
					conversationId: q.conversation_id,
					since: q.created_at,
					messageId: q.message_id,
					questionId: q.id,
				})),
				...links
					.filter((l) => l.task_id === t.id && l.kind === "work")
					.map((l) => work.get(l.ref))
					.filter((w) => w && (w.state === "active" || w.state === "creating"))
					.map((w) => ({
						kind: "work" as const,
						agent: w?.agent ?? "",
						conversationId: w?.conversation_id ?? null,
						since: w?.created_at ?? null,
						workId: w?.id,
					})),
				...waits
					.filter((w) => w.task_id === t.id)
					.map((w) => ({
						kind: "externalWait" as const,
						// An open wait always has its agent (only an internal task-deps one may not, and it is born closed).
						agent: w.agent ?? "",
						conversationId: w.conversation_id,
						since: w.created_at,
						// No `messageId`: the declaring message has ended, and clients
						// patch activity by message id when its frames arrive.
						...(w.context ? { workId: w.context } : {}),
						wait: {
							id: w.id,
							kind: w.kind,
							ref: w.ref,
							declaredSha: w.declared_sha,
							headSha: w.head_sha,
							checkedAt: w.checked_at,
							observed: w.observed ? JSON.parse(w.observed) : null,
							// The card's word: «no se puede leer GitHub» only when the project
							// reads and cannot; nothing when automation is off on purpose.
							automation: w.p_automation,
							readState: w.p_read_state,
						},
					})),
			];
			const has = (k: Activity["kind"]) => activity.some((a) => a.kind === k);
			// The most serious first; the declared `done` stays, the contradiction is said.
			const contradiction =
				t.status !== "done"
					? null
					: has("running")
						? "done-with-running"
						: has("work")
							? "done-with-active-work"
							: has("queued")
								? "done-with-queued"
								: has("waitOwner")
									? "done-with-open-question"
									: null;
			const taskLimit = t.requests_limit ?? cfg.taskBudget;
			const goalLimit = t.budget_limit ?? cfg.goalBudget;
			out.set(t.id, {
				activity,
				contradiction,
				dependencies: links
					.filter((l) => l.task_id === t.id && l.kind === "dep")
					.map((l) => {
						const d = dep.get(Number(l.ref));
						return {
							taskId: Number(l.ref),
							title: d?.title ?? null,
							status: d?.status ?? null,
							resolution: d?.resolution ?? null,
						};
					}),
				previousRunActive:
					t.assignee === null
						? []
						: activity
								.filter((a) => a.kind === "running" && a.agent !== t.assignee)
								.map((a) => ({ messageId: a.messageId as number, agent: a.agent })),
				taskBudget: {
					used: t.requests_used,
					limit: taskLimit,
					exhausted: t.requests_used >= taskLimit,
					warn: budgetWarn(t.requests_used, taskLimit),
				},
				budget:
					t.parent_id === null
						? {
								used: t.budget_used,
								limit: goalLimit,
								exhausted: t.budget_used >= goalLimit,
								warn: budgetWarn(t.budget_used, goalLimit),
							}
						: null,
				...(continuations.has(t.id) ? { continuation: continuations.get(t.id) } : {}),
				...(progress.has(t.id)
					? {
							progress: {
								...(progress.get(t.id) as Progress),
								requestsUsed: (progress.get(t.id) as Progress).requestsUsed + t.requests_used,
							},
						}
					: {}),
			});
		}
		return out;
	}

	/**
	 * `Progress` of each of `ids` that has children (Addendum 1 §4: one fixed
	 * statement): its descendants, walked down `idx_tasks_parent`; a leaf is a
	 * descendant with no child. What waits for the person is read from the few
	 * open questions to their message (v28 index) and per descendant by the
	 * partial index of unreviewed interruptions.
	 */
	private async progressOf(ownerUserId: string, ids: string): Promise<Map<number, Progress>> {
		const r = await dbQuery<{
			id: number;
			total: number;
			done: number;
			doing: number;
			blocked: number;
			open_bugs: number;
			awaiting: number;
			requests: number;
		}>(
			`WITH RECURSIVE d(anc, id) AS (
				SELECT c.parent_id, c.id FROM tasks c WHERE c.owner_user_id = ?1 AND c.parent_id IN (SELECT value FROM json_each(?2))
				UNION ALL SELECT d.anc, c.id FROM d CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = d.id),
			x AS (SELECT d.anc, t.*, NOT EXISTS (SELECT 1 FROM tasks k WHERE k.owner_user_id = ?1 AND k.parent_id = t.id) AS leaf
				FROM d CROSS JOIN tasks t ON t.id = d.id)
			 SELECT anc AS id, SUM(leaf) AS total, SUM(leaf AND status = 'done') AS done,
				SUM(leaf AND status IN ('doing', 'review')) AS doing,
				SUM(leaf AND status != 'done' AND (blocked_reason IS NOT NULL OR EXISTS (SELECT 1 FROM task_links l
					JOIN tasks o ON o.id = CAST(l.ref AS INTEGER) WHERE l.task_id = x.id AND l.kind = 'dep' AND o.status != 'done'))) AS blocked,
				SUM(type = 'bug' AND status != 'done') AS open_bugs,
				SUM(status != 'done' AND ((status = 'review' AND reviewer IS NULL)
					OR x.id IN (SELECT m.task_id FROM agent_questions q CROSS JOIN agent_messages m ON m.id = q.message_id
						AND m.owner_user_id = q.owner_user_id WHERE q.owner_user_id = ?1 AND q.state = 'open')
					OR EXISTS (SELECT 1 FROM agent_messages u WHERE u.owner_user_id = ?1 AND u.task_id = x.id
						AND u.state = 'uncertain' AND u.reviewed_at IS NULL))) AS awaiting,
				SUM(requests_used) AS requests
			 FROM x GROUP BY anc`,
			[ownerUserId, ids],
		);
		return new Map(
			r.results.map((p) => [
				p.id,
				{
					total: Number(p.total),
					done: Number(p.done),
					doing: Number(p.doing),
					blocked: Number(p.blocked),
					openBugs: Number(p.open_bugs),
					awaitingOwner: Number(p.awaiting),
					requestsUsed: Number(p.requests),
				},
			]),
		);
	}

	/**
	 * A request refused by a budget: recorded once per limit (until the person
	 * raises it, the next refusals add nothing), on the goal or on the task.
	 */
	async budgetExhausted(ownerUserId: string, actor: string, e: BudgetError): Promise<void> {
		const on = e.budget === "goal" ? e.goalId : e.taskId;
		const r = await dbQuery<EventRow>(
			`INSERT INTO task_events (owner_user_id, task_id, actor, kind, data)
			 SELECT ?1, ?2, ?3, 'budget-exhausted', json_object('budget', ?4, 'limit', ?5, 'used', ?6, 'task', ?7)
			 WHERE NOT EXISTS (SELECT 1 FROM task_events e WHERE e.owner_user_id = ?1 AND e.task_id = ?2 AND e.kind = 'budget-exhausted'
				AND json_extract(e.data, '$.budget') = ?4 AND json_extract(e.data, '$.limit') = ?5)
			 RETURNING *`,
			[ownerUserId, on, actor, e.budget, e.limit, e.used, e.taskId],
		);
		const t = r.results[0] ? await this.row(ownerUserId, on) : null;
		if (t) this.publish(t);
	}

	/**
	 * POST /tasks/:id/budget {add, scope?, also?: [{id, add, scope?}]} — the
	 * person only (the route checks): `goal` (a root's default) raises the
	 * goal's budget, `task` (a child's default) the task's own cap. `also`
	 * raises other caps of the same root in the same decision (§4.1, «lo demás
	 * agotado»): all of them or none — one UPDATE, which applies only if every
	 * task named is still under that root. Additive, so no version: it never
	 * makes an agent's pending write stale. The history trigger records each.
	 * Answers the task's view; with `also`, the others' in `also`.
	 */
	async raiseBudget(ownerUserId: string, id: unknown, body: unknown) {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const t = await this.mustSee(ownerUserId, { kind: "owner" }, id);
		const root = rootOf(t);
		if (b.also !== undefined && (!Array.isArray(b.also) || b.also.length > CHILDREN_MAX))
			throw new TaskError(400, "bad-also", { max: CHILDREN_MAX });
		const asked = [
			{ id: t.id, add: b.add, scope: b.scope },
			...((b.also as unknown[] | undefined) ?? []).map((x) => {
				const o = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
				return { id: o.id, add: o.add, scope: o.scope };
			}),
		];
		const otherIds = asked.slice(1).map((x) => x.id);
		if (otherIds.some((x) => typeof x !== "number" || !Number.isSafeInteger(x)))
			throw new TaskError(400, "bad-also", { max: CHILDREN_MAX });
		const others = otherIds.length
			? (
					await dbQuery<TaskRow>(
						"SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND owner_user_id = ?",
						[JSON.stringify(otherIds), ownerUserId],
					)
				).results
			: [];
		const goal: Record<string, number> = {};
		const own: Record<string, number> = {};
		for (const x of asked) {
			const row = x.id === t.id ? t : others.find((o) => o.id === x.id);
			if (!row) throw new TaskError(404, "task-not-found", { id: x.id });
			if (rootOf(row) !== root)
				throw new TaskError(400, "other-root", { id: row.id, rootId: root });
			const add = x.add;
			if (typeof add !== "number" || !Number.isInteger(add) || add < 1 || add > 10_000)
				throw new TaskError(400, "bad-add", { min: 1, max: 10_000, id: row.id });
			const scope = x.scope === undefined ? (row.parent_id === null ? "goal" : "task") : x.scope;
			if (scope !== "goal" && scope !== "task")
				throw new TaskError(400, "bad-scope", { id: row.id });
			if (scope === "goal" && row.parent_id !== null)
				throw new TaskError(400, "not-a-root", { id: row.id, rootId: row.parent_id });
			const into = scope === "goal" ? goal : own;
			if (into[row.id] !== undefined) throw new TaskError(400, "duplicate", { id: row.id, scope });
			into[row.id] = add;
		}
		const ids = [...new Set(asked.map((x) => x.id as number))];
		const cfg = this.acp.config;
		const g = "(SELECT j.value FROM json_each(?1) j WHERE j.key = CAST(tasks.id AS TEXT))";
		const k = "(SELECT j.value FROM json_each(?2) j WHERE j.key = CAST(tasks.id AS TEXT))";
		const newGoal = `COALESCE(budget_limit, ?3) + ${g}`;
		// A raised root already at 80 % of its new limit was raised by someone
		// looking at that number: told and dismissed for the new limit, no push
		// and no row (§4.1 «pone su aviso en el estado nuevo»). Below 80 %, the
		// columns keep the old limit, so crossing the new one is a new notice.
		const atWarn = `(${g} IS NOT NULL AND ${budgetWarnSql("budget_used", newGoal)})`;
		const r = await dbQuery<TaskRow>(
			`UPDATE tasks SET
				budget_limit = CASE WHEN ${g} IS NULL THEN budget_limit ELSE ${newGoal} END,
				requests_limit = CASE WHEN ${k} IS NULL THEN requests_limit ELSE COALESCE(requests_limit, ?4) + ${k} END,
				budget_warned_limit = CASE WHEN ${atWarn} THEN ${newGoal} ELSE budget_warned_limit END,
				budget_warn_dismissed_limit = CASE WHEN ${atWarn} THEN ${newGoal} ELSE budget_warn_dismissed_limit END,
				updated_at = ${NOW}, updated_by = 'owner'
			 WHERE owner_user_id = ?5 AND id IN (SELECT value FROM json_each(?6))
				AND (SELECT COUNT(*) FROM tasks a WHERE a.owner_user_id = ?5 AND a.id IN (SELECT value FROM json_each(?6))
					AND COALESCE(a.root_id, a.id) = ?7) = ?8
			 RETURNING *`,
			[
				JSON.stringify(goal),
				JSON.stringify(own),
				cfg.goalBudget,
				cfg.taskBudget,
				ownerUserId,
				JSON.stringify(ids),
				root,
				ids.length,
			],
		);
		// Nothing: one of them moved to another root (or went) since the read above.
		if (!r.results.length) throw new TaskError(409, "other-root", { rootId: root });
		for (const row of r.results) this.publish(row);
		const main = r.results.find((x) => x.id === t.id) as TaskRow;
		const view = await this.view(ownerUserId, main);
		if (b.also === undefined) return view;
		const rest = r.results.filter((x) => x.id !== t.id);
		const links = await this.linksOf(
			ownerUserId,
			rest.map((x) => x.id),
		);
		const states = await this.derive(ownerUserId, rest, links);
		return { ...view, also: rest.map((x) => taskView(x, links, states.get(x.id))) };
	}

	/**
	 * POST /tasks/:id/budget-warning/dismiss — the person only: «Está bien así»
	 * on a root's 80 % notice. It records the limit in force, so the notice is
	 * gone for that limit (the next signal is the spent one) and a raise makes
	 * a new one possible. Idempotent: a repeat writes the same value.
	 */
	async dismissBudgetWarning(ownerUserId: string, id: unknown) {
		const t = await this.mustSee(ownerUserId, { kind: "owner" }, id);
		if (t.parent_id !== null) throw new TaskError(400, "not-a-root", { rootId: rootOf(t) });
		const r = await dbQuery<TaskRow>(
			`UPDATE tasks SET budget_warn_dismissed_limit = COALESCE(budget_limit, ?1)
			 WHERE id = ?2 AND owner_user_id = ?3 RETURNING *`,
			[this.acp.config.goalBudget, t.id, ownerUserId],
		);
		const row = r.results[0];
		if (!row) throw new TaskError(404, "task-not-found");
		if (row.budget_warn_dismissed_limit !== t.budget_warn_dismissed_limit) this.publish(row);
		return this.view(ownerUserId, row);
	}

	/** The project a board read is about (`projectId` or `project`): an agent's own, or one of the person's. */
	private async projectOf(ownerUserId: string, actor: TaskActor, want: unknown): Promise<string> {
		noProject(actor);
		// The Manager has no board of its own (E4): it reads one it is authorised
		// for, by id or exact name (ajustes §9.4), or gets the same 404.
		if (actor.kind === "agent" && actor.agent.profile === "manager") {
			const pid =
				typeof want === "string" ? await this.acp.readableProject(actor.agent, want) : null;
			if (pid === null || pid === actor.agent.project_id)
				throw new TaskError(404, "project-not-found");
			return pid;
		}
		if (actor.kind === "agent") {
			const own = actor.agent.project_id as string;
			if (want !== undefined && want !== own) throw new TaskError(404, "project-not-found");
			return own;
		}
		if (typeof want !== "string" || !(await this.acp.ownsProject(ownerUserId, want)))
			throw new TaskError(404, "project-not-found");
		return want;
	}

	/** 409 `stale`: the whole current row (as a read shows it) and its last event — who changed what. */
	private async staleOrGone(ownerUserId: string, id: number): Promise<TaskError> {
		const now = await this.row(ownerUserId, id);
		if (!now) return new TaskError(404, "task-not-found");
		const [task, last] = await Promise.all([
			this.view(ownerUserId, now),
			dbQuery<EventRow>(
				"SELECT * FROM task_events WHERE owner_user_id = ? AND task_id = ? ORDER BY id DESC LIMIT 1",
				[ownerUserId, id],
			),
		]);
		return new TaskError(409, "stale", {
			task,
			lastEvent: last.results[0] ? eventView(last.results[0]) : null,
		});
	}

	/**
	 * GET /tasks/summary — the rail's counters for a project, one statement by
	 * the open-tasks index: open, blocked, and awaiting the person (in review
	 * with no reviewer: only the person can approve it). The `task` event of
	 * /ws/acp carries the changed task, so a client keeps them without rereading.
	 */
	/**
	 * GET /tasks/next[?agent=] — `st task next` (#520): read only. The agent's
	 * next actionable task (acp/continuation.ts: priority, then age), how many
	 * are ready, and the continuity mode of its project — the same rule the
	 * delivery uses, so it never names a task that would not be delivered for
	 * any reason but the mode. An agent asks for itself; the person names one.
	 */
	async next(ownerUserId: string, actor: TaskActor, q: { agent?: unknown }) {
		const agent =
			actor.kind === "agent"
				? this.acp.current(actor.agent)
				: typeof q.agent === "string"
					? await this.acp.byName(ownerUserId, q.agent.replace(/^@/, ""))
					: null;
		if (!agent) throw new TaskError(actor.kind === "agent" ? 404 : 400, "agent-required");
		const { next, ready } = await nextFor(ownerUserId, agent.name, this.acp.config);
		let mode: ReturnType<typeof effectiveContinuation> | null = null;
		if (agent.project_id) {
			const p = await dbQuery<{ continuation: ContinuationMode; automation: ContinuationMode }>(
				"SELECT continuation, automation FROM projects WHERE project_id = ? AND owner_user_id = ?",
				[agent.project_id, ownerUserId],
			);
			const row = p.results[0];
			if (row)
				mode = effectiveContinuation(
					row.continuation,
					row.automation,
					(await automationStop()).stop.stopped,
				);
		}
		return {
			agent: agent.name,
			projectId: agent.project_id ?? null,
			ready,
			next: next && {
				id: next.taskId,
				title: next.title,
				priority: next.priority,
				version: next.version,
			},
			continuation: mode,
		};
	}

	async summary(
		ownerUserId: string,
		actor: TaskActor,
		q: { projectId?: unknown; project?: unknown },
	) {
		const projectId = await this.projectOf(ownerUserId, actor, q.projectId ?? q.project);
		const r = await dbQuery<{
			open: number;
			blocked: number | null;
			awaiting: number | null;
			archived: number;
		}>(
			`SELECT COUNT(*) AS open, SUM(blocked_reason IS NOT NULL) AS blocked,
				SUM(status = 'review' AND reviewer IS NULL) AS awaiting,
				(SELECT COUNT(*) FROM tasks a WHERE a.owner_user_id = ?1 AND a.project_id = ?2 AND a.archived_at IS NOT NULL) AS archived
			 FROM tasks WHERE owner_user_id = ?1 AND project_id = ?2 AND status != 'done'`,
			[ownerUserId, projectId],
		);
		const x = r.results[0];
		return {
			projectId,
			open: Number(x?.open ?? 0),
			blocked: Number(x?.blocked ?? 0),
			awaitingOwner: Number(x?.awaiting ?? 0),
			archived: Number(x?.archived ?? 0),
		};
	}

	/**
	 * GET /tasks/goals — the person's open goals (an open epic root) of every
	 * live project, for Resumen (ux-e7-especificacion §5.2): progress, budget,
	 * the last change in the subtree (newest first) and what of the subtree
	 * waits for the person, per kind — the app counts its decisions with the
	 * same rule as everywhere else (waitsModel), which needs the interrupted
	 * runs by id (one with its report finished is only to see). A page of
	 * `GOALS_MAX`, chosen by id (the newest goals) and only then sorted by
	 * last change: past 100 open goals, an old one with recent activity is
	 * left out. `total` is the real number.
	 *
	 * The roots by the open-tasks index; the open questions and unreviewed
	 * interruptions, few, by their own; then two walks down `idx_tasks_parent`
	 * over the same subtrees: `progressOf` (the board's own) and one that only
	 * names those few hits — never a row per task of the subtree.
	 */
	async goals(ownerUserId: string) {
		const cfg = this.acp.config;
		const live = `EXISTS (SELECT 1 FROM projects p WHERE p.project_id = t.project_id
			AND p.owner_user_id = t.owner_user_id AND p.archived_at IS NULL)`;
		const [roots, count, questions, interrupted] = await Promise.all([
			dbQuery<TaskRow>(
				// INDEXED BY: with no statistics SQLite prefers `idx_tasks_parent` for
				// `parent_id IS NULL`, which walks every root ever made, done ones too.
				`SELECT t.* FROM tasks t INDEXED BY idx_tasks_open WHERE t.owner_user_id = ?1 AND t.status != 'done'
				 AND t.parent_id IS NULL AND t.type = 'epic' AND ${live}
				 ORDER BY t.id DESC LIMIT ?2`,
				[ownerUserId, GOALS_MAX],
			),
			dbQuery<{ n: number }>(
				`SELECT COUNT(*) AS n FROM tasks t INDEXED BY idx_tasks_open WHERE t.owner_user_id = ?1 AND t.status != 'done'
				 AND t.parent_id IS NULL AND t.type = 'epic' AND ${live}`,
				[ownerUserId],
			),
			dbQuery<{ task_id: number }>(
				`SELECT m.task_id FROM agent_questions q
				 CROSS JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
				 WHERE q.owner_user_id = ?1 AND q.state = 'open' AND m.task_id IS NOT NULL`,
				[ownerUserId],
			),
			dbQuery<{ id: number; task_id: number }>(
				`SELECT id, task_id FROM agent_messages INDEXED BY idx_agent_messages_unreviewed
				 WHERE owner_user_id = ?1 AND state = 'uncertain' AND reviewed_at IS NULL AND task_id IS NOT NULL`,
				[ownerUserId],
			),
		]);
		const ids = JSON.stringify(roots.results.map((r) => r.id));
		const hits = [...new Set([...questions.results, ...interrupted.results].map((x) => x.task_id))];
		const [walk, progress] = roots.results.length
			? await Promise.all([
					dbQuery<{ root: number; last: string; approvals: number; spent: number; hits: string }>(
						`WITH RECURSIVE d(root, id) AS (
							SELECT value, value FROM json_each(?2)
							UNION ALL SELECT d.root, c.id FROM d CROSS JOIN tasks c ON c.owner_user_id = ?1 AND c.parent_id = d.id)
						 SELECT d.root, MAX(t.updated_at) AS last,
							SUM(t.status = 'review' AND t.reviewer IS NULL) AS approvals,
							SUM(t.status != 'done' AND t.requests_used >= COALESCE(t.requests_limit, ?3)) AS spent,
							json_group_array(t.id) FILTER (WHERE t.id IN (SELECT value FROM json_each(?4))) AS hits
						 FROM d CROSS JOIN tasks t ON t.id = d.id GROUP BY d.root`,
						[ownerUserId, ids, cfg.taskBudget, JSON.stringify(hits)],
					),
					this.progressOf(ownerUserId, ids),
				])
			: [{ results: [] }, new Map<number, Progress>()];
		const of = new Map(walk.results.map((w) => [w.root, w]));
		const goals = roots.results.map((t) => {
			const w = of.get(t.id);
			const mine = new Set<number>(w ? (JSON.parse(w.hits) as number[]) : []);
			const limit = t.budget_limit ?? cfg.goalBudget;
			const exhausted = t.budget_used >= limit;
			const p = progress.get(t.id);
			return {
				id: t.id,
				projectId: t.project_id,
				title: t.title,
				total: p?.total ?? 0,
				done: p?.done ?? 0,
				budget: { used: t.budget_used, limit, exhausted, warn: budgetWarn(t.budget_used, limit) },
				lastActivityAt: w?.last ?? t.updated_at,
				waits: {
					questions: questions.results.filter((q) => mine.has(q.task_id)).length,
					approvals: Number(w?.approvals ?? 0),
					// One row per spent cap, as /inbox lists them: the goal's and each task's own.
					budgets: (exhausted ? 1 : 0) + Number(w?.spent ?? 0),
					interrupted: interrupted.results.filter((m) => mine.has(m.task_id)).map((m) => m.id),
				},
			};
		});
		goals.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || b.id - a.id);
		return { goals, total: Number(count.results[0]?.n ?? 0) };
	}
}
