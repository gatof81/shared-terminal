/**
 * routes/auth.ts — public auth surface (#311): /auth/status, /auth/register,
 * /auth/login, /auth/logout; and the account's start screen,
 * PUT /auth/home-screen (signed in, Etapa 8B). Split out of routes.ts verbatim; the handler
 * bodies reference the rate limiters / username limiter by the same local
 * names the old closure used, re-bound from `ctx` below.
 */

import type { Request, Response, Router } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import {
	type AuthedRequest,
	clearAuthCookie,
	extractTokenFromCookieHeader,
	hasAnyUsers,
	InvalidCredentialsError,
	InviteRequiredError,
	loginUser,
	registerUser,
	requireAuth,
	revokeAllSessions,
	setAuthCookie,
	UsernameTakenError,
	verifySession,
} from "../auth.js";
import { dbQuery } from "../db.js";
import * as groups from "../groups.js";
import { logger } from "../logger.js";
import { DEFAULT_LOGIN_ACCOUNT_MAX } from "../rateLimit.js";
import { EFFECTIVE_CPU_NANO_MAX, EFFECTIVE_MEM_BYTES_MAX } from "../sessionConfig.js";
import type { RouteContext } from "./shared.js";

export function registerAuthRoutes(router: Router, ctx: RouteContext): void {
	const { usernameLimiter, accountLimiter, rateLimitConfig } = ctx;
	const { loginIp, registerIp, logoutIp, authStatusIp } = ctx.limiters;
	// Cap username length at the request boundary so huge strings can't
	// land in the limiter map or the database.
	const USERNAME_MAX_LEN = 64;

	// Public-by-design (the frontend uses it to decide between login and
	// app on first load, since the auth cookie is httpOnly), but it runs
	// hasAnyUsers() on every call plus a users SELECT for the admin
	// lookup if a cookie is present. Without authStatusIp, an attacker
	// IP could spam this to load the database. Sized permissively at
	// 60/min so legit UI cadence (one call on page load, occasional
	// re-checks) never trips it. See #148.
	router.get("/auth/status", authStatusIp, async (req: Request, res: Response) => {
		// `authenticated` lets the frontend decide between "show login" and
		// "show app" on first load, since the cookie is httpOnly and JS
		// can't observe it directly. Verification failures land as
		// `authenticated: false`, never as a 4xx — this endpoint is
		// public-by-design.
		//
		// `isAdmin` is fetched fresh from the database (#50) rather than from a
		// JWT-embedded claim so admin grant/revoke takes effect without
		// requiring users to log out and back in. `isLead` (#201e)
		// follows the same shape — fetched fresh so an admin
		// adding/removing the user as a group lead lands without a
		// re-login. Both fall back to false on lookup failure or
		// unauthenticated callers — UI should treat the booleans as
		// "show admin/lead features" only when explicitly true.
		// A lookup failure reads as signed out, like a bad token: this
		// endpoint never 4xx/5xx-es on the cookie.
		const token = extractTokenFromCookieHeader(req.headers.cookie) ?? undefined;
		const payload = await verifySession(token).catch(() => null);
		const authenticated = payload !== null;
		// Run all three lookups in parallel — they have no data
		// dependency, and this is a hot path. Admin + lead lookups catch
		// their own errors (surface as false); a failed hasAnyUsers
		// (null) is a 503: guessing would show "create the first
		// account" or the login while the database fails. It is caught here
		// because Express 4 does not route an async handler's
		// rejection to the error handler.
		const [adminLookup, leadLookup, anyUsers] = await Promise.all([
			payload
				? dbQuery<{ is_admin: number; home_screen: string }>(
						"SELECT is_admin, home_screen FROM users WHERE id = ?",
						[payload.sub],
					).catch(() => null)
				: Promise.resolve(null),
			payload ? groups.isUserLead(payload.sub).catch(() => false) : Promise.resolve(false),
			hasAnyUsers().catch((err: unknown) => {
				logger.error(`[auth] status failed: ${(err as Error).message}`);
				return null;
			}),
		]);
		if (anyUsers === null) {
			res.status(503).json({ error: "Service temporarily unavailable" });
			return;
		}
		const isAdmin = adminLookup?.results[0]?.is_admin === 1;
		// Etapa 8B (ajustes §9.1): where the app opens, stored per account (not
		// localStorage, ux-manager §11.2). A failed lookup is the default.
		const homeScreen = adminLookup?.results[0]?.home_screen === "manager" ? "manager" : "overview";
		const isLead = leadLookup === true;
		// #200: surface the effective per-session resource caps so the
		// frontend's create-session form can advertise the operator-
		// lowered max instead of the hardcoded ceiling. Without
		// this, a user on a deployment with MAX_SESSION_CPU=4 still
		// sees "8 cores" in the hint and an input that accepts 6,
		// then gets a 400 from the backend with a message that names
		// an env var they have no power to read. Computed from the
		// module-load values in sessionConfig.ts so the wire shape
		// matches the form's units (cores + MiB) one-to-one.
		const resourceCaps = {
			cpuMaxCores: EFFECTIVE_CPU_NANO_MAX / 1_000_000_000,
			memMaxMiB: EFFECTIVE_MEM_BYTES_MAX / (1024 * 1024),
		};
		res.json({
			needsSetup: !anyUsers,
			authenticated,
			isAdmin,
			isLead,
			resourceCaps,
			...(authenticated ? { homeScreen } : {}),
			// No frontend reads it any more; it stays constant because the host's
			// deploy kit compares it with host.conf FEATURE_ON (01-preflight
			// against the old backend, 05-verify against the new one).
			features: { projectChat: true, acpAgents: true },
		});
	});

	// PUT /auth/home-screen {homeScreen: "overview" | "manager"} (ajustes §9.1).
	// "manager" needs the account's Manager, checked in the same statement: no
	// row written = no Manager (409), never a start screen that cannot open.
	router.put(
		"/auth/home-screen",
		authStatusIp,
		requireAuth,
		async (req: Request, res: Response) => {
			const want = (req.body as { homeScreen?: unknown } | undefined)?.homeScreen;
			if (want !== "overview" && want !== "manager")
				return void res.status(400).json({ error: "bad-home-screen" });
			try {
				const r = await dbQuery<{ home_screen: string }>(
					`UPDATE users SET home_screen = ?1 WHERE id = ?2
				 AND (?1 = 'overview' OR EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = ?2 AND a.profile = 'manager'))
				 RETURNING home_screen`,
					[want, (req as AuthedRequest).userId],
				);
				if (!r.results[0]) return void res.status(409).json({ error: "no-manager" });
				res.json({ homeScreen: r.results[0].home_screen });
			} catch (err) {
				logger.error(`[auth] home-screen failed: ${(err as Error).message}`);
				res.status(500).json({ error: "Internal error" });
			}
		},
	);

	router.post("/auth/register", registerIp, async (req: Request, res: Response) => {
		const { username, password, inviteCode } = req.body as {
			username?: string;
			password?: string;
			inviteCode?: string;
		};
		// `typeof` too: a non-string username would make `.trim()` throw outside
		// any try, i.e. reject the handler (Express 4 leaves it unhandled).
		if (
			typeof username !== "string" ||
			typeof password !== "string" ||
			!username ||
			password.length < 6
		) {
			res.status(400).json({ error: "username and password (min 6 chars) required" });
			return;
		}
		// Trim and reject whitespace-only (#307): a blank-looking username
		// would otherwise be stored verbatim and render blank in the sidebar.
		// Mirrors the trim-then-check convention used for session / group /
		// template names. The trimmed value is what gets persisted.
		const trimmedUsername = username.trim();
		if (!trimmedUsername) {
			res.status(400).json({ error: "username and password (min 6 chars) required" });
			return;
		}
		if (trimmedUsername.length > USERNAME_MAX_LEN) {
			res.status(400).json({ error: `username must be at most ${USERNAME_MAX_LEN} characters` });
			return;
		}
		// The frontend always sends a string or omits the field, but a hand-
		// crafted POST with `inviteCode: 123` would crash `.trim()` and
		// surface as a 500. Guard at the boundary so callers get a clear 400.
		if (inviteCode !== undefined && typeof inviteCode !== "string") {
			res.status(400).json({ error: "inviteCode must be a string" });
			return;
		}
		// Cap length too — invite codes mint at 16 hex chars, so anything
		// larger is a client bug or a probe. Without this, a megabyte-long
		// string would still hit the database as a parameter.
		if (inviteCode !== undefined && inviteCode.length > 64) {
			res.status(400).json({ error: "inviteCode must be at most 64 characters" });
			return;
		}
		// Distinguish "field absent" from "field present but whitespace-only".
		// Without this, `inviteCode = "   "` would trim to "" and `|| undefined`
		// would coerce it to absent, surfacing as "Invite code required" instead
		// of "invalid". Whitespace-only is an explicit attempt — treat it as
		// an invalid code so the user sees the right error.
		let trimmedInviteCode: string | undefined;
		if (inviteCode === undefined) {
			trimmedInviteCode = undefined;
		} else if (inviteCode.trim() === "") {
			res.status(403).json({ error: "Invite code is invalid, expired, or already used" });
			return;
		} else {
			trimmedInviteCode = inviteCode.trim();
		}
		try {
			const result = await registerUser(trimmedUsername, password, trimmedInviteCode);
			// JWT goes out as an httpOnly cookie (#18); the response body
			// keeps the userId for clients that want to address the new
			// account, but never the raw token.
			setAuthCookie(res, result.token);
			res.status(201).json({
				userId: result.userId,
				isAdmin: result.isAdmin,
				isLead: result.isLead,
			});
		} catch (err) {
			if (err instanceof InviteRequiredError) {
				// 403 — caller authenticated nothing yet, but the action is
				// forbidden without a valid invite. Distinct from 409 so the
				// frontend can render the invite-code field instead of a
				// username-taken message.
				res.status(403).json({ error: err.message });
				return;
			}
			if (err instanceof UsernameTakenError) {
				res.status(409).json({ error: err.message });
				return;
			}
			logger.error(`[auth] register failed unexpectedly: ${(err as Error).message}`);
			res.status(500).json({ error: "Internal server error" });
		}
	});

	router.post("/auth/login", loginIp, async (req: Request, res: Response) => {
		const { username, password } = req.body as { username?: string; password?: string };
		// `typeof` for the same reason as in register.
		if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
			res.status(400).json({ error: "username and password required" });
			return;
		}
		// Trim to match the stored (trimmed) username from register (#307),
		// and reject whitespace-only. Used consistently below so the
		// per-username limiter buckets the same identity register stored.
		const trimmedUsername = username.trim();
		if (!trimmedUsername) {
			res.status(400).json({ error: "username and password required" });
			return;
		}
		if (trimmedUsername.length > USERNAME_MAX_LEN) {
			res.status(400).json({ error: `username must be at most ${USERNAME_MAX_LEN} characters` });
			return;
		}

		// Per-username gates run before bcrypt. `scope` distinguishes an
		// account lockout from the IP-layer 429 above. Emits the same
		// draft-7 RateLimit-* headers as express-rate-limit does on the
		// IP 429 so clients parsing them see a consistent shape.
		//
		// Two buckets: `username|IP` with the tight budget, and the username
		// alone with a much higher ceiling, so one client's failures use up
		// only its own pair while guesses spread over many IPs still stop.
		// `req.ip` follows TRUST_PROXY, and ipKeyGenerator groups an IPv6
		// address by its /56 like the IP limiter above, so rotating addresses
		// inside one allocation doesn't buy a fresh pair.
		//
		// beginAttempt reserves an in-flight slot atomically — important
		// now that loginUser uses async bcrypt.compare (no longer blocks
		// the event loop). Without the reservation, a burst of N requests
		// against the same username could all pass check() and all start
		// bcrypt before any recordFailure lands, breaking the bound.
		const clientKey = `${trimmedUsername}|${ipKeyGenerator(req.ip ?? "")}`;
		let check = usernameLimiter.beginAttempt(clientKey);
		let limit = rateLimitConfig.login.usernameMax;
		if (check.allowed) {
			check = accountLimiter.beginAttempt(trimmedUsername);
			limit = rateLimitConfig.login.accountMax ?? DEFAULT_LOGIN_ACCOUNT_MAX;
			if (!check.allowed) usernameLimiter.endAttempt(clientKey);
		}
		if (!check.allowed) {
			const windowSeconds = Math.ceil(rateLimitConfig.login.usernameWindowMs / 1000);
			res.setHeader("Retry-After", String(check.retryAfterSeconds));
			res.setHeader("RateLimit-Policy", `${limit};w=${windowSeconds}`);
			res.setHeader("RateLimit", `limit=${limit}, remaining=0, reset=${check.retryAfterSeconds}`);
			res.status(429).json({
				error: "Too many failed login attempts for this account, try again later",
				scope: "username",
			});
			return;
		}

		let result: { userId: string; token: string; isAdmin: boolean; isLead: boolean };
		try {
			try {
				result = await loginUser(trimmedUsername, password);
			} catch (err) {
				if (err instanceof InvalidCredentialsError) {
					// Only bad creds count — infra errors must not lock real users out.
					usernameLimiter.recordFailure(clientKey);
					accountLimiter.recordFailure(trimmedUsername);
					res.status(401).json({ error: err.message });
					return;
				}
				// Username omitted from the log to avoid an enumeration vector.
				logger.error(`[auth] login failed unexpectedly: ${(err as Error).message}`);
				res.status(500).json({ error: "Internal server error" });
				return;
			}
			usernameLimiter.reset(clientKey);
			accountLimiter.reset(trimmedUsername);
			setAuthCookie(res, result.token);
			res.json({
				userId: result.userId,
				isAdmin: result.isAdmin,
				isLead: result.isLead,
			});
		} finally {
			// Always release the in-flight slot — success, invalid creds,
			// or infra error alike. `reset()` above wipes the failure
			// counter but not this slot; pairing it with endAttempt keeps
			// the invariant that every beginAttempt has exactly one
			// endAttempt.
			usernameLimiter.endAttempt(clientKey);
			accountLimiter.endAttempt(trimmedUsername);
		}
	});

	// Logout is intentionally NOT auth-gated: the action is "discard the
	// cookie", which is harmless to the server even on a missing/invalid
	// session — and gating it would mean that an already-expired token
	// couldn't even be cleaned up locally.
	//
	// In production the auth cookie is SameSite=None (required for the
	// cross-site Pages → Tunnel deployment), so a cross-site form POST
	// to this endpoint *can* reach the server. The consequence is user
	// inconvenience only — no data is exposed, no session can be hijacked
	// by clearing the victim's cookie. State-changing routes that DO
	// matter for CSRF (POST/DELETE/PATCH with JSON bodies) are
	// preflight-gated by the CORS middleware in index.ts.
	router.post("/auth/logout", logoutIp, (_req: Request, res: Response) => {
		clearAuthCookie(res);
		res.status(204).send();
	});

	// «Cerrar todas las sesiones»: every cookie issued so far stops working,
	// this one included, and the account's open WebSockets close. Auth-gated
	// (unlike logout): it changes the account. A cross-site form POST is
	// stopped by `requireAllowedOrigin`, mounted before every route.
	router.post("/auth/logout-all", logoutIp, requireAuth, async (req: Request, res: Response) => {
		try {
			await revokeAllSessions((req as AuthedRequest).userId);
		} catch (err) {
			logger.error(`[auth] logout-all failed: ${(err as Error).message}`);
			res.status(500).json({ error: "Internal server error" });
			return;
		}
		clearAuthCookie(res);
		res.status(204).send();
	});
}
