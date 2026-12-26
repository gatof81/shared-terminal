/**
 * api.ts — REST client for the shared-terminal backend.
 */

import { withAuthLock } from "./authLock.js";

export { AuthBusyError } from "./authLock.js";

// VITE_API_URL should point to the backend (via Cloudflare Tunnel or localhost)
// e.g. https://api.terminal.yourdomain.com
const BACKEND_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3001";
const API_BASE = `${BACKEND_URL}/api`;
// http(s) → ws(s) for the same host. Used by the bootstrap live-tail
// channel (PR 185b2b) and could be reused by the terminal-attach WS
// helper if it ever moves into this module.
const WS_BASE = BACKEND_URL.replace(/^http/, "ws");

// ── Auth state (#18, #50) ───────────────────────────────────────────────────
//
// The JWT lives in an httpOnly cookie that JS cannot read. The booleans below
// are an in-memory mirror so the UI can route (login vs app, hide vs show
// admin features) without a round-trip per navigation. Hydrated on boot from
// /auth/status, updated on login/register/logout/401.

let _loggedIn = false;
let _isAdmin = false;
let _isLead = false;
// The auth generation: bumped by every change of the mirror above (and by
// every logout, changed or not). A request remembers the generation it was
// sent under, and an answer may only act on the mirror while that is still
// the current one — an answer that belongs to an earlier account (a 401,
// a /auth/status, a login a logout overtook) can never touch a later one.
let authEpoch = 0;
/** The account's «Pantalla inicial» as last read; null: not read for this account. */
let _homeScreen: HomeScreen | null = null;

function setAuthMirror(loggedIn: boolean, admin: boolean, lead: boolean): void {
	if (_loggedIn === loggedIn && _isAdmin === admin && _isLead === lead) return;
	// Another account (or none): its start screen is not known until read.
	_homeScreen = null;
	_loggedIn = loggedIn;
	_isAdmin = admin;
	_isLead = lead;
	authEpoch++;
}

/** How long a login, register or status probe waits for an auth transition
 *  in flight (in any tab with Web Locks; in this tab only without them)
 *  before giving up WITHOUT sending —
 *  see authLock.ts. Generous: the only thing it waits for is the previous
 *  request's answer. */
export const AUTH_WAIT_MS = 10_000;
// #200 — effective per-session resource caps mirrored from /auth/status
// so the create-session form's CPU input `max` and the bounds hint can
// reflect operator-lowered caps. Defaults match the v1 ceilings so a
// pre-cap-aware backend (or a status fetch that hasn't completed yet)
// surfaces the same numbers the form would have shown before #200.
let _resourceCaps: { cpuMaxCores: number; memMaxMiB: number } = {
	cpuMaxCores: 8,
	memMaxMiB: 16 * 1024,
};

export function isLoggedIn(): boolean {
	return _loggedIn;
}

/** True iff `users.is_admin = 1` for the current session (#50). Gates
 *  invite-mint UI in main.ts. Refreshes on every /auth/status call so a
 *  promotion / demotion takes effect on the next reload. */
export function isAdmin(): boolean {
	return _isAdmin;
}

/** True iff the user leads at least one group (#201e). Gates the
 *  "My groups" button in main.ts. Same refresh shape as `isAdmin()`
 *  — hydrated from /auth/status, login, register; cleared on logout
 *  and on 401. An admin who happens to also lead a group sees both
 *  buttons. */
export function isLead(): boolean {
	return _isLead;
}

/** Effective per-session caps from the backend (#200). Mirrored on
 *  every /auth/status call so an operator change picks up on the next
 *  page reload. The create-session form reads these to set the CPU
 *  input `max` and the bounds hint text — without this the form
 *  would advertise the v1 ceiling and the user would hit a 400 with
 *  an operator-named env var they can't act on. Returns a fresh
 *  object so callers can't mutate the module state by reference. */
export function getResourceCaps(): { cpuMaxCores: number; memMaxMiB: number } {
	return { ..._resourceCaps };
}

/** Fired by `apiFetch` once per 401-burst after flipping `_loggedIn` to false —
 * main.ts listens to perform UI teardown. See apiFetch for the emit guard. */
export const SESSION_EXPIRED_EVENT = "st:session-expired";

// ── Auth API ────────────────────────────────────────────────────────────────

export interface AuthStatus {
	needsSetup: boolean;
	authenticated: boolean;
	isAdmin: boolean;
	/** Surfaced alongside isAdmin (#201e). Always present in fresh
	 *  responses; older backends (pre-#201e) omit it — fall back to
	 *  `false` defensively when the field is missing so a stale cached
	 *  client + new server, or vice versa, doesn't surface undefined. */
	isLead?: boolean;
	/** Effective per-session resource caps (#200). Same backwards-
	 *  compatible shape — pre-#200 backends omit the field and the
	 *  client falls back to the hardcoded v1 ceilings. Units mirror
	 *  the form: cores (decimal) and MiB (integer). */
	resourceCaps?: { cpuMaxCores: number; memMaxMiB: number };
	/** Etapa 8B (spec-8b-ajustes §9.1): the person's start screen, with a session only. */
	homeScreen?: HomeScreen;
}

/** «Pantalla inicial» (ux-manager §11.2): kept per user by the backend. */
export type HomeScreen = "overview" | "manager";

export async function checkAuthStatus(): Promise<AuthStatus> {
	// Shared mode: never sent while a login/logout of this browser (of
	// this tab only, where Web Locks are missing — authLock.ts) is in
	// flight, so it never reads a cookie that transition is about to
	// replace or delete (authLock.ts).
	return withAuthLock("shared", fetchAuthStatus, AUTH_WAIT_MS);
}

async function fetchAuthStatus(): Promise<AuthStatus> {
	const epoch = authEpoch;
	const res = await apiFetch("/auth/status");
	// An error body says nothing about the account: reading it as a status
	// would look like "signed out, no setup needed". The mirror stays as it was.
	if (!res.ok) throw new AuthStatusError(res.status);
	const data = (await res.json()) as AuthStatus;
	if (epoch !== authEpoch) {
		// The mirror changed while this was in flight (a logout, a 401):
		// the answer describes the account before that change. Answer
		// with the CURRENT identity so no caller routes on the stale one.
		return { ...data, authenticated: _loggedIn, isAdmin: _isAdmin, isLead: _isLead };
	}
	// The server is the source of truth for cookie presence + admin
	// + lead status. Mirror all three so isLoggedIn() / isAdmin() /
	// isLead() can answer instantly thereafter.
	setAuthMirror(data.authenticated, data.isAdmin, data.isLead === true);
	// #200: mirror caps if present. A pre-#200 backend omits the field
	// and leaves the v1 defaults in place — same hardcoded ceilings the
	// form would have used before this PR.
	if (
		data.resourceCaps &&
		Number.isFinite(data.resourceCaps.cpuMaxCores) &&
		Number.isFinite(data.resourceCaps.memMaxMiB)
	) {
		_resourceCaps = {
			cpuMaxCores: data.resourceCaps.cpuMaxCores,
			memMaxMiB: data.resourceCaps.memMaxMiB,
		};
	}
	if (data.authenticated) _homeScreen = data.homeScreen === "manager" ? "manager" : "overview";
	return data;
}

/** The account's start screen as last read (null: not read since the last sign-in). */
export function homeScreenPref(): HomeScreen | null {
	return _homeScreen;
}

/**
 * `PUT /api/auth/home-screen` (spec-8b-ajustes §9.1): 400 `bad-home-screen`,
 * 409 `no-manager`. The mirror follows the answer, never the request.
 */
export async function setHomeScreen(homeScreen: HomeScreen): Promise<HomeScreen> {
	const epoch = authEpoch;
	const res = await apiFetch("/auth/home-screen", {
		method: "PUT",
		body: JSON.stringify({ homeScreen }),
	});
	const body = (await res.json().catch(() => ({}))) as { homeScreen?: HomeScreen; error?: string };
	if (!res.ok)
		throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), {
			status: res.status,
			code: body.error,
		});
	const saved = body.homeScreen === "manager" ? "manager" : "overview";
	if (epoch === authEpoch) _homeScreen = saved;
	return saved;
}

/** /auth/status answered with an HTTP error: who is signed in is unknown. */
export class AuthStatusError extends Error {
	constructor(readonly status: number) {
		super(`/auth/status answered ${status}`);
		this.name = "AuthStatusError";
	}
}

export class InviteRequiredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InviteRequiredError";
	}
}

export interface AuthSuccess {
	userId: string;
	isAdmin: boolean;
	/** Same defensive optionality as `AuthStatus.isLead` — older
	 *  backends omit it, new accounts via /auth/register hardcode false. */
	isLead?: boolean;
}

/** A logout (or an expiry) started while this login/register was in flight:
 *  its answer belongs to an account the person already left. The cookie it
 *  set is deleted by that logout, which is queued behind it (authLock.ts). */
export class AuthSupersededError extends Error {
	constructor() {
		super("Signed out while signing in — please sign in again.");
		this.name = "AuthSupersededError";
	}
}

export async function register(
	username: string,
	password: string,
	inviteCode?: string,
): Promise<AuthSuccess> {
	return withAuthLock(
		"exclusive",
		() => registerLocked(username, password, inviteCode),
		AUTH_WAIT_MS,
	);
}

