// taskBoard.ts — a project's task board (4B, `#/projects/<pid>/tasks`): a
// Kanban with one stripe per goal where there is room for four columns
// (≥ 860 px), else the same tasks as a grouped list. The model — the board
// as read, the live frames, the words — is taskModel.ts.
//
// Its data — read once per page, then kept by /ws/acp — is taskStore.ts; a
// task's detail, over the board (a phone: a screen of its own), taskDetail.ts.

import { openInbox } from "./acpInbox.js";
import { inboxNow, onInbox } from "./acpInboxStore.js";
import type { AcpTask } from "./api.js";
import { projectName, projectState } from "./projectDirectory.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { skipLink } from "./skipLink.js";
import { moveTask, openBudget, openTaskMenu } from "./taskActions.js";
import { boardView, closeBar, configureBar, filterOf, syncBar } from "./taskBar.js";
import {
	detailEl,
	detailHeader,
	focusDetail,
	hideDetail,
	placeDetailHeader,
	repaintDetail,
	showDetail,
} from "./taskDetail.js";
import { onHierFlash, openCreate } from "./taskHierActions.js";
import {
	type Board,
	boardSub,
	bugsLabel,
	byStatus,
	COLUMNS,
	countText,
	epicIds,
	GROUPS,
	type Lane,
	lanes,
	NOTHING,
	PRIORITY,
	progressText,
	STATUS,
	type TaskWord,
	TYPE,
	taskWord,
	type WaitItem,
	waitCount,
	waitingItems,
	when,
} from "./taskModel.js";
import {
	bugsEl,
	idEl,
	kebab,
	keepFocus,
	progressEl,
	review,
	taskLink,
	typeMark,
	waitsEl,
	who,
} from "./taskParts.js";
import { loadMoreTasks, needTasks, onTasks, reloadTasks, tasksNow } from "./taskStore.js";
import { cardFilter, isFiltered, rememberedIds } from "./taskTree.js";
import {
	allExpanded,
	reorderTree,
	resetTreeRows,
	revealInTree,
	toggleAllTree,
	treeParts,
} from "./taskTreeView.js";
import { configureActions } from "./taskWrite.js";
import { TEXT_SIZE_EVENT } from "./textSize.js";
import { button, el, syncChildren } from "./ui.js";
import { inboxWaits, interruptionDecides } from "./waitsModel.js";

/**
 * Room for the Kanban, in rem of the app's text size: three open columns and
 * Terminado's narrow one (#237) — 736 px at 100 %, and at «Grande» a 1280 px
 * window keeps its columns (the combination a presbyope uses). Under it, the
 * grouped list: narrower columns cut titles and push chips out of their card.
 */
const WIDE_REM = 46;
/** The Árbol's wide row: a title column beside ~28 rem of Estado, Responsable, Progreso and Señales. */
const TREE_WIDE_REM = 53.75;
function isWide(w: number, limit: number, was: boolean): boolean {
	const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	// A margin between the two ways (as in Métricas): a switch can add or drop
	// a classic scrollbar, which must not flip it back.
	return w / rem >= (was ? limit - 1 : limit);
}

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
titles.append(titleEl, skipLink("board"), subEl);
boardHeader.append(back, titles);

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
	button("Reintentar", "btn sm", () => void reloadTasks()),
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

/** The project on screen; null: the page is off screen. */
let pid: string | null = null;
/** The task whose detail is open. */
let task: number | null = null;
/** What the rows kept were built for. */
let builtFor: string | null = null;
let wide = true;
let treeWide = true;
/** Where the reader was, per project (leaving the page takes the DOM out). */
const places = new Map<string, number>();

onTasks(() => paint());
onHierFlash((id) => {
	const b = tasksNow().board;
	if (pid && b) {
		revealInTree(pid, b, id);
		revealInLanes(pid, b, id);
	}
	flashDue = id;
	// The new or moved row takes the focus in its place (§3.4, §5.1) — not while a detail is over it.
	focusDue = task === null ? id : null;
	paint();
});
configureBar({
	create: () => {
		if (pid) openCreate(pid, null);
	},
	changed: () => paint(),
	toggleAll: () => {
		const b = tasksNow().board;
		if (pid && b) toggleAllTree(pid, b);
		paint();
	},
});

// ── The page (projectsView.ts) ──────────────────────────────────────────────

/**
 * The board of `projectId`, with the detail of `taskId` over it. `opener`:
 * what opened the detail (the way back from it).
 */
export function boardPage(
	projectId: string,
	taskId: number | null,
	opener: "board" | "topic" | "other",
): HTMLElement {
	const returning = pid !== projectId;
	if (builtFor !== projectId) {
		rows.clear();
		resetTreeRows();
		builtFor = projectId;
	}
	// Shown again: the tree's epics take their order anew (a frame never reorders them).
	if (returning) reorderTree(projectId);
	pid = projectId;
	back.href = projectRouteHash({ projectId });
	needTasks(projectId);
	if (returning) {
		// The reader's place, once the page is laid out.
		const y = places.get(projectId);
		if (y) requestAnimationFrame(() => (scroller.scrollTop = y));
	}
	const was = task;
	task = taskId;
	// First: the detail takes the focus once it is in the page.
	paint();
	if (taskId !== null) showDetail(projectId, taskId, opener);
	else if (was !== null) {
		hideDetail();
		focusCard(was);
	}
	return root;
}

