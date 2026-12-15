# Etapa 6 · I2 — Sesiones, slots y trabajos

Investigación de la tarea #499 (historia #490, épica #489, coordinación en #1180). Cubre los
hallazgos 4, 5 y 6 del informe de cierre de la Etapa 5.5 (#1067, §6) y las señales reales del
runtime que necesita 6D. Lo que toca a scheduling, continuación, recuperación y topes está en
I1 (#498): acá solo se referencia.

**Fuentes de evidencia** (todas de este repo y del contenedor de `@developer`, 2026-12-14):

- código en `bf71a34b` (`main`);
- el adaptador realmente instalado: `/opt/st-acp/claude-acp-0.108.0` →
  `@agentclientprotocol/claude-agent-acp` **0.108.0**, `@anthropic-ai/claude-agent-sdk` **0.3.326**,
  Claude Code **2.1.326**, `@agentclientprotocol/sdk` **2.7.0** (leído de cada `package.json` y de
  `claude --version`);
- los logs reales de los cuatro runners de `@developer` (`/tmp/st-acp-runner*.log`, desde el
  2026-11-19) y los 1585 logs de eventos ACP por mensaje (`<workspace>/.st/acp/log/m-*.ndjson`);
- los mensajes de `@developer` leídos con su credencial (`GET /api/acp/messages`, 3018 mensajes,
  2026-11-19 → 2026-12-14); la búsqueda FTS es solo del owner y no se usó;
- tres sondas descartables contra el adaptador real (fuera del repo, en `/tmp`, modelo
  `claude-haiku-5-5`, ya borradas): hooks, reanudación, compactación y `session/close`.

No se usó el laboratorio Docker (`lab-st.sh`): este contenedor no tiene `docker`. Lo de slots se
midió sobre los runners reales; lo del adaptador, con sondas directas por stdio.

Convención: **[V]** verificado (con la evidencia al lado), **[E]** estimado o inferido.

---

## 1. Hallazgo 4 — Sesiones del mismo agente sin estado compartido

### 1.1 Qué sabe hoy una sesión

Una sesión es una clave: `w:<trabajo>` o `c:<conversación>` (`keyOf`, `acp-runtime/runner.mjs:65`).
Cada clave tiene su sesión ACP, su transcript y su cwd. Los slots son intercambiables; el backend
decide qué clave corre dónde (ACP_AGENTS §3b).

**Lo que trae el prompt sin pedirlo** — el encabezado `marker()` (`runner.mjs:283-313`) [V]:

| Trae | No trae |
|---|---|
| id del mensaje, remitente, conversación y participantes | **la tarea del mensaje** (`agent_messages.task_id` existe, pero el encabezado no la nombra) |
| trabajo, rama, directorio y puertos | qué otras ejecuciones propias corren ahora, en qué clave y en qué tarea |
| el aviso `sharedCheckout` (otra conversación propia usa el checkout principal) | PRs enlazados a la tarea, esperas, preguntas abiertas |
| el trabajo desde el que escribió el remitente, si es respuesta o aviso, y los adjuntos | nada de lo que decidió o descartó otra sesión |

El aviso `sharedCheckout` (`routes/acp.ts:262`, `othersInCheckout`) es el único dato sobre otra
sesión propia, y solo cubre el checkout principal.

**Lo que puede consultar con `st`** [V, ejecutado en esta sesión]:

| Comando | Qué ve de otras sesiones |
|---|---|
| `st task show <id>` | `en curso: @developer (#7522)`, `en cola`, `interrumpido`, trabajos enlazados (los `activity` derivados, ACP_AGENTS §4c). Hay que saber qué tarea mirar. |
| `st task list` / `tree` | Estado, responsable y progreso. No dice quién corre qué. |
| `st work list` | Trabajos y su estado. Sin tarea y sin mensaje en curso. |
| `st list` | Los últimos 100 mensajes propios. Sin clave ni tarea. |
| `st wait list` | Esperas propias, con tarea y trabajo. |
| `st agents` | Solo nombres y skills (`bin/st:227-233`). |

`GET /api/acp/agents` ya devuelve, para el agente y su proyecto, `runningIn`, `queue` con el motivo
de cada espera (`waitReason.ts`), `waitingFor`, `questions` y `heldBy` (ACP_AGENTS «Agents' state»).
Con mi credencial, en este turno, devolvió que `@developer` corre #7521 en `e6-inv-cont` y #7522 en
`e6-inv-slots`, y tiene #7530 en cola detrás de #7521 [V]. Ningún comando de `st` lo muestra, y
`MessageRef` (`agents.ts:306-311`) no lleva ni tarea ni hora de inicio.

**Lo que ninguna vía da** [V]: la rama o el PR sobre el que trabaja cada ejecución en curso (solo
indirecto: trabajo → `work/<id>`), los archivos que toca, y lo que la otra sesión decidió.

### 1.2 Cómo se relacionan tarea, trabajo, mensaje y PR en los datos

| Relación | Dónde | Cómo se llena |
|---|---|---|
| mensaje → tarea | `agent_messages.task_id` | `st send --task`, o heredada de la tarea del mensaje que el agente está corriendo (ACP_AGENTS §4c «Messages and budgets»). Las respuestas, los avisos de inconcluso y los informes de recuperación la copian. |
| mensaje → trabajo | `agent_messages.context` (y `from_context` para la vuelta) | `st send --work` |
| tarea → trabajo | `task_links(kind='work')` | **solo a mano** (`st task link <t> work <w>`). Nada lo crea al mandar `--work W --task T` [V: el único `INSERT INTO task_links` de producción es `tasks.ts:1288`, la ruta de link]. |
| tarea → PR | `task_links(kind='pr')` | a mano, o `st task link … pr <n> --wait` |
| trabajo → tarea | — | `agent_works` no tiene columna de tarea |
| espera → tarea, trabajo | `external_waits` | `st wait …` en una sesión (`st wait list` muestra los dos) |

Las respuestas vuelven a la sesión que mandó el pedido (`from_context` + conversación,
ACP_AGENTS §3b). **Una decisión que llega como respuesta a la sesión A nunca llega a la sesión B que
implementa la misma tarea.** Ese es el mecanismo del caso #373.

### 1.3 Qué impide hoy que dos trabajos tomen la misma tarea

**Nada** [V]. El INSERT de `send()` (`agents.ts:1169-1188`) valida presupuestos, tema vivo y rondas;
no mira si la tarea ya corre en otra clave. El claim excluye por **clave**, no por tarea (ACP_AGENTS
§3b «Exclusion»). La hipótesis de `@architect` es correcta: el responsable es el agente, no la
ejecución. `previousRunActive` solo cubre las reasignaciones.

### 1.4 Evidencia

**Caso completo: tarea #373, 2026-12-10** [V, por los mensajes y los PRs]:

| Hora (UTC) | Qué |
|---|---|
| 17:04:58 | #6524 (`@architect` → `@developer`, trabajo `e55-claim`, tarea #373): diseño **(a)**, «`st work close` rechaza». `e55-claim` era el trabajo de la tarea #344. Corre de 17:05:14 a 17:21:09. |
| 17:05:06 | #6525: la sesión de la conversación le pregunta a `@architect` por el diseño. |
| 17:06:12 | #6527: `@architect` decide **(b)**. La respuesta vuelve a la sesión de la conversación, no a `e55-claim`. |
| 17:06:37 | #6531 (`@qa` → `@developer`, trabajo `e55-held`, tarea #373): «ver #6521 y #6527». Corre de 17:10:44 a 17:23:50. |
| 17:19:18 | PR #1094 (`fix/e55-work-close-busy-373`): diseño (a), desde `e55-claim`. |
| 17:20:19 | PR #1095 (`fix/e55-runner-install-374`): la sesión de `e55-claim` también arregla #374, que ya corría en `e55-rmtime` (#6532, desde 17:17:26). |
| 17:22–17:23 | PRs #1096 (#374) y #1097 (#373, diseño (b)), desde `e55-rmtime` y `e55-held`. |
| 19:40 | #6640: `@architect` pide cerrar #1094 y #1095 por duplicados. |
| 17:57–18:49 | Ruido posterior: #6576 y #6577 vuelven a mandar #374 y #373 a trabajos ya terminados; #6579 pide ignorarlos; #6602: un commit hecho en `work/e55-rmtime` después del merge no entró en la integración. |

Durante 10 minutos, dos trabajos implementaron la misma tarea con diseños opuestos. Ninguno de los
dos tenía cómo saberlo.

**Caso de cuentas distintas del mismo estado: #7357, 2026-12-14** [V]: una sesión informó «quedan
8 cleanup-pending». `@architect` comprobó que eran 3 (#7364): otra sesión de `@developer` había
limpiado seis entre medio. La sesión contó a partir de su propio contexto, no del estado real.

**Medición de solapamientos** [V, sobre los mensajes de `@developer`, 2026-11-27 → 2026-12-14]:
hubo 1169 mensajes a `@developer` con tarea. De esos, 26 pares de pedidos de agentes (sin
respuestas ni entregas de esperas) de la **misma tarea** corrieron **a la vez en claves distintas**,
repartidos en 14 tareas:

- **15 pares conversación + trabajo:** una consulta o revisión en el tema mientras el trabajo
  implementa. Es el uso previsto: el checkout principal es para investigar, coordinar y leer.
- **11 pares trabajo + trabajo, en 6 tareas:**
  - #373 es duplicación accidental (arriba).
  - #150, #148 y #144 son paralelo **intencional**: backend y frontend de un release en trabajos
    distintos, bajo una misma tarea hoja (ninguna de las seis tiene hijos).
  - #108 y #185 son correcciones de PRs distintos de la misma tarea.

Los ≈ 8 casos de 5.5 los cataloga `@qa` (#500). Esta medición da el **mecanismo** y el costo de
cualquier regla: la regla que corte #373 también corta #150 si no hay forma de declararlo.

### 1.5 Causa raíz y tipo

- **Coordinación:** no hay exclusión entre tarea y ejecución. El dato existe (`task_id` en cada
  mensaje, con índice parcial de activos `idx_agent_messages_task_active`), pero nadie lo consulta
  al escribir.
- **Contexto:** cada sesión ve su transcript y nada más. El estado vivo de las demás existe en el
  backend, pero no llega al prompt ni a `st`.
- **No es memoria:** la memoria nativa sí es común a todas las sesiones del agente (§4.4) y no
  evitó #373. Tampoco podría: no es atómica ni es fuente de autorización.

### 1.6 Garantía determinista mínima: una tarea, un trabajo a la vez por agente

**Regla:** un **pedido** de agente con tarea `T` y trabajo `W` para el agente `A` se rechaza con
**409 `task-running-elsewhere`** si `A` tiene otro mensaje de `T` en `pending` o `running` en un
**trabajo distinto** de `W`. El rechazo nombra el mensaje, el trabajo y desde cuándo. Se puede
saltear con una declaración explícita (`st send --parallel`, que queda en la fila).

Fuera de la regla:

| Caso | Por qué |
|---|---|
| mensajes de la persona | decide ella |
| respuestas y avisos de inconcluso (`trigger`) | vuelven a la sesión que preguntó |
| entregas de esperas (`system` con `wait_id`) e informes de recuperación | van a la clave declarada o interrumpida |
| conversaciones (`c:`) | los 15 pares medidos son consultas legítimas. El protocolo ya excluye las escrituras del checkout principal. |
| otro agente con la misma tarea (el revisor) | la regla es por destinatario: el revisor no es una segunda ejecución |
| tareas hijas distintas de una historia | `task_id` distinto: el paralelo intencional se expresa así |

**Dónde va:** una condición más en el `WHERE` del INSERT de `send()` (`agents.ts:1171`), igual que
los presupuestos. Las sends concurrentes no pueden pasar las dos:

```sql
AND (?parallel = 1 OR ?13 IS NULL OR ?8 IS NULL OR ?2 IN ('owner','system') OR NOT EXISTS (
  SELECT 1 FROM agent_messages o
   WHERE o.owner_user_id = ?1 AND o.task_id = ?13 AND o.state IN ('pending','running')
     AND o.to_id = ?3 AND o.context IS NOT NULL AND o.context <> ?8))
```

La subconsulta va por `idx_agent_messages_task_active (owner_user_id, task_id)`, ya parcial a
`pending`/`running`, así que cumple la regla de lecturas por índice. El diagnóstico del 409 es una
lectura después del rechazo, como `budgetRefusal`.

**Qué rompe:**

- el paralelo intencional bajo una sola tarea hoja (#150, #148, #144): necesita `--parallel` o
  tareas hijas. La skill `coordinar` ya recomienda hijas; hay que nombrar el 409 ahí;
- un pedido de corrección a un trabajo mientras otro trabajo de la misma tarea sigue en cola: el
  remitente lo redirige o espera;
- nada del claim, de los slots ni de las esperas.

**Criterios de aceptación:**

1. Repetir #6524 + #6531 (mismo agente, misma tarea, dos trabajos) da 201 y luego 409, con el id y
   el trabajo del que corre.
2. Dos sends concurrentes de la misma tarea a trabajos distintos: exactamente uno se escribe.
3. Con `--parallel`, se aceptan los dos.
4. Conversación + trabajo, el revisor, las respuestas y las entregas de esperas se aceptan.
5. `EXPLAIN QUERY PLAN` de la subconsulta usa `idx_agent_messages_task_active` (en
   `acp.sqlite.test.ts`).

**Alternativas descartadas:**

- *Por enlace* («una tarea hoja tiene a lo sumo un trabajo activo en `task_links`»): exige crear
  el enlace solo al mandar (hoy es manual) y bloquea también trabajos que no se solapan en el
  tiempo. Es más estricta y agrega una escritura al envío.
- *En el claim*: dejaría el mensaje en cola con un motivo nuevo en `waitReason.ts`, que tiene que
  espejar el claim. No le dice nada al remitente en el momento en que puede corregir.

### 1.7 Cómo ve una sesión el estado de las demás, sin compartir historiales

Dos piezas. Las dos solo leen lo que el backend ya sabe; nada lo escribe el modelo.

**A. En el encabezado (sin pedirlo, recomendado):**

- la tarea del mensaje (`· tarea #T «título»`);
- una línea con las otras ejecuciones propias en curso, como generalización de `sharedCheckout`:
  `· también corren: #7521 tarea #498 en el trabajo e6-inv-cont (desde 22:25)`.

Son ≤ 3 filas (el tope es `max_concurrency` ≤ 4) y se calculan en el `withContext` del claim con
las mismas lecturas que `othersInCheckout`. Es lo único que llega aunque el modelo no se acuerde
de preguntar.

**B. `st status` (nombre propuesto; no choca con ningún comando actual):** del agente y de su
proyecto, a partir de `GET /api/acp/agents`:

- por mensaje en curso: id, tarea (id y título), trabajo y rama, PRs enlazados a la tarea, desde
  cuándo;
- cola, con el motivo (`waitReason`);
- `waitingFor`, `heldBy`, preguntas abiertas y esperas externas.

Hace falta agregar `taskId` y `since` a `MessageRef`; las otras columnas ya están. Rama = la del
trabajo. PRs = `task_links pr` de esas tareas, en una lectura por índice. **Sin slots:** la API no
los expone a propósito, y para coordinar importan la clave y la tarea.

El protocolo (`runner.mjs:117`) cambia «mirá su estado real (gh pr view, …, st task show)» por
`st status`. Es una oración y no se agrega texto nuevo.

**Criterios de aceptación:**

- con dos trabajos corriendo, el encabezado de cada uno nombra al otro con su tarea;
- `st status` muestra la misma información que `/agents`, más la tarea, la rama y los PRs;
- un agente de otro proyecto ve solo `{name}`, como hoy.

---

## 2. Hallazgo 5 — Una sesión ociosa retiene un trabajo cerrado

### 2.1 Lo medido: la sesión se suelta en segundos; lo que tarda horas es volver a limpiar

Logs reales de los runners de `@developer` contra `agent_works.closed_at`/`cleaned_at`
(`GET /api/acp/works`) [V]:

| Trabajo | Cerrado | Sesión soltada (log) | Demora | Limpiado |
|---|---|---|---|---|
| `e55-463` | 18:50:33.1 | 18:50:35.2 (slot 2) | **2 s** | 18:51:04 (2.º intento; el 1.º chocó con la sesión) |
| `e55-budget-doc` | 18:50:33.6 | 18:50:49.5 (slot 1) | **16 s** | 18:51:04 (el 1.º chocó: «claude-acp y sus MCP», #7357) |
| `e55-cmd-check` (12-10) | 16:48:38.5 | 16:48:43.4 (slot 1) | **5 s** | **22:49** (6 h después) |
| `e55-matrix` (`@qa`, 12-14) | 18:49:02 | — (otro contenedor) | — | 18:58:12 |

La sesión **no** queda retenida horas. El cierre y la limpieza se mandan juntos (`st work close X
&& st work clean X`, o seguidos en el mismo turno), y `clean` llega antes que la liberación.
`clean` encuentra procesos con cwd en el worktree, deja el trabajo en `cleanup-pending` y la sesión
lo informa como bloqueo («se repite cuando el slot la suelte»). Nadie lo repite hasta que alguien
vuelve a mirar: esas son las «horas».

### 2.2 Causa en código

1. Un slot dice qué trabajo tiene abierto **cada 30 s** (`OPEN_ASK_MS`, `runner.mjs:82` y `:1281`).
2. Con `wait: true`, el claim espera hasta 20 s (`CLAIM_WAIT_MS`, `routes/acp.ts:97`), y
   `X-ST-Release` se calcula **después** de esa espera (`routes/acp.ts:2579-2583`).
3. `works.close` (`works.ts:329`) no despierta esa espera. El cierre se ve recién en la próxima
   respuesta que lleve `open`.

Cota: ≈ 30 s + 20 s = 50 s; medido: 2–16 s [V]. Al recibir `X-ST-Release`, el runner cierra la
sesión ociosa (`runner.mjs:1298-1303`) o, si tiene tareas abiertas, la cierra junto con ellas
(`closeWithTasks`, #373).

Lo que la vuelve un problema es `clean` (`works.ts:356`): cuenta como duda **cualquier** proceso
con cwd en el worktree, y el proceso de Claude de una sesión abierta y sus MCP (`npm exec
@upstash/context7-mcp`, `@playwright/mcp`) tienen ese cwd [V, en `/proc` de este contenedor].

Descartado como causa:

- **la afinidad de slot:** solo decide quién toma la clave;
- **una tarea async abierta:** el caso de #373 ya cierra con las tareas;
- **un runner que no vuelve a reclamar:** los logs muestran la liberación en segundos.

### 2.3 Qué retiene exactamente una sesión ociosa

Medido con el RSS de `/proc` de una sesión ociosa del checkout principal (slot 4) [V]:

- el proceso de Claude Code: ≈ 263 MB;
- dos MCP con sus `npm exec`: ≈ 350 MB;
- **total: ≈ 0,6 GB.**

No usa puertos (los MCP van por stdio) y lo único que bloquea es `clean`. El archivo de sesión y el
transcript quedan siempre.

Fuera del caso cerrado, esto es **intencional**: un slot conserva la sesión de su última clave para
no pagar la reanudación (la sonda midió ≈ 27 k tokens de escritura de caché al reanudar una sesión
mínima [V]). Con 4 slots, hasta ≈ 2,4 GB quedan en sesiones ociosas [E: 4 × lo medido].
`session/close` termina el proceso de Claude y sus MCP; también tras un close → resume en el mismo
adaptador (sonda: 4 procesos con cwd en el directorio → 0, en los dos ciclos [V]).

**No reproducido:** en #6634 (12-10, 19:31) `@architect` vio «un adaptador de Claude vivo con sus
MCP» en `e55-cmd-check`, 3 h después de la liberación del log (16:48:43). La sonda no reproduce una
fuga con `session/close` ni con close → resume. Queda como observación sin causa. Si vuelve a
pasar, hay que capturar `ps -o pid,ppid,lstart,cmd` y el cwd antes de matar nada.

### 2.4 Arreglo mínimo (no pierde nada: solo se cierra la sesión ACP)

1. **Despertar al cerrar:** `works.close` publica el evento que termina la espera del claim del
   agente, y el runner manda `open` en **cada** claim (es una lectura por clave primaria de
   `agent_works`). La liberación pasa a ≈ 1 s [E].
2. **Que `clean` diga qué es:** si los únicos procesos con cwd en el worktree son el proceso de
   Claude de una sesión ACP del agente y sus descendientes, el motivo es `session-closing` («la
   sesión del agente en este trabajo se está cerrando; repetí `st work clean` en unos segundos») en
   lugar de la lista de pids. `st work clean` reintenta **solo** con ese motivo, hasta 3 veces en
   30 s. La limpieza sigue siendo explícita y la decide la misma comprobación de siempre.

Costo: ≈ 20 líneas entre backend, runner y `bin/st`, más tests.

**Criterios:**

- `st work close X && st work clean X` sobre un trabajo con su sesión abierta y ociosa termina en
  `cleaned` sin intervención;
- con un proceso propio del agente (un `vite`), sigue `cleanup-pending` con ese proceso nombrado;
- el log del runner muestra la liberación < 5 s después del cierre.

**Alternativa:** que `close` espere la liberación antes de responder. Ata una ruta HTTP al ciclo de
un runner. Se descarta.

---

## 3. Hallazgo 6 — `ST-PERSISTENT`

### 3.1 Propósito

Un mensaje termina cuando el agente queda ocioso: prompt respondido y **todas** sus tareas en
segundo plano terminadas (ACP_AGENTS §3, `done`). Un servidor que el agente deja corriendo a
propósito no termina nunca. `ST-PERSISTENT: <id>` lo saca del cómputo para que el mensaje cierre y
el slot quede retenido en esa clave mientras el proceso viva (`holding()`, §3b «Retention»).

### 3.2 Todos sus consumidores [V, `git grep` + lectura]

| Dónde | Qué hace |
|---|---|
| `runner.mjs:119` (protocolo) | Le pide al modelo la línea. |
| `runner.mjs:438-447` `adoptPersistent()` | Regex sobre **todo** el texto del mensaje; adopta ids que estén en `live`. |
| `runner.mjs:1099-1129` `bgCheck()` | A los `BG_CHECK_MS` (10 min) pregunta **una vez** `[st-check #N]` por las tareas abiertas. |
| `runner.mjs:1018-1027` `settle` | Nota `persistent (still running): <ids>` en el mensaje. |
| `runner.mjs:717` `closeWithTasks` | Etiqueta `(ST-PERSISTENT)` en el log al cerrar un trabajo. |
| `routes/acp.ts:2518-2524` | `heldBy`: el claim restringido a una clave lo informa como slot retenido. El motivo `slot-held` y la UI («ocupado en «X» · proceso en curso») vienen de ahí. |
| `usage.ts:5`, `metrics.ts:142` | Suman el uso del turno `[st-check]`. |
| `test-agent.mjs:21-62`, `:369-432` | El agente de prueba escribe la línea. |
| `runner.conversations.test.ts:795-849` | Test de cierre de trabajo con tarea persistente. |
| `docs/ACP_AGENTS.md:148, 268-272, 319, 417-425, 1560`; `README.md:177`; `docs/REGRESSIONS.md:182, 185` | Contrato y regresiones (4.08, 4.11). |

### 3.3 Uso real [V, logs de los runners de `@developer`, 2026-11-19 → 2026-12-14]

| Dato | Valor |
|---|---|
| mensajes `done` | 1555 |
| tareas async lanzadas | 1021 |
| preguntas `[st-check]` | 81 |
| tareas declaradas persistentes | **1** |

Después del `[st-check]`, el mensaje siguió `running` una mediana de 10,7 min más (máximo 132 min,
#3205): eran tests o esperas legítimas, no servidores.

Fallos:

- **la línea olvidada:** el mensaje queda `running` mientras viva el proceso. Solo el `[st-check]`
  lo vuelve a preguntar, y una sola vez;
- **no se puede revocar:** `persistent` solo se vacía cuando la tarea termina o cuando el slot
  deja la sesión;
- **regex sobre el texto libre:** una cita del protocolo con un id real también cuenta, aunque solo
  si ese id está vivo;
- **no se sigue después:** el backend solo ve `heldBy` mientras el slot reclama con restricción.

### 3.4 Alternativas

- **(A) Comando estructurado local `st keep` (recomendada).**
  - `st keep <id> "descripción"` y `st keep --drop <id>`; `st keep` solo lista las tareas en
    segundo plano abiertas **de esta sesión**, con sus ids reales.
  - Va por un archivo, sin backend: el runner le da a cada sesión `ST_KEEP=<state>/keep/<sesión>.json`
    en su entorno (por `_meta.claudeCode.options.env`, en new y en resume, como ya hace con
    `ST_TOKEN`). `st keep` escribe ahí con el patrón `tmp` + `rename`.
  - El runner escribe en el mismo directorio el snapshot de `live`, para que `st keep` valide el id
    en el momento y falle con uno que no existe.
  - `checkIdle()` lee el archivo en lugar de la regex.
  - `--drop` devuelve la tarea al cómputo: el mensaje en curso la espera, y el slot ocioso deja de
    estar retenido cuando la tarea termine.
  - No hace falta backend porque un proceso persistente muere con su adaptador: al reiniciarse el
    runner no queda nada que recordar. La visibilidad sigue por `heldBy` y por la nota del mensaje,
    que ahora lleva la descripción.
- **(B) El mismo comando por backend** (`POST` atado al mensaje en curso): el runner no recibe
  pushes y tendría que consultarlo en cada `checkIdle`. Suma una ruta y estado sin ganar nada sobre
  (A).
- **(C) Un campo del adaptador:** **no existe** [V]. `AsyncTaskStarted` lleva `taskType`,
  `isBackgrounded`, `description` y `outputFilePath`, y nada sobre intención
  (`async-tasks.d.ts:9-26`). El hook `Stop` trae `background_tasks` (sonda [V]), pero describe lo que
  corre, no lo que el agente quiere conservar.

**Plan de retiro (una sola implementación, sin convivencia):**

- en un mismo PR:
  - `adoptPersistent()` lee el archivo y la regex se borra;
  - la oración del protocolo pasa a «…dejalo declarado con `st keep <id> "qué es"`; `st keep` lista
    tus tareas abiertas»;
  - `[st-check]` nombra `st keep`;
  - `test-agent.mjs` usa `st keep`;
  - se actualizan ACP_AGENTS §3/§3a/§3b/§3c/§10, el README y REGRESSIONS 4.08/4.11;
- `PROTOCOL_HASH` cambia: las sesiones reanudadas reciben `[st-protocolo]` una vez, con el
  mecanismo que ya existe;
- una sesión vieja que todavía escriba la línea no consigue nada: el `[st-check]` le dice qué
  comando usar.

**Criterios de aceptación:**

- `st keep <id inexistente>` sale con un error y no escribe nada;
- `st keep <id>` cierra el mensaje en ≤ 2 s;
- `st keep --drop <id>` vuelve a retener;
- la línea `ST-PERSISTENT:` en el texto ya no tiene efecto;
- `runner.conversations.test.ts` cubre las tres cosas.

Costo: ≈ 60 líneas entre runner y `bin/st`, más tests y docs.

---

## 4. Señales reales del runtime (adaptador 0.108.0, Claude Code 2.1.326)

### 4.1 Qué llega al runner como evento ACP

Conteo de `sessionUpdate` en los 1585 logs de mensajes [V]:

| Evento | Veces |
|---|---|
| `agent_message_chunk` | 185 177 |
| `tool_call_update` | 62 340 |
| `usage_update` | **47 703** |
| `tool_call` | 23 140 |
| `agent_thought_chunk` | 8 947 |
| `session_info_update` | 1 592 |
| `available_commands_update` | 1 174 |
| `async_task_state_update` | 1 058 |
| `async_task_spawned` | 1 014 |
| `async_task_progress` | 880 |

| Señal | ¿Llega? | Cómo |
|---|---|---|
| **Fin de turno** | Sí [V] | La respuesta de `session/prompt` (`stopReason`), más `async_task_*` para lo que sigue. El runner ya lo usa. |
| **Uso de contexto** | Sí [V] | `usage_update {used, size}` (p. ej. `used: 347233, size: 1000000`) en cada turno, y `cost` al final. La respuesta del prompt trae `usage` y `_meta.quota.model_usage` (`turnUsage`, `runner.mjs:1094`; `usage.ts` la guarda). **`used/size` no se manda al backend:** solo queda en el log del mensaje. |
| **Compactación** | Sí, como `tool_call` [V] | `title: "Compact conversation"`, `kind: "think"`. Al terminar, `_meta.jetbrains.air.contextCompaction {trigger, preTokens, postTokens, durationMs}`. Como el runner no declara `session.compaction`, no llegan `compaction_update` ni `compaction_summary_chunk` (`context-compaction.js:4`). |
| **Reanudación** | Respuesta de `session/resume` [V] | No hay un evento propio. La sonda reanudó tras `session/close` y conservó el contexto (respondió con lo dicho antes). |
| **`async_task_*`** | Sí [V] | Ya consumidos. |

**Compactación por inactividad** [V, en los logs y en `idle-compaction.js:30-35`]: el adaptador
compacta una sesión que queda ociosa ≈ 54 min (`0.9 × 1 h`, antes de que venza la caché) si tiene
≥ 200 k tokens (`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`, `CLAUDE_AGENT_ACP_IDLE_COMPACT_DELAY_MS`,
`DISABLE_COMPACT`).

- De las 6 compactaciones registradas en logs de mensajes, **5 son `trigger: "idle"`** (p. ej.
  #3205: 283 k → 15,6 k tokens) y 1 es `automatic` (#594: 967 k → 20 k).
- Las que pasan **entre** mensajes no quedan en ningún log: `record()` solo escribe con un mensaje
  en curso. Así que 6 es una cota inferior.
- Consecuencia para 6D: **una sesión de trabajo retomada después de una hora suele llegar ya
  compactada.** Lo que el agente no dejó escrito fuera del transcript quedó resumido por el modelo.

### 4.2 Hooks bajo el adaptador

El adaptador arranca Claude Code con `settingSources: ["user", "project", "local"]`
(`v1/acp-agent.js:7554`), así que los hooks de `~/.claude/settings.json` (hoy sin hooks) y del
`.claude/settings.json` del proyecto corren. Sonda con hooks de proyecto [V]:

| Hook | Disparo observado | Datos |
|---|---|---|
| `SessionStart` | `source: "startup"` (new), `"resume"` (resume), `"compact"` (tras `/compact`) | En `resume`: `context_tokens`, `seconds_since_last_response`, `prompt_cache_likely_expired`. |
| `PreCompact` | `trigger: "manual"` | — |
| `Stop` | Al final de cada turno | `last_assistant_message`, `background_tasks`. |

- **La salida estándar de `SessionStart` entra al contexto** [V]: con un hook que imprime una
  palabra según `source`, la sesión nueva no la conocía, la reanudada sí, y tras `/compact` conocía
  la nueva.
- **El hook ve el entorno de la sesión** (`_meta.claudeCode.options.env`) en new, resume y compact
  [V]. O sea que vería `ST_TOKEN` y `ST_WORK`.
- Un `matcher` en `SessionStart` dio un resultado inesperado en la primera corrida. Para filtrar,
  conviene leer `source` del JSON de entrada en lugar de confiar en el matcher [E].

### 4.3 `CLAUDE.md`, skills, instrucciones por agente y `[st-protocolo]`

- **`CLAUDE.md` (usuario y proyecto):** se leen al iniciar la sesión y **otra vez al reanudar**;
  los que cambiaron se agregan una vez como adjunto. Una sesión abierta no relee nada [V por la
  verificación anotada en `runner.mjs:137-146`, 2026-12-05].
  - El runner solo vigila el `~/.claude/CLAUDE.md` del agente, que es donde escriben las
    instrucciones por agente (`agentInstructions`): si cambió, cierra y reanuda la sesión ociosa.
  - El `CLAUDE.md` del proyecto **no** se vigila. En un trabajo es la copia de su rama, que no
    cambia sola.
- **Prompt de sistema:** un resume conserva el guardado en el transcript [V, `runner.mjs:128-134`].
  Por eso existe `[st-protocolo]`: la sesión reanudada con otro `PROTOCOL_HASH` recibe el texto
  vigente una vez, como bloque del siguiente prompt (`protocolBlock`).
- **Skills:** se leen del disco en cada uso; una nueva se anuncia a la sesión abierta
  (`runner.mjs:160-166`). Las del proyecto, en un trabajo, son las del worktree.

### 4.4 Memoria nativa (auto-memory)

- **Está activa bajo el adaptador** [V]: este prompt de sistema la describe y carga `MEMORY.md`.
  `@developer` tiene 9 memorias.
- **Dónde queda:** `~/.claude/projects/-home-developer-workspace/memory/`, y `~/.claude` es un
  enlace a `<workspace>/.st/claude-state` [V, `readlink`]. Persiste con el workspace y entra en sus
  backups.
- **Un trabajo ve la MISMA memoria que el checkout principal.** La sospecha de que cada worktree
  tiene su carpeta **no se confirma** [V]:
  1. el prompt de esta sesión, con cwd en `.st/ctx/e6-inv-slots`, apunta a
     `…/-home-developer-workspace/memory/`;
  2. hay 148 carpetas de proyecto en `~/.claude/projects` (una por cwd, con los transcripts) y
     **solo la del checkout principal tiene `memory/`**;
  3. los transcripts de los trabajos la nombran 579 veces (siempre la misma ruta, ninguna otra);
  4. las escrituras a esa carpeta salen tanto de sesiones del checkout como de los trabajos
     `e55-ui-p2`, `e55-ui-p3`, `e5-events`, `e5-metrics` y `waits-private`.

  Claude Code resuelve la memoria por la raíz del repositorio, no por el cwd [E sobre el mecanismo
  interno; V sobre el efecto]. **Los transcripts sí son por cwd.** Esto no explica el hallazgo 4.
- **Slots:** comparten `HOME` (`runner.mjs:209-212`), así que la memoria es una sola para todas las
  sesiones del agente.
- **Escrituras concurrentes:** son archivos sueltos sin lock. Las herramientas Write y Edit de
  Claude Code exigen una lectura previa y rechazan un archivo que cambió desde esa lectura [E: es
  el comportamiento documentado de las herramientas; no se forzó una carrera]. Una carrera en
  `MEMORY.md` puede costar un reintento o, en el peor caso, un índice que pisa la línea de otro;
  el archivo de la memoria queda igual.
- **Se lee al iniciar la sesión.** Si una reanudación refresca `MEMORY.md` como hace con
  `CLAUDE.md`, queda **sin verificar** [E: probable, porque viaja en el mismo bloque de contexto].
  Para verificarlo: dos sesiones, una escribe una memoria y la otra se reanuda y la nombra.
- **Para qué no sirve:** no es atómica, no excluye, no es por tarea y la escribe el modelo cuando
  quiere. Sirve para aprendizajes («cómo correr e2e acá»), no para el estado de un trabajo (§5).

---

## 5. Contexto de trabajo estructurado (6D)

### 5.1 Qué ya sabe el backend, de fuentes verificables [V: tablas y rutas existentes]

| Dato | Fuente |
|---|---|
| proyecto, agente, trabajo (rama, base, puertos, estado) | `agent_works` |
| tarea, tipo, ruta, descripción y criterios, estado, responsable, revisor, prioridad, bloqueo | `tasks` (+ `parent_id`) |
| dependencias y su estado | `task_links dep` |
| PRs y enlaces externos | `task_links pr/external` |
| esperas y su último resultado | `external_waits` (+ eventos) |
| preguntas abiertas y respuestas | `agent_questions` |
| mensajes de la tarea: pedidos, respuestas, resultado final, interrumpidos | `agent_messages` por `idx_agent_messages_task` |
| presupuesto usado | `tasks.requests_used`, raíz |
| historial de cambios | `task_events` |
| en curso / en cola ahora | `activity` derivado |

### 5.2 Lo que solo puede decir el agente

Las decisiones tomadas y por qué, lo que descartó, el próximo paso concreto, lo que verificó a
mano fuera de git, y las hipótesis abiertas. Nada de eso es verificable por el backend.

### 5.3 Checkpoint mínimo

- **Qué:** una **nota del agente por tarea**. Hasta 2 KB, en tres apartados fijos (Decisiones ·
  Descartado · Próximo paso), pasada por `redactSecrets`.
- **Quién y con qué:** el responsable, con `st task note <id> -f archivo`. Cada escritura reemplaza
  la anterior y queda en `task_events`, así que el historial ya existe.
- **Dónde:** columnas en `tasks` (`agent_note`, `agent_note_at`, `agent_note_by`,
  `agent_note_message`).
  - **No en el trabajo:** los trabajos se reusan para varias tareas (`e55-claim` llevó #344, #373,
    #375 y #303) y se limpian.
  - **No en un archivo del worktree:** se lo puede commitear sin querer y desaparece con `clean`.
- **Cuándo** (solo con eventos que existen; nada de un resumen por mensaje):
  1. al terminar un turno que deja su tarea en `doing` (esperando CI, una respuesta o a mitad). Es
     una instrucción del protocolo, una oración que reemplaza otra. El backend no lo puede forzar,
     pero sí mostrar «sin nota desde #N» en la tarea;
  2. antes de cerrar o pasar un trabajo a otro (`handoff`).

  `PreCompact` no sirve como disparador para que escriba el modelo: es un comando de shell, no un
  turno. Sí sirve para reinyectar (abajo).
- **Cómo se inyecta al reanudar:** un bloque `[st-contexto]` con:
  1. el estado **verificado**, armado por el backend desde §5.1, con tope ≈ 1,5 KB;
  2. la nota, marcada **«nota del agente, sin verificar, del 〈fecha〉 (mensaje #N); el estado de
     arriba manda»**.

  Dos vías, con el mismo texto (lo arma el backend):

  - **(A, recomendada) El prompt, por el camino de `[st-protocolo]`:** el claim lo devuelve en
    `withContext` cuando la sesión se va a **abrir** (new o resume), y el runner lo agrega como
    bloque del prompt (`protocolBlock`). Además, el runner marca la sesión como «compactada» cuando
    ve el `tool_call` «Compact conversation» y manda el bloque otra vez en el siguiente prompt. Cubre
    la compactación por inactividad (§4.1), que es la frecuente, porque pasa entre mensajes. No toca
    la configuración del usuario.
  - **(B) Un hook `SessionStart` (`st context --hook`):** cubre también la compactación automática
    **a mitad de un turno** ([V] que inyecta y que ve `ST_TOKEN`). Pero hay que escribirlo en el
    `~/.claude/settings.json` del agente, un archivo único que comparten todos los slots y que hoy
    el runner no toca. Conviene solo si se mide que la compactación a mitad de turno pierde trabajo
    (1 de 6 en los logs).
- **Criterios:**
  - una sesión de trabajo reanudada recibe el bloque una vez, con la tarea, la rama, los PRs y las
    esperas reales;
  - tras una compactación, el siguiente prompt lo vuelve a traer;
  - una nota con un secreto llega redactada;
  - una nota > 2 KB se rechaza;
  - el bloque nunca supera ≈ 3,5 KB.

---

## 6. Candidatos a bug y lo que no conviene hacer

### 6.1 Candidatos a bug (para que `@architect` los abra donde corresponda)

1. **[SHOULD-FIX] El encabezado no nombra la tarea del mensaje** (`runner.mjs:283-313`): la sesión
   no sabe qué tarea ejecuta si el texto no lo dice, y las sends heredan esa tarea sin que lo vea.
   Agregar `· tarea #T «título»` (el claim ya tiene `task_id`).
2. **[SHOULD-FIX] Cerrar y limpiar seguidos deja `cleanup-pending` por la sesión del propio
   agente** (§2.2): `works.close` no despierta el claim y `open` sale cada 30 s. Arreglo en §2.4.
3. **[NIT] El motivo de `clean` no distingue la sesión ACP del agente de un proceso propio:** los
   agentes lo informan como bloqueo y nadie lo reintenta (#7357). Va con el anterior.
4. **[NIT] `/agents` no lleva `taskId` ni `since` en `runningIn`, y `st agents` no muestra nada de
   eso** (§1.7).
5. **[NIT] `usage_update.used/size` y la compactación no salen del log del runner:** no hay cómo
   ver la presión de contexto de un agente, ni cuántas sesiones se compactaron. Es una capacidad,
   no un defecto.
6. **Observación sin causa:** procesos de Claude con cwd en `e55-cmd-check` 3 h después de su
   liberación (#6634). No reproducido (§2.3).

### 6.2 Lo que no conviene

- **Compartir transcripts o resúmenes entre sesiones:** es el contexto de otra tarea y crece sin
  tope. El estado vivo ya está en el backend (§1.7).
- **Usar la memoria nativa para coordinar** («estoy en #373»): no es atómica ni excluye, y la
  escribe el modelo. La exclusión va en el INSERT (§1.6).
- **Matar sesiones ociosas por tiempo para liberar memoria:** cada reanudación reescribe la caché
  (≈ 27 k tokens en una sesión mínima, mucho más en una real), y el adaptador ya compacta a la hora.
  Solo se cierra lo de un trabajo cerrado.
- **Escribir hooks en el `~/.claude/settings.json` del agente desde el runner** sin una necesidad
  medida: es un archivo del agente y de la persona, común a todos los slots.
- **Un resumen automático por mensaje o un heartbeat que despierte al modelo para checkpointear.**
- **Leer `ST-PERSISTENT` y `st keep` a la vez:** una sola implementación.
- **Una regla de exclusión que también bloquee conversaciones:** los 15 pares medidos son consultas
  legítimas.
- **Convertir `clean` en automático:** sigue siendo explícito. Lo único que se agrega es reintentar
  un motivo transitorio (§2.4).

### 6.3 Dependencias con otras investigaciones

- **I1 (#498):** decide qué despierta a un agente. El bloque `[st-contexto]` (§5.3) es lo que esa
  continuación le daría a la sesión al reanudar.
- **I3 (#500, `@qa`):** catálogo de los ≈ 8 casos de 5.5. Contra ese catálogo se valida la regla
  de §1.6: debe cortar los accidentales y dejar pasar el resto con `--parallel`.
