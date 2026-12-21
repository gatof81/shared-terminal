// P7 (E-2, #959): does `promptSuggestions: false` remove the extra call, and does
// anything else in the turn change? One fresh adapter per run, N real turns with
// tools, the same `_meta.claudeCode.options` shape the runner sends (plus or minus
// the flag). Usage: [RESUME=<sessionId>] node p7-sugerencias.mjs <sugg|nosugg> [modelo] [turnos]
import { start, prompt, OUT } from "./acp.mjs";
import { readFileSync } from "node:fs";
const PROTOCOL = readFileSync(`${OUT}/protocol.txt`, "utf8");
const [variant, model = "claude-haiku-5-5", nTurns = "5"] = process.argv.slice(2);
if (!["sugg", "nosugg"].includes(variant)) throw new Error("variante: sugg | nosugg");
const WT = process.env.WT ?? process.cwd();
const options = { env: { ST_LAB: "1" }, ...(variant === "nosugg" ? { promptSuggestions: false } : {}) };
const PROMPTS = [
	"Respondé solo: OK",
	"¿Cuántas líneas tiene acp-runtime/header.mjs? Usá una herramienta y respondé solo el número.",
	"Corré `git log -1 --format=%h` y respondé solo el hash.",
	"Nombrá en una línea la primera sección (##) de docs/REGRESSIONS.md.",
	"Respondé solo: listo",
	"¿Cuántos archivos .mjs hay en acp-runtime/ (sin subdirectorios)? Respondé solo el número.",
].slice(0, Number(nTurns));
// The runner hands the adapter its whole environment (minus ST_TOKEN): so does the probe,
// without any st credential, so the lab session cannot act on the real board.
const { ST_TOKEN, ST_KEEP, ST_WORK, ...inherited } = process.env;
const c = start(`${OUT}/p7-${variant}-${model}-${Date.now()}.ndjson`, { ...inherited, ANTHROPIC_MODEL: model });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, _meta: { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } });
// RESUME=<sessionId>: resume that session (as the runner does almost always) instead of a new one.
const sp = { mode: "append", content: [{ type: "text", text: PROTOCOL }] };
const n = process.env.RESUME
	? { sessionId: process.env.RESUME, ...(await c.request("session/resume", { sessionId: process.env.RESUME, cwd: WT, mcpServers: [], systemPrompt: sp, _meta: { claudeCode: { options } } })) }
	: await c.request("session/new", { cwd: WT, mcpServers: [], systemPrompt: sp, _meta: { claudeCode: { options } }, configOptions: [{ configId: "model", value: model }] });
await c.request("session/set_mode", { sessionId: n.sessionId, modeId: "bypassPermissions" });
const sum = (u) => (u ? u.inputTokens + u.outputTokens + u.cachedReadTokens + u.cachedWriteTokens : null);
const turns = [];
for (const text of PROMPTS) {
	const r = await prompt(c, n.sessionId, text);
	// The suggestion arrives after the turn's `result`: give it time before counting.
	await new Promise((res) => setTimeout(res, 8000));
	const kinds = {};
	for (const u of c.updates) kinds[u.sessionUpdate] = (kinds[u.sessionUpdate] ?? 0) + 1;
	const sugg = c.updates.filter((u) => u.sessionUpdate === "session_info_update" && u._meta?.promptSuggestions !== undefined).length;
	turns.push({ stop: r.stop, usage: sum(r.usage), models: r.models, sugg, kinds, text: r.text.slice(0, 80) });
}
console.log(JSON.stringify({ variant, model, sessionId: n.sessionId, turns }));
c.kill();
process.exit(0);
