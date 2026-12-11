// taskTreeView.ts — the board's Árbol view, drawn (Etapa 5E, #1022 §3): a
// nested list (`ul > li`) with a disclosure button per row — not
// `role=tree`: every row has controls of its own (chevron, link, ⋯), which a
// tree widget breaks for a screen reader. What shows is taskTree.ts.
//
// Rows are kept by signature (as the Kanban's cards): a frame rebuilds the
// row it changed, never the list, so focus and scroll survive.

import { type AcpArchivedPage, type AcpTask, acpArchivedTasks } from "./api.js";
import { archiveEpic } from "./taskHierActions.js";
import { type Board, STATUS, type TaskWord, TYPE, taskWord } from "./taskModel.js";
import { bugsEl, idEl, progressEl, taskLink, typeMark, waitsEl, who } from "./taskParts.js";
import {
	buildTree,
	expandable,
	isFiltered,
	matchRanges,
	pathIds,
	rememberedIds,
	type TreeFilter,
	type TreeNode,
	type TreeView,
} from "./taskTree.js";
import { button, el, syncChildren } from "./ui.js";

const KEY = (pid: string) => `st.tree.${pid}`;
const REMEMBERED_MAX = 200;

interface ProjectTree {
	expanded: Set<number>;
	doneOpen: Set<number>;
	moreOpen: Set<number>;
	noMatchOpen: Set<number>;
	/** The epics' order, fixed when the page was shown (§3.1). */
	order: number[] | null;
	looseOpen: boolean;
	doneEpicsOpen: boolean;
	archivedOpen: boolean;
	archived: AcpArchivedPage | null;
	archivedError: boolean;
}
const trees = new Map<string, ProjectTree>();

function treeOf(pid: string, _b: Board | null): ProjectTree {
	let t = trees.get(pid);
	if (!t) {
		let raw: string | null = null;
		try {
			raw = localStorage.getItem(KEY(pid));
		} catch {}
		t = {
			// Not cut to what this page loaded: not loaded is not gone (a done parent of another page).
			expanded: rememberedIds(raw, null),
			doneOpen: new Set(),
			moreOpen: new Set(),
			noMatchOpen: new Set(),
			order: null,
			looseOpen: false,
			doneEpicsOpen: false,
			archivedOpen: false,
			archived: null,
			archivedError: false,
		};
		trees.set(pid, t);
	}
	return t;
}

function remember(pid: string, t: ProjectTree): void {
	try {
		localStorage.setItem(KEY(pid), JSON.stringify([...t.expanded].slice(-REMEMBERED_MAX)));
	} catch {}
}

/** The page was shown again: the epics' order is fixed anew (never by a frame). */
export function reorderTree(pid: string): void {
	const t = trees.get(pid);
	if (t) t.order = null;
}

export interface TreeHooks {
	paint: () => void;
	menuOf: (t: AcpTask) => HTMLButtonElement;
	wordEl: (w: TaskWord) => HTMLElement;
	/** The task whose detail is open (its path opens in the view, not in what is remembered). */
	open: number | null;
	wide: boolean;
}

/** What the person just made or moved: its path opens, and stays open (§5.1–5.2). */
export function revealInTree(pid: string, b: Board, id: number): void {
	const t = treeOf(pid, b);
	for (const a of pathIds(b, id)) t.expanded.add(a);
	remember(pid, t);
}

/** Whether every expandable row is open (the bar's «Contraer todo»). */
export function allExpanded(pid: string, b: Board): boolean {
	const t = treeOf(pid, b);
	const ids = expandable(b);
	return ids.length > 0 && ids.every((id) => t.expanded.has(id));
}

/** «Expandir todo» / «Contraer todo»: both write what is remembered. */
export function toggleAllTree(pid: string, b: Board): void {
	const t = treeOf(pid, b);
	if (allExpanded(pid, b)) t.expanded.clear();
	else for (const id of expandable(b)) t.expanded.add(id);
	remember(pid, t);
}

// ── Rendering ───────────────────────────────────────────────────────────────

const kept = new Map<string, { sig: string; el: HTMLElement }>();
function row(key: string, sig: unknown, build: () => HTMLElement): HTMLElement {
	const s = JSON.stringify(sig);
	let r = kept.get(key);
	if (r?.sig !== s) {
		r = { sig: s, el: build() };
		kept.set(key, r);
	}
	return r.el;
}
const holder = (key: string, build: () => HTMLElement) => row(key, 0, build);

