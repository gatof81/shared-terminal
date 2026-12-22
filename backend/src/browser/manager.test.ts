import type Dockerode from "dockerode";
import { describe, expect, it } from "vitest";
import {
	type BrowserContainer,
	type BrowserDocker,
	BrowserManager,
	browserMaxTotalFromEnv,
} from "./manager.js";
import { BROWSER_IMAGE, BROWSER_LABELS, type BrowserOwner } from "./spec.js";

const T0 = Date.parse("2026-12-21T20:00:00Z");

/** In-memory Docker: containers keyed by id, behaviour switchable per test. */
function fakeDocker(opts: { image?: boolean; ready?: boolean; dies?: boolean } = {}) {
	const containers = new Map<string, BrowserContainer>();
	const removed: string[] = [];
	let n = 0;
	const d: BrowserDocker & { containers: typeof containers; removed: string[] } = {
		containers,
		removed,
		imageExists: async (ref) => ref === BROWSER_IMAGE && opts.image !== false,
		createAndStart: async (spec: Dockerode.ContainerCreateOptions) => {
			const id = `c${++n}`;
			containers.set(id, {
				id,
				name: spec.name ?? "",
				labels: spec.Labels ?? {},
				running: opts.dies !== true,
			});
			return id;
		},
		list: async () => [...containers.values()],
		isRunning: async (id) => containers.get(id)?.running === true,
		cdpReady: async () => opts.ready !== false,
		remove: async (id) => {
			containers.delete(id);
			removed.push(id);
		},
		logTail: async () => "",
		run: async () => ({ code: 0, out: '{"files":[],"skipped":0}' }),
		memoryBytes: async () => 200 * 1024 * 1024,
	};
	return d;
}

const owner = (work: string, agentId = "a1", ownerUserId = "u1"): BrowserOwner => ({
	ownerUserId,
	agentId,
	sessionId: `s-${agentId}`,
	work,
	projectId: "p1",
});

function manager(
	docker: BrowserDocker,
	o: { maxTotal?: number; active?: Set<string>; running?: Set<string>; now?: () => number } = {},
) {
	return new BrowserManager({
		docker,
		maxTotal: o.maxTotal ?? 2,
		workActive: async (_u, w) => o.active?.has(w) ?? true,
		sessionRunning: async (s) => o.running?.has(s) ?? true,
		now: o.now ?? (() => T0),
	});
}

