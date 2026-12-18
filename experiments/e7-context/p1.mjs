// P1: capabilities and config options; per-session model/effort at setup; usage of an "empty" message.
import { start, opts, prompt, OUT } from "./acp.mjs";
const LOG = `${OUT}/p1.ndjson`;
const c = start(LOG, { ANTHROPIC_MODEL: "claude-opus-5-5" });
const init = await c.request("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } });
console.log("agentCapabilities", JSON.stringify(init.agentCapabilities));
try { const o = await c.request("session/options", { cwd: `${OUT}/empty` }); console.log("session/options", JSON.stringify(opts(o))); } catch (e) { console.log("session/options error", e.message); }
const n = await c.request("session/new", { cwd: `${OUT}/empty`, mcpServers: [], configOptions: [{ configId: "model", value: "claude-haiku-5-5" }, { configId: "effort", value: "low" }] });
console.log("new with configOptions:", JSON.stringify(opts(n), null, 0));
const full = (n.configOptions ?? []).find((o) => o.id === "model");
console.log("model rows:", JSON.stringify((full?.options ?? []).map((o) => [o.value, o.name, o.description])));
console.log("modes:", JSON.stringify(n.modes?.availableModes?.map((m) => m.id)), "current", n.modes?.currentModeId);
console.log("P1 prompt1", JSON.stringify(await prompt(c, n.sessionId, "Respondé solo: OK")));
console.log("P1 prompt2", JSON.stringify(await prompt(c, n.sessionId, "Respondé solo: OK")));
c.kill(); process.exit(0);
