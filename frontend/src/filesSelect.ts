/**
 * filesSelect.ts — multiple selection in Files' tree (#895 R-D, fase 2,
 * @designer's design §2: CMP-17 selection, CMP-18 batch result). One way in
 * («Seleccionar» in the header's ⋯; on a desktop also Ctrl/⌘+click or
 * Shift+click on a row) and one way out («Cancelar» or Escape, or a batch
 * that left nothing behind). Three actions on what is marked: delete and
 * move (one `fs/batch` run each) and download (one `fs/archive` with every
 * path). The result `{done, skipped}` is said in place: a strip that stays
 * until closed, with the reasons in words and only the skipped still marked.
 */

import {
	batchWorkspace,
	type WorkspaceBatchResult,
	type WorkspaceEntry,
	WorkspaceFsError,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { workingIn } from "./filesAgents.js";
import * as edit from "./filesEdit.js";
import { type MoveItem, openMovePicker } from "./filesMove.js";
import { isLayer, pushLayer } from "./router.js";
import { isMobile } from "./sessionState.js";
import { button, el } from "./ui.js";
import { baseName, parentPath } from "./workspacePaths.js";

/** The backend's cap for one batch (workspaceWrite.ts BATCH_MAX_ITEMS). */
export const SELECT_MAX = 200;

export interface SelectHost {
	sessionId(): string | null;
	work(): string | null;
	entry(path: string): WorkspaceEntry | null;
	renderTree(): void;
	reloadDir(path: string): Promise<void>;
	/** The paths shown in the tree, in order (for Shift+arrows and Ctrl+A). */
	visibleRows(): string[];
	/** Download these paths as one archive (the folder download's flow). */
	download(paths: string[], title: string): Promise<void>;
	reveal(path: string, replace?: boolean): Promise<void>;
}

let host: SelectHost;
let active = false;
const marked = new Set<string>();
let anchor: string | null = null;
let running = false;

const view = document.getElementById("files-view");
const bar = document.getElementById("files-selbar");
const strip = document.getElementById("files-result");

export function initFilesSelect(h: SelectHost): void {
	host = h;
}

export function isSelecting(): boolean {
	return active;
}

/** The folder marked above `path` that already covers it (its descendants aren't sent), or null. */
export function coveredBy(path: string): string | null {
	for (const m of marked) if (path !== m && path.startsWith(`${m}/`)) return m;
	return null;
}

export function isMarked(path: string): boolean {
	return marked.has(path) || coveredBy(path) !== null;
}

/** What an action sends: the marked paths without those a marked folder already holds. */
export function effective(): string[] {
	return [...marked].filter((p) => coveredBy(p) === null).sort();
}

const LAYER = "files-select";

export function enter(path?: string): void {
	// A phone: the mode is an entry of its own, so Back leaves the mode
	// before it leaves Files (design §5).
	if (!active && isMobile()) pushLayer(LAYER);
	active = true;
	if (path !== undefined) mark(path, true);
	sync();
}

export function exit(): void {
	leave();
	// The mode's own entry goes too: Back must not «leave» it again.
	if (isLayer(LAYER)) history.back();
}

function leave(): void {
	active = false;
	marked.clear();
	anchor = null;
	sync();
}

// Back (the phone's gesture, or the browser's) out of the mode's entry.
window.addEventListener("popstate", () => {
	if (active && !isLayer(LAYER)) leave();
});

/** Session or work switch: nothing of another context's selection survives. */
export function resetSelection(): void {
	active = false;
	marked.clear();
	anchor = null;
	showResult(null);
	sync();
}

function selectable(path: string): boolean {
	const e = host.entry(path);
	return e !== null && !e.restricted && coveredBy(path) === null;
}

function mark(path: string, on: boolean): void {
	if (!selectable(path) && on) return;
	if (on) marked.add(path);
	else marked.delete(path);
	anchor = path;
}

export function toggle(path: string): void {
	mark(path, !marked.has(path));
	sync();
}

/** Shift+↑↓: mark from the anchor to `path`, as the rows are shown. */
export function extendTo(path: string): void {
	const rows = host.visibleRows();
	const a = rows.indexOf(anchor ?? path);
	const b = rows.indexOf(path);
	if (a < 0 || b < 0) {
		toggle(path);
		return;
	}
	for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
		const p = rows[i] as string;
		if (selectable(p)) marked.add(p);
	}
	sync();
}

