// datos.mjs — cifras de una etapa desde la base (partes 0, A, D, T, S, M, U, B, C, P). Origen: E7-DATOS v2 (#857).
// uso: node datos.mjs <copia.sqlite> <idCorto> [nombre=desde …]
//   idCorto: los 8 primeros hexadecimales del project_id.
//   nombre=desde: ventanas contiguas (cada una termina donde empieza la siguiente; la última, en el fin de la copia).
//   «30d» se agrega siempre. Ej.: node datos.mjs copia.sqlite 3f88207c 6=2026-12-14T22:25Z 7=2026-12-21T00:00Z
// Solo lectura, sobre una COPIA CERRADA (se rechaza si hay un -wal al lado). Solo números, códigos y los
// nombres de los agentes de ESTE proyecto: ninguna consulta selecciona body, result_text, note, request,
// answer, title, ref, delivery_note ni outcome_json entero (de outcome_json solo los códigos event/reasonCode).
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const [file, short, ...winArgs] = process.argv.slice(2);
if (!file || !short) { console.error("uso: node datos.mjs <copia.sqlite> <idCorto> [nombre=desde …]"); process.exit(2); }
// Un -wal con contenido son páginas que el archivo principal todavía no tiene: no es una copia cerrada. Uno VACÍO
// sí lo es, y lo deja la propia lectura: abrir en solo lectura una base en modo WAL crea -wal y -shm al lado, así
// que rechazar cualquier -wal impedía correr el guion dos veces sobre la misma copia. Solo stat: nunca abrir por fs.
const wal = `${file}-wal`;
if (fs.existsSync(wal) && fs.statSync(wal).size > 0) { console.error("hay un -wal con contenido al lado: no es una copia cerrada"); process.exit(2); }
if (!/^[0-9a-f]{8}$/.test(short)) { console.error("idCorto: 8 hexadecimales"); process.exit(2); }
const db = new DatabaseSync(file, { readOnly: true });
const q = (sql, ...p) => db.prepare(sql).all(...p);

// ── Proyecto y dueño, resueltos UNA vez por id (no por nombre) ─────────────────
const pr = q("SELECT project_id, owner_user_id FROM projects WHERE project_id LIKE ? || '%'", short);
if (pr.length !== 1) { console.error(`proyecto ${short}: ${pr.length} coincidencias`); process.exit(2); }
const { project_id: PID, owner_user_id: OWNER } = pr[0];
const AGENTS = q("SELECT name FROM acp_agents WHERE owner_user_id = ? AND project_id = ? ORDER BY name", OWNER, PID).map((r) => r.name);
const IS_AGENT = new Set(AGENTS);
const inList = AGENTS.map(() => "?").join(",");
// Un mensaje es del proyecto si su dueño es el del proyecto, su destinatario es un agente del proyecto y su
// project_id es el del proyecto o NULL (un directo: se atribuye por el agente que lo recibe).
const MSG_SCOPE = `m.owner_user_id = ? AND m.to_id IN (${inList}) AND (m.project_id = ? OR m.project_id IS NULL)`;
const MSG_ARGS = [OWNER, ...AGENTS, PID];

// ── Ventanas: UNA tabla para todo el pedido. Pertenencia: created_at en [desde, hasta) ──
const schema = q("SELECT MAX(version) AS v FROM schema_migrations")[0].v;
const copyNow = q(`SELECT MAX(x) AS t FROM (SELECT MAX(created_at) AS x FROM agent_messages m WHERE ${MSG_SCOPE}
  UNION ALL SELECT MAX(finished_at) FROM agent_messages m WHERE ${MSG_SCOPE})`, ...MSG_ARGS, ...MSG_ARGS)[0].t;
