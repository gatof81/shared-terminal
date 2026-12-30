# Colaboración entre proyectos · CX·1 — Auditoría técnica de lo existente

Investigación de `@developer` para la tarea #1678 (épica #1675). No cambia código, configuración ni
producción, y no se corrió ningún experimento con efecto fuera del trabajo. Todo sale de leer el código de
`main` en `7742232`, con referencias `archivo:línea` (rutas relativas a `backend/src/` salvo que digan otra
cosa) o la sección del documento. Lo que no se comprobó dice **sin verificar**. Los nombres de los
ejemplos son genéricos: «Producto A», «Marketing», «Multimedia».

Ya hay trabajo previo, que acá se cita y no se repite: el modelo de identidad y permisos de la Etapa 8
(`docs/design/etapa-8/inv-identidad-aislamiento.md`, de ahí salen las anclas de una versión anterior; acá
van las actuales) y el Manager (`docs/ACP_AGENTS.md` §4k). El lado de seguridad (por qué existe cada
restricción y qué pasa si se abre) le toca a QA en #1679. Este documento describe el mecanismo.

## 0. Resumen

1. **Hoy dos proyectos no colaboran; se tocan apenas por un costado.** Un agente que trabaja en un tema
   (que es como trabaja casi siempre: la interfaz solo publica en temas y las continuaciones van al tema de
   la tarea) no puede pedirle nada a un agente de otro proyecto. Recibe `409 recipient-other-project` y no
   se escribe nada (`routes/acp.ts:819-824`, test `acp.sqlite.test.ts:2852`). El «mensaje directo» entre
   proyectos existe solo para corridas sin tema (`routes/acp.ts:826-828`, test `:3204`), y en la práctica
   no se dan.
2. **Cuando el pedido directo sí sale, no lleva casi nada.** No tiene tema, ni tarea (`task-other-project`),
   ni secretos (`chain-outside-project`). Un archivo compartido con `st share` queda sin proyecto y solo
   lo lee su autor. En la interfaz se ve únicamente en el Archivo del agente. La respuesta vuelve (trigger
   v46), pero también como mensaje directo.
3. **Todo el modelo cuelga de `acp_agents.project_id`, un solo valor.** Tareas, conocimiento, compartidos,
   secretos, trabajos, esperas y continuaciones preguntan «¿es el proyecto actual del agente?». La única
   lectura transversal que existe es la del Manager (`readableProject`, `acp/agents.ts:1922`), que es
   **solo lectura** y está hecha a medida de un perfil.
4. **Ya existen dos cosas que valen tal cual para servicios compartidos.** El conocimiento **global**
   (`project_id NULL`) lo leen todos los proyectos y lo escribe solo la persona (`acp/knowledge.ts:8-9`,
   `:303-307`). La cadena con raíz (`root_id`) y sus presupuestos está pensada justamente para pedidos que
   atraviesan agentes.
5. **Un proyecto sin repo ya funciona** para tareas, conocimiento, compartidos y secretos. Le faltan las
   esperas de GitHub (`no-repo`) y los trabajos, que piden que el workspace del agente sea un repo git
   (`acp/works.ts:78`). Lo que pesa para un equipo sin código es otra cosa: cada agente es un contenedor
   completo con su workspace.
6. **«Un agente para varios productos» hoy es separación organizativa, no real.** Sesiones ACP,
   transcripciones y cwd sí se separan por conversación y por trabajo. La memoria nativa, `HOME`, `/tmp`,
   las credenciales y el contenedor son uno solo.
7. **Archivos grandes:** el tope es de 25 MiB por archivo, 95 MiB por video (por el límite de 100 MB de
   Cloudflare) y 2 GiB por proyecto. Todo va al backup sin deduplicar entre noches. Un video de cientos
   de MB no entra por la interfaz sin cambiar la forma de subir.

## 1. Inventario por capacidad