async function registerLocked(
	username: string,
	password: string,
	inviteCode?: string,
): Promise<AuthSuccess> {
	const epoch = authEpoch;
	const res = await apiFetch("/auth/register", {
		method: "POST",
		body: JSON.stringify({ username, password, inviteCode }),
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		if (res.status === 403) {
			throw new InviteRequiredError(body.error ?? "Invite code required");
		}
		throw new Error(body.error ?? "Registration failed");
	}
	const data = (await res.json()) as AuthSuccess;
	if (epoch !== authEpoch) throw new AuthSupersededError();
	setAuthMirror(true, data.isAdmin, data.isLead === true);
	return data;
}

export async function login(username: string, password: string): Promise<AuthSuccess> {
	// Exclusive: the request leaves only once every earlier transition of
	// this browser (this tab only without Web Locks) has its answer, so
	// this login's Set-Cookie is the last
	// one applied — a logout still in flight cannot delete it afterwards.
	return withAuthLock("exclusive", () => loginLocked(username, password), AUTH_WAIT_MS);
}

async function loginLocked(username: string, password: string): Promise<AuthSuccess> {
	const epoch = authEpoch;
	const res = await apiFetch("/auth/login", {
		method: "POST",
		body: JSON.stringify({ username, password }),
	});
	if (!res.ok) {
		const body = await res.json();
		throw new Error(body.error ?? "Login failed");
	}
	const data = (await res.json()) as AuthSuccess;
	if (epoch !== authEpoch) throw new AuthSupersededError();
	setAuthMirror(true, data.isAdmin, data.isLead === true);
	return data;
}

export async function logout(): Promise<void> {
	// POST is the canonical HTTP verb for state-changing operations.
	// The CSRF guard in production is the CORS + Content-Type preflight,
	// not SameSite — the cookie is SameSite=None there to permit
	// cross-site delivery on the Pages → Tunnel deploy. The endpoint is
	// unauthenticated server-side because we don't want a stale cookie
	// to lock the user out of clearing it; the only consequence of a
	// forced cross-site logout is user inconvenience.
	//
	// Swallow network errors so a logout-while-offline still tears down
	// local state. The server's view becomes consistent on the next
	// /auth/status round-trip after the user comes back online.
	//
	// The mirror is cleared BEFORE the request leaves, never after it
	// answers: a logout that answers late — after the person has signed
	// in again on the same tab — must not flip the new login's
	// `isLoggedIn` / `isAdmin` / `isLead` back to false (the poll would
	// stop, Back/Forward would be ignored and a real 401 would no longer
	// route to the login view).
	setAuthMirror(false, false, false);
	// Bumped even when the mirror was already clear (the session-expired
	// path clears it first): a login in flight right now must learn that
	// it was overtaken.
	authEpoch++;
	// The POST itself waits for the lock, without a deadline: a logout is
	// never skipped (the cookie must go), and every login/status probe
	// started after it queues behind it until its answer — its cookie
	// delete — has landed. Nothing aborts it (authLock.ts says why).
	await withAuthLock("exclusive", async () => {
		try {
			await apiFetch("/auth/logout", { method: "POST" });
		} catch {
			/* network down — local teardown is what the user actually wants */
		}
	});
}

/**
 * End every signed-in session of the account, this one included: the server
 * stops accepting every cookie issued so far and clears this one. Throws when
 * the server did not confirm it — the sessions are then as they were, and the
 * caller keeps the person signed in. The local teardown is `logout()`'s.
 */
export async function logoutAll(): Promise<void> {
	// Exclusive like login/logout: its answer deletes the cookie.
	await withAuthLock("exclusive", async () => {
		const res = await apiFetch("/auth/logout-all", { method: "POST" });
		if (!res.ok) throw new Error(`logout-all: HTTP ${res.status}`);
	});
}

// ── Session types ───────────────────────────────────────────────────────────

export interface SessionInfo {
	sessionId: string;
	name: string;
	status: "running" | "stopped" | "terminated" | "failed";
	containerId: string | null;
	containerName: string;
	createdAt: string;
	lastConnectedAt: string | null;
	cols: number;
	rows: number;
	envVars: Record<string, string>;
	// #271 — surfaced to the user so the sidebar can show their own
	// session's caps + live cgroup usage without going through the
	// admin dashboard. `null` cap means the session uses the spawn
	// default; `null` usage means the session isn't running OR the
	// stats fetch failed (status disambiguates).
	cpuLimit: number | null;
	memLimit: number | null;
	usage: {
		cpuPercent: number;
		memBytes: number;
		memLimitBytes: number;
		memPercent: number;
	} | null;
}

// ── Projects (ACP agents take part in one) ──────────────────────────────────

type Allowed = { allowed: true } | { allowed: false; reason: string };

export interface ProjectSummary {
	projectId: string;
	name: string;
	createdAt: string;
	/** ACP agents in the project. */
	agentCount: number;
}

export interface ProjectsResponse {
	projects: ProjectSummary[];
	can: { createProject: Allowed };
}

export interface CreatedProject extends ProjectSummary {
	replayed: boolean;
}

/**
 * What a project request came back with. `code` is the server's `error`, or
 * one of the client's own: "network" (no answer: a write's outcome is NOT
 * known), "bad-answer" (a 2xx without the expected body), "stale" (answered
 * for an account that is no longer the signed-in one: drop it).
 */
export type ProjectAnswer<T> =
	| { ok: true; status: number; body: T }
	| { ok: false; status: number; code: string };

async function projectRequest<T>(
	path: string,
	init: RequestInit | undefined,
	valid: (body: unknown) => body is T,
): Promise<ProjectAnswer<T>> {
	const epoch = authEpoch;
	let res: Response;
	try {
		res = await apiFetch(path, init);
	} catch {
		return { ok: false, status: 0, code: epoch !== authEpoch ? "stale" : "network" };
	}
	const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
	if (epoch !== authEpoch) return { ok: false, status: res.status, code: "stale" };
	if (res.ok) {
		if (res.status === 204 || valid(body)) return { ok: true, status: res.status, body: body as T };
		return { ok: false, status: res.status, code: "bad-answer" };
	}
	const code =
		typeof body === "object" &&
		body !== null &&
		typeof (body as { error?: unknown }).error === "string"
			? (body as { error: string }).error
			: "";
	return { ok: false, status: res.status, code };
}

const isObj = (b: unknown): b is Record<string, unknown> => typeof b === "object" && b !== null;

export function fetchProjects(): Promise<ProjectAnswer<ProjectsResponse>> {
	return projectRequest(
		"/projects",
		undefined,
		(b): b is ProjectsResponse => isObj(b) && Array.isArray(b.projects),
	);
}

export function createProject(
	name: string,
	clientRequestId: string,
): Promise<ProjectAnswer<CreatedProject>> {
	return projectRequest(
		"/projects",
		{ method: "POST", body: JSON.stringify({ name, clientRequestId }) },
		(b): b is CreatedProject => isObj(b) && typeof b.projectId === "string",
	);
}

/** Rename a live project (`PATCH /projects/:pid {name}`): the updated summary. */
export function renameProject(
	projectId: string,
	name: string,
): Promise<ProjectAnswer<ProjectSummary>> {
	return projectRequest(
		`/projects/${encodeURIComponent(projectId)}`,
		{ method: "PATCH", body: JSON.stringify({ name }) },
		(b): b is ProjectSummary =>
			isObj(b) && typeof b.projectId === "string" && typeof b.name === "string",
	);
}

/** Archive: the project leaves every list; its agents leave it. */
export function archiveProject(projectId: string): Promise<ProjectAnswer<null>> {
	return projectRequest(
		`/projects/${encodeURIComponent(projectId)}`,
		{ method: "DELETE" },
		(b): b is null => b === null,
	);
}

// ── Session API ─────────────────────────────────────────────────────────────

/**
 * Typed env-var entry on the wire (#186 / PR 186c). Mirrors the
 * backend `EnvVarEntryInput` discriminated union from
 * `backend/src/sessionConfig.ts`. Both `plain` and `secret` carry
 * plaintext `value`; the backend encrypts secret values before they
 * reach the database, so plaintext is in scope only inside the request handler.
 * `secret-slot` is template-load-only (#195) and rejected at POST.
 */
export type EnvVarEntryInput =
	| { name: string; type: "plain"; value: string }
	| { name: string; type: "secret"; value: string }
	| { name: string; type: "secret-slot" };

/**
 * Typed session configuration sent under POST /sessions `body.config`.
 *
 * Mirrors `SessionConfigSchema` in the backend (`backend/src/sessionConfig.ts`).
 * Every sub-field is optional; today the new-session modal only fills in the
 * `name` (Basics tab) and `envVars` (Env tab) and leaves the rest undefined
 * — children of epic #184 (#188, #190, #191, #194) flesh out their respective
 * fields as they ship. Keep this in sync with the backend Zod schema or the
 * call will 400.
 */
export interface SessionConfigPayload {
	workspaceStrategy?: "preserve" | "clone";
	cpuLimit?: number;
	memLimit?: number;
	idleTtlSeconds?: number;
	postCreateCmd?: string;
	postStartCmd?: string;
	// #188: single-repo today; multi-repo deferred to #197.
	repo?: {
		url: string;
		ref?: string;
		target?: string;
		auth: "none" | "pat" | "ssh";
		depth?: number | null;
	} | null;
	// Credential blob for `repo.auth` ∈ {pat, ssh}. Plaintext on the
	// wire — the backend encrypts before persistence (#188 PR 188b).
	auth?: {
		pat?: string;
		ssh?: { privateKey: string; knownHosts: string };
	};
	// #191 — git identity / dotfiles / agent config seed. All three
	// are independent and skippable; the backend's bootstrap runner
	// walks each stage in declared order and runs only the configured
	// ones. `null` is the wire-shape signal for "explicitly not
	// configured" (treated identically to omission).
	gitIdentity?: { name: string; email: string } | null;
	dotfiles?: {
		url: string;
		ref?: string | null;
		installScript?: string | null;
	} | null;
	agentSeed?: {
		settings?: string | null;
		claudeMd?: string | null;
	} | null;
	// #190 PR 190a — typed `{ container, public }` shape. `protocol` is
	// intentionally absent in v1 (every port goes through the HTTP/WS
	// dispatcher in 190c). 190d wires the form against this type.
	// #198 — optional advisory `readiness` probe polled during bootstrap;
	// omit the field entirely for "no probe" (never send an empty path).
	ports?: Array<{ container: number; public: boolean; readiness?: PortReadiness }>;
	// #190 PR 190a — session-level toggle that re-grants
	// CAP_NET_BIND_SERVICE on `docker run` so the in-container process
	// can bind to ports < 1024. Required when any `ports[].container` is
	// privileged (the backend's superRefine rejects the config otherwise).
	allowPrivilegedPorts?: boolean;
	envVars?: EnvVarEntryInput[];
	// #277 — when true, the bootstrap pipeline writes a `.env` file
	// at the workspace root from `envVars`. Off by default; the env-
	// tab checkbox flips it on. Omission / `false` mean the file is
	// not written (no clobber risk on a respawn into a workspace the
	// user has been editing).
	writeEnvFile?: boolean;
}

// ── Bootstrap live-tail WS (#185 / PR 185b2b) ───────────────────────────────

/** Server → client message shape on `/ws/bootstrap/<sessionId>`. */
export type BootstrapServerMessage =
	| { type: "output"; data: string }
	| { type: "done"; success: true }
	| { type: "fail"; exitCode: number; error?: string; stage?: string }
	| { type: "error"; message: string };

export interface BootstrapHandlers {
	onOutput(chunk: string): void;
	/** `stage` (#252) names the pipeline stage that failed
	 *  (`gitIdentity` / `clone` / `dotfiles` / `agentSeed` /
	 *  `postCreate`) so the UI can render an accurate error.
	 *  Undefined for the synthetic-error path (auth fail before
	 *  any stage runs) or success. */
	onDone(success: boolean, exitCode: number | null, error?: string, stage?: string): void;
}

/**
 * Open the bootstrap live-tail WS for a session. Returns a `close()`
 * thunk so the modal can tear it down on cancel. Auth is via the
 * httpOnly JWT cookie — the browser auto-attaches it on the WS
 * upgrade. The server handles late subscribers by replaying buffered
 * output + the terminal message, so a slow connect doesn't lose log
 * lines.
 *
 * Failure modes:
 *   - WS close before any message: the server dropped us (auth fail,
 *     ownership fail). Surface as a synthetic `fail` so the modal
 *     doesn't sit on a stuck spinner.
 *   - JSON parse error on a frame: log + skip; the next frame can
 *     still recover.
 */
export function openBootstrapWs(
	sessionId: string,
	handlers: BootstrapHandlers,
): { close: () => void } {
	const ws = new WebSocket(`${WS_BASE}/ws/bootstrap/${encodeURIComponent(sessionId)}`);
	let terminal = false;

	ws.addEventListener("message", (e) => {
		let msg: BootstrapServerMessage;
		try {
			msg = JSON.parse(e.data as string) as BootstrapServerMessage;
		} catch {
			console.warn("[bootstrap] dropped malformed frame");
			return;
		}
		if (msg.type === "output") {
			handlers.onOutput(msg.data);
		} else if (msg.type === "done") {
			terminal = true;
			// Server's `done` message has no exitCode field — postCreate
			// exited zero by definition (otherwise we'd be in `fail`).
			// Pass null to match the `exitCode: number | null` type's
			// "not explicitly carried on the wire" semantic, rather than
			// hardcoding 0 which a future caller reading `exitCode` on
			// the success path would mistake for an explicit known
			// value. See #208 round 1 NIT.
			handlers.onDone(true, null);
		} else if (msg.type === "fail") {
			terminal = true;
			handlers.onDone(false, msg.exitCode, msg.error, msg.stage);
		} else if (msg.type === "error") {
			// Server-side auth/path failure — don't get a `fail`
			// message after this, just a close. Hand a synthetic
			// terminal up to the modal so it doesn't hang.
			terminal = true;
			handlers.onDone(false, null, msg.message);
		}
	});

	ws.addEventListener("close", () => {
		if (terminal) return;
		// Server dropped us before sending a terminal. Most likely
		// the session vanished or the broadcaster GC'd the entry.
		// Synthetic fail so the modal can render an error instead
		// of waiting indefinitely.
		handlers.onDone(false, null, "Bootstrap channel closed unexpectedly");
	});

	return {
		close: () => {
			// Mark `terminal` BEFORE the close so the asynchronous
			// `close` event handler's guard short-circuits and we
			// don't synthesize a fake `fail` message for an
			// intentional cancel (PR #208 round 3). Without this the
			// modal would render "Bootstrap channel closed unexpectedly"
			// every time the user closed the new-session modal during
			// a hook, even though they explicitly chose to cancel.
			terminal = true;
			try {
				ws.close(1000, "client cancelled");
			} catch {
				/* already closed */
			}
		},
	};
}

/**
 * Response shape for `POST /sessions`. The optional `bootstrapping`
 * flag is set by the backend when a `postCreateCmd` was configured
 * and the hook is running asynchronously — the modal subscribes to
 * `/ws/bootstrap/<sessionId>` to tail output and waits for the
 * terminal `done` / `fail` message before closing.
 */
export interface CreateSessionResponse extends SessionInfo {
	bootstrapping?: boolean;
	/** The Manager's create (spec-8b-ajustes §9.2): the person already had one, this is its session. */
	replayed?: boolean;
}

export async function createSession(
	name: string,
	envVars?: Record<string, string>,
	config?: SessionConfigPayload,
	acpAgent?: {
		name: string;
		projectId?: string | null;
		runtime?: string;
		model?: string;
		effort?: string;
		profile?: "manager";
	},
): Promise<CreateSessionResponse> {
	const res = await apiFetch("/sessions", {
		method: "POST",
		body: JSON.stringify(
			acpAgent ? { name, envVars, config, acpAgent } : { name, envVars, config },
		),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? "Failed to create session");
	}
	return res.json();
}

// ── Templates (#195) ────────────────────────────────────────────────────────

/**
 * Strip a SessionConfigPayload down to a template-safe shape:
 *   - `secret`-typed envVars collapse to `secret-slot` (no value);
 *   - `auth.pat` is dropped entirely (PAT material must not land in
 *     the unencrypted `templates.config` column);
 *   - `auth.ssh.privateKey` is dropped, but `knownHosts` (public
 *     fingerprints) stays — the recipient re-supplies the key on
 *     `Use template`.
 *
 * Pure function, exported so `main.ts` can call it before the API
 * request and a test can pin the contract. The backend's
 * `assertTemplateConfigShape` is the regression guard if a
 * misbehaving client tries to skip this strip — it 400s a config
 * with live credentials. Same shape the issue spec calls out.
 */
export function stripConfigForTemplate(config: SessionConfigPayload): SessionConfigPayload {
	const out: SessionConfigPayload = { ...config };
	if (config.envVars) {
		out.envVars = config.envVars.map((entry) =>
			entry.type === "secret" ? ({ name: entry.name, type: "secret-slot" } as const) : entry,
		);
	}
	if (config.auth) {
		const stripped: NonNullable<SessionConfigPayload["auth"]> = {};
		// `auth.pat` is the entire PAT credential — drop it. The
		// `repo.auth: "pat"` declaration on `config.repo` stays
		// (preserves intent for the Use-template re-prompt). The
		// schema's `allowMissingAuth: true` flag in 195a tolerates
		// the missing credential.
		if (config.auth.ssh) {
			// SSH: keep knownHosts (public), drop privateKey.
			if (config.auth.ssh.knownHosts) {
				stripped.ssh = { knownHosts: config.auth.ssh.knownHosts } as {
					privateKey: string;
					knownHosts: string;
				};
				// Type cheat: the wire type's `ssh.privateKey` is
				// declared required, but the backend accepts the
				// shape with `privateKey` absent under
				// `allowMissingAuth: true`. The cast keeps us
				// honest about the runtime shape we're sending.
				delete (stripped.ssh as { privateKey?: string }).privateKey;
			}
		}
		// Only attach `auth` if there's anything left after stripping.
		if (Object.keys(stripped).length > 0) {
			out.auth = stripped;
		} else {
			delete out.auth;
		}
	}
	return out;
}

export interface TemplateSummary {
	id: string;
	name: string;
	description: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface Template extends TemplateSummary {
	config: SessionConfigPayload;
}

export async function createTemplate(input: {
	name: string;
	description?: string;
	config: SessionConfigPayload;
}): Promise<Template> {
	const res = await apiFetch("/templates", {
		method: "POST",
		body: JSON.stringify(input),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
		throw new Error(body.error ?? `Failed to create template (${res.status})`);
	}
	return res.json();
}

/**
 * Pure helpers for the use-template flow's reverse unit conversion
 * (nano-CPUs → cores, bytes → GiB-or-MiB, seconds → hours-or-minutes).
 * Extracted so the boundary cases the templates-page form pre-fill
 * relies on can be unit-tested directly — `applyTemplateToForm` in
 * `main.ts` is DOM-heavy and not easily exercised in jsdom.
 *
 * Each helper returns either a `{ amount, unit }` pair or `null`
 * when the input is undefined / 0 / negative (the form's "leave
 * the field blank" state). Picks the most natural unit for the
 * common cases — integer GiB / divisible-by-3600 seconds — and
 * falls back to MiB / minutes otherwise.
 */
export function memBytesToFormUnit(bytes: number | undefined): {
	amount: number;
	unit: "GiB" | "MiB";
} | null {
	if (bytes === undefined || bytes <= 0) return null;
	const gib = bytes / 1024 ** 3;
	if (Number.isInteger(gib) && gib >= 1) return { amount: gib, unit: "GiB" };
	return { amount: Math.round(bytes / 1024 ** 2), unit: "MiB" };
}

export function idleSecondsToFormUnit(seconds: number | undefined): {
	amount: number;
	unit: "hours" | "minutes";
} | null {
	if (seconds === undefined || seconds <= 0) return null;
	if (seconds % 3600 === 0) return { amount: seconds / 3600, unit: "hours" };
	return { amount: Math.round(seconds / 60), unit: "minutes" };
}

export async function listTemplates(): Promise<TemplateSummary[]> {
	const res = await apiFetch("/templates");
	if (!res.ok) {
		throw new Error(`Failed to list templates (${res.status})`);
	}
	return res.json();
}

export async function getTemplate(id: string): Promise<Template> {
	const res = await apiFetch(`/templates/${encodeURIComponent(id)}`);
	if (!res.ok) {
		throw new Error(`Failed to load template (${res.status})`);
	}
	return res.json();
}

export async function updateTemplate(
	id: string,
	input: {
		name: string;
		description?: string | null;
		config: SessionConfigPayload;
	},
): Promise<Template> {
	const res = await apiFetch(`/templates/${encodeURIComponent(id)}`, {
		method: "PUT",
		body: JSON.stringify(input),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
		throw new Error(body.error ?? `Failed to update template (${res.status})`);
	}
	return res.json();
}

export async function deleteTemplate(id: string): Promise<void> {
	const res = await apiFetch(`/templates/${encodeURIComponent(id)}`, {
		method: "DELETE",
	});
	// 204 is in the 2xx range, so `res.ok` is already true. Earlier
	// shape had a redundant `&& res.status !== 204` clause; dropped
	// per PR #230 round 1 NIT.
	if (!res.ok) {
		throw new Error(`Failed to delete template (${res.status})`);
	}
}

export async function listSessions(includeTerminated = false): Promise<SessionInfo[]> {
	const path = includeTerminated ? "/sessions?all=true" : "/sessions";
	const res = await apiFetch(path);
	if (!res.ok) throw new Error("No se pudo leer la lista de sesiones");
	return res.json();
}

export async function getSession(id: string): Promise<SessionInfo> {
	const res = await apiFetch(`/sessions/${id}`);
	if (!res.ok) throw new Error("Session not found");
	return res.json();
}

/** #274 — Read the captured bootstrap output (success or failure) for
 *  a session. `log` is `null` when no bootstrap ever ran (bare-create
 *  with no hooks). Used by the failed-row "View log" action so a user
 *  can debug a postCreate/clone failure after the live modal closes. */
export async function fetchBootstrapLog(id: string): Promise<string | null> {
	const res = await apiFetch(`/sessions/${id}/bootstrap-log`);
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? "Failed to load bootstrap log");
	}
	const data = (await res.json()) as { log: string | null };
	return data.log;
}

/** Soft delete stops the container and keeps the workspace; `hard` also wipes files + row. */
export async function deleteSession(id: string, hard = false): Promise<void> {
	const qs = hard ? "?hard=true" : "";
	const res = await apiFetch(`/sessions/${id}${qs}`, { method: "DELETE" });
	// 204 falls inside `res.ok`; the `&& res.status !== 204` clause
	// the previous form had was dead code (mirrors the cleanup in
	// `deleteTemplate` above).
	if (!res.ok) {
		// The message stays generic (today's toast); the server's `error`
		// code rides along so a caller can explain a refusal it knows —
		// `agent-active` (PROJECTS.md §6: a bound session can't be hard-deleted).
		const body = (await res.json().catch(() => ({}))) as { error?: unknown };
		const code = typeof body?.error === "string" ? body.error : null;
		throw new ApiCodeError("Failed to delete session", code, res.status);
	}
}

/** A failed request that keeps the server's `error` code (null when it sent none). */
export class ApiCodeError extends Error {
	constructor(
		message: string,
		readonly code: string | null,
		readonly status: number,
	) {
		super(message);
		this.name = "ApiCodeError";
	}
}

export async function stopSession(id: string): Promise<SessionInfo> {
	const res = await apiFetch(`/sessions/${id}/stop`, { method: "POST" });
	if (!res.ok) throw new Error("Failed to stop session");
	return res.json();
}

export async function startSession(id: string): Promise<SessionInfo> {
	const res = await apiFetch(`/sessions/${id}/start`, { method: "POST" });
	if (!res.ok) throw new Error("Failed to start session");
	return res.json();
}

// ── Exposed-port live edit (#190) ────────────────────────────────────────────

/** #198 — advisory HTTP readiness probe run once during bootstrap.
 *  `path` must start with "/" (no whitespace / control chars, ≤ 512
 *  chars); `timeoutSec` is an integer 1–600. */
export interface PortReadiness {
	path: string;
	timeoutSec: number;
}

export interface PortSpec {
	container: number;
	public: boolean;
	// Absent = no probe. Callers must OMIT the field rather than send
	// `readiness: { path: "" }` — the backend rejects an empty path.
	readiness?: PortReadiness;
}

export interface SessionPorts {
	/** `url` (#149): the port's dispatcher address; null when the server has no base domain. */
	ports: Array<PortSpec & { url?: string | null }>;
	// Whether the session was created with privileged ports enabled. The
	// capability is fixed at create time, so the editor surfaces this as a
	// read-only hint (a < 1024 port can't be added live without a recreate).
	allowPrivilegedPorts: boolean;
}

/** The session's DECLARED exposed-port set (from config, source of truth). */
export async function getSessionPorts(id: string): Promise<SessionPorts> {
	const res = await apiFetch(`/sessions/${id}/ports`);
	if (!res.ok) throw new Error("Failed to load ports");
	return res.json();
}

/**
 * Live-edit the exposed-port set. Takes effect immediately on a running
 * session (no recreate). Throws the backend's error message so the caller
 * can surface a 400 (e.g. the privileged-port rejection) inline.
 */
export async function updateSessionPorts(id: string, ports: PortSpec[]): Promise<SessionInfo> {
	const res = await apiFetch(`/sessions/${id}/ports`, {
		method: "PATCH",
		body: JSON.stringify({ ports }),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => null)) as { error?: string } | null;
		throw new Error(body?.error ?? "Failed to update ports");
	}
	return res.json();
}

// ── Tabs API ────────────────────────────────────────────────────────────────

export interface Tab {
	tabId: string;
	label: string;
	createdAt: number;
}

export async function listTabs(sessionId: string): Promise<Tab[]> {
	const res = await apiFetch(`/sessions/${sessionId}/tabs`);
	if (!res.ok) throw new Error("Failed to list tabs");
	return res.json();
}

export async function createTab(sessionId: string, label?: string): Promise<Tab> {
	// JSON.stringify drops undefined props, so this serialises to `{}` when
	// no label is supplied — backend `req.body ?? {}` handles either form.
	const res = await apiFetch(`/sessions/${sessionId}/tabs`, {
		method: "POST",
		body: JSON.stringify({ label }),
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error ?? "Failed to create tab");
	}
	return res.json();
}

/** Throws `TabNotFoundError` (HTTP 404) when the tab is already gone in the backend (e.g. tmux
 *  server died and dropped its sessions); callers should treat this as success and drop the
 *  stale chip from the UI. */
export async function deleteTab(sessionId: string, tabId: string): Promise<void> {
	const res = await apiFetch(`/sessions/${sessionId}/tabs/${tabId}`, { method: "DELETE" });
	if (res.status === 404) {
		throw new TabNotFoundError();
	}
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error ?? "Failed to close tab");
	}
}

export class TabNotFoundError extends Error {
	constructor() {
		super("Tab no longer exists in the session");
		this.name = "TabNotFoundError";
	}
}

// ── Terminal history search (#357) ──────────────────────────────────────────

export type TabSearchAction = "search" | "next" | "prev" | "exit";

/** Drive tmux copy-mode search on a tab. `query` is required for
 *  `action: "search"` and ignored otherwise. The visual result is tmux's
 *  copy-mode UI, which streams back through the terminal WS like any
 *  other pane output — this call only steers it. */
export async function searchTabHistory(
	sessionId: string,
	tabId: string,
	body: { action: TabSearchAction; query?: string },
): Promise<void> {
	const res = await apiFetch(`/sessions/${sessionId}/tabs/${tabId}/search`, {
		method: "POST",
		body: JSON.stringify(body),
	});
	if (!res.ok) {
		const parsed = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(parsed.error ?? "Search failed");
	}
}

// ── Invites API ─────────────────────────────────────────────────────────────

// Codes are hashed at rest (#49). `codeHash` is the public id (used for
// revoke); `codePrefix` is a 4-char display hint so the user can recognise
// their own codes in the list. The plaintext only appears in the
// `MintedInvite` returned by `createInvite()` and is never persisted.
export interface Invite {
	codeHash: string;
	codePrefix: string;
	createdAt: string;
	usedAt: string | null;
	expiresAt: string | null;
}

