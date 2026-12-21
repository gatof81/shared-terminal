// activaciones.mjs — 7A·8 (#858): cada agente lo corre sobre SUS datos (su token y sus transcripts) e imprime solo números.
// uso: node activaciones.mjs nombre=desde [nombre=desde …]
//   Ventanas contiguas: cada una termina donde empieza la siguiente; la última, ahora. La primera fecha es desde dónde se lee.
//   Ej.: node activaciones.mjs 6=2026-12-14T22:25Z 7=2026-12-21T00:00Z
// Fuente de la clase: el transcript de Claude Code del turno [st-msg #N] (criterio de 7A·6 c, extendido):
//   acuse        : el turno no usó ninguna herramienta;
//   solo lectura : solo consultas (st get/list/status/task show…, gh pr view/checks, git log/status, lecturas de archivos);
//   mantenimiento: consultas y solo `st task block|note|move|link…` o `st wait …` (dejó el tablero al día, nada más);
//   relevo       : consultas, quizá mantenimiento, y al menos un `st send`; nada más;
//   trabajo      : cualquier otra herramienta (editar, correr, comentar, mover el tablero, declarar una espera…).
// Fuente del tipo de activación: el mensaje (GET /api/acp/messages con el token del agente): persona, pedido, aviso,
// respuesta, entrega-espera, continuacion, sistema-otro. Tokens: model_usage del mensaje (7A·1 §1.2).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
// Las fechas se normalizan a toISOString(): se comparan como texto contra created_at, que la API devuelve así.
const W = process.argv.slice(2).map((a) => {
  const [name, at] = a.split("=");
  const t = Date.parse(at ?? "");
  if (!name || Number.isNaN(t)) { console.error(`ventana «${a}»: se espera nombre=fecha ISO`); process.exit(2); }
  return [name, new Date(t).toISOString()];
}).map(([name, a], i, all) => [name, a, all[i + 1]?.[1] ?? "9999"]);
if (!W.length) { console.error("uso: node activaciones.mjs nombre=desde [nombre=desde …]"); process.exit(2); }
if (W.some(([, a, b]) => a >= b)) { console.error("ventanas: las fechas tienen que ir en orden creciente"); process.exit(2); }
const SINCE = W[0][1];
const { ST_URL, ST_TOKEN, ST_AGENT } = process.env;
if (!ST_URL || !ST_TOKEN || !ST_AGENT) { console.error("faltan ST_URL, ST_TOKEN o ST_AGENT"); process.exit(2); }
// ── mensajes del agente (paginado hacia atrás hasta SINCE)
let before = null, all = [];
for (;;) {
  const r = await fetch(`${ST_URL}/api/acp/messages${before ? `?before=${before}` : ""}`, { headers: { authorization: `Bearer ${ST_TOKEN}` } });
  const page = await r.json();
  if (!Array.isArray(page) || !page.length) break;
  all = page.concat(all);
  if (page[0].created_at < SINCE) break;
  before = page[0].id;
}
const msgs = new Map(all.filter((m) => m.created_at >= SINCE && m.to_id === ST_AGENT).map((m) => [m.id, m]));
// ── transcripts: herramientas por turno
const files = [];
(function walk(d) { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".jsonl") && !p.includes(`${path.sep}subagents${path.sep}`)) files.push(p); } })(path.join(os.homedir(), ".claude", "projects"));
const seg = new Map(), seen = new Set(), span = new Map();
for (const f of files) {
  let cur = null;
  for (const l of fs.readFileSync(f, "utf8").split("\n")) {
    if (!l) continue; let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.type === "user" && !j.isSidechain) { const c = j.message?.content; const t = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x.type === "text").map((x) => x.text).join("\n") : ""; const m = /^\[st-msg #(\d+) /.exec(t); if (m) { cur = Number(m[1]); if (!seg.has(cur)) seg.set(cur, []); if (!span.has(cur)) span.set(cur, [j.timestamp, j.timestamp]); } }
    if (cur !== null && j.timestamp && (j.type === "assistant" || j.type === "user")) { const sp = span.get(cur); if (sp && j.timestamp > sp[1]) sp[1] = j.timestamp; }
    if (j.type === "assistant" && cur !== null) for (const b of j.message?.content ?? []) if (b.type === "tool_use" && !seen.has(b.id)) { seen.add(b.id); seg.get(cur).push(b.name === "Bash" ? String(b.input?.command ?? "") : `@${b.name}`); }
  }
}
const READ = /^(st (get|list|status|agents|wait list|task (show|list|tree|next)|know (search|show))|gh (pr|run) (view|checks|list|diff)|gh api [^|]*--jq|git (log|status|show|diff|fetch)|cat |ls |grep |head |tail |sed -n |wc |node -e )/;
const MAINT = /^st (task (block|unblock|note|move|link|unlink|assign|prio|done|archive|parent|type|handoff)|wait (pr|run|deploy|comment|cancel))\b/;
const classOf = (cmds) => {
  if (!cmds.length) return "acuse";
  const parts = cmds.flatMap((c) => (c.startsWith("@") ? [c] : c.split(/&&|;|\|\||\n/).map((s) => s.trim()).filter(Boolean).filter((s) => !/^(cd |echo |#)/.test(s))));
  const isRead = (p) => /^@(Read|ToolSearch|Grep|Glob)$/.test(p) || READ.test(p);
  const sends = parts.filter((p) => /^st send\b/.test(p)).length;
  const maint = parts.filter((p) => MAINT.test(p)).length;
  const reads = parts.filter(isRead).length;
  if (parts.length !== sends + maint + reads) return "trabajo";
  return sends ? "relevo" : maint ? "mantenimiento" : "solo lectura";
};
// ── clasificación y tabla
const wj = (m) => { try { return JSON.parse(m.wait_json || "null"); } catch { return null; } };
const kindOf = (m) => (m.kind === "reply" ? "respuesta" : m.from_id === "system" ? (wj(m)?.kind === "continuation" ? "continuacion" : m.wait_id ? "entrega-espera" : "sistema-otro") : m.from_id === "owner" ? "persona" : m.notice ? "aviso" : "pedido");
const tok = (m) => { const t = { in: 0, out: 0, cr: 0, cw: 0 }; try { for (const e of JSON.parse(m.usage_json || "[]")) for (const mu of e?.quota?.model_usage ?? []) { const c = mu.token_count; t.in += c.inputTokens || 0; t.out += c.outputTokens || 0; t.cr += c.cachedInputTokens || 0; t.cw += c.cachedWriteTokens || 0; } } catch {} return t; };
const out = new Map(); let noTranscript = 0;
for (const m of msgs.values()) {
  if (m.state !== "done" || !m.started_at || !m.finished_at || m.cancelled_at) continue;
  const w = W.find(([, a, b]) => m.created_at >= a && m.created_at < b)?.[0]; if (!w) continue;
  const cmds = seg.get(m.id); if (!cmds) { noTranscript++; continue; }
  const key = `${w}\t${kindOf(m)}\t${classOf(cmds)}`;
  const x = out.get(key) ?? { n: 0, in: 0, out: 0, cr: 0, cw: 0, s: 0, st: 0 }; const t = tok(m);
  const sp = span.get(m.id); if (sp) x.st += (Date.parse(sp[1]) - Date.parse(sp[0])) / 1000;
  x.n++; x.in += t.in; x.out += t.out; x.cr += t.cr; x.cw += t.cw; x.s += (Date.parse(m.finished_at) - Date.parse(m.started_at)) / 1000; out.set(key, x);
}
console.log(`# activaciones de @${ST_AGENT} desde ${SINCE} · ${msgs.size} mensajes · ${seg.size} turnos en transcripts · ${noTranscript} turnos sin transcript`);
// minutos = finished_at − started_at del mensaje (lo que ocupó el slot); minutos_transcript = del primer al último evento
// del turno en el transcript (incluye lo que la sesión siguió haciendo después de cerrar el mensaje, p. ej. por una
// notificación de una tarea en segundo plano).
console.log("ventana\tactivacion\tclase\tturnos\ttok_in\ttok_out\ttok_cache_read\ttok_cache_write\tminutos\tminutos_transcript");
for (const [k, x] of [...out].sort()) console.log(`${k}\t${x.n}\t${x.in}\t${x.out}\t${x.cr}\t${x.cw}\t${(x.s / 60).toFixed(1)}\t${(x.st / 60).toFixed(1)}`);
