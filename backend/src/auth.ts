/**
 * auth.ts — JWT authentication + user management (database-backed).
 */

import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { v4 as uuidv4 } from "uuid";
import { dbQuery } from "./db.js";
// CJS-safe namespace import (#201e). The dependency cycle is:
//   auth.ts → groups.ts → sessionManager.ts → auth.ts (isUserAdmin).
// All three imports are accessed at call time, never at module
// top-level evaluation, so CommonJS's deferred property-access shape
// resolves cleanly once every module has finished loading. Same
// rationale as sessionManager.ts's circular-dep block.
import * as groups from "./groups.js";
import { logger } from "./logger.js";
import type { JwtPayload } from "./types.js";

// Dev fallback. Production deployments must supply JWT_SECRET — validateJwtSecret()
// below refuses to start the server if this literal is still in use.
const INSECURE_DEFAULT_JWT_SECRET = "change-me-in-production";
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "7d";
const BCRYPT_ROUNDS = 10;

// Populated by validateJwtSecret() at startup, then read by signing and
// verification helpers. Captured once so env mutations after startup
// cannot silently change the key used to sign/verify tokens.
let capturedJwtSecret: string | null = null;

function jwtSecret(): string {
	if (capturedJwtSecret === null) {
		throw new Error(
			"jwtSecret() called before validateJwtSecret(). " +
				"validateJwtSecret() must run at server startup before any JWT sign/verify.",
		);
	}
	return capturedJwtSecret;
}

// Call at server startup. In production (NODE_ENV === "production") throws if
// JWT_SECRET is missing or still the insecure default, so a misconfigured
// deploy (e.g. .env missing) exits loudly instead of booting with a
// publicly-known signing key. In other environments, logs a warning when the
// default is in use so the footgun stays visible during dev. On success,
// captures the secret into module state so jwtSecret() returns a value
// frozen at validation time rather than re-reading process.env.
export function validateJwtSecret(): void {
	const raw = process.env.JWT_SECRET;
	const missing = !raw;
	const usingPlaceholder = raw === INSECURE_DEFAULT_JWT_SECRET;
	if (process.env.NODE_ENV === "production" && (missing || usingPlaceholder)) {
		throw new Error(
			"JWT_SECRET must be set to a non-default value in production. " +
				"Refusing to start with the insecure placeholder — anyone would be able to forge JWTs.",
		);
	}
	if (missing) {
		logger.warn(
			"[auth] JWT_SECRET is not set — using the insecure default. " +
				"Set JWT_SECRET in your .env before any non-local use.",
		);
	} else if (usingPlaceholder) {
		logger.warn(
			"[auth] JWT_SECRET is set to the insecure placeholder value. " +
				"Replace it in your .env before any non-local use.",
		);
	}
	// `||` not `??`: an empty-string env var must fall back to the default,
	// matching the `missing = !raw` branch above. `??` would capture "".
	capturedJwtSecret = raw || INSECURE_DEFAULT_JWT_SECRET;
}

// Test-only: reset the captured secret so each test starts from the
// "validateJwtSecret has not run yet" state. Must not be called from
// production code paths.
export function __resetJwtSecretForTests(): void {
	capturedJwtSecret = null;
}

export interface AuthedRequest extends Request {
	userId: string;
	username: string;
}

// ── User management ─────────────────────────────────────────────────────────

// Thrown when register is attempted without an invite code (and an account
// already exists), or with a code that's invalid / already redeemed.
export class InviteRequiredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InviteRequiredError";
	}
}

export class UsernameTakenError extends Error {
	constructor() {
		super("Username already taken");
		this.name = "UsernameTakenError";
	}
}

export interface RegisterResult {
	userId: string;
	token: string;
	/** Bootstrap user gets is_admin=1; everyone else defaults to 0 (#50). */
	isAdmin: boolean;
	/** Always false for a fresh registration (#201e): new accounts can't
	 *  yet be in any group, so they can't lead one either. Surfaced for
	 *  parity with the LoginResult shape so the api.ts client uses the
	 *  same `data.isLead` field on both auth paths. */
	isLead: boolean;
}