/** Another project on screen: nothing of the last one's rows is reused. */
export function resetTreeRows(): void {
	kept.clear();
}

/** The tree's parts for project `pid` and what it shows of all («Mostrando N de M»). */
export function treeParts(
	pid: string,
	b: Board,
	f: TreeFilter,
	h: TreeHooks,
): { parts: HTMLElement[]; view: TreeView } {
	const st = treeOf(pid, b);
	// The open detail's path is open in the view only.
	const expanded = new Set(st.expanded);
	if (h.open !== null) for (const id of pathIds(b, h.open)) expanded.add(id);
	const view = buildTree(
		b,
		{
			filter: f,
			expanded,
			doneOpen: st.doneOpen,
			moreOpen: st.moreOpen,
			noMatchOpen: st.noMatchOpen,
		},
		st.order ?? [],
	);
	if (st.order === null) st.order = view.epics.map((n) => n.task.id);
	const ctx: Ctx = { pid, b, f, h, st };
	const parts: HTMLElement[] = [];
	const top = holder("t:top", () => {
		const ul = el("ul", "tb-tree");
		ul.setAttribute("aria-label", "Árbol de tareas");
		return ul;
	});
	const items: HTMLElement[] = view.epics.map((n) => nodeEl(n, 0, ctx));
	const filtered = isFiltered(f);
	if (view.loose.length)
		items.push(
			groupEl(
				"loose",
				`Sin épica (${view.loose.length})`,
				filtered || st.looseOpen,
				() => {
					st.looseOpen = !st.looseOpen;
					h.paint();
				},
				view.loose.map((n) => nodeEl(n, 1, ctx)),
			),
		);
	if (view.doneEpics.length)
		items.push(
			groupEl(
				"done",
				`Épicas terminadas (${view.doneEpics.length})`,
				st.doneEpicsOpen,
				() => {
					st.doneEpicsOpen = !st.doneEpicsOpen;
					h.paint();
				},
				view.doneEpics.map((n) => nodeEl(n, 1, ctx)),
			),
		);
	top.classList.toggle("is-narrow", !h.wide);
	syncChildren(top, items);
	if (!items.length)
		parts.push(
			row("t:none", [f.query], () => {
				const p = el("p", "tb-note");
				p.textContent = f.query.trim()
					? `Nada coincide con «${f.query.trim()}».`
					: "Nada coincide con los filtros.";
				return p;
			}),
		);
	else parts.push(top);
	parts.push(archivedEl(ctx));
	return { parts, view };
}

interface Ctx {
	pid: string;
	b: Board;
	f: TreeFilter;
	h: TreeHooks;
	st: ProjectTree;
}

/** A group row («Sin épica», «Épicas terminadas»): a chevron and its rows. */
function groupEl(
	key: string,
	label: string,
	open: boolean,
	toggle: () => void,
	children: HTMLElement[],
): HTMLElement {
	const li = holder(`t:g:${key}`, () => el("li", "tb-tnode is-group"));
	const head = row(`t:gh:${key}`, [label, open], () => {
		const d = el("div", "tb-trow is-group");
		const chev = button(open ? "▾" : "▸", "tb-chev", toggle);
		chev.setAttribute("aria-expanded", String(open));
		chev.setAttribute("aria-label", `${open ? "Contraer" : "Expandir"} ${label}`);
		chev.dataset.focus = `chev:${key}`;
		d.append(chev, el("span", "tb-tgroup-title", label));
		return d;
	});
	const ul = holder(`t:gu:${key}`, () => el("ul", "tb-tree-sub"));
	syncChildren(ul, open ? children : []);
	syncChildren(li, open ? [head, ul] : [head]);
	return li;
}

