// taskTree.ts — the board's Árbol view, its pure part (Etapa 5E, #1022 §3):
// which rows show, in what order, nested how, with what folded — from the
// board as read (taskModel.ts) and the filters of the page. No DOM.
//
// What it never does: recount progress (it is the backend's, on each row:
// a filter hides rows, it does not change what a parent contains), or read.

import type { AcpTask, TaskPriority, TaskStatus, TaskType } from "./api.js";
import type { Board } from "./taskModel.js";

/** The page's filters (§2): kept per project while the tab lives, never stored. */
export interface TreeFilter {
	/** Title or `#id`, folded (accents, case). */
	query: string;
	/** «Dentro de»: an epic or a story; its subtree, with its path as context. */
	within: number | null;
	types: ReadonlySet<TaskType>;
	/** Agent names; `""` = «Sin responsable». Empty: any. */
	assignees: ReadonlySet<string>;
	statuses: ReadonlySet<TaskStatus>;
	blockedOnly: boolean;
}

export const NO_FILTER: TreeFilter = {
	query: "",
	within: null,
	types: new Set(),
	assignees: new Set(),
	statuses: new Set(),
	blockedOnly: false,
};

/** How many filters are on (the «Filtros · N» button). */
export function filterCount(f: TreeFilter): number {
	return (
		(f.within !== null ? 1 : 0) +
		(f.types.size ? 1 : 0) +
		(f.assignees.size ? 1 : 0) +
		(f.statuses.size ? 1 : 0) +
		(f.blockedOnly ? 1 : 0)
	);
}

export const isFiltered = (f: TreeFilter) => f.query.trim() !== "" || filterCount(f) > 0;

