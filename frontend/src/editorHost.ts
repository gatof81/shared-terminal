/**
 * editorHost.ts — the one text editor (DESIGN.md CMP-22) both screens that
 * edit a file use: Files (filesEdit.ts) and an agent's instructions
 * (agentInstructions.ts). It owns what they share: the draft's shape, the
 * lazy CodeMirror chunk (codeEditor.ts), the size cap, the header («●»,
 * the live meta, «Cancelar» · «Guardar» · ⋯), the conflict panel and its
 * confirmations, and the «no answer» settling by hash. Each screen keeps
 * its own reads and writes, its draft map and the words of its errors.
 */

import { copyText } from "./clipboard.js";
import type { CodeEditor } from "./codeEditor.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { clockTime } from "./format.js";
import { button, el } from "./ui.js";

/** The backend's cap for one write (workspaceWrite.ts WRITE_MAX_BYTES, agentDisk.ts). */
export const EDIT_MAX_BYTES = 1024 * 1024;

export type EditProblem =
	| { kind: "stale"; hash: string | null }
	| { kind: "error"; text: string; retry: boolean }
	| { kind: "unknown" }
	/** The file is no longer on disk (Files: moved or deleted meanwhile). */
	| { kind: "gone" };

export interface EditDraft {
	editor: CodeEditor;
	/** sha256 of the disk version the buffer started from (or was last saved as); null = no file. */
	baseHash: string | null;
	saving: boolean;
	savedAt: Date | null;
	tooLarge: boolean;
	problem: EditProblem | null;
	/** «Ver lo que cambió»: the disk's version next to the buffer. */
	diff: null | { state: "loading" } | { state: "ready"; disk: string; hash: string | null };
	/** A confirmation is open: a second Ctrl+S does not stack another. */
	confirming: boolean;
}

// ── The editor's chunk ──────────────────────────────────────────────────────

export type EditorModule = typeof import("./codeEditor.js");

let mod: EditorModule | null = null;

/** CodeMirror's chunk, loaded on the first «Editar» of either screen. */
export function loadEditor(): Promise<EditorModule> {
	if (mod) return Promise.resolve(mod);
	return import("./codeEditor.js").then((m) => {
		mod = m;
		return m;
	});
}

// ── Size, hashes, the unknown outcome ───────────────────────────────────────

/** Each draft's own pending measure: one draft's typing never cancels another's. */
const sizeTimers = new WeakMap<EditDraft, ReturnType<typeof setTimeout>>();

export function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

/**
 * After a change: is the buffer over the cap? Under a third of it in UTF-16
 * units it can't exceed it in UTF-8 bytes (≤ 3 per unit), so ordinary files
 * pay no encode per keystroke; a bigger one is measured once typing pauses
 * and `late` repaints what that changed.
 */
export function checkSize(d: EditDraft, text: () => string, late: () => void): void {
	if (d.editor.length * 3 <= EDIT_MAX_BYTES) {
		d.tooLarge = false;
		return;
	}
	clearTimeout(sizeTimers.get(d));
	sizeTimers.set(
		d,
		setTimeout(() => {
			sizeTimers.delete(d);
			d.tooLarge = utf8Bytes(text()) > EDIT_MAX_BYTES;
			late();
		}, 250),
	);
}

async function sha256Hex(text: string): Promise<string | null> {
	try {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
		return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
	} catch {
		return null; // no WebCrypto (an insecure origin): can't compare
	}
}

/**
 * After an answer that proves nothing (no response, `outcome-unknown`): read
 * the file back and decide by its hash instead of guessing. Returns the
 * disk's hash when it is what was sent (the save went through: the caller
 * marks it saved); otherwise sets `d.problem` and returns null.
 */
export async function settleUnknown(
	d: EditDraft,
	body: string,
	readHash: () => Promise<string | null>,
): Promise<string | null> {
	try {
		const [hash, mine] = await Promise.all([readHash(), sha256Hex(body)]);
		if (mine !== null && hash === mine) return hash;
		if (hash === d.baseHash) {
			d.problem = {
				kind: "error",
				text: "No se pudo guardar. Tus cambios siguen acá.",
				retry: true,
			};
			return null;
		}
		if (mine !== null) {
			d.problem = { kind: "stale", hash };
			return null;
		}
	} catch {
		// still no answer: say so
	}
	d.problem = { kind: "unknown" };
	return null;
}

// ── Confirmations ───────────────────────────────────────────────────────────

/** «Cancelar» with changes. */
export function confirmCancel(name: string): Promise<boolean> {
	return confirmDialog({
		title: `¿Descartar tus cambios en ${name}?`,
		confirmLabel: "Descartar cambios",
		cancelLabel: "Seguir editando",
		danger: true,
	});
}

/** «Descartar lo mío…» of the conflict panel. */
export function confirmDiscard(name: string): Promise<boolean> {
	return confirmDialog({
		title: "Descartar tus cambios",
		message: `Se carga la versión del disco de ${name} y se pierde lo que escribiste.`,
		confirmLabel: "Descartar lo mío",
		cancelLabel: "Cancelar",
		danger: true,
	});
}

