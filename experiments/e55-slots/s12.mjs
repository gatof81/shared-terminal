#!/usr/bin/env node
// Etapa 5.5 S12 (#305): slots, queues, works and external waits together, against a lab
// Shared Terminal (5d-sim/local/lab.sh: fake Docker, simulated GitHub, the deterministic
// test agent). Blocks B (waits × slots), C (works and worktrees), D (message states),
// E (waitReason against what the claim does). Block A is experiments/4.5/e45.mjs.
//
//   eval "export $(LAB=/tmp/e55s PORT_BASE=20400 ../5d-sim/local/lab.sh env)"
//   RESULTS=/tmp/e55s/s12.json node --no-warnings s12.mjs [B1 C3 …]   (no args = all)
//
// Every check reads its evidence from somewhere else than the call that acted: the
// database file (read-only), the processes in /proc (the fake containers share this host),
// git inside the session (exec API), the runner's and the test agent's own files, the log.
import { createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20410";
const GH = process.env.GH ?? "http://127.0.0.1:20401";
const LAB = process.env.LAB ?? "/tmp/e55s";
const DB_PATH = process.env.DB_PATH ?? `${LAB}/db/n.sqlite`;
const ENVFILE = process.env.ENVFILE ?? `${LAB}/env`;
const LABSH = new URL("../5d-sim/local/lab.sh", import.meta.url).pathname;
const P = process.env.PREFIX ?? `s${randomBytes(2).toString("hex")}`;
const ONLY = process.argv.slice(2);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const short = (s, n = 200) => String(typeof s === "string" ? s : (JSON.stringify(s) ?? "")).replace(/\s+/g, " ").slice(0, n);
const t0 = Date.now();

let cookie = "";
let failures = 0;
let SCEN = "";
const results = [];
function check(name, ok, evidence) {
	const line = `${ok ? "PASS" : "FAIL"} [${Math.round((Date.now() - t0) / 1000)}s] ${SCEN}: ${name}${evidence === undefined ? "" : ` — ${short(evidence, 400)}`}`;
	console.log(line);
	if (!ok) failures++;
	results.push({ scen: SCEN, name, ok, evidence });
	return ok;
}
/** A measured fact or an observed behaviour that is not a pass/fail. */
function note(name, evidence) {
	console.log(`NOTE [${Math.round((Date.now() - t0) / 1000)}s] ${SCEN}: ${name}${evidence === undefined ? "" : ` — ${short(evidence, 600)}`}`);
	results.push({ scen: SCEN, name, note: true, evidence });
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
async function raw(method, path, body, headers = {}) {
	const res = await fetch(ST + path, { method, headers: { "content-type": "application/json", ...headers }, body });
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text, headers: res.headers };
}
async function api(method, path, body) {
	await auth();
	return raw(method, path, body === undefined ? undefined : JSON.stringify(body), { cookie });
}
const ev = (r) => `${r.status} ${short(r.body, 200)}`;
async function gh(path, body) {
	const r = await fetch(GH + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
	if (!r.ok) throw new Error(`ghsim ${path}: ${r.status} ${await r.text()}`);
}
async function until(fn, ms = 60_000, every = 200) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}

// ── Database (read-only evidence) ─────────────────────────────────────────
function q(sql, ...params) {
	const d = new DatabaseSync(DB_PATH, { readOnly: true });
	try {
		d.exec("PRAGMA busy_timeout = 5000");
		return d.prepare(sql).all(...params);
	} finally {
		d.close();
	}
}
const row = (id) => q("SELECT * FROM agent_messages WHERE id = ?", id)[0];
const waitRow = (id) => q("SELECT * FROM external_waits WHERE id = ?", id)[0];
const waitOfMsg = (msgId) => q("SELECT * FROM external_waits WHERE message_id = ? ORDER BY id DESC", msgId)[0];
const deliveries = (waitId) => q("SELECT * FROM agent_messages WHERE wait_id = ? ORDER BY id", waitId);
const ms = (iso) => (iso ? Date.parse(iso) : Number.NaN);
const TERMINAL = ["done", "uncertain", "failed"];
const msgDone = (id, t = 90_000) => until(async () => (TERMINAL.includes(row(id)?.state) ? row(id) : null), t);
const msgState = (id, state, t = 30_000) => until(async () => (row(id)?.state === state ? row(id) : null), t);
const waitSettled = (id, t = 30_000) =>
	until(async () => {
		const w = waitRow(id);
		return w && w.state !== "open" && (w.delivery !== null || w.state === "cancelled") ? w : null;
	}, t);
/** The test agent's session counter in an answer: «sesión ACP: N mensajes». */
const counter = (m) => Number(/sesión ACP: (\d+) mensajes/.exec(m?.result_text ?? "")?.[1] ?? Number.NaN);
const overlap = (a, b) => ms(a.started_at) < ms(b.finished_at) && ms(b.started_at) < ms(a.finished_at);
const span = (m) => `#${m.id} ${m.started_at?.slice(11, 23)}–${m.finished_at?.slice(11, 23)} s${m.slot}`;

// ── Lab state ─────────────────────────────────────────────────────────────
const REPO = "st-lab/s12";
const TOKEN = `ghs_s12${randomBytes(12).toString("hex")}`;
const APP = 15368;
const REQUIRED = [
	{ context: "Backend", app_id: APP },
	{ context: "Frontend", app_id: APP },
];
const runCheck = (name, status, conclusion = null) => ({ type: "check", name, status, conclusion, appId: APP, databaseId: 1000 + Math.floor(Math.random() * 1e6), isRequired: REQUIRED.some((r) => r.context === name) });
const pendingChecks = () => [runCheck("Backend", "IN_PROGRESS"), runCheck("Frontend", "QUEUED")];
const greenChecks = () => [runCheck("Backend", "COMPLETED", "SUCCESS"), runCheck("Frontend", "COMPLETED", "SUCCESS")];
let prN = 500;
const sha = () => randomBytes(20).toString("hex");
async function pr(n, head, contexts) {
	await gh("/_sim/pr", { repo: REPO, n, head });
	if (contexts) await gh("/_sim/checks", { repo: REPO, n, contexts });
}
const X = `${P}x`; // 2 slots, parallel conversations
const Y = `${P}y`; // 1 slot
const Z = `${P}z`; // 3 slots, works
const SID = {};
const AID = {};
let PA;
let C1, C2, C3, C4;

async function newAgent(name, projectId, slots, parallel) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId } });
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	SID[name] = r.body.sessionId;
	const a = await until(async () => {
		const x = (await api("GET", "/api/acp/agents")).body.find((y) => y.name === name);
		return x?.runnerSeenAt ? x : null;
	}, 90_000);
	if (!a) throw new Error(`runner @${name} never online`);
	const p = await api("PATCH", `/api/acp/agents/${name}`, { maxConcurrency: slots, parallelConversations: parallel });
	if (p.status !== 200) throw new Error(`patch ${name}: ${ev(p)}`);
	AID[name] = q("SELECT agent_id FROM acp_agents WHERE name = ?", name)[0].agent_id;
	// every slot's runner up (its pid file / a claim seen): give the new slots a moment
	await until(async () => procs().filter((x) => x.agent === name && x.kind === "runner").length >= slots, 30_000);
}
const newConv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: PA, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
async function send(to, body, { conv, work, task, clientId, attachments, team } = {}) {
	const r = await api("POST", "/api/acp/messages", {
		...(to ? { to } : {}),
		body,
		...(conv ? { conversationId: conv } : {}),
		...(work ? { work } : {}),
		...(task ? { task } : {}),
		...(attachments ? { attachments } : {}),
		...(team ? { team: true } : {}),
		clientId: clientId ?? randomUUID(),
	});
	if (r.status !== 201 && r.status !== 200) throw new Error(`send ${to}: ${ev(r)}`);
	return Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body);
}
/** «esperá N» and the row once it runs. */
async function busy(to, secs, opts = {}) {
	const m = await send(to, `esperá ${secs}`, opts);
	return (await msgState(m.id, "running", 30_000)) ?? row(m.id);
}
async function st(agent, args, opts = {}) {
	const m = await send(agent, `st: ${args}`, opts);
	const done = await msgDone(m.id, 90_000);
	const text = done?.result_text ?? "";
	return { msg: m, done, text, code: Number(/→ exit (\d+)/.exec(text)?.[1] ?? -1) };
}
async function declare(agent, what, opts = {}) {
	const r = await st(agent, `wait ${what}`, opts);
	return { ...r, wait: waitOfMsg(r.msg.id) };
}
const task = async (body) => {
	const r = await api("POST", "/api/acp/tasks", body);
	if (r.status !== 201 && r.status !== 200) throw new Error(`task: ${ev(r)}`);
	return r.body.task ?? r.body;
};
const taskRow = (id) => q("SELECT * FROM tasks WHERE id = ?", id)[0];
const patchTask = async (id, body) => api("PATCH", `/api/acp/tasks/${id}`, { version: taskRow(id).version, ...body });
const lab = (...args) => execFileSync("bash", [LABSH, ...args], { env: { ...process.env, LAB }, stdio: ["ignore", "pipe", "pipe"] }).toString();
async function restartBackend(mode = "stop", between = null) {
	lab("be", mode);
	if (between) await between();
	lab("be", "start");
	cookie = "";
	await sleep(1500);
}
async function execOut(sid, script) {
	await auth();
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ cmd: ["sh", "-c", script] }) });
	let out = "";
	let code = null;
	for (const line of (await r.text()).split("\n").filter(Boolean)) {
		const e = JSON.parse(line);
		if (e.type === "output") out += e.data;
		if (e.type === "exit") code = e.exitCode;
	}
	return { code, out: out.trim() };
}
const WS = "/home/developer/workspace";
const gitRepo = (sid) =>
	execOut(sid, `cd ${WS} && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf ../r.git && git init -q --bare -b main ../r.git && git remote add origin "$(cd .. && pwd)/r.git" && git push -q origin main && git remote set-head origin main && git config user.name t && git config user.email t@t && git rev-parse HEAD`);