/** Off screen (what was read stays for a quick return). */
export function suspendBoard(): void {
	if (pid === null) return;
	places.set(pid, scroller.scrollTop);
	closeBar();
	pid = null;
	task = null;
	hideDetail();
}

export function resetBoard(): void {
	suspendBoard();
	builtFor = null;
	places.clear();
	rows.clear();
}

/** The header of what is on screen: the board's, or (a phone) the detail's. */
export function boardHeaderEl(): HTMLElement {
	return task === null ? boardHeader : detailHeader;
}

/** A card's (or a goal's) link — not the same task's in «Te esperan», which comes first. */
const cardLink = (id: number) =>
	`:is(.tb-card, .tb-lane-h, .tb-goal-row) .tb-open[data-task="${id}"]`;

/** Closed: the focus goes to the card the detail was of. */
function focusCard(id: number): void {
	requestAnimationFrame(() => scroller.querySelector<HTMLElement>(cardLink(id))?.focus());
}

/** The card to mark for a moment: what the person just changed, where it is now. */
let flashDue: number | null = null;
/** The row to focus once it is painted (made or moved by the person). */
let focusDue: number | null = null;
configureActions({
	changed: () => {
		paint();
		repaintDetail();
	},
	flash: (id) => {
		const b = tasksNow().board;
		if (pid && b) revealInLanes(pid, b, id);
		flashDue = id;
		paint();
	},
	// What had the focus may have gone while a menu or dialog was over it.
	settled: (id) => {
		requestAnimationFrame(() => {
			if (pid === null || document.activeElement !== document.body) return;
			if (task !== null) focusDetail();
			else scroller.querySelector<HTMLElement>(cardLink(id))?.focus({ preventScroll: true });
		});
	},
});

/** The task as the board has it now (a card's handlers outlive many renders). */
function now(id: number): AcpTask | null {
	return tasksNow().board?.tasks.get(id) ?? null;
}

/** The ⋯ of a card or a goal. */
function menuOf(t: AcpTask): HTMLButtonElement {
	return kebab(`Acciones de #${t.id} ${t.title}`, (opener) => {
		const cur = now(t.id);
		if (cur) openTaskMenu(cur, opener);
	});
}

/** Where the header row goes: on top of the page (wide) or in the app's header (a phone). */
let headerInPage = true;
export function placeBoardHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && boardHeader.parentElement === root) boardHeader.remove();
	placeDetailHeader(inPage);
	paint();
}

/** The project list changed (a rename, an archive elsewhere). */
export function repaintBoard(): void {
	paint();
}

function checkWide(): void {
	const w = root.clientWidth;
	if (w <= 0) return;
	const k = isWide(w, WIDE_REM, wide);
	const t = isWide(w, TREE_WIDE_REM, treeWide);
	if (k !== wide || t !== treeWide) {
		wide = k;
		treeWide = t;
		paint();
	}
}
new ResizeObserver(checkWide).observe(root);
window.addEventListener(TEXT_SIZE_EVENT, checkWide);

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

// «Te esperan» counts the project's decisions from Pendientes' copy.
onInbox(() => paint());

