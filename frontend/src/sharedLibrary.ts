// sharedLibrary.ts — a project's Biblioteca (#894, `#/projects/<pid>/shared`):
// what the person attached and what the agents shared with `st share`,
// newest first, 50 at a time with «Cargar más» (a button, not an endless
// scroll: it is reachable and never spends reads by itself). Wide, beside the
// rail like the board; on a phone, a screen of its own.
//
// Adjuntos II: two tabs (Archivos | Eliminados, `…/shared/deleted`), a search
// and three filters that live in the address (`?q&type&author&topic`, written
// with replaceState: a reload keeps them, the history does not fill up), the
// space meter (sharedMeter.ts), the selection (CMP-17) with its batch result
// (CMP-18), deletion without a confirmation but with «Deshacer» (it can be
// restored), and «Liberar espacio…», which cannot be undone and asks for the
// count. In «Eliminados», «Eliminar definitivamente…» (a row's ⋯ or the
// selection, #147) drops chosen files now; it cannot be undone either.

import { openTopicAt } from "./acpConversation.js";
import {
	type AcpLibraryItem,
	type AcpSharedFacets,
	type AcpSharedFile,
	type AcpSharedPage,
	acpSharedBatch,
	acpSharedCollect,
	acpSharedFacets,
	acpSharedLibrary,
	type LibraryFilters,
	type SharedBatchResult,
	type SharedSkipReason,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import {
	alertDialog,
	confirmDialog,
	createDialog,
	escapeHandledByDialog,
	isAnyDialogOpen,
} from "./components/dialog.js";
import { showToast, showToastEx } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { libraryDate } from "./format.js";
import { projectName, projectState } from "./projectDirectory.js";
import { type LibraryRoute, navigateProject, projectRouteHash } from "./router.js";
import { iconOf, lazyThumb } from "./sharedMedia.js";
import { meterEl, type SharedSpace } from "./sharedMeter.js";
import { formatBytes, type SharedRef, typeLabel } from "./sharedRefs.js";
import { forgetShared } from "./sharedStore.js";
import { canOpen, downloadShared, openShared } from "./sharedViewer.js";
import { button, el, syncChildren } from "./ui.js";

/** The batch routes' cap (acp/shared.ts SHARED_BATCH_MAX). */
export const BATCH_MAX = 200;
const SEARCH_WAIT_MS = 300;
/** «Deshacer» stays this long (paused while focused or pointed at: toast.ts). */
const UNDO_MS = 8000;

// ── Elements ────────────────────────────────────────────────────────────────

export const libraryHeader = el("div", "pv-header ps-topic-head sl-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Biblioteca");
titleEl.id = "ps-library-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub sl-sub");
subEl.append("Lo que adjuntás y lo que comparten los agentes con ");
subEl.append(el("code", undefined, "st share"));
subEl.append(".");
titles.append(titleEl, subEl);
libraryHeader.append(back, titles);

const root = el("div", "sl");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);

/** Above the list: the meter, the tabs, the filters, the count, a batch's result. */
const tools = el("div", "sl-tools");
const meterSlot = el("div", "sl-meter");

const tabsRow = el("div", "sl-tabsrow");
const tabs = el("div", "acp-inbox-tabs sl-tabs");
tabs.setAttribute("role", "tablist");
tabs.setAttribute("aria-label", "Biblioteca");
const tabFiles = el("button", "acp-inbox-tab", "Archivos");
const tabDeleted = el("button", "acp-inbox-tab", "Eliminados");
for (const [b, deleted] of [
	[tabFiles, false],
	[tabDeleted, true],
] as const) {
	b.type = "button";
	b.id = `sl-tab-${deleted ? "deleted" : "files"}`;
	b.setAttribute("role", "tab");
	b.setAttribute("aria-controls", "sl-panel");
	b.addEventListener("click", () => pickTab(deleted));
}
tabs.append(tabFiles, tabDeleted);
// Arrow keys move between the two tabs (WAI-ARIA tabs, automatic activation).
tabs.addEventListener("keydown", (e) => {
	if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
	e.preventDefault();
	const deleted = e.key === "Home" ? false : e.key === "End" ? true : !view.deleted;
	pickTab(deleted);
	(deleted ? tabDeleted : tabFiles).focus();
});
const selectBtn = button("Seleccionar", "btn sm sl-select-btn", () => startSelecting());
tabsRow.append(tabs, selectBtn);

const deletedNote = el("div", "sl-deleted-note");
const deletedNoteText = el("p", "sl-note");
const freeBtn = button("Liberar espacio…", "btn sm", () => void freeSpace());
deletedNote.append(deletedNoteText, freeBtn);

const filtersRow = el("div", "sl-filters");
const search = el("input", "input sl-search");
search.type = "search";
search.placeholder = "Buscar por nombre…";
search.setAttribute("aria-label", "Buscar por nombre");
search.autocomplete = "off";
search.spellcheck = false;
const selects = el("div", "sl-selects");
const typeSel = filterSelect("Tipo", "type");
const authorSel = filterSelect("Autor", "author");
const topicSel = filterSelect("Tema", "topic");
selects.append(typeSel.label, authorSel.label, topicSel.label);
/** A phone: the three filters behind one button, in a sheet. */
const filtersBtn = button("Filtros", "btn sm sl-filters-btn", () => openFiltersSheet());
const clearBtn = button("Quitar filtros", "acp-link sl-clear", () => clearFilters());
filtersRow.append(search, selects, filtersBtn, clearBtn);

const countEl = el("p", "sl-count");
countEl.setAttribute("aria-live", "polite");
const resultEl = el("div", "sl-result");
resultEl.setAttribute("role", "status");

const selBar = el("div", "sl-selbar");
selBar.setAttribute("role", "toolbar");
selBar.setAttribute("aria-label", "Selección");
const selCount = el("span", "sl-selcount");
selCount.setAttribute("aria-live", "polite");
const selAction = el("button", "btn sm");
selAction.type = "button";
selAction.addEventListener("click", () => {
	const ids = [...selected];
	void (view.deleted ? restore(ids) : remove(ids));
});
const selPurge = button(
	"Eliminar definitivamente…",
	"btn sm danger",
	() => void purge([...selected]),
);
const selCancel = button("Cancelar", "btn sm sl-selcancel", () => stopSelecting());
selBar.append(selCount, selAction, selPurge, selCancel);

