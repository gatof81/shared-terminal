// taskModel.ts — the task board's pure part (4B): the board as read plus the
// live frames of /ws/acp, and the words its cards say. No DOM, no network.
//
// Two kinds of state, never mixed (docs/ACP_AGENTS.md §4c): what was DECLARED
// (status, blocked, priority, people — the `task` frames) and what is DERIVED
// from messages, questions and works (`activity`, the contradiction — a read,
// kept current here by the same frames the chats use). Nothing derived ever
// changes a declared field.

import type {
	AcpMessage,
	AcpQuestion,
	AcpTask,
	AcpTaskPage,
	AcpTaskSummary,
	AcpWork,
	ExternalWait,
	ProjectAutomation,
	TaskActivity,
	TaskBudget,
	TaskEvent,
	TaskPriority,
	TaskProgress,
	TaskStatus,
	TaskType,
} from "./api.js";
import { percentText } from "./budgetModel.js";
import { continuationOf, continuationWhy, startedByText } from "./continuationModel.js";
import { libraryDate } from "./format.js";
import { cardWaitText, waitWhat } from "./waitModel.js";

export const STATUS: Record<TaskStatus, string> = {
	todo: "Por hacer",
	doing: "En progreso",
	review: "En revisión",
	done: "Terminado",
};
/** The Kanban's columns. */
export const COLUMNS: readonly TaskStatus[] = ["todo", "doing", "review", "done"];
/** The list's groups (narrow): in the order one supervises. */
export const GROUPS: readonly TaskStatus[] = ["doing", "review", "todo", "done"];
/** A group of the list with nothing in it. */
export const NOTHING: Record<TaskStatus, string> = {
	todo: "Nada por hacer",
	doing: "Nada en progreso",
	review: "Nada en revisión",
	done: "Nada terminado",
};
/** The types' names in the interface (S7: the API keeps epic|story|task|bug). */
export const TYPE: Record<TaskType, string> = {
	epic: "Épica",
	story: "Historia",
	task: "Tarea",
	bug: "Bug",
};
/** epic > story > task > bug: a parent's rank is strictly greater (#1022). */
export const RANK: Record<TaskType, number> = { epic: 4, story: 3, task: 2, bug: 1 };
/** «la épica», «el bug»: the type with its article, lower case. */
export function typeNoun(t: TaskType): string {
	return `${t === "bug" ? "el" : "la"} ${TYPE[t].toLowerCase()}`;
}
export const PRIORITY: Record<TaskPriority, string> = {
	low: "Baja",
	normal: "Normal",
	high: "Alta",
};

// ── The board ───────────────────────────────────────────────────────────────

export interface Board {
	tasks: ReadonlyMap<number, AcpTask>;
	/** Cursors of the next pages; null: everything is here. */
	nextOpen: number | null;
	nextDone: string | null;
}

/**
 * A budget as a frame left it: `exhausted` follows the numbers; `warn` (the
 * 80 %, I-14) is the backend's and comes only with a read — a frame keeps the
 * one read last while its numbers stand, and drops it when they move.
 */
function withBudget(
	b: TaskBudget | null | undefined,
	was?: TaskBudget | null | undefined,
): TaskBudget | null {
	if (!b) return null;
	const exhausted = b.limit !== null && b.used >= b.limit;
	const same = was && was.used === b.used && was.limit === b.limit;
	const warn = !exhausted && (b.warn ?? (same ? was.warn : undefined)) === true;
	return { ...b, exhausted, warn };
}

export function boardOf(page: AcpTaskPage): Board {
	return {
		// The ancestors first: a page's own rows are as new or newer.
		tasks: new Map([...(page.ancestors ?? []), ...page.open, ...page.done].map((t) => [t.id, t])),
		nextOpen: page.nextOpen,
		nextDone: page.nextDone,
	};
}

/** `page`, the one after the board's `which` cursor, added (its rows win: they are newer). */
export function addPage(b: Board, page: AcpTaskPage, which: "open" | "done"): Board {
	const fresh = boardOf(page);
	return {
		tasks: new Map([...b.tasks, ...fresh.tasks]),
		nextOpen: which === "open" ? page.nextOpen : b.nextOpen,
		nextDone: which === "done" ? page.nextDone : b.nextDone,
	};
}

/**
 * The board read again (its first page). The older done tasks the person had
 * paged in stay — they are past the fresh page's end — with their cursor.
 */
export function reread(prev: Board, page: AcpTaskPage): Board {
	const fresh = boardOf(page);
	const end = /~(\d+)$/.exec(page.nextDone ?? "");
	const last = page.done.at(-1);
	if (!end || !last?.doneAt || !prev.tasks.has(last.id)) return fresh;
	const older = [...prev.tasks.values()].filter(
		(t) =>
			!fresh.tasks.has(t.id) &&
			t.status === "done" &&
			t.doneAt !== null &&
			(t.doneAt < last.doneAt! || (t.doneAt === last.doneAt && t.id < last.id)),
	);
	if (!older.length) return fresh;
	return {
		tasks: new Map([...fresh.tasks, ...older.map((t) => [t.id, t] as const)]),
		nextOpen: fresh.nextOpen,
		nextDone: prev.nextDone,
	};
}

