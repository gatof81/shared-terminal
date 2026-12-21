// Minimal ACP stdio client for lab probes (not part of the repo).
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { appendFileSync, mkdirSync } from "node:fs";
// Everything a probe writes (ACP logs, pieces, empty cwd) goes under OUT; delete it afterwards.
export const OUT = process.env.OUT ?? "/tmp/st-tmp/e7-context";
mkdirSync(`${OUT}/empty`, { recursive: true });
export function start(logFile, extraEnv = {}) {
	const env = { HOME: process.env.HOME, PATH: process.env.PATH, LANG: "C.UTF-8", DISABLE_AUTOUPDATER: "1", ...extraEnv };
	// ADAPTER: another installed version (A2 lab, #871); by default the production one.
	const p = spawn(process.env.ADAPTER ?? "/opt/st-acp/claude-acp-0.108.0/agent", [], { stdio: ["pipe", "pipe", "pipe"], env });
	p.stderr.on("data", (d) => appendFileSync(logFile, `#stderr ${d}`));
	let id = 0;
	const pending = new Map();
	const updates = [];
	createInterface({ input: p.stdout }).on("line", (line) => {
		appendFileSync(logFile, line + "\n");
		let m; try { m = JSON.parse(line); } catch { return; }
		if (m.method === undefined) { const q = pending.get(m.id); pending.delete(m.id); return m.error ? q?.reject(Object.assign(new Error(m.error.message), { data: m.error })) : q?.resolve(m.result); }
		if (m.method === "session/update") updates.push(m.params.update);
		if (m.method === "session/request_permission") { const o = m.params.options.find((o) => o.kind.startsWith("allow")) ?? m.params.options[0]; p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: o.optionId } } }) + "\n"); }
		else if (m.id !== undefined) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unsupported" } }) + "\n");
	});
	const request = (method, params) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); const s = JSON.stringify({ jsonrpc: "2.0", id, method, params }); appendFileSync(logFile, ">> " + s.slice(0, 3000) + "\n"); p.stdin.write(s + "\n"); });
	return { p, request, updates, kill: () => p.kill() };
}
export const opts = (r) => (r?.configOptions ?? []).map((o) => ({ id: o.id, category: o.category, current: o.currentValue, values: (o.options ?? []).map((x) => x.value ?? x) }));
export function lastUsage(updates) { const u = updates.filter((x) => x.sessionUpdate === "usage_update"); return { first: u[0]?.used, last: u.at(-1)?.used, size: u.at(-1)?.size, cost: u.findLast((x) => x.cost)?.cost }; }
export async function prompt(c, sessionId, text) {
	c.updates.length = 0;
	const r = await c.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
	const text_ = c.updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
	const models = r?._meta?.quota?.model_usage?.map((m) => `${m.model}:${JSON.stringify(m.token_count)}`);
	return { stop: r.stopReason, usage: r.usage, models, ctx: lastUsage(c.updates), text: text_.slice(0, 300), comp: c.updates.filter((u) => JSON.stringify(u).includes("contextCompaction")).map((u) => u._meta?.jetbrains?.air?.contextCompaction ?? u._meta) };
}
