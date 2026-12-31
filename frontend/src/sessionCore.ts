/**
 * sessionCore.ts — the session-list + tab lifecycle, the heart of the SPA
 * (#312). Owns refreshSessions/renderSessionList/openSession/updateToolbar
 * and renderTabBar/openTab/addTab/closeTab. Extracted from main.ts.
 *
 * The cross-cutting session/tab state stays declared in main.ts; this
 * module reads the live bindings directly and writes via the setters
 * (ESM forbids reassigning imported bindings). All main.ts imports are
 * used only inside functions, so the circular import is TDZ-safe.
 */

import { onInbox } from "./acpInboxStore.js";
import { agentHue, agentInitial, sidebarAgentStatus } from "./acpModel.js";
import { acpAgentsLoaded, acpAgentsReadAt, acpEntry } from "./acpRegistry.js";
import { readAcpAgents, requestAcpAgentsRead, startAcpStatusFeed } from "./acpStatusFeed.js";
import { openObserversModalFor } from "./admin.js";
import {
	acpConversations,
	createTab,
	deleteSession,
	deleteTab,
	fetchAdminSessions,
	getSession,
	isAdmin,
	isLead,
	isLoggedIn,
	listSessions,
	listTabs,
	type SessionInfo,
	startSession,
	stopSession,
	TabNotFoundError,
} from "./api.js";
import { openBootstrapLogModal } from "./bootstrapLog.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showCopySuccessToast, showToast } from "./components/toast.js";
import { serverMissing, setServerReachable } from "./connectionBar.js";
import { formatBytes, formatCpuCores, formatCpuPercent, listTime } from "./format.js";
import { transformKeyInput } from "./keyBar.js";
import { renderSidebarObservables } from "./myGroups.js";
import { openObserveModalFor } from "./observeModal.js";
import {
	isManagerAgent,
	isManagerSession,
	isPersonalSpace,
	managerLabel,
	managerRef,
} from "./personalSpace.js";
import { openPortsModalFor } from "./ports.js";
import {
	canCreateProject,
	currentProject,
	projects,
	projectsLoaded,
	projectsLoadFailed,
} from "./projectDirectory.js";
import { paintProjectSignals, pillText, projectSignals } from "./projectSignals.js";
import {
	clear as clearRoute,
	isHomeAddress,
	isOverviewAddress,
	isUnknownAddress,
	navigateOverview,
	navigateProject,
	OVERVIEW_HASH,
	onAddressWrite,
	projectRouteHash,
	type Route,
	readRoute,
} from "./router.js";
import { maybeInjectSelectionHint } from "./selectionHint.js";
import {
	type SessionStatus as LifecycleStatus,
	type SessionActionContext,
	type SessionActionId,
	sessionActions,
	terminalState,
} from "./sessionActions.js";
import {
	activeSessionId,
	closingTabs,
	currentActiveTabId,
	currentTabs,
	currentTerminals,
	isMobile,
	sessions,
	setActiveSessionId,
	setCurrentActiveTabId,
	setCurrentTabs,
	setSessions,
	updateTerminalControls,
} from "./sessionState.js";
import { sessionRefusal, startCause } from "./sessionWords.js";
import { badgeFor, clearAllBadges, clearBadge, recordOutput } from "./tabActivity.js";
import { openTerminalSession, type SessionStatus } from "./terminal.js";
import {
	applyRouteView,
	beginLanding,
	beginRouteApply,
	choiceGeneration,
	endLanding,
	endRouteApply,
	getView,
	landingFor,
	landView,
	leaveHome,
	onViewChange,
	reflectRoute,
	registerRouteDetail,
	setView,
	showFilesOnly,
	syncSessionViews,
	type View,
} from "./viewSwitch.js";

// ── DOM (re-queried locally) ─────────────────────────────────────────────
const sessionList = document.getElementById("session-list")!;
const sidebarRefreshBtn = document.getElementById(
	"sidebar-refresh-btn",
) as HTMLButtonElement | null;
const showTerminatedToggle = document.getElementById("show-terminated-toggle") as HTMLInputElement;
const terminalToolbar = document.getElementById("terminal-toolbar")!;
const terminalSessionName = document.getElementById("terminal-session-name")!;
const terminalSessionSub = document.getElementById("terminal-session-sub");
const sessionMenuBtn = document.getElementById("session-menu-btn") as HTMLButtonElement | null;
sessionMenuBtn?.addEventListener("click", () => openActiveSessionMenu(sessionMenuBtn));
const terminalStatusBadge = document.getElementById("terminal-status-badge")!;

/**
 * The session's state in the bar: a chip (base.css) with the word as the
 * server says it. Amber is for what needs the person, so a stopped or
 * disconnected session is the hollow grey of "not running", not a warning.
 */
const BADGE_TONE = new Map([
	["running", "ok"],
	["reconnecting", "busy"],
	["failed", "err"],
]);
/** The state's word on screen; the state itself (class, data) stays the server's. */
const STATE_WORD = new Map([
	["running", "en marcha"],
	["stopped", "detenida"],
	["terminated", "terminada"],
	["failed", "falló"],
	["disconnected", "desconectada"],
	["reconnecting", "reconectando"],
]);
function setStatusBadge(state: string): void {
	terminalStatusBadge.textContent = STATE_WORD.get(state) ?? state;
	terminalStatusBadge.className = `chip tone-${BADGE_TONE.get(state) ?? "off"} ${state}`;
}
const terminalTabs = document.getElementById("terminal-tabs")!;
const tabStrip = document.getElementById("tab-strip") ?? terminalTabs;
const terminalContainer = document.getElementById("terminal-container")!;
const emptyState = document.getElementById("empty-state")!;
const terminalStateEl = document.getElementById("terminal-state")!;

// Tears down the active session's tabs (switching sessions, logout).
export function disposeAllCurrentTerminals() {
	for (const { term, pane } of currentTerminals.values()) {
		term.dispose();
		pane.remove();
	}
	currentTerminals.clear();
	setCurrentTabs([]);
	setCurrentActiveTabId(null);
	closingTabs.clear();
	// Badge state is keyed by tabId and only meaningful for the tab set
	// we just tore down — wipe it wholesale so a future session whose
	// listTabs returns a recycled tabId doesn't inherit a stale dot.
	clearAllBadges();
	// Only the chips: #tab-tools (the font/search controls) stays.
	tabStrip.replaceChildren();
	terminalTabs.style.display = "none";
	terminalContainer.style.display = "none";
	updateTerminalControls();
}

// Session currently open in Files-only mode (it wasn't running when
// selected, so no tabs were listed and no terminal attached). Watched by
// refreshSessions so a later start re-opens it with a live terminal.
let filesOnlySessionId: string | null = null;

// The tab whose socket gave up (terminal.ts exhausted its retries, or the
// close was final). The pane is gone; the terminal area offers Reconnect
// for exactly this tab until a pane is attached again or the session
// changes. Only meaningful for the active session.
let disconnectedTabId: string | null = null;

// ── Session actions (one list, every surface) ───────────────────────────────
//
// sessionActions.ts decides WHAT a person may do; this is the one place
// that DOES it. The sidebar rows, their ⋯ menu, the terminal's state panel
// and the Git view all call runSessionAction, so a verb behaves the same
// wherever it is offered.

function actionContext(s: SessionInfo): SessionActionContext {
	const active = s.sessionId === activeSessionId;
	return {
		session: { sessionId: s.sessionId, name: s.name, status: s.status },
		// The sidebar lists the caller's own sessions; a foreign session in
		// the shell (observe / operate) is a later PR and will pass false.
		isOwner: true,
		isAdmin: isAdmin(),
		isLead: isLead(),
		connection: !active
			? "none"
			: currentActiveTabId !== null
				? "attached"
				: disconnectedTabId !== null
					? "disconnected"
					: "none",
		tabs: active ? currentTabs.length : null,
	};
}

export async function runSessionAction(s: SessionInfo, id: SessionActionId): Promise<void> {
	switch (id) {
		case "open":
			await openSession(s.sessionId);
			return;
		case "start":
		case "restore":
			try {
				if (id === "restore") showToast(`Restaurando «${s.name}»…`);
				else showToast(`Poniendo en marcha «${s.name}»…`);
				await startSession(s.sessionId);
				await refreshSessions();
				if (id === "restore") showToast(`Sesión «${s.name}» restaurada`);
			} catch (err) {
				const verb = id === "restore" ? "restaurar" : "poner en marcha";
				showToast(sessionRefusal(err, `No se pudo ${verb} «${s.name}»`), true);
			}
			return;
		case "stop": {
			// Stopping interrupts whatever runs in the container (a Claude
			// mid-turn included), so every entry point — the row's quick
			// button, the ⋯ menu, the session menu — asks first.
			const ok = await confirmDialog({
				title: "Detener la sesión",
				message: `¿Detener «${s.name}»?\n\nTodo lo que corre en ella se detiene ahora: un Claude que esté trabajando en una pestaña de la terminal se interrumpe a mitad de la tarea. Sus archivos y lo que esté instalado en el contenedor se conservan; podés ponerla en marcha de nuevo más tarde.`,
				confirmLabel: "Detener la sesión",
				cancelLabel: "Cancelar",
				danger: true,
			});
			if (!ok) return;
			try {
				await stopSession(s.sessionId);
				await refreshSessions();
			} catch (err) {
				showToast(sessionRefusal(err, `No se pudo detener «${s.name}»`), true);
			}
			return;
		}
		case "newTab":
			if (s.sessionId === activeSessionId) await addTab();
			return;
		case "reconnect": {
			if (s.sessionId !== activeSessionId || disconnectedTabId === null) return;
			const tabId = disconnectedTabId;
			disconnectedTabId = null;
			try {
				openTab(tabId);
			} catch (err) {
				disconnectedTabId = tabId;
				renderTerminalState();
				showToast((err as Error).message, true);
			}
			return;
		}
		case "viewLog":
			await openBootstrapLogModal(s);
			return;
		case "ports":
			openPortsModalFor(s.sessionId);
			return;
		case "observers":
			openObserversModalFor(s.sessionId);
			return;
		case "terminate":
		case "delete": {
			const hard = id === "delete";
			// An irreversible delete asks for the session's name (§9.5 of
			// docs/design/ui-unificada.md); a terminate is reversible
			// (Restore) and only needs a plain confirmation.
			const ok = hard
				? await confirmDialog({
						title: "Eliminar definitivamente",
						message: `¿Eliminar «${s.name}» definitivamente?\n\nEsto detiene y elimina el contenedor, borra del disco los archivos del workspace y elimina los datos de la sesión. No se puede deshacer.`,
						confirmLabel: "Eliminar definitivamente",
						cancelLabel: "Cancelar",
						requireText: {
							expected: s.name,
							label: `Escribí el nombre de la sesión (${s.name}) para confirmar`,
						},
					})
				: await confirmDialog({
						title: "Terminar la sesión",
						message: `¿Terminar «${s.name}»?\n\nEl contenedor se detiene y se elimina. Los archivos del workspace se conservan: podés restaurar la sesión más tarde.`,
						confirmLabel: "Terminar",
						cancelLabel: "Cancelar",
						danger: true,
					});
			if (!ok) return;
			try {
				await deleteSession(s.sessionId, hard);
				if (activeSessionId === s.sessionId) {
					disposeAllCurrentTerminals();
					setActiveSessionId(null);
					clearRoute();
					updateToolbar();
				}
				await refreshSessions();
			} catch (err) {
				const verb = hard ? "eliminar" : "terminar";
				showToast(sessionRefusal(err, `No se pudo ${verb} «${s.name}»`), true);
			}
			return;
		}
	}
}

/**
 * «Recrear» an agent's session (#1654): a soft delete and, once it answers, a
 * start — DEPLOYMENT «Applying a new image to a session». A terminated one only
 * starts. The failure in words, or null; one at the start leaves the session
 * terminated, restored from its Terminal (#1638).
 */