/** One node: its row, then (unfolded) its children and folds. */
function nodeEl(n: TreeNode, depth: number, c: Ctx): HTMLElement {
	const t = n.task;
	const li = holder(`t:n:${t.id}`, () => el("li", "tb-tnode"));
	const head = rowEl(n, depth, c);
	if (!n.expanded) {
		syncChildren(li, [head]);
		return li;
	}
	const ul = holder(`t:u:${t.id}`, () => el("ul", "tb-tree-sub"));
	// Where its guide runs: under this row's chevron (board.css, #405).
	ul.style.setProperty("--depth", String(depth));
	const kids: HTMLElement[] = n.children.map((k) => nodeEl(k, depth + 1, c));
	const fold = (key: string, label: string, expanded: boolean | null, run: () => void) =>
		row(`t:f:${key}:${t.id}`, [label, expanded, depth], () => {
			const fl = el("li", "tb-tfold");
			fl.style.setProperty("--depth", String(depth + 1));
			const b = button(label, "tb-link", run);
			if (expanded !== null) b.setAttribute("aria-expanded", String(expanded));
			b.dataset.focus = `fold:${key}:${t.id}`;
			fl.append(b);
			return fl;
		});
	if (n.more)
		kids.push(
			fold("more", `Ver ${n.more} más`, null, () => {
				c.st.moreOpen.add(t.id);
				c.h.paint();
			}),
		);
	if (n.noMatch)
		kids.push(
			fold("nomatch", `+${n.noMatch} sin coincidencia`, false, () => {
				c.st.noMatchOpen.add(t.id);
				c.h.paint();
			}),
		);
	if (n.doneFolded)
		kids.push(
			fold(
				"done",
				`${n.doneFolded} ${n.doneFolded === 1 ? "terminada" : "terminadas"}`,
				false,
				() => {
					c.st.doneOpen.add(t.id);
					c.h.paint();
				},
			),
		);
	syncChildren(ul, kids);
	syncChildren(li, [head, ul]);
	return li;
}

/** The title with what matched the search marked (built from text nodes, never markup). */
function titleWithMarks(title: string, query: string): Node[] {
	const ranges = matchRanges(title, query);
	if (!ranges.length) return [document.createTextNode(title)];
	const chars = [...title];
	const out: Node[] = [];
	let at = 0;
	for (const [s, e] of ranges) {
		if (s > at) out.push(document.createTextNode(chars.slice(at, s).join("")));
		out.push(el("mark", undefined, chars.slice(s, e).join("")));
		at = e;
	}
	if (at < chars.length) out.push(document.createTextNode(chars.slice(at).join("")));
	return out;
}

function rowEl(n: TreeNode, depth: number, c: Ctx): HTMLElement {
	const t = n.task;
	const said = taskWord(t, c.b);
	const sig = [
		t.title,
		t.type,
		t.status,
		t.assignee,
		t.priority,
		t.progress,
		said,
		n.context,
		n.expanded,
		n.hasChildren,
		depth,
		c.f.query,
		c.h.wide,
		t.id === c.h.open,
		t.version,
	];
	return row(`t:r:${t.id}`, sig, () => {
		// An article: a row is named (its whole state in words), and a bare div cannot be.
		const d = el(
			"article",
			`tb-trow${n.context ? " is-context" : ""}${t.id === c.h.open ? " is-open" : ""}`,
		);
		d.dataset.row = `t:${t.id}`;
		d.dataset.task = String(t.id);
		d.style.setProperty("--depth", String(depth));
		const label = [TYPE[t.type], t.title, `número ${t.id}`, STATUS[t.status].toLowerCase()];
		if (said) label.push(said.text);
		if (t.assignee) label.push(`@${t.assignee}`);
		const p = t.progress;
		if (p?.total) label.push(`${p.done} de ${p.total} terminadas`);
		if (p?.openBugs)
			label.push(`${p.openBugs} ${p.openBugs === 1 ? "bug abierto" : "bugs abiertos"}`);
		if (p?.awaitingOwner)
			label.push(`${p.awaitingOwner} te ${p.awaitingOwner === 1 ? "espera" : "esperan"}`);
		if (n.context) label.push("no coincide; contiene coincidencias");
		d.setAttribute("aria-label", label.join(", "));
		if (n.hasChildren) {
			const kids = c.b.tasks.size
				? [...c.b.tasks.values()].filter((x) => x.parentId === t.id).length
				: 0;
			const chev = button(n.expanded ? "▾" : "▸", "tb-chev", () => {
				const st = c.st;
				if (st.expanded.has(t.id)) st.expanded.delete(t.id);
				else st.expanded.add(t.id);
				remember(c.pid, st);
				c.h.paint();
			});
			chev.setAttribute("aria-expanded", String(n.expanded));
			chev.setAttribute(
				"aria-label",
				`${n.expanded ? "Contraer" : "Expandir"} ${t.title} (${kids})`,
			);
			chev.dataset.focus = "chev";
			d.append(chev);
		} else {
			const sp = el("span", "tb-chev-space");
			sp.setAttribute("aria-hidden", "true");
			d.append(sp);
		}
		const main = el("span", "tb-tmain");
		const link = taskLink(t.projectId, t.id, t.title);
		link.replaceChildren(...titleWithMarks(t.title, c.f.query));
		link.classList.add("tb-ttitle");
		main.append(typeMark(t.type), link);
		// The #id (wide) and the word on a line of their own under the title: beside
		// it they took its width — a phone's title squeezed to ~90 px (#236).
		const sub = el("span", "tb-tsub");
		if (c.h.wide) sub.append(idEl(t.id));
		if (said) sub.append(c.h.wordEl(said));
		if (sub.childElementCount) main.append(sub);
		d.append(main);
		const meta = el("span", "tb-tmeta");
		if (c.h.wide) {
			meta.append(
				el("span", "tb-tcol tb-tstatus", STATUS[t.status]),
				el("span", "tb-tcol tb-twho", ""),
			);
			const whoCell = meta.lastElementChild as HTMLElement;
			if (t.assignee) whoCell.append(who(t.assignee));
			const progCell = el("span", "tb-tcol tb-tprog");
			const prog = progressEl(t.progress);
			if (prog) progCell.append(prog);
			const sigCell = el("span", "tb-tcol tb-tsig");
			for (const x of [bugsEl(t.progress?.openBugs), waitsEl(t.progress?.awaitingOwner)])
				if (x) sigCell.append(x);
			meta.append(progCell, sigCell);
		} else {
			// A phone: a second line — #id · state · @who · progress · signals.
			meta.append(idEl(t.id), el("span", "tb-tstatus", STATUS[t.status]));
			if (t.assignee) meta.append(who(t.assignee));
			for (const x of [
				progressEl(t.progress, false, false),
				bugsEl(t.progress?.openBugs),
				waitsEl(t.progress?.awaitingOwner),
			])
				if (x) meta.append(x);
		}
		d.append(meta, c.h.menuOf(t));
		return d;
	});
}

