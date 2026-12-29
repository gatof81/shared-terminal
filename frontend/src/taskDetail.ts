// taskDetail.ts — a task's (or a goal's) detail, over the board (4B F2): a
// 440 px panel where there is room, a screen of its own on a phone.
//
// Its row is the board's (taskStore.ts), so it lives with it; its history,
// the rest of its family and a task of a page not read come from one read of
// their own (GET /api/acp/tasks/:id), made again — debounced — when a frame
// says the task, its goal or one of its tasks changed, and after a reconnect.

import { revealInTopic } from "./acpConversation.js";
import { openInbox } from "./acpInbox.js";
import { onInbox } from "./acpInboxStore.js";
import { type AcpLiveEvent, watchAcpEvents } from "./acpLive.js";
import {
	type AcpTask,
	type AcpTaskShow,
	acpTask,
	acpTaskTree,
	type ExternalWait,
	type TaskBrief,
	type TaskLink,
} from "./api.js";
import { askableProject, askManager, askManagerItem, askPrText } from "./askManager.js";
import { automationOf, ensureAutomation, onAutomation } from "./automationStore.js";
import { percentText } from "./budgetModel.js";
import { markdownBlock } from "./chatMarkdown.js";
import { openActionMenu } from "./components/actionMenu.js";
import { escapeHandledByDialog, isAnyDialogOpen } from "./components/dialog.js";
import { nowReasonText } from "./continuationModel.js";
import { libraryDate } from "./format.js";
import { type BugCount, bugCount, bugsText, openedText, tokensText } from "./goalBalance.js";
import { onManagerInfo } from "./managerTopic.js";
import { TOKENS_NOTE } from "./metricsModel.js";
import { railWorks, topicTitle } from "./projectRail.js";
import { depth, navigateProject, projectRouteHash } from "./router.js";
import {
	moveTask,
	openBudget,
	openCoordinator,
	openMoveMenu,
	openReassign,
	openTaskMenu,
	setPriority,
} from "./taskActions.js";
import { openChangeType, openCreate, openRelation, unlinkRelation } from "./taskHierActions.js";
import { icon } from "./taskIcons.js";
import {
	type ActivityLine,
	type Board,
	childrenOf,
	declaredBy,
	earlierNotes,
	eventText,
	type Flag,
	GROUPS,
	joined,
	newest,
	noteTitle,
	noteWhen,
	PRIORITY,
	pathOf,
	prUrl,
	STATUS,
	TYPE,
	taskWord,
	when,
} from "./taskModel.js";
import {
	activityEl,
	approveEl,
	bugsEl,
	flagEl,
	kebab,
	keepFocus,
	pathEl,
	prLabel,
	progressEl,
	signalsOf,
	taskLink,
	typeMark,
	waitsEl,
	who,
} from "./taskParts.js";
import { boardNow, onTasks, onTaskWritten, tasksNow } from "./taskStore.js";
import { conflictOf, dropConflict, isBusy } from "./taskWrite.js";
import { openTools } from "./toolsView.js";
import { button, el, segmentedKeys, setPressed, syncChildren } from "./ui.js";
import { openWaitMenu } from "./waitActions.js";
import { upsertWait, waitOutcome, waitState, waitUrl, waitWhat } from "./waitModel.js";

const REREAD_MS = 400;
const REPEAT_GUARD_MS = 500;
/** History entries shown until «Ver todo». */
const SHORT_HISTORY = 5;

// ── Elements ────────────────────────────────────────────────────────────────

export const detailHeader = el("div", "pv-header ps-topic-head tb-detail-head");
const back = el("a", "btn btn-icon tb-detail-back", "‹");
const close = button("✕", "btn btn-icon tb-detail-close", () => closeDetail(), "Cerrar el detalle");
const crumb = el("p", "tb-crumb");
const menuBtn = kebab("Acciones de la tarea", (opener) => {
	const t = detailTask();
	if (t) openTaskMenu(t, opener, true);
});
detailHeader.append(back, close, crumb, menuBtn);

export const detailEl = el("aside", "tb-detail");
const titleEl = el("h2", "tb-detail-title");
titleEl.id = "tb-detail-title";
titleEl.tabIndex = -1;
detailEl.setAttribute("aria-labelledby", titleEl.id);
const body = el("div", "tb-detail-body");
// A scroller with, at times, nothing in it to focus.
body.tabIndex = 0;
body.setAttribute("role", "group");
body.setAttribute("aria-labelledby", titleEl.id);

back.addEventListener("click", (e) => {
	if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	if (opener !== "other" && depth() > 0) history.back();
	else closeDetail();
});

// ── State ───────────────────────────────────────────────────────────────────

let pid: string | null = null;
let id: number | null = null;
let opener: "board" | "topic" | "other" = "other";
/** The detail's own read (null: not read yet). */
let shown: AcpTaskShow | null = null;
let failed: "" | "missing" | "error" = "";
/** A goal's bugs for its Balance (I-16), read with its subtree; per goal id. */
let bugs: { id: number; count: BugCount | "loading" | "error" } | null = null;
let allHistory = false;
/** «N esperas anteriores» unfolded. */
let pastWaits = false;
let gen = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
/** The task as a write answered it while this read was on its way. */
let written: AcpTask | null = null;
/** The `gen` a read is on its way for (-1: none), and whether another one was asked meanwhile. */
let loadingFor = -1;
let readAgain = false;
let dueOnShow = false;
let focusDue = false;
/** When the conflict on screen showed (0: none). */
let conflictAt = 0;

