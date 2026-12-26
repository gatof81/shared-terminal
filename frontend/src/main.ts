/**
 * main.ts — Application entry point.
 *
 * Handles auth flow (login/register), session management sidebar,
 * and terminal panel lifecycle.
 */

// Side-effect import: Vite bundles and injects this stylesheet. Kept as the
// first import so rules land in the document before any module-side DOM
// manipulation, minimising FOUC.
import "./styles/index.css";

// Modules that register their dialogs and buttons on load; nothing else
// imports them by name (the dialog stack in components/dialog.ts owns
// Escape, focus and backdrop clicks for all of them).
import "./actions.js";
import { openAdminModal } from "./admin.js";
import {
	AuthStatusError,
	checkAuthStatus,
	InviteRequiredError,
	isAdmin,
	isLead,
	isLoggedIn,
	login,
	logout,
	logoutAll,
	register,
	SESSION_EXPIRED_EVENT,
	type SessionInfo,
	type Tab,
} from "./api.js";
// Overlay views register themselves with viewSwitch on load; nothing
// else imports them by name, so the side-effect imports keep them in.
import "./acpSettings.js";
import "./filesView.js";
import "./gitView.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { confirmDialog, escapeHandledByDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import {
	mountConnectionBar,
	noteServerRead,
	noteServerStalled,
	serverMissing,
} from "./connectionBar.js";
import { openInvitesModal } from "./invites.js";
import { initKeyBar, updateKeyBarVisibility } from "./keyBar.js";
import {
	clearSidebarObservables,
	closeObserveModal,
	openMyGroupsModal,
	refreshSidebarObservables,
	renderSidebarObservables,
} from "./myGroups.js";
import { applyResourceCapsToForm, openTemplatesModal } from "./newSession.js";
import "./paste.js";
import "./ports.js";
import { openInbox } from "./acpInbox.js";
import { applyHomeScreen, homeScreenControl } from "./homeScreen.js";
import { openNotifications, resetNotifications } from "./notificationsDialog.js";
import { resetProjects, startProjects } from "./projectsView.js";
import { getPushToggleState, type PushToggleState, registerServiceWorker } from "./push.js";
import {
	appRouteHash,
	homeShown,
	onAddressWrite,
	onRoute,
	readRoute,
	start as startRouter,
} from "./router.js";
import { initTerminalSearch } from "./searchBar.js";
import { resetSearch, startSearch } from "./searchDialog.js";
import {
	applyRoute,
	forgetSidebarCollapsed,
	invalidateSessionList,
	openSession,
	refreshSessions,
	renderSessionList,
	sessionListLoaded,
	updateToolbar,
} from "./sessionCore.js";
import { readStored, writeStored } from "./storage.js";
import { clearAllBadges } from "./tabActivity.js";
import { resetTabTitle, setTitleParts } from "./tabTitle.js";
import type { TerminalSession } from "./terminal.js";
import { textSizeControl } from "./textSize.js";
import { getView, isOverlayActive, onViewChange } from "./viewSwitch.js";

// ── DOM refs ────────────────────────────────────────────────────────────────

const authView = document.getElementById("auth-view")!;
const appView = document.getElementById("app-view")!;
const authForm = document.getElementById("auth-form") as HTMLFormElement;
const authTitle = document.getElementById("auth-title")!;
const authToggle = document.getElementById("auth-toggle")!;
const authError = document.getElementById("auth-error")!;
const authUsername = document.getElementById("auth-username") as HTMLInputElement;
const authPassword = document.getElementById("auth-password") as HTMLInputElement;
const authInviteCode = document.getElementById("auth-invite-code") as HTMLInputElement;
const authRetryBtn = document.getElementById("auth-retry") as HTMLButtonElement;
const authSubmitBtn = document.getElementById("auth-submit") as HTMLButtonElement;

const userDisplay = document.getElementById("user-display")!;
const sidebarUserDisplay = document.getElementById("sidebar-user-display")!;

const sessionList = document.getElementById("session-list")!;
const showTerminatedToggle = document.getElementById("show-terminated-toggle") as HTMLInputElement;
const sidebarRefreshBtn = document.getElementById("sidebar-refresh-btn") as HTMLButtonElement;
const mainEl = document.querySelector("main")!;
mountConnectionBar(mainEl);
const sidebarEl = document.getElementById("sidebar")!;
const sidebarToggleBtn = document.getElementById("sidebar-toggle") as HTMLButtonElement;
const sidebarBackdrop = document.getElementById("sidebar-backdrop")!;

const terminalTabs = document.getElementById("terminal-tabs")!;
const terminalContainer = document.getElementById("terminal-container")!;
const fontSizeBtn = document.getElementById("font-size-btn") as HTMLButtonElement;
// actions.ts owns the (+) menu; main.ts only toggles the button's visibility.
const actionsBtn = document.getElementById("actions-btn") as HTMLButtonElement;

// ── Session bar placement ───────────────────────────────────────────────────
// On a phone the session bar shares the header's line (☰ · name · view tabs
// · ⋯ · user); on a wide screen it sits on top of #terminal-area. The
// element is MOVED, not cloned, so every module keeps its references, and
// only when the breakpoint is crossed. viewSwitch.positionOverlays knows the
// overlays then start at the top of #terminal-area; mobile.css styles it
// there as `header #terminal-toolbar`.
{
	const toolbar = document.getElementById("terminal-toolbar")!;
	const header = document.querySelector("header")!;
	const area = document.getElementById("terminal-area")!;
	const tabs = document.getElementById("terminal-tabs")!;
	const toggle = document.getElementById("sidebar-toggle")!;
	const narrow = window.matchMedia("(max-width: 768px)");
	const place = () => {
		if (narrow.matches) {
			if (toolbar.parentElement !== header) toggle.insertAdjacentElement("afterend", toolbar);
		} else if (toolbar.parentElement !== area) {
			area.insertBefore(toolbar, tabs);
		}
	};
	place();
	narrow.addEventListener("change", place);
}

