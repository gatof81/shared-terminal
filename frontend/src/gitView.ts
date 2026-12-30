/**
 * gitView.ts — Git Changes: a read-only view of the active session's
 * repository (branch, changed files with line counts, one file's diff,
 * recent commits), alongside Terminal and Files.
 *
 * It is an OVERLAY over the terminal exactly like the Files view; the
 * switching mechanics and the terminal invariant (never disconnect /
 * resize / dispose the terminal) live in viewSwitch.ts.
 *
 * Unlike Files, this view needs the session RUNNING: the backend runs
 * git inside the session container (see backend gitReadOnly.ts for why),
 * so a stopped session gets a "start it" state rather than data.
 *
 * Layout: desktop = file list left, diff right; mobile = one pane at a
 * time (`.show-diff` on #git-body), with "‹ Changes" to come back.
 *
 * All git output (paths, commit subjects, patch lines) is rendered via
 * textContent — never innerHTML.
 */

import {
	fetchGitDiff,
	fetchGitLog,
	fetchGitStatus,
	type GitArea,
	type GitChange,
	type GitCommit,
	type GitDiff,
	type GitStatus,
} from "./api.js";
import { parseUnifiedDiff } from "./diff.js";
import { appendDiffRows } from "./diffTable.js";
import { relativeDate } from "./format.js";
import { ApiError } from "./http.js";
import { runSessionAction } from "./sessionCore.js";
import { activeSessionId, isMobile, sessions } from "./sessionState.js";
import { onWorkChange, reportWorkGone, workFor } from "./toolsContext.js";
import { button, el, retryButton, serverErrorText, stateBox } from "./ui.js";
import {
	getView,
	onSessionSync,
	onViewChange,
	reflectRoute,
	registerRouteDetail,
	routeBack,
	setView,
} from "./viewSwitch.js";

// ── DOM ─────────────────────────────────────────────────────────────────────
const summaryEl = document.getElementById("git-summary")!;
const refreshBtn = document.getElementById("git-refresh-btn") as HTMLButtonElement;
const bodyEl = document.getElementById("git-body")!;
const listEl = document.getElementById("git-list")!;
const diffEl = document.getElementById("git-diff")!;

// ── State ───────────────────────────────────────────────────────────────────

/** Session the state below belongs to. */
let stateSessionId: string | null = null;
/** …and its workspace: null = the principal one, else a work (toolsContext.ts). */
let stateWork: string | null = null;
// Bumped on every session switch; async results carrying an older value
// are dropped so a slow fetch for session A never renders into B.
let generation = 0;
// Workspace-relative repo root being inspected ("" = workspace root).
// Changed only via the not-a-repo candidate buttons.
let dir = "";

type StatusState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "loaded"; data: GitStatus }
	| { status: "error"; message: string; httpStatus: number; code: string | null };
let status: StatusState = { status: "idle" };

type LogState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "loaded"; commits: GitCommit[] }
	| { status: "error"; message: string };
let log: LogState = { status: "idle" };

interface Selected {
	path: string;
	area: GitArea;
	oldPath: string | null;
	restricted: boolean;
	/** A directory entry (nested repository): git has no diff for it. */
	directory: boolean;
}
let selected: Selected | null = null;

type DiffState =
	| { status: "none" }
	| { status: "loading" }
	| { status: "loaded"; data: GitDiff }
	| { status: "error"; message: string; httpStatus: number; code: string | null };
let diff: DiffState = { status: "none" };
let diffToken = 0;

// ── Request queue ───────────────────────────────────────────────────────────
//
// The backend allows two git requests in flight per user and holds each
// slot until its git run has actually ENDED — aborting a fetch frees
// nothing server-side (a docker exec can't be cancelled), so this view
// never aborts anything. Instead every batch — one status+log load (two
// requests) or one diff (one) — takes a turn on a single FIFO, and the
// turn is reserved SYNCHRONOUSLY, before the first await, so two callers
// released by the same earlier batch can't both start (that was the
// 429). Stale work (a superseded click, a switched session) is dropped
// by generation / token when its turn comes, without spending a request.
let queue: Promise<void> = Promise.resolve();

