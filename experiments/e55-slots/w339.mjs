#!/usr/bin/env node
// Etapa 5.5 #339 on integration/e55: the deploy source per project (#338, v49) and
// «checks» read through Actions jobs + the rollup's aggregate state when the token
// cannot see the check runs (#263), and later the capability diagnosis (#335), against
// a lab Shared Terminal whose GitHub is ../5d-sim/ghsim.mjs. Synthetic data only.
//   eval "export $(LAB=/tmp/e55m PORT_BASE=20300 ../5d-sim/local/lab.sh env)"
//   RESULTS=/tmp/e55m/w339.json node --no-warnings w339.mjs [D1 H3 …]
// Evidence: the database (read-only) and the simulator's request log, never only the
// answer of the call that acted.
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20410";
const GH = process.env.GH ?? "http://127.0.0.1:20401";
const LAB = process.env.LAB ?? "/tmp/e55m";
const DB_PATH = process.env.DB_PATH ?? `${LAB}/db/n.sqlite`;
const LABSH = new URL("../5d-sim/local/lab.sh", import.meta.url).pathname;
const P = process.env.PREFIX ?? `w${randomBytes(2).toString("hex")}`;
const ONLY = process.argv.slice(2);

let cookie = "";
let failures = 0;
const results = [];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const t0 = Date.now();
let SCEN = "";
const short = (s, n = 200) => String(typeof s === "string" ? s : (JSON.stringify(s) ?? "")).replace(/\s+/g, " ").slice(0, n);
function check(name, ok, evidence) {
	if (!ok) failures++;
	results.push({ scenario: SCEN, name, ok: !!ok, evidence: evidence ?? null });
	console.log(`${ok ? "PASS" : "FAIL"} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${SCEN} ${name}${evidence !== undefined ? ` — ${short(evidence, 260)}` : ""}`);
	return ok;
}
const note = (text) => {
	results.push({ scenario: SCEN, note: text });
	console.log(`NOTE ${SCEN} ${text}`);
};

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
async function api(method, path, body) {
	await auth();
	const res = await fetch(ST + path, {
		method,
		headers: { "content-type": "application/json", cookie },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
const ev = (r) => `${r.status} ${short(r.body, 160)}`;
async function gh(path, body) {
	const r = await fetch(GH + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
	if (!r.ok) throw new Error(`ghsim ${path}: ${r.status} ${await r.text()}`);
}
const ghLog = async (since = 0) => (await fetch(`${GH}/_sim/log?since=${since}`)).json();
const ghSeq = async () => (await ghLog()).at(-1)?.seq ?? 0;

async function until(fn, ms = 60_000, every = 250) {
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
const waitRow = (id) => q("SELECT * FROM external_waits WHERE id = ?", id)[0];
const waitOfMsg = (msgId) => q("SELECT * FROM external_waits WHERE message_id = ? ORDER BY id DESC", msgId)[0];
const deliveries = (waitId) => q("SELECT * FROM agent_messages WHERE wait_id = ? ORDER BY id", waitId);
const events = (waitId) => q("SELECT kind, sha, data FROM external_wait_events WHERE wait_id = ? ORDER BY id", waitId);
const waitClosed = (id, ms = 30_000) => until(async () => (waitRow(id)?.state !== "open" ? waitRow(id) : null), ms);
const waitSettled = (id, ms = 30_000) =>
	until(async () => {
		const w = waitRow(id);
		return w && w.state !== "open" && (w.delivery !== null || w.state === "cancelled") ? w : null;
	}, ms);
const msgDone = (id, ms = 60_000) =>
	until(async () => {
		const m = q("SELECT * FROM agent_messages WHERE id = ?", id)[0];
		return m && ["done", "uncertain", "failed"].includes(m.state) ? m : null;
	}, ms);

async function newAgent(name, projectId) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", ...(projectId ? { projectId } : {}) } });
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	SID[name] = r.body.sessionId;
	const a = await until(async () => {
		const x = (await api("GET", "/api/acp/agents")).body.find((y) => y.name === name);
		return x?.runnerSeenAt ? x : null;
	}, 90_000);
	if (!a) throw new Error(`runner @${name} never online`);
}
const newConv = async (projectId, title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
async function send(to, body, { conv, work, task } = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, ...(conv ? { conversationId: conv } : {}), ...(work ? { work } : {}), ...(task ? { task } : {}), clientId: randomUUID() });
	if (r.status !== 201) throw new Error(`send ${to}: ${ev(r)}`);
	return Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body);
}
/** The agent runs `st <args>` inside a message of the person; its answer (exit code + output). */
async function st(agent, args, opts = {}) {
	const m = await send(agent, `st: ${args}`, opts);
	const done = await msgDone(m.id, 90_000);
	const text = done?.result_text ?? "";
	const code = Number(/→ exit (\d+)/.exec(text)?.[1] ?? -1);
	return { msg: m, done, text, code };
}
/** Declares a wait through the agent's real `st wait`; the wait row. */
async function declare(agent, what, opts = {}) {
	const r = await st(agent, `wait ${what}`, opts);
	const w = waitOfMsg(r.msg.id);
	return { ...r, wait: w };
}
const task = async (body) => {
	const r = await api("POST", "/api/acp/tasks", body);
	if (r.status !== 201 && r.status !== 200) throw new Error(`task: ${ev(r)}`);
	return r.body.task ?? r.body;
};
const taskRow = (id) => q("SELECT * FROM tasks WHERE id = ?", id)[0];
const patchTask = async (id, body) => api("PATCH", `/api/acp/tasks/${id}`, { version: taskRow(id).version, ...body });
const setMode = (pid, automation) => api("PATCH", `/api/acp/projects/${pid}/automation`, { automation });
const cancelOpen = async (agentName) => {
	for (const w of q("SELECT id FROM external_waits WHERE agent = ? AND state = 'open'", agentName)) await api("POST", `/api/acp/waits/${w.id}/cancel`);
};
const lab = (...args) => execFileSync(LABSH, args, { env: { ...process.env, LAB }, stdio: ["ignore", "pipe", "pipe"] }).toString();
async function restartBackend(mode = "stop", extra = null) {
	lab("be", mode);
	if (extra !== null) {
		if (extra === "") rmSync(`${LAB}/env.extra`, { force: true });
		else writeFileSync(`${LAB}/env.extra`, extra);
	}
	lab("be", "start");
	cookie = "";
	// Runners reconnect on their own; wait for every agent's claim to be seen again.
	await sleep(1500);
}
/** The test agent's state dir of a session (rewait / hold-system markers). */
function agentStateDir(name) {
	const sid = SID[name];
	const out = execFileSync("find", [`${LAB}/ws/${sid}`, `${LAB}/fk`, "-type", "d", "-name", "test-agent", "-path", "*"], { stdio: ["ignore", "pipe", "ignore"] })
		.toString()
		.split("\n")
		.filter(Boolean);
	const mine = out.find((d) => d.startsWith(`${LAB}/ws/${sid}`));
	return mine ?? null;
}
const deliveredText = (w) => q("SELECT body FROM agent_messages WHERE id = ?", w.delivered_message_id)[0]?.body ?? "";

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
const gitRepo = (sid) =>
	execOut(sid, "cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf ../r.git && git init -q --bare -b main ../r.git && git remote add origin ../r.git && git push -q origin main && git remote set-head origin main && git rev-parse HEAD");
async function newWork(agent, id) {
	const mk = await api("POST", "/api/acp/works", { agent, id });
	if (mk.status !== 201 && mk.status !== 200) throw new Error(`work ${id}: ${ev(mk)}`);
	const ok = await until(async () => q("SELECT state FROM agent_works WHERE id = ?", id)[0]?.state === "active", 60_000);
	if (!ok) throw new Error(`work ${id} never active`);
	return id;
}

// ── Lab state ─────────────────────────────────────────────────────────────
const SID = {};
const REPO_D = "st-lab/delta"; // deploys
const REPO_H = "st-lab/hotel"; // private: check runs hidden from the token
const TOK = { [REPO_D]: `ghs_delta${randomBytes(12).toString("hex")}`, [REPO_H]: `ghs_hotel${randomBytes(12).toString("hex")}` };
const APP = 15368; // GitHub Actions
const REQUIRED = [
	{ context: "Backend", app_id: APP },
	{ context: "Frontend", app_id: APP },
];
const D1 = `${P}d1`, H1 = `${P}h1`;
let PD, PH, CD, CH;
let prN = 300;
let depId = 1000;
let jobId = 50_000;
const sha = () => randomBytes(20).toString("hex");
const nextPr = () => ++prN;
const BUILD = sha(); // ST_BUILD_SHA of the lab backend (source `server`)

/** A check run on the head (hidden from the token in REPO_H: a null node + FORBIDDEN). */
const cr = (name, status, conclusion = null, appId = APP) => ({ type: "check", name, status, conclusion, appId, databaseId: ++jobId, isRequired: REQUIRED.some((r) => r.context === name) });
/** One Actions run with these jobs ([name, status, conclusion]) for a head. */
const jobs = (...js) => js.map(([name, status, conclusion = null]) => ({ id: ++jobId, name, status, conclusion }));
async function prH(n, head, { contexts, rollup, runs }) {
	await gh("/_sim/pr", { repo: REPO_H, n, head, rollupState: rollup ?? null });
	if (contexts) await gh("/_sim/checks", { repo: REPO_H, n, contexts });
	if (runs) await gh("/_sim/actions", { repo: REPO_H, head, runs });
}
const deploy = (id, sha_, state, environment = "production") => gh("/_sim/deploy", { repo: REPO_D, id, sha: sha_, environment, state });
const compare = (base, head, status) => gh("/_sim/compare", { repo: REPO_D, base, head, status });
const setDeploy = (deploySource, deployEnv) => api("PATCH", `/api/acp/projects/${PD}/automation`, { deploySource, ...(deployEnv !== undefined ? { deployEnv } : {}) });
const parse = (s) => {
	try {
		return JSON.parse(s ?? "null");
	} catch {
		return null;
	}
};
const waitCount = (agent) => q("SELECT COUNT(*) AS n FROM external_waits WHERE agent = ?", agent)[0].n;
/** Lets the reader (1 s poll in the lab) take a few rounds. */
const rounds = (n = 4) => sleep(n * 1200);
const projRead = (pid) => q("SELECT read_state, read_reason FROM projects WHERE project_id = ?", pid)[0];

// ── Setup ─────────────────────────────────────────────────────────────────
async function setup() {
	SCEN = "setup";
	await gh("/_sim/reset");
	await gh("/_sim/repo", { repo: REPO_D, tokens: [TOK[REPO_D]], required: { main: REQUIRED } });
	await gh("/_sim/repo", { repo: REPO_H, tokens: [TOK[REPO_H]], required: { main: REQUIRED }, forbidCheckRuns: true });
	const mk = async (name, repo) => {
		const pid = (await api("POST", "/api/projects", { name: `${name} ${P}`, clientRequestId: randomUUID() })).body.projectId;
		const s = await api("POST", `/api/acp/projects/${pid}/secrets`, { name: "ST_GITHUB_TOKEN", value: TOK[repo] });
		if (s.status !== 201) throw new Error(`secret: ${ev(s)}`);
		const a = await api("PATCH", `/api/acp/projects/${pid}/automation`, { repo, automation: "active" });
		if (a.status !== 200) throw new Error(`automation: ${ev(a)}`);
		return pid;
	};
	PD = await mk("Deploy", REPO_D);
	PH = await mk("Hidden", REPO_H);
	await Promise.all([newAgent(D1, PD), newAgent(H1, PH)]);
	CD = await newConv(PD, "deploys");
	CH = await newConv(PH, "checks ocultos");
	check("lab ready", true, { PD, PH, build: BUILD.slice(0, 7) });
}

// ── #338: deploy source per project ───────────────────────────────────────
const S = {};

// No source: refused at declare, actionable, nothing written.
S.D1 = async () => {
	const p = q("SELECT deploy_source, deploy_env FROM projects WHERE project_id = ?", PD)[0];
	check("a new project has no deploy source (NULL, nothing defaults to server)", p.deploy_source === null && p.deploy_env === null, p);
	const before = waitCount(D1);
	const d = await st(D1, `wait deploy ${sha()}`, { conv: CD });
	check("st wait deploy without a source → exit ≠ 0, deploy-not-configured, says what to do", d.code !== 0 && /no tiene configurado cómo verificar un deploy/.test(d.text) && /st wait run/.test(d.text), short(d.text, 220));
	check("…and no wait row was written", waitCount(D1) === before, { before, after: waitCount(D1) });
	const bad = await setDeploy("server", "production");
	const bad2 = await setDeploy("github");
	const bad3 = await setDeploy("ftp");
	check("PATCH guards: env only with github (400), github needs an env (400), unknown source (400)", bad.status === 400 && bad2.status === 400 && bad3.status === 400, [ev(bad), ev(bad2), ev(bad3)]);
};

// Source `server`: met by THIS backend's build (equal or a descendant), else open.
S.D2 = async () => {
	await restartBackend("stop", `ST_BUILD_SHA=${BUILD}\n`);
	const v = await api("GET", "/api/version");
	check("the lab backend runs BUILD (/api/version)", v.body?.sha === BUILD, ev(v));
	const r = await setDeploy("server");
	check("PATCH deploySource server → 200, deploy {source: server, env: null}", r.status === 200 && r.body?.deploy?.source === "server" && r.body.deploy.env === null, ev(r));
	const same = await declare(D1, `deploy ${BUILD}`, { conv: CD });
	const w1 = await waitSettled(same.wait?.id ?? -1);
	check("server: deploy of the running sha → met success (identical), delivered once", w1?.outcome === "success" && parse(w1.outcome_json)?.compare === "identical" && deliveries(w1.id).length === 1, { outcome: w1?.outcome, json: w1?.outcome_json, n: w1 && deliveries(w1.id).length });
	const anc = sha();
	await compare(anc, BUILD, "ahead");
	const a = await declare(D1, `deploy ${anc}`, { conv: CD });
	const w2 = await waitSettled(a.wait?.id ?? -1);
	check("server: an ancestor of the running build → met success (ahead)", w2?.outcome === "success" && parse(w2.outcome_json)?.compare === "ahead", w2?.outcome_json);
	const other = sha();
	await compare(other, BUILD, "behind");
	const o = await declare(D1, `deploy ${other}`, { conv: CD });
	await rounds();
	const w3 = waitRow(o.wait?.id ?? -1);
	check("server: a commit not in the build → stays open", w3?.state === "open", { state: w3?.state, observed: w3?.observed });
	S.D2.open = o.wait?.id;
};

// Changing the source cancels the open deploy waits (trigger, same statement), with their reason.
S.D3 = async () => {
	// Its own open wait (the runner of scenarios cancels what each one leaves open).
	await setDeploy("server");
	const other = sha();
	await compare(other, BUILD, "behind");
	const o = await declare(D1, `deploy ${other}`, { conv: CD });
	const id = o.wait?.id;
	await rounds(2);
	if (!check("an open server deploy wait to start from", waitRow(id ?? -1)?.state === "open", waitRow(id ?? -1)?.state)) return;
	const r = await setDeploy("github", "production");
	const w = waitRow(id);
	check("server → github: the open deploy wait is cancelled at once, reason deploy-source-changed", r.status === 200 && w.state === "cancelled" && w.reason === "deploy-source-changed", { status: r.status, state: w.state, reason: w.reason });
	await rounds(2);
	check("…and nothing is delivered for it", deliveries(id).length === 0);
};

// Source `github`: the latest successful deployment of the environment.
S.D4 = async () => {
	const x = sha();
	await deploy(++depId, x, "in_progress");
	await deploy(depId, x, "success");
	const d = await declare(D1, `deploy ${x}`, { conv: CD });
	check("github: declared (token can read deployments)", d.code === 0 && !!d.wait && d.wait.kind === "deploy", short(d.text, 160));
	const w = await waitSettled(d.wait?.id ?? -1);
	const j = parse(w?.outcome_json);
	check("github: same commit deployed with success → met success identical, environment production", w?.outcome === "success" && j?.compare === "identical" && j?.environment === "production" && j?.deployed === x, w?.outcome_json);
	check("…delivered once, and the text does not name this backend's build", deliveries(w.id).length === 1 && !deliveredText(w).includes(BUILD.slice(0, 7)), short(deliveredText(w), 240));
	const log = (await ghLog()).filter((l) => l.path === `/repos/${REPO_D}/deployments` || /deployments\/\d+\/statuses$/.test(l.path));
	check("ghsim: the reader read deployments and their latest status with the project's token", log.length > 0 && log.every((l) => l.token?.includes("(st-lab/delta)")), log.slice(-3).map((l) => `${l.path} ${l.token}`));
};
S.D5 = async () => {
	const y = sha();
	const z = sha();
	await deploy(++depId, z, "success");
	await compare(y, z, "ahead");
	const d = await declare(D1, `deploy ${y}`, { conv: CD });
	const w = await waitSettled(d.wait?.id ?? -1);
	const j = parse(w?.outcome_json);
	check("github: a descendant deployed → met success (ahead), deployed = the descendant", w?.outcome === "success" && j?.compare === "ahead" && j?.deployed === z, w?.outcome_json);
};
S.D6 = async () => {
	// W deployed, then a rollback to the older V: the latest success is V, W...V is `behind`.
	const v = sha();
	const wsha = sha();
	await deploy(++depId, v, "success");
	await deploy(++depId, wsha, "success");
	await deploy(++depId, v, "success");
	await compare(wsha, v, "behind");
	const d = await declare(D1, `deploy ${wsha}`, { conv: CD });
	await rounds();
	const w = waitRow(d.wait?.id ?? -1);
	const o = parse(w?.observed);
	check("github: rollback to an older commit → NOT met, open, observed compare behind", w?.state === "open" && o?.compare === "behind" && o?.deployed === v.slice(0, 7), { state: w?.state, observed: w?.observed });
	await api("POST", `/api/acp/waits/${w.id}/cancel`);
};
S.D7 = async () => {
	const f = sha();
	await deploy(++depId, f, "failure");
	const d = await declare(D1, `deploy ${f}`, { conv: CD });
	const w = await waitSettled(d.wait?.id ?? -1);
	check("github: the exact commit's deployment failed → met failure, delivered once", w?.outcome === "failure" && parse(w.outcome_json)?.conclusion === "failure" && deliveries(w.id).length === 1, w?.outcome_json);
	const e = sha();
	await deploy(++depId, e, "error");
	const d2 = await declare(D1, `deploy ${e}`, { conv: CD });
	const w2 = await waitSettled(d2.wait?.id ?? -1);
	check("github: latest status error → failure too", w2?.outcome === "failure" && parse(w2.outcome_json)?.conclusion === "error", w2?.outcome_json);
	const s = sha();
	await deploy(++depId, s, "failure", "staging");
	const d3 = await declare(D1, `deploy ${s}`, { conv: CD });
	await rounds();
	check("github: a failure in ANOTHER environment decides nothing (open)", waitRow(d3.wait?.id ?? -1)?.state === "open", waitRow(d3.wait?.id ?? -1)?.observed);
	await api("POST", `/api/acp/waits/${d3.wait.id}/cancel`);
};
// 403 on deployments: refused at declare (naming the permission); during a read: the wait is marked, never the project.
S.D8 = async () => {
	await gh("/_sim/fault", { match: "/deployments$", mode: "403", times: -1, repo: REPO_D });
	const before = waitCount(D1);
	const d = await st(D1, `wait deploy ${sha()}`, { conv: CD });
	check("403 on deployments at declare → exit ≠ 0, deploy-permission naming «Deployments (lectura)»", d.code !== 0 && /permiso Deployments \(lectura\)/.test(d.text), short(d.text, 220));
	check("…no wait written", waitCount(D1) === before);
	await gh("/_sim/faults/clear");
	const x = sha();
	const ok = await declare(D1, `deploy ${x}`, { conv: CD });
	await rounds(2);
	await gh("/_sim/fault", { match: "/deployments", mode: "403", times: -1, repo: REPO_D });
	const marked = await until(async () => (waitRow(ok.wait.id)?.read_error === "deploy-unreadable" ? waitRow(ok.wait.id) : null), 15_000);
	check("403 while reading → open, read_error deploy-unreadable", marked?.state === "open", { state: marked?.state, err: waitRow(ok.wait.id)?.read_error });
	check("…the project stays readable (read_state not unreadable)", projRead(PD)?.read_state !== "unreadable", projRead(PD));
	await gh("/_sim/faults/clear");
	await deploy(++depId, x, "success");
	const w = await waitSettled(ok.wait.id);
	check("…the permission back: the same wait is met (success)", w?.outcome === "success" && w.read_error === null, { outcome: w?.outcome, err: w?.read_error });
};
// A change of environment cancels open deploy waits; back to no source: refused again.
S.D9 = async () => {
	const d = await declare(D1, `deploy ${sha()}`, { conv: CD });
	const r = await setDeploy("github", "staging");
	const w = waitRow(d.wait?.id ?? -1);
	check("github production → staging: open deploy wait cancelled (deploy-source-changed)", r.status === 200 && w?.state === "cancelled" && w.reason === "deploy-source-changed", { state: w?.state, reason: w?.reason });
	const same = await declare(D1, `deploy ${sha()}`, { conv: CD });
	const r2 = await setDeploy("github", "staging");
	check("the same source and env again cancels nothing", r2.status === 200 && waitRow(same.wait.id)?.state === "open", waitRow(same.wait.id)?.state);
	const p = q("SELECT COUNT(*) AS n FROM external_waits WHERE agent = ? AND kind <> 'deploy' AND state = 'open'", D1)[0].n;
	const r3 = await setDeploy(null);
	check("→ no source: the open deploy wait cancelled; other kinds untouched", r3.status === 200 && waitRow(same.wait.id)?.state === "cancelled" && q("SELECT COUNT(*) AS n FROM external_waits WHERE agent = ? AND kind <> 'deploy' AND state = 'open'", D1)[0].n === p, waitRow(same.wait.id)?.reason);
	const again = await st(D1, `wait deploy ${sha()}`, { conv: CD });
	check("…and st wait deploy is refused again (deploy-not-configured)", again.code !== 0 && /no tiene configurado/.test(again.text), short(again.text, 120));
};

// ── #263: «checks» with hidden check runs (private repo, fine-grained token) ──
const green3 = () => [cr("Backend", "COMPLETED", "SUCCESS"), cr("Frontend", "COMPLETED", "SUCCESS"), cr("e2e", "COMPLETED", "SUCCESS")];
const greenJobs = () => [{ id: ++jobId, jobs: jobs(["Backend", "completed", "success"], ["Frontend", "completed", "success"], ["e2e", "completed", "success"]) }];
async function hidden(label, { contexts, rollup, runs }, expect) {
	const n = nextPr();
	const head = sha();
	await prH(n, head, { contexts, rollup, runs });
	const d = await declare(H1, `pr ${n} checks`, { conv: CH });
	return { n, head, d, wait: d.wait };
}
S.H1 = async () => {
	const { d, head } = await hidden("green", { contexts: green3(), rollup: "SUCCESS", runs: greenJobs() });
	const w = await waitSettled(d.wait?.id ?? -1);
	const j = parse(w?.outcome_json);
	check("all green (3 hidden runs, 3 Actions jobs, aggregate SUCCESS) → met success via actions, hidden 0", w?.outcome === "success" && w.outcome_sha === head && j?.via === "actions" && j?.hidden === 0, w?.outcome_json);
	check("…delivered once; the text names the source (jobs de Actions + estado agregado)", deliveries(w.id).length === 1 && /jobs de Actions/.test(deliveredText(w)), short(deliveredText(w), 300));
	const log = (await ghLog()).filter((l) => l.path.startsWith(`/repos/${REPO_H}/actions/runs`));
	check("ghsim: runs read by head_sha, jobs with filter=latest", log.some((l) => l.query?.includes(`head_sha=${head}`)) && log.some((l) => /\/jobs$/.test(l.path) && l.query?.includes("filter=latest")), log.slice(-3).map((l) => `${l.path}${l.query}`));
	check("the project stays ok (hidden nodes are not a refused token)", projRead(PH)?.read_state !== "unreadable", projRead(PH));
};
S.H2 = async () => {
	const { d } = await hidden("red", { contexts: green3(), rollup: "FAILURE", runs: [{ id: ++jobId, jobs: jobs(["Backend", "completed", "failure"], ["Frontend", "completed", "success"], ["e2e", "completed", "success"]) }] });
	const w = await waitSettled(d.wait?.id ?? -1);
	const j = parse(w?.outcome_json);
	check("one job red + aggregate FAILURE → met failure naming Backend", w?.outcome === "failure" && JSON.stringify(j?.failed ?? []).includes("Backend") && j?.via === "actions", w?.outcome_json);
};
S.H3 = async () => {
	const { d, n, head } = await hidden("pending", { contexts: green3(), rollup: "PENDING", runs: [{ id: ++jobId, jobs: jobs(["Backend", "completed", "success"], ["Frontend", "in_progress"], ["e2e", "completed", "success"]) }] });
	await rounds();
	check("one job pending + aggregate PENDING → open, nothing delivered", waitRow(d.wait.id)?.state === "open" && deliveries(d.wait.id).length === 0, waitRow(d.wait.id)?.observed);
	await prH(n, head, { rollup: "SUCCESS", runs: greenJobs() });
	const w = await waitSettled(d.wait.id);
	check("…it finishes green → met success", w?.outcome === "success", w?.outcome_json);
};
S.H4 = async () => {
	const ctx = [...green3(), cr("ext-scan", "COMPLETED", "SUCCESS", 99999)];
	const { d } = await hidden("ext ok", { contexts: ctx, rollup: "SUCCESS", runs: greenJobs() });
	const w = await waitSettled(d.wait?.id ?? -1);
	const j = parse(w?.outcome_json);
	check("external check hidden + aggregate SUCCESS → success with hidden 1, the text says 1 check not visible", w?.outcome === "success" && j?.hidden === 1 && /1 checks? no visibles?/.test(deliveredText(w)), { json: w?.outcome_json, text: short(deliveredText(w), 300) });
};
S.H5 = async () => {
	const ctx = [...green3(), cr("ext-scan", "COMPLETED", "FAILURE", 99999)];
	const { d } = await hidden("ext fail", { contexts: ctx, rollup: "FAILURE", runs: greenJobs() });
	const w = await waitSettled(d.wait?.id ?? -1);
	const j = parse(w?.outcome_json);
	check("external hidden + aggregate FAILURE (every job green) → failure, hiddenFailure, «un check que este token no puede ver»", w?.outcome === "failure" && j?.hiddenFailure === true && /no puede ver/.test(deliveredText(w)), { json: w?.outcome_json, text: short(deliveredText(w), 300) });
};
S.H6 = async () => {
	const ctx = [...green3(), cr("ext-scan", "IN_PROGRESS", null, 99999)];
	const { d } = await hidden("ext pending", { contexts: ctx, rollup: "PENDING", runs: greenJobs() });
	await rounds();
	check("external hidden + aggregate PENDING → open", waitRow(d.wait.id)?.state === "open" && deliveries(d.wait.id).length === 0, waitRow(d.wait.id)?.observed);
};
S.H7 = async () => {
	// Required Frontend never started: one hidden node (Backend), one job (Backend). Aggregate SUCCESS.
	const { d } = await hidden("not started", { contexts: [cr("Backend", "COMPLETED", "SUCCESS")], rollup: "SUCCESS", runs: [{ id: ++jobId, jobs: jobs(["Backend", "completed", "success"]) }] });
	await rounds(5);
	const w = waitRow(d.wait.id);
	check("a required check that did not start (Frontend) keeps it open, even with aggregate SUCCESS", w?.state === "open" && deliveries(w.id).length === 0, w?.observed);
};
S.H8 = async () => {
	// Re-run: the first attempt failed (delivered), the re-run passes; the agent waits again on the same head.
	const { d, n, head } = await hidden("rerun", { contexts: green3(), rollup: "FAILURE", runs: [{ id: 777001, jobs: jobs(["Backend", "completed", "failure"], ["Frontend", "completed", "success"], ["e2e", "completed", "success"]) }] });
	const w1 = await waitSettled(d.wait?.id ?? -1);
	check("attempt 1 failed → failure", w1?.outcome === "failure", w1?.outcome_json);
	await prH(n, head, { rollup: "SUCCESS", runs: [{ id: 777001, jobs: jobs(["Backend", "completed", "success"], ["Frontend", "completed", "success"], ["e2e", "completed", "success"]) }] });
	const d2 = await declare(H1, `pr ${n} checks`, { conv: CH });
	const w2 = await waitSettled(d2.wait?.id ?? -1);
	check("re-run (latest attempt green, same run id, same head) → the new wait is met success", w2?.outcome === "success" && w2.outcome_sha === head, w2?.outcome_json);
};
S.H9 = async () => {
	const { d, n } = await hidden("new head", { contexts: green3(), rollup: "PENDING", runs: [{ id: ++jobId, jobs: jobs(["Backend", "in_progress"]) }] });
	await rounds(2);
	const h2 = sha();
	await prH(n, h2, { contexts: green3(), rollup: "SUCCESS", runs: greenJobs() });
	const w = await waitSettled(d.wait.id);
	check("new head while waiting → judged on the new head (outcome_sha = head 2)", w?.outcome === "success" && w.outcome_sha === h2, { sha: w?.outcome_sha?.slice(0, 7), h2: h2.slice(0, 7) });
	const log = (await ghLog()).filter((l) => l.path === `/repos/${REPO_H}/actions/runs` && l.query?.includes(h2));
	check("ghsim: Actions read for head 2", log.length > 0);
};
S.H10 = async () => {
	await gh("/_sim/fault", { match: "/actions/runs", mode: "403", times: -1, repo: REPO_H });
	const { d, n, head } = await hidden("403", { contexts: green3(), rollup: "SUCCESS", runs: greenJobs() });
	const w = await until(async () => (waitRow(d.wait?.id ?? -1)?.read_error === "checks-unreadable" ? waitRow(d.wait.id) : null), 15_000);
	const o = parse(w?.observed);
	check("403 on Actions → open, read_error checks-unreadable, observed.missing «Actions: read»", w?.state === "open" && o?.missing === "Actions: read", { err: w?.read_error, observed: w?.observed });
	check("…never the project (read_state not unreadable)", projRead(PH)?.read_state !== "unreadable", projRead(PH));
	await gh("/_sim/faults/clear");
	const ok = await waitSettled(d.wait.id);
	check("…permission back: the same wait is met success", ok?.outcome === "success" && ok.outcome_sha === head, ok?.outcome_json);
};
S.H11 = async () => {
	const { d } = await hidden("contradiction", { contexts: green3(), rollup: "SUCCESS", runs: [{ id: ++jobId, jobs: jobs(["Backend", "completed", "success"], ["Frontend", "in_progress"], ["e2e", "completed", "success"]) }] });
	const w = await until(async () => (waitRow(d.wait?.id ?? -1)?.read_error === "checks-contradiction" ? waitRow(d.wait.id) : null), 15_000);
	check("aggregate SUCCESS while a visible job still runs → open, read_error checks-contradiction", w?.state === "open", { err: waitRow(d.wait.id)?.read_error, observed: waitRow(d.wait.id)?.observed });
};
S.H12 = async () => {
	// A PR closed unmerged ends the wait `closed` even with hidden checks.
	const { d, n } = await hidden("closed", { contexts: green3(), rollup: "PENDING", runs: greenJobs() });
	await rounds(1);
	await gh("/_sim/pr", { repo: REPO_H, n, state: "CLOSED" });
	const w = await waitSettled(d.wait.id);
	check("PR closed unmerged with hidden checks → met closed", w?.outcome === "closed", w?.outcome);
};

// ── Run ───────────────────────────────────────────────────────────────────
const order = Object.keys(S);
await setup();
for (const k of order) {
	if (ONLY.length && !ONLY.includes(k)) continue;
	SCEN = k;
	try {
		await S[k]();
	} catch (err) {
		check("scenario ran to the end", false, err.stack?.split("\n").slice(0, 3).join(" | "));
	}
	await gh("/_sim/faults/clear").catch(() => {});
	for (const a of [D1, H1]) await cancelOpen(a).catch(() => {});
}
SCEN = "summary";
const pass = results.filter((r) => r.ok === true).length;
console.log(`\n${pass} PASS / ${failures} FAIL`);
if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify({ prefix: P, pass, fail: failures, results }, null, 1));
process.exit(failures ? 1 : 0);
