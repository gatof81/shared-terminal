/**
 * filesView.ts — the Workspace Explorer: a read-only "Files" view of the
 * active session's persistent workspace, alongside the terminal.
 *
 * The view is an OVERLAY over the terminal; the switching mechanics and
 * the terminal invariant (never disconnect / resize / dispose the
 * terminal) live in viewSwitch.ts, shared with the Git view. This module
 * owns the explorer's data and rendering only.
 *
 * Files works for stopped / soft-deleted sessions too: the backend reads
 * the host bind mount, no container needed. sessionCore opens such
 * sessions straight into this view with the Terminal toggle disabled.
 *
 * All file content is rendered via textContent / DOM construction
 * (markdown.ts, highlight.ts) — never innerHTML.
 */

import {
	downloadSessionFile,
	fetchWorkspaceImage,
	listWorkspaceDir,
	previewWorkspaceFile,
	type WorkspaceEntry,
	type WorkspaceListing,
	type WorkspacePreview,
} from "./api.js";
import { copyText } from "./clipboard.js";
import { openActionMenu } from "./components/actionMenu.js";
import { showCopySuccessToast, showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import * as actions from "./filesActions.js";
import { onWorkingChange, workingIn } from "./filesAgents.js";
import * as edit from "./filesEdit.js";
import * as git from "./filesGit.js";
import { initFilesSearch, resetSearch } from "./filesSearch.js";
import * as sel from "./filesSelect.js";
import * as uploads from "./filesUpload.js";
import { formatBytes, libraryDate } from "./format.js";
import { onRootGitStatus, showGitChange } from "./gitView.js";
import { highlightCode, languageForFile } from "./highlight.js";
import { ApiError } from "./http.js";
import { renderMarkdown } from "./markdown.js";
import { saveBlob } from "./saveBlob.js";
import { activeSessionId, isMobile, sessions } from "./sessionState.js";
import { inTools, onWorkChange, reportWorkGone, workFor } from "./toolsContext.js";
import { button, el, retryButton, serverErrorText, stateBox } from "./ui.js";
import {
	getView,
	onSessionSync,
	onViewChange,
	reflectRoute,
	registerRouteDetail,
	routeBack,
} from "./viewSwitch.js";
import {
	ancestorsOf,
	baseName,
	breadcrumbsFor,
	joinPath,
	parentPath,
	resolveRelativeLink,
} from "./workspacePaths.js";

// ── DOM ─────────────────────────────────────────────────────────────────────
const breadcrumbsEl = document.getElementById("files-breadcrumbs")!;
const refreshBtn = document.getElementById("files-refresh-btn") as HTMLButtonElement;
const filesBody = document.getElementById("files-body")!;
const treeEl = document.getElementById("files-tree")!;
const previewEl = document.getElementById("files-preview")!;
const agentEl = document.getElementById("files-agent");
const contextEl = document.getElementById("files-context");
const gitLineEl = document.getElementById("files-git-line");

/** The session Files shows is running (git, writes) — reads don't need it. */
function sessionRunning(): boolean {
	return sessions.find((x) => x.sessionId === stateSessionId)?.status === "running";
}

/** Read the root's git status (marks) — only with the session running. */
function readGit(): void {
	if (stateSessionId !== null && sessionRunning()) git.refreshGit();
}

/** After a write from Files: the marks follow 1 s later. */
function wroteSoon(): void {
	if (sessionRunning()) git.refreshSoon();
}

let wasRunning = false;
/** The marks are read once the root has listed (Files shown, ↻). */
let gitWanted = false;

// ── State ───────────────────────────────────────────────────────────────────

/** Session the cached explorer state below belongs to. */
let stateSessionId: string | null = null;
/** …and its workspace: null = the principal one, else a work (toolsContext.ts). */
let stateWork: string | null = null;
// Bumped on every session switch; async results carrying an older value
// are dropped so a slow listing for session A never renders into B.
let generation = 0;

interface DirState {
	listing: WorkspaceListing | null;
	loading: boolean;
	error: { message: string; status: number } | null;
}
const dirs = new Map<string, DirState>();
const expanded = new Set<string>([""]);

type Selected = { path: string; entry: WorkspaceEntry | null };
let selected: Selected | null = null;

type PreviewState =
	| { status: "none" }
	| { status: "loading"; path: string }
	| { status: "error"; path: string; message: string; httpStatus: number }
	| {
			status: "loaded";
			path: string;
			data: WorkspacePreview;
			imageUrl: string | null;
			imageError: string | null;
	  };
let preview: PreviewState = { status: "none" };
let previewToken = 0;
// Aborts the superseded preview/image request when the user moves on, so
// clicking quickly through files doesn't leave a queue of server-side
// reads (each holding one of the backend's per-user preview slots).
let previewAbort: AbortController | null = null;

// The reveal in flight (a route's path, a breadcrumb, a Markdown link):
// each await re-checks it, so a newer reveal, the person's own click, a
// view change or a session switch leaves the older one without effect.
let revealToken = 0;

// Persisted per page-load across files: someone reading docs wants every
// .md rendered; someone reviewing markup wants source for all of them.
let markdownMode: "rendered" | "source" = "rendered";
// The breadcrumbs are folded for the width they had: drawn again when that
// changes (the window, the «sin guardar» chip coming or going).
let crumbsWidth = 0;
let jsonPretty = false;

export const MARKDOWN_RENDER_MAX_CHARS = 256 * 1024;
// Mobile is single-pane: tree OR preview.
let mobilePane: "tree" | "preview" = "tree";

// ── View switching ──────────────────────────────────────────────────────────

export function isFilesViewActive(): boolean {
	return getView() === "files";
}

onViewChange((next) => {
	if (next !== "files") {
		revealToken++; // a reveal pending for a view that is gone is void
		edit.leave(selected?.path ?? null); // the draft stays; its editor leaves the page
		return;
	}
	// The marks are read again on every return to Files (no polling) —
	// once the root lists: a work that is gone gets no git read at all.
	if (stateSessionId !== null && !dirs.get("")?.listing) {
		gitWanted = true;
		void loadDir("");
	} else readGit();
	renderAll();
});

/**
 * Re-sync with the active session. Runs on every `syncSessionViews()`
 * (sessionCore's updateToolbar — every session selection / teardown —
 * and logout), after viewSwitch has settled which view is up.
 */
onSessionSync(syncFilesView);
onWorkChange(syncFilesView);

// Route detail = the selected path (#/sessions/<id>/files/<path>).
registerRouteDetail("files", {
	current: () => selected?.path ?? null,
	apply: (path) => void revealPath(path ?? ""),
});

function syncFilesView(): void {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s) {
		resetState(null);
		return;
	}
	if (s.sessionId !== stateSessionId || workFor(s.sessionId) !== stateWork) {
		resetState(s.sessionId);
		if (isFilesViewActive()) {
			void loadDir("");
			renderAll();
		}
	}
	// A stopped session the person asked to start: once it runs, the
	// edit or save it held continues.
	edit.onSessionSync();
	// Started (or stopped) meanwhile: the marks and their line follow.
	const running = sessionRunning();
	if (running !== wasRunning) {
		wasRunning = running;
		if (isFilesViewActive()) {
			if (running) readGit();
			renderTree();
			renderGitLine();
		}
	}
	// No unconditional renderAll here: this runs on every session-list
	// poll, and rebuilding the preview would reset its scroll position
	// and drop the user's text selection every few seconds.
}

