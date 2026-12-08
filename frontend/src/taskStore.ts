// taskStore.ts — the tasks of the project on screen (4B): one copy for the
// tab, shared by the board, a task's detail and the topics' chips, so none of
// them reads for itself.
//
// Read on demand — the board's page, or a topic with tasks to name — then
// kept by what /ws/acp pushes (tasks, message rows, questions; taskModel.ts)
// and the works the rail reads: nothing is polled. A reconnect reads the
// first page again. When a re-read fails, what was read stays, paused:
// frames missed during the outage would make it half old and half live.

import { subscribeAcp } from "./acpLive.js";
import { type AcpTask, acpTask, acpTasks } from "./api.js";
import { automationOf } from "./automationStore.js";
import { showToast } from "./components/toast.js";
import { onRailChange, railWorks } from "./projectRail.js";
import {
	addPage,
	applyAutomation,
	applyMessage,
	applyQuestion,
	applyTask,
	applyWait,
	applyWorks,
	type Board,
	boardOf,
	pathOf,
	reread,
} from "./taskModel.js";

export interface TasksState {
	projectId: string | null;
	board: Board | null;
	/** The last read that answered (`Date.now()`). */
	readAt: number;
	status: "loading" | "ok" | "error" | "gone";
	/** A re-read failed: the board is as of `readAt` and takes no frames. */
	stale: boolean;
	errorText: string;
	loadingMore: boolean;
}

const FRESH: TasksState = {
	projectId: null,
	board: null,
	readAt: 0,
	status: "loading",
	stale: false,
	errorText: "",
	loadingMore: false,
};
let s: TasksState = { ...FRESH };
let gen = 0;
type Change = (b: Board) => Board;
/** A read of the board's first page is on its way. */
let loading = false;
/** The changes that arrive while an answer is on its way, one list per answer: applied over it. */
const recording = new Set<Change[]>();
/** A reconnect came while a read was on its way: that read may miss what the outage did. */
let readAgain = false;
let unsubscribe: (() => void) | null = null;
let loadedSinceSub = false;
/** A re-read fell due while the tab was hidden. */
let dueOnShow = false;
const listeners = new Set<() => void>();

export function tasksNow(): Readonly<TasksState> {
	return s;
}

/** The tasks of project `projectId` as read so far (null: not read, or another project's). */
export function boardNow(projectId: string | null): Board | null {
	return projectId !== null && s.projectId === projectId ? s.board : null;
}

