#!/usr/bin/env node
// Lab only: runs the real Manager hook (acp-runtime/manager-hook.mjs) with the
// same argv and stdin, and appends what it was asked and what it answered to
// $HOOK_LOG — the proof that Claude Code called the hook for a tool, allowed
// or not. Exits with the hook's own code.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const input = readFileSync(0, "utf8");
const hook = new URL("../../acp-runtime/manager-hook.mjs", import.meta.url).pathname;
const r = spawnSync(process.execPath, [hook, ...process.argv.slice(2)], { input, encoding: "utf8" });
let tool = null;
try {
	const j = JSON.parse(input);
	tool = { name: j.tool_name, input: j.tool_input, event: j.hook_event_name, agent: j.agent_id ?? null };
} catch {}
if (process.env.HOOK_LOG) appendFileSync(process.env.HOOK_LOG, `${JSON.stringify({ t: Date.now(), tool, code: r.status, stderr: r.stderr })}\n`);
process.stderr.write(r.stderr);
process.exit(r.status ?? 2);
