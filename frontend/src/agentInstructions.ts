/**
 * agentInstructions.ts — «Instrucciones» of «Ajustes del agente» (#938 §1):
 * the agent's `~/.claude/CLAUDE.md` as it is on its disk (read inside its
 * container, backend acp/agentDisk.ts), shown rendered or as source, and
 * edited with Files' editor (CMP-22): CodeMirror from codeEditor.ts, a
 * draft in memory per agent, Ctrl/⌘+S, the `409 stale` panel with the same
 * actions and words as Files (filesEdit.ts). The draft outlives the dialog:
 * closing it or opening another agent never asks; only closing the tab warns.
 *
 * When it takes effect is the runner's (docs/ACP_AGENTS.md §2a): a topic's
 * session is closed and resumed before its next message when the file
 * changed — idle, never with an open background task — and Claude Code adds
 * the new text once, keeping the context. Nothing running is interrupted.
 */

import {
	type DiskError,
	diskError,
	fillHead,
	readFailText,
	sessionRunning,
	stoppedStrip,
} from "./agentDiskUi.js";
import {
	loadMemory,
	memoryOpen,
	memorySummary,
	memoryView,
	setMemoryOpen,
} from "./agentMemoryView.js";
import {
	type AcpAgentInfo,
	type AgentInstructions,
	acpGetInstructions,
	acpPutInstructions,
} from "./api.js";
import { copyText } from "./clipboard.js";
import type { CodeEditor } from "./codeEditor.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { EDIT_MAX_BYTES } from "./filesEdit.js";
import { codeView, MARKDOWN_RENDER_MAX_CHARS } from "./filesView.js";
import { clockTime, formatBytes } from "./format.js";
import { renderMarkdown } from "./markdown.js";
import { routeHash } from "./router.js";
import { button, el, errorState, segmentedKeys, setPressed, stateBox } from "./ui.js";

const FILE = "CLAUDE.md";
const PATH_LABEL = "~/.claude/CLAUDE.md";

type Problem =
	| { kind: "stale"; hash: string | null }
	| { kind: "error"; text: string; retry: boolean }
	| { kind: "unknown" };

interface Draft {
	editor: CodeEditor;
	/** What the buffer started from (or was last saved as); null = there was no file. */
	baseHash: string | null;
	saving: boolean;
	savedAt: Date | null;
	tooLarge: boolean;
	problem: Problem | null;
	diff: null | { state: "loading" } | { state: "ready"; disk: string; hash: string | null };
	confirming: boolean;
}

interface AgentState {
	read:
		| { state: "idle" }
		| { state: "loading"; prev: AgentInstructions | null }
		| { state: "ready"; data: AgentInstructions }
		| { state: "error"; err: DiskError };
	readAt: Date | null;
	gen: number;
	draft: Draft | null;
	/** «Editar» is loading the editor's chunk and re-reading. */
	opening: boolean;
	/** «Guardado.» strip: what the last save said (kept until the next change). */
	saved: string | null;
}

const states = new Map<string, AgentState>();
let mod: typeof import("./codeEditor.js") | null = null;
let markdownMode: "rendered" | "source" = "rendered";

function stateOf(name: string): AgentState {
	let s = states.get(name);
	if (!s) {
		s = { read: { state: "idle" }, readAt: null, gen: 0, draft: null, opening: false, saved: null };
		states.set(name, s);
	}
	return s;
}

// ── The panel on screen ─────────────────────────────────────────────────────

/** What acpSettings.ts lends: the panel and the agent shown in it. */
let panel: HTMLElement | null = null;
let agent: AcpAgentInfo | null = null;
/** The persistent parts (A11Y-14: a status region exists before its text changes). */
let parts: {
	head: HTMLElement;
	savedEl: HTMLElement;
	strip: HTMLElement;
	content: HTMLElement;
	memory: HTMLElement;
} | null = null;
/** The editor's layout, kept across repaints so CodeMirror keeps focus and scroll. */
let layout: {
	name: string;
	root: HTMLElement;
	dot: HTMLElement;
	meta: HTMLElement;
	save: HTMLButtonElement;
	panel: HTMLElement;
	merge: { destroy: () => void } | null;
	mode: "edit" | "loading" | "diff";
} | null = null;

