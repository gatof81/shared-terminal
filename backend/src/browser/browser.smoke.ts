/**
 * browser.smoke.ts — the isolated browser (#576 phase 1) against a REAL
 * dockerd and the real Playwright image. Run by the Session Image workflow:
 *
 *   cd backend && npx tsx src/browser/browser.smoke.ts
 *
 * Drives the real BrowserManager (no database: the work and session lookups
 * are stubs) and checks, design final §8.2:
 *   - `open` starts Chromium WITH its sandbox under our seccomp profile and
 *     CapDrop ALL (chrome://sandbox, read over CDP inside the container);
 *   - network `none`: only `lo`, no route, Internet and the Docker gateway
 *     unreachable, no address the browser's CDP could be reached on;
 *   - no variable of ours, 0 mounts, read-only root, no capability,
 *     no_new_privs;
 *   - the caps (one per work, the total);
 *   - a new backend process removes every browser left (0 leftovers).
 *
 * The runner's AppArmor and kernel are not the host's: a green run here is
 * not the production sandbox check, which @qa runs after the deploy (§8.3).
 * The image must already be pulled (the workflow does it; the backend never).
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import Dockerode from "dockerode";
import { WebSocket, WebSocketServer } from "ws";
import type { AgentRow } from "../acp/agents.js";
import { demuxDockerOutputAll } from "../dockerManager.js";
import { muxScript, PortForwarder } from "./forward.js";
import { BrowserManager, dockerodeBrowserDocker } from "./manager.js";
import { BROWSER_LABELS, type BrowserOwner, CDP_PORT } from "./spec.js";
import { BrowserTunnel, dockerExecPipe, execPipe, relayScript } from "./tunnel.js";

process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "warn";

const docker = new Dockerode();
let failures = 0;

function check(what: string, ok: boolean, detail?: unknown): void {
	if (ok) console.log(`  ok: ${what}`);
	else {
		failures++;
		console.error(`  FAIL: ${what}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
	}
}
function phase(name: string): void {
	console.log(`\n── ${name} ──`);
}

/** Exit code and combined output of `cmd` inside the container (as its user). */
async function execIn(id: string, cmd: string[]): Promise<{ code: number; out: string }> {
	const e = await docker.getContainer(id).exec({
		Cmd: cmd,
		AttachStdout: true,
		AttachStderr: true,
		Tty: false,
	});
	const stream = await e.start({ hijack: false, stdin: false });
	const chunks: Buffer[] = [];
	stream.on("data", (c: Buffer) => chunks.push(c));
	await new Promise<void>((resolve, reject) => {
		stream.on("end", resolve);
		stream.on("close", resolve);
		stream.on("error", reject);
	});
	return {
		code: (await e.inspect()).ExitCode ?? -1,
		out: demuxDockerOutputAll(Buffer.concat(chunks)),
	};
}
const node = (id: string, script: string) =>
	execIn(id, ["node", "-e", `(async () => {${script}})()`]);

/** Opens chrome://sandbox in a new tab over CDP and prints the page's text. */
const SANDBOX_PAGE = `
	const t = await (await fetch("http://127.0.0.1:${CDP_PORT}/json/new?chrome://sandbox", { method: "PUT" })).json();
	const ws = new WebSocket(t.webSocketDebuggerUrl);
	await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
	await new Promise((r) => setTimeout(r, 1500));
	ws.onmessage = (e) => {
		const m = JSON.parse(e.data);
		if (m.id === 1) { console.log(m.result.result.value); process.exit(0); }
	};
	ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.body.innerText" } }));
	setTimeout(() => process.exit(2), 5000);
`;

/** What the browser's own container can see and reach. */
const NETWORK_PROBE = `
	const fs = require("node:fs");
	const net = require("node:net");
	const tryConnect = (host, port) => new Promise((r) => {
		const s = net.connect({ host, port, timeout: 3000 });
		s.on("connect", () => { s.destroy(); r("connected"); });
		s.on("timeout", () => { s.destroy(); r("timeout"); });
		s.on("error", (e) => r(e.code));
	});
	const out = {
		interfaces: fs.readdirSync("/sys/class/net").sort(),
		routes: fs.readFileSync("/proc/net/route", "utf8").trim().split("\\n").length - 1,
		internet: await tryConnect("1.1.1.1", 443),
		gateway: await tryConnect("172.17.0.1", 80),
		dns: await require("node:dns").promises.lookup("example.com").then(() => "resolved", (e) => e.code),
	};
	console.log(JSON.stringify(out));
`;