describe("BrowserManager.open — caps and fail-closed start (design §5, #9639)", () => {
	it("opens a browser and reports its work, ports and expiry", async () => {
		const d = fakeDocker();
		const v = await manager(d).open(owner("w1"), [20601], 30 * 60_000);
		expect(v).toMatchObject({ work: "w1", ports: [20601], running: true });
		expect(v.id).toMatch(/^[0-9a-f]{12}$/);
		expect(v.expiresAt).toBe("2026-12-21T20:30:00.000Z");
		expect([...d.containers.values()][0].name).toBe(`stb-${v.id}`);
	});

	it("allows one per work", async () => {
		const m = manager(fakeDocker());
		await m.open(owner("w1"), [], 60_000);
		await expect(m.open(owner("w1"), [], 60_000)).rejects.toMatchObject({
			code: "browser-work-limit",
		});
	});

	it("a work id is per person: another owner's work of the same name is another work", async () => {
		const m = manager(fakeDocker());
		await m.open(owner("w1"), [], 60_000);
		await expect(m.open(owner("w1", "a9", "u2"), [], 60_000)).resolves.toBeTruthy();
	});

	it("caps the server total, even when the opens race", async () => {
		const d = fakeDocker();
		const m = manager(d, { maxTotal: 2 });
		const r = await Promise.allSettled([
			m.open(owner("w1"), [], 60_000),
			m.open(owner("w2"), [], 60_000),
			m.open(owner("w3"), [], 60_000),
		]);
		expect(r.map((x) => x.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
		expect((r[2] as PromiseRejectedResult).reason).toMatchObject({ code: "browser-total-limit" });
		expect(d.containers.size).toBe(2);
	});

	it("is off with a total of 0", async () => {
		const d = fakeDocker();
		await expect(manager(d, { maxTotal: 0 }).open(owner("w1"), [], 60_000)).rejects.toMatchObject({
			code: "browser-disabled",
		});
		expect(d.containers.size).toBe(0);
	});

	it("never pulls: without the reviewed image it fails before creating anything", async () => {
		const d = fakeDocker({ image: false });
		await expect(manager(d).open(owner("w1"), [], 60_000)).rejects.toMatchObject({
			code: "browser-image-missing",
		});
		expect(d.containers.size).toBe(0);
	});

	it("removes a browser whose Chromium died (no usable sandbox) and fails", async () => {
		const d = fakeDocker({ dies: true });
		await expect(manager(d).open(owner("w1"), [], 60_000)).rejects.toMatchObject({
			code: "browser-failed-to-start",
		});
		expect(d.containers.size).toBe(0);
		expect(d.removed).toHaveLength(1);
	});

	it("removes a browser whose CDP never answers and fails", async () => {
		let t = T0;
		const d = fakeDocker({ ready: false });
		const m = manager(d, { now: () => (t += 5_000) });
		await expect(m.open(owner("w1"), [], 60_000)).rejects.toMatchObject({
			code: "browser-failed-to-start",
		});
		expect(d.containers.size).toBe(0);
	});
});

describe("BrowserManager.open — the ports' setup", () => {
	it("runs it once ready, and a failure removes the browser and fails open", async () => {
		const d = fakeDocker();
		const seen: string[] = [];
		const ok = new BrowserManager({
			docker: d,
			maxTotal: 2,
			workActive: async () => true,
			sessionRunning: async () => true,
			onReady: async (containerId, view) => void seen.push(`${containerId}:${view.ports}`),
		});
		await ok.open(owner("w1"), [20601], 60_000);
		expect(seen).toEqual(["c1:20601"]);
		const failing = new BrowserManager({
			docker: d,
			maxTotal: 2,
			workActive: async () => true,
			sessionRunning: async () => true,
			onReady: async () => {
				throw new Error("session stopped");
			},
		});
		await expect(failing.open(owner("w2"), [20601], 60_000)).rejects.toMatchObject({
			code: "browser-forward-failed",
		});
		expect(d.containers.size).toBe(1);
	});
});

describe("BrowserManager.pull — the downloads, capped", () => {
	it("returns the agent's browser's files; another's is not found", async () => {
		const d = fakeDocker();
		const files = [{ name: "a.pdf", size: 3, data: Buffer.from("pdf").toString("base64") }];
		d.run = async () => ({ code: 0, out: JSON.stringify({ files, skipped: 1 }) });
		const m = manager(d);
		const b = await m.open(owner("w1"), [], 60_000);
		expect(await m.pull("a1", "w1", b.id)).toEqual({ files, skipped: 1 });
		await expect(m.pull("a2", "w1", b.id)).rejects.toMatchObject({ code: "browser-not-found" });
		await expect(m.pull("a1", "w2", b.id)).rejects.toMatchObject({ code: "browser-not-found" });
	});

	it("refuses what the browser's side sends past the caps or malformed", async () => {
		const d = fakeDocker();
		const m = manager(d);
		const b = await m.open(owner("w1"), [], 60_000);
		const big = Buffer.alloc(26 * 1024 * 1024).toString("base64");
		for (const out of [
			"not json",
			JSON.stringify({
				files: Array.from({ length: 21 }, () => ({ name: "x", size: 1, data: "" })),
			}),
			JSON.stringify({ files: [{ name: "big", size: 1, data: big }] }),
			JSON.stringify({ files: [{ name: 1, data: "" }] }),
		]) {
			d.run = async () => ({ code: 0, out });
			await expect(m.pull("a1", "w1", b.id)).rejects.toMatchObject({
				code: "browser-pull-failed",
			});
		}
	});
});

describe("BrowserManager.list / close — only the agent's own", () => {
	it("lists and closes the agent's browsers; another agent's is not found", async () => {
		const d = fakeDocker();
		const m = manager(d);
		const mine = await m.open(owner("w1", "a1"), [], 60_000);
		const theirs = await m.open(owner("w2", "a2"), [], 60_000);
		expect((await m.list("a1", "w1")).map((b) => b.id)).toEqual([mine.id]);
		await expect(m.close("a1", "w2", theirs.id)).rejects.toMatchObject({
			code: "browser-not-found",
		});
		await expect(m.close("a1", "w1", "../etc")).rejects.toMatchObject({
			code: "browser-not-found",
		});
		await m.close("a1", "w1", mine.id);
		expect((await m.list("a1", "w1")).length).toBe(0);
		expect((await m.list("a2", "w2")).length).toBe(1);
	});

	it("another work of the same agent neither sees, closes nor pulls it (#983, A)", async () => {
		const d = fakeDocker();
		const m = manager(d);
		const b = await m.open(owner("w1", "a1"), [], 60_000);
		expect(await m.list("a1", "w2")).toEqual([]);
		expect(await m.find("a1", "w2", b.id)).toBeNull();
		await expect(m.close("a1", "w2", b.id)).rejects.toMatchObject({ code: "browser-not-found" });
		await expect(m.pull("a1", "w2", b.id)).rejects.toMatchObject({ code: "browser-not-found" });
		expect(d.containers.size).toBe(1);
		expect(await m.find("a1", "w1", b.id)).not.toBeNull();
	});
});

describe("BrowserManager — past its expiry a browser does not exist (#983, D)", () => {
	it("find and list stop returning it at its expiry, before the sweep", async () => {
		let now = T0;
		const d = fakeDocker();
		const m = manager(d, { now: () => now });
		const b = await m.open(owner("w1"), [], 60_000);
		now = T0 + 59_999;
		expect(await m.find("a1", "w1", b.id)).not.toBeNull();
		now = T0 + 60_000;
		expect(await m.find("a1", "w1", b.id)).toBeNull();
		expect(await m.list("a1", "w1")).toEqual([]);
		await expect(m.close("a1", "w1", b.id)).rejects.toMatchObject({ code: "browser-not-found" });
		expect(d.containers.size).toBe(1);
	});

	it("an expired browser holds neither its work's slot nor the total: open removes it", async () => {
		let now = T0;
		const d = fakeDocker();
		const m = manager(d, { now: () => now, maxTotal: 1 });
		await m.open(owner("w1"), [], 60_000);
		now = T0 + 61_000;
		const again = await m.open(owner("w1"), [], 60_000);
		expect(d.containers.size).toBe(1);
		expect([...d.containers.values()][0].name).toBe(`stb-${again.id}`);
	});
});

describe("BrowserManager.sweep / removeAll (design §5)", () => {
	it("removes the expired, the dead, a closed work's, a stopped session's and unknown ones", async () => {
		let now = T0;
		const d = fakeDocker();
		const active = new Set(["live", "dead", "expired", "stopped"]);
		const running = new Set(["s-a1", "s-a2"]);
		const m = manager(d, { maxTotal: 4, active, running, now: () => now });
		const live = await m.open(owner("live"), [], 60 * 60_000);
		await m.open(owner("expired"), [], 60_000);
		const dead = await m.open(owner("dead", "a2"), [], 60 * 60_000);
		await m.open(owner("closed"), [], 60 * 60_000);
		// Already at the cap of 4: these two enter as Docker would show them.
		d.containers.set("x1", {
			id: "x1",
			name: "stb-aaaaaaaaaaaa",
			labels: { [BROWSER_LABELS.kind]: "1" },
			running: true,
		});
		d.containers.set("x2", {
			id: "x2",
			name: "stb-bbbbbbbbbbbb",
			labels: {
				...[...d.containers.values()][0].labels,
				[BROWSER_LABELS.session]: "s-gone",
				[BROWSER_LABELS.work]: "stopped",
			},
			running: true,
		});
		for (const c of d.containers.values()) if (c.name === `stb-${dead.id}`) c.running = false;
		now = T0 + 2 * 60_000;
		expect(await m.sweep()).toBe(5);
		expect([...d.containers.values()].map((c) => c.name)).toEqual([`stb-${live.id}`]);
	});

	it("keeps a browser when its checks fail: the expiry still bounds it", async () => {
		const d = fakeDocker();
		const m = new BrowserManager({
			docker: d,
			maxTotal: 2,
			workActive: async () => {
				throw new Error("db down");
			},
			sessionRunning: async () => true,
			now: () => T0,
		});
		await m.open(owner("w1"), [], 60 * 60_000);
		expect(await m.sweep()).toBe(0);
		expect(d.containers.size).toBe(1);
	});

	it("removes every browser at boot and shutdown", async () => {
		const d = fakeDocker();
		const m = manager(d);
		await m.open(owner("w1"), [], 60_000);
		await m.open(owner("w2", "a2"), [], 60_000);
		expect(await m.removeAll()).toBe(2);
		expect(d.containers.size).toBe(0);
	});

	it("reports count and memory for /admin/stats", async () => {
		const m = manager(fakeDocker());
		await m.open(owner("w1"), [], 60_000);
		expect(await m.stats()).toEqual({ count: 1, memoryBytes: 200 * 1024 * 1024, maxTotal: 2 });
	});
});

describe("browserMaxTotalFromEnv", () => {
	it("defaults to 2, accepts 0..4, and turns the feature off on anything else", () => {
		expect(browserMaxTotalFromEnv(undefined)).toBe(2);
		expect(browserMaxTotalFromEnv("")).toBe(2);
		expect(browserMaxTotalFromEnv("0")).toBe(0);
		expect(browserMaxTotalFromEnv("4")).toBe(4);
		expect(browserMaxTotalFromEnv("5")).toBe(0);
		expect(browserMaxTotalFromEnv("-1")).toBe(0);
		expect(browserMaxTotalFromEnv("two")).toBe(0);
	});
});
