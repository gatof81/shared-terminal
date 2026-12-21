#!/usr/bin/env node
// R46 lab validation (#957): R45 d0692490 (v57) → main a21b61c1 (v58: D-4 refund
// trigger), D-3 (interrupted runs as «missing»), I-1 (effort per usage entry),
// #1097 (the reviewer opens a bug under what it reviews) and the rollback (R45
// on the v58 database). The local lab of 5d-sim/local/lab.sh (fake Docker, the
// real runner with TMP_ROOT patched, the deterministic test agent). $LAB/src is a
// symlink to $FROM_SRC until `M` swaps it to $TO_SRC.
//
//   LAB=… node r46.mjs setup M D4 D3 I1 B1097 RB
//
// Every check reads its evidence from somewhere else than the call that acted.
// database file (read-only), /proc, the runner's logs and files, the backend log.
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync, utimesSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const LAB = process.env.LAB ?? "/tmp/st-tmp/r46/lab";
const PB = Number(process.env.PORT_BASE ?? 20900);
const ST = `http://127.0.0.1:${PB + 10}`;
const GH = `http://127.0.0.1:${PB + 1}`;
const DB_PATH = `${LAB}/db/n.sqlite`;
const FROM_SRC = process.env.FROM_SRC ?? "/tmp/st-tmp/r46/from/src";
const TO_SRC = process.env.TO_SRC ?? "/tmp/st-tmp/r46/to/src";
const TO_SHA = process.env.TO_SHA ?? "a21b61c168333ca51ef2abc2a210efd7cc422f7e";
const FROM_SHA = process.env.FROM_SHA ?? "d0692490d3acfdb9c4cdded2bbc3c7ab71ede6ed";
const LABSH = new URL("../5d-sim/local/lab.sh", import.meta.url).pathname;
const STATE = `${LAB}/r46-state.json`;
const PAUSE_FILE = `${LAB}/claim-pause.json`;
const RUNTIME = `${LAB}/ws/.acp-runtime/st`;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const short = (s, n = 300) => String(typeof s === "string" ? s : (JSON.stringify(s) ?? "")).replace(/\s+/g, " ").slice(0, n);
const t0 = Date.now();
let SCEN = "";
let failures = 0;
const results = [];
function check(name, ok, evidence) {
	console.log(`${ok ? "PASS" : "FAIL"} [${Math.round((Date.now() - t0) / 1000)}s] ${SCEN}: ${name}${evidence === undefined ? "" : ` — ${short(evidence, 500)}`}`);
	if (!ok) failures++;
	results.push({ scen: SCEN, name, ok: !!ok, evidence });
	return ok;
}
function note(name, evidence) {
	console.log(`NOTE [${Math.round((Date.now() - t0) / 1000)}s] ${SCEN}: ${name}${evidence === undefined ? "" : ` — ${short(evidence, 600)}`}`);
	results.push({ scen: SCEN, name, note: true, evidence });
}
const S = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const save = () => writeFileSync(STATE, JSON.stringify(S, null, 1));

// ── HTTP ──────────────────────────────────────────────────────────────────
let cookie = "";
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
async function api(method, path, body) {
	await auth();
	for (let i = 0; ; i++)
		try {
			const res = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
			const text = await res.text();
			let json = null;
			try {
				json = text ? JSON.parse(text) : null;
			} catch {}
			return { status: res.status, body: json ?? text };
		} catch (e) {
			if (i > 60) throw e;
			await sleep(1000);
		}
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
const ms = (iso) => (iso ? Date.parse(iso.endsWith("Z") || iso.includes("+") ? iso : `${iso.replace(" ", "T")}Z`) : Number.NaN);
const TERMINAL = ["done", "uncertain", "failed"];
const msgDone = (id, t = 120_000) => until(async () => (TERMINAL.includes(row(id)?.state) ? row(id) : null), t);
const msgState = (id, state, t = 30_000) => until(async () => (row(id)?.state === state ? row(id) : null), t);
const counter = (m) => Number(/sesión ACP: (\d+) mensajes/.exec(m?.result_text ?? "")?.[1] ?? Number.NaN);
const dur = (m) => ms(m.finished_at) - ms(m.started_at);

// ── Lab ───────────────────────────────────────────────────────────────────
const lab = (...args) => execFileSync("bash", [LABSH, ...args], { env: { ...process.env, LAB, PORT_BASE: String(PB) }, stdio: ["ignore", "pipe", "pipe"] }).toString();
const beLog = () => readFileSync(`${LAB}/be.log`, "utf8").split("\n").filter(Boolean);
const logMsgs = (from = 0) => beLog().slice(from).map((l) => { try { return JSON.parse(l).msg ?? l; } catch { return l; } });
async function restartBackend(between = null, mode = "stop") {
	lab("be", mode);
	if (between) await between();
	const from = beLog().length;
	lab("be", "start");
	cookie = "";
	return from;
}
const pauseCli = (verb) =>
	execFileSync("node", ["dist/claimPauseCli.js", verb], { cwd: `${LAB}/src/backend`, env: { ...process.env, ST_CLAIM_PAUSE_FILE: PAUSE_FILE } }).toString().trim();

// ── Agents, messages, works ───────────────────────────────────────────────
const P = S.P ?? `r${randomBytes(2).toString("hex")}`;
const X = `${P}x`; // 2 slots, parallel conversations
const Y = `${P}y`; // 1 slot
const Z = `${P}z`; // 3 slots, works
const REPO = "st-lab/r46";
const TOKEN = S.TOKEN ?? `ghs_r43${randomBytes(12).toString("hex")}`;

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
			const st = env.find((e) => e.startsWith("RUNNER_STATE="))?.slice(13) ?? null;
			out.push({ pid: Number(p), agent, kind, cmd, state: st, start: Number(f[19]), slot: Number(/runner\.mjs (\d)$/.exec(cmd)?.[1] ?? (kind === "runner" ? 1 : 0)) });
		} catch {}
	}
	return out;
}
const runners = (a) => procs().filter((p) => p.agent === a && p.kind === "runner").sort((x, y) => x.slot - y.slot);
const stateDir = (a) => runners(a)[0]?.state ?? S.stateDirs?.[a];