/** Show agent `a`'s instructions in `host` (the tab's panel). Reads them on the first show. */
export function showInstructions(host: HTMLElement, a: AcpAgentInfo): void {
	if (panel !== host || agent?.name !== a.name) {
		unmountEditor();
		panel = host;
		parts = null;
	}
	agent = a;
	lastRunning = sessionRunning(a.sessionId);
	const s = stateOf(a.name);
	// The memory is read with every opening too (from the host: no container).
	void loadMemory(a.name, render);
	// Every opening reads the disk again, unless a draft is open over it.
	if (s.read.state !== "loading" && !s.draft) void load(a.name);
	else render();
}

/** The dialog closed or switched tab: the editor leaves the page, the draft stays. */
export function hideInstructions(): void {
	unmountEditor();
	panel = null;
	parts = null;
	agent = null;
}

/** The agent's info changed (a live update): only what depends on it. */
export function agentUpdated(a: AcpAgentInfo): void {
	if (agent?.name === a.name) agent = a;
}

/** The session list changed: a session that started reads now. */
/** The session's state when the panel last painted (a poll that changes nothing repaints nothing). */
let lastRunning: boolean | null = null;

export function sessionSynced(): void {
	if (!agent || !panel) return;
	const s = stateOf(agent.name);
	// Only a change of the session's state repaints: the list polls every
	// few seconds, and a repaint would reset what the person is reading.
	const running = sessionRunning(agent.sessionId);
	if (running === lastRunning) return;
	lastRunning = running;
	if (running && s.read.state === "error" && s.read.err.code === "session-not-running")
		void load(agent.name);
	else render();
}

function unmountEditor(): void {
	if (!layout) return;
	layout.merge?.destroy();
	const s = states.get(layout.name);
	s?.draft?.editor.unmount();
	// A draft with nothing to come back to is dropped (as Files' `leave`).
	const d = s?.draft;
	if (s && d && !d.editor.dirty() && d.problem === null && !d.saving) s.draft = null;
	layout = null;
}

async function load(name: string): Promise<void> {
	const s = stateOf(name);
	const g = ++s.gen;
	s.read = { state: "loading", prev: s.read.state === "ready" ? s.read.data : null };
	render();
	try {
		const data = await acpGetInstructions(name);
		if (g !== s.gen) return;
		s.read = { state: "ready", data };
		s.readAt = new Date();
	} catch (err) {
		if (g !== s.gen) return;
		s.read = { state: "error", err: diskError(err) };
	}
	if (agent?.name === name) render();
}

function render(): void {
	if (!panel || !agent) return;
	const a = agent;
	const s = stateOf(a.name);
	// The memory's view replaces the tab's content (‹ Instrucciones, NAV-6);
	// a draft open meanwhile stays in memory (its editor unmounts).
	if (memoryOpen(a.name)) {
		if (layout) unmountEditor();
		parts = null;
		const name = a.name;
		panel.replaceChildren(
			memoryView(
				name,
				() => {
					setMemoryOpen(name, false);
					render();
					panel?.querySelector<HTMLElement>(".am-open")?.focus();
				},
				() => void loadMemory(name, render),
			),
		);
		return;
	}
	if (!parts) {
		const head = el("div", "agent-disk-head");
		const savedEl = el("div", "agent-disk-saved");
		savedEl.setAttribute("role", "status");
		const strip = el("div", "agent-disk-strip-slot");
		const content = el("div", "agent-disk-content");
		const note = el(
			"p",
			"agent-disk-note",
			"Claude Code las lee al empezar cada tema. Si las cambiás, cada tema las recibe en su próximo mensaje (no se interrumpe ninguno).",
		);
		const also = el("p", "agent-disk-also");
		const link = el("a", "tb-cta", "CLAUDE.md del proyecto ›");
		link.href = routeHash({ sessionId: a.sessionId, view: "files", detail: FILE });
		link.title = "Abre Files en el repo del agente: ese archivo se edita ahí";
		also.append("También leen: ", link);
		const memory = el("div", "am-summary-slot");
		panel.replaceChildren(head, note, memory, savedEl, strip, content, also);
		parts = { head, savedEl, strip, content, memory };
	}
	const name = a.name;
	parts.memory.replaceChildren(
		memorySummary(
			name,
			() => {
				setMemoryOpen(name, true);
				render();
				panel?.querySelector<HTMLElement>(".am-back")?.focus();
			},
			() => void loadMemory(name, render),
		),
	);
	renderHead(a, s);
	parts.savedEl.textContent = s.saved ?? "";
	parts.savedEl.hidden = s.saved === null;
	const stopped =
		!sessionRunning(a.sessionId) ||
		(s.read.state === "error" && s.read.err.code === "session-not-running");
	parts.strip.replaceChildren(
		...(stopped ? [stoppedStrip(a.sessionId, "Leer y editar las instrucciones", render)] : []),
	);
	if (s.draft) {
		renderEdit(a.name, s.draft);
		return;
	}
	if (layout) unmountEditor();
	parts.content.replaceChildren(viewBody(a, s, stopped));
}