tools.append(meterSlot, tabsRow, deletedNote, filtersRow, countEl, resultEl);

/** The only scroller (and the thumbnails' observer root: sharedMedia.scrollRootOf). */
const body = el("div", "sl-body");
body.id = "sl-panel";
body.setAttribute("role", "tabpanel");
const list = el("ul", "sl-list");
list.setAttribute("aria-label", "Archivos");
const stateEl = el("div", "sl-state");
const moreBtn = button("Cargar más", "btn sl-more", () => void load(true));
body.append(list, stateEl, moreBtn);

back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid }, { replace: true });
});

let searchTimer: ReturnType<typeof setTimeout> | null = null;
search.addEventListener("input", () => {
	if (searchTimer) clearTimeout(searchTimer);
	searchTimer = setTimeout(() => {
		searchTimer = null;
		setView({ q: search.value.trim() || undefined });
	}, SEARCH_WAIT_MS);
});
search.addEventListener("keydown", (e) => {
	if (e.key !== "Escape" || search.value === "") return;
	// The field's own Escape: it empties the search, nothing else closes.
	e.preventDefault();
	e.stopPropagation();
	search.value = "";
	if (searchTimer) clearTimeout(searchTimer);
	searchTimer = null;
	setView({ q: undefined });
});

// ── State ───────────────────────────────────────────────────────────────────

let pid: string | null = null;
/** The tab and the filters (the address's). */
let view: LibraryRoute = { deleted: false };
/** Whose list `items` is (kept for a quick return). */
let readFor: string | null = null;
let items: AcpLibraryItem[] = [];
let nextBefore: number | null = null;
let total: number | null = null;
let space: SharedSpace & { retentionDays?: number } = {};
let status: "loading" | "ok" | "error" = "loading";
let loadingMore = false;
let moreFailed = false;
let gen = 0;
let facets: AcpSharedFacets | null = null;
let facetsGen = 0;
let selecting = false;
const selected = new Set<number>();
/** The last row marked by a click: Shift+click marks from it. */
let anchorId: number | null = null;
/** Ctrl/⌘+A marked what is loaded (not the whole result): the bar says so. */
let allLoaded = false;
/** A batch running: the bar's action and the rows' buttons wait. */
let busy = false;
/** CMP-18: the last batch that left some ids out. */
/** `alert`: one file that could not be done — said at once, its row keeps the focus. */
let result: {
	text: string;
	skipped: Array<{ name: string; why: string }>;
	alert?: boolean;
} | null = null;
const rows = new Map<string, HTMLElement>();

const sameView = (a: LibraryRoute, b: LibraryRoute) =>
	a.deleted === b.deleted &&
	a.q === b.q &&
	a.type === b.type &&
	a.author === b.author &&
	a.topic === b.topic;

const filtered = (v = view) => Boolean(v.q || v.type || v.author || v.topic);

function filtersOf(v: LibraryRoute): LibraryFilters {
	return {
		q: v.q,
		type: v.type as LibraryFilters["type"],
		author: v.author,
		topic: v.topic,
	};
}

/** The page of `projectId` (read again on every entry: a share since is listed). */
export function libraryPage(projectId: string, route?: LibraryRoute): HTMLElement {
	const want: LibraryRoute = route ?? { deleted: false };
	if (pid !== projectId) {
		pid = projectId;
		back.href = projectRouteHash({ projectId });
		if (readFor !== projectId || !sameView(view, want)) {
			rows.clear();
			items = [];
			readFor = null;
		}
		view = want;
		resetSelection();
		result = null;
		search.value = view.q ?? "";
		void load(false);
		void loadFacets(projectId);
	} else if (!sameView(view, want)) {
		// Back / Forward, or a link, to another tab or other filters.
		if (view.deleted !== want.deleted) clearList();
		view = want;
		if (document.activeElement !== search) search.value = view.q ?? "";
		resetSelection();
		result = null;
		void load(false);
	}
	render();
	return root;
}

/** Off screen. */
export function suspendLibrary(): void {
	pid = null;
	if (searchTimer) clearTimeout(searchTimer);
	searchTimer = null;
}

/** Logout: nothing of the account stays. */
export function resetLibrary(): void {
	pid = null;
	readFor = null;
	items = [];
	facets = null;
	rows.clear();
	resetSelection();
	result = null;
	gen++;
	facetsGen++;
}

let headerInPage = true;
/** Where the header row goes: on top of the page (wide) or in the app's header (a phone). */
export function placeLibraryHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && libraryHeader.parentElement === root) libraryHeader.remove();
	render();
}

/** The project list changed (an archive elsewhere): its state words. */
export function repaintLibrary(): void {
	render();
}

/** A new tab or new filters: written in the address, then read. */
function setView(patch: Partial<LibraryRoute>, push = false): void {
	const p = pid;
	if (!p) return;
	const next = { ...view, ...patch };
	if (sameView(next, view)) return;
	view = next;
	resetSelection();
	result = null;
	const plain = !view.deleted && !filtered();
	// A tab is a view the person chose (Back undoes it); a filter replaces.
	navigateProject(
		{ projectId: p, page: "shared", ...(plain ? {} : { library: view }) },
		{ replace: !push },
	);
	void load(false);
}

function pickTab(deleted: boolean): void {
	if (view.deleted === deleted) return;
	clearList();
	setView({ deleted }, true);
}

/**
 * Another tab: the list goes with its rows. Kept until the new page lands,
 * the other tab's files would be drawn — and their rows cached — as this
 * tab's (a live file with «Restaurar», «Eliminado el  por Vos» with no date
 * reused when the same id comes back deleted). The meter stays (`readFor`).
 */
function clearList(): void {
	rows.clear();
	items = [];
	nextBefore = null;
	total = null;
}

function clearFilters(): void {
	search.value = "";
	setView({ q: undefined, type: undefined, author: undefined, topic: undefined });
	search.focus();
}

