#!/usr/bin/env node
// ACP capability probe (lab only). Usage:
//   node probe.mjs <name> [--install <dir>] [--idle <s>] [--env K=V]… [--auth <methodId>] -- <adapter command> [args…]
// Runs the adapter by stdio with an EMPTY, isolated HOME and a minimal environment
// (no API keys, no credentials), so nothing it does can use an account. --env
// adds a variable (e.g. a deliberately INVALID placeholder key, to get past an
// adapter's local "no key configured" check); the report keeps only its name. Writes
// $OUT/<name>/report.json and the raw exchange $OUT/<name>/acp.ndjson.
// Derived from experiments/e7-context/acp.mjs.
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 1) {
	console.error("usage: node probe.mjs <name> [--install <dir>] [--idle <s>] -- <command> [args…]");
	process.exit(2);
}
const name = argv[0];
const flag = (f, d) => (argv.indexOf(f) > 0 && argv.indexOf(f) < sep ? argv[argv.indexOf(f) + 1] : d);
const installDir = flag("--install", null);
const authMethod = flag("--auth", null);
const idleS = Number(flag("--idle", "15"));
const extraEnv = Object.fromEntries(
	argv.slice(1, sep).flatMap((a, i, all) => (all[i - 1] === "--env" ? [[a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]] : [])),
);
const [cmd, ...args] = argv.slice(sep + 1);

const OUT = process.env.OUT ?? "/tmp/st-tmp/acp-sonda/out";
const dir = join(OUT, name);
rmSync(dir, { recursive: true, force: true });
const HOME = join(dir, "home");
const CWD = join(dir, "cwd");
mkdirSync(HOME, { recursive: true });
mkdirSync(CWD, { recursive: true });
writeFileSync(join(CWD, "README.md"), "probe workspace\n");
const LOG = join(dir, "acp.ndjson");
const TIMEOUT = Number(process.env.PROBE_TIMEOUT_MS ?? 30_000);

// ── Adapter process ───────────────────────────────────────────────
// Only these variables: whatever key or token the caller's shell has stays out.
const env = {
	HOME,
	PATH: process.env.PATH,
	LANG: "C.UTF-8",
	TERM: "dumb",
	XDG_CONFIG_HOME: join(HOME, ".config"),
	XDG_DATA_HOME: join(HOME, ".local/share"),
	XDG_CACHE_HOME: join(HOME, ".cache"),
	DISABLE_AUTOUPDATER: "1",
	...extraEnv,
};
const t0 = Date.now();
const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], env, cwd: CWD });
let stderr = "";
p.stderr.on("data", (d) => {
	stderr += d;
	appendFileSync(LOG, `#stderr ${d}`);
});
let exited = null;
p.on("exit", (code, signal) => (exited = { code, signal, atMs: Date.now() - t0 }));
p.on("error", (e) => (exited = { error: e.message }));

let id = 0;
const pending = new Map();
const fromAgent = []; // requests and notifications the adapter sent us
const write = (o) => {
	const s = JSON.stringify(o);
	appendFileSync(LOG, `>> ${s}\n`);
	p.stdin.write(`${s}\n`);
};
createInterface({ input: p.stdout }).on("line", (line) => {
	appendFileSync(LOG, `${line}\n`);
	let m;
	try {
		m = JSON.parse(line);
	} catch {
		fromAgent.push({ nonJson: line.slice(0, 200) });
		return;
	}
	if (m.method === undefined) {
		const q = pending.get(m.id);
		pending.delete(m.id);
		return q?.(m);
	}
	fromAgent.push({ method: m.method, request: m.id !== undefined, params: m.params });
	// Never grant anything: this probe only looks.
	if (m.method === "session/request_permission") write({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } });
	else if (m.id !== undefined) write({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "probe: unsupported" } });
});

