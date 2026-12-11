// taskActions.ts — what the person does on the task board (4B F3), by menu or
// button: move (and approve), priority, reassign, hand a goal over, raise a
// budget. Nothing else follows from any of them: no message is sent, no run
// is stopped, nothing is deployed.
//
// Every write carries the version it was decided on. A 409 `stale` shows the
// row as it is now and who changed it, with the change not applied kept for
// the person to repeat or leave (`conflictOf`, drawn by taskDetail.ts) — it
// is never retried by itself. A budget has no version (it only adds), so a
// lost answer is never followed by another try either: the task is read again
// and its limit shown first.

import {
	type AcpTask,
	acpPatchTask,
	acpRaiseTaskBudget,
	type TaskChange,
	type TaskEvent,
	type TaskPriority,
	type TaskStatus,
} from "./api.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast, showToastEx } from "./components/toast.js";
import { agentState, railAgents, topicTitle } from "./projectRail.js";
import { navigateProject, readProjectRoute } from "./router.js";
import { hierItems, openClose, runHier } from "./taskHierActions.js";
import { type Board, budgetText, COLUMNS, eventText, PRIORITY, STATUS, when } from "./taskModel.js";
import { linesOf, who } from "./taskParts.js";
import { awaitTask, boardNow, rereadTask } from "./taskStore.js";
import { button, el } from "./ui.js";

const PRIORITIES: readonly TaskPriority[] = ["high", "normal", "low"];

// ── Writes ──────────────────────────────────────────────────────────────────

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

/** The task as last known now (it may have changed since a menu or dialog opened). */
function latest(t: AcpTask): AcpTask {
	const now = boardNow(t.projectId)?.tasks.get(t.id);
	return now && now.version > t.version ? now : t;
}

function boardOfTask(t: AcpTask): Board {
	return boardNow(t.projectId) ?? { tasks: new Map([[t.id, t]]), nextOpen: null, nextDone: null };
}

/** An epic: a root with the root's own menu (coordinator, budget). */
function isGoal(t: AcpTask): boolean {
	return t.type === "epic";
}

// ── Move, approve ───────────────────────────────────────────────────────────

/**
 * Declares another state. «Terminado» over something in course asks first:
 * it stops nothing, and the contradiction stays in sight.
 */
export async function moveTask(t: AcpTask, to: TaskStatus): Promise<void> {
	if (t.status === to) return;
	const approving = to === "done" && t.status === "review";
	if (to === "done") {
		const live = linesOf(t).filter((l) => l.kind !== "uncertain");
		// Open descendants: the server refuses (409 `open-children`) and says how many.
		const said: string[] = [];
		if (live.length)
			said.push(
				`Ahora: ${live.map((l) => l.text).join("; ")}.`,
				"Marcarla Terminado no detiene nada. El tablero va a mostrar la contradicción hasta que eso termine o se cierre.",
			);
		if (said.length) {
			const ok = await confirmDialog({
				title: "¿Marcar Terminado con trabajo activo?",
				message: said.join("\n\n"),
				confirmLabel: "Marcar Terminado igual",
				cancelLabel: "Cancelar",
			}).catch(() => false);
			if (!ok) return;
		}
	}
	await write(
		t,
		{ status: to },
		approving ? "Aprobar · Terminado" : `Mover a ${STATUS[to]}`,
		approving ? "aprobaste: Terminado" : `moviste a ${STATUS[to]}`,
		(now) => void moveTask(now, to),
	);
}

export function setPriority(t: AcpTask, p: TaskPriority): void {
	if (t.priority === p) return;
	void write(
		t,
		{ priority: p },
		`Prioridad ${PRIORITY[p]}`,
		`cambiaste la prioridad a ${PRIORITY[p]}`,
		(now) => setPriority(now, p),
	);
}

// ── Menus ───────────────────────────────────────────────────────────────────

function moveItems(t: AcpTask): MenuItem[] {
	return COLUMNS.map((s) => ({
		id: `s:${s}`,
		label: s === "done" && t.status === "review" ? "Terminado (aprobar)" : STATUS[s],
		radio: { checked: t.status === s },
	}));
}

function pick(t: AcpTask, id: string): void {
	// A menu left open over a row that changed: the choice was made on the old
	// one, so its version goes with it and the server says what changed. Only a
	// budget, which has no version, is raised on the row as it is now.
	if (runHier(t, id)) return;
	// «Terminado» asks how (§5.4); approving from review is the same dialog's «Hecho».
	if (id === "s:done" && t.status !== "done") openClose(t);
	else if (id.startsWith("s:")) void moveTask(t, id.slice(2) as TaskStatus);
	else if (id.startsWith("p:")) setPriority(t, id.slice(2) as TaskPriority);
	else if (id === "assign") openReassign(t);
	else if (id === "coord") openCoordinator(t);
	else if (id === "budget-goal") openBudget(latest(t), "goal");
	else if (id === "budget-task") openBudget(latest(t), "task");
	else if (id === "open") navigateProject({ projectId: t.projectId, page: "tasks", taskId: t.id });
}

