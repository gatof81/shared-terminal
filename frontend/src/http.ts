/**
 * http.ts — the transport every REST client goes through: the backend's
 * address, the in-memory auth mirror, `apiFetch` and the one error a failed
 * request becomes (`ApiError`). It imports nothing of the app, so every
 * client can depend on it.
 */

// VITE_API_URL should point to the backend (via Cloudflare Tunnel or localhost)
// e.g. https://api.terminal.yourdomain.com
const BACKEND_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3001";
export const API_BASE = `${BACKEND_URL}/api`;
// http(s) → ws(s) for the same host: the bootstrap live-tail and /ws/acp.
export const WS_BASE = BACKEND_URL.replace(/^http/, "ws");

// ── Auth mirror (#18, #50) ──────────────────────────────────────────────────
//
// The JWT lives in an httpOnly cookie that JS cannot read. The booleans below
// are an in-memory mirror so the UI can route (login vs app, hide vs show
// admin features) without a round-trip per navigation. Hydrated on boot from
// /auth/status, updated on login/register/logout/401 (api.ts).

let loggedIn = false;
let admin = false;
let lead = false;
// The auth generation: bumped by every change of the mirror above (and by
// every logout, changed or not). A request remembers the generation it was
// sent under, and an answer may only act on the mirror while that is still
// the current one — an answer that belongs to an earlier account (a 401,
// a /auth/status, a login a logout overtook) can never touch a later one.
let epoch = 0;

export function setAuthMirror(isIn: boolean, isAdmin: boolean, isLead: boolean): void {
	if (loggedIn === isIn && admin === isAdmin && lead === isLead) return;
	loggedIn = isIn;
	admin = isAdmin;
	lead = isLead;
	epoch++;
}

/** A logout bumps the generation even when the mirror was already clear:
 *  a login in flight right now must learn that it was overtaken. */
export function bumpAuthEpoch(): void {
	epoch++;
}

/** The current auth generation (see `epoch`). */
export function authEpoch(): number {
	return epoch;
}

export function isLoggedIn(): boolean {
	return loggedIn;
}

/** True iff `users.is_admin = 1` for the current session (#50). Gates
 *  invite-mint UI in main.ts. Refreshes on every /auth/status call so a
 *  promotion / demotion takes effect on the next reload. */
export function isAdmin(): boolean {
	return admin;
}

/** True iff the user leads at least one group (#201e). Gates the
 *  "My groups" button in main.ts. Same refresh shape as `isAdmin()`
 *  — hydrated from /auth/status, login, register; cleared on logout
 *  and on 401. An admin who happens to also lead a group sees both
 *  buttons. */
export function isLead(): boolean {
	return lead;
}

/** Fired by `apiFetch` once per 401-burst after flipping `loggedIn` to false —
 * main.ts listens to perform UI teardown. See `expireOn401` for the emit guard. */
export const SESSION_EXPIRED_EVENT = "st:session-expired";

/** What a request remembers when it leaves, for `expireOn401`. */
export interface SentAuth {
	auth: boolean;
	epoch: number;
}

export function sentAuth(): SentAuth {
	return { auth: loggedIn, epoch };
}

/**
 * Centralised stale-cookie handling (#95), for `apiFetch` and the two XHR
 * uploads. Without this, the 15 s session poll toasts an error every 15 s
 * forever once the JWT expires, because nothing else flips `loggedIn` on 401.
 *
 * - `sent.auth` ("we believed we were logged in when this request started")
 *   distinguishes authed 401s from unauthed ones like a wrong-password
 *   /auth/login on a logged-out session — we mustn't pretend a session
 *   existed when one didn't. Captured before the request, so a concurrent
 *   flip of `loggedIn` doesn't change how the 401 is classified.
 * - 401 is specifically "session stale"; 403 is policy and must not
 *   trigger a logout.
 * - The `loggedIn` check dedups concurrent 401 bursts (session poll +
 *   a user-triggered call racing): the first one through flips it
 *   false and the rest see false, so the event fires exactly once.
 * - `sent.epoch` drops a 401 that belongs to an earlier account (one sent
 *   for an account that has since logged out and another logged in); it
 *   also dedups the burst: the first 401 bumps the generation.
 */
