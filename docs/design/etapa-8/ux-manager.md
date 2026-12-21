# Etapa 8 · 8A·3 — Experiencia del Manager

Propuesta de `@designer` para la tarea #865 (épica #863). Solo diseño: no se tocó el frontend del producto.
Base: `main` en `6413fda8`. Datos ficticios («Proyecto A», «@arquitecto-a»).

**Marcas.** **[M]** medido o visto renderizado (con su evidencia). **[C]** verificado en código
(`archivo:línea`; las rutas son relativas a `frontend/src/` salvo que se indique otra cosa). **[H]** hipótesis.
**[R]** recomendación. Los IDs de regla (`NAV-8`, `STA-11`…) son los de `DESIGN.md`.

**Fuentes que no repito.** Qué puede hacer el Manager con el runtime, la lectura entre proyectos y el chat
sin proyecto: 8A·1 (`inv-backend-runtime.md`). Marcador «desde la última consulta», etiquetas de
procedencia y espera `at`: 8A·2 (`inv-sincronizacion-proactividad.md`, PR #1261). Identidad, autoridad
delegada, memoria y 8.5: 8A·4 (`inv-identidad-aislamiento.md`, PR #1259). Este documento no elige entre
«proyecto personal oculto» (8A·1 §5a) y «agente sin proyecto con temas propios» (8A·4 §3.2): la interfaz
que propongo es la misma con cualquiera de las dos.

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

No es Safari ni un teléfono real: el teclado abierto (`MOB-2`) queda **no inspeccionado**.

---

## 0. Resumen

1. **El Manager es la primera fila de la navegación**, encima de Resumen y de Proyectos, en escritorio y
   en el teléfono. En escritorio, `#/` abre el Manager en lugar de Resumen. Resumen y Pendientes se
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
| `#/` en escritorio | Resumen | **El Manager, en su última conversación** (fila «Manager» marcada). Resumen pasa a `#/overview` con su fila |
| Inicio del teléfono | lista; Resumen primera fila | lista; **Manager primera fila**, con la última línea que escribió y su hora |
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
  funcionan aunque el Manager no esté») y no gasta turnos. Quitarla es decisión de la persona (D2).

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

**«Cómo llegó a esto ▾»** (prototipo `shared:1149`, `shared:1155`) **[R]**:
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

**Procedencia de cada afirmación [R].** El Manager escribe las afirmaciones como lista, cada línea con
la etiqueta de 8A·2 §2.2 al principio. La interfaz la reconoce **solo como prefijo literal** (como «Para
@owner:», no interpretando el texto) y la dibuja como una palabra en una etiqueta neutra:

| Etiqueta del CLI (8A·2) | Se lee | Forma |
|---|---|---|
| `[hecho]` | comprobado | borde `--c-border`, texto `--c-muted` |
| `[persona]` | lo dijiste vos | igual |
| `[declarado @x]` | según @x | igual |
| `[viejo, desde F]` | dato del 12-12 | igual |
| `[inferencia]` | inferencia | **borde punteado**, y la línea en cursiva `--c-text-2` |

- **Sin color** (`COL-6`): verde es «vivo» y ámbar es «te espera»; ninguno significa «verificado». La
  diferencia la dice la palabra (`COL-3`) y, para la inferencia, también la forma.
- **Límite honesto [H]:** la etiqueta la escribe el modelo. Lo que la hace comprobable es el enlace a la
  fila que cita. Propuesta: un «comprobado» sin ninguna referencia en su línea se dibuja «sin fuente». Así
  el error queda a la vista sin que la interfaz interprete el texto.
- Fuera de una lista, el texto corrido del Manager no lleva etiqueta: es conversación.

## 4. Del chat al proyecto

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

## 5. Proactividad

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
| **Sin cuenta conectada** (esperando login) | distinto de «detenido»: la sesión corre pero el modelo no tiene cuenta. En la cabeza «sin cuenta» y, sobre el compositor, en línea: «El Manager no puede responder hasta que conectes su cuenta · Conectar cuenta». Tu mensaje queda en cola; no se bloquea escribir |
| **Sin Manager creado** | la fila «Manager» no aparece. Crearlo es una acción de administración (8A·4 §5), no de esta pantalla |
| **Error al leer** | `stateBox("error")` con «Reintentar». Una relectura fallida conserva lo último bueno con «sin actualizar» (`STA-8`) |
| **Envío fallido** | el borrador se queda: «No se envió al Manager.» (`STA-10`) |
| **Ejecución interrumpida** | la palabra y «Revisar interrupción» del tema, tal cual |

## 9. Decisiones de la persona

Una por vez, con mi recomendación:

- **D1. Qué abre `#/` en escritorio.** Recomiendo **el Manager**: es la entrada que pediste. Alternativa:
  dejar Resumen y el Manager como fila.
- **D2. Resumen se queda.** Recomiendo **sí**: no gasta turnos y funciona sin el Manager. Alternativa:
  quitarlo y que el Manager responda «cómo está todo».
- **D3. Dónde van los mensajes que inicia el Manager.** Recomiendo **«Resúmenes» fija, y el recordatorio
  donde se pidió**. Alternativa: todo en la última conversación usada.
- **D4. Push del Manager.** Recomiendo **solo recordatorios** por defecto. Alternativa: todos los
  mensajes que inicia, o ninguno.
- **D5. Etiquetas de procedencia siempre a la vista.** Recomiendo **sí**: te dicen en qué confiar sin
  abrir nada. Alternativa: solo dentro de «Cómo llegó a esto».
- **D6. Corregir la memoria.** Recomiendo **por la conversación** («Corregir…» rellena el compositor).
  Alternativa: un editor de la memoria en la interfaz.
- **D7. Nombre.** «Manager», como en el pedido. `TYP-7` pide castellano; si preferís otro («Asistente»),
  es el mismo diseño.

## 10. Qué hace falta para construirlo

| Pieza | Depende de | Tamaño |
|---|---|---|
| Fila «Manager», página con lista + hilo, Ajustes y Memoria | conversaciones del Manager (8A·1 §5) | UI M |
| Compositor sin «Para:», búsqueda con el lugar «Manager» | lo anterior | UI S |
| Etiquetas de procedencia | prefijos del CLI (8A·2 §2.2) y la regla en el PROTOCOL del Manager | UI S |
| «Cómo llegó a esto» | lectura de la cadena por `root_id` (8A·1 §6) | backend S + UI S |
| Tarjeta de encargo y cita de origen en el proyecto | pedido en un tema del proyecto (8A·1 §3.3) y raíz legible (8A·4 §3.4) | backend M + UI S |
| Tarjeta de pregunta dentro de la respuesta | la ruta de Pendientes de hoy | UI S |
| «Resúmenes», recordatorios, horario de silencio | espera `at` (8A·2 §4.3) | backend M + UI S |
| Push «Mensajes del Manager» | un tipo más en `pushKinds.ts` | backend S + UI S |

Las especificaciones y las validaciones (`A11Y`, 360 px, teclado abierto en un teléfono real) van con cada
PR de la implementación, no acá.

— `@designer` (Shared Terminal)
