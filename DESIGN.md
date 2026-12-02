# DESIGN.md — sistema de diseño de Shared Terminal

La fuente de verdad de la identidad visual y de los criterios de diseño. Sale de lo que la app ya es (`frontend/src/styles/tokens.css`, el CSS y los componentes) y de las decisiones tomadas en `docs/design/` y en los issues #893, #896 y #907. No es un rediseño.

**Cómo se usa.**

- Antes de cambiar UI, leé las secciones que toca tu cambio. La skill del proyecto (`.claude/skills/shared-terminal-design/SKILL.md`) dice cuáles leer según la tarea y tiene el checklist de cierre.
- **Los valores mandan en `tokens.css`.** Las tablas de acá los explican. Si una tabla y `tokens.css` no coinciden, gana `tokens.css` y la tabla se corrige en el mismo PR.
- Donde el producto hoy no cumple una regla, la regla dice cuál es la forma correcta y la §18 lista la deuda (qué archivos no la cumplen). La deuda se paga **cuando un PR toca ese archivo**, no con un PR grande.
- **«Pendiente #108»** marca lo que ya está decidido y llega con el Pulido 1. Hasta entonces el código todavía muestra el valor viejo. Los PR nuevos usan el valor decidido.

---

## 1. Principios de diseño y UX

Shared Terminal es una **herramienta de productividad premium para una sola persona**: rápida, precisa, consistente y cómoda muchas horas al día. Las referencias conceptuales son Linear, Raycast, las apps de Apple y las buenas herramientas de desarrollo: se toma de ellas el criterio (velocidad, densidad legible, teclado, cero ruido) y nunca su apariencia.

1. **Utilidad antes que decoración.** Cada píxel informa o permite actuar. Nada de ilustraciones, gradientes, brillos ni «momentos de marca».
2. **El contenido manda.** La conversación, el terminal y el código tienen prioridad sobre las barras de controles. Un control nuevo tiene que ganarse su lugar.
3. **Una forma por significado.** Lo que significa lo mismo se ve igual en toda la app (un color para la acción principal, una forma para «te espera», un chip para el estado). Dos formas para lo mismo es un error, no una variante.
4. **La legibilidad es un requisito, no un ajuste.** La persona tiene presbicia: tamaños, contraste e interlineado se eligen para leer sin esfuerzo, no para entrar más cosas (§3, §4).
5. **Un solo usuario.** Sin compatibilidad con diseños anteriores, sin preferencias hipotéticas, sin opciones «por si acaso». Lo que nadie usa se borra.
6. **Verdad del servidor.** La UI muestra lo que el backend sabe, no lo que supone: nada de estados optimistas para resultados que decide el servidor, nada de datos viejos presentados como actuales (§7, §13).
7. **Ningún control sin función.** Una acción que no existe no se dibuja, ni deshabilitada. Una que existe pero hoy no aplica se muestra deshabilitada **con su razón visible** (no solo en `title`).
8. **Rápida de verdad y rápida a la vista.** Responder al instante a la persona y no hacerla esperar con animaciones (§12, §13).
9. **Escritorio y teléfono son dos usos, no dos tamaños.** El escritorio aprovecha el ancho sin parecer un teléfono estirado; el teléfono funciona con una mano y con el teclado abierto (§9, §10).
10. **Nativo primero.** CSS y APIs del navegador antes que código; sin framework (CLAUDE.md) ni librerías de animación o de componentes sin una justificación concreta escrita en el PR.

