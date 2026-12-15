# Etapa 6A · I1 — Continuidad y scheduling (hallazgos 1, 2 y 11)

Investigación de la tarea #498 (épica #489, coordinación en el issue #1180). Base: `main` `bf71a34b`
(2026-12-14). Solo lectura de código, del tablero y de mensajes propios; no se cambió código de producto.

Las preguntas: por qué un agente se queda parado aunque tenga trabajo autorizado, qué lo despierta hoy,
qué pasa tras un reinicio o un evento externo, y qué es lo mínimo para que continúe solo sin bucles ni
gasto de más.

Convenciones: **VERIFICADO** = leído en el código de `main` (con `archivo:línea`), en el tablero o en
mensajes reales (con su número). **ESTIMADO** = inferencia que no se midió. Lo que se solapa con la
investigación I2 (#499: sesiones, slots, trabajo cerrado retenido, `ST-PERSISTENT`, señales del runtime)
y con I3 (#500: operación de deploys) se referencia y no se repite.

## Resumen

1. **Hoy solo un mensaje `pending` produce un turno** (más el `[st-check]`, dentro de un turno ya
   abierto). El claim del runner toma filas de `agent_messages` y nada más; lo único que lo despierta es
   un evento `message` (`backend/src/acp/agents.ts:577`). Ningún cambio del tablero escribe un mensaje,
   con **una** excepción que ya existe: cuando se cierra la última dependencia de una tarea, su
   responsable recibe un aviso `task-deps` (`backend/src/db.ts:1835-1858`), por el mismo camino de
   entrega que las esperas de GitHub y solo en un proyecto en modo `active`.
2. **Que la tarea esté asignada en `todo` no despierta a nadie, y tampoco debe**: hoy no hay en los datos
   nada que distinga «autorizada» de «en backlog». `scope-approved` existe pero no se usa en la práctica
   (ni la épica de la 5.5, #268, ni la de la 6, #489, lo tienen). Proponemos una definición derivada
   de «accionable» que el contrato del tablero (`derive`, `backend/src/acp/tasks.ts:1769`) ya calcula casi
   entera. Le faltan dos cosas: una señal explícita de autorización que la persona ya da en sus mensajes,
   y saber si el agente ya tiene la continuación en cola.
3. **Mecanismo recomendado: (a), un mensaje `system` por evento**, con el mismo camino que `task-deps`
   (una fila de espera ya cumplida + `deliverPending`). Hereda gratis la idempotencia (`clientId`), el
   interruptor por proyecto (`automation`) y el global (`automation_stop`), el presupuesto por tarea y
   objetivo, el `held` a Pendientes y la regla de bucle. Solo se agregan **dos eventos** a los que ya
   disparan: el `settle` del último mensaje de una tarea que deja al agente sin nada en cola, y el fin
   de una recuperación. Ni reloj ni un orquestador.
4. **Hallazgo 2**: lo que no es estado de GitHub no despierta a nadie. Los dos casos reales (#7530)
   corrigen el informe de 5.5. El de ≈ 3 h fue tras **R39**, no tras R41, y es el hallazgo 1: se mandaron
   avisos de prioridades en vez de pedidos. El de ≈ 2 días fue una **aprobación de deploy pendiente que
   venció sin que nadie lo recibiera**: es coordinación y operación, no scheduling. El caso del deploy: el operador
   termina su turno al lanzar el deploy, el procedimiento dice que informa «en su próximo mensaje o cuando
   el owner pregunte» (`ops/st-ops/README.md:196-203`) y nada se lo pide. Además, `st wait deploy` con la
   fuente `server` no puede cumplirse para un commit de solo frontend (verificado con una espera real
   mía, #227).
5. **Recuperación**: el sistema ya es conservador (`uncertain`, un solo informe de solo lectura, `requeue`
   solo de la persona). La regla propuesta, «una tarea con un `uncertain` sin revisar no es accionable»,
   ya la puede leer el tablero (`activity[].kind = "uncertain"`).
6. **Hallazgo 11, verificado**: un agente crea raíces sin límite y cada una arranca con 150 pedidos
   (`backend/src/acp/tasks.ts:640-660`). La protección mínima previa a la continuidad es que **la
   continuación automática solo exista bajo una raíz con autorización de la persona**, más un tope por
   agente y día de **continuaciones** (no de pedidos) con un interruptor que ya existe.

---

## 1. Hallazgo 1 — el agente se para sin un pedido abierto

### 1.1 Qué produce hoy una ejecución (VERIFICADO)

El runner corre lo que reclama. El claim filtra por destinatario y `state = 'pending'`, sin mirar el
`kind` (`backend/src/acp/agents.ts:1538`), así que cualquier fila `pending` es un turno: también una
respuesta. Lo único que despierta un claim en espera es `publish` de un evento `type === "message"`
(`agents.ts:577`, `wakeForMessage` en `agents.ts:2338-2344`) o un cambio de la fila del agente (modelo,
esfuerzo, slots). Si no, el long-poll vence a los 20 s (`CLAIM_WAIT_MS`, `backend/src/routes/acp.ts:97`)
y vuelve a preguntar: es un `SELECT` que no lee filas, **no un turno del modelo** (ACP_AGENTS §9).

| Origen | De → a | Qué escribe | Dónde |
|---|---|---|---|
| Mensaje de la persona (directo o a «Todo el equipo») | owner → agente | `request` `pending` | `POST /messages` → `AcpAgents.send` (`routes/acp.ts:625-641`, `agents.ts:1112-1228`) |
| Pedido o aviso de otro agente (`st send`, `--notice`) | agente → agente | `request` `pending` | ídem |
| Respuesta automática a un pedido `done` (no a un aviso) | destinatario → quien pidió | `reply` | trigger `trg_agent_message_reply` (`db.ts:2449-2458`), publicado en `settle` (`agents.ts:1679-1685`) |
| Pedido que terminó `failed` / `uncertain` / cancelado, o destinatario dado de baja | destinatario → quien pidió | `reply` con `note: unfinished:*` | `noticeUnfinished` (`agents.ts:1712-1750`) |
| Espera de GitHub cumplida o vencida (`pr-checks`, `pr-merged`, `run`, `deploy`) | `system` → quien la declaró | `request` con `wait_id` | `deliverPending` → `deliver` (`backend/src/acp/externalWaits.ts:2370-2433`), solo en `active` y sin parada global |
| Última dependencia de una tarea cerrada (`task-deps`) | `system` → responsable de la tarea | ídem | `trg_task_deps_met` (`db.ts:1835-1858`) + `deliverPending` en la ronda siguiente del lector (≤ 60 s) |
| Recuperación tras una interrupción (`[st-recovery]`) | `system` → el mismo agente | `request` ya `running`, `recovery_of` | `AcpAgents.interrupt` (`agents.ts:1568-1592`), runner `recover()` (`acp-runtime/runner.mjs:1182-1229`) |
| `requeue` de un `uncertain` | la persona | la misma fila vuelve a `pending` | `routes/acp.ts:1209-1216` (`ownerOnly`) |
| `[st-check]` | runner → modelo, sin fila | un prompt dentro del mensaje en curso, una vez, a los 10 min si quedan tareas en segundo plano | `runner.mjs:69`, `1054`, `1099-1127` |

Buscado y **no** encontrado: ingestión de webhooks de GitHub (solo hay sondeo: `externalWaits.ts:12-16`),
prompts por reloj (el `idleSweeper`, el `bellSweeper` y el watchdog no escriben mensajes) ni plantillas
que envíen solas.

### 1.2 Eventos del tablero y del runtime: ¿despiertan a alguien? (VERIFICADO)

| Evento | ¿Turno? | A quién | Mecanismo |
|---|---|---|---|
| Tarea creada o asignada en `todo` (`st task assign`) | **No** | — | `PATCH` → `update()` escribe la fila y publica `{type:"task"}` (`tasks.ts:1065-1069`, `1188`): lo escuchan `/ws/acp` y push, no el claim |
| Tarea pasa a `review` | **No**: el revisor no se entera | — | `tasks.ts:1149` + publish. Hoy lo resuelve una instrucción (skill `coordinar` §6: «se le pide al revisor con `st send`»). Propuesta: E3 en §3 (a.2) |
| Tarea `done` | **No** para el responsable de «la siguiente», salvo que la cerrada fuera su **última** `dep` | — | publish; las esperas abiertas de la tarea se cancelan (`db.ts:1706-1712`). Push solo a la persona por una épica (`push.ts:170-193`) |
| Se cierra la última `dep` abierta | **Sí**, con hasta 60 s de demora y solo en `active` | responsable, si es un agente del proyecto (si no, `held` / `no-assignee`) | `trg_task_deps_met` (`db.ts:1835-1858`) |
| Se **quita** (`unlink`) la última `dep` abierta | **No** | — | el trigger solo mira `UPDATE OF status` (`db.ts:1836-1838`). Candidato a bug B3 |
| `st task unblock` | **No** | — | `tasks.ts:1083-1088` |
| `scope-approved` | **No** | — | `tasks.ts:1615-1697`, un `task_event` |
| Se libera un slot / un claim no encuentra nada | **No crea** nada; solo deja correr lo que ya estaba en cola | — | `wakeForMessage` (`agents.ts:2338-2342`) |
| `st work new` / `st work close` | **No** | — | `routes/acp.ts:696-746`, `776-791`; al cerrar se cancelan sus esperas (`db.ts:1713-1719`) |
| Espera cancelada (por el agente, la persona, tarea `done`, trabajo cerrado, cambio de repo o fuente) | **No** | — | `externalWaits.ts:681-706` y triggers de `db.ts:1706-1747`; emite `{type:"wait"}`, que no despierta claims |
| La persona responde una pregunta | No es un turno nuevo: sigue el que está abierto | el runner que preguntó | `agents.ts:2125-2136`, `runner.mjs:477-495` |
| Fin de una recuperación (el informe `[st-recovery]` termina `done`) | **No**: el agente informa y se queda quieto | — | `recover()` termina en `run()` del informe (`runner.mjs:1229`); no hay paso siguiente |
| Fin de un deploy del backend | Solo a quien declaró `st wait deploy` antes, en `active` y con fuente configurada | quien la declaró | `externalWaits.ts:2207-2235` (§4) |

El bus de eventos en proceso (`AcpAgents.onEvent`, `agents.ts:566-588`) tiene tres oyentes: `ws.ts`
(marcos al navegador), `push.ts` (Web Push a la persona) y la reactivación del claim dentro de
`publish`. Ninguno escribe mensajes ni avisa a un agente.

### 1.3 Evidencia del hallazgo

- **Listas despachadas a mano.** El 2026-12-11, @architect me mandó la lista de frontend (#7190, 21:25Z),
  con tareas que **ya estaban asignadas a mí** (#414, #413, #407, #337) y la instrucción «avisame al
  terminar la lista o si te quedás sin nada que hacer». Al terminarla (#7275, 23:02Z: «me quedé sin
  trabajo de la lista»), recibí la siguiente como respuesta (#7276). Ninguna de esas tareas me despertó
  por estar asignada: el despacho fue siempre un mensaje.
- **La propia skill lo asume**: «Un aviso de prioridades no pone a nadie a trabajar: solo informa. Para
  que un agente avance, despachale su lista» (`acp-runtime/skills/coordinar/SKILL.md:79`).
- **Avisos en vez de pedidos tras R39.** Después del deploy de R39, @architect mandó avisos de
  prioridades a los tres agentes (#6734–#6736). Cada uno trabajó el suyo, terminó el turno y el equipo
  quedó quieto ≈ 2 h 50 min, hasta que el owner preguntó «¿por qué no siguen trabajando?» (#6758). Detalle
  en §4.1, caso 1.
- **Silencio largo.** Mis mensajes muestran un hueco entre #7286 (2026-12-11 23:27Z) y #7313
  (2026-12-14 18:12Z): casi 2 días y 19 horas sin un turno. En ese tiempo el proyecto escribió unos 25
  mensajes (ids #7287–#7312). Coincide con el pedido de R41 que venció sin aprobación (§4.1, caso 2).

**Causa raíz** (scheduling): el claim es la única puerta a un turno y solo mira mensajes. El tablero
es estado declarado que nadie convierte en ejecución, salvo `task-deps`. **No es memoria**: un agente
que despertara con su tarea en el prompt sabría qué hacer (el tablero, el historial y `st task show`
ya están).

**Información que falta**: (1) qué tarea es *accionable* para quién (§2) y (2) un punto, dirigido por
eventos, que la convierta en un mensaje una sola vez (§3).

---

## 2. Qué es «autorizado» hoy en los datos

### 2.1 Lo que hay (VERIFICADO)

| Dato | Dónde | Sirve para |
|---|---|---|
| `assignee`, `reviewer`, `status` (todo/doing/review/done), `priority` | `tasks` | a quién le toca y en qué punto está |
| `blocked_reason` | `tasks` (`tasks.ts:103`) | bloqueada a mano |
| `dep` y su estado | `task_links` + `derive` → `dependencies[]` (`tasks.ts:1937-1947`) | bloqueada por otra |
| `root_id`, `budget_limit` / `budget_used`, `requests_limit` / `requests_used` | `tasks`; `derive` → `taskBudget`, `budget` (este último solo en la raíz) | si queda presupuesto |
| `origin_key` | raíz de un objetivo | nació de un pedido de la persona (`c:<client_id>` o `m:<id>`) |
| `scope-approved` | `task_events` en la raíz (`tasks.ts:1615-1697`) | la persona respondió la pregunta de alcance o la aprobó en un mensaje suyo |
| `activity[]` | `derive` (`tasks.ts:1769-1960`) | `running`, `queued`, `uncertain` sin revisar, `waitOwner` (pregunta abierta), `work` activo, `externalWait` |
| `contradiction`, `previousRunActive` | ídem | estado declarado contra lo que corre de verdad |
| `projects.automation` (`off`/`observe`/`active`), `automation_stop` | `externalWaits.ts:113`, `db.ts:1785` | si el proyecto acepta entregas automáticas |

### 2.2 Lo que **no** es autorización, con datos reales

- **Asignada + `todo`.** Hoy tengo asignadas en `todo` #356, #409, #443 y #447: son el backlog de la 5.5
  (historia #278), que el informe final declara «fuera de la épica» (#1067 c.7714971517 §7). También
  #491–#495 (6B–6F), que no deberían empezar antes de que se apruebe la especificación de 6A. **Ninguna
  tiene una `dep` sobre 6A.** Una regla «asignada + `todo` + sin dependencias» las arrancaría hoy mismo
  a todas: es exactamente el falso positivo que el owner quiere evitar.
- **`origin_key`** prueba que la raíz nació de un pedido de la persona, no que todo lo de abajo esté
  aprobado: el coordinador cuelga hijos libremente.
- **`scope-approved`** es la señal correcta, pero **no se usa**: la épica de la 5.5 (#268, 126 hijos,
  605 pedidos) y la de la 6 (#489) no tienen ningún evento `scope-approved`. Las dos tienen cinco
  ampliaciones de presupuesto de la persona (#268) o ninguna (#489). La autorización real vino en
  mensajes de la persona (por ejemplo #7520), no en el tablero.

### 2.3 Definición derivada mínima de «accionable para @x»

Una tarea `T` es **accionable para @x** si se cumple todo esto, leído en una sola consulta:

1. **Autorizada**: la raíz de `T` tiene un evento `scope-approved` (por pregunta o por mensaje de la
   persona; ya existe y el backend verifica que sea de la persona) **y** `T` no es la raíz misma.
2. **Suya**: `T.assignee = @x` y `T.status IN ('todo','doing')`. `review` no: el turno es del revisor.
3. **Libre**: `blocked_reason IS NULL` y todas sus `dep` cerradas (`dependencies[].status = 'done'`).
4. **Con presupuesto**: `taskBudget.exhausted = false` y el presupuesto de la raíz no agotado.
5. **Sin nada en curso**: `activity[]` de `T` sin `running`, `queued`, `waitOwner`, `uncertain` ni
   `externalWait` abierta. Una espera abierta significa que hay quien la va a despertar; un `uncertain`
   sin revisar significa que la persona tiene que mirar primero (§5).
6. **Proyecto habilitado**: `automation = 'active'` y sin `automation_stop`.

Qué ya calcula el contrato del tablero: 2, 3 (`dependencies`, `blockedReason`), 4 (salvo el presupuesto
de la raíz en una hija: hay que leer la raíz), 5 (`activity[]` entero) y 6 (en `activity[].wait` y en
la consulta de entrega). **Lo único que falta es 1**, y es un dato que ya existe (`task_events`): no
hace falta un campo nuevo, sino **usar** `scope-approved`. La regla «autorizado = alcance aprobado de
la raíz» obliga al coordinador a hacer lo que la skill ya dice (`coordinar`: plan con una sola
aprobación inicial).

Opcional, si la persona quiere autorizar menos que una épica entera: el mismo `scope-approved` sobre una
**historia** (hoy solo vale en la raíz). Es la granularidad natural de 6B–6F, que se aprueban de a una.
Recomendación: empezar con «la raíz o una historia que la contiene», y no por tarea, para no llenar el
tablero de aprobaciones.

Fuera de la definición, a propósito: la prioridad (ordena, no autoriza) y la memoria (no es fuente de
autorización; principio del owner).

---

## 3. Mecanismo mínimo de continuación

Las tres alternativas que se pidieron, con el mismo criterio: quién decide, doble despacho, cómo se
detiene, qué gasta y cómo se corta un ciclo sin progreso.

### (a) Un mensaje `system` «seguí con la tarea #N», encolado por el backend en un evento concreto

**Cómo, con lo que ya hay**: es un tercer tipo interno de espera, igual a `task-deps`
(`db.ts:1835-1858`). Una fila de `external_waits` que nace `met` (`kind = 'continue'`, `ref` = la tarea,
`outcome_sha` = la clave del evento) y la entrega por `deliverPending` (`externalWaits.ts:2370-2433`).
Los eventos que la escriben, en la misma sentencia que el cambio:

| Evento | Hoy | Agregar |
|---|---|---|
| Se cierra la última `dep` | ya lo hace `task-deps` | — (es este mismo mecanismo; renombrarlo no hace falta) |
| Espera de GitHub cumplida | ya despierta (§1.1) | — |
| El mensaje de una tarea se cierra (`settle` a `done`) y el agente no tiene nada `pending`/`running` | nada | una continuación para **su** próxima tarea accionable (no necesariamente la misma) |
| Termina un informe de recuperación (`recovery_of`) | nada | **no**: ver §5 (un `uncertain` sin revisar no es accionable); la persona decide con «Revisar interrupción» |
| La persona aprueba el alcance (`scope-approved`) | nada | una continuación por responsable con tareas accionables en esa raíz |

- **Quién decide**: el backend, con la definición de §2.3, en la sentencia del evento. El agente decide
  *cómo* seguir (ya tiene tablero, historial y la skill).
- **Doble despacho**: el `clientId` de la entrega ya es `wait:<task>:<kind>:<ref>:<outcome_sha>:<outcome>`
  y su repetición devuelve el mismo mensaje (`replayed`). Con `outcome_sha` = `v<versión de la tarea>`, cada
  versión de la tarea se despacha una sola vez. Además, el criterio 5 (nada en `activity[]`) se comprueba
  **en el INSERT de la entrega**, como hoy el presupuesto y la sesión (`WAIT_DELIVERY_GUARD`,
  `agents.ts:483-492`): si el agente ya tiene un mensaje de la tarea en cola, la continuación queda
  `held`, no duplicada. La exclusión entre sesiones del mismo agente es tema de I2 (#499).
- **Cómo se detiene**: lo heredado. `automation` del proyecto (`off`/`observe` ⇒ no se entrega;
  `observe` deja «se habría entregado a @x», útil para un piloto sin efectos) y la parada global de
  administración (`automation_stop`, `routes/admin.ts:134-157`). Hoy esos dos interruptores **solo**
  cortan entregas de esperas (`WAIT_DELIVERY_GUARD`, `agents.ts:483-485`): no frenan pedidos entre
  agentes ni claims, y no existe una pausa por agente (`acp_agents` no tiene esa columna; lo único es
  detener su sesión). Justamente por eso conviene que la continuación **sea** una entrega: queda bajo
  los dos interruptores sin tocarlos. **Se reutilizan tal cual; no hace falta un interruptor nuevo.**
- **Presupuesto**: la entrega ya cuenta un pedido de la tarea y de la raíz (`trg_task_request_counted`,
  `db.ts:1821-1829`). Agotado ⇒ `held` (`task-budget` / `goal-budget`) ⇒ Pendientes.
- **Ciclo sin progreso**: la regla de bucle actual (`loop`: ninguna de las últimas 3 entregas de la misma
  referencia a la misma tarea fue un éxito) se adapta: **3 continuaciones de la misma tarea sin un evento
  de progreso entre ellas** (`status`, `link` nuevo, `blocked`, `done` en `task_events`, o un commit
  enlazado) ⇒ `held` con `held_reason = 'loop'` ⇒ Pendientes. La tarea no se bloquea sola: la persona
  la ve en Pendientes y decide.
- **Costo**: una migración (un `kind` más en el CHECK, un trigger o un paso en `settle`), una consulta de
  «próxima accionable» con los índices de `derive`, el texto fijo de la entrega y tests de la regla.
  **ESTIMADO**: 2–3 días con tests.
- **Riesgos**: (1) una definición demasiado amplia arranca backlog; se mitiga con §2.3.1 y con un
  piloto en `observe`. (2) Gasto: cada continuación es un turno; se acota con §6. (3) Un `settle` muy
  frecuente: la consulta corre solo cuando el agente quedó sin cola.

### (a.1) A qué sesión o trabajo llega la continuación

**Hoy (VERIFICADO).** Una entrega va a la clave de sesión de la espera
(`context` + `conversation_id`, `externalWaits.ts:2387-2420`):

- Una espera de GitHub guarda el trabajo y la conversación del mensaje que la declaró. Vuelve al mismo
  trabajo, siempre que siga activo: la guarda del INSERT lo exige (`WAIT_DELIVERY_GUARD`,
  `agents.ts:483-492`). Si no, queda `held` (`work-inactive`).
- `task-deps` nace con `context = NULL` y la conversación de la tarea (`db.ts:1840-1843`). O sea, llega
  al **checkout principal**, en el tema donde nació la tarea, aunque la tarea tenga un trabajo enlazado.

**El problema.** Una continuación de una tarea de código entregada al checkout principal no se puede
ejecutar ahí: la regla del protocolo dice que lo que escribe va en un trabajo. El protocolo además le
dice al agente que, si el trabajo es para él, «pida que se lo encarguen» (`runner.mjs:116`). En el
código, en cambio, un agente **sí** puede crearse su propio trabajo: `POST /works` solo exige el mismo
proyecto y un mensaje en curso, no que el destinatario sea otro (`routes/acp.ts:710-719`). La
restricción es de instrucciones, no técnica.

**Alternativas:**

1. **Recomendada: el trabajo activo enlazado, si no la conversación de la tarea, y en ese caso que el
   agente pueda crearse su trabajo.**
   - Si la tarea tiene en `task_links` un `work` activo del responsable, la continuación va a ese
     trabajo (`w:<id>`). Si hay más de uno, va al más reciente.
   - Si no tiene, va a `c:<conversación de la tarea>` (el checkout principal), como `task-deps`. El
     texto fijo dice: «si esta tarea escribe en el repo, creá tu trabajo (`st work new @vos <id>`),
     enlazalo (`st task link <n> work <id>`) y seguí ahí con `st send @vos --work <id> --task <n>`».
   - Requiere cambiar una línea del protocolo: «crearte un trabajo para una tarea tuya bajo un alcance
     aprobado está permitido».
   - Costo: una subconsulta en el INSERT de la continuación, el texto y la línea del protocolo.
   - **Corrección para `task-deps`**: debería usar la misma regla (hoy ignora el trabajo enlazado). Se
     suma a B4.
2. **«Tiene un trabajo activo enlazado» como condición de «accionable».** Las tareas que no escriben
   (investigación sin código, revisión, coordinación) nunca serían accionables, salvo con un dato nuevo
   «necesita trabajo». Y una tarea de código recién aprobada tampoco lo sería hasta que alguien le cree
   el trabajo: es el mismo despacho manual que se quiere evitar. **No recomendada.**
3. **El backend crea el trabajo en el evento**, con lo que ya hace `POST /works`. Implica decidir
   nombre y base, crear un worktree (disco, el tope de trabajos) por una continuación que tal vez no lo
   necesite, y un estado más que limpiar si el agente la descarta. **No recomendada**: el agente sabe
   mejor si la tarea escribe, y crearse el trabajo le cuesta un comando.

La exclusión «una tarea ↔ una ejecución» entre sesiones del mismo agente (dos trabajos para la misma
tarea, o el checkout principal y un trabajo a la vez) es de I2 (#499). La regla 1 la ayuda: con un
trabajo enlazado, la continuación siempre cae en la misma clave, así que el claim la serializa.

**Criterio de aceptación**: con un trabajo activo del responsable enlazado a la tarea, la continuación
llega con `context = <trabajo>`. Sin trabajo, llega en la conversación de la tarea con el texto que
indica cómo crearlo. Con el trabajo cerrado entre el evento y la entrega, queda `held`
(`work-inactive`).

### (a.2) Qué eventos disparan la continuación, incluido el paso a `review`

Hay dos formas de mirar los eventos, y se pueden unificar en una sola regla:

- **E1. La tarea pasa a ser accionable para su responsable.** Se crea, se asigna o se reabre bajo un
  alcance aprobado; se cierra o se quita (B3) su última `dep`; se desbloquea; se aprueba el alcance de
  su raíz o de su historia. Si el responsable **ya tiene algo `pending` o `running`**, no se escribe
  nada: ni fila, ni `held`, ni Pendientes. Su próximo `settle` (E2) la va a encontrar. Así, un
  coordinador que crea diez tareas no produce diez mensajes: produce uno, o ninguno si el agente
  está ocupado.
- **E2. El agente queda sin nada en cola** (el `settle` de su último mensaje): recibe una continuación
  para su próxima tarea accionable, por prioridad y antigüedad.
- **E3. Una tarea pasa a `review` con un revisor que es agente del proyecto**: recibe una entrega «revisá
  #N (versión v)», con la misma guarda, la misma clave por versión, el mismo presupuesto (cuenta en la
  tarea y en la raíz) y en la conversación de la tarea (un revisor no necesita trabajo).

**Costo de E3 frente a hoy (VERIFICADO el mecanismo, ESTIMADO el conteo).** Hoy la skill exige que el
responsable le pida la revisión al revisor (`st send @qa --task <id>`). Eso es un pedido (un turno del
revisor y uno del presupuesto) y, como es un pedido y no un aviso, su respuesta automática despierta otra
vez al responsable: **dos turnos por revisión**. Con E3 es **uno**, porque la entrega es de `system` y
no genera respuesta (el trigger exige que quien envía sea un agente, `db.ts:2449-2458`). Además, la
revisión deja de depender de que el responsable se acuerde: en la 5.5, @architect tuvo seis tareas en
`review` sin cerrar tras R39 (#7530). **Recomendado**, con un cambio en la skill para que no haya doble
pedido: «el paso a `review` ya le avisa al revisor; mandale un pedido solo si tenés que decirle algo
que no está en la tarea».

**Los simétricos:**

| Evento | ¿Entrega? | Por qué |
|---|---|---|
| `review` → revisor agente | **Sí** (E3) | es el tiempo muerto medido; reemplaza un pedido manual y ahorra un turno |
| `review` con revisor = la persona o sin revisor | **No** | ya está en Pendientes («espera tu aprobación», `GET /tasks/summary` → `awaitingOwner`) |
| `done` → al responsable | **No** | `done` lo cierra; lo que sigue le llega por E2 (su próxima tarea) o por E1 a quien dependía de esta |
| Reapertura o vuelta a `doing` por el revisor → al responsable | **Sí, pero es E1**: la tarea vuelve a ser accionable para él | no hace falta un evento aparte. Un defecto, según la skill, es un bug bajo la tarea asignado al responsable: también entra por E1 |
| `review` → `doing` por el propio responsable | **No** | lo hizo él, en un turno propio |

**Criterio de aceptación**: el paso a `review` de una tarea autorizada con revisor agente produce una
entrega al revisor y solo una por versión; con revisor = la persona, ninguna; la entrega no genera
respuesta al responsable.

### (b) El runner, al quedar ocioso, pide «la próxima tarea accionable»

- El claim vacío (cada 20 s por slot) evaluaría la definición y fabricaría un mensaje. **Es un reloj
  disfrazado**: se evalúa por tiempo, no por un cambio. Con 24 slots (19.08) son 72 evaluaciones por
  minuto que casi siempre no encuentran nada, y el día que una encuentra algo, varios slots del mismo
  agente compiten por crearla (hace falta la misma clave de idempotencia de (a)).
- Mezcla dos responsabilidades en el claim, que hoy es una sola sentencia condicional con un contrato
  delicado (#344, `waitReason.ts` debe espejarlo: invariante del CLAUDE.md).
- No hereda nada de lo que (a) hereda (modo del proyecto, `held`, Pendientes, bucle).
- **No recomendado.**

### (c) Solo instrucciones (`st task next` + PROTOCOL «antes de terminar mirá tu próxima tarea»)

- Barato (un comando de lectura y una línea en el protocolo) y útil **dentro** de un turno: alarga el
  turno en vez de cortarlo.
- Pero **no resuelve el hallazgo**: un agente sin turno no lee instrucciones. Tampoco cubre el después
  de un reinicio, un deploy o una espera que se canceló. Y le deja la decisión de autorización al modelo,
  que es justo lo que el owner no quiere.
- Riesgo de gasto: el modelo encadena tareas dentro del mismo turno sin pasar por presupuesto ni por
  Pendientes.
- **Útil como complemento de (a)**: `st task next` (solo lectura, con la misma definición de §2.3) para
  que el agente que recibe una continuación vea qué le toca y por qué.

### Recomendación

**(a)**, apoyada en el mecanismo `task-deps` existente, con los eventos de (a.2) (E1: la tarea pasa a
ser accionable; E2: el agente queda sin cola; E3: `review` al revisor agente), entregada en el trabajo
enlazado o en la conversación de la tarea (a.1), y `st task next` de solo lectura. Lo que se reutiliza: esperas
internas, entrega, `clientId`, modos, parada global, presupuestos, `held`, Pendientes, regla de bucle. Lo
que no se agrega: reloj, heartbeat, orquestador, estado nuevo de tarea.

**Criterios de aceptación comprobables** (para la especificación de 6B):

1. Una tarea asignada en `todo` bajo una raíz **sin** `scope-approved` no produce ningún mensaje, en
   ningún modo (test de integración con SQLite real).
2. Con `scope-approved`, el `settle` del último mensaje de @x produce **una** continuación para su
   próxima tarea accionable; repetir el `settle` (reintento del runner, #344) no produce otra.
3. En `observe`, la continuación queda `suppressed` con «se habría entregado a @x»; con
   `automation_stop`, `stopped`.
4. Con la tarea agotada en presupuesto, la continuación queda `held` y aparece en Pendientes.
5. Tres continuaciones de la misma tarea sin un evento de progreso ⇒ la cuarta queda `held` (`loop`).
6. Una tarea con un `uncertain` sin revisar, una pregunta abierta o una espera abierta no recibe
   continuación.

---

## 4. Hallazgo 2 — tiempo muerto tras un evento externo

### 4.1 Lo que se esperaba y por qué nadie despertó (VERIFICADO salvo donde se indica)

Los ids y las horas de los casos los aportó @architect (#7530), de los mensajes que llegaron a su
sesión. Mis propios mensajes los confirman donde se cruzan. **Corrección al informe de 5.5**: el hueco
de ≈ 3 h fue tras **R39**, no tras R41.

**Caso 1 — ≈ 2 h 50 min después del deploy de R39 (2026-12-10/11).**

| Hora (UTC) | Mensaje | Qué |
|---|---|---|
| 12-10 21:11 | #6665 (@qa) | se frena a @developer y @designer para la ventana de deploy |
| 12-10 21:25 | #6668 (@qa) | preflight OK al primer intento |
| 12-10 22:49 | #6733 (@qa) | R39 terminado: deploy 22:32:30Z, `verify` y `acceptance` OK |
| ≈ 12-10 22:50 | #6734–#6736 (@architect) | **avisos** de prioridades a los tres agentes, no pedidos en un trabajo (hora exacta sin verificar) |
| 12-10 23:47 | #6755 (owner) | último mensaje antes del hueco |
| 12-11 02:34 | #6757 (owner) | primero después del hueco |
| 12-11 02:37 | #6758 (owner) | «¿por qué no siguen trabajando? ¿esperan algo?» |
| 12-11 02:42 | #6766 en adelante | actividad normal, tras un nuevo despacho de @architect |

- **Qué se esperaba**: nada externo. El deploy había terminado bien. Cada agente leyó su aviso, terminó
  el turno y quedó sin pedido abierto; @architect tenía además tareas en `review` sin cerrar.
- **Por qué nadie despertó**: es el hallazgo 1 en estado puro. Un aviso no despierta a nadie después de
  trabajarse (`notice = 0` en el trigger de respuesta, `db.ts:2449-2458`; skill `coordinar`: «un aviso de
  prioridades no pone a nadie a trabajar»). Una tarea en `review` tampoco le avisa al revisor (§1.2), y
  el fin del deploy no es un evento. **Tipo**: scheduling + instrucciones (se mandaron avisos donde
  hacían falta pedidos). No es un evento externo que se perdió.
- **`st wait deploy`**: no hay ninguna espera de deploy en los mensajes de @architect de ese tramo; si
  alguien la declaró, no está verificado. Igual no habría alcanzado: la espera despierta a quien la
  declaró, una vez, y R39 ya había terminado bien.
- **Puerta BUSY**: en R39 no obligó a cancelar nada. La cancelación y el reenvío a mano de una docena de
  pedidos fue en R38 (#1067 c.7590394895).

**R41 (2026-12-14) no tuvo ese hueco después; lo tuvo durante.** Preflight OK en #7301 (15:34Z), backup
listo en #7303 (16:43Z), deploy 17:39:44Z, `verify` 80/81 con la cadena cortada (#454 del kit,
REGRESSIONS 19.08), aviso de producción en #7307 (18:08Z), y la actividad siguió enseguida (#7311,
#7312; a mí me llegó #7313 a las 18:12Z). Son ≈ 2 h 30 min con el equipo quieto **por diseño del
gate**, no por falta de despertador: eso es el hallazgo 7, que trata I3 (#500).

**Caso 2 — ≈ 62 h: el pedido de deploy de R41 que venció (2026-12-12 → 12-14).**

| Hora (UTC) | Mensaje | Qué |
|---|---|---|
| 12-12 00:56 | #7295 (@qa) | R41 propuesto; el pedido de st-ops vence a las 24 h (`REQUEST_TTL`) |
| 12-13 00:56 | — | el pedido vence sin aprobación; no corrió ni el preflight |
| 12-14 15:11 | #7296 (owner) | «¿cómo venimos?», primer mensaje después del hueco |
| 12-14 15:12 | #7298 (@qa) | confirma que venció y que producción sigue en R40 |
| 12-14 15:33 | #7299 (owner) | pide retomar el deploy |
| 12-14 15:34 | #7301 (@qa) | pedido nuevo, preflight OK |

- **Qué se esperaba**: una **aprobación humana** (el código `OK rNN-<sha7>` del owner y la confirmación
  de que los agentes estaban quietos), no un evento técnico. Según #7298, a @qa no le llegó ninguna de
  las dos.
- **Qué ocurrió sin que nadie despertara**: el **vencimiento** del pedido. Vive en st-ops, fuera del
  backend: no hay una espera con id, ni un ítem en Pendientes, ni un recordatorio.
- **Mis mensajes lo confirman**: entre #7286 (12-11 23:27Z) y #7313 (12-14 18:12Z) no tuve ningún
  turno (§1.3).
- **Tipo**: coordinación + operación. Es «una aprobación pendiente de la persona que no está en ninguna
  superficie, y un vencimiento que nadie recibe», más que «un evento externo que no despierta». Lo que
  falta es que la aprobación pendiente sea visible donde la persona mira (Pendientes, como una pregunta
  de alcance), y que el vencimiento sea un resultado que alguien recibe. Las dos cosas son del flujo de
  deploy: I3 (#500, hallazgos 3, 7, 8, 12).

**Otro «2 días»** que circula, de la medición de la Etapa 5 («eventos que nadie retomó: 1, quedó 2
días», en los 7 días previos a R36), es un caso distinto. No tiene ids: **no verificado**.

**Qué hicieron los agentes durante los dos huecos** lo mide @qa en I3 (#500); acá no se repite.

### 4.1b Lo que el código dice del después de un deploy (VERIFICADO)

- **El operador no tiene quién lo despierte.** El paso 3 del deploy termina el turno del operador
  («el deploy reinicia el backend») y el paso 4 dice que informa «en su próximo mensaje, o cuando el
  owner pregunte» (`ops/st-ops/README.md:196-203`). La cadena `verify` → `acceptance` corre sola en el
  host, pero su resultado no es un evento del sistema: queda en un archivo de st-ops. Si la cadena se
  para (en R41 se paró en `verify`), nadie se entera hasta que la persona pregunta. Además, el operador
  no es un agente del sistema (hallazgo 3; lo trata I3, #500).
- **`st wait deploy` existía**: el tipo llegó a `main` el 2026-12-08 (#1046) y se evalúa contra
  `ST_BUILD_SHA` desde R-5C (#1049); las fuentes `server`/`github` son de R39 (#1110, #338, v49). R41 es v51 y en este proyecto funciona con la fuente `server`:
  mis esperas #227 y #236 la usaron. Con `server`, la espera se cumple cuando **este backend** corre el
  sha o un descendiente, y se lee **una vez por proceso** (`externalWaits.ts:2207-2235`; el conjunto
  `deployRead`, `externalWaits.ts:1961-1962`). Tras el reinicio, el lector la evalúa en su primera ronda,
  que es 60 s después del arranque (no hay ronda inmediata) y entrega en `active`. Sirve para «despertame
  cuando corra mi commit», pero:
  - **no cubre a quien no la declaró**: los agentes que estaban quietos por el gate del deploy no tenían
    una espera abierta;
  - **no dice si el deploy terminó bien** (`verify`/`acceptance`): solo qué build corre;
  - **no sirve para un commit de solo frontend.** El frontend se publica en Cloudflare Pages, no en el
    backend. Mi espera #227 (`deploy` de `f7198c4d`, PR #1176 de frontend) observó
    `{running: 8e38bf6, compare: behind}` y habría quedado abierta hasta vencer a las 24 h, porque el
    backend no se vuelve a desplegar por un cambio de frontend. Se canceló sola al cerrarse la tarea #467.
    Candidato a bug B1 (instrucción o validación).
- **El gate del deploy obliga a vaciar lo pendiente, y nadie lo vuelve a despachar.** El gate vive en el
  kit, fuera del repo (`ops/README.md:15-22`); lo que el repo documenta es que un mensaje abierto lo pone
  en BUSY, con a lo sumo 3 intentos cada 5 minutos (`ops/st-ops/README.md:186-189`, `209-213`). Nada en
  el repo cancela ni redespacha mensajes por un deploy. En el laboratorio, la copia de producción traía
  4 `pending` y 4 `running`, que se cancelaron a mano antes de correr (REGRESSIONS 19.08: «corrió con 0»). Un mensaje cancelado es terminal: no se reencola, no está en
  ninguna bandeja y a quien lo pidió le llega un `unfinished:cancelled` que le dice que **no lo repita**
  (ACP_AGENTS §3a). Ese es el diseño correcto para la integridad, pero deja el trabajo detenido hasta que
  la persona lo vuelva a pedir. En producción pasó en R38: una docena de pedidos se cancelaron y se
  reenviaron a mano (#1067 c.7590394895); en R39 y R41 el preflight pasó sin cancelar nada (#7530).

### 4.2 Qué pasa con esperas y mensajes cuando se reinicia el backend (VERIFICADO)

| Qué | Qué pasa | Dónde |
|---|---|---|
| Mensaje `pending` | sigue `pending` (es una fila); corre cuando un runner vuelva a reclamar | ACP_AGENTS §3 |
| Mensaje `running` | **sigue y termina una vez**: el runner vive en el contenedor de sesión y reintenta hasta que vuelve el backend. Solo un runner muerto deja `uncertain` | REGRESSIONS 19.09 (PASS con Docker real); `runner.mjs` (resultado reenviado con el mismo `attempt`) |
| Espera abierta | persiste. El lector arranca después de migrar (`index.ts:474`) y la primera ronda es tras `ACP_WAIT_POLL_MS` (60 s). El ETag en memoria se pierde (cuesta cuota, no corrección) | `externalWaits.ts:1971-2011` |
| Resultado cumplido sin entregar | se reintenta en cada ronda; una entrega cortada a mitad se repite con el mismo `clientId` (no duplica) | `externalWaits.ts:2365-2369`, `2401` |
| `deploy` con fuente `server` | se evalúa una vez en el proceso nuevo, que es justo el del deploy | `externalWaits.ts:2207-2235` |
| Runner que esperaba en el claim | recibe una respuesta vacía al apagarse el backend y reintenta | ACP_AGENTS §9 |

**Causa raíz** (scheduling + operación): el sistema solo convierte en un turno lo que es una fila con un
destinatario, y el fin de un deploy, el fin de una cadena de `verify` o «ya pueden seguir» no lo son.
`st wait deploy` cubre el caso de un agente que espera un commit propio del backend, y nada más.

**Alternativas**:

0. **Para el caso 1 basta (a), sin nada más**: cada aviso de prioridades que se trabajó cierra con un
   `settle` que deja al agente sin cola, y en ese momento (a) le encola su próxima tarea accionable.
   Para eso, las tareas tienen que estar bajo una raíz con `scope-approved` (§2.3).
1. **Recomendada para el después de un deploy**: la continuación de (a) cubre el «después» sin un evento de deploy nuevo. Al terminar
   la ventana de deploy, la persona (o el operador) apaga y vuelve a encender `automation`. Nada se
   reentrega en el regreso (por diseño: sin avalancha), pero cada agente con una tarea accionable y sin
   cola recibe **una** continuación en el primer `settle` o aprobación. **Hueco**: un agente que no tiene
   ningún `settle` por delante (quedó vacío por el gate) no recibe nada. Para ese caso, un único evento
   operativo: «**fin de la parada global**» (`POST /admin/automation/resume`, `routes/admin.ts`) dispara
   una continuación por agente con trabajo accionable. Es la parada que ya existe, usada como ventana del
   deploy. ESTIMADO: medio día sobre (a).
2. Que el operador (o el kit) declare la espera de su propio deploy y que el resultado de la cadena sea
   un evento: es materia de I3 (#500, hallazgos 3, 7, 8).
3. Para el frontend: `st wait deploy` con la fuente `github` y el environment de Pages, si Pages publica
   Deployments en GitHub (sin verificar), o `st wait run <id>` del workflow que publica. Como mínimo, una
   advertencia en la skill (B1).

**Criterio de aceptación**: tras `automation/resume`, cada agente con una tarea accionable y sin nada en
cola recibe exactamente una continuación; los que no tienen ninguna, ninguna; una segunda reanudación sin
cambios no produce otra (misma clave).

---

## 5. Recuperación tras fallos

| Fallo | Qué garantiza hoy | Dónde | ¿La continuación automática podría repetir algo incierto? |
|---|---|---|---|
| Reinicio del backend | `pending` intactos; `running` termina una vez: no hay reconciliación al arrancar, el runner reintenta cada 2 s hasta que el backend contesta y entonces envía su resultado (`runner.mjs:317-342`); esperas persisten | §4.2 | No, si (a) solo dispara en eventos que no se repiten al reiniciar (las claves son por versión de la tarea) |
| Reinicio del runner o del adaptador | el mensaje en curso queda `uncertain` (`{abandoned}` en su log); un solo informe `[st-recovery]` de solo lectura, en su sesión, que pide «no repitas automáticamente comandos ni operaciones que puedan haber tenido efectos»; un informe cortado no genera otro | `runner.mjs:1182-1229`, `agents.ts:1568-1592` | **Sí, si la tarea siguiera siendo accionable**: la continuación pediría «seguí» justo sobre lo incierto. Por eso §2.3.5: un `uncertain` sin revisar excluye la tarea |
| Caída del proveedor o error del prompt | un error tras empezar el turno ⇒ `abandon` ⇒ `uncertain` + informe; `-32002` antes del turno ⇒ vuelve a `pending` una vez | `runner.mjs:1056-1085` | Igual que arriba. ESTIMADO, sin verificar: un error del proveedor que el adaptador devuelve como texto con `end_turn` cierra el mensaje `done` sin marca; la regla de bucle de (a) lo acota |
| Compactación del contexto | nada específico en el runner; la sesión ACP sigue (es del adaptador) | — | No repite nada por sí sola; puede **olvidar** qué se hizo. Eso es memoria/contexto (6D–6E), no scheduling |
| `running` huérfano (runner muerto sin reinicio) | el watchdog (cada 30 s) relanza solo un loop **probado** muerto y solo con el contenedor corriendo; el que vuelve se encuentra el `running` y lo trata como una interrupción. Con el contenedor detenido, el mensaje **queda `running` indefinidamente** y ocupa su lugar en los topes: no hay vencimiento ni barrido (`agents.ts:2601-2661`, retorno en `2637`). Un runner vivo pero trabado no se detecta | ACP_AGENTS §9 (watchdog) | No: mientras está `running`, la tarea tiene `activity[].running` y no es accionable |
| `requeue` | solo la persona (`ownerOnly`) | `routes/acp.ts:1209-1216` | La continuación nunca reencola: crea un mensaje nuevo que dice «seguí con #N», no «repetí #M» |

**Regla propuesta, comprobable**: una tarea con `activity[].kind = 'uncertain'` (sin revisar) **no es
accionable**. Se libera cuando la persona la marca revisada o la reencola. Así la continuación automática
nunca decide por sí sola sobre algo de resultado incierto; la recuperación sigue siendo la de hoy: un
informe y la decisión de la persona.

---

## 6. Hallazgo 11 — tope agregado

### 6.1 Topes vigentes (VERIFICADO)

| Tope | Valor | Dónde se fija | Qué cuenta | Quién lo amplía |
|---|---|---|---|---|
| Por tarea | 40 | `ACP_TASK_BUDGET` (`agents.ts:85`) | pedidos de agente con `task_id`, **avisos incluidos** (son `kind = 'request'`), y entregas de esperas (`trg_task_request_counted`, `db.ts:1821-1829`), en el mismo INSERT (`agents.ts:1171-1174`); no las respuestas, los `unfinished:*`, los informes de recuperación ni los mensajes de la persona | la persona (`POST /tasks/:id/budget`, `tasks.ts:2063`) |
| Por objetivo (raíz) | 150 | `ACP_GOAL_BUDGET` (`agents.ts:84`) | lo mismo, sumado en la raíz | la persona; puede crear una raíz con `budgetLimit` |
| Por cadena (`root_id`) | 40 | `ACP_MAX_CHAIN` (`agents.ts:83`) | se comprueba **solo** para un pedido sin tarea, con una lectura previa al INSERT (`routes/acp.ts:584-588`), y cuenta todos los pedidos bajo la raíz (`agents.ts:1472-1477`). Un pedido con `--task` lo saltea, y un agente puede elegir cualquier tarea visible de su proyecto (`routes/acp.ts:509-518`) | un mensaje nuevo de la persona empieza otra cadena (`routes/acp.ts:575`) |
| Profundidad | 6 | `ACP_MAX_DEPTH` (`agents.ts:81`, `549`) | anidamiento de pedidos | no se amplía |
| Concurrencia | `max_concurrency` 1–4 por agente; `ACP_MAX_RUNNING` 6 por backend | `agents.ts:82` | ejecuciones simultáneas | la persona |

### 6.2 El hueco (VERIFICADO)

Un agente crea una raíz sin `goal: true` y sin `parentId` y la raíz nace con `budgetLimit =
goalBudget` (150), sin `origin_key` y sin límite de cuántas puede crear (`tasks.ts:640-660`; solo
`goal: true` exige el mensaje en curso para calcular el origen, `tasks.ts:663-669`). Cada raíz nueva
estrena 150 pedidos; cada tarea, 40. Mover un subárbol a «sin padre» también crea una raíz con
150 (`tasks.ts:1477`): arrastra el consumo del subárbol, pero **se lo resta a la raíz vieja**
(`tasks.ts:1489`), que recupera ese margen; el total disponible crece en 150. No hay tope por agente, por owner ni por
ventana de tiempo, y `POST /messages` y `POST /tasks` no tienen limitador de frecuencia (los `rateLimit`
de `routes/acp.ts` cubren otras rutas). 0 incidentes observados (#1067 c.7714971517 §6, fila 11). Hoy el hueco lo acotan las cadenas:
sin la persona, cada cadena tiene 40 rondas y no se renueva. **La continuación automática rompe ese
límite**: cada continuación es un mensaje de `system`, no de un agente, y su cadena no viene de la
persona. Por eso la protección tiene que estar antes que la continuidad.

### 6.3 Protección mínima (recomendada)

1. **La continuación solo existe bajo una raíz con `scope-approved`** (§2.3.1). Una raíz que creó un
   agente sola no tiene alcance aprobado, así que no se continúa sola. Con eso, el hueco de §6.2 deja
   de convertirse en ejecuciones autónomas. No hace falta prohibir que un agente cree raíces (lo
   necesita para un objetivo).
2. **Un tope por agente y día de continuaciones** (`ACP_MAX_CONTINUATIONS`, ESTIMADO 20/día), comprobado
   en el INSERT de la entrega como el presupuesto. Pasado ⇒ `held` con un motivo nuevo
   (`agent-daily-cap`) ⇒ Pendientes. Es un `COUNT` por `idx` sobre `external_waits` del agente con
   `kind = 'continue'` y `closed_at` en las últimas 24 h. Cuenta continuaciones, no pedidos ni tokens:
   nada de optimización económica.
3. **Interruptor**: no hace falta uno nuevo. «Pausar automatización» ya existe por proyecto
   (`automation`: `off`/`observe`) y global (`automation_stop`, admin). Solo hay que decir en la UI
   (6G) que también pausa las continuaciones.

**Criterios**: una raíz creada por un agente nunca recibe continuaciones; la continuación número 21 del
día de un agente queda `held` y aparece en Pendientes; `automation_stop` corta la siguiente entrega.

**Alternativa descartada**: un tope de pedidos por agente y ventana de tiempo para **todo** (no solo las
continuaciones). Cortaría también el trabajo que la persona pidió en el momento y obligaría a elegir un
número sin datos. Si hiciera falta, `db:baseline` ya mide pedidos por agente y por objetivo para elegirlo.

---

## 7. Candidatos a bug y lo que no conviene hacer

### Candidatos a bug (no se arreglaron acá)

B1–B3 ya están abiertos como bugs de la historia 6B (#504–#506). B4 se resuelve en la especificación, B5 espera a #499 y B6 es de #500.

| # | Qué | Evidencia | Tipo |
|---|---|---|---|
| B1 (#504) | `st wait deploy <sha>` con la fuente `server` acepta un commit que no toca el backend (por ejemplo, de solo frontend) y no se cumple hasta el próximo release de backend: vence a las 24 h y queda en Pendientes. La skill no lo advierte | espera #227 (`observed: {running: 8e38bf6, compare: behind}`), `externalWaits.ts:2207-2235`, `coordinar` §4 | instrucciones (o validación al declarar) |
| B2 (#505) | La primera ronda del lector de esperas tras el arranque llega a los 60 s: un `deploy` (y todo resultado ya cumplido) tarda un minuto de más tras cada reinicio | `externalWaits.ts:1971-1975` (`setInterval` sin una ronda inicial) | defecto menor |
| B3 (#506) | Quitar (`unlink`) la última `dep` abierta de una tarea no dispara el aviso `task-deps`; solo lo hace un cambio de `status` de la dependencia | `db.ts:1835-1858` (`AFTER UPDATE OF status ON tasks`) | defecto, o regla que hay que documentar |
| B4 | `task-deps` despierta al responsable aunque la tarea no tenga el alcance aprobado (por ejemplo, una tarea de backlog con una `dep`). Hoy es menor (el aviso dice que no es una instrucción), pero con la definición de §2.3 debería seguir la misma regla | `db.ts:1835-1858` | regla que hay que alinear en 6B; además, que entregue en el trabajo enlazado (§3 a.1) |
| B5 | Un mensaje `running` de un agente cuyo contenedor está detenido queda `running` sin plazo y ocupa su lugar en `ACP_MAX_RUNNING`; para la continuación, esa tarea nunca vuelve a ser accionable hasta que alguien arranque la sesión | `agents.ts:2601-2661` (retorno en `2637`) | defecto o límite conocido; se cruza con I2 (#499) |
| B6 | El fin de una cadena `verify`/`acceptance` del kit no es un evento del sistema: si se corta, nadie se entera hasta que la persona pregunta | `ops/st-ops/README.md:196-203` | operación; corresponde a I3 (#500) |

### Lo que no conviene hacer

- **Despertar por reloj** (un barrido cada N minutos o la alternativa (b)): gasta turnos en verificar que
  no hay nada, y el owner lo excluyó.
- **Tratar «asignada + `todo`» como autorización**: arrancaría hoy el backlog de la 5.5 y las historias
  6B–6F (§2.2).
- **Reencolar o repetir automáticamente un `uncertain`**, o continuar una tarea con uno sin revisar
  (§5).
- **Un estado nuevo de tarea** («autorizada», «lista»): se deriva; un estado declarado más es otra cosa
  que se contradice con lo que corre (ya pasa con `done`: `contradiction`).
- **Reentregar al reanudar** lo que se suprimió en `observe` u `off`: el diseño de 5C lo evita a propósito
  (sin avalancha).
- **Que la memoria decida qué hacer**: la memoria (6E) puede dar contexto al agente que recibe la
  continuación, pero la autorización sale del tablero y de la persona.
- **Un agente Manager que reparta trabajo**: (a) es una consulta y un INSERT dentro del mismo backend.
- **Un tope económico (tokens o dinero)**: fuera de alcance; el tope es de continuaciones.

---

## 8. Dependencias y orden sugerido

1. 6B empieza por §6.3 (raíz con `scope-approved` + tope diario) y la definición de §2.3, con `st task next`
   de solo lectura. Se puede probar en `observe` sin efectos.
2. Después, la continuación (a) sobre el `settle` y sobre `scope-approved`, y el evento de
   `automation/resume` (§4.1, alternativa 1).
3. La exclusión «una tarea ↔ una ejecución» entre sesiones del mismo agente es de I2 (#499). (a) la
   necesita para no correr la misma tarea en dos slots: el criterio 5 de §2.3 la cubre para lo que pasa
   **por la cola**, no para un trabajo que el agente empezó en otra sesión sin enlazar la tarea.
4. Que el operador sea un agente del sistema y que la cadena del deploy emita su resultado es de I3 (#500).

## 9. Verificado y estimado

- **Verificado** (código de `main` `bf71a34b`, tablero y mensajes propios): todo §1.1–1.2, §2.1–2.2, §4.2,
  §5 (salvo lo marcado), §6.1–6.2, B1–B4, las horas de R41 tomadas de REGRESSIONS y los mensajes
  #7190, #7275, #7276, #7286 y #7313.
- **Estimado**: costos (2–3 días para (a), medio día para la reanudación), el tope de 20 continuaciones
  por día, que un error del proveedor devuelto como texto cierre `done`, y que la puerta BUSY vacíe colas
  en producción como en el laboratorio.
- **Aportado por @architect (#7530)**: los ids y las horas de los dos casos del hallazgo 2 (§4.1),
  según su sesión. Sin verificar: la hora exacta de #6734–#6736, qué hicieron los demás agentes durante
  los huecos (lo mide I3, #500), si alguien declaró `st wait deploy` en R39, y el «2 días» de la medición
  de la Etapa 5.