export interface MintedInvite extends Invite {
	/** Plaintext returned once at creation. Surface to the user immediately —
	 *  it cannot be recovered after this response. */
	code: string;
}

export async function listInvites(): Promise<Invite[]> {
	const res = await apiFetch("/invites");
	if (!res.ok) throw new Error("Failed to list invites");
	return res.json();
}

export async function createInvite(): Promise<MintedInvite> {
	const res = await apiFetch("/invites", { method: "POST" });
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error ?? "Failed to create invite");
	}
	return res.json();
}

export async function revokeInvite(codeHash: string): Promise<void> {
	const res = await apiFetch(`/invites/${encodeURIComponent(codeHash)}`, { method: "DELETE" });
	// 404 means the row is already gone (concurrent revoke from another
	// tab, or the invite was redeemed in the interim). The user-visible
	// outcome — "the code is no longer in the list" — is identical to a
	// 204, so swallow it. Without this, two tabs racing on the same code
	// would show one success and one spurious "not found" toast.
	if (res.status === 404) return;
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error ?? "Failed to revoke invite");
	}
}

// ── Web Push (#355) ─────────────────────────────────────────────────────────
//
// Thin wrappers over the backend's /push routes. The push subscription
// lifecycle (permission → subscribe → POST) lives in push.ts; this module
// only owns the wire calls and their error-shape mapping.

export interface PushStatus {
	/** Server-side push is configured (VAPID keys present). When false the
	 *  UI hides the toggle entirely — there's nothing to subscribe to. */
	enabled: boolean;
	/** This browser's endpoint is currently in the server's subscription set. */
	subscribed: boolean;
}

/** Typed failure for POST /push/subscribe so push.ts / the toggle UI can
 *  surface the cap-hit and disabled cases with distinct copy rather than a
 *  generic "request failed". */
export class PushSubscribeError extends Error {
	reason: "cap" | "disabled" | "bad-request" | "unknown";
	constructor(reason: "cap" | "disabled" | "bad-request" | "unknown", message: string) {
		super(message);
		this.name = "PushSubscribeError";
		this.reason = reason;
	}
}

export async function fetchVapidKey(): Promise<string> {
	const res = await apiFetch("/push/vapid-key");
	if (!res.ok) throw new Error(`Failed to fetch VAPID key (${res.status})`);
	const body = await res.json();
	return body.key as string;
}

export async function getPushStatus(): Promise<PushStatus> {
	const res = await apiFetch("/push/status");
	if (!res.ok) throw new Error(`Failed to fetch push status (${res.status})`);
	return res.json();
}

export async function subscribePush(sub: PushSubscriptionJSON): Promise<void> {
	const res = await apiFetch("/push/subscribe", {
		method: "POST",
		body: JSON.stringify(sub),
	});
	if (res.ok) return;
	// Distinct status codes carry distinct, actionable user copy — 429 (over
	// the per-user device cap) and 404 (push not configured server-side) are
	// both states the user can reason about, unlike a bare 5xx.
	if (res.status === 429) {
		throw new PushSubscribeError(
			"cap",
			"Too many devices subscribed — disable notifications on another device first.",
		);
	}
	if (res.status === 404) {
		throw new PushSubscribeError("disabled", "Push notifications aren't enabled on this server.");
	}
	if (res.status === 400) {
		throw new PushSubscribeError(
			"bad-request",
			"The browser produced an invalid push subscription.",
		);
	}
	throw new PushSubscribeError("unknown", `Failed to subscribe to notifications (${res.status})`);
}

export async function unsubscribePush(endpoint: string): Promise<void> {
	const res = await apiFetch("/push/subscribe", {
		method: "DELETE",
		body: JSON.stringify({ endpoint }),
	});
	// 404 = the server already dropped this endpoint (pruned after a 410 from
	// the push service, or a concurrent unsubscribe). The user-visible outcome
	// is identical to a 204, so swallow it rather than toasting an error.
	if (res.status === 404) return;
	if (!res.ok) throw new Error(`Failed to unsubscribe from notifications (${res.status})`);
}

/** The notice kinds a push subscription takes (#893 R-B); the server keeps them per subscription. */
/** `wait` (5C): a GitHub result needs the person (held, expired deploy, unreadable project). */
/** `reminder` and `digest` (8D·4): the Manager's; absent from a backend before 8D. */
export type PushKind =
	| "question"
	| "uncertain"
	| "goal"
	| "session"
	| "wait"
	| "reminder"
	| "digest";
export type PushPrefs = Record<PushKind, boolean>;

async function pushPrefsRequest(method: string, body: unknown): Promise<PushPrefs> {
	const res = await apiFetch("/push/preferences", { method, body: JSON.stringify(body) });
	const out = (await res.json().catch(() => ({}))) as Partial<PushPrefs> & { error?: string };
	if (!res.ok || typeof out.question !== "boolean")
		throw Object.assign(new Error(out.error ?? `HTTP ${res.status}`), { status: res.status });
	return out as PushPrefs;
}
/** This device's kinds (POST: its endpoint goes in the body, never in a URL). 404: not this account's. */
export const getPushPrefs = (endpoint: string) => pushPrefsRequest("POST", { endpoint });
/** Changes some kinds of this device's subscription; the answer is the whole set. */
export const patchPushPrefs = (endpoint: string, prefs: Partial<PushPrefs>) =>
	pushPrefsRequest("PATCH", { endpoint, ...prefs });

// ── Admin (#241) ────────────────────────────────────────────────────────────
//
// Shapes mirror the backend's `routes.ts` admin endpoints. All admin
// surface is gated server-side by `requireAdmin` + `requireAuth`; the
// client just calls and surfaces errors.

export interface AdminStats {
	bootedAt: string;
	uptimeSeconds: number;
	sessions: {
		byStatus: { running: number; stopped: number; terminated: number; failed: number };
	};
	idleSweeper: {
		lastSweepAt: number | null;
		sweptSinceBoot: number;
		currentMapSize: number;
	} | null;
	reconcile: {
		lastRunAt: number | null;
		sessionsCheckedSinceBoot: number;
		errorsSinceBoot: number;
	};
	dispatcher: {
		requestsSinceBoot: number;
		responses2xxSinceBoot: number;
		responses3xxSinceBoot: number;
		responses4xxSinceBoot: number;
		responses5xxSinceBoot: number;
	};
	/** `walBytes`: the database's write-ahead log, a warning past 64 MiB (a checkpoint that failed). */
	db: { callsSinceBoot: number; walBytes?: number };
	/** The filesystem of the workspaces; null when the server could not read it. */
	disk?: { freeBytes: number; totalBytes: number } | null;
	/** A deploy's claim pause in force (#513), or null. */
	claimPause?: { since: string; until: string; by: string } | null;
	// #270: aggregate live CPU/RAM across running sessions + the bounds
	// the "Edit caps" form needs to know about. `limits` carries the
	// per-session min/max/default the backend will validate against, so
	// the form's `min`/`max`/`step` attributes match the server cap and
	// stay in sync with `MAX_SESSION_CPU` / `MAX_SESSION_MEM`.
	resources: {
		runningCount: number;
		statsAvailable: number;
		totalCpuPercent: number;
		totalMemBytes: number;
		totalCpuLimitNanos: number;
		totalMemLimitBytes: number;
		limits: {
			minCpuNanos: number;
			maxCpuNanos: number;
			minMemBytes: number;
			maxMemBytes: number;
			defaultCpuNanos: number;
			defaultMemBytes: number;
			minPidsLimit: number;
			maxPidsLimit: number;
			defaultPidsLimit: number;
		};
	};
}

/** Admin-visible session row — extends `SessionInfo` with the
 *  cross-user identifiers the dashboard needs to attribute and
 *  act on each row. */
export interface AdminSession extends SessionInfo {
	userId: string;
	ownerUsername: string;
	// #270: per-row caps + live usage. cpuLimit/memLimit/pidsLimit `null` means
	// "no explicit cap was set — the session is running with the spawn
	// default" (which the resources.limits block exposes for display).
	cpuLimit: number | null;
	memLimit: number | null;
	pidsLimit: number | null;
	usage: {
		cpuPercent: number;
		memBytes: number;
		memLimitBytes: number;
		memPercent: number;
	} | null;
}

export async function fetchAdminStats(): Promise<AdminStats> {
	const res = await apiFetch("/admin/stats");
	if (!res.ok) throw new Error(`Failed to load admin stats (${res.status})`);
	return res.json();
}

export async function fetchAdminSessions(): Promise<AdminSession[]> {
	const res = await apiFetch("/admin/sessions");
	if (!res.ok) throw new Error(`Failed to load admin sessions (${res.status})`);
	return res.json();
}

export async function adminForceStop(sessionId: string): Promise<void> {
	const res = await apiFetch(`/admin/sessions/${encodeURIComponent(sessionId)}/stop`, {
		method: "POST",
	});
	if (res.status === 404) return; // race: session removed between list + action
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to force-stop session (${res.status})`);
	}
}

export async function adminForceDelete(sessionId: string, hard: boolean): Promise<void> {
	const path = hard
		? `/admin/sessions/${encodeURIComponent(sessionId)}?hard=true`
		: `/admin/sessions/${encodeURIComponent(sessionId)}`;
	const res = await apiFetch(path, { method: "DELETE" });
	if (res.status === 404) return;
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to force-delete session (${res.status})`);
	}
}

export interface ResourceCaps {
	cpuLimit?: number;
	memLimit?: number;
	pidsLimit?: number;
}

/** Live-edit CPU / RAM / process caps on a session via #270. Backend persists
 *  the new values AND (when the session is running) calls
 *  `docker update` to push them to cgroup. 409 → cgroup rejected the
 *  memory drop because current usage exceeds the new cap; the caller
 *  should surface a "free memory first" toast. */
export async function adminUpdateResources(sessionId: string, caps: ResourceCaps): Promise<void> {
	const res = await apiFetch(`/admin/sessions/${encodeURIComponent(sessionId)}/resources`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(caps),
	});
	if (res.ok) return;
	const body = (await res.json().catch(() => ({}))) as { error?: string };
	// Throw a typed-enough error so the caller can distinguish 409
	// (user-fixable: free memory) from a plain 500. The error message
	// in the 409 branch comes verbatim from the backend.
	const err = new Error(body.error ?? `Failed to update caps (${res.status})`) as Error & {
		status?: number;
	};
	err.status = res.status;
	throw err;
}

// ── Per-user quotas (#202 / 202b) ───────────────────────────────────────────
//
// Wire-shape mirrors of GET /admin/users and PATCH /admin/users/:id/quotas.
// Units are raw backend units (nano-CPUs / bytes); the UI converts to
// cores / MiB at the form boundary, same convention as the #270 caps.

export interface AdminUser {
	userId: string;
	username: string;
	isAdmin: boolean;
	createdAt: string;
	/** Raw per-user overrides; null = deployment default. */
	quotas: {
		maxSessions: number | null;
		maxTotalCpu: number | null;
		maxTotalMem: number | null;
	};
	/** Resolved values the backend enforces; null budget = unlimited. */
	effective: {
		maxSessions: number;
		maxTotalCpu: number | null;
		maxTotalMem: number | null;
	};
	usage: {
		activeSessions: number;
		runningSessions: number;
		cpuNanos: number;
		memBytes: number;
	};
}

export async function fetchAdminUsers(): Promise<AdminUser[]> {
	const res = await apiFetch("/admin/users");
	if (!res.ok) throw new Error(`Failed to load admin users (${res.status})`);
	return res.json();
}

/** Per-user quota overrides. `null` clears a field back to the
 *  deployment default; omitted fields are left untouched. */
export async function adminUpdateUserQuotas(
	userId: string,
	patch: {
		maxSessions?: number | null;
		maxTotalCpu?: number | null;
		maxTotalMem?: number | null;
	},
): Promise<void> {
	const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}/quotas`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(patch),
	});
	if (res.ok) return;
	const body = (await res.json().catch(() => ({}))) as { error?: string };
	throw new Error(body.error ?? `Failed to update quotas (${res.status})`);
}

/** The caller's own effective quotas + usage (GET /api/quotas) — powers
 *  the create-form headroom hint. Same shape as AdminUser minus identity. */
export interface MyQuotas {
	effective: AdminUser["effective"];
	usage: AdminUser["usage"];
}

export async function fetchMyQuotas(): Promise<MyQuotas> {
	const res = await apiFetch("/quotas");
	if (!res.ok) throw new Error(`Failed to load quotas (${res.status})`);
	return res.json();
}

// ── Admin groups CRUD (#201e-2) ─────────────────────────────────────────────
//
// Wire-shape mirrors of the backend `Group` / `GroupSummary` /
// `GroupMember` types from `backend/src/groups.ts`. All endpoints
// here are admin-gated server-side; calling them as a non-admin
// returns 403.

export interface AdminGroupSummary {
	id: string;
	name: string;
	description: string | null;
	leadUserId: string;
	leadUsername: string;
	memberCount: number;
	createdAt: string;
	updatedAt: string;
}

export interface AdminGroupMember {
	userId: string;
	username: string;
	addedAt: string;
}

export interface AdminGroupDetail {
	id: string;
	name: string;
	description: string | null;
	leadUserId: string;
	createdAt: string;
	updatedAt: string;
	members: AdminGroupMember[];
}

export interface AdminGroupInput {
	name: string;
	description?: string | null;
	leadUserId: string;
}

export async function fetchAdminGroups(): Promise<AdminGroupSummary[]> {
	const res = await apiFetch("/admin/groups");
	if (!res.ok) throw new Error(`Failed to load groups (${res.status})`);
	return res.json();
}

export async function fetchAdminGroup(id: string): Promise<AdminGroupDetail> {
	const res = await apiFetch(`/admin/groups/${encodeURIComponent(id)}`);
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to load group (${res.status})`);
	}
	return res.json();
}

export async function createAdminGroup(input: AdminGroupInput): Promise<AdminGroupSummary> {
	const res = await apiFetch("/admin/groups", {
		method: "POST",
		body: JSON.stringify(input),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to create group (${res.status})`);
	}
	return res.json();
}

export async function updateAdminGroup(
	id: string,
	input: AdminGroupInput,
): Promise<AdminGroupSummary> {
	const res = await apiFetch(`/admin/groups/${encodeURIComponent(id)}`, {
		method: "PUT",
		body: JSON.stringify(input),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to update group (${res.status})`);
	}
	return res.json();
}

export async function deleteAdminGroup(id: string): Promise<void> {
	const res = await apiFetch(`/admin/groups/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (res.status === 404) return; // race: deleted between list + action
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to delete group (${res.status})`);
	}
}

export async function addAdminGroupMember(groupId: string, userId: string): Promise<void> {
	const res = await apiFetch(`/admin/groups/${encodeURIComponent(groupId)}/members`, {
		method: "POST",
		body: JSON.stringify({ userId }),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to add member (${res.status})`);
	}
}

export async function removeAdminGroupMember(groupId: string, userId: string): Promise<void> {
	const res = await apiFetch(
		`/admin/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
		{ method: "DELETE" },
	);
	if (res.status === 404) return; // race: removed between list + action
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to remove member (${res.status})`);
	}
}

// ── Observe-log (#201e-2) ──────────────────────────────────────────────────
//
// Owner / lead / admin can read a session's observe history;
// admin only can read the cross-user log. Wire-shape mirrors of
// the backend `ObserveLogEntry` / `AdminObserveLogEntry` types
// from `backend/src/observeLog.ts`.

export interface ObserveLogEntry {
	id: string;
	observerUserId: string;
	observerUsername: string;
	sessionId: string;
	ownerUserId: string;
	startedAt: string;
	endedAt: string | null;
	// 'observe' = read-only watch, 'operate' = admin drove the session
	// (took control). Backed by `session_observe_log.mode` (migration
	// v13); lets the log distinguish "watched" from "drove".
	mode: "observe" | "operate";
}

export interface AdminObserveLogEntry extends ObserveLogEntry {
	ownerUsername: string;
}

/** Per-session observe history. Gated by `assertCanObserve`
 *  server-side — owner / admin / lead-of-group-containing-owner
 *  can read; everyone else gets 403. */
export async function fetchSessionObserveLog(sessionId: string): Promise<ObserveLogEntry[]> {
	const res = await apiFetch(`/sessions/${encodeURIComponent(sessionId)}/observe-log`);
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to load observe log (${res.status})`);
	}
	return res.json();
}

/** Cross-user observe log for the admin dashboard. Hard-capped at
 *  500 entries newest-first server-side; older entries are silently
 *  dropped if the deployment ever hits the cap. */
export async function fetchAdminObserveLog(): Promise<AdminObserveLogEntry[]> {
	const res = await apiFetch("/admin/observe-log");
	if (!res.ok) throw new Error(`Failed to load admin observe log (${res.status})`);
	return res.json();
}

// ── Groups (#201e — lead-side reads) ────────────────────────────────────────
//
// Wire-shape mirrors of the backend `LeadGroup` and `ObservableSessionMeta`
// types from `backend/src/groups.ts`. Date columns arrive as ISO strings
// (the route serializer calls `.toISOString()`); the UI parses with
// `new Date(...)` only when a Date object is needed.

export interface LeadGroupMember {
	userId: string;
	username: string;
	addedAt: string;
}

export interface LeadGroup {
	id: string;
	name: string;
	description: string | null;
	leadUserId: string;
	createdAt: string;
	updatedAt: string;
	members: LeadGroupMember[];
}

/**
 * Cross-user session shape returned by `/api/groups/mine/sessions`.
 * Mirrors `serializeObservableSession` on the backend — note it does
 * NOT include `envVars` (the lead's observability surface is
 * intentionally narrower than admin's). Adds `ownerUserId` /
 * `ownerUsername` so the UI can render "alice's session" without a
 * second lookup.
 */
export interface ObservableSession {
	sessionId: string;
	ownerUserId: string;
	ownerUsername: string;
	name: string;
	status: "running" | "stopped" | "terminated" | "failed";
	containerId: string | null;
	containerName: string;
	cols: number;
	rows: number;
	createdAt: string;
	lastConnectedAt: string | null;
}

/** Fetch every group the current user leads, with each group's full
 *  member list inlined. Returns `[]` for a non-lead caller (the
 *  backend SQL is the user-scoping; no auth gate beyond requireAuth). */
export async function fetchMyGroups(): Promise<LeadGroup[]> {
	const res = await apiFetch("/groups/mine");
	if (!res.ok) throw new Error(`Failed to load groups (${res.status})`);
	return res.json();
}

/** Fetch every observable session — sessions of any user in any
 *  group the caller leads, newest-first. Excludes terminated.
 *  Returns `[]` for a non-lead caller. */
