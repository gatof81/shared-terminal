// taskBar.ts — the board's bar (Etapa 5E, #1022 §2): the way to look at it
// (Columnas / Árbol, a preference of the device), the search and the filters
// (kept per project while the tab lives, never stored: a board that shows up
// filtered the next day without the person knowing would lie), their chips
// and «Mostrando N de M». Both views read the same filter.

import type { TaskStatus, TaskType } from "./api.js";
import { railAgents } from "./projectRail.js";
import { type Board, STATUS, TYPE } from "./taskModel.js";
import { typeMark } from "./taskParts.js";
import { loadMoreTasks } from "./taskStore.js";
import { filterCount, isFiltered, NO_FILTER, type TreeFilter } from "./taskTree.js";
import { button, el } from "./ui.js";

export type BoardView = "columns" | "tree";
const VIEW_KEY = "st.board.view";
const SEARCH_MS = 150;
const TYPES: readonly TaskType[] = ["epic", "story", "task", "bug"];
const STATUSES: readonly TaskStatus[] = ["todo", "doing", "review", "done"];

function readView(): BoardView {
	try {
		return localStorage.getItem(VIEW_KEY) === "tree" ? "tree" : "columns";
	} catch {
		return "columns";
	}
}
let view: BoardView = readView();
export const boardView = (): BoardView => view;

const filters = new Map<string, TreeFilter>();
export function filterOf(projectId: string): TreeFilter {
	return filters.get(projectId) ?? NO_FILTER;
}

export interface BarHooks {
	/** The view, the filter or «Expandir todo» changed: paint again. */
	changed: () => void;
	/** «Expandir todo» / «Contraer todo» (the tree view's). */
	toggleAll: () => void;
	/** «+ Nuevo»: an element with no parent (§5.1). */
	create: () => void;
}
let hooks: BarHooks = { changed: () => {}, toggleAll: () => {}, create: () => {} };
export function configureBar(h: BarHooks): void {
	hooks = h;
}

// ── Elements (built once; synced on each paint) ─────────────────────────────

export const barEl = el("div", "tb-bar-row");
const seg = el("div", "tb-seg tb-viewseg");
seg.setAttribute("role", "group");
seg.setAttribute("aria-label", "Vista");
const segCols = button("Columnas", "tb-viewbtn", () => setView("columns"));
const segTree = button("Árbol", "tb-viewbtn", () => setView("tree"));
seg.append(segCols, segTree);

const search = el("input", "input tb-search");
search.type = "search";
search.placeholder = "Buscar por título o #id";
search.setAttribute("aria-label", "Buscar por título o #id");
search.autocomplete = "off";
let searchTimer: ReturnType<typeof setTimeout> | null = null;
search.addEventListener("input", () => {
	if (searchTimer) clearTimeout(searchTimer);
	searchTimer = setTimeout(() => {
		searchTimer = null;
		if (pid) set({ query: search.value });
	}, SEARCH_MS);
});

const filtersBtn = button("Filtros", "btn sm tb-filters-btn", () => {
	panelOpen = !panelOpen;
	hooks.changed();
	if (panelOpen)
		requestAnimationFrame(() => panel.querySelector<HTMLElement>("select, input")?.focus());
});
filtersBtn.setAttribute("aria-controls", "tb-filters");
const allBtn = button("Expandir todo", "btn sm tb-all-btn", () => hooks.toggleAll());
// A phone's copy, at the head of «Filtros»: beside the view and «+ Nuevo» it
// took a third line at «Grande» (#239). CSS shows one or the other.
const allInPanel = button("Expandir todo", "btn sm tb-all-panel", () => hooks.toggleAll());
const newBtn = button("+ Nuevo", "btn sm tb-new-btn", () => hooks.create());

const controls = el("div", "tb-bar-controls");
controls.append(seg, search, filtersBtn, allBtn, newBtn);

const panel = el("div", "tb-filters");
panel.id = "tb-filters";
panel.setAttribute("role", "group");
panel.setAttribute("aria-label", "Filtros");
let panelOpen = false;
panel.addEventListener("keydown", (e) => {
	if (e.key !== "Escape") return;
	e.stopPropagation();
	panelOpen = false;
	hooks.changed();
	filtersBtn.focus();
});

const chips = el("div", "tb-chips");
const status = el("p", "tb-showing");
status.setAttribute("role", "status");