| Capacidad | Cómo funciona hoy | Referencia |
| --- | --- | --- |
| **Proyectos** | `projects(project_id, owner_user_id, name, archived_at, repo, automation, deploy_source, deploy_env, continuation, kind, read_*)`. Para crearlo basta un nombre y un `clientRequestId`. Tope: 50 vivos por dueño. «Borrar» archiva: los agentes salen del proyecto, sus secretos se borran y sus esperas se cancelan | `migrations.ts:3108-3116` (v19), `:1018-1031` (v44), `:1085-1095` (v49), `:1158-1166` (v54), `:1228-1232` (v60); `projects/directory.ts:20`, `:128-216`, `:300-312` |
| **Agentes** | `acp_agents(agent_id, session_id UNIQUE, owner_user_id, name UNIQUE por dueño, runtime, model, project_id, effort, max_concurrency, parallel_conversations, profile, context_epoch)`. **Un agente está en a lo sumo un proyecto.** Cambia con `PATCH /api/acp/agents/:name {projectId}` (solo la persona): cancela sus esperas y conserva sesión e historial | `migrations.ts:3035-3044`, `:750`, `:1233-1234`; `routes/acp.ts:1586-1646`; `acp/agents.ts:993-1013`; ACP_AGENTS §4 |
| **Perfiles / roles** | Perfil `developer` \| `manager`, que no cambia nunca (trigger). No hay **rol** por agente: la columna `project_agents.role` se borró en v51. El «rol» de cada agente vive en su `~/.claude/CLAUDE.md`, que la persona edita desde la interfaz | `routes/sessions.ts:204-208`; `migrations.ts:1419-1424`, `:93-99`, `:1111-1119`; `acp/agentDisk.ts:3`, `:47`; `routes/acp.ts:1867-1897` |
| **Identidad y token (`ST_TOKEN`)** | `acp1.<agentId>[.w.<work>\|.c.<conv>].<hmac>`, HMAC con una subclave HKDF de `SECRETS_ENCRYPTION_KEY`. No se guarda: se recalcula en cada uso. El token del runner sirve solo para `/runner/*` y el de sesión para todo lo demás de `/api/acp` (más el túnel del navegador). Escribir exige un mensaje en curso en esa sesión (`409 execution-ended`). Lo que alcanza cada grupo de rutas está en la tabla 1.1 | `acp/agents.ts:681`, `:1349-1390`; `routes/acp.ts:245-272`, `:383-411`; ACP_AGENTS §5 |
| **Mensajería y alcance** | `agent_messages.project_id` es el alcance: un proyecto o directo (NULL). La persona elige el tema. Un agente no elige nada: hereda alcance y conversación del mensaje que está corriendo. Desde un tema, un destinatario de otro proyecto da `409 recipient-other-project`; sin tema, sale directo | `routes/acp.ts:571-914` (en especial `:819-828`); ACP_AGENTS §4, §4b |
| **Raíz, profundidad, rondas** | `root_id = cur.root_id ?? cur.id`, puesto por el backend. `depth ≤ ACP_MAX_DEPTH` (6). Sin tarea, como mucho `ACP_MAX_CHAIN` (40) pedidos por raíz, y esa cuenta **no mira el proyecto**. Solo la persona reencola | `routes/acp.ts:791-813`; `acp/agents.ts:97-99`, `:678`; ACP_AGENTS §3, §4c |
| **Tareas, jerarquía, dependencias, presupuestos** | Épica > historia > tarea > bug, con padre e hijo del mismo proyecto. `dep` solo entre tareas del mismo proyecto. Presupuesto por tarea (`ACP_TASK_BUDGET` 40) y por objetivo (`ACP_GOAL_BUDGET` 150), controlado en el INSERT por trigger. Aviso al 80 % | `acp/tasks.ts:414-415`, `:1520-1608`; `acp/agents.ts:100-101`; `migrations.ts:2115-2124`; ACP_AGENTS §4c |
| **Delegación** | Controla una tarea el coordinador de la raíz o el responsable de una épica o historia ancestro (`ctlSql`). El revisor puede abrir un bug y cerrar la tarea. El responsable nunca se aprueba a sí mismo | `acp/tasks.ts:427-433`, `:757`, `:812`, `:1384`, `:1488`; skill `coordinar` |
| **Esperas y reactivación** | `st wait pr\|run\|deploy\|comment` exige que el proyecto del agente tenga repo. Una espera se entrega solo si el destinatario sigue en ese proyecto (`WAIT_DELIVERY_GUARD`). Al cerrarse una dependencia avisa `trg_task_deps_met`. Las continuaciones exigen un responsable del proyecto. Las esperas de un agente que cambia de proyecto se cancelan (`agent-left-project`) | `acp/externalWaits.ts:285-376`; `acp/agents.ts:612-621`; `migrations.ts:2026-2032`, `:2130-2197`; `acp/continuation.ts:58`, `:127`; `acp/continuationEngine.ts:346-362`; ACP_AGENTS §4f-bis, §4h |
| **Slots, cola, trabajos** | De 1 a 4 slots por agente y `ACP_MAX_RUNNING` (6) en todo el backend. La clave de sesión es `w:<work>` o `c:<conversación>`. El claim **no mira el proyecto**. Un trabajo es un worktree `.st/ctx/<id>` en la rama `work/<id>` con 100 puertos propios; su `project_id` es el del destinatario y solo lo delega un agente de ese proyecto | `acp/agents.ts:312-316`, `:2174-2235`; `acp/works.ts:1-41`, `:494-505`; `routes/acp.ts:736-748`; ACP_AGENTS §3b, §3c |
| **Adjuntos, compartidos, biblioteca** | Un solo almacén `shared_files` con `project_id` (NULL = directo), direccionado por contenido en `<WORKSPACE_ROOT>/.shared/<sha256>`. Topes: 25 MiB por archivo, 95 MiB por video, 2 GiB por proyecto (o por dueño, para lo directo), 10 adjuntos por mensaje. Un borrado lógico se recupera durante 30 días; la colección es manual. Entra al backup. Lo detalla el §6 | `acp/shared.ts:7`, `:33-67`, `:291`; `migrations.ts:2304-2327`; `backup.ts:265-336`; ACP_AGENTS §4e |
| **Conocimiento (`st know`)** | `knowledge` + FTS, con dos ámbitos: proyecto y **global** (`project_id NULL`). Un agente lee su proyecto y lo global, y escribe solo en su proyecto (30 por día). Lo global lo escribe solo la persona. Una entrada de un agente nace «por verificar». El `[st-contexto]` ofrece hasta 5 títulos | `acp/knowledge.ts:8-9`, `:250`, `:303-330`, `:482`; `migrations.ts:1704-1760`; ACP_AGENTS §4i |
| **Memoria nativa del agente** | `~/.claude` → `workspace/.st/claude-state`. La memoria está en `projects/<slug del repo>/memory/` y es **una por agente**, compartida entre sus slots, conversaciones y trabajos: esta misma sesión, que corre en el worktree `.st/ctx/cx-audit`, usa la memoria de `-home-developer-workspace`. La persona la lee desde la interfaz | `session-image/entrypoint.sh:338-342`; `acp/agentMemory.ts:27-31`; ACP_AGENTS §2a |
| **Sesiones ACP y transcripciones** | Un archivo de sesión por clave: `.st/acp/conv/<id>.json`, `.st/acp/ctx/<work>.json` o `session.json`. Se reanuda si coinciden perfil y época. Las transcripciones son `.jsonl` en claro bajo `.st/claude-state/projects/…`. Los logs del runner están en `.st/acp/log/` (30 días) | `acp-runtime/runner.mjs:61-70`, `:916-943`; `docs/SECURITY.md` «Claude CLI state at rest» |
| **Directorios de trabajo y temporales** | cwd de una conversación: el checkout principal. cwd de un trabajo: su worktree. `/tmp/st-tmp/<id>/`, `/tmp/st-attach/` y `/tmp/st-shared/` se podan a los 7 días. `/tmp` es del contenedor y se comparte entre slots | `acp-runtime/runner.mjs:69`, `:152`, `:260-264`, `:1127-1141`; `acp-runtime/bin/st:1025-1037` |
| **Skills, MCP, config por agente** | Skills compartidas: `acp-runtime/skills/` (hoy solo `coordinar`), que el slot 1 copia a `~/.claude/skills` de **cada** agente. Las propias y las del proyecto se instalan desde un commit de GitHub. El runner abre la sesión con `mcpServers: []`; los MCP propios van con `claude mcp add -s user` y quedan en `~/.claude.json`, que es por agente. `CLAUDE.md` y `settings.json` también son por agente | `acp-runtime/runner.mjs:200-240`, `:931-934`; `acp/agentSkills.ts:23-26`; `acp/agents.ts:749-761`; ACP_AGENTS §2a |
| **Secretos de proyecto** | `project_secrets`, con AES-256-GCM; como mucho 64 por proyecto. Solo los lee un agente del proyecto, con un mensaje en curso y una **cadena del proyecto** (`chainOfProject`). `st secret run` los pasa como variables de entorno del proceso. Archivar el proyecto los borra | `migrations.ts:870-889`; `routes/acp.ts:2084-2162`; `acp/agents.ts:2137-2147`; `acp/projectSecrets.ts`; ACP_AGENTS §4d |
| **`st` CLI** | Cliente de `/api/acp` con el token de la sesión. No tiene estado propio | `acp-runtime/bin/st`; ACP_AGENTS §5 |
| **Eventos, `/ws/acp`, push** | El hub agrupa los sockets **por dueño** y manda todo, sin filtrar por proyecto: filtra el cliente. Un agente no tiene socket. El push va siempre a la persona, con enlace al proyecto y la conversación del mensaje | `acp/ws.ts:1-60`; `wsHandler.ts:123-167`; `acp/push.ts:32-36`, `:107-112` |
| **Acceso del Manager** | Lista `manager_projects` (la escribe la persona y se lee en cada pedido) más `readableProject`. Lee tareas, conocimiento, temas de proyectos autorizados y `GET /agents`. Los envíos están cerrados en ambos sentidos (`manager-no-send`, `manager-owner-only`) y no ve secretos. Su espacio es un `projects` con `kind='personal'`, sin repo (triggers) | ACP_AGENTS §4k; `acp/agents.ts:1886-1984`; `routes/acp.ts:433-438`, `:616`, `:691`; `migrations.ts:1405-1483` |
| **Aislamiento contenedores / workspaces** | Un contenedor por agente. Monta su workspace en rw, `uploads` en ro y `.acp-runtime` en ro. No monta el socket de Docker. `CapDrop ALL`, `no-new-privileges`, límites. **Todas las sesiones comparten `sessions-net`** y se alcanzan por nombre: el diseño supone un solo tenant (riesgo aceptado). El navegador aislado no tiene red | `dockerManager.ts:123`, `:818-930`; `docs/DEPLOYMENT.md:210-226`; `browser/spec.ts:246-281`; `docs/SECURITY.md` |
| **Pantallas de administración** | Alta de agente: modal de nueva sesión (nombre, proyecto, modelo, runtime). Ajustes del proyecto: automatización, secretos, biblioteca, avisos. Ajustes del agente: proyecto, modelo, slots, instrucciones, memoria, skills. Páginas del Manager: Acceso. Admin: usuarios, cuotas, grupos | `frontend/src/newSession.ts:160-204`; `projectSettings.ts`; `projectAutomation.ts`; `acpSettings.ts:666-682`; `agentInstructions.ts`, `agentMemoryView.ts`, `agentSkills.ts`; `managerPages.ts:437`; `admin.ts` |