// ── Live frames ─────────────────────────────────────────────────────────────

const ACTIVITY_ORDER: readonly TaskActivity["kind"][] = [
	"running",
	"queued",
	"uncertain",
	"waitOwner",
	"work",
	"externalWait",
];

/** The task with another activity: what follows from it (as the backend derives it) with it. */
function withActivity(t: AcpTask, activity: TaskActivity[]): AcpTask {
	const list = [...activity].sort(
		(a, b) =>
			ACTIVITY_ORDER.indexOf(a.kind) - ACTIVITY_ORDER.indexOf(b.kind) ||
			(a.messageId ?? 0) - (b.messageId ?? 0),
	);
	const has = (k: TaskActivity["kind"]) => list.some((a) => a.kind === k);
	return {
		...t,
		activity: list,
		contradiction:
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
								: null,
		previousRunActive:
			t.assignee === null
				? []
				: list
						.filter((a) => a.kind === "running" && a.agent !== t.assignee)
						.map((a) => ({ messageId: a.messageId as number, agent: a.agent })),
	};
}

/** `b` with these tasks in it (the same board when nothing changed). */
function patched(b: Board, changed: AcpTask[]): Board {
	if (!changed.length) return b;
	return { ...b, tasks: new Map([...b.tasks, ...changed.map((t) => [t.id, t] as const)]) };
}

/**
 * A task as a write left it: a frame (declared part only: what is derived
 * stays) or an answer of the API (whole). One older than what is known
 * changes nothing. A budget raised bumps no version, so an equal one applies.
 */
export function applyTask(b: Board, t: AcpTask): Board {
	const prev = b.tasks.get(t.id);
	if (prev && t.version < prev.version) return b;
	const links = t.links ?? prev?.links ?? [];
	const limit = (own: TaskBudget | null | undefined, was: TaskBudget | null | undefined) =>
		own?.limit ?? was?.limit ?? null;
	const next: AcpTask = {
		...prev,
		...t,
		links,
		budget: t.budget
			? withBudget(
					{ used: t.budget.used, limit: limit(t.budget, prev?.budget), warn: t.budget.warn },
					prev?.budget,
				)
			: null,
		taskBudget:
			withBudget(
				{
					used: t.requestsUsed,
					limit: limit(t.taskBudget, prev?.taskBudget),
					warn: t.taskBudget?.warn,
				},
				prev?.taskBudget,
			) ?? undefined,
		dependencies:
			t.dependencies ??
			links
				.filter((l) => l.kind === "dep")
				.map((l) => {
					const id = Number(l.ref);
					const was = prev?.dependencies?.find((d) => d.taskId === id);
					const on = b.tasks.get(id);
					return {
						taskId: id,
						title: on?.title ?? was?.title ?? null,
						status: on?.status ?? was?.status ?? null,
						resolution: on?.resolution ?? was?.resolution ?? null,
					};
				}),
	};
	return patched(b, [withActivity(next, t.activity ?? prev?.activity ?? [])]);
}

/** A message row written: where it stands in its task's activity. */
export function applyMessage(b: Board, m: AcpMessage): Board {
	const kind =
		m.state === "running"
			? "running"
			: m.state === "pending"
				? "queued"
				: m.state === "uncertain" && !m.reviewed_at
					? "uncertain"
					: null;
	const isRow = (a: TaskActivity) =>
		a.messageId === m.id && (a.kind === "running" || a.kind === "queued" || a.kind === "uncertain");
	const changed: AcpTask[] = [];
	for (const t of b.tasks.values()) {
		const mine = kind !== null && m.task_id === t.id;
		const list = t.activity ?? [];
		if (!mine && !list.some(isRow)) continue;
		const rest = list.filter((a) => !isRow(a));
		if (mine)
			rest.push({
				kind: kind as "running" | "queued" | "uncertain",
				agent: m.to_id,
				conversationId: m.conversation_id ?? null,
				since: kind === "running" ? m.started_at : kind === "queued" ? m.created_at : m.finished_at,
				messageId: m.id,
			});
		changed.push(withActivity(t, rest));
	}
	return patched(b, changed);
}

/** A question asked or closed: it belongs to the task of the message that asked it. */
export function applyQuestion(b: Board, q: AcpQuestion): Board {
	const changed: AcpTask[] = [];
	for (const t of b.tasks.values()) {
		const list = t.activity ?? [];
		const known = list.some((a) => a.kind === "waitOwner" && a.questionId === q.id);
		const of = list.find((a) => a.kind !== "waitOwner" && a.messageId === q.message_id);
		const open = q.state === "open" && q.message_id !== null && (known || of !== undefined);
		if (known === open) continue;
		const rest = list.filter((a) => !(a.kind === "waitOwner" && a.questionId === q.id));
		if (open)
			rest.push({
				kind: "waitOwner",
				agent: q.agent,
				conversationId: of?.conversationId ?? null,
				since: q.created_at,
				messageId: q.message_id ?? undefined,
				questionId: q.id,
			});
		changed.push(withActivity(t, rest));
	}
	return patched(b, changed);
}

