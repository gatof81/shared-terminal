#!/usr/bin/env node
// Etapa 5.5 #335 on integration/e55: the project's GitHub access diagnosis — refusal at
// declare, open waits closed when a diagnosis makes their kind unreadable (one actionable
// delivery in `active`, suppressed in `observe`), temporary errors (403 retry-after, 502)
// close nothing, the project's reason in `st wait list`. Lab: ../5d-sim (ghsim with the
// diagnosis endpoints). Synthetic data only.
//   eval "export $(LAB=/tmp/e55m PORT_BASE=20300 ../5d-sim/local/lab.sh env)"
//   RESULTS=/tmp/e55m/w335.json node --no-warnings w335.mjs [X1 X4 …]
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20410";
const GH = process.env.GH ?? "http://127.0.0.1:20401";
const LAB = process.env.LAB ?? "/tmp/e55m";
const DB_PATH = process.env.DB_PATH ?? `${LAB}/db/n.sqlite`;
const LABSH = new URL("../5d-sim/local/lab.sh", import.meta.url).pathname;
const P = process.env.PREFIX ?? `x${randomBytes(2).toString("hex")}`;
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
const REPO_A = "st-lab/alfa"; // active
const REPO_O = "st-lab/oscar"; // observe
const REPO_F = "st-lab/foxtrot"; // check runs hidden from the token (private, fine-grained)
const TOK = { [REPO_A]: `ghs_alfa0${randomBytes(12).toString("hex")}`, [REPO_O]: `ghs_oscar${randomBytes(12).toString("hex")}`, [REPO_F]: `ghs_foxtr${randomBytes(12).toString("hex")}` };
const APP = 15368;
const REQUIRED = [{ context: "Backend", app_id: APP }];
const AA = `${P}a`, AO = `${P}o`, AF = `${P}f`;
let PA, PO, PF, CA, CO, CF;
let prN = 500;
let runId = 90_000;
const sha = () => randomBytes(20).toString("hex");
const pending = () => [{ type: "check", name: "Backend", status: "IN_PROGRESS", conclusion: null, appId: APP, databaseId: ++runId, isRequired: true }];
const parse = (x) => {
	try {
		return JSON.parse(x ?? "null");
	} catch {
		return null;
	}
};
const waitCount = (agent) => q("SELECT COUNT(*) AS n FROM external_waits WHERE agent = ?", agent)[0].n;
const rounds = (n = 4) => sleep(n * 1200);
const probe = async (pid) => api("POST", `/api/acp/projects/${pid}/automation/probe`);
const item = (acc, key) => acc?.items?.find((i) => i.key === key);
const items = (acc) => (acc?.items ?? []).map((i) => `${i.key}=${i.state}${i.permission ? `(${i.permission})` : ""}`).join(" ");
/** Checks and Actions refused to the token of a repo (403 without retry-after: a missing permission). */
const denyChecks = async (repo) => {
	await gh("/_sim/fault", { match: "/check-runs$", mode: "403", times: -1, repo });
	await gh("/_sim/fault", { match: "/actions/runs$", mode: "403", times: -1, repo });
};
async function openPr(repo) {
	const n = ++prN;
	await gh("/_sim/pr", { repo, n, head: sha() });
	await gh("/_sim/checks", { repo, n, contexts: pending() });
	return n;
}
async function openRun(repo) {
	const id = ++runId;
	await gh("/_sim/run", { repo, id, status: "in_progress", head_sha: sha() });
	return id;
}

