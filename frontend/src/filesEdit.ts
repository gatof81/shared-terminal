/**
 * filesEdit.ts — editing a file in Files (#895 R-D, fase 1): the drafts,
 * saving, the `409 stale` conflict and the stopped-session strip. The
 * explorer (filesView.ts) owns the tree and the read-only preview and hands
 * this module a host; CodeMirror itself is codeEditor.ts, loaded on the
 * first «Editar» only.
 *
 * Writes run inside the session's container (backend workspaceWrite.ts), so
 * saving needs the session running; reading does not.
 *
 * A draft is the buffer of one file, per (session, work, path), kept in
 * memory while it has changes: leaving the file, the view or the session
 * never asks anything (the phone's Back can't be cancelled anyway), coming
 * back shows it again, and only closing or reloading the tab warns
 * (`beforeunload`). A draft is never lost by a failed save.
 */

import {
	previewWorkspaceFile,
	startSession,
	type WorkspacePreview,
	writeWorkspaceFile,
} from "./api.js";
import { copyText } from "./clipboard.js";
import type { CodeEditor } from "./codeEditor.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { workingIn } from "./filesAgents.js";
import { clockTime } from "./format.js";
import { ApiError } from "./http.js";
import { refreshSessions } from "./sessionCore.js";
import { isMobile, sessions } from "./sessionState.js";
import { button, el } from "./ui.js";
import { baseName, parentPath } from "./workspacePaths.js";

/** The context in words: «Trabajo x» or «el workspace principal». */
export function contextLabel(work: string | null): string {
	return work === null ? "el workspace principal" : `Trabajo ${work}`;
}

/** The backend's cap for one write (workspaceWrite.ts WRITE_MAX_BYTES). */
export const EDIT_MAX_BYTES = 1024 * 1024;

/** What filesView.ts lends this module. */
export interface FilesHost {
	sessionId(): string | null;
	work(): string | null;
	/** The selected file's path, or null. */
	selectedPath(): string | null;
	/** Re-render the whole view (tree dots, header chip, preview). */
	render(): void;
	/** Re-render the preview pane only. */
	renderPreview(): void;
	renderTree(): void;
	/** Show this fresh read as the file's preview (no request). */
	setPreview(path: string, data: WorkspacePreview): void;
	/** Re-read the file into the read-only preview. */
	reopen(path: string): void;
	/** Re-read one folder of the tree. */
	reloadDir(path: string): void;
	/** Open a file (expanding the tree to it). */
	reveal(path: string): Promise<void>;
	/** The «‹ Archivos» button and the like: the preview header's shape. */
	header(name: string, meta: string, actions: HTMLElement[]): HTMLElement;
}

type Problem =
	| { kind: "stale"; hash: string | null }
	| { kind: "error"; text: string; retry: boolean }
	| { kind: "unknown" }
	| { kind: "gone" };

interface Draft {
	key: string;
	sessionId: string;
	work: string | null;
	path: string;
	editor: CodeEditor;
	/** sha256 of the disk version the buffer started from (or was last saved as). */
	baseHash: string;
	bom: boolean;
	saving: boolean;
	savedAt: Date | null;
	tooLarge: boolean;
	problem: Problem | null;
	/** «Ver lo que cambió»: the disk's version next to the buffer. */
	diff: null | { state: "loading" } | { state: "ready"; disk: string; hash: string };
	/** «No volver a preguntar…»: the agent's run (agent + its messages) this file was confirmed for. */
	confirmedRun: string | null;
	/** The agent-at-work confirmation is open: a second Ctrl+S does not stack another. */
	confirming: boolean;
}

const drafts = new Map<string, Draft>();
let host: FilesHost;
let mod: typeof import("./codeEditor.js") | null = null;
/** The file whose «Editar» is loading the editor and re-reading it. */
let opening: string | null = null;

const keyOf = (sessionId: string, work: string | null, path: string) =>
	`${sessionId}\u0000${work ?? ""}\u0000${path}`;

