# Colaboración entre proyectos · CX·5 — Revisión de viabilidad de la propuesta

Revisión de `@developer` para la tarea #1676 (épica #1675) sobre [`propuesta.md`](./propuesta.md) (CX·3,
`@architect`), leída contra el código de `main` en `7742232`. Es solo investigación: no se cambió código ni
se corrió nada con efecto fuera del trabajo. Las rutas son relativas a `backend/src/` salvo que digan otra
cosa. Marcas: **[C]** leído en el código · **[R]** recomendación · **[S]** sin verificar.

## 0. Resumen

1. **La idea es viable y la frontera no se rompe** (un agente, un proyecto; `chainOfProject` intacto).
   Pero la Etapa 1 **no** es «un tema más y una comprobación más»: por primera vez la respuesta de un
   pedido se escribe en otro tema y otro proyecto que el pedido. Eso cambia el trigger de respuesta, el
   aviso de «no terminó» y las reglas de archivo y borrado de temas.
2. **Tres afirmaciones de la propuesta no se sostienen en el código:** un agente no puede mandar adjuntos
   (`attachments-owner-only`), así que «un mensaje que cruza con adjuntos» no existe para el caso B; `put`
   no sirve para crear una fila con un sha que ya existe; y el trigger de respuesta escribe en el tema del
   pedido, no en T (§6).
3. **La pieza más cara de la propuesta sobra:** releer la relación al reclamar toca la sentencia más
   caliente del backend y obliga a cambiar `waitReason` y su test de equivalencia. Hacer fallar lo
   pendiente **al revocar** da la misma garantía y deja el reclamo y `waitReason` sin tocar (§1.2).
4. **Datos nuevos reales:** 1 tabla, **5 columnas** (no 4), 3 índices y un trigger reescrito.
   `conversations.origin_project_id` es redundante. Falta `agent_messages.reply_conversation_id`.
5. **Etapa 1 recortada** (sin camino de vuelta, sin tope por relación, sin relectura al reclamar,
   compartidos por regla de lectura, responsable y descripción después): cubre B, D y G en **5 PR**, uno
   de ellos M–L. Tal como está escrita son unos **9 PR**, y es una L de verdad.

## 1. Cambio por cambio (§13)

### 1.1 Migración de la Etapa 1 (v64, una sola, aditiva)

La última migración es v63 (`migrations.ts:1291`). Todo lo que sigue es columna o índice nuevo, más un
`DROP`/`CREATE` del trigger, como hizo v46.

| Objeto | DDL | Para qué | Nota |
| --- | --- | --- | --- |
| `project_links` | `(owner_user_id REFERENCES users, from_project REFERENCES projects, to_project REFERENCES projects, created_at, PRIMARY KEY (owner_user_id, from_project, to_project), CHECK (from_project <> to_project))` | La relación | Igual que `manager_projects` (`migrations.ts:1463`) |
| índice | `idx_project_links_to ON project_links(owner_user_id, to_project)` | «Quién tiene relación hacia mí» y el borrado al archivar | La PK solo sirve para buscar por `from` |
| trigger | `trg_project_links_archived AFTER UPDATE OF archived_at ON projects` → `DELETE … WHERE from_project = NEW.project_id OR to_project = NEW.project_id` | Archivar revoca | Igual que `trg_manager_project_archived` (`:1478`). El `OR` no importa: es una escritura rara, no una lectura de cada cambio |
| `projects.lead` | `TEXT` | Responsable | Se valida al enviar (agente que **ahora** está en el proyecto), no con FK |
| `acp_agents.description` | `TEXT` | Descripción de una línea | El tope de 200 va en la ruta |
| `conversations.origin_conversation_id` | `TEXT` | Tema derivado → tema T | **Alcanza con esta.** El proyecto de origen es `conversations.project_id` de T; `origin_project_id` duplica un dato que puede desincronizarse |
| índice | `UNIQUE idx_conversations_origin ON conversations(owner_user_id, origin_conversation_id, project_id) WHERE origin_conversation_id IS NOT NULL AND archived_at IS NULL` | Un tema derivado vivo por (T, destino) y su búsqueda | No hay camino para desarchivar un tema (verificado), así que el índice parcial no puede chocar |
| `agent_messages.reply_conversation_id` | `TEXT` | Dónde va la respuesta de **este** pedido | **No está en la propuesta.** Ver §2.1 |
| índice | `idx_agent_messages_reply_conv ON agent_messages(owner_user_id, reply_conversation_id) WHERE reply_conversation_id IS NOT NULL` | Que T no se archive ni se borre con un pedido suyo pendiente en otro proyecto, y la revocación | Parcial: no pesa en los demás mensajes |
| trigger | `trg_agent_message_reply`: v46 con `conversation_id = COALESCE(NEW.reply_conversation_id, NEW.conversation_id)` y `project_id = COALESCE((SELECT project_id FROM conversations WHERE id = NEW.reply_conversation_id …), NEW.project_id)` | Respuesta al tema T | Con la columna en NULL es **idéntico** a v46: eso es lo que hace verdadero el rollback a la imagen anterior (§13 de la propuesta) |

