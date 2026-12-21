// ACP stdio client for the A2 lab (#871): one adapter process per `start()`, any
// installed version, the runner's exact `initialize`. Everything it writes goes
// under OUT; the adapter runs with HOME = LAB_HOME (a lab home holding only a
// copy of the container's Claude login), so transcripts and Claude Code state
// stay in the lab and are deleted with it.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

export const OUT = process.env.OUT ?? "/tmp/st-tmp/acp-claude-lab/out";
export const RT = process.env.RT ?? "/tmp/st-tmp/acp-claude-lab/rt";
export const LAB_HOME = process.env.LAB_HOME ?? "/tmp/st-tmp/acp-claude-lab/home";
mkdirSync(OUT, { recursive: true });
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// The runner's initialize (acp-runtime/runner.mjs `initialize`), plus optional AIR capabilities.
export const runnerCaps = (extraAir = []) => ({
	elicitation: { form: {} },
	_meta: { "terminal-auth": true, jetbrains: { air: { version: 1, capabilities: ["asyncTasks", ...extraAir] } } },
});

export function start(version, { tag = version, home = LAB_HOME, env = {} } = {}) {
	const log = `${OUT}/${tag}.ndjson`;
	const p = spawn(`${RT}/claude-acp-${version}/agent`, [], {
		stdio: ["pipe", "pipe", "pipe"],
		env: { HOME: home, PATH: process.env.PATH, LANG: "C.UTF-8", DISABLE_AUTOUPDATER: "1", ANTHROPIC_MODEL: "claude-haiku-5-5", ...env },
	});
	const t0 = Date.now();
	const rec = (dir, line) => appendFileSync(log, `${JSON.stringify({ t: Date.now() - t0, dir })}\t${line}\n`);
	p.stderr.on("data", (d) => rec("err", String(d).trimEnd()));
	let id = 0;
	const pending = new Map();
	const c = {
		version,
		p,
		log,
		updates: [], // {t, sessionId, update}
		notes: [], // other notifications {t, method, params}
		clientRequests: [], // requests the adapter sent us {t, method}
		onElicit: null, // (params) => result
		elicitations: [],
		exited: null,
	};
	p.on("exit", (code, sig) => {
		c.exited = { code, sig, t: Date.now() - t0 };
		for (const q of pending.values()) q.reject(Object.assign(new Error("adapter exited"), { data: { code: "exit" } }));
		pending.clear();
	});
	const write = (m) => {
		const s = JSON.stringify({ jsonrpc: "2.0", ...m });
		rec(">>", s.slice(0, 4000));
		if (!p.stdin.destroyed) p.stdin.write(`${s}\n`);
	};
	createInterface({ input: p.stdout }).on("line", (line) => {
		rec("<<", line);
		let m;
		try {
			m = JSON.parse(line);
		} catch {
			return;
		}
		const t = Date.now() - t0;
		if (m.method === undefined) {
			const q = pending.get(m.id);
			pending.delete(m.id);
			return m.error ? q?.reject(Object.assign(new Error(m.error.message), { data: m.error })) : q?.resolve(m.result);
		}
		if (m.method === "session/update") return void c.updates.push({ t, sessionId: m.params.sessionId, update: m.params.update });
		if (m.id === undefined) return void c.notes.push({ t, method: m.method, params: m.params });
		c.clientRequests.push({ t, method: m.method });
		if (m.method === "session/request_permission") {
			const o = m.params.options.find((o) => o.kind.startsWith("allow")) ?? m.params.options[0];
			return write({ id: m.id, result: { outcome: { outcome: "selected", optionId: o.optionId } } });
		}
		if (m.method === "elicitation/create") {
			c.elicitations.push({ t, params: m.params });
			return void Promise.resolve(c.onElicit ? c.onElicit(m.params) : { action: "cancel" }).then((result) => write({ id: m.id, result }));
		}
		write({ id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } });
	});
	c.request = (method, params) =>
		new Promise((resolve, reject) => {
			pending.set(++id, { resolve, reject });
			write({ id, method, params });
		});
	c.notify = (method, params) => write({ method, params });
	c.t = () => Date.now() - t0;
	c.kill = (sig = "SIGTERM") => {
		try {
			p.kill(sig);
		} catch {}
	};
	c.close = async () => {
		c.kill();
		for (let i = 0; i < 50 && !c.exited; i++) await sleep(100);
		if (!c.exited) c.kill("SIGKILL");
	};
	return c;
}

// The outcome of a request as data: {ok, result} or {ok:false, code, message, data}.
export async function attempt(promise) {
	try {
		return { ok: true, result: await promise };
	} catch (e) {
		return { ok: false, code: e.data?.code, message: e.message?.slice(0, 300), data: e.data?.data };
	}
}

export const errOf = (r) => (r.ok ? "ok" : `${r.code} ${r.message}${r.data?.reason ? ` [${r.data.reason}]` : ""}`);

export async function init(c, extraAir = []) {
	return c.request("initialize", { protocolVersion: 1, clientCapabilities: runnerCaps(extraAir) });
}