async function newWork(agent, id) {
	const mk = await api("POST", "/api/acp/works", { agent, id });
	if (mk.status !== 201 && mk.status !== 200) throw new Error(`work ${id}: ${ev(mk)}`);
	const ok = await until(async () => q("SELECT state FROM agent_works WHERE id = ?", id)[0]?.state === "active", 60_000);
	if (!ok) throw new Error(`work ${id} never active`);
	return id;
}
const workRow = (id) => q("SELECT * FROM agent_works WHERE id = ?", id)[0];

// ── Processes of the lab's fake containers (they share this host's /proc) ──
function procs() {
	const out = [];
	for (const p of readdirSync("/proc")) {
		if (!/^\d+$/.test(p)) continue;
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			const agent = env.find((e) => e.startsWith("ST_AGENT="))?.slice(9);
			if (!agent) continue;
			const cmd = readFileSync(`/proc/${p}/cmdline`, "latin1").split("\0").filter(Boolean).join(" ");
			const kind = /runner\.mjs( \d)?$/.test(cmd) ? "runner" : /test-agent\.mjs/.test(cmd) ? "adapter" : "other";
			const stat = readFileSync(`/proc/${p}/stat`, "latin1");
			const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			const work = env.find((e) => e.startsWith("ST_WORK="))?.slice(8) ?? null;
			let cwd = null;
			try {
				cwd = execFileSync("readlink", [`/proc/${p}/cwd`]).toString().trim();
			} catch {}
			out.push({ pid: Number(p), ppid: Number(f[1]), pgid: Number(f[2]), sid: Number(f[3]), agent, kind, cmd, work, cwd, slot: Number(/runner\.mjs (\d)$/.exec(cmd)?.[1] ?? (kind === "runner" ? 1 : 0)) });
		} catch {}
	}
	return out;
}
function kill(pids, sig = "SIGKILL") {
	for (const p of pids)
		try {
			process.kill(p, sig);
		} catch {}
	return pids;
}

// ── The runner's own credential (recomputed: HMAC of a subkey of SECRETS_ENCRYPTION_KEY) ──
function runnerToken(agentId) {
	const key = /^SECRETS_ENCRYPTION_KEY=(.*)$/m.exec(readFileSync(ENVFILE, "utf8"))[1].trim();
	const sub = Buffer.from(hkdfSync("sha256", Buffer.from(key, "base64"), Buffer.alloc(0), "st-acp-agent-token/v1", 32));
	return `acp1.${agentId}.${createHmac("sha256", sub).update(agentId).digest("base64url")}`;
}

// ── waitReason sampler: /agents queue[].wait every 250 ms, with the database's states ──
function sampler(ids) {
	const seen = new Map(); // id -> [{t, reason, by, state}]
	let stop = false;
	const loop = (async () => {
		while (!stop) {
			const r = await api("GET", "/api/acp/agents").catch(() => null);
			const t = Date.now();
			if (r?.status === 200)
				for (const a of r.body)
					for (const m of a.queue ?? []) {
						if (ids && !ids().includes(m.id)) continue;
						const arr = seen.get(m.id) ?? [];
						const last = arr.at(-1);
						const key = `${m.wait?.reason}|${JSON.stringify(m.wait?.by ?? null)}`;
						if (!last || last.key !== key) arr.push({ t, reason: m.wait?.reason, by: m.wait?.by ?? null, key, agent: a.name });
						else last.until = t;
						seen.set(m.id, arr);
					}
			await sleep(250);
		}
	})();
	return {
		seen,
		async stop() {
			stop = true;
			await loop;
			return seen;
		},
		reasons: (id) => (seen.get(id) ?? []).map((x) => x.reason + (x.by?.messageId ? `#${x.by.messageId}` : "")),
	};
}
/** The longest stretch a message was shown «starting» (ms). */
function startingFor(samples, id) {
	let max = 0;
	for (const x of samples.get(id) ?? []) if (x.reason === "starting") max = Math.max(max, (x.until ?? x.t) - x.t);
	return max;
}

// ── Setup ─────────────────────────────────────────────────────────────────
async function setup() {
	SCEN = "setup";
	await gh("/_sim/repo", { repo: REPO, tokens: [TOKEN], required: { main: REQUIRED } });
	PA = (await api("POST", "/api/projects", { name: `S12 ${P}`, clientRequestId: randomUUID() })).body.projectId;
	const s = await api("POST", `/api/acp/projects/${PA}/secrets`, { name: "ST_GITHUB_TOKEN", value: TOKEN });
	if (s.status !== 201) throw new Error(`secret: ${ev(s)}`);
	const a = await api("PATCH", `/api/acp/projects/${PA}/automation`, { repo: REPO, automation: "active" });
	if (a.status !== 200) throw new Error(`automation: ${ev(a)}`);
	await Promise.all([newAgent(X, PA, 2, true), newAgent(Y, PA, 1, false), newAgent(Z, PA, 3, false)]);
	for (const n of [X, Y, Z]) {
		const g = await gitRepo(SID[n]);
		if (g.code !== 0) throw new Error(`git in @${n}: ${g.out}`);
	}
	[C1, C2, C3, C4] = [await newConv("uno"), await newConv("dos"), await newConv("tres"), await newConv("cuatro")];
	check("lab ready", true, { PA, agents: [X, Y, Z], P });
}

const S = {};

// ══ A (complement of e45) · a backend restart of the SAME build ═══════════

// A1 — the runners and adapters across a plain restart: what restarts, and what the next message pays.
S.A1 = async () => {
	const runtime = `${LAB}/ws/.acp-runtime/st/runner.mjs`;
	const sum = () => execFileSync("sha256sum", [runtime]).toString().split(" ")[0];
	const mt = () => execFileSync("stat", ["-c", "%Y.%y", runtime]).toString().trim();
	// warm: one message per agent so every slot 1 has its session open
	for (const n of [X, Y, Z]) await msgDone((await send(n, "hola", { conv: C4 })).id);
	const before = procs().filter((p) => [X, Y, Z].includes(p.agent) && p.kind === "adapter").map((p) => p.pid).sort();
	const [h0, m0] = [sum(), mt()];
	await restartBackend("stop");
	await sleep(8000);
	const after = procs().filter((p) => [X, Y, Z].includes(p.agent) && p.kind === "adapter").map((p) => p.pid).sort();
	const [h1, m1] = [sum(), mt()];
	const same = before.filter((p) => after.includes(p));
	note("runner.mjs across the restart", { sameContent: h0 === h1, mtimeBefore: m0, mtimeAfter: m1 });
	check("a restart of the same build leaves the idle agents' adapters (and their open sessions) alone", same.length === before.length, { before: before.length, kept: same.length });
	const lat = [];
	for (const n of [X, Y, Z]) {
		const m = await msgDone((await send(n, "hola", { conv: C4 })).id);
		lat.push(ms(m.started_at) - ms(m.created_at));
	}
	note("first message per agent after the restart: written → started (ms)", lat);
};

// ══ B · Waits × slots ═══════════════════════════════════════════════════════

/** A wait declared by `agent` (in conv/work/task), its PR pending; returns {n, head, wait}. */
async function armed(agent, opts) {
	const n = ++prN;
	const head = sha();
	await pr(n, head, pendingChecks());
	const d = await declare(agent, `pr ${n} checks`, opts);
	if (d.code !== 0 || d.wait?.state !== "open") throw new Error(`declare: ${short(d.text)}`);
	await until(async () => waitRow(d.wait.id).head_sha === head, 15_000);
	return { n, head, wait: d.wait, declaredBy: d.done };
}
const fire = (a) => pr(a.n, a.head, greenChecks());
async function delivered(a, t = 30_000) {
	const w = await waitSettled(a.wait.id, t);
	return w?.delivered_message_id ? row(w.delivered_message_id) : null;
}