const iso = (ms) => new Date(ms).toISOString();
// Las fechas se normalizan a toISOString(): la pertenencia compara texto contra created_at, que la base guarda así.
const starts = winArgs.map((a) => {
  const [name, at] = a.split("=");
  const t = Date.parse(at ?? "");
  if (!name || Number.isNaN(t)) { console.error(`ventana «${a}»: se espera nombre=fecha ISO`); process.exit(2); }
  return [name, iso(t)];
});
if (starts.some(([, a], i) => i && a <= starts[i - 1][1])) { console.error("ventanas: las fechas tienen que ir en orden creciente"); process.exit(2); }
const WINDOWS = [
  ...starts.map(([name, a], i) => [name, a, starts[i + 1]?.[1] ?? copyNow]),
  ["30d", iso(Date.parse(copyNow) - 30 * 86_400_000), copyNow],
];
const winsOf = (ts) => (ts ? WINDOWS.filter(([, a, b]) => ts >= a && ts < b).map(([w]) => w) : []);
// Las que terminan en el último instante de la copia (la última y «30d»): ese instante entra (hasta inclusive).
const winsOfIncl = (ts) => { const w = winsOf(ts); if (ts === copyNow) for (const [n, , b] of WINDOWS) if (b === copyNow && !w.includes(n)) w.push(n); return w; };

// ── Utilidades ────────────────────────────────────────────────────────────────
const pct = (vals, p) => { if (!vals.length) return ""; const s = [...vals].sort((a, b) => a - b); return s[Math.max(0, Math.ceil(p * s.length) - 1)]; };
const ms = (s) => Date.parse(s);
const sec = (a, b) => (a && b ? Math.round((ms(b) - ms(a)) / 1000) : null);
const h2 = (x) => (x / 3_600_000).toFixed(2);
const print = (title, cols, rows) => {
  console.log(`\n## ${title}`);
  console.log(cols.join("\t"));
  for (const r of rows) console.log(cols.map((c) => r[c] ?? "").join("\t"));
};
const bump = (map, key, init) => { if (!map.has(key)) map.set(key, init()); return map.get(key); };
const TOK = ["tok_in", "tok_out", "tok_cache_read", "tok_cache_write", "tok_reasoning"];
const SRC = { tok_in: "inputTokens", tok_out: "outputTokens", tok_cache_read: "cachedInputTokens", tok_cache_write: "cachedWriteTokens", tok_reasoning: "reasoningOutputTokens" };
// Las tres unidades: un mensaje (fila de agent_messages) = un turno; un prompt = una entrada de usage_json
// (una por session/prompt: la del mensaje y, si hubo, la de [st-check]); una fila de consumo = un modelo dentro
// de quota.model_usage de un prompt. Las llamadas al modelo dentro de un prompt NO se guardan.
function usageOf(raw) {
  const out = { prompts: 0, rows: 0, perModel: new Map(), tok: Object.fromEntries(TOK.map((k) => [k, 0])), has: false };
  if (!raw) return out;
  let e; try { e = JSON.parse(raw); } catch { return out; }
  if (!Array.isArray(e)) return out;
  out.prompts = e.length;
  for (const p of e) for (const mu of p?.quota?.model_usage ?? []) {
    if (!mu?.token_count || typeof mu.model !== "string") continue;
    out.has = true; out.rows++;
    const pm = bump(out.perModel, mu.model, () => ({ rows: 0, prompts: new Set(), ...Object.fromEntries(TOK.map((k) => [k, 0])) }));
    pm.rows++; pm.prompts.add(p);
    for (const k of TOK) { const v = mu.token_count[SRC[k]]; if (Number.isSafeInteger(v) && v >= 0) { out.tok[k] += v; pm[k] += v; } }
  }
  return out;
}
// La persona es solo `owner` (como baseline.ts:119-124). Un remitente que no es la persona, ni el sistema, ni un agente de
// este proyecto (p. ej. un directo de un agente de otro proyecto del mismo dueño) es «otro-origen»: nunca se nombra.
const origin = (m) => (m.kind === "reply" ? "respuesta" : m.from_id === "system" ? "sistema" : IS_AGENT.has(m.from_id) ? (m.notice ? "agente-aviso" : "agente-pedido") : m.from_id === "owner" ? "persona" : "otro-origen");