export async function registerUser(
	username: string,
	password: string,
	inviteCode: string | undefined,
): Promise<RegisterResult> {
	const userId = uuidv4();

	// Bootstrap: first account ever doesn't need an invite. Skip
	// hasAnyUsers() when an invite code was supplied — they couldn't be
	// the bootstrap anyway (no codes exist yet) and the round-trip is
	// pure database chatter on the steady-state hot path.
	if (!inviteCode) {
		const isBootstrap = !(await hasAnyUsers());
		if (!isBootstrap) {
			throw new InviteRequiredError("Invite code required");
		}
		// INSERT … WHERE NOT EXISTS closes the bootstrap TOCTOU: hasAnyUsers
		// and INSERT are separate database calls, so two simultaneous
		// first-ever registers could both observe zero users; only one
		// gets `meta.changes === 1`. Hashing before this INSERT (the
		// only path where we hash unconditionally — every other path
		// validates an invite first) is required by the conditional shape.
		const bootstrapHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
		// Bootstrap user gets is_admin=1 inline (#50). The conditional
		// INSERT shape stays — only the loser race-arm doesn't reach
		// here.
		const insert = await dbQuery(
			"INSERT INTO users (id, username, password_hash, is_admin) " +
				"SELECT ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM users)",
			[userId, username, bootstrapHash],
		);
		if (insert.meta.changes === 1) {
			return { userId, token: signToken(userId, username, 0), isAdmin: true, isLead: false };
		}
		// Race loser: a concurrent bootstrap got there first and we have
		// no invite to fall back on. Match the steady-state response so
		// the user can retry once they've been given a code.
		throw new InviteRequiredError("Invite code required");
	}
	// Atomic claim: WHERE used_at IS NULL serialises concurrent
	// redemptions; the race loser sees changes === 0. The claim runs
	// BEFORE any username check so an unauthenticated caller without
	// a valid invite always sees 403 — never a 409 they could use to
	// probe for existing usernames. The expires_at filter rejects
	// stale codes via the same shape.
	//
	// Codes are stored hashed at rest (#49), so hash the plaintext
	// before the lookup. Same hash gets logged on release-failure (see
	// catch arm below).
	const inviteHash = createHash("sha256").update(inviteCode).digest("hex");
	const claim = await dbQuery(
		"UPDATE invite_codes SET used_by = ?, used_at = datetime('now') " +
			"WHERE code_hash = ? AND used_at IS NULL " +
			"AND (expires_at IS NULL OR expires_at > datetime('now'))",
		[userId, inviteHash],
	);
	if (claim.meta.changes !== 1) {
		throw new InviteRequiredError("Invite code is invalid, expired, or already used");
	}

	// Hash only after the invite is confirmed valid: the libuv threadpool
	// is bounded (default 4), so un-gated hashes would let an unauth'd
	// caller spam bogus codes to starve every other async op in the process.
	const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

	try {
		await dbQuery("INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)", [
			userId,
			username,
			passwordHash,
		]);
	} catch (err) {
		// Best-effort release. We scope by `used_by = userId` so we can't
		// accidentally un-claim a code that some other concurrent register
		// has since legitimately consumed.
		try {
			await dbQuery(
				"UPDATE invite_codes SET used_by = NULL, used_at = NULL " +
					"WHERE code_hash = ? AND used_by = ?",
				[inviteHash, userId],
			);
		} catch (releaseErr) {
			// Release UPDATE failed — the invite is now permanently
			// consumed without producing an account. Log the SHA-256
			// (never plaintext, even though plaintext is already gone
			// from the database post-#49) so an operator with log access never
			// holds a usable secret. Recovery (orphan is exactly one
			// row, code_hash is a column post-#49):
			//
			//   SELECT * FROM invite_codes WHERE code_hash = '<hash>';
			//   DELETE FROM invite_codes
			//     WHERE code_hash = '<hash>' AND used_by = '<userId>';
			logger.error(
				`[auth] CRITICAL: invite release failed — code hash ${inviteHash} claimed by user ${userId} is permanently consumed without an account. ` +
					`Insert error: ${(err as Error).message}. Release error: ${(releaseErr as Error).message}`,
			);
		}
		// SQLite UNIQUE-constraint → username taken. Sniffing the message
		// avoids a typed-error layer around the database client.
		if (/UNIQUE constraint failed: users\.username/i.test((err as Error).message)) {
			throw new UsernameTakenError();
		}
		throw err;
	}

	// Steady-state register: invite-redeeming users default to non-admin
	// (the column default in db.ts). Promotion happens manually post-bootstrap.
	// `isLead` is always false here — a brand-new user has just been
	// inserted into `users`; no one's added them to a group yet, so by
	// definition they can't lead one.
	return { userId, token: signToken(userId, username, 0), isAdmin: false, isLead: false };
}

// ── Invites ────────────────────────────────────────────────────────────────

// Caps *outstanding* (unused) invites per minting account — bounds
// blast radius from a stolen JWT. Used / expired codes don't count.
// Post-#50 invite minting is admin-only, so in typical single-admin
// deploys the cap effectively applies to one account; the SQL
// (`WHERE created_by = ?`) keeps the per-account framing in case of
// multi-admin deployments.
const MAX_UNUSED_INVITES_PER_USER = 20;

// 30-day default for unredeemed-invite TTL, overridable via env.
// 1-minute floor: any lower TTL lets an authenticated user burst-cycle
// the quota indefinitely (20 codes drain from the count in seconds → mint
// another 20, repeat). The floor caps steady-state at 20/min/user.
const INVITE_EXPIRY_MIN_DAYS = 1 / 1440; // 1 minute
const INVITE_EXPIRY_DAYS = ((): number => {
	const raw = process.env.INVITE_EXPIRY_DAYS;
	// Blank ("" / whitespace) → unset. Without this, Number("") === 0
	// would slip past the finite/negative check and land at the 1-minute
	// floor; a blanked secret-manager value would silently set near-zero TTL.
	if (raw === undefined || raw.trim() === "") return 30;
	const n = Number(raw);
	if (!Number.isFinite(n) || n < 0) return 30;
	return Math.max(n, INVITE_EXPIRY_MIN_DAYS);
})();

export class InviteQuotaExceededError extends Error {
	constructor() {
		super(
			`You already have ${MAX_UNUSED_INVITES_PER_USER} active invite codes — revoke some, or wait for them to be used or expire, before minting more`,
		);
		this.name = "InviteQuotaExceededError";
	}
}

// Wire shape intentionally omits created_by (always the authenticated caller,
// so redundant) and used_by (exposes another user's internal UUID for no UI
// benefit — the frontend derives used/unused from `usedAt !== null`).
//
// `code_hash` is the public id used for revoke; `code_prefix` is the first
// 4 hex chars of the original plaintext, kept for UI recognition (#49). The
// plaintext itself only appears in the `MintedInvite` shape returned from
// `createInvite()` and is never persisted server-side.
export interface Invite {
	codeHash: string;
	codePrefix: string;
	createdAt: string;
	usedAt: string | null;
	expiresAt: string | null;
}

export interface MintedInvite extends Invite {
	/** Plaintext, returned to the minter once at creation. Never stored. */
	code: string;
}

const INVITE_PREFIX_LEN = 4;

