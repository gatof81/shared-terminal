#!/usr/bin/env node
// Dataset of the benchmark (issue #865, T1), written straight into the LAB database:
// 1,000 finished messages of history cost ~13,000 rows written even this way (a row
// plus its 10 indexes, plus the topic's activity trigger), and several times more
// through the API — over the 10,000/day budget, so it is resumable: run it again
// another day and it continues where it stopped.
//   node seed.mjs guard                  refuses a database that is not this lab's
//   node seed.mjs wipe                   guard, then drops every table (backend stopped)
//   node seed.mjs history '<state json>' the history topic + what Pendientes shows
// Target: D1 through the counting proxy (D1_API_BASE + the backend's three variables),
// or a SQLite file (SQLITE_FILE, backend stopped). Never prints the credentials.
const env = process.env;
const TOTAL = Number(env.HISTORY ?? 1000);
const BATCH = 25;

let query;
let left = async () => Number.POSITIVE_INFINITY; // rows the day still lets us write
if (env.SQLITE_FILE) {
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(env.SQLITE_FILE);
	db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
	query = async (sql, params = []) => db.prepare(sql).all(...params);
} else {
	const base = env.D1_API_BASE || "http://unset.invalid";
	// Without the proxy there is no cap, and this does not run. The rehearsal's shim (no
	// Cloudflare, no budget to keep) is the one other target, told by its host name.
	const shim = /-shim$/.test(new URL(base).hostname);
	const ledger = shim ? null : await fetch(`${base}/__ledger`).then((r) => r.json()).catch(() => null);
	if (!shim && !ledger?.cap) {
		console.error("D1_API_BASE does not point at d1-proxy.mjs: no budget, refusing to run");
		process.exit(2);
	}
	left = async () => {
		if (shim) return Number.POSITIVE_INFINITY;
		const l = await fetch(`${base}/__ledger`).then((r) => r.json());
		return l.latched ? 0 : l.cap.written - l.written;
	};
	const url = `${base}/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${env.D1_DATABASE_ID}/query`;
	query = async (sql, params = [], reserve = {}) => {
		const r = await fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
				"content-type": "application/json",
				"x-bench-reserve-read": String(reserve.read ?? 0),
				"x-bench-reserve-written": String(reserve.written ?? 0),
			},
			body: JSON.stringify({ sql, params }),
		});
		const d = await r.json();
		if (!d.success) throw new Error(`${r.status} ${(d.errors ?? []).map((e) => `${e.code} ${e.message}`).join(", ")}`);
		return d.result[0].results;
	};
}

const tables = async () =>
	(await query("SELECT name, sql FROM sqlite_master WHERE type = 'table'")).filter((t) => !/^(sqlite_|_cf_|d1_)/.test(t.name));

/** The lab's database holds nobody but the labs' own users. */
async function guard() {
	const t = await tables();
	if (!t.some((x) => x.name === "users")) return t;
	const users = (await query("SELECT username FROM users LIMIT 5")).map((u) => u.username);
	const foreign = users.filter((u) => !["labowner", "labother"].includes(u));
	if (foreign.length) {
		console.error("this database has users that are not a lab's: refusing to touch it");
		process.exit(3);
	}
	console.log(`guard ok: ${t.length} tables, ${users.length} lab users`);
	return t;
}

async function wipe() {
	let left = await guard();
	// A table goes when nothing left references it (children first).
	while (left.length) {
		const free = left.filter((t) => !left.some((o) => o !== t && new RegExp(`REFERENCES\\s+"?${t.name}"?\\b`, "i").test(o.sql ?? "")));
		if (!free.length) throw new Error(`cyclic references: ${left.map((t) => t.name)}`);
		for (const t of free) await query(`DROP TABLE ${t.name}`, [], { read: 20_000, written: 3_000 });
		left = left.filter((t) => !free.includes(t));
	}
	console.log("wiped");
}

