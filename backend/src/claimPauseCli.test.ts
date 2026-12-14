/**
 * claimPauseCli.test.ts — the deploy kit's command (#513), run for real: what it
 * prints and that the backend's reader (acp/claimPause.ts) sees its order.
 */

import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { claimPause } from "./acp/claimPause.js";

const file = path.join(mkdtempSync(path.join(tmpdir(), "pause-cli-")), "p.json");
const cli = (...args: string[]) =>
	new Promise<{ code: number; out: string; err: string }>((resolve) =>
		execFile(
			path.resolve("node_modules/.bin/tsx"),
			[path.resolve("src/claimPauseCli.ts"), ...args],
			{ env: { ...process.env, ST_CLAIM_PAUSE_FILE: file } },
			(e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }),
		),
	);

describe("claimPauseCli", () => {
	it("pause / status / resume, one line each; a bad verb is a usage error", async () => {
		vi.stubEnv("ST_CLAIM_PAUSE_FILE", file);
		expect((await cli("status")).out).toBe("CLAIM_PAUSE=off\n");
		const on = await cli("pause");
		expect(on.code).toBe(0);
		expect(on.out).toMatch(/^CLAIM_PAUSE=on until=\S+Z by=kit\n$/);
		expect(claimPause()?.by).toBe("kit");
		expect((await cli("status")).out).toBe(on.out);
		expect((await cli("resume")).out).toBe("CLAIM_PAUSE=off\n");
		expect(claimPause()).toBeNull();
		const bad = await cli("pause", "60");
		expect(bad.code).toBe(2);
		expect(bad.err).toContain("uso:");
		expect(claimPause()).toBeNull();
	}, 30_000);
});
