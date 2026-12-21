# Etapa 7 · 7A·7 — E7-DATOS v2: el pedido de base de datos, revisado y validado en laboratorio, y un solo método de rondas

Tarea #857 (historia #802). Origen: el pedido #9336 de la persona, §2. Reemplaza las partes de base de datos (A, B, M y U)
del pedido E7-DATOS del issue #1246 (c.7854838752), que no se relevó. La parte R (recursos del host) la rehace `@developer`
en #860, y `@architect` la suma antes de publicar.

**Marcas.** Cada dato dice cómo se obtuvo:
- **medido:** leído de datos o código, con su fuente;
- **cotejado:** igual a una medición independiente;
- **estimado:** sale de una heurística, que se nombra;
- **sin medir:** se dice qué haría falta.

## 0. Qué se corrigió

| # | Defecto de la v1 | En la v2 |
| --- | --- | --- |
| 1 | Cada parte tenía sus ventanas: A y B 13:50 → 22:25; U 13:55 → 22:09 y 22:23 → 21:40; M «desde 11-18» | **Una sola tabla de ventanas**, definida una vez (§1.1): `5.5`, `6`, `piloto-activo`, `posterior` y `30d`. Cada fila dice a qué ventana pertenece por `created_at` |
| 2 | M filtraba solo por `to_id`. A resolvía el proyecto por **nombre** sin dueño. U usaba `project_id = :pid` y perdía los directos (`project_id` NULL) | El proyecto se resuelve **una vez por id**: los 8 primeros caracteres, `3f88207c`, tienen que dar exactamente un proyecto. De ahí salen su dueño y sus agentes. Toda consulta filtra por **dueño + proyecto** |
| 3 | M llamaba «turnos» a filas de `model_usage` | **Tres unidades en columnas separadas** (§1.3): mensajes (= turnos), prompts y filas de consumo |
| 4 | Algunas tablas daban un solo total de tokens | **Siempre cinco columnas:** entrada, salida, lectura de caché, escritura de caché y `reasoningOutputTokens`. Ningún total |
| 5 | Nada decía qué hacer con el dinero | La v2 no pide dinero. §5 explica cómo se calcula el **equivalente de API** fuera de la base, y por qué no es la cuota de la suscripción |
| 6 | `st agents` y `db:baseline --names` muestran otros proyectos | El script solo lista los agentes del proyecto resuelto, y la v2 **no corre `db:baseline`**: lo que daba sale del script, sin filas de otros proyectos (§1.4) |
| 8 | `origin()` mandaba a «persona» a todo remitente que no fuera el sistema ni un agente del proyecto: un directo de un agente de otro proyecto del mismo dueño contaba como intervención humana (revisión de `@architect`, PR #1260) | «persona» es solo `owner`, como `baseline.ts:119-124`. Cualquier otro remitente es `otro-origen`, sin nombre. Con su trampa en el laboratorio |
| 7 | Las partes M y U pedían `sqlite3`, que puede no estar en el host; A y B, Node | **Un solo script de Node 22, sin dependencias.** Rechaza una copia con `-wal` al lado y una base donde el id no da un único proyecto |

## 1. Convenciones (valen para todo el pedido)

### 1.1 Ventanas

| Ventana | Desde | Hasta | Por qué |
| --- | --- | --- | --- |
| `5.5` | 2026-12-10 13:50Z | 2026-12-14 22:25Z | Línea base de la Etapa 6 (`docs/design/etapa-6/inv-operacion-y-linea-base.md` §B) |
| `6` | 2026-12-14 22:25Z | 2026-12-18 21:40Z | Hasta que empieza la fase activa del piloto (#623) |
| `piloto-activo` | 2026-12-18 21:40Z | 2026-12-20 13:01Z | Fase activa del piloto, hasta su cierre |
| `posterior` | 2026-12-20 13:01Z | Último instante de la copia | Después del piloto |
| `30d` | Último instante de la copia − 30 días | Último instante de la copia | Lo que pedía M |

**Pertenencia.** Una fila pertenece a una ventana cuando su `created_at` cae en `[desde, hasta)`. Al último instante de la
copia se lo incluye en `posterior` y en `30d`. La pertenencia vale para mensajes, preguntas, esperas, eventos de tarea y
días.

**Fin de la copia.** Es el `created_at` o `finished_at` más reciente de los mensajes del proyecto, no el reloj. Si la copia
es anterior al 12-20 13:01Z, `posterior` sale vacía.

### 1.2 Aislamiento

1. **El proyecto.** `projects.project_id LIKE '3f88207c%'` tiene que dar **una** fila; si no, el script sale con código 2.
   De ahí salen `PID` y `OWNER`.
2. **Los agentes.** `acp_agents` con ese dueño y ese proyecto.
3. **Un mensaje es del proyecto si** cumple las tres cosas:
   - es de ese dueño;
   - va a uno de esos agentes;
   - su `project_id` es `PID` o NULL. Los directos tienen `project_id` NULL y se atribuyen por el agente que los recibe.
4. **Las demás tablas:**
   - esperas, tareas y eventos: dueño + `project_id`;
   - preguntas: dueño + agente del proyecto + el mensaje que las originó, si es de otro proyecto queda afuera.
5. **La salida** solo lleva números, códigos (estado, tipo, evento, motivo, modelo), ids de tareas de este proyecto y los
   nombres de sus cuatro agentes. Ninguna consulta selecciona `body`, `result_text`, `note`, `request`, `answer`, `title`,
   `ref`, `delivery_note` ni `outcome_json` entero: de `outcome_json` salen solo los códigos `event` y `reasonCode`, y de
   `note`, solo el booleano «decía *hit your limit*», calculado dentro de SQLite.

### 1.3 Unidades

| Unidad | Qué es | Dónde está |
| --- | --- | --- |
| **mensaje** (= turno) | Una fila de `agent_messages`: una ejecución del destinatario | La tabla |
| **prompt** | Una entrada de `usage_json`, una por `session/prompt`: la del mensaje y, si la hubo, la de `[st-check]` | `backend/src/acp/usage.ts:1-8` |
| **fila de consumo** | Un modelo dentro de `quota.model_usage` de un prompt | `usage.ts:66-76` |
| **llamada al modelo** dentro de un prompt | **No se guarda.** Solo está en los transcripts de Claude Code de cada agente (`~/.claude/projects/…/*.jsonl`): una línea `assistant` con `usage` por llamada, deduplicada por `message.id` (7A·1 §1.2) | Sin medir desde la base |

**Tokens.** Salen de `quota.model_usage`, la misma fuente que Métricas, con cinco columnas: `tok_in`, `tok_out`,
`tok_cache_read`, `tok_cache_write` y `tok_reasoning`. Sus límites medidos están en 7A·1 §1.2:
- la base suma un 3,2 % más que los transcripts;
- pierde el tramo posterior a una notificación en segundo plano;
- un turno interrumpido queda sin tokens.

`tok_reasoning` vino en 0 en todos los mensajes del laboratorio. **Sin verificar:** si alguna vez viene mayor que 0, falta
comprobar si ya está dentro de `tok_out` antes de sumarla.

### 1.4 Por qué la v2 no corre `db:baseline`

| `db:baseline` daba | En la v2 |
| --- | --- |
| Cola y ejecución por origen | Parte A (p50, p90 y máximo por agente y origen) |
| Uso de slots | Parte S, solo de este proyecto |
| Pedidos por tarea y objetivo | P1, P2 y P3, y la API del tablero (`requestsUsed`) |
| Resultados de una línea y acuses | Parte T. Los tramos de duración y salida reemplazan la heurística de texto: ya no hace falta leer `result_text` |
| Interrupciones, preguntas | U1, U2 |
| Huecos de tareas con enlace externo | No está. No lo usa ningún indicador de 7A (§4) |
| Consistencia de `requests_used` | No está. Se puede cotejar con P3 y la API |

Sin `--names`, `db:baseline` igual imprime las cifras de **todos** los proyectos con ids cortos, y el operador tendría que
filtrarlas a mano. El script no las produce.

## 2. Texto para publicar (partes de base de datos)

Va como **un solo comentario** en #1246. `@architect` le suma la parte R (#860) y lo publica; QA no lo publica.

````markdown
## OPS-REQUEST E7-DATOS v2 — partes de base de datos (reemplaza A, B, M y U de c.7854838752)

**Para:** el operador del host (Claude A); lo releva la persona. La parte R va en este mismo pedido.

**Reglas**
- **Solo lectura**, sobre una **copia cerrada**: la del backup nocturno más reciente, restaurada a un archivo sin `-wal`.
  Nunca sobre la base viva. El script rechaza una copia con `-wal` al lado (código 2).
- **Un solo script**, con Node 22 y sin dependencias. Se corre desde cualquier directorio:
  `node e7datos.mjs <copia.sqlite> 3f88207c > e7datos.tsv`. Tarda segundos: en el laboratorio, 0,15 s sobre 1 633
  mensajes.
- **Qué publicar:** la salida **entera**, tal cual. Solo trae números, códigos, ids de tareas y los cuatro agentes de este
  proyecto. Ninguna consulta lee texto de mensajes. Si sale cualquier otro nombre, **no publicar** y avisar.
- **Respuesta:** en este issue. Primera línea: `OPS-RESULT E7-DATOS PASS|FAIL|PARTIAL`. Después, la fecha de la copia y,
  por parte, PASS/FAIL. Si el script sale con código 2, pegar su mensaje de error: no trae datos.

**Ventanas.** La pertenencia es por `created_at`, en `[desde, hasta)`. `posterior` y `30d` terminan en el último
instante de la copia.

| ventana | desde | hasta |
| --- | --- | --- |
| 5.5 | 2026-12-10T13:50Z | 2026-12-14T22:25Z |
| 6 | 2026-12-14T22:25Z | 2026-12-18T21:40Z |
| piloto-activo | 2026-12-18T21:40Z | 2026-12-20T13:01Z |
| posterior | 2026-12-20T13:01Z | fin de la copia |
| 30d | fin de la copia − 30 días | fin de la copia |

**Partes de la salida** (cada una empieza con `## <letra>`):

| Parte | Qué da |
| --- | --- |
| 0 | Control: esquema, proyecto, agentes, fin de la copia, mensajes del proyecto y la tabla de ventanas |
| A | Por ventana, agente y origen (persona = `owner`, agente-pedido, agente-aviso, respuesta, sistema, otro-origen): mensajes, entregas de espera, estados, interrupciones (sin revisar y por límite de uso), reencolados, reintentos, con y sin tarea, con usage, prompts, filas de consumo, 5 columnas de tokens, horas de ejecución, cola y duración (p50, p90 y máximo, en s) |
| D | Tokens por agente y día UTC |
| T | Mensajes `done` por tramos de duración (`<30s` … `>=30m`) × salida (`<200` … `>=20k` tokens) |
| S | Ocupación por agente: horas de unión, suma, 2 o más a la vez, pico; re-trabajo (misma tarea solapada más de 5 min) |
| M | Por agente y modelo: mensajes, prompts, filas de consumo, 5 columnas de tokens |
| U1 / U2 / U3 / U4 | Preguntas y segundos hasta la respuesta · interrupciones revisadas y segundos · retenidas por motivo y segundos hasta darlas por vistas · mensajes de la persona por día |
| B / B2 | Esperas por tipo, estado, entrega y motivo de retención · tareas con 10 o más esperas de checks |
| C | Continuaciones por evento (E1–E4), razón y entrega |
| P1 / P2 / P3 | Ampliaciones y agotamientos de presupuesto por raíz · tope y uso actuales de cada raíz · consumo por raíz y origen |

**Script** (sha256 `e5766148d4d6c40237c2e172c7b6beefc54eb63814fb9b2de7ba391809bfc3ab`):

```js
// e7datos.mjs — OPS-REQUEST E7-DATOS v2, partes de base de datos (A, T, S, M, U, B, C, P).
// uso: node e7datos.mjs <copia.sqlite> [idCorto=3f88207c]
// Solo lectura, sobre una COPIA CERRADA (se rechaza si hay un -wal al lado). Solo números, códigos y los
// nombres de los agentes de ESTE proyecto: ninguna consulta selecciona body, result_text, note, request,
// answer, title, ref, delivery_note ni outcome_json entero (de outcome_json solo los códigos event/reasonCode).
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const [file, short = "3f88207c"] = process.argv.slice(2);
if (!file) { console.error("uso: node e7datos.mjs <copia.sqlite> [idCorto]"); process.exit(2); }
if (fs.existsSync(`${file}-wal`)) { console.error("hay un -wal al lado: no es una copia cerrada"); process.exit(2); }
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
const WINDOWS = [
  ["5.5", "2026-12-10T13:50:00.000Z", "2026-12-14T22:25:00.000Z"],
  ["6", "2026-12-14T22:25:00.000Z", "2026-12-18T21:40:00.000Z"],
  ["piloto-activo", "2026-12-18T21:40:00.000Z", "2026-12-20T13:01:00.000Z"],
  ["posterior", "2026-12-20T13:01:00.000Z", copyNow],
  ["30d", iso(Date.parse(copyNow) - 30 * 86_400_000), copyNow],
];
const winsOf = (ts) => (ts ? WINDOWS.filter(([, a, b]) => ts >= a && ts < b).map(([w]) => w) : []);
// «posterior» y «30d» terminan en el último instante de la copia: ese instante entra (hasta inclusive).
const winsOfIncl = (ts) => { const w = winsOf(ts); if (ts === copyNow) for (const n of ["posterior", "30d"]) if (!w.includes(n)) w.push(n); return w; };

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
    (m.state = 'uncertain' AND m.note LIKE '%hit your limit%') AS limit_hit,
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
```

— `@qa` (Shared Terminal)
````

## 3. Validación en laboratorio

### 3.1 Cómo se armó

**Base.** Una v57 nueva, con el esquema de `main` en `d0692490`: `npm run db:init` + `npm run db:migrate` del backend
compilado. Después, `PRAGMA wal_checkpoint` y una copia cerrada.

**Siembra (`seed.mjs`).** Los triggers se quitaron **solo en esa copia**, para cargar el historial tal cual:

| Qué | Contenido |
| --- | --- |
| Mensajes | 1 631 reales: la unión de los exportes de los cuatro agentes (shared:520–522, 1018–1020) y un exporte de QA nuevo, del 12-09 al 12-21. Con `body` y `result_text` vacíos |
| Tablero | 357 tareas con sus eventos y 420 esperas, de la API (`GET /api/acp/tasks/<id>`, #150–#900) |
| Preguntas | 5 sintéticas. Un agente no puede leerlas por la API |

**Trampas** (tienen que quedar afuera):

| Trampa | Para qué |
| --- | --- |
| Un proyecto del mismo dueño (`aaaaaaaa`) | Aislar por proyecto |
| Un proyecto de **otro dueño con el mismo nombre** «Shared-Terminal» y agentes `qa` y `developer` (`bbbbbbbb`) | Aislar por dueño, y que un nombre repetido no confunda |
| 24 mensajes en esos proyectos, con `project_id` NULL y de 999 000 tokens cada uno | Que un directo de otro proyecto no se atribuya |
| Una raíz con eventos de presupuesto en cada proyecto trampa | Aislar P1 y P2 |
| Una continuación retenida del otro dueño | Aislar B y C |
| 2 directos de `designerx` (agente del otro proyecto del mismo dueño) a `qa`, con `project_id` NULL y con el del proyecto | Que entren como `otro-origen`, sin nombre, y no como «persona» ni en U4 |
| 2 preguntas trampa | Aislar U1 |

### 3.2 Resultados

| Prueba | Resultado |
| --- | --- |
| Corre sobre la v57 actual | **PASS:** código 0, 0,15 s, 1 026 líneas, 55 KB |
| Trampas | **PASS:** 0 apariciones de `999000`, `designerx`, `aaaaaaaa`, `bbbbbbbb`, 990001 ni 990002 en la salida |
| Directo de otro proyecto | **PASS:** los 2 salen en A como `6 · qa · otro-origen`, sin el nombre del remitente, y no cuentan en U4. En los datos reales, `otro-origen` = 0 |
| Aislamiento al revés | **PASS:** con `aaaaaaaa` salen solo sus 8 mensajes; con `bbbbbbbb`, solo los 12 del otro dueño, su pregunta y su continuación |
| Id que no existe | **PASS:** `proyecto cccccccc: 0 coincidencias`, código 2 |
| Copia con `-wal` | **PASS:** `hay un -wal al lado: no es una copia cerrada`, código 2 |

**Cotejo contra mediciones independientes.** Las de 7A·2 salieron de `coord.cjs` y `coord2.cjs` sobre los exportes, sin
la base.

| Cifra | 7A·2 (exportes) | v2 (laboratorio) | Marca |
| --- | --- | --- | --- |
| Mensajes 5.5 / 6 | 936 / 477 | 936 / 479 (477 reales + las 2 trampas de otro origen) | cotejado |
| Pedidos entre agentes (cancelados) 5.5 / 6 | 143 (7) / 75 (0) | 143 (7) / 75 (0) | cotejado |
| Avisos (cancelados) 5.5 / 6 | 385 (16) / 112 (0) | 385 (16) / 112 (0) | cotejado |
| Respuestas 5.5 / 6 | 151 / 76 | 151 / 76 | cotejado |
| Mensajes de la persona 5.5 / 6 | 86 / 62 | 86 / 62 | cotejado |
| `uncertain` 5.5 / 6 | 18 / 12 | 18 / 12 | cotejado |
| Tokens 5.5 / 6 (salida) | 2 176 M (4,46 M) / 1 431 M (3,23 M) | 2 176 M (4,46 M) / 1 431 M (3,23 M) | cotejado |
| @developer 5.5: unión / suma / 2 o más / pico | 12,5 / 22,9 / 5,7 h / 4 | 12,53 / 22,74 / 5,58 h / 4 | cotejado. S deja afuera los interrumpidos, como Métricas: la diferencia es eso |
| Re-trabajo solapado de más de 5 min | 1 (#373, 15,9 min) | 1, @developer en 5.5 | cotejado |
| #526 / #527: esperas de checks | 32 / 23 | 32 / 23 (entregadas 27 / 12, retenidas 5 / 11) | cotejado |
| Retenidas por `goal-budget` en 6 | 15 | 15 | cotejado |
| Continuaciones en observación | 20 (E1 1, E2 14, E3 4, E4 1) | 20, iguales por evento | cotejado |
| #489: agotado y ampliaciones | 12-15 04:00; 150 → 450 en 3 | ídem | cotejado |
| Día más caro de @developer | 704 M el 12-15 (por día de `finished_at`) | 676 M el 12-15 (por día de `created_at`) | cotejado con la diferencia explicada: la v2 usa `created_at` en todas las partes |

**Lo que el laboratorio no prueba:**
- **U1:** las preguntas son sintéticas. Se prueba el aislamiento y el cálculo, no números reales.
- **El tamaño:** sobre la copia real de producción, la ve operación. Con 1 633 mensajes tarda 0,15 s.

La salida completa del laboratorio está en un comentario del PR (la de esta versión, en el último).

## 4. Indicador prometido → de dónde sale

Indicadores de `inv-metricas-y-evaluacion.md` (7A·1 §2.2) y de `inv-coordinacion-slots-presupuestos.md` (7A·2 §1).
«API» es `GET /api/acp/tasks/<id>`, que un agente puede leer. «GitHub» es `rondas.mjs` (§5).

| Indicador | Fuente | ¿Sale? |
| --- | --- | --- |
| Bugs atribuidos a una tarea | API | Sí. Engaña igual (7A·1 P5) |
| Rondas de corrección y PR corregidos | GitHub (§5) | Sí, con precisión medida |
| Reaperturas y resoluciones | API | Sí |
| Cola y ejecución por agente | A | Sí |
| Espera dentro del turno | Transcripts de cada agente (`toolwait.cjs`, shared:1015) | **No desde la base** |
| Ciclo de una tarea (creada → review → done) | API | Sí, con el límite de 7A·1 §2.1 |
| Pedidos por tarea | API (`requestsUsed`), P3 por raíz | Sí |
| Mensajes de la persona por agente y día | A (origen `persona`), U4 | Sí |
| … dentro de una tarea | — | **No:** sus mensajes tienen `task_id` NULL (7A·1 P4) |
| Preguntas y tiempo de respuesta | U1 | Sí |
| Interrupciones revisadas y tiempo | U2 | Sí |
| Aprobaciones de alcance | API (eventos `scope-approved`) | Sí |
| Aprobaciones de deploy y relevos a operación | Texto del chat y de GitHub | **No** como dato estructurado |
| Tokens por agente, modelo y ventana | A, M | Sí, en tres unidades y cinco columnas |
| Tokens por día (día más caro) | D | Sí |
| Tokens por raíz y tipo de actividad | P3 | Sí. Por tarea, la API (`tree`) |
| Tráfico entre agentes: pedidos, avisos, respuestas, cancelados, sin tarea | A | Sí |
| Acuses frente a trabajo | T: tramos de duración × salida | **Estimado:** un turno corto y de poca salida no prueba que sea un acuse. Reemplaza la heurística de texto de `db:baseline` |
| Idas y vueltas por tarea (cambios de emisor) | Exportes (`coord.cjs`, shared:1027) | **No en la v2:** necesita la secuencia de mensajes por tarea. Se puede agregar si #858 lo pide |
| Review sin atender | API + exportes | **No en la v2:** necesita el primer turno del revisor por tarea |
| Bloqueos por motivo | API | Sí. El motivo es texto (estimado) |
| Huecos por agente | Exportes (`gaps.cjs`) | **No en la v2:** S da horas, no huecos |
| Ocupación de slots y re-trabajo solapado | S | Sí |
| Motivos de espera en la cola | — | **No se guardan** (`acp/waitReason.ts:1-5`) |
| Esperas, entregas, retenidas, rondas de CI | B, B2, U3 | Sí |
| Continuaciones por evento | C | Sí |
| Presupuesto: ampliaciones, agotamientos, uso actual | P1, P2 | Sí |
| Equivalente en dinero | Fuera de la base (§6) | Se calcula de A o M; no es la cuota |

## 5. Rondas de corrección: un solo método

### 5.1 Definición (`rondas.mjs`)

| Término | Definición |
| --- | --- |
| **Revisión** | Un comentario o review del PR firmado «— \`@x\`», con `x` un agente distinto del autor. El autor sale de la firma de la descripción, o del nombre de los commits si es uno solo. El bot (login `claude`, firma `@reviewer`) se cuenta aparte y nunca abre una ronda |
| **Hallazgo** | `[BLOCKER]` o `[SHOULD-FIX]` (la plantilla de CLAUDE.md), o el veredicto `**BLOCKER**` o `**SHOULD-FIX**`. En las revisiones de diseño, que no usan la plantilla, sus marcas fijas: «⚠️ Cambios pedidos», «⏳ Falta» y «**Antes de mergear**». `[NIT]` se cuenta aparte |
| **Ronda** | Una revisión con al menos un hallazgo, seguida antes del **veredicto siguiente del mismo revisor** (o del merge) de una de dos cosas: un commit con **fecha de autoría** posterior, o un veredicto siguiente que es una review de GitHub **sobre otro SHA** |
| **No cuenta** | Un rebase (conserva la fecha de autoría). Un commit «Merge branch …». Un arreglo de CI sin hallazgo previo. La misma revisión publicada en varios PR de una pila: cuenta una vez, en el PR más bajo |
| **Se informa aparte** | Un hallazgo sin commit: se aceptó como límite, se retiró o se repitió. Los NIT |
| **Fuera, y se declara** | Las revisiones hechas por mensaje, que no quedan en GitHub |
| **Se suman del tablero** | Los bugs hijos de la tarea del PR (enlace `pr` en la API) |

**Por qué el segundo criterio (otro SHA).** En #1202 y #1208 el arreglo se pusheó y después la rama se reescribió: el
commit ya no figura en el PR. Lo que queda es que las reviews de GitHub guardan el SHA revisado (`131ef882` → `8833e592`,
`a46129a8` → `fd7aec49`).

**Diferencias con lo anterior:**
- **`prs.cjs` de 7A·2** contaba cualquier commit posterior a cualquier hallazgo, por fecha de commit. Contaba rebases y no
  veía las revisiones de diseño.
- **Nota 7A·6 (a):** se confirma que `CHANGES_REQUESTED` no sirve. Las 63 reviews de GitHub de los 139 PR del período
  son `COMMENTED`: todos firman con la cuenta del dueño, y nadie puede pedir cambios sobre su propio PR.

### 5.2 Precisión, medida a mano

**Muestra:** 19 PR del 12-14 al 12-18. No es al azar. Tiene tres grupos:
- los 10 donde la primera versión del método detectaba una ronda;
- los 3 donde detectaba un hallazgo sin commit;
- 6 de los 11 candidatos a escape (varias revisiones y commits, sin ninguna ronda detectada).

Es la muestra más difícil, no la típica.

**Juicio.** Para cada PR leí la línea de tiempo (revisión, marcas, commits con fecha de autoría y SHA) y el texto de cada
revisión.

| PR | Detectadas / verdaderas | Nota |
| --- | --- | --- |
| #1182, #1192, #1198, #1199, #1206, #1207, #1209, #1236, #1243, #1249 | 1 / 1 cada uno | Hallazgo → commit de arreglo |
| #1202, #1208 | 1 / 1 | Detectadas por el criterio del SHA |
| #1211, #1220 | 1 / 1 | Revisión de diseño, «Antes de mergear» / «Cambios pedidos» |
| #1213, #1221 | 2 / 2 | Dos rondas de diseño cada uno |
| #1216 | 1 / 2 | **Escape:** «**#529: un cambio más.**» no usa ninguna marca |
| #1224 | 0 / 1 | **Escape:** «Para `@architect` (contrato): falta `{until}`» lleva a una decisión y a un arreglo, sin marca |
| #1230 | 0 / 0 | Bien: el SHOULD-FIX de QA se retiró (no era un defecto), y el NIT de `@architect` se cuenta aparte |

| Resultado | Valor |
| --- | --- |
| Rondas detectadas que lo eran | **19 de 19**: precisión 1,00 |
| Rondas verdaderas detectadas | **19 de 21**: cobertura 0,90 |
| Por qué se escapan las 2 | Las dos son revisiones sin marca. La salida más simple es una convención, sin código: toda revisión, también la de diseño, usa la plantilla `[SEVERIDAD]` de CLAUDE.md |

**Límites:**
- La muestra es chica, sesgada a los casos difíciles, y tiene **un solo juez** (QA).
- Antes del 12-11 no hay firmas, y en la Etapa 5.5 las revisiones iban por mensaje: el método da 0 rondas ahí, y **no es
  comparable**.

### 5.3 Resultado, por ventana de creación del PR (GitHub, 139 PR del 12-11 al 12-21)

| Ventana | Autor | PR (mergeados) | Rondas | PR con ronda | BLOCKER · SHOULD-FIX · diseño · NIT | Hallazgo sin commit | Rondas del bot |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 5.5 (desde 12-11) | @developer | 13 (12) | 0 | 0 | 0 · 0 · 0 · 1 | 0 | 1 |
| 5.5 (desde 12-11) | QA | 20 (20) | 0 | 0 | 0 | 0 | 0 |
| 5.5 (desde 12-11) | Sin firma | 32 (31) | 0 | 0 | 0 | 0 | 1 |
| 6 | @developer | 48 (48) | **17** | 15 | 1 · 18 · 7 · 17 | 1 | 1 |
| 6 | QA | 12 (12) | 1 | 1 | 0 · 1 · 0 · 1 | 0 | 0 |
| 6 | @designer | 3 (3) | 0 | 0 | 0 | 0 | 0 |
| piloto-activo | QA | 2 (2) | 1 | 1 | 0 · 2 · 0 · 0 | 1 | 0 |
| piloto-activo | @developer / @designer | 2 / 1 | 0 | 0 | NIT 1 | 0 | 0 |
| posterior | @developer / QA | 4 / 1 | 0 | 0 | NIT 3 | 0 | 0 |

- **Bugs hijos** de las 82 tareas enlazadas a un PR: 18, contando cada tarea una sola vez.
- **Contra 7A·2:** allí `prs.cjs` daba 12 rondas humanas para @developer en la Etapa 6. Con este método son 17. Se suman
  las revisiones de diseño y los arreglos reescritos, y se quitan los commits sin hallazgo previo.

## 6. Dinero: equivalente de API, no la cuota

**Qué guarda la base y qué no.** No guarda costo ni límites de la suscripción, a propósito: `usage.ts:9-12` descarta
`usage_update.cost` y `_claude/rateLimit`. Los agentes corren con la cuenta de suscripción, no con una clave de API.

**El equivalente de API.** Es lo que costarían esos tokens a precio de lista. Se calcula fuera de la base, con la parte M,
por modelo:

    equivalente = (tok_in × entrada + tok_out × salida + tok_cache_read × lectura + tok_cache_write × escritura) / 1 000 000

**Precios.** Son los de la skill `claude-api` (tabla al 2026-11-03, por millón de tokens). Antes de usarlos, se confirman
en la página oficial de precios.

| Modelo | Entrada | Salida | Lectura de caché | Escritura de caché (5 min · 1 h) |
| --- | --- | --- | --- | --- |
| `claude-fable-5-2` | $8 | $40 | $0,20 | $10 · $16 |
| `claude-opus-5-5` | $4 | $20 | $0,20 | $5 · $8 |
| `claude-sonnet-5-5` | $2 | $10 | $0,10 | $2,50 · $4 |
| `claude-haiku-5-5` | $0,10 | $0,50 | $0,01 | $0,125 · $0,20 |

**Reglas de la escritura de caché:** 1,25× la entrada si dura 5 min y 2× si dura 1 h. Haiku 5.5 cobra $0,50 / $2,50
por encima de 100 K tokens de prompt.

**Tres límites, que se declaran con el número:**
- `model_usage` no separa la escritura de 5 min de la de 1 h, así que el equivalente es un **rango**.
- Tampoco dice qué prompts de haiku pasaron los 100 K: otro rango, chico.
- El tramo que la base pierde (7A·1 §1.2) no entra.

**El equivalente no es la cuota.** El recurso que de verdad se agota es la cuota de la suscripción, y hoy no se mide (los
cortes del 12-11 y del 12-16 se vieron solo en la `note` de los `uncertain`).

**Pregunta abierta: cómo observarla sin construir nada.** Lo que habría que confirmar:
1. Qué muestra la cuenta en claude.ai (Ajustes › Uso) o `/usage` en un CLI interactivo: si da un porcentaje de la ventana
   actual y de la semanal.
2. Si la persona puede anotar ese porcentaje al principio y al final de una ventana medida, junto con los tokens de la
   parte D del mismo intervalo.

Con dos o tres lecturas así se obtendría una relación gruesa tokens ↔ % de la cuota, sin tocar el producto. Guardar
`_claude/rateLimit`, que el adaptador ya manda, sería un cambio de producto y no se propone acá. **Sin verificar:** qué
campos trae ese evento y qué muestra exactamente cada pantalla.

## 7. Sin medir

| Qué | Por qué | Qué haría falta |
| --- | --- | --- |
| Los números reales de la v2 | Solo los saca operación sobre la copia | La respuesta a E7-DATOS v2 |
| Llamadas al modelo dentro de un prompt | No se guardan (§1.3) | Transcripts de cada agente |
| Espera dentro del turno | Ídem | `toolwait.cjs` por agente |
| Si `tok_reasoning` ya está dentro de `tok_out` | Vino en 0 en todos los mensajes | Un turno con razonamiento reportado |
| Rondas por mensaje (fuera de GitHub) | No hay un dato estructurado | Que la revisión quede en el PR (la convención de §5.2) |
| Cuota de la suscripción | No se guarda | §6, pregunta abierta |

**Archivos.**
- Scripts, sin datos: `seed.mjs`, `e7datos.mjs`, `rondas.mjs` y `tl.mjs` (línea de tiempo de un PR), en la biblioteca del
  proyecto (shared:1158).
- Los exportes tienen texto de mensajes: no se publican fuera de la biblioteca.

— `@qa` (Shared Terminal)