export function openMoveMenu(t: AcpTask, opener: HTMLElement): void {
	openActionMenu({
		title: `#${t.id} · Estado`,
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: moveItems(t),
		onPick: (id) => pick(t, id),
	});
}

/** The ⋯ of a card, a goal or the detail (`inDetail`: without «Abrir detalle»). */
export function openTaskMenu(t: AcpTask, opener: HTMLElement, inDetail = false): void {
	const goal = isGoal(t);
	openActionMenu({
		title: `#${t.id} · Estado`,
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			...moveItems(t),
			...PRIORITIES.map((p, i) => ({
				id: `p:${p}`,
				label: PRIORITY[p],
				radio: { checked: t.priority === p },
				...(i === 0 ? { sepBefore: true, heading: "Prioridad" } : {}),
			})),
			...(goal
				? [
						{ id: "coord", label: "Cambiar coordinador…", sepBefore: true },
						{ id: "budget-goal", label: "Ampliar presupuesto…" },
					]
				: [
						{ id: "assign", label: "Reasignar…", sepBefore: true },
						{ id: "budget-task", label: "Ampliar pedidos de la tarea…" },
					]),
			...hierItems(t),
			...(inDetail ? [] : [{ id: "open", label: "Abrir detalle" }]),
		],
		onPick: (id) => pick(t, id),
	});
}

// ── Dialogs ─────────────────────────────────────────────────────────────────

let seq = 0;

/** A card with a title, its content, and Cancelar + the action (disabled until it can be made). */
export function card(title: string, okLabel: string) {
	const id = `tb-dialog-${++seq}`;
	const root = el("div", "modal");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const box = el("div", "modal-card tb-dialog");
	box.setAttribute("role", "dialog");
	box.setAttribute("aria-modal", "true");
	box.setAttribute("aria-labelledby", id);
	const head = el("div", "modal-header");
	const h2 = el("h2", undefined, title);
	h2.id = id;
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar");
	close.setAttribute("data-close-modal", "");
	head.append(h2, close);
	const body = el("div", "tb-dialog-body");
	const ok = button(okLabel, "btn primary", () => {});
	ok.disabled = true;
	const cancel = button("Cancelar", "btn", () => dialog.close());
	const foot = el("div", "tb-dialog-foot");
	foot.append(cancel, ok);
	box.append(head, body, foot);
	root.append(backdrop, box);
	document.body.append(root);
	let sending = false;
	const dialog = createDialog(root, {
		initialFocus: () => body.querySelector<HTMLElement>("input:not(:disabled)") ?? cancel,
		canDismiss: () => !sending,
		onClose: () => root.remove(),
	});
	return {
		body,
		ok,
		open: () => dialog.open(document.activeElement),
		close: () => dialog.close(),
		isOpen: () => dialog.isOpen(),
		setSending: (on: boolean) => {
			sending = on;
			cancel.disabled = on;
			close.disabled = on;
			if (on) ok.setAttribute("aria-busy", "true");
			else ok.removeAttribute("aria-busy");
		},
	};
}

/** The project's team as a choice of one, each with its state in 3B's words. */
export function teamChoice(
	projectId: string,
	current: string | null,
	name: string,
	onPick: (agent: string) => void,
): HTMLElement {
	const group = el("div", "tb-options");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", name);
	for (const a of railAgents().filter((x) => x.projectId === projectId)) {
		const label = el("label", "tb-option");
		const input = el("input");
		input.type = "radio";
		input.name = `tb-agent-${seq}`;
		input.value = a.name;
		input.disabled = a.name === current;
		input.addEventListener("change", () => onPick(a.name));
		const state = el("span", "tb-option-note", a.name === current ? "actual" : agentState(a).label);
		label.append(input, who(a.name), state);
		group.append(label);
	}
	if (!group.childElementCount)
		group.append(el("p", "tb-detail-note", "Este proyecto no tiene agentes."));
	return group;
}

export function warnBox(...nodes: Array<Node | string>): HTMLElement {
	const w = el("p", "tb-warnbox");
	w.append(...nodes);
	return w;
}

