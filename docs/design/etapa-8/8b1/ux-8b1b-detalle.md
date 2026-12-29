# 8B.1-b · UX — Detalle de las cinco páginas, el borrador sin título y «Preguntarle a Ada sobre esto»

Detalle de interfaz de la tarea #1622 (historia #1620) para las piezas 1 a 3 de
[`spec-8b1b.md`](./spec-8b1b.md) (§2, §3 y §4). La pieza 5 (alta en tres pasos) quedó afuera por decisión
de la persona (#13850) y acá no se trata. La pieza 4 (purga) no tiene interfaz nueva fuera del texto de
confirmación, que ya fija la spec en §6. Parte de [`ux-8b1a-detalle.md`](./ux-8b1a-detalle.md): lo que
ese documento fijó para Perfil y Memoria sigue rigiendo, salvo lo que se diga acá. Datos ficticios: el
Manager se llama «Ada».

Marcas: **[M]** visto renderizado · **[C]** verificado en el código de `main` (`ee797ba4`) · **[R]**
recomendación · **[H]** a confirmar en la revisión del PR. IDs de regla: los de `DESIGN.md`.

---

## 1. Navegación: cinco páginas

### 1.1 La grilla de la columna

Hoy la columna del Manager muestra **Memoria · Avisos · Ajustes** en una fila de tres, sin íconos (con
íconos no entran a 288 px; `rail.css`, `.rail-pages.is-three`) [C]. Pasa a tener cinco [R]:

```
┌──────────┬──────────┬──────────┐
│  Perfil  │ Memoria  │  Avisos  │
├──────────┴────┬─────┴──────────┤
│    Acceso     │    Técnico     │
└───────────────┴────────────────┘
```

- **Dos filas, 3 + 2**, en una grilla de seis columnas: arriba cada celda ocupa dos columnas, abajo tres.
  Las dos filas llenan el ancho. Una 2×2 no alcanza y cinco en una fila cortan «Memoria» a 288 px.
- **Orden.** Arriba, lo de todos los días: quién es (Perfil), qué sabe (Memoria) y cuándo te habla
  (Avisos). Abajo, lo que se toca una vez: qué puede (Acceso) y cómo corre (Técnico). Es el orden de la
  spec, leído de izquierda a derecha y de arriba abajo, que también es el orden del Tab.
- **Sin íconos**, como hoy con tres: la clase pasa de `is-three` a `is-five`, con la misma regla
  (`justify-content: center`, ícono oculto). Se borran el ícono de engranaje del Manager (`fileIcon("gear")`,
  si nadie más lo usa) y la regla `is-three` (CSS sin dueño).
- Alto de celda: el de hoy, 40 px, y 44 px con `pointer: coarse` (MOB-4). La grilla queda **fuera del
  scroll**, como hoy, y crece una fila (≈ 44 px más). En el teléfono es la pantalla del Manager, y la lista
  de conversaciones sigue debajo.
- `nav` con `aria-label="Páginas de Ada"` y la página que se ve con `aria-current="page"`, como hoy.
- **Medido [M]** (Chromium, app real en el servidor de Vite con el mock del e2e y la grilla inyectada
  desde Playwright, sin cambios en `frontend/`): ninguna etiqueta se corta en los cuatro casos. Ancho de
  la etiqueta / ancho de la celda, en px:

  | Caso | Perfil | Memoria | Avisos | Acceso | Técnico |
  |---|---|---|---|---|---|
  | Escritorio, columna de 288, texto Normal | 30 / 88 | 50 / 88 | 40 / 88 | 44 / 133 | 46 / 134 |
  | Escritorio, texto Muy grande (la columna crece a 359) | 38 / 110 | 64 / 110 | 48 / 110 | 53 / 167 | 57 / 167 |
  | Teléfono 360, `pointer: coarse`, texto Normal | 30 / 109 | 50 / 109 | 40 / 109 | 44 / 166 | 46 / 166 |
  | Teléfono 360, `pointer: coarse`, texto Muy grande | 38 / 109 | 64 / 109 | 48 / 109 | 53 / 165 | 57 / 166 |

  La más justa es «Memoria» en el teléfono con texto Muy grande: 64 px en una celda de 109 (unos 90 px
  útiles, descontado el padding de `--s-2`). Alcanza sin pasar a dos líneas; la regla de la etiqueta
  (`nowrap` y «…») queda como está. Alto: 40 px en escritorio y 44 px con `pointer: coarse`, como hoy.

### 1.2 Rutas

| Página | Ruta | Antes |
|---|---|---|
| Perfil | `#/manager/profile` | sección de Ajustes |
| Memoria | `#/manager/memory` | igual |
| Avisos | `#/manager/notices` | igual |
| Acceso | `#/manager/access` | sección de Ajustes |
| Técnico | `#/manager/technical` | secciones de Ajustes |

`#/manager/settings` **se elimina** (spec §2): una dirección vieja cae en lo que hoy hace `parseManagerRoute`
con una ruta desconocida. No hay redirección.

**Enlaces que hoy van a Ajustes** [C] y adónde pasan:

| Dónde | Texto | Va a |
|---|---|---|
| `managerTopic.ts` `noProjectsNotice` (primer uso, página vacía) | «Elegí cuáles ›» | **Acceso** |
| `managerPages.ts` «¿Lo llamamos …?» (§1.3 de 8B.1-a) | — | **Perfil** (vive ahí) |
| Columna, celda «Ajustes» | — | desaparece |

En `acpConversation.ts:163` el comentario dice «its session opens from its Ajustes»: pasa a «Técnico».
Fuera del Manager, «Ir a Ajustes ›» de Pendientes (`acpInbox.ts:1554`) es el **Ajustes del proyecto** y no
cambia.

### 1.3 Título de cada página

Hoy es «‹Página› de ‹nombre›» en escritorio y la palabra sola en el teléfono, con el nombre en la segunda
línea [C]. Con «Técnico» y «Acceso» esa forma se lee mal («Técnico de Ada»). **Una sola forma en todos
los anchos** [R]:

- `h2`: la palabra de la página («Perfil», «Memoria», «Avisos», «Acceso», «Técnico»);
- segunda línea (`subEl`): el nombre («Ada»), como hoy en el teléfono;
- título del documento: «Técnico · Ada».

Así desaparece la rama `wide ? managerPageTitle : PAGE_WORD`. Avisos conserva su `noticesHead()`.

---

## 2. Perfil

Contenido: **`managerProfileSection.ts` tal cual** (nombre, color, estilo, la promesa, detalle, iniciativa,
instrucciones y zona horaria) y arriba **«¿Lo llamamos …?»** cuando corresponde. Todo lo de
`ux-8b1a-detalle.md` §1.1–§1.4 sigue igual: guardado por campo, textos, espacio de las instrucciones y
errores.

La relectura del perfil al visitar la página (`managerProfileSection.ts:65`, «A visit to Ajustes») pasa a
ser al visitar **Perfil**.

---

## 3. Memoria: «¿sigue valiendo?»

**Cuándo.** Si la fecha de la línea (la misma que muestra `savedOn`: `frontmatter.modified` y, si falta,
`mtime`) tiene **más de 90 días**, contados en días locales enteros entre esa fecha y hoy, la línea
muestra la marca. No la muestran una fecha futura, una fecha ilegible ni la falta de fecha. Solo aplica a
«Lo que recuerda de vos», no al índice ni a «Lo que anotó».

**Dónde.** En la segunda línea, justo después de la fecha:

> Prefiero los resúmenes en listas cortas
> guardado el 18-08 · ¿sigue valiendo? · en «Cómo prefiero los resúmenes» › · no está en el índice

- **Mismo estilo que el resto de la segunda línea** (`--c-muted`, `--fs-s`). Sin color ni ícono, y sin
  botón nuevo (spec §2): las acciones son las de hoy, «Corregir…» y «Borrar».
- La fecha lleva el año cuando no es el actual, como hoy (`savedOn`), así que «guardado el 18-08-2025 ·
  ¿sigue valiendo?» se explica solo.
- **Una línea de ayuda**, solo si al menos una línea tiene la marca, al pie de la sección y en
  `pset-help`: «‹¿sigue valiendo?›: lleva más de 90 días sin cambios. Si ya no vale, corregilo o borralo.»
- Para el lector de pantalla basta con el texto, que está en orden: fecha, marca y origen.
- En la línea en espera de borrado y en la nota de borrado no hay marca: esas líneas no muestran fecha.

Texto nuevo para `managerWords.ts`: `STALE_MARK = "¿sigue valiendo?"`,
`STALE_HELP = "«¿sigue valiendo?»: lleva más de 90 días sin cambios. Si ya no vale, corregilo o borralo."`,
`STALE_DAYS = 90`.

---

## 4. Avisos

Sin cambios. Solo cambia la grilla (§1.1).

---

## 5. Acceso

Una sola columna de hasta `44rem`, con la receta de Ajustes (CMP-16), igual que el resto de las páginas.
De arriba abajo:

### 5.1 «Proyectos que puede leer»

La sección de hoy, sin cambios (`projectsSection`, con «Deshacer · Ir a Memoria ›» del proyecto recién
quitado). Va primero porque es lo único que se cambia en esta página.

### 5.2 «Qué puede hacer» y «Qué no puede hacer»

Dos secciones (`section()` con su `h3`), cada una con una lista `ul` común (viñeta del sistema, sin marcas
✓/✕ ni color: el título dice qué lista es, COL-3). Con texto fijo [R], redactado a partir de la spec:

**Qué puede hacer**
- Leer los proyectos que marcaste arriba: sus tareas, temas, conocimiento e historial.
- Anotar en su propio espacio lo que te sirve recordar.
- Recordar lo que le decís sobre cómo preferís las cosas.
- Avisarte por su cuenta, solo si lo encendiste en Avisos ›

**Qué no puede hacer**
- Escribir en un proyecto.
- Mandarle mensajes a un agente.
- Leer secretos.
- Leer un proyecto que no marcaste.
- Cambiar sus propios permisos, su nombre o su personalidad.

**Pie**, en `pset-help` y con la regla izquierda de 2 px `--c-border-control` de la promesa de Perfil:
«Lo impone Shared Terminal en el servidor, no su personalidad: ni sus instrucciones ni lo que recuerda lo
cambian.»

- «Avisos ›» es un enlace dentro de la oración: lleva la misma excepción de tamaño táctil que `.mp-origin`
  (la oración entera no se agranda a 44 px; DESIGN, enlaces en línea).
- La lista **no depende del estado**: no dice «hoy apagado». El estado de Avisos está en su página. Así el
  texto es fijo, que es lo que compara el test de la spec (§2: si el perfil del backend cambia y el texto
  no, falla).
- Los textos viven en `managerWords.ts` (`ACCESS_CAN`, `ACCESS_CANNOT`, `ACCESS_FOOT`), y el test los lee
  de ahí.

---

## 6. Técnico

Las secciones de Ajustes que no son perfil ni acceso, en este orden y sin cambios de contenido [C]:

1. **Modelo y esfuerzo**, con «Se aplica desde su próximo mensaje.».
2. **Su sesión**: cuenta del modelo, estado de la sesión con «Ponelo en marcha», «Abrir su sesión ›» y
   «Nombre interno: `@manager`».
3. **Pantalla inicial**: «Pantalla inicial: Resumen · Cambiar en Cuenta ›».

---

## 7. Conversación sin título previo (borrador)

### 7.1 Dónde se abre

Un borrador se abre desde:

- «+» de la sección Conversaciones;
- «+ Conversación nueva» del pie (teléfono);
- «Corregir…» de Memoria (§7.6);
- «Preguntarle a Ada sobre esto» (§8);
- `#/manager` cuando el Manager **no tiene ninguna conversación activa**: el borrador es la página vacía,
  sin un clic de más [R].

**Dirección:** `#/manager/new` [R], escrita con `pushState`. Abrir el borrador es una elección de la
persona, así que Atrás vuelve adonde estaba (la tarea, el tema u otra conversación). El texto nunca va en
la dirección (spec §4).

### 7.2 Cómo se ve

Es la vista de un tema, vacía:

- **Encabezado:** título «Conversación nueva» y segunda línea «Se crea al enviar el primer mensaje.». Sin
  ⋯, porque no hay nada que renombrar ni archivar. En el teléfono va en el encabezado de la app, como
  cualquier tema.
- **Hilo:** el bloque de primer uso de hoy (`firstUse`: qué hace, qué proyectos lee y las tres
  sugerencias que completan el campo). Si el borrador **llega con texto** (Corregir…, Preguntarle…), el
  bloque va **sin las sugerencias**: completarían un campo que ya está escrito.
- **Campo:** el de siempre, con el foco puesto y el cursor al final del texto, si lo hay. En el teléfono
  eso abre el teclado. Se acepta: se llegó con «+» o con «Preguntarle…», o sea, para escribir.
- **Columna:** en escritorio, ninguna fila seleccionada y ninguna fila nueva: el borrador no está en la
  lista (spec §3).

### 7.3 Al enviar

1. La interfaz crea la conversación con el título derivado (§7.4) y el `clientRequestId` del borrador (uno
   por borrador: si la respuesta se pierde, reintentar no duplica).
2. Al llegar la conversación: aparece arriba en la columna, la dirección pasa a `#/manager/c/<id>` con
   **`replaceState`** (Atrás no vuelve a un borrador vacío) y el encabezado muestra el título.
3. Después se envía el mensaje con la ruta de siempre. Desde ahí es un tema más: el ⋯ trae «Renombrar…».

El botón Enviar muestra un único estado ocupado durante los dos pasos (STA-13). Para la persona es un solo
envío.

**Fallas:**

| Qué falla | Qué se ve |
|---|---|
| Crear (con respuesta) | El borrador sigue con el texto; debajo del campo, «No se pudo crear la conversación. Probá de nuevo.» (`role="alert"`) |
| Crear (sin respuesta, `outcome-unknown`) | «No se pudo confirmar. Volvé a intentar: no se duplica.» (el texto de hoy en `newTopicDialog`) |
| Enviar, ya creada | Ya se está en `#/manager/c/<id>`, y el texto queda en el campo con el error de envío de siempre. Reintentar envía a esa conversación (spec §3) |

### 7.4 El título

- Se toma **la primera línea** del mensaje, sin espacios al principio ni al final y con los espacios
  repetidos reducidos a uno.
- Si tiene **más de 60 caracteres** (contados como letras, `[...s]`), se corta en el último espacio
  anterior al 60 y se agrega «…». Si no hay espacio (una palabra de 60 o más), se corta en el 60.
- Si queda vacía (el mensaje es solo un adjunto), el título es «Conversación del 29-12» (`dd-mm`, el mismo
  formato que `savedOn`, con el año si no es el actual).
- Ejemplos: «¿Qué quedó trabado en Plataforma web?» queda igual; «Contame qué pasó con el deploy de ayer
  y por qué tardó tanto en terminar la etapa de pruebas» pasa a «Contame qué pasó con el deploy de ayer y
  por qué tardó…».

Función pura en `acpModel.ts` (`titleFromFirstLine(text, now)`), con su test.

### 7.5 Salir sin enviar

- **No queda nada** en el servidor ni en la lista (spec §3).
- **El texto escrito no se pierde dentro de la pestaña [R]:** hay un borrador por pestaña. Volver con «+»
  lo muestra con lo que tenía, igual que los borradores por chat de `acpThread`. Se vacía al enviarlo,
  al borrar el texto o al recargar la página. Un «+» que pierde lo escrito porque se tocó un aviso
  castiga sin motivo.
- **Si el borrador ya tiene texto** y llega «Corregir…» o «Preguntarle…», no se pisa. El borrador se abre
  con lo que tenía y, arriba del campo, aparece una línea `pset-note`: «Tenías un borrador sin enviar.»
  con el botón «Reemplazar por la pregunta» (`btn sm`). Tocarlo reemplaza el texto y la línea se va.
  Nada se pierde sin que la persona lo elija.

### 7.6 «Corregir…» de Memoria

Hoy abre el diálogo de título con «Corregir mi memoria» y escribe el pedido en el campo [C]. Pasa a
abrir el **borrador** con «Corregí en tu memoria: «…» → » escrito y sin enviar. El título sale de esa
línea (§7.4). El diálogo de título deja de usarse en el espacio del Manager. Los temas de un proyecto lo
siguen usando (spec §3, decisión 4).

---

## 8. «Preguntarle a Ada sobre esto»

### 8.1 Dónde

| Elemento | Menú | Posición |
|---|---|---|
| Tarea | ⋯ de la tarjeta, del objetivo y del detalle (`openTaskMenu`) | último, con separador antes (`sepBefore`) |
| Tema de un proyecto | ⋯ del encabezado y ⋯ de su fila en la columna (`openTopicMenu`, una sola lista, CMP-11) | después de «Silenciar», antes de «Archivar…», con separador antes |
| PR | fila del PR en «Enlaces» del detalle de una tarea (`taskDetail.ts`, hoy solo «GitHub ↗») | un ⋯ nuevo **al final de la fila**, después de «GitHub ↗», con ese único ítem |

- **Rótulo:** «Preguntarle a Ada sobre esto», con el nombre real (`managerLabel()`). Con el nombre por
  defecto queda «Preguntarle a Manager sobre esto»: se acepta, igual que «Ajustes de Manager» en 8B.1-a.
  El rótulo pasa a dos líneas si no entra; no se corta con «…».
- **Medido [M]: hoy se corta.** En el ⋯ de un tema a 360 px (teléfono), «Preguntarle a Maximiliana
  Bustamante sobre esto» sale como «Preguntarle a Maximiliana Bustamante sobr…»: el título de un menú
  anclado lleva `white-space: nowrap` y `text-overflow: ellipsis` (`actions.css`,
  `.action-menu-anchored .actions-menu-item-title`). Con texto Normal le faltan 21 px; con Muy grande,
  108. Probado con la regla de abajo inyectada: pasa a dos líneas sin cortarse en los dos tamaños
  (ítem de 59 → 75 px de alto con texto Normal).
- **Ajuste [R]**, en `actions.css`, junto a las reglas de los menús de un ⋯ (`action-menu-end` y
  `-start`):

  ```css
  :is(.action-menu-end, .action-menu-start) .actions-menu-item-title {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  ```

  Rige para todos los menús de un ⋯, no solo para este ítem: un rótulo cortado no se lee en ninguno.
  Los rótulos cortos de hoy no cambian (entran en una línea). El selector de proyecto (`project-menu`)
  no es un ⋯ y sigue con «…».
- **La ayuda, debajo del rótulo [R].** En el ⋯ de un tema ya va debajo (`.topic-menu`). En el de una
  tarea y en el nuevo ⋯ del PR, la ayuda iría a la derecha del rótulo en la misma fila, cortada con «…»
  (`:is(.action-menu-end, .action-menu-start) .actions-menu-item-hint`) [C]: a 360 px no quedaría lugar
  para leerla. Esos dos menús llevan la misma disposición que el del tema (la ayuda en su propia línea,
  alineada a la izquierda). Como toca CSS compartido, `@developer` elige si mueve las reglas de
  `.topic-menu` a los menús de un ⋯ o les pone esa clase.
- **Ayuda** (`hint`): «Escribe la pregunta en una conversación nueva con Ada; no se envía sola.»
- **El ⋯ del PR existe solo si el ítem existe.** Si no se cumple §8.2, la fila queda como hoy, con
  «GitHub ↗» solo. Un ⋯ que abre un menú vacío o deshabilitado no sirve. El botón lleva
  `aria-label="Más acciones de PR #12"`, `aria-haspopup="menu"` y 44 px en `pointer: coarse`.
- **Fuera de alcance [R]:** las esperas («Esperas» de la tarea y Automatización) y las fuentes PR de
  Conocimiento. Ahí el PR es contexto de otra cosa, y la tarea ya tiene su ítem.

### 8.2 Cuándo aparece

Solo si **hay Manager** (`managerRef()`), su información **ya se leyó** (`managerInfo()`) y el proyecto
del elemento **está entre los que puede leer**. Si no, el ítem no se dibuja (spec §4); nunca aparece
deshabilitado. Dentro del propio espacio del Manager nunca aparece.

### 8.3 Qué hace

Navega al borrador (§7) con el texto escrito y sin enviar:

| Elemento | Texto |
|---|---|
| Tarea | «¿Qué pasa con #43 «Formato de las fechas»?» |
| Tema | «¿Qué pasa con el tema «Formato de las fechas» de Plataforma web?» |
| PR | «¿Cómo viene el PR #12 de Plataforma web?» |

- El texto viaja en memoria (un valor del módulo del borrador, leído una sola vez al abrirlo), nunca en la
  dirección ni en el historial.
- El título de la tarea o del tema va entero en el texto: la persona lo ve y lo edita. El título de la
  conversación sale después de la primera línea (§7.4).
- **Atrás** vuelve al elemento desde el que se preguntó (§7.1).
- En escritorio el espacio del Manager reemplaza a la columna del proyecto, como cualquier navegación al
  Manager.

---

## 9. Teléfono, teclado y accesibilidad

- **Grilla:** Tab recorre Perfil → Memoria → Avisos → Acceso → Técnico, y Enter abre la página. El foco
  pasa al `h2` de la página (`tabIndex = -1`), como hoy.
- **Borrador en el teléfono con el teclado abierto:** el encabezado y el campo son los de un tema; el
  bloque de primer uso hace scroll por encima del campo. A 360 × 640 con el teclado abierto, el campo y
  Enviar se ven sin desplazar (el comportamiento de `visualViewport` de hoy) [H: lo prueba la persona en
  el iPhone].
- **Menús:** el ítem nuevo es un ítem más de `actionMenu`: flechas, Enter y Esc como siempre. El ⋯ del
  PR vuelve el foco a sí mismo al cerrar.
- **Contraste:** sin colores nuevos. La marca y la ayuda usan `--c-muted`, que ya pasa sobre `--c-bg`.

---

## 10. Validación

**Del PR (Chromium, desktop y mobile del e2e):**

1. Grilla de cinco a 288 px y en el teléfono a 360 px, con «Tamaño del texto» normal y máximo: ninguna
   etiqueta cortada. Baseline nueva de la columna del Manager.
2. Cada página por su ruta. `#/manager/settings` ya no abre nada. «Elegí cuáles ›» lleva a Acceso.
3. Acceso: el test de las listas contra el perfil del backend (spec §2).
4. Memoria: una línea de hace 91 días con la marca, una de hace 90 sin ella y la ayuda solo si hay marca.
5. Borrador: salir sin enviar no crea nada, enviar crea una sola conversación, un reintento tras la falla
   de envío no crea otra, la dirección es `#/manager/c/<id>` después de enviar y Atrás no vuelve al
   borrador vacío.
6. Preguntarle…: presente con el proyecto marcado y ausente sin él, en los tres menús. La fila del PR no
   tiene ⋯ cuando no corresponde.

**De la persona (iPhone, Safari real; no se declara validado con Chromium):**

- [ ] La grilla de cinco con el pulgar: las cinco celdas se tocan sin errar.
- [ ] «+ Conversación nueva»: el teclado abre y el campo queda visible.
- [ ] Desde una tarea, ⋯ → Preguntarle…: el texto está escrito y Atrás vuelve a la tarea.
- [ ] Enviar crea la conversación con el título de la primera línea.

---

## 11. Para `@developer`: lo que se borra

- `ManagerPage "settings"`, la ruta `#/manager/settings`, `mgrSettingsLink` y la regla `.rail-pages.is-three`.
- El ícono `gear` de `fileIcons.ts`, si nadie más lo usa.
- La rama ancho/teléfono del título (§1.3).
- El uso de `newTopicDialog` en el espacio del Manager: `newConversationFlow` para el espacio y `correct()`
  de Memoria pasan al borrador.

Y lo que cambia en CSS compartido: el título de los menús de un ⋯ pasa a dos líneas y la ayuda va
debajo del rótulo (§8.1).

— `@designer` (Shared Terminal)
