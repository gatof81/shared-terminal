/**
 * claimPauseCli.ts — the deploy kit's side of the claim pause (#513,
 * acp/claimPause.ts). Runs inside the backend container:
 *
 *   docker exec <app> node dist/claimPauseCli.js pause    orders (or renews) it: 30 min
 *   docker exec <app> node dist/claimPauseCli.js resume   lifts it
 *   docker exec <app> node dist/claimPauseCli.js status   says whether one holds
 *
 * Each prints one line `CLAIM_PAUSE=on until=<ISO> by=<who>` or
 * `CLAIM_PAUSE=off`; exit 0, or 2 on a usage error. No network, no database,
 * no cookie: it writes or reads the file the running backend reads on each
 * claim.
 */

import { claimPause, pauseClaims, resumeClaims } from "./acp/claimPause.js";

const line = () => {
	const p = claimPause();
	return p ? `CLAIM_PAUSE=on until=${p.until} by=${p.by}` : "CLAIM_PAUSE=off";
};

const [verb, ...rest] = process.argv.slice(2);
if (rest.length || !["pause", "resume", "status"].includes(verb ?? "")) {
	console.error("uso: claimPauseCli.js pause|resume|status");
	process.exit(2);
}
if (verb === "pause") pauseClaims("kit");
if (verb === "resume") resumeClaims();
console.log(line());