function current(path: string | null = host.selectedPath()): Draft | null {
	const sid = host.sessionId();
	if (sid === null || path === null) return null;
	return drafts.get(keyOf(sid, host.work(), path)) ?? null;
}

export function initFilesEdit(h: FilesHost): void {
	host = h;
}

// ── Queries for the explorer ────────────────────────────────────────────────

/** The file has a draft with changes (the tree's ●). */
export function isDirty(path: string): boolean {
	const d = current(path);
	return d?.editor.dirty() === true;
}

/** The selected file is shown in the editor instead of the preview. */
export function isEditing(path: string): boolean {
	return current(path) !== null;
}

export function isOpening(path: string): boolean {
	return opening === path;
}

/** Drafts with changes of this session and workspace (the header's chip). */
function dirtyHere(): Draft[] {
	const sid = host.sessionId();
	const work = host.work();
	return [...drafts.values()].filter(
		(d) => d.sessionId === sid && d.work === work && d.editor.dirty(),
	);
}

/** A preview of the file was read: a draft whose base is no longer on disk is in conflict. */
export function onPreviewLoaded(path: string, data: WorkspacePreview): void {
	const d = current(path);
	if (!d || d.saving || d.problem !== null) return;
	if (data.kind !== "text" || data.sha256 === undefined) {
		d.problem = { kind: "stale", hash: null };
	} else if (data.sha256 !== d.baseHash) {
		d.problem = { kind: "stale", hash: data.sha256 };
	}
}

/**
 * Reading the file again failed: a 404 means its draft has nothing left to
 * save onto (moved or deleted meanwhile) — said in the panel, with «Copiar
 * lo mío». Any other failure says nothing new: the buffer stays editable
 * and a save will tell what it finds.
 */
export function onPreviewFailed(path: string, httpStatus: number): void {
	const d = current(path);
	if (!d || d.saving || d.problem !== null) return;
	if (httpStatus === 404) d.problem = { kind: "gone" };
}

/**
 * The person moves away from the file shown (another file, another view,
 * another session): its editor is taken off the page and a draft without
 * changes or problems is dropped — there is nothing to come back to.
 */
export function leave(path: string | null): void {
	const d = current(path);
	if (!d) return;
	layout?.merge?.destroy();
	d.editor.unmount();
	if (!d.editor.dirty() && d.problem === null && !d.saving) drop(d);
	layout = null;
}

function drop(d: Draft): void {
	d.editor.unmount();
	drafts.delete(d.key);
	if (layout?.key === d.key) layout = null;
	renderChip();
}

// ── Starting to edit ────────────────────────────────────────────────────────

function running(): boolean {
	const s = sessions.find((x) => x.sessionId === host.sessionId());
	return s?.status === "running";
}

/**
 * «Editar»: load the editor's chunk and read the file again at the same
 * time, so the edit starts from what is on disk now (an old `baseHash`
 * would be a certain 409 on the first save).
 */
export async function beginEdit(path: string): Promise<void> {
	if (!running()) {
		showStrip(() => {
			if (host.selectedPath() === path) void beginEdit(path);
		});
		return;
	}
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null || opening !== null) return;
	opening = path;
	host.renderPreview();
	const [loaded, read] = await Promise.allSettled([
		mod ? Promise.resolve(mod) : import("./codeEditor.js"),
		previewWorkspaceFile(sid, path, undefined, work),
	]);
	opening = null;
	if (sid !== host.sessionId() || work !== host.work() || host.selectedPath() !== path) return;
	if (loaded.status === "rejected") {
		showToast("No se pudo cargar el editor. Volvé a intentar.", true);
		host.renderPreview();
		return;
	}
	mod = loaded.value;
	if (read.status === "rejected") {
		showToast("No se pudo volver a leer el archivo. Volvé a intentar.", true);
		host.renderPreview();
		return;
	}
	const data = read.value;
	host.setPreview(path, data);
	if (data.kind !== "text" || data.truncated || data.sha256 === undefined) {
		showToast("Este archivo ya no se puede editar desde acá.", true);
		host.renderPreview();
		return;
	}
	const key = keyOf(sid, work, path);
	const draft: Draft = {
		key,
		sessionId: sid,
		work,
		path,
		baseHash: data.sha256,
		bom: data.bom === true,
		saving: false,
		savedAt: null,
		tooLarge: false,
		problem: null,
		diff: null,
		confirmedRun: null,
		confirming: false,
		editor: new mod.CodeEditor(data.content, {
			filename: baseName(path),
			crlf: mod.detectCrlf(data.content),
			wrap: isMobile(),
			onChange: () => changed(draft),
			onSave: () => void save(draft),
		}),
	};
	drafts.set(key, draft);
	host.renderPreview();
	draft.editor.focus();
}

