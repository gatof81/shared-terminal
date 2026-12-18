// P2: breakdown of the context of an "empty" message, one variant per fresh adapter.
import { start, opts, prompt, OUT } from "./acp.mjs";
import { readFileSync } from "node:fs";
const PROTOCOL = readFileSync(`${OUT}/protocol.txt`, "utf8");
const [variant, model = "claude-haiku-5-5"] = process.argv.slice(2);
const WT = process.env.WT ?? process.cwd(), EMPTY = `${OUT}/empty`;
const V = {
	real: { cwd: WT, sp: true, o: {} },
	noproto: { cwd: WT, sp: false, o: {} },
	emptycwd: { cwd: EMPTY, sp: true, o: {} },
	nosettings: { cwd: WT, sp: true, o: { settingSources: [] } },
	useronly: { cwd: WT, sp: true, o: { settingSources: ["user"] } },
	projectonly: { cwd: WT, sp: true, o: { settingSources: ["project", "local"] } },
	notools: { cwd: WT, sp: true, o: { tools: [] } },
	nosugg: { cwd: WT, sp: true, o: { promptSuggestions: false } },
	bare: { cwd: EMPTY, sp: false, o: { settingSources: [], tools: [] } },
}[variant];
const c = start(`/tmp/st-tmp/e7-modelos/p2-${variant}-${model}.ndjson`, { ANTHROPIC_MODEL: model });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, _meta: { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } });
const n = await c.request("session/new", { cwd: V.cwd, mcpServers: [], ...(V.sp ? { systemPrompt: { mode: "append", content: [{ type: "text", text: PROTOCOL }] } } : {}), _meta: { claudeCode: { options: V.o } }, configOptions: [{ configId: "model", value: model }] });
await c.request("session/set_mode", { sessionId: n.sessionId, modeId: "bypassPermissions" });
const a = await prompt(c, n.sessionId, "Respondé solo: OK");
await new Promise((r) => setTimeout(r, 8000));
const b = await prompt(c, n.sessionId, "Respondé solo: OK");
const tot = (u) => u.inputTokens + u.cachedReadTokens + u.cachedWriteTokens;
console.log(JSON.stringify({ variant, model, t1: tot(a.usage), t2: tot(b.usage), u1: a.usage, u2: b.usage, m1: a.models, m2: b.models }));
c.kill(); process.exit(0);