function renderHead(a: AcpAgentInfo, s: AgentState): void {
	if (!parts) return;
	const data =
		s.read.state === "ready" ? s.read.data : s.read.state === "loading" ? s.read.prev : null;
	const meta: Array<string | Node> = [el("code", undefined, PATH_LABEL)];
	if (data?.exists) meta.push(formatBytes(data.size));
	const busy = s.read.state === "loading";
	fillHead(parts.head, `Instrucciones de @${a.name}`, meta, {
		at: s.readAt,
		reload: () => void load(a.name),
		busy,
		disabled: busy || s.draft !== null,
	});
}

function viewBody(a: AcpAgentInfo, s: AgentState, stopped: boolean): HTMLElement {
	const r = s.read;
	if (r.state === "error") {
		if (r.err.code === "session-not-running") return el("div");
		return errorState(
			"No se pudieron leer las instrucciones.",
			readFailText(r.err),
			() => void load(a.name),
			r.err.message,
		);
	}
	const data = r.state === "ready" ? r.data : r.state === "loading" ? r.prev : null;
	if (!data) return stateBox("loading", "Leyendo…");
	if (!data.exists) {
		const create = button("Crear", "btn sm primary", () => void beginEdit(a.name));
		create.disabled = stopped || s.opening;
		return stateBox("empty", `@${a.name} no tiene instrucciones propias.`, create);
	}
	const box = el("div", "agent-disk-view");
	const bar = el("div", "agent-disk-bar");
	const renderable = data.content.length <= MARKDOWN_RENDER_MAX_CHARS;
	const mode = renderable ? markdownMode : "source";
	if (renderable) {
		const seg = el("div", "files-seg");
		seg.setAttribute("role", "group");
		seg.setAttribute("aria-label", "Vista de las instrucciones");
		for (const m of ["rendered", "source"] as const) {
			const b = button(m === "rendered" ? "Vista previa" : "Fuente", "files-seg-btn", () => {
				markdownMode = m;
				render();
				parts?.content.querySelector<HTMLElement>('.files-seg-btn[aria-pressed="true"]')?.focus();
			});
			setPressed(b, mode === m);
			seg.append(b);
		}
		segmentedKeys(seg);
		bar.append(seg);
	}
	if (data.editable) {
		const edit = button("Editar", "btn sm", () => void beginEdit(a.name));
		edit.disabled = stopped || s.opening;
		edit.setAttribute("aria-busy", String(s.opening));
		bar.append(edit);
	} else {
		bar.append(
			el(
				"span",
				"agent-disk-why",
				data.size > EDIT_MAX_BYTES || data.truncated
					? "Es muy grande para editarlo acá."
					: "No es texto UTF-8: no se puede editar acá.",
			),
		);
	}
	const scroller = el("div", "files-preview-scroll agent-disk-scroll");
	if (mode === "rendered") {
		scroller.classList.add("markdown");
		scroller.append(renderMarkdown(data.content));
	} else {
		scroller.append(codeView(data.content, FILE));
	}
	if (r.state === "loading") box.setAttribute("aria-busy", "true");
	box.append(bar, scroller);
	return box;
}

