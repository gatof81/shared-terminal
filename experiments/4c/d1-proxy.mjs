#!/usr/bin/env node
// Counting proxy between a LAB backend and its D1 (issue #865, T1). The backend
// already has the seam (`D1_API_BASE`), so nothing in it changes: every statement
// of the benchmark — the backend's, the seed's, the backup's — goes through here.
//
// What it enforces (the owner's budget, per UTC day, all runs together):
//   - sums `meta.rows_read` / `meta.rows_written` of every answer and refuses to
//     forward another statement once the day's total PLUS a reserve for each one in
//     flight would pass CAP_READ / CAP_WRITTEN (a statement's cost is known only
//     after it ran; a statement dearer than its reserve can pass the cap by the
//     difference — `maxReadStmt`/`maxWrittenStmt` in the ledger say how dear they got);
//   - error 7500 ⇒ latched: nothing else is forwarded, nothing is retried (the
//     proxy never retries anything). 7500 is D1's generic SQL error, and a migration
//     on an empty database produces it on purpose (`addColumnIfMissing` swallows
//     "duplicate column name"): that one message on an ALTER TABLE is the only
//     exception. HTTP 429 latches too;
//   - an answer it cannot count (timeout, no meta) is charged the reserve, and said
//     (`uncounted`); the duplicate columns, refused while parsing, 100 read / 1 written.
// A refused statement is answered 503 and not sent. The latch survives a restart
// (it is in the ledger of the day); remove the ledger file to lift it.
//
// It keeps no credential: the Authorization header and the path (account and
// database ids) are passed through from the caller and never logged or written.
// Ledger: $DATA/ledger-<UTC date>.json.
//   GET  /__ledger          totals, latch, per-phase statements, latency and cost
//   POST /__phase {name}    later statements are accounted to that phase
//   POST /__spent {read, written}   adds what other scripts (T0) spent on that D1 today
import { createServer, request as httpRequest, Agent as HttpAgent } from "node:http";
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const env = process.env;
const num = (k, d) => (env[k] === undefined || env[k] === "" ? d : Number(env[k]));
const UP = new URL(env.UPSTREAM ?? "https://api.cloudflare.com");
const DATA = env.DATA ?? "/data";
const CAP = { read: num("CAP_READ", 200_000), written: num("CAP_WRITTEN", 10_000) };
const RESERVE = { read: num("RESERVE_READ", 3_000), written: num("RESERVE_WRITTEN", 60) };
for (const [k, v] of Object.entries({ ...CAP, r1: RESERVE.read, r2: RESERVE.written }))
	if (!Number.isFinite(v) || v < 0) throw new Error(`bad number for ${k}`);
// Never above the owner's budget, whatever the environment says.
CAP.read = Math.min(CAP.read, 200_000);
CAP.written = Math.min(CAP.written, 10_000);
const QUERY = /^\/client\/v4\/accounts\/[\w-]+\/d1\/database\/[\w-]+\/query$/;

const https = UP.protocol === "https:";
const agent = new (https ? HttpsAgent : HttpAgent)({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 64 });
const upRequest = https ? httpsRequest : httpRequest;

const today = () => new Date().toISOString().slice(0, 10);
const fileOf = (d) => `${DATA}/ledger-${d}.json`;
const fresh = (day) => ({
	day,
	cap: CAP,
	read: 0,
	written: 0,
	elsewhereRead: 0,
	elsewhereWritten: 0,
	statements: 0,
	uncounted: 0,
	refused: 0,
	duplicateColumn: 0,
	maxReadStmt: { rows: 0, sql: "" },
	maxWrittenStmt: { rows: 0, sql: "" },
	latched: null,
});
const load = () => (existsSync(fileOf(today())) ? { ...JSON.parse(readFileSync(fileOf(today()), "utf8")), cap: CAP } : fresh(today()));
let L = load();
function save() {
	writeFileSync(`${fileOf(L.day)}.tmp`, JSON.stringify(L, null, 1));
	renameSync(`${fileOf(L.day)}.tmp`, fileOf(L.day));
}
save();
/** Cloudflare's day changes at 00:00 UTC: a run across it starts a new ledger. */
function roll() {
	if (L.day !== today()) L = load();
}

let inFlight = { read: 0, written: 0, n: 0 };
let phase = "boot";
const phases = new Map();
function phaseOf(name) {
	let p = phases.get(name);
	if (!p) phases.set(name, (p = { statements: 0, read: 0, written: 0, ms: [], newConnections: 0, bySql: new Map() }));
	return p;
}
const shape = (sql) => sql.replace(/\s+/g, " ").trim().slice(0, 90);
const latch = (why) => {
	if (!L.latched) {
		L.latched = { why, at: new Date().toISOString() };
		console.log(`LATCHED: ${why}`);
	}
};
function charge(name, sql, read, written, ms, reused) {
	roll();
	L.statements++;
	L.read += read;
	L.written += written;
	if (read > L.maxReadStmt.rows) L.maxReadStmt = { rows: read, sql: shape(sql) };
	if (written > L.maxWrittenStmt.rows) L.maxWrittenStmt = { rows: written, sql: shape(sql) };
	if (L.read >= CAP.read || L.written >= CAP.written) latch("day cap reached");
	const p = phaseOf(name);
	p.statements++;
	p.read += read;
	p.written += written;
	if (ms !== null) p.ms.push(ms);
	if (!reused) p.newConnections++;
	const s = p.bySql.get(shape(sql)) ?? { n: 0, read: 0, written: 0 };
	s.n++;
	s.read += read;
	s.written += written;
	p.bySql.set(shape(sql), s);
	save();
}
function decode(buf, enc) {
	if (enc === "gzip") return gunzipSync(buf);
	if (enc === "br") return brotliDecompressSync(buf);
	return buf;
}
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)] : null);
function view() {
	roll();
	const ps = {};
	for (const [k, p] of phases) {
		const ms = [...p.ms].sort((a, b) => a - b);
		ps[k] = {
			statements: p.statements,
			read: p.read,
			written: p.written,
			newConnections: p.newConnections,
			upstreamMs: { n: ms.length, p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), max: ms.at(-1) ?? null },
			top: [...p.bySql].map(([sql, s]) => ({ sql, ...s })).sort((a, b) => b.read + b.written - a.read - a.written).slice(0, 12),
		};
	}
	return { ...L, phase, inFlight: inFlight.n, phases: ps };
}
const refuse = (res, status, message) => {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify({ success: false, errors: [{ code: 0, message }], result: [] }));
};