function resetState(sessionId: string | null): void {
	if (stateSessionId !== null) edit.leave(selected?.path ?? null);
	edit.clearStrip();
	resetSearch();
	sel.resetSelection();
	uploads.resetUploads();
	fresh.clear();
	generation++;
	revealToken++;
	previewAbort?.abort();
	previewAbort = null;
	stateSessionId = sessionId;
	stateWork = workFor(sessionId);
	dirs.clear();
	expanded.clear();
	expanded.add("");
	selected = null;
	clearPreview();
	mobilePane = "tree";
}

// ── Data loading ────────────────────────────────────────────────────────────

async function loadDir(path: string): Promise<void> {
	const sessionId = stateSessionId;
	if (sessionId === null) return;
	const gen = generation;
	const prev = dirs.get(path);
	dirs.set(path, { listing: prev?.listing ?? null, loading: true, error: null });
	renderTree();
	try {
		const listing = await listWorkspaceDir(sessionId, path, stateWork);
		if (gen !== generation) return;
		dirs.set(path, { listing, loading: false, error: null });
		if (path === "" && gitWanted) {
			gitWanted = false;
			readGit();
		}
	} catch (err) {
		if (gen !== generation) return;
		const status = err instanceof ApiError ? err.status : 0;
		// The work is gone (cleaned) or not this session's: Herramientas shows
		// it as one state over the whole view, never a retry by another path.
		// Only its root says so: a subfolder's 404 (deleted since the parent
		// was listed) or 403 (restricted) is that folder's error.
		if (path === "" && stateWork !== null && (status === 404 || status === 403))
			reportWorkGone(sessionId, stateWork);
		dirs.set(path, {
			listing: null,
			loading: false,
			error: { message: (err as Error).message, status },
		});
	}
	renderTree();
	if (selected?.path === path) renderPreview();
}

/** Drop the preview and invalidate any in-flight preview request. */
function clearPreview(): void {
	previewToken++;
	previewAbort?.abort();
	previewAbort = null;
	setPreview({ status: "none" });
}

function setPreview(next: PreviewState): void {
	// Free the previous image blob — object URLs pin their Blob until
	// revoked, and an image-heavy browse would otherwise accumulate them.
	if (preview.status === "loaded" && preview.imageUrl) URL.revokeObjectURL(preview.imageUrl);
	preview = next;
}

async function openPreview(path: string): Promise<void> {
	const sessionId = stateSessionId;
	if (sessionId === null) return;
	const token = ++previewToken;
	previewAbort?.abort();
	const abort = new AbortController();
	previewAbort = abort;
	const { signal } = abort;
	const stale = () => token !== previewToken || sessionId !== stateSessionId;
	setPreview({ status: "loading", path });
	renderPreview();
	let data: WorkspacePreview;
	try {
		data = await previewWorkspaceFile(sessionId, path, signal, stateWork);
	} catch (err) {
		if (stale()) return;
		const httpStatus = err instanceof ApiError ? err.status : 0;
		setPreview({ status: "error", path, message: (err as Error).message, httpStatus });
		edit.onPreviewFailed(path, httpStatus);
		renderPreview();
		return;
	}
	if (stale()) return;
	setPreview({ status: "loaded", path, data, imageUrl: null, imageError: null });
	edit.onPreviewLoaded(path, data);
	renderPreview();
	if (data.kind === "image") {
		try {
			const blob = await fetchWorkspaceImage(sessionId, path, data.mime, signal, stateWork);
			if (stale()) return;
			setPreview({
				status: "loaded",
				path,
				data,
				imageUrl: URL.createObjectURL(blob),
				imageError: null,
			});
		} catch (err) {
			if (stale()) return;
			setPreview({
				status: "loaded",
				path,
				data,
				imageUrl: null,
				imageError: (err as Error).message,
			});
		}
		renderPreview();
	}
}

function findEntry(path: string): WorkspaceEntry | null {
	if (path === "") return null;
	const listing = dirs.get(parentPath(path))?.listing;
	return listing?.entries.find((e) => e.name === baseName(path)) ?? null;
}

// ── Actions ─────────────────────────────────────────────────────────────────

function selectEntry(path: string, entry: WorkspaceEntry | null, push = true): void {
	if (selected !== null && selected.path !== path) edit.leave(selected.path);
	selected = { path, entry };
	if (entry === null || entry.type === "dir") {
		// Restricted folders are listed but never expanded.
		if (!entry?.restricted && path !== "") {
			if (expanded.has(path)) {
				expanded.delete(path);
			} else {
				expanded.add(path);
				if (!dirs.get(path)?.listing) void loadDir(path);
			}
		}
		clearPreview();
	} else if (entry.type === "file" && !entry.restricted) {
		void openPreview(path);
		if (isMobile()) mobilePane = "preview";
	} else {
		// Restricted file / symlink / special file: explain in the pane.
		clearPreview();
		if (isMobile()) mobilePane = "preview";
	}
	renderAll();
	// Opening a file is a step Back undoes (a no-op while a route is being applied).
	reflectRoute({ push });
}