/** Told after every change. Returns the unsubscribe. */
export function onTasks(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

function changed(): void {
	for (const l of [...listeners]) l();
}

/** Read and follow the tasks of project `projectId` (nothing to do when it is followed already). */
export function needTasks(projectId: string): void {
	if (s.projectId !== projectId) {
		stopTasks();
		gen++;
		s = { ...FRESH, projectId };
		loading = false;
		recording.clear();
		readAgain = false;
	}
	if (unsubscribe) return;
	loadedSinceSub = false;
	unsubscribe = subscribeAcp((ev) => onLive(ev));
}

/** The project's pages are off screen: stop following (what was read stays, read again on return). */
export function stopTasks(): void {
	unsubscribe?.();
	unsubscribe = null;
	dueOnShow = false;
}

/** Logout: nothing of this account stays. */
export function resetTasks(): void {
	stopTasks();
	gen++;
	s = { ...FRESH };
	loading = false;
	recording.clear();
	readAgain = false;
}

export function reloadTasks(): Promise<void> {
	return load();
}

async function load(): Promise<void> {
	const p = s.projectId;
	if (!p) return;
	if (loading) {
		readAgain = true;
		return;
	}
	readAgain = false;
	const g = gen;
	const live: Change[] = [];
	loading = true;
	recording.add(live);
	loadedSinceSub = true;
	if (!s.board) s.status = "loading";
	changed();
	try {
		const page = await acpTasks(p);
		if (g !== gen) return;
		let next = s.board ? reread(s.board, page) : boardOf(page);
		for (const fn of live) next = fn(next);
		s.board = next;
		s.readAt = Date.now();
		s.status = "ok";
		s.stale = false;
	} catch (err) {
		if (g !== gen) return;
		const e = err as { status?: number };
		if (e.status === 404) s.status = "gone";
		else if (s.board) s.stale = true;
		else {
			s.status = "error";
			s.errorText = e.status
				? `El servidor respondió con un error (${e.status}).`
				: "No se pudo conectar con el servidor.";
		}
	} finally {
		recording.delete(live);
		if (g === gen) loading = false;
	}
	if (readAgain) void load();
	else changed();
}

/** The next page of the open or the done tasks. */
export async function loadMoreTasks(which: "open" | "done"): Promise<void> {
	const p = s.projectId;
	const from = s.board;
	if (!p || !from || s.loadingMore) return;
	const cursor =
		which === "open"
			? { openAfter: from.nextOpen ?? undefined }
			: { doneBefore: from.nextDone ?? undefined };
	const g = gen;
	s.loadingMore = true;
	const live: Change[] = [];
	recording.add(live);
	changed();
	try {
		const page = await acpTasks(p, cursor);
		if (g !== gen || !s.board) return;
		let next = addPage(s.board, page, which);
		for (const fn of live) next = fn(next);
		s.board = next;
	} catch {
		if (g === gen) showToast("No se pudieron cargar más tareas. Volvé a intentar.", true);
	} finally {
		recording.delete(live);
		if (g === gen) {
			s.loadingMore = false;
			changed();
		}
	}
}

/** One change: to what was read now, and to the answer of a read on its way. */
function apply(fn: Change, paused = false): void {
	for (const list of recording) list.push(fn);
	if (!s.board || (s.stale && !paused)) return;
	const next = fn(s.board);
	if (next === s.board) return;
	s.board = next;
	changed();
}

/**
 * One answer carrying a task (a write's, a 409's, a read of it), from before
 * it is asked for: `take` puts it on the board with the changes that arrived
 * meanwhile applied over it — what is derived and a raised limit have no
 * version that would tell an older answer — and returns the row that results.
 * Also on a paused board: it is what the person just did.
 */
export function awaitTask(): { take: (t: AcpTask) => AcpTask; end: () => void } {
	const g = gen;
	const live: Change[] = [];
	recording.add(live);
	const end = () => {
		recording.delete(live);
	};
	const take = (t: AcpTask): AcpTask => {
		end();
		let only: Board = { tasks: new Map([[t.id, t]]), nextOpen: null, nextDone: null };
		for (const fn of live) only = fn(only);
		const row = only.tasks.get(t.id) ?? t;
		if (g !== gen) return row;
		if (row.projectId === s.projectId) apply((b) => applyTask(b, row), true);
		for (const l of [...writtenListeners]) l(row);
		return row;
	};
	return { take, end };
}

/** The task read again, over what is known; null when it could not be read. */
export async function rereadTask(id: number): Promise<AcpTask | null> {
	const answer = awaitTask();
	try {
		return answer.take((await acpTask(id)).task);
	} catch {
		return null;
	} finally {
		answer.end();
	}
}

const writtenListeners = new Set<(t: AcpTask) => void>();
/** Told every task an answer brought (the detail's own copy follows it). */
export function onTaskWritten(fn: (t: AcpTask) => void): void {
	writtenListeners.add(fn);
}

function onLive(ev: Parameters<Parameters<typeof subscribeAcp>[0]>[0]): void {
	switch (ev.type) {
		case "open":
		case "down":
		case "slow":
			// The first signal makes the first load; an `open` after it is a reconnect.
			if (ev.type !== "open" && loadedSinceSub) return;
			if (document.hidden && s.board) dueOnShow = true;
			else void load();
			return;
		case "task": {
			const t = ev.task;
			if (t.projectId !== s.projectId) return;
			const prev = s.board?.tasks.get(t.id);
			apply((b) => applyTask(b, t));
			// The structure changed (a new element, a move, another type): where
			// rows go and every progress above them come from a read, not a guess.
			// A move says so (`reparented`, Addendum 2 G6): its subtree and both roots changed unseen.
			const moved = (t as { reparented?: boolean }).reparented === true;
			if (moved || !prev || prev.parentId !== t.parentId || prev.type !== t.type)
				structureChanged();
			else if (
				prev.status !== t.status ||
				prev.blockedReason !== t.blockedReason ||
				prev.reviewer !== t.reviewer
			)
				above(t.id);
			return;
		}
		case "message": {
			const m = ev.message;
			apply((b) => applyMessage(b, m));
			// What waits for the person under a parent (an interruption) counts in its progress.
			if (m.task_id !== null && m.task_id !== undefined && m.state === "uncertain")
				above(m.task_id);
			return;
		}
		case "question": {
			const q = ev.question;
			apply((b) => applyQuestion(b, q));
			const of = s.board
				? [...s.board.tasks.values()].find((t) =>
						(t.activity ?? []).some((a) => a.messageId === q.message_id),
					)
				: undefined;
			if (of) above(of.id);
			return;
		}
		case "wait": {
			const w = ev.wait;
			if (w.projectId === s.projectId) apply((b) => applyWait(b, w, automationOf(w.projectId)));
			return;
		}
		case "automation": {
			const a = ev;
			if (a.projectId === s.projectId) apply((b) => applyAutomation(b, a));
			return;
		}
		default:
			return;
	}
}

// ── Progress (#1022: computed by the backend, never counted here) ───────────

const ABOVE_MS = 600;
let aboveDue = new Set<number>();
let aboveTimer: ReturnType<typeof setTimeout> | null = null;
let structureTimer: ReturnType<typeof setTimeout> | null = null;

/** A row under parents changed what their progress counts: read them again, once, soon. */
function above(id: number): void {
	const b = s.board;
	const t = b?.tasks.get(id);
	if (!b || !t || t.parentId === null) return;
	for (const a of pathOf(b, t)) aboveDue.add(a.id);
	if (aboveTimer) return;
	const g = gen;
	aboveTimer = setTimeout(() => {
		aboveTimer = null;
		const ids = [...aboveDue];
		aboveDue = new Set();
		if (g !== gen || s.stale) return;
		// One by one: a handful of rows at most (the depth is 4).
		void (async () => {
			for (const a of ids) if (g === gen) await rereadTask(a);
		})();
	}, ABOVE_MS);
}

/** Rows were added or moved: the board's first page is read again (debounced). */
function structureChanged(): void {
	if (structureTimer) return;
	const g = gen;
	structureTimer = setTimeout(() => {
		structureTimer = null;
		if (g === gen) void load();
	}, ABOVE_MS);
}

// The rail read its works: which linked ones are active follows it.
onRailChange(() => {
	if (unsubscribe && s.board && !s.stale) s.board = applyWorks(s.board, railWorks());
	if (unsubscribe) changed();
});

if (typeof document !== "undefined")
	document.addEventListener("visibilitychange", () => {
		if (document.hidden || !dueOnShow) return;
		dueOnShow = false;
		if (unsubscribe) void load();
	});
