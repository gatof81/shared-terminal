// taskBoard.ts — a project's task board (4B, `#/projects/<pid>/tasks`): a
// Kanban with one stripe per goal where there is room for four columns
// (≥ 860 px), else the same tasks as a grouped list. The model — the board
// as read, the live frames, the words — is taskModel.ts.
//
// Data: one read per page of the board (GET /api/acp/tasks), then only what
// /ws/acp pushes — tasks, message rows, questions — applied to what was read;
// nothing is polled. A reconnect reads the first page again. The works come
// with the rail's own list (projectRail.ts), so they cost no request here.
// When a re-read fails, what was on screen stays, said to be paused: frames
// missed during the outage would make a board half old and half live.

import { openInbox } from "./acpInbox.js";
import { inboxNow } from "./acpInboxStore.js";
import { subscribeAcp } from "./acpLive.js";
import { agentHue } from "./acpModel.js";
import { openReview } from "./acpReview.js";
import { type AcpTask, acpTasks, type TaskStatus } from "./api.js";
import { createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { projectName, projectState } from "./projectDirectory.js";
import { onRailChange, railWorks, topicTitle } from "./projectRail.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { type IconName, icon } from "./taskIcons.js";
import {
	type ActivityLine,
	activityLines,
	addPage,
	applyMessage,
	applyQuestion,
	applyTask,
	applyWorks,
	awaitsOwner,
	type Board,
	boardOf,
	boardSub,
	budgetText,
	byStatus,
	COLUMNS,
	countText,
	type Flag,
	flags,
	GROUPS,
	goalIds,
	type Lane,
	lanes,
	NOTHING,
	progress,
	reread,
	STATUS,
	when,
} from "./taskModel.js";
import { button, el, syncChildren } from "./ui.js";

/** Room for four columns. */
const WIDE_PX = 860;

// ── Elements ────────────────────────────────────────────────────────────────

export const boardHeader = el("div", "pv-header ps-topic-head tb-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Tablero");
titleEl.id = "ps-board-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
titles.append(titleEl, subEl);
const legendBtn = button("", "btn sm tb-legend-btn", () => openLegend(), "Cómo se lee el tablero");
legendBtn.append(el("span", "tb-legend-long", "Cómo se lee"), el("span", "tb-legend-short", "?"));
legendBtn.setAttribute("aria-haspopup", "dialog");
boardHeader.append(back, titles, legendBtn);

const root = el("div", "tb");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);
// «No se pudo actualizar»: what is on screen stays, under this line.
const staleEl = el("div", "tb-stale");
staleEl.setAttribute("role", "status");
staleEl.hidden = true;
const staleText = el("span", "tb-stale-text");
staleEl.append(
	staleText,
	button("Reintentar", "btn sm", () => void load(true)),
);
/** The only scroller: the Kanban, the list or an empty state. Focusable, so a keyboard scrolls it. */
const scroller = el("div", "tb-scroll");
scroller.tabIndex = 0;
scroller.setAttribute("role", "group");
scroller.setAttribute("aria-label", "Tareas");

back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid }, { replace: true });
});

// ── State ───────────────────────────────────────────────────────────────────

let pid: string | null = null;
let board: Board | null = null;
/** The last read that answered (`Date.now()`). */
let readAt = 0;
let status: "loading" | "ok" | "error" | "gone" = "loading";
/** A re-read failed: the board on screen is as of `readAt` and takes no frames. */
let stale = false;
let errorText = "";
let gen = 0;
/** Frames that arrive while a read is on its way: applied over its answer. */
let during: Array<(b: Board) => Board> | null = null;
/** A reconnect came while a read was on its way: that read may miss what the outage did. */
let readAgain = false;
let loadingMore = false;
let unsubscribe: (() => void) | null = null;
let loadedSinceSub = false;
/** A re-read fell due while the tab was hidden. */
let dueOnShow = false;
let wide = true;
/** Where the reader was, per project (leaving the page takes the DOM out). */
const places = new Map<string, number>();