// B1 — delivered while the agent works in that same key: waits behind it, same slot and session.
S.B1 = async () => {
	const T = await task({ projectId: PA, title: `B1 ${P}`, assignee: X });
	const a = await armed(X, { conv: C1, task: T.id });
	const M = await busy(X, 10, { conv: C1 });
	const smp = sampler(() => q("SELECT id FROM agent_messages WHERE wait_id = ?", a.wait.id).map((x) => x.id));
	await fire(a);
	const D = await delivered(a);
	check("delivered as a pending message of the same key, task and topic", D && D.conversation_id === C1 && D.context === null && D.task_id === T.id && D.from_id === "system", { state: D?.state, conv: D?.conversation_id === C1, task: D?.task_id });
	check("…pending while the same key runs (never in parallel)", D?.state === "pending" && row(M.id).state === "running", { D: D?.state, M: row(M.id).state });
	const Dd = await msgDone(D.id);
	const Md = row(M.id);
	await smp.stop();
	check("ran after the running message ended, no overlap", ms(Dd.started_at) >= ms(Md.finished_at), `${span(Md)} | ${span(Dd)}`);
	check("…in the same slot (affinity) and the same ACP session (+1)", Dd.slot === Md.slot && counter(Dd) === counter(Md) + 1, { slots: [Md.slot, Dd.slot], counters: [counter(Md), counter(Dd)] });
	const lat = ms(Dd.started_at) - ms(Md.finished_at);
	check("claimed ≤ 1.5 s after its key freed", lat <= 1500, `${lat} ms`);
	const rs = smp.reasons(D.id);
	check("waitReason: session-busy by the running message, nothing else", rs.length > 0 && rs.every((r) => r === `session-busy#${M.id}` || r === "starting") && rs[0] === `session-busy#${M.id}`, rs);
	check("one delivery", deliveries(a.wait.id).length === 1);
};

// B2 — delivered while the agent works in ANOTHER key with a slot free: runs at once, in parallel.
S.B2 = async () => {
	const T = await task({ projectId: PA, title: `B2 ${P}`, assignee: X });
	const a = await armed(X, { conv: C1, task: T.id });
	const M = await busy(X, 10, { conv: C2 });
	const smp = sampler(() => q("SELECT id FROM agent_messages WHERE wait_id = ?", a.wait.id).map((x) => x.id));
	await fire(a);
	const D0 = await delivered(a);
	const D = await msgDone(D0.id);
	await smp.stop();
	const Md = await msgDone(M.id);
	const lat = ms(D.started_at) - ms(D.created_at);
	check("ran while the other key ran (another slot), no wait", overlap(D, Md) && D.slot !== Md.slot, `${span(Md)} | ${span(D)}`);
	check("claimed ≤ 1.5 s after it was written", lat <= 1500, `${lat} ms`);
	const rs = smp.reasons(D.id);
	check("waitReason: never anything but starting (≤ 3 s)", rs.every((r) => r === "starting") && startingFor(smp.seen, D.id) <= 3000, { rs, starting: startingFor(smp.seen, D.id) });
};

// B3 — every slot busy: the delivery queues as agent-full and takes the first slot that frees.
S.B3 = async () => {
	const T = await task({ projectId: PA, title: `B3 ${P}`, assignee: X });
	const a = await armed(X, { conv: C1, task: T.id });
	const M1 = await busy(X, 8, { conv: C2 });
	const M2 = await busy(X, 12, { conv: C3 });
	const smp = sampler(() => q("SELECT id FROM agent_messages WHERE wait_id = ?", a.wait.id).map((x) => x.id));
	await fire(a);
	const D0 = await delivered(a);
	check("pending while both slots run", D0?.state === "pending", D0?.state);
	const D = await msgDone(D0.id);
	await smp.stop();
	const [m1, m2] = [row(M1.id), await msgDone(M2.id)];
	const first = Math.min(ms(m1.finished_at), ms(m2.finished_at));
	const lat = ms(D.started_at) - first;
	check("started when the first slot freed (≤ 1.5 s), not later", lat >= 0 && lat <= 1500, `${lat} ms · ${span(m1)} | ${span(m2)} | ${span(D)}`);
	const rs = smp.reasons(D.id);
	check("waitReason: agent-full while full, then starting", rs[0] === "agent-full" && rs.every((r) => r === "agent-full" || r === "starting"), rs);
};

// B4 — several deliveries for the same work: one at a time, in order, same slot and session.
S.B4 = async () => {
	const W = await newWork(Z, `${P}-b4`);
	const T = await task({ projectId: PA, title: `B4 ${P}`, assignee: Z });
	const as = [];
	for (let i = 0; i < 3; i++) as.push(await armed(Z, { work: W, task: T.id }));
	const before = await msgDone((await send(Z, "hola", { work: W })).id);
	await Promise.all(as.map(fire));
	const Ds = [];
	for (const a of as) Ds.push(await delivered(a));
	const done = [];
	for (const d of Ds) done.push(await msgDone(d.id));
	const pairs = [];
	for (let i = 0; i < done.length; i++) for (let j = i + 1; j < done.length; j++) if (overlap(done[i], done[j])) pairs.push([done[i].id, done[j].id]);
	check("three deliveries in the work, all done", done.every((m) => m.state === "done" && m.context === W), done.map((m) => `${m.id}:${m.state}:${m.context}`));
	check("never two at once (same key)", pairs.length === 0, done.map(span).join(" | "));
	const byId = [...done].sort((a, b) => a.id - b.id);
	check("in id order (FIFO within the key)", byId.every((m, i) => i === 0 || ms(m.started_at) >= ms(byId[i - 1].finished_at)), byId.map(span).join(" | "));
	check("same slot, same session: counters +1 each", byId.every((m, i) => counter(m) === counter(before) + i + 1) && new Set(byId.map((m) => m.slot)).size === 1, { before: counter(before), after: byId.map(counter), slots: byId.map((m) => m.slot) });
	check("…and the work's cwd / ST_WORK", byId.every((m) => (m.result_text ?? "").includes(`trabajo ${W}`)), short(byId[0].result_text, 200));
};

// B5 — deliveries for two different works: in parallel on two slots.
S.B5 = async () => {
	const W1 = await newWork(Z, `${P}-b5a`);
	const W2 = await newWork(Z, `${P}-b5b`);
	const T = await task({ projectId: PA, title: `B5 ${P}`, assignee: Z });
	const a1 = await armed(Z, { work: W1, task: T.id });
	const a2 = await armed(Z, { work: W2, task: T.id });
	// make each delivery last: the agent is told to wait inside the work (its next message)
	await Promise.all([fire(a1), fire(a2)]);
	const [d1, d2] = [await delivered(a1), await delivered(a2)];
	// queue a long message behind each delivery so the two keys stay busy long enough to see them overlap
	const [l1, l2] = [await send(Z, "esperá 6", { work: W1 }), await send(Z, "esperá 6", { work: W2 })];
	const [e1, e2] = [await msgDone(d1.id), await msgDone(d2.id)];
	const [f1, f2] = [await msgDone(l1.id), await msgDone(l2.id)];
	check("both deliveries done in their own work", e1.context === W1 && e2.context === W2 && e1.state === "done" && e2.state === "done");
	check("the two works ran at once, on different slots", overlap(f1, f2) && f1.slot !== f2.slot, `${span(e1)} ${span(f1)} | ${span(e2)} ${span(f2)}`);
};

// B6 — the task is closed with its wait open: the wait is cancelled, nothing is delivered later.
S.B6 = async () => {
	const T = await task({ projectId: PA, title: `B6 ${P}`, assignee: X });
	const a = await armed(X, { conv: C1, task: T.id });
	const r = await patchTask(T.id, { status: "done" });
	check("task done by the person", r.status === 200, ev(r));
	const w = await until(async () => (waitRow(a.wait.id).state === "cancelled" ? waitRow(a.wait.id) : null), 10_000);
	check("its open wait was cancelled (trigger)", w?.state === "cancelled", { state: waitRow(a.wait.id).state, note: waitRow(a.wait.id).delivery_note });
	await fire(a);
	await sleep(4000);
	check("PR green afterwards: nothing delivered", deliveries(a.wait.id).length === 0 && waitRow(a.wait.id).state === "cancelled");
	// Variant: the result already delivered and still PENDING (key busy) when the task is closed.
	const T2 = await task({ projectId: PA, title: `B6b ${P}`, assignee: X });
	const a2 = await armed(X, { conv: C1, task: T2.id });
	const M = await busy(X, 8, { conv: C1 });
	await fire(a2);
	const D = await delivered(a2);
	const r2 = await patchTask(T2.id, { status: "done" });
	const Dd = await msgDone(D.id);
	await msgDone(M.id);
	note("a delivery already pending when its task is closed", { task: r2.status, delivery: Dd.state, cancelled: Dd.cancelled_at, ranAfterDone: ms(Dd.started_at) > ms(taskRow(T2.id).updated_at) });
};

// B7 — a task-deps delivery with no free slot: queued like any message, delivered once.
S.B7 = async () => {
	const goal = await task({ projectId: PA, title: `B7 ${P}`, type: "epic" });
	const ta = await task({ parentId: goal.id, title: "dep", assignee: X });
	const tb = await task({ parentId: goal.id, title: "bloqueada", assignee: Y });
	const dep = await api("POST", `/api/acp/tasks/${tb.id}/links`, { version: taskRow(tb.id).version, kind: "dep", ref: String(ta.id) });
	check("dep tb → ta", dep.status === 200 || dep.status === 201, ev(dep));
	const M = await busy(Y, 10, { conv: C2 });
	const smp = sampler(() => q("SELECT m.id FROM agent_messages m JOIN external_waits w ON w.id = m.wait_id WHERE w.kind = 'task-deps' AND w.ref = ?", String(tb.id)).map((x) => x.id));
	const close = await patchTask(ta.id, { status: "done" });
	check("ta done", close.status === 200, ev(close));
	const td = await until(async () => q("SELECT * FROM external_waits WHERE kind = 'task-deps' AND ref = ? AND delivered_message_id IS NOT NULL", String(tb.id))[0], 30_000);
	const D0 = td && row(td.delivered_message_id);
	check("task-deps delivered as a pending message while @y's only slot runs", D0?.state === "pending" && row(M.id).state === "running", { D: D0?.state, M: row(M.id).state });
	const D = await msgDone(D0.id);
	await smp.stop();
	const Md = row(M.id);
	const lat = ms(D.started_at) - ms(Md.finished_at);
	check("ran once the slot freed (≤ 1.5 s)", lat >= 0 && lat <= 1500, `${lat} ms · ${span(Md)} | ${span(D)}`);
	const rs = smp.reasons(D.id);
	const key = D.context ? "w" : `c:${D.conversation_id ?? ""}`;
	note("task-deps delivery's key and the reasons shown", { key, conv: D.conversation_id, rs });
	const expected = D.context === null && Md.context === null ? "checkout-busy" : "agent-full";
	check(`waitReason: ${expected} by the running message, then starting`, rs.length > 0 && rs[0].startsWith(expected) && rs.every((r) => r.startsWith(expected) || r === "starting"), rs);
	await sleep(3000);
	check("exactly one task-deps wait and one delivery", q("SELECT COUNT(*) n FROM external_waits WHERE kind = 'task-deps' AND ref = ?", String(tb.id))[0].n === 1 && deliveries(td.id).length === 1);
};