// ── Viewport height ─────────────────────────────────────────────────────────
// iOS Safari's soft keyboard overlays the layout viewport without resizing
// it, so `100dvh` on <body> leaves the terminal partially behind the
// keyboard. VisualViewport fires resize events as the keyboard opens/closes
// and as the URL bar shows/hides — we mirror its height into --app-vh so the
// xterm host container refits to the space actually visible to the user.
//
// The document itself must never stay scrolled. With the keyboard up the
// layout viewport keeps its full height while the visual one shrinks, so
// the document can still scroll by the difference — and iOS Safari does
// scroll it, by exactly the keyboard's height, to reveal the focused field
// (on-device log, #761: scrollY 279 = 673 − 394, every inner box at 0, our
// layout already 394 px tall). That leaves the bar above the screen and the
// composer at the top with an empty band under it. At scrollY 0 the layout
// fits the visible band and Safari does not move it again, so any document
// scroll is put back — in the next frame, once, not to fight the reveal
// animation mid-step. The app has no page-level scrolling of its own
// (every list scrolls inside its own box).
//
// `data-kb="open"` marks the soft keyboard as up: the bottom safe-area
// inset is for the home indicator, which the keyboard already covers, so
// base.css drops it then instead of leaving a strip between composer and
// keyboard. Measured against the layout viewport (the root's clientHeight),
// which the keyboard does not change: against `innerHeight` the flag stayed
// off for seconds with the keyboard up in that log (vv 394 px, flag empty
// until n23).
const KEYBOARD_MIN_PX = 120;
function syncViewportHeight() {
	const vv = window.visualViewport;
	const h = vv ? vv.height : window.innerHeight;
	const root = document.documentElement;
	root.style.setProperty("--app-vh", `${h}px`);
	if (root.clientHeight - h > KEYBOARD_MIN_PX) root.dataset.kb = "open";
	else delete root.dataset.kb;
	pinDocument();
}
let pinQueued = false;
function pinDocument() {
	if (pinQueued || window.scrollY === 0) return;
	pinQueued = true;
	requestAnimationFrame(() => {
		pinQueued = false;
		if (window.scrollY !== 0) window.scrollTo(0, 0);
	});
}
syncViewportHeight();
// `scroll` matters on its own: Safari can move the visual viewport without
// a height change, e.g. moving focus between fields with the keyboard up.
window.visualViewport?.addEventListener("resize", syncViewportHeight);
window.visualViewport?.addEventListener("scroll", syncViewportHeight);
window.addEventListener("resize", syncViewportHeight);
window.addEventListener("scroll", pinDocument, { passive: true });

// ── Font size ───────────────────────────────────────────────────────────────
// Persisted across reloads via localStorage. Mobile users want ~16 px on a
// 6" phone, desktop users typically 13–15 px — let them pick once and stick.
const FONT_SIZE_STEPS = [11, 12, 13, 14, 15, 16, 18];
const DEFAULT_FONT_SIZE = 14;
const FONT_SIZE_KEY = "shared-terminal:font-size";
function readFontSize(): number {
	const raw = readStored(FONT_SIZE_KEY);
	const n = raw ? Number.parseInt(raw, 10) : DEFAULT_FONT_SIZE;
	return FONT_SIZE_STEPS.includes(n) ? n : DEFAULT_FONT_SIZE;
}
export let currentFontSize = readFontSize();

// ── State ───────────────────────────────────────────────────────────────────

// The tab names the view next to the project (tabTitle.ts).
onViewChange((next) => setTitleParts({ view: next }));

export let sessions: SessionInfo[] = [];
export let activeSessionId: string | null = null;
let isRegisterMode = false;

// Active session's tabs only; switching sessions tears these down.
export interface ActiveTerminal {
	pane: HTMLDivElement;
	term: TerminalSession;
}
export let currentTabs: Tab[] = [];
export let currentActiveTabId: string | null = null;
export const currentTerminals = new Map<string, ActiveTerminal>();
// Tabs whose DELETE is in flight. Used so the same × can't fire twice
// while the request is pending (renderTabBar disables the button).
export const closingTabs = new Set<string>();

// Setters for the cross-cutting session/tab state (#312). The session-core
// logic lives in sessionCore.ts; ESM forbids it reassigning these imported
// bindings, so writes go through these setters (reads use the live bindings
// directly). main.ts and feature modules also read the bindings directly.
// Flips true on the first setSessions() and stays true. The sidebar
// observables dedupe (#394) needs to distinguish "own list not loaded
// yet" (must NOT render — own sessions would flash as read-only rows)
// from "user genuinely has zero sessions" (rendering unfiltered is
// correct — there's nothing to dedupe). `sessions.length === 0` alone
// can't tell those apart.
export let sessionsLoadedOnce = false;

export function setSessions(v: SessionInfo[]): void {
	sessionsLoadedOnce = true;
	sessions = v;
	// A rename, or the list landing after the selection: the tab follows.
	syncTabTitleProject();
}
export function setActiveSessionId(v: string | null): void {
	activeSessionId = v;
	syncTabTitleProject();
}
function syncTabTitleProject(): void {
	const s =
		activeSessionId === null ? undefined : sessions.find((x) => x.sessionId === activeSessionId);
	setTitleParts({ project: s?.name ?? null, view: getView() });
}
export function setCurrentTabs(v: Tab[]): void {
	currentTabs = v;
}
export function setCurrentActiveTabId(v: string | null): void {
	currentActiveTabId = v;
}

export function disposeAllCurrentTerminals() {
	for (const { term, pane } of currentTerminals.values()) {
		term.dispose();
		pane.remove();
	}
	currentTerminals.clear();
	currentTabs = [];
	currentActiveTabId = null;
	closingTabs.clear();
	// Badge state is keyed by tabId and only meaningful for the tab set
	// we just tore down — wipe it wholesale so a future session whose
	// listTabs returns a recycled tabId doesn't inherit a stale dot.
	clearAllBadges();
	// Only the chips: #tab-tools (the font/search controls) stays.
	(document.getElementById("tab-strip") ?? terminalTabs).replaceChildren();
	terminalTabs.style.display = "none";
	terminalContainer.style.display = "none";
	updateTerminalControls();
}

// ── Auth flow ───────────────────────────────────────────────────────────────

