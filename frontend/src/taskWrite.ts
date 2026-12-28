// taskWrite.ts — the board's versioned write (4B F3) and the state it keeps:
// what is on its way, the conflicts a 409 left, the board's hooks. Out of
// taskActions.ts so taskHierActions.ts writes without importing it (#1535).
//
// Every write carries the version it was decided on. A 409 `stale` shows the
// row as it is now and who changed it, with the change not applied kept for
// the person to repeat or leave (`conflictOf`, drawn by taskDetail.ts) — it
// is never retried by itself.

import { type AcpTask, acpPatchTask, type TaskChange, type TaskEvent } from "./api.js";
import { showToast, showToastEx } from "./components/toast.js";
import { navigateProject, readProjectRoute } from "./router.js";
import { eventText } from "./taskModel.js";
import { awaitTask, boardNow, rereadTask } from "./taskStore.js";

export interface Conflict {
	/** Who changed it, in words; null: not known. */
	what: string | null;
	/** The change that was not applied. */
	tried: string;
	/** When it showed (`performance.now()`): a click already on its way is not «Repetir». */
	at: number;
	/** Ask for it again, on the row as it is now. */
	repeat: (t: AcpTask) => void;
}

const conflicts = new Map<number, Conflict>();
/** Tasks with a write on its way: the next one waits for its answer. */
const busy = new Set<number>();
/** Bumped at logout: an answer for a previous account changes nothing. */
let gen = 0;
interface Hooks {
	changed: () => void;
	flash: (id: number) => void;
	/** A write of this task ended, whatever its answer. */
	settled: (id: number) => void;
}
let hooks: Hooks = { changed: () => {}, flash: () => {}, settled: () => {} };

export function configureActions(h: Hooks): void {
	hooks = h;
}

/** A change that did not go through write() (a budget) lights its row too. */
export function flashTask(id: number): void {
	hooks.flash(id);
}

export function conflictOf(id: number): Conflict | null {
	return conflicts.get(id) ?? null;
}

export function dropConflict(id: number): void {
	if (conflicts.delete(id)) hooks.changed();
}

export function isBusy(id: number): boolean {
	return busy.has(id);
}

/** Logout: nothing of this account stays. */
export function resetActions(): void {
	gen++;
	conflicts.clear();
	busy.clear();
}

/** A refusal a caller shows itself (a dialog that stays open with it): true = handled. */
export type Refusal = (e: {
	status?: number;
	code?: string;
	body?: Record<string, unknown>;
}) => boolean;

/**
 * One versioned write. `label` names it («Mover a En revisión»), `done` says
 * it was made. `handle`: a refusal its caller shows itself. True when saved.
 */
export async function write(
	t: AcpTask,
	change: TaskChange,
	label: string,
	done: string,
	repeat: (now: AcpTask) => void,
	handle?: Refusal,
): Promise<boolean> {
	if (busy.has(t.id)) {
		showToast("Esperá a que termine el cambio anterior de esta tarea.", true);
		return false;
	}
	busy.add(t.id);
	conflicts.delete(t.id);
	hooks.changed();
	const g = gen;
	const from = readProjectRoute()?.taskId;
	const answer = awaitTask();
	try {
		const now = await acpPatchTask(t.id, { version: t.version, ...change });
		if (g !== gen) return false;
		answer.take(now);
		hooks.flash(t.id);
		showToast(`#${t.id}: ${done}`);
		return true;
	} catch (err) {
		if (g !== gen) return false;
		const e = err as {
			status?: number;
			code?: string;
			body?: { task?: AcpTask; lastEvent?: TaskEvent | null; agent?: string };
		};
		if (handle?.(e as Parameters<Refusal>[0])) return false;
		if (e.status === 409 && e.code === "stale" && e.body?.task) {
			const now = answer.take(e.body.task);
			const last = e.body.lastEvent;
			const said = last
				? eventText(last, now.type, (id) => boardNow(now.projectId)?.tasks.get(id)?.title ?? null)
				: null;
			conflicts.set(t.id, {
				what: said ? (said.who ? `${said.who} ${said.text}` : said.text) : null,
				tried: label,
				at: performance.now(),
				repeat,
			});
			hooks.flash(t.id);
			// The detail is where the row as it is now and the choice are shown —
			// for a person still on the board; one who went elsewhere stays there.
			const route = { projectId: t.projectId, page: "tasks" as const, taskId: t.id };
			const at = readProjectRoute();
			const here =
				at?.page === "tasks" &&
				at.projectId === t.projectId &&
				(at.taskId === undefined || at.taskId === t.id || at.taskId === from);
			if (here) navigateProject(route, { replace: at.taskId !== undefined });
			else
				showToastEx({
					message: `No se aplicó «${label}»: la tarea #${t.id} cambió antes.`,
					kind: "error",
					durationMs: 10_000,
					action: { label: "Ver", run: () => navigateProject(route) },
				});
		} else if (e.status === 404) showToast(`La tarea #${t.id} ya no existe.`, true);
		else if (e.code === "open-children") {
			const n = (e.body as { children?: unknown[] } | undefined)?.children?.length ?? 0;
			showToast(
				`No se puede terminar #${t.id}: tiene ${n} ${n === 1 ? "elemento abierto" : "elementos abiertos"} adentro. Cerralos, descartalos o movelos antes.`,
				true,
			);
		} else if (e.code === "open-dependencies") {
			const deps =
				(e.body as { dependencies?: Array<{ id: number }> } | undefined)?.dependencies ?? [];
			showToast(
				`No se puede dar por hecha #${t.id}: depende de ${deps.map((d) => `#${d.id}`).join(", ") || "una tarea"}, que sigue abierta. Quitá la dependencia o cerrala como «No se hace».`,
				true,
			);
		} else if (e.code === "parent-done")
			showToast(
				`No se aplicó «${label}»: el padre de #${t.id} está terminado. Reabrilo primero.`,
				true,
			);
		else if (e.code === "archived")
			showToast(`No se aplicó «${label}»: la épica #${t.id} está archivada.`, true);
		else if (e.code === "not-in-project")
			showToast(`@${e.body?.agent ?? "ese agente"} ya no está en el proyecto.`, true);
		else if (e.status && e.status < 500)
			showToast(`No se pudo guardar (${e.code ?? e.status}).`, true);
		else {
			// The answer was lost: it may have been saved. Read it again, never repeat it.
			showToast(`No se pudo confirmar «${label}». Se vuelve a leer la tarea #${t.id}.`, true);
			void rereadTask(t.id);
		}
		return false;
	} finally {
		answer.end();
		if (g === gen) {
			busy.delete(t.id);
			hooks.changed();
			hooks.settled(t.id);
		}
	}
}