export async function fetchMyObservableSessions(): Promise<ObservableSession[]> {
	const res = await apiFetch("/groups/mine/sessions");
	if (!res.ok) throw new Error(`Failed to load observable sessions (${res.status})`);
	return res.json();
}

// ── File uploads ────────────────────────────────────────────────────────────

/**
 * Upload one or more files to a session. The backend writes them
 * under `~/uploads/` (in-container path, sibling of the workspace —
 * #188 PR 188a moved it out of the workspace tree so a clone at the
 * workspace root has a clean target) and returns the in-container
 * paths the user can pass to Claude CLI.
 */
export async function uploadSessionFiles(
	sessionId: string,
	files: File[],
): Promise<{ paths: string[] }> {
	const fd = new FormData();
	for (const f of files) fd.append("files", f, f.name);
	const res = await apiFetch(`/sessions/${sessionId}/files`, {
		method: "POST",
		// A multipart POST is a "simple" cross-site request: this header makes
		// it a preflighted one, which CORS allows only from the app's origins
		// (the backend's CSRF guard, docs/SECURITY.md).
		headers: { "X-ST-Upload": "1" },
		body: fd,
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error ?? `Upload failed (${res.status})`);
	}
	return res.json() as Promise<{ paths: string[] }>;
}

/**
 * Download one workspace file (#358). fetch+blob rather than a plain
 * `<a href>` navigation to the API origin: apiFetch's
 * `credentials: "include"` definitely carries the cross-site cookie, and
 * a 4xx surfaces as a throwable JSON error the caller can toast instead
 * of navigating the tab to a raw error body. Holding the blob in memory
 * is fine — the backend caps downloads at 512 MiB.
 *
 * The filename comes from the request path's basename, not the response's
 * Content-Disposition: that header isn't CORS-exposed (the backend sends
 * no Access-Control-Expose-Headers), and the server derives its filename
 * from the same basename anyway.
 */
export async function downloadSessionFile(
	sessionId: string,
	relPath: string,
	work: string | null = null,
): Promise<{ blob: Blob; filename: string }> {
	const res = await apiFetch(
		`/sessions/${sessionId}/files?path=${encodeURIComponent(relPath)}${workQuery(work)}`,
	);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error ?? `Download failed (${res.status})`);
	}
	const filename = relPath.split("/").filter(Boolean).pop() ?? "download";
	return { blob: await res.blob(), filename };
}

// ── Workspace Explorer (read-only) ─────────────────────────────────────────

export interface WorkspaceEntry {
	name: string;
	type: "dir" | "file" | "symlink" | "other";
	size: number | null;
	mtime: string | null;
	/** Credential-bearing path the backend refuses to serve. */
	restricted: boolean;
}

export interface WorkspaceListing {
	path: string;
	entries: WorkspaceEntry[];
	truncated: boolean;
}

interface PreviewBase {
	path: string;
	name: string;
	size: number;
	mtime: string;
}

export type WorkspacePreview =
	| (PreviewBase & {
			kind: "text";
			content: string;
			truncated: boolean;
			/** sha256 of the file's bytes, only for a whole file: an edit's `baseHash`. */
			sha256?: string;
			/** The file starts with a UTF-8 BOM, left out of `content`. */
			bom?: true;
	  })
	| (PreviewBase & { kind: "image"; mime: string })
	| (PreviewBase & { kind: "binary"; reason: "binary" | "too-large" });

/** Carries the HTTP status so the Explorer can render 403-restricted and
 *  404-gone states differently from generic failures. */
export class WorkspaceFsError extends Error {
	constructor(
		message: string,
		readonly status: number,
		/** The backend's `code` (`stale`, `session-not-running`, `outcome-unknown`…). */
		readonly code: string | null = null,
		/** On `409 stale`: the hash of what is on disk now. */
		readonly sha256: string | null = null,
	) {
		super(message);
		this.name = "WorkspaceFsError";
	}
}

/**
 * `&work=<id>` (3B F4): the request reads that work's worktree. Only the id
 * travels — never a path under `.st/`; the backend proves the work is this
 * session's and builds the root itself (routes/workRoot.ts).
 */
function workQuery(work: string | null): string {
	return work === null ? "" : `&work=${encodeURIComponent(work)}`;
}

async function workspaceFsFetch(
	sessionId: string,
	endpoint: string,
	relPath: string,
	signal?: AbortSignal,
	work: string | null = null,
): Promise<Response> {
	const res = await apiFetch(
		`/sessions/${encodeURIComponent(sessionId)}/fs/${endpoint}?path=${encodeURIComponent(relPath)}${workQuery(work)}`,
		{ signal },
	);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new WorkspaceFsError(
			body.error ?? `Request failed (${res.status})`,
			res.status,
			typeof body.code === "string" ? body.code : null,
		);
	}
	return res;
}

export async function listWorkspaceDir(
	sessionId: string,
	relPath: string,
	work: string | null = null,
): Promise<WorkspaceListing> {
	return (await workspaceFsFetch(sessionId, "list", relPath, undefined, work)).json();
}

export async function previewWorkspaceFile(
	sessionId: string,
	relPath: string,
	signal?: AbortSignal,
	work: string | null = null,
): Promise<WorkspacePreview> {
	return (await workspaceFsFetch(sessionId, "preview", relPath, signal, work)).json();
}

/** Image bytes for an inline preview. The Blob is re-typed with the mime
 *  the preview endpoint reported so `<img>` never has to sniff. */
export async function fetchWorkspaceImage(
	sessionId: string,
	relPath: string,
	mime: string,
	signal?: AbortSignal,
	work: string | null = null,
): Promise<Blob> {
	const res = await workspaceFsFetch(sessionId, "raw", relPath, signal, work);
	return new Blob([await res.arrayBuffer()], { type: mime });
}

export interface WorkspaceWriteResult {
	path: string;
	sha256: string;
	size: number;
	mtime: string;
}

/**
 * Replace a file's content (#895): written inside the session's container,
 * only if the file still hashes to `baseHash` — else `409 stale` with the
 * current hash. A failure carries the backend's code; `status` 0 = no
 * answer (the write may or may not have happened, like `outcome-unknown`).
 */
export async function writeWorkspaceFile(
	sessionId: string,
	relPath: string,
	content: string,
	baseHash: string,
	work: string | null = null,
): Promise<WorkspaceWriteResult> {
	let res: Response;
	try {
		res = await apiFetch(
			`/sessions/${encodeURIComponent(sessionId)}/fs/file${work === null ? "" : `?work=${encodeURIComponent(work)}`}`,
			{ method: "PUT", body: JSON.stringify({ path: relPath, content, baseHash }) },
		);
	} catch (err) {
		throw new WorkspaceFsError((err as Error).message, 0);
	}
	const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		throw new WorkspaceFsError(
			typeof body.error === "string" ? body.error : `Request failed (${res.status})`,
			res.status,
			typeof body.code === "string" ? body.code : null,
			typeof body.sha256 === "string" ? body.sha256 : null,
		);
	}
	return body as unknown as WorkspaceWriteResult;
}

/** A Files write (#895): JSON to `fs/<endpoint>`, a failure as WorkspaceFsError with its code. */
async function workspaceWrite<T>(
	sessionId: string,
	method: "POST" | "DELETE",
	endpoint: string,
	work: string | null,
	query: Record<string, string>,
	body?: unknown,
): Promise<T> {
	const params = new URLSearchParams(query);
	if (work !== null) params.set("work", work);
	const qs = params.toString();
	let res: Response;
	try {
		res = await apiFetch(
			`/sessions/${encodeURIComponent(sessionId)}/fs/${endpoint}${qs ? `?${qs}` : ""}`,
			{ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
		);
	} catch (err) {
		throw new WorkspaceFsError((err as Error).message, 0);
	}
	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		throw new WorkspaceFsError(
			typeof data.error === "string" ? data.error : `Request failed (${res.status})`,
			res.status,
			typeof data.code === "string" ? data.code : null,
		);
	}
	return data as T;
}

/** Create an empty file or a folder; `409 exists` over anything already there. */
export function createWorkspaceEntry(
	sessionId: string,
	relPath: string,
	type: "file" | "dir",
	work: string | null = null,
): Promise<{ path: string }> {
	return workspaceWrite(sessionId, "POST", "entry", work, {}, { path: relPath, type });
}

/** Rename (or move) inside the same root; never over an entry (`409 exists`). */
export function renameWorkspaceEntry(
	sessionId: string,
	from: string,
	to: string,
	work: string | null = null,
): Promise<{ from: string; to: string }> {
	return workspaceWrite(sessionId, "POST", "rename", work, {}, { from, to });
}

/** Delete a file, a link itself or an empty folder; a tree only with `recursive`. */
export function deleteWorkspaceEntry(
	sessionId: string,
	relPath: string,
	recursive: boolean,
	work: string | null = null,
): Promise<{ path: string }> {
	return workspaceWrite(sessionId, "DELETE", "entry", work, {
		path: relPath,
		...(recursive ? { recursive: "true" } : {}),
	});
}

export interface WorkspaceSearch {
	results: Array<{ path: string; type: WorkspaceEntry["type"] }>;
	/** The walk stopped at a cap (results, entries or time): a prefix. */
	truncated: boolean;
}

/** Search by name (#895): case-insensitive part of an entry's name, nothing restricted. */
export async function searchWorkspace(
	sessionId: string,
	q: string,
	work: string | null = null,
	signal?: AbortSignal,
): Promise<WorkspaceSearch> {
	const res = await apiFetch(
		`/sessions/${encodeURIComponent(sessionId)}/fs/search?q=${encodeURIComponent(q)}${workQuery(work)}`,
		{ signal },
	);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new WorkspaceFsError(body.error ?? `Request failed (${res.status})`, res.status);
	}
	return res.json();
}

/** What a folder download would carry (`fs/archive?check=1`), for its confirmation. */
export interface ArchivePlan {
	name: string;
	files: number;
	bytes: number;
	/** Restricted entries left out. */
	excluded: number;
	/** Over the entry cap: refused, never a partial archive. */
	truncated: boolean;
	tooLarge: boolean;
	limit: number;
}

function archiveQuery(paths: string[], work: string | null): string {
	const params = new URLSearchParams();
	for (const p of paths) params.append("path", p);
	if (work !== null) params.set("work", work);
	return params.toString();
}

export async function planWorkspaceArchive(
	sessionId: string,
	paths: string[],
	work: string | null = null,
): Promise<ArchivePlan> {
	const res = await apiFetch(
		`/sessions/${encodeURIComponent(sessionId)}/fs/archive?${archiveQuery(paths, work)}&check=1`,
	);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new WorkspaceFsError(
			body.error ?? `Request failed (${res.status})`,
			res.status,
			typeof body.code === "string" ? body.code : null,
		);
	}
	return res.json();
}

/**
 * The archive's address: the browser downloads it itself (streamed, with
 * its own progress — never assembled in the tab). The cookie travels with
 * a top-level navigation like with any API read.
 */
export function workspaceArchiveUrl(
	sessionId: string,
	paths: string[],
	work: string | null,
): string {
	return `${API_BASE}/sessions/${encodeURIComponent(sessionId)}/fs/archive?${archiveQuery(paths, work)}`;
}

/** One upload into a folder (#895): what landed and what was refused, by name. */
export interface WorkspaceUploadResult {
	done: string[];
	/** `sha256`: the file already there (`exists`) or there now (`stale`) — «Reemplazar»'s base. */
	skipped: Array<{ name: string; reason: string; sha256?: string }>;
}

/**
 * Upload one file into `dir` under `name` (written inside the container,
 * never over an existing entry — unless `baseHash` is given: then it
 * replaces the file there only while it still is that content, #147): XHR for its progress, `X-ST-Upload: 1`
 * for the backend's CSRF guard (a multipart POST is otherwise not
 * preflighted). A refusal is a WorkspaceFsError with its code; status 0 =
 * no answer.
 */
export function uploadToWorkspace(
	sessionId: string,
	dir: string,
	file: File,
	name: string,
	work: string | null,
	onProgress: (percent: number) => void,
	baseHash?: string,
): Promise<WorkspaceUploadResult> {
	const sentAuth = _loggedIn;
	const sentEpoch = authEpoch;
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		const q = new URLSearchParams({ path: dir });
		if (work !== null) q.set("work", work);
		xhr.open("POST", `${API_BASE}/sessions/${encodeURIComponent(sessionId)}/fs/upload?${q}`);
		xhr.withCredentials = true;
		xhr.setRequestHeader("X-ST-Upload", "1");
		xhr.upload.addEventListener("progress", (e) => {
			if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
		});
		xhr.addEventListener("load", () => {
			let body: Record<string, unknown> = {};
			try {
				body = JSON.parse(xhr.responseText) as Record<string, unknown>;
			} catch {
				/* not JSON: the status says it */
			}
			if (xhr.status >= 200 && xhr.status < 300) {
				onProgress(100);
				resolve(body as unknown as WorkspaceUploadResult);
				return;
			}
			if (sentAuth && xhr.status === 401 && _loggedIn && sentEpoch === authEpoch) {
				setAuthMirror(false, false, false);
				window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
			}
			reject(
				new WorkspaceFsError(
					typeof body.error === "string" ? body.error : `HTTP ${xhr.status}`,
					xhr.status,
					typeof body.code === "string" ? body.code : null,
				),
			);
		});
		xhr.addEventListener("error", () => reject(new WorkspaceFsError("network", 0)));
		const fd = new FormData();
		// Fields before the file: multer reads the parts in order.
		if (baseHash !== undefined) fd.append("baseHashes", JSON.stringify({ [name]: baseHash }));
		fd.append("files", file, name);
		xhr.send(fd);
	});
}

/** A batch's answer (#895 phase 2): what was done and what was not, each with its reason. */
export interface WorkspaceBatchResult {
	done: string[];
	skipped: Array<{ path: string; reason: string }>;
}

/**
 * Move or delete up to 200 entries in one run inside the container
 * (`fs/batch`): each item is resolved and checked on its own and the rest
 * go on. Never across contexts. A refusal of the whole request is a
 * WorkspaceFsError (`session-not-running`, `too-many`, `outcome-unknown`…).
 */
export function batchWorkspace(
	sessionId: string,
	op: "move" | "delete",
	paths: string[],
	to: string | null,
	work: string | null = null,
): Promise<WorkspaceBatchResult> {
	return workspaceWrite(
		sessionId,
		"POST",
		"batch",
		work,
		{},
		{
			op,
			paths,
			...(op === "move" ? { to: to ?? "" } : {}),
		},
	);
}

// ── Git Changes (read-only) ─────────────────────────────────────────────────

export type GitArea = "staged" | "unstaged" | "untracked" | "conflict";

export interface GitChange {
	area: GitArea;
	/** Porcelain letter: M A D R C T U ? */
	status: string;
	xy: string;
	path: string;
	oldPath: string | null;
	additions: number | null;
	deletions: number | null;
	binary: boolean;
	/** Credential-shaped path: listed, but the diff is refused (403). */
	restricted: boolean;
}

export interface GitCommit {
	hash: string;
	shortHash: string;
	author: string;
	date: string;
	subject: string;
}

export type GitStatus =
	| { repo: false; candidates: string[] }
	| {
			repo: true;
			/** Workspace-relative repo root ("" = workspace root). */
			root: string;
			truncated: boolean;
			branch: string | null;
			detached: boolean;
			head: string | null;
			upstream: string | null;
			ahead: number | null;
			behind: number | null;
			changes: GitChange[];
	  };

export interface GitDiff {
	path: string;
	area: GitArea;
	patch: string;
	truncated: boolean;
	binary: boolean;
}

/** Carries the HTTP status and the backend's error `code` so the Git view
 *  can render not-running / timeout / restricted states distinctly. */
export class GitApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: string | null,
	) {
		super(message);
		this.name = "GitApiError";
	}
}

async function gitFetch(
	sessionId: string,
	endpoint: string,
	params: Record<string, string>,
	signal?: AbortSignal,
): Promise<Response> {
	const qs = new URLSearchParams(params).toString();
	const res = await apiFetch(
		`/sessions/${encodeURIComponent(sessionId)}/git/${endpoint}${qs ? `?${qs}` : ""}`,
		{ signal },
	);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new GitApiError(
			body.error ?? `Request failed (${res.status})`,
			res.status,
			typeof body.code === "string" ? body.code : null,
		);
	}
	return res;
}

/** `dir` and `work` are exclusive on the backend: with a work, its worktree is the root. */
function gitWhere(dir: string, work: string | null): Record<string, string> {
	return work !== null ? { work } : dir ? { dir } : {};
}

export async function fetchGitStatus(
	sessionId: string,
	dir: string,
	signal?: AbortSignal,
	work: string | null = null,
): Promise<GitStatus> {
	return (await gitFetch(sessionId, "status", gitWhere(dir, work), signal)).json();
}

export async function fetchGitDiff(
	sessionId: string,
	req: { path: string; area: GitArea; oldPath: string | null; dir: string; work?: string | null },
	signal?: AbortSignal,
): Promise<GitDiff> {
	const params: Record<string, string> = {
		path: req.path,
		area: req.area,
		...gitWhere(req.dir, req.work ?? null),
	};
	if (req.oldPath !== null) params.oldPath = req.oldPath;
	return (await gitFetch(sessionId, "diff", params, signal)).json();
}

export async function fetchGitLog(
	sessionId: string,
	dir: string,
	signal?: AbortSignal,
	work: string | null = null,
): Promise<GitCommit[]> {
	const body = await (await gitFetch(sessionId, "log", gitWhere(dir, work), signal)).json();
	return body.commits;
}

// ── Fetch wrapper ───────────────────────────────────────────────────────────

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
	// FormData carries its own multipart boundary — letting us set
	// Content-Type would clobber that and the server would fail to
	// parse the upload. Skip the JSON default in that case.
	const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
	const headers: Record<string, string> = {
		...(isFormData ? {} : { "Content-Type": "application/json" }),
		...((init?.headers as Record<string, string>) ?? {}),
	};
	// Captured before the fetch so a concurrent flip of `_loggedIn`
	// between here and the response doesn't change how we classify the
	// 401 below. `sentAuth` is "we believed we were logged in when this
	// request started"; only those 401s are treated as "session expired".
	// A 401 from /auth/login on bad credentials, with `_loggedIn === false`
	// before the call, must NOT trigger the SESSION_EXPIRED_EVENT.
	const sentAuth = _loggedIn;
	// …and under which account: a 401 may only end the generation it was
	// sent under. One sent for an account that has since logged out (and
	// another logged in) answers for that old account, not this one.
	const sentEpoch = authEpoch;
	// `credentials: "include"` is mandatory for cookie-based auth across
	// origins (frontend on Pages, backend on Tunnel). Without it the
	// browser silently drops the auth cookie.
	const res = await fetch(`${API_BASE}${path}`, {
		...init,
		headers,
		credentials: "include",
	});

	// Centralised stale-cookie handling (#95). Without this, the 15 s
	// session poll toasts an error every 15 s forever once the JWT
	// expires, because nothing else flips `_loggedIn` on 401.
	//
	// - sentAuth distinguishes authed 401s from unauthed ones like a
	//   wrong-password /auth/login on a logged-out session — we mustn't
	//   pretend a session existed when one didn't.
	// - 401 is specifically "session stale"; 403 is policy and must not
	//   trigger a logout.
	// - `_loggedIn` check dedups concurrent 401 bursts (session poll +
	//   a user-triggered call racing): the first one through flips it
	//   false and the rest see false, so the event fires exactly once.
	// - `sentEpoch` drops a 401 that belongs to an earlier account; it
	//   also dedups the burst: the first 401 bumps the generation.
	if (sentAuth && res.status === 401 && _loggedIn && sentEpoch === authEpoch) {
		setAuthMirror(false, false, false);
		window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
	}

	return res;
}