// ── Setup ─────────────────────────────────────────────────────────────────
async function setup() {
	SCEN = "setup";
	await gh("/_sim/reset");
	await gh("/_sim/repo", { repo: REPO_A, tokens: [TOK[REPO_A]], required: { main: REQUIRED } });
	await gh("/_sim/repo", { repo: REPO_O, tokens: [TOK[REPO_O]], required: { main: REQUIRED } });
	await gh("/_sim/repo", { repo: REPO_F, tokens: [TOK[REPO_F]], required: { main: REQUIRED }, forbidCheckRuns: true });
	const mk = async (name, repo, automation) => {
		const pid = (await api("POST", "/api/projects", { name: `${name} ${P}`, clientRequestId: randomUUID() })).body.projectId;
		const s = await api("POST", `/api/acp/projects/${pid}/secrets`, { name: "ST_GITHUB_TOKEN", value: TOK[repo] });
		if (s.status !== 201) throw new Error(`secret: ${ev(s)}`);
		const a = await api("PATCH", `/api/acp/projects/${pid}/automation`, { repo, automation });
		if (a.status !== 200) throw new Error(`automation: ${ev(a)}`);
		return pid;
	};
	PA = await mk("Acceso A", REPO_A, "active");
	PO = await mk("Acceso O", REPO_O, "observe");
	PF = await mk("Acceso F", REPO_F, "active");
	await Promise.all([newAgent(AA, PA), newAgent(AO, PO), newAgent(AF, PF)]);
	CA = await newConv(PA, "acceso");
	CO = await newConv(PO, "acceso");
	CF = await newConv(PF, "acceso");
	check("lab ready", true, { PA, PO, PF });
}

const S = {};

// The diagnosis itself: a healthy token; a fine-grained one in a private repo (checks via Actions).
S.X1 = async () => {
	const r = await probe(PA);
	check("«Probar acceso» on a healthy token → every capability available, deployments not-configured", r.status === 200 && ["repo", "pulls", "actions", "checks", "statuses", "protection"].every((k) => item(r.body, k)?.state === "available") && item(r.body, "deployments")?.state === "not-configured" && r.body.testedAt, items(r.body));
	const log = (await ghLog()).filter((l) => l.path.startsWith(`/repos/${REPO_A}`) && l.token?.includes(`(${REPO_A})`));
	check("ghsim: one GET per capability with the project's token (repo, pulls, runs, branch, rules, check-runs, status)", ["/pulls", "/actions/runs", "/branches/main", "/rules/branches/main", "/check-runs", "/status"].every((x) => log.some((l) => l.path.endsWith(x))), log.slice(-8).map((l) => l.path.replace(`/repos/${REPO_A}`, "")));
	const f = await probe(PF);
	check("fine-grained in a private repo: checks via-actions (check-runs 403, Actions readable)", item(f.body, "checks")?.state === "via-actions" && item(f.body, "actions")?.state === "available", items(f.body));
	const n = await openPr(REPO_F);
	const d = await declare(AF, `pr ${n} checks`, { conv: CF });
	check("…and `st wait pr N checks` is accepted there (via-actions is not a refusal)", d.code === 0 && d.wait?.kind === "pr-checks", short(d.text, 160));
};

// Refusal at declare, one actionable line; merged still allowed; nothing written.
S.X2 = async () => {
	await denyChecks(REPO_A);
	const r = await probe(PA);
	check("Checks + Actions refused → checks unavailable (Actions), actions missing-permission (Actions)", item(r.body, "checks")?.state === "unavailable" && item(r.body, "checks")?.permission === "Actions" && item(r.body, "actions")?.state === "missing-permission", items(r.body));
	const n = await openPr(REPO_A);
	const before = waitCount(AA);
	const c = await st(AA, `wait pr ${n} checks`, { conv: CA });
	check("st wait pr N checks → exit ≠ 0, ONE line: reason + alternative «st wait pr N merged»", c.code !== 0 && new RegExp(`No se puede esperar checks: el token del proyecto no tiene permiso “Actions” \\(lectura\\)\\. Alternativa: st wait pr ${n} merged`).test(c.text), short(c.text, 260));
	const run = await openRun(REPO_A);
	const rr = await st(AA, `wait run ${run}`, { conv: CA });
	check("st wait run → refused too (actions), with what to do", rr.code !== 0 && /No se puede esperar una corrida/.test(rr.text) && /Probar acceso/.test(rr.text), short(rr.text, 220));
	check("…nothing written for either", waitCount(AA) === before, { before, after: waitCount(AA) });
	const m = await declare(AA, `pr ${n} merged`, { conv: CA });
	check("st wait pr N merged → accepted (pulls available)", m.code === 0 && m.wait?.state === "open", short(m.text, 120));
	await gh("/_sim/faults/clear");
	await probe(PA);
	const ok = await declare(AA, `pr ${n} checks`, { conv: CA });
	check("permission back + probe → checks declarable again", ok.code === 0 && ok.wait?.kind === "pr-checks", short(ok.text, 120));
};