// ── Editing ─────────────────────────────────────────────────────────────────

/**
 * «Editar» / «Crear»: load the editor's chunk and read the file again at the
 * same time, so the edit starts from what is on disk now.
 */
async function beginEdit(name: string): Promise<void> {
	const s = stateOf(name);
	if (s.opening || s.draft) return;
	s.opening = true;
	render();
	const [loaded, read] = await Promise.allSettled([
		mod ? Promise.resolve(mod) : import("./codeEditor.js"),
		acpGetInstructions(name),
	]);
	s.opening = false;
	if (loaded.status === "rejected") {
		showToast("No se pudo cargar el editor. Volvé a intentar.", true);
		render();
		return;
	}
	mod = loaded.value;
	if (read.status === "rejected") {
		s.read = { state: "error", err: diskError(read.reason) };
		render();
		return;
	}
	const data = read.value;
	s.read = { state: "ready", data };
	s.readAt = new Date();
	if (data.exists && !data.editable) {
		showToast("Estas instrucciones ya no se pueden editar desde acá.", true);
		render();
		return;
	}
	// «Crear» that finds a file written meanwhile edits that one.
	const draft: Draft = {
		baseHash: data.exists ? data.sha256 : null,
		saving: false,
		savedAt: null,
		tooLarge: false,
		problem: null,
		diff: null,
		confirming: false,
		editor: new mod.CodeEditor(data.exists ? data.content : "", {
			filename: FILE,
			crlf: mod.detectCrlf(data.content),
			wrap: true,
			onChange: () => changed(name, draft),
			onSave: () => void save(name, draft),
		}),
	};
	s.draft = draft;
	s.saved = null;
	render();
	draft.editor.focus();
}

let sizeTimer: ReturnType<typeof setTimeout> | null = null;

function changed(name: string, d: Draft): void {
	const s = stateOf(name);
	if (s.saved !== null) {
		s.saved = null;
		if (parts && agent?.name === name) {
			parts.savedEl.textContent = "";
			parts.savedEl.hidden = true;
		}
	}
	// As Files: under a third of the cap in UTF-16 units it can't exceed it in bytes.
	if (d.editor.length * 3 <= EDIT_MAX_BYTES) d.tooLarge = false;
	else {
		if (sizeTimer !== null) clearTimeout(sizeTimer);
		sizeTimer = setTimeout(() => {
			sizeTimer = null;
			d.tooLarge = new TextEncoder().encode(d.editor.text()).length > EDIT_MAX_BYTES;
			updateHeader(name, d);
		}, 250);
	}
	updateHeader(name, d);
}

function busyNow(a: AcpAgentInfo | null): boolean {
	return (a?.runningIn?.length ?? a?.running?.length ?? 0) > 0;
}

async function save(name: string, d: Draft, overwrite?: string | null): Promise<void> {
	const s = stateOf(name);
	if (s.draft !== d || d.saving || d.tooLarge) return;
	if (overwrite === undefined && !d.editor.dirty()) return;
	const a = agent?.name === name ? agent : null;
	if (a && !sessionRunning(a.sessionId)) {
		render();
		return;
	}
	d.saving = true;
	updateHeader(name, d);
	const body = d.editor.text();
	const snapshot = d.editor.snapshot();
	try {
		const r = await acpPutInstructions(
			name,
			body,
			overwrite === undefined ? d.baseHash : overwrite,
		);
		saved(name, d, r.sha256, r.size, body, snapshot);
	} catch (err) {
		await failed(name, d, diskError(err), body, snapshot);
	} finally {
		d.saving = false;
		if (s.draft === d) {
			if (agent?.name === name) render();
		}
	}
}

