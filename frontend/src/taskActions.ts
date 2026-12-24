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

import { inboxNow } from "./acpInboxStore.js";
import {
	type AcpTask,
	type AcpTaskShow,
	acpPatchTask,
	acpRaiseTaskBudget,
	acpTask,
	type TaskChange,
	type TaskEvent,
	type TaskPriority,
	type TaskSpend,
	type TaskStatus,
} from "./api.js";
import {
	budgetSteps,
	budgetTone,
	type LinkedCap,
	linkedCaps,
	parseAdd,
	percentText,
} from "./budgetModel.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast, showToastEx } from "./components/toast.js";
import { agentState, railAgents, topicTitle } from "./projectRail.js";
import { navigateProject, projectRouteHash, readProjectRoute } from "./router.js";
import { hierItems, openClose, runHier } from "./taskHierActions.js";
import { type Board, COLUMNS, eventText, PRIORITY, STATUS, when } from "./taskModel.js";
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

/** «2 tareas», «la épica»: what else the button raises. */
function alsoText(caps: readonly LinkedCap[]): string {
	if (!caps.length) return "";
	if (caps[0].scope === "goal") return caps[0].task.type === "epic" ? " y la épica" : " y la raíz";
	return caps.length === 1 ? " y 1 tarea" : ` y ${caps.length} tareas`;
}

/** The held results this cap keeps (5C): informative, raising does not deliver them (P3 is out). */
function heldBy(t: AcpTask, scope: "goal" | "task"): number {
	const b = boardOfTask(t);
	return (inboxNow()?.automation?.held ?? []).filter(
		(w) =>
			w.delivery === "held" &&
			(scope === "goal"
				? w.heldReason === "goal-budget" &&
					(w.taskId === t.id || b.tasks.get(w.taskId ?? -1)?.rootId === t.id)
				: w.heldReason === "task-budget" && w.taskId === t.id),
	).length;
}

/**
 * «Ampliar» (I-14, ux-e7-especificacion §4.2): what was used and on what, how
 * much to add (+50 %, ×2 or another number — nothing chosen beforehand), what
 * the limit becomes, and the other spent caps of the same decision, ticked.
 * It only adds and has no version — sending it twice adds twice — so the
 * button sends once, and a lost answer is said with every limit read again
 * before another try can be made. `scope` always goes explicit. `shown`: the
 * task's read when the caller has it (Pendientes), so its spend shows at once.
 */