export function openReassign(t: AcpTask): void {
	let to: string | null = null;
	const c = card(`Reasignar #${t.id}`, "Reasignar");
	c.body.append(
		el("p", "tb-dialog-task", t.title),
		teamChoice(t.projectId, t.assignee, "Nuevo responsable", (n) => {
			to = n;
			c.ok.disabled = false;
		}),
	);
	const mine = (t.activity ?? []).filter((a) => a.agent === t.assignee);
	const run = mine.find((a) => a.kind === "running");
	const works = mine.filter((a) => a.kind === "work").map((a) => `⎇ ${a.workId}`);
	if (t.assignee && (run || works.length)) {
		const topic = run?.conversationId ? topicTitle(run.conversationId) : null;
		const said: string[] = [];
		if (run)
			said.push(
				`Ejecución en curso desde ${when(run.since, Date.now())}${topic ? ` en «${topic}»` : ""}. Reasignar no la detiene: puede terminar y responder.`,
			);
		if (works.length)
			said.push(
				works.length === 1
					? `El trabajo ${works[0]} queda abierto y sigue siendo de @${t.assignee}.`
					: `Los trabajos ${works.join(", ")} quedan abiertos y siguen siendo de @${t.assignee}.`,
			);
		c.body.append(
			warnBox(
				el("strong", undefined, run ? `@${t.assignee} sigue trabajando en esta tarea. ` : ""),
				said.join(" "),
			),
		);
	}
	c.body.append(
		el(
			"p",
			"tb-dialog-small",
			"Solo cambia el responsable. Nadie recibe un mensaje: si hace falta, escribile al nuevo desde la conversación.",
		),
	);
	c.ok.addEventListener("click", () => {
		const n = to;
		if (!n) return;
		c.close();
		assign(t, n);
	});
	c.open();
}

function assign(t: AcpTask, to: string): void {
	if (t.assignee === to) return;
	void write(
		t,
		{ assignee: to },
		`Reasignar a @${to}`,
		t.assignee ? `reasignaste de @${t.assignee} a @${to}` : `asignaste a @${to}`,
		(now) => assign(now, to),
	);
}

export function openCoordinator(t: AcpTask): void {
	let to: string | null = null;
	const c = card(`Coordinador de #${t.id}`, "Cambiar coordinador");
	c.body.append(
		el("p", "tb-dialog-task", t.title),
		teamChoice(t.projectId, t.coordinator, "Nuevo coordinador", (n) => {
			to = n;
			c.ok.disabled = false;
		}),
		el(
			"p",
			"tb-dialog-small",
			"El coordinador crea y asigna los elementos de la épica y puede aprobarlos. El anterior deja de poder hacerlo; lo que tenga en curso sigue. Nadie recibe un mensaje.",
		),
	);
	c.ok.addEventListener("click", () => {
		const n = to;
		if (!n) return;
		c.close();
		coordinate(t, n);
	});
	c.open();
}

function coordinate(t: AcpTask, to: string): void {
	if (t.coordinator === to) return;
	void write(
		t,
		{ coordinator: to },
		`Coordinador @${to}`,
		`cambiaste el coordinador${t.coordinator ? ` de @${t.coordinator}` : ""} a @${to}`,
		(now) => coordinate(now, to),
	);
}

// ── Budget ──────────────────────────────────────────────────────────────────

const ADD: Record<"goal" | "task", readonly number[]> = {
	goal: [25, 50, 100],
	task: [10, 20, 40],
};

/**
 * «Ampliar»: how much, with nothing chosen beforehand, and what the limit
 * becomes. It only adds and has no version — sending it twice adds twice —
 * so the button sends once, and a lost answer is said, with the limit read
 * again before another try can be made. `scope` always goes explicit.
 */