/** The detail of task `taskId` is open (`from`: what opened it, when it was opened now). */
export function showDetail(
	projectId: string,
	taskId: number,
	from: "board" | "topic" | "other",
): void {
	if (pid === projectId && id === taskId) return;
	// From one detail to another (its goal, a task of it): the way back stays.
	if (id === null) opener = from;
	gen++;
	pid = projectId;
	id = taskId;
	shown = null;
	failed = "";
	allHistory = false;
	doneOpen = false;
	pastWaits = false;
	focusDue = true;
	if (timer) clearTimeout(timer);
	timer = null;
	body.scrollTop = 0;
	void load();
	paint();
}

export function hideDetail(): void {
	gen++;
	pid = null;
	id = null;
	shown = null;
	if (timer) clearTimeout(timer);
	timer = null;
	dueOnShow = false;
	detailEl.remove();
}

/** ✕, Esc: the board, with the focus on the card (taskBoard.ts). */
function closeDetail(): void {
	if (!pid) return;
	if (opener === "board" && depth() > 0) history.back();
	else navigateProject({ projectId: pid, page: "tasks" }, { replace: true });
}

document.addEventListener("keydown", (e) => {
	if (e.key !== "Escape" || id === null || !detailEl.isConnected) return;
	if (escapeHandledByDialog(e) || isAnyDialogOpen()) return;
	e.preventDefault();
	closeDetail();
});

export function focusDetail(): void {
	titleEl.focus({ preventScroll: true });
}

let headerInPanel = true;
/** A write went out or came back (taskActions.ts). */
export function repaintDetail(): void {
	paint();
}

/** Where the header row goes: on top of the panel (wide) or in the app's header (a phone). */
export function placeDetailHeader(inPanel: boolean): void {
	headerInPanel = inPanel;
	if (!inPanel && detailHeader.parentElement === detailEl) detailHeader.remove();
	paint();
}

// ── Data ────────────────────────────────────────────────────────────────────

async function load(): Promise<void> {
	if (id === null) return;
	const g = gen;
	// One at a time: an older answer landing last would bring back its history.
	if (loadingFor === g) {
		readAgain = true;
		return;
	}
	loadingFor = g;
	readAgain = false;
	written = null;
	try {
		const r = await acpTask(id);
		if (g !== gen) return;
		// A link to another project's task is not one of this board.
		if (r.task.projectId !== pid) failed = "missing";
		else {
			// An answer to a write that landed meanwhile knows more than this read.
			shown = {
				...r,
				ancestors: r.ancestors ?? [],
				children: r.children ?? [],
				task: newest(written, r.task) ?? r.task,
			};
			failed = "";
			if (r.task.type === "epic" && r.task.parentId === null) void readBugs(r.task.id, g);
		}
	} catch (err) {
		if (g !== gen) return;
		const { status } = err as { status?: number };
		if (status === 404) failed = "missing";
		// What was read stays; the next frame or «Reintentar» reads again.
		else if (!shown) failed = "error";
	} finally {
		if (loadingFor === g) loadingFor = -1;
	}
	paint();
	if (readAgain) void load();
}

/** The goal's subtree, for its corrections and findings: the rest of the detail does not wait. */
async function readBugs(goalId: number, g: number): Promise<void> {
	if (bugs?.id !== goalId) bugs = { id: goalId, count: "loading" };
	try {
		const tree = await acpTaskTree(goalId);
		if (g !== gen) return;
		bugs = { id: goalId, count: bugCount(tree.tasks, tree.truncated) };
	} catch {
		if (g !== gen) return;
		// A count read before stays; only with none it says it failed.
		if (bugs?.id !== goalId || bugs.count === "loading") bugs = { id: goalId, count: "error" };
	}
	paint();
}

function soon(): void {
	if (timer || id === null) return;
	const g = gen;
	timer = setTimeout(() => {
		timer = null;
		if (g !== gen) return;
		if (document.hidden) dueOnShow = true;
		else void load();
	}, REREAD_MS);
}

watchAcpEvents((ev: AcpLiveEvent) => {
	if (id === null) return;
	if (ev.type === "open") soon();
	else if (ev.type === "task") {
		const t = ev.task;
		if (
			t.id === id ||
			t.parentId === id ||
			shown?.ancestors.some((a) => a.id === t.id) ||
			shown?.children.some((c) => c.id === t.id)
		)
			soon();
	} else if (ev.type === "message" && ev.message.task_id === id && !onBoard()) soon();
	else if (ev.type === "wait" && ev.wait.taskId === id && shown) landWait(ev.wait);
});

/** A wait of this task as a frame or «Dejar de esperar» left it. */
function landWait(w: ExternalWait): void {
	if (!shown || w.taskId !== id) return;
	shown = { ...shown, waits: upsertWait(shown.waits ?? [], w) };
	paint();
}
onAutomation(() => paint());
document.addEventListener("visibilitychange", () => {
	if (document.hidden || !dueOnShow) return;
	dueOnShow = false;
	void load();
});
onTasks(() => paint());
onInbox(() => paint());
// What the Manager reads decides the PR row's ⋯ («Preguntarle…», 8B.1-b §4).
onManagerInfo(() => paint());
onTaskWritten((t) => {
	if (t.id === id) written = t;
	if (shown?.task.id === t.id && t.version >= shown.task.version) shown = { ...shown, task: t };
	if (t.id !== id) return;
	// Its history has one more entry (the person's, or whose write came first).
	soon();
	paint();
});

function onBoard(): boolean {
	return id !== null && boardNow(pid)?.tasks.has(id) === true;
}

/** Everything known around the task: the board's rows and this read's. */
function family(): Board {
	const extra = shown
		? [shown.task, ...(shown.parent ? [shown.parent] : []), ...shown.children]
		: [];
	return joined(boardNow(pid), extra);
}

/** The task on screen as last known. */
export function detailTask(): AcpTask | null {
	if (id === null) return null;
	return newest(boardNow(pid)?.tasks.get(id), shown?.task);
}

// ── Rendering ───────────────────────────────────────────────────────────────