export async function createInvite(creatorUserId: string): Promise<MintedInvite> {
	// 16 hex chars = 64 bits of entropy. Hashed at rest (#49); the
	// 4-char prefix kept in clear leaks 16 bits but lets the minter
	// recognise their own codes in the list (48 bits of secret remain).
	const code = randomBytes(8).toString("hex");
	const codeHash = createHash("sha256").update(code).digest("hex");
	const codePrefix = code.slice(0, INVITE_PREFIX_LEN);
	// Compute timestamps client-side so we can return them without a
	// follow-up SELECT (which could orphan a valid row on read failure).
	const now = new Date();
	const createdAt = formatDbDatetime(now);
	const expiresAt = formatDbDatetime(new Date(now.getTime() + INVITE_EXPIRY_DAYS * 86400_000));
	// Atomic count + insert: two concurrent POST /invites can't both see
	// count < MAX and both insert. Expired codes are excluded from the
	// count — cap is on *concurrently redeemable* invites; an expired
	// row is as harmless as a used one and an attacker could otherwise
	// wait out the expiry instead of revoking.
	const insert = await dbQuery(
		"INSERT INTO invite_codes (code_hash, code_prefix, created_by, created_at, expires_at) " +
			"SELECT ?, ?, ?, ?, ? WHERE (" +
			"SELECT COUNT(*) FROM invite_codes " +
			"WHERE created_by = ? AND used_at IS NULL " +
			"AND (expires_at IS NULL OR expires_at > datetime('now'))" +
			") < ?",
		[
			codeHash,
			codePrefix,
			creatorUserId,
			createdAt,
			expiresAt,
			creatorUserId,
			MAX_UNUSED_INVITES_PER_USER,
		],
	);
	if (insert.meta.changes !== 1) {
		throw new InviteQuotaExceededError();
	}
	return { code, codeHash, codePrefix, createdAt, usedAt: null, expiresAt };
}

// 5× the active-quota of 20: enough room for a long tail of expired/used
// history. UI doesn't paginate; renderInvites in main.ts surfaces a
// "older invites not shown" footer when the list arrives at this cap
// (#54, landed in PR #142) so the truncation isn't silent.
const INVITE_LIST_LIMIT = 100;

// Admin-scoped (#50): all GET /invites, POST /invites, DELETE /invites/:hash
// routes are gated by `requireAdmin`, so list and revoke see/affect every
// row in the table — not just the admin's own. The `created_by` column
// still records who minted what (for audit + the per-user mint quota in
// createInvite), but it's no longer a filter on read or delete. Without
// this scope, codes minted before #50 by then-non-admin accounts would
// be invisible to admins and unrevocable until expiry.
export async function listInvites(): Promise<Invite[]> {
	const result = await dbQuery<InviteRow>(
		"SELECT code_hash, code_prefix, created_at, used_at, expires_at FROM invite_codes " +
			"ORDER BY created_at DESC LIMIT ?",
		[INVITE_LIST_LIMIT],
	);
	return result.results.map(rowToInvite);
}

// Revoke an unused invite by its hash. Returns true if a row was removed,
// false if the invite was missing or already used. Admin-scoped (no
// created_by filter) — see listInvites.
export async function revokeInvite(codeHash: string): Promise<boolean> {
	const result = await dbQuery("DELETE FROM invite_codes WHERE code_hash = ? AND used_at IS NULL", [
		codeHash,
	]);
	return result.meta.changes === 1;
}

interface InviteRow {
	code_hash: string;
	code_prefix: string;
	created_at: string;
	used_at: string | null;
	expires_at: string | null;
}

function rowToInvite(row: InviteRow): Invite {
	return {
		codeHash: row.code_hash,
		codePrefix: row.code_prefix,
		createdAt: row.created_at,
		usedAt: row.used_at,
		expiresAt: row.expires_at,
	};
}

// "YYYY-MM-DD HH:MM:SS" UTC, matching SQLite's datetime('now') format so direct
// SQL comparisons (`expires_at > datetime('now')`) work without timezone
// surprises.
function formatDbDatetime(d: Date): string {
	return d.toISOString().replace("T", " ").slice(0, 19);
}

// Thrown on wrong-username-or-password, and only that. Infra failures (database
// timeouts, bcrypt crashes, …) propagate as regular Errors so the route
// handler can 500 them instead of counting them toward the lockout budget.
export class InvalidCredentialsError extends Error {
	constructor() {
		super("Invalid credentials");
		this.name = "InvalidCredentialsError";
	}
}

// Timing-parity dummy hash for the unknown-username path: bcrypt.compare
// against a real-shape bcrypt string runs the full work-factor computation
// before returning false, matching the CPU cost of the real-user branch
// so an attacker can't distinguish "unknown username" from "wrong
// password" by timing.
//
// Previously this was a synthetic hardcoded string ("$2a$10$" + 53 "x"):
// library-valid base64, correct shape, meant to exercise bcrypt's full
// 2^10 work because the parser couldn't short-circuit on it. That worked,
// but the guarantee was structural — it depended on bcryptjs NEVER adding
// a fast-fail path for inputs that happen to look synthetic. There's no
// test we can write to pin "the library didn't short-circuit" other than
// wall-clock timing (fragile), so a future bcryptjs release could
// regress the timing protection silently.
//
// Replaced with a real hash derived at module load by bcrypt.hash itself,
// on a fixed throwaway password. Key properties:
//
//   1. Structurally indistinguishable from a real user's hash — produced
//      by the same library we'll compare against. If the library ever
//      changes the output format or the work cost, this hash follows.
//      No test needed; the invariant is "bcrypt.compare(x, bcrypt.hash(
//      anything, rounds)) takes full bcrypt time", which is the library's
//      contract, not ours.
//   2. Computed once at module import, cached as a Promise. Node is
//      CommonJS here (tsconfig module=commonjs), so we can't top-level
//      await — the first login (specifically the first login against an
//      unknown user) would otherwise block on the computation. index.ts
//      pre-awaits `ensureAuthReady()` before server.listen so that first
//      login doesn't leak cold-start latency as a timing side channel.
//   3. The password ("__dummy__") can be anything — bcrypt.compare will
//      never match the supplied login password against it in practice,
//      because hashes salt-in the generated salt, not the password.
const DUMMY_PASSWORD_HASH_PROMISE: Promise<string> = bcrypt.hash("__dummy__", BCRYPT_ROUNDS);