/**
 * A wait as its frame left it (Stage 5B): an open one is its task's
 * `externalWait` activity (as the backend derives it), a closed one leaves
 * it. `project`: the mode and read state the card's word needs (unknown:
 * what another wait of the project on the board says, else as if reading).
 */
export function applyWait(b: Board, w: ExternalWait, project: ProjectAutomation | null): Board {
	const changed: AcpTask[] = [];
	const sibling = [...b.tasks.values()]
		.flatMap((t) => t.activity ?? [])
		.find((a) => a.kind === "externalWait" && a.wait)?.wait;
	for (const t of b.tasks.values()) {
		const list = t.activity ?? [];
		const was = list.find((a) => a.kind === "externalWait" && a.wait?.id === w.id);
		const mine = w.state === "open" && w.taskId === t.id;
		if (!was && !mine) continue;
		const rest = list.filter((a) => a !== was);
		if (mine)
			rest.push({
				kind: "externalWait",
				agent: w.agent ?? "",
				conversationId: w.conversationId,
				since: w.createdAt,
				...(w.context ? { workId: w.context } : {}),
				wait: {
					id: w.id,
					kind: w.kind,
					ref: w.ref,
					declaredSha: w.declaredSha,
					headSha: w.headSha,
					checkedAt: w.checkedAt,
					observed: w.observed,
					automation:
						project?.automation ?? was?.wait?.automation ?? sibling?.automation ?? "observe",
					readState: project
						? project.read.state
						: (was?.wait?.readState ?? sibling?.readState ?? null),
				},
			});
		changed.push(withActivity(t, rest));
	}
	return patched(b, changed);
}

/** A project's mode or read state changed: its tasks' open waits say it (the card's word). */
export function applyAutomation(b: Board, a: ProjectAutomation): Board {
	const changed: AcpTask[] = [];
	for (const t of b.tasks.values()) {
		if (t.projectId !== a.projectId) continue;
		const list = t.activity ?? [];
		if (
			!list.some(
				(x) =>
					x.kind === "externalWait" &&
					x.wait &&
					(x.wait.automation !== a.automation || x.wait.readState !== a.read.state),
			)
		)
			continue;
		changed.push(
			withActivity(
				t,
				list.map((x) =>
					x.kind === "externalWait" && x.wait
						? { ...x, wait: { ...x.wait, automation: a.automation, readState: a.read.state } }
						: x,
				),
			),
		);
	}
	return patched(b, changed);
}

/** The works as the rail just read them: which linked ones are active. */
export function applyWorks(b: Board, works: readonly AcpWork[]): Board {
	const byId = new Map(works.map((w) => [w.id, w]));
	const changed: AcpTask[] = [];
	for (const t of b.tasks.values()) {
		const list = t.activity ?? [];
		const linked = (t.links ?? []).filter((l) => l.kind === "work" && byId.has(l.ref));
		const active = linked
			.map((l) => byId.get(l.ref)!)
			.filter((w) => w.state === "active" || w.state === "creating");
		const was = list.filter((a) => a.kind === "work" && a.workId && byId.has(a.workId));
		if (
			was.length === active.length &&
			active.every((w) => was.some((a) => a.workId === w.id && a.agent === w.agent))
		)
			continue;
		const gone = new Set(was.map((a) => a.workId));
		changed.push(
			withActivity(t, [
				...list.filter((a) => a.kind !== "work" || !gone.has(a.workId)),
				...active.map((w) => ({
					kind: "work" as const,
					agent: w.agent,
					conversationId: w.conversationId,
					since: w.createdAt,
					workId: w.id,
				})),
			]),
		);
	}
	return patched(b, changed);
}

// ── What is where ───────────────────────────────────────────────────────────

/** The epics (an epic is always a root: nothing outranks it). A goal is an epic. */
export function epicIds(b: Board): Set<number> {
	const ids = new Set<number>();
	for (const t of b.tasks.values()) if (t.type === "epic") ids.add(t.id);
	return ids;
}

/** Its root: an epic's stripe, or «Sin épica». */
const rootOf = (t: AcpTask) => t.rootId ?? t.id;

/** The ancestors of `t` on the board, root first (as far as they are read). */
export function pathOf(b: Board, t: AcpTask): AcpTask[] {
	const out: AcpTask[] = [];
	const seen = new Set<number>([t.id]);
	for (let p = t.parentId === null ? null : b.tasks.get(t.parentId); p; ) {
		if (seen.has(p.id)) break;
		seen.add(p.id);
		out.unshift(p);
		p = p.parentId === null ? undefined : b.tasks.get(p.parentId);
	}
	return out;
}

export interface Lane {
	/** The epic's id; null: «Sin épica» (the other roots and what is under them). */
	goalId: number | null;
	/** The epic's row (null when it is not on a page read so far). */
	goal: AcpTask | null;
	/** Every descendant, flattened (#1022 §4). */
	tasks: AcpTask[];
	/** Done, with nothing open under it as far as it is read. */
	finished: boolean;
}

