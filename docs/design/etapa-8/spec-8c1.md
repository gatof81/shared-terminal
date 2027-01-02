# Etapa 8C.1 — Encargos con criterio: tipo de encargo y espera conjunta

Especificación de `@architect` para las tareas #1770 (espera), #1771 (tipos) y el backlog #1759
(modos por proyecto). La persona decidió (#14911) que este paso va **antes** de Colaboración entre
proyectos. **Es una propuesta de alcance: nada de esto está autorizado para implementar** hasta que
la persona lo apruebe; el deploy de backend, con su GO.

Se apoya en [spec-8c.md](./spec-8c.md) (**8C**) y no la repite: todo lo que acá no se nombra queda
como en 8C.

**Marcas.** **[C]** leído en el código de `main` en `d2e601a3` (rutas relativas a `backend/src/`).
**[D]** decisión de esta especificación. Nada se corrió. Los ejemplos son ficticios (T = la
conversación de la persona con el Manager, X = el tema del proyecto destino, R = el mensaje de la
persona que originó los encargos).

## 0. Alcance en una pantalla

1. **Tipo de encargo.** Cada encargo dice qué es: **consulta** (por defecto), **propuesta** o
   **ejecución**. El equipo lo lee en el encabezado y la persona en la tarjeta.
2. **Bajo una consulta o una propuesta, el backend rechaza dos cosas:** crear el objetivo del
   pedido y crear un trabajo nuevo. Sin objetivo no hay alcance que aprobar. El resto (no
   implementar, no usar un trabajo que ya existía) lo pide el encabezado y queda en el protocolo
   del equipo: el backend no lo impide (§2.3).
3. **Ejecución, solo con dos llaves de la persona:** el proyecto en el modo «también encarga
   ejecución» (apagado por defecto) **y** la confirmación del texto exacto en la tarjeta, antes de
   que salga. Lo demás de 8C no cambia: el alcance lo sigue aprobando la persona en el proyecto.
4. **Espera conjunta.** El Manager puede pedir que las respuestas de un mismo pedido lo despierten
   **una sola vez**: cuando todos los encargos terminaron, fallaron o se cancelaron, o cuando
   venció el plazo. Recibe un solo bloque con cada resultado y quién no contestó.
5. **Mientras espera, la tarjeta avanza sola** («2 de 3 respondieron · espera hasta las 18:30»),
   sin modelo. La persona puede tocar «Consolidar ahora» y cortar la espera.
6. **Sin infraestructura nueva:** la espera es una fila de `external_waits` (la tabla de los
   recordatorios y las esperas de GitHub), revisada por la ronda que ya corre cada 60 s. El borrador
   de una ejecución es una fila ya terminada en T, como la de un recordatorio. Ni tabla, ni cola,
   ni estado nuevo de mensaje; el reclamo y `waitReason` no se tocan.
7. **Una migración (v69):** una columna, los modos recodificados, un trigger nuevo y el de respuesta
   con una condición más (§5, §9.5). Dos PR:
   backend (una release, con GO) e interfaz.

## 1. Lo que hay hoy [C]

| Qué | Hoy | Ancla |
| --- | --- | --- |
| Cada respuesta de un encargo despierta al Manager | El trigger la escribe `pending` en T | `migrations.ts:1392-1410` (v68) |
| El «no terminó» y el cancelado, igual, por código | `noticeUnfinished` | `acp/agents.ts:2873-2921` |
| El Manager ve el estado de los encargos hermanos en cada turno | `managerEncargos` en el reclamo | `routes/acp.ts:372-381` |
| Permiso de encargar: apagado o encendido | `manager_projects.can_send` | `migrations.ts:1357`; `acp/managerSend.ts:131-141` |
| El encargo no lleva tipo | — | `acp/managerSend.ts:23-31` |
| Una fila escrita ya terminada en T, sin turno ni modelo | `writeDone` (recordatorios, líneas del resumen) | `acp/agents.ts:1683`; `acp/reminders.ts:438-454` |
| Ronda cada 60 s que no depende de GitHub ni de una sesión | `WaitReader.tick`: vencimientos, recordatorios, resumen | `acp/externalWaits.ts:1873-1915` |
| El espacio personal no usa la entrega genérica de esperas | El resumen cierra sus esperas con `delivery` puesto y hace su propia pasada | `acp/digest.ts:21-30` |
| Una espera abierta mantiene ocupado su tema | `wait-open` | `acp/conversations.ts:136-139` |
| `external_waits.kind` no tiene lista cerrada en la base | `CHECK (kind != '')` | `migrations.ts:1724` |
| Una sola espera abierta por agente, tipo y referencia | `idx_external_waits_one_open` | `migrations.ts:2051` |
| Un agente crea el objetivo de un pedido una vez por pedido y proyecto | `tasks.create` con `goal` | `acp/tasks.ts:715`, `:899-933` |
| Un agente crea un trabajo solo desde una ejecución suya | `POST /works` | `routes/acp.ts:1013` |

## 2. Tipo de encargo

### 2.1 Dónde va y quién lo elige

- `agent_messages.request_type`: `consulta`, `propuesta` o `ejecucion`. Vacío en todo lo que no es
  un encargo del Manager, en un aviso (`--notice`) y en los encargos de 8C ya enviados, que quedan
  como estaban (sin restricción). Que un aviso vaya sin tipo no lo hace «de 8C»: nunca habilita
  objetivo ni trabajo (§2.3).
- Lo elige el Manager al enviar: `st send … --type consulta|propuesta|ejecucion`. **Sin la opción
  es `consulta`.** El protocolo le dice: ejecución solo si la persona pidió, en ese mensaje, que
  se haga; ante la duda, consulta o propuesta.
- El tipo no se cambia después. Pasar de una propuesta a hacerla es un pedido nuevo de la persona
  al Manager (otro encargo, de ejecución) o un mensaje suyo en X, que es su propia autorización.

### 2.2 Cómo lo ve el equipo

El dato `encargo` del reclamo suma el tipo; el encabezado dice una de tres frases (un runner
anterior muestra la de 8C):

- **consulta:** « · consulta del Manager por un pedido de la persona: respondé con lo que sabés o
  podés leer. No implementes ni abras tareas o trabajos.»
- **propuesta:** « · pedido de propuesta del Manager por un pedido de la persona: investigá y
  respondé con una propuesta (alcance, riesgos, tamaño). No implementes: lo decide la persona.»
- **ejecución:** « · encargo de ejecución del Manager, con el texto confirmado por la persona:
  seguí el circuito del proyecto; el alcance lo aprueba la persona, como siempre.»

### 2.3 Qué impone el backend

**Consulta y propuesta no abren trabajo [D].** Cuando un agente, en una ejecución cuya raíz tiene
encargos del Manager hacia su proyecto y **ninguno habilita**: habilita solo un encargo que no es
aviso (`notice = 0`) y es de ejecución o de 8C, sin tipo. Un aviso cuenta como encargo del Manager
bajo esa raíz, pero nunca habilita, aunque vaya sin tipo; un aviso de 8C en vuelo, solo, queda
rechazado (del lado seguro). El rechazo es de los agentes: el objetivo que crea la persona pasa.

| Intenta | Respuesta |
| --- | --- |
| Crear el objetivo del pedido (`st task goal`) | `409 encargo-no-implementation` `{type}` |
| Crear un trabajo (`st work new`) | El mismo 409 |

El mensaje del 409: «esto es una consulta (o propuesta): respondé con tu texto; si hace falta
implementar, decilo y lo decide la persona». Sin objetivo no hay alcance que aprobar ni tareas que
cuelguen de ese pedido. Una lectura por `idx_agent_messages_root`, solo en esas dos rutas.

**Qué no impide el backend, y queda en el encabezado y el protocolo del equipo:** en esa misma
ejecución un agente todavía puede usar un trabajo que ya existía (`st send --work <id>`), crear
una tarea bajo una épica que ya estaba, o escribir en el checkout principal. Nada de eso nace del
encargo ni recibe de él una autorización, y cerrarlo exigiría marcar toda la ejecución como de
solo lectura, que es otro tamaño de cambio. Por eso la documentación y la interfaz dicen
exactamente esto — «no puede abrir un objetivo ni un trabajo nuevo» — y no «no puede implementar».

La diferencia entre consulta y propuesta es lo que se le pide al equipo, no un permiso distinto.

**Ejecución: modo del proyecto + confirmación del texto [D]** (resuelve #1759).

- Los tres modos del proyecto, en Ajustes del Manager: **«Solo lee»** · **«Consulta y pide
  propuestas»** · **«También encarga ejecución, con tu confirmación»**. No hay modo de ejecución
  sin confirmación. Se guardan en `manager_projects.can_send` como 0, 2 y 3, para que una imagen
  de 8C los lea apagados (§9.5).
- `PUT /manager/projects` acepta `modes` (`{proyecto: 0|2|3}`, solo proyectos de la lista; si no,
  `400 bad-projects`); `GET` devuelve `mode` y sigue trayendo `canSend` (verdadero con 2 o 3).
  Un proyecto que sale de la lista y vuelve empieza en «Solo lee». Nadie gana nada con el deploy.
- **Compatibilidad con la interfaz de 8C.** Esa interfaz manda en cada guardado la lista entera
  de `sendProjectIds`, armada con los `canSend` que leyó, y el PUT de 8C apaga lo que no está
  (`acp/agents.ts:2150-2155` **[C]**). Con 8C.1, un PUT con `sendProjectIds` deja como está lo
  que ya tiene 2 o 3, pasa de 0 a 2 lo que está en la lista y a 0 lo que falta. Por ese camino
  nunca se sube a 3 (V7), y una pestaña vieja no baja un 3 que muestra encendido.
- Enviar con `--type ejecucion` a un proyecto sin ese modo: `403 manager-execution-off` `{project}`.
- Con el modo, **el envío no sale**: pasadas las comprobaciones de 8C §4.1, el backend escribe en T
  un **borrador** — una fila ya terminada (`writeDone`), sin turno, con destinatario, proyecto,
  tipo, texto exacto, raíz y espera en `wait_json` — y responde `202 {draft}`. El Manager le dice a
  la persona que el texto espera su confirmación y **termina el turno**: no retiene nada.
- La tarjeta del borrador muestra el texto exacto, «Enviar» y «Descartar».
  `POST /api/acp/encargos/:draft/confirm` — solo la persona — hace el envío por el mismo `INSERT`
  de 8C (`AcpAgents.managerSend`), con clave `draft:<id>`: confirmar dos veces devuelve la misma
  fila. Todas las condiciones se vuelven a comprobar ahí (lista, modo, destinatario, uno por raíz y
  proyecto, tope de 5). `…/discard` lo marca descartado.
- Al confirmar no hay ejecución en curso, así que lo que 8C lee de ella sale del borrador o se
  evalúa en uno de dos momentos:
  - **Al escribir el borrador** (en el turno del Manager): `execution-ended`,
    `manager-no-request`, la regla de #1773 (un primer encargo a un proyecto solo en el turno que
    es el mensaje de la persona) y `depth-limit`. El borrador guarda la raíz, T y la profundidad
    de ese turno; el encargo sale con esa profundidad + 1.
  - **Al confirmar:** todo lo que va en el `INSERT`, más `chain-budget` con la cuenta de ese
    momento y que T siga viva (`409 conversation-archived` si la persona la archivó después).
- Un borrador vale 24 h (`409 draft-expired`) y hay uno vivo por raíz y proyecto: uno nuevo
  descarta el anterior. El Manager no puede confirmar: la ruta es de la persona.
- Apagar el modo con un encargo de ejecución en cola lo falla con la nota `manager-execution-off`
  y avisa en T, como 8C §4.6; lo que ya corre termina.

**Cambio respecto de 8C, a propósito:** con 8C, un proyecto con «Puede encargarle trabajo» puede
recibir un pedido de implementar. Con 8C.1 ese mismo interruptor queda en «Consulta y pide
propuestas», y ejecutar pide el tercer modo y la confirmación.

### 2.4 Cómo lo ve la persona

En la tarjeta del encargo, junto al proyecto, una etiqueta con texto (no solo color): «Consulta»,
«Propuesta» o «Ejecución». El borrador de una ejecución es una tarjeta distinguible, con el texto a
la vista y los dos botones. El detalle visual lo fija `@designer` antes de implementar.

## 3. Espera por pedido

### 3.1 Las tres formas

| Forma | Qué pasa | Qué se guarda |
| --- | --- | --- |
| **Individual** | Como 8C: cada respuesta despierta al Manager | Nada |
| **Conjunta** | Las respuestas se guardan y actualizan la tarjeta sin modelo; un solo despertar al final | Una fila de `external_waits` |
| **Progresiva** | Es la conjunta vista por la persona: la tarjeta muestra cada resultado apenas llega y ofrece «Consolidar ahora» | Lo mismo: **no es un tercer valor** |

La espera es **del pedido de la persona** (la raíz R), no de cada encargo: mientras está abierta,
todos los encargos de R (los avisos no cuentan: no tienen respuesta) entran en ella.

### 3.2 Dónde se guarda y quién la elige

- Una fila de `external_waits` de tipo nuevo `encargos`, interno (nunca declarable por
  `POST /waits`, como `at`): en el espacio personal, del Manager, `conversation_id` = T, `root_id`
  = R, `ref` = el id de R, `message_id` = el turno del Manager que la abrió, `expires_at` = el
  plazo. El índice único existente garantiza una sola abierta por raíz.
- La elige el Manager: `st send … --joint [--within 90m]`. El primer envío con `--joint` bajo R la
  abre, **en la misma escritura que el encargo** (o que el borrador, §2.3): un envío rechazado no
  deja una espera suelta. Los siguientes se suman y no mueven el plazo (la respuesta del envío dice
  cuál rige). El
  protocolo le indica usarla cuando la persona pide una conclusión conjunta de varios proyectos, y
  no usarla para un solo proyecto o para preguntas independientes.
- **Plazo:** por defecto 2 h; mínimo 5 min, tope 24 h. Fuera de rango, `400 bad-within`.
- La persona la ve en T (una línea sobre las tarjetas del pedido: cuántos respondieron y hasta
  cuándo espera) y puede cortarla.

### 3.3 Cómo retiene y cuándo despierta

- **Retener:** el trigger de respuesta y `noticeUnfinished` suman una condición: no escriben nada
  si R tiene una espera `encargos` abierta. El resultado queda en el encargo, donde la tarjeta ya
  lo lee (8C §4.7). Sin espera abierta son idénticos a 8C.
- **Despertar:** una pasada nueva en la ronda existente, al lado de la de recordatorios. Por cada
  espera `encargos` abierta, cierra y despierta cuando se cumple una:

| Condición | Cierra como | Motivo |
| --- | --- | --- |
| El turno que la abrió terminó, ningún encargo de R está en cola o corriendo y R no tiene un borrador vivo | `met` | `all` |
| Pasó `expires_at` | `expired` | `deadline` |
| La persona tocó «Consolidar ahora» (`POST /api/acp/conversations/:cid/encargos/wake {rootId}`, que llama a esta misma pasada) | `met` | `owner` |
| Lo mismo, y todos los encargos de R los canceló la persona o no llegó a salir ninguno (borradores descartados o vencidos incluidos) | `cancelled`, **sin despertar** | — |

- **Orden: primero cerrar, después armar el bloque** (#1774). Con plazo o «Consolidar ahora»
  quedan encargos en curso, y uno puede terminar en ese instante:
  1. La espera se cierra en una sentencia, solo desde `open`, con `delivery` vacío: es la marca de
     «falta el despertar». Desde ahí el trigger y `noticeUnfinished` vuelven a escribir de a una
     lo que termine.
  2. Se leen los encargos de R y se escribe el despertar: **un** pedido de Shared Terminal al
     Manager en T, con la raíz R (así puede insistir con `--again`), `wait_id` y la clave
     `encargos:<id de la espera>`. Un encargo que ya tiene su respuesta o su aviso escrito (terminó
     después del cierre) va en el bloque como «llega aparte», sin su texto.
  3. Se pone `delivery = delivered` y el mensaje entregado.

  Así cada resultado le llega al Manager exactamente una vez: en el bloque o aparte. Una ronda
  cortada entre 1 y 3 se retoma buscando esperas `encargos` cerradas con `delivery` vacío; la
  clave impide un segundo despertar. La entrega genérica de esperas excluye el tipo, como el
  vencimiento genérico; mientras `delivery` está vacío, T sigue ocupada (`wait-open`).
- **El despertar gasta una ronda del presupuesto de R, a propósito:** es un pedido de Shared
  Terminal con `wait_id`, que `chainRequests` cuenta (`acp/agents.ts:2592-2598`), y es un turno
  del modelo. Se escribe siempre, aunque el presupuesto ya esté agotado: no es un envío de un
  agente. Lo que el presupuesto corta es el `--again` siguiente (`chain-budget`).
- Hasta 60 s entre el último resultado y el despertar (la ronda). Se acepta: es ruido frente a lo
  que tarda un equipo, y deja un solo camino.
- No cuenta para el tope diario de activaciones propias ni mira la franja de silencio: es la
  respuesta a un pedido de la persona, y no genera push (8C). Con la automatización detenida en el
  servidor la pasada no corre y la espera sigue abierta.

### 3.4 Qué recibe el Manager

Un solo mensaje, armado al cerrar:

```
Espera conjunta de tu pedido #R: venció el plazo (2 de 3).

— Proyecto A · @architect-a · #N · respondió:
<resultado, hasta 4 000 caracteres; entero con st get N>

— Proyecto B · @architect-b · #M · falló (<nota>)

— Proyecto C · @architect-c · #K · sin respuesta: sigue trabajando. Si termina, te llega aparte.
```

- La primera línea dice el motivo (`todos terminaron`, `venció el plazo`, `lo pidió la persona`).
- Estados posibles por línea: respondió, falló, incierto, cancelado, sin respuesta (en cola o
  trabajando), sin confirmar (un borrador), y «salió de tu lista» — sin texto ni nota del proyecto
  (8C §4.6).
- Tope del bloque: 32 000 caracteres; si no entra, cada resultado se recorta por igual.
- El encabezado del turno sigue trayendo la línea de encargos hermanos de 8C, leída al reclamar.

### 3.5 Bordes

| Caso | Qué pasa |
| --- | --- |
| **Fallo parcial** | Fallido, incierto y cancelado cuentan como terminados. El despertar es uno y los nombra. Si fallaron todos, despierta igual |
| **Respuesta que llega después del cierre** | Ya no hay espera abierta: vuelve como en 8C y despierta al Manager por separado |
| **Reinicio del backend** | La espera es una fila: la ronda del arranque la revisa. Lo que corría queda incierto (8C) y cuenta como terminado. El despertar no se duplica (clave) |
| **Cancelar un encargo en cola** | Cuenta como terminado; si era el último, cierra |
| **Quitar un proyecto de la lista** | Su encargo en cola falla (`manager-revoked`) y cuenta como terminado; el que corre termina y entra al bloque **sin** su texto |
| **Apagar el permiso de encargar** | El de la cola falla; el que corre termina y su resultado sí entra |
| **Borrador de ejecución en un pedido con espera** | Un borrador vivo de R mantiene la espera abierta hasta que se confirma (pasa a ser un encargo más), se descarta o vence a las 24 h. El plazo de la espera corre igual: si vence antes, despierta y el bloque lo nombra «sin confirmar»; confirmado después, vuelve de a uno |
| **`--again` con la espera ya cerrada** | Con `--joint` abre una nueva; sin él, individual |
| **Archivar o borrar T** | `409 in-use`: `request-out` (8C) y `wait-open` |
| **El turno del Manager se corta entre dos envíos** | La espera no cierra mientras ese turno corre; el reintento envía lo que falta (8C V5) |

## 4. Qué queda afuera

| Qué | Dónde va |
| --- | --- |
| Aclaraciones entre el Manager y el responsable, con tope de idas y vueltas | Colaboración entre proyectos, Etapa 1 (#1772) |
| Ejecución sin confirmación del texto | No se ofrece; se revisa antes de colaboradores (8.5) |
| Editar el texto del borrador en la tarjeta | La persona le pide al Manager que lo rehaga |
| Push por un resultado parcial o por el despertar | Sigue sin push (8C) |
| Forma de espera por defecto elegida por la persona en Ajustes | Si el piloto lo pide |
| Mover el plazo de una espera abierta | «Consolidar ahora» alcanza |
| Impedir tareas hijas bajo trabajo ya autorizado por otro pedido | No nace del encargo |

## 5. Migración v69 y rollback

| Objeto | DDL | Para qué |
| --- | --- | --- |
| `agent_messages.request_type` | `TEXT` | §2.1 |
| `manager_projects.can_send` | `UPDATE … SET can_send = 2 WHERE can_send = 1` | Los modos, §9.5 |
| `trg_task_goal_encargo` | `CREATE TRIGGER … BEFORE INSERT ON tasks`: aborta el objetivo de un pedido cuyos encargos a ese proyecto son todos consulta o propuesta | §2.3, §9.5 |
| `trg_agent_message_reply` | `DROP` + `CREATE`: el de v68 más «y R no tiene una espera `encargos` abierta» | §3.3 |

Sin tabla, sin índice nuevo y sin reconstruir nada: la espera usa los índices de `external_waits`
y el tipo `encargos` no pide cambio de esquema **[C]**. Sin espera abierta el trigger es el de v68.

**Rollback a la imagen de 8C sobre la base migrada:**

- El código anterior no escribe las columnas ni abre esperas `encargos`: todo vuelve a 8C.
- Una espera conjunta en vuelo: los resultados que ya llegaron quedan en las tarjetas y **no
  despiertan al Manager**; al vencer el plazo, el código anterior la cierra sin entregar y las
  respuestas posteriores vuelven de a una. No se pierde ni se filtra nada; la persona le pregunta
  al Manager y este lee `st encargos`.
- Los modos, las consultas en vuelo, los borradores y el procedimiento para `@ops`: §9.5. En
  resumen: bajo la imagen de 8C el Manager no puede enviar nada, sin ningún paso manual.

Se prueba antes del deploy con la imagen anterior sobre la base migrada.

## 6. PRs

| PR | Contenido | Talla | Deploy |
| --- | --- | --- | --- |
| **1 · backend** | v69; tipo en el envío, en el reclamo y en el encabezado; `encargo-no-implementation` en objetivo y trabajo; los modos en sus rutas; la lectura de medición (§9.2) y `awaitingOwner` (§9.3); borrador, confirmar y descartar; espera `encargos` (abrir, retener, pasada, despertar, «Consolidar ahora»); tipo, espera y borradores en las lecturas de 8C §4.7 y en `st encargos`; `--type`, `--joint`, `--within` en `st send`; hook y protocolo del Manager; `docs/ACP_AGENTS.md`, `docs/API.md`, `docs/SECURITY.md`, `docs/DEPLOYMENT.md` | M | Backend + runner, con GO |
| **2 · interfaz** | Etiqueta de tipo; tarjeta de borrador; línea de la espera y «Consolidar ahora»; selector de tres modos por proyecto. Criterio de `@designer` antes | S–M | Pages, al mergear |

- Va **después** de que 8C esté en producción y validada (#1754), en su propia release.
- El PR 2 se mergea con la release del PR 1 ya en producción, como en 8C.
- Si el PR 1 crece, se parte por la costura natural: 1a tipos y modos, 1b espera.

## 7. Pruebas mínimas

En `acp/manager8c.sqlite.test.ts`, con SQLite real.

| # | Caso | Espera |
| --- | --- | --- |
| T1 | Envío sin `--type` | `request_type = consulta`; el reclamo trae el tipo |
| T2 | El destinatario de una consulta y de una propuesta crea el objetivo y un trabajo | `409 encargo-no-implementation`, nada escrito |
| T3 | Lo mismo bajo un encargo de ejecución, y bajo uno de 8C sin tipo | Pasa, como hoy |
| T4 | `--type ejecucion` a un proyecto en «Consulta y pide propuestas» | `403 manager-execution-off`; ni fila ni borrador |
| T5 | `--type ejecucion` con el modo | `202`, borrador en T; **ningún mensaje en el proyecto, ningún tema** |
| T6 | La persona confirma; confirma dos veces; el Manager o un agente llaman a confirmar | Un encargo con el texto exacto; la misma fila; 403 |
| T7 | Confirmar con el modo apagado después, con el proyecto fuera de la lista, con T archivada, con el presupuesto de R agotado, y a las 25 h | Rechazado en cada caso, nada sale |
| T9 | Borrador pedido desde un turno que no es el mensaje de la persona, a un proyecto sin encargo bajo R | Rechazado al escribirlo (#1773); el encargo confirmado sale con la profundidad del turno + 1 |
| T8 | Tras migrar | Los proyectos con `can_send = 1` quedan en 2 y ninguno en 3; los encargos de 8C, sin tipo y sin cambios |
| J1 | `--joint` a A, B y C; responden en orden C, A, B | Cero mensajes al Manager hasta el último; después **uno**, con los tres resultados |
| J2 | A responde, B falla, C no contesta y vence el plazo | Un despertar: A con texto, B falló, C sin respuesta. C responde después: llega aparte |
| J3 | A termina mientras el turno del Manager todavía envía a B | No cierra hasta que el turno termina |
| J4 | La pasada corre dos veces; y se corta entre escribir el mensaje y cerrar la espera | Un solo despertar |
| J5 | Reinicio con uno en cola y uno corriendo | El que corría queda incierto y cuenta; uno en cola sigue; un despertar al final |
| J6 | Quitar A de la lista con su encargo corriendo | A entra al bloque sin texto; el Manager no recibe contenido de A |
| J7 | La persona cancela todos antes de empezar | Espera `cancelled`, ningún turno del Manager |
| J8 | «Consolidar ahora»; lo llama un agente | Despertar con lo que hay, motivo `owner`; 403 |
| J11 | `--joint` con una consulta a A y un borrador de ejecución a B; A responde | No cierra con el borrador vivo. Confirmado y terminado B: un despertar con los dos. Descartado: cierra con A. Solo un borrador y se descarta: `cancelled`, sin turno |
| J9 | Sin `--joint` | Los casos de 8C (V2, V3), sin tocarlos |
| J10 | Archivar T con la espera abierta | `409 in-use` |
| J12 | Vence el plazo (y «Consolidar ahora») y un encargo termina entre el cierre y la lectura del bloque, y entre la lectura y el `delivered` | Le llega al Manager **exactamente una vez**: en el bloque o aparte |
| J13 | La ronda se corta después de cerrar y antes del despertar | La siguiente lo escribe; uno solo |
| J14 | El despertar con el presupuesto de R agotado | Se escribe igual y cuenta una ronda; el `--again` siguiente, `409 chain-budget` |
| Pl | Planes | Las lecturas nuevas van por sus índices (`acp.sqlite.test.ts`); `queue.sqlite.test.ts`, intacto |

**Runner:** `header.test.ts` (las tres frases), `managerHook.test.ts` (`--type`, `--joint`,
`--within` permitidos), `managerProtocol.test.ts`, `stCli.test.ts`.
**Interfaz:** un spec e2e en `desktop` y `mobile` con el backend mock: etiqueta, borrador con
enviar y descartar, línea de la espera que avanza, «Consolidar ahora», selector de modos.
**Validación de `@qa`,** una sola, con sesiones reales: una consulta conjunta a dos proyectos de
prueba con un plazo corto, una ejecución confirmada de punta a punta, y la imagen de 8C sobre la
base migrada antes del deploy. El iPhone real lo valida la persona.

## 8. Qué no se verificó

- Nada se corrió; las anclas son de lectura en `d2e601a3`.
- Que ninguna vista de esperas (Pendientes, `st wait list`) muestre de más una espera `encargos`:
  se revisa en el PR 1 y se filtra como `at` y `digest` donde haga falta.
- Que el vencimiento genérico (`expire`) y la entrega genérica (`deliverPending`) se excluyan bien
  para el tipo nuevo, como ya pasa con `at` y `digest` (`acp/externalWaits.ts:1918-1935`).
- Cómo dibuja hoy el hilo una fila terminada de Shared Terminal con `wait_json` desconocido (el
  borrador, contra el frontend anterior): se mira en el PR 2.
- Si 2 h de plazo por defecto es lo que sirve: se ajusta con el piloto.

## 9. Adenda: consideraciones de la persona al aprobar el alcance (#14931)

La persona aprobó el alcance de 8C.1 y pidió seis precisiones. No amplían el alcance; donde esta
adenda y las secciones anteriores difieren, ya están corregidas arriba. Lo verificado es lectura
del código de `main` en `d2e601a3`; nada se corrió.

### 9.1 Qué impone el backend y qué pide el encabezado

Bajo una consulta o una propuesta:

| | Lo impone el backend | Lo pide el encabezado (protocolo del equipo) |
| --- | --- | --- |
| Crear el objetivo del pedido | **Sí**, rechazado | — |
| Crear un trabajo nuevo | **Sí**, rechazado | — |
| Aprobar un alcance para ese pedido | **Sí**, por consecuencia: no hay objetivo donde aprobarlo | — |
| Usar un trabajo que ya existía | No | Sí |
| Crear una tarea bajo una épica que ya estaba | No | Sí |
| Escribir en el checkout principal | No | Sí |
| Responder con texto y no implementar | No | Sí |

**Regla para todo texto de la interfaz y de la documentación** (nombre del modo, etiqueta de la
tarjeta, ayuda, `docs/SECURITY.md`): no promete más que la primera columna. Vale «no puede abrir
un objetivo ni un trabajo nuevo»; no vale «no puede implementar», «solo lectura» ni «sin riesgo».
El modo se llama «Consulta y pide propuestas» y su ayuda dice: «El equipo recibe el pedido como
consulta: no puede abrir un objetivo ni un trabajo nuevo por él. Que no implemente por otra vía se
lo pide el encabezado». `@qa` lo revisa en el PR 2 contra esta tabla. Un solo-lectura real de la
ejecución queda en backlog (#1783).

### 9.2 Medición del piloto

Con lo que ya se guarda, sin pantalla nueva. El estado de un borrador se deduce de su fila en T:

| Estado | Cómo se sabe |
| --- | --- |
| Confirmado | Existe el encargo con la clave `draft:<id>`; la diferencia de fechas es cuánto tardó la persona |
| Descartado | La marca que deja «Descartar» (o `replaced`, si lo pisó un borrador nuevo) |
| Vencido | Ni lo uno ni lo otro, y pasaron 24 h: se calcula al leer, no se escribe |
| Vivo | El resto |

Una lectura, `GET /api/acp/manager/encargos/stats?since=<fecha>` (la persona, o el Manager para
contárselo; al Manager, solo sus propios encargos y solo cuentas, sin textos), devuelve: borradores por estado; encargos por tipo; y por cada espera cerrada, su
motivo (`all`, `deadline`, `owner`, cancelada), cuántos encargos agrupó y cuántos llegaron aparte
después. De ahí sale el número que importa: **despertares evitados** = encargos agrupados −
esperas que despertaron. No hace falta ningún dato nuevo más allá de la marca de descarte, que
§2.3 ya pide. Es una lectura ocasional, acotada por `since`: no corre en cada cambio.

### 9.3 Una decisión de la persona pedida por un proyecto durante una espera conjunta

**Comprobado en el código [C]:**

- **Una pregunta del equipo a la persona no pasa por el Manager ni por la espera.** Se guarda en
  `agent_questions`, atada al mensaje que el agente está corriendo (`acp/agents.ts:3230-3250`),
  publica su evento y dispara el push «@agente te pregunta», que abre el tema del proyecto
  (`acp/push.ts:173-184`); la pantalla del proyecto trae las preguntas de sus mensajes
  (`routes/acp.ts:1811-1816`). La espera conjunta solo retiene lo que escriben el trigger de
  respuesta y `noticeUnfinished`: una pregunta no es ninguna de las dos cosas.
- **Mientras la pregunta está abierta, el encargo sigue corriendo:** la espera no cierra por
  «todos terminaron» y la consolidación no se corta. El plazo sí corre: si vence, el bloque dice
  «sin respuesta: sigue trabajando» y la respuesta llega aparte.
- **La aprobación de alcance** se da contestando una pregunta o con un mensaje de la persona en el
  proyecto (`acp/tasks.ts:1909-1985`): ninguno de los dos caminos toca la espera. Solo aplica a
  encargos de ejecución (bajo una consulta no hay objetivo).
- **Una tarea bloqueada no avisa a la persona hoy, con o sin 8C.1:** el push de tareas solo cubre
  una épica terminada (`acp/push.ts:276-299`). El bloqueo se ve en el tablero del proyecto y en
  `st overview` del Manager (`acp/changes.ts:671-700`). La espera no lo retiene ni lo empeora.

**El hueco que sí abre la espera conjunta:** si el equipo pide la decisión **en su texto final**
(«necesito que apruebes X») en vez de preguntar, ese texto es el resultado del encargo. En 8C el
Manager se despertaba y se lo contaba a la persona; con espera conjunta queda en la tarjeta, sin
aviso, hasta el cierre.

**Qué se hace, chico [D]:**

- El encabezado de los tres tipos suma: «Si necesitás que la persona decida o autorice algo,
  preguntáselo (llega enseguida); no lo dejes en tu texto final. Un dato que te falta (qué usa,
  cuánto, cuándo) o una aclaración no son decisiones, aunque cambien tu recomendación: van en tu
  texto final con el supuesto que tomaste; le llegan por el Manager». Solo decisiones y
  autorizaciones: un dato pedido por tarjeta dejaba el encargo siguiente del Manager en cola
  detrás de ella hasta que la persona iba a Pendientes (#1822, medido en #1812); con la frase
  acotada, el equipo seguía preguntando un dato «porque cambia la recomendación» (#1829).
- La lectura de encargos (8C §4.7) suma `awaitingOwner` por encargo: hay una pregunta abierta en
  un mensaje de R en ese proyecto (por los índices de raíz y de pregunta por mensaje). La tarjeta
  dice **«Espera una decisión tuya en ‹proyecto›»** con el enlace al tema. Sin modelo; se
  actualiza con el evento de pregunta que ya se publica. En la lectura del Manager no aparece para
  un proyecto que salió de su lista, igual que el texto del resultado (8C §4.6).
- Detectar una decisión pedida en el texto final pediría un modelo: no se hace. La tarjeta muestra
  el resultado apenas llega y la persona tiene «Consolidar ahora».

**No comprobado:** que Pendientes (la vista global) liste una pregunta hecha en un tema abierto
por un encargo igual que cualquier otra del proyecto — leí el backend, no la vista; `@qa` lo mira
con una sesión real. Avisar por push de una tarea bloqueada por la persona sería un cambio aparte.

### 9.4 Plazos: criterio para el Manager

2 h por defecto, sin controles nuevos. Texto para el protocolo (`acp-runtime/manager.mjs`):

> Espera conjunta (`--joint`): usala cuando la persona pide una conclusión de varios proyectos.
> Elegí `--within` según lo que pedís: una consulta que se contesta leyendo, 15 a 30 min; una
> propuesta o una investigación, 2 h (el valor por defecto) y hasta 6 h si es grande; ejecución,
> hasta el tope de 24 h, o sin espera conjunta si va a llevar más. Si la persona dijo para cuándo
> lo quiere, ese es el plazo. Decile siempre hasta cuándo esperás.

### 9.5 Rollback a 8C: no amplía la delegación

**Comprobado [C]:** la imagen de 8C solo deja encargar con `can_send` **igual a 1**: la lista
(`acp/agents.ts:2108`), la condición dentro del `INSERT` (`:2352`), el motivo del rechazo (`:2410`)
y la revocación (`:2202`). Y en 8C un encargo no lleva tipo: quien puede recibir, puede recibir un
pedido de implementar. Con la columna aparte que esta especificación proponía al principio
(`can_execute`), un proyecto en «Consulta y pide propuestas» tenía `can_send = 1`: **al volver a
8C habría quedado habilitado para recibir ejecución sin confirmación.** Se cambia.

**Mecanismo [D]: los modos se codifican en `can_send` con valores que 8C lee como apagado.**

| `can_send` | Modo | Lo que lee la imagen de 8C |
| --- | --- | --- |
| 0 | Solo lee | Apagado |
| 1 | (solo lo escribe 8C) | Encendido — 8C.1 lo lee como 2 |
| 2 | Consulta y pide propuestas | **Apagado** |
| 3 | También encarga ejecución, con confirmación | **Apagado** |

- v69 pasa los `1` existentes a `2`. El código de 8C.1 nunca escribe `1`.
- La interfaz de 8C.1 cambia el modo con un campo nuevo (`modes`), no con `sendProjectIds`: contra
  un backend de 8C no cambia ningún modo (8C ignora el campo y, sin `sendProjectIds`, no toca
  permisos: `acp/agents.ts:2150` **[C]**). Pero no es sin efecto: ver la advertencia de abajo.
- **Advertencia (#1789):** bajo la imagen de 8C, todo guardado de la lista del Manager (con o sin
  `sendProjectIds`, desde cualquier interfaz) y todo archivo de un proyecto corre la revocación
  (`acp/agents.ts:2158`, `routes/projects.ts:86` **[C]**), que falla los encargos en cola de todo
  proyecto que no tenga `can_send = 1` (`acp/agents.ts:2202`) con aviso en T. Con los modos en 2
  o 3, eso son todos. Nunca amplía; se acepta y se documenta.
- Resultado: tras un rollback, planificado o de emergencia, **el Manager no puede enviar nada** a
  ningún proyecto hasta que 8C.1 vuelva. No depende de ningún paso manual.
- **El rechazo de crear el objetivo va en la base**, como trigger de v69 (`RAISE(ABORT)`, el patrón
  de `migrations.ts:1516-1542`), y el código lo traduce al 409: una consulta ya entregada o en
  cola sigue sin poder abrir objetivo bajo la imagen de 8C (ahí se ve como un error, no como el
  409). El rechazo de crear un trabajo vive en el código y **se pierde** durante el rollback.

**Lo que está en vuelo al volver a 8C:**

| Qué | Bajo la imagen de 8C |
| --- | --- |
| Envío nuevo del Manager | `manager-send-off` en todos los proyectos |
| Consulta o propuesta en cola | Se entrega con el encabezado de 8C (sin «no implementes»). No puede abrir objetivo; sí podría crear un trabajo. Sigue, salvo que bajo la imagen de 8C la persona cambie la lista del Manager o archive un proyecto: ahí fallan todas las que están en cola para proyectos en modo 2 o 3, con aviso en la conversación (nunca amplía) |
| Consulta o propuesta corriendo | Ya recibió su encabezado; lo mismo |
| Ejecución confirmada, en cola | Sigue, salvo que bajo la imagen de 8C la persona cambie la lista del Manager o archive un proyecto: ahí fallan todas las que están en cola para proyectos en modo 2 o 3, con aviso en la conversación (nunca amplía) |
| Ejecución confirmada, corriendo | Sigue: la persona ya confirmó el texto |
| Borrador sin confirmar | Línea inerte en T: la ruta de confirmar no existe. **No sale** |
| Espera conjunta abierta | Los resultados quedan en las tarjetas y no despiertan; al vencer, 8C la cierra sin entregar y lo posterior vuelve de a uno |
| Espera cerrada sin despertar escrito | No comprobado qué hace la entrega genérica de 8C con ella: entra en la prueba |

**Procedimiento para `@ops`** (va a `docs/DEPLOYMENT.md` con el PR 1):

1. *Planificado, antes de volver:* pedirle a la persona «Consolidar ahora» en las esperas abiertas
   y enviar o descartar los borradores. Para que ninguna consulta en cola se entregue sin su
   encabezado, pasar los proyectos a «Solo lee»: lo que está en cola falla y avisa (8C §4.6).
2. *Mientras se esté en 8C:* no tocar Ajustes del Manager ni archivar proyectos. Cualquiera de
   las dos cosas falla todos los encargos en cola, también las ejecuciones ya confirmadas (con
   aviso en T; nunca amplía).
3. *De emergencia:* ningún paso previo. La delegación queda apagada por los datos; se acepta lo de
   la tabla.
4. *Al volver a 8C.1:* los modos quedan como se dejaron **solo si la persona no guardó Ajustes
   del Manager bajo 8C**: la imagen de 8C lee 2 y 3 como apagados y, al guardar (aunque sea solo
   la lista de lectura), los pasa a 0. Es un efecto aceptado, del lado seguro: nunca amplía. Un
   proyecto que la persona haya encendido a mano bajo 8C (valor 1) queda en «Consulta y pide
   propuestas». Después de volver, `@ops` le pide a la persona revisar los modos.

**Prueba explícita (R1, en la validación previa al deploy):** con la imagen de 8C sobre la base en
v69 y proyectos en 2 y en 3: todo envío del Manager da `manager-send-off`; una consulta en cola se
entrega y su destinatario no puede crear el objetivo; un borrador no produce ningún mensaje; una
espera abierta vence sin error y la ronda sigue corriendo con una espera cerrada sin entregar; un
PUT de la lista del Manager con encargos en cola (una consulta y una ejecución confirmada) falla
los dos con aviso en T y no cambia ningún modo.

### 9.6 Validación: lo que tiene que quedar probado

Se suma a §7. Los marcados **[S]** además con sesiones reales en la validación de `@qa`.

| # | Qué | Cómo |
| --- | --- | --- |
| V1 | Sin despertares duplicados | J4, J13: la pasada repetida y la ronda cortada dejan un solo mensaje por espera |
| V2 | Resultados concurrentes con «Consolidar ahora» | J12: cada resultado llega exactamente una vez, en el bloque o aparte; dos toques seguidos, un despertar |
| V3 | Respuestas tardías **[S]** | J2: después del plazo llegan de a una y el bloque ya las había nombrado «sin respuesta» |
| V4 | Reinicio del backend durante una espera **[S]** | J5, y reinicio entre el cierre y el despertar (J13) |
| V5 | Revocación con borradores pendientes | Quitar el proyecto de la lista, o bajarlo de modo, con un borrador vivo: confirmar se rechaza, nada sale, y la espera que sostenía se libera |
| V6 | Confirmaciones concurrentes | Dos `confirm` a la vez y `confirm` contra `discard`: un encargo o ninguno, nunca dos |
| V7 | Frontend y backend de versiones distintas | Interfaz de 8C.1 contra backend de 8C (Pages publica antes, o un rollback): sin etiqueta ni línea de espera, el selector de modos no cambia ningún modo, confirmar falla sin efecto; pero ese guardado (como cualquier cambio de la lista o un archivo de proyecto bajo 8C) falla los encargos en cola de los proyectos en 2 o 3, con aviso en T (§9.5, advertencia). Interfaz de 8C en una pestaña vieja contra backend de 8C.1: ve encendidos los proyectos en 2 y 3; su interruptor enciende en 2, nunca en 3; guardar sin tocar un proyecto en 3 lo deja en 3, y apagarlo lo pasa a 0. Interfaz de 8C contra backend de 8C sobre la base en v69: guardar Ajustes pasa 2 y 3 a 0 (efecto aceptado, §9.5 paso 4) |
| V8 | Ninguna espera retiene slots **[S]** | Durante la espera, cero mensajes del Manager corriendo; un mensaje de la persona al Manager en otra conversación corre enseguida (8C V10) |
| V9 | La consolidación reduce ejecuciones **[S]** | El mismo pedido a N proyectos, sin y con `--joint`: turnos del Manager contados en `agent_messages` (N contra 1) y por la lectura de §9.2 |
| V10 | El rollback no amplía la delegación | R1 (§9.5) |
| V11 | Una pregunta del equipo durante la espera **[S]** | Llega por push y se ve en el proyecto sin pasar por el Manager; la tarjeta dice «Espera una decisión tuya»; la espera no cierra ni se corta |

— `@architect` (Shared Terminal)
