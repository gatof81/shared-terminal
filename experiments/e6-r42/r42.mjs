#!/usr/bin/env node
// R42 functional validation (#515) against a local lab (5d-sim/local/lab.sh: fake
// Docker, simulated GitHub, the real runner and the deterministic test agent).
// Two builds share one lab: $LAB/src is a symlink to $FROM_SRC (R41, 8e38bf65)
// until `upgrade` swaps it to $TO_SRC (the R42 candidate) and restarts the backend.
//
//   LAB=/tmp/e6r node r42.mjs setup        on the FROM build: project, agents, sessions open
//   LAB=/tmp/e6r node r42.mjs upgrade      a message in course, swap to TO, restart (runner rows)
//   LAB=/tmp/e6r node r42.mjs K E S W T D  on TO: st keep, clientId, st status, works, v52, wait deploy
//   LAB=/tmp/e6r node r42.mjs P            claim pause (P9: the 30-min expiry, real clock)
//
// Every check reads its evidence from somewhere else than the call that acted: the
// database file (read-only), /proc, the runner's logs and files, the backend log.
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const LAB = process.env.LAB ?? "/tmp/e6r";
const PB = Number(process.env.PORT_BASE ?? 20100);
const ST = `http://127.0.0.1:${PB + 10}`;
const GH = `http://127.0.0.1:${PB + 1}`;
const DB_PATH = `${LAB}/db/n.sqlite`;
const FROM_SRC = process.env.FROM_SRC ?? "/tmp/e6r-from/src";
const TO_SRC = process.env.TO_SRC ?? "/tmp/e6r-to/src";
const TO_SHA = process.env.TO_SHA ?? "6c7704c2bae12da935d7453e56d45023d12f0ef3";
const LABSH = new URL("../5d-sim/local/lab.sh", import.meta.url).pathname;
const STATE = `${LAB}/r42-state.json`;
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
const REPO = "st-lab/r42";
const TOKEN = S.TOKEN ?? `ghs_r42${randomBytes(12).toString("hex")}`;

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

async function newAgent(name, slots, parallel) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId: S.PA } });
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
const newConv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: S.PA, title, clientRequestId: randomUUID() });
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
			if (/^st-acp-runner-\d\.log$/.test(f))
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