// Open waits a later diagnosis makes unreadable: closed with access-unavailable, ONE actionable delivery (active).
S.X3 = async () => {
	await probe(PA);
	const n = await openPr(REPO_A);
	const c = await declare(AA, `pr ${n} checks`, { conv: CA });
	const run = await openRun(REPO_A);
	const r = await declare(AA, `run ${run}`, { conv: CA });
	const m = await declare(AA, `pr ${n} merged`, { conv: CA });
	await rounds(2);
	if (!check("three open waits (checks, run, merged)", [c, r, m].every((x) => waitRow(x.wait?.id ?? -1)?.state === "open"), [c, r, m].map((x) => waitRow(x.wait?.id ?? -1)?.state))) return;
	await denyChecks(REPO_A);
	await probe(PA);
	const wc = await waitSettled(c.wait.id);
	const wr = await waitSettled(r.wait.id);
	const jc = parse(wc?.outcome_json);
	check("checks wait → met not-found, outcome_json {error: access-unavailable, capability: checks, missing: Actions}", wc?.state === "met" && wc.outcome === "not-found" && jc?.error === "access-unavailable" && jc?.capability === "checks" && jc?.missing === "Actions", { state: wc?.state, outcome: wc?.outcome, json: wc?.outcome_json });
	check("run wait → met not-found, capability actions", wr?.outcome === "not-found" && parse(wr.outcome_json)?.capability === "actions", wr?.outcome_json);
	check("merged wait stays open (pulls still readable)", waitRow(m.wait.id)?.state === "open", waitRow(m.wait.id)?.state);
	check("active: each closed wait delivered ONCE, as an actionable text (no «no existe ese PR»)", deliveries(c.wait.id).length === 1 && deliveries(r.wait.id).length === 1 && /no puede leer los checks \(falta el permiso Actions\)/.test(deliveredText(wc)) && /pedile al owner/.test(deliveredText(wc)) && !/no existe ese PR/.test(deliveredText(wc)), { c: short(deliveredText(wc), 260), r: short(deliveredText(wr), 200) });
	await probe(PA);
	await rounds(3);
	check("a second probe with the same diagnosis delivers nothing more", deliveries(c.wait.id).length === 1 && deliveries(r.wait.id).length === 1);
	const dm = await msgDone(wc.delivered_message_id);
	check("the agent ran the delivery (done)", dm?.state === "done", dm?.state);
	await gh("/_sim/faults/clear");
	await probe(PA);
};

// Same in observe: closed, never delivered.
S.X4 = async () => {
	await probe(PO);
	const n = await openPr(REPO_O);
	const c = await declare(AO, `pr ${n} checks`, { conv: CO });
	await rounds(2);
	await denyChecks(REPO_O);
	await probe(PO);
	const w = await waitClosed(c.wait?.id ?? -1);
	await rounds(3);
	check("observe: the checks wait is closed access-unavailable, delivery suppressed, no message", w?.outcome === "not-found" && parse(w.outcome_json)?.error === "access-unavailable" && waitRow(w.id).delivery === "suppressed" && deliveries(w.id).length === 0, { outcome: w?.outcome, delivery: waitRow(w?.id ?? -1)?.delivery, n: deliveries(w?.id ?? -1).length });
	await gh("/_sim/faults/clear");
	await probe(PO);
};