### 1.1 Qué alcanza un `ST_TOKEN` de sesión

| Grupo de rutas (`/api/acp/…`) | Agente | Ancla |
| --- | --- | --- |
| `GET /agents` | Su proyecto completo; del resto, solo `{name, projectId}` | `routes/acp.ts:504-553` |
| `POST /messages`, `GET /messages[/:id]` | Sí; lee solo lo que va dirigido a él o lo que mandó | `:587`, `:1028-1052`, `:440-441` |
| `/tasks/*`, `/knowledge/*`, `/works` | Sí, de su proyecto actual | `:923-1368` |
| `/waits` (declarar, listar, cancelar) | Sí, de su proyecto, que tiene que tener repo | `:1267-1297` |
| `/secrets`, `/secrets/values` | Solo agente, y solo con una cadena de su proyecto | `:2084-2162` |
| `POST /shared`, `GET /shared/:id` | Sí (lectura según el §2) | `:2635-2780` |
| Temas, bandeja, búsqueda, métricas, biblioteca, plantillas, preguntas, ajustes de agentes y proyectos, `/api/projects`, `/api/sessions` | **No**: solo la persona | `:1586`, `:1864-1922`, `:1971-2026`, `:2168-2524`, `:2781-2789`; `routes/projects.ts:29-60` |

## 2. Qué pasa hoy entre proyectos, medido

Supuesto: **A** es un agente de «Producto A» y **M** uno de «Marketing», los dos del mismo dueño. «Medido» acá
quiere decir que se leyó en el código y en el test que fija el caso. No se mandó ningún mensaje real a
otro proyecto: no hacía falta, porque el código y los tests ya lo cubren, y mandarlo habría despertado a un
agente ajeno a esta tarea.