// B8 — the agent finishes just as another message arrives: no message waits with its slot free.
S.B8 = async () => {
	const lats = [];
	const N = Number(process.env.B8_ROUNDS ?? 12);
	for (let i = 0; i < N; i++) {
		const M = await busy(Y, 2, { conv: C2 });
		const off = 1700 + Math.floor(Math.random() * 1200); // 1.7–2.9 s after it started: «esperá 2» ends at ~2.2 s
		await sleep(Math.max(0, ms(M.started_at) + off - Date.now()));
		const N2 = await send(Y, "hola", { conv: C2 });
		const n = await msgDone(N2.id);
		const m = row(M.id);
		lats.push({ id: n.id, lat: ms(n.started_at) - Math.max(ms(n.created_at), ms(m.finished_at)), before: ms(n.created_at) < ms(m.finished_at) });
	}
	const worst = Math.max(...lats.map((x) => x.lat));
	check(`${N} rounds: started ≤ 1 s after it could (created or slot free)`, worst <= 1000, lats.map((x) => `${x.lat}${x.before ? "b" : "a"}`).join(" "));
	check("…both orders really happened", lats.some((x) => x.before) && lats.some((x) => !x.before));
	// The same with a delivery written by the reader at the moment the agent finishes.
	const T = await task({ projectId: PA, title: `B8 ${P}`, assignee: Y });
	const dl = [];
	for (let i = 0; i < 4; i++) {
		const a = await armed(Y, { conv: C2, task: T.id });
		const M = await busy(Y, 2, { conv: C2 });
		await sleep(Math.max(0, ms(M.started_at) + 1200 - Date.now()));
		await fire(a);
		const D = await msgDone((await delivered(a)).id);
		const m = row(M.id);
		dl.push(ms(D.started_at) - Math.max(ms(D.created_at), ms(m.finished_at)));
	}
	check("deliveries arriving around the end: started ≤ 1 s after they could", Math.max(...dl) <= 1000, dl.join(" "));
};

// B9 — backend restart with waits met but undelivered and messages pending: each delivered once, all run.
S.B9 = async () => {
	const T = await task({ projectId: PA, title: `B9 ${P}`, assignee: X });
	const W = await newWork(Z, `${P}-b9`);
	const TZ = await task({ projectId: PA, title: `B9z ${P}`, assignee: Z });
	const a1 = await armed(X, { conv: C1, task: T.id });
	const a2 = await armed(Z, { work: W, task: TZ.id });
	const M = await busy(X, 12, { conv: C1 });
	const pend = [await send(X, "hola 1", { conv: C1 }), await send(X, "hola 2", { conv: C1 })];
	await restartBackend("stop", async () => {
		await Promise.all([fire(a1), fire(a2)]);
		await sleep(3000);
	});
	const [d1, d2] = [await delivered(a1, 40_000), await delivered(a2, 40_000)];
	check("both waits met after the restart and delivered", !!d1 && !!d2, { w1: waitRow(a1.wait.id).delivery, w2: waitRow(a2.wait.id).delivery });
	const all = [M, ...pend, d1, d2].filter(Boolean);
	const fin = [];
	for (const m of all) fin.push(await msgDone(m.id, 120_000));
	check("the running one, the pending ones and the deliveries all done, one attempt each", fin.every((m) => m?.state === "done" && m.attempts === 1), fin.map((m) => `${m?.id}:${m?.state}:${m?.attempts}`));
	const c1 = fin.filter((m) => m.conversation_id === C1 && m.context === null).sort((a, b) => a.id - b.id);
	check("…the key's messages in id order", c1.every((m, i) => i === 0 || ms(m.started_at) >= ms(c1[i - 1].finished_at)), c1.map(span).join(" | "));
	await sleep(3000);
	check("one delivery per wait", deliveries(a1.wait.id).length === 1 && deliveries(a2.wait.id).length === 1);
	// The crash variant: SIGKILL right when the reader closes a wait (between met and delivered, when it lands there).
	const a3 = await armed(X, { conv: C2, task: T.id });
	const logBefore = readFileSync(`${LAB}/be.log`, "utf8").length;
	await fire(a3);
	const hit = await until(async () => {
		const s = readFileSync(`${LAB}/be.log`, "utf8").slice(logBefore);
		return s.includes(`[waits] #${a3.wait.id} `) ? s : null;
	}, 20_000, 20);
	await restartBackend("crash");
	const w3 = waitRow(a3.wait.id);
	const d3 = await delivered(a3, 40_000);
	note("crash at the reader's close", { seenInLog: !!hit, deliveredBeforeCrash: /delivered to/.test(hit ?? ""), after: w3.delivery });
	check("crash: the wait is delivered exactly once", !!d3 && deliveries(a3.wait.id).length === 1, deliveries(a3.wait.id).map((m) => m.id));
	const d3d = await msgDone(d3.id, 60_000);
	check("…and runs", d3d?.state === "done", d3d?.state);
};

// B10 — no shortcut: every delivered message was claimed (attempts, slot, started_at) and the claim's caps held.
S.B10 = async () => {
	const rows = q("SELECT m.* FROM agent_messages m WHERE m.wait_id IS NOT NULL AND m.to_id IN (?, ?, ?)", X, Y, Z);
	const bad = rows.filter((m) => TERMINAL.includes(m.state) && !m.cancelled_at && (m.attempts < 1 || m.slot === null || !m.started_at || ms(m.started_at) < ms(m.created_at)));
	check(`${rows.length} deliveries: every one went through a claim (attempt, slot, started after written)`, bad.length === 0, bad.map((m) => m.id));
	// over every message of the three agents: never two running in one key, never above the cap
	const all = q("SELECT * FROM agent_messages WHERE to_id IN (?, ?, ?) AND started_at IS NOT NULL AND finished_at IS NOT NULL", X, Y, Z);
	const caps = { [X]: 2, [Y]: 1, [Z]: 3 };
	const key = (m) => (m.context ? `w:${m.context}` : `c:${m.conversation_id ?? ""}`);
	let sameKey = 0;
	let overCap = 0;
	for (const n of [X, Y, Z]) {
		const ms_ = all.filter((m) => m.to_id === n && !m.recovery_of);
		for (const m of ms_) {
			const at = ms_.filter((o) => o !== m && overlap(o, m));
			if (at.some((o) => key(o) === key(m))) sameKey++;
			// cap: messages running at m's start
			const atStart = ms_.filter((o) => ms(o.started_at) <= ms(m.started_at) && ms(o.finished_at) > ms(m.started_at));
			if (atStart.length > caps[n] && !/max_concurrency/.test(m.body)) overCap++;
		}
	}
	check("auditor: no two runs of one key overlapped (all three agents)", sameKey === 0, sameKey);
	check("auditor: never more running than the agent's cap", overCap === 0, overCap);
	const recovery = all.filter((m) => m.from_id === "system" && m.recovery_of);
	note("recovery reports written meanwhile", recovery.map((m) => `${m.id}←${m.recovery_of}`));
};

// ══ C · Works and worktrees ═════════════════════════════════════════════════

const worktrees = async (sid) => (await execOut(sid, `cd ${WS} && git worktree list --porcelain`)).out;

// C1 — task ↔ work ↔ branch ↔ worktree ↔ PR, each seen where it lives.
S.C1 = async () => {
	const W = `${P}-c1`;
	const T = await task({ projectId: PA, title: `C1 ${P}`, assignee: Z });
	const mk = await st(Z, `work new @${Z} ${W}`, { conv: C1, task: T.id });
	check("st work new → exit 0", mk.code === 0, short(mk.text, 160));
	const w = workRow(W);
	check("row active with its port block and base", w?.state === "active" && w.port_base >= 20000 && !!w.base_sha, { state: w?.state, port: w?.port_base, base: w?.base_sha?.slice(0, 7) });
	const wl = await worktrees(SID[Z]);
	check("git worktree list: .st/ctx/<id> on branch work/<id>", wl.includes(`/.st/ctx/${W}\n`) && wl.includes(`branch refs/heads/work/${W}`), short(wl, 300));
	const link = await st(Z, `task link ${T.id} work ${W}`, { conv: C1, task: T.id });
	const n = ++prN;
	await pr(n, sha(), pendingChecks());
	const lpr = await st(Z, `task link ${T.id} pr ${n}`, { conv: C1, task: T.id });
	const links = q("SELECT kind, ref FROM task_links WHERE task_id = ? ORDER BY kind", T.id);
	check("task_links: work and pr", link.code === 0 && lpr.code === 0 && links.some((l) => l.kind === "work" && l.ref === W) && links.some((l) => l.kind === "pr" && l.ref === String(n)), links);
	const m = await msgDone((await send(Z, "hola", { work: W, task: T.id })).id);
	check("a message --work runs in the worktree (cwd, ST_WORK)", (m.result_text ?? "").includes(`/.st/ctx/${W} ·`) && m.result_text.includes(`trabajo ${W}`), short(m.result_text, 220));
	const view = (await api("GET", `/api/acp/tasks/${T.id}`)).body;
	note("the task's view of its links", short(view?.links ?? view?.task?.links, 300));
};

