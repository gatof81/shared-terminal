# Etapa 8 · 8A·1 — Backend, runtime y CLI frente al Manager

Investigación de la tarea #868 (épica #863). Solo lectura de código en `main` (`d069249`, 2026-12-21);
no se cambió nada ni se corrió laboratorio: el código y los tests existentes alcanzan para cada
respuesta (donde un test ya lo prueba, se cita). Ejemplos ficticios: «Proyecto A», «Proyecto B»,
agente `@manager`.

Marcas: **[C]** verificado en código (`archivo:línea`), **[T]** lo prueba un test existente,
**[H]** hipótesis, **[R]** recomendación. Las rutas son relativas a `backend/src/` salvo
`acp-runtime/` y `session-image/`. Lo que ya midieron la Etapa 6 y la 7 se cita, no se repite.
Tamaños: **S** = un PR chico (pocos archivos, sus tests); **M** = un PR mediano (≈ 10 puntos de
control o una ruta nueva con sus tests); **L** = varios PRs o reconstruir una tabla.

## 0. Resumen

- **Un agente sin proyecto y sin repo ya se puede crear y ya corre** [C]. Sobran cosas en su
  contenedor y en su protocolo, y por agente no se le puede quitar casi nada (§1).
- **Leer otros proyectos con `ST_TOKEN` hoy no se puede**: todas las lecturas de otro proyecto dan
  403 o 404, y un agente sin proyecto recibe 409 `no-project` en tareas y en conocimiento (§2). La
  extensión mínima es *una lista de proyectos autorizados por agente*, consultada en los mismos
  puntos donde hoy se compara `agent.project_id`.
- **Pedirle algo a un agente de otro proyecto ya funciona**, pero llega como *mensaje directo*: sin
  conversación, sin tarea y sin «la persona lo aprobó». Del lado del destino, el Architect no puede
  aprobar el alcance, no puede leer los secretos del proyecto (`chain-outside-project`) y no ve el
  pedido en ningún tema del proyecto (§3, §4).
- Para que el pedido quede **registrado y gestionado en el proyecto destino**, la pieza mínima es
  que el backend lo escriba *en un tema del proyecto B* y no como directo (§3.3).

## 1. Un agente sin proyecto y sin repo

**Qué exige crearlo** [C]. Hay una sola vía: `POST /sessions` con `acpAgent`
(`routes/sessions.ts:129`, `:167`, `:180-186`). Solo `name` es obligatorio (`:187`).
- `model` y `runtime` toman los valores por defecto (`acp/agents.ts:731-732`) y `effort` queda
  `null` (`:734`).
- `projectId` puede ser `null` al crearlo (`acp/agents.ts:733`; la ruta solo lo valida si viene,
  `sessions.ts:217`) y se puede poner en `null` después (`routes/acp.ts:1297-1298`,
  `acp/agents.ts:761-780`).
- El repo es opcional (`sessionConfig.ts:670`; el clon se saltea, `bootstrap/cloneRepo.ts:122`), y
  el bootstrap solo corre si hay algo configurado (`routes/sessions.ts:449-466`).
- Sin repo, el workspace queda con el estado y nada más: `.st/claude-state`, `.st/claude.json`,
  `.npm-global` y `.vscode-cli` (`session-image/entrypoint.sh:55`, `:213`, `:341-342`).

**Qué sigue siendo obligatorio** [C]:
- Un contenedor: `acp_agents.session_id` es `NOT NULL UNIQUE … ON DELETE CASCADE` (`db.ts:3136`).
- La imagen es una sola para todos, fijada por entorno: `SESSION_IMAGE` (`dockerManager.ts:65`).
  `SessionConfigSchema` es `.strict()` y no tiene campo de imagen (`sessionConfig.ts:663-733`), y
  las plantillas guardan esa misma forma (`templates.ts:4`).

**Lo que ya se configura por agente** [C]:
- Modelo y effort, al crearlo y después: columnas `model` y `effort` (`db.ts:3139`, `:1164`),
  `PATCH /agents/:name` (`routes/acp.ts:1307-1311`), que llegan al runner en cada claim
  (`routes/acp.ts:2783-2784`). Los niveles y el costo de cambiarlos ya están medidos en Etapa 7
  (`docs/design/etapa-7/inv-modelos-configuracion-contexto.md` §1.1).