/** Expand every ancestor of `path` (loading as needed), then select it. */
async function revealPath(path: string, push = true): Promise<void> {
	const gen = generation;
	const token = ++revealToken;
	const stale = () => gen !== generation || token !== revealToken;
	for (const dir of ancestorsOf(path)) {
		expanded.add(dir);
		if (!dirs.get(dir)?.listing) await loadDir(dir);
		if (stale()) return;
	}
	if (path === "") {
		edit.leave(selected?.path ?? null);
		selected = null;
		clearPreview();
		mobilePane = "tree";
		renderAll();
		return;
	}
	const entry = findEntry(path);
	if (!entry) {
		showToast(`No se encontró: ${path}`, true);
		return;
	}
	if (entry.type === "dir") {
		expanded.delete(path); // selectEntry toggles it back open
		mobilePane = "tree";
	}
	selectEntry(path, entry, push);
	findRow(path)?.scrollIntoView({ block: "nearest" });
}

async function refresh(): Promise<void> {
	if (stateSessionId === null) return;
	gitWanted = true; // read with the root's listing below
	refreshBtn.classList.add("spinning");
	refreshBtn.disabled = true;
	try {
		// Reload what's on screen: expanded dirs that were loaded (or
		// failed) and the open file. Collapsed dirs are dropped from the
		// cache so they re-fetch fresh when next opened.
		for (const key of [...dirs.keys()]) if (!expanded.has(key)) dirs.delete(key);
		const loads = [...expanded].filter((p) => p === "" || dirs.has(p)).map((p) => loadDir(p));
		if (preview.status !== "none") loads.push(openPreview(preview.path));
		await Promise.all(loads);
	} finally {
		refreshBtn.classList.remove("spinning");
		refreshBtn.disabled = false;
	}
}
refreshBtn.addEventListener("click", () => void refresh());

async function downloadSelected(path: string): Promise<void> {
	const sessionId = stateSessionId;
	if (sessionId === null) return;
	try {
		showToast(`Descargando ${baseName(path)}…`);
		const { blob, filename } = await downloadSessionFile(sessionId, path, stateWork);
		saveBlob(blob, filename);
	} catch (err) {
		showToast(`Falló la descarga: ${(err as Error).message}`, true);
	}
}

// ── Rendering ───────────────────────────────────────────────────────────────

function renderAll(): void {
	if (!isFilesViewActive()) return;
	renderBreadcrumbs();
	renderTree();
	renderPreview();
	renderContext();
	renderAgent();
	renderGitLine();
	edit.renderChip();
	filesBody.classList.toggle("show-preview", mobilePane === "preview");
}

/**
 * The context line (#895 Adenda 1, outside Herramientas — its strip is the
 * line there): the session, its branch and the directory, «Editando en: …»
 * while a file is being edited. The branch is Git view's (`git status` in
 * the container): only with the session running, and when it is not known
 * nothing stands in its place.
 */
function renderContext(): void {
	if (!contextEl) return;
	const s = sessions.find((x) => x.sessionId === stateSessionId);
	contextEl.hidden = !isFilesViewActive() || inTools() || !s;
	if (contextEl.hidden || !s) return;
	// Only the branch is seen (a chip by the path, #186); the rest is read
	// by a screen reader and shown in the title.
	const hidden = (text: string) => el("span", "visually-hidden", text);
	const parts: Node[] = [hidden(`Sesión «${s.name}»`)];
	if (s.status === "running") {
		// The root's status the marks read (one read, through Git view's queue).
		const b = git.rootBranch();
		if (b && (b.branch || b.detached)) {
			parts.push(
				hidden(" · rama "),
				el("span", "files-context-branch", b.branch ?? "HEAD separado"),
			);
		}
	}
	parts.push(hidden(" · /home/developer/workspace"));
	const editing =
		preview.status !== "none" && edit.isEditing(preview.path) && selected?.path === preview.path;
	contextEl.classList.toggle("is-editing", editing);
	if (editing) parts.unshift(hidden("Editando en: "));
	contextEl.replaceChildren(...parts);
	contextEl.title = contextEl.textContent ?? "";
}

/** The line at the tree's foot: how fresh the marks are (or why there are none). */
function renderGitLine(): void {
	if (!gitLineEl) return;
	const line =
		isFilesViewActive() && stateSessionId !== null ? git.gitLine(sessionRunning()) : null;
	gitLineEl.hidden = line === null;
	if (line === null) {
		gitLineEl.replaceChildren();
		return;
	}
	const parts: Node[] = [document.createTextNode(line.text)];
	if (line.retry)
		parts.push(document.createTextNode(" "), button("Reintentar", "files-link-btn", readGit));
	gitLineEl.replaceChildren(...parts);
}
onRootGitStatus(() => {
	if (!isFilesViewActive()) return;
	renderContext();
	renderTree();
	renderGitLine();
	// The open file's meta line names its mark.
	if (preview.status === "loaded" && !edit.isEditing(preview.path)) renderPreview();
});

/**
 * «● @x está trabajando…» while the session's agent runs a message in this
 * same context: what is saved, deleted or renamed may clash with it.
 */
function renderAgent(): void {
	if (!agentEl) return;
	const w = isFilesViewActive() ? workingIn(stateSessionId, stateWork) : null;
	agentEl.hidden = w === null;
	if (w === null) {
		agentEl.replaceChildren();
		return;
	}
	const where = stateWork === null ? "el workspace principal" : "este trabajo";
	const dot = el("span", "files-agent-dot", "●");
	dot.setAttribute("aria-hidden", "true");
	const text = `@${w.agent} está trabajando en ${where} ahora. Lo que guardes, borres o renombres puede chocar con sus cambios.`;
	if (agentEl.textContent !== `●${text}`) agentEl.replaceChildren(dot, text);
}
onWorkingChange(renderAgent);