// ══ setup (FROM build) ══════════════════════════════════════════════════════
const SC = {};
SC.setup = async () => {
	S.P = P;
	S.TOKEN = TOKEN;
	S.SID = {};
	await gh("/_sim/repo", { repo: REPO, tokens: [TOKEN], required: { main: [] } });
	S.PA = (await api("POST", "/api/projects", { name: `R42 ${P}`, clientRequestId: randomUUID() })).body.projectId;
	const s = await api("POST", `/api/acp/projects/${S.PA}/secrets`, { name: "ST_GITHUB_TOKEN", value: TOKEN });
	if (s.status !== 201) throw new Error(`secret: ${ev(s)}`);
	const a = await api("PATCH", `/api/acp/projects/${S.PA}/automation`, { repo: REPO, automation: "active", deploySource: "server" });
	if (a.status !== 200) throw new Error(`automation: ${ev(a)}`);
	await Promise.all([newAgent(X, 2, true), newAgent(Y, 1, false), newAgent(Z, 3, false)]);
	for (const n of [X, Y, Z]) {
		const g = await gitRepo(S.SID[n]);
		if (g.code !== 0) throw new Error(`git in @${n}: ${g.out}`);
	}
	S.C = {};
	for (const c of ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"]) S.C[c] = await newConv(c);
	// A session open in c1 for each agent, under the OLD protocol.
	for (const n of [X, Y, Z]) {
		const m = await msgDone((await send(n, "hola", { conv: S.C.c1 })).id);
		check(`@${n} answers on the FROM build`, m?.state === "done", short(m?.result_text, 120));
	}
	S.stateDirs = Object.fromEntries([X, Y, Z].map((n) => [n, stateDir(n)]));
	S.ledgerFrom = q("SELECT max(version) v FROM schema_migrations")[0].v;
	check("FROM ledger", S.ledgerFrom === 51, S.ledgerFrom);
	save();
};

// ══ upgrade: FROM → TO with a message in course (runner rows, 5.10, 8.17 migration) ══
SC.upgrade = async () => {
	const keepBefore = Object.fromEntries([X, Y].map((n) => [n, existsSync(`${stateDir(n)}/keep`)]));
	check("old runners have no keep dir (FROM code)", !keepBefore[X] && !keepBefore[Y], keepBefore);
	const shaFrom = sha256(`${RUNTIME}/runner.mjs`);
	check("installed runner.mjs is FROM's, no header.mjs", shaFrom === sha256(`${FROM_SRC}/acp-runtime/runner.mjs`) && !existsSync(`${RUNTIME}/header.mjs`), shaFrom.slice(0, 12));
	// A message in course on Y (1 slot) across the whole switch.
	const M = await send(Y, "esperá 45", { conv: S.C.c2 });
	await msgState(M.id, "running", 30_000);
	const before = Object.fromEntries([X, Y].map((n) => [n, runners(n).map((r) => r.pid)]));
	const tStop = Date.now();
	const from = await restartBackend(async () => {
		execFileSync("ln", ["-sfn", TO_SRC, `${LAB}/src`]);
		writeFileSync(`${LAB}/env.extra`, `ST_CLAIM_PAUSE_FILE=${PAUSE_FILE}\nST_BUILD_SHA=${TO_SHA}\n`);
	});
	const tUp = Date.now();
	note("backend down (stop → up)", `${tUp - tStop} ms`);
	const log = logMsgs(from);
	check("v52 applied once at boot", log.filter((l) => /applying migration 52/.test(l)).length === 1 && log.some((l) => /migrations complete \(1 applied\)/.test(l)), log.filter((l) => /migration/.test(l)));
	check("ledger 52, trigger present", q("SELECT max(version) v FROM schema_migrations")[0].v === 52 && q("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_task_deps_unlinked'").length === 1);
	check("boot log: runner installed (changed), not «already installed»", log.some((l) => /\[acp\] runner installed in/.test(l)) && !log.some((l) => /already installed/.test(l)), log.filter((l) => /runner/.test(l)));
	check("installed runner.mjs = TO's, header.mjs present = TO's", sha256(`${RUNTIME}/runner.mjs`) === sha256(`${TO_SRC}/acp-runtime/runner.mjs`) && sha256(`${RUNTIME}/header.mjs`) === sha256(`${TO_SRC}/acp-runtime/header.mjs`));
	// Idle X: replaced on its own; Y: not while M runs.
	const xNew = await until(async () => {
		const now = runners(X).map((r) => r.pid);
		return now.length === 2 && now.every((p) => !before[X].includes(p)) ? now : null;
	}, 60_000);
	const tX = Date.now();
	check("idle @X: both runners replaced by new processes", !!xNew, { before: before[X], after: runners(X).map((r) => r.pid), afterMs: tX - tUp });
	check("…the new ones run the new code (keep dir created at start)", existsSync(`${stateDir(X)}/keep`));
	const yNow = runners(Y).map((r) => r.pid);
	check("busy @Y: runner NOT replaced while its message runs", row(M.id).state === "running" && yNow.join() === before[Y].join(), { state: row(M.id).state, before: before[Y], now: yNow });
	const Md = await msgDone(M.id, 120_000);
	check("the message in course ended once: done, 1 attempt, no requeue, no recovery", Md?.state === "done" && Md.attempts === 1 && !Md.requeues && q("SELECT count(*) n FROM agent_messages WHERE recovery_of = ?", M.id)[0].n === 0, { state: Md?.state, attempts: Md?.attempts, requeues: Md?.requeues, dur: dur(Md) });
	const yNew = await until(async () => {
		const now = runners(Y).map((r) => r.pid);
		return now.length === 1 && !before[Y].includes(now[0]) ? now : null;
	}, 60_000);
	check("…then @Y's runner replaced once idle", !!yNew && existsSync(`${stateDir(Y)}/keep`), { afterDoneMs: Date.now() - ms(Md.finished_at), pid: yNew });
	// Resumed sessions (c1, opened under the FROM protocol): the new protocol once.
	for (const n of [X, Y]) {
		const a = await msgDone((await send(n, "hola", { conv: S.C.c1 })).id);
		const b = await msgDone((await send(n, "hola", { conv: S.C.c1 })).id);
		const ss = sessionsOf(n);
		const ups = Object.values(ss).map((s) => s.protocolUpdates);
		check(`@${n}: resumed c1 session got [st-protocolo] exactly once over two messages`, a?.state === "done" && b?.state === "done" && counter(b) === counter(a) + 1 && ups.filter((u) => u === 1).length >= 1 && Math.max(...ups) === 1, { counters: [counter(a), counter(b)], sessions: ss });
	}
	const h = headers(X).at(-1)?.header ?? "";
	check("new header in use ([st-msg …] built by header.mjs)", /^\[st-msg #\d+ de @owner/.test(h), h);
	S.upgraded = true;
	save();
};

// ══ K · st keep (#511, 24.01) ═══════════════════════════════════════════════
SC.K = async () => {
	// K1: a kept process: the message ends although it runs.
	const m1 = await msgDone((await send(X, "proceso 40", { conv: S.C.c3 })).id, 60_000);
	const pid = Number(/Proceso pid (\d+)/.exec(m1?.result_text ?? "")?.[1]);
	let alive = false;
	try {
		process.kill(pid, 0);
		alive = true;
	} catch {}
	check("K1 kept process: message done in < 10 s while the process lives", m1?.state === "done" && dur(m1) < 10_000 && alive, { dur: dur(m1), pid, alive });
	const keepFiles = readdirSync(`${stateDir(X)}/keep`).filter((f) => /^\d\.json$/.test(f)).map((f) => [f, readFileSync(`${stateDir(X)}/keep/${f}`, "utf8")]);
	check("…the slot's keep file names it (st keep wrote it)", keepFiles.some(([, c]) => /proc-/.test(c) && /sleep/.test(c)), keepFiles);
	check("…the message's note (runner): «persistent (still running): proc-… «sleep»»", /persistent \(still running\): proc-[0-9a-f]+ «sleep»/.test(m1.note ?? ""), m1.note);
	// K2: st keep lists it.
	const l = await stCmd(X, "keep", { conv: S.C.c3 });
	const id = /(proc-[0-9a-f]+) · shell · sleep 40 · retenida: «sleep»/.exec(l.text)?.[1];
	check("K2 st keep lists it as retenida", l.code === 0 && !!id, short(l.text, 200));
	// K3: unknown id: error, nothing kept.
	const kBefore = keepFiles.map(([, c]) => c).join();
	const u = await stCmd(X, "keep nope-123 algo", { conv: S.C.c3 });
	const kAfter = readdirSync(`${stateDir(X)}/keep`).filter((f) => /^\d\.json$/.test(f)).map((f) => readFileSync(`${stateDir(X)}/keep/${f}`, "utf8")).join();
	check("K3 st keep <unknown id>: exit 1, «no se declaró nada», keep file unchanged", u.code === 1 && /no es una tarea en segundo plano abierta/.test(u.text) && kAfter === kBefore, { code: u.code, text: short(u.text, 160) });
	// K4: --drop: the message that drops it waits for the process.
	const d = await send(X, `st: keep --drop ${id}`, { conv: S.C.c3 });
	const dd = await msgDone(d.id, 90_000);
	let gone = true;
	try {
		process.kill(pid, 0);
		gone = false;
	} catch {}
	const procEnd = Date.parse(readFileSync(`${stateDir(X)}/test-agent/procs.ndjson`, "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x)).filter((x) => x.pid === pid).at(-1)?.at ?? "");
	check("K4 st keep --drop: that message stays running until the process ends", dd?.state === "done" && /ya no está retenida/.test(dd.result_text) && gone && ms(dd.finished_at) >= procEnd, { dur: dur(dd), finishedAfterProcEndMs: ms(dd.finished_at) - procEnd });
	check("…its note does not list it as persistent", !/persistent/.test(dd.note ?? ""), dd.note);
	// K5: the retired ST-PERSISTENT line keeps nothing.
	const o = await send(X, "línea vieja 15", { conv: S.C.c4 });
	const ro = await msgState(o.id, "running", 20_000);
	await sleep(8000);
	const mid = row(o.id);
	const od = await msgDone(o.id, 60_000);
	check("K5 an ST-PERSISTENT line no longer closes the message: running until its task ends", mid.state === "running" && od?.state === "done" && dur(od) >= 15_000 && /ST-PERSISTENT: old-/.test(od.result_text), { at8s: mid.state, dur: dur(od) });
	check("…its note lists nothing persistent", !/persistent/.test(od.note ?? ""), od.note);
};

// ══ E · st send repeated after the answer was cut (#509, 23.07) ═════════════
SC.E = async () => {
	const fifo = `${LAB}/send.fifo`;
	execFileSync("rm", ["-f", fifo]);
	execFileSync("mkfifo", [fifo]);
	const body = `hola desde E ${randomBytes(3).toString("hex")}`;
	// X runs `st send @Y -f fifo`: its st blocks on the FIFO, inside a running execution.
	const m = await send(X, `st: send @${Y} -f ${fifo}`, { conv: S.C.c5 });
	const stp = await until(async () => procs().find((p) => p.agent === X && /bin\/st send/.test(p.cmd)), 30_000);
	const env = Object.fromEntries(readFileSync(`/proc/${stp.pid}/environ`, "latin1").split("\0").filter(Boolean).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
	S.sessionToken = env.ST_TOKEN;
	S.stUrl = env.ST_URL;
	save();
	// A proxy that forwards the POST and cuts the answer.
	let forwarded = 0;
	const proxy = createServer(async (req, res) => {
		const chunks = [];
		for await (const c of req) chunks.push(c);
		await fetch(`${S.stUrl}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization, "content-type": "application/json" }, body: Buffer.concat(chunks) });
		forwarded++;
		req.socket.destroy();
	});
	await new Promise((ok) => proxy.listen(PB + 40, "127.0.0.1", ok));
	writeFileSync(`${LAB}/send-body.txt`, body);
	const cut = spawn("node", [`${RUNTIME}/bin/st`, "send", `@${Y}`, "-f", `${LAB}/send-body.txt`], { env: { ...process.env, ST_TOKEN: env.ST_TOKEN, ST_URL: `http://127.0.0.1:${PB + 40}`, ST_AGENT: X } });
	let cutOut = "";
	cut.stdout.on("data", (d) => { cutOut += d; });
	cut.stderr.on("data", (d) => { cutOut += d; });
	const cutCode = await new Promise((ok) => cut.on("exit", ok));
	proxy.close();
	const rows1 = q("SELECT id, client_id FROM agent_messages WHERE body = ?", body);
	check("E1 first send: the backend wrote the row, the answer was cut (st failed)", forwarded === 1 && cutCode !== 0 && rows1.length === 1 && !!rows1[0].client_id, { cutCode, out: short(cutOut, 160), rows: rows1 });
	// The agent repeats it (same execution): via the blocked st, same text.
	writeFileSync(fifo, body);
	const md = await msgDone(m.id, 60_000);
	const rows2 = q("SELECT id FROM agent_messages WHERE body = ?", body);
	check("E2 the repeat in the same execution: «ya enviado», still ONE row", md?.state === "done" && /ya enviado: es el mensaje #\d+/.test(md.result_text) && rows2.length === 1, { text: short(md?.result_text, 220), rows: rows2.length });
	// --again sends a second one on purpose; another execution is a new key.
	const ag = await stCmd(X, `send @${Y} --again ${body}`, { conv: S.C.c5 });
	check("E3 --again sends a second one (another execution too)", ag.code === 0 && q("SELECT id FROM agent_messages WHERE body = ?", body).length === 2, short(ag.text, 160));
};

// ══ S · st status, header, /agents with two works running (#508, 23.04 partial; 23.02) ══
SC.S = async () => {
	const T = await task({ title: `S tarea ${P}`, assignee: Z });
	const w1 = await newWork(Z, `${P}-s1`);
	const w2 = await newWork(Z, `${P}-s2`);
	const a = await send(Z, "esperá 40", { work: w1, task: T.id });
	const b = await send(Z, "esperá 40", { work: w2 });
	await msgState(a.id, "running", 60_000);
	await msgState(b.id, "running", 60_000);
	const st = await stCmd(Y, "status", { conv: S.C.c6 });
	const lines = st.text;
	check("S1 st status (from @Y) shows both works running for @Z, with branch, task and since", st.code === 0 && new RegExp(`corre #${a.id} · tarea #${T.id} «S tarea ${P}» · trabajo ${w1} · rama work/${w1} · desde `).test(lines) && new RegExp(`corre #${b.id} · trabajo ${w2} · rama work/${w2} · desde `).test(lines), short(lines, 700));
	const ag = (await api("GET", "/api/acp/agents")).body.find((x) => x.name === Z);
	const ra = ag.runningIn.find((r) => r.id === a.id);
	check("S2 /agents runningIn carries taskId and since", ra?.taskId === T.id && !!ra?.since && ag.runningIn.some((r) => r.id === b.id && r.work === w2), ag.runningIn);
	// A third message of Z (its third slot): the header says what else runs, and its task.
	const T2 = await task({ title: `S cabecera ${P}`, assignee: Z });
	const c = await msgDone((await send(Z, "hola", { conv: S.C.c6, task: T2.id })).id, 60_000);
	const h = headers(Z).find((x) => x.header.startsWith(`[st-msg #${c.id} `))?.header ?? "";
	check("S3 header: its task and «también corren» both works", new RegExp(`· tarea #${T2.id} «S cabecera ${P}»`).test(h) && new RegExp(`también corren: .*#${a.id} tarea #${T.id} en el trabajo ${w1} \\(desde \\d\\d:\\d\\d UTC\\)`).test(h) && new RegExp(`#${b.id} en el trabajo ${w2}`).test(h), h);
	await msgDone(a.id);
	await msgDone(b.id);
	S.sWorks = [w1, w2];
	save();
};

// ══ W · close + clean back to back (#507, 23.03) ═════════════════════════════
SC.W = async () => {
	for (const [i, how] of [[1, "api"], [2, "st"]]) {
		const w = await newWork(Z, `${P}-w${i}${randomBytes(2).toString("hex")}`);
		const m = await msgDone((await send(Z, "hola", { work: w })).id, 60_000);
		const ex = how === "st" ? await execution(X, S.C.c5, Y) : null;
		const tClose = Date.now();
		let closeR, cleanR, cleanMs;
		if (how === "api") {
			closeR = await api("POST", `/api/acp/works/${w}/close`);
			const c0 = Date.now();
			cleanR = await api("POST", `/api/acp/works/${w}/clean`);
			// The st CLI retries session-closing; by hand: retry each 1 s, up to 15 s.
			for (let k = 0; cleanR.status === 409 && cleanR.body?.error === "session-closing" && k < 15; k++) {
				await sleep(1000);
				cleanR = await api("POST", `/api/acp/works/${w}/clean`);
			}
			cleanMs = Date.now() - c0;
		} else {
			// What an agent runs: `st work close <id> && st work clean <id>`, in a running execution of @X.
			const r = execFileSync("sh", ["-c", `node ${RUNTIME}/bin/st work close ${w} && node ${RUNTIME}/bin/st work clean ${w} 2>&1; echo "rc=$?"`], { env: { ...process.env, ...ex.env } }).toString();
			cleanMs = Date.now() - tClose;
			await ex.release(`fin W2 ${P}`);
			closeR = { status: /rc=0/.test(r) ? 200 : 0, body: r };
			cleanR = { status: /rc=0/.test(r) && /worktree retirado/.test(r) ? 200 : 0, body: r };
		}
		const wr = q("SELECT state, cleaned_at FROM agent_works WHERE id = ?", w)[0];
		const rel = await until(async () => runnerLines(new RegExp(`released \\(work no longer active\\) the session w:${w}$|work ${w} closed:`))[0], 15_000);
		const tLine = rel ? Date.parse(rel.slice(0, 24)) : Number.NaN;
		check(`W${i} (${how}) close then clean right away: cleaned, never cleanup-pending`, cleanR.status === 200 && wr?.state === "cleaned" && !/cleanup-pending/.test(short(cleanR.body, 2000)), { close: closeR.status, clean: short(cleanR.body, 300), state: wr?.state, cleanMs });
		check(`W${i} …the slot let the session go < 5 s after the close (runner log)`, Number.isFinite(tLine) && tLine - tClose < 5000, { line: short(rel, 200), ms: tLine - tClose, slot: m.slot });
	}
};

// ══ T · v52: removing the last open dep (#506, 8.17); 8.05 regression ════════
SC.T = async () => {
	const deps = (t) => q("SELECT * FROM external_waits WHERE kind = 'task-deps' AND ref = ? ORDER BY id", String(t));
	const link = async (t, ref) => {
		const r = await api("POST", `/api/acp/tasks/${t}/links`, { version: taskRow(t).version, kind: "dep", ref: String(ref) });
		if (r.status !== 200 && r.status !== 201) throw new Error(`link: ${ev(r)}`);
	};
	const unlink = (t, ref) => api("POST", `/api/acp/tasks/${t}/links/remove`, { version: taskRow(t).version, kind: "dep", ref: String(ref) });
	const close = async (t) => {
		for (const s of ["doing", "review", "done"]) await api("PATCH", `/api/acp/tasks/${t}`, { version: taskRow(t).version, status: s });
		return taskRow(t).status;
	};
	// T1: open dep removed by the owner → one notice, «se quitó».
	const A = await task({ title: `T1 ${P}`, assignee: Y });
	const O = await task({ title: `T1 dep ${P}` });
	await link(A.id, O.id);
	const r1 = await unlink(A.id, O.id);
	const w1 = await until(async () => { const w = deps(A.id); return w.length && w[0].delivered_message_id ? w : null; }, 30_000);
	const dm = w1 ? row(w1[0].delivered_message_id) : null;
	check("T1 unlink of the last open dep: one task-deps wait, delivered once to the assignee, «se quitó»", r1.status === 200 && w1?.length === 1 && JSON.parse(w1[0].outcome_json).removed === true && dm?.to_id === Y && /se quitó \(st task unlink\)/.test(dm.body) && q("SELECT count(*) n FROM agent_messages WHERE wait_id = ?", w1[0].id)[0].n === 1, { waits: w1?.map((w) => [w.id, w.state, w.delivery]), body: short(dm?.body, 200) });
	// T2: a dep already done removed while another is open → nothing.
	const B = await task({ title: `T2 ${P}`, assignee: Y });
	const D1 = await task({ title: `T2 done ${P}` });
	const D2 = await task({ title: `T2 open ${P}` });
	await link(B.id, D1.id);
	await link(B.id, D2.id);
	const st1 = await close(D1.id);
	await sleep(2500);
	const before = deps(B.id).length;
	await unlink(B.id, D1.id);
	await sleep(3000);
	check("T2 removing a done dep (another still open): no notice", st1 === "done" && deps(B.id).length === before && before === 0, { st1, before, after: deps(B.id).length });
	// T3 (8.05 regression): closing the last open dep still notifies once.
	await close(D2.id);
	const w3 = await until(async () => { const w = deps(B.id); return w.length && w[0].delivered_message_id ? w : null; }, 30_000);
	check("T3 (8.05) closing the last open dep: one notice «se cerró»", w3?.length === 1 && /se cerró\./.test(row(w3[0].delivered_message_id)?.body ?? "") && JSON.parse(w3[0].outcome_json).removed === undefined, short(row(w3?.[0]?.delivered_message_id)?.body, 160));
	await sleep(3000);
	check("…and only one (no second from the unlink trigger)", deps(B.id).length === 1);
	// T4: the assignee removes it itself → nothing (Y controls C: it is assignee of the parent).
	const H = await task({ title: `T4 historia ${P}`, assignee: Y, type: "story" });
	const C = await task({ title: `T4 ${P}`, assignee: Y, parentId: H.id });
	const E = await task({ title: `T4 dep ${P}` });
	await link(C.id, E.id);
	const u = await stCmd(Y, `task unlink ${C.id} dep ${E.id}`, { conv: S.C.c7 });
	await sleep(3000);
	check("T4 the assignee removes its own last open dep: no notice", u.code === 0 && q("SELECT count(*) n FROM task_links WHERE task_id = ? AND kind='dep'", C.id)[0].n === 0 && deps(C.id).length === 0, { code: u.code, text: short(u.text, 160), waits: deps(C.id).length, updatedBy: taskRow(C.id).updated_by });
};

// ══ D · st wait deploy against «this server» (#504, 11.21) ═════════════════
SC.D = async () => {
	const F = randomBytes(20).toString("hex");
	const BE = randomBytes(20).toString("hex");
	await gh("/_sim/compare", { repo: REPO, base: TO_SHA, head: F, status: "ahead", files: [{ filename: "frontend/src/x.ts" }, { filename: "docs/A.md" }] });
	await gh("/_sim/compare", { repo: REPO, base: TO_SHA, head: BE, status: "ahead", files: [{ filename: "frontend/src/x.ts" }, { filename: "backend/src/x.ts" }] });
	const a = await stCmd(Y, `wait deploy ${F}`, { conv: S.C.c7 });
	check("D1 a commit that only changes frontend/ + docs/: refused (deploy-not-backend), no wait", a.code !== 0 && /no se despliega en el backend/.test(a.text) && q("SELECT count(*) n FROM external_waits WHERE kind='deploy' AND ref = ?", F)[0].n === 0, short(a.text, 240));
	const b = await stCmd(Y, `wait deploy ${BE}`, { conv: S.C.c7 });
	check("D2 a commit that changes backend/: declared, open", b.code === 0 && q("SELECT state FROM external_waits WHERE kind='deploy' AND ref = ?", BE)[0]?.state === "open", short(b.text, 200));
	const U = randomBytes(20).toString("hex");
	const c = await stCmd(Y, `wait deploy ${U}`, { conv: S.C.c7 });
	check("D3 compare unknown (404): not refused (doubt never refuses)", c.code === 0, short(c.text, 200));
	await stCmd(Y, "wait cancel all", { conv: S.C.c7 }).catch(() => null);
};

// ══ R · the wait reader's round at boot (#505, 11.22) ════════════════════════
SC.R = async () => {
	writeFileSync(`${LAB}/env.extra`, `ST_CLAIM_PAUSE_FILE=${PAUSE_FILE}\nST_BUILD_SHA=${TO_SHA}\nACP_WAIT_POLL_MS=60000\n`);
	await restartBackend();
	const n = 700 + Math.floor(Math.random() * 200);
	const head = randomBytes(20).toString("hex");
	const ck = (status, conclusion = null) => ({ type: "check", name: "Backend", status, conclusion, appId: 15368, databaseId: Math.floor(Math.random() * 1e6), isRequired: true });
	await gh("/_sim/pr", { repo: REPO, n, head });
	await gh("/_sim/checks", { repo: REPO, n, contexts: [ck("IN_PROGRESS")] });
	const d = await stCmd(Y, `wait pr ${n} checks`, { conv: S.C.c8 });
	const w = q("SELECT * FROM external_waits WHERE message_id = ?", d.msg.id)[0];
	check("R0 declared, open", d.code === 0 && w?.state === "open", short(d.text, 160));
	let tUp;
	await restartBackend(async () => {
		await gh("/_sim/checks", { repo: REPO, n, contexts: [ck("COMPLETED", "SUCCESS")] });
	});
	tUp = Date.now();
	const met = await until(async () => { const x = q("SELECT * FROM external_waits WHERE id = ?", w.id)[0]; return x.delivered_message_id ? x : null; }, 90_000, 100);
	const lat = met ? ms(row(met.delivered_message_id).created_at) - tUp : Number.NaN;
	check("R1 met while the backend was down: delivered right at boot (< 5 s), not a 60 s poll later", met && lat < 5000, { lat, poll: 60000 });
	writeFileSync(`${LAB}/env.extra`, `ST_CLAIM_PAUSE_FILE=${PAUSE_FILE}\nST_BUILD_SHA=${TO_SHA}\n`);
	await restartBackend();
};

// ══ P · the claim pause (#513, 19.13/19.14 backend part) ═══════════════════════
const queueReason = async (id) => {
	for (const a of (await api("GET", "/api/acp/agents")).body) for (const m of a.queue ?? []) if (m.id === id) return m.wait?.reason;
	return null;
};
const untouched = (id) => { const r = row(id); return r.state === "pending" && r.attempts === 0 && !r.started_at && !r.cancelled_at; };
SC.P = async () => {
	const M1 = await send(Y, "esperá 20", { conv: S.C.c6 });
	await msgState(M1.id, "running", 30_000);
	const o1 = pauseCli("pause");
	const p1 = JSON.parse(readFileSync(PAUSE_FILE, "utf8"));
	check("P1 CLI pause: on, by kit, 30 min window", /^CLAIM_PAUSE=on until=\S+ by=kit$/.test(o1) && Date.parse(p1.until) - Date.parse(p1.since) === 30 * 60_000, o1);
	const M2 = await send(X, "hola", { conv: S.C.c6 });
	const M3 = await send(Z, "hola", { conv: S.C.c6 });
	await sleep(15_000);
	check("P2 nothing claimed for 15 s: M2/M3 pending, 0 attempts, not cancelled", untouched(M2.id) && untouched(M3.id), [row(M2.id), row(M3.id)].map((r) => [r.id, r.state, r.attempts, r.started_at, r.cancelled_at]));
	check("P3 /agents: waitReason claims-paused", (await queueReason(M2.id)) === "claims-paused" && (await queueReason(M3.id)) === "claims-paused");
	const sts = execFileSync("node", [`${RUNTIME}/bin/st`, "status"], { env: { ...process.env, ST_TOKEN: S.sessionToken, ST_URL: S.stUrl, ST_AGENT: X } }).toString();
	check("P3 st status says why", new RegExp(`en cola #${M2.id} .*en pausa por un deploy del servidor`).test(sts), short(sts.split("\n").filter((l) => /en cola/.test(l)).join(" | "), 400));
	const M1d = await msgDone(M1.id, 60_000);
	check("P4 what was running ends as usual during the pause", M1d?.state === "done" && ms(M1d.finished_at) > Date.parse(p1.since), { state: M1d?.state });
	const stats = await api("GET", "/api/admin/stats");
	const gp = await api("GET", "/api/admin/claims/pause");
	check("P5 admin stats and GET claims/pause show it", stats.body?.claimPause?.by === "kit" && gp.body?.claimPause?.until === p1.until, { stats: stats.body?.claimPause, gp: gp.body });
	await sleep(2000);
	const o2 = pauseCli("pause");
	const p2 = JSON.parse(readFileSync(PAUSE_FILE, "utf8"));
	check("P6 a repeated order renews from now, never past the 30-min cap", Date.parse(p2.until) > Date.parse(p1.until) && Date.parse(p2.until) - Date.parse(p2.since) === 30 * 60_000 && Date.parse(p2.until) - Date.now() <= 30 * 60_000, { o2, p1: p1.until, p2: p2.until });
	// A file whose window is longer than the cap is no pause.
	writeFileSync(PAUSE_FILE, JSON.stringify({ since: new Date(Date.now() - 1000).toISOString(), until: new Date(Date.now() + 31 * 60_000).toISOString(), by: "forged" }));
	check("P6b a file with a window over the cap is no pause", pauseCli("status") === "CLAIM_PAUSE=off");
	pauseCli("pause");
	// P7: a new backend starts without it; what waited runs once.
	const from = await restartBackend();
	check("P7 a new backend boots without the pause (file gone, status off)", !existsSync(PAUSE_FILE) && pauseCli("status") === "CLAIM_PAUSE=off");
	const [a2, a3] = [await msgDone(M2.id, 60_000), await msgDone(M3.id, 60_000)];
	check("…M2/M3 run once after the boot", a2?.state === "done" && a3?.state === "done" && a2.attempts === 1 && a3.attempts === 1, { a2: [a2?.state, a2?.attempts], a3: [a3?.state, a3?.attempts] });
	void from;
	// P8: admin pause, then resume wakes the waiting claims at once.
	const ap = await api("POST", "/api/admin/claims/pause");
	const M4 = await send(Y, "hola", { conv: S.C.c6 });
	await sleep(5000);
	const was = untouched(M4.id);
	const tRes = Date.now();
	const rr = await api("POST", "/api/admin/claims/resume");
	const M4r = await msgState(M4.id, "running", 30_000) ?? row(M4.id);
	const M4d = await msgDone(M4.id, 60_000);
	check("P8 admin pause holds; resume → claimed within 2 s, ran once", ap.status === 200 && was && rr.body?.was === true && ms(M4d.started_at) - tRes < 2000 && M4d.attempts === 1, { ap: ap.body?.claimPause?.by, lat: ms(M4d.started_at) - tRes, attempts: M4d.attempts, M4r: M4r?.state });
	check("…logged", logMsgs().some((l) => /\[admin\] claims paused until/.test(l)) && logMsgs().some((l) => /\[admin\] claims resumed by/.test(l)));
	save();
};
// P9: expiry with the real clock (≈ 30 min).
SC.P9 = async () => {
	const o = pauseCli("pause");
	const p = JSON.parse(readFileSync(PAUSE_FILE, "utf8"));
	const M = await send(Y, "hola", { conv: S.C.c6 });
	note("P9 paused; waiting for the expiry with the real clock", { o, M: M.id });
	await sleep(Date.parse(p.until) - Date.now() - 60_000);
	check("P9 one minute before expiry: still nothing claimed", untouched(M.id) && (await queueReason(M.id)) === "claims-paused", row(M.id).state);
	const Md = await msgDone(M.id, 3 * 60_000);
	const lat = Md ? ms(Md.started_at) - Date.parse(p.until) : Number.NaN;
	check("P9 the pause expires by itself: claimed ≤ 25 s after until, ran once", Md?.state === "done" && lat >= 0 && lat <= 25_000 && Md.attempts === 1, { until: p.until, started: Md?.started_at, lat });
	check("…status off after expiry", pauseCli("status") === "CLAIM_PAUSE=off");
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
