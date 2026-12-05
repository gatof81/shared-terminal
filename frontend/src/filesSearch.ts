/**
 * filesSearch.ts — Files' search by name (#895 R-D, fase 1): a field over
 * the tree (behind 🔍 on a phone) whose results replace the tree in the
 * same pane. The backend walks the host's copy (`fs/search`): restricted
 * paths are never listed nor entered, links never followed, 200 results.
 *
 * From 2 characters, 300 ms after the last key; an answer to an older
 * query is dropped. Escape empties the field and gives the tree back as it
 * was; opening a result expands the tree to it.
 */

import { searchWorkspace, type WorkspaceSearch } from "./api.js";
import { button, el, serverErrorText } from "./ui.js";
import { baseName, parentPath } from "./workspacePaths.js";

const MIN_CHARS = 2;
const DEBOUNCE_MS = 300;

export interface SearchHost {
	sessionId(): string | null;
	work(): string | null;
	/** Where it searches, in words («en el workspace principal», «en Trabajo x»). */
	scope(): string;
	reveal(path: string): Promise<void>;
}

let host: SearchHost;
const view = document.getElementById("files-view");
const input = document.getElementById("files-search-input") as HTMLInputElement | null;
const cancelBtn = document.getElementById("files-search-cancel");
const results = document.getElementById("files-results");
const tree = document.getElementById("files-tree");
const openBtn = document.getElementById("files-search-btn");

type State =
	| { kind: "idle" }
	| { kind: "loading"; q: string }
	| { kind: "done"; q: string; data: WorkspaceSearch }
	| { kind: "error"; q: string; status: number };
let state: State = { kind: "idle" };
let token = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let abort: AbortController | null = null;

export function initFilesSearch(h: SearchHost): void {
	host = h;
	render();
}

/** Session or work switch: nothing of the previous search survives. */
export function resetSearch(): void {
	if (input) input.value = "";
	stop();
	state = { kind: "idle" };
	view?.classList.remove("files-searching");
	render();
}

function stop(): void {
	token++;
	if (timer !== null) clearTimeout(timer);
	timer = null;
	abort?.abort();
	abort = null;
}

function schedule(): void {
	const q = input?.value.trim() ?? "";
	stop();
	if (q.length < MIN_CHARS) {
		state = { kind: "idle" };
		render();
		return;
	}
	state = { kind: "loading", q };
	render();
	const mine = token;
	timer = setTimeout(() => void run(q, mine), DEBOUNCE_MS);
}

async function run(q: string, mine: number): Promise<void> {
	const sid = host.sessionId();
	if (sid === null || mine !== token) return;
	abort = new AbortController();
	try {
		const data = await searchWorkspace(sid, q, host.work(), abort.signal);
		if (mine !== token) return;
		state = { kind: "done", q, data };
	} catch (err) {
		if (mine !== token) return;
		state = { kind: "error", q, status: (err as { status?: number }).status ?? 0 };
	}
	render();
}

/** `text` with every case-insensitive occurrence of `q` in bold (never only colour). */
function marked(text: string, q: string): HTMLElement {
	const span = el("span", "files-result-path");
	const lower = text.toLowerCase();
	const needle = q.toLowerCase();
	// Only the name is searched: mark inside it, after the folders.
	const nameAt = text.length - baseName(text).length;
	let i = 0;
	let at = lower.indexOf(needle, nameAt);
	while (at !== -1 && needle.length > 0) {
		if (at > i) span.append(text.slice(i, at));
		span.append(el("b", undefined, text.slice(at, at + needle.length)));
		i = at + needle.length;
		at = lower.indexOf(needle, i);
	}
	if (i < text.length) span.append(text.slice(i));
	return span;
}

function render(): void {
	if (!results || !tree) return;
	// Where it searches is the placeholder («Buscar en el workspace…», #186),
	// not a line of its own under the field.
	if (input && host) input.placeholder = `Buscar ${host.scope()}…`;
	const searching = state.kind !== "idle";
	results.hidden = !searching;
	tree.hidden = searching;
	if (cancelBtn) cancelBtn.hidden = !(searching || view?.classList.contains("files-searching"));
	if (state.kind === "idle") {
		results.replaceChildren();
		return;
	}
	const nodes: HTMLElement[] = [];
	if (state.kind === "loading") {
		nodes.push(note("Buscando…"));
	} else if (state.kind === "error") {
		const q = state.q;
		const box = el("div", "files-results-note error");
		box.setAttribute("role", "alert");
		box.title = serverErrorText(state.status);
		box.append(
			el("span", undefined, "No se pudo buscar."),
			button("Reintentar", "files-link-btn", () => {
				state = { kind: "loading", q };
				render();
				void run(q, ++token);
			}),
		);
		nodes.push(box);
	} else {
		const { q, data } = state;
		if (data.results.length === 0) {
			nodes.push(note(`Ningún archivo se llama como «${q}»`));
		} else {
			const list = el("div", "files-results-list");
			list.setAttribute("role", "list");
			for (const r of data.results) {
				const item = el("button", "files-result");
				item.type = "button";
				item.setAttribute("role", "listitem");
				item.dataset.path = r.path;
				item.append(
					el("span", "files-result-icon", r.type === "dir" ? "▸" : "·"),
					marked(r.path, q),
				);
				const dir = parentPath(r.path);
				item.setAttribute(
					"aria-label",
					`${baseName(r.path)}${r.type === "dir" ? ", carpeta" : ""}${dir ? `, en ${dir}` : ""}`,
				);
				item.addEventListener("click", () => void open(r.path));
				list.appendChild(item);
			}
			nodes.push(list);
			if (data.truncated) {
				nodes.push(
					note(
						`Se muestran los primeros ${data.results.length}; escribí más del nombre para acotar.`,
					),
				);
			}
		}
	}
	nodes.push(note("No busca en rutas protegidas", "files-results-foot"));
	results.replaceChildren(...nodes);
	results.setAttribute("aria-busy", String(state.kind === "loading"));
}

function note(text: string, extra = ""): HTMLElement {
	const p = el("p", `files-results-note ${extra}`.trim(), text);
	if (!extra) p.setAttribute("role", "status");
	return p;
}

async function open(path: string): Promise<void> {
	// The tree comes back, expanded to the result.
	resetSearch();
	await host.reveal(path);
}

input?.addEventListener("input", schedule);
input?.addEventListener("keydown", (e) => {
	if (e.key === "Escape") {
		e.preventDefault();
		e.stopPropagation();
		resetSearch();
		input.focus();
	} else if (e.key === "ArrowDown") {
		const first = results?.querySelector<HTMLElement>(".files-result");
		if (first) {
			e.preventDefault();
			first.focus();
		}
	}
});
results?.addEventListener("keydown", (e) => {
	const item = (e.target as HTMLElement).closest<HTMLElement>(".files-result");
	if (!item) return;
	const items = [...results.querySelectorAll<HTMLElement>(".files-result")];
	const i = items.indexOf(item);
	if (e.key === "ArrowDown") items[i + 1]?.focus();
	else if (e.key === "ArrowUp") (items[i - 1] ?? input)?.focus();
	else if (e.key === "Escape") {
		resetSearch();
		input?.focus();
	} else return;
	e.preventDefault();
	e.stopPropagation();
});
cancelBtn?.addEventListener("click", () => {
	resetSearch();
	openBtn?.focus();
});
// A phone: 🔍 shows the field in place of the breadcrumbs' row.
openBtn?.addEventListener("click", () => {
	view?.classList.add("files-searching");
	render();
	input?.focus();
});