function renderBreadcrumbs(): void {
	const path = selected?.path ?? "";
	const crumbs = breadcrumbsFor(path);
	const leafIsFile = selected?.entry != null && selected.entry.type !== "dir";
	// The trail never scrolls nor cuts a word (#168): the first crumbs fold
	// into «…» (a menu of them) until the rest fits; the deepest crumb is
	// always shown, and only it ends in an ellipsis when alone it is too long.
	// Measured with that crumb at its natural width (`.measuring`), else it
	// would shrink to nothing before anything folds.
	const draw = (folded: number): void => {
		const nodes: Node[] = [];
		if (folded > 0) {
			const hidden = crumbs.slice(0, folded);
			const more = button(
				"…",
				"files-crumb files-crumb-fold",
				() =>
					openActionMenu({
						title: "Ruta",
						opener: more,
						anchor: more,
						items: hidden.map((c) => ({ id: c.path, label: c.path === "" ? c.label : c.path })),
						onPick: (p) => void revealPath(p),
					}),
				"Carpetas anteriores de la ruta",
			);
			nodes.push(more);
		}
		crumbs.forEach((c, i) => {
			if (i < folded) return;
			if (nodes.length > 0) nodes.push(el("span", "files-crumb-sep", "/"));
			const isLast = i === crumbs.length - 1;
			if (isLast && leafIsFile) {
				const leaf = el("span", "files-crumb current", c.label);
				leaf.setAttribute("aria-current", "page");
				leaf.title = c.label;
				nodes.push(leaf);
			} else {
				const b = button(
					c.label,
					`files-crumb${isLast ? " current" : ""}`,
					() => void revealPath(c.path),
				);
				if (isLast) {
					b.setAttribute("aria-current", "page");
					b.title = c.label;
				}
				nodes.push(b);
			}
		});
		breadcrumbsEl.replaceChildren(...nodes);
	};
	breadcrumbsEl.classList.add("measuring");
	let folded = 0;
	draw(folded);
	const fits = () =>
		breadcrumbsEl.clientWidth === 0 || breadcrumbsEl.scrollWidth <= breadcrumbsEl.clientWidth;
	while (!fits() && folded < crumbs.length - 1) draw(++folded);
	breadcrumbsEl.classList.remove("measuring");
	crumbsWidth = breadcrumbsEl.clientWidth;
}
// A phone's toasts sit over the selection bar (toast.css): its height,
// 0 while hidden. The bar's padding already includes the safe area.
const selbarEl = document.getElementById("files-selbar");
if (selbarEl)
	new ResizeObserver(() => {
		document.documentElement.style.setProperty("--files-selbar-h", `${selbarEl.offsetHeight}px`);
	}).observe(selbarEl);
new ResizeObserver(() => {
	if (breadcrumbsEl.clientWidth !== crumbsWidth && isFilesViewActive()) renderBreadcrumbs();
}).observe(breadcrumbsEl);

function entryIcon(entry: WorkspaceEntry, isOpen: boolean): string | Node {
	if (entry.restricted) return "🔒";
	switch (entry.type) {
		case "dir":
			return isOpen ? "▾" : "▸";
		case "symlink":
			return "↪";
		case "other":
			return "◇";
		default:
			return fileIcon("document");
	}
}

