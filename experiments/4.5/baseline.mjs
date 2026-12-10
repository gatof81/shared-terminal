#!/usr/bin/env node
// Baseline of Etapa 4.5 (#841, T1): how long messages wait, and how much of that wait happened while the
// agent had a free slot and the global cap was not reached. Reads one SQLite snapshot (a backup's db.sqlite,
// mode=ro + immutable: never the live file) and prints markdown, plus JSON with --json <file>. No message
// text, title or id leaves the database: agent names, times and counts only.
//
//   node baseline.mjs <db.sqlite> --max-running <ACP_MAX_RUNNING> [--days 14] [--since ISO] [--until ISO]
//        [--cap agent=n]… [--json out.json]
//
// The same script measures the lab before and after 4.5 (--since/--until around the load).
//
// What it can know. A row keeps only its LAST start, so a message with attempts ≥ 2 (released, requeued) is
// left out of the waits and counted apart; its last run still occupies its slot. The agent's
// max_concurrency and the global cap are today's: they have no history (--cap / --max-running override).
//
// At every instant, each pending message of an agent is in exactly one class:
//   agent-full / global-full   no capacity: nothing to gain
//   same-session               its key K runs, or an older one of the same K is pending (any design waits).
//                              K = the work, else the conversation in the main checkout
//   checkout                   ANOTHER conversation runs in the main checkout, with a slot free
//   slot-kind                  a work's message with only slot 1 free (slots ≥ 2 busy): the old reservation
//   other                      capacity and no visible reason: claim latency, runner or backend down, login,
//                              a slot held by a persistent process
// "checkout" + "slot-kind" is the number 4.5 takes to ~0. Two units: message-seconds (every message waiting)
// and recoverable slot-seconds (at most as many as the slots that were free: what could really have run).
import { realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const CLASSES = ["agent-full", "global-full", "same-session", "checkout", "slot-kind", "other"];
const iso = (t) => new Date(t).toISOString();

/** `agents`: {name, cap, parallel}; `rows` / `questions`: as their tables. Times in ms. */
export function analyse({ agents, rows, questions, maxRunning, T0, T1 }) {
	const byName = new Map(agents.map((a) => [a.name, a]));
	const ms = [];
	let retried = 0;
	let gone = 0;
	for (const r of rows) {
		const created = Date.parse(r.created_at);
		const started = r.started_at ? Date.parse(r.started_at) : null;
		const finished = r.state === "pending" || r.state === "running" ? null : r.finished_at ? Date.parse(r.finished_at) : started;
		const m = { id: r.id, to: r.to_id, from: r.from_id, slot: r.slot, context: r.context, conv: r.conversation_id, created, started, finished, state: r.state };
		m.key = r.context !== null ? `w:${r.context}` : `c:${r.conversation_id ?? ""}`;
		m.retried = r.attempts > 1 || (r.state === "pending" && r.attempts > 0);
		if (m.retried && created >= T0 && byName.has(m.to)) retried++;
		// Pending: from creation to its (only) start, or to its end when it never started, or still.
		m.wait = m.retried || r.from_id === "system" ? null : [created, started ?? finished ?? T1];
		m.run = started !== null && r.state !== "pending" ? [started, finished ?? T1] : null;
		m.ask = [];
		if (!byName.has(m.to)) {
			// A deleted agent: no capacity of its own to judge, but its runs took the global cap.
			gone++;
			m.to = null;
			m.wait = null;
		}
		ms.push(m);
	}
	const byId = new Map(ms.map((m) => [m.id, m]));
	for (const q of questions) {
		const m = byId.get(q.message_id);
		if (m?.run) m.ask.push([Date.parse(q.created_at), q.answered_at ? Date.parse(q.answered_at) : m.run[1]]);
	}

	// ── The sweep: one segment between every two consecutive edges ──
	const stat = () => ({ msg: Object.fromEntries(CLASSES.map((c) => [c, 0])), recoverable: 0, checkoutAsking: 0, busy: 0, any: 0, peak: 0, hit: new Set(), other: new Map() });
	const S = new Map(agents.map((a) => [a.name, stat()]));
	let globalFull = 0;
	const clamp = (t) => Math.min(Math.max(t, T0), T1);
	const edges = new Map();
	const edge = (t, fn) => {
		if (!edges.has(t)) edges.set(t, []);
		edges.get(t).push(fn);
	};
	const pending = new Map(agents.map((a) => [a.name, new Map()]));
	const running = new Map([...agents.map((a) => a.name), null].map((n) => [n, new Map()]));
	for (const m of ms) {
		if (m.wait && m.wait[1] > T0 && m.wait[0] < T1 && m.wait[1] > m.wait[0]) {
			edge(clamp(m.wait[0]), () => pending.get(m.to).set(m.id, m));
			edge(clamp(m.wait[1]), () => pending.get(m.to).delete(m.id));
		}
		if (m.run && m.run[1] > T0 && m.run[0] < T1 && m.run[1] > m.run[0]) {
			edge(clamp(m.run[0]), () => running.get(m.to).set(m.id, m));
			edge(clamp(m.run[1]), () => running.get(m.to).delete(m.id));
		}
		for (const [a, b] of m.ask) for (const t of [a, b]) if (t > T0 && t < T1) edge(t, () => {});
	}
	const times = [...new Set([T0, ...edges.keys(), T1])].sort((a, b) => a - b);
	for (let i = 0; i < times.length; i++) {
		const t = times[i];
		for (const fn of edges.get(t) ?? []) fn();
		const next = times[i + 1];
		if (next === undefined) break;
		const d = next - t;
		let total = 0;
		for (const r of running.values()) total += r.size;
		const freeGlobal = maxRunning - total;
		if (freeGlobal <= 0) globalFull += d;
		for (const [name, st] of S) {
			const run = [...running.get(name).values()];
			const cap = byName.get(name).cap;
			st.busy += run.length * d;
			if (run.length) st.any += d;
			st.peak = Math.max(st.peak, run.length);
			const free = cap - run.length;
			const seen = new Set();
			let heads = 0;
			for (const m of [...pending.get(name).values()].sort((a, b) => a.id - b.id)) {
				let cls;
				const head = !seen.has(m.key);
				seen.add(m.key);
				const inCheckout = run.find((x) => x.context === null);
				if (free <= 0) cls = "agent-full";
				else if (freeGlobal <= 0) cls = "global-full";
				else if (!head || run.some((x) => x.key === m.key)) cls = "same-session";
				else if (m.context === null && inCheckout) cls = "checkout";
				else if (m.context !== null && cap > 1 && run.filter((x) => x.slot !== 1).length >= cap - 1) cls = "slot-kind";
				else cls = "other";
				st.msg[cls] += d;
				if (cls === "checkout" || cls === "slot-kind") {
					heads++;
					st.hit.add(m.id);
				}
				if (cls === "checkout" && inCheckout.ask.some(([a, b]) => a <= t && t < b)) st.checkoutAsking += d;
				if (cls === "other") st.other.set(m.id, (st.other.get(m.id) ?? 0) + d);
			}
			st.recoverable += Math.min(heads, Math.max(free, 0), Math.max(freeGlobal, 0)) * d;
		}
	}

	// ── Result ──
	const pct = (a, p) => (a.length ? a[Math.max(0, Math.ceil((p / 100) * a.length) - 1)] : null);
	const dist = (a) => {
		const s = [...a].sort((x, y) => x - y);
		return { n: s.length, p50: pct(s, 50), p90: pct(s, 90), p99: pct(s, 99), max: s.at(-1) ?? null, sum: s.reduce((x, y) => x + y, 0) };
	};
	const waitsOf = (f) => dist(ms.filter((m) => m.wait && m.started !== null && m.created >= T0 && m.created < T1 && f(m)).map((m) => m.started - m.created));
	const span = T1 - T0;
	const out = { window: { from: iso(T0), to: iso(T1), hours: span / 3_600_000 }, maxRunning, globalFullMs: globalFull, retried, toDeletedAgents: gone, agents: {} };
	const sum = stat();
	for (const a of agents) {
		const st = S.get(a.name);
		for (const c of CLASSES) sum.msg[c] += st.msg[c];
		for (const k of ["recoverable", "checkoutAsking", "busy"]) sum[k] += st[k];
		const o = dist(st.other.values());
		out.agents[a.name] = {
			cap: byName.get(a.name).cap,
			parallel: a.parallel === null ? null : Boolean(a.parallel),
			messages: ms.filter((m) => m.to === a.name && m.created >= T0 && m.created < T1).length,
			wait: waitsOf((m) => m.to === a.name),
			waitOwner: waitsOf((m) => m.to === a.name && m.from === "owner"),
			waitCheckout: waitsOf((m) => m.to === a.name && m.context === null),
			waitWork: waitsOf((m) => m.to === a.name && m.context !== null),
			slotUse: st.busy / (byName.get(a.name).cap * span),
			anyRunning: st.any / span,
			peak: st.peak,
			pendingMs: st.msg,
			avoidableMs: st.msg.checkout + st.msg["slot-kind"],
			avoidableMessages: st.hit.size,
			recoverableSlotMs: st.recoverable,
			checkoutBlockerAskingMs: st.checkoutAsking,
			otherPerMessage: o,
		};
	}
	out.total = {
		wait: waitsOf(() => true),
		waitOwner: waitsOf((m) => m.from === "owner"),
		pendingMs: sum.msg,
		avoidableMs: sum.msg.checkout + sum.msg["slot-kind"],
		recoverableSlotMs: sum.recoverable,
		checkoutBlockerAskingMs: sum.checkoutAsking,
		slotUse: sum.busy / (agents.reduce((n, a) => n + byName.get(a.name).cap, 0) * span),
		globalUse: sum.busy / (maxRunning * span),
	};
	return out;
}

function main() {
	const args = process.argv.slice(2);
	const opts = { cap: {} };
	let file = null;
	for (let i = 0; i < args.length; i++) {
		if (!args[i].startsWith("--")) file = args[i];
		else if (args[i] === "--cap") {
			const [name, n] = (args[++i] ?? "").split("=");
			opts.cap[name] = Number(n);
		} else opts[args[i].slice(2)] = args[++i];
	}
	const maxRunning = Number(opts["max-running"]);
	if (!file || !Number.isInteger(maxRunning) || maxRunning < 1) {
		console.error("usage: baseline.mjs <db.sqlite> --max-running N [--days 14] [--since ISO] [--until ISO] [--cap agent=n] [--json out]");
		process.exit(2);
	}
	const url = pathToFileURL(resolve(file));
	url.search = "mode=ro&immutable=1";
	const db = new DatabaseSync(url, { readOnly: true });
	const cols = (t) => new Set(db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((r) => r.name));
	const pc = cols("acp_agents").has("parallel_conversations");
	const agents = db
		.prepare(`SELECT owner_user_id, name, max_concurrency AS cap, ${pc ? "parallel_conversations" : "NULL"} AS parallel FROM acp_agents ORDER BY name`)
		.all();
	if (new Set(agents.map((a) => a.owner_user_id)).size > 1) throw new Error("more than one owner: agent names are not unique");
	for (const a of agents) a.cap = opts.cap[a.name] ?? a.cap;
	// The snapshot's own clock: the newest time written in it.
	const end = db.prepare("SELECT MAX(MAX(created_at), MAX(COALESCE(started_at, '')), MAX(COALESCE(finished_at, ''))) AS t FROM agent_messages").get().t;
	if (!end) throw new Error("agent_messages is empty");
	const T1 = Date.parse(opts.until ?? end);
	const T0 = opts.since ? Date.parse(opts.since) : T1 - Number(opts.days ?? 14) * 86_400_000;
	if (!(T0 < T1)) throw new Error("empty window");
	const rows = db
		.prepare(
			`SELECT id, from_id, to_id, state, attempts, created_at, started_at, finished_at, slot, context, conversation_id FROM agent_messages
			 WHERE created_at <= ? AND (state IN ('pending', 'running') OR COALESCE(finished_at, started_at, created_at) >= ?) ORDER BY id`,
		)
		.all(iso(T1), iso(T0));
	const questions = db.prepare("SELECT message_id, created_at, answered_at, state FROM agent_questions WHERE message_id IS NOT NULL").all();
	const out = analyse({ agents, rows, questions, maxRunning, T0, T1 });
	if (opts.json) writeFileSync(opts.json, JSON.stringify(out, null, 1));

	const f = (v) => {
		if (v === null) return "—";
		const s = v / 1000;
		return s < 10 ? `${s.toFixed(2)} s` : s < 120 ? `${s.toFixed(0)} s` : s < 7200 ? `${(s / 60).toFixed(1)} min` : `${(s / 3600).toFixed(1)} h`;
	};
	const p = (v) => `${(v * 100).toFixed(1)} %`;
	const line = (...c) => console.log(`| ${c.join(" | ")} |`);
	const table = (...h) => {
		line(...h);
		line(...h.map(() => "---"));
	};
	console.log(`Ventana ${out.window.from} → ${out.window.to} (${out.window.hours.toFixed(1)} h) · ACP_MAX_RUNNING ${maxRunning} · tope global alcanzado ${f(out.globalFullMs)} (${p(out.globalFullMs / (T1 - T0))})`);
	console.log(`Fuera de las esperas: ${out.retried} mensajes con más de un intento; ${out.toDeletedAgents} a agentes que ya no existen.\n`);
	console.log("**Espera** (`started_at − created_at`)\n");
	table("agente", "slots", "mensajes", "p50", "p90", "p99", "máx", "total", "p90 checkout", "p90 trabajo", "p90 de la persona");
	const w = (name, cap, n, a) => line(name, cap, n, f(a.wait.p50), f(a.wait.p90), f(a.wait.p99), f(a.wait.max), f(a.wait.sum), f(a.waitCheckout?.p90 ?? null), f(a.waitWork?.p90 ?? null), f(a.waitOwner.p90));
	for (const [n, a] of Object.entries(out.agents)) w(`@${n}`, `${a.cap}${a.parallel ? " ∥" : ""}`, a.messages, a);
	w("**total**", "", out.total.wait.n, out.total);
	console.log("\n**Uso de slots**\n");
	table("agente", "uso medio de sus slots", "tiempo con algo corriendo", "pico simultáneo");
	for (const [n, a] of Object.entries(out.agents)) line(`@${n}`, p(a.slotUse), p(a.anyRunning), `${a.peak} de ${a.cap}`);
	line("**total**", `${p(out.total.slotUse)} (de ACP_MAX_RUNNING: ${p(out.total.globalUse)})`, "", "");
	console.log("\n**En qué se fue la espera** (mensaje·tiempo). «Evitable» = checkout + slot-kind, con slot libre y tope global sin alcanzar: lo que 4.5 lleva a ~0.\n");
	table("agente", "agente lleno", "tope global", "misma sesión", "**checkout: otra conversación**", "**slot-kind**", "otro", "**evitable**", "mensajes", "slot·tiempo recuperable", "…con el que bloquea esperando a la persona");
	const c = (name, a, n) => line(name, ...CLASSES.map((k) => f(a.pendingMs[k])), `**${f(a.avoidableMs)}**`, n, f(a.recoverableSlotMs), f(a.checkoutBlockerAskingMs));
	for (const [n, a] of Object.entries(out.agents)) c(`@${n}`, a, a.avoidableMessages);
	c("**total**", out.total, Object.values(out.agents).reduce((x, a) => x + a.avoidableMessages, 0));
	console.log("\n«Otro», por mensaje (latencia del claim si es chico; runner o backend detenido, login o slot retenido si es grande):\n");
	table("agente", "mensajes", "p50", "p90", "máx");
	for (const [n, a] of Object.entries(out.agents)) line(`@${n}`, a.otherPerMessage.n, f(a.otherPerMessage.p50), f(a.otherPerMessage.p90), f(a.otherPerMessage.max));
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) main();