// True only on the very first ever visit before any account exists. The
// backend lets the first register go through without an invite (bootstrap);
// we hide the invite-code field in that case so the screen looks normal.
let isBootstrapRegister = false;

async function initAuth() {
	// Cookie-based auth (#18): the only way to know if we're already
	// authenticated is to ask the server, since the cookie is httpOnly.
	// /auth/status fields both questions in one round-trip — `authenticated`
	// for "show app vs. login" and `needsSetup` for "show invite field".
	try {
		const { needsSetup, authenticated } = await checkAuthStatus();
		// #200: caps now mirrored in the api module — apply to the form
		// once on init so the very first modal open shows operator-
		// lowered bounds. Re-applied on every modal open below to catch
		// the rare case where caps change after initial paint.
		applyResourceCapsToForm();
		if (authenticated) {
			showApp();
			return;
		}
		if (needsSetup) {
			isRegisterMode = true;
			isBootstrapRegister = true;
			updateAuthUI();
		}
	} catch (err) {
		// The server is up but cannot say who is signed in: a login (or a
		// registration asking for an invite) would be wrong.
		if (err instanceof AuthStatusError && err.status >= 500) {
			showUnavailable();
			return;
		}
		// Backend probably not running — show login anyway
	}

	showAuth();
}

function showUnavailable() {
	authView.classList.add("unavailable");
	authView.style.display = "flex";
	appView.style.display = "none";
	authRetryBtn.focus();
}

authRetryBtn.addEventListener("click", async () => {
	authRetryBtn.disabled = true;
	await initAuth();
	authRetryBtn.disabled = false;
	// Disabling it dropped the focus; still here means it failed again.
	if (authView.classList.contains("unavailable")) authRetryBtn.focus();
});

function showAuth() {
	authView.classList.remove("unavailable");
	authView.style.display = "flex";
	appView.style.display = "none";
	authUsername.focus();
}

/**
 * The header's "●" was always green, so it read as a connection light that
 * never changed. It is one now: whether the last session-list request got a
 * good answer (sessionCore.refreshSessions sets it; a client-side render error
 * does not count). Amber = the server is unreachable, answered with an error,
 * or has not answered for three poll ticks — retrying either way.
 */
export function setServerReachable(ok: boolean): void {
	noteServerRead(ok);
	for (const elx of [userDisplay, sidebarUserDisplay]) {
		elx.classList.toggle("unreachable", !ok);
		elx.title = ok
			? "Conectado al servidor"
			: "No se puede actualizar desde el servidor; reintentando";
	}
	userDisplay.setAttribute("role", "img");
	userDisplay.setAttribute(
		"aria-label",
		ok ? "Conectado al servidor" : "No se puede actualizar desde el servidor; reintentando",
	);
}

function showApp() {
	authView.style.display = "none";
	authView.classList.remove("unavailable");
	appView.style.display = "flex";
	userDisplay.textContent = "●";
	sidebarUserDisplay.textContent = userDisplay.textContent;
	setServerReachable(true);
	applyAdminVisibility();
	void refreshNotificationsToggle();
	// Route any hash AFTER the session list has loaded: the deep-link
	// resolver (#419) decides own-vs-foreign from the in-memory list,
	// and consuming it earlier would misclassify every own session as
	// unknown. The SW's one-shot #session= jump doesn't need the list
	// but has no reason to run earlier either.
	// «Pantalla inicial» (Etapa 8B) decides a bare address before any route is applied.
	applyHomeScreen();
	void refreshSessions().then(() => {
		// If the app was cold-started from a notification tap, jump to the
		// referenced session once we're authenticated and showing the app.
		openSessionFromHash();
		// /#/sessions/<id>[/<view>[/<detail>]] deep link (#419, PR 5) —
		// shareable, survives the login screen (the hash rides along
		// untouched until here) and restores the view on reload.
		void applyRoute(readRoute());
		// Projects & Agents. After the list, so a #/projects/… deep link
		// names the sessions it links to.
		if (isLoggedIn()) {
			startProjects();
			startSearch(isLoggedIn);
		}
	});
}

// #50 / #201e: role-conditional UI follows the api-layer mirror (the user
// menu reads it when it opens).
export function applyAdminVisibility() {
	// Sidebar observables section (#394): hydrate whenever lead status
	// (re)resolves. The function self-hides the section for non-leads,
	// so calling unconditionally keeps login/logout symmetric.
	void refreshSidebarObservables();
}

// ── Notifications toggle (#355) ───────────────────────────────────────────────
//
// Web Push opt-in. The source of truth is the browser subscription + server
// status, never localStorage; the button re-reads that state via
// getPushToggleState() on every app-show and after each click; the user
// menu shows the state's entry when it opens.

let pushToggleState: PushToggleState = "unsupported";

function renderNotificationsToggle(state: PushToggleState) {
	pushToggleState = state;
}

/**
 * The user menu's «Notificaciones…» (#893 R-B): a dialog with this device's
 * state and the kinds of notice it takes. Not there where the browser or
 * the server cannot push.
 */
function notificationsItem(): MenuItem | null {
	if (pushToggleState === "unsupported") return null;
	return {
		id: "notifications",
		label: "Notificaciones…",
		hint: "Los avisos de este dispositivo",
	};
}

async function refreshNotificationsToggle() {
	try {
		renderNotificationsToggle(await getPushToggleState());
	} catch {
		// Never let a toggle-state read break app render — hide on failure.
		renderNotificationsToggle("unsupported");
	}
}
window.addEventListener("st:push-changed", () => void refreshNotificationsToggle());

// Register the service worker as early as possible so a later enable-push
// click finds an active registration. Idempotent + no-op where unsupported.
// Swallow a boot-time registration failure (transient /sw.js 503, etc.): it's
// non-fatal, the memo self-clears on rejection, and a later enablePush() retry
// re-registers and surfaces the error to the user then.
registerServiceWorker()?.catch(() => {});