function renderTree(): void {
	if (!isFilesViewActive()) return;
	const active = document.activeElement;
	const focusedPath =
		active instanceof HTMLElement && treeEl.contains(active) ? active.dataset.path : undefined;
	const scrollTop = treeEl.scrollTop;
	treeEl.replaceChildren();

	const root = dirs.get("");
	if (!root || (root.loading && !root.listing)) {
		treeEl.appendChild(stateBox("loading", "Cargando los archivos…"));
		return;
	}
	if (
		root.error &&
		stateWork !== null &&
		(root.error.status === 404 || root.error.status === 403)
	) {
		// The work is gone (cleaned) or not this session's: a state, never a
		// retry with another path — the client has no other way into it.
		treeEl.appendChild(stateBox("info", "Este trabajo ya no está disponible."));
		return;
	}
	if (root.error) {
		treeEl.appendChild(
			stateBox(
				"error",
				{
					title: "No se pudo cargar el workspace",
					text: serverErrorText(root.error.status),
					detail: root.error.message,
				},
				retryButton(() => void loadDir("")),
			),
		);
		return;
	}
	if (root.listing && root.listing.entries.length === 0) {
		treeEl.appendChild(stateBox("empty", "Este workspace está vacío."));
		return;
	}

	treeEl.setAttribute("aria-multiselectable", String(sel.isSelecting()));
	const frag = document.createDocumentFragment();
	const renderLevel = (dirPath: string, depth: number) => {
		const state = dirs.get(dirPath);
		const pad = `${0.5 + depth * 0.9}rem`;
		if (!state || (state.loading && !state.listing)) {
			const row = el("div", "files-tree-note", "Cargando…");
			row.style.paddingLeft = pad;
			frag.appendChild(row);
			return;
		}
		if (state.error) {
			const row = el("div", "files-tree-note error");
			row.style.paddingLeft = pad;
			const said = el(
				"span",
				undefined,
				state.error.status === 404 ? "Esta carpeta ya no existe." : "No se pudo leer esta carpeta.",
			);
			said.title = state.error.message;
			row.appendChild(said);
			row.appendChild(button("Reintentar", "files-link-btn", () => void loadDir(dirPath)));
			frag.appendChild(row);
			return;
		}
		const listing = state.listing as WorkspaceListing;
		if (listing.entries.length === 0) {
			const row = el("div", "files-tree-note", "Carpeta vacía");
			row.style.paddingLeft = pad;
			frag.appendChild(row);
		}
		for (const entry of listing.entries) {
			const path = joinPath(dirPath, entry.name);
			const isDir = entry.type === "dir" && !entry.restricted;
			const isOpen = isDir && expanded.has(path);
			const row = el("button", "files-row");
			row.type = "button";
			row.dataset.path = path;
			row.setAttribute("role", "treeitem");
			row.setAttribute("aria-level", String(depth + 1));
			// In selection mode «selected» means marked (design §2); else the open row.
			const selecting = sel.isSelecting();
			const covered = selecting ? sel.coveredBy(path) : null;
			row.setAttribute(
				"aria-selected",
				String(selecting ? sel.isMarked(path) : selected?.path === path),
			);
			if (selecting && (entry.restricted || covered !== null))
				row.setAttribute("aria-disabled", "true");
			if (isDir) row.setAttribute("aria-expanded", String(isOpen));
			if (entry.restricted) row.classList.add("restricted");
			if (selected?.path === path) row.classList.add("selected");
			row.style.paddingLeft = pad;
			if (selecting) {
				const check = el("span", "files-row-check", sel.isMarked(path) ? "☑" : "☐");
				check.setAttribute("aria-hidden", "true");
				if (entry.restricted || covered !== null) check.classList.add("off");
				row.appendChild(check);
			}
			const icon = el("span", `files-row-icon type-${entry.type}`);
			icon.append(entryIcon(entry, isOpen));
			row.appendChild(icon);
			row.appendChild(el("span", "files-row-name", entry.name));
			if (edit.isDirty(path)) {
				const dot = el("span", "files-row-dirty", "●");
				dot.setAttribute("aria-hidden", "true");
				row.append(dot, el("span", "visually-hidden", ", sin guardar"));
			}
			// The git mark's column is always there: marks appear without
			// moving anything (STA-13). Only with the session running.
			const running = sessionRunning();
			const fm = running && entry.type === "file" ? git.fileMark(path) : null;
			const dm = running && entry.type === "dir" ? git.folderMark(path) : null;
			const markEl = el("span", "files-row-git", fm?.letter ?? dm ?? "");
			markEl.setAttribute("aria-hidden", "true");
			if (fm?.letter === "!" || dm === "!") markEl.classList.add("conflict");
			row.appendChild(markEl);
			if (fm) {
				markEl.title = fm.word;
				row.appendChild(el("span", "visually-hidden", `, ${fm.word}`));
			} else if (dm) {
				markEl.title = dm === "!" ? "contiene conflictos" : "contiene cambios";
				row.appendChild(el("span", "visually-hidden", `, carpeta, ${markEl.title}`));
			}
			if (entry.type === "file" && entry.size !== null) {
				row.appendChild(el("span", "files-row-size", formatBytes(entry.size)));
			}
			row.title = entry.restricted
				? `${entry.name} — restringido (puede contener credenciales)`
				: entry.type === "symlink"
					? `${entry.name} — enlace simbólico (no se sigue)`
					: entry.name;
			if (selecting && entry.restricted) row.title = "Ruta protegida";
			else if (covered !== null) row.title = `Incluido en ${covered}/`;
			row.addEventListener("click", (e) => {
				revealToken++; // the person's choice voids a reveal in flight
				if (sel.isSelecting()) {
					// A folder's chevron still opens it; the rest of the row marks.
					if (isDir && (e.target as HTMLElement).closest(".files-row-icon")) toggleOpen(path);
					else if (e.shiftKey) sel.extendTo(path);
					else sel.toggle(path);
					return;
				}
				if ((e.ctrlKey || e.metaKey || e.shiftKey) && !isMobile()) {
					sel.enter(path);
					return;
				}
				selectEntry(path, entry);
			});
			// The row's ⋯ is the treeitem's sibling (CMP-11), out of the Tab
			// order and of the tree's accessible structure: the keyboard opens
			// the same menu with Shift+F10 / the Menu key on the row.
			const more = el("button", "files-row-more", "⋯");
			more.type = "button";
			more.tabIndex = -1;
			more.setAttribute("aria-hidden", "true");
			more.title = `Acciones de ${entry.name}`;
			more.addEventListener("click", () => actions.openRowMenu(path, entry, more));
			const wrap = el("div", "files-row-wrap");
			wrap.setAttribute("role", "none");
			if (selected?.path === path) wrap.classList.add("selected");
			if (fresh.has(path)) wrap.classList.add("is-new");
			wrap.append(row, more);
			frag.appendChild(wrap);
			if (isOpen) renderLevel(path, depth + 1);
		}
		if (listing.truncated) {
			const row = el(
				"div",
				"files-tree-note",
				`Se muestran las primeras ${listing.entries.length} entradas`,
			);
			row.style.paddingLeft = pad;
			frag.appendChild(row);
		}
	};
	renderLevel("", 0);
	treeEl.appendChild(frag);
	treeEl.scrollTop = scrollTop;
	if (focusedPath !== undefined) {
		findRow(focusedPath)?.focus();
	}
}

/** Open or close a folder of the tree (loading it the first time). */
function toggleOpen(path: string): void {
	if (expanded.has(path)) expanded.delete(path);
	else {
		expanded.add(path);
		if (!dirs.get(path)?.listing) void loadDir(path);
	}
	renderTree();
}

function findRow(path: string): HTMLElement | undefined {
	return [...treeEl.querySelectorAll<HTMLElement>(".files-row")].find(
		(r) => r.dataset.path === path,
	);
}

// Arrow-key tree navigation (WAI-ARIA tree pattern, simplified): ↑/↓ move
// between visible rows, → expands / enters a folder, ← collapses / jumps
// to the parent. Enter/Space are the rows' native button activation.
treeEl.addEventListener("keydown", (e) => {
	const row = (e.target as HTMLElement).closest<HTMLElement>(".files-row");
	if (!row) return;
	const rows = [...treeEl.querySelectorAll<HTMLElement>(".files-row")];
	const idx = rows.indexOf(row);
	const path = row.dataset.path as string;
	const focusAt = (i: number) => rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus();
	const entry = findEntry(path);
	// Selection mode (design §2): Space/Enter mark, Shift+↑↓ extend, Ctrl/⌘+A
	// marks the focused row's folder, Escape leaves; ↑↓ Home End ← still move.
	if (sel.isSelecting()) {
		const handled = (): void => e.preventDefault();
		if (e.key === " " || e.key === "Enter") {
			sel.toggle(path);
			return handled();
		}
		if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
			const next = rows[e.key === "ArrowDown" ? idx + 1 : idx - 1]?.dataset.path;
			if (next !== undefined) {
				sel.extendTo(next);
				findRow(next)?.focus();
			}
			return handled();
		}
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
			sel.markSiblings(path);
			return handled();
		}
		if (e.key === "Escape") {
			sel.exit();
			return handled();
		}
		const open = row.getAttribute("aria-expanded");
		if (
			(e.key === "ArrowRight" && open === "false") ||
			(e.key === "ArrowLeft" && open === "true")
		) {
			toggleOpen(path);
			return handled();
		}
		// One-item actions (F2, Supr, the row's menu) wait until the mode ends.
		if (e.key === "F2" || e.key === "Delete" || e.key === "ContextMenu" || e.key === "F10") return;
	}
	if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
		const more = row.nextElementSibling;
		if (entry && more instanceof HTMLElement) actions.openRowMenu(path, entry, more, row);
		e.preventDefault();
		return;
	}
	switch (e.key) {
		case "F2":
			if (entry) actions.rename(path, entry);
			break;
		case "Delete":
			if (entry) actions.remove(path, entry);
			break;
		case "ArrowDown":
			focusAt(idx + 1);
			break;
		case "ArrowUp":
			focusAt(idx - 1);
			break;
		case "Home":
			focusAt(0);
			break;
		case "End":
			focusAt(rows.length - 1);
			break;
		case "ArrowRight":
			if (row.getAttribute("aria-expanded") === "false") row.click();
			else if (row.getAttribute("aria-expanded") === "true") focusAt(idx + 1);
			break;
		case "ArrowLeft":
			if (row.getAttribute("aria-expanded") === "true") row.click();
			else findRow(parentPath(path))?.focus();
			break;
		default:
			return;
	}
	e.preventDefault();
});

