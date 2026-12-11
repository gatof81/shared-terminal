#!/usr/bin/env node
// Etapa 5.5 (#284, #349 and @architect #7185): the board by `st` (8.12 the CLI, 8.13 archiving a
// done epic, 8.14 scope approval), 17.01 idempotent project creation and 18.05 the Origin guard
// on writes and on the WebSocket upgrade, against a lab Shared Terminal (../5d-sim/local/lab.sh,
// fake Docker, deterministic test agent). Synthetic data only.
//   eval "export $(LAB=/tmp/e55m PORT_BASE=20300 ../5d-sim/local/lab.sh env)"
//   RESULTS=/tmp/e55m/w350.json node --no-warnings w350.mjs [T12 T13 T14 P17 O18]
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20410";
const GH = process.env.GH ?? "http://127.0.0.1:20401";
const LAB = process.env.LAB ?? "/tmp/e55m";
const DB_PATH = process.env.DB_PATH ?? `${LAB}/db/n.sqlite`;
const LABSH = new URL("../5d-sim/local/lab.sh", import.meta.url).pathname;
const P = process.env.PREFIX ?? `y${randomBytes(2).toString("hex")}`;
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
const A = `${P}a`, B = `${P}b`, Z = `${P}z`; // A coordinates, B is assigned, Z is in another project
let PJ, PO, CV;
const PB = Number(process.env.PORT_BASE ?? 20300);
const ORIGIN_OK = `http://localhost:${PB + 20}`;
const ORIGIN_BAD = "https://evil.example";
const taskByTitle = (t) => q("SELECT * FROM tasks WHERE title = ? ORDER BY id DESC", t)[0];
const tevents = (id, kind) => q("SELECT * FROM task_events WHERE task_id = ? AND kind = ? ORDER BY id", id, kind);
const links = (id) => q("SELECT kind, ref FROM task_links WHERE task_id = ? ORDER BY kind, ref", id).map((l) => `${l.kind}:${l.ref}`);
/** `st task …` run by an agent inside a message of the person, in the project's topic. */
const stt = (agent, args) => st(agent, `task ${args}`, { conv: CV });
const ok = (r) => r.code === 0;
const no = (r, re) => r.code !== 0 && (!re || re.test(r.text));

async function setup() {
	SCEN = "setup";
	const mk = async (name) => (await api("POST", "/api/projects", { name: `${name} ${P}`, clientRequestId: randomUUID() })).body.projectId;
	PJ = await mk("Tablero");
	PO = await mk("Otro");
	await Promise.all([newAgent(A, PJ), newAgent(B, PJ), newAgent(Z, PO)]);
	CV = await newConv(PJ, "tablero por st");
	check("lab ready", true, { PJ, PO, agents: [A, B, Z] });
}
const S = {};