// The SW posts { type:"open-session", sessionId } after focusing the window on
// a notification tap; jump straight to that session. (openWindow's #session
// hash covers the cold-start case where no window was open — handled below.)
// An ACP notice (#893) posts { type:"open-url", url }: the app's own address
// (re-written by the router's parsers, never taken as sent), a new history
// entry so Back returns to where the person was; one with nowhere of its own
// (a question out of a project) posts { type:"open-inbox" }: Pendientes.
if ("serviceWorker" in navigator) {
	navigator.serviceWorker.addEventListener("message", (event) => {
		const data = event.data;
		if (data && data.type === "open-session" && typeof data.sessionId === "string") {
			void openSession(data.sessionId);
		} else if (data && data.type === "open-url" && typeof data.url === "string") {
			const hash = appRouteHash(data.url);
			if (hash && isLoggedIn()) window.location.hash = hash;
		} else if (data && data.type === "open-inbox" && isLoggedIn()) {
			openInbox();
		}
	});
}

// Cold-start auto-open: the SW's openWindow("/#session=<id>") lands here with
// no live window to postMessage. Consume the hash once the app is up.
function openSessionFromHash() {
	const match = /^#session=(.+)$/.exec(window.location.hash);
	if (!match) return;
	const sessionId = decodeURIComponent(match[1]);
	// Clear the hash so a manual reload doesn't re-trigger the jump.
	history.replaceState(null, "", window.location.pathname + window.location.search);
	void openSession(sessionId);
}

// Back / Forward and live hash edits (a link pasted into the address bar
// of an open tab, a Hub "Open terminal" click retargeting it) route
// through the same resolver (#419, PR 5). The router ignores its own
// writes, so this cannot loop. Pre-auth the hash just sits in the URL;
// showApp()'s post-refresh consumption picks it up after login.
startRouter();
onRoute((route) => {
	if (!isLoggedIn()) return;
	void applyRoute(route);
});

function updateAuthUI() {
	if (isRegisterMode) {
		authTitle.textContent = "Crear cuenta";
		authSubmitBtn.textContent = "Crear cuenta";
		authToggle.innerHTML = '¿Ya tenés cuenta? <a href="#" id="auth-toggle-link">Entrar</a>';
		// Invite code is required for every register except the bootstrap
		// first user — show the field accordingly.
		authInviteCode.classList.toggle("hidden", isBootstrapRegister);
	} else {
		authTitle.textContent = "Entrar";
		authSubmitBtn.textContent = "Entrar";
		authToggle.innerHTML = '¿No tenés cuenta? <a href="#" id="auth-toggle-link">Registrarme</a>';
		authInviteCode.classList.add("hidden");
	}
	// Re-bind toggle link
	document.getElementById("auth-toggle-link")?.addEventListener("click", async (e) => {
		e.preventDefault();
		isRegisterMode = !isRegisterMode;
		authError.textContent = "";
		// Re-fetch the canonical bootstrap state when entering register
		// mode. Otherwise isBootstrapRegister is whatever it was at page
		// load — toggling login → register would silently keep the flag
		// (and the hidden invite field) even if the bootstrap window
		// closed in the interim. Single GET, only on the toggle click.
		if (isRegisterMode) {
			try {
				const { needsSetup } = await checkAuthStatus();
				isBootstrapRegister = needsSetup;
			} catch {
				/* status check failed — keep prior flag value */
			}
		}
		updateAuthUI();
	});
}

authForm.addEventListener("submit", async (e) => {
	e.preventDefault();
	authError.textContent = "";
	const username = authUsername.value.trim();
	const password = authPassword.value;
	const inviteCode = authInviteCode.value.trim();

	if (!username || !password) {
		authError.textContent = "Escribí el usuario y la contraseña";
		return;
	}
	if (isRegisterMode && !isBootstrapRegister && !inviteCode) {
		authError.textContent = "Falta el código de invitación";
		return;
	}

	try {
		if (isRegisterMode) {
			await register(username, password, inviteCode || undefined);
		} else {
			await login(username, password);
		}
		showApp();
	} catch (err) {
		// The bootstrap window can close between page load and submit
		// (a concurrent register sneaks in, or the page sat open after
		// someone else set up the first account). The backend signals
		// this with 403 InviteRequired — clear the flag and reveal the
		// invite-code field so the user can retry without reloading.
		if (err instanceof InviteRequiredError && isBootstrapRegister) {
			isBootstrapRegister = false;
			updateAuthUI();
			authError.textContent =
				"Ya existe una cuenta: escribí un código de invitación para registrarte.";
			return;
		}
		// Non-403 failures during bootstrap (transient 500, network blip)
		// would otherwise leave isBootstrapRegister=true forever — the
		// invite field stays hidden and every retry re-fires the no-invite
		// path, which the backend may now reject if a concurrent register
		// already grabbed the bootstrap slot. Re-fetch the canonical state
		// so the next submit either retries cleanly or shows the invite
		// field. checkAuthStatus is cheap and only runs on the rare
		// bootstrap-error path.
		if (isRegisterMode && isBootstrapRegister) {
			try {
				const { needsSetup } = await checkAuthStatus();
				if (!needsSetup) {
					isBootstrapRegister = false;
					updateAuthUI();
				}
			} catch {
				/* status check itself failed — keep the flag, surface the original error */
			}
		}
		authError.textContent = (err as Error).message;
	}
});