const owner = (work: string, agentId = "smoke-agent"): BrowserOwner => ({
	ownerUserId: "smoke-owner",
	agentId,
	sessionId: "smoke-session",
	work,
	projectId: "smoke-project",
});

/**
 * The "agent's container": the session image, no network, serving on its
 * loopback only — 20601 (authorised to the browser) and 20602 (not); 20604
 * (authorised) is an app that ignores the client's close: it never ends its
 * side, so only the relay's own exit takes its process away (#1274).
 */
const SESSION_IMAGE = process.env.SESSION_IMAGE ?? "shared-terminal-session";
const AGENT_NAME = "browser-smoke-agent";
let agentContainerId = "";
const AGENT_SERVERS = `
const http = require("node:http");
http.createServer((_q, r) => r.end("authorised-app")).listen(20601, "127.0.0.1");
http.createServer((_q, r) => r.end("UNAUTHORISED")).listen(20602, "127.0.0.1");
http.createServer((_q, r) => r.end("UNAUTHORISED")).listen(20602, "::1");
require("node:net")
	.createServer({ allowHalfOpen: true }, (s) => { s.on("data", () => {}); s.write("hello"); })
	.listen(20604, "127.0.0.1");
`;
async function startAgentContainer(): Promise<void> {
	await docker
		.getContainer(AGENT_NAME)
		.remove({ force: true })
		.catch(() => undefined);
	const c = await docker.createContainer({
		name: AGENT_NAME,
		Image: SESSION_IMAGE,
		Entrypoint: ["node", "-e", AGENT_SERVERS],
		HostConfig: { NetworkMode: "none" },
	});
	await c.start();
	agentContainerId = c.id;
}

const forwarder = new PortForwarder({
	openMux: (id, ports) => execPipe(docker)(id, muxScript(ports)),
	openRelay: (id, port) => execPipe(docker)(id, relayScript(port, "localhost")),
});

const newManager = (maxTotal = 2) =>
	new BrowserManager({
		docker: dockerodeBrowserDocker(docker),
		maxTotal,
		workActive: async () => true,
		sessionRunning: async () => true,
		onReady: async (containerId, view) => {
			if (view.ports.length > 0)
				await forwarder.start(view.id, containerId, agentContainerId, view.ports);
		},
	});

/** What a page would get: an HTTP GET from inside the browser's own container. */
const FETCH = (url: string) => `
	const r = await fetch(${JSON.stringify(url)}, { signal: AbortSignal.timeout(5000) })
		.then(async (x) => "status " + x.status + " " + (await x.text()), (e) => "error " + (e.cause?.code ?? e.name));
	console.log(r);
`;

/**
 * The real BrowserTunnel and its real `docker exec` pipe, behind a local
 * WebSocket server; the credential is stubbed ("<agent>|<key>"), the browser
 * lookup is the real manager's (labels).
 */