async function load(more: boolean): Promise<void> {
	const p = pid;
	if (!p) return;
	const g = ++gen;
	const v = view;
	if (more) {
		loadingMore = true;
		moreFailed = false;
	} else status = "loading";
	render();
	try {
		const page = await acpSharedLibrary(p, {
			before: more ? nextBefore : null,
			deleted: v.deleted,
			filters: filtersOf(v),
		});
		if (g !== gen) return;
		// A page appended below: nothing above moves. A first read replaces.
		items = more
			? [...items, ...page.items.filter((x) => !items.some((y) => y.id === x.id))]
			: page.items;
		nextBefore = page.nextBefore;
		total = typeof page.total === "number" ? page.total : null;
		space = {
			usedBytes: page.usedBytes,
			quotaBytes: page.quotaBytes,
			deletedBytes: page.deletedBytes,
			retentionDays: page.retentionDays,
		};
		readFor = p;
		status = "ok";
	} catch {
		if (g !== gen) return;
		if (more) moreFailed = true;
		else if (readFor === p && items.length > 0) {
			// A re-read that fails keeps what was listed.
			status = "ok";
			showToast("No se pudo actualizar la biblioteca.", true);
		} else status = "error";
	} finally {
		if (g === gen) loadingMore = false;
	}
	render();
}

async function loadFacets(p: string): Promise<void> {
	const g = ++facetsGen;
	try {
		const f = await acpSharedFacets(p);
		if (g !== facetsGen) return;
		facets = f;
	} catch {
		if (g !== facetsGen) return;
		// Without them the filters offer the fixed values and what the address names.
		facets = null;
	}
	render();
}

// ── Filters ─────────────────────────────────────────────────────────────────

interface FilterSelect {
	label: HTMLLabelElement;
	select: HTMLSelectElement;
}

function filterSelect(name: string, key: "type" | "author" | "topic"): FilterSelect {
	const label = el("label", "sl-filter");
	label.append(el("span", "sl-filter-name", name));
	const select = el("select", "sl-filter-select");
	label.append(select);
	select.addEventListener("change", () => setView({ [key]: select.value || undefined }));
	return { label, select };
}

/** Rebuilds a select's options only when they changed (an open select is never touched). */
function setOptions(s: HTMLSelectElement, opts: Array<[string, string]>, value: string): void {
	const sig = JSON.stringify(opts);
	if (s.dataset.sig !== sig) {
		s.dataset.sig = sig;
		s.replaceChildren(
			...opts.map(([v, text]) => {
				const o = el("option", undefined, text);
				o.value = v;
				return o;
			}),
		);
	}
	s.value = value;
}

function renderFilters(): void {
	setOptions(
		typeSel.select,
		[
			["", "Todos"],
			["image", "Imágenes"],
			["video", "Videos"],
			["document", "Documentos"],
			["other", "Otros"],
		],
		view.type ?? "",
	);
	const agents = (facets?.authors ?? []).filter((a): a is string => a !== null);
	if (view.author && view.author !== "_me" && !agents.includes(view.author))
		agents.push(view.author);
	setOptions(
		authorSel.select,
		[["", "Todos"], ["_me", "Vos"], ...agents.map((a) => [a, `@${a}`] as [string, string])],
		view.author ?? "",
	);
	const topics: Array<[string, string]> = (facets?.topics ?? []).map((t) => [
		t.id,
		t.title ?? "Tema eliminado",
	]);
	if (view.topic && view.topic !== "_none" && !topics.some(([id]) => id === view.topic))
		topics.push([view.topic, "Tema"]);
	setOptions(topicSel.select, [["", "Todos"], ["_none", "Sin tema"], ...topics], view.topic ?? "");
	const active = [view.type, view.author, view.topic].filter(Boolean).length;
	filtersBtn.textContent = active ? `Filtros · ${active}` : "Filtros";
	clearBtn.hidden = !filtered();
}

function openFiltersSheet(): void {
	const rootEl = el("div", "modal");
	rootEl.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card dialog-card sl-sheet");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", "sl-sheet-title");
	const header = el("div", "modal-header");
	const h2 = el("h2", undefined, "Filtros");
	h2.id = "sl-sheet-title";
	const x = el("button", "modal-close", "×");
	x.type = "button";
	x.setAttribute("aria-label", "Cerrar");
	x.setAttribute("data-close-modal", "");
	header.append(h2, x);
	const sheetBody = el("div", "dialog-body sl-sheet-body");
	// The same three selects: moved here while the sheet is open, then back.
	sheetBody.append(selects);
	const actions = el("div", "modal-actions");
	const done = el("button", "modal-primary-action", "Listo");
	done.type = "button";
	done.setAttribute("data-close-modal", "");
	actions.append(done);
	card.append(header, sheetBody, actions);
	rootEl.append(backdrop, card);
	document.body.append(rootEl);
	const d = createDialog(rootEl, {
		initialFocus: () => typeSel.select,
		onClose: () => {
			filtersRow.insertBefore(selects, filtersBtn);
			rootEl.remove();
		},
	});
	d.open(filtersBtn);
}

// `/` focuses the search from the page (never from a field); Escape leaves the
// selection; Ctrl/⌘+A in the selection marks what is loaded.
document.addEventListener("keydown", (e) => {
	if (!pid || !root.isConnected || isAnyDialogOpen() || escapeHandledByDialog(e)) return;
	const t = e.target as HTMLElement | null;
	const inField =
		!!t &&
		(t.isContentEditable ||
			t.tagName === "TEXTAREA" ||
			t.tagName === "SELECT" ||
			(t.tagName === "INPUT" && (t as HTMLInputElement).type !== "checkbox"));
	if (e.key === "/" && !inField && !e.ctrlKey && !e.metaKey && !e.altKey) {
		e.preventDefault();
		search.focus();
		search.select();
	} else if (e.key === "Escape" && selecting && !inField) {
		e.preventDefault();
		stopSelecting();
	} else if (
		selecting &&
		!inField &&
		(e.ctrlKey || e.metaKey) &&
		e.key.toLowerCase() === "a" &&
		root.contains(t)
	) {
		e.preventDefault();
		for (const f of items.slice(0, BATCH_MAX)) selected.add(f.id);
		allLoaded = items.length > 0;
		render();
	}
});

// ── Selection (CMP-17) ──────────────────────────────────────────────────────

function resetSelection(): void {
	selecting = false;
	selected.clear();
	anchorId = null;
	allLoaded = false;
}