/** Done last and newest first; the rest by id. */
function byPlace(a: AcpTask, b: AcpTask): number {
	if (a.status === "done" && b.status === "done")
		return (b.doneAt ?? "").localeCompare(a.doneAt ?? "") || b.id - a.id;
	return a.id - b.id;
}

/** The board's stripes: the epics in course, «Sin épica», the finished epics (newest first). */
export function lanes(b: Board): Lane[] {
	const ids = epicIds(b);
	const under = new Map<number | null, AcpTask[]>();
	for (const t of b.tasks.values()) {
		if (ids.has(t.id)) continue;
		const root = rootOf(t);
		const key = ids.has(root) ? root : null;
		const list = under.get(key);
		if (list) list.push(t);
		else under.set(key, [t]);
	}
	const goals = [...ids]
		.sort((x, y) => x - y)
		.map((id): Lane => {
			const goal = b.tasks.get(id) ?? null;
			const tasks = (under.get(id) ?? []).sort(byPlace);
			return {
				goalId: id,
				goal,
				tasks,
				finished: (goal?.status ?? "done") === "done" && tasks.every((t) => t.status === "done"),
			};
		});
	const loose = (under.get(null) ?? []).sort(byPlace);
	return [
		...goals.filter((l) => !l.finished),
		...(loose.length ? [{ goalId: null, goal: null, tasks: loose, finished: false }] : []),
		...goals.filter((l) => l.finished).reverse(),
	];
}

/** The elements that are not epics, by declared status. */
export function byStatus(b: Board): Record<TaskStatus, AcpTask[]> {
	const ids = epicIds(b);
	const out: Record<TaskStatus, AcpTask[]> = { todo: [], doing: [], review: [], done: [] };
	for (const t of b.tasks.values()) if (!ids.has(t.id)) out[t.status].push(t);
	for (const s of COLUMNS) out[s].sort(byPlace);
	return out;
}

/** A column's count: `50+` while there are pages of it not read. */
export function countText(b: Board, s: TaskStatus, n: number): string {
	const more = s === "done" ? b.nextDone !== null : b.nextOpen !== null;
	return more ? `${n}+` : String(n);
}

/** The board's line under its title: «3 épicas · 14 abiertas». */
export function boardSub(b: Board): string {
	const ids = epicIds(b);
	let epics = 0;
	let open = 0;
	for (const t of b.tasks.values()) {
		if (t.status === "done") continue;
		if (ids.has(t.id)) epics++;
		else open++;
	}
	const more = b.nextOpen !== null ? "+" : "";
	const parts = epics ? [`${epics}${more} ${epics === 1 && !more ? "épica" : "épicas"}`] : [];
	parts.push(`${open}${more} ${open === 1 && !more ? "abierta" : "abiertas"}`);
	return parts.join(" · ");
}

/**
 * How far an element with children is (#1022: computed by the backend over
 * its leaf descendants, done ones included — never counted from the pages
 * read). `short`: «3 de 8»; `text`: with what else applies; `label`: in words.
 */
export function progressText(p: TaskProgress | undefined | null): {
	short: string;
	text: string;
	label: string;
} | null {
	if (!p || p.total === 0) return null;
	const short = `${p.done} de ${p.total}`;
	const more: string[] = [];
	if (p.doing) more.push(`${p.doing} en curso`);
	if (p.blocked) more.push(`${p.blocked} ${p.blocked === 1 ? "bloqueada" : "bloqueadas"}`);
	return {
		short,
		text: [short, ...more].join(" · "),
		label: [`${short} terminadas`, ...more].join(", "),
	};
}

/** «2 bugs abiertos». */
export function bugsLabel(n: number): string {
	return `${n} ${n === 1 ? "bug abierto" : "bugs abiertos"}`;
}

/**
 * An element's progress as a stripe or a pill says it: the backend's, else
 * (a frame before the first read) nothing — never a count of the pages read.
 */
export function progress(t: AcpTask | null): { text: string; done: number; total: number | null } {
	const p = t?.progress;
	if (!p || p.total === 0) return { text: "", done: 0, total: null };
	return { text: `${p.done} de ${p.total} terminadas`, done: p.done, total: p.total };
}

// ── What a card says ────────────────────────────────────────────────────────

/** A time: «10:41» today, «30/11 10:41» another day. */
export function when(iso: string | null, now: number): string {
	const d = new Date(iso ?? "");
	if (Number.isNaN(d.getTime())) return "";
	const two = (n: number) => String(n).padStart(2, "0");
	const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
	return d.toDateString() === new Date(now).toDateString()
		? hm
		: `${two(d.getDate())}/${two(d.getMonth() + 1)} ${hm}`;
}

export interface ActivityLine {
	kind: TaskActivity["kind"];
	text: string;
	activity: TaskActivity;
}

interface LineContext {
	titleOf: (conversationId: string) => string | null;
	now: number;
	/** «en cola para @x — <why>», as the agents' queues say it (nothing is deduced here). */
	waitOf: (a: TaskActivity) => string;
}

/**
 * The derived lines («Ahora»), in the words of 3B's Equipo. A run that waits
 * on the person says only that it does.
 */