/** «Sobrescribir…» of the conflict panel. */
export function confirmOverwrite(name: string): Promise<boolean> {
	return confirmDialog({
		title: `Sobrescribir ${name}`,
		message:
			"La versión actual del archivo se reemplaza por la tuya. Lo que cambió desde que lo abriste se pierde.",
		confirmLabel: "Sobrescribir",
		cancelLabel: "Cancelar",
		danger: true,
	});
}

async function copyMine(text: string, origin: HTMLElement): Promise<void> {
	const ok = await copyText(text, origin);
	showToast(ok ? "Tus cambios se copiaron" : "No se pudo copiar", !ok);
}

/** Ctrl/⌘+S, never the browser's dialog (CodeMirror binds it itself when it has the focus). */
export function isSaveKey(e: KeyboardEvent): boolean {
	if (e.defaultPrevented) return false; // CodeMirror's own Mod-s already ran
	return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s";
}

// ── Closing the tab with changes ────────────────────────────────────────────

const dirtyChecks: Array<() => boolean> = [];

/** A screen's drafts: closing or reloading the tab warns while `dirty()` holds. */
export function warnOnUnload(dirty: () => boolean): void {
	dirtyChecks.push(dirty);
}

window.addEventListener("beforeunload", (e) => {
	if (!dirtyChecks.some((dirty) => dirty())) return;
	e.preventDefault();
	e.returnValue = "";
});

// ── The frame on screen ─────────────────────────────────────────────────────

export type EditMode = "edit" | "loading" | "diff";

/** The editor's frame, kept across repaints so CodeMirror keeps focus and scroll. */
export interface EditorFrame {
	key: string;
	root: HTMLElement;
	dot: HTMLElement;
	meta: HTMLElement;
	save: HTMLButtonElement;
	panel: HTMLElement;
	body: HTMLElement;
	merge: { destroy: () => void } | null;
	mode: EditMode;
	/** What it was built with: its draft, name and the screen's actions. */
	opts: FrameOptions;
}

export function editMode(d: EditDraft): EditMode {
	return d.diff === null ? "edit" : d.diff.state === "loading" ? "loading" : "diff";
}

/** The frame is on screen for this draft in its current mode: a repaint only updates it. */
export function frameFits(f: EditorFrame, key: string, d: EditDraft): boolean {
	return f.key === key && f.opts.d === d && f.mode === editMode(d) && f.root.isConnected;
}

/** What a screen does for its draft (the header's and the panel's buttons). */
export interface EditorActions {
	save(): void;
	cancel(): void;
	/** The buffer as it goes to disk (Files adds the BOM the file had). */
	text(): string;
	/** Repaint the frame after a change of mode or problem. */
	repaint(): void;
	showDiff(): void;
	overwrite(): void;
	discard(): void;
	/** «Comprobar»: settle an unknown outcome again (then the frame repaints). */
	check(): Promise<void>;
}

export interface FrameOptions {
	key: string;
	/** The file's name, as the header, the panel and the menu say it. */
	name: string;
	d: EditDraft;
	actions: EditorActions;
	/** Wrap long lines in the comparison (a phone). */
	wrap: boolean;
	/** The screen's header around the actions (Files: its preview header, with «‹ Archivos»). */
	header?: (name: string, actions: HTMLElement[]) => HTMLElement;
	/** A class of the screen's own on the root. */
	className?: string;
	/**
	 * «Sobrescribir…» without the disk's hash: the instructions' null is «no
	 * file» (a create), safe to write against; Files' null is «not text»,
	 * with nothing safe to overwrite against.
	 */
	overwriteWithoutHash: boolean;
}

function plainHeader(name: string, actions: HTMLElement[]): HTMLElement {
	const header = el("div", "files-preview-header");
	const title = el("div", "files-preview-title");
	title.append(el("span", "files-preview-name", name));
	const bar = el("div", "files-preview-actions");
	bar.append(...actions);
	header.append(title, bar);
	return header;
}