export async function recreateSession(
	sessionId: string,
	status: LifecycleStatus,
): Promise<string | null> {
	if (status !== "terminated") {
		try {
			await deleteSession(sessionId, false);
		} catch (err) {
			return sessionRefusal(err, "No se pudo terminar su sesión");
		}
		// Its tabs died with the container: the open terminal lets them go and,
		// marked Files-only, refreshSessions re-opens it once it runs again.
		if (activeSessionId === sessionId) {
			disposeAllCurrentTerminals();
			disconnectedTabId = null;
			filesOnlySessionId = sessionId;
		}
		await refreshSessions();
	}
	try {
		await startSession(sessionId);
	} catch (err) {
		await refreshSessions();
		return `No se pudo poner en marcha (${startCause(err)}). Quedó terminada: restaurala desde su Terminal.`;
	}
	await refreshSessions();
	return null;
}

// ── The terminal's tab row on a phone ───────────────────────────────────────
// The person may hide it from the bar's ⋯ to give the terminal its height
// (one state per device, <html data-tabs="hidden">, applied by mobile.css on
// a phone only). Offered on the Terminal view; the state does not depend on
// the view, so a view switch still resizes nothing and the ⋯ item resizes
// once, which is the point. Nothing hides or shows it on its own.
const TABS_HIDDEN_KEY = "st.terminalTabsHidden";
function readTabsHidden(): boolean {
	try {
		return localStorage.getItem(TABS_HIDDEN_KEY) === "1";
	} catch {
		return false;
	}
}
function applyTabsHidden(hidden: boolean): void {
	if (hidden) document.documentElement.dataset.tabs = "hidden";
	else delete document.documentElement.dataset.tabs;
}
function setTabsHidden(hidden: boolean): void {
	applyTabsHidden(hidden);
	try {
		if (hidden) localStorage.setItem(TABS_HIDDEN_KEY, "1");
		else localStorage.removeItem(TABS_HIDDEN_KEY);
	} catch {
		/* storage unavailable: just not remembered */
	}
}
applyTabsHidden(readTabsHidden());

function tabRowItem(): MenuItem[] {
	if (!isMobile() || getView() !== "terminal" || currentTabs.length === 0) return [];
	const hint = "La fila de pestañas, búsqueda y tamaño del texto";
	return readTabsHidden()
		? [{ id: "tabs-show", label: "Mostrar las pestañas", hint }]
		: [{ id: "tabs-hide", label: "Ocultar las pestañas", hint }];
}

/**
 * What the bar's ⋯ shows first for the open session, before its actions —
 * acpSettings.ts: "Ajustes del agente" for an agent's session (UX iter3 E:
 * the bar is its header). `onPick` true = handled.
 */
type SessionMenuExtras = (s: SessionInfo) => { items: MenuItem[]; onPick: (id: string) => boolean };
let sessionMenuExtras: SessionMenuExtras | null = null;
export function setSessionMenuExtras(fn: SessionMenuExtras): void {
	sessionMenuExtras = fn;
}

function openActiveSessionMenu(opener: HTMLElement): void {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s) return;
	const extra = sessionMenuExtras?.(s);
	openActionMenu({
		title: s.name,
		opener,
		items: [...tabRowItem(), ...(extra?.items ?? []), ...sessionActions(actionContext(s))],
		onPick: (id) => {
			if (id === "tabs-hide" || id === "tabs-show") setTabsHidden(id === "tabs-hide");
			else if (!extra?.onPick(id)) void runSessionAction(s, id as SessionActionId);
		},
	});
}

function openSessionMenu(s: SessionInfo, opener: HTMLElement): void {
	openActionMenu({
		title: s.name,
		opener,
		items: sessionActions(actionContext(s)),
		onPick: (id) => void runSessionAction(s, id as SessionActionId),
	});
}

/**
 * The terminal area when it has no pane to show: stopped / terminated /
 * failed session, no tabs yet, or a tab whose socket gave up. Rendered
 * from sessionActions.terminalState so the offered buttons are exactly
 * the actions that apply. Hidden whenever a pane is attached — the panel
 * and the terminal container never share the box.
 */
export function renderTerminalState(): void {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	const attached = currentActiveTabId !== null && currentTerminals.has(currentActiveTabId);
	// Tabs not listed yet (openSession in flight): nothing to say.
	const tabsKnown =
		s?.status !== "running" || currentTabs.length > 0 || terminalTabs.style.display === "flex";
	const state = s && !attached && tabsKnown ? terminalState(actionContext(s)) : null;
	terminalStateEl.replaceChildren();
	terminalStateEl.hidden = state === null;
	if (!state || !s) return;
	const box = document.createElement("div");
	box.className = "terminal-state-box";
	box.setAttribute("role", "status");
	const h = document.createElement("h2");
	h.textContent = state.title;
	box.appendChild(h);
	const p = document.createElement("p");
	p.textContent = state.detail;
	box.appendChild(p);
	const row = document.createElement("div");
	row.className = "terminal-state-actions";
	for (const a of state.actions) {
		const b = document.createElement("button");
		b.type = "button";
		b.className = `terminal-state-btn kind-${a.kind}`;
		b.dataset.action = a.id;
		b.textContent = a.label;
		if (!a.enabled) {
			b.disabled = true;
			const why = document.createElement("span");
			why.className = "terminal-state-reason";
			why.textContent = a.reason ?? "";
			row.appendChild(b);
			row.appendChild(why);
			continue;
		}
		b.addEventListener("click", () => void runSessionAction(s, a.id));
		row.appendChild(b);
	}
	box.appendChild(row);
	terminalStateEl.appendChild(box);
}

// ── Session management ──────────────────────────────────────────────────────

// Every list request takes a number; only the newest one's answer is
// applied. An older answer landing later — a poll or a manual refresh
// that was slow, or a request sent with the PREVIOUS account's cookie
// before a logout and a new login — is dropped, so it can never replace
// a fresher list (or put account A's sessions in account B's sidebar).
// `invalidateSessionList()` (logout) retires every request in flight.
let listGen = 0;
// Whether a list has ever been applied since the last invalidation. The
// deep-link resolver needs to tell "the list never loaded" from "loaded
// and the session is not in it" — only the latter is «No se encontró la sesión».
let listLoaded = false;

export function invalidateSessionList(): void {
	listGen++;
	listLoaded = false;
	lastListed = null;
}

/**
 * A session this tab just created, shown at once. Every list request already
 * on its way was read by the server BEFORE the creation: applied after it, its
 * answer would drop the new session from the sidebar until the next poll. So
 * they are retired (like a newer refresh would), and one fresh refresh follows.
 */
export function addCreatedSession(session: SessionInfo): void {
	listGen++;
	sessions.unshift(session);
	renderSessionList();
	void refreshSessions();
}

export function sessionListLoaded(): boolean {
	return listLoaded;
}

/** An agent's session is in another state in `now` than in `before` (or in only one of them). */
function agentSessionChanged(before: readonly SessionInfo[], now: readonly SessionInfo[]): boolean {
	const was = new Map(before.map((s) => [s.sessionId, s.status]));
	const is = new Map(now.map((s) => [s.sessionId, s.status]));
	return [...new Set([...was.keys(), ...is.keys()])].some(
		(id) => was.get(id) !== is.get(id) && acpEntry(id) !== null,
	);
}

/** The last list the server answered, terminated sessions included (see `listedSessions`). */
let lastListed: SessionInfo[] | null = null;

/**
 * What `sessions` holds of the server's whole list: a terminated session
 * only while «Mostrar terminadas» is on — or when it is a project agent's.
 * A project's agents have no row in the tree (they are reached from its
 * Equipo), so the toggle could never bring theirs up: without it the agent's
 * Terminal found no session to open and its «Restaurar» was out of reach
 * (#1638). Kept here, it reads «sesión terminada» in Equipo and its Terminal
 * offers «Restaurar»; the tree stays as the toggle says.
 */
function listedSessions(all: readonly SessionInfo[]): SessionInfo[] {
	const withTerminated = showTerminatedToggle.checked;
	return all.filter(
		(s) =>
			withTerminated ||
			s.status !== "terminated" ||
			(acpEntry(s.sessionId)?.projectId ?? "") !== "",
	);
}

export async function refreshSessions() {
	const gen = ++listGen;
	// Only the request decides the reachability light, not a render error after it.
	let answered = false;
	try {
		const all = await listSessions(true);
		answered = true;
		// Superseded (a newer request, or a logout) or answered for an
		// account that is no longer the one signed in: not ours to apply.
		if (gen !== listGen || !isLoggedIn()) return;
		const firstLoad = !listLoaded;
		listLoaded = true;
		// Who is an agent decides how the tree files a row (by its project):
		// read it with the first list.
		if (firstLoad && !acpAgentsLoaded()) void readAcpAgents();
		setServerReachable(true);
		lastListed = all;
		const list = listedSessions(all);
		const before = sessions;
		setSessions(list);
		// A session that stops or starts sends no frame: why its agent's
		// messages wait (`runner-down`) shows with a read asked for here.
		if (!firstLoad && agentSessionChanged(before, list)) requestAcpAgentsRead(0);
		renderSessionList();
		reattachIfStarted();
		// A deep link that could not be resolved while the list had never
		// loaded (a failed first request) is applied now that it has.
		if (firstLoad && activeSessionId === null) {
			const route = readRoute();
			if (route !== null) void applyRoute(route);
		}
	} catch (err) {
		if (gen !== listGen) return;
		// The first failed read of a run says it once; the ones after are the
		// connection bar's (connectionBar.ts), not a toast every 5 s.
		const first = !serverMissing();
		if (!answered) setServerReachable(false);
		if (answered || first) showToast((err as Error).message, true);
	}
}

/** A Files-only session that is now running gets a real open (tabs +
 *  terminal attach). The Files view keeps its state — same session id. */
function reattachIfStarted(): void {
	if (filesOnlySessionId === null || filesOnlySessionId !== activeSessionId) return;
	const s = sessions.find((x) => x.sessionId === filesOnlySessionId);
	if (s?.status !== "running") return;
	const id = filesOnlySessionId;
	filesOnlySessionId = null;
	setActiveSessionId(null);
	void openSession(id, { background: true });
}

// ACP agents joined / left a project: their rows move between groups.
// Who is a project's agent also decides which terminated sessions the list keeps.
if (typeof window !== "undefined")
	window.addEventListener("st:acp-agents", () => {
		if (lastListed) setSessions(listedSessions(lastListed));
		if (sessionListLoaded()) renderSessionList();
		paintBarIdentity();
	});
// Only an agent's state changed: its row, its section heading and the
// project rows' signals are repainted in place — no rebuild, so focus,
// scroll, hover and the sections' folding are untouched.
window.addEventListener("st:acp-status", () => {
	if (sessionListLoaded()) paintAgentStatus();
	paintBarIdentity();
});
// A project renamed: the bar's "proyecto ↗" link says the new name.
window.addEventListener("st:projects-changed", () => paintBarIdentity());
// Pendientes re-read: what waits and what is new, per project row.
onInbox(() => {
	if (sessionListLoaded()) paintProjectRows();
});