/** Ctrl/⌘+A: everything shown in the folder of the focused row — not the whole tree. */
export function markSiblings(path: string): void {
	const dir = parentPath(path);
	for (const p of host.visibleRows()) if (parentPath(p) === dir && selectable(p)) marked.add(p);
	sync();
}

function sync(): void {
	view?.classList.toggle("files-selecting", active);
	host.renderTree();
	renderBar();
}

// ── The bar ─────────────────────────────────────────────────────────────────

function renderBar(): void {
	if (!bar) return;
	bar.hidden = !active;
	if (!active) {
		bar.replaceChildren();
		return;
	}
	const items = effective();
	const n = items.length;
	const over = n > SELECT_MAX;
	const count = el(
		"span",
		"files-selbar-count",
		over
			? `Seleccioná hasta ${SELECT_MAX}`
			: n === 0
				? "Ninguno seleccionado"
				: `${n} ${n === 1 ? "seleccionado" : "seleccionados"}`,
	);
	count.setAttribute("aria-live", "polite");
	const off = n === 0 || over || running;
	const moveBtn = button("Mover a…", "btn sm", () => void runMove(moveBtn));
	const dlBtn = button("Descargar", "btn sm", () => void runDownload());
	const delBtn = button("Eliminar…", "btn sm danger", () => void runDelete());
	for (const b of [moveBtn, dlBtn, delBtn]) b.disabled = off;
	if (!isMobile()) {
		const cancel = button("Cancelar", "btn sm files-selbar-cancel", () => exit());
		bar.replaceChildren(count, moveBtn, dlBtn, delBtn, cancel);
		return;
	}
	// A phone: one row at any text size — «Cancelar» is the ✕ before the
	// count, «Mover a…» and «Descargar» go to the ⋯ and «Eliminar…» stays
	// out. With «Mover a…» out too, at «Muy grande» on 360 px the count was
	// cut to nothing.
	const cancel = button("✕", "btn btn-icon sm files-selbar-cancel", () => exit(), "Cancelar");
	const more = button("⋯", "btn btn-icon sm", () =>
		openActionMenu({
			title: "Más acciones",
			opener: more,
			anchor: more,
			anchorAlign: "end",
			items: [
				{ id: "move", label: "Mover a…" },
				{ id: "download", label: "Descargar" },
			],
			onPick: (id) => {
				if (id === "move") void runMove(more);
				else void runDownload();
			},
		}),
	);
	more.setAttribute("aria-label", "Más acciones de la selección");
	more.setAttribute("aria-haspopup", "menu");
	more.disabled = off;
	bar.replaceChildren(cancel, count, delBtn, more);
}

// ── The actions ─────────────────────────────────────────────────────────────

/** The marked items that can go, and those a draft holds back (never sent). */
function sendable(): { send: string[]; drafts: string[] } {
	const send: string[] = [];
	const drafts: string[] = [];
	for (const p of effective()) (edit.hasUnsavedUnder(p) ? drafts : send).push(p);
	return { send, drafts };
}

function names(paths: string[]): string {
	const shown = paths.slice(0, 5).map((p) => {
		const e = host.entry(p);
		return `${baseName(p)}${e?.type === "dir" ? "/" : ""}`;
	});
	const rest = paths.length - shown.length;
	if (rest > 0) return `${shown.join(", ")} y ${rest} más`;
	return shown.length > 1
		? `${shown.slice(0, -1).join(", ")} y ${shown[shown.length - 1]}`
		: (shown[0] ?? "");
}

