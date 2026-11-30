#!/usr/bin/env node
// Benchmark of issue #865 (Etapa 4C, T1): the same scenarios against a LAB backend before
// (Cloudflare D1) and after (local SQLite). Loopback only; agents run `st-test-agent` (no
// model). It is a client of the HTTP/WS API: nothing here knows the engine, except that
// with PROXY set it also reads what D1 spent (d1-proxy.mjs) and stops when that latched.
//   node bench.mjs setup    users, project, topics, 2 agents × 4 slots, 6 works, 30 tasks (once)
//   node bench.mjs run      the scenarios; JSON to OUT, a Markdown table to stdout
//   node bench.mjs compare <before.json> <after.json>
// lab.sh is how it is run; see README.md for the budget and what each number is.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const env = process.env;
const num = (k, d) => (env[k] === undefined || env[k] === "" ? d : Number(env[k]));
const ST = env.ST ?? "http://127.0.0.1:3141";
const PROXY = env.PROXY || null; // http://127.0.0.1:<port>: D1 runs only
const PROBE = env.PROBE ?? "http://127.0.0.1:3199";
const STATE = env.STATE ?? "./bench-state.json";
const OUT = env.OUT ?? "./bench-result.json";
const LABEL = env.LABEL ?? "run";
const PASS = env.LAB_PASSWORD ?? "lab-password-1234";
const STOP_CMD = env.STOP_CMD;
const START_CMD = env.START_CMD;
const BACKUP_CMD = env.BACKUP_CMD; // {name}
const N = {
	warm: num("N_WARM", 10),
	send: num("N_SEND", 100),
	read: num("N_READ", 100),
	history: num("N_HISTORY", 10),
	consult: num("N_CONSULT", 15),
	slots: num("N_SLOTS", 2),
	echo: num("N_ECHO", 200),
	boot: num("N_BOOT", 5),
	backup: num("N_BACKUP", 2),
};
const ONLY = env.ONLY ? env.ONLY.split(",") : null;
const on = (s) => !ONLY || ONLY.includes(s);
for (const u of [ST, PROBE, PROXY].filter(Boolean))
	if (!["127.0.0.1", "localhost", "::1"].includes(new URL(u).hostname)) {
		console.error(`refusing to run: ${u} is not loopback (lab only, never production)`);
		process.exit(2);
	}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const log = (s) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
let cookie = "";
async function login() {
	for (const path of ["/api/auth/login", "/api/auth/register"]) {
		const r = await fetch(ST + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "labowner", password: PASS }) });
		const set = r.headers.get("set-cookie");
		if (r.ok && set) return void (cookie = set.split(";")[0]);
	}
	throw new Error("no lab login");
}
/** One request; times it to the last byte of the body. */
async function call(method, path, body) {
	const t = performance.now();
	const r = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	const text = await r.text();
	const ms = performance.now() - t;
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: r.status, body: json ?? text, ms };
}
async function ok(method, path, body, want = [200, 201, 204]) {
	const r = await call(method, path, body);
	if (!want.includes(r.status)) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
	return r;
}
async function until(what, fn, ms = 120_000, every = 500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v) return v;
		if (Date.now() > end) throw new Error(`timeout: ${what}`);
		await sleep(every);
	}
}

// ── Statistics ───────────────────────────────────────────────────────────

/** Nearest-rank percentiles; p99 of fewer than 100 samples is the maximum, and `n` says so. */
function stats(samples) {
	const a = samples.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
	const p = (q) => (a.length ? a[Math.min(a.length - 1, Math.ceil((q / 100) * a.length) - 1)] : null);
	return { n: a.length, p50: p(50), p95: p(95), p99: p(99), max: a.at(-1) ?? null };
}
const result = { label: LABEL, startedAt: new Date().toISOString(), N, phases: {}, notes: [] };
const samples = new Map();
let current = null;
const add = (op, ms) => {
	const k = `${current}|${op}`;
	if (!samples.has(k)) samples.set(k, []);
	samples.get(k).push(ms);
};

// ── What is being watched: probe (backend process) and proxy (D1) ────────

