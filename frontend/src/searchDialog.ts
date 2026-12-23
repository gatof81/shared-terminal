// searchDialog.ts — the global search (#147, design #141 §1): a dialog
// (CMP-4), not a page — opening and closing changes nothing behind it, and
// it never touches the terminal's box (INV-1: `inert`, no layout change).
// Opened by the header's lupa, Ctrl/⌘+K (except Ctrl+K with the focus in the
// terminal on Linux/Windows: the shell's) or `/` out of a field.
//
// The field is a combobox over a grouped listbox (A11Y-10): ↑↓ walk every
// result across the groups, Inicio/Fin the first/last, Enter opens,
// «Ver N más» is one more option (Enter loads the group's next page in
// place and the focus goes to its first new result), Escape empties the
// field, then closes. Groups always in the order Temas · Tareas · Mensajes ·
// Archivos, an empty one not drawn; each newest first (the backend's order).
// A stale answer is dropped by generation. Snippets: bold nodes built from
// the backend's ranges on the original text (searchResults.ts).
//
// «Guardados ›» (the empty state) shows the saved list in the same dialog,
// filtered by the same project selector.

import {
	acpSearch,
	acpSearchMore,
	type KnowledgeCategory,
	type SavedMessage,
	type SearchFile,
	type SearchGroup,
	type SearchGroupName,
	type SearchKnowledge,
	type SearchMessage,
	type SearchResults,
	type SearchTask,
	type SearchTopic,
} from "./api.js";
import { createDialog, type Dialog } from "./components/dialog.js";
import { fileIcon } from "./fileIcons.js";
import { formatBytes, libraryDate } from "./format.js";
import { authorText, CATEGORY_WORD, STATE_TONE, STATE_WORD } from "./knowledgeModel.js";
import { isPersonalSpace, MANAGER_LABEL } from "./personalSpace.js";
import { currentProject, projects } from "./projectDirectory.js";
import { navigateProject, readProjectRoute } from "./router.js";
import { SavedList } from "./savedList.js";
import { agentAvatar } from "./searchAvatar.js";
import { countText, messageMeta, snippetNodes, who } from "./searchResults.js";
import { iconOf } from "./sharedMedia.js";
import type { SharedRef } from "./sharedRefs.js";
import { typeLabel } from "./sharedRefs.js";
import { canOpen, downloadShared, openShared } from "./sharedViewer.js";
import { STATUS } from "./taskModel.js";
import { button, el, swallowFollowUpPress } from "./ui.js";

export const SEARCH_MIN = 2;
const SEARCH_WAIT_MS = 250;
// Knowledge after Tasks: curated text weighs more than a loose message (ux-detalle §3).
const GROUPS: readonly SearchGroupName[] = ["topics", "tasks", "knowledge", "messages", "files"];
const GROUP_LABEL: Record<SearchGroupName, string> = {
	topics: "Temas",
	tasks: "Tareas",
	knowledge: "Conocimiento",
	messages: "Mensajes",
	files: "Archivos",
};
const MORE_PAGE = 10;

/** A message out of any topic (the Archive, a direct one): where the app shows it. */
export interface SearchHooks {
	openArchived: (t: {
		id: number;
		projectId: string | null;
		conversationId: string | null;
		agent: string;
	}) => void;
}
let hooks: SearchHooks | null = null;
export function configureSearch(h: SearchHooks): void {
	hooks = h;
}

// ── State ───────────────────────────────────────────────────────────────────

type GroupState<T> = SearchGroup<T> & {
	firstTotal: number;
	more: "idle" | "loading" | "error";
	/** The index of the first result a «Ver más» brought (the focus goes there). */
	focusFrom: number | null;
};
type Results = { [K in SearchGroupName]: GroupState<SearchResults[K]["items"][number]> };

let dialog: Dialog | null = null;
let root: HTMLElement | null = null;
const input = el("input", "input search-input");
const listbox = el("div", "search-results");
const statusEl = el("div", "visually-hidden");
const lineEl = el("div", "search-line");
const projectSel = el("select", "search-project");
const archivedBox = el("input");
const knowledgeAllBox = el("input");
const bodyEl = el("div", "search-body");
const filtersEl = el("div", "search-filters");
const filtersToggle = el("button", "search-filters-toggle", "Filtros");
let mode: "search" | "saved" = "search";
let results: Results | null = null;
let shownQuery = "";
let state: "idle" | "loading" | "ready" | "error" = "idle";
let errorText = "";
let gen = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let active = -1;
let options: Array<{ el: HTMLElement; run: () => void }> = [];
const saved = new SavedList((m) => openSaved(m));

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

