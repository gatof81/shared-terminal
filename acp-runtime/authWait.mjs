// How long a runner waits, without new credentials, before restarting its
// adapter to check the login again (#854). Apart from runner.mjs so a test can
// run it (the runner is a process with side effects on import).
//
// Each check is a real prompt: the CLI writes the user's turn into the
// session's transcript before it answers «not logged in», and the restarted
// adapter resumes that same session. At a fixed minute, five hours without a
// login left ~300 copies of one message in the turn the agent got once it was
// back (#9160: 532). Growing waits keep that to ~10. A login that changes the
// credentials file (Conectar cuenta, `claude` /login) still restarts at once:
// the runner watches it during the wait.

export const AUTH_RETRY_MS = 60_000;
export const AUTH_RETRY_MAX_MS = 60 * 60_000;
export const AUTH_NOTE = "agent not authenticated: log in with `claude` in this session's terminal";

/**
 * The times the message's log (its ndjson text) says it went back for want of
 * a login. The log is the message's own and survives the runner's restart —
 * which is how each check ends — so the count does too.
 */
export function authReleases(log) {
	let n = 0;
	for (const line of log.split("\n")) {
		if (!line) continue;
		try {
			if (JSON.parse(line).released === AUTH_NOTE) n++;
		} catch {}
	}
	return n;
}

/** The wait after the n-th of them: 1, 2, 4 … minutes, at most 60. */
export function authRetryMs(releases) {
	const n = Math.max(1, Math.min(releases, 32));
	return Math.min(AUTH_RETRY_MS * 2 ** (n - 1), AUTH_RETRY_MAX_MS);
}
