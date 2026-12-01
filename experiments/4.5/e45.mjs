#!/usr/bin/env node
// End-to-end harness of Etapa 4.5 (#841, T6): behaviour, concurrency and recovery of the queue, through the
// HTTP API of a REAL Shared Terminal in the lab, with agents of the deterministic runtime `st-test-agent`.
// The scenarios and their thresholds are in README.md, written before any result.
//
//   ST=http://127.0.0.1:3161 MAX_RUNNING=6 RESTART="docker restart -t 30 e45-backend" \
//     CRASH="docker kill -s KILL e45-backend && docker start e45-backend" node e45.mjs [section…]
//   (lab.sh wires all that.)  Sections: see SECTIONS below; none = all but upgrade-*.
//
// The same file runs on the build before 4.5 and on integration/4.5. Every check is one of
//   inv   an invariant: must hold on both builds
//   new   what 4.5 adds: required on 4.5; before it, printed as BASE (the behaviour of today), never a failure
// A build is "4.5" when GET /agents carries parallelConversations. Exit 1 on any FAIL.
import { exec as execCb, execSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { analyse } from "./baseline.mjs";

const ST = process.env.ST ?? "http://127.0.0.1:3161";
const MAX_RUNNING = Number(process.env.MAX_RUNNING ?? 6);
const STATE = process.env.STATE ?? "./e45-state.json";
// ── Thresholds (README.md says why) ──
const T = {
	claimP99: 500, // ms from eligible-with-capacity to started
	claimMax: 3_000,
	avoidableShare: 0.01, // of the total wait of agents with parallel conversations
	inversion: 1_500, // a younger message may start at most this much before an older eligible one
	recovery: 90_000, // a recovery report exists and is done
	waitStale: 3_000, // «starting» never lasts longer than this
	raceMinShare: 0.05, // both outcomes of a race must really have happened
};
const RUN = randomBytes(2).toString("hex");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const t0 = Date.now();
let is45 = false; // the core (T2)
let hasQueue = false; // cancel, edit and reasons (T3)
let failures = 0;
const counts = { PASS: 0, FAIL: 0, BASE: 0, SKIP: 0 };
let section = "";
function line(kind, name, evidence) {
	counts[kind]++;
	if (kind === "FAIL") failures++;
	console.log(`${kind} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${section}: ${name}${evidence !== undefined && evidence !== "" ? ` — ${evidence}` : ""}`);
}
const inv = (name, ok, evidence) => (line(ok ? "PASS" : "FAIL", name, evidence), ok);
const neu = (name, ok, evidence) => (is45 ? inv(name, ok, evidence) : (line("BASE", `${name}: ${ok ? "ya se cumple" : "no"}`, evidence), ok));
const skip = (name, why) => line("SKIP", name, why);

// ── API ──
let cookie = "";
async function auth() {
	if (cookie) return;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const path of ["/api/auth/login", "/api/auth/register"]) {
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
	const res = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
// A read that survives a backend restart in the middle.
async function get(path) {
	for (let i = 0; ; i++) {
		try {
			const r = await api("GET", path);
			if (r.status < 500) return r.body;
		} catch (err) {
			if (i > 120) throw err;
		}
		await sleep(500);
	}
}
const msg = (id) => get(`/api/acp/messages/${id}`);
const agentsList = () => get("/api/acp/agents");
const view = async (n) => (await agentsList()).find((a) => a.name === n);
async function waitFor(fn, ms = 60_000, every = 500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const TERMINAL = ["done", "failed", "uncertain"];
const done = (m, ms = 120_000) => {
	let last;
	return waitFor(async () => ((last = await msg(m.id)), TERMINAL.includes(last.state) ? last : null), ms, 400).then((r) => r ?? last);
};
const all = (ms, limit) => Promise.all(ms.map((m) => done(m, limit)));
const started = (m, ms = 60_000) => waitFor(async () => ((m = await msg(m.id)), m.state !== "pending" ? m : null), ms, 200);
const inTurn = (n, m, ms = 60_000) => waitFor(async () => (await get(`/api/acp/agents/${n}/feed`)).activity?.[n]?.some((e) => e.kind === "turn" && e.phase === "start" && e.messageId === m.id), ms, 300);
async function post(body) {
	const r = await api("POST", "/api/acp/messages", { clientId: randomUUID(), ...body });
	if (r.status !== 201) throw new Error(`send: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
	return r.body;
}
const send = (to, body, conversationId, work) => post({ to, body, ...(conversationId ? { conversationId } : {}), ...(work ? { work } : {}) });
const overlap = (a, b) => Date.parse(a.started_at) < Date.parse(b.finished_at) && Date.parse(b.started_at) < Date.parse(a.finished_at);
const gap = (a, b) => `#${a.id} ${a.started_at?.slice(11, 23)}–${a.finished_at?.slice(11, 23)} slot ${a.slot} | #${b.id} ${b.started_at?.slice(11, 23)}–${b.finished_at?.slice(11, 23)} slot ${b.slot}`;
const countOf = (m) => Number([...(m.result_text ?? "").matchAll(/sesión ACP: (\d+) mensajes/g)].at(-1)?.[1] ?? Number.NaN);
const short = (s, n = 140) => String(s ?? "").replace(/\s+/g, " ").slice(0, n);

// ── Lab objects ──
const made = { project: null, agents: {} };
let pid = null;
const known = {}; // name → sessionId
async function project() {
	if (pid) return pid;
	const p = await api("POST", "/api/projects", { name: `4.5 ${RUN}`, clientRequestId: randomUUID() });
	if (p.status !== 201) throw new Error(`project ${p.status}`);
	return (pid = made.project = p.body.projectId);
}
const conv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: await project(), title: `${section} ${title}`, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation ${r.status}`);
	return r.body.id;
};
async function exec(n, sh, ...args) {
	await auth();
	const r = await fetch(`${ST}/api/sessions/${known[n]}/exec`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ cmd: ["sh", "-c", sh, "sh", ...args] }) });
	let out = "";
	for (const l of (await r.text()).split("\n")) {
		try {
			const e = JSON.parse(l);
			if (e.type === "output" && e.stream === "stdout") out += e.data;
		} catch {}
	}
	return out;
}
async function config(n, body) {
	const r = await api("PATCH", `/api/acp/agents/${n}`, body);
	return r.status === 200;
}
const seen = (n) => waitFor(async () => (await view(n))?.runnerSeenAt && Date.now() - Date.parse((await view(n)).runnerSeenAt) < 25_000, 120_000);
/** An agent with `cap` slots; `parallel` = parallel_conversations (4.5 only). Every slot online before it returns. */
async function agent(short_, cap, parallel = false) {
	const n = `e${RUN}-${short_}`;
	if (known[n]) {
		await config(n, { maxConcurrency: cap });
		if (is45) await config(n, { parallelConversations: parallel });
		return n;
	}
	const r = await api("POST", "/api/sessions", { name: n, acpAgent: { name: n, runtime: "st-test-agent", projectId: await project() } });
	if (r.status !== 201) throw new Error(`session ${n}: ${r.status} ${JSON.stringify(r.body)}`);
	known[n] = made.agents[n] = r.body.sessionId;
	is45 = (await view(n))?.parallelConversations !== undefined;
	hasQueue = (await api("POST", "/api/acp/messages/999999999/cancel", {})).body?.error === "not-found";
	if (!(await seen(n))) throw new Error(`runner of ${n} not online`);
	await exec(n, "cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init");
	if (!(await config(n, { maxConcurrency: cap }))) throw new Error(`cap of ${n}`);
	if (is45 && !(await config(n, { parallelConversations: parallel }))) throw new Error(`parallel of ${n}`);
	await online(n, cap);
	return n;
}
// The runners of an agent, from the container's own /proc: "pid slot" per line.
const RUNNERS =
	'for d in /proc/[0-9]*; do c=$(tr "\\0" " " <$d/cmdline 2>/dev/null); case "$c" in node*runner.mjs*) tr "\\0" "\\n" <$d/environ 2>/dev/null | grep -qx "ST_AGENT=$1" && { s=${c##*runner.mjs}; s=$(echo $s); echo "${d#/proc/} ${s:-1}"; };; esac; done';
const runners = async (n) => (await exec(n, RUNNERS, n)).trim().split("\n").filter(Boolean).map((l) => l.split(" ").map(Number));
const online = (n, cap) => waitFor(async () => (await runners(n)).length >= cap, 90_000, 1_000);
const killRunners = async (n, slots) => {
	const pids = (await runners(n)).filter(([, s]) => slots.includes(s)).map(([p]) => p);
	await exec(n, 'kill -9 "$@"', ...pids.map(String));
	return pids.length;
};
const STATE_DIR = "/home/developer/workspace/.st/acp/test-agent";
const ndjson = async (n, f) => (await exec(n, `cat ${STATE_DIR}/${f} 2>/dev/null`)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const work = async (n, id) => {
	const r = await api("POST", "/api/acp/works", { agent: n, id });
	return r.status === 201 && r.body?.state === "active" ? id : `${r.status} ${r.body?.error}`;
};
async function pages(n) {
	const out = new Map();
	let before = null;
	for (;;) {
		const page = await get(`/api/acp/messages?agent=${n}${before ? `&before=${before}` : ""}`);
		for (const m of page) out.set(m.id, m);
		if (page.length < 100) return [...out.values()].filter((m) => m.to_id === n);
		before = Math.min(...page.map((m) => m.id));
	}
}
const keyOf = (m) => (m.context !== null ? `w:${m.context}` : `c:${m.conversation_id ?? ""}`);

// ── The auditor: every invariant that can be read from the messages, after every section ──
const violationsSeen = {};
async function audit(names = Object.keys(known)) {
	const rows = [];
	for (const n of names) rows.push(...(await pages(n)));
	const ran = rows.filter((m) => m.started_at && m.state !== "pending");
	// The report on an interrupted run is written `running` in its slot milliseconds BEFORE that run is ended (#887): the
	// one overlap allowed, of that pair, in that slot, ≤ 100 ms. Any other is a violation, as is a longer one.
	const reportOf_ = new Map(ran.filter((m) => m.recovery_of).map((m) => [m.recovery_of, m]));
	const iv = (m) => {
		const from = Date.parse(m.started_at);
		const end = m.finished_at ? Date.parse(m.finished_at) : Date.now();
		const r = m.state === "uncertain" ? reportOf_.get(m.id) : null;
		const gap_ = r ? end - Date.parse(r.started_at) : 0;
		return [from, r && r.slot === m.slot && gap_ > 0 && gap_ <= 100 ? Date.parse(r.started_at) : end];
	};
	const bad = { I1: [], I3: [], slot: [], cap: [], fifo: [], count: [] };
	const peak = (ms) => {
		let now = 0;
		let top = 0;
		for (const [, d] of ms.flatMap((m) => [[iv(m)[0], 1], [iv(m)[1], -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) top = Math.max(top, (now += d));
		return top;
	};
	for (const n of names) {
		const mine = ran.filter((m) => m.to_id === n).sort((a, b) => iv(a)[0] - iv(b)[0] || a.id - b.id);
		const caps = capsUsed[n] ?? { cap: 4, parallel: true };
		for (let i = 0; i < mine.length; i++)
			for (let j = i + 1; j < mine.length && iv(mine[j])[0] < iv(mine[i])[1]; j++) {
				const [a, b] = [mine[i], mine[j]];
				if (keyOf(a) === keyOf(b)) bad.I1.push(`#${a.id}/#${b.id}`);
				if (a.slot === b.slot) bad.slot.push(`#${a.id}/#${b.id}`);
				if (a.context === null && b.context === null && !caps.parallel && !(is45 && caps.everParallel)) bad.I3.push(`#${a.id}/#${b.id}`);
			}
		if (peak(mine) > caps.cap) bad.cap.push(`@${n} ${peak(mine)}>${caps.cap}`);
		const byKey = Map.groupBy(mine, keyOf);
		for (const ms of byKey.values()) {
			// FIFO within K: among messages started once, the order of the ids. A system report is made running.
			const once = ms.filter((m) => m.attempts === 1 && m.from_id !== "system");
			for (let i = 1; i < once.length; i++) if (once[i].id < once[i - 1].id) bad.fifo.push(`#${once[i - 1].id} antes que #${once[i].id}`);
			// One ACP session per K whatever the slot: its count of prompts goes on, +1 each.
			const c = ms.filter((m) => m.state === "done" && Number.isFinite(countOf(m)));
			for (let i = 1; i < c.length; i++) {
				const between = ms.slice(ms.indexOf(c[i - 1]) + 1, ms.indexOf(c[i]));
				const clean = !between.length && c[i].attempts === 1 && !c[i].note?.includes("tasks:");
				if (clean ? countOf(c[i]) !== countOf(c[i - 1]) + 1 : countOf(c[i]) <= countOf(c[i - 1])) bad.count.push(`#${c[i - 1].id}(${countOf(c[i - 1])})→#${c[i].id}(${countOf(c[i])})`);
			}
		}
	}
	const global = peak(ran);
	const say = (l) => l.slice(0, 5).join(" ");
	inv("I1 nunca dos mensajes de la misma sesión a la vez", !bad.I1.length, say(bad.I1) || `${ran.length} ejecuciones`);
	inv("I3 sin conversaciones en paralelo, el checkout de a uno", !bad.I3.length, say(bad.I3));
	inv("I4 un slot, un mensaje; topes por agente y global", !bad.slot.length && !bad.cap.length && global <= MAX_RUNNING, [...bad.slot, ...bad.cap].slice(0, 5).join(" ") || `pico global ${global}/${MAX_RUNNING}`);
	inv("I5 FIFO dentro de cada sesión", !bad.fifo.length, say(bad.fifo));
	inv("I9 cada sesión sigue en cualquier slot: el contador avanza de a 1", !bad.count.length, say(bad.count));
	const viol = [];
	for (const n of names) {
		const v = await ndjson(n, "violations.ndjson").catch(() => []);
		viol.push(...v.slice(violationsSeen[n] ?? 0).map((x) => `@${n} ${x.what} ${x.session.slice(0, 8)} (${x.me} / ${x.other})`));
		violationsSeen[n] = v.length;
	}
	inv("I2 nunca dos adaptadores con la misma sesión abierta", !viol.length, `${viol.length} ${say(viol)}`);
	return rows;
}
const capsUsed = {};

// ms of [from, to) in which agent `n` had a slot free and the backend was under ACP_MAX_RUNNING.
function freeTime(rows, n, from, to) {
	const runs = rows.filter((m) => m.started_at).map((m) => ({ n: m.to_id, s: Date.parse(m.started_at), f: m.finished_at ? Date.parse(m.finished_at) : Infinity })).filter((r) => r.s < to && r.f > from);
	const ts = [...new Set([from, to, ...runs.flatMap((r) => [r.s, r.f]).filter((t) => t > from && t < to)])].sort((a, b) => a - b);
	let ms = 0;
	for (let i = 0; i + 1 < ts.length; i++) {
		const on = runs.filter((r) => r.s <= ts[i] && r.f > ts[i]);
		if (on.length < MAX_RUNNING && on.filter((r) => r.n === n).length < capsUsed[n].cap) ms += ts[i + 1] - ts[i];
	}
	return ms;
}

// What a client feels while the rest runs: a light read and a heavy one every 200 ms, the WAL, the backend's own
// CPU and memory (STATS prints them, e.g. docker stats of its container). Errors are counted, never retried.
function latencyProbe(n) {
	const took = { agentes: [], página: [] };
	let errors = 0;
	let wal = 0;
	const stats = [];
	let on = true;
	const one = async (k, path) => {
		const t = performance.now();
		const r = await api("GET", path).catch(() => ({ status: 0 }));
		r.status === 200 ? took[k].push(performance.now() - t) : errors++;
		return r;
	};
	const loop = (async () => {
		for (let i = 0; on; i++) {
			await one("agentes", "/api/acp/agents");
			await one("página", `/api/acp/messages?agent=${n}`);
			if (i % 25 === 0) {
				wal = Math.max(wal, (await one("agentes", "/api/admin/stats")).body?.db?.walBytes ?? 0);
				if (process.env.STATS) await new Promise((ok) => execCb(process.env.STATS, (_e, out) => ok(stats.push(short(out, 60)))));
			}
			await sleep(200);
		}
	})();
	return async () => {
		on = false;
		await loop;
		const q = (a, p) => [...a].sort((x, y) => x - y)[Math.max(0, Math.ceil((p / 100) * a.length) - 1)]?.toFixed(0);
		inv("ninguna lectura falla mientras tanto", errors === 0, `${errors} errores en ${took.agentes.length + took.página.length}`);
		console.log(`     lecturas ${Object.entries(took).map(([k, a]) => `${k} p50/p99/máx ${q(a, 50)}/${q(a, 99)}/${q(a, 100)} ms`).join(" · ")} · WAL ${(wal / 1048576).toFixed(1)} MiB${stats.length ? ` · backend ${[...new Set(stats)].slice(0, 6).join(" ; ")}` : ""}`);
	};
}
const use = async (short_, cap, parallel = false) => {
	const n = await agent(short_, cap, parallel);
	const c = (capsUsed[n] ??= { cap, parallel, everParallel: parallel });
	c.cap = Math.max(c.cap, cap);
	c.parallel = parallel;
	c.everParallel ||= parallel;
	return n;
};

// ── Sections ──
const SECTIONS = {
	// Independent conversations at once, as configured; the checkout one at a time otherwise.
	async parallel() {
		const P = await use("p", 3, true);
		const S = await use("s", 2, false);
		const [A, B, C] = [await conv("A"), await conv("B"), await conv("C")];
		const [a, b, c] = await all([await send(P, "esperá 8", A), await send(P, "esperá 8", B), await send(P, "esperá 8", C)]);
		inv("las tres terminaron", [a, b, c].every((m) => m.state === "done"));
		neu("tres conversaciones de un agente con 3 slots corren a la vez", overlap(a, b) && overlap(b, c) && overlap(a, c), gap(a, b));
		neu("…en slots distintos", new Set([a.slot, b.slot, c.slot]).size === 3, [a, b, c].map((m) => m.slot).join(","));
		const warned = [a, b, c].map((m) => /checkout compartido con ([^)]*)/.exec(m.result_text ?? "")?.[1] ?? null);
		neu("el encabezado avisa del checkout compartido, con los mensajes que ya corrían", warned.filter(Boolean).length >= 2 && [a, b, c].every((m, i) => !warned[i]?.includes(`#${m.id}`)), [a, b, c].map((m, i) => `#${m.id}: ${warned[i]}`).join(" | "));
		const solo = await done(await send(P, "hola", A));
		inv("…y no avisa a quien corre solo", !/checkout compartido/.test(solo.result_text ?? ""));
		const [s1, s2] = await all([await send(S, "esperá 6", A), await send(S, "esperá 6", B)]);
		inv("con la opción apagada, dos conversaciones nunca a la vez", !overlap(s1, s2), gap(s1, s2));
		const [f1, f2, f3] = await all([await send(P, "esperá 3", A), await send(P, "hola", A), await send(P, "hola", A)]);
		inv("misma conversación: de a uno y en orden, con slots libres", !overlap(f1, f2) && !overlap(f2, f3) && f1.started_at < f2.started_at && f2.started_at < f3.started_at);
		// Switching the option off while two run: they finish; from then on, one at a time.
		if (is45) {
			const r1 = await send(P, "esperá 8", A);
			const r2 = await send(P, "esperá 8", B);
			await started(r2);
			await config(P, { parallelConversations: false });
			const q1 = await send(P, "esperá 4", C);
			const [x, y, z] = await all([r1, r2, q1]);
			neu("apagarla no corta lo que corre y lo siguiente espera al checkout", x.state === "done" && y.state === "done" && overlap(x, y) && !overlap(x, z) && !overlap(y, z), gap(x, z));
			await config(P, { parallelConversations: true });
			capsUsed[P].everParallel = true;
		}
	},

	// Any slot runs any key: works in slot 1, works of a one-slot agent, sessions that move between slots.
	async slots() {
		const P = await use("p", 3, true);
		const S = await use("s", 2, false);
		const D = await use("d", 1, false);
		const dw = await work(D, `${D}-w`);
		neu("un agente de un slot puede tener trabajos (en fila)", dw === `${D}-w`, dw);
		if (dw === `${D}-w`) {
			const [c, w] = await all([await send(D, "esperá 3", await conv("D")), await send(D, "esperá 3", null, dw)]);
			neu("…y corren de a uno con sus conversaciones", c.state === "done" && w.state === "done" && !overlap(c, w), gap(c, w));
		}
		const w1 = await work(S, `${S}-w1`);
		const w2 = await work(S, `${S}-w2`);
		inv("trabajos de un agente de 2 slots", w1 === `${S}-w1` && w2 === `${S}-w2`, `${w1} ${w2}`);
		const [x, y] = await all([await send(S, "esperá 8", null, w1), await send(S, "esperá 8", null, w2)]);
		neu("dos trabajos a la vez con 2 slots (ningún slot reservado)", overlap(x, y), gap(x, y));
		const cc = await conv("con trabajo");
		const [m, w] = await all([await send(S, "esperá 6", cc), await send(S, "esperá 6", null, w1)]);
		inv("una conversación y un trabajo a la vez, con la opción apagada", overlap(m, w), gap(m, w));
		// Churn: 5 keys over 3 slots, many rounds: every session keeps its count (the auditor), cwd and work.
		const pw = [await work(P, `${P}-w1`), await work(P, `${P}-w2`)];
		const cs = [await conv("c1"), await conv("c2"), await conv("c3")];
		const sent = [];
		for (let i = 0; i < 8; i++) {
			for (const k of cs) sent.push(await send(P, `ronda ${i}`, k));
			for (const k of pw) sent.push(await send(P, `ronda ${i}`, null, k));
		}
		const rs = await all(sent, 300_000);
		inv("40 mensajes de 5 sesiones sobre 3 slots, todos terminados", rs.every((r) => r.state === "done"), `${rs.filter((r) => r.state === "done").length}/${rs.length}`);
		// A closed work's session is closed by the slot that holds it, whichever it is.
		await api("POST", `/api/acp/works/${pw[0]}/close`);
		const marked = () => exec(P, `s=$(sed -n 's/.*"sessionId":"\\([^"]*\\)".*/\\1/p' /home/developer/workspace/.st/acp/ctx/${pw[0]}.json); test -e ${STATE_DIR}/open-$s && echo open || echo closed`);
		inv("un trabajo cerrado deja de tener su sesión abierta, en el slot que sea", !!(await waitFor(async () => (await marked()).trim() === "closed", 75_000, 2_000)), (await marked()).trim());
		const cwdOk = rs.every((r) => {
			const cwd = /cwd (\S+)/.exec(r.result_text ?? "")?.[1] ?? "?";
			return r.context ? cwd.endsWith(`/.st/ctx/${r.context}`) : !cwd.includes("/.st/ctx/");
		});
		const workOk = rs.every((r) => r.result_text?.includes(`trabajo ${r.context ?? "-"}`));
		inv("cada una en su directorio y con su ST_WORK, sea cual sea el slot", cwdOk && workOk);
		neu("sesiones que pasaron por más de un slot (si no, nada se probó)", [...Map.groupBy(rs, keyOf).values()].some((v) => new Set(v.map((r) => r.slot)).size > 1), [...Map.groupBy(rs, keyOf).values()].map((v) => [...new Set(v.map((r) => r.slot))].join("")).join(" "));
	},

	// A process declared ST-PERSISTENT: its slot takes only its key; the rest of the agent goes on.
	async held() {
		const P = await use("h", 2, true);
		const [A, B, C] = [await conv("A"), await conv("B"), await conv("C")];
		const a = await done(await send(P, "proceso 45", A));
		const proc = Number(/Proceso pid (\d+)/.exec(a.result_text ?? "")?.[1]);
		inv("proceso declarado y mensaje cerrado", a.state === "done" && proc > 0, short(a.result_text));
		await waitFor(async () => (await view(P)).heldBy?.some((h) => h.conversationId === A), 15_000);
		const t = Date.now();
		const others = [await send(P, "hola", B), await send(P, "hola", C), await send(P, "hola", B)];
		const rs = await all(others, 100_000);
		const took = (Date.now() - t) / 1000;
		neu("las demás conversaciones no esperan al proceso (slot libre)", rs.every((r) => r.state === "done" && r.slot !== a.slot) && took < 25, `${took.toFixed(0)} s, slots ${rs.map((r) => r.slot)} (retenido ${a.slot})`);
		if (is45) {
			const a2 = await done(await send(P, "hola", A), 20_000);
			neu("su propia conversación sí corre, en el slot retenido", a2.state === "done" && a2.slot === a.slot, `slot ${a2.slot}`);
		}
		const ended = await waitFor(async () => (await ndjson(P, "procs.ndjson")).find((p) => p.pid === proc), 80_000, 2_000);
		inv("I6 el proceso vivió hasta terminar solo", ended?.code === 0 && !ended?.signal, JSON.stringify(ended));
		if (!is45) return;
		// Both slots held: a third conversation waits, and says why; the two holders go on.
		const [h1, h2] = await all([await send(P, "proceso 40", A), await send(P, "proceso 40", B)]);
		neu("dos procesos, un slot cada uno", h1.slot !== h2.slot, `${h1.slot},${h2.slot}`);
		await waitFor(async () => (await view(P)).heldBy?.length === 2, 15_000);
		const c = await send(P, "hola", C);
		await sleep(4_000);
		const q = (await view(P)).queue.find((x) => x.id === c.id);
		neu("con los dos retenidos, el tercero espera", !!q, JSON.stringify(q));
		if (hasQueue) neu("…y dice slot-held", q?.wait?.reason === "slot-held", JSON.stringify(q?.wait));
		const own = await all([await send(P, "hola", A), await send(P, "hola", B)], 20_000);
		neu("…y las dos retenidas siguen atendiendo lo suyo", own.every((m) => m.state === "done") && own[0].slot === h1.slot && own[1].slot === h2.slot);
		const cd = await done(c, 80_000);
		neu("…y corre cuando un proceso termina", cd.state === "done", cd.state);
		const ps = await ndjson(P, "procs.ndjson");
		neu("I6 ninguno de los dos fue cortado", ps.slice(-2).every((p) => p.code === 0), JSON.stringify(ps.slice(-2)));
	},

	// A task that appears while the slot waits in its claim: what it claimed goes back, nothing is cut, and
	// neither key is stranded (affinity must follow what the slot really has open).
	async late() {
		// Conversations on 2 slots; works on 3 (before 4.5 slot 1 takes none, so two slots compete there too).
		for (const kind of ["conversaciones", "trabajos"]) {
			const P = await use(kind === "trabajos" ? "lw" : "l", kind === "trabajos" ? 3 : 2, true);
			const to = [];
			for (let i = 0; i < 4; i++) to.push(kind === "trabajos" ? [null, await work(P, `${P}-k${i}`)] : [await conv(`K${i}`), undefined]);
			const req = kind === "trabajos" ? inv : neu;
			let raced = false;
			for (let tries = 1; tries <= 4 && !raced; tries++) {
				const a = await done(await send(P, "tarea tardía 3 30", ...to[0]));
				await sleep(3_500);
				const t = Date.now();
				const bs = [];
				for (let i = 1; i < 4; i++) bs.push(await send(P, "hola", ...to[i]));
				await sleep(1_000);
				const a2 = await send(P, "hola", ...to[0]);
				const rs = await all(bs, 90_000);
				const took = (Date.now() - t) / 1000;
				req(`${kind}: las demás salen por el otro slot, no esperan la tarea`, rs.every((r) => r.state === "done") && took < 25, `${took.toFixed(0)} s; intentos ${rs.map((r) => r.attempts)}, slots ${rs.map((r) => r.slot)}`);
				const a2d = await done(a2, 90_000);
				inv(`${kind}: la sesión de la tarea siguió en su slot`, a2d.state === "done" && a2d.slot === a.slot, `slot ${a2d.slot} (era ${a.slot})`);
				const p = await waitFor(async () => (await ndjson(P, "procs.ndjson")).findLast((x) => x.late), 60_000);
				inv(`I6 ${kind}: la tarea terminó sola`, p?.code === 0, JSON.stringify(p));
				raced = rs.some((r) => r.attempts > 1);
				if (raced) inv(`${kind}: el slot con la tarea reclamó y devolvió alguno (la carrera se probó)`, true, `intento ${tries}`);
				else if (tries === 4) inv(`${kind}: el slot con la tarea reclamó y devolvió alguno (la carrera se probó)`, false, "4 intentos");
			}
		}
	},

	// Credentials name the session: what a process says is attributed to ITS message or refused.
	async cred() {
		const P = await use("p", 3, true);
		const X = await use("x", 4, true);
		const [A, B] = [await conv("A"), await conv("B")];
		const wid = A; // a work whose id is a conversation's: the two must never be confused
		const w = await work(P, wid);
		let wrong = [];
		let total = 0;
		for (let i = 0; i < 6; i++) {
			const ms = [await send(P, `consultá a @${X}: A${i}`, A), await send(P, `consultá a @${X}: B${i}`, B)];
			if (w === wid) ms.push(await send(P, `consultá a @${X}: W${i}`, null, wid));
			const ds = await all(ms);
			for (const d of ds) {
				total++;
				const tag = `${d.context ? "W" : d.conversation_id === A ? "A" : "B"}${i}`;
				const req = (await pages(X)).find((m) => m.from_id === P && m.body === tag);
				if (!req || req.root_id !== d.id || (req.conversation_id ?? null) !== (d.conversation_id ?? null) || (req.from_context ?? null) !== (d.context ?? null) || req.depth !== 1)
					wrong.push(`${tag}: ${req ? `root #${req.root_id} (es #${d.id}) conv ${req.conversation_id?.slice(0, 8)} ctx ${req.from_context}` : `sin pedido: ${short(d.result_text, 60)}`}`);
			}
		}
		neu("cada st send queda en el mensaje, la conversación y el trabajo desde donde se mandó", !wrong.length && total === 18, wrong.slice(0, 4).join(" | ") || `${total}/${total}`);
		const replies = await waitFor(async () => {
			const r = (await pages(P)).filter((m) => m.kind === "reply" && /[ABW]\d/.test(m.body));
			return r.length >= total && r.every((m) => m.state === "done") ? r : null;
		}, 120_000);
		const reqs = new Map((await pages(X)).map((m) => [m.id, m]));
		neu("cada respuesta vuelve a la sesión que preguntó", !!replies && replies.every((r) => (r.conversation_id ?? null) === (reqs.get(r.reply_to)?.conversation_id ?? null) && (r.context ?? null) === (reqs.get(r.reply_to)?.from_context ?? null)), `${replies?.length ?? 0}/${total}`);
		// A process that outlives its message while ANOTHER conversation runs: refused, never attributed to it.
		const a = await done(await send(P, `persistente 8: consultá a @${X}: tarde`, A));
		const b = await send(P, "esperá 14", B);
		await done(b);
		const late = (await pages(X)).find((m) => m.body === "tarde");
		neu("un proceso que sobrevivió a su mensaje no habla por otra conversación", a.state === "done" && !late, late ? `atribuido a #${late.root_id} conv ${late.conversation_id === B ? "B" : late.conversation_id}` : "rechazado");
		// A task still inside its message speaks for it while others run.
		const c = await send(P, `segundo plano 6: consultá a @${X}: dentro`, A);
		const d = await send(P, "esperá 10", B);
		await all([c, d]);
		const inside = (await pages(X)).find((m) => m.body === "dentro");
		neu("una tarea de un mensaje en curso habla por él", inside?.root_id === c.id && inside?.conversation_id === A, inside ? `root #${inside.root_id}` : "no llegó");
		// What a session's credential can do.
		const cr = (await all([await send(P, "credencial", A), await send(P, "credencial", B), ...(w === wid ? [await send(P, "credencial", null, wid)] : [])])).map((m) => m.result_text ?? "");
		const hashes = cr.map((t) => /credencial (\w+)/.exec(t)?.[1]);
		neu("una credencial por sesión (conversación, otra conversación y trabajo de igual id)", new Set(hashes).size === 3, hashes.join(" "));
		neu("ningún adaptador tiene ST_TOKEN", cr.every((t) => t.includes("sin ST_TOKEN")), short(cr[0]));
		neu("la credencial de sesión no abre las rutas del runner; alterada no abre nada", cr.length > 0 && cr.every((t) => /claim 403 · running 403 · agents 200 · alterada 401/.test(t)), short(cr[0], 200));
	},

	// Lowering and raising max_concurrency: the slot over the cap keeps no session that moved away.
	async caps() {
		const P = await use("c", 2, true);
		const K = [await conv("K0"), await conv("K1"), await conv("K2")];
		const first = await all([await send(P, "esperá 3", K[0]), await send(P, "esperá 3", K[1])]);
		await config(P, { maxConcurrency: 1 });
		const low = await all([await send(P, "hola", K[0]), await send(P, "hola", K[1]), await send(P, "hola", K[0])]);
		inv("con tope 1 todo corre, de a uno", low.every((m) => m.state === "done") && !overlap(low[0], low[1]), low.map((m) => m.slot).join(","));
		await config(P, { maxConcurrency: 2 });
		const back = [];
		for (let i = 0; i < 3; i++) for (const k of K) back.push(await send(P, `vuelta ${i}`, k));
		const rs = await all(back, 120_000);
		inv("al volver a 2, todos terminan", rs.every((m) => m.state === "done"), `${first.map((m) => m.slot)} → ${low.map((m) => m.slot)} → ${rs.map((m) => m.slot)}`);
		const run = await send(P, "esperá 10", K[0]);
		const run2 = await send(P, "esperá 10", K[1]);
		await started(run2, 30_000);
		await config(P, { maxConcurrency: 1 });
		const ds = await all([run, run2]);
		inv("bajar el tope no corta lo que corre", ds.every((m) => m.state === "done" && m.attempts === 1));
		await config(P, { maxConcurrency: 2 });
	},

	async restart() {
		const P = await use("p", 3, true);
		const S = await use("s", 2, false);
		const K = [await conv("K0"), await conv("K1"), await conv("K2")];
		const batch = async (secs) => {
			const ms = [];
			for (const k of K) ms.push(await send(P, `esperá ${secs}`, k));
			ms.push(await send(S, `esperá ${secs}`, K[0]), await send(P, "hola", K[0]), await send(S, "hola", K[1]));
			await waitFor(async () => (await Promise.all(ms.slice(0, is45 ? 4 : 1).map((m) => msg(m.id)))).every((m) => m.state === "running"), 30_000);
			return ms;
		};
		for (const [what, cmd] of [["SIGTERM", process.env.RESTART], ["SIGKILL", process.env.CRASH]]) {
			if (!cmd) {
				skip(`reinicio del backend (${what})`, "sin comando");
				continue;
			}
			const ms = await batch(15);
			await sleep(3_000);
			execSync(cmd, { stdio: "ignore" });
			const up = Date.now();
			const during = await all(ms, 180_000);
			const first = Math.min(...during.map((m) => Date.parse(m.started_at)).filter((t) => t > up));
			if (Number.isFinite(first)) console.log(`     de vuelta: primer mensaje reclamado a los ${((first - up) / 1000).toFixed(1)} s`);
			inv(`backend reiniciado (${what}) con conversaciones en curso: todas terminan, un intento`, during.every((m) => m.state === "done" && m.attempts === 1), during.map((m) => `${m.state}/${m.attempts}`).join(" "));
		}
		// One runner killed: only its message is interrupted, and the report lands in its conversation.
		const reportOf = async (id) => waitFor(async () => (await pages(P)).concat(await pages(S)).find((m) => m.recovery_of === id && TERMINAL.includes(m.state)), T.recovery, 1_500);
		const ms = [];
		for (const k of K) ms.push(await send(P, "esperá 20", k));
		await Promise.all(ms.slice(0, is45 ? 3 : 1).map((m) => inTurn(P, m)));
		const victim = await msg(ms[0].id);
		const killed = Date.now();
		await killRunners(P, [victim.slot]);
		const ds = await all(ms, 150_000);
		inv("runner de un slot muerto: su mensaje queda interrumpido, los otros terminan", ds[0].state === "uncertain" && ds.slice(1).every((m) => m.state === "done"), ds.map((m) => `${m.state}/${m.attempts}`).join(" "));
		const rep = await reportOf(ms[0].id);
		inv("…con su informe en la sesión interrumpida", rep?.state === "done" && rep.conversation_id === K[0], rep ? `#${rep.id} ${rep.state} slot ${rep.slot}` : "sin informe");
		if (rep) console.log(`     recuperación: informe empezado ${((Date.parse(rep.started_at) - killed) / 1000).toFixed(1)} s después de la muerte`);
		inv("…nunca reenviado", (await msg(ms[0].id)).attempts === 1);
		const next = await done(await send(P, "hola", K[0]));
		inv("…y la conversación sigue en la misma sesión", next.state === "done" && (!rep || countOf(next) === countOf(rep) + 1), `${rep ? countOf(rep) : "?"} → ${countOf(next)}`);
		// All the runners at once.
		const three = [];
		for (const k of K) three.push(await send(P, "esperá 20", k));
		await Promise.all(three.slice(0, is45 ? 3 : 1).map((m) => inTurn(P, m)));
		const n = await killRunners(P, [1, 2, 3]);
		const td = await all(three, 150_000);
		const hit = td.filter((m) => m.state === "uncertain");
		neu("los 3 runners muertos a la vez: los 3 interrumpidos", n === 3 && hit.length === 3, td.map((m) => m.state).join(" "));
		const reps = await Promise.all(hit.map((m) => reportOf(m.id)));
		inv("…un informe por interrumpido, cada uno en su conversación", reps.every((r, i) => r?.state === "done" && r.conversation_id === hit[i].conversation_id), reps.map((r) => r?.id ?? "sin informe").join(" "));
		// The window between the interruption and its report, with another conversation waiting for the checkout.
		for (let i = 0; i < 3; i++) {
			const a = await send(S, "esperá 25", K[0]);
			await inTurn(S, a);
			const queued = [await send(S, "esperá 30", K[1]), await send(S, "esperá 6", K[2])];
			const run = await msg(a.id);
			await killRunners(S, [run.slot]);
			const ad = await done(a, 60_000);
			const r = await reportOf(a.id);
			const qd = await all(queued, 120_000);
			const all_ = (await pages(S)).filter((m) => m.recovery_of === a.id);
			inv(`opción apagada y otra conversación, más larga, en fila (${i + 1}/3): exactamente un informe, del mismo slot y conversación`, ad.state === "uncertain" && ad.attempts === 1 && all_.length === 1 && r?.state === "done" && r.slot === run.slot && r.conversation_id === K[0], `informes ${all_.map((m) => `#${m.id} ${m.state} slot ${m.slot} (era ${run.slot})`).join(" ") || "ninguno"}`);
			inv("…y la fila sigue", qd.every((m) => m.state === "done"));
			neu("…el informe toma el lugar: nada entra entre la interrupción y él", !!r && qd.every((m) => m.started_at >= r.finished_at), r ? gap(r, qd[0]) : "");
		}
		// Killed again before the report's prompt left: it goes back to the queue and is not lost (it may come after Y).
		{
			const a = await send(S, "esperá 25", K[0]);
			await inTurn(S, a);
			const y = await send(S, "esperá 20", K[1]);
			const slot = (await msg(a.id)).slot;
			await killRunners(S, [slot]);
			const first = await waitFor(async () => (await pages(S)).find((m) => m.recovery_of === a.id && m.state === "running"), 40_000, 100);
			// Within STARTUP_WINDOW_MS (3 s) of its open: nothing was sent to the agent yet.
			await sleep(700);
			const again = await killRunners(S, [slot]);
			const r = await waitFor(async () => (await pages(S)).find((m) => m.recovery_of === a.id && m.state === "done"), 150_000, 1_000);
			const yd = await done(y, 120_000);
			const rs_ = (await pages(S)).filter((m) => m.recovery_of === a.id);
			neu("reinicio otra vez antes del prompt del informe: vuelve a la cola y termina, uno solo", !!first && again === 1 && rs_.length === 1 && r?.state === "done" && (await msg(a.id)).state === "uncertain" && (await msg(a.id)).attempts === 1, rs_.map((m) => `#${m.id} ${m.state}/${m.attempts} ${short(m.note, 60)}`).join(" | ") || "sin informe");
			inv("…y la fila sigue", yd.state === "done");
		}
		if (process.env.NO_STOP) return skip("stop/start de la sesión", "NO_STOP");
		const st = [await send(P, "esperá 30", K[0]), await send(P, "esperá 30", K[1])];
		await inTurn(P, st[0]);
		if (is45) await inTurn(P, st[1]);
		await api("POST", `/api/sessions/${known[P]}/stop`);
		const down = await send(P, "hola", K[2]);
		await sleep(4_000);
		const q = (await view(P)).queue.find((x) => x.id === down.id);
		if (hasQueue) neu("con la sesión detenida, el pendiente dice runner-down", q?.wait?.reason === "runner-down", JSON.stringify(q?.wait));
		await api("POST", `/api/sessions/${known[P]}/start`);
		await online(P, 3);
		const sd = await all([...st, down], 180_000);
		const cut = sd.slice(0, 2).filter((m) => m.state === "uncertain");
		inv("contenedor detenido y arrancado: lo que corría queda interrumpido y lo pendiente corre", cut.length === (is45 ? 2 : 1) && sd[2].state === "done", sd.map((m) => m.state).join(" "));
		const sr = await Promise.all(cut.map((m) => reportOf(m.id)));
		inv("…con un informe cada uno", sr.every((r) => r?.state === "done"), sr.map((r) => r?.id ?? "sin informe").join(" "));
	},

	async cancel() {
		const P = await use("k", 4, true);
		if (!hasQueue) return skip("cancelar y editar", "el build no los tiene");
		const D = await use("d", 1, false);
		const X = await use("x", 4, true);
		const cancel = (id, body) => api("POST", `/api/acp/messages/${id}/cancel`, body ?? {});
		const A = await conv("A");
		const a = await send(P, "esperá 8", A);
		const [q1, q2, q3] = [await send(P, "uno", A), await send(P, "dos", A), await send(P, "tres", A)];
		await started(a);
		const c = await cancel(q2.id);
		neu("cancelar un pendiente: 200 con la fila cancelada", c.status === 200 && c.body?.state === "failed" && !!c.body?.cancelled_at, `${c.status} ${short(JSON.stringify(c.body), 80)}`);
		const again = await cancel(q2.id);
		neu("otra vez: 409 not-pending", again.status === 409 && again.body?.error === "not-pending", `${again.status} ${again.body?.state}`);
		const run = await cancel(a.id);
		neu("uno en curso: 409 con su estado, y sigue", run.status === 409 && run.body?.state === "running", `${run.status} ${run.body?.state}`);
		const ds = await all([a, q1, q3]);
		neu("los demás corren en su orden", ds.every((m) => m.state === "done") && ds[1].started_at < ds[2].started_at);
		neu("uno terminado: 409", (await cancel(a.id)).status === 409);
		neu("uno que no existe: 404", (await cancel(999_999_999)).status === 404);
		const gone = await msg(q2.id);
		neu("I8 el cancelado nunca empezó", gone.state === "failed" && gone.started_at === null && gone.attempts === 0 && gone.result_text === null);
		const inbox = JSON.stringify((await get("/api/acp/inbox")).action ?? {});
		neu("el cancelado no está en Pendientes", !inbox.includes(`"id":${q2.id},`));
		const row = (await get(`/api/acp/conversations/${A}/feed`)).messages.find((m) => m.id === q2.id);
		neu("sigue en el historial de su conversación, como cancelado", row?.state === "failed" && !!row?.cancelled_at && row.body === "dos", JSON.stringify(row && { state: row.state, cancelled_at: row.cancelled_at }));
		neu("ni se reencola", (await api("POST", `/api/acp/messages/${q2.id}/requeue`)).status === 409);

		// The race with the claim: the delay moves towards the point where both outcomes happen.
		const N = Number(process.env.RACES ?? 200);
		const lanes = await Promise.all([0, 1, 2, 3].map((i) => conv(`carrera ${i}`)));
		// A queue per lane. A run of the test agent takes ~2.2 s and its successor is claimed milliseconds after it
		// ends, so the successor is acted on that long after the run STARTED (its /ws/acp frame), at a moment that moves
		// towards the point where both outcomes happen. (Acting on a message just sent to an idle agent races nothing:
		// it is claimed before its own POST answers; and once the end is seen, the claim is already done.)
		const race = async (act, verify) => {
			const out = { won: 0, lost: 0, bad: [] };
			const starts = new Map();
			const judged = [];
			const ws = new WebSocket(`${ST.replace(/^http/, "ws")}/ws/acp`, { headers: { cookie, origin: process.env.ORIGIN ?? "http://localhost:5174" } });
			ws.onmessage = (e) => {
				const f = JSON.parse(e.data);
				if (f.type === "message" && f.message.state === "running") starts.set(f.message.id, performance.now());
			};
			if (!(await waitFor(() => ws.readyState === 1, 5_000, 100))) throw new Error("no /ws/acp");
			await Promise.all(
				lanes.map(async (k, lane) => {
					let at = 2_150 + lane * 10;
					const first = await send(P, "hola", k);
					const queue = [];
					for (let i = 0; i < N / 4; i++) {
						const tag = `carrera-${lane}-${i}-${randomUUID().slice(0, 6)}`;
						queue.push([await send(P, tag, k), tag]);
					}
					let before = first;
					for (const [m, tag, pass] of queue) {
						if (pass) {
							before = m;
							continue;
						}
						const t = await waitFor(() => starts.get(before.id), 30_000, 5);
						await sleep(Math.max(0, t + at - performance.now()));
						const r = await act(m, tag);
						const won = r.status === 200;
						won ? out.won++ : out.lost++;
						at += won ? 6 : -6;
						const cancelled = won && r.body?.state === "failed";
						// Judged when it ends, not here: the next one is acted on while this one runs.
						judged.push(
							done(m, 200_000).then((d) => {
								const why = verify(r, d, tag);
								if (why) out.bad.push(`#${m.id}: ${why}`);
							}),
						);
						// A cancelled one never starts: the next is measured from the run before it, late — so it lets one go by.
						if (cancelled) {
							const i = queue.findIndex(([q]) => q.id === m.id) + 1;
							if (queue[i]) queue[i][2] = true;
							continue;
						}
						before = m;
					}
				}),
			);
			await Promise.all(judged);
			ws.close();
			return out;
		};
		const r1 = await race(
			(m) => cancel(m.id),
			(r, d) =>
				r.status === 200
					? d.state !== "failed" || d.started_at || d.result_text || d.attempts ? `200 y ${d.state}, intentos ${d.attempts}` : null
					: r.status === 409 && r.body?.error === "not-pending" ? (d.state === "done" && !d.cancelled_at ? null : `409 y ${d.state}`) : `status ${r.status}`,
		);
		neu(`I8 carrera cancelar/claim, ${r1.won + r1.lost} rondas: un solo ganador, siempre`, !r1.bad.length, `cancelados ${r1.won}, corrieron ${r1.lost}; ${r1.bad.slice(0, 3).join(" | ")}`);
		neu("…y se dieron los dos finales", Math.min(r1.won, r1.lost) / (r1.won + r1.lost) >= T.raceMinShare, `${r1.won}/${r1.lost}`);
		const r2 = await race(
			(m, tag) => api("POST", `/api/acp/messages/${m.id}/edit`, { body: `editado ${tag}` }),
			(r, d, tag) => {
				const ranEdited = d.result_text?.includes(`editado ${tag}`);
				if (d.state !== "done" || d.attempts !== 1) return `${d.state}/${d.attempts}`;
				if (r.status === 200) return ranEdited && d.body === `editado ${tag}` && d.edited_at ? null : "200 y corrió el texto viejo";
				return r.status === 409 && !ranEdited && d.body === tag && !d.edited_at ? null : `${r.status} y corrió ${ranEdited ? "el nuevo" : "el viejo"}`;
			},
		);
		neu(`carrera editar/claim, ${r2.won + r2.lost} rondas: corre exactamente el texto que se informó`, !r2.bad.length, `editados ${r2.won}, ya corrían ${r2.lost}; ${r2.bad.slice(0, 3).join(" | ")}`);
		neu("…y se dieron los dos finales", Math.min(r2.won, r2.lost) / (r2.won + r2.lost) >= T.raceMinShare, `${r2.won}/${r2.lost}`);

		// Edit keeps its place; empty or too large is refused.
		const e0 = await send(P, "esperá 5", A);
		const e1 = await send(P, "antes", A);
		const e2 = await send(P, "después", A);
		await started(e0);
		const ed = await api("POST", `/api/acp/messages/${e1.id}/edit`, { body: "cambiado" });
		neu("editar un pendiente: 200, mismo id", ed.status === 200 && ed.body?.id === e1.id && ed.body?.body === "cambiado", String(ed.status));
		neu("editar a vacío: 400", (await api("POST", `/api/acp/messages/${e2.id}/edit`, { body: "  " })).status === 400);
		const [, e1d, e2d] = await all([e0, e1, e2]);
		neu("…conserva su lugar en la fila y corre el texto nuevo, una vez", e1d.result_text?.includes("cambiado") && e1d.attempts === 1 && e1d.started_at < e2d.started_at);

		// A group: the pending rows change, the one already running is reported.
		const busy = await send(D, "esperá 12", A);
		await started(busy);
		const g = await api("POST", "/api/acp/messages", { to: [P, X, D], body: "esperá 8", conversationId: A, clientId: randomUUID() });
		const rows = g.body.messages;
		const of = (n) => rows.find((m) => m.to_id === n);
		await Promise.all([started(of(P)), started(of(X))]);
		const gc = await cancel(of(D).id, { group: true });
		neu("grupo: cambia lo pendiente e informa lo que ya corre", gc.status === 200 && gc.body?.changed?.length === 1 && gc.body?.notPending?.length === 2, short(JSON.stringify(gc.body), 160));
		const gd = await all(rows);
		neu("…y cada fila terminó como se informó", gd.every((m) => (m.to_id === D ? m.state === "failed" && m.cancelled_at : m.state === "done")), gd.map((m) => `${m.to_id.split("-")[1]}:${m.state}`).join(" "));
		await done(busy);

		// A cancelled request of an agent: the sender is told, once; and only the sender may `st cancel` it.
		const b2 = await send(D, "esperá 25", A);
		await started(b2);
		const p1 = await done(await send(P, `consultá a @${D}: pedido uno`, A));
		const p2 = await done(await send(P, `consultá a @${D}: pedido dos`, A));
		const reqs = (await pages(D)).filter((m) => m.from_id === P && /^pedido (uno|dos)$/.test(m.body));
		neu("dos pedidos de un agente en fila", reqs.length === 2 && reqs.every((m) => m.state === "pending"), `${p1.state} ${p2.state} ${reqs.length}`);
		if (reqs.length === 2) {
			neu("la persona cancela el de un agente", (await cancel(reqs[0].id)).status === 200);
			const other = await done(await send(X, `st: cancel ${reqs[1].id}`, A));
			neu("otro agente no puede", !/exit 0/.test(other.result_text ?? "") && (await msg(reqs[1].id)).state === "pending", short(other.result_text));
			const own = await done(await send(P, `st: cancel ${reqs[1].id}`, A));
			neu("el que lo mandó sí (st cancel)", /exit 0/.test(own.result_text ?? "") && (await msg(reqs[1].id)).state === "failed", short(own.result_text));
			const notice = await waitFor(async () => {
				const r = (await pages(P)).filter((m) => m.reply_to === reqs[0].id);
				return r.length && r.every((m) => TERMINAL.includes(m.state)) ? r : null;
			}, 60_000);
			neu("su remitente recibe un solo aviso, que dice que no se ejecutó", notice?.length === 1 && /cancelad/i.test(notice[0].body) && /no se ejecutó/i.test(notice[0].body), short(notice?.[0]?.body));
		}
		await done(b2);
	},

	// Why a message waits, each reason provoked; and what it says is what the claim does.
	async wait() {
		const P = await use("w", 2, true);
		if (!hasQueue) return skip("motivos de espera", "el build no los tiene");
		const S = await use("s", 2, false);
		const reason = async (n, m) => (await view(n)).queue.find((x) => x.id === m.id)?.wait;
		const K = [await conv("K0"), await conv("K1"), await conv("K2")];
		const a = await send(P, "esperá 10", K[0]);
		const b = await send(P, "esperá 10", K[1]);
		await Promise.all([started(a), started(b)]);
		const a2 = await send(P, "hola", K[0]);
		const c = await send(P, "hola", K[2]);
		const s1 = await send(S, "esperá 10", K[0]);
		await started(s1);
		const s2 = await send(S, "hola", K[1]);
		await sleep(1_000);
		const [r1, r2, r3] = [await reason(P, a2), await reason(P, c), await reason(S, s2)];
		neu("session-busy, con el mensaje que lo frena", r1?.reason === "session-busy" && r1.by?.messageId === a.id, JSON.stringify(r1));
		neu("agent-full", r2?.reason === "agent-full", JSON.stringify(r2));
		neu("checkout-busy, con el mensaje que lo frena", r3?.reason === "checkout-busy" && r3.by?.messageId === s1.id, JSON.stringify(r3));
		await all([a, b, a2, c, s1, s2]);
		const q = await send(P, "preguntá: ¿base? | Postgres | SQLite", K[0]);
		const open = await waitFor(async () => (await view(P)).questions?.[0], 30_000);
		const after = await send(P, "hola", K[0]);
		await sleep(1_500);
		const r4 = await reason(P, after);
		neu("waiting-owner, con la pregunta", r4?.reason === "waiting-owner" && r4.by?.questionId === open?.id, JSON.stringify(r4));
		const free = await done(await send(P, "hola", K[1]), 20_000);
		neu("una pregunta abierta no frena otra conversación", free.state === "done");
		if (open) await api("POST", `/api/acp/questions/${open.id}/answer`, { action: "accept", content: { question_0: "SQLite" } });
		await all([q, after]);
		// The reason changes when the condition does, and the clients are told (/ws/acp).
		const O = await use("w2", 2, false);
		const frames = [];
		const ws = new WebSocket(`${ST.replace(/^http/, "ws")}/ws/acp`, { headers: { cookie, origin: process.env.ORIGIN ?? "http://localhost:5174" } });
		ws.onmessage = (e) => frames.push(JSON.parse(e.data).type);
		await waitFor(() => ws.readyState === 1, 5_000, 100);
		const l1 = await send(O, "esperá 12", K[0]);
		await started(l1);
		const l2 = await send(O, "hola", K[1]);
		await sleep(1_000);
		const was = await reason(O, l2);
		frames.length = 0;
		await config(O, { parallelConversations: true });
		const went = await waitFor(async () => (await msg(l2.id)).state !== "pending", 3_000, 200);
		neu("activar la opción suelta el que esperaba el checkout, y los clientes lo ven", was?.reason === "checkout-busy" && went === true && frames.includes("agents") && frames.includes("message"), `${was?.reason} → ${went ? "corre" : "espera"}; avisos ${[...new Set(frames)]}`);
		await config(O, { parallelConversations: false });
		capsUsed[O].everParallel = true;
		ws.close();
		await all([l1, l2]);
		// The global cap: fill it, then a message for an idle agent.
		const F = [];
		for (let i = 0; i < Math.ceil(MAX_RUNNING / 4); i++) F.push(await use(`f${i}`, 4, true));
		const fill = [];
		for (let i = 0; i < MAX_RUNNING; i++) fill.push(await send(F[Math.floor(i / 4)], "esperá 12", await conv(`relleno ${i}`)));
		await Promise.all(fill.map((m) => started(m)));
		const g = await send(P, "hola", K[2]);
		await sleep(1_000);
		const r5 = await reason(P, g);
		neu("global-full", r5?.reason === "global-full", JSON.stringify(r5));
		await all([...fill, g]);
		// Against the claim, under load: every 250 ms, what each queued message says.
		const bodies = [];
		for (let i = 0; i < 24; i++) bodies.push(send(i % 2 ? P : S, `esperá ${1 + (i % 3)}`, K[i % 3]));
		const sent = await Promise.all(bodies);
		const bad = [];
		const since = new Map();
		const byId = new Map();
		let samples = 0;
		for (;;) {
			const vs = (await agentsList()).filter((v) => v.name === P || v.name === S);
			const now = Date.now();
			for (const v of vs) {
				for (const x of v.queue) {
					samples++;
					const w = x.wait;
					const K_ = x.work ? `w:${x.work}` : `c:${x.conversationId ?? ""}`;
					const same = [...v.runningIn, ...v.queue.filter((o) => o.id < x.id)].filter((o) => (o.work ? `w:${o.work}` : `c:${o.conversationId ?? ""}`) === K_);
					if (!w) bad.push(`#${x.id} sin motivo`);
					else if (w.reason === "session-busy" && !same.some((o) => o.id === w.by?.messageId)) bad.push(`#${x.id} session-busy por #${w.by?.messageId}`);
					else if (same.length && w.reason !== "session-busy" && w.reason !== "waiting-owner") bad.push(`#${x.id} ${w.reason} con su sesión ocupada`);
					else if (w.reason === "agent-full" && v.runningIn.length + v.queue.filter((o) => o.id < x.id && o.wait?.reason === "starting").length < v.maxConcurrency) bad.push(`#${x.id} agent-full con ${v.runningIn.length}/${v.maxConcurrency}`);
					else if (w.reason === "checkout-busy" && (v.parallelConversations || ![...v.runningIn, ...v.queue.filter((o) => o.id < x.id && o.wait?.reason === "starting")].some((o) => o.id === w.by?.messageId && !o.work))) bad.push(`#${x.id} checkout-busy por #${w.by?.messageId}`);
					if (w?.reason === "starting") {
						if (!since.has(x.id)) since.set(x.id, now);
						if (now - since.get(x.id) > T.waitStale) bad.push(`#${x.id} starting por ${now - since.get(x.id)} ms`);
					} else since.delete(x.id);
					byId.set(x.id, w?.reason);
				}
			}
			if (!vs.some((v) => v.queue.length)) break;
			await sleep(250);
		}
		await all(sent);
		neu("el motivo coincide con lo que el claim ve, en cada muestra", !bad.length && samples > 50, `${samples} muestras; ${bad.slice(0, 4).join(" | ")}`);
	},

	// Several agents, conversations, works and slots at once: capacity is used, nobody starves.
	async load() {
		const P1 = await use("l1", 3, true);
		const P2 = await use("l2", 4, true);
		const S = await use("l3", 2, false);
		const D = await use("l4", 1, false);
		const names = [P1, P2, S, D];
		const keys = [];
		for (const n of names) {
			for (let i = 0; i < 5; i++) keys.push({ n, conv: await conv(`${n} ${i}`) });
			if (n !== D) for (let i = 0; i < 2; i++) keys.push({ n, work: await work(n, `${n}-w${i}`) });
		}
		const cgroup = async (n) => (await exec(n, "cat /sys/fs/cgroup/memory.peak; cat /sys/fs/cgroup/pids.peak; grep '^oom_kill ' /sys/fs/cgroup/memory.events")).trim();
		const cg = {};
		for (const n of names) cg[n] = await cgroup(n);
		await sleep(3_000);
		const probe = latencyProbe(names[0]);
		const T0 = Date.now();
		const sent = [];
		const rounds = Number(process.env.ROUNDS ?? 4);
		for (let r = 0; r < rounds; r++) await Promise.all(keys.map(async (k, i) => sent.push(await send(k.n, `esperá ${1 + ((i + r) % 3)}`, k.conv, k.work))));
		const rs = await all(sent, 1_200_000);
		const T1 = Math.max(...rs.map((m) => Date.parse(m.finished_at ?? m.created_at)));
		await probe();
		inv(`${sent.length} mensajes, ${keys.length} sesiones, 4 agentes: todos terminan con un intento`, rs.every((m) => m.state === "done" && m.attempts === 1), `${rs.filter((m) => m.state !== "done").map((m) => `#${m.id} ${m.state}`).slice(0, 4).join(" ")}`);
		const rows = [];
		for (const n of names) rows.push(...(await pages(n)));
		const an = analyse({ agents: names.map((n) => ({ name: n, cap: capsUsed[n].cap, parallel: capsUsed[n].parallel })), rows, questions: [], maxRunning: MAX_RUNNING, T0, T1 });
		const par = [P1, P2].map((n) => an.agents[n]);
		const avoid = par.reduce((x, a) => x + a.avoidableMs, 0);
		const total = par.reduce((x, a) => x + a.wait.sum, 0);
		neu("espera evitable de los agentes en paralelo ≤ 1 %", avoid / total <= T.avoidableShare, `${(avoid / 1000).toFixed(1)} s de ${(total / 1000).toFixed(0)} s (${((100 * avoid) / total).toFixed(1)} %)`);
		const slotKind = names.reduce((x, n) => x + an.agents[n].pendingMs["slot-kind"], 0);
		neu("ningún trabajo espera por el tipo de slot", slotKind <= 1_000, `${(slotKind / 1000).toFixed(1)} s`);
		const other = names.map((n) => an.agents[n].otherPerMessage);
		const p99 = Math.max(...other.map((o) => o.p99 ?? 0));
		const max = Math.max(...other.map((o) => o.max ?? 0));
		inv(`con capacidad, reclamado en ≤ ${T.claimP99} ms (p99) y ≤ ${T.claimMax} ms (máx)`, p99 <= T.claimP99 && max <= T.claimMax, `p99 ${p99} ms, máx ${max} ms`);
		// No starvation: nobody younger starts well before an older message that could have run.
		const late = [];
		for (const n of names.slice(0, 2)) {
			const ms = rows.filter((m) => m.to_id === n && m.created_at >= new Date(T0).toISOString() && m.started_at).sort((a, b) => a.id - b.id);
			for (const o of ms) {
				const prev = ms.filter((m) => keyOf(m) === keyOf(o) && m.id < o.id).at(-1);
				const ready = Math.max(Date.parse(o.created_at), prev ? Date.parse(prev.finished_at) : 0);
				const y = ms.find((m) => m.id > o.id && Date.parse(m.started_at) > ready + T.inversion && Date.parse(m.started_at) + T.inversion < Date.parse(o.started_at));
				// Time it could have run and did not: a place free under both caps, its agent's and the backend's.
				const free = y ? freeTime(rows, n, ready, Date.parse(o.started_at)) : 0;
				if (y) late.push({ free, s: (Date.parse(o.started_at) - Date.parse(y.started_at)) / 1000, t: `#${o.id} (slot ${o.slot}) ${((Date.parse(o.started_at) - Date.parse(y.started_at)) / 1000).toFixed(1)} s después de #${y.id} (slot ${y.slot}); su sesión venía del slot ${prev?.slot ?? "-"}` });
			}
		}
		const unjust = late.filter((x) => x.free > T.inversion);
		// With the global cap full, order between keys was never promised (@architect, #2833): reported, not failed.
		if (late.length > unjust.length) console.log(`     con el tope global lleno, ${late.length - unjust.length} de ${sent.length} inversiones entre claves > 1,5 s, la mayor ${Math.max(...late.filter((x) => x.free <= T.inversion).map((x) => x.s)).toFixed(1)} s (documentado)`);
		neu("con capacidad libre, nadie más nuevo pasa antes de un elegible", !unjust.length, late.length ? `${unjust.length} de ${sent.length}${unjust.length ? `: ${unjust.sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.t).join(" | ")}` : ""}` : "sin inversiones");
		// No starvation under the global cap: how many places freed (runs started by anyone) an older message let go
		// by while it could have run — the first of its key, its agent below its cap and its own slot free (affinity).
		const ran = rows.filter((m) => m.started_at).map((m) => ({ m, s: Date.parse(m.started_at), f: m.finished_at ? Date.parse(m.finished_at) : T1 })).sort((x, y) => x.s - y.s);
		const total_ = names.reduce((x, n) => x + capsUsed[n].cap, 0);
		let worst = { n: 0, id: null };
		let waitMax = 0; // ms as its agent's oldest that may run, its slot free all along
		for (const n of [P1, P2]) {
			const mine = ran.filter((r) => r.m.to_id === n && r.m.created_at >= new Date(T0).toISOString());
			for (const o of mine) {
				const prev = mine.filter((r) => keyOf(r.m) === keyOf(o.m) && r.m.id < o.m.id).at(-1);
				// Its agent's older messages go first, by FIFO: it lets go by only once it is the oldest that may run.
				const older = mine.filter((r) => r.m.id < o.m.id && r.s < o.s).at(-1);
				const ready = Math.max(Date.parse(o.m.created_at), prev?.f ?? 0, older?.s ?? 0);
				let passed = 0;
				for (const r of ran) {
					if (r.s <= ready || r.s >= o.s) continue;
					const on = mine.filter((x) => x.s < r.s && x.f > r.s);
					if (on.length < capsUsed[n].cap && !on.some((x) => x.m.slot === o.m.slot)) passed++;
				}
				if (passed) waitMax = Math.max(waitMax, o.s - Math.max(ready, ...mine.filter((x) => x.m.slot === o.m.slot && x.f <= o.s).map((x) => x.f)));
				if (passed > worst.n) worst = { n: passed, id: o.m.id };
			}
		}
		neu(`sin inanición: ningún elegible deja pasar más cupos que slots hay (${total_})`, worst.n <= total_, `peor ${worst.n}${worst.id ? ` (#${worst.id})` : ""}, espera de hasta ${(waitMax / 1000).toFixed(1)} s`);
		console.log(`     uso de slots: ${names.map((n) => `${n.split("-")[1]} ${(100 * an.agents[n].slotUse).toFixed(0)} % (pico ${an.agents[n].peak}/${an.agents[n].cap})`).join(" · ")}`);
		console.log(`     duración ${((T1 - T0) / 1000).toFixed(0)} s · espera p50/p90 ${an.total.wait.p50}/${an.total.wait.p90} ms · uso de ACP_MAX_RUNNING ${(100 * an.total.globalUse).toFixed(0)} % · evitable total ${(an.total.avoidableMs / 1000).toFixed(0)} s · recuperable ${(an.total.recoverableSlotMs / 1000).toFixed(0)} s`);
		for (const n of names) {
			const out = await cgroup(n);
			const [mem, pids] = out.split("\n").map(Number);
			if (Number.isFinite(mem) && mem) inv(`${n}: sin OOM`, out.split("\n").at(-1) === cg[n].split("\n").at(-1), `memory.peak ${Math.round(mem / 1048576)} MiB, pids.peak ${pids}`);
		}
	},

	// Cancels, a backend restart and a dead runner in the middle of a load: nothing lost, nothing twice.
	async chaos() {
		const P = await use("x1", 3, true);
		const S = await use("x2", 2, false);
		const keys = [];
		for (const n of [P, S]) for (let i = 0; i < 4; i++) keys.push({ n, conv: await conv(`${n} ${i}`) });
		for (const n of [P, S]) keys.push({ n, work: await work(n, `${n}-w`) });
		const sent = [];
		for (let r = 0; r < 5; r++) for (const k of keys) sent.push(await send(k.n, `esperá ${1 + (r % 3)}`, k.conv, k.work));
		const held = await send(P, "proceso 60", keys[0].conv);
		await sleep(4_000);
		const cancelled = new Set();
		const cancelSome = async () => {
			if (!hasQueue) return;
			for (const m of sent.filter((_, i) => i % 7 === 3)) {
				const r = await api("POST", `/api/acp/messages/${m.id}/cancel`, {}).catch(() => null);
				if (r?.status === 200) cancelled.add(m.id);
			}
		};
		const runs = (async () => {
			await sleep(6_000);
			await killRunners(P, [2]);
			await sleep(6_000);
			if (process.env.CRASH) execSync(process.env.CRASH, { stdio: "ignore" });
		})();
		await cancelSome();
		await runs;
		await cancelSome();
		const ds = await all([...sent, held], 400_000);
		const lost = ds.filter((m) => !TERMINAL.includes(m.state));
		const cut = ds.filter((m) => m.state === "uncertain");
		const ranCancelled = ds.filter((m) => cancelled.has(m.id) && (m.state !== "failed" || m.started_at || m.result_text));
		const failed = ds.filter((m) => m.state === "failed" && !cancelled.has(m.id));
		inv(`${sent.length + 1} mensajes con cortes en el medio: ninguno perdido ni fallado`, !lost.length && !failed.length, `${ds.filter((m) => m.state === "done").length} done, ${cancelled.size} cancelados, ${cut.length} interrumpidos${lost.length ? `; sin terminar ${lost.slice(0, 4).map((m) => `#${m.id} ${m.state}`)}` : ""}`);
		inv("I8 ningún cancelado corrió", !ranCancelled.length, ranCancelled.slice(0, 3).map((m) => `#${m.id} ${m.state}`).join(" "));
		inv("I7 a lo sumo lo del runner muerto quedó interrumpido, un intento", cut.length <= 1 && cut.every((m) => m.attempts === 1 && m.slot === 2 && m.to_id === P), cut.map((m) => `#${m.id}`).join(" "));
		// Every prompt that left is one prompt of its session: per runner log, no message was prompted twice.
		for (const n of [P, S]) {
			const twice = await exec(n, 'cd /home/developer/workspace/.st/acp/log && for f in m-*.ndjson; do c=$(grep -c "\"prompt\":" "$f"); [ "$c" -gt 1 ] && echo "$f $c"; done; true');
			const mine = twice.split("\n").filter((l) => ds.some((m) => l.startsWith(`m-${m.id}.ndjson`)));
			inv(`${n}: ningún mensaje se le mandó dos veces al agente`, !mine.length, mine.join(" "));
		}
	},

	// The same window with a queue longer than any retry (#887): ~7 min, so only when asked for.
	async longqueue() {
		if (!process.argv.includes("longqueue")) return skip("fila de más de 5 min", "solo si se pide");
		const S = await use("s", 2, false);
		const [A, B] = [await conv("A"), await conv("B")];
		const a = await send(S, "esperá 30", A);
		await inTurn(S, a);
		const b = await send(S, "esperá 330", B);
		await killRunners(S, [(await msg(a.id)).slot]);
		const ad = await done(a, 60_000);
		const r = await waitFor(async () => (await pages(S)).find((m) => m.recovery_of === a.id && TERMINAL.includes(m.state)), 420_000, 2_000);
		const bd = await done(b, 420_000);
		inv("con una ejecución de 5 min y medio en fila, el informe no se pierde", ad.state === "uncertain" && r?.state === "done" && r.conversation_id === A, r ? `#${r.id} ${r.state}` : "sin informe");
		neu("…y sale antes que ella", !!r && bd.state === "done" && bd.started_at >= r.finished_at, r ? gap(r, bd) : "");
	},

	// I10: idle slots cost the same as before 4.5 (IDLE_BASE = that number, from the base run).
	async idle() {
		const P = await use("p", 3, true);
		await use("s", 2, false);
		await sleep(25_000);
		const slots = (await agentsList()).reduce((x, a) => x + a.maxConcurrency, 0);
		const calls = async () => (await get("/api/admin/stats")).db.callsSinceBoot;
		const c0 = await calls();
		await sleep(120_000);
		const perSlotMin = ((await calls()) - c0 - 1) / slots / 2;
		const base = Number(process.env.IDLE_BASE);
		const evidence = `${perSlotMin.toFixed(2)} consultas por slot y minuto, ${slots} slots${base ? `, antes ${base}` : ""}`;
		if (base) inv("I10 en reposo no consulta más que antes (+10 %)", perSlotMin <= base * 1.1, evidence);
		else console.log(`     IDLE_BASE=${perSlotMin.toFixed(2)} (${evidence})`);
		const m = await done(await send(P, "hola", await conv("reposo")));
		const lat = Date.parse(m.started_at) - Date.parse(m.created_at);
		inv("un mensaje a un agente en reposo se reclama en ≤ 1 s", lat <= 1_000, `${lat} ms`);
	},

	// Two steps on ONE database: `upgrade-before` on the old build, swap the build, `upgrade-after` on the new.
	async "upgrade-before"() {
		const P = await use("u", 2, false);
		const [A, B] = [await conv("A"), await conv("B")];
		const w = await work(P, `${P}-w`);
		const ms = [];
		for (let i = 0; i < 2; i++) ms.push(await send(P, `antes ${i}`, A), await send(P, `antes ${i}`), await send(P, `antes ${i}`, null, w));
		await all(ms);
		const V = await use("v", 2, false);
		await done(await send(V, "hola", A));
		const vw = await work(V, `${V}-w`);
		const X = await use("x", 1, false);
		await done(await send(X, "hola", A));
		const long = await send(P, "esperá 90", A);
		await started(long);
		// Left pending across the swap: an old runner that is still alive must not run it without a credential.
		const queued = [await send(P, "credencial", B), await send(P, "hola", A)];
		writeFileSync(STATE, JSON.stringify({ RUN, known, pid, P, V, X, A, B, w, vw, long: long.id, queued: queued.map((m) => m.id) }));
		console.log(`     estado en ${STATE}; cambiá el build dentro de 80 s y corré upgrade-after`);
		process.env.KEEP = "1";
	},
	async "upgrade-after"() {
		const s = JSON.parse(readFileSync(STATE, "utf8"));
		Object.assign(known, s.known);
		Object.assign(made.agents, s.known);
		pid = made.project = s.pid;
		is45 = (await waitFor(() => view(s.P)))?.parallelConversations !== undefined;
		capsUsed[s.P] = { cap: 2, parallel: false };
		capsUsed[s.V] = { cap: 2, parallel: false };
		inv("el build nuevo es 4.5", is45);
		inv("parallel_conversations apagado en los agentes que ya existían", (await view(s.P)).parallelConversations === false);
		capsUsed[s.X] = { cap: 1, parallel: false };
		// Every idle slot of the build before, first one included: its claim was waiting for the backend to return.
		const fresh = await all([await send(s.V, "credencial", s.B), await send(s.V, "credencial", null, s.vw), await send(s.X, "credencial", s.B), await send(s.X, "credencial", s.A)]);
		for (const [i, what] of ["2 slots, conversación", "2 slots, trabajo", "1 slot, sesión nueva", "1 slot, sesión de antes"].entries())
			inv(`un mensaje enviado apenas vuelve el backend, a un agente en reposo, corre con su credencial, un intento (${what})`, /agents 200/.test(fresh[i].result_text ?? "") && fresh[i].attempts === 1, `slot ${fresh[i].slot}, intentos ${fresh[i].attempts}, ${Date.parse(fresh[i].started_at) - Date.parse(fresh[i].created_at)} ms; ${short(fresh[i].result_text, 120)}`);
		const [long, ...q] = await all([{ id: s.long }, ...s.queued.map((id) => ({ id }))], 240_000);
		inv("lo que corría durante el cambio terminó, un intento", long.state === "done" && long.attempts === 1, `${long.state}/${long.attempts}`);
		inv("lo pendiente corrió después", q.every((m) => m.state === "done"), q.map((m) => `${m.state}/${m.attempts}`).join(" "));
		inv("…con su credencial, aunque lo tomara un runner viejo", /agents 200/.test(q[0].result_text ?? ""), short(q[0].result_text, 200));
		const more = await all([await send(s.P, "después", s.A), await send(s.P, "después"), await send(s.P, "después", null, s.w)]);
		inv("conversación, sin conversación y trabajo siguen en su sesión vieja", more.every((m) => m.state === "done" && countOf(m) >= 3), more.map(countOf).join(" "));
		const cr = await done(await send(s.P, "credencial", s.A));
		inv("una sesión creada antes recibe la credencial nueva al reanudarse", /agents 200/.test(cr.result_text ?? "") && /sin ST_TOKEN/.test(cr.result_text ?? ""), short(cr.result_text, 200));
		await config(s.P, { parallelConversations: true });
		capsUsed[s.P] = { cap: 2, parallel: true, everParallel: true };
		const [x, y] = await all([await send(s.P, "esperá 6", s.A), await send(s.P, "esperá 6", s.B)]);
		inv("y activar la opción las pone en paralelo, sin reiniciar nada", overlap(x, y), gap(x, y));
	},
};

async function main() {
	const want = process.argv.slice(2);
	const run = want.length ? want : Object.keys(SECTIONS).filter((s) => !s.startsWith("upgrade"));
	for (const s of run) if (!SECTIONS[s]) throw new Error(`unknown section ${s}: ${Object.keys(SECTIONS).join(" ")}`);
	for (const s of run) {
		section = s;
		console.log(`── ${s}`);
		try {
			await SECTIONS[s]();
		} catch (err) {
			line("FAIL", "abortada", err.stack?.split("\n").slice(0, 3).join(" "));
		}
		await audit().catch((err) => line("FAIL", "auditoría", err.message));
	}
}
main()
	.catch((err) => {
		failures++;
		console.log(`FAIL ${err.message}`);
	})
	.finally(async () => {
		// This run's interruptions are its own: none stays in Pendientes.
		const inbox = (await api("GET", "/api/acp/inbox").catch(() => null))?.body?.action;
		for (const m of inbox?.interrupted ?? []) if (made.agents[m.to_id]) await api("POST", `/api/acp/messages/${m.id}/review`).catch(() => {});
		if (!process.env.KEEP) {
			for (const sid of Object.values(made.agents)) await api("DELETE", `/api/sessions/${sid}?hard=true`).catch(() => {});
			if (made.project) await api("DELETE", `/api/projects/${made.project}`).catch(() => {});
		}
		console.log(`${failures ? `${failures} FAILED` : "ALL PASS"} (build ${is45 ? "4.5" : "anterior"}: ${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts.BASE} BASE, ${counts.SKIP} SKIP)`);
		process.exit(failures ? 1 : 0);
	});