### 1.2 Etapas

| Etapa | Archivos y funciones | Talla propuesta → corregida | Invariante en riesgo |
| --- | --- | --- | --- |
| **0** Caracterización | `acp/acp.sqlite.test.ts` (casos de `recipient-other-project`, directo, `task-other-project`, compartidos), `acp/shared.sqlite.test.ts` | S → **S**. El laboratorio de `works` sin commits ya tiene respuesta (§6, fila 9); queda solo el de memoria | — |
| **1a** Relación | v64; ruta de dueño nueva para `project_links` (patrón de `manager_projects`); `projects/directory.ts` `archiveProject` (`:300`) para fallar lo pendiente | — → **S** | Archivar: hoy los agentes salen del proyecto y sus mensajes pendientes **siguen en cola** y el reclamo los toma (el reclamo no mira proyecto, `acp/agents.ts:2203`) |
| **1b** Pedido en tema del destino | `routes/acp.ts` `POST /messages` (`:588`; bloque de `:815-828`); `acp/agents.ts` `send` (`:1399`: condición de relación en el mismo `INSERT … SELECT … WHERE`, y `reply_conversation_id` en la comparación del reintento); `acp/conversations.ts`: un `derived(owner, T, destino)` propio (§2.2) y `BUSY`/`FREE` (`:117`) con los pedidos salientes; `acp/agents.ts` `noticeUnfinished` (`:2410`, mismo `COALESCE` que el trigger); regla de un salto | parte de L → **M–L**: es el PR delicado | Toda escritura de `agent_messages` por `AcpAgents` (el tema nuevo también publica su evento de conversación); replay por `clientId` |
| **1c** Revocación | `acp/agents.ts`: un método que, tras el `DELETE` de la relación, pasa a `failed` (nota `link-revoked`) los pedidos `pending` del par, publica y llama a `noticeUnfinished` | Propuesta: relectura al reclamar + `waitReason` → **S**, sin tocar el reclamo | Con esto **`waitReason` no cambia**. Si se lee al reclamar, el mensaje se saltea y queda `pending` para siempre salvo que algo lo falle aparte, `waitReason` necesita un motivo nuevo y `queue.sqlite.test.ts` lo compara. Es la misma garantía por un camino mucho más caro |
| **1d** Compartidos | `routes/acp.ts` `readable` (`:2709`) | S–M → **S** con regla de lectura (§3) | Fuga: la regla mira el par de temas y la relación, no el proyecto |
| **1e** Encabezado | `routes/acp.ts` (armado del mensaje para el runner, `:309`); `acp-runtime/header.mjs` `marker` (`:61`): «pedido de @x del proyecto «A»»; neutralizar en el cuerpo una línea que empiece con `[st-msg` | **S** | — |
| **1f** Interfaz | Ajustes del proyecto (relaciones); en el tema derivado, su origen; en T, la lista de temas derivados (por `idx_conversations_origin`) | **M** (CX·4) | Lecturas de cada cambio: ver §2.4 |
| **1g** Cierre del directo (D5) | `routes/acp.ts:826-828`: sin tema y hacia otro proyecto, 409 | **S**; cambia el test de `acp.sqlite.test.ts:3204` | — |
| 1h Responsable, descripción, `--project` | `routes/acp.ts` `GET /agents` (`:505`), `PATCH` de proyecto y de agente, `bin/st` | **S** cada uno | Al tocar `bin/st`: correr `acp.sqlite.test.ts` entero |
| **2** Contexto publicado | `acp/knowledge.ts` (lectura y `[st-contexto]`), migración con la marca y el proyecto de origen | M → **M** | El `[st-contexto]` «generales **o** de este origen» es un `OR` entre columnas en una lectura por mensaje: dos consultas, no una |
| **3** `--task` y segundo salto | `routes/acp.ts:702-712`; lectura del proyecto de la raíz para el segundo salto | M → **S–M** (el origen del objetivo pasa a la Etapa 1, ver §5) | §4 |
| **8C** Manager | `routes/acp.ts:616`, `:691`; el mismo `derived`; regla «un encargo por raíz y proyecto» de 8C §3.6 | S–M → **S–M**, pero no es «el mismo camino con otra lista»: 8C deduplica por **raíz** y la Etapa 1 por **tema** | Autorización de 8C |