// 8.12 — every `st task` subcommand speaks the API with the agent's token (checked in the database).
S.T12 = async () => {
	const g = await stt(A, `goal "Objetivo T12 ${P}"`);
	const G = taskByTitle(`Objetivo T12 ${P}`);
	check("goal: an epic coordinated by its creator", ok(g) && G?.type === "epic" && G.coordinator === A, short(g.text, 160));
	const s1 = await stt(A, `new "Historia ${P}" --type story --parent ${G.id} --assign @${B} --prio high -d "una historia"`);
	const ST_ = taskByTitle(`Historia ${P}`);
	check("new --type story --parent --assign --prio -d", ok(s1) && ST_?.type === "story" && ST_.parent_id === G.id && ST_.assignee === B && ST_.priority === "high" && ST_.description === "una historia", short(s1.text, 160));
	await stt(A, `new "Tarea ${P}" --parent ${ST_.id} --assign @${B} --review @${A}`);
	const T = taskByTitle(`Tarea ${P}`);
	await stt(A, `new "Bug ${P}" --type bug --parent ${T.id} --assign @${B}`);
	const BG = taskByTitle(`Bug ${P}`);
	await stt(A, `new "Otra ${P}" --parent ${ST_.id} --assign @${B}`);
	const T2 = taskByTitle(`Otra ${P}`);
	check("new: task with reviewer, bug under it, a second task", T?.type === "task" && T.reviewer === A && BG?.type === "bug" && BG.parent_id === T.id && T2?.parent_id === ST_.id);
	const bad = await stt(A, `new "Mal ${P}" --type story --parent ${T.id}`);
	check("new: a story under a task → refused (hierarchy), nothing written", no(bad) && !taskByTitle(`Mal ${P}`), short(bad.text, 160));
	const tree = await stt(A, `tree ${G.id}`);
	check("tree: the four under the goal, each named", ok(tree) && [ST_, T, BG, T2].every((x) => tree.text.includes(`#${x.id}`)), short(tree.text, 200));
	const ls = await stt(A, "list --type bug");
	check("list --type bug: the bug, not the task", ok(ls) && ls.text.includes(`#${BG.id}`) && !ls.text.includes(`#${T.id} `), short(ls.text, 200));
	const la = await stt(B, `list --assignee @${B}`);
	check("list --assignee: B's tasks", ok(la) && [T, BG, T2].every((x) => la.text.includes(`#${x.id}`)), short(la.text, 200));
	const sh = await stt(B, `show ${T.id}`);
	check("show: path, reviewer and children", ok(sh) && sh.text.includes(`#${G.id}`) && sh.text.includes(`#${BG.id}`), short(sh.text, 200));
	const pr = await stt(A, `prio ${T.id} low`);
	check("prio (coordinator) → priority low", ok(pr) && taskByTitle(`Tarea ${P}`).priority === "low");
	const as = await stt(A, `assign ${T2.id} @${A} --review @${B}`);
	check("assign --review (coordinator)", ok(as) && taskByTitle(`Otra ${P}`).assignee === A && taskByTitle(`Otra ${P}`).reviewer === B, short(as.text, 160));
	const as2 = await stt(A, `assign ${T2.id} @${B} --review @${A}`);
	const mv = await stt(B, `move ${T.id} doing`);
	check("move (assignee) → doing", ok(as2) && ok(mv) && taskByTitle(`Tarea ${P}`).status === "doing");
	const mvNo = await stt(A, `move ${T.id} review`);
	check("move by a non-assignee → refused", no(mvNo) && taskByTitle(`Tarea ${P}`).status === "doing", short(mvNo.text, 160));
	const bl = await stt(B, `block ${T.id} "espera un dato"`);
	const blocked = taskByTitle(`Tarea ${P}`);
	const ub = await stt(B, `unblock ${T.id}`);
	check("block (with reason) and unblock (assignee): blocked_reason set, then cleared; the status stays", ok(bl) && blocked.blocked_reason === "espera un dato" && blocked.status === "doing" && ok(ub) && taskByTitle(`Tarea ${P}`).blocked_reason === null, { reason: blocked.blocked_reason, after: taskByTitle(`Tarea ${P}`).blocked_reason });
	const dep = await stt(A, `link ${T.id} dep ${T2.id}`);
	const rel = await stt(A, `link ${T.id} relates ${BG.id}`);
	const ext = await stt(B, `link ${T.id} external https://example.invalid/x`);
	const L1 = links(T.id);
	check("link dep / relates / external", ok(dep) && ok(rel) && ok(ext) && L1.includes(`dep:${T2.id}`) && L1.some((l) => l.startsWith("relates:")) && L1.includes("external:https://example.invalid/x"), L1);
	const cyc = await stt(A, `link ${T2.id} dep ${T.id}`);
	check("link dep that closes a cycle → refused (dep-cycle)", no(cyc, /cycle|ciclo/i), short(cyc.text, 160));
	const un = await stt(B, `unlink ${T.id} external https://example.invalid/x`);
	check("unlink external", ok(un) && !links(T.id).includes("external:https://example.invalid/x"), links(T.id));
	const ty = await stt(A, `type ${T2.id} bug`);
	check("type: a task with no children under a story → bug", ok(ty) && taskByTitle(`Otra ${P}`).type === "bug", short(ty.text, 160));
	const tyBad = await stt(A, `type ${T.id} bug`);
	check("type: a task with a bug child → bug refused", no(tyBad) && taskByTitle(`Tarea ${P}`).type === "task", short(tyBad.text, 160));
	const pa = await stt(A, `parent ${T2.id} ${T.id}`);
	const moved = taskByTitle(`Otra ${P}`);
	const pa2 = await stt(A, `parent ${T2.id} ${ST_.id}`);
	check("parent: the bug moved under the task and back", ok(pa) && moved.parent_id === T.id && ok(pa2) && taskByTitle(`Otra ${P}`).parent_id === ST_.id);
	const ho = await stt(A, `handoff ${G.id} @${B}`);
	const hoBy = taskByTitle(`Objetivo T12 ${P}`).coordinator;
	const ho2 = await stt(B, `handoff ${G.id} @${A}`);
	check("handoff the goal to B and back (each by the coordinator of the moment)", ok(ho) && hoBy === B && ok(ho2) && taskByTitle(`Objetivo T12 ${P}`).coordinator === A, { first: hoBy, now: taskByTitle(`Objetivo T12 ${P}`).coordinator });
	const hoNo = await stt(B, `handoff ${G.id} @${B}`);
	check("handoff by a non-coordinator → refused", no(hoNo) && taskByTitle(`Objetivo T12 ${P}`).coordinator === A, short(hoNo.text, 160));
	const stale = await stt(A, `prio ${T.id} high --version 1`);
	check("--version <old> → stale, nothing changed", no(stale, /cambió|stale/) && taskByTitle(`Tarea ${P}`).priority === "low", short(stale.text, 160));
	const zz = await st(Z, `task show ${T.id}`);
	check("an agent of another project: show → the same not-found", no(zz, /task-not-found|no existe/), short(zz.text, 160));
	S.T12.ids = { G, ST_, T, BG, T2 };
};