// Temporary answers close nothing: 403 with retry-after, 502 — whole probe or one capability.
S.X5 = async () => {
	const prev = (await probe(PA)).body;
	const n = await openPr(REPO_A);
	const c = await declare(AA, `pr ${n} checks`, { conv: CA });
	const run = await openRun(REPO_A);
	const r = await declare(AA, `run ${run}`, { conv: CA });
	const ids = [c.wait?.id, r.wait?.id];
	const allOpen = () => ids.every((id) => waitRow(id ?? -1)?.state === "open");
	// (a) the whole of GitHub answers 403 + retry-after
	await gh("/_sim/fault", { match: ".", mode: "retry-after", times: -1, repo: REPO_A });
	const a = await probe(PA);
	check("403 retry-after everywhere → no answer: items kept, failedAt set", a.status === 200 && a.body.failedAt && a.body.testedAt === prev.testedAt && items(a.body) === items(prev), { failedAt: a.body.failedAt, items: items(a.body) });
	await rounds(3);
	check("…no wait closed", allOpen(), ids.map((id) => waitRow(id ?? -1)?.state));
	await gh("/_sim/faults/clear");
	// (b) 403 retry-after only on check-runs and runs
	await gh("/_sim/fault", { match: "/check-runs$", mode: "retry-after", times: -1, repo: REPO_A });
	await gh("/_sim/fault", { match: "/actions/runs$", mode: "retry-after", times: -1, repo: REPO_A });
	const b = await probe(PA);
	check("403 retry-after on checks/actions → temporary-error (not a missing permission)", item(b.body, "checks")?.state === "temporary-error" && item(b.body, "actions")?.state === "temporary-error", items(b.body));
	await rounds(2);
	check("…no wait closed", allOpen());
	const st1 = await st(AA, `wait pr ${n} checks`, { conv: CA });
	check("…and declaring is not refused on a temporary error", st1.code === 0, short(st1.text, 120));
	await gh("/_sim/faults/clear");
	// (c) 502 everywhere, then on one capability
	const before5 = items(b.body);
	await gh("/_sim/fault", { match: ".", mode: "500", times: -1, repo: REPO_A });
	const c5 = await probe(PA);
	check("502 everywhere → failedAt, items kept (the previous diagnosis)", c5.body.failedAt && c5.body.failedAt !== a.body.failedAt && items(c5.body) === before5 && c5.body.testedAt === b.body.testedAt, { failedAt: c5.body.failedAt, items: items(c5.body) });
	await gh("/_sim/faults/clear");
	await gh("/_sim/fault", { match: "/check-runs$", mode: "500", times: -1, repo: REPO_A });
	const d5 = await probe(PA);
	check("502 on check-runs → checks temporary-error", item(d5.body, "checks")?.state === "temporary-error", items(d5.body));
	await rounds(2);
	check("…no wait closed after any of it", allOpen(), ids.map((id) => waitRow(id ?? -1)?.state));
	await gh("/_sim/faults/clear");
};

// Automatic re-diagnosis: a new token (secret) and turning `active` close what became unreadable without «Probar acceso».
S.X6 = async () => {
	await probe(PA);
	const n = await openPr(REPO_A);
	const c = await declare(AA, `pr ${n} checks`, { conv: CA });
	await rounds(1);
	await denyChecks(REPO_A);
	const s = await api("PUT", `/api/acp/projects/${PA}/secrets/ST_GITHUB_TOKEN`, { value: TOK[REPO_A] });
	const w = await waitClosed(c.wait?.id ?? -1, 15_000);
	check("replacing ST_GITHUB_TOKEN re-diagnoses by itself: the checks wait closed access-unavailable", s.status < 300 && w?.outcome === "not-found" && parse(w.outcome_json)?.error === "access-unavailable", { secret: s.status, outcome: w?.outcome });
	await gh("/_sim/faults/clear");
	await probe(PO);
	const n2 = await openPr(REPO_O);
	const c2 = await declare(AO, `pr ${n2} checks`, { conv: CO });
	await rounds(1);
	await denyChecks(REPO_O);
	await api("PATCH", `/api/acp/projects/${PO}/automation`, { automation: "active" });
	const w2 = await waitClosed(c2.wait?.id ?? -1, 15_000);
	check("turning the project active re-diagnoses: closed access-unavailable", w2?.outcome === "not-found" && parse(w2.outcome_json)?.error === "access-unavailable", { outcome: w2?.outcome, delivery: w2?.delivery });
	const s2 = await waitSettled(c2.wait?.id ?? -1, 20_000);
	check("…closed while active: delivered once", s2?.delivery === "delivered" && deliveries(s2.id).length === 1, { delivery: s2?.delivery, n: s2 && deliveries(s2.id).length });
	await api("PATCH", `/api/acp/projects/${PO}/automation`, { automation: "observe" });
	await gh("/_sim/faults/clear");
	await probe(PO);
	await probe(PA);
};

