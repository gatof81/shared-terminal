# Etapa 8 — Adenda al diseño: decisiones de la persona y ajustes

Adenda de `@architect` al [informe](./informe.md) (tarea #930, historia #927, épica #863). Registra
lo que la persona decidió el 2026-12-21 y resuelve cuatro ajustes que pidió: privacidad de los
encargos entre proyectos, revocación, Manager liviano y costo. Es documentación: no cambia código,
configuración ni producción.

**Donde esta adenda y el informe difieren, vale la adenda.** Los cambios están listados en §1.2.

**Documentos de base:** **INF** [`informe.md`](./informe.md), **BR**
[`inv-backend-runtime.md`](./inv-backend-runtime.md), **SP**
[`inv-sincronizacion-proactividad.md`](./inv-sincronizacion-proactividad.md), **UX**
[`ux-manager.md`](./ux-manager.md), **ID**
[`inv-identidad-aislamiento.md`](./inv-identidad-aislamiento.md). El protocolo del Manager está en
[`protocolo-manager.md`](./protocolo-manager.md).

**Marcas.** **[M]** medido, **[C]** verificado en código (`main` en `89124a19`, con su ancla),
**[H]** hipótesis, **[R]** recomendación. Las rutas son relativas a `backend/src/` salvo las que
empiezan con `frontend/` o `acp-runtime/`. Los ejemplos son ficticios («Proyecto A», «Proyecto B»,
`@architect-a`).

## 1. Decisiones de la persona

### 1.1 Registro

| | Decisión | Estado |
| --- | --- | --- |
| **P1** | Dónde viven las conversaciones del Manager | **Espacio personal oculto**, con 11 condiciones (§2). «Sin proyecto artificial» se refiere a la experiencia: una fila interna marcada como personal es aceptable |
| **P2** | Manager como agente con marca y lista de proyectos autorizados | Aprobado |
| **P3** | Aprobaciones dichas en el chat del Manager | Las acciones sensibles mantienen tarjetas de aprobación **verificadas por el backend** |
| **P4** | Secretos en encargos del Manager | Inicialmente **sin acceso indirecto a secretos**. Medir las limitaciones en el piloto |
| **P5** | Crear tareas o pedir | Inicialmente el Manager **delega al Architect** del proyecto |
| **P6** | Orden de entregas | 0 Laboratorio y mediciones → **8B** lectura → **8C** comunicación y delegación → **8D** memoria, seguimiento y proactividad → **8E** validación integral y piloto final. 8.5 y 9 quedan contempladas en el diseño, **sin implementación anticipada** |
| **P7** | Paso 0 | Autorizado completo: laboratorio aislado, protocolo del Manager y un pedido consolidado de solo lectura a operación con las tres mediciones. Sin información privada en GitHub ni cambios en producción |
| **P8** | Salida a la red local (#814) | Resolver **antes del piloto integral y antes de incorporar colaboradores** |
| **P9** | Pantalla inicial | **Configurable por usuario** |
| **P10** | Resumen | Se conserva |
| **P11** | Lo que inicia el Manager va a «Resúmenes» | Aprobado |
| **P12** | Push del Manager solo para recordatorios por defecto | Aprobado |
| **P13** | Procedencia | Disponible **de forma discreta**, sin ruido visual. Inferencias, contradicciones y datos inciertos **sí se identifican claramente** |
| **P14** | La memoria se corrige conversando | Aprobado |
| **P15** | Nombre | Manager |
| **P16** | Memoria personal: memoria nativa más conocimiento del espacio personal | Aprobado |
| **P17, P18** | Baja de una colaboradora; cuenta y costo de su Manager | Se deciden **antes de la Etapa 8.5** |

Límite de la autorización: documentación, laboratorio aislado, investigación, especificaciones y
plan. **No** cambios funcionales de producto, migraciones de producción, creación del Manager
productivo ni despliegues. El trabajo se detiene al terminar el paso 0 y la especificación de 8B.

### 1.2 Qué cambia respecto del informe

| | El informe decía | Ahora |
| --- | --- | --- |
| P9 | «La pantalla inicial en escritorio pasa a ser el Manager» (INF §15, UX D1) | Una preferencia por usuario. El valor por defecto no cambia nada para quien no la toque **[R]**; UX §1 se ajusta en la especificación de 8B |
| P13 | Etiquetas de procedencia siempre a la vista (INF §10, §15; UX D5) | La procedencia se consulta bajo demanda (en «Cómo llegó a esto» o al tocar la línea). Siempre a la vista quedan solo tres marcas: inferencia, contradicción, dato incierto |
| P3 | «No al principio» (INF §15), con «aprobar por raíz» como opción futura (BR §4, opción 2) | Regla permanente de la etapa: una acción sensible se autoriza con una tarjeta respondida por la persona en el proyecto destino. «Aprobar por raíz» queda descartado (§3.4) |
| §7 del informe | El destinatario ve las palabras literales de la persona, puestas por el backend (INF §3, §5, §7; ID §3.4 punto 2) | **Se retira.** El destinatario recibe solo texto del Manager más una marca de procedencia (§3) |
| P6 | Tres entregas y 8E convertida en validación | Cuatro pasos con nombre: 8B, 8C, 8D y 8E como validación integral y piloto final |
| P8 | #814 antes del piloto integral y de 8.5 | Igual, confirmado como condición de 8E |

### 1.3 Ajustes pedidos y dónde se resuelven

| Ajuste | Dónde |
| --- | --- |
| Memoria de la actividad de la persona y compromisos con fecha (§4.1 del mensaje) | Tarea **#933** (`@qa`). No se duplica acá (§6) |
| Seguimientos por condición explícita (§4.2) | Tarea **#933** |
| Privacidad de encargos entre proyectos (§4.3) | §3 |
| Revocación de permisos (§4.4) | §4 |
| Costo y eficiencia (§4.5) | §5 y `protocolo-manager.md` |
| Laboratorio de herramientas y seguridad (§5) | Tarea **#928** (`@developer`). Su resultado se enlaza en §5.2 |

## 2. Espacio personal oculto: las 11 condiciones como requisito

### 2.1 Mecanismo

Hoy `projects` no distingue tipos: sus columnas son identidad, nombre, idempotencia de creación y
archivo (`db.ts:3207-3215`), más las de automatización agregadas después (`db.ts:1425`, `:1566`)
**[C]**.

Propuesta **[R]**, dos piezas en la base y una regla en el código:

1. **Columna `projects.kind`** (`'project'` por defecto, `'personal'`), con un índice único parcial
   por dueño para `kind = 'personal'` y un trigger que rechaza cambiar `kind`. La base garantiza a
   lo sumo un espacio por usuario y que no cambia de tipo, sin depender de quien escriba la ruta.
2. **Trigger sobre `acp_agents`** que rechaza poner `project_id` de un espacio personal en un
   agente que no sea el Manager de ese usuario.
3. **Negar por defecto.** `ownsProject` (`acp/agents.ts:1516-1522` y `projects/directory.ts:307-314`)
   pasa a significar «proyecto común vivo». Todas las rutas que lo llaman rechazan entonces el
   espacio personal con el 404 de siempre. Las que sí lo necesitan usan un segundo control
   explícito, «proyecto común o mi espacio personal»; la lista está en §2.3. Una ruta nueva que
   nadie revise queda cerrada, no abierta.
4. **Trigger sobre `projects`** que rechaza cambiar `repo`, `automation`, `continuation` y
   `deploy_source` en una fila personal. Hace falta porque negar por defecto **no alcanza a los
   módulos que filtran con su propio SQL** en vez de llamar a `ownsProject` (§2.3).

La alternativa de filtrar el espacio en cada consulta que lo lista queda descartada: una ruta
olvidada lo mostraría.

**Límite del punto 3 [C].** Cubre solo lo que pasa por `ownsProject`. Automatización
(`acp/externalWaits.ts:695`, `:907`, `:1012`), plantillas (`acp/messageTemplates.ts:99`),
conocimiento (`acp/knowledge.ts:288`) y el directorio (`projects/directory.ts`) comprueban la
pertenencia con una consulta propia: cada uno necesita su decisión, y están en §2.3.

### 2.2 Requisitos

«Prueba» nombra el archivo de tests donde va el caso; ninguno existe todavía.

| # | Condición | Requisito verificable | Dónde se impone | Prueba |
| --- | --- | --- | --- | --- |
| 1 | Creación automática | El espacio existe antes del primer uso del Manager y crearlo dos veces da la misma fila | No pasa por `POST /projects` (`routes/projects.ts:29`). Se crea junto con el agente Manager, con una clave de creación fija; el índice único de creación ya lo hace idempotente (`db.ts:3216`) **[C]** | `projects/directory.sqlite.test.ts`: dos creaciones concurrentes, una fila |
| 2 | Independiente de los proyectos visibles | Archivar, renombrar o borrar cualquier proyecto no lo afecta, y a la inversa | Sin claves entre filas de `projects` **[C]**. La lista de proyectos autorizados (ID §3.1) es una tabla aparte | Mismo archivo: archivar todos los proyectos comunes deja el espacio intacto |
| 3 | Sin repositorio obligatorio | Se crea y funciona con `repo` vacío; no admite configurarle uno | `repo` ya es opcional **[C]** (BR §1). Las rutas de automatización (`routes/acp.ts:1689-1711`) **no** pasan por `ownsProject`: filtran con su propio SQL (`acp/externalWaits.ts:695`, `:907`; escritura en `:1012`) **[C]**. Se impone con el trigger de §2.1.4 y con `kind = 'project'` en esas dos lecturas, para que respondan 404 | `acp/externalWaits.sqlite.test.ts`: leer, cambiar y probar la automatización del espacio dan 404; el `UPDATE` directo de `repo` aborta |
| 4 | Sin tablero propio visible | Ninguna ruta crea ni lista tareas en el espacio | Creación por la persona (`acp/tasks.ts:804-808`) y lecturas de tablero (`acp/tasks.ts:2364-2374`) pasan por `ownsProject`: quedan cerradas. El Manager no crea tareas (P5) | `acp/acp.sqlite.test.ts`: `POST /tasks` y `GET /tasks?project=` dan 404 |
| 5 | Sin agentes comunes | Solo el Manager del usuario puede tener ese `project_id` | Trigger de §2.1.2. Además, alta (`routes/sessions.ts:217-222`) y cambio de proyecto (`routes/acp.ts:1304`) ya pasan por `ownsProject` | `acp/acp.sqlite.test.ts`: crear o mover un agente común al espacio falla, por ruta y por SQL directo |
| 6 | No compartible | No existe operación que lo exponga a otro usuario | Hoy nada se comparte entre usuarios **[C]** (ID §1.2). Para 8.5: la tabla de miembros rechaza `kind = 'personal'` con un `CHECK` o trigger. Es requisito de 8.5, no de 8B | Se escribe con 8.5 |
| 7a | Excluido de listas y selectores | `GET /projects` no lo devuelve | `projects/directory.ts:228-231`. Es la única fuente de la interfaz: riel, Resumen, selector de sesión nueva y Proyectos leen de ahí (`frontend/src/projectDirectory.ts:23-40`, `projectsView.ts:173`, `newSession.ts:377`, `overviewView.ts:278`) **[C]** | `directory.sqlite.test.ts` y un caso e2e: el riel y el selector no lo muestran |
| 7b | Excluido de cupos | No cuenta para el máximo de 50 proyectos | El conteo de `projects/directory.ts:141` y el de `:243` (`MAX_PROJECTS_PER_OWNER`, `:20`) | `directory.sqlite.test.ts`: con 50 proyectos comunes, el espacio existe y el proyecto 50 se pudo crear |
| 7c | Excluido de lo que nombra proyectos a los agentes | Un agente común no ve el identificador del espacio | `GET /agents` devuelve a cualquier agente `{name, projectId}` de todos los agentes del dueño (`routes/acp.ts:404-409`) **[C]**: mostraría el `projectId` del Manager. Devolver `null` para ese caso | `acp/acp.sqlite.test.ts` |
| 8 | No convertible | No se puede renombrar, archivar ni cambiarle el tipo | Renombrar (`projects/directory.ts:273`) y archivar (`:295-304`) pasan por §2.1.3; el tipo, por el trigger de §2.1.1 | `directory.sqlite.test.ts`: las tres operaciones fallan; el `UPDATE` directo de `kind` aborta |
| 9 | Privacidad impuesta por el backend | Ningún agente común lee temas, mensajes, adjuntos ni conocimiento del espacio | Ya es así por construcción: los temas son solo de la persona (`routes/acp.ts:1240-1247`), un agente lee solo sus mensajes (`routes/acp.ts:899-908`), y tareas, conocimiento y adjuntos se filtran por el proyecto del agente (BR §2) **[C]**. Como ningún agente común puede pertenecer al espacio (fila 5), ninguno llega | `acp/acp.sqlite.test.ts`: un agente de Proyecto A recibe 404 en cada lectura del espacio; `search.sqlite.test.ts` para la búsqueda |
| 10 | Incluido en backup y restauración | Sus temas, mensajes, conocimiento, adjuntos y la memoria del Manager vuelven tras restaurar | Ya es así sin cambios: el backup copia la base entera, el workspace de cada sesión y todo archivo compartido que la base nombra (`backup.ts:4-10`, `:335`) **[C]**. La memoria nativa vive en el workspace del Manager (`acp/agentMemory.ts:5-7`) | `backup.test.ts`: un caso con el espacio y un adjunto suyo |
| 11 | Consumo y actividad contabilizados | Los turnos del Manager aparecen en Métricas | Métricas cuenta por agente del dueño, no por proyecto (`acp/metrics.ts:212-217`) **[C]**: el Manager entra en el total sin cambios. El filtro por proyecto (`routes/acp.ts:2105`) necesita el control explícito de §2.1.3 para aceptar el espacio. Los adjuntos tienen su propio cupo por proyecto (`acp/shared.ts:51-52`) | `acp/acp.sqlite.test.ts`: un turno del Manager suma al total y se puede filtrar |

### 2.3 Lecturas de `projects` revisadas

Las 53 sentencias de `backend/src` que leen o escriben `projects` **[C]**, agrupadas por lo que hay
que hacer con cada una:

| Grupo | Sentencias | Acción |
| --- | --- | --- |
| Lista, cupo, renombrar, archivar | `projects/directory.ts:139-141`, `:228`, `:273`, `:302`, `:310` | Excluir (filas 7a, 7b, 8) |
| Control de pertenencia | `acp/agents.ts:1518` y las rutas que lo llaman | Negar por defecto (§2.1.3); el detalle por ruta está abajo |
| Temas, Pendientes, archivo (consultas internas) | `acp/conversations.ts:143`, `:295`, `:722` | Aceptan sin cambios. **No alcanza:** varias rutas comprueban antes con `ownsProject` (tabla de abajo) |
| Búsqueda (consultas internas) | `acp/search.ts:496-627` | Aceptan sin cambios; la entrada pasa por `ownsProject` (tabla de abajo) |
| Plantillas de mensaje | `acp/messageTemplates.ts:78`, `:99` | SQL propio: hoy lo aceptaría. Agregar `kind = 'project'` en `:99`; sin uso previsto en el espacio |
| Conocimiento | `acp/knowledge.ts:288`, `:946` | SQL propio: acepta sin cambios, que es lo buscado para el Manager (P16) |
| Tareas y continuación | `acp/tasks.ts:1990`, `:2418`; `acp/continuationEngine.ts:368`; `db.ts:2248`, `:2285`; `acpInvariants.ts:471` | Sin efecto: el espacio no tiene tareas y su automatización nace en `off` (`db.ts:1425`, `:1566`) **[C]** |
| Esperas y automatización | `acp/externalWaits.ts` (19 sentencias), `acp/waitDelivery.ts:18`, `acp/agents.ts:526`, `db.ts:1968` | SQL propio. Configuración: cerrada por el trigger de §2.1.4 y `kind = 'project'` en `:695` y `:907` (fila 3). El resto no tiene efecto mientras `automation = 'off'`. Qué pasa cuando el Manager tenga esperas propias lo define #933 |
| Contexto y push | `acp/agents.ts:1503`, `acp/push.ts:139`, `:161` | Aceptar. El push no debe decir «Un proyecto»: nombra al Manager |
| Línea base fuera de línea | `acp/baseline.ts:245` | Lee un backup cerrado y solo saca números: marcar la fila como personal en su salida |
| Esquema y triggers | `db.ts:1319`, `:3207`, `:3263` | Sin cambios |

**Rutas que llaman a `ownsProject`, una por una [C].** `@developer` contó 18 llamadas a la función de
`acp/agents.ts` más la de archivar del directorio (revisión del PR #1286). Decisión para cada una:

| Ruta | Control | Con el espacio personal |
| --- | --- | --- |
| Lista de temas | `routes/acp.ts:1901` | **Abrir** (control explícito): es la lista de conversaciones del Manager |
| Crear un tema | `acp/conversations.ts:321` | **Abrir** |
| Marcar todo como visto | `routes/acp.ts:1947` | **Abrir** |
| Vaciar el archivo | `routes/acp.ts:1990` | **Abrir** |
| `POST /messages` con `projectId` | `routes/acp.ts:589` | **Abrir**, solo con el Manager como destinatario |
| Subir un adjunto sin tema | `routes/acp.ts:2442` | **Abrir** |
| Biblioteca | `routes/acp.ts:2552` | **Abrir**: los adjuntos de las conversaciones con el Manager |
| Filtro de Métricas | `routes/acp.ts:2105` | **Abrir** (fila 11) |
| Búsqueda acotada | `acp/search.ts:477`, `:705` | **Abrir** para la persona |
| Alta y cambio de proyecto de un agente | `routes/sessions.ts:219`, `routes/acp.ts:1304` | **Cerrada** (fila 5). El Manager se asocia por su propio camino de creación |
| Crear tareas y leer el tablero | `acp/tasks.ts:808`, `:2371` | **Cerrada** (fila 4) |
| Secretos del proyecto, administración | `routes/acp.ts:1679` | **Cerrada**: el espacio no tiene secretos |
| Secretos, lectura por un agente | `routes/acp.ts:1819` | **Cerrada**: el Manager recibe `404 no-project` en `st secret`. Es lo que pide P4 y lo que dice su protocolo |
| Archivar el proyecto | `projects/directory.ts:295` | **Cerrada** (fila 8) |

Son unas 10 rutas con control explícito. La lista exacta se vuelve a contar al implementar, con un
test que recorra las rutas con `:pid` o `projectId` y falle si aparece una sin decisión.

**Frontend.** Tres lugares resuelven un nombre de proyecto a partir de la lista y hoy mostrarían
«proyecto desconocido» para el espacio: Pendientes, resultados de búsqueda y el aviso push. Los tres
muestran «Manager» **[R]**. Lo cubre un caso e2e por lugar.

**Costo de la opción A, corregido.** El informe lo estimó «chico» (INF §3). Con esta revisión: una
migración (columna, índice, tres triggers), el control explícito en unas 10 rutas, `kind` en tres
consultas con SQL propio y unos 15 casos de prueba. Sigue siendo bastante menor que reconstruir dos tablas (opción B).

## 3. Privacidad de encargos entre proyectos

### 3.1 Qué se revisa

El informe proponía que el destinatario de un encargo leyera el mensaje original de la persona. Un
mensaje como «decile al equipo de Proyecto A que priorice los pagos, y al de Proyecto B que pause la
campaña hasta que cierre el contrato con el proveedor» llevaría a cada equipo el pedido del otro.
**Se retira.** Hoy el mensaje raíz ya es ilegible para el destinatario: `GET /messages/:id` responde
404 si el mensaje no es suyo (`routes/acp.ts:899-908`) **[C]**. No hay que cerrar nada: hay que no
abrirlo.

Las tres cosas que el informe mezclaba, separadas:

| | Qué es | Quién lo escribe | Qué ve el destinatario |
| --- | --- | --- | --- |
| **Procedencia** | El encargo nace de un mensaje de la persona al Manager | El backend (`root_id`, `routes/acp.ts:629`; el modelo no lo elige) **[C]** | Una marca: «encargo del Manager, originado en un pedido de la persona». Sin texto ni fecha del mensaje |
| **Contenido** | Lo que hay que hacer en ese proyecto | El Manager | El texto, presentado como texto del Manager |
| **Autorización** | Permiso para una operación sensible | La persona, con una tarjeta en el proyecto destino | La respuesta de la tarjeta, registrada en su proyecto |

La procedencia responde «¿esto viene de la persona o lo inventó un agente?». No responde «¿la
persona dijo exactamente esto?»: eso solo lo garantiza la opción (b) de §3.2.

### 3.2 Contenido compartible: tres opciones

| | (a) Texto del Manager + marca de procedencia | (b) La persona confirma el texto antes de enviarlo | (c) Cita parcial elegida por la persona |
| --- | --- | --- | --- |
| Qué recibe el equipo | Texto del Manager | Texto que la persona aprobó: ahí sí es «dicho por la persona» | Un fragmento literal más el texto del Manager |
| Fuga entre proyectos | Posible: depende de que el modelo escriba solo lo que corresponde | La persona la ve antes de que salga | Posible: el fragmento elegido puede traer datos de otro proyecto |
| Paráfrasis infiel | Posible | La persona la corrige antes | Baja en la cita, posible en el resto |
| Fricción | Ninguna | Un clic y una lectura por proyecto destino | Una selección por proyecto, en cada encargo |
| Qué hay que construir | Marca en el encabezado; tarjeta de encargo informativa (ya prevista, UX §4) | Lo anterior más un estado «esperando confirmación» y su tarjeta | Una interfaz de selección nueva |

**Recomendación para 8C [R]: (a), con dos condiciones.**

1. **La tarjeta de encargo muestra a la persona el texto exacto que salió hacia cada proyecto**, en
   la conversación del Manager, con la acción de cancelar el pedido si todavía no empezó (la
   cancelación ya existe, `routes/acp.ts:1484`) **[C]**. La persona ve lo enviado sin tener que
   aprobarlo.
2. **Se mide en el piloto** cuántos encargos llevaron información de otro proyecto o cambiaron el
   sentido del pedido (§5.4). Si aparece uno solo de fuga entre proyectos, se pasa a (b).

Por qué no (b) desde el principio: contradice el objetivo de la etapa (menos intervención) y en el
piloto personal todos los proyectos son de la misma persona, así que una fuga es un dato en el
lugar equivocado y no una exposición a un tercero. **Antes de colaboradores (8.5), (b) es
obligatoria** para todo encargo que cruce a un proyecto con miembros: ahí la fuga sí expone a otra
persona.

(c) queda descartada: es la que más cuesta en interfaz y en fricción, y no elimina la fuga.

**Riesgo residual declarado de (a).** La separación del contenido la hace un modelo. El protocolo se
lo indica (`protocolo-manager.md`, «Encargar»), pero una instrucción no es una garantía.

### 3.3 Cómo trata el encargo quien lo recibe

Un encargo del Manager es **un pedido de un agente**, con una marca de procedencia. El Architect lo
clasifica como cualquier pedido:

- Alcance claro y riesgo bajo: lo trabaja.
- Necesita aprobación de alcance, un GO, un secreto o una decisión: lo pide con una pregunta a la
  persona en su proyecto, como hoy.

La marca de procedencia no cambia esa clasificación. Sirve para la trazabilidad y para que el
Architect sepa que no es una iniciativa del Manager.

### 3.4 Autorización de operaciones sensibles

**Nunca se deriva del encargo** (P3). Estado verificado, que se conserva tal cual:

| Operación | Regla actual | Con el Manager |
| --- | --- | --- |
| Aprobar alcance con un mensaje | Exige un mensaje de la persona publicado en el proyecto de la tarea (`acp/tasks.ts:1901-1904`, `:1917`) **[C]** | El mensaje raíz está en el espacio personal: 404. No se abre |
| Aprobar alcance con una pregunta | Exige una pregunta respondida (`acp/tasks.ts:1813-1851`) **[C]** | Es el camino: la tarjeta |
| Responder una pregunta | Solo la persona; todo token de agente recibe 403 (`routes/acp.ts:2319-2322`, `:1240-1247`) **[C]** | Igual. El chat del Manager puede mostrar la tarjeta; el clic sale del navegador de la persona |
| Usar secretos del proyecto | Solo si la cadena nació en ese proyecto (`acp/agents.ts:1643-1653`, `routes/acp.ts:1819-1827`) **[C]** | La cadena nace en el espacio personal: `403 chain-outside-project` (P4). No se toca `chainOfProject`: el ajuste que proponía BR §3.3 punto 1 queda descartado |
| Reencolar, dar por revisado, ampliar presupuesto | Solo la persona (BR §4) **[C]** | Igual |

Consecuencia aceptada (P4): un encargo que necesite un secreto del proyecto no se puede completar
dentro de esa cadena. El Architect lo dice y la persona lo pide en el proyecto. Cuántas veces pasa
es una medición del piloto (§5.4).

### 3.5 Encargos simultáneos a varios proyectos

**Defecto verificado.** El origen de un objetivo es el mensaje raíz de la cadena
(`acp/tasks.ts:661-671`) y es único por dueño (`idx_tasks_origin`, `db.ts:2496`). Si el Manager
reparte un mensaje a los Architects de A y de B, el primero abre su objetivo y el segundo recibe
`409 origin-other-project` (`acp/tasks.ts:882-883`) **[C]**.

**Corrección [R]:** el origen se identifica por mensaje **y proyecto**. El índice único pasa a
`(owner_user_id, project_id, origin_key)` y la búsqueda del objetivo existente (`acp/tasks.ts:876-879`)
agrega el proyecto. Es una migración nueva que reemplaza un índice, sin reconstruir la tabla. Ningún
otro lector depende de la unicidad por dueño **[C]** (verificado por `@developer` en la revisión del
PR #1286): la inserción no nombra la columna en conflicto y el único lector es
`acp/tasks.ts:876-884`. Con el proyecto en la clave, `origin-other-project` deja de tener camino y
se borra. Cambia el contrato «One goal per request» de `docs/ACP_AGENTS.md:866-873`, que se
actualiza en el mismo PR.

Con eso, cada proyecto tiene su objetivo, y pedir dos veces el objetivo en el mismo proyecto
devuelve el existente (`created: false`, `acp/tasks.ts:884`), como hoy **[C]**.

### 3.6 Duplicados ante reintentos

**Qué protege hoy [C]:**

- `st send` manda una clave que es el hash de lo que envía (`acp-runtime/bin/st:271-277`), y el
  backend la ata a la ejecución en curso: `x<id del mensaje en ejecución>-<hash>`
  (`routes/acp.ts:619-623`), única por destinatario (`db.ts:3083`).
- Alcanza para un caso: el mismo comando repetido, con el mismo texto, dentro del mismo turno.

**Qué no protege [C]:**

| Caso | Por qué se duplica |
| --- | --- |
| El turno se corta y Shared Terminal lo reemplaza por un informe de recuperación | El informe es un mensaje nuevo, con otro id (`acp/agents.ts:1743-1771`): la clave cambia aunque el texto sea idéntico |
| El modelo reintenta con otras palabras | Otro hash |
| La persona reencola el mensaje y el modelo redacta distinto | Otro hash |

En los tres, el mensaje raíz es el mismo: el informe de recuperación hereda la raíz
(`acp/agents.ts:1767`) **[C]** (leído por dos revisores; no se corrió).

**Propuesta [R]: un encargo por mensaje raíz y proyecto destino.**

- El backend escribe el encargo en un tema del proyecto destino (BR §3.3), creado con una clave
  determinista de raíz y proyecto. La creación de temas ya es idempotente por su clave de creación
  (`acp/conversations.ts:316-339`, `db.ts:2949`) **[C]**: el reintento cae en el mismo tema. La
  ruta pública exige que esa clave sea un UUID v4 (`acp/conversations.ts:317`) **[C]**, así que la
  creación interna deriva la suya de la raíz y el proyecto con ese formato o entra por un camino
  propio del backend; lo fija la especificación de 8C.
- Un segundo **pedido** del Manager bajo la misma raíz hacia el mismo proyecto se rechaza con un
  409 que nombra el primero. El control va en la misma sentencia que inserta, para que dos envíos
  concurrentes no pasen los dos.
- Excepción explícita: `--again`, que ya existe en `st send` para pedir un envío nuevo a propósito
  (`acp-runtime/bin/st:274-275`) **[C]**.

Qué pasa si el turno del Manager se reintenta tras un corte:

| Momento del corte | Resultado |
| --- | --- |
| Antes de enviar | El reintento envía. Un encargo |
| Después de enviar a A, antes de enviar a B | El reintento a A recibe el 409 con el id del primero; el de B se envía. Un encargo por proyecto |
| Después de enviar a todos | Todos responden 409. El Manager informa los ids existentes |

Un mensaje nuevo de la persona («pedilo de nuevo») es otra raíz y por lo tanto otro encargo: es lo
que la persona pidió.

**Lo que esto no cubre.** Dos pedidos distintos sobre lo mismo (uno al Manager y otro directo al
Architect) son dos raíces. Sigue siendo protocolo: mirar el tablero antes de encargar (SP §6.2).

### 3.7 Cambios de 8C que resultan

Reemplaza las filas de 8C de INF §5:

| Capa | Cambio | Tamaño |
| --- | --- | --- |
| Backend | Encargo del Manager escrito en un tema del proyecto destino; excepción a `recipient-other-project` (`routes/acp.ts:653-658`) solo para el Manager y un proyecto autorizado | Mediano |
| Backend | Un encargo por raíz y proyecto, con `--again` | Chico |
| Persistencia | Origen de objetivo por mensaje y proyecto; se borra `origin-other-project` | Chico, con migración |
| Documentación | Contrato «One goal per request» (`docs/ACP_AGENTS.md:866-873`) | Chico |
| Runner | Marca de procedencia en el encabezado del destinatario (`acp-runtime/header.mjs:77`), sin texto del mensaje raíz | Chico |
| Backend + frontend | Lectura de la cadena por raíz para la persona; «Cómo llegó a esto»; tarjeta de encargo con el texto enviado | Chico + chico |
| ~~Backend + runner~~ | ~~Raíz legible y citada para el destinatario~~ | Retirado |

## 4. Revocación del acceso a un proyecto

Qué pasa cuando la persona quita un proyecto de la lista del Manager. «Piloto» es el Manager de la
persona (8B a 8E); «antes de 8.5» es la garantía que tiene que existir antes de incorporar
colaboradores.

| Qué | Al revocar | Piloto personal | Antes de 8.5 |
| --- | --- | --- | --- |
| **Lecturas nuevas** | El backend lee la lista en cada pedido (ID §3.1): la siguiente lectura responde el mismo 404 que un proyecto inexistente **[R]** | Garantía completa. Es la única fila que sostiene el aislamiento | Igual, más la prueba por ruta: cada lectura abierta al Manager tiene su caso de 404 tras revocar |
| **Envíos nuevos** | Un pedido a un agente del proyecto se rechaza: los destinatarios válidos salen de la misma lista (ID §3.3) **[R]** | Garantía completa | Igual |
| **Sesión ACP abierta y su contexto** | Lo ya leído sigue en el contexto de cada conversación del Manager. No hay forma de purgar un contexto por proyecto **[C]** (ID §4.4) | **Limitación aceptada.** El Manager puede repetir lo que leyó hasta que esa conversación se cierre o se compacte. No lee nada nuevo. El protocolo le indica no mencionarlo: es comportamiento, no garantía | Al revocar, el backend cierra las sesiones del Manager, que arranca la siguiente vez con una sesión nueva. Cómo hacerlo con el runner actual se especifica entonces **[H]** |
| **Memoria nativa** | Si el Manager anotó algo del proyecto, queda en su carpeta de memoria (`acp/agentMemory.ts:5-7`) **[C]** | **Limitación aceptada.** La persona la ve en la vista de Memoria y la corrige conversando (P14). El protocolo le pide no guardar estado de proyectos | Vaciar la memoria al revocar, o una memoria que no admita datos de proyectos. Se decide con uso real |
| **Conocimiento del espacio personal** | Las entradas que mencionan el proyecto quedan | **Limitación aceptada.** Es conocimiento de la persona, no del proyecto. Regla de diseño (P16): las decisiones de un proyecto se guardan en ese proyecto, no en el espacio | En 8.5 cada persona tiene su espacio: lo que su Manager escribió sobre un proyecto revocado queda en el espacio de esa persona. Hace falta poder listarlo por proyecto para borrarlo |
| **Resúmenes ya escritos** | Los mensajes del Manager en sus conversaciones no se modifican | **Limitación aceptada y correcta:** son el historial de la persona con su Manager | Igual por persona. Avisarlo al invitar: lo que el Manager de alguien ya le contó no se retira |
| **Adjuntos** | El Manager deja de poder bajar adjuntos del proyecto (lectura nueva). Los que copió a su conversación quedan como adjuntos del espacio | Limitación aceptada | Igual; los adjuntos del espacio tienen cupo propio (`acp/shared.ts:51`) **[C]** |
| **Búsqueda sobre el espacio personal** | La búsqueda es de la persona, no del Manager (`routes/acp.ts:2158`, solo dueño) **[C]**. Sigue encontrando los resúmenes viejos | Correcto: es su historial | La búsqueda de una colaboradora cubre solo su espacio y los proyectos donde es miembro, en la misma consulta (ID §4.3) |
| **Recordatorios y esperas que observan el proyecto** | Hoy las esperas son de GitHub y de un agente del propio proyecto (`acp/externalWaits.ts:825`; la entrega vuelve a comprobar proyecto y agente, `acp/agents.ts:526-530`) **[C]**. Las del Manager no existen todavía | Requisito para #933: la entrega comprueba la lista **en el momento de entregar**; si el proyecto fue revocado, la espera se cancela con un aviso sin contenido del proyecto, y no despierta al Manager | Igual. Es una garantía, no una limitación: sin ella una espera vieja filtra un evento posterior a la revocación |
| **Encargos en curso** | El trabajo ya está en el proyecto destino, en su tema, a cargo de su Architect | Sigue: revocar la lectura del Manager no cancela trabajo de un equipo. La persona lo ve en el proyecto | Igual |
| **Respuestas pendientes de entregar** | La respuesta automática a un pedido del Manager es un mensaje dirigido a él (`db.ts:2882-2891`) **[C]** | **Decisión [R]:** no se entrega al Manager. Queda registrada en el tema del proyecto, donde la persona la lee. Evita que entre contenido del proyecto al contexto después de revocar | Igual. La comprobación va en la entrega, junto con la de esperas |
| **Respaldos anteriores** | Conservan todo | Igual que hoy con cualquier dato borrado | Igual; se avisa al invitar (ID §4.5) |

**Resumen de la garantía.** En el piloto, revocar corta de inmediato todo lo que entra (lecturas,
envíos, entregas) y no retira lo que ya entró (contexto, memoria, resúmenes). Eso no compromete el
aislamiento entre proyectos: el residuo vive en el espacio de la misma persona que tenía el acceso.
Con colaboradores el residuo pasa a ser de otra persona, y por eso las filas de contexto, memoria,
esperas y respuestas pendientes necesitan garantía y no protocolo.

Esto no requiere una arquitectura multiempresa: son comprobaciones contra la misma lista en tres
puntos (lectura, envío, entrega) y un cierre de sesiones.

## 5. Manager liviano y costo

### 5.1 Configuración inicial

| Aspecto | Valor inicial | Base |
| --- | --- | --- |
| Slots | 1 | Decisión de la persona. Una segunda conversación en paralelo espera su turno |
| Repositorio | Ninguno | Ya se puede **[C]** (BR §1) |
| Protocolo | El de `protocolo-manager.md` (≈ 1,4 k tokens estimados, contra 3 393 medidos del actual) | Cambio de runner, 8B |
| Skills | Ninguna de desarrollo: sin `coordinar`, sin las de la imagen, sin las sincronizadas de la cuenta | Lista de skills 9 474 tokens **[M]**. Requiere lista por agente en el runner (BR §1) y `enabledPlugins` (Etapa 7, 7A·11 P3) |
| MCP y conectores | Ninguno: `disableClaudeAiConnectors` | 6 102 tokens desde el segundo turno **[M]** (7A·3 §1.4) |
| Herramientas | Solo shell (para `st`) y lectura de archivos propios | Definiciones 11 986 tokens **[M]**. Cuáles se pueden negar de verdad con el adaptador real: resultado de **#928** |
| `CLAUDE.md` de repo | No hay repo | 7 013 tokens **[M]** que el Manager no carga |
| Recuperación | Una consulta agregada por turno, salida compacta; detalle solo a pedido | SP §2 y §5 |

**Contexto inicial esperado [H]:** un agente de desarrollo arranca en 40,7 k tokens **[M]** (7A·3
§1.4). Sin repo, sin lista de skills, sin MCP y con el protocolo corto, el Manager debería arrancar
cerca de 20 k. No es una medición: sale de restar piezas medidas en otro agente. **La línea base
real la mide #928** y reemplaza este párrafo.

### 5.2 Herramientas y seguridad

Lugar reservado para el resultado del laboratorio (#928, `@developer`): qué herramientas se pueden
quitar con el adaptador real y el modo de permisos de las sesiones. Hasta entonces vale lo que la
persona fijó:

| Clase | Qué es | Ejemplo |
| --- | --- | --- |
| Lo que el modelo no necesita | Ahorro de contexto, no seguridad | No cargar skills ni MCP |
| Restricción de configuración del runtime | Reduce superficie; no es frontera | Negar herramientas en los ajustes de la sesión |
| Garantía del backend y del entorno | La única frontera | Lista de proyectos, rutas que rechazan su token, secretos cerrados, contenedor sin privilegios |

Una regla de instrucciones o un patrón de shell no cuentan como frontera. El Manager consulta y
gestiona con herramientas autorizadas por nombre y nunca recibe una credencial administrativa
(ID §5).

### 5.3 Modelo y esfuerzo

Lo que la Etapa 7 dejó establecido:

- Modelo y esfuerzo se configuran por agente y se pueden cambiar sin tocar el runner **[C]** (7A·3
  §1.1).
- Cambiar el **esfuerzo** a mitad de una sesión no invalida la caché; cambiar el **modelo** sí
  **[M]** (7A·3 §1.3).
- No hay datos para comparar modelos: nunca corrió el mismo rol con dos modelos (7A·1 §2.3) **[M]**.
- Ningún agente del proyecto corre hoy con un modelo menor que Opus 5.5 **[C]** (7A·3 §1.1).

**Valor inicial [R]: Sonnet 5.5 con esfuerzo medio.** No es el modelo más caro ni el que usan los
agentes de desarrollo. La razón es el tipo de trabajo: leer una salida compacta, resumir y redactar
un encargo, sin razonamiento largo sobre código. Que alcance es una **hipótesis**, y el riesgo
concreto es la precisión (prueba V4: no inventar progreso).

Referencia de precio (tabla al 2026-11-03 citada en `docs/design/etapa-7/e7-datos-v2.md`, a
confirmar en la página oficial antes de usarla): por token, Sonnet 5.5 cuesta la mitad que Opus 5.5
y la cuarta parte que Fable 5.2.

**Cómo se compara en el piloto [R]:**

1. Una batería fija de preguntas con respuesta conocida, sobre datos de laboratorio: las de V2, V4 y
   V5 de SP §7, más cinco encargos de prueba (dos con datos de otro proyecto mezclados).
2. Se corre con Sonnet 5.5 medio y con Opus 5.5 medio, cada una en sesiones nuevas (el cambio de
   modelo reescribe la caché: no se alterna dentro de una sesión).
3. Se compara contra el oráculo de la base: aciertos, afirmaciones sin respaldo, marcas de
   inferencia omitidas, fugas en encargos, tokens y tiempo por turno.
4. Regla de decisión: se queda el modelo más barato que no tenga ninguna afirmación sin respaldo ni
   ninguna fuga. Si Sonnet falla ahí, se sube el esfuerzo antes que el modelo (no invalida la
   caché).
5. Haiku 5.5 se prueba solo si Sonnet pasa con margen.

La batería se repite al cambiar el protocolo, el modelo o el adaptador.

### 5.4 Qué se mide en el piloto

| Medida | Cómo | Fuente |
| --- | --- | --- |
| **Tokens procesados** por turno y por día | Entrada + salida + lectura de caché + escritura de caché | `agent_messages.usage_json` (`acp/usage.ts`) **[C]** |
| **Caché** | Proporción de lectura sobre escritura; activaciones en frío (escritura ≥ 80 % del contexto) | Mismo registro |
| **Cuota de suscripción** | Porcentaje de la ventana al empezar y terminar un período medido | Hoy no se registra: la base guarda tokens, no límites (`acp/usage.ts:9-11`) **[C]**. Anotación manual de la persona, como propuso la Etapa 7 (`e7-datos-v2.md`) |
| **Costo económico real** | Lo facturado. Con suscripción el costo marginal es cero hasta agotar la cuota; el «equivalente en precio de API» es una referencia, no un gasto | Factura; el equivalente se calcula con la fórmula de `e7-datos-v2.md` |
| **Precisión** | Afirmaciones del Manager contra la base, en la batería y en una muestra semanal de respuestas reales | Oráculo SQL (SP §7) |
| **Calidad** | Respuestas que la persona corrigió, repreguntó o descartó | Mensajes siguientes en la misma conversación; conteo manual sobre una muestra |
| **Intervenciones humanas** | Tarjetas respondidas, encargos cancelados, veces que la persona fue al proyecto a pedir lo mismo | Preguntas, cancelaciones y mensajes de la persona por proyecto |
| **Activaciones innecesarias** | Turnos iniciados por el Manager sin nada que informar | Turnos sin mensaje de la persona como raíz y con ≤ 3 llamadas (criterio de SP §5) |
| **Tiempo de respuesta** | Del envío de la persona al fin del turno | `created_at`, `started_at`, `finished_at` del mensaje **[C]** |
| **Encargos con fuga o paráfrasis infiel** (§3.2) | Revisión de todos los encargos del piloto contra el mensaje de origen | Manual; son pocos |
| **Encargos trabados por secretos** (P4) | Respuestas `chain-outside-project` en cadenas del Manager | Log del backend (`routes/acp.ts:1823-1827`) **[C]** |
| **Costo del otro lado** | Tokens de los turnos de Architect originados por el Manager | `usage_json` de los mensajes con esa raíz |

Los cuatro primeros se informan siempre por separado. Sumar tokens procesados con lectura de caché
incluida y llamarlo «costo» es el error que la Etapa 7 ya documentó: la lectura de caché es la mayor
parte del volumen y la menor parte del precio.

**Referencia previa [M + extrapolación]:** 4 a 15 millones de tokens procesados por día con resumen
diario y activaciones agrupadas (SP §5), medidos en un agente con contexto de repositorio. El
Manager liviano debería quedar por debajo **[H]**.

## 6. Memoria de la actividad de la persona y seguimientos por condición

Los define la tarea **#933** (`@qa`, trabajo `e8-seguimientos`): memoria de lo que la persona hizo,
decidió, pidió y prometió; compromisos con fecha que se pueden completar, cancelar o aplazar;
seguimientos por condición explícita reutilizando esperas, eventos y entrega. Corresponden a 8D y no
bloquean 8B.

Dos requisitos de esta adenda que ese diseño tiene que respetar:

- La entrega de una espera o recordatorio comprueba la lista de proyectos en el momento de entregar
  (§4).
- Sin tablero nuevo en el espacio personal (§2.2, fila 4).

## 7. Qué no se verificó

- El tamaño real en tokens del protocolo y el contexto inicial del Manager: los mide #928.
- Que Sonnet 5.5 alcance para la precisión pedida: es la comparación de §5.3.
- La lista exacta de rutas que comprueban un proyecto (§2.3): dos conteos dieron 17 y 19; se fija
  con un test al implementar.
- Cómo cerrar las sesiones del Manager al revocar con el runner actual (§4): no hace falta para el
  piloto.
- Los planes de consulta de las lecturas con lista de proyectos: se comprueban al implementar, como
  exige el repositorio (`acp.sqlite.test.ts`).

— `@architect` (Shared Terminal)