function startSelecting(): void {
	selecting = true;
	render();
	list.querySelector<HTMLInputElement>(".sl-check")?.focus();
}

function stopSelecting(): void {
	resetSelection();
	render();
	selectBtn.focus();
}

/** A click on a row or its box: toggles it; with Shift, marks from the last one clicked. */
function toggle(id: number, range: boolean): void {
	allLoaded = false;
	if (range && anchorId !== null) {
		const a = items.findIndex((x) => x.id === anchorId);
		const b = items.findIndex((x) => x.id === id);
		if (a !== -1 && b !== -1) {
			const [from, to] = a < b ? [a, b] : [b, a];
			for (const f of items.slice(from, to + 1)) selected.add(f.id);
			render();
			return;
		}
	}
	if (selected.has(id)) selected.delete(id);
	else selected.add(id);
	anchorId = id;
	render();
}

// ── Batches ─────────────────────────────────────────────────────────────────

const REASONS: Record<SharedSkipReason, string> = {
	"not-found": "Ya no existe",
	"already-deleted": "Ya estaba eliminado",
	forbidden: "No es de este proyecto",
	"not-deleted": "No estaba eliminado",
	expired: "Venció la ventana para restaurarlo",
	"quota-exceeded": "No hay espacio para restaurarlo",
	"too-recent": "Se subió hace menos de una hora; todavía no se puede borrar del disco",
};
const reasonText = (r: string) => REASONS[r as SharedSkipReason] ?? "No se pudo";

const nameOf = (id: number, from: readonly AcpLibraryItem[]) =>
	from.find((f) => f.id === id)?.name ?? `#${id}`;

/**
 * CMP-18: «Se eliminaron 3 de 5. Estos 2 no:», the skipped ones stay marked.
 * A restore where only room was missing: «3 restaurados. 2 no entran:».
 *
 * «quedan Y» is `freeBytes`, the room left AFTER what was restored — the same
 * for every file left out, by construction: the backend restores greedily
 * from the smallest (shared.ts `restoreMany`), so everything restored comes
 * before everything left out, and none of those changes the room.
 */
function showResult(
	verb: "eliminaron" | "restauraron" | "eliminaron definitivamente",
	asked: number,
	r: SharedBatchResult,
	from: readonly AcpLibraryItem[],
): void {
	if (r.skipped.length === 0) {
		result = null;
		return;
	}
	const n = r.skipped.length;
	const left = typeof r.freeBytes === "number" ? formatBytes(r.freeBytes) : null;
	const sizeOf = (id: number) => from.find((f) => f.id === id)?.size;
	// No room: what it weighs and what is left say why, and what to do.
	const why = (s: SharedBatchResult["skipped"][number]) => {
		const size = sizeOf(s.id);
		if (s.reason === "too-recent" && s.retryAfter) return tooRecentText(s.retryAfter);
		return s.reason === "quota-exceeded" && left !== null && size !== undefined
			? `No hay espacio para restaurarlo (pesa ${formatBytes(size)}, quedan ${left})`
			: reasonText(s.reason);
	};
	const one = r.skipped[0]!;
	const oneSize = sizeOf(one.id);
	const skipped = r.skipped.map((s) => ({ name: nameOf(s.id, from), why: why(s) }));
	const d = r.done.length;
	result =
		asked === 1 && one.reason === "quota-exceeded" && left !== null && oneSize !== undefined
			? {
					text: `No hay espacio para restaurar ${nameOf(one.id, from)} (pesa ${formatBytes(oneSize)}, quedan ${left}). Eliminá otro archivo primero.`,
					skipped: [],
					alert: true,
				}
			: verb === "restauraron" && r.skipped.every((s) => s.reason === "quota-exceeded")
				? {
						text: `${d === 0 ? "Ninguno restaurado" : d === 1 ? "1 restaurado" : `${d} restaurados`}. ${n === 1 ? "1 no entra" : `${n} no entran`}:`,
						skipped,
						alert: asked === 1,
					}
				: {
						text: `Se ${verb} ${d} de ${asked}. ${n === 1 ? "Este no" : `Estos ${n} no`}:`,
						skipped,
						alert: asked === 1,
					};
	if (asked === 1) return;
	selecting = true;
	selected.clear();
	for (const s of r.skipped) if (items.some((f) => f.id === s.id)) selected.add(s.id);
}

/** «… todavía no se puede borrar del disco; probá después de las 14:32». */
export function tooRecentText(retryAfter: string): string {
	const t = new Date(retryAfter);
	if (Number.isNaN(t.getTime())) return reasonText("too-recent");
	const hm = t.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
	return `Se subió hace menos de una hora; se puede borrar del disco después de las ${hm}`;
}

/**
 * Out of the list here (a batch did it): rows, selection, the count and the
 * space. `gone` (a purge) leaves the meter to the re-read: a content another
 * row names stays on disk, so only the server knows what was freed.
 */
function drop(ids: readonly number[], into: "deleted" | "live" | "gone"): void {
	const gone = items.filter((f) => ids.includes(f.id));
	items = items.filter((f) => !ids.includes(f.id));
	for (const id of ids) {
		rows.delete(`${view.deleted ? "d" : "f"}:${id}`);
		selected.delete(id);
	}
	if (total !== null) total = Math.max(0, total - gone.length);
	const bytes = gone.reduce((n, f) => n + f.size, 0);
	if (
		into !== "gone" &&
		typeof space.usedBytes === "number" &&
		typeof space.deletedBytes === "number"
	) {
		space.usedBytes += into === "live" ? bytes : -bytes;
		space.deletedBytes += into === "deleted" ? bytes : -bytes;
	}
}

/**
 * Where the focus goes when rows leave: the next one, else the previous, else
 * the title. A row that stayed (one that failed) is `items[at]`: it keeps it.
 * A deleted row's `.sl-main` is a plain block: its control is «Restaurar».
 */
function focusAfter(at: number): void {
	const next = items[at] ?? items[at - 1];
	const row = next ? list.querySelector(`.sl-row[data-id="${next.id}"]`) : null;
	const control = row?.querySelector<HTMLElement>(
		selecting ? ".sl-check" : view.deleted ? ".sl-restore, .sl-menu" : ".sl-main",
	);
	(next ? control : titleEl)?.focus();
}

