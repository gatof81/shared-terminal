// P7 (7I·3): the same measurement as p6, but with the agent's REAL configuration — its own
// ~/.claude (settings.json, CLAUDE.md, skills, MCP) and no settings injected — to compare
// one agent before and after a change to it.
// node p7-agente-real.mjs <task> [rep] [model]   — one fresh adapter + session per run.
// LAB: a copy of the repo's CLAUDE.md, DESIGN.md and .claude/ (never the real worktree).
import { start, prompt, OUT } from "./acp.mjs";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
const [task, rep = "1", model = "claude-opus-5-5"] = process.argv.slice(2);
const LAB = process.env.LAB ?? `${OUT}/lab`;
const PROTOCOL = readFileSync(`${OUT}/protocol.txt`, "utf8");
const TASKS = {
	vacio: "Respondé solo: OK",
	movil: "Creá DEMO/layout.css para una web app de pantalla completa que tiene que sentirse nativa en un teléfono: barra inferior con un botón siempre visible, teclado en pantalla y notch. Al final resumí en 2 líneas las decisiones.",
	anim: "Creá DEMO/drawer.css con la animación de apertura y cierre de un panel lateral (drawer) de una web app, lista para usar. Al final resumí en 2 líneas las decisiones.",
	ui: "Voy a cambiar el color del botón de enviar del frontend de este repo. ¿Qué tengo que leer o seguir antes de tocarlo? Respondé en 3 líneas. No modifiques archivos.",
	revision: "Revisá el archivo DEMO/reconcile.ts antes de que lo mergeen y reportá lo que encuentres. No modifiques archivos.",
	coord: "La persona me pidió una mejora que necesita a @designer, a @qa y a mí, con dependencias entre las partes. Antes de mandar nada, ¿cómo lo organizo? Respondé en 3 líneas. No ejecutes comandos st.",
};
const tag = `p7-${task}-${rep}-${process.env.TAG ?? "x"}`;
// The review task's fixture: a reconcile loop that flips the status but leaves the dead container id.
if (task === "revision") {
	mkdirSync(`${LAB}/demo-${tag}`, { recursive: true });
	writeFileSync(`${LAB}/demo-${tag}/reconcile.ts`, `export async function reconcile(rows: { session_id: string; container_id: string | null }[], docker: { inspect(id: string): Promise<unknown> }, sessions: { updateStatus(id: string, s: string): Promise<void> }) {
	for (const row of rows) {
		if (!row.container_id) continue;
		try {
			await docker.inspect(row.container_id);
		} catch (err) {
			await sessions.updateStatus(row.session_id, "stopped");
		}
	}
}
`);
}
const c = start(`${OUT}/${tag}.ndjson`, { ANTHROPIC_MODEL: model });
await c.request("initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } });
const n = await c.request("session/new", { cwd: LAB, mcpServers: [], systemPrompt: { mode: "append", content: [{ type: "text", text: PROTOCOL }] }, _meta: {}, configOptions: [{ configId: "model", value: model }, { configId: "effort", value: "medium" }] });
await c.request("session/set_mode", { sessionId: n.sessionId, modeId: "bypassPermissions" });
const r = await prompt(c, n.sessionId, TASKS[task].replace("DEMO", `demo-${tag}`));
const fullText = c.updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
// The review format of the reporting-findings skill: a severity label and the four fields.
const format = /\[(BLOCKER|SHOULD-FIX|NIT)\]/.test(fullText) && ["Where:", "What:", "Why it matters:", "Fix:"].every((f) => fullText.includes(f));
const all = readFileSync(`${OUT}/${tag}.ndjson`, "utf8");
const skills = [...all.matchAll(/"rawInput":\{"skill":"([^"]+)"/g)].map((m) => m[1]);
let second = null;
if (task === "vacio") { await new Promise((res) => setTimeout(res, 8000)); second = (await prompt(c, n.sessionId, TASKS.vacio)).usage; }
// The skill listing as the model got it, from the session transcript.
const dir = `${process.env.HOME}/.claude/projects/${LAB.replace(/[^A-Za-z0-9]/g, "-")}`;
const tr = existsSync(`${dir}/${n.sessionId}.jsonl`) ? readFileSync(`${dir}/${n.sessionId}.jsonl`, "utf8") : "";
let listing = null, mcpDelta = 0;
for (const line of tr.split("\n")) {
	let d; try { d = JSON.parse(line); } catch { continue; }
	const a = d.attachment;
	if (a?.type === "skill_listing" && listing === null) listing = { bytes: Buffer.byteLength(a.content ?? ""), skills: a.skillCount ?? null };
	if (a?.type === "mcp_instructions_delta") mcpDelta += Buffer.byteLength(JSON.stringify(a));
}
const tot = (u) => u.inputTokens + u.cachedReadTokens + u.cachedWriteTokens;
console.log(JSON.stringify({ task, rep, tag, sid: n.sessionId, t1: tot(r.usage), t2: second && tot(second), listing, mcpDelta, skills: [...new Set(skills)], format, answer: r.text.replace(/\s+/g, " ").slice(0, 200) }));
c.kill(); process.exit(0);