// Shared teardown for both the explicit logout button and the auto-triggered
// session-expired path below. Idempotent: `logout()` is safe to call from a
// logged-out state (it just POSTs /auth/logout and the server returns 204
// either way), disposeAllCurrentTerminals() handles an empty terminal map,
// and showAuth() just re-applies display styles. So the burst case (multiple
// 401s briefly racing) is safe even though apiFetch's `_loggedIn` guard
// already deduplicates.
//
// Fire and forget on the network call — the UI teardown shouldn't block on
// the round-trip, and the server's POST /auth/logout response carries no
// information we'd act on.
function handleLogout(toastMessage?: string): void {
	// Tear down the observe-mode WS BEFORE the logout fires (#201e
	// review). Without this, an active observe attach survives both
	// the explicit logout button and the SESSION_EXPIRED_EVENT path
	// — `disposeAllCurrentTerminals` only walks `currentTerminals`
	// (the owner-mode tab map), and `activeObserveTerm` is a
	// separate module-level handle. The leak doesn't crash anything
	// but leaves the audit row's `ended_at` unset until the backend
	// WS heartbeat eventually kills the socket (minutes later) —
	// observability gap during that window. `closeObserveModal` is
	// idempotent when no observe is active, so calling it
	// unconditionally needs no guard.
	closeObserveModal();
	forgetSidebarCollapsed();
	// Unsent drafts are the person's words: none survives for the next account.
	void logout();
	// The project directory (P3a) is this account's: caches, dialogs and an
	// open project page go with it.
	resetProjects();
	resetSearch();
	resetNotifications();
	// A list request still in flight was sent with this account's cookie:
	// its answer must not be applied after the next person signs in.
	invalidateSessionList();
	disposeAllCurrentTerminals();
	activeSessionId = null;
	sessions = [];
	// Direct `sessions = []` bypasses setSessions(), so reset the
	// loaded-once flag here too — otherwise a re-login in the same tab
	// (including the SESSION_EXPIRED_EVENT → re-auth path) starts with
	// the flag stuck true and the #394 observables dedupe re-races the
	// initial fetches, flashing own sessions as read-only rows. PR #397
	// review SHOULD-FIX.
	sessionsLoadedOnce = false;
	resetTabTitle();
	// The sidebar and the terminal area must not keep the previous
	// user's rows, toolbar or state panel behind the login view (they
	// would show for a moment to the next person to sign in on this
	// tab). updateToolbar() also drops the Files/Git/Chat state through
	// syncSessionViews().
	renderSessionList();
	clearSidebarObservables();
	updateToolbar();
	showAuth();
	// Symmetry with showApp(): keep the admin-button visibility in
	// lockstep with the api-layer's _isAdmin flag, which logout() and
	// the 401 path both reset to false. No user-visible effect today
	// (showAuth() hides appView entirely), but a future code path that
	// reads admin visibility post-logout sees the right state.
	applyAdminVisibility();
	if (toastMessage) showToast(toastMessage, true);
}

// ── User menu ───────────────────────────────────────────────────────────────
// The account's actions, declared here and acted on directly. What a role
// may not use is left out, never shown disabled (a UX hint only: every gated
// endpoint is server-side requireAdmin / lead-checked). Opened from the
// avatar, or under 400 px — where the bar has no room for it — from the
// drawer's "Account" row; the focus then goes back to the ☰.
function openUserMenu(opener: HTMLElement): void {
	const notifications = notificationsItem();
	const items: MenuItem[] = [
		{ id: "templates", label: "Plantillas", hint: "Plantillas de sesión" },
		...(isAdmin()
			? [{ id: "invites", label: "Invitaciones", hint: "Administrar los códigos de invitación" }]
			: []),
		...(isLead() ? [{ id: "my-groups", label: "Mis grupos", hint: "Los grupos que liderás" }] : []),
		...(isAdmin() ? [{ id: "admin", label: "Admin", hint: "Panel de administración" }] : []),
		...(notifications ? [notifications] : []),
		{ id: "logout", label: "Salir", kind: "danger" },
		{
			id: "logout-all",
			label: "Salir en todos los dispositivos",
			hint: "Cierra todas las sesiones iniciadas, también esta",
			kind: "danger",
		},
	];
	// «Tamaño del texto», then «Pantalla inicial» while there is a Manager (ux-manager §11.2).
	const prelude = document.createElement("div");
	prelude.setAttribute("role", "none");
	const home = homeScreenControl();
	prelude.append(textSizeControl(), ...(home ? [home] : []));
	openActionMenu({
		title: "Cuenta",
		opener,
		prelude,
		items,
		onPick: (id) => {
			if (id === "templates") openTemplatesModal(opener);
			else if (id === "invites") openInvitesModal(opener);
			else if (id === "my-groups") openMyGroupsModal(opener);
			else if (id === "admin") openAdminModal(opener);
			else if (id === "notifications") openNotifications(opener);
			else if (id === "logout") handleLogout();
			else if (id === "logout-all") void confirmLogoutAll();
		},
	});
}

// Every device signed in to the account (a lost phone, a cookie that got out)
// asks for the password again. Agents and terminal sessions are not signed-in
// sessions: they keep running.
async function confirmLogoutAll(): Promise<void> {
	const done = await confirmDialog({
		title: "Salir en todos los dispositivos",
		message:
			"Se cierran todas las sesiones iniciadas con esta cuenta, también esta: cada dispositivo vuelve a pedir usuario y contraseña.\n\nLas sesiones de terminal y los agentes siguen corriendo.",
		confirmLabel: "Salir en todos",
		cancelLabel: "Cancelar",
		danger: true,
		onConfirm: async () => {
			try {
				await logoutAll();
				return null;
			} catch {
				return "No se pudieron cerrar las sesiones. Probá de nuevo.";
			}
		},
	});
	if (!done) return;
	handleLogout();
	showToast("Se cerraron todas las sesiones");
}
const userMenuBtn = document.getElementById("user-menu-btn") as HTMLButtonElement;
userMenuBtn.addEventListener("click", () => openUserMenu(userMenuBtn));
// «Cambiar en Cuenta ›» (Ajustes del Manager): the same menu, from that link.
window.addEventListener("st:open-account", (e) => {
	const from = (e as CustomEvent<{ opener?: HTMLElement }>).detail?.opener;
	openUserMenu(from ?? userMenuBtn);
});
const sidebarAccountBtn = document.getElementById("sidebar-account-btn");
sidebarAccountBtn?.addEventListener("click", () => {
	// On the phone's home the list is the screen, not a drawer: it stays,
	// and so does the row the menu was opened from.
	if (document.body.classList.contains("home-on")) {
		openUserMenu(sidebarAccountBtn);
		return;
	}
	setSidebarOpen(false);
	openUserMenu(sidebarToggleBtn);
});

// Listen for the api-layer signal that our session cookie is no longer
// accepted (#95). Without this, a `refreshSessions()` tick 15 s after
// expiry produces a 401 → red toast, the next tick does the same, and
// so on forever because nothing was flipping `_loggedIn` to false. api.ts
// now does that at the 401 and dispatches this event; we pair that with
// a UI transition back to the login view and a single explanatory toast.
//
// One-shot per burst: apiFetch's internal `_loggedIn` guard ensures the
// event fires at most once per 401 burst, so we don't need extra
// debouncing here.
window.addEventListener(SESSION_EXPIRED_EVENT, () => {
	handleLogout("Tu acceso venció: volvé a entrar");
});