// Awaited from index.ts before server.listen so the first unknown-user
// login doesn't pay ~2^BCRYPT_ROUNDS-ms of cold-start latency — which
// would itself be a timing leak vs first known-user login ("known user"
// short-circuits to row.password_hash without ever touching this
// promise). After this resolves, the `await` inside loginUser is a free
// microtask tick.
//
// Safe to call more than once; it returns the same settled promise on
// every call.
export async function ensureAuthReady(): Promise<void> {
	await DUMMY_PASSWORD_HASH_PROMISE;
}

export interface LoginResult {
	userId: string;
	token: string;
	/** Pulled from the same row as the password hash — no extra database call. */
	isAdmin: boolean;
	/** True iff `users.id` is the lead of at least one group (#201e).
	 *  One extra database call per login (parallel with the password
	 *  compare's microtask cost is negligible). Saves the frontend a
	 *  follow-up `/auth/status` round-trip after login to gate the
	 *  "My groups" button. */
	isLead: boolean;
}

export async function loginUser(username: string, password: string): Promise<LoginResult> {
	const result = await dbQuery<{
		id: string;
		password_hash: string;
		is_admin: number;
		token_version: number;
	}>("SELECT id, password_hash, is_admin, token_version FROM users WHERE username = ?", [username]);

	const row = result.results[0];
	// Always run a bcrypt compare, even if the user doesn't exist, so an
	// attacker can't distinguish "unknown username" from "wrong password"
	// by timing. The `??` short-circuits on the known-user path, so
	// known-user logins don't pay the awaited-promise cost (negligible
	// post-init anyway, but cleaner to avoid the microtask on the hot
	// path). See DUMMY_PASSWORD_HASH_PROMISE above for the rationale.
	const hashToCompare = row?.password_hash ?? (await DUMMY_PASSWORD_HASH_PROMISE);
	const ok = await bcrypt.compare(password, hashToCompare);
	if (!row || !ok) {
		throw new InvalidCredentialsError();
	}

	const token = signToken(row.id, username, row.token_version);
	// `isLead` is fetched after the credentials check rather than
	// folded into the row SELECT above — it's a separate table and
	// the JOIN would burn an index hit on every failed-credentials
	// path too. Catch the error so a transient database failure on the
	// lead lookup doesn't fail the whole login (the frontend can
	// re-fetch via /auth/status if needed).
	const isLead = await groups.isUserLead(row.id).catch(() => false);
	return { userId: row.id, token, isAdmin: row.is_admin === 1, isLead };
}

function signToken(userId: string, username: string, tokenVersion: number): string {
	const payload: JwtPayload = { sub: userId, username, tv: tokenVersion };
	// Cast narrows to the library's own option-field type instead of `any`
	// to handle the env-string vs `ms`-template-literal mismatch.
	const options: jwt.SignOptions = { expiresIn: JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"] };
	return jwt.sign(payload, jwtSecret(), options);
}

// ── Cookie auth (#18) ──────────────────────────────────────────────────────

export const AUTH_COOKIE_NAME = "st_token";

// SameSite/Secure pair driven by NODE_ENV. Cross-site delivery (frontend
// on `*.pages.dev`, backend on a tunnel with a custom domain — different
// eTLD+1) requires `SameSite=None`, which the spec forces to come with
// `Secure`. Dev (http://localhost) keeps `Strict` because same-site is
// guaranteed there and `Secure` would refuse to set on plain HTTP.
//
// CSRF guarantees with `SameSite=None`:
//   - Every non-safe HTTP method goes through `requireAllowedOrigin`: a
//     browser request whose `Origin` is not in CORS_ORIGINS is answered 403
//     before any route runs. CORS alone does not stop it — CORS only decides
//     whether the page may READ the answer, and a form POST or a body-less
//     `fetch` is a "simple" request that is sent without a preflight.
//   - WebSocket upgrades go through `isAllowedWsOrigin` (CSWSH) which
//     enforces the same allowlist independently of SameSite.
const isProduction = (): boolean => process.env.NODE_ENV === "production";
const cookieSameSite = (): "strict" | "none" => (isProduction() ? "none" : "strict");

// #190 PR 190c — optional shared cookie domain so the JWT cookie set
// at the API hostname (e.g. `api.terminal.example.com`) traverses to
// the port dispatcher's per-session subdomains
// (`p<port>-<sid>.tunnel.example.com`). RFC 6265 §5.3: a cookie
// without `Domain` is HOST-ONLY (the exact origin that issued it),
// so without this attribute the dispatcher's `extractAuthToken` reads
// `null` for every browser request and private-port auth structurally
// fails in any deployment where API and dispatcher live on different
// hostnames. Set this to a parent domain shared by both — e.g.
// `.terminal.example.com`.
//
// Unset → omit the Domain attribute (host-only). Local dev and
// single-hostname deployments don't need it. Validation rules mirror
// `validatePortProxyBaseDomain`: non-empty, dot-separated labels,
// optional leading dot allowed (legacy form some operators paste).
// PR #223 round 6 SHOULD-FIX.
// Exported for the boot-time warning in `index.ts` — without it the
// `index.ts` guard can only catch the unset / empty case, leaving a
// non-empty-but-malformed `COOKIE_DOMAIN` (operator typo like
// `tunnel-.example.com`) silently host-only with no log evidence.
// Returns the normalized domain on success or `null` on validation
// failure; callers that just need "is it set?" (the cookie helpers
// below) can ?? `undefined`. PR #223 round 7 SHOULD-FIX.
export function resolveCookieDomain(raw: string | undefined): string | null {
	const trimmed = raw?.trim().toLowerCase();
	if (!trimmed) return null;
	// Strip the legacy leading dot (RFC 2109 form). Modern browsers
	// treat `.example.com` and `example.com` as the same host-pattern
	// match, but Express's cookie lib emits whatever string we hand
	// it and some intermediaries fail to normalise. Keep the wire
	// shape clean.
	const v = trimmed.startsWith(".") ? trimmed.slice(1) : trimmed;
	if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v)) {
		return null;
	}
	return v;
}