const probe = () => fetch(PROBE).then((r) => r.json());
const ledger = () => (PROXY ? fetch(`${PROXY}/__ledger`).then((r) => r.json()) : null);
class Stopped extends Error {}
async function budget() {
	const l = await ledger();
	if (l?.latched) throw new Stopped(`budget latch: ${l.latched.why}`);
	return l;
}
async function phase(name, fn) {
	if (!on(name)) return;
	log(`phase ${name}`);
	await budget();
	current = name;
	if (PROXY) await fetch(`${PROXY}/__phase`, { method: "POST", body: JSON.stringify({ name }) });
	const before = await ledger();
	const statsBefore = await d1Block();
	await probe(); // a new window
	let error = null;
	try {
		await fn();
	} catch (err) {
		error = err;
	}
	const p = await probe().catch(() => null);
	const after = await ledger();
	const ops = {};
	for (const [k, v] of samples) if (k.startsWith(`${name}|`)) ops[k.slice(name.length + 1)] = stats(v);
	const statsAfter = await d1Block();
	result.phases[name] = {
		ops,
		backend: p,
		d1: after && {
			rowsRead: after.read - before.read,
			rowsWritten: after.written - before.written,
			statements: after.statements - before.statements,
			uncounted: after.uncounted - before.uncounted,
			...(after.phases[name] ?? {}),
		},
		// The backend's own counter, to compare with the proxy's (it restarts with the process).
		backendRowsRead: statsBefore && statsAfter && statsAfter.rowsReadSinceBoot >= statsBefore.rowsReadSinceBoot ? statsAfter.rowsReadSinceBoot - statsBefore.rowsReadSinceBoot : null,
		error: error ? error.message : null,
	};
	writeFileSync(OUT, JSON.stringify(result, null, 1));
	if (error) {
		const l = await ledger();
		if (l?.latched) throw new Stopped(`budget latch: ${l.latched.why}`);
		throw error;
	}
}
async function d1Block() {
	const r = await call("GET", "/api/admin/stats?top=1").catch(() => null);
	return r?.status === 200 ? (r.body.d1 ?? null) : null;
}

// ── Live frames (/ws/acp) ────────────────────────────────────────────────

const open = (url) =>
	new Promise((yes, no) => {
		const ws = new WebSocket(url.replace(/^http/, "ws"), { headers: { cookie } });
		ws.onopen = () => yes(ws);
		ws.onerror = (e) => no(new Error(`ws: ${e.message ?? "error"}`));
	});
let live = null;
const rows = new Map(); // id → { state: first time seen here, … , row }
const waiters = new Set();
async function openLive() {
	live = await open(`${ST}/ws/acp`);
	live.onmessage = (e) => {
		const f = JSON.parse(String(e.data));
		if (f.type !== "message") return;
		const m = f.message;
		const r = rows.get(m.id) ?? { at: {} };
		r.at[m.state] ??= performance.now();
		r.row = m;
		rows.set(m.id, r);
		for (const w of [...waiters]) w();
	};
}
function frame(what, test, ms = 90_000) {
	return new Promise((yes, no) => {
		const check = () => {
			const v = test();
			if (!v) return;
			waiters.delete(check);
			clearTimeout(t);
			yes(v);
		};
		const t = setTimeout(() => {
			waiters.delete(check);
			no(new Error(`timeout: ${what}`));
		}, ms);
		waiters.add(check);
		check();
	});
}
const ended = (id) => ["done", "failed", "uncertain"].map((s) => rows.get(id)?.at[s]).find((x) => x !== undefined);

// ── Setup ────────────────────────────────────────────────────────────────

