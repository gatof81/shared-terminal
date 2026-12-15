// knowledgePage.ts — a project's «Conocimiento» (Etapa 6, #527, ux-detalle
// §1.2–§1.3) at `#/projects/<pid>/knowledge`, the rail's fourth page: what the
// person and the project's agents learned, the project's entries and the
// global ones, newest change first, 50 at a time with «Ver 50 más» (a
// button: it never spends reads by itself, PRF-6). The fixed line says what
// knowledge is NOT: it informs, it never authorises (4.5).
//
// The Biblioteca's shape: a search and four filters that live in the address
// (`?q&scope&author&category&state`, replaceState: a reload keeps them, the
// history does not fill up), folded behind «Filtros · N» on a phone. An
// entry's detail (`…/knowledge/<id>`, pushState) replaces the list in place;
// ‹ comes back to it with its filters (NAV-6).
//
// One read, then frames (PRF-3): an entry written arrives as its list view on
// `/ws/acp` and takes its place (or enters at the top); a purge drops it. A
// failed re-read keeps what was good, under «sin actualizar» (STA-8).

import { watchAcpEvents } from "./acpLive.js";
import {
	acpKnowledgeList,
	type KnowledgeEntry,
	type KnowledgeFilters,
	type KnowledgePage,
} from "./api.js";
import { createDialog } from "./components/dialog.js";
import { showToastEx } from "./components/toast.js";
import { KnowledgeDetailView } from "./knowledgeDetail.js";
import { openKnowledgeForm } from "./knowledgeForm.js";
import {
	CATEGORIES,
	CATEGORY_WORD,
	countText,
	rowDate,
	rowName,
	rowParts,
	STATE_TONE,
	STATE_WORD,
} from "./knowledgeModel.js";
import { projectName } from "./projectDirectory.js";
import {
	KNOWLEDGE_KEYS,
	type KnowledgeRoute,
	navigateProject,
	projectRouteHash,
} from "./router.js";
import { snippetNodes } from "./searchResults.js";
import { button, el, errorState, serverErrorText, stateBox, syncChildren } from "./ui.js";

/** The line no one can close (4.5, R2 of the research). */
export const INFORMS_LINE =
	"El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.";
const SEARCH_WAIT_MS = 250;

// ── Elements ────────────────────────────────────────────────────────────────

export const knowledgeHeader = el("div", "pv-header ps-topic-head pset-head kn-head");
const back = el("a", "btn btn-icon ps-back", "‹");
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Conocimiento");
titleEl.id = "ps-knowledge-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
titles.append(titleEl, subEl);
// «Entrada nueva»: the screen's one primary (CMP-1); «Nueva» on a phone.
const newBtn = el("button", "btn sm primary kn-new");
newBtn.type = "button";
newBtn.setAttribute("aria-label", "Entrada nueva");
newBtn.append(
	el("span", "kn-new-long", "Entrada nueva"),
	el("span", "kn-new-short", "Nueva"),
	el("span", "kn-new-icon", "+"),
);
newBtn.title = "Entrada nueva";
// The page's title is never cut (RSP-3, #528): on a phone at 360 px and
// 125 % «Conocimiento» and «Nueva» do not fit together, so the button falls
// back to «+» only then. Measured with «Nueva» shown, on a change of size
// (the viewport, the text size), never per frame.
function fitHead(): void {
	if (!knowledgeHeader.isConnected) return;
	knowledgeHeader.classList.remove("is-tight");
	if (titleEl.scrollWidth > titleEl.clientWidth) knowledgeHeader.classList.add("is-tight");
}
if (typeof ResizeObserver !== "undefined") {
	let last = "";
	new ResizeObserver(() => {
		const key = `${knowledgeHeader.clientWidth}x${titleEl.offsetHeight}`;
		if (key === last) return;
		last = key;
		fitHead();
	}).observe(knowledgeHeader);
}
newBtn.addEventListener("click", () => {
	if (!pid) return;
	openKnowledgeForm({ mode: { kind: "new", projectId: pid }, opener: newBtn, onSaved: saved });
});
const headActions = el("div", "kn-head-actions");
knowledgeHeader.append(back, titles, headActions);
back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	if (detailId) toList();
	else navigateProject({ projectId: pid }, { replace: true });
});