| Operación de A hacia M o sobre algo de Marketing | Qué responde | Dónde se decide | Test que lo fija |
| --- | --- | --- | --- |
| `st agents` | M aparece solo por nombre, sin estado, cola ni proyecto legible. El CLI imprime el nombre sin «mismo proyecto» | `routes/acp.ts:546-551` | `acp.sqlite.test.ts:9341` (H3) |
| `st send @M` desde un **tema** (el caso normal) | `409 recipient-other-project`; no se escribe nada | `routes/acp.ts:819-824` | `acp.sqlite.test.ts:2838-2852` |
| `st send @M` desde una corrida **sin tema** | `201`, mensaje directo (`project_id NULL`, `conversation_id NULL`) | `routes/acp.ts:826-828` | `acp.sqlite.test.ts:3204` |
| `st send @M --notice` | Igual que el pedido; sin tema, sale un aviso directo | mismo bloque | sin test propio (sin verificar) |
| La respuesta de M | Vuelve sola (trigger `trg_agent_message_reply`), con el alcance del pedido: directa, a la sesión sin tema de A (`from_context`). Si M falla o queda incierto, igual vuelve un `unfinished:*` | `migrations.ts:2780-2792`; `acp/agents.ts:2410-2454`; ACP_AGENTS §3b | `acp.sqlite.test.ts:446` (en el mismo proyecto; para la directa, sin verificar) |
| `st send @M --task <tarea de A>` | `400 task-other-project`. Sin `--task`, el pedido no hereda la tarea y queda sin tarea | `routes/acp.ts:702-712`, `:798-801` | `acp.sqlite.test.ts:4382`, `:5258` |
| `st send @M --work …` | Un trabajo de otro proyecto da `404 work-not-found` (si es de M: `403 work-other-project`) | `routes/acp.ts:736-748` | `acp.sqlite.test.ts:1705`, `:1852` |
| `st get <id>` | Solo lee un mensaje dirigido a A o mandado por A. Uno de Marketing que no le toca da `404 not-found` | `routes/acp.ts:1040-1052` | `acp.sqlite.test.ts:9270` (bloque #209) |
| `st task show <tarea de Marketing>` | `404 task-not-found`, igual que una inexistente | `acp/tasks.ts:531-559` | `acp.sqlite.test.ts:4114` |
| `st shared get <id de Marketing>` | `404`. Lo que M comparta **mientras atiende el pedido directo** queda con `project_id NULL` y solo lo lee M: **A no puede bajar lo que M le manda** | `routes/acp.ts:2643-2652`, `:2709-2722` | `shared.sqlite.test.ts:231`, `:336`, `:354` |
| `st know show <entrada de Marketing>` | `404`. Lo **global** sí lo leen los dos | `acp/knowledge.ts:294-320` | `knowledge.sqlite.test.ts:178` |
| `st wait …` | Solo sobre el repo del proyecto de A; no hay espera de «tarea de otro proyecto». Una espera interna que observe otro proyecto tendría que ir por `ref`, no por `task_id` (k66) | `acp/externalWaits.ts:285-376`; `acp/agents.ts:612-621` | `externalWaits.sqlite.test.ts:320-326` |
| Secretos de M cuando atiende el pedido directo de A | `403 chain-outside-project`: la cadena nació fuera de Marketing | `routes/acp.ts:2102-2125`; `acp/agents.ts:2137-2147` | `acp.sqlite.test.ts:8612` |
| Pregunta de M a la persona durante el pedido | Cuelga del mensaje directo, no del proyecto de M: la persona la ve fuera de los temas (deducido del código, sin verificar en la interfaz) | `acp/agents.ts:2762-2783` | — |

**El pedido directo entre proyectos, en concreto** (cuando sale):

| Aspecto | Hoy |
| --- | --- |
| Alcance | Directo (`project_id NULL`) en los dos sentidos, también en los subpedidos de M a su propio equipo: como el mensaje que corre no tiene proyecto, `inScope` da falso (`routes/acp.ts:826`) |
| Tema | Ninguno. M lo corre en su sesión `session.json` (la que no tiene conversación), sin el contexto de ningún tema suyo |
| Presupuesto | Ninguno de tarea ni de objetivo. Cuenta solo contra `ACP_MAX_CHAIN` (40) de la raíz de A y contra la profundidad 6 |
| Visibilidad en la interfaz | Solo en el Archivo de cada agente (`#/projects/<pid>/archive/@<agente>`). No aparece en ningún tema, tablero ni Pendientes. El push no avisa de pedidos ni de respuestas (solo de preguntas, incertidumbre, esperas y presupuesto: `acp/push.ts:115-298`) |
| ¿La respuesta vuelve? | Sí, como respuesta directa a la sesión sin tema de A. Si A pidió desde un trabajo, vuelve a ese trabajo (`from_context`) |
| ¿Quién lo ve? | La persona en el Archivo, y A y M. Nadie más de los dos equipos |

## 3. Matriz de capacidades deseadas (§3, §4 y §6.1–§6.8 del pedido)

Estados: **existe** (se usa como está) · **reutilizable** (el mecanismo está y hay que apuntarlo a otro lado) ·
**parcial** (con lo que falta) · **falta**. Talla: **S** ≤ 1 PR chico · **M** de 1 a 3 PR, con migración ·
**L** cambia el modelo de alcance o de aislamiento. El punto de extensión prefiere una columna o un valor nuevo
a una entidad nueva (§9 del pedido).

| § | Capacidad deseada | Estado | Qué falta | Punto de extensión | Talla |
| --- | --- | --- | --- | --- | --- |
| 3 | Responsable de un proyecto, al que se le escribe sin saber su nombre | falta | No existe: `projects` no tiene responsable, y el `coordinator` es por objetivo, no por proyecto. Tampoco hay sustituto si está ocupado o detenido (hoy el pedido espera en cola: `waitReason.ts`) | Columna `projects.lead` (nombre de agente) y un destinatario `@lead:<proyecto>` que `POST /messages` resuelve antes de `targets` (`routes/acp.ts:670-688`) | S |
| 4 | Manager: estado consolidado de los proyectos | existe | — | `st changes` / `st overview`, `readableProject` (ACP_AGENTS §4k) | — |
| 4 | Manager: escribirles a los responsables, pedir investigaciones, juntar resultados | falta, a propósito | Los envíos están cerrados en los dos sentidos (8B N2/N5). Abrirlos es una decisión de la persona, no un hueco | `routes/acp.ts:616`, `:691` | S (código) / decisión |
| 6.1 | Relación de colaboración explícita, direccional y revocable entre proyectos, que no se extiende a terceros | falta | No hay ninguna relación entre proyectos. El modelo más parecido es `manager_projects`: una lista que escribe solo la persona, se lee en cada pedido sin cache y se limpia al archivar | Tabla `project_links(from_project, to_project, permisos)` calcada de `manager_projects` (`migrations.ts:1463-1483`) más una función como `readableProject` (`acp/agents.ts:1922`) que la consulte | M |
| 6.1 | Permisos por proyecto antes que por agente | reutilizable | Hoy todo se decide por `acp.current(agent).project_id`: con la relación basta para el primer corte, y por agente queda para después | Las mismas comprobaciones de §2 | — |
| 6.2 | Descubrir proyectos con los que colaboro, sus responsables y qué sabe hacer cada agente | parcial | `st agents` ya lista a todos, pero de los otros proyectos solo da el nombre. La descripción del agente vive en su `CLAUDE.md`, que es privado y no está pensado para mostrarse | `GET /agents` (`routes/acp.ts:546-551`): ampliar la vista de los proyectos relacionados con una descripción corta pública (columna nueva en `acp_agents`) | S |
| 6.3 | Pedido y respuesta entre proyectos, con procedencia, en el tema y visibles | falta | Desde un tema se rechaza (`recipient-other-project`). Sin tema sale directo y queda invisible (§2). Falta un alcance «entre proyectos»: el pedido vive en un tema del proyecto que lo recibe, marcado con el origen, y la respuesta vuelve al tema de quien pidió. La procedencia y la cadena ya las pone el backend (`root_id`, `from_id`) | `POST /messages` (`routes/acp.ts:819-828`); `agent_messages.conversation_id` del lado receptor; trigger de respuesta (`migrations.ts:2780-2792`) | L |
| 6.3 | En los dos sentidos | reutilizable | Sale solo si la relación es simétrica o hay dos relaciones. El mecanismo de envío no distingue sentido | — | — |
| 6.4 | Contexto de producto compartido de forma selectiva (descripción, funcionalidades, estado, roadmap, releases, marca, capturas) | parcial | Ya hay fuentes: conocimiento del proyecto, biblioteca y docs del repo. Falta marcar qué se comparte y con quién. No hay forma de distinguir «planificado / implementado / desplegado / público»: el tablero sabe `done`, el repo sabe mergeado, las esperas de deploy saben desplegado, y nada sabe «público» | `knowledge` (columna de visibilidad hacia proyectos relacionados, `acp/knowledge.ts:303-307`); `shared_files` (íd.) | M |
| 6.4 | Que un equipo sin repo lleve su propia documentación | existe | Conocimiento (4096 bytes por entrada) y biblioteca ya funcionan sin repo (§4) | — | — |
| 6.5 | Delegar una tarea a otro proyecto, con referencia a la de origen, sin duplicar | falta | `tasks.project_id` es uno, y `--task` y `dep` son del mismo proyecto. Sirve como modelo `origin_message_id`, que ya existe en `tasks` (`migrations.ts:2386-2387`). Falta una referencia a la tarea de origen y una lectura reducida para quien pidió | Columna `tasks.requested_by_task` (o un `task_links` de tipo `request`); `tasks.visible` (`acp/tasks.ts:531-559`) con una vista recortada para el proyecto que pidió | M |
| 6.5 | Que quien pidió consulte el estado, agregue información, espere, reciba entregables, pida correcciones y cancele | parcial | Esperar: falta un tipo de espera interno sobre una tarea de otro proyecto (por `ref`, k66). Corregir: el revisor ya abre bugs, pero solo en su proyecto. Cancelar: `st cancel` solo cancela un mensaje que no arrancó | `external_waits` (tipo interno, fuera de la ronda de GitHub); `trg_task_deps_met` (`migrations.ts:2130-2157`) | M |
| 6.5 | Que el ejecutor conserve su organización y sus prioridades | existe | La tarea vive en su proyecto: su tablero, su coordinador y su presupuesto | `acp/tasks.ts:427-433` | — |
| 6.5 | Ciclos (un proyecto → Marketing → Multimedia → el mismo proyecto) | reutilizable | La cadena ya acota la profundidad (6) y las rondas (40 por raíz). `dep` ya impide ciclos, pero solo dentro de un proyecto | `routes/acp.ts:791-813`; `acp/tasks.ts:1583-1608` | S |
| 6.6 | Entregar un archivo a otro proyecto, que lo baje a su workspace | falta | Lo que M comparte en un pedido directo lo lee solo M (§2). Como el almacén ya está direccionado por contenido, «entregar» puede ser una fila nueva en el proyecto destino que apunte al mismo sha, sin copiar bytes | `routes/acp.ts:2709-2722` (`readable`); `acp/shared.ts` `put` (fila nueva con el mismo `sha256`) | S–M |
| 6.6 | Multimedia de cientos de MB | parcial | Tope de 95 MiB por Cloudflare y 2 GiB por proyecto, y todo entra en el backup nocturno. Ver §6 | `acp/shared.ts:33-53`; `routes/acp.ts:2607-2627`; `backup.ts:265-336` | M–L |
| 6.7 | Un agente de servicios que trabaja para varios productos sin mezclarlos | parcial | Sesión, transcripción y cwd ya se separan por conversación y por trabajo. Faltan dos cosas: que el agente esté en más de un proyecto (`project_id` es uno) y separar memoria, `HOME` y `/tmp`. Ver §5 | `acp_agents.project_id`; `acp-runtime/runner.mjs` (cwd por clave) | L |
| 6.8 | Herramientas compartidas (generación de imagen o video, SEO, redes) con credenciales separadas por producto | parcial | Herramienta por agente: skills (desde un commit de GitHub), MCP con `claude mcp add -s user` y CLIs en su contenedor. Credenciales: secretos de proyecto, por cadena. Un agente de servicios que atiende a dos productos tendría que usar las credenciales **del producto que pide**, que hoy son justamente las que `chain-outside-project` le niega. Ver §7 | `acp/projectSecrets.ts`; `routes/acp.ts:2084-2162`; `acp/agentSkills.ts` | M–L |
| H | Proyecto sin repo | existe (casi) | Ver §4 | — | S |

## 4. Proyecto sin repo (caso H)

| Pieza | Qué exige hoy | Referencia |
| --- | --- | --- |
| Proyecto | Solo nombre. El repo, el deploy, la automatización y la continuidad son opcionales y se configuran aparte | `projects/directory.ts:62-85`; `routes/acp.ts:1986`; `acp/externalWaits.ts:739-799` |
| Agente | Una **sesión completa**: contenedor de la imagen de sesión (Ubuntu + Node + Claude CLI + tmux), workspace en el host y runtime ACP instalado. El repo a clonar es opcional (`config.repo`). No puede tener idle TTL | `routes/sessions.ts:182-253`, `:355-365`, `:442-512` |
| Tareas, conocimiento, compartidos, secretos | Funcionan sin repo | `acp/tasks.ts:449-451`; `acp/knowledge.ts:272-277`; `routes/acp.ts:2102-2124` |
| Esperas de GitHub, deploy | No funcionan: `409 no-repo` y `deploy-not-configured`. El lector marca el proyecto `unreadable/no-repo`, que aparece en Pendientes | `acp/externalWaits.ts:186`, `:372`, `:400-404`, `:1956` |
| Trabajos (worktree aislado, puertos) | Piden que el **workspace del agente** sea un repo git (`not-a-repo`); `projects.repo` no influye | `acp/works.ts:78`, `:264-265` |
| Continuidad / automatización | Sin verificar si hacen algo útil sin repo | — |
| Protocolo y skill `coordinar` | Hablan de PR, CI y merge como el camino de cierre. Sin verificar cuánto confunde eso a un equipo sin código | `acp-runtime/skills/coordinar/` |

**Qué limita a un equipo sin código** (Marketing, Multimedia):

- **Costo por agente.** Cada agente es un contenedor con su workspace y su presupuesto de memoria y CPU
  (`dockerManager.ts:848-930`), y entra entero en el backup nocturno (`backup.ts:528`, sin exclusiones).
  No hay agente «liviano» sin contenedor.
- **Sin trabajos aislados.** Sin repo, dos pedidos al mismo agente comparten el checkout principal y
  `/tmp`. Se puede salir con `git init` en el workspace (no hace falta remoto), pero es un truco, no un
  modelo. Sin verificar que `works.ts` funcione con un repo sin commits.
- **Su producto son archivos, no commits.** El lugar natural para su salida es la biblioteca (`shared_files`),
  y ahí mandan el tope de 2 GiB por proyecto y el de 95 MiB por video (§6).
- Un proyecto sin repo ya existe y funciona: el espacio personal del Manager (`kind='personal'`), aunque
  ese tiene además los triggers que se lo impiden (`migrations.ts:1405-1418`).

## 5. Un agente que atiende a varios productos (§6.7)

| Elemento | Cómo se separa hoy | ¿Separación real? | Referencia |
| --- | --- | --- | --- |
| Proyecto | Uno solo (`acp_agents.project_id`). Cambiarlo cancela sus esperas, y lo de antes deja de ser legible para él | — (es la restricción) | `acp/agents.ts:993-1013` |
| Conversación → sesión ACP | Una sesión por conversación (`.st/acp/conv/<id>.json`), con afinidad de slot | **Real** en el contexto del modelo | ACP_AGENTS §3b |
| Trabajo → worktree | Un worktree, una rama, una sesión ACP y un rango de puertos por trabajo | **Real** en archivos del repo y puertos; no en el resto del disco | ACP_AGENTS §3c; `acp/works.ts` |
| Transcripciones | Una por sesión ACP, todas en el mismo `~/.claude` | Organizativa: el agente puede leer cualquiera | `docs/SECURITY.md` «Claude CLI state at rest» |
| Memoria nativa | **Una** por agente: el slug sale del repo principal, también en un worktree (verificado: esta sesión, en `.st/ctx/cx-audit`, usa `-home-developer-workspace`) | **No** separa. Lo que aprende para el producto A lo carga en todos | `acp/agentMemory.ts:27-31`; ACP_AGENTS §2a |
| cwd | Checkout principal (conversaciones) o worktree (trabajos) | Organizativa: el agente puede escribir en cualquier directorio del contenedor | `acp-runtime/runner.mjs:69` |
| `/tmp` | Uno por contenedor. Convención: `/tmp/st-tmp/<id>/` | Organizativa | `acp-runtime/runner.mjs:152` |
| `HOME`, credenciales (`gh`, `ssh`, `~/.claude.json`, MCP) | Uno por agente | **No** separa | `session-image/entrypoint.sh:143-482` |
| Secretos | Los del proyecto actual, por cadena | Real, pero de un único proyecto | `acp/agents.ts:2137` |
| Skills | Las compartidas son iguales para todos. Las propias (`~/.claude/skills`) y las del proyecto (`workspace/.claude/skills`) son del agente o de su repo | Organizativa: el modelo carga todas las del agente en cualquier conversación | `acp/agentSkills.ts:23-26`; ACP_AGENTS §2a |
| MCP | El runner abre cada sesión con `mcpServers: []`. Los MCP del usuario están en `~/.claude.json`, uno por agente | **No** separa: un MCP con la cuenta de un producto lo ve el agente en todas sus conversaciones. Sin verificar si Claude Code los carga en una sesión ACP | `acp-runtime/runner.mjs:931-934` |
| Contexto cargado automáticamente | `CLAUDE.md` del agente y del repo, índice de memoria y bloque `[st-contexto]` (tarea, trabajo, hasta 5 títulos de conocimiento del proyecto) | El `[st-contexto]` sí es por mensaje. `CLAUDE.md` y la memoria son del agente | ACP_AGENTS §3b, §4i |
| Recuperar conversaciones anteriores | Cada conversación reanuda su propia sesión ACP (`session/resume`). La búsqueda en el historial es solo de la persona | Real para el modelo. Pero las transcripciones de las demás siguen en disco y el agente las puede leer | `acp-runtime/runner.mjs:916-943`; `routes/acp.ts:2168-2524` |
| Ejecución en paralelo | Sin `parallel_conversations`, una sola cosa a la vez en el checkout principal | — | ACP_AGENTS §3b |

**Lo que serviría como «contexto por producto»** sin inventar nada nuevo:

- **Conversación → sesión.** Ya da contexto de modelo separado por tema. Si cada producto fuera un tema
  del proyecto del agente, el contexto queda separado. Lo que no separa es la pertenencia (tareas,
  secretos y compartidos siguen siendo de un único proyecto).
- **Trabajo → worktree.** Ya da directorio, rama, puertos y sesión propios. Sirve para producto = repo si
  cada producto es una rama del mismo repo, no si son repos distintos (el worktree sale del repo del
  workspace).
- Para separar la **memoria** de verdad habría que darle a cada producto un cwd con otro slug (otro repo
  o un directorio fuera del repo principal). Sin verificar cómo resuelve Claude Code el slug en un
  directorio que no es git.
- La separación **real** (credenciales, disco, memoria) hoy la da solo **un agente por producto**: otro
  contenedor. El pedido no quiere suponer esa solución (§6.7), pero es la única que hoy es aislamiento
  técnico y no solo organización. Cuesta un contenedor más (§4).
- Un término medio que reutiliza lo que hay: **un trabajo por producto atendido** (worktree, sesión,
  `/tmp/st-tmp/<work>`), con el producto en el `[st-contexto]`. El modelo dejaría de mezclar contextos sin
  querer, pero no hay ninguna barrera técnica: memoria, MCP y credenciales siguen siendo comunes. Sirve
  contra la contaminación accidental, no contra la fuga.

## 6. Archivos grandes (§6.6)

| Límite | Valor | Por qué | Referencia |
| --- | --- | --- | --- |
| Archivo compartido o adjunto | 25 MiB | Tope general | `acp/shared.ts:33` |
| Video mp4/webm/mov | 95 MiB (`ACP_SHARED_VIDEO_MAX_MB`) | Cloudflare rechaza cuerpos de más de 100 MB decimales | `acp/shared.ts:35-49`; ACP_AGENTS §4e |
| Cuota | 2 GiB por proyecto (`ACP_SHARED_QUOTA_MB`), contando solo filas vivas | — | `acp/shared.ts:52-53`, `:276` |
| Ritmo | 30 shares y 300 lecturas por minuto por llamador | — | `routes/acp.ts:127-129` |
| Subida | multer a disco (`.tmp-uploads`), un archivo por pedido, sin subida por partes ni reanudable | — | `routes/acp.ts:2607-2627` |

**Costo en disco y backup.** Cada contenido se guarda una sola vez (sha256) en `<WORKSPACE_ROOT>/.shared/`.
El backup lleva un `shared.tar.gz` con los sha que nombra la base (`backup.ts:265-336`), **completo cada
noche**, sin incremental. Un borrado lógico ocupa lugar 30 días, y la colección es manual. Hoy un backup
pesa unos 12–15 GiB (`docs/design/etapa-7/inv-recursos.md:261`, dato marcado [P] en ese documento), el
NAS guarda 3 diarios y 1 semanal (`ops/backup/st-backup-nas.sh:41-43`) y el nightly no arranca con menos
de 15 GiB libres. El mismo video, guardado además en el workspace del agente, entra **dos veces** (el tar
del workspace no excluye nada: `backup.ts:528`).

**Con videos de cientos de MB:**

- La persona no puede subirlos: Cloudflare corta antes de que llegue al backend. Hace falta subir por
  partes (varios POST de menos de 100 MB que se juntan en el host) o un camino que no pase por el túnel.
- Un agente sí podría generar uno grande (`st share` va por la red de sesiones, no por el túnel), pero el
  backend aplica el mismo tope para que la persona pueda volver a subirlo (`acp/shared.ts:36-43`).
- La descarga en el navegador es a un blob en memoria (ACP_AGENTS §4e): con cientos de MB, en un iPhone
  es un riesgo (sin verificar).
- 2 GiB alcanzan para unos 20 videos de 95 MiB. Cada uno pesa **×4 en el NAS** (3 diarios + 1 semanal) y
  sube 100 MB la escritura de cada noche.
- Recomendación para la #1680: los archivos multimedia grandes, fuera del backup nocturno de la base y
  los workspaces, con su propia política de retención. No es algo para resolver subiendo la cuota.

## 7. Lo que no haría, y riesgos

**No haría:**

| Idea | Por qué no |
| --- | --- |
| Abrir el mensaje directo como canal entre proyectos (sacar el `409 recipient-other-project`) | Queda invisible en la interfaz, sin tarea ni presupuesto propio, con archivos que el otro no puede leer y con preguntas fuera de los temas. Es justamente lo que el 409 corta (comentario en `routes/acp.ts:814-818`) |
| Pasar secretos entre proyectos | `chain-outside-project` (#209) evita que un agente de otro proyecto haga correr un comando con los valores. Si un servicio necesita credenciales, que las use él y entregue el resultado |
| Volver muchos-a-muchos `acp_agents.project_id` como primer paso | Lo leen decenas de puntos (`acp.current(agent).project_id`: tareas, conocimiento, compartidos, secretos, trabajos, esperas, continuaciones, claim de entregas). Es una L con mucho riesgo de fuga; un agente por producto ya resuelve el caso |
| Reusar `readableProject` del Manager para agentes comunes | Está hecho a medida de un perfil de solo lectura y sin envíos; su seguridad se apoya en que nadie más lo tiene (ACP_AGENTS §4k) |
| Usar el conocimiento global como canal entre equipos | Lo escribe solo la persona y lo leen **todos** los proyectos: no sirve para «Producto A ↔ Marketing» sin filtrarle a los demás |
| Subir la cuota de compartidos para los videos | Multiplica el backup por 4 en el NAS y no resuelve el límite de Cloudflare (§6) |
| Una tarea «espejo» en cada proyecto para delegar | Duplica estado e historial (§6.5 del pedido lo pide evitar). Alcanza con que la tarea viva en el ejecutor y guarde la referencia a la de origen |
| Un registro propio de «funcionalidad pública» para Marketing | Duplica lo que ya dicen el changelog o los releases del repo y el deploy. Mejor que el proyecto comparta esa fuente (una entrada de conocimiento que apunte a ella) |
| Separar productos dentro de un agente y llamarlo aislamiento | Memoria, MCP, credenciales y disco son comunes (§5). Si dos productos no pueden verse, tienen que ser dos agentes |
| Un rol o permisos por agente nuevos solo para esto | Hoy el rol es texto en `CLAUDE.md`; agregar un modelo de permisos por rol duplica lo que el proyecto ya acota |

**Qué restricción es de diseño, cuál de seguridad y cuál se puede flexibilizar** (el porqué de las de
seguridad lo desarrolla QA en #1679):

| Restricción | Naturaleza | ¿Se flexibiliza con una autorización explícita? |
| --- | --- | --- |
| Un agente, un proyecto | Diseño (simplicidad) | Sí, pero es una L (§3, fila 6.7) |
| `recipient-other-project` desde un tema | Diseño: que no haya pedidos invisibles | Sí, siempre que el pedido tenga un tema visible en el proyecto que lo recibe |
| `task-other-project`, `dep` del mismo proyecto | Diseño | Sí, con una relación entre proyectos |
| Compartidos y conocimiento por proyecto | Seguridad (fuga) | Sí, con una relación direccional y una marca de qué se comparte |
| `chain-outside-project` en secretos | Seguridad (#209) | No en general. A lo sumo, que un servicio use credenciales propias para un producto relacionado |
| Envíos del Manager cerrados | Seguridad y decisión (8B) | Lo decide la persona |
| `sessions-net` compartida | Riesgo aceptado: un solo tenant | No hace falta mientras todos los proyectos sean de la persona |

**Riesgos de implementación:**

1. **Fuga por la cadena.** Toda extensión tiene que conservar las reglas que el backend ya impone sobre la
   raíz (`root_id`): secretos (`chainOfProject`), presupuesto (`ACP_MAX_CHAIN` no mira el proyecto, así
   que un pedido entre proyectos gasta las rondas del que pidió) y profundidad.
2. **Invariantes de escritura.** Toda tabla nueva que escriba `agent_messages`, `agent_questions` o
   `acp_agents` tiene que publicar su evento por `AcpAgents`, y `waitReason.ts` tiene que acompañar al
   claim (CLAUDE.md → Invariantes). Un alcance nuevo toca los dos.
3. **Índices por dueño.** Las lecturas que corren en cada cambio van por índice; un filtro «mi proyecto O
   el que me pidió» es exactamente el `OR` entre columnas indexadas que la regla prohíbe
   (`acp.sqlite.test.ts` verifica los planes).
4. **Red compartida.** `sessions-net` deja que cualquier contenedor alcance a otro (`docs/DEPLOYMENT.md:210-226`).
   Hoy da igual, porque todo es de la persona. Si «otro proyecto» llega a ser de otra persona (8.5), esto
   pasa a ser bloqueante (lo cubre QA, #1679).
5. **Esperas internas y la ronda de GitHub.** Un tipo de espera nuevo que observe otro proyecto tiene que
   ir por `ref`, tiene que quedar fuera del lector de GitHub y obliga a reconstruir la tabla si agrega un
   `delivery` (k66; `migrations.ts:1673`).
6. **Archivar.** Archivar un proyecto que da servicio a otros corta los pedidos en curso: sus agentes salen
   del proyecto y sus esperas se cancelan. Hay que decidir qué ve el que pidió.

## 8. Qué no se verificó

- Que un aviso directo (`--notice`) entre proyectos esté fijado por un test.
- Cómo ve la persona, en la interfaz, una pregunta hecha durante un pedido directo.
- La continuidad y la automatización en un proyecto sin repo, y `works.ts` sobre un repo sin commits.
- El slug de memoria de Claude Code para un cwd que no es repo git.
- La descarga de archivos de cientos de MB en el navegador del iPhone.

— `@developer` (Shared Terminal)