// C2 — two works on one repo at once: own branch, own files, own commits.
S.C2 = async () => {
	const [W1, W2] = [await newWork(Z, `${P}-c2a`), await newWork(Z, `${P}-c2b`)];
	const [m1, m2] = await Promise.all([send(Z, "commit uno.txt: del trabajo a", { work: W1 }), send(Z, "commit dos.txt: del trabajo b", { work: W2 })]);
	const [d1, d2] = [await msgDone(m1.id), await msgDone(m2.id)];
	check("both commits ran", d1.state === "done" && d2.state === "done", [short(d1.result_text, 120), short(d2.result_text, 120)]);
	const g = await execOut(SID[Z], `cd ${WS} && for b in work/${W1} work/${W2}; do echo "$b: $(git ls-tree --name-only -r $b | tr '\\n' ' ')"; done; git worktree list`);
	check("each branch has only its file", /c2a: .*uno\.txt/.test(g.out) && !/c2a: .*dos\.txt/.test(g.out) && /c2b: .*dos\.txt/.test(g.out) && !/c2b: .*uno\.txt/.test(g.out), short(g.out, 400));
	const main = await execOut(SID[Z], `cd ${WS} && git status --porcelain && ls`);
	check("the main checkout untouched", !/uno\.txt|dos\.txt/.test(main.out), short(main.out, 200));
};

// C3 — close with messages in flight: refused while anything of the work runs, waits or is unanswered.
S.C3 = async () => {
	const W = await newWork(Z, `${P}-c3`);
	const run = await busy(Z, 6, { work: W });
	const pend = await send(Z, "hola", { work: W });
	const c1 = await api("POST", `/api/acp/works/${W}/close`);
	check("close with one running and one pending → 409 work-busy listing both", c1.status === 409 && c1.body?.error === "work-busy" && [run.id, pend.id].every((id) => c1.body.messages?.includes(id)), ev(c1));
	await msgDone(pend.id);
	// a request sent FROM the work to another agent, unanswered yet
	const req = await send(Z, `consultá a @${Y}: esperá 6`, { work: W });
	const out = await until(async () => q("SELECT * FROM agent_messages WHERE from_id = ? AND from_context = ? AND kind = 'request' AND to_id = ?", Z, W, Y)[0], 30_000);
	await msgDone(req.id);
	const c2 = await api("POST", `/api/acp/works/${W}/close`);
	check("close with a request from the work unanswered → 409 listing it", c2.status === 409 && c2.body?.messages?.includes(out?.id), ev(c2));
	await msgDone(out.id);
	const reply = await until(async () => q("SELECT * FROM agent_messages WHERE reply_to = ? AND kind = 'reply'", out.id)[0], 30_000);
	await msgDone(reply.id);
	check("the reply came back INTO the work", reply?.context === W, { ctx: reply?.context });
	const c3 = await api("POST", `/api/acp/works/${W}/close`);
	check("with nothing left → closed", c3.status === 200 && workRow(W).state === "closed", ev(c3));
	const s = await api("POST", "/api/acp/messages", { to: Z, body: "hola", work: W, clientId: randomUUID() });
	check("a send into the closed work is refused", s.status >= 400, ev(s));
};