// ── Filas: solo columnas estructurales ──────────────────────────────────────────
const msgs = q(`SELECT m.id, m.from_id, m.to_id, m.kind, m.notice, m.wait_id, m.state, m.attempts, m.requeues, m.recovery_of,
    m.created_at, m.started_at, m.finished_at, m.cancelled_at, m.reviewed_at, m.task_id, m.usage_json,
    -- D-6: la nota real del corte de la cuenta es «You've hit your monthly spend limit …»; '%hit your limit%' daba 0.
    (m.state = 'uncertain' AND m.note LIKE '%spend limit%') AS limit_hit,
    (SELECT COALESCE(t.root_id, t.id) FROM tasks t WHERE t.id = m.task_id AND t.owner_user_id = m.owner_user_id AND t.project_id = ?) AS troot
  FROM agent_messages m WHERE ${MSG_SCOPE}`, PID, ...MSG_ARGS);

// ── Parte 0 — control ────────────────────────────────────────────────────────────
print("0 · Control", ["schema", "proyecto", "agentes", "copia_hasta", "mensajes_del_proyecto"], [{ schema, proyecto: short, agentes: AGENTS.join(","), copia_hasta: copyNow, mensajes_del_proyecto: msgs.length }]);
print("0 · Ventanas (pertenencia por created_at, [desde, hasta))", ["ventana", "desde", "hasta"], WINDOWS.map(([ventana, desde, hasta]) => ({ ventana, desde, hasta })));

