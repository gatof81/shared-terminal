// acpLive.ts — the one `/ws/acp` socket of this tab, shared by the ACP chats.
// Open while at least one chat listens; reconnects with backoff. Every
// (re)connect is announced as `{type: "open"}` so a listener reloads its page
// over REST: the socket carries only what happens AFTER it opened, and
// nothing is replayed. While it is down, listeners fall back to a slow poll.
// A new listener gets one first signal: `open` (`initial` when the socket was
// already up), or `down` during an outage, or — while the first connection is
// on its way — nothing until its hello, for up to FIRST_LOAD_WAIT_MS since the
// connection started. That
// signal is the listener's first load: a load made before the hello could miss
// what happens until it. Past the wait it gets `slow` and loads over REST at
// once; the hello that follows is an `open` like any other and reads again.

import type {
	AcpActivity,
	AcpConversation,
	AcpMessage,
	AcpQuestion,
	AcpTask,
	AutomationMode,
	ExternalWait,
	KnowledgeEntry,
	ProjectAccess,
	ProjectAutomation,
} from "./api.js";
import { openAcpSocket } from "./api.js";

export type AcpLiveEvent =
	/**
	 * `initial`: the socket was already up when the listener subscribed —
	 * nothing it could miss happened between its subscription and this
	 * (a load it makes now is complete). Without it, a hello: a first
	 * connection or a reconnect, after which everything is read again.
	 */
	| { type: "open"; initial?: true }
	| { type: "down" }
	/**
	 * The first connection has not said hello FIRST_LOAD_WAIT_MS after it
	 * started: load now (its `open` will follow and read again).
	 */
	| { type: "slow" }
	| { type: "message"; message: AcpMessage }
	| { type: "question"; question: AcpQuestion }
	| { type: "activity"; agent: string; events: AcpActivity[] }
	| { type: "agents" }
	| { type: "conversation"; conversation: AcpConversation }
	/** A task written: its declared part (what is derived comes with a read). */
	| { type: "task"; task: AcpTask }
	/** The person saved a message, or unsaved it (#147). */
	| { type: "saved"; messageId: number; saved: boolean }
	/** Knowledge (#523): an entry written (its list view), or purged. */
	| {
			type: "knowledge";
			knowledge?: KnowledgeEntry;
			purged?: { id: number; projectId: string | null };
	  }
	/** Stage 5B: a wait changed (declared, read, met, expired, cancelled). */
	| { type: "wait"; projectId: string; wait: ExternalWait }
	/** 8D: one of the person's reminders changed (declared, delivered, done, snoozed, cancelled). */
	| { type: "reminder"; projectId: string; id: number }
	/** Stage 5B: a project's mode, repo or read state changed. */
	/** `continuation` is the bare mode here; only the page's is the block with the cap. */
	| ({ type: "automation"; continuation?: AutomationMode } & ProjectAutomation)
	| ({ type: "automation-access" } & ProjectAccess)
	/** I-14: a root crossed 80 % of its budget (once per root and limit). */
	| {
			type: "budget-warn";
			projectId: string;
			task: { id: number; title: string; used: number; limit: number };
	  }
	/** 5C: the server-wide stop was put or taken off (admin). */
	| { type: "automation-stop"; stopped: boolean; since: string | null }
	/** Deleted for good: a topic (`conversationId`), or one part of the Archive (`projectId` | `agent`). */
	| { type: "deleted"; conversationId?: string; projectId?: string; agent?: string };

type Listener = (ev: AcpLiveEvent) => void;

// Waiting for the hello saves one REST read per listener when the socket opens
// fast; on a phone whose WebSocket over the Tunnel is slow or never opens
// (no hello, no close), waiting longer would leave the screen empty until the
// fallback poll. A slow connection pays the double read instead.
const FIRST_LOAD_WAIT_MS = 1_000;

const listeners = new Set<Listener>();
/**
 * Told when the socket comes up, an outage is announced, or it closes for
 * lack of listeners (`idle`) — without being a listener: watching the state
 * never keeps the socket open (acpLiveBanner.ts).
 */
const stateWatchers = new Set<(s: AcpLiveState) => void>();
/** Told every event too, likewise without keeping the socket open (acpReplyNotice.ts). */
const eventWatchers = new Set<Listener>();
let sock: WebSocket | null = null;
let up = false;
/** "down" was announced for the current outage (once per outage, also before the first hello). */
let downSaid = false;
/** When the connection on its way started (`Date.now()`). */
let connectingSince = 0;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

export type AcpLiveState = "up" | "down" | "idle";

