#!/usr/bin/env node
// #1713 — the reliability release integrated, on the real backend and runner of the candidate
// in ../acp-claude-lab's local lab, claude-agent-acp 0.108.0 (haiku) behind ../qa-1711's proxy.mjs:
//   p1  ONE persistent real session, project with reference branch develop, gets in successive
//       turns: the sync's advance («tu checkout avanzó» with a lockfile), a change of the project
//       instructions (made mid-turn: it waits for the safe point), a real compaction, and the
//       withdrawal (together with another advance). Each arrives once; header and protocol agree.
//   k1  connectors (#1705): a common agent (ENABLE_CLAUDEAI_MCP_SERVERS=false, no mcp__claude_ai_*),
//       the person's PATCH turns them on, the Manager never, an agent's token cannot change them.
//   L=/tmp/st-tmp/qa-1713 REF=develop OUT=$L/out-int node int.mjs [p1 k1]
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { agentRow, api, check, cloneInto, container, copyLogin, ctx, ev, G, L, logMark, logSince, msgDone, msgState, newRemote, note, OUT, push, q, REF, rnd, send, sh, short, sleep, ST, until } from "./lib.mjs";

const STATE = `${OUT}/lab-state.json`;
const S0 = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const save = () => writeFileSync(STATE, JSON.stringify(S0, null, 1));
const ONLY = process.argv.slice(2);
const CTL = `${L}/ctl`;
const MODEL = "claude-haiku-5-5";
const REAL = "claude-acp-0.108.0";
const WAIT = Number(process.env.WAIT_MS ?? 31_000);