function firstIndex(ids: readonly number[]): number {
	const at = ids.map((id) => items.findIndex((f) => f.id === id)).filter((i) => i >= 0);
	return at.length ? Math.min(...at) : 0;
}

async function remove(ids: number[]): Promise<void> {
	const p = pid;
	if (!p || busy || ids.length === 0) return;
	busy = true;
	render();
	const before = items;
	const at = firstIndex(ids);
	let r: SharedBatchResult;
	try {
		r = await acpSharedBatch(p, "delete", ids);
	} catch {
		busy = false;
		render();
		showToast(
			ids.length === 1 ? `No se pudo eliminar ${nameOf(ids[0]!, before)}.` : "No se pudo eliminar.",
			true,
		);
		return;
	}
	busy = false;
	for (const id of r.done) forgetShared(id);
	if (pid !== p) return;
	drop(r.done, "deleted");
	if (r.skipped.length) showResult("eliminaron", ids.length, r, before);
	else if (selecting) resetSelection();
	render();
	if (r.done.length) {
		const done = r.done;
		showToastEx({
			message:
				done.length === 1
					? `${nameOf(done[0]!, before)} eliminado`
					: `${done.length} archivos eliminados`,
			kind: "success",
			durationMs: UNDO_MS,
			action: { label: "Deshacer", run: () => void undo(p, done, before) },
		});
	}
	focusAfter(at);
}

/** «Deshacer»: those ids back, one request; the list is read again. */
async function undo(p: string, ids: number[], from: readonly AcpLibraryItem[]): Promise<void> {
	let r: SharedBatchResult;
	try {
		r = await acpSharedBatch(p, "restore", ids);
	} catch {
		showToast("No se pudo deshacer. Siguen en Eliminados.", true);
		return;
	}
	if (pid !== p) return;
	if (r.skipped.length) showResult("restauraron", ids.length, r, from);
	void load(false);
}

async function restore(ids: number[]): Promise<void> {
	const p = pid;
	if (!p || busy || ids.length === 0) return;
	busy = true;
	render();
	const before = items;
	const at = firstIndex(ids);
	let r: SharedBatchResult;
	try {
		r = await acpSharedBatch(p, "restore", ids);
	} catch {
		busy = false;
		render();
		showToast(
			ids.length === 1
				? `No se pudo restaurar ${nameOf(ids[0]!, before)}.`
				: "No se pudo restaurar.",
			true,
		);
		return;
	}
	busy = false;
	if (pid !== p) return;
	drop(r.done, "live");
	if (r.skipped.length) showResult("restauraron", ids.length, r, before);
	else if (selecting) resetSelection();
	render();
	if (r.done.length)
		showToastEx({
			message:
				r.done.length === 1
					? `${nameOf(r.done[0]!, before)} restaurado`
					: `${r.done.length} archivos restaurados`,
			kind: "success",
		});
	focusAfter(at);
}

// ── «Eliminar definitivamente» (#147: deleted ones, now, never undone) ─────

/**
 * The person chose these files: they leave the disk now (`purge`), not after
 * the window. A danger confirmation that says it cannot be undone and that
 * only the backups keep them; a batch asks for its count («Escribí N»).
 * What was freed is the server's `freedBytes`, never the rows' sizes: a
 * content another file names stays, and one uploaded less than an hour ago
 * keeps its row (`too-recent`). The meter is read again.
 */
async function purge(ids: number[]): Promise<void> {
	const p = pid;
	if (!p || busy || ids.length === 0) return;
	const before = items;
	const at = firstIndex(ids);
	const n = ids.length;
	const bytes = ids.reduce((sum, id) => sum + (before.find((f) => f.id === id)?.size ?? 0), 0);
	const what = n === 1 ? nameOf(ids[0]!, before) : `${n} archivos eliminados`;
	let res: SharedBatchResult | null = null;
	const ok = await confirmDialog({
		title: "Eliminar definitivamente",
		message:
			`Se ${n === 1 ? "borra" : "borran"} del disco ${what} (${formatBytes(bytes)}). ` +
			`No se puede deshacer: ${n === 1 ? "solo queda" : "solo quedan"} en los backups anteriores.`,
		confirmLabel: "Eliminar definitivamente",
		cancelLabel: "Cancelar",
		danger: true,
		...(n > 1
			? { requireText: { expected: String(n), label: `Escribí ${n} para confirmar` } }
			: {}),
		onConfirm: async () => {
			busy = true;
			render();
			try {
				res = await acpSharedBatch(p, "purge", ids);
				return null;
			} catch {
				void load(false);
				return "No se sabe qué se eliminó: ya se volvió a leer la lista.";
			} finally {
				busy = false;
				render();
			}
		},
	});
	const r = res as SharedBatchResult | null;
	if (!ok || !r) return;
	for (const id of r.done) forgetShared(id);
	if (pid !== p) return;
	drop(r.done, "gone");
	if (r.skipped.length) showResult("eliminaron definitivamente", n, r, before);
	else if (selecting) resetSelection();
	render();
	if (r.done.length) showToastEx({ message: purgedText(r), kind: "success" });
	void load(false);
	focusAfter(at);
}

/** «2 archivos eliminados definitivamente · se liberaron 3,4 MB». */
export function purgedText(r: SharedBatchResult): string {
	const d = r.done.length;
	const head =
		d === 1 ? "1 archivo eliminado definitivamente" : `${d} archivos eliminados definitivamente`;
	const freed = r.freedBytes ?? 0;
	const pending = r.pendingBytes ?? 0;
	const tail =
		freed > 0
			? ` · se liberaron ${formatBytes(freed)}`
			: pending > 0
				? ""
				: " · no se liberó espacio: otro archivo tiene el mismo contenido";
	return pending > 0
		? `${head}${tail} · ${formatBytes(pending)} se liberan más tarde`
		: `${head}${tail}`;
}

// ── «Liberar espacio» (always explicit, never scheduled) ───────────────────

