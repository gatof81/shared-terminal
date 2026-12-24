# 8B.1-a · U — Detalle de interfaz: Perfil en Ajustes y Memoria

Adenda a [`ux-identidad.md`](./ux-identidad.md) para la tarea #1359 (historia #1351), ajustada a la
especificación [`spec-8b1a.md`](./spec-8b1a.md) §4 (llega a la rama con #1352), con sus enmiendas del 2026-12-23 (2, 3 y 4, del plan de pruebas de `@qa`, PR #1375). Es **más chica** que aquella propuesta: no hay cuatro
páginas ni alta en tres pasos. **Perfil** es la primera sección de la página **Ajustes** que ya existe;
**Memoria** suma fecha, origen, índice y «Borrar». Datos ficticios: el Manager se llama «Ada».

**Prototipo:** [`prototipo-8b1a.html`](./prototipo-8b1a.html) (mismos tokens y hoja que
`prototipo-identidad.html`). Pantallas: `#d-ajustes`/`#p-ajustes`, `#d-ofrece`/`#p-ofrece`,
`#d-memoria`/`#p-memoria`, `#d-reinicio`, `#d-hilo`/`#p-hilo`. Lo que no cambia se marca «como hoy».

Marcas: **[M]** visto renderizado · **[C]** verificado en el código · **[R]** recomendación · **[H]** a
confirmar. IDs de regla: los de `DESIGN.md`.

---

## 1. Ajustes: el orden de la página

`settingsSections()` (`frontend/src/managerPages.ts:210`) pasa a ser, de arriba abajo [R]:

1. **«¿Lo llamamos …?»** (solo si corresponde, §1.3).
2. **Perfil** (nueva, §1.1).
3. Proyectos que puede leer — como hoy.
4. Modelo y esfuerzo — como hoy.
5. Su sesión — como hoy, más **«Nombre interno: `@manager`»** (único lugar donde se ve el identificador).
6. Pantalla inicial — como hoy.

- **Título de página:** «Ajustes de ‹nombre›» en escritorio; en el teléfono «Ajustes» con el nombre en la
  segunda línea (como hoy `subEl`, `managerPages.ts:78`). Con el nombre por defecto se lee «Ajustes de
  Manager»: se acepta, para no tener textos con artículo ligado al nombre.
- La grilla de páginas del rail sigue siendo **Memoria · Ajustes** (dos, como hoy).
- Una sola columna de hasta `44rem`, la receta de Ajustes del proyecto (CMP-16): etiqueta arriba de cada
  campo, ayudas a `--fs-s` en `--c-muted`.

### 1.1 Sección «Perfil» — campos, controles y textos

Escritorio [M] `#d-ajustes` · teléfono [M] `#p-ajustes` (también a 360 px sin desborde).
Separación entre campos: `--s-4`; dentro de un campo, `--s-1`.

| Campo | Control | Texto exacto |
|---|---|---|
| **Nombre** | `input` (CMP-3) con el avatar mediano a la izquierda, que se actualiza mientras escribís (vista previa, no guarda) | Ayuda: «Cómo lo ves en Shared Terminal y cómo se presenta. Cambiarlo no borra su memoria ni sus conversaciones.» |
| **Color** | `role="radiogroup"` de seis círculos con la inicial; flechas mueven, Espacio elige | Debajo, el nombre del color elegido («Violeta»), que también es el `aria-label` de cada círculo (§2) |
| **Estilo** | tres tarjetas-radio (`role="radiogroup"`) con su frase de ejemplo; en el teléfono, apiladas y **con la frase** (la frase es lo que se elige) | §1.2 |
| *(promesa)* | texto fijo debajo de Estilo, con una regla izquierda de 2 px `--c-border-control`; no es un control | «Con cualquier estilo, sus reglas le piden separar lo que sabe de lo que deduce y decirte cuando algo no cierra. La primera línea de una respuesta puede ser una deducción sin marcar: el detalle y la procedencia están debajo.» |
| **Detalle** | segmentado CMP-9 (reusar `.acp-inbox-tabs` como dice CMP-9, con `aria-pressed`) | Ayuda según el elegido: Breve «Lo esencial, en pocas líneas.» · Normal «Lo importante y por qué.» · Completo «Todo lo que encontró, con sus fuentes.» |
| **Iniciativa** | segmentado en escritorio; **radios de 44 px** en el teléfono (los dos rótulos no entran a 360 px, CMP-9) | «Solo lo que pregunto» · «Sugiere qué mirar». Ayuda según el elegido: «No suma opiniones salvo que se las pidas.» / «Al final de un informe puede sumar «Mi lectura»: una sola idea, marcada como opinión.» |
| **Instrucciones** | `textarea` (CMP-3, no el editor CMP-22: es un campo, no un archivo), 5 líneas, crece hasta 40 % del alto y después hace scroll | Espacio restante + ayuda en una línea: «Queda el 92 % del espacio · Orientan cómo te habla; no le dan permisos.» Placeholder: «Por ejemplo: primero lo trabado; sin emojis.» |
| **Zona horaria** | texto; botón solo si el dispositivo está en otra (§1.1, «Zona horaria») | «Zona horaria: ‹zona guardada›. Te dice las horas en esa zona.» El nombre sale de `Intl.DateTimeFormat("es", { timeZoneName: "longGeneric" })` («hora de Argentina»); el identificador IANA va en el `title` |

**Guardado por campo, como CMP-16 [R].** Cada campo tiene su «Guardar», que aparece **solo cuando el valor
cambió**; nunca se guarda en `change` (las flechas recorren un radiogroup y guardarían cada paso). En el
nombre, Enter también guarda. Mientras guarda, campo y botón deshabilitados (STA-13). Al entrar:

- debajo del campo, en `--c-ok`: **«Guardado · rige desde su próximo mensaje»** (para todos los campos; el
  nombre y el color además cambian en la interfaz en el acto);
- se va con el próximo cambio de ese campo.

**Falla:** el campo vuelve al valor guardado y el error va debajo (`role="alert"` solo para la falla recién
ocurrida, `aria-describedby`), con `saveErrorText("su perfil", err)` (`frontend/src/acpModel.ts:1268`). Sin
toast.

**Espacio de instrucciones (enmienda 2 de la spec, R2):** el tope es **1 500 bytes** de UTF-8 (bajó de 2 048: con ese tope el costo por llamada pasaba el límite, medido por `@developer`), no caracteres
(una «ñ» o una tilde ocupan dos). La interfaz **no dice «bytes»** (TYP-7): muestra el espacio que queda, en
porcentaje y redondeado hacia abajo, contado con `new TextEncoder().encode(texto).length`, igual que el
backend.

| Situación | Texto |
|---|---|
| hasta el 90 % usado | «Queda el ‹p› % del espacio» en `--c-muted` |
| más del 90 % | «Queda poco espacio (‹p› %)» en `--c-muted` (sin color: no es una falla) |
| menos de un 1 % | «Queda menos del 1 % del espacio» |
| pasado el tope | «No entra: sobra un ‹q› % (redondeado hacia arriba). Acortalo para guardar.» en `--c-err-text`, campo con `aria-invalid` y «Guardar» deshabilitado |

Sin `maxlength` (un pegado largo se cortaría en silencio). El texto va unido al campo por
`aria-describedby`, sin región viva (se anunciaría con cada tecla).

**Zona horaria (enmienda 3, R3):** **no se guarda sola** al abrir. Va en el primer guardado del perfil (el
primer `PUT`, sea por «¿Lo llamamos …?» o por cualquier campo, lleva la zona del dispositivo). Después, si
la zona del dispositivo es otra que la guardada, la línea de Perfil pasa a ser:

> Tu zona guardada es hora de Argentina; este dispositivo está en hora de España. · **Usar hora de España**

«Usar ‹B›» es un botón (`.btn sm`, 44 px en el teléfono) que guarda la zona con las reglas de CMP-16 y
termina en «Guardado · rige desde su próximo mensaje». Mientras no lo toque, no cambia nada y la línea se
queda (es información, no un error: `--c-text-2`, sin color). Si las dos zonas tienen el mismo nombre
largo pero distinto identificador, se muestran los identificadores («America/Cordoba»,
«America/Argentina/Buenos_Aires»). Solo en Perfil: no hay aviso en otras pantallas.

### 1.2 Las tres frases de ejemplo del estilo

La misma situación en los tres (dos pendientes, uno urgente), para que se compare el tono y no el dato.
Sin género gramatical, sin emoji, sin opinión.

| Estilo | Frase |
|---|---|
| **Directo** | «Te esperan dos cosas. La urgente es #43: está parada hasta que respondas.» |
| **Cercano** | «Buen día. Hoy te esperan dos cosas; la más urgente es #43, que está esperando tu respuesta.» |
| **Formal** | «Hay dos asuntos pendientes. El prioritario es #43, que aguarda una respuesta.» |

«Formal» **no** pasa a «usted»: cambia el registro, no el tratamiento. Si la persona quiere «usted», lo
escribe en Instrucciones. (Para el texto fijo del protocolo, #1353: que la línea de `formal` lo diga.)

### 1.3 Nombre ya elegido: «¿Lo llamamos …?»

[M] `#d-ofrece`, `#p-ofrece`. Se muestra arriba de Perfil **solo** si no hay perfil guardado y el nombre de
la sesión del Manager no es «Manager» (spec §4).

- Franja (borde `--c-border`, fondo `--c-surface`), no diálogo: **«¿Lo llamamos «Ada»?»** en negrita y,
  seguido, «Es el nombre que le pusiste a su sesión al crearlo.» Acciones: **«Usar este nombre»**
  (`.primary`) y **«Dejar «Manager»»**. En el teléfono, los dos botones a lo ancho, 44 px.
- Las dos acciones guardan el perfil (`display_name` = el ofrecido, o «Manager»): al existir la fila, la
  franja no vuelve. Sin estado propio en el navegador.
- Si el nombre de la sesión no pasa la validación del nombre (§1.4), la franja no se muestra.

### 1.4 Errores del nombre

Debajo del campo, en `--c-err-text`, con `aria-invalid` (CMP-3). Los cuatro primeros se detectan en el
navegador antes de enviar; el resto los dice el backend con su código (spec-8b1a §2, PR #1377):
`bad-display-name`, `display-name-reserved` y `display-name-taken` (este trae `agent`, el agente con el que
choca).

| Caso | Código | Texto |
|---|---|---|
| vacío | `bad-display-name` | «Escribí un nombre.» |
| más de 32 | `bad-display-name` | «Hasta 32 caracteres (tiene 40).» |
| con `@` | `bad-display-name` | «Sin «@»: se confundiría con una mención.» |
| salto de línea o caracteres invisibles | `bad-display-name` | «Solo letras, números, espacios y signos, en una línea.» |
| `bad-display-name` del backend sin que el navegador lo haya visto (otra pestaña, una regla distinta) | `bad-display-name` | «Ese nombre no se puede usar: una línea, hasta 32 caracteres y sin «@».» |
| reservado (`owner`, `system`, `all`, `persona`, `vos`, `sistema`, `shared terminal`) | `display-name-reserved` | «‹Nombre› lo usa Shared Terminal. Elegí otro nombre.» |
| igual a otro agente | `display-name-taken` | «Ya tenés un agente que se llama así (@dev). Elegí otro nombre.» (el `@dev` sale de `agent`) |

### 1.5 Alta en «Sesión nueva»

Como hoy (`frontend/src/newSession.ts:290-335`), con dos cambios [R]:

- El campo visible al marcar «Crear mi Manager» se llama **«Nombre»**, viene con «Manager» seleccionado y
  su ayuda dice: «Cómo se va a llamar. Lo cambiás cuando quieras en Ajustes.»
- No hay «Nombre interno» ni otro campo: el nombre de la sesión lo resuelve el backend.

### 1.6 Estados de la página

| Estado | Qué se ve |
|---|---|
| Cargando el perfil | `stateBox("loading", "Cargando…")` en el lugar de la sección Perfil (como hoy el resto de Ajustes); el resto de la página no espera |
| Error al leer el perfil | `errorState("No se pudo leer su perfil", "Probá de nuevo en un momento.", reintentar)` en la sección; el resto de Ajustes sigue usable |
| Sin fila guardada | los valores por defecto de la spec §1, como si estuvieran guardados (sin aviso), más §1.3 si corresponde |
| Guardando / guardado / error al guardar | §1.1 (CMP-16) |

**Por qué guardado por campo y no un «Guardar» general:** es la receta que ya tienen los Ajustes de un
agente (CMP-16, `acpSettings.ts`) y el resto de los Ajustes del Manager (proyectos y modelo se guardan
solos); un botón general en una sola sección de la página mezclaría dos modelos en la misma pantalla y
dejaría cambios sin guardar al irse.

---

## 2. La paleta: seis tonos

Los tonos van en `hsl(h 45% 32%)` para el fondo del avatar (inicial blanca) y en
`hsl(h var(--agent-name-s) var(--agent-name-l))` para el nombre, como hoy. Ordenados como se muestran:

| Tono | `hue` | Fondo del avatar | Nombre | Inicial blanca sobre el avatar | Nombre sobre `--c-surface` | Nombre sobre `--c-bg` |
|---|---|---|---|---|---|---|
| **Rosa** (por defecto: el `agentHue("manager")` de hoy) | 341 | `#762d44` | `#dd88a3` | 9.41 | 6.70 | 7.33 |
| **Ocre** | 35 | `#76582d` | `#ddba88` | 6.56 | 9.39 | 10.27 |
| **Oliva** | 95 | `#4b762d` | `#abdd88` | 5.32 | 11.04 | 12.07 |
| **Verde** | 160 | `#2d765e` | `#88ddc1` | 5.41 | 10.81 | 11.82 |
| **Azul** | 210 | `#2d5276` | `#88b3dd` | 8.17 | 7.83 | 8.56 |
| **Violeta** | 265 | `#4b2d76` | `#ab88dd` | 10.83 | 6.04 | 6.60 |

Los hex son el resultado de las fórmulas, solo como referencia: en el código se guarda y se usa el `hue`
con `--acp-hue`, sin tokens nuevos. **Un solo tema:** la app no tiene tema claro (`tokens.css` no define
otro), así que no hay una segunda columna que medir.

- **Pasan el test de contraste:** `agentNameContrast.test.ts` ya exige ≥ 4.5:1 para el nombre en los 360
  tonos (el peor es 240), así que cualquier tono de la paleta lo cumple sin tocar el test. Calculé además la
  inicial blanca sobre el fondo del avatar (no la cubre ese test): todas ≥ 5.3:1. Cálculo con la misma
  fórmula del test, valores de `tokens.css` (`--c-surface #161b22`, `--c-bg #0d1117`). **[C]**
- Separación entre vecinos: 54°, 60°, 65°, 50°, 55° y 76°. Ninguno es rojo puro ni el verde de «hecho»
  (COL-6): el Rosa es el tono que la persona ya ve hoy.
- **Elegido:** anillo `outline: 2px solid var(--c-text)` con `outline-offset: 2px` (≥ 3:1 sobre el fondo,
  no depende del tono) y `aria-checked="true"`. Foco: el anillo de STA-4 por fuera.
- Círculos de 36 px en escritorio y **44 px en el teléfono** (MOB-4); seis de 44 px + separación entran en
  328 px.
- Si el `hue` guardado no es de la paleta (solo por API), ninguno aparece marcado y el avatar usa el
  guardado.
- **Inicial:** el primer grafema que sea letra o número (`Intl.Segmenter` + `\p{L}|\p{N}`), en mayúscula
  (`toLocaleUpperCase("es")`); si no hay ninguno, el primer grafema.

---

## 3. Memoria

Escritorio [M] `#d-memoria` · teléfono [M] `#p-memoria`.

**Texto de entrada** (reemplaza el de `managerPages.ts:429`): «Lo que recuerda entre conversaciones. Para
corregirlo, pedíselo; para que lo olvide, borralo.»

### 3.1 «Lo que recuerda de vos»

Reemplaza a «Preferencias y datos tuyos». Subtítulos por el `type` del encabezado del archivo:

| `type` | Subtítulo |
|---|---|
| `user` | «Quién sos» |
| `feedback` | «Cómo trabajás» |
| otro o ninguno | «Otros recuerdos» |

Un subtítulo sin recuerdos no se dibuja. Subtítulo a `--fs-m`, 600, `--c-text-2` (no versalitas, P-15).

**Cada recuerdo, en dos líneas**, con la **misma fila** que «Lo que anotó» (`.mp-note-row`/`.mp-note-sub`):

- **Línea 1:** el texto (`memoryLineText`, como hoy). La marca de permisos (DEC-39) sigue igual.
- **Línea 2,** `--fs-s` `--c-muted`, partes unidas por « · »:
  - **fecha:** «guardado el 18-12» (`modified` del encabezado; si falta, `mtime`). Con año si no es el actual:
    «guardado el 18-12-2025».
  - **origen:** «en «Cómo prefiero los resúmenes» ›» como enlace a esa conversación; **«sin origen»** si no se
    resolvió (sin `originSessionId`, o la conversación ya no existe).
  - **«no está en el índice»** si el nombre del archivo no aparece en el índice: no lo lee al empezar una
    conversación (§3.2).
- **Acciones:** «Corregir…» (como hoy) y **«Borrar»**. En el teléfono bajan a su propia línea, con 44 px de
  alto cada una.

### 3.2 El índice

Al final de «Lo que recuerda de vos», un disclosure **cerrado por defecto**: «Índice que lee al empezar ·
3 líneas ▾» (`aria-expanded`). Abierto, el contenido en un bloque de solo lectura (`--c-bg`, borde
`--c-border-soft`, `--fs-s`, `pre-wrap`). Cada línea con la forma de Claude Code `- [Título](archivo.md) —
gancho` se muestra como **«Título — gancho»** (sin el nombre del archivo ni la sintaxis, TYP-7); la que no
tenga esa forma, tal cual. Siempre con `textContent`. Sin índice: «Todavía no tiene índice.»

### 3.3 Borrar un recuerdo — borrado diferido (decidido por `@architect`, #11651)

Sin diálogo (CMP-14 no confirma lo que se deshace en un toque) y sin ruta nueva de escritura en la memoria:
el `DELETE` se manda **después**, y mientras tanto «Deshacer» solo restaura la fila. **Regla de honestidad:
la fila dice «Borraste» solo cuando el backend confirmó el borrado.** Antes, dice que se va a borrar.

**1 · Pendiente** (al tocar «Borrar»), en el lugar de la fila:

> **Se borra en 10 s:** «No habla de trabajo los domingos».
> Acciones: Deshacer

- Texto en `--c-muted`; «Deshacer» va donde estaban «Corregir…» y «Borrar», con la misma forma (en el
  teléfono, su línea de 44 px). El foco pasa a «Deshacer».
- El número baja cada segundo, pero es `aria-hidden`; el nombre accesible de la fila es fijo («Se va a
  borrar en unos segundos: «…»»), para que el lector de pantalla no anuncie cada segundo.
- «Deshacer» cancela el temporizador y la fila vuelve tal cual; el foco, a su «Borrar».

**Cuándo sale el `DELETE`,** lo que pase primero:
- a los **10 s**;
- al **salir de Memoria** (cambio de ruta dentro de la app);
- al **ocultarse la página** — `visibilitychange` a `hidden` (cerrar la pestaña, cambiar de app, bloquear el
  teléfono) y, de respaldo, `pagehide` — con `fetch(…, { method: "DELETE", keepalive: true })`, que sobrevive
  al cierre. Es el evento que dispara de forma confiable en Safari de iOS; `beforeunload`/`unload` no.

Varios pendientes salen juntos en esos dos últimos casos. Un pedido con `keepalive` que el navegador no
llegó a mandar (sin red, el sistema mató la página) no se puede descartar del todo: por eso la fila
**nunca** dijo «Borraste» antes de la confirmación, y al volver a la página (`visibilitychange` a
`visible`) Memoria se vuelve a leer, así que la persona ve el estado real.

**2 · Borrado** (respuesta correcta del `DELETE`):

> **Borraste «No habla de trabajo los domingos».**
> Una conversación abierta puede seguir recordándolo hasta que reinicies el contexto.
> Acciones: Reiniciar contexto…

Sin «Deshacer» (ya no hay cómo). **«Reiniciar contexto…» (enmienda 4, condición de `@qa`)** abre la misma
confirmación que el botón de «Reiniciar la memoria» (`RESET_CONTEXT_TEXT`, sin texto nuevo); al cerrarla el
foco vuelve a ese enlace. Con varios borrados, cada nota lo ofrece; reiniciar una vez alcanza. La nota queda
mientras dure la página; al releer Memoria la fila ya no está.

**3 · Falló** (Manager respondiendo u otro error): la fila vuelve completa, con «Corregir…» y «Borrar», y
debajo en `--c-err-text`, con `role="alert"`:
- ocupado: «No se borró: ‹nombre› está respondiendo. Probá cuando termine.»
- otro: «No se borró: no hay conexión con el servidor. Volvé a intentar.» / «No se borró: el servidor
  respondió con un error. Volvé a intentar en unos segundos.»
- Si la persona ya salió de Memoria, el mismo texto va como toast (CMP-6), con «Ir a Memoria».
- Si el pedido salió al ocultarse la página, no hay a quién mostrarle la falla en ese momento: la relectura
  al volver muestra el recuerdo todavía ahí, como una línea más (sin mensaje).

### 3.4 «Lo que anotó» y los reinicios

Como hoy, con el nombre en lugar de «el Manager». **Confirmación de «Reiniciar memoria completa»**
(reemplaza `resetMemoryText`, `frontend/src/managerWords.ts:14`), [M] `#d-reinicio`:

> Se borra su memoria: los 4 recuerdos y su índice. Lo que anotó se archiva, con tus ideas y decisiones.
> Cada conversación empieza de nuevo desde su próximo mensaje.
>
> Quedan tus conversaciones y lo escrito en ellas, las transcripciones que guarda su sesión, los proyectos
> que puede leer, su perfil y las copias de seguridad. Lo que se borra acá puede seguir en esas
> transcripciones y copias.

Sin memoria nativa, la primera oración queda fuera (como hoy `nativeMemory`). «los 4 recuerdos»: el número
que se está viendo («1 recuerdo»). El resto del diálogo (escribir «reiniciar») como hoy.

### 3.5 Estados de Memoria

| Estado | Texto |
|---|---|
| Leyendo | `stateBox("loading", "Leyendo…")` (como hoy) |
| Error | «No se pudo leer su memoria» · «Probá de nuevo en un momento.» (como hoy) |
| Vacío | «Todavía no guardó nada en su memoria.» (como hoy); sin índice ni subtítulos |
| Borrado pendiente | «Se borra en ‹n› s» (§3.3, 1) |
| Borrado hecho | «Borraste…» con «Reiniciar contexto…» (§3.3, 2) |
| Borrado fallido | la fila vuelve con el motivo (§3.3, 3) |

**Fuera de 8B.1-a:** «¿sigue valiendo?» a los 90 días (estaba en `propuesta-8b1.md`, no en la spec
aprobada §4). Queda para 8B.1-b.

---

## 4. Identidad en las superficies y la marca «opinión»

### 4.1 Nombre y avatar

`MANAGER_LABEL` (`frontend/src/personalSpace.ts:20`, 20 usos) pasa a ser el nombre guardado y el avatar
usa la inicial (§2) con el `hue` guardado, en las superficies de spec §4. Además:

- **Textos con artículo:** hay 16 cadenas con «el/del/al Manager» en 9 archivos (`managerPages.ts`,
  `managerWords.ts`, `managerTopic.ts`, `managerProvenance.ts`, `acpModel.ts`, `projectRail.ts`,
  `projectsView.ts`, `acpConversation.ts`, `newSession.ts`). Pasan al nombre a secas: «Ada está
  respondiendo», «deducido por Ada», «Escribile a Ada…». `MANAGER_VOICE.who` (`managerPages.ts:229`) igual.
  Excepción: el alta, donde «Manager» es el rol («Crear mi Manager»).
- **Nombre largo** (32): una línea con elipsis en rail, barra lateral y cabeceras, entero en `title`; en
  Ajustes, entero.

### 4.2 `[opinión]` en el hilo

[M] `#d-hilo`, `#p-hilo`. Una etiqueta más en `managerProvenance.ts`, con las mismas reglas (solo como
prefijo literal de un ítem de lista):

- **Marca visible siempre:** «opinión», con la forma de `.mgr-mark` (la de «inferencia» o «no coincide»).
- **Procedencia al desplegar:** «— opinión de ‹nombre›, no un dato registrado».
- **No suma fuentes** ni cuenta como `[hecho]`.
- El título «Mi lectura» es texto del modelo: no se le da estilo propio ni regla izquierda (no se
  interpreta el texto). Para que la marca se dibuje, el protocolo (#1353) tiene que pedir el bloque **como
  lista** («- [opinión] …»); si no, `[opinión]` se ve como texto, que igual es honesto.

---

## 4bis. Textos, con su id para `managerWords.ts`

Los que llevan el nombre son funciones `(name) => …`; los demás, constantes.

| id | Texto |
|---|---|
| `PROFILE_TITLE` | «Perfil» |
| `NAME_HELP` | «Cómo lo ves en Shared Terminal y cómo se presenta. Cambiarlo no borra su memoria ni sus conversaciones.» |
| `nameError(code, agent?)` | los de §1.4, por código: `bad-display-name` (los cuatro del navegador y el genérico del backend), `display-name-reserved`, `display-name-taken` (con `agent`) |
| `COLOR_NAMES` | Rosa · Ocre · Oliva · Verde · Azul · Violeta |
| `STYLE_EXAMPLES` | las tres frases de §1.2 |
| `CRITICAL_PROMISE` | «Con cualquier estilo, sus reglas le piden separar lo que sabe de lo que deduce y decirte cuando algo no cierra. La primera línea de una respuesta puede ser una deducción sin marcar: el detalle y la procedencia están debajo.» |
| `DETAIL_HELP` | Breve «Lo esencial, en pocas líneas.» · Normal «Lo importante y por qué.» · Completo «Todo lo que encontró, con sus fuentes.» |
| `INITIATIVE_LABELS` | «Solo lo que pregunto» · «Sugiere qué mirar» |
| `INITIATIVE_HELP` | «No suma opiniones salvo que se las pidas.» · «Al final de un informe puede sumar «Mi lectura»: una sola idea, marcada como opinión.» |
| `instructionsRoom(bytes)` | «Queda el ‹p› % del espacio» · «Queda poco espacio (‹p› %)» · «Queda menos del 1 % del espacio» · «No entra: sobra un ‹q› %. Acortalo para guardar.» |
| `INSTRUCTIONS_HELP` | «Orientan cómo te habla; no le dan permisos.» |
| `INSTRUCTIONS_PLACEHOLDER` | «Por ejemplo: primero lo trabado; sin emojis.» |
| `timezoneLine(saved, device)` | igual: «Zona horaria: ‹saved›. Te dice las horas en esa zona.» · distinta: «Tu zona guardada es ‹saved›; este dispositivo está en ‹device›.» · botón «Usar ‹device›» |
| `PROFILE_SAVED` | «Guardado · rige desde su próximo mensaje» |
| `offerName(name)` | «¿Lo llamamos «‹name›»?» + «Es el nombre que le pusiste a su sesión al crearlo.» · «Usar este nombre» · «Dejar «Manager»» |
| `NEW_MANAGER_NAME_HELP` | «Cómo se va a llamar. Lo cambiás cuando quieras en Ajustes.» |
| `MEMORY_LEAD` | «Lo que recuerda entre conversaciones. Para corregirlo, pedíselo; para que lo olvide, borralo.» |
| `MEMORY_GROUPS` | «Lo que recuerda de vos» · «Quién sos» · «Cómo trabajás» · «Otros recuerdos» |
| `memorySub(date, origin, inIndex)` | «guardado el ‹dd-mm›» · «en «‹título›» ›» o «sin origen» · «no está en el índice» |
| `memoryIndexToggle(n)` | «Índice que lee al empezar · ‹n› línea(s)» · vacío: «Todavía no tiene índice.» |
| `memoryDeleting(text, n)` | «Se borra en ‹n› s: «‹text›».» · «Deshacer» · nombre accesible «Se va a borrar en unos segundos: «‹text›»» |
| `memoryDeleted(text)` | «Borraste «‹text›».» · «Una conversación abierta puede seguir recordándolo hasta que reinicies el contexto.» · «Reiniciar contexto…» |
| `memoryDeleteFailed(code, name)` | ocupado «No se borró: ‹name› está respondiendo. Probá cuando termine.» · sin red «No se borró: no hay conexión con el servidor. Volvé a intentar.» · 5xx «No se borró: el servidor respondió con un error. Volvé a intentar en unos segundos.» · toast fuera de Memoria: el mismo + «Ir a Memoria» |
| `resetMemoryText(native, n)` | §3.4 |
| marca y procedencia de `[opinión]` | «opinión» · «opinión de ‹name›, no un dato registrado» |

## 5. Teléfono y teclado

- Ajustes y Memoria: una columna, sin desborde a 390 y 360 px [M]. Todo control ≥ 44 px (MOB-4); inputs a
  16 px (CMP-3).
- **Teclado abierto [H], no inspeccionado:** al enfocar Nombre o Instrucciones, el campo y su «Guardar»
  tienen que quedar a la vista (`scrollIntoView({ block: "nearest" })` sobre el campo al enfocar, con
  `--app-vh`, MOB-1). Instrucciones crece hasta 40 % del alto visible y después hace scroll interno, para que
  «Guardar» no quede bajo el teclado.

## 6. Validación

| Punto | Estado |
|---|---|
| Prototipo a 1280×800, 390×844 y 360×780, sin desborde horizontal | **verificado** (Chromium) |
| Contraste de los seis tonos (nombre e inicial) | **verificado** por cálculo (§2) |
| Teclado abierto en Perfil (MOB-2) | **no inspeccionado** |
| Safari / iOS y teléfono real | **no inspeccionado** |
| Que la marca «opinión» aparezca con un modelo real | **no inspeccionado**: depende de #1353 y de la batería de #1357 |

**Para pedirle a la persona al final (con la candidata en su iPhone):** (1) abrir Ajustes, cambiar el nombre
y escribir instrucciones con el teclado abierto: que se vean el campo y «Guardar»; (2) elegir un color con
el pulgar; (3) en Memoria, «Borrar» y «Deshacer» en una línea, y «Borrar» seguido de bloquear el teléfono: al volver, el recuerdo no está; (4) leer una respuesta con «Mi lectura» y
decir si la marca se distingue de los hechos. Ni Chromium ni el WebKit de Playwright validan esto.

## 7. Para la revisión de los PRs 4 y 5 (#1355, #1356)

Lo que voy a mirar, además de `DESIGN.md`: los textos de este documento tal cual; guardado por campo según
CMP-16; radiogroups con flechas y nombre accesible; anillo del color elegido; 44 px en el teléfono;
`textContent` en el índice y los recuerdos; el nombre en todas las superficies de spec §4 y ningún «el
Manager» suelto; capturas nuevas en escritorio y teléfono.

— `@designer` (Shared Terminal)