let queued = false;
function paint(): void {
	if (queued || id === null) return;
	queued = true;
	requestAnimationFrame(() => {
		queued = false;
		if (id !== null && pid !== null) render(pid);
	});
}

/** Sections kept while what they show does not change (focus, selection, scroll). */
const kept = new Map<string, { sig: string; el: HTMLElement }>();
function part(key: string, sig: unknown, build: () => HTMLElement): HTMLElement {
	const s = JSON.stringify([id, sig]);
	let r = kept.get(key);
	if (r?.sig !== s) {
		r = { sig: s, el: build() };
		kept.set(key, r);
	}
	return r.el;
}

function render(p: string): void {
	const t = failed === "missing" ? null : detailTask();
	const b = family();
	const goal = t?.type === "epic";
	const fromTopic = opener === "topic" && depth() > 0;
	const where = fromTopic ? "Volver a la conversación" : "Volver al tablero";
	back.href = projectRouteHash({ projectId: p, page: "tasks" });
	back.setAttribute("aria-label", where);
	back.title = where;
	const said = !t ? "" : TYPE[t.type];
	if (crumb.textContent !== said) crumb.textContent = said;
	crumb.title = said;
	menuBtn.hidden = !t;

	const parts: HTMLElement[] = [];
	if (!t) {
		titleEl.textContent =
			failed === "missing"
				? "Esta tarea ya no existe"
				: failed === "error"
					? "No se pudo cargar la tarea"
					: "Cargando…";
		parts.push(titleEl);
		if (failed === "missing")
			parts.push(
				part("missing", 0, () => {
					const box = el("div");
					box.append(button("Volver al tablero", "btn sm", () => closeDetail()));
					return box;
				}),
			);
		else if (failed === "error")
			parts.push(
				part("error", 0, () => {
					const box = el("div");
					box.append(
						button("Reintentar", "btn sm primary", () => {
							failed = "";
							paint();
							void load();
						}),
					);
					return box;
				}),
			);
	} else {
		const heading = `${t.type} #${t.id} ${t.title}`;
		if (titleEl.dataset.said !== heading) {
			titleEl.dataset.said = heading;
			titleEl.replaceChildren(typeMark(t.type), el("span", "tb-id", `#${t.id}`), ` ${t.title}`);
		}
		const stamp = shown && declaredBy(shown.events);
		// The path (§6.1): the detail's read has it whole; before it, what the board knows.
		const path = shown?.task.id === t.id ? shown.ancestors : pathOf(b, t);
		parts.push(
			...conflict(t),
			...(path.length
				? [
						part(
							"path",
							path.map((a) => [a.id, a.type, a.title]),
							() => pathEl(p, path),
						),
					]
				: []),
			titleEl,
			part("state", [t.status, t.resolution, t.duplicateOf, stamp, isBusy(t.id)], () => {
				const box = el("div", "tb-detail-state");
				const pill = button(STATUS[t.status], `tb-decl is-${t.status}`, () => {
					const now = detailTask();
					if (now) openMoveMenu(now, pill);
				});
				pill.setAttribute("aria-label", `Estado: ${STATUS[t.status]}. Mover a…`);
				pill.setAttribute("aria-haspopup", "menu");
				pill.dataset.focus = "state";
				const caret = el("span", "tb-caret", "▾");
				caret.setAttribute("aria-hidden", "true");
				pill.append(" ", caret);
				box.append(pill);
				// Closed another way (§6.6): «Terminado · no se hace» / «· duplicada de #12».
				if (t.status === "done" && t.resolution === "wontdo")
					box.append(el("span", "tb-detail-stamp", "no se hace"));
				else if (t.status === "done" && t.resolution === "duplicate" && t.duplicateOf !== null) {
					const dup = el("span", "tb-detail-stamp");
					dup.append("duplicada de ", taskLink(p, t.duplicateOf, `#${t.duplicateOf}`));
					box.append(dup);
				}
				if (stamp)
					box.append(
						el(
							"span",
							"tb-detail-stamp",
							`declarado por ${stamp.actor === "owner" ? "vos" : `@${stamp.actor}`} · ${when(stamp.at, Date.now())}`,
						),
					);
				if (t.status === "review")
					box.append(
						act(
							"Aprobar · Terminado",
							"btn sm tb-approve",
							"approve",
							(now) => void moveTask(now, "done"),
						),
					);
				if (isBusy(t.id)) box.append(el("span", "tb-detail-note", "Guardando…"));
				return box;
			}),
		);
		const signals = signalsOf(t, b);
		const declared = signals.flags.filter((f) => f.kind !== "contra");
		if (declared.length || signals.approve)
			parts.push(
				part("flags", [declared, signals.approve], () => {
					const box = el("div", "tb-signals tb-detail-flags");
					for (const f of declared) box.append(flagEl(f));
					if (signals.approve) box.append(approveEl());
					return box;
				}),
			);
		const contra = signals.flags.find((f) => f.kind === "contra");
		// A goal's «Ahora» only when there is something: its tasks have theirs.
		const before = t.previousRunActive ?? [];
		if (!goal || contra || signals.lines.length || before.length)
			parts.push(now(p, contra, signals.lines, before, reasonOf(t, b)));
		parts.push(fields(p, t, goal, b));
		if (t.parentId === null) {
			const spent = budget(t);
			if (spent) parts.push(spent);
		}
		// «Contiene» (§6.4): what has children, and the types that hold them (a bug never does).
		if (t.type !== "bug" && (goal || t.type === "story" || t.progress || shown?.children.length))
			parts.push(children(p, t, b));
		const rel = relations(p, t);
		if (rel) parts.push(rel);
		if (t.description)
			parts.push(
				part("desc", t.description, () =>
					section("Descripción", el("div", "tb-desc", t.description)),
				),
			);
		// Under what is verified («Ahora», the fields): the state above rules (§5.1).
		const note = noteSection(t);
		if (note) parts.push(note);
		const links = linksSection(p, t, b.tasks.get(t.rootId) ?? null);
		if (links) parts.push(links);
		const waits = waitsSection(p);
		if (waits) parts.push(waits);
		parts.push(history_(t.type, b));
		if (tasksNow().stale)
			parts.push(
				part("stale", 0, () =>
					el(
						"p",
						"tb-detail-note",
						"Los cambios en vivo están en pausa: el tablero no se pudo actualizar.",
					),
				),
			);
	}
	keepFocus(body, titleEl, () => syncChildren(body, parts));
	syncChildren(detailEl, headerInPanel ? [detailHeader, body] : [body]);
	// A conflict is said here and nowhere else: never above what is in sight.
	const at = t ? (conflictOf(t.id)?.at ?? 0) : 0;
	if (at > conflictAt) body.scrollTop = 0;
	conflictAt = at;
	if (focusDue && detailEl.isConnected && (t || failed)) {
		focusDue = false;
		titleEl.focus({ preventScroll: true });
	}
}