const cookieDomain = (): string | undefined =>
	resolveCookieDomain(process.env.COOKIE_DOMAIN) ?? undefined;

/**
 * Set the JWT as an httpOnly cookie. `maxAge` is derived from the JWT's
 * own `exp` claim so the cookie expires exactly when the token does —
 * no "cookie says logged in but every request comes back 401" window
 * if JWT_EXPIRES_IN is changed.
 */
export function setAuthCookie(res: Response, token: string): void {
	// jwt.decode does NOT verify the signature — safe only because every
	// caller hands us a token freshly produced by signToken(). If a future
	// caller passes an externally-supplied token here, switch to
	// jwt.verify (or compute maxAge from JWT_EXPIRES_IN directly), since
	// an attacker could otherwise lift the cookie's lifetime to anything.
	const decoded = jwt.decode(token) as { exp?: number } | null;
	const expSec = decoded?.exp;
	const maxAge = expSec ? Math.max(0, expSec * 1000 - Date.now()) : 0;
	const domain = cookieDomain();
	res.cookie(AUTH_COOKIE_NAME, token, {
		httpOnly: true,
		secure: isProduction(),
		sameSite: cookieSameSite(),
		path: "/",
		maxAge,
		...(domain ? { domain } : {}),
	});
}

export function clearAuthCookie(res: Response): void {
	// Clearing has to mirror the same cookie attributes (path, sameSite,
	// secure, domain) the browser used to scope the cookie, otherwise it
	// picks a different stored cookie and the live one survives.
	const domain = cookieDomain();
	res.clearCookie(AUTH_COOKIE_NAME, {
		httpOnly: true,
		secure: isProduction(),
		sameSite: cookieSameSite(),
		path: "/",
		...(domain ? { domain } : {}),
	});
}

/**
 * Verify a raw JWT string. Returns the payload, or null on any JWT-level
 * failure (missing token, expired, bad signature, malformed). Configuration
 * panics from `jwtSecret()` are *not* swallowed: a deploy that forgot to
 * call `validateJwtSecret()` would otherwise present as "every user is
 * silently rejected" with no log trail. Re-throwing surfaces the misconfig
 * loudly via the global error handler.
 */
export function verifyJwt(token: string | undefined): JwtPayload | null {
	if (!token) return null;
	try {
		return jwt.verify(token, jwtSecret()) as JwtPayload;
	} catch (err) {
		// jwtSecret() throws a fixed-prefix message when called before
		// validateJwtSecret(). Anything else is a JWT-level failure
		// (TokenExpiredError, JsonWebTokenError, etc.) — treat as null.
		if ((err as Error).message?.startsWith("jwtSecret() called before")) {
			throw err;
		}
		return null;
	}
}

/**
 * Pick the JWT out of a `Cookie` request header, returning the raw token or
 * null if the cookie isn't present. Tolerates the various encodings real
 * clients send: missing header, multiple cookies, leading/trailing whitespace,
 * URL-encoded values. Used by both the WS upgrade path and (via cookie-parser
 * in production) the REST middleware for a defence-in-depth fallback when the
 * middleware is somehow bypassed.
 */
export function extractTokenFromCookieHeader(
	cookieHeader: string | string[] | undefined,
): string | null {
	if (!cookieHeader) return null;
	const raw = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader;
	for (const part of raw.split(";")) {
		const eq = part.indexOf("=");
		if (eq <= 0) continue;
		const name = part.slice(0, eq).trim();
		if (name !== AUTH_COOKIE_NAME) continue;
		const value = part.slice(eq + 1).trim();
		if (!value) return null;
		// Cookie values may be URL-encoded. decodeURIComponent throws on a
		// malformed sequence — treat as missing rather than 500.
		try {
			return decodeURIComponent(value);
		} catch {
			return value;
		}
	}
	return null;
}

// ── Cutting every session (E9·S1) ───────────────────────────────────────────

// `users.token_version` by user, read on the first token seen for a user and
// kept for the life of the process. Why a cache: every REST request, every
// WebSocket and every private-port request goes through this check, and
// before it the check cost no database call; a lookup per request would add a
// worker round-trip to the 5 s session poll and to every file/terminal call.
// Why it is correct: the backend is one process, and the only writer of the
// column is `revokeAllSessions` below, which updates the entry after its
// UPDATE commits.
const tokenVersions = new Map<string, number>();