- Slots: `max_concurrency` y `parallel_conversations` (`db.ts:1174`, `:1241`).
- Instrucciones propias en `~/.claude/CLAUDE.md`, editables desde la UI (`acp/agentDisk.ts:37`,
  `routes/acp.ts:1563-1587`). El runner reanuda la sesión cuando cambian (`runner.mjs:169-176`).
- Skills propias (`acp/agentSkills.ts`) y memoria nativa propia (`routes/acp.ts:1594`).

**Lo que sobra y cómo (no) se quita**:

| Sobra | Hoy | Con qué mecanismo existente se quita |
|---|---|---|
| `PROTOCOL` de desarrollo: checkout, `st work new`, ramas y puertos, `st wait pr`, «usá la skill coordinar» | una sola constante para todos; solo cambia el nombre (`runner.mjs:123`, `:131`, `:134`, `:140`, `:147`) | **ninguno** [C]. Las instrucciones propias se *agregan*, no lo reemplazan |
| skill compartida `coordinar` | se instala en todos los agentes (`runner.mjs:189-190`, `:236-238`) | **ninguno**: no hay lista por agente. Un directorio propio con el mismo nombre la *sustituye* (`runner.mjs:210-213`), pero la UI lo impide (`agentSkills.ts:175` `reserved-name`, `:199`) [C] |
| skills de la imagen (`delegate-task`, `setup-linear`) | se siembran en cada sesión (`entrypoint.sh:445-456`) | borrarlas a mano en `~/.claude/skills` (sin marca, son «propias») [H] |
| git, build-essential, python, gh, Chromium, Node (`session-image/Dockerfile:12-28`, `:42-72`, `:189-206`) | imagen única | **ninguno** por agente; solo topes de CPU, memoria y PIDs (`sessionConfig.ts:679-697`, `dockerManager.ts:951`) [C] |
| servidores MCP | el runner manda `mcpServers: []` (`runner.mjs:836`); los del agente salen de su `~/.claude.json` | no agregar ninguno: un agente nuevo no tiene [C] |
| permisos | `bypassPermissions` siempre (`runner.mjs:848`); un pedido de permiso que llegue igual se acepta solo (`:568`) | `agentSeed.settings` escribe un `settings.json` por sesión al crearla (`bootstrap/agentSeed.ts:4-6`, `sessionConfig.ts:518`), donde podría ir un `permissions.deny`. **Que el modo bypass respete esos `deny` no está verificado** [H] |

**¿Alcanza con «una sesión más con otro perfil»?** [R] Para un piloto, sí: alcanza con un agente
sin proyecto, instrucciones propias y ningún MCP. No hay concepto de perfil ni de tipo de agente:
`AgentRow` no tiene esa columna (`acp/agents.ts:172-188`). Lo que falta es poco y no es una
representación nueva:
1. Un `PROTOCOL` alternativo para un agente que no desarrolla, elegido por una marca del agente
   (runner, S).
2. La lista de skills compartidas por agente (runner, S).
3. Lo de §2 y §3, que sí es backend.

Una imagen más chica solo se justifica si se mide que la actual pesa. Hoy una sesión ociosa
consume ≈ 0,6 GB por RSS (Etapa 6), y lo caro es lo que corre adentro, no la imagen
(`docs/design/etapa-7/inv-recursos.md` §2).

## 2. Lectura transversal con `ST_TOKEN`

Guardas comunes [C]:
- `ownerOnly` responde 403 `owner-only` a cualquier token de agente (`routes/acp.ts:1240-1247`).
- `/api/projects` solo acepta la cookie (`requireAuth`, `auth.ts:652-665`, montado en
  `index.ts:382-389`), así que un token de agente recibe 401.
- El proyecto de un agente sale siempre de su credencial, nunca de un parámetro: conocimiento
  ignora `?projectId=` (`acp/knowledge.ts:679`) y tareas rechaza otro proyecto con 404
  (`acp/tasks.ts:2364-2370`).

