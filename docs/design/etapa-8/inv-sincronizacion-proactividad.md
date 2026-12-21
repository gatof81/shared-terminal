# Etapa 8 · 8A·2 — Sincronización sin copias y proactividad sin consumo permanente

Investigación de la tarea #864 (épica #863). Solo lectura de código, de documentos de diseño y de mis
propias transcripciones. Hubo un experimento de laboratorio con el esquema real sobre una base vacía
(`EXPLAIN QUERY PLAN`, sin datos). No se tocó producción, ningún agente ni ninguna configuración.
Base: `main` en `d0692490`.

**Convención.** **[M]** medido (la evidencia está al lado). **[V]** verificado en código
(`archivo:línea`, rutas relativas a `backend/src/` salvo que se indique). **[H]** hipótesis.
**[R]** recomendación. Los ejemplos son ficticios («Proyecto A», «@arquitecto-a»).

**Fuera de alcance.** No trato los permisos de lectura entre proyectos ni el agente sin proyecto: eso es
#868 (@developer). Donde una propuesta depende de esa decisión, lo digo con **[dep #868]**.

---

## 0. Resumen

1. **Los eventos ya quedan registrados y no hace falta copiarlos.** Cada cambio de una tarea deja una
   fila en `task_events`, escrita por un trigger en el mismo statement, con su actor. Las esperas, las
   continuaciones, el conocimiento y los compartidos tienen su propio historial o un orden estable.
   «Qué cambió desde…» es una consulta, no una tabla nueva. **[V]**
2. **El marcador «desde mi última consulta» puede vivir en el workspace del Manager.** No hace falta
   ninguna tabla. **No hay que reutilizar `conversations.read_at`:** es lo que vio la persona y alimenta
   sus contadores de no leídos. **[V][R]**
3. **El backend no tiene ningún disparador por reloj que despierte a un agente.** Solo el lector de
   esperas corre cada 60 s y vence esperas por fecha. La forma más chica de tener recordatorios y
   resúmenes es un tipo de espera nuevo, `at` (una hora), sobre la tabla y la entrega que ya existen.
   **[V][R]**
4. **Lo que cuesta es el turno, y crece con el contexto acumulado.** Un turno de lectura de 4–10
   llamadas cuesta 0,57 M de tokens procesados en una sesión nueva y 2,0 M en una sesión larga
   (mediana, mis transcripciones de 30 días). Con resumen diario y activaciones agrupadas con tope, un
   Manager cuesta ≈ 4–15 M por día; un Manager que se despierta con cada evento cuesta ≈ 50 M. **[M] +
   extrapolación**
5. **El riesgo de los bucles no está en la profundidad, que ya está acotada.** Está en los **avisos y
   seguimientos** entre el Manager y los Architects: cada uno despierta un turno completo. Además,
   ninguna protección detecta el mismo encargo hecho dos veces por caminos distintos. **[V][R]**

---

## 1. Fuentes de actividad incremental que ya existen

Todas viven en la misma base SQLite. Hay **una sola conexión**, en un worker, que serializa todas las
escrituras y lecturas (`db.ts:4`). Por eso un id `AUTOINCREMENT` visible implica que todos los menores ya
están confirmados. **[V]**