const newBtn = document.getElementById("files-new-btn") as HTMLButtonElement;
newBtn.append(fileIcon("plus"));
refreshBtn.append(fileIcon("refresh"));
newBtn.addEventListener("click", () => actions.openNewMenu(newBtn));
const moreBtn = document.getElementById("files-more-btn") as HTMLButtonElement;
moreBtn.append(fileIcon("more"));
moreBtn.addEventListener("click", () =>
	actions.openHeaderMenu(moreBtn, refreshBtn.hidden ? () => void refresh() : null),
);

// A narrow phone at a big text size (#387): ↻ alone on a second row pushes
// the file half a screen down; it goes into ⋯ instead. Only when hiding it
// makes the bar one row — a bar wrapped earlier (desktop's «N sin guardar»)
// keeps it. Re-measured on every size change of the bar (width, text size,
// the drafts chip appearing), in the next frame: resizing the bar from its
// own observer's callback is a «ResizeObserver loop» error. The pass that
// follows ends where this one did, so the observer settles.
const filesHeader = document.getElementById("files-header")!;
const below = (a: HTMLElement, b: HTMLElement) =>
	a.getBoundingClientRect().top >= b.getBoundingClientRect().bottom;
let fitQueued = false;
function fitHeader(): void {
	fitQueued = false;
	refreshBtn.hidden = false;
	if (filesHeader.clientWidth === 0 || !below(refreshBtn, breadcrumbsEl)) return;
	refreshBtn.hidden = true;
	if (below(moreBtn, breadcrumbsEl)) refreshBtn.hidden = false;
}
new ResizeObserver(() => {
	if (fitQueued) return;
	fitQueued = true;
	requestAnimationFrame(fitHeader);
}).observe(filesHeader);

/** Entries just uploaded: marked in the tree for 2 s. */
const fresh = new Set<string>();

uploads.initFilesUpload({
	sessionId: () => stateSessionId,
	work: () => stateWork,
	names: (dir) => {
		const listing = dirs.get(dir)?.listing;
		return listing ? new Set(listing.entries.map((e) => e.name)) : null;
	},
	reloadDir: (dir) => {
		wroteSoon();
		return loadDir(dir);
	},
	highlight: (paths) => {
		for (const p of paths) fresh.add(p);
		renderTree();
		setTimeout(() => {
			for (const p of paths) fresh.delete(p);
			renderTree();
		}, 2000);
	},
});

// ── Dropping files on the tree or the preview ───────────────────────────────

/** The folder a drop at `target` lands in: a folder's row, else the current folder. */
function dropDir(target: EventTarget | null): { dir: string; wrap: HTMLElement | null } {
	const wrap = target instanceof Element ? target.closest<HTMLElement>(".files-row-wrap") : null;
	const path = wrap?.querySelector<HTMLElement>(".files-row")?.dataset.path;
	const entry = path !== undefined ? findEntry(path) : null;
	if (path !== undefined && entry?.type === "dir" && !entry.restricted) return { dir: path, wrap };
	return { dir: actions.currentDir(), wrap: null };
}

function clearDropMark(): void {
	for (const w of treeEl.querySelectorAll(".files-row-wrap.drop-target"))
		w.classList.remove("drop-target");
}

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") === true;

filesBody.addEventListener("dragover", (e) => {
	if (!hasFiles(e) || stateSessionId === null) return;
	e.preventDefault();
	if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
	const { dir, wrap } = dropDir(e.target);
	clearDropMark();
	wrap?.classList.add("drop-target");
	uploads.showNote(`Soltá para subir a ${dir === "" ? "la raíz" : `${dir}/`}`);
});
filesBody.addEventListener("dragleave", (e) => {
	if (e.relatedTarget instanceof Node && filesBody.contains(e.relatedTarget)) return;
	clearDropMark();
	uploads.showNote(null);
});
filesBody.addEventListener("drop", (e) => {
	if (!hasFiles(e) || stateSessionId === null) return;
	e.preventDefault();
	const { dir } = dropDir(e.target);
	clearDropMark();
	uploads.showNote(null);
	// A dropped folder arrives as an entry whose File can't be read: no
	// folders in v1, said per item.
	const items = [...(e.dataTransfer?.items ?? [])];
	const files: File[] = [];
	let folders = 0;
	for (const item of items) {
		if (item.kind !== "file") continue;
		const entry = item.webkitGetAsEntry?.();
		if (entry?.isDirectory) {
			folders++;
			continue;
		}
		const f = item.getAsFile();
		if (f) files.push(f);
	}
	void uploads.upload(dir, files, folders);
});

sel.initFilesSelect({
	sessionId: () => stateSessionId,
	work: () => stateWork,
	entry: (path) => findEntry(path),
	renderTree,
	reloadDir: (path) => {
		wroteSoon();
		return dirs.has(path) || path === "" ? loadDir(path) : Promise.resolve();
	},
	visibleRows: () =>
		[...treeEl.querySelectorAll<HTMLElement>(".files-row")].map((r) => r.dataset.path as string),
	download: (paths, title) => actions.downloadPaths(paths, title, "La selección"),
	reveal: (path, replace) => revealPath(path, !replace),
});

// Escape anywhere in Files leaves the selection mode (a dialog owns its own).
document.getElementById("files-view")?.addEventListener("keydown", (e) => {
	if (e.key !== "Escape" || !sel.isSelecting() || e.defaultPrevented) return;
	sel.exit();
	e.preventDefault();
});

initFilesSearch({
	sessionId: () => stateSessionId,
	work: () => stateWork,
	scope: () => (stateWork === null ? "en el workspace" : `en Trabajo ${stateWork}`),
	reveal: (path) => revealPath(path),
});

