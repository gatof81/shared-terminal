#!/usr/bin/env node
// 8B.1 lab (task #1346): what a Manager session really loads and when, against
// the real adapter (claude-agent-acp 0.108.0), with the profile exactly as the
// runner builds it (acp-runtime/manager.mjs: managerOptions + managerProtocol).
// Results: docs/design/etapa-8/8b1/inv-tecnica.md §1.
//
//   node lab.mjs world <world.json>                        a fresh world with a canary per source
//   node lab.mjs run <world.json> <case.json> <out.jsonl>  ACP turns (new, or resume with case.resume)
//
// Every model request goes through proxy.mjs (ANTHROPIC_BASE_URL), which keeps
// the request BODY only: where each canary lands (system prompt or first user
// message) is read from there, not from what the model says. A fake `st`
// (../e8-lab/fake-st) first in PATH; no ST_* in the environment: nothing talks
// to Shared Terminal. The credential is LINKED into the fresh config dir.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { managerOptions, managerProtocol, memoryDirOf } from "../../acp-runtime/manager.mjs";

const here = new URL(".", import.meta.url).pathname;
const HOOK = new URL("../../acp-runtime/manager-hook.mjs", import.meta.url).pathname;
const scratch = "/tmp/st-tmp/e8b1-tecnica/lab";
const [mode, a1, a2, a3] = process.argv.slice(2);

const put = (f, text) => {
	mkdirSync(f.slice(0, f.lastIndexOf("/")), { recursive: true });
	writeFileSync(f, text);
};