async function execIn(sid, cmd) {
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ cmd }) });
	return r.text();
}
async function setup() {
	await login();
	if (existsSync(STATE)) return void log(`setup: ${STATE} exists, nothing to do`);
	if ((await call("GET", "/api/projects")).body?.length) throw new Error("the lab already has projects but there is no state file: wipe it (lab.sh wipe)");
	const me = (await ok("GET", "/api/admin/users")).body;
	const users = Array.isArray(me) ? me : me.users;
	const owner = users.find((u) => u.username === "labowner");
	const s = { owner: owner.id ?? owner.userId, agents: ["bench-a", "bench-b"], sessions: {}, works: {} };
	if (!s.owner) throw new Error("no owner id");
	s.project = (await ok("POST", "/api/projects", { name: "Bench 4C", clientRequestId: randomUUID() })).body.projectId;
	const conv = async (title) => (await ok("POST", "/api/acp/conversations", { projectId: s.project, title, clientRequestId: randomUUID() })).body.id;
	s.convHistory = await conv("Historial");
	s.convHistory2 = await conv("Pendientes");
	s.convLive = await conv("En vivo");
	for (const name of s.agents)
		s.sessions[name] = (await ok("POST", "/api/sessions", { name: `bench ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId: s.project } })).body.sessionId;
	const agents = async () => (await ok("GET", "/api/acp/agents")).body;
	for (const name of s.agents) {
		await until(`runner of @${name}`, async () => (await agents()).find((a) => a.name === name && a.runnerSeenAt), 180_000, 1000);
		const out = await execIn(s.sessions[name], ["sh", "-c", "cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && echo repo-ok"]);
		if (!out.includes("repo-ok")) throw new Error(`git init in @${name}: ${out.slice(0, 200)}`);
		await ok("PATCH", `/api/acp/agents/${name}`, { maxConcurrency: 4 });
		s.works[name] = [];
		for (let i = 1; i <= 3; i++) {
			const id = `${name}-w${i}`;
			await ok("POST", "/api/acp/works", { agent: name, id });
			s.works[name].push(id);
		}
	}
	// The board: 3 goals, 27 children, spread over the columns (production: 31 tasks).
	for (let g = 0; g < 3; g++) {
		const goal = (await ok("POST", "/api/acp/tasks", { projectId: s.project, title: `Objetivo ${g}`, goal: true, coordinator: s.agents[0] })).body;
		for (let i = 0; i < 9; i++) {
			const t = (await ok("POST", "/api/acp/tasks", { parentId: goal.id, title: `Tarea ${g}.${i}`, assignee: s.agents[i % 2], reviewer: s.agents[(i + 1) % 2] })).body;
			if (i % 3) await ok("PATCH", `/api/acp/tasks/${t.id}`, { version: t.version, status: i % 3 === 1 ? "doing" : "review" });
		}
	}
	writeFileSync(STATE, JSON.stringify(s));
	log("setup done");
}

// ── Scenarios ────────────────────────────────────────────────────────────

let S;
const post = (to, body, work) =>
	ok("POST", "/api/acp/messages", { to, body, conversationId: S.convLive, clientId: randomUUID(), ...(work ? { work } : {}) }, [201]);

/** Send → claim → settle of one message: each leg as a client sees it. */
async function message(to, body, record, work) {
	const t = performance.now();
	const r = await post(to, body, work);
	const id = r.body.id;
	await frame(`message ${id} ended`, () => ended(id));
	const at = rows.get(id).at;
	if (!at.done) throw new Error(`message ${id} ended ${rows.get(id).row.state}`);
	if (record) {
		add("enviar (POST)", r.ms);
		add("enviar → tomado", at.running - t);
		add("tomado → terminado", at.done - at.running);
		add("enviar → terminado", at.done - t);
	}
	return id;
}
async function times(n, warm, fn) {
	for (let i = 0; i < n + warm; i++) {
		if (i % 20 === 0) await budget();
		await fn(i >= warm);
	}
}
const timed = async (record, op, path) => {
	const r = await ok("GET", path, undefined, [200]);
	if (record) add(op, r.ms);
	return r.body;
};
async function historyPages(record) {
	const t = performance.now();
	let before = "";
	let n = 0;
	for (;;) {
		const r = await ok("GET", `/api/acp/conversations/${S.convHistory}/feed${before}`, undefined, [200]);
		if (record) add("página de 100", r.ms);
		const page = r.body.messages;
		n += page.length;
		if (page.length < 100) break;
		before = `?before=${page[0].id}`;
	}
	if (n !== S.history) throw new Error(`history has ${n} messages, expected ${S.history}`);
	if (record) add(`recorrer ${n} mensajes`, performance.now() - t);
}

/** Round trip of one typed character through /ws/sessions: xterm → tmux → xterm. */
async function echoClient(n, every, record, stop = () => false) {
	const sid = S.sessions[S.agents[0]];
	const tab = await ok("POST", `/api/sessions/${sid}/tabs`, { label: "bench" });
	const ws = await open(`${ST}/ws/sessions/${sid}?tab=${tab.body.tabId ?? tab.body.id}&cols=100&rows=30`);
	let buf = "";
	let wake = null;
	ws.onmessage = (e) => {
		const m = JSON.parse(String(e.data));
		if (m.type === "output") buf += m.data;
		wake?.();
	};
	const type = (data) => ws.send(JSON.stringify({ type: "input", data }));
	const seen = async (needle, ms = 10_000) => {
		const end = Date.now() + ms;
		while (!buf.includes(needle)) {
			if (Date.now() > end) throw new Error(`terminal: no echo of ${JSON.stringify(needle)}`);
			await new Promise((r) => {
				wake = r;
				setTimeout(r, 50);
			});
		}
	};
	try {
		await sleep(1500);
		// `cat` in raw-ish mode: the tty echoes each character once, nothing else prints.
		type("stty -icanon; clear; cat > /dev/null\r");
		await sleep(1500);
		const letters = "abcdefghijklmnopqrstuvwxyz";
		for (let i = 0; i < n + 10 && !stop(); i++) {
			const c = letters[i % 26];
			buf = "";
			const t = performance.now();
			type(c);
			await seen(c);
			if (i >= 10 && record) add(record, performance.now() - t);
			if (i % 60 === 59) type("\r"); // never a wrapped line
			await sleep(every);
		}
		type("\u0003");
		await sleep(100);
	} finally {
		ws.close();
		await call("DELETE", `/api/sessions/${sid}/tabs/${tab.body.tabId ?? tab.body.id}`);
	}
}
/** What a person with the app open asks, one request each `pace` ms (or as fast as answers come, when slower). */
async function readLoad(stop, pace) {
	const paths = [
		["tema", `/api/acp/conversations/${S.convLive}/feed`],
		["tablero", `/api/acp/tasks?project=${S.project}`],
		["pendientes", "/api/acp/inbox"],
		["agentes", "/api/acp/agents"],
	];
	const t0 = performance.now();
	for (let i = 0; !stop(); i++) {
		const [op, p] = paths[i % paths.length];
		const r = await ok("GET", p, undefined, [200]);
		add(`${op} (bajo carga)`, r.ms);
		await sleep(Math.max(0, t0 + (i + 1) * pace - performance.now()));
	}
}
/** 8 messages at once — 2 default contexts and 6 works — each busy for `secs`. */
async function eightSlots(secs) {
	const ids = [];
	for (const a of S.agents) for (const w of [null, ...S.works[a]]) ids.push((await post(a, `esperá ${secs}`, w)).body.id);
	return ids;
}

/** The person has seen everything so far: with 1,000 unread the topics list would count them all, every time. */
async function markRead() {
	for (const c of [S.convHistory, S.convHistory2, S.convLive]) await ok("POST", `/api/acp/conversations/${c}/read`, { at: new Date().toISOString() });
}

async function run() {
	S = JSON.parse(readFileSync(STATE, "utf8"));
	S.history = num("HISTORY", 1000);
	await login();
	const p0 = await probe();
	const b0 = await ledger();
	// What a whole run costs (README, "Presupuesto"): started with less, it would be cut half way.
	const need = { read: num("NEED_READ", 150_000), written: num("NEED_WRITTEN", 5_000) };
	if (b0 && (b0.latched || b0.cap.read - b0.read < need.read || b0.cap.written - b0.written < need.written))
		throw new Stopped(`the day has ${b0.cap.read - b0.read} rows to read and ${b0.cap.written - b0.written} to write left, a run needs ${need.read} / ${need.written}: run it after 00:00 UTC`);
	result.env = { node: p0.node, sqlite: p0.sqlite, host: process.version, st: ST, engine: PROXY ? "d1 (proxy)" : (env.ENGINE ?? "local") };
	await openLive();
	const inWarm = async () => {
		// Connections open and hot, works' ACP sessions created: none of it is measured.
		for (const a of S.agents) for (const w of [null, ...S.works[a]]) await message(a, "calentar", false, w);
		await times(N.warm, 0, async () => {
			await timed(false, "", `/api/acp/conversations/${S.convLive}/feed`);
			await timed(false, "", `/api/acp/tasks?project=${S.project}`);
		});
	};
	await phase("calentamiento", async () => {
		await markRead();
		await inWarm();
	});
	let k = 0;
	await phase("envio-y-claim", () =>
		times(N.send, 3, async (rec) => {
			if (k++ % 20 === 0) await markRead(); // as with the topic on screen; not timed
			await message(S.agents[0], "hola", rec);
		}),
	);
	await phase("abrir-conversacion", async () => {
		await markRead();
		await times(N.read, N.warm, async (rec) => {
			// What the app asks on opening a topic: the topics list, then the topic. (Its read
			// mark is a write; it is left out so 100 openings fit the budget.)
			const t = performance.now();
			await timed(rec, "lista de temas", `/api/acp/projects/${S.project}/conversations`);
			await timed(rec, "tema", `/api/acp/conversations/${S.convHistory}/feed`);
			if (rec) add("abrir (los dos)", performance.now() - t);
		});
	});
	await phase("historial", () => times(N.history, 1, historyPages));
	await phase("tablero-y-pendientes", async () => {
		await markRead();
		await times(N.read, N.warm, async (rec) => {
			await timed(rec, "tablero", `/api/acp/tasks?project=${S.project}`);
			await timed(rec, "resumen de tareas", `/api/acp/tasks/summary?project=${S.project}`);
			await timed(rec, "pendientes", "/api/acp/inbox");
			await timed(rec, "agentes", "/api/acp/agents");
		});
	});
	await phase("consulta-entre-agentes", () =>
		times(N.consult, 1, async (rec) => {
			const [a, b] = S.agents;
			const t = performance.now();
			const id = (await post(a, `consultá a @${b}: estado`)).body.id;
			// The chain: post → a's turn → request to b → b's turn → reply to a → a's turn.
			const reply = await frame(`reply under ${id}`, () => [...rows.values()].find((r) => r.row.root_id === id && r.row.kind === "reply" && r.at.done));
			if (rec) {
				add("cadena completa", reply.at.done - t);
				const req = [...rows.values()].find((r) => r.row.root_id === id && r.row.kind === "request");
				add("pedido a b → tomado", req.at.running - req.at.pending);
				add("respuesta → tomada", reply.at.running - reply.at.pending);
			}
		}),
	);
	await phase("terminal-en-reposo", () => echoClient(N.echo, 20, "eco de un carácter"));
	await phase("8-slots", async () => {
		await markRead();
		for (let k = 0; k < N.slots; k++) {
			let over = false;
			const t = performance.now();
			const ids = await eightSlots(12);
			await frame("8 running at once", () => ids.every((id) => rows.get(id)?.at.running !== undefined));
			for (const id of ids) add("enviar → tomado (8 a la vez)", rows.get(id).at.running - t);
			const loads = [readLoad(() => over, 300), readLoad(() => over, 300), echoClient(300, 20, "eco de un carácter (bajo carga)", () => over)];
			// A worker that fails stops with the phase, not as an unhandled rejection meanwhile.
			const all = Promise.allSettled(loads);
			const peak = ids.filter((id) => ended(id) === undefined).length;
			await frame("8 ended", () => ids.every((id) => ended(id) !== undefined)).finally(() => {
				over = true;
			});
			for (const r of await all) if (r.status === "rejected") throw r.reason;
			if (peak !== 8) result.notes.push(`8-slots round ${k}: ${peak} of 8 still running when the load started`);
			for (const id of ids) if (!rows.get(id).at.done) throw new Error(`message ${id}: ${rows.get(id).row.state}`);
		}
	});
	if (BACKUP_CMD)
		await phase("backup-con-actividad", async () => {
			for (let k = 0; k < N.backup; k++) {
				await budget();
				let over = false;
				const load = Promise.allSettled([
					readLoad(() => over, 200),
					(async () => {
						while (!over) await message(S.agents[1], "hola", false);
					})(),
				]);
				await sleep(1000);
				const t = performance.now();
				let failed = null;
				try {
					await sh(BACKUP_CMD.replaceAll("{name}", `bench-${Date.now()}`));
					add("backup", performance.now() - t);
				} catch (err) {
					failed = err;
				}
				// The same window of activity whatever the backup takes: enough samples to compare.
				await sleep(Math.max(0, t + 8000 - performance.now()));
				over = true;
				for (const r of await load) if (r.status === "rejected") throw r.reason;
				if (failed) throw failed;
			}
		});
	if (STOP_CMD && START_CMD)
		await phase("arranque", async () => {
			live.onclose = null;
			for (let k = 0; k < N.boot; k++) {
				await budget();
				await sh(STOP_CMD);
				const down = await fetch(`${ST}/api/auth/status`).then(() => false, () => true);
				if (!down) throw new Error("the backend still answers after STOP_CMD");
				const t = performance.now();
				await sh(START_CMD);
				await until("backend up", async () => (await fetch(`${ST}/api/auth/status`).catch(() => null))?.ok, 120_000, 20);
				add("start → responde", performance.now() - t);
				// From the process's own start (without the container's): what the engine changes.
				add("proceso → responde", (await probe()).uptimeMs);
				await sleep(3000);
			}
		});
	const b1 = await ledger();
	result.endedAt = new Date().toISOString();
	result.budget = b1 && { day: b1.day, cap: b1.cap, spentByThisRun: { read: b1.read - b0.read, written: b1.written - b0.written }, spentToday: { read: b1.read, written: b1.written }, elsewhere: { read: b1.elsewhereRead, written: b1.elsewhereWritten }, uncounted: b1.uncounted, refused: b1.refused, dearest: { read: b1.maxReadStmt, written: b1.maxWrittenStmt }, latched: b1.latched };
}
async function sh(cmd) {
	// Async on purpose: the live socket and the load must keep running meanwhile.
	const { exec } = await import("node:child_process");
	return new Promise((yes, no) => exec(cmd, { maxBuffer: 64 << 20, timeout: 600_000 }, (err, out, errOut) => (err ? no(new Error(`${cmd.slice(0, 60)}…: ${(errOut || err.message).slice(-400)}`)) : yes(out))));
}

// ── Report ───────────────────────────────────────────────────────────────

const f = (x, d = 1) => (x === null || x === undefined ? "—" : Number(x).toFixed(d));
function report(r) {
	const out = [`### ${r.label} — ${r.env?.engine ?? "?"}, ${r.startedAt} → ${r.endedAt ?? "cortado"}`, `Node del backend ${r.env?.node}, SQLite de ese Node ${r.env?.sqlite}, Node del cliente ${r.env?.host}. Tiempos en ms, vistos por el cliente; percentiles por rango más cercano (con n < 100 el p99 es el máximo).`, "", "| Escenario | Operación | n | p50 | p95 | p99 | máx |", "|---|---|---|---|---|---|---|"];
	for (const [name, p] of Object.entries(r.phases)) for (const [op, s] of Object.entries(p.ops)) out.push(`| ${name} | ${op} | ${s.n} | ${f(s.p50)} | ${f(s.p95)} | ${f(s.p99)} | ${f(s.max)} |`);
	out.push("", "| Escenario | event loop p50 / p99 / máx (ms) | CPU proceso | CPU contenedor | RSS / pico (MiB) | memoria del contenedor (MiB) |", "|---|---|---|---|---|---|");
	for (const [name, p] of Object.entries(r.phases)) {
		const b = p.backend;
		if (b) out.push(`| ${name} | ${f(b.eventLoopDelayMs.p50)} / ${f(b.eventLoopDelayMs.p99)} / ${f(b.eventLoopDelayMs.max)} | ${f(b.processCpuPct)} % | ${f(b.containerCpuPct)} % | ${f(b.rssMiB, 0)} / ${f(b.rssPeakMiB, 0)} | ${f(b.containerMemMiB, 0)} |`);
	}
	if (Object.values(r.phases).some((p) => p.d1)) {
		out.push("", "| Escenario | sentencias | filas leídas (proxy) | filas leídas (contador del backend) | filas escritas | D1 p50 / p95 / p99 (ms) | conexiones nuevas | sin contar |", "|---|---|---|---|---|---|---|---|");
		for (const [name, p] of Object.entries(r.phases)) if (p.d1) out.push(`| ${name} | ${p.d1.statements} | ${p.d1.rowsRead} | ${p.backendRowsRead ?? "—"} | ${p.d1.rowsWritten} | ${f(p.d1.upstreamMs?.p50)} / ${f(p.d1.upstreamMs?.p95)} / ${f(p.d1.upstreamMs?.p99)} | ${p.d1.newConnections ?? 0} | ${p.d1.uncounted} |`);
	}
	if (r.budget) out.push("", `Gasto de esta corrida: **${r.budget.spentByThisRun.read} filas leídas, ${r.budget.spentByThisRun.written} escritas**. Del día ${r.budget.day} (UTC): ${r.budget.spentToday.read} / ${r.budget.cap.read} leídas, ${r.budget.spentToday.written} / ${r.budget.cap.written} escritas (declaradas de otros scripts: ${r.budget.elsewhere.read} / ${r.budget.elsewhere.written}); sin contar ${r.budget.uncounted}, rechazadas ${r.budget.refused}, traba: ${r.budget.latched?.why ?? "no"}.`);
	for (const [name, p] of Object.entries(r.phases)) if (p.error) out.push("", `**${name} se cortó:** ${p.error}`);
	for (const n of r.notes ?? []) out.push("", `Nota: ${n}`);
	return out.join("\n");
}
function compare(a, b) {
	const out = [`| Escenario | Operación | p50 ${a.label} → ${b.label} | veces | p95 | p99 |`, "|---|---|---|---|---|---|"];
	for (const [name, p] of Object.entries(a.phases))
		for (const [op, s] of Object.entries(p.ops)) {
			const t = b.phases[name]?.ops[op];
			if (t) out.push(`| ${name} | ${op} | ${f(s.p50)} → ${f(t.p50)} | ${f(s.p50 / t.p50)}× | ${f(s.p95)} → ${f(t.p95)} | ${f(s.p99)} → ${f(t.p99)} |`);
		}
	for (const [name, p] of Object.entries(a.phases)) {
		const q = b.phases[name];
		if (p.backend && q?.backend) out.push(`| ${name} | event loop p99 | ${f(p.backend.eventLoopDelayMs.p99)} → ${f(q.backend.eventLoopDelayMs.p99)} | | | |`);
	}
	return out.join("\n");
}

const [cmd, x, y] = process.argv.slice(2);
if (cmd === "setup") {
	await setup().catch((err) => {
		console.error(`STOPPED: ${err.message}`);
		process.exitCode = 1;
	});
} else if (cmd === "run") {
	await run().catch((err) => {
		result.stopped = err.message;
		console.error(`STOPPED: ${err.message}`);
		process.exitCode = err instanceof Stopped ? 4 : 1;
	});
	live?.close();
	writeFileSync(OUT, JSON.stringify(result, null, 1));
	console.log(report(result));
	process.exit(process.exitCode ?? 0);
} else if (cmd === "compare") console.log(compare(JSON.parse(readFileSync(x, "utf8")), JSON.parse(readFileSync(y, "utf8"))));
else {
	console.error("usage: bench.mjs setup | run | compare <before.json> <after.json>");
	process.exit(2);
}
