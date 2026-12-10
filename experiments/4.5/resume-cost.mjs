#!/usr/bin/env node
// Cost of `session/resume` with the REAL adapter, by transcript size (#841, T6): what moving a session to
// another slot costs. Speaks the runner's own ACP subset to one adapter per measurement; run it inside an
// agent session's container (it needs the pinned adapter at /opt/st-acp) or anywhere with that bundle.
//
//   node resume-cost.mjs [--adapter <agent>] [--runs 3] [--prompt] <transcript.jsonl>…
//
// Each transcript is COPIED into a throwaway CLAUDE_CONFIG_DIR (the original is only read) and resumed there.
// Without --prompt there are no credentials in that directory and nothing is sent to the model: it measures
// time, memory and CPU only. With --prompt (costs tokens; set CLAUDE_CONFIG_DIR_AUTH to a directory holding
// .credentials.json) it also sends «Respondé solo OK» in a NEW adapter (cold) and once more in the same one
// (warm), and reads from the transcript what each turn read from and wrote to the prompt cache: a resume that
// keeps the cache costs little, one that loses it re-writes the whole context.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

const opts = { adapter: "/opt/st-acp/claude-acp-0.108.0/agent", runs: 3, prompt: false };
const files = [];
for (let i = 2; i < process.argv.length; i++) {
	const a = process.argv[i];
	if (a === "--prompt") opts.prompt = true;
	else if (a.startsWith("--")) opts[a.slice(2)] = process.argv[++i];
	else files.push(a);
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const now = () => performance.now();

function adapter(configDir, cwd) {
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ST_|CLAUDE|ANTHROPIC)/.test(k)));
	const p = spawn(opts.adapter, [], { cwd, stdio: ["pipe", "pipe", "ignore"], env: { ...env, CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: "1" } });
	const pending = new Map();
	let id = 0;
	createInterface({ input: p.stdout }).on("line", (l) => {
		const m = JSON.parse(l);
		if (m.method === undefined) {
			const w = pending.get(m.id);
			pending.delete(m.id);
			m.error ? w?.reject(Object.assign(new Error(m.error.message), m.error)) : w?.resolve(m.result);
		} else if (m.method === "session/request_permission") p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } })}\n`);
		else if (m.id !== undefined) p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unsupported" } })}\n`);
	});
	p.on("exit", () => pending.forEach((w) => w.reject(new Error("adapter exited"))));
	const request = (method, params) =>
		new Promise((resolve, reject) => {
			pending.set(++id, { resolve, reject });
			p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
			setTimeout(() => reject(new Error(`${method}: no answer in 120 s`)), 120_000).unref();
		});
	return { p, request };
}
// RSS and CPU of a process and everything under it.
function tree(root) {
	const kids = new Map();
	const info = new Map();
	for (const d of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
		try {
			const st = readFileSync(`/proc/${d}/stat`, "utf8").split(") ")[1].split(" ");
			const status = readFileSync(`/proc/${d}/status`, "utf8");
			info.set(d, { rss: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024, cpu: (Number(st[11]) + Number(st[12])) / 100 });
			kids.set(st[1], [...(kids.get(st[1]) ?? []), d]);
		} catch {}
	}
	const sum = { rss: 0, cpu: 0, procs: 0 };
	const walk = (x) => {
		const i = info.get(String(x));
		if (i) {
			sum.rss += i.rss;
			sum.cpu += i.cpu;
			sum.procs++;
		}
		for (const k of kids.get(String(x)) ?? []) walk(k);
	};
	walk(root);
	return sum;
}
const INIT = { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, _meta: { "terminal-auth": true, jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } };
const stop = async (a) => {
	a.p.stdin.end();
	await Promise.race([new Promise((ok) => a.p.on("exit", ok)), sleep(5_000)]);
	a.p.kill("SIGKILL");
};
/** The last assistant turn's token usage, from the transcript. */
function usage(file) {
	const l = readFileSync(file, "utf8").trim().split("\n").reverse().find((x) => x.includes('"usage"') && x.includes('"assistant"'));
	const u = l ? JSON.parse(l).message?.usage : null;
	return u && { input: u.input_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens, output: u.output_tokens };
}
const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function measure(file) {
	const raw = file ? readFileSync(file, "utf8") : "";
	const lines = raw.split("\n").filter(Boolean);
	// Resumed from a throwaway directory: nothing of the real one (CLAUDE.md, hooks) is read.
	const sessionId = file ? basename(file, ".jsonl") : null;
	const res = { file: file ? `${basename(file).slice(0, 8)}…` : "(sesión nueva)", mb: file ? statSync(file).size / 1048576 : 0, lines: lines.length, init: [], open: [], rss: [], cpu: [], close: [], again: [] };
	for (let i = 0; i < Number(opts.runs); i++) {
		const dir = mkdtempSync(join(tmpdir(), "resume-"));
		let a = null;
		const cwd = join(dir, "w");
		const conf = join(dir, "conf");
		const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
		mkdirSync(cwd);
		mkdirSync(join(conf, "projects", slug), { recursive: true });
		const copy = file && join(conf, "projects", slug, basename(file));
		if (copy) cpSync(file, copy);
		if (opts.prompt) cpSync(join(process.env.CLAUDE_CONFIG_DIR_AUTH, ".credentials.json"), join(conf, ".credentials.json"));
		try {
			a = adapter(conf, cwd);
			let t = now();
			await a.request("initialize", INIT);
			res.init.push(now() - t);
			t = now();
			const params = { cwd, mcpServers: [] };
			const open = () => (sessionId ? a.request("session/resume", { sessionId, ...params }) : a.request("session/new", params));
			const r = await open();
			res.open.push(now() - t);
			const sid = sessionId ?? r.sessionId;
			await sleep(1_500);
			const use = tree(a.p.pid);
			res.rss.push(use.rss);
			res.cpu.push(use.cpu);
			res.procs = use.procs;
			if (opts.prompt && copy && i === 0) {
				await a.request("session/set_mode", { sessionId: sid, modeId: "bypassPermissions" }).catch(() => {});
				const ask = async () => {
					const s = now();
					await a.request("session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "Respondé solo OK, sin usar herramientas." }] });
					return { ms: now() - s, ...usage(copy) };
				};
				res.cold = await ask();
				res.warm = await ask();
			}
			t = now();
			await a.request("session/close", { sessionId: sid });
			res.close.push(now() - t);
			if (sessionId) {
				t = now();
				await open();
				res.again.push(now() - t);
			}
		} catch (err) {
			res.error = `${err.code ?? ""} ${err.message}`;
		} finally {
			if (a) await stop(a);
			rmSync(dir, { recursive: true, force: true });
		}
	}
	return res;
}

console.log("| transcript | MB | líneas | initialize | abrir (p50) | abrir (máx) | cerrar | reabrir en el mismo adaptador | RSS del adaptador | CPU |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const f of [null, ...files]) {
	const r = await measure(f);
	const ms = (a) => (a.length ? `${Math.round(med([...a]))} ms` : "—");
	console.log(`| ${r.file} | ${r.mb.toFixed(1)} | ${r.lines} | ${ms(r.init)} | ${ms(r.open)} | ${r.open.length ? Math.round(Math.max(...r.open)) : "—"} ms | ${ms(r.close)} | ${ms(r.again)} | ${r.rss.length ? Math.round(med([...r.rss])) : "—"} MiB (${r.procs ?? 0} procesos) | ${r.cpu.length ? med([...r.cpu]).toFixed(1) : "—"} s |${r.error ? ` ERROR ${r.error}` : ""}`);
	if (r.cold) console.log(`|  |  |  |  | prompt en adaptador nuevo: ${Math.round(r.cold.ms)} ms, caché leída ${r.cold.cacheRead}, escrita ${r.cold.cacheWrite} | prompt siguiente: ${Math.round(r.warm.ms)} ms, leída ${r.warm.cacheRead}, escrita ${r.warm.cacheWrite} |  |  |  |  |`);
}
