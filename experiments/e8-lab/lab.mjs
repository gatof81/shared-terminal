#!/usr/bin/env node
// ACP lab client: drives the real adapter the way acp-runtime/runner.mjs does
// (initialize, session/new with mcpServers and the PROTOCOL appended,
// session/set_mode bypassPermissions, automatic answer to request_permission)
// and records every event. Usage: node lab.mjs <case.json> <out-dir>
// case: { name, prompts[], model?, protocol?: "full"|"short"|"none",
//         config?: "real" | {settings}   (fresh CLAUDE_CONFIG_DIR by default),
//         project?: {settings}, meta?: {…claudeCode.options}, mcp?: true }
// A fresh config dir links (never copies) the session's credentials file.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
const here = new URL(".", import.meta.url).pathname;
const [caseFile, outDir] = process.argv.slice(2);
const c = JSON.parse(readFileSync(caseFile, "utf8"));
const scratch = `/tmp/st-tmp/e8-lab/run`;
mkdirSync(scratch, { recursive: true });
mkdirSync(outDir, { recursive: true });
const out = `${outDir}/${c.name}.jsonl`;
writeFileSync(out, "");
const rec = (o) => appendFileSync(out, `${JSON.stringify({ t: Date.now(), ...o })}\n`);

const cwd = c.cwd ?? mkdtempSync(`${scratch}/${c.name}-cwd-`);
if (c.project) {
	mkdirSync(`${cwd}/.claude`, { recursive: true });
	writeFileSync(`${cwd}/.claude/settings.json`, JSON.stringify(c.project));
}
const env = {};
for (const [k, v] of Object.entries(process.env))
	if (!/^(ST_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_AGENT_SDK|AI_AGENT$|CLAUDE_EFFORT$)/.test(k)) env[k] = v;
const bin = mkdtempSync(`${scratch}/bin-`);
symlinkSync(`${here}fake-st`, `${bin}/st`);
env.PATH = `${bin}:${env.PATH}`;
env.ANTHROPIC_MODEL = c.model ?? "claude-sonnet-5-5";
Object.assign(env, c.env ?? {});
if (c.hookAllow) env.ST_HOOK_ALLOW = c.hookAllow;
if (c.config !== "real") {
	const dir = mkdtempSync(`${scratch}/${c.name}-config-`);
	writeFileSync(`${dir}/settings.json`, JSON.stringify(c.config ?? {}));
	const cred = `${homedir()}/.claude/.credentials.json`;
	if (existsSync(cred)) symlinkSync(cred, `${dir}/.credentials.json`);
	env.CLAUDE_CONFIG_DIR = dir;
	rec({ configDir: dir });
}
const PROTOCOL = { full: runnerProtocol, short: () => readFileSync(`${here}protocol-short.txt`, "utf8"), none: () => null }[c.protocol ?? "full"]();
// The runner's PROTOCOL as it is today, for an agent named @manager.
function runnerProtocol() {
	const s = readFileSync(`${here}../../acp-runtime/runner.mjs`, "utf8");
	const i = s.indexOf("const PROTOCOL = [");
	const lines = (0, eval)(s.slice(i + 17, s.indexOf('].join(" ");', i) + 1).replace(/\$\{AGENT\}/g, "manager"));
	return lines.join(" ");
}

const ad = spawn(process.env.ACP_AGENT_CMD ?? "/opt/st-acp/claude-acp-0.108.0/agent", [], { stdio: ["pipe", "pipe", "pipe"], env });
ad.stderr.on("data", (d) => rec({ stderr: String(d).slice(0, 2000) }));
let id = 0;
const pend = new Map();
const w = (m) => ad.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
const req = (method, params) => new Promise((res, rej) => { pend.set(++id, { res, rej }); w({ id, method, params }); });
createInterface({ input: ad.stdout }).on("line", (line) => {
	let m;
	try { m = JSON.parse(line); } catch { return; }
	if (m.method === undefined) {
		const p = pend.get(m.id);
		pend.delete(m.id);
		return m.error ? p?.rej(Object.assign(new Error(m.error.message), { data: m.error })) : p?.res(m.result);
	}
	if (m.method === "session/update") {
		const u = m.params.update;
		if (u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") return rec({ chunk: u.sessionUpdate, text: u.content?.text });
		if (u.sessionUpdate === "available_commands_update") return rec({ commands: u.availableCommands.map((x) => x.name) });
		return rec({ update: u });
	}
	if (m.method === "session/request_permission") {
		const opt = m.params.options.find((o) => o.kind.startsWith("allow")) ?? m.params.options[0];
		rec({ permission: m.params.toolCall?.title, chose: opt.kind });
		return w({ id: m.id, result: { outcome: { outcome: "selected", optionId: opt.optionId } } });
	}
	if (m.id !== undefined) { rec({ unsupported: m.method }); w({ id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } }); }
});
try {
	await req("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, _meta: { "terminal-auth": true, jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } });
	const mcpServers = c.mcp ? [{ name: "probe", command: "node", args: [`${here}mcp-probe.mjs`], env: [] }] : [];
	const p = { cwd, mcpServers, _meta: { claudeCode: { options: { env: {}, ...(c.meta ?? {}) } } } };
	if (PROTOCOL) p.systemPrompt = { mode: "append", content: [{ type: "text", text: PROTOCOL }] };
	const t0 = Date.now();
	const s = await req("session/new", p);
	rec({ sessionNew: Date.now() - t0, sessionId: s.sessionId });
	await req("session/set_mode", { sessionId: s.sessionId, modeId: "bypassPermissions" });
	for (const text of c.prompts) {
		const t1 = Date.now();
		const r = await req("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text }] });
		rec({ turn: text.slice(0, 60), ms: Date.now() - t1, stopReason: r.stopReason, usage: r.usage, quota: r._meta?.quota ?? null });
	}
} catch (e) {
	rec({ error: e.message, data: e.data });
}
ad.kill();
process.exit(0);
