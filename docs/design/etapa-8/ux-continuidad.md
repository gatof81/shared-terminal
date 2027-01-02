# Continuidad del Manager — criterio visual definitivo (#1853)

`@designer` · revisa `@architect` · para F1–F5 de [`spec-continuidad.md`](./spec-continuidad.md) §14.
Prototipo: [`prototipo-continuidad.html`](./prototipo-continuidad.html) (abrilo desde el repo; usa los
tokens reales; escritorio 1280×800, teléfono 360×800). Ejemplos ficticios: «Ada», «Plataforma web»,
«App móvil».

**Sobre qué se apoya.** La experiencia ya acordada: [`revision/ux-conversacion.md`](./revision/ux-conversacion.md),
su [adenda](./revision/ux-conversacion-adenda.md) (donde difieren, vale la adenda) y
[`ux-8c1.md`](./ux-8c1.md). Esto **no rediseña** nada de eso: detalla las tres piezas que la spec §11
dice que faltan, ajusta dos que ya estaban y revisa las tres condiciones.

**Marcas.** **[C]** leído en el código de `main` (`51834bd7`) o en la spec, con su ancla. **[R]**
recomendación de este documento. **[H]** hipótesis: no comprobada. Las capturas son del prototipo
estático en Chromium de escritorio, no de la app (no hay backend ni interfaz de esto todavía).
Ningún iPhone: eso lo valida la persona.

## 0. En una pantalla

1. **«Para qué es»** es un campo de Ajustes del proyecto, junto a «Responsable», con guardado por
   campo. La propuesta del responsable va **aparte**, con «Usar», «Editar y usar» y «Descartar».
   En Acceso del Manager se lee sin editar, con un chip neutro «propuesta sin revisar». **No va a
   Pendientes** ni lleva número (§1).
2. **El borrador en Pendientes** es **el mismo bloque** «Decisión tuya · Autorizar una ejecución»
   de la conversación, bajo «Ada › ‹conversación›». Suma el asunto al subtítulo y, si el texto
   transmite una decisión tuya, una marca. Nada lo escribe Ada (§2).
3. **«Ada respondió sin consultarte»** es una **línea propia** en la conversación, fuera del mensaje
   de Ada, que sale solo del dato `provenance = auto`. Abierta muestra qué preguntó el equipo, el
   texto exacto que salió con su marca, qué significa y cuántas le quedan de las dos seguidas (§3).
4. **Ajustes:** la etiqueta de asunto y la pista usan el título real del tema, que hoy es la primera
   línea del pedido de Ada (§4.1); con dos asuntos en juego no sale nada y el selector es la forma
   de elegir con datos (§4.3); **la pregunta formal deja de ser un recuadro dentro del mensaje de
   Ada** y pasa a ser un bloque «Decisión tuya» con los controles de la pregunta (§5).
5. **Procedencias (F2):** cuatro marcas, forma + palabra, en el intercambio; en la conversación, tu
   burbuja, el pie y la línea «sin consultarte» (§6).
6. **Privada y «Solo con Ada» (F3):** la marca la pone y la quita solo la persona; «nada salió» se
   cuenta con datos y dice la excepción cuando la hay (§7).
7. **Perfil:** alcanza con la adenda §5, con tres precisiones (§8).
8. **Pido a `@architect`** cuatro datos chicos y una línea de protocolo (§10).
9. **Legibilidad:** nada de lectura por debajo de `--fs-s`; lo que se autoriza o se lee entero, en
   `--fs-base`; en el teléfono ayudas a `--fs-m`; contrastes de los tokens, ≥ 4,5:1.

---

## 1. «Para qué es» (F4)

### 1.1 En Ajustes del proyecto › General

![Escritorio: Responsable, «Para qué es» y la propuesta del responsable](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-purpose.png)

**Dónde.** Inmediatamente después de «Responsable» (los dos dicen qué ve el Manager de este
proyecto). El orden de General queda: Instrucciones · Secretos · Referencia · Responsable · **Para qué
es** · Biblioteca · Avisos (`projectSettings.ts:420`) **[C]**.

**Rótulo y ayuda.** «**Para qué es**» (`pset-h`). Ayuda (`pset-help`): «Lo lee ‹Ada› para saber qué
le podés encargar a este proyecto. Es un dato: no le da permisos ni cambia a quién le escribe.» El
nombre es `managerLabel()`; sin Manager configurado, «el Manager».

**Control.** Un `textarea` de guardado por campo (CMP-16), tres líneas de alto y crece con el texto
(`autoGrow`), `--fs-base`. Es **un párrafo** (spec §6.2): Enter no parte la línea (no hace nada; no
guarda) y un salto pegado se vuelve espacio. Placeholder: «Por ejemplo: la web pública y el panel
de clientes (login, pagos, exportaciones).»

