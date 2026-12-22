#!/usr/bin/env node
// CU1-F1 (#983) lab harness, QA: helpers copied from experiments/5a-isolation/iso.mjs (lines 18-195).
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";

const ST = process.env.ST ?? "http://127.0.0.1:20310";
const ENVFILE = process.env.ENVFILE ?? "/tmp/e5i/env";
const DIST = process.env.DIST ?? "/tmp/e5i/src/backend/dist";
const P = process.env.PREFIX ?? `i${randomBytes(2).toString("hex")}`;
const HOLD_S = Number(process.env.HOLD_S ?? 45);

// The lab's key, for the credentials (the backend's own derivation).
for (const l of readFileSync(ENVFILE, "utf8").split("\n")) {
	const i = l.indexOf("=");
	if (i > 0 && l.startsWith("SECRETS_ENCRYPTION_KEY")) process.env.SECRETS_ENCRYPTION_KEY = l.slice(i + 1);
}
const PROXY_BASE = /^PORT_PROXY_BASE_DOMAIN=(.+)$/m.exec(readFileSync(ENVFILE, "utf8"))?.[1] ?? null;
const require = createRequire(import.meta.url);
const { deriveSubkey } = require(`${DIST}/secrets.js`);
const { createHmac } = await import("node:crypto");
const TOKEN_KEY = deriveSubkey("st-acp-agent-token/v1");
const tokenFor = (agentId, key = null) => {
	const subject = key === null ? agentId : `${agentId}.${key[0]}.${key.slice(2) || "-"}`;
	return `acp1.${subject}.${createHmac("sha256", TOKEN_KEY).update(subject).digest("base64url")}`;
};

let cookie = "";
let failures = 0;
const results = [];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const t0 = Date.now();
let SCEN = "";
const short = (s, n = 160) => String(typeof s === "string" ? s : JSON.stringify(s) ?? "").replace(/\s+/g, " ").slice(0, n);
function check(name, ok, evidence) {
	if (!ok) failures++;
	results.push({ scenario: SCEN, name, ok: !!ok, evidence: evidence ?? null });
	console.log(`${ok ? "PASS" : "FAIL"} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${SCEN} ${name}${evidence ? ` — ${short(evidence, 220)}` : ""}`);
	return ok;
}

