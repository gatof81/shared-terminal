/**
 * acp/claimPause.ts — the claim pause for a deploy (#513, spec v2 §7.3).
 *
 * While it holds, `AcpAgents.claim` takes nothing, for every agent of every
 * project: what runs ends as usual, what waits stays `pending`, untouched
 * (nothing is cancelled). It ends when it is lifted or when it expires —
 * always CLAIM_PAUSE_MS after it was (re)ordered, a fixed cap: a deploy cut
 * short never leaves the agents stopped.
 *
 * The order is ONE small file in the backend container's own /tmp, never in a
 * volume, never the database: the deploy kit gives it with the fixed
 * `docker exec <app> node dist/claimPauseCli.js pause|resume|status` it already
 * uses for `release-data` (no network, no cookie), and a separate process
 * cannot reach this one's memory. The backend deletes it when it starts
 * (`clearClaimPauseAtBoot`, index.ts): a new backend starts without it, as if
 * it lived in memory. An older backend never reads it, so a kit that orders a
 * pause from one is harmless.
 *
 * Read on each claim (a stat and ≤ 200 bytes): a pause ordered takes effect on
 * the very next claim; a lift reaches a claim that waits within its wait
 * (≤ CLAIM_WAIT_MS) — the admin route also wakes them.
 */

import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** How long a pause holds from its order: the deploy kit's window, fixed. */
export const CLAIM_PAUSE_MS = 30 * 60_000;

export interface ClaimPause {
	/** ISO: when it was ordered (the last order, if repeated). */
	since: string;
	/** ISO: when it ends by itself. */
	until: string;
	/** Who ordered it: `kit` (the CLI) or the admin's user id. */
	by: string;
}

// A fixed path, never os.tmpdir(): the backend and the kit's `docker exec`
// must name the same file whatever TMPDIR each one has. The variable is for tests.
export const CLAIM_PAUSE_FILE = "/tmp/st-claim-pause.json";
export const claimPauseFile = () => process.env.ST_CLAIM_PAUSE_FILE || CLAIM_PAUSE_FILE;

/** The pause in force now, or null (none, expired, or a file that does not parse: no pause). */
export function claimPause(now = Date.now()): ClaimPause | null {
	let p: Partial<ClaimPause>;
	try {
		p = JSON.parse(readFileSync(claimPauseFile(), "utf8"));
	} catch {
		return null;
	}
	const until = Date.parse(String(p?.until));
	const since = Date.parse(String(p?.since));
	// A file whose window is longer than the cap is not one this code wrote.
	if (!(until > now) || !(since <= now) || until - since > CLAIM_PAUSE_MS) return null;
	return { since: String(p.since), until: String(p.until), by: String(p.by ?? "?").slice(0, 64) };
}

/** Orders (or renews) the pause: CLAIM_PAUSE_MS from now. Whole or not at all (tmp + rename). */
export function pauseClaims(by: string, now = Date.now()): ClaimPause {
	const p: ClaimPause = {
		since: new Date(now).toISOString(),
		until: new Date(now + CLAIM_PAUSE_MS).toISOString(),
		by: by.slice(0, 64),
	};
	const file = claimPauseFile();
	writeFileSync(`${file}.tmp`, JSON.stringify(p), { mode: 0o600 });
	renameSync(`${file}.tmp`, file);
	return p;
}

/** Lifts it; true when one was in force. */
export function resumeClaims(now = Date.now()): boolean {
	const was = claimPause(now) !== null;
	rmSync(claimPauseFile(), { force: true });
	return was;
}

/** A backend starts without a pause (spec v2 §7.3): whatever an earlier one left is gone. */
export function clearClaimPauseAtBoot(): ClaimPause | null {
	// What it ends: a start after a deploy's pause is continuity's E4 (#521).
	const was = claimPause();
	rmSync(claimPauseFile(), { force: true });
	return was;
}
