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
import { BrowserManager, dockerodeBrowserDocker } from "./manager.js";
import { BROWSER_LABELS, type BrowserOwner, CDP_PORT } from "./spec.js";
import { BrowserTunnel, dockerExecPipe } from "./tunnel.js";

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

const newManager = (maxTotal = 2) =>
	new BrowserManager({
		docker: dockerodeBrowserDocker(docker),
		maxTotal,
		workActive: async () => true,
		sessionRunning: async () => true,
	});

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
}

async function main(): Promise<void> {
	const m = newManager();

	phase("open: Chromium starts with its sandbox (fail-closed otherwise)");
	const t0 = Date.now();
	const b = await m.open(owner("smoke-w1"), [20601], 10 * 60_000);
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
	check("labelled with its owner and ports", info.Config.Labels[BROWSER_LABELS.ports] === "20601");

	phase("control tunnel (design final §4.1): only that agent and that work reach CDP");
	await tunnelChecks(m, b.id);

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
		!(await m.list("smoke-agent")).some((x) => x.id === second.id),
	);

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