async function tunnelChecks(m: BrowserManager, id: string): Promise<void> {
	const tunnel = new BrowserTunnel({
		verifyToken: async (t) => {
			const [a, k] = t.replace(/^acp1\./, "").split("|");
			return { agent: { agent_id: a, owner_user_id: "smoke-owner" } as AgentRow, key: k ?? null };
		},
		runningIn: async () => true,
		browsers: m,
		openPipe: dockerExecPipe(docker),
	});
	const wss = new WebSocketServer({ noServer: true });
	const server = http.createServer();
	server.on("upgrade", (req, sock, head) =>
		wss.handleUpgrade(req, sock, head, (ws) => tunnel.serve(ws, req)),
	);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as AddressInfo).port;
	/** Sends one raw HTTP request through the tunnel; the close code and what came back. */
	const ask = (token: string) =>
		new Promise<{ code: number; body: string }>((resolve) => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/browser/${id}`, {
				headers: { authorization: `Bearer acp1.${token}` },
			});
			let body = "";
			ws.on("open", () =>
				ws.send(
					Buffer.from("GET /json/version HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"),
				),
			);
			ws.on("message", (d) => {
				body += d.toString();
			});
			ws.on("error", () => undefined);
			ws.on("close", (code) => resolve({ code, body }));
			setTimeout(() => ws.close(), 10_000).unref();
		});
	const own = await ask("smoke-agent|w:smoke-w1");
	check(
		"its agent reaches CDP through the tunnel",
		/"Browser":\s*"HeadlessChrome|"Browser":\s*"Chrome/.test(own.body),
		own.body.slice(0, 300),
	);
	check(
		"CDP answers for loopback only",
		/webSocketDebuggerUrl[^\n]*127\.0\.0\.1/.test(own.body),
		null,
	);
	const other = await ask("smoke-agent-2|w:smoke-w1");
	check(
		"another agent is refused before any byte",
		other.code === 1008 && other.body === "",
		other,
	);
	const otherWork = await ask("smoke-agent|w:smoke-w9");
	check(
		"the same agent from another work is refused",
		otherWork.code === 1008 && otherWork.body === "",
		otherWork,
	);
	const main = await ask("smoke-agent|c:");
	check("the main checkout's credential is refused", main.code === 1008, main);
	for (let i = 0; i < 50 && tunnel.count(id) > 0; i++) await new Promise((r) => setTimeout(r, 100));
	server.close();
	check("no tunnel left open", tunnel.count(id) === 0, tunnel.count(id));

	// #1274: a tunnel cut by its browser's expiry (no end() of its own before)
	// with a keep-alive connection to CDP still open must leave no relay
	// process in the browser's container (whose pids are capped).
	const found = await m.find("smoke-agent", "smoke-w1", id);
	const containerId = found?.containerId ?? "";
	const relaysIn = async () =>
		Number(
			(
				await execIn(containerId, [
					"sh",
					"-c",
					"grep -l '[a]utoSelectFamily' /proc/[0-9]*/cmdline 2>/dev/null | wc -l",
				])
			).out.trim(),
		);
	for (let i = 0; i < 40 && (await relaysIn()) > 0; i++)
		await new Promise((r) => setTimeout(r, 250));
	const expiring = new BrowserTunnel({
		verifyToken: async (t) => {
			const [a, k] = t.replace(/^acp1\./, "").split("|");
			return { agent: { agent_id: a, owner_user_id: "smoke-owner" } as AgentRow, key: k ?? null };
		},
		runningIn: async () => true,
		// The real browser, seen as expiring in 3 s.
		browsers: {
			find: async (a, w, i) => {
				const x = await m.find(a, w, i);
				return x && { ...x, expiresAt: new Date(Date.now() + 3_000).toISOString() };
			},
		},
		openPipe: dockerExecPipe(docker),
	});
	const wss2 = new WebSocketServer({ noServer: true });
	const server2 = http.createServer();
	server2.on("upgrade", (req, sock, head) =>
		wss2.handleUpgrade(req, sock, head, (ws) => expiring.serve(ws, req)),
	);
	await new Promise<void>((r) => server2.listen(0, "127.0.0.1", r));
	const port2 = (server2.address() as AddressInfo).port;
	const kept = await new Promise<{ code: number; body: string; during: number }>((resolve) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port2}/ws/browser/${id}`, {
			headers: { authorization: "Bearer acp1.smoke-agent|w:smoke-w1" },
		});
		let body = "";
		let during = -1;
		ws.on("open", () =>
			// Keep-alive: Chromium keeps its side open after answering.
			ws.send(Buffer.from("GET /json/version HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")),
		);
		ws.on("message", async (d) => {
			body += d.toString();
			if (during < 0) during = await relaysIn();
		});
		ws.on("error", () => undefined);
		ws.on("close", (code) => resolve({ code, body, during }));
	});
	check(
		"a keep-alive CDP connection is open through its relay",
		kept.during >= 1 && /Browser/.test(kept.body),
		kept,
	);
	check("the expiry closes the tunnel", kept.code === 1000, kept.code);
	let leftRelays = -1;
	const t2 = Date.now();
	for (let i = 0; i < 60 && leftRelays !== 0; i++) {
		await new Promise((r) => setTimeout(r, 250));
		leftRelays = await relaysIn();
	}
	check(
		`0 relays left in the browser's container after the expiry (${Date.now() - t2} ms)`,
		leftRelays === 0,
		leftRelays,
	);
	server2.close();
}