async function freeSpace(): Promise<void> {
	const p = pid;
	if (!p || freeBtn.getAttribute("aria-busy") === "true") return;
	const days = space.retentionDays ?? 30;
	freeBtn.setAttribute("aria-busy", "true");
	freeBtn.disabled = true;
	freeBtn.textContent = "Calculando cuánto se puede liberar…";
	let preview: { files: number; bytes: number };
	let kept: Kept;
	try {
		// What it frees, and what it leaves: the deleted ones still inside the
		// window. The person expected the ones just deleted to go (#169).
		const [dry, deleted] = await Promise.all([
			acpSharedCollect(p, true),
			acpSharedLibrary(p, { deleted: true }),
		]);
		preview = dry;
		kept = keptOf(deleted, dry.files);
	} catch {
		showToastEx({
			message: "No se pudo calcular cuánto se puede liberar.",
			kind: "error",
			action: { label: "Reintentar", run: () => void freeSpace() },
		});
		return;
	} finally {
		freeBtn.removeAttribute("aria-busy");
		freeBtn.disabled = false;
		freeBtn.textContent = "Liberar espacio…";
	}
	if (pid !== p) return;
	const keptText = keptLine(kept, days);
	if (preview.files === 0) {
		await alertDialog({
			title: "Liberar espacio",
			message:
				kept.files === 0
					? "No hay nada para liberar: no hay archivos eliminados."
					: `No hay nada para liberar todavía. ${keptText} «Liberar espacio» borra del disco solo lo eliminado hace más de ${days} días.`,
			okLabel: "Cerrar",
		});
		return;
	}
	const n = preview.files;
	const size = formatBytes(preview.bytes);
	let freed: { files: number; bytes: number } | null = null;
	const ok = await confirmDialog({
		title: "Liberar espacio",
		message:
			`Se borran del disco ${n === 1 ? "1 archivo eliminado" : `${n} archivos eliminados`} hace más de ${days} días` +
			`${preview.bytes > 0 ? `: ${size}` : ""}. No se pueden restaurar después. Los backups anteriores los conservan.` +
			(keptText ? ` ${keptText}` : ""),
		confirmLabel: preview.bytes > 0 ? `Liberar ${size}` : "Liberar",
		cancelLabel: "Cancelar",
		danger: true,
		requireText: { expected: String(n), label: `Escribí ${n} para confirmar` },
		onConfirm: async () => {
			try {
				freed = await acpSharedCollect(p, false);
				return null;
			} catch {
				void load(false);
				return "No se sabe qué se liberó: ya se volvió a leer el espacio.";
			}
		},
	});
	const f = freed as { files: number; bytes: number } | null;
	if (!ok || !f) return;
	// What really happened (something may have changed since the preview).
	showToastEx({
		message: `Se liberaron ${formatBytes(f.bytes)} (${f.files === 1 ? "1 archivo" : `${f.files} archivos`})`,
		kind: "success",
	});
	if (pid === p) void load(false);
}

/** The deleted files «Liberar espacio» leaves: still restorable. Dates only when every one was read. */
export interface Kept {
	files: number;
	first: string | null;
	last: string | null;
}

/**
 * From one page of «Eliminados» (unfiltered) and the dry run's count: the
 * page's `total` is every deleted row, the dry run's `files` the expired ones
 * among them. The window's ends come from the rows themselves, so only when
 * the page holds them all (a project with more than a page of deleted files
 * gets the window's length instead of the dates).
 */
export function keptOf(page: AcpSharedPage, expired: number): Kept {
	const files = Math.max(0, (page.total ?? page.items.length) - expired);
	const until = page.items
		.filter((f) => f.restorable !== false && f.restorableUntil)
		.map((f) => f.restorableUntil as string)
		.sort();
	const all = page.nextBefore === null && until.length === files && files > 0;
	return { files, first: all ? until[0]! : null, last: all ? until.at(-1)! : null };
}

/** «3 archivos eliminados todavía se pueden restaurar hasta el 2 ene; no se liberan.» — "" when none. */
export function keptLine(k: Kept, days: number): string {
	if (k.files === 0) return "";
	const one = k.files === 1;
	const head = one
		? "1 archivo eliminado todavía se puede restaurar"
		: `${k.files} archivos eliminados todavía se pueden restaurar`;
	const tail = one ? "no se libera." : "no se liberan.";
	if (!k.first || !k.last) return `${head} (${days} días desde que se eliminó cada uno); ${tail}`;
	const a = libraryDate(k.first, false);
	const b = libraryDate(k.last, false);
	return a === b
		? `${head} hasta el ${a}; ${tail}`
		: `${head} (el primero hasta el ${a}, el último hasta el ${b}); ${tail}`;
}

// ── Rendering ───────────────────────────────────────────────────────────────

function refOf(f: AcpSharedFile): SharedRef {
	return { id: f.id, name: f.name, image: f.mime.startsWith("image/") };
}

/** The list on screen (its filter and order, only what is loaded): the viewer's ‹ ›. */
function loadedRefs(): SharedRef[] {
	return view.deleted ? [] : items.map(refOf);
}

function whoOf(f: AcpSharedFile): string {
	return f.author ? `@${f.author}` : "Vos";
}

function topicOf(f: AcpLibraryItem): string {
	return f.conversationTitle ?? "Sin tema";
}

/** «Eliminado el 2 dic por Vos · se puede restaurar hasta el 1 ene» / «… · venció el 27 nov». */
export function deletedLine(f: AcpLibraryItem): string {
	const by = f.deletedBy ? `@${f.deletedBy}` : "Vos";
	const when = f.deletedAt ? libraryDate(f.deletedAt, false) : "";
	const until = f.restorableUntil ? libraryDate(f.restorableUntil, false) : "";
	const window =
		f.restorable === false
			? `venció el ${until}`
			: until
				? `se puede restaurar hasta el ${until}`
				: "";
	return `Eliminado el ${when} por ${by}${window ? ` · ${window}` : ""}`;
}

/** A phone's line: only the window (« · hasta el 1 ene» / « · venció»); who and when are on a wide screen. */
export function shortDeletedLine(f: AcpLibraryItem): string {
	if (f.restorable === false) return " · venció";
	return f.restorableUntil ? ` · hasta el ${libraryDate(f.restorableUntil, false)}` : "";
}

/**
 * The name, breakable after `_` and before `.` too (`-` already is): at a
 * large text size «Captura_del_boton.png» wraps at a part («…boton» /
 * «.png»), not inside one. A part longer than the line still breaks
 * (`overflow-wrap: break-word`).
 */
