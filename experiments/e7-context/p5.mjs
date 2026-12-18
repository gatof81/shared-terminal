import { start, prompt, OUT } from "./acp.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(`${OUT}/denycwd/.claude`, { recursive: true });
writeFileSync(`${OUT}/denycwd/.claude/settings.json`, JSON.stringify({ permissions: { deny: ["Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents"] } }));
const c = start(`${OUT}/p5.ndjson`, { ANTHROPIC_MODEL: "claude-haiku-5-5" });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } });
const tot = (u) => u.inputTokens + u.cachedReadTokens + u.cachedWriteTokens;
for (const [label, cwd, o] of [
	["base", `${OUT}/empty`, {}],
	["disallowedTools option", `${OUT}/empty`, { disallowedTools: ["Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents"] }],
	["settings permissions.deny", `${OUT}/denycwd`, {}],
]) {
	const n = await c.request("session/new", { cwd, mcpServers: [], _meta: { claudeCode: { options: { promptSuggestions: false, ...o } } } });
	const r = await prompt(c, n.sessionId, "Respondé solo: OK");
	console.log(label, tot(r.usage), n.sessionId);
	await c.request("session/close", { sessionId: n.sessionId });
}
c.kill(); process.exit(0);