// Resolves to { ok, ms, result } or { ok:false, ms, error } — never throws.
function call(method, params, timeout = TIMEOUT) {
	const s = Date.now();
	return new Promise((resolve) => {
		const myId = ++id;
		const timer = setTimeout(() => {
			pending.delete(myId);
			resolve({ ok: false, ms: Date.now() - s, timeout: true });
		}, timeout);
		pending.set(myId, (m) => {
			clearTimeout(timer);
			resolve(m.error ? { ok: false, ms: Date.now() - s, error: m.error } : { ok: true, ms: Date.now() - s, result: m.result });
		});
		write({ jsonrpc: "2.0", id: myId, method, params });
	});
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Resources (process tree via /proc) ────────────────────────────
function tree(root) {
	const kids = new Map();
	for (const d of readdirSync("/proc")) {
		if (!/^\d+$/.test(d)) continue;
		try {
			const st = readFileSync(`/proc/${d}/stat`, "utf8");
			const ppid = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1]);
			if (!kids.has(ppid)) kids.set(ppid, []);
			kids.get(ppid).push(Number(d));
		} catch {}
	}
	const out = [];
	const walk = (pid) => {
		out.push(pid);
		for (const k of kids.get(pid) ?? []) walk(k);
	};
	walk(root);
	return out;
}
function sample(root) {
	let rssKb = 0;
	const ticks = new Map();
	const procs = [];
	for (const pid of tree(root)) {
		try {
			const st = readFileSync(`/proc/${pid}/stat`, "utf8");
			const f = st.slice(st.lastIndexOf(")") + 2).split(" ");
			ticks.set(pid, Number(f[11]) + Number(f[12]));
			const rss = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);
			rssKb += rss;
			procs.push({ pid, comm: st.slice(st.indexOf("(") + 1, st.lastIndexOf(")")), rssMB: Math.round(rss / 1024) });
		} catch {}
	}
	return { rssKb, ticks, procs };
}
async function idle(seconds) {
	const a = sample(p.pid);
	await sleep(seconds * 1000);
	const b = sample(p.pid);
	const hz = Number(execFileSync("getconf", ["CLK_TCK"]).toString().trim());
	// CPU of the processes alive at both ends (a child that exited in between is not idle use).
	let used = 0;
	for (const [pid, t] of b.ticks) if (a.ticks.has(pid)) used += t - a.ticks.get(pid);
	return { seconds, rssMB: Math.round(b.rssKb / 1024), cpuPct: Math.round((used / hz / seconds) * 1000) / 10, procs: b.procs };
}

// ── Files left under HOME (names and sizes only, never contents) ──
// Grouped by their first two path components; the full list only when short.
function homeSummary(root) {
	const all = files(root);
	const groups = {};
	for (const f of all) {
		const k = f.path.split("/").slice(0, 2).join("/");
		groups[k] ??= { files: 0, bytes: 0 };
		groups[k].files++;
		groups[k].bytes += f.bytes;
	}
	return { files: all.length, groups, ...(all.length <= 60 ? { list: all } : {}) };
}
function files(root) {
	const out = [];
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const f = join(d, e.name);
			if (e.isDirectory()) walk(f);
			else out.push({ path: relative(root, f), bytes: statSync(f).size });
		}
	};
	walk(root);
	return out;
}
const du = (d) => (d ? execFileSync("du", ["-sm", d]).toString().split("\t")[0] : null);

// ── Probe ─────────────────────────────────────────────────────────
// The error a call gives for a method, read as: is the method there?
const verdict = (r) =>
	r.ok ? "ok" : r.timeout ? "timeout" : r.error?.code === -32601 ? "method-not-found" : `error ${r.error?.code}: ${String(r.error?.message).slice(0, 160)}`;

const short = (r) => ({ verdict: verdict(r), ms: r.ms, ...(r.ok ? { result: r.result } : { error: r.error }) });

const report = { name, command: [cmd, ...args], extraEnv: Object.keys(extraEnv), at: new Date().toISOString(), installMB: Number(du(installDir)) || null };
report.host = { os: /PRETTY_NAME="([^"]+)"/.exec(readFileSync("/etc/os-release", "utf8"))?.[1], node: process.version };