function nameEl(name: string): HTMLElement {
	const span = el("span", "sl-name");
	for (const part of name.split(/(?<=_)|(?=\.)/)) {
		if (span.firstChild) span.append(document.createElement("wbr"));
		span.append(part);
	}
	return span;
}

/** The box inside a 44-px label (SPC-3): a tap beside it still ticks it. */
function checkbox(f: AcpLibraryItem): HTMLElement {
	const hit = el("label", "sl-check-hit");
	const cb = el("input", "sl-check");
	cb.type = "checkbox";
	cb.setAttribute("aria-label", `Seleccionar ${f.name}`);
	// No preventDefault: a cancelled click on a checkbox makes the browser put
	// back the old `checked` AFTER this handler, over what render() just set —
	// the box stayed empty while the row was counted (#169, an iPhone).
	cb.addEventListener("click", (e) => toggle(f.id, e.shiftKey));
	hit.append(cb);
	return hit;
}

function face(f: AcpLibraryItem, thumb: boolean): HTMLElement {
	const box = el("span", "sl-face");
	box.setAttribute("aria-hidden", "true");
	const ref = refOf(f);
	if (thumb && ref.image) {
		const img = el("img", "sl-thumb");
		img.alt = "";
		img.hidden = true;
		const ph = el("span", "sl-icon");
		ph.append(fileIcon("image"));
		box.append(img, ph);
		lazyThumb(box, img, ref, (ok) => {
			img.hidden = !ok;
			ph.hidden = ok;
		});
	} else {
		const icon = el("span", "sl-icon");
		icon.append(fileIcon(iconOf(f.name)));
		box.append(icon);
	}
	return box;
}

function rowEl(f: AcpLibraryItem): HTMLElement {
	const li = el("li", "sl-row");
	li.dataset.id = String(f.id);
	const ref = refOf(f);
	const open = el("button", "sl-open sl-main");
	open.type = "button";
	open.dataset.label = ref.image
		? `Ver imagen: ${f.name}`
		: canOpen(ref)
			? `Abrir ${f.name}`
			: `Descargar ${f.name}`;
	const name = nameEl(f.name);
	const kind = el("span", "sl-kind", `${typeLabel(f.name)} · ${formatBytes(f.size)}`);
	const who = el("span", "sl-who", `${whoOf(f)} · ${topicOf(f)}`);
	const date = el("span", "sl-date", libraryDate(f.createdAt));
	// A phone: the facts, then who and where on a line of their own (#186),
	// so the topic — the most useful part — is not what the ellipsis cuts.
	const phone = el(
		"span",
		"sl-line2",
		`${typeLabel(f.name)} · ${formatBytes(f.size)} · ${libraryDate(f.createdAt, false)}`,
	);
	const phoneWhere = el(
		"span",
		"sl-line2 sl-line3",
		f.conversationTitle ? `${whoOf(f)} en «${f.conversationTitle}»` : `${whoOf(f)} · Sin tema`,
	);
	open.append(face(f, true), name, kind, who, date, phone, phoneWhere);
	open.addEventListener("click", (e) => {
		if (selecting) toggle(f.id, e.shiftKey);
		else openShared(ref, open, loadedRefs());
	});
	const menu = el("button", "btn btn-icon sl-menu", "⋯");
	menu.type = "button";
	menu.setAttribute("aria-label", `Acciones de ${f.name}`);
	menu.setAttribute("aria-haspopup", "menu");
	menu.addEventListener("click", () => openMenu(f, menu));
	li.append(checkbox(f), open, menu);
	return li;
}

function deletedRowEl(f: AcpLibraryItem): HTMLElement {
	const li = el("li", "sl-row is-deleted");
	li.dataset.id = String(f.id);
	// Not openable: its content is out of every read until it is restored.
	const main = el("div", "sl-open sl-main");
	main.addEventListener("click", (e) => {
		if (selecting) toggle(f.id, e.shiftKey);
	});
	const name = nameEl(f.name);
	const kind = el("span", "sl-kind", `${typeLabel(f.name)} · ${formatBytes(f.size)}`);
	const line = el("span", "sl-who sl-deleted-line", deletedLine(f));
	const phone = el(
		"span",
		"sl-line2",
		`${typeLabel(f.name)} · ${formatBytes(f.size)}${shortDeletedLine(f)}`,
	);
	main.append(face(f, false), name, kind, line, phone);
	li.append(checkbox(f), main);
	if (f.restorable !== false) {
		const b = button("Restaurar", "btn sm sl-restore", () => void restore([f.id]));
		b.setAttribute("aria-label", `Restaurar ${f.name}`);
		li.append(b);
	}
	const menu = el("button", "btn btn-icon sl-menu", "⋯");
	menu.type = "button";
	menu.setAttribute("aria-label", `Acciones de ${f.name}`);
	menu.setAttribute("aria-haspopup", "menu");
	menu.addEventListener("click", () =>
		openActionMenu({
			title: f.name,
			opener: menu,
			anchor: menu,
			anchorAlign: "end",
			// Irreversible: it asks (CMP-14, hence «…»).
			items: [{ id: "purge", label: "Eliminar definitivamente…", kind: "danger" as const }],
			onPick: () => void purge([f.id]),
		}),
	);
	li.append(menu);
	return li;
}

function openMenu(f: AcpSharedFile, opener: HTMLElement): void {
	const ref = refOf(f);
	const goTo =
		f.conversationId && f.messageId !== null
			? "Ir al mensaje"
			: f.conversationId
				? "Abrir tema"
				: null;
	openActionMenu({
		title: f.name,
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			// Only what «Abrir» shows: not a video (its frame plays it), not a ZIP.
			...(canOpen(ref) ? [{ id: "open", label: "Abrir" }] : []),
			{ id: "download", label: "Descargar" },
			...(goTo ? [{ id: "goto", label: goTo }] : []),
			// Reversible («Deshacer», Eliminados): no confirmation, so no «…» (CMP-14).
			{ id: "delete", label: "Eliminar", kind: "danger" as const, sepBefore: true },
		],
		onPick: (id) => {
			if (id === "open") openShared(ref, opener, loadedRefs());
			else if (id === "download") void downloadShared(ref);
			else if (id === "goto" && f.projectId && f.conversationId)
				openTopicAt(f.projectId, f.conversationId, f.messageId);
			else if (id === "delete") void remove([f.id]);
		},
	});
}