/** Text without accents nor case, for search. */
export function fold(s: string): string {
	return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Where `query` matches `title` (folded), as [start, end) ranges of the ORIGINAL text. */
export function matchRanges(title: string, query: string): Array<[number, number]> {
	const q = fold(query.trim());
	if (!q || /^#?\d+$/.test(query.trim())) return [];
	// Folding keeps one char per original char for the letters search cares about.
	const f = [...title].map((c) => fold(c));
	const flat = f.join("");
	const out: Array<[number, number]> = [];
	for (let at = flat.indexOf(q); at !== -1; at = flat.indexOf(q, at + q.length)) {
		// Back from folded offsets to original char indexes.
		let n = 0;
		let start = -1;
		let end = -1;
		for (let i = 0; i < f.length; i++) {
			if (start === -1 && n >= at) start = i;
			n += f[i]!.length;
			if (n >= at + q.length) {
				end = i + 1;
				break;
			}
		}
		if (start !== -1 && end !== -1) out.push([start, end]);
	}
	return out;
}

/** Blocked as the filter counts it (§2): a reason, or a dependency not done. */
export function isBlocked(t: AcpTask, b: Board): boolean {
	if (t.status === "done") return false;
	if (t.blockedReason) return true;
	return (t.dependencies ?? []).some((d) => {
		const status = b.tasks.get(d.taskId)?.status ?? d.status;
		return status !== null && status !== "done";
	});
}

/** Whether `t` itself matches the filter (its subtree is the tree's business). */
export function matches(t: AcpTask, b: Board, f: TreeFilter): boolean {
	const q = f.query.trim();
	if (q) {
		const id = /^#?(\d+)$/.exec(q);
		if (id ? t.id !== Number(id[1]) : !fold(t.title).includes(fold(q))) return false;
	}
	if (f.types.size && !f.types.has(t.type)) return false;
	if (f.assignees.size && !f.assignees.has(t.assignee ?? "")) return false;
	if (f.statuses.size && !f.statuses.has(t.status)) return false;
	if (f.blockedOnly && !isBlocked(t, b)) return false;
	return true;
}

export interface TreeNode {
	task: AcpTask;
	/** Shown only to give context to a match under it (muted). */
	context: boolean;
	/** Children shown (open, in order; the done ones when unfolded). */
	children: TreeNode[];
	/** Done children folded in «N terminadas» (none while a filter is on). */
	doneFolded: number;
	/** Children cut past the first 20: «Ver N más». */
	more: number;
	/** Children hidden because they do not match (only under a match): «+N sin coincidencia». */
	noMatch: number;
	/** Has children on the board (the chevron). */
	hasChildren: boolean;
	expanded: boolean;
}

export interface TreeView {
	/** The open epics. */
	epics: TreeNode[];
	/** «Sin épica»: the other roots, each with its subtree. */
	loose: TreeNode[];
	/** «Épicas terminadas»: done, not archived (folded on entry). */
	doneEpics: TreeNode[];
	/** Elements matching / elements on the board («Mostrando 7 de 23»). */
	shown: number;
	total: number;
}

export interface TreeOpts {
	filter: TreeFilter;
	/** Ids the person unfolded (remembered per project). */
	expanded: ReadonlySet<number>;
	/** Done children unfolded in place, by parent id. */
	doneOpen: ReadonlySet<number>;
	/** «Ver N más» opened, by parent id. */
	moreOpen: ReadonlySet<number>;
	/** «+N sin coincidencia» opened, by parent id. */
	noMatchOpen: ReadonlySet<number>;
}

/** Children shown before «Ver N más». */
export const CHILDREN_SHOWN = 20;

const STATUS_ORDER: Record<TaskStatus, number> = { doing: 0, review: 1, todo: 2, done: 3 };
const PRIORITY_ORDER: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 };

/** Inside a parent: in progress, review, to do, done; then priority; then id. */
function byPlace(a: AcpTask, b: AcpTask): number {
	return (
		STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
		PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
		a.id - b.id
	);
}

/** Something under it (or itself) waits for the person. */
function waits(t: AcpTask): boolean {
	return (
		(t.progress?.awaitingOwner ?? 0) > 0 ||
		(t.status === "review" && t.reviewer === null) ||
		(t.activity ?? []).some((a) => a.kind === "waitOwner" || a.kind === "uncertain")
	);
}

/**
 * The epics' order (§3.1): what waits for the person, then blocked, then
 * priority, then the latest activity. Fixed when the page is shown: a
 * frame changes a row, never the order — the caller keeps the list it got.
 */
export function epicOrder(epics: readonly AcpTask[], b: Board): AcpTask[] {
	const blocked = (t: AcpTask) => (t.progress?.blocked ?? 0) > 0 || isBlocked(t, b);
	return [...epics].sort(
		(x, y) =>
			Number(waits(y)) - Number(waits(x)) ||
			Number(blocked(y)) - Number(blocked(x)) ||
			PRIORITY_ORDER[x.priority] - PRIORITY_ORDER[y.priority] ||
			y.updatedAt.localeCompare(x.updatedAt) ||
			y.id - x.id,
	);
}

/**
 * The tree to show. `order`: the epics' ids in the order fixed when the
 * page was shown (new ones after them, by `epicOrder`).
 */
export function buildTree(b: Board, o: TreeOpts, order: readonly number[] = []): TreeView {
	const under = new Map<number, AcpTask[]>();
	const roots: AcpTask[] = [];
	for (const t of b.tasks.values()) {
		if (t.archivedAt !== null && t.parentId === null) continue;
		const parent = t.parentId === null ? undefined : b.tasks.get(t.parentId);
		// A parent not read (nor in a page's ancestors): shown as a root, never lost.
		if (!parent) roots.push(t);
		else {
			const list = under.get(parent.id);
			if (list) list.push(t);
			else under.set(parent.id, [t]);
		}
	}
	for (const list of under.values()) list.sort(byPlace);
	const kids = (id: number) => under.get(id) ?? [];

	const f = o.filter;
	const filtered = isFiltered(f);
	// «Dentro de»: its subtree in full, and the path down to it as context.
	const scope = f.within === null ? null : b.tasks.get(f.within);
	const inScope = new Set<number>();
	const pathToScope = new Set<number>();
	if (scope) {
		const walk = (t: AcpTask) => {
			inScope.add(t.id);
			for (const c of kids(t.id)) walk(c);
		};
		walk(scope);
		for (let p = scope.parentId === null ? undefined : b.tasks.get(scope.parentId); p; ) {
			pathToScope.add(p.id);
			p = p.parentId === null ? undefined : b.tasks.get(p.parentId);
		}
	}
	const self = (t: AcpTask) =>
		(scope === undefined || scope === null || inScope.has(t.id)) &&
		matches(t, b, { ...f, within: null });
	// Whether `t` or something under it matches: memoised, the tree is walked once.
	const hit = new Map<number, boolean>();
	const below = (t: AcpTask): boolean => {
		const known = hit.get(t.id);
		if (known !== undefined) return known;
		const yes = self(t) || kids(t.id).some(below);
		hit.set(t.id, yes);
		return yes;
	};

	let shown = 0;
	// Every element that is not under an archived epic: what a filter could show.
	const archived = new Set(
		[...b.tasks.values()].filter((t) => t.archivedAt !== null).map((t) => t.id),
	);
	const total = [...b.tasks.values()].filter(
		(t) => !archived.has(t.id) && !archived.has(t.rootId),
	).length;
	// `shown`: a child the person unfolded from «+N sin coincidencia» (context, not a match).
	const node = (t: AcpTask, forced = false): TreeNode | null => {
		const mine = !filtered || self(t);
		if (filtered && !below(t) && !forced) return null;
		shown += mine ? 1 : 0;
		const all = kids(t.id);
		// While filtering, the path to each match opens by itself (not remembered).
		const expanded = filtered || o.expanded.has(t.id);
		let children: TreeNode[] = [];
		let doneFolded = 0;
		let more = 0;
		let noMatch = 0;
		if (expanded) {
			let list = all;
			if (filtered) {
				// Under a match, children that do not match are hidden behind «+N».
				const matching = all.filter(below);
				noMatch = mine ? all.length - matching.length : 0;
				list = mine && o.noMatchOpen.has(t.id) ? all : matching;
				if (list === all) noMatch = 0;
			} else {
				const done = list.filter((c) => c.status === "done");
				doneFolded = o.doneOpen.has(t.id) ? 0 : done.length;
				if (doneFolded) list = list.filter((c) => c.status !== "done");
			}
			if (!o.moreOpen.has(t.id) && list.length > CHILDREN_SHOWN) {
				more = list.length - CHILDREN_SHOWN;
				list = list.slice(0, CHILDREN_SHOWN);
			}
			const opened = filtered && list === all;
			children = list.map((c) => node(c, opened)).filter((n): n is TreeNode => n !== null);
		}
		return {
			task: t,
			context: filtered && !mine,
			children,
			doneFolded,
			more,
			noMatch,
			hasChildren: all.length > 0,
			expanded: expanded && all.length > 0,
		};
	};

	const openEpics = roots.filter((t) => t.type === "epic" && t.status !== "done");
	const known = new Set(order);
	const ordered = [
		...order.map((id) => openEpics.find((t) => t.id === id)).filter((t): t is AcpTask => !!t),
		...epicOrder(
			openEpics.filter((t) => !known.has(t.id)),
			b,
		),
	];
	const visible = (t: AcpTask) => !scope || inScope.has(t.id) || pathToScope.has(t.id);
	const build = (list: AcpTask[]) =>
		list
			.filter(visible)
			.map((t) => node(t))
			.filter((n): n is TreeNode => n !== null);
	return {
		epics: build(ordered),
		loose: build(roots.filter((t) => t.type !== "epic").sort(byPlace)),
		doneEpics: build(
			roots
				.filter((t) => t.type === "epic" && t.status === "done")
				.sort((x, y) => (y.doneAt ?? "").localeCompare(x.doneAt ?? "") || y.id - x.id),
		),
		shown,
		total,
	};
}

/** Every id with children (what «Expandir todo» opens, done ones folded aside). */
export function expandable(b: Board): number[] {
	const ids = new Set<number>();
	for (const t of b.tasks.values()) if (t.parentId !== null) ids.add(t.parentId);
	return [...ids].filter((id) => b.tasks.has(id));
}

/** The ancestors of `id` (to open its path when its detail opens): root first. */
export function pathIds(b: Board, id: number): number[] {
	const out: number[] = [];
	const seen = new Set<number>();
	for (let t = b.tasks.get(id); t && t.parentId !== null && !seen.has(t.parentId); ) {
		seen.add(t.parentId);
		out.unshift(t.parentId);
		t = b.tasks.get(t.parentId);
	}
	return out;
}

/** The ids remembered (`st.tree.<pid>`): at most 200, known ones only. */
export function rememberedIds(raw: string | null, b: Board | null): Set<number> {
	let list: unknown;
	try {
		list = JSON.parse(raw ?? "[]");
	} catch {
		return new Set();
	}
	if (!Array.isArray(list)) return new Set();
	const ids = list.filter((x): x is number => Number.isSafeInteger(x)).slice(-200);
	return new Set(b ? ids.filter((id) => b.tasks.has(id)) : ids);
}

/**
 * The Columns view's filter (§4): a card shows when it matches; «Dentro de»
 * keeps its subtree. No context there — a card's parent line gives it.
 */
export function cardFilter(b: Board, f: TreeFilter): (t: AcpTask) => boolean {
	if (!isFiltered(f)) return () => true;
	const inside = (t: AcpTask) => {
		if (f.within === null) return true;
		for (
			let x: AcpTask | undefined = t;
			x;
			x = x.parentId === null ? undefined : b.tasks.get(x.parentId)
		)
			if (x.id === f.within) return true;
		return false;
	};
	return (t) => inside(t) && matches(t, b, f);
}