// ── Parte A — por ventana × agente × origen ──────────────────────────────────────
const A = new Map(), T = new Map(), M = new Map(), byWinAgent = new Map();
const DUR_B = [[30, "<30s"], [120, "30s-2m"], [600, "2-10m"], [1800, "10-30m"], [Infinity, ">=30m"]];
const OUT_B = [[200, "<200"], [1000, "200-1k"], [5000, "1k-5k"], [20000, "5k-20k"], [Infinity, ">=20k"]];
const bucket = (v, B) => B.find(([lim]) => v < lim)[1];
for (const m of msgs) {
  const u = usageOf(m.usage_json);
  const o = origin(m);
  const ran = m.started_at && m.finished_at && !m.cancelled_at;
  const dur = ran ? (ms(m.finished_at) - ms(m.started_at)) : null;
  for (const w of winsOfIncl(m.created_at)) {
    const a = bump(A, `${w}\t${m.to_id}\t${o}`, () => ({ ventana: w, agente: m.to_id, origen: o, mensajes: 0, entregas_espera: 0, cancelados: 0, done: 0, failed: 0, uncertain: 0, uncertain_sin_revisar: 0, uncertain_limite: 0, requeues: 0, reintentos: 0, informes_recuperacion: 0, con_tarea: 0, sin_tarea: 0, con_usage: 0, corridos_sin_usage: 0, prompts: 0, filas_consumo: 0, ...Object.fromEntries(TOK.map((k) => [k, 0])), _run: 0, _wait: [], _dur: [] }));
    a.mensajes++;
    if (m.wait_id) a.entregas_espera++;
    if (m.cancelled_at) a.cancelados++;
    else if (m.state === "done") a.done++;
    else if (m.state === "failed") a.failed++;
    if (m.state === "uncertain") { a.uncertain++; if (!m.reviewed_at) a.uncertain_sin_revisar++; if (m.limit_hit) a.uncertain_limite++; }
    a.requeues += m.requeues || 0;
    if (m.attempts > 1) a.reintentos++;
    if (m.recovery_of) a.informes_recuperacion++;
    if (m.task_id) a.con_tarea++; else a.sin_tarea++;
    if (u.has) a.con_usage++; else if (ran) a.corridos_sin_usage++;
    a.prompts += u.prompts; a.filas_consumo += u.rows;
    for (const k of TOK) a[k] += u.tok[k];
    if (m.started_at && m.attempts === 1 && !m.cancelled_at) a._wait.push(sec(m.created_at, m.started_at));
    if (ran && m.state !== "uncertain") { a._run += dur; a._dur.push(Math.round(dur / 1000)); }
    // Parte T — tramos de duración × salida (para separar acuses de trabajo sin leer texto)
    if (ran && m.state === "done") {
      const tt = bump(T, `${w}\t${m.to_id}\t${o}\t${bucket(dur / 1000, DUR_B)}\t${bucket(u.tok.tok_out, OUT_B)}`, () => ({ ventana: w, agente: m.to_id, origen: o, tramo_duracion: bucket(dur / 1000, DUR_B), tramo_salida: bucket(u.tok.tok_out, OUT_B), mensajes: 0, sin_usage: 0, tok_out: 0, segundos: 0 }));
      tt.mensajes++; if (!u.has) tt.sin_usage++; tt.tok_out += u.tok.tok_out; tt.segundos += Math.round(dur / 1000);
    }
    // Parte M — por modelo
    for (const [model, pm] of u.perModel) {
      const mm = bump(M, `${w}\t${m.to_id}\t${model}`, () => ({ ventana: w, agente: m.to_id, modelo: model, mensajes: 0, prompts: 0, filas_consumo: 0, ...Object.fromEntries(TOK.map((k) => [k, 0])) }));
      mm.mensajes++; mm.prompts += pm.prompts.size; mm.filas_consumo += pm.rows;
      for (const k of TOK) mm[k] += pm[k];
    }
    if (ran && m.state !== "uncertain") bump(byWinAgent, `${w}\t${m.to_id}`, () => []).push([ms(m.started_at), ms(m.finished_at), m.kind !== "reply" ? m.task_id : null]);
  }
}
// Parte D — tokens por agente y día UTC (por created_at), para el día más caro y la mediana de días.
const D = new Map();
for (const m of msgs) { const u = usageOf(m.usage_json); if (!u.has) continue; const d = m.created_at.slice(0, 10);
  for (const w of winsOfIncl(m.created_at)) { const x = bump(D, `${w}\t${d}\t${m.to_id}`, () => ({ ventana: w, dia_utc: d, agente: m.to_id, mensajes: 0, ...Object.fromEntries(TOK.map((k) => [k, 0])) })); x.mensajes++; for (const k of TOK) x[k] += u.tok[k]; } }
const Acols = ["ventana", "agente", "origen", "mensajes", "entregas_espera", "cancelados", "done", "failed", "uncertain", "uncertain_sin_revisar", "uncertain_limite", "requeues", "reintentos", "informes_recuperacion", "con_tarea", "sin_tarea", "con_usage", "corridos_sin_usage", "prompts", "filas_consumo", ...TOK, "horas_ejecucion", "cola_s_p50", "cola_s_p90", "cola_s_max", "dur_s_p50", "dur_s_p90", "dur_s_max"];
print("A · Mensajes por ventana, agente y origen (mensaje = turno; tokens de model_usage)", Acols,
  [...A.values()].map((a) => ({ ...a, horas_ejecucion: h2(a._run), cola_s_p50: pct(a._wait, 0.5), cola_s_p90: pct(a._wait, 0.9), cola_s_max: pct(a._wait, 1), dur_s_p50: pct(a._dur, 0.5), dur_s_p90: pct(a._dur, 0.9), dur_s_max: pct(a._dur, 1) })));
print("D · Tokens por agente y día UTC (mensajes con usage)", ["ventana", "dia_utc", "agente", "mensajes", ...TOK], [...D.values()]);
print("T · Tramos de duración y de salida (mensajes done)", ["ventana", "agente", "origen", "tramo_duracion", "tramo_salida", "mensajes", "sin_usage", "tok_out", "segundos"], [...T.values()]);