// ── First-session selection hint ────────────────────────────────────────────
// tmux mouse-on (session-image/tmux.conf:54) means a plain mouse drag in the
// terminal is forwarded to tmux as SGR-1006 mouse-tracking, not interpreted
// by xterm as a selection — so `term.getSelection()` stays empty and the
// auto-copy / Cmd-C paths in terminal.ts correctly skip, producing the
// silent dead end users hit ("I selected text but pasting gave nothing").
//
// xterm.js's `SelectionService.shouldForceSelection` is the override gate:
// on Mac it requires Option + drag AND `macOptionClickForcesSelection: true`
// (which terminal.ts now sets); on every other platform it's Shift + drag
// unconditionally. The hint label below is platform-detected to match.
// Dismissal flag is in localStorage; clicking ✕ on any open pane's badge
// clears the flag and removes the badge from every currently-rendered
// pane so a power user dismisses once globally and not per-tab.
const SELECTION_HINT_STORAGE_KEY = "shared-terminal:selectionHintDismissed";
export function maybeInjectSelectionHint(pane: HTMLElement) {
	try {
		if (localStorage.getItem(SELECTION_HINT_STORAGE_KEY) === "1") return;
	} catch {
		// Private browsing / disabled storage — show nothing rather
		// than show-and-never-dismiss.
		return;
	}
	const hint = document.createElement("div");
	hint.className = "select-hint";
	const label = document.createElement("span");
	// Platform-aware modifier label. xterm.js's
	// SelectionService.shouldForceSelection hard-codes the modifier:
	// Option on Mac (gated by `macOptionClickForcesSelection`, which
	// we enable in terminal.ts), Shift everywhere else. We mirror
	// the SAME `navigator.platform` check xterm.js uses internally
	// (common/Platform.ts in xterm.js 5.5) so the two agree —
	// otherwise a user-agent string change in some browser version
	// would have us hinting one modifier while xterm honours the
	// other. navigator.platform is deprecated but still works in
	// every shipping browser and is what xterm.js itself reads.
	const isMac = ["Macintosh", "MacIntel", "MacPPC", "Mac68K"].includes(navigator.platform);
	// innerHTML is fine here: every string is a literal we control,
	// no user input flows in. Using innerHTML rather than three
	// createElements keeps the markup readable.
	label.innerHTML = isMac
		? "Mantené <kbd>⌥ Option</kbd> y arrastrá para seleccionar"
		: "Mantené <kbd>Shift</kbd> y arrastrá para seleccionar";
	const close = document.createElement("button");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar la pista de selección");
	close.textContent = "×";
	close.addEventListener("click", () => {
		try {
			localStorage.setItem(SELECTION_HINT_STORAGE_KEY, "1");
		} catch {
			/* see above — best effort */
		}
		// Sweep every visible badge, not just this one. Multiple
		// panes (multi-tab sessions) each carry their own hint —
		// the user is telling us "yes I know" once, globally.
		for (const el of document.querySelectorAll(".select-hint")) el.remove();
	});
	hint.append(label, close);
	pane.appendChild(hint);
}

// ── Show terminated toggle ──────────────────────────────────────────────────

showTerminatedToggle.addEventListener("change", () => {
	refreshSessions();
});

// #271 — Manual sidebar refresh. Also wired up to the auto-poll
// below; both paths funnel through `refreshSessions()` so the live-
// usage subtitle updates whether the user clicked or the timer fired.
sidebarRefreshBtn.addEventListener("click", async () => {
	sidebarRefreshBtn.disabled = true;
	try {
		// Observables (#394) ride the manual refresh too — same "user
		// controls when round-trips fire" contract as the session list.
		await Promise.all([refreshSessions(), refreshSidebarObservables()]);
	} finally {
		sidebarRefreshBtn.disabled = false;
	}
});