// ── The page (projectsView.ts) ──────────────────────────────────────────────

export function boardPage(projectId: string): HTMLElement {
	if (pid !== projectId) {
		suspendBoard();
		gen++;
		pid = projectId;
		board = null;
		status = "loading";
		stale = false;
		during = null;
		readAgain = false;
		loadingMore = false;
		rows.clear();
	}
	back.href = projectRouteHash({ projectId });
	if (!unsubscribe) {
		loadedSinceSub = false;
		unsubscribe = subscribeAcp((ev) => onLive(ev));
		// The reader's place, once the page is laid out.
		const y = places.get(projectId);
		if (y) requestAnimationFrame(() => (scroller.scrollTop = y));
	}
	paint();
	return root;
}

/** Off screen: stop following (what was read stays on screen for a quick return). */
export function suspendBoard(): void {
	if (!unsubscribe) return;
	if (pid) places.set(pid, scroller.scrollTop);
	unsubscribe();
	unsubscribe = null;
	dueOnShow = false;
}

export function resetBoard(): void {
	suspendBoard();
	gen++;
	pid = null;
	board = null;
	status = "loading";
	stale = false;
	during = null;
	readAgain = false;
	loadingMore = false;
	places.clear();
	rows.clear();
}

/** Where the header row goes: on top of the page (wide) or in the app's header (a phone). */
let headerInPage = true;
export function placeBoardHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && boardHeader.parentElement === root) boardHeader.remove();
	paint();
}

/** The project list changed (a rename, an archive elsewhere). */
export function repaintBoard(): void {
	paint();
}

new ResizeObserver(() => {
	const w = root.clientWidth;
	if (w > 0 && w >= WIDE_PX !== wide) {
		wide = w >= WIDE_PX;
		paint();
	}
}).observe(root);

// ── Data ────────────────────────────────────────────────────────────────────

/** `again`: over a board already shown. */
async function load(again: boolean): Promise<void> {
	const p = pid;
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
	if (!again || !board) {
		status = "loading";
		paint();
	}
	try {
		const page = await acpTasks(p);
		if (g !== gen) return;
		let next = board ? reread(board, page) : boardOf(page);
		for (const apply of live) next = apply(next);
		board = next;
		readAt = Date.now();
		status = "ok";
		stale = false;
	} catch (err) {
		if (g !== gen) return;
		const e = err as { status?: number };
		if (e.status === 404) status = "gone";
		else if (board) stale = true;
		else {
			status = "error";
			errorText = e.status
				? `El servidor no respondió (${e.status}).`
				: "No se pudo conectar con el servidor.";
		}
	} finally {
		if (g === gen) during = null;
	}
	if (readAgain) void load(true);
	else paint();
}

async function loadMore(which: "open" | "done"): Promise<void> {
	const p = pid;
	const from = board;
	if (!p || !from || loadingMore) return;
	const cursor =
		which === "open"
			? { openAfter: from.nextOpen ?? undefined }
			: { doneBefore: from.nextDone ?? undefined };
	const g = gen;
	loadingMore = true;
	const live: Array<(b: Board) => Board> = [];
	const mine = during === null;
	if (mine) during = live;
	paint();
	try {
		const page = await acpTasks(p, cursor);
		if (g !== gen || !board) return;
		let next = addPage(board, page, which);
		for (const apply of live) next = apply(next);
		board = next;
	} catch {
		if (g === gen) showToast("No se pudieron cargar más tareas. Volvé a intentar.", true);
	} finally {
		if (g === gen) {
			loadingMore = false;
			if (mine) during = null;
			if (mine && readAgain) void load(true);
			paint();
		}
	}
}

/** One live frame: to the board now, and to the answer of a read on its way. */
function apply(fn: (b: Board) => Board): void {
	during?.push(fn);
	if (!board || stale) return;
	const next = fn(board);
	if (next === board) return;
	board = next;
	paint();
}

