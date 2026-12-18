import { start, opts, prompt, OUT } from "./acp.mjs";
const c = start(`${OUT}/p3.ndjson`, { ANTHROPIC_MODEL: "claude-haiku-5-5" });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
const meta = { claudeCode: { options: { settingSources: [] } } };
const cwd = `${OUT}/empty`;
const show = (tag, r) => console.log(tag, JSON.stringify(opts(r).filter((o) => ["model", "effort", "fast", "ultracode"].includes(o.id)).map((o) => `${o.id}=${o.current}${o.id === "effort" ? "[" + o.values.join(",") + "]" : ""}`)));
const tot = (u) => u.inputTokens + u.cachedReadTokens + u.cachedWriteTokens;
const P = async (tag, sid) => { const r = await prompt(c, sid, "Respondé solo: OK"); console.log(tag, JSON.stringify({ total: tot(r.usage), read: r.usage.cachedReadTokens, write: r.usage.cachedWriteTokens, models: r.models?.map((m) => m.split(":")[0]) })); return r; };
const n = await c.request("session/new", { cwd, mcpServers: [], _meta: meta });
const sid = n.sessionId; show("new(no configOptions)", n);
// capabilities per model (no prompt)
for (const m of ["haiku", "sonnet", "opus", "fable", "claude-opus-4-8", "claude-haiku-4-5-20251001"]) show(`set model ${m}`, await c.request("session/set_config_option", { sessionId: sid, configId: "model", value: m }));
show("set haiku", await c.request("session/set_config_option", { sessionId: sid, configId: "model", value: "claude-haiku-5-5" }));
await P("T1 haiku", sid);
await P("T2 haiku", sid);
show("effort high", await c.request("session/set_config_option", { sessionId: sid, configId: "effort", value: "high" }));
await P("T3 haiku/high", sid);
show("model sonnet", await c.request("session/set_config_option", { sessionId: sid, configId: "model", value: "claude-sonnet-5-5" }));
await P("T4 sonnet", sid);
show("model haiku", await c.request("session/set_config_option", { sessionId: sid, configId: "model", value: "claude-haiku-5-5" }));
await P("T5 haiku again", sid);
// resume semantics
await c.request("session/close", { sessionId: sid });
const r1 = await c.request("session/resume", { sessionId: sid, cwd, mcpServers: [], _meta: meta });
show("resume (no configOptions)", r1);
await P("T6 after resume", sid);
await c.request("session/close", { sessionId: sid });
const r2 = await c.request("session/resume", { sessionId: sid, cwd, mcpServers: [], _meta: meta, configOptions: [{ configId: "model", value: "claude-sonnet-5-5" }, { configId: "effort", value: "low" }] });
show("resume (configOptions sonnet/low)", r2);
await P("T7 after resume w/ options", sid);
// compaction
const comp = await prompt(c, sid, "/compact");
console.log("compact", JSON.stringify({ stop: comp.stop, comp: comp.comp, usage: comp.usage }));
show("after compact (from last config)", { configOptions: (await c.request("session/set_config_option", { sessionId: sid, configId: "effort", value: "low" })).configOptions });
await P("T8 after compact", sid);
c.kill(); process.exit(0);