export function renderSessionList() {
	noteStarts();
	// Re-rendered on every 5 s poll: keep the keyboard user's place.
	const active = document.activeElement;
	const focusedId =
		active instanceof HTMLElement && sessionList.contains(active)
			? active.closest<HTMLElement>(".session-item")?.dataset.sessionId
			: undefined;
	const focusedRole = active instanceof HTMLElement ? (active.dataset.role ?? "select") : "select";
	// …a project's row…
	const focusedProject =
		active instanceof HTMLElement && sessionList.contains(active)
			? active.closest<HTMLElement>("a.project-row")?.dataset.projectId
			: undefined;
	// …or a section's heading (its chevron, its + or ⋯).
	const focusedGroup =
		active instanceof HTMLElement && sessionList.contains(active)
			? active.closest<HTMLElement>(".sgroup-head")?.parentElement?.dataset.group
			: undefined;
	const overviewFocused = active === overviewRow;
	sessionList.replaceChildren();
	// The tree (UX iter3 §1: projects → agents without a project → sessions).
	renderGroupedSessions();
	if (overviewFocused) overviewRow.focus();
	else if (focusedId !== undefined) {
		sessionList
			.querySelector<HTMLElement>(
				`.session-item[data-session-id="${CSS.escape(focusedId)}"] [data-role="${CSS.escape(focusedRole)}"]`,
			)
			?.focus();
	} else if (focusedProject !== undefined) {
		sessionList
			.querySelector<HTMLElement>(`a.project-row[data-project-id="${CSS.escape(focusedProject)}"]`)
			?.focus();
	} else if (focusedGroup !== undefined) {
		sessionList
			.querySelector<HTMLElement>(
				`.sgroup[data-group="${CSS.escape(focusedGroup)}"] .sgroup-head [data-role="${CSS.escape(focusedRole)}"]`,
			)
			?.focus();
	}
	paintAgentStatus();
	// Agents' states keep current without any chat open (acpStatusFeed.ts).
	startAcpStatusFeed();
	// Sidebar observables (#394) dedupe against THIS list, so re-render
	// them whenever it changes.
	renderSidebarObservables();
}

/**
 * Each agent row's state (mark + one word; the full label in its tooltip
 * and accessible name) and, on each group heading, whether an agent of the
 * group waits for the person — visible with the group folded — then the
 * project rows' signals. Run after every build and on `st:acp-status`; it
 * only touches those parts.
 */
function paintAgentStatus(): void {
	const now = acpAgentsReadAt();
	const asking = new Map<string, string[]>();
	for (const row of sessionList.querySelectorAll<HTMLElement>(".session-item[data-session-id]")) {
		const sid = row.dataset.sessionId!;
		const span = row.querySelector<HTMLElement>(".session-agent-status");
		const a = acpEntry(sid);
		const select = row.querySelector<HTMLElement>(".session-select");
		if (!span || !a || !select) continue;
		const st = sidebarAgentStatus(a, now, startedAt(sid));
		span.className = `session-agent-status tone-${st.tone}${st.asks ? " asks" : ""}`;
		const dot = row.querySelector<HTMLElement>(".session-avatar > .rail-dot");
		if (dot) dot.className = `rail-dot tone-${st.tone}`;
		span.textContent = st.word;
		select.dataset.agentLabel = st.label;
		labelSessionRow(select);
		if (st.asks) {
			const group = row.closest<HTMLElement>(".sgroup")?.dataset.group;
			if (group) asking.set(group, [...(asking.get(group) ?? []), `@${a.name}: ${st.label}`]);
		}
	}
	for (const head of sessionList.querySelectorAll<HTMLElement>(".sgroup-head")) {
		const group = head.parentElement?.dataset.group ?? "";
		if (group === PROJECTS_GROUP) continue;
		// Only folded: open, its rows say it themselves.
		const who = head.parentElement?.classList.contains("collapsed") ? asking.get(group) : undefined;
		setGroupFlag(
			head,
			who?.length ?? 0,
			who
				? `${who.length === 1 ? "Un agente te espera" : `${who.length} agentes te esperan`}: ${who.join(", ")}`
				: "",
		);
	}
	paintProjectRows();
}

/**
 * A folded section heading's warn pill: N things wait
 * for the person in it — the same pill as a project row's. 0 removes it.
 */
function setGroupFlag(head: HTMLElement, n: number, text: string): void {
	const group = head.parentElement?.dataset.group ?? "";
	let flag = head.querySelector<HTMLElement>(".sgroup-asks");
	// The heading's chevron describes the flag: with the section folded, Tab
	// through the headings still says it.
	const toggle = head.querySelector<HTMLElement>(".sgroup-toggle");
	if (n === 0) {
		flag?.remove();
		toggle?.removeAttribute("aria-describedby");
		return;
	}
	if (!flag) {
		flag = document.createElement("span");
		flag.className = "sgroup-asks psig-pill psig-waits";
		flag.id = `sgroup-asks-${group.replace(/[^a-zA-Z0-9-]/g, "_")}`;
		head.querySelector(".sgroup-title")?.after(flag);
	}
	flag.textContent = pillText(n);
	flag.title = text;
	// Read through aria-describedby: its visible word plus who waits.
	const detail = document.createElement("span");
	detail.className = "visually-hidden";
	detail.textContent = ` — ${text}`;
	flag.append(detail);
	toggle?.setAttribute("aria-describedby", flag.id);
}

/**
 * When each session was last seen (re)starting by this page: a session that
 * turned running between two polls; else its creation time. "iniciando" is
 * judged against it (acpModel.RUNNER_START_GRACE_MS).
 */
const startedSeenAt = new Map<string, number>();
const lastStatus = new Map<string, string>();
function noteStarts(): void {
	for (const s of sessions) {
		const prev = lastStatus.get(s.sessionId);
		if (prev !== undefined && prev !== "running" && s.status === "running")
			startedSeenAt.set(s.sessionId, Date.now());
		lastStatus.set(s.sessionId, s.status);
	}
}
/** The session's latest start this page knows of: its creation or a status turning `running`. */
function startedAt(sessionId: string): number | undefined {
	const s = sessions.find((x) => x.sessionId === sessionId);
	const created = s ? Date.parse(s.createdAt) : Number.NaN;
	const at = Math.max(startedSeenAt.get(sessionId) ?? 0, Number.isNaN(created) ? 0 : created);
	return at > 0 ? at : undefined;
}

/**
 * The row's accessible name STARTS with the words on the row, in their order
 * (WCAG 2.5.3 — a voice user says what they see; axe
 * `label-content-name-mismatch`), then says what the shapes and the tooltip
 * say: the session's status, the agent's full state.
 */
function labelSessionRow(select: HTMLElement): void {
	const words = [...select.querySelectorAll<HTMLElement>(".session-name, .session-meta > *")]
		.map((c) => c.textContent ?? "")
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
	const status = select.dataset.status ?? "";
	const agent = select.dataset.agentLabel ? `, agente: ${select.dataset.agentLabel}` : "";
	// An agent's row shows "@name"; its session's name is said here (and in the tooltip).
	const session = select.dataset.sessionName ? ` ${select.dataset.sessionName}` : "";
	select.setAttribute(
		"aria-label",
		`${words}, sesión${session} ${STATE_WORD.get(status) ?? status}${status === "failed" ? " — ver el registro del arranque" : status === "terminated" ? " — archivos conservados" : ""}${agent}`,
	);
	const base = select.dataset.baseTitle ?? "";
	const tip = [base, select.dataset.agentLabel ? `Agente: ${select.dataset.agentLabel}` : ""]
		.filter(Boolean)
		.join("\n");
	if (tip) select.title = tip;
	else select.removeAttribute("title");
}

/**
 * The tree (UX iter3 §1, ui-nav): three foldable sections with the same
 * heading — Proyectos (one row per project, a link to its page: its agents
 * are reached from its Equipo, never listed here), the agents that take
 * part in no project (only when there are some), and the sessions worked
 * from their Terminal.
 */
function renderGroupedSessions(): void {
	const known = new Set(projects().map((p) => p.projectId));
	const listed = projectsLoaded();
	// An agent of a project the list does not have (archived) is shown with
	// the agents without one: never hidden. Until the list has been read,
	// "not in the list" says nothing — an agent with a project waits for it
	// instead of showing under «Agentes sin proyecto» and jumping away.
	// The Manager's session is in none of the lists: it has its own row
	// (ux-manager §1; its session opens from its Técnico).
	const loose = sessions.filter((s) => {
		if (isManagerSession(s.sessionId)) return false;
		const pid = acpEntry(s.sessionId)?.projectId ?? "";
		return pid === "" || (listed && !known.has(pid));
	});
	const agents = loose.filter((s) => acpEntry(s.sessionId) !== null);
	const plain = loose.filter((s) => acpEntry(s.sessionId) === null);
	// «Manager» first, above Resumen, on both formats (ux-manager §1) — only once it exists.
	const mgr = managerRef();
	if (mgr) sessionList.appendChild(buildManagerRow(mgr.spaceId));
	sessionList.appendChild(overviewRow);
	markOverviewRow();
	sessionList.appendChild(
		buildGroup({
			key: PROJECTS_GROUP,
			title: "Proyectos",
			cls: "sgroup-projects",
			head: newProjectButton(),
			rows: projects().map((p) => buildProjectRow(p.projectId, p.name)),
			loading: !listed && !projectsLoadFailed(),
			empty: listed
				? "Sin proyectos. Un proyecto agrupa agentes ACP y les da conversaciones."
				: projectsLoadFailed()
					? "No se pudieron cargar los proyectos; reintentando."
					: "Cargando proyectos…",
		}),
	);
	if (agents.length > 0)
		sessionList.appendChild(
			buildGroup({
				key: "~agents",
				title: "Agentes sin proyecto",
				cls: "sgroup-agents",
				rows: agents.map((s) => buildSessionItem(s)),
			}),
		);
	sessionList.appendChild(
		buildGroup({
			key: "~sessions",
			title: "Sesiones",
			cls: "sgroup-sessions",
			head: sessionsMenuButton(),
			rows: plain.map((s) => buildSessionItem(s)),
			empty: "No hay sesiones para mostrar.",
		}),
	);
}

const PROJECTS_GROUP = "~projects";

/**
 * «Resumen» (#148): the first row, above Proyectos, with a project row's
 * shape and no pill (what waits is counted by Pendientes and each project:
 * one signal per thing). Opens `#/overview`; wide with nothing open, `#/`
 * already shows it (overviewView.ts), so the row is current there too.
 */
const overviewRow = document.createElement("a");
overviewRow.className = "project-row overview-row";
overviewRow.href = OVERVIEW_HASH;
overviewRow.dataset.role = "overview";
{
	// In the chevrons' column, so «Resumen» lines up with the sections' titles.
	const NS = "http://www.w3.org/2000/svg";
	const icon = document.createElementNS(NS, "svg");
	icon.setAttribute("viewBox", "0 0 16 16");
	icon.setAttribute("aria-hidden", "true");
	icon.classList.add("overview-row-icon");
	for (const [x, y] of [
		[2, 2],
		[9, 2],
		[2, 9],
		[9, 9],
	]) {
		const r = document.createElementNS(NS, "rect");
		r.setAttribute("x", String(x));
		r.setAttribute("y", String(y));
		r.setAttribute("width", "5");
		r.setAttribute("height", "5");
		r.setAttribute("rx", "1");
		icon.append(r);
	}
	const label = document.createElement("span");
	label.className = "project-row-name";
	label.textContent = "Resumen";
	overviewRow.append(icon, label);
}
overviewRow.addEventListener("click", (e) => {
	if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	e.preventDefault();
	// Already on screen (wide, nothing open): no entry that changes nothing.
	if (overviewRow.getAttribute("aria-current") === "page" && !isOverviewAddress()) return;
	navigateOverview();
});

function markOverviewRow(): void {
	const on =
		isOverviewAddress() ||
		(window.matchMedia?.("(max-width: 768px)").matches !== true &&
			isHomeAddress() &&
			activeSessionId === null);
	if (on) overviewRow.setAttribute("aria-current", "page");
	else overviewRow.removeAttribute("aria-current");
}
onAddressWrite(markOverviewRow);
window.addEventListener("popstate", markOverviewRow);
window.addEventListener("hashchange", markOverviewRow);