## 2. Lo que no cierra

### 2.1 ¿El trigger puede responder en otro proyecto y otro tema?

**Sí, pero no con los datos que propone la propuesta.** Hoy copia `NEW.project_id` y `NEW.conversation_id`
del pedido (`migrations.ts:2781-2792`): el pedido vive en el tema de Multimedia, así que la respuesta
también caería ahí, dirigida a un agente de A, en una sesión `c:<tema de Multimedia>` del agente de A.
**[C]**

- Hace falta saber **por pedido** adónde vuelve. Deducirlo de `conversations.origin_conversation_id`
  dentro del trigger obliga a distinguir, en el mismo tema derivado, el pedido de A de los pedidos
  internos del equipo de Multimedia (cuyas respuestas sí se quedan ahí). Con el proyecto *actual* del
  remitente no alcanza: un agente cambia de proyecto. Una columna `reply_conversation_id` que escribe
  solo la ruta al cruzar es explícita y no depende de nada que cambie.
- Hay **dos** escritores de respuestas, no uno: el trigger y `noticeUnfinished` (`acp/agents.ts:2410`, que
  también escribe el aviso de cancelado). Si solo cambia el trigger, un pedido fallido o cancelado avisa
  en el tema equivocado.
- **T puede desaparecer mientras espera:** hoy no se archiva un tema con mensajes `pending`/`running`
  (`BUSY["message-active"]`, `acp/conversations.ts:118`), pero el pedido saliente no está en T. Sin
  extender `BUSY` con `reply_conversation_id`, la persona archiva o borra T y la respuesta cae en un
  tema archivado (el trigger no lo comprueba) o queda huérfana.

### 2.2 ¿La clave determinista entra por la creación idempotente de temas?

**No: necesita un camino propio.** `conversations.create` (`acp/conversations.ts:316`) exige un
`clientRequestId` UUID v4 y guarda un hash de `(proyecto, título)`. El título del tema derivado sale del
de T, que se puede renombrar: el segundo pedido después de un renombre daría `409 idempotency-conflict`.
Además, si la persona archiva el tema derivado, el siguiente pedido tiene que abrir otro, y la clave de
creación no se puede reusar. **[C]**

Camino propio **[R]**: `INSERT … ON CONFLICT DO NOTHING` contra `idx_conversations_origin` (con un
`client_request_id` aleatorio, que es `NOT NULL`), relectura por ese índice y `publish` del evento de
conversación. El tema se crea en una sentencia anterior a la del mensaje: si el mensaje se rechaza
(presupuesto, relación revocada justo antes), queda un tema vacío. Es inofensivo y se acepta.

### 2.3 Bandeja, estado de lectura y push de un tema creado por el backend