// ── Opening ─────────────────────────────────────────────────────────────────

export function openSearch(opener?: Element | null): void {
	build();
	if (dialog!.isOpen()) {
		input.focus();
		return;
	}
	mode = "search";
	fillProjects();
	// From a project: that project chosen (the person can pick «Todos»).
	const here = readProjectRoute()?.projectId ?? currentProject();
	// Only a project of the list: the Manager's space is no option (ux-manager §11.1).
	projectSel.value = here && projects().some((p) => p.projectId === here) ? here : "";
	render();
	dialog!.open(opener ?? document.activeElement);
	input.select();
	if (input.value.trim().length >= SEARCH_MIN) void run();
}

function scope(): { projectId: string | null; archived: boolean; knowledgeAll: boolean } {
	return {
		projectId: projectSel.value || null,
		archived: archivedBox.checked,
		knowledgeAll: knowledgeAllBox.checked,
	};
}

function fillProjects(): void {
	const keep = projectSel.value;
	projectSel.replaceChildren(new Option("Todos", ""));
	for (const p of projects()) projectSel.append(new Option(p.name, p.projectId));
	projectSel.value = [...projectSel.options].some((o) => o.value === keep) ? keep : "";
}

function build(): void {
	if (root) return;
	root = el("div", "modal search-modal");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card search-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", "search-title");
	const head = el("div", "modal-header search-head");
	const title = el("h2", undefined, "Buscar");
	title.id = "search-title";
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar la búsqueda");
	close.setAttribute("data-close-modal", "");
	head.append(title, close);

	const field = el("div", "search-field");
	const lens = el("span", "search-lens");
	lens.append(fileIcon("search"));
	input.type = "search";
	input.placeholder = "Buscar mensajes, temas, tareas y archivos";
	input.autocomplete = "off";
	input.spellcheck = false;
	input.setAttribute("aria-label", "Buscar");
	input.setAttribute("role", "combobox");
	input.setAttribute("aria-autocomplete", "list");
	input.setAttribute("aria-expanded", "false");
	listbox.id = "search-listbox";
	listbox.setAttribute("role", "listbox");
	listbox.setAttribute("aria-label", "Resultados");
	input.setAttribute("aria-controls", listbox.id);
	// A phone's sheet: «Cancelar» at the field's right, not the ×.
	const cancel = el("button", "search-cancel", "Cancelar");
	cancel.type = "button";
	cancel.setAttribute("data-close-modal", "");
	field.append(lens, input, cancel);

	const projLabel = el("label", "search-filter");
	projLabel.append(el("span", undefined, "Proyecto:"), projectSel);
	const archLabel = el("label", "search-filter dialog-check");
	archivedBox.type = "checkbox";
	archLabel.append(
		archivedBox,
		el("span", undefined, "Incluir el Archivo y los proyectos archivados"),
	);
	const knowledgeLabel = el("label", "search-filter dialog-check");
	knowledgeAllBox.type = "checkbox";
	knowledgeLabel.append(
		knowledgeAllBox,
		el("span", undefined, "Incluir reemplazadas e invalidadas"),
	);
	filtersEl.id = "search-filters";
	filtersEl.append(projLabel, archLabel, knowledgeLabel);
	filtersToggle.type = "button";
	filtersToggle.setAttribute("aria-controls", filtersEl.id);
	filtersToggle.setAttribute("aria-expanded", "false");
	filtersToggle.addEventListener("click", () => {
		const open = filtersToggle.getAttribute("aria-expanded") !== "true";
		filtersToggle.setAttribute("aria-expanded", String(open));
		filtersEl.classList.toggle("is-open", open);
	});
	statusEl.setAttribute("role", "status");
	card.append(head, field, filtersToggle, filtersEl, lineEl, bodyEl, statusEl);
	root.append(backdrop, card);
	document.body.append(root);
	dialog = createDialog(root, {
		history: true,
		initialFocus: () => input,
		onClose: () => {
			gen++;
			if (timer !== null) clearTimeout(timer);
			timer = null;
			saved.hide();
		},
	});

	input.addEventListener("input", schedule);
	input.addEventListener("keydown", onKey);
	projectSel.addEventListener("change", () => {
		if (mode === "saved") saved.show(projectSel.value || null);
		else void run();
	});
	archivedBox.addEventListener("change", () => void run());
	knowledgeAllBox.addEventListener("change", () => void run());
}