barEl.append(controls, panel, chips);

let pid: string | null = null;

function setView(v: BoardView): void {
	if (v === view) return;
	view = v;
	try {
		localStorage.setItem(VIEW_KEY, v);
	} catch {}
	hooks.changed();
}

function set(change: Partial<TreeFilter>): void {
	if (!pid) return;
	filters.set(pid, { ...filterOf(pid), ...change });
	hooks.changed();
}

function clearAll(): void {
	if (!pid) return;
	filters.delete(pid);
	search.value = "";
	hooks.changed();
}

const toggled = <T>(s: ReadonlySet<T>, v: T): Set<T> => {
	const n = new Set(s);
	if (n.has(v)) n.delete(v);
	else n.add(v);
	return n;
};

/** The «Dentro de» choices: the epics and their stories, as a tree (indented). */
function withinChoices(b: Board): Array<{ id: number; label: string }> {
	const all = [...b.tasks.values()];
	const out: Array<{ id: number; label: string }> = [];
	for (const e of all
		.filter((t) => t.type === "epic" && t.archivedAt === null)
		.sort((x, y) => x.id - y.id)) {
		out.push({ id: e.id, label: `${TYPE.epic}: ${e.title} #${e.id}` });
		for (const s of all
			.filter((t) => t.type === "story" && t.rootId === e.id)
			.sort((x, y) => x.id - y.id))
			out.push({ id: s.id, label: ` ${TYPE.story}: ${s.title} #${s.id}` });
	}
	for (const s of all
		.filter((t) => t.type === "story" && t.parentId === null)
		.sort((x, y) => x.id - y.id))
		out.push({ id: s.id, label: `${TYPE.story}: ${s.title} #${s.id}` });
	return out;
}

let panelSig = "";
function syncPanel(b: Board, f: TreeFilter): void {
	const agents = [
		...new Set([
			...railAgents().map((a) => a.name),
			...[...b.tasks.values()].map((t) => t.assignee).filter((x): x is string => x !== null),
		]),
	].sort();
	const within = withinChoices(b);
	const sig = JSON.stringify([
		within,
		agents,
		f.within,
		[...f.types],
		[...f.assignees],
		[...f.statuses],
		f.blockedOnly,
	]);
	if (sig === panelSig) return;
	// Rebuilt only when what it offers or holds changed: the focus goes back to its control.
	const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.fk;
	panelSig = sig;
	const sel = el("select", "input tb-within");
	sel.dataset.fk = "within";
	sel.setAttribute("aria-label", "Dentro de");
	sel.append(new Option("Todo el proyecto", ""));
	for (const w of within) sel.append(new Option(w.label, String(w.id), false, f.within === w.id));
	sel.addEventListener("change", () => set({ within: sel.value ? Number(sel.value) : null }));
	const box = (key: string, label: Node[], checked: boolean, on: () => void, role?: string) => {
		const l = el("label", "tb-check");
		const i = el("input");
		i.type = "checkbox";
		i.checked = checked;
		i.dataset.fk = key;
		if (role) i.setAttribute("role", role);
		i.addEventListener("change", on);
		l.append(i, ...label);
		return l;
	};
	const group = (title: string, ...items: HTMLElement[]) => {
		const fs = el("fieldset", "tb-fgroup");
		fs.append(el("legend", undefined, title), ...items);
		return fs;
	};
	const inside = el("div", "tb-fgroup");
	const lab = el("label", "tb-flabel", "Dentro de");
	inside.append(lab, sel);
	panel.replaceChildren(
		allInPanel,
		inside,
		group(
			"Tipo",
			...TYPES.map((t) =>
				box(`type:${t}`, [typeMark(t), document.createTextNode(TYPE[t])], f.types.has(t), () =>
					set({ types: toggled(filterOf(pid ?? "").types, t) }),
				),
			),
		),
		group(
			"Responsable",
			...agents.map((a) =>
				box(`who:${a}`, [document.createTextNode(`@${a}`)], f.assignees.has(a), () =>
					set({ assignees: toggled(filterOf(pid ?? "").assignees, a) }),
				),
			),
			box("who:", [document.createTextNode("Sin responsable")], f.assignees.has(""), () =>
				set({ assignees: toggled(filterOf(pid ?? "").assignees, "") }),
			),
		),
		group(
			"Estado",
			...STATUSES.map((s) =>
				box(`status:${s}`, [document.createTextNode(STATUS[s])], f.statuses.has(s), () =>
					set({ statuses: toggled(filterOf(pid ?? "").statuses, s) }),
				),
			),
		),
		box(
			"blocked",
			[document.createTextNode("Solo bloqueadas")],
			f.blockedOnly,
			() => set({ blockedOnly: !filterOf(pid ?? "").blockedOnly }),
			"switch",
		),
		button("Limpiar filtros", "tb-link", () => clearAll()),
	);
	if (focusKey) panel.querySelector<HTMLElement>(`[data-fk="${CSS.escape(focusKey)}"]`)?.focus();
}

