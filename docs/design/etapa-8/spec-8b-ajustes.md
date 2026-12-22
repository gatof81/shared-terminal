# Etapa 8 · Ajustes a la especificación de 8B pedidos en el GO, y contrato de API

Adenda de `@architect` a [`spec-8b.md`](./spec-8b.md) (PR #1294) para la tarea #1078 (historia #1076,
épica #863). Fuente: el GO de implementación de la persona, mensaje #9993 (2026-12-21). **Es
documentación: no cambia código.** Donde esta adenda y la especificación difieren, manda la adenda; cada
diferencia está marcada **«Cambia SPEC §x»**.

**Citas.** **SPEC** `spec-8b.md`; **GO** el mensaje #9993 con su sección; **LAB**, **UX**, **SP**, **BR**,
**ID**, **PROT**, **AD**: los de SPEC. **Marcas**, las de SPEC: **[M]** medido, **[C]** verificado en código
sobre `main` en `6f19acb8` (rutas relativas a `backend/src/` salvo `acp-runtime/`, `ops/` y `docs/`),
**[H]** hipótesis, **[E]** estimación, **[R]** recomendación.

**Resumen de lo que cambia frente a SPEC**

| # | Cambio | Dónde |
|---|---|---|
| 1 | El contrato runner↔backend sube de 2 a 3, y el runner se niega a abrir la sesión de un perfil que no puede aplicar | §2 |
| 2 | Dos triggers y una columna hacen que un backend anterior **no pueda** ejecutar al Manager | §3 |
| 3 | El `project_id` del Manager es inmutable (trigger) | §3.4 |
| 4 | Un agente con perfil Manager ve en `GET /agents` solo a sí mismo y a los agentes de proyectos autorizados | §4 |
| 5 | El marcador de cambios vive en la fila de `manager_projects`, no en un archivo del workspace; se confirma cuando la respuesta queda entregada | §5 |
| 6 | Dos reinicios: «Reiniciar contexto» y «Reiniciar memoria completa», con un contador en el agente | §6 |
| 7 | Las ideas y decisiones personales van al conocimiento del espacio, no a la memoria nativa | §6.4 |
| 8 | E8-M: sin índice por fecha en `task_events`; memoria en reposo corregida; tope de 100 líneas por sección en `st changes` | §11 |

Costo agregado [E]: +2 columnas y +3 triggers en la **misma** migración de SPEC §4.1, ≈ 40 líneas de
runner y ≈ 150 de backend. Sin tabla nueva, sin PR nuevo, sin cambio de imagen ni de adaptador.

---

## 1. Alcance aprobado y límites

| Aprobado (GO §1, §2, §6) | Condición |
|---|---|
| Manager como agente ACP con perfil; espacio personal oculto; lista explícita de proyectos; lecturas transversales impuestas por el backend; conversaciones privadas; consulta agregada de cambios; procedencia; memoria personal; protocolo liviano y herramientas restringidas; un slot; Sonnet 5.5 esfuerzo medio como candidato; interfaz escritorio y teléfono; pantalla inicial por usuario; migración aditiva | 8B es **solo lectura transversal** |
| Los 10 PRs de SPEC §5, combinables o divisibles con razón técnica | Sin salir del alcance |
| Un deploy de backend previsto; sin reconstruir la imagen de sesión; sin tocar el adaptador | El deploy necesita su GO |
| Merge de #1275, #1276, #1278, #1286, #1294 | Checks en verde, revisiones resueltas, sin defectos relevantes; investigar el fallo de backend de #1286 (tarea #1077) |
| Merges de implementación en `integration/e8b` | Cuando cumplen sus criterios de aceptación |
| Reinicio de memoria en 8B, en dos acciones si es sencillo (R6/R7) | §6 |
| Experimento N′; si falla, memoria solo en el conocimiento del espacio (R3) | §7 |
| #814 en paralelo (R2) | Obligatorio antes de varios proyectos reales, del piloto integral y de 8.5 |

| **No autorizado** (GO §1, §7) | |
|---|---|
| Deploy de backend · migraciones sobre producción · crear el Manager productivo · tocar credenciales productivas · actualizar ACP (tampoco dentro del release de 8B) · cambios de red o infraestructura de producción | GO de producción aparte |
| 8C, 8D, 8.5, 9: delegación, permisos administrativos, colaboradores, recordatorios, activaciones autónomas | — |
| Herramientas generales de escritura para resolver N′ (R3) | — |
| Paneles o configuración avanzada que el piloto no necesite (GO §4.5) | — |
| Un framework de perfiles (GO §5) | — |
| Publicar frontend incompatible con el backend existente (GO §6) | R-8B·2 sale después de R-8B·1 |

Se escala solo lo que afecte seguridad, privacidad, arquitectura, costo adicional, pérdida de datos o
ampliación significativa del alcance (GO §6).

## 2. R1: el perfil falla cerrado

**Regla.** Un turno del Manager se ejecuta solo si las tres partes dicen que sí. Si cualquiera falla, el
mensaje **no se envía al modelo**: queda en cola o termina `failed` con su nota. Nunca cae al perfil de
desarrollo.

| Parte | Qué impone | Mecanismo | Costo |
|---|---|---|---|
| **Base de datos** | Ningún código que no conozca perfiles puede pasar a `running` un mensaje del Manager | Triggers de §3.2 | S |
| **Backend** | No entrega mensajes a un runner que no habla el contrato con perfil | El contrato existente sube a **3**: `RUNNER_CONTRACT` (`routes/acp.ts:108`) y `CONTRACT` (`acp-runtime/runner.mjs:89`). Un runner con otro número recibe 204 y nada más (`routes/acp.ts:2725-2728`) **[C]**; al ver el archivo nuevo se reemplaza solo (`runner.mjs:1375`) **[C]**. Es el mecanismo que ya dice «subir los dos cuando un runner anterior leería mal la respuesta» (`routes/acp.ts:104-107`) **[C]** | 2 líneas |
| **Runner** | Se niega a abrir la sesión si no puede aplicar el perfil | Abajo | S |

**El runner** (PR 6, tarea #1084). El perfil llega en `X-ST-Profile` con cada respuesta del claim (SPEC
§4.2). Antes de `session/new` o `session/resume` (`runner.mjs:829-841`):

1. **Perfil conocido.** `developer` o `manager`. Encabezado ausente u otro valor: error.
2. **Para `manager`, lo necesario está presente:** el archivo del hook existe en el montaje de solo
   lectura, y la versión del adaptador que respondió a `initialize` (`runner.mjs:592-611`) está en la lista
   **`MANAGER_ADAPTERS`** del runner, una constante con las versiones en las que se corrió la batería B1–B7
   de SPEC §6.2. Empieza con la que use la release. Versión ausente o fuera de la lista: error. **[H]** que
   el adaptador informe su versión en `initialize`: lo verifica el PR 6; si no la informa, se usa la del
   paquete instalado en el runtime y, si tampoco se puede leer, error.
3. **La sesión guardada es del mismo perfil.** El archivo de sesión (`runner.mjs:844`) guarda `profile`.
   Un archivo **sin** ese campo es `developer`: hoy ninguno lo tiene (`runner.mjs:844`) **[C]**, y de otro
   modo el deploy reiniciaría el contexto de todos los agentes de desarrollo. Se descarta, y se abre una
   sesión nueva, solo si el perfil guardado difiere del perfil del claim; para `manager`, eso incluye el
   archivo sin campo.
4. **Las opciones viajan en las dos llamadas**, `session/new` y `session/resume`, en el mismo `_meta`
   (`runner.mjs:827`) **[C]** que hoy ya lleva `env` en ambas.

Un error en 1–4 es un `throw` dentro de `openSession`, que **ya** termina el mensaje como `failed` «no se
pudo abrir la sesión ACP…» sin mandar nada al agente (`runner.mjs:1438-1449`) **[C]**. No hay rama nueva de
manejo de errores. La persona ve el mensaje fallido con la nota «perfil del Manager no aplicable: …».

**Lo que no se verifica en cada sesión [R].** Que el adaptador *obedeció* las opciones. Una sonda por
sesión costaría una llamada al modelo por turno. Lo cubre la lista `MANAGER_ADAPTERS`: una versión entra
solo después de la batería, y un cambio de adaptador sin batería deja al Manager **sin ejecutar**, no con
herramientas de desarrollo. Es GO §4.4 convertido en código. **Si LAB muestra que `session/resume` no
respeta las opciones** (sin medir, SPEC §1), el Manager no reanuda nunca: abre siempre sesión nueva. Se
decide con el resultado, antes de mergear el PR 6.

| Caso | Qué pasa |
|---|---|
| Sesión nueva | Pasos 1–4; opciones en `session/new` |
| `session/resume` | Pasos 1–4; opciones en `session/resume`; sesión de otro perfil no se reanuda |
| Reinicio del runner | Empieza sin sesión abierta: el primer mensaje pasa por 1–4 otra vez |
| Reinicio del backend | El perfil sale de la fila del agente en cada claim; nada en memoria del proceso |
| Cambio de adaptador | Versión fuera de `MANAGER_ADAPTERS` → `failed`, hasta correr la batería y agregarla |
| Backend nuevo + runner anterior | 204 por contrato: no recibe mensajes de ningún agente hasta reemplazarse |
| Backend anterior + cualquier runner | El trigger aborta el claim (§3.2) |
| Perfil desconocido en la base | El runner no lo conoce → `failed` |

Pruebas: una por fila (QA, #1089), más `runner.conversations.test.ts` para 1–3.

## 3. GO §4.1: rollback seguro

### 3.1 Qué respeta hoy el claim [C]

El claim entrega un mensaje `pending` si: no hay pausa de deploy (`claimPause`, `acp/agents.ts:1717`), el
slot no supera `max_concurrency`, no se pasa el tope global, y nada con la misma clave de sesión corre
(`RUN_GUARD` y `excluded`, `acp/agents.ts:568-580`). `acp/waitReason.ts:71-74` refleja lo mismo. Un runner
existe solo en una sesión `running` (`acp/agents.ts:2888-2891`), y nada pone en marcha sola una sesión
detenida: Docker usa `unless-stopped` (`dockerManager.ts:955`) y el arranque del backend solo mira las que
ya corren.

**Ninguna de esas condiciones distingue a un Manager.** Con el backend anterior, un Manager con la sesión
en marcha es un agente común: protocolo de desarrollo, todas las herramientas, envíos abiertos.

### 3.2 Decisión [R]: una guarda en los datos, más el procedimiento

| Alternativa | Qué cubre | Por qué no alcanza sola |
|---|---|---|
| Sesión detenida y automatización del espacio en `off` | El caso normal | La automatización no interviene en el claim de un mensaje de la persona (`acp/agents.ts:526-528` es de la entrega de esperas). «Ponerla en marcha» es un toque en la interfaz anterior: eso es justo la reactivación accidental |
| Chequeo de preflight que se niega a volver atrás con un Manager activo | El momento del rollback | No cubre lo que pase **después**, mientras dura |
| `max_concurrency = 0` (el claim anterior ya lo respeta, `acp/agents.ts:569`) | Sin código nuevo en el claim | Necesita una ruta nueva para ponerlo en 0 (hoy vale 1..N) y se deshace desde los ajustes del agente en la interfaz anterior |
| **Guarda en la base (elegida)** | Cualquier backend, cualquier runner, cualquier clic | — |

**La guarda.** En la migración de SPEC §4.1:

- `agent_messages.profile_attempt INTEGER` (nula por defecto).
- El claim nuevo escribe `profile_attempt = attempts + 1` en el mismo `UPDATE` que pasa a `running`
  (`acp/agents.ts:1726`), y el informe de interrupción lo escribe en su `INSERT` (`acp/agents.ts:1768`).
  Son las **dos únicas** puertas a `running` **[C]**.
- Trigger `BEFORE UPDATE OF state` y trigger `BEFORE INSERT` sobre `agent_messages`: si la fila pasa a
  `running`, su destinatario es un agente con `profile <> 'developer'` y `profile_attempt IS NOT attempts`,
  abortan con `manager-profile-required`. Una búsqueda por la clave única `(owner_user_id, name)`
  (`db.ts:3142`) **[C]**, solo en esa transición.

El código anterior incrementa `attempts` sin tocar la columna: nunca coinciden, **siempre aborta**. Se
compara con `attempts` y no con una marca fija para que un mensaje que el código nuevo reclamó y devolvió a
la cola no quede «ya marcado». Bajo el backend anterior el claim responde 500 y el runner reintenta cada
2 s (`runner.mjs:1463`) **[C]**: el mensaje queda en cola, y la línea de error en el registro es la alarma.

No es una segunda implementación ni compatibilidad: el código nuevo no tiene ninguna rama para el
anterior. El claim y `waitReason` siguen diciendo lo mismo (la guarda nunca salta con el código nuevo);
`queue.sqlite.test.ts` lo comprueba.

### 3.3 Procedimiento

El kit del host es privado y el rollback no es un verbo de `st-ops` (`ops/README.md:17-25`,
`ops/st-ops/README.md:51`) **[C]**: lo ejecuta operación. Lo que entra al repositorio es una función
probada en `ops/lib/checks.sh` y este procedimiento en `docs/DEPLOYMENT.md` (PR 10, #1088). Que el kit la
llame se pide por OPS-REQUEST **dentro de la propuesta de release**; no ahora.

**Antes de volver a un backend anterior**

1. **Detectar.** Lectura sola sobre la base:
   `SELECT a.name, s.status FROM acp_agents a JOIN sessions s ON s.session_id = a.session_id WHERE a.profile = 'manager'`.
   Sin filas: rollback habitual (SPEC §7), fin.
2. **Detener.** Dejar terminar el turno en curso, o cancelar lo que espera (`POST /messages/:id/cancel`,
   `routes/acp.ts:1483`). Detener la sesión del Manager (`POST /sessions/:id/stop`,
   `routes/sessions.ts:934`): la acción de hoy.
3. **Comprobar.** `manager_rollback_gate` (función nueva, con test en `ops/test/checks.test.sh`) recibe
   el resultado de dos lecturas y **se niega** salvo que: toda sesión de un Manager esté `stopped`, y
   `SELECT COUNT(*) … state = 'running'` para sus mensajes sea 0. Una lectura que falla es una negativa,
   no un cero.
4. Rollback habitual.

**Mientras dura.** Efectos conocidos de SPEC §7 (el espacio se ve como un proyecto más, cuenta en el cupo
de 50). No poner en marcha la sesión del Manager. Si alguien lo hace, no ejecuta (§3.2).

**Recuperación** (volver al backend con 8B)

1. Deploy habitual.
2. **Antes de poner en marcha al Manager**, tres lecturas; cada una debe dar cero o se resuelve primero:
   - Mensajes en su cola que no son de la persona (el código anterior permite que un agente le escriba):
     `… to_id = <manager> AND state = 'pending' AND from_id <> 'owner'` → cancelarlos.
   - Tareas, secretos o agentes creados en el espacio personal bajo el código anterior → informar a la
     persona; el código nuevo no los muestra ni los usa (SPEC §4.2), no se borran solos.
   - Mensajes del Manager en `running` → no debería haber (paso 3 de arriba); si hay, es el caso de
     «interrumpido» habitual.
3. Poner en marcha la sesión. Primer turno de prueba: B7 de SPEC §6.2 (`system/init` solo con las
   herramientas del perfil).

**Cambia SPEC §7**, fila «R-8B·1 con Manager creado»: «detener la sesión antes» deja de ser la única
barrera; se agregan la guarda y la comprobación.

### 3.4 Un hueco más que cierra la migración

El código anterior permite mover un agente a otro proyecto (`routes/acp.ts:1304-1307`) **[C]**. El trigger
de SPEC §4.1 impide meter un agente común en el espacio, pero no sacar al Manager: al volver, el Manager
tendría como «su proyecto» uno común. **Se agrega:** trigger que rechaza cambiar `project_id` en una fila
con `profile = 'manager'`, comparando con `IS NOT` (`NEW.project_id IS NOT OLD.project_id`): archivar un
proyecto pone `project_id = NULL` a sus agentes (`projects/directory.ts:298`) **[C]**, y `<>` contra NULL no
es verdadero, así que lo dejaría pasar. Con `IS NOT`, archivar el espacio bajo el código anterior aborta
entero, que es lo buscado. El código nuevo no llega al trigger: mover al Manager responde 409
`manager-project-fixed` y archivar el espacio 404 `project-not-found` (E8 de SPEC §6.2); nunca un 500.

### 3.5 Qué ensaya QA (#1090)

Laboratorio con dos imágenes del backend: la anterior (`main` antes de 8B) y la candidata, sobre **una
misma base ya migrada** con un Manager creado y un proyecto autorizado.

| # | Ensayo | Pasa si |
|---|---|---|
| RB1 | La comprobación con la sesión en marcha, y con un mensaje `running` | Se niega en los dos casos |
| RB2 | Rollback correcto (pasos 1–4) | El backend anterior arranca; los proyectos comunes funcionan; el Manager no ejecuta nada |
| RB3 | **Reactivación accidental:** bajo el backend anterior, poner en marcha la sesión del Manager y escribirle | El mensaje queda en cola; ninguna llamada al modelo; el claim falla con `manager-profile-required` |
| RB4 | Bajo el anterior, dejar un mensaje del Manager en `running` a propósito y arrancar su runner | El informe de interrupción no se crea como `running` (trigger de `INSERT`) |
| RB5 | Bajo el anterior: mover al Manager de proyecto, **archivar el espacio**, crear un agente en el espacio, cambiarle el repo | Los cuatro abortan; el Manager conserva su `project_id` |
| RB6 | Recuperación completa | Las tres lecturas detectan lo sembrado en RB3; tras cancelar, el Manager responde con su perfil (B7); memoria, conversaciones y lista de proyectos intactas |
| RB7 | Backup tomado con Manager → restaurado en la candidata | E10 de SPEC §6.2, más el marcador (§5) |

## 4. GO §4.2: aislamiento y revocación

### 4.1 Superficies

«Hoy» es lo que ve un agente con su credencial en `main` **[C]** (base: BR §2, ID §1.3, releído).

| Superficie | Hoy | Decisión 8B | Costo |
|---|---|---|---|
| **Nombres de agentes** (`st agents`, `GET /agents`) | Ve **todos** los agentes de la persona: completos los de su proyecto, `{name, projectId}` del resto (`routes/acp.ts:404-409`) | **Cambia SPEC L6:** a un agente con perfil Manager se le devuelven solo él mismo y los agentes de proyectos autorizados (completos). El resto **no aparece**. Un filtro en la misma ruta | S |
| **Proyectos** (nombres, lista) | `/api/projects` acepta solo la cookie: un token de agente recibe 401 (BR §2) | Sin cambio. Los nombres de los autorizados los da la consulta agregada (§9.5). Ninguna ruta le nombra uno no autorizado | 0 |
| **`st status`** | `/agents` + `/works` + `/tasks` (`acp-runtime/bin/st:459-461`) | Hereda el filtro de arriba; sus trabajos y tareas propias son vacíos | 0 |
| **Conocimiento de proyecto** | Solo su proyecto (`acp/knowledge.ts:677-690`) | El de los autorizados, por `readableProject` (SPEC §4.2) | en SPEC |
| **Conocimiento global** | Todo agente con proyecto lee lo global; lo escribe solo la persona (`acp/knowledge.ts:471`, `:303`) | **Lo lee.** Es texto de la persona, sin proyecto. **Limitación dicha:** una entrada global puede nombrar cualquier proyecto | 0 |
| **Metadatos del turno** (`[st-contexto]`, encabezado) | Proyecto y tarea del mensaje, qué más corre del mismo agente (`routes/acp.ts:257-274`) | Solo su espacio. Sin cambio | 0 |
| **Conocimiento ofrecido solo** | Hasta 5 títulos, solo con una tarea, solo `current` y verificados por la persona (`acp/knowledge.ts:774-781`) | El espacio no tiene tareas: **no se le inyecta nada** | 0 |
| **Referencias cruzadas** (`#123`, `PR #45`, `@agente`, ids de mensajes en un texto de un proyecto autorizado) | El texto se entrega tal cual | **No se filtra texto.** Seguir la referencia da el mismo 404 que algo inexistente (tarea: `acp/tasks.ts:524-528`; mensaje: `routes/acp.ts:317-318`). **Limitación dicha:** el Manager puede saber *que existe* algo fuera de su lista si un texto autorizado lo nombra | 0 |
| **Relaciones entre tareas** | — | El detalle de una tarea autorizada no expande título ni estado de una tarea enlazada de otro proyecto: solo el número. **Sin verificar [H]** si hoy un enlace puede cruzar proyectos: caso de prueba A9 | S si hace falta |
| **Mensajes directos** | Lee solo los dirigidos a él o enviados por él (`routes/acp.ts:317-318`) | Igual. En 8B nadie más que la persona le escribe (N5) y él no escribe a nadie (N2). Los directos entre otros agentes no son de ningún tema: **no se abren** | 0 |
| **Mensajes de temas** | — | Uno por id, de un tema de un proyecto autorizado (L5). Incluye temas **archivados** de ese proyecto: archivar no es revocar | en SPEC |
| **Conversaciones archivadas propias** | — | Siguen legibles por él (son sus mensajes). Archivar una conversación del Manager no la saca de su alcance | 0 |
| **Archivos compartidos** | Los de su proyecto, o lo que la persona le adjuntó (`routes/acp.ts:2477`, `acp/shared.ts:515-518`) | **No se abre** la descarga de otros proyectos. La consulta agregada dice nombre y autor de un compartido nuevo, no su contenido. `st shared get` además está fuera del hook | 0 |
| **Búsqueda, temas, feeds, Pendientes, Métricas, guardados, plantillas** | 403 `owner-only` (`routes/acp.ts:1240-1247`) | Sin cambio (L7) | 0 |
| **Secretos** | Su proyecto y su cadena (`routes/acp.ts:1805-1831`) | Negados por perfil (N1) | en SPEC |
| **Esperas de GitHub de otros** | Solo las de su proyecto (`routes/acp.ts:388-390`) | No se abren como ruta; su estado viaja en la consulta agregada | 0 |
| **Push y plantillas de mensaje** | — | No le llegan a un agente | 0 |

Pruebas: A1–A9, una por fila con decisión, cada una en tres variantes como L1–L8 (autorizado · no
autorizado · recién revocado), con el `ST_TOKEN` del Manager y sin pasar por el hook.

### 4.2 Revocación

La lista se lee **en cada pedido**, en la misma consulta que el dato (SPEC §3). Regla de implementación:
la autorización **no** entra en ninguna caché del proceso (hoy `AgentRow` se guarda en memoria,
`acp/agents.ts:596`: la lista no va ahí) ni en ningún archivo del workspace.

| Momento | Pasa si |
|---|---|
| **Durante una ejecución** | La lectura siguiente del mismo turno da 404; el turno termina y lo dice |
| **Tras reanudar** (`session/resume`) | La primera lectura da 404, aunque el contexto reanudado tenga datos del proyecto |
| **Tras reiniciar** el runner y el backend | Igual |
| **Volver a autorizar** | Las lecturas vuelven; el marcador empieza de cero (§5): no se asume qué vio antes |
| **Archivar o eliminar el proyecto** | Igual que quitarlo |

### 4.3 Lo que la revocación no hace

Quitar un proyecto corta las lecturas **desde ese momento**. No deshace nada anterior:

| Qué | Por qué sigue | Cómo deja de usarse |
|---|---|---|
| Lo ya enviado al modelo | Salió de la instalación en cada llamada | No se puede retirar |
| El contexto de las sesiones abiertas y reanudables | Es el historial de la conversación con el modelo | «Reiniciar contexto» (§6) |
| Los mensajes de las conversaciones del Manager | Son historial de la persona; el Manager puede releerlos | Eliminar la conversación |
| La memoria nativa | Archivos en su workspace | «Reiniciar memoria completa» |
| El conocimiento del espacio | Filas en la base | Se archiva con «Reiniciar memoria completa»; **archivado no es borrado** |
| Backups | Copias anteriores | No cambian |

**Texto de la interfaz** (**cambia UX §11.4**; lo ajusta `@designer` en #1087):

> Quitaste Proyecto B. Desde ahora el Manager no puede leerlo. **No olvida lo que ya leyó:** puede seguir
> en sus conversaciones y en su memoria, y aparecer en una respuesta.
> **Deshacer** · **Ir a Memoria ›**

El mismo párrafo, con la tabla, va en `docs/SECURITY.md` (PR 10). La palabra «olvidar» no se usa para
describir ninguna acción.

## 5. GO §4.3: el marcador de cambios

**Cambia SPEC §3 y §4.5** (y SP §2.1): el marcador **no** es un archivo en el workspace.

**Por qué.** Un archivo que escribe `st` avanza cuando el comando termina, no cuando la respuesta llega a
la conversación: si el turno se interrumpe después, esos eventos se pierden. Además el workspace y la base
se restauran por separado, y de ahí salen los marcadores inválidos. En la base, el marcador se confirma en
la misma sentencia que entrega la respuesta y se restaura junto con los datos que numera.

**Dónde.** En la fila de `manager_projects` (la tabla de SPEC §4.1; sin tabla nueva): `cursor`,
`cursor_at`, `cursor_conversation_id`, `pending_cursor`, `pending_message_id`, `pending_attempt`. Quitar un
proyecto borra la fila y con ella su marcador. Por eso reemplazar la lista (§9.3) es **por diferencia**, en
una transacción: se borran los que salen y se insertan los que entran; la fila de un proyecto que sigue no
se toca y conserva su marcador.

**Definición [R]: un marcador por Manager y por proyecto, no por conversación.**

> **«Desde mi última consulta»** sobre un proyecto = lo ocurrido después de la última respuesta del
> Manager, **en cualquiera de sus conversaciones**, que consultó los cambios de ese proyecto con
> `--since last` y quedó entregada.

Por qué no por conversación: la persona es una sola y lee todas sus conversaciones; por conversación, una
conversación nueva no tendría «última» y repetiría todo el historial, y dos conversaciones contarían cada
cambio dos veces sin que nadie lo pida. Para que no haya duda, **cada salida empieza diciendo desde
cuándo**: `desde 2026-12-20 18:04 (conversación «Lunes»)`. Quien quiera otra ventana, la pide: `--since 7d`.

**Reglas**

| # | Regla | Cómo |
|---|---|---|
| M1 | No toca las marcas de lectura de la persona | La consulta no escribe en `conversations` ni en `reviewed_at`; solo en su fila de `manager_projects`. Test: esas tablas no cambian (SP §2.1 explica por qué no usar `read_at`) |
| M2 | Avanza solo con la respuesta entregada | `GET /changes?since=last` guarda la cota nueva en `pending_cursor`, con el id **y el intento** (`attempts`) del mensaje en curso de esa sesión (`runningIn`, `acp/agents.ts:1525`); sin mensaje en curso no escribe nada. Un trigger, al pasar a `done` un mensaje con ese id **y ese mismo intento**, copia `pending_cursor` a `cursor`. Es la misma sentencia que entrega el resultado (como la respuesta a un pedido, `acp/agents.ts:1824`) |
| M3 | Una respuesta interrumpida no lo mueve | `failed`, `uncertain`, devuelto a la cola o cancelado no confirman. Un mensaje interrumpido que vuelve a la cola (`release` y `requeue`, `acp/agents.ts:2141`, `:2160`) y termina `done` en **otro intento** tampoco: el intento no coincide (el mismo recurso que §3.2). El informe de una interrupción es **otro** mensaje: su `done` no coincide con `pending_message_id` |
| M4 | Varias consultas en un turno | Todas leen desde `cursor`; queda la cota de la última |
| M5 | Un período explícito (`ayer`, `7d`, un rango) | No lee ni mueve el marcador. `st overview` tampoco |
| M6 | Sin marcador (primer uso, o recién autorizado) | Responde el estado actual y las últimas 24 h, y lo dice: `sin consulta anterior: últimas 24 h` |
| M7 | Marcador inválido | Si algún número del marcador supera el máximo actual de su tabla, o no se puede leer: `marker: "invalid"`, se responde como M6 y la línea dice `marcador inválido: se repite desde …`. No se confirma hasta la próxima consulta entregada |
| M8 | Restauración | La base restaurada trae su propio marcador, coherente con sus datos: se repite lo posterior al backup que todavía exista. Restaurar solo el workspace no cambia nada |
| M9 | Ante la duda, repite | Toda rama sin confirmación deja el marcador donde estaba |
| M10 | Más de un slot (hoy es 1) | Si dos turnos consultan a la vez, confirma solo el que escribió último `pending_message_id`; el otro repite |

Pruebas: V5 y V6 de SPEC §6.1, más una por regla (#1089). **RB7** cubre M8.

## 6. R6/R7: dos reinicios

### 6.1 Costo de separarlos: bajo

«Reiniciar contexto» es un subconjunto de «Reiniciar memoria completa»: una ruta con un parámetro. **No
hace falta la alternativa mínima.**

### 6.2 Mecanismo [R]

`acp_agents.context_epoch INTEGER NOT NULL DEFAULT 0`. El claim lo manda con cada mensaje; el runner lo
guarda en el archivo de la sesión (`runner.mjs:844`). Al abrir, si el guardado no coincide con el del
mensaje, **descarta el archivo y abre una sesión nueva** en vez de reanudar (`runner.mjs:829-841`); la
sesión que el slot tenga abierta con otro número se cierra antes. Esa comparación va **antes** de la salida
de `runner.mjs:811`, que conserva una sesión con una tarea abierta: un número distinto cierra la sesión
siempre, a diferencia de un cambio de instrucciones. Un archivo sin el campo vale 0, igual que el valor
inicial de la columna: el deploy no reinicia a nadie.

Cubre **todas** las conversaciones, también las inactivas y las reanudables: cada una tiene su archivo
(`runner.mjs:62-63`) **[C]** y ninguna puede reanudar con un número viejo. No hace falta recorrerlas ni
tener la sesión en marcha. Se ofrece solo para el Manager.

| | **Reiniciar contexto** | **Reiniciar memoria completa** |
|---|---|---|
| Sesiones ACP de todas sus conversaciones | Nuevas desde el próximo mensaje | Igual |
| Memoria nativa (archivos) | Se conserva | Se borra (`deleteWorkspaceEntry`, `workspaceWrite.ts:581`; dentro del contenedor) |
| Conocimiento del espacio personal | Se conserva | Se **archiva**: pasa a `invalidated` con motivo «reinicio de memoria» (`acp/knowledge.ts:616-639`). La fila queda |
| Conversaciones y mensajes | Se conservan | Se conservan |
| Proyectos autorizados, modelo, esfuerzo, instrucciones, marcadores | Se conservan | Se conservan |
| Confirmación | Simple (`CMP-14`, se puede repetir sin daño) | Escribir «reiniciar» |
| Requiere | Que no haya un turno en curso | Lo mismo, y la sesión en marcha |

Orden de «memoria completa»: comprobar → borrar archivos → archivar conocimiento → subir el contador. Un
fallo corta ahí y lo informa; repetirla es seguro.

**Textos de confirmación** (los ajusta `@designer`):

> **Reiniciar contexto.** El Manager empieza cada conversación sin recordar lo conversado. **Se conserva:**
> tus conversaciones, su memoria y lo que anotó.

> **Reiniciar memoria completa.** **Deja de usarse:** lo conversado, su memoria (se borra) y lo que anotó
> (se archiva, con tus ideas y decisiones). **Se conserva:** tus conversaciones, los proyectos que puede
> leer, sus ajustes y las copias de seguridad. Escribí «reiniciar».

El segundo es el texto corto de `@designer` (PR #1298): el anterior ocupaba unas 8 líneas y, en 375 px con
el teclado abierto, empujaba el campo o los botones. Que el Manager puede releer las conversaciones
conservadas no va en la confirmación: queda dicho en §4.3 y en `docs/SECURITY.md`.

### 6.3 El conocimiento archivado no vuelve [C]

No existe un estado «archivado»: es `invalidated` (`acp/knowledge.ts:51`).

| Camino | Qué hace con una entrada invalidada |
|---|---|
| Inyección automática en `[st-contexto]` | No: solo `state = 'current'` verificadas por la persona, y solo con una tarea (`acp/knowledge.ts:779-781`). En el espacio personal no hay tareas: **nunca se inyecta nada** |
| `st know search` | No: pide `state=live`, que es `current` y `unverified` (`acp-runtime/bin/st:407`, `acp/knowledge.ts:690-693`). `--all` sí las trae |
| Detección de parecidas al agregar | No: solo vigentes (`acp/knowledge.ts:438-439`) |
| `st know show k<N>` | **Sí**, con su estado «invalidada», si se conoce el número (`acp/knowledge.ts:296-304`) |

Para que la última fila no desmienta la confirmación: el hook del Manager **no admite `--all`**, y tras el
reinicio su contexto ya no tiene los números. Prueba F6b: después de «memoria completa», ninguna búsqueda
del Manager devuelve una entrada anterior y Memoria muestra los dos bloques vacíos. En la interfaz, «Lo que
anotó» lista solo lo vigente.

### 6.4 Ideas y decisiones personales: al conocimiento del espacio

**Cambia PROT §1 («Recordar») y SEG D6.** Sin almacenamiento nuevo:

- **Conocimiento del espacio** (`st know add "título" --category decision|preference|fact -t "texto"`): las
  ideas y decisiones personales que la persona quiera conservar. Nacen «por verificar», la persona las ve
  y corrige en Memoria › «Lo que anotó», entran en la base y en su backup.
- **Memoria nativa:** solo preferencias de trato y forma de trabajo.
- Nunca el estado de un proyecto (ya está en PROT).

El hook admite `st know add` solo con `-t` (ya rechaza `-f`, SPEC §4.3).

**Cambia UX §11.5:** el bloque «Reiniciar la memoria» pasa a tener las dos acciones.

## 7. R3: si N′ falla

- 8B sale con memoria **solo** en el conocimiento del espacio personal (§6.4 ya lo deja como lugar de lo
  importante). La lista blanca queda sin herramientas de archivo.
- **No** se habilita ninguna herramienta general de escritura (GO R3).
- Se informa a la persona **antes** de proponer el release, con el caso que falló.
- En la interfaz: el bloque «Preferencias y datos tuyos» de Memoria no se dibuja; «memoria completa» no
  borra archivos (no hay) y deja de exigir la sesión en marcha.

Se decide al cerrar el PR 6 (#1084), con el resultado medido.

## 8. GO §4.5: experiencia

Comprobado contra UX §11 (PR #1276):

| Pedido | UX | Estado |
|---|---|---|
| Sin selector de destinatarios | Compositor sin «Para:» (§11.3; §2, fila del compositor) | ✔ |
| Sin mensajes internos de coordinación | En el hilo, solo el mensaje de la persona y la respuesta (§3). En 8B además no existen: N2 y N5 | ✔ |
| Sin llamadas de herramientas en el chat | «ni sus consultas, ni sus herramientas» (§3) | ✔ |
| Procedencia discreta y consultable | Marcas por línea y «Procedencia y fuentes ▾» (§3, §11.3) | ✔ |
| Incertidumbres y contradicciones señaladas | `[incierto]`, `[contradicción]` (SPEC §4.5) | ✔ |
| Navegación sencilla entre conversaciones | Lista + hilo (§11.3) | ✔ |
| Sin paneles ni configuración avanzada | Ajustes tiene cuatro campos y nada más (§11.4): proyectos que puede leer, **Modelo**, **Esfuerzo** y su sesión. No se dibuja nada de 8C ni 8D (§11.0) | ✔ |
| Escritorio y teléfono | e2e en los dos (SPEC §5, PRs 8–9) | pendiente de implementación |
| iPhone real, teclado abierto | Sin inspeccionar (`MOB-2`) | **tarea #1092** |

**Modelo y Esfuerzo se quedan en Ajustes del Manager.** No son configuración avanzada: están en el pedido
original de la persona, y sin ellos no se puede hacer la evaluación del candidato inicial (Sonnet 5.5 con
esfuerzo medio, GO §1 y §7 punto 8; la regla de SPEC §8.4 es subir primero el esfuerzo y después el
modelo). Lo que **no** se muestra: slots, runtime, instrucciones, skills, conversaciones en paralelo ni
ninguna otra opción de los ajustes de un agente común.

Cambios de texto que esta adenda le pasa a `@designer`: §4.3 (revocación), §6.2 (dos confirmaciones), §7
(sin bloque de memoria nativa si N′ falla).

## 9. Contrato de API

Para #1085 (CLI), #1086 y #1087 (frontend) y el backend simulado del e2e. Prefijos reales: `/api` y
`/api/acp`. Errores con la forma de hoy: `{ "error": "<código>" }`. Lo que no figura **no cambia**.

### 9.1 Cuenta

| Ruta | Cambio |
|---|---|
| `GET /api/auth/status` | Con sesión iniciada agrega `homeScreen: "overview" \| "manager"` (`routes/auth.ts:106-116`) |
| `PUT /api/auth/home-screen` · cuerpo `{ "homeScreen": "overview" \| "manager" }` | **Nueva.** 200 `{ "homeScreen" }` · 400 `bad-home-screen` · 409 `no-manager` (pide `manager` sin Manager) · 401 |

### 9.2 Alta

| Ruta | Cambio |
|---|---|
| `POST /api/sessions` · `acpAgent: { "name", "profile": "manager", "model"?, "effort"? }` | Crea sesión, agente y espacio personal. 201 como hoy. Si la persona **ya tiene un Manager** (con cualquier nombre): 200 con la sesión existente y `"replayed": true`, también si esa sesión está terminada (no se reactiva; la interfaz mira `status`); no se crea nada y `name`, `model` y `effort` del pedido se ignoran (F1). 400 `manager-no-project` si trae `projectId` · 409 `agent-name-taken` (el código que ya existía para un nombre tomado; corrige el `name-taken` de la primera versión de esta adenda) |

### 9.3 Manager (solo la persona; un token de agente: 403 `owner-only`)

| Ruta | Cuerpo | Respuesta | Errores |
|---|---|---|---|
| `GET /api/acp/manager` | — | 200 `{ "name", "sessionId", "spaceId", "projects": [{ "projectId", "name" }], "contextEpoch", "nativeMemory": true \| false }` | 404 `no-manager` |
| `PUT /api/acp/manager/projects` | `{ "projectIds": [..] }` (reemplaza la lista, por diferencia: §5) | 200 `{ "projects": [..] }` | 404 `project-not-found` si alguno no es un proyecto común vivo de la persona (no se escribe nada) · 404 `no-manager` · 400 `bad-projects` |
| `POST /api/acp/manager/reset` | `{ "scope": "context" }` o `{ "scope": "memory", "confirm": "reiniciar" }` | 200 `{ "scope", "contextEpoch", "memoryFilesDeleted", "knowledgeArchived" }` | 409 `busy` (turno en curso) · 409 `session-stopped` (solo `memory`) · 400 `confirm-required` · 400 `bad-scope` · 404 `no-manager` |

`spaceId` es el id del espacio personal. Con él, el frontend usa **las rutas de temas de hoy sin cambio de
forma**: `GET /projects/:pid/conversations`, `POST /conversations`, `GET /conversations/:id/feed`,
`…/read`, `…/archive`, `…/search`, `POST /messages` (`to`: el nombre del Manager), adjuntos y
`GET /knowledge?projectId=`. Memoria nativa: `GET /agents/:name/memory`, la de hoy
(`routes/acp.ts:1594`). Estado, modelo, esfuerzo y cuenta: `GET /agents` y `PUT /agents/:name`, los de hoy; con `projectId` sobre el Manager, 409 `manager-project-fixed`.

| Ruta existente | Cambio |
|---|---|
| `GET /api/acp/agents` (la persona) | Cada agente agrega `"profile": "developer" \| "manager"`. El Manager trae `projectId = spaceId` |
| `GET /api/projects` | No devuelve el espacio personal |
| `/ws/acp` | Sin tipos nuevos: la lista y los reinicios publican `{ "type": "agents" }` |
| `POST /api/acp/messages` | 403 `manager-no-send` (el Manager a otro agente) · 403 `manager-owner-only` (un agente al Manager) |

### 9.4 Lecturas del Manager (token de un agente con perfil Manager)

`project` es el id o el nombre exacto de un proyecto autorizado. No autorizado, archivado o inexistente:
**el mismo 404** en todas.

| Ruta | Cambio |
|---|---|
| `GET /api/acp/tasks?project=` · `/tasks/:id` · `/tasks/:id/tree` | Aceptan un proyecto autorizado. 404 `project-not-found` / `task-not-found` |
| `GET /api/acp/knowledge?project=` · `/knowledge/:id` | Ídem. La lista no dice qué proyectos existen |
| `GET /api/acp/messages/:id` | También un mensaje de un tema de un proyecto autorizado. 404 `not-found` |
| `GET /api/acp/agents` | Solo él y los agentes de proyectos autorizados (§4.1) |
| Toda escritura sobre un proyecto autorizado | 404 o 403: leer no da escribir (N3) |

### 9.5 Consulta agregada

`GET /api/acp/changes` — solo un agente con perfil Manager (otro agente: 403 `manager-only`).

| Parámetro | |
|---|---|
| `project` | Id o nombre. **Ausente = resumen** de todos los autorizados (`st overview`): no lee ni mueve marcadores |
| `since` | `last` o una fecha ISO en UTC. Los nombres (`ayer`, `7d`) los resuelve el CLI |
| `until` | ISO, opcional, solo con `since` de fecha |

```json
{
  "project": { "id": "…", "name": "Proyecto A" },
  "since": { "kind": "marker", "at": "2026-12-20T18:04:00Z", "conversationId": "…", "conversationTitle": "Lunes" },
  "until": "2026-12-21T09:30:00Z",
  "marker": "ok",
  "lines": [
    { "label": "hecho", "at": "…", "text": "PR #12 mergeado (sha abc1234)", "ref": { "kind": "pr", "id": "12" } },
    { "label": "declarado", "by": "architect-a", "at": "…", "text": "pasó #41 a review", "ref": { "kind": "task", "id": "41" } }
  ],
  "pending": { "questions": 1, "interrupted": 0, "held": 0 },
  "unseenTopics": 3,
  "truncated": null
}
```

- `since.kind`: `marker` · `period` · `none` (M6). `marker`: `ok` · `none` · `invalid` (M7).
- `label`: `hecho` · `persona` · `declarado` · `viejo` (con `since` en la línea). `ref.kind`: `task` ·
  `message` · `pr` · `knowledge` · `shared` · `wait`.
- `truncated`: `null`, o un objeto por sección cortada (§11.3). Tope: 100 líneas por sección.
- Resumen (sin `project`): `{ "projects": [{ "id", "name", "pending": {…}, "unseenTopics", "lastEventAt" }] }`.
- Errores: 404 `project-not-found` · 400 `bad-since` · 403 `manager-only`.
- El texto de cada línea pasa por la redacción de secretos y, si viene de GitHub, por `externalText`, como
  todo lo que se muestra (invariantes del repositorio).

### 9.6 Runner (no lo usan el frontend ni el CLI)

`POST /api/acp/runner/claim`: `contract: 3`; la respuesta agrega el encabezado `X-ST-Profile` y, en el
cuerpo del mensaje, `contextEpoch`.

## 10. GO §5: nota para la Etapa 7 y el frente ACP

Registrada en el conocimiento del proyecto y enlazada desde #945 (Etapa 7) y #874 (ACP·D). Texto:

> **Perfil liviano: ≈ 5 veces menos contexto por llamada [M].** LAB §5, una corrida por celda, pares en el
> mismo minuto, adaptador 0.108.0. Sin `CLAUDE.md`, MCP, skills ni preset de herramientas, y con un
> protocolo de 5 líneas: **5,6 a 6,4 k** tokens por llamada contra **28,4 a 29,2 k** del agente de
> desarrollo, en Haiku, Sonnet y Opus 5.5 (≈ 80 % menos). Por pieza: preset de herramientas ≈ 10 k,
> `PROTOCOL` completo ≈ 3,5 k.
>
> **Qué es y qué no.** Es reducción del **contexto inicial**, el prefijo que cada llamada vuelve a leer.
> **No es** reducción de consumo total: casi todo ese prefijo se lee de caché, y el total de un turno
> depende de cuántas llamadas hace y de cuánto crece la conversación (SP §5: una sesión larga cuesta 3 a 4
> veces una nueva). No hay medición de consumo total de un agente liviano en trabajo real; la primera
> será el piloto de 8B. La varianza del agente normal entre pasadas fue de 28 a 42 k.
>
> **Posible aplicación [H]:** agentes que no programan (revisión de texto, QA de lectura, coordinación).
> No se diseña un framework de perfiles ni se amplía 8B: 8B tiene exactamente dos perfiles, `developer` y
> `manager`.

## 11. Resultado de operación E8-M

Llegó el 2026-12-21 (`OPS-RESULT E8-M`, parcial, issue #1274; conocimiento k80), medido sobre la copia del
backup de producción de ese día, esquema v57. **Cambia SPEC §2.3, §4.1, §5 y §8.2.**

### 11.1 Sin índice por fecha en `task_events`

| Dato [M] | Valor |
|---|---|
| Filas de `task_events` | 3 685 en total (desde 2026-11-27); 2 037 en los últimos 7 días |
| Recorrer 7 días sin índice por fecha | 3 a 4 ms (una corrida, archivo en caché) |

**Decisión:** 8B sale **sin** el índice `task_events(owner_user_id, created_at)`. Se quita la fila
condicional de la migración (SPEC §4.1) y la condición del PR 4 (SPEC §5): la medición con 100 000 filas
sintéticas se conserva solo para fijar el umbral con un número medido, ya no decide la migración.

**Umbral de revisión:** se agrega el índice (migración solo de índice) cuando la consulta por período pase
de **50 ms de mediana**, o cuando `task_events` supere **40 000 filas**, lo que ocurra primero. Las
40 000 salen de extrapolar en línea recta el dato de arriba [E]: ≈ 1 µs por fila da 50 ms cerca de 50 000
filas. Al ritmo actual (≈ 290 filas por día) faltan unos cuatro meses. Es más prudente que el «≈ 100 veces»
anotado en k80, que no descuenta el crecimiento lineal del recorrido; es una sola corrida, así que el
número de filas es orientativo y el que manda es el tiempo. `--since last` no depende de esto: va por id.

### 11.2 Memoria: corrige SPEC §8.2

Memoria por contenedor de sesión, según Docker (incluye caché de archivos), agentes **con** repositorio [M]:

| Estado | Medido | SPEC §8.2 decía |
|---|---|---|
| 1 slot, reposo prolongado | **≈ 90 a 105 MiB** (4 muestras) | ≈ 0,4 GB |
| 1 slot, tras actividad reciente | **320 a 380 MiB** | — (es a lo que correspondía el ≈ 0,4 GB) |
| 2 slots, reposo | ≈ 160 MiB (1 muestra) | — |
| Agentes trabajando | 0,5 a 2,5 GiB | < 1 GB [E] para el Manager |

- El ≈ 0,4 GB de SPEC es el piso **tras actividad**, no el reposo prolongado.
- El reposo se infirió por la última escritura en disco, no por la base.
- **El caso del Manager no está medido:** en producción no existe ninguna sesión de agente sin
  repositorio. Lo mide QA en laboratorio (#1090): reposo prolongado, tras un turno y durante un turno, con
  el perfil real. Hasta entonces, «menos que un agente con repo» sigue siendo [H].
- El tope por defecto de 2 GiB (SPEC §8.2) se mantiene [R] y se confirma con esa medición: los 2,5 GiB son
  de agentes que compilan y prueban.

### 11.3 Tope de líneas de `st changes`

Eventos por día [M]: el 96 % está en 3 proyectos. Proyecto más activo: tablero, mediana 68 y máximo 377;
esperas de GitHub, mediana 85 y máximo 1 043. Segundo proyecto: tablero, mediana 265 y máximo 557 (3 días).

| Regla | Valor | Por qué |
|---|---|---|
| Tope por sección (tablero, esperas, temas, conocimiento, compartidos) | **100 líneas** | Cubre entero un día mediano del proyecto más activo (68) y deja la salida completa en ≈ 10 k tokens [E] como máximo |
| Esperas de GitHub | **Una línea por espera**, con su último estado y cuántos eventos tuvo; no una por evento | 1 043 eventos en un día son repeticiones de pocas esperas [H]: sin agrupar, la sección sería ruido |
| Al pasar el tope | Quedan las 100 **más recientes**; antes de ellas, una línea con el total omitido y su desglose por tipo, y el período exacto para pedirlas (`--since <desde>..<hasta>`) | Nada se omite en silencio |
| `st overview` | Sin líneas: solo cuentas por proyecto | — |

**Con el marcador (§5):** una respuesta truncada **sí** confirma el marcador (M2), porque la salida dice
cuánto quedó afuera y cómo leerlo. No confirmarlo dejaría al Manager repitiendo el mismo día sin alcanzar
nunca el presente. El protocolo del Manager lo obliga a decirlo: «hubo N cambios más que no detallé».

**En el contrato (§9.5):** `truncated` pasa a ser un objeto por sección, ausente si nada se cortó:
`"truncated": { "tasks": { "omitted": 277, "from": "…", "to": "…", "byKind": { "status": 190, "note": 87 } } }`.
Cada línea de espera agrega `"events": <n>`.

Sin medir: cuántas esperas distintas hay detrás de los 1 043 eventos, y el tamaño real en tokens de 100
líneas. Los fija el PR 4 con datos sintéticos de ese volumen (día de 377 y de 1 043).

## 12. Qué no se verificó

- Que el adaptador informe su versión en `initialize` (§2, paso 2), y que `session/resume` respete las
  opciones del perfil (sigue pendiente de LAB).
- Si un enlace entre tareas puede cruzar proyectos (§4.1, A9).
- El contenido del kit del host: es privado. Cómo llama a la comprobación de §3.3 lo define operación.
- Los nombres de columnas, triggers, rutas y códigos de error son propuestas: `@developer` puede
  ajustarlos en el PR si mantiene el comportamiento, avisando a quien escribe el backend simulado.
- La memoria de un contenedor de agente sin repositorio y el tamaño real de la salida de `st changes`
  (§11.2, §11.3).
- Los costos son [E].

— `@architect` (Shared Terminal)
