import { spawn } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { AgentRow } from "../acp/agents.js";
import {
	type BrowserPipe,
	BrowserTunnel,
	MAX_BUFFERED_BYTES,
	MAX_TUNNELS_PER_BROWSER,
	RELAY_LINGER_MS,
	relayScript,
} from "./tunnel.js";

const agent = (id: string) => ({ agent_id: id, owner_user_id: "u1" }) as AgentRow;
const ID = "0123456789ab";

/** An echoing pipe: what the agent writes comes back, like a TCP peer would answer. */
function echoPipe() {
	const output = new PassThrough();
	const closers: Array<() => void> = [];
	const p = {
		writes: [] as string[],
		ended: false,
		destroyed: false,
		/** What the exec has not taken yet: a test sets it to play a relay that stopped reading. */
		writableLength: 0,
		write: (b: Buffer) => {
			p.writes.push(b.toString());
			output.write(b);
		},
		end: () => {
			p.ended = true;
		},
		destroy: () => {
			p.destroyed = true;
		},
		output,
		onClose: (cb: () => void) => void closers.push(cb),
		closeFromBrowser: () => {
			for (const c of closers) c();
		},
	};
	return p;
}

let server: http.Server | null = null;
afterEach(() => server?.close());

async function start(o: { running?: boolean; pipeDelayMs?: number; expiresInMs?: number } = {}) {
	const pipes: Array<ReturnType<typeof echoPipe>> = [];
	const opened: Array<{ containerId: string; port: number }> = [];
	const tunnel = new BrowserTunnel({
		// Tokens in these tests are "<agent>|<key>"; "runner|" is a runner's.
		verifyToken: async (t) => {
			const [a, k] = t.replace(/^acp1\./, "").split("|");
			if (a === "dberr") throw new Error("database is locked");
			return a ? { agent: agent(a), key: k === "" ? null : k } : null;
		},
		runningIn: async () => o.running !== false,
		browsers: {
			// As the manager answers: that agent's AND that work's (and not expired).
			find: async (agentId, work, id) =>
				agentId === "a1" && work === "w1" && id === ID
					? {
							id,
							work: "w1",
							ports: [],
							expiresAt: new Date(Date.now() + (o.expiresInMs ?? 3_600_000)).toISOString(),
							running: true,
							containerId: "c1",
						}
					: null,
		},
		openPipe: async (containerId, port) => {
			opened.push({ containerId, port });
			if (o.pipeDelayMs) await new Promise((r) => setTimeout(r, o.pipeDelayMs));
			const p = echoPipe();
			pipes.push(p);
			return p as unknown as BrowserPipe;
		},
	});
	const wss = new WebSocketServer({ noServer: true });
	server = http.createServer();
	server.on("upgrade", (req, socket, head) =>
		wss.handleUpgrade(req, socket, head, (ws) => tunnel.serve(ws, req)),
	);
	await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
	const port = (server.address() as AddressInfo).port;
	const connect = (token: string | null, id = ID) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/browser/${id}`, {
			headers: token === null ? {} : { authorization: `Bearer acp1.${token}` },
		});
		const got: string[] = [];
		ws.on("message", (d) => got.push(d.toString()));
		const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
		const opened = new Promise<void>((r) => ws.on("open", () => r()));
		return { ws, got, closed, opened };
	};
	return { tunnel, pipes, opened, connect };
}

const until = async (f: () => boolean) => {
	for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
	expect(f()).toBe(true);
};

describe("BrowserTunnel — who gets in (design final §4.1, checked per connection)", () => {
	// #1524: a failed check closed 1008 Unauthorized, the same as a refused credential.
	it("a credential check that fails closes 1011 (tunnel failed), not 1008", async () => {
		const t = await start();
		expect(await t.connect("dberr|w:w1").closed).toBe(1011);
		expect(t.opened).toEqual([]);
	});

	it("refuses no token, a runner's, the main checkout's, a run that ended", async () => {
		const t = await start();
		expect(await t.connect(null).closed).toBe(1008);
		expect(await t.connect("runner|").closed).toBe(1008);
		expect(await t.connect("a1|c:").closed).toBe(1008);
		const ended = await start({ running: false });
		expect(await ended.connect("a1|w:w1").closed).toBe(1008);
		expect(t.opened).toEqual([]);
	});

	it("refuses another agent's browser, another work's, and an unknown id — the same way", async () => {
		const t = await start();
		expect(await t.connect("a2|w:w1").closed).toBe(1008);
		expect(await t.connect("a1|w:w2").closed).toBe(1008);
		expect(await t.connect("a1|w:w1", "ffffffffffff").closed).toBe(1008);
		expect(t.opened).toEqual([]);
	});
});

describe("BrowserTunnel — the bytes", () => {
	it("goes to CDP's port of that container and carries binary frames both ways, in order", async () => {
		const t = await start({ pipeDelayMs: 50 });
		const c = t.connect("a1|w:w1");
		await c.opened;
		// Sent before the exec is ready: kept and delivered first.
		c.ws.send(Buffer.from("GET /json/version"), { binary: true });
		c.ws.send(Buffer.from(" HTTP/1.1"), { binary: true });
		await until(() => c.got.join("") === "GET /json/version HTTP/1.1");
		expect(t.opened).toEqual([{ containerId: "c1", port: 9222 }]);
		expect(t.tunnel.count(ID)).toBe(1);
	});

	it("closes on a text frame", async () => {
		const t = await start();
		const c = t.connect("a1|w:w1");
		await c.opened;
		await until(() => t.pipes.length === 1);
		c.ws.send("not binary");
		expect(await c.closed).toBe(1009);
	});

	it("closes the WebSocket when the browser side ends, and ends the pipe when the agent leaves", async () => {
		const t = await start();
		const a = t.connect("a1|w:w1");
		await a.opened;
		await until(() => t.pipes.length === 1);
		t.pipes[0].closeFromBrowser();
		expect(await a.closed).toBe(1000);
		const b = t.connect("a1|w:w1");
		await b.opened;
		await until(() => t.pipes.length === 2);
		b.ws.close();
		await b.closed;
		await until(() => t.pipes[1].ended);
		await until(() => t.tunnel.count(ID) === 0);
	});

	it(`caps the tunnels to one browser at ${MAX_TUNNELS_PER_BROWSER}`, async () => {
		const t = await start();
		const cs = Array.from({ length: MAX_TUNNELS_PER_BROWSER }, () => t.connect("a1|w:w1"));
		await Promise.all(cs.map((c) => c.opened));
		await until(() => t.tunnel.count(ID) === MAX_TUNNELS_PER_BROWSER);
		expect(await t.connect("a1|w:w1").closed).toBe(1013);
		for (const c of cs) c.ws.close();
	});
});

describe("BrowserTunnel — the backend holds at most MAX_BUFFERED_BYTES per direction (#1237)", () => {
	it("cuts the tunnel when Chromium's relay stops taking what the agent sends", async () => {
		const t = await start();
		const c = t.connect("a1|w:w1");
		await c.opened;
		await until(() => t.pipes.length === 1);
		c.ws.send(Buffer.from("small"), { binary: true });
		await until(() => t.pipes[0].writes.length === 1);
		t.pipes[0].writableLength = MAX_BUFFERED_BYTES + 1;
		c.ws.send(Buffer.from("one more"), { binary: true });
		expect(await c.closed).toBe(1009);
		expect(t.pipes[0].destroyed).toBe(true);
		await until(() => t.tunnel.count(ID) === 0);
	});

	it("cuts the tunnel when the agent stops reading what Chromium sends", async () => {
		const t = await start();
		const c = t.connect("a1|w:w1");
		await c.opened;
		await until(() => t.pipes.length === 1);
		// The agent's socket stops reading: what the backend sends piles up in ws.bufferedAmount.
		(c.ws as unknown as { _socket: { pause(): void } })._socket.pause();
		const chunk = Buffer.alloc(1024 * 1024);
		for (let i = 0; i < 96 && !t.pipes[0].destroyed; i++) {
			t.pipes[0].output.write(chunk);
			await new Promise((r) => setImmediate(r));
		}
		expect(t.pipes[0].destroyed).toBe(true);
		await until(() => t.tunnel.count(ID) === 0);
	});
});

describe("BrowserTunnel — expiry (#983, D)", () => {
	it("closes an open tunnel when its browser expires, before any sweep", async () => {
		const t = await start({ expiresInMs: 300 });
		const c = t.connect("a1|w:w1");
		await c.opened;
		await until(() => t.pipes.length === 1);
		expect(await c.closed).toBe(1000);
		// The relay gets its EOF (end), as on any close; destroy follows after the grace.
		await until(() => t.pipes[0].ended);
		await until(() => t.tunnel.count(ID) === 0);
	});
});

// ── The real relay script, run with this machine's node (#983, OPS-RESULT CU1-F1 3.3) ──
/** Listens on a free loopback port and says which. */
const listenFree = (srv: net.Server) =>
	new Promise<number>((r) =>
		srv.listen(0, "127.0.0.1", () => r((srv.address() as AddressInfo).port)),
	);

describe("relayScript (run for real): it ends when the backend lets go", () => {
	const servers: net.Server[] = [];
	const children: ReturnType<typeof spawn>[] = [];
	afterEach(() => {
		for (const c of children.splice(0)) c.kill("SIGKILL");
		for (const s of servers.splice(0)) s.close();
	});

	/** A peer that answers the half-close with "bye" and then never closes its side. */
	async function stubbornPeer(): Promise<number> {
		const srv = net.createServer({ allowHalfOpen: true }, (sock) => {
			sock.on("data", (d) => sock.write(d));
			sock.on("end", () => sock.write("bye"));
		});
		servers.push(srv);
		return listenFree(srv);
	}

	it("exits within RELAY_LINGER_MS of stdin's EOF even if the peer never closes, after delivering its answer", async () => {
		const port = await stubbornPeer();
		const [cmd, ...args] = relayScript(port);
		const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
		children.push(child);
		let out = "";
		child.stdout?.on("data", (d: Buffer) => {
			out += d.toString();
		});
		child.stdin?.write("ping");
		await until(() => out === "ping");
		const t0 = Date.now();
		const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
		child.stdin?.end();
		expect(await exited).toBe(0);
		const took = Date.now() - t0;
		expect(took).toBeLessThanOrEqual(RELAY_LINGER_MS + 1_500);
		expect(took).toBeGreaterThanOrEqual(RELAY_LINGER_MS - 500);
		expect(out).toBe("pingbye");
	}, 15_000);

	it("exits at once when the peer closes its side", async () => {
		const srv = net.createServer((sock) => sock.end());
		servers.push(srv);
		const port = await listenFree(srv);
		const [cmd, ...args] = relayScript(port);
		const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
		children.push(child);
		const t0 = Date.now();
		const code = await new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
		expect(code).toBe(0);
		expect(Date.now() - t0).toBeLessThan(RELAY_LINGER_MS);
	});
});

describe("relayScript", () => {
	it("targets the loopback port it is given, and only a valid one", () => {
		expect(relayScript(9222).join(" ")).toContain('port: 9222, host: "127.0.0.1"');
		expect(relayScript(20601, "localhost").join(" ")).toContain('port: 20601, host: "localhost"');
		expect(() => relayScript(20601, "10.0.0.1" as "localhost")).toThrow();
		expect(() => relayScript(0)).toThrow();
		expect(() => relayScript(1.5)).toThrow();
	});
});