function render(p: string): void {
	const name = projectName(p) ?? "";
	const { board, status, stale, readAt, errorText, loadingMore } = tasksNow();
	const gone = status === "gone" || projectState(p) === "gone";
	const b = gone ? null : board;
	const sub = [name, b ? boardSub(b) : ""].filter(Boolean).join(" · ");
	if (subEl.textContent !== sub) subEl.textContent = sub;
	staleEl.hidden = !(stale && b);
	const said = `No se pudo actualizar. Mostrando lo cargado a las ${when(new Date(readAt).toISOString(), Date.now())}; los cambios en vivo están en pausa.`;
	if (stale && staleText.textContent !== said) staleText.textContent = said;

	const f = filterOf(p);
	let counts = { shown: 0, total: 0 };
	const tree = () => {
		const r = treeParts(p, b as Board, f, {
			paint,
			menuOf,
			wordEl,
			open: task,
			wide: treeWide,
		});
		counts = { shown: r.view.shown, total: r.view.total };
		return [...waitStrip(b as Board), ...r.parts, ...more(b as Board, loadingMore)];
	};
	const columns = (bb: Board) => {
		const keep = cardFilter(bb, f);
		const all = [...bb.tasks.values()].filter((t) => t.archivedAt === null);
		counts = { shown: all.filter(keep).length, total: all.length };
		return wide ? kanban(bb, loadingMore) : list(bb, loadingMore);
	};
	const parts = () =>
		gone
			? [empty("gone", "Proyecto no encontrado", "No existe o fue archivado.")]
			: !b
				? status === "error"
					? [
							empty(
								`error:${errorText}`,
								"No se pudo cargar el tablero",
								`${errorText} Las conversaciones siguen funcionando.`,
								button("Reintentar", "btn sm primary", () => void reloadTasks()),
							),
						]
					: [row("loading", 0, () => el("p", "tb-note", "Cargando…"))]
				: b.tasks.size === 0
					? [
							// The project's decisions with no task still say they wait (I-15).
							...waitStrip(b),
							empty(
								"none",
								"Todavía no hay tareas en este proyecto",
								"Las crean los agentes cuando un pedido tuyo necesita varios pasos o varias personas. Los pedidos simples se resuelven en la conversación, sin tareas.",
								button("Ir a las conversaciones", "btn sm", () =>
									navigateProject({ projectId: p }),
								),
							),
						]
					: boardView() === "tree"
						? tree()
						: columns(b);
	scroller.classList.toggle(
		"is-kanban",
		Boolean(b?.tasks.size) && wide && boardView() === "columns",
	);
	// The narrow forms (a phone's, or a desktop at 125 % under 860 px) hang on the same
	// measure as the layout, never on the viewport's media query (#1028 review).
	scroller.classList.toggle("is-narrow", boardView() === "tree" ? !treeWide : !wide);
	keepWaitFocus(() => keepFocus(scroller, scroller, () => syncChildren(scroller, parts())));
	if (shelfFocus !== null) {
		const key = String(shelfFocus);
		shelfFocus = null;
		scroller.querySelector<HTMLElement>(`[data-shelf="${CSS.escape(key)}"] .tb-open`)?.focus();
	}
	const marked =
		flashDue === null
			? null
			: scroller.querySelector<HTMLElement>(`:is(.tb-card, .tb-trow)[data-task="${flashDue}"]`);
	if (marked) {
		flashDue = null;
		if (focusDue !== null && marked.dataset.task === String(focusDue)) {
			focusDue = null;
			marked.querySelector<HTMLElement>('[data-focus="open"]')?.focus();
		}
		marked.classList.add("is-flash");
		setTimeout(() => marked.classList.remove("is-flash"), 1_800);
	}
	// A phone's detail is the screen: what it covers takes no focus.
	const covered = task !== null && !headerInPage;
	scroller.inert = covered;
	staleEl.inert = covered;
	const bar = syncBar(
		p,
		gone || !b?.tasks.size ? null : b,
		counts,
		Boolean(b && boardView() === "tree" && allExpanded(p, b)),
	);
	bar.hidden = gone || !b?.tasks.size;
	bar.inert = covered;
	syncChildren(root, [
		...(headerInPage ? [boardHeader] : []),
		bar,
		staleEl,
		scroller,
		...(task !== null && !gone ? [detailEl] : []),
	]);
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
function more(b: Board, loadingMore: boolean): HTMLElement[] {
	const out: HTMLElement[] = [];
	const one = (which: "open" | "done", label: string) =>
		row(`more:${which}`, loadingMore, () => {
			const box = el("div", "tb-more");
			const btn = button(
				loadingMore ? "Cargando…" : label,
				"tb-link",
				() => void loadMoreTasks(which),
			);
			btn.disabled = loadingMore;
			box.append(btn);
			return box;
		});
	if (b.nextOpen !== null) out.push(one("open", "Ver más tareas abiertas"));
	if (b.nextDone !== null) out.push(one("done", "Ver terminadas anteriores"));
	return out;
}

// ── Kanban ──────────────────────────────────────────────────────────────────

/** The filter's cards (§4): the epics' stripes keep only what matches; an empty one hides. */
function filtered(b: Board): { all: ReturnType<typeof byStatus>; stripes: Lane[] } {
	const f = filterOf(pid ?? "");
	const keep = cardFilter(b, f);
	const on = isFiltered(f);
	const all = byStatus(b);
	for (const s of COLUMNS) all[s] = all[s].filter((t) => t.archivedAt === null && keep(t));
	const showDone = f.statuses.has("done");
	const stripes = lanes(b)
		.filter((l) => !l.goal?.archivedAt)
		// A finished epic has no stripe unless the filter asks for what is done (§4).
		.filter((l) => !l.finished || showDone)
		.map((l) => ({ ...l, tasks: l.tasks.filter(keep) }))
		.filter((l) => !on || l.tasks.length > 0 || (l.goal !== null && keep(l.goal)));
	return { all, stripes };
}

/**
 * What the person folded and unfolded in the Columns view, per project and
 * remembered (as the Árbol's, #237): the lanes and story groups folded, the
 * done stories unfolded (they start folded, #238), and the groups whose
 * Terminado shows its cards. A lane is by its epic's id, a group by its
 * story's; «Sin épica» is 0.
 */
interface LaneState {
	folded: Set<number>;
	opened: Set<number>;
	doneOpen: Set<number>;
}
const LANES_KEY = (p: string) => `st.board.${p}`;
const laneStates = new Map<string, LaneState>();
function laneState(p: string): LaneState {
	let st = laneStates.get(p);
	if (!st) {
		let saved: { folded?: unknown; opened?: unknown; doneOpen?: unknown } = {};
		try {
			saved = JSON.parse(localStorage.getItem(LANES_KEY(p)) ?? "{}") ?? {};
		} catch {}
		const ids = (x: unknown) => rememberedIds(JSON.stringify(Array.isArray(x) ? x : []), null);
		st = { folded: ids(saved.folded), opened: ids(saved.opened), doneOpen: ids(saved.doneOpen) };
		laneStates.set(p, st);
	}
	return st;
}
/** A Terminado the person just unfolded: the focus goes to its first card. */
let shelfFocus: number | null = null;

function flipLane(p: string, which: keyof LaneState, id: number, byPerson = true): void {
	const st = laneState(p);
	const set = st[which];
	if (byPerson && which === "doneOpen" && !set.has(id)) shelfFocus = id;
	if (set.has(id)) set.delete(id);
	else set.add(id);
	try {
		localStorage.setItem(
			LANES_KEY(p),
			JSON.stringify({
				folded: [...st.folded].slice(-200),
				opened: [...st.opened].slice(-200),
				doneOpen: [...st.doneOpen].slice(-200),
			}),
		);
	} catch {}
	paint();
}

/** What the person just made or moved shows: its lane unfolds, and its Terminado if it is done. */
function revealInLanes(p: string, b: Board, id: number): void {
	const l = lanes(b).find((x) => x.goalId === id || x.tasks.some((t) => t.id === id));
	if (!l) return;
	const st = laneState(p);
	const lid = l.goalId ?? 0;
	if (st.folded.has(lid)) flipLane(p, "folded", lid);
	const t = b.tasks.get(id);
	const sid = t && l.goalId !== null ? storyOf(b, t, l.goalId) : null;
	const story = sid === null ? null : b.tasks.get(sid);
	if (story && storyFolded(st, story))
		flipLane(p, story.status === "done" ? "opened" : "folded", story.id);
	const gid = sid ?? lid;
	if (t?.status === "done" && !st.doneOpen.has(gid)) flipLane(p, "doneOpen", gid, false);
}

/** The story a task of an epic's lane is under (null: directly under the epic, or not read). */
function storyOf(b: Board, t: AcpTask, laneId: number): number | null {
	let at = t.parentId;
	while (at !== null && at !== laneId) {
		const x = b.tasks.get(at);
		if (!x) return null;
		if (x.type === "story") return x.id;
		at = x.parentId;
	}
	return null;
}

/** A story group is folded by the person; a done one starts folded, on one line. */
function storyFolded(st: LaneState, s: AcpTask): boolean {
	return s.status === "done" ? !st.opened.has(s.id) : st.folded.has(s.id);
}

/**
 * An epic's lane by story (#238): what is directly under the epic first, then
 * each story with what is under it. A story is the group's head, not a card.
 */
function storyGroups(l: Lane, b: Board): { story: AcpTask | null; tasks: AcpTask[] }[] {
	const direct: AcpTask[] = [];
	const groups = new Map<number, AcpTask[]>();
	const at = (sid: number) => {
		let g = groups.get(sid);
		if (!g) {
			g = [];
			groups.set(sid, g);
		}
		return g;
	};
	for (const t of l.tasks) {
		if (t.type === "story" && t.parentId === l.goalId) {
			at(t.id);
			continue;
		}
		const sid = l.goalId === null ? null : storyOf(b, t, l.goalId);
		if (sid === null) direct.push(t);
		else at(sid).push(t);
	}
	const out: { story: AcpTask | null; tasks: AcpTask[] }[] = [{ story: null, tasks: direct }];
	for (const [sid, tasks] of groups) {
		const story = b.tasks.get(sid);
		if (story) out.push({ story, tasks });
		else direct.push(...tasks);
	}
	return out;
}

function kanban(b: Board, loadingMore: boolean): HTMLElement[] {
	const { all, stripes } = filtered(b);
	// What is a card: a story under an epic is its group's head, not counted (#238).
	const epics = epicIds(b);
	const cards = (s: (typeof COLUMNS)[number]) =>
		all[s].filter((t) => !(t.type === "story" && t.parentId !== null && epics.has(t.parentId)))
			.length;
	const counts = COLUMNS.map((s) => countText(b, s, cards(s)));
	const head = row("cols", counts, () => {
		const cols = el("div", "tb-cols");
		COLUMNS.forEach((s, i) => {
			const h = el("div", "tb-col-h", STATUS[s]);
			h.append(" ", el("span", "tb-n", counts[i]));
			cols.append(h);
		});
		return cols;
	});
	return [...waitStrip(b), head, ...stripes.map((l) => lane(l, b)), ...more(b, loadingMore)];
}

function lane(l: Lane, b: Board): HTMLElement {
	const key = l.goalId === null ? "loose" : String(l.goalId);
	const id = l.goalId ?? 0;
	const p = pid ?? "";
	const st = laneState(p);
	const f = filterOf(p);
	// A filter shows what matched: nothing of it stays behind a fold.
	const folded = st.folded.has(id) && !isFiltered(f);
	const box = holder(`lane:${key}`, () =>
		el("section", `tb-lane${l.goalId === null ? " is-loose" : ""}`),
	);
	box.setAttribute(
		"aria-label",
		l.goalId === null ? "Sin épica" : `Épica ${l.goal?.title ?? `#${l.goalId}`}`,
	);
	const head = laneHead(l, b, key, folded);
	if (folded) {
		syncChildren(box, [head]);
		return box;
	}
	const filtering = isFiltered(f);
	const parts: HTMLElement[] = [head];
	// «Sin épica» keeps its flat columns: its roots are of any type.
	const groups = l.goalId === null ? [{ story: null, tasks: l.tasks }] : storyGroups(l, b);
	for (const g of groups) {
		if (!g.story) {
			if (g.tasks.length || groups.length === 1)
				parts.push(
					...columns(
						key,
						id,
						g.tasks,
						b,
						[id],
						l.goal?.title ?? "Sin épica",
						f.statuses.has("done"),
					),
				);
			continue;
		}
		const s = g.story;
		const sKey = `${key}:${s.id}`;
		const sFolded = !filtering && storyFolded(st, s);
		const sub = holder(`sub:${sKey}`, () => el("section", "tb-sub"));
		sub.setAttribute("aria-label", `Historia ${s.title}`);
		const sHead = storyHead(s, b, sFolded);
		syncChildren(
			sub,
			sFolded
				? [sHead]
				: [sHead, ...columns(sKey, s.id, g.tasks, b, [id, s.id], s.title, f.statuses.has("done"))],
		);
		parts.push(sub);
	}
	syncChildren(box, parts);
	return box;
}

/**
 * A group's four columns (a lane, or a story in it), Terminado folded to its
 * count (#237) and, unfolded, its cards under them. `here`: the lane's and
 * the group's ids — a card says its parent only when it is neither (#238).
 */
function columns(
	key: string,
	id: number,
	tasks: AcpTask[],
	b: Board,
	here: number[],
	title: string,
	showDone: boolean,
): HTMLElement[] {
	const st = laneState(pid ?? "");
	const done = tasks.filter((t) => t.status === "done");
	const doneOpen = done.length > 0 && (st.doneOpen.has(id) || showDone);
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
			const mine = tasks.filter((t) => t.status === s);
			syncChildren(
				stack,
				!mine.length
					? [
							holder(`none:${key}:${s}`, () => {
								const n = el("div", "tb-none", "—");
								n.setAttribute("aria-hidden", "true");
								return n;
							}),
						]
					: s === "done"
						? [doneToggle(key, id, mine, b, doneOpen)]
						: mine.map((t) => card(t, b, here)),
			);
			return stack;
		}),
	);
	if (!doneOpen) return [grid];
	const shelf = holder(`done:${key}`, () => {
		const d = el("div", "tb-done-shelf");
		d.dataset.shelf = String(id);
		d.setAttribute("role", "group");
		d.setAttribute("aria-label", `${STATUS.done}: ${title}`);
		return d;
	});
	// Its own head the whole width: under the columns, the cards would pass for Por hacer's.
	const head = row(`done-h:${key}`, [done.length, title], () => {
		const h = el("div", "tb-done-h");
		h.append(el("span", "tb-done-title", `Terminadas · ${done.length}`));
		const hide = button("Ocultar", "tb-link", () => flipLane(pid ?? "", "doneOpen", id));
		hide.setAttribute("aria-label", `Ocultar las terminadas de ${title}`);
		// Its counterpart, once hidden, is the group's toggle: the focus goes back there.
		hide.dataset.focus = `done:${key}`;
		h.append(hide);
		return h;
	});
	const cards = holder(`done-cards:${key}`, () => el("div", "tb-done-open"));
	syncChildren(
		cards,
		done.map((t) => card(t, b, here)),
	);
	syncChildren(shelf, [head, cards]);
	return [grid, shelf];
}