function enqueue(run: () => Promise<void>): Promise<void> {
	const turn = queue.then(run, run);
	queue = turn.then(
		() => undefined,
		() => undefined,
	);
	return turn;
}

let mobilePane: "list" | "diff" = "list";
// A route detail (<area>:<path>) that arrived before the status did.
let pendingDetail: string | null = null;

// Route detail = the selected change (#/sessions/<id>/git/<area>:<path>), in a
// nested repository prefixed with it: `@<encoded dir>:<area>:<path>`. Without
// the repository a link to a nested repo's diff opened the workspace root,
// where that change does not exist. An area never starts with "@", and
// encodeURIComponent leaves no ":" in the dir, so old links (root) still parse.
export function gitDetail(repoDir: string, area: string, path: string): string {
	return `${repoDir ? `@${encodeURIComponent(repoDir)}:` : ""}${area}:${path}`;
}

export function parseGitDetail(detail: string): { dir: string; key: string } {
	if (!detail.startsWith("@")) return { dir: "", key: detail };
	const i = detail.indexOf(":");
	if (i === -1) return { dir: "", key: detail };
	try {
		return { dir: decodeURIComponent(detail.slice(1, i)), key: detail.slice(i + 1) };
	} catch {
		return { dir: "", key: detail };
	}
}

registerRouteDetail("git", {
	current: () => (selected ? gitDetail(dir, selected.area, selected.path) : null),
	apply: (routeDetail) => {
		pendingDetail = null;
		const parsed = routeDetail === null ? null : parseGitDetail(routeDetail);
		const detail = parsed?.key ?? null;
		if (parsed && parsed.dir !== dir) {
			// Another repository of the workspace: load it, then select the change.
			dir = parsed.dir;
			selected = null;
			clearDiff();
			mobilePane = "list";
			pendingDetail = detail;
			void load();
			return;
		}
		if (detail === null) {
			selected = null;
			clearDiff();
			mobilePane = "list";
			renderAll();
			return;
		}
		if (status.status !== "loaded" || !status.data.repo) {
			pendingDetail = detail; // applied when the status lands (load)
			return;
		}
		const c = findChangeByKey(status.data, detail);
		if (c) selectChange(c);
	},
});

function findChangeByKey(data: GitStatus, key: string): GitChange | undefined {
	const i = key.indexOf(":");
	if (i === -1 || !data.repo) return undefined;
	const area = key.slice(0, i);
	const path = key.slice(i + 1);
	return data.changes.find((c) => c.area === area && c.path === path);
}

// ── View switching ──────────────────────────────────────────────────────────

export function isGitViewActive(): boolean {
	return getView() === "git";
}

onViewChange((next) => {
	if (next !== "git") {
		pendingDetail = null; // a detail pending for a view that is gone is void
		return;
	}
	if (stateSessionId !== null && status.status === "idle") void load();
	renderAll();
});

onSessionSync(syncGitView);
onWorkChange(syncGitView);

function syncGitView(): void {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s) {
		resetState(null);
		return;
	}
	if (s.sessionId !== stateSessionId || workFor(s.sessionId) !== stateWork) {
		resetState(s.sessionId);
		if (isGitViewActive()) {
			void load();
			renderAll();
		}
		return;
	}
	// The session was started while this view showed "not running" (via
	// the Start button here or the sidebar): pick the data up as soon as
	// the poll reports it running. Nothing else re-renders on a poll —
	// rebuilding the diff would drop scroll position and text selection.
	if (
		isGitViewActive() &&
		s.status === "running" &&
		status.status === "error" &&
		status.code === "session-not-running"
	) {
		void load();
	}
}

function resetState(sessionId: string | null): void {
	// No abort: the requests in flight keep their server-side slots
	// until git ends anyway, so the next session's load takes its turn
	// on the queue behind them; the generation bump drops their results.
	generation++;
	pendingDetail = null;
	stateSessionId = sessionId;
	stateWork = workFor(sessionId);
	dir = "";
	status = { status: "idle" };
	log = { status: "idle" };
	selected = null;
	clearDiff();
	mobilePane = "list";
	rootStatus = { status: "idle" };
	rootInFlight = false;
	rootAgain = false;
	notifyStatus();
	notifyRoot();
}

// ── What Files' marks read (#895 fase 2, design §3) ─────────────────────────

