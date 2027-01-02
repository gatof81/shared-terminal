#!/usr/bin/env node
// Lab only (#1857): arm A1 end to end against the REAL adapter, without the
// model. Usage:
//   PORT_BASE=<ST_PORT_BASE> node probe.mjs [out-dir] [adapter dir]
// - fake-backend.mjs stands in for /api/acp (PORT_BASE+2);
// - a fake Anthropic API (PORT_BASE+3) records what Claude Code sends to the
//   model (the tools, with defer_loading) and scripts one turn: a tool_use of
//   mcp__st__agents, then, with its tool_result in the history, a closing text;
// - the session is opened the way the A1 runner opens a Manager's
//   (a1-runtime.mjs): managerOptions with the A1 hook and without Bash, and the
//   st server in `mcpServers` of session/new.
// Throwaway credentials only: a fresh HOME and CLAUDE_CONFIG_DIR with no login,
// ANTHROPIC_API_KEY=sk-lab-fake, ANTHROPIC_BASE_URL at the fake. Nothing reaches
// Anthropic. Writes <out>/probe.json; temporary files under /tmp/st-tmp/lab-mcp-st.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { managerOptions, managerPrompt, memoryDirOf } from "../../acp-runtime/manager.mjs";
import { fakeBackend } from "./fake-backend.mjs";
import { A1_HOOK, a1Options, labServers } from "./lab-a1.mjs";

const BASE = Number(process.env.PORT_BASE ?? process.env.ST_PORT_BASE);
if (!BASE) throw new Error("PORT_BASE (o ST_PORT_BASE) hace falta");
const scratch = "/tmp/st-tmp/lab-mcp-st";
const OUT = process.argv[2] ?? `${scratch}/out`;
const ADAPTER = process.argv[3] ?? "/opt/st-acp/claude-acp-0.108.0";
mkdirSync(OUT, { recursive: true });
mkdirSync(scratch, { recursive: true });

// ── The fakes ──────────────────────────────────────────────────────────────
const { server: backend, state } = fakeBackend();
await new Promise((ok) => backend.listen(BASE + 2, "127.0.0.1", ok));
const api = [];
const fakeApi = createServer(async (q, r) => {
	const chunks = [];
	for await (const c of q) chunks.push(c);
	const u = new URL(q.url, "http://x");
	if (!u.pathname.startsWith("/v1/messages")) {
		r.writeHead(404, { "content-type": "application/json" });
		return r.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "not found" } }));
	}
	if (u.pathname.endsWith("/count_tokens")) {
		r.writeHead(200, { "content-type": "application/json" });
		return r.end(JSON.stringify({ input_tokens: 10 }));
	}
	let body = {};
	try {
		body = JSON.parse(Buffer.concat(chunks).toString());
	} catch {}
	const tools = (body.tools ?? []).map((t) => ({ name: t.name, defer_loading: t.defer_loading ?? null }));
	const main = tools.some((t) => t.name === "Read");
	const result = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === "tool_result") : []));
	api.push({ path: u.pathname, model: body.model, main, tools, toolResults: result.map((b) => (typeof b.content === "string" ? b.content : b.content?.map((c) => c.text).join(""))) });
	const block =
		main && !result.length ? { type: "tool_use", id: `toolu_lab${Date.now()}`, name: "mcp__st__agents", input: {} } : { type: "text", text: main ? "FIN-LAB" : "Lab" };
	const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
	const msg = { id: `msg_lab${Date.now()}`, type: "message", role: "assistant", model: body.model ?? "claude-opus-5-5", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
	if (!body.stream) {
		r.writeHead(200, { "content-type": "application/json", "request-id": "req_lab" });
		return r.end(JSON.stringify({ ...msg, content: [block], stop_reason: stop }));
	}
	r.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_lab" });
	const ev = (type, data) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
	ev("message_start", { message: { ...msg, content: [], stop_reason: null } });
	ev("content_block_start", { index: 0, content_block: block.type === "tool_use" ? { ...block, input: {} } : { type: "text", text: "" } });
	ev("content_block_delta", { index: 0, delta: block.type === "tool_use" ? { type: "input_json_delta", partial_json: "{}" } : { type: "text_delta", text: block.text } });
	ev("content_block_stop", { index: 0 });
	ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
	ev("message_stop", {});
	r.end();
});
await new Promise((ok) => fakeApi.listen(BASE + 3, "127.0.0.1", ok));