/**
 * A story's head in its epic's lane (#238): the whole width — chevron, mark,
 * the whole title, #id, its word, who has it, how far, ⋯.
 */
function storyHead(s: AcpTask, b: Board, folded: boolean): HTMLElement {
	const said = taskWord(s, b);
	return row(`story-h:${s.id}`, [face(s), s.progress, said, folded], () => {
		const h = el("div", "tb-lane-h tb-sub-h");
		h.dataset.row = `story:${s.id}`;
		const title = el("h4", "tb-sub-title");
		title.append(typeMark(s.type), taskLink(s.projectId, s.id, s.title), " ", idEl(s.id));
		const chev = laneChev(s.id, s.title, folded, () =>
			flipLane(pid ?? "", s.status === "done" ? "opened" : "folded", s.id),
		);
		const acts = el("span", "tb-lane-acts");
		acts.append(menuOf(s));
		h.append(chev, title, acts);
		const sub = [
			...(said ? [wordEl(said)] : []),
			...(s.assignee ? [who(s.assignee)] : []),
			...signals(s),
		];
		if (sub.length) h.append(laneSub(sub));
		return h;
	});
}

/**
 * Terminado in a lane: one button with its count (#237) — what is done is a
 * quarter of the cards and one of four columns in every lane. Unfolded, its
 * cards go under the lane's columns, at their width. The count is of what is
 * read: with pages of done tasks not read yet it says «cargadas», and «Ver
 * terminadas anteriores» stays at the foot.
 */