/**
 * The status of the context's ROOT repository, for Files' marks. Read
 * through this view's one queue (`enqueue`): Files never has a git request
 * of its own beside the view's, so the person's two-in-flight cap (on live
 * git processes, server side) holds. A load of the view at the root
 * refreshes it for free. No polling: Files asks when it is shown, on ↻,
 * and after its own writes.
 */
export type RootGitState =
	| { status: "idle" }
	| { status: "loading"; prev: { data: GitStatus; at: Date } | null }
	| { status: "loaded"; data: GitStatus; at: Date }
	| { status: "error"; code: string | null; httpStatus: number };

let rootStatus: RootGitState = { status: "idle" };
let rootInFlight = false;
/** Asked again while a read was in flight (it may predate a write): one more read when it ends. */
let rootAgain = false;
const rootListeners: Array<() => void> = [];

export function rootGitStatus(): RootGitState {
	return rootStatus;
}

export function onRootGitStatus(listener: () => void): void {
	rootListeners.push(listener);
}

function notifyRoot(): void {
	for (const l of rootListeners) l();
}

/** Read the root's status again (at most one such read waits or runs at a time). */
export function refreshRootGitStatus(): void {
	const sessionId = stateSessionId;
	if (sessionId === null) return;
	// A read in flight may have started before what this asks about (a
	// write): one more after it — only one, however many asks come.
	if (rootInFlight || (dir === "" && status.status === "loading")) {
		rootAgain = true;
		return;
	}
	const gen = generation;
	const work = stateWork;
	const prev =
		rootStatus.status === "loaded"
			? { data: rootStatus.data, at: rootStatus.at }
			: rootStatus.status === "loading"
				? rootStatus.prev
				: null;
	rootInFlight = true;
	rootStatus = { status: "loading", prev };
	notifyRoot();
	void enqueue(async () => {
		if (gen !== generation) return;
		try {
			const data = await fetchGitStatus(sessionId, "", undefined, work);
			if (gen !== generation) return;
			rootStatus = { status: "loaded", data, at: new Date() };
		} catch (err) {
			if (gen !== generation) return;
			rootStatus = {
				status: "error",
				code: err instanceof ApiError ? err.code : null,
				httpStatus: err instanceof ApiError ? err.status : 0,
			};
		} finally {
			if (gen === generation) {
				rootInFlight = false;
				notifyRoot();
				if (rootAgain) {
					rootAgain = false;
					refreshRootGitStatus();
				}
			}
		}
	});
}

/**
 * «Ver cambios ›» from Files: the Git view on that file's change (the root
 * repository), selected once its status is there.
 */
export function showGitChange(area: GitArea, path: string): void {
	setView("git");
	const key = `${area}:${path}`;
	if (dir !== "") {
		dir = "";
		selected = null;
		clearDiff();
		pendingDetail = key;
		void load();
		return;
	}
	if (status.status === "loaded" && status.data.repo) {
		const c = findChangeByKey(status.data, key);
		if (c) selectChange(c);
		return;
	}
	pendingDetail = key;
	if (status.status === "idle") void load();
}

// ── What Herramientas' strip reads (toolsView.ts) ───────────────────────────

const statusListeners: Array<() => void> = [];

/** Fires whenever the status of the active session's workspace changes. */
export function onGitStatus(listener: () => void): void {
	statusListeners.push(listener);
}

function notifyStatus(): void {
	for (const l of statusListeners) l();
}

/**
 * The branch of the workspace Git reads now: a name, `null` while unknown
 * (loading, a failure, not a repository), or "detached".
 */
export function gitBranch(): { known: boolean; branch: string | null; detached: boolean } {
	if (status.status !== "loaded" || !status.data.repo)
		return { known: false, branch: null, detached: false };
	return { known: true, branch: status.data.branch, detached: status.data.detached };
}

/** The status, read through the view's own queue when not read yet (the strip's branch). */
export function requestGitStatus(): void {
	if (stateSessionId !== null && status.status === "idle") void load();
}

// ── Data loading ────────────────────────────────────────────────────────────

