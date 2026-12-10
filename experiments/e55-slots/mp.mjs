#!/usr/bin/env node
// Etapa 5.5 #339 (owner request, sections 10-13, 15, 18): automation across several projects
// against a lab Shared Terminal whose GitHub is ../5d-sim/ghsim.mjs (with the REAL error shapes:
// 200 + FORBIDDEN per CheckRun node, 403 «Resource not accessible by personal access token»,
// 404 for a repo the token cannot see, 401, per-token rate limit). Synthetic data only.
//   eval "export $(LAB=/tmp/e55s PORT_BASE=20400 ../5d-sim/local/lab.sh env)"; export PORT_BASE=20400
//   RESULTS=/tmp/e55s/mp.json node --no-warnings mp.mjs [A1 C2 …]
// Every check reads the evidence elsewhere than the call that acted: the simulator's request log
// (which token went where), the database (read-only), the runner's processes.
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
const newConv = async (title, projectId) => {
	const r = await api("POST", "/api/acp/conversations", { projectId, title, clientRequestId: randomUUID() });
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


// ── Simulated GitHub ──────────────────────────────────────────────────────
const ghLog = async (since = 0) => (await fetch(`${GH}/_sim/log?since=${since}`)).json();
const ghSeq = async () => (await ghLog()).at(-1)?.seq ?? 0;
const APP = 15368;
const REQUIRED = [
	{ context: "Backend", app_id: APP },
	{ context: "Frontend", app_id: APP },
];
const runCheck = (name, status, conclusion = null) => ({ type: "check", name, status, conclusion, appId: APP, databaseId: 1000 + Math.floor(Math.random() * 1e6), isRequired: REQUIRED.some((r) => r.context === name) });
const pendingChecks = () => [runCheck("Backend", "IN_PROGRESS"), runCheck("Frontend", "QUEUED")];
const greenChecks = () => [runCheck("Backend", "COMPLETED", "SUCCESS"), runCheck("Frontend", "COMPLETED", "SUCCESS")];
const redChecks = () => [runCheck("Backend", "COMPLETED", "FAILURE"), runCheck("Frontend", "COMPLETED", "SUCCESS")];
const sha = () => randomBytes(20).toString("hex");
// Four synthetic repos with the SAME name under four owners, a token each.
const R = { A: "lab-org-a/app", B: "lab-org-b/app", C: "lab-org-c/app", D: "lab-org-d/app" };
const TOK = Object.fromEntries(Object.entries(R).map(([k]) => [k, `ghp_${k.toLowerCase()}${randomBytes(14).toString("hex")}`]));
const label = (k) => `${TOK[k].slice(0, 6)}…(${R[k]})`;
async function pr(repo, n, head, contexts, extra = {}) {
	await gh("/_sim/pr", { repo, n, head, ...extra });
	if (contexts) await gh("/_sim/checks", { repo, n, contexts });
}
const PRJ = {};
const AG = { a1: `${P}a1`, a2: `${P}a2`, b1: `${P}b1`, c1: `${P}c1`, d1: `${P}d1` };
const CONV = {};
const SID = {};
const AID = {};
const setMode = (pid, automation) => api("PATCH", `/api/acp/projects/${pid}/automation`, { automation });
const projRow = (pid) => q("SELECT * FROM projects WHERE project_id = ?", pid)[0];
const deliveredText = (w) => q("SELECT body FROM agent_messages WHERE id = ?", w?.delivered_message_id)[0]?.body ?? "";
/** Declares in agent `a` (key: its project's topic unless opts says otherwise); the wait row. */
async function armedPr(a, k, n, opts = {}) {
	const head = sha();
	await pr(R[k], n, head, pendingChecks());
	const d = await declare(AG[a], `pr ${n} checks`, { conv: CONV[a], ...opts });
	if (d.code !== 0 || !d.wait) throw new Error(`declare ${a} pr ${n}: ${short(d.text)}`);
	await until(async () => waitRow(d.wait.id).head_sha === head || waitRow(d.wait.id).state !== "open", 20_000);
	return { a, k, n, head, wait: d.wait };
}
const fireGreen = (x) => pr(R[x.k], x.n, x.head, greenChecks());
const fireRed = (x) => pr(R[x.k], x.n, x.head, redChecks());
/** Every request of the simulator log since `seq`: repo it asked about and the token it carried. */
async function requestsSince(seq) {
	return (await ghLog(seq)).map((l) => ({
		...l,
		repo: l.path === "/graphql" ? `${l.vars?.owner}/${l.vars?.name}` : (/^\/repos\/([^/]+\/[^/]+)/.exec(l.path)?.[1] ?? null),
	}));
}
const crossed = (reqs) => reqs.filter((l) => l.repo && l.token && !l.token.endsWith(`(${l.repo})`));

// ── Setup ─────────────────────────────────────────────────────────────────
async function setup() {
	SCEN = "setup";
	await gh("/_sim/reset");
	for (const k of Object.keys(R)) await gh("/_sim/repo", { repo: R[k], tokens: [TOK[k]], required: { main: REQUIRED } });
	const mode = { A: "active", B: "active", C: "observe", D: "off" };
	for (const k of Object.keys(R)) {
		const pid = (await api("POST", "/api/projects", { name: `MP ${k} ${P}`, clientRequestId: randomUUID() })).body.projectId;
		const s = await api("POST", `/api/acp/projects/${pid}/secrets`, { name: "ST_GITHUB_TOKEN", value: TOK[k] });
		if (s.status !== 201) throw new Error(`secret ${k}: ${ev(s)}`);
		const m = await api("PATCH", `/api/acp/projects/${pid}/automation`, { repo: R[k], automation: mode[k] });
		if (m.status !== 200) throw new Error(`automation ${k}: ${ev(m)}`);
		PRJ[k] = pid;
	}
	const of = { a1: "A", a2: "A", b1: "B", c1: "C", d1: "D" };
	await Promise.all(Object.keys(AG).map((a) => newAgent(AG[a], PRJ[of[a]], a === "a1" ? 2 : 1, a === "a1")));
	for (const a of Object.keys(AG)) {
		SID[a] = SID[AG[a]];
		AID[a] = AID[AG[a]];
		const g = await gitRepo(SID[a]);
		if (g.code !== 0) throw new Error(`git ${a}: ${g.out}`);
		CONV[a] = await newConv(`espera ${a}`, PRJ[of[a]]);
	}
	check("lab ready: 4 projects (active, active, observe, off), same repo name under 4 owners, a token each", true, { PRJ, P });
}
const S = {};

// ══ A · Isolation between projects ═════════════════════════════════════════

// A1 — the same PR number in two projects: each result goes to its own project, with its own token.
S.A1 = async () => {
	const seq = await ghSeq();
	const xa = await armedPr("a1", "A", 10);
	const xb = await armedPr("b1", "B", 10);
	await fireGreen(xa);
	await fireRed(xb);
	const [wa, wb] = [await waitSettled(xa.wait.id), await waitSettled(xb.wait.id)];
	check("PR #10 of A → success, delivered to @a1 in A", wa?.outcome === "success" && wa.delivery === "delivered" && row(wa.delivered_message_id)?.to_id === AG.a1 && row(wa.delivered_message_id)?.project_id === PRJ.A, { o: wa?.outcome, d: wa?.delivery });
	check("PR #10 of B → failure, delivered to @b1 in B", wb?.outcome === "failure" && wb.delivery === "delivered" && row(wb.delivered_message_id)?.to_id === AG.b1 && row(wb.delivered_message_id)?.project_id === PRJ.B, { o: wb?.outcome, d: wb?.delivery });
	check("each delivery names its own repo and never the other", deliveredText(wa).includes(R.A) && !deliveredText(wa).includes(R.B) && deliveredText(wb).includes(R.B) && !deliveredText(wb).includes(R.A), [short(deliveredText(wa), 160), short(deliveredText(wb), 160)]);
	const reqs = await requestsSince(seq);
	const x = crossed(reqs);
	check("simulator log: every request for a repo carried that repo's token (none crossed)", reqs.length > 0 && x.length === 0, { requests: reqs.length, crossed: x.slice(0, 3) });
	const perRepo = {};
	for (const l of reqs) perRepo[l.repo] = (perRepo[l.repo] ?? 0) + 1;
	note("requests per repo meanwhile", perRepo);
	check("no request at all for the observe/off projects' repos besides their own waits (none open)", !perRepo[R.C] && !perRepo[R.D], perRepo);
};

// A2 — the same run id in two repos, byte-identical answers (same ETag): no cache crosses.
S.A2 = async () => {
	const head = sha();
	const body = { status: "in_progress", conclusion: null, head_sha: head, name: "CI", html_url: null };
	await gh("/_sim/run", { repo: R.A, id: 77, ...body });
	await gh("/_sim/run", { repo: R.B, id: 77, ...body });
	const da = await declare(AG.a1, "run 77", { conv: CONV.a1 });
	const db = await declare(AG.b1, "run 77", { conv: CONV.b1 });
	check("both declared", da.code === 0 && db.code === 0 && !!da.wait && !!db.wait, [short(da.text, 100), short(db.text, 100)]);
	// two rounds with identical bodies: both answered from their own ETag (304)
	const s0 = await ghSeq();
	await sleep(2500);
	const r0 = (await requestsSince(s0)).filter((l) => /actions\/runs\/77/.test(l.path));
	note("run 77 reads with identical bodies (per repo: 200/304)", r0.map((l) => `${l.repo.split("/")[0]}:${l.status}:${l.inm}`).join(" "));
	await gh("/_sim/run", { repo: R.A, id: 77, status: "completed", conclusion: "success" });
	const wa = await waitSettled(da.wait.id);
	await sleep(3000);
	check("run 77 of A completed → A's wait met", wa?.outcome === "success" && wa.delivery === "delivered", wa?.outcome);
	check("run 77 of B still running → B's wait still open (no answer of A served for B)", waitRow(db.wait.id).state === "open", waitRow(db.wait.id).state);
	await gh("/_sim/run", { repo: R.B, id: 77, status: "completed", conclusion: "failure" });
	const wb = await waitSettled(db.wait.id);
	check("then B's own result: failure, delivered to @b1", wb?.outcome === "failure" && row(wb.delivered_message_id)?.to_id === AG.b1, wb?.outcome);
	check("no crossed token on the run reads", crossed(await requestsSince(s0)).length === 0);
};

// A3 — B's token expires (401 on everything of B): B unreadable, A keeps reading, no fallback.
S.A3 = async () => {
	const xb = await armedPr("b1", "B", 20);
	const tA3 = new Date().toISOString();
	await gh("/_sim/fault", { match: ".", mode: "401", times: -1, repo: R.B });
	const s0 = await ghSeq();
	const xa = await armedPr("a1", "A", 20);
	await fireGreen(xa);
	const wa = await waitSettled(xa.wait.id);
	const pb = await until(async () => (projRow(PRJ.B).read_state === "unreadable" ? projRow(PRJ.B) : null), 15_000);
	check("B: read_state unreadable (rejected)", pb?.read_state === "unreadable", { state: projRow(PRJ.B).read_state, reason: projRow(PRJ.B).read_reason });
	check("A: still reads, its wait met and delivered while B is rejected", wa?.delivery === "delivered" && projRow(PRJ.A).read_state === "ok", { a: wa?.delivery, readA: projRow(PRJ.A).read_state });
	const reqs = await requestsSince(s0);
	check("B was asked only with B's token (no other token tried for B: no fallback)", reqs.filter((l) => l.repo === R.B).every((l) => l.token === label("B")) && crossed(reqs).length === 0, reqs.filter((l) => l.repo === R.B).map((l) => `${l.token}:${l.status}`).slice(0, 5));
	check("B's open wait stays open (not failed, not delivered)", waitRow(xb.wait.id).state === "open" && deliveries(xb.wait.id).length === 0, waitRow(xb.wait.id).state);
	note("what B's agent is told meanwhile (wait row)", { read_error: waitRow(xb.wait.id).read_error, checked_at: waitRow(xb.wait.id).checked_at });
	const msgsB = q("SELECT COUNT(*) n FROM agent_messages WHERE to_id = ? AND from_id = 'system' AND created_at > ?", AG.b1, tA3)[0].n;
	check("nobody is woken repeatedly about B's persistent problem", msgsB === 0, msgsB);
	await gh("/_sim/faults/clear");
	await fireGreen(xb);
	const wb = await waitSettled(xb.wait.id, 30_000);
	check("token valid again → B reads again and delivers its result once", wb?.delivery === "delivered" && deliveries(xb.wait.id).length === 1 && projRow(PRJ.B).read_state === "ok", { d: wb?.delivery, read: projRow(PRJ.B).read_state });
};

// A4 — B's token out of quota (per token, like GitHub): B pauses, A unaffected.
S.A4 = async () => {
	const xb = await armedPr("b1", "B", 30);
	await gh("/_sim/quota", { token: TOK.B, remaining: 0, resetInS: 20 });
	const xa = await armedPr("a1", "A", 30);
	await fireGreen(xa);
	await fireGreen(xb);
	const wa = await waitSettled(xa.wait.id);
	await sleep(2500);
	check("A delivers while B's token has no quota", wa?.delivery === "delivered", wa?.delivery);
	check("B pauses (retrying, quota), its wait still open", projRow(PRJ.B).read_state === "retrying" && projRow(PRJ.B).read_reason === "quota" && waitRow(xb.wait.id).state === "open", { state: projRow(PRJ.B).read_state, reason: projRow(PRJ.B).read_reason, w: waitRow(xb.wait.id).state });
	const wb = await waitSettled(xb.wait.id, 45_000);
	check("after B's reset: B reads and delivers once", wb?.delivery === "delivered" && deliveries(xb.wait.id).length === 1, { d: wb?.delivery, at: wb?.closed_at });
};

// A5 — fine-grained PAT on B: check runs hidden per node (200 + FORBIDDEN): checks-unreadable on B only.
S.A5 = async () => {
	await gh("/_sim/repo", { repo: R.B, tokens: [TOK.B], required: { main: REQUIRED }, forbidCheckRuns: true });
	const xb = await armedPr("b1", "B", 40);
	const xa = await armedPr("a1", "A", 40);
	await fireGreen(xa);
	await fireGreen(xb);
	const wa = await waitSettled(xa.wait.id);
	await sleep(3000);
	const wb = waitRow(xb.wait.id);
	check("A (classic token) PR #40 green → met", wa?.outcome === "success", wa?.outcome);
	check("B PR #40 with hidden check runs → open, read_error checks-unreadable, never «success»", wb.state === "open" && wb.read_error === "checks-unreadable", { state: wb.state, err: wb.read_error });
	check("B's project stays readable (it is a wait-level fact, not a broken token)", projRow(PRJ.B).read_state === "ok", projRow(PRJ.B).read_state);
	// a merged-wait on B is still readable with that token
	await gh("/_sim/pr", { repo: R.B, n: 41, head: sha() });
	const dm = await declare(AG.b1, "pr 41 merged", { conv: CONV.b1 });
	await gh("/_sim/pr", { repo: R.B, n: 41, state: "MERGED", merged: true, mergeCommit: sha() });
	const wm = await waitSettled(dm.wait.id);
	check("B: `pr N merged` works with the same token (checks are not needed)", wm?.outcome === "success" && wm.delivery === "delivered", wm?.outcome);
	note("what B's agent sees for the unreadable checks wait (st wait list)", short((await st(AG.b1, "wait list", { conv: CONV.b1 })).text, 400));
	await api("POST", `/api/acp/waits/${xb.wait.id}/cancel`);
	await gh("/_sim/repo", { repo: R.B, tokens: [TOK.B], required: { main: REQUIRED }, forbidCheckRuns: false });
};

// A6 — what each side sees: st wait list per agent, Pendientes per project, agents' environment.
S.A6 = async () => {
	const la = (await st(AG.a1, "wait list", { conv: CONV.a1 })).text;
	const lb = (await st(AG.b1, "wait list", { conv: CONV.b1 })).text;
	check("st wait list of @a1 mentions only A's repo, of @b1 only B's", !la.includes(R.B) && !lb.includes(R.A), [short(la, 200), short(lb, 200)]);
	// a held result in B (task without an agent assignee): only in B's Pendientes items
	const t = await task({ projectId: PRJ.B, title: `sin responsable ${P}` });
	const n = 50;
	await pr(R.B, n, sha(), pendingChecks());
	const d = await declare(AG.b1, `pr ${n} checks`, { conv: CONV.b1, task: t.id });
	note("declare on a task with no assignee", { code: d.code, wait: d.wait?.agent });
	const inbox = (await api("GET", "/api/acp/inbox")).body;
	const held = (inbox?.waits ?? inbox?.held ?? []).map?.((x) => x.projectId ?? x.project_id) ?? [];
	note("Pendientes: projects of held results", held);
	// the token is in no agent process
	const leak = procs().filter((p) => {
		try {
			return Object.values(TOK).some((tk) => readFileSync(`/proc/${p.pid}/environ`, "latin1").includes(tk));
		} catch {
			return false;
		}
	});
	check("no agent process (runner, adapter, anything it started) has any project's GitHub token", leak.length === 0, leak.map((p) => `${p.agent}:${p.kind}`));
	if (d.wait) await api("POST", `/api/acp/waits/${d.wait.id}/cancel`);
};

// ══ B · Active mode end to end: detected → met → persisted → delivered → woken → continued ══
S.B1 = async () => {
	const x = await armedPr("a2", "A", 60);
	const tFire = Date.now();
	const s0 = await ghSeq();
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	const m = w && (await msgDone(w.delivered_message_id));
	const firstSeen = (await requestsSince(s0)).find((l) => l.repo === R.A && l.path === "/graphql" && l.vars?.n === 60);
	const ev0 = q("SELECT * FROM external_wait_events WHERE wait_id = ? ORDER BY id", x.wait.id);
	const stages = {
		detected: firstSeen ? firstSeen.t - tFire : null,
		metPersisted: ms(w?.closed_at) - tFire,
		delivered: ms(row(w?.delivered_message_id)?.created_at) - tFire,
		woken: ms(m?.started_at) - tFire,
		continued: ms(m?.finished_at) - tFire,
	};
	note("stages after the event (ms; poll 1 s in this lab)", stages);
	check("every stage happened, in order", Object.values(stages).every((v) => Number.isFinite(v)) && stages.detected <= stages.metPersisted && stages.metPersisted <= stages.delivered && stages.delivered <= stages.woken && stages.woken <= stages.continued, stages);
	check("events recorded for the wait (append-only)", ev0.length >= 1, ev0.map((e) => e.kind));
	check("the agent continued: its turn ended done with an answer", m?.state === "done" && !!m.result_text, short(m?.result_text, 150));
	check("exactly one delivery and one turn", deliveries(x.wait.id).length === 1 && m.attempts === 1);
};
// B2 — a wait cancelled by its agent, then the event: nothing.
S.B2 = async () => {
	const x = await armedPr("a2", "A", 61);
	const c = await st(AG.a2, `wait cancel ${x.wait.id}`, { conv: CONV.a2 });
	await fireGreen(x);
	await sleep(4000);
	check("cancelled wait: the event delivers nothing", c.code === 0 && waitRow(x.wait.id).state === "cancelled" && deliveries(x.wait.id).length === 0, { code: c.code, state: waitRow(x.wait.id).state });
};

// ══ C · Mode transitions (the mode when the wait CLOSES decides) ════════════

// C1 — declared in observe, met after switching to active → delivered once, in its topic.
S.C1 = async () => {
	const x = await armedPr("c1", "C", 70);
	check("declared in observe: wait open", waitRow(x.wait.id).state === "open");
	await setMode(PRJ.C, "active");
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	const m = w?.delivered_message_id && row(w.delivered_message_id);
	check("met while active → delivered once, in the topic where it was declared", w?.delivery === "delivered" && deliveries(x.wait.id).length === 1 && m?.conversation_id === CONV.c1, { d: w?.delivery, conv: m?.conversation_id === CONV.c1 });
	await setMode(PRJ.C, "observe");
};
// C2 — met in observe → suppressed; then active: never delivered (no avalanche).
S.C2 = async () => {
	const xs = [];
	for (const n of [71, 72, 73]) xs.push(await armedPr("c1", "C", n));
	for (const x of xs) await fireGreen(x);
	const ws = [];
	for (const x of xs) ws.push(await waitSettled(x.wait.id));
	check("met in observe → closed, delivery suppressed (would-have note)", ws.every((w) => w?.state === "met" && w.delivery === "suppressed"), ws.map((w) => `${w?.state}/${w?.delivery}: ${short(w?.delivery_note, 60)}`));
	await setMode(PRJ.C, "active");
	await sleep(5000);
	const n = xs.reduce((s, x) => s + deliveries(x.wait.id).length, 0);
	check("switching to active delivers none of them (no avalanche)", n === 0, n);
	await setMode(PRJ.C, "observe");
};
// C3 — a delivery already queued (agent busy) when the project goes off: what happens to it; manual traffic unaffected.
S.C3 = async () => {
	const x = await armedPr("a2", "A", 74);
	const M = await busy(AG.a2, 8, { conv: CONV.a2 });
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	const D = row(w.delivered_message_id);
	check("delivered and queued behind the running turn", D?.state === "pending", D?.state);
	const off = await setMode(PRJ.A, "off");
	const Dd = await msgDone(D.id);
	note("the queued automatic message after turning the project off", { off: off.status, state: Dd.state, cancelled: Dd.cancelled_at });
	// manual communication with automation off
	const man = await msgDone((await send(AG.a2, "hola manual", { conv: CONV.a2 })).id);
	const consult = await msgDone((await send(AG.a2, `consultá a @${AG.a1}: hola`, { conv: CONV.a2 })).id);
	check("with automation off, person → agent and agent → agent still work", man.state === "done" && consult.state === "done", [man.state, consult.state]);
	// a wait declared while off: allowed? read? delivered?
	const xo = await armedPr("a2", "A", 75).catch((e) => ({ err: String(e) }));
	note("declaring with the project off", xo.err ? xo.err : { state: waitRow(xo.wait.id).state });
	await setMode(PRJ.A, "active");
	await msgDone(M.id);
	if (xo.wait) {
		await fireGreen(xo);
		const wo = await waitSettled(xo.wait.id, 15_000);
		note("…its event after turning active again", { state: wo?.state, delivery: wo?.delivery });
	}
};
// C4 — the mode changes while a delivery is RUNNING: the turn is not cut.
S.C4 = async () => {
	const x = await armedPr("a2", "A", 76);
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	// make the delivery last: the test agent answers a system message instantly, so queue a long one right behind
	await setMode(PRJ.A, "observe");
	const D = await msgDone(w.delivered_message_id);
	check("delivery made just before the switch: runs to done", D.state === "done", D.state);
	await setMode(PRJ.A, "active");
};
// C5 — met while active and the project turned off in the instant before the send (race).
S.C5 = async () => {
	let hit = 0;
	const out = [];
	for (let i = 0; i < 6; i++) {
		const x = await armedPr("a2", "A", 80 + i);
		const before = readFileSync(`${LAB}/be.log`, "utf8").length;
		await fireGreen(x);
		await until(async () => readFileSync(`${LAB}/be.log`, "utf8").slice(before).includes(`[waits] #${x.wait.id} `), 15_000, 5);
		await setMode(PRJ.A, "off");
		const w = await waitSettled(x.wait.id, 15_000);
		out.push(`${w?.delivery}`);
		if (w?.delivery !== "delivered") hit++;
		check(`round ${i}: never a delivery AND a suppression; at most one message`, deliveries(x.wait.id).length <= 1 && (w?.delivery === "delivered") === (deliveries(x.wait.id).length === 1), { d: w?.delivery, n: deliveries(x.wait.id).length, note: w?.delivery_note });
		await setMode(PRJ.A, "active");
	}
	note("off in the instant after the close: outcomes", { out, raceWon: hit });
};

// ══ D · Board ══════════════════════════════════════════════════════════════

// D1 — the task is moved to another parent (another goal) while it waits: delivery, budget.
S.D1 = async () => {
	const g1 = await task({ projectId: PRJ.A, title: `G1 ${P}`, type: "epic" });
	const g2 = await task({ projectId: PRJ.A, title: `G2 ${P}`, type: "epic" });
	const t = await task({ parentId: g1.id, title: "espera CI", assignee: AG.a2 });
	const x = await armedPr("a2", "A", 90, { task: t.id });
	const mv = await api("POST", `/api/acp/tasks/${t.id}/parent`, { version: taskRow(t.id).version, parentId: g2.id });
	check("task moved to G2 while waiting", mv.status === 200 && taskRow(t.id).root_id === g2.id, ev(mv));
	const b1 = [taskRow(g1.id).budget_used, taskRow(g2.id).budget_used, taskRow(t.id).requests_used];
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	const m = await msgDone(w.delivered_message_id);
	const b2 = [taskRow(g1.id).budget_used, taskRow(g2.id).budget_used, taskRow(t.id).requests_used];
	check("delivered with the task, to its assignee", m.task_id === t.id && m.to_id === AG.a2, { task: m.task_id, to: m.to_id });
	note("budgets [G1 used, G2 used, task used] before/after the delivery", { before: b1, after: b2, waitRoot: waitRow(x.wait.id).root_id });
	check("the delivery is charged to the task's CURRENT goal (G2), not the old one", b2[0] === b1[0] && b2[1] === b1[1] + 1, { before: b1, after: b2 });
};
// D2 — the assignee changes while the wait is open: who is woken?
S.D2 = async () => {
	const t = await task({ projectId: PRJ.A, title: `D2 ${P}`, assignee: AG.a2 });
	const x = await armedPr("a2", "A", 91, { task: t.id });
	const r = await patchTask(t.id, { assignee: AG.a1 });
	check("assignee changed to @a1 while waiting", r.status === 200 && taskRow(t.id).assignee === AG.a1, ev(r));
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	const m = w?.delivered_message_id && row(w.delivered_message_id);
	note("delivered to", { to: m?.to_id, declaredBy: AG.a2, nowAssignee: AG.a1, waitAgent: waitRow(x.wait.id).agent, delivery: w?.delivery, note: w?.delivery_note });
};
// D3 — archived: a delivery still pending when its goal is done and archived.
S.D3 = async () => {
	const g = await task({ projectId: PRJ.A, title: `D3 ${P}`, type: "epic" });
	const t = await task({ parentId: g.id, title: "hija", assignee: AG.a2 });
	const x = await armedPr("a2", "A", 92, { task: t.id });
	const M = await busy(AG.a2, 6, { conv: CONV.a2 });
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	const D = row(w.delivered_message_id);
	await patchTask(t.id, { status: "done" });
	await patchTask(g.id, { status: "done" });
	const ar = await api("POST", `/api/acp/tasks/${g.id}/archive`, { version: taskRow(g.id).version, archived: true });
	const Dd = await msgDone(D.id);
	await msgDone(M.id);
	note("delivery pending when its goal was closed and archived", { archive: ar.status, delivery: Dd.state, archivedAt: taskRow(g.id).archived_at });
};
// D4 — metrics: the woken turn counts for its agent (one finished message more, its wait in the queue).
S.D4 = async () => {
	const before = (await api("GET", `/api/acp/metrics?window=24h&project=${PRJ.A}`)).body;
	const x = await armedPr("a2", "A", 93);
	await fireGreen(x);
	const w = await waitSettled(x.wait.id);
	await msgDone(w.delivered_message_id);
	const after = (await api("GET", `/api/acp/metrics?window=24h&project=${PRJ.A}`)).body;
	const pick = (b) => (b?.agents ?? []).find((a) => a.name === AG.a2 || a.agent === AG.a2);
	note("metrics of @a2 before/after one delivery", { before: short(pick(before), 200), after: short(pick(after), 200) });
};

// ══ R · CI runs ════════════════════════════════════════════════════════════
S.R1 = async () => {
	const t = await task({ projectId: PRJ.A, title: `R ${P}`, assignee: AG.a2 });
	const mk = async (id, fields) => gh("/_sim/run", { repo: R.A, id, head_sha: sha(), status: "in_progress", conclusion: null, ...fields });
	// failed → actionable delivery to the assignee
	await mk(101);
	const d1 = await declare(AG.a2, "run 101", { conv: CONV.a2, task: t.id });
	await gh("/_sim/run", { repo: R.A, id: 101, status: "completed", conclusion: "failure" });
	const w1 = await waitSettled(d1.wait.id);
	check("run failed → failure, delivered to the task's assignee with the outcome", w1?.outcome === "failure" && row(w1.delivered_message_id)?.to_id === AG.a2 && /fall/i.test(deliveredText(w1)), short(deliveredText(w1), 200));
	// cancelled
	await mk(102);
	const d2 = await declare(AG.a2, "run 102", { conv: CONV.a2, task: t.id });
	await gh("/_sim/run", { repo: R.A, id: 102, status: "completed", conclusion: "cancelled" });
	const w2 = await waitSettled(d2.wait.id);
	note("run cancelled", { outcome: w2?.outcome, delivery: w2?.delivery, text: short(deliveredText(w2), 160) });
	// re-run: attempt 1 fails (delivered), attempt 2 starts and passes
	await gh("/_sim/run", { repo: R.A, id: 101, status: "in_progress", conclusion: null, run_attempt: 2 });
	await sleep(2500);
	await gh("/_sim/run", { repo: R.A, id: 101, status: "completed", conclusion: "success", run_attempt: 2 });
	await sleep(3000);
	check("re-run of 101: the wait closed with attempt 1 and nothing more is delivered", deliveries(d1.wait.id).length === 1 && waitRow(d1.wait.id).outcome === "failure", deliveries(d1.wait.id).length);
	// re-run while the wait is OPEN: attempt 1 in progress → re-run → attempt 2 result
	await mk(103);
	const d3 = await declare(AG.a2, "run 103", { conv: CONV.a2, task: t.id });
	await gh("/_sim/run", { repo: R.A, id: 103, status: "queued", run_attempt: 2 });
	await sleep(2500);
	await gh("/_sim/run", { repo: R.A, id: 103, status: "completed", conclusion: "success", run_attempt: 2 });
	const w3 = await waitSettled(d3.wait.id);
	note("open wait, run re-run before it ended: closes with", { outcome: w3?.outcome, json: short(w3?.outcome_json, 160) });
	// already happened before the declaration
	await mk(104, { status: "completed", conclusion: "success" });
	const d4 = await declare(AG.a2, "run 104", { conv: CONV.a2, task: t.id });
	const w4 = await waitSettled(d4.wait.id);
	check("declared on a run that already finished → met on the first read, delivered once", w4?.outcome === "success" && deliveries(d4.wait.id).length === 1, { o: w4?.outcome, closed: w4?.closed_at, created: d4.wait.created_at });
	// several waits on the same event (two agents, same PR)
	const head = sha();
	await pr(R.A, 105, head, pendingChecks());
	const e1 = await declare(AG.a1, "pr 105 checks", { conv: CONV.a1 });
	const e2 = await declare(AG.a2, "pr 105 checks", { conv: CONV.a2 });
	const s0 = await ghSeq();
	await sleep(3000);
	const perRound = (await requestsSince(s0)).filter((l) => l.path === "/graphql" && l.vars?.n === 105).length;
	await pr(R.A, 105, head, greenChecks());
	const [v1, v2] = [await waitSettled(e1.wait.id), await waitSettled(e2.wait.id)];
	check("two agents waiting on the same PR: each delivered once, to itself", deliveries(e1.wait.id).length === 1 && deliveries(e2.wait.id).length === 1 && row(v1.delivered_message_id).to_id === AG.a1 && row(v2.delivered_message_id).to_id === AG.a2);
	note("GraphQL reads of that one PR in ~3 s (poll 1 s): one per wait per round, not shared", perRound);
};

// ══ K · Keys: each result back to ITS work (task, branch, worktree), slots busy ══
S.K1 = async () => {
	const t1 = await task({ projectId: PRJ.A, title: `K1 ${P}`, assignee: AG.a1 });
	const t2 = await task({ projectId: PRJ.A, title: `K2 ${P}`, assignee: AG.a1 });
	const [w1, w2] = [await newWork(AG.a1, `${P}-k1`), await newWork(AG.a1, `${P}-k2`)];
	const x1 = await armedPr("a1", "A", 110, { work: w1, task: t1.id });
	const x2 = await armedPr("a1", "A", 111, { work: w2, task: t2.id });
	// both slots of a1 busy elsewhere
	const B1 = await busy(AG.a1, 8, { conv: CONV.a1 });
	const c2 = await newConv(`otro ${P}`, PRJ.A);
	const B2 = await busy(AG.a1, 8, { conv: c2 });
	await fireGreen(x1);
	await fireGreen(x2);
	const [v1, v2] = [await waitSettled(x1.wait.id), await waitSettled(x2.wait.id)];
	const [m1, m2] = [row(v1.delivered_message_id), row(v2.delivered_message_id)];
	check("both delivered while both slots run something else: queued", m1.state === "pending" && m2.state === "pending", [m1.state, m2.state]);
	const [d1, d2] = [await msgDone(m1.id), await msgDone(m2.id)];
	check("each result ran in ITS work with ITS task (cwd, ST_WORK)", d1.context === w1 && d1.task_id === t1.id && d1.result_text.includes(`trabajo ${w1}`) && d2.context === w2 && d2.task_id === t2.id && d2.result_text.includes(`trabajo ${w2}`), [short(d1.result_text, 120), short(d2.result_text, 120)]);
	const first = Math.min(ms(row(B1.id).finished_at), ms(row(B2.id).finished_at));
	check("they started as the slots freed (≤ 1.5 s)", Math.min(ms(d1.started_at), ms(d2.started_at)) - first <= 1500, [span(row(B1.id)), span(row(B2.id)), span(d1), span(d2)]);
	// the event arrives while its own work is running
	const x3 = await armedPr("a1", "A", 112, { work: w1, task: t1.id });
	const R3 = await busy(AG.a1, 6, { work: w1 });
	await fireGreen(x3);
	const v3 = await waitSettled(x3.wait.id);
	const d3 = await msgDone(v3.delivered_message_id);
	check("event while its own work runs: waits for it, same work, after it", d3.context === w1 && ms(d3.started_at) >= ms(row(R3.id).finished_at), [span(row(R3.id)), span(d3)]);
};

// ══ E · Latency and GitHub requests with the production interval (run with ACP_WAIT_POLL_MS=60000) ══
S.E = async () => {
	const round = (reqs) => {
		// rounds = bursts separated by > 10 s of silence
		const out = [];
		for (const l of reqs) {
			if (!out.length || l.t - out.at(-1).at(-1).t > 10_000) out.push([]);
			out.at(-1).push(l);
		}
		return out;
	};
	let n0 = 300;
	for (const N of [1, 5, 10]) {
		const xs = [];
		for (let i = 0; i < N; i++) {
			const [a, k] = i % 2 ? ["b1", "B"] : ["a2", "A"];
			xs.push(await armedPr(a, k, n0++).catch(async () => armedPr(a, k, n0++)));
		}
		// one full round boundary, then two rounds measured
		const s0 = await ghSeq();
		await sleep(125_000);
		const rs = round((await requestsSince(s0)).filter((l) => l.repo === R.A || l.repo === R.B)).filter((r) => r.length);
		const desc = rs.map((r) => {
			const by = (f) => r.filter(f).length;
			return { n: r.length, graphql: by((l) => l.path === "/graphql"), rest200: by((l) => l.path !== "/graphql" && l.status === 200), rest304: by((l) => l.status === 304), A: by((l) => l.repo === R.A), B: by((l) => l.repo === R.B), spanMs: r.at(-1).t - r[0].t };
		});
		note(`${N} open PR waits in 2 projects: GitHub requests per round`, desc);
		// latency: fire each at a random moment over the next 120 s
		const stamp = [];
		await Promise.all(
			xs.map(async (x, i) => {
				await sleep(Math.floor((i / xs.length) * 110_000 + Math.random() * 8_000));
				const t = Date.now();
				const s1 = await ghSeq();
				await fireGreen(x);
				const w = await waitSettled(x.wait.id, 150_000);
				const m = w?.delivered_message_id ? await msgDone(w.delivered_message_id, 60_000) : null;
				const seen = (await requestsSince(s1)).find((l) => l.path === "/graphql" && l.vars?.n === x.n && l.repo === R[x.k]);
				stamp.push({ pr: x.n, detect: seen ? seen.t - t : null, persisted: ms(w?.closed_at) - t, delivered: ms(m?.created_at) - t, woken: ms(m?.started_at) - t, continued: ms(m?.finished_at) - t });
			}),
		);
		const s = (k) => stamp.map((x) => x[k]).filter(Number.isFinite).sort((a, b) => a - b);
		const sum = (k) => ({ min: s(k)[0], p50: s(k)[Math.floor(s(k).length / 2)], max: s(k).at(-1) });
		note(`${N} waits: event → stage (ms)`, { detect: sum("detect"), persisted: sum("persisted"), delivered: sum("delivered"), woken: sum("woken"), continued: sum("continued") });
		check(`${N} waits: every one delivered and run, woken ≤ 62 s after the event`, stamp.length === N && stamp.every((x) => Number.isFinite(x.woken) && x.woken <= 62_000), stamp.map((x) => Math.round(x.woken / 1000)));
	}
};

// ── Consistency at the end: board ↔ waits ↔ works ↔ slots ──
S.Z = async () => {
	await sleep(4000);
	const ids = Object.values(AG);
	const running = q(`SELECT id, to_id FROM agent_messages WHERE state IN ('pending','running') AND to_id IN (${ids.map(() => "?").join(",")})`, ...ids);
	check("nothing left pending or running", running.length === 0, running);
	const bad = q("SELECT w.id, w.state, w.task_id, t.status FROM external_waits w JOIN tasks t ON t.id = w.task_id WHERE w.state = 'open' AND t.status = 'done'");
	check("no open wait on a done task", bad.length === 0, bad);
	const dup = q("SELECT wait_id, COUNT(*) n FROM agent_messages WHERE wait_id IS NOT NULL GROUP BY wait_id HAVING n > 1");
	check("no wait delivered twice", dup.length === 0, dup);
	const wk = q("SELECT w.id FROM external_waits w JOIN agent_works k ON k.id = w.context WHERE w.state = 'open' AND k.state != 'active'");
	check("no open wait in a work that is not active", wk.length === 0, wk);
};

async function main() {
	await setup();
	const order = ["A1", "A2", "A3", "A4", "A5", "A6", "B1", "B2", "C1", "C2", "C3", "C4", "C5", "D1", "D2", "D3", "D4", "R1", "K1", "Z", "E"];
	for (const k of order) {
		if (ONLY.length ? !ONLY.includes(k) : k === "E") continue;
		SCEN = k;
		const s = Date.now();
		try {
			await S[k]();
		} catch (err) {
			check("scenario ran to the end", false, err.stack ?? String(err));
		}
		console.log(`---- ${k} ${Math.round((Date.now() - s) / 1000)} s`);
	}
	console.log(`\n${results.filter((r) => r.ok === true).length} PASS / ${failures} FAIL / ${results.filter((r) => r.note).length} NOTE — prefix ${P}`);
	if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify({ prefix: P, at: new Date().toISOString(), results }, null, 1));
	process.exit(failures ? 1 : 0);
}
main().catch((e) => {
	console.error(e);
	process.exit(2);
});