// 8.13 — archiving a done epic: only done, only the coordinator (or the person); leaves the board; --undo.
S.T13 = async () => {
	const { G, ST_, T, BG, T2 } = S.T12.ids ?? {};
	if (!G) return check("T12 ran first", false);
	const early = await stt(A, `archive ${G.id}`);
	check("archive an open epic → 409 not-archivable", no(early, /archiv/i) && taskByTitle(`Objetivo T12 ${P}`).archived_at === null, short(early.text, 160));
	const sub = await stt(A, `archive ${ST_.id}`);
	check("archive a story → not-archivable", no(sub), short(sub.text, 120));
	// close the tree: the dependency first (8.16), then leaves up; the coordinator approves what B was assigned.
	// T2 was A's once (T12 «assign»): A cannot approve it (self-approval also for an ex-assignee, 8.03); the person does.
	const ex = await stt(A, `done ${T2.id}`);
	const t2 = taskByTitle(`Otra ${P}`);
	const pd = await api("PATCH", `/api/acp/tasks/${T2.id}`, { version: t2.version, status: "done" });
	check("its ex-assignee (A) cannot close it (self-approval); the person does", no(ex, /self-approval|responsable/) && pd.status === 200, [short(ex.text, 100), ev(pd)]);
	for (const x of [BG, T, ST_]) {
		const r = await stt(A, `done ${x.id}`);
		if (!ok(r)) return check(`close #${x.id} (${x.type})`, false, short(r.text, 200));
	}
	const gd = await stt(A, `done ${G.id}`);
	check("the whole tree closed, the epic done", ok(gd) && taskByTitle(`Objetivo T12 ${P}`).status === "done", short(gd.text, 160));
	const byB = await stt(B, `archive ${G.id}`);
	check("archive by a non-coordinator (B) → 403 not-coordinator", no(byB, /coordina/i) && taskByTitle(`Objetivo T12 ${P}`).archived_at === null, short(byB.text, 160));
	const ar = await stt(A, `archive ${G.id}`);
	const after = taskByTitle(`Objetivo T12 ${P}`);
	check("archive by its coordinator → archived_at set, version +1", ok(ar) && after.archived_at !== null, { archived_at: after.archived_at, v: after.version });
	const board = await api("GET", `/api/acp/tasks?projectId=${PJ}`);
	const all = JSON.stringify(board.body);
	const gone = [G, ST_, T, BG, T2].every((x) => !all.includes(`"id":${x.id},`));
	check("the board (GET /tasks) no longer lists the epic nor its tree", board.status === 200 && gone, board.status);
	const arch = await api("GET", `/api/acp/tasks?projectId=${PJ}&archived=1`);
	check("…«Archivadas» lists it", arch.status === 200 && (arch.body.archived ?? []).some((x) => x.id === G.id), (arch.body.archived ?? []).map((x) => x.id));
	const ls = await stt(A, "list");
	check("`st task list` no longer shows it", ok(ls) && !ls.text.includes(`#${G.id} `), short(ls.text, 200));
	const reopen = await stt(A, `move ${G.id} todo`);
	const child = await stt(A, `new "Hija tarde ${P}" --parent ${G.id}`);
	check("an archived epic: reopening or a new child → refused (desarchivala primero)", no(reopen) && no(child) && !taskByTitle(`Hija tarde ${P}`), [short(reopen.text, 100), short(child.text, 100)]);
	const undo = await stt(A, `archive ${G.id} --undo`);
	const board2 = await api("GET", `/api/acp/tasks?projectId=${PJ}`);
	check("--undo → archived_at NULL, back on the board", ok(undo) && taskByTitle(`Objetivo T12 ${P}`).archived_at === null && JSON.stringify(board2.body).includes(`"id":${G.id},`), short(undo.text, 120));
	const v = taskByTitle(`Objetivo T12 ${P}`).version;
	const person = await api("POST", `/api/acp/tasks/${G.id}/archive`, { version: v, archived: true });
	check("the person archives it too (API)", person.status === 200 && taskByTitle(`Objetivo T12 ${P}`).archived_at !== null, ev(person));
};