const root = el("div", "pset kn");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);
const scroller = el("div", "pset-scroll");
const column = el("div", "pset-col kn-col");
scroller.append(column);
const informs = el("p", "kn-informs", INFORMS_LINE);
const staleStrip = el("p", "kn-stale", "Sin actualizar: no se pudo volver a leer.");
staleStrip.setAttribute("role", "status");
const count = el("p", "kn-count");
count.setAttribute("aria-live", "polite");
const list = el("ul", "kn-list");
list.setAttribute("aria-labelledby", titleEl.id);
const foot = el("div", "kn-foot");

// Search and filters (CMP-3: a select with its label).
const filtersRow = el("div", "sl-filters kn-filters");
const search = el("input", "input sl-search kn-search");
search.type = "search";
search.placeholder = "Buscar en el conocimiento…";
search.setAttribute("aria-label", "Buscar en el conocimiento");
search.autocomplete = "off";
const selects = el("div", "sl-selects");
const scopeSel = filterSelect("Ámbito", "scope");
const authorSel = filterSelect("Autor", "author");
const categorySel = filterSelect("Categoría", "category");
const stateSel = filterSelect("Estado", "state");
selects.append(scopeSel.label, authorSel.label, categorySel.label, stateSel.label);
const filtersBtn = button("Filtros", "btn sm sl-filters-btn", () => openFiltersSheet());
const clearBtn = button("Quitar filtros", "acp-link sl-clear", () => clearFilters());
filtersRow.append(search, selects, filtersBtn, clearBtn);
const showOld = button("", "acp-link kn-show-old", () => setView({ state: "all" }));

window.matchMedia?.("(max-width: 768px)").addEventListener?.("change", () => render());

// ── State ───────────────────────────────────────────────────────────────────

type Load = "loading" | "ready" | "error";

let pid: string | null = null;
let headerInPage = true;
let gen = 0;
let load: Load = "loading";
let loadErr: { status: number; message: string } | null = null;
let stale = false;
let entries: KnowledgeEntry[] = [];
let page: Omit<KnowledgePage, "entries"> | null = null;
let more: "idle" | "loading" | "error" = "idle";
let unwatch: (() => void) | null = null;
let view: KnowledgeRoute = {};
/** Superseded and invalidated in the project's scope (for «Ver reemplazadas e invalidadas (N)»). */
let oldCount = 0;
let detailId: number | null = null;
/** The list's scroll, kept while a detail is open (NAV-6). */
let listScroll = 0;
/** A row per entry, kept while its version is the same (syncChildren keeps focus). */
const rows = new Map<number, { version: number; q: string; li: HTMLLIElement }>();
const detail = new KnowledgeDetailView({
	get projectId() {
		return pid ?? "";
	},
	toList: () => toList(),
	actionsChanged: () => paintHead(),
	writable: true,
});

// ── Lifecycle ───────────────────────────────────────────────────────────────

export function knowledgePage(
	projectId: string,
	knowledgeId?: number,
	route?: KnowledgeRoute,
): HTMLElement {
	const want = route ?? {};
	if (pid !== projectId) {
		pid = projectId;
		entries = [];
		page = null;
		rows.clear();
		load = "loading";
		stale = false;
		view = want;
		search.value = view.q ?? "";
		void read(false);
	} else if (!sameView(view, want)) {
		view = want;
		if (document.activeElement !== search) search.value = view.q ?? "";
		void read(false);
	}
	const wasDetail = detailId;
	detailId = knowledgeId ?? null;
	if (detailId) {
		if (wasDetail === null) listScroll = scroller.scrollTop;
		detail.show(detailId);
	} else {
		detail.hide();
	}
	unwatch ??= watchAcpEvents((ev) => {
		if (!pid) return;
		if (ev.type === "open" && !ev.initial) void read(false);
		else if (ev.type === "knowledge") {
			take(ev.knowledge, ev.purged);
			detail.touched(ev.knowledge, ev.purged);
		}
	});
	render();
	if (wasDetail !== null && detailId === null)
		requestAnimationFrame(() => {
			scroller.scrollTop = listScroll;
		});
	else if (detailId !== null && wasDetail !== detailId) scroller.scrollTop = 0;
	return root;
}

export function suspendKnowledge(): void {
	if (pid === null) return;
	pid = null;
	gen++;
	detail.hide();
	unwatch?.();
	unwatch = null;
}

/** The header on a phone goes into the app's header (placeSpace). */
export function placeKnowledgeHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && knowledgeHeader.parentElement === root) knowledgeHeader.remove();
	if (pid) render();
}

