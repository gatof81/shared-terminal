// taskBoard.ts — a project's task board (4B, `#/projects/<pid>/tasks`): a
// Kanban with one stripe per goal where there is room for four columns
// (≥ 860 px), else the same tasks as a grouped list. The model — the board
// as read, the live frames, the words — is taskModel.ts.
//
// Its data — read once per page, then kept by /ws/acp — is taskStore.ts; a
// task's detail, over the board (a phone: a screen of its own), taskDetail.ts.

import type { AcpTask, TaskStatus } from "./api.js";
import { createDialog } from "./components/dialog.js";
import { projectName, projectState } from "./projectDirectory.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { skipLink } from "./skipLink.js";
import { configureActions, moveTask, openBudget, openTaskMenu } from "./taskActions.js";
import {
	detailEl,
	detailHeader,
	focusDetail,
	hideDetail,
	placeDetailHeader,
	repaintDetail,
	showDetail,
} from "./taskDetail.js";
import {
	type ActivityLine,
	type Board,
	boardSub,
	budgetText,
	byStatus,
	COLUMNS,
	countText,
	GROUPS,
	goalIds,
	type Lane,
	lanes,
	NOTHING,
	progress,
	STATUS,
	when,
} from "./taskModel.js";
import {
	idEl,
	kebab,
	keepFocus,
	metaPart,
	prLabel,
	signalsEl,
	signalsOf,
	taskLink,
	who,
} from "./taskParts.js";
import { loadMoreTasks, needTasks, onTasks, reloadTasks, tasksNow } from "./taskStore.js";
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
titles.append(titleEl, skipLink("board"), subEl);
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
/** Where the reader was, per project (leaving the page takes the DOM out). */
const places = new Map<string, number>();

onTasks(() => paint());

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
		builtFor = projectId;
	}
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

/** Closed: the focus goes to the card the detail was of. */
function focusCard(id: number): void {
	requestAnimationFrame(() =>
		scroller.querySelector<HTMLElement>(`.tb-open[data-task="${id}"]`)?.focus(),
	);
}