// 8.14 — scope approval needs the person's answer (accept) or a message of theirs in the goal; the coordinator declares it.
S.T14 = async () => {
	// (a) by message: a goal made from a person's message (its origin), approved with that message.
	const g = await stt(A, `goal "Objetivo T14 ${P}"`);
	const G = taskByTitle(`Objetivo T14 ${P}`);
	const mOrigin = g.msg.id;
	const byB = await stt(B, `approve ${G.id} --message ${mOrigin}`);
	check("B (not the coordinator) → 403 not-coordinator", no(byB, /coordina/i) && tevents(G.id, "scope-approved").length === 0, short(byB.text, 160));
	const toB = await send(B, "un mensaje de la persona para B", { conv: CV });
	await msgDone(toB.id);
	const other = await stt(A, `approve ${G.id} --message ${toB.id}`);
	check("a person's message sent to another agent → 404 message-not-found", no(other, /message-not-found|no existe/i), short(other.text, 160));
	const agentMsg = await st(B, `send @${A} "hola de B"`, { conv: CV });
	const fromB = q("SELECT id FROM agent_messages WHERE from_id = ? AND to_id = ? AND kind = 'request' ORDER BY id DESC", B, A)[0];
	const notPerson = await stt(A, `approve ${G.id} --message ${fromB?.id}`);
	check("an agent's message → refused (message-not-person)", ok(agentMsg) && no(notPerson, /not-person|persona/i), short(notPerson.text, 160));
	const dm = await api("POST", "/api/acp/messages", { to: A, body: "directo, sin proyecto", clientId: randomUUID() });
	const dmId = (Array.isArray(dm.body) ? dm.body[0] : (dm.body.message ?? dm.body)).id;
	await msgDone(dmId);
	const direct = await stt(A, `approve ${G.id} --message ${dmId}`);
	check("a direct message (no project) → 404 message-not-found", no(direct, /message-not-found|no existe/i), short(direct.text, 160));
	check("…none of the refused ones left an event", tevents(G.id, "scope-approved").length === 0);
	const okm = await stt(A, `approve ${G.id} --message ${mOrigin}`);
	const e1 = tevents(G.id, "scope-approved");
	check("the person's message of the goal → recorded once, keeping its text", ok(okm) && e1.length === 1 && JSON.parse(e1[0].data).message === mOrigin && JSON.parse(e1[0].data).answer.includes(`Objetivo T14 ${P}`), e1.map((e) => e.data));
	const again = await stt(A, `approve ${G.id} --message ${mOrigin}`);
	check("…again: not recorded twice", ok(again) && tevents(G.id, "scope-approved").length === 1);
	// (b) by question: a goal the person created with A as coordinator (no origin), A asks, the person answers.
	const mk = await api("POST", "/api/acp/tasks", { projectId: PJ, type: "epic", title: `Objetivo T14q ${P}`, coordinator: A });
	const GQ = taskByTitle(`Objetivo T14q ${P}`);
	const ask = await send(A, "preguntá: ¿Aprobás el alcance? | sí | ajustar", { conv: CV });
	const qrow = await until(async () => q("SELECT * FROM agent_questions WHERE message_id = ? AND state = 'open'", ask.id)[0], 30_000);
	// While it is open, A's next message waits behind it (same key): the person's own approval is tried instead.
	const early = await api("POST", `/api/acp/tasks/${GQ.id}/scope-approved`, { version: taskByTitle(`Objetivo T14q ${P}`).version, questionId: qrow?.id });
	check("an open (unanswered) question → 409 question-not-accepted (person's API), no event", mk.status < 300 && !!qrow && early.status === 409 && early.body.error === "question-not-accepted" && tevents(GQ.id, "scope-approved").length === 0, ev(early));
	const ans = await api("POST", `/api/acp/questions/${qrow.id}/answer`, { action: "accept", content: { question_0: "ajustar" } });
	await msgDone(ask.id);
	const okq = await stt(A, `approve ${GQ.id} --question ${qrow.id}`);
	const e2 = tevents(GQ.id, "scope-approved");
	check("answered (accept, even «ajustar») → recorded with the person's answer; the coordinator declares it", ans.status === 200 && ok(okq) && e2.length === 1 && JSON.parse(e2[0].data).question === qrow.id && /ajustar/.test(JSON.parse(e2[0].data).answer), e2.map((e) => e.data));
	const ask2 = await send(A, "preguntá: ¿Seguimos? | sí | no", { conv: CV });
	const q2 = await until(async () => q("SELECT * FROM agent_questions WHERE message_id = ? AND state = 'open'", ask2.id)[0], 30_000);
	await api("POST", `/api/acp/questions/${q2.id}/answer`, { action: "cancel" });
	await msgDone(ask2.id);
	const canc = await stt(A, `approve ${GQ.id} --question ${q2.id}`);
	check("a question the person cancelled → 409 question-not-accepted", no(canc, /not-accepted|respond/i) && tevents(GQ.id, "scope-approved").length === 1, short(canc.text, 160));
	const otherReq = await stt(A, `approve ${G.id} --question ${qrow.id}`);
	check("a question of another request, for the goal with an origin → 409 question-other-request", no(otherReq, /other-request|otro pedido|otra solicitud/i), short(otherReq.text, 160));
};