// ── Parte S — ocupación de slots por ventana y agente ───────────────────────────
const S = [];
for (const [k, iv] of byWinAgent) {
  const [ventana, agente] = k.split("\t");
  const ev = iv.flatMap(([a, b]) => [[a, 1], [b, -1]]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let c = 0, last = null, union = 0, two = 0, peak = 0, sum = 0;
  for (const [a, b] of iv) sum += b - a;
  for (const [t, d] of ev) { if (last !== null) { if (c >= 1) union += t - last; if (c >= 2) two += t - last; } c += d; peak = Math.max(peak, c); last = t; }
  // Re-trabajo: dos ejecuciones del mismo agente sobre la misma tarea (no respuestas) solapadas más de 5 min.
  let same = 0; const byTask = new Map(); for (const x of iv) if (x[2]) bump(byTask, x[2], () => []).push(x);
  for (const L of byTask.values()) for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) if (Math.min(L[i][1], L[j][1]) - Math.max(L[i][0], L[j][0]) > 300_000) same++;
  S.push({ ventana, agente, turnos: iv.length, horas_union: h2(union), horas_suma: h2(sum), horas_2_o_mas: h2(two), pico: peak, misma_tarea_solapada_5min: same });
}
print("S · Ocupación (intervalos started→finished de mensajes no interrumpidos)", ["ventana", "agente", "turnos", "horas_union", "horas_suma", "horas_2_o_mas", "pico", "misma_tarea_solapada_5min"], S);
print("M · Por agente y modelo (mensajes con ese modelo · prompts que lo usaron · filas de consumo)", ["ventana", "agente", "modelo", "mensajes", "prompts", "filas_consumo", ...TOK], [...M.values()]);

// ── Parte U — intervenciones de la persona ───────────────────────────────────────
const qs = q(`SELECT qq.agent, qq.state, qq.created_at, qq.answered_at FROM agent_questions qq
  LEFT JOIN agent_messages m ON m.id = qq.message_id AND m.owner_user_id = qq.owner_user_id
  WHERE qq.owner_user_id = ? AND qq.agent IN (${inList}) AND (m.id IS NULL OR m.project_id = ? OR m.project_id IS NULL)`, OWNER, ...AGENTS, PID);
const U1 = new Map();
for (const r of qs) for (const w of winsOfIncl(r.created_at)) { const x = bump(U1, `${w}\t${r.agent}\t${r.state}`, () => ({ ventana: w, agente: r.agent, estado: r.state, preguntas: 0, _s: [] })); x.preguntas++; const s = sec(r.created_at, r.answered_at); if (s !== null) x._s.push(s); }
print("U1 · Preguntas a la persona: estado y segundos hasta la respuesta", ["ventana", "agente", "estado", "preguntas", "resp_s_p50", "resp_s_max"], [...U1.values()].map((x) => ({ ...x, resp_s_p50: pct(x._s, 0.5), resp_s_max: pct(x._s, 1) })));
const U2 = new Map();
for (const m of msgs.filter((m) => m.state === "uncertain" || m.requeues > 0)) for (const w of winsOfIncl(m.created_at)) { const x = bump(U2, `${w}\t${m.to_id}`, () => ({ ventana: w, agente: m.to_id, interrumpidos_hoy: 0, revisados: 0, reencolados: 0, _s: [] })); if (m.state === "uncertain") { x.interrumpidos_hoy++; if (m.reviewed_at) { x.revisados++; const s = sec(m.finished_at, m.reviewed_at); if (s !== null) x._s.push(s); } } x.reencolados += m.requeues || 0; }
print("U2 · Interrupciones: revisadas y segundos hasta revisarlas", ["ventana", "agente", "interrumpidos_hoy", "revisados", "reencolados", "rev_s_p50", "rev_s_max"], [...U2.values()].map((x) => ({ ...x, rev_s_p50: pct(x._s, 0.5), rev_s_max: pct(x._s, 1) })));
const waits = q(`SELECT w.agent, w.kind, w.state, w.delivery, w.held_reason, w.task_id, w.created_at, w.closed_at, w.reviewed_at,
    json_extract(w.outcome_json, '$.event') AS event, json_extract(w.outcome_json, '$.reasonCode') AS reason_code
  FROM external_waits w WHERE w.owner_user_id = ? AND w.project_id = ?`, OWNER, PID);
