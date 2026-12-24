# 8D·U — El Manager avisa: experiencia de punta a punta

Tarea #1403 (historia #1401). **Solo diseño:** no se implementa nada y no se toca producción. La
viabilidad técnica la estudia `@developer` en paralelo; cada propuesta dice qué supone (§11, `S1`…`S12`).
Datos ficticios: el Manager se llama «Ada» (color Rosa). Los proyectos son «Plataforma web», «Sitio de
ventas» y «App de reservas».

**Prototipo:** [`prototipo-8d.html`](./prototipo-8d.html), estático, con los tokens reales de la app
(abrilo desde el repo). Escritorio a 1280×800 (`#d-…`), teléfono a 390×844 (`#p-…`).
**Capturas:** todas en `shared:1854` (zip: prototipo y la app de hoy en `antes/`); las principales van
citadas en cada sección.

**Marcas.** **[M]** visto renderizado (Chromium) · **[C]** verificado en el código de `main` (`ee67f61c`) ·
**[D]** ya decidido en otro documento (se cita, no se repite) · **[R]** recomendación mía · **[H]** sin
verificar. IDs de regla: los de `DESIGN.md`.

**Lo que doy por firme** (marco de #12136; no lo vuelvo a discutir): el Manager se activa **solo** por una
hora declarada o por un mensaje de la persona, nunca por un evento; «proyecto sin movimiento» es una
consulta dentro del resumen; una activación sin novedades no avisa; los topes los impone el backend; el
Manager no les escribe a los agentes ni escribe en los proyectos (8C). Antecedentes:
`informe.md` §9 y §13, `inv-sincronizacion-proactividad.md` §4–§6 (**SP**),
`seguimientos-y-compromisos.md` (**SC**), `ux-manager.md` §5 y §6 (**UXM**), `8b1/riesgos.md` §6,
`8b1/ux-identidad.md`, k63 (requisitos de la persona), k65, y la sección A de la investigación externa
(`shared:1738`).

---

## 0. Resumen

1. **Un resumen se pide conversando y se ve y se corrige en una página «Avisos».** Las dos vías escriben la
   misma fila. Se configuran tres cosas: **hora, días y qué cubrir** (texto libre, como Lindy). Nada más:
   los proyectos son los que Ada ya puede leer y el largo lo decide «Detalle» del perfil. **[R]**
2. **Lo que Ada dice que programó lo confirma el sistema, no el modelo.** Debajo de su respuesta aparece
   una línea «Programado · Resumen diario · todos los días, 08:00 · …» con «Ver en Avisos ›» y «Deshacer».
   Si esa línea no aparece, no quedó nada programado. **[R][S3]**
3. **El resumen llega a una conversación fija, «Resúmenes»**, que se pone en negrita. Push solo si la
   persona lo enciende: por defecto avisan los recordatorios, no los resúmenes (P12). **[D][R]**
4. **El informe empieza por una línea**, sigue con «Te esperan» y después «Esta noche» por proyecto, «Sin
   movimiento», «Siguen igual» (una línea) y «Mi lectura». Al pie dice **por qué escribió**: «Te escribo
   por tu resumen diario de las 08:00, pedido el 20-12 en … · Cambiar ›». **[R]**
5. **Silencio: una línea apagada, sin negrita y sin push** («08:00 · Resumen diario · sin novedades desde
   ayer 08:00»). No cuenta para el tope. Lo ideal es que la decida el backend sin despertar al modelo. **[R][S2]**
6. **Recordatorios: se piden conversando y llegan a la conversación donde se pidieron**, con la cita
   textual, «Listo» y «Posponer ▾». Ni el aviso ni esas dos acciones despiertan al modelo. **[R][S4][S5]**
7. **Control en «Avisos»:** una casilla «Puede escribirte por su cuenta» (el interruptor único), «Hoy usó
   2 de 6 activaciones propias», el horario de silencio y qué avisa este dispositivo. Lo retenido por el
   tope aparece en «Resúmenes» con «Correrlo ahora». **[R][S6][S7]**
8. **«Sin movimiento», no «detenido» ni «estancado»:** «detenida» ya es el estado de una sesión, y
   «estancado» es un juicio. Lo que se repite de un día al otro se dice en **una** línea. **[R]**
9. **No se dibuja:** encargar (8C), seguimientos que se repiten, combinaciones de condiciones, la tercera
   posición de «Iniciativa» que preveía `ux-identidad.md` (la reemplaza la casilla de «Avisos»). **[R]**

---

## 1. Lo que hay hoy

| Hecho | Fuente |
|---|---|
| El rail del Manager tiene dos páginas, **Memoria · Ajustes**, y debajo «Conversaciones» | **[M]** captura `antes/desktop-manager-chat.png`; **[C]** `projectRail.ts:281`, `managerPages.ts:210` |
| Ajustes empieza por **Perfil** (nombre, color, estilo, detalle, iniciativa, instrucciones, zona horaria) | **[M]** `antes/desktop-manager-ajustes.png` (8B.1-a, R49) |
| La respuesta de Ada usa marcas solo para lo incierto: «no coincide», «dato del 12-12», «sin confirmar», «inferencia», «opinión». Lo comprobado no lleva marca | **[M]** `antes/desktop-manager-chat.png`; **[D]** P13 |
| «Resumen» (la página general) dice «Nada te espera.» o lo que te espera, y los agentes por proyecto | **[M]** `antes/desktop-resumen.png` |
| Existe un ícono de fijado para conversaciones (`pinIcon`) | **[C]** `projectRail.ts:1253` |
| El push tiene cinco tipos por dispositivo: pregunta, interrumpida, épica terminada, sesión de terminal y resultado de GitHub | **[C]** `backend/src/pushKinds.ts:13`, `notificationsDialog.ts:26-32` |
| **Un tipo de push nuevo nace encendido** en los dispositivos que ya están suscriptos: lo que no está guardado se lee como «sí» (`stored[k] !== false`) | **[C]** `pushKinds.ts:19-26`. Importa para P12 (§3.2) |
| No hay un control «interruptor» en el sistema de diseño. Para lo que se guarda en el acto se usa la casilla («Proyectos que puede leer») | **[C]** `DESIGN.md` §6 (no hay ficha de switch); **[M]** Ajustes de hoy |
| Hoy nada despierta al Manager sin un mensaje de la persona; no hay espera por hora, ni horario de silencio, ni agrupación de push | **[D]** SP §4.1, `8b1/riesgos.md` §6.1 |

---

## 2. Pedir un resumen recurrente

### 2.1 Dónde

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **A. Solo conversando** | Natural; nada nuevo en pantalla | Para ver qué hay programado hay que preguntarle (un turno) | Lo que dijo y lo que quedó pueden no coincidir, y no hay dónde comprobarlo | S |
| **B. Solo un formulario** | Exacto y sin turno | Rompe «chat natural»: «mandame un resumen a las 8» no funcionaría | Bajo | M |
| **C. Ambos sobre la misma fila** **[R]** | Se pide conversando y se comprueba o corrige en «Avisos» sin gastar un turno | La página (§5.1) y una ruta para que la persona cree y edite (S5) | Que el modelo y el formulario escriban cosas distintas. Se evita porque **los dos escriben la misma fila** y la línea «Programado» sale de esa fila (§2.3) | M |

Es lo que UXM §5 ya proponía («los mismos ajustes se cambian conversando; el formulario muestra el estado
y lo deja corregir»). Cambia **dónde**: en la página «Avisos», no dentro de Ajustes (§5.1).

### 2.2 Qué se configura

| Campo | Control | Por qué |
|---|---|---|
| **Hora** | `input type="time"` (16 px en el teléfono, `MOB-5`) | En la zona del perfil (8B.1-a). El texto lo dice: «hora de Argentina» |
| **Días** | segmentado `CMP-9` **Todos · Lunes a viernes · Elegir**; «Elegir» muestra siete botones L M X J V S D con `aria-pressed` (44 px en el teléfono) | Cubre el diario, el de días hábiles y el semanal («Elegir» + un día) con un solo control |
| **Qué cubrir** | `textarea` (CMP-3), hasta 500 caracteres | Texto libre, como Lindy (`ux-identidad.md`, tabla de referencias). Ayuda fija: «En tus palabras. "Te esperan" va siempre primero y lo que no se movió entra solo si cambió» |

**No se configura** **[R]**: los proyectos (son los que Ada puede leer: Ajustes), el formato o el largo
(«Detalle» del perfil), el canal (siempre «Resúmenes»; el push se elige por dispositivo) ni el «solo si hay
novedades» (siempre es así, §3.4). **Hasta 3 resúmenes** (por ejemplo, uno diario y uno semanal): más que
eso es un tablero. El tope lo impone el backend **[S5]**.

Prototipo: `#d-form`, `#p-form`. En el teléfono el formulario ocupa la página; «Cancelar» y «Guardar»
quedan abajo, a 44 px.

### 2.3 Pedirlo conversando, y cómo se confirma

![8D prototipo · d-pedir](shared:1840)

- La persona escribe «mandame un resumen todos los días a las 8: lo que me espera y lo que pasó a la
  noche». Ada contesta en lenguaje llano qué entendió.
- **Debajo, dentro del mismo mensaje, una línea del sistema** (`.sysline`, `--fs-s`, borde suave, sin
  color de estado): «**Programado** · Resumen diario · todos los días, 08:00 · "Lo que me espera y lo que
  pasó a la noche" · Ver en Avisos › · Deshacer». **[R]**
  - La escribe la interfaz **a partir de la fila programada**, no del texto del modelo. Si Ada dice «listo»
    y no hay fila, no hay línea: la diferencia se ve. **[S3]**
  - «Deshacer» quita la fila sin confirmación (`CMP-14`: se deshace en un toque) y la línea pasa a
    «Quitado · Rehacer».
  - Si después se edita desde «Avisos», la línea vieja dice «Cambiado después · Ver en Avisos ›». No
    reescribe la historia.
- **Ambigüedades:** Ada pregunta en vez de adivinar solo en dos casos. (1) La hora cae en el horario de
  silencio (`#p-pedir`: «Las 07:30 caen dentro de tu horario de silencio: ¿lo corro igual o lo paso a las
  08:00?»). (2) Ya hay tres resúmenes. Para lo demás, usa lo obvio («a las 8» de la mañana) y lo dice en
  su respuesta.
- **Protocolo [R]:** Ada nunca promete «te aviso» sin declarar la fila en ese mismo turno. Si no puede
  (tope de resúmenes, la función está apagada), lo dice.

### 2.4 Cómo se repite

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **R1. Ada vuelve a declarar su próxima `at` en cada entrega** (SP §4.3) | Sin estructura nueva: una espera `at` por vez | Un turno por entrega, aun sin novedades (el modelo tiene que correr para re-declarar) | **Si un turno falla o se compacta, el resumen se corta en silencio** y nadie lo nota hasta que falta. «Avisos» mostraría solo la próxima, no la regla | S |
| **R2. El backend guarda la regla (hora, días, texto) y arma la próxima vez solo** **[R]** | Lo que la persona ve en «Avisos» es lo que corre; el silencio puede no despertar al modelo (§3.4) | Una tabla chica o columnas en la espera, y el rearmado en el lector de esperas | Bajo: es un reloj determinista, no un motor de reglas (una sola regla: «a esta hora, estos días») | M **[S1]** |

R2 cumple «regla autorizada» (SC §1.4) de forma literal: la regla es una fila que la persona ve, edita y
borra.

---

## 3. Recibirlo

### 3.1 Dónde llega

- **Resúmenes** van a una conversación fija, **«Resúmenes»**, primera de la lista con `pinIcon`. No se
  puede eliminar; sí archivar sus mensajes viejos (UXM §5). Subtítulo: «Lo que Ada te escribe por su
  cuenta». **[D][R]**
- **Recordatorios y seguimientos** van a la conversación donde se pidieron, para que el contexto quede al
  lado. Si está archivada, a «Resúmenes» con el enlace (UXM §5). **[D]**
- **Nombre [R]:** el sidebar ya tiene «Resumen», la página general. «Resúmenes» vive dentro de Ada, y el
  contenido de los dos es parecido. Lo acepto porque decir «resumen» para un resumen es lo más claro. Si
  la persona los confunde, la alternativa es «Por su cuenta».

### 3.2 Cómo se entera

| Señal | Qué pasa | Fuente |
|---|---|---|
| Negrita | La fila de Ada en el sidebar y «Resúmenes» en su lista se ponen en negrita con la hora (`STA-11`). Sin texto de vista previa (decisión de 8B: estado + hora) | **[D]** memoria 8B, `DESIGN.md` §6 fila de conversación |
| Push «Recordatorios y seguimientos de Ada» | **Encendido** por defecto. Título «Ada · Recordatorio», cuerpo = el texto pedido | **[D]** P12; título previsto en `ux-identidad.md` («Ada · Recordatorio») |
| Push «Resúmenes de Ada» | **Apagado** por defecto. Título «Ada · Resumen diario», cuerpo = la primera línea del informe | **[D]** P12 |
| Una línea sin novedades | Sin negrita y sin push (§3.4) | **[R]** |

**Lo que hay que cambiar [C][S8]:** como un tipo de push nuevo nace encendido en los dispositivos ya
suscriptos (§1), el de resúmenes necesita un **valor por defecto por tipo** (`false`) en `prefsOf`. Si no,
a la persona le empiezan a llegar resúmenes al teléfono sin haberlos pedido.

**El diálogo «Notificaciones…»** suma dos filas a las cinco de hoy (`notificationsDialog.ts:26`): «Ada te
recuerda algo que le pediste» y «Llega un resumen de Ada». La página «Avisos» muestra el estado de este
dispositivo y lleva a ese diálogo (§5.1). No hay una segunda pantalla de notificaciones. **[R]**

![8D prototipo · p-push](shared:1839)

*(`#p-push`: pantalla bloqueada simulada a las 9:01. El push de @arq existe hoy y no pasa por Ada. El de
resumen solo aparece si la persona lo encendió.)*

### 3.3 Cómo se ve el informe

![8D prototipo · p-informe](shared:1835)

Orden fijo, el de «Mi lectura» de 8B.1 más dos bloques **[R]**:

1. **Una línea** en negrita: lo que hay que saber aunque no se lea nada más (BLUF). «Te esperan 2
   decisiones; anoche se cerraron 3 tareas.» Es también el cuerpo del push.
2. **Te esperan · Pendientes ›**: lo que necesita a la persona, con el número de tarea como enlace y desde
   cuándo espera. **Sale de Pendientes**, la misma cuenta que la página «Resumen», no de lo que Ada
   interpreta (UXM §5). Si no hay nada, el bloque no está: no se escribe «Nada te espera».
3. **Esta noche** *(desde ayer 20:00)* o **Desde el resumen anterior**: una viñeta por proyecto con
   cambios, que empieza con el proyecto en negrita. Si el texto de «qué cubrir» habla de la noche, el
   período visible es «desde ayer 20:00» y abajo se dice lo leído.
4. **Sin movimiento** (§6).
5. **Siguen igual que ayer**: una línea apagada con lo que ya se dijo y no cambió.
6. **Mi lectura** con la marca «opinión», solo si «Iniciativa» = «Sugiere qué mirar» (8B.1-a).
7. Período leído, en apagado: «Leído de ayer 08:00 a hoy 08:00 · hora de Argentina».
8. **Pie:** «Te escribo por tu resumen diario de las 08:00, pedido el 20-12 en "Cómo prefiero los
   resúmenes" · Cambiar ›» y «Procedencia y fuentes ▾» (§7).

**En el teléfono a primera hora:** la persona abre la app y la fila de Ada está en negrita. Si su pantalla
inicial es «Manager» (P9), «Resúmenes» queda a un toque. El informe está pensado para leerse sin
desplegar nada: la línea 1 entra en la pantalla bloqueada y «Te esperan» en el primer tercio. Con
«Detalle» = Normal, la meta es que todo entre en **dos pantallas de 390×844** **[R]**. Lo que sobra va
a «Procedencia y fuentes». La captura `p-informe` ocupa una pantalla y media.

### 3.4 Cuando no hubo novedades

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **a. Nada** | Cero ruido | — | La persona no sabe si corrió o si se rompió (§2.4, R1). Pierde confianza en el silencio | S |
| **b. Una línea apagada en «Resúmenes», sin negrita ni push** **[R]** | Se ve que corrió y no molesta | Una línea del sistema por día | Bajo. Se acumulan líneas, pero cada una es una fila de 1 línea | S |
| **c. Un mensaje completo** | — | Un turno y una negrita por día | Ruido: es el fallo de ProactiveBench («no saber callar», `shared:1738` §A) | — |

Textos de (b) (`#d-silencio`, `#p-silencio`):
- «08:00 · Resumen diario · sin novedades desde ayer 08:00.»
- Si hay algo esperando pero nada nuevo: «08:00 · Resumen diario · sin novedades. Sigue esperándote 1
  decisión · Pendientes ›». Sigue sin negrita: Pendientes ya avisó cuando llegó.

![8D prototipo · p-silencio](shared:1841)

**Quién decide «sin novedades»** **[S2]**: lo mejor es que el backend lo calcule antes de despertar al modelo
(¿hay eventos desde el marcador en los proyectos autorizados? ¿cambió Pendientes?). Así la línea es gratis
y no cuenta para el tope. Es el «pre-chequeo determinista» de la investigación externa (`shared:1738` §A).
Si no es viable, el modelo corre igual (≈ 0,13 M tokens con ≤ 3 llamadas en una sesión nueva, SP §5) y la
línea la escribe él. En ese caso **cuenta** para el tope, y el texto de «Hoy» en «Avisos» tiene que decirlo.

---

## 4. Recordatorios y seguimientos

### 4.1 Crear

Conversando, siempre. «Recordame decidir lo del proveedor el viernes» → Ada contesta «Te lo recuerdo el
viernes 27-12 a las 09:00. Si preferís otra hora, decime» y abajo aparece la línea del sistema
«Programado · Recordatorio · vie 27-12, 09:00 · "Decidir lo del proveedor"» (§2.3). **[R]**

- **Sin hora:** 09:00, o el fin del horario de silencio si es más tarde. Ada lo dice. **[R]**
- **En el horario de silencio:** Ada lo corre al final de la franja y lo dice («cae en tu silencio: te lo
  recuerdo a las 08:00»). **[R]**
- **El texto citado es el de la persona**, recortado a lo que hay que hacer y guardado en la fila (`label`,
  SC §2). La entrega no depende de lo que el modelo recuerde.
- **No hay «+ Recordatorio» en la página** **[R]**. Pedirlo conversando cuesta lo mismo que llenar un
  formulario, y la persona no lo pidió. Si el piloto muestra que hace falta, se agrega (S).

### 4.2 Cuando llega

![8D prototipo · p-recordatorio](shared:1838)

- Mensaje de Ada con la palabra de tipo **«Recordatorio»** en la cabecera, la **cita** («Decidir lo del
  proveedor.») y el pie «Te escribo porque me lo pediste el lunes 23-12 · Ir a ese mensaje ↑». **[D]** UXM §5.
- **«Listo»** y **«Posponer ▾»** debajo de la cita, como botones `.btn` (no `.primary`: no hay una acción
  principal).
  - «Posponer» abre en escritorio el menú de acciones de siempre: «En 1 hora · 10:00», «Mañana · sáb 09:00»,
    «El lunes · 30-12, 09:00» y «Elegir día y hora…». En el teléfono se abre como hoja inferior, con filas
    de 48 px (`#p-recordatorio`). Cada opción muestra la hora resultante: no hay que calcularla.
  - Al tocar «Listo», los botones pasan a «Hecho · Deshacer». Con «Posponer», a «Pospuesto al lunes 30-12,
    09:00 · Deshacer».
  - **Ninguna de las dos despierta al modelo** **[S4][S5]**: actúan sobre la fila. Contestar con texto
    («mañana») también funciona, pero cuesta un turno.
- **El recordatorio en sí tampoco despierta al modelo** **[S4]**: el backend escribe el mensaje con la cita
  guardada. Solo hay turno si al pedirlo se dijo «…y contame cómo está X» (forma «turno», SC §1.3).
- Un recordatorio entregado que nadie tocó queda como está (SC §2: no existe «recordado pero no hecho»). No
  vuelve a sonar.

### 4.3 Seguimientos por condición

«Avisame cuando termine #42 y resumí sus conclusiones» (SC §1.2). Para la persona funcionan como un
recordatorio sin hora:

- Se piden conversando, con la línea «Programado · Seguimiento · cuando termine #42 "Investigación de
  pagos" · hasta el 23-01».
- Llegan con la palabra de tipo «Seguimiento» y el pie «Te escribo porque pediste que te avisara cuando
  terminara #42 (22-12)». Si al pedirlo dijo «avisame» solamente, llega como recordatorio (sin turno). Si
  dijo «resumí» o «explicame», llega con la respuesta de Ada y cuenta 1 activación. **[D]** SC D1.
- Vencen a los 30 días (SC D5). Al vencer: «#42 sigue en curso después de 30 días · Seguir esperando ·
  Dejarlo». «Seguir esperando» es un pedido de la persona, no algo que Ada hace sola (SC §1.4).

### 4.4 Listar, posponer y cancelar

Todo lo programado está en **una sola lista, «Programado»**, en la página «Avisos» (§5.1), ordenada por la
próxima vez:

| Columna izquierda | Texto | Acciones |
|---|---|---|
| «08:00 · todos los días» | Resumen diario · «…» / «Último: hoy 08:00 · con novedades · Ir ›» | Editar · Quitar |
| «vie 27-12, 09:00 · una vez» | Recordatorio · «…» / «Lo pediste el 23-12 en "Proveedores" ›» | Posponer · Cancelar |
| «cuando ocurra · hasta el 23-01» | Seguimiento · cuando termine #42 … / «cuenta 1 activación al cumplirse» | Cancelar |

- **Quitar y Cancelar no piden confirmación:** dejan «Quitaste … · Deshacer» en la misma fila hasta salir
  de la página (`CMP-14`, el patrón de «Quitar un proyecto» de UXM §11.4).
- **«Anteriores · 6 ▸»** (cerrado por defecto): lo hecho, cancelado o vencido de los últimos 30 días.
  Permite contestar «¿qué me había pedido recordar?» sin un turno.
- **En el teléfono:** la hora y la frecuencia en la primera línea, el texto debajo y las acciones como
  enlaces de 44 px de alto en su propia línea (`#p-avisos`, `shared:1855`).
- Conversando también funciona («¿qué tengo programado?», «cancelá lo del proveedor»). Ada responde con la
  misma línea del sistema («Cancelado · …»).

### 4.5 Ideas y decisiones sin fecha

«Seguimiento de decisiones e ideas» (k63 §4.1) **sin fecha** no entra en «Avisos»: va a la memoria (SC §2,
D6) y se ve en la página Memoria. **[D]** Lo que agrega 8D **[R]**: cuando la persona deja una idea sin
fecha, Ada ofrece ponerle una en una sola frase («¿Querés que te lo recuerde algún día?»). Si la persona
pone en «qué cubrir» del semanal «las ideas que dejé pendientes», el resumen las lista leyendo la memoria.
No hace falta otro mecanismo.

---

## 5. Control

### 5.1 Dónde vive: la página «Avisos»

![8D prototipo · d-avisos](shared:1851)

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **P1. Una tercera página del rail, «Avisos»: Memoria · Avisos · Ajustes** **[R]** | Todo lo que hace que Ada escriba sola está junto: la casilla, el tope, lo programado, el silencio y el push. Lo programado son compromisos de la persona, no ajustes | Una página (la receta de Ajustes, `CMP-16`, sin componentes nuevos) y la grilla de tres en el rail | A 288 px de rail, los tres rótulos entran sin ícono (`#d-avisos`). Con ícono hay que medirlo | M |
| P2. Una sección arriba de Ajustes | Sin página nueva | Ajustes ya es larga (Perfil tiene siete campos) y lo programado no es un ajuste | Queda enterrado debajo del perfil | S |
| P3. El bloque «Compromisos» de Memoria (UXM §6) | Lo que se preveía en 8B | Mezcla lo que Ada sabe con lo que la persona le pidió. El control (silencio, tope) no encaja ahí | Confunde «Reiniciar memoria», que **no** borra lo programado (SC D6) | S |

**Orden de la página** (`#d-avisos`, `#p-avisos`):

1. **Puede escribirte por su cuenta** (§5.2).
2. **Hoy** (§5.4).
3. **Programado** (§4.4) con «+ Resumen» y la ayuda «Los recordatorios y seguimientos se piden
   conversando: "recordame…", "avisame cuando…"».
4. **Horario de silencio** (§5.3).
5. **Avisos en este dispositivo**: «Recordatorios y seguimientos: sí · Resúmenes: no» y «Cambiar en
   Notificaciones ›». Ayuda: «Sin aviso, igual los ves en negrita en su conversación.»

Sin gráficos, contadores grandes ni colores de estado: es una lista y tres líneas (la regla de la persona:
nada de tablero de control).

### 5.2 Interruptor único

- **Una casilla** arriba de todo, el control que ya se usa para lo que se guarda en el acto («Proyectos que
  puede leer»). No se agrega un componente switch (§1). Rótulo: **«Puede escribirte por su cuenta»**.
  Ayuda: «Resúmenes, recordatorios y seguimientos. Apagado, no corre nada de lo programado; tus mensajes le
  llegan igual.» **[R]**
- **Apagar** no pide confirmación (se vuelve a encender en un toque, `CMP-14`). La página muestra, con
  borde ámbar (`COL-6`, te espera a vos): «**En pausa** desde el jueves 26-12, 21:05». La lista queda en
  gris con el título «Programado · en pausa» (`#d-pausa`, `#p-pausa`). **[R]**
- **Qué pasa con lo que vence en la pausa [R]:**
  - **Recordatorios y seguimientos** quedan esperando y se entregan **juntos, en un solo mensaje**, al
    volver a encender («Mientras estuvo en pausa venció: …»). Son compromisos de la persona: no se pierden.
  - **Resúmenes** no se recuperan. El siguiente cubre todo el período.
- **Dónde más se ve:** en el subtítulo de «Resúmenes» («en pausa») y en el pie de la fila de Ada en
  Ajustes. **No** en el sidebar: la pausa no es una novedad.
- Esta casilla **reemplaza** la tercera posición de «Iniciativa» («que escriba primero») que preveía
  `ux-identidad.md` §3.1. «Iniciativa» sigue hablando de *cómo responde*, y esta casilla de *si escribe sola*.
  **[R]**
- Es el modo de automatización del espacio personal (SC §1.5: «el interruptor "el Manager puede
  despertarse"») **[S6]**.

### 5.3 Horario de silencio

- **De HH:MM a HH:MM**, por defecto 22:00–08:00 (UXM §5), en la zona del perfil. Se guarda por campo
  (`CMP-16`). **[D]**
- **Qué hace:** en esa franja Ada no escribe ni avisa. Lo que vence se entrega al terminar la franja. El
  push también se demora: no hay notificación «muda» (SC §1.3). **[S6]**
- **Qué no hace** (la ayuda lo dice): «Las preguntas de los agentes no pasan por Ada y siguen su propio
  aviso.» El silencio de las notificaciones de los agentes no es de 8D.

### 5.4 Tope diario visible

- En «Avisos» › **Hoy**: «Usó **2 de 6** activaciones propias. Se renuevan a las 00:00.» Ayuda: «Cuenta 1
  cada resumen con novedades y cada seguimiento que pediste que te explique. Un recordatorio, un resumen
  sin novedades y lo que le preguntás vos no cuentan.» **[R]**
- **Por día calendario en la zona de la persona, no 24 h móviles** **[R][S7]**: «hoy» y «se renuevan a las
  00:00» se entienden. La ventana móvil de las continuaciones (SP §4.3) obligaría a decir «se libera una a
  las 14:12».
- **Qué cuenta** depende de S2 y S4. Si el silencio o el recordatorio despiertan al modelo, cuentan, y la
  ayuda tiene que decirlo. Es la diferencia entre gastar 2 o 5 de las 6 en un día tranquilo.
- **6 es el valor de SP §4.3.** La persona lo ve y no lo cambia en 8D (lo impone el backend). Si el piloto
  muestra que no alcanza, se agrega un selector (S).
- **Tokens:** `8b1/riesgos.md` §6 pide además un tope de tokens por día. No lo muestro: la persona pidió
  activaciones. Si se implementa, aparece en la misma línea solo cuando corta algo («se detuvo por consumo»). **[R]**

### 5.5 Lo retenido por el tope

![8D prototipo · p-retenido](shared:1842)

- **Dónde:** en «Resúmenes» (o en la conversación del seguimiento), como un bloque con borde ámbar y
  `role="status"`: «**Retenido** — El resumen semanal de las 17:00 no corrió: hoy Ada ya usó 6 de 6
  activaciones propias. · **Correrlo ahora** · Saltearlo». Debajo, en apagado: «"Correrlo ahora" es un pedido
  tuyo: no cuenta para el tope. Si no hacés nada, el próximo resumen cubre este período.» **[R]**
- **Negrita sí, push no.** No es urgente: se ve al abrir.
- **No va a Pendientes** **[R]**. Difiere de reusar tal cual `agent-daily-cap` (SP §4.3, que retiene en
  Pendientes con push). Pendientes es para lo que los equipos necesitan de la persona; un resumen retenido
  no frena a nadie. Si reusar Pendientes es mucho más barato, se acepta, pero **sin push** **[S7]**.
- Un **recordatorio** nunca queda retenido si no despierta al modelo (S4). Un seguimiento con turno sí, y se
  muestra igual en su conversación.

---

## 6. Bloqueos y proyectos sin movimiento dentro del resumen

Reglas para que no se vuelvan ruido **[R]**:

1. **«Te esperan» va primero** y sale de Pendientes (§3.3). Ninguna otra sección repite lo que ya está ahí.
2. **Trabado** (`blocked` del tablero, o un PR con checks fallando) aparece en «Esta noche» dentro de su
   proyecto, **solo el día que pasa**: «quedó trabado en #28 (espera un token que no tiene)». El motivo es
   el texto del responsable. Si Ada lo interpreta, lleva «inferencia».
3. **«Sin movimiento»** es la consulta de SP §4.3: tareas abiertas, nada en curso ni en cola y ningún evento
   en N horas. Una viñeta por proyecto: «**App de reservas:** ningún cambio desde el lunes 16:10, con 2
   tareas abiertas.» Es un hecho y no lleva marca (P13). La causa, si Ada la propone, va con
   «inferencia»: «Parece esperar tu respuesta en #12».
   - **N = 24 h** (UXM §5) y solo en días hábiles **[H]**: un fin de semana sin cambios no es noticia. El
     piloto lo ajusta.
4. **Lo que se repite se dice en una línea:** «Siguen igual que ayer: #28 trabada; App de reservas sin
   movimiento (3.er día).» Se vuelve a contar en detalle solo si cambia.
5. **Límite:** como mucho 3 viñetas en «Sin movimiento». El resto va en «y 2 proyectos más sin movimiento ›»,
   que abre la página «Resumen».
6. **Palabras:** «Sin movimiento», no «detenido» (es el estado de una sesión: `antes/desktop-resumen.png`,
   «docs detenida») ni «estancado» (es un juicio). «Trabado» para `blocked`, como el tablero.
7. **Sin pedirle nada a los equipos:** el resumen nunca dice «le pregunté a @arq». Ada no escribe a agentes
   (8C), y un «¿cómo va?» es el gasto evitable más caro (SP §5).

---

## 7. Honestidad: cuándo escribió sola y por qué

| Qué | Cómo se ve | Quién lo escribe |
|---|---|---|
| **Que escribió sola** | La palabra de tipo en la cabecera, junto al nombre: «Resumen diario», «Resumen semanal», «Recordatorio», «Seguimiento». Una respuesta a un mensaje de la persona no la lleva | Interfaz, desde el origen del mensaje **[S3]** |
| **Por qué** | El pie: «Te escribo por tu resumen diario de las 08:00, pedido el 20-12 en "…" · Cambiar ›», «Te escribo porque me lo pediste el lunes 23-12 · Ir a ese mensaje ↑», «Te escribo porque pediste que te avisara cuando terminara #42» | Interfaz, desde la fila programada y su mensaje de origen (`root_id`, SC §1.4) **[S3]** |
| **Qué quedó programado** | La línea «Programado · …» debajo de la respuesta (§2.3) | Interfaz, desde la fila **[S3]** |
| **Que no corrió** | «Retenido» (§5.5), «En pausa» (§5.2), la línea de silencio (§3.4) | Interfaz / backend |
| **Qué es opinión** | «Mi lectura» con la marca «opinión», como en 8B.1-a | Modelo, con el protocolo de hoy |

**Principio [R]:** todo lo que responde «¿por qué me escribe?» y «¿qué tiene programado?» sale de datos, no
del texto del modelo. El modelo no puede inventar una regla, y la persona puede comprobarla en «Avisos».
Sin color propio ni franja: es un mensaje de Ada como cualquier otro (`STA-12`, escalón 1; UXM §5).

---

## 8. Lo que no se dibuja como disponible

- **Encargar trabajo (8C):** ni botones ni sugerencias del tipo «¿Le pido a @arq que…?». «Mi lectura» puede
  decir qué conviene mirar; nunca ofrece hacerlo.
- **Seguimientos que se repiten, combinaciones** («cuando terminen #42 y #43») **y cadenas** («cuando
  termine, encargale…»): SC §1.2. Si la persona los pide, Ada dice qué puede hacer: dos seguimientos, o
  proponerle el encargo cuando llegue.
- **Despertar por evento:** no existe. Lo que parece un evento («avisame si #42 queda esperándote») es un
  seguimiento declarado (SC §1.2, `task-person`).
- **La tercera posición de «Iniciativa»** (§5.2).
- **Editar el tope o ver el consumo en tokens** (§5.4).
- **Un historial de activaciones:** «Anteriores» y la conversación «Resúmenes» ya lo son.

---

## 9. Estados y textos

| Estado | Dónde | Texto |
|---|---|---|
| Sin resúmenes ni nada programado | «Avisos» › Programado | «Nada programado. Pedíselo conversando ("mandame un resumen todos los días a las 8") o con + Resumen.» |
| Sin proyectos autorizados | «+ Resumen» y la respuesta de Ada | «Todavía no puede leer ningún proyecto · Elegí cuáles ›» (UXM §11.6). Se puede programar igual; el resumen lo dirá |
| Sin cuenta conectada a la hora del resumen | «Resúmenes» | Bloque ámbar: «El resumen de las 08:00 no corrió: Ada no tiene la cuenta conectada · Conectar cuenta». Lo mismo con la sesión detenida: «… su sesión está detenida · Ponerla en marcha». Al resolverse, «Correrlo ahora» |
| Tope de resúmenes (3) | Respuesta de Ada / «+ Resumen» deshabilitado con su razón (`STA-4`) | «Ya hay 3 resúmenes. Quitá uno para agregar otro.» |
| Guardado y error en el formulario | Formulario | «Guardado» en `--c-ok` / `saveErrorText("el resumen", err)` con `role="alert"` (como 8B.1-a) |
| Leyendo la página | «Avisos» | la carga de siempre (`stateBox`), con lo último bueno marcado «sin actualizar» si falla (`STA-8`) |
| Push sin permiso del navegador | «Avisos» › Avisos en este dispositivo | «Este dispositivo no recibe avisos · Activar en Notificaciones ›» |

---

## 10. Validación del prototipo

| Punto | Resultado |
|---|---|
| Sin desborde horizontal a 1280, 390 y 360 px en las 17 pantallas | **verificado** [M]: script de Playwright sobre el HTML, 0 elementos fuera del ancho |
| Táctiles ≥ 44 px en el teléfono (acciones de lista, días, botones del formulario, hoja de «Posponer») | **verificado** en el prototipo [M]. En la app: no inspeccionado |
| Campos de 16 px en el teléfono (`MOB-5`) | **necesita trabajo** al implementar: el prototipo no tiene campos reales |
| Teclado abierto (`MOB-2`) en «Qué cubrir» | **no inspeccionado**. Riesgo: en el teléfono el formulario ocupa la página y el área de texto queda arriba del teclado si «Guardar» no es fijo. Se valida al implementar |
| Contraste del bloque «Retenido» y «En pausa» (ámbar sobre superficie) | **no inspeccionado** en este prototipo; usa los tokens `--c-warn` ya validados en otras señales |
| Foco y teclado: casilla, segmentados (`A11Y-12`), menú «Posponer» (flechas, Escape) | **no inspeccionado**: el prototipo es estático |
| Safari o iPhone real | **no probado**. Solo Chromium |

---

## 11. Supuestos técnicos (para `@developer`)

| Id | Supone | Lo usan | Si no se puede |
|---|---|---|---|
| **S1** | El backend guarda la regla del resumen (hora, días, texto) y arma la próxima vez sin el modelo | §2.4 R2, «Avisos» | R1: Ada vuelve a declarar cada vez. «Avisos» solo muestra la próxima, y un corte pasa inadvertido |
| **S2** | Un pre-chequeo determinista («¿hubo eventos o cambió Pendientes desde el marcador?») antes de despertar al modelo; si no hubo, el backend escribe la línea de silencio | §3.4, §5.4 | El modelo corre igual y el silencio cuenta para el tope |
| **S3** | Cada mensaje de Ada sabe si nació de una fila programada (y de cuál), y cada fila sabe el mensaje que la pidió (`root_id`) | Línea «Programado», palabra de tipo, pie «Te escribo…» (§2.3, §7) | El pie lo escribe el modelo por protocolo: **pierde la garantía** de §7 |
| **S4** | Un recordatorio (y un seguimiento «solo avisame») se entrega como mensaje escrito por el backend con la cita, sin turno | §4.2, tope (§5.4) | Cada recordatorio cuesta un turno y cuenta para el tope |
| **S5** | La persona puede crear, editar y quitar un resumen, y completar, posponer y cancelar un recordatorio o seguimiento sin pasar por el modelo (hoy solo cancelar, `routes/acp.ts:1182` según SC §1.4). Tope de 3 resúmenes | «Avisos», «Listo», «Posponer» | Todo por conversación: cada acción cuesta un turno |
| **S6** | La casilla de «Avisos» es el modo de automatización del espacio personal, y el horario de silencio lo aplica la pasada de entrega (no el modelo al declarar) | §5.2, §5.3 | Si el silencio solo lo respeta Ada al programar, un seguimiento puede llegar a las 3:00 |
| **S7** | Un contador de activaciones propias por día calendario en la zona del perfil, legible por la interfaz. Lo retenido queda en su conversación, sin push | §5.4, §5.5 | 24 h móviles: el texto cambia a «se libera una a las HH:MM» |
| **S8** | Dos tipos de push nuevos, con **valor por defecto por tipo** (resúmenes apagado) | §3.2 | Sin el valor por defecto, P12 se rompe en los dispositivos ya suscriptos |
| **S9** | La conversación «Resúmenes» la crea el backend en el espacio personal, fija y no eliminable | §3.1 | — (sin ella no hay dónde dejar silencio ni retenidos) |
| **S10** | La espera `at` del Manager no exige repo (SP §4.3, `dep #868`) | todo | Bloqueante |
| **S11** | La consulta «sin movimiento» (SP §4.3) está disponible para Ada en una llamada | §6 | Ada lo infiere de `st changes`: más llamadas y más «inferencia» |
| **S12** | Al volver a encender la casilla, los recordatorios vencidos en la pausa se entregan juntos en un mensaje | §5.2 | Uno por recordatorio (más ruido) |

---

## 12. Opciones en una tabla

| # | Decisión | Recomendada | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|---|---|
| 1 | Dónde se pide un resumen | **Ambos sobre la misma fila** (§2.1 C) | Natural y comprobable | Página + ruta de la persona | Bajo | M |
| 2 | Cómo se repite | **R2, regla en el backend** (§2.4) | No se corta en silencio | Rearmado en el lector | Bajo | M |
| 3 | Silencio | **Una línea apagada** (§3.4 b) | Confianza sin ruido | 1 línea por día | Bajo | S |
| 4 | Dónde vive el control | **Página «Avisos»** (§5.1 P1) | Todo junto, sin mezclar con memoria | Página nueva con la receta de Ajustes | Bajo | M |
| 5 | Interruptor | **Casilla, sin componente nuevo** (§5.2) | Consistente | — | Bajo | S |
| 6 | Recordatorio sin turno y «Listo»/«Posponer» directos | **Sí** (§4.2) | Barato y no gasta tope | S4 + S5 | Medio: más superficie de API | M |
| 7 | Tope por día calendario | **Sí** (§5.4) | Se entiende | Cambia la regla de SP | Bajo | S |
| 8 | Retenido fuera de Pendientes | **Sí** (§5.5) | Pendientes queda para los equipos | No reusa tal cual `agent-daily-cap` | Bajo | S |
| 9 | Push de resúmenes con valor por defecto apagado | **Sí, obligatorio por P12** (§3.2) | Cumple P12 | Valor por defecto por tipo | Alto si se omite | S |

---

## 13. Decisiones para la persona

1. **¿Página «Avisos» como tercera del rail?** (§5.1). Recomiendo sí.
2. **¿Una línea apagada cuando no hay novedades, o nada?** (§3.4). Recomiendo la línea.
3. **¿«Sin movimiento» solo en días hábiles?** (§6.3). Recomiendo sí. Si trabajás los fines de semana, todos los días.
4. **¿Hasta 3 resúmenes y 6 activaciones por día, sin poder cambiarlos en 8D?** (§2.2, §5.4). Recomiendo sí,
   y revisarlo con el piloto.

---

## 14. Qué corrí

- **App real, sin cambios**, en el servidor de Vite del trabajo con el backend simulado del e2e
  (`enableManager({ displayName: "Ada", hue: 341 })`), Chromium a 1280×800 y 390×844: Manager, Ajustes y
  Resumen. Son las capturas `antes/` de `shared:1854`. Usé una prueba temporal que no se commitea.
- **Prototipo** en Chromium (Playwright) a 1280×800, 390×844 (×2) y 360×780, con un conteo de elementos fuera
  del ancho en cada pantalla (0 en todas).
- **Lectura de código** en `main` (`ee67f61c`): `pushKinds.ts`, `notificationsDialog.ts`, `projectRail.ts`,
  `managerPages.ts`, `DESIGN.md` §6.
- No corrí backend, ni laboratorio de datos, ni Safari.

— `@designer` (Shared Terminal)