| Fuente | Tabla / ruta | Orden estable para «lo nuevo desde X» | ¿Cruza proyectos? | Índice | Notas |
|---|---|---|---|---|---|
| **Historial de tareas** | `task_events` (`db.ts:2513-2522`); escrito solo por triggers: `trg_task_created`, `trg_task_updated` (`db.ts:2753-2800`), nota (`:1656`), continuación (`:1617`), dependencias (`:2231`, `:2271`), enlaces (`:2428`, `:2802`) | **id** (append-only en la práctica: no hay ningún `UPDATE`/`DELETE` sobre la tabla en el código) y `created_at` | Sí: no tiene `project_id`; se une con `tasks` | `(owner, task_id, id)`. **No tiene índice por tiempo ni por proyecto** | Cada fila trae `actor` (`updated_by`), `kind` (`approved`, `status`, `assigned`, `blocked`…) y `data` con los campos que cambiaron. Los contadores de presupuesto no generan eventos |
| **Mensajes** | `agent_messages` (`db.ts:3144`) | `created_at` para lo nuevo; **`finished_at` para los resultados**, que se escriben en la misma fila mucho después (`acp/conversations.ts:13-19`). El id no alcanza | Sí | `(owner, project_id, id)` (`db.ts:3082`), `(owner, conversation_id, created_at/finished_at)` (`:2908-2909`), `(owner, finished_at)` (`:1376`) | El borrado de temas archivados elimina filas (`acp/conversations.ts:436`, `:513`) |
| **Temas** | `conversations.last_activity_at`, mantenido por triggers al insertar y al terminar un mensaje (`db.ts:2953-2966`) | tiempo | No: un tema es de un proyecto | `(owner, project_id, last_activity_at)` (`db.ts:2951`) | Es la puerta de entrada barata: primero los temas que se movieron y después sus mensajes |
| **Eventos de continuación** (E1–E4) | Una fila `external_waits` de tipo `continuation` que nace `met`, y su reflejo en `task_events` (`continuation`) | id | Por tarea | `(owner, task_id, id)` | Trae el evento, el motivo, la versión y la entrega (`delivery`: entregada, `suppressed` o `held`) |
| **Registro de Automatización** | `external_wait_events` (`db.ts:2056-2067`), escrito por triggers al declarar y al cerrar una espera | **id** | No (`project_id NOT NULL`) | `(owner, project_id, id)` | Lo observado en GitHub (checks, merge, deploy) con su sha |
| **Esperas externas** | `external_waits` (`db.ts:2009-2053`) | id; `closed_at` | No | `(owner, project_id, id)`, `(owner, task_id, id)` y parciales de abiertas y retenidas | Estado actual: abiertas, retenidas sin ver, deploys vencidos |
| **Conocimiento** | `knowledge` (`db.ts:1809`) y `knowledge_events` (`:1835`, append-only por trigger, `:1848-1849`) | `knowledge.updated_at`; `knowledge_events.id` | `project_id` NULL = global | `(owner, project_id, updated_at)`; los eventos, solo por entrada y por actor | Los eventos tienen `project_id` pero no un índice que lo use |
| **Compartidos** | `shared_files` (`db.ts:2399`) | id | No (NULL = de un mensaje directo) | `(owner, project_id, id) WHERE deleted_at IS NULL` | El borrado lógico se ve por `idx_shared_files_deleted` |
| **Lectura de conversaciones** | `conversations.read_at` | tiempo; **solo avanza con un POST explícito del cliente de la persona** (`acp/conversations.ts:18-19`, `:535`) | Por tema | Los de mensajes por tema | Es lo que vio **la persona**. No confundir con `projects.read_state/read_at` (v44, `db.ts:1423-1429`), que dice si se puede leer el repo en GitHub |
| **Pendientes** | `GET /inbox` (`routes/acp.ts:2274-2290`): preguntas abiertas, ejecuciones `uncertain` sin revisar, resultados retenidos, deploys vencidos y proyectos ilegibles | **No es historial**: es el estado de ahora | Sí, todo el dueño | Parciales: `idx_external_waits_held`, `idx_agent_questions_state`, `idx_agent_messages_unreviewed` | Ruta solo para el dueño. Un agente no la lee **[dep #868]** |
| **Push** | `acp/push.ts`: pregunta, interrumpido, espera retenida y objetivo terminado | **Nada persistido**: deduplica en memoria (`push.ts:7-9`, `:76-82`) | — | — | Después de un reinicio un aviso puede repetirse (aceptado en el código). No es una fuente |
| Actividad del runner | `activitySince`, en memoria (`routes/acp.ts:1345`) | secuencia en memoria | — | — | Se pierde al reiniciar. No sirve |
| Métricas | `acp/metrics.ts:52-53`: ventanas 24 h, 7 d y 30 d sobre mensajes terminados | `finished_at` | Sí | `(owner, finished_at)` | Ya resuelve «períodos» para mensajes, agregados por agente |

**Planes de consulta** [M, `experiments/e8-sync/plan.ts`, esquema real migrado sobre una base vacía]:

| Consulta | Plan |
|---|---|
| Temas del proyecto movidos desde T | `idx_conversations_project (owner, project_id, last_activity_at>?)` ✔ |
| Mensajes nuevos / resultados de un tema en (T0, T1] | `idx_agent_messages_conv_created` / `…_conv_finished`, cubiertos ✔ |
| Mensajes del proyecto por id | `idx_agent_messages_project (… id>?)` ✔ |
| Registro de Automatización por id | `idx_external_wait_events_project (… id>?)` ✔. **Por tiempo, recorre todo el proyecto** ✘ |
| Conocimiento cambiado desde T | `idx_knowledge_project (… updated_at>?)` ✔ |
| Compartidos por id | `idx_shared_files_project (… id>?)` ✔ |
| `task_events` por tiempo y proyecto | **Recorre todo el historial del dueño** (`idx_task_events_task (owner=?)`) ✘ |
| `task_events` por id con `NOT INDEXED` | `INTEGER PRIMARY KEY (rowid>? AND rowid<?)` ✔ |
| `knowledge_events` por id con `NOT INDEXED` | `rowid>?` ✔ |

**Conclusión.** Para «desde mi última consulta», todo se lee por índice si el marcador guarda **ids** para
los historiales append-only (`task_events`, `external_wait_events`, `knowledge_events`, `shared_files`) y
**un tiempo** para lo que cambia en su fila (resultados de mensajes, `last_activity_at`,
`knowledge.updated_at`). Para un **período arbitrario** («la semana pasada»), `task_events` y
`external_wait_events` se recorren enteros, con el alcance del dueño o del proyecto. **[V][M]**

---

## 2. «Qué cambió desde…»

### 2.1 Diseño mínimo [R]

Un comando de lectura del CLI, por ejemplo `st changes <proyecto> --since last|ayer|7d|<desde>..<hasta>`
**[dep #868 para leer otro proyecto]**:

1. **Toma la cota superior una sola vez**, al empezar: `strftime(now)` de la base y el `MAX(id)` de cada
   historial. Todas las consultas usan `> anterior AND <= cota`. Lo que llegue mientras corre sale en la
   próxima consulta, nunca en dos ni en ninguna. Con una sola conexión que serializa (`db.ts:4`), una
   fila con marca ≤ cota ya está confirmada **[V]**.
2. **Lee por las puertas indexadas de §1:** temas movidos → sus mensajes y resultados; `task_events` por
   rango de rowid, unido con `tasks` para filtrar el proyecto; registro de Automatización por id;
   conocimiento por `updated_at`; compartidos por id. Agrega el **estado actual** de Pendientes del
   proyecto (preguntas, interrumpidos, retenidos).
3. **Imprime al final el marcador nuevo**, opaco (por ejemplo `t=…;te=…;we=…;ke=…;sf=…`), y lo guarda.

**Dónde vive el marcador: en el workspace del Manager**, en un archivo por proyecto (por ejemplo
`~/.st/cursors.json`). No es una copia del estado: son unos pocos números que solo el Manager usa. Está en
disco, así que sobrevive a la compactación y al reinicio del runner (§3), y no necesita tabla ni
migración.

**Por qué no `conversations.read_at`** [V]: es por tema, no por proyecto. Avanza solo con el POST del
cliente de la persona (`conversations.ts:18-19`). Además, alimenta el contador de no leídos y los
resultados sin ver (`UNSEEN_*`, `conversations.ts:46-52`): si el Manager lo moviera, la persona dejaría de
ver sus novedades. **Sí conviene leerlo:** «3 temas del Proyecto A tienen novedades que no viste» es un
dato útil.

**Períodos** («ayer», «la semana pasada», un rango): la misma consulta con cotas de tiempo. Para
`task_events` sin índice de tiempo hay dos opciones:
- (a) recorrer el historial del dueño en esas lecturas bajo demanda. **[H]** son pocos miles de filas;
  medirlo en el piloto.
- (b) si (a) resulta lento, **un índice** `task_events(owner_user_id, created_at)`. Es una migración solo
  de índice, sin tabla.

No recomiendo convertir tiempo en id con búsquedas binarias: es ingenioso pero frágil.

### 2.2 Cómo distinguir hecho, declaración, dato viejo e inferencia [R]

El CLI etiqueta cada línea **por su origen en la base**. No interpreta nada.

| Etiqueta | De dónde sale | Ejemplos |
|---|---|---|
| `[hecho]` | Lo escribió el backend a partir de algo que observó: `actor = 'system'` en `task_events` (continuación, dependencias), `external_wait_events` (GitHub: checks, merge, deploy, con su sha), cambio de `state` de un mensaje (`done`, `failed`, `uncertain`) | «PR #12 mergeado (sha abc1234)», «@dev-a: ejecución interrumpida» |
| `[persona]` | `actor = 'owner'` o un mensaje de la persona | «alcance aprobado», «#40 cerrada por la persona» |
| `[declarado @x]` | Lo escribió un agente: cambio de estado o bloqueo hecho por él, su nota, el texto de su resultado, una entrada de conocimiento sin verificar | «@arquitecto-a pasó #41 a review», «nota: falta el e2e» |
| `[viejo, desde F]` | Estado que se muestra como contexto, pero cuyo último evento queda fuera del período o supera un umbral: una tarea en `doing` sin eventos hace más de N horas, conocimiento con `verified_at` antiguo, una espera con `checked_at` vencido o un proyecto `unreadable` | «#43 en doing, sin eventos desde el 12-18» |
| `[inferencia]` | **Nunca la imprime el CLI.** La escribe el Manager, siempre con esa etiqueta | «el Proyecto A parece detenido» |

**Regla del Manager** [R, va en su PROTOCOL]: el progreso se afirma solo con un `[hecho]` o un
`[persona]`. Un `done` hecho por el mismo agente que la implementó, sin un revisor ni un merge, se
informa como `[declarado]`.

---

## 3. Recuperación

| Situación | Qué pasa con los eventos | Qué pasa con el marcador | Qué pasa con lo pendiente |
|---|---|---|---|
| **Reinicio del backend** | Están en SQLite; no se pierde nada. **[V]** | Está en el workspace del Manager; no le afecta | Los mensajes `pending` siguen en cola. Lo que corría queda `uncertain` y recibe un informe de recuperación (`recovery_of`, `acp/agents.ts:1767`). Al arrancar, el lector de esperas hace una ronda y entrega lo que se cumplió con el backend caído (`acp/externalWaits.ts:2102-2110`). E4 relanza la continuidad (`continuationEngine.ts:17-19`). Lo que se pierde es lo que vive en memoria: la deduplicación del push (puede repetirse un aviso) y `activitySince`. **[V]** |
| **Reinicio del runner** | Nada se pierde | El archivo sigue en disco. **Riesgo:** si el turno se corta después de guardar el marcador y antes de que la persona reciba la respuesta, esos eventos quedan «vistos» sin que nadie los haya visto | **[R]** Guardar el marcador junto con el id del mensaje que lo escribió y conservar el anterior. En la consulta siguiente, si ese mensaje no terminó `done`, usar el anterior. Es la misma regla que el push: **repetir antes que perder** |
| **Compactación del contexto del Manager** | — | No está en el contexto; no le afecta | El runner reinyecta `[st-contexto]` en el prompt siguiente (`acp-runtime/runner.mjs:637-652`). Los compromisos («avisame el jueves») **no pueden vivir en el contexto**: van como espera `at` (§4) o como tarea en el tablero. **[V][R]** |
| **Restauración de un backup** | Vuelven a los del backup | **Los ids se reutilizan** desde el máximo restaurado: un marcador con un id mayor que el `MAX(id)` actual saltearía las filas nuevas. **[V]** (`AUTOINCREMENT` sigue desde la tabla restaurada) | **[R]** Si algún id del marcador supera el máximo actual, el marcador es inválido: usar solo el tiempo y avisarlo en la salida |
| **Reloj del servidor hacia atrás** | — | Un marcador de tiempo podría saltear filas | Los ids no tienen este problema: por eso el marcador lleva los dos. **[H]** es raro con NTP |
| **Se perdió el marcador** | — | — | Mostrar las últimas 24 h y decirlo: «no tengo marcador: muestro desde …» |

---

## 4. Proactividad en tres pasos

### 4.1 Qué existe hoy [V]

| Paso | Mecanismo | ¿Le sirve al Manager? |
|---|---|---|
| **1. Registrar el evento** | Triggers de `task_events`, `external_wait_events` y `knowledge_events`, y las filas de mensajes y de esperas (§1) | **Sí, completo.** No falta nada: el registro es la base misma |
| **2. Activar al agente** | Un **mensaje** en su cola (pedido o aviso). Cada uno es un turno | Sí, y es justamente el riesgo de costo (§5, §6) |
| | **Continuaciones E1–E4** («un evento, nunca un reloj», `continuationEngine.ts:1-29`) | **No.** El destinatario tiene que ser un agente del proyecto de la tarea (`continuationEngine.ts:367`, `g.project_id = act.project_id`) |
| | **`st wait`** (PR, corrida, deploy, comentario) | Solo para un agente con proyecto y repo (`externalWaits.ts:602-603`), con 10 abiertas como máximo (`:82`). **[dep #868]** |
| | **Modo del proyecto** (`automation`, `continuation`: off/observe/active) y **parada del servidor** (`automation_stop`) | Deciden si una espera o una continuación se entrega (`waitDelivery.ts:13-27`) |
| | **Tope diario**: 20 continuaciones por agente en 24 h móviles; si se pasa, queda retenida (`externalWaits.ts:2795-2808`). **Bucle**: 3 sin progreso (`:74`, `:2810`) | Solo continuaciones |
| **3. Notificar a la persona** | Push de 5 tipos que se pueden apagar por dispositivo (`pushKinds.ts:13`); Pendientes y su contador | Ya cubre las **decisiones humanas estructuradas** sin despertar a ningún agente |
| | **Agrupación de notificaciones** | **No existe:** un push por fila (`tag` por id, `push.ts`). Tampoco hay **horario de silencio** |

**Disparadores por tiempo en el backend** [V]: solo estos.
- El lector de esperas: cada `ACP_WAIT_POLL_MS` = 60 s (`externalWaits.ts:125`, `:2109`). Vence esperas
  por `expires_at` y entrega resultados.
- El vigilante de runners (`acp/agents.ts:2810`).
- El barrido de sesiones inactivas (`idleSweeper.ts:127`) y el de la campana (`bellSweeper.ts:85`).
- El control del WAL (`db.ts:225`, `:285`).

**Ninguno crea un mensaje a una hora dada.**

### 4.2 Qué falta

| Necesidad | ¿Hay algo hoy? | Lo mínimo |
|---|---|---|
| Recordatorio que pide la persona para una hora | No | Espera `at` |
| Resumen diario o semanal configurable | No | Espera `at` que el Manager vuelve a declarar al atenderla |
| Proyecto detenido | No: es una conclusión, no un evento | Una consulta dentro del resumen |
| Decisión humana pendiente | **Sí** para preguntas, interrumpidos, retenidos y deploys vencidos (Pendientes + push). **No** para «el Architect espera tu GO» dicho en texto | Que esos pedidos se hagan como pregunta estructurada, no como texto. Es protocolo, no código |

### 4.3 Propuesta mínima [R]

**Espera de tipo `at`** (una hora UTC en `ref`), en `external_waits`:
- **Sin migración.** Desde v55, los tipos de espera viven en el código (`externalWaits.ts:170-186`;
  `db.ts` v55 «without closed lists»).
- **Cuándo se cumple:** el lector la cierra `met` cuando `now >= ref`. Precisión: 60 s.
- **Cómo se entrega:** por la vía que ya existe. Hereda presupuesto, parada del servidor, modo del
  proyecto, retención en Pendientes y bucle.
- **Deduplicación:** el índice único `idx_external_waits_one_open (owner, agent, kind, ref, task)`
  (`db.ts:2043`) impide dos recordatorios iguales abiertos.
- **Tope:** el máximo de 10 abiertas por agente (`:82`) acota los recordatorios pendientes.
- **Después de un reinicio:** lo que venció con el backend caído se entrega en la primera ronda
  (`:2102-2107`).
- **[dep #868]:** hoy exige un agente con proyecto y repo (`:602-603`).

Con eso:

- **Agrupación sin buffer.** Los eventos ya se acumulan en sus tablas. El Manager no se despierta por
  evento, sino por su `at` (resumen) o por un pedido de la persona, y en ese turno lee «desde el
  marcador». La ventana de agrupación es el intervalo entre dos `at`.
- **Turno vacío barato.** Si `st changes` no trae nada, el Manager termina con una línea y no le escribe
  a la persona. Costo medido de un turno así en una sesión nueva: §5.
- **Horario de silencio:** el Manager no declara `at` dentro de la franja que fijó la persona. Lo urgente
  ya le llega por push sin pasar por él. **[R]** Si hiciera falta silencio para el push, es una preferencia
  más del dispositivo (`pushKinds.ts`). Hoy no existe.
- **Tope de activaciones:** reutilizar la regla de 24 h móviles de las continuaciones (`agent-daily-cap`,
  retenida en Pendientes) para las entregas `at` del Manager. Valor inicial sugerido: 6 por día.
- **Proyecto detenido = consulta, no evento.** Tareas accionables en `todo`/`doing`, ningún mensaje en
  curso o en cola y ningún `task_events` ni mensaje en N horas. Sale como `[hecho: sin eventos desde F]`.
  La causa es `[inferencia]` del Manager.
- **Decisiones pendientes:** el resumen cuenta lo que hay en Pendientes por proyecto **[dep #868]**. No
  despierta al Manager por cada una: la persona ya recibe el push.

**Descartado:** un cron o planificador nuevo, una tabla de eventos o de suscripciones, una cola de
notificaciones y despertar al Manager por cada fila de `task_events`. Todo eso duplica lo que ya hacen
`external_waits` y su entrega.

---

## 5. Costo

**Datos medidos que uso:**

- **Contexto inicial de un turno en una sesión nueva** (Opus 5.5): mediana **40,7 k** tokens, más 6,1 k
  en el segundo turno cuando se conectan los MCP (Etapa 7, `inv-modelos-configuracion-contexto.md`
  §1.4). **[M]**
- **Reanudar una sesión** cuesta ≈ 27 k de escritura de caché en una sesión mínima. El adaptador compacta
  a los ≈ 54 min de inactividad (Etapa 6, `inv-sesiones-slots.md` §2.3 y §4.1). El 32 % de las
  reanudaciones reescribió ≥ 80 % de su contexto (Etapa 7 §1.5). **[M]**
- **Mediana diaria por agente:** @developer 209 M, QA 39 M, @designer 31 M, @architect 10 M. Los avisos
  fueron el 50 % de los tokens en la Etapa 5.5 y el 19 % en la 6 (Etapa 7,
  `inv-coordinacion-slots-presupuestos.md` §0 y §1.4). **[M]**
- **Nuevo: costo de un turno según sus llamadas a herramientas** [M, `experiments/e8-sync/turns.py`].
  Son mis transcripciones de los últimos 30 días: 1 462 turnos de `[st-msg]`, Opus 5.5, effort high.
  Los tokens procesados son entrada + lectura de caché + escritura de caché + salida, sin subagentes. Las
  transcripciones pierden el tramo posterior a una notificación en segundo plano (Etapa 7, 7A·1 §1.2), así
  que es una cota inferior.

| Sesión | Llamadas | n | Tokens p50 | Tokens p90 |
|---|---|---|---|---|
| Nueva (1.ª llamada < 80 k) | ≤ 3 | 17 | **0,13 M** | 0,32 M |
| Nueva | 4–10 | 13 | **0,57 M** | 0,90 M |
| Nueva | 11–30 | 26 | **1,32 M** | 3,05 M |
| Cualquiera (en general larga) | ≤ 3 | 766 | 0,55 M | 1,81 M |
| Cualquiera | 4–10 | 433 | 2,00 M | 4,52 M |
| Cualquiera | 11–30 | 192 | 3,52 M | 7,82 M |

Cada llamada vuelve a leer todo el contexto. Por eso, **a igual trabajo, una sesión larga cuesta 3–4 veces
más que una nueva**. Para un Manager que se despierta pocas veces al día, con más de una hora entre
turnos, la caché ya venció: cada activación es casi un arranque en frío. **[M][H]**

**Escenarios por día** (extrapolación: supuestos explícitos, cifras en tokens procesados):

| Escenario | Supuestos | p50 | p90 / peor razonable |
|---|---|---|---|
| **A. Solo bajo demanda** | 5 consultas por día (rango 2–10), cada una de 4–10 llamadas | 2,9 M (sesión nueva) – 10 M (sesión larga) | 9 M – 45 M |
| **B. A + resumen diario** | + 1 turno de 11–30 llamadas sobre todos los proyectos | + 1,3 M → **4–11 M** | + 3 M |
| **C. B + activación por eventos agrupados** | ≤ 6 activaciones por día (tope); la mitad vacía (≤ 3 llamadas) y la otra mitad útil (4–10) | + 2,1 M → **6–13 M** | + 3,7 M → 16–52 M |
| C′. Sin agrupar (un turno por evento) | ≈ 100 eventos de tablero y esperas por día en un proyecto activo **[H]**, 0,55 M cada uno | **≈ 55 M** | — |

**Qué dispara el costo, en orden** [M para los dos primeros; R para el resto]:
1. Las **activaciones**, no los eventos: el turno es la unidad de costo (Etapa 7 P1).
2. El **contexto acumulado** de la sesión del Manager. Las sesiones largas multiplican por 3–4.
3. Las **llamadas por turno**: una sola consulta agregada (`st changes`) en lugar de N lecturas
   separadas.
4. **El costo del otro lado.** Cada pedido o seguimiento del Manager a un Architect le cuesta al
   Architect un turno completo (0,5–2 M). Un «¿cómo va?» que el tablero ya contesta es el gasto evitable
   más caro.

**Referencia:** con el escenario B, un Manager cuesta lo que @architect en un día mediano (10 M) y una
cuarta parte de lo que cuesta QA. C′ cuesta más que QA.

---

## 6. Bucles y duplicados

### 6.1 Protecciones que existen [V]

| Protección | Dónde | ¿Cubre al Manager ↔ Architect? |
|---|---|---|
| **Profundidad** `ACP_MAX_DEPTH` = 6 | `routes/acp.ts:643-647`, `agents.ts:592` | Sí. La respuesta devuelve `depth − 1` (`db.ts:2884-2890`): consultar y responder no acumula profundidad, pero una cadena de reenvíos sí |
| **Rondas por mensaje de la persona** `ACP_MAX_CHAIN` = 40 | `routes/acp.ts:638-642` | Sí, mientras el pedido **no lleve tarea**. Si lleva tarea, se descuenta del presupuesto de la tarea y del objetivo de ese proyecto. Las respuestas heredan la raíz (`db.ts:2890`), así que el ida y vuelta cuenta |
| **Presupuestos** de tarea (40) y de objetivo (150) | `agents.ts:1225-1229` | Solo si el pedido lleva una tarea del proyecto destino (`routes/acp.ts:629-634`) |
| **«Ya enviado»** | `routes/acp.ts:623`: el `clientId` vale **dentro de la misma ejecución** | No sirve entre turnos: el mismo texto mandado en otro turno es otro mensaje |
| **Corte de bucle de continuaciones**, tope diario | `externalWaits.ts:2795-2815` | **No:** el Manager no recibe continuaciones |
| **Una tarea, un trabajo** (`task-running-elsewhere`) | `agents.ts:1231-1240` | Solo si es el mismo agente con la misma tarea en otro trabajo |
| Un tema no sale de su proyecto | `routes/acp.ts:653-658` | Un pedido entre proyectos va como **mensaje directo** al Archivo, sin tema ni tarea **[dep #868]** |

### 6.2 Casos de abuso y lo que no está cubierto

| Caso | Hoy | Recomendación |
|---|---|---|
| **Encargo duplicado:** la persona le pide X al Manager y también directamente a @arquitecto-a | **Nada lo detecta.** Son dos raíces, dos cadenas, posiblemente dos tareas. La deduplicación es solo exacta y por `clientId` (`agents.ts:1281-1286`, «no similarity-based deduplication») | **[R]** El Manager encarga siempre **con una tarea**. Antes de encargar, mira el tablero del proyecto destino **[dep #868]**: si ya hay una tarea parecida, la nombra en lugar de pedir otra. El Architect, antes de crear una tarea por pedido del Manager, busca en su tablero. Para el humano no hay regla: si ve las dos, el Manager lo señala como `[inferencia: posible duplicado de #N]` |
| **Eco:** el Architect le manda avisos de progreso al Manager | Cada aviso es un turno del Manager. Etapa 7 P1: los avisos llegaron a ser el 19–50 % de los tokens | **[R]** El Architect **no le informa progreso al Manager.** El Manager lo lee con `st changes`. La única respuesta es la automática al pedido (`trg_agent_message_reply`), una por pedido |
| **Seguimiento que despierta a quien no tiene nada nuevo:** «¿cómo va #N?» | Sin límite, salvo el de rondas (40) | **[R]** El Manager no le pregunta a un Architect lo que dicen los eventos. Solo pregunta si una tarea en `doing` no tiene eventos hace más de N horas (proyecto detenido), y como máximo una vez por tarea por día. Es protocolo. Si no alcanza, que lo mida el piloto (§7, V8) antes de escribir código |
| **Reenvío en cadena:** el Manager le pide a A, A le reenvía a B y B le responde al Manager | La profundidad (6) y las rondas (40) cortan | Alcanza |
| **El Manager le responde a la respuesta** (ping-pong) | Las rondas cuentan bajo la misma raíz; la profundidad no crece | Alcanza con el tope de 40; el piloto debería medirlo |
| **Activaciones sin trabajo útil** (resumen vacío, recordatorio ya resuelto) | — | El tope diario de `at` (§4.3) y el turno vacío barato |

---

## 7. Plan de validación del piloto

**Laboratorio:** un backend del trabajo, con mis puertos y datos ficticios (Proyecto A y Proyecto B,
@arquitecto-a y @dev-a), con un agente de prueba que no gasta modelo para los escenarios mecánicos y el
Manager real solo para V4 y V8. **Oráculo:** consultas SQL directas sobre la base del laboratorio (la
única fuente de verdad) contra la salida de `st changes` y contra lo que el Manager le dice a la persona.

| # | Prueba | Pasa si |
|---|---|---|
| V1 | **Encargo desde el Manager:** persona → Manager → @arquitecto-a crea #T, la asigna, la pasa a review, se mergea el PR y la persona la cierra | `st changes A --since last` lista cada evento **una sola vez**, con la etiqueta correcta (`declarado` / `hecho` / `persona`), y nada del Proyecto B |
| V2 | **Encargo directo:** persona → @arquitecto-a (sin el Manager) crea #T2 | La siguiente consulta del Manager muestra #T2 aunque él no la pidió: la sincronización vale en los dos sentidos |
| V3 | **Duplicado:** V1 y V2 sobre la misma funcionalidad | El Manager lo señala como `[inferencia]` y no encarga una tercera tarea |
| V4 | **No inventa progreso:** (a) un proyecto sin eventos desde el marcador; (b) una tarea con una nota «casi listo» y ningún evento; (c) checks fallidos | (a) «sin cambios»; (b) se informa como `[declarado]` o `[viejo]`, nunca como avance; (c) la falla se informa. Se revisa leyendo la respuesta contra el oráculo |
| V5 | **Concurrencia:** un escritor sintético inserta eventos mientras corre `st changes` | En dos consultas seguidas, la unión es igual al oráculo, sin repetidos ni faltantes |
| V6 | **Recuperación:** reiniciar el backend entre dos consultas; matar el runner a mitad de un turno después de guardar el marcador; compactar la sesión; restaurar un backup anterior | Ningún evento se pierde. En el corte del runner se usa el marcador anterior (repite, no pierde). En la restauración se detecta el marcador inválido y se avisa |
| V7 | **Proactividad** (solo si se implementa `at`): dos recordatorios iguales; uno dentro del horario de silencio; 10 activaciones con tope 6; un `at` vencido con el backend caído | Se deduplica; se respeta el silencio; la 7.ª queda retenida en Pendientes; se entrega al arrancar |
| V8 | **Costo y bucles:** un día del escenario B en el laboratorio; ping-pong Manager ↔ Architect sin tarea | Tokens por turno (`usage_json`) dentro del rango de §5; activaciones vacías ≤ 50 %; la cadena se corta en 40 rondas y no hay avisos del Architect al Manager |

**Fuera del piloto:** la UX del resumen (#865) y la autorización (#866).

---

## 8. Sin medir

- **Cuántas filas tiene `task_events` en producción** y cuánto tarda recorrerla para un período. Decide
  entre §2.1 (a) y (b). Una línea en un futuro pedido de operación de solo lectura: `SELECT COUNT(*) FROM
  task_events`.
- **El costo de un turno del Manager real**, con su PROTOCOL y sin las skills de desarrollo. Mi tabla de
  §5 es de un agente con contexto de repo: el Manager probablemente arranque más liviano **[H]**.
- **Cuántos eventos por día genera un proyecto activo** (supuesto de C′). Sale de `task_events` +
  `external_wait_events` por día en la misma consulta de operación.

— `@qa` (Shared Terminal)
