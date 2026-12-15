// knowledgePage.ts — a project's «Conocimiento» (Etapa 6, #527, ux-detalle
// §1.2) at `#/projects/<pid>/knowledge`, the rail's fourth page: what the
// person and the project's agents learned, the project's entries and the
// global ones, newest change first, 50 at a time with «Ver 50 más» (a
// button: it never spends reads by itself, PRF-6). The fixed line says what
// knowledge is NOT: it informs, it never authorises (4.5).
//
// One read, then frames (PRF-3): an entry written arrives as its list view on
// `/ws/acp` and takes its place (or enters at the top); a purge drops it. A
// failed re-read keeps what was good, under «sin actualizar» (STA-8).

import { watchAcpEvents } from "./acpLive.js";
import { acpKnowledgeList, type KnowledgeEntry, type KnowledgePage } from "./api.js";
import { countText, rowDate, rowName, rowParts, STATE_TONE, STATE_WORD } from "./knowledgeModel.js";
import { projectName } from "./projectDirectory.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { button, el, errorState, serverErrorText, stateBox, syncChildren } from "./ui.js";

/** The line no one can close (4.5, R2 of the research). */
export const INFORMS_LINE =
	"El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.";

// ── Elements ────────────────────────────────────────────────────────────────

export const knowledgeHeader = el("div", "pv-header ps-topic-head pset-head kn-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Conocimiento");
titleEl.id = "ps-knowledge-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
titles.append(titleEl, subEl);
knowledgeHeader.append(back, titles);
back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid }, { replace: true });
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
const list = el("ul", "kn-list");
list.setAttribute("aria-labelledby", titleEl.id);
const foot = el("div", "kn-foot");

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
/** A row per entry, kept while its version is the same (syncChildren keeps focus). */
const rows = new Map<number, { version: number; li: HTMLLIElement }>();

// ── Lifecycle ───────────────────────────────────────────────────────────────

export function knowledgePage(projectId: string): HTMLElement {
	if (pid !== projectId) {
		pid = projectId;
		back.href = projectRouteHash({ projectId });
		entries = [];
		page = null;
		rows.clear();
		load = "loading";
		stale = false;
		void read(false);
	}
	unwatch ??= watchAcpEvents((ev) => {
		if (!pid) return;
		if (ev.type === "open" && !ev.initial) void read(false);
		else if (ev.type === "knowledge") take(ev.knowledge, ev.purged);
	});
	render();
	return root;
}

export function suspendKnowledge(): void {
	if (pid === null) return;
	pid = null;
	gen++;
	unwatch?.();
	unwatch = null;
}

/** The header on a phone goes into the app's header (placeSpace). */
export function placeKnowledgeHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && knowledgeHeader.parentElement === root) knowledgeHeader.remove();
	if (pid) render();
}

// ── Reads ───────────────────────────────────────────────────────────────────

async function read(next: boolean): Promise<void> {
	const p = pid;
	if (!p) return;
	const g = ++gen;
	if (next) more = "loading";
	render();
	try {
		const r = await acpKnowledgeList(p, {}, next ? (page?.next ?? null) : null);
		if (g !== gen) return;
		const { entries: got, ...rest } = r;
		entries = next ? [...entries, ...got.filter((k) => !entries.some((e) => e.id === k.id))] : got;
		page = rest;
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
 * A frame: a written entry takes its place, or enters at the top when it is
 * new and live (the default view shows current and unverified); one that
 * stopped being live leaves; a purge drops it. Another project's never enters.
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
		entries = live
			? entries.map((e) => (e.id === k.id ? k : e))
			: entries.filter((e) => e.id !== k.id);
		if (!live) page = { ...page, filtered: Math.max(0, page.filtered - 1) };
	} else if (live) {
		entries = [k, ...entries];
		page = { ...page, total: page.total + 1, filtered: page.filtered + 1 };
	} else return;
	entries.sort((a, b) =>
		a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : b.id - a.id,
	);
	render();
}

// ── Render ──────────────────────────────────────────────────────────────────

function render(): void {
	if (!pid) return;
	const name = projectName(pid) ?? "";
	if (subEl.textContent !== name) subEl.textContent = name;
	syncChildren(root, [...(headerInPage ? [knowledgeHeader] : []), scroller]);

	if (load === "loading") {
		column.replaceChildren(informs, stateBox("loading", "Cargando…"));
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
	if (entries.length === 0) {
		column.replaceChildren(
			informs,
			stateBox(
				"empty",
				"Todavía no hay conocimiento en este proyecto. Lo que se guarde acá lo consultan los agentes del proyecto; lo global, los de todos.",
			),
		);
		rows.clear();
		return;
	}
	// The view's own count (the default view is the live entries; the
	// superseded and invalidated are not «entries» of it).
	const shown = page?.filtered ?? entries.length;
	count.textContent = countText(shown, shown, false);
	const keep = new Set<number>();
	const lis = entries.map((k) => {
		keep.add(k.id);
		const had = rows.get(k.id);
		if (had && had.version === k.version) return had.li;
		const li = row(k);
		rows.set(k.id, { version: k.version, li });
		return li;
	});
	for (const id of [...rows.keys()]) if (!keep.has(id)) rows.delete(id);
	syncChildren(list, lis);
	renderFoot();
	syncChildren(column, [informs, ...(stale ? [staleStrip] : []), count, list, foot]);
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
	a.href = projectRouteHash({ projectId: pid!, page: "knowledge", knowledgeId: k.id });
	a.setAttribute("aria-label", rowName(k));
	const line1 = el("span", "kn-line1");
	const title = el("span", "kn-title", k.title);
	title.title = k.title;
	const date = el("span", "kn-date", rowDate(k));
	line1.append(title, date);
	const line2 = el("span", "kn-line2");
	line2.append(el("span", `chip bare tone-${STATE_TONE[k.state]}`, STATE_WORD[k.state]));
	// « · » glued to what it follows (a no-break space): a wrapped line never
	// starts with the dot.
	for (const part of rowParts(k)) line2.append("\u00a0· ", part);
	a.append(line1, line2);
	a.addEventListener("click", (e) => {
		if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		navigateProject({ projectId: pid, page: "knowledge", knowledgeId: k.id });
	});
	li.append(a);
	return li;
}