// ── ACP agents (experimental) ───────────────────────────────────────────────

export type AcpMessageState = "pending" | "running" | "done" | "failed" | "uncertain";

export interface AcpMessage {
	id: number;
	from_id: string;
	to_id: string;
	kind: "request" | "reply";
	reply_to: number | null;
	body: string;
	state: AcpMessageState;
	attempts: number;
	created_at: string;
	started_at: string | null;
	finished_at: string | null;
	result_text: string | null;
	stop_reason: string | null;
	note: string | null;
	/** Scope: null = direct message; else posted in that project's chat. */
	project_id?: string | null;
	depth?: number;
	client_id?: string | null;
	/** Execution context: null = the agent's default one; else the work (`st work`) it runs in. */
	context?: string | null;
	/** The topic (v27): null = the Archive (direct, or the old Project Chat). */
	conversation_id?: string | null;
	/** Sent to the whole team ("Todo el equipo"): 1 on each row of that post. */
	team?: number | null;
	/** An `uncertain` run the person marked reviewed ("Dar por revisada"). */
	reviewed_at?: string | null;
	/** A runner's recovery report: the interrupted message it reports on. */
	recovery_of?: number | null;
	/** The task it belongs to (v29), if any. */
	task_id?: number | null;
	/** v31: cancelled while it waited (its state is `failed`). */
	cancelled_at?: string | null;
	/** v31: its text was changed while it waited. */
	edited_at?: string | null;
	/** 5C: a `system` message delivering this external wait's result. */
	wait_id?: number | null;
	/** Its result, structured (`DeliveredWait`, JSON): the thread's variant reads this, never the text. */
	wait_json?: string | null;
	/** 1 = its session was given a [st-contexto] block (#512); the text: GET /messages/:id/context (6G). */
	context_sent?: number;
	// Columns of the row the backend sends and the UI does not read; declared so
	// the contract test (#353) knows them and catches a rename of the rest.
	owner_user_id?: string;
	from_context?: string | null;
	slot?: number | null;
	root_id?: number | null;
	usage_json?: string | null;
	requeues?: number;
	notice?: number;
	profile_attempt?: number | null;
}

/** Why a queued message waits (docs/ACP_AGENTS.md §4b), derived by the backend. */
export interface AcpWait {
	reason: string;
	by?: {
		messageId?: number;
		questionId?: number;
		conversationId?: string | null;
		work?: string | null;
	};
}

export interface AcpAgentInfo {
	/** Its tasks actionable now, WITHOUT the project's continuity mode (#520); only on `GET /agents`. */
	readyTasks?: number;
	/** A deploy's claim pause, server-wide: when it ends by itself (#526 §6.1); only on `GET /agents`. */
	claimPause?: { until: string } | null;
	name: string;
	sessionId: string;
	runtime: string;
	model: string | null;
	/** What the agent's adapter reported after its runner last switched model (null: not reported yet). */
	modelApplied?: {
		requested: string;
		current: string | null;
		error: string | null;
		at: string;
	} | null;
	/** Stored reasoning effort (null: "default", the CLI decides). */
	effort?: string | null;
	/**
	 * What the adapter reported after the runner last applied the effort:
	 * `levels` are the ones it offers for `model` (the only source of levels).
	 */
	effortApplied?: {
		model: string | null;
		requested: string;
		current: string | null;
		levels: string[];
		error: string | null;
		at?: string;
	} | null;
	projectId?: string | null;
	/** Etapa 8B: `manager` for the person's Manager, whose projectId is the personal space. */
	profile?: "developer" | "manager";
	runnerSeenAt: string | null;
	/** Messages being worked on, oldest first (an agent with slots runs several at once). */
	running?: number[];
	pending?: number;
	authRequired?: boolean;
	/** An open question of this agent waits for the person. */
	waitingInput?: boolean;
	/** v27: what it runs, in which topic (never slots). */
	runningIn?: AcpMessageRef[];
	/** v27: its queue, in the order it takes it. */
	queue?: Array<AcpMessageRef & { wait?: AcpWait }>;
	/** v27: its requests to other agents not answered yet. */
	waitingFor?: Array<AcpMessageRef & { agent: string }>;
	/**
	 * A slot kept in a topic (or a work) by a process the agent left running
	 * there (#761): it cannot take another topic until that process ends.
	 */
	heldBy?: Array<{ conversationId: string | null; work: string | null; since: string }>;
	/** Messages it takes at once (1–4). */
	maxConcurrency?: number;
	/** v31: its conversations run at once, sharing the main checkout. */
	parallelConversations?: boolean;
	/** Its open questions to the person, oldest first. */
	questions?: { id: number; messageId: number | null; conversationId: string | null }[];
	/** Stage 5B: what it waits for on GitHub (open waits; an agent sees only its project's). */
	externalWaits?: ExternalWait[];
	/** Login methods its adapter advertises (terminal-auth), for "Conectar cuenta". */
	loginMethods?: Array<{ id: string; name: string; description: string }>;
	/** The shared skills its runner installed at its last start (memory only). */
	skills?: { hash: string | null; names: string[]; error: string | null } | null;
}

/** A message an agent runs or has queued, with its topic and work (v27). */
export interface AcpMessageRef {
	id: number;
	conversationId: string | null;
	work: string | null;
}

export type AcpQuestionState = "open" | "answered" | "delivered" | "withdrawn" | "orphaned";

/** A question an agent asked (ACP form elicitation, e.g. Claude's AskUserQuestion). */
export interface AcpQuestion {
	id: number;
	agent: string;
	message_id: number | null;
	/** JSON of the elicitation request: {message, requestedSchema, …}. */
	request: string;
	state: AcpQuestionState;
	/** JSON of the answer: {action, content?}. */
	answer: string | null;
	created_at: string;
	answered_at: string | null;
	delivered_at: string | null;
	note: string | null;
	/** Sent with the row, not read by the UI (declared for the contract test, #353). */
	owner_user_id?: string;
}

export interface AcpActivity {
	seq: number;
	at: string;
	messageId: number | null;
	kind: string;
	[key: string]: unknown;
}

/** One page of a thread: a topic, or an Archive chat (the previous Project Chat, an agent's direct messages). */
export interface AcpFeed {
	agent?: AcpAgentInfo;
	project?: { id: string; name: string };
	agents?: AcpAgentInfo[];
	maxMessageBytes: number;
	messages: AcpMessage[];
	questions?: AcpQuestion[];
	/** Retained live activity per agent name. */
	activity: Record<string, AcpActivity[]>;
	activitySeq: number;
	/** A topic's feed (v27): the topic itself, with its read mark. */
	conversation?: AcpConversation;
	/** A topic's feed (#147): which of the page's messages the person saved. */
	saved?: number[];
	/** A page around / after a message (#147): whether the topic goes on past it. */
	page?: { older: boolean; newer: boolean };
}

/** A topic of a project (docs/ACP_AGENTS.md §4b). */
export interface AcpConversation {
	id: string;
	projectId: string;
	title: string;
	createdAt: string;
	lastActivityAt: string;
	archivedAt: string | null;
	readAt: string | null;
	/** Silenced (v33): its results leave Pendientes' Actividad; questions and interruptions do not. */
	mutedAt?: string | null;
	/** Pinned (#147, v40): first in the rail, in this order; archiving clears it. */
	pinnedAt?: string | null;
	recipients: { agents: string[] } | { team: true } | null;
	unread?: number;
	needsAction?: boolean;
}

/** GET /api/acp/inbox: the global attention (§4b Inbox). */
/** A budget in Pendientes: spent (I-15), or a root at 80 % not dismissed (`warn`, I-14). */
export interface AcpInboxBudget {
	taskId: number;
	projectId: string;
	title: string;
	scope: "goal" | "task";
	state: "exhausted" | "warn";
	used: number;
	limit: number;
}

export interface AcpInbox {
	/** The badge: questions + interrupted + tasks awaiting the person, from the real totals. */
	count: number;
	/** The real sizes (each list below is a page of up to 200). */
	totals?: {
		questions: number;
		interrupted: number;
		results: number;
		tasksAwaiting: number;
		budgets: number;
		automation?: number;
	};
	/** Per live project, its tasks in review with no reviewer (only the person approves them). */
	tasksAwaiting?: Array<{ projectId: string; count: number }>;
	/** Every spent cap of an open task of a live project: a root's (`goal`) or a task's own. */
	budgets: AcpInboxBudget[];
	action: {
		questions: Array<AcpQuestion & { conversation_id: string | null; project_id: string | null }>;
		interrupted: AcpMessage[];
	};
	results: AcpMessage[];
	reports: AcpMessage[];
	/** 5C: what of GitHub needs the person — counted in `count`. */
	automation?: {
		unreadable: Array<{
			projectId: string;
			reason: string | null;
			since: string | null;
			openWaits: number;
		}>;
		/** Held results and expired deploys not yet reviewed. */
		held: ExternalWait[];
	};
}

/** A work (`st work`) as GET /api/acp/works shows it. */
export interface AcpWork {
	id: string;
	agent: string;
	projectId: string | null;
	conversationId: string | null;
	branch: string;
	/** In the container: `/home/developer/workspace/.st/ctx/<id>`. */
	dir?: string;
	baseSha?: string | null;
	/** Its ports: portBase … portBase+99. */
	portBase?: number | null;
	state: string;
	createdAt: string;
	closedAt: string | null;
}

export type TaskStatus = "todo" | "doing" | "review" | "done";
export type TaskPriority = "low" | "normal" | "high";
/** epic > story > task > bug: a parent is always of greater rank (v45, #1022). */
export type TaskType = "epic" | "story" | "task" | "bug";
/** How a `done` element was closed. */
export type TaskResolution = "done" | "wontdo" | "duplicate";

/** An element with children, over its leaf descendants (computed on read, docs/ACP_AGENTS.md §4c). */
export interface TaskProgress {
	total: number;
	done: number;
	doing: number;
	blocked: number;
	openBugs: number;
	awaitingOwner: number;
	requestsUsed: number;
}

/** What really happens around a task, derived on read (docs/ACP_AGENTS.md §4c). */
export interface TaskActivity {
	kind: "running" | "queued" | "uncertain" | "waitOwner" | "work" | "externalWait";
	agent: string;
	conversationId: string | null;
	since: string | null;
	messageId?: number;
	questionId?: number;
	workId?: string;
	/**
	 * `running` / `queued` (#526, «Ahora» §4.3 a): who started the run — a
	 * continuation's codes, or whoever asked. Absent from an older backend.
	 */
	startedBy?:
		| { kind: "continuation"; event: string | null; reasonCode: string | null; ref: string | null }
		| { kind: "request"; from: string };
	/** `externalWait` (Stage 5B): what the task waits for on GitHub. */
	wait?: {
		id: number;
		kind: ExternalWaitKind;
		ref: string;
		declaredSha: string | null;
		headSha: string | null;
		checkedAt: string | null;
		observed: unknown;
		automation: string;
		readState: string | null;
	};
}

export interface TaskLink {
	kind: "work" | "pr" | "dep" | "external" | "relates" | "duplicates";
	ref: string;
	createdBy: string;
	createdAt: string;
}

export interface TaskBudget {
	used: number;
	limit: number | null;
	exhausted?: boolean;
	/** At 80 % and not spent (I-14): the backend's, never computed here. Only in a read. */
	warn?: boolean;
}

/** What a budget went on (I-14, GET /tasks/:id `spend`): a root's subtree, a task's own. */
export interface TaskSpend {
	work: number;
	coordination: number;
	waits: number;
	/** Deleted rows, drift, the cancelled ones counted before v58: shown only when > 0. */
	other: number;
	/** Only on a root: the three tasks of its subtree that spent the most. */
	top?: Array<{ id: number; title: string; used: number }>;
}

/**
 * A task as a read answers it. A live frame (`{type: "task"}`) carries the
 * declared part only — none of the optional fields, or just `links`.
 */
/** acp/continuation.ts's reasons, then busy and the project's effective continuity. */
export type AcpContinuationReason =
	| "container"
	| "not-open"
	| "no-scope"
	| "no-assignee"
	| "blocked"
	| "dependency"
	| "budget"
	| "question"
	| "external-wait"
	| "interrupted"
	| "in-progress"
	| "held"
	| "assignee-busy"
	| "off"
	| "observe"
	| "ready";

export interface AcpTask {
	id: number;
	projectId: string;
	parentId: number | null;
	/** Its root (its own id on a root). */
	rootId: number;
	type: TaskType;
	title: string;
	description: string;
	assignee: string | null;
	reviewer: string | null;
	coordinator: string | null;
	priority: TaskPriority;
	status: TaskStatus;
	blockedReason: string | null;
	version: number;
	originKey: string | null;
	originMessageId: number | null;
	conversationId: string | null;
	/** A root's (the goal's) budget of agent requests; null on a child. */
	budget: TaskBudget | null;
	requestsUsed: number;
	createdBy: string;
	updatedBy: string;
	createdAt: string;
	updatedAt: string;
	doneAt: string | null;
	doneBy: string | null;
	resolution: TaskResolution | null;
	duplicateOf: number | null;
	archivedAt: string | null;
	/** The agent's note (#512, `st task note`): unverified, what only the agent knows. */
	note?: { text: string; at: string | null; by: string | null; messageId: number | null } | null;
	links?: TaskLink[];
	activity?: TaskActivity[];
	contradiction?: string | null;
	dependencies?: Array<{
		taskId: number;
		title: string | null;
		status: TaskStatus | null;
		resolution?: TaskResolution | null;
	}>;
	previousRunActive?: Array<{ messageId: number; agent: string }>;
	/** This task's own cap of agent requests. */
	taskBudget?: TaskBudget;
	/** Only on an element with children, and only in a read (a frame keeps the last one). */
	/**
	 * Why nobody goes on with it by itself (#520, «Ahora»): only on a task or bug
	 * in todo/doing. `detail`: the root (`no-scope`) or the open dep (`dependency`).
	 */
	continuation?: {
		reason: AcpContinuationReason;
		detail: number | null;
		/** `held`: why its continuation was held (loop, agent-daily-cap, task-budget…) and its wait, for Pendientes. */
		heldReason?: string | null;
		waitId?: number;
	};
	progress?: TaskProgress;
}

/** GET /api/acp/tasks: one page of a project's board. */
export interface AcpTaskPage {
	projectId: string;
	open: AcpTask[];
	done: AcpTask[];
	/** The elements above the page's that the page does not carry. */
	ancestors?: AcpTask[];
	nextOpen: number | null;
	nextDone: string | null;
}

/** GET /api/acp/tasks?archived=1: the archived epics, newest first. */
export interface AcpArchivedPage {
	projectId: string;
	archived: AcpTask[];
	nextArchived: string | null;
}

/** An element another one names, as a detail lists it. */
export interface TaskBrief {
	id: number;
	type: TaskType;
	title: string;
	status: TaskStatus;
	resolution: TaskResolution | null;
}

/** The tokens the adapters reported for a subtree's messages (only counters some reported). */
export interface TaskTokens {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	reported: number;
	missing: number;
	truncated: boolean;
}

/** One entry of a task's history: `data` per kind (the v29 triggers). */
export interface TaskEvent {
	id: number;
	actor: string;
	kind: string;
	data: Record<string, unknown> | null;
	at: string;
}

/** GET /api/acp/tasks/:id/tree (acp/tasks.ts tree). */
export interface AcpTaskTree {
	rootId: number;
	ancestors: Array<{ id: number; type: TaskType; title: string; status: TaskStatus }>;
	tasks: AcpTask[];
	/** More rows than a subtree read takes: what is counted is a floor. */
	truncated: boolean;
	tokens: TaskTokens;
}

/** GET /api/acp/tasks/:id: its path, its children, its relations both ways and its latest history. */
export interface AcpTaskShow {
	task: AcpTask;
	parent: AcpTask | null;
	/** Root first. */
	ancestors: Array<{ id: number; type: TaskType; title: string; status: TaskStatus }>;
	children: AcpTask[];
	relations: {
		blockedBy: TaskBrief[];
		blocks: TaskBrief[];
		relates: TaskBrief[];
		duplicates: TaskBrief[];
		duplicatedBy: TaskBrief[];
	};
	tokens: TaskTokens;
	/** I-14: what its budget went on (absent from a backend before v59). */
	spend?: TaskSpend;
	events: TaskEvent[];
	/** Stage 5B: its external waits, open and closed in the last 30 days. */
	waits?: ExternalWait[];
}

// ── External waits (Stage 5B, docs/ACP_AGENTS.md §4h) ─────────────────────

/** `task-deps` (5C) is internal: written when a task's last dependency closes, never declared. */
export type ExternalWaitKind =
	| "pr-checks"
	| "pr-merged"
	| "run"
	| "deploy"
	| "task-deps"
	/** 6B (#521): internal, written by the board's and the runs' events, never declared. */
	| "continuation"
	/** #522: an operator's `OPS-RESULT <marca>` line in a comment of an issue. */
	| "comment";
/** Why a result was held (5C): final, it goes to Pendientes. */
export type WaitHeldReason =
	| "no-recipient"
	| "task-budget"
	| "goal-budget"
	| "chain-budget"
	| "loop"
	/** A continuation past the agent's cap of the last 24 h (#521). */
	| "agent-daily-cap";
export type WaitHeldDetail =
	| "work-inactive"
	| "agent-left"
	| "task-done"
	| "session-ended"
	| "no-assignee"
	| "topic-archived";