| Qué | Qué pasa hoy con un tema así | ¿Hace falta algo? |
| --- | --- | --- |
| Lista de temas | Aparece en el proyecto destino con `read_at` NULL: todo lo que tiene cuenta como no leído (`UNSEEN_OTHERS`, `:49`) | No |
| Pendientes | Solo cuenta preguntas abiertas, corridas inciertas, presupuestos y **resultados de mensajes de la persona** (`inbox`, `:700`). Un tema sin mensajes de la persona nunca aparece por resultados | No para la Etapa 1; decirlo en CX·4 |
| Push | Solo preguntas, incertidumbre, esperas, recordatorios, resúmenes y presupuesto (`acp/push.ts`) **[C]**. Ni el tema nuevo ni sus mensajes avisan, igual que cualquier pedido entre agentes de hoy | No: si avisara, cada pedido entre agentes despertaría el teléfono |
| Silenciar | Funciona como en cualquier tema | No |

La propuesta dice «Notificaciones, historial, búsqueda: no hay nada nuevo que construir» (§3.2). Es cierto
para el tema derivado. **No lo es para T**: ahí llega una respuesta cuyo pedido no está en T, que es
justamente lo que el comentario del 409 quiere evitar (`routes/acp.ts:815-818`). La lista de temas
derivados en T (1f) es lo que lo resuelve.

### 2.4 Índices y regla de planes

| Lectura | ¿Corre en cada cambio? | Índice |
| --- | --- | --- |
| Comprobación de la relación al enviar | No (una vez por envío) | PK de `project_links` |
| Relectura al reclamar (si se mantuviera) | **Sí**: el reclamo de cada slot inactivo | Tres búsquedas por PK por candidato en la sentencia más caliente. Otra razón para no hacerla |
| Hilo de T con los pedidos salientes como tarjeta por mensaje | Sí | **Rompe la regla** si se escribe `conversation_id = T OR reply_conversation_id = T`. Haría falta un `UNION ALL` con dos índices. La lista de temas derivados por `idx_conversations_origin` lo evita |
| Lista de temas derivados de T | Sí | `idx_conversations_origin` |
| `BUSY` de T y revocación | No | `idx_agent_messages_reply_conv` (parcial) |
| Tope de 5 pendientes por relación (si se mantuviera) | No, pero en el `INSERT` | Pide `origin_project_id` + otro índice + `CROSS JOIN` hacia los mensajes. Ver §5 |

## 3. Compartidos al cruzar (§5)

**`put` del mismo sha no alcanza, y el supuesto de partida tampoco.**

- Un agente **no adjunta**: `POST /messages` responde `400 attachments-owner-only` a un agente
  (`routes/acp.ts:621`). Comparte con `st share` y escribe una referencia `shared:<id>` en el texto. No hay
  un «mensaje con adjuntos que cruza»; habría que buscar las referencias dentro del texto de la respuesta,
  y el trigger no puede hacerlo.
- `put` (`acp/shared.ts:304`) recibe una subida (`tmpPath`), la hashea y la renombra. No existe una forma
  de insertar una fila apuntando a un sha que ya está. Haría falta un método nuevo.

**Alternativa [R]: una regla de lectura, sin filas nuevas.** En `readable`, un agente lee un compartido
de otro proyecto si su mensaje en curso está en el tema T y el archivo es del tema derivado de T (o al
revés), y la relación sigue en pie. Una búsqueda por PK.

| Aspecto | Fila nueva al cruzar (propuesta) | Regla de lectura (recomendada) |
| --- | --- | --- |
| Código | Método nuevo con la cuota en el mismo `INSERT`, y decidir qué filas cruzan | Unas líneas en `readable` |
| Cuota | Cuenta en los dos proyectos (son los mismos bytes en disco) | Cuenta en quien lo compartió |
| Borrado | Independiente por fila; la colección libera el contenido cuando ninguna lo nombra (`collect`, `:907`) **[C]** | Si el dueño lo borra, el otro deja de leerlo. Para quedárselo, el agente de A lo baja y lo vuelve a compartir: eso **es** la fila nueva con el mismo sha, por el `put` de siempre y solo cuando A decide incorporarlo |
| Backup | Sin costo extra: el tar lleva `DISTINCT sha256` (`backup.ts`, `snapshotShas`) **[C]** | Igual |
| Revocación | Lo ya copiado queda | Corta la lectura en el acto |