export function activityLines(t: AcpTask, ctx: LineContext): ActivityLine[] {
	const list = t.activity ?? [];
	const asking = new Set(list.filter((a) => a.kind === "waitOwner").map((a) => a.messageId));
	return list
		.filter((a) => a.kind !== "running" || !asking.has(a.messageId))
		.map((a) => ({ kind: a.kind, text: lineText(a, ctx), activity: a }));
}

function lineText(a: TaskActivity, ctx: LineContext): string {
	switch (a.kind) {
		case "running": {
			const topic = a.conversationId ? ctx.titleOf(a.conversationId) : null;
			const since = when(a.since, ctx.now);
			// Started by a continuation (§4.3 a): «· siguió solo: se cerró #21».
			const by = startedByText(a.startedBy);
			return `@${a.agent} trabajando${topic ? ` en «${topic}»` : ""}${since ? ` desde ${since}` : ""}${by ? ` · ${by}` : ""}`;
		}
		case "queued":
			return ctx.waitOf(a);
		case "uncertain":
			return `ejecución de @${a.agent} interrumpida`;
		case "waitOwner":
			return `@${a.agent} espera tu respuesta`;
		case "work":
			return `trabajo ⎇ ${a.workId} activo`;
		case "externalWait":
			return `@${a.agent} espera ${a.wait ? waitWhat(a.wait) : "algo externo"}`;
	}
}

export interface Flag {
	kind: "block" | "ext" | "dep" | "spent" | "contra";
	text: string;
}

const CONTRADICTION = new Map([
	["done-with-running", "Terminado, pero con trabajo activo"],
	["done-with-active-work", "Terminado, pero con trabajo activo"],
	["done-with-queued", "Terminado, pero con un mensaje en cola"],
	["done-with-open-question", "Terminado, pero con una pregunta sin responder"],
]);

/** The signals that are not activity: declared ones, dependencies, budgets, the contradiction. */
export function flags(t: AcpTask, b: Board): Flag[] {
	const out: Flag[] = [];
	if (t.contradiction)
		out.push({
			kind: "contra",
			text: CONTRADICTION.get(t.contradiction) ?? "Terminado, pero con actividad",
		});
	if (t.status === "done") return out;
	if (t.blockedReason) out.push({ kind: "block", text: `Bloqueada: ${t.blockedReason}` });
	for (const l of t.links ?? [])
		if (l.kind === "external") out.push({ kind: "ext", text: `Espera algo externo: ${l.ref}` });
	for (const d of t.dependencies ?? []) {
		// The row on the board is newer than what the last read said of it.
		const status = b.tasks.get(d.taskId)?.status ?? d.status;
		if (status && status !== "done")
			out.push({
				kind: "dep",
				text: `Depende de #${d.taskId} (${STATUS[status].toLowerCase()})`,
			});
	}
	// A loose task's root limit shows only when it is what stops it (a goal's is in its stripe).
	if (t.parentId === null && t.budget?.exhausted && !epicIds(b).has(t.id))
		out.push({
			kind: "spent",
			text: `Presupuesto de la raíz agotado (${t.budget.used}/${t.budget.limit})`,
		});
	if (t.taskBudget?.exhausted)
		out.push({
			kind: "spent",
			text: `Presupuesto de la tarea agotado (${t.taskBudget.used}/${t.taskBudget.limit})`,
		});
	return out;
}

/** In review with nobody to review it: only the person can approve it. */
export function awaitsOwner(t: AcpTask): boolean {
	return t.status === "review" && t.reviewer === null;
}

// ── Tablero B: one word per card, «Te esperan» ─────────────────────────────

export type WordTone = "warn" | "err" | "busy" | "off";
export interface TaskWord {
	text: string;
	tone: WordTone;
}

/** The root's own budget is spent (a goal's is said in its stripe, a loose root's on its card). */
function rootSpent(t: AcpTask): boolean {
	return t.parentId === null && t.budget?.exhausted === true;
}

/**
 * A task's one word (DESIGN.md STA-15): the first that applies, in this
 * order — what waits for the person, what went wrong, what is in course, what
 * waits for something else. Null: the column already says it.
 */