async function runDelete(retry?: string[]): Promise<void> {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null) return;
	const { send, drafts } = retry ? { send: retry, drafts: [] } : sendable();
	// Everything marked has a draft: nothing goes, and the result says why.
	if (send.length === 0) return report("delete", null, [], drafts, { done: [], skipped: [] });
	if (!edit.whenRunning(() => void runDelete(send))) return;
	if (!retry) {
		const dirs = send.filter((p) => host.entry(p)?.type === "dir").length;
		const files = send.length - dirs;
		const busy = workingIn(sid, work);
		const parts = [
			files ? `${files} ${files === 1 ? "archivo" : "archivos"}` : "",
			dirs ? `${dirs} ${dirs === 1 ? "carpeta" : "carpetas"} con todo lo que contienen` : "",
		].filter(Boolean);
		const ok = await confirmDialog({
			title: `Eliminar ${send.length} ${send.length === 1 ? "elemento" : "elementos"}`,
			message: `${busy ? `● @${busy.agent} está trabajando en ${work === null ? "el workspace principal" : "este trabajo"} ahora.\n\n` : ""}Se borran ${parts.join(" y ")}: ${names(send)}. No se puede deshacer desde la app; lo que está en git se recupera con git desde el Terminal.`,
			confirmLabel: busy ? "Eliminar igual" : `Eliminar ${send.length}`,
			cancelLabel: "Cancelar",
			danger: true,
			// A whole tree is irreversible: the count is typed (DEC-2).
			...(dirs > 0
				? {
						requireText: {
							expected: String(send.length),
							label: `Escribí ${send.length} para confirmar`,
						},
					}
				: {}),
		});
		if (!ok || sid !== host.sessionId() || work !== host.work()) return;
	}
	await runBatch("delete", send, null, drafts);
}

async function runMove(
	opener: HTMLElement | null,
	retry?: { paths: string[]; dest: string },
): Promise<void> {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null) return;
	const { send, drafts } = retry ? { send: retry.paths, drafts: [] } : sendable();
	if (send.length === 0) return report("move", null, [], drafts, { done: [], skipped: [] });
	if (!edit.whenRunning(() => void runMove(opener, retry))) return;
	let dest = retry?.dest ?? null;
	if (dest === null) {
		const items: MoveItem[] = send.flatMap((p) => {
			const e = host.entry(p);
			return e ? [{ path: p, entry: e }] : [];
		});
		const o = await openMovePicker(items, { sessionId: sid, work }, opener, true);
		if (!o || sid !== host.sessionId() || work !== host.work()) return;
		dest = o.dest;
	}
	await runBatch("move", send, dest, drafts);
}

async function runDownload(): Promise<void> {
	const items = effective();
	if (items.length === 0) return;
	await host.download(
		items,
		`Descargar ${items.length} ${items.length === 1 ? "elemento" : "elementos"}`,
	);
}

async function runBatch(
	op: "move" | "delete",
	paths: string[],
	dest: string | null,
	drafts: string[],
): Promise<void> {
	const sid = host.sessionId();
	const work = host.work();
	if (sid === null) return;
	running = true;
	renderBar();
	let result: WorkspaceBatchResult | null = null;
	let failure: WorkspaceFsError | null = null;
	try {
		result = await batchWorkspace(sid, op, paths, dest, work);
	} catch (err) {
		failure = err instanceof WorkspaceFsError ? err : new WorkspaceFsError(String(err), 0);
	}
	running = false;
	if (sid !== host.sessionId() || work !== host.work()) return;
	if (failure?.code === "session-not-running") {
		renderBar();
		edit.whenRunning(() => void runBatch(op, paths, dest, drafts));
		return;
	}
	// Whatever happened, the folders involved are read again.
	const dirs = new Set(paths.map(parentPath));
	if (dest !== null) dirs.add(dest);
	for (const p of result?.done ?? []) {
		edit.leave(p);
		marked.delete(p);
	}
	await Promise.all([...dirs].map((d) => host.reloadDir(d)));
	report(op, dest, paths, drafts, result, failure);
}