async function currentTokenVersion(userId: string): Promise<number | null> {
	const cached = tokenVersions.get(userId);
	if (cached !== undefined) return cached;
	const r = await dbQuery<{ token_version: number }>(
		"SELECT token_version FROM users WHERE id = ?",
		[userId],
	);
	const v = r.results[0]?.token_version;
	// No row (a deleted account): refused, and not cached.
	if (v === undefined) return null;
	// A cut that committed while this SELECT was in flight already stored the
	// newer value; never overwrite it with what this read saw.
	if (!tokenVersions.has(userId)) tokenVersions.set(userId, v);
	return tokenVersions.get(userId) ?? v;
}

/**
 * `verifyJwt` plus the token-version check: the one verifier for the person's
 * cookie (REST, WebSocket, port dispatcher, `/auth/status`). A token without
 * `tv` (signed before the column existed) is refused: one more sign-in.
 */
export async function verifySession(token: string | undefined): Promise<JwtPayload | null> {
	const payload = verifyJwt(token);
	if (!payload || typeof payload.tv !== "number") return null;
	const current = await currentTokenVersion(payload.sub);
	return current === payload.tv ? payload : null;
}

// Open WebSockets (terminal, bootstrap, `/ws/acp`, proxied private ports) by
// user: the cookie is checked only at the upgrade, so a cut has to close them
// itself or they outlive it.
const userSockets = new Map<string, Set<() => void>>();

/** Register an open socket of `userId`; returns its unregister. */
export function trackUserSocket(userId: string, close: () => void): () => void {
	let set = userSockets.get(userId);
	if (!set) {
		set = new Set();
		userSockets.set(userId, set);
	}
	set.add(close);
	return () => {
		set.delete(close);
		if (set.size === 0 && userSockets.get(userId) === set) userSockets.delete(userId);
	};
}

/**
 * Cut every signed-in session of `userId`: bump `token_version` (every cookie
 * issued so far stops verifying) and close the user's open WebSockets. The
 * cache is updated only after the UPDATE commits, so a failed write leaves the
 * sessions as they were and the caller sees the error.
 */
export async function revokeAllSessions(userId: string): Promise<void> {
	const r = await dbQuery<{ token_version: number }>(
		"UPDATE users SET token_version = token_version + 1 WHERE id = ? RETURNING token_version",
		[userId],
	);
	const v = r.results[0]?.token_version;
	if (v === undefined) throw new Error("user not found");
	tokenVersions.set(userId, v);
	const set = userSockets.get(userId);
	userSockets.delete(userId);
	for (const close of set ?? []) close();
}

/** Test seam: forget the cached versions (a test that rewrites `users`). */
export function __resetTokenVersionsForTests(): void {
	tokenVersions.clear();
	userSockets.clear();
}

// ── Express middleware ──────────────────────────────────────────────────────

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
	// `cookie-parser` is wired in index.ts and populates req.cookies. The
	// header-fallback below only runs if the middleware is somehow absent
	// (e.g. a future test bypassing express). It's not load-bearing —
	// strictly defence-in-depth.
	const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
	const token = cookies?.[AUTH_COOKIE_NAME] ?? extractTokenFromCookieHeader(req.headers.cookie);
	let payload: JwtPayload | null;
	try {
		payload = await verifySession(token);
	} catch (err) {
		// Express 4 does not route an async middleware's rejection anywhere.
		logger.error(`[auth] session check failed: ${(err as Error).message}`);
		res.status(500).json({ error: "Internal server error" });
		return;
	}
	if (!payload) {
		res.status(401).json({ error: "Missing or invalid auth cookie" });
		return;
	}
	(req as AuthedRequest).userId = payload.sub;
	(req as AuthedRequest).username = payload.username;
	next();
}

/**
 * Boolean predicate: is `userId` an admin? Fresh database lookup on every
 * call — same rationale as the inline `SELECT` that used to live in
 * `requireAdmin` (don't trust a JWT-embedded claim so admin grant /
 * revoke takes effect without logout). Throws on database failure rather
 * than silently returning false: an admin-gated path should NOT
 * fall back to a non-admin view because the lookup transiently
 * failed; the caller turns the throw into a 500.
 *
 * Extracted from `requireAdmin` (#201b) so the same predicate is
 * reachable from non-middleware contexts — specifically the WS
 * observe-mode auth path (`SessionManager.assertCanObserve`).
 * Keep both consumers calling this single function so admin
 * semantics stay in one place.
 */
export async function isUserAdmin(userId: string): Promise<boolean> {
	const result = await dbQuery<{ is_admin: number }>("SELECT is_admin FROM users WHERE id = ?", [
		userId,
	]);
	return result.results[0]?.is_admin === 1;
}

/**
 * Gate a route on the caller having `is_admin = 1` in `users`. MUST chain
 * after `requireAuth` — reads `req.userId` from the AuthedRequest the
 * preceding middleware populated. Delegates to `isUserAdmin` so the
 * database lookup + "don't trust JWT-embedded claim" rationale stays in one
 * place; #201b extracted the helper.
 *
 * #50: gates GET, POST, and DELETE on /invites — list, mint, and
 * revoke are a single coherent admin surface. Earlier rounds of #146
 * gated only POST/DELETE and let GET fall through on auth, but that
 * left pre-#50 codes minted by non-admins invisible (and so
 * unrevocable) to the admin tier this PR exists to centralise on.
 */
export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
	const userId = (req as AuthedRequest).userId;
	if (!userId) {
		// Belt-and-braces: if a future caller forgets to chain after
		// requireAuth, fail loud rather than silently allow.
		res.status(401).json({ error: "Authentication required" });
		return;
	}
	try {
		if (!(await isUserAdmin(userId))) {
			res.status(403).json({ error: "Admin privileges required" });
			return;
		}
		next();
	} catch (err) {
		logger.error(`[auth] requireAdmin lookup failed: ${(err as Error).message}`);
		res.status(500).json({ error: "Internal server error" });
	}
}