function countText(): string {
	if (status === "loading" && readFor === pid && items.length > 0) return "Buscando…";
	if (status !== "ok" || total === null) return "";
	const n = total === 1 ? "1 archivo" : `${total} archivos`;
	return filtered() ? `${n} con estos filtros` : n;
}

function emptyText(): string {
	if (filtered()) {
		const only = view.q && !view.type && !view.author && !view.topic;
		return only
			? `Ningún archivo coincide con «${view.q}».`
			: "Ningún archivo coincide con estos filtros.";
	}
	return view.deleted
		? "No hay archivos eliminados."
		: "Todavía no hay archivos. Aparecen acá los que adjuntás en un tema y los que comparten los agentes.";
}

function render(): void {
	const p = pid;
	if (!p) return;
	const gone = projectState(p) === "gone";
	const name = projectName(p);
	subEl.title = name ?? "";
	tabFiles.setAttribute("aria-selected", String(!view.deleted));
	tabDeleted.setAttribute("aria-selected", String(view.deleted));
	tabFiles.tabIndex = view.deleted ? -1 : 0;
	tabDeleted.tabIndex = view.deleted ? 0 : -1;
	body.setAttribute("aria-labelledby", view.deleted ? tabDeleted.id : tabFiles.id);
	list.setAttribute("aria-label", view.deleted ? "Archivos eliminados" : "Archivos");
	const meter = readFor === p && !gone ? meterEl(space) : null;
	meterSlot.replaceChildren(...(meter ? [meter] : []));
	meterSlot.hidden = !meter;
	deletedNote.hidden = !view.deleted;
	deletedNoteText.textContent = `Se pueden restaurar durante ${space.retentionDays ?? 30} días. Después, «Liberar espacio» los borra del disco.`;
	renderFilters();
	const count = countText();
	countEl.textContent = count;
	countEl.hidden = count === "";
	// CMP-18: the result in its place, until the next batch or view.
	if (result) {
		const ul = el("ul", "sl-result-list");
		for (const s of result.skipped) ul.append(el("li", undefined, `${s.name} — ${s.why}`));
		const close = button("Cerrar", "acp-link", () => {
			result = null;
			render();
		});
		// One file: an alert (said at once; the focus stays on its row, focusAfter).
		resultEl.setAttribute("role", result.alert ? "alert" : "status");
		resultEl.replaceChildren(
			el("p", "sl-result-text", result.text),
			...(result.skipped.length ? [ul] : []),
			close,
		);
		resultEl.hidden = false;
	} else {
		resultEl.replaceChildren();
		resultEl.hidden = true;
	}

	const shown = gone || readFor !== p ? [] : items;
	const prefix = view.deleted ? "d" : "f";
	syncChildren(
		list,
		shown.map((f) => {
			const key = `${prefix}:${f.id}`;
			let r = rows.get(key);
			if (!r) {
				r = view.deleted ? deletedRowEl(f) : rowEl(f);
				rows.set(key, r);
			}
			const cb = r.querySelector<HTMLInputElement>(".sl-check");
			if (cb) cb.checked = selected.has(f.id);
			r.classList.toggle("is-selected", selecting && selected.has(f.id));
			const main = r.querySelector<HTMLElement>(".sl-main");
			if (main instanceof HTMLButtonElement) {
				// In the selection a row marks (its box is the control); out of it, it opens.
				main.setAttribute("aria-label", main.dataset.label ?? f.name);
				main.tabIndex = selecting ? -1 : 0;
			}
			for (const b of r.querySelectorAll<HTMLButtonElement>(".sl-menu, .sl-restore"))
				b.disabled = busy;
			return r;
		}),
	);
	list.classList.toggle("is-selecting", selecting);
	list.hidden = shown.length === 0;

	selectBtn.hidden = selecting || shown.length === 0;
	selBar.hidden = !selecting;
	if (selecting) {
		const n = selected.size;
		const over = n > BATCH_MAX;
		selCount.textContent = over
			? `Seleccioná hasta ${BATCH_MAX}`
			: n === 0
				? "Ninguno seleccionado"
				: `${n === 1 ? "1 seleccionado" : `${n} seleccionados`}${allLoaded ? " (los cargados)" : ""}`;
		selAction.textContent = view.deleted ? "Restaurar" : "Eliminar";
		selAction.className = view.deleted ? "btn sm" : "btn sm danger";
		selAction.disabled = n === 0 || over || busy;
		selPurge.hidden = !view.deleted;
		selPurge.disabled = selAction.disabled;
		if (busy) selAction.setAttribute("aria-busy", "true");
		else selAction.removeAttribute("aria-busy");
	}

	const say = (text: string, ...acts: HTMLElement[]) => {
		stateEl.replaceChildren(el("p", "sl-note", text), ...acts);
		stateEl.hidden = false;
	};
	stateEl.setAttribute("role", status === "error" ? "alert" : "status");
	if (gone) say("Proyecto no encontrado. No existe o fue archivado.");
	else if (status === "loading" && shown.length === 0) say("Cargando…");
	else if (status === "error" && shown.length === 0)
		say(
			"No se pudo cargar la biblioteca.",
			button("Reintentar", "btn sm", () => void load(false)),
		);
	else if (shown.length === 0)
		say(
			emptyText(),
			...(filtered() ? [button("Quitar filtros", "btn sm", () => clearFilters())] : []),
		);
	else if (moreFailed)
		say(
			"No se pudieron cargar más.",
			button("Reintentar", "btn sm", () => void load(true)),
		);
	else {
		stateEl.hidden = true;
		stateEl.replaceChildren();
	}
	moreBtn.hidden = gone || readFor !== p || nextBefore === null || moreFailed;
	moreBtn.disabled = loadingMore;
	moreBtn.textContent = loadingMore ? "Cargando…" : "Cargar más";
	tools.hidden = gone;
	syncChildren(root, [...(headerInPage ? [libraryHeader] : []), tools, selBar, body]);
}