/** The card to mark for a moment: what the person just changed, where it is now. */
let flashDue: number | null = null;
configureActions({
	changed: () => {
		paint();
		repaintDetail();
	},
	flash: (id) => {
		flashDue = id;
		paint();
	},
	// What had the focus may have gone while a menu or dialog was over it.
	settled: (id) => {
		requestAnimationFrame(() => {
			if (pid === null || document.activeElement !== document.body) return;
			if (task !== null) focusDetail();
			else
				scroller
					.querySelector<HTMLElement>(`.tb-open[data-task="${id}"]`)
					?.focus({ preventScroll: true });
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

function approve(id: number): () => void {
	return () => {
		const cur = now(id);
		if (cur) void moveTask(cur, "done");
	};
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

new ResizeObserver(() => {
	const w = root.clientWidth;
	if (w > 0 && w >= WIDE_PX !== wide) {
		wide = w >= WIDE_PX;
		paint();
	}
}).observe(root);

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
	const { board, status, stale, readAt, errorText, loadingMore } = tasksNow();
	const gone = status === "gone" || projectState(p) === "gone";
	const b = gone ? null : board;
	const sub = [name, b ? boardSub(b) : ""].filter(Boolean).join(" · ");
	if (subEl.textContent !== sub) subEl.textContent = sub;
	legendBtn.hidden = !b;
	staleEl.hidden = !(stale && b);
	const said = `No se pudo actualizar. Mostrando lo cargado a las ${when(new Date(readAt).toISOString(), Date.now())}; los cambios en vivo están en pausa.`;
	if (stale && staleText.textContent !== said) staleText.textContent = said;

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
							empty(
								"none",
								"Todavía no hay tareas en este proyecto",
								"Las crean los agentes cuando un pedido tuyo necesita varios pasos o varias personas. Los pedidos simples se resuelven en la conversación, sin tareas.",
								button("Ir a las conversaciones", "btn sm", () =>
									navigateProject({ projectId: p }),
								),
							),
						]
					: wide
						? kanban(b, loadingMore)
						: list(b, loadingMore);
	scroller.classList.toggle("is-kanban", Boolean(b?.tasks.size) && wide);
	keepFocus(scroller, scroller, () => syncChildren(scroller, parts()));
	const marked =
		flashDue === null
			? null
			: scroller.querySelector<HTMLElement>(`.tb-card[data-task="${flashDue}"]`);
	if (marked) {
		flashDue = null;
		marked.classList.add("is-flash");
		setTimeout(() => marked.classList.remove("is-flash"), 1_800);
	}
	// A phone's detail is the screen: what it covers takes no focus.
	const covered = task !== null && !headerInPage;
	scroller.inert = covered;
	staleEl.inert = covered;
	syncChildren(root, [
		...(headerInPage ? [boardHeader] : []),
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

function kanban(b: Board, loadingMore: boolean): HTMLElement[] {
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
	return [head, ...lanes(b).map((l) => lane(l, b)), ...more(b, loadingMore)];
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
		h.dataset.row = `goal:${id}`;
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
		// The goal's actions as one group at the row's right: when the row
		// wraps (a spent budget, a larger text size) they move together.
		const acts = el("span", "tb-lane-acts");
		if (g && budget?.spent) {
			const raise = button("Ampliar", "btn sm", () => {
				const cur = now(id);
				if (cur) openBudget(cur, "goal");
			});
			raise.setAttribute("aria-label", `Ampliar el presupuesto de «${g.title}»`);
			raise.dataset.focus = "budget";
			acts.append(raise);
		}
		if (g) acts.append(menuOf(g));
		if (acts.childElementCount) h.append(acts);
		if (signals) {
			const box = signalsEl(signals, approve(id));
			if (box) h.append(box);
		}
		return h;
	});
}

function goalTitle(id: number, g: AcpTask | null): HTMLElement {
	const h = el("h3", "tb-goal-title");
	const mark = el("span", "tb-goal-mark", "◆");
	mark.setAttribute("aria-hidden", "true");
	h.append(mark, " ", taskLink(pid ?? "", id, g?.title ?? "Objetivo"), " ", idEl(id));
	return h;
}

// ── List ────────────────────────────────────────────────────────────────────

function list(b: Board, loadingMore: boolean): HTMLElement[] {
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
	const far = progress(b, l.tasks);
	const signals = g ? signalsOf(g, b) : null;
	return row(`goal:${id}`, [g && face(g), far, signals], () => {
		const box = el("article", "tb-goal-row");
		box.dataset.row = `goal:${id}`;
		const top = el("div", "tb-card-top");
		top.append(goalTitle(id, g));
		if (g) top.append(menuOf(g));
		box.append(top);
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
			const s = signalsEl(signals, approve(id));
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

function card(t: AcpTask, b: Board, withGoal: boolean): HTMLElement {
	const signals = signalsOf(t, b);
	const goal = t.parentId === null ? null : (b.tasks.get(t.parentId)?.title ?? `#${t.parentId}`);
	const links = (t.links ?? []).filter((l) => l.kind === "work" || l.kind === "pr");
	const sig = [
		face(t),
		goal,
		links.map((l) => [l.kind, l.ref]),
		signals,
		t.blockedReason !== null,
		t.id === task,
	];
	return row(`card:${t.id}:${withGoal}`, sig, () => {
		const c = el("article", "tb-card");
		c.dataset.task = String(t.id);
		c.dataset.row = String(t.id);
		c.setAttribute("aria-label", `#${t.id} ${t.title}, ${STATUS[t.status]}`);
		if (t.blockedReason && t.status !== "done") c.classList.add("is-blocked");
		if (t.contradiction) c.classList.add("is-contra");
		const title = el("h4", "tb-title");
		title.append(taskLink(t.projectId, t.id, t.title));
		const top = el("div", "tb-card-top");
		top.append(title, menuOf(t));
		c.append(top);
		c.classList.toggle("is-open", t.id === task);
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
		const s = signalsEl(signals, approve(t.id));
		if (s) c.append(s);
		return c;
	});
}

// ── «Cómo se lee» ───────────────────────────────────────────────────────────

const SAMPLES: ReadonlyArray<[ActivityLine["kind"], string]> = [
	["running", "trabajando (una ejecución en curso)"],
	["queued", "en cola (todavía no empezó)"],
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