## 4. `--task` de quien pide hacia otro proyecto (§4)

**Ningún trigger de presupuesto cambia.** `trg_task_request_counted`, `trg_task_request_refunded` (v58,
`migrations.ts:1339`) y la condición de presupuesto del `INSERT` de `send` (`acp/agents.ts:1456-1462`) se
basan solo en `task_id`: ninguno mira el proyecto. **[C]** Lo que cambia es la ruta (`task-other-project`,
`routes/acp.ts:702-712`). La herencia de la tarea en curso (`:798-801`) debería seguir sin cruzar: solo
`--task` explícito.

Lo que sí cambia sin tocar código, porque hay lectores por `agent_messages.task_id` que no miran proyecto:

| Lector | Efecto con un pedido de Multimedia en la tarea de A |
| --- | --- |
| `acp/continuation.ts:134-140` | La tarea de A figura «en curso» o «con pregunta» mientras Multimedia trabaja. Es lo deseable: no hay continuación mientras espera |
| `acp/tasks.ts:2216-2238`, `:2749-2761` | `st task show` y Pendientes por tarea muestran el mensaje y las preguntas de Multimedia **bajo la tarea de A** |
| `acp/tasks.ts:1201`, `acp/budgets.ts:78` | Los tokens de Multimedia suman en el subárbol de A |
| Subpedidos de Multimedia a su equipo | No heredan la tarea (no la ven): gastan las 40 rondas de la raíz de A |

Talla: **S** más un caso por lector.

## 5. Qué recortaría de la Etapa 1

| Pieza | ¿Hace falta para B, D o G? | Qué haría |
| --- | --- | --- |
| Camino de vuelta desde el tema ajeno (§3.1 paso 5) | No. Multimedia pide la aclaración **en su respuesta** y A vuelve a escribir por el mismo tema | **Sacarlo.** Ahorra una segunda regla de alcance, mensajes de agentes ajenos en T y respuestas en sentido inverso |
| Relectura de la relación al reclamar | No | **Reemplazarla** por fallar lo pendiente al revocar o archivar (1c) |
| Tope de 5 pendientes por relación (`link-busy`) | No | **Sacarlo.** Con un solo dueño ya acotan la profundidad 6, las 40 rondas por raíz y el presupuesto de tarea. Volver a medirlo si un servicio se satura |
| Fila nueva de compartido | B necesita leer en los dos sentidos | Regla de lectura (§3) |
| Tarjeta de pedido saliente por mensaje | No | Lista de temas derivados en T |
| `conversations.origin_project_id` | No | Se deduce de T |
| Responsable, descripción, `--project` | No: se escribe por nombre y `st agents` ya lista a todos | PR propios después del núcleo (1h). La persona decide si entran en la Etapa 1 |
| Origen del objetivo por mensaje y proyecto (8C §3.5) | **Sí, y la propuesta lo deja para la Etapa 3.** Si Multimedia abre un objetivo para el pedido, su origen es la raíz de A (`originOf`, `acp/tasks.ts:693`); si A ya abrió el suyo, Multimedia recibe `409 origin-other-project` (`:932`) **[C]** | **Pasarlo a la Etapa 1**: reemplazar `idx_tasks_origin` (`migrations.ts:2401`) por `(owner_user_id, project_id, origin_key)`. Es S y le sirve también a 8C |

**Etapa 1 recortada, en 5 PR** (cada uno con sus tests de `acp.sqlite.test.ts`):

1. v64 + relación (ruta de dueño, trigger de archivo) + origen del objetivo por proyecto. **S–M**
2. Pedido en el tema del destino: tema derivado, relación en el `INSERT`, `reply_conversation_id`, trigger
   y `noticeUnfinished`, `BUSY` de T, un salto, encabezado con origen. **M–L**
3. Revocación y archivo: fallar lo pendiente con aviso. Regla de lectura de compartidos. **S**
4. Interfaz: relaciones en Ajustes, origen en el tema derivado, temas derivados en T. **M**
5. Cierre del directo hacia otro proyecto (D5). **S**