/** A control of the detail: acts on the task as it is when it is used. */
function act(
	label: string,
	cls: string,
	focus: string,
	run: (t: AcpTask) => void,
): HTMLButtonElement {
	const b = button(label, cls, () => {
		const t = detailTask();
		if (t) run(t);
	});
	b.dataset.focus = focus;
	return b;
}

/** A 409: who changed it first, and the change that was not applied — to repeat or leave. */
function conflict(t: AcpTask): HTMLElement[] {
	const c = conflictOf(t.id);
	if (!c) return [];
	return [
		part("conflict", [c.what, c.tried], () => {
			const box = el("div", "tb-conflict");
			box.setAttribute("role", "alert");
			const acts = el("div", "tb-conflict-acts");
			acts.append(
				act(`Repetir: ${c.tried}`, "btn sm", "repeat", (now) => {
					const again = conflictOf(now.id);
					// The second click of a double one on what was here before.
					if (!again || performance.now() - again.at < REPEAT_GUARD_MS) return;
					dropConflict(now.id);
					titleEl.focus({ preventScroll: true });
					again.repeat(now);
				}),
				act("Dejarlo así", "btn sm", "leave", (now) => {
					dropConflict(now.id);
					titleEl.focus({ preventScroll: true });
				}),
			);
			box.append(
				el("strong", undefined, "La tarea cambió antes de guardar tu cambio"),
				el(
					"p",
					undefined,
					`${c.what ? `${c.what}. ` : ""}Tu cambio («${c.tried}») no se aplicó. Esto que ves ya es lo actual.`,
				),
				acts,
			);
			return box;
		}),
	];
}

function section(title: string, ...nodes: Array<HTMLElement | null>): HTMLElement {
	const s = el("section", "tb-sec");
	s.append(el("h3", "tb-sec-h", title));
	for (const n of nodes) if (n) s.append(n);
	return s;
}

/** Notes opened whole, by task (they stay open while the detail repaints). */
const notesOpen = new Set<number>();

/**
 * The agent's note (#526, ux-detalle §5.1): what only the agent knows, marked
 * unverified, folded past 8 lines; the ones before it, folded at the foot.
 * No note, no section: nothing asks the person for one.
 */
function noteSection(t: AcpTask): HTMLElement | null {
	const note = t.note;
	if (!note) return null;
	const before = shown?.task.id === t.id ? earlierNotes(shown.events, note) : [];
	const key = [note.text, note.at, note.by, t.assignee, before.map((n) => n.at)];
	return part("note", key, () => {
		const s = small(section(noteTitle(note, t.assignee)), noteWhen(note.at));
		s.classList.add("tb-note");
		const body = el("div", "tb-note-body");
		body.append(markdownBlock(note.text));
		const open = notesOpen.has(t.id);
		body.classList.toggle("is-folded", !open);
		const more = button("", "tb-link tb-note-more", () => {
			const now = !notesOpen.has(t.id);
			if (now) notesOpen.add(t.id);
			else notesOpen.delete(t.id);
			body.classList.toggle("is-folded", !now);
			label(now);
		});
		const label = (on: boolean) => {
			more.textContent = on ? "Ocultar la nota ▴" : "Ver la nota entera ▾";
			more.setAttribute("aria-expanded", String(on));
		};
		label(open);
		// Only when it passes its 8 lines: that takes layout.
		more.hidden = true;
		requestAnimationFrame(() => {
			more.hidden = !open && body.scrollHeight <= body.clientHeight + 1;
		});
		s.append(body, more);
		if (before.length) {
			const old = el("details", "tb-note-old");
			old.append(el("summary", undefined, `Notas anteriores (${before.length})`));
			for (const n of before) {
				const one = el("details", "tb-note-one");
				one.append(
					el("summary", undefined, `@${n.by} · ${libraryDate(n.at)}`),
					markdownBlock(n.text),
				);
				old.append(one);
			}
			s.append(old);
		}
		return s;
	});
}

function small(s: HTMLElement, text: string): HTMLElement {
	s.querySelector("h3")?.append(" ", el("small", undefined, text));
	return s;
}