function doneToggle(
	key: string,
	id: number,
	done: AcpTask[],
	b: Board,
	open: boolean,
): HTMLElement {
	const n = done.length;
	const partial = b.nextDone !== null;
	// A done card that still asks for attention («terminada con actividad») is
	// not folded away in silence: its word goes on the button. A quiet one («no
	// se hace») stays with its card.
	const words = done
		.map((t) => taskWord(t, b))
		.filter((w): w is TaskWord => w !== null && (w.tone === "err" || w.tone === "warn"));
	const w = words[0];
	const said = w && (words.length === 1 ? w.text : `${words.length} con actividad`);
	return row(`done-btn:${key}`, [n, partial, open, said, w?.tone], () => {
		const label = `${n} ${n === 1 ? "terminada" : "terminadas"}${partial ? (n === 1 ? " cargada" : " cargadas") : ""}`;
		const btn = button(`${label} ${open ? "‹" : "›"}`, "tb-done-btn", () =>
			flipLane(pid ?? "", "doneOpen", id),
		);
		if (w && said) btn.append(el("span", `chip bare tone-${w.tone} tb-word`, said));
		btn.setAttribute("aria-expanded", String(open));
		btn.setAttribute(
			"aria-label",
			`${open ? "Ocultar" : "Mostrar"} ${label}${said ? `, ${said}` : ""}`,
		);
		btn.dataset.focus = `done:${key}`;
		return btn;
	});
}

