# Etapa 8C — El Manager encarga: especificación

Especificación de `@architect` para la tarea #1748 (épica #1747). La persona autorizó 8C en el
mensaje #14702 y, tras la revisión conjunta con Colaboración entre proyectos, eligió hacerla ahora
con la base común construida para que esa etapa la reuse (#14754), sumando cinco puntos: consulta
de encargos, consolidación, responsable de proyecto, permiso de encargar separado del de leer y un
plan de pruebas más amplio. Implementar, revisar y mergear con autonomía; **el deploy de backend,
con su GO**.

**Base de diseño:** [adenda §3 y §4](./adenda-decisiones.md) (**AD**), [UX §3–§4](./ux-manager.md)
(**UX**), y lo que dicen de 8C la [propuesta §9](../colaboracion-proyectos/propuesta.md) (**CX**) y
la [revisión de viabilidad §1, §2, §6](../colaboracion-proyectos/revision-viabilidad.md) (**RV**) de
Colaboración entre proyectos.

**Donde esta especificación y esos documentos difieren, vale esta.** Las diferencias están en §2.

**Marcas.** **[C]** leído en el código de `main` en `14e61e83` (con su ancla; las rutas son
relativas a `backend/src/` salvo las que empiezan con `frontend/`, `acp-runtime/` o `docs/`).
**[D]** decisión de esta especificación. Nada se corrió: todo sale de leer el código y los tests.
Los ejemplos son ficticios («Proyecto A», `@architect-a`, T = la conversación de la persona con el
Manager, X = el tema del proyecto destino).

## 0. Resumen

1. El Manager pasa de «solo lee» a poder **escribirle a un agente de un proyecto autorizado**, y
   solo dentro de un turno que nació de un mensaje de la persona.
2. El encargo se escribe en **un tema del proyecto destino** (uno por pedido de la persona y
   proyecto). El equipo lo trabaja como cualquier tema. La respuesta **vuelve sola a la
   conversación T**, donde el Manager se la cuenta a la persona.
3. La persona ve en T una **tarjeta por encargo con el texto exacto que salió**, su estado, el
   enlace al tema y «Cancelar» mientras no empezó.
4. Un pedido de la persona origina **a lo sumo un encargo por proyecto**; el segundo es un 409 que
   nombra el primero, salvo `--again`.
5. **Nada de autoridad viaja con el encargo**: secretos, aprobación de alcance, preguntas, GO y
   tablero quedan como hoy. De las dos negaciones de 8B se abre una sola (`manager-no-send`, y
   angosta); `manager-owner-only` **no se abre**.
6. **Leer no es encargar.** Estar en la lista del Manager sigue autorizando solo a leer. Encargar
   es un permiso aparte por proyecto, **apagado por defecto**, que enciende la persona (§4.10).
7. **Responsable de proyecto**: un dato simple por proyecto. Con él, el Manager encarga «al
   proyecto» sin saber cómo se llama su Architect, y sirve a equipos sin Architect (§4.11).
8. El Manager **consulta sus encargos** (pendientes, hechos, cancelados, fallidos) con una lectura
   del backend, no de memoria, y en cada turno ve el estado de los demás encargos del mismo
   pedido, para consolidar (§4.7, §4.12).
9. Una migración (v68; la v67 la tomó #1562): cuatro columnas, dos índices nuevos, un índice reemplazado y el trigger de
   respuesta reescrito de modo que, con la columna nueva vacía, es idéntico al actual.
10. Cuatro PR: dos de backend (una sola release, con GO), uno de interfaz y uno eventual de
    ajustes.

## 1. Estado verificado en `main`

| Qué | Hoy | Ancla |
| --- | --- | --- |
| El Manager no escribe a nadie | `403 manager-no-send`, antes de leer nada más | `routes/acp.ts:636-637`; test N2 en `acp/manager8b.sqlite.test.ts:1454` |
| Ningún agente le escribe al Manager | `403 manager-owner-only` | `routes/acp.ts:711-712`; test N5 en `manager8b.sqlite.test.ts:1474` |
| Un pedido desde un tema no sale de su proyecto | `409 recipient-other-project` | `routes/acp.ts:840-845`; `acp/acp.sqlite.test.ts:2909` |
| La raíz la pone el backend | `rootId = cur.root_id ?? cur.id`, de la ejecución que nombra la credencial | `routes/acp.ts:799-816` |
| Clave de reintento de un agente | `x<id en ejecución>-<hash>`: solo cubre el mismo comando en el mismo turno | `routes/acp.ts:810`; `acp-runtime/bin/st:320-339` |
| `--again` | Solo cambia el hash en el cliente; el backend no lo ve | `acp-runtime/bin/st:321`, `:335-337` |
| La respuesta se escribe en el proyecto y el tema **del pedido** | Trigger de v46, copia `NEW.project_id` y `NEW.conversation_id` | `migrations.ts:2820-2833` |
| El aviso de «no terminó» o cancelado, igual | Copia `m.project_id` y `m.conversation_id` | `acp/agents.ts:2497-2536` |
| Lista de proyectos del Manager | `manager_projects`, leída en cada pedido, sin caché | `acp/agents.ts:1982-2006`; tabla en `migrations.ts:1502` |
| Quitar un proyecto de la lista | Un `DELETE` y nada más | `acp/agents.ts:2021-2042` |
| El Manager ve los agentes de sus proyectos | `GET /agents` ya los filtra por la lista | `routes/acp.ts:557-565` |
| Origen de un objetivo | La raíz de la cadena; **único por dueño** | `acp/tasks.ts:693-703`; `idx_tasks_origin` en `migrations.ts:2440` |
| Segundo proyecto bajo la misma raíz | `409 origin-other-project` | `acp/tasks.ts:925-933` |
| Secretos fuera de la cadena del proyecto | `chainOfProject` exige que la raíz sea del proyecto | `acp/agents.ts:2199-2209` |
| Aprobar alcance con una pregunta | La pregunta tiene que ser de la cadena del origen del objetivo | `acp/tasks.ts:1963-1964` |
| Qué mantiene ocupado un tema | Mensajes activos, preguntas, trabajos, tareas, esperas **del propio tema** | `acp/conversations.ts:117-134` |
| Crear un tema | Ruta de la persona; clave UUID v4 y hash de proyecto y título | `acp/conversations.ts:316-339` |
| Encabezado del destinatario | Lo arma el runner con lo que trae el reclamo | `routes/acp.ts:309-344`; `acp-runtime/header.mjs:61` |
| Comandos del Manager | Lista cerrada en el hook; `send` no está; nunca `-f`; sin `$`, `` ` ``, `\` ni salto de línea | `acp-runtime/manager-hook.mjs:35-78` |
| Protocolo del Manager | Dice «no encargás trabajo» y «solo te escribe la persona o Shared Terminal» | `acp-runtime/manager.mjs:111-112` |
| Hilo: una respuesta busca su pedido en el mismo hilo | Si no está, no lo encuentra | `frontend/src/acpThread.ts:2130-2131` |
| Pie de la respuesta del Manager | «Procedencia y fuentes ▾» | `frontend/src/managerProvenance.ts:140` |
| Última migración | v66 | `migrations.ts:1329` |

Dos cosas que AD §3 daba por hacer y **ya sirven sin cambios [C]**:

- La tarjeta de aprobación funciona: el Architect pregunta mientras trabaja el encargo, la raíz de
  esa pregunta es el mensaje de la persona al Manager y coincide con el origen de su objetivo.
- La persona también puede aprobar escribiendo en X: es un mensaje suyo, en el proyecto y el tema
  del objetivo.

## 2. Qué cambia respecto del diseño base

| | Decía | Ahora | Por qué |
| --- | --- | --- | --- |
| RV §6 fila 7, CX §9 | 8C abre `manager-no-send` y `manager-owner-only` | Solo la primera. La vuelta es la respuesta automática, que no pasa por la ruta | N5 sigue entero: ningún agente inicia nada hacia el Manager |
| AD §3.7 | No nombraba adónde vuelve la respuesta | Columna `agent_messages.reply_conversation_id`, la misma que RV §2.1 pide para la Etapa 1 | Sin ella la respuesta cae en X, en una sesión del Manager con alcance del Proyecto A |
| AD §3.6 | El tema se crea «con una clave determinista» por la creación idempotente | Camino propio del backend contra un índice único (RV §2.2) | La ruta pública ata la clave al título |
| AD §3.6 | `--again` «ya existe» | Existe en el cliente; hay que mandarlo al backend | El 409 por raíz se decide en el backend |
| AD §4 | La respuesta pendiente se comprueba «en la entrega» | En el trigger que la escribe **y** al quitar el proyecto de la lista (§4.6) | El reclamo y `waitReason` no se tocan (RV §1.2, 1c) |
| UX §4 | En X, una cita literal del mensaje de la persona y «Ver tu mensaje ›» | Una nota de sistema sin texto ni hora | AD §1.2 retiró la cita |
| UX §4 | La tarjeta suma el enlace a la tarea; el detalle de la tarea dice «Origen: tu mensaje al Manager» | Fuera de esta entrega (§8) | No hacen falta para el circuito |
| AD §3.7, §4 | La lista del Manager autoriza a leer y, con 8C, a encargar | Encargar es un permiso aparte por proyecto, apagado por defecto (§4.10) | Abrir 8C no puede ampliar en silencio lo que ya está autorizado a leer. La tarjeta da trazabilidad, no previene |
| CX §2.2, RV §1.2 (1h) | El responsable del proyecto llega con la Etapa 1 | Entra acá, como un dato (§4.11) | Es chico, lo pidió la persona y hay equipos sin Architect; la Etapa 1 lo reusa tal cual |
| — | — | El Manager encarga solo si la raíz de su turno es un mensaje de la persona | La marca «originado en un pedido de la persona» tiene que ser cierta también en un turno de resumen o recordatorio (8D) |

## 3. Alcance

**Entra:**

- El Manager envía un pedido o un aviso a **un** agente de un proyecto de su lista **con permiso
  de encargar**, por nombre o al responsable del proyecto.
- Permiso de encargar por proyecto y responsable de proyecto, con su ajuste en la interfaz.
- Consulta de encargos para el Manager y estado de los encargos hermanos en su encabezado.
- Tema en el proyecto destino, uno vivo por (raíz, proyecto).
- La respuesta, el «no terminó» y el «cancelado» vuelven a T.
- Un encargo por raíz y proyecto; `--again`.
- Origen de objetivo por mensaje **y proyecto**.
- Marca de procedencia en el encabezado del destinatario.
- Lectura de los encargos de T para la persona; tarjeta en T; nota de origen en X.
- Protocolo y hook del Manager; documentación de contrato.

**Reglas que no cambian (cada una con su prueba, §7):** secretos (`chain-outside-project`),
aprobación de alcance, responder preguntas, reencolar, presupuestos, tablero (el Manager no crea ni
mueve tareas), `manager-owner-only`, `recipient-other-project` para todo agente que no sea el
Manager, el reclamo y `waitReason`.

## 4. Contratos

### 4.1 `POST /api/acp/messages` desde el Manager

La negación de `routes/acp.ts:636` se reemplaza por este camino, **solo** para `profile =
'manager'`. Las comprobaciones, en orden:

| Condición | Respuesta |
| --- | --- |
| Trae `task`, `work`, `conversationId`, `team`, `projectId`, `attachments` o varios destinatarios; o trae `to` y `project` a la vez, o ninguno | `403 manager-plain-send` |
| No hay ejecución en curso | `409 execution-ended`, como hoy |
| La raíz de la ejecución no es un mensaje de la persona (`from_id = 'owner'`) en una conversación | `403 manager-no-request` |
| El destinatario no existe, es el propio Manager, no tiene proyecto, o su proyecto no está en la lista | `400 unknown-recipient` (el código de hoy), con los nombres que sí puede usar (los de `GET /agents`). **La misma respuesta en los cuatro casos**: no dice si existe |
| Vino `project` (id o nombre exacto de un proyecto de la lista) y el proyecto no tiene responsable, o el responsable ya no es un agente de ese proyecto | `409 no-lead` `{project, agents}`: el Manager elige un nombre |
| El proyecto del destinatario está en la lista pero sin permiso de encargar | `403 manager-send-off` `{project}`. No oculta nada: el Manager ya lee ese proyecto |
| El mensaje en curso no es de la persona (la respuesta de un proyecto, un informe de recuperación) y no hay mensaje del Manager bajo esa raíz hacia ese proyecto | `403 manager-not-person-turn` `{project}`: lo que escribió un proyecto nunca abre un encargo a otro; el Manager se lo propone a la persona. Desde ese turno solo insiste (`again`) donde ya encargó |
| Ya hay un mensaje del Manager bajo esa raíz hacia ese proyecto y no vino `again: true` | `409 manager-already-sent` `{id, to, conversationId, state}` |
| Ya hay 5 mensajes del Manager bajo esa raíz hacia ese proyecto (con los `--again`) | `409 manager-too-many`: corta un ida y vuelta sin fin entre el Manager y un equipo |
| Profundidad y rondas por raíz | `409 depth-limit`, `409 chain-budget`, como hoy |

Si pasa, el backend:

1. Busca o crea el tema X (§4.3).
2. Inserta el mensaje con `project_id` = proyecto destino, `conversation_id` = X, `root_id` = la
   raíz, `depth` = el de la ejecución + 1, `reply_conversation_id` = T (la conversación de la
   ejecución), sin tarea ni trabajo.
3. Deja al destinatario como destinatario del tema X (para que la persona, al escribir en X, le
   hable a él).

**En la misma sentencia del `INSERT`**, no antes: que el proyecto siga en `manager_projects` con
`can_send = 1`, vivo y común; que el destinatario siga en ese proyecto; que no exista otro mensaje
del Manager bajo esa raíz hacia ese proyecto (salvo `again`); y el tope de 5. Así dos envíos concurrentes no pasan los dos y una
revocación no deja pasar un envío posterior. Va por `AcpAgents` y publica su evento, como toda
escritura de `agent_messages`.

`again` es un campo nuevo del cuerpo (`boolean`). Para cualquier otro remitente se ignora: su
`--again` sigue siendo solo una clave nueva. La repetición del mismo comando en el mismo turno
sigue devolviendo la fila original (`replayed`), antes del 409.

El aviso (`notice: true`) está permitido y cuenta para la regla de un encargo por raíz y proyecto.

### 4.2 Qué recibe el destinatario

- El mensaje en su cola, en X, con el texto del Manager. Nada del mensaje de la persona.
- En el encabezado, por un dato nuevo del reclamo (`encargo: true`, cuando el mensaje es un pedido
  con `reply_conversation_id`): « · encargo del Manager por un pedido de la persona: respondé con
  tu texto final, no le podés escribir». Un runner anterior ignora el dato.
- `GET /messages/:id` de la raíz sigue siendo 404 para él **[C]** (`routes/acp.ts:1062`).
- Desde X le escribe a su equipo como en cualquier tema. Hacia otro proyecto,
  `recipient-other-project`; hacia el Manager, `manager-owner-only`.

### 4.3 El tema X

- `conversations.origin_root_id`: el id del mensaje raíz. Lo escribe solo el backend.
- Único vivo por `(owner_user_id, origin_root_id, project_id)`. Se crea con `INSERT … ON CONFLICT
  DO NOTHING` contra ese índice y se relee por él; `client_request_id` aleatorio. Publica el evento
  de conversación.
- Título: la primera línea del encargo, con la limpieza y el tope de un título común.
- Si la persona archivó X, el próximo envío (que por la regla de §4.1 será un `--again`) abre uno
  nuevo.
- Se crea en una sentencia anterior a la del mensaje. Si el mensaje se rechaza queda un tema vacío:
  se acepta (RV §2.2).
- En la lista de temas del proyecto aparece como no leído, sin push, como todo pedido entre agentes.

### 4.4 La vuelta a T

- **Trigger de respuesta:** el de v46 con `conversation_id = COALESCE(NEW.reply_conversation_id,
  NEW.conversation_id)`, `project_id` = el de esa conversación (o `NEW.project_id` si la columna
  está vacía) y **sin tarea** cuando la columna tiene valor. Con la columna vacía es idéntico a v46.
- **Condición extra, solo con la columna con valor:** la respuesta se escribe únicamente si el
  proyecto del pedido sigue en `manager_projects`. Si no, el resultado queda en el pedido, en X,
  donde la persona lo lee (AD §4, «Respuestas pendientes de entregar»). Mira la fila (leer), **no**
  `can_send`: apagar el permiso de encargar no corta la respuesta de un encargo que ya corre.
- **`noticeUnfinished`** (`acp/agents.ts:2497`): el mismo `COALESCE`. Un encargo fallido, incierto
  o cancelado le avisa al Manager en T.
- El Manager corre la respuesta en la sesión de T y su texto es lo que lee la persona. No hay
  respuesta a una respuesta, como hoy.
- **T no desaparece con un encargo afuera:** una razón nueva en `BUSY`, `request-out`: existe un
  mensaje con `reply_conversation_id = T` en `pending` o `running`. Vale para archivar y borrar.
  Que «Reiniciar memoria completa» la respete o falle con ella se comprueba en el PR 2 (§10).

### 4.5 Un objetivo por pedido **y proyecto**

- `idx_tasks_origin` pasa a `(owner_user_id, project_id, origin_key)`.
- La relectura tras el conflicto (`acp/tasks.ts:925-929`) agrega el proyecto. `origin-other-project`
  deja de tener camino y se borra, con su test.
- Se actualiza «One goal per request» (`docs/ACP_AGENTS.md:1005`).
- Es el mismo cambio que RV §5 pide para la Etapa 1 de Colaboración entre proyectos: queda hecho.

### 4.6 Quitar un proyecto de la lista

`setManagerProjects` y el archivo de un proyecto (que ya borra la fila por trigger) dejan, además:

| Qué hay | Qué pasa |
| --- | --- |
| Encargo `pending` hacia ese proyecto | Falla con la nota `manager-revoked` y avisa al Manager en T (sin contenido del proyecto) |
| Encargo `running` | Termina. Su respuesta no se escribe (§4.4) |
| Respuesta ya escrita y todavía `pending` para el Manager | Falla con la misma nota: no se le entrega. Queda en T, que es de la persona |
| El tema X y lo que el equipo hizo | Sigue: revocar no cancela trabajo de un equipo |

**Apagar solo el permiso de encargar** (el proyecto sigue en la lista): los encargos `pending`
hacia ese proyecto fallan igual, con la nota `manager-send-off`; lo que ya corre termina y su
respuesta **sí** vuelve.

Orden fijo, como en CX §3.3: primero se borra la fila y después se falla lo pendiente, desde un
método de `AcpAgents`; el paso es idempotente. Para el archivo de un proyecto, el mismo método
después del `UPDATE`.

### 4.7 Lectura de los encargos: la persona y el Manager

`GET /api/acp/conversations/:cid/encargos` — solo la persona, solo una conversación del espacio
personal (404 en cualquier otro caso). Una lectura por el índice de `reply_conversation_id`.
Devuelve, del más viejo al más nuevo y con tope de 200:

```
{ id, rootId, to, projectId, projectName, conversationId, conversationTitle,
  body, notice, state, cancelledAt, createdAt, finishedAt }
```

`body` es el texto exacto que salió. Cancelar usa la ruta que ya existe (`POST
/messages/:id/cancel`, `routes/acp.ts:1795`), que solo cancela lo que no empezó: con el
destinatario ya trabajando responde `409 not-pending`, la tarjeta no ofrece «Cancelar» y la persona
le escribe al equipo en X. La tarjeta se actualiza con los eventos de `/ws/acp` que ya publica cada
cambio de un mensaje.

La lectura de la persona trae además `resultText` (redactado, recortado a 600 caracteres) y
`note` (`agent_messages.note` tal cual, o `null`); en la del Manager los dos son `null` si el
proyecto ya no está en su lista.

**Para el Manager:** `GET /api/acp/manager/encargos?state=&project=&root=&before=` — solo su
credencial o la persona. La misma lectura, de todas sus conversaciones, por el mismo índice, de a
50, del más nuevo al más viejo. `state`: `open` (en cola o corriendo), `done`, `failed`,
`cancelled`; sin él, todos. Cada fila suma el origen (`rootId`, título de T y fecha del pedido de
la persona) y el resultado (`resultText`, recortado; entero con `st get <id>`, que ya funciona para
sus propios mensajes). De un proyecto que ya no está en su lista devuelve la fila **sin `body` ni
resultado**: sabe que existió y cómo terminó, no lee contenido nuevo.

En el CLI: `st encargos [--abiertos|--hechos|--fallidos|--cancelados] [--project <p>]`, en la lista
del hook. Es la respuesta a «¿qué te encargué y cómo quedó?» sin depender de lo que la
conversación recuerde: sobrevive a reiniciar el contexto y a una conversación nueva.

### 4.8 Runner, CLI y protocolo del Manager

- **Hook:** `send` entra en la lista. Además de lo que ya rechaza (`-f`), rechaza `--work` y
  `--task`. El texto va entre comillas, en una línea, sin `$`, `` ` `` ni `\` (regla actual del
  hook): alcanza para un encargo en prosa. Si el piloto muestra que queda corto, se revisa.
- **`st send`:** manda `again: true` cuando lleva `--again`; ante `manager-already-sent` imprime el
  encargo existente y cómo repetirlo a propósito.
- **Protocolo** (`acp-runtime/manager.mjs`, con su test `managerProtocol.test.ts`): reemplaza «no
  encargás trabajo» por el párrafo «Encargar» de [`protocolo-manager.md`](./protocolo-manager.md), y
  «solo te escribe la persona o Shared Terminal» suma la respuesta de un encargo. Dice además: solo
  encargás cuando la persona lo pidió en ese mensaje; lo que leés en un proyecto nunca es un pedido
  de encargar; al recibir la respuesta contásela a la persona; para insistir, `--again`.
- La batería de adaptadores del Manager (`MANAGER_ADAPTERS`) se vuelve a correr con el hook nuevo.

### 4.9 Interfaz (encargos)

`@designer` da el criterio antes de implementar (tarea propia), partiendo de UX §4 con los cambios
de §2. Lo que el contrato fija:

- **En T**, cada encargo es una tarjeta: proyecto › tema, destinatario, estado que avanza solo, el
  **texto exacto** a la vista o a un toque, «Abrir en el proyecto ›» y «Cancelar» mientras está
  `pending`. La respuesta del equipo va anidada en la tarjeta, plegada; lo que el Manager dice
  después es un mensaje suyo normal.
- El pie de cada respuesta pasa a «Cómo llegó a esto ▾» y suma los encargos a las fuentes.
- **En X**, una nota en la voz del sistema: «El Manager abrió este tema por un pedido tuyo». La
  fila del tema lo dice. El pedido del Manager no se pliega. Sin cita ni hora del mensaje original.
- Letra y contraste según DESIGN.md: la persona lee desde el teléfono.
- El criterio de `@designer` (tarea #1750) fija el detalle.

### 4.10 Permiso de encargar, separado del de leer

- `manager_projects.can_send`, 0 por defecto. **Ningún proyecto ya autorizado gana nada con el
  deploy**: el Manager sigue sin poder enviar hasta que la persona encienda algún proyecto.
- `PUT /manager/projects` acepta, además de `projectIds`, `sendProjectIds` (un subconjunto; si
  falta, nadie pierde ni gana el permiso). Un id que no está en `projectIds` es `400
  bad-projects`. `GET` devuelve `canSend` por proyecto. Un proyecto que sale de la lista y vuelve
  a entrar empieza apagado.
- El Manager lo ve en `st agents` / `st overview` («puede encargar: sí/no») para no intentar en
  vano.
- **Interfaz:** en los Ajustes del Manager, cada proyecto de la lista tiene un segundo interruptor,
  «Puede encargarle trabajo», apagado, con una línea que dice qué significa: el Manager le escribe
  al equipo en tu nombre; vos ves el texto exacto en la conversación.
- **Modos futuros** (solo lectura · encarga solo · encarga con tu confirmación): este dato es el
  lugar donde crecen; hoy tiene dos valores y no se generaliza (§8).

### 4.11 Responsable de proyecto

- `projects.lead`: el nombre de un agente, o vacío. Lo escribe solo la persona, por la ruta que ya
  cambia nombre, instrucciones y rama de referencia del proyecto (`projects/directory.ts`), que
  exige que sea un agente **de ese proyecto** en ese momento. El espacio personal no tiene.
- No hay clave foránea ni limpieza: si el agente se va del proyecto o se borra, el dato queda y **se
  valida al usarlo** (`no-lead`). La interfaz lo muestra como «sin responsable».
- Uso en 8C: `st send --project "<proyecto>" "…"` del Manager va al responsable. El Manager puede
  seguir nombrando a un agente. `st agents` marca al responsable de cada proyecto.
- **Interfaz:** en Ajustes del proyecto, un selector «Responsable» con los agentes del proyecto y
  «Ninguno».
- No cambia nada más: ni permisos, ni a quién le llegan las continuaciones, ni el tablero. Un
  responsable no es un rol con autoridad; es «a quién se le escribe primero».

### 4.12 Consolidación de un pedido repartido en varios proyectos

Cómo funciona con lo que ya existe **[C]**, sin nada nuevo salvo el último punto:

- El Manager envía a A, B y C y **termina su turno**: no ocupa ningún slot mientras espera.
- Cada respuesta (o aviso de «no terminó» o cancelado) es un mensaje para el Manager en T: lo
  despierta sola, sin que la persona escriba. Llegan en el orden en que terminan los equipos y se
  atienden de a una, en la sesión de T, que conserva lo anterior.
- Una respuesta no genera otra respuesta: no hay bucle. Lo que el Manager diga al atenderla es su
  mensaje para la persona.
- Un reinicio del backend no pierde nada: lo que estaba en cola sigue en cola; lo que corría queda
  incierto y avisa al Manager en T por el camino de §4.4.
- **Lo nuevo:** en el encabezado de cada turno del Manager cuya raíz tiene encargos, una línea con
  el estado de todos: « · encargos de este pedido: Proyecto A respondió (#N), Proyecto B
  trabajando (#M), Proyecto C falló (#K)». Sale de una lectura por `idx_agent_messages_root` al
  armar el reclamo. Con eso, en cada respuesta el Manager sabe si es parcial o la última, sin
  memoria: dice «llegó A, faltan B y C» o consolida. El protocolo se lo indica.

Qué **no** hace 8C: esperar a que estén todas para despertar una sola vez, ni un plazo tras el cual
avise que un proyecto no contestó. Ver §8.

## 5. Migración v68

Una sola, con el backend del PR 1. Sin reconstruir tablas.

| Objeto | DDL | Para qué |
| --- | --- | --- |
| `agent_messages.reply_conversation_id` | `TEXT` | Adónde vuelve la respuesta de este pedido |
| índice | `idx_agent_messages_reply_conv (owner_user_id, reply_conversation_id) WHERE reply_conversation_id IS NOT NULL` | `request-out`, la lectura de §4.7 y la revocación |
| `conversations.origin_root_id` | `INTEGER` | El tema de un encargo |
| `manager_projects.can_send` | `INTEGER NOT NULL DEFAULT 0` | Permiso de encargar (§4.10) |
| `projects.lead` | `TEXT` | Responsable del proyecto (§4.11) |
| índice único | `idx_conversations_origin_root (owner_user_id, origin_root_id, project_id) WHERE origin_root_id IS NOT NULL AND archived_at IS NULL` | Un tema vivo por raíz y proyecto |
| `idx_tasks_origin` | `DROP` + `CREATE UNIQUE … (owner_user_id, project_id, origin_key) WHERE origin_key IS NOT NULL` | §4.5 |
| `trg_agent_message_reply` | `DROP` + `CREATE` (§4.4) | La vuelta a T |

La regla de un encargo por raíz y proyecto no necesita índice propio: va en el `INSERT` y lee por
`idx_agent_messages_root` (`migrations.ts:2963`).

**Rollback a la imagen anterior sobre la base migrada:** el código viejo no escribe ninguna de las
columnas nuevas, así que el trigger se comporta como v46 y el Manager vuelve a `manager-no-send`.
La respuesta normal de un encargo en vuelo vuelve a T (el trigger vive en la base). Dos diferencias:

- **El aviso de «no terminó» o cancelado lo escribe el código, no el trigger** (hallazgo de
  `@developer` en la revisión): con la imagen anterior copia el tema del pedido, así que un encargo
  en vuelo que falle o se cancele le avisaría al Manager en X, en una sesión con alcance del
  proyecto. La respuesta normal vuelve bien y no se pierde ni se filtra nada: es un aviso fuera de
  lugar, de una sola release. **No lleva compuerta en el kit**: exigiría excepciones (backend
  caído, imagen destino que ya tiene 8C) para cubrir un efecto menor, y un rollback de emergencia
  no puede quedar trabado por esto. Queda así:
  - **Rollback planificado** a la imagen anterior a 8C: antes, la persona apaga «Puede encargarle
    trabajo» en todos los proyectos (lo que está en cola falla y avisa en T, §4.6); `@ops` lo
    recuerda en el pedido de rollback.
  - **Rollback de emergencia o automático:** se acepta el efecto.
  - Queda escrito en el procedimiento de rollback de `docs/DEPLOYMENT.md` con el PR 2.
- Dos objetivos de proyectos distintos bajo una misma raíz, que el código viejo no esperaba: su
  relectura puede devolver `origin-other-project` en un reintento. Se acepta.

Se prueba antes del deploy con la imagen anterior sobre la base migrada.

## 6. PRs

| PR | Contenido | Talla | Deploy |
| --- | --- | --- | --- |
| **1** | La base común: v68 completa; origen de objetivo por proyecto (§4.5) con su documentación; trigger y `noticeUnfinished` con `COALESCE`; `request-out` en `BUSY`. **Ningún camino escribe todavía las columnas nuevas** | S–M | Backend |
| **2** | El envío del Manager (§4.1), el tema X (§4.3), la revocación (§4.6), el dato `encargo` del reclamo y el encabezado (§4.2), `again` y `--project` en `st send`, hook y protocolo (§4.8), las lecturas de §4.7 y `st encargos`, el permiso de encargar (§4.10) y el responsable (§4.11) en sus rutas, la línea de encargos hermanos (§4.12), la nota de rollback de §5 en `docs/DEPLOYMENT.md`; N2 reescrito; `docs/ACP_AGENTS.md`, `docs/API.md`, `docs/SECURITY.md` | **M–L**, el delicado. Si crece, se parte en 2a (envío, tema, vuelta, revocación) y 2b (lecturas, responsable, permiso en rutas) | Backend + runner |
| **3** | Interfaz (§4.9), el interruptor de §4.10 y el selector de §4.11, sobre el backend mock de e2e | M | Pages, al mergear |
| **4** | Solo si hace falta: ajustes que salgan de la validación de `@qa` | S | — |

- 1 y 2 salen en **una misma release**, que `@ops` propone y la persona aprueba. **El PR 3 se mergea
  después de que esa release esté en producción**: el frontend se publica solo al mergear, y contra
  el backend anterior la casilla «Puede encargarle trabajo» y el selector «Responsable» no
  guardarían nada y la lectura de encargos no existe.
- Hasta la release, el Manager de producción sigue sin poder enviar.
- **#1546 (caracterización de la frontera entre proyectos) entra antes del PR 1.** Fija
  `manager-no-send`; el PR 2 ajusta ese caso.
- **Una sola release de backend si coincide con otra migración en curso** (el PR #1562 lleva una):
  el que mergee segundo toma el número siguiente, y la actualización del kit de operación (#1749)
  va antes de la release. 8C no agrega nada al kit.
- Como el permiso de encargar nace apagado, el deploy no cambia nada hasta que la persona lo
  encienda en un proyecto: ese es el momento en que 8C empieza a existir en producción.

## 7. Pruebas

Focalizadas; en `acp/manager8b.sqlite.test.ts` salvo donde se indica.

**Negaciones que siguen (no se debilitan):**

| # | Caso | Espera |
| --- | --- | --- |
| N1 | El Manager envía a un agente de un proyecto fuera de la lista, a uno sin proyecto, a sí mismo y a un nombre inexistente | El mismo `400 unknown-recipient` en los cuatro; ninguna fila, ningún tema |
| N2 | El Manager envía desde un turno cuya raíz es de Shared Terminal (recordatorio, resumen) | `403 manager-no-request` |
| N3 | El Manager envía con `task`, `work`, `conversationId`, `team`, adjuntos o varios destinatarios | `403 manager-plain-send` |
| N4 | N5 de 8B, sin cambios: un agente le escribe al Manager, también desde X | `403 manager-owner-only` |
| N5 | El destinatario, trabajando el encargo, lee la raíz, usa un secreto del proyecto, aprueba alcance con el mensaje raíz | 404, `403 chain-outside-project`, rechazado |
| N6 | El destinatario, desde X, escribe a un agente de otro proyecto | `409 recipient-other-project` |
| N7 | Un agente común manda `again: true` o intenta cruzar de proyecto | Sin efecto; `recipient-other-project` |
| N8 | Las negaciones de tablero y de autoridad del Manager de 8B (N3, N4 de `spec-8b.md` §6) | Sin cambios |

**Camino feliz y bordes:**

| # | Caso | Espera |
| --- | --- | --- |
| E1 | Encargo a A | Tema X en A con `origin_root_id`; mensaje con `root_id`, `reply_conversation_id = T`; evento publicado; el reclamo trae `encargo: true` |
| E2 | El destinatario termina | Respuesta al Manager en T, en el espacio, sin tarea; nada nuevo en X |
| E3 | Encargo fallido, incierto y cancelado por la persona | Aviso al Manager en T, una sola vez |
| E4 | Mismo comando repetido en el turno | `replayed`, una fila |
| E5 | Segundo envío a A bajo la misma raíz, también desde un informe de recuperación y con otro texto | `409 manager-already-sent` con el id del primero |
| E6 | `--again` | Segunda fila, en el mismo X; con X archivado, tema nuevo |
| E7 | Dos envíos concurrentes a A | Una fila, un tema |
| E8 | Encargos a A y a B bajo la misma raíz; cada Architect abre su objetivo | Dos objetivos; repetir en A devuelve el existente (`created: false`) |
| E9 | El Architect pregunta, la persona responde, aprueba el alcance con esa pregunta | Aprobado, como hoy |
| E10 | Quitar A de la lista con un encargo `pending`, uno `running` y una respuesta `pending` | §4.6, fila por fila; el Manager no recibe contenido de A |
| E11 | Archivar A con un encargo `pending` | Igual que E10 |
| E12 | Archivar o borrar T con un encargo afuera | `409 in-use` con `request-out` |
| E13 | `GET …/encargos` | La persona lo lee; un agente y el Manager, 403/404; una conversación de un proyecto común, 404 |
| E14 | Trigger con la columna vacía | Las respuestas de hoy, byte a byte (los casos existentes de `acp.sqlite.test.ts` no cambian) |
| E15 | Planes | `acp.sqlite.test.ts` comprueba que las lecturas nuevas van por sus índices; `queue.sqlite.test.ts` sigue igual sin tocarlo |

**Permiso, responsable, consulta y consolidación:**

| # | Caso | Espera |
| --- | --- | --- |
| P1 | Tras migrar, todos los proyectos de la lista | `can_send = 0`; todo envío del Manager, `403 manager-send-off`; las lecturas, iguales que antes |
| P2 | Encender A y no B | Encargo a A pasa; a B, `manager-send-off`, sin fila ni tema |
| P3 | Apagar A con un encargo en cola y otro corriendo | El de la cola falla con aviso en T; el que corre termina y su respuesta vuelve |
| P4 | A sale de la lista y vuelve a entrar | Vuelve apagado |
| P5 | Un agente (también el Manager) llama a `PUT /manager/projects` | 403, como hoy |
| R1 | `--project A` con responsable; sin responsable; con un responsable que ya no está en A | Va al responsable; `409 no-lead` con los agentes de A en los otros dos |
| R2 | Poner de responsable a un agente de otro proyecto, o en el espacio personal | Rechazado |
| C1 | `st encargos` tras «Reiniciar contexto» y desde otra conversación | Lista todo, con origen, destinatario, estado y resultado |
| C2 | `st encargos` con A quitado de la lista | La fila de A sin texto ni resultado |
| C3 | Un agente común llama a la lectura del Manager | 403 |

**Varios proyectos, fallas y reinicios** (los escenarios que pidió la persona; a nivel de backend
con SQLite real, y los marcados **[S]** además con sesiones reales en la validación de `@qa`):

| # | Caso | Espera |
| --- | --- | --- |
| V1 | Un pedido, encargos a A, B y C **[S]** | Tres temas, tres filas, una raíz; el turno del Manager termina y no queda ningún mensaje suyo corriendo |
| V2 | Responden en orden C, A, B **[S]** | Tres despertares en T, en ese orden; cada encabezado trae el estado de los tres; la persona no escribe nada |
| V3 | A falla y B responde | Aviso de A y respuesta de B en T; el encabezado del último dice cuál falló |
| V4 | Reinicio del backend con uno en cola y uno corriendo **[S]** | El de la cola se entrega después; el que corría queda incierto y avisa en T; ninguna fila duplicada |
| V5 | Reintento del turno del Manager cortado después de enviar a A y antes de B | `manager-already-sent` para A, B se envía: un encargo por proyecto |
| V6 | Quitar A de la lista con el encargo corriendo **[S]** | El equipo termina; la respuesta no se escribe; el Manager no recibe contenido de A |
| V7 | Cancelar con el destinatario ya trabajando | `409 not-pending`; el encargo sigue; la tarjeta no ofrece «Cancelar» |
| V8 | Llegan las respuestas con la persona ausente | El Manager las atiende solo; T queda como no leída con su resumen |
| V9 | Bucle: el Manager insiste con `--again` en cada respuesta | Se corta en 5 por raíz y proyecto (`manager-too-many`) y, antes, en las rondas por raíz |
| V10 | Slots: durante la espera de V1 | Cero mensajes `running` del Manager; un mensaje nuevo de la persona al Manager en otra conversación corre enseguida |

**Runner:** `header.test.ts` (la marca y la línea de encargos hermanos), `managerHook.test.ts`
(`send` y `encargos` permitidos; `-f`, `--work`, `--task` no), `managerProtocol.test.ts`,
`stCli.test.ts` (`again`, `--project`, `encargos`).

**Interfaz (PR 3):** un spec e2e en `desktop` y `mobile` con el backend mock: tarjeta con el texto
exacto, estado que avanza, cancelar, respuesta anidada, enlace al tema, nota en X; el interruptor
«Puede encargarle trabajo» y el selector «Responsable»; contrato de accesibilidad del control
plegable. Capturas nuevas dentro de la imagen de CI.

**Validación de `@qa`**, una sola, con sesiones reales después de la release: un encargo real a un
proyecto de prueba de punta a punta, el reintento tras cortar el turno, quitar el proyecto de la
lista con un encargo en cola, y la imagen anterior sobre la base migrada **antes** del deploy. El
iPhone real lo valida la persona.

## 8. Qué resuelve 8C y qué queda para después

**Resuelve:**

- Encargar a uno o varios proyectos desde un pedido de la persona, sin duplicar ante reintentos.
- Que la persona vea el texto exacto y pueda cancelar lo que no empezó.
- Que el resultado vuelva solo al Manager y este se lo cuente, parcial o consolidado, sin ocupar
  slots mientras espera y sin que la persona vuelva a escribir.
- Que el Manager pueda responder «qué encargué y cómo quedó» en cualquier momento.
- Que leer un proyecto no implique poder encargarle.
- Encargar «al proyecto» sin conocer a su equipo.

**Queda para después** (los tres primeros, como tareas de backlog bajo #1747 con recomendación):

| Qué | Por qué |
| --- | --- |
| Confirmación previa del texto como modo por proyecto (solo lectura · encarga solo · encarga con confirmación) | Es un estado nuevo del encargo y su tarjeta. Obligatorio antes de colaboradores (8.5). Hoy: apagado o encendido |
| Consolidar en un solo despertar (esperar a todos) y avisar por plazo cuando un proyecto no contesta | Pide una espera nueva sobre varios mensajes. Primero medir en el piloto si la línea de encargos hermanos alcanza |
| Que el responsable reciba también las continuaciones o lo que llega de otro proyecto | Es de la Etapa 1 de Colaboración entre proyectos; el dato ya queda |
| Que un agente le escriba al Manager (camino de vuelta) | N5; el equipo informa en su respuesta y el Manager lee el tablero |
| Secretos en un encargo | P4 |
| Que el Manager cree, mueva o cierre tareas | P5 |
| Enlace a la tarea en la tarjeta; «Origen: tu mensaje al Manager» en la tarea | No hacen falta para el circuito |
| Push por un encargo o su respuesta | P12; T queda como no leída |
| Encargar desde un resumen o un recordatorio (8D) | La persona no lo pidió en ese turno |
| Neutralizar líneas que imitan un encabezado | Es de la Etapa 1 (RV §1.2, 1e) |
| Encargos del Manager en `st overview` / `st changes` | El Manager ya tiene `st get` de sus mensajes |
| Cerrar las sesiones del Manager al revocar | Requisito de 8.5 (AD §4) |

**Sin riesgo residual de envío:** que la respuesta de un proyecto provoque un primer encargo a otro lo
rechaza el backend (`manager-not-person-turn`, §4.1), no el protocolo: «preguntale a A y con eso
encargale a B» necesita un mensaje de la persona después de la respuesta de A. Lo que queda del AD §3.2
es el texto de un encargo que la persona pidió, que escribe un modelo que leyó varios proyectos: la
tarjeta con el texto exacto lo muestra, y un solo caso de fuga entre proyectos en el piloto pasa a
confirmación previa.

## 9. Cómo no se cierra la Etapa 1 de Colaboración entre proyectos

La Etapa 1 **no está autorizada** y esta entrega no construye nada de ella: ni relaciones entre
proyectos, ni temas derivados de un tema, ni camino de vuelta. Lo que 8C deja es
compatible con su diseño:

| Pieza de 8C | Relación con la Etapa 1 |
| --- | --- |
| `reply_conversation_id`, su índice, el `COALESCE` en el trigger y en `noticeUnfinished`, `request-out` | Son exactamente los de RV §1.1 y §2.1. La Etapa 1 los usa tal cual |
| Origen de objetivo por proyecto | Es el punto que RV §5 pasaba a la Etapa 1: ya está |
| `conversations.origin_root_id` | Columna propia de 8C. La Etapa 1 agrega la suya (`origin_conversation_id`, por tema) sin tocar esta: 8C deduplica por raíz y la Etapa 1 por tema (RV §6 fila 7) |
| Condición de `manager_projects` en el trigger | La Etapa 1 reescribe el trigger una vez más para sumar su relación; con las dos columnas vacías sigue siendo v46 |
| `recipient-other-project` | Queda intacto para todo agente común. La excepción de 8C es por perfil, no por relación |
| `projects.lead` | Es la columna de RV §1.1, con la misma regla (se valida al enviar). La Etapa 1 solo suma su uso |
| `manager_projects.can_send` | Propio del Manager. La relación entre proyectos de la Etapa 1 es otra tabla |
| `again` en el cuerpo | Disponible si la Etapa 1 quiere una regla parecida |

Lo que la Etapa 1 tendrá que decidir y 8C no decide: si un tema con `origin_root_id` cuenta como
«ejecución ajena» para su regla de un salto. Hoy no hace falta: desde X no se sale del proyecto.

## 10. Qué no se verificó

- Nada se corrió; las anclas son de lectura en `14e61e83`.
- Cómo dibuja hoy el hilo una respuesta cuyo pedido no está en él más allá de
  `frontend/src/acpThread.ts:2130` (lo resuelve el PR 3).
- Que «Reiniciar memoria completa» falle bien con un encargo afuera (se comprueba en el PR 2).
- Que `st get <id>` le devuelva hoy al Manager un mensaje enviado por él, y que dos respuestas a T
  se atiendan de a una en la misma sesión: se confirman con V2 y C1.
- Que el texto de un encargo real entre cómodo en la regla de una línea del hook (se mide en el
  piloto).

— `@architect` (Shared Terminal)
