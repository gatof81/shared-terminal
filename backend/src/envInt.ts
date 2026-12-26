/**
 * envInt.ts — integer settings read from the environment at boot.
 *
 * `Number(env.X ?? def)` turns a typo into NaN, and every comparison against
 * NaN is false: `depth > NaN` never refuses, so ACP_MAX_DEPTH=6x silently
 * removed the loop guard (#1482). A defined but invalid value therefore stops
 * the backend at boot instead of falling back to the default: a cap the owner
 * set and mistyped must not become no cap, nor the default they meant to change.
 *
 * Unset or empty means the default: compose passes `${X:-}` through as "".
 */

const INT_RE = /^-?\d+$/;

export function intFromEnv(env: NodeJS.ProcessEnv, name: string, dflt: number, min = 1): number {
	const raw = env[name]?.trim();
	if (raw === undefined || raw === "") return dflt;
	const n = INT_RE.test(raw) ? Number(raw) : Number.NaN;
	if (!Number.isSafeInteger(n) || n < min) throw new Error(`${name} must be an integer ≥ ${min}`);
	return n;
}
