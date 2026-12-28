/**
 * rateLimit.testutil.ts — every limiter of RateLimitConfig at 1000 per minute,
 * for the route tests that exercise something else; a test that is about one
 * limit passes it in `over`.
 */
import type { RateLimitConfig } from "./rateLimit.js";

const RELAXED = { ipMax: 1000, ipWindowMs: 60_000 };

export function relaxedRateLimits(over: Partial<RateLimitConfig> = {}): RateLimitConfig {
	return {
		login: { ...RELAXED, usernameMax: 1000, usernameWindowMs: 60_000, accountMax: 1000 },
		register: RELAXED,
		invitesCreate: RELAXED,
		invitesList: RELAXED,
		invitesRevoke: RELAXED,
		fileUpload: RELAXED,
		logout: RELAXED,
		authStatus: RELAXED,
		adminStats: RELAXED,
		adminAction: RELAXED,
		exec: RELAXED,
		fileBrowse: RELAXED,
		fileRaw: RELAXED,
		git: RELAXED,
		fileWrite: RELAXED,
		project: RELAXED,
		...over,
	};
}
