# Etapa 8 · 8A·3 — Experiencia del Manager

Propuesta de `@designer` para la tarea #865 (épica #863). Solo diseño: no se tocó el frontend del producto.

> **Adenda 8B (tarea #931, 2026-12-21).** La persona decidió P1 (espacio personal oculto), P9 (pantalla
> inicial **configurable**), P13 (procedencia **discreta**; se marca solo lo que pide cuidado) y aprobó P10–P12,
> P14 y P15 como estaban. Este documento ya está ajustado a esas decisiones: §0, §1, §3 y §9 cambian, y
> **§11** define las pantallas del primer piloto (8B: el Manager solo lee). Cada sección dice a qué entrega
> pertenece: **8B** lee · **8C** encarga · **8D** avisa.
Base: `main` en `6413fda8`. Datos ficticios («Proyecto A», «@arquitecto-a»).

**Marcas.** **[M]** medido o visto renderizado (con su evidencia). **[C]** verificado en código
(`archivo:línea`; las rutas son relativas a `frontend/src/` salvo que se indique otra cosa). **[H]** hipótesis.
**[R]** recomendación. Los IDs de regla (`NAV-8`, `STA-11`…) son los de `DESIGN.md`.

**Fuentes que no repito.** Qué puede hacer el Manager con el runtime, la lectura entre proyectos y el chat
sin proyecto: 8A·1 (`inv-backend-runtime.md`). Marcador «desde la última consulta», etiquetas de
procedencia y espera `at`: 8A·2 (`inv-sincronizacion-proactividad.md`, PR #1261). Identidad, autoridad
delegada, memoria y 8.5: 8A·4 (`inv-identidad-aislamiento.md`, PR #1259). La persona eligió el
«espacio personal oculto» (8A·1 §5a, P1): qué muestra cada lista de proyectos, en §11.1.

**Prototipo** (estático, datos ficticios): [`prototipo-manager.html`](./prototipo-manager.html), armado
con `frontend/src/styles/tokens.css` (abrilo desde el repo; cada pantalla tiene su ancla). Capturas
renderizadas en Chromium a 1280×800 y 390×844, también a 125 % sin desborde horizontal **[M]**:

| Pantalla | Escritorio | Teléfono |
|---|---|---|
| Entrada en la navegación + chat con lista de conversaciones | `shared:1148` | `shared:1153` (inicio), `shared:1154` (lista) |
| Respuesta con «Cómo llegó a esto» desplegado | `shared:1149` | `shared:1155` |
| Mensaje que inicia el Manager (resumen diario y recordatorio) | `shared:1150` | `shared:1156` |
| El encargo dentro del proyecto | `shared:1151` | `shared:1157` |
| Primer uso | `shared:1152` | — |

Las capturas de la tabla de arriba son de 8A·3 y muestran las etiquetas de procedencia anteriores; el
prototipo ya dibuja las de §3. Las de 8B están en §11.

No es Safari ni un teléfono real: el teclado abierto (`MOB-2`) queda **no inspeccionado**.

---

## 0. Resumen

1. **El Manager es la primera fila de la navegación**, encima de Resumen y de Proyectos, en escritorio y
   en el teléfono. **Qué abre la app lo elige la persona** (Cuenta › «Pantalla inicial», por usuario;
   por defecto, «Resumen», lo de hoy: §11.2). Resumen y Pendientes se
   quedan como están: son gratis (no gastan un turno), funcionan aunque el Manager no esté, y el Manager
   los cita en lugar de copiarlos. **[R]**
2. **El chat es un tema de proyecto sin «Para:»**: el mismo hilo, compositor, búsqueda, adjuntos, ⋯ del
   mensaje, archivar y eliminar. Lo nuevo son tres piezas chicas: la fila de procedencia de cada línea,
   «Cómo llegó a esto» y la tarjeta de encargo (§2–§4). **[R]**
3. **Solo se ve tu conversación.** Las consultas del Manager a otros agentes se pliegan dentro de su
   respuesta, en «Cómo llegó a esto», cerrado por defecto. Muestra lo que quedó registrado (mensajes por
   `root_id`, tareas, temas), no la actividad de herramientas, que vive solo en memoria (8A·1 §6). **[R]**
4. **Lo que necesita tu decisión no pasa por el Manager.** Una pregunta abierta aparece en su respuesta
   como la misma tarjeta de Pendientes, y el clic lo manda tu navegador (8A·4 §3.4). El Manager nunca
   suma al número de Pendientes. **[R]**
5. **Lo que inicia el Manager va a una conversación fija, «Resúmenes»**, salvo un recordatorio, que va
   donde se pidió. Cada mensaje dice por qué te escribe y dónde se cambia. **[R]**

---

## 1. Lugar en la navegación

**Hoy [M, C].** Escritorio: sidebar con «Resumen» (marcada en `#/`), Proyectos, Agentes sin proyecto y
Sesiones (`sessionCore.ts:776`); el contenido de `#/` es Resumen (`NAV-8`). Teléfono: la lista es el
inicio y «Resumen» es su primera fila (`DEC-30`). Pendientes es un diálogo con su píldora en el
encabezado (`NAV-5`, `acpInbox.ts:207`). Capturas del mock del e2e, mismo tamaño que el prototipo.

**Propuesta [R].**

| Lugar | Hoy | Con el Manager |
|---|---|---|
| Sidebar (escritorio) | Resumen · Proyectos · Agentes sin proyecto · Sesiones | **Manager** · Resumen · Proyectos · Agentes sin proyecto · Sesiones |
| `#/` en escritorio | Resumen | **Resumen, salvo que la persona elija «Manager»** en Cuenta › «Pantalla inicial» (§11.2). Con «Manager», abre su última conversación |
| Inicio del teléfono | lista; Resumen primera fila | lista; **Manager primera fila**, con su estado (las palabras de §11.6) y la hora de su última actividad. Con «Manager» elegido, abre su lista de conversaciones y ‹ vuelve a la lista |
| El Manager en la dirección | — | `#/manager`, `#/manager/c/<cid>[/m/<id>]`, `#/manager/memory`, `#/manager/settings`. El espacio personal **no** tiene dirección de proyecto (§11.1) |
| Dentro de un proyecto | el rail reemplaza la sidebar | igual. ‹ vuelve a la entrada desde la que se entró (`NAV-6`) |
| Pendientes | diálogo + píldora | **igual**: es la única lista de lo que te espera |
| Agentes sin proyecto | lista los agentes sueltos | **el Manager no aparece ahí** ni su sesión en Sesiones: tiene su fila. Su sesión se abre desde Ajustes › «Abrir su sesión» |

- **Forma de la página en escritorio.** La sidebar queda; el contenido se divide en la lista de
  conversaciones (≈ 18 rem, la receta del rail: cabeza, páginas, conversaciones) y el hilo
  (`--chat-col`). Es la forma de `RSP-2`: el ancho sobrante es contexto, no relleno. Entre 769 y 1099 px
  la lista se pliega en un botón «Conversaciones ▾» en la cabeza del hilo.
- **En el teléfono** el Manager es una pantalla como la de un proyecto (`NAV-2`): cabeza con ‹, nombre y
  palabra de estado; las páginas (Memoria · Ajustes, la grilla de `CMP-13` con dos celdas); la lista de
  conversaciones; y al pie «+ Conversación nueva» en la zona del pulgar (`MOB-3`). Una conversación ocupa
  la pantalla, con ‹, búsqueda y ⋯.
- **Señales de la fila «Manager»** (`STA-11`): negrita si hay algo sin ver, punto si está trabajando.
  Nunca número: lo que espera tu decisión ya cuenta en Pendientes.
- **Qué pasa a responderse conversando.** «¿Qué cambió desde…?», «¿en qué está el Proyecto B?», «¿qué
  quedó trabado?». Resumen sigue respondiendo «ahora» en vivo y sin costo. El Tablero no se duplica: el
  Manager enlaza tareas, no las lista (§2).
- **Por qué no reemplazar Resumen.** Es la vista que funciona sin el Manager (principio «los proyectos
  funcionan aunque el Manager no esté») y no gasta turnos. La persona decidió que se queda (P10).

## 2. El chat

Varias conversaciones independientes, cada una con su historial. Se buscan, se archivan y se retoman
como un tema. **Retomar** es abrir la conversación y escribir; el Manager recibe el `[st-contexto]` de
siempre (8A·2 §3). El historial entre conversaciones lo lleva su memoria (§6), no la interfaz.

**Componentes del tema [C] y qué hace falta [R]:**

| Pieza | Dónde está | Para el Manager |
|---|---|---|
| Hilo: burbujas, fila de estado del destinatario, pastillas ↑ ↓ (`DEC-34`), «Nuevos desde tu última visita» | `AcpThread` (`acpThread.ts:174`), `chatScroll.ts` | **tal cual**. La respuesta del Manager es «a la persona» y **nunca se pliega** (#418) |
| Compositor: campo, adjuntos, plantillas (`DEC-32`), envío | `AcpThread`, `AttachTray` (`acpAttach.ts:116`) | **cambio menor**: sin la fila «Para:» (`chipBox`, `acpThread.ts:428`), porque el destinatario es siempre el Manager. Indicación «Escribile al Manager…» |
| Búsqueda en el tema | `TopicSearch` (`topicSearch.ts:33`) | **tal cual** |
| Búsqueda global | `searchDialog.ts:113` | **cambio menor**: las conversaciones del Manager como un lugar más en el grupo Temas, con «Manager» en vez del proyecto |
| Lista de conversaciones del rail, fijar (`pinIcon`, `projectRail.ts:1131`), «Ver archivadas» | `projectRail.ts` | **cambio menor**: sin Equipo, Trabajos ni Archivo de agentes. La sublínea dice el último encargo o el próximo recordatorio |
| Conversación nueva, renombrar, archivar, eliminar (`DEC-35`) | `newTopicDialog` (`acpConversation.ts:563`), `deleteTopic` (`:637`) | **tal cual** (sin destinatarios en el diálogo) |
| ⋯ del mensaje: copiar enlace, guardar, «Contexto que recibió…» (`DEC-41`) | `acpContextSent.ts:21` | **tal cual** |
| Tarjeta de pregunta | `questionCard` (`acpQuestionCard.ts:28`) | **tal cual**, dentro de la respuesta (§3) |
| Tarjeta entre agentes plegada, «Ver detalle» | `chatFold.ts`, `acpThread.ts:2318` | **tal cual**, dentro de «Cómo llegó a esto» (§3) |
| Referencias de un mensaje (`#43`, `PR #41`) | `foldRefs` (`chatFold.ts:251`) | **tal cual**, como enlaces |
| Procedencia por línea, «Cómo llegó a esto», tarjeta de encargo | — | **nuevas** (§3, §4) |

## 3. Solo tu conversación, con trazabilidad bajo demanda

**Qué se ve.** Tu mensaje y la respuesta del Manager. Nada más en el hilo: ni sus consultas, ni sus
herramientas, ni las respuestas de los Architects. Hoy un pedido directo entre agentes ya no aparece en
ningún tema (8A·1 §6) **[C]**.

**«Cómo llegó a esto ▾»** — **8C** (prototipo `shared:1149`, `shared:1155`) **[R]**. En 8B ese lugar lo
ocupa «Procedencia y fuentes ▾» (abajo), que en 8C pasa a llamarse «Cómo llegó a esto» y suma los pasos:
- Una fila al pie de cada respuesta: el control y un inventario en `--c-muted` («1 consulta · 1 encargo
  · 4 fuentes», `STA-11`: inventario, no señal). Un `button` con `aria-expanded`, 44 px en táctil: la
  misma receta que «Ver detalle», con el mismo comportamiento al abrir y cerrar.
- Desplegado, un bloque hundido (`DEC-21`: fondo `--c-bg`, borde `--c-border`) con los pasos en orden:
  1. «Leyó lo que cambió en el Proyecto A desde …: 12 eventos de tareas, 1 PR» (la salida de
     `st changes`, 8A·2 §2.1);
  2. cada consulta como la **tarjeta entre agentes plegada** de hoy, con la respuesta anidada;
  3. cada encargo, con el enlace al tema del proyecto;
  4. «Fuentes:», los enlaces a lo que citó.
- Una línea fija al final dice el límite: «Las herramientas que usó no quedan guardadas: esto es lo que
  quedó registrado». La actividad del runner se pierde al reiniciar (`backend/src/acp/agents.ts:590`, 8A·1 §6),
  así que mostrarla a veces y a veces no sería peor que no mostrarla.
- **Lo que necesita el backend:** una lectura de la cadena por `root_id` (8A·1 §6, S). Sin ella, el
  bloque se reduce a «Fuentes».

**Procedencia de cada afirmación (P13, 8B) [R].** La persona pidió: la procedencia **disponible de
forma discreta, sin ruido**; marcado claramente **solo** lo que pide cuidado: inferencias, contradicciones
y datos inciertos o viejos (`shared:1186`, `shared:1195`).

El Manager sigue escribiendo las afirmaciones como lista, cada línea con su etiqueta del CLI al principio
(8A·2 §2.2). La interfaz la reconoce **solo como prefijo literal** (como «Para @owner:», sin interpretar el
texto) y la dibuja de una de dos maneras:

| Etiqueta del CLI | Cómo se ve | Palabra |
|---|---|---|
| `[hecho]` | **nada a la vista**; la referencia de la línea ya es un enlace | «comprobado en el tablero» (al desplegar) |
| `[persona]` | nada a la vista | «lo dijiste vos» (al desplegar) |
| `[declarado @x]` | nada a la vista | «según @x» (al desplegar) |
| `[inferencia]` | **marca** | **inferencia** |
| `[contradicción]` *(nueva)* | **marca**, y la línea dice las dos versiones | **no coincide** |
| `[incierto]` *(nueva)*, o un `[hecho]` sin ninguna referencia en su línea | **marca** | **sin confirmar** |
| `[viejo, desde F]` | **marca** | **dato del 12-12** (la fecha F) |

- **La marca** va al principio de la línea, donde el ojo la encuentra al recorrer la lista: una etiqueta
  con la palabra en `--fs-s` (no `--fs-xs`), peso 600, texto `--c-text` (13.7:1 sobre `--c-surface-2`),
  fondo `--c-surface-2` y borde `--c-border-control` (≥ 3:1). La línea sigue en `--c-text`, sin cursiva ni
  atenuar: lo dudoso se lee igual de bien; lo distingue la marca. **Sin color semántico** (`COL-6`: ámbar
  es «te espera», rojo es «falló»; ninguno es «dudoso») y la palabra es la señal (`COL-3`). Las cuatro
  marcas tienen la misma forma: no hay que aprender un código, se lee la palabra.
- **Lo discreto** se abre con **«Procedencia y fuentes ▾»** al pie de la respuesta (`shared:1187`,
  `shared:1196`), el mismo control y lugar que «Cómo llegó a esto» (un `button` con `aria-expanded`, 44 px en
  táctil) y un inventario en `--c-muted` («5 fuentes»). Desplegado: cada línea suma al final su procedencia
  en `--fs-s` `--c-muted` («— según @arquitecto-a, en «Exportador» 18-12»), y debajo va el bloque hundido
  con «Fuentes:» y qué leyó. Cerrado por defecto y por mensaje; no se recuerda.
- **Dos etiquetas nuevas del CLI** (`[contradicción]`, `[incierto]`) y la regla de usarlas van en el PROTOCOL
  del Manager (8A·2 §2.2 tenía cinco). Es un cambio chico para #932. Sin ellas, la interfaz marca solo
  inferencia, dato viejo y «sin confirmar» por falta de referencia.
- **Límite honesto [H]:** la etiqueta la escribe el modelo. Lo que la hace comprobable es el enlace a la
  fila que cita; por eso un «comprobado» sin ninguna referencia se marca «sin confirmar». La interfaz no
  interpreta el texto.
- Fuera de una lista, el texto corrido del Manager no lleva etiqueta: es conversación.

## 4. Del chat al proyecto (8C)

**En la respuesta del Manager** (`shared:1148`) **[R]**: un encargo se muestra como una **tarjeta de
encargo**, que es la fila de destinatario de un tema (`STA-14`) con su contexto: «Proyecto A ›
«Destrabar el exportador» · pedido a @arquitecto-a · trabajando» y «Abrir en el proyecto ›», que lleva a
`#/projects/<pid>/c/<cid>/m/<id>` (`NAV-1`). El estado avanza solo, como el de un destinatario. Si el
Architect creó una tarea, se agrega su enlace. En la lista de conversaciones del Manager, la sublínea dice
«Encargado a @arquitecto-a».

**Dentro del proyecto** (`shared:1151`, `shared:1157`) **[R]**, con el pedido escrito en un tema del
proyecto (8A·1 §3.3):
- Una **nota en la voz del sistema** al empezar el tema, la forma de `DEC-41`: «Shared Terminal · El
  Manager abrió este tema por un pedido tuyo». La cabecera del tema y su fila en el rail dicen «abierto
  por el Manager».
- El pedido del Manager **no se pliega** aunque vaya de un agente a otro: lleva tu intención. Arriba del
  texto va una **cita de origen**: «De parte tuya, tu mensaje al Manager de las 10:05:» y tus palabras
  literales, con la regla de 2 px `--c-accent` del párrafo «Para @owner:» y «Ver tu mensaje ›». La cita
  sale de `root_id`, leída por el backend (8A·1 §4.1, 8A·4 §3.4): el Manager no la puede escribir.
- Desde ahí todo es un tema común: respondés, el Architect crea tareas, y Pendientes y las
  notificaciones funcionan como siempre.
- En una tarea creada así, el detalle dice «Origen: tu mensaje al Manager ›» (el origen de un objetivo ya
  es la raíz de la cadena, 8A·1 §3.1 punto 6).

## 5. Proactividad (8D)

**Dónde aparecen [R].**
- **«Resúmenes»**: una conversación fija (`pinIcon`) que el Manager usa para lo que inicia sin que se lo
  pidas en ese momento: resumen diario o semanal, proyecto detenido. No se puede eliminar; sí archivar sus
  mensajes viejos.
- **Un recordatorio** va a la conversación donde lo pediste, para que el contexto quede al lado. Si ya
  está archivada, va a «Resúmenes» con el enlace.

**Cómo se distinguen** (`shared:1150`, `shared:1156`):
- En la cabecera del mensaje, una palabra de tipo junto al nombre: «Resumen diario», «Resumen semanal»,
  «Recordatorio», «Proyecto detenido».
- Al pie, por qué te escribe y dónde se cambia: «Te escribo porque pediste un resumen diario a las 09:00 ·
  Cambiar ›», o «Lo pediste el 18-12 en «Vacaciones de enero» · Ir a ese mensaje ›».
- Sin color propio ni franja: es un mensaje del Manager como cualquier otro (`STA-12`, escalón 1).

**Relación con Pendientes y las notificaciones [R].**
- **Decisión pendiente** no es un tipo de mensaje nuevo: el resumen dice «Te esperan 2 decisiones ·
  Abrir Pendientes ›», y el número sigue saliendo solo de Pendientes. Cada pregunta ya te llega por push
  sin pasar por el Manager (8A·2 §4.2).
- Un mensaje del Manager pone su fila en negrita (`STA-11`). Push: un tipo más en Notificaciones
  (`notificationsDialog.ts:56`, tipos en `backend/src/pushKinds.ts:13`): **«Mensajes del Manager»**,
  apagado por defecto salvo los recordatorios (D4).

**Configuración mínima**, en Manager › Ajustes, con guardado por campo (`CMP-16`) **[R]**:

| Campo | Valores | Por defecto |
|---|---|---|
| Resumen | Apagado · Diario a las HH:MM · Semanal el día D a las HH:MM | Apagado |
| Horario de silencio | desde HH:MM hasta HH:MM | 22:00–08:00 |
| Avisarme si un proyecto se detiene | sí · no (sin eventos y con tareas abiertas en 24 h) | sí, dentro del resumen |
| Proyectos que puede leer | una casilla por proyecto (8A·4 §3.1) | ninguno |

El horario de silencio lo respeta el Manager al declarar sus esperas `at` (8A·2 §4.3). Una pregunta
urgente de un agente no pasa por él. Los mismos ajustes se cambian conversando («pasá el resumen a las
8»); el formulario muestra el estado y lo deja corregir.

## 6. Memoria

8A·4 §6 separa tres cosas: preferencias en la **memoria nativa** del Manager, decisiones de un proyecto
en el **conocimiento** de ese proyecto, y compromisos como **esperas `at`** o tareas. La página
«Memoria» del Manager las junta en tres bloques independientes (`CMP-21`) **[R]**:

| Bloque | Componente que se reutiliza | Cómo se corrige |
|---|---|---|
| **Preferencias y datos tuyos** | la vista de memoria del agente, solo lectura, con la línea resaltada (`agentMemoryView.ts:116`, `DEC-38`, `DEC-39`) | «Corregir…» en cada línea abre la conversación con el compositor relleno («Corregí en tu memoria: ‹…›», la plantilla de `DEC-32`). El Manager edita y su respuesta muestra la línea nueva |
| **Decisiones por proyecto** | las filas de Conocimiento (`knowledgePage.ts:173`, `CMP-24`) que escribió el Manager, con su estado `STA-16` | en el proyecto, como cualquier entrada: verificar, editar, archivar |
| **Compromisos** | una lista: «Recordarte revisar los informes · 05-01, 09:00 · en «Vacaciones de enero» ›» | «Cancelar» por fila, si el backend deja cancelar una espera desde la persona [H]; si no, pidiéndoselo al Manager |

Sin editor de archivos para la memoria: la vía de corrección es una sola (la conversación), que el
Manager lee y deja registrada. Editar la memoria a mano queda en «Abrir su sesión».

## 7. Colaboradores (8.5), solo previsión

La misma identidad visual (nombre «Manager», su avatar, las mismas pantallas). Qué cambia para una
colaboradora que ve un solo proyecto **[R]**:
- **Navegación:** Manager y su único proyecto. Sin Resumen del servidor, Sesiones, Agentes sin proyecto,
  Terminal, Files, Git ni Sesión nueva. Pendientes solo con lo que le corresponde (8A·4 §4.3).
- **Ajustes del Manager:** «Proyectos que puede leer» en solo lectura («Lo define el dueño»). Ni modelo,
  ni sesión, ni «Abrir su sesión».
- **Memoria:** solo la de su Manager. Sin conocimiento global.
- **Primer uso:** una línea fija que dice el límite de 8A·4 §4.5: «Quien administra esta instalación
  puede acceder al servidor y sus respaldos».
- **Dentro del proyecto:** la cita de origen nombra a la persona («De parte de Colaboradora…»), no «tuya».

## 8. Estados

Cada uno usa las formas existentes (`STA-6`…`STA-10`, `CMP-7`, `STA-14`) **[R]**:

| Estado | Qué se ve |
|---|---|
| **Primer uso** (`shared:1152`) | `stateBox("empty")` en el hilo: qué hace, qué no («no decide por vos»), qué proyectos lee con «Cambiar ›», y tres sugerencias que **completan** el campo sin enviarlo |
| **Sin proyectos autorizados** | el mismo estado vacío con «Todavía no puede leer ningún proyecto · Elegí cuáles ›». El compositor sigue activo: recordar y conversar no necesitan proyectos |
| **Ocupado** | la palabra de `STA-14` en la cabeza: «trabajando aquí», «ocupado en «tema»», «N en cola · espera lugar». El compositor sigue activo: tu mensaje queda en cola y su fila lo dice |
| **Sin sesión iniciada** (detenido) | «detenido» en la cabeza y, sobre el compositor, en línea (`STA-12` escalón 1): «El Manager está detenido: tu mensaje queda en cola · Ponelo en marcha». No se bloquea escribir |
| **Sin cuenta conectada** (esperando login) | distinto de «detenido»: la sesión corre pero el modelo no tiene cuenta. En la cabeza «esperando login» (la palabra de hoy, §11.6) y, sobre el compositor, en línea: «El Manager no puede responder hasta que conectes su cuenta · Conectar cuenta». Tu mensaje queda en cola; no se bloquea escribir |
| **Sin Manager creado** | la fila «Manager» no aparece. Crearlo es una acción de administración (8A·4 §5), no de esta pantalla |
| **Error al leer** | `stateBox("error")` con «Reintentar». Una relectura fallida conserva lo último bueno con «sin actualizar» (`STA-8`) |
| **Envío fallido** | el borrador se queda: «No se envió al Manager.» (`STA-10`) |
| **Ejecución interrumpida** | la palabra y «Revisar interrupción» del tema, tal cual |

## 9. Decisiones de la persona

Resueltas el 2026-12-21 (numeración del informe 8A·5, PR #1269):

| 8A·3 | 8A·5 | Decisión |
|---|---|---|
| — | P1 | **Espacio personal oculto**: nunca aparece como proyecto (§11.1) |
| D1 | P9 | **Pantalla inicial configurable por usuario**: «Resumen» (por defecto) o «Manager» (§11.2) |
| D2 | P10 | Resumen se queda |
| D3 | P11 | «Resúmenes» fija y el recordatorio donde se pidió (8D) |
| D4 | P12 | Push del Manager solo para recordatorios por defecto (8D) |
| D5 | P13 | **Procedencia discreta**; marcadas claramente inferencias, contradicciones, datos inciertos o viejos (§3) |
| D6 | P14 | La memoria se corrige conversando, sin editor |
| D7 | P15 | Nombre «Manager» |

## 10. Qué hace falta para construirlo

| Pieza | Depende de | Tamaño |
|---|---|---|
| Fila «Manager», página con lista + hilo, Ajustes y Memoria | conversaciones del Manager (8A·1 §5) | UI M |
| «Pantalla inicial» por usuario (§11.2) | un campo del usuario, leído al arrancar | backend S + UI S |
| Compositor sin «Para:», búsqueda con el lugar «Manager» | lo anterior | UI S |
| Etiquetas de procedencia | prefijos del CLI (8A·2 §2.2) y la regla en el PROTOCOL del Manager | UI S |
| «Cómo llegó a esto» | lectura de la cadena por `root_id` (8A·1 §6) | backend S + UI S |
| Tarjeta de encargo y cita de origen en el proyecto | pedido en un tema del proyecto (8A·1 §3.3) y raíz legible (8A·4 §3.4) | backend M + UI S |
| Tarjeta de pregunta dentro de la respuesta | la ruta de Pendientes de hoy | UI S |
| «Resúmenes», recordatorios, horario de silencio | espera `at` (8A·2 §4.3) | backend M + UI S |
| Push «Mensajes del Manager» | un tipo más en `pushKinds.ts` | backend S + UI S |

Las especificaciones y las validaciones (`A11Y`, 360 px, teclado abierto en un teléfono real) van con cada
PR de la implementación, no acá.

## 11. Adenda 8B: el primer piloto (el Manager solo lee)

Pantallas renderizadas del prototipo (anclas `#d-8b-*` y `#p-8b-*`), Chromium a 1280×800 y 390×844, sin
desborde horizontal a 125 % **[M]**. No es Safari ni un teléfono real; el teclado abierto (`MOB-2`) sigue
**no inspeccionado**.

| Pantalla | Escritorio | Teléfono |
|---|---|---|
| Hilo, procedencia cerrada (lista de conversaciones 8B a la izquierda) | `shared:1186` | `shared:1195`; lista `shared:1194` |
| «Procedencia y fuentes» desplegado | `shared:1187` | `shared:1196` |
| Ajustes, con un proyecto recién quitado | `shared:1188` | `shared:1197` |
| Memoria | `shared:1189` | `shared:1198` |
| Sin cuenta conectada | `shared:1190` | `shared:1199` |
| Sin proyectos autorizados (primer uso) | `shared:1191` | — (misma pieza) |
| Error al leer | `shared:1192` | — (misma pieza) |
| Cuenta › «Pantalla inicial» | `shared:1216` | `shared:1217` |

### 11.0 Qué entra en cada entrega

| Pieza | 8B | 8C | 8D |
|---|---|---|---|
| Fila «Manager», página con lista de conversaciones + hilo, compositor sin «Para:» | ✔ | | |
| Conversación nueva, renombrar, archivar, eliminar, buscar en el tema, adjuntos | ✔ | | |
| Marcas de procedencia y «Procedencia y fuentes» (§3) | ✔ | | |
| Ajustes: proyectos autorizados, modelo, esfuerzo, su sesión (§11.4) | ✔ | | |
| Memoria: preferencias, lo que anotó, reiniciar (§11.5) | ✔ | | |
| «Pantalla inicial» en Cuenta (§11.2) | ✔ | | |
| Estados: vacío, sin proyectos, ocupado, detenido, sin cuenta, error, envío fallido (§11.6) | ✔ | | |
| Tarjeta de pregunta dentro de la respuesta | | ✔ | |
| Tarjeta de encargo, cita de origen en el proyecto, «Cómo llegó a esto» completo (§3, §4) | | ✔ | |
| «Resúmenes», recordatorios, horario de silencio, «avisarme si se detiene», push, bloque Compromisos (§5, §6) | | | ✔ |

En 8B **no se dibuja** nada de 8C ni 8D: ni la conversación «Resúmenes», ni campos de Ajustes apagados, ni
«próximamente». Una pregunta abierta que el Manager menciona va como texto con «Abrir Pendientes ›»
(`shared:1186`), no como tarjeta.

### 11.1 El espacio personal no es un proyecto (P1)

Dónde se listan o eligen proyectos hoy **[C]** y qué muestra cada lugar con el Manager **[R]**:

| Lugar | Dónde | Con el espacio personal |
|---|---|---|
| Sidebar y lista de inicio del teléfono, «Proyectos» y su contador | `sessionCore.ts:734` | no aparece ni cuenta. El Manager tiene su fila arriba |
| «Seguir en…» del inicio del teléfono | `recentsView.ts:1` | no aparece: la fila «Manager» ya está primera, con su estado y su hora |
| Resumen: tarjetas por proyecto y «Agentes sin proyecto» | `overviewView.ts:537`, `:631` | ni tarjeta ni el Manager entre los agentes sueltos |
| Selector de proyecto del rail («Proyecto A ⌄») | `projectRail.ts:1348` | no aparece. La página del Manager no tiene ese selector |
| Búsqueda global, filtro «Proyecto:» | `searchDialog.ts:138` | no es una opción. Con «Todos», sus conversaciones salen en Temas y Mensajes con el lugar «Manager» (§2); con un proyecto elegido, no salen |
| Pendientes, agrupado por proyecto | `acpInbox.ts:471` | en 8B no le llega nada del Manager (no pregunta: conversa). Si en 8C algo llegara, el grupo se llama «Manager», nunca el del espacio |
| Métricas, filtro «Proyecto» | `metricsView.ts:343` | no es una opción. Sus turnos cuentan en «Todos los proyectos» como el agente «Manager» (el costo del piloto se mide ahí) |
| Plantillas: alcance y menú del compositor | `messageTemplates.ts:196`, `acpThread.ts:4294` | no es un alcance. En su compositor se ofrecen las globales |
| Diálogo de agente nuevo, «Proyecto del agente» | `newSession.ts:371` | no es una opción |
| Ajustes de un agente, «Proyecto» (mover) | `acpSettings.ts:641` | no es una opción; el Manager no tiene esa fila |
| Sesiones del sidebar | `sessionCore.ts` | su sesión no aparece; se abre desde Ajustes › «Abrir su sesión» |
| Cupos de la cuenta (sesiones, CPU, memoria) | `newSession.ts:1009`, `admin.ts:460` | ningún cupo nombra el espacio. Su sesión cuenta como una sesión más de la cuenta, igual que hoy la de cualquier agente |
| Límite de la Biblioteca | `sharedLibrary.ts:375` | sin Biblioteca propia en 8B; si un adjunto choca con un límite, se dice al adjuntar (`STA-10`) |
| Conocimiento: filtro «Este proyecto / Global» | `knowledgePage.ts:336` | lo que anotó el Manager no es global ni aparece en ningún proyecto: solo en su Memoria (§11.5) |
| Guardados, Archivo, Equipo, Trabajos, Tablero | `savedPage.ts`, `acpArchive.ts`, `projectRail.ts` | no existen para el Manager. En 8B el ⋯ de su mensaje no ofrece «Guardar» (no habría dónde verlo) |
| Direcciones `#/projects/<id>` | `router.ts` | la del espacio no abre un proyecto: lleva a `#/manager` |

No hay pantalla para compartirlo, convertirlo en proyecto ni ver su tablero: esas acciones no existen en
ninguna parte de la interfaz. Que el backend también las rechace es de #932.

### 11.2 Pantalla inicial configurable por usuario (P9)

La persona pidió «pantalla inicial configurable por usuario» y no dijo más; lo que sigue es **[R] propuesta**.

- **Dónde:** en el menú **Cuenta**, debajo de «Tamaño del texto» y con su misma forma (`TYP-8`: segmentado
  en escritorio, radios de 44 px en el teléfono): **«Pantalla inicial»**, con la nota «Se guarda en tu
  cuenta» (`shared:1216`, `shared:1217`). Ajustes del Manager repite el valor en una línea con «Cambiar en
  Cuenta ›», para quien lo busque ahí.
- **Un solo valor, dos opciones: «Resumen» · «Manager».** Se guarda **por usuario**: sigue a la cuenta en
  todos sus dispositivos.
  - **«Resumen»** (el nombre de lo de hoy) abre lo de hoy en cada formato: Resumen en escritorio, la lista en
    el teléfono.
  - **«Manager»** abre su última conversación en escritorio y su lista de conversaciones en el teléfono (‹
    vuelve a la lista).
- **Por defecto «Resumen».** Nadie cambia de pantalla inicial sin pedirlo, y en 8B el Manager puede estar
  sin cuenta o detenido; la fila «Manager» ya está primera en ambos formatos.
- **Si no hay Manager**, la opción no se muestra y vale «Resumen».
- **Descartado:** «último lugar visitado» (la dirección ya restaura la vista dentro de la pestaña, y una
  tercera opción no agrega un caso que la persona pidiera); guardarlo por dispositivo (contradice «por
  usuario»).

### 11.3 Fila, lista de conversaciones e hilo

Como §1 y §2, con lo de 8B (`shared:1186`, `shared:1194`):
- **Lista:** sin «Resúmenes». Cada conversación muestra su nombre, en negrita si hay algo sin ver, y la hora
  de su última actividad; **sin vista previa del texto** (ni la última línea del Manager ni «Encargado a…»,
  que es 8C).
- **Fila «Manager» del inicio del teléfono:** su estado con las palabras de §11.6 («disponible», «detenido»,
  «esperando login», «trabajando aquí»…) y la hora de su última actividad; tampoco muestra texto. En la
  sidebar de escritorio la fila sigue en una línea: nombre, señales de §1 y hora.
- **Por qué sin texto en 8B** (decisión de `@architect`, #10128): la lista que da el backend no trae texto
  (contrato §9.3 de la adenda de ajustes a la especificación), y agregarlo costaría un campo y una consulta
  en una lectura que corre en cada cambio. **Mejora posible después del piloto**, si la persona la echa de
  menos.
- Filas en el prototipo (`#d-8b-thread`, `#p-8b-list`, `#p-8b-start`): `shared:1331` (escritorio), `shared:1332`
  y `shared:1333` (teléfono).
- **Hilo:** tu mensaje y la respuesta con las marcas de §3; al pie, «Procedencia y fuentes ▾».
- **Compositor:** «Escribile al Manager…», adjuntos y plantillas globales; sin «Para:».

### 11.4 Ajustes del Manager

Guardado por campo (`CMP-16`), en ese orden (`shared:1188`, `shared:1197`):

1. **Proyectos que puede leer.** Una casilla por proyecto activo. Ayuda fija: «Lee sus tareas, temas,
   conocimiento e historial. No escribe en ellos».
   **Un proyecto archivado no tiene casilla** (`shared:1312`, `shared:1313`): una casilla destildada diría «sin
   autorizar», y uno archivado no se puede autorizar. Su fila va al final de la lista, sin control: el
   nombre y la palabra **«Archivado»** en `--c-muted` (7.1:1 sobre `--c-surface`, legible aunque atenuada),
   alineados con los nombres de arriba. Si estaba autorizado cuando se archivó, la fila suma **«· deja de
   leerse»**. Es texto: no es una parada de Tab ni se anuncia como control. Si se desarchiva, vuelve con su casilla en el estado que tenía (#930).
2. **Modelo y Esfuerzo:** las filas de los ajustes de un agente (`modelRow`, `effortRow`,
   `acpSettings.ts:472`), con sus estados de guardado. Ayuda: «Rige desde su próximo mensaje».
3. **Su sesión:** «Cuenta del modelo: conectada | sin conectar · Conectar cuenta» y «Sesión: en marcha |
   detenida · Ponelo en marcha», más «Abrir su sesión ›».
4. La línea de «Pantalla inicial» (§11.2).

**Quitar un proyecto autorizado.** Destildarlo guarda en el acto; **sin diálogo**: volver a autorizarlo es
un toque y nada se borra (`CMP-14`: no se confirma lo que se deshace en un toque). Debajo del proyecto
aparece el resultado, en `role="status"`, hasta salir de la página:

> Quitaste Proyecto B. El Manager ya no puede leerlo ni lo usa en sus respuestas. Lo que ya leyó puede
> seguir en su memoria hasta que la reinicies.
> **Deshacer** · **Ir a Memoria ›**

- **Qué deja de poder leer** (sus tareas, temas, conocimiento e historial) y **qué pasa con una respuesta
  que lo está leyendo en ese momento**: lo define la adenda de @architect (#930). En el prototipo es el
  recuadro punteado «adenda #930»; el texto final reemplaza la segunda oración si hace falta.
- Si #930 decide que quitar un proyecto **borra** algo (por ejemplo, lo que anotó sobre él), deja de ser
  reversible y pasa a ser una confirmación `CMP-14` con el verbo «Quitar» y esta misma consecuencia.
- Las conversaciones viejas que hablan de ese proyecto **quedan como están**: son historial tuyo.

### 11.5 Memoria

Tres bloques en 8B (`shared:1189`, `shared:1198`); Compromisos es 8D:

| Bloque | Qué es (P14, P16) | Cómo se corrige |
|---|---|---|
| **Preferencias y datos tuyos** | su memoria nativa, solo lectura (`agentMemoryView.ts:116`) | «Corregir…» abre una conversación con el pedido escrito, sin enviarlo (§6) |
| **Lo que anotó** | el conocimiento del espacio personal, con la línea de `CMP-24` («vigente · escrita por el Manager · verificada por vos») | como cualquier entrada de conocimiento: verificar, editar, archivar |
| **Reiniciar la memoria** | borra los dos bloques de arriba; las conversaciones quedan | `.btn.danger`, «Reiniciar memoria…» → confirmación **irreversible** (`CMP-14`, `DEC-2`): escribir «reiniciar». Qué borra exactamente: #930 |

Reiniciar es lo que vuelve verdadera la frase de §11.4: sin esta acción, «hasta que la reinicies» no
tendría salida. Si el backend no la ofrece en 8B, la frase cambia a «… puede seguir en su memoria; pedile
que lo olvide» y el bloque no se dibuja.

### 11.6 Estados de 8B

Como §8, con estas precisiones:

| Estado | Qué se ve |
|---|---|
| **Sin cuenta conectada** (`shared:1190`, `shared:1199`) | la palabra de hoy, **«esperando login»** (`acpModel.ts:178`, `STA-11`), en la cabeza y en la fila de estado de tu mensaje. Sobre el compositor, un aviso en línea: «El Manager no puede responder hasta que conectes su cuenta. Tu mensaje queda en cola y se responde solo al conectarla» con **«Conectar cuenta · Claude»** (el `loginBox` de `acpSettings.ts:336`, que abre la Terminal de su sesión). No se bloquea escribir. Ámbar porque te espera a vos (`COL-6`) |
| **Sin proyectos autorizados** (`shared:1191`) | el primer uso, con «Todavía no puede leer ningún proyecto · Elegí cuáles ›» y sugerencias que no piden encargar ni recordar |
| **Error al leer** (`shared:1192`) | `stateBox("error")`: «No se pudo leer la conversación», «Lo que escribiste no se perdió», «Reintentar». Si ya había algo, queda lo último bueno con «sin actualizar» (`STA-8`) |
| **Ocupado, detenido, envío fallido, interrumpido** | §8, sin cambios |
| **Un proyecto autorizado se archiva o se elimina** | el Manager deja de leerlo como si lo hubieras quitado. Archivado: queda en Ajustes como fila «Archivado · deja de leerse», sin casilla (§11.4). Eliminado: sale de la lista. El detalle, en #930 |

### 11.7 Lo que esta adenda le pasa a #932

- Dos etiquetas nuevas del CLI, `[contradicción]` e `[incierto]`, y la regla del PROTOCOL (§3).
- Direcciones `#/manager…` y la redirección de la del espacio (§11.1).
- «Pantalla inicial» es una **preferencia del usuario en el backend**: un campo del usuario que el frontend lee al arrancar (con `/auth/status` o la carga inicial) y escribe desde Cuenta; no `localStorage` (§11.2).
- Reiniciar la memoria: si existe en 8B y qué borra (§11.5, #930).
- El espacio fuera de cada lista de §11.1 también en el backend (lecturas de proyectos, métricas, búsqueda).

— `@designer` (Shared Terminal)