/**
 * «Manager» (Etapa 8B): a project row's shape at the sections' level, like
 * «Resumen», over its personal space. Bold with something unseen, the dot
 * while it works — never a number: what waits for the person is counted by
 * Pendientes (ux-manager §1, STA-11). paintProjectRows paints it.
 */
function buildManagerRow(spaceId: string): HTMLElement {
	const a = document.createElement("a");
	a.className = "project-row overview-row manager-row";
	a.dataset.projectId = spaceId;
	a.dataset.role = "manager";
	const name = managerLabel();
	a.dataset.name = name;
	a.href = projectRouteHash({ projectId: spaceId });
	if (currentProject() === spaceId) a.setAttribute("aria-current", "page");
	// Its avatar where a section's icon goes (8B.1-a): the initial and the
	// colour the person chose. Drawn by CSS (attr()), as an agent row's face:
	// as text it would be a word the accessible name does not start with.
	const face = document.createElement("span");
	face.className = "acp-avatar manager-row-face";
	const agent = managerRef()?.name ?? "";
	face.dataset.initial = agentInitial(agent);
	face.style.setProperty("--acp-hue", String(agentHue(agent)));
	face.setAttribute("aria-hidden", "true");
	const label = document.createElement("span");
	label.className = "project-row-name";
	label.textContent = name;
	// A name of 32 is cut with an ellipsis: whole on hover.
	label.title = name;
	// Its word and the time of its last activity (@architect, #10130): the
	// phone's home shows it (manager.css); never its last line in 8B.
	const sub = document.createElement("span");
	sub.className = "manager-row-sub";
	// Name and line in one column: the line starts where the name does.
	const text = document.createElement("span");
	text.className = "manager-row-text";
	text.append(label, sub);
	a.append(face, text);
	a.addEventListener("click", (e) => {
		if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		navigateProject({ projectId: spaceId });
	});
	return a;
}

/**
 * The time of the Manager's last activity: the newest of its conversations,
 * read at most once a minute while its row is painted (the same list its
 * page reads; no field of its own, spec-8b-ajustes §9.3).
 */
const MANAGER_ACTIVITY_MS = 60_000;
let managerActivity: { spaceId: string; at: string | null; readAt: number } | null = null;
let managerActivityReading = false;

function readManagerActivity(spaceId: string): void {
	const known = managerActivity?.spaceId === spaceId ? managerActivity : null;
	if (managerActivityReading || (known && Date.now() - known.readAt < MANAGER_ACTIVITY_MS)) return;
	managerActivityReading = true;
	void acpConversations(spaceId)
		.then((list) => {
			const at =
				list
					.map((c) => c.lastActivityAt)
					.sort()
					.at(-1) ?? null;
			managerActivity = { spaceId, at, readAt: Date.now() };
			// Through the rows' painter: it sets the accessible name this one extends.
			paintProjectRows();
		})
		.catch(() => {
			managerActivity = { spaceId, at: known?.at ?? null, readAt: Date.now() };
		})
		.finally(() => {
			managerActivityReading = false;
		});
}

/** «disponible · 10:21» under «Manager», and in its accessible name. */
function paintManagerRow(): void {
	const row = sessionList.querySelector<HTMLElement>("a.manager-row");
	const sub = row?.querySelector<HTMLElement>(".manager-row-sub");
	const m = managerRef();
	if (!row || !sub || !m) return;
	readManagerActivity(m.spaceId);
	const e = acpEntry(m.sessionId);
	const st = e ? sidebarAgentStatus(e, acpAgentsReadAt(), startedAt(m.sessionId)) : null;
	const at = managerActivity?.spaceId === m.spaceId ? managerActivity.at : null;
	const text = [st?.word ?? "", at ? listTime(at) : ""].filter(Boolean).join(" · ");
	if (sub.textContent !== text) sub.textContent = text;
	sub.className = `manager-row-sub${st ? ` tone-${st.tone}` : ""}`;
	if (text)
		row.setAttribute("aria-label", `${row.getAttribute("aria-label") ?? managerLabel()}, ${text}`);
}

/** Proyectos' "+": a new project (projectsView.ts listens). */
function newProjectButton(): HTMLElement {
	const b = document.createElement("button");
	b.type = "button";
	b.className = "btn btn-icon sm sgroup-action";
	b.id = "new-project-btn";
	b.dataset.role = "new-project";
	b.textContent = "+";
	const can = canCreateProject();
	b.disabled = !can;
	b.title = can ? "Crear un proyecto para tus agentes" : "Llegaste al límite de proyectos";
	b.setAttribute("aria-label", "Proyecto nuevo");
	b.addEventListener("click", () =>
		window.dispatchEvent(new CustomEvent("st:new-project", { detail: { opener: b } })),
	);
	return b;
}

/** Sesiones' ⋯: what used to sit above the whole list — "Show terminated" and Refresh. */
function sessionsMenuButton(): HTMLElement {
	const more = document.createElement("button");
	more.type = "button";
	more.className = "btn btn-icon sm sgroup-action ssection-menu";
	more.dataset.role = "sessions-menu";
	more.textContent = "⋯";
	more.title = "Sesiones: mostrar terminadas, actualizar";
	more.setAttribute("aria-label", "Opciones de Sesiones");
	more.setAttribute("aria-haspopup", "menu");
	more.addEventListener("click", () => openSessionsMenu(more));
	return more;
}

/**
 * A project's row: a link to its page with its signals (projectSignals.ts),
 * painted by paintProjectRows — in place, so a repaint keeps focus.
 */
function buildProjectRow(projectId: string, name: string): HTMLElement {
	const a = document.createElement("a");
	const route = { projectId };
	a.className = "project-row";
	a.dataset.projectId = projectId;
	a.dataset.role = "project";
	a.dataset.name = name;
	a.href = projectRouteHash(route);
	a.title = `Abrir ${name}`;
	if (currentProject() === projectId) a.setAttribute("aria-current", "page");
	const label = document.createElement("span");
	label.className = "project-row-name";
	label.textContent = name;
	a.appendChild(label);
	a.addEventListener("click", (e) => {
		if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		navigateProject(route);
	});
	return a;
}

/** Each project row's dot, bold and pill; Proyectos folded says what waits in all of them. */
function paintProjectRows(): void {
	let waits = 0;
	for (const a of sessionList.querySelectorAll<HTMLElement>("a.project-row[data-project-id]")) {
		const pid = a.dataset.projectId!;
		// The Manager's row never carries a number (ux-manager §1).
		const sig = isPersonalSpace(pid) ? { ...projectSignals(pid), waits: 0 } : projectSignals(pid);
		waits += sig.waits;
		a.setAttribute("aria-label", `${a.dataset.name ?? ""}${paintProjectSignals(a, sig)}`);
	}
	paintManagerRow();
	const group = sessionList.querySelector<HTMLElement>(`.sgroup[data-group="${PROJECTS_GROUP}"]`);
	const head = group?.querySelector<HTMLElement>(".sgroup-head");
	if (!head) return;
	const folded = group!.classList.contains("collapsed");
	setGroupFlag(
		head,
		folded && waits > 0 ? waits : 0,
		`${waits === 1 ? "Uno te espera" : `${waits} te esperan`} en tus proyectos`,
	);
}

/** The "Sessions" ⋯: the list's own options, through the original controls. */
function openSessionsMenu(opener: HTMLElement): void {
	const showing = showTerminatedToggle.checked;
	openActionMenu({
		title: "Sesiones",
		opener,
		items: [
			{
				id: "terminated",
				label: showing ? "Ocultar terminadas" : "Mostrar terminadas",
				hint: "Incluir las sesiones terminadas para poder restaurarlas",
			},
			{
				id: "refresh",
				label: "Actualizar",
				hint: "Actualizar las sesiones y el uso en vivo",
				enabled: sidebarRefreshBtn?.disabled !== true,
			},
		],
		onPick: (id) => {
			if (id === "terminated") {
				showTerminatedToggle.checked = !showing;
				showTerminatedToggle.dispatchEvent(new Event("change"));
			} else sidebarRefreshBtn?.click();
		},
	});
}

// ── Sidebar tree: collapsible groups ────────────────────────────────────────

/**
 * Which sections this browser keeps collapsed ("~projects", "~agents",
 * "~sessions"; any other stored key — a project id of the old tree — is
 * simply never asked for). A per-viewer convenience, so localStorage is the
 * right place; unreadable storage just means "all expanded".
 */
const COLLAPSED_KEY = "st.sidebarCollapsed";
let collapsedGroups: Set<string> | null = null;

function collapsed(): Set<string> {
	if (collapsedGroups) return collapsedGroups;
	collapsedGroups = new Set();
	try {
		const raw = localStorage.getItem(COLLAPSED_KEY);
		const list: unknown = raw ? JSON.parse(raw) : [];
		if (Array.isArray(list))
			for (const k of list) if (typeof k === "string" && k.startsWith("~")) collapsedGroups.add(k);
	} catch {
		// Private mode / blocked storage / a corrupt value: start expanded.
	}
	return collapsedGroups;
}

/** Logout: the next person on this browser starts with every group open. */
export function forgetSidebarCollapsed(): void {
	collapsedGroups = null;
	try {
		localStorage.removeItem(COLLAPSED_KEY);
	} catch {
		// Nothing was stored then.
	}
}

function setCollapsed(key: string, on: boolean): void {
	const set = collapsed();
	if (on) set.add(key);
	else set.delete(key);
	try {
		localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]));
	} catch {
		// Not persisted: the choice still holds until the page is reloaded.
	}
}

const CHEVRON_PATH = "M6 4l4 4-4 4";

/** Memory use from which the tree row shows it (it is in the tooltip always). */
const USAGE_HOT_PERCENT = 80;

function buildGroup(g: {
	key: string;
	title: string;
	cls: string;
	rows: HTMLElement[];
	/** A control at the heading's end (Proyectos' +, Sesiones' ⋯). */
	head?: HTMLElement;
	empty?: string;
	/** Not read yet: placeholder rows (with `empty` said to a screen reader). */
	loading?: boolean;
}): HTMLElement {
	const isCollapsed = collapsed().has(g.key);
	const section = document.createElement("section");
	section.className = `sgroup ${g.cls}${isCollapsed ? " collapsed" : ""}`;
	section.dataset.group = g.key;
	section.setAttribute("role", "group");
	section.setAttribute("aria-label", g.title);
	const rowsId = `sgroup-rows-${g.key.replace(/[^a-zA-Z0-9-]/g, "_")}`;

	const head = document.createElement("div");
	head.className = "sgroup-head";
	const toggle = document.createElement("button");
	toggle.type = "button";
	toggle.className = "sgroup-toggle";
	toggle.dataset.role = "toggle";
	toggle.setAttribute("aria-expanded", String(!isCollapsed));
	toggle.setAttribute("aria-controls", rowsId);
	toggle.setAttribute("aria-label", `${isCollapsed ? "Desplegar" : "Plegar"} ${g.title}`);
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
	path.setAttribute("d", CHEVRON_PATH);
	svg.appendChild(path);
	toggle.appendChild(svg);
	const flip = () => {
		setCollapsed(g.key, !collapsed().has(g.key));
		renderSessionList();
		// The list was rebuilt: keep the keyboard on the control just used.
		sessionList
			.querySelector<HTMLElement>(`.sgroup[data-group="${CSS.escape(g.key)}"] .sgroup-toggle`)
			?.focus();
	};
	toggle.addEventListener("click", flip);
	head.appendChild(toggle);

	// The whole heading folds the section: the chevron is the Tab stop, this
	// the bigger target.
	const title = document.createElement("button");
	title.type = "button";
	title.className = "sgroup-title";
	title.tabIndex = -1;
	title.setAttribute("aria-hidden", "true");
	title.addEventListener("click", flip);
	const name = document.createElement("span");
	name.className = "sgroup-name";
	name.textContent = g.title;
	title.appendChild(name);
	title.title = g.title;
	head.appendChild(title);

	// No count of rows: numbers are only for what waits for the person (STA-11).
	if (g.head) head.appendChild(g.head);
	section.appendChild(head);

	const rows = document.createElement("div");
	rows.className = "sgroup-rows";
	rows.id = rowsId;
	rows.hidden = isCollapsed;
	if (g.rows.length === 0 && g.loading) {
		rows.setAttribute("aria-busy", "true");
		const said = document.createElement("p");
		said.className = "visually-hidden";
		said.textContent = g.empty ?? "Cargando…";
		rows.appendChild(said);
		for (let i = 0; i < 2; i++) {
			const ph = document.createElement("div");
			ph.className = "sgroup-skeleton";
			ph.setAttribute("aria-hidden", "true");
			rows.appendChild(ph);
		}
	} else if (g.rows.length === 0 && g.empty) {
		const empty = document.createElement("p");
		empty.className = "sgroup-empty";
		empty.textContent = g.empty;
		rows.appendChild(empty);
	}
	for (const r of g.rows) rows.appendChild(r);
	section.appendChild(rows);
	return section;
}

