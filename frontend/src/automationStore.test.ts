/**
 * automationStore.test.ts — the continuity cap Pendientes says (#526) is the
 * page's: an `automation` frame carries the mode as a bare string, not the
 * page's `{dailyCap…}` block, and leaves the cap as it was.
 */

import { describe, expect, it, vi } from "vitest";

const live = vi.hoisted(() => ({ listener: null as null | ((ev: unknown) => void) }));
vi.mock("./acpLive.js", () => ({
	watchAcpEvents: (fn: (ev: unknown) => void) => {
		live.listener = fn;
		return () => {};
	},
}));
vi.mock("./api.js", () => ({ acpAutomation: vi.fn(() => new Promise(() => {})) }));

const { continuationCapOf, landAutomation } = await import("./automationStore.js");

const base = {
	projectId: "p1",
	automation: "active" as const,
	repo: "o/r",
	deploy: { source: null, env: null },
	read: { state: null, reason: null, since: null, lastReadAt: null },
};

describe("the continuity cap", () => {
	it("an automation frame (continuation as the mode) keeps the page's cap", () => {
		landAutomation({
			...base,
			stop: { stopped: false, since: null, by: null },
			activeProjects: 1,
			continuation: {
				mode: "active",
				effective: "active",
				limitedBy: null,
				dailyCap: 5,
				windowHours: 24,
				today: [],
			},
			access: { projectId: "p1", testedAt: null, items: [], failedAt: null, testing: false },
			open: [],
			log: [],
			nextBefore: null,
		});
		expect(continuationCapOf("p1")).toBe(5);
		live.listener!({ type: "automation", ...base, continuation: "active" });
		expect(continuationCapOf("p1")).toBe(5);
	});
});