| Lectura (`st`) | Ruta → filtro para un agente | Proyecto B desde A | Agente sin proyecto |
|---|---|---|---|
| agentes (`st agents`) | `GET /agents` (`routes/acp.ts:380`): vista completa solo de sí mismo y de su proyecto; el resto, `{name, projectId}` (`:404-409`) | ve nombres y `projectId` de **todos** los agentes del dueño, sin estado | igual; sus esperas salen vacías (`acp/externalWaits.ts:864`) |
| estado (`st status`) | `/agents` + `/works` + `/tasks` (`acp-runtime/bin/st:459-461`); el 409 de `/tasks` se traga (`:455-457`) | solo su proyecto | solo él |
| mensajes (`st list`, `st get`) | los suyos, en cualquier proyecto, desde que existe (`acp/agents.ts:1408`; `routes/acp.ts:317-318`) | 404 si no es parte | igual |
| tareas, árbol, historial (`st task show`) | `visible`: `project_id === null \|\| t.project_id !== agent.project_id` → null (`acp/tasks.ts:524-528`); `task_events` se leen después de ese control | 404 `task-not-found` | 409 `no-project` (`acp/tasks.ts:443`) |
| `st task next` | por `assignee`, **sin filtro de proyecto** (`acp/continuation.ts:200-202`) | lo asignado a su nombre en cualquier proyecto | 200 |
| temas y feeds | `ownerOnly` (`routes/acp.ts:1898`, `:2037`, `:1325`, `:1354`) | 403 | 403 |
| conocimiento (`st know search`) | `(k.project_id = propio) OR (k.project_id IS NULL)` (`acp/knowledge.ts:677-690`) | invisible | 409 `no-project`, **también para las entradas globales** (`acp/knowledge.ts:279-283`) |
| búsqueda, guardados | `ownerOnly` (`routes/acp.ts:2157`, `:2195`, `:2239`) | 403 | 403 |
| compartidos (`st shared get`) | los de su proyecto, o los adjuntos de la persona a un mensaje suyo (`routes/acp.ts:2477`, `acp/shared.ts:515-518`) | 404 | solo lo que escribió él o lo que la persona le adjuntó |
| esperas (`st wait list`) | `w.agent_id = ?` (`acp/externalWaits.ts:825`) | solo las suyas | solo las suyas |
| Pendientes, Métricas | `ownerOnly` (`routes/acp.ts:2273`, `:2096`) | 403 | 403 |
| secretos | proyecto actual + cadena del proyecto (`routes/acp.ts:1804-1830`) | inalcanzable | 404 `no-project` |
| trabajos | los suyos o los de su proyecto (`acp/works.ts:205`) | invisible | los suyos |

**Qué habría que abrir para el Manager** [R]: tareas (lista, `show`, árbol, historial), estado de
los agentes (`/agents` completo), conocimiento, temas y feeds, búsqueda, compartidos (meta y
descarga), esperas y Pendientes. Todo esto solo en lectura.

Hay tres formas de abrirlo:
- **(a) Lista de proyectos autorizados por agente.** Una tabla `agent_project_reads(agent_id,
  project_id)` (migración), que la escribe solo la persona. En cada punto de la tabla, el
  `t.project_id !== agent.project_id` pasa a ser «su proyecto o uno autorizado».
  - Son unos 10 puntos de control, cada uno con un test (backend, M).
  - Las escrituras no cambian: siguen atadas a `project_id`.
- **(b) Tratar al Manager como al dueño en los `ownerOnly` de lectura.** Es más corto, pero abre
  todo lo del dueño, sin límite por proyecto, y contradice 8.5 (colaboradores aislados).
  Descartado.
- **(c) Que el Manager lea a través del Architect de cada proyecto** (pedirle un resumen). No
  requiere cambiar nada, pero cada lectura gasta un turno del Architect y un pedido del presupuesto
  de la cadena. Sirve para el piloto, no para responder «qué cambió desde…» sin gastar.