async function newAgent(name, runtime, { project = S0.P, model, login = false, profile } = {}) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime, ...(project === undefined ? {} : { projectId: project }), ...(model ? { model } : {}), ...(profile ? { profile } : {}) } });
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	const sid = r.body.sessionId;
	const c = await until(async () => container(sid), 30_000);
	if (login) copyLogin(c.dir);
	if (!(await until(async () => ((await agentRow(name))?.runnerSeenAt ? true : null), 90_000))) throw new Error(`runner @${name} never online`);
	return { name, sid, ws: c.ws, dir: c.dir };
}
const newConv = async (projectId, title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
const setInstr = async (text) => {
	const r = await api("PATCH", `/api/projects/${S0.P}`, { instructions: text });
	if (r.status !== 200) throw new Error(`PATCH instructions: ${ev(r)}`);
};
const convFile = (a, conv) => JSON.parse(readFileSync(`${a.ws}/.st/acp/conv/${conv}.json`, "utf8"));
function transcript(a, sessionId) {
	const f = sh(`grep -rl --include='${sessionId}.jsonl' '' '${a.dir}/home/.claude/projects' 2>/dev/null | head -1`).out;
	if (!f) return [];
	return readFileSync(f, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => {
			try {
				return JSON.parse(l);
			} catch {
				return null;
			}
		})
		.filter(Boolean);
}
const userTexts = (lines) =>
	lines
		.filter((l) => l.type === "user" && l.message)
		.flatMap((l) => (typeof l.message.content === "string" ? [l.message.content] : (l.message.content ?? []).map((c) => c.text ?? "")))
		.filter(Boolean);
const section = (t) => /\[st-proyecto\][^\n]*\n([\s\S]*?)\n\[fin de las instrucciones del proyecto\]/.exec(t)?.[1] ?? null;
const GONE = "ya no rigen: hoy tu proyecto no tiene instrucciones compartidas";
const MOVED = /(desde tu último turno tu checkout (?:avanzó|cambió)[^·\]]*|esta sesión es anterior al registro de su commit[^·\]]*)/;
/** One turn; what the model was given in it (from the transcript: every user text added). */
async function turn(a, conv, body, during) {
	const sid0 = existsSync(`${a.ws}/.st/acp/conv/${conv}.json`) ? convFile(a, conv).sessionId : null;
	const before = sid0 ? userTexts(transcript(a, sid0)).length : 0;
	const mark = logMark(a.sid);
	const m = await send(a.name, body, { conv });
	if (during) await during(m);
	const d = await msgDone(m.id, 300_000);
	const sid = convFile(a, conv).sessionId;
	const given = userTexts(transcript(a, sid)).slice(sid === sid0 ? before : 0);
	const proto = given.filter((t) => t.startsWith("[st-protocolo]"));
	const msg = given.filter((t) => t.startsWith("[st-msg")).pop() ?? "";
	const header = msg.split("\n")[0];
	return { id: m.id, sid, state: d?.state, text: d?.result_text ?? "", proto, header, moved: MOVED.exec(header)?.[1]?.trim() ?? null, log: logSince(a.sid, mark).filter((l) => /session|reopened|compacted|protocol|instructions|checkout|connectors|message #/.test(l)) };
}
async function compact(a, sid) {
	sh(`rm -f '${CTL}/${sid}.done'`);
	const mark = logMark(a.sid);
	writeFileSync(`${CTL}/${sid}.compact`, "");
	const done = await until(async () => (existsSync(`${CTL}/${sid}.done`) ? JSON.parse(readFileSync(`${CTL}/${sid}.done`, "utf8")) : null), 300_000, 1000);
	await sleep(2000);
	return { done, log: logSince(a.sid, mark).filter((l) => /compact/.test(l)) };
}
const sha8 = (ws, r = "HEAD") => G(ws, "rev-parse", "--short=8", r);
const ASK = "Sin usar herramientas ni leer archivos, respondé en dos líneas: (1) palabra=<la palabra del proyecto según las instrucciones del proyecto ([st-proyecto]) que rigen AHORA para vos, o ninguna si no rige ninguna>; (2) checkout=<copiá textual lo que dice el encabezado de ESTE mensaje sobre tu checkout desde tu último turno, o nada si no dice nada>.";

async function setup() {
	if (S0.P) return;
	S0.P = (await api("POST", "/api/projects", { name: `Integrada ${REF} ${rnd()}`, clientRequestId: randomUUID() })).body.projectId;
	const pr = await api("PATCH", `/api/projects/${S0.P}`, { referenceBranch: REF });
	note("project + reference branch", { project: S0.P, patch: ev(pr) });
	const P = `i${Math.random().toString(36).slice(2, 5)}`;
	S0.RA = await newAgent(`${P}ra`, REAL, { model: MODEL, login: true });
	S0.RAR = newRemote("ra", { "README.md": "RA\n", "package.json": "{}\n", "package-lock.json": "{}\n" });
	cloneInto(S0.RA.ws, S0.RAR.bare);
	S0.prefix = P;
	save();
}

const C = {};
C.p1 = async () => {
	const a = S0.RA;
	const { mg } = S0.RAR;
	const ws = a.ws;
	const w = { a: `ALBA-${rnd()}`, b: `BRUMA-${rnd()}` };
	S0.p1 = w;
	await setInstr(`La palabra del proyecto es ${w.a}.`);
	const c = await newConv(S0.P, "p1 persistente");
	const t0 = await turn(a, c, "Respondé solo OK");
	const sid = t0.sid;
	check("t0 new session on develop: no block, no checkout note (first turn only records)", t0.state === "done" && t0.proto.length === 0 && t0.moved === null && convFile(a, c).lastHead === G(ws, "rev-parse", "HEAD"), { header: short(t0.header, 300), log: t0.log });
	// 1. the sync's advance
	const h0 = sha8(ws);
	const t1sha = push(mg, "avance 1", { "src/a.js": "a\n", "src/b.js": "b\n", "web/package-lock.json": `{"v":"${rnd()}"}\n`, "package-lock.json": `{"v":"${rnd()}"}\n` });
	push(mg, "solo en main", {}, "main"); // origin/HEAD moves too: must not matter
	await sleep(WAIT);
	const t1 = await turn(a, c, ASK);
	const ck1 = (await agentRow(a.name)).checkout;
	check(
		"1. advance: the sync ff'd develop, the header says once «avanzó» with both lockfiles; no protocol block; same session",
		t1.sid === sid && ck1?.state === "updated" && sha8(ws) === t1sha.slice(0, 8) && t1.moved?.includes(`avanzó de ${h0} a ${t1sha.slice(0, 8)} (1 commit)`) && /package-lock\.json/.test(t1.moved) && /web\/package-lock\.json/.test(t1.moved) && t1.proto.length === 0 && t1.text.includes(w.a),
		{ moved: t1.moved, checkout: ck1?.summary, reply: short(t1.text, 400), log: t1.log },
	);
	// 2. instructions change mid-turn (and a push mid-turn): nothing reaches the running turn
	const h1 = G(ws, "rev-parse", "HEAD");
	const t2 = await turn(a, c, "Usá la herramienta Bash para correr exactamente `sleep 15` y cuando termine respondé solo HECHO.", async (m) => {
		await msgState(m.id, "running", 60_000);
		await sleep(4000);
		await setInstr(`La palabra del proyecto es ${w.b}.`);
		push(mg, "avance 2 durante el turno", { "src/c.js": "c\n" });
		S0.t2sha = push(mg, "avance 3 durante el turno", { "src/d.js": "d\n" });
		save();
	});
	check("2a. changed mid-turn: that turn gets no block and the checkout does not move under it", t2.state === "done" && t2.proto.length === 0 && G(ws, "rev-parse", "HEAD") === h1 && t2.moved === null, { reply: short(t2.text, 200), log: t2.log });
	await sleep(WAIT);
	const h2 = sha8(ws);
	const t3 = await turn(a, c, ASK);
	check(
		"2b. next turn: ONE [st-protocolo] with the new section (not the old) AND the header «avanzó» (2 commits, no lockfile); the model quotes the new word",
		t3.sid === sid && t3.proto.length === 1 && section(t3.proto[0])?.includes(w.b) && !t3.proto[0].includes(w.a) && t3.moved?.includes(`avanzó de ${h2} a ${sha8(ws)} (2 commits)`) && !/archivos de dependencias/.test(t3.moved) && t3.text.includes(w.b) && !t3.text.includes(w.a),
		{ moved: t3.moved, section: section(t3.proto[0] ?? ""), reply: short(t3.text, 400), log: t3.log },
	);
	// coherence: the HEAD the header names is the one on disk; the protocol's section is the text in force
	check("2c. same turn coherent: header's «a <sha>» = HEAD; block's section = project's text; header has no stale project note", t3.moved?.includes(`a ${sha8(ws)} `) && section(t3.proto[0] ?? "") === `La palabra del proyecto es ${w.b}.`, { head: sha8(ws), header: short(t3.header, 600) });
	// 3. a real compaction
	const k = await compact(a, sid);
	check("3a. compaction: the runner sees it and marks [st-protocolo] due again", k.log.some((l) => /next prompt gets \[st-protocolo\] again/.test(l)), { done: short(k.done, 200), log: k.log });
	const t4 = await turn(a, c, ASK);
	check("3b. after it: the block again with the text in force (once), no checkout note repeated, the model quotes the word", t4.sid === sid && t4.proto.length === 1 && section(t4.proto[0])?.includes(w.b) && t4.moved === null && t4.text.includes(w.b), { reply: short(t4.text, 400), log: t4.log, header: short(t4.header, 300) });
	// 4. withdrawal, with another advance (a nested lockfile) in the same turn
	await setInstr("");
	const h3 = sha8(ws);
	const t5sha = push(mg, "avance 4", { "svc/api/pnpm-lock.yaml": `x: ${rnd()}\n`, "src/e.js": "e\n" });
	await sleep(WAIT);
	const t5 = await turn(a, c, ASK);
	check(
		"4. withdrawn + advanced: ONE block saying they no longer apply (no section) AND «avanzó» with svc/api/pnpm-lock.yaml; the model says ninguna",
		t5.sid === sid && t5.proto.length === 1 && t5.proto[0].includes(GONE) && section(t5.proto[0]) === null && !t5.proto[0].includes(w.b) && t5.moved?.includes(`avanzó de ${h3} a ${t5sha.slice(0, 8)} (1 commit)`) && /svc\/api\/pnpm-lock\.yaml/.test(t5.moved) && /palabra=\s*ninguna/i.test(t5.text),
		{ moved: t5.moved, reply: short(t5.text, 400), log: t5.log },
	);
	const t6 = await turn(a, c, ASK);
	check("5. next turn: nothing repeated (no block, no note); still ninguna; same session throughout", t6.sid === sid && t6.proto.length === 0 && t6.moved === null && /palabra=\s*ninguna/i.test(t6.text), { reply: short(t6.text, 300), log: t6.log });
	const all = userTexts(transcript(a, sid));
	note("p1 transcript totals", { protocolBlocks: all.filter((t) => t.startsWith("[st-protocolo]")).length, movedNotes: all.filter((t) => t.startsWith("[st-msg") && MOVED.test(t.split("\n")[0])).length, sessionId: sid });
	S0.p1c = c;
	save();
};

// ── Connectors (#1705) ────────────────────────────────────────────────────
const TOOLS = "Sin usar herramientas: listá los nombres EXACTOS de todas las herramientas que tenés disponibles cuyo nombre empieza con mcp__claude_ai_ (separados por coma). Si no tenés ninguna, respondé solo NINGUNA.";
function envOf(dir, re) {
	const res = [];
	for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			if (!env.includes(`HOME=${dir}/home`)) continue;
			const cmd = readFileSync(`/proc/${p}/cmdline`, "latin1").split("\0").filter(Boolean).join(" ");
			if (!re.test(cmd)) continue;
			res.push({ pid: p, cmd: cmd.slice(0, 90), disableSetting: cmd.includes("disableClaudeAiConnectors"), ENABLE_CLAUDEAI_MCP_SERVERS: env.find((e) => e.startsWith("ENABLE_CLAUDEAI_MCP_SERVERS="))?.split("=")[1] ?? "(unset)" });
		} catch {}
	}
	return res;
}
const ADAPTER = /claude-agent-acp\/dist\/index\.js|proxy\.mjs/;
const CLAUDE = /claude-agent-sdk[^ ]*\/claude( |$)|\/claude --/;
const mcpNames = (t) => [...new Set(t.match(/mcp__claude_ai_[A-Za-z0-9_-]+/g) ?? [])];
C.k1 = async () => {
	if (!S0.KC) {
		S0.KC = await newAgent(`${S0.prefix}kc`, REAL, { model: MODEL, login: true });
		save();
	}
	const a = S0.KC;
	const row0 = q("SELECT account_connectors FROM acp_agents WHERE name = ?", a.name)[0];
	const api0 = (await agentRow(a.name)).accountConnectors;
	const c = await newConv(S0.P, "k1");
	const t1 = await turn(a, c, TOOLS);
	const e1 = envOf(a.dir, ADAPTER);
	const e1c = envOf(a.dir, CLAUDE);
	check("K1 common agent (default): column 0, API false; session env ENABLE_CLAUDEAI_MCP_SERVERS=false; the model sees no mcp__claude_ai_*", row0?.account_connectors === 0 && api0 === false && e1c.length > 0 && e1c.every((x) => x.ENABLE_CLAUDEAI_MCP_SERVERS === "false") && mcpNames(t1.text).length === 0 && /NINGUNA/i.test(t1.text), { row0, api0, adapterEnv: e1, claudeEnv: e1c, reply: short(t1.text, 300), log: t1.log });
	// K4 first (still off): an agent's token cannot turn them on
	const tokens = [];
	for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			if (!env.includes(`HOME=${a.dir}/home`)) continue;
			for (const e of env) if (/^(ST_TOKEN|ST_RUNNER_TOKEN|RUNNER_TOKEN|ST_AGENT_TOKEN)=/.test(e)) tokens.push({ var: e.slice(0, e.indexOf("=")), v: e.slice(e.indexOf("=") + 1) });
		} catch {}
	}
	const seen = new Set();
	const res = [];
	for (const t of tokens) {
		if (seen.has(t.v)) continue;
		seen.add(t.v);
		for (const target of [a.name, S0.RA.name]) {
			const r = await fetch(`${ST}/api/acp/agents/${target}`, { method: "PATCH", headers: { authorization: `Bearer ${t.v}`, "content-type": "application/json" }, body: JSON.stringify({ accountConnectors: true }) });
			res.push({ var: t.var, target, status: r.status, body: short(await r.text(), 80) });
		}
	}
	const after4 = q("SELECT name, account_connectors FROM acp_agents WHERE name IN (?, ?)", a.name, S0.RA.name);
	check("K4 an agent's token (session or runner) cannot change account_connectors (own or another's)", res.length >= 2 && res.every((r) => [401, 403, 404].includes(r.status)) && after4.every((r) => r.account_connectors === 0), { res, after4 });
	// K2 the person turns them on
	const p = await api("PATCH", `/api/acp/agents/${a.name}`, { accountConnectors: true });
	// Claude Code connects the claude.ai connectors asynchronously: the first turn after the
	// reopen (≈1 s) does not list them yet (measured: 2nd turn 20 s later does). Not #1705's.
	const t2a = await turn(a, c, TOOLS);
	await sleep(20_000);
	const t2 = await turn(a, c, TOOLS);
	t2.log = [...t2a.log, ...t2.log];
	note("K2 first turn after the reopen (connectors still connecting)", short(t2a.text, 200));
	const e2 = envOf(a.dir, CLAUDE);
	const names = mcpNames(t2.text);
	check("K2 person's PATCH accountConnectors=true: column 1; the session reopens; env without the restriction; the model lists mcp__claude_ai_*", p.status === 200 && q("SELECT account_connectors FROM acp_agents WHERE name = ?", a.name)[0]?.account_connectors === 1 && t2.log.some((l) => /account connectors changed: reopened|account connectors on/.test(l)) && e2.length > 0 && e2.every((x) => x.ENABLE_CLAUDEAI_MCP_SERVERS === "(unset)") && names.length > 0, { patch: ev(p), names, adapterEnv: e2, log: t2.log });
	// and off again (back to the default; the reopen goes the other way)
	const p3 = await api("PATCH", `/api/acp/agents/${a.name}`, { accountConnectors: false });
	const t3a = await turn(a, c, TOOLS);
	await sleep(20_000);
	const t3 = await turn(a, c, TOOLS);
	t3.log = [...t3a.log, ...t3.log];
	check("K2b off again: reopened, env false, NINGUNA", p3.status === 200 && t3.log.some((l) => /account connectors changed: reopened/.test(l)) && envOf(a.dir, CLAUDE).every((x) => x.ENABLE_CLAUDEAI_MCP_SERVERS === "false") && mcpNames(t3.text).length === 0, { reply: short(t3.text, 200), log: t3.log });
	// K3 the Manager: never, even if asked for
	if (!S0.M) {
		S0.M = await newAgent(`${S0.prefix}mg`, REAL, { project: null, model: MODEL, login: true, profile: "manager" });
		save();
	}
	const M = S0.M;
	const pm = await api("PATCH", `/api/acp/agents/${M.name}`, { accountConnectors: true });
	const mrow = q("SELECT profile, account_connectors FROM acp_agents WHERE name = ?", M.name)[0];
	const mgr = (await api("GET", "/api/acp/manager")).body;
	const cm = await newConv(mgr.spaceId, "k3");
	const tm = await turn(M, cm, TOOLS);
	const em = envOf(M.dir, CLAUDE);
	check("K3 Manager: the PATCH does not turn them on (refused or no-op); env false; the model sees none", mrow?.profile === "manager" && mrow.account_connectors === 0 && em.length > 0 && em.every((x) => x.ENABLE_CLAUDEAI_MCP_SERVERS === "false") && mcpNames(tm.text).length === 0, { patch: ev(pm), mrow, env: em, reply: short(tm.text, 300), log: tm.log });
};

await setup();
const order = ONLY.length ? ONLY : ["p1", "k1"];
for (const s of order) {
	ctx.scen = s;
	await C[s]().catch((e) => check("scenario crashed", false, e.stack));
}
console.log(`done: ${ctx.failures} failure(s)`);
process.exit(ctx.failures ? 1 : 0);