/** A lane's chevron (44 px, as the Árbol's): folded, the lane keeps only its head. */
function laneChev(
	id: number,
	title: string,
	folded: boolean,
	flip = () => flipLane(pid ?? "", "folded", id),
): HTMLElement {
	const chev = button(folded ? "▸" : "▾", "tb-chev", flip);
	chev.setAttribute("aria-expanded", String(!folded));
	chev.setAttribute("aria-label", `${folded ? "Expandir" : "Contraer"} ${title}`);
	chev.dataset.focus = "chev";
	return chev;
}

function laneHead(l: Lane, b: Board, key: string, folded: boolean): HTMLElement {
	if (l.goalId === null)
		return row("lane-h:loose", folded, () => {
			const h = el("div", "tb-lane-h");
			h.dataset.row = "goal:loose";
			h.append(
				laneChev(0, "Sin épica", folded),
				el("h3", "tb-goal-title", "Sin épica"),
				laneSub([el("span", "tb-meta", "lo que no está dentro de una épica")]),
			);
			return h;
		});
	const id = l.goalId;
	const g = l.goal;
	const said = g ? taskWord(g, b) : null;
	return row(`lane-h:${key}`, [g && face(g), g?.progress, said, folded], () => {
		const h = el("div", "tb-lane-h");
		h.dataset.row = `goal:${id}`;
		h.append(laneChev(id, g?.title ?? `#${id}`, folded), goalTitle(id, g));
		if (g) {
			const acts = el("span", "tb-lane-acts");
			acts.append(menuOf(g));
			h.append(acts);
		}
		const sub = [...(said ? [wordEl(said)] : []), ...signals(g)];
		if (sub.length) h.append(laneSub(sub));
		return h;
	});
}

/**
 * A lane's or a story's head, as an Árbol row (#238 review): the chevron, the
 * title and its ⋯ on the first line; its word, who has it, how far and its
 * signals on a second one, from the title's column.
 */
function laneSub(items: HTMLElement[]): HTMLElement {
	const d = el("div", "tb-lane-sub");
	d.append(...items);
	return d;
}

/**
 * What an element with children adds (#1022 §1.3–1.5): its progress, its
 * open bugs and what under it waits for the person — from the backend's
 * `progress`, never counted from the pages read.
 */
function signals(t: AcpTask | null, bar = true): HTMLElement[] {
	const p = t?.progress;
	return [progressEl(p, false, bar), bugsEl(p?.openBugs), waitsEl(p?.awaitingOwner)].filter(
		(x): x is HTMLElement => x !== null,
	);
}

/** A task's one word (STA-15): a bare chip, never cut. */
function wordEl(w: TaskWord): HTMLElement {
	return el("span", `chip bare tone-${w.tone} tb-word`, w.text);
}

function goalTitle(id: number, g: AcpTask | null): HTMLElement {
	const h = el("h3", "tb-goal-title");
	h.append(typeMark("epic"), taskLink(pid ?? "", id, g?.title ?? "Épica"), " ", idEl(id));
	return h;
}

// ── List ────────────────────────────────────────────────────────────────────

