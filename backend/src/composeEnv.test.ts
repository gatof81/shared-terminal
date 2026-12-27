/**
 * composeEnv.test.ts — every key .env.example documents reaches the backend
 * container. Compose forwards ONLY the keys listed under
 * `services.app.environment`; a key missing there is silently unset in the
 * backend (BROWSER_MAX_TOTAL=0, the browsers' off switch, did nothing under
 * compose until #1509).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

// Keys .env.example documents that deliberately do not go through the app's
// `environment:` list, each with the reason.
const NOT_FORWARDED: Record<string, string> = {
	DB_DIR: "host side only: the bind-mount source; the backend gets DB_PATH",
	DOCKER_HOST: "only through the docker-socket-proxy overlay's own environment (SECURITY.md)",
	VITE_API_URL: "frontend build variable, set in Cloudflare Pages",
};

/** `KEY=…` and `# KEY=…` lines: the keys the file documents. */
function envExampleKeys(): string[] {
	const text = readFileSync(path.join(ROOT, ".env.example"), "utf8");
	return [...text.matchAll(/^(?:# ?)?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
}

/** The keys of the app service's `environment:` list (`- KEY=…` or `- 'KEY=…'`). */
function composeAppEnvKeys(): Set<string> {
	const text = readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8");
	const block = /^ {4}environment:\n((?: {6}.*\n|\s*\n)+)/m.exec(text);
	if (!block) throw new Error("docker-compose.yml: no environment: block under the app service");
	return new Set([...block[1].matchAll(/^ {6}- '?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
}

describe("docker-compose.yml forwards .env.example", () => {
	it("every documented key is in the app's environment, or an explicit exception", () => {
		const forwarded = composeAppEnvKeys();
		const missing = envExampleKeys().filter((k) => !forwarded.has(k) && !(k in NOT_FORWARDED));
		expect(missing).toEqual([]);
	});

	it("each exception is still documented and still not forwarded", () => {
		const documented = new Set(envExampleKeys());
		const forwarded = composeAppEnvKeys();
		for (const k of Object.keys(NOT_FORWARDED)) {
			expect(documented.has(k), `${k} is no longer in .env.example`).toBe(true);
			expect(forwarded.has(k), `${k} is now forwarded: drop it from NOT_FORWARDED`).toBe(false);
		}
	});
});