/** A wait as every read and the `{type: "wait"}` frame carry it (#1019's UI contract). */
export interface ExternalWait {
	id: number;
	projectId: string;
	/** null only on a held task-deps wait whose task has no agent assignee. */
	agent: string | null;
	context: string | null;
	conversationId: string | null;
	taskId: number | null;
	messageId: number | null;
	kind: ExternalWaitKind;
	ref: string;
	state: "open" | "met" | "expired" | "cancelled";
	reason: string | null;
	declaredSha: string | null;
	headSha: string | null;
	observed: unknown;
	checkedAt: string | null;
	readError: string | null;
	outcome: "success" | "failure" | "not-started" | "closed" | "timeout" | "not-found" | null;
	outcomeSha: string | null;
	outcomeAt: string | null;
	failed: number | null;
	total: number | null;
	/** «checks» (#399): passed apart from skipped and neutral; absent / null on an older result. */
	passed?: number | null;
	skipped?: number | null;
	neutral?: number | null;
	result: unknown;
	/** null on a closed one: still to deliver (5C); `stopped`: closed while the server was stopped. */
	delivery: "suppressed" | "stopped" | "held" | "delivered" | null;
	deliveryNote: string | null;
	heldReason?: WaitHeldReason | null;
	heldDetail?: WaitHeldDetail | null;
	/** The message that delivered it (5C), for «Ver en el tema ›». */
	deliveredMessageId?: number | null;
	reviewedAt: string | null;
	createdAt: string;
	expiresAt: string;
	closedAt: string | null;
}

export type AutomationMode = "off" | "observe" | "active";
export type DeploySource = "server" | "github";
/** A project's automation, as Ajustes reads it and the `{type: "automation"}` frame carries it. */
export interface ProjectAutomation {
	projectId: string;
	automation: AutomationMode;
	repo: string | null;
	/** How `st wait deploy` is verified (#338): not configured, this backend, or a GitHub environment. */
	deploy: { source: DeploySource | null; env: string | null };
	read: {
		state: "ok" | "unreadable" | "retrying" | null;
		reason: "no-repo" | "no-token" | "rejected" | "quota" | "network" | null;
		since: string | null;
		lastReadAt: string | null;
	};
}
/** The server-wide stop (5C, admin): nothing is delivered while it is on. */
export interface AutomationStop {
	stop: { stopped: boolean; since: string | null; by: string | null };
	activeProjects: number;
}
/** What a project's token can read (#335): one row per capability, in Ajustes' order. */
export type AccessKey =
	| "repo"
	| "pulls"
	| "actions"
	| "checks"
	| "statuses"
	| "protection"
	| "deployments";
export interface AccessItem {
	key: AccessKey;
	state:
		| "available"
		| "via-actions"
		| "missing-permission"
		| "token-incompatible"
		| "not-configured"
		| "temporary-error"
		| "unavailable"
		| "untested";
	permission?: string;
	env?: string;
}
export interface ProjectAccess {
	projectId: string;
	testedAt: string | null;
	items: AccessItem[];
	failedAt: string | null;
	testing: boolean;
}

/** «Probar acceso»: the diagnosis, now (the frame brings it to other tabs too). */
export async function acpProbeAccess(projectId: string): Promise<ProjectAccess> {
	return acpJson(`/projects/${encodeURIComponent(projectId)}/automation/probe`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: "{}",
	});
}

/**
 * Continuity in a project (#520, ux-detalle §4.4): the chosen mode, the one
 * that holds (the lowest of it, the automation and the stop) and why, the cap
 * and what each agent used — in the last `windowHours` (24, moving: never the
 * calendar day).
 */
export interface ContinuationInfo {
	mode: AutomationMode;
	effective: AutomationMode;
	limitedBy: "automation-off" | "automation-observe" | "stopped" | null;
	dailyCap: number;
	windowHours: number;
	today: Array<{ agent: string; used: number }>;
}

export interface AutomationPage extends ProjectAutomation, Partial<AutomationStop> {
	/** Continuity (#520); absent from an older backend. */
	continuation?: ContinuationInfo;
	/** The access diagnosis (#335); absent from an older backend. */
	access?: ProjectAccess;
	/** Open waits, newest first. */
	open: ExternalWait[];
	/** Closed without delivery in the last 30 days, newest first. */
	log: ExternalWait[];
	nextBefore: number | null;
}

export async function acpAutomation(projectId: string, before?: number): Promise<AutomationPage> {
	const q = before ? `?before=${before}` : "";
	return acpJson(`/projects/${encodeURIComponent(projectId)}/automation${q}`);
}

/** PATCH: the mode and/or the repo (null clears it); a new repo cancels the open waits. */
export async function acpSetAutomation(
	projectId: string,
	body: {
		automation?: AutomationMode;
		/** Continuity's mode (#520): only the person changes it. */
		continuation?: AutomationMode;
		repo?: string | null;
		deploySource?: DeploySource | null;
		deployEnv?: string;
	},
): Promise<AutomationPage> {
	return acpJson(`/projects/${encodeURIComponent(projectId)}/automation`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

/** The [st-contexto] block a message's session was given (#526, §5.2); 404 `no-context`. */
export async function acpMessageContext(id: number): Promise<{ text: string }> {
	return acpJson(`/messages/${id}/context`);
}

/** «Dar por vista» on a held result or an expired deploy. 409 `wait-not-held`. */
export async function acpReviewWait(id: number): Promise<ExternalWait> {
	return acpJson(`/waits/${id}/review`, { method: "POST" });
}

/** The server-wide stop (admin only): put or take it off; the answer is the new state. */
export async function setAutomationStop(stopped: boolean): Promise<AutomationStop> {
	const res = await apiFetch(`/admin/automation/${stopped ? "stop" : "resume"}`, {
		method: "POST",
	});
	const body = (await res.json().catch(() => ({}))) as AutomationStop & { error?: string };
	if (!res.ok)
		throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status });
	return body;
}

/** «Dejar de esperar» (the person). 409 `wait-not-open`: it closed meanwhile. */
export async function acpCancelWait(id: number): Promise<ExternalWait> {
	return acpJson(`/waits/${id}/cancel`, { method: "POST" });
}

export interface AcpTaskSummary {
	open: number;
	blocked: number;
	/** In review with no reviewer: only the person can approve it. */
	awaitingOwner: number;
	/** Archived epics. */
	archived: number;
}

async function acpJson<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await apiFetch(`/acp${path}`, init);
	const body = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
	if (!res.ok)
		throw Object.assign(new Error(body.message ?? body.error ?? `HTTP ${res.status}`), {
			status: res.status,
			code: body.error,
			body,
		});
	return body;
}

/**
 * `running` as a list of ids. The frontend (Pages) goes live at merge, the
 * backend at its deploy: until then the backend answers one id or null
 * (before slots), and a number reaching `.find`/`.includes` would throw.
 */
export function runningIds(r: unknown): number[] {
	if (Array.isArray(r)) return r.filter((x): x is number => typeof x === "number");
	return typeof r === "number" ? [r] : [];
}
const agentIn = (a: AcpAgentInfo): AcpAgentInfo => ({ ...a, running: runningIds(a.running) });
const feedIn = (f: AcpFeed): AcpFeed => ({
	...f,
	...(f.agent ? { agent: agentIn(f.agent) } : {}),
	...(f.agents ? { agents: f.agents.map(agentIn) } : {}),
});

const beforeQ = (before?: number | null) => (before ? `?before=${before}` : "");
export const acpListAgents = async () => (await acpJson<AcpAgentInfo[]>("/agents")).map(agentIn);
export const acpFeed = async (name: string, before?: number | null) =>
	feedIn(await acpJson<AcpFeed>(`/agents/${encodeURIComponent(name)}/feed${beforeQ(before)}`));
export const acpProjectFeed = async (projectId: string, before?: number | null) =>
	feedIn(
		await acpJson<AcpFeed>(`/projects/${encodeURIComponent(projectId)}/feed${beforeQ(before)}`),
	);
/** One message to agent `to` in topic `conversationId` (every message is in a topic). */
export const acpSend = (
	to: string,
	body: string,
	opts: { conversationId: string; clientId?: string; attachments?: number[] },
) =>
	acpJson<AcpMessage>("/messages", {
		method: "POST",
		body: JSON.stringify({
			to,
			body,
			conversationId: opts.conversationId,
			...(opts.clientId ? { clientId: opts.clientId } : {}),
			...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
		}),
	});
export const acpConversationFeed = async (id: string, before?: number | null) =>
	feedIn(await acpJson<AcpFeed>(`/conversations/${encodeURIComponent(id)}/feed${beforeQ(before)}`));
/** A topic's page centred on a message (a link to it), or the one after an id (#147). */
export const acpConversationFeedAt = async (
	id: string,
	at: { around: number } | { after: number },
) =>
	feedIn(
		await acpJson<AcpFeed>(
			`/conversations/${encodeURIComponent(id)}/feed?${
				"around" in at ? `around=${at.around}` : `after=${at.after}`
			}`,
		),
	);
export const acpConversations = (projectId: string, archived = false) =>
	acpJson<AcpConversation[]>(
		`/projects/${encodeURIComponent(projectId)}/conversations${archived ? "?archived=1" : ""}`,
	);
/** Idempotent by `clientRequestId`: a retry after an unknown outcome is the same topic. */
export const acpCreateConversation = (projectId: string, title: string, clientRequestId: string) =>
	acpJson<AcpConversation>("/conversations", {
		method: "POST",
		body: JSON.stringify({ projectId, title, clientRequestId }),
	});
export const acpRenameConversation = (id: string, title: string) =>
	acpJson<AcpConversation>(`/conversations/${encodeURIComponent(id)}`, {
		method: "PATCH",
		body: JSON.stringify({ title }),
	});
export const acpArchiveConversation = (id: string) =>
	acpJson<AcpConversation>(`/conversations/${encodeURIComponent(id)}/archive`, { method: "POST" });
/**
 * Deletes an ARCHIVED topic for good (409 `not-archived`, 409 `in-use`
 * with `body.reasons`). 204: no body.
 */