// ── WebSocket auth ──────────────────────────────────────────────────────────

/**
 * Verify the JWT carried by an incoming WS upgrade. Reads from the request's
 * `Cookie` header — browsers send cookies on the WS handshake to the cookie's
 * domain regardless of the page's origin (CSWSH protection lives separately
 * via the `Origin` allowlist).
 *
 * Log the specific JWT error name+message on failure: WS-auth misses are
 * uncommon and almost always signal something specific (expired token,
 * wrong-secret deploy, malformed cookie). Dropping the detail to a generic
 * "verification failed" makes 2-AM triage harder than it needs to be. The
 * REST `requireAuth` path stays quiet because it's exposed to unauthenticated
 * probing and the same logging there would be a flood.
 */
export async function verifyWsToken(
	cookieHeader: string | string[] | undefined,
): Promise<JwtPayload | null> {
	const token = extractTokenFromCookieHeader(cookieHeader);
	if (!token) {
		logger.error("[verifyWsToken] no auth cookie on upgrade request");
		return null;
	}
	let payload: JwtPayload;
	try {
		payload = jwt.verify(token, jwtSecret()) as JwtPayload;
	} catch (err) {
		logger.error(
			`[verifyWsToken] jwt verify failed: ${(err as Error).name}: ${(err as Error).message}`,
		);
		return null;
	}
	if (typeof payload.tv !== "number" || (await currentTokenVersion(payload.sub)) !== payload.tv) {
		logger.error("[verifyWsToken] token version is not current (sessions cut)");
		return null;
	}
	return payload;
}

/**
 * Split-and-trim the raw `CORS_ORIGINS` env value into the shape used
 * by the HTTP CORS middleware AND `isAllowedWsOrigin` below. Whitespace
 * around entries is trimmed (so `"https://a, https://b"` — the obvious
 * human-readable format — works), and empty entries are dropped (so
 * `"a,,b,"` becomes `["a", "b"]` rather than `["a", "", "b", ""]`,
 * which would otherwise let an origin-header value of `""` match
 * literally).
 *
 * Semantics per input:
 *   - `undefined` (unset) → `["*"]` — matches the pre-existing default
 *     and keeps local dev working without configuration.
 *   - `""` or whitespace-only → `[]` — explicit opt-in deny-all for the
 *     HTTP layer. An operator who blanks `CORS_ORIGINS=` in a secrets
 *     manager gets "no cross-origin HTTP", not "wildcard allow".
 *     Restores the pre-#64 behaviour that a round-2 reviewer flagged
 *     had been silently widened to `["*"]`. See issue #65.
 *   - `"a, b"` etc. → `["a", "b"]` — trimmed, empties dropped.
 *
 * Kept pure + exported so the split/trim is testable without standing
 * up the HTTP server.
 */
