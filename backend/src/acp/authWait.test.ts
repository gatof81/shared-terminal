/**
 * acp/authWait.test.ts — the runner's wait before checking a login again
 * (acp-runtime/authWait.mjs, #854): each check resends the message into the
 * same session, so the wait grows with the releases its log already has.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";

// A path in a variable: the module is the runner's plain JS, with no types.
const AUTH_WAIT = path.resolve(__dirname, "../../../acp-runtime/authWait.mjs");
const load = async () =>
	(await import(AUTH_WAIT)) as {
		AUTH_NOTE: string;
		authReleases: (log: string) => number;
		authRetryMs: (releases: number) => number;
	};
const MIN = 60_000;

describe("the runner's wait for a login (#854)", () => {
	it("1, 2, 4 … minutes by the releases so far, at most 60", async () => {
		const { authRetryMs } = await load();
		expect([1, 2, 3, 4, 5, 6, 7, 8, 532].map((n) => authRetryMs(n) / MIN)).toEqual([
			1, 2, 4, 8, 16, 32, 60, 60, 60,
		]);
		// Called after the release is in the log, so never below one: the first wait.
		expect(authRetryMs(0)).toBe(MIN);
	});

	it("counts only this message's releases for want of a login, in its ndjson log", async () => {
		const { AUTH_NOTE, authReleases } = await load();
		const log = [
			{ prompt: 9160 },
			{ released: AUTH_NOTE },
			{ prompt: 9160 },
			{ released: "la sesión ACP ya no estaba en el adaptador" },
			{ prompt: 9160 },
			{ released: AUTH_NOTE },
		]
			.map((l) => JSON.stringify({ t: 1, ...l }))
			.join("\n");
		expect(authReleases(`${log}\nnot json\n`)).toBe(2);
		expect(authReleases("")).toBe(0);
	});

	it("five hours without a login: about ten checks, not three hundred", async () => {
		const { authRetryMs } = await load();
		let n = 0;
		for (let t = 0; t < 5 * 60 * MIN; ) t += authRetryMs(++n);
		expect(n).toBeLessThanOrEqual(10);
	});
});