async function main(): Promise<void> {
	await startAgentContainer();
	const m = newManager();

	phase("open: Chromium starts with its sandbox (fail-closed otherwise)");
	const t0 = Date.now();
	const b = await m.open(owner("smoke-w1"), [20601, 20604], 10 * 60_000);
	console.log(`  ready in ${Date.now() - t0} ms`);
	const [c] = (await dockerodeBrowserDocker(docker).list()).filter((x) => x.name === `stb-${b.id}`);
	check("the container exists and runs", c?.running === true, c);
	const id = c.id;
	const sandbox = await node(id, SANDBOX_PAGE);
	check(
		"chrome://sandbox: adequately sandboxed",
		sandbox.code === 0 && /adequately sandboxed/i.test(sandbox.out),
		sandbox.out.slice(0, 600),
	);
	check(
		"chrome://sandbox: Seccomp-BPF and namespaces",
		/Seccomp-BPF[^\n]*Yes/i.test(sandbox.out),
		null,
	);

	phase("network none");
	const netr = await node(id, NETWORK_PROBE);
	const n = JSON.parse(netr.out.trim().split("\n").at(-1) ?? "{}");
	check("only lo", JSON.stringify(n.interfaces) === '["lo"]', n);
	check("no route", n.routes === 0, n);
	check("Internet unreachable", n.internet !== "connected", n);
	check("Docker's default gateway unreachable", n.gateway !== "connected", n);
	check("no DNS", n.dns !== "resolved", n);
	const info = await docker.getContainer(id).inspect();
	const nets = Object.keys(info.NetworkSettings.Networks ?? {});
	check(
		"attached to network none only, no address",
		JSON.stringify(nets) === '["none"]' && !info.NetworkSettings.Networks.none?.IPAddress,
		info.NetworkSettings.Networks,
	);
	check(
		"no published port",
		Object.keys(info.NetworkSettings.Ports ?? {}).length === 0,
		info.NetworkSettings.Ports,
	);

	phase("nothing of ours inside");
	const env = await execIn(id, ["env"]);
	check(
		"no ST_ / token / secret variable",
		!/^(ST_|.*TOKEN|.*SECRET|.*KEY=)/im.test(env.out),
		env.out,
	);
	check("0 mounts", (info.Mounts ?? []).length === 0, info.Mounts);
	check("read-only root", info.HostConfig.ReadonlyRootfs === true);
	const ro = await execIn(id, ["sh", "-c", "touch /x 2>&1; echo $?"]);
	check("writing the root fails", ro.out.trim().split("\n").at(-1) !== "0", ro.out);
	const status = await execIn(id, ["cat", "/proc/self/status"]);
	check(
		"no capability (CapBnd 0)",
		/^CapBnd:\s*0+$/m.test(status.out),
		status.out.match(/^Cap.*$/gm),
	);
	check("no_new_privs", /^NoNewPrivs:\s*1$/m.test(status.out));
	check(
		"AppArmor untouched (not unconfined)",
		info.AppArmorProfile !== "unconfined",
		info.AppArmorProfile,
	);
	check("runs as pwuser", info.Config.User === "pwuser");
	check(
		"labelled with its owner and ports",
		info.Config.Labels[BROWSER_LABELS.ports] === "20601,20604",
	);

	phase("control tunnel (design final §4.1): only that agent and that work reach CDP");
	await tunnelChecks(m, b.id);

	phase("ports (design final §4.2): the authorised one reaches the agent's app, no other");
	const ok = await node(id, FETCH("http://localhost:20601/"));
	check(
		"localhost:20601 (authorised) reaches the agent's app on its loopback",
		/status 200 authorised-app/.test(ok.out),
		ok.out,
	);
	const ok4 = await node(id, FETCH("http://127.0.0.1:20601/"));
	check("127.0.0.1:20601 too", /status 200 authorised-app/.test(ok4.out), ok4.out);
	for (const url of ["http://localhost:20602/", "http://127.0.0.1:20602/", "http://[::1]:20602/"]) {
		const r = await node(id, FETCH(url));
		check(
			`${url} (not authorised) is unreachable`,
			/^error /m.test(r.out) && !/UNAUTHORISED/.test(r.out),
			r.out,
		);
	}
	const parallel = await node(
		id,
		`const rs = await Promise.all(Array.from({ length: 8 }, () => fetch("http://localhost:20601/").then((x) => x.text())));
		console.log(rs.every((t) => t === "authorised-app") ? "all-ok" : JSON.stringify(rs));`,
	);
	check("8 parallel requests all arrive", parallel.out.trim().endsWith("all-ok"), parallel.out);

	phase("pull: the downloads come back, only regular files");
	await execIn(id, [
		"sh",
		"-c",
		"mkdir -p ~/Downloads && printf hello > ~/Downloads/report.txt && ln -s /etc/passwd ~/Downloads/link",
	]);
	const pulled = await m.pull("smoke-agent", "smoke-w1", b.id);
	check(
		"report.txt comes back with its bytes",
		pulled.files.length === 1 &&
			pulled.files[0].name === "report.txt" &&
			Buffer.from(pulled.files[0].data, "base64").toString() === "hello",
		pulled.files.map((f) => f.name),
	);
	check("the symlink is left out", pulled.skipped === 1, pulled.skipped);
	const foreign = await m.pull("smoke-agent-2", "smoke-w1", b.id).catch((e) => e);
	check("another agent cannot pull it", foreign?.code === "browser-not-found", foreign?.code);
	const otherWork = await m.pull("smoke-agent", "smoke-w9", b.id).catch((e) => e);
	check(
		"the same agent from another work cannot pull it",
		otherWork?.code === "browser-not-found",
		otherWork?.code,
	);

	phase("caps");
	const again = await m.open(owner("smoke-w1"), [], 60_000).catch((e) => e);
	check(
		"a second one in the same work is refused",
		again?.code === "browser-work-limit",
		again?.code,
	);
	const second = await m.open(owner("smoke-w2", "smoke-agent-2"), [], 60_000);
	const third = await m.open(owner("smoke-w3"), [], 60_000).catch((e) => e);
	check("past the total (2) is refused", third?.code === "browser-total-limit", third?.code);
	check(
		"another agent does not see it",
		!(await m.list("smoke-agent", "smoke-w2")).some((x) => x.id === second.id),
	);

	phase(
		"closing the browser leaves no relay in the agent's container, even to an app that ignores the close (#1274)",
	);
	// The relays in the agent's container, by their cmdline ([a] so this grep does not count itself).
	const relays = async () =>
		Number(
			(
				await execIn(agentContainerId, [
					"sh",
					"-c",
					"grep -l '[a]utoSelectFamily' /proc/[0-9]*/cmdline 2>/dev/null | wc -l",
				])
			).out.trim(),
		);
	// A page-side client: connects to the stubborn app, reads its hello, half-closes, then holds on.
	const holder = await docker.getContainer(id).exec({
		Cmd: [
			"node",
			"-e",
			`const s = require("node:net").connect(20604, "localhost");
			s.on("data", () => s.end()); s.on("error", () => {}); setTimeout(() => {}, 120000);`,
		],
	});
	await holder.start({ Detach: true });
	let open = 0;
	for (let i = 0; i < 50 && open === 0; i++) {
		open = await relays();
		if (open === 0) await new Promise((r) => setTimeout(r, 200));
	}
	check("the forwarded connection has its relay in the agent's container", open >= 1, open);
	await m.close("smoke-agent", "smoke-w1", b.id);
	let left0 = open;
	const t1 = Date.now();
	for (let i = 0; i < 60 && left0 > 0; i++) {
		await new Promise((r) => setTimeout(r, 250));
		left0 = await relays();
	}
	check(`0 relays left after closing the browser (${Date.now() - t1} ms)`, left0 === 0, left0);

	phase("a new backend process removes every browser (0 leftovers)");
	const reborn = newManager();
	await reborn.removeAll();
	const left = await docker.listContainers({
		all: true,
		filters: { label: [`${BROWSER_LABELS.kind}=1`] },
	});
	check(
		"0 browser containers left",
		left.length === 0,
		left.map((x) => x.Names),
	);
}

main()
	.catch((err) => {
		failures++;
		console.error(`  FAIL: ${(err as Error).stack ?? err}`);
	})
	.finally(async () => {
		// Whatever happened, leave nothing behind.
		await newManager()
			.removeAll()
			.catch(() => undefined);
		console.log(failures === 0 ? "\nbrowser smoke: PASS" : `\nbrowser smoke: ${failures} FAIL`);
		process.exit(failures === 0 ? 0 : 1);
	});
