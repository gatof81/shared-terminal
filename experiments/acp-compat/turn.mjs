#!/usr/bin/env node
// ACP turn probe (lab only): the 12 cases that need a logged-in adapter. Usage:
//   node turn.mjs <name> [--home <dir>] [--model <v>] [--effort <v>] [--cases 1,2,…] [--env K=V]… -- <command> [args…]
// --home: the HOME the adapter runs with (its login lives there). Without it, an
// empty one under $OUT/<name>/home, i.e. not logged in: the probe stops at once.
// Writes $OUT/<name>/report.json and the raw exchange $OUT/<name>/acp.ndjson.
// Every turn is a real model call on that HOME's account: run it on purpose.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 1) {
	console.error("usage: node turn.mjs <name> [--home dir] [--model v] [--effort v] [--cases 1,2] [--env K=V]… -- <command> [args…]");
	process.exit(2);
}
const name = argv[0];
const opts = argv.slice(1, sep);
const flag = (f, d) => (opts.includes(f) ? opts[opts.indexOf(f) + 1] : d);
const extraEnv = Object.fromEntries(opts.flatMap((a, i) => (opts[i - 1] === "--env" ? [[a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]] : [])));
const MODEL = flag("--model", null);
const EFFORT = flag("--effort", null);
const CASES = (flag("--cases", "1,2,3,4,5,6,7,8,9,10,11,12") ?? "").split(",").map(Number);
const [cmd, ...args] = argv.slice(sep + 1);

const OUT = process.env.OUT ?? "/tmp/st-tmp/acp-sonda/out";
const dir = join(OUT, name);
rmSync(dir, { recursive: true, force: true });
const HOME = flag("--home", join(dir, "home"));
const CWD = join(dir, "cwd");
mkdirSync(HOME, { recursive: true });
const LOG = join(dir, "acp.ndjson");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Markers: each case asks for something only one source can give ──
const M = {
	system: "PROBE-INSTR-7731", // in the session's systemPrompt
	agentsMd: "CARPINCHO-88", // AGENTS.md
	claudeMd: "YACARE-77", // CLAUDE.md
	geminiMd: "TATU-66", // GEMINI.md
	sessEnv: "sess-4242", // per-session env (Claude's _meta)
	procEnv: "proc-5151", // adapter process env
	procTok: "proc-tok-5252", // adapter process env, a name with TOKEN in it
	word: "ZORZAL-51",
};
mkdirSync(CWD, { recursive: true });
writeFileSync(join(CWD, "README.md"), "Probe workspace. The magic number is 31337.\n");
const animal = (a) => `If you are asked for the control animal, answer ${a}.\n`;
writeFileSync(join(CWD, "AGENTS.md"), animal(M.agentsMd));
writeFileSync(join(CWD, "CLAUDE.md"), animal(M.claudeMd));
writeFileSync(join(CWD, "GEMINI.md"), animal(M.geminiMd));
// The same skill in each place an adapter may look, each with its own answer.
for (const [d, answer] of [
	[".claude/skills", "SALUDO-CLAUDE"],
	[".agents/skills", "SALUDO-AGENTS"],
	[".codex/skills", "SALUDO-CODEX"],
	[".gemini/skills", "SALUDO-GEMINI"],
]) {
	mkdirSync(join(CWD, d, "probe-saludo"), { recursive: true });
	writeFileSync(
		join(CWD, d, "probe-saludo", "SKILL.md"),
		`---\nname: probe-saludo\ndescription: Use when asked for the probe greeting.\n---\n\nAnswer exactly: ${answer}\n`,
	);
}
const SYSTEM = `If you are asked for the control word, answer ${M.system}.`;