function buildSessionItem(s: SessionInfo): HTMLElement {
	const item = document.createElement("div");
	// Status class on the wrapper mirrors the session-dot rules so CSS
	// can target failed/terminated items uniformly.
	const statusCls = s.status === "terminated" || s.status === "failed" ? ` ${s.status}` : "";
	item.className = `session-item${s.sessionId === activeSessionId ? " active" : ""}${statusCls}`;
	item.dataset.sessionId = s.sessionId;

	// The row itself is a button (keyboard, screen readers): it selects
	// the session. The quick action and the ⋯ menu are siblings, never
	// nested inside it.
	const select = document.createElement("button");
	select.type = "button";
	select.className = "session-select";
	select.dataset.role = "select";
	select.setAttribute("aria-current", String(s.sessionId === activeSessionId));

	// The tree names an ACP agent's row by the agent:
	// its face and "@name" (the same identity as in its chats), ONE indicator
	// — the agent's state — and the session's name in the tooltip and the
	// accessible name. Any other row: the session's status dot and its name.
	const acp = acpEntry(s.sessionId);
	const agentRow = acp !== null;
	if (agentRow) {
		const face = document.createElement("span");
		face.className = "acp-avatar session-avatar";
		// The initial is drawn by CSS (attr()): as text it would be a word of
		// the row's visible label that the accessible name does not start
		// with (WCAG 2.5.3, axe label-content-name-mismatch).
		face.dataset.initial = agentInitial(acp.name);
		face.style.setProperty("--acp-hue", String(agentHue(acp.name)));
		face.setAttribute("aria-hidden", "true");
		// The rail's model (#896 H13): the state's colour as a dot on the face,
		// the state in words on a grey second line.
		const dot = document.createElement("span");
		dot.className = `rail-dot tone-${s.status === "failed" ? "err" : "off"}`;
		face.appendChild(dot);
		select.appendChild(face);
		item.classList.add("session-agent-item");
		select.dataset.sessionName = s.name;
		select.title = s.name;
	} else {
		const dot = document.createElement("span");
		dot.className = `session-dot ${s.status}`;
		dot.setAttribute("aria-hidden", "true");
		select.appendChild(dot);
	}

	const nameCol = document.createElement("span");
	nameCol.className = agentRow ? "session-name-col session-agent-col" : "session-name-col";
	const name = document.createElement("span");
	name.className = agentRow ? "session-name session-agent-tag" : "session-name";
	name.textContent = agentRow ? `@${acp.name}` : s.name;
	nameCol.appendChild(name);
	const meta = document.createElement("span");
	meta.className = "session-meta";
	// CPU / memory are infrastructure detail in the tree — in the row's
	// tooltip, and on the row only when memory runs hot (UX audit N2: they
	// took two of each row's three lines and pushed the agent out of the
	// phone's row).
	if (s.status === "running" && s.usage) {
		const usage = `CPU ${formatCpuCores(s.usage.cpuPercent / 100)} núcleos (${formatCpuPercent(s.usage.cpuPercent)}) · Memoria ${formatBytes(s.usage.memBytes)} (${s.usage.memPercent.toFixed(0)}%)`;
		select.title = `${s.name}\n${usage}`;
		if (s.usage.memPercent >= USAGE_HOT_PERCENT) {
			const hot = document.createElement("span");
			hot.className = "session-usage session-usage-hot";
			hot.textContent = `Memoria ${s.usage.memPercent.toFixed(0)}%`;
			meta.appendChild(hot);
		}
	} else if (s.status !== "running") {
		// The row keeps one short word: the rest is said in the tooltip and
		// the accessible name, never at the cost of the session's name.
		if (s.status === "terminated") select.title = `${s.name}\nTerminada: los archivos se conservan`;
		// The dot's colour alone told stopped / terminated / failed apart.
		// The row's aria-label already says it: this line is for the eye.
		// An agent's row: the word on its second line, the dot on its face.
		const state = document.createElement("span");
		state.className = agentRow
			? `session-state ${s.status} session-agent-line-state tone-${s.status === "failed" ? "err" : "off"}`
			: `session-usage session-state ${s.status}`;
		state.setAttribute("aria-hidden", "true");
		state.textContent =
			s.status === "stopped"
				? "detenida"
				: s.status === "terminated"
					? "terminada"
					: s.status === "failed"
						? "falló · abrí el registro"
						: s.status;
		meta.appendChild(state);
	}
	// The tree's agent row: while its container runs, the agent's state as its
	// second line (paintAgentStatus fills it); a stopped one says "Detenida" above —
	// "runner sin señal" would be noise.
	if (agentRow && s.status === "running") {
		const st = document.createElement("span");
		st.className = "session-agent-status";
		meta.appendChild(st);
	}
	// A space between the row's words: laid out by flex they need none, but
	// the row's text is read as one string (accessible-name checks, copy).
	for (const c of [...meta.children].slice(1)) c.before(" ");
	if (meta.childElementCount > 0) nameCol.append(" ", meta);
	select.appendChild(nameCol);
	// The accessible name: labelSessionRow (also run when an agent's state
	// changes). The agent is one of the row's words ("@handle" and its state).
	select.dataset.status = s.status;
	if (select.title) select.dataset.baseTitle = select.title;
	labelSessionRow(select);
	select.addEventListener("click", () => {
		// A failed session has no workspace: the row opens its log.
		void runSessionAction(s, s.status === "failed" ? "viewLog" : "open");
	});
	item.appendChild(select);
	// A tap on the row's padding between its controls is a tap on the row
	// (select), not a dead zone.
	item.addEventListener("click", (e) => {
		if (e.target === item) select.click();
	});

	const actions = document.createElement("span");
	actions.className = "session-actions";
	// The one obvious next step as a quick button; everything else
	// (incl. terminate / delete, each with its own dialog) in the menu.
	const quick = sessionActions(actionContext(s)).find(
		(a) => a.kind === "primary" || a.id === "stop",
	);
	if (quick?.enabled) {
		const b = document.createElement("button");
		b.type = "button";
		b.className = `session-action-btn ${quick.id === "stop" ? "stop" : "start"}`;
		b.dataset.role = quick.id;
		b.dataset.action = quick.id;
		b.textContent = quick.id === "stop" ? "⏸" : quick.id === "restore" ? "↻" : "▶";
		b.title = quick.label;
		b.setAttribute("aria-label", `${quick.label}: ${s.name}`);
		b.addEventListener("click", () => void runSessionAction(s, quick.id));
		actions.appendChild(b);
	}
	const more = document.createElement("button");
	more.type = "button";
	more.className = "session-menu-btn";
	more.dataset.role = "menu";
	more.textContent = "⋯";
	more.title = "Más acciones";
	more.setAttribute("aria-label", `Más acciones: ${s.name}`);
	more.setAttribute("aria-haspopup", "menu");
	more.addEventListener("click", () => openSessionMenu(s, more));
	actions.appendChild(more);
	item.appendChild(actions);

	return item;
}

// ↑ / ↓ / Home / End move between rows; Enter / Space are the buttons' own.
sessionList.addEventListener("keydown", (e) => {
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
	// Rows inside a collapsed group are not on screen: skip them.
	const rows = [...sessionList.querySelectorAll<HTMLButtonElement>(".session-select")].filter(
		(r) => !r.closest("[hidden]"),
	);
	if (rows.length === 0) return;
	const current = (e.target as HTMLElement).closest<HTMLElement>(".session-item");
	const i = rows.findIndex((r) => r.closest(".session-item") === current);
	const next =
		e.key === "Home"
			? 0
			: e.key === "End"
				? rows.length - 1
				: e.key === "ArrowDown"
					? Math.min(rows.length - 1, i + 1)
					: Math.max(0, i - 1);
	rows[next]?.focus();
	e.preventDefault();
});

// The tab a route asked for while the session's tab list is still
// loading. openSession lands on it once the tabs arrive, so a route that
// supersedes the deep link during the load (tab-2 after tab-1) wins the
// screen the way it already won the address.
let wantedTabId: string | null = null;

export async function openSession(
	sessionId: string,
	opts: { tabId?: string | null; view?: View | null; background?: boolean } = {},
) {
	// The person opened it (a background re-open never does): on the phone's
	// home it leaves the list — the session already open underneath included.
	const leave = opts.background !== true;
	if (activeSessionId === sessionId) {
		if (leave) leaveHome();
		return;
	}
	wantedTabId = opts.tabId ?? null;

	// Tabs stay alive across tab-switch, but are torn down on session-switch.
	disposeAllCurrentTerminals();
	disconnectedTabId = null;

	setActiveSessionId(sessionId);
	renderSessionList();
	const meta = sessions.find((x) => x.sessionId === sessionId);
	const running = meta?.status === "running";
	// The landing view (viewPolicy.ts) — unless the route names one (the
	// router applies it right after). Until it lands (after the tab
	// listing) the view sync must not land a fallback of its own, and a
	// view the person picks meanwhile wins over it.
	const landing = opts.view ? null : landingFor(sessionId, running);
	const choiceAt = choiceGeneration();
	// The pending landing belongs to THIS session (viewSwitch keys it by
	// id): an overlapping open of another session neither ends it early
	// nor is blocked by it, and every exit of this function ends it.
	if (landing !== null) beginLanding(sessionId);
	try {
		// Its synchronous part re-keys the views and writes the address in
		// place (held on the home): the entry that leaves the home goes after.
		const body = openSessionBody(sessionId, meta, running, landing, choiceAt);
		if (leave) leaveHome();
		await body;
	} finally {
		if (landing !== null) endLanding(sessionId);
	}
}