// ── Changes and the size cap ────────────────────────────────────────────────

let sizeTimer: ReturnType<typeof setTimeout> | null = null;
let wasDirty = new WeakMap<Draft, boolean>();

function changed(d: Draft): void {
	// Under a third of the cap in UTF-16 units it can't exceed it in UTF-8
	// bytes (≤ 3 per unit): no encode per keystroke on ordinary files.
	if (d.editor.length * 3 <= EDIT_MAX_BYTES) {
		d.tooLarge = false;
	} else {
		if (sizeTimer !== null) clearTimeout(sizeTimer);
		sizeTimer = setTimeout(() => {
			sizeTimer = null;
			d.tooLarge = utf8Bytes(content(d)) > EDIT_MAX_BYTES;
			updateHeader(d);
		}, 250);
	}
	updateHeader(d);
	const dirty = d.editor.dirty();
	if (wasDirty.get(d) !== dirty) {
		wasDirty.set(d, dirty);
		host.renderTree();
		renderChip();
	}
}

function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

/** What goes to disk: the buffer, with the BOM the file had. */
function content(d: Draft): string {
	const text = d.editor.text();
	return d.bom ? `﻿${text}` : text;
}

// ── Saving ──────────────────────────────────────────────────────────────────

/**
 * Save the buffer if the file on disk is still `baseHash` (or `overwrite`,
 * the hash the person chose to replace). The draft stays in edit mode.
 */
async function save(d: Draft, overwrite?: string): Promise<void> {
	if (d.saving || d.tooLarge) return;
	if (overwrite === undefined && !d.editor.dirty()) return;
	if (!running()) {
		showStrip(() => resave(d.key));
		return;
	}
	// An agent runs a message in this same context: confirm once per file
	// and per run (a confirmation at every Ctrl+S gets accepted unread). An
	// overwrite already had its own confirmation. The hash check still holds.
	const w = overwrite === undefined ? workingIn(d.sessionId, d.work) : null;
	if (w && d.confirmedRun !== `${w.agent}:${w.run}`) {
		if (d.confirming) return;
		d.confirming = true;
		const box = {
			label: `No volver a preguntar para este archivo mientras @${w.agent} siga con este mensaje`,
			checked: false,
		};
		const ok = await confirmDialog({
			title: `@${w.agent} está trabajando acá`,
			message: `Está ejecutando un mensaje en ${contextLabel(d.work)}. Si guardás ahora, sus cambios pueden pisar los tuyos o al revés. Si el archivo cambió desde que lo abriste, igual vas a ver el conflicto.`,
			confirmLabel: "Guardar igual",
			cancelLabel: "Cancelar",
			cautious: true,
			checkbox: box,
		});
		d.confirming = false;
		if (!ok || drafts.get(d.key) !== d || d.saving) return;
		if (box.checked) d.confirmedRun = `${w.agent}:${w.run}`;
	}
	d.saving = true;
	updateHeader(d);
	const body = content(d);
	const snapshot = d.editor.snapshot();
	try {
		const r = await writeWorkspaceFile(d.sessionId, d.path, body, overwrite ?? d.baseHash, d.work);
		saved(d, r.sha256, snapshot);
	} catch (err) {
		const e = err instanceof ApiError ? err : new ApiError(0, null, String(err));
		await failed(d, e, body, snapshot);
	} finally {
		d.saving = false;
		if (drafts.get(d.key) === d) {
			// renderEdit, not only the header and panel: a save from the
			// comparison («Sobrescribir») goes back to the editor.
			renderEdit(d);
			host.renderTree();
			renderChip();
		}
	}
}