function toList(): void {
	if (!pid) return;
	navigateProject({
		projectId: pid,
		page: "knowledge",
		...(filtered() ? { knowledge: view } : {}),
	});
}

/** A save from the form: the list takes it by its frame; elsewhere a toast says where. */
function saved(k: KnowledgeEntry): void {
	if (!pid) return;
	const p = pid;
	if (root.isConnected) {
		take(k);
		return;
	}
	showToastEx({
		message: "Guardado en Conocimiento.",
		action: {
			label: "Ver ›",
			run: () => navigateProject({ projectId: p, page: "knowledge", knowledgeId: k.id }),
		},
	});
}

// ── Filters ─────────────────────────────────────────────────────────────────

const filtered = () => KNOWLEDGE_KEYS.some((k) => view[k]);
const sameView = (a: KnowledgeRoute, b: KnowledgeRoute) =>
	KNOWLEDGE_KEYS.every((k) => (a[k] ?? "") === (b[k] ?? ""));

function setView(patch: Partial<KnowledgeRoute>): void {
	const p = pid;
	if (!p) return;
	const next: KnowledgeRoute = { ...view, ...patch };
	for (const k of KNOWLEDGE_KEYS) if (!next[k]) delete next[k];
	if (sameView(next, view)) return;
	view = next;
	navigateProject(
		{ projectId: p, page: "knowledge", ...(filtered() ? { knowledge: view } : {}) },
		{ replace: true },
	);
	void read(false);
}

function clearFilters(): void {
	search.value = "";
	setView({
		q: undefined,
		scope: undefined,
		author: undefined,
		category: undefined,
		state: undefined,
	});
	search.focus();
}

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
	e.preventDefault();
	e.stopPropagation();
	search.value = "";
	if (searchTimer) clearTimeout(searchTimer);
	searchTimer = null;
	setView({ q: undefined });
});

function filterSelect(name: string, key: keyof KnowledgeRoute) {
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
		scopeSel.select,
		[
			["", "Todos"],
			["project", "Este proyecto"],
			["global", "Global"],
		],
		view.scope ?? "",
	);
	const authors = (page?.authors ?? []).filter((a) => a !== "owner");
	if (view.author && view.author !== "owner" && !authors.includes(view.author))
		authors.push(view.author);
	setOptions(
		authorSel.select,
		[
			["", "Todos"],
			["owner", "Vos"],
			...authors.sort().map((a) => [a, `@${a}`] as [string, string]),
		],
		view.author ?? "",
	);
	setOptions(
		categorySel.select,
		[
			["", "Todas"],
			...CATEGORIES.map(
				(c) =>
					[c, CATEGORY_WORD[c].charAt(0).toUpperCase() + CATEGORY_WORD[c].slice(1)] as [
						string,
						string,
					],
			),
		],
		view.category ?? "",
	);
	setOptions(
		stateSel.select,
		[
			["", "Vigentes y por verificar"],
			["current", "Vigentes"],
			["unverified", "Por verificar"],
			["stale30", "Sin verificar hace más de 30 días"],
			["superseded", "Reemplazadas"],
			["invalidated", "Invalidadas"],
			["all", "Todas"],
		],
		view.state ?? "",
	);
	const active = [view.scope, view.author, view.category, view.state].filter(Boolean).length;
	filtersBtn.textContent = active ? `Filtros · ${active}` : "Filtros";
	clearBtn.hidden = !filtered();
}

/** A phone: the four filters behind one button, in the Biblioteca's sheet. */
function openFiltersSheet(): void {
	const rootEl = el("div", "modal");
	rootEl.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card dialog-card sl-sheet kn-sheet");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", "kn-sheet-title");
	const header = el("div", "modal-header");
	const h2 = el("h2", undefined, "Filtros");
	h2.id = "kn-sheet-title";
	const x = el("button", "modal-close", "×");
	x.type = "button";
	x.setAttribute("aria-label", "Cerrar");
	x.setAttribute("data-close-modal", "");
	header.append(h2, x);
	const sheetBody = el("div", "dialog-body sl-sheet-body");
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
		initialFocus: () => scopeSel.select,
		onClose: () => {
			filtersRow.insertBefore(selects, filtersBtn);
			rootEl.remove();
		},
	});
	d.open(filtersBtn);
}