export function openBudget(t: AcpTask, scope: "goal" | "task"): void {
	const isGoalScope = scope === "goal";
	const what = isGoalScope ? (t.type === "epic" ? "de la épica" : "de la raíz") : "de la tarea";
	let now = t;
	let add: number | null = null;
	/** The limit was read again (or could not be): until then nothing is sent. */
	let ready = false;
	let unread = false;
	const c = card(`Ampliar el presupuesto ${what}`, "Ampliar");
	const used = el("p", "tb-budget-used");
	const sum = el("p", "tb-budget-sum", "Elegí cuánto sumar.");
	sum.setAttribute("role", "status");
	const group = el("div", "tb-options");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", "Cuánto sumar");
	const inputs = ADD[scope].map((n) => {
		const label = el("label", "tb-option");
		const input = el("input");
		input.type = "radio";
		input.name = `tb-add-${seq}`;
		input.value = String(n);
		input.addEventListener("change", () => {
			add = n;
			lost.hidden = true;
			paint();
		});
		label.append(input, el("span", undefined, `+${n} pedidos`));
		group.append(label);
		return input;
	});
	const notes = el("div", "tb-budget-notes");
	const lost = el("p", "tb-warnbox is-err");
	lost.setAttribute("role", "alert");
	lost.hidden = true;
	c.body.append(
		el("p", "tb-dialog-task", `#${t.id} ${t.title}`),
		used,
		group,
		sum,
		notes,
		lost,
		el(
			"p",
			"tb-dialog-small",
			"Los pedidos rechazados no se reintentan solos: quien los hizo tiene que volver a hacerlos. Una ampliación no se puede restar.",
		),
	);

	const current = () => (isGoalScope ? now.budget : (now.taskBudget ?? null));
	const paint = () => {
		const b = current();
		const limit = b?.limit ?? null;
		used.replaceChildren();
		if (b && limit !== null)
			used.append(
				el("strong", undefined, `Usados ${b.used} de ${limit}`),
				` pedidos entre agentes${b.used >= limit ? " (agotado)" : ""}.`,
			);
		else used.append("Leyendo el tope actual…");
		if (unread) used.append(" No se pudo releer: es lo último que se leyó.");
		c.ok.disabled = !ready || add === null || limit === null;
		c.ok.textContent = add === null ? "Ampliar" : `Ampliar +${add}`;
		if (add === null || !b || limit === null) sum.replaceChildren("Elegí cuánto sumar.");
		else
			sum.replaceChildren(
				`Suma ${add}: el tope pasa de ${limit} a `,
				el("strong", undefined, String(limit + add)),
				`; quedan ${Math.max(0, limit + add - b.used)} pedidos.`,
			);
		notes.replaceChildren(...crossed(now, scope));
	};
	// What is on screen may be older than the counters (agents' requests push
	// no frame): the limit and the uses are read again as the dialog opens.
	const refresh = async (): Promise<void> => {
		const r = await rereadTask(t.id);
		if (!c.isOpen()) return;
		if (r) now = r;
		unread = !r;
		ready = true;
		paint();
	};
	c.ok.addEventListener("click", () => void send());
	const send = async (): Promise<void> => {
		const n = add;
		if (n === null || c.ok.disabled) return;
		c.ok.disabled = true;
		for (const i of inputs) i.disabled = true;
		c.setSending(true);
		const answer = awaitTask();
		try {
			const r = answer.take(await acpRaiseTaskBudget(t.id, n, scope));
			c.setSending(false);
			c.close();
			hooks.flash(t.id);
			const b = isGoalScope ? r.budget : r.taskBudget;
			showToast(
				b && b.limit !== null
					? `#${t.id}: tope ${b.limit}, quedan ${Math.max(0, b.limit - b.used)} pedidos`
					: `#${t.id}: sumaste ${n} pedidos`,
			);
		} catch (err) {
			const { status, code } = err as { status?: number; code?: string };
			const before = current()?.limit ?? null;
			add = null;
			if (status && status < 500)
				lost.textContent =
					status === 404 ? "La tarea ya no existe." : `No se amplió (${code ?? status}).`;
			else {
				// It may have been added: read what is there before offering another try.
				lost.textContent = "No sabemos si se amplió. Leyendo el tope actual…";
				lost.hidden = false;
				const r = await rereadTask(t.id);
				if (r) now = r;
				unread = !r;
				const limit = current()?.limit ?? null;
				lost.textContent =
					r && limit !== null
						? `No sabemos si se amplió: antes el tope era ${before ?? "desconocido"} y ahora es ${limit}. Si ya está, cancelá; repetirlo suma otra vez.`
						: "No sabemos si se amplió y no se pudo leer la tarea. Cerrá y fijate en su detalle antes de repetirlo: sumaría otra vez.";
				if (!r) {
					lost.hidden = false;
					c.setSending(false);
					return;
				}
			}
			lost.hidden = false;
			c.setSending(false);
			for (const i of inputs) {
				i.disabled = false;
				i.checked = false;
			}
			paint();
		} finally {
			answer.end();
		}
	};
	paint();
	c.open();
	void refresh();
}

/** The two limits cross: raising one is not enough while the other is spent. */
function crossed(t: AcpTask, scope: "goal" | "task"): HTMLElement[] {
	const b = boardOfTask(t);
	if (scope === "task") {
		const root = t.parentId === null ? t : b.tasks.get(t.rootId);
		const spent = root && budgetText(root.budget);
		return root && spent?.spent && root.budget
			? [
					warnBox(
						`«${root.title}» también está agotado (${root.budget.used}/${root.budget.limit}): ampliar solo ${root.id === t.id ? "los pedidos propios" : "esta tarea"} no alcanza.`,
					),
				]
			: [];
	}
	// Everything under the root spends its budget, however deep.
	const capped = [...b.tasks.values()].filter((x) => x.rootId === t.id && x.taskBudget?.exhausted);
	if (!capped.length) return [];
	return [
		warnBox(
			`${capped.map((x) => `#${x.id}`).join(", ")} ${capped.length > 1 ? "tienen" : "tiene"} además su propio tope agotado: se amplía aparte, en cada tarea.`,
		),
	];
}