// What the runner sends on session/new and session/resume.
export const sessionParams = (cwd, env = {}, extra = {}) => ({
	cwd,
	mcpServers: [],
	systemPrompt: { mode: "append", content: [{ type: "text", text: "Sos un agente de laboratorio. Respondé breve." }] },
	_meta: { claudeCode: { options: { env } } },
	...extra,
});

export async function open(c, cwd, env = {}, extra = {}) {
	const n = await c.request("session/new", sessionParams(cwd, env, extra));
	await c.request("session/set_mode", { sessionId: n.sessionId, modeId: "bypassPermissions" });
	return n;
}

export async function resume(c, sessionId, cwd, env = {}, extra = {}) {
	const r = await attempt(c.request("session/resume", { sessionId, ...sessionParams(cwd, env, extra) }));
	if (r.ok) await attempt(c.request("session/set_mode", { sessionId, modeId: "bypassPermissions" }));
	return r;
}

const textOf = (ups) =>
	ups
		.filter((u) => u.update.sessionUpdate === "agent_message_chunk" && u.update.content?.type === "text")
		.map((u) => u.update.content.text)
		.join("");

export function since(c, sessionId, t) {
	return c.updates.filter((u) => u.sessionId === sessionId && u.t >= t);
}

export async function prompt(c, sessionId, text, { timeoutMs = 240_000 } = {}) {
	const t = c.t();
	const r = await attempt(
		Promise.race([
			c.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }),
			sleep(timeoutMs).then(() => {
				throw Object.assign(new Error("probe timeout"), { data: { code: "timeout" } });
			}),
		]),
	);
	const ups = since(c, sessionId, t);
	return {
		...r,
		ms: c.t() - t,
		stop: r.ok ? r.result.stopReason : undefined,
		usage: r.ok ? r.result.usage : undefined,
		quota: r.ok ? r.result._meta?.quota : undefined,
		text: textOf(ups).trim().slice(0, 400),
		kinds: summarize(ups),
	};
}

// sessionUpdate kinds in order, runs collapsed: "agent_message_chunk×12 tool_call …".
export function summarize(ups) {
	const out = [];
	for (const u of ups) {
		const k = u.update.sessionUpdate + (u.update.sessionUpdate.startsWith("async_task") ? `(${u.update.taskType ?? u.update.state})` : "");
		if (out.length && out.at(-1)[0] === k) out.at(-1)[1]++;
		else out.push([k, 1]);
	}
	return out.map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join(" ");
}

// Claude Code processes running under a given HOME (the lab's), by /proc.
export function claudeProcs(home = LAB_HOME) {
	const out = [];
	for (const d of readdirSync("/proc")) {
		if (!/^\d+$/.test(d)) continue;
		try {
			const cmd = readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0").join(" ");
			if (!/claude/.test(cmd) || /claude-agent-acp\/dist\/index\.js/.test(cmd)) continue;
			const envs = readFileSync(`/proc/${d}/environ`, "utf8").split("\0");
			if (!envs.includes(`HOME=${home}`)) continue;
			const stat = readFileSync(`/proc/${d}/stat`, "utf8");
			const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
			out.push({ pid: Number(d), ppid, cmd: cmd.slice(0, 120) });
		} catch {}
	}
	return out;
}

// Processes whose command line contains `needle` and whose HOME is the lab's.
export function procsWith(needle, home = LAB_HOME) {
	const out = [];
	for (const d of readdirSync("/proc")) {
		if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
		try {
			const cmd = readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0").join(" ");
			if (!cmd.includes(needle)) continue;
			if (!readFileSync(`/proc/${d}/environ`, "utf8").split("\0").includes(`HOME=${home}`)) continue;
			out.push(Number(d));
		} catch {}
	}
	return out;
}

const results = `${OUT}/results.ndjson`;
export function report(scenario, version, data) {
	const line = { scenario, version, at: new Date().toISOString(), ...data };
	appendFileSync(results, `${JSON.stringify(line)}\n`);
	console.log(JSON.stringify(line));
}

// Sessions the probes opened: deleted by id at the end (the lab home goes as a whole too).
export function noteSession(sessionId) {
	appendFileSync(`${OUT}/sessions.txt`, `${sessionId}\n`);
}

// First answer for every question of an AskUserQuestion form (the person "chooses" the first option).
export function firstChoice(params) {
	const props = params?.requestedSchema?.properties ?? {};
	const content = {};
	for (const [k, s] of Object.entries(props)) {
		if (Array.isArray(s.enum)) content[k] = s.enum[0];
		else if (Array.isArray(s.oneOf)) content[k] = s.oneOf[0]?.const;
		else if (s.type === "array") content[k] = [s.items?.enum?.[0] ?? s.items?.anyOf?.[0]?.const ?? "a"];
		else if (s.type === "boolean") content[k] = true;
		else if (s.type === "string" && !k.toLowerCase().includes("custom")) content[k] = "manzana";
	}
	return { action: "accept", content };
}