function onLive(ev: Parameters<Parameters<typeof subscribeAcp>[0]>[0]): void {
	switch (ev.type) {
		case "open":
		case "down":
		case "slow":
			// The first signal makes the first load; an `open` after it is a reconnect.
			if (ev.type !== "open" && loadedSinceSub) return;
			if (document.hidden && board) dueOnShow = true;
			else void load(board !== null);
			return;
		case "task": {
			const t = ev.task;
			if (t.projectId === pid) apply((b) => applyTask(b, t));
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

// The rail read its works, topics or agents: the linked works and the topic
// titles the cards name follow it.
onRailChange(() => {
	if (!unsubscribe || !board) return;
	if (!stale) board = applyWorks(board, railWorks());
	paint();
});

if (typeof document !== "undefined")
	document.addEventListener("visibilitychange", () => {
		if (document.hidden || !dueOnShow) return;
		dueOnShow = false;
		if (unsubscribe) void load(true);
	});

// ── Rendering ───────────────────────────────────────────────────────────────

/** Built once per signature: a re-render keeps what did not change (focus, scroll, selection). */
const rows = new Map<string, { sig: string; el: HTMLElement }>();
function row(key: string, sig: unknown, build: () => HTMLElement): HTMLElement {
	const s = JSON.stringify(sig);
	let r = rows.get(key);
	if (r?.sig !== s) {
		r = { sig: s, el: build() };
		rows.set(key, r);
	}
	return r.el;
}
/** A container kept for good: its children are synced on each render. */
function holder(key: string, build: () => HTMLElement): HTMLElement {
	return row(key, 0, build);
}

let queued = false;
function paint(): void {
	if (queued) return;
	queued = true;
	requestAnimationFrame(() => {
		queued = false;
		if (pid) render(pid);
	});
}

function render(p: string): void {
	const name = projectName(p) ?? "";
	const gone = status === "gone" || projectState(p) === "gone";
	const b = gone ? null : board;
	const sub = [name, b ? boardSub(b) : ""].filter(Boolean).join(" · ");
	if (subEl.textContent !== sub) subEl.textContent = sub;
	legendBtn.hidden = !b;
	staleEl.hidden = !(stale && b);
	const said = `No se pudo actualizar. Mostrando lo cargado a las ${when(new Date(readAt).toISOString(), Date.now())}; los cambios en vivo están en pausa.`;
	if (stale && staleText.textContent !== said) staleText.textContent = said;

	const parts = gone
		? [empty("gone", "Proyecto no encontrado", "No existe o fue archivado.")]
		: !b
			? status === "error"
				? [
						empty(
							`error:${errorText}`,
							"No se pudo cargar el tablero",
							`${errorText} Las conversaciones siguen funcionando.`,
							button("Reintentar", "btn sm primary", () => void load(false)),
						),
					]
				: [row("loading", 0, () => el("p", "tb-note", "Cargando…"))]
			: b.tasks.size === 0
				? [
						empty(
							"none",
							"Todavía no hay tareas en este proyecto",
							"Las crean los agentes cuando un pedido tuyo necesita varios pasos o varias personas. Los pedidos simples se resuelven en la conversación, sin tareas.",
							button("Ir a las conversaciones", "btn sm", () => navigateProject({ projectId: p })),
						),
					]
				: wide
					? kanban(b)
					: list(b);
	scroller.classList.toggle("is-kanban", Boolean(b?.tasks.size) && wide);
	syncChildren(scroller, parts);
	syncChildren(root, headerInPage ? [boardHeader, staleEl, scroller] : [staleEl, scroller]);
}

function empty(key: string, title: string, text: string, action?: HTMLElement): HTMLElement {
	return row(`empty:${key}`, [title, text], () => {
		const box = el("div", "tb-empty");
		box.append(el("h3", undefined, title), el("p", undefined, text));
		if (action) box.append(action);
		return box;
	});
}

/** «Ver … anteriores», while there are pages not read. */
function more(b: Board): HTMLElement[] {
	const out: HTMLElement[] = [];
	const one = (which: "open" | "done", label: string) =>
		row(`more:${which}`, loadingMore, () => {
			const box = el("div", "tb-more");
			const btn = button(loadingMore ? "Cargando…" : label, "tb-link", () => void loadMore(which));
			btn.disabled = loadingMore;
			box.append(btn);
			return box;
		});
	if (b.nextOpen !== null) out.push(one("open", "Ver más tareas abiertas"));
	if (b.nextDone !== null) out.push(one("done", "Ver terminadas anteriores"));
	return out;
}

// ── Kanban ──────────────────────────────────────────────────────────────────

function kanban(b: Board): HTMLElement[] {
	const all = byStatus(b);
	const counts = COLUMNS.map((s) => countText(b, s, all[s].length));
	const head = row("cols", counts, () => {
		const cols = el("div", "tb-cols");
		COLUMNS.forEach((s, i) => {
			const h = el("div", "tb-col-h", STATUS[s]);
			h.append(" ", el("span", "tb-n", counts[i]));
			cols.append(h);
		});
		return cols;
	});
	return [head, ...lanes(b).map((l) => lane(l, b)), ...more(b)];
}

function lane(l: Lane, b: Board): HTMLElement {
	const key = l.goalId === null ? "loose" : String(l.goalId);
	const box = holder(`lane:${key}`, () =>
		el("section", `tb-lane${l.goalId === null ? " is-loose" : ""}`),
	);
	box.setAttribute(
		"aria-label",
		l.goalId === null ? "Tareas sin objetivo" : `Objetivo ${l.goal?.title ?? `#${l.goalId}`}`,
	);
	const grid = holder(`grid:${key}`, () => el("div", "tb-grid"));
	syncChildren(
		grid,
		COLUMNS.map((s) => {
			const stack = holder(`stack:${key}:${s}`, () => {
				const d = el("div", "tb-stack");
				d.setAttribute("role", "group");
				d.setAttribute("aria-label", STATUS[s]);
				return d;
			});
			const mine = l.tasks.filter((t) => t.status === s);
			syncChildren(
				stack,
				mine.length
					? mine.map((t) => card(t, b, false))
					: [
							holder(`none:${key}:${s}`, () => {
								const n = el("div", "tb-none", "—");
								n.setAttribute("aria-hidden", "true");
								return n;
							}),
						],
			);
			return stack;
		}),
	);
	syncChildren(box, [laneHead(l, b, key), grid]);
	return box;
}

function laneHead(l: Lane, b: Board, key: string): HTMLElement {
	if (l.goalId === null)
		return holder("lane-h:loose", () => {
			const h = el("div", "tb-lane-h");
			h.append(el("h3", "tb-goal-title", "Sin objetivo"), el("span", "tb-meta", "tareas sueltas"));
			return h;
		});
	const id = l.goalId;
	const g = l.goal;
	const far = progress(b, l.tasks);
	const signals = g ? signalsOf(g, b) : null;
	return row(`lane-h:${key}`, [g && face(g), far.text, signals], () => {
		const h = el("div", "tb-lane-h");
		h.append(goalTitle(id, g));
		const meta = el("span", "tb-meta");
		const add = (...n: Array<Node | string>) => {
			metaPart(meta, ...n);
		};
		if (g) {
			add(STATUS[g.status]);
			if (g.coordinator) add("coordina ", who(g.coordinator));
		}
		add(far.text);
		const budget = g ? budgetText(g.budget) : null;
		if (budget) add(el("span", budget.spent ? "tb-alert" : "", budget.text));
		h.append(meta);
		if (signals) {
			const box = signalsEl(signals);
			if (box) h.append(box);
		}
		return h;
	});
}

function goalTitle(id: number, g: AcpTask | null): HTMLElement {
	const h = el("h3", "tb-goal-title");
	const mark = el("span", "tb-goal-mark", "◆");
	mark.setAttribute("aria-hidden", "true");
	h.append(mark, " ", el("span", "tb-goal-name", g?.title ?? "Objetivo"), " ", idEl(id));
	return h;
}

// ── List ────────────────────────────────────────────────────────────────────

function list(b: Board): HTMLElement[] {
	const all = byStatus(b);
	const ids = goalIds(b);
	const stripes = lanes(b).filter((l) => l.goalId !== null);
	const open = stripes.filter((l) => !l.finished);
	const finished = stripes.filter((l) => l.finished && l.goal);
	const out: HTMLElement[] = [];
	if (open.length)
		out.push(
			groupHead("goals", "Objetivos", b.nextOpen !== null ? `${open.length}+` : `${open.length}`),
			group(
				"goals",
				"Objetivos",
				open.map((l) => goalRow(l, b)),
			),
		);
	for (const s of GROUPS) {
		const goals = s === "done" ? finished.map((l) => goalRow(l, b)) : [];
		const cards = all[s].map((t) => card(t, b, ids.size > 0));
		out.push(
			groupHead(s, STATUS[s], countText(b, s, all[s].length)),
			group(
				s,
				STATUS[s],
				goals.length + cards.length
					? [...goals, ...cards]
					: [holder(`none:${s}`, () => el("p", "tb-none", NOTHING[s]))],
			),
		);
	}
	return [...out, ...more(b)];
}

function groupHead(key: string, title: string, count: string): HTMLElement {
	return row(`gh:${key}`, count, () => {
		const h = el("h3", "tb-group-h", title);
		h.append(" ", el("span", "tb-n", count));
		return h;
	});
}

function group(key: string, title: string, items: HTMLElement[]): HTMLElement {
	const g = holder(`group:${key}`, () => {
		const d = el("div", "tb-group");
		d.setAttribute("role", "group");
		d.setAttribute("aria-label", title);
		return d;
	});
	syncChildren(g, items);
	return g;
}

function goalRow(l: Lane, b: Board): HTMLElement {
	const id = l.goalId as number;
	const g = l.goal;
	const far = progress(b, l.tasks);
	const signals = g ? signalsOf(g, b) : null;
	return row(`goal:${id}`, [g && face(g), far, signals], () => {
		const box = el("article", "tb-goal-row");
		box.append(goalTitle(id, g));
		// A bar only for a whole count (a page of the done ones may be missing).
		if (far.total) {
			const bar = el("span", "tb-progress");
			bar.setAttribute("aria-hidden", "true");
			const fill = el("i");
			fill.style.width = `${(far.done / far.total) * 100}%`;
			bar.append(fill);
			box.append(bar);
		}
		const line = el("span", "tb-meta");
		const said = [g ? STATUS[g.status] : "", far.text].filter(Boolean).join(" · ");
		metaPart(line, said);
		if (g?.coordinator) metaPart(line, "coordina ", who(g.coordinator));
		const budget = g ? budgetText(g.budget) : null;
		if (budget?.spent) metaPart(line, el("span", "tb-alert", budget.text));
		box.append(line);
		if (signals) {
			const s = signalsEl(signals);
			if (s) box.append(s);
		}
		return box;
	});
}

// ── A card ──────────────────────────────────────────────────────────────────

/** What a task's face shows of its declared part (a render's signature). */
function face(t: AcpTask): unknown[] {
	return [t.title, t.status, t.assignee, t.priority, t.coordinator, t.budget];
}

interface Signals {
	flags: Flag[];
	lines: ActivityLine[];
	approve: boolean;
}

function signalsOf(t: AcpTask, b: Board): Signals {
	return {
		flags: flags(t, b),
		lines: activityLines(t, b, { titleOf: topicTitle, now: Date.now() }),
		approve: awaitsOwner(t),
	};
}

function card(t: AcpTask, b: Board, withGoal: boolean): HTMLElement {
	const signals = signalsOf(t, b);
	const goal = t.parentId === null ? null : (b.tasks.get(t.parentId)?.title ?? `#${t.parentId}`);
	const links = (t.links ?? []).filter((l) => l.kind === "work" || l.kind === "pr");
	const sig = [face(t), goal, links.map((l) => [l.kind, l.ref]), signals, t.blockedReason !== null];
	return row(`card:${t.id}:${withGoal}`, sig, () => {
		const c = el("article", "tb-card");
		c.dataset.task = String(t.id);
		c.setAttribute("aria-label", `#${t.id} ${t.title}, ${STATUS[t.status]}`);
		if (t.blockedReason && t.status !== "done") c.classList.add("is-blocked");
		if (t.contradiction) c.classList.add("is-contra");
		c.append(el("h4", "tb-title", t.title));
		const meta = el("div", "tb-card-meta");
		meta.append(idEl(t.id));
		if (t.assignee) meta.append(who(t.assignee));
		if (t.priority !== "normal")
			meta.append(
				el("span", `tb-prio is-${t.priority}`, t.priority === "high" ? "↑ Alta" : "↓ Baja"),
			);
		for (const l of links) {
			const live = l.kind === "work" && t.activity?.some((a) => a.workId === l.ref);
			meta.append(
				el(
					"span",
					`tb-chip${live ? " is-live" : ""}`,
					l.kind === "work" ? `⎇ ${l.ref}` : prLabel(l.ref),
				),
			);
		}
		c.append(meta);
		if (withGoal) c.append(el("p", "tb-goal-line", goal === null ? "Sin objetivo" : `◆ ${goal}`));
		const s = signalsEl(signals);
		if (s) c.append(s);
		return c;
	});
}

/** A PR link is a number or an https URL. */
function prLabel(ref: string): string {
	if (/^\d+$/.test(ref)) return `PR #${ref}`;
	const n = /\/pull\/(\d+)/.exec(ref);
	return n ? `PR #${n[1]}` : "PR";
}

const FLAG_ICON: Record<Flag["kind"], IconName> = {
	block: "block",
	ext: "clock",
	dep: "dep",
	spent: "budget",
	contra: "warn",
};

/** The signals, or null with nothing to say. */
function signalsEl(s: Signals): HTMLElement | null {
	if (!s.flags.length && !s.lines.length && !s.approve) return null;
	const box = el("div", "tb-signals");
	for (const f of s.flags) {
		const line = el("p", `tb-flag is-${f.kind}`);
		line.append(icon(FLAG_ICON[f.kind]), el("span", undefined, f.text));
		box.append(line);
	}
	for (const l of s.lines) box.append(activityEl(l));
	if (s.approve) box.append(el("p", "tb-flag is-approve", "Espera tu aprobación"));
	return box;
}

/**
 * A line of «Ahora»: a dot and words, never a pill or a column. An
 * interruption leads to its review, a question to Pendientes.
 */
function activityEl(l: ActivityLine): HTMLElement {
	const line = el("div", `tb-act is-${l.kind}`);
	const dot = el("span", "tb-dot");
	dot.setAttribute("aria-hidden", "true");
	line.append(dot, el("span", "tb-act-text", l.text));
	const { messageId } = l.activity;
	if (l.kind === "uncertain") {
		const b = button("Revisar", "tb-cta", () => review(messageId ?? 0, b));
		b.setAttribute("aria-label", `Revisar: ${l.text}`);
		line.append(b);
	} else if (l.kind === "waitOwner") {
		const b = button("Responder", "tb-cta", () => openInbox(b));
		b.setAttribute("aria-label", `Responder: ${l.text}`);
		line.append(b);
	}
	return line;
}

/** The interruption's review, with the row Pendientes holds (else Pendientes itself). */
function review(messageId: number, opener: HTMLElement): void {
	const m = inboxNow()?.action.interrupted.find((x) => x.id === messageId);
	if (m)
		openReview(m, {
			where: m.conversation_id ? topicTitle(m.conversation_id) : null,
			report: inboxNow()?.reports.find((r) => r.recovery_of === m.id) ?? null,
		});
	else openInbox(opener);
}

function who(name: string): HTMLElement {
	const w = el("span", "tb-who");
	w.style.setProperty("--acp-hue", String(agentHue(name)));
	const a = el("span", "acp-avatar tb-face", name.slice(0, 1).toUpperCase());
	a.setAttribute("aria-hidden", "true");
	w.append(a, el("span", undefined, `@${name}`));
	return w;
}

function idEl(id: number): HTMLElement {
	return el("span", "tb-id", `#${id}`);
}

/** One more fact of a meta line; its separator wraps with it. */
function metaPart(line: HTMLElement, ...nodes: Array<Node | string>): void {
	const part = el("span", "tb-meta-part");
	if (line.childNodes.length) part.append(sep());
	part.append(...nodes);
	line.append(part);
}

function sep(): HTMLElement {
	const s = el("span", "tb-sep", " · ");
	s.setAttribute("aria-hidden", "true");
	return s;
}

// ── «Cómo se lee» ───────────────────────────────────────────────────────────

const SAMPLES: ReadonlyArray<[ActivityLine["kind"], string]> = [
	["running", "trabajando (una ejecución en curso)"],
	["queued", "en cola (el agente está ocupado)"],
	["uncertain", "ejecución interrumpida, sin revisar"],
	["waitOwner", "espera tu respuesta"],
	["work", "trabajo (worktree) activo"],
];

function openLegend(): void {
	const modal = el("div", "modal");
	modal.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const cardEl = el("div", "modal-card tb-legend");
	cardEl.setAttribute("role", "dialog");
	cardEl.setAttribute("aria-modal", "true");
	cardEl.setAttribute("aria-labelledby", "tb-legend-title");
	const head = el("div", "modal-header");
	const h2 = el("h2", undefined, "Cómo se lee el tablero");
	h2.id = "tb-legend-title";
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar");
	close.setAttribute("data-close-modal", "");
	head.append(h2, close);
	const say = (strong: string, rest: string) => {
		const p = el("p");
		p.append(el("strong", undefined, strong), rest);
		return p;
	};
	const samples = el("div", "tb-legend-lines");
	for (const [kind, text] of SAMPLES) {
		const line = el("div", `tb-act is-${kind}`);
		const dot = el("span", "tb-dot");
		dot.setAttribute("aria-hidden", "true");
		line.append(dot, el("span", "tb-act-text", text));
		samples.append(line);
	}
	const ok = button("Entendido", "btn primary", () => dialog.close());
	const foot = el("div", "tb-legend-foot");
	foot.append(ok);
	const body = el("div", "tb-legend-body");
	const declared: TaskStatus[] = [...COLUMNS];
	body.append(
		say(
			`${declared.map((s) => STATUS[s]).join(", ")} `,
			"es el estado declarado: lo que dijo el responsable, el coordinador o vos. Solo cambia con «Mover a…».",
		),
		say(
			"Las líneas con punto ",
			"son lo que pasa ahora, según los mensajes y los trabajos. Nunca mueven la tarea de lugar.",
		),
		samples,
		el(
			"p",
			"tb-legend-small",
			"Además: Terminado con trabajo activo (ámbar), bloqueada (borde rojo), espera algo externo, depende de otra tarea, presupuesto agotado.",
		),
		foot,
	);
	cardEl.append(head, body);
	modal.append(backdrop, cardEl);
	document.body.append(modal);
	const dialog = createDialog(modal, {
		initialFocus: () => ok,
		onClose: () => modal.remove(),
	});
	dialog.open(legendBtn);
}