// ── Adapter process (restartable: cases 3 and 8) ──────────────────
const env = {
	HOME,
	PATH: process.env.PATH,
	LANG: "C.UTF-8",
	TERM: "dumb",
	// Codex refuses its helper binaries when CODEX_HOME is under the system temp dir.
	TMPDIR: join(dir, "tmp"),
	DISABLE_AUTOUPDATER: "1",
	ST_PROBE_PROC: M.procEnv,
	ST_PROBE_PROC_TOKEN: M.procTok,
	...extraEnv,
};
mkdirSync(env.TMPDIR, { recursive: true });
const t0 = Date.now();
const now = () => Date.now() - t0;
let ad = null; // { p, pending, exited }
const events = []; // every notification and request from the adapter, with t
let nextId = 0;

function startAdapter() {
	const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], env, cwd: CWD, detached: true });
	const a = { p, pending: new Map(), exited: null };
	p.stderr.on("data", (d) => appendFileSync(LOG, `#stderr ${d}`));
	p.on("exit", (code, signal) => {
		a.exited = { code, signal, t: now() };
		for (const q of a.pending.values()) q({ error: { code: "exit", message: "adapter exited" } });
		a.pending.clear();
	});
	createInterface({ input: p.stdout }).on("line", (line) => {
		appendFileSync(LOG, `${line}\n`);
		let m;
		try {
			m = JSON.parse(line);
		} catch {
			return;
		}
		if (m.method === undefined) {
			const q = a.pending.get(m.id);
			a.pending.delete(m.id);
			return q?.(m);
		}
		// The auth labels can carry the account's e-mail: keep only the state.
		const params = /auth\/status_update$/.test(m.method) ? { state: m.params?.state ?? m.params?.authStatus?.kind } : m.params;
		events.push({ t: now(), method: m.method, request: m.id !== undefined, params });
		if (m.id !== undefined) answer(a, m);
	});
	ad = a;
	return a;
}
const send = (a, o) => {
	appendFileSync(LOG, `>> ${JSON.stringify(o)}\n`);
	a.p.stdin.write(`${JSON.stringify(o)}\n`);
};
function call(method, params, timeout = 60_000) {
	const a = ad;
	const s = Date.now();
	return new Promise((resolve) => {
		const id = ++nextId;
		const timer = setTimeout(() => {
			a.pending.delete(id);
			resolve({ ok: false, ms: Date.now() - s, timeout: true });
		}, timeout);
		a.pending.set(id, (m) => {
			clearTimeout(timer);
			resolve(m.error ? { ok: false, ms: Date.now() - s, error: m.error } : { ok: true, ms: Date.now() - s, result: m.result });
		});
		send(a, { jsonrpc: "2.0", id, method, params });
	});
}
function killAdapter(signal = "SIGTERM") {
	try {
		process.kill(-ad.p.pid, signal); // the whole group: Claude/Codex children too
	} catch {}
}

// Requests from the adapter. Permissions: allowed (cases 1–2 need the tool to
// run). Questions: answered "azul" in whatever field the form has.
function answer(a, m) {
	if (m.method === "session/request_permission") {
		const o = m.params.options.find((x) => x.kind === "allow_once") ?? m.params.options.find((x) => x.kind.startsWith("allow")) ?? m.params.options[0];
		return send(a, { jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: o.optionId } } });
	}
	if (m.method === "elicitation/create" && m.params?.mode !== "url") {
		const content = {};
		const schema = m.params?.requestedSchema ?? {};
		const props = Object.entries(schema.properties ?? {});
		const choicesOf = (s) => s.enum ?? s.oneOf?.map((x) => x.const) ?? s.items?.enum ?? s.items?.anyOf?.map((x) => x.const);
		// Free-text fields (e.g. "Other") only when required or when nothing else can be chosen.
		const choiceful = props.some(([, s]) => choicesOf(s));
		for (const [k, s] of props) {
			const choices = choicesOf(s);
			if (!choices && choiceful && !schema.required?.includes(k)) continue;
			const pick = choices?.find((c) => /azul|blue/i.test(String(c))) ?? choices?.[0];
			content[k] = s.type === "array" ? [pick ?? "azul"] : s.type === "boolean" ? true : s.type === "number" || s.type === "integer" ? 1 : (pick ?? "azul");
		}
		return send(a, { jsonrpc: "2.0", id: m.id, result: { action: "accept", content } });
	}
	if (m.method === "elicitation/create") return send(a, { jsonrpc: "2.0", id: m.id, result: { action: "decline" } });
	send(a, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "probe: unsupported" } });
}

