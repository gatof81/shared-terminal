#!/usr/bin/env node
// What the model is offered, per configuration: Claude Code's own `system/init`
// (tools, MCP servers, skills, slash commands), through the SDK bundled with
// the adapter and the options the adapter builds (v2/agent.js: settingSources,
// bypassPermissions, disallowedTools, tools, settings). Stops before any model
// call. Usage: node tools.mjs <case.json>   (same case shape as lab.mjs)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const R = "/opt/st-acp/claude-acp-0.108.0/node_modules/@anthropic-ai";
const { query } = await import(`${R}/claude-agent-sdk/sdk.mjs`);
const here = new URL(".", import.meta.url).pathname;
const c = JSON.parse(readFileSync(process.argv[2], "utf8"));
const scratch = "/tmp/st-tmp/e8-lab/run";
mkdirSync(scratch, { recursive: true });
const cwd = c.cwd ?? mkdtempSync(`${scratch}/${c.name}-tcwd-`);
if (c.project) {
	mkdirSync(`${cwd}/.claude`, { recursive: true });
	writeFileSync(`${cwd}/.claude/settings.json`, JSON.stringify(c.project));
}
const env = {};
for (const [k, v] of Object.entries(process.env))
	if (!/^(ST_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_AGENT_SDK|AI_AGENT$|CLAUDE_EFFORT$)/.test(k)) env[k] = v;
env.ANTHROPIC_MODEL = c.model ?? "claude-sonnet-5-5";
Object.assign(env, c.env ?? {});
if (c.config !== "real") {
	const dir = mkdtempSync(`${scratch}/${c.name}-tconfig-`);
	writeFileSync(`${dir}/settings.json`, JSON.stringify(c.config ?? {}));
	const cred = `${homedir()}/.claude/.credentials.json`;
	if (existsSync(cred)) symlinkSync(cred, `${dir}/.credentials.json`);
	env.CLAUDE_CONFIG_DIR = dir;
}
const meta = c.meta ?? {};
const q = query({
	prompt: "ok",
	options: {
		cwd,
		env,
		settingSources: ["user", "project", "local"],
		permissionMode: "bypassPermissions",
		allowDangerouslySkipPermissions: true,
		mcpServers: c.mcp ? { probe: { command: "node", args: [`${here}mcp-probe.mjs`] } } : {},
		disallowedTools: meta.disallowedTools ?? [],
		tools: meta.tools ?? { type: "preset", preset: "claude_code" },
		...(meta.settings ? { settings: meta.settings } : {}),
		...(meta.strictMcpConfig ? { strictMcpConfig: true } : {}),
		pathToClaudeCodeExecutable: `${R}/claude-agent-sdk-linux-x64/claude`,
	},
});
for await (const m of q) {
	if (m.type === "system" && m.subtype === "init") {
		console.log(JSON.stringify({ name: c.name, version: m.claude_code_version, tools: m.tools, mcp: m.mcp_servers, skills: m.skills, commands: m.slash_commands?.length }));
		break;
	}
}
process.exit(0);