actions.initFilesActions({
	sessionId: () => stateSessionId,
	work: () => stateWork,
	selected: () => selected,
	reloadDir: (path) => {
		wroteSoon();
		return dirs.has(path) || path === "" ? loadDir(path) : Promise.resolve();
	},
	reveal: (path, replace) => revealPath(path, !replace),
	deselect: (dir) => void revealPath(dir, false),
	expand: (path) => {
		expanded.add(path);
	},
	download: (path) => void downloadSelected(path),
	startSelecting: () => sel.enter(),
});

edit.initFilesEdit({
	sessionId: () => stateSessionId,
	work: () => stateWork,
	selectedPath: () => selected?.path ?? null,
	render: renderAll,
	renderPreview,
	renderTree,
	setPreview: (path, data) => {
		if (selected?.path !== path) return;
		setPreview({ status: "loaded", path, data, imageUrl: null, imageError: null });
	},
	reopen: (path) => {
		if (selected?.path === path) void openPreview(path);
	},
	reloadDir: (path) => {
		wroteSoon();
		if (dirs.has(path)) void loadDir(path);
	},
	reveal: (path) => revealPath(path),
	header: (name, meta, actions) => previewHeader(name, meta, actions),
});

function previewHeader(
	name: string,
	meta: string,
	actions: HTMLElement[],
	more?: HTMLElement,
): HTMLElement {
	const header = el("div", "files-preview-header");
	const back = button(
		"‹",
		"files-btn files-mobile-only",
		routeBack,
		"Volver a la lista de archivos",
	);
	// The button is a flex box on a phone: its space goes in the word, kept with
	// `pre`, or the flex item would drop it (editing hides the word, #387).
	back.append(el("span", "files-back-word", " Archivos"));
	header.appendChild(back);
	const title = el("div", "files-preview-title");
	title.appendChild(el("span", "files-preview-name", name));
	if (meta) title.appendChild(el("span", "files-preview-meta", meta));
	header.appendChild(title);
	// A phone's ⋯ stays on the name's line; the actions may wrap under it.
	if (more) header.appendChild(more);
	const bar = el("div", "files-preview-actions");
	bar.append(...actions);
	header.appendChild(bar);
	return header;
}

export function codeView(content: string, name: string): HTMLElement {
	const wrap = el("div", "files-code");
	const lines = content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n");
	const gutter = el("pre", "files-code-gutter");
	gutter.setAttribute("aria-hidden", "true");
	gutter.textContent = lines.map((_, i) => String(i + 1)).join("\n");
	const pre = el("pre", "files-code-body");
	const code = el("code");
	code.appendChild(highlightCode(content, languageForFile(name)));
	pre.appendChild(code);
	wrap.append(gutter, pre);
	return wrap;
}

function isMarkdown(name: string): boolean {
	return /\.(md|markdown|mdx)$/i.test(name);
}

function prettyJson(content: string): string | null {
	try {
		return JSON.stringify(JSON.parse(content), null, 2);
	} catch {
		return null;
	}
}

