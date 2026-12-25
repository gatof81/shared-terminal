# 8D·U — Adenda: la interfaz con el alcance aprobado

Tarea #1414 (historia #1406). Ajusta [`ux-8d.md`](./ux-8d.md) (#1403) a [`spec-8d.md`](./spec-8d.md) §6 y §9
y a las decisiones de la persona. **Donde esta adenda y `ux-8d.md` difieren, manda esta.** Lo que no se
nombra acá queda como estaba: el orden del informe (§3.3), la línea de silencio (§3.4), el recordatorio
sin turno con «Listo» y «Posponer» (§4.2), el horario de silencio (§5.3), el tope por día calendario
(§5.4) y lo retenido en «Resúmenes» (§5.5).

**Capturas y prototipo:** `shared:1861` (zip: `d-*.png` 1280×800, `p-*.png` 390×844 y
`prototipo-adenda.html`). Sin desborde horizontal a 1280, 390 y 360 px en las 11 pantallas (Chromium,
Playwright). Ada es el nombre de ejemplo.

---

## 1. Un solo resumen, que crea la persona en «Avisos»

**Se va de `ux-8d.md`:** pedirlo conversando (§2.3), la línea «Programado» de un resumen, «Resumen diario»
y «Resumen semanal», «+ Resumen», el tope de 3 (§2.2, §9) y la pregunta de Ada por el horario de silencio.

**«Avisos» › Programado** (`d-avisos2`, `p-avisos2`), ordenado por la próxima vez:

| Fila | Columna izquierda | Texto | Acciones |
|---|---|---|---|
| Resumen | «08:00» / «lun a vie» | «Resumen · "‹qué cubrir›"» / «Último: hoy 08:00 · con novedades · Ir ›» | Editar · Quitar |
| Recordatorio | «vie 27-12, 09:00» / «una vez» | «Recordatorio · "‹texto›"» / «Lo pediste el 23-12 en "‹conversación›" ›» | Posponer · Cancelar |

- **Días**, siempre así: «todos los días» · «lun a vie» · «sáb y dom» · «los viernes» (uno) · «lun, mié y
  vie» (varios sueltos).
- **«Último:»** según el último resumen: «con novedades · Ir ›», «sin novedades», «no corrió: ‹motivo› ·
  Ir ›» (§6). Sin ninguno todavía: «Todavía no corrió».
- **Sin resumen:** «Nada programado.» (o solo los recordatorios) y el botón **«Configurar el resumen»**.
  Con resumen, el botón no está: se edita la fila.
- Ayuda fija al pie de la lista: «Los recordatorios se piden conversando: «recordame…».»
- **Quitar** y **Cancelar** sin confirmación: la fila pasa a «Quitaste el resumen · Deshacer» / «Cancelaste
  el recordatorio "‹texto›" · Deshacer» hasta salir de la página (`CMP-14`). «Anteriores · N ▸» plegado,
  como en `ux-8d.md` §4.4.

**Formulario** (`d-form2`, `p-form2`). En escritorio, en el lugar de la fila; en el teléfono ocupa la página
(cabecera «Resumen» · «Avisos de Ada», «Cancelar» y «Guardar» abajo, fijos sobre el teclado, 44 px).

| Campo | Control | Textos |
|---|---|---|
| Título | — | «Resumen» |
| Hora | `input type="time"`, 16 px en el teléfono (`MOB-5`) | Rótulo «Hora · hora de ‹zona del perfil›». No puede caer en el horario de silencio (el backend responde `digest-in-quiet-hours`, spec-8d §12.4): debajo, con `role="alert"`, «Las 07:30 caen en tu horario de silencio (22:00–08:00): elegí otra hora o cambiá el horario.» y «Guardar» deshabilitado con esa razón (`STA-4`) |
| Días | segmentado `CMP-9` «Todos · Lunes a viernes · Elegir»; «Elegir» muestra L M X J V S D con `aria-pressed` | Con «Elegir» y ningún día: «Guardar» deshabilitado con su razón (`STA-4`): «Elegí al menos un día.» En el teléfono los siete comparten la fila (cada uno ≥ 40 px de ancho, 44 de alto) |
| Qué cubrir | `textarea` (`CMP-3`) | Ayuda: «En tus palabras, hasta 500 caracteres. «Te esperan» va siempre primero.» Pasado el límite (500 bytes, regla del backend): «Es demasiado largo: acortalo un poco.» con `role="alert"` |
| Resumen de lo elegido | texto | «Lunes, miércoles y viernes a las 08:00. Si no hay novedades deja una línea, no te avisa y no cuenta para el tope.» Con la casilla apagada se agrega: «Corre solo con «Puede escribirte por su cuenta» encendido.» |

Guardado y error como Ajustes de 8B.1-a: «Guardado» en `--c-ok`; `saveErrorText("el resumen", err)` con
`role="alert"`.