export const acpDeleteConversation = (id: string) =>
	acpJson<unknown>(`/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
/** What emptying a part of the Archive did: what is in course stays (`kept`). */
export interface ArchiveEmptied {
	deleted: number;
	kept: number;
}
/** Empties the project's previous Project Chat. */
export const acpEmptyProjectArchive = (projectId: string) =>
	acpJson<ArchiveEmptied>(`/projects/${encodeURIComponent(projectId)}/archive`, {
		method: "DELETE",
	});
/** Empties an agent's individual chat history (its direct messages). */
export const acpEmptyAgentArchive = (name: string) =>
	acpJson<ArchiveEmptied>(`/agents/${encodeURIComponent(name)}/archive`, { method: "DELETE" });
/** Why a topic of a batch was left as it was (docs/ACP_AGENTS.md §4b Batches). */
export type SkipReason =
	| "message-active"
	| "question-open"
	| "work-open"
	| "task-open"
	| "wait-open"
	| "not-found"
	| "not-archived"
	| "retry"
	| "not-uncertain";
export interface BatchSkip {
	id: string;
	reasons: SkipReason[];
	/** With `task-open`: the open tasks that name the topic. */
	taskIds?: number[];
}
export interface BatchResult<T = string> {
	done: T[];
	skipped: Array<Omit<BatchSkip, "id"> & { id: T }>;
}
const batch = <T = string>(path: string, body: unknown) =>
	acpJson<BatchResult<T>>(path, { method: "POST", body: JSON.stringify(body) });
export const acpArchiveMany = (ids: string[]) => batch("/conversations/archive", { ids });
export const acpDeleteMany = (ids: string[]) => batch("/conversations/delete", { ids });
/** «Marcar como leído» of a project, or of every one: up to what each topic lists now. */
export const acpReadAll = (projectId?: string) =>
	batch("/conversations/read", projectId ? { projectId } : {});
/** «Dar por revisadas»: these interruptions, or every one not reviewed yet. */
export const acpReviewMany = (which: number[] | "all") =>
	batch<number>("/messages/review", which === "all" ? { all: true } : { ids: which });
/** «Marcar como leídas» of the topics named: each up to what it lists (never now). */
export const acpReadMany = (ids: string[]) => batch("/conversations/read", { ids });
export const acpMuteMany = (ids: string[], muted: boolean) =>
	batch("/conversations/mute", { ids, muted });
export const acpMute = (id: string, muted: boolean) =>
	acpJson<AcpConversation>(
		`/conversations/${encodeURIComponent(id)}/${muted ? "mute" : "unmute"}`,
		{
			method: "POST",
		},
	);
export const acpPin = (id: string, pinned: boolean) =>
	acpJson<AcpConversation>(`/conversations/${encodeURIComponent(id)}/${pinned ? "pin" : "unpin"}`, {
		method: "POST",
	});

// ── Search, saved messages (#147, docs/ACP_AGENTS.md §4f) ──────────────────

/** Plain text and the ranges that matched ([start, end), UTF-16) — never markup. */
export interface SearchSnippet {
	text: string;
	matches: Array<[number, number]>;
}
export interface SearchGroup<T> {
	items: T[];
	/** -1 on a later page of messages: keep the first answer's. */
	total: number;
	next: string | null;
	scanCapped?: boolean;
	totalCapped?: boolean;
}
export interface SearchTopic {
	id: string;
	projectId: string;
	projectName: string;
	title: SearchSnippet;
	lastActivityAt: string;
	archived: boolean;
}
export interface SearchTask {
	id: number;
	projectId: string;
	projectName: string;
	title: SearchSnippet;
	status: TaskStatus;
	blocked: boolean;
	updatedAt: string;
	archived: boolean;
}
export interface SearchMessage {
	id: number;
	projectId: string | null;
	projectName: string | null;
	conversationId: string | null;
	conversationTitle: string | null;
	archived: boolean;
	from: string;
	to: string;
	kind: string;
	createdAt: string;
	in: "body" | "result";
	snippet: SearchSnippet;
}
export interface SearchFile {
	id: number;
	projectId: string | null;
	projectName: string | null;
	name: SearchSnippet;
	mime: string;
	size: number;
	author: string | null;
	conversationId: string | null;
	conversationTitle: string | null;
	createdAt: string;
	archived: boolean;
}
/** A knowledge entry found (#524, Etapa 6 ux-detalle §3). */
export interface SearchKnowledge {
	id: number;
	ref: string;
	projectId: string | null;
	projectName: string | null;
	scope: "project" | "global";
	title: SearchSnippet;
	snippet: SearchSnippet | null;
	category: string;
	state: "current" | "unverified" | "superseded" | "invalidated";
	author: string;
	verifiedBy: string | null;
	verifiedAt: string | null;
	external: boolean;
	/** The replacement (its title null if it was purged). */
	supersededBy: { id: number; ref: string; title: string | null } | null;
	offeredAutomatically: boolean;
	updatedAt: string;
	createdAt: string;
	version: number;
	archived: boolean;
}
export interface SearchResults {
	topics: SearchGroup<SearchTopic>;
	tasks: SearchGroup<SearchTask>;
	knowledge: SearchGroup<SearchKnowledge>;
	messages: SearchGroup<SearchMessage>;
	files: SearchGroup<SearchFile>;
}
export type SearchGroupName = keyof SearchResults;
export interface SearchScope {
	projectId?: string | null;
	archived?: boolean;
	/** Knowledge: the superseded and invalidated entries too. */
	knowledgeAll?: boolean;
}

function searchQuery(q: string, scope: SearchScope): URLSearchParams {
	const p = new URLSearchParams({ q });
	if (scope.projectId) p.set("projectId", scope.projectId);
	if (scope.archived) p.set("archived", "1");
	if (scope.knowledgeAll) p.set("knowledgeAll", "1");
	return p;
}
export const acpSearch = (q: string, scope: SearchScope) =>
	acpJson<SearchResults>(`/search?${searchQuery(q, scope)}`);
/** A group's next page («Ver N más»), same scope. */
export function acpSearchMore<K extends SearchGroupName>(
	q: string,
	scope: SearchScope,
	type: K,
	cursor: string,
	limit = 10,
): Promise<SearchResults[K]> {
	const p = searchQuery(q, scope);
	p.set("type", type);
	p.set("cursor", cursor);
	p.set("limit", String(limit));
	return acpJson<SearchResults[K]>(`/search?${p}`);
}
/** The topic's search bar: the matching ids, oldest first (the newest 500 at most). */
export const acpSearchTopic = (conversationId: string, q: string) =>
	acpJson<{ ids: number[]; total: number; truncated: boolean }>(
		`/conversations/${encodeURIComponent(conversationId)}/search?${new URLSearchParams({ q })}`,
	);

export interface SavedMessage {
	messageId: number;
	savedAt: string;
	projectId: string | null;
	conversationId: string | null;
	conversationTitle: string | null;
	/** false: deleted since. */
	exists: boolean;
	from: string | null;
	to: string | null;
	createdAt: string | null;
	excerpt: string | null;
	resultExcerpt: string | null;
}
export const acpSave = (messageId: number, saved: boolean) =>
	acpJson<unknown>(`/messages/${messageId}/saved`, { method: saved ? "PUT" : "DELETE" });
export const acpSaved = (opts: { projectId?: string | null; before?: string | null } = {}) => {
	const p = new URLSearchParams();
	if (opts.projectId) p.set("projectId", opts.projectId);
	if (opts.before) p.set("before", opts.before);
	const qs = p.toString();
	return acpJson<{ items: SavedMessage[]; next: string | null }>(`/saved${qs ? `?${qs}` : ""}`);
};

// ── Knowledge (Etapa 6, #523/#527, docs/ACP_AGENTS.md §4i) ───────────────────

export type KnowledgeCategory =
	| "decision"
	| "procedure"
	| "fact"
	| "constraint"
	| "known-issue"
	| "preference";
export type KnowledgeState = "current" | "unverified" | "superseded" | "invalidated";
/** The list's state filter: `live` = current and unverified (the default). */
export type KnowledgeStateFilter = "live" | KnowledgeState | "stale30" | "all";
export type KnowledgeSourceKind = "message" | "task" | "pr" | "file" | "url" | "none";

/** An entry as a list shows it. */
export interface KnowledgeEntry {
	id: number;
	/** `k<N>`. */
	ref: string;
	/** null: global. */
	projectId: string | null;
	scope: "project" | "global";
	title: string;
	category: KnowledgeCategory;
	state: KnowledgeState;
	/** `owner` or an agent's name. */
	author: string;
	verifiedBy: string | null;
	verifiedAt: string | null;
	external: boolean;
	/** The entry that replaced it; `title` null when it was purged. */
	supersededBy: { id: number; ref: string; title: string | null } | null;
	/** Reaches an agent's context by itself: the backend says it, never the UI. */
	offeredAutomatically: boolean;
	updatedAt: string;
	createdAt: string;
	version: number;
	/** With `q`: the title's match ranges. */
	matches?: Array<[number, number]>;
}
export interface KnowledgePage {
	entries: KnowledgeEntry[];
	total: number;
	filtered: number;
	authors: string[];
	/** The `before` of the next page; null at the end. */
	next: string | null;
}
export interface KnowledgeFilters {
	q?: string;
	scope?: "project" | "global";
	author?: string;
	category?: KnowledgeCategory;
	state?: KnowledgeStateFilter;
}
/** One entry whole (`GET /knowledge/:id`). */
export interface KnowledgeDetail extends KnowledgeEntry {
	text: string;
	/** Resolved by the backend (ACP_AGENTS §4i). */
	source: {
		kind: KnowledgeSourceKind;
		ref: string | null;
		/** «#22 título», «Mensaje de @arq en «tema»», «PR #12», a path; null for a URL or none. */
		label: string | null;
		/** Outside the app (GitHub, the URL); null when there is none. */
		url: string | null;
		/** The message or task is not there, or not the caller's to see. */
		gone: boolean;
		/** A message's time. */
		at: string | null;
		/** A message's topic, for its link. */
		conversationId: string | null;
	};
	linkedTasks: number[];
	invalidReason: string | null;
	offerReason:
		| "verified-by-owner"
		| "unverified"
		| "verified-by-agent"
		| "superseded"
		| "invalidated";
	offered: {
		count: number;
		last: { agent: string | null; taskId: number | null; at: string } | null;
	};
	history: Array<{
		at: string;
		actor: string;
		kind: string;
		detail: Record<string, unknown> | null;
	}>;
}
/** What a form writes. The person names `projectId`, or `scope: "global"`. */
export interface KnowledgeInput {
	title: string;
	text: string;
	category: KnowledgeCategory;
	source?: { kind: KnowledgeSourceKind; ref?: string };
	projectId?: string;
	scope?: "global";
	/** Saved although similar entries exist (409 `similar`). */
	distinct?: boolean;
	/** Replaces this entry (with its `version`). */
	supersedes?: number;
	version?: number;
}
/** A candidate of 409 `similar`. */
export interface KnowledgeSimilar {
	id: number;
	ref: string;
	title: string;
	state: KnowledgeState;
	author: string;
	verifiedBy: string | null;
	updatedAt: string;
	excerpt: string;
	/** What «Guardar y reemplazar» names, 409 `stale` otherwise. */
	version: number;
}
export const acpKnowledgeShow = (id: number) => acpJson<KnowledgeDetail>(`/knowledge/${id}`);
export const acpKnowledgeCreate = (b: KnowledgeInput) =>
	acpJson<KnowledgeEntry>("/knowledge", { method: "POST", body: JSON.stringify(b) });
export const acpKnowledgeEdit = (
	id: number,
	b: {
		version: number;
		title?: string;
		text?: string;
		category?: KnowledgeCategory;
		source?: KnowledgeInput["source"];
	},
) => acpJson<KnowledgeEntry>(`/knowledge/${id}`, { method: "PATCH", body: JSON.stringify(b) });
export const acpKnowledgeVerify = (id: number, version: number) =>
	acpJson<KnowledgeEntry>(`/knowledge/${id}/verify`, {
		method: "POST",
		body: JSON.stringify({ version }),
	});
export const acpKnowledgeInvalidate = (id: number, version: number, reason?: string) =>
	acpJson<KnowledgeEntry>(`/knowledge/${id}/invalidate`, {
		method: "POST",
		body: JSON.stringify({ version, ...(reason ? { reason } : {}) }),
	});
export const acpKnowledgePurge = (id: number) =>
	acpJson<unknown>(`/knowledge/${id}`, { method: "DELETE" });
export const acpKnowledgeList = (
	projectId: string,
	f: KnowledgeFilters = {},
	before: string | null = null,
) => {
	const p = new URLSearchParams({ projectId });
	for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
	if (before) p.set("before", before);
	return acpJson<KnowledgePage>(`/knowledge?${p}`);
};

// ── An agent's native memory, read only (#525, docs/ACP_AGENTS.md §2a) ──────

export interface AgentMemoryFile {
	/** Relative to `~/.claude`: `projects/<project>/memory/<file>.md`. */
	path: string;
	file: string;
	size: number;
	mtime: string;
	frontmatter: {
		name: string | null;
		description: string | null;
		type: string | null;
		/** What Claude Code stamps (8B.1-a): the session that wrote it, and when (text, cut). */
		originSessionId?: string | null;
		modified?: string | null;
	};
	/** The conversation it was written in (8B.1-a); null: «sin origen». */
	originConversationId?: string | null;
	/** The body without its frontmatter (redacted); null when not shown. */
	text: string | null;
	/** 0-based indexes of `text`'s lines that speak of authorisations or permissions. */
	flaggedLines: number[];
	unreadable: "too-large" | "not-text" | null;
}
export interface AgentMemory {
	dir: string;
	readAt: string;
	truncated: boolean;
	/** Flagged first, then MEMORY.md, then the rest by path (the backend's order). */
	files: AgentMemoryFile[];
	/** Its index (`MEMORY.md`, 8B.1-a), as written; null without one. */
	index?: { path: string; text: string; truncated: boolean } | null;
}
export const acpAgentMemory = (name: string) =>
	acpJson<AgentMemory>(`/agents/${encodeURIComponent(name)}/memory`);

/** The read mark: the newest event time the reader saw (the server keeps the max). */
export const acpReadConversation = (id: string, at: string) =>
	acpJson<AcpConversation>(`/conversations/${encodeURIComponent(id)}/read`, {
		method: "POST",
		body: JSON.stringify({ at }),
	});
/**
 * A post in a topic: one row per recipient under one client id. `team`:
 * the project's agents as of now («Todo el equipo»), resolved by the server.
 */
export const acpPost = (
	conversationId: string,
	to: string[] | "team",
	body: string,
	clientId: string,
	attachments: number[] = [],
) =>
	acpJson<{ messages: AcpMessage[]; replayed?: boolean }>("/messages", {
		method: "POST",
		body: JSON.stringify({
			conversationId,
			...(to === "team" ? { team: true } : { to }),
			body,
			clientId,
			...(attachments.length ? { attachments } : {}),
		}),
	});
export const acpInbox = () => acpJson<AcpInbox>("/inbox");

// ── Shared files (#894 R-C) ──────────────────────────────────────────────────

/** A shared file's record (`GET /shared/:id/meta`, a library row, an upload's answer). */
export interface AcpSharedFile {
	id: number;
	/** `shared:<id>`: what a message names it by. */
	ref: string;
	name: string;
	mime: string;
	size: number;
	projectId: string | null;
	messageId: number | null;
	conversationId: string | null;
	/** The agent that shared it; null = the person. */
	author: string | null;
	createdAt: string;
}

/**
 * A shared file's content. The backend always answers it as a download
 * (`attachment`, sandboxed): the app builds the blob URL itself. A refusal
 * keeps its status (404 = deleted, foreign or missing; 429 = the read limit).
 */
/**
 * The person's upload of one file (an attachment), with its progress: XHR,
 * since fetch reports no upload progress. `X-ST-Upload: 1` makes the
 * multipart a preflighted request (the backend's CSRF guard). A refusal
 * keeps `status`, `code` and the body (`quota-exceeded` brings its usage).
 */
export function acpUploadShared(
	file: File,
	conversationId: string | null,
	onProgress: (percent: number) => void,
): { done: Promise<AcpSharedFile>; abort: () => void } {
	const xhr = new XMLHttpRequest();
	const sentAuth = _loggedIn;
	const sentEpoch = authEpoch;
	const done = new Promise<AcpSharedFile>((resolve, reject) => {
		const q = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
		xhr.open("POST", `${API_BASE}/acp/shared${q}`);
		xhr.withCredentials = true;
		xhr.setRequestHeader("X-ST-Upload", "1");
		xhr.upload.addEventListener("progress", (e) => {
			if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
		});
		xhr.addEventListener("load", () => {
			let body: Record<string, unknown> = {};
			try {
				body = JSON.parse(xhr.responseText) as Record<string, unknown>;
			} catch {
				/* not JSON: the status says it */
			}
			if (xhr.status >= 200 && xhr.status < 300) {
				onProgress(100);
				resolve(body as unknown as AcpSharedFile);
				return;
			}
			// The same stale-cookie rule as apiFetch.
			if (sentAuth && xhr.status === 401 && _loggedIn && sentEpoch === authEpoch) {
				setAuthMirror(false, false, false);
				window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
			}
			const code = typeof body.error === "string" ? body.error : null;
			reject(Object.assign(new ApiCodeError(`HTTP ${xhr.status}`, code, xhr.status), { body }));
		});
		xhr.addEventListener("error", () => reject(new Error("network")));
		xhr.addEventListener("abort", () => reject(new Error("aborted")));
		const fd = new FormData();
		fd.append("file", file, file.name);
		xhr.send(fd);
	});
	return { done, abort: () => xhr.abort() };
}

/** A row of the Biblioteca; a deleted one (`deleted=1`) carries its window. */
export type AcpLibraryItem = AcpSharedFile & {
	conversationTitle: string | null;
	deletedAt?: string;
	/** null = the person (the only one who deletes). */
	deletedBy?: string | null;
	restorableUntil?: string;
	restorable?: boolean;
};
/**
 * A page of the project's Biblioteca: newest first, ≤ 50; `nextBefore` null
 * = the last. `total` counts every match; the space fields are absent from
 * an older backend (then the meter is not drawn).
 */
export interface AcpSharedPage {
	items: AcpLibraryItem[];
	nextBefore: number | null;
	total?: number;
	/** Live files: what the quota counts. */
	usedBytes?: number;
	quotaBytes?: number;
	/** Deleted files still on disk until «Liberar espacio». */
	deletedBytes?: number;
	retentionDays?: number;
}
/** The library's filters, as the API and the address name them. */
export interface LibraryFilters {
	q?: string;
	type?: "image" | "video" | "document" | "other";
	/** An agent's name, or `_me` (the person). */
	author?: string;
	/** A topic's id, or `_none`. */
	topic?: string;
}
export const acpSharedLibrary = (
	projectId: string,
	opts: {
		before?: number | null;
		deleted?: boolean;
		filters?: LibraryFilters;
		limit?: number;
	} = {},
) => {
	const q = new URLSearchParams();
	for (const [k, v] of Object.entries(opts.filters ?? {})) if (v) q.set(k, v);
	if (opts.deleted) q.set("deleted", "1");
	if (opts.before) q.set("before", String(opts.before));
	if (opts.limit) q.set("limit", String(opts.limit));
	const qs = q.toString();
	return acpJson<AcpSharedPage>(
		`/projects/${encodeURIComponent(projectId)}/shared${qs ? `?${qs}` : ""}`,
	);
};
/** What the filters can offer: authors (null = the person), topics, kinds present. */
export interface AcpSharedFacets {
	authors: Array<string | null>;
	topics: Array<{ id: string; title: string | null }>;
	hasNoTopic: boolean;
	types: Array<NonNullable<LibraryFilters["type"]>>;
}
export const acpSharedFacets = (projectId: string) =>
	acpJson<AcpSharedFacets>(`/projects/${encodeURIComponent(projectId)}/shared/facets`);
/** «Liberar espacio»: what it would free (`dryRun`) or what it freed. */
export interface SharedCollectResult {
	files: number;
	bytes: number;
}
export const acpSharedCollect = (projectId: string, dryRun: boolean) =>
	acpJson<SharedCollectResult>(
		`/projects/${encodeURIComponent(projectId)}/shared/collect${dryRun ? "?dryRun=1" : ""}`,
		dryRun ? undefined : { method: "POST" },
	);
export type SharedSkipReason =
	| "not-found"
	| "already-deleted"
	| "forbidden"
	| "not-deleted"
	| "expired"
	| "quota-exceeded"
	| "too-recent";
export interface SharedBatchResult {
	done: number[];
	/** `retryAfter` (purge, `too-recent`): when the content's hour of grace ends. */
	skipped: Array<{ id: number; reason: SharedSkipReason; retryAfter?: string }>;
	/** Restore only: the quota left after it (what fits comes back, the rest is listed). */
	freeBytes?: number;
	/** Purge only: what really left the disk, and what a concurrent share kept for the collection. */
	freedBytes?: number;
	pendingBytes?: number;
}
/**
 * Logical deletion or restore of a project's files, one request (`{done, skipped}`);
 * `purge` («Eliminar definitivamente», #147): deleted ones only, their content freed.
 */
export const acpSharedBatch = (
	projectId: string,
	verb: "delete" | "restore" | "purge",
	ids: number[],
) =>
	acpJson<SharedBatchResult>(`/projects/${encodeURIComponent(projectId)}/shared/${verb}`, {
		method: "POST",
		body: JSON.stringify({ ids }),
	});
/**
 * Logical deletion of one (the person's): out of the library and of every
 * message that shows it. Only a project's file can be (the composer uploads
 * into its topic's project).
 */
export const acpDeleteShared = async (f: Pick<AcpSharedFile, "id" | "projectId">) => {
	if (f.projectId === null) return;
	const r = await acpSharedBatch(f.projectId, "delete", [f.id]);
	// Already deleted or gone: the same outcome.
	const why = r.skipped[0]?.reason;
	if (why === "forbidden") throw Object.assign(new Error(why), { status: 403, code: why, body: r });
};

export async function fetchSharedBlob(id: number): Promise<Blob> {
	const res = await apiFetch(`/acp/shared/${id}`);
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: unknown };
		throw new ApiCodeError(
			`HTTP ${res.status}`,
			typeof body.error === "string" ? body.error : null,
			res.status,
		);
	}
	return res.blob();
}
/** A shared file's record (the video frame's size before any download). */
export const acpSharedMeta = (id: number) => acpJson<AcpSharedFile>(`/shared/${id}/meta`);

/**
 * A shared file's content with its progress (a video: up to 95 MB). Read
 * by chunks so `onProgress(loaded, total)` can say how far it got; `total`
 * is the response's Content-Length (null without one). Aborted by `signal`.
 */
export async function fetchSharedProgress(
	id: number,
	signal: AbortSignal,
	onProgress: (loaded: number, total: number | null) => void,
): Promise<Blob> {
	const res = await apiFetch(`/acp/shared/${id}`, { signal });
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: unknown };
		throw new ApiCodeError(
			`HTTP ${res.status}`,
			typeof body.error === "string" ? body.error : null,
			res.status,
		);
	}
	const len = Number(res.headers.get("content-length"));
	const total = Number.isFinite(len) && len > 0 ? len : null;
	const type = res.headers.get("content-type") ?? "";
	if (!res.body) return res.blob();
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let loaded = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		loaded += value.byteLength;
		onProgress(loaded, total);
	}
	return new Blob(chunks as BlobPart[], { type });
}
export const acpWorks = () => acpJson<AcpWork[]>("/works");
/** A page of the project's board: the first, or the next of the open / the done tasks. */
export const acpTasks = (
	projectId: string,
	cursor: { openAfter?: number; doneBefore?: string } = {},
) => {
	const q = new URLSearchParams({ projectId });
	if (cursor.openAfter !== undefined) q.set("openAfter", String(cursor.openAfter));
	if (cursor.doneBefore !== undefined) q.set("doneBefore", cursor.doneBefore);
	return acpJson<AcpTaskPage>(`/tasks?${q}`);
};
export const acpTask = (id: number) => acpJson<AcpTaskShow>(`/tasks/${id}`);
/** GET /api/acp/tasks/:id/tree: the element's subtree, root first, at most SUBTREE_MAX rows. */
export const acpTaskTree = (id: number) => acpJson<AcpTaskTree>(`/tasks/${id}/tree`);
export interface TaskChange {
	status?: TaskStatus;
	priority?: TaskPriority;
	assignee?: string | null;
	coordinator?: string | null;
	type?: TaskType;
	resolution?: TaskResolution;
	duplicateOf?: number;
}
/** A change decided on `version`: 409 `stale` with `body.task` (the row now) and `body.lastEvent`. */
export const acpPatchTask = (id: number, change: TaskChange & { version: number }) =>
	acpJson<AcpTask>(`/tasks/${id}`, { method: "PATCH", body: JSON.stringify(change) });
/** The archived epics of a project. */
export const acpArchivedTasks = (projectId: string, before?: string | null) => {
	const q = new URLSearchParams({ projectId, archived: "1" });
	if (before) q.set("archivedBefore", before);
	return acpJson<AcpArchivedPage>(`/tasks?${q}`);
};
/** A new element (the person: `projectId` for a root; `parentId` for a child). */
export const acpCreateTask = (body: {
	title: string;
	type?: TaskType;
	parentId?: number;
	projectId?: string;
	assignee?: string;
	description?: string;
}) =>
	acpJson<AcpTask & { existing: boolean }>("/tasks", {
		method: "POST",
		body: JSON.stringify(body),
	});
/** Moves it under `parentId` (null: no parent); 409 `hierarchy` / `parent-done` / `stale`. */
export const acpMoveTask = (id: number, version: number, parentId: number | null) =>
	acpJson<{ task: AcpTask; moved: { requests: number; from: number; to: number } }>(
		`/tasks/${id}/parent`,
		{ method: "POST", body: JSON.stringify({ version, parentId }) },
	);
/** An epic done out of (or back into) the board. */
export const acpArchiveTask = (id: number, version: number, archived: boolean) =>
	acpJson<AcpTask>(`/tasks/${id}/archive`, {
		method: "POST",
		body: JSON.stringify({ version, archived }),
	});
/** A relation (or any link) added; 409 `dep-cycle`. */
export const acpLinkTask = (id: number, version: number, kind: TaskLink["kind"], ref: string) =>
	acpJson<AcpTask>(`/tasks/${id}/links`, {
		method: "POST",
		body: JSON.stringify({ version, kind, ref }),
	});
/** «Quitar relación». */
export const acpUnlinkTask = (id: number, version: number, kind: TaskLink["kind"], ref: string) =>
	acpJson<AcpTask>(`/tasks/${id}/links/remove`, {
		method: "POST",
		body: JSON.stringify({ version, kind, ref }),
	});
export interface BudgetRaise {
	id: number;
	add: number;
	scope: "goal" | "task";
}
/**
 * Adds to a limit; no version — sent twice, it adds twice. `also`: other caps
 * of the same root in the same decision, all or none (I-14); their views come
 * back in `also`.
 */
export const acpRaiseTaskBudget = (
	id: number,
	add: number,
	scope: "goal" | "task",
	also: BudgetRaise[] = [],
) =>
	acpJson<AcpTask & { also?: AcpTask[] }>(`/tasks/${id}/budget`, {
		method: "POST",
		body: JSON.stringify(also.length ? { add, scope, also } : { add, scope }),
	});
/** «Está bien así» on a root's 80 % notice (I-14): for the limit in force, idempotent. */
export const acpDismissBudgetWarning = (id: number) =>
	acpJson<AcpTask>(`/tasks/${id}/budget-warning/dismiss`, { method: "POST", body: "{}" });
/** A counter summed over the messages that reported it (`n`); absent = none did. */
export interface MetricSum {
	sum: number;
	n: number;
}
/** Times in ms; `n` = 0 ⇒ both null (no data, never 0). */
export interface MetricSpread {
	n: number;
	p50: number | null;
	max: number | null;
}
export interface MetricTokens {
	input?: MetricSum;
	output?: MetricSum;
	cacheRead?: MetricSum;
	cacheWrite?: MetricSum;
}
/** GET /api/acp/metrics (#148): per agent, the messages that FINISHED in the window. */
export interface AcpMetrics {
	window: "24h" | "7d" | "30d";
	from: string;
	to: string;
	truncated: boolean;
	agents: Array<{
		agent: string;
		finished: number;
		failed: number;
		uncertain: number;
		waitMs: MetricSpread;
		durationMs: MetricSpread;
		busyMs: number;
		tokens: MetricTokens & {
			reported: number;
			missing: number;
			byModel?: Array<{ model: string } & MetricTokens>;
		};
	}>;
	/** Not with 24h; every day of the window in the browser's zone; `failed` = failed + uncertain. */
	days?: Array<{ date: string; finished: number; failed: number }>;
}
export const acpMetrics = (window: "24h" | "7d" | "30d", projectId: string | null) => {
	const q = new URLSearchParams({ window, tz: String(-new Date().getTimezoneOffset()) });
	if (projectId) q.set("project", projectId);
	return acpJson<AcpMetrics>(`/metrics?${q.toString()}`);
};
export const acpTaskSummary = (projectId: string) =>
	acpJson<AcpTaskSummary>(`/tasks/summary?project=${encodeURIComponent(projectId)}`);
/** An open goal of a live project, for Resumen (GET /tasks/goals, I-16 §5.2). */
export interface AcpGoal {
	id: number;
	projectId: string;
	title: string;
	/** Leaves of the subtree, as the board's progress. */
	total: number;
	done: number;
	budget: { used: number; limit: number; exhausted: boolean; warn: boolean };
	lastActivityAt: string;
	/** What of the subtree waits for the person, per kind (waitsModel counts the decisions). */
	waits: { questions: number; approvals: number; budgets: number; interrupted: number[] };
}
export const acpGoals = () => acpJson<{ goals: AcpGoal[]; total: number }>("/tasks/goals");
export const acpSetProject = (name: string, projectId: string | null) =>
	acpJson<AcpAgentInfo>(`/agents/${encodeURIComponent(name)}`, {
		method: "PATCH",
		body: JSON.stringify({ projectId }),
	}).then(agentIn);
// ── The agent's instructions and skills (Release 5, #938) ──────────────────
// Read from the agent's disk inside its container (backend acp/agentDisk.ts,
// acp/agentSkills.ts). A failure carries `status` and `code` (acpJson).

/** `~/.claude/CLAUDE.md` as it is on the agent's disk. */
export interface AgentInstructions {
	exists: boolean;
	content: string;
	/** null when there is no file. */
	sha256: string | null;
	size: number;
	/** Only the first MiB is in `content`. */
	truncated: boolean;
	/** false past 1 MiB or not UTF-8: shown, not edited here. */
	editable: boolean;
}
export const acpGetInstructions = (name: string) =>
	acpJson<AgentInstructions>(`/agents/${encodeURIComponent(name)}/instructions`);
/** `baseHash`: the `sha256` read (null = there was no file). 409 `stale` brings the current `sha256`. */
export const acpPutInstructions = (name: string, content: string, baseHash: string | null) =>
	acpJson<{ sha256: string; size: number }>(`/agents/${encodeURIComponent(name)}/instructions`, {
		method: "PUT",
		body: JSON.stringify({ content, baseHash }),
	});

export type SkillOrigin = "shared" | "own" | "project";
export interface AgentSkill {
	name: string;
	origin: SkillOrigin;
	/** Where an install from the UI took it from (`.st-source.json`). */
	/** `onBranch`: null = its commit could not be proved to be on a branch or tag of `repo`. */
	source?: {
		repo?: string;
		commit?: string;
		path?: string;
		include?: string;
		onBranch?: boolean | null;
	};
	description: string;
	disableModelInvocation: boolean;
	/** Its SKILL.md runs commands itself (`hooks`, `!`command``). */
	runsCommands?: boolean;
	hasScripts: boolean;
	files: Array<{ path: string; size: number }>;
	filesTruncated?: boolean;
	symlink?: boolean;
}
export interface AgentSkillShown {
	skillMd: string | null;
	skillMdTruncated: boolean;
	files: Array<{ path: string; size: number; script: boolean }>;
	filesTruncated?: boolean;
}
export interface SkillReview {
	name: string;
	files: Array<{ path: string; size: number; script: boolean; text: boolean }>;
	totalBytes: number;
	scripts: string[];
	skillMd: string;
	skillMdTruncated: boolean;
	exists: boolean;
	description: string;
	disableModelInvocation: boolean;
	runsCommands: boolean;
	/**
	 * The commit is on a branch or tag of the repo (false: only a fork may have
	 * it, the install is refused with `not-in-repo`; null: too big to tell).
	 */
	onBranch?: boolean | null;
	/** Only after an install: what was written. */
	installed?: string[];
}
export interface SkillSourceInput {
	repo: string;
	commit: string;
	path: string;
	include: "text" | "all";
	dryRun?: boolean;
}
export const acpListSkills = (name: string) =>
	acpJson<{ skills: AgentSkill[] }>(`/agents/${encodeURIComponent(name)}/skills`).then(
		(r) => r.skills ?? [],
	);
export const acpShowSkill = (name: string, skill: string, origin: SkillOrigin) =>
	acpJson<AgentSkillShown>(
		`/agents/${encodeURIComponent(name)}/skills/${encodeURIComponent(skill)}?origin=${origin}`,
	);
/** `dryRun`: the review, nothing written; else the install (201). */
export const acpInstallSkill = (name: string, source: SkillSourceInput) =>
	acpJson<SkillReview>(`/agents/${encodeURIComponent(name)}/skills`, {
		method: "POST",
		body: JSON.stringify(source),
	});
export const acpRemoveSkill = (name: string, skill: string) =>
	acpJson<unknown>(`/agents/${encodeURIComponent(name)}/skills/${encodeURIComponent(skill)}`, {
		method: "DELETE",
	}).then(() => undefined);
/** Change an agent's model: applied by its runner while idle, without restarting anything. */
export const acpSetModel = (name: string, model: string) =>
	acpJson<AcpAgentInfo>(`/agents/${encodeURIComponent(name)}`, {
		method: "PATCH",
		body: JSON.stringify({ model }),
	}).then(agentIn);
/** Change an agent's reasoning effort (null: default): applied by its runner while idle. */
export const acpSetEffort = (name: string, effort: string | null) =>
	acpJson<AcpAgentInfo>(`/agents/${encodeURIComponent(name)}`, {
		method: "PATCH",
		body: JSON.stringify({ effort }),
	}).then(agentIn);
/** How many messages it takes at once (1–4). */
export const acpSetConcurrency = (name: string, maxConcurrency: number) =>
	acpJson<AcpAgentInfo>(`/agents/${encodeURIComponent(name)}`, {
		method: "PATCH",
		body: JSON.stringify({ maxConcurrency }),
	}).then(agentIn);
/** Whether its conversations run at once, sharing the main checkout. */
export const acpSetParallel = (name: string, parallelConversations: boolean) =>
	acpJson<AcpAgentInfo>(`/agents/${encodeURIComponent(name)}`, {
		method: "PATCH",
		body: JSON.stringify({ parallelConversations }),
	}).then(agentIn);
export const acpAnswer = (
	id: number,
	body: { action: "accept" | "decline"; content?: Record<string, unknown> },
) =>
	acpJson<AcpQuestion>(`/questions/${id}/answer`, { method: "POST", body: JSON.stringify(body) });
/** `GET /api/acp/manager` (Etapa 8B, spec-8b-ajustes §9.3): the person's Manager. 404 `no-manager`. */
export interface AcpManager {
	name: string;
	/** How the person named it, and its colour (8B.1-a, its profile). */
	displayName: string;
	hue: number;
	sessionId: string;
	spaceId: string;
	/** The projects it may read. */
	projects: Array<{ projectId: string; name: string }>;
	contextEpoch: number;
	nativeMemory: boolean;
}
export const acpManager = () => acpJson<AcpManager>("/manager");
/**
 * `GET/PUT /api/acp/manager/profile` (8B.1-a, spec-8b1a §1–§2): the person's
 * only, with or without a Manager. A PUT takes any subset of the fields and
 * answers the whole profile; a refused one is a 400 whose `code` says which
 * case (`display-name-taken` adds `agent`, the one it collides with).
 */
export interface AcpManagerProfile {
	displayName: string;
	hue: number;
	style: "directo" | "cercano" | "formal";
	detail: "breve" | "normal" | "completo";
	initiative: "pregunta" | "sugiere";
	instructions: string;
	timezone: string;
	/**
	 * 8D (v62): «Puede escribirte por su cuenta», the digest rule and the quiet
	 * window. Absent from a backend before 8D (Pages publishes first).
	 */
	proactive?: boolean;
	/** When `proactive` last really changed; null = never turned on (Avisos' first state). */
	proactiveAt?: string | null;
	digestOn?: boolean;
	/** «HH:MM» in `timezone`. */
	digestTime?: string;
	/** ISO weekdays, 1 = Monday … 7 = Sunday. */
	digestDays?: number[];
	digestCover?: string;
	quietFrom?: string;
	quietTo?: string;
	/** Null while the person never saved one. */
	updatedAt: string | null;
}
export const acpManagerProfile = () => acpJson<AcpManagerProfile>("/manager/profile");
export const acpSetManagerProfile = (
	patch: Partial<Omit<AcpManagerProfile, "updatedAt" | "proactiveAt">>,
) => acpJson<AcpManagerProfile>("/manager/profile", { method: "PUT", body: JSON.stringify(patch) });
/**
 * A reminder of the person's (8D, spec-8d §12.9): `GET /manager/reminders`
 * lists the open ones and the last 30 days'; done / snooze / cancel are the
 * person's, none wakes the model. `local` is `dueAt` in the profile's zone.
 */
export interface AcpReminder {
	id: number;
	text: string;
	/** The hour asked for. */
	at: string;
	/** When it really arrives (the quiet window's end when `at` falls in it). */
	dueAt: string;
	quiet: boolean;
	/** «vie 27-12, 09:00». */
	local: string;
	timezone: string;
	state: "open" | "met" | "expired" | "cancelled";
	/** «Listo». */
	done: boolean;
	reason: string | null;
	conversationId: string | null;
	/** The person's message it was asked in. */
	messageId: number | null;
	deliveredMessageId: number | null;
	createdAt: string;
	closedAt: string | null;
}
export const acpManagerReminders = () => acpJson<AcpReminder[]>("/manager/reminders");
export const acpReminderDone = (id: number, done: boolean) =>
	acpJson<AcpReminder>(`/manager/reminders/${id}/done`, {
		method: "POST",
		body: JSON.stringify({ done }),
	});
/** `at`: «YYYY-MM-DDTHH:MM» in the profile's zone. Also the undo of a cancel. */
export const acpReminderSnooze = (id: number, at: string) =>
	acpJson<AcpReminder>(`/manager/reminders/${id}/snooze`, {
		method: "POST",
		body: JSON.stringify({ at }),
	});
export const acpReminderCancel = (id: number) =>
	acpJson<AcpReminder>(`/manager/reminders/${id}/cancel`, { method: "POST" });
/** `GET /manager/digest` (8D, §12.11): the next digest, «Resúmenes» and today's counts. */
export interface AcpDigestStatus {
	next: string | null;
	nextLocal: string | null;
	conversationId: string | null;
	today: { activations: number; activationsMax: number; tokensCapReached: boolean };
}
export const acpManagerDigest = () => acpJson<AcpDigestStatus>("/manager/digest");
/** «Correrlo ahora»: `messageId` = the «No corrió» block it was pressed on. */
export const acpRunDigest = (clientId: string, messageId?: number) =>
	acpJson<{ messageId: number; replayed: boolean }>("/manager/digest/run", {
		method: "POST",
		body: JSON.stringify(messageId ? { clientId, messageId } : { clientId }),
	});
/** Replaces the projects it may read (§9.3): 404 `project-not-found` writes nothing. */
export const acpSetManagerProjects = (projectIds: string[]) =>
	acpJson<{ projects: AcpManager["projects"] }>("/manager/projects", {
		method: "PUT",
		body: JSON.stringify({ projectIds }),
	});
/** The two resets (spec-8b-ajustes §6, §9.3). */
export interface AcpManagerReset {
	scope: "context" | "memory";
	contextEpoch: number;
	memoryFilesDeleted: number;
	knowledgeArchived: number;
}
export const acpResetManager = (scope: "context" | "memory") =>
	acpJson<AcpManagerReset>("/manager/reset", {
		method: "POST",
		body: JSON.stringify(scope === "memory" ? { scope, confirm: "reiniciar" } : { scope }),
	});
/**
 * «Borrar» one of its memories (8B.1-a, spec-8b1a §2): the file and its line
 * of the index. `keepalive` when the page is going away (§3.3): the request
 * outlives the page. 409 `busy` while it answers, as the reset.
 */
export const acpDeleteManagerMemory = (file: string, keepalive = false) =>
	acpJson<{ file: string }>(`/manager/memory/${encodeURIComponent(file)}`, {
		method: "DELETE",
		...(keepalive ? { keepalive: true } : {}),
	});
export const acpLogin = (name: string, methodId: string) =>
	acpJson<{ sessionId: string; tabId: string }>(`/agents/${encodeURIComponent(name)}/login`, {
		method: "POST",
		body: JSON.stringify({ methodId }),
	});
/** A project secret as the person sees it: a name and times, never a value (#892). */
export interface ProjectSecret {
	name: string;
	createdAt: string;
	updatedAt: string;
}
const secretsPath = (projectId: string, name?: string) =>
	`/projects/${encodeURIComponent(projectId)}/secrets${name ? `/${encodeURIComponent(name)}` : ""}`;
export const acpSecrets = (projectId: string) => acpJson<ProjectSecret[]>(secretsPath(projectId));
/** 409 `secret-exists` / `too-many-secrets`; 400 `invalid-name` / `reserved-name` / `invalid-value`. */
export const acpCreateSecret = (projectId: string, name: string, value: string) =>
	acpJson<ProjectSecret>(secretsPath(projectId), {
		method: "POST",
		body: JSON.stringify({ name, value }),
	});
/** 404 `secret-not-found` (deleted elsewhere). */
export const acpReplaceSecret = (projectId: string, name: string, value: string) =>
	acpJson<ProjectSecret>(secretsPath(projectId, name), {
		method: "PUT",
		body: JSON.stringify({ value }),
	});
export const acpDeleteSecret = (projectId: string, name: string) =>
	acpJson<unknown>(secretsPath(projectId, name), { method: "DELETE" });
export const acpRuntimes = () => acpJson<{ default: string; available: string[] }>("/runtimes");

/** `/ws/acp`: the owner's message rows and agent activity, live. */
export function openAcpSocket(): WebSocket {
	return new WebSocket(`${WS_BASE}/ws/acp`);
}
export const acpRequeue = (id: number) =>
	acpJson<AcpMessage>(`/messages/${id}/requeue`, { method: "POST" });
/** «Dar por revisada, sin reencolar»: the interrupted message leaves Pendientes; nothing is sent. */
export const acpReview = (id: number) =>
	acpJson<AcpMessage>(`/messages/${id}/review`, { method: "POST" });

/** A message a cancel or an edit did not change, with its state now. */
export interface AcpNotPending {
	error: string;
	id: number;
	to_id: string;
	state: AcpMessageState;
	cancelled_at: string | null;
}
/** What a cancel or an edit did; a 409's `body` is an AcpNotPending (with `notPending` for a group). */
export interface AcpPendingChange {
	changed: AcpMessage[];
	notPending: AcpNotPending[];
}
const changePending = async (
	id: number,
	verb: "cancel" | "edit",
	body: Record<string, unknown>,
): Promise<AcpPendingChange> => {
	const r = await acpJson<AcpMessage | AcpPendingChange>(`/messages/${id}/${verb}`, {
		method: "POST",
		body: JSON.stringify(body),
	});
	return "changed" in r ? r : { changed: [r], notPending: [] };
};
/** Cancels a message that waits; `group`: every one that waits of the same send. */
export const acpCancel = (id: number, group: boolean) =>
	changePending(id, "cancel", group ? { group } : {});
/** Changes the text of the person's message that waits (`group`: of every one of the same send). */
export const acpEdit = (id: number, body: string, group: boolean) =>
	changePending(id, "edit", { body, ...(group ? { group } : {}) });

// ── Message templates (#938 §3, #150) ───────────────────────────────────────
//
// Text the composer inserts, kept on the server per owner: global
// (`projectId` null) or of one project. Name unique per scope (409
// `name-taken`), at most 100 (409 `limit-reached`); `uses` counts insertions
// (`POST …/:id/use`, best-effort) and orders the composer's list.
// Contract: docs/ACP_AGENTS.md §4g (#993).

export interface MessageTemplate {
	id: number;
	projectId: string | null;
	/** The project's name as the server read it with the list (null: global). */
	projectName?: string | null;
	/** Its project was archived: the template stays, with its scope. */
	projectArchived?: boolean;
	name: string;
	body: string;
	uses: number;
	createdAt: string;
	updatedAt: string;
}

export interface MessageTemplateInput {
	name: string;
	body: string;
	projectId: string | null;
}

export const listMessageTemplates = async (): Promise<MessageTemplate[]> =>
	(await acpJson<{ templates: MessageTemplate[] }>("/message-templates")).templates;
export const createMessageTemplate = (t: MessageTemplateInput) =>
	acpJson<MessageTemplate>("/message-templates", { method: "POST", body: JSON.stringify(t) });
export const updateMessageTemplate = (id: number, t: MessageTemplateInput) =>
	acpJson<MessageTemplate>(`/message-templates/${id}`, {
		method: "PATCH",
		body: JSON.stringify(t),
	});
export const deleteMessageTemplate = async (id: number): Promise<void> => {
	const res = await apiFetch(`/acp/message-templates/${id}`, { method: "DELETE" });
	// 404: already gone — what was asked is true.
	if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
};
/** One insertion counted (`uses` + 1). Nothing waits on it; a failure is dropped. */
export const useMessageTemplate = (id: number): Promise<void> =>
	apiFetch(`/acp/message-templates/${id}/use`, { method: "POST" }).then(
		() => undefined,
		() => undefined,
	);