Tal como está escrita, la Etapa 1 suma además relectura al reclamar con `waitReason`, camino de vuelta,
tope por relación, método de compartido nuevo y responsable, descripción y `--project`: unos **9 PR**, y el
núcleo pasa de M–L a L.

## 6. Afirmaciones falsas o sin verificar

| # | La propuesta dice | Según el código | Marca |
| --- | --- | --- | --- |
| 1 | §5: «un mensaje que cruza con adjuntos crea una fila nueva… **[C]**» | Un agente no puede adjuntar (`routes/acp.ts:621`) y `put` no crea filas sobre un sha existente (`acp/shared.ts:304`) | **Falso** |
| 2 | §3.1.4: «la respuesta vuelve sola (el trigger ya existe **[C]**) y se escribe en el tema T» | El trigger existe, pero escribe en el tema y el proyecto del pedido (`migrations.ts:2781-2792`) | **Falso** sin la columna nueva |
| 3 | §2.1: la relación «se lee en la misma sentencia de cada envío, **de cada reclamo** y de cada lectura… como `manager_projects` **[C]**» | `manager_projects` se lee en cada pedido HTTP; ningún reclamo lo lee (`acp/agents.ts:2203`) | **Sin verificar**: el [C] no cubre el reclamo |
| 4 | §11 y §13: «1 tabla, 4 columnas»; «ninguna diferencia de arquitectura con hoy» | 5 columnas, 3 índices y el trigger de respuesta reescrito; la respuesta cambia de alcance, algo que hoy no pasa nunca | **Subestimado** |
| 5 | §4: el origen por mensaje y proyecto «de 8C §3.5 **[C]**» | Lo verificado es el defecto; la corrección no está hecha y hace falta ya en la Etapa 1 (§5) | **Mal ubicado** |
| 6 | §3.2: notificaciones, historial y búsqueda «las de cualquier tema» | Cierto en el destino. En T llega una respuesta sin su pedido (§2.3) | **Parcial** |
| 7 | §9: 8C es «el mismo camino, con su lista en lugar de la relación» | 8C deduplica por raíz y proyecto (8C §3.6), no por tema; y abre `manager-no-send` y `manager-owner-only` | **Parcial** |
| 8 | §3.3: «gasta el presupuesto de quien pide» | Cierto, y más de lo que se ve: los subpedidos del equipo de Multimedia fuera de una tarea suya gastan las 40 rondas de la raíz de A | Cierto, con esa consecuencia |
| 9 | §8: «**[S]** que `works` funcione sobre un repo sin commits» | No funciona: la comprobación previa resuelve `HEAD^{commit}` y responde `bad-base` (`acp/works.ts:84-85`, `:273`). El `git init` necesita además un commit vacío inicial. Sin remoto, el `fetch` falla y se ignora | **Resuelto** leyendo el código; no se corrió |
| 10 | §13: rollback «volver a la imagen anterior deja las filas inertes» | Cierto solo si el trigger nuevo es idéntico a v46 cuando `reply_conversation_id` es NULL: el backend no rechaza una base con migraciones más nuevas que su código (`db.ts` `migrateDb`) | Cierto, con esa condición |
| 11 | §7: memoria nativa por directorio | Sigue sin verificar | **[S]** |
| 12 | §2.1: archivar borra la relación «en la misma sentencia (trigger, como v60)» | Viable. Pero lo pendiente hacia un proyecto archivado no falla solo: hoy el reclamo lo toma igual (§1.2, 1a) | Incompleto |

## 7. Qué no se verificó

- Cómo dibuja hoy el frontend una respuesta cuyo pedido no está en el hilo, y un remitente que no es del
  proyecto del tema (CX·4).
- Ningún caso se corrió: todo sale de leer el código y los tests.
- Los apartados citados de [`inv-tecnica.md`](./inv-tecnica.md) (PR #1543) y
  [`inv-aislamiento-riesgos.md`](./inv-aislamiento-riesgos.md) (PR #1542) siguen sin mergear: sus enlaces
  se rompen hasta entonces.

— `@developer` (Shared Terminal)