async function newAgent(name, slots, parallel, projectId = S.PA) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId } });
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	S.SID[name] = r.body.sessionId;
	const a = await until(async () => {
		const x = (await api("GET", "/api/acp/agents")).body.find((y) => y.name === name);
		return x?.runnerSeenAt ? x : null;
	}, 90_000);
	if (!a) throw new Error(`runner @${name} never online`);
	const p = await api("PATCH", `/api/acp/agents/${name}`, { maxConcurrency: slots, parallelConversations: parallel });
	if (p.status !== 200) throw new Error(`patch ${name}: ${ev(p)}`);
	await until(async () => runners(name).length >= slots, 30_000);
}
const newConv = async (title, projectId = S.PA) => {
	const r = await api("POST", "/api/acp/conversations", { projectId, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
async function send(to, body, { conv, work, task, clientId } = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, ...(conv ? { conversationId: conv } : {}), ...(work ? { work } : {}), ...(task ? { task } : {}), clientId: clientId ?? randomUUID() });
	if (r.status !== 201 && r.status !== 200) throw new Error(`send ${to}: ${ev(r)}`);
	return Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body);
}
async function stCmd(agent, args, opts = {}) {
	const m = await send(agent, `st: ${args}`, opts);
	const done = await msgDone(m.id, 120_000);
	const text = done?.result_text ?? "";
	return { msg: m, done, text, code: Number(/→ exit (\d+)/.exec(text)?.[1] ?? -1) };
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
const task = async (body) => {
	const r = await api("POST", "/api/acp/tasks", { ...(body.parentId ? {} : { projectId: S.PA }), ...body });
	if (r.status !== 201 && r.status !== 200) throw new Error(`task: ${ev(r)}`);
	return r.body.task ?? r.body;
};
const taskRow = (id) => q("SELECT * FROM tasks WHERE id = ?", id)[0];
const sha256 = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
/** The test agent's session files of an agent: {sessionId: {prompts, protocolUpdates}}. */
function sessionsOf(agent) {
	const dir = `${stateDir(agent)}/test-agent`;
	const out = {};
	for (const f of existsSync(dir) ? readdirSync(dir) : [])
		if (/^session-.*\.json$/.test(f)) {
			const s = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
			out[f.slice(8, -5)] = { prompts: s.prompts, protocolUpdates: s.protocolUpdates ?? 0 };
		}
	return out;
}
const runnerLog = (agent) => {
	const dir = `${stateDir(agent)}/log`;
	return existsSync(dir) ? readdirSync(dir).sort().map((f) => `${f}: ${readFileSync(`${dir}/${f}`, "utf8")}`).join("\n") : "";
};
/** The runners' own logs (the fake container's /tmp/st-acp-runner-<slot>.log): lines matching re. */
function runnerLines(re) {
	const out = [];
	for (const c of existsSync(`${LAB}/fk`) ? readdirSync(`${LAB}/fk`) : [])
		for (const f of existsSync(`${LAB}/fk/${c}/tmp`) ? readdirSync(`${LAB}/fk/${c}/tmp`) : [])
			if (/^st-acp-runner(-\d)?\.log$/.test(f))
				for (const l of readFileSync(`${LAB}/fk/${c}/tmp/${f}`, "utf8").split("\n")) if (re.test(l)) out.push(l);
	return out;
}
/** A running execution of `agent` (its st blocked on a FIFO): its session token, released by writing the body. */
async function execution(agent, conv, to) {
	const fifo = `${LAB}/exec-${randomBytes(3).toString("hex")}.fifo`;
	execFileSync("mkfifo", [fifo]);
	const m = await send(agent, `st: send @${to} -f ${fifo}`, { conv });
	const stp = await until(async () => procs().find((p) => p.agent === agent && p.cmd.includes(fifo)), 30_000);
	const env = Object.fromEntries(readFileSync(`/proc/${stp.pid}/environ`, "latin1").split("\0").filter(Boolean).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
	return { msg: m, env: { ST_TOKEN: env.ST_TOKEN, ST_URL: env.ST_URL, ST_AGENT: agent }, release: async (body = "fin") => { writeFileSync(fifo, body); return msgDone(m.id, 60_000); } };
}
const headers = (agent) => {
	const f = `${stateDir(agent)}/test-agent/headers.ndjson`;
	return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};

const SC = {};

// ══ R43-specific helpers ════════════════════════════════════════════════════
const V = `${P}v`; // 1 slot: reviewer (E3), the other agent that verifies knowledge
const W = `${P}w`; // 1 slot, in the SECOND project (isolation)
const ck = (status, conclusion = null) => ({ type: "check", name: "Backend", status, conclusion, appId: 15368, databaseId: Math.floor(Math.random() * 1e6), isRequired: true });
const waitsAll = () => q("SELECT * FROM external_waits ORDER BY id");
const schemaOf = (tbl) => q("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') ORDER BY type, name", tbl);
const triggersNaming = (tbl) => q("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' AND tbl_name != ? AND sql LIKE ?", tbl, `%${tbl}%`).map((r) => `${r.tbl_name}.${r.name}`).sort();
const waitId = (text) => Number(/(?:espera|wait) #?(\d+)/i.exec(text)?.[1] ?? Number.NaN);
async function agentCall(env, method, path, body) {
	const r = await fetch(`${env.ST_URL}/api/acp${path}`, { method, headers: { authorization: `Bearer ${env.ST_TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
	const t = await r.text();
	let j = null;
	try {
		j = t ? JSON.parse(t) : null;
	} catch {}
	return { status: r.status, body: j ?? t };
}
const backendEnv = () => {
	const env = { ...process.env };
	for (const f of [`${LAB}/env`, `${LAB}/env.extra`])
		if (existsSync(f))
			for (const l of readFileSync(f, "utf8").split("\n")) {
				const i = l.indexOf("=");
				if (i > 0 && !l.startsWith("#")) env[l.slice(0, i)] = l.slice(i + 1);
			}
	return env;
};
const npmRun = (src, args, env = backendEnv()) => {
	try {
		return { code: 0, out: execFileSync("node", ["--disable-warning=ExperimentalWarning", ...args], { cwd: `${src}/backend`, env, stdio: ["ignore", "pipe", "pipe"] }).toString() };
	} catch (e) {
		return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
	}
};


// ══ Functional scenarios on TO (integration/e6, v57) ═══════════════════════════
const view = async (id) => (await api("GET", `/api/acp/tasks/${id}`)).body?.task;
const reasonOf = async (id) => (await view(id))?.continuation?.reason ?? null;
const conts = (taskId) => q("SELECT * FROM external_waits WHERE kind = 'continuation' AND task_id = ? ORDER BY id", taskId);
const contsOf = (agent) => q("SELECT * FROM external_waits WHERE kind = 'continuation' AND agent = ? ORDER BY id", agent);
const delivered = (rows) => rows.filter((w) => w.delivery === "delivered");
const automationOf = async (pid = S.PA) => (await api("GET", `/api/acp/projects/${pid}/automation`)).body;
const setMode = async (continuation, pid = S.PA) => {
	const r = await api("PATCH", `/api/acp/projects/${pid}/automation`, { continuation });
	if (r.status !== 200) throw new Error(`continuation ${continuation}: ${ev(r)}`);
	return r.body;
};
const setAutomation = async (automation, pid = S.PA) => {
	const r = await api("PATCH", `/api/acp/projects/${pid}/automation`, { automation });
	if (r.status !== 200) throw new Error(`automation ${automation}: ${ev(r)}`);
};
const patchTask = async (id, body) => api("PATCH", `/api/acp/tasks/${id}`, { version: taskRow(id).version, ...body });
const approve = async (id) => api("POST", `/api/acp/tasks/${id}/scope-approved`, { version: taskRow(id).version });
const idleAgent = (a) => until(async () => q("SELECT count(*) n FROM agent_messages WHERE to_id = ? AND state IN ('pending','running')", a)[0].n === 0, 120_000, 300);
/** Wait until nothing continuation-related moves for `quiet` ms (the chain settled). */
async function settle(quiet = 6000, max = 180_000) {
	const end = Date.now() + max;
	let last = "";
	let since = Date.now();
	while (Date.now() < end) {
		const sig = JSON.stringify(q("SELECT count(*) n, max(id) m FROM external_waits")[0]) + JSON.stringify(q("SELECT count(*) n FROM agent_messages WHERE state IN ('pending','running')")[0]) + JSON.stringify(q("SELECT max(id) m FROM agent_messages")[0]);
		if (sig !== last) {
			last = sig;
			since = Date.now();
		} else if (Date.now() - since >= quiet) return true;
		await sleep(500);
	}
	return false;
}
const sysBodies = (agent) => q("SELECT m.id, m.body, m.context, m.conversation_id, m.state, w.outcome_json FROM agent_messages m JOIN external_waits w ON w.id = m.wait_id WHERE m.to_id = ? AND w.kind = 'continuation' ORDER BY m.id", agent);

// ══ R46 (#957): v57 → v58 (D-4), D-3, I-1, #1097, rollback ══════════════════
const tk = (id) => q("SELECT id, requests_used r, budget_used b, root_id, parent_id FROM tasks WHERE id = ?", id)[0];
const cnt = (taskId) => {
	const t = tk(taskId);
	return { r: t.r, b: tk(t.root_id ?? t.id).b };
};
const lastSent = (from, to, taskId = null) => q("SELECT * FROM agent_messages WHERE from_id = ? AND to_id = ? AND task_id IS ? ORDER BY id DESC LIMIT 1", from, to, taskId)[0];
/** Keep `agent` (1 slot) busy for `secs`, so what is sent to it waits `pending`. */
async function busy(agent, secs, conv) {
	const m = await send(agent, `esperá ${secs}`, { conv });
	const r = await msgState(m.id, "running", 60_000);
	if (!r) throw new Error(`@${agent} never started the busy message`);
	return m;
}
const invariants = (src) => {
	const r = npmRun(src, ["dist/acpInvariants.js", DB_PATH, "--json"]);
	try {
		return { code: r.code, ...JSON.parse(r.out.slice(r.out.indexOf("{"))) };
	} catch {
		return { code: r.code, raw: r.out.slice(0, 600) };
	}
};
const invSummary = (r) => Object.fromEntries((r.checks ?? []).map((c) => [`${c.class}:${c.code}`, c.findings?.map((f) => f.ref).join(" ") ?? c.count]));
// db:baseline refuses a live database: it reads a backup taken now (the TO build's backup tool).
const baselineConsistency = (src) => {
	const dir = `${LAB}/bl-${Date.now()}`;
	const b = npmRun(src, ["dist/backup.js", "backup", dir], { ...backendEnv(), LOG_LEVEL: "error" });
	if (b.code !== 0) return { raw: `backup: ${b.out.slice(0, 300)}` };
	const r = npmRun(src, ["dist/acp/baseline.js", `${dir}/db.sqlite`, "--json"], { ...backendEnv(), LOG_LEVEL: "warn" });
	execFileSync("rm", ["-rf", dir]);
	try {
		const j = JSON.parse(r.out.slice(r.out.indexOf("{")));
		return { req: j.consistency.requestsUsedMismatch.value, goal: j.consistency.budgetUsedMismatch.value };
	} catch {
		return { raw: r.out.slice(0, 400) };
	}
};
const allTables = () => q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
const rowCounts = () => Object.fromEntries(allTables().map((t) => [t, q(`SELECT count(*) n FROM "${t}"`)[0].n]));
const schemaAll = () => q("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
const usageOf = (id) => {
	const u = row(id)?.usage_json;
	return u ? JSON.parse(u) : null;
};
const entriesOf = (u) => (Array.isArray(u) ? u : u ? [u] : []);
async function uncertainOf(from, to, taskId, conv) {
	const r = await stCmd(from, `send @${to} --task ${taskId} "adaptador muere"`, { conv });
	const m = lastSent(from, to, taskId);
	const d = await until(async () => (["uncertain", "done", "failed"].includes(row(m.id)?.state) ? row(m.id) : null), 90_000);
	return { send: r, id: m.id, state: d?.state };
}

// ══ setup on FROM (R45 d0692490, v57): one project, four agents, data and pre-v58 rows ══
SC.setup = async () => {
	S.P = P;
	S.SID = {};
	S.PA = (await api("POST", "/api/projects", { name: `R46 A ${P}`, clientRequestId: randomUUID() })).body.projectId;
	await Promise.all([newAgent(X, 2, true), newAgent(Y, 1, false), newAgent(Z, 1, false), newAgent(V, 1, false)]);
	S.C = {};
	for (const c of ["c1", "c2", "c3", "c4", "c5", "c6"]) S.C[c] = await newConv(c);
	for (const n of [X, Y, Z, V]) {
		const m = await msgDone((await send(n, "hola", { conv: S.C.c1 })).id);
		check(`@${n} answers on the FROM build`, m?.state === "done", short(m?.result_text, 100));
	}
	S.stateDirs = Object.fromEntries([X, Y, Z, V].map((n) => [n, stateDir(n)]));
	S.ledgerFrom = q("SELECT max(version) v FROM schema_migrations")[0].v;
	check("FROM ledger 57", S.ledgerFrom === 57, S.ledgerFrom);
	S.RA = (await task({ title: `raíz R46 ${P}`, type: "epic" })).id;
	S.T0 = (await task({ title: `T0 pre-v58 ${P}`, parentId: S.RA, assignee: Y })).id;
	// Data: agent requests with a task, done.
	for (let i = 0; i < 3; i++) {
		const r = await stCmd(X, `send @${Z} --task ${S.T0} dato-${i}`, { conv: S.C.c2 });
		if (r.code !== 0) throw new Error(`send dato-${i}: ${r.text}`);
	}
	await idleAgent(Z);
	// Pre-v58: a request cancelled before it ran keeps its spend (R45, no refund).
	const b0 = await busy(Y, 25, S.C.c3);
	const before = cnt(S.T0);
	const s = await stCmd(X, `send @${Y} --task ${S.T0} pedido-pre`, { conv: S.C.c2 });
	const pm = lastSent(X, Y, S.T0);
	const mid = cnt(S.T0);
	const c = await api("POST", `/api/acp/messages/${pm.id}/cancel`, {});
	const after = cnt(S.T0);
	check("FROM: a pending request cancelled unrun keeps its spend (R45: no refund)", s.code === 0 && pm.state === "pending" && pm.attempts === 0 && c.status === 200 && mid.r === before.r + 1 && after.r === mid.r && after.b === mid.b, { before, mid, after, cancel: c.status });
	S.preCancelled = pm.id;
	await msgDone(b0.id, 60_000);
	// Pre-v58: an uncertain run with a task (D-3 must count it after the upgrade).
	const u = await uncertainOf(X, Y, S.T0, S.C.c2);
	check("FROM: an interrupted run with a task (uncertain)", u.state === "uncertain", u);
	S.preUncertain = u.id;
	await settle(4000);
	S.t0From = cnt(S.T0);
	S.countsFrom = rowCounts();
	S.schemaFrom = schemaAll();
	note("FROM row counts", S.countsFrom);
	save();
};

// ══ M · v57 → v58: db:migrate-check (data, twice; fresh), then the real upgrade ══
SC.M = async () => {
	lab("be", "stop");
	const bk = `${LAB}/bk-v57`;
	execFileSync("rm", ["-rf", bk]);
	const b = npmRun(FROM_SRC, ["dist/backup.js", "backup", bk]);
	check("M1 backup of the v57 database (FROM build)", b.code === 0 && existsSync(`${bk}/db.sqlite`), short(b.out, 300));
	const mcs = [1, 2].map(() => npmRun(TO_SRC, ["dist/migrateCheck.js", bk], { ...backendEnv(), LOG_LEVEL: "warn" }));
	mcs.forEach((mc, i) => writeFileSync(`${LAB}/migrate-check-v57-${i + 1}.out`, mc.out));
	const hashes = (o) => o.split("\n").filter((l) => /[0-9a-f]{16,}/.test(l)).join("\n");
	check("M2 db:migrate-check v57 → v58 on the data copy: PASS, exit 0", mcs[0].code === 0 && /PASS/.test(mcs[0].out), short(mcs[0].out.split("\n").filter((l) => /PASS|FAIL|verdict|pending|58|trigger/i.test(l)).join(" | "), 900));
	check("M3 …twice: the same verdict and the same hashes", mcs[1].code === 0 && hashes(mcs[0].out) === hashes(mcs[1].out) && hashes(mcs[0].out).length > 0, { lines: hashes(mcs[0].out).split("\n").length });
	// M4: a fresh v57 database (db:init by the FROM build), its backup, the check.
	const F = `${LAB}/fresh`;
	execFileSync("rm", ["-rf", F]);
	execFileSync("mkdir", ["-p", `${F}/ws`]);
	const envF = { ...backendEnv(), DB_PATH: `${F}/n.sqlite`, WORKSPACE_ROOT: `${F}/ws`, LOG_LEVEL: "warn" };
	const init = npmRun(FROM_SRC, ["-e", "require('./dist/db.js').initDb().then(()=>process.exit(0),(e)=>{console.error(e.message);process.exit(1)})"], envF);
	const bF = init.code === 0 ? npmRun(FROM_SRC, ["dist/backup.js", "backup", `${F}/bk`], envF) : init;
	const mcF = bF.code === 0 ? [1, 2].map(() => npmRun(TO_SRC, ["dist/migrateCheck.js", `${F}/bk`], envF)) : [bF, bF];
	writeFileSync(`${LAB}/migrate-check-fresh.out`, mcF[0].out);
	check("M4 db:migrate-check v57 → v58 on a fresh database: PASS twice, same hashes", mcF[0].code === 0 && mcF[1].code === 0 && hashes(mcF[0].out) === hashes(mcF[1].out), short(mcF[0].out.split("\n").filter((l) => /PASS|FAIL|verdict|pending/i.test(l)).join(" | "), 400));
	// M5: the real upgrade.
	execFileSync("ln", ["-sfn", TO_SRC, `${LAB}/src`]);
	writeFileSync(`${LAB}/env.extra`, `ST_BUILD_SHA=${TO_SHA}\nACP_MAX_CHAIN=4\n`);
	const from = beLog().length;
	lab("be", "start");
	cookie = "";
	const log = logMsgs(from);
	const applied = log.filter((l) => /applying migration/.test(l));
	check("M5 the TO build applies v58 once at boot, nothing else", applied.length === 1 && /applying migration 58/.test(applied[0]) && log.some((l) => /migrations complete \(1 applied\)/.test(l)), applied);
	check("…ledger 58", q("SELECT max(version) v FROM schema_migrations")[0].v === 58);
	const sAfter = schemaAll();
	const key = (o) => `${o.type}:${o.name}:${o.sql}`;
	const added = sAfter.filter((o) => !S.schemaFrom.some((x) => key(x) === key(o))).map((o) => `${o.type}:${o.name}`);
	const gone = S.schemaFrom.filter((o) => !sAfter.some((x) => key(x) === key(o))).map((o) => `${o.type}:${o.name}`);
	check("M6 the schema only gains trigger trg_task_request_refunded (nothing changed or dropped)", added.join() === "trigger:trg_task_request_refunded" && gone.length === 0, { added, gone });
	const cAfter = rowCounts();
	// The boot itself writes: the migration's ledger row; nothing else may differ before any traffic.
	const diff = Object.keys({ ...S.countsFrom, ...cAfter }).filter((t) => S.countsFrom[t] !== cAfter[t]);
	check("M7 every table keeps its row count (only schema_migrations +1)", diff.join() === "schema_migrations" && cAfter.schema_migrations === S.countsFrom.schema_migrations + 1, { diff: Object.fromEntries(diff.map((t) => [t, [S.countsFrom[t], cAfter[t]]])) });
	check("…no row rewritten: the pre-v58 cancelled request keeps its spend (no retroactive refund)", !!row(S.preCancelled).cancelled_at && JSON.stringify(cnt(S.T0)) === JSON.stringify(S.t0From), { from: S.t0From, now: cnt(S.T0) });
	const ic = q("PRAGMA integrity_check")[0];
	check("M8 integrity_check ok, no FK violation", Object.values(ic)[0] === "ok" && q("PRAGMA foreign_key_check").length === 0);
	const inv = invariants(TO_SRC);
	S.invAfterM = invSummary(inv);
	check("M9 acp:invariants (TO) on the upgraded database: no violation; budget-overcounted (info) names T0", inv.violations === 0 && String(S.invAfterM["info:budget-overcounted"] ?? "").includes(`t:${S.T0}`), S.invAfterM);
	const bl = baselineConsistency(TO_SRC);
	check("M10 db:baseline: the only counter mismatches are T0 and its goal (cancelled unrun before v58)", bl.req?.tasks === 1 && bl.goal?.goals === 1, bl);
	const m = await msgDone((await send(X, "hola", { conv: S.C.c1 })).id);
	check("M11 the agents answer on the TO build", m?.state === "done", short(m?.result_text, 100));
	S.upgraded = true;
	save();
};

SC.BL = async () => {
	const bl = baselineConsistency(TO_SRC);
	check("M10 db:baseline (TO, on a backup of the upgraded database): the only counter mismatches are T0 and its goal", bl.req?.tasks === 1 && bl.goal?.goals === 1, bl);
};

// ══ D4 · cancel before running gives the budget back (v58) ══════════════════════
SC.D4 = async () => {
	const T1 = (await task({ title: `T1 D-4 ${P}`, parentId: S.RA, assignee: Y })).id;
	S.T1 = T1;
	const b1 = await busy(Y, 60, S.C.c3);
	// a) X's pending request, cancelled by the person.
	const c0 = cnt(T1);
	const s1 = await stCmd(X, `send @${Y} --task ${T1} pedido-d4a`, { conv: S.C.c2 });
	const m1 = lastSent(X, Y, T1);
	const c1 = cnt(T1);
	const k1 = await api("POST", `/api/acp/messages/${m1.id}/cancel`, {});
	const c2 = cnt(T1);
	const r1 = row(m1.id);
	check("D4a a pending request (attempts 0) cancelled: requests_used and budget_used back, by the cancel itself", s1.code === 0 && c1.r === c0.r + 1 && c1.b === c0.b + 1 && k1.status === 200 && c2.r === c0.r && c2.b === c0.b && r1.state === "failed" && !!r1.cancelled_at && r1.attempts === 0, { c0, c1, c2, cancel: k1.status, state: r1.state });
	const k1b = await api("POST", `/api/acp/messages/${m1.id}/cancel`, {});
	check("D4b cancelling it again: 409, nothing more given back", k1b.status === 409 && JSON.stringify(cnt(T1)) === JSON.stringify(c2), { status: k1b.status, c: cnt(T1) });
	// c) cancelled by its sender (st cancel).
	const s2 = await stCmd(X, `send @${Y} --task ${T1} pedido-d4c`, { conv: S.C.c2 });
	const m2 = lastSent(X, Y, T1);
	const c3 = cnt(T1);
	const k2 = await stCmd(X, `cancel ${m2.id}`, { conv: S.C.c2 });
	const c4 = cnt(T1);
	check("D4c st cancel by the sender: refunded too", s2.code === 0 && k2.code === 0 && c4.r === c3.r - 1 && c4.b === c3.b - 1, { c3, c4, out: short(k2.text, 120) });
	await msgDone(b1.id, 90_000);
	// d) one with an attempt (uncertain, requeued by the person) keeps its cost.
	const u = await uncertainOf(X, Y, T1, S.C.c2);
	const b2 = await busy(Y, 40, S.C.c3);
	const rq = await api("POST", `/api/acp/messages/${u.id}/requeue`, {});
	const pend = await msgState(u.id, "pending", 10_000);
	const c5 = cnt(T1);
	const k3 = await api("POST", `/api/acp/messages/${u.id}/cancel`, {});
	const c6 = cnt(T1);
	check("D4d a requeued request (attempts 1) cancelled while pending keeps its cost", u.state === "uncertain" && rq.status === 200 && pend?.attempts >= 1 && k3.status === 200 && JSON.stringify(c6) === JSON.stringify(c5), { attempts: pend?.attempts, c5, c6, cancel: k3.status });
	S.d4Requeued = u.id;
	// e) a person's message cancelled: never counted, nothing given back.
	const om = await send(Y, "del-owner", { conv: S.C.c3, task: T1 });
	const c7 = cnt(T1);
	const k4 = await api("POST", `/api/acp/messages/${om.id}/cancel`, {});
	check("D4e the person's message (not counted) cancelled: counters unchanged", k4.status === 200 && JSON.stringify(cnt(T1)) === JSON.stringify(c7), { c7, after: cnt(T1) });
	await msgDone(b2.id, 90_000);
	// f) the cap is not bypassed: goal budget 2.
	const RC = (await task({ title: `raíz tope ${P}`, type: "epic", budgetLimit: 2 })).id;
	const TC = (await task({ title: `TC ${P}`, parentId: RC, assignee: Y })).id;
	const b3 = await busy(Y, 60, S.C.c3);
	const f1 = await stCmd(X, `send @${Y} --task ${TC} tope-1`, { conv: S.C.c2 });
	const f2 = await stCmd(X, `send @${Y} --task ${TC} tope-2`, { conv: S.C.c2 });
	const m2b = lastSent(X, Y, TC);
	const f3 = await stCmd(X, `send @${Y} --task ${TC} tope-3`, { conv: S.C.c2 });
	const kc = await api("POST", `/api/acp/messages/${m2b.id}/cancel`, {});
	const afterCancel = cnt(TC);
	const f4 = await stCmd(X, `send @${Y} --task ${TC} tope-4`, { conv: S.C.c2 });
	const f5 = await stCmd(X, `send @${Y} --task ${TC} tope-5`, { conv: S.C.c2 });
	check("D4f goal cap 2: the 3rd refused; cancelling one unrun frees exactly one; the next past the cap refused again", f1.code === 0 && f2.code === 0 && f3.code !== 0 && /budget|presupuesto/i.test(f3.text) && kc.status === 200 && afterCancel.b === 1 && f4.code === 0 && f5.code !== 0 && cnt(TC).b === 2, { codes: [f1.code, f2.code, f3.code, f4.code, f5.code], afterCancel, end: cnt(TC), f3: short(f3.text, 140) });
	await msgDone(b3.id, 90_000);
	// g) ACP_MAX_CHAIN (4 in this lab) counts the chain's request rows, cancelled included.
	const b4 = await busy(Y, 60, S.C.c3);
	const ex = await execution(X, S.C.c4, Y);
	const codes = [];
	for (let i = 1; i <= 5; i++) {
		const r = await agentCall(ex.env, "POST", "/messages", { to: Y, body: `cadena-${i}`, clientId: randomUUID() });
		codes.push(r.status === 201 || r.status === 200 ? "ok" : `${r.status}:${r.body?.error}`);
		const id = r.body?.id ?? r.body?.message?.id ?? (Array.isArray(r.body) ? r.body[0]?.id : null);
		if (id) await agentCall(ex.env, "POST", `/messages/${id}/cancel`, {});
	}
	await ex.release("fin cadena");
	const chainRows = q("SELECT count(*) n FROM agent_messages WHERE root_id = ? AND kind = 'request' AND from_id = ? AND cancelled_at IS NOT NULL", ex.msg.id, X)[0].n;
	check("D4g ACP_MAX_CHAIN=4: four sends (each cancelled at once) and the fifth refused chain-budget", codes.slice(0, 4).every((c) => c === "ok") && /chain-budget/.test(codes[4]) && chainRows === 4, { codes, chainRows });
	await msgDone(b4.id, 90_000);
	await settle(4000);
	const inv = invariants(TO_SRC);
	const s = invSummary(inv);
	const newViol = Object.keys(s).filter((k) => k.startsWith("violation:"));
	check("D4h acp:invariants: no violation; budget-overcounted still names only T0 (pre-v58)", inv.violations === 0 && newViol.length === 0 && String(s["info:budget-overcounted"] ?? "") === `t:${S.T0}`, s);
	const bl = baselineConsistency(TO_SRC);
	check("D4i db:baseline: still only T0 and its goal mismatched (every v58 refund matches its rows)", bl.req?.tasks === 1 && bl.goal?.goals === 1, bl);
	save();
};

// ══ D3 · interrupted runs count as missing in the subtree's tokens ═══════════════
SC.D3 = async () => {
	const T2 = (await task({ title: `T2 D-3 ${P}`, parentId: S.RA, assignee: Z })).id;
	S.T2 = T2;
	const tokens = async (id) => (await view(id))?.tokens ?? (await api("GET", `/api/acp/tasks/${id}`)).body?.tokens;
	const t0 = await tokens(T2);
	const ok1 = await msgDone((await send(Z, "hola", { conv: S.C.c5, task: T2 })).id);
	const t1 = await tokens(T2);
	check("D3a a completed run: reported +1 (the test agent's minimal usage), missing 0", ok1?.state === "done" && t1?.reported === (t0?.reported ?? 0) + 1 && (t1?.missing ?? 0) === (t0?.missing ?? 0), { t0, t1 });
	// b) an interrupted run (uncertain).
	const u = await send(Z, "adaptador muere", { conv: S.C.c5, task: T2 });
	const ud = await msgDone(u.id, 90_000);
	const t2 = await tokens(T2);
	check("D3b an uncertain run: missing +1, reported unchanged", ud?.state === "uncertain" && t2?.missing === t1.missing + 1 && t2?.reported === t1.reported, { state: ud?.state, t2 });
	// c) a run interrupted, requeued and finished: reported +1 AND missing +1 (its first run).
	const w = await send(Z, "esperá 20", { conv: S.C.c5, task: T2 });
	await msgState(w.id, "running", 60_000);
	await sleep(2000);
	for (const p of procs().filter((p) => p.agent === Z && p.kind === "adapter")) process.kill(p.pid, "SIGKILL");
	const wd = await msgDone(w.id, 90_000);
	const rq = await api("POST", `/api/acp/messages/${w.id}/requeue`, {});
	const wd2 = await until(async () => (row(w.id)?.state === "done" ? row(w.id) : null), 120_000);
	const t3 = await tokens(T2);
	// The uncertain one of (b) is still uncertain: it counts 1; this one: requeues 1 + its usage.
	// Each interruption also brings a recovery report ([st-recovery], from system, same task) that runs and reports usage.
	const recs = q("SELECT count(*) n FROM agent_messages WHERE recovery_of IN (?, ?) AND usage_json IS NOT NULL", u.id, w.id)[0].n;
	check("D3c killed mid-run → uncertain → requeued → done: missing +1 for its lost run (requeues 1), reported +1 for the rerun (+ the recovery reports)", wd?.state === "uncertain" && rq.status === 200 && wd2?.requeues === 1 && !!wd2?.usage_json && t3?.reported === t1.reported + 1 + recs && t3?.missing === t2.missing + 1, { first: wd?.state, requeue: rq.status, recs, t1, t2, t3 });
	// d) the goal's view sums the subtree: the pre-v58 uncertain of T0 counts too.
	const ra = await tokens(S.RA);
	const exp = q(`WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT c.id FROM sub JOIN tasks c ON c.parent_id = sub.id)
		SELECT SUM(CASE WHEN m.state = 'uncertain' THEN 1 ELSE 0 END) + SUM(m.requeues) n FROM sub JOIN agent_messages m ON m.task_id = sub.id WHERE m.cancelled_at IS NULL`, S.RA)[0].n;
	check("D3d the goal's tokens: missing = uncertain runs + requeues of the subtree (the pre-v58 uncertain included)", ra?.missing >= exp && row(S.preUncertain)?.state === "uncertain", { ra, expectedAtLeast: exp });
	// e) observation: a requeued request later cancelled (D-4 d) is not counted (cancelled_at filter).
	const rqc = row(S.d4Requeued ?? 0);
	if (rqc) note("D3e a requeued-then-cancelled request (its first run was interrupted) is left out of missing", { id: rqc.id, requeues: rqc.requeues, attempts: rqc.attempts, cancelled: !!rqc.cancelled_at, t1: await tokens(S.T1) });
	await api("POST", `/api/acp/messages/${u.id}/review`, {});
	save();
};

// ══ I1 · the effort each turn ran with, in every usage entry ═════════════════════
SC.I1 = async () => {
	const runI = async (label) => {
		const m = await msgDone((await send(Z, `hola ${label}`, { conv: S.C.c6 })).id);
		const es = entriesOf(usageOf(m.id));
		return { id: m.id, state: m.state, entries: es.length, efforts: es.map((e) => (e && "effort" in e ? e.effort : "ABSENT")), ctx: /effort (\S+)/.exec(m.result_text ?? "")?.[1] };
	};
	await api("PATCH", `/api/acp/agents/${Z}`, { effort: null });
	const a = await runI("default");
	check("I1a no effort pinned: every entry carries effort \"default\" (the adapter's current level)", a.state === "done" && a.entries >= 1 && a.efforts.every((e) => e === "default"), a);
	const p1 = await api("PATCH", `/api/acp/agents/${Z}`, { effort: "high" });
	const b = await runI("high");
	check("I1b effort changed to high between two messages: the next message's entries carry \"high\"", p1.status === 200 && b.state === "done" && b.efforts.length >= 1 && b.efforts.every((e) => e === "high") && b.ctx === "high", { patch: p1.status, b });
	check("…and the previous message keeps \"default\"", entriesOf(usageOf(a.id)).every((e) => e.effort === "default"));
	const p2 = await api("PATCH", `/api/acp/agents/${Z}`, { model: "claude-haiku-lab", effort: null });
	const c = await runI("haiku");
	check("I1c a model with no effort: effort null (present, not absent)", p2.status === 200 && c.state === "done" && c.efforts.length >= 1 && c.efforts.every((e) => e === null), { patch: p2.status, c });
	await api("PATCH", `/api/acp/agents/${Z}`, { model: "default" });
	const legacy = q("SELECT count(*) n FROM agent_messages WHERE usage_json IS NOT NULL AND usage_json NOT LIKE '%effort%' AND id < ?", a.id)[0].n;
	note("I1d usage rows without effort (written before R46; the reader treats them as unknown)", legacy);
	save();
};

// ══ B1097 · the reviewer of an element opens a bug under it ═══════════════════════
SC.B1097 = async () => {
	const T3 = (await task({ title: `T3 revisada ${P}`, parentId: S.RA, assignee: Z, reviewer: V })).id;
	const ST = (await task({ title: `S historia revisada ${P}`, parentId: S.RA, type: "story", assignee: Z, reviewer: V })).id;
	const T4 = (await task({ title: `T4 no revisada ${P}`, parentId: S.RA, assignee: Z, reviewer: Y })).id;
	const newBug = async (args) => {
		const r = await stCmd(V, `task new ${args}`, { conv: S.C.c6 });
		const id = Number(/#(\d+)/.exec(r.text)?.[1] ?? Number.NaN);
		return { code: r.code, text: short(r.text, 200), row: Number.isNaN(id) ? null : taskRow(id) };
	};
	const b1 = await newBug(`"bug en T3 ${P}" --parent ${T3}`);
	check("B1 the reviewer opens a bug under the task it reviews (default type): created, bug, to its assignee, reviewed by it", b1.code === 0 && b1.row?.type === "bug" && b1.row?.parent_id === T3 && b1.row?.assignee === Z && b1.row?.reviewer === V && b1.row?.created_by === V, b1);
	const b2 = await newBug(`"bug en S ${P}" --parent ${ST}`);
	check("B2 …under the story it reviews: default type bug", b2.code === 0 && b2.row?.type === "bug" && b2.row?.parent_id === ST, b2);
	const b3 = await newBug(`"tarea en S ${P}" --type task --parent ${ST}`);
	check("B3 a common task under the story it reviews: 403 not-coordinator", b3.code !== 0 && /not-coordinator|coordin/i.test(b3.text), b3);
	const b4 = await newBug(`"bug en T4 ${P}" --type bug --parent ${T4}`);
	check("B4 a bug under a task it does not review: 403 not-coordinator", b4.code !== 0 && /not-coordinator|coordin/i.test(b4.text), b4);
	const b5 = await newBug(`"bug con assign ${P}" --parent ${T3} --assign @${Y}`);
	check("B5 the reviewer may name another assignee for its bug", b5.code === 0 && b5.row?.assignee === Y && b5.row?.type === "bug", b5);
	// The person still creates anything; a non-reviewer non-coordinator agent still cannot.
	const p = await task({ title: `tarea persona ${P}`, parentId: ST, type: "task" });
	check("B6 the person still creates a task under the story", taskRow(p.id)?.type === "task" && taskRow(p.id)?.parent_id === ST && taskRow(p.id)?.created_by === "owner", taskRow(p.id) && [taskRow(p.id).type, taskRow(p.id).parent_id]);
	const y = await stCmd(Y, `task new "Y sin revisar ${P}" --parent ${T3}`, { conv: S.C.c6 });
	check("B7 another agent (neither coordinator nor reviewer of T3): 403", y.code !== 0 && /not-coordinator|coordin/i.test(y.text), short(y.text, 160));
	save();
};

// ══ RB · rollback: the FROM build (R45) on the v58 database, then forward again ══
SC.RB = async () => {
	lab("be", "stop");
	execFileSync("ln", ["-sfn", FROM_SRC, `${LAB}/src`]);
	writeFileSync(`${LAB}/env.extra`, `ST_BUILD_SHA=${FROM_SHA}\nACP_MAX_CHAIN=4\n`);
	const from = beLog().length;
	lab("be", "start");
	cookie = "";
	const log = logMsgs(from);
	check("RB1 R45 boots on the v58 database: no migration, schema up to date, ledger stays 58", log.some((l) => /migrations complete \(schema up to date\)/.test(l)) && !log.some((l) => /applying migration/.test(l)) && q("SELECT max(version) v FROM schema_migrations")[0].v === 58, log.filter((l) => /migration/.test(l)));
	const ms1 = await Promise.all([X, Y, Z, V].map(async (n) => (await msgDone((await send(n, "hola rollback", { conv: S.C.c1 })).id, 120_000))?.state));
	check("RB2 the four agents answer on R45 (runner of R45 again)", ms1.every((s) => s === "done"), ms1);
	const invR = invariants(FROM_SRC);
	note("RB3 acp:invariants of R45 on the v58 database (before any new cancel)", { violations: invR.violations, s: invSummary(invR) });
	// The trigger stays: a cancel under R45 refunds too.
	const T5 = (await task({ title: `T5 rollback ${P}`, parentId: S.RA, assignee: Y })).id;
	const b = await busy(Y, 25, S.C.c3);
	await stCmd(X, `send @${Y} --task ${T5} pedido-rb`, { conv: S.C.c2 });
	const m = lastSent(X, Y, T5);
	const c0 = cnt(T5);
	await api("POST", `/api/acp/messages/${m.id}/cancel`, {});
	const c1 = cnt(T5);
	check("RB4 under R45 the v58 trigger still refunds a request cancelled unrun", c1.r === c0.r - 1 && c1.b === c0.b - 1, { c0, c1 });
	await msgDone(b.id, 60_000);
	const inv2 = invariants(FROM_SRC);
	note("RB5 R45's acp:invariants after that refund (R45 does not know v58: expect undercounted for T5 and its goal)", { violations: inv2.violations, s: invSummary(inv2) });
	S.rbT5 = T5;
	// Forward again.
	lab("be", "stop");
	execFileSync("ln", ["-sfn", TO_SRC, `${LAB}/src`]);
	writeFileSync(`${LAB}/env.extra`, `ST_BUILD_SHA=${TO_SHA}\nACP_MAX_CHAIN=4\n`);
	const f2 = beLog().length;
	lab("be", "start");
	cookie = "";
	const log2 = logMsgs(f2);
	check("RB6 forward again: TO boots, nothing to apply", log2.some((l) => /migrations complete \(schema up to date\)/.test(l)) && !log2.some((l) => /applying migration/.test(l)), log2.filter((l) => /migration/.test(l)));
	const inv3 = invariants(TO_SRC);
	check("RB7 acp:invariants (TO) after the rollback round trip: no violation", inv3.violations === 0, invSummary(inv3));
	const m2 = await msgDone((await send(X, "hola forward", { conv: S.C.c1 })).id);
	check("…agents answer", m2?.state === "done");
	save();
};

// ══ P46 · TARGET moved to c715f35e (#1292, #953): only the runner package changes ══
// The PROTOCOL text (its hash) and the coordinar skill. $TO2_SRC: the c715f35e build.
const TO2_SRC = process.env.TO2_SRC ?? "/tmp/st-tmp/r46/to2/src";
const TO2_SHA = process.env.TO2_SHA ?? "c715f35e";
const homeOf = (pid) => readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").find((e) => e.startsWith("HOME="))?.slice(5);
const convFile = (agent, conv) => `${stateDir(agent)}/conv/${conv}.json`;
const protoOf = (agent, conv) => (existsSync(convFile(agent, conv)) ? JSON.parse(readFileSync(convFile(agent, conv), "utf8")).protocol : null);
/** The runner's skills hash, the same algorithm as installSkills (runner.mjs). */
function skillsHash(src) {
	const root = `${src}/acp-runtime/skills/`;
	const names = readdirSync(root).filter((n) => /^[a-z0-9][a-z0-9-]*$/.test(n)).sort();
	const paths = names
		.flatMap((n) => readdirSync(`${root}${n}`, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => `${d.parentPath}/${d.name}`.slice(root.length)))
		.sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
	const h = createHash("sha256");
	for (const f of paths) h.update(`${f}\0`).update(readFileSync(`${root}${f}`)).update("\0");
	return h.digest("hex").slice(0, 12);
}
const stSkills = async (agent) => /@\S+ \(vos\)[^\n]*· skills ([0-9a-f]{12}|-)/.exec((await stCmd(agent, "agents", { conv: S.C.c1 })).text)?.[1] ?? null;
SC.P46 = async () => {
	// Before: X has used c1 on a21b61c1 (its conversation file records the old protocol).
	await msgDone((await send(X, "hola antes de c715", { conv: S.C.c1 })).id, 90_000);
	const oldProto = protoOf(X, S.C.c1);
	const oldOther = protoOf(X, S.C.c2);
	const skillsBefore = await stSkills(X);
	const before = sessionsOf(X);
	lab("be", "stop");
	execFileSync("ln", ["-sfn", TO2_SRC, `${LAB}/src`]);
	writeFileSync(`${LAB}/env.extra`, `ST_BUILD_SHA=${TO2_SHA}\nACP_MAX_CHAIN=4\n`);
	const from = beLog().length;
	lab("be", "start");
	cookie = "";
	const log = logMsgs(from);
	check("P0 c715f35e boots on the v58 database: nothing to apply (same schema as a21b61c1)", log.some((l) => /migrations complete \(schema up to date\)/.test(l)) && !log.some((l) => /applying migration/.test(l)), log.filter((l) => /migration/.test(l)));
	const inst = `${RUNTIME}/runner.mjs`;
	const ok = await until(async () => existsSync(inst) && readFileSync(inst, "utf8").includes("Declará una sola espera por push"), 60_000);
	check("P1 the installed runner is c715f35e's (sha256 = the source's; the new PROTOCOL sentences)", !!ok && sha256(inst) === sha256(`${TO2_SRC}/acp-runtime/runner.mjs`) && readFileSync(inst, "utf8").includes("cerralo y limpialo desde un turno que no corra en ese trabajo"), { inst: sha256(inst).slice(0, 12), src: sha256(`${TO2_SRC}/acp-runtime/runner.mjs`).slice(0, 12) });
	// A resumed session: [st-protocolo] once, then not again.
	const m1 = await msgDone((await send(X, "hola tras c715", { conv: S.C.c1 })).id, 90_000);
	const after1 = sessionsOf(X);
	const resumed = Object.keys(after1).filter((k) => before[k] && after1[k].prompts > before[k].prompts);
	const upd1 = resumed.map((k) => after1[k].protocolUpdates - (before[k].protocolUpdates ?? 0));
	const newProto = protoOf(X, S.C.c1);
	check("P2 a resumed session (the same ACP session as before) gets [st-protocolo] once; its file records the new protocol hash", m1?.state === "done" && resumed.length === 1 && upd1[0] === 1 && !!newProto && newProto !== oldProto, { resumed: resumed.map((k) => k.slice(0, 8)), upd1, oldProto, newProto });
	const m2 = await msgDone((await send(X, "hola otra vez", { conv: S.C.c1 })).id, 90_000);
	const after2 = sessionsOf(X);
	check("P3 …and not again on the next message", m2?.state === "done" && resumed.every((k) => after2[k].protocolUpdates === after1[k].protocolUpdates), resumed.map((k) => [after1[k].protocolUpdates, after2[k].protocolUpdates]));
	// A new session: born with the new protocol (systemPrompt), no [st-protocolo] block.
	const c9 = await newConv(`c9 ${P}`);
	const b9 = sessionsOf(X);
	const m3 = await msgDone((await send(X, "hola sesión nueva", { conv: c9 })).id, 90_000);
	const a9 = sessionsOf(X);
	const fresh = Object.keys(a9).filter((k) => !b9[k]);
	check("P4 a new session is born with the new protocol (same hash, no update block)", m3?.state === "done" && fresh.length === 1 && (a9[fresh[0]].protocolUpdates ?? 0) === 0 && protoOf(X, c9) === newProto, { fresh: fresh.map((k) => k.slice(0, 8)), proto: protoOf(X, c9), newProto });
	check("…a session not used since keeps the old hash until its next message (gets the update then)", oldOther === null || protoOf(X, S.C.c2) === oldOther, { oldOther, now: protoOf(X, S.C.c2) });
	// The coordinar skill.
	const r1 = runners(X).find((r) => r.slot === 1);
	const skill = `${homeOf(r1.pid)}/.claude/skills/coordinar/SKILL.md`;
	check("P5 slot 1 installed c715f35e's coordinar skill (sha256 = the source's)", existsSync(skill) && sha256(skill) === sha256(`${TO2_SRC}/acp-runtime/skills/coordinar/SKILL.md`) && sha256(skill) !== sha256(`${TO_SRC}/acp-runtime/skills/coordinar/SKILL.md`), skill);
	const skillsAfter = await stSkills(X);
	check("P6 st agents shows the new skills hash (= the runner's algorithm over c715f35e's package; changed from a21b61c1's)", skillsAfter === skillsHash(TO2_SRC) && skillsBefore === skillsHash(TO_SRC) && skillsAfter !== skillsBefore, { skillsBefore, skillsAfter, expectTo: skillsHash(TO_SRC), expectTo2: skillsHash(TO2_SRC) });
	const inv = invariants(TO2_SRC);
	check("P7 acp:invariants (c715f35e): no violation", inv.violations === 0, invSummary(inv));
	save();
};

// ── main ──────────────────────────────────────────────────────────────────
const only = process.argv.slice(2);
try {
	for (const name of only) {
		SCEN = name;
		if (!SC[name]) throw new Error(`no scenario ${name}`);
		await SC[name]();
	}
} catch (err) {
	check("scenario completed", false, err.stack);
}
const out = `${LAB}/results-${only.join("-")}-${Date.now()}.json`;
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), only, failures, results }, null, 1));
console.log(`${failures ? "FAILURES" : "ALL PASS"}: ${results.filter((r) => !r.note && r.ok).length} pass, ${failures} fail → ${out}`);
process.exit(failures ? 1 : 0);