// ── Searching ───────────────────────────────────────────────────────────────

function schedule(): void {
	if (mode === "saved") {
		mode = "search";
		saved.hide();
	}
	if (timer !== null) clearTimeout(timer);
	timer = null;
	if (input.value.trim().length < SEARCH_MIN) {
		gen++;
		results = null;
		state = "idle";
		render();
		return;
	}
	timer = setTimeout(() => void run(), SEARCH_WAIT_MS);
}

async function run(): Promise<void> {
	if (timer !== null) clearTimeout(timer);
	timer = null;
	const q = input.value.trim();
	if (q.length < SEARCH_MIN || mode !== "search") return;
	const my = ++gen;
	state = "loading";
	render();
	try {
		const r = await acpSearch(q, scope());
		if (my !== gen) return;
		const g = <K extends SearchGroupName>(k: K) => ({
			...r[k],
			firstTotal: r[k].total,
			more: "idle" as const,
			focusFrom: null,
		});
		results = {
			topics: g("topics"),
			tasks: g("tasks"),
			knowledge: g("knowledge"),
			messages: g("messages"),
			files: g("files"),
		} as Results;
		shownQuery = q;
		state = "ready";
		active = -1;
		render();
		const shown = GROUPS.filter((k) => results![k].items.length > 0);
		const total = shown.reduce((n, k) => n + results![k].firstTotal, 0);
		statusEl.textContent =
			total === 0 ? `Nada coincide con «${q}».` : countText(total, shown.length);
	} catch (err) {
		if (my !== gen) return;
		state = "error";
		errorText = (err as Error).message;
		render();
		statusEl.textContent = "No se pudo buscar.";
	}
}

async function more(k: SearchGroupName): Promise<void> {
	const g = results?.[k];
	if (!g?.next || g.more === "loading") return;
	const my = gen;
	g.more = "loading";
	render();
	try {
		const page = await acpSearchMore(shownQuery, scope(), k, g.next, MORE_PAGE);
		if (my !== gen || results?.[k] !== g) return;
		g.focusFrom = g.items.length;
		(g.items as unknown[]).push(...page.items);
		g.next = page.next;
		g.more = "idle";
	} catch {
		if (my !== gen) return;
		g.more = "error";
	}
	render();
	// The focus goes to the first new result.
	if (g.focusFrom !== null) {
		const i = options.findIndex((o) => o.el.dataset.key === `${k}:${g.focusFrom}`);
		g.focusFrom = null;
		if (i >= 0) setActive(i);
	}
}

// ── Keyboard ────────────────────────────────────────────────────────────────

function onKey(e: KeyboardEvent): void {
	if (e.key === "Escape") {
		// Two steps: the text, then the dialog (dialog.ts closes it).
		if (input.value !== "") {
			e.preventDefault();
			e.stopPropagation();
			input.value = "";
			schedule();
		}
		return;
	}
	if (mode !== "search" || options.length === 0) return;
	const last = options.length - 1;
	if (e.key === "ArrowDown") setActive(active >= last ? 0 : active + 1);
	else if (e.key === "ArrowUp") setActive(active <= 0 ? last : active - 1);
	else if (e.key === "Home" && active >= 0) setActive(0);
	else if (e.key === "End" && active >= 0) setActive(last);
	else if (e.key === "Enter" && active >= 0) options[active]!.run();
	else return;
	e.preventDefault();
}

function setActive(i: number): void {
	options[active]?.el.setAttribute("aria-selected", "false");
	active = i;
	const o = options[i];
	if (!o) {
		input.removeAttribute("aria-activedescendant");
		return;
	}
	o.el.setAttribute("aria-selected", "true");
	input.setAttribute("aria-activedescendant", o.el.id);
	o.el.scrollIntoView({ block: "nearest" });
}

// ── Opening a result ────────────────────────────────────────────────────────

function go(fn: () => void): void {
	dialog?.close();
	fn();
}