async function load(): Promise<void> {
	const sessionId = stateSessionId;
	if (sessionId === null) return;
	const gen = generation;
	const work = stateWork;
	const stale = () => gen !== generation;
	status = { status: "loading" };
	notifyStatus();
	log = { status: "loading" };
	renderAll();
	await enqueue(async () => {
		if (stale()) return;
		// Status and log are independent reads: fire both, render each as
		// it lands. A log failure on a non-repo is expected and never shown.
		// The turn ends only when BOTH have settled.
		const statusDone = fetchGitStatus(sessionId, dir, undefined, work).then(
			(data) => {
				if (stale()) return;
				status = { status: "loaded", data };
				notifyStatus();
				// The view read the root: Files' marks get it too, no second read.
				if (dir === "" && !rootInFlight) {
					rootStatus = { status: "loaded", data, at: new Date() };
					notifyRoot();
					if (rootAgain) {
						rootAgain = false;
						refreshRootGitStatus();
					}
				}
				// Keep the open diff only if its file is still in the list;
				// otherwise it describes a change that no longer exists.
				if (selected !== null && !(data.repo && findChange(data, selected))) {
					selected = null;
					clearDiff();
					mobilePane = "list";
				}
				renderAll();
				// A deep link into a diff: the change can be selected now.
				if (pendingDetail !== null) {
					const c = data.repo ? findChangeByKey(data, pendingDetail) : undefined;
					pendingDetail = null;
					if (c) selectChange(c);
				}
			},
			(err: unknown) => {
				if (stale()) return;
				const httpStatus = err instanceof ApiError ? err.status : 0;
				// The work is gone: one state over the whole view (toolsView.ts).
				if (work !== null && (httpStatus === 404 || httpStatus === 403))
					reportWorkGone(sessionId, work);
				status = {
					status: "error",
					message: (err as Error).message,
					httpStatus,
					code: err instanceof ApiError ? err.code : null,
				};
				notifyStatus();
				renderAll();
			},
		);
		const logDone = fetchGitLog(sessionId, dir, undefined, work).then(
			(commits) => {
				if (stale()) return;
				log = { status: "loaded", commits };
				renderList();
			},
			(err: unknown) => {
				if (stale()) return;
				log = { status: "error", message: (err as Error).message };
				renderList();
			},
		);
		await statusDone;
		await logDone;
	});
}

function findChange(data: GitStatus, sel: Selected): GitChange | undefined {
	if (!data.repo) return undefined;
	return data.changes.find((c) => c.path === sel.path && c.area === sel.area);
}

function clearDiff(): void {
	diffToken++;
	diff = { status: "none" };
}

async function openDiff(sel: Selected): Promise<void> {
	const sessionId = stateSessionId;
	if (sessionId === null) return;
	const token = ++diffToken;
	const stale = () => token !== diffToken || sessionId !== stateSessionId;
	diff = { status: "loading" };
	renderDiff();
	await enqueue(async () => {
		// A click superseded while it waited its turn never fetches.
		if (stale()) return;
		try {
			const data = await fetchGitDiff(sessionId, {
				path: sel.path,
				area: sel.area,
				oldPath: sel.oldPath,
				dir,
				work: stateWork,
			});
			if (stale()) return;
			diff = { status: "loaded", data };
		} catch (err) {
			if (stale()) return;
			diff = {
				status: "error",
				message: (err as Error).message,
				httpStatus: err instanceof ApiError ? err.status : 0,
				code: err instanceof ApiError ? err.code : null,
			};
		}
		renderDiff();
	});
}

// ── Actions ─────────────────────────────────────────────────────────────────

function selectChange(c: GitChange): void {
	selected = {
		path: c.path,
		area: c.area,
		oldPath: c.oldPath,
		restricted: c.restricted,
		// `git status` reports a nested repository as `dir/` — one entry,
		// no contents, nothing a diff could show.
		directory: c.path.endsWith("/"),
	};
	if (c.restricted || selected.directory) {
		// Never even ask: the server would refuse, and the row already
		// says why.
		clearDiff();
	} else {
		void openDiff(selected);
	}
	if (isMobile()) mobilePane = "diff";
	renderAll();
	// Opening a diff is a step Back undoes (a no-op while a route is being applied).
	reflectRoute({ push: true });
}

