// Lab only (#1857): what the A1 runner (a1-runtime.mjs) changes in a Manager's
// session, and nothing else of managerOptions (lab-runtime-diseno.md §5):
// - tools without Bash, and the A1 hook (a1-hook.mjs) in place of the real one;
// - the st server (st-mcp.mjs) in `mcpServers` of session/new AND session/resume.
// A developer's session is left as it is.
import { fileURLToPath } from "node:url";

export const A1_HOOK = fileURLToPath(new URL("./a1-hook.mjs", import.meta.url));
export const ST_SERVER = fileURLToPath(new URL("./st-mcp.mjs", import.meta.url));

/** managerOptions of acp-runtime/manager.mjs, built with hook: A1_HOOK, minus Bash. */
export const a1Options = (options) => ({ ...options, tools: options.tools.filter((t) => t !== "Bash") });

/**
 * The ACP `mcpServers` of a session: the st server for a Manager, none otherwise.
 * Its env is named here, not inherited: the session's credential and profile
 * (sessionEnv of openSession: ST_TOKEN, ST_PROFILE, ST_TZ) and the runner's
 * ST_URL and ST_AGENT — what bin/st reads, and only that.
 */
export function labServers(profile, sessionEnv, env = process.env) {
	if (profile !== "manager") return [];
	const vars = { ST_URL: env.ST_URL, ST_AGENT: env.ST_AGENT, ST_TOKEN: sessionEnv.ST_TOKEN, ST_PROFILE: sessionEnv.ST_PROFILE, ST_TZ: sessionEnv.ST_TZ };
	return [
		{
			name: "st",
			command: process.execPath,
			args: [ST_SERVER],
			env: Object.entries(vars)
				.filter(([, v]) => typeof v === "string")
				.map(([name, value]) => ({ name, value })),
		},
	];
}