// #272 — Auto-poll for live usage. 5 s cadence matches the admin
// dashboard's manual-refresh feel without becoming a battery drain.
// We use Page Visibility API to pause the poll when the tab is
// hidden — a background tab shouldn't fan out Docker stats calls
// per-session every 5 s. The poll also skips while an in-flight
// refresh is still pending so a slow Docker daemon doesn't pile up
// overlapping requests; this also serves as a back-pressure signal
// (if the previous refresh hasn't returned in 5 s, the next tick
// no-ops rather than doubling the daemon load). The 2 s TTL cache
// in containerStats.ts softens the case where the user clicks the
// manual button right after a tick fired.
const AUTO_POLL_INTERVAL_MS = 5_000;
// Observables (#394) refresh on every 6th tick (30 s): group membership
// and member-session churn is far slower than per-container usage
// stats, and each fetch is an extra database JOIN — keep it off the 5 s hot
// path. The in-between ticks still re-RENDER from cache below, because
// the dedupe against the user's own session list consumes state the
// 5 s poll just refreshed.
const OBSERVABLES_POLL_EVERY_N_TICKS = 6;
let autoPollTickCount = 0;
let autoPollInFlight = false;
// Ticks skipped because the previous refresh is still waiting on the server.
let autoPollStalled = 0;
// With every session and the session list covered — a project's space on
// screen, not its Herramientas — the list is read on every 3rd tick (15 s):
// nothing on screen shows it but the reachability light, which then reacts
// that much later (accepted). Each read is a database query. Uncovering the list or
// a session reads at once (watchSessionsInSight).
const OUT_OF_SIGHT_EVERY_N_TICKS = 3;
// Timer ticks skipped out of sight since the last read.
let autoPollSlowSkipped = 0;
function sessionsOutOfSight(): boolean {
	const b = document.body.classList;
	if (!b.contains("project-space-on") || b.contains("tools-on") || b.contains("ps-gone"))
		return false;
	// A phone's drawer shows the session list over the project's screen.
	return !(isMobile() && mainEl.classList.contains("sidebar-open"));
}
async function autoPollTick(fromTimer = false): Promise<void> {
	if (autoPollInFlight) {
		// A request the server accepted but never answers would keep the
		// light green until the browser/Tunnel gives up (~100 s). After three
		// skipped ticks say so; nothing is aborted (that frees nothing
		// server-side) and the answer, when it lands, sets the light again.
		if (++autoPollStalled >= 3) {
			setServerReachable(false);
			noteServerStalled();
		}
		return;
	}
	autoPollStalled = 0;
	if (document.visibilityState !== "visible") return;
	// Guard on auth — without this the poll keeps firing on the login
	// screen and after logout/session-expiry, each tick toasting a red
	// "Failed to list sessions" error (apiFetch returns 401, listSessions
	// throws, refreshSessions toasts). Matches the pre-existing 15 s
	// timer's gate that this poller replaces.
	if (!isLoggedIn()) return;
	// A failing server is probed on every tick: the bar comes and goes on time.
	if (
		fromTimer &&
		!serverMissing() &&
		sessionsOutOfSight() &&
		++autoPollSlowSkipped < OUT_OF_SIGHT_EVERY_N_TICKS
	)
		return;
	autoPollSlowSkipped = 0;
	autoPollInFlight = true;
	try {
		// `refreshSessions` owns its own error path (catch → toast),
		// so we don't need a catch here today. The try/finally exists
		// solely to reset the in-flight latch; a future refactor that
		// makes refreshSessions re-throw would surface as an
		// unhandledRejection rather than being silently swallowed.
		await refreshSessions();
		autoPollTickCount++;
		if (autoPollTickCount % OBSERVABLES_POLL_EVERY_N_TICKS === 0) {
			await refreshSidebarObservables();
		} else {
			renderSidebarObservables();
		}
	} finally {
		autoPollInFlight = false;
	}
}
setInterval(() => {
	void autoPollTick(true);
}, AUTO_POLL_INTERVAL_MS);
// Back to the list or to a session after a slowed tick: read now, not up to 10 s later.
let sessionsWereOutOfSight = false;
const watchSessionsInSight = new MutationObserver(() => {
	const out = sessionsOutOfSight();
	if (sessionsWereOutOfSight && !out && autoPollSlowSkipped > 0) void autoPollTick();
	sessionsWereOutOfSight = out;
});
watchSessionsInSight.observe(document.body, { attributes: true, attributeFilter: ["class"] });
watchSessionsInSight.observe(mainEl, { attributes: true, attributeFilter: ["class"] });
// Re-fire immediately when the tab regains focus so the user
// doesn't have to wait up to 5 s for the first refresh after
// switching back. Use `visibilitychange` rather than `focus`
// because `focus` doesn't fire on programmatic tab switches in
// some browsers. `autoPollTick` itself re-checks the auth + in-
// flight guards.
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "visible") void autoPollTick();
});

// ── Sidebar toggle ──────────────────────────────────────────────────────────