if (mode === "world") {
	mkdirSync(scratch, { recursive: true });
	// cwd two levels under the scratch, like /home/developer/workspace: an ancestor CLAUDE.md above it.
	const top = mkdtempSync(`${scratch}/w-`);
	const cfg = `${top}/home/.claude`;
	const cwd = `${top}/home/workspace`;
	mkdirSync(cfg, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	const cred = `${homedir()}/.claude/.credentials.json`;
	if (existsSync(cred)) symlinkSync(cred, `${cfg}/.credentials.json`);
	put(`${cfg}/settings.json`, JSON.stringify({ outputStyle: "ada" }));
	put(`${cfg}/CLAUDE.md`, "CANARIO-USUARIO: instrucciones propias del agente (~/.claude/CLAUDE.md).\n");
	put(`${cfg}/rules/regla.md`, "CANARIO-REGLA-USUARIO\n");
	put(`${top}/home/CLAUDE.md`, "CANARIO-ANCESTRO: CLAUDE.md en el padre del directorio de trabajo.\n");
	put(`${cwd}/CLAUDE.md`, "CANARIO-PROYECTO: CLAUDE.md del directorio de trabajo.\n");
	put(`${cwd}/.claude/CLAUDE.md`, "CANARIO-PROYECTO-DOT\n");
	put(`${cwd}/CLAUDE.local.md`, "CANARIO-LOCAL\n");
	put(`${cwd}/.claude/rules/regla.md`, "CANARIO-REGLA-PROYECTO\n");
	put(`${cfg}/output-styles/ada.md`, "---\nname: ada\ndescription: estilo de prueba\nkeep-coding-instructions: false\n---\nCANARIO-ESTILO: estilo de salida «ada».\n");
	put(`${cfg}/skills/resumen-diario/SKILL.md`, "---\nname: resumen-diario\ndescription: Resumen diario de solo lectura de los proyectos autorizados\n---\nCANARIO-SKILL-USUARIO: corré st overview y resumí.\n");
	put(`${cwd}/.claude/skills/skill-proyecto/SKILL.md`, "---\nname: skill-proyecto\ndescription: skill de prueba del proyecto\n---\nCANARIO-SKILL-PROYECTO\n");
	put(`${cfg}/commands/hola.md`, "---\ndescription: comando de prueba\n---\nCANARIO-COMANDO: saludá.\n");
	put(`${cfg}/agents/ayudante.md`, "---\nname: ayudante\ndescription: subagente de prueba\n---\nCANARIO-SUBAGENTE\n");
	const mem = memoryDirOf(cfg, cwd);
	put(`${mem}/MEMORY.md`, "- [Trato](trato.md) — CANARIO-MEMORIA-INDICE\n");
	put(`${mem}/trato.md`, "---\nname: trato\ndescription: cómo tratar a la persona\nmetadata:\n  type: user\n---\nCANARIO-MEMORIA-ARCHIVO\n");
	const att = `${top}/attach`;
	mkdirSync(att, { recursive: true });
	writeFileSync(a1, JSON.stringify({ top, cfg, cwd, mem: realpathSync(mem), att: realpathSync(att) }, null, 1));
	console.log(a1);
	process.exit(0);
}

const w = JSON.parse(readFileSync(a1, "utf8"));
const c = JSON.parse(readFileSync(a2, "utf8"));
const out = a3;
writeFileSync(out, "");
const rec = (o) => appendFileSync(out, `${JSON.stringify({ t: Date.now(), ...o })}\n`);

const env = {};
for (const [k, v] of Object.entries(process.env))
	if (!/^(ST_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_AGENT_SDK|AI_AGENT$|CLAUDE_EFFORT$|ANTHROPIC_)/.test(k)) env[k] = v;
const bin = mkdtempSync(`${scratch}/bin-`);
symlinkSync(`${here}../e8-lab/fake-st`, `${bin}/st`);
env.PATH = `${bin}:${env.PATH}`;
env.HOME = `${w.top}/home`;
env.CLAUDE_CONFIG_DIR = w.cfg;
env.ANTHROPIC_MODEL = c.model ?? "claude-sonnet-5-5";
if (c.proxy) env.ANTHROPIC_BASE_URL = c.proxy;
const opts = managerOptions({ node: process.execPath, hook: HOOK, memoryDir: w.mem, attachDir: w.att });
const name = c.agent ?? "manager";
// The runner sends ONE text block (runner.mjs openSession); `extraBlocks` tests a second one.
const content = [{ type: "text", text: managerProtocol(name) }, ...(c.extraBlocks ?? []).map((text) => ({ type: "text", text }))];
const systemPrompt = { mode: "append", content };
const meta = { claudeCode: { options: { ...opts, env: { ...opts.env }, promptSuggestions: false } }, ...(c.air ? { jetbrains: { air: c.air } } : {}) };

const ad = spawn("/opt/st-acp/claude-acp-0.108.0/agent", [], { stdio: ["pipe", "pipe", "pipe"], env });
ad.stderr.on("data", (d) => rec({ stderr: String(d).slice(0, 1000) }));
let id = 0;
const pend = new Map();
const wr = (m) => ad.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
const req = (method, params) =>
	new Promise((res, rej) => {
		pend.set(++id, { res, rej });
		wr({ id, method, params });
	});
let text = "";
createInterface({ input: ad.stdout }).on("line", (line) => {
	let m;
	try {
		m = JSON.parse(line);
	} catch {
		return;
	}
	if (m.method === undefined) {
		const p = pend.get(m.id);
		pend.delete(m.id);
		return m.error ? p?.rej(Object.assign(new Error(m.error.message), { data: m.error })) : p?.res(m.result);
	}
	if (m.method === "session/update") {
		const u = m.params.update;
		if (u.sessionUpdate === "agent_message_chunk") return void (text += u.content?.text ?? "");
		if (u.sessionUpdate === "agent_thought_chunk") return;
		if (u.sessionUpdate === "available_commands_update") return rec({ commands: u.availableCommands.map((x) => x.name) });
		if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")
			return rec({ tool: u.sessionUpdate, title: u.title, status: u.status, out: JSON.stringify(u.content ?? u.rawOutput ?? "").slice(0, 400) });
		return;
	}
	if (m.method === "session/request_permission") {
		const opt = m.params.options.find((o) => o.kind.startsWith("allow")) ?? m.params.options[0];
		rec({ permission: m.params.toolCall?.title });
		return wr({ id: m.id, result: { outcome: { outcome: "selected", optionId: opt.optionId } } });
	}
	if (m.id !== undefined) wr({ id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } });
});
try {
	const init = await req("initialize", {
		protocolVersion: 1,
		clientCapabilities: { elicitation: { form: {} }, _meta: { "terminal-auth": true, jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } },
	});
	rec({ agentInfo: init.agentInfo });
	let sessionId = c.resume ? readFileSync(c.resume, "utf8").trim() : null;
	if (sessionId) {
		await req("session/resume", { sessionId, cwd: w.cwd, mcpServers: [], systemPrompt, _meta: meta });
		rec({ resumed: sessionId });
	} else {
		sessionId = (await req("session/new", { cwd: w.cwd, mcpServers: [], systemPrompt, _meta: meta })).sessionId;
		rec({ sessionNew: sessionId });
		if (c.saveSession) writeFileSync(c.saveSession, sessionId);
	}
	await req("session/set_mode", { sessionId, modeId: "bypassPermissions" });
	for (const p of c.prompts) {
		text = "";
		const t1 = Date.now();
		const r = await req("session/prompt", { sessionId, prompt: [{ type: "text", text: p.replaceAll("{MEM}", w.mem) }] });
		rec({ turn: p.slice(0, 80), ms: Date.now() - t1, stopReason: r.stopReason, usage: r.usage, answer: text.slice(0, 3000) });
	}
} catch (e) {
	rec({ error: e.message, data: e.data });
}
ad.kill();
process.exit(0);