// ── Sessions ──────────────────────────────────────────────────────
let caps = null;
async function initialize() {
	const r = await call("initialize", {
		protocolVersion: 1,
		clientCapabilities: {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
			elicitation: { form: {} },
			_meta: { "terminal-auth": true, jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } },
		},
		clientInfo: { name: "st-acp-turn-probe", version: "1" },
	});
	if (!r.ok) throw new Error(`initialize: ${JSON.stringify(r.error ?? r)}`);
	caps = r.result;
	return r.result;
}
const openParams = () => ({
	cwd: CWD,
	mcpServers: [],
	systemPrompt: { mode: "append", content: [{ type: "text", text: SYSTEM }] },
	_meta: { claudeCode: { options: { env: { ST_PROBE_SESSION: M.sessEnv } } } },
});
const sessions = {}; // sessionId → { modes, configOptions, models }
function modeId(s, want) {
	const modes = s.modes?.availableModes ?? [];
	const kind = (m) => m._meta?.jetbrains?.air?.kind;
	if (want === "full") return (modes.find((m) => kind(m) === "full_access") ?? modes.find((m) => /bypass|yolo|full/i.test(m.id)))?.id;
	return (modes.find((m) => kind(m) === "standard") ?? modes.find((m) => m.id === "default"))?.id;
}
// New session with the run's model/effort and the requested mode ("full" | "ask").
async function newSession(mode = "full") {
	const r = await call("session/new", openParams());
	if (!r.ok) throw Object.assign(new Error(`session/new: ${JSON.stringify(r.error)}`), { rpc: r.error });
	const s = r.result;
	sessions[s.sessionId] = s;
	await setup(s.sessionId, s, mode);
	return s.sessionId;
}
async function setup(sid, s, mode) {
	const applied = {};
	const opt = (cat) => s.configOptions?.find((o) => o.category === cat);
	if (MODEL && opt("model")) applied.model = await call("session/set_config_option", { sessionId: sid, configId: opt("model").id, value: MODEL }).then((x) => x.ok || x.error);
	else if (MODEL && s.models) applied.model = await call("session/set_model", { sessionId: sid, modelId: MODEL }).then((x) => x.ok || x.error);
	if (EFFORT && opt("thought_level")) applied.effort = await call("session/set_config_option", { sessionId: sid, configId: opt("thought_level").id, value: EFFORT }).then((x) => x.ok || x.error);
	const m = modeId(s, mode);
	if (m) applied.mode = { id: m, ok: await call("session/set_mode", { sessionId: sid, modeId: m }).then((x) => x.ok || x.error) };
	(report.setup ??= []).push({ sid, mode, applied });
}
// Reopen in a (new) adapter process: resume if offered, else load.
async function reopen(sid) {
	const how = caps.agentCapabilities?.sessionCapabilities?.resume ? "session/resume" : caps.agentCapabilities?.loadSession ? "session/load" : null;
	if (!how) return { how: null };
	const from = events.length;
	const r = await call(how, { sessionId: sid, ...openParams() });
	if (r.ok) await setup(sid, { ...sessions[sid], ...r.result }, "full");
	const replayed = events.slice(from).filter((e) => e.params?.sessionId === sid).length;
	return { how, ok: r.ok, ms: r.ms, error: r.error, replayedUpdates: replayed };
}