function chooseDir(next: string): void {
	dir = next;
	pendingDetail = null;
	selected = null;
	clearDiff();
	mobilePane = "list";
	void load();
}

async function refresh(): Promise<void> {
	if (stateSessionId === null) return;
	refreshBtn.classList.add("spinning");
	refreshBtn.disabled = true;
	try {
		// Status + log first (that's the per-user budget), THEN the open
		// diff — and only if the refreshed list still carries that entry
		// (load() drops a selection that vanished).
		await load();
		const sel = selected;
		if (sel !== null && !sel.restricted && !sel.directory) await openDiff(sel);
	} finally {
		refreshBtn.classList.remove("spinning");
		refreshBtn.disabled = false;
	}
}
refreshBtn.addEventListener("click", () => void refresh());

async function startThisSession(): Promise<void> {
	const s = sessions.find((x) => x.sessionId === stateSessionId);
	if (!s) return;
	// The same verb as the sidebar and the terminal's stopped state; the
	// poll-driven sync above reloads once the list says "running".
	await runSessionAction(s, "start");
}

// ── Rendering ───────────────────────────────────────────────────────────────

const AREA_LABEL: Record<GitArea, string> = {
	staged: "En el índice",
	unstaged: "Sin agregar al índice",
	untracked: "Sin seguimiento",
	conflict: "Conflictos",
};
const AREA_ORDER: GitArea[] = ["conflict", "staged", "unstaged", "untracked"];

const STATUS_WORD = new Map<string, string>([
	["M", "Modificado"],
	["A", "Agregado"],
	["D", "Eliminado"],
	["R", "Renombrado"],
	["C", "Copiado"],
	["T", "Cambió de tipo"],
	["U", "En conflicto"],
	["?", "Sin seguimiento"],
]);

function statusWord(c: GitChange): string {
	return c.area === "conflict" ? `En conflicto (${c.xy})` : (STATUS_WORD.get(c.status) ?? c.status);
}

function statusLetter(c: GitChange): string {
	return c.area === "untracked" ? "U" : c.area === "conflict" ? "!" : c.status;
}

function renderAll(): void {
	if (!isGitViewActive()) return;
	renderSummary();
	renderList();
	renderDiff();
	bodyEl.classList.toggle("show-diff", mobilePane === "diff");
}

function renderSummary(): void {
	summaryEl.replaceChildren();
	if (status.status !== "loaded" || !status.data.repo) {
		summaryEl.appendChild(el("span", "git-summary-title", "Git"));
		if (dir !== "") summaryEl.appendChild(el("span", "git-summary-dir", dir));
		return;
	}
	const d = status.data;
	const branch = el("span", "git-branch");
	branch.appendChild(el("span", "git-branch-icon", "⎇"));
	if (d.branch !== null) {
		branch.appendChild(el("span", "git-branch-name", d.branch));
	} else {
		branch.appendChild(
			el(
				"span",
				"git-branch-name detached",
				d.head ? `HEAD @ ${d.head.slice(0, 7)}` : "sin commits",
			),
		);
	}
	branch.title = d.upstream ? `Sigue a ${d.upstream}` : "Sin upstream";
	summaryEl.appendChild(branch);
	if (d.ahead !== null && d.behind !== null && (d.ahead > 0 || d.behind > 0)) {
		const ab = el("span", "git-ahead-behind", `↑${d.ahead} ↓${d.behind}`);
		ab.title = `${d.ahead} por delante y ${d.behind} por detrás de ${d.upstream ?? "upstream"}`;
		summaryEl.appendChild(ab);
	}
	if (dir !== "") summaryEl.appendChild(el("span", "git-summary-dir", dir));
	const n = d.changes.length;
	summaryEl.appendChild(
		el(
			"span",
			"git-summary-count",
			n === 0 ? "sin cambios" : `${n}${d.truncated ? "+" : ""} con cambios`,
		),
	);
}