// ── Reads ───────────────────────────────────────────────────────────────────

const apiFilters = (): KnowledgeFilters => view as KnowledgeFilters;

async function read(next: boolean): Promise<void> {
	const p = pid;
	if (!p) return;
	const g = ++gen;
	if (next) more = "loading";
	render();
	try {
		const wantOld = !next && !view.state;
		const [r, old] = await Promise.all([
			acpKnowledgeList(p, apiFilters(), next ? (page?.next ?? null) : null),
			// «Ver reemplazadas e invalidadas (N)»: only under the default state.
			wantOld ? acpKnowledgeList(p, { ...apiFilters(), state: "all" }).catch(() => null) : null,
		]);
		if (g !== gen) return;
		const { entries: got, ...rest } = r;
		entries = next ? [...entries, ...got.filter((k) => !entries.some((e) => e.id === k.id))] : got;
		page = rest;
		if (old) oldCount = Math.max(0, old.filtered - r.filtered);
		else if (!next) oldCount = 0;
		load = "ready";
		loadErr = null;
		stale = false;
		more = "idle";
	} catch (err) {
		if (g !== gen) return;
		if (next) more = "error";
		else if (load === "ready") stale = true;
		else {
			load = "error";
			const e = err as { status?: number; message?: string };
			loadErr = { status: typeof e.status === "number" ? e.status : 0, message: e.message ?? "" };
		}
	}
	render();
}

/**
 * A frame: a written entry takes its place, or enters at the top when the
 * default view would show it (live, no search or filter: the server decides
 * the rest on the next read); one that stopped being live leaves the default
 * view; a purge drops it. Another project's never enters.
 */
function take(k: KnowledgeEntry | undefined, purged?: { id: number }): void {
	if (load !== "ready" || !page) return;
	if (purged) {
		if (!entries.some((e) => e.id === purged.id)) return;
		entries = entries.filter((e) => e.id !== purged.id);
		page = {
			...page,
			total: Math.max(0, page.total - 1),
			filtered: Math.max(0, page.filtered - 1),
		};
		render();
		return;
	}
	if (!k || (k.projectId !== null && k.projectId !== pid)) return;
	const live = k.state === "current" || k.state === "unverified";
	const at = entries.findIndex((e) => e.id === k.id);
	if (at >= 0) {
		if (!view.state && !live) {
			entries = entries.filter((e) => e.id !== k.id);
			page = { ...page, filtered: Math.max(0, page.filtered - 1) };
			oldCount++;
		} else entries = entries.map((e) => (e.id === k.id ? k : e));
	} else if (live && !filtered()) {
		entries = [k, ...entries];
		page = { ...page, total: page.total + 1, filtered: page.filtered + 1 };
	} else return;
	entries.sort((a, b) =>
		a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : b.id - a.id,
	);
	render();
}

// ── Render ──────────────────────────────────────────────────────────────────

function paintHead(): void {
	if (!pid) return;
	back.href = detailId
		? projectRouteHash({
				projectId: pid,
				page: "knowledge",
				...(filtered() ? { knowledge: view } : {}),
			})
		: projectRouteHash({ projectId: pid });
	const label = detailId ? "Volver a Conocimiento" : "Volver al proyecto";
	// Wide, ‹ shows only in a detail: the way back to the list (NAV-6); the
	// rail beside it is the way out of the page.
	knowledgeHeader.classList.toggle("is-detail", detailId !== null);
	back.setAttribute("aria-label", label);
	back.title = label;
	// A phone's header has no room for «Verificar» beside the title: it goes
	// to a row of the detail (still in view, ux-detalle §1.3); ⋯ stays in the
	// header, 44 px, where it is on a wide screen (#537).
	const phone = window.matchMedia?.("(max-width: 768px)").matches === true;
	syncChildren(
		headActions,
		detailId ? (phone ? [detail.more] : [detail.actions, detail.more]) : [newBtn],
	);
	if (detailId && phone) detail.placeActions(true);
	else detail.placeActions(false);
}