function renderPreview(): void {
	if (!isFilesViewActive()) return;
	// «Editando en:» follows the pane: entering or leaving the editor repaints it.
	renderContext();
	// A file with a draft is shown in the editor, which keeps its own DOM
	// across re-renders (focus, cursor, scroll): filesEdit.ts.
	// The draft wins over the read: while the file is re-read, and when that
	// read fails (moved, deleted, no network), the buffer stays on screen —
	// never an error box in front of unsaved changes.
	if (preview.status !== "none" && edit.isEditing(preview.path)) {
		edit.renderEditor(previewEl);
		return;
	}
	previewEl.replaceChildren();

	if (preview.status === "none") {
		const entry = selected?.entry ?? null;
		const name = selected ? baseName(selected.path) || "workspace" : "";
		if (!selected) {
			previewEl.appendChild(stateBox("empty", "Elegí un archivo para verlo."));
		} else if (entry?.restricted) {
			previewEl.appendChild(previewHeader(name, "restringido", []));
			previewEl.appendChild(
				stateBox(
					"info",
					"Esta ruta está restringida porque puede contener credenciales (claves, tokens, secretos de .env, el login de Claude). Acá no se puede ver ni descargar.",
				),
			);
		} else if (entry?.type === "symlink") {
			previewEl.appendChild(previewHeader(name, "enlace simbólico", []));
			previewEl.appendChild(
				stateBox(
					"info",
					"Los enlaces simbólicos no se siguen. Abrí directamente el destino del enlace.",
				),
			);
		} else if (entry?.type === "other") {
			previewEl.appendChild(previewHeader(name, "archivo especial", []));
			previewEl.appendChild(
				stateBox("info", "Los sockets, pipes y archivos de dispositivo no se pueden ver."),
			);
		} else {
			const listing = dirs.get(selected.path)?.listing;
			const count = listing
				? `${listing.entries.length}${listing.truncated ? "+" : ""} elementos`
				: "";
			previewEl.appendChild(previewHeader(name, count ? `carpeta · ${count}` : "carpeta", []));
			previewEl.appendChild(stateBox("empty", "Elegí un archivo de esta carpeta para verlo."));
		}
		return;
	}

	const name = baseName(preview.path);
	if (preview.status === "loading") {
		previewEl.appendChild(previewHeader(name, "", []));
		previewEl.appendChild(stateBox("loading", "Cargando la vista previa…"));
		return;
	}
	const path = preview.path;
	const download = button(
		"Descargar",
		"files-btn",
		() => void downloadSelected(path),
		`Descargar ${name}`,
	);

	if (preview.status === "error") {
		previewEl.appendChild(previewHeader(name, "", []));
		if (preview.httpStatus === 403)
			previewEl.appendChild(
				stateBox(
					"info",
					"Este archivo está restringido porque puede contener credenciales. Acá no se puede ver ni descargar.",
				),
			);
		else
			previewEl.appendChild(
				stateBox(
					"error",
					{
						title: "No se pudo cargar la vista previa",
						text:
							preview.httpStatus === 404
								? "Este archivo ya no existe. Actualizá para refrescar el árbol."
								: serverErrorText(preview.httpStatus),
						detail: preview.message,
					},
					retryButton(() => void openPreview(path)),
				),
			);
		return;
	}

	const data = preview.data;
	const meta = `${formatBytes(data.size)} · modificado ${libraryDate(data.mtime)}`;

	if (data.kind === "binary") {
		previewEl.appendChild(previewHeader(name, meta, [download]));
		const msg =
			data.reason === "too-large"
				? "Esta imagen es demasiado grande para verla acá. Descargala para abrirla."
				: "Parece un archivo binario, así que no se muestra. Descargalo para abrirlo en tu equipo.";
		previewEl.appendChild(
			stateBox(
				"info",
				msg,
				button("Descargar el archivo", "files-btn primary", () => void downloadSelected(path)),
			),
		);
		return;
	}

	if (data.kind === "image") {
		previewEl.appendChild(previewHeader(name, meta, [download]));
		const body = el("div", "files-image");
		if (preview.imageError) {
			body.appendChild(
				stateBox("error", {
					title: "No se pudo cargar la imagen",
					text: "Probá de nuevo en un momento o descargá el archivo.",
					detail: preview.imageError,
				}),
			);
		} else if (preview.imageUrl) {
			const img = el("img");
			img.alt = name;
			img.src = preview.imageUrl;
			img.addEventListener("error", () => {
				img.replaceWith(
					stateBox("info", "Tu navegador no puede mostrar este formato de imagen. Descargala."),
				);
			});
			body.appendChild(img);
		} else {
			body.appendChild(stateBox("loading", "Cargando la imagen…"));
		}
		previewEl.appendChild(body);
		return;
	}

	// Text.
	const actions: HTMLElement[] = [];
	const md = isMarkdown(name);
	// Rendering builds DOM synchronously on the thread that also drives
	// the terminal; past this size, show highlighted source instead (the
	// renderer is linear and budgeted, but 1 MiB of prose is still a lot
	// of layout for little benefit).
	const mdRenderable = md && data.content.length <= MARKDOWN_RENDER_MAX_CHARS;
	const pretty =
		name.toLowerCase().endsWith(".json") && !data.truncated ? prettyJson(data.content) : null;
	if (mdRenderable) {
		const seg = el("div", "files-seg");
		seg.setAttribute("role", "group");
		seg.setAttribute("aria-label", "Vista del Markdown");
		for (const mode of ["rendered", "source"] as const) {
			const b = button(mode === "rendered" ? "Vista previa" : "Fuente", "files-seg-btn", () => {
				markdownMode = mode;
				renderPreview();
			});
			b.setAttribute("aria-pressed", String(markdownMode === mode));
			seg.appendChild(b);
		}
		actions.push(seg);
	} else if (pretty !== null && pretty !== data.content) {
		const b = button(
			"Formatear",
			"files-btn",
			() => {
				jsonPretty = !jsonPretty;
				renderPreview();
			},
			"Alternar el JSON formateado",
		);
		b.setAttribute("aria-pressed", String(jsonPretty));
		actions.push(b);
	}
	const content = data.content;
	const copy = (origin: HTMLElement): void => {
		void copyText(content, origin).then((ok) => {
			if (!ok) showToast("No se pudo copiar", true);
			else if (data.truncated)
				showToast("Se copió solo la parte mostrada (el archivo está truncado)");
			else showCopySuccessToast();
		});
	};
	const copyBtn = button(
		"Copiar",
		"files-btn files-desktop-only",
		() => copy(copyBtn),
		"Copiar el contenido del archivo",
	);
	// A phone keeps the view's segmented and «Editar» in the header; the
	// rest goes to its ⋯ (the header only has room for two controls).
	download.classList.add("files-desktop-only");
	actions.push(copyBtn, download);
	// Only a whole UTF-8 file (≤ 1 MiB, its hash known) of a path the
	// backend serves: anything else has no «Editar» at all — its state
	// (truncated, binary, restricted) already says why.
	if (data.sha256 !== undefined && !data.truncated) {
		const opening = edit.isOpening(path);
		const editBtn = button(
			opening ? "Abriendo editor…" : "✎ Editar",
			"files-btn",
			() => void edit.beginEdit(path),
			`Editar ${name}`,
		);
		editBtn.disabled = opening;
		actions.push(editBtn);
	}
	const more = button(
		"",
		"btn sm btn-icon files-mobile-only",
		() =>
			openActionMenu({
				title: name,
				opener: more,
				anchor: more,
				anchorAlign: "end",
				items: [
					{ id: "copy", label: "Copiar" },
					{ id: "download", label: "Descargar" },
				],
				onPick: (id) => {
					if (id === "copy") copy(more);
					else void downloadSelected(path);
				},
			}),
		"Más acciones del archivo",
	);
	more.append(fileIcon("more"));
	const header = previewHeader(name, meta, actions, more);
	// The file's git mark and «Ver cambios ›» (a link to Git on this change).
	const mark = sessionRunning() ? git.fileMark(path) : null;
	const metaEl = header.querySelector(".files-preview-meta");
	if (mark && metaEl) {
		const link = button("Ver cambios ›", "files-link-btn files-git-link", () =>
			showGitChange(mark.area, path),
		);
		metaEl.append(` · ${mark.word} · `, link);
	}
	previewEl.appendChild(header);

	if (data.truncated) {
		previewEl.appendChild(
			el(
				"div",
				"files-banner",
				`Archivo grande: se muestran los primeros ${formatBytes(content.length)}. Descargalo para verlo completo.`,
			),
		);
	}
	if (md && !mdRenderable) {
		previewEl.appendChild(
			el(
				"div",
				"files-banner",
				"Demasiado grande para mostrarlo como Markdown: se muestra la fuente.",
			),
		);
	}
	if (content.length === 0) {
		previewEl.appendChild(stateBox("empty", "Este archivo está vacío."));
		return;
	}
	const scroller = el("div", "files-preview-scroll");
	if (mdRenderable && markdownMode === "rendered") {
		scroller.classList.add("markdown");
		scroller.appendChild(
			renderMarkdown(content, {
				onRelativeLink: (href) => {
					const target = resolveRelativeLink(path, href);
					if (target === null) showToast("Ese enlace apunta fuera del workspace", true);
					else void revealPath(target);
				},
			}),
		);
	} else {
		scroller.appendChild(codeView(jsonPretty && pretty !== null ? pretty : content, name));
	}
	previewEl.appendChild(scroller);
}