Recomiendo (a). La lectura incremental (cursor por proyecto) es tema de #864.

## 3. Comunicación entre proyectos

### 3.1 Qué pasa hoy [C, T]

Caso: `@manager` (sin proyecto) está trabajando un mensaje de la persona y hace
`st send @architect-b "…"`.

1. **Alcance.** Si el mensaje en curso tiene conversación y el destinatario es de otro proyecto, el
   envío se rechaza con 409 `recipient-other-project` (`routes/acp.ts:653-658`). El mensaje de un
   Manager sin proyecto no tiene conversación, así que se aplica la regla vieja:
   `inScope = cur.project_id && target.project_id === cur.project_id`. En este caso da falso, y el
   mensaje sale con `project_id` y `conversation_id` en NULL, es decir, **directo**
   (`routes/acp.ts:660-662`; test `acp.sqlite.test.ts:3156`).
2. **`--task`.** Una tarea de B le da 404 `task-not-found` a un agente de A o sin proyecto
   (`routes/acp.ts:539-540`, `acp/tasks.ts:525-527`). Tampoco se hereda la tarea del mensaje en
   curso si es de otro proyecto (`routes/acp.ts:632-635`). Resultado: el pedido va sin tarea.
3. **Presupuesto.** Sin tarea, aplican el presupuesto de rondas por raíz (40,
   `routes/acp.ts:638-641`, `acp/agents.ts:1659-1666`) y la profundidad (6, `routes/acp.ts:643`).
   Los presupuestos de tarea y de objetivo no aplican.
4. **Respuesta.** El trigger v46 copia `project_id`, `conversation_id`, `task_id` y `root_id` del
   pedido, así que la respuesta también es directa (`db.ts:2882-2891`). Un pedido que termina mal
   genera un aviso con la misma forma (`acp/agents.ts:1909-1928`).
5. **Dónde lo ve la persona.** Solo en el Archivo individual de cada agente
   (`conversation_id IS NULL AND (to_id = ? OR from_id = ?)`, `acp/agents.ts:1399`). Nunca aparece
   en un tema ni en el Archivo del proyecto (`acp/agents.ts:1396`, `routes/acp.ts:1353`).
   - La UI lista a un agente en el Archivo de un proyecto solo si es de ese proyecto
     (`frontend/src/acpArchive.ts:142`).
   - Un agente sin proyecto **no tiene página de Archivo** donde aparecer.
6. **El destinatario delega.** `@architect-b` trabaja un mensaje con `project_id` NULL, así que su
   `st send @dev-b` también sale directo, con la misma raíz y profundidad + 1 (`routes/acp.ts:660`).
   - Puede usar `--task` con una tarea de B, porque él sí la ve. Desde ahí aplican los presupuestos
     de la tarea.
   - `st task new` crea la tarea en B con `conversationId` NULL (`acp/tasks.ts:793`, `:804`).
   - `st task goal` toma su origen de la raíz de la cadena, que es el mensaje de la persona al
     Manager (`acp/tasks.ts:668-669`, `:802`).
7. **Secretos.** `@architect-b` y todo su equipo reciben 403 `chain-outside-project`: la raíz no
   está en B ni fue dirigida a un agente de B (`acp/agents.ts:1644-1653`, `routes/acp.ts:1823-1827`;
   test `acp.sqlite.test.ts:7570-7610`). **Una tarea delegada por el Manager que necesite un secreto
   del proyecto falla.**

### 3.2 Hallazgos (candidatos a bug, no se arreglaron acá)

- **Choque de objetivos.** `origin_key` es único por dueño (`UNIQUE (owner, origin_key)`). Si el
  Manager reparte *un* mensaje de la persona a los Architects de B y de C, el primero que hace
  `st task goal` crea el objetivo en su proyecto. El segundo recibe 409 `origin-other-project`
  (`acp/tasks.ts:882-883`) y no puede abrir su objetivo [C].