/** One chip per filter, with its ×; «Mostrando N de M»; «Limpiar filtros». */
function syncChips(b: Board, f: TreeFilter, shown: number, total: number): void {
	const out: HTMLElement[] = [];
	const chip = (label: string, clear: Partial<TreeFilter>) => {
		const c = el("span", "chip tb-fchip");
		c.append(el("span", undefined, label));
		const x = button("×", "tb-fchip-x", () => set(clear));
		x.setAttribute("aria-label", `Quitar el filtro ${label}`);
		c.append(x);
		out.push(c);
	};
	if (f.within !== null) {
		const w = b.tasks.get(f.within);
		chip(`Dentro de: ${w ? w.title : `#${f.within}`}`, { within: null });
	}
	if (f.types.size) chip([...f.types].map((t) => TYPE[t]).join(", "), { types: new Set() });
	if (f.assignees.size)
		chip([...f.assignees].map((a) => (a ? `@${a}` : "Sin responsable")).join(", "), {
			assignees: new Set(),
		});
	if (f.statuses.size)
		chip([...f.statuses].map((s) => STATUS[s]).join(", "), { statuses: new Set() });
	if (f.blockedOnly) chip("Solo bloqueadas", { blockedOnly: false });
	// Filtering what is done while older pages are not read: say what was searched (#1028, @designer).
	const olderDone = f.statuses.has("done") && b.nextDone !== null;
	const doneRead = [...b.tasks.values()].filter((t) => t.status === "done").length;
	const said = !isFiltered(f)
		? ""
		: olderDone
			? `Mostrando ${shown} de las ${doneRead} terminadas más recientes`
			: `Mostrando ${shown} de ${total}`;
	if (status.textContent !== said) status.textContent = said;
	if (isFiltered(f)) {
		out.push(status);
		if (olderDone)
			out.push(button("Ver terminadas anteriores", "tb-link", () => void loadMoreTasks("done")));
		out.push(button("Limpiar filtros", "tb-link", () => clearAll()));
	}
	chips.replaceChildren(...out);
	chips.hidden = !out.length;
}

/**
 * The bar for project `projectId` on board `b` (null: not read yet): the
 * view's buttons, the search, «Filtros · N», «Expandir todo» (tree), the
 * open panel and the chips. `counts`: what the current view shows of all.
 */
export function syncBar(
	projectId: string,
	b: Board | null,
	counts: { shown: number; total: number },
	allOpen: boolean,
): HTMLElement {
	if (pid !== projectId) {
		pid = projectId;
		search.value = filterOf(projectId).query;
		panelOpen = false;
		panelSig = "";
	}
	const f = filterOf(projectId);
	segCols.setAttribute("aria-pressed", String(view === "columns"));
	segTree.setAttribute("aria-pressed", String(view === "tree"));
	const n = filterCount(f);
	const label = n ? `Filtros · ${n}` : "Filtros";
	if (filtersBtn.textContent !== label) filtersBtn.textContent = label;
	filtersBtn.setAttribute("aria-expanded", String(panelOpen));
	const all = allOpen ? "Contraer todo" : "Expandir todo";
	for (const x of [allBtn, allInPanel]) {
		x.hidden = view !== "tree";
		if (x.textContent !== all) x.textContent = all;
	}
	panel.hidden = !panelOpen || !b;
	if (panelOpen && b) syncPanel(b, f);
	if (b) syncChips(b, f, counts.shown, counts.total);
	else chips.hidden = true;
	return barEl;
}

/** Leaving the project: the panel closes (the filter stays for the tab). */
export function closeBar(): void {
	panelOpen = false;
}