// The reason in `st wait list`: the project's (no token, token refused) or the wait's own read_error, as a sentence.
S.X7 = async () => {
	const n = await openPr(REPO_A);
	const m = await declare(AA, `pr ${n} merged`, { conv: CA });
	await gh("/_sim/fault", { match: ".", mode: "401", times: -1, repo: REPO_A });
	const un = await until(async () => (q("SELECT read_state FROM projects WHERE project_id = ?", PA)[0].read_state === "unreadable" ? 1 : null), 20_000);
	const l1 = await st(AA, "wait list", { conv: CA });
	const line = l1.text.split("\n").find((x) => x.includes(`espera #${m.wait?.id} `)) ?? "";
	check("token refused (401): the project unreadable and the open wait's line says «GitHub rechazó el token del proyecto»", !!un && /sin leer: GitHub rechazó el token del proyecto/.test(line), short(line, 240));
	await gh("/_sim/faults/clear");
	const del = await api("DELETE", `/api/acp/projects/${PA}/secrets/ST_GITHUB_TOKEN`);
	await until(async () => (q("SELECT read_reason FROM projects WHERE project_id = ?", PA)[0].read_reason === "no-token" ? 1 : null), 20_000);
	const l2 = await st(AA, "wait list", { conv: CA });
	const line2 = l2.text.split("\n").find((x) => x.includes(`espera #${m.wait?.id} `)) ?? "";
	check("no token: «el proyecto no tiene el secreto ST_GITHUB_TOKEN»", del.status < 300 && /sin leer: el proyecto no tiene el secreto ST_GITHUB_TOKEN/.test(line2), { del: del.status, line: short(line2, 240), wait: waitRow(m.wait?.id ?? -1)?.state });
	await api("POST", `/api/acp/projects/${PA}/secrets`, { name: "ST_GITHUB_TOKEN", value: TOK[REPO_A] });
	await gh("/_sim/faults/clear");
	// A wait's own read_error: hidden checks with Actions refused on the runs list after declaring.
	await probe(PF);
	const nf = ++prN;
	const head = sha();
	await gh("/_sim/pr", { repo: REPO_F, n: nf, head, rollupState: "PENDING" });
	await gh("/_sim/checks", { repo: REPO_F, n: nf, contexts: pending() });
	const d = await declare(AF, `pr ${nf} checks`, { conv: CF });
	await gh("/_sim/fault", { match: "/actions/runs$", mode: "403", times: -1, repo: REPO_F });
	await until(async () => (waitRow(d.wait?.id ?? -1)?.read_error === "checks-unreadable" ? 1 : null), 15_000);
	const l3 = await st(AF, "wait list", { conv: CF });
	const line3 = l3.text.split("\n").find((x) => x.includes(`espera #${d.wait?.id} `)) ?? "";
	check("the wait's read_error as a sentence: «al token le falta el permiso Actions (lectura)», never a bare code", /sin leer los checks: al token le falta el permiso Actions \(lectura\)/.test(line3) && !/checks-unreadable/.test(line3), short(line3, 240));
	await gh("/_sim/faults/clear");
};

// ── Run ───────────────────────────────────────────────────────────────────
await setup();
for (const k of Object.keys(S)) {
	if (ONLY.length && !ONLY.includes(k)) continue;
	SCEN = k;
	try {
		await S[k]();
	} catch (err) {
		check("scenario ran to the end", false, err.stack?.split("\n").slice(0, 3).join(" | "));
	}
	await gh("/_sim/faults/clear").catch(() => {});
	for (const a of [AA, AO, AF]) await cancelOpen(a).catch(() => {});
}
SCEN = "summary";
const pass = results.filter((r) => r.ok === true).length;
console.log(`\n${pass} PASS / ${failures} FAIL`);
if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify({ prefix: P, pass, fail: failures, results }, null, 1));
process.exit(failures ? 1 : 0);