function saved(
	name: string,
	d: Draft,
	hash: string,
	size: number,
	body: string,
	snapshot: ReturnType<CodeEditor["snapshot"]>,
): void {
	const s = stateOf(name);
	d.baseHash = hash;
	d.savedAt = new Date();
	d.problem = null;
	d.diff = null;
	d.editor.markSaved(snapshot);
	s.read = {
		state: "ready",
		data: { exists: true, content: body, sha256: hash, size, truncated: false, editable: true },
	};
	s.readAt = d.savedAt;
	const a = agent?.name === name ? agent : null;
	// What the backend tells (runningIn, heldBy), nothing more: the runner
	// reopens a topic's session only idle and with no background task open.
	const said: string[] = [`Guardado. Cada tema de @${name} lo recibe en su próximo mensaje.`];
	if (busyNow(a)) said.push("El mensaje en curso termina con las instrucciones anteriores.");
	if ((a?.heldBy?.length ?? 0) > 0)
		said.push(
			"Un tema con un proceso en segundo plano abierto lo recibe cuando ese proceso termine.",
		);
	s.saved = said.join(" ");
}

async function failed(
	name: string,
	d: Draft,
	e: DiskError,
	body: string,
	snapshot: ReturnType<CodeEditor["snapshot"]>,
): Promise<void> {
	if (e.code === "stale") {
		const h = e.body.sha256;
		d.problem = { kind: "stale", hash: typeof h === "string" ? h : null };
		return;
	}
	if (e.code === "session-not-running") {
		const s = stateOf(name);
		s.read = { state: "error", err: e };
		return;
	}
	if (e.code === "too-large" || e.status === 413) {
		d.tooLarge = true;
		return;
	}
	if (e.code === "not-a-file") {
		d.problem = {
			kind: "error",
			text: "~/.claude/CLAUDE.md no es un archivo común (¿un enlace?): no se puede guardar desde acá.",
			retry: false,
		};
		return;
	}
	if (e.code === "unavailable") {
		d.problem = {
			kind: "error",
			text: "La carpeta de estado del agente no está disponible: no se puede guardar.",
			retry: false,
		};
		return;
	}
	if (e.status === 0 || e.code === "outcome-unknown") {
		await settleUnknown(name, d, body, snapshot);
		return;
	}
	d.problem = { kind: "error", text: "No se pudo guardar. Tus cambios siguen acá.", retry: true };
}

async function sha256Hex(text: string): Promise<string | null> {
	try {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
		return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
	} catch {
		return null;
	}
}

/** An answer that proves nothing: read the file back and decide by its hash (as Files). */
async function settleUnknown(
	name: string,
	d: Draft,
	body: string,
	snapshot: ReturnType<CodeEditor["snapshot"]>,
): Promise<void> {
	try {
		const [disk, mine] = await Promise.all([acpGetInstructions(name), sha256Hex(body)]);
		const hash = disk.exists ? disk.sha256 : null;
		if (mine !== null && hash === mine) {
			saved(name, d, hash, disk.size, body, snapshot);
			return;
		}
		if (hash === d.baseHash) {
			d.problem = {
				kind: "error",
				text: "No se pudo guardar. Tus cambios siguen acá.",
				retry: true,
			};
			return;
		}
		if (mine !== null) {
			d.problem = { kind: "stale", hash };
			return;
		}
	} catch {
		// still no answer: say so
	}
	d.problem = { kind: "unknown" };
}

function drop(name: string): void {
	const s = stateOf(name);
	if (layout?.name === name) {
		layout.merge?.destroy();
		layout = null;
	}
	s.draft?.editor.unmount();
	s.draft = null;
}

async function cancel(name: string, d: Draft): Promise<void> {
	if (d.editor.dirty()) {
		const ok = await confirmDialog({
			title: `¿Descartar tus cambios en ${FILE}?`,
			confirmLabel: "Descartar cambios",
			cancelLabel: "Seguir editando",
			danger: true,
		});
		if (!ok || stateOf(name).draft !== d) return;
	}
	drop(name);
	if (agent?.name === name) void load(name);
}

async function discardMine(name: string, d: Draft): Promise<void> {
	const ok = await confirmDialog({
		title: "Descartar tus cambios",
		message: `Se carga la versión del disco de ${FILE} y se pierde lo que escribiste.`,
		confirmLabel: "Descartar lo mío",
		cancelLabel: "Cancelar",
		danger: true,
	});
	if (!ok || stateOf(name).draft !== d) return;
	drop(name);
	if (agent?.name === name) void load(name);
}

