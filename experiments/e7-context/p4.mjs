import { start, opts, prompt, OUT } from "./acp.mjs";
const c = start(`${OUT}/p4.ndjson`, { ANTHROPIC_MODEL: "claude-haiku-5-5" });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
const cwd = `${OUT}/empty`;
const cur = (r) => opts(r).filter((o) => ["model", "effort"].includes(o.id)).map((o) => `${o.id}=${o.current}`).join(" ");
for (const [label, meta] of [["settingSources=[]", { settingSources: [] }], ["settings reales (user)", { settingSources: ["user"] }]]) {
	for (const m of ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]) {
		const n = await c.request("session/new", { cwd, mcpServers: [], _meta: { claudeCode: { options: { ...meta, tools: ["Bash"], promptSuggestions: false } } }, configOptions: [{ configId: "model", value: m }] });
		await c.request("session/set_mode", { sessionId: n.sessionId, modeId: "bypassPermissions" });
		const r = await prompt(c, n.sessionId, "Ejecutá exactamente: echo \"E=$CLAUDE_EFFORT L=$CLAUDE_CODE_EFFORT_LEVEL\" y respondé solo con la salida.");
		console.log(label, m, cur(n), "→", r.text.trim().split("\n").pop());
		await c.request("session/close", { sessionId: n.sessionId });
	}
}
// resume after a mid-session switch, without configOptions
const n = await c.request("session/new", { cwd, mcpServers: [], _meta: { claudeCode: { options: { settingSources: [], promptSuggestions: false } } } });
await prompt(c, n.sessionId, "Respondé solo: OK");
await c.request("session/set_config_option", { sessionId: n.sessionId, configId: "model", value: "claude-sonnet-5-5" });
await c.request("session/set_config_option", { sessionId: n.sessionId, configId: "effort", value: "low" });
await prompt(c, n.sessionId, "Respondé solo: OK");
await c.request("session/close", { sessionId: n.sessionId });
const r = await c.request("session/resume", { sessionId: n.sessionId, cwd, mcpServers: [], _meta: { claudeCode: { options: { settingSources: [], promptSuggestions: false } } } });
console.log("resume after switch to sonnet/low, launch model haiku:", cur(r));
const t = await prompt(c, n.sessionId, "Respondé solo: OK");
console.log("turn after resume runs on", t.models?.map((m) => m.split(":")[0]));
c.kill(); process.exit(0);