/** «Ahora»: what the messages and works say; it never changes the declared state. */
function now(
	p: string,
	contra: Flag | undefined,
	lines: ActivityLine[],
	before: NonNullable<AcpTask["previousRunActive"]>,
	reason: { text: string; pendientes: boolean } | null,
): HTMLElement {
	// The question's words come with Pendientes, read apart.
	const built = lines.map((l) => activityEl(l, { go: (x) => leadsTo(p, x) }));
	return part("now", [contra, lines, built.map((x) => x.textContent), before, reason], () => {
		const box = el("div", "tb-now");
		if (contra)
			box.append(
				flagEl({
					kind: "contra",
					text: `${contra.text}. El estado no se corrige solo: decidí si vuelve a En progreso o si eso se cierra.`,
				}),
			);
		box.append(...built);
		// A run that outlived a reassignment: its line says it runs, not that
		// whoever runs it no longer has the task.
		for (const r of before)
			box.append(
				el(
					"p",
					"tb-detail-note",
					`@${r.agent} sigue con una ejecución de antes de la reasignación`,
				),
			);
		// Why nobody goes on with it (§4.3 b), from the backend's code — the same
		// rule the delivery uses; said only when nothing of it runs or is queued.
		if (reason) {
			const line = el("p", "tb-detail-note tb-now-why", reason.text);
			if (reason.pendientes) {
				line.append("\u00a0·\u00a0");
				const go = el("button", "acp-link", "Pendientes ›");
				go.type = "button";
				go.addEventListener("click", () => openInbox(go));
				line.append(go);
			}
			box.append(line);
		}
		if (!box.childNodes.length)
			box.append(el("p", "tb-detail-note", "Nadie está trabajando en esta tarea ahora."));
		return small(section("Ahora", box), "según mensajes y trabajos · no cambia el estado");
	});
}

/** «Ahora»'s reason line (#526), when nothing of the task runs or is queued. */
function reasonOf(t: AcpTask, b: Board): { text: string; pendientes: boolean } | null {
	if (!t.continuation) return null;
	if ((t.activity ?? []).some((a) => a.kind === "running" || a.kind === "queued")) return null;
	const wait = (t.activity ?? []).find((a) => a.kind === "externalWait")?.wait;
	return nowReasonText(t.continuation, {
		assignee: t.assignee,
		titleOf: (id) => b.tasks.get(id)?.title ?? null,
		waitText: wait ? waitWhat(wait) : null,
	});
}

/** Where a line of «Ahora» leads: its message in the topic, or the work's Herramientas. */
function leadsTo(p: string, l: ActivityLine): { label: string; run: () => void } | null {
	const { conversationId, messageId, workId, agent } = l.activity;
	if (l.kind === "work" && workId)
		return {
			label: "Herramientas",
			run: () => openTools({ agent, work: workId, tool: "git" }),
		};
	if ((l.kind === "running" || l.kind === "queued") && conversationId && messageId)
		return {
			label: "Ver en el tema",
			run: () => revealInTopic(p, conversationId, messageId, false),
		};
	return null;
}

function fields(p: string, t: AcpTask, goal: boolean, b: Board): HTMLElement {
	const root = t.parentId === null ? t : (b.tasks.get(t.rootId) ?? null);
	const sig = [
		t.type,
		t.assignee,
		t.reviewer,
		t.priority,
		t.coordinator,
		goal,
		root && [root.id, root.coordinator],
		t.parentId,
		t.taskBudget,
		t.budget,
		t.progress?.requestsUsed,
		t.createdAt,
		t.doneAt,
		goal && t.parentId === null && shown?.task.id === t.id ? shown.tokens : null,
		bugs?.id === t.id ? bugs.count : null,
		// «Abierta hace…» moves on by the minute.
		goal && Math.floor(Date.now() / 60_000),
	];
	return part("fields", sig, () => {
		const dl = el("dl", "tb-fields");
		const add = (k: string, ...v: Array<Node | string>) => {
			const dd = el("dd");
			dd.append(...v);
			dl.append(el("dt", undefined, k), dd);
		};
		const nobody = () => el("span", "tb-detail-note", "nadie");
		const kind = el("span", "tb-type-name");
		kind.append(typeMark(t.type), TYPE[t.type]);
		add("Tipo", kind, act("Cambiar", "tb-link", "type", openChangeType));
		// An epic or a story has an assignee too: it runs what it contains (#1022).
		add(
			"Responsable",
			t.assignee ? who(t.assignee) : nobody(),
			act(t.assignee ? "Reasignar" : "Asignar", "tb-link", "assign", openReassign),
		);
		if (!goal) add("Revisa", t.reviewer ? who(t.reviewer) : "vos");
		const coordinator = root?.coordinator ?? null;
		if (t.parentId === null)
			add(
				"Coordina",
				coordinator ? who(coordinator) : nobody(),
				act("Cambiar", "tb-link", "coord", openCoordinator),
			);
		else if (coordinator) add("Coordina", who(coordinator));
		const seg = el("span", "tb-seg");
		seg.setAttribute("role", "group");
		seg.setAttribute("aria-label", "Prioridad");
		for (const prio of ["low", "normal", "high"] as const) {
			const opt = act(PRIORITY[prio], "", `prio-${prio}`, (now) => setPriority(now, prio));
			setPressed(opt, t.priority === prio);
			seg.append(opt);
		}
		segmentedKeys(seg);
		add("Prioridad", seg);
		const tb = t.taskBudget;
		const all = t.progress?.requestsUsed;
		if (tb && tb.limit !== null)
			add(
				"Pedidos",
				el(
					"span",
					tb.exhausted ? "tb-alert" : tb.warn ? "tb-detail-note tone-warn" : "tb-detail-note",
					`${tb.used} de ${tb.limit} propios${tb.warn ? ` · ${percentText(tb.used, tb.limit)}` : ""}${all !== undefined && all !== tb.used ? ` · ${all} en todo lo que contiene` : ""}`,
				),
				act("Ampliar", "tb-link", "budget-task", (now) => openBudget(now, "task")),
			);
		const rb = t.budget;
		if (!goal && t.parentId === null && rb?.exhausted)
			add(
				"Tope de raíz",
				el("span", "tb-alert", `${rb.used} de ${rb.limit}`),
				act("Ampliar", "tb-link", "budget-goal", (now) => openBudget(now, "goal")),
			);
		if (goal && t.parentId === null) {
			add("Balance", balance(t));
			dl.append(balanceNotes());
		}
		void p;
		return section("Datos", dl);
	});
}