export function openBudget(t: AcpTask, scope: "goal" | "task", shown?: AcpTaskShow): void {
	const isGoalScope = scope === "goal";
	let now = t;
	let choice: "half" | "double" | "other" | null = null;
	let ready = false;
	let unread = false;
	const c = card(
		isGoalScope
			? `Ampliar el presupuesto de «${t.title}»`
			: `Ampliar los pedidos de «#${t.id} ${t.title}»`,
		"Ampliar",
	);
	c.body.parentElement?.classList.add("tb-budget-dialog");
	const sub = el("p", "tb-budget-sub");
	const used = el("p", "tb-budget-used");

	// What it was spent on: a list of definitions, bars on a wide screen only.
	const spendBox = el("section", "tb-spend");
	spendBox.setAttribute("aria-label", "En qué se gastó");
	const spendState = el("p", "tb-budget-note", "Leyendo en qué se gastó…");
	spendBox.append(el("h3", "tb-spend-h", "En qué se gastó"), spendState);
	const paintSpend = (sp: TaskSpend | null | undefined, failed: boolean) => {
		spendBox.replaceChildren(el("h3", "tb-spend-h", "En qué se gastó"));
		if (failed || !sp) {
			spendBox.append(
				el(
					"p",
					"tb-budget-note",
					failed ? "No se pudo leer el detalle del gasto." : "Leyendo en qué se gastó…",
				),
			);
			return;
		}
		const rows: Array<[string, number]> = [
			["Trabajo pedido", sp.work],
			["Coordinación (avisos)", sp.coordination],
			["Esperas y CI", sp.waits],
		];
		if (sp.other > 0) rows.push(["Sin detalle", sp.other]);
		const max = Math.max(1, ...rows.map((r) => r[1]));
		const dl = el("dl", "tb-spend-list");
		for (const [k, n] of rows) {
			const dd = el("dd");
			const bar = el("span", "tb-spend-bar");
			bar.setAttribute("aria-hidden", "true");
			const fill = el("i");
			fill.style.width = `${(100 * n) / max}%`;
			bar.append(fill);
			dd.append(bar, el("span", "tb-spend-n", String(n)));
			dl.append(el("dt", undefined, k), dd);
		}
		spendBox.append(dl, el("p", "tb-budget-note", "Los reintentos no cuentan."));
		if (isGoalScope && sp.top?.length) {
			const top = el("p", "tb-budget-note tb-spend-top");
			top.append("Más gastaron: ");
			for (const [n, x] of sp.top.entries()) {
				if (n) top.append(" · ");
				const a = el("a", "tb-link", `#${x.id}`);
				a.href = projectRouteHash({ projectId: t.projectId, page: "tasks", taskId: x.id });
				a.setAttribute("aria-label", `#${x.id} ${x.title}: ${x.used} pedidos`);
				a.addEventListener("click", (e) => {
					e.preventDefault();
					c.close();
					navigateProject({ projectId: t.projectId, page: "tasks", taskId: x.id });
				});
				top.append(a, ` (${x.used})`);
			}
			// The phone keeps it behind «Ver tareas ›» (§4.2): one more line, not three links.
			const more = el("button", "tb-link tb-spend-more", "Ver tareas ›");
			more.type = "button";
			more.setAttribute("aria-expanded", "false");
			more.addEventListener("click", () => {
				spendBox.classList.add("is-open");
				more.setAttribute("aria-expanded", "true");
				top.querySelector<HTMLElement>("a")?.focus();
			});
			spendBox.append(more, top);
		}
	};

	// How much: +50 %, ×2, or another whole number.
	const group = el("div", "tb-options tb-budget-options");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", "Cuánto sumar");
	const otherField = el("div", "tb-budget-other");
	const otherId = `tb-add-other-${seq}`;
	const otherLabel = el("label", undefined, "Cuántos pedidos sumar");
	otherLabel.htmlFor = otherId;
	const otherInput = el("input", "tb-budget-input");
	otherInput.id = otherId;
	otherInput.type = "text";
	otherInput.inputMode = "numeric";
	otherInput.autocomplete = "off";
	const otherErr = el("p", "tb-budget-err");
	otherErr.id = `${otherId}-err`;
	otherInput.setAttribute("aria-describedby", otherErr.id);
	otherField.append(otherLabel, otherInput, otherErr);
	otherField.hidden = true;
	otherInput.addEventListener("input", () => paint());
	const radios: HTMLInputElement[] = [];
	const option = (key: "half" | "double" | "other", label: string) => {
		const l = el("label", "tb-option");
		const input = el("input");
		input.type = "radio";
		input.name = `tb-add-${seq}`;
		input.value = key;
		input.addEventListener("change", () => {
			choice = key;
			lost.hidden = true;
			otherField.hidden = key !== "other";
			paint();
			if (key === "other") otherInput.focus();
		});
		l.append(input, el("span", undefined, label));
		radios.push(input);
		return l;
	};
	const sum = el("p", "tb-budget-sum", "Elegí cuánto sumar.");
	sum.setAttribute("role", "status");

	// The other spent caps of this decision, ticked by default.
	const linkedBox = el("fieldset", "tb-budget-linked");
	const ticks = new Map<number, HTMLInputElement>();
	let linked: LinkedCap[] = [];
	let linkedAll = false;
	const paintLinked = () => {
		linkedBox.replaceChildren();
		linkedBox.hidden = !linked.length;
		if (!linked.length) return;
		linkedBox.append(el("legend", undefined, "Lo demás agotado, en la misma decisión"));
		const shownCaps = linkedAll ? linked : linked.slice(0, 3);
		for (const x of shownCaps) {
			const l = el("label", "tb-option tb-budget-tick");
			const box = ticks.get(x.task.id) ?? el("input");
			if (!ticks.has(x.task.id)) {
				box.type = "checkbox";
				box.checked = true;
				box.addEventListener("change", () => paint());
				ticks.set(x.task.id, box);
			}
			const what =
				x.scope === "goal"
					? `#${x.task.id} ${x.task.title}: su presupuesto también está agotado (${x.used}/${x.limit}) → +${x.add}`
					: `#${x.task.id} ${x.task.title}: su tope propio también está agotado (${x.used}/${x.limit}) → +${x.add}`;
			l.append(box, el("span", undefined, what));
			linkedBox.append(l);
		}
		if (!linkedAll && linked.length > 3) {
			const more = el("button", "tb-link", `Ver las ${linked.length}`);
			more.type = "button";
			more.addEventListener("click", () => {
				linkedAll = true;
				paintLinked();
				paint();
			});
			linkedBox.append(more);
		}
	};
	const chosenLinked = () => linked.filter((x) => ticks.get(x.task.id)?.checked !== false);

	const held = el("p", "tb-budget-note");
	const lost = el("p", "tb-warnbox is-err");
	lost.setAttribute("role", "alert");
	lost.hidden = true;
	c.body.append(
		sub,
		used,
		spendBox,
		group,
		otherField,
		sum,
		linkedBox,
		held,
		lost,
		el(
			"p",
			"tb-budget-note",
			"Los pedidos rechazados no se reintentan solos. Una ampliación no se puede restar.",
		),
	);

	const current = () => (isGoalScope ? now.budget : (now.taskBudget ?? null));
	const addOf = (): number | null => {
		const steps = budgetSteps(current()?.limit ?? null);
		if (choice === "other") return parseAdd(otherInput.value);
		return steps.find((x) => x.key === choice)?.add ?? null;
	};
	let stepsFor: number | null | undefined;
	const paint = () => {
		const b = current();
		const limit = b?.limit ?? null;
		// The steps follow the limit read: drawn again only when it changes.
		if (stepsFor !== limit) {
			stepsFor = limit;
			const keep = choice === "other" ? "other" : null;
			radios.length = 0;
			group.replaceChildren(
				...budgetSteps(limit).map((x) => option(x.key, x.label)),
				option("other", "Otro…"),
			);
			choice = keep;
			for (const r of radios) r.checked = r.value === choice;
		}
		const tone = budgetTone(b);
		sub.textContent =
			b && limit !== null
				? `#${t.id}${tone === "spent" ? " · agotado" : tone === "warn" ? ` · ${percentText(b.used, limit)} usado` : ""}`
				: `#${t.id}`;
		used.replaceChildren();
		if (b && limit !== null)
			used.append("Usados ", el("strong", undefined, `${b.used} de ${limit}`), " pedidos");
		else used.append("Leyendo el tope actual…");
		if (unread) used.append(" · no se pudo releer: es lo último que se leyó.");
		const add = addOf();
		const bad = choice === "other" && otherInput.value.trim() !== "" && add === null;
		otherErr.textContent = bad ? "Entre 1 y 10.000." : "";
		otherInput.setAttribute("aria-invalid", bad ? "true" : "false");
		const extra = chosenLinked();
		c.ok.disabled = !ready || add === null || limit === null;
		c.ok.textContent = add === null ? "Ampliar" : `Ampliar +${add}${alsoText(extra)}`;
		if (add === null || !b || limit === null) sum.replaceChildren("Elegí cuánto sumar.");
		else
			sum.replaceChildren(
				"El tope pasa de ",
				el("strong", undefined, String(limit)),
				" a ",
				el("strong", undefined, String(limit + add)),
				"; quedan ",
				el("strong", undefined, String(Math.max(0, limit + add - b.used))),
				".",
			);
		const n = heldBy(now, scope);
		held.hidden = n === 0;
		held.textContent = n
			? `Hay ${n} ${n === 1 ? "resultado de CI retenido" : "resultados de CI retenidos"} por este tope. Ampliar no los reenvía; los que lleguen después, sí.`
			: "";
	};
	// What is on screen may be older than the counters (agents' requests push
	// no frame): the task, its limit and its spend are read again as it opens.
	const refresh = async (): Promise<void> => {
		const answer = awaitTask();
		let read: AcpTaskShow | null = null;
		try {
			read = await acpTask(t.id);
			now = answer.take(read.task);
		} catch {
			read = null;
		} finally {
			answer.end();
		}
		if (!c.isOpen()) return;
		unread = !read;
		ready = true;
		paintSpend(read?.spend, !read || read.spend === undefined);
		paint();
	};
	c.ok.addEventListener("click", () => void send());
	const send = async (): Promise<void> => {
		const n = addOf();
		if (n === null || c.ok.disabled) return;
		const extra = chosenLinked();
		const before = [
			{ id: t.id, scope, limit: current()?.limit ?? null },
			...extra.map((x) => ({ id: x.task.id, scope: x.scope, limit: x.limit })),
		];
		c.ok.disabled = true;
		for (const i of [...radios, otherInput, ...ticks.values()]) i.disabled = true;
		c.setSending(true);
		const answer = awaitTask();
		try {
			const r = await acpRaiseTaskBudget(
				t.id,
				n,
				scope,
				extra.map((x) => ({ id: x.task.id, add: x.add, scope: x.scope })),
			);
			const main = answer.take(r);
			for (const o of r.also ?? []) awaitTask().take(o);
			c.setSending(false);
			c.close();
			hooks.flash(t.id);
			const b = isGoalScope ? main.budget : main.taskBudget;
			const others = (r.also ?? []).map((o) => {
				const x = extra.find((e) => e.task.id === o.id);
				const ob = x?.scope === "goal" ? o.budget : o.taskBudget;
				return ob?.limit != null ? ` · #${o.id}: tope ${ob.limit}` : "";
			});
			showToast(
				(b && b.limit !== null
					? `#${t.id}: tope ${b.limit}, quedan ${Math.max(0, b.limit - b.used)} pedidos`
					: `#${t.id}: sumaste ${n} pedidos`) + others.join(""),
			);
		} catch (err) {
			const { status, code } = err as { status?: number; code?: string };
			if (status && status < 500)
				lost.textContent =
					status === 404
						? "La tarea ya no existe."
						: code === "other-root"
							? "Una de las tareas cambió de raíz: no se amplió nada. Cerrá y volvé a abrir."
							: `No se amplió nada (${code ?? status}).`;
			else {
				// It may have been added: read every limit before offering another try.
				lost.textContent = "No sabemos si se amplió. Leyendo los topes actuales…";
				lost.hidden = false;
				const reads = await Promise.all(before.map((x) => rereadTask(x.id)));
				const r0 = reads[0];
				if (r0) now = r0;
				unread = !r0;
				if (reads.some((x) => !x)) {
					lost.textContent =
						"No sabemos si se amplió y no se pudo leer cada tarea. Cerrá y fijate en su detalle antes de repetirlo: sumaría otra vez.";
					c.setSending(false);
					return;
				}
				const said = before.map((x, k) => {
					const row = reads[k] as AcpTask;
					const lim = (x.scope === "goal" ? row.budget : row.taskBudget)?.limit ?? null;
					return `#${x.id}: antes era ${x.limit ?? "desconocido"}, ahora es ${lim ?? "desconocido"}`;
				});
				lost.textContent = `No sabemos si se amplió (${said.join("; ")}). Si ya está, cancelá; repetirlo suma otra vez.`;
			}
			lost.hidden = false;
			c.setSending(false);
			choice = null;
			otherField.hidden = true;
			otherInput.value = "";
			for (const i of [...radios, otherInput, ...ticks.values()]) i.disabled = false;
			for (const r of radios) r.checked = false;
			linked = linkedCaps(now, scope, boardOfTask(now));
			paintLinked();
			paint();
		} finally {
			answer.end();
		}
	};
	linked = linkedCaps(t, scope, boardOfTask(t));
	paintLinked();
	if (shown) {
		now = shown.task;
		paintSpend(shown.spend, shown.spend === undefined);
	}
	paint();
	c.open();
	void refresh();
}
