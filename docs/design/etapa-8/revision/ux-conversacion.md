# Revisión del Manager — la conversación como centro (propuesta de experiencia)

Tarea #1801 (épica #1799), de `@designer`; revisa `@architect`. Solo diseño: nada de esto se
implementa sin la aprobación de la persona. Prototipo: [`prototipo-conversacion.html`](./prototipo-conversacion.html)
(abrilo desde el repo; escritorio a 1280×800 y teléfono a 390×844). El Manager de ejemplo se llama «Ada».

**Adenda:** [`ux-conversacion-adenda.md`](./ux-conversacion-adenda.md) ajusta este documento con las
precisiones de la persona (actividad agrupada, asuntos, privacidad, procedencia, identidad). Donde
difieren, vale la adenda.

**Marcas.** **[C]** leído en el código de `main` (`afe1aa6b`), con su ancla. **[V]** visto en la app
renderizada: Vite + el backend simulado del e2e (`enableManager()` + `enableEncargos()`), Chromium de
escritorio 1280×800 y el proyecto `mobile` 390×844. **[S]** leído en una especificación, no en el
código. **[P]** propuesta de este documento. Nada se probó en una sesión real ni en un iPhone.

## 0. En una pantalla

1. Hoy un pedido que pasa por un equipo ocupa **cuatro bloques** en la conversación y habla el
   idioma del mecanismo (`@arq`, tema, encargo). 8C.1 agregaría tres piezas más. **[V]**
2. Propuesta: la conversación muestra **solo a la persona y a Ada**. Cada asunto con un equipo es
   **una línea de actividad** viva debajo del mensaje de Ada; lo demás baja a un **panel de
   actividad** (escritorio) o una **hoja** (teléfono), y de ahí al **intercambio interno** entero.
3. Un asunto con un equipo es **uno solo** aunque tenga muchos intercambios: la línea dice
   «mismo asunto, 2.º intercambio», no abre otra tarjeta. Esto **necesita backend** (hoy cada mensaje
   de la persona abre otro tema en el proyecto, §1.5).
4. Pendientes dentro de la conversación, en dos formas que no se confunden: la **pregunta** del
   equipo (se contesta escribiendo) y la **decisión tuya** (marco, sello y botones propios; Ada
   no tiene cómo tocarlos).
5. Un trabajo formal aparece **cuando vos aprobás un alcance** y tiene su lugar: la vista del
   objetivo del proyecto con un resumen para vos arriba. No es una pantalla nueva.
6. Perfil: sumar **Opinión**, una **vista previa** y **las reglas fijas a la vista**. No sumar avatar
   subido, modelo ni edición del protocolo.

## 1. Diagnóstico de la experiencia actual

Capturas del estado actual: escritorio y teléfono, encargo respondido (ver §9).

1. **Un pedido, cuatro bloques.** La persona pide algo a un equipo y en el hilo quedan: la
   tarjeta del encargo con el texto exacto, el mensaje de Ada «Le pedí a…», la respuesta del
   equipo anidada en la tarjeta y otro mensaje de Ada que cuenta esa misma respuesta. En el
   teléfono, un solo pedido llena la pantalla. **[V]** La respuesta se cuenta dos veces: anidada
   («Listo: el exportador corre de nuevo») y en el mensaje de Ada («Plataforma web respondió: el
   exportador corre de nuevo»). **[V]**
2. **Habla el mecanismo.** «encargo a @arq», «@arq respondió», «Plataforma web › Destrabá el
   exportador antes del viernes», «Abrir en el proyecto ›», «Cómo llegó a esto · 1 encargo». La
   persona tiene que saber qué es un agente, un tema y un encargo para leer su propia conversación —
   justo lo que el pedido dice que no quiere (§1). **[V]**
3. **El sistema habla antes que Ada.** La tarjeta va entre el mensaje de la persona y la respuesta
   de Ada (`e2e/manager-encargos.spec.ts:44-46`, «rows.nth(1)» es la tarjeta). Se lee como un
   formulario que aparece antes de que el asistente conteste. **[C][V]**
