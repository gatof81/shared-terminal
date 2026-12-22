import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import type { AcpAgents, AgentRow } from "../acp/agents.js";
import type { AcpWorks, WorkRow } from "../acp/works.js";
import { type BrowserContainer, type BrowserDocker, BrowserManager } from "./manager.js";
import { registerBrowserRoutes } from "./routes.js";

const agent = (id: string): AgentRow =>
	({
		agent_id: id,
		owner_user_id: "u1",
		session_id: `s-${id}`,
		project_id: "p1",
		name: id,
	}) as AgentRow;

const work = (id: string, agentId: string, state = "active"): WorkRow =>
	({ id, agent_id: agentId, owner_user_id: "u1", port_base: 20600, state }) as WorkRow;

function fakeDocker(): BrowserDocker {
	const cs = new Map<string, BrowserContainer>();
	let n = 0;
	return {
		imageExists: async () => true,
		createAndStart: async (spec) => {
			const id = `c${++n}`;
			cs.set(id, { id, name: spec.name ?? "", labels: spec.Labels ?? {}, running: true });
			return id;
		},
		list: async () => [...cs.values()],
		isRunning: async (id) => cs.has(id),
		cdpReady: async () => true,
		remove: async (id) => void cs.delete(id),
		logTail: async () => "",
		run: async () => ({ code: 0, out: '{"files":[],"skipped":0}' }),
		memoryBytes: async () => 0,
	};
}

let server: http.Server | null = null;
afterEach(() => server?.close());

/** The caller is set as `identify` would; `running` = the credentials whose run is live. */
async function start(o: { works: WorkRow[]; running?: Set<string> }) {
	const browsers = new BrowserManager({
		docker: fakeDocker(),
		maxTotal: 2,
		workActive: async () => true,
		sessionRunning: async () => true,
	});
	const acp = {
		runningIn: async (a: AgentRow, key: string) =>
			(o.running ?? new Set([`${a.agent_id}|${key}`])).has(`${a.agent_id}|${key}`) ? {} : null,
	} as unknown as AcpAgents;
	const works = {
		get: async (_u: string, id: string) => o.works.find((w) => w.id === id) ?? null,
	} as unknown as AcpWorks;
	const app = express();
	app.use(express.json());
	app.use((req, res, next) => {
		const who = req.header("x-agent");
		res.locals.acpCaller = who
			? { kind: "agent", agent: agent(who), key: req.header("x-key") ?? "c:" }
			: { kind: "owner", userId: "u1" };
		next();
	});
	const router = express.Router();
	registerBrowserRoutes(router, acp, works, browsers);
	app.use(router);
	server = http.createServer(app);
	await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return (method: string, path: string, h: Record<string, string>, body?: unknown) =>
		fetch(`${base}${path}`, {
			method,
			headers: { "content-type": "application/json", ...h },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
}

const as = (a: string, w: string) => ({ "x-agent": a, "x-key": `w:${w}` });

describe("/browsers routes", () => {
	it("an agent opens one in its work with ports of that work, lists it and closes it", async () => {
		const call = await start({ works: [work("w1", "a1")] });
		const r = await call("POST", "/browsers", as("a1", "w1"), { ports: [20601] });
		expect(r.status).toBe(201);
		const b = (await r.json()) as { id: string; ports: number[] };
		expect(b.ports).toEqual([20601]);
		const list = (await (await call("GET", "/browsers", as("a1", "w1"))).json()) as unknown[];
		expect(list).toHaveLength(1);
		expect((await call("DELETE", `/browsers/${b.id}`, as("a1", "w1"))).status).toBe(204);
	});

	it("refuses a port outside the work's range", async () => {
		const call = await start({ works: [work("w1", "a1")] });
		const r = await call("POST", "/browsers", as("a1", "w1"), { ports: [3001] });
		expect(r.status).toBe(400);
		expect(await r.json()).toEqual({ error: "port-outside-work", range: [20600, 20699] });
	});

	it("refuses the person, the main checkout, another agent's work and a closed work", async () => {
		const call = await start({
			works: [work("w1", "a1"), work("w2", "a2"), work("w3", "a1", "closed")],
		});
		expect((await call("POST", "/browsers", {}, {})).status).toBe(403);
		const main = await call("POST", "/browsers", { "x-agent": "a1", "x-key": "c:" }, {});
		expect(await main.json()).toEqual({ error: "browser-needs-work" });
		const other = await call("POST", "/browsers", as("a1", "w2"), {});
		expect(await other.json()).toEqual({ error: "work-not-active" });
		const closed = await call("POST", "/browsers", as("a1", "w3"), {});
		expect(await closed.json()).toEqual({ error: "work-not-active" });
	});

	it("refuses a credential whose run ended", async () => {
		const call = await start({ works: [work("w1", "a1")], running: new Set() });
		const r = await call("POST", "/browsers", as("a1", "w1"), {});
		expect(r.status).toBe(409);
		expect(await r.json()).toEqual({ error: "execution-ended" });
	});

	it("another agent neither sees nor closes it", async () => {
		const call = await start({ works: [work("w1", "a1"), work("w2", "a2")] });
		const b = (await (await call("POST", "/browsers", as("a1", "w1"), {})).json()) as {
			id: string;
		};
		expect(await (await call("GET", "/browsers", as("a2", "w2"))).json()).toEqual([]);
		const r = await call("DELETE", `/browsers/${b.id}`, as("a2", "w2"));
		expect(r.status).toBe(404);
		expect(await r.json()).toEqual({ error: "browser-not-found" });
	});

	it("from another work of the same agent, or its main checkout, the browser is not there (#983, A)", async () => {
		const call = await start({ works: [work("w1", "a1"), work("w2", "a1")] });
		const b = (await (await call("POST", "/browsers", as("a1", "w1"), {})).json()) as {
			id: string;
		};
		const main = { "x-agent": "a1", "x-key": "c:" };
		// Another work: empty list, and the same 404 as a missing browser.
		expect(await (await call("GET", "/browsers", as("a1", "w2"))).json()).toEqual([]);
		for (const [m, path] of [
			["GET", `/browsers/${b.id}/downloads`],
			["DELETE", `/browsers/${b.id}`],
		] as const) {
			const r = await call(m, path, as("a1", "w2"));
			expect(r.status, `${m} ${path}`).toBe(404);
			expect(await r.json()).toEqual({ error: "browser-not-found" });
		}
		// The main checkout: refused like open.
		for (const [m, path] of [
			["GET", "/browsers"],
			["GET", `/browsers/${b.id}/downloads`],
			["DELETE", `/browsers/${b.id}`],
		] as const) {
			const r = await call(m, path, main);
			expect(r.status, `${m} ${path}`).toBe(409);
			expect(await r.json()).toEqual({ error: "browser-needs-work" });
		}
		// Its own work still has it.
		expect(
			((await (await call("GET", "/browsers", as("a1", "w1"))).json()) as unknown[]).length,
		).toBe(1);
		expect((await call("GET", `/browsers/${b.id}/downloads`, as("a1", "w1"))).status).toBe(200);
		expect((await call("DELETE", `/browsers/${b.id}`, as("a1", "w1"))).status).toBe(204);
	});

	it("says why at the cap: one per work", async () => {
		const call = await start({ works: [work("w1", "a1")] });
		await call("POST", "/browsers", as("a1", "w1"), {});
		const r = await call("POST", "/browsers", as("a1", "w1"), {});
		expect(r.status).toBe(409);
		expect(await r.json()).toMatchObject({ error: "browser-work-limit", limit: 1 });
	});
});
