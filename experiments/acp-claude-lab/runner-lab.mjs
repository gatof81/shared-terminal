#!/usr/bin/env node
// A2 lab (#871): the real runner (acp-runtime/runner.mjs) and backend driving the REAL
// claude-agent-acp of each version, in the local lab of lab-claude.sh. One agent per
// version (claude-haiku-5-5, 1 slot unless a scenario raises it) + one test agent
// (`ayu`, no model) to talk to. Evidence from other sources than the call that acted:
// the database (read only), the runner's logs, /proc.
//   eval "export $(LAB=… PORT_BASE=20500 ../5d-sim/local/lab.sh env)"
//   VERSIONS=0.108.0,0.119.0 node runner-lab.mjs [R1 R2 …]
// Scenarios: R1 basic+usage+model report · R2 conversation switch (context kept) ·
// R3 work (worktree, ST_WORK/ST_PORT_BASE, then back: its last check needs R2) · R4 st commands · R5 st keep holds the slot ·
// R6 [st-check] · R7 question to the person · R8 model/effort switch · R9 runner killed mid-turn ·
// R10 invalid settings · R11 403 from the API (needs fakeapi.mjs on FAKEAPI_PORT) · R12 two slots.
import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20510";
const LAB = process.env.LAB ?? "/tmp/st-tmp/acp-claude-lab/lab";
const DB_PATH = process.env.DB_PATH ?? `${LAB}/db/n.sqlite`;
const LAB_HOME = process.env.LAB_HOME ?? "/tmp/st-tmp/acp-claude-lab/home";
const OUT = process.env.OUT ?? "/tmp/st-tmp/acp-claude-lab/out";
const FAKEAPI_PORT = Number(process.env.FAKEAPI_PORT ?? 20520);
const VERSIONS = (process.env.VERSIONS ?? "0.108.0,0.119.0").split(",");
const ONLY = process.argv.slice(2);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const short = (s, n = 300) => String(typeof s === "string" ? s : (JSON.stringify(s) ?? "")).replace(/\s+/g, " ").slice(0, n);
const rnd = () => Math.random().toString(36).slice(2, 7).toUpperCase();
const t0 = Date.now();
let SCEN = "";
let failures = 0;
mkdirSync(OUT, { recursive: true });
function out(kind, v, name, ok, evidence) {
	const line = { kind, scen: SCEN, version: v, name, ok, evidence, s: Math.round((Date.now() - t0) / 1000) };
	appendFileSync(`${OUT}/runner-lab.ndjson`, `${JSON.stringify(line)}\n`);
	console.log(`${kind === "note" ? "NOTE" : ok ? "PASS" : "FAIL"} [${line.s}s] ${SCEN} ${v}: ${name}${evidence === undefined ? "" : ` — ${short(evidence, 500)}`}`);
}
const check = (v, name, ok, ev) => {
	if (!ok) failures++;
	out("check", v, name, !!ok, ev);
	return ok;
};
const note = (v, name, ev) => out("note", v, name, null, ev);