async function openSessionBody(
	sessionId: string,
	meta: SessionInfo | undefined,
	running: boolean,
	landing: View | null,
	choiceAt: number,
): Promise<void> {
	// updateToolbar → syncSessionViews re-keys every view to this session
	// (and may force Files for a stopped one); only then is the address
	// written, in place — selecting a session is not a history entry.
	updateToolbar();
	reflectRoute({ push: false });
	const land = (): boolean => {
		if (landing === null) return true;
		endLanding(sessionId);
		if (activeSessionId !== sessionId) return false;
		// The person chose a view while this was deciding: theirs stands.
		if (choiceGeneration() !== choiceAt) return true;
		landView(landing, { forced: !running });
		return true;
	};

	// Not running → no tmux to list tabs from or attach to, but the
	// workspace is on the host: open straight into the Files view.
	// refreshSessions re-opens it
	// properly once the session is started.
	if (meta && !running) {
		filesOnlySessionId = sessionId;
		if (landing === null) showFilesOnly();
		else land();
		return;
	}
	filesOnlySessionId = null;

	// Capturing `sessionId` guards against a rapid second openSession call
	// clobbering this one — each `await` re-checks identity.
	try {
		const tabs = await listTabs(sessionId);
		if (activeSessionId !== sessionId) return;
		if (!land()) return;
		// Sort by creation order so +-added tabs stay on the right
		// (listTabs returns alphabetical from tmux list-sessions).
		setCurrentTabs(tabs.sort((a, b) => a.createdAt - b.createdAt));
	} catch (err) {
		// Drop back to empty state so the toolbar/container don't linger
		// visible with no tabs.
		if (activeSessionId === sessionId) {
			setActiveSessionId(null);
			// Un-reflect the failed selection so a reload doesn't replay
			// the broken deep link (#419).
			clearRoute();
			setCurrentTabs([]);
			renderSessionList();
			updateToolbar();
		}
		showToast((err as Error).message, true);
		return;
	}

	// Freshly-spawned session legitimately has zero tabs — the container no
	// longer creates one at boot. Render just the + so the user can open
	// their first tab, and keep the terminal pane hidden.
	if (currentTabs.length === 0) {
		renderTabBar();
		return;
	}

	// Render the tab bar BEFORE calling openTab — disposeAllCurrentTerminals()
	// at the top of openSession set #terminal-tabs to display:none, and
	// openTab's own renderTabBar() runs at its tail (after the new pane has
	// been mounted and openTerminalSession's synchronous fitAddon.fit() has
	// already read pane dimensions). Without this pre-render the first auto-
	// opened tab fits at the too-tall geometry of a tab-bar-less layout, the
	// WS opens at that wrong cols/rows (geometry is baked into the upgrade
	// URL — see terminal.ts buildWsUrl), and the backend's attach() / tmux
	// resize-window runs at the wrong size. ResizeObserver corrects xterm
	// locally on the next frame but the backend resize is debounced 100 ms,
	// so the snapshot replay and the first ~100 ms of tmux output land at
	// the wrong row count — visible as a one-row drift where typed input
	// renders below where the prompt actually is, only fixable by a
	// subsequent layout-changing event (sidebar toggle) that bumps tmux
	// into a full repaint at the correct geometry. Subsequent openTab
	// calls (chip clicks, +-add) don't hit this because the tabs row is
	// already laid out by then. openTab's own renderTabBar() at its tail
	// re-runs to mark the active chip — this pre-render just ensures the
	// height is settled.
	renderTabBar();

	// openTab can throw synchronously (openTerminalSession init failure) —
	// openSession is called with `void`, so an unhandled throw here would
	// become an unhandled rejection with no toast and the UI left mid-switch.
	// A route may name the tab to land on (#/sessions/<id>/terminal/<tab>);
	// the latest one asked for during the load wins.
	const asked = wantedTabId;
	wantedTabId = null;
	const wanted = asked && currentTabs.some((t) => t.tabId === asked) ? asked : null;
	try {
		openTab(wanted ?? currentTabs[0]!.tabId);
	} catch (err) {
		if (activeSessionId === sessionId) {
			setActiveSessionId(null);
			setCurrentTabs([]);
			renderSessionList();
			updateToolbar();
		}
		showToast((err as Error).message, true);
	}
}

/**
 * Apply a route from the address bar (#419, UI unification PR 5): on load
 * after the own-session list has loaded, on Back/Forward and on a pasted
 * URL (router.ts → main.ts).
 *
 * Resolution order for the session:
 *   1. Own session → select it (same path as a sidebar click), then the
 *      view and detail the route names.
 *   2. Not own + admin → resolve via the admin list and open the observe
 *      modal (take-control available, exactly the dashboard's path).
 *   3. Anything else → one «No se encontró la sesión» toast and the address
 *      cleared, so a reload does not replay it.
 *
 * No-existence-leak invariant: for a NON-admin, foreign and nonexistent
 * ids take the identical branch — the own-list check is client-side and
 * no probe request is ever made, so the toast can't differ in timing or
 * wording between the two. (For admins the distinction is fine: the
 * admin list already shows every session.)
 */
// Every route application bumps this; a continuation that resumes after
// an await and finds a newer one is stale — even for the same session
// (Back then Forward in quick succession) — and does nothing.
let routeGen = 0;

/**
 * An address that names nothing (an unknown session, `#/garbage`): said,
 * and replaced by what the screen shows — the session still open, written
 * in place, or no address (on a phone, the list) — so screen and bar agree.
 */
function addressNotFound(message: string): void {
	showToast(message, true);
	clearRoute();
	reflectRoute({ push: false });
}

export async function applyRoute(route: Route | null): Promise<void> {
	if (route === null) {
		if (isUnknownAddress()) {
			++routeGen;
			addressNotFound("No se encontró la dirección");
		}
		return;
	}
	const gen = ++routeGen;
	const id = route.sessionId;
	if (id !== activeSessionId) {
		if (sessions.some((s) => s.sessionId === id)) {
			// The address already names the route; opening the session must
			// not rewrite it on the way (its own in-place writes are held).
			beginRouteApply(id);
			try {
				await openSession(id, {
					tabId: route.view === "terminal" ? route.detail : null,
					view: route.view,
				});
			} finally {
				endRouteApply();
			}
			// A newer route landed while this one was opening the session.
			if (gen !== routeGen || activeSessionId !== id) return;
			// No view in the address: the session landed where the policy
			// (v2) or the v1 flow put it, with its writes held above — put
			// that view in the address now, in place.
			if (route.view === null) {
				reflectRoute({ push: false });
				return;
			}
		} else {
			if (isAdmin()) {
				try {
					const rows = await fetchAdminSessions();
					if (gen !== routeGen) return;
					const s = rows.find((r) => r.sessionId === id);
					if (s) {
						if (s.status !== "running") {
							// Mirrors the dashboard, which only offers Observe on
							// running rows — the WS attach needs a live container.
							showToast(`La sesión «${s.name}» no está en marcha: no hay nada que observar`, true);
							return;
						}
						// Same target shape as the dashboard's openAdminObserve
						// (#admin-operate 4/4): observe first, take-control offered.
						void openObserveModalFor({
							sessionId: s.sessionId,
							name: s.name,
							ownerUsername: s.ownerUsername,
							canOperate: true,
							canReconnect: async () =>
								(await fetchAdminSessions()).some(
									(x) => x.sessionId === s.sessionId && x.status === "running",
								),
						});
						return;
					}
				} catch {
					// Admin-list fetch failed (transient) — fall through to the
					// generic toast rather than surfacing a scarier error for
					// what is just a navigation.
				}
			}
			if (gen !== routeGen) return;
			// Nothing is known yet (the first list request failed): keep the
			// address — the session may well exist — and let the next
			// successful load apply the route. "Not found" is only a verdict
			// over a list that did load.
			if (!listLoaded && sessions.length === 0) return;
			addressNotFound("No se encontró la sesión");
			return;
		}
	}
	applyRouteView(route.view, route.detail);
}

// The terminal's route detail is the active tab. Switching tabs updates
// the address in place (openTab), never as a history entry.
registerRouteDetail("terminal", {
	current: () => currentActiveTabId,
	apply: (tabId) => {
		if (tabId === null || tabId === currentActiveTabId) return;
		if (!currentTabs.some((t) => t.tabId === tabId)) {
			// Not listed yet: openSession lands on it when the list arrives.
			if (currentTabs.length === 0) wantedTabId = tabId;
			return;
		}
		try {
			openTab(tabId);
		} catch (err) {
			showToast((err as Error).message, true);
		}
	},
});

export function updateToolbar() {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s) {
		terminalToolbar.style.display = "none";
		terminalTabs.style.display = "none";
		terminalContainer.style.display = "none";
		emptyState.style.display = "flex";
		markOverviewRow();
		terminalStateEl.hidden = true;
		terminalStateEl.replaceChildren();
		updateTerminalControls();
		syncSessionViews();
		return;
	}
	terminalToolbar.style.display = "flex";
	// #terminal-tabs and #terminal-container are flipped to visible only
	// by renderTabBar/openTab — avoids an empty-bar flash before listTabs
	// resolves.
	emptyState.style.display = "none";
	paintBarIdentity();
	// Refresh the mobile header context pill — its label tracks the
	// active session/tab, and visibility flips on/off here.
	updateTerminalControls();
	syncSessionViews();
	renderTerminalState();
}

/**
 * The bar's identity zone (UX iter3 §2): the session's name and its state —
 * or, for an ACP agent's session (E), "@agent" in its colour, the agent's
 * state as the chip (the sidebar's words, #703) and "sesión X · proyecto ↗"
 * (wide screens). What it holds depends on the KIND of session, never on
 * the view, and it stays one line: the bar's height is part of the
 * terminal's box (a different height would resize tmux on a view switch).
 */
function paintBarIdentity(): void {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s) return;
	terminalToolbar.dataset.sessionName = s.name;
	const acp = acpEntry(s.sessionId);
	terminalToolbar.classList.toggle("bar-agent", acp !== null);
	// A running session whose terminal gave up reads "disconnected" until
	// a pane is attached again (Reconnect) — the server-side status alone
	// would say "running" over an empty area.
	const badge =
		s.status === "running" && disconnectedTabId !== null && currentActiveTabId === null
			? "disconnected"
			: s.status;
	if (!acp) {
		terminalSessionName.textContent = s.name;
		nameFloor(terminalSessionName);
		// A long name shows with an ellipsis (terminal.css): the full one on hover.
		terminalSessionName.title = s.name;
		terminalSessionName.style.removeProperty("--acp-hue");
		if (terminalSessionSub) terminalSessionSub.hidden = true;
		setStatusBadge(badge);
		terminalStatusBadge.removeAttribute("title");
		return;
	}
	// The Manager by its name, never its id (spec-8b1a §4).
	const who = isManagerAgent(acp.name) ? managerLabel() : `@${acp.name}`;
	terminalSessionName.textContent = who;
	nameFloor(terminalSessionName);
	terminalSessionName.title = `${who} — sesión ${s.name}`;
	terminalSessionName.style.setProperty("--acp-hue", String(agentHue(acp.name)));
	if (s.status === "running" && badge === "running") {
		const st = sidebarAgentStatus(acp, acpAgentsReadAt(), startedAt(s.sessionId));
		terminalStatusBadge.textContent = st.word;
		terminalStatusBadge.className = `chip tone-${st.tone}${st.asks ? " asks" : ""}`;
		terminalStatusBadge.title = `Agente: ${st.label}`;
	} else {
		setStatusBadge(badge);
		terminalStatusBadge.removeAttribute("title");
	}
	if (!terminalSessionSub) return;
	const project = acp.projectId ? projects().find((p) => p.projectId === acp.projectId) : null;
	// The session's name gives way (ellipsis), never the project's link.
	const session = document.createElement("span");
	session.className = "terminal-session-sub-name";
	session.textContent = `sesión ${s.name}`;
	const parts: Array<string | HTMLElement> = [session];
	if (project) {
		const a = document.createElement("a");
		a.href = projectRouteHash({ projectId: project.projectId });
		a.textContent = `${project.name} ↗`;
		a.title = `Abrir el proyecto: ${project.name}`;
		a.addEventListener("click", (e) => {
			if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
			e.preventDefault();
			navigateProject({ projectId: project.projectId });
		});
		parts.push(" · ", a);
	}
	terminalSessionSub.replaceChildren(...parts);
	terminalSessionSub.hidden = false;
}

/**
 * The title keeps at least 8 characters before anything else gives way —
 * but a floor must not WIDEN a shorter name ("docs" would push the rest
 * right): min(8ch, its own length), terminal.css `--name-ch`.
 */
function nameFloor(name: HTMLElement): void {
	name.style.setProperty("--name-ch", `${[...(name.textContent ?? "")].length}ch`);
}

// ── Tabs within the active session ──────────────────────────────────────────