| Estado | Qué se ve |
| --- | --- |
| Vacío | El placeholder y, debajo, «Sin descripción, ‹Ada› solo ve el nombre del proyecto.» (`--c-muted`) |
| Editando | «Guardar» (`.btn.sm`) aparece solo si el valor cambió, y a su lado el espacio en %: «Queda el 48 % del espacio», como Instrucciones (`instructionsRoom`, nunca «caracteres») **[R]** |
| Pasado el tope | «No entra: sobra un 4 %. Acortalo para guardar.» y «Guardar» deshabilitado con esa razón a la vista (STA-5) |
| Guardando | Campo y botón deshabilitados, el botón con `aria-busy` y su ancho (STA-13); «Guardando…» en `role="status"` |
| Guardado | «Guardado · ‹Ada› lo lee desde su próximo mensaje» en `--c-ok-muted`, `role="status"`; se va con el próximo cambio |
| Guardado con algo tapado | Si lo que devuelve el backend difiere de lo enviado (pasó por `redactSecrets`), el campo muestra lo guardado y el estado dice «Guardado · se ocultó algo que parecía un secreto» **[R]** |
| Error | El campo vuelve al valor guardado y el error va debajo, `role="alert"`, unido por `aria-describedby`, con la frase de `saveErrorText` («No se guardó la descripción: no hay conexión con el servidor. Volvé a intentar.»). 404: la página muestra su propio estado (proyecto archivado), como «Responsable» |
| Cargando | No tiene uno propio: lo trae la página (`stateBox`) |

![Escritorio: vacío, editando, guardando, guardado, error y guardado con un secreto tapado](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-purpose-states.png)

**La propuesta del responsable.** Solo si `purposeProposal` no es nulo, debajo del campo, una caja
`--c-surface` con borde, `role="group"` nombrada por su título:

- Título: «**Propuesta del responsable**» (`--fs-s` 600 `--c-text-2`). Sin nombre ni fecha: la
  columna no los guarda (§10, punto 4).
- El texto, entero, `--fs-base` `--c-text`, con `textContent`. Es texto de un agente que ya pasó por
  `redactSecrets` **[C, spec §6.2]**.
- Nota fija: «‹Ada› no la ve hasta que la uses.» Lo impone el backend: la propuesta nunca sale por
  una ruta del Manager **[C, spec §6.2]**.
- Tres `.btn.sm`, ninguno `.primary` (es un ajuste, no la acción de la página):
  - **«Usar»**: `PATCH {purpose: ‹propuesta›}`. El campo pasa a ese texto, la caja se va (el backend
    borra la propuesta al aceptar) y el estado dice «Guardado · usaste la propuesta».
  - **«Editar y usar»**: copia la propuesta al campo, pone el foco al final y aparece «Guardar». La
    caja queda hasta que se guarda: guardar cualquier texto la borra. Si salís sin guardar, no
    cambia nada.
  - **«Descartar»**: `PATCH {purposeProposal: null}`, sin confirmación (el responsable puede volver a
    proponer). La caja se va y el estado dice «Descartaste la propuesta».
  - Mientras corre una, las tres quedan deshabilitadas y la tocada con `aria-busy`. Error: debajo
    de la caja, `role="alert"`, y la caja se queda.
  - Con cambios sin guardar en el campo, «Usar» y «Editar y usar» los reemplazan: es una elección
    explícita y el texto está a la vista.
- **Teclado:** Tab campo → «Guardar» (si está) → «Usar» → «Editar y usar» → «Descartar».
- **Teléfono** (≤ 600 px): ayuda a `--fs-m`, campo a 16 px (no hace zoom), cinco líneas; las tres
  acciones de 44 px se reparten la fila y, si no entran, parten en dos.

![Teléfono 360 px: la misma sección](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/p-purpose.png)

**El aviso chico y Pendientes.** Por la decisión recomendada de la spec §15.1, **la propuesta no va a
Pendientes**, no cuenta en ningún número, no manda notificación y no usa ámbar: no espera una decisión
ni bloquea nada (STA-11: los números son solo para lo que te espera). El único aviso es el chip de
Acceso (§1.2) y la caja misma. **Si la persona decide que sí vaya a Pendientes**, sería un ítem de «Para
ver» (no de «Requiere tu decisión») con «Revisar ›» a esta sección, sin número propio; se diseña
entonces.

Lo que llega mientras estás en la página: la caja se actualiza en la próxima lectura del proyecto.
No sé si hoy llega un evento en vivo cuando un agente cambia una columna del proyecto **[H]**; no
hace falta para el piloto.

### 1.2 En Acceso del Manager (solo lectura)

![Escritorio: Acceso con la descripción, el chip y «sin responsable»](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-access.png)

En la tarjeta de cada proyecto marcado (la de los modos de 8C.1, ux-8c1 §4), debajo del nombre y
sangrada a su nivel:

- **La descripción aceptada**, entera, `--fs-m` `--c-text-2`, sin «…» (son 300 caracteres como
  mucho: tres o cuatro líneas).
- **Sin descripción:** «Sin descripción: ‹Ada› solo ve el nombre.» en `--c-muted` y «Escribirla ›»
  (CMP-2), que abre Ajustes del proyecto › General con el foco en el campo.
- **Con propuesta sin revisar:** `.chip` **neutro** «propuesta sin revisar» y «Revisar ›» al mismo
  lugar. Sin número, sin tono `warn`.
- **Sin responsable** (`hasLead = false`) y con un modo que encarga: «Sin responsable: ‹Ada› no le
  puede encargar nada. Elegirlo ›» en `--c-text-2` (no es un error ni te espera). Es la decisión
  técnica de la spec §15 que «la interfaz lo dice en Acceso».
- Un proyecto no marcado no muestra nada de esto.