// ── The result (CMP-18) ─────────────────────────────────────────────────────

/** The reasons a batch (or the client) gives; any other is said as «No se pudo». */
const KNOWN_REASONS = new Set([
	"exists",
	"restricted",
	"outside-workspace",
	"not-found",
	"into-self",
	"contains-protected",
	"draft",
]);

/** A skipped item's reason in words (CMP-7: never the raw code). */
export function reasonText(reason: string): string {
	if (!KNOWN_REASONS.has(reason)) return "No se pudo";
	switch (reason) {
		case "exists":
			return "Ya existe en el destino";
		case "restricted":
		case "outside-workspace":
			return "Ruta protegida";
		case "not-found":
			return "Ya no existe (¿lo movió o borró un agente?)";
		case "into-self":
			return "No se puede mover una carpeta dentro de sí misma";
		case "contains-protected":
			return "Contiene .git o .st: se borra desde el Terminal";
		case "draft":
			return "Tiene cambios sin guardar";
		default:
			return "No se pudo";
	}
}

type Shown = {
	text: string;
	rows: Array<{ path: string; reason: string }>;
	retry: (() => void) | null;
} | null;

function report(
	op: "move" | "delete",
	dest: string | null,
	sent: string[],
	drafts: string[],
	result: WorkspaceBatchResult | null,
	failure: WorkspaceFsError | null = null,
): void {
	const total = sent.length + drafts.length;
	const where = dest === null ? "" : ` a ${dest === "" ? "la raíz" : `${dest}/`}`;
	if (failure || result === null) {
		const again =
			op === "delete"
				? () => void runDelete(sent)
				: () => void runMove(null, { paths: sent, dest: dest ?? "" });
		showResult({
			text: "No se pudo confirmar el resultado. Ya se volvieron a leer las carpetas.",
			rows: [],
			retry: again,
		});
		renderBar();
		return;
	}
	const skipped = [...result.skipped, ...drafts.map((path) => ({ path, reason: "draft" }))];
	const done = result.done.length;
	const verb = op === "delete" ? "eliminaron" : "movieron";
	if (skipped.length === 0) {
		showResult(null);
		exit();
		showToast(
			op === "delete"
				? `Se eliminaron ${done} ${done === 1 ? "elemento" : "elementos"}`
				: `Se movieron ${done} ${done === 1 ? "elemento" : "elementos"}${where}`,
		);
		return;
	}
	// The selection stays, with only what was not done, to resolve or retry.
	marked.clear();
	for (const s of skipped) marked.add(s.path);
	showResult({
		text:
			done === 0
				? `No se ${op === "delete" ? "eliminó" : "movió"} ninguno de los ${total}:`
				: `Se ${verb} ${done} de ${total}${where}. ${skipped.length === 1 ? "Este no" : `Estos ${skipped.length} no`}:`,
		rows: skipped,
		retry: null,
	});
	sync();
}

let shown: Shown = null;

function showResult(next: Shown): void {
	shown = next;
	if (!strip) return;
	strip.hidden = shown === null;
	strip.replaceChildren();
	if (!shown) return;
	const head = el("div", "files-result-head");
	head.append(el("p", "files-result-text", shown.text));
	if (shown.retry) head.append(button("Reintentar", "btn sm", shown.retry));
	head.append(
		button("Cerrar", "btn sm", () => showResult(null), "Cerrar el resultado (la selección queda)"),
	);
	strip.append(head);
	if (shown.rows.length > 0) {
		const list = el("ul", "files-result-list");
		for (const r of shown.rows) {
			const li = el("li");
			li.append(
				el("span", "files-result-name", baseName(r.path) || r.path),
				el("span", "files-result-reason", reasonText(r.reason)),
			);
			// An unknown code: the words say «No se pudo», the code goes to the title.
			if (!KNOWN_REASONS.has(r.reason)) li.title = r.reason;
			list.append(li);
		}
		strip.append(list);
	}
}