/** Build the frame into `target` (replacing what it shows) and mount the editor or the comparison. */
export function buildFrame(target: HTMLElement, o: FrameOptions): EditorFrame {
	const { d, actions: a, name } = o;
	d.editor.unmount();
	const saveBtn = button("Guardar", "btn sm primary", () => a.save());
	const header = (o.header ?? plainHeader)(name, [
		button("Cancelar", "btn sm files-edit-cancel", () => a.cancel()),
		saveBtn,
		moreButton(name, a),
	]);
	header.classList.add("files-edit-header");
	const nameEl = header.querySelector(".files-preview-name") as HTMLElement;
	// On a phone the dot alone says it (#387: «Sin guardar» does not fit by
	// the name), so it carries the words.
	const dot = el("span", "files-edit-dot", "●");
	dot.setAttribute("role", "img");
	dot.setAttribute("aria-label", "Sin guardar");
	nameEl.prepend(dot);
	let meta = header.querySelector<HTMLElement>(".files-preview-meta");
	if (!meta) {
		meta = el("span", "files-preview-meta");
		nameEl.after(meta);
	}
	meta.setAttribute("aria-live", "polite");
	const panel = el("div", "files-edit-panel");
	const body = el("div", "files-edit-body");
	const root = el("div", o.className ? `files-edit ${o.className}` : "files-edit");
	const mode = editMode(d);
	root.dataset.mode = mode;
	root.append(header, panel, body);
	target.replaceChildren(root);
	const frame: EditorFrame = {
		key: o.key,
		root,
		dot,
		meta,
		save: saveBtn,
		panel,
		body,
		merge: null,
		mode,
		opts: o,
	};
	if (d.diff === null) {
		d.editor.mount(body);
	} else if (d.diff.state === "loading") {
		body.append(el("p", "files-edit-loading", "Leyendo la versión del disco…"));
	} else if (mod) {
		body.append(el("div", "files-edit-diff-caption", "Disco ↔ Tus cambios"));
		const mergeHost = el("div", "files-edit-merge");
		body.append(mergeHost);
		frame.merge = mod.mountMergeView(mergeHost, {
			disk: d.diff.disk,
			mine: d.editor.text(),
			filename: name,
			crlf: mod.detectCrlf(d.diff.disk) || mod.detectCrlf(d.editor.text()),
			wrap: o.wrap,
		});
	}
	refreshFrame(frame);
	return frame;
}

function moreButton(name: string, a: EditorActions): HTMLElement {
	const more = button("", "btn sm btn-icon files-edit-more", () => {
		openActionMenu({
			title: name,
			opener: more,
			anchor: more,
			anchorAlign: "end",
			items: [
				{ id: "copy", label: "Copiar" },
				{ id: "cancel", label: "Cancelar la edición", sepBefore: true },
			],
			onPick: (id) => {
				if (id === "copy") void copyMine(a.text(), more);
				else if (id === "cancel") a.cancel();
			},
		});
	});
	more.setAttribute("aria-label", "Más acciones del archivo");
	more.append(fileIcon("more"));
	return more;
}

/** Repaint what a change of state touches, keeping the editor mounted. */
export function refreshFrame(f: EditorFrame): void {
	updateHeader(f);
	renderPanel(f);
}

/** The header's dot, live meta and «Guardar». */
export function updateHeader(f: EditorFrame): void {
	const d = f.opts.d;
	const dirty = d.editor.dirty();
	f.dot.hidden = !dirty;
	f.meta.classList.toggle("is-dirty", dirty && !d.saving && !d.tooLarge);
	f.meta.textContent = d.saving
		? "Guardando…"
		: d.tooLarge
			? "Supera 1 MiB: no se puede guardar desde acá"
			: dirty
				? "Sin guardar"
				: d.savedAt
					? `Guardado ${clockTime(d.savedAt)}`
					: "Editando";
	f.save.disabled = d.saving || d.tooLarge || !dirty || d.diff !== null;
	f.save.setAttribute("aria-busy", String(d.saving));
}

/** The problem panel over the editor (`role="alert"`), or nothing. */
function renderPanel(f: EditorFrame): void {
	const { d, actions: a, name } = f.opts;
	const panel = f.panel;
	panel.replaceChildren();
	const p = d.problem;
	panel.hidden = p === null;
	if (p === null) {
		panel.removeAttribute("role");
		return;
	}
	panel.setAttribute("role", "alert");
	const text = el("p", "files-edit-panel-text");
	const actions = el("div", "files-edit-panel-actions");
	const copyBtn = (): HTMLButtonElement => {
		const b = button("Copiar lo mío", "btn sm", () => void copyMine(a.text(), b));
		return b;
	};
	const discardBtn = () => button("Descartar lo mío…", "btn sm danger", () => a.discard());
	switch (p.kind) {
		case "stale": {
			text.textContent = `⚠ ${name} cambió desde que lo abriste (probablemente lo editó un agente). Tus cambios siguen acá, sin guardar.`;
			if (d.diff === null) {
				actions.append(
					button("Ver lo que cambió", "btn sm", () => a.showDiff()),
					copyBtn(),
				);
			} else {
				actions.append(
					button("Volver a editar", "btn sm", () => {
						d.diff = null;
						a.repaint();
						d.editor.focus();
					}),
				);
			}
			const over = button("Sobrescribir…", "btn sm danger", () => a.overwrite());
			over.disabled = !f.opts.overwriteWithoutHash && p.hash === null && d.diff?.state !== "ready";
			actions.append(over, discardBtn());
			break;
		}
		case "gone":
			text.textContent = `${name} ya no existe en el disco (¿lo movió o borró un agente?). Tus cambios siguen acá.`;
			actions.append(copyBtn(), discardBtn());
			break;
		case "unknown":
			text.textContent =
				"No se sabe si se guardó: no hubo respuesta. Tus cambios siguen acá; volvé a abrir el archivo para comprobarlo.";
			actions.append(
				button("Comprobar", "btn sm", () => {
					d.problem = null;
					renderPanel(f);
					void a.check().then(() => a.repaint());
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
						a.save();
					}),
				);
			actions.append(copyBtn());
			break;
	}
	panel.append(text, actions);
}