Cambian dos textos de la sección (spec §6.1 y §12): la ayuda de «Proyectos» suma «Le escribe al
proyecto y su responsable decide quién lo hace.», y «Qué no puede hacer» suma «Escribirle a un agente
en particular: le escribe al proyecto.» y «Ganar permisos por la descripción de un proyecto: es un
dato.» Las dos las impone el backend (`to` rechazado; ninguna consulta de autorización lee
`purpose`) **[C, spec §12]**.

Teléfono: los enlaces sueltos («Revisar ›», «Escribirla ›») con 44 px; «Elegirlo ›» va dentro de la
frase y no.

![Teléfono: Acceso](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/p-access.png)

---

## 2. El borrador de ejecución en Pendientes (F1)

![Escritorio: Pendientes con el borrador bajo «Ada › Semana de producto»](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-inbox.png)

**Dónde.** Pendientes › «Requiere tu decisión» (en el teléfono, «Decidir»), como un grupo más,
ordenado por fecha con los demás. Encabezado con la forma de los de tema (`topicHead`): «**Ada** ›
‹título de la conversación›» y «Abrir conversación ›», que lleva a T en el bloque. Cuenta en el número
de Pendientes, en el de la fila de Ada y en el de «Requiere tu decisión» (spec §7: `drafts` entra en
`count` y `totals`).

**Qué es.** **El mismo componente** que en la conversación (ux-8c1 §3), no una variante:

| Parte | Texto | De dónde sale |
| --- | --- | --- |
| Marco y sello | Borde 2 px `--c-warn`, sello ✓, «**Decisión tuya**» | código |
| Subtítulo | «Autorizar una ejecución · **Plataforma web** › ‹título del asunto›»; sin hilo (asunto nuevo): «Autorizar una ejecución · **Plataforma web** · asunto nuevo» | `projectName`; el título, de un dato que pido (§10.1) |
| Qué autorizás | «Que Plataforma web haga lo que dice este texto.» | código + `projectName` |
| No incluye | «Aprobar su alcance: si el equipo abre un objetivo, lo aprobás vos en Plataforma web.» | código |
| Texto exacto | Rótulo «Texto exacto que saldrá»; el cuerpo entero, caja hundida, `--fs-base`, nunca plegado | `draft.body` |
| Marca de procedencia | Junto al rótulo, solo si aplica: «Incluye tu decisión, transmitida» (borde punteado) o «Incluye tu texto literal» (borde de acento) | `provenance` del borrador (§10.1) |
| Botones | «Autorizar y enviar» (`.btn.primary`) · «Descartar» (`.btn`) | — |
| Pie | «Lo autorizás vos y queda a tu nombre. Vence mañana a las 12:48.» | `expiresAt` |

- **«Qué autorizás» y «No incluye» son textos fijos por tipo de acto.** Hoy el único acto que se
  autoriza así es la ejecución; un acto nuevo trae sus dos textos en el mismo PR que lo crea.
- **No cambio «No incluye»** aunque ahora un borrador pueda continuar un asunto con un objetivo
  abierto. Sumar «ni ampliar lo ya aprobado» sería prometer algo que pide el encabezado del equipo
  (spec §10.2), no algo que imponga el backend. Lo que sí impone sigue siendo cierto: aprobar un
  alcance es una ruta tuya.
- **Nada del bloque lo escribe Ada**: ni su explicación ni «Mi lectura». Lo que ella dijo queda en la
  conversación, a un toque con «Abrir conversación ›».
- `role="region"` con el nombre de siempre: «Decisión tuya: autorizar una ejecución en Plataforma
  web». Pendientes ya es una lista de decisiones, así que acá **no** es `aria-live`.

**Estados.** Los de ux-8c1 §3, con dos reglas de Pendientes:

- **Ocupado:** `aria-busy` en el tocado, el otro deshabilitado.
- **Resuelto acá:** el bloque se reduce **en su lugar** a la línea de siempre («✓ Autorizaste la
  ejecución · Plataforma web · 12:51 · Ver en la conversación ›», «Descartaste la ejecución · App
  móvil») y queda hasta cerrar Pendientes, como una pregunta contestada (`answeredItem`). El foco
  pasa a esa línea.
- **Resuelto en otro lado, vencido o reemplazado:** el mismo evento lo saca de Pendientes (spec
  §13.1). Con Pendientes abierto no desaparece bajo el dedo: se reduce a «Se resolvió en la
  conversación» / «La ejecución para Plataforma web venció sin autorizar» / «Reemplazada por una
  nueva · Plataforma web» y se va al cerrar.
- **Rechazado al autorizar:** la razón en `--c-err-text` (`role="alert"`), sin «Autorizar y enviar»,
  con «Descartar». La tabla de razones de ux-8c1 §3 sigue; suman o cambian:

| Código | Razón |
| --- | --- |
| `conversation-archived`, con T archivada | «No se envió: archivaste esta conversación.» (como hoy) |
| `conversation-archived`, con T sin archivar (se archivó el asunto, spec §5.1) | «No se envió: el asunto se archivó en Plataforma web. Pedile a ‹Ada› que lo mande de nuevo.» La interfaz sabe si T está archivada; mejor un código propio (§10.2) |
| `manager-already-sent` | «No se envió: ya le mandaste un pedido a ese asunto desde este mensaje.» |
| `manager-thread-cap` | «No se envió: ese asunto ya recibió demasiados pedidos hoy. Probá mañana.» |
| `no-lead` | «No se envió: Plataforma web no tiene responsable. Elegilo en sus ajustes ›» **[H]**: que la confirmación lo devuelva |