4. **«Cómo llegó a esto» repite la tarjeta.** Lista el mismo proyecto › tema · `@arq` · estado que
   la tarjeta tiene arriba. **[V]**
5. **Cada continuación es otro asunto.** Cada mensaje de la persona es una raíz nueva, y el tema en
   el proyecto es uno por raíz y proyecto (`acp/conversations.ts:416` `originTopic`, llamado en
   `acp/managerSend.ts:221`). «Decile que prefiero la segunda» abre otro tema y otra tarjeta. Desde
   una respuesta del equipo Ada no puede escribir algo nuevo (`manager-not-person-turn`,
   `acp/managerSend.ts:188-199`), y el envío rechaza nombrar una conversación (`PLAIN_ONLY`,
   `acp/managerSend.ts:36`). Confirma la lectura de `@architect`. **[C]** Tres iteraciones sobre una
   propuesta = tres tarjetas en la conversación y tres temas en el proyecto. **[C, deducido]**
6. **Los pendientes viven en otro lado.** Una pregunta del equipo se guarda atada al mensaje del
   agente (`acp/agents.ts:3240`) y su aviso «@agente te pregunta» abre el tema del proyecto
   (`acp/push.ts:180`); el protocolo le prohíbe a Ada contestarla y la manda a mostrar el
   pendiente «en su proyecto» (`acp-runtime/manager.mjs:123`). La persona sale de la conversación
   para contestar. **[C]** No verifiqué cómo lo muestra Pendientes.
7. **Lo que agrega 8C.1 (especificado, no implementado: no hay rastro en `frontend/src`)** **[C][S]**:
   etiqueta de tipo en la tarjeta, tarjeta de borrador con «Enviar»/«Descartar», línea de espera
   «2 de 3 respondieron · hasta 18:30» y «Consolidar ahora» (spec-8c1 §0, §2.4). Todo eso va en el
   hilo. Es el momento de ubicarlo en otro nivel antes de construirlo.

**Qué de eso baja de nivel [P]:**

| Pieza de hoy o de 8C.1 | Dónde va |
| --- | --- |
| Tarjeta con el texto exacto | Nivel 4 (intercambio). En el hilo, una línea de actividad |
| Respuesta del equipo anidada | Nivel 4. En el hilo la cuenta Ada, una vez |
| «Cómo llegó a esto» con encargos | Se quita la lista de encargos: la línea de actividad ya lleva ahí. Quedan las fuentes de lectura |
| «Abrir en el proyecto», `@agente`, tema | Nivel 4, «Detalle técnico» |
| «Cancelar» | Nivel 2 (panel), en el asunto |
| Etiqueta Consulta/Propuesta/Ejecución | Nivel 2 y 4. En el hilo lo dice Ada en palabras («le pregunto», «le pido una propuesta») |
| Espera conjunta y «Consolidar ahora» | La línea de actividad dice «1 de 2 respondió · espero hasta las 12:30»; el botón, en el panel |
| Borrador de ejecución con Enviar/Descartar | **Se queda en el hilo**, pero como **decisión tuya** (§4): es un acto formal, no un detalle |