function saved(d: Draft, hash: string, snapshot: ReturnType<CodeEditor["snapshot"]>): void {
	d.baseHash = hash;
	d.savedAt = new Date();
	d.problem = null;
	d.diff = null;
	d.editor.markSaved(snapshot);
	wasDirty.set(d, d.editor.dirty());
	host.reloadDir(parentPath(d.path));
}

async function failed(
	d: Draft,
	e: ApiError,
	body: string,
	snapshot: ReturnType<CodeEditor["snapshot"]>,
): Promise<void> {
	if (e.code === "stale") {
		d.problem = {
			kind: "stale",
			hash: typeof e.body.sha256 === "string" ? e.body.sha256 : null,
		};
		return;
	}
	if (e.code === "session-not-running") {
		showStrip(() => resave(d.key));
		return;
	}
	if (e.code === "too-large") {
		d.tooLarge = true;
		return;
	}
	if (e.code === "not-found") {
		d.problem = { kind: "gone" };
		return;
	}
	if (e.status === 403) {
		d.problem = {
			kind: "error",
			text: "Esta ruta no se puede escribir desde la interfaz.",
			retry: false,
		};
		return;
	}
	if (e.code === "work-not-active") {
		d.problem = {
			kind: "error",
			text: "Este trabajo ya no está activo: no se puede guardar acá.",
			retry: false,
		};
		return;
	}
	if (e.status === 0 || e.code === "outcome-unknown") {
		// The write may or may not have happened: read the file back and
		// decide by its hash instead of guessing.
		await settleUnknown(d, body, snapshot);
		return;
	}
	d.problem = { kind: "error", text: "No se pudo guardar. Tus cambios siguen acá.", retry: true };
}

async function sha256Hex(text: string): Promise<string | null> {
	try {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
		return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
	} catch {
		return null; // no WebCrypto (an insecure origin): can't compare
	}
}