/**
 * A goal's Balance (I-16, ux-e7-especificacion §5.1): time open, the tokens
 * its adapters reported (never a cost) and its bugs as corrections and
 * findings. Lines of text in «Datos»: no chart.
 */
function balance(t: AcpTask): HTMLElement {
	const box = el("div", "tb-balance");
	box.append(el("p", undefined, openedText(t, Date.now())));
	const tk = tokensText(shown?.task.id === t.id ? shown.tokens : undefined);
	const line = el("p", undefined, tk.main);
	if (tk.missing) line.append(" ", el("span", "tb-balance-sub", `· ${tk.missing}`));
	box.append(line);
	const c = bugs?.id === t.id ? bugs.count : "loading";
	box.append(
		el(
			"p",
			undefined,
			c === "loading"
				? "Contando bugs…"
				: c === "error"
					? "No se pudieron contar los bugs."
					: bugsText(c),
		),
	);
	return box;
}

/** The Balance's notes: a row of their own, the whole width (the value's column is ~200 px at 360). */
function balanceNotes(): HTMLElement {
	const dd = el("dd", "tb-balance-notes");
	dd.append(
		el(
			"p",
			"tb-balance-sub",
			"Corrección: un bug que abrió quien revisaba o coordinaba. No ve los cambios pedidos en GitHub.",
		),
		el("p", "tb-balance-sub", TOKENS_NOTE),
	);
	return dd;
}

/** A root's budget of agent requests (everything under it spends it). */
function budget(t: AcpTask): HTMLElement | null {
	const b = t.budget;
	if (!b || b.limit === null) return null;
	const { used, limit, exhausted } = b;
	const warn = !exhausted && b.warn === true;
	return part("budget", b, () => {
		const meter = el("div", `tb-meter${exhausted ? " is-full" : warn ? " tone-warn" : ""}`);
		meter.setAttribute("aria-hidden", "true");
		const fill = el("i");
		fill.style.width = `${limit > 0 ? Math.min(100, (used / limit) * 100) : 100}%`;
		meter.append(fill);
		const text = el(
			"p",
			warn ? "tb-budget-text tone-warn" : "tb-budget-text",
			exhausted
				? `Agotado: ${used} de ${limit}. Los agentes no pueden pedir trabajo ni recibir resultados de CI hasta que amplíes.`
				: warn
					? `${used} de ${limit} usados · ${percentText(used, limit)}`
					: `${used} de ${limit} usados`,
		);
		const line = el("div", "tb-budget-line");
		line.append(
			text,
			act("Ampliar", "btn sm", "budget-goal", (now) => openBudget(now, "goal")),
		);
		return small(section("Presupuesto", meter, line), "pedidos entre agentes");
	});
}

/** Folded done children: opened here, kept while the tab lives. */
let doneOpen = false;

/**
 * «Contiene» (§6.4): its direct children in the order one supervises, the
 * done ones folded; progress and open bugs on top (the backend's, over all
 * its leaves). A child with children is not unfolded here: its title opens it.
 */
function children(p: string, t: AcpTask, b: Board): HTMLElement {
	const list = childrenOf(b, t.id);
	const open = GROUPS.filter((s) => s !== "done").flatMap((s) =>
		list.filter((c) => c.status === s),
	);
	const done = list.filter((c) => c.status === "done");
	const row = (c: AcpTask) => [
		c.id,
		c.type,
		c.title,
		c.status,
		c.resolution,
		c.assignee,
		taskWord(c, b)?.text,
		c.progress?.done,
		c.progress?.total,
		c.progress?.openBugs,
	];
	return part("children", [open.map(row), done.map(row), doneOpen, t.progress], () => {
		const ul = el("ul", "tb-children");
		const item = (c: AcpTask) => {
			const li = el("li", "tb-child");
			const main = el("span", "tb-child-main");
			main.append(typeMark(c.type), taskLink(p, c.id, c.title));
			const w = taskWord(c, b);
			if (w) main.append(" ", el("span", `chip bare tone-${w.tone} tb-word`, w.text));
			if (c.assignee) main.append(" ", who(c.assignee));
			const far = progressEl(c.progress, false, false);
			if (far) main.append(" ", far);
			const bugs = bugsEl(c.progress?.openBugs);
			if (bugs) main.append(" ", bugs);
			li.append(main, el("span", "tb-child-status", STATUS[c.status]));
			return li;
		};
		for (const c of open) ul.append(item(c));
		if (done.length) {
			const li = el("li", "tb-child-fold");
			const toggle = button(
				`${done.length} ${done.length === 1 ? "terminada" : "terminadas"}`,
				"tb-link",
				() => {
					doneOpen = !doneOpen;
					paint();
				},
			);
			toggle.setAttribute("aria-expanded", String(doneOpen));
			toggle.dataset.focus = "done-fold";
			li.append(toggle);
			ul.append(li);
			if (doneOpen) for (const c of done) ul.append(item(c));
		}
		const none = list.length ? null : el("p", "tb-detail-note", "Todavía no contiene nada.");
		const addBtn =
			t.status === "done"
				? null
				: act("+ Agregar", "tb-link", "add-child", (now) => openCreate(p, now));
		const head = el("div", "tb-contains-head");
		const far = progressEl(t.progress, true);
		if (far) head.append(far);
		const bugs = bugsEl(t.progress?.openBugs);
		if (bugs) head.append(bugs);
		const waits = waitsEl(t.progress?.awaitingOwner);
		if (waits) head.append(waits);
		const s = section(
			`Contiene (${list.length})`,
			head.childNodes.length ? head : null,
			list.length ? ul : null,
			none,
			addBtn,
		);
		return s;
	});
}