**Teléfono.** Pendientes a pantalla completa, como hoy; el bloque a lo ancho, «Qué autorizás» y «No
incluye» en una columna, botones apilados de 44 px con «Autorizar y enviar» primero. El
encabezado del grupo parte en dos líneas: «Ada › ‹conversación›» y «Abrir conversación ›» (44 px).

![Teléfono: el borrador en Pendientes](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/p-inbox.png)

**En la conversación** el bloque es el mismo y suma el asunto al subtítulo. Con el borrador en
Pendientes, el «· 1 sin autorizar» del renglón de actividad (ux-8c1 §3) sigue.

---

## 3. «Ada respondió sin consultarte» (F2)

![Escritorio: la línea plegada entre dos mensajes de Ada, y la pregunta formal abajo](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-conv.png)

**Qué es.** Un encargo del Manager con `provenance = auto` (spec §4.2): Ada le contestó una aclaración
a un equipo desde el turno de una respuesta, sin un mensaje tuyo. Lo marca el backend; no depende de
lo que Ada declare ni de lo que escriba.

**Dónde.** Una **línea propia** en la conversación, en el orden de su hora de envío, **fuera** del
mensaje de Ada y antes del que ella escriba en ese turno para contártelo. Sale aunque Ada no diga
nada: la garantía es la línea, no su texto. No entra en el renglón ni en el pie de la actividad de su
mensaje (no se cuenta dos veces). En el panel ◔, la fila del asunto dice «‹Ada› le respondió sin
consultarte · 12:15». Y en el intercambio (nivel 4), su mensaje lleva la cuarta marca de procedencia,
«**Sin consultarte**» (borde de puntos), junto a las tres de la adenda §4.

**Plegada.** Un `button` de texto corrido (no flex: en 360 px parte como una frase), `--fs-s`, con un
trazo lateral de puntos de 3 px `--c-border-control` que la separa de los mensajes sin parecer uno:

> **Ada respondió sin consultarte** a Plataforma web · 12:15 ▾

- La frase en `--c-text` 600; el resto en `--c-text-2`; la hora y ▾ en `--c-muted`.
- La segunda seguida en el mismo asunto: «… a Plataforma web · **2.ª seguida** · 12:22 ▾».
- Con más de un asunto del mismo proyecto en la conversación, el título lo pone la etiqueta de asunto
  de arriba si cambia (§4.1); la línea no lo repite.
- **Sin ámbar**: no te espera nada. 36 px con puntero fino, 44 px táctil.
- Nombre accesible completo: «Ada respondió sin consultarte a Plataforma web, asunto ‹título›, a las
  12:15. Ver lo que le dijo». Su llegada se anuncia una vez en `aria-live="polite"` («Ada respondió
  sin consultarte a Plataforma web»): es rara (dos como mucho por mensaje tuyo y asunto) y es lo
  que la persona tiene que saber sin buscarlo.

**Abierta** (en el lugar, `aria-expanded`):

![Escritorio: abierta, con la pregunta del equipo, el texto exacto, la marca y cuántas le quedan](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-auto.png)

1. «**Plataforma web preguntó** · 12:09» y, en caja hundida, lo que preguntó el equipo: es la
   respuesta del pedido anterior de ese asunto (un dato que ya llega en los encargos de T) **[R]**.
2. «**Lo que le contestó ‹Ada›**» con la marca «Sin consultarte», y **el texto exacto que salió**,
   entero, caja hundida, `--fs-base`. Nunca resumido.
3. Texto fijo: «Es información de ‹Ada›, no una decisión tuya ni una aprobación: el equipo lo recibe
   marcado así.» Es lo que dice el encabezado del equipo (spec §10.2) y lo que impone el backend
   (una fila del Manager no pasa ninguna ruta de aprobación).
4. **El tope**, contado con los encargos `auto` del mismo mensaje tuyo y asunto:
   - tras la primera: «Puede contestarle 1 vez más sin vos en este asunto, hasta tu próximo mensaje.»
   - tras la segunda: «Ya le contestó 2 veces seguidas sin vos: la próxima duda del equipo te la trae a vos.»
   Los dos son ciertos por construcción (`manager-auto-cap` en el INSERT; un mensaje tuyo reinicia
   la cuenta) **[C, spec §4.2]**.
5. El estado de ese envío con las palabras de siempre (en cola, trabajando, respondió · 12:31, falló
   + nota) y «Cancelar» solo en cola, como cualquier encargo.
6. «Ver el asunto entero ›» (abre el intercambio en el panel o, en el teléfono, su pantalla) y
   «Detalle técnico ▸» plegado (agente, tema, id), como en 8C.1.

![Teléfono: la segunda seguida, abierta](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/p-auto.png)

**Teclado:** Tab a la línea; Enter o Espacio la abren y cierran; Tab sigue por «Cancelar», «Ver el
asunto entero», «Detalle técnico». **Bordes:** en una conversación privada o un mensaje «Solo con
Ada» no hay envíos autónomos, así que no hay línea. Una ejecución desde un turno autónomo no es esto:
es un borrador y se ve como «Decisión tuya» (spec §4.2).

---

## 4. Tema por asunto: ajustes a la adenda §2 (F2)

