#!/usr/bin/env node
// Checks d1-proxy.mjs (the budget of issue #865) against a fake D1 on this machine: no
// network, no Docker.   node d1-proxy.check.mjs   → one PASS/FAIL line each; exit 1 on any FAIL
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PROXY = fileURLToPath(new URL("d1-proxy.mjs", import.meta.url));
const UP = Number(process.env.UP_PORT ?? 20010);
const PORT = Number(process.env.PORT ?? 20011);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mode = "ok";
let hits = 0;
createServer(async (q, r) => {
	for await (const _ of q);
	hits++;
	const answer = (status, body) => {
		r.writeHead(status, { "content-type": "application/json" });
		r.end(JSON.stringify(body));
	};
	const error = (message) => answer(400, { success: false, errors: [{ code: 7500, message }], result: [] });
	if (mode === "7500") return error("Your account has exceeded D1's maximum account row read limit");
	if (mode === "dup") return error("duplicate column name: x: SQLITE_ERROR");
	if (mode === "429") return answer(429, {});
	if (mode === "cut") return q.socket.destroy();
	const [, read, written] = mode.split(":").map(Number);
	answer(200, { success: true, errors: [], result: [{ results: [], success: true, meta: { rows_read: read || 1, rows_written: written || 0 } }] });
}).listen(UP, "127.0.0.1");

let px = null;
let dir = null;
let out = "";
async function start(env = {}) {
	px?.kill();
	await sleep(200);
	px = spawn(process.execPath, [PROXY], { env: { ...process.env, UPSTREAM: `http://127.0.0.1:${UP}`, DATA: dir, PORT: String(PORT), ...env }, stdio: ["ignore", "pipe", "inherit"] });
	px.stdout.on("data", (d) => {
		out += d;
	});
	for (let i = 0; i < 50 && !out.includes("ready"); i++) await sleep(50);
	hits = 0;
}
async function boot(env) {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = mkdtempSync(join(tmpdir(), "d1-proxy-check-"));
	out = "";
	await start(env);
}
const query = (sql = "SELECT 1") =>
	fetch(`http://127.0.0.1:${PORT}/client/v4/accounts/ACCT1/d1/database/DB1/query`, { method: "POST", headers: { authorization: "Bearer SECRETTOKEN" }, body: JSON.stringify({ sql }) }).then((r) => r.status);
const ledger = () => fetch(`http://127.0.0.1:${PORT}/__ledger`).then((r) => r.json());
let failed = 0;
const check = (name, pass, evidence = "") => {
	if (!pass) failed++;
	console.log(`${pass ? "PASS" : "FAIL"} ${name}${evidence === "" ? "" : ` — ${evidence}`}`);
};

await boot();
mode = "7500";
await query();
check("error 7500 latches; the next statement is not sent", (await query()) === 503 && hits === 1, `${hits} sent`);
await boot();
mode = "429";
await query();
check("HTTP 429 latches", (await query()) === 503 && hits === 1);
await boot();
mode = "dup";
await query("ALTER TABLE t ADD COLUMN x");
mode = "ok";
check("a migration's duplicate column (7500 on ALTER TABLE) does not latch", (await query()) === 200);
mode = "dup";
await query("SELECT x");
check("the same text on any other statement latches", (await query()) === 503);
await boot({ CAP_WRITTEN: "1000" });
mode = "ok:1:50";
let sent = 0;
while ((await query()) === 200) sent++;
let l = await ledger();
check("the written cap is not passed", l.written <= 1000 && hits === sent, `${l.written} after ${sent}`);
out = "";
await start();
check("the latch survives a restart of the proxy", (await query()) === 503 && hits === 0);
const text = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("") + out;
check("no token, account or database id in the ledger or the log", !/SECRETTOKEN|ACCT1|DB1/.test(text));
await boot({ CAP_READ: "30000" });
mode = "ok:2500:0";
const many = await Promise.all(Array.from({ length: 40 }, () => query()));
l = await ledger();
check("40 statements at once stay under the read cap", l.read <= 30_000, `${l.read}, ${many.filter((s) => s === 200).length} sent`);
await boot();
mode = "cut";
await query();
l = await ledger();
check("a statement with no answer is charged the reserve", l.read === 3000 && l.written === 60 && l.uncounted === 1);
await boot({ CAP_READ: "999999999" });
await fetch(`http://127.0.0.1:${PORT}/__spent`, { method: "POST", body: JSON.stringify({ read: 1234, written: 5 }) });
l = await ledger();
check("the cap cannot be raised; what was spent elsewhere counts", l.cap.read === 200_000 && l.read === 1234 && l.written === 5);
px.kill();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