async function overwriteDisk(name: string, d: Draft): Promise<void> {
	const known = d.diff?.state === "ready" || d.problem?.kind === "stale";
	if (!known) return;
	const hash =
		d.diff?.state === "ready" ? d.diff.hash : d.problem?.kind === "stale" ? d.problem.hash : null;
	const ok = await confirmDialog({
		title: `Sobrescribir ${FILE}`,
		message:
			"La versión actual del archivo se reemplaza por la tuya. Lo que cambió desde que lo abriste se pierde.",
		confirmLabel: "Sobrescribir",
		cancelLabel: "Cancelar",
		danger: true,
	});
	if (!ok || stateOf(name).draft !== d) return;
	await save(name, d, hash);
}

async function copyMine(d: Draft, origin: HTMLElement): Promise<void> {
	const ok = await copyText(d.editor.text(), origin);
	showToast(ok ? "Tus cambios se copiaron" : "No se pudo copiar", !ok);
}

async function showDiff(name: string, d: Draft): Promise<void> {
	d.diff = { state: "loading" };
	render();
	try {
		const disk = await acpGetInstructions(name);
		if (stateOf(name).draft !== d || d.diff?.state !== "loading") return;
		if (disk.exists && !disk.editable) {
			d.diff = null;
			showToast("La versión del disco ya no es un texto que se pueda comparar acá.", true);
		} else {
			const hash = disk.exists ? disk.sha256 : null;
			d.diff = { state: "ready", disk: disk.content, hash };
			d.problem = { kind: "stale", hash };
		}
	} catch {
		if (stateOf(name).draft !== d) return;
		d.diff = null;
		showToast("No se pudo leer la versión del disco. Volvé a intentar.", true);
	}
	render();
}

// ── The editor's rendering (filesEdit.ts's shape and classes) ───────────────

function renderEdit(name: string, d: Draft): void {
	if (!parts) return;
	const mode = d.diff === null ? "edit" : d.diff.state === "loading" ? "loading" : "diff";
	if (layout && layout.name === name && layout.mode === mode && layout.root.isConnected) {
		updateHeader(name, d);
		renderPanel(name, d);
		return;
	}
	layout?.merge?.destroy();
	d.editor.unmount();
	const saveBtn = button("Guardar", "btn sm primary", () => void save(name, d));
	const header = el("div", "files-preview-header files-edit-header");
	const title = el("div", "files-preview-title");
	const nameEl = el("span", "files-preview-name", FILE);
	const dot = el("span", "files-edit-dot", "●");
	dot.setAttribute("aria-hidden", "true");
	nameEl.prepend(dot);
	const meta = el("span", "files-preview-meta");
	meta.setAttribute("aria-live", "polite");
	title.append(nameEl, meta);
	const actions = el("div", "files-preview-actions");
	actions.append(
		button("Cancelar", "btn sm files-edit-cancel", () => void cancel(name, d)),
		saveBtn,
		moreButton(name, d),
	);
	header.append(title, actions);
	const problem = el("div", "files-edit-panel");
	const body = el("div", "files-edit-body");
	const root = el("div", "files-edit agent-disk-edit");
	root.dataset.mode = mode;
	root.append(header, problem, body);
	// Ctrl/⌘+S anywhere in the editor's frame (CodeMirror binds it when it has the focus).
	root.addEventListener("keydown", (e) => {
		if (e.defaultPrevented) return;
		if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
		e.preventDefault();
		void save(name, d);
	});
	parts.content.replaceChildren(root);
	layout = { name, root, dot, meta, save: saveBtn, panel: problem, merge: null, mode };
	if (d.diff === null) d.editor.mount(body);
	else if (d.diff.state === "loading")
		body.append(el("p", "files-edit-loading", "Leyendo la versión del disco…"));
	else if (mod) {
		body.append(el("div", "files-edit-diff-caption", "Disco ↔ Tus cambios"));
		const host = el("div", "files-edit-merge");
		body.append(host);
		layout.merge = mod.mountMergeView(host, {
			disk: d.diff.disk,
			mine: d.editor.text(),
			filename: FILE,
			crlf: mod.detectCrlf(d.diff.disk) || mod.detectCrlf(d.editor.text()),
			wrap: true,
		});
	}
	updateHeader(name, d);
	renderPanel(name, d);
}