/** «Relaciones» (§6.5): one list per kind, only those with something; from the detail's read. */
function relations(p: string, t: AcpTask): HTMLElement | null {
	const r = shown?.relations;
	if (!r) return null;
	// Which link to remove for each kind: on this element, or on the other one (its dependency on this).
	type Kind = { label: string; xs: TaskBrief[]; on: "self" | "other"; link: TaskLink["kind"] };
	const kinds: Kind[] = [
		{ label: "Bloqueada por", xs: r.blockedBy, on: "self", link: "dep" },
		{ label: "Bloquea", xs: r.blocks, on: "other", link: "dep" },
		{ label: "Relacionada con", xs: r.relates, on: "self", link: "relates" },
		{ label: "Duplicada de", xs: r.duplicates, on: "self", link: "duplicates" },
		{ label: "Duplicadas", xs: r.duplicatedBy, on: "other", link: "duplicates" },
	];
	return part("relations", [kinds.map((k) => k.xs), t.version], () => {
		const box = el("div", "tb-relations");
		for (const k of kinds) {
			if (!k.xs.length) continue;
			const ul = el("ul", "tb-children");
			ul.setAttribute("aria-label", k.label);
			for (const x of k.xs) {
				const li = el("li", "tb-child");
				const main = el("span", "tb-child-main");
				main.append(typeMark(x.type), taskLink(p, x.id, `#${x.id} ${x.title}`));
				// A dependency closed in any way is resolved (#1022): said, muted.
				const resolved = k.label === "Bloqueada por" && x.status === "done";
				li.classList.toggle("is-resolved", resolved);
				li.append(
					main,
					el(
						"span",
						"tb-child-status",
						resolved
							? "resuelta"
							: x.status === "done" && x.resolution === "wontdo"
								? "no se hace"
								: STATUS[x.status],
					),
				);
				// «Quitar relación»: no confirmation, it is added back the same way (§6.5).
				// Always offered: the element that holds the link (this one, or the other end
				// for «Bloquea» / «Duplicadas») is looked up on the click — the board's copy,
				// else one read of it — never a condition for showing the button.
				const ref = k.on === "self" ? x.id : t.id;
				const rm = button("Quitar", "tb-link", async () => {
					rm.disabled = true;
					let cur = k.on === "self" ? detailTask() : (boardNow(pid)?.tasks.get(x.id) ?? null);
					if (!cur && k.on === "other")
						cur = await acpTask(x.id)
							.then((r) => r.task)
							.catch(() => null);
					if (cur && (await unlinkRelation(cur, k.link, ref))) void load();
					else rm.disabled = false;
				});
				rm.setAttribute("aria-label", `Quitar la relación «${k.label.toLowerCase()} #${x.id}»`);
				rm.dataset.focus = `unlink:${k.link}:${x.id}`;
				li.append(rm);
				ul.append(li);
			}
			box.append(el("h4", "tb-rel-h", k.label), ul);
		}
		const add = act("+ Agregar relación", "tb-link", "add-rel", openRelation);
		return section("Relaciones", box.childElementCount ? box : null, add);
	});
}

// ── Links ───────────────────────────────────────────────────────────────────

function linksSection(p: string, t: AcpTask, root: AcpTask | null): HTMLElement | null {
	const topic = t.conversationId;
	// The person's request it comes from: its own, or its root's (the epic made for it).
	const origin = t.originMessageId ?? root?.originMessageId ?? null;
	const title = topic ? topicTitle(topic) : null;
	const works = new Map(railWorks().map((w) => [w.id, w]));
	// Links between elements are «Relaciones»: here only work, PR and topic.
	const links = (t.links ?? []).filter((l) => l.kind === "work" || l.kind === "pr");
	if (!topic && !links.length) return null;
	const ask = links.some((l) => l.kind === "pr") ? askableProject(p) : null;
	const sig = [
		topic,
		origin,
		title,
		ask,
		links.map((l) => [
			l.kind,
			l.ref,
			l.kind === "work" ? [works.get(l.ref)?.agent, works.get(l.ref)?.state] : null,
		]),
	];
	return part("links", sig, () => {
		const ul = el("ul", "tb-links");
		if (topic)
			ul.append(
				linkRow(
					"chat",
					[
						title ? `«${title}»` : "La conversación",
						el("span", "tb-detail-note", " · donde se pidió"),
					],
					{
						label: "Abrir ›",
						name: `Abrir ${title ? `«${title}»` : "la conversación"}, donde se pidió`,
						run: () =>
							origin !== null
								? revealInTopic(p, topic, origin, false)
								: navigateProject({ projectId: p, page: "conversation", conversationId: topic }),
					},
				),
			);
		for (const l of links) {
			if (l.kind === "work") {
				const w = works.get(l.ref);
				const gone = w?.state === "cleaned";
				ul.append(
					linkRow(
						"work",
						[
							el("span", "rail-mono", `⎇ ${l.ref}`),
							...(gone ? [el("span", "tb-detail-note", " · limpiado")] : []),
						],
						w && !gone
							? {
									label: "Herramientas ›",
									name: `Abrir el trabajo ${l.ref} en Herramientas`,
									run: () => openTools({ agent: w.agent, work: w.id, tool: "git" }),
								}
							: null,
					),
				);
			} else if (l.kind === "pr") {
				const url = prUrl(l.ref);
				const li = linkRow("pr", [prLabel(l.ref)], null);
				if (url) {
					const github = url.host === "github.com";
					const a = el("a", "tb-link-go", github ? "GitHub ↗" : "Abrir ↗");
					a.href = url.href;
					a.target = "_blank";
					a.rel = "noopener noreferrer";
					a.setAttribute(
						"aria-label",
						`${prLabel(l.ref)} en ${github ? "GitHub" : url.host} (pestaña nueva)`,
					);
					li.append(a);
				}
				// Its ⋯ exists only with its one item: an empty or disabled menu says nothing.
				if (ask) {
					const pr = prLabel(l.ref);
					const more = kebab(`Más acciones de ${pr}`, (opener) =>
						openActionMenu({
							title: pr,
							opener,
							anchor: opener,
							anchorAlign: "end",
							className: "menu-hint-below",
							items: [{ ...askManagerItem(), sepBefore: false }],
							onPick: () => askManager(ask.space, askPrText(pr, ask.project)),
						}),
					);
					li.append(more);
				}
				ul.append(li);
			}
		}
		return section("Enlaces", ul);
	});
}

