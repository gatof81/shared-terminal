# Revisión del Manager — qué usa hoy de su sesión y qué haría falta para correrlo sin ella

> **Tarea:** #1817 (historia #1810). Solo investigación: no cambia código ni producción.
> **Base:** `main` en `cc3bc6f1`, con 8C.1 (PR #1580) ya mergeado.
> **Marcas:** **[C]** lo leí en el código, con ancla · **[I]** lo infiero, no lo verifiqué ·
> **[cit]** lo midió otro documento y lo cito sin volver a medirlo.
> No compara SDKs ni recomienda un runtime: eso es #1816. Lo que ya cubre `inv-implementacion.md` se
> nombra por sección y no se repite.
> Rutas relativas a `backend/src/`, salvo `acp-runtime/` y `frontend/`.

## 0. En pocas líneas

- **El Manager usa de Claude Code muy poco:** el bucle del modelo, la transcripción por conversación,
  la compactación y la memoria nativa. El resto lo arrastra por haber nacido como sesión de
  desarrollo: contenedor, terminal, checkout, skills, `bypassPermissions`, el hook y la lista de
  adaptadores probados (§1).
- **Sus «herramientas» ya son rutas del backend.** `st` solo les da forma. Todas las barreras del
  Manager están del lado del backend, sobre la credencial de la sesión, no en el hook (§2).
- **Un proceso mínimo podría reusar la cola tal cual** (`/runner/claim`, `/result`, `/activity` y el
  token por conversación). Se irían unas 700–900 líneas, tests incluidos. Lo nuevo a mantener se
  parece a eso o es más, y lo difícil no es el tamaño: es la transcripción, la compactación y la
  memoria, que hoy hace Claude Code (§2.3).
- **El backend ya conoce el hilo completo** de encargo → tema → tarea → pregunta por columnas
  indexadas. Lo único que no tiene es un argumento para continuar un encargo (§3).
- **Ya existe un intercambio autónomo acotado:** desde el turno de la respuesta, el Manager puede
  insistir con `--again` al mismo proyecto, con hasta 5 envíos, profundidad 6 y cadena de 40. Lo que
  no existe, por diseño, es que un equipo le escriba al Manager (§4).
- **Una pregunta ya es una sola fila** resoluble por id con la cookie. Lo que falta para contestarla
  desde la conversación con el Manager es dibujarla ahí. El borrador de 8C.1 ya se confirma en esa
  conversación, pero no aparece en Pendientes. El GO de un deploy no es una fila: es un mensaje en el
  chat de @ops (§5).
- **El modelo de proyectos guarda nombre, responsable, instrucciones y rama.** No guarda descripción
  ni capacidades. Lo mínimo es una columna de texto corto por proyecto, y la disponibilidad ya se
  puede derivar (§6).

## 1. Qué usa hoy el Manager de su sesión

| Pieza | ¿La usa? | ¿La necesita? | Evidencia |
| --- | --- | --- | --- |
| Contenedor de sesión | Sí: el runner y el adaptador corren ahí | **No por lo que hace.** Sí porque `acp_agents.session_id` es `NOT NULL UNIQUE` y el runner se lanza con `docker exec` | [C] `migrations.ts:3224`; `acp/agents.ts:4034-4065`. Una sesión ociosa pesa ≈ 0,6 GB de RSS [cit] `etapa-7/inv-recursos.md` §2 |
| tmux y terminal | Solo para «Conectar cuenta» (el login oficial de Claude corre en una pestaña) y el enlace «Abrir su sesión» | Solo mientras la credencial sea el login de la cuenta en el contenedor | [C] `frontend/src/managerPages.ts:528-563`; `runner.mjs:93` (`CREDENTIALS`) |
| Checkout | El runner corre la sincronización en cada turno, que termina en `state=not-repo` | **No** | [C] `runner.mjs:262-280`; `acp-runtime/checkout.mjs:56-57` |
| Claude Code | Sí: el bucle del modelo con herramientas, la transcripción de cada conversación (se retoma por archivo) y la compactación | **Lo que hace sí.** Que sea Claude Code, no necesariamente | [C] `runner.mjs:26-33, 1031-1130` |
| Adaptador ACP (`claude-agent-acp`) | Sí: es el único camino del runner al modelo | Solo como transporte hacia Claude Code. El Manager abre sesión **solo** con la versión probada, `0.108.0` | [C] `manager.mjs:18`; `runner.mjs:995-1003` |
| Hook `PreToolUse` | Sí: filtra Bash a `st <subcomando>` de una lista, y Read/Write/Edit a la memoria y los adjuntos | **No es una barrera:** lo dice su propio encabezado. Existe porque la herramienta es un shell | [C] `manager-hook.mjs:7-11, 37`; `manager.mjs:32-54` |
| `st` | Sí: todas sus herramientas son subcomandos de `st` | Lo que necesita son las rutas que llama (§2.1) | [C] `manager-hook.mjs:37`; `acp-runtime/bin/st` |
| Memoria nativa | Sí: `autoMemoryDirectory` fijado dentro del contenedor. El backend la lee, borra y purga con `docker exec` | Necesita **memoria**, no esta en particular | [C] `manager.mjs:25, 42`; `acp/managerMemory.ts:1-17`; `acp/managerReset.ts:1-25` |
| CLAUDE.md (4 KiB) | Llega a la sesión. Sus pantallas no lo ofrecen | Es un segundo texto libre, además del Perfil | `inv-implementacion.md` §8.3 |
| Skills | Se instalan en el slot 1 y se **borran** al ver el perfil `manager` | **No** | [C] `runner.mjs:342-395, 1019-1026` |
| `bypassPermissions` y permiso automático | Sí, como cualquier agente | **No**: con herramientas tipadas no hay permisos que saltear | [C] `runner.mjs:730-735, 1125` |
| Slots | Sí: conversaciones en paralelo, un adaptador por slot | La concurrencia sí. Un proceso por slot, no | [C] `runner.mjs:19-25`; `acp/agents.ts:4077-4101` |
| Cola y claim | Sí: la misma que un desarrollador, con el contrato 4 (perfil, avisos y encargos en el claim) | **Sí**: es lo que da orden, reintento sin repetir efectos, `uncertain` y eventos | [C] `routes/acp.ts:373-395`; `runner.mjs:91` |
| Reactivación por eventos (8D) | Los avisos **no usan el modelo**: nacen `done`, sin slot ni sesión. El resumen diario sí es un turno. La respuesta de un proyecto la escribe un trigger en T y despierta al Manager por la cola. Con la espera conjunta de 8C.1, lo despierta una sola vez con todos los resultados | Sí, y **no depende del runtime**: todo es backend | [C] `acp/agents.ts:1781-1788`; `acp/digest.ts:1-27`; trigger en `migrations.ts:1445-1460`; espera conjunta en `acp/encargoWaits.ts:1-30` |
| Compactación | La hace Claude Code; el runner solo la **detecta** (el título «Compact conversation») y vuelve a mandar `[st-contexto]` y `[st-protocolo]` | Sí, o una ventana que no la necesite | [C] `runner.mjs:823-840` |
| Reinicios (contexto y memoria) | El de contexto sube una época en la base. El de memoria borra archivos dentro del contenedor y purga transcripciones | Sí, pero la mitad existe por la memoria y la transcripción en disco | [C] `acp/managerReset.ts:1-25`; `acp/managerPurge.ts` |
| Protocolo, Perfil, encabezado | Texto construido por el runner en cada claim | Sí. Es texto y no depende del runtime | [C] `manager.mjs:109-149`; `acp-runtime/header.mjs:63-144` |

**Lo que el Manager arrastra por haber nacido como sesión de desarrollo [C]:** contenedor, terminal,
checkout, skills, `bypassPermissions`, el hook, el shell como interfaz de herramientas y la lista de
adaptadores probados (cada versión nueva pide correr de nuevo la batería B1–B7). Además: la memoria y
la transcripción viven en disco dentro del contenedor, así que borrarlas o purgarlas exige la sesión
en marcha (`managerMemory.ts:14`, «a stopped session refuses»).

**Lo que usa de verdad [C]:** la cola, el claim con su contexto, el token por conversación, las rutas
con sus barreras, los eventos de `AcpAgents`, el bucle del modelo, la transcripción por conversación,
la compactación y una memoria.

## 2. Si el turno lo corriera un proceso mínimo

### 2.1 Las herramientas ya existen: son rutas

Cada subcomando permitido (`manager-hook.mjs:37`) llama a estas rutas [C] (`acp-runtime/bin/st`):

| Subcomando | Ruta | Barrera del backend |
| --- | --- | --- |
| `changes`, `overview` (parte) | `GET /changes` | `manager-only` y la lista, leída en cada llamada (`routes/acp.ts:606-620`) |
| `agents`, `status` | `GET /agents` | el Manager ve solo a sí mismo y a los agentes de su lista (`routes/acp.ts:584-593`) |
| `overview` | `GET /agents`, `/works?git=1`, `/tasks` (`bin/st:786`) | lecturas por `readableProject` |
| `get`, `list` | `GET /messages/:id`, `GET /messages` | `topicReadable` (`inv-implementacion.md` L9) |
| `send` (con `--type`, `--joint` y `--within` de 8C.1) | `POST /messages`, que desvía a `managerSend` | toda la tabla de `managerSend.ts` (`routes/acp.ts:665-716`) |
| `encargos` (y `--stats`) | `GET /manager/encargos` | solo sus encargos |
| `task show`, `task tree` | `GET /tasks/:id`, `/tasks/:id/tree` | proyecto de la lista |
| `know search`, `show`, `add -t` | `GET /knowledge?…`, `GET /knowledge/:k`, `POST /knowledge` | su espacio |
| `wait at`, `list`, `cancel` | `POST /manager/reminders`, `GET /waits`, `POST /waits/:id/cancel` | sus avisos |
| `page` | ninguna: es local a `st` (`bin/st:1061`) | — |

**Qué falta para llamarlas sin `st` ni shell:**

1. **Nada del lado de la autorización [C].** La identidad sale del token (`routes/acp.ts:264-290`) y
   el token de sesión es un HMAC de (agente, conversación) que el backend entrega en cada claim
   (`routes/acp.ts:342`; `acp/agents.ts:1589-1611`). Cualquier proceso con ese token tiene
   exactamente los permisos del Manager, ni más ni menos.
2. **Un turno `running` para esa conversación [C].** `managerSend` exige `runningIn(agent, key)`
   (`managerSend.ts:84-92`; `agents.ts:2788`). El proceso tiene que reclamar por la cola, no llamar
   suelto.
3. **Lo que hoy hace `st` y habría que rehacer [C]:**
   - la clave idempotente del envío, un hash de lo que se manda (`bin/st:377-384`);
   - el corte de lecturas largas (`pageOutput`, `bin/st:320, 1061`);
   - el formato de texto. Las rutas devuelven JSON, y la herramienta decide qué campos le muestra al
     modelo.
4. **Un esquema tipado por herramienta [I]:** unas 15, casi todas de lectura. El esquema reemplaza al
   hook: el modelo no puede pedir lo que la herramienta no tiene.
5. **Un lanzador que no sea `docker exec` [C]:** `ensureRunner` lanza por contenedor y el agente está
   atado a una sesión (`migrations.ts:3224`). Para soltarlo hace falta una migración, o dejar una
   sesión detenida como ancla [I].

### 2.2 Qué queda igual y qué se va

**Queda igual [C/I]:** todo el backend del Manager (`managerSend.ts` con el borrador de 8C.1,
`encargoWaits.ts`, `changes.ts`, `reminders.ts`, `digest.ts`, `managerProfile.ts`, las rutas `/manager/*` y
`/encargos/*`), la cola y el claim, el trigger de
respuesta, los eventos de `AcpAgents`, el protocolo y el encabezado como texto, y el frontend de las
conversaciones. El runner de los desarrolladores no cambia.

**Se va, o se reescribe, si el Manager deja de ser una sesión [C, conteo con `wc -l`]:**

| Pieza | Líneas | Qué pasa |
| --- | --- | --- |
| `acp-runtime/manager-hook.mjs` y `managerHook.test.ts` | 139 + 250 | se va |
| Opciones del perfil en `manager.mjs` (`managerOptions`, `MANAGER_ADAPTERS`, `memoryDirOf`) | ≈ 50 de 149 | se va. El protocolo queda |
| Ramas `manager` del runner (`profileOf`, `dropSkillsFor`, contrato 4) | ≈ 60 | se va |
| `managerPurge.ts`, y la parte de disco de `managerReset.ts` y `managerMemory.ts` | 101 + ≈ 100 + 83 | se reescribe contra donde vivan la memoria y la transcripción |
| Sección «Su sesión» de `managerPages.ts` (login, «Ponelo en marcha», abrir sesión) | ≈ 50 | se va o cambia, según la credencial (#1816) |
| Camino Manager de `POST /sessions` (`managerCreates`, réplica) | ≈ 30 | se va |
| La batería B1–B7 como condición por versión del adaptador | proceso, no líneas | se va. La batería conversacional queda |

En total, **unas 700–900 líneas con tests [I]**. La trigger `manager-profile-required` queda, porque
las migraciones son de solo agregar.

### 2.3 Qué habría que mantener de nuevo

Estimación **[I]**, sin elegir SDK:

| Pieza | Hoy la hace | Tamaño | Lo difícil |
| --- | --- | --- | --- |
| Bucle de turno: prompt, llamada a una herramienta, resultado, fin | Claude Code | 150–250 | poco: es el caso de manual |
| Esquemas y despachador de herramientas (§2.1) | el hook y `st` | 200–300 | mantenerlos al día con las rutas |
| Streaming al hilo | el runner traduce `session/update` a `/runner/activity` | 50–100 | poco: la ruta y el formato ya existen |
| Cancelación | **no existe hoy**: solo se cancela un mensaje pendiente (`acp/agents.ts:3271-3280`, `changePending`) | 0 para igualar | — |
| Reintentos y errores del proveedor | Claude Code, y el runner (`uncertain`, `release`) | 50–100 | no repetir una herramienta con efecto: el envío ya es idempotente |
| **Transcripción por conversación** | Claude Code, un archivo por conversación en el contenedor | 100–200 y **una migración** si va a la base | retomar, reiniciar la época, purgar |
| **Compactación** | Claude Code, con su resumen y su umbral | 100–200 | la calidad del resumen: es lo que hoy nadie mide (`inv-implementacion.md` §10) |
| **Memoria** | la memoria nativa, con su guía en el preset | 0–150 | puede ser el conocimiento del espacio, que ya existe (`know add -t`). Cambian «Memoria» en Ajustes y los reinicios |
| Credencial del modelo | el login de la cuenta en el contenedor | según #1816 | decide costos y suscripción: no lo investigo |

En total, **unas 700–1 300 líneas más sus tests [I]**. En líneas sale parecido a lo que se va; la
diferencia es **de qué tipo**. Lo que se va es defensa (hook, lista de adaptadores, purga en disco).
Lo nuevo es comportamiento: transcripción, compactación y memoria. Hoy eso lo hace un producto que se
actualiza solo, y habría que probarlo con la misma batería conversacional.

## 3. Enrutamiento: qué relaciones ya conoce el backend

Todas están en columnas indexadas y se resuelven sin que el modelo maneje ids [C]:

- **Encargo → tema X y conversación T:** en la fila del encargo, `conversation_id` = X y
  `reply_conversation_id` = T (`acp/agents.ts:2459-2510`; índice `idx_agent_messages_reply_conv`,
  `migrations.ts:1460`).
- **Tema X → mensaje que lo abrió:** `conversations.origin_root_id`, único por (raíz, proyecto)
  (`migrations.ts:1354, 1462`).
- **Tema → objetivo:** la tarea lleva `origin_key`, `origin_message_id` y `conversation_id`, y los
  calcula el backend a partir del mensaje que corre (`migrations.ts:2540-2574`; `acp/tasks.ts:904-945`).
- **Encargo → pregunta:** `agent_questions.message_id` (índice `idx_agent_questions_message`,
  `migrations.ts:3183, 3193`). El mensaje da el tema.
- **Proyecto → responsable:** `projects.lead` (`migrations.ts:1361`). `--project` ya manda al
  responsable sin nombrarlo (`managerSend.ts:125-142`).

**Qué falta [C/I]:**

- **Para «reutilizar la referencia cuando es inequívoca»:** la única pieza que falta es la de
  `inv-implementacion.md` §3 (a). Un argumento `continuar <encargo>` de cuyo encargo el backend saca
  X, el destinatario y el objetivo. El id lo da la lista de encargos o el encabezado, y el modelo lo
  copia, no lo construye. Con herramientas tipadas podría ser un enumerado de los hilos vivos de T
  [I], así no queda texto libre que adivinar.
- **Para que el responsable del proyecto destino decida dónde continuar:**
  - Hoy recibe el encargo en un X nuevo, sin el texto de la persona ni los temas anteriores
    (`inv-implementacion.md` L4).
  - Para decidir necesita ver los X abiertos del mismo asunto. Ya tiene lectura de sus temas, porque
    son de su proyecto. Lo que no tiene es una forma de **mover** la continuación a otro X: el
    encargo entra en el X que eligió el backend, y la respuesta vuelve a T por
    `reply_conversation_id`, que es de esa fila.
  - Haría falta, por ejemplo, una operación del responsable: «este encargo sigue en el tema Y de mi
    proyecto». Tiene que comprobar que Y es de su proyecto, y mover la fila o crear una en Y con el
    mismo `reply_conversation_id` [I]. Es backend y toca la regla de duplicados por (raíz, proyecto).
    Tamaño M.
  - La combinación sale barata: primero X por la referencia, si existe, y el responsable solo corrige
    cuando el backend no tenía referencia [I].

## 4. Manager ↔ responsable sin pasar por la persona

**Qué existe hoy [C]:**

- **Del Manager al equipo, desde el turno de la respuesta:** `manager-not-person-turn` rechaza abrir
  un encargo **nuevo** si el turno no es un mensaje de la persona, pero deja pasar `--again` al
  proyecto que ya se encargó bajo esa raíz (`managerSend.ts:210-223`). En la práctica, si el equipo
  pregunta en su texto final, el Manager **ya puede** contestar solo, hasta 5 veces por raíz y
  proyecto. Que no lo haga lo decide el protocolo («Proponéselo a la persona»), no el backend.
- **Del equipo al Manager:** 403 `manager-owner-only`, también desde X (`routes/acp.ts:788-792`). El
  equipo solo llega al Manager con su texto final, que el trigger escribe en T.

**Límites que ya existen y acotarían un intercambio [C]:**

| Límite | Valor | Alcance | Ancla |
| --- | --- | --- | --- |
| Encargos por raíz y proyecto | 5 (`MANAGER_REQUESTS_MAX`) | cada mensaje de la persona | `agents.ts:694`; `managerSend.ts:224` |
| Profundidad de la cadena | 6 (`ACP_MAX_DEPTH`) | cada salto suma 1 | `managerSend.ts:226-234` |
| Presupuesto de cadena | 40 pedidos entre agentes por mensaje de la persona (`ACP_MAX_CHAIN`) | la raíz | `managerSend.ts:235-243`; `agents.ts:2926` |
| Duplicados | 409 `manager-already-sent` sin `--again` | raíz y proyecto | `managerSend.ts:223` |
| Lista y modo (`can_send` 0, 2 o 3) | releídos en el envío y en el INSERT | cada envío | `agents.ts:699-705, 2482` |
| Ejecución | nunca sale sola: queda como borrador en T hasta que la persona lo confirma, y solo en modo 3. Bajo una consulta o una propuesta, el equipo no puede abrir un objetivo | cada encargo | `managerSend.ts:163, 246-275`; `routes/acp.ts:2505-2515`; `agents.ts:709-712` |
| Presupuesto del objetivo | solo lo sube la persona | el objetivo | `inv-implementacion.md` §9.2 |

**Qué habría que tocar para un intercambio informativo autónomo, y su riesgo** (no lo propongo: la
persona no autorizó ampliar permisos):

- **Cambio mínimo, del lado del Manager:** ninguno en el backend para contestar una aclaración del
  texto final, porque `--again` ya existe. Cambia el protocolo (`manager.mjs`). **Riesgo:** con
  `--again` el Manager transmite lo que cree saber, sin marca de procedencia. El equipo no distingue
  «la persona dijo» de «el Manager supone», y eso es lo que `inv-implementacion.md` §9.3 deja sin
  resolver.
- **Si la aclaración llega como tarjeta:** el Manager no se entera (`inv-implementacion.md` L6). Para
  contestarla solo, la ruta `POST /questions/:id/answer` tendría que aceptar su token
  (`routes/acp.ts:2858-2862`). **Eso es ampliar autoridad:** la tarjeta es también el mecanismo de
  aprobación de alcance (test E9). Habría que separar «pregunta informativa» de «decisión» **en la
  fila**, declarado por quien pregunta, y que el backend nunca deje al Manager contestar la segunda.
  Es una migración y una regla nueva. Riesgo alto.
- **Si el equipo tuviera que escribirle al Manager:** es abrir N5. Un agente de un proyecto podría
  preguntarle por otro proyecto y leer la respuesta (`routes/acp.ts:788-790`). Riesgo alto, porque es
  aislamiento entre proyectos.
- **Bucles:** con los límites de la tabla, un intercambio está acotado a 5 vueltas por proyecto y
  por mensaje de la persona, y a 40 en total. Lo que **no** existe es un tope por tiempo ni por tema:
  con continuaciones entre raíces (`inv-implementacion.md` §4), cada mensaje de la persona trae
  presupuesto nuevo.

## 5. El pendiente único

**Hoy [C]:**

- **Una pregunta es una sola fila**, `agent_questions`, con estados
  `open → answered → delivered | withdrawn | orphaned` (`migrations.ts:3179-3191`).
- La tarjeta del hilo del proyecto y Pendientes (`GET /inbox`, `routes/acp.ts:2813`) leen **esa
  misma fila**. Las dos contestan por `POST /questions/:id/answer` con la cookie, y la segunda
  respuesta da 409 `not-open` (`routes/acp.ts:2854-2880`; `agents.ts:3632-3643`). No hay duplicado.
- **La fila depende de un turno vivo:** la respuesta solo le llega al agente mientras su runner
  espera la pregunta, ocupando su slot. Si el runner se reinicia, la fila queda `orphaned`
  (`inv-implementacion.md` §2).
- Pendientes junta **varias clases**, cada una en su tabla (`conversations.ts:770-785`):
  - preguntas;
  - interrupciones (`uncertain`);
  - tareas en review sin revisor;
  - presupuestos agotados;
  - entregas retenidas.

  Solo la pregunta se resuelve contestándola. Las otras se resuelven con su propia acción.
- **El borrador de ejecución de 8C.1 ya es el caso inverso:** es una fila que vive en T y la persona la
  confirma ahí con su cookie (`POST /encargos/:id/confirm`, `routes/acp.ts:2505-2515`). Pendientes no
  lo muestra: `inbox` no lee borradores (`conversations.ts:785`).
- **El GO de un deploy no es una fila:** es un mensaje `OK <código>` de la persona en el chat de @ops
  (`inv-implementacion.md` §9.3).

**Qué falta para contestar esa misma fila desde la conversación con el Manager:** es
`inv-implementacion.md` §3 (c). Resumido:

1. Que la lectura de T traiga, por encargo, sus preguntas abiertas por `message_id`.
2. Que el hilo de T dibuje la tarjeta que ya existe.
3. Que la respuesta vaya por la misma ruta con la cookie.

Con el token del Manager la ruta sigue en 403. Cambia **dónde se ve**, no quién contesta: la fila es
la misma.

**Lo que esa pieza no resuelve [I]:**

- El GO de un deploy. Sigue siendo un mensaje en otro chat: para unificarlo habría que convertirlo en
  una fila, y tocar la verificación de `owner-approval.sh`, que es producción.
- Las otras clases de Pendientes, que no son preguntas.
- Una pregunta `orphaned`. Se ve, pero ya no se puede contestar.

## 6. Descubrimiento

**Lo que guarda hoy el modelo de proyectos [C]:**

- `projects`:
  - nombre;
  - instrucciones compartidas, el texto para sus agentes;
  - rama de referencia;
  - responsable (`lead`);
  - `kind` (proyecto o espacio personal);
  - archivado.

  Anclas: `migrations.ts:1319, 1333, 1361`; `projects/directory.ts:58-73`.
- Lo que la persona le autoriza al Manager: `manager_projects`, que es la lista, el modo (solo lee, consulta y
  propuesta, o también ejecución con confirmación) y los cursores de «qué cambió» (`migrations.ts:1357, 1650-1659`;
  `agents.ts:699-705`).
- Los agentes, con su proyecto, modelo, slots y estado, que el Manager lee en `GET /agents`.

**Lo que no guarda [C]:** ni descripción ni propósito, y tampoco capacidades. La tabla `project_agents`
tiene una columna `role`, pero ningún código fuera de las migraciones la usa (`migrations.ts:3305-3316`).
Las instrucciones del proyecto no sirven como descripción: están escritas para sus agentes, y el
Manager no las recibe (`runner.mjs:1035`).

**Agregado mínimo, sin servicio nuevo [I]:**

- **Propósito y capacidades:** una columna de texto corto en `projects`, escrita por la persona o
  por el responsable, y leída por el Manager con la lista. Es una migración chica que solo agrega.
  Un texto libre corto alcanza. Una lista estructurada de capacidades solo se justifica si algo la
  filtra.
- **Disponibilidad:** ya se puede derivar de lo que existe, sin guardar nada más:
  - si el responsable está definido y su sesión está en marcha, por `GET /agents`;
  - si hay cola;
  - qué modo le dio la persona.
- **Descubrir proyectos nuevos sin tocar las instrucciones:** el Manager ya lee su lista en cada
  llamada. Un proyecto nuevo aparece cuando la persona lo autoriza en la lista, no antes, porque la
  lista es la barrera de lectura (`agents.ts:2175-2195`).
  - Si se quiere que el Manager sepa que un proyecto existe **antes** de tenerlo autorizado, haría
    falta leer nombre y descripción fuera de la lista. Eso amplía lo que ve: es una decisión de la
    persona.
- **Ejecución distribuida:** nada de esto supone que el proyecto corra en este host. El dato es del
  proyecto, no de la sesión [I].

## 7. Qué corrí y qué no verifiqué

- Todo lo marcado [C] lo leí en `cc3bc6f1`. Los conteos de líneas salen de `wc -l` en esa base.
- No corrí tests ni laboratorio: nada de este documento depende de una medición nueva.
- **[I], sin verificar:**
  - las estimaciones de §2.3;
  - que el resto del backend no necesite cambios para un proceso fuera del contenedor, más allá de
    §2.1.5;
  - el costo real de una compactación propia frente a la de Claude Code.

— `@developer` (Shared Terminal)