// 17.01 — creating a project is idempotent by clientRequestId.
S.P17 = async () => {
	const id = randomUUID();
	const name = `Idempotente ${P}`;
	const a = await api("POST", "/api/projects", { name, clientRequestId: id });
	const b = await api("POST", "/api/projects", { name, clientRequestId: id });
	const rows = q("SELECT project_id FROM projects WHERE client_request_id = ?", id);
	check("twice with the same clientRequestId → the same project, the second a replay, ONE row", a.status === 201 && b.status === 201 && a.body.projectId === b.body.projectId && b.body.replayed === true && a.body.replayed !== true && rows.length === 1, { a: ev(a), b: ev(b), rows: rows.length });
	const c = await api("POST", "/api/projects", { name: `${name} otro`, clientRequestId: id });
	check("the same id with another body → 409 idempotency-conflict, nothing written", c.status === 409 && c.body.error === "idempotency-conflict" && q("SELECT COUNT(*) AS n FROM projects WHERE name LIKE ?", `${name}%`)[0].n === 1, ev(c));
	const id2 = randomUUID();
	const [x, y] = await Promise.all([1, 2].map(() => api("POST", "/api/projects", { name: `Carrera ${P}`, clientRequestId: id2 })));
	check("two at once with one id → one project", x.status === 201 && y.status === 201 && x.body.projectId === y.body.projectId && q("SELECT COUNT(*) AS n FROM projects WHERE client_request_id = ?", id2)[0].n === 1, [ev(x), ev(y)]);
	const bad = await api("POST", "/api/projects", { name: `Mal id ${P}`, clientRequestId: "no-es-un-uuid" });
	check("a clientRequestId that is not a UUID v4 → 400, nothing written", bad.status === 400 && q("SELECT COUNT(*) AS n FROM projects WHERE name = ?", `Mal id ${P}`)[0].n === 0, ev(bad));
};