// Mirrored in index.html `@media (max-width: 768px)` — keep in sync. The CSS
// query is the source of truth for visual behaviour; this constant exists so
// the JS-side default (open on desktop, closed on mobile) matches.
const MOBILE_BREAKPOINT_PX = 768;
const mobileMql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX}px)`);
export const isMobile = () => mobileMql.matches;

// A phone's closed drawer sits off screen but stays in the DOM: without
// inert, Tab walks its ~20 invisible controls (Enter on an unseen «Detener»).
// Not on the phone's home (the list IS the screen) nor on a wide screen (a
// column of the layout). Recomputed on every input it reads — open/closed,
// home-on, the breakpoint — so a resize never leaves it hanging.
function syncSidebarInert(): void {
	sidebarEl.inert =
		isMobile() &&
		!mainEl.classList.contains("sidebar-open") &&
		!document.body.classList.contains("home-on");
}

function setSidebarOpen(open: boolean) {
	const wasOpen = mainEl.classList.contains("sidebar-open");
	mainEl.classList.toggle("sidebar-open", open);
	sidebarToggleBtn.setAttribute("aria-expanded", String(open));
	syncSidebarInert();

	// Focus management is only meaningful on mobile, where the sidebar
	// is a modal-style drawer — keyboard users opening it expect focus
	// to land inside, and closing it should return focus to the toggle
	// (only when focus was inside the drawer; otherwise the user has
	// already moved on and we'd be stealing their focus).
	// The sidebar's rows read Claude's state only while it is open
	// (sidebarPresence.ts): opening it is when they are due.
	if (open && !wasOpen && sessionListLoaded()) renderSessionList();
	if (!isMobile()) return;
	if (open && !wasOpen) {
		const firstFocusable = sidebarEl.querySelector<HTMLElement>(
			'input, button, a, [tabindex]:not([tabindex="-1"])',
		);
		firstFocusable?.focus();
	} else if (!open && wasOpen) {
		// A tap on the backdrop moved the focus to <body> before this ran
		// (the backdrop takes none): that focus was lost from the drawer too.
		const active = document.activeElement;
		if (sidebarEl.contains(active) || active === null || active === document.body) {
			sidebarToggleBtn.focus();
		}
	}
}

sidebarToggleBtn.addEventListener("click", () => {
	setSidebarOpen(!mainEl.classList.contains("sidebar-open"));
});

sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
// The project rail's foot (projectRail.ts): "Sesiones" on a phone opens the
// drawer over the project's screen; "Ajustes" is the account's menu.
window.addEventListener("st:open-sidebar", () => setSidebarOpen(true));
window.addEventListener("st:open-user-menu", (e) => {
	const opener = (e as CustomEvent<{ opener?: HTMLElement }>).detail?.opener ?? userMenuBtn;
	openUserMenu(opener);
});

// Escape closes the mobile drawer, matching the WAI-ARIA modal-dialog
// expectation. Desktop ignores this — the sidebar is always part of the
// layout there and Escape conflicts with terminal/xterm key handling.
// A dialog owns Escape (components/dialog.ts dismisses the topmost one
// and marks the event consumed); without the guard the same press would
// also close the drawer — one Escape, one layer.
document.addEventListener("keydown", (e) => {
	if (e.key !== "Escape") return;
	if (!isMobile()) return;
	if (escapeHandledByDialog(e)) return;
	if (!mainEl.classList.contains("sidebar-open")) return;
	setSidebarOpen(false);
});

// On mobile, picking a session should dismiss the drawer so the user can
// see the terminal — desktop keeps it pinned.
sessionList.addEventListener("click", (e) => {
	if (!isMobile()) return;
	// Ignore clicks on action buttons (start/stop/delete) — those don't
	// switch the active session, so dismissing the drawer is jarring.
	const target = e.target as HTMLElement;
	if (target.closest(".session-actions")) return;
	// A project's row opens its page, Proyectos' "+" its dialog (a section's
	// chevron only folds it, so the drawer stays for that).
	if (target.closest(".session-item, .project-row, #new-project-btn")) setSidebarOpen(false);
});

// Crossing the breakpoint resets to the default state for that mode —
// otherwise a desktop user who shrinks the window would have the drawer
// already slid in (sidebar-open class still set, mobile CSS reads it as
// "show drawer"), and a mobile user who widens the window would find the
// sidebar column pinned at 0 with no visible trigger to recover.
mobileMql.addEventListener("change", () => {
	setSidebarOpen(!isMobile());
});

// Default state: open on desktop, closed on mobile. The HTML+CSS start
// with the mobile drawer's transform-transition suppressed via
// `[data-sidebar-ready]`, so the synchronous flip below doesn't slide
// the drawer in on every page load. (The desktop grid-template-columns
// transition was removed in a fix for the resize race — see
// styles/sidebar.css `main { ... }`.)
setSidebarOpen(!isMobile());
mainEl.setAttribute("data-sidebar-ready", "");

// ── The phone's home: the main list ─────────────────────────────────────────
// On a phone, an address that names nothing (router.homeShown) shows the
// sidebar — the same element the ☰ and the project's ‹ open, so one list —
// as the screen (mobile.css `body.home-on`). The session underneath, if any,
// stays open and keeps its box: the list is drawn over it like the drawer,
// never by hiding the terminal (no fit, no resize, no socket).
const terminalAreaEl = document.getElementById("terminal-area")!;
function syncHome(): void {
	const on = homeShown();
	const was = document.body.classList.contains("home-on");
	document.body.classList.toggle("home-on", on);
	syncSidebarInert();
	// Out of the keyboard's and the screen reader's reach while covered.
	terminalAreaEl.inert = on;
	if (on && !was) {
		// The drawer is the screen now; leaving the home must not uncover it.
		setSidebarOpen(false);
		// Keystrokes must not keep going to a terminal the list now covers.
		const focused = document.activeElement;
		if (focused instanceof HTMLElement && terminalAreaEl.contains(focused)) focused.blur();
	}
}
onAddressWrite(syncHome);
window.addEventListener("popstate", syncHome);
window.addEventListener("hashchange", syncHome);
mobileMql.addEventListener("change", syncHome);
syncHome();

// ── Terminal-only controls ──────────────────────────────────────────────────
// The Insert (+) menu (paste / attach / select) writes into the terminal:
// hidden without a session, while an overlay covers the terminal (Files has
// its own download button) and while there is no terminal to write into
// (stopped session, no tab yet, lost socket — the state panel offers the
// action that applies instead). The key bar follows the same lifecycle.
export function updateTerminalControls() {
	const s = sessions.find((x) => x.sessionId === activeSessionId);
	actionsBtn.hidden = !s || isOverlayActive() || getActiveTerminal() === null;
	updateKeyBarVisibility();
}
updateTerminalControls();

// ── Font size cycle button ──────────────────────────────────────────────────

function nextFontSize(current: number): number {
	const i = FONT_SIZE_STEPS.indexOf(current);
	if (i === -1) return DEFAULT_FONT_SIZE;
	return FONT_SIZE_STEPS[(i + 1) % FONT_SIZE_STEPS.length]!;
}

// RAF-coalesce the per-tab apply (#56). Each click cycles
// `currentFontSize` immediately so the button label stays in lock-step
// with what the user clicked, but the per-tab `setFontSize` (which
// triggers an xterm re-layout + refit per tab) defers to the next
// animation frame and reads the latest value once. A burst of N clicks
// inside one frame collapses to exactly one apply per terminal.
// The accessible name starts with the visible text (WCAG 2.5.3: a voice
// user says what they see — "Aa 14").
function labelFontSizeBtn(): void {
	fontSizeBtn.textContent = `Aa ${currentFontSize}`;
	fontSizeBtn.setAttribute(
		"aria-label",
		`Aa ${currentFontSize} — tamaño de letra de la terminal; tocá para cambiarlo`,
	);
}

let fontSizeRafScheduled = false;
fontSizeBtn.addEventListener("click", () => {
	currentFontSize = nextFontSize(currentFontSize);
	writeStored(FONT_SIZE_KEY, String(currentFontSize));
	labelFontSizeBtn();
	if (fontSizeRafScheduled) return;
	fontSizeRafScheduled = true;
	requestAnimationFrame(() => {
		fontSizeRafScheduled = false;
		for (const { term } of currentTerminals.values()) {
			term.setFontSize(currentFontSize);
		}
	});
});
// Reflect the persisted size in the label on load so users see e.g. "Aa 16"
// rather than a generic "Aa" after they've picked their size once.
labelFontSizeBtn();

// ── Paste modal ─────────────────────────────────────────────────────────────
// Mobile soft-keyboards don't surface a usable Cmd-V into xterm's helper
// textarea — the OS clipboard chooser either does nothing or trickles bytes
// in as individual keystrokes that bypass bracketed-paste, so a multi-line
// paste gets line-by-line executed by the shell. This modal gives users a
// reliable surface: try `navigator.clipboard.readText()` first (silent on
// Android Chrome and after iOS's first consent), and fall back to a
// long-press-able textarea when the API is blocked or rejected.

export function getActiveTerminal(): TerminalSession | null {
	if (!currentActiveTabId) return null;
	return currentTerminals.get(currentActiveTabId)?.term ?? null;
}

// ── Init ────────────────────────────────────────────────────────────────────

initKeyBar();
initTerminalSearch();
updateAuthUI();
initAuth();