function setState(st: AcpLiveState): void {
	for (const fn of [...stateWatchers]) {
		try {
			fn(st);
		} catch (err) {
			console.error("[acp-live]", err);
		}
	}
}

function emit(ev: AcpLiveEvent): void {
	for (const fn of [...listeners, ...eventWatchers]) {
		try {
			fn(ev);
		} catch (err) {
			console.error("[acp-live]", err);
		}
	}
}

function connect(): void {
	if (sock || listeners.size === 0) return;
	let s: WebSocket;
	try {
		s = openAcpSocket();
	} catch {
		announceDown();
		schedule();
		return;
	}
	sock = s;
	connectingSince = Date.now();
	s.onmessage = (e) => {
		let ev: { type?: string } & Record<string, unknown>;
		try {
			ev = JSON.parse(String(e.data));
		} catch {
			return;
		}
		if (ev.type === "hello") {
			up = true;
			downSaid = false;
			retry = 0;
			setState("up");
			emit({ type: "open" });
		} else if (
			ev.type === "message" ||
			ev.type === "question" ||
			ev.type === "activity" ||
			ev.type === "agents" ||
			ev.type === "conversation" ||
			ev.type === "task" ||
			ev.type === "deleted" ||
			ev.type === "saved" ||
			ev.type === "knowledge" ||
			ev.type === "wait" ||
			ev.type === "reminder" ||
			ev.type === "automation" ||
			ev.type === "automation-access" ||
			ev.type === "automation-stop" ||
			ev.type === "budget-warn"
		)
			emit(ev as AcpLiveEvent);
	};
	s.onclose = () => {
		if (sock !== s) return;
		sock = null;
		up = false;
		// Also when it never opened: a first connection refused before its hello
		// must still start the listeners' REST poll until a socket works.
		announceDown();
		schedule();
	};
	s.onerror = () => s.close();
}

function announceDown(): void {
	if (downSaid) return;
	downSaid = true;
	setState("down");
	emit({ type: "down" });
}

function schedule(): void {
	if (retryTimer || listeners.size === 0) return;
	const delay = Math.min(30_000, 1_000 * 2 ** retry++);
	retryTimer = setTimeout(() => {
		retryTimer = null;
		connect();
	}, delay);
}

/** True while the socket is open and delivering. */
export function acpLiveUp(): boolean {
	return up;
}

/** Where the socket is now: up, in an announced outage, or neither (not needed, or connecting). */
export function acpLiveState(): AcpLiveState {
	return up ? "up" : downSaid ? "down" : "idle";
}

export function watchAcpLiveState(fn: (s: AcpLiveState) => void): () => void {
	stateWatchers.add(fn);
	return () => stateWatchers.delete(fn);
}

/** Every event while the socket is open for someone else; never opens or holds it. */
export function watchAcpEvents(fn: Listener): () => void {
	eventWatchers.add(fn);
	return () => eventWatchers.delete(fn);
}

export function subscribeAcp(fn: Listener): () => void {
	listeners.add(fn);
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = null;
	connect();
	if (up) queueMicrotask(() => listeners.has(fn) && fn({ type: "open", initial: true }));
	// A listener joining during an outage polls too.
	else if (downSaid) queueMicrotask(() => listeners.has(fn) && fn({ type: "down" }));
	// Connecting: the hello (or a close) is its first signal, unless it takes
	// too long — counted from the connection's start, so a listener joining a
	// connection already on its way waits only for what is left.
	const slowTimer =
		up || downSaid
			? null
			: setTimeout(
					() => {
						if (listeners.has(fn) && !up && !downSaid) fn({ type: "slow" });
					},
					Math.max(0, connectingSince + FIRST_LOAD_WAIT_MS - Date.now()),
				);
	return () => {
		if (slowTimer) clearTimeout(slowTimer);
		listeners.delete(fn);
		if (listeners.size === 0 && !idleTimer)
			// Closed a little later: switching between two chats keeps the socket.
			idleTimer = setTimeout(() => {
				idleTimer = null;
				if (listeners.size > 0) return;
				const s = sock;
				sock = null;
				up = false;
				s?.close();
				// An outage stays announced (the next listener is told `down`).
				if (!downSaid) setState("idle");
			}, 5_000);
	};
}

// A tab coming back from the background (mobile) re-checks the socket at once.
if (typeof document !== "undefined")
	document.addEventListener("visibilitychange", () => {
		if (!document.hidden && listeners.size > 0 && !sock) {
			if (retryTimer) clearTimeout(retryTimer);
			retryTimer = null;
			retry = 0;
			connect();
		}
	});
