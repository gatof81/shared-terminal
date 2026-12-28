/**
 * filesEdit.ts — editing a file in Files (#895 R-D, fase 1): the drafts,
 * saving, the `409 stale` conflict and the stopped-session strip. The
 * explorer (filesView.ts) owns the tree and the read-only preview and hands
 * this module a host; the editor's frame, conflict panel and CodeMirror's
 * chunk are editorHost.ts (CMP-22), shared with the agent's instructions.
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
import type { CodeEditor } from "./codeEditor.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import {
	buildFrame,
	checkSize,
	confirmCancel,
	confirmDiscard,
	confirmOverwrite,
	type EditDraft,
	type EditorActions,
	type EditorFrame,
	frameFits,
	isSaveKey,
	loadEditor,
	refreshFrame,
	settleUnknown,
	updateHeader,
	warnOnUnload,
} from "./editorHost.js";
import { workingIn } from "./filesAgents.js";
import { ApiError } from "./http.js";
import { refreshSessions } from "./sessionCore.js";
import { isMobile, sessions } from "./sessionState.js";
import { button, el } from "./ui.js";
import { baseName, parentPath } from "./workspacePaths.js";

/** The context in words: «Trabajo x» or «el workspace principal». */
export function contextLabel(work: string | null): string {
	return work === null ? "el workspace principal" : `Trabajo ${work}`;
}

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

interface Draft extends EditDraft {
	key: string;
	sessionId: string;
	work: string | null;
	path: string;
	/** A file always exists to edit: its hash is never null. */
	baseHash: string;
	bom: boolean;
	/** «No volver a preguntar…»: the agent's run (agent + its messages) this file was confirmed for. */
	confirmedRun: string | null;
}

const drafts = new Map<string, Draft>();
let host: FilesHost;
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
		loadEditor(),
		previewWorkspaceFile(sid, path, undefined, work),
	]);
	opening = null;
	if (sid !== host.sessionId() || work !== host.work() || host.selectedPath() !== path) return;
	if (loaded.status === "rejected") {
		showToast("No se pudo cargar el editor. Volvé a intentar.", true);
		host.renderPreview();
		return;
	}
	const mod = loaded.value;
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

let wasDirty = new WeakMap<Draft, boolean>();

/** The frame's header, if this draft is the one on screen. */
function header(d: Draft): void {
	if (layout?.key === d.key) updateHeader(layout);
}

function changed(d: Draft): void {
	checkSize(
		d,
		() => content(d),
		() => header(d),
	);
	header(d);
	const dirty = d.editor.dirty();
	if (wasDirty.get(d) !== dirty) {
		wasDirty.set(d, dirty);
		host.renderTree();
		renderChip();
	}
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
	header(d);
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
		await settle(d, body, snapshot);
		return;
	}
	d.problem = { kind: "error", text: "No se pudo guardar. Tus cambios siguen acá.", retry: true };
}

/** An answer that proves nothing: the file read back decides (editorHost's settleUnknown). */
async function settle(
	d: Draft,
	body: string,
	snapshot: ReturnType<CodeEditor["snapshot"]>,
): Promise<void> {
	const hash = await settleUnknown(d, body, async () => {
		const disk = await previewWorkspaceFile(d.sessionId, d.path, undefined, d.work);
		return disk.kind === "text" ? (disk.sha256 ?? null) : null;
	});
	if (hash !== null) saved(d, hash, snapshot);
}

// ── Leaving the editor ──────────────────────────────────────────────────────

async function cancel(d: Draft): Promise<void> {
	if (d.editor.dirty()) {
		const ok = await confirmCancel(baseName(d.path));
		if (!ok || drafts.get(d.key) !== d) return;
	}
	drop(d);
	host.reopen(d.path);
}

async function discardMine(d: Draft): Promise<void> {
	const ok = await confirmDiscard(baseName(d.path));
	if (!ok || drafts.get(d.key) !== d) return;
	drop(d);
	host.reopen(d.path);
}

async function overwrite(d: Draft): Promise<void> {
	const hash =
		d.diff?.state === "ready" ? d.diff.hash : d.problem?.kind === "stale" ? d.problem.hash : null;
	if (hash === null) return;
	const ok = await confirmOverwrite(baseName(d.path));
	if (!ok || drafts.get(d.key) !== d) return;
	await save(d, hash);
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
let layout: EditorFrame | null = null;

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
	if (layout && frameFits(layout, d.key, d)) {
		refreshFrame(layout);
		return;
	}
	const target = pane ?? layout?.root.parentElement ?? null;
	if (!target) return;
	layout?.merge?.destroy();
	layout = buildFrame(target, {
		key: d.key,
		name: baseName(d.path),
		d,
		actions: actionsOf(d),
		wrap: isMobile(),
		header: (name, actions) => host.header(name, "", actions),
		overwriteWithoutHash: false,
	});
}

function actionsOf(d: Draft): EditorActions {
	return {
		save: () => void save(d),
		cancel: () => void cancel(d),
		text: () => content(d),
		repaint: () => renderEdit(d),
		showDiff: () => void showDiff(d),
		overwrite: () => void overwrite(d),
		discard: () => void discardMine(d),
		check: () => settle(d, content(d), d.editor.snapshot()),
	};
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

warnOnUnload(() => [...drafts.values()].some((d) => d.editor.dirty()));

// Ctrl/⌘+S anywhere in Files while a file is being edited (CodeMirror has
// its own binding when it has the focus): save, never the browser's dialog.
document.getElementById("files-view")?.addEventListener("keydown", (e) => {
	if (!isSaveKey(e)) return;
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