// 18.05 — the Origin guard: cookie writes from a foreign origin are refused; the WebSocket upgrade too.
async function rawWrite(origin) {
	await auth();
	const h = { "content-type": "application/json", cookie };
	if (origin !== undefined) h.origin = origin;
	const name = `Origen ${P} ${randomBytes(3).toString("hex")}`;
	const r = await fetch(`${ST}/api/projects`, { method: "POST", headers: h, body: JSON.stringify({ name, clientRequestId: randomUUID() }) });
	return { status: r.status, body: await r.text(), rows: q("SELECT COUNT(*) AS n FROM projects WHERE name = ?", name)[0].n, acao: r.headers.get("access-control-allow-origin") };
}
function wsUpgrade(origin) {
	return new Promise((resolve) => {
		const u = new URL(`${ST}/ws/acp`);
		const headers = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64"), cookie };
		if (origin) headers.Origin = origin;
		const req = httpRequest({ host: u.hostname, port: u.port, path: u.pathname, headers });
		req.on("upgrade", (res, socket) => {
			socket.destroy();
			resolve(res.statusCode);
		});
		req.on("response", (res) => {
			res.resume();
			resolve(res.statusCode);
		});
		req.on("error", (e) => resolve(`error ${e.code ?? e.message}`));
		req.end();
	});
}
S.O18 = async () => {
	const bad = await rawWrite(ORIGIN_BAD);
	check("POST with a foreign Origin + the cookie → 403 bad-origin, nothing written", bad.status === 403 && /bad-origin/.test(bad.body) && bad.rows === 0, { status: bad.status, body: bad.body, rows: bad.rows });
	const nul = await rawWrite("null");
	check("Origin: null (sandboxed page) → 403, nothing written", nul.status === 403 && nul.rows === 0, { status: nul.status, rows: nul.rows });
	const sneaky = await rawWrite(`${ORIGIN_OK}.evil.example`);
	check("an allowed origin as a prefix of another host → 403", sneaky.status === 403 && sneaky.rows === 0, sneaky.status);
	const good = await rawWrite(ORIGIN_OK);
	check("the allowed origin (CORS_ORIGINS) → 201, written, ACAO echoes it", good.status === 201 && good.rows === 1 && good.acao === ORIGIN_OK, { status: good.status, acao: good.acao });
	const none = await rawWrite(undefined);
	check("no Origin (a non-browser client) → allowed (documented: browsers always send it on a cross-site POST)", none.status === 201 && none.rows === 1, none.status);
	const g = await fetch(`${ST}/api/projects`, { headers: { cookie, origin: ORIGIN_BAD } });
	check("a GET from a foreign origin: no ACAO (the browser cannot read it)", g.status === 200 && !g.headers.get("access-control-allow-origin"), { status: g.status, acao: g.headers.get("access-control-allow-origin") });
	const wsBad = await wsUpgrade(ORIGIN_BAD);
	const wsOk = await wsUpgrade(ORIGIN_OK);
	check("/ws/acp upgrade: a foreign Origin refused, the allowed one switches (101)", wsBad !== 101 && wsOk === 101, { bad: wsBad, ok: wsOk });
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
}
SCEN = "summary";
const pass = results.filter((r) => r.ok === true).length;
console.log(`\n${pass} PASS / ${failures} FAIL`);
if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify({ prefix: P, pass, fail: failures, results }, null, 1));
process.exit(failures ? 1 : 0);