// C4 — clean: each reason of doubt on its own leaves it cleanup-pending; removing it lets the clean go.
S.C4 = async () => {
	const cases = [
		{ name: "uncommitted change", make: (d) => `echo x > ${d}/sucio.txt`, fix: (d) => `rm ${d}/sucio.txt`, re: /cambios sin commitear/ },
		{ name: "unpublished commit", make: (d) => `cd ${d} && echo y > c.txt && git add c.txt && git commit -qm c`, fix: (d, id) => `cd ${d} && git push -q origin work/${id}`, re: /commits sin publicar/ },
		{ name: "ignored path other than node_modules/dist", make: (d, id) => `cd ${d} && printf 'out/\\nnode_modules/\\n' > /tmp/s12-ign-${id} && git config core.excludesFile /tmp/s12-ign-${id} && mkdir -p out node_modules && echo 1 > out/r.txt && echo 1 > node_modules/m.js && git status --porcelain --ignored=matching`, fix: (d) => `rm -rf ${d}/out`, re: /archivos ignorados que se perderían: out\// },
		{ name: "process with cwd in the worktree", make: (d) => `cd ${d} && (setsid sleep 300 >/dev/null 2>&1 &) ; sleep .3`, fix: (d) => `for p in /proc/[0-9]*; do [ "$(readlink $p/cwd)" = "${d}" ] && kill \${p#/proc/}; done; sleep .3`, re: /con cwd en el trabajo/ },
		{ name: "process with ST_WORK=<id> elsewhere", make: (_d, id) => `cd /tmp && (ST_WORK=${id} setsid sleep 301 >/dev/null 2>&1 &) ; sleep .3`, fix: (_d, id) => `for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -qx ST_WORK=${id} && kill \${p#/proc/}; done; sleep .3`, re: /del trabajo \(ST_WORK\)/ },
	];
	for (const [i, c] of cases.entries()) {
		const W = await newWork(Z, `${P}-c4${i}`);
		const d = `${WS}/.st/ctx/${W}`;
		// the work's own ACP session leaves nothing behind once its message ends (a message ran in it)
		await msgDone((await send(Z, "hola", { work: W })).id);
		const closed = await api("POST", `/api/acp/works/${W}/close`);
		const mk = await execOut(SID[Z], c.make(d, W));
		const r1 = await api("POST", `/api/acp/works/${W}/clean`);
		const reasons = r1.body?.reasons ?? [];
		check(`${c.name}: cleanup-pending with that reason`, closed.status === 200 && r1.status === 409 && workRow(W).state === "cleanup-pending" && reasons.some((x) => c.re.test(x)), { close: closed.status, clean: ev(r1), mk: short(mk.out, 120) });
		const other = reasons.filter((x) => !c.re.test(x));
		check(`${c.name}: and no other reason`, other.length === 0, other);
		await execOut(SID[Z], c.fix(d, W));
		const r2 = await api("POST", `/api/acp/works/${W}/clean`);
		const wl = await worktrees(SID[Z]);
		const br = await execOut(SID[Z], `cd ${WS} && git rev-parse --verify --quiet refs/heads/work/${W}`);
		check(`${c.name}: fixed → cleaned, worktree gone, branch kept`, r2.status === 200 && workRow(W).state === "cleaned" && !wl.includes(`.st/ctx/${W}\n`) && !wl.includes(`.st/ctx/${W}`) && br.code === 0, { clean: ev(r2), state: workRow(W).state, branch: br.code });
	}
	// node_modules / dist alone never hold it
	const W = await newWork(Z, `${P}-c4nm`);
	const d = `${WS}/.st/ctx/${W}`;
	await api("POST", `/api/acp/works/${W}/close`);
	await execOut(SID[Z], `cd ${d} && printf 'node_modules/\\ndist/\\n' > .gitignore && git add .gitignore && git commit -qm gi && git push -q origin work/${W} && mkdir -p node_modules dist && echo 1 > node_modules/a && echo 1 > dist/b`);
	const r = await api("POST", `/api/acp/works/${W}/clean`);
	check("node_modules/ and dist/ only → cleaned", r.status === 200 && workRow(W).state === "cleaned", ev(r));
};

// C5 — a process the agent leaves in a work, then the work is closed (#373, fixed by #1097: the slot ends
// the work's open tasks — process groups under its adapter — closes the session and is free again).
// `servidor` (a plain child) and `grupo` (its own process group, ignores SIGTERM: SIGKILL after the grace).
async function leftInClosedWork(directive, re) {
	const W = await newWork(Z, `${P}-c5${directive[0]}`);
	const m = await msgDone((await send(Z, directive, { work: W })).id);
	check(`${directive}: started in the work, message done (ST-PERSISTENT)`, m.state === "done", short(m.result_text, 160));
	// `grupo` runs in the adapter's cwd and env: found by its process group (the pid it reports)
	const pg = Number(/Grupo (\d+)/.exec(m.result_text ?? "")?.[1] ?? 0);
	const mine = () => procs().filter((p) => p.agent === Z && (pg ? p.pgid === pg : re.test(p.cmd) && (p.work === W || p.cwd?.endsWith(`/.st/ctx/${W}`))));
	const before = mine();
	check(`${directive}: its processes seen in /proc (ST_WORK / cwd in the worktree)`, before.length >= 1, before.map((p) => ({ pid: p.pid, ppid: p.ppid, pgid: p.pgid, cwd: p.cwd })));
	const tClose = Date.now();
	const c = await api("POST", `/api/acp/works/${W}/close`);
	check(`${directive}: close accepted`, c.status === 200, ev(c));
	// three works sent right after the close, on an agent of 3 slots
	const ws3 = [await newWork(Z, `${P}-${directive[0]}a`), await newWork(Z, `${P}-${directive[0]}b`), await newWork(Z, `${P}-${directive[0]}c`)];
	const smp = sampler(() => q("SELECT id FROM agent_messages WHERE to_id = ? AND context IN (?, ?, ?)", Z, ...ws3).map((x) => x.id));
	const three = [];
	for (const w of ws3) three.push(await send(Z, "esperá 4", { work: w }));
	const gone = await until(async () => (mine().length === 0 ? Date.now() : null), 60_000, 250);
	check(`${directive}: its processes end after the close, by themselves`, !!gone, { left: mine().map((p) => p.pid), afterMs: gone ? gone - tClose : null });
	const t3 = [];
	for (const m3 of three) t3.push(await msgDone(m3.id, 90_000));
	await smp.stop();
	const lastStart = Math.max(...t3.map((x) => ms(x.started_at)));
	note(`${directive}: close → processes gone, and the 3 works' start`, { goneMs: gone ? gone - tClose : null, spans: t3.map(span), reasons: three.map((m3) => smp.reasons(m3.id)), lastStartAfterCloseMs: lastStart - tClose });
	check(`${directive}: all three works ran (the slot came back)`, t3.every((x) => x?.state === "done"), t3.map((x) => x?.state));
	const logs = execFileSync("sh", ["-c", `grep -h "work ${W} closed" $(grep -l "\\[${Z}#" ${LAB}/fk/*/tmp/st-acp-runner*.log) 2>/dev/null | tail -2 || true`]).toString();
	check(`${directive}: the runner's log says what it ended`, /closed: ended \d+ task/.test(logs), short(logs, 300));
	const cl = await api("POST", `/api/acp/works/${W}/clean`);
	check(`${directive}: clean goes through with nothing done by hand`, cl.status === 200 && workRow(W).state === "cleaned", ev(cl));
	for (const w of ws3) await api("POST", `/api/acp/works/${w}/close`);
}
S.C5 = async () => {
	await leftInClosedWork("servidor", /st-work-server/);
	await leftInClosedWork("grupo", /grupo|sleep|sh -c/);
	// an ACTIVE work keeps its process and its slot (unchanged)
	const W = await newWork(Z, `${P}-c5act`);
	await msgDone((await send(Z, "servidor", { work: W })).id);
	await sleep(35_000);
	const alive = procs().filter((p) => p.agent === Z && /st-work-server/.test(p.cmd) && p.work === W);
	check("active work: its server is still alive after > OPEN_ASK_MS", alive.length === 1, alive.map((p) => p.pid));
	kill(alive.map((p) => p.pid), "SIGTERM");
};

// C5t — #1097, @architect's check: a process NOT started by the agent (a terminal / exec in the worktree)
// survives the work's close (only the adapter's descendants are ended) and clean reports it.
S.C5t = async () => {
	const W = await newWork(Z, `${P}-c5t`);
	await msgDone((await send(Z, "servidor", { work: W })).id);
	const d = `${WS}/.st/ctx/${W}`;
	await execOut(SID[Z], `cd ${d} && (setsid sleep 900 >/dev/null 2>&1 &) ; sleep .3`);
	// not an agent process (no ST_AGENT in its environment): found by its cwd in this worktree
	const term = () =>
		readdirSync("/proc")
			.filter((x) => /^\d+$/.test(x))
			.flatMap((x) => {
				try {
					const cwd = execFileSync("readlink", [`/proc/${x}/cwd`]).toString().trim();
					const cmd = readFileSync(`/proc/${x}/cmdline`, "latin1").split("\0").join(" ").trim();
					const f = readFileSync(`/proc/${x}/stat`, "latin1");
					const g = f.slice(f.lastIndexOf(")") + 2).split(" ");
					return cwd.endsWith(`/.st/ctx/${W}`) && /^sleep 900/.test(cmd) ? [{ pid: Number(x), ppid: Number(g[1]), pgid: Number(g[2]) }] : [];
				} catch {
					return [];
				}
			});
	const srv = () => procs().filter((p) => p.agent === Z && /st-work-server/.test(p.cmd) && p.work === W);
	check("a terminal-like process (exec, its own session) and the agent's server, both in the worktree", term().length === 1 && srv().length === 1, { term: term().map((p) => [p.pid, p.ppid, p.pgid]), srv: srv().map((p) => [p.pid, p.ppid, p.pgid]) });
	const tc = term()[0]?.pid;
	await api("POST", `/api/acp/works/${W}/close`);
	const gone = await until(async () => (srv().length === 0 ? true : null), 60_000, 500);
	check("after close: the agent's server is ended, the terminal process is NOT", !!gone && term().length === 1 && term()[0].pid === tc, { srv: srv().length, term: term().map((p) => p.pid) });
	const cl = await api("POST", `/api/acp/works/${W}/clean`);
	check("clean reports the terminal process (cleanup-pending, cwd en el trabajo)", cl.status === 409 && (cl.body?.reasons ?? []).some((x) => x.includes(String(tc)) && /cwd en el trabajo/.test(x)), ev(cl));
	kill([tc], "SIGTERM");
	await sleep(500);
	const cl2 = await api("POST", `/api/acp/works/${W}/clean`);
	check("ended by hand → clean goes through", cl2.status === 200, ev(cl2));
};

// C6 — a work on an agent whose workspace is no git repository.
S.C6 = async () => {
	const r = await api("POST", "/api/acp/works", { agent: X, id: `${P}-c6` });
	// X has a repo; use a fresh agent without one
	const N = `${P}n`;
	await newAgent(N, PA, 1, false);
	const r2 = await api("POST", "/api/acp/works", { agent: N, id: `${P}-c6n` });
	check("no repo → 409 not-a-repo, no row left", r2.status === 409 && r2.body?.error === "not-a-repo" && !workRow(`${P}-c6n`), ev(r2));
	note("control (agent with a repo)", ev(r));
	S.C6.agent = N;
};

// C7 — the backend dies in the middle of `git worktree add` (row creating).
S.C7 = async () => {
	const W = `${P}-c7`;
	// a slow post-checkout hook stretches the creation window
	await execOut(SID[Z], `cd ${WS} && printf '#!/bin/sh\\nsleep 6\\n' > .git/hooks/post-checkout && chmod +x .git/hooks/post-checkout`);
	const p = api("POST", "/api/acp/works", { agent: Z, id: W }).catch((e) => ({ status: 0, body: String(e) }));
	const creating = await until(async () => (workRow(W)?.state === "creating" ? workRow(W) : null), 10_000, 50);
	check("row creating while git runs", !!creating, workRow(W)?.state);
	await restartBackend("crash");
	const first = await p;
	await sleep(7000); // the hook ends meanwhile (the exec outlives the backend in the fake container)
	const after = workRow(W);
	const wl = await worktrees(SID[Z]);
	note("after the crash, before anyone asks again", { answer: first.status, state: after?.state, note: after?.note, worktree: wl.includes(`.st/ctx/${W}`) });
	const again = await api("POST", "/api/acp/works", { agent: Z, id: W });
	check("the same POST again settles it from what is really there (active)", (again.status === 200 || again.status === 201) && workRow(W).state === "active", { r: ev(again), state: workRow(W)?.state });
	await execOut(SID[Z], `rm -f ${WS}/.git/hooks/post-checkout`);
	const m = await msgDone((await send(Z, "hola", { work: W })).id);
	check("…and it works (a message runs in it)", m.state === "done" && (m.result_text ?? "").includes(`trabajo ${W}`), short(m.result_text, 150));
	const list = q("SELECT state FROM agent_works WHERE state = 'creating'");
	note("works left creating in the lab", list.length);
};

// ══ D · Messages and queues ═════════════════════════════════════════════════

/** What `st list` (the agent's own view) says of message id: run by `viewer` in another key. */
async function stListState(viewer, id, conv) {
	const r = await st(viewer, "list", { conv });
	const line = r.text.split("\n").find((l) => l.startsWith(`#${id} `));
	return line ? /-> @\S+ (\S+)/.exec(line)?.[1] : null;
}
// D1 — sent / persisted / pending / claimed / processed: each transition, and every view agrees with the database.
S.D1 = async () => {
	const M = await busy(Y, 12, { conv: C2 });
	// @x asks @y (its request waits behind M): the views of that request
	const req = await send(X, `consultá a @${Y}: esperá 4`, { conv: C3 });
	const R = await until(async () => q("SELECT * FROM agent_messages WHERE from_id = ? AND to_id = ? AND kind = 'request' AND id > ?", X, Y, req.id)[0], 30_000);
	const views = async (id) => {
		const db = row(id).state;
		const feed = (await api("GET", `/api/acp/conversations/${R.conversation_id}/feed`)).body;
		const f = (feed?.messages ?? feed?.items ?? []).find?.((m) => m.id === id);
		const ag = (await api("GET", "/api/acp/agents")).body.find((a) => a.name === Y);
		const inQueue = ag.queue.some((m) => m.id === id);
		const inRunning = (ag.running ?? []).includes?.(id) || (ag.runningIn ?? []).some((m) => m.id === id);
		const viaSt = await stListState(X, id, C4);
		return { db, feed: f?.state ?? null, agents: inQueue ? "pending" : inRunning ? "running" : "-", st: viaSt };
	};
	const v1 = await views(R.id);
	check("pending: db, topic feed, /agents and st list agree", v1.db === "pending" && v1.feed === "pending" && v1.agents === "pending" && v1.st === "pending", v1);
	await msgState(R.id, "running", 30_000);
	const v2 = await views(R.id);
	check("running: all four agree", v2.db === "running" && v2.feed === "running" && v2.agents === "running" && v2.st === "running", v2);
	await msgDone(R.id);
	const v3 = await views(R.id);
	check("done: all agree", v3.db === "done" && v3.feed === "done" && v3.agents === "-" && v3.st === "done", v3);
	const r = row(R.id);
	check("timestamps in order: created ≤ started ≤ finished, attempts 1", ms(r.created_at) <= ms(r.started_at) && ms(r.started_at) <= ms(r.finished_at) && r.attempts === 1, { c: r.created_at, s: r.started_at, f: r.finished_at, a: r.attempts });
	await msgDone(M.id);
};

// D3 — order: 20 messages to one key, FIFO; and across keys with one slot and no parallel checkout.
S.D3 = async () => {
	const ids = [];
	for (let i = 0; i < 20; i++) ids.push((await send(Z, `hola ${i}`, { conv: C3 })).id);
	const done = [];
	for (const id of ids) done.push(await msgDone(id));
	check("20 in one key: started in id order, never overlapping", done.every((m, i) => i === 0 || ms(m.started_at) >= ms(done[i - 1].finished_at)), done.slice(0, 5).map(span).join(" | "));
	check("…session counter +1 each", done.every((m, i) => i === 0 || counter(m) === counter(done[i - 1]) + 1), done.map(counter).join(","));
	const mix = [];
	for (let i = 0; i < 8; i++) mix.push((await send(Y, `hola ${i}`, { conv: [C1, C2, C3, C4][i % 4] })).id);
	const dm = [];
	for (const id of mix) dm.push(await msgDone(id));
	check("8 over 4 topics, 1 slot: in id order", dm.every((m, i) => i === 0 || ms(m.started_at) >= ms(dm[i - 1].finished_at)), dm.map(span).join(" | "));
};

// D4 — duplicates by retry (client_id), several recipients and the whole team.
S.D4 = async () => {
	const cid = randomUUID();
	const body = { to: Y, body: "hola idempotente", conversationId: C4, clientId: cid };
	const rs = await Promise.all(Array.from({ length: 10 }, () => api("POST", "/api/acp/messages", body)));
	const ids = new Set(rs.map((r) => (Array.isArray(r.body) ? r.body[0]?.id : (r.body?.message ?? r.body)?.id)));
	const rows = q("SELECT id FROM agent_messages WHERE client_id = ?", cid);
	check("10 concurrent posts of one clientId → one row, one id answered", rows.length === 1 && ids.size === 1 && rs.every((r) => r.status === 201 || r.status === 200), { rows: rows.length, ids: [...ids], st: rs.map((r) => r.status).join(",") });
	const other = await api("POST", "/api/acp/messages", { ...body, body: "otro texto" });
	check("same clientId, other text → refused", other.status === 409, ev(other));
	const cid2 = randomUUID();
	const multi = { to: [X, Y], body: "a dos", conversationId: C4, clientId: cid2 };
	const m1 = await api("POST", "/api/acp/messages", multi);
	const m2 = await api("POST", "/api/acp/messages", multi);
	const rows2 = q("SELECT to_id FROM agent_messages WHERE client_id = ? ORDER BY to_id", cid2);
	check("two recipients, retried → one row each, no more", rows2.length === 2 && m1.status < 300 && m2.status < 300, { rows: rows2.map((r) => r.to_id), st: [m1.status, m2.status] });
	const cid3 = randomUUID();
	const team = { team: true, body: "a todos", conversationId: C4, clientId: cid3 };
	const t1 = await api("POST", "/api/acp/messages", team);
	const t2 = await api("POST", "/api/acp/messages", team);
	const members = q("SELECT name FROM acp_agents WHERE project_id = ?", PA).map((r) => r.name).sort();
	const rows3 = q("SELECT to_id, team FROM agent_messages WHERE client_id = ? ORDER BY to_id", cid3);
	check("team → one row per project agent (team=1), retry adds none", rows3.length === members.length && rows3.every((r) => r.team === 1) && t1.status < 300 && t2.status < 300, { rows: rows3.map((r) => r.to_id), members, st: [t1.status, t2.status] });
	for (const r of q("SELECT id FROM agent_messages WHERE client_id IN (?, ?, ?)", cid, cid2, cid3)) await msgDone(r.id);
};

// D5 — attachments: uploaded once, attached to a post for two agents, each run sees the file.
S.D5 = async () => {
	await auth();
	const fd = new FormData();
	fd.append("file", new Blob(["contenido de prueba S12\n"], { type: "text/plain" }), "s12.txt");
	const up = await fetch(`${ST}/api/acp/shared?conversationId=${C4}`, { method: "POST", headers: { cookie, "x-st-upload": "1" }, body: fd });
	const rec = await up.json();
	check("upload → 201", up.status === 201 && !!rec.id, short(rec));
	const cid = randomUUID();
	const r = await api("POST", "/api/acp/messages", { to: [X, Y], body: "mirá el adjunto", conversationId: C4, clientId: cid, attachments: [rec.id] });
	check("post with the attachment to two agents", r.status < 300, ev(r));
	const ms_ = q("SELECT id FROM agent_messages WHERE client_id = ?", cid);
	const done = [];
	for (const m of ms_) done.push(await msgDone(m.id));
	check("each run had the file on disk, with its size", done.length === 2 && done.every((m) => /adjuntos \/tmp\/st-attach\/\d+\/\S+ 24B/.test(m.result_text ?? "")), done.map((m) => short(m.result_text, 200)));
	check("message_attachments: one row per post", q("SELECT COUNT(*) n FROM message_attachments WHERE client_id = ?", cid)[0]?.n >= 1);
};

// D6 — notices: worked as usual, its result on the row, no reply waking the sender.
S.D6 = async () => {
	const m = await send(X, `st: send @${Y} --notice "esperá 2"`, { conv: C1 });
	await msgDone(m.id);
	const n = await until(async () => q("SELECT * FROM agent_messages WHERE from_id = ? AND to_id = ? AND notice = 1 ORDER BY id DESC", X, Y)[0], 20_000);
	const nd = await msgDone(n.id);
	await sleep(3000);
	const replies = q("SELECT id FROM agent_messages WHERE reply_to = ?", n.id);
	check("notice done with its result, and no reply to the sender", nd.state === "done" && !!nd.result_text && replies.length === 0, { state: nd.state, replies: replies.length });
};

// D7 — uncertain and requeue: the adapter dies mid-run; report; requeue runs it once more; not twice.
S.D7 = async () => {
	const M = await busy(Y, 15, { conv: C1 });
	await sleep(1500);
	const killed = kill(procs().filter((p) => p.agent === Y && p.kind === "adapter").map((p) => p.pid));
	const u = await until(async () => (row(M.id).state === "uncertain" ? row(M.id) : null), 90_000);
	check("adapter killed mid-run → uncertain", !!u, { killed, state: row(M.id).state });
	const rep = q("SELECT * FROM agent_messages WHERE recovery_of = ?", M.id);
	const repd = rep[0] && (await msgDone(rep[0].id));
	check("one recovery report, in its topic, done", rep.length === 1 && repd?.state === "done" && repd.conversation_id === C1, rep.map((r) => `${r.id}:${r.state}`));
	const rq = await api("POST", `/api/acp/messages/${M.id}/requeue`);
	check("requeue → pending again", rq.status === 200 && ["pending", "running"].includes(row(M.id).state), ev(rq));
	const again = await msgDone(M.id, 60_000);
	check("…runs once more (attempts 2) and ends done", again.state === "done" && again.attempts === 2, { state: again.state, attempts: again.attempts });
	const rq2 = await api("POST", `/api/acp/messages/${M.id}/requeue`);
	check("requeue of a done message → refused", rq2.status === 409, ev(rq2));
	await sleep(2000);
	check("no second report", q("SELECT COUNT(*) n FROM agent_messages WHERE recovery_of = ?", M.id)[0].n === 1);
};

// D8 — the runner's claim, called at once from many clients for every slot: the guard holds.
S.D8 = async () => {
	const tok = runnerToken(AID[Z]);
	// Z without runners (loops and runners killed: the watchdog brings them back in ≤ 30 s), six pending in three keys
	const rz = procs().filter((p) => p.agent === Z && p.kind === "runner");
	kill([...rz.map((r) => r.ppid), ...rz.map((r) => r.pid)]);
	await sleep(500);
	const ids = [];
	const dws = [await newWork(Z, `${P}-d8a`), await newWork(Z, `${P}-d8b`), await newWork(Z, `${P}-d8c`)];
	const rz2 = procs().filter((p) => p.agent === Z && p.kind === "runner");
	kill([...rz2.map((r) => r.ppid), ...rz2.map((r) => r.pid)]);
	await sleep(300);
	const tClaim = Date.now();
	for (let i = 0; i < 6; i++) ids.push((await send(Z, "esperá 3", { work: dws[i % 3] })).id);
	const claim = (slot) => raw("POST", `/api/acp/runner/claim?slot=${slot}`, JSON.stringify({ contract: 2 }), { authorization: `Bearer ${tok}` });
	const rs = await Promise.all(Array.from({ length: 24 }, (_, i) => claim((i % 3) + 1)));
	const got = rs.filter((r) => r.status === 200).map((r) => ({ id: r.body.id, slot: r.body.slot }));
	const running = q("SELECT id, slot, context FROM agent_messages WHERE to_id = ? AND state = 'running'", Z);
	const slots = running.map((r) => r.slot);
	const keys = running.map((r) => r.context);
	check("24 concurrent claims (8 per slot): 3 running, one per slot, one per key", running.length === 3 && got.length === 3 && new Set(slots).size === slots.length && new Set(keys).size === keys.length, { got, running });
	note("claims answered", rs.map((r) => r.status).join(","));
	// the real runners find messages running in their slot that nobody works on: what becomes of them
	const fin = [];
	for (const id of ids) fin.push(await msgDone(id, 120_000));
	note("the claimed-by-nobody messages ended as", fin.map((m) => `${m?.id}:${m?.state}:${m?.attempts}`));
	const orphaned = fin.filter((m) => got.some((g) => g.id === m.id));
	note("claimed by nobody → run for real: seconds after the fake claim", orphaned.map((m) => `#${m.id} ${((ms(m.started_at) - tClaim) / 1000).toFixed(1)} s, attempts ${m.attempts}`));
	check("every message ended done (released and run again, never lost)", fin.every((m) => m?.state === "done"), fin.map((m) => `${m?.id}:${m?.state}:${m?.attempts}:${short(m?.note, 60)}`));
};

// D9 — #1092 (#344): a release / result retried after its answer was lost, once another slot claimed the
// message: 409, one run. Runners frozen (SIGSTOP, loops alive) so the claims are ours; needs the PR's build.
S.D9 = async () => {
	const tok = runnerToken(AID[Z]);
	const call = (path, slot, body) => raw("POST", `/api/acp/runner/${path}?slot=${slot}`, JSON.stringify(body), { authorization: `Bearer ${tok}` });
	const rz = procs().filter((p) => p.agent === Z && p.kind === "runner");
	kill(rz.map((r) => r.pid), "SIGSTOP");
	await sleep(23_000);
	const W = await newWork(Z, `${P}-d9`);
	const M = await send(Z, "hola", { work: W });
	const c1 = await call("claim", 1, { contract: 2 });
	check("slot 1 claims M (attempt 1)", c1.status === 200 && c1.body.id === M.id && c1.body.attempts === 1, ev(c1));
	const r1 = await call(`messages/${M.id}/release`, 1, { note: "lab", attempt: 1 });
	check("slot 1 releases it (attempt 1) → pending", r1.status === 200 && row(M.id).state === "pending", ev(r1));
	const c2 = await call("claim", 2, { contract: 2 });
	check("slot 2 claims it (attempt 2)", c2.status === 200 && c2.body.id === M.id && c2.body.attempts === 2, ev(c2));
	const r1b = await call(`messages/${M.id}/release`, 1, { note: "lab retry", attempt: 1 });
	check("slot 1's release retried (lost answer) → 409, M stays running in slot 2", r1b.status === 409 && row(M.id).state === "running" && row(M.id).slot === 2, { r: ev(r1b), state: row(M.id).state, slot: row(M.id).slot });
	const r0 = await call(`messages/${M.id}/release`, 2, { note: "lab" });
	check("a release without attempt → 400", r0.status === 400, ev(r0));
	const s1 = await call(`messages/${M.id}/result`, 1, { state: "done", text: "viejo", attempt: 1 });
	check("a result of attempt 1 (stale) → 409, nothing closed", s1.status === 409 && row(M.id).state === "running", { r: ev(s1), state: row(M.id).state });
	const s2 = await call(`messages/${M.id}/result`, 2, { state: "done", text: "bueno", attempt: 2 });
	const m = row(M.id);
	check("the result of attempt 2 → done with its text; one run (attempts 2)", s2.status === 200 && m.state === "done" && m.result_text === "bueno" && m.attempts === 2, { r: s2.status, state: m.state, text: m.result_text, attempts: m.attempts });
	kill(rz.map((r) => r.pid), "SIGCONT");
	await sleep(3000);
	const after = await msgDone((await send(Z, "hola", { work: W })).id, 60_000);
	check("runners resumed: the agent works normally", after?.state === "done", after?.state);
};

// ══ E · waitReason against the claim ════════════════════════════════════════

// E1 — the slot a key is affine to has no runner: the key waits for it (how long, and what it is told).
S.E1 = async () => {
	// X: run something in C4 on a known slot, then kill that slot's runner loop entirely
	const m = await msgDone((await send(X, "hola", { conv: C4 })).id);
	const slot = m.slot;
	const rn = procs().filter((p) => p.agent === X && (p.kind === "runner" ? p.slot === slot : false));
	// the restart loop is the runner's parent shell
	const loops = rn.map((r) => r.ppid);
	kill([...loops, ...rn.map((r) => r.pid)]);
	await sleep(500);
	const smp = sampler(() => q("SELECT id FROM agent_messages WHERE to_id = ? AND conversation_id = ? AND state IN ('pending','running','done') AND id > ?", X, C4, m.id).map((x) => x.id));
	const t = Date.now();
	const n = await send(X, "hola", { conv: C4 });
	const nd = await msgDone(n.id, 120_000);
	await smp.stop();
	const waited = ms(nd.started_at) - ms(nd.created_at);
	note("affine slot without a runner: time until the message ran, and where", { waited, slot: nd.slot, affineSlot: slot, killed: rn.map((r) => r.pid), loops });
	check("it ran (the watchdog relaunched the slot, or another slot took it)", nd.state === "done", nd.state);
	const rs = smp.reasons(n.id);
	check("waitReason said something true meanwhile (not «starting» for more than 3 s)", startingFor(smp.seen, n.id) <= 3000, { rs, starting: startingFor(smp.seen, n.id), waited });
	void t;
};

// E1n — #1100's negative case: a LIVE slot (open session) whose claim connection is gone (runner frozen
// with SIGSTOP: loop alive, no claim in flight) keeps its key — no other slot takes it, nothing relaunched.
S.E1n = async () => {
	const m0 = await msgDone((await send(X, "hola", { conv: C3 })).id);
	const L = m0.slot;
	const rn = procs().filter((p) => p.agent === X && p.kind === "runner" && p.slot === L);
	check("the key's slot has one live runner", rn.length === 1, rn.map((r) => r.pid));
	kill(rn.map((r) => r.pid), "SIGSTOP");
	await sleep(23_000); // its long-poll claim ends (≤ 20 s): no claim in flight from now on
	const smp = sampler(() => q("SELECT id FROM agent_messages WHERE to_id = ? AND conversation_id = ? AND id > ?", X, C3, m0.id).map((x) => x.id));
	const n = await send(X, "hola", { conv: C3 });
	await sleep(15_000);
	const st = row(n.id);
	const runners = procs().filter((p) => p.agent === X && p.kind === "runner" && p.slot === L);
	check("15 s later: still pending (no other slot took the key)", st.state === "pending", { state: st.state, slot: st.slot });
	check("…and no second runner was launched for that slot (the probe saw a live loop)", runners.length === 1 && runners[0].pid === rn[0].pid, runners.map((r) => r.pid));
	kill(rn.map((r) => r.pid), "SIGCONT");
	const nd = await msgDone(n.id, 60_000);
	await smp.stop();
	check("resumed: it runs in its own slot", nd?.state === "done" && nd.slot === L, { state: nd?.state, slot: nd?.slot, L });
	note("what /agents said meanwhile", smp.reasons(n.id));
};

// E2 — after everything: nothing pending is left with its agent idle (a reason stuck after its condition went).
S.E2 = async () => {
	await sleep(5000);
	const left = q("SELECT id, to_id, state, conversation_id, context FROM agent_messages WHERE to_id IN (?, ?, ?) AND state IN ('pending', 'running')", X, Y, Z);
	const ag = (await api("GET", "/api/acp/agents")).body.filter((a) => [X, Y, Z].includes(a.name));
	check("no message pending or running once the lab is idle", left.length === 0, { left, queues: ag.map((a) => ({ n: a.name, q: a.queue })) });
};

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
	await setup();
	const order = ["A1", "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "C1", "C2", "C3", "C4", "C5", "C5t", "C6", "C7", "D1", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "E1", "E1n", "B10", "E2"];
	for (const k of order) {
		if (ONLY.length && !ONLY.includes(k)) continue;
		SCEN = k;
		const s = Date.now();
		try {
			await S[k]();
		} catch (err) {
			check("scenario ran to the end", false, err.stack ?? String(err));
		}
		console.log(`---- ${k} ${Math.round((Date.now() - s) / 1000)} s`);
	}
	const pass = results.filter((r) => r.ok === true).length;
	console.log(`\n${pass} PASS / ${failures} FAIL / ${results.filter((r) => r.note).length} NOTE — prefix ${P}`);
	if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify({ prefix: P, at: new Date().toISOString(), results }, null, 1));
	process.exit(failures ? 1 : 0);
}
void existsSync;
main().catch((e) => {
	console.error(e);
	process.exit(2);
});