/** After an answer that proves nothing: is the disk now what we sent, what we had, or else? */
async function settleUnknown(
	d: Draft,
	body: string,
	snapshot: ReturnType<CodeEditor["snapshot"]>,
): Promise<void> {
	try {
		const [disk, mine] = await Promise.all([
			previewWorkspaceFile(d.sessionId, d.path, undefined, d.work),
			sha256Hex(body),
		]);
		const hash = disk.kind === "text" ? (disk.sha256 ?? null) : null;
		if (mine !== null && hash === mine) {
			saved(d, hash, snapshot);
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

// ── Leaving the editor ──────────────────────────────────────────────────────

async function cancel(d: Draft): Promise<void> {
	if (d.editor.dirty()) {
		const ok = await confirmDialog({
			title: `¿Descartar tus cambios en ${baseName(d.path)}?`,
			confirmLabel: "Descartar cambios",
			cancelLabel: "Seguir editando",
			danger: true,
		});
		if (!ok || drafts.get(d.key) !== d) return;
	}
	drop(d);
	host.reopen(d.path);
}

async function discardMine(d: Draft): Promise<void> {
	const ok = await confirmDialog({
		title: "Descartar tus cambios",
		message: `Se carga la versión del disco de ${baseName(d.path)} y se pierde lo que escribiste.`,
		confirmLabel: "Descartar lo mío",
		cancelLabel: "Cancelar",
		danger: true,
	});
	if (!ok || drafts.get(d.key) !== d) return;
	drop(d);
	host.reopen(d.path);
}

async function overwrite(d: Draft): Promise<void> {
	const hash =
		d.diff?.state === "ready" ? d.diff.hash : d.problem?.kind === "stale" ? d.problem.hash : null;
	if (hash === null) return;
	const ok = await confirmDialog({
		title: `Sobrescribir ${baseName(d.path)}`,
		message:
			"La versión actual del archivo se reemplaza por la tuya. Lo que cambió desde que lo abriste se pierde.",
		confirmLabel: "Sobrescribir",
		cancelLabel: "Cancelar",
		danger: true,
	});
	if (!ok || drafts.get(d.key) !== d) return;
	await save(d, hash);
}

async function copyMine(d: Draft, origin: HTMLElement): Promise<void> {
	const ok = await copyText(content(d), origin);
	showToast(ok ? "Tus cambios se copiaron" : "No se pudo copiar", !ok);
}

async function showDiff(d: Draft): Promise<void> {
	d.diff = { state: "loading" };
	renderEdit(d);
	try {
		const disk = await previewWorkspaceFile(d.sessionId, d.path, undefined, d.work);
		if (drafts.get(d.key) !== d || d.diff?.state !== "loading") return;
		if (disk.kind !== "text" || disk.truncated || disk.sha256 === undefined) {
			d.diff = null;
			d.problem = { kind: "stale", hash: null };
			showToast("La versión del disco ya no es un texto que se pueda comparar acá.", true);
		} else {
			d.diff = { state: "ready", disk: disk.content, hash: disk.sha256 };
			d.problem = { kind: "stale", hash: disk.sha256 };
		}
	} catch (err) {
		if (drafts.get(d.key) !== d) return;
		d.diff = null;
		showToast(
			err instanceof ApiError && err.status === 404
				? "El archivo ya no existe en el disco."
				: "No se pudo leer la versión del disco. Volvé a intentar.",
			true,
		);
	}
	renderEdit(d);
}

// ── Rendering ───────────────────────────────────────────────────────────────

/** The edit pane on screen: kept across re-renders so CodeMirror keeps focus and scroll. */
let layout: {
	key: string;
	root: HTMLElement;
	dot: HTMLElement;
	meta: HTMLElement;
	save: HTMLButtonElement;
	panel: HTMLElement;
	body: HTMLElement;
	merge: { destroy: () => void } | null;
	mode: "edit" | "loading" | "diff";
} | null = null;

/** Render the selected file's draft into the preview pane. */
export function renderEditor(pane: HTMLElement): void {
	const d = current();
	if (!d) return;
	renderEdit(d, pane);
}

function renderEdit(d: Draft, pane?: HTMLElement): void {
	// Without a pane, only the draft already on screen re-renders: an answer
	// that arrives after the person opened another file never draws over it.
	if (!pane && layout?.key !== d.key) return;
	const mode = d.diff === null ? "edit" : d.diff.state === "loading" ? "loading" : "diff";
	if (layout && layout.key === d.key && layout.mode === mode && layout.root.isConnected) {
		updateHeader(d);
		renderPanel(d);
		return;
	}
	const target = pane ?? layout?.root.parentElement ?? null;
	if (!target) return;
	layout?.merge?.destroy();
	d.editor.unmount();

	const name = baseName(d.path);
	const saveBtn = button("Guardar", "btn sm primary", () => void save(d));
	const actions: HTMLElement[] = [
		button("Cancelar", "btn sm files-edit-cancel", () => void cancel(d)),
		saveBtn,
		moreButton(d),
	];
	const header = host.header(name, "", actions);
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
	const root = el("div", "files-edit");
	root.dataset.mode = mode;
	root.append(header, panel, body);
	target.replaceChildren(root);
	layout = { key: d.key, root, dot, meta, save: saveBtn, panel, body, merge: null, mode };

	if (d.diff === null) {
		d.editor.mount(body);
	} else if (d.diff.state === "loading") {
		body.appendChild(el("p", "files-edit-loading", "Leyendo la versión del disco…"));
	} else if (mod) {
		const caption = el("div", "files-edit-diff-caption", "Disco ↔ Tus cambios");
		body.appendChild(caption);
		const host2 = el("div", "files-edit-merge");
		body.appendChild(host2);
		layout.merge = mod.mountMergeView(host2, {
			disk: d.diff.disk,
			mine: d.editor.text(),
			filename: name,
			crlf: mod.detectCrlf(d.diff.disk) || mod.detectCrlf(d.editor.text()),
			wrap: isMobile(),
		});
	}
	updateHeader(d);
	renderPanel(d);
}

function moreButton(d: Draft): HTMLElement {
	const more = button("", "btn sm btn-icon files-edit-more", () => {
		openActionMenu({
			title: baseName(d.path),
			opener: more,
			anchor: more,
			anchorAlign: "end",
			items: [
				{ id: "copy", label: "Copiar" },
				{ id: "cancel", label: "Cancelar la edición", sepBefore: true },
			],
			onPick: (id) => {
				if (id === "copy") void copyMine(d, more);
				else if (id === "cancel") void cancel(d);
			},
		});
	});
	more.setAttribute("aria-label", "Más acciones del archivo");
	more.append(fileIcon("more"));
	return more;
}

function updateHeader(d: Draft): void {
	if (!layout || layout.key !== d.key) return;
	const dirty = d.editor.dirty();
	layout.dot.hidden = !dirty;
	layout.meta.classList.toggle("is-dirty", dirty && !d.saving && !d.tooLarge);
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

function renderPanel(d: Draft): void {
	if (!layout || layout.key !== d.key) return;
	const panel = layout.panel;
	panel.replaceChildren();
	const p = d.problem;
	panel.hidden = p === null;
	if (p === null) {
		panel.removeAttribute("role");
		return;
	}
	panel.setAttribute("role", "alert");
	const name = baseName(d.path);
	const text = el("p", "files-edit-panel-text");
	const actions = el("div", "files-edit-panel-actions");
	const copyBtn = (): HTMLButtonElement => {
		const b = button("Copiar lo mío", "btn sm", () => void copyMine(d, b));
		return b;
	};
	switch (p.kind) {
		case "stale": {
			text.textContent = `⚠ ${name} cambió desde que lo abriste (probablemente lo editó un agente). Tus cambios siguen acá, sin guardar.`;
			if (d.diff === null) {
				actions.append(
					button("Ver lo que cambió", "btn sm", () => void showDiff(d)),
					copyBtn(),
				);
			} else {
				actions.append(
					button("Volver a editar", "btn sm", () => {
						d.diff = null;
						renderEdit(d);
						d.editor.focus();
					}),
				);
			}
			const over = button("Sobrescribir…", "btn sm danger", () => void overwrite(d));
			// Without the disk's hash there is nothing safe to overwrite against.
			over.disabled = p.hash === null && d.diff?.state !== "ready";
			actions.append(
				over,
				button("Descartar lo mío…", "btn sm danger", () => void discardMine(d)),
			);
			break;
		}
		case "gone":
			text.textContent = `${name} ya no existe en el disco (¿lo movió o borró un agente?). Tus cambios siguen acá.`;
			actions.append(
				copyBtn(),
				button("Descartar lo mío…", "btn sm danger", () => void discardMine(d)),
			);
			break;
		case "unknown":
			text.textContent =
				"No se sabe si se guardó: no hubo respuesta. Tus cambios siguen acá; volvé a abrir el archivo para comprobarlo.";
			actions.append(
				button("Comprobar", "btn sm", () => {
					d.problem = null;
					renderPanel(d);
					void settleUnknown(d, content(d), d.editor.snapshot()).then(() => {
						updateHeader(d);
						renderPanel(d);
					});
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
						void save(d);
					}),
				);
			actions.append(copyBtn());
			break;
	}
	panel.append(text, actions);
}

// ── The header's «● N sin guardar» chip ─────────────────────────────────────

const chipBtn = document.getElementById("files-drafts-btn") as HTMLButtonElement | null;

export function renderChip(): void {
	if (!chipBtn) return;
	const list = dirtyHere();
	chipBtn.hidden = list.length === 0;
	const dot = el("span", undefined, "● ");
	dot.setAttribute("aria-hidden", "true");
	// A phone shows «● N» (the words would push the breadcrumbs out); the
	// name says it whole.
	chipBtn.replaceChildren(
		dot,
		String(list.length),
		el("span", "files-drafts-word", " sin guardar"),
	);
	chipBtn.title = "Archivos con cambios sin guardar: elegir uno";
	chipBtn.setAttribute("aria-label", `${list.length} sin guardar: elegir uno`);
}

chipBtn?.addEventListener("click", () => {
	const list = dirtyHere();
	openActionMenu({
		title: "Sin guardar",
		opener: chipBtn,
		anchor: chipBtn,
		anchorAlign: "end",
		items: list.map((d) => ({ id: d.path, label: d.path })),
		onPick: (path) => void host.reveal(path),
	});
});

window.addEventListener("beforeunload", (e) => {
	if (![...drafts.values()].some((d) => d.editor.dirty())) return;
	e.preventDefault();
	e.returnValue = "";
});

// Ctrl/⌘+S anywhere in Files while a file is being edited (CodeMirror has
// its own binding when it has the focus): save, never the browser's dialog.
document.getElementById("files-view")?.addEventListener("keydown", (e) => {
	if (e.defaultPrevented) return; // CodeMirror's own Mod-s already ran
	if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
	const d = current();
	if (!d) return;
	e.preventDefault();
	void save(d);
});

// ── The stopped-session strip ───────────────────────────────────────────────

/** What the person asked for while the session was stopped: it runs once it does. */
type Pending = () => void;
let strip: { pending: Pending; starting: boolean; error: boolean } | null = null;
const stripEl = document.getElementById("files-strip");

function showStrip(pending: Pending): void {
	strip = { pending, starting: false, error: false };
	renderStrip();
}

export function clearStrip(): void {
	strip = null;
	renderStrip();
}

function renderStrip(): void {
	if (!stripEl) return;
	stripEl.replaceChildren();
	stripEl.hidden = strip === null;
	if (strip === null) return;
	const s = sessions.find((x) => x.sessionId === host.sessionId());
	stripEl.setAttribute("role", strip.error ? "alert" : "status");
	stripEl.appendChild(
		el(
			"p",
			undefined,
			strip.error
				? "No se pudo poner en marcha la sesión."
				: "ℹ Editar corre dentro del contenedor de la sesión, que está detenida.",
		),
	);
	if (s?.status === "stopped") {
		const go = button(
			strip.error ? "Reintentar" : "Poner en marcha",
			"btn sm primary",
			() => void startHere(),
		);
		go.disabled = strip.starting;
		go.setAttribute("aria-busy", String(strip.starting));
		stripEl.appendChild(go);
	}
	const close = button("×", "btn sm btn-icon", clearStrip, "Cerrar el aviso");
	stripEl.appendChild(close);
}

async function startHere(): Promise<void> {
	const sid = host.sessionId();
	if (!strip || sid === null) return;
	strip.starting = true;
	strip.error = false;
	renderStrip();
	try {
		await startSession(sid);
		await refreshSessions();
	} catch {
		if (strip && sid === host.sessionId()) {
			strip.starting = false;
			strip.error = true;
			renderStrip();
		}
	}
}

/**
 * Every session-list sync: once the session runs, the strip goes and the
 * action it held continues on its own — the intention was already clear.
 */
export function onSessionSync(): void {
	if (strip === null || !running()) return;
	const pending = strip.pending;
	strip = null;
	renderStrip();
	pending();
}

function resave(key: string): void {
	const d = drafts.get(key);
	if (d) void save(d);
}

/**
 * A write needs the session running (it runs inside the container): true
 * if it does; else the strip, and `run` continues by itself once it runs.
 */
export function whenRunning(run: () => void): boolean {
	if (running()) return true;
	showStrip(run);
	return false;
}

/** Some unsaved draft is at `path` or under it (a folder). */
export function hasUnsavedUnder(path: string): boolean {
	const sid = host.sessionId();
	const work = host.work();
	return [...drafts.values()].some(
		(d) =>
			d.sessionId === sid &&
			d.work === work &&
			(d.path === path || d.path.startsWith(`${path}/`)) &&
			(d.editor.dirty() || d.saving || d.problem !== null),
	);
}

/** For tests: forget every draft. */
export function resetDraftsForTest(): void {
	for (const d of drafts.values()) d.editor.unmount();
	drafts.clear();
	layout = null;
	opening = null;
	strip = null;
	wasDirty = new WeakMap();
}
