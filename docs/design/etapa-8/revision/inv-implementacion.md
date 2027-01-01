# Revisión del Manager — implementación real: qué impide continuar un encargo y responder una aclaración

> **Tarea:** #1800 (épica #1799). Solo investigación: no cambia código ni producción.
> **Base:** `main` en `afe1aa6b`. El Manager de ejemplo se llama «Ada».
> **Marcas:** **[C]** leído en el código (con ancla) · **[P]** probado: lo corrí · **[S]** sin verificar ·
> **[R]** recomendación mía. Fuera del análisis: 8C.1 (PR #1580), que revisa @architect en #1804.

## 0. En pocas líneas

- **Los dos problemas que vio la persona son reales [C][P].** Cada mensaje suyo a Ada es una raíz nueva. El
  tema del proyecto, la regla de duplicados, el presupuesto y la línea de encargos del encabezado van **por
  raíz**. Así, «decile que prefiero la segunda» abre **otro tema**, y el agente destino arranca **otra
  sesión**, sin lo anterior. El envío del Manager rechaza elegir un tema (`manager-plain-send`).
- **La aclaración del equipo no puede volver por Ada [C].** Si el equipo pregunta con una tarjeta, la
  pregunta queda en el tema del proyecto y en Pendientes. Ada no se entera, la conversación con Ada no la
  muestra, y Ada no la puede contestar (eso último es correcto). Si el equipo pregunta en su texto final,
  la pregunta sí le llega a Ada, pero la respuesta de la persona vuelve a salir como tema nuevo.
- **La causa principal no son las instrucciones.** Es el modelo de datos: el encargo se identifica por
  `(raíz, proyecto)`. Las instrucciones lo reflejan («un encargo por proyecto por mensaje de la persona»),
  pero cambiarlas solas no alcanza.
- **El arreglo mínimo no necesita migración:** reutiliza el tema X que ya existe. Hacen falta un argumento
  del envío para continuar un encargo, la regla de duplicados por (raíz, tema) en vez de (raíz, proyecto) y
  un tope por tema. Lo formal se resuelve con la tarjeta de la pregunta dibujada en la conversación con Ada,
  contestada con la cookie de la persona por la ruta que ya existe.
- **Cross-Project ya había elegido otra clave:** (tema de origen, proyecto). Tiene que ser una sola pieza
  con el Manager (§6).

## 1. Los comportamientos observados, verificados

| # | Observación | Resultado | Causa principal | Ancla |
| --- | --- | --- | --- | --- |
| L1 | Cada pedido nuevo abre una conversación independiente | **Confirmado [P]**. Dos mensajes de la persona en la misma conversación T, los dos a `@arq-a`, producen dos temas X distintos con raíces 1 y 4 y el mismo T | **Límite del modelo de datos**: un tema vivo por `(owner, origin_root_id, project)` | `conversations.ts:416-455` (`originTopic`); índice `idx_conversations_origin_root`, `migrations.ts:1388`; `managerSend.ts:221` |
| L2 | El Manager no puede elegir el tema | **Confirmado [P]**. `conversationId` en el envío da 403 `manager-plain-send` | **Restricción del backend**, y el hook también lo refleja | `managerSend.ts:36-52`; `manager-hook.mjs:74-80` |
| L3 | Dentro de un mismo pedido solo se puede insistir | **Confirmado [C]**. `--again` cae en el mismo X (hasta 5), pero solo bajo la misma raíz: la persona no puede provocarlo con un mensaje nuevo | Modelo de datos (la raíz es el mensaje) | `managerSend.ts:183-201`; `agents.ts:2357-2361` |
| L4 | El agente destino no ve los intercambios anteriores | **Confirmado [C]**. La sesión se elige por conversación (`conv/<X>.json`): un X nuevo es una sesión nueva. Tampoco puede leer la raíz (404) | Modelo de datos (consecuencia de L1) | `runner.mjs:27-33, 59-69`; spec-8c §4.2; test N5 |
| L5 | El equipo no puede escribirle a Ada | **Confirmado [C]**. 403 `manager-owner-only`, también desde X | Restricción del backend (**correcta**: es la protección N5) | `routes/acp.ts:742-747` |
| L6 | Una pregunta con tarjeta (`AskUserQuestion`) no llega a Ada | **Confirmado [C]**. Queda en el hilo de X y en Pendientes. El encargo sigue «trabajando» y a Ada no la despierta nada | **Herramienta insuficiente** para ella: solo ve `pregunta abierta #id (mensaje #N)` en `st agents` (sin el texto) y un conteo en `st changes` y `st overview` | `runner.mjs:655-690`; `agents.ts:478-482` (`OpenQuestion`: id, mensaje y tema); `changes.ts:563-581` |
| L7 | La conversación con Ada no muestra la tarjeta de la pregunta | **Confirmado [C]**, sin comprobar en el navegador [S]. El hilo de T descarta un evento `question` si su mensaje no está en `this.messages`, y los encargos viven aparte, en `this.encargos` | **Decisión de UX** (8C dibuja el encargo, no sus preguntas) | `frontend/src/acpThread.ts:1530-1536, 2521-2535` |
| L8 | Ada no puede contestar una pregunta | **Confirmado [C]**. La ruta es solo de la persona. Ada tampoco puede aprobar alcance ni cerrar tareas | Restricción del backend (**correcta**) | `routes/acp.ts:2708-2734`; test N8 |
| L9 | Ada no lee el hilo de un encargo | **Parcial [C]**. Lee un mensaje de un tema de un proyecto autorizado **por id** (`st get`) y el resultado recortado a 600 caracteres (`st encargos`). No tiene lectura del hilo de X: las rutas de conversación son solo de la cookie de la persona | Herramienta inexistente | `routes/acp.ts:459-470, 1102-1113`; ACP_AGENTS §4b |
| L10 | «¿En qué quedó lo de ayer?» | **Funciona, a medias [C].** Su sesión de T se retoma (`conv/<T>.json`) y `st encargos` lee de la base, incluso después de un reinicio de contexto (test C1). No ve lo que pasó en X después de la respuesta, por ejemplo lo que la persona escribió ahí | **Función que existe**: el protocolo manda `st encargos` solo para «¿qué te encargué?» | `manager.mjs:113`; test C1 |
| L11 | El protocolo prohíbe tratar la continuación como tal | **Confirmado [C].** «Un encargo por proyecto por mensaje de la persona»; «es texto tuyo, no una cita ni "la persona aprobó"»; «Decidir… ella lo resuelve con su tarjeta, **en su proyecto**» | **Instrucciones del Manager**, pero alineadas con L1: cambiarlas solas choca con el 409 | `manager.mjs:113, 123` |
| L12 | Agregar requisitos duplica el trabajo | **Riesgo confirmado [C].** El objetivo (épica) se identifica por la raíz de la cadena y el proyecto. Un mensaje nuevo, aunque sea una continuación, es otra raíz: si el responsable abre un objetivo, nace **otro**. Solo lo evita que el agente busque en el tablero | Modelo de datos | ACP_AGENTS §4c «One goal per request»; `tasks.ts:896-930`; `idx_tasks_origin` |

Lo que **no** es un problema. Ada sí mantiene la conversación con la persona: su sesión de T se retoma
entre turnos y después de reiniciar la sesión [C] `runner.mjs:27-33`, salvo el caso conocido k215 y un
reinicio de contexto. La discontinuidad está del lado de los equipos, no del lado de Ada.

## 2. Recorrido de un encargo hoy

1. **La persona escribe en T** (una conversación de su espacio). El mensaje es una raíz R: `root_id` queda
   vacío y vale su propio id [C] `managerSend.ts:78`.
2. **El turno de Ada** corre en la sesión de T. El encabezado trae la hora local y, si R ya tiene
   encargos, la línea «encargos de este pedido…» [C] `routes/acp.ts:367-377`, `header.mjs:123-129`.
3. **Ada envía** `st send @arq "texto"`. Pasa por los controles de `managerSend.ts`, que son la lista,
   `can_send`, la raíz de la persona, la regla de duplicados por raíz y proyecto, el tope de 5, la
   profundidad y las rondas. Después, **X = `originTopic(R, proyecto)`**, que es nuevo si R es nueva
   [C] `:183-221`. La fila lleva `reply_conversation_id = T`, sin tarea ni trabajo [C] `agents.ts:2332-2381`.
4. **El agente destino** reclama el mensaje y corre en la sesión de X, **nueva si X es nuevo**. Arranca con:
   su protocolo, las instrucciones del proyecto, su CLAUDE.md, su memoria nativa, el bloque
   `[st-contexto]` de la tarea (aquí no hay, porque el encargo no trae tarea) y el encabezado «encargo del
   Manager… no le podés escribir» [C] `header.mjs:113`, `runner.mjs:180-205`. **No ve** el mensaje de la
   persona, ni los temas anteriores del mismo asunto, ni la conversación T [C] test E1 y N5.
5. **Responde** con su texto final. El trigger escribe la respuesta en T, como mensaje para Ada
   («Respuesta de @arq a tu mensaje #N»), mientras el proyecto siga en la lista [C] `migrations.ts:1391-1410`.
6. **Ada se despierta en T** con «respuesta a tu mensaje #N; tu texto final es para la persona» y se la
   cuenta a la persona [C] `header.mjs:102-104`.
7. **La persona contesta en T.** Es otra raíz R′. Si Ada vuelve a encargar, el envío va a **X′, otro tema, y
   el agente arranca otra sesión** [P]. El único camino al mismo X es que la persona escriba ella misma en X,
   desde el proyecto: X queda dirigido a ese agente [C] `managerSend.ts:252`. Esa respuesta ya no vuelve a T,
   porque el mensaje de la persona no lleva `reply_conversation_id` [C].

**Cuando el equipo pregunta o se bloquea:**

| Cómo lo hace el equipo | Qué le llega a Ada | Qué ve la persona, y dónde contesta |
| --- | --- | --- |
| Tarjeta (`AskUserQuestion` → `agent_questions`) | Nada que la despierte. El encargo sigue «trabajando». En `st agents`, «pregunta abierta #id a la persona» sin texto | Tarjeta en el hilo de X y en Pendientes, y un push. Contesta **ahí** con la cookie. El turno del agente sigue esperando con **su slot ocupado** mientras la pregunta está abierta (el runner consulta cada 1,5 s, sin usar el modelo). Si el runner se reinicia, la pregunta queda `orphaned` [C] `runner.mjs:655-690`, ACP_AGENTS §6 |
| En su texto final («¿tienen el dispositivo?») | La respuesta, en T: Ada se lo cuenta a la persona | Contesta en T, y eso es otra raíz: **tema nuevo** (L1). O va a X y contesta ahí |
| `st task block` o una espera | Solo si Ada lee `st changes`, `st overview` o `st task show`. Nada la despierta | Tablero y Pendientes del proyecto |

## 3. Cambios mínimos

Todos reutilizan el tema X, el trigger de respuesta, `reply_conversation_id`, `agent_questions` y su ruta de
respuesta, y los eventos de `AcpAgents`. **Ninguno necesita migración**. Tamaños: S es menos de un día con
tests, M son uno a tres días.

### (a) Varios mensajes de la persona continúan el mismo encargo, en el mismo X

- **Qué:** `st send --continue <encargo>`, donde `<encargo>` es el id de un encargo de Ada. Lo devuelven
  `st encargos` y el encabezado. El backend resuelve X y el destinatario **de esa fila**, nunca de un
  argumento libre. Comprueba que el encargo sea de Ada (`from_id`), que X siga vivo, que el proyecto esté
  en la lista con `can_send`, y que la raíz del turno sea un mensaje de la persona (`manager-no-request`).
  La fila nueva lleva la raíz R′ del turno, `conversation_id = X` y `reply_conversation_id` igual al T
  del turno actual, así que la respuesta vuelve a donde la persona está hablando. El agente corre en la
  sesión de X: **ve todo lo anterior**, también días después y tras un reinicio, porque la sesión se retoma
  por archivo [C] `runner.mjs:59-69`. [S]: no medí cómo queda el contexto después de una compactación
  larga.
- **Regla de duplicados:** pasa de (raíz, proyecto) a **(raíz, tema)**. Por cada mensaje de la persona,
  un envío por tema, y `--again` hasta 5. Es el mismo `COUNT` del INSERT, con `o.conversation_id = ?9` en
  lugar de `o.project_id` [C] `agents.ts:2359-2361`.
- **Objetivo:** mientras no haya entidad de encargo, el objetivo tiene que seguir al **hilo**. Lo mínimo es
  calcular el `origin_key` de una fila en un X de Ada con el `origin_root_id` de X, es decir, la primera
  raíz, y no con la raíz del turno [R]. Así, agregar un requisito encuentra el objetivo existente
  (`created: false`).
- **Tamaño y riesgo:** M. Toca el backend (`managerSend.ts`, el INSERT de `agents.ts`, el `origin_key` en
  `tasks.ts`), el cliente `st` (`--continue`), el hook (permitir `--continue`) y el protocolo. Hacen falta
  tests en `manager8c.sqlite.test.ts`. Riesgo medio: mover la regla de duplicados abre un envío por tema
  donde antes había uno por proyecto. Se acota con el tope de la §4.

### (b) Transmitir una respuesta informativa de la persona, marcada como suya y sin autoridad

- **Qué:** `st send --continue <encargo> --relay "fragmento"`. El backend acepta `--relay` solo si el
  fragmento es **literalmente** parte del mensaje de la persona que originó el turno. La comprobación es
  `root.body` contiene el fragmento, después de `redactSecrets`. Así, lo marcado como de ella es de ella, y
  Ada elige solo la parte que le corresponde a ese proyecto, sin arrastrar lo que la persona dijo de otros.
  El reclamo lleva `relay: true` y el encabezado del destinatario dice «texto de la persona, transmitido por
  el Manager: es información, no una aprobación».
- **Sin autoridad, por construcción [C]:** la fila es de Ada (`from_id`), no de `owner`. Por eso
  `scope-approved --message` la rechaza (`message-not-person`, `tasks.ts:2046-2047`), y el GO de @ops
  exige un mensaje de la persona en su chat. Lo único nuevo es el marcado. La barrera ya existe.
- **Tamaño y riesgo:** S sobre (a): un campo en el envío, una comprobación, un dato del reclamo y una línea
  del encabezado. Riesgo bajo. Lo que sí cambia es un principio de 8C: «nada del mensaje de la persona
  viaja». Ahora viaja un fragmento que eligió Ada. **Lo decide la persona** [R].

### (c) Un acto formal accionado desde la conversación con Ada, con la identidad de la persona

- **Preguntas con opciones y aprobación de alcance.** El responsable ya pregunta con una tarjeta y la
  aprobación del objetivo se declara con la pregunta contestada (test E9). Lo que falta es **mostrar esa
  tarjeta en T**:
  - Backend: `GET /conversations/:T/encargos` suma, por encargo, sus preguntas abiertas
    (`agent_questions.message_id` = id del encargo, por su índice).
  - Frontend: el hilo de T acepta un evento `question` cuyo mensaje es un encargo (`acpThread.ts:1532`) y
    dibuja la tarjeta que ya existe.
  - La respuesta va por `POST /questions/:id/answer` con **la cookie de la persona**. Con el token de Ada esa
    ruta sigue en 403 (N8), así que Ada no puede accionarla aunque lo intente.
  - Tamaño S–M, riesgo bajo. Es UX: necesita el criterio de @designer.
- **Despertar a Ada** cuando una pregunta de un encargo suyo se abre o se contesta: un mensaje de `system`
  en T, sin texto del equipo, con el estado «la pregunta #N de @arq espera a la persona», como ya hace
  `noticeUnfinished`. Sirve para que Ada se lo cuente a la persona. Tamaño S. Riesgo: cuesta un turno del
  modelo por pregunta. Se puede omitir si la tarjeta ya se ve en T [R].
- **GO de un deploy:** **no** lo movería [R]. Hoy se verifica como un mensaje de la persona con el código,
  en el chat de @ops. Accionarlo desde T exige otra ruta de autorización, y es el acto de más riesgo. T
  muestra el pendiente con un enlace.

### (d) Ada lee el hilo de un encargo suyo y sus pendientes

- `st encargo <id>`: los mensajes del X de ese encargo (paginados como `st page`) y sus preguntas abiertas
  **con su texto**, por `externalText`/`redactSecrets`. Solo si X tiene una fila de Ada, y mientras el
  proyecto siga en la lista. Se lee por `readableProject` en cada llamada, como todas sus lecturas.
  Tamaño S–M: una ruta de lectura, el cliente `st`, el hook y una línea de protocolo. Riesgo bajo: lee
  lo que hoy ya puede leer mensaje por mensaje (`topicReadable`).

### Qué cambia en el runner y qué no

- El **contrato del reclamo** gana dos datos opcionales, `relay` y, si se quiere, el id del encargo que
  continúa. Con un runner anterior que los ignora alcanza: no hace falta subir `CONTRACT`
  [C] `runner.mjs:91`.
- `manager.mjs` (protocolo) y `manager-hook.mjs` (lista de comandos) van con el runtime. Son un **release**,
  y un cambio de protocolo le llega a cada sesión abierta una sola vez (`protocolBlock`)
  [C] `runner.mjs:165-178`.

## 4. Protecciones que hoy dependen de «un encargo por raíz y proyecto»

| Protección | Hoy | Con el hilo de varias raíces |
| --- | --- | --- |
| Bucle de insistencias | 5 por raíz y proyecto (`MANAGER_REQUESTS_MAX`) [C] `agents.ts:691` | Se conserva por (raíz, tema). **Se agrega un tope por tema y por día**, contado en el mismo INSERT: cada mensaje de la persona ya no puede abrir una ronda ilimitada [R] |
| Duplicados | 409 `manager-already-sent` por raíz y proyecto | Por (raíz, tema). Por mensaje de la persona, a lo sumo un tema nuevo por proyecto (§9.1); el 409 de hoy le nombra el existente |
| Presupuesto de cadena (`ACP_MAX_CHAIN` = 40) y profundidad (6) | Por raíz [C] `agents.ts:2592-2598`, `managerSend.ts:203-219` | Sin cambios. Cada mensaje de la persona trae su propio presupuesto, como hoy. El tope por tema del primer renglón es el que impide que un hilo acumule sin fin |
| Lo que escribe un proyecto no abre encargos (`manager-not-person-turn`) | Desde la respuesta, solo `--again` donde ya encargó bajo esa raíz | Sin cambios: `--continue` exige que el turno sea un mensaje de la persona |
| Escalada | Sin tarea, trabajo, adjuntos ni tema; Ada no contesta preguntas | `--continue` solo nombra un encargo **propio**, y el tema sale de la fila. `--relay` no es `owner`. La ruta de preguntas sigue siendo solo de la cookie |
| Secretos fuera de la cadena (`chain-outside-project`) | La raíz es del espacio personal, así que se rechaza | Sin cambios: la raíz sigue en el espacio |
| Revocación | Por `reply_conversation_id`, no por raíz [C] `agents.ts:2183-2211` | Sin cambios |
| Slots | Ada no ocupa ninguno mientras espera (V1/V10). El agente que pregunta con tarjeta ocupa el suyo hasta la respuesta | Igual. Contestar desde T no cambia nada de los slots; lo que hace es acortar la espera |
| Línea de «encargos de este pedido» | Por raíz [C] `routes/acp.ts:374` | Tiene que pasar a incluir los encargos de los temas que el turno continúa. Si no, una respuesta a `--continue` no sabe si es la última [R] |
| Objetivo único | `origin_key` por raíz y proyecto | Por el primer origen del tema ((a), objetivo) |

## 5. Instrucciones: qué se cambia con configuración y qué necesita un release

**Con configuración, hoy:**

- El perfil: nombre, tono, detalle, iniciativa y 1 500 bytes de instrucciones propias
  [C] `managerProfile.ts:55`. Va **después** del protocolo, con una línea que dice que no cambia ninguna
  regla, y un cierre fijo [C] `manager.mjs:128, 139-146`.
- El CLAUDE.md de Ada, hasta 4 KiB [C] `routes/acp.ts:194, 2004`.
- Su memoria y el conocimiento del espacio personal.

Con eso se puede mejorar: usar `st encargos` para «¿en qué quedó…?», preguntar antes de actuar si hay
ambigüedad, el tono, y resumir una aclaración del equipo diciendo dónde contestarla. **No se puede:**
contradecir «un encargo por proyecto por mensaje de la persona», «Decidir» ni el bloque de opinión. El
cierre fijo y la línea `[st-reglas]` en cada turno están hechos para ganarle a las preferencias
[C] `header.mjs:133-144`. Aunque se pudiera, chocaría con el 409 de L1.

**Necesita el runner y un release:** el protocolo (`manager.mjs`), la lista de comandos (`manager-hook.mjs`)
y el encabezado (`header.mjs`). «Opinar», limitado a un único ítem [opinión], es la regla que más choca con
«criterio propio» (§1 del pedido). Cambiarla es una línea del protocolo, pero sus tests y la batería B1–B7
la fijan. La batería se vuelve a correr [C] `manager.mjs:12-18`.

**Herramientas de Ada hoy** [C] `manager-hook.mjs:37`: `st changes`, `overview`, `page`, `agents`,
`status`, `get`, `list`, `send` (simple), `encargos`, `task show`, `task tree`, `know search`, `know show`,
`know add -t` y `wait at|list|cancel`. **Le faltarían:** `send --continue` y `--relay` ((a), (b)),
`st encargo <id>` con el hilo y las preguntas ((d)), y, si se elige, el despertar por pregunta abierta
((c)). No le hace falta ninguna para **accionar** un acto formal, y no se le debe dar.

## 6. ¿Una sola pieza para el Manager y Cross-Project?

**Sí, una sola [R].** No encuentro una razón técnica para separarlas:

- Las dos reutilizan lo mismo: `reply_conversation_id`, el trigger con `COALESCE`, `request-out`,
  `projects.lead`. spec-8c §9 ya lo dice [C].
- Lo que las separa es **la clave del tema**. 8C usa (raíz, proyecto), en `origin_root_id`. Cross-Project
  aprobó (tema de origen T, proyecto), en `origin_conversation_id`, con «correcciones sobre una entrega:
  otro mensaje desde T cae en X, con todo lo anterior» (`colaboracion-proyectos/decisiones.md` §3.4). Son
  dos respuestas distintas a la misma pregunta, **cuál es el hilo**. Ninguna alcanza por sí sola:
  - Por raíz se pierde la continuidad (L1).
  - Por T se mezclan asuntos: una conversación larga con Ada toca muchos temas. Decisiones §3.4 ya lo
    anticipa y lo resuelve con «asunto nuevo, tema nuevo».
- **Propuesta:** el hilo es **el tema X**. Por defecto, un envío nuevo abre un X nuevo, y `--continue`
  elige uno existente. Para Cross-Project es el mismo argumento, y su índice único por (T, proyecto) pasa a
  ser el valor por defecto de «continuar» y deja de ser una restricción. `origin_root_id` queda como el
  origen, es decir, qué mensaje abrió X, y deja de ser la clave de duplicados.
- **Lo que sí difiere y se conserva aparte:** la autorización (la lista y `can_send` de Ada contra la
  relación dirigida de Cross-Project) y el camino de vuelta. Ada recibe en T; en Cross-Project, el agente
  que pidió recibe en su T, y después de revocar vuelve un aviso fijo (decisiones §3.3). Son condiciones
  distintas en el mismo trigger, no mecanismos distintos.

## 7. Tres piezas de 8C.1 que dependen de la raíz (PR #1580, head `9f4fbdf5`)

No revisé si 8C.1 es compatible (eso es #1804). Lo que sigue es lo que la revisión de #1804 encontró en
el código del PR y lo que eso implica para los cambios de la §3. Lo leí en `9f4fbdf5`, que todavía no está
en `main`.

- **Una aclaración puede cerrar la espera conjunta [C].** `due()` (`encargoWaits.ts:284-295`) la cierra
  con `"all"` cuando ningún pedido bajo la raíz queda `pending` ni `running`. No mira **qué** contestó el
  equipo. El resultado depende de cómo pregunta el equipo:
  - **En su texto final:** el pedido queda `done` y su `result_text` *es* la pregunta. La espera se da
    por cumplida y, con la espera abierta, la respuesta queda en la tarjeta sin despertar a Ada
    (spec-8c1 §9.3).
  - **Con tarjeta:** el pedido sigue `running` y la espera aguanta hasta el plazo (`"deadline"`).
  - **En los dos casos,** la persona contesta en un mensaje nuevo, que es otra raíz con su propia espera
    (L1).
  - **[R]** Una respuesta que es una pregunta se distingue solo si el equipo lo declara. Por ejemplo, un
    resultado marcado «necesita a la persona», o una pregunta con tarjeta que (c) dibuja en T. Con la
    tarjeta en T, la espera puede quedar abierta mientras haya una pregunta abierta de sus encargos: es
    una condición más en `due()`, leída por `agent_questions.message_id`.
- **El reemplazo de borradores va por raíz [C].** `writeDraft` marca `replaced` solo los borradores de la
  misma `root_id` y el mismo proyecto (`agents.ts:2610-2616` del PR). Una corrección en otro mensaje deja
  dos borradores vivos y confirmables durante 24 h. No es una fuga de autoridad: cada uno muestra su texto
  y solo sale si la persona lo confirma. Pasarlo a (conversación, proyecto) tampoco sirve, porque borraría
  en silencio un borrador independiente. **[R]** El borrador sigue al hilo: con `--continue <encargo>`
  reemplaza al borrador vivo de **ese** tema X. Un envío sin `--continue` es un hilo nuevo y no reemplaza
  nada.
- **La espera conjunta va por raíz** (`ref` = raíz): dos mensajes de la persona, dos esperas y dos
  despertares. **[R]** Con el hilo = tema X, la espera de un turno que continúa un encargo absorbe la
  espera abierta de ese X en lugar de abrir otra. Tiene la misma forma que la línea de «encargos de este
  pedido» (§4), que también tiene que seguir al hilo.

Las tres dependen de la misma decisión que (a): **qué es el hilo de un encargo**. Lo define #1803.

## 8. Cuatro puntos que dejó abiertos la propuesta (#1803)

1. **Continuar un encargo desde otra raíz: es viable y no encontré nada que lo impida [C].** Hay que tocar,
   todo en el backend y sin migración:
   - el campo del envío (hoy `PLAIN_ONLY`, `managerSend.ts:36`);
   - el tema, que sale de la fila del encargo y no de `originTopic` (`:221`);
   - el `COUNT` del INSERT y `managerSendRefusal`, que pasan de proyecto a tema (`agents.ts:2359-2361, 2411-2416`);
   - la línea de encargos del encabezado y `due()` de 8C.1, que leen por raíz (`managerRequestsOf`).

   El tema X no guarda nada de la raíz fuera de `origin_root_id`, así que una fila con otra raíz entra sin
   problema en el INSERT, que solo exige X vivo y del proyecto. Con Cross-Project la pieza puede ser común:
   allí el tema derivado tampoco está construido (spec-8c §9), y lo único que cambia es la clave por
   defecto de «qué X». **Sobre el dato de @architect:** es cierto que `--again` con otro texto, desde el
   turno de la respuesta del equipo, cae en el mismo X (`managerSend.ts:187-201`). Pero ese turno tiene la
   raíz R1 y no es un mensaje de la persona. Lo que la persona contesta después es R2, y ahí el backend sí
   lo manda a otro X: bajo R2 no hay encargo previo, así que un `--again` se trata como el primer envío y
   abre un X nuevo (`:183-201`, `:221`). Para el caso «la persona contesta», el impedimento **sí** es del backend. Para
   «Ada le contesta sola al equipo», es el protocolo.
2. **8C.1 con una continuación de tipo ejecución en un X que empezó como consulta [C, PR #1580].**
   - `trg_task_goal_encargo` busca los pedidos por `root_id = NEW.origin_message_id`. Una ejecución
     enviada bajo R2 deja abrir el objetivo con origen R2, como se espera. Ese objetivo es **nuevo**: bajo
     R1, la consulta no había abierto ninguno.
   - **Choque:** si el objetivo pasa a seguir al hilo (origen = R1, §3 (a)), el trigger vería solo la
     consulta de R1 y lo rechazaría. Los dos tienen que leer lo mismo: los pedidos del **tema**
     (`conversation_id = X`), no los de la raíz.
   - **El borrador sí necesita saber a qué tema va.** `confirmDraft` calcula el tema al confirmar, con
     `originTopic(d.rootId, d.projectId)` (`managerSend.ts:344` del PR), y `wait_json` no guarda X. Una
     continuación confirmada caería en un X nuevo. Basta con guardar el X de destino en el borrador.
3. **El `CLAUDE.md` del Manager (4 KiB) llega a su sesión y existe el editor, pero no en sus pantallas.**
   - Llega: el adaptador abre con `settingSources: ["user", "project", "local"]`
     (`claude-agent-acp@0.108.0`, `dist/v1/acp-agent.js:7554`). 8B.1 lo midió
     (`8b1/inv-tecnica.md:227`, caso 2).
   - El editor es el de siempre, la pestaña Instrucciones de «Ajustes del agente» (`acpSettings.ts:168-173`).
     La ruta acepta al Manager con el tope de 4 KiB (`routes/acp.ts:2004`).
   - Las pantallas del Manager (`managerPages.ts`) no lo ofrecen: solo toman modelo y esfuerzo de ese
     módulo (`:21`). [S] No comprobé si la sesión del Manager aparece en el menú que abre esos ajustes.
   - Es un segundo texto libre, **sin** el marco del Perfil: no va después de la línea de precedencia ni
     antes del cierre fijo.
4. **El prompt base se puede reemplazar [C].** `claude-agent-acp@0.108.0` anuncia y acepta
   `systemPrompt.mode: "override"`, que reemplaza el preset de Claude Code por nuestro texto
   (`dist/client-system-prompt.js:3-5, 33-39`). Según su comentario, las herramientas, los permisos, los
   settings y los `CLAUDE.md` siguen igual. Hoy el runner manda `append` (`runner.mjs:1069`). Una sesión
   retomada conserva su prompt hasta la próxima compactación (`client-system-prompt.d.ts:11-14`).
   - [S] No medí qué se pierde sin el preset, por ejemplo la guía de la memoria nativa y del uso de
     herramientas.
   - Cambiarlo es del runner: un release y volver a correr la batería B1–B7 (`MANAGER_ADAPTERS`).

## 9. Adenda: varios asuntos del mismo proyecto, alcance, transmisión y privacidad

Responde a las precisiones de la persona (#15209). Sigue siendo diseño: no hay autorización para implementar.

### 9.1 Varios asuntos independientes del mismo proyecto en una conversación con Ada

Ejemplo ficticio: en una conversación T, Ada lleva cuatro asuntos con el proyecto «Plataforma web»:
exportador, facturación, accesos y reportes.

- **Ninguna de las dos claves de hoy alcanza.**
  - (raíz, proyecto), la de 8C, parte cada mensaje en un tema nuevo (L1).
  - (tema de origen, proyecto), la de Cross-Project, junta los cuatro asuntos en un solo X. El agente
    arrastraría en una misma sesión el contexto de los cuatro (decisiones §3.4 ya lo señalaba).
- **La clave que sirve a los dos es el tema X mismo.** Cada asunto es un X propio, y X es la sesión del
  agente destino (`runner.mjs:59-69`): los contextos no se mezclan por construcción [C]. Volver a un asunto
  o retomarlo días después es `--continue <encargo>`. El X se retoma por archivo mientras no esté
  archivado. Si lo está, el envío da `conversation-archived` y se abre uno nuevo con una nota (D13).
  (raíz, proyecto) y (T, proyecto) quedan solo como **protección contra reintentos**, no como identidad.
- **Cómo lo distingue el backend** [R], con una sola regla para Ada y para Cross-Project:

| Caso | Qué manda quien envía | Qué impone el backend |
| --- | --- | --- |
| Reintento técnico | El mismo envío repetido, o un turno cortado que vuelve a enviar | Repetido en la misma ejecución: devuelve la fila original con `replayed`, como hoy (`managerSend.ts:146-162`). En otro turno bajo la misma raíz: un envío sin `--continue` a un proyecto que ya tiene un X nuevo en esa raíz da `409 already-sent` y nombra ese X. Es la regla de 8C, que queda solo para esto |
| Continuación intencional | `--continue <encargo>` | Un envío por (raíz, X), y `--again` hasta 5. X sale de la fila del encargo, nunca de un argumento (§3 (a)) |
| Asunto independiente | Un envío sin `--continue`: el primero a ese proyecto en la raíz | X nuevo. **A lo sumo uno por mensaje de la persona y proyecto**: el índice único `idx_conversations_origin_root (owner_user_id, origin_root_id, project_id)` lo impone mientras el tema vive (`migrations.ts:1388`), y `originTopic` devuelve el existente (`conversations.ts:416-455`) |
| Ampliación de alcance | `--continue` al mismo X | **No es una distinción de envío:** el backend no puede juzgar si algo es material. Va por el alcance del objetivo (§9.2) |

- **Límite conocido (decisión de `@architect` para la propuesta):** no hay `--new`. Abrir dos asuntos
  nuevos del mismo proyecto en **un mismo** mensaje de la persona exigiría cambiar ese índice único, y
  eso es una migración. Sin cambiarlo, el segundo asunto caería en el tema del primero y mezclaría los
  contextos. Queda en el backlog. Con esto, la continuidad sigue sin migración: por cada mensaje de la
  persona, a lo sumo un tema nuevo por proyecto, más las continuaciones a temas que ya existen. El
  segundo asunto se abre en el mensaje siguiente.

- **Lo que le falta a Ada para no confundirse entre asuntos:**
  - `st encargos` agrupado por hilo: el título de X, el último intercambio y si está abierto. Hoy la lista
    es plana, una fila por envío (`AcpAgents.managerEncargos`).
  - En el encabezado, los hilos vivos de T con cada proyecto.

  Es lectura: no necesita migración. En T, los cuatro asuntos siguen en la misma sesión de Ada: separarlos
  depende de sus instrucciones y de esa lectura, no del backend.

### 9.2 Ampliación del alcance con lo que ya existe

**Lo que existe ya hace la mitad [C].**
- `scope-approved` se registra sobre el objetivo o sobre una historia. Todo lo que cuelga de un ancestro
  aprobado es ejecutable sin otra aprobación (ACP_AGENTS §4f-bis «Actionable», `no-scope`).
- Las aclaraciones, correcciones, iteraciones y requisitos menores dentro del hilo son tareas hijas del
  objetivo ya aprobado: **no piden nada de nuevo**. Para que eso se cumpla hace falta que el objetivo siga
  al hilo (§3 (a), §8.2). Si no, cada mensaje abre un objetivo nuevo y sin aprobar.
- Costos: el presupuesto del objetivo solo lo sube la persona (`POST /tasks/:id/budget`). Permisos,
  infraestructura y producción ya van a la persona por política del proyecto y por el GO de @ops.

**Lo que falta:**
- **Pedir aprobación para una parte nueva dentro de un objetivo ya aprobado.** Una historia nueva bajo un
  objetivo aprobado hereda su aprobación. Además, un alcance aprobado no se puede retirar (ACP_AGENTS,
  «Known limit»).
- **Cambio mínimo [R]:** un evento `scope-required` sobre una historia, que registra su coordinador al
  abrirla. El evento va en `task_events`, así que no hay migración. `ACTIONABLE_SQL`
  (`acp/continuation.ts`) trata el subárbol como `no-scope` hasta que esa historia tenga su propio
  `scope-approved`. La aprobación sigue siendo la pregunta con tarjeta, que (c) muestra en T.
- **Tamaño y riesgo:** S–M. Riesgo medio: `ACTIONABLE_SQL` es la única consulta que leen la continuidad y
  la interfaz para saber si algo es ejecutable.
- **Quién juzga lo material:** el coordinador del equipo, con la regla en sus instrucciones. Ada no lo
  juzga ni lo aprueba. La persona contesta la tarjeta.

### 9.3 Transmisión en tres clases, con procedencia

| Clase | Cuándo | Qué impone el backend |
| --- | --- | --- |
| Redactado por Ada | Por defecto | Nada nuevo. Es el envío de hoy: `from_id` = Ada y el encabezado «encargo del Manager» |
| Decisión de la persona transmitida | Ada resume con sus palabras una decisión de la persona | La fila guarda la clase y el id del mensaje de la persona que originó el turno. Ese mensaje ya es de `owner` por construcción (`manager-no-request`, `managerSend.ts:78-88`). El encabezado del destinatario dice «decisión de la persona, transmitida por el Manager; no es una aprobación». **No verifica que el resumen sea fiel:** eso lo ve la persona a un toque, con el texto exacto |
| Texto literal de ella | Solo si lo pide expresamente | Es el `--relay` de §3 (b): el fragmento tiene que estar literalmente en el mensaje del turno. Que lo haya pedido expresamente no se puede comprobar: es comportamiento de Ada |

- **Diferencias con §3 (b):**
  - `--relay` pasa a ser la clase literal.
  - Se agrega la clase decisión, sin comprobación de texto.
  - La procedencia queda guardada en la fila: una columna de clase y otra con el id del mensaje de origen,
    las dos anulables. Es una **migración chica** que solo agrega columnas; el encabezado solo no alcanza
    porque no queda registrado.
- **«Nunca el mensaje completo en automático»** no se impone en el backend: un fragmento literal puede ser
  todo el mensaje si ella lo pidió. El envío nunca copia nada por su cuenta. El texto sale de Ada en las
  tres clases.
- **Nada de esto es autoridad [C]:** en las tres clases la fila tiene `from_id` = Ada.
  - `scope-approved --message` la rechaza con `409 message-not-person` (`tasks.ts:2046-2047`), y lo mismo
    hace `task done --message`, con el mismo control.
  - El GO de @ops exige un mensaje con `from_id = 'owner'` dirigido al agente operador, que sea
    exactamente `OK <código>` (`ops/kit/bin/owner-approval.sh:81-82`).
  - Contestar una pregunta es solo de la cookie de la persona (`routes/acp.ts:2708-2734`).

### 9.4 Una idea marcada como privada

- **El backend puede imponerlo, pero por conversación, no por idea [R].** La pieza es una marca
  `private` en la conversación T:
  - La escribe solo la persona: es una ruta de su cookie, y el token de Ada da 403.
  - `managerSend` rechaza con `403 conversation-private` todo envío de un turno que corre en esa T. Se
    vuelve a comprobar en el INSERT, como la lista.
  - Cuesta una columna en `conversations` (migración chica), un control en el envío y en el INSERT, un
    interruptor en la interfaz y tests. Tamaño S; riesgo bajo.
- **Lo que no cubre, y queda como comportamiento de Ada:**
  - Una idea privada dentro de una conversación que no está marcada.
  - Lo que Ada guarde en su memoria o en el conocimiento de su espacio y use después en otra conversación.
    El backend no sigue el contenido entre conversaciones. La memoria es del Manager
    (`autoMemoryDirectory`), no de T.
- **Recomiendo las dos cosas:** la marca para «esta conversación es privada», y la regla de instrucciones
  para «esta idea todavía no». Las dos las revierte solo la persona.

## 10. Qué corrí y qué no verifiqué

- **[P]** `npx vitest run src/acp/manager8c.sqlite.test.ts` en `afe1aa6b`: 42 de 42 en verde.
- **[P]** Una prueba descartable, copia de ese archivo con un caso más, que no quedó en el repo. Dos mensajes
  de la persona en el mismo T, los dos a `@arq-a`, dan dos X distintos (raíces 1 y 4, el mismo T). El
  segundo envío con `conversationId` da 403 `manager-plain-send`.
- **[S]** No verificado:
  - L7 en un navegador.
  - Cómo queda el contexto de X después de varios días y una compactación.
  - El costo real de un despertar por pregunta.
  - Cómo cae el `origin_key` por hilo en `tasks.ts` junto con las continuaciones (`continuation.ts`), que no
    leí en detalle.

— `@developer` (Shared Terminal)