function openTopic(t: SearchTopic): void {
	go(() => navigateProject({ projectId: t.projectId, page: "conversation", conversationId: t.id }));
}

function openTask(t: SearchTask): void {
	go(() => navigateProject({ projectId: t.projectId, page: "tasks", taskId: t.id }));
}

/**
 * An entry opens in its project's page; a global one in the project searched
 * from or, without one, the first active project (ux-detalle §3).
 */
function openKnowledge(k: SearchKnowledge): void {
	const pid = k.projectId ?? (projectSel.value || null) ?? projects()[0]?.projectId ?? null;
	if (!pid) return;
	go(() => navigateProject({ projectId: pid, page: "knowledge", knowledgeId: k.id }));
}

function openMessage(m: {
	id: number;
	projectId: string | null;
	conversationId: string | null;
	from: string | null;
	to: string | null;
}): void {
	go(() => {
		if (m.projectId && m.conversationId)
			navigateProject({
				projectId: m.projectId,
				page: "conversation",
				conversationId: m.conversationId,
				messageId: m.id,
			});
		else
			hooks?.openArchived({
				id: m.id,
				projectId: m.projectId,
				conversationId: m.conversationId,
				agent: (m.from === "owner" ? m.to : m.from) ?? "",
			});
	});
}

/** A saved message, from either list (the dialog's, a project's page). */
export function openSaved(m: SavedMessage): void {
	openMessage({
		id: m.messageId,
		projectId: m.projectId,
		conversationId: m.conversationId,
		from: m.from,
		to: m.to,
	});
}

function fileRef(f: SearchFile): SharedRef {
	return { id: f.id, name: f.name.text, image: f.mime.startsWith("image/") };
}

function openFile(f: SearchFile, opener: HTMLElement): void {
	const ref = fileRef(f);
	// The files the search found (what is loaded of them): the viewer's ‹ ›.
	const siblings = results?.files.items.map(fileRef) ?? [];
	go(() => {
		if (canOpen(ref)) openShared(ref, opener, siblings);
		else void downloadShared(ref);
	});
}

// ── Rendering ───────────────────────────────────────────────────────────────

function render(): void {
	const typed = input.value.trim().length >= SEARCH_MIN;
	options = [];
	if (mode === "saved") {
		input.setAttribute("aria-expanded", "false");
		input.removeAttribute("aria-activedescendant");
		const back = button("‹ Buscar", "search-link", () => {
			mode = "search";
			saved.hide();
			render();
			input.focus();
		});
		lineEl.replaceChildren(el("h3", "search-saved-title", "Guardados"), back);
		bodyEl.replaceChildren(saved.root);
		return;
	}
	if (!typed || state === "idle") {
		input.setAttribute("aria-expanded", "false");
		lineEl.replaceChildren();
		const intro = el("div", "search-intro");
		intro.append(
			el(
				"p",
				undefined,
				"Busca en los mensajes, temas, tareas y nombres de archivos de tus proyectos activos.",
			),
			button("Guardados ›", "search-link", () => {
				mode = "saved";
				saved.show(projectSel.value || null);
				render();
			}),
		);
		bodyEl.replaceChildren(intro);
		return;
	}
	if (state === "error") {
		input.setAttribute("aria-expanded", "false");
		lineEl.replaceChildren();
		const box = el("div", "search-state is-error");
		const p = el("p", undefined, "No se pudo buscar.");
		p.title = errorText;
		box.append(
			p,
			button("Reintentar", "btn sm", () => void run()),
		);
		bodyEl.replaceChildren(box);
		return;
	}
	if (state === "loading" && !results) {
		input.setAttribute("aria-expanded", "false");
		lineEl.replaceChildren();
		bodyEl.replaceChildren(el("p", "search-state", "Buscando…"));
		return;
	}
	const r = results!;
	const shown = GROUPS.filter((k) => r[k].items.length > 0);
	if (shown.length === 0) {
		input.setAttribute("aria-expanded", "false");
		lineEl.replaceChildren(state === "loading" ? "Buscando…" : "");
		const box = el("div", "search-state");
		box.append(el("p", undefined, `Nada coincide con «${shownQuery}» en tus proyectos activos.`));
		if (!archivedBox.checked)
			box.append(
				button("Buscar también en el Archivo y los proyectos archivados", "search-link", () => {
					archivedBox.checked = true;
					void run();
				}),
			);
		bodyEl.replaceChildren(box);
		return;
	}
	// Results seen while a newer search runs stay, with «Buscando…» on the line (STA-6).
	lineEl.replaceChildren(state === "loading" ? "Buscando…" : "");
	const groups: HTMLElement[] = [];
	for (const k of shown) groups.push(groupEl(k, r[k]));
	listbox.replaceChildren(...groups);
	bodyEl.replaceChildren(listbox);
	input.setAttribute("aria-expanded", "true");
	if (active >= options.length) active = -1;
	if (active >= 0) setActive(active);
	else input.removeAttribute("aria-activedescendant");
}