- **Sin alcance aprobado en B.** El mensaje de la persona fue directo al Manager, así que
  `scope-approved --message` desde B da 404 `message-not-found`: el mensaje no es del proyecto y
  tampoco le llegó al Architect (`acp/tasks.ts:1903-1915`) [C]. Según la regla de clasificación del
  PROTOCOL, un pedido de alto riesgo queda sin forma de aprobarse en B.
- **Pendientes no lo cuenta.** Un resultado directo terminado nunca aparece: `results` solo mira
  temas vivos (`acp/conversations.ts:700-705`). Las preguntas y las interrupciones sí cuentan
  (`:711-712`) [C].

### 3.3 Qué falta para que el pedido quede gestionado en B [R]

Lo mínimo: **un pedido del Manager a un agente de un proyecto autorizado se escribe en un tema de
ese proyecto** y no como directo.
- Puede ser un tema nuevo con título, o uno que el Manager nombre.
- Lo crea el backend dentro del mismo `POST /messages`, con la idempotencia que ya tiene
  `conversations.create`.
- A partir de ahí, todo lo demás ya funciona sin cambios: herencia de conversación y alcance para
  el equipo de B (`routes/acp.ts:653-662`), tareas con `conversation_id`, la respuesta al Manager
  por el trigger, Pendientes y notificaciones.
- Tamaño: backend M, sin migración si el tema se identifica por su id.

Esto requiere además dos ajustes:
1. Que `chainOfProject` acepte una raíz del Manager cuando el tema es de B y la persona autorizó B
   para el Manager (backend S, sobre la lista de §2a).
2. Que `origin_key` incluya el proyecto, o que el objetivo se identifique por raíz + proyecto
   (backend S + migración, porque la unicidad está en un índice).

La alternativa sin backend es que el Manager le pida a la persona que publique el pedido en el tema
de B. Así queda todo en regla, pero no le ahorra trabajo a la persona.

## 4. Identidad y autoridad del pedido [C]

- **Remitente.** Sale de la credencial: `from = c.kind === "owner" ? "owner" : c.agent.name`
  (`routes/acp.ts:676`). Los nombres `owner`, `system` y `all` están reservados (`acp/agents.ts:141`).
  Un mensaje de la persona tiene `from_id = 'owner'`, profundidad 0 y `root_id` NULL, porque es su
  propia raíz (`acp/agents.ts:1179`, `:1209`).
- **El vínculo ya existe.** Cada pedido entre agentes lleva `root_id`, el mensaje de la persona que
  originó la cadena. Lo calcula el backend (`routes/acp.ts:629`) y un agente no lo puede elegir. El
  origen de un objetivo también se calcula: si un agente manda `originMessageId`, recibe 400
  `computed-by-backend` (`acp/tasks.ts:784-791`).
- **Dónde el backend exige «la persona».**
  - `scope-approved --message` exige `from_id = 'owner'` (`acp/tasks.ts:1917-1918`).
  - `scope-approved --question` exige una pregunta respondida (`acp/tasks.ts:1813-1851`).
  - Las preguntas solo las responde la persona (`routes/acp.ts:2319-2324`, `ownerOnly`).
  - Para `done`, el asignado nunca puede aprobarse a sí mismo (`acp/tasks.ts:1280-1289`).
  - Reencolar, dar por revisado y ampliar presupuesto: solo la persona (`routes/acp.ts:1388`,
    `:1405`, `:1426`, `:1223`).
- **Qué puede fabricar el Manager.** Solo prosa («la persona dijo…»). No puede falsificar
  `from_id`, `root_id` ni una aprobación.
- **Qué no ve el destinatario.** El encabezado no muestra la raíz: dice `de @${from_id}` y nada más
  (`acp-runtime/header.mjs:77`). El Architect de B no sabe que hay un mensaje de la persona detrás.

**Opciones mínimas** [R]:
1. **Mostrar la raíz.** Que el encabezado diga «originado por @owner en #N», con un extracto del
   texto de la persona leído por el backend. Es verificable y no se puede fabricar: sale de
   `root_id`. Toca runner y backend, S. Sirve para la trazabilidad, pero no da autoridad.