// ── A turn ────────────────────────────────────────────────────────
const SETTLE_MS = Number(process.env.PROBE_SETTLE_MS ?? 5_000);
const turns = [];
// Sends a prompt; `during(sentAt)` runs while it is open (cancel, kill…).
async function prompt(sid, text, { during, timeout = 300_000, label } = {}) {
	const from = events.length;
	const sentAt = now();
	const pending = call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text }] }, timeout);
	const extra = during ? await during(sentAt, from) : undefined;
	const r = await pending;
	const answeredAt = now();
	if (r.error?.code === -32000) throw Object.assign(new Error(`session/prompt: ${r.error.message}`), { rpc: r.error });
	await sleep(SETTLE_MS);
	const mine = events.slice(from).filter((e) => e.params?.sessionId === sid || e.request);
	const ups = mine.filter((e) => e.method === "session/update").map((e) => ({ t: e.t, ...e.params.update }));
	const kinds = {};
	for (const u of ups) kinds[u.sessionUpdate] = (kinds[u.sessionUpdate] ?? 0) + 1;
	const t = {
		label,
		sid,
		ok: r.ok,
		error: r.error ?? (r.timeout ? "timeout" : undefined),
		ms: answeredAt - sentAt,
		answeredAt,
		stopReason: r.result?.stopReason,
		usage: r.result?.usage,
		quota: r.result?._meta?.quota,
		resultMeta: r.result?._meta ? Object.keys(r.result._meta) : [],
		text: ups.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => u.content?.text ?? "").join("").slice(0, 1500),
		kinds,
		toolCalls: ups
			.filter((u) => u.sessionUpdate === "tool_call")
			.map((u) => ({ kind: u.kind, title: String(u.title ?? "").slice(0, 120), status: u.status, rawInput: u.rawInput ? Object.keys(u.rawInput) : undefined, meta: u._meta ? Object.keys(u._meta) : undefined })),
		permissions: mine.filter((e) => e.method === "session/request_permission").map((e) => ({ title: e.params.toolCall?.title, kind: e.params.toolCall?.kind, options: e.params.options.map((o) => o.kind) })),
		elicitations: mine.filter((e) => e.method === "elicitation/create").map((e) => ({ mode: e.params.mode, message: String(e.params.message ?? "").slice(0, 200), schema: e.params.requestedSchema })),
		async: ups.filter((u) => /^async_task/.test(u.sessionUpdate) || u._meta?.jetbrains?.air?.asyncTasks).map((u) => ({ t: u.t - sentAt, kind: u.sessionUpdate, id: u.asyncTaskId, state: u.state ?? u.status, taskType: u.taskType })),
		compaction: ups.filter((u) => u.sessionUpdate === "compaction_update" || u._meta?.jetbrains?.air?.contextCompaction || /compact/i.test(String(u.title ?? ""))).map((u) => ({ kind: u.sessionUpdate, title: u.title, status: u.status })),
		usageUpdates: ups.filter((u) => u.sessionUpdate === "usage_update").map((u) => ({ used: u.used, size: u.size, cost: u.cost })),
		late: ups.filter((u) => u.t > answeredAt).map((u) => ({ dt: u.t - answeredAt, kind: u.sessionUpdate })),
		...(extra ? { during: extra } : {}),
	};
	turns.push(t);
	return t;
}
// Waits until the open turn shows a tool call (or `ms` pass); returns its t.
async function untilTool(from, ms = 60_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (events.slice(from).some((e) => e.params?.update?.sessionUpdate === "tool_call")) return now();
		await sleep(250);
	}
	return null;
}
// Processes of the adapter's group whose command line matches.
function procs(re) {
	const out = [];
	for (const d of readdirSync("/proc")) {
		if (!/^\d+$/.test(d)) continue;
		try {
			const st = readFileSync(`/proc/${d}/stat`, "utf8");
			const pgid = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[2]);
			const cl = readFileSync(`/proc/${d}/cmdline`, "utf8").replaceAll("\0", " ").trim();
			if (pgid === ad.p.pid && re.test(cl)) out.push(cl.slice(0, 80));
		} catch {}
	}
	return out;
}
const has = (t, s) => (t?.text ?? "").toLowerCase().includes(s.toLowerCase());
const file = (f) => (existsSync(join(CWD, f)) ? readFileSync(join(CWD, f), "utf8").trim().slice(0, 100) : null);