### 4.1 La etiqueta de asunto, solo de un dato

**Igual que en la adenda:** arriba del mensaje de Ada, en `--fs-s`, «‹título› · ‹proyecto›», solo cuando
cambia de asunto respecto del mensaje anterior. **Se precisa de dónde sale** (condición 2):

- De `encargos[].thread.title` de los encargos que van al pie de ese mensaje, o del hilo de la
  pregunta o el borrador que sigue. Con encargos a **dos o más** asuntos en el mismo mensaje, **no
  hay etiqueta**: el pie los lista. Un mensaje en el que Ada solo conversa no lleva etiqueta.
- El título es el del tema, tal cual, también si la persona lo renombró en el proyecto. **No se
  recorta**: se parte en líneas.

**Cambia respecto del prototipo.** El prototipo usaba nombres cortos y limpios («Login con
passkeys»). El título real es la **primera línea del pedido de Ada** (`originTitle`, spec §3.4): «¿Cuándo
sale el exportador de pagos?», «Login con passkeys: fecha y qué falta». Así se ve en el prototipo
nuevo. Se lee, pero como pregunta, y puede ser larga. Pido una línea de protocolo (§10.5) para que la
primera línea de un asunto nuevo funcione como título; la interfaz no lo inventa ni lo resume.

### 4.2 La pista «Va a ‹asunto›» y el selector

**Igual:** sobre el compositor, calculada por la interfaz sin modelo, sin guardarse ni enviarse
(spec §8.2). **Se precisa:**

- **De qué sale:** de `threads` de T; el de `lastAt` más reciente. Sin hilos, no hay pista (una
  conversación sin delegar no muestra nada). Mientras `threads` no llegó, tampoco: nunca una pista
  falsa.
- **Texto:** «Va a **‹título›** · ‹proyecto› ▾», en una línea; el título se corta con «…» y va entero
  en el nombre accesible y en `title`. Es el único lugar donde se corta: el compositor no puede
  crecer por esto.
- **Lo que no promete.** Sin elección es una predicción: a dónde fue, lo dice después la etiqueta de
  la respuesta (§4.1) **[H]**: la adenda lo aceptó así y lo dejo.
- **Elegir a mano** (toque o Enter en la pista) abre «¿A qué va tu próximo mensaje?»: en escritorio,
  un menú anclado arriba de la pista (DEC-12), no un modal; en el teléfono, una hoja desde abajo con
  filas de 52 px. Es un `radiogroup` (flechas mueven, Enter o Espacio eligen y cierran, Escape cierra
  sin cambiar):
  - «**Que lo deduzca Ada**» (marcado por defecto) · «Ahora sería: ‹título›».
  - Los asuntos de `threads`, por proyecto, con la palabra de su `state`: «trabajando», «te espera
    una pregunta» (`--c-warn` 600: es lo único que te espera), «respondió · 11:58», «falló».
  - «**Un asunto nuevo**» · «Ada abre otro con el proyecto que corresponda».
  - «**Solo con Ada**» · «este mensaje no sale a ningún equipo». Es garantía: el backend rechaza todo
    envío bajo ese mensaje **[C, spec §8.2]**.
- **Elegido**, la pista cambia de forma (borde y fondo de acento) y dice «Elegiste **‹título›** ×» o
  «**Solo con Ada** · este mensaje ×»; × vuelve a «Que lo deduzca Ada». **Vale solo para el próximo
  mensaje**: al enviarlo, vuelve sola a la deducción.
- El selector lista los asuntos **de esta conversación**. Los de otra conversación no (Ada los
  retoma con `--asunto` si la persona se lo pide; spec §13.1).
- **Error al enviar** con la elección (el asunto se archivó entretanto): el borrador se queda y
  debajo del compositor «No se envió: ese asunto se archivó. Elegí otro o dejá que lo deduzca Ada.»
  (STA-10).

### 4.3 Cuando el backend devuelve la lista corta

![Escritorio: Ada pregunta a cuál de los dos; el selector abierto con los mismos asuntos](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/d-which.png)

`manager-which-thread` (spec §3.2) vuelve **a Ada**, no a la interfaz. Lo que la persona ve:

- **Nada enviado, a la vista:** ni renglón de actividad ni pie, porque no hay encargo. Eso es el dato
  que garantiza que no salió nada.
- **Ada pregunta con sus palabras** («¿Lo digo por el exportador o por el login con passkeys?»). Es
  conversación, no un control.
- **Elegir con datos es el selector**: lista los mismos asuntos que la lista corta (los vivos de T),
  con su estado. La persona puede contestar escribiendo o elegir y escribir.
- **Cambia respecto del documento base (§7, D4):** se quitan las respuestas rápidas («Plataforma web ·
  exportador», «A los dos») para elegir asunto. Las escribía el modelo; el selector ya hace lo mismo
  con datos.

![Teléfono: la hoja del selector](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/p-pick.png)

**La lista por asunto.** Lo que la spec §12 retira («la lista de encargos por mensaje donde pasa a
ser por asunto») afecta al panel ◔, que ya era por asunto en la adenda (E1), y a las filas del
renglón abierto de la actividad, que pasan a «‹Proyecto› › ‹asunto› · tipo · estado · hora». El
renglón plegado y el pie siguen por mensaje: dicen qué pasó con **este** pedido.

---