/** «Archivadas (N) ›» at the foot: a read-only list, read when opened (§3.1, S6). */
function archivedEl(c: Ctx): HTMLElement {
	const st = c.st;
	const box = holder("t:arch", () => el("section", "tb-archived"));
	const n = st.archived?.archived.length;
	const head = row("t:arch-h", [st.archivedOpen, n, st.archivedError], () => {
		const b = button(
			st.archivedOpen ? "Ocultar archivadas" : `Archivadas${n !== undefined ? ` (${n})` : ""} ›`,
			"tb-link",
			() => {
				st.archivedOpen = !st.archivedOpen;
				if (st.archivedOpen) void readArchived(c);
				c.h.paint();
			},
		);
		b.setAttribute("aria-expanded", String(st.archivedOpen));
		return b;
	});
	if (!st.archivedOpen) {
		syncChildren(box, [head]);
		return box;
	}
	const list = st.archived?.archived ?? [];
	const body = row(
		"t:arch-b",
		[list.map((t) => [t.id, t.title, t.archivedAt]), st.archivedError, !!st.archived],
		() => {
			if (st.archivedError) return el("p", "tb-note", "No se pudieron leer las archivadas.");
			if (!st.archived) return el("p", "tb-note", "Cargando…");
			if (!list.length) return el("p", "tb-note", "No hay épicas archivadas.");
			const ul = el("ul", "tb-children");
			for (const t of list) {
				const li = el("li", "tb-child");
				const main = el("span", "tb-child-main");
				main.append(typeMark(t.type), taskLink(t.projectId, t.id, t.title));
				const back = button("Desarchivar", "tb-link", async () => {
					back.disabled = true;
					await archiveEpic(t, false);
					// A refusal (stale, network) leaves the row as it was: it can be tried again.
					back.disabled = false;
					st.archived = null;
					await readArchived(c);
				});
				back.setAttribute("aria-label", `Desarchivar «${t.title}»`);
				li.append(main, back);
				ul.append(li);
			}
			return ul;
		},
	);
	syncChildren(box, [head, body]);
	return box;
}

async function readArchived(c: Ctx): Promise<void> {
	const st = c.st;
	st.archivedError = false;
	try {
		st.archived = await acpArchivedTasks(c.pid);
	} catch {
		st.archivedError = true;
	}
	c.h.paint();
}