function list(b: Board, loadingMore: boolean): HTMLElement[] {
	const { all, stripes: lanesShown } = filtered(b);
	const stripes = lanesShown.filter((l) => l.goalId !== null);
	const open = stripes.filter((l) => !l.finished);
	const finished = stripes.filter((l) => l.finished && l.goal);
	const out: HTMLElement[] = waitStrip(b);
	if (open.length)
		out.push(
			groupHead("goals", "Épicas", b.nextOpen !== null ? `${open.length}+` : `${open.length}`),
			group(
				"goals",
				"Épicas",
				open.map((l) => goalRow(l, b)),
			),
		);
	for (const s of GROUPS) {
		const goals = s === "done" ? finished.map((l) => goalRow(l, b)) : [];
		const cards = all[s].map((t) => card(t, b, []));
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
	return [...out, ...more(b, loadingMore)];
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
	const said = g ? taskWord(g, b) : null;
	return row(`goal:${id}`, [g && face(g), g?.progress, said], () => {
		const box = el("article", "tb-goal-row");
		box.dataset.row = `goal:${id}`;
		const top = el("div", "tb-card-top");
		top.append(goalTitle(id, g));
		if (g) top.append(menuOf(g));
		const line = el("div", "tb-card-line");
		line.append(...signals(g, false));
		if (said) line.append(wordEl(said));
		box.append(top, line);
		return box;
	});
}

// ── A card ──────────────────────────────────────────────────────────────────

/** What a task's face shows of its declared part (a render's signature). */
function face(t: AcpTask): unknown[] {
	return [t.title, t.status, t.assignee, t.priority, t.coordinator, t.budget];
}

/**
 * Two lines: the title with its type, and its word, who has it, «↑ Alta» and
 * the #id (DESIGN.md STA-15). When its parent is not what it is drawn under, a
 * line says where it is (#1022 §4; a task's bug in a story's group); with
 * children, its progress and bugs. `here`: the lane's epic and the story
 * group it is in (none on the phone's list: the parent line goes on every
 * card with one).
 */
function card(t: AcpTask, b: Board, here: number[]): HTMLElement {
	const said = taskWord(t, b);
	const parent =
		t.parentId !== null && !here.includes(t.parentId) ? (b.tasks.get(t.parentId) ?? null) : null;
	return row(
		`card:${t.id}`,
		[face(t), said, t.id === task, parent && [parent.id, parent.title, parent.type], t.progress],
		() => {
			const c = el("article", "tb-card");
			c.dataset.task = String(t.id);
			c.dataset.row = String(t.id);
			const label = [`${TYPE[t.type]} #${t.id} ${t.title}`, STATUS[t.status]];
			if (said) label.push(said.text);
			label.push(t.assignee ? `@${t.assignee}` : "sin responsable");
			if (t.priority === "high") label.push(`prioridad ${PRIORITY.high.toLowerCase()}`);
			const far = progressText(t.progress);
			if (far) label.push(far.label);
			if (t.progress?.openBugs) label.push(bugsLabel(t.progress.openBugs));
			if (parent) label.push(`dentro de ${TYPE[parent.type].toLowerCase()} ${parent.title}`);
			c.setAttribute("aria-label", label.join(", "));
			const title = el("h4", "tb-title");
			title.append(typeMark(t.type), taskLink(t.projectId, t.id, t.title));
			const top = el("div", "tb-card-top");
			top.append(title, menuOf(t));
			c.classList.toggle("is-open", t.id === task);
			c.append(top);
			if (parent) {
				const where = el("p", "tb-card-parent");
				// Cut on one line: the whole name is in its title and in the card's name.
				where.title = parent.title;
				where.append(typeMark(parent.type), el("span", undefined, parent.title));
				c.append(where);
			}
			const line = el("div", "tb-card-line");
			if (said) line.append(wordEl(said));
			line.append(t.assignee ? who(t.assignee) : el("span", "tb-nobody", "sin responsable"));
			if (t.priority === "high") line.append(el("span", "tb-prio", "↑ Alta"));
			line.append(...signals(t, false), idEl(t.id));
			c.append(line);
			return c;
		},
	);
}

// ── «Te esperan» ────────────────────────────────────────────────────────────

/**
 * Rows shown folded: two. On a phone three took about half the screen and the
 * board started below the fold (Estudio II); on a desktop, a third of it (#236).
 */
const WAIT_SHOWN = 2;
/** Unfolded: kept while the tab is open, never stored. */
let waitOpen = false;

const waitTitle = el("h2", "tb-wait-title", "Te esperan");
waitTitle.id = "tb-wait-title";
const waitPill = el("span", "psig-pill psig-waits");
const waitList = el("ul", "tb-wait-list");
const waitMore = button("", "tb-link tb-wait-more", () => {
	waitOpen = !waitOpen;
	paint();
});
/** «Y 2 más fuera del tablero · Abrir Pendientes ›»: the project's decisions with no task (I-15). */
const waitOutText = el("span", "tb-wait-out-text");
const waitOutOpen = button("Abrir Pendientes ›", "tb-link", () => openInbox(waitOutOpen));
const waitOut = el("p", "tb-wait-out");
waitOut.append(waitOutText, " · ", waitOutOpen);
const waitBox = (() => {
	const box = el("section", "tb-wait");
	box.setAttribute("aria-labelledby", waitTitle.id);
	const head = el("div", "tb-wait-head");
	head.append(waitTitle, waitPill);
	box.append(head, waitList, waitMore, waitOut);
	return box;
})();

/**
 * What waits for the person, over the columns or the list; nothing when
 * nothing does (STA-11). The rows are the board's; the number is the
 * project's decisions, the same as its pill (waitsModel, I-15), and what of
 * them has no task is said at the end.
 */
function waitStrip(b: Board): HTMLElement[] {
	const items = waitingItems(b);
	const box = inboxNow();
	const onBoard = items.filter(
		(w) =>
			w.kind !== "interrupted" ||
			w.activity?.messageId === undefined ||
			interruptionDecides(box, w.activity.messageId),
	).length;
	const total = Math.max(pid ? inboxWaits(box, pid).decisions : 0, onBoard);
	// Only once the board is read whole: before, «more» could be a page away.
	const outside = b.nextOpen === null ? total - onBoard : 0;
	if (!items.length && outside <= 0) return [];
	const n = waitCount(b, total);
	if (waitPill.textContent !== n) waitPill.textContent = n;
	waitPill.setAttribute("aria-label", `${n} ${total === 1 ? "te espera" : "te esperan"}`);
	const shown = WAIT_SHOWN;
	const extra = items.length - shown;
	syncChildren(
		waitList,
		(waitOpen || extra <= 0 ? items : items.slice(0, shown)).map((w) => waitRow(w, b)),
	);
	waitMore.hidden = extra <= 0;
	const said = waitOpen ? "Ver menos" : `Ver ${extra} más`;
	if (waitMore.textContent !== said) waitMore.textContent = said;
	waitMore.setAttribute("aria-expanded", String(waitOpen));
	waitOut.hidden = outside <= 0;
	const out = items.length ? `Y ${outside} más fuera del tablero` : `${outside} fuera del tablero`;
	if (waitOutText.textContent !== out) waitOutText.textContent = out;
	return [waitBox];
}

function waitKey(w: WaitItem): string {
	const a = w.activity;
	const id =
		w.kind === "question"
			? a?.questionId
			: w.kind === "interrupted"
				? a?.messageId
				: w.kind === "budget"
					? `${w.task.id}-${w.budget}`
					: w.task.id;
	return `wait:${w.kind}:${id}`;
}

const WAIT_ACTION: Record<WaitItem["kind"], string> = {
	question: "Responder",
	approval: "Aprobar",
	interrupted: "Revisar",
	budget: "Ampliar",
};

function waitRow(w: WaitItem, b: Board): HTMLElement {
	const t = w.task;
	const goal = epicIds(b).has(t.id);
	const key = waitKey(w);
	const limit = w.budget === "task" ? t.taskBudget?.limit : t.budget?.limit;
	return row(key, [t.title, t.assignee, goal, w.activity?.agent, limit], () => {
		const li = el("li", "tb-wait-row");
		li.dataset.row = key;
		const text = el("div", "tb-wait-text");
		const title = el("p", "tb-wait-task");
		title.append(typeMark(t.type), taskLink(t.projectId, t.id, t.title), " ", idEl(t.id));
		const sub = el("p", "tb-wait-sub");
		const agent = w.activity?.agent ?? "";
		if (w.kind === "question") sub.append(who(agent), " te hizo una pregunta");
		else if (w.kind === "interrupted") sub.append("la ejecución de ", who(agent), " se cortó");
		else if (w.kind === "approval")
			if (t.assignee) sub.append(who(t.assignee), " la dejó lista · nadie más la revisa");
			else sub.append("está en revisión · nadie más la revisa");
		else
			sub.append(
				`se gastaron los ${limit ?? ""} pedidos ${w.budget === "goal" ? (goal ? "de la épica" : "de la raíz") : "de la tarea"}`,
			);
		text.append(title, sub);
		const label = WAIT_ACTION[w.kind];
		const primary = w.kind === "question" || w.kind === "approval";
		const act = button(label, `btn sm${primary ? " primary" : ""}`, () => runWait(w, act));
		act.setAttribute("aria-label", `${label} «${t.title}»`);
		act.dataset.focus = "wait";
		li.append(text, act);
		return li;
	});
}

function runWait(w: WaitItem, opener: HTMLElement): void {
	const cur = now(w.task.id);
	if (w.kind === "question") openInbox(opener, { question: w.activity?.questionId });
	else if (w.kind === "interrupted") review(w.activity?.messageId ?? 0, opener);
	else if (cur && w.kind === "approval") void moveTask(cur, "done");
	else if (cur) openBudget(cur, w.budget ?? "task");
}

/**
 * A row of «Te esperan» that goes (approved, answered) hands the focus to
 * the row that took its place, else to the board's title — never the page.
 */
function keepWaitFocus(sync: () => void): void {
	const ae = document.activeElement;
	const li = ae instanceof HTMLElement ? ae.closest<HTMLElement>(".tb-wait-row") : null;
	if (!li || !waitList.contains(li)) {
		sync();
		return;
	}
	const at = [...waitList.children].indexOf(li);
	sync();
	if (document.activeElement === ae && waitList.contains(ae)) return;
	const same = waitList.querySelector<HTMLElement>(
		`[data-row="${CSS.escape(li.dataset.row ?? "")}"] [data-focus="wait"]`,
	);
	const rows = [...waitList.children] as HTMLElement[];
	const next =
		same ?? (rows[at] ?? rows[at - 1])?.querySelector<HTMLElement>('[data-focus="wait"]');
	(next && scroller.contains(next) ? next : titleEl).focus({ preventScroll: true });
}
