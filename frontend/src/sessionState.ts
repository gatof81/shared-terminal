/**
 * sessionState.ts — the session/tab state every feature module reads: the
 * session list, the selected session, its tabs and terminals, the terminal
 * font size and the phone breakpoint.
 *
 * A leaf on purpose: it imports nothing that imports it back. While this
 * state lived in main.ts, the 20 modules that read it closed a 46-module
 * import cycle through the entry point, which only worked because nobody
 * read the bindings during module evaluation.
 *
 * ESM forbids an importer reassigning these bindings, so writes go through
 * the setters below; reads use the live bindings directly.
 */

import type { SessionInfo, Tab } from "./api.js";
import { readStored } from "./storage.js";
import { setTitleParts } from "./tabTitle.js";
import type { TerminalSession } from "./terminal.js";

// ── Font size ───────────────────────────────────────────────────────────────
// Persisted across reloads via localStorage. Mobile users want ~16 px on a
// 6" phone, desktop users typically 13–15 px — let them pick once and stick.
export const FONT_SIZE_STEPS = [11, 12, 13, 14, 15, 16, 18];
export const DEFAULT_FONT_SIZE = 14;
export const FONT_SIZE_KEY = "shared-terminal:font-size";
function readFontSize(): number {
	const raw = readStored(FONT_SIZE_KEY);
	const n = raw ? Number.parseInt(raw, 10) : DEFAULT_FONT_SIZE;
	return FONT_SIZE_STEPS.includes(n) ? n : DEFAULT_FONT_SIZE;
}
export let currentFontSize = readFontSize();
export function setCurrentFontSize(v: number): void {
	currentFontSize = v;
}

// ── Phone breakpoint ────────────────────────────────────────────────────────
// Mirrored in index.html `@media (max-width: 768px)` — keep in sync. The CSS
// query is the source of truth for visual behaviour; this constant exists so
// the JS-side default (open on desktop, closed on mobile) matches.
const MOBILE_BREAKPOINT_PX = 768;
export const mobileQuery = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX}px)`);
export const isMobile = () => mobileQuery.matches;

// ── Sessions ────────────────────────────────────────────────────────────────

export let sessions: SessionInfo[] = [];
export let activeSessionId: string | null = null;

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
// The view half of the title is kept by main.ts (onViewChange).
function syncTabTitleProject(): void {
	const s =
		activeSessionId === null ? undefined : sessions.find((x) => x.sessionId === activeSessionId);
	setTitleParts({ project: s?.name ?? null });
}

/**
 * Logout: no session list, nothing selected, and the loaded-once flag back
 * to false — a re-login in the same tab (including the SESSION_EXPIRED_EVENT
 * → re-auth path) that started with it stuck true would re-race the #394
 * observables dedupe and flash own sessions as read-only rows (PR #397).
 * The tab title is reset by the caller.
 */
export function resetSessions(): void {
	activeSessionId = null;
	sessions = [];
	sessionsLoadedOnce = false;
}

// ── Tabs of the active session ──────────────────────────────────────────────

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

export function setCurrentTabs(v: Tab[]): void {
	currentTabs = v;
}
export function setCurrentActiveTabId(v: string | null): void {
	currentActiveTabId = v;
}

// The terminal-only controls (the Insert menu, the key bar) are main.ts's
// DOM; sessionCore and viewSwitch only say when to recompute them. A
// callback, so neither imports the entry point. Before main registers it
// (module evaluation) a call is a no-op: main recomputes once on load.
let terminalControls: () => void = () => {};
export function onTerminalControls(fn: () => void): void {
	terminalControls = fn;
}
export function updateTerminalControls(): void {
	terminalControls();
}

export function getActiveTerminal(): TerminalSession | null {
	if (!currentActiveTabId) return null;
	return currentTerminals.get(currentActiveTabId)?.term ?? null;
}