// ~3.9 KB per message, production's average (8,226,438 bytes / 2,134 rows, OPS-RESULT 1 C).
const WORDS = "revisá el cambio del backend y contame qué pasa con la cola cuando el agente termina su turno antes de que llegue la respuesta del otro ".repeat(40);
const text = (n, len) => `[${n}] ${WORDS.slice((n * 7) % 900, ((n * 7) % 900) + len)}`;
const iso = (ms) => new Date(ms).toISOString();

async function history(s) {
	await guard();
	const have = async () =>
		Number((await query("SELECT COUNT(*) AS n FROM agent_messages WHERE owner_user_id = ? AND conversation_id = ?", [s.owner, s.convHistory]))[0].n);
	let n = await have();
	console.log(`history: ${n} of ${TOTAL}`);
	const t0 = Date.parse("2026-11-01T08:00:00.000Z");
	while (n < TOTAL) {
		// Stops short of the cap, so the lab's own writes do not latch it.
		if ((await left()) < BATCH * 16 + 300) {
			console.log(`history: ${n} of ${TOTAL}; the day's budget is spent — run it again after 00:00 UTC`);
			process.exit(5);
		}
		const rows = [];
		for (let i = n; i < Math.min(n + BATCH, TOTAL); i++) {
			const at = t0 + i * 120_000;
			rows.push({
				to: s.agents[i % s.agents.length],
				body: text(i, 400 + ((i * 137) % 1400)),
				result: text(i + 5000, 1200 + ((i * 251) % 3000)),
				c: iso(at),
				st: iso(at + 900),
				f: iso(at + 60_000),
			});
		}
		// One statement and one parameter per batch (D1: ≤ 100 parameters).
		await query(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, finished_at, result_text, stop_reason, project_id, conversation_id, slot)
			 SELECT ?1, 'owner', v.value ->> 'to', 'request', v.value ->> 'body', 'done', 1, v.value ->> 'c', v.value ->> 'st', v.value ->> 'f', v.value ->> 'result', 'end_turn', ?2, ?3, 1
			 FROM json_each(?4) v`,
			[s.owner, s.project, s.convHistory, JSON.stringify(rows)],
			{ written: BATCH * 16, read: 2_000 },
		);
		n += rows.length;
		if (n % 100 === 0) console.log(`history: ${n}`);
	}
	if ((await have()) !== TOTAL) throw new Error("history is not complete");
	// What Pendientes shows: 3 open questions and 3 interrupted runs of an agent name that
	// exists nowhere, so no runner ever claims or orphans them.
	const q = Number((await query("SELECT COUNT(*) AS n FROM agent_questions WHERE owner_user_id = ? AND agent = 'bench-hist'", [s.owner]))[0].n);
	if (q === 0)
		for (let i = 0; i < 3; i++) {
			const m = await query(
				`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, started_at, project_id, conversation_id, slot)
				 VALUES (?, 'owner', 'bench-hist', 'request', ?, 'uncertain', 1, ?, ?, ?, 1) RETURNING id`,
				[s.owner, text(i, 800), iso(t0), s.project, s.convHistory2],
			);
			await query("INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state) VALUES (?, 'bench-hist', ?, ?, 'open')", [
				s.owner,
				m[0].id,
				JSON.stringify({ message: `pregunta ${i}`, requestedSchema: { type: "object", properties: { question_0: { type: "string" } } } }),
			]);
		}
	console.log(`seed complete: ${TOTAL} messages of history, 3 open questions, 3 interrupted runs`);
}

const [cmd, arg] = process.argv.slice(2);
try {
	if (cmd === "guard") await guard();
	else if (cmd === "wipe") await wipe();
	else if (cmd === "history") await history(JSON.parse(arg));
	else {
		console.error("usage: seed.mjs guard | wipe | history '<state json>'");
		process.exit(2);
	}
} catch (err) {
	console.error(`STOPPED: ${err.message}`);
	process.exit(1);
}