<!-- 2026-12-02, owner (#3337, issue #907): «herramienta de productividad premium, rápida, precisa y consistente»; Linear, Raycast, Apple y herramientas de desarrollo como referencias conceptuales, sin copiarlas; utilidad antes que decoración; nada de landing ni interfaz genérica; un solo usuario; legibilidad como requisito; sin framework ni librerías de animación sin justificación; CSS y APIs nativas primero. -->

---

## 2. Identidad visual

**Oscura, sobria y técnica.** La paleta es la de siempre (GitHub-dark) tokenizada en `tokens.css`; la identidad es coherencia, no un restyling (ui-unificada §6.4).

- **Superficies por tono, no por sombra.** Tres niveles: fondo `--c-bg` → superficie `--c-surface` (barras, sidebar, tarjetas) → superficie 2 `--c-surface-2` (controles, elementos elevados). Los bordes `--c-border` / `--c-border-soft` separan; la sombra queda solo para lo que flota (menús, diálogos, toasts, botón «↓»).
- **Un acento.** Azul `--c-accent` para foco, selección, enlaces y «trabajando». La acción principal es verde (§4). No hay color de marca aparte.
- **Dos familias.** Sans del sistema para la interfaz; mono para lo que es código, rutas, ramas, ids y el terminal (§3).
- **Densidad de herramienta.** Filas compactas pero legibles; información secundaria en gris, nunca en letra más chica que `--fs-xs`.
- **Iconos.** Glifos tipográficos simples (`⋯ ‹ › ▾ ×`) y SVG inline con `currentColor` (`taskIcons.ts`). Nunca emoji como icono de interfaz. Un set SVG único está propuesto (ui-unificada §5.8) y no decidido: no inventar uno nuevo por pantalla.

**No es:** una landing, un dashboard genérico de plantilla, un terminal disfrazado de retro, ni una copia de Linear/Raycast.

---

## 3. Tipografía y jerarquía

**Familias** (`tokens.css`): `--font-ui: system-ui, sans-serif` y `--font-mono` (Cascadia Code, Fira Code, JetBrains Mono…). Toda familia se declara con estos dos tokens; ninguna lista propia de fuentes.

**Escala** (decidida en #896, comentario 7351089855). Todo en `rem` para que escale con «Tamaño del texto». **Pendiente #108.**

| Token | Valor | px a 100 % | Para qué |
|---|---|---|---|
| `--fs-xs` | `0.8125rem` | 13 | El mínimo legible: horas, contadores, píldoras, chips, encabezados de sección en mayúsculas (`letter-spacing: .04em`). |
| `--fs-s` | `0.875rem` | 14 | Secundario: líneas de estado de filas, ayudas, etiquetas, `.btn.sm`. |
| `--fs-m` | `0.9375rem` | 15 | Controles y listas: nombres en sidebar y rail, botones, inputs, menús, pestañas, código y mono. |
| `--fs-base` | `1rem` | 16 | Lectura: mensajes, Markdown, vista previa de Files, compositor; inputs en táctil (iOS no hace zoom). |
| `--fs-l` | `1.125rem` | 18 | Títulos de diálogo y de tarjeta, título del encabezado en el teléfono. |
| `--fs-title` | `1.375rem` | 22 | Título de página en escritorio (tema, Tablero, h1 de Markdown). |

| Interlineado | Valor | Para qué |
|---|---|---|
| `--lh-read` | `1.55` | Cuerpo de mensajes y Markdown. |
| `--lh-ui` | `1.35` | Filas y controles. |

**Reglas.**

- **Nada por debajo de 13 px** (`--fs-xs`). Ningún `font-size` en px: no escala.
- **Jerarquía con peso y color antes que con tamaño.** Dos tamaños vecinos de la escala alcanzan; si hace falta un escalón intermedio, la jerarquía está mal resuelta. Pesos: 400 texto, 500 controles, 600 títulos, nombres con novedades y chips; 700 solo en títulos de página.
- **Mono solo para lo que es literal**: código, rutas, ramas, ids, comandos, terminal. Los mensajes de la persona van en sans (`--font-ui`, `white-space: pre-wrap`, `--fs-base`, `--lh-read`); solo lo que ella marca como código va en mono (H24, **pendiente #108**).
- **Largo de línea**: la columna de lectura de los chats es `--chat-col` (56rem); el texto corrido no ocupa todo el ancho de un monitor grande.
- **Mayúsculas espaciadas** solo para encabezados de sección, en `--fs-xs`, 600, `--c-muted`. Un mismo tipo de encabezado tiene la misma forma en toda la columna (H15).
- **Copy.** Español rioplatense con voseo («Ponela en marcha», «Recargá»). Estados en minúscula («detenida», «trabajando»). Acciones de creación como sustantivo + «nuevo/a» («Sesión nueva», «Proyecto nuevo», «Conversación nueva»). Sin jerga interna ni nombres de funciones retiradas. El idioma de la jerga técnica (ACP, Runtime, Env) se resuelve con i18n (#842), no pantalla por pantalla.

**«Tamaño del texto»** (decidido, **pendiente #108**): `html { font-size: 100% | 112.5% | 125% }`, guardado en `localStorage` (`st:text-size`), aplicado antes de pintar por un script propio del mismo origen. Está en el menú de la cuenta: segmentado en escritorio, tres radios de 44 px en teléfonos ≤ 400 px. El terminal tiene su propio «Aa» (mide en px por las columnas de tmux); el editor de Files sigue el control global.

---

## 4. Colores semánticos

Valores en `tokens.css`. Cada color tiene **un** trabajo; usarlo para otro es un error.

**Superficies y texto**

| Token | Valor | Uso |
|---|---|---|
| `--c-bg` | `#0d1117` | Fondo de la app, del terminal y de los inputs. |
| `--c-surface` | `#161b22` | Barras, sidebar, rail, tarjetas, diálogos. |
| `--c-surface-2` | `#1c2128` | Controles (`.btn`), elementos elevados, segmentado. |
| `--c-border` / `--c-border-soft` | `#30363d` / `#21262d` | Bordes de controles / separadores suaves. |
| `--c-text` | `#e6edf3` | Texto principal. |
| `--c-text-2` | `#c9d1d9` | Texto de lectura larga y controles no seleccionados. |
| `--c-muted` | `#8b949e` → **`#9da7b3`** (pendiente #108) | El **único** gris secundario: estados, horas, ayudas. |
| `--c-faint` | `#848d97` | **Se elimina** (pendiente #108): sus usos pasan a `--c-muted`. No usar en código nuevo. |
| `--c-dim` | `#484f58` | **Solo decorativo** (2.3:1): separadores y reglas. Nunca texto. |

**Acento y estados**

| Token | Significa | Se usa en | No se usa en |
|---|---|---|---|
| `--c-accent` `#58a6ff` | foco, selección, enlace, «trabajando» | anillo de foco, fila seleccionada (`--c-accent-bg`), enlaces, `tone-busy` | acción principal, botones de relleno |
| `--c-ok-bg` / `--c-ok-strong` | **la acción principal** de una superficie | `.btn.primary` | decoración, estados que no son «vivo» |
| `--c-ok` | vivo, en marcha, libre | `tone-ok` | — |
| `--c-warn` | **te espera** (una decisión de la persona) | píldora de pendientes, `tone-warn`, «espera tu decisión» | avisos genéricos, «nuevo», actividad |
| `--c-err` | falló, destructivo, interrumpido | `tone-err`, `.btn.danger`, bordes de error | énfasis |
| `--c-user-bg` / `--c-user-border` | mensaje de la persona | burbuja de la persona | — |
| `--c-selection` | selección del terminal | xterm (`theme.ts` lo lee en runtime) | — |

**Reglas.**

- **Ningún color literal fuera de `tokens.css`.** Las variantes translúcidas se escriben `rgba(var(--c-*-rgb), α)` o `color-mix()` sobre un token.
- **Rojo como texto**: `#ff7b72` (≥ 5.68:1 en todos los fondos, incluida la fila seleccionada); el rojo de fondos y bordes no cambia (**pendiente #108**, token a definir en ese PR).
- **El color nunca es la única señal**: va con una palabra, una forma o el nombre accesible (§11).
- **El semántico va en el punto o el chip, no en el enlace.** Un enlace es siempre acento (H12).
- `theme.ts` lee `--c-bg`, `--c-text`, `--c-accent` y `--c-selection` para el tema de xterm: esos cuatro quedan definidos en `:root`.
- Tema claro: fuera de alcance (solo preparado por los tokens).

---

## 5. Espaciado, densidad, forma y capas

**Espaciado** (`tokens.css`, rem):

| `--s-1` | `--s-2` | `--s-3` | `--s-4` | `--s-5` | `--s-6` |
|---|---|---|---|---|---|
| 4 px | 8 px | 12 px | 16 px | 24 px | 32 px |

Los márgenes y rellenos nuevos salen de esta escala. 2 px y 6 px valen solo dentro de un control (gap de un chip, relleno de un segmentado).

**Alturas de control.**

| Control | Puntero fino | Táctil (`pointer: coarse`) |
|---|---|---|
| `.btn` / `.input` / `select` | 32 px | 44 px mínimo |
| `.btn.sm` | 28 px | 44 px mínimo |
| `.btn.btn-icon` | 32 × 32 | 44 × 44 mínimo |
| Fila de lista (sidebar, rail, menú) | contenido + `--s-2` | 44 px |
| Chip / píldora | 20 px | 20 px (dentro de una fila de 44) |

**Nunca menos de 40 px** de área táctil, aunque lo visible sea más chico: el área se agranda con un pseudo-elemento (`.chat-end::before`), no agrandando el dibujo.

**Radios.** `--radius-xs` 4 px (**nuevo, pendiente #108**: piezas dentro de un control), `--radius-s` 6 px (botones, inputs, chips de fila), `--radius-m` 10 px (tarjetas, menús, segmentado), `--radius-l` 14 px (diálogos y hojas). Píldoras y avatares: `999px` / `50%`. Ningún radio literal.

**Densidad.** El escritorio es denso (listas largas, filas de una línea con estado en gris) pero nunca a costa de `--fs-xs`. El teléfono es menos denso por el área táctil, no por letra más grande que la escala.

**Elevación.** Plana por tono (§2). Una sombra para lo que flota: `0 6px 24px rgba(0, 0, 0, 0.45)`. El drawer del teléfono usa la suya lateral. No hay sombras para separar bloques dentro de una superficie.

**Capas** (`tokens.css`, de abajo hacia arriba; no se inventan z-index sueltos):

| `--z-hint` 10 | `--z-overlay` 20 | `--z-nav` 30 | `--z-page` 32 | `--z-drawer-backdrop` 34 | `--z-drawer` 35 | `--z-modal` 100 | `--z-toast` 110 |
|---|---|---|---|---|---|---|---|
| pistas del terminal | Files / Git / Chat | nav del teléfono | página de proyecto | fondo del drawer | drawer | diálogos | toasts |

---

## 6. Componentes y patrones de interacción

Antes de crear un componente, usá uno de estos. Un componente «parecido» para la misma función es deuda nueva.

### Botones (`base.css`)

**Dos tamaños × tres variantes**: `.btn` / `.btn.sm` × normal / `.primary` / `.danger`, más `.btn-icon` para un icono solo. Las clases propias de una pantalla sirven solo para el layout (márgenes, posición), nunca para cambiar el color, el alto o el peso (H11).

- **`.primary` (verde) = la acción principal de la superficie, una sola por superficie.** El azul no es acción principal (revisión 2 §3).
- **`.danger`**: texto rojo y fondo transparente; borde rojo al pasar el puntero. Toda acción destructiva lo lleva, también en Admin.
- **Presionado**: se nota siempre (§7); en táctil, además, `touch-action: manipulation` y `user-select: none` en el control (nunca en `body`).
- **Ocupado**: `aria-busy="true"` muestra el spinner del botón y lo deshabilita. El texto no cambia de ancho.
- **Irreversible**: diálogo propio (`confirmDialog`) que pide escribir el nombre o la cantidad. Nunca Shift-click ni `confirm()` nativo.

### Enlaces (H12)

- Dentro del texto: acento sin subrayado, subrayado al pasar el puntero.
- Para navegar a otro panel o pantalla: texto + chevrón (`Abrir ›`).
- Nunca color semántico en un enlace ni subrayados de color.

### Inputs y `select`

`.input`: 32 px, fondo `--c-bg`, borde `--c-border`, radio `--radius-s`; foco con borde acento y halo `0 0 0 3px var(--c-accent-bg)`; error con `aria-invalid="true"` (borde rojo) y el mensaje en texto debajo. En táctil, 44 px y 16 px de letra. El `select` sigue exactamente la misma regla (H10: hoy no la tiene).

### Diálogos (`components/dialog.ts`)

**La única forma de abrir un modal.** Da la pila (Escape y fondo cierran solo el de arriba), el foco atrapado y devuelto, `inert` en lo cubierto y `[data-close-modal]`. `confirmDialog`, `promptDialog` y `alertDialog` reemplazan a los nativos. No es `<dialog>` nativo a propósito: el top layer rompe la escala de capas y jsdom no lo implementa (ver el comentario del módulo). Escritorio: tarjeta centrada. Teléfono: hoja a pantalla completa con su scroll interno.

### Menús de acciones (`components/actionMenu.ts`)

- Un `⋯` siempre abre un `actionMenu`. Ítems con `role="menuitem"`; uno deshabilitado deja su razón visible debajo.
- **Escritorio (≥ 769 px): anclado** al botón que lo abre (`anchor`, `anchorAlign: "end"` para el ⋯ de una fila). **Teléfono: hoja.** Un modal centrado de tarjetas grandes para dos ítems no es la forma correcta (H4, pulido 2).
- Destructivo al final, separado (`sepBefore`) y `kind: "danger"`.

### Toasts (`components/toast.ts`)

Para confirmar algo que ya pasó («12 temas marcados como leídos») o un error transitorio con «Reintentar». Región `aria-live`, máximo 4 visibles, un mensaje repetido renueva su tiempo. **No** para decisiones ni para errores que dejan una pantalla sin datos (eso es un `stateBox`). Nunca toman el foco. Escritorio: abajo a la derecha. Teléfono: **abajo, sobre la key bar** (H17: hoy arriba, tapa la barra). Texto sin jerga.

### Estado de una vista (`ui.ts` → `stateBox`)

`stateBox(kind, message, ...actions)` para cargando / vacío / error / info: centrado, con `role="status"` o `role="alert"` y como mucho una acción («Reintentar», «Poner en marcha»). Un vacío dice qué falta y ofrece la primera acción útil (un proyecto sin agentes ofrece agregar uno).

**Un solo estado de error para una vista que no pudo leer** (el del Tablero es el modelo): un título que dice qué no se pudo («No se pudo leer el repositorio»), una frase en español con lo que pasó y qué hacer («El servidor respondió con un error (502). Reintentá en unos segundos.») y «Reintentar» como `.btn`. El mensaje crudo del servidor o de `fetch` («Request failed (502)») nunca va al texto visible, solo al `title`. Mientras la lista falla, lo que depende de ella queda vacío: ningún panel vecino dice algo que contradiga el error («Elegí un archivo…»).

### Chip de estado (`.chip`, `base.css`)

**Un chip, cinco tonos**: punto + palabra, 20 px. `tone-ok` vivo · `tone-busy` trabajando · `tone-warn` te necesita (el único ámbar) · `tone-err` falló · `tone-off` sin señal/detenida (punto hueco). Con fondo en las barras; `.bare` (sin fondo) en filas y mensajes. Las palabras son fijas (las siete de `acpModel.teamState` y detenida/terminada/falló).

### Segmentado

Un grupo de 2–3 opciones mutuamente excluyentes sobre `--c-surface-2`, radio `--radius-m`, relleno 3 px; la elegida en `--c-bg` con borde y peso 600. Semántica según lo que hace: si **cambia de panel**, `role="tablist"` + `aria-selected` (Pendientes); si **cambia el modo del mismo contenido**, botones con `aria-pressed` (Vista previa / Fuente). Flechas ←→ mueven la selección. Hoy hay tres implementaciones (deuda §18): una nueva reutiliza la de `.acp-inbox-tabs`.

### Chips de destinatario y menciones

«Para:» con chips (`.acp-chip`) que se quitan con su ×, menú `@` anclado y «Todo el equipo». Un chip de destinatario es un objeto editable; un chip de estado (`.chip`) no es interactivo: no se mezclan.

Nombres largos (un `@agente` puede tener 32 caracteres): el nombre del chip se corta en `14ch` con «…» y `title`; si la fila de chips desborda, una máscara de degradé de 16 px en el borde dice que se puede deslizar. En los menús, los avatares no se encogen (`flex-shrink: 0`) y cada fila tiene un alto fijo (40 px fino, 44 táctil) con el estado siempre en la segunda línea, en una línea y con «…».

### Filas de lista

Avatar o punto a la izquierda, nombre (`--fs-m`), línea de estado en gris (`--fs-s`/`--fs-xs`), señal a la derecha (§7). Toda la fila es el objetivo; su ⋯ es un botón hermano, no anidado. El nombre accesible repite con palabras lo que dicen las formas.

En una fila con nombre y acción, **la acción nunca se sale de la pantalla**: la columna del nombre es `minmax(0, max-content)` (nunca `auto`) y se corta con «…» y `title`; si a ≤ 480 px no entra, la acción pasa a su propia línea. Un `.btn` no se encoge, así que lo que cede es el texto.

### Re-render sin romper lo que la persona tiene en la mano

Las listas que reciben frames en vivo se actualizan con `ui.syncChildren`: un nodo que no cambió no se toca, así el foco, la selección de texto, un `<select>` abierto o un `<details>` sobreviven. Nunca vaciar y reconstruir un contenedor que la persona puede estar usando.

---

## 7. Estados

| Estado | Forma correcta |
|---|---|
| **Hover** | Borde `--c-muted` en controles, fondo `--c-surface-2` en filas e iconos, **siempre dentro de `@media (hover: hover) and (pointer: fine)`**: en táctil un hover queda pegado después del toque. Nunca la única pista de que algo es interactivo. |
| **Activo / presionado** | Visible en todo lo que se toca o se clickea: `.btn` con `transform: scale(.97)` en `--dur-press` `--ease-out` (y su fondo `--c-border-soft`); filas con fondo `--c-surface-2`. En reduced-motion, solo el fondo. Sin destello del navegador: `-webkit-tap-highlight-color: transparent` en `html`. |
| **Seleccionado** | Fondo `--c-accent-bg`; el texto sigue en `--c-text`. En segmentados, la forma del segmentado. |
| **Foco** | `:focus-visible` con `outline: 2px solid var(--c-accent); outline-offset: 2px` en todo lo que se enfoca, `select` incluido. Inputs: borde acento + halo. Nunca `outline: none` sin reemplazo; nunca el anillo por defecto del navegador. |
| **Deshabilitado** | `opacity: .45`, `cursor: not-allowed`, y la **razón visible** cerca. Si la acción no existe, no se muestra. |
| **Cargando** | Botón: `aria-busy`. Vista: `stateBox("loading")`. Una recarga sobre datos buenos conserva los datos (no vuelve al spinner). Mientras carga, nunca se muestran ceros ni vacíos falsos («sin agentes» antes de saberlo). |
| **Vacío** | `stateBox("empty")` con qué falta y la primera acción. |
| **Error** | Inline donde ocurrió: el estado de error único de §6 en la vista, texto rojo bajo el campo en un formulario, toast solo si es transitorio. Si una relectura falla después de una buena, se queda lo último bueno con un aviso de «sin actualizar» (`stale`), no se borra. |
| **Éxito** | Que se vea el resultado (la fila cambia, el mensaje aparece). Toast solo si el resultado no está a la vista. |
| **Conexión** | **Una sola barra** sobre el contenido (no en el rail), en escritorio y en el teléfono, cuando el servidor no responde (tres sondeos seguidos): «Sin conexión con el servidor · reintentando…»; con el socket en vivo caído, «Sin conexión en vivo · reintentando…»; si coinciden, una sola barra con el mensaje del servidor. Se va en el primer sondeo bueno. El punto del encabezado no alcanza como aviso (H18). Un envío fallido deja el borrador, marca el campo y dice «No se envió a @agente.» debajo. |

### Señales de atención (R-A, #893 — decisión vigente)

| Significado | Forma | Qué cuenta |
|---|---|---|
| **Te espera** (decisión de la persona) | píldora con número, tono `warn` | preguntas abiertas + interrupciones sin revisar (+ tareas por aprobar) |
| **Novedades sin ver** | nombre en **negrita**, sin número ni color | ≥ 1 resultado o mensaje sin ver (un tema silenciado no cuenta) |
| **Un agente trabaja ahí** | punto a la izquierda | agentes con mensaje corriendo o en cola |
| **Estado de un agente o sesión** | palabra (chip `bare`) | las palabras fijas |

**Los números son solo para lo que espera a la persona.** La actividad nunca lleva número. La negrita nunca es la única señal para el lector de pantalla: el nombre accesible dice todo en orden fijo («Proyecto Demo — 2 te esperan, novedades sin ver, 1 agente trabajando»). Las acciones que todavía no tienen backend no se muestran, ni deshabilitadas.

---

## 8. Navegación

- **La barra de dirección es el estado de la app** (`router.ts`): `#/sessions/<id>[/<view>[/<detail>]]`, `#/projects/<pid>[/c/<cid>|/tasks…|/tools/…]`. Lo que la persona elige es una entrada de historial (`pushState`: Atrás y el gesto del teléfono lo deshacen); una selección, un aterrizaje forzado o un cambio de pestaña es `replaceState`.
- **Shell**: sidebar (Proyectos · Agentes sin proyecto · Sesiones, plegables, mismo encabezado) + contenido. Dentro de un proyecto, el rail reemplaza a la sidebar en escritorio y es la pantalla del proyecto en el teléfono.
- **La barra de sesión (`#terminal-toolbar`) está en todas las vistas** de una sesión con las pestañas de vista y el ⋯ de la sesión; los controles solo del terminal viven en la tira de pestañas (`#tab-tools`). En el teléfono comparte la línea del encabezado.
- **Files, Git y Chat son overlays** sobre `#terminal-area`, nunca pantallas que desmontan el terminal (§14).
- **Pendientes es un diálogo**, no una página: abrirlo no cambia la caja del terminal.
- **‹ atrás de una vista** muestra su lista en el lugar; ‹ del proyecto vuelve a la entrada desde la que se entró.
- **Un mismo lugar tiene un solo nombre** en toda la app (H3: el workspace principal es «principal»).

---

## 9. Responsive

| Rango | Nombre | Forma |
|---|---|---|
| ≤ 768 px | teléfono | Una columna; sidebar en drawer; barra de sesión en la línea del encabezado; listas y detalle en un solo panel con ‹. |
| ≥ 769 px | escritorio | Sidebar fija `clamp(296px, 18.5rem, 360px)` (**pendiente #108**: hoy 296 fijo) + contenido; Files/Git en dos columnas; columna de lectura `--chat-col`; Tablero en cuatro columnas desde 860 px de contenido. |
| 769–1099 px | escritorio angosto | El mismo layout; se esconde lo secundario de la barra (subtítulo de la sesión). No hay un layout de tablet aparte. |
| ≤ 400 / ≤ 360 px | teléfono chico | Solo ajustes de lo que no entra (radios en vez de segmentado, truncado previsto). |

- **Se decide por capacidad, no por ancho**: táctil vs. puntero con `(pointer: coarse)` / `(hover: hover)`; el ancho decide el layout, no el tamaño de las áreas táctiles.
- **El escritorio no es un teléfono estirado**: menús anclados, densidad de herramienta, contenido con ancho máximo de lectura y el resto del espacio para contexto (rail, detalle), no para padding.
- **Nada desborda en horizontal** a 360 px. Lo que no entra se trunca con elipsis en el elemento menos importante (en la barra de sesión, el proyecto antes que el agente, H16) o se pasa a otra línea con `flex-wrap`, nunca se superpone.
- Todo se prueba también a **125 %** de «Tamaño del texto» y con **datos al límite del backend**: `@agente` de 32 caracteres, proyecto de 80, tema de 120, sesión de 64, tarea de 200, y texto sin espacios, emoji, CJK y árabe.

**Lo que aguantó los datos extremos (no tocar)** — auditoría #118, Chromium:

- Tablero con 60 tareas: títulos de 200 caracteres en clamp de 2 líneas, asignados de 32 en 2 líneas sin romper la tarjeta, columnas estables.
- Sidebar con 33 sesiones (una de 64 caracteres) y 5 proyectos (uno de 80): ellipsis en todo y la fila activa conserva su ⋯.
- Barra de sesión: el nombre de 64 caracteres entra entero en escritorio.
- Subtítulo de proyecto de 80 caracteres en el encabezado del tema y del tablero: entero en escritorio, ellipsis en el teléfono.
- Título de tema de 120 caracteres: ellipsis con `title`.
- Texto árabe alineado y sin romper la fila.
- Ninguna pantalla desborda en horizontal.

---

## 10. Experiencia móvil

- **Altura**: `--app-vh` (de `visualViewport`, `main.ts`) con `100dvh` de respaldo. Nunca `100vh`.
- **Teclado abierto**: el compositor queda visible con el envío a mano y al menos dos mensajes a la vista; el compositor crece hasta un tope y después hace scroll interno. Validar con un teléfono real antes de decir «funciona en iOS»: la simulación en Chromium no es el `visualViewport` de Safari.
- **Una mano**: las acciones frecuentes abajo, en la zona del pulgar (pie del rail, envío, toasts sobre la key bar). Arriba, títulos y navegación.
- **Áreas táctiles** ≥ 44 px (nunca < 40); inputs a 16 px para que iOS no haga zoom; sin `maximum-scale`.
- **Base nativa** (en `html`/`body` y los controles): `-webkit-tap-highlight-color: transparent`; `overscroll-behavior-y: none` en `html` y `body` (sin «tirar para recargar» ni rebote del documento); `touch-action: manipulation` en botones y filas (sin doble toque para zoom); hover solo con puntero fino y `:active` visible (§7); `user-select: none` solo en controles. La sensación se confirma en un iPhone y un Android reales: la emulación no la valida.
- **Scroll estable**: `overscroll-behavior: contain` en los paneles con scroll propio; un elemento que aparece no empuja lo que la persona está leyendo; el anclaje de lectura se conserva entre visitas.
- **Gestos**: Atrás del sistema = Atrás de la app (el router). El terminal es dueño de sus arrastres (`touch-action: none` en xterm y la key bar); ningún gesto de la UI compite con él.
- **Áreas seguras**: `env(safe-area-inset-*)` en lo que toca un borde (pie del rail, toasts).
- **Menús y diálogos**: hoja a pantalla completa o anclada a lo ancho con 8 px por lado; nunca una tarjeta flotante chica.
- **Pistas de escritorio fuera**: nada de «Hold Shift + drag» ni atajos de teclado en táctil.

---

## 11. Accesibilidad

- **Contraste**: AA es el piso, no la meta. Texto para leer ≥ 4.5:1 sobre **todos** los fondos donde aparece (fila seleccionada y mensaje de la persona incluidos); el cuerpo de lectura apunta a ≥ 7:1. Gris de texto: solo `--c-muted`.
- **Teclado**: todo se alcanza con Tab en orden visual; menús y segmentados con flechas; Escape cierra el diálogo de arriba; el foco vuelve al botón que abrió. Ningún `tabindex` positivo.
- **Foco visible** siempre y con el mismo anillo (§7): ningún elemento enfocable queda con el anillo del navegador. Lo cubierto por un overlay o diálogo es `inert`.
- **Semántica**: botones `<button type="button">`, enlaces que navegan `<a href>`, menús con roles ARIA, diálogos `role="dialog"` + `aria-modal`, segmentados como `tablist` o `aria-pressed` (§6).
- **Nombres accesibles**: un botón de icono lleva `aria-label`; el nombre accesible empieza con el texto visible; una fila resume sus señales con palabras. Lo decorativo que tiene texto (la inicial de un avatar) es `aria-hidden="true"`. Cada mensaje del hilo es un `article` con nombre propio («@autor, hh:mm», por `aria-labelledby`).
- **Saltos**: una página con mucha navegación antes del contenido ofrece como primer foco un enlace oculto hasta enfocarlo que lleva a lo principal («Ir al mensaje» → compositor; «Ir al tablero»).
- **Anuncios**: toasts y cambios de estado relevantes por regiones `aria-live` existentes; un error de formulario por `aria-invalid` + texto.
- **Movimiento**: `prefers-reduced-motion` respetado (§12).
- **Pruebas**: `e2e/a11y.spec.ts` (axe) y `e2e/keyboard.spec.ts` en desktop y mobile; un cambio de UI no deja errores nuevos.

---

## 12. Motion

Principios y tokens confirmados por la auditoría (#118, #907 comentario 7354262003). Lo que todavía es propuesta está marcado. **Estos son los únicos nombres y valores de tokens de motion**: el código usa exactamente estos.

**Cuándo animar.** Solo cuando el movimiento explica algo y la acción es ocasional: de dónde viene o adónde va lo que flota (diálogo, menú, hoja, drawer, toast, «↓ N nuevos»), dónde está lo que la persona fue a buscar (el resalte de un mensaje al saltar a él), y que un botón se está presionando.

**Lo que no se anima, nunca.**

- Cambiar de vista (Terminal, Files, Git) y la ida y vuelta entre tema y Herramientas: se hace cientos de veces por día y el invariante prohíbe tocar la caja del terminal.
- La navegación entre pantallas del teléfono (lista → proyecto → tema): sin transiciones «push»; el gesto de atrás del navegador ya anima con su propia captura y un push en JS se duplica con él.
- El estado por destinatario (en cola → trabajando → respondió) y los mensajes nuevos de los agentes: cambian todo el tiempo; alcanzan el color del punto, el divisor y la píldora.
- Acciones de teclado: un `Enter` que abre un confirm lo muestra ya (como mucho, el fundido de `--dur-instant`).
- El terminal, escribir (compositor, inputs, terminal), y las actualizaciones en vivo de listas, contadores y estados.
- Propiedades de layout (`width`, `height`, `top`, `grid-template-columns` de lo que rodea al terminal). Solo `transform` y `opacity`, y `background`/`box-shadow` para resaltes. Nunca `transition: all`.

**Tokens** (entran en `tokens.css` con el lote de motion, #123):

| Token | Valor | Para qué |
|---|---|---|
| `--dur-instant` | `100ms` | El fundido de `prefers-reduced-motion` y el de un confirm abierto por teclado. |
| `--dur-press` | `120ms` | `:active` de botones (`scale(.97)`). |
| `--dur-fast` | `150ms` | Entrada del menú anclado; salida de diálogo y de toast. |
| `--dur-modal` | `200ms` | Entrada de diálogo; fundido de fondos (diálogo, drawer); panel de detalle de tarea; salida de hoja y de drawer. |
| `--dur-sheet` | `240ms` | Entrada de las hojas del teléfono (hoja de acciones, Pendientes). |
| `--dur-drawer` | `280ms` | Apertura del drawer del teléfono. |
| `--dur-flash` | `600ms` | Desvanecer el resalte de un mensaje (después de 1,2 s quieto). |
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | Todo lo que entra o responde a la persona. |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | Drawer y hojas del teléfono. |

**Recetas.**

| Superficie | Entrada | Salida |
|---|---|---|
| Diálogo centrado | `opacity` 0→1 + `scale(.97→1)`, `--dur-modal` `--ease-out`, origen center; fondo con opacidad en `--dur-modal` | solo opacidad, `--dur-fast` |
| Menú anclado (⋯) | `opacity` + `scale(.97→1)`, `--dur-fast` `--ease-out`, `transform-origin` en la esquina del disparador (`top right` con `anchorAlign: "end"`, si no `top left`) | sin animación |
| Hoja del teléfono | `translateY(24px)→0` + opacidad, `--dur-sheet` `--ease-drawer` | `--dur-modal` |
| Drawer del teléfono | `transform`, `--dur-drawer` `--ease-drawer`; fondo con opacidad en `--dur-modal` (`@starting-style`) | `--dur-modal` |
| Panel de detalle de tarea (escritorio) | `translateX(16px)→0` + opacidad, `--dur-modal` `--ease-out` | sin animación |
| Toast | keyframe de 180 ms `--ease-out` (la de hoy, se conserva) | opacidad `--dur-fast` (clase `.leaving` antes de quitarlo) |
| «↓ N nuevos» | el modelo a copiar: `@starting-style` + `display … allow-discrete`, interrumpible (`chat.css`) | ídem |
| Botón presionado | `.btn:active { transform: scale(.97) }`, `--dur-press` `--ease-out` | — |
| Spinners | `rotate` 0,8 s `linear`, se detienen en reduced-motion | — |

- Nada de interfaz pasa de 300 ms. Las salidas son más cortas que las entradas. Nunca `ease-in`.
- Entradas con `@starting-style` y `display … allow-discrete`, sin JS, para que sean interrumpibles.
- **`prefers-reduced-motion: reduce`**: sin desplazamientos ni escalas; solo opacidad en `--dur-instant`, o nada. El drawer abre sin transformación animada (solo el fundido del fondo). Los spinners se detienen. El JS que anima (`chatScroll.ts`, el flash de `acpThread.ts`) consulta la misma media query.
- **Saltos de scroll largos**: si la distancia supera dos alturas del scroller, se salta al instante hasta la última pantalla y solo esa se anima con `smooth` (tope 600 ms). Nunca un desplazamiento suave de miles de píxeles.
- Sin librerías de animación: CSS, y Web Animations API solo si CSS no alcanza.

**Propuestas, sin fecha** (auditoría, «oportunidades»): plegar y desplegar secciones con `grid-template-rows 0fr→1fr` en `--dur-modal` `--ease-out` (sin animación en reduced-motion); cerrar el drawer arrastrándolo (sigue al dedo 1:1, cierra con > 0,11 px/ms o > 40 % del ancho, se puede agarrar a mitad de la animación; **nunca** un deslizamiento desde el borde para abrir: choca con el atrás de iOS).

---

## 13. Rendimiento percibido

- **Respuesta en el mismo frame que la acción.** Al enviar, el texto sale del campo y el mensaje se reserva antes de cualquier `await`; un botón que espera al servidor pasa a `aria-busy` al instante.
- **Sin optimismo sobre lo que decide el servidor**: cancelar, editar, revisar, mover tareas esperan su respuesta o su frame (`409` y frames deciden). Lo que la persona escribió nunca se pierde por un error.
- **Una lectura por página y después solo frames** (`/ws/acp`): nada de polling para lo que llega en vivo. Al reconectar, la página se relee.
- **Datos buenos sobre spinner**: una relectura no vacía la vista; un fallo deja lo último bueno marcado como desactualizado.
- **Sin saltos**: las cosas que llegan después (imágenes, contadores, avisos) tienen su lugar reservado o aparecen sin empujar lo que se está leyendo.
- **Listas con tope**: lo que puede crecer sin límite (preguntas en Pendientes, temas del rail) muestra una cantidad útil y «Ver N más» en el lugar; nunca se renderiza todo de una vez.
- **El hilo principal es de la persona**: el renderizador de Markdown es casi lineal y con presupuesto; listas largas con tope (5000 filas en diffs); nada pesado en cada tecla.

---

## 14. Invariantes de Shared Terminal

No se negocian. Un cambio visual que rompe una de estas reglas está mal aunque se vea mejor.

1. **Ningún cambio de vista envía `resize` al terminal ni abre un WebSocket.** Files, Git y Chat son overlays absolutos sobre `#terminal-area`; topic ⇄ Herramientas tampoco cambia la caja. Lo prueba `e2e/terminal-invariant.spec.ts`. Única excepción: «Tamaño del texto» envía **un** `resize`, porque es una acción explícita de la persona como achicar la ventana.
2. **Nunca `display: none` sobre el terminal** ni sobre un ancestro: anula la caja de xterm, lo reajusta y manda un resize de tmux a todos. Lo cubierto se oculta con `inert` (y `visibility: hidden` cuando hace falta), que no toca el layout.
3. **Nada le quita al terminal el foco, la selección ni el scroll.** Un toast, un frame en vivo o un re-render no mueven el foco; abrir y cerrar un diálogo devuelve el foco a donde estaba.
4. **Escribir no tiene latencia añadida**, ni en el terminal ni en el compositor: ningún handler por tecla que haga layout, red o re-render de la lista; los bytes del terminal van directo.
5. **La caja del terminal en el teléfono es constante entre vistas**: la barra de sesión y las pestañas tienen el mismo alto en todas.
   Los anchos que rodean al terminal no se animan ni se redondean a ciegas: un ancho que cae justo en el borde de una celda hace oscilar las columnas (ver el comentario de la sidebar en `modal.css`).
6. **`textContent` siempre**, nunca `innerHTML` con datos: todo el DOM se construye con `ui.el()` y nodos.
7. **Sin framework.** TypeScript, Vite y los componentes propios de `components/` y `ui.ts`.
8. **El backend autoriza.** La UI oculta o deshabilita por capacidad, pero nunca reemplaza un control del servidor.

---

## 15. Decisiones y sus razones

| Fecha | Decisión | Por qué | Fuente |
|---|---|---|---|
| 2026-10-31 | Overlays sobre el terminal, `inert`, test de invariante | Cambiar de vista no puede tocar tmux ni a otros espectadores | ui-unificada §5.1, §9 |
| 2026-10-31 | Destructivo irreversible = diálogo que pide escribir el nombre; sin Shift-click | Un atajo invisible borra sin querer | ui-unificada §9.5 |
| 2026-11-01 | Barra de sesión fusionada con el encabezado en el teléfono | Probado en iPhone: más espacio para el contenido, la caja del terminal no cambia | ui-unificada §9 |
| — | `dialog.ts` no usa `<dialog>` nativo | El top layer rompe la escala de capas; jsdom no lo implementa | `components/dialog.ts` |
| — | Paleta GitHub-dark conservada y tokenizada | Coherencia, no restyling | ui-unificada §6.4, `tokens.css` |
| 2026-11 | Un solo color para la acción principal (verde); azul para foco, selección y enlaces | Dos colores para lo mismo se leen como dos cosas | revisión-ui-2 §3 |
| 2026-12-02 | Una forma por significado en las señales; números solo para lo que te espera | Seis formas para tres significados; «200 resultados nuevos» tapaba las decisiones | #893 (R-A) |
| 2026-12-02 | Escala tipográfica de 6 pasos en rem, mínimo 13 px, interlineado de lectura | 34 tamaños sin jerarquía; presbicia; lo que está en px no escala | #896 (7351089855) |
| 2026-12-02 | Un solo gris (`--c-muted` #9da7b3), rojo de texto #ff7b72, `--c-faint` se elimina | `--c-faint` y el rojo no llegaban a AA en fila seleccionada | #896 (7351089855) |
| 2026-12-02 | Mensajes de la persona en sans; mono solo para código | El mono pesa y corta más líneas en el teléfono | #896 H24 |
| 2026-12-02 | «Tamaño del texto» global (100/112.5/125 %), un `resize` permitido | Un control para todo lo que se lee; el «Aa» queda para el terminal | #896 (7351089855) |
| 2026-12-02 | ⋯ anclado en escritorio, hoja en el teléfono | Un modal grande lejos del puntero para dos ítems | #896 H4 (pulido 2) |
| 2026-12-02 | Toasts abajo en el teléfono | Arriba tapaban la barra de sesión | #896 H17 |
| 2026-12-02 | Una acción sin backend no se muestra, ni deshabilitada | Un control sin función es ruido y promete algo falso | #893 |
| 2026-12-02 | Motion: animan diálogos, menús, hojas, drawer, toast y la presión de botones; nunca el cambio de vista, la navegación del teléfono ni los estados en vivo. Un solo juego de tokens (§12) | Lo ocasional explica de dónde viene; lo frecuente con animación se siente lento y el terminal no puede cambiar de caja | #118 (auditoría B) |
| 2026-12-02 | Base nativa del teléfono: sin destello al tocar, sin «tirar para recargar», hover solo con puntero fino, `:active` visible | En el teléfono se sentía como una web: destello celeste, filas con hover pegado, recarga al llegar arriba del hilo | #118 (A2/D1) |
| 2026-12-02 | Un solo estado de error por vista; una sola barra de conexión sobre el contenido | Git y Files mostraban errores crudos en inglés; con el servidor caído solo cambiaba un punto de 6 px | #118 (A3, A6) |

---

## 16. Antipatrones

- Hero, ilustraciones, gradientes decorativos, glassmorphism, brillos, «empty states» con dibujos: esto no es una landing.
- Un componente o una clase de botón nueva que hace lo mismo que una existente con otro padding.
- Colores, radios, fuentes o tamaños literales; `font-size` en px; texto por debajo de `--fs-xs`; `--c-dim` como texto.
- Azul como acción principal; color semántico para decorar; ámbar para algo que no espera a la persona.
- Números para actividad («12 nuevos»); badges que se acumulan.
- Hover como única pista; hover sin `(hover: hover)` en táctil; `title` como única explicación.
- Modal centrado para un menú de dos ítems en escritorio; menú flotante chico en el teléfono.
- `display: none` sobre el terminal; cualquier cambio de vista que mueva su caja.
- `transition: all`; animar layout; animar acciones de teclado; animaciones de más de 300 ms; `ease-in`; transiciones «push» entre pantallas del teléfono; un scroll suave de miles de píxeles.
- Mensajes crudos del servidor o en inglés en la UI («Request failed (502)»); un panel que contradice el error de al lado.
- Estado optimista para algo que decide el servidor; spinner que reemplaza datos buenos; ceros falsos mientras carga.
- Vaciar y reconstruir una lista en vivo (pierde foco y selección).
- `innerHTML` con cualquier dato.
- Opciones, ajustes o modos «por si acaso»; compatibilidad con una forma anterior.
- Copiar el look de Linear, Raycast u otra app.

---

## 17. Cómo se actualiza este documento

- Una decisión nueva entra con su razón en §15 y con la regla en su sección, en el mismo PR que la aplica o en uno de documentación.
- **Preferencias de la persona** (método de learn-taste): solo lo que la persona dijo, editó o confirmó; la regla a nivel de clase de componente, con valores y tokens; su porqué en sus palabras (si no lo dio, marcado *inferido* y confirmado antes de escribirlo); y un comentario `<!-- fecha: «sus palabras» -->` debajo. Si una regla escrita no alcanzó, se reescribe más estricta en vez de duplicarla.
- Lo que se puede detectar por código (un hex literal, un `font-size` en px, `transition: all`) conviene convertirlo en un chequeo en lugar de una frase más.
- Cuando se paga una deuda de §18, se borra su fila.

---

## 18. Deuda conocida

Medida sobre `origin/main` @ `78db571` (2026-12-02) y en la auditoría #118. Se paga cuando un PR toca el archivo; lo marcado con una tarea entra con ella: #108 Pulido 1; #120 lote 1 (fila por destinatario, base nativa, pestañas de Pendientes); #121 lote 2 (barra de conexión, estado de error); #122 lote 3 (nombres largos en el compositor, accesibilidad del tema); #123 lote 4 (motion); #112 R-B.

| Regla | No la cumplen | Dónde se paga |
|---|---|---|
| Escala `--fs-*`, sin px (§3) | `font-size` en px en `acp-chat`, `acp-topic`, `base`, `board`, `chat`, `mobile`, `projects`, `rail`, `terminal`, `terminal-panes` (`.css`); 40 tamaños distintos en todo el CSS | px → rem en #108; a tokens, por pantalla |
| Familias por token (§3) | listas propias de mono en `admin`, `dialog`, `files`, `git`, `keybar`, `modal`, `session-form`, `sidebar-sessions` | #108 (H9) |
| Un solo gris (§4) | `--c-faint` en 23 lugares; `--c-dim` como texto en `files.css` (separador «/» de la ruta) | #108 |
| Sin color literal (§4) | hex fuera de `tokens.css`: `admin` 13, `session-form` 11, `sidebar-sessions` 6, `files` 4, `actions` 3, `acp-chat`, `acp-topic`, `terminal-panes` 2, `dialog`, `git`, `modal`, `projects`, `sidebar`, `terminal` 1 | por pantalla |
| Radios por token (§5) | 118 `border-radius` en px | #108 (H8) |
| `select` con la regla del input (§6) | Herramientas (Agente, Workspace), Ajustes del agente | #108 (H10) |
| Botones: 2 tamaños × 3 variantes (§6) | ~18 clases de botón con alturas de 18 a 42 px; Admin sin `danger` | `danger` de Admin en #108; el resto por pantalla (H11) |
| Un estilo de enlace (§6) | cuatro estilos: tarjetas de Pendientes, «Ahora» del detalle de tarea, Tablero | #108 (H12) |
| ⋯ anclado en escritorio (§6) | ⋯ de la barra de sesión, filas y secciones de la sidebar, menú de la cuenta | pulido 2 (H4) |
| Un segmentado (§6) | tres implementaciones: `.acp-inbox-tabs` (`acp-topic.css`), `.files-seg` (`files.css`), `.tb-seg` (`board.css`) | por pantalla |
| Toasts abajo en el teléfono (§6) | `toast.css` (arriba en ≤ 768 px) | #108 (H17) |
| Áreas táctiles ≥ 44 (§5, §10) | tira de pestañas del terminal, × de diálogos, botones de Files, inputs de Sesión nueva, enlaces de una línea | #108 (H5) |
| Hover solo con puntero fino (§7) | 102 reglas `:hover` sin `(hover: hover)` | #120 en `base.css`, `rail.css`, `sidebar*.css`; el resto por pantalla |
| Base nativa del teléfono (§10) | `-webkit-tap-highlight-color` por defecto; `overscroll-behavior-y: auto` en `html`/`body`; sin `touch-action: manipulation` ni `:active` en `.btn` y filas | #120 |
| La acción de una fila no se sale (§6) | `.acp-rs` (`acp-topic.css`): la columna `auto` del nombre empuja «Revisar interrupción» fuera de la pantalla con un `@agente` largo | #120 |
| Pestañas de Pendientes (§6) | «Requiere tu decisión · N» corta el número a 360 px | #120 |
| Una barra de conexión (§7) | `main.ts` (solo el punto del encabezado; en el teléfono no se ve); `acpLiveBanner` en escritorio sobre la columna del rail | #121 |
| Un estado de error (§6) | `gitView.ts`, `filesView.ts`: línea roja con «Request failed (502)», el panel de diff contradice el error | #121 |
| Nombres largos en el compositor (§6) | menú «@» (avatares aplastados), menú «+» (filas de dos formas, estado en 3 líneas), chips «Para» (sin tope, desbordan sin señal) | #122 |
| Accesibilidad del tema (§11) | sin salto al compositor (18 paradas de Tab); la inicial del avatar se lee y los `article` no tienen nombre; anillo del navegador en `.acp-rs-check`, `.acp-link`, `#sidebar-toggle` | #122 |
| Pendientes que escala (§13) | una tarjeta de ~190 px por pregunta en el teléfono; todo se renderiza (4.454 nodos con 120 preguntas) | #112 |
| Rail con muchos temas | 40 temas empujan Equipo y Tareas ~1.400 px abajo; sin tope ni «ver más» | R-B (#112), con «Ordenar conversaciones» |
| Estabilidad del layout (§13) | CLS 0,18–0,25 en escritorio (secciones del rail, burbujas del tema) | **verificar** con fuentes reales antes de priorizar |
| Encabezados de sección iguales (§3) | sidebar («Proyectos») vs. rail («CONVERSACIONES») | H15, sin fecha |
| Punto de conexión solo con problema (§7) | `main.ts` (siempre visible) | H18, sin fecha |
| Ancho de sidebar con `clamp` (§9) | `modal.css` (296 px fijos) | #108 |
| `textContent` siempre (§14) | `main.ts`: alternar login/registro y la etiqueta del atajo usan `innerHTML` con literales | cuando se toque `main.ts` |
| Motion con tokens (§12) | diálogos, menús, hojas y Pendientes sin entrada ni salida; drawer `transform .2s ease` sin reduced-motion y fondo sin transición; toast sin salida; duraciones y curvas literales en `mobile`, `toast`, `chat`, `acp-chat`, `board`, `sidebar-sessions` | #123 |
| Motion: detalles (§12) | `chatScroll.ts`: scroll suave sobre toda la distancia (tope 1,5 s); `files-spin` sin reduced-motion | sin fecha |
| Una sombra para lo flotante (§5) | varias sombras distintas en menús, toasts y el drawer | por pantalla |
