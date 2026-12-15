/**
 * acp/runnerFiles.test.ts — the runner package reaches the backend image
 * (#519): .dockerignore is an allowlist, and a file of the package it does
 * not name is missing in production, where the install of every runner fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RUNNER_FILES } from "./runnerFiles.js";

const ROOT = path.resolve(__dirname, "../../..");
const allowed = readFileSync(path.join(ROOT, ".dockerignore"), "utf8")
	.split("\n")
	.map((l) => l.trim())
	.filter((l) => l.startsWith("!"));

describe("the runner package and the image's context", () => {
	it("every file of RUNNER_FILES has its line in .dockerignore", () => {
		for (const f of RUNNER_FILES) expect(allowed, f).toContain(`!acp-runtime/${f}`);
	});

	it("every local module runner.mjs imports is a file of the package", () => {
		const src = readFileSync(path.join(ROOT, "acp-runtime", "runner.mjs"), "utf8");
		const local = [...src.matchAll(/^import .* from "\.\/([^"]+)";$/gm)].map((m) => m[1]);
		expect(local.length).toBeGreaterThan(0);
		for (const f of local) expect(RUNNER_FILES as readonly string[], f).toContain(f);
		// …and each one moves the restart mark (selfMtime), not only runner.mjs.
		for (const f of local) expect(src, f).toContain(`new URL("./${f}", import.meta.url)`);
	});
});