function moreButton(name: string, d: Draft): HTMLElement {
	const more = button("", "btn sm btn-icon files-edit-more", () => {
		openActionMenu({
			title: FILE,
			opener: more,
			anchor: more,
			anchorAlign: "end",
			items: [
				{ id: "copy", label: "Copiar" },
				{ id: "cancel", label: "Cancelar la edición", sepBefore: true },
			],
			onPick: (id) => {
				if (id === "copy") void copyMine(d, more);
				else if (id === "cancel") void cancel(name, d);
			},
		});
	});
	more.setAttribute("aria-label", "Más acciones del archivo");
	more.append(fileIcon("more"));
	return more;
}

function updateHeader(name: string, d: Draft): void {
	if (!layout || layout.name !== name) return;
	const dirty = d.editor.dirty();
	layout.dot.hidden = !dirty;
	layout.meta.textContent = d.saving
		? "Guardando…"
		: d.tooLarge
			? "Supera 1 MiB: no se puede guardar desde acá"
			: dirty
				? "Sin guardar"
				: d.savedAt
					? `Guardado ${clockTime(d.savedAt)}`
					: "Editando";
	layout.save.disabled = d.saving || d.tooLarge || !dirty || d.diff !== null;
	layout.save.setAttribute("aria-busy", String(d.saving));
}

function renderPanel(name: string, d: Draft): void {
	if (!layout || layout.name !== name) return;
	const box = layout.panel;
	box.replaceChildren();
	const p = d.problem;
	box.hidden = p === null;
	if (p === null) {
		box.removeAttribute("role");
		return;
	}
	box.setAttribute("role", "alert");
	const text = el("p", "files-edit-panel-text");
	const actions = el("div", "files-edit-panel-actions");
	const copyBtn = (): HTMLButtonElement => {
		const b = button("Copiar lo mío", "btn sm", () => void copyMine(d, b));
		return b;
	};
	switch (p.kind) {
		case "stale": {
			text.textContent = `⚠ ${FILE} cambió desde que lo abriste (probablemente lo editó un agente). Tus cambios siguen acá, sin guardar.`;
			if (d.diff === null)
				actions.append(
					button("Ver lo que cambió", "btn sm", () => void showDiff(name, d)),
					copyBtn(),
				);
			else
				actions.append(
					button("Volver a editar", "btn sm", () => {
						d.diff = null;
						render();
						d.editor.focus();
					}),
				);
			actions.append(
				button("Sobrescribir…", "btn sm danger", () => void overwriteDisk(name, d)),
				button("Descartar lo mío…", "btn sm danger", () => void discardMine(name, d)),
			);
			break;
		}
		case "unknown":
			text.textContent =
				"No se sabe si se guardó: no hubo respuesta. Tus cambios siguen acá; volvé a abrir el archivo para comprobarlo.";
			actions.append(
				button("Comprobar", "btn sm", () => {
					d.problem = null;
					renderPanel(name, d);
					void settleUnknown(name, d, d.editor.text(), d.editor.snapshot()).then(() => render());
				}),
				copyBtn(),
			);
			break;
		case "error":
			text.textContent = p.text;
			if (p.retry)
				actions.append(
					button("Reintentar", "btn sm", () => {
						d.problem = null;
						void save(name, d);
					}),
				);
			actions.append(copyBtn());
			break;
	}
	box.append(text, actions);
}

/** Some agent's instructions have a draft with changes (closing the tab warns). */
function anyDirty(): boolean {
	for (const s of states.values()) if (s.draft?.editor.dirty()) return true;
	return false;
}

window.addEventListener("beforeunload", (e) => {
	if (!anyDirty()) return;
	e.preventDefault();
	e.returnValue = "";
});