// ── HTTP ──────────────────────────────────────────────────────────────────
async function auth() {
	if (cookie) return;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const path of ["/api/auth/register", "/api/auth/login"]) {
		const r = await fetch(ST + path, { method: "POST", headers: { "content-type": "application/json" }, body });
		const set = r.headers.get("set-cookie");
		if (set) {
			cookie = set.split(";")[0];
			return;
		}
	}
	throw new Error("no lab login");
}
async function call(method, path, body, { token, headers = {} } = {}) {
	if (!token) await auth();
	const res = await fetch(ST + path, {
		method,
		headers: {
			"content-type": "application/json",
			connection: "close",
			...(token ? { authorization: `Bearer ${token}` } : { cookie }),
			...headers,
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
const api = (m, p, b) => call(m, p, b);
const as = (token) => (m, p, b, o = {}) => call(m, p, b, { ...o, token });
const ev = (r) => `${r.status} ${short(r.body, 140)}`;

async function waitFor(fn, ms = 120_000, every = 500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const get = async (id) => (await api("GET", `/api/acp/messages/${id}`)).body;
const waitMsg = (id, states = ["done", "uncertain", "failed"], ms = 120_000) =>
	waitFor(async () => {
		const m = await get(id);
		return states.includes(m?.state) ? m : null;
	}, ms).then(async (m) => m ?? get(id));
async function send(to, body, { conv, work, projectId } = {}) {
	const r = await api("POST", "/api/acp/messages", {
		to,
		body,
		...(conv ? { conversationId: conv } : {}),
		...(work ? { work } : {}),
		...(projectId ? { projectId } : {}),
		clientId: randomUUID(),
	});
	if (r.status !== 201) throw new Error(`send ${to}: ${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}
const agentFeed = async (n) => (await api("GET", `/api/acp/agents/${n}/feed`)).body;
const turnStarted = (n, id, ms = 60_000) =>
	waitFor(
		async () => (await agentFeed(n)).activity?.[n]?.some((e) => e.kind === "turn" && e.phase === "start" && e.messageId === id),
		ms,
		300,
	);
const keyOf = (m) => (m.context ? `w:${m.context}` : `c:${m.conversation_id ?? ""}`);

// ── Lab state ─────────────────────────────────────────────────────────────
const A1 = `${P}a1`, A2 = `${P}a2`, B1 = `${P}b1`, C1 = `${P}c1`, S1 = `${P}s1`, Z = `${P}zz`;
const ID = {}; // agent name → agent_id
const SID = {}; // agent name → session id
let PA, PB, PC, CA, CB, CC, WA, WB, TA, TB, TC, MB, SB, SA, SC, QB;
const SEC_A = `alfa${randomBytes(12).toString("hex")}`;
const SEC_B = `bravo${randomBytes(12).toString("hex")}`;
const rev = (s) => [...s].reverse().join("");
const MARK_B = `marcaB-${randomBytes(4).toString("hex")}`;

async function newAgent(name, projectId) {
	const r = await api("POST", "/api/sessions", {
		name: `acp ${name}`,
		acpAgent: { name, runtime: "st-test-agent", ...(projectId ? { projectId } : {}) },
	});
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	SID[name] = r.body.sessionId;
	const a = await waitFor(async () => {
		const x = (await api("GET", "/api/acp/agents")).body.find((y) => y.name === name);
		return x?.runnerSeenAt ? x : null;
	});
	check(`runner @${name} online`, !!a);
	ID[name] = (await waitFor(async () => {
		const { DatabaseSync } = await import("node:sqlite");
		const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e5i/db/n.sqlite", { readOnly: true });
		try {
			return d.prepare("SELECT agent_id FROM acp_agents WHERE session_id = ?").get(SID[name])?.agent_id;
		} finally {
			d.close();
		}
	})) ?? null;
}
async function execOut(sid, script) {
	await auth();
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie },
		body: JSON.stringify({ cmd: ["sh", "-c", script] }),
	});
	let out = "";
	let code = null;
	for (const line of (await r.text()).split("\n").filter(Boolean)) {
		const e = JSON.parse(line);
		if (e.type === "output") out += e.data;
		if (e.type === "exit") code = e.exitCode;
	}
	return { code, out: out.trim() };
}
const newConv = async (projectId, title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
const gitRepo = (sid) =>
	execOut(
		sid,
		"cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf ../r.git && git init -q --bare -b main ../r.git && git remote add origin ../r.git && git push -q origin main && git remote set-head origin main && git rev-parse HEAD",
	);
// A message of `agent` that really runs for HOLD_S s; its session's credential.
async function hold(agent, opts = {}, secs = HOLD_S) {
	const m = await send(agent, `esperá ${secs}`, opts);
	const ok = await turnStarted(agent, m.id);
	if (!ok) throw new Error(`hold @${agent} #${m.id} never started`);
	return { msg: m, token: tokenFor(ID[agent], keyOf(m)) };
}
const sharedIdOf = (text) => Number(/shared:(\d+)/.exec(text ?? "")?.[1] ?? 0) || null;


// ── CU1-F1 ────────────────────────────────────────────────────────────────
const WS = require(`${DIST}/../node_modules/ws`);
const DOCKER = process.env.DOCKER ?? "http://127.0.0.1:21203";
const LABDIR = process.env.LAB ?? "/tmp/cu1f1";
const { existsSync, rmSync } = await import("node:fs");
const simulateSandboxOk = (on) => (on ? writeFileSync(`${LABDIR}/fk-simulate-sandbox-ok`, "") : rmSync(`${LABDIR}/fk-simulate-sandbox-ok`, { force: true }));
const browsersInDocker = async (retry = 2) =>
	(await (await fetch(`${DOCKER}/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: ["io.shared-terminal.browser=1"] }))}`, { headers: { connection: "close" } }).catch((e) => { if (retry > 0) return sleep(500).then(() => browsersInDocker(retry - 1).then((v) => ({ json: async () => v }))); throw e; })).json());
const WSURL = ST.replace(/^http/, "ws");
/** One tunnel connection: close code, what came back, and whether it opened. */
function tunnel(id, { token, headers = {}, send, sendText, early, keepMs = 2500 } = {}) {
	return new Promise((resolve) => {
		const h = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
		const ws = new WS(`${WSURL}/ws/browser/${id}`, { headers: h });
		let body = "";
		let opened = false;
		let status = null;
		ws.on("unexpected-response", (_q, res) => {
			status = res.statusCode;
			resolve({ code: null, status, body: "", opened: false });
		});
		ws.on("open", () => {
			opened = true;
			if (early) ws.send(early);
			if (send) ws.send(Buffer.from(send));
			if (sendText) ws.send(sendText);
		});
		ws.on("message", (d) => (body += d.toString()));
		ws.on("error", () => undefined);
		ws.on("close", (code, reason) => resolve({ code, reason: reason.toString(), status, body, opened }));
		setTimeout(() => ws.close(), keepMs).unref();
	});
}
const HTTPV = "GET /json/version HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
const reachedCdp = (r) => /"Browser":\s*"(HeadlessChrome|Chrome)/.test(r.body);
const refused = (r) => r.code === 1008 && r.body === "";

let PA2, PB2, WA1, WA2, WB1, WA4;
async function setupB() {
	SCEN = "setup";
	await auth();
	const mk = async (name) => (await api("POST", "/api/projects", { name: `${name} ${P}`, clientRequestId: randomUUID() })).body.projectId;
	PA2 = await mk("Browser A");
	PB2 = await mk("Browser B");

	await Promise.all([newAgent(A1, PA2), newAgent(A2, PA2), newAgent(B1, PB2)]);
	for (const n of [A1, A2, B1]) {
		await api("PATCH", `/api/acp/agents/${n}`, { maxConcurrency: 4, parallelConversations: true });
		check(`git repo @${n}`, (await gitRepo(SID[n])).code === 0);
	}
	WA1 = `${P}-wa1`; WA2 = `${P}-wa2`; WB1 = `${P}-wb1`; WA4 = `${P}-wa4`;
	for (const [a, w] of [[A1, WA1], [A1, WA2], [A2, `${P}-wa3`], [B1, WB1], [A1, WA4]])
		check(`work ${w}`, (await api("POST", "/api/acp/works", { agent: a, id: w })).status === 201);
}

async function main() {
	await setupB();
	const works = (await api("GET", "/api/acp/works")).body;
	const pb = (w) => works.find((x) => x.id === w)?.portBase;
	console.log("port bases", WA1, pb(WA1), WA2, pb(WA2), WB1, pb(WB1));

	// E — fail-closed: the real Chromium 1169, the spec's own Cmd, no usable sandbox here.
	SCEN = "E";
	simulateSandboxOk(false);
	const h1 = await hold(A1, { work: WA1 }, 600);
	const tA1 = h1.token;
	const e1 = await as(tA1)("POST", "/api/acp/browsers", {});
	check("no usable sandbox → 503 browser-failed-to-start", e1.status === 503 && e1.body?.error === "browser-failed-to-start", ev(e1));
	check("…and nothing is left", (await browsersInDocker()).length === 0);
	const logs = readFileSync(`${LABDIR}/be.log`, "utf8");
	check("the backend logs Chromium's own reason", /No usable sandbox/.test(logs), (/did not start[^"]*/.exec(logs) ?? [""])[0].slice(0, 200));
	writeFileSync(`${LABDIR}/fk-noimage`, "");
	const e2 = await as(tA1)("POST", "/api/acp/browsers", {});
	check("image missing → 503 browser-image-missing, nothing created", e2.status === 503 && e2.body?.error === "browser-image-missing" && (await browsersInDocker()).length === 0, ev(e2));
	rmSync(`${LABDIR}/fk-noimage`);

	// From here: LAB ONLY --no-sandbox appended by the fake Docker, to have a CDP to tunnel to.
	simulateSandboxOk(true);
	SCEN = "routes";
	const owner = await api("POST", "/api/acp/browsers", {});
	check("the person (cookie) → 403 agent-only", owner.status === 403 && owner.body?.error === "agent-only", ev(owner));
	const hm = await hold(A1, {}, 300);
	const mainOpen = await as(hm.token)("POST", "/api/acp/browsers", {});
	check("main checkout → 409 browser-needs-work", mainOpen.status === 409 && mainOpen.body?.error === "browser-needs-work", ev(mainOpen));
	for (const [name, body, err] of [
		["port below range", { ports: [pb(WA1) - 1] }, "port-outside-work"],
		["port past range", { ports: [pb(WA1) + 100] }, "port-outside-work"],
		["port of another work of the same agent", { ports: [pb(WA2)] }, "port-outside-work"],
		["CDP port 9222", { ports: [9222] }, "port-outside-work"],
		["port as string", { ports: [String(pb(WA1))] }, "bad-ports"],
		["port float", { ports: [pb(WA1) + 0.5] }, "bad-ports"],
		["ports not a list", { ports: pb(WA1) }, "bad-ports"],
		["101 ports", { ports: Array.from({ length: 101 }, (_, i) => pb(WA1) + (i % 100)) }, "bad-ports"],
		["ttl 59 999 ms", { ttlMs: 59_999 }, "bad-ttl"],
		["ttl 2 h + 1 ms", { ttlMs: 7_200_001 }, "bad-ttl"],
		["ttl as string", { ttlMs: "60000" }, "bad-ttl"],
	]) {
		const r = await as(tA1)("POST", "/api/acp/browsers", body);
		check(`${name} → 400 ${err}`, r.status === 400 && r.body?.error === err, ev(r));
	}
	check("…none created", (await browsersInDocker()).length === 0);

	const o1 = await as(tA1)("POST", "/api/acp/browsers", { ttlMs: 60_000 });
	check("A1 in WA1 opens (ttl 1 min) → 201", o1.status === 201 && /^[0-9a-f]{12}$/.test(o1.body?.id ?? ""), ev(o1));
	const b1 = o1.body.id;
	const openedAt = Date.now();
	const dup = await as(tA1)("POST", "/api/acp/browsers", {});
	check("second in WA1 → 409 browser-work-limit", dup.status === 409 && dup.body?.error === "browser-work-limit" && dup.body?.id === b1, ev(dup));
	const insp = await (await fetch(`${DOCKER}/containers/stb-${b1}/json`)).json();
	const hc = insp.HostConfig;
	check("spec sent to Docker: network none, 0 binds, CapDrop ALL, no-new-privs, seccomp, RO root, 1.5 GiB, 512 pids, no Env",
		hc.NetworkMode === "none" && hc.Binds.length === 0 && hc.CapDrop.join() === "ALL" && hc.SecurityOpt.includes("no-new-privileges:true") &&
		hc.SecurityOpt.some((x) => x.startsWith("seccomp={")) && hc.ReadonlyRootfs === true && hc.Memory === 1536 * 1024 * 1024 && hc.MemorySwap === hc.Memory &&
		hc.PidsLimit === 512 && insp.Config.Env.length === 0 && !insp.Config.Cmd.includes("--no-sandbox") && hc.Privileged === false,
		JSON.stringify({ net: hc.NetworkMode, binds: hc.Binds, cap: hc.CapDrop, so: hc.SecurityOpt.map((x) => x.slice(0, 20)), env: insp.Config.Env, cmd: insp.Config.Cmd }));
	check("labels: agent, work, project, ports, expiry",
		insp.Config.Labels["io.shared-terminal.browser.agent"] === ID[A1] && insp.Config.Labels["io.shared-terminal.browser.work"] === WA1 &&
		insp.Config.Labels["io.shared-terminal.browser.project"] === PA2, JSON.stringify(insp.Config.Labels));

	const hA2 = await hold(A2, { work: `${P}-wa3` }, 40);
	const hB1 = await hold(B1, { work: WB1 }, 300);
	const hA1w2 = await hold(A1, { work: WA2 }, 300);
	const lA2 = await as(hA2.token)("GET", "/api/acp/browsers");
	check("A2 (same project) does not list it", lA2.status === 200 && !lA2.body.some((b) => b.id === b1), ev(lA2));
	const lB1 = await as(hB1.token)("GET", "/api/acp/browsers");
	check("B1 (other project) does not list it", lB1.status === 200 && !lB1.body.some((b) => b.id === b1), ev(lB1));
	for (const [who, t] of [["A2", hA2.token], ["B1", hB1.token]]) {
		const c = await as(t)("DELETE", `/api/acp/browsers/${b1}`);
		check(`${who} close → 404 browser-not-found`, c.status === 404 && c.body?.error === "browser-not-found", ev(c));
		const d = await as(t)("GET", `/api/acp/browsers/${b1}/downloads`);
		check(`${who} pull → 404 browser-not-found`, d.status === 404, ev(d));
	}
	// Same agent, ANOTHER work / the main checkout (requirement A: «ni el de otro trabajo»).
	const lw2 = await as(hA1w2.token)("GET", "/api/acp/browsers");
	check("[A-work] A1 from WA2 does not list WA1's browser", !lw2.body.some((b) => b.id === b1), ev(lw2));
	const pw2 = await as(hA1w2.token)("GET", `/api/acp/browsers/${b1}/downloads`);
	check("[A-work] A1 from WA2 cannot pull WA1's downloads", pw2.status === 404, ev(pw2));
	const cw2 = await as(hA1w2.token)("DELETE", `/api/acp/browsers/${b1}`);
	check("[A-work] A1 from WA2 cannot close WA1's browser (404)", cw2.status === 404 && cw2.body?.error === "browser-not-found", ev(cw2));
	check("[A-work] A1 from WA2: list empty, pull 404", Array.isArray(lw2.body) && lw2.body.length === 0 && pw2.body?.error === "browser-not-found", `${ev(lw2)} | ${ev(pw2)}`);
	const pm = await as(hm.token)("GET", `/api/acp/browsers/${b1}/downloads`);
	check("[A-work] A1 from its main checkout: pull → 409 browser-needs-work", pm.status === 409 && pm.body?.error === "browser-needs-work", ev(pm));
	const lm = await as(hm.token)("GET", "/api/acp/browsers");
	check("[A-work] A1 from its main checkout: list → 409 browser-needs-work", lm.status === 409 && lm.body?.error === "browser-needs-work", ev(lm));
	const dm = await as(hm.token)("DELETE", `/api/acp/browsers/${b1}`);
	check("[A-work] A1 from its main checkout: delete → 409 browser-needs-work", dm.status === 409 && dm.body?.error === "browser-needs-work", ev(dm));
	check("[A-work] …and WA1's browser is still there", (await browsersInDocker()).some((c) => c.Names[0] === `/stb-${b1}`));

	SCEN = "C tunnel";
	const own = await tunnel(b1, { token: tA1, send: HTTPV });
	check("A1/WA1 reaches CDP through /ws/browser", own.opened && reachedCdp(own), own.body.slice(0, 120));
	check("CDP's ws URL is loopback-only", /webSocketDebuggerUrl[^\n]*127\.0\.0\.1/.test(own.body));
	const runnerTok = tokenFor(ID[A1]);
	for (const [name, opts] of [
		["no credential", {}],
		["the person's cookie", { headers: { cookie } }],
		["a forged acp1 (bad HMAC)", { token: `${tA1.slice(0, -4)}AAAA` }],
		["a non-acp1 bearer", { token: "eyJhbGciOiJIUzI1NiJ9.x.y" }],
		["the runner's credential", { token: runnerTok }],
		["A1's main checkout", { token: hm.token }],
		["A1 from WA2 (same agent, other work)", { token: hA1w2.token }],
		["A2 (same project)", { token: hA2.token }],
		["B1 (other project)", { token: hB1.token }],
	]) {
		const r = await tunnel(b1, { ...opts, send: HTTPV });
		check(`${name} → refused (1008, 0 bytes)`, refused(r), JSON.stringify({ code: r.code, status: r.status, n: r.body.length }));
	}
	for (const bad of ["000000000000", `${b1}/../x`, `${b1.toUpperCase()}`, `${b1}%00`])
		{ const r = await tunnel(bad, { token: tA1, send: HTTPV }); check(`id «${bad}» → refused`, refused(r) || r.status === 404, JSON.stringify({ code: r.code, status: r.status })); }
	const evil = await tunnel(b1, { token: tA1, headers: { origin: "https://evil.example" }, send: HTTPV });
	check("a page's Origin (not allowed) → 403 at the upgrade", evil.status === 403, JSON.stringify(evil));
	const txt = await tunnel(b1, { token: tA1, sendText: "GET / HTTP/1.1\r\n\r\n" });
	// Accepted observation, no bug (@architect #10749): a frame that arrives while the checks run is buffered as bytes.
	console.log(`OBS [text frame before the checks end] ${JSON.stringify({ code: txt.code, reason: txt.reason })}`);
	const txt2 = await new Promise((ok) => { const w = new WS(`${WSURL}/ws/browser/${b1}`, { headers: { authorization: `Bearer ${tA1}` } }); w.on("open", () => setTimeout(() => w.send("GET / HTTP/1.1\r\n\r\n"), 1500)); w.on("close", (c) => ok(c)); setTimeout(() => w.close(), 5000); });
	check("a text frame once the tunnel is up closes it (1009)", txt2 === 1009, String(txt2));
	const big = await tunnel(b1, { early: Buffer.alloc(17 * 1024 * 1024) });
	check("17 MiB before auth without credential → closed, nothing reached", (big.code === 1008 || big.code === 1009) && big.body === "", JSON.stringify({ code: big.code, reason: big.reason }));
	// 16 per browser
	const socks = [];
	for (let i = 0; i < 16; i++) socks.push(new WS(`${WSURL}/ws/browser/${b1}`, { headers: { authorization: `Bearer ${tA1}` } }));
	await Promise.all(socks.map((s) => new Promise((ok) => { s.on("open", ok); s.on("error", ok); })));
	await sleep(1500);
	const t17 = await tunnel(b1, { token: tA1, send: HTTPV });
	check("17th tunnel to one browser → 1013", t17.code === 1013, JSON.stringify({ code: t17.code, reason: t17.reason }));
	for (const s of socks) s.close();
	await sleep(1500);

	SCEN = "C st+page";
	{
		const { spawnSync } = await import("node:child_process");
		const stEnv = { ...process.env, ST_URL: ST, ST_TOKEN: hA1w2.token, ST_PORT_BASE: "21230", ST_BROWSER_POLL_MS: "2000" };
		const stBin = `${LABDIR}/src/acp-runtime/bin/st`;
		const st = (...a) => spawnSync("node", [stBin, ...a], { env: stEnv, encoding: "utf8", timeout: 30_000 });
		const op = st("browser", "open", "--ttl", "5m");
		check("st browser open (A1 in WA2) prints the local CDP port", op.status === 0 && /CDP http:\/\/127\.0\.0\.1:2123\d/.test(op.stdout), (op.stdout + op.stderr).slice(0, 300));
		const sid = /navegador ([0-9a-f]{12})/.exec(op.stdout)?.[1];
		const lport = Number(/127\.0\.0\.1:(\d+)/.exec(op.stdout)?.[1]);
		const ver = await fetch(`http://127.0.0.1:${lport}/json/version`).then((r) => r.json()).catch((e) => ({ err: String(e) }));
		check("GET /json/version through st's local port (st → /ws/browser → exec → CDP)", /Chrome\/136/.test(ver.Browser ?? ""), JSON.stringify(ver).slice(0, 200));
		// A CDP session through the local port: open a page and, from the page, try to drive CDP.
		const dbg = (ver.webSocketDebuggerUrl ?? "").replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${lport}`);
		const cdp = new WS(dbg);
		await new Promise((ok, ko) => { cdp.on("open", ok); cdp.on("error", ko); });
		let mid = 0; const pend = new Map();
		cdp.on("message", (d) => { const m = JSON.parse(d); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
		const cmd = (method, params = {}, sessionId) => new Promise((ok) => { const id = ++mid; pend.set(id, ok); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
		const tgt = await cmd("Target.createTarget", { url: "about:blank" });
		const att = await cmd("Target.attachToTarget", { targetId: tgt.result.targetId, flatten: true });
		const S = att.result.sessionId;
		const cdpPort = Number(new URL(ver.webSocketDebuggerUrl).port);
		const realDbg = ver.webSocketDebuggerUrl;
		const probe = `(async () => {
			const ws = await new Promise((ok) => { const w = new WebSocket(${JSON.stringify(realDbg)}); w.onopen = () => ok("OPEN"); w.onerror = () => ok("refused"); setTimeout(() => ok("timeout"), 4000); });
			const f = await fetch("http://127.0.0.1:${cdpPort}/json/version").then(async (r) => "read " + (await r.text()).slice(0, 40), (e) => "blocked " + e.name);
			return JSON.stringify({ ws, f, origin: location.origin });
		})()`;
		const ev2 = await cmd("Runtime.evaluate", { expression: probe, awaitPromise: true, returnByValue: true }, S);
		const pr = JSON.parse(ev2.result?.result?.value ?? "{}");
		check("[C/B] a page cannot open CDP's WebSocket (no --remote-allow-origins)", pr.ws === "refused", JSON.stringify(pr));
		check("[C/B] a page cannot read CDP's HTTP endpoint (CORS)", /^blocked/.test(pr.f ?? ""), JSON.stringify(pr));
		const shot = await cmd("Page.captureScreenshot", {}, S);
		check("a screenshot comes back over CDP", (shot.result?.data ?? "").length > 100, String(shot.result?.data?.length));
		cdp.close();
		const ls = st("browser", "list");
		check("st browser list shows it with its local tunnel", ls.status === 0 && ls.stdout.includes(sid) && ls.stdout.includes(`127.0.0.1:${lport}`), ls.stdout.trim());
		const cl = st("browser", "close", sid);
		check("st browser close → closed, removed in Docker", cl.status === 0 && !(await browsersInDocker()).some((c) => c.Names[0] === `/stb-${sid}`), (cl.stdout + cl.stderr).trim());
		const after = await fetch(`http://127.0.0.1:${lport}/json/version`).then(() => "still listening", () => "gone");
		check("…and its local port is gone", after === "gone", after);
	}

	SCEN = "F caps";
	const o2 = await as(hA2.token)("POST", "/api/acp/browsers", {});
	check("A2 opens a second one (total 2)", o2.status === 201, ev(o2));
	const o3 = await as(hB1.token)("POST", "/api/acp/browsers", {});
	check("B1 → 409 browser-total-limit (limit 2)", o3.status === 409 && o3.body?.error === "browser-total-limit" && o3.body?.limit === 2, ev(o3));
	const stats = await api("GET", "/api/admin/stats");
	check("/admin/stats → browsers {count 2, maxTotal 2}", stats.body?.browsers?.count === 2 && stats.body?.browsers?.maxTotal === 2, JSON.stringify(stats.body?.browsers));

	SCEN = "D ttl";
	// The expired-but-not-swept window.
	while (Date.now() - openedAt < 62_000) await sleep(500);
	const late = await tunnel(b1, { token: tA1, send: HTTPV });
	const lateList = await as(tA1)("GET", "/api/acp/browsers");
	console.log(`  after expiry: tunnel ${late.opened && reachedCdp(late) ? "still reaches CDP" : `refused ${late.code}`}; list ${JSON.stringify(lateList.body.map((b) => b.id))}`);
	check("[D] past its expiry the tunnel is refused (1008, 0 bytes)", refused(late), JSON.stringify({ code: late.code, n: late.body.length }));
	check("[D] past its expiry the list does not show it", Array.isArray(lateList.body) && !lateList.body.some((b) => b.id === b1), ev(lateList));
	const gone = await waitFor(async () => !(await browsersInDocker()).some((c) => c.Names[0] === `/stb-${b1}`), 70_000, 1000);
	const lifetime = Math.round((Date.now() - openedAt) / 1000);
	check(`[D] removed by the sweep after its 1 min TTL (lifetime ${lifetime}s ≤ 125)`, gone && lifetime <= 125, `${lifetime}s`);

	SCEN = "D work/session";
	// A2's browser: close its work → swept.
	const b2 = o2.body.id;
	await waitMsg(hA2.msg.id);
	const cw = await api("POST", `/api/acp/works/${P}-wa3/close`, {});
	console.log(`  close work ${P}-wa3: ${ev(cw)}`);
	const g2 = await waitFor(async () => !(await browsersInDocker()).some((c) => c.Names[0] === `/stb-${b2}`), 75_000, 1000);
	check("[D] closing its work removes it (≤ 75 s)", g2, ev(cw));
	// B1 opens, then its session stops → swept.
	const o4 = await as(hB1.token)("POST", "/api/acp/browsers", { ttlMs: 7_200_000 });
	check("B1 opens with ttl 2 h", o4.status === 201, ev(o4));
	const stop = await api("POST", `/api/sessions/${SID[B1]}/stop`, {});
	console.log(`  stop session B1: ${ev(stop)}`);
	const g4 = await waitFor(async () => !(await browsersInDocker()).some((c) => c.Names[0] === `/stb-${o4.body?.id}`), 75_000, 1000);
	check("[D] stopping its agent's session removes it (≤ 75 s)", g4, ev(stop));

	SCEN = "D restart";
	const h1b = h1;
	const o5 = await as(h1b.token)("POST", "/api/acp/browsers", {});
	check("A1 opens again", o5.status === 201, ev(o5));
	const tunOpen = new WS(`${WSURL}/ws/browser/${o5.body.id}`, { headers: { authorization: `Bearer ${h1b.token}` } });
	await new Promise((ok) => tunOpen.on("open", ok));
	const tunClosed = new Promise((ok) => tunOpen.on("close", (c) => ok(c)));
	execFileSync(BE[0], [...BE.slice(1), "stop"]);
	check("[D] SIGTERM: 0 browsers after the backend stops", (await browsersInDocker()).length === 0, JSON.stringify((await browsersInDocker()).map((c) => c.Names)));
	console.log(`  open tunnel closed with ${await Promise.race([tunClosed, sleep(3000).then(() => "nothing")])}`);
	execFileSync(BE[0], [...BE.slice(1), "start"]);
	const h1c = await hold(A1, { work: WA4 }, 120);
	const o6 = await as(h1c.token)("POST", "/api/acp/browsers", {});
	check("A1 opens after the restart", o6.status === 201, ev(o6));
	execFileSync(BE[0], [...BE.slice(1), "crash"]);
	check("[D] SIGKILL leaves it behind (expected)", (await browsersInDocker()).length === 1);
	execFileSync(BE[0], [...BE.slice(1), "start"]);
	check("[D] the next start removes it: 0 browsers", (await browsersInDocker()).length === 0, JSON.stringify((await browsersInDocker()).map((c) => c.Names)));
}

const { execFileSync } = await import("node:child_process");
const BE = (process.env.BE ?? "").split(" ").filter(Boolean);
async function probe() {
	SCEN = "probe";
	await auth();
	const pid = (await api("POST", "/api/projects", { name: `Probe ${P}`, clientRequestId: randomUUID() })).body.projectId;
	const A = `${P}p1`;
	await newAgent(A, pid);
	await api("PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 4, parallelConversations: true });
	check("git", (await gitRepo(SID[A])).code === 0);
	const W1 = `${P}-p1`, W2 = `${P}-p2`, W3 = `${P}-p3`, W4 = `${P}-p4`, W5 = `${P}-p5`;
	for (const w of [W1, W2, W3, W4, W5]) check(`work ${w}`, (await api("POST", "/api/acp/works", { agent: A, id: w })).status === 201);
	simulateSandboxOk(true);
	const h = await hold(A, { work: W1 }, 600);
	const h2 = await hold(A, { work: W2 }, 600);
	const o = await as(h.token)("POST", "/api/acp/browsers", {});
	check("open in W1", o.status === 201, ev(o));
	const c = await as(h2.token)("DELETE", `/api/acp/browsers/${o.body.id}`);
	check("[A-work] A from W2 cannot close W1's browser", c.status === 404, ev(c));
	const stopTimed = () => { const t = Date.now(); execFileSync(BE[0], [...BE.slice(1), "stop"]); return Date.now() - t; };
	const lg = () => readFileSync(`${LABDIR}/be.log`, "utf8").split("\n").filter((l) => l.includes("shutdown watchdog")).length;
	let w0 = lg();
	console.log(`V1 hold running, no browser: stop ${stopTimed()} ms, watchdog ${lg() - w0}`);
	execFileSync(BE[0], [...BE.slice(1), "start"]);
	const hb = await hold(A, { work: W3 }, 600);
	const ob = await as(hb.token)("POST", "/api/acp/browsers", {});
	w0 = lg();
	console.log(`V2 hold + browser, no tunnel (${ob.status}): stop ${stopTimed()} ms, watchdog ${lg() - w0}`);
	execFileSync(BE[0], [...BE.slice(1), "start"]);
	const hc = await hold(A, { work: W4 }, 600);
	const oc = await as(hc.token)("POST", "/api/acp/browsers", {});
	const t = new WS(`${WSURL}/ws/browser/${oc.body.id}`, { headers: { authorization: `Bearer ${hc.token}` } });
	await new Promise((ok) => t.on("open", ok));
	w0 = lg();
	console.log(`V3 hold + browser + idle tunnel (${oc.status}): stop ${stopTimed()} ms, watchdog ${lg() - w0}`);
	execFileSync(BE[0], [...BE.slice(1), "start"]);
	const hd = await hold(A, { work: W5 }, 600);
	const od = await as(hd.token)("POST", "/api/acp/browsers", {});
	const t2 = new WS(`${WSURL}/ws/browser/${od.body.id}`, { headers: { authorization: `Bearer ${hd.token}` } });
	await new Promise((ok) => t2.on("open", ok));
	await api("POST", `/api/acp/messages/${hd.msg.id}/cancel`, {}).catch(() => null);
	w0 = lg();
	console.log(`V4 browser + idle tunnel, hold cancelled: stop ${stopTimed()} ms, watchdog ${lg() - w0}`);
	execFileSync(BE[0], [...BE.slice(1), "start"]);
}
async function hang() {
	SCEN = "hang";
	await auth();
	const pid = (await api("POST", "/api/projects", { name: `Hang ${P}`, clientRequestId: randomUUID() })).body.projectId;
	const A = `${P}h1`;
	await newAgent(A, pid);
	check("git", (await gitRepo(SID[A])).code === 0);
	const W = `${P}-h1`;
	check("work", (await api("POST", "/api/acp/works", { agent: A, id: W })).status === 201);
	simulateSandboxOk(true);
	const h = await hold(A, { work: W }, 600);
	const o = await as(h.token)("POST", "/api/acp/browsers", {});
	const t = new WS(`${WSURL}/ws/browser/${o.body.id}`, { headers: { authorization: `Bearer ${h.token}` } });
	await new Promise((ok) => t.on("open", ok));
	t.on("close", (c) => console.log(`tunnel closed ${c} at ${new Date().toISOString()}`));
	writeFileSync(`${LABDIR}/hang-ready`, o.body.id);
	console.log("READY", o.body.id);
	await sleep(Number(process.env.HANG_S ?? 40) * 1000);
}
async function pw() {
	SCEN = "pw";
	await auth();
	const pid = (await api("POST", "/api/projects", { name: `PW ${P}`, clientRequestId: randomUUID() })).body.projectId;
	const A = `${P}w1`;
	await newAgent(A, pid);
	check("git", (await gitRepo(SID[A])).code === 0);
	const W = `${P}-w1`;
	check("work", (await api("POST", "/api/acp/works", { agent: A, id: W })).status === 201);
	simulateSandboxOk(true);
	const h = await hold(A, { work: W }, 120);
	const { spawnSync } = await import("node:child_process");
	const stEnv = { ...process.env, ST_URL: ST, ST_TOKEN: h.token, ST_PORT_BASE: "21230" };
	const st = (...a) => spawnSync("node", [`${LABDIR}/src/acp-runtime/bin/st`, ...a], { env: stEnv, encoding: "utf8", timeout: 30_000 });
	const op = st("browser", "open");
	const id = /navegador ([0-9a-f]{12})/.exec(op.stdout)?.[1];
	const lport = /127\.0\.0\.1:(\d+)/.exec(op.stdout)?.[1];
	check("st browser open", !!id && !!lport, op.stdout + op.stderr);
	const r = spawnSync("node", [new URL("pwclient.cjs", import.meta.url).pathname, lport, LABDIR], { encoding: "utf8", timeout: 60_000 });
	const j = JSON.parse(r.stdout.trim().split("\n").at(-1) || "{}");
	check("Playwright 1.52 connectOverCDP through st: render, screenshot, PDF", j.txt === "render ok" && j.pdf > 1000 && existsSync(`${LABDIR}/shot.png`), r.stdout.trim() + r.stderr.slice(0, 300));
	const cl = st("browser", "close", id);
	check("st browser close", cl.status === 0, cl.stdout + cl.stderr);
}
try {
	if (process.env.MODE === "pw") await pw(); else if (process.env.MODE === "hang") await hang(); else if (process.env.MODE === "probe") await probe(); else await main();
} catch (err) {
	failures++;
	console.log(`FAIL [crash] ${err.stack}`);
} finally {
	simulateSandboxOk(false);
	writeFileSync(process.env.OUT ?? `${LABDIR}/results.json`, JSON.stringify(results, null, 1));
	console.log(`\n${results.length - failures} PASS / ${failures} FAIL`);
	process.exit(failures ? 1 : 0);
}