export function expireOn401(sent: SentAuth, status: number): void {
	if (sent.auth && status === 401 && loggedIn && sent.epoch === epoch) {
		setAuthMirror(false, false, false);
		window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
	}
}

// ── Fetch wrapper ───────────────────────────────────────────────────────────

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
	// FormData carries its own multipart boundary — letting us set
	// Content-Type would clobber that and the server would fail to
	// parse the upload. Skip the JSON default in that case.
	const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
	const headers: Record<string, string> = {
		...(isFormData ? {} : { "Content-Type": "application/json" }),
		...((init?.headers as Record<string, string>) ?? {}),
	};
	const sent = sentAuth();
	// `credentials: "include"` is mandatory for cookie-based auth across
	// origins (frontend on Pages, backend on Tunnel). Without it the
	// browser silently drops the auth cookie.
	const res = await fetch(`${API_BASE}${path}`, {
		...init,
		headers,
		credentials: "include",
	});
	expireOn401(sent, res.status);
	return res;
}

// ── Errors ──────────────────────────────────────────────────────────────────

/**
 * A request the backend refused (or that got no answer: `status` 0). The one
 * error shape every client throws, so a screen reads `status` and `code` the
 * same way whatever it called — and turns them into words with `errorText`
 * (ui.ts), never by showing `message`.
 */
export class ApiError extends Error {
	constructor(
		/** The HTTP status; 0: no answer (network, aborted). */
		readonly status: number,
		/** The backend's code (`not-found`, `stale`, `busy`…); null: it sent none. */
		readonly code: string | null,
		/** The server's own sentence when it sent one, else its code, else the client's fallback. */
		message: string,
		/** The whole JSON body (`stale` brings `sha256`, `hierarchy` its `reason`…); {} without one. */
		readonly body: Record<string, unknown> = {},
	) {
		super(message);
		this.name = "ApiError";
	}
}

export function isApiError(e: unknown): e is ApiError {
	return e instanceof ApiError;
}

// A backend code is kebab-case (`message-not-found`); anything else in
// `error` is an English sentence from an older route ("Session not found").
const CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The backend has two conventions for a refusal, and this reads both:
 * - ACP, sessions, projects: `{ error: <code>, message?: <sentence> }`;
 * - Files, Git, push: `{ error: <sentence>, code: <code> }`.
 * `code` is never a sentence, so a screen can switch on it safely.
 */
export function errorFromBody(status: number, raw: unknown, fallback: string): ApiError {
	const body = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
	const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
	const error = str(body.error);
	const code = str(body.code) ?? (error !== null && CODE.test(error) ? error : null);
	return new ApiError(status, code, str(body.message) ?? error ?? fallback, body);
}

/** The ApiError a non-2xx response stands for (its body read as JSON when it has one). */
export async function apiError(res: Response, fallback = `HTTP ${res.status}`): Promise<ApiError> {
	return errorFromBody(res.status, await res.json().catch(() => null), fallback);
}

/** The same, but `message` is the client's own (it never showed the server's words): a code still travels. */
export async function apiErrorSaying(res: Response, message: string): Promise<ApiError> {
	const e = await apiError(res);
	return new ApiError(e.status, e.code, message, e.body);
}

/** A fetch that never answered (offline, DNS, CORS, aborted) as an ApiError with status 0. */
export function noAnswer(err: unknown): ApiError {
	return new ApiError(0, null, err instanceof Error ? err.message : "network");
}

/** `apiFetch` + JSON: the body on a 2xx, an ApiError otherwise. */
export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await apiFetch(path, init);
	const body: unknown = await res.json().catch(() => ({}));
	if (!res.ok) throw errorFromBody(res.status, body, `HTTP ${res.status}`);
	return body as T;
}