export function parseCorsOrigins(raw: string | undefined): string[] {
	if (raw === undefined) return ["*"];
	return raw
		.split(",")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

/**
 * Decide whether a WebSocket upgrade with the given Origin header should
 * be accepted. The caller (index.ts' `upgrade` handler) uses the result
 * to 403 out BEFORE the handshake completes, so a rejected origin never
 * reaches verifyWsToken / handleWsConnection and never shows up in the
 * `wss.clients` set either.
 *
 * Threat model: Cross-Site WebSocket Hijacking (CSWSH). A page a
 * logged-in user visits opens `new WebSocket("wss://…")` against our
 * server. Browsers do NOT apply Same-Origin Policy to WebSockets —
 * there's no preflight, no `Access-Control-*` enforcement. The only
 * origin-based defence the browser gives us is that it DOES always send
 * the `Origin` header on WS handshakes, and an attacker page cannot
 * forge it. So: server-side Origin allowlist is the whole defence.
 *
 * Policy:
 *
 * 1. No Origin header (undefined or empty string): allow.
 *    Browsers ALWAYS send Origin on WS. Absence means a non-browser
 *    client (curl, a native app, a server-to-server caller). That's
 *    outside the CSWSH threat model — a server-side attacker with a
 *    valid JWT already bypasses any origin check by just not setting
 *    Origin, and doesn't need to "hijack" anything. Blocking empty
 *    Origin would break legitimate CLI tooling without closing the
 *    CSWSH gap.
 *
 * 2. Origin in `allowedOrigins`: allow.
 *    An entry can be exact (`https://app.example.com`) or a glob with
 *    `*` matching exactly one DNS label (`https://*.example.com`
 *    matches `https://api.example.com` but NOT `https://a.b.example.com`
 *    or `attacker.example.com.evil.com`). Substring/suffix matching is
 *    tempting but enables `attackerour-domain.com` and similar
 *    bypasses; the regex anchors plus the no-dot constraint inside the
 *    `*` segment close those attacks. Useful for Cloudflare Pages
 *    preview URLs (`<commit>.<project>.pages.dev`) without listing
 *    every preview by hand.
 *
 * 3. allowedOrigins contains "*":
 *    - In production: DENY, and the caller logs a loud warning once at
 *      startup. The HTTP CORS layer treats "*" as "anyone can hit
 *      public endpoints without credentials" — mostly harmless because
 *      browsers refuse to send credentials to `*` (post-#18 the CORS
 *      middleware here also gates `Access-Control-Allow-Credentials` on
 *      an allowlist match — exact or single-label glob, see
 *      `originMatches`). WS has no such browser-side guard: the
 *      browser DOES send cookies (including `st_token`) on a WS upgrade
 *      to any origin when SameSite permits it, and SameSite=None is the
 *      production setting for the cross-site Pages → Tunnel deploy.
 *      "*" for WS in production therefore means "any page on the web
 *      can CSWSH our authenticated users".
 *    - Outside production: allow. Local dev frequently runs on
 *      multiple/ephemeral ports, and the CSWSH prerequisite (attacker
 *      site in the victim's browser) is ~never the local-dev threat
 *      model. A dev should not have to configure CORS_ORIGINS just to
 *      get `localhost` working.
 *
 * 4. Everything else: deny.
 *
 * Returns boolean; the caller decides the wire response (403 + socket
 * destroy). Kept pure so auth.test.ts can pin all four branches without
 * touching http.
 */
export function isAllowedWsOrigin(
	origin: string | undefined,
	allowedOrigins: readonly string[],
	nodeEnv: string | undefined,
): boolean {
	// Branch 1: not a browser, not a CSWSH vector.
	if (!origin) return true;

	// Branch 2: explicitly whitelisted (exact origin or single-label glob).
	if (originMatches(origin, allowedOrigins)) return true;

	// Branch 3: "*" wildcard.
	if (allowedOrigins.includes("*")) {
		return nodeEnv !== "production";
	}

	// Branch 4.
	return false;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a state-changing HTTP request with this `Origin` may run. Same
 * policy as `isAllowedWsOrigin` (no Origin = not a browser: `st`, the
 * runner, curl, the ops kit; listed origins; `*` only outside production),
 * plus: the opaque `Origin: null` (sandboxed iframe, `data:` page, some
 * cross-site redirects) is always refused — it can never be our frontend,
 * and outside production `*` would otherwise let it through.
 */
export function isAllowedWriteOrigin(
	origin: string | undefined,
	allowedOrigins: readonly string[],
	nodeEnv: string | undefined,
): boolean {
	if (origin === "null") return false;
	return isAllowedWsOrigin(origin, allowedOrigins, nodeEnv);
}

/**
 * CSRF guard for every cookie-authenticated write (see the SameSite note
 * next to AUTH_COOKIE_NAME). Mounted in index.ts after the port dispatcher
 * (proxied container apps have their own Origin gate) and before every
 * route. Safe methods pass untouched: they must not change state.
 */
export function requireAllowedOrigin(
	allowedOrigins: readonly string[],
	nodeEnv: string | undefined,
): (req: Request, res: Response, next: NextFunction) => void {
	return (req, res, next) => {
		if (
			SAFE_METHODS.has(req.method) ||
			isAllowedWriteOrigin(req.headers.origin, allowedOrigins, nodeEnv)
		) {
			next();
			return;
		}
		res.status(403).json({ error: "bad-origin", code: "bad-origin" });
	};
}

/**
 * Match a request origin against an allowlist where each entry is either
 * an exact origin or a glob with `*` standing for exactly one DNS label
 * (no dots inside the `*`). Useful for Cloudflare Pages preview URLs
 * like `<commit>.<project>.pages.dev` where every push lands on a fresh
 * subdomain — listing the wildcard pattern once subsumes them all.
 *
 * Bare `"*"` entries are skipped here on purpose: that token has
 * different semantics in each caller (CORS middleware downgrades to
 * no-credentials wildcard; isAllowedWsOrigin denies in production for
 * CSWSH protection). Letting it match-everything inside this helper
 * would silently bypass both policies.
 *
 * Anchored regex (`^…$`) plus a no-dot character class (`[^.]+`) inside
 * each `*` keeps the classic `attackerour-domain.com` and
 * `our-domain.com.evil.com` bypasses out — the match is exact-shape,
 * not substring or suffix.
 */
export function originMatches(origin: string, allowedOrigins: readonly string[]): boolean {
	for (const entry of allowedOrigins) {
		if (entry === "*") continue;
		if (entry.includes("*")) {
			// Escape regex metacharacters EXCEPT `*` (we want it to stay
			// literal so the next replace can convert it to `[^.]+`).
			const escaped = entry.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
			const re = new RegExp(`^${escaped.replace(/\*/g, "[^.]+")}$`);
			if (re.test(origin)) return true;
		} else if (entry === origin) {
			return true;
		}
	}
	return false;
}

/**
 * Called once at startup. Warns loudly if `CORS_ORIGINS` contains "*"
 * in production — see isAllowedWsOrigin's branch 3 comment for why
 * this is a refused-by-default condition on the WS path.
 *
 * Pulled out of the upgrade handler so the warning fires exactly once
 * (on boot) rather than per-rejected-request, which would be noisy and
 * drown out genuine attack-surface signals.
 *
 * `out` is injectable for the test — defaults to the module-level pino
 * logger; tests pass a `{ warn: vi.fn() }` and assert on it. The
 * parameter name avoids shadowing the imported `logger`.
 */
export function warnIfWildcardCorsInProduction(
	allowedOrigins: readonly string[],
	nodeEnv: string | undefined,
	out: { warn: (msg: string) => void } = logger,
): void {
	if (nodeEnv !== "production") return;
	if (!allowedOrigins.includes("*")) return;
	out.warn(
		"[server] CORS_ORIGINS contains '*' in production. " +
			"Cookie auth (#18) requires an exact-origin match to send " +
			"Access-Control-Allow-Credentials, so authenticated REST calls " +
			"from cross-origin browsers will silently 401 — the cookie is " +
			"dropped by the browser. The WebSocket upgrade handler also " +
			"refuses wildcard origins (CSWSH protection). Set CORS_ORIGINS " +
			"to an explicit origin list to re-enable both.",
	);
}

export async function hasAnyUsers(): Promise<boolean> {
	const result = await dbQuery<{ count: number }>("SELECT COUNT(*) as count FROM users");
	return result.results[0].count > 0;
}