function groupEl<K extends SearchGroupName>(k: K, g: Results[K]): HTMLElement {
	const box = el("div", "search-group");
	box.setAttribute("role", "group");
	box.setAttribute("aria-label", GROUP_LABEL[k]);
	const head = el("div", "search-group-head");
	head.setAttribute("aria-hidden", "true");
	const count =
		g.firstTotal < 0
			? ""
			: g.totalCapped
				? `más de ${g.firstTotal} resultados`
				: g.firstTotal === 1
					? "1 resultado"
					: `${g.firstTotal} resultados`;
	head.append(
		el("span", "search-group-name", GROUP_LABEL[k]),
		el("span", "search-group-count", count),
	);
	box.append(head);
	(g.items as unknown[]).forEach((item, i) => {
		box.append(option(`${k}:${i}`, resultEl(k, item), (opt) => openResult(k, item, opt)));
	});
	if (g.next) {
		const left = g.firstTotal > 0 ? Math.max(0, g.firstTotal - g.items.length) : 0;
		const label =
			g.more === "loading"
				? "Cargando…"
				: g.more === "error"
					? "No se pudieron cargar más. Reintentar"
					: left > 0
						? `Ver ${Math.min(left, MORE_PAGE)} más`
						: "Ver más";
		const o = option(`${k}:more`, el("span", "search-more", label), () => void more(k));
		o.classList.add("is-more");
		if (g.more === "error") o.classList.add("is-error");
		box.append(o);
	}
	if (g.scanCapped)
		box.append(el("p", "search-note", "Solo se buscó en los más recientes de este grupo."));
	return box;
}

function option(key: string, content: HTMLElement, run: (opt: HTMLElement) => void): HTMLElement {
	const o = el("div", "search-option");
	o.id = `search-opt-${options.length}`;
	o.dataset.key = key;
	o.setAttribute("role", "option");
	o.setAttribute("aria-selected", "false");
	o.append(content);
	const index = options.length;
	// The field keeps the focus (combobox): a pointer picks without blurring it.
	o.addEventListener("mousedown", (e) => e.preventDefault());
	o.addEventListener("click", (e) => {
		setActive(index);
		swallowFollowUpPress(e);
		run(o);
	});
	options.push({ el: o, run: () => run(o) });
	return o;
}

function openResult(k: SearchGroupName, item: unknown, opener: HTMLElement): void {
	if (k === "topics") openTopic(item as SearchTopic);
	else if (k === "tasks") openTask(item as SearchTask);
	else if (k === "knowledge") openKnowledge(item as SearchKnowledge);
	else if (k === "messages") openMessage(item as SearchMessage);
	else openFile(item as SearchFile, opener);
}

/** Where a result is: its project's name, and the Manager's space by what it is (ux-manager §2). */
function placeName(projectId: string | null | undefined, name: string | null): string | null {
	return isPersonalSpace(projectId) ? MANAGER_LABEL : name;
}