// What our runner sends (acp-runtime/runner.mjs → initialize()), with fs and terminal declared off.
const init = await call(
	"initialize",
	{
		protocolVersion: 1,
		clientCapabilities: {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
			elicitation: { form: {} },
			_meta: { "terminal-auth": true, jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } },
		},
		clientInfo: { name: "st-acp-probe", version: "1" },
	},
	60_000,
);
report.initialize = init;
report.startToInitMs = Date.now() - t0;
if (!init.ok) {
	report.stderrTail = stderr.slice(-2000);
	report.exited = exited;
	await finish();
}
report.idle = await idle(idleS);
// Only on request, and only with a placeholder key from --env: a real login is out of scope.
if (authMethod) report.authenticate = await call("authenticate", { methodId: authMethod }, 60_000);

// session/new as the runner opens one: systemPrompt append + per-session env in Claude's _meta.
const newParams = {
	cwd: CWD,
	mcpServers: [],
	systemPrompt: { mode: "append", content: [{ type: "text", text: "probe" }] },
	_meta: { claudeCode: { options: { env: { ST_PROBE: "1" } } } },
};
report.sessionNew = await call("session/new", newParams, 60_000);
// Same, declaring one stdio MCP server (never started if the session is refused).
report.sessionNewMcp = await call(
	"session/new",
	{ cwd: CWD, mcpServers: [{ name: "probe", command: "/bin/true", args: [], env: [] }] },
	60_000,
);
// Resting with the sessions open: some adapters start a process per session.
report.idleWithSessions = await idle(idleS);
const sid = report.sessionNew.result?.sessionId ?? report.sessionNewMcp.result?.sessionId ?? "probe-no-such-session";
report.sessionId = sid;

// Method support: on a fake session id a present method answers "session not
// found" / "auth required"; an absent one -32601. A real id goes further.
// The ones that may replace or drop the live session (load, resume, fork, close) go last.
const methods = {
	"session/set_mode": { sessionId: sid, modeId: "probe-no-such-mode" },
	"session/set_model": { sessionId: sid, modelId: "probe-no-such-model" },
	"session/set_config_option": { sessionId: sid, configId: "probe-no-such-option", value: "x" },
	"session/prompt": { sessionId: sid, prompt: [{ type: "text", text: "Reply only: OK" }] },
	"session/list": { cwd: CWD },
	"session/load": { sessionId: sid, cwd: CWD, mcpServers: [] },
	"session/resume": { sessionId: sid, cwd: CWD, mcpServers: [] },
	"session/fork": { sessionId: sid, cwd: CWD, mcpServers: [] },
	"session/close": { sessionId: sid },
	"probe/no-such-method": {},
};
report.methods = {};
// With a real session: switch model and reasoning to another of their own values
// (no model call), by whichever of the two APIs the session announced.
const created = report.sessionNew.result;
const optOf = (cat) => created?.configOptions?.find((o) => o.category === cat && o.type === "select");
for (const cat of ["model", "thought_level"]) {
	const o = optOf(cat);
	const other = o?.options?.map((x) => x.value ?? x.options?.[0]?.value).find((v) => v && v !== o.currentValue);
	if (other) report.methods[`set_config_option ${cat}=${other}`] = await call("session/set_config_option", { sessionId: sid, configId: o.id, value: other }).then(short);
}
const altModel = created?.models?.availableModels?.map((m) => m.modelId).find((m) => m !== created.models.currentModelId);
if (altModel) report.methods[`set_model ${altModel}`] = await call("session/set_model", { sessionId: sid, modelId: altModel }).then(short);
for (const [m, params] of Object.entries(methods)) {
	const r = await call(m, params);
	report.methods[m] = short(r);
}
// session/cancel is a notification: no answer to read; only whether the adapter survives it.
write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: sid } });
await sleep(1000);
report.aliveAfterCancel = exited === null;
await finish();

// Never resolves: the process exits once the adapter had time to go.
function finish() {
	report.fromAgent = fromAgent;
	report.home = homeSummary(HOME);
	report.stderrTail = stderr.slice(-2000);
	p.kill("SIGTERM");
	setTimeout(() => {
		report.exited = exited;
		writeFileSync(join(dir, "report.json"), `${JSON.stringify(report, null, 1)}\n`);
		console.log(`${name}: ${join(dir, "report.json")}`);
		process.exit(0);
	}, 1500);
	return new Promise(() => {});
}