2. **Aprobar por raíz.** Que `scope-approved --message <root>` acepte un mensaje de la persona que
   es la raíz de la cadena en curso, aunque sea directo al Manager, siempre que B esté autorizado
   para el Manager (backend S). Así, la aprobación de la persona al Manager vale en B sin que el
   Manager la pueda inventar, porque el backend comprueba que `root_id` es de `owner`.
3. Descartado: un campo «autorizado por la persona» que escriba el Manager. Es exactamente la
   autoridad fabricable que hay que evitar.

## 5. Chat privado del Manager [C]

Lo que asume proyecto:
- `conversations.project_id` es `NOT NULL REFERENCES projects` (`db.ts:2940`).
- `get` hace JOIN con proyectos vivos (`acp/conversations.ts:295-297`), y el filtro de proyecto
  vivo atraviesa listas, Pendientes y lotes (`acp/conversations.ts:143`).
- Un mensaje de un tema exige que sus destinatarios sean del proyecto (400 `not-in-project`).
- Las notificaciones push arman el enlace con el proyecto: `placeOf` devuelve `undefined` sin
  proyecto (`acp/push.ts:29-32`).
- Los compartidos sí admiten `project_id` NULL (`acp/shared.ts:351`, `:418`).

Lo que se reutiliza sin cambios:
- El hilo de mensajes, con estados, respuestas y preguntas.
- La búsqueda: los mensajes directos ya se buscan y cuentan como vigentes (`acp/search.ts:618-621`).
- Los adjuntos directos a un agente (`acp/shared.ts:515-518`).
- El Archivo individual (`acp/agents.ts:1399`).

Lo que falta: varias conversaciones, marca de lectura, Pendientes y la entrada en el menú. Todo eso
está colgado de `conversations`.

Opciones [R]:
- **(a) Un proyecto «personal» del Manager.** Un proyecto común con un solo agente. Así se
  reutiliza *todo*: temas, lectura, búsqueda, Pendientes y push. Tamaño: UI S para esconderlo de la
  lista de proyectos.
  - Contra: el Manager pasaría a tener `project_id`, y con eso la regla «un agente, un proyecto»
    choca con §3. Desde un tema, un pedido a otro proyecto hoy da `recipient-other-project`. Se
    resuelve con el mismo cambio de §3.3 (pedidos a proyectos autorizados).
- **(b) `conversations.project_id` NULL para el Manager.** Migración que reconstruye la tabla, más
  revisar unas 15 consultas con `LIVE_PROJECT` o JOIN `projects` (backend M-L).

Recomiendo (a) para el piloto; es la opción más simple con lo que ya existe.

## 6. Actividad oculta [C]

Lo que ya sale gratis:
- **Los pedidos directos nunca aparecen en un tema** (`acp/agents.ts:1393`). Solo se ven en el
  Archivo de cada agente.
- **La actividad de herramientas está plegada** y se agrupa por mensaje (`frontend/src/acpThread.ts:1451-1456`).

Límites:
- La actividad vive **solo en memoria**: 500 eventos por agente, que se pierden al reiniciar
  (`acp/agents.ts:590`, `:597`, `:2674`).
- Lo que sí persiste:
  - los mensajes, con su texto y resultado;
  - `task_events`;
  - el log NDJSON por mensaje dentro del contenedor del agente (`.st/acp/log/m-*.ndjson`, usado en
    Etapa 7).
- Por eso, «trazable» hoy significa: cada consulta del Manager es una fila con `root_id`. Se puede
  reconstruir el árbol de una cadena con una sola consulta por `root_id`, pero ninguna vista la
  muestra todavía.

Con §5a + §3.3, las consultas del Manager quedan en los temas de cada proyecto (visibles allí, que
es lo correcto para el equipo) y no en su chat privado. Para la vista bajo demanda, «ver la cadena
de #N» por `root_id`, falta una ruta de lectura (backend S) [R]. La UX es de #865.

## 7. Tabla: qué se puede sin modificar el runtime

