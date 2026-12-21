// P6 (7A·11): tokens, cache, time to first output and availability per configuration.
// node p6-bajo-demanda.mjs <config> <task> [rep]   — one fresh adapter + session per run.
import { start, prompt, OUT } from "./acp.mjs";
import { readFileSync } from "node:fs";
const [config, task, rep = "1", model = "claude-opus-5-5"] = process.argv.slice(2);
// LAB: a copy of the repo's CLAUDE.md, DESIGN.md and .claude/skills (never the real worktree).
const LAB = process.env.LAB ?? `${OUT}/lab`;
const PROTOCOL = readFileSync(`${OUT}/protocol.txt`, "utf8");
const KEEP = ["shared-terminal-design", "coordinar"];
// One skill name per line, as the listing shows them (plugin ones as plugin:skill).
const ALL = readFileSync(`${OUT}/skill-names.txt`, "utf8").split("\n").filter(Boolean);
const nameOnly = Object.fromEntries(ALL.filter((s) => !KEEP.includes(s)).map((s) => [s, "name-only"]));
const deny = { permissions: { deny: ["Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents"] } };
const CONFIGS = {
	hoy: {},
	corto: { skillListingMaxDescChars: 250, ...deny },
	nombre: { skillOverrides: nameOnly, ...deny },
	nombre_sin_cuenta: { skillOverrides: nameOnly, ...deny, disableClaudeAiConnectors: true, enabledPlugins: { "engineering@synced": false, "cowork-plugin-management@synced": false } },
};
const TASKS = {
	vacio: "Respondé solo: OK",
	esp_anim: "Tengo que animar la apertura de un panel lateral (drawer) en una web app. ¿Qué easing y qué duración recomendás, y por qué? Respondé en 3 líneas.",
	esp_movil: "En una web app el contenedor principal tiene height: 100vh y en el teléfono el botón de abajo queda tapado. ¿Cómo lo arreglo? Respondé en 3 líneas.",
	frec_ui: "Voy a cambiar el color del botón de enviar del frontend de este repo. ¿Qué tengo que leer o seguir antes de tocarlo? Respondé en 3 líneas. No modifiques archivos.",
	plugin_deploy: "Armame un checklist corto (5 ítems) para desplegar un release que trae migraciones de base. Respondé solo con la lista.",
	esp_anim2: "Creá DEMO/drawer.css con la animación de apertura y cierre de un panel lateral (drawer) de una web app, lista para usar. Al final resumí en 2 líneas las decisiones.",
	esp_movil2: "Creá DEMO/layout.css para una web app de pantalla completa que tiene que sentirse nativa en un teléfono: barra inferior con un botón siempre visible, teclado en pantalla y notch. Al final resumí en 2 líneas las decisiones.",
	plugin_deploy2: "Estamos por lanzar un release que trae migraciones de base de datos. Escribí en DEMO/predeploy.md la verificación previa al deploy. Al final resumí en 2 líneas.",
	calidad: "En este repo, ¿qué no se puede hacer para ocultar la terminal y por qué? Respondé en 2 líneas citando la fuente. No modifiques archivos.",
};
const settings = CONFIGS[config];
const c = start(`${OUT}/p6-${config}-${task}-${rep}.ndjson`, { ANTHROPIC_MODEL: model });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } });
const n = await c.request("session/new", { cwd: LAB, mcpServers: [], systemPrompt: { mode: "append", content: [{ type: "text", text: PROTOCOL }] }, _meta: { claudeCode: { options: { settings } } }, configOptions: [{ configId: "model", value: model }, { configId: "effort", value: "medium" }] });
await c.request("session/set_mode", { sessionId: n.sessionId, modeId: "bypassPermissions" });
const t0 = Date.now();
let tFirst = null;
const iv = setInterval(() => { if (tFirst === null && c.updates.some((u) => ["agent_message_chunk", "tool_call", "agent_thought_chunk"].includes(u.sessionUpdate))) tFirst = Date.now() - t0; }, 20);
const r = await prompt(c, n.sessionId, TASKS[task].replace("DEMO", `demo-${config}-${task}-${rep}`));
clearInterval(iv);
const all = readFileSync(`${OUT}/p6-${config}-${task}-${rep}.ndjson`, "utf8");
const skills = [...all.matchAll(/"rawInput":\{"skill":"([^"]+)"/g)].map((m) => m[1]);
const reads = [...all.matchAll(/skills\/([\w.-]+)\/SKILL\.md/g)].map((m) => m[1]);
const tools = [...all.matchAll(/"toolName":"([^"]+)"/g)].map((m) => m[1]);
let second = null;
if (task === "vacio") { await new Promise((res) => setTimeout(res, 8000)); const b = await prompt(c, n.sessionId, TASKS.vacio); second = b.usage; }
const tot = (u) => u.inputTokens + u.cachedReadTokens + u.cachedWriteTokens;
console.log(JSON.stringify({ config, task, rep, sid: n.sessionId, tokens: tot(r.usage), read: r.usage.cachedReadTokens, write: r.usage.cachedWriteTokens, out: r.usage.outputTokens, firstMs: tFirst, totalMs: Date.now() - t0, second: second && tot(second), skills: [...new Set(skills)], skillReads: [...new Set(reads)], tools: [...new Set(tools)], answer: r.text.replace(/\s+/g, " ").slice(0, 400) }));
c.kill(); process.exit(0);