export function taskWord(t: AcpTask, b: Board): TaskWord | null {
	const list = t.activity ?? [];
	const has = (k: TaskActivity["kind"]) => list.some((a) => a.kind === k);
	const open = t.status !== "done";
	if (has("waitOwner")) return { text: "espera tu respuesta", tone: "warn" };
	if (awaitsOwner(t)) return { text: "espera tu aprobación", tone: "warn" };
	if (has("uncertain")) return { text: "ejecución interrumpida", tone: "err" };
	// Open waits of a project that cannot read GitHub (one turned off on purpose
	// says nothing: the card does not alarm about what the person switched off).
	const waits = list.flatMap((a) => (a.kind === "externalWait" && a.wait ? [a.wait] : []));
	if (waits.some((w) => w.readState === "unreadable" && w.automation !== "off"))
		return { text: "no se puede leer GitHub", tone: "err" };
	if (open && (t.taskBudget?.exhausted || rootSpent(t)))
		return { text: "sin presupuesto", tone: "warn" };
	if (t.contradiction) return { text: "terminada con actividad", tone: "err" };
	if (open && t.blockedReason) return { text: "bloqueada", tone: "err" };
	if (has("running")) return { text: "trabajando", tone: "busy" };
	if (has("queued")) return { text: "en cola", tone: "busy" };
	// I-14: its budget at 80 % — in words (COL-3), never over what is in course.
	const near = open
		? [t.taskBudget, t.parentId === null ? t.budget : null].find((x) => x?.warn)
		: null;
	if (near && near.limit !== null)
		return { text: `presupuesto al ${percentText(near.used, near.limit)}`, tone: "warn" };
	if (open) {
		// The row on the board is newer than what the last read said of it (as flags()).
		const dep = (t.dependencies ?? []).find((d) => {
			const status = b.tasks.get(d.taskId)?.status ?? d.status;
			return status !== null && status !== "done";
		});
		if (dep) return { text: `espera a #${dep.taskId}`, tone: "off" };
		const waiting = cardWaitText(waits);
		if (waiting) return { text: waiting, tone: "off" };
		if ((t.links ?? []).some((l) => l.kind === "external"))
			return { text: "espera algo externo", tone: "off" };
	}
	// A parent's work runs in what it contains: its own silence says nothing (the mockups' stripes).
	if (t.status === "doing" && !epicIds(b).has(t.id) && !t.progress?.total)
		return { text: "sin actividad", tone: "off" };
	// Closed another way than done (#1022 §1.2): said, muted, never struck through.
	if (t.status === "done" && t.resolution === "wontdo") return { text: "no se hace", tone: "off" };
	if (t.status === "done" && t.resolution === "duplicate")
		return { text: `duplicada de #${t.duplicateOf ?? "?"}`, tone: "off" };
	return null;
}

export type WaitKind = "question" | "approval" | "interrupted" | "budget";
export interface WaitItem {
	kind: WaitKind;
	task: AcpTask;
	/** The question or the interruption. */
	activity?: TaskActivity;
	/** Which budget is spent: the root's (`goal`) or the task's own. */
	budget?: "goal" | "task";
}

const WAIT_ORDER: readonly WaitKind[] = ["question", "approval", "interrupted", "budget"];

/**
 * What waits for the person on the board read so far (DESIGN.md STA-15):
 * one row per thing, not per task — by kind, then oldest first, then by id.
 */
export function waitingItems(b: Board): WaitItem[] {
	const out: WaitItem[] = [];
	const seenQ = new Set<number>();
	const seenM = new Set<number>();
	for (const t of b.tasks.values()) {
		for (const a of t.activity ?? []) {
			if (a.kind === "waitOwner" && a.questionId !== undefined && !seenQ.has(a.questionId)) {
				seenQ.add(a.questionId);
				out.push({ kind: "question", task: t, activity: a });
			} else if (a.kind === "uncertain" && a.messageId !== undefined && !seenM.has(a.messageId)) {
				seenM.add(a.messageId);
				out.push({ kind: "interrupted", task: t, activity: a });
			}
		}
		if (awaitsOwner(t)) out.push({ kind: "approval", task: t });
		if (t.status === "done") continue;
		if (rootSpent(t)) out.push({ kind: "budget", task: t, budget: "goal" });
		if (t.taskBudget?.exhausted) out.push({ kind: "budget", task: t, budget: "task" });
	}
	const key = (w: WaitItem) => (w.activity ? (w.activity.since ?? "") : w.task.updatedAt);
	const tie = (w: WaitItem) => w.activity?.questionId ?? w.activity?.messageId ?? 0;
	return out.sort(
		(x, y) =>
			WAIT_ORDER.indexOf(x.kind) - WAIT_ORDER.indexOf(y.kind) ||
			key(x).localeCompare(key(y)) ||
			x.task.id - y.task.id ||
			tie(x) - tie(y) ||
			(x.budget === y.budget ? 0 : x.budget === "goal" ? -1 : 1),
	);
}

/** «Te esperan»'s count: `N+` while there are open tasks not read. */
export function waitCount(b: Board, n: number): string {
	return b.nextOpen !== null ? `${n}+` : String(n);
}

/**
 * A project's line of tasks in Resumen (#893 R-A §1): the open and blocked
 * counts, muted. What waits for the person is the project's pill beside it
 * (its decisions, waitsModel — I-15), not this line.
 */
export function summaryText(s: AcpTaskSummary): string {
	if (s.open === 0) return "Sin tareas abiertas";
	const parts = [`${s.open} ${s.open === 1 ? "abierta" : "abiertas"}`];
	if (s.blocked) parts.push(`${s.blocked} ${s.blocked === 1 ? "bloqueada" : "bloqueadas"}`);
	return parts.join(" · ");
}

// ── A task's detail ─────────────────────────────────────────────────────────

/** Of two copies of a task, the one that knows more (an equal version: the first). */
export function newest(a: AcpTask | null | undefined, b: AcpTask | null | undefined) {
	if (!a) return b ?? null;
	return b && b.version > a.version ? b : a;
}