| Capacidad | Hoy | Qué falta | Tamaño (grueso) |
|---|---|---|---|
| Agente sin proyecto ni repo, con modelo, effort, instrucciones y skills propias | **ya se puede** | — | — |
| Chat privado (varias conversaciones, lectura, Pendientes) | se puede con un proyecto personal (§5a) | ocultar ese proyecto | UI S |
| Lectura transversal | **requiere backend + migración** (lista por agente, §2a) | ~10 controles de lectura | M |
| Delegación registrada en el proyecto destino | requiere backend (§3.3) | pedido en tema de B, `chainOfProject`, `origin_key` | M + migración S |
| Autoridad de la persona heredada | requiere backend (§4.2) y runner para mostrarla (§4.1) | aprobar por raíz | S + S |
| Memoria | **ya se puede**: memoria nativa por agente (`routes/acp.ts:1594`) e instrucciones. El conocimiento del proyecto le da 409 sin proyecto (`acp/knowledge.ts:282`) | conocimiento global legible sin proyecto | S |
| Recordatorios o activación programada | **no existe**: las esperas son de GitHub (`acp/externalWaits.ts:170-186`) y exigen proyecto y repo (`:602-603`); no hay espera por hora | un tipo de espera `at` (fecha), entregado como las continuaciones | backend M; quizá sin migración: el CHECK de `kind` es `kind != ''` desde v55 (`db.ts:1716`) [H] |
| Proactividad sin gastar un turno por evento | parcial: las esperas y las continuaciones ya despiertan solo cuando corresponde, sin LLM (Etapa 6, `docs/design/etapa-6/inv-continuidad.md` §3). Para el Manager no hay disparador transversal | lo diseña #864 | — |
| Quitar del Manager el protocolo de desarrollo y `coordinar` | **requiere runner** | `PROTOCOL` y skills por marca del agente | S |
| Herramientas o imagen reducidas | requiere backend (imagen por sesión) o verificar `permissions.deny` en bypass [H] | medir antes | S-M |

## 8. Runtime mínimo de un Manager frente a un Developer [R]

| | Developer | Manager |
|---|---|---|
| Shell | sí: build, tests, git | sí, solo para `st` (todo pasa por la CLI) |
| Sistema de archivos | repo, worktrees, `/tmp` | estado propio: memoria, instrucciones, adjuntos |
| git, gh, Node toolchain, Chromium | sí | no |
| MCP | según el proyecto | ninguno al empezar |
| Trabajos y puertos | sí | no (`st work` da `not-a-repo`, `acp/works.ts:260-261`) |
| Slots | varios | 1-2 (conversaciones privadas en paralelo) |
| Red | GitHub, npm | solo el backend (`ST_URL`) |

Conclusión: la imagen actual alcanza para el Manager. Lo que no hace falta queda instalado pero sin
uso: no es un riesgo nuevo, porque la sesión ya está aislada (`CapDrop: ["ALL"]`,
`no-new-privileges`, `dockerManager.ts:982`, `:998`). Lo que conviene **sacar** es el protocolo de
desarrollo y `coordinar`, porque cuestan contexto en cada turno.

## 9. Aparte: `owner_user_id` y usuarios (para #866)

- **Todo se filtra por dueño.** Cada lectura de ACP usa `owner_user_id`, y un agente lo hereda de
  su fila (`routes/acp.ts:233`). Un Manager por usuario (8.5) queda aislado por construcción si
  cada usuario tiene el suyo.
- **`/agents` filtra datos.** Le da a cualquier agente la lista completa de agentes del dueño, con
  su `projectId` (`routes/acp.ts:409`). Con colaboradores no cambia nada (sigue siendo del mismo
  dueño), pero conviene saberlo.
- **Lecturas por nombre de agente, no por proyecto.** `st task next` (`acp/continuation.ts:200-202`)
  y las esperas (`acp/externalWaits.ts:825`) leen por nombre o por agente. Un agente que cambia de
  proyecto sigue viendo lo que tenía asignado en el anterior.
- **El código de error de «sin proyecto» no es uniforme.** Tareas y conocimiento dan 409, secretos
  da 404, y `/agents`, `/works`, `/messages`, `/waits` y `/tasks/next` dan 200 con menos datos. Un
  Manager sin proyecto va a encontrar los tres comportamientos.