function renderList(): void {
	if (!isGitViewActive()) return;
	const active = document.activeElement;
	const focusedKey =
		active instanceof HTMLElement && listEl.contains(active) ? active.dataset.key : undefined;
	const scrollTop = listEl.scrollTop;
	listEl.replaceChildren();

	if (status.status === "idle" || status.status === "loading") {
		listEl.appendChild(stateBox("loading", "Leyendo el estado de git…"));
		return;
	}
	if (status.status === "error") {
		listEl.appendChild(errorBox(status));
		return;
	}
	const data = status.data;
	if (!data.repo) {
		listEl.appendChild(notRepoBox(data.candidates));
		return;
	}

	const frag = document.createDocumentFragment();
	if (data.changes.length === 0) {
		frag.appendChild(stateBox("empty", "No hay cambios en el árbol de trabajo."));
	}
	for (const area of AREA_ORDER) {
		const items = data.changes.filter((c) => c.area === area);
		if (items.length === 0) continue;
		const section = el("section", `git-section area-${area}`);
		const heading = el("h3", "git-section-title");
		heading.appendChild(el("span", undefined, AREA_LABEL[area]));
		heading.appendChild(el("span", "git-section-count", String(items.length)));
		section.appendChild(heading);
		// A group of buttons, not a list: a button can't also be a listitem
		// (axe aria-allowed-role), and the heading above carries the count.
		const list = el("div", "git-rows");
		for (const c of items) list.appendChild(changeRow(c));
		section.appendChild(list);
		frag.appendChild(section);
	}
	if (data.truncated) {
		frag.appendChild(
			el(
				"div",
				"files-tree-note",
				`Se muestran los primeros ${data.changes.length} archivos con cambios`,
			),
		);
	}
	frag.appendChild(commitsSection());
	listEl.appendChild(frag);
	listEl.scrollTop = scrollTop;
	if (focusedKey !== undefined) findRow(focusedKey)?.focus();
}

function changeRow(c: GitChange): HTMLElement {
	const row = el("button", "git-row");
	row.type = "button";
	row.dataset.key = `${c.area}:${c.path}`;
	const isSel = selected?.path === c.path && selected.area === c.area;
	// The open file among its siblings: aria-current, not a toggle state.
	if (isSel) row.setAttribute("aria-current", "true");
	if (isSel) row.classList.add("selected");
	if (c.restricted) row.classList.add("restricted");
	const badge = el("span", `git-row-status s-${statusLetter(c)}`, statusLetter(c));
	badge.title = statusWord(c);
	row.appendChild(badge);
	const pathEl = el("span", "git-row-path");
	const slash = c.path.lastIndexOf("/");
	if (slash !== -1) pathEl.appendChild(el("span", "git-row-dir", c.path.slice(0, slash + 1)));
	pathEl.appendChild(el("span", "git-row-name", c.path.slice(slash + 1)));
	row.appendChild(pathEl);
	if (c.restricted) {
		row.appendChild(el("span", "git-row-lock", "🔒"));
	} else if (c.binary) {
		row.appendChild(el("span", "git-row-stats", "bin"));
	} else if (c.additions !== null || c.deletions !== null) {
		const stats = el("span", "git-row-stats");
		stats.appendChild(el("span", "git-add", `+${c.additions ?? 0}`));
		stats.appendChild(el("span", "git-del", `−${c.deletions ?? 0}`));
		row.appendChild(stats);
	}
	row.title = c.oldPath
		? `${statusWord(c)}: ${c.oldPath} → ${c.path}`
		: c.restricted
			? `${c.path} — restringido (puede contener credenciales)`
			: `${statusWord(c)}: ${c.path}`;
	row.addEventListener("click", () => {
		pendingDetail = null; // the person's choice voids a route's pending detail
		selectChange(c);
	});
	return row;
}

function findRow(key: string): HTMLElement | undefined {
	return [...listEl.querySelectorAll<HTMLElement>(".git-row")].find((r) => r.dataset.key === key);
}

// ↑/↓ between file rows (Enter/Space are the buttons' own activation).
listEl.addEventListener("keydown", (e) => {
	const row = (e.target as HTMLElement).closest<HTMLElement>(".git-row");
	if (!row) return;
	const rows = [...listEl.querySelectorAll<HTMLElement>(".git-row")];
	const idx = rows.indexOf(row);
	const focusAt = (i: number) => rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus();
	switch (e.key) {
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
		default:
			return;
	}
	e.preventDefault();
});

