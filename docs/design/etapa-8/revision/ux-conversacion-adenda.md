# Revisión del Manager — adenda: menos ruido, asuntos, privacidad, procedencia e identidad

Adenda de [`ux-conversacion.md`](./ux-conversacion.md) (tarea #1801) a partir de las precisiones
de la persona sobre la propuesta. Donde esta adenda y el documento base difieren, **vale la
adenda**. Solo diseño: sigue sin haber autorización de implementación. Pantallas nuevas en
[`prototipo-conversacion.html`](./prototipo-conversacion.html), sección «Adenda» (E1–E3 de
escritorio, T1–T7 de teléfono). Proyectos y Manager («Ada») ficticios.

**Marcas**, como en el documento base: **[P]** propuesta; **[C]** leído en el código de `main`;
**[S]** leído en una especificación. Las capturas son del prototipo estático en Chromium de
escritorio (1280×800 y 390×844), no de la app ni de un iPhone.

## 0. Qué cambia respecto del documento base

| Base | Adenda |
| --- | --- |
| Una línea de actividad por asunto, que queda en el hilo | **Un indicador por turno de Ada**, plegado, que **desaparece** cuando llega la respuesta; queda un **pie** discreto en esa respuesta (§1) |
| «Mismo asunto, 2.º intercambio» como línea | Sin línea: una **etiqueta de asunto** chica, solo cuando el mensaje cambia de asunto (§2) |
| Tira de actividad sobre el compositor | **Se quita.** El botón ◔ del encabezado lleva el contador; las decisiones siguen en el hilo (§1) |
| «Sobre: … ×» puesto por Ada en algunos casos | **Pista permanente y opcional**: «Va a Exportador ▾»; por defecto Ada deduce (§2) |
| Perfil con «Opinión» | **Identidad en palabras** + tres preferencias + criterio separado de permisos (§5) |
| Borrador de 8C.1 como decisión formal | Igual, con **«Qué autorizás»** explícito: es la forma definitiva (§6, §7) |

Lo que no cambia: los cuatro niveles (conversación · actividad · trabajos · trazabilidad), el
bloque «Decisión tuya», el lugar propio del trabajo formal y el texto exacto a un toque, que la
persona confirmó como dirección.

## 1. Actividad agrupada: el chat no es un registro de operaciones [P]

- **Mientras trabaja** (T1): debajo del mensaje de Ada que inició la consulta, **un solo
  indicador** para todo el turno, sin importar cuántos proyectos: «Consultando **5 proyectos** ·
  2 de 5». Plegado por defecto (44 px táctiles). Abierto muestra un renglón por proyecto con su
  estado, el plazo de la espera y «Consolidar ahora».
- **Cuando llega la respuesta** (E1, T2): el indicador **se va**. Lo que queda es la respuesta
  consolidada de Ada y, al pie, un botón discreto del tamaño de la hora: «Consultó a **5
  proyectos** · 12:04 ›». Tocarlo abre el panel en esa consulta (nivel 2) y de ahí el intercambio
  (nivel 4). Reemplaza a «Cómo llegó a esto», que pasa a ser este mismo pie: un solo lugar para
  la procedencia de una respuesta.
- **Seguimientos**: el pie dice qué hizo, no cómo: «Le pasé **tu decisión** · 12:11 ›», «Le
  pregunté al equipo ›». Una lectura sin equipo: «Del tablero de Plataforma web ›».
- **Sin la tira**: lo que está en curso ya se ve en el indicador del turno; lo que te espera, en el
  hilo (pregunta o decisión) y en el contador del botón ◔ y de la fila de Ada. Una decisión que
  quedó arriba, fuera de la pantalla, se alcanza desde ◔ («Te espera»).
- Consulta a **un** proyecto: mismo indicador («Consultando a Plataforma web»), mismo pie.

Resultado medido en el prototipo: la ronda a cinco proyectos ocupa en el hilo un mensaje de la
persona y una respuesta de Ada con un pie de una línea (E1). En el estado actual de la app un solo
encargo ocupa cuatro bloques (base §1.1).

## 2. Varios asuntos del mismo proyecto en una conversación [P]

Un **asunto** es un hilo persistente con un equipo (en el proyecto, un tema), con nombre propio:
«Login con passkeys», «Exportador», «Rediseño del panel», «Costos de hosting». Una conversación
con Ada puede tener varios del mismo proyecto; cada uno conserva su propio intercambio interno.

- **Etiqueta de asunto** (E1, T2): cuando un mensaje de Ada trata un asunto distinto del mensaje
  anterior, lleva arriba «**Login con passkeys** · Plataforma web», en letra chica. Si el
  siguiente sigue en el mismo asunto, no la repite. Así una aclaración que llega mientras se
  discute otro asunto se reconoce sin ruido (T2: la pregunta del Exportador después de passkeys).
  **Solo sale de un dato**: el turno de Ada envió a ese asunto, o el mensaje es la respuesta o la
  pregunta de ese asunto. Un mensaje en el que Ada solo conversó sobre un asunto no lleva
  etiqueta: mejor sin etiqueta que una que escriba el modelo.
- **A qué va el próximo mensaje, sin elegirlo a mano**: sobre el compositor, una pista quieta
  «Va a **Exportador** ▾». **La calcula Shared Terminal, sin modelo**: es el último asunto con
  actividad en la conversación (el último encargo enviado, respondido o con una pregunta abierta).
  Es una pista: a qué asunto va el mensaje lo sigue decidiendo Ada, con la regla de ambigüedad. Si
  la persona escribe otra cosa, Ada deduce el asunto del texto y, cuando envía, la etiqueta y el
  pie de su respuesta lo muestran: un error se ve enseguida y se corrige con palabras («no, era
  lo de passkeys»). Sin asunto abierto, no hay pista.
- **Elegir a mano es opcional** (T3): tocar la pista abre «¿A qué va tu mensaje?»: «Que lo deduzca
  Ada» (marcado), los asuntos por proyecto con su estado, «Un asunto nuevo» y «Solo con Ada».
- **Volver y retomar**: el panel ◔ (E1) lista los asuntos por proyecto con su última novedad
  («sin novedades hace 5 días»). «Ver ›» abre su intercambio; seguir escribiendo sobre él lo
  retoma. Días después, «¿en qué quedó lo del panel?» lo encuentra Ada por lectura, no de memoria.
- **Ambigüedad**: si el texto encaja en dos asuntos, Ada pregunta antes de transmitir, como en el
  documento base (§7).

**Cómo se distinguen, a la vista** (la regla de fondo la fija #1803):

| Caso | Qué ve la persona |
| --- | --- |
| Reintento técnico | Nada en el hilo; en el nivel 4, «reenviado» |
| Continuación intencional | Mismo asunto: sin etiqueta nueva; otro intercambio en el nivel 4 |
| Asunto independiente | Etiqueta con otro nombre; otra fila en el panel |
| Ampliación dentro del alcance aprobado (aclaración, corrección, requisito menor) | Se transmite como cualquier continuación; el pie dice «dentro de lo que aprobaste» |
| Ampliación material (objetivo, costo, riesgo, permisos, infraestructura) | «Decisión tuya» con «Qué autorizás» (§6) |

**Para #1803:** esto supone que la deduplicación de 8C (un encargo por raíz y proyecto,
`acp/managerSend.ts:221` y su 409) pasa a ser **por asunto**, que es la unidad que ya usa
Colaboración entre proyectos (por tema). Sin eso, dos asuntos del mismo proyecto nacidos del mismo
mensaje de la persona chocan, y un mismo asunto retomado otro día abre otro tema. **[C]**

## 3. Conversar sin delegar, e ideas privadas [P]

- **Sin delegar** (T4): una conversación que no sale a nadie no muestra **nada** extra: ni
  indicador, ni pie, ni pista. Es el caso por defecto, como en cualquier asistente.
- **Conversación privada**: cuando la persona lo pide, Ada (o ella misma, desde «⋯») marca la
  conversación. La marca se muestra **como garantía**, porque el envío rechaza todo lo que salga de
  un turno de esa conversación (reconciliación §5.5). Se ve en **dos lugares quietos**: el encabezado («Privada», borde punteado) y la pista del compositor
  («**Solo con Ada** · privada»). Su mensaje de confirmación lleva un pie: «Privada · nada salió
  de esta conversación». Nada por mensaje.
- El pie «nada salió» sale de un dato, no de lo que Ada diga: la lectura de encargos de la
  conversación (8C §4.7) vacía desde que se marcó. **[S]**
- **Ponerla** puede hacerlo Ada al interpretar a la persona (es el sentido seguro). **Quitarla** es
  solo un control de la persona: «⋯» del encabezado → «Dejar de ser privada», o el mismo botón que
  Ada le acerca en el hilo cuando ella lo dice. Ada nunca la levanta por interpretar un mensaje, ni
  por algo que lea en un proyecto.
- **«Solo con Ada» elegido en el compositor** (T3) también es garantía, pero de un mensaje: el
  envío rechaza todo lo de ese mensaje. Se muestra igual que la marca («no sale a ningún equipo»).
- **Una idea privada dentro de una conversación sin marcar** («lo del rebranding, todavía no») es
  comportamiento de Ada, no algo que el backend asegure. La interfaz no la presenta como garantía:
  sin marca, sin candado y sin «nada salió». Ada lo confirma en palabras («no lo voy a mencionar a
  los equipos») y, si la persona quiere una frontera real, le ofrece marcar la conversación o usar
  «Solo con Ada».
- Que Ada no transmita lo privado es instrucción (#1803); la interfaz lo hace verificable.

## 4. Transmisión con procedencia [P]

En el intercambio (nivel 4; E2, T5) cada mensaje de Ada al equipo lleva **una** etiqueta:

- **Redactado por Ada** (borde lleno, neutro): texto suyo, con solo lo relevante para el pedido.
- **Tu decisión, transmitida** (borde punteado): «Decisión de la persona: passkeys sale antes que
  el exportador», con una línea debajo: «Transmite una prioridad. No aprueba un alcance ni da un
  GO».
- **Tu texto literal** (borde de acento, entre comillas): solo cuando la persona pide pasar sus
  palabras.

En el hilo, el pie lo resume («Le pasé **tu decisión** ›»). **Una decisión transmitida no tiene
sello, marco ámbar ni botones**: es texto que informa. El bloque «Decisión tuya» sigue siendo lo
único que tiene esa forma, y lo único que acciona una aprobación. Los mensajes de la persona nunca
se copian enteros por defecto.

Cómo lo ve el equipo (la misma marca en su encabezado) y qué impone el backend: #1803.

## 5. Identidad, personalidad y criterio [P]

Reemplaza a §6 del documento base (E3, T7):

- **Nombre** (como hoy) y color.
- **Quién es**: texto libre, en palabras de la persona: identidad y personalidad («Una colega
  curiosa y franca. Piensa en voz alta, con humor seco, y no se queda callada si algo no cierra»).
  Reemplaza a las tarjetas de «Estilo».
- **Tres preferencias sencillas**, donde un control aporta más que un texto:
  - **Te cuestiona**: Poco · Con motivo · Mucho.
  - **Iniciativa**: Espera · Propone · Se adelanta («se adelanta con ideas y alternativas; nunca
    actúa sin que se lo pidas»).
  - **Detalle**: Breve · Medio · Completo (como hoy).
- **Instrucciones**: texto natural (como hoy).
- **Así te contestaría**: ejemplo que cambia con las preferencias.
- **Criterio y permisos, lado a lado**: «Su criterio · acá: opina, cuestiona, propone» y «Sus
  permisos · en Acceso: qué proyectos lee y a cuáles encarga; nunca aprueba, autoriza ni da un
  GO». Deja a la vista que su independencia intelectual no le da permisos.

Se quita «Opinión» (lo cubren «Te cuestiona» y «Quién es»). Hoy el protocolo limita la opinión a
un único ítem final «Mi lectura» y prohíbe «conviene» o «deberías» fuera de él
(`acp-runtime/manager.mjs:121`) **[C]**: con «Mucho» eso tiene que cambiar en las instrucciones
(#1803). En el prototipo, el cuestionamiento va en el cuerpo del mensaje con el mismo trazo lateral
que hoy tiene la opinión, no relegado al final.

## 6. Lo que requiere confirmación muestra qué se autoriza [P]

El bloque «Decisión tuya» es un control donde la persona ejerce autoridad: **todo lo que dice sale
del código o de un dato, nunca de Ada**. Suma una lista antes del texto (T6):

- **Qué autorizás**: texto fijo por tipo de acto. Para una ejecución: «Que Plataforma web haga lo
  que dice este texto» (el nombre del proyecto es un dato).
- **No incluye**: texto fijo: «Deploy, gastos nuevos ni credenciales».
- **Texto exacto que saldrá**, a la vista (es lo que se autoriza, y ya es un dato).
- «Autorizar y enviar» / «Descartar»; pie: «Lo autorizás vos y queda a tu nombre. Vence en 24 h».

**«Cambia el alcance»** («suma X a lo que aprobaste el ‹fecha›») aparece solo cuando el bloque es
una **pregunta de alcance del equipo**: ahí es texto del equipo y se muestra como tal, con su
procedencia («Lo que escribió el equipo, sin cambios»). En el borrador de una ejecución no hay dato
que lo diga, así que no se muestra: la persona no autoriza apoyada en una frase del modelo. Lo que
Ada opine sobre el alcance va en su mensaje, arriba del bloque, nunca adentro.

La misma forma sirve para aprobar un alcance y para elegir una opción. La trazabilidad completa
queda en el nivel 4 aunque no esté en el hilo.

## 7. 8C.1 sin interfaz transitoria [P]

Lo que 8C.1 especifica (spec-8c1 §0, §2.4) **[S]** entra directamente en su forma definitiva:

| 8C.1 | Forma definitiva |
| --- | --- |
| Tipo de encargo (consulta, propuesta, ejecución) | En el hilo, en palabras de Ada («le pregunto», «le pido una propuesta», «que lo implementen»). Como dato, en el panel y en el «Detalle técnico» del nivel 4. Sin etiqueta en el hilo |
| Borrador de ejecución con Enviar/Descartar | «Decisión tuya · Autorizar una ejecución» con «Qué autorizás» (§6) |
| Espera conjunta, «2 de 3», plazo, «Consolidar ahora» | El indicador agrupado del turno (§1), abierto |
| Modos por proyecto (solo lectura · consulta y propuesta · también ejecución) | Selector de tres valores en Acceso, por proyecto, como especifica 8C.1 |

Ninguna de estas piezas depende de la línea por asunto ni de la tira del documento base: se pueden
construir sobre 8C tal como está y no cambian cuando llegue la continuidad por asunto.

## 8. Escenarios de QA que esta adenda agrega a la vista

Para el plan de #1803, qué tiene que verse en cada escenario nuevo de la persona:

1. **Brainstorming largo sin delegaciones**: ningún indicador, pie ni pista en todo el hilo.
2. **Idea privada**: con la conversación marcada, «Privada» en el encabezado y la pista y ningún
   encargo desde la marca; una idea suelta sin marca no muestra garantía alguna.
3. **Varios asuntos del mismo proyecto**: etiqueta solo al cambiar; cada asunto con su intercambio.
4. **Respuesta ambigua**: Ada pregunta antes de transmitir; nada sale hasta la respuesta.
5. **Decisión transmitida**: etiqueta «Tu decisión, transmitida» en el nivel 4; ningún bloque
   «Decisión tuya» ni cambio de estado en el proyecto.
6. **Multiproyecto sin ruido**: un indicador por turno; una respuesta con un pie.
7. **Aclaración durante otro asunto**: etiqueta del otro asunto; la pista pasa a ese asunto.
8. **De idea a trabajo formal**: conversación sin nada → consulta (pie) → propuesta → «Decisión
   tuya» con «Qué autorizás» → «Empezó el trabajo» con su lugar propio.

## 9. Qué no se verificó

Todo sale del prototipo estático: ninguna sesión real, ningún iPhone, ningún teclado virtual.
No medí cómo se ve la etiqueta de asunto con nombres largos a 320 px ni el panel con más de diez
asuntos. La deducción del asunto depende de instrucciones y de backend que no existen todavía.