function resultEl(k: SearchGroupName, item: unknown): HTMLElement {
	const row = el("div", `search-row is-${k}`);
	const text = el("div", "search-row-text");
	const title = el("span", "search-row-title");
	const meta = el("span", "sr-meta");
	if (k === "topics") {
		const t = item as SearchTopic;
		title.append(...snippetNodes(t.title));
		meta.textContent = [placeName(t.projectId, t.projectName), libraryDate(t.lastActivityAt, false)]
			.concat(t.archived ? ["archivado"] : [])
			.join(" · ");
		text.append(title, meta);
		row.append(text);
	} else if (k === "tasks") {
		const t = item as SearchTask;
		title.append(...snippetNodes(t.title));
		meta.textContent = [t.blocked ? "bloqueada" : STATUS[t.status].toLowerCase(), t.projectName]
			.concat(t.archived ? ["archivado"] : [])
			.join(" · ");
		text.append(title, meta);
		row.append(text);
	} else if (k === "knowledge") {
		const kn = item as SearchKnowledge;
		title.append(...snippetNodes(kn.title));
		meta.append(el("span", `chip bare tone-${STATE_TONE[kn.state]}`, STATE_WORD[kn.state]));
		const parts = [
			CATEGORY_WORD[kn.category as KnowledgeCategory] ?? kn.category,
			kn.scope === "global" ? "global" : (kn.projectName ?? ""),
			authorText(kn),
			libraryDate(kn.updatedAt, false),
			...(kn.archived ? ["archivado"] : []),
		].filter(Boolean);
		for (const p of parts) meta.append("\u00a0· ", p);
		text.append(title, meta);
		// The words only in the text: one line of it, with the match.
		if (kn.snippet) {
			const snip = el("span", "sr-snippet search-kn-snippet");
			snip.append(...snippetNodes(kn.snippet));
			text.append(snip);
		}
		row.append(text);
	} else if (k === "messages") {
		const m = item as SearchMessage;
		// The words matched may be the agent's answer: then its author is the agent.
		const author = m.in === "result" ? m.to : m.from;
		meta.textContent = messageMeta({
			author: who(author),
			other: who(m.from === "owner" ? m.to : m.from),
			conversationTitle: m.conversationTitle,
			conversationId: m.conversationId,
			projectName: placeName(m.projectId, m.projectName),
			createdAt: m.createdAt,
			archived: m.archived,
		});
		const snip = el("span", "sr-snippet");
		snip.append(...snippetNodes(m.snippet));
		text.append(meta, snip);
		row.append(agentAvatar(author), text);
	} else {
		const f = item as SearchFile;
		const icon = el("span", "search-file-icon");
		icon.append(fileIcon(iconOf(f.name.text)));
		title.append(...snippetNodes(f.name));
		meta.textContent = [
			typeLabel(f.name.text),
			formatBytes(f.size),
			f.author ? `@${f.author}` : "Vos",
			...(f.conversationTitle ? [`«${f.conversationTitle}»`] : []),
			...(f.archived ? ["archivado"] : []),
		].join(" · ");
		text.append(title, meta);
		row.append(icon, text);
	}
	return row;
}

// ── Shortcuts ───────────────────────────────────────────────────────────────

/** The terminal has the focus (xterm's hidden textarea): Ctrl+K is the shell's. */
function inTerminal(t: EventTarget | null): boolean {
	return t instanceof Element && t.closest(".xterm") !== null;
}

function inField(t: EventTarget | null): boolean {
	return (
		t instanceof HTMLElement &&
		(t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || inTerminal(t))
	);
}

let wired = false;
/** The header's lupa and the shortcuts (main.ts, once signed in). */
export function startSearch(isOn: () => boolean): void {
	const btn = document.getElementById("search-btn");
	btn?.setAttribute("aria-label", isMac ? "Buscar (⌘K)" : "Buscar (Ctrl+K)");
	if (btn) btn.title = btn.getAttribute("aria-label") ?? "Buscar";
	if (wired) return;
	wired = true;
	btn?.addEventListener("click", () => openSearch(btn));
	document.addEventListener("keydown", (e) => {
		if (!isOn() || e.defaultPrevented || e.altKey) return;
		const k = e.key.toLowerCase();
		// ⌘K on a Mac never reaches the terminal; Ctrl+K elsewhere does, unless
		// the focus is outside it (INV-3: nothing takes the terminal's keys).
		const combo = k === "k" && !e.shiftKey && (isMac ? e.metaKey : e.ctrlKey && !e.metaKey);
		if (combo && (isMac || !inTerminal(e.target))) {
			e.preventDefault();
			openSearch(btn);
			return;
		}
		if (e.key === "/" && !e.ctrlKey && !e.metaKey && !inField(e.target) && !dialogOpen()) {
			e.preventDefault();
			openSearch(btn);
		}
	});
}

function dialogOpen(): boolean {
	return document.querySelector(".modal.open") !== null;
}

/** Signed out: nothing of the last account's search stays. */
export function resetSearch(): void {
	dialog?.close();
	input.value = "";
	results = null;
	state = "idle";
	archivedBox.checked = false;
}