/**
 * The plain-renderer notice speaks of the terminal: over Files or Git (a
 * session opened there, its terminal attaching underneath) it would talk
 * about something the person is not looking at (#413). It waits for the
 * terminal's first showing and is said then, once.
 */
let rendererNotice: string | null = null;
function noteRendererFallback(msg: string): void {
	if (getView() === "terminal") showToast(msg);
	else rendererNotice = msg;
}
onViewChange((next) => {
	if (next !== "terminal" || rendererNotice === null) return;
	showToast(rendererNotice);
	rendererNotice = null;
});

export function renderTabBar() {
	const active = document.activeElement;
	const focusedTab =
		active instanceof HTMLElement && terminalTabs.contains(active)
			? active.closest<HTMLElement>(".tab-chip")?.dataset.tabId
			: undefined;
	tabStrip.replaceChildren();
	if (!activeSessionId) {
		terminalTabs.style.display = "none";
		renderTerminalState();
		return;
	}
	// Render even at currentTabs.length === 0 so the + button is reachable
	// — a brand-new session starts with no tabs and the user opens the
	// first one from here.
	terminalTabs.style.display = "flex";
	// A toolbar, not a tablist: a tablist may own only tabs (axe
	// `aria-required-children`, critical — UX audit A2), and each chip's ×
	// and the + live in this row too. Hiding them from assistive tech would
	// leave a phone's screen reader no way to close a tab; a toolbar of
	// buttons says what is here, with the same ← / → roving focus.
	tabStrip.setAttribute("role", "toolbar");
	tabStrip.setAttribute("aria-label", "Pestañas de la terminal");

	for (const tab of currentTabs) {
		const chip = document.createElement("div");
		const badge = badgeFor(tab.tabId);
		const isActive = tab.tabId === currentActiveTabId;
		chip.className = `tab-chip${isActive ? " active" : ""}${badge ? ` activity-${badge}` : ""}`;
		chip.dataset.tabId = tab.tabId;

		// The chip's button is the tab (keyboard, screen readers); the close
		// button sits beside it, never inside it.
		const select = document.createElement("button");
		select.type = "button";
		select.className = "tab-chip-btn";
		select.setAttribute("aria-pressed", String(isActive));
		select.setAttribute("aria-keyshortcuts", "Delete");
		select.tabIndex = isActive || (currentActiveTabId === null && tab === currentTabs[0]) ? 0 : -1;
		select.title = tab.label;
		const label = document.createElement("span");
		label.className = "tab-chip-label";
		label.textContent = tab.label;
		select.appendChild(label);
		select.addEventListener("click", () => {
			// Click handlers eat synchronous throws — surface them as
			// a toast instead of letting the UI silently revert.
			try {
				openTab(tab.tabId);
			} catch (err) {
				showToast((err as Error).message, true);
			}
		});
		chip.appendChild(select);

		const close = document.createElement("button");
		close.type = "button";
		close.className = "tab-close";
		close.textContent = "×";
		close.title = "Cerrar la pestaña";
		close.setAttribute("aria-label", `Cerrar la pestaña ${tab.label}`);
		close.disabled = closingTabs.has(tab.tabId);
		close.addEventListener("click", () => {
			void closeTab(tab.tabId, close);
		});
		chip.appendChild(close);
		tabStrip.appendChild(chip);
	}

	const addBtn = document.createElement("button");
	addBtn.id = "tab-add";
	addBtn.type = "button";
	addBtn.textContent = "+";
	addBtn.title = "Abrir una pestaña nueva (corre sus procesos aparte; al cerrarla reciben SIGHUP)";
	addBtn.setAttribute("aria-label", "Abrir una pestaña nueva");
	addBtn.addEventListener("click", () => void addTab(addBtn));
	tabStrip.appendChild(addBtn);
	if (focusedTab !== undefined) {
		terminalTabs
			.querySelector<HTMLElement>(
				`.tab-chip[data-tab-id="${CSS.escape(focusedTab)}"] .tab-chip-btn`,
			)
			?.focus();
	}
	// Insert (+) and the key bar follow whether a terminal is active —
	// refresh every time the bar is rebuilt rather than in every caller of
	// openTab/addTab/closeTab.
	updateTerminalControls();
	renderTerminalState();
}

// ← / → / Home / End move between tabs (WAI-ARIA toolbar, manual activation:
// Enter / Space on the focused tab opens it).
terminalTabs.addEventListener("keydown", (e) => {
	// Delete on a tab closes it: the same path as its ×.
	if (e.key === "Delete" && e.target instanceof HTMLElement && e.target.matches(".tab-chip-btn")) {
		e.target.closest(".tab-chip")?.querySelector<HTMLButtonElement>(".tab-close")?.click();
		e.preventDefault();
		return;
	}
	if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
	const tabs = [...terminalTabs.querySelectorAll<HTMLButtonElement>(".tab-chip-btn")];
	if (tabs.length === 0) return;
	const i = tabs.findIndex(
		(b) => b === document.activeElement || b.contains(document.activeElement),
	);
	const next =
		e.key === "Home"
			? 0
			: e.key === "End"
				? tabs.length - 1
				: e.key === "ArrowRight"
					? (i + 1) % tabs.length
					: (i - 1 + tabs.length) % tabs.length;
	tabs[next]?.focus();
	e.preventDefault();
});

// Targeted repaint of one chip's activity badge (#359) — output streams
// per-chunk, so rebuilding the whole bar on every state flip would churn
// DOM for nothing when only a class pair changes.
function updateChipBadge(tabId: string) {
	const chip = terminalTabs.querySelector(`.tab-chip[data-tab-id="${CSS.escape(tabId)}"]`);
	if (!chip) return;
	const badge = badgeFor(tabId);
	chip.classList.toggle("activity-output", badge === "output");
	chip.classList.toggle("activity-bell", badge === "bell");
}

/**
 * Show the Terminal on one of the active session's tabs (a tab created for
 * the person, e.g. ACP "Conectar cuenta"). The Terminal is shown in every
 * case; the tab is switched only when it is one of the session's tabs.
 */
function showTerminalTab(tabId: string): void {
	setView("terminal");
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s || s.status !== "running") return;
	if (!currentTabs.some((t) => t.tabId === tabId)) return;
	try {
		openTab(tabId);
	} catch (err) {
		showToast((err as Error).message, true);
	}
}

function openTab(tabId: string) {
	if (!activeSessionId) return;
	if (tabId === currentActiveTabId) return;
	if (!currentTabs.some((t) => t.tabId === tabId)) return;

	// Only spin up a terminal for a running session — matches the sidebar.
	// Treat a missing sessions[] entry as not-running too; if the list is
	// stale or the session was deleted externally, attaching would just
	// fail via the WS and leave a blank pane mounted as the active tab.
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	if (!s || s.status !== "running") {
		showToast("La sesión no está en marcha: ponela en marcha primero", true);
		return;
	}

	// Capture the previously-active tab before stripping .active so we can
	// restore the UI if openTerminalSession throws below — otherwise the
	// prev pane stays invisible AND the `tabId === currentActiveTabId`
	// guard above prevents the user from re-clicking its chip.
	const prevActiveTabId = currentActiveTabId;
	if (currentActiveTabId) {
		currentTerminals.get(currentActiveTabId)?.pane.classList.remove("active");
	}

	// Lazily spin up the xterm+WS; re-opens of the same tab just toggle
	// .active without reconnecting.
	let entry = currentTerminals.get(tabId);
	if (!entry) {
		const pane = document.createElement("div");
		// `active` from creation, and the parent flipped to display:block
		// BEFORE openTerminalSession runs. xterm's fit() inside that call
		// is synchronous and reads container.clientWidth/Height — if the
		// pane is still inside a display:none subtree it sees 0, falls
		// back to the 80x24 default, and the WS opens at that bogus
		// geometry. tmux then attaches/resumes at 80x24 and the visible
		// terminal shows mis-columned output until the next resize event
		// (sidebar toggle, viewport change) bumps it to real cols/rows.
		pane.className = "tab-pane active";
		pane.dataset.tabId = tabId;
		terminalContainer.appendChild(pane);
		terminalContainer.style.display = "block";

		// Capture the sessionId for this terminal — if the user switches
		// sessions while this WS is closing, `onStatus("disconnected")`
		// mustn't write to whatever session happens to be active *now*.
		const ownSessionId = activeSessionId;
		try {
			const term = openTerminalSession({
				container: pane,
				sessionId: ownSessionId,
				tabId,
				// Sticky-Ctrl from the mobile key bar. One shared transform
				// across every tab — the armed state lives in keyBar.ts (the
				// bar is a global widget), so whichever tab receives the next
				// keystroke consumes the same state the button displays.
				transformInput: transformKeyInput,
				// Auto-reconnect probe (#356): consulted before each retry so
				// a session stopped from another device doesn't get hammered
				// with doomed attach attempts (the backend has no "stopped"
				// close code — the exec stream just ends). A thrown probe is
				// treated as inconclusive by terminal.ts (keep retrying) —
				// during a Tunnel blip REST is as dead as the WS, and only a
				// definitive "not running" should abort the loop.
				canReconnect: async () => (await getSession(ownSessionId)).status === "running",
				onOutput: (data: string) => {
					// Session guard mirrors onStatus/onError: a chunk draining
					// from a torn-down tab after a session switch must not
					// badge whatever chip happens to hold this tabId now.
					if (activeSessionId !== ownSessionId) return;
					if (recordOutput(tabId, data, tabId === currentActiveTabId)) {
						updateChipBadge(tabId);
					}
				},
				onStatus: (status: SessionStatus) => {
					if (activeSessionId !== ownSessionId) return;

					if (status === "disconnected") {
						// "disconnected" is a frontend-only synthetic state
						// fired by ws.onclose — the backend never sends it.
						// Writing it into s.status casts an out-of-type value
						// into SessionInfo.status (typed only as
						// "running"|"stopped"|"terminated") and used to brick
						// the session on any transient WS drop (Cloudflare
						// Tunnel idle timeout ≈100 s, JWT refresh, network
						// blip):
						//   - the sidebar click handler matches neither
						//     "running" nor "stopped" → clicking the session
						//     became a silent no-op. Users reported this as
						//     "my tab went invalid when I came back to the
						//     session" — it's the session, not the tab.
						//   - openTab's `status !== "running"` guard refused
						//     to attach on a perfectly healthy backend.
						//
						// Leave s.status alone; pull the authoritative status
						// with refreshSessions() so the sidebar reflects
						// whatever the backend actually says. Also tear down
						// the dead terminal for this tab so a later click on
						// its chip recreates a fresh WebSocket instead of
						// re-activating a frozen pane. The tab itself stays
						// in currentTabs (still a valid tmux session on the
						// backend) so it remains reachable from the tab bar.
						const entry = currentTerminals.get(tabId);
						if (entry) {
							// queueMicrotask so we don't dispose xterm
							// synchronously inside its own ws.onclose
							// callback chain.
							queueMicrotask(() => {
								const latest = currentTerminals.get(tabId);
								if (!latest || latest !== entry) return;
								latest.term.dispose();
								latest.pane.remove();
								currentTerminals.delete(tabId);
								if (currentActiveTabId === tabId) {
									setCurrentActiveTabId(null);
									disconnectedTabId = tabId;
									terminalContainer.style.display = "none";
									// refreshSessions() below will eventually round-trip
									// and call updateToolbar(), but until that resolves
									// the toolbar still shows the session name + status
									// badge with no terminal beneath it. Match the rest
									// of the codebase (closeTab, openSession's error
									// paths) by syncing the toolbar to the new state
									// synchronously — if the session was meanwhile
									// dropped from sessions[] (rare, but possible if
									// refreshSessions raced ahead), the empty-state
									// panel takes over instead of an orphan toolbar.
									updateToolbar();
								}
								renderTabBar();
							});
						}
						void refreshSessions();
						return;
					}

					if (status === "reconnecting") {
						// Synthetic frontend-only state like "disconnected"
						// above: fired while terminal.ts retries a dropped WS
						// with backoff (#356). Badge-only — it must never land
						// in s.status (same out-of-type footgun documented on
						// the disconnected branch), and the terminal for this
						// tab is deliberately NOT torn down: the retry loop
						// owns the socket, and a successful re-attach repaints
						// in place. Only the active tab may repaint the shared
						// badge (same rule as the backend-status path below).
						if (tabId !== currentActiveTabId) return;
						setStatusBadge("reconnecting");
						return;
					}

					// Backend-sourced status ("running" on attach). Only the
					// active tab drives the shared session badge — a background
					// tab's signal must not override the foreground view.
					if (tabId !== currentActiveTabId) return;
					const s = sessions.find((x) => x.sessionId === ownSessionId);
					if (s) s.status = status;
					updateToolbar();
					renderSessionList();
				},
				onError: (msg: string) => {
					// Same identity guard as onStatus: background tabs
					// and post-session-switch WS errors must not surface
					// toasts attributed to whatever session is current now.
					if (activeSessionId !== ownSessionId) return;
					showToast(msg, true);
				},
				onRendererFallback: (msg: string) => {
					// Only when the GPU renderer is not coming back (terminal.ts
					// recovers a lost context by itself and says nothing). Once
					// per tab, informational: the terminal still works.
					noteRendererFallback(msg);
				},
				onCopy: (ok: boolean) => {
					// Identity guards mirror onStatus / onError above:
					// session match prevents stale toasts from a
					// torn-down tab in a different session, and active-tab
					// match prevents a background tab in the SAME session
					// from toasting against whatever pane the user is
					// currently looking at.
					if (activeSessionId !== ownSessionId) return;
					if (tabId !== currentActiveTabId) return;
					if (ok) {
						// Success chip is intentionally brief (1.2s vs the
						// 4s error toast) — auto-copy fires on every
						// selection-finalise, and originally the design
						// rationale for failure-only was "matches native
						// Cmd-C feel". Field reports showed users with no
						// signal that the copy happened didn't trust the
						// mechanism — the short chip is the smallest
						// addition that confirms without spamming. The
						// chip is unconditional rather than first-time-
						// only because the auto-copy path is genuinely
						// invisible (no Cmd-C kinaesthetic feedback,
						// selection stays highlighted as terminals do)
						// and a one-time confirmation would leave power
						// users wondering "did that one copy too?".
						showCopySuccessToast();
					} else {
						showToast("No se pudo copiar: ¿falta el permiso del portapapeles?", true);
					}
				},
				isActive: () => activeSessionId === ownSessionId && tabId === currentActiveTabId,
			});
			entry = { pane, term };
			currentTerminals.set(tabId, entry);
			maybeInjectSelectionHint(pane);
		} catch (err) {
			pane.remove();
			if (prevActiveTabId) {
				currentTerminals.get(prevActiveTabId)?.pane.classList.add("active");
			} else {
				// We just flipped terminalContainer to display:block to host
				// the new pane; with no prev pane to swap back to and our
				// pane removed, leaving display:block would render an empty
				// dark box. Revert.
				terminalContainer.style.display = "none";
			}
			throw err;
		}
	}

	entry.pane.classList.add("active");
	terminalContainer.style.display = "block";
	setCurrentActiveTabId(tabId);
	// After the active id moves: the retry only runs for the active tab.
	entry.term.retryRenderer();
	disconnectedTabId = null;
	updateToolbar();
	reflectRoute({ push: false });
	// Activation acknowledges the pending activity — the user is now
	// looking at whatever rang/streamed. renderTabBar() below repaints
	// the chip from the cleared state.
	clearBadge(tabId);
	renderTabBar();
}