const U3 = new Map();
for (const r of waits.filter((r) => r.delivery === "held")) for (const w of winsOfIncl(r.created_at)) { const x = bump(U3, `${w}\t${r.kind}\t${r.held_reason}`, () => ({ ventana: w, tipo: r.kind, motivo: r.held_reason, retenidas: 0, vistas: 0, _s: [] })); x.retenidas++; if (r.reviewed_at) { x.vistas++; const s = sec(r.closed_at ?? r.created_at, r.reviewed_at); if (s !== null) x._s.push(s); } }
print("U3 · Retenidas para la persona: motivo y segundos hasta darlas por vistas", ["ventana", "tipo", "motivo", "retenidas", "vistas", "vista_s_p50", "vista_s_max"], [...U3.values()].map((x) => ({ ...x, vista_s_p50: pct(x._s, 0.5), vista_s_max: pct(x._s, 1) })));
const U4 = new Map();
for (const m of msgs.filter((m) => origin(m) === "persona")) for (const w of winsOfIncl(m.created_at)) { const d = m.created_at.slice(0, 10); const x = bump(U4, `${w}\t${d}\t${m.to_id}`, () => ({ ventana: w, dia_utc: d, agente: m.to_id, mensajes: 0 })); x.mensajes++; }
print("U4 · Mensajes de la persona por día UTC y agente", ["ventana", "dia_utc", "agente", "mensajes"], [...U4.values()]);

// ── Parte B — esperas, entregas y retenidas; Parte C — continuaciones por evento ─
const B = new Map(), C = new Map();
for (const r of waits) for (const w of winsOfIncl(r.created_at)) {
  const b = bump(B, `${w}\t${r.agent}\t${r.kind}\t${r.state}\t${r.delivery}\t${r.held_reason}`, () => ({ ventana: w, agente: r.agent ?? "", tipo: r.kind, estado: r.state, entrega: r.delivery ?? "-", motivo_retenida: r.held_reason ?? "-", esperas: 0, sin_tarea: 0, _open: [] }));
  b.esperas++; if (!r.task_id) b.sin_tarea++; const s = sec(r.created_at, r.closed_at); if (s !== null) b._open.push(s);
  if (r.kind === "continuation") { const c = bump(C, `${w}\t${r.agent}\t${r.event}\t${r.reason_code}\t${r.delivery}\t${r.held_reason}`, () => ({ ventana: w, agente: r.agent ?? "", evento: r.event ?? "", razon: r.reason_code ?? "", entrega: r.delivery ?? "-", motivo_retenida: r.held_reason ?? "-", continuaciones: 0 })); c.continuaciones++; }
}
print("B · Esperas por tipo, estado, entrega y motivo de retención", ["ventana", "agente", "tipo", "estado", "entrega", "motivo_retenida", "esperas", "sin_tarea", "abierta_s_p50", "abierta_s_max"], [...B.values()].map((x) => ({ ...x, abierta_s_p50: pct(x._open, 0.5), abierta_s_max: pct(x._open, 1) })));
const B2 = new Map();
for (const r of waits.filter((r) => r.kind === "pr-checks" && r.task_id)) for (const w of winsOfIncl(r.created_at)) { const x = bump(B2, `${w}\t${r.task_id}`, () => ({ ventana: w, tarea: r.task_id, esperas_checks: 0, entregadas: 0, retenidas: 0 })); x.esperas_checks++; if (r.delivery === "delivered") x.entregadas++; if (r.delivery === "held") x.retenidas++; }
print("B2 · Tareas con 10 o más esperas de checks (rondas de CI)", ["ventana", "tarea", "esperas_checks", "entregadas", "retenidas"], [...B2.values()].filter((x) => x.esperas_checks >= 10));
print("C · Continuaciones por evento (E1–E4), razón y entrega", ["ventana", "agente", "evento", "razon", "entrega", "motivo_retenida", "continuaciones"], [...C.values()]);