function commitsSection(): HTMLElement {
	const section = el("section", "git-section git-commits");
	const heading = el("h3", "git-section-title");
	heading.appendChild(el("span", undefined, "Commits recientes"));
	section.appendChild(heading);
	if (log.status === "loading" || log.status === "idle") {
		section.appendChild(el("div", "files-tree-note", "Cargando…"));
	} else if (log.status === "error") {
		const note = el("div", "files-tree-note error");
		note.appendChild(el("span", undefined, `No se pudieron cargar los commits: ${log.message}`));
		section.appendChild(note);
	} else if (log.commits.length === 0) {
		section.appendChild(el("div", "files-tree-note", "Todavía no hay commits"));
	} else {
		const list = el("div", "git-rows");
		list.setAttribute("role", "list");
		for (const c of log.commits) {
			const row = el("div", "git-commit");
			row.setAttribute("role", "listitem");
			row.appendChild(el("code", "git-commit-hash", c.shortHash));
			const text = el("span", "git-commit-text");
			text.appendChild(el("span", "git-commit-subject", c.subject));
			text.appendChild(el("span", "git-commit-meta", `${c.author} · ${relativeDate(c.date)}`));
			row.appendChild(text);
			row.title = `${c.hash}\n${c.author} · ${new Date(c.date).toLocaleString()}`;
			list.appendChild(row);
		}
		section.appendChild(list);
	}
	return section;
}

function errorBox(err: { message: string; httpStatus: number; code: string | null }): HTMLElement {
	if (stateWork !== null && (err.httpStatus === 404 || err.httpStatus === 403)) {
		// The work is gone (cleaned) or not this session's: a state, never a
		// retry with another path — the client has no other way into it.
		return stateBox("info", "Este trabajo ya no está disponible.");
	}
	if (err.code === "session-not-running") {
		const s = sessions.find((x) => x.sessionId === stateSessionId);
		const actions: HTMLElement[] = [];
		if (s?.status === "stopped") {
			actions.push(button("Poner en marcha", "files-btn primary", () => void startThisSession()));
		}
		return stateBox(
			"info",
			"Esta sesión no está en marcha. Git corre dentro del contenedor de la sesión: ponela en marcha para ver los cambios.",
			...actions,
		);
	}
	if (err.code === "unsafe-repository") {
		return stateBox("info", err.message);
	}
	const msg =
		err.code === "timeout"
			? "Git tardó demasiado en responder. Puede que el repositorio sea muy grande o que el contenedor esté ocupado."
			: err.httpStatus === 429
				? "Demasiados pedidos a git a la vez: probá de nuevo en un momento."
				: serverErrorText(err.httpStatus);
	return stateBox(
		"error",
		{ title: "No se pudo leer el repositorio", text: msg, detail: err.message },
		retryButton(() => void load()),
	);
}

function notRepoBox(candidates: string[]): HTMLElement {
	const where = dir === "" ? "La raíz del workspace" : `«${dir}»`;
	const actions: HTMLElement[] = [];
	if (candidates.length > 0) {
		const wrap = el("div", "git-candidates");
		wrap.appendChild(
			el("p", "git-candidates-title", "Repositorios encontrados en este workspace:"),
		);
		for (const c of candidates) {
			wrap.appendChild(button(c, "files-btn", () => chooseDir(c), `Abrir el repositorio ${c}`));
		}
		actions.push(wrap);
	}
	if (dir !== "") {
		actions.push(button("Volver a la raíz del workspace", "files-btn", () => chooseDir("")));
	}
	return stateBox("info", `${where} no es un repositorio git.`, ...actions);
}

function diffHeader(name: string, meta: HTMLElement | string, actions: HTMLElement[]): HTMLElement {
	const header = el("div", "files-preview-header");
	header.appendChild(
		button("‹ Cambios", "files-btn files-mobile-only", routeBack, "Volver a la lista de cambios"),
	);
	const title = el("div", "files-preview-title");
	title.appendChild(el("span", "files-preview-name", name));
	if (typeof meta === "string") {
		if (meta) title.appendChild(el("span", "files-preview-meta", meta));
	} else {
		title.appendChild(meta);
	}
	header.appendChild(title);
	const bar = el("div", "files-preview-actions");
	bar.append(...actions);
	header.appendChild(bar);
	return header;
}