function render(): void {
	if (!pid) return;
	const name = projectName(pid) ?? "";
	if (subEl.textContent !== name) subEl.textContent = name;
	syncChildren(root, [...(headerInPage ? [knowledgeHeader] : []), scroller]);
	paintHead();
	if (detailId) {
		detail.render();
		syncChildren(column, [detail.root]);
		return;
	}
	renderFilters();

	if (load === "loading") {
		column.replaceChildren(informs, filtersRow, stateBox("loading", "Cargando…"));
		return;
	}
	if (load === "error") {
		const status = loadErr?.status ?? 0;
		const text =
			status === 0
				? "No se pudo conectar con el servidor. Reintentá en unos segundos."
				: status === 403
					? "No tenés acceso a este proyecto."
					: serverErrorText(status);
		column.replaceChildren(
			informs,
			errorState(
				"No se pudo leer el conocimiento",
				text,
				() => {
					load = "loading";
					void read(false);
				},
				loadErr?.message,
			),
		);
		return;
	}
	const top: HTMLElement[] = [informs, filtersRow, ...(stale ? [staleStrip] : [])];
	if (entries.length === 0) {
		rows.clear();
		const none =
			filtered() || (page?.total ?? 0) > 0
				? stateBox(
						"empty",
						"Ninguna entrada coincide.",
						...(filtered() ? [button("Quitar filtros", "btn sm", () => clearFilters())] : []),
					)
				: stateBox(
						"empty",
						"Todavía no hay conocimiento en este proyecto. Lo que se guarde acá lo consultan los agentes del proyecto; lo global, los de todos.",
						button("Entrada nueva", "btn sm", () => newBtn.click()),
					);
		column.replaceChildren(...top, none, ...(oldCount && !view.state ? [showOld] : []));
		showOld.textContent = `Ver reemplazadas e invalidadas (${oldCount})`;
		return;
	}
	const shown = page?.filtered ?? entries.length;
	const viewTotal = filtered() ? (page?.total ?? shown) : shown;
	count.textContent = countText(shown, viewTotal, filtered());
	// A row is rebuilt when its version or its match changed (a new search).
	const keep = new Set<number>();
	const lis = entries.map((k) => {
		keep.add(k.id);
		const had = rows.get(k.id);
		const q = JSON.stringify(k.matches ?? null);
		if (had && had.version === k.version && had.q === q) return had.li;
		const li = row(k);
		rows.set(k.id, { version: k.version, q, li });
		return li;
	});
	for (const id of [...rows.keys()]) if (!keep.has(id)) rows.delete(id);
	syncChildren(list, lis);
	renderFoot();
	showOld.textContent = `Ver reemplazadas e invalidadas (${oldCount})`;
	syncChildren(column, [...top, count, list, foot, ...(oldCount && !view.state ? [showOld] : [])]);
}

function renderFoot(): void {
	if (!page?.next) {
		foot.replaceChildren();
		return;
	}
	if (more === "error") {
		foot.replaceChildren(
			el("span", undefined, "No se pudieron cargar más. "),
			button("Reintentar", "btn sm", () => void read(true)),
		);
		return;
	}
	const b = button(
		more === "loading" ? "Cargando…" : "Ver 50 más",
		"btn sm",
		() => void read(true),
	);
	b.disabled = more === "loading";
	if (more === "loading") b.setAttribute("aria-busy", "true");
	foot.replaceChildren(b);
}

/** CMP-11: always two lines; the whole row is the link to the detail. */
function row(k: KnowledgeEntry): HTMLLIElement {
	const li = el("li", "kn-row");
	const a = el("a", "kn-open");
	a.href = projectRouteHash({
		projectId: pid!,
		page: "knowledge",
		knowledgeId: k.id,
		...(filtered() ? { knowledge: view } : {}),
	});
	a.setAttribute("aria-label", rowName(k));
	const line1 = el("span", "kn-line1");
	const title = el("span", "kn-title");
	if (k.matches?.length) title.append(...snippetNodes({ text: k.title, matches: k.matches }));
	else title.textContent = k.title;
	title.title = k.title;
	const date = el("span", "kn-date", rowDate(k));
	line1.append(title, date);
	const line2 = el("span", "kn-line2");
	line2.append(el("span", `chip bare tone-${STATE_TONE[k.state]}`, STATE_WORD[k.state]));
	// « · » glued to what it follows (a no-break space): a wrapped line never
	// starts with the dot.
	for (const part of rowParts(k)) line2.append(" · ", part);
	a.append(line1, line2);
	a.addEventListener("click", (e) => {
		if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		navigateProject({
			projectId: pid,
			page: "knowledge",
			knowledgeId: k.id,
			...(filtered() ? { knowledge: view } : {}),
		});
	});
	li.append(a);
	return li;
}