// ── Parte P — presupuestos: eventos por raíz y consumo por raíz ──────────────────
const bev = q(`SELECT e.kind, e.created_at, e.actor = 'owner' AS by_owner, COALESCE(t.root_id, t.id) AS root, t.id AS task, t.parent_id IS NULL AS is_root,
    json_extract(e.data, '$.budgetLimit[0]') AS goal_from, json_extract(e.data, '$.budgetLimit[1]') AS goal_to,
    json_extract(e.data, '$.requestsLimit[0]') AS task_from, json_extract(e.data, '$.requestsLimit[1]') AS task_to,
    json_extract(e.data, '$.budget') AS scope, json_extract(e.data, '$.limit') AS lim
  FROM task_events e JOIN tasks t ON t.id = e.task_id AND t.owner_user_id = e.owner_user_id
  WHERE e.owner_user_id = ? AND t.project_id = ? AND e.kind IN ('budget', 'budget-exhausted')`, OWNER, PID);
const P = new Map();
for (const r of bev) for (const w of winsOfIncl(r.created_at)) {
  const scope = r.kind === "budget" ? (r.goal_to != null ? "objetivo" : "tarea") : r.scope === "goal" ? "objetivo" : "tarea";
  const x = bump(P, `${w}\t${r.root}\t${r.kind}\t${scope}`, () => ({ ventana: w, raiz: r.root, evento: r.kind === "budget" ? "ampliacion" : "agotado", alcance: scope, eventos: 0, de_la_persona: 0, tope_desde: "", tope_hasta: "", primero: r.created_at, ultimo: r.created_at }));
  x.eventos++; if (r.by_owner) x.de_la_persona++;
  const from = r.goal_from ?? r.task_from, to = r.goal_to ?? r.task_to ?? r.lim;
  if (r.created_at <= x.primero) { x.primero = r.created_at; if (from != null) x.tope_desde = from; }
  if (r.created_at >= x.ultimo) { x.ultimo = r.created_at; if (to != null) x.tope_hasta = to; }
  if (x.tope_desde === "" && from != null) x.tope_desde = from;
  if (x.tope_hasta === "" && to != null) x.tope_hasta = to;
}
print("P1 · Presupuestos: ampliaciones y agotamientos por raíz", ["ventana", "raiz", "evento", "alcance", "eventos", "de_la_persona", "tope_desde", "tope_hasta", "primero", "ultimo"], [...P.values()]);
const roots = q("SELECT id, budget_limit, budget_used FROM tasks WHERE owner_user_id = ? AND project_id = ? AND parent_id IS NULL AND budget_used > 0", OWNER, PID);
print("P2 · Raíces: tope y uso actuales del objetivo", ["raiz", "tope", "usados"], roots.map((r) => ({ raiz: r.id, tope: r.budget_limit ?? "(por defecto)", usados: r.budget_used })));
const P3 = new Map();
for (const m of msgs) for (const w of winsOfIncl(m.created_at)) {
  const u = usageOf(m.usage_json);
  const x = bump(P3, `${w}\t${m.troot ?? "sin-tarea"}\t${origin(m)}`, () => ({ ventana: w, raiz: m.troot ?? "sin-tarea", origen: origin(m), mensajes: 0, prompts: 0, ...Object.fromEntries(TOK.map((k) => [k, 0])) }));
  x.mensajes++; x.prompts += u.prompts; for (const k of TOK) x[k] += u.tok[k];
}
print("P3 · Consumo por raíz y origen (lo que cuesta cada tipo de actividad)", ["ventana", "raiz", "origen", "mensajes", "prompts", ...TOK], [...P3.values()]);