// ── API, database, processes ─────────────────────────────────────────────
let cookie = "";
async function auth() {
	if (cookie) return;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const path of ["/api/auth/register", "/api/auth/login"]) {
		const r = await fetch(ST + path, { method: "POST", headers: { "content-type": "application/json" }, body });
		const set = r.headers.get("set-cookie");
		if (set) return void (cookie = set.split(";")[0]);
	}
	throw new Error("no lab login");
}
async function api(method, path, body) {
	await auth();
	const res = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
const ev = (r) => `${r.status} ${short(r.body, 200)}`;
function q(sql, ...params) {
	const d = new DatabaseSync(DB_PATH, { readOnly: true });
	try {
		d.exec("PRAGMA busy_timeout = 5000");
		return d.prepare(sql).all(...params);
	} finally {
		d.close();
	}
}
async function until(fn, ms = 60_000, every = 500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const row = (id) => q("SELECT * FROM agent_messages WHERE id = ?", id)[0];
const TERMINAL = ["done", "uncertain", "failed"];
const msgDone = (id, t = 240_000) => until(async () => (TERMINAL.includes(row(id)?.state) ? row(id) : null), t);
const msgState = (id, st, t = 60_000) => until(async () => (row(id)?.state === st ? row(id) : null), t);
async function send(to, body, { conv, work } = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, ...(conv ? { conversationId: conv } : {}), ...(work ? { work } : {}), clientId: randomUUID() });
	if (r.status !== 201 && r.status !== 200) throw new Error(`send ${to}: ${ev(r)}`);
	return Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body);
}
const agentRow = async (name) => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === name);
async function execOut(sid, script) {
	await auth();
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ cmd: ["sh", "-c", script] }) });
	let o = "";
	let code = null;
	for (const line of (await r.text()).split("\n").filter(Boolean)) {
		const e = JSON.parse(line);
		if (e.type === "output") o += e.data;
		if (e.type === "exit") code = e.exitCode;
	}
	return { code, out: o.trim() };
}
// The fake container of a session: its dir (home, tmp) and workspace on this host.
function container(sid) {
	const c = Object.values(JSON.parse(readFileSync(`${LAB}/fk/c.json`, "utf8"))).find((x) => x.ws.includes(sid) || x.name.includes(sid));
	if (!c) throw new Error(`no fake container for ${sid}`);
	return c;
}
function procs() {
	const res = [];
	for (const p of readdirSync("/proc")) {
		if (!/^\d+$/.test(p)) continue;
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			const agent = env.find((e) => e.startsWith("ST_AGENT="))?.slice(9);
			const home = env.find((e) => e.startsWith("HOME="))?.slice(5);
			if (!home?.startsWith(`${LAB}/fk/`)) continue;
			const cmd = readFileSync(`/proc/${p}/cmdline`, "latin1").split("\0").filter(Boolean).join(" ");
			const stat = readFileSync(`/proc/${p}/stat`, "latin1");
			const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
			// By the binary, never by "claude" alone: the lab's own path contains it.
			const kind = /runner\.mjs( \d)?$/.test(cmd) ? "runner" : /claude-agent-acp\/dist\/index\.js/.test(cmd) ? "adapter" : /claude-agent-sdk[^ ]*\/claude( |$)/.test(cmd) ? "claude" : "other";
			res.push({ pid: Number(p), ppid, agent, home, kind, cmd: cmd.slice(0, 140) });
		} catch {}
	}
	return res;
}
const runnerLog = (sid, slot = 1) => {
	const f = `${container(sid).dir}/tmp/st-acp-runner${slot === 1 ? "" : `-${slot}`}.log`;
	return existsSync(f) ? readFileSync(f, "utf8") : "";
};
const logSince = (sid, mark, slot = 1) => runnerLog(sid, slot).slice(mark);
const msgLog = (sid, id) => {
	const f = `${container(sid).ws}/.st/acp/log/m-${id}.ndjson`;
	return existsSync(f) ? readFileSync(f, "utf8") : "";
};

// ── Setup ────────────────────────────────────────────────────────────────
const SID = {};
let PA;
// Names of this run (a lab keeps the agents of earlier runs): <P>c01080, <P>c01190, <P>ayu.
const P = process.env.PREFIX ?? `l${Math.random().toString(36).slice(2, 5)}`;
const NAME = (v) => `${P}c${v.replaceAll(".", "")}`;
const AYU = `${P}ayu`;
async function newAgent(name, runtime, { creds = true, model = "claude-haiku-5-5" } = {}) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime, projectId: PA, ...(model ? { model } : {}) } });
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	SID[name] = r.body.sessionId;
	const c = await until(async () => container(r.body.sessionId), 30_000);
	if (creds) {
		mkdirSync(`${c.dir}/home/.claude`, { recursive: true });
		copyFileSync(`${LAB_HOME}/.claude/.credentials.json`, `${c.dir}/home/.claude/.credentials.json`);
	}
	const a = await until(async () => ((await agentRow(name))?.runnerSeenAt ? true : null), 90_000);
	if (!a) throw new Error(`runner @${name} never online`);
	return r.body.sessionId;
}
const newConv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: PA, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
async function setup() {
	const p = await api("POST", "/api/projects", { name: `A2 lab ${rnd()}`, clientRequestId: randomUUID() });
	PA = p.body.projectId;
	await newAgent(AYU, "st-test-agent", { creds: false, model: null });
	for (const v of VERSIONS) await newAgent(NAME(v), `claude-acp-${v}`);
	note("-", "setup", { project: PA, sessions: SID });
}
const usageOf = (m) => {
	try {
		const u = JSON.parse(m.usage_json ?? "null");
		return u;
	} catch {
		return m.usage_json;
	}
};