/** `a` with the tasks only a detail's read knows (done long ago, another page). */
export function joined(b: Board | null, shown: readonly AcpTask[]): Board {
	const tasks = new Map(shown.map((t) => [t.id, t]));
	for (const t of b?.tasks.values() ?? []) tasks.set(t.id, newest(t, tasks.get(t.id)) as AcpTask);
	return { tasks, nextOpen: b?.nextOpen ?? null, nextDone: b?.nextDone ?? null };
}

/** The declared state's author and time: the last event that set it. */
export function declaredBy(events: readonly TaskEvent[]): { actor: string; at: string } | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i]!;
		if (e.kind === "created" || Array.isArray(e.data?.status)) return { actor: e.actor, at: e.at };
	}
	return null;
}

const at = (n: unknown) => `@${String(n)}`;

/**
 * A history entry in words: who (`null`: nobody did it) and what they did —
 * in the second person for the person. One write may have changed several
 * fields: one phrase each.
 */
export function eventText(
	e: TaskEvent,
	type: TaskType,
	titleOf: (id: number) => string | null = () => null,
): { who: string | null; text: string } {
	const me = e.actor === "owner";
	const v = (other: string, own: string) => (me ? own : other);
	const d = e.data ?? {};
	const what = typeNoun(type);
	// «la» / «lo»: the pronoun of the element's type.
	const it = type === "bug" ? "lo" : "la";
	const place = (id: unknown) => {
		if (id === null || id === undefined) return "sin padre";
		const title = titleOf(Number(id));
		return title ? `«${title}»` : `#${String(id)}`;
	};
	const said = (text: string) => ({
		who: me ? "Vos" : e.actor === "system" ? null : at(e.actor),
		text,
	});
	switch (e.kind) {
		case "created":
			return said(
				`${v("creó", "creaste")} ${what}${
					d.assignee ? ` y ${it} ${v("asignó", "asignaste")} a ${at(d.assignee)}` : ""
				}`,
			);
		case "link":
		case "unlink": {
			const ref = String(d.ref ?? "");
			const gone = e.kind === "unlink";
			// Relations between elements (#1022 §6.7): what it became, not «enlazó».
			if (d.kind === "dep" || d.kind === "relates" || d.kind === "duplicates") {
				const rel =
					d.kind === "dep"
						? `bloqueada por #${ref}`
						: d.kind === "relates"
							? `relacionada con #${ref}`
							: `duplicada de #${ref}`;
				return said(
					gone
						? `${v("quitó", "quitaste")} la relación «${rel}»`
						: `${it} ${v("marcó", "marcaste")} ${rel}`,
				);
			}
			const named =
				d.kind === "work"
					? `el trabajo ⎇ ${ref}`
					: d.kind === "dep"
						? `la dependencia de #${ref}`
						: d.kind === "external"
							? `una espera externa: «${ref}»`
							: /^\d+$/.test(ref)
								? `el PR #${ref}`
								: `el PR ${ref}`;
			return said(`${gone ? v("quitó", "quitaste") : v("enlazó", "enlazaste")} ${named}`);
		}
		case "reparented": {
			const pa = Array.isArray(d.parentId) ? d.parentId : [null, null];
			return said(`${it} ${v("movió", "moviste")} de ${place(pa[0])} a ${place(pa[1])}`);
		}
		case "type-changed": {
			const ty = Array.isArray(d.type) ? d.type : [null, null];
			const name = (x: unknown) => TYPE[x as TaskType] ?? String(x);
			return said(`${v("cambió", "cambiaste")} el tipo de ${name(ty[0])} a ${name(ty[1])}`);
		}
		case "resolution": {
			const re = Array.isArray(d.resolution) ? d.resolution[1] : null;
			const dup = Array.isArray(d.duplicateOf) ? d.duplicateOf[1] : null;
			return said(
				`${it} ${v("cerró", "cerraste")}: ${re === "duplicate" ? `duplicada de #${String(dup ?? "?")}` : "no se hace"}`,
			);
		}
		case "archived":
			return said(`${v("archivó", "archivaste")} ${what}`);
		case "unarchived":
			return said(`${v("desarchivó", "desarchivaste")} ${what}`);
		case "scope-approved":
			return said(`${v("registró", "registraste")} la aprobación del alcance`);
		// #1416: only an agent closes on the person's word, so the message is always «tu».
		case "closed-by-message":
			return said(`${it} ${v("cerró", "cerraste")} con tu mensaje #${String(d.message ?? "?")}`);
		case "continuation": {
			// 6B (ux-detalle §4.1): from the event's codes, in the third person.
			// The event is on its task: the id only satisfies the reader (it is not said).
			const c = continuationOf({ ...d, taskId: 1 });
			const to = typeof d.agent === "string" ? `@${d.agent}` : "el agente";
			const observing = d.delivery === "suppressed";
			const verb = observing ? "le habría pedido" : "le pidió";
			if (c?.event === "E3")
				return {
					who: null,
					text: `Shared Terminal ${verb} a ${to} revisar${c.version !== null ? ` la versión ${c.version}` : ""}${observing ? " (observando)" : ""}`,
				};
			return {
				who: null,
				text: `Shared Terminal ${verb} a ${to} seguir${c ? `: ${continuationWhy(c)}` : ""}${observing ? " (observando)" : ""}`,
			};
		}
		case "note":
			return { who: at(e.actor), text: "dejó una nota" };
		case "budget-exhausted":
			return {
				who: null,
				text: `Presupuesto ${d.budget === "task" ? "de la tarea " : ""}agotado (${String(d.used)}/${String(
					d.limit,
				)}): se rechazó un pedido de ${at(e.actor)}`,
			};
	}
	const pair = (k: string): [unknown, unknown] | null => {
		const x = d[k];
		return Array.isArray(x) ? [x[0], x[1]] : null;
	};
	const out: string[] = [];
	const st = pair("status");
	if (st) {
		const to = STATUS[st[1] as TaskStatus] ?? String(st[1]);
		out.push(
			e.kind === "approved"
				? `${v("aprobó", "aprobaste")}: ${to}`
				: e.kind === "reopened"
					? `${v("reabrió", "reabriste")}: ${to}`
					: `${v("movió", "moviste")} a ${to}`,
		);
	}
	const as = pair("assignee");
	if (as)
		out.push(
			as[1] === null
				? `${v("quitó", "quitaste")} el responsable (${at(as[0])})`
				: as[0] === null
					? `${v("asignó", "asignaste")} a ${at(as[1])}`
					: `${v("reasignó", "reasignaste")} de ${at(as[0])} a ${at(as[1])}`,
		);
	const co = pair("coordinator");
	if (co)
		out.push(
			co[1] === null
				? `${v("dejó", "dejaste")} ${what} sin coordinador`
				: `${v("cambió", "cambiaste")} el coordinador${co[0] ? ` de ${at(co[0])}` : ""} a ${at(co[1])}`,
		);
	const re = pair("reviewer");
	if (re)
		out.push(
			re[1] === null
				? `${v("quitó", "quitaste")} el revisor`
				: `${v("puso", "pusiste")} a ${at(re[1])} como revisor`,
		);
	const bl = pair("blockedReason");
	if (bl)
		out.push(
			bl[1] === null
				? v("desbloqueó la tarea", "desbloqueaste la tarea")
				: `${v("bloqueó", "bloqueaste")}: «${String(bl[1])}»`,
		);
	const pr = pair("priority");
	if (pr)
		out.push(
			`${v("cambió", "cambiaste")} la prioridad a ${PRIORITY[pr[1] as TaskPriority] ?? String(pr[1])}`,
		);
	const bu = pair("budgetLimit") ?? pair("requestsLimit");
	if (bu)
		out.push(
			`${v("amplió", "ampliaste")} el presupuesto${pair("budgetLimit") ? "" : " de la tarea"}${bu[0] === null ? "" : ` de ${String(bu[0])}`} a ${String(bu[1])}`,
		);
	if (pair("title")) out.push(v("cambió el título", "cambiaste el título"));
	if (pair("description")) out.push(v("cambió la descripción", "cambiaste la descripción"));
	return said(out.join("; ") || v("hizo un cambio", "hiciste un cambio"));
}