**Lo que se conserva de 8C**: que la persona pueda ver siempre el texto exacto que salió en su nombre
(a un toque, nunca resumido), el estado que avanza solo sin modelo y la nota en el tema del proyecto.
El criterio de 8C de tener el texto exacto **a la vista** fue mío (#1750); con la conversación como
centro lo corrijo a **a un toque**: la garantía es que exista y sea exacto, no que ocupe el hilo.

## 2. Cuatro niveles de detalle [P]

| Nivel | Qué se ve por defecto | Cómo se llega |
| --- | --- | --- |
| **1 · Conversación** | La persona y Ada. Debajo del mensaje de Ada que origina o retoma un asunto, **una línea de actividad**: proyecto en negrita, estado, `›`. Las preguntas y decisiones de los equipos (§4) | Es la vista |
| **2 · Actividad en curso** | Lo que te espera, y los asuntos abiertos de esta conversación con su estado, tipo e intercambios | La tira sobre el compositor («1 asunto en curso · 1 decisión tuya»), el botón ◔ del encabezado o tocar una línea de actividad |
| **3 · Trabajos vinculados** | Trabajos formales nacidos de esta conversación: avance, qué te espera, enlace a su lugar | La misma hoja/panel, sección «Trabajos vinculados» |
| **4 · Trazabilidad** | Cada mensaje Ada↔equipo con su texto exacto, numerado por intercambio y con lo que lo motivó («2 · preferiste la segunda»). «Detalle técnico» plegado: agente, tema, tipo, espera, ids. «Abrir en el proyecto ›» | «Ver el intercambio» en el panel, o tocar la línea de actividad cuando el asunto tiene uno solo |

- **La línea de actividad** es un solo renglón, no una tarjeta: 36 px de alto en escritorio y
  44 px de área táctil en el teléfono (DESIGN.md, tamaños táctiles), aunque se vea igual de fina: «**Plataforma
  web** respondió · 10:26 ›», «**Plataforma web** · mismo asunto, 2.º intercambio ›», «**2
  proyectos** · 1 de 2 respondió ›». Cambia sola con los eventos que ya llegan por `/ws/acp`.
  El punto de color (ámbar en curso, verde respondió) siempre va con la palabra.
- **La tira de actividad** (44 px, pegada al compositor) aparece solo si hay algo abierto o algo
  que te espera; sin actividad no existe. En el teléfono se oculta mientras el teclado está abierto,
  salvo que te espere una decisión.
- **Escritorio**: el panel (380 px) se abre a la derecha y **reemplaza a la lista de conversaciones**
  mientras está abierto, para que el hilo conserve su ancho a 1280 px (D2, D3). **Teléfono**: una
  hoja desde abajo (P3); el nivel 4 es una pantalla propia con «‹» (P4), nunca una hoja sobre otra.
- La lista de conversaciones dice en cada fila qué está abierto («1 decisión tuya · 1 asunto
  abierto»), y la fila de Ada en la barra lleva el contador de decisiones.

## 3. Un asunto de varios intercambios [P]

**En el hilo** (D1, P1): cada mensaje de la persona que sigue un asunto produce un mensaje de Ada y,
debajo, la misma línea de actividad con «mismo asunto, N.º intercambio». Nunca una tarjeta nueva.
Los cuatro casos del pedido se ven igual: preguntar, elegir («prefiero la segunda»), agregar un
requisito, volver a una idea anterior. Ada dice en palabras qué hizo («Se lo digo en el mismo
hilo»; «Le pido que vuelva a la primera versión»).

**En el nivel 4** (D3, P4): los intercambios numerados, cada uno con la frase de la persona que lo
motivó en una línea. «Volver a la idea anterior» se lee ahí sin versiones ni diffs: es otro
intercambio que nombra a cuál vuelve.

**Seguimiento, ampliación y pedido nuevo se distinguen en lo que dice Ada, no en la forma**:

- **Seguimiento** del mismo asunto: mismo asunto, otro intercambio.
- **Ampliación de alcance** de algo ya aprobado (P5): Ada lo dice antes de actuar («Eso cambia el
  alcance que aprobaste. Se lo pregunto como propuesta… ¿Va?») con respuestas rápidas. No toca el
  trabajo en curso.
- **Pedido nuevo** independiente: otro asunto, otra línea con otro título.
- **Reintento técnico** (`--again`): no se ve en el nivel 1; en el nivel 4 aparece como «reenviado».

**Retomar días después** (P5): la tira ya muestra lo abierto al entrar, antes de escribir
(«Exportador por API · 4 de 7»). «¿En qué quedó…?» se contesta con una lectura (`st encargos`, el
tablero), no de memoria; la respuesta lleva la línea de actividad del asunto. El separador de día
ubica lo que pasó antes.

**Qué necesita por debajo (para #1803, no es decisión mía):** una identidad de asunto que sobreviva
a la raíz, de modo que un mensaje nuevo de la persona pueda continuar el mismo tema en el proyecto y
el mismo hilo interno. Hoy el tema está atado a la raíz (§1.5). Sin eso, este diseño solo puede
*agrupar a la vista* temas distintos: posible, pero en el proyecto seguirían siendo temas sueltos.

## 4. Pendientes dentro de la conversación [P]

Dos formas que **no comparten aspecto**:

**Pregunta informativa** (D1, P1). La trae Ada, dentro de su mensaje, en un recuadro neutro:
«**Pregunta de Plataforma web** · ¿Ya tienen el lector de tarjetas…? · Contestala escribiendo; se
la paso tal cual». La persona contesta en el compositor; Ada confirma «Se lo pasé» y el texto
exacto queda en el nivel 4 («tu respuesta, tal cual»). Si Ada puede contestarla con algo que la
persona ya le dijo, lo propone y pregunta antes de mandarlo («¿Le digo que sí, que lo tienen?»):
contestar por su cuenta es una decisión de instrucciones y de autoridad que va a #1803.

**Decisión tuya** (D1, P2). No es un mensaje de Ada: es un bloque aparte, con borde ámbar de 2 px,
un sello circular con ✓ y el título **«Decisión tuya»** (forma + palabra, no solo color):

- Subtítulo: qué es y quién la pide — «Aprobar un alcance · la pide Plataforma web. Ada solo te la acerca».
- El texto del equipo **sin cambios**, marcado «Lo que escribió el equipo, sin cambios».
- Los controles, de 44 px, apilados en el teléfono: «Aprobar el alcance» / «Pedir cambios»
  (esta última abre el compositor con el contexto puesto). Para elegir una opción: opciones
  de radio + «Elegir». Para un borrador de ejecución de 8C.1: «Enviar al equipo» / «Descartar»,
  con el texto exacto a la vista (acá sí: lo estás autorizando).
- Pie: «Lo aprobás vos y queda a tu nombre».
- Todo lo que dice el bloque sale del código o de un dato, nunca de Ada (adenda §6).
- Ada puede escribir arriba su explicación y «Mi lectura»; nunca dentro del bloque.
- Resuelta, se reduce a una línea: «✓ Aprobaste el alcance · 10:40 · vos».
- Si la persona le escribe «aprobalo vos», Ada contesta que no puede y señala el bloque (P2).
- **El GO de un deploy no se acciona acá**: lleva código en el chat de `@ops` (instrucciones del
  proyecto). El bloque lo muestra y lleva a ese chat.

El bloque es la **misma** pregunta del proyecto (la que hoy se contesta en el tema), mostrada
también en la conversación: contestarla en un lado la cierra en los dos. No es una aprobación nueva
ni un atajo con otro camino de autorización. Cómo llega esa pregunta a la conversación es backend
(#1797, #1772).

## 5. El lugar propio de un trabajo formal [P]

- **Cuándo aparece**: cuando la persona aprueba un alcance (D2, P5). Ada lo dice («Listo, empezó
  el trabajo») con su línea de actividad, que lleva al trabajo. Una consulta o una propuesta no
  crean trabajo.
- **Qué es**: la vista del objetivo del proyecto (la de tarea que ya existe, `taskDetail.ts`)
  con un encabezado para la persona: **Te espera** primero (vacío: «Nada por ahora»), **Qué
  aprobaste** (texto, quién y cuándo, desde qué conversación), **Avance** (barra + tres hitos
  recientes en palabras + «Ver las 7 tareas en el tablero»), **Resultados** (PR, entregables). D5, P7.
- **Intervenir**: una decisión del trabajo aparece en «Te espera» **y** en la conversación de origen.
  «Escribirle al equipo» va al tema del proyecto; «Hablarlo con Ada» vuelve a la conversación con el
  contexto puesto sobre el compositor.
- **Volver**: «‹ Exportador de pagos» arriba a la izquierda, con el nombre de la conversación.

No propongo una entidad ni una pantalla nueva: el objetivo ya es el trabajo formal del proyecto.

## 6. Identidad desde la interfaz [P]

Hoy Perfil tiene nombre, color, estilo, detalle, iniciativa, instrucciones (1 500 bytes) y zona
horaria (`frontend/src/managerProfileSection.ts:307-469`). **[C]** Propuesta (D6, P8):

**Agregar**
- **Opinión**: «Si se la pido · Cuando suma · Siempre». Hoy el protocolo limita el criterio a un
  único ítem final «Mi lectura» (`manager.mjs:121`) **[C]**; el pedido quiere «criterio propio». La
  persona elige cuánto; la marca de opinión no se negocia.
- **«Así te contestaría»**: una respuesta de ejemplo que cambia con estilo, detalle y opinión, sin
  modelo (textos fijos por combinación). Hoy cada opción trae su ejemplo suelto.
- **«Lo que Ada nunca hace»**, solo lectura: aprobar o elegir por vos, darse permisos o pedir
  credenciales, encargar lo que no pediste, guardar de vos lo que leyó en un proyecto. Hace visible
  que las instrucciones no dan permisos.

**No agregar**
- Imagen de avatar: poco valor frente a inicial + color.
- Elegir modelo o temperatura: costo y comportamiento, no identidad.
- Editar el protocolo: es la seguridad; las instrucciones ya van después de él.
- Subir el tope de 1 500 bytes: esperar a que la persona lo toque en uso real.

«Personalidad» queda cubierta por estilo + opinión + instrucciones; no propongo un campo más.

## 7. Varios proyectos y cambio de contexto [P]

- **Consulta simultánea** (escenario 7 del pedido; D4, P6): una línea por pedido, no por
  proyecto: «**2 proyectos** · 1 de 2 respondió · espero hasta las 12:30». En el panel, un asunto
  por proyecto. Ada contesta una vez, por proyecto en negrita.
- **Ambigüedad**: Ada pregunta «¿A cuál de los dos?» con respuestas rápidas
  («Plataforma web · exportador», «App móvil · pagos», «A los dos»). Tocarlas solo escribe por
  vos: no es un control formal.
- **Cambio de contexto** (escenario 6): sobre el compositor, «Sobre: Plataforma web · exportador ×»
  dice a qué asunto va el próximo mensaje y se quita con ×. (La adenda §2 lo reemplaza por la
  pista «Va a ‹asunto›», que calcula Shared Terminal sin modelo.) Cambiar de proyecto es decirlo; volver es
  decirlo o tocar la línea de actividad del asunto anterior.
- Una conversación puede tener asuntos de varios proyectos; la lista de conversaciones dice cuántos
  están abiertos, no de qué proyecto.

## 8. Lo que esto pide a otros y no decido yo

- **#1803 (`@architect`)**: la identidad del asunto independiente de la raíz (§3); que una pregunta
  del equipo llegue a la conversación y la respuesta vuelva al mismo intercambio (§4; #1797, #1772);
  si Ada puede contestar una aclaración con algo confirmado; el protocolo de opinión (§6).
- **Para la consolidación (#1803), señalado en la revisión:** una pregunta hecha con tarjeta deja
  esperando al equipo hasta que se contesta esa tarjeta, sea informativa o no; el recuadro neutro de
  §4 solo vale si escribirle a Ada la cierra. Y «se la paso tal cual» depende de cómo se decida
  transmitir y marcar el texto de la persona: el texto final de la interfaz sale de ahí.
- **Persona**: si la tarjeta con el texto exacto pasa de «a la vista» a «a un toque» (§1); si
  el borrador de ejecución de 8C.1 se mantiene como decisión formal en el hilo (§4); si suma
  «Opinión» al Perfil (§6).
- **Accesibilidad a comprobar al implementar**: la línea de actividad es un botón con nombre
  completo («Actividad de Plataforma web: respondió a las 10:26»); la tira, un botón con su conteo;
  el bloque de decisión, una `region` con nombre; el panel y la hoja, diálogo con foco atrapado y
  «Atrás» que cierra.

## 9. Capturas y qué no se verificó

Compartidas en la conversación de la tarea (escritorio y teléfono del estado actual y del
prototipo). Lo actual salió del backend simulado del e2e, no de producción ni de datos reales.

**No verificado:** ninguna sesión real; ningún iPhone (solo Chromium de escritorio a 390×844); cómo
muestra Pendientes una pregunta de un tema abierto por un encargo; el comportamiento del teclado
virtual con la tira; que la línea de actividad se mantenga en un renglón con nombres de proyecto
largos en 320 px.