// A tab another module created on the server (ACP "Conectar cuenta": the
// adapter's login command): re-read the tab list and show that tab.
if (typeof window !== "undefined")
	window.addEventListener("st:open-terminal-tab", (e) => {
		const { sessionId, tabId } = (e as CustomEvent<{ sessionId: string; tabId: string }>).detail;
		if (sessionId !== activeSessionId) return;
		void listTabs(sessionId)
			.then((tabs) => {
				if (activeSessionId !== sessionId) return;
				setCurrentTabs(tabs.sort((a, b) => a.createdAt - b.createdAt));
				renderTabBar();
				showTerminalTab(tabId);
			})
			.catch((err) => showToast((err as Error).message, true));
	});

async function addTab(triggeredBy?: HTMLButtonElement) {
	if (!activeSessionId) return;
	const sessionId = activeSessionId;
	const sessionName =
		sessions.find((x) => x.sessionId === sessionId)?.name ?? sessionId.slice(0, 8);
	// Pre-check: don't create a backend tab we can't attach to. Matches
	// openTab's own guard so this short-circuits before the POST. Treat
	// "session missing from local list" as not-running too, matching both
	// openTab and the post-check below.
	const statusBefore = sessions.find((x) => x.sessionId === sessionId)?.status;
	if (!statusBefore || statusBefore !== "running") {
		showToast("La sesión no está en marcha: ponela en marcha primero", true);
		return;
	}
	if (triggeredBy) triggeredBy.disabled = true;
	try {
		// Default label: smallest "Pestaña N" not already in use. Using
		// `currentTabs.length + 1` would collide after a middle tab
		// was closed (e.g. [Pestaña 1, Pestaña 3] + add → another "Pestaña 3").
		const tab = await createTab(sessionId, nextDefaultLabel());
		if (activeSessionId !== sessionId) {
			// User switched away before the POST resolved. The backend tab
			// exists but was never shown; clean it up so it doesn't resurface
			// on the next listTabs for that session. Fire-and-forget, but if
			// the cleanup fails surface a toast — include the owning session
			// name so the user knows WHICH session has the orphan, not just
			// whichever session happens to be active now.
			void deleteTab(sessionId, tab.tabId).catch((err) => {
				console.warn(`[tabs] orphan cleanup failed for ${tab.tabId}:`, err);
				showToast(
					`Quedó una pestaña huérfana en «${sessionName}»: ${(err as Error).message}`,
					true,
				);
			});
			return;
		}
		// Post-check: session may have stopped during the POST round-trip.
		// openTab returns early (silent toast + return) on non-running
		// sessions, which would otherwise leave us with currentTabs and
		// a backend tab both pointing at an unattachable tmux session.
		const statusAfter = sessions.find((x) => x.sessionId === sessionId)?.status;
		if (!statusAfter || statusAfter !== "running") {
			void deleteTab(sessionId, tab.tabId).catch((err) => {
				console.warn(`[tabs] post-stop cleanup failed for ${tab.tabId}:`, err);
				showToast(
					`Quedó una pestaña huérfana en «${sessionName}»: ${(err as Error).message}`,
					true,
				);
			});
			showToast("La sesión se detuvo: se descartó la pestaña", true);
			return;
		}
		currentTabs.push(tab);
		try {
			openTab(tab.tabId);
		} catch (err) {
			// Roll back the push so the chip doesn't linger pointing at a
			// tab with no currentTerminals entry, and clean up the backend
			// tab fire-and-forget since it was never actually shown.
			setCurrentTabs(currentTabs.filter((t) => t.tabId !== tab.tabId));
			void deleteTab(sessionId, tab.tabId).catch((cleanupErr) => {
				console.warn(`[tabs] rollback cleanup failed for ${tab.tabId}:`, cleanupErr);
				showToast(
					`Quedó una pestaña huérfana en «${sessionName}»: ${(cleanupErr as Error).message}`,
					true,
				);
			});
			renderTabBar();
			throw err;
		}
	} catch (err) {
		showToast((err as Error).message, true);
	} finally {
		// The inner-catch renderTabBar() rebuilds the + button, so the
		// original triggeredBy may be detached by the time we get here.
		if (triggeredBy?.isConnected) triggeredBy.disabled = false;
	}
}

function nextDefaultLabel(): string {
	const used = new Set(currentTabs.map((t) => t.label));
	let n = 1;
	// Tabs created before the labels were in Spanish keep "Tab N" (the label
	// is stored server-side), so a number either one holds is taken: a
	// session with [Tab 1] gets "Pestaña 2", never a second "1".
	while (used.has(`Pestaña ${n}`) || used.has(`Tab ${n}`)) n++;
	return `Pestaña ${n}`;
}

async function closeTab(tabId: string, triggeredBy?: HTMLButtonElement) {
	if (!activeSessionId) return;
	const sessionId = activeSessionId;
	if (closingTabs.has(tabId)) return; // duplicate invocation for same tab
	const tabLabel = currentTabs.find((t) => t.tabId === tabId)?.label ?? tabId;
	const ok = await confirmDialog({
		title: "Cerrar la pestaña",
		message: `¿Cerrar la pestaña «${tabLabel}»?\n\nSe termina todo proceso que corra en esta pestaña (SIGHUP).`,
		confirmLabel: "Cerrar la pestaña",
		danger: true,
	});
	// The session may have switched while the question was open.
	if (!ok || activeSessionId !== sessionId || closingTabs.has(tabId)) return;
	closingTabs.add(tabId);
	// Re-render so sibling chips' × reflects the in-flight close (their
	// disabled state mirrors the same guard).
	renderTabBar();
	if (triggeredBy) triggeredBy.disabled = true;

	try {
		await deleteTab(sessionId, tabId);
	} catch (err) {
		// 404 means the backend already lost the tab (e.g. tmux server died).
		// Drop the stale chip from the UI rather than leaving the user stuck
		// with an unremovable phantom tab.
		if (err instanceof TabNotFoundError) {
			// fall through to the success path below
		} else {
			closingTabs.delete(tabId);
			renderTabBar();
			showToast((err as Error).message, true);
			if (triggeredBy?.isConnected) triggeredBy.disabled = false;
			return;
		}
	}
	closingTabs.delete(tabId);
	// Stale-session guard: renderTabBar() below rebuilds chips anyway, so
	// the old `triggeredBy` becomes detached — no need to re-enable it.
	if (activeSessionId !== sessionId) return;

	const closedIndex = currentTabs.findIndex((t) => t.tabId === tabId);
	const entry = currentTerminals.get(tabId);
	if (entry) {
		entry.term.dispose();
		entry.pane.remove();
		currentTerminals.delete(tabId);
	}
	setCurrentTabs(currentTabs.filter((t) => t.tabId !== tabId));
	clearBadge(tabId);

	if (currentActiveTabId === tabId) {
		setCurrentActiveTabId(null);
		// Nearest surviving neighbour: what was at the same index is now
		// the next sibling; clamp to the new last tab when we closed the
		// rightmost one. If the tab wasn't in currentTabs at findIndex
		// time (state drifted from under us), fall back to index 0.
		const s = sessions.find((x) => x.sessionId === activeSessionId);
		if (currentTabs.length > 0 && s?.status === "running") {
			const idx = closedIndex < 0 ? 0 : Math.min(closedIndex, currentTabs.length - 1);
			const next = currentTabs[idx];
			if (next) {
				// closeTab runs as `void`, so a sync throw from openTab
				// (openTerminalSession init failure) would be swallowed.
				// openTab's own prevActiveTabId restore is a no-op here
				// since the prev tab was just removed — recover directly.
				try {
					openTab(next.tabId);
					return;
				} catch (err) {
					// Spell out the connection — the user sees a blank
					// panel otherwise with no hint why.
					showToast(`No se pudo pasar a «${next.label}»: ${(err as Error).message}`, true);
					terminalContainer.style.display = "none";
					renderTabBar();
					return;
				}
			}
		}
		// No running sibling to switch to — hide the container so we
		// don't leave an empty block sitting where the terminal was.
		terminalContainer.style.display = "none";
	}
	renderTabBar();
}