/** A PR link's address, when it is one (a number alone, or a malformed URL, is none). */
export function prUrl(ref: string): URL | null {
	if (!/^https:\/\//.test(ref)) return null;
	try {
		return new URL(ref);
	} catch {
		return null;
	}
}

/** A topic's epic: the latest in course it originated, else the latest it did. */
export function topicGoal(b: Board, conversationId: string): AcpTask | null {
	const ids = epicIds(b);
	const mine = [...b.tasks.values()]
		.filter((t) => ids.has(t.id) && t.conversationId === conversationId)
		.sort((x, y) => y.id - x.id);
	return mine.find((t) => t.status !== "done") ?? mine[0] ?? null;
}

/** The direct children of `id`, as far as they are read. */
export function childrenOf(b: Board, id: number): AcpTask[] {
	return [...b.tasks.values()].filter((t) => t.parentId === id).sort(byPlace);
}

// ── The agent's note (#526, ux-detalle §5.1) ────────────────────────────

type TaskNote = NonNullable<AcpTask["note"]>;

/** «Nota de @dev», or «(responsable anterior)» when someone else has the task now. */
export function noteTitle(note: Pick<TaskNote, "by">, assignee: string | null): string {
	if (!note.by) return "Nota del agente";
	return `Nota de @${note.by}${assignee !== null && note.by !== assignee ? " (responsable anterior)" : ""}`;
}

/** «sin verificar · 14 dic 10:12»: a model wrote it, the state above rules. */
export function noteWhen(at: string | null): string {
	const d = at ? libraryDate(at) : "";
	return d ? `sin verificar · ${d}` : "sin verificar";
}

/** The notes before the one in force, newest first, from the task's history (`note` events). */
export function earlierNotes(
	events: readonly TaskEvent[],
	current: Pick<TaskNote, "at"> | null,
): Array<{ by: string; at: string; text: string }> {
	return events
		.filter((e) => e.kind === "note" && typeof e.data?.note === "string" && e.at !== current?.at)
		.map((e) => ({ by: e.actor, at: e.at, text: e.data?.note as string }))
		.sort((a, b) => (a.at < b.at ? 1 : -1));
}