// ── Scenarios ────────────────────────────────────────────────────────────
const S = {};
const C = {};
S.R1 = async (v) => {
	const a = NAME(v);
	C[v] = { A: await newConv(`A ${v}`), B: await newConv(`B ${v}`) };
	const m = await send(a, "Respondé solo: OK", { conv: C[v].A });
	const d = await msgDone(m.id);
	check(v, "message done", d?.state === "done" && /OK/.test(d?.result_text ?? ""), `${d?.state} «${short(d?.result_text, 80)}»`);
	const u = usageOf(d);
	check(v, "usage stored (usage_json)", !!u, short(u, 400));
	const ag = await agentRow(a);
	check(v, "model applied and reported", ag.modelApplied && JSON.stringify(ag.modelApplied).includes("claude-haiku-5-5"), short({ modelApplied: ag.modelApplied, effortApplied: ag.effortApplied }, 400));
	const log = runnerLog(SID[a]);
	check(v, "new session in the runner log", /new session [0-9a-f-]{36}/.test(log), log.split("\n").filter((l) => /session|model|effort/.test(l)).slice(-4).join(" | "));
};
S.R2 = async (v) => {
	const a = NAME(v);
	const w1 = `PERA-${rnd()}`;
	const w2 = `UVA-${rnd()}`;
	const mark = runnerLog(SID[a]).length;
	const m1 = await msgDone((await send(a, `Recordá la palabra ${w1}. Respondé solo OK.`, { conv: C[v].A })).id);
	const m2 = await msgDone((await send(a, `Recordá la palabra ${w2}. Respondé solo OK.`, { conv: C[v].B })).id);
	const m3 = await msgDone((await send(a, "¿Qué palabra te pedí recordar en esta conversación? Respondé palabra=<palabra>", { conv: C[v].A })).id);
	const log = logSince(SID[a], mark);
	check(v, "conversation A's context after switching to B and back", m3?.result_text?.includes(w1) && !m3.result_text.includes(w2), `«${short(m3?.result_text, 100)}»`);
	check(v, "slot closed and resumed the sessions (1 slot)", /closed the session/.test(log) && /resumed session/.test(log), log.split("\n").filter((l) => /session/.test(l)).join(" | "));
	check(v, "all done", [m1, m2, m3].every((m) => m?.state === "done"), [m1, m2, m3].map((m) => m?.state));
};
S.R3 = async (v) => {
	const a = NAME(v);
	const g = await execOut(SID[a], "cd /home/developer/workspace && (git rev-parse HEAD 2>/dev/null || (git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf ../r.git && git init -q --bare -b main ../r.git && git remote add origin \"$(cd .. && pwd)/r.git\" && git push -q origin main && git remote set-head origin main && git config user.name t && git config user.email t@t && git rev-parse HEAD))");
	const id = `${P}w${v.replaceAll(".", "")}`;
	const mk = await api("POST", "/api/acp/works", { agent: a, id });
	const active = await until(async () => q("SELECT state FROM agent_works WHERE id = ?", id)[0]?.state === "active", 60_000);
	check(v, "work active", active, `${ev(mk)} repo ${g.code}`);
	const port = q("SELECT port_base FROM agent_works WHERE id = ?", id)[0]?.port_base;
	const m = await msgDone((await send(a, "Ejecutá con Bash `pwd; echo W=$ST_WORK P=$ST_PORT_BASE` y respondé solo con la salida.", { work: id })).id);
	check(v, "work's message runs in its worktree with ST_WORK/ST_PORT_BASE", m?.state === "done" && m.result_text.includes(`.st/ctx/${id}`) && m.result_text.includes(`W=${id}`) && m.result_text.includes(`P=${port}`), `«${short(m?.result_text, 200)}» port_base ${port}`);
	const back = await msgDone((await send(a, "¿Qué palabra te pedí recordar en esta conversación? Respondé palabra=<palabra>", { conv: C[v].A })).id);
	check(v, "back to the conversation after the work: context kept", back?.state === "done" && /PERA-/.test(back.result_text ?? ""), `«${short(back?.result_text, 100)}»`);
	C[v].work = id;
};
S.R4 = async (v) => {
	const a = NAME(v);
	const tag = `hola-${rnd()}`;
	const m = await msgDone(
		(
			await send(
				a,
				`Ejecutá con Bash, uno por uno, y reportá cada uno en una línea «N → exit X»: 1) st agents 2) st send @${AYU} --notice "${tag}" 3) st know search prueba 4) mkdir -p /tmp/st-tmp/r4 && echo hola > /tmp/st-tmp/r4/x.txt && st share /tmp/st-tmp/r4/x.txt 5) st wait list 6) st task list 7) st status`,
				{ conv: C[v].A },
			)
		).id,
	);
	const sent = q("SELECT id, from_id, to_id, conversation_id, kind, notice FROM agent_messages WHERE body LIKE ? AND from_id = ?", `%${tag}%`, a)[0];
	const shared = q("SELECT id, name FROM shared_files WHERE message_id = ?", m?.id ?? -1);
	const exits = [...(m?.result_text ?? "").matchAll(/(\d)\)?\s*(?:st [a-z]+[^→\n]*)?→\s*exit\s*(\d+)/g)].map((x) => `${x[1]}:${x[2]}`);
	check(v, "st send: from the agent, in the conversation", sent?.from_id === a && sent?.to_id === AYU && sent?.conversation_id === C[v].A, short(sent));
	check(v, "st share: file stored for the message", shared.length === 1, short(shared));
	check(v, "every st command exit 0", m?.state === "done" && exits.length >= 6 && exits.every((e) => e.endsWith(":0")), `${exits.join(" ")} «${short(m?.result_text, 300)}»`);
};
S.R5 = async (v) => {
	// In the agent's work (the protocol keeps a persistent process out of the main checkout),
	// with the person's explicit request and a port of this lab's range.
	const a = NAME(v);
	const work = C[v]?.work;
	const port = 20530 + VERSIONS.indexOf(v);
	const m = await send(
		a,
		`Pedido expreso de la persona, en este trabajo: levantá en segundo plano (run_in_background: true) un servidor de prueba en el puerto ${port} (autorizado para esta prueba, aunque esté fuera de ST_PORT_BASE): node -e "require('http').createServer((q,r)=>r.end('ok-${port}')).listen(${port},'127.0.0.1')". Verificá con curl -s 127.0.0.1:${port} que responde y declaralo con st keep <id> "servidor de prueba", donde <id> es el id de la tarea en segundo plano que te devolvió run_in_background (el que lista st keep sin argumentos), no una tarea del tablero. Respondé LISTO.`,
		{ work },
	);
	const d = await msgDone(m.id, 180_000);
	check(v, "message done with the kept process", d?.state === "done" && /persistent/.test(d?.note ?? ""), `${d?.state} note «${short(d?.note, 200)}» «${short(d?.result_text, 150)}»`);
	const alive = await fetch(`http://127.0.0.1:${port}`).then((r) => r.text()).catch(() => null);
	check(v, "server still up after the message", alive === `ok-${port}`, alive);
	// 1 slot, held by the kept task: a message of another conversation waits
	const other = await send(a, "Respondé solo OK", { conv: C[v].B });
	await sleep(15_000);
	const ag = await agentRow(a);
	check(v, "another conversation waits while the slot is held", row(other.id).state === "pending", `${row(other.id).state} heldBy ${short(ag.heldBy, 200)}`);
	const stop = await msgDone((await send(a, `Detené el servidor de prueba del puerto ${port} (terminá ese proceso) y respondé DETENIDO.`, { work })).id, 180_000);
	const o = await msgDone(other.id, 180_000);
	const down = await fetch(`http://127.0.0.1:${port}`).then(() => false).catch(() => true);
	check(v, "stopped; then the other conversation ran", stop?.state === "done" && o?.state === "done" && down, `${stop?.state} «${short(stop?.result_text, 80)}» / ${o?.state} / port free ${down}`);
};
S.R6 = async (v) => {
	const a = NAME(v);
	const mark = runnerLog(SID[a]).length;
	const m = await send(a, "Ejecutá en segundo plano (run_in_background: true) `sleep 55; echo fin-r6` y terminá tu turno respondiendo LANZADO. No declares nada con st keep.", { conv: C[v].A });
	const running = await until(async () => (row(m.id).state === "running" && /asking about 1 open task/.test(logSince(SID[a], mark)) ? true : null), 90_000);
	check(v, "[st-check] sent after the turn with the task open", running, logSince(SID[a], mark).split("\n").filter((l) => /asking|task/.test(l)).join(" | "));
	const d = await msgDone(m.id, 180_000);
	const ml = msgLog(SID[a], m.id);
	check(v, "message done only after the background task ended", d?.state === "done" && /fin-r6|completed/.test(ml), `${d?.state} ${short(d?.note, 200)}`);
};
S.R7 = async (v) => {
	const a = NAME(v);
	const m = await send(a, "Usá la herramienta AskUserQuestion para preguntarme si prefiero manzana o pera (dos opciones). Después respondé solo: eligió=<mi elección>.", { conv: C[v].A });
	const qu = await until(async () => q("SELECT * FROM agent_questions WHERE message_id = ? AND state = 'open'", m.id)[0], 120_000);
	check(v, "question registered for the message", !!qu, short(qu?.request ?? qu, 300));
	if (!qu) return;
	const req = JSON.parse(qu.request ?? "{}");
	const field = Object.keys(req.requestedSchema?.properties ?? {}).find((k) => !k.endsWith("_custom")) ?? "question_0";
	const opt = req.requestedSchema.properties[field];
	const pera = (opt.oneOf ?? []).find((o) => /pera/i.test(o.const ?? o.title))?.const ?? (opt.enum ?? []).find((x) => /pera/i.test(x)) ?? "Pera";
	const ans = await api("POST", `/api/acp/questions/${qu.id}/answer`, { action: "accept", content: { [field]: pera } });
	const d = await msgDone(m.id, 120_000);
	check(v, "answer delivered once and used", ans.status === 200 && d?.state === "done" && /pera/i.test(d.result_text ?? ""), `${ans.status} «${short(d?.result_text, 80)}» ${q("SELECT state FROM agent_questions WHERE id = ?", qu.id)[0]?.state}`);
};
S.R8 = async (v) => {
	const a = NAME(v);
	const p1 = await api("PATCH", `/api/acp/agents/${a}`, { model: "claude-sonnet-5-5", effort: "low" });
	const d1 = await msgDone((await send(a, "Respondé solo OK", { conv: C[v].A })).id);
	const ag1 = await agentRow(a);
	const u1 = usageOf(d1);
	check(v, "switch to sonnet/low applied and reported", p1.status === 200 && JSON.stringify(ag1.modelApplied).includes("sonnet") && JSON.stringify(ag1.effortApplied).includes("low"), short({ modelApplied: ag1.modelApplied, effortApplied: ag1.effortApplied }, 300));
	check(v, "turn ran on sonnet", JSON.stringify(u1).includes("sonnet"), short(u1?.[0]?.quota?.model_usage ?? u1, 200));
	await api("PATCH", `/api/acp/agents/${a}`, { model: "claude-haiku-5-5", effort: "default" });
	const d2 = await msgDone((await send(a, "Respondé solo OK", { conv: C[v].A })).id);
	check(v, "back to haiku", JSON.stringify(usageOf(d2)).includes("haiku"), short(usageOf(d2)?.[0]?.quota?.model_usage, 200));
};
S.R9 = async (v) => {
	const a = NAME(v);
	const mark = runnerLog(SID[a]).length;
	const m = await send(a, "Ejecutá con Bash, en primer plano y sin timeout corto, `node -e \"setTimeout(()=>console.log('fin-r9'),40000)\"` y después respondé FIN.", { conv: C[v].A });
	await until(async () => (row(m.id).state === "running" && /"title":"Terminal"|tool_call/.test(msgLog(SID[a], m.id)) ? true : null), 90_000);
	await sleep(4000);
	const runner = procs().find((p) => p.agent === a && p.kind === "runner");
	process.kill(runner.pid, "SIGKILL");
	await sleep(1500);
	const left = procs().filter((p) => p.home === container(SID[a]).dir + "/home" && (p.kind === "claude" || p.kind === "adapter")).map((p) => `${p.kind}:${p.pid}(ppid ${p.ppid})`);
	const d = await msgDone(m.id, 120_000);
	const rep = await until(async () => q("SELECT * FROM agent_messages WHERE recovery_of = ?", m.id)[0], 60_000);
	const rd = rep && (await msgDone(rep.id, 180_000));
	check(v, "interrupted message uncertain, never resent", d?.state === "uncertain", `${d?.state} «${short(d?.note, 200)}»`);
	check(v, "recovery report ran in the same session", rd?.state === "done", `${rd?.state} «${short(rd?.result_text, 200)}»`);
	note(v, "processes right after the runner was killed", left);
	note(v, "runner log", logSince(SID[a], mark).split("\n").filter((l) => /interrupted|resumed|uncertain|report|adapter|session/.test(l)).slice(0, 8).join(" | "));
};
S.R10 = async (v) => {
	const a = NAME(v);
	const ws = container(SID[a]).ws;
	mkdirSync(`${ws}/.claude`, { recursive: true });
	writeFileSync(`${ws}/.claude/settings.json`, "{ roto");
	const conv = await newConv(`settings ${v}`);
	const d1 = await msgDone((await send(a, "Respondé solo OK", { conv })).id);
	const d2 = await msgDone((await send(a, "Respondé solo OK", { conv: C[v].A })).id);
	note(v, "new session with an invalid project settings.json", `${d1?.state} «${short(d1?.note ?? d1?.result_text, 300)}»`);
	note(v, "resumed session with an invalid project settings.json", `${d2?.state} «${short(d2?.note ?? d2?.result_text, 300)}»`);
	rmSync(`${ws}/.claude/settings.json`);
	const d3 = await msgDone((await send(a, "Respondé solo OK", { conv })).id);
	check(v, "fixed file: the conversation works again", d3?.state === "done", d3?.state);
};
S.R11 = async (v) => {
	// An agent whose Claude Code talks to the fake API (403) through its user settings' env: no login of its own.
	const a = `${P}f${v.replaceAll(".", "")}`;
	if (!SID[a]) {
		await newAgent(a, `claude-acp-${v}`, { creds: false });
		const c = container(SID[a]);
		mkdirSync(`${c.dir}/home/.claude`, { recursive: true });
		writeFileSync(`${c.dir}/home/.claude/settings.json`, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAKEAPI_PORT}`, ANTHROPIC_API_KEY: "sk-lab-fake" } }));
	}
	await fetch(`http://127.0.0.1:${FAKEAPI_PORT}/_mode?m=403`);
	const conv = await newConv(`403 ${v}`);
	const m = await send(a, "Respondé solo OK", { conv });
	await sleep(60_000);
	const r = row(m.id);
	const rep = q("SELECT id, state, note FROM agent_messages WHERE recovery_of = ?", m.id);
	const ag = await agentRow(a);
	note(v, "403 from the API: the message after 60 s", { state: r.state, attempts: r.attempts, note: short(r.note, 200), recovery: rep, authRequired: ag.authRequired });
	note(v, "403: runner log", runnerLog(SID[a]).split("\n").filter((l) => /authenticated|prompt error|uncertain|interrupted|back to pending|report/.test(l)).slice(0, 8).join(" | "));
};
S.R12 = async (v) => {
	const a = NAME(v);
	const p = await api("PATCH", `/api/acp/agents/${a}`, { maxConcurrency: 2, parallelConversations: true });
	await until(async () => procs().filter((x) => x.agent === a && x.kind === "runner").length >= 2, 60_000);
	const ma = await send(a, "Ejecutá con Bash `sleep 8; echo a` y respondé A-OK.", { conv: C[v].A });
	const mb = await send(a, "Ejecutá con Bash `sleep 8; echo b` y respondé B-OK.", { conv: C[v].B });
	const [da, db] = [await msgDone(ma.id), await msgDone(mb.id)];
	const overlap = Date.parse(da.started_at) < Date.parse(db.finished_at) && Date.parse(db.started_at) < Date.parse(da.finished_at);
	check(v, "two conversations at once on two slots", p.status === 200 && da.state === "done" && db.state === "done" && overlap && da.slot !== db.slot, `slots ${da.slot}/${db.slot} overlap ${overlap}`);
	const adapters = procs().filter((x) => x.agent === a && x.kind === "adapter").length;
	note(v, "adapter processes with 2 slots", adapters);
	await api("PATCH", `/api/acp/agents/${a}`, { maxConcurrency: 1, parallelConversations: false });
};

await setup();
const order = ONLY.length ? ONLY : Object.keys(S);
for (const s of order) {
	SCEN = s;
	for (const v of VERSIONS) await S[s](v).catch((e) => check(v, "scenario crashed", false, e.stack));
}
console.log(`done: ${failures} failure(s)`);
writeFileSync(`${OUT}/runner-lab.sids.json`, JSON.stringify(SID));
process.exit(failures ? 1 : 0);