## 5. La pregunta formal en la conversación: ajuste (F1)

![Teléfono: la pregunta formal como bloque, con sus opciones](https://raw.githubusercontent.com/gatof81/shared-terminal/3c80e8d88c0826bf89895046520ba457044a5ce0/ux-continuidad/p-conv.png)

**Qué cambia respecto del prototipo:**

| Prototipo (adenda T2, base §4) | Ahora |
| --- | --- |
| «Pregunta del equipo» en un recuadro neutro **dentro del mensaje de Ada**, «Contestala escribiendo» | Un bloque **propio**, «Decisión tuya», fuera del mensaje de Ada. Escribirle a Ada **no** la contesta: Ada no puede (403) **[C, spec §7]** |
| Dos formas (pregunta informativa / decisión) | **Una**: toda `agent_questions` abierta es una decisión tuya, se contesta con sus controles. Una duda que el equipo deja en su texto final (sin tarjeta) la trae Ada con sus palabras, o la contesta sola (§3) |
| El bloque del GO «lleva al chat de `@ops`» | **No se muestra**: el GO de un deploy no está en T ni en Pendientes (spec §7) |

**Forma.** El marco de «Decisión tuya» (borde ámbar, sello, palabra) con el sello «?» en lugar de ✓,
y adentro **el componente de la pregunta que ya existe** (`acpQuestionCard`: opciones, «Otra respuesta
o nota (opcional)», «Responder», «Omitir»). No es un componente nuevo:

- Subtítulo: «Pregunta de **‹Proyecto›** · 12:40» (dato). El `@agente` queda en «Detalle técnico».
- Rótulo: «Lo que escribió el equipo, sin cambios», y el texto tal cual.
- Pie fijo: «Es la misma pregunta que está en ‹Proyecto› y en Pendientes: contestarla acá la cierra en
  los tres lugares. ‹Ada› no puede contestarla.» Las dos cosas las impone el backend (misma fila;
  ruta solo de la cookie).
- La etiqueta de asunto arriba, si cambia (§4.1).
- **Dónde:** en el orden de su hora, en T, si su mensaje está en un hilo con un pedido que vuelve a T
  (`encargos.questions`).

**Estados:** contestada (acá o en otro lado) → la línea «✓ Contestada · ‹Proyecto› · 12:44 · Ver
respuesta ▾»; retirada por el agente → el texto que ya usa la tarjeta; huérfana (`orphaned`) → «Esta
pregunta ya no se puede contestar: el equipo dejó de esperarla. Ver en ‹Proyecto› ›», sin controles
(límite de la spec §7).

**El renglón de actividad** con una pregunta abierta sigue diciendo «· 1 espera tu decisión»
(ux-8c1 §1), ahora por asunto (spec §5.3). Lo que cambia es su enlace: «Responder en App móvil ›» pasa
a **«Responder acá ↓»**, que lleva al bloque en la conversación.

**Tres lugares, una fila:** el tema del proyecto (como hoy), Pendientes (como hoy) y T (nuevo), con el
mismo componente. Teléfono: opciones y botones de 44 px, «Responder» a lo ancho.

---

## 6. Las procedencias, lado a lado (F2)

![Escritorio: el intercambio de un asunto con las cuatro marcas](https://raw.githubusercontent.com/gatof81/shared-terminal/059d5e2679a9910c7c12f144712b6b213d8162c3/ux-continuidad/d-traza.png)

Extiende la adenda §4 con la cuarta clase. **Cada mensaje que salió a un equipo lleva una sola marca**,
de `provenance` (un dato que pone el backend), nunca del texto de Ada:

| Quién habla | En la conversación (nivel 1) | En el intercambio (nivel 4) |
| --- | --- | --- |
| **La persona** | Su burbuja, como siempre. No viaja a nadie si Ada no la cita | No aparece como mensaje al equipo; sí la frase que motivó cada intercambio («1 · 12:02 · preguntaste cuándo sale») |
| **Ada, redactado por ella** (`NULL`) | Pie «Le escribió a **Plataforma web** · 12:02 ▾» | «Redactado por Ada»: borde lleno, neutro |
| **Ada transmite tu decisión** (`decision`) | Pie «Le pasó **tu decisión** a Plataforma web · 12:11 ▾» | «Tu decisión, transmitida»: borde de rayas. Debajo, fijo: «Transmite una decisión tuya. No aprueba un alcance ni da un GO.» |
| **Ada transmite tus palabras** (`literal`) | Pie «Le pasó **tus palabras** a Plataforma web · 12:44 ▾» | «Tu texto literal»: borde y texto de acento. El bloque fijo que agrega el backend («Texto de la persona, transmitido a su pedido: «…»») se ve tal cual. Debajo: «Tus palabras, tal cual. No aprueban un alcance ni dan un GO.» |
| **Ada sin consultarte** (`auto`) | **Su línea propia** (§3), no un pie | «Sin consultarte»: borde de puntos, más grueso. Debajo: «Es información de Ada, no una decisión tuya ni una aprobación. 1.ª de 2 seguidas.» |

- **Por qué es inequívoco.** Forma y palabra distintas en las cuatro (no solo color, COL-3); en la
  conversación, la autónoma es la única que aparece **sin** un mensaje tuyo arriba y con una línea
  propia. Ninguna tiene marco ámbar, sello ni botones: eso es solo de «Decisión tuya», lo único que
  acciona una aprobación.
- **El pie cambia de voz** respecto de la adenda («Le pasé tu decisión», en primera persona de Ada):
  pasa a la tercera persona de ux-8c1 §2 («Le escribió a», «Le pasó tu decisión a»), porque es la
  interfaz la que habla, desde un dato. Con clases mezcladas en un mismo pie, manda la más fuerte
  (`literal` > `decision` > redactado).
- «reenviado» (un `--again`) sigue como en la adenda: solo en el nivel 4.
- **El panel por asunto** es el de la adenda (E1): «Te espera» arriba (preguntas y borradores, con su
  número), después los asuntos por proyecto con la palabra de `threads[].state` y su `lastAt`
  («respondió · 12:31», «sin novedades hace 5 días»), y «Ver ›» al intercambio. Sale entero de
  `threads` y `questions`; nada lo resume un modelo.

## 7. Conversación privada y «Solo con Ada» (F3)

![Escritorio: conversación privada con un mensaje «Solo con Ada» de antes](https://raw.githubusercontent.com/gatof81/shared-terminal/059d5e2679a9910c7c12f144712b6b213d8162c3/ux-continuidad/d-private.png)

La adenda §3 sigue, con el cambio de la spec §15.2: **la marca la pone y la quita solo la persona**.
Ada no tiene botón ni atajo: si se lo pedís, te dice dónde está.

**Poner y quitar.** «⋯» del encabezado → «**Hacer privada**» / «**Dejar de ser privada**».

- Poner: sin confirmación (es el sentido seguro). Deja en el hilo la línea de sistema «Marcaste la
  conversación privada · 15:40», de `private_at`.
- Quitar: confirmación simple (CMP-14), con texto honesto: «¿Dejar de ser privada? Desde tu próximo
  mensaje, Ada puede volver a escribirles a los equipos desde acá, y puede usar lo que conversaron.»
  Botones «Dejar de ser privada» · «Cancelar». Deja «Dejó de ser privada · 16:05». **No** dice que lo
  anterior queda a salvo: Ada lee toda la conversación, y eso no lo impide ningún dato.
- Error al guardar: toast con «Reintentar» (el resultado no está a la vista) y la marca no cambia.
- Con la credencial de Ada la ruta da 403; la interfaz no tiene nada que mostrar de eso.

**Dónde se ve la marca** (dos lugares quietos, nada por mensaje):

- **Encabezado:** chip «Privada» con borde de rayas (`--c-text`, no ámbar). En el teléfono va en la
  línea de abajo del título («con Ada · Privada») para no cortarlo. Su `title` y nombre accesible:
  «Privada desde las 15:40 · nada salió desde entonces».
- **Compositor:** la pista pasa a «**Solo con Ada** · conversación privada», quieta: no abre el
  selector, porque no hay a dónde elegir.

**«Nada salió» sale de un dato**: los encargos de T con fecha posterior a `private_at`. Si hay uno —
un borrador escrito antes de la marca y autorizado después, que la spec §8.1 permite— el texto no
miente: «Privada desde las 15:40 · salió 1 ejecución que autorizaste». Lo que ya estaba en curso al
marcarla sigue y su respuesta vuelve (spec §13.1): se ve en su renglón, como siempre.

**«Solo con Ada» en un mensaje** (`thread_choice = none`, elegido en el selector, §4.2): debajo de la
burbuja de la persona, alineado a la derecha, el mismo chip de rayas «Solo con Ada». Es garantía de
ese mensaje: el backend rechaza todo lo que salga bajo él. Queda también al recargar (se guarda).

**Lo que no es garantía y no se dibuja como tal:** una idea que la persona pide no compartir en una
conversación sin marca. Es comportamiento de Ada: sin chip, sin «nada salió» (adenda §3).

![Teléfono: privada, con «Privada» bajo el título](https://raw.githubusercontent.com/gatof81/shared-terminal/059d5e2679a9910c7c12f144712b6b213d8162c3/ux-continuidad/p-private.png)

## 8. Perfil (F5)

Alcanza con la adenda §5. Tres precisiones contra la spec §9:

1. **«Quién es»**: `textarea` de guardado por campo, antes de «Instrucciones», con el espacio en % de
   Instrucciones (600 bytes, nunca dicho en bytes). Placeholder: «Por ejemplo: una colega curiosa y
   franca, con humor seco.» Ayuda: «Cómo es con vos. No le da permisos.»
2. **«Te cuestiona»**: segmentado de tres (Poco · Con motivo · Mucho), el mismo control que Detalle,
   con las líneas de `instrucciones-manager.md` §5 como ayuda de cada opción.
3. **«Iniciativa»** gana una tercera opción, «Se adelanta», con la ayuda «Suma ideas y alternativas
   sin que se las pidas. No encarga nada que no le pidas.» **No** «nunca actúa sin que se lo pidas»
   (como decía la adenda): desde este paso puede contestarle a un equipo sin vos (§3), y eso sería
   falso. Lo que sí impone el backend es que no abre un encargo sin un mensaje tuyo.

«Estilo» se va sin aviso ni transición. «Así te contestaría» y «Su criterio / Sus permisos» son de la
adenda, no de la spec §9: quedan fuera de F5 salvo que `@architect` los sume. Si entra uno, que sea
«Sus permisos», que es estático y dice algo que el backend impone.

---

## 9. Las tres condiciones (spec §11, `reconciliacion.md` §5.6), pantalla por pantalla

1. **Lo que dice un control de autorización sale del código o de un dato.**
2. **La etiqueta de asunto, solo de un dato.**
3. **Lo privado se muestra como garantía solo donde el backend lo impone** (`private_at`,
   `thread_choice = none`).

| Pantalla | 1 | 2 | 3 |
| --- | --- | --- | --- |
| D1–D2 «Para qué es» | ✔ No es un control de autorización. Lo que afirma («no le da permisos», «no la ve hasta que la uses») lo impone el backend (§6.2) | — | — |
| D3 Acceso | ✔ Descripción y chip: datos. «Sin responsable» sale de `hasLead`. Las dos líneas nuevas de «Qué no puede hacer» tienen barrera (§12) | — | — |
| D4 Pendientes | ✔ Marco, «Qué autorizás», «No incluye» y pie: código; proyecto, asunto, texto, marca y vencimiento: datos. Nada de Ada | ✔ El asunto del subtítulo sale del hilo del borrador; sin dato, «asunto nuevo» | — |
| D5 Conversación | ✔ La pregunta: marco y pie de código, texto del equipo sin cambios, controles de la tarjeta | ✔ Etiquetas de `thread.title`; ninguna de un mensaje que solo conversa | ✔ No muestra «privada» |
| D6 Sin consultarte | ✔ La línea sale de `provenance = auto`, no del texto de Ada; «no es una decisión tuya» y el tope los impone el backend | ✔ El proyecto, del encargo | ✔ En T privada o «Solo con Ada» no hay línea porque no hay envío |
| D7 Lista corta y selector | ✔ El selector no autoriza; elige el hilo del mensaje (`thread_choice`) | ✔ Los asuntos del selector salen de `threads`; la pregunta de Ada es conversación, no etiqueta | ✔ «Solo con Ada» se muestra como garantía porque `none` la impone. Ninguna otra opción la promete |
| D8 Procedencias | ✔ Cada marca sale de `provenance`; las líneas fijas de debajo son código | ✔ El título del panel, de `thread.title` | — |
| D9 Privada | ✔ «Nada salió» se cuenta con los encargos desde `private_at` y dice la excepción | — | ✔ El chip y la pista solo con `private_at`; «Solo con Ada» solo con `thread_choice = none`. Una idea privada sin marca no muestra nada |
| Perfil | ✔ «No le da permisos» y «No encarga nada que no le pidas»: barreras de §12 | — | — |

**Donde no se cumplía, lo corrijo:** la adenda decía «Ada (o ella misma) marca la conversación
privada» y ponía «nada salió» en un pie del mensaje de Ada; con la spec §15.2 la marca es solo de la
persona, y «nada salió» va en el encabezado, contado con datos (§7).

---

## 10. Lo que pido a `@architect` (datos chicos; no cambian la migración)

1. **`POST /inbox` → `drafts[]`**: además de lo de `DraftView`, el título del hilo (`thread: {title} |
   null`), el título y el id de T, y `provenance`. Sin el título, el subtítulo dice solo el proyecto.
2. **Un código propio cuando se archivó el asunto** al confirmar (p. ej. `thread-archived`), distinto
   de `conversation-archived`. Sin él, la interfaz distingue por el estado de T (§2).
3. **`encargos.questions[]`**: el título del hilo y el nombre del proyecto, y la hora de respuesta
   para la línea de cerrada.
4. **La propuesta no guarda autor ni fecha.** Lo acepto: la caja dice «del responsable». Si el
   responsable cambia después de proponer, el rótulo puede quedar impreciso; no pido columna.
5. **Protocolo (R1):** que la primera línea de un pedido que abre un asunto sirva de título (corta,
   sin saludo), porque es lo que la persona ve como etiqueta, pista y selector (§4.1).

Todo lo demás sale de campos de la spec §11: `thread {id,title}`, `provenance`, `continues`,
`threads[].state|lastAt`, `questions`, `private`, `purpose`, `purposeProposal`, `hasLead`,
`identity`, `challenge`, `initiative`.

## 11. Qué reviso en F1–F5

Capturas de escritorio y teléfono de cada pantalla con los mismos estados; teclado (Tab y Enter en la
línea autónoma, flechas en el selector, Escape); 320 px sin nada recortado salvo la pista; lector de
pantalla en la línea autónoma y en los bloques. El iPhone real lo valida la persona.

## 12. Qué no se verificó

- **Nada de esto se vio en la app**: no hay backend ni interfaz de la continuidad. Las capturas son del
  prototipo estático en Chromium de escritorio (1280×800 y 360×800), no de WebKit ni de un iPhone.
- No probé 320 px ni «Tamaño del texto» al 125 % en el prototipo.
- Lo que la spec marca **[C]** lo tomé de ella; del código de `main` leí solo Ajustes del proyecto,
  «Responsable», Acceso, Pendientes, la tarjeta de pregunta y el Perfil.
- La interfaz de 8C.1 (PR #1594) sigue abierta: los modos por proyecto y el bloque «Decisión tuya» se
  dibujan como los fija ux-8c1, no como quedaron en ese PR.
- Si hoy llega un evento en vivo cuando cambia una columna de un proyecto (§1.1) **[H]**.

— `@designer` (Shared Terminal)
