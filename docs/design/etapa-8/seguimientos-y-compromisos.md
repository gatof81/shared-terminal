# Etapa 8 · 8D·prep — Seguimientos por condición, compromisos con fecha y memoria de la actividad de la persona

Diseño de la tarea #933 (épica #863), para 8D. No bloquea 8B y no se implementa nada. Continúa 8A·2
(`inv-sincronizacion-proactividad.md`, de acá en más **SP**). Lo que ya está medido allí se cita y no se repite.
Fue solo lectura de código, más un laboratorio de planes de consulta con el esquema real migrado sobre una base
vacía (`experiments/e8-seguimientos/plan.ts`, sin datos). Base: `main` en `eac9a450`.

**Convención** (la de SP). **[M]** medido, con la evidencia al lado. **[V]** verificado en código
(`archivo:línea`, relativo a `backend/src/`). **[H]** hipótesis. **[R]** recomendación. Ejemplos ficticios
(«Proyecto A», «@arquitecto-a», tarea #42).

**Qué doy por decidido o propuesto.** Requisitos: el texto literal de la persona (#9605 §4.1, §4.2), en
el conocimiento k63. P1, P11, P12 y P16 aprobadas. P1: las conversaciones del Manager viven en un **espacio
personal oculto**, que es una fila de `projects` marcada (informe 8A·5 §3). La lista de proyectos autorizados
`manager_projects` es de 8A·4 §3.1 y entra en 8B. La espera por hora `at` es de SP §4.3 y entra en 8D. La
consulta `st changes` es de SP §2.1 y entra en 8B.

---

## 0. Resumen

1. **Un seguimiento es una espera más, con un tipo nuevo que observa una tarea.** Hoy ninguna espera observa
   el tablero para un agente cualquiera. `task-deps` y las continuaciones lo hacen, pero solo para el
   responsable de una tarea del mismo proyecto. Hacen falta tres tipos internos: `task-done`, `task-review`
   y `task-person`. Los cierra el backend con un trigger en la misma sentencia que escribe el hecho, como
   `trg_task_deps_met`, sin sondeo y sin LLM. Se entregan por el camino que ya existe. **[V][R]**
2. **La tarea observada va en `ref`, nunca en `task_id`.** Si fuera en `task_id`, el trigger que cancela
   las esperas de una tarea terminada cancelaría el seguimiento en lugar de cumplirlo. Además, la guarda de
   entrega lo rechazaría y la entrega gastaría el presupuesto de una tarea de otro proyecto. **[V]**
3. **Hay dos formas de entrega y se eligen al declarar.** Un «avisame» es un push a la persona y no gasta
   ningún turno. Un «resumí» o un «explicame» entrega un mensaje al Manager y cuenta para su tope diario.
   El aviso de «la épica X terminó» ya existe para toda épica (`push.ts:180`). **[V][R]**
4. **Compromisos con fecha: la espera `at` de SP con un texto, y nada más** (opción a). Completar es
   cancelar con el motivo `completed`, aplazar es cancelar y declarar otra, y la persona ya puede cancelar
   una espera (`routes/acp.ts:1182`). Las tareas en el espacio personal serían el segundo sistema de tareas
   que se pidió evitar. El conocimiento no tiene fecha ni disparo. **[V][R]**
5. **La actividad de la persona está casi toda en la base**: sus mensajes, sus respuestas, lo que cerró, lo
   que aprobó y su conocimiento. Sale con `st changes --actor persona` en una sola llamada. **No están** el
   GO de un deploy (vive en el kit de VM100; en la base es solo texto), los cambios de modo de un proyecto
   (no tienen historial) ni lo que es «una idea» (eso es interpretación). Lo que solo se dice conversando
   se registra en el momento: con fecha va a `at`, sin fecha a la memoria nativa, una decisión personal al
   conocimiento del espacio personal y una sobre un proyecto al conocimiento de ese proyecto. **[V][M][R]**

---

## 1. Seguimientos por condición explícita

### 1.1 Las piezas que ya existen [V]

| Pieza | Dónde | Qué aporta | Qué le falta para un seguimiento del Manager |
|---|---|---|---|
| Esperas declaradas (`st wait`) | `acp/externalWaits.ts:522-610` | Fila, estado open→met/expired/cancelled, entrega una vez, cancelación, lista, registro | Solo tipos de GitHub (`:181`). Exige un proyecto con repo (`:546`) |
| Espera interna nacida en un trigger (`task-deps`) | `db.ts:2231` | **El patrón a copiar:** el hecho y la espera cumplida se escriben en la misma sentencia, y la entrega es la de siempre | Va solo al responsable de la tarea desbloqueada, dentro de su proyecto |
| Continuaciones E1–E4 | `acp/continuationEngine.ts:1-29` | Disparo por evento, tope diario de 24 h móviles (`externalWaits.ts:2795`), corte de bucle | Solo para agentes del proyecto de la tarea (SP §6.1) |
| Cierre en la misma sentencia | `trg_external_waits_task_done` (`db.ts:2102`), `…_project_archived` (`:2116`) y otros | Cancela las esperas de lo que se cierra | Miran `task_id` y el proyecto **de la espera**, no lo observado |
| Guarda de la entrega | `WAIT_DELIVERY_GUARD` (`acp/agents.ts:526-535`) | Proyecto `active`, servidor sin parada, sesión viva, tema vivo; con `task_id`, la tarea **no** `done` (`:533`) | Comprueba el proyecto del destinatario, no el observado |
| Push | `acp/push.ts`; tipos en `pushKinds.ts:13` | Pregunta abierta, ejecución interrumpida, resultado retenido y **épica terminada** si no la cerró la persona (`:180`) | No avisa de una tarea que no es épica ni de una tarea en revisión |
| Cancelar y listar | `POST /waits/:id/cancel` para el agente **y para la persona** (`routes/acp.ts:1182-1195`); `st wait list` | Ya cubren «cancelable» y «listable» | — |
| Topes | 10 esperas abiertas por agente (`externalWaits.ts:82`); vida de 24 h (`ACP_WAIT_TTL_MS`, `:126`) | Acotan | 10 se comparte con `at` y compromisos; 24 h no alcanza para «cuando termine la épica» |
| Lector de esperas | `tick` (`:2119-2147`) | Vence esperas y hace la pasada de entrega | Lee GitHub para **todo** proyecto con esperas abiertas (`:2128`). Un proyecto sin repo queda `unreadable/no-repo` (`:2184`): el espacio personal saldría en Pendientes como «no se puede leer GitHub» |

### 1.2 Condición por condición

| Lo que pide la persona | Hecho y dónde se escribe hoy [V] | ¿Se puede expresar hoy? | Quién lo evaluaría [R] | Entrega [R] |
|---|---|---|---|---|
| «Cuando termine la investigación #42, avisame y resumí sus conclusiones» | `tasks.status` pasa a `done` (`done_by`, `resolution`). `task_events` lo registra como `approved` o `resolution` en el mismo statement (`db.ts:2753`) | **No.** `task-deps` exige una dependencia dentro del proyecto y va al responsable. `pr-merged` exige el repo del proyecto del agente y el Manager no tiene repo | Tipo **`task-done`**, `ref` = id de la tarea. Lo cierra un trigger `AFTER UPDATE OF status ON tasks` con el mismo `WHEN` que `trg_task_deps_met`. `outcome` = `success` para `done` y `closed` para `wontdo`/`duplicate` | «Resumí» pide turno: el Manager lee la tarea, su nota, su conocimiento y su PR |
| «Cuando esté lista la propuesta #42, avisame» | `status` pasa a `review` (`task_events.kind = 'status'`) | **No** | Tipo **`task-review`**, que se cumple al pasar a `review` **o** a `done` (una propuesta aprobada sin revisión también está lista). El mismo trigger | Aviso sin turno. Con turno si pide «y contame qué propone» |
| «Cuando termine la épica E, explicame el resultado» | El `status` de la épica pasa a `done` | **El aviso ya existe**, para toda épica: push `goal` (`push.ts:180`) | `task-done` sobre la épica: vale para cualquier tipo, porque observa el `status` de esa fila | «Explicame» pide turno. Solo «avisame» no necesita un seguimiento nuevo: lo cubre el push `goal` |
| «Si #42 queda esperando una decisión mía, avisame» | Hay cuatro hechos estructurados: (a) una pregunta abierta en un mensaje de la tarea (`agent_questions` → `agent_messages.task_id`); (b) la tarea en `review` **sin revisor**, que solo la persona puede aprobar (`acp/tasks.ts:2456`); (c) un resultado retenido de la tarea; (d) una ejecución interrumpida sin revisar. **No es estructurado** el `blocked_reason`: es texto libre del responsable (`tasks.ts:1253-1257`), y «espera a la persona» no se distingue de «espera otra cosa» | (a), (c) y (d) ya llegan por push, pero de **todas** las tareas. (b) no tiene push | Tipo **`task-person`**, limitado a (a) y (b) sobre la tarea y su subárbol (`ref` igual a la tarea, a su `parent_id` o a su `root_id`). Dos ganchos: `AFTER INSERT ON agent_questions` y el trigger de `tasks` para (b). (c) y (d) ya están en Pendientes con push | Aviso sin turno. Protocolo (SP §4.2): quien espera a la persona lo pregunta con una pregunta estructurada. **Limitación visible:** un `st task block <id> "motivo"`, que es lo que hoy hace un agente cuando espera a la persona, **no dispara nada** (ver D3) |
| «Avisame si #42 no terminó el viernes» | — | — | **No es una combinación:** es `task-done` con el vencimiento el viernes. La espera vence con `outcome = timeout` (`externalWaits.ts:2150`) | El vencimiento se entrega igual que el cumplimiento, con su forma |

**Quedan fuera** (no es un motor de reglas):

- **Combinar:** «cuando terminen #42 y #43». El Manager declara dos seguimientos y la persona recibe dos
  avisos.
- **Encadenar:** «cuando termine #42, encargale a @arquitecto-b la implementación». En el turno de entrega,
  el Manager **le propone** a la persona el encargo y no lo hace solo. Encargar es 8C y siempre parte de
  la persona.
- **Recurrencia:** «cada vez que una tarea pase a revisión». La única repetición es el resumen `at`, que el
  Manager vuelve a declarar por una regla autorizada (SP §4.3).
- **GitHub de otro proyecto:** «si fallan los checks del PR 12 de B». La espera leería el repo de B con el
  token de B, y la cadena del Manager no abre secretos de otro proyecto (8A·4 §3.3).
- **Estado de un agente:** «cuando @dev-a termine lo que está haciendo». No es un hecho del tablero. Un
  encargo del propio Manager ya le vuelve con la respuesta automática (`trg_agent_message_reply`).
- **Tarea que todavía no existe:** «cuando termine lo que le pedí a A». El Manager declara el seguimiento
  sobre la tarea que el Architect cree, en el turno en que se entere (su respuesta o `st changes`). Si hay
  más de una candidata, le pregunta a la persona cuál.

### 1.3 Registrar, activar y notificar, por separado

| Paso | Qué hace | Costo |
|---|---|---|
| **Registrar el hecho** | Ya ocurre: `task_events`, `agent_questions` (SP §1). El seguimiento agrega su fila y su registro en `external_wait_events`, que escriben los triggers existentes (`db.ts:2069`, `:2093`) | Nada nuevo |
| **Cumplir la espera** | Un trigger en la sentencia que escribe el hecho: `UPDATE external_waits SET state = 'met' … WHERE kind = ? AND ref = ? AND state = 'open'`. La decisión de entrega sale de `waitDeliverySql` sobre **el espacio personal**, como en `task-deps` | Plan [M]: `idx_external_waits_one_open (owner_user_id=?)`, parcial `WHERE state = 'open'`. Recorre solo las esperas abiertas del dueño, que son decenas |
| **Activar al Manager** (forma **turno**) | La pasada de entrega le manda un pedido `system` en la conversación donde lo pidió (UX §5), con `root_id` = el mensaje de la persona | Un turno: p50 0,57 M en una sesión nueva con 4–10 llamadas (SP §5). Cuenta para el tope diario |
| **Notificar a la persona** (forma **aviso**) | La pasada de entrega manda un push del tipo «Mensajes del Manager» (UX D4), que se abre en la tarea observada, y deja la espera `delivered` con `delivered_message_id` NULL y la nota «aviso a la persona» | Cero turnos. El Manager lo ve en su próximo `st changes`, porque lee el registro de su propio proyecto |

**La forma se elige al declarar** y queda en la fila (D1: una columna `on_met`, `ADD COLUMN`). Si no se
indica, es turno, como toda espera de hoy. **[R]**

**Por qué el aviso no usa un valor nuevo de `delivery`.** `state` y `delivery` conservan su CHECK
(`db.ts:1673`). Un valor nuevo obliga a reconstruir `external_waits` con sus 12 índices y sus triggers, como
v55. `delivered` sin mensaje dice lo cierto: llegó a su destino, que esta vez es la persona. **[V][R]**

**Límite del aviso [V][H].** El push deduplica en memoria (`push.ts:7-9`) y depende de que haya un
dispositivo suscripto con el tipo encendido. Para que no se pierda, el aviso también queda visible en la
lista de seguimientos («cumplido el 12-20») y el Manager lo menciona en el siguiente resumen. No queda en
Pendientes: no es una decisión.

**Horario de silencio [R].** La pasada de entrega no entrega un seguimiento del Manager (de ninguna de las
dos formas) dentro de la franja de la persona. Lo deja con `delivery` NULL y la ronda de 60 s lo entrega al
terminar la franja: el aviso se demora pero no se pierde. Es una condición más en `deliverPass`.

### 1.4 Restricciones

| Restricción | Cómo se cumple | Estado |
|---|---|---|
| **Solo a pedido explícito** | `declare` acepta un tipo de seguimiento solo si la cadena del mensaje que está corriendo **nace en un mensaje de la persona** (`root_id` → `from_id = 'owner'`). No lo acepta en un turno originado por un agente o por una entrega `system`. La fila guarda ese `root_id`, así que la lista dice «pedido en tu mensaje #N» | [R], el control es chico |
| **Regla autorizada** | Solo el resumen `at` se vuelve a declarar al atender su propia entrega (SP §4.3). Ningún seguimiento se re-declara solo | [R] |
| **Se cumple una vez** | La transición open→met ocurre una sola vez. El `clientId` de la entrega (`externalWaits.ts:2619`) impide repetirla. Si la tarea se reabre y vuelve a `done`, no hay un segundo aviso: la espera ya está cerrada | [V] |
| **Tope de activaciones** | La regla de 24 h móviles de las continuaciones (`:2795-2810`), generalizada a «entregas con turno al Manager» (`at` + seguimientos con turno). Valor de SP: 6 por día. Si se pasa, queda retenida en Pendientes (`agent-daily-cap`, que ya existe) con su push. Plan [M]: `idx_external_waits_agent (owner_user_id=? AND agent_id=?)`. Los avisos no gastan turno y no cuentan | [R] |
| **Abiertas a la vez** | 10 (`:82`) se comparte entre `at`, compromisos y seguimientos. Propongo **30 para el Manager**, con una constante por marca de agente | [R] |
| **Vida** | El valor por defecto de 24 h no sirve. **Un `at` vive hasta su propia fecha**: `expires_at` es la hora del recordatorio, aunque falten meses. Un compromiso lejano no vence antes. **Un seguimiento**, en cambio, vive **30 días**, o el vencimiento que diga la persona si es menor. Si vence (una épica que dura más), se entrega con su forma como «no ocurrió en 30 días: #42 sigue en doing», con la **opción de renovarlo**. Renovar es declarar otro a pedido de la persona, en un turno que nace en su mensaje (§1.4, primera fila), nunca solo | [R] |
| **Cancelable y listable** | Para el Manager: `st wait cancel` y `st wait list`. Para la persona: `POST /waits/:id/cancel` (`cancelled-by-owner`) y la lista «Compromisos» de la página Memoria (UX §6), que también muestra los seguimientos. «Qué seguimientos tengo» se contesta con una llamada | [V] las rutas; [R] la lista |
| **Duplicados** | El índice único de esperas abiertas (`db.ts:2043`) devuelve la existente (`existing: true`) | [V] |

### 1.5 Proyecto de la espera y proyecto observado

La espera vive en el **espacio personal**: `project_id`, `agent` = Manager, `conversation_id` = la
conversación donde se pidió, `task_id` NULL. La tarea observada va en `ref`. Las tareas nunca cambian de
proyecto ni se borran (en el código no hay `SET project_id` ni `DELETE FROM tasks`), así que el proyecto
observado es siempre `tasks.project_id` de `ref`. **[V]**

**Por qué no en `task_id`** [V]:

1. `trg_external_waits_task_done` (`db.ts:2102`) cancela las esperas abiertas con ese `task_id` en la misma
   sentencia que la cierra: el seguimiento `task-done` se cancelaría en vez de cumplirse.
2. Con `task_id`, `WAIT_DELIVERY_GUARD` exige la tarea **no** `done` (`agents.ts:533`): la entrega quedaría
   retenida como `task-done`.
3. La entrega gastaría el presupuesto de esa tarea y de su objetivo, y aparecería en su actividad, dentro de
   otro proyecto (`trg_task_request_counted`, `db.ts:2217`).

Con `task_id` NULL, la entrega gasta las rondas de la cadena de la persona (`ACP_MAX_CHAIN`, `agents.ts`
INSERT de `send`), que es lo que corresponde.

**Controles** [R]:

| Momento | Control |
|---|---|
| **Al crearla** | La tarea existe, su proyecto está en `manager_projects` y no está archivado, y la tarea todavía no cumple la condición. Un proyecto no autorizado responde el mismo 404 que una tarea inexistente (la convención de 8A·4 §3.1). Si la condición ya se cumple («ya está en review»), responde 409 con el estado actual y el Manager se lo dice a la persona en ese turno |
| **Al revocar** (sacar un proyecto de `manager_projects`) | Un trigger `AFTER DELETE ON manager_projects`, en la misma sentencia: (1) cancela los seguimientos abiertos sobre tareas de ese proyecto con el motivo `project-revoked`; (2) marca `suppressed` («proyecto ya no autorizado») los cumplidos que todavía no se entregaron. Plan [M], forma F2b: las abiertas del dueño por el índice parcial y cada tarea por clave primaria. La forma con `IN (SELECT … tasks)` recorre todas las tareas del dueño (F2) |
| **Al archivar el proyecto observado** | Lo mismo, con el motivo `project-archived`, en un trigger junto a `trg_external_waits_project_archived`, que hoy mira solo el proyecto de la espera |
| **Al cumplirse** | El trigger que la cumple une con `manager_projects`. Como la revocación cancela en la misma sentencia y hay una sola conexión que serializa (`db.ts:4`), no queda ventana entre revocar y cumplir |
| **Al entregar** | `deliver` vuelve a comprobar la autorización antes de escribir el texto, que lleva el título de la tarea. Es la defensa si algún día la revocación deja de ser atómica |
| **Lector de GitHub** | `tick` tiene que excluir los tipos internos al elegir proyectos (`:2128`). Si no, el espacio personal, sin repo, queda `unreadable` y sale en Pendientes (`:2184`) |
| **Modo** | Decide el modo de automatización **del espacio personal**: es el interruptor «el Manager puede despertarse» y respeta la parada del servidor. El modo del proyecto observado no interviene, porque el seguimiento lee el tablero y no GitHub |

**Residuo.** Un aviso ya entregado o un resumen ya hecho quedan en la conversación con el Manager. Es el
mismo residuo de 8A·4 §4.4 y se trata igual.

---

## 2. Compromisos con fecha

Ejemplos: «el jueves recordame revisar los informes», «el 5 de enero preguntame si renové el dominio». Hace
falta una representación persistente que se pueda **completar, cancelar o aplazar** y que no dependa de que
el modelo se acuerde. La compactación pierde lo que solo está en el contexto (SP §3).

| | (a) Espera `at` con texto | (b) Tareas en el espacio personal | (c) Entradas de conocimiento |
|---|---|---|---|
| **Disparo a la hora** | Propio: el lector la cierra cuando `now >= ref`, con precisión de 60 s, y después de un reinicio (SP §4.3) | **No tiene:** `tasks` no tiene fecha. Igual necesita una espera `at` por tarea, o sea (a) + (b) | **No tiene.** Igual necesita (a) |
| **Completar** | Cancelar con el motivo `completed` (`reason` no tiene CHECK) | `done` | `invalidated`: miente, porque no era falso |
| **Cancelar** | `cancelled-by-owner` o `cancelled-by-agent`, que ya existen (§1.4) | `wontdo` | `invalidated` |
| **Aplazar** | Cancelar con el motivo `postponed` y declarar otra con la misma etiqueta. El historial queda en `external_wait_events` | Mover la `at` asociada: dos filas que mantener en sincronía | — |
| **Sin fecha** («algún día…») | No: una espera necesita hora | Sí | Sí |
| **Lo que arrastra** | Nada: la espera ya existe y está aislada en el espacio personal | Todo lo que mira tareas tendría que excluir el espacio personal **[H: unas 10 lecturas]**: tablero, contadores de Resumen (`tasks.ts:2455`), Pendientes («review sin revisor»), push `goal`, continuaciones E1–E4, `st task next`, presupuestos y métricas. Es el **segundo sistema de tareas** que se pidió evitar. Además 8A·4 §3.3 deja al Manager sin poder cerrar tareas | El conocimiento es lo que se sabe (hechos, decisiones), verificable y visible para los agentes de ese ámbito. Un pendiente personal lo ensucia. Tope de 30 escrituras por día (`knowledge.ts:256`) |
| **Cambio** | El tipo `at` (SP, mediano) + **una columna `label`** (`ALTER TABLE ADD COLUMN`, sin reconstruir) + dos motivos en el código + `st wait at <hora> "texto"` + la lista de UX §6 | (a) + ocultar el espacio en unas 10 lecturas de tareas (mediano a grande) | (a) + estados nuevos con CHECK en `knowledge.state` (reconstruir la tabla) |

**Recomiendo (a)** **[R]**. `label` guarda lo que dijo la persona, hasta 200 caracteres. Lo escribe el
Manager, así que pasa por `redactSecrets` (invariante ACP §4d). La entrega lo cita junto con el enlace al
mensaje que lo originó (`root_id`), de modo que el Manager no necesita recordar nada. La misma columna sirve
para los seguimientos: «avisar cuando termine #42 · "para decidir el viaje"».

**Lo que no tiene fecha** (ideas pendientes, «quiero retomar…», «me comprometo a…» sin día) va a la
**memoria nativa** del Manager (P16 aprobada: memoria nativa + conocimiento del espacio personal). No va
al conocimiento del espacio personal porque ninguna categoría le corresponde: `knowledge.category` tiene
CHECK (`db.ts:1815`) y una categoría «pendiente» obliga a reconstruir la tabla (D6). Las **decisiones
personales**, en cambio, sí van ahí, como `decision` (§3.2). Ninguno de los dos casos usa tareas. Costo: «Reiniciar
memoria» (`ux-manager.md` §11.5 de la adenda 8B) borra las dos cosas (D6).

**Vida.** La de un `at` es su propia fecha (`expires_at` = `ref`), sin el tope de 30 días de los seguimientos: «el 5 de marzo» espera hasta el 5 de marzo. Solo lo acota el tope de esperas abiertas (§1.4).

**Después de entregado.** Un recordatorio cumplido se cierra (`met`). Si la persona contesta «mañana», el
Manager declara otro. No existe el estado «recordado pero no hecho», a propósito: sería un tablero.

---

## 3. Memoria de la actividad de la persona

### 3.1 Qué ya guarda la base

Planes [M] de `experiments/e8-seguimientos/plan.ts`. «Recorre lo de la persona» quiere decir que el índice
deja solo las filas de la persona, sin cota de tiempo.

| Pregunta | Fuente [V] | ¿Estructurado? | Plan [M] | Cuidado |
|---|---|---|---|---|
| **Qué pedí, a quién y dónde** | `agent_messages` con `from_id = 'owner'`: `to_id`, `project_id`, `conversation_id`, `task_id`, `body`. Un envío a todo el equipo son N filas con el mismo `client_id` | Sí | P1: `idx_agent_messages_from (owner_user_id=? AND from_id=?)` recorre lo de la persona y filtra por tiempo. P1b, por id: rango cubierto ✔ | Agrupar por `client_id`. Al borrar un tema archivado se borran sus mensajes (`acp/conversations.ts:436`): el historial pierde lo borrado |
| **Qué decidí en preguntas** | `agent_questions` en estado `answered` o `delivered`: `request` (la pregunta), `answer` (`action` y `content`), `answered_at` | Sí | P2: `idx_agent_questions_state (owner_user_id=? AND state=?)`; recorre las respondidas | La pregunta no tiene tarea propia: se llega por `message_id` |
| **Qué alcances aprobé** | `task_events.kind = 'scope-approved'` (`tasks.ts:1785-1866`). El actor suele ser el **coordinador**. `data` nombra la pregunta o el mensaje de la persona y guarda su respuesta (hasta 1000 caracteres) | Sí, con una salvedad: el backend comprueba que la persona **respondió**, no que aprobó (`:1767-1771`) | P4: recorre todo `task_events` del dueño ✘. Con el índice de SP §2.1 (b): rango ✔ | Etiqueta `[declarado @coordinador]` con la respuesta literal de la persona |
| **Qué cerré, reabrí, asigné o a qué le subí el presupuesto** | `task_events` con `actor = 'owner'` (`approved`, `resolution`, `reopened`, `assigned`, `budget`…); `tasks.done_by = 'owner'` | Sí | P3: recorre todo ✘; con el índice de SP §2.1 (b) ✔. P5 (todos los proyectos): recorre las `done` del dueño; P5b (por proyecto): rango ✔ | Recorrer los proyectos autorizados con P5b |
| **Qué conocimiento escribí, verifiqué o invalidé** | `knowledge_events` con `actor = 'owner'` | Sí | P6: `idx_knowledge_events_actor (owner, actor, created_at)`, rango ✔ | — |
| **Qué esperas cancelé y qué resultados di por vistos** | `external_wait_events` `cancelled` con `reason = 'cancelled-by-owner'`. `reviewed_at` en esperas y mensajes (son rutas solo de la persona) | Lo cancelado sí. Lo revisado tiene la marca pero no el actor ni un índice por tiempo | P7: por proyecto y por id ✔ | Lo revisado sale como estado, no como historial |
| **Qué GO de deploy di** | **No está en la base.** El GO es el texto de un mensaje de la persona y la firma vive en el kit de VM100. Las esperas `deploy` las declara un agente | Solo como texto | (P1) | Decir «esto fue un GO» es `[inferencia]` del Manager. Se cita el texto literal con `[persona]` |
| **Qué modo le puse a un proyecto** (automatización, continuidad) | `UPDATE projects` sin historial (`externalWaits.ts:1012`) | Solo el estado actual | — | Fuera de la consulta: «hoy está en observe» es `[hecho]` del estado, no un acto con fecha |
| **Qué le dije al Manager** (ideas, compromisos, preferencias) | Sus propios mensajes en el espacio personal, en `agent_messages` (P1) y en la búsqueda FTS (v40) | El texto sí. Lo que significa, no | P1 | Qué cuenta como «idea» o «compromiso» es interpretación. Por eso se registra en el momento (§3.2) y no se reconstruye después |

**En corto:** qué pedí, qué decidí en preguntas y alcances, qué cerré, qué conocimiento escribí y qué
cancelé salen de una consulta sobre lo que ya existe. Falta solo **un índice**, el mismo que SP §2.1 (b) ya
propone para los períodos. Lo demás es texto (los GO), estado sin historial (los modos) o interpretación
(las ideas). **[V][M]**

### 3.2 Lo que solo vive en la conversación con el Manager

**Regla del protocolo del Manager [R]:** cuando la persona dice algo que hay que recordar, se registra **en
ese turno**, con el id del mensaje como fuente. No se reconstruye después de una búsqueda.

| Qué dijo | Dónde va | Ya existe |
|---|---|---|
| Algo con fecha («el jueves…») | Espera `at` con `label` (§2) | El tipo `at` y `label` son de 8D |
| Una idea, algo para retomar o una acción prometida sin fecha | Memoria nativa del Manager, con fecha y mensaje | Sí (8A·4 §6, P16) |
| Una decisión sobre un proyecto | Conocimiento de **ese** proyecto, con fuente `message` (nace sin verificar, como todo lo de un agente) | Sí |
| Una decisión personal, que no es de ningún proyecto | Conocimiento del **espacio personal**, `decision`, con fuente `message`. Lo ven solo la persona y el Manager, entra en la búsqueda y tiene historial (P16) | Sí, con P1 |
| Una preferencia («los resúmenes, cortos») | Memoria nativa | Sí |
| Un seguimiento («cuando termine…») | Espera `task-*` (§1) | Es de 8D |

### 3.3 La consulta agregada: `st changes --actor persona`

Es la misma `st changes` de SP §2.1, con la misma cota superior tomada al empezar, las mismas etiquetas
(SP §2.2) y el alcance de `manager_projects` más el espacio personal. Lo único distinto es que filtra los
actos de la persona. **No** mueve el marcador «desde mi última consulta»: es una consulta por período, no
una lectura de novedades. **[R]**

```
st changes --actor persona --since 7d [--project A]
Período 2026-12-14T00:00Z..2026-12-21T19:40Z · proyectos: A, B, personal
Pediste (5 en 3 temas)
  12-15 A «Login nuevo» → @arquitecto-a: «Quiero que el login recuerde el dispositivo…» (#5012) [persona]
  12-16 personal → Manager: «Avisame cuando termine #42 y resumí» (#5040) [persona]
Decidiste (3)
  12-16 A pregunta #88 de @arquitecto-a «¿Opción 1 o 2?» → «Opción 2» [persona]
  12-16 A alcance de #40 aprobado por @arquitecto-a con tu respuesta a #88 [declarado @arquitecto-a]
  12-17 B #61 cerrada como wontdo [persona]
Conocimiento (1)
  12-18 A k212 verificada «El deploy se hace los martes» [persona]
Esperas (1)
  12-19 B cancelaste la espera #300 (merge del PR 12) [persona]
Abierto a tu nombre: 2 compromisos, 1 seguimiento (st wait list)
```

**Forma de cada línea:** fecha, proyecto, qué, a quién y un extracto. Un extracto es la primera línea del
texto, hasta 100 caracteres, después de `redactSecrets` y `externalText` donde corresponda. Además lleva el
id que permite abrirlo y la etiqueta. Las secciones van en un orden fijo y sin interpretar: la consulta no
dice «aprobaste un deploy».

**Tamaño [H].** Hay tope por sección: 20 líneas y «… y N más (--all)». Una línea ocupa hasta 160
caracteres. Peor caso, 6 secciones llenas: unos 19 KB, alrededor de 5–6 k tokens. Una semana típica, con
30–60 líneas, ocupa 5–10 KB: 1,5–3 k tokens. Las cuentas reales salen del mismo pedido de datos de
producción de solo lectura que propone el informe 8A·5 §13 (agregar `COUNT(*)` de los mensajes de la persona
y de `task_events` con `actor = 'owner'` en 30 días). Es una sola llamada; el turno cuesta lo de SP §5.

**Lo que no hace:** no reconstruye «qué ideas dejé». Esa pregunta se contesta leyendo la memoria nativa,
el conocimiento del espacio personal y las `at` abiertas (§3.2).
El conocimiento del espacio personal ya entra en la sección «Conocimiento» de la consulta, porque es un
proyecto más del alcance. La búsqueda de texto sobre los mensajes de la persona sirve de respaldo, y lo que
encuentre se etiqueta `[inferencia]`.

---

## 4. Cambios de plataforma y su tamaño

| # | Cambio | Capa | Tamaño | Migración |
|---|---|---|---|---|
| 1 | Tipos internos `task-done`, `task-review`, `task-person` en `STORED_WAIT_KINDS`, y su declaración desde `st wait` solo para el Manager | Backend + CLI | Chico | No (v55: los tipos viven en el código) |
| 2 | Triggers que los cumplen: uno en `tasks` (done, review y review sin revisor) y uno en `agent_questions` | Persistencia | Chico a mediano | Solo triggers |
| 3 | Controles de proyecto observado: al crear, el trigger de revocación sobre `manager_projects`, el de archivo del proyecto observado y la nueva comprobación en `deliver` | Backend + persistencia | Mediano | Solo triggers |
| 4 | Forma de entrega «aviso»: push y `delivered` sin mensaje; tipo de push del Manager (UX D4) | Backend | Chico | No |
| 5 | Excluir los tipos internos de la ronda de GitHub (`tick`) | Backend | Chico | No |
| 6 | Tope diario de entregas con turno al Manager, 30 abiertas y vida por tipo | Backend | Chico | No |
| 7 | Horario de silencio en la pasada de entrega | Backend | Chico | No (el ajuste es de 8D, UX §5) |
| 8 | Columnas `label` y `on_met` (D1) y los motivos `completed` y `postponed` | Persistencia + CLI | Chico | `ADD COLUMN` |
| 9 | `st changes --actor persona` | CLI + backend | Chico, sobre `st changes` de 8B | — |
| 10 | Índice `task_events(owner_user_id, created_at)` | Persistencia | Chico | Solo índice, el mismo de SP §2.1 (b) |
| 11 | Lista «Compromisos y seguimientos» en la página Memoria (UX §6) con «Cancelar» | Frontend | Chico | No |

Lo que **no** cambia: el adaptador, el modelo, la entrega de esperas, Pendientes y el tablero. No hay
tablas nuevas, porque `manager_projects` es de 8B.

---

## 5. Validación en el laboratorio de 8D

Se suma a la V7 de SP §7, con el mismo laboratorio y el mismo oráculo SQL.

| # | Prueba | Pasa si |
|---|---|---|
| S1 | `task-done` sobre #42 (Proyecto A). #42 pasa a `done`, se reabre y vuelve a `done` | Una sola entrega. La segunda vez no se escribe nada |
| S2 | Seguimiento sobre #42. Se revoca A **antes** de que #42 termine | Cancelado con `project-revoked` en la misma sentencia. Sin entrega ni push |
| S3 | `task-done` cumplido. Se revoca A **antes** de la pasada de entrega | `suppressed`. El texto con el título no llega |
| S4 | Siete entregas con turno en 24 h | La séptima queda retenida con `agent-daily-cap` y llega a Pendientes |
| S5 | Un aviso que se cumple dentro del horario de silencio | Se entrega en la primera ronda después de la franja |
| S6 | Espacio personal sin repo, con esperas abiertas | Sigue `ok`: ninguna fila «no se puede leer GitHub» |
| S7 | `task-done` con vencimiento el viernes y la tarea sin terminar | Vence con `timeout` y se entrega una vez |
| S8 | Compromiso `at`: completar, cancelar desde la persona y aplazar | Los motivos `completed`, `cancelled-by-owner` y `postponed`; el aplazado deja una `at` nueva con la misma `label` |
| S9 | Declarar un seguimiento en un turno originado por un agente o por una entrega `system` | Rechazado |
| S10 | `st changes --actor persona --since 7d` con actos sembrados de la persona y de agentes | Igual al oráculo. Ningún acto de un agente sale como `[persona]` |

---

## 6. Decisiones para @architect y la persona

| | Decisión | Recomendación |
|---|---|---|
| D1 | ¿Dos formas de entrega (aviso sin turno, turno con resumen) elegidas al declarar? | Sí. Hace falta una columna `on_met` (`ADD COLUMN`) o un tipo por forma. Prefiero la columna, que no duplica los tipos |
| D2 | ¿Compromisos como `at` con `label` (opción a)? | Sí |
| D3 | ¿`task-person` solo con pregunta abierta y review sin revisor? | Sí, con una **limitación que la persona tiene que conocer**: si un agente bloquea la tarea con `st task block <id> "motivo"` porque te espera, **no recibís aviso**. `blocked_reason` es texto libre (`tasks.ts:1253-1257`), y el tablero tampoco lo cuenta como «te espera»: `awaiting` es solo la revisión sin revisor (`acp/tasks.ts:2456` en `origin/main`), y el bloqueo va aparte, en `blocked`. **Alternativa más chica**, sin diseñar: una marca estructurada al bloquear, del tipo `st task block <id> --persona "motivo"`. Sería una columna (`ADD COLUMN`), su campo en `trg_task_updated` para el historial y una condición más en el trigger de `task-person`; de paso, el contador `awaiting` la podría sumar. Tamaño: **chico**. Hay que cambiar también el protocolo de los agentes para que la usen |
| D4 | P12 aprobó «push del Manager solo para recordatorios por defecto». ¿El aviso de un seguimiento cuenta como recordatorio? | Sí: lo pidió la persona, igual que un recordatorio |
| D6 | ¿Ideas y pendientes sin fecha en la memoria nativa, o una categoría nueva en el conocimiento del espacio personal (reconstruir `knowledge`)? | Memoria nativa en el piloto. Se reconsidera si la persona necesita listarlos o buscarlos. **Costo que hay que decir:** «Reiniciar memoria» (adenda 8B de `ux-manager.md` §11.5, PR de `@designer`) borra la memoria nativa y el conocimiento del espacio personal, así que **también borra las ideas sin fecha y las decisiones personales**. Los compromisos `at` y los seguimientos sobreviven, porque son esperas y no memoria |
| D5 | ¿30 esperas abiertas y 30 días de vida para el Manager? | Sí, revisable con los datos del piloto |

---

## 7. Sin medir

- **Cuántos mensajes y actos de tablero tiene la persona** en 30 días: fija el tamaño real de §3.3 y si P1
  y P2 necesitan cota de tiempo. Son dos `COUNT(*)` en el pedido de datos de producción del informe §13.
- **Cuántos seguimientos y compromisos abre la persona por semana**: confirma o corrige el tope de 30.
  Sale del piloto.
- **El costo del turno de un «resumí las conclusiones»**: depende del largo de la tarea y de su PR. SP §5
  da un rango (0,57–1,32 M en una sesión nueva), pero no medí este caso.

— `@qa` (Shared Terminal)