// ── A Manager's world, as the runner opens it ──────────────────────────────
const home = mkdtempSync(`${scratch}/home-`);
const cfg = `${home}/.claude`;
const cwd = mkdtempSync(`${scratch}/cwd-`);
const mem = memoryDirOf(cfg, cwd);
const att = `${home}/st-attach`;
mkdirSync(mem, { recursive: true });
mkdirSync(att, { recursive: true });
writeFileSync(`${cfg}/settings.json`, "{}");
const options = a1Options(managerOptions({ node: process.execPath, hook: A1_HOOK, memoryDir: realpathSync(mem), attachDir: realpathSync(att) }));
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(ST_|ANTHROPIC_|CLAUDECODE$|CLAUDE_|AI_AGENT$)/.test(k)) env[k] = v;
Object.assign(env, { HOME: home, CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_API_KEY: "sk-lab-fake", ANTHROPIC_BASE_URL: `http://127.0.0.1:${BASE + 3}`, ST_URL: `http://127.0.0.1:${BASE + 2}`, ST_AGENT: "ada" });
const sessionEnv = { ST_TOKEN: "acp1.ada.c.lab.fake", ENABLE_CLAUDEAI_MCP_SERVERS: "false", ...options.env };
const mcpServers = labServers("manager", sessionEnv, env);
const _meta = { claudeCode: { options: { ...options, settings: { ...options.settings, disableClaudeAiConnectors: true }, env: sessionEnv, promptSuggestions: false } } };

// ── ACP, as the runner speaks it ───────────────────────────────────────────
const agent = spawn(`${ADAPTER}/agent`, [], { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
const log = [];
agent.stderr.on("data", (d) => log.push(String(d)));
const pending = new Map();
const updates = [];
let seq = 0;
const request = (method, params) =>
	new Promise((ok, no) => {
		const id = ++seq;
		pending.set(id, { ok, no });
		agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
	});
for (const sink of [createInterface({ input: agent.stdout })])
	sink.on("line", (line) => {
		const m = JSON.parse(line);
		if (m.id !== undefined && pending.has(m.id) && !m.method) {
			const p = pending.get(m.id);
			pending.delete(m.id);
			return m.error ? p.no(Object.assign(new Error(m.error.message), { data: m.error })) : p.ok(m.result);
		}
		if (m.method === "session/update") updates.push(m.params.update);
		else if (m.id !== undefined) agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not in the lab" } })}\n`);
	});

const out = { adapter: null, mcpServers: mcpServers.map((s) => ({ ...s, env: s.env.map((e) => e.name) })), tools: options.tools };
try {
	const init = await request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, _meta: { "terminal-auth": true } } });
	out.adapter = `${init.agentInfo?.name}@${init.agentInfo?.version}`;
	const systemPrompt = { mode: "append", content: [{ type: "text", text: managerPrompt("ada") }] };
	const { sessionId } = await request("session/new", { cwd, mcpServers, systemPrompt, _meta });
	await request("session/set_mode", { sessionId, modeId: "bypassPermissions" });
	out.stop = (await request("session/prompt", { sessionId, prompt: [{ type: "text", text: "[st-msg #1 de @owner] ¿a quién le puedo encargar?" }] })).stopReason;
} catch (err) {
	out.error = { message: err.message, data: err.data ?? null };
}
agent.kill();
const main = api.filter((a) => a.main);
out.modelRequests = api.length;
out.mainTools = main[0]?.tools ?? null;
out.deferred = main[0]?.tools.filter((t) => t.defer_loading === true).map((t) => t.name) ?? null;
out.toolSearch = main[0]?.tools.some((t) => t.name === "ToolSearch") ?? null;
out.toolResult = main.at(-1)?.toolResults ?? null;
out.toolCalls = updates.filter((u) => u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update").map((u) => ({ kind: u.sessionUpdate, title: u.title ?? null, status: u.status ?? null }));
out.backend = state.requests.map((q) => ({ method: q.method, path: q.path, tokenIsTheSession: q.auth === `Bearer ${sessionEnv.ST_TOKEN}` }));
writeFileSync(`${OUT}/probe.json`, JSON.stringify(out, null, 2));
if (out.error) writeFileSync(`${OUT}/adapter.log`, log.join(""));
console.log(JSON.stringify(out, null, 2));
backend.close();
fakeApi.close();