createServer(async (req, res) => {
	const url = (req.url ?? "").split("?")[0];
	if (url === "/__ledger") {
		res.writeHead(200, { "content-type": "application/json" });
		return void res.end(JSON.stringify(view()));
	}
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = Buffer.concat(chunks);
	if (url === "/__phase" && req.method === "POST") {
		phase = String(JSON.parse(body.toString()).name ?? "?").slice(0, 60);
		res.writeHead(204);
		return void res.end();
	}
	if (url === "/__spent" && req.method === "POST") {
		const { read, written } = JSON.parse(body.toString());
		if (![read, written].every((n) => Number.isInteger(n) && n >= 0)) return refuse(res, 400, "read and written: integers >= 0");
		roll();
		L.read += read;
		L.written += written;
		L.elsewhereRead += read;
		L.elsewhereWritten += written;
		if (L.read >= CAP.read || L.written >= CAP.written) latch("day cap reached");
		save();
		res.writeHead(204);
		return void res.end();
	}
	if (req.method !== "POST" || !QUERY.test(url)) return refuse(res, 404, "not a D1 query");
	let sql;
	try {
		sql = String(JSON.parse(body.toString()).sql);
	} catch {
		return refuse(res, 400, "bad body");
	}
	roll();
	const want = (k, h) => Math.max(RESERVE[k], Number(req.headers[h]) || 0);
	const r = { read: want("read", "x-bench-reserve-read"), written: want("written", "x-bench-reserve-written") };
	if (L.latched || L.read + inFlight.read + r.read > CAP.read || L.written + inFlight.written + r.written > CAP.written) {
		if (!L.latched) latch(`day cap: the next statement could pass it (read ${L.read}, written ${L.written}, in flight ${inFlight.n})`);
		L.refused++;
		save();
		return refuse(res, 503, `bench budget: ${L.latched.why}`);
	}
	inFlight = { read: inFlight.read + r.read, written: inFlight.written + r.written, n: inFlight.n + 1 };
	const name = phase;
	const t0 = performance.now();
	let released = false;
	const done = (read, written, ms, reused, counted) => {
		if (released) return;
		released = true;
		inFlight = { read: inFlight.read - r.read, written: inFlight.written - r.written, n: inFlight.n - 1 };
		if (!counted) L.uncounted++;
		charge(name, sql, read, written, ms, reused);
	};
	const up = upRequest(
		{
			protocol: UP.protocol,
			host: UP.hostname,
			port: UP.port || undefined,
			method: "POST",
			path: req.url,
			agent,
			headers: {
				authorization: req.headers.authorization ?? "",
				"content-type": "application/json",
				"accept-encoding": "gzip, br",
				"content-length": body.length,
			},
			timeout: 30_000,
		},
		(ans) => {
			const out = [];
			ans.on("data", (c) => out.push(c));
			ans.on("error", () => {
				done(r.read, r.written, null, up.reusedSocket, false);
				refuse(res, 502, "upstream answer broken");
			});
			ans.on("end", () => {
				const ms = performance.now() - t0;
				const raw = Buffer.concat(out);
				let data = null;
				try {
					data = JSON.parse(decode(raw, ans.headers["content-encoding"]).toString());
				} catch {}
				const meta = data?.result?.[0]?.meta;
				const counted = typeof meta?.rows_read === "number" && typeof meta?.rows_written === "number";
				const codes = (data?.errors ?? []).map((e) => e?.code);
				const text = (data?.errors ?? []).map((e) => e?.message).join(" ");
				if (ans.statusCode === 429) latch("HTTP 429");
				const duplicate = codes.includes(7500) && /duplicate column name/i.test(text) && /^\s*ALTER TABLE/i.test(sql);
				if (duplicate) L.duplicateColumn++;
				else if (codes.includes(7500)) latch(`error 7500: ${text.slice(0, 200)}`);
				// A duplicate column is refused while parsing: charged a token amount, not the reserve.
				const blind = duplicate ? { read: 100, written: 1 } : r;
				done(counted ? meta.rows_read : blind.read, counted ? meta.rows_written : blind.written, ms, up.reusedSocket, counted);
				const h = { "content-type": ans.headers["content-type"] ?? "application/json" };
				if (ans.headers["content-encoding"]) h["content-encoding"] = ans.headers["content-encoding"];
				res.writeHead(ans.statusCode ?? 502, h);
				res.end(raw);
			});
		},
	);
	up.on("timeout", () => up.destroy(new Error("timeout")));
	up.on("error", (err) => {
		done(r.read, r.written, null, up.reusedSocket, false);
		if (!res.headersSent) refuse(res, 502, `upstream: ${err.code ?? err.message}`);
	});
	up.end(body);
}).listen(num("PORT", 8787), () => console.log(`d1 proxy ready: cap ${CAP.read} read / ${CAP.written} written per day; today ${L.read} / ${L.written}`));