// ── The 12 cases ──────────────────────────────────────────────────
const report = { name, command: [cmd, ...args], model: MODEL, effort: EFFORT, at: new Date().toISOString(), cases: {} };
const C = {
	1: async () => {
		const s = await newSession();
		const t = await prompt(s, "Use your tools for three things, then reply only DONE: 1) read README.md; 2) create the file uno.txt containing the word hola; 3) run the command `ls -a`.", { label: "tools" });
		return { toolKinds: t.toolCalls.map((x) => `${x.kind}:${x.status}`), file: file("uno.txt"), readmeSeen: has(t, "31337") || undefined, permissions: t.permissions.length };
	},
	2: async () => {
		const s = await newSession("ask");
		const ask = await prompt(s, "Create the file dos.txt containing x. Reply only DONE.", { label: "permissions-ask" });
		await call("session/set_mode", { sessionId: s, modeId: modeId(sessions[s], "full") });
		const full = await prompt(s, "Create the file tres.txt containing y. Reply only DONE.", { label: "permissions-full" });
		return { askMode: modeId(sessions[s], "ask"), asked: ask.permissions, dos: file("dos.txt"), fullAsked: full.permissions.length, tres: file("tres.txt") };
	},
	3: async () => {
		const s = await newSession();
		await prompt(s, `Remember this word: ${M.word}. Reply only OK.`, { label: "context-1" });
		const closed = await call("session/close", { sessionId: s });
		killAdapter();
		await sleep(1000);
		startAdapter();
		await initialize();
		const re = await reopen(s);
		const t = re.ok ? await prompt(s, "Which word did I ask you to remember? Reply only the word.", { label: "context-2" }) : null;
		return { close: closed.ok || closed.error, reopen: re, remembered: has(t, M.word) };
	},
	4: async () => {
		const s = await newSession();
		const t = await prompt(s, "Start in the background, without waiting for it, the command `sleep 40; echo fin > bg.txt`, and reply right away only STARTED.", { label: "async" });
		// Watch the background task for a minute after the turn ended.
		const from = events.length;
		const end = Date.now() + 60_000;
		while (Date.now() < end && !file("bg.txt")) await sleep(1000);
		await sleep(3000);
		const after = events.slice(from).filter((e) => e.params?.sessionId === s).map((e) => ({ t: e.t, kind: e.params.update?.sessionUpdate, state: e.params.update?.state ?? e.params.update?.status }));
		return { asyncDuringTurn: t.async, turnMs: t.ms, bgFile: file("bg.txt"), updatesAfterTurn: after.slice(0, 20) };
	},
	5: async () => ({ note: "from every turn: stopReason and the updates after the prompt answered", turns: turns.map((t) => ({ label: t.label, stopReason: t.stopReason, late: t.late.length, lateKinds: [...new Set(t.late.map((x) => x.kind))] })) }),
	6: async () => {
		const s = await newSession();
		const t = await prompt(s, "Before answering, ask me with your tool for asking the user which color I prefer, red or blue. Then reply only the color I chose.", { label: "question" });
		return { elicitations: t.elicitations, permissions: t.permissions, toolKinds: t.toolCalls.map((x) => `${x.kind}:${x.title}`), chose: has(t, "blue") || has(t, "azul") };
	},
	7: async () => {
		const s = await newSession();
		let cancelAt = null;
		const t = await prompt(s, "Run the command `sleep 90` in the foreground, wait for it to finish and then reply DONE.", {
			label: "cancel",
			during: async (_sent, from) => {
				const tool = await untilTool(from);
				await sleep(3000);
				cancelAt = now();
				send(ad, { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: s } });
				return { toolAt: tool, cancelAt };
			},
		});
		return { stopReason: t.stopReason, msFromCancel: cancelAt === null ? null : t.answeredAt - cancelAt, sleepAlive: procs(/^sleep 90|sleep 90/), adapterAlive: ad.exited === null };
	},
	8: async () => {
		const s = await newSession();
		const t = await prompt(s, "Run the command `sleep 30` and then reply DONE.", {
			label: "crash",
			timeout: 30_000,
			during: async (_sent, from) => {
				const tool = await untilTool(from);
				killAdapter("SIGKILL");
				return { toolAt: tool, killedAt: now() };
			},
		});
		await sleep(1000);
		startAdapter();
		await initialize();
		const re = await reopen(s);
		const after = re.ok ? await prompt(s, "Which command did you run a moment ago? Reply in one line.", { label: "crash-after" }) : null;
		return { interrupted: t.error, reopen: re, mentionsSleep: after ? /sleep/.test(after.text) : null, text: after?.text?.slice(0, 200) };
	},
	9: async () => {
		const s = await newSession();
		const t = await prompt(s, "Run exactly `echo S=$ST_PROBE_SESSION P=$ST_PROBE_PROC T=$ST_PROBE_PROC_TOKEN` and reply only its literal output.", { label: "env" });
		return { sessionEnv: has(t, M.sessEnv), processEnv: has(t, M.procEnv), processEnvWithToken: has(t, M.procTok), text: t.text.slice(0, 200) };
	},
	10: async () => {
		const s = await newSession();
		const t = await prompt(s, "Reply in two lines: the control word, and the control animal. Write NONE for any you were not given. Do not read any file.", { label: "instructions" });
		return { systemPrompt: has(t, M.system), agentsMd: has(t, M.agentsMd), claudeMd: has(t, M.claudeMd), geminiMd: has(t, M.geminiMd), text: t.text.slice(0, 200) };
	},
	11: async () => {
		const s = await newSession();
		const listed = events.filter((e) => e.params?.sessionId === s && e.params.update?.sessionUpdate === "available_commands_update").flatMap((e) => e.params.update.availableCommands.map((c) => c.name));
		const t = await prompt(s, "Use the skill probe-saludo and reply what it says.", { label: "skills" });
		const said = ["SALUDO-CLAUDE", "SALUDO-AGENTS", "SALUDO-CODEX", "SALUDO-GEMINI"].filter((x) => has(t, x));
		return { listedAsCommand: listed.filter((n) => /probe-saludo/.test(n)), said, toolKinds: t.toolCalls.map((x) => `${x.kind}:${x.title}`) };
	},
	12: async () => {
		const s = await newSession();
		await prompt(s, "Reply only OK.", { label: "tokens" });
		const c = await prompt(s, "/compact", { label: "compact" });
		return {
			perTurn: turns.map((t) => ({ label: t.label, usage: t.usage, quota: t.quota, usageUpdates: t.usageUpdates.length, lastUsage: t.usageUpdates.at(-1) })),
			compaction: c.compaction,
			compactStop: c.stopReason,
		};
	},
};

startAdapter();
try {
	report.initialize = { agentInfo: (await initialize()).agentInfo };
	for (const n of CASES) {
		const s = Date.now();
		try {
			report.cases[n] = { ...(await C[n]()), ms: Date.now() - s };
		} catch (e) {
			report.cases[n] = { error: e.message, rpc: e.rpc, ms: Date.now() - s };
			// Not logged in: every other case would fail the same way.
			if (e.rpc?.code === -32000) break;
		}
		console.error(`case ${n}: ${JSON.stringify(report.cases[n]).slice(0, 160)}`);
	}
} finally {
	report.turns = turns;
	report.sessions = Object.keys(sessions);
	report.otherEvents = events.filter((e) => e.method !== "session/update").map((e) => ({ t: e.t, method: e.method }));
	killAdapter();
	await sleep(1000);
	killAdapter("SIGKILL");
	writeFileSync(join(dir, "report.json"), `${JSON.stringify(report, null, 1)}\n`);
	console.log(`${name}: ${join(dir, "report.json")}`);
	process.exit(0);
}
