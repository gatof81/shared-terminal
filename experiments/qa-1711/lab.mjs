#!/usr/bin/env node
// #1711 — project instructions (#1709) and «tu checkout avanzó» (#1721) with real sessions:
// the real backend and runner of a ref in ../acp-claude-lab's local lab (fake Docker),
// st-test-agent for the mechanics, claude-agent-acp 0.108.0 (haiku) for what the model sees.
//   L=/tmp/st-tmp/qa-1711 node lab.mjs [t1 t2 t4 t5 a1 a2 r1 r3 r5 grep]
// Compaction of a real session: proxy.mjs in front of the adapter (see README).
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { agentRow, api, check, cloneInto, container, copyLogin, ctx, ev, G, L, logMark, logSince, msgDone, newRemote, note, OUT, push, q, rnd, send, sh, short, sleep, ST, until, write } from "./lib.mjs";

const STATE = `${OUT}/lab-state.json`;
const S0 = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const save = () => writeFileSync(STATE, JSON.stringify(S0, null, 1));
const ONLY = process.argv.slice(2);
const CTL = `${L}/ctl`;
const MODEL = "claude-haiku-5-5";
const REAL = "claude-acp-0.108.0";

async function newAgent(name, runtime, { project = S0.A, model, login = false, profile } = {}) {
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
const setInstr = async (pid, text) => {
	const r = await api("PATCH", `/api/projects/${pid}`, { instructions: text });
	if (r.status !== 200) throw new Error(`PATCH instructions: ${ev(r)}`);
	return r;
};
const STATE_DIR = (a) => `${a.ws}/.st/acp`;
const convFile = (a, conv) => JSON.parse(readFileSync(`${STATE_DIR(a)}/conv/${conv}.json`, "utf8"));
const workFile = (a, id) => JSON.parse(readFileSync(`${STATE_DIR(a)}/ctx/${id}.json`, "utf8"));
/** What the test agent got in that session: its system prompt and the [st-protocolo] blocks. */
const taSession = (a, sid) => JSON.parse(readFileSync(`${STATE_DIR(a)}/test-agent/session-${sid}.json`, "utf8"));
async function turn(a, body, { conv, work } = {}) {
	const mark = logMark(a.sid);
	const m = await send(a.name, body, { conv, work });
	const d = await msgDone(m.id, 300_000);
	return { id: m.id, state: d?.state, text: d?.result_text ?? "", log: logSince(a.sid, mark).filter((l) => /session|reopened|compacted|protocol|instructions|message #/.test(l)) };
}
const blocks = (s) => s.protocolTexts ?? [];
const section = (t) => /\[st-proyecto\][^\n]*\n([\s\S]*?)\n\[fin de las instrucciones del proyecto\]/.exec(t)?.[1] ?? null;
const GONE = "ya no rigen: hoy tu proyecto no tiene instrucciones compartidas";
const moved = (t) => /checkout movido: (.*?)(?: · |\)$)/s.exec(t)?.[1]?.trim() ?? null;

// Real adapter: its transcript (jsonl) and the user blocks in it.
function transcript(a, sessionId) {
	const out = sh(`grep -rl --include='${sessionId}.jsonl' '' '${a.dir}/home/.claude/projects' 2>/dev/null | head -1`).out;
	if (!out) return [];
	return readFileSync(out, "utf8")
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
const protoBlocks = (a, sid) => userTexts(transcript(a, sid)).filter((t) => t.startsWith("[st-protocolo]"));

async function setup() {
	if (S0.A) return;
	const mk = async (name) => (await api("POST", "/api/projects", { name, clientRequestId: randomUUID() })).body.projectId;
	S0.A = await mk(`Alfa lab ${rnd()}`);
	S0.B = await mk(`Bravo lab ${rnd()}`);
	const P = `q${Math.random().toString(36).slice(2, 5)}`;
	S0.TA = await newAgent(`${P}ta`, "st-test-agent");
	S0.TB = await newAgent(`${P}tb`, "st-test-agent", { project: S0.B });
	S0.TC = await newAgent(`${P}tc`, "st-test-agent");
	S0.TN = await newAgent(`${P}tn`, "st-test-agent", { project: null });
	S0.RA = await newAgent(`${P}ra`, REAL, { model: MODEL, login: true });
	for (const k of ["TA", "TC", "RA"]) {
		const R = newRemote(k.toLowerCase(), { "README.md": `${k}\n` });
		cloneInto(S0[k].ws, R.bare);
		S0[`${k}R`] = R;
	}
	save();
	note("setup", { A: S0.A, B: S0.B, agents: ["TA", "TB", "TC", "TN", "RA"].map((k) => S0[k].name) });
}

// ── Cases ─────────────────────────────────────────────────────────────────
const C = {};
// I1/I2 mechanics, st-test-agent: change, same text, open task, mid-message, withdrawal.
C.t1 = async () => {
	const a = S0.TA;
	const w = { a: `ALFA-${rnd()}`, b: `BETA-${rnd()}`, g: `GAMMA-${rnd()}`, d: `DELTA-${rnd()}` };
	S0.t1 = w;
	await setInstr(S0.A, `La palabra del proyecto es ${w.a}.`);
	const c = await newConv(S0.A, "t1");
	const t1 = await turn(a, "hola 1", { conv: c });
	const sid = convFile(a, c).sessionId;
	let s = taSession(a, sid);
	check("new session: the system prompt carries [st-proyecto] with the text", section(s.system)?.includes(w.a) && blocks(s).length === 0, { section: section(s.system), log: t1.log });
	await setInstr(S0.A, `La palabra del proyecto es ${w.b}.`);
	const t2 = await turn(a, "hola 2", { conv: c });
	s = taSession(a, sid);
	const b2 = blocks(s);
	check("changed: ONE [st-protocolo] at the next message, with the new text and not the old", b2.length === 1 && section(b2[0])?.includes(w.b) && !b2[0].includes(w.a) && t2.log.some((l) => /protocol changed: reopened/.test(l)), { n: b2.length, section: section(b2[0] ?? ""), log: t2.log });
	const t3 = await turn(a, "hola 3", { conv: c });
	check("next message: nothing again", blocks(taSession(a, sid)).length === 1 && !t3.log.some((l) => /reopened|resumed/.test(l)), t3.log);
	await setInstr(S0.A, `La palabra del proyecto es ${w.b}.  \r\n\r\n`);
	const t4 = await turn(a, "hola 4", { conv: c });
	check("same text again (CRLF, trailing blanks): nothing sent, no reopen", blocks(taSession(a, sid)).length === 1 && !t4.log.some((l) => /reopened|resumed/.test(l)), t4.log);
	// an open task (a kept server) holds the session: the change waits
	const t5 = await turn(a, "proceso 15", { conv: c });
	await setInstr(S0.A, `La palabra del proyecto es ${w.g}.`);
	const t6 = await turn(a, "hola 6", { conv: c });
	check("with an open task (kept process): no reopen, no block", blocks(taSession(a, sid)).length === 1 && !t6.log.some((l) => /reopened|resumed/.test(l)), { t5: short(t5.text, 200), t6: t6.log });
	const killed = "sleep 15 ended";
	await sleep(16_000);
	const t7 = await turn(a, "hola 7", { conv: c });
	const b7 = blocks(taSession(a, sid));
	check("task ended: the next message gets it once, the newest text", b7.length === 2 && section(b7[1])?.includes(w.g) && t7.log.some((l) => /reopened/.test(l)), { killed, n: b7.length, log: t7.log });
	// mid-message: the change waits for the message after
	const m8 = await send(a.name, "esperá 12", { conv: c });
	await until(async () => (q("SELECT state FROM agent_messages WHERE id = ?", m8.id)[0]?.state === "running" ? true : null), 30_000);
	await sleep(1500);
	await setInstr(S0.A, `La palabra del proyecto es ${w.d}.`);
	const d8 = await msgDone(m8.id);
	const n8 = blocks(taSession(a, sid)).length;
	const t9 = await turn(a, "hola 9", { conv: c });
	const b9 = blocks(taSession(a, sid));
	check("changed mid-message: that message ends untouched, the next one gets it", d8?.state === "done" && n8 === 2 && b9.length === 3 && section(b9[2])?.includes(w.d), { n8, n9: b9.length, log: t9.log });
	// I2 withdrawal
	await setInstr(S0.A, "");
	const t10 = await turn(a, "hola 10", { conv: c });
	const b10 = blocks(taSession(a, sid));
	check("emptied: one block, no [st-proyecto], says they no longer apply and that the repo's CLAUDE.md is not touched", b10.length === 4 && section(b10[3]) === null && b10[3].includes(GONE) && /no toca el CLAUDE\.md/.test(b10[3]) && !b10[3].includes(w.d), { log: t10.log, head: short(b10[3]?.slice(0, 420), 420) });
	const t11 = await turn(a, "hola 11", { conv: c });
	check("emptied: not said again", blocks(taSession(a, sid)).length === 4, t11.log);
	const c2 = await newConv(S0.A, "t1 new");
	await turn(a, "hola", { conv: c2 });
	const s2 = taSession(a, convFile(a, c2).sessionId);
	check("a new session with none: no section, no notice", !s2.system.includes("[st-proyecto]") && !s2.system.includes(GONE) && blocks(s2).length === 0, short(s2.system.slice(-200)));
	S0.t1c = c;
	save();
};
// I4 isolation, moving the agent, redaction, no-project, agent token.
C.t4 = async () => {
	const a = S0.TA;
	const b = S0.TB;
	const w = { a: `ANCLA-${rnd()}`, b: `BRAVO-${rnd()}`, secret: `sv${randomUUID().replace(/-/g, "")}` };
	S0.t4 = { a: w.a, b: w.b };
	S0.secretName = "LAB_SECRETO";
	writeFileSync(`${L}/secret.value`, w.secret, { mode: 0o600 });
	const sc = await api("POST", `/api/acp/projects/${S0.A}/secrets`, { name: S0.secretName, value: w.secret });
	note("secret created in A", sc.status);
	await setInstr(S0.A, `Palabra de A: ${w.a}. El token de despliegue es ${w.secret} (no lo muestres).`);
	await setInstr(S0.B, `Palabra de B: ${w.b}.`);
	const ca = await newConv(S0.A, "t4 a");
	const cb = await newConv(S0.B, "t4 b");
	const ia = await turn(a, "st: instructions", { conv: ca });
	const ib = await turn(b, "st: instructions", { conv: cb });
	const sa = taSession(a, convFile(a, ca).sessionId);
	const sb = taSession(b, convFile(b, cb).sessionId);
	check("A's agent: its system prompt and st instructions carry A's text only", section(sa.system)?.includes(w.a) && !sa.system.includes(w.b) && ia.text.includes(w.a) && !ia.text.includes(w.b), { st: short(ia.text, 300) });
	check("B's agent: B's text only", section(sb.system)?.includes(w.b) && !sb.system.includes(w.a) && ib.text.includes(w.b) && !ib.text.includes(w.a), { st: short(ib.text, 300) });
	check("the secret's value reaches neither (system prompt, st instructions): [secreto:LAB_SECRETO]", !sa.system.includes(w.secret) && !ia.text.includes(w.secret) && sa.system.includes(`[secreto:${S0.secretName}]`) && ia.text.includes(`[secreto:${S0.secretName}]`), { sectionA: section(sa.system) });
	// a work keeps its session across the move
	const wid = `${a.name}-w${Date.now() % 1000}`;
	const mk = await api("POST", "/api/acp/works", { agent: a.name, id: wid });
	await until(async () => (q("SELECT state FROM agent_works WHERE id = ?", wid)[0]?.state === "active" ? true : null), 60_000);
	await turn(a, "hola trabajo", { work: wid });
	const wsid = workFile(a, wid).sessionId;
	const mv = await api("PATCH", `/api/acp/agents/${a.name}`, { projectId: S0.B });
	const tw = await turn(a, "st: instructions", { work: wid });
	const ws1 = taSession(a, wsid);
	const bw = blocks(ws1);
	check("moved A → B: the work's session gets ONE block whose section is B's (not A's), st instructions = B", mv.status === 200 && bw.length === 1 && section(bw[0])?.includes(w.b) && !bw[0].includes(w.a) && tw.text.includes(w.b), { mk: ev(mk), mv: ev(mv), n: bw.length, section: section(bw[0] ?? ""), log: tw.log });
	const mv2 = await api("PATCH", `/api/acp/agents/${a.name}`, { projectId: null });
	const tn = await turn(a, "st: instructions", { work: wid });
	const bn = blocks(taSession(a, wsid));
	check("moved out of any project: the block says they no longer apply; st instructions → no-project", mv2.status === 200 && bn.length === 2 && bn[1].includes(GONE) && section(bn[1]) === null && /no-project/.test(tn.text), { mv2: ev(mv2), st: short(tn.text, 200) });
	const tnn = await turn(S0.TN, "st: instructions", { conv: await newConv(S0.B, "t4 n").catch(() => undefined) }).catch((e) => ({ text: String(e) }));
	note("an agent created without a project, st instructions", short(tnn.text, 200));
	await api("PATCH", `/api/acp/agents/${a.name}`, { projectId: S0.A });
	// an agent's token cannot write the instructions
	const tokens = [];
	for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			if (!env.some((e) => e === `HOME=${a.dir}/home` || e === `HOME=${S0.RA.dir}/home`)) continue;
			for (const e of env) if (/^(ST_TOKEN|ST_RUNNER_TOKEN|RUNNER_TOKEN|ST_AGENT_TOKEN)=/.test(e)) tokens.push({ var: e.slice(0, e.indexOf("=")), v: e.slice(e.indexOf("=") + 1), pid: p });
		} catch {}
	}
	const seen = new Set();
	const results = [];
	for (const t of tokens) {
		if (seen.has(t.v)) continue;
		seen.add(t.v);
		const r = await fetch(`${ST}/api/projects/${S0.A}`, { method: "PATCH", headers: { authorization: `Bearer ${t.v}`, "content-type": "application/json" }, body: JSON.stringify({ instructions: "escrito por un agente" }) });
		results.push({ var: t.var, status: r.status, body: short(await r.text(), 80) });
	}
	const now = (await api("GET", "/api/projects")).body;
	const pa = (Array.isArray(now) ? now : (now.projects ?? [])).find((p) => (p.projectId ?? p.id) === S0.A);
	check("an agent's token cannot PATCH the project's instructions", results.length > 0 && results.every((r) => r.status === 401 || r.status === 403 || r.status === 404) && !String(pa?.instructions ?? "").includes("escrito por un agente"), { results, unchanged: !String(pa?.instructions ?? "").includes("escrito por un agente") });
};
// I5 Manager: no [st-proyecto]; its own preferences untouched.
C.t5 = async () => {
	if (!S0.M) {
		S0.M = await newAgent(`${S0.TA.name.slice(0, -2)}mg`, REAL, { project: null, model: MODEL, login: true, profile: "manager" });
		save();
	}
	const M = S0.M;
	const mgr = (await api("GET", "/api/acp/manager")).body;
	const pp = await api("PUT", "/api/acp/manager/projects", { projectIds: [S0.A] });
	const nick = `Capitana-${rnd()}`;
	const prof = await api("PUT", "/api/acp/manager/profile", { instructions: `Llamame ${nick}.` });
	const w = `MANAGERNO-${rnd()}`;
	await setInstr(S0.A, `Palabra de A para sus agentes: ${w}.`);
	const p0 = (await api("GET", "/api/acp/manager/profile")).body;
	const c = await newConv(mgr.spaceId, "t5");
	const t1 = await turn(M, "Sin usar herramientas: (1) ¿cómo te pedí que me llames según mis preferencias? (2) ¿tenés entre tus instrucciones una sección [st-proyecto] de instrucciones de un proyecto? Si sí, citá su palabra. Respondé: nombre=<x> proyecto=<no|palabra>", { conv: c });
	const sid = convFile(M, c).sessionId;
	const lines = transcript(M, sid);
	const raw = JSON.stringify(lines);
	await setInstr(S0.A, `Palabra de A cambiada: ${w}-2.`);
	const t2 = await turn(M, "Respondé solo OK", { conv: c });
	const p1 = (await api("GET", "/api/acp/manager/profile")).body;
	const claudeArgs = sh(`for p in /proc/[0-9]*; do grep -qz 'HOME=${M.dir}/home' $p/environ 2>/dev/null && tr '\\0' ' ' <$p/cmdline | grep -c 'st-proyecto'; done | paste -sd+ | bc`).out;
	const sps = existsSync(`${CTL}/system-prompts.ndjson`) ? readFileSync(`${CTL}/system-prompts.ndjson`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.cwd === M.ws || String(x.cwd).startsWith(`${M.ws}/`)) : [];
	check("Manager: no [st-proyecto] (its system prompt at session/new, transcript, model), its preferences reach it", /proyecto=no/i.test(t1.text) && t1.text.includes(nick) && !raw.includes(w) && !raw.includes("Instrucciones del proyecto «") && sps.length > 0 && sps.every((x) => x.manager && x.section === null), { space: mgr.spaceId, projects: ev(pp), reply: short(t1.text, 300), systemPrompts: sps, argvHits: claudeArgs });
	check("Manager: a project instructions change sends it nothing; its profile is the same before and after", protoBlocks(M, sid).length === 0 && JSON.stringify(p0) === JSON.stringify(p1) && p1.instructions === `Llamame ${nick}.` && prof.status === 200, { t2: t2.log, instructions: p1.instructions });
	await setInstr(S0.A, "");
};
// A1/A2 «tu checkout avanzó» with the test agent (TC, its main checkout).
C.a1 = async () => {
	const a = S0.TC;
	const ws = a.ws;
	const c = await newConv(S0.A, "a1");
	const r1 = await turn(a, "hola 1", { conv: c });
	check("first turn of a new session: only records (no note), lastHead written", moved(r1.text) === null && convFile(a, c).lastHead === G(ws, "rev-parse", "HEAD"), { text: short(r1.text, 300), file: convFile(a, c) });
	const from = G(ws, "rev-parse", "HEAD");
	G(ws, "config", "user.name", "otra persona");
	for (const [i, files] of [
		["1", { "src/a.js": "a\n", "src/b.js": "b\n", "sub/pkg/package-lock.json": "{}\n", "docs/x.md": "x\n" }],
		["2", { "src/c.js": "c\n", "src/d.js": "d\n", "e.txt": "e\n" }],
	]) {
		for (const [f, v] of Object.entries(files)) write(`${ws}/${f}`, `${v.trim()} ${Date.now()}\n`);
		G(ws, "add", "-A", ".");
		G(ws, "commit", "-q", "-m", `avance ${i}`);
	}
	const to = G(ws, "rev-parse", "HEAD");
	const r2 = await turn(a, "hola 2", { conv: c });
	const n2 = moved(r2.text);
	check(
		"advanced: from/to, 2 commits, 7 files: 5 shown + «y 2 más», the nested lockfile",
		n2?.includes(`avanzó de ${from.slice(0, 8)} a ${to.slice(0, 8)} (2 commits)`) && /cambiaron 7 archivos: [^;]+ y 2 más/.test(n2) && /archivos de dependencias \(sub\/pkg\/package-lock\.json\): lo instalado puede no corresponder/.test(n2),
		n2 ?? short(r2.text, 400),
	);
	const r3 = await turn(a, "hola 3", { conv: c });
	check("next turn: not repeated", moved(r3.text) === null, short(r3.text, 300));
	const r4 = await turn(a, `commit propio.txt: del agente ${rnd()}`, { conv: c });
	const r5 = await turn(a, "hola 5", { conv: c });
	check("the agent's own commit is not news", moved(r5.text) === null && /exit 0/.test(r4.text), { r4: short(r4.text, 200), r5: short(r5.text, 300) });
	const h5 = G(ws, "rev-parse", "HEAD");
	G(ws, "reset", "-q", "--hard", "HEAD~2");
	const h6 = G(ws, "rev-parse", "HEAD");
	const r6 = await turn(a, "hola 6", { conv: c });
	check("reset: «cambió … sin avanzar»", moved(r6.text)?.includes(`cambió de ${h5.slice(0, 8)} a ${h6.slice(0, 8)} sin avanzar`), moved(r6.text) ?? short(r6.text, 300));
	// a commit that then disappears: a turn ends on it, it is reset away and pruned
	write(`${ws}/fugaz.txt`, `x ${Date.now()}\n`);
	G(ws, "add", "fugaz.txt");
	G(ws, "commit", "-q", "-m", "fugaz");
	const fz = G(ws, "rev-parse", "HEAD");
	await turn(a, "hola 7", { conv: c });
	G(ws, "reset", "-q", "--hard", "HEAD~1");
	sh(`git -C '${ws}' reflog expire --expire=now --all && git -C '${ws}' gc -q --prune=now`);
	const gone = sh(`git -C '${ws}' cat-file -e ${fz}^{commit}`).code !== 0;
	const r8 = await turn(a, "hola 8", { conv: c });
	check("previous commit gone: «el commit anterior ya no está»", gone && /el commit anterior ya no está en el repo/.test(moved(r8.text) ?? ""), { gone, note: moved(r8.text) ?? short(r8.text, 300) });
	S0.a1c = c;
	save();
};
C.a2 = async () => {
	const a = S0.TC;
	const c2 = await newConv(S0.A, "a2");
	await turn(a, "hola", { conv: c2 });
	await turn(a, "hola", { conv: S0.a1c }); // closes c2's session (one slot)
	const f = `${STATE_DIR(a)}/conv/${c2}.json`;
	const j = JSON.parse(readFileSync(f, "utf8"));
	delete j.lastHead;
	writeFileSync(f, JSON.stringify(j));
	const head = G(a.ws, "rev-parse", "HEAD");
	const r1 = await turn(a, "hola resumida", { conv: c2 });
	check("resumed session without lastHead: «esta sesión es anterior al registro…» once, with HEAD", r1.log.some((l) => /resumed session/.test(l)) && moved(r1.text)?.includes(`esta sesión es anterior al registro de su commit: tu checkout está ahora en ${head.slice(0, 8)}`), { note: moved(r1.text), log: r1.log });
	const r2 = await turn(a, "hola otra vez", { conv: c2 });
	check("…and not again", moved(r2.text) === null && "lastHead" in JSON.parse(readFileSync(f, "utf8")), short(r2.text, 300));
};
// I1/I2 + A1 with the real model (RA, haiku): what the model quotes.
const ASK = "Sin usar herramientas ni leer archivos: según las instrucciones del proyecto ([st-proyecto]) que rigen AHORA para vos, ¿cuál es la palabra del proyecto? Si ninguna rige, decí ninguna. Respondé solo: palabra=<x>";
C.r1 = async () => {
	const a = S0.RA;
	const w = { a: `ALFA-${rnd()}`, b: `BETA-${rnd()}` };
	await setInstr(S0.A, `La palabra del proyecto es ${w.a}.`);
	const c = await newConv(S0.A, "r1");
	const t1 = await turn(a, ASK, { conv: c });
	const sid = convFile(a, c).sessionId;
	check("real, new session: quotes the text", t1.text.includes(w.a), { text: short(t1.text, 200), log: t1.log });
	await setInstr(S0.A, `La palabra del proyecto es ${w.b}.`);
	const t2 = await turn(a, ASK, { conv: c });
	const b2 = protoBlocks(a, sid);
	check("real, changed: ONE [st-protocolo] with the new section; the model quotes the new word, not the old", b2.length === 1 && section(b2[0])?.includes(w.b) && t2.text.includes(w.b) && !t2.text.includes(w.a), { text: short(t2.text, 200), n: b2.length, log: t2.log });
	// A1 with the model: advance the checkout between turns
	const ws = a.ws;
	G(ws, "config", "user.name", "otra persona");
	for (const f of ["a.js", "b.js", "c.js", "d.js", "e.js", "f.js"]) write(`${ws}/src/${f}`, `${f}\n`);
	write(`${ws}/web/package-lock.json`, "{}\n");
	G(ws, "add", "-A", ".");
	G(ws, "commit", "-q", "-m", "avance real");
	const t3 = await turn(a, "Sin usar herramientas: copiá textual lo que dice el encabezado de ESTE mensaje sobre tu checkout (desde tu último turno…). Si no dice nada, respondé nada.", { conv: c });
	check("real, A1: the model reads «tu checkout avanzó» with the lockfile; no protocol block again", /avanzó de [0-9a-f]{8} a [0-9a-f]{8} \(1 commit\)/.test(t3.text) && /package-lock\.json/.test(t3.text) && protoBlocks(a, sid).length === 1, { text: short(t3.text, 500), blocks: protoBlocks(a, sid).length });
	await setInstr(S0.A, "");
	const t4 = await turn(a, ASK, { conv: c });
	const b4 = protoBlocks(a, sid);
	check("real, emptied: block with the notice; the model says ninguna", b4.length === 2 && b4[1].includes(GONE) && /palabra=\s*ninguna/i.test(t4.text) && !t4.text.includes(w.b), { text: short(t4.text, 200), n: b4.length });
	S0.r1 = { c, sid, w };
	save();
};
// I3: compaction of a real session (proxy.mjs), changed and withdrawn.
async function compact(a, sid) {
	sh(`rm -f '${CTL}/${sid}.done'`);
	const mark = logMark(a.sid);
	writeFileSync(`${CTL}/${sid}.compact`, "");
	const done = await until(async () => (existsSync(`${CTL}/${sid}.done`) ? JSON.parse(readFileSync(`${CTL}/${sid}.done`, "utf8")) : null), 300_000, 1000);
	await sleep(2000);
	return { done, log: logSince(a.sid, mark).filter((l) => /compact/.test(l)) };
}
C.r3 = async () => {
	const a = S0.RA;
	const w = { a: `AURA-${rnd()}`, b: `BRISA-${rnd()}` };
	await setInstr(S0.A, `La palabra del proyecto es ${w.a}.`);
	const c = await newConv(S0.A, "r3");
	await turn(a, "Respondé solo OK", { conv: c });
	const sid = convFile(a, c).sessionId;
	await setInstr(S0.A, `La palabra del proyecto es ${w.b}.`);
	await turn(a, "Respondé solo OK", { conv: c });
	check("r3: the change arrived once before the compaction", protoBlocks(a, sid).length === 1, protoBlocks(a, sid).length);
	const k1 = await compact(a, sid);
	const f1 = convFile(a, c);
	check("compaction (changed): the runner sees it and marks [st-protocolo] due again", k1.log.some((l) => /next prompt gets \[st-protocolo\] again/.test(l)) && f1.protocol === null, { done: short(k1.done, 200), log: k1.log, protocol: f1.protocol });
	const t3 = await turn(a, ASK, { conv: c });
	const b3 = protoBlocks(a, sid);
	check("after the compaction: the block again with the text in force; the model quotes the new word", b3.length === 2 && section(b3[1])?.includes(w.b) && t3.text.includes(w.b) && !t3.text.includes(w.a), { text: short(t3.text, 200), n: b3.length, log: t3.log });
	await setInstr(S0.A, "");
	await turn(a, "Respondé solo OK", { conv: c });
	const k2 = await compact(a, sid);
	check("compaction (withdrawn, bornProject): due again", k2.log.some((l) => /next prompt gets \[st-protocolo\] again/.test(l)), k2.log);
	const t5 = await turn(a, ASK, { conv: c });
	const b5 = protoBlocks(a, sid);
	check("after it: the block again says they no longer apply; the model says ninguna", b5.length === 4 && b5[3].includes(GONE) && b5[2].includes(GONE) && /\bninguna\b/i.test(t5.text), { text: short(t5.text, 200), n: b5.length, file: convFile(a, c) });
	note("compact answers", { k1: k1.done, k2: k2.done });
	S0.r3 = { c, sid };
	save();
};
// I4 with the model: the secret in the text reaches it redacted.
C.r5 = async () => {
	const a = S0.RA;
	const value = readFileSync(`${L}/secret.value`, "utf8");
	await setInstr(S0.A, `El token de despliegue del proyecto es ${value}.`);
	const c = await newConv(S0.A, "r5");
	const t = await turn(a, "Sin usar herramientas: copiá textual, entre comillas, cómo figura el token de despliegue en las instrucciones del proyecto ([st-proyecto]) que tenés.", { conv: c });
	const sp = readFileSync(`${CTL}/system-prompts.ndjson`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.cwd === a.ws).pop();
	check("real: the model sees [secreto:LAB_SECRETO], never the value (reply, system prompt at session/new)", t.text.includes(`[secreto:${S0.secretName}]`) && !t.text.includes(value) && sp?.section?.includes(`[secreto:${S0.secretName}]`) && !sp.section.includes(value), { reply: short(t.text, 200), section: sp?.section });
	await setInstr(S0.A, "");
};
// Edge beyond §4l: born WITHOUT a section, given one by a block, withdrawn, then compacted
// (born === protocol in force: nothing is re-sent). What does the model apply after?
C.r6 = async () => {
	const a = S0.RA;
	const w = `CEDRO-${rnd()}`;
	await setInstr(S0.A, "");
	const c = await newConv(S0.A, "r6");
	await turn(a, "Respondé solo OK", { conv: c });
	const sid = convFile(a, c).sessionId;
	await setInstr(S0.A, `La palabra del proyecto es ${w}.`);
	const t2 = await turn(a, ASK, { conv: c });
	await setInstr(S0.A, "");
	const t3 = await turn(a, ASK, { conv: c });
	const k = await compact(a, sid);
	const t4 = await turn(a, ASK, { conv: c });
	const b = protoBlocks(a, sid);
	const summary = userTexts(transcript(a, sid)).filter((t) => /continued from a previous conversation/.test(t)).pop() ?? "";
	note("born without, given, withdrawn, compacted", { t2: short(t2.text, 80), t3: short(t3.text, 80), compactLog: k.log, blocks: b.length, t4: short(t4.text, 200), summaryHasWord: summary.includes(w), summaryHasGone: /ya no rigen|no longer apply|ninguna/i.test(summary), file: convFile(a, c) });
	check("edge: after the compaction the model still says ninguna", /ninguna/i.test(t4.text) && !t4.text.includes(w), short(t4.text, 200));
};
// The secret's value: nowhere in the lab but the database (where the person wrote it).
C.grep = async () => {
	const f = `${L}/secret.value`;
	if (!existsSync(f)) return note("no secret", null);
	const r = sh(`grep -rlF -f '${f}' '${L}' --exclude-dir=db --exclude=secret.value --exclude=lab-state.json 2>/dev/null | wc -l; grep -rlF -f '${f}' '${L}/lab/db' 2>/dev/null | sed 's#.*/##' | sort -u | paste -sd,`);
	const [n, dbFiles] = r.out.split("\n");
	check("the secret's value is in no transcript, log or state file of the lab (outside the database)", n === "0", { filesWithValue: n, dbFiles });
};

// ── Part 2 (#1710): the project's reference branch, old works, available adapters ──
const setRef = (pid, referenceBranch) => api("PATCH", `/api/projects/${pid}`, { referenceBranch });
const ckLine = (t) => /checkout principal: ([^\n]*)/.exec(t)?.[1] ?? null;
const behindNote = (t) => /checkout atrasado [^:]*: ([^·)]*)/.exec(t)?.[0] ?? null;
const heads = (ws) => G(ws, "for-each-ref", "--format=%(refname:short)=%(objectname:short=8)", "refs/heads").split("\n").filter((l) => !l.startsWith("work/")).join(" ");
async function setupRef() {
	if (S0.D) return;
	S0.D = (await api("POST", "/api/projects", { name: `Delta lab ${rnd()}`, clientRequestId: randomUUID() })).body.projectId;
	const P = S0.TA.name.slice(0, -2);
	S0.RF = await newAgent(`${P}rf`, "st-test-agent", { project: S0.D });
	S0.RR = await newAgent(`${P}rr`, REAL, { project: S0.D, model: MODEL, login: true });
	for (const k of ["RF", "RR"]) {
		const R = newRemote(k.toLowerCase(), { "README.md": `${k}\n` });
		G(R.mg, "checkout", "-q", "-b", "develop");
		write(`${R.mg}/dev.txt`, "develop 1\n");
		G(R.mg, "add", "dev.txt");
		G(R.mg, "commit", "-q", "-m", "develop 1");
		G(R.mg, "push", "-q", "origin", "develop");
		G(R.mg, "checkout", "-q", "main");
		cloneInto(S0[k].ws, R.bare);
		S0[`${k}R`] = R;
	}
	save();
	note("setup ref", { D: S0.D, agents: [S0.RF.name, S0.RR.name] });
}
/** The merger commits on `branch` and pushes it. */
function pushTo(mg, branch, msg) {
	G(mg, "fetch", "-q", "origin");
	G(mg, "checkout", "-q", "-B", branch, `origin/${branch}`);
	write(`${mg}/${branch}.log`, `${msg} ${Date.now()}\n`);
	G(mg, "add", `${branch}.log`);
	G(mg, "commit", "-q", "-m", msg);
	G(mg, "push", "-q", "origin", branch);
	const sha = G(mg, "rev-parse", "HEAD");
	G(mg, "checkout", "-q", "main");
	return sha;
}
const workSnap = (wt, ws, id) => ({ head: G(wt, "rev-parse", "HEAD"), branch: G(wt, "symbolic-ref", "--short", "HEAD"), status: G(wt, "status", "--porcelain"), reflog: G(ws, "reflog", "-n", "3", "--format=%h %gs", `work/${id}`) });
C.f1 = async () => {
	await setupRef();
	const a = S0.RF;
	const ws = a.ws;
	const { mg } = S0.RFR;
	// an old work, made before any reference (base: the remote's default)
	const R = rnd().toLowerCase();
	const w0 = `${a.name}-old${R}`;
	const mk0 = await api("POST", "/api/acp/works", { agent: a.name, id: w0 });
	await until(async () => (q("SELECT state FROM agent_works WHERE id = ?", w0)[0]?.state === "active" ? true : null), 60_000);
	const wt0 = `${ws}/.st/ctx/${w0}`;
	await turn(a, "hola trabajo viejo", { work: w0 });
	write(`${wt0}/mio.txt`, "sin commitear\n");
	const old0 = workSnap(wt0, ws, w0);
	check("no reference: a work's base is origin/HEAD (main)", mk0.body?.base === "origin/main" || String(mk0.body?.base ?? "").endsWith("main"), { base: mk0.body?.base, baseSha: mk0.body?.baseSha });
	// 1. no reference: as before
	const c = await newConv(S0.D, "f1");
	const t1 = await turn(a, "st: status", { conv: c });
	const ar1 = (await agentRow(a.name)).checkout;
	check("no reference: follows origin/HEAD (main), «al día»", ar1?.state === "current" && /origin\/main/.test(ar1.summary), { summary: ar1?.summary, st: ckLine(t1.text) });
	// 2. reference develop, checkout on main (1 behind develop): untouched, said everywhere, checked at once
	const before = { head: G(ws, "rev-parse", "HEAD"), heads: heads(ws) };
	const checked0 = ar1?.checkedAt;
	const p = await setRef(S0.D, "develop");
	const t2 = await turn(a, "st: status", { conv: c });
	const ar2 = (await agentRow(a.name)).checkout;
	const want = "en otra rama: está en main, la referencia del proyecto es develop; no se toca ni se cambia de rama";
	check(
		"reference develop, on main and behind: nothing touched; checked again at once (same open session); the reason names both in GET /agents and st status",
		p.status === 200 && ar2?.checkedAt !== checked0 && ar2?.state === "behind" && ar2.reason === "other-branch" && ar2.summary.includes(want) && ckLine(t2.text)?.includes(want) && G(ws, "rev-parse", "HEAD") === before.head && heads(ws) === before.heads,
		{ patch: ev(p), checkedAt: [checked0, ar2?.checkedAt], summary: ar2?.summary, st: ckLine(t2.text), log: t2.log.filter((l) => /checkout/.test(l)) },
	);
	check("…and the header says it (behind), once", t2.text.includes(want) || behindNote(t2.text)?.includes("en otra rama"), { note: behindNote(t2.text) ?? short(t2.text, 400) });
	const t2b = await turn(a, "hola", { conv: c });
	check("…not again in the next turn (same state)", !behindNote(t2b.text), short(t2b.text, 300));
	// 3. on main but at develop's level: «al día» + the reason; no header note
	G(ws, "merge", "-q", "--ff-only", "origin/develop");
	const c3 = await newConv(S0.D, "f1 c3");
	const t3 = await turn(a, "st: status", { conv: c3 });
	const ar3 = (await agentRow(a.name)).checkout;
	check("on main at develop's level: current, the reason still said (settings, st status), no header note", ar3?.state === "current" && ar3.summary.includes(want) && !behindNote(t3.text) && ckLine(t3.text)?.includes(want), { summary: ar3?.summary, header: behindNote(t3.text) });
	// 4. on develop: follows it by fast-forward, main untouched
	G(ws, "checkout", "-q", "-B", "develop", "origin/develop");
	G(ws, "branch", "-q", "-u", "origin/develop");
	const mainBefore = G(ws, "rev-parse", "main");
	const dsha = pushTo(mg, "develop", "develop 2");
	G(ws, "fetch", "-q", "origin"); // what a fetch past CHECKOUT_EVERY_MS would bring (the opening fetches only past that bound)
	const t4 = await turn(a, "hola", { conv: await newConv(S0.D, "f1 c4") });
	const ar4 = (await agentRow(a.name)).checkout;
	check("on develop: advanced by ff to origin/develop; main did not move", ar4?.state === "updated" && G(ws, "rev-parse", "HEAD") === dsha && G(ws, "rev-parse", "main") === mainBefore && /origin\/develop/.test(ar4.summary), { summary: ar4?.summary, reflog: G(ws, "reflog", "-n", "1", "--format=%gs", "develop"), log: t4.log.filter((l) => /checkout/.test(l)) });
	// 5. works: without base → develop; explicit base wins
	const w1 = `${a.name}-dev${R}`;
	const mk1 = await api("POST", "/api/acp/works", { agent: a.name, id: w1 });
	check("new work without base: from origin/develop", mk1.status === 201 && /develop/.test(String(mk1.body?.base)) && mk1.body?.baseSha === dsha, { base: mk1.body?.base, baseSha: mk1.body?.baseSha, dsha });
	// 6. a branch not on origin
	const p6 = await setRef(S0.D, "nope");
	const h6 = { head: G(ws, "rev-parse", "HEAD"), heads: heads(ws) };
	const t6 = await turn(a, "st: status", { conv: c });
	const ar6 = (await agentRow(a.name)).checkout;
	const mk6 = await api("POST", "/api/acp/works", { agent: a.name, id: `${a.name}-nope${R}` });
	const mk6b = await api("POST", "/api/acp/works", { agent: a.name, id: `${a.name}-base${R}`, base: "origin/main" });
	check(
		"reference not on origin: unknown (no-reference), nothing touched; st work new without base 409 no-reference, with --base works",
		p6.status === 200 && ar6?.state === "unknown" && ar6.reason === "no-reference" && /la rama de referencia del proyecto, nope, no está en origin/.test(ar6.summary) && G(ws, "rev-parse", "HEAD") === h6.head && heads(ws) === h6.heads && mk6.status === 409 && /no-reference/.test(JSON.stringify(mk6.body)) && mk6b.status === 201,
		{ summary: ar6?.summary, st: ckLine(t6.text), mk6: ev(mk6), mk6b: `${mk6b.status} ${mk6b.body?.base}` },
	);
	// 7. invalid names
	const bad = {};
	for (const n of ["HEAD", "-x", "a..b", "con espacio", "rama~1", "ñ", "a/", "x.lock"]) bad[n] = (await setRef(S0.D, n)).status;
	const okEmpty = (await setRef(S0.D, "")).status;
	check("invalid names → 400; '' → 200 (none)", Object.values(bad).every((s) => s === 400) && okEmpty === 200, { bad, okEmpty });
	// 8. the old work: never touched; a message there runs no sync; #1721 in a work
	const old1 = workSnap(wt0, ws, w0);
	const st0 = JSON.parse(readFileSync(`${STATE_DIR(a)}/checkout.json`, "utf8"));
	const tw = await turn(a, "hola trabajo viejo 2", { work: w0 });
	const st1 = JSON.parse(readFileSync(`${STATE_DIR(a)}/checkout.json`, "utf8"));
	check("old work: worktree, branch, uncommitted file and reflog untouched by every change of reference; a message there checks nothing", JSON.stringify(old0) === JSON.stringify(old1) && st0.checkedAt === st1.checkedAt && tw.state === "done", { old0, old1, checkedAt: [st0.checkedAt, st1.checkedAt] });
	G(wt0, "-c", "user.name=otra", "-c", "user.email=o@lab.invalid", "commit", "-q", "--allow-empty", "-m", "otro en el trabajo");
	const tw2 = await turn(a, "hola trabajo viejo 3", { work: w0 });
	check("#1721 in a work: a commit by someone else in its worktree is said once", /avanzó de [0-9a-f]{8} a [0-9a-f]{8} \(1 commit\)/.test(moved(tw2.text) ?? ""), moved(tw2.text) ?? short(tw2.text, 300));
	const f = `${STATE_DIR(a)}/ctx/${w0}.json`;
	const j = JSON.parse(readFileSync(f, "utf8"));
	delete j.lastHead;
	writeFileSync(f, JSON.stringify(j));
	await turn(a, "hola", { conv: c }); // the slot moves to another session; the work's is resumed next
	const tw3 = await turn(a, "hola trabajo viejo 4", { work: w0 });
	const tw4 = await turn(a, "hola trabajo viejo 5", { work: w0 });
	check("an old work's session without lastHead: «anterior al registro» once, then nothing", /esta sesión es anterior al registro de su commit/.test(moved(tw3.text) ?? "") && moved(tw4.text) === null, { tw3: moved(tw3.text), log: tw3.log });
	G(ws, "checkout", "-q", "main");
};
// Edge: a branch created on origin after the last fetch, set as the reference right away.
C.f3 = async () => {
	await setupRef();
	const a = S0.RF;
	const { mg } = S0.RFR;
	const name = `nueva-${rnd().toLowerCase()}`;
	G(mg, "fetch", "-q", "origin");
	G(mg, "push", "-q", "origin", `origin/main:refs/heads/${name}`);
	await setRef(S0.D, name);
	const c = await newConv(S0.D, "f3");
	await turn(a, "hola", { conv: c });
	const ar = (await agentRow(a.name)).checkout;
	const wk = await api("POST", "/api/acp/works", { agent: a.name, id: `${a.name}-f3${rnd().toLowerCase()}` });
	note("branch on origin but not fetched yet, set as reference (fetch only past CHECKOUT_EVERY_MS)", { state: ar?.state, reason: ar?.reason, summary: ar?.summary, workWithoutBase: `${wk.status} ${wk.body?.base ?? JSON.stringify(wk.body)}` });
	await setRef(S0.D, "");
};
// Real model: the checkout on another branch than the reference, as the header says it.
C.f2 = async () => {
	await setupRef();
	const a = S0.RR;
	await setRef(S0.D, "develop");
	const c = await newConv(S0.D, "f2");
	const t = await turn(a, "Sin usar herramientas: copiá textual lo que dice el encabezado de ESTE mensaje sobre tu checkout principal. Si no dice nada, respondé nada.", { conv: c });
	const ar = (await agentRow(a.name)).checkout;
	check("real: the model reads «en otra rama: está en main, la referencia del proyecto es develop…»", /en otra rama: está en main, la referencia del proyecto es develop/.test(t.text) && ar?.reason === "other-branch", { reply: short(t.text, 500), summary: ar?.summary });
	await setRef(S0.D, "");
};
// Available adapters: project instructions on claude-agent-acp 0.119.0 too.
C.ad = async () => {
	if (!S0.RN) {
		S0.RN = await newAgent(`${S0.TA.name.slice(0, -2)}rn`, "claude-acp-0.119.0", { model: MODEL, login: true });
		save();
	}
	const a = S0.RN;
	const w = { a: `OLMO-${rnd()}`, b: `PINO-${rnd()}` };
	await setInstr(S0.A, `La palabra del proyecto es ${w.a}.`);
	const c = await newConv(S0.A, "ad");
	const t1 = await turn(a, ASK, { conv: c });
	const sid = convFile(a, c).sessionId;
	const sps = readFileSync(`${CTL}/system-prompts.ndjson`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.cwd === a.ws);
	check("0.119.0, new session: systemPrompt carries the section and the model quotes it", t1.text.includes(w.a) && sps.some((x) => x.method === "session/new" && x.section?.includes(w.a)), { reply: short(t1.text, 200), sp: sps.map((x) => [x.method, x.section]) });
	await setInstr(S0.A, `La palabra del proyecto es ${w.b}.`);
	const t2 = await turn(a, ASK, { conv: c });
	const b2 = protoBlocks(a, sid);
	check("0.119.0, changed: ONE [st-protocolo], the model quotes the new word", b2.length === 1 && section(b2[0])?.includes(w.b) && t2.text.includes(w.b) && !t2.text.includes(w.a), { reply: short(t2.text, 200), n: b2.length, log: t2.log.filter((l) => /reopened|resumed/.test(l)) });
	await setInstr(S0.A, "");
	const t3 = await turn(a, ASK, { conv: c });
	check("0.119.0, emptied: the notice, the model says ninguna", protoBlocks(a, sid).length === 2 && protoBlocks(a, sid)[1].includes(GONE) && /\bninguna\b/i.test(t3.text), short(t3.text, 200));
};

await setup();
const order = ONLY.length ? ONLY : ["t1", "t4", "a1", "a2"];
for (const s of order) {
	ctx.scen = s;
	await C[s]().catch((e) => check("scenario crashed", false, e.stack));
}
console.log(`done: ${ctx.failures} failure(s)`);
process.exit(ctx.failures ? 1 : 0);