function renderDiff(): void {
	if (!isGitViewActive()) return;
	diffEl.replaceChildren();
	const sel = selected;
	// The list failed: nothing to pick, so the diff pane says nothing
	// (its «Elegí un archivo…» contradicted the error beside it).
	if (sel === null && status.status === "error") return;
	if (sel === null) {
		diffEl.appendChild(stateBox("empty", "Elegí un archivo con cambios para ver su diff."));
		return;
	}
	const name = sel.path.slice(sel.path.lastIndexOf("/") + 1);
	if (sel.directory) {
		diffEl.appendChild(diffHeader(sel.path, "directorio", []));
		diffEl.appendChild(
			stateBox(
				"info",
				"Esta entrada es un directorio: casi siempre un repositorio anidado, que git muestra como un solo elemento sin seguimiento. Abrilo desde la terminal.",
			),
		);
		return;
	}
	if (sel.restricted) {
		diffEl.appendChild(diffHeader(name, "restringido", []));
		diffEl.appendChild(
			stateBox(
				"info",
				"Esta ruta está restringida porque puede contener credenciales (claves, tokens, secretos de .env). Acá no se puede mostrar su diff.",
			),
		);
		return;
	}
	if (diff.status === "none" || diff.status === "loading") {
		diffEl.appendChild(diffHeader(name, AREA_LABEL[sel.area], []));
		diffEl.appendChild(stateBox("loading", "Cargando el diff…"));
		return;
	}
	if (diff.status === "error") {
		const e = diff;
		diffEl.appendChild(diffHeader(name, AREA_LABEL[sel.area], []));
		if (e.httpStatus === 403) {
			diffEl.appendChild(
				stateBox("info", "Este archivo está restringido porque puede contener credenciales."),
			);
		} else if (e.code === "session-not-running") {
			diffEl.appendChild(
				stateBox("info", "La sesión se detuvo. Ponela en marcha para volver a cargar los diffs."),
			);
		} else {
			const msg =
				e.code === "timeout"
					? "Git tardó demasiado en generar este diff."
					: e.httpStatus === 429
						? "Demasiados pedidos a git a la vez: probá de nuevo en un momento."
						: serverErrorText(e.httpStatus);
			diffEl.appendChild(
				stateBox(
					"error",
					{ title: "No se pudo cargar el diff", text: msg, detail: e.message },
					retryButton(() => void openDiff(sel)),
				),
			);
		}
		return;
	}

	const data = diff.data;
	const parsed = parseUnifiedDiff(data.patch);
	const meta = el("span", "files-preview-meta");
	meta.appendChild(el("span", undefined, `${AREA_LABEL[sel.area]} · `));
	if (sel.oldPath) meta.appendChild(el("span", undefined, `renombrado desde ${sel.oldPath} · `));
	if (!data.binary && parsed.hasHunks) {
		meta.appendChild(el("span", "git-add", `+${parsed.additions}`));
		meta.appendChild(el("span", undefined, " "));
		meta.appendChild(el("span", "git-del", `−${parsed.deletions}`));
	}
	diffEl.appendChild(diffHeader(name, meta, []));

	if (data.truncated) {
		diffEl.appendChild(
			el(
				"div",
				"files-banner",
				"Diff grande: se muestra solo el comienzo. Usá la terminal para ver el patch completo.",
			),
		);
	}
	if (data.binary) {
		diffEl.appendChild(stateBox("info", "Archivo binario: no hay un diff de texto para mostrar."));
		return;
	}
	if (sel.area === "conflict" && parsed.hasHunks) {
		diffEl.appendChild(
			el(
				"div",
				"files-banner",
				"Conflicto sin resolver: diff combinado del árbol de trabajo contra los dos lados; los marcadores de conflicto se ven como líneas agregadas.",
			),
		);
	}
	const scroller = el("div", "files-preview-scroll");
	appendDiffRows(scroller, parsed.rows);
	if (!parsed.hasHunks) {
		scroller.appendChild(
			stateBox(
				"empty",
				parsed.rows.length > 0
					? "El contenido no cambió: es un renombre, un cambio de modo o contenido idéntico."
					: "No hay diferencias para mostrar.",
			),
		);
	}
	diffEl.appendChild(scroller);
}

export { relativeDate };