**Al revés:** si se cambia el horario de silencio y pasa a cubrir la hora del resumen, el mismo rechazo
aparece bajo los campos del horario: «Tu resumen corre a las 07:30: el horario de silencio no puede
incluirlo. Cambiá primero la hora del resumen.»

**Campos del perfil** (spec-8d §3 y §12): casilla → `proactive`, `proactiveAt`; resumen → `digestOn`
(Quitar lo apaga; Deshacer lo vuelve a encender), `digestTime`, `digestDays` (ISO 1–7: lunes = 1;
«Todos» = 1–7, «Lunes a viernes» = 1–5), `digestCover`; horario de silencio → `quietFrom`, `quietTo`.

**Si la persona lo pide conversando** (`d-pedir2`): Ada no programa nada y no aparece ninguna línea. Su
respuesta, por protocolo, termina con el enlace a la página: «El resumen lo elegís vos: hora, días y qué
cubrir. Yo no lo puedo programar. Lo configurás en [Avisos ›](#/manager/notices)». Es Markdown de la
respuesta: `chatMarkdown` ya dibuja los enlaces `#/…` de la app (ruta `#/manager/notices`, spec-8d §12.8, junto a
`memory` y `settings`). Si la persona pregunta «¿qué resumen tengo?», Ada contesta leyendo su perfil.

**En los mensajes:** la palabra de tipo es **«Resumen»** (no «Resumen diario»); el pie, «Te escribo por tu
resumen de las 08:00 · Cambiar ›», donde «Cambiar ›» abre «Avisos». El push lleva el título «Ada ·
Resumen» (§3). La línea de silencio: «08:00 · Resumen · sin novedades desde ayer 08:00.» (con días
salteados, «desde el viernes 08:00»).

## 2. El interruptor nace apagado: «Avisos» la primera vez

![Adenda 8D · d-inicial](shared:1863)

**Estado inicial** (`d-inicial`, `p-inicial`): la casilla nunca se encendió.

1. Casilla sin marcar, **«Puede escribirte por su cuenta»**. Ayuda: «Apagado: Ada solo te contesta cuando
   le escribís.»
2. Un bloque neutro (superficie, sin color de estado: no espera nada de la persona), `role="note"`:
   > **Si lo encendés, Ada también puede escribirte primero:**
   > - un **resumen**, a la hora y los días que elijas, con lo que te espera y lo que cambió en tus proyectos;
   > - los **recordatorios** que le pidas conversando: «recordame el viernes decidir lo del proveedor».
   >
   > Como mucho 6 veces por día, nunca en tu horario de silencio y sin escribirles a tus agentes. Si no
   > hubo novedades, el resumen deja una línea y no te avisa. Se apaga desde acá, en un toque.
3. **Programado** («Nada programado.» + «Configurar el resumen»), **Horario de silencio** y **Avisos en este
   dispositivo**, editables: se puede dejar todo listo antes de encender. **«Hoy» no se muestra** mientras
   está apagada (no corre nada que contar).

**Al encender:** se guarda en el acto, sin confirmación; el bloque explicativo desaparece para siempre y la
ayuda pasa a «Resumen y recordatorios. Apagado, no corre nada de lo programado; tus mensajes le llegan
igual.». Aparece «Hoy».

**Al apagar después:** el estado «En pausa desde ‹día dd-mm, hh:mm›» de `ux-8d.md` §5.2 (borde ámbar, lista
«Programado · en pausa»), no el bloque inicial. Texto del bloque, sin seguimientos: «**En pausa** desde el
jueves 26-12, 21:05. Los recordatorios que venzan te llegan al volver a encenderlo, cada uno en la conversación donde lo pediste. Los resúmenes
que no corran no se recuperan: el siguiente cubre todo el período.»

**Un recordatorio pedido con la casilla apagada:** el backend responde 409 `proactive-off` y no crea
ninguna fila (spec-8d §12.7): no hay línea «Programado» ni fila en «Avisos». Ada responde: «Para recordártelo tengo que poder escribirte por
mi cuenta, y eso está apagado. Encendé «Puede escribirte por su cuenta» en [Avisos ›](#/manager/notices) y
pedímelo de nuevo.» El estado «en pausa» existe solo para lo que ya estaba programado al apagarla: esas
filas quedan en gris bajo «Programado · en pausa» y llegan al volver a encender, cada una en su conversación. *(La captura
`p-pedir2` de `shared:1861` todavía muestra una línea «En pausa: llega si encendés…»: quedó descartada.)*

**Un recordatorio dentro del horario de silencio:** se entrega al terminar la franja, y Ada lo dice al
declararlo: «Las 23:00 caen en tu horario de silencio: te lo recuerdo a las 08:00.» La línea «Programado»
muestra la hora de entrega real (08:00), no la pedida. Una hora que no existe por el cambio de horario se
corre por el largo del salto; la línea muestra la hora resultante.

**Fecha del último cambio de la casilla:** `proactiveAt` en `GET /api/acp/manager/profile`
(`manager_profile.proactive_at`). `proactiveAt: null` = nunca se encendió → estado inicial (`d-inicial`);
con fecha y la casilla apagada → «En pausa desde ‹día dd-mm, hh:mm›» con esa fecha. Solo se mueve cuando
la casilla cambia de verdad (guardar el perfil sin tocarla no la mueve).

## 3. El aviso push: cuentas, o el texto de la persona

![Adenda 8D · p-push2](shared:1864)

| Caso | Título | Cuerpo |
|---|---|---|
| Resumen | «Ada · Resumen» | «3 novedades en 2 proyectos · 1 te espera». Singular: «1 novedad en 1 proyecto». Sin nada esperando, sin el segundo tramo. «te esperan» con 2 o más |
| Recordatorio | «Ada · Recordatorio» | El texto de la persona, tal cual se guardó (`label`): «Decidir lo del proveedor» |
| Recordatorio atrasado (rollback, caída) | «Ada · Recordatorio atrasado» | «‹texto› · era para el mié 25-12, 09:00» |
| Varios vencidos en la pausa, al encender | «Ada · 3 recordatorios» | «‹texto del primero› · y 2 más». Lo único agrupado es el push: cada recordatorio llega en su conversación (spec-8d §12.9). Al tocarlo abre «Avisos», que los lista todos |

- **No hay push** para la línea de silencio, ni para «No corrió» (§6), ni para lo retenido por el tope.
- El **informe no cambia**: sigue empezando por su línea en negrita (`ux-8d.md` §3.3); solo deja de ser el
  cuerpo del push.
- **El recordatorio en el tema** (nota para el PR 5, #1411): el bloque de `ux-8d.md` §4.2 (palabra de
  tipo «Recordatorio», la cita, «Listo», «Posponer ▾» y el pie «Te escribo porque me lo pediste el
  ‹día dd-mm› · Ir a ese mensaje ↑») se arma desde `wait_json` del mensaje entregado (`kind: "at"`): la
  cita es `text`, la hora es `dueAt` y, si `late`, el pie empieza por «Llegó tarde: era para el ‹día
  dd-mm, hh:mm›.»; «Ir a ese mensaje ↑» sale de `askedIn`. **La nota de system «Recordatorio» no se
  muestra para `kind: "at"`**: duplicaría el bloque. «Listo» y «Posponer» llaman a
  `POST /api/acp/manager/reminders/:id/done` y `/snooze {at}`; «Cancelar» de «Avisos», a `/cancel`.
- **Diálogo «Notificaciones…»:** dos filas nuevas, «Ada te recuerda algo que le pediste» (encendida) y
  «Llega un resumen de Ada» (apagada). «Avisos › Avisos en este dispositivo»: «Recordatorios: sí ·
  Resúmenes: no», «Cambiar en Notificaciones ›» y la ayuda «El aviso del resumen dice solo cuántas
  novedades hay; el del recordatorio, tu texto.» Sin permiso del navegador: «Este dispositivo no recibe
  avisos · Activar en Notificaciones ›».

## 4. Seguimientos por condición: no se dibujan

Se quitan de todo texto y pantalla: la fila «Seguimiento» de «Avisos», la palabra de tipo «Seguimiento»,
«cuenta 1 activación al cumplirse», el vencimiento a 30 días (`ux-8d.md` §4.3) y la mención en las ayudas.
Textos que cambian:

- Ayuda de la casilla: «Resumen y recordatorios. …» (no «…recordatorios y seguimientos»).
- Ayuda de «Hoy»: «Cuenta 1 cada resumen con novedades. No cuentan los recordatorios, un resumen sin
  novedades, «Correrlo ahora» ni lo que le preguntás vos.»
- Ayuda de Programado: «Los recordatorios se piden conversando: «recordame…».»

Si la persona pide «avisame cuando termine #42», Ada no promete nada ni aparece línea; ofrece un
recordatorio con hora: «Avisarte cuando algo termine todavía no puedo; sí recordártelo a una hora. ¿Te lo
recuerdo mañana a las 09:00?» (`d-pedir2`).

## 5. «Sin movimiento», todos los días

Reemplaza `ux-8d.md` §6.3 («solo en días hábiles»): el umbral (24 h) corre también el fin de semana. Lo
que evita el ruido es que **cuenta como novedad una vez por cruce** (spec §4):

- Sábado: «Una novedad: App de reservas no se movió desde ayer.» y en «Sin movimiento»: «**App de
  reservas:** ningún cambio desde el viernes 16:10, con 2 tareas abiertas.»
- Domingo, si no hay otra cosa: la línea de silencio, sin negrita ni push.
- El día que vuelve a aparecer junto a otras novedades, va en «Siguen igual» en una línea: «App de reservas
  sin movimiento (3.er día).»

## 6. Cuando el resumen no corrió

![Adenda 8D · d-nocorrio](shared:1865)

Bloque en «Resúmenes» (`.held` de `ux-8d.md` §5.5: borde ámbar, `role="status"`, pone la conversación en
negrita, **sin push**), con un solo botón:

> **No corrió** — El resumen de las 08:00 no corrió: ‹motivo›. · **Correrlo ahora**

| Motivo | Código (spec-8d §12.7) | Texto |
|---|---|---|
| Sesión detenida | `session-stopped` | «la sesión de Ada estaba detenida» |
| Sin cuenta | `login-needed` | «Ada no tenía la cuenta conectada» |
| El anterior no terminó | `previous-running` | «el resumen anterior todavía estaba en curso» |
| Tope de activaciones | `activation-cap` | «hoy Ada ya usó 6 de 6 activaciones propias» |
| Tope de consumo | `token-cap` | «hoy Ada llegó a su tope de consumo por su cuenta» |

- Debajo, apagado: «"Correrlo ahora" es un pedido tuyo: no cuenta para el tope. Si no hacés nada, el
  próximo resumen cubre desde la última lectura.» **«Saltearlo» se va**: no hace falta, el bloque se
  apaga solo.
- **Sesión detenida o sin cuenta:** el bloque no repite cómo arreglarlo. Sobre el campo ya está la nota de
  hoy (`managerTopic.composerNote`): «La sesión de Ada está detenida: tu mensaje queda en cola · Ponelo en
  marcha» o «Conectar cuenta · …». «Correrlo ahora» queda en cola igual que un mensaje y corre al
  resolverse.
- **Después:** al tocar «Correrlo ahora» el botón pasa a «Pedido · 09:11» (deshabilitado). El resumen que
  llega lleva el pie «Te escribo porque pediste «Correrlo ahora» a las 09:11 · Ir ↑». Cuando ya hay un
  resumen posterior (corrido o el siguiente), el bloque se vuelve una línea apagada: «08:00 · Resumen · no
  corrió: ‹motivo› · lo cubrió el de las 09:12 ↓». El cambio sale del indicador de resumen posterior que
  trae el mismo dato del bloque (spec-8d §12.7), no de buscar en la conversación.
- **Tope de consumo en «Hoy»:** si se alcanzó, la línea dice «Usó 2 de 6 activaciones propias y llegó al
  tope de consumo de hoy. Se renuevan a las 00:00.» Antes de alcanzarlo, el consumo no se muestra.
- En «Avisos», la fila del resumen dice «Último: hoy 08:00 · no corrió: ‹motivo› · Ir ›».

## 7. Lo que hay que pedirle a la persona en el iPhone

Chromium y el proyecto `webkit` de Playwright no validan un iPhone. Al final, sobre la candidata, en su
iPhone con la app instalada:

1. **Push del recordatorio** con el teléfono bloqueado: llega a la hora, muestra «Ada · Recordatorio» y su
   texto, y al tocarlo abre la conversación en ese mensaje.
2. **Push del resumen apagado de entrada** en un iPhone que ya estaba suscripto: el primer resumen no
   avisa. Al encenderlo en Notificaciones, el siguiente dice solo las cuentas.
3. **Horario de silencio:** un recordatorio puesto a las 23:00 no suena de noche y llega a las 08:00.
4. **Campo «Hora»:** la rueda de iOS muestra y guarda la hora correcta (con su formato de 12 o 24 h) en
   la zona del perfil.
5. **«Qué cubrir» con el teclado abierto:** no hace zoom, el texto queda a la vista y «Guardar» se alcanza
   sin cerrar el teclado.
6. **«Posponer»:** la hoja se abre desde abajo, las opciones se tocan bien con el pulgar y «Elegir día y
   hora…» abre el selector de iOS.
7. **Casilla y días del formulario:** se marcan al primer toque, sin tocar el vecino.

---

## 8. Qué corrí

- Prototipo estático de esta adenda (las piezas y tokens de `prototipo-8d.html`) en Chromium con
  Playwright a 1280×800, 390×844 y 360×780: 11 pantallas, 0 elementos fuera del ancho. Una corrección
  hecha ahí: los siete días no entraban en una fila a 390 px; la tabla de §1 ya lo dice.
- Lectura de código en `main` (`ee67f61c`): `appLinks.ts`/`markdown.ts` (enlaces `#/…` en respuestas),
  `router.ts` (rutas del Manager), `managerTopic.ts` (`composerNote`).
- No corrí la app, ni backend, ni Safari.

— `@designer` (Shared Terminal)
