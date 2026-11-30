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
import { type AcpTask, acpTasks } from "./api.js";
import { showToast } from "./components/toast.js";
import { onRailChange, railWorks } from "./projectRail.js";
import {
	addPage,
	applyMessage,
	applyQuestion,
	applyTask,
	applyWorks,
	type Board,
	boardOf,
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
/** Frames that arrive while a read is on its way: applied over its answer. */
let during: Array<(b: Board) => Board> | null = null;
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
		during = null;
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
	during = null;
	readAgain = false;
}

export function reloadTasks(): Promise<void> {
	return load();
}

async function load(): Promise<void> {
	const p = s.projectId;
	if (!p) return;
	if (during) {
		readAgain = true;
		return;
	}
	readAgain = false;
	const g = gen;
	const live: Array<(b: Board) => Board> = [];
	during = live;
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
				? `El servidor no respondió (${e.status}).`
				: "No se pudo conectar con el servidor.";
		}
	} finally {
		if (g === gen) during = null;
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
	const live: Array<(b: Board) => Board> = [];
	const mine = during === null;
	if (mine) during = live;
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
		if (g === gen) {
			s.loadingMore = false;
			if (mine) during = null;
			if (mine && readAgain) void load();
			changed();
		}
	}
}

/** One change: to what was read now, and to the answer of a read on its way. */
function apply(fn: (b: Board) => Board, paused = false): void {
	during?.push(fn);
	if (!s.board || (s.stale && !paused)) return;
	const next = fn(s.board);
	if (next === s.board) return;
	s.board = next;
	changed();
}

/**
 * A task as a write of this tab just answered it (or a 409 `stale` carried
 * it): also on a paused board — it is what the person just did.
 */
export function patchTask(t: AcpTask): void {
	if (t.projectId === s.projectId) apply((b) => applyTask(b, t), true);
	for (const l of [...writtenListeners]) l(t);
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
			if (t.projectId === s.projectId) apply((b) => applyTask(b, t));
			return;
		}
		case "message": {
			const m = ev.message;
			apply((b) => applyMessage(b, m));
			return;
		}
		case "question": {
			const q = ev.question;
			apply((b) => applyQuestion(b, q));
			return;
		}
		default:
			return;
	}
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