function linkRow(
	mark: "chat" | "work" | "pr" | "dep",
	text: Array<Node | string>,
	go: { label: string; name: string; run: () => void } | null,
): HTMLElement {
	const li = el("li", "tb-link-row");
	const v = el("span", "tb-link-text");
	v.append(...text);
	if (mark !== "work") li.append(icon(mark));
	li.append(v);
	if (go) {
		const b = button(go.label, "tb-link-go", go.run);
		b.setAttribute("aria-label", go.name);
		li.append(b);
	}
	return li;
}

// ── Esperas (Stage 5B, spec A2) ─────────────────────────────────────────────

/**
 * What the task waits for on GitHub: the open ones, then the closed ones
 * folded («2 esperas anteriores»). None: no section. Its timeline is here —
 * waits write no task history.
 */
function waitsSection(p: string): HTMLElement | null {
	const waits = shown?.waits ?? [];
	if (!waits.length) return null;
	ensureAutomation(p);
	const project = automationOf(p);
	const words = project
		? {
				automation: project.automation,
				readState: project.read.state,
				readReason: project.read.reason,
			}
		: null;
	const repo = project?.repo ?? null;
	const nowMs = Date.now();
	const open = waits.filter((w) => w.state === "open");
	const past = waits.filter((w) => w.state !== "open");
	const lineOf = (w: ExternalWait) => {
		const s = waitState(w, words, nowMs);
		const out = w.state === "open" ? null : waitOutcome(w, repo);
		return { s, out };
	};
	const sig = [
		waits.map((w) => [w.id, w.state, lineOf(w).s.text, lineOf(w).out, w.deliveredMessageId]),
		repo,
		pastWaits,
	];
	return part("waits", sig, () => {
		const ul = el("ul", "tb-links");
		const row = (w: ExternalWait) => {
			const { s, out } = lineOf(w);
			const li = el("li", "tb-link-row tb-ext-row");
			li.dataset.wait = String(w.id);
			const text = el("span", "tb-link-text");
			// Line 1: what, and whose (muted); line 2: the state read as prose —
			// the chip is inline, so «· fallaron» never starts a line on its own.
			const what = el("span", "tb-ext-what", waitWhat(w));
			if (w.agent) what.append(el("span", "tb-ext-who", ` · @${w.agent}`));
			const line = el("span", "tb-ext-line");
			line.append(el("span", `chip bare tone-${s.tone}`, s.text), ...(out ? [` · ${out}`] : []));
			text.append(what, line);
			li.append(icon("clock"), text);
			// GitHub ↗ (or «Ver en el tema ›») and ⋯: one block to the right of the text, which
			// wraps first; only when even that leaves no room does the pair go under it, whole.
			const acts = el("span", "tb-ext-acts");
			const delivered = w.delivery === "delivered" ? w.deliveredMessageId : null;
			if (delivered && w.conversationId) {
				const conversationId = w.conversationId;
				acts.append(
					button("Ver en el tema ›", "tb-link-go", () =>
						revealInTopic(p, conversationId, delivered, false),
					),
				);
			}
			const url = waitUrl(w, repo);
			if (url) {
				const a = el("a", "tb-link-go", "GitHub ↗");
				a.href = url;
				a.target = "_blank";
				a.rel = "noopener noreferrer";
				a.setAttribute("aria-label", `${waitWhat(w)} en GitHub (pestaña nueva)`);
				acts.append(a);
			}
			if (w.state === "open")
				acts.append(
					kebab(`Acciones de la espera: ${waitWhat(w)}`, (opener) =>
						openWaitMenu(w, opener, landWait),
					),
				);
			if (acts.childElementCount) li.append(acts);
			return li;
		};
		for (const w of open) ul.append(row(w));
		const s = section("Esperas", ul);
		if (past.length) {
			const label = pastWaits
				? "Ocultar esperas anteriores"
				: `${past.length} ${past.length === 1 ? "espera anterior" : "esperas anteriores"}`;
			const fold = button(label, "tb-link", () => {
				pastWaits = !pastWaits;
				paint();
			});
			fold.setAttribute("aria-expanded", String(pastWaits));
			fold.dataset.focus = "past-waits";
			s.append(fold);
			if (pastWaits) {
				const old = el("ul", "tb-links");
				for (const w of past) old.append(row(w));
				s.append(old);
			}
		}
		return s;
	});
}

// ── History ─────────────────────────────────────────────────────────────────

function history_(type: AcpTask["type"], b: Board): HTMLElement {
	const events = shown ? [...shown.events].reverse() : null;
	return part("history", [events?.[0]?.id ?? null, events?.length, allHistory, type], () => {
		if (!events) return section("Historial", el("p", "tb-detail-note", "Cargando…"));
		const ol = el("ol", "tb-history");
		for (const e of allHistory ? events : events.slice(0, SHORT_HISTORY)) {
			const li = el("li");
			const time = el("time", undefined, when(e.at, Date.now()));
			time.dateTime = e.at;
			const { who: by, text } = eventText(e, type, (n) => b.tasks.get(n)?.title ?? null);
			li.append(time, el("span", undefined, by ? `${by} ${text}` : text));
			ol.append(li);
		}
		const s = section("Historial", ol);
		if (!allHistory && events.length > SHORT_HISTORY)
			s.append(
				button(`Ver todo (${events.length})`, "tb-link", () => {
					allHistory = true;
					paint();
				}),
			);
		return s;
	});
}
