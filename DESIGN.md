# DESIGN.md — sistema de diseño de Shared Terminal

La fuente de verdad de la identidad visual y de los criterios de diseño. Sale de lo que la app ya es (`frontend/src/styles/tokens.css`, el CSS y los componentes) y de las decisiones tomadas en `docs/design/` y en los issues #893, #896 y #907. No es un rediseño.

**Cómo se usa.**

- Antes de cambiar UI, leé las secciones que toca tu cambio. La skill del proyecto (`.claude/skills/shared-terminal-design/SKILL.md`) dice cuáles leer según la tarea y tiene el checklist de cierre.
- **Los valores mandan en `tokens.css`.** Las tablas de acá los explican. Si una tabla y `tokens.css` no coinciden, gana `tokens.css` y la tabla se corrige en el mismo PR.
- Donde el producto hoy no cumple una regla, la regla dice cuál es la forma correcta y la §18 lista la deuda (qué archivos no la cumplen). La deuda se paga **cuando un PR toca ese archivo**, no con un PR grande.
- **Cada regla tiene un ID estable** (`TYP-1`, `INV-2`, `DEC-14`…). Los PR, las revisiones, el checklist de la skill y las validaciones de @qa citan el ID en vez de parafrasear la regla. Un ID no se renumera ni se reutiliza: una regla que se elimina deja su número retirado.

| Prefijo | Sección | Prefijo | Sección |
|---|---|---|---|
| `TYP` | §3 Tipografía | `NAV` | §8 Navegación |
| `COL` | §4 Colores | `RSP` | §9 Responsive |
| `SPC` | §5 Espaciado y capas | `MOB` | §10 Móvil |
| `CMP` | §6 Componentes | `A11Y` | §11 Accesibilidad |
| `STA` | §7 Estados | `MOT` | §12 Motion |
| `PRF` | §13 Rendimiento percibido | `INV` | §14 Invariantes |
| `DEC` | §15 Decisiones | | |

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
- **Marca.** Solo el nombre, «Shared Terminal», en `--c-text` 600 (DEC-22).
- **Color del agente.** Su tono (`--acp-hue`) va solo en el avatar y el nombre; nunca en franjas, bordes ni fondos (DEC-21) El nombre siempre es `hsl(var(--acp-hue, 210) var(--agent-name-s) var(--agent-name-l))` (55 % / 70 %: ≥ 4,85:1 en todos los tonos y fondos; `agentNameContrast.test.ts`). Solo S y L son tokens: una variable con `var(--acp-hue)` adentro se resuelve en `:root`, sin tono.
- **Iconos.** Glifos tipográficos simples (`⋯ ‹ › ▾ ×`) y SVG inline con `currentColor`: el tablero (`taskIcons.ts`) y los adjuntos (`fileIcons.ts`: imagen, documento, video, archivo, clip, advertencia, y en Files más, nuevo y actualizar — el set del proyecto para archivos, Adjuntos II y Files). Nunca emoji como icono de interfaz (▶ ⚠ 🖼 se convierten en emoji de color en iOS). Las vistas compactas (Pendientes, citas recortadas) dicen una palabra en lugar del icono: «Imagen: login.png», «Video: grabacion.webm», «Archivo: informe.pdf». Un icono es decorativo (`aria-hidden`): lo que marca se dice en texto. No inventar un set nuevo por pantalla.

**No es:** una landing, un dashboard genérico de plantilla, un terminal disfrazado de retro, ni una copia de Linear/Raycast.

---

## 3. Tipografía y jerarquía

`TYP-1` **Familias** (`tokens.css`): `--font-ui: system-ui, sans-serif` y `--font-mono` (Cascadia Code, Fira Code, JetBrains Mono…). Toda familia se declara con estos dos tokens; ninguna lista propia de fuentes.

**Escala** (DEC-8). Todo en `rem` para que escale con «Tamaño del texto».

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

- `TYP-2` **Los tamaños salen de la escala.** Nada por debajo de 13 px (`--fs-xs`). Todo `font-size` es un `--fs-*`: ni px (no escala) ni rem o em sueltos (un escalón fuera de la escala). `lint:design` lo exige; una excepción va en la tabla de §18 con su motivo.
- `TYP-3` **Jerarquía con peso y color antes que con tamaño.** Dos tamaños vecinos de la escala alcanzan; si hace falta un escalón intermedio, la jerarquía está mal resuelta. Pesos: 400 texto, 500 controles, 600 títulos, nombres con novedades y chips; 700 solo en títulos de página.
- `TYP-4` **Mono solo para lo que es literal**: código, rutas, ramas, ids, comandos, terminal. Los mensajes de la persona van en sans (`--font-ui`, `white-space: pre-wrap`, `--fs-base`, `--lh-read`); solo lo que ella marca como código va en mono (H24, DEC-10).
- `TYP-5` **Largo de línea**: la columna de lectura de los chats es `--chat-col` (56rem); el texto corrido no ocupa todo el ancho de un monitor grande.
- `TYP-6` **Encabezados de sección del sidebar y del rail:** la forma `.sgroup` — chevrón (una sección que no se pliega no lo lleva ni deja su hueco: su nombre empieza en el borde de las filas), el nombre en minúscula, `--fs-xs`, 600, `--c-text`; un contador de inventario a su lado en `--c-muted` 400 (STA-11). Toda la cabecera pliega; el chevrón es la parada de Tab. Las **mayúsculas espaciadas** (`--fs-xs`, 600, `--c-muted`) quedan para los encabezados de sección fuera de esas dos columnas. Un mismo tipo de encabezado tiene la misma forma en toda la columna (H15).
- `TYP-7` **Copy.** Español rioplatense con voseo («Ponela en marcha», «Recargá»). Estados en minúscula («detenida», «trabajando»). Acciones de creación como sustantivo + «nuevo/a» («Sesión nueva», «Proyecto nuevo», «Conversación nueva»). Sin jerga interna ni nombres de funciones retiradas. El idioma de la jerga técnica (ACP, Runtime, Env) se resuelve con i18n (#842), no pantalla por pantalla.

`TYP-8` **«Tamaño del texto»** (DEC-11): `html { font-size: 100% | 112.5% | 125% }`, guardado en `localStorage` (`st:text-size`), aplicado antes de pintar por un script propio del mismo origen. Está en el menú de la cuenta: segmentado en escritorio, tres radios de 44 px en teléfonos ≤ 400 px. El terminal tiene su propio «Aa» (mide en px por las columnas de tmux); el editor de Files sigue el control global.

---

## 4. Colores semánticos

Valores en `tokens.css`. `COL-6` Cada color tiene **un** trabajo; usarlo para otro es un error.

**Superficies y texto**

| Token | Valor | Uso |
|---|---|---|
| `--c-bg` | `#0d1117` | Fondo de la app, del terminal y de los inputs. |
| `--c-surface` | `#161b22` | Barras, sidebar, rail, tarjetas, diálogos. |
| `--c-surface-2` | `#1c2128` | Controles (`.btn`), elementos elevados, segmentado. |
| `--c-border` / `--c-border-soft` | `#30363d` / `#21262d` | Líneas de estructura: barras, sidebar, tarjetas, menús, separadores; y el borde de botones, chips y segmentados (los identifica su texto y su relleno). |
| `--c-border-control` | `#6e7681` | Borde de los campos (input, select, textarea, el compositor): el único indicio de que ahí hay un control (≥ 3:1, COL-8). |
| `--c-text` | `#e6edf3` | Texto principal. |
| `--c-text-2` | `#c9d1d9` | Texto de lectura larga y controles no seleccionados. |
| `--c-muted` | `#9da7b3` | El **único** gris secundario: estados, horas, ayudas (DEC-9). |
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

- `COL-1` **Ningún color literal fuera de `tokens.css`.** Las variantes translúcidas se escriben `rgba(var(--c-*-rgb), α)` o `color-mix()` sobre un token.
- `COL-2` **Rojo como texto**: `--c-err-text` `#ff7b72` (≥ 5.68:1 en todos los fondos, incluida la fila seleccionada); fondos y bordes siguen en `--c-err`.
- `COL-3` **El color nunca es la única señal**: va con una palabra, una forma o el nombre accesible (§11).
- `COL-4` **El semántico va en el punto o el chip, no en el enlace.** Un enlace es siempre acento (H12).
- `COL-5` `theme.ts` lee `--c-bg`, `--c-text`, `--c-accent` y `--c-selection` para el tema de xterm: esos cuatro quedan definidos en `:root`.
- **Marcas de estado Git** (Files y la vista Git, #895 fase 2): letras sin relleno en `--c-muted` (M, A, U, D y el «•» de una carpeta con cambios); solo el conflicto `!` en `--c-err-text`. El ámbar dice «te espera» y el verde «vivo»: ninguno dice «modificado» (COL-6). La letra y el nombre accesible lo dicen, no el color (COL-3).
- Tema claro: fuera de alcance (solo preparado por los tokens).

`COL-7` **Uso permitido y contraste.** Qué puede ser cada token y su contraste medido sobre cada fondo de la app (`--c-bg` / `--c-surface` / `--c-surface-2` / fila seleccionada / mensaje de la persona). Un token que no dice «texto» no se usa como texto.

| Token | Rol | Texto | Fondo | Borde | Contraste como texto (bg / surface / surface-2 / seleccionada / persona) |
|---|---|---|---|---|---|
| `--c-text` | texto principal | sí | — | — | 16.0 / 14.6 / 13.7 / 12.0 / 12.6 |
| `--c-text-2` | lectura larga, controles no elegidos | sí | — | — | 12.3 / 11.2 / 10.5 / 9.2 / 9.6 |
| `--c-muted` | el único gris secundario | sí | — | sí (hover de control) | 7.8 / 7.1 / 6.6 / 5.8 / 6.1 |
| `--c-dim` | decorativo: separadores, reglas, guías | **no** | — | sí | 2.3 / 2.1 / 2.0 / 1.7 / 1.8 |
| `--c-accent` | foco, selección, enlace, «trabajando» | sí (enlaces) | `--c-accent-bg` | sí (foco) | 7.5 / 6.8 / 6.4 / 5.6 / 5.9 |
| `--c-ok` | vivo | sí | — | — | 7.4 / 6.8 / 6.4 / 5.6 / 5.9 |
| `--c-ok-bg` / `--c-ok-hover` | relleno de `.btn.primary` | — | sí, con `--c-white` encima (4.6 / 5.9) | — | — |
| `--c-warn` | te espera; el medidor de espacio desde el 90 % (CMP-19) | sí | translúcido; relleno de la barra del medidor | sí | 9.7 / 8.9 / 8.3 / 7.3 / 7.6 |
| `--c-err` | falló, destructivo | **no** (4.2 en fila seleccionada) | sí; relleno del medidor al 100 % (CMP-19) | sí | — |
| `--c-err-text` | rojo como texto (COL-2) | sí | — | — | 7.5 / 6.9 / 6.4 / 5.6 / 5.9 |
| `--c-border` / `--c-border-soft` | estructura; borde de botones, chips y segmentados | **no** | — | sí | 1.6 / 1.4 / 1.3 · 1.2 / 1.1 / 1.1 (decorativo) |
| `--c-border-control` | borde de campos | **no** | — | sí | 4.1 / 3.8 / 3.5 / 3.2 / 3.2 (≥ 3:1, WCAG 1.4.11) |
| `--c-white` | texto sobre relleno (`.primary`, avatar) | sí, solo sobre relleno | — | — | 4.6 sobre `--c-ok-bg` |

`COL-8` **Qué borde usar.** Si el borde es lo único que muestra que ahí hay un control (un campo donde se escribe o se elige: input, select, textarea, el compositor), va `--c-border-control`: ≥ 3:1 sobre los fondos (WCAG 1.4.11). Si al control lo identifican su texto, su ícono o su relleno (`.btn`, chips «Para:», pestañas, segmentados), o si es una línea que separa zonas (barras, sidebar, tarjetas, menús, separadores), va `--c-border` / `--c-border-soft`. El foco no cambia: borde `--c-accent` y halo. Checkbox y radio son nativos (`accent-color`) y no se tocan.

Los que sobran o faltan no se renombran ahora: van como deuda en §18 (COL-7).

---

## 5. Espaciado, densidad, forma y capas

**Espaciado** (`tokens.css`, rem):

| `--s-1` | `--s-2` | `--s-3` | `--s-4` | `--s-5` | `--s-6` |
|---|---|---|---|---|---|
| 4 px | 8 px | 12 px | 16 px | 24 px | 32 px |

`SPC-1` Los márgenes y rellenos nuevos salen de esta escala. 2 px y 6 px valen solo dentro de un control (gap de un chip, relleno de un segmentado).

`SPC-2` **Alturas de control.**

| Control | Puntero fino | Táctil (`pointer: coarse`) |
|---|---|---|
| `.btn` / `.input` / `select` | 32 px | 44 px mínimo |
| `.btn.sm` | 28 px | 44 px mínimo |
| `.btn.btn-icon` | 32 × 32 | 44 × 44 mínimo |
| Fila de lista (sidebar, rail, menú) | contenido + `--s-2` | 44 px |
| Chip / píldora | 20 px | 20 px (dentro de una fila de 44) |

`SPC-3` **Nunca menos de 40 px** de área táctil, aunque lo visible sea más chico: el área se agranda con un pseudo-elemento (`.chat-end::before`), no agrandando el dibujo.

`SPC-4` **Radios.** `--radius-xs` 4 px (piezas dentro de un control), `--radius-s` 6 px (botones, inputs, chips de fila), `--radius-m` 10 px (tarjetas, menús, segmentado), `--radius-l` 14 px (diálogos y hojas). Píldoras y avatares: `999px` / `50%`. Ningún radio literal, salvo uno: el compositor en táctil con el teclado cerrado lleva 22 px, la mitad de su renglón de 44, para seguir las esquinas de la pantalla junto a las que queda (#1662); con el teclado abierto vuelve a `--radius-m`.

`SPC-5` **Densidad.** El escritorio es denso (listas largas, filas de una línea con estado en gris) pero nunca a costa de `--fs-xs`. El teléfono es menos denso por el área táctil, no por letra más grande que la escala.

`SPC-6` **Elevación.** Plana por tono (§2). Una sombra para lo que flota: `0 6px 24px rgba(0, 0, 0, 0.45)`. El drawer del teléfono usa la suya lateral. No hay sombras para separar bloques dentro de una superficie.

`SPC-8` **Barras de scroll** (DEC-25). Finas, discretas y **siempre visibles** en todo contenedor con scroll, solo con puntero fino (en táctil quedan las del sistema). Pista de 10 px transparente y pulgar redondeado de 6 px visibles: `--c-dim` en reposo (2.3:1 sobre `--c-bg`, 2.1:1 sobre `--c-surface`), `--c-muted` al pasar el puntero, `--c-text-2` al arrastrar; largo mínimo de 32 px. Se definen una sola vez en `base.css`: `::-webkit-scrollbar` para Chromium y Safari, `scrollbar-width: thin` + `scrollbar-color` solo donde `::-webkit-scrollbar` no existe (Firefox), porque en Chromium esas propiedades anulan las reglas `::-webkit-`. Un contenedor no define su propia barra; ocultarla (`scrollbar-width: none`) solo vale donde la barra no informa nada (fila de chips «Para», migas de Files, xterm). Nunca se anima.

`SPC-7` **Capas** (`tokens.css`, de abajo hacia arriba; no se inventan z-index sueltos):

| `--z-hint` 10 | `--z-overlay` 20 | `--z-nav` 30 | `--z-page` 32 | `--z-drawer-backdrop` 34 | `--z-drawer` 35 | `--z-modal` 100 | `--z-toast` 110 |
|---|---|---|---|---|---|---|---|
| pistas del terminal | Files / Git / Chat | nav del teléfono | página de proyecto | fondo del drawer | drawer | diálogos | toasts |

---

## 6. Componentes y patrones de interacción

Antes de crear un componente, usá uno de estos. Un componente «parecido» para la misma función es deuda nueva.

**Cada ficha tiene los mismos campos, en este orden:** Para qué · No se ocupa de (y quién sí) · Variantes · Estados · Teclado y foco · Hacé / no hagas («usá X en lugar de Y») · Lo verifica. Un campo que no aplica se omite. Una brecha conocida va como «Brecha:» con su fila en §18.

### Patrón crudo → componente que corresponde

| Si estás por escribir… | Usá | Ficha |
|---|---|---|
| `confirm()`, `alert()` o `prompt()` nativos | `confirmDialog` / `alertDialog` / `promptDialog` | CMP-4 |
| un `<dialog>` o un modal propio | `components/dialog.ts` | CMP-4 |
| un menú desplegable a mano, o un modal con dos botones grandes | `components/actionMenu.ts` | CMP-5 |
| un div con spinner, «Cargando…» o una línea roja suelta en una vista | `stateBox` | CMP-7 |
| un aviso que se va solo o un banner temporal | `components/toast.ts` | CMP-6 |
| una clase de botón nueva para cambiar color, alto o peso | `.btn` / `.sm` / `.primary` / `.danger` / `.btn-icon` | CMP-1 |
| un badge de estado con su propio color | `.chip` + `tone-*` | CMP-8 |
| 2–3 botones con uno «activo» | el segmentado de `.acp-inbox-tabs` | CMP-9 |
| `innerHTML`, o vaciar y reconstruir una lista en vivo | `ui.el()` + `ui.syncChildren` | CMP-12, INV-6 |
| un color, un `font-size` o un radio literal | el token de §3–§5 | COL-1, TYP-1, SPC-4 |

### CMP-1 Botones (`base.css`)

- **Para qué:** ejecutar una acción.
- **No se ocupa de:** navegar (enlace, CMP-2); elegir entre opciones excluyentes (segmentado, CMP-9); mostrar un estado (chip, CMP-8).
- **Variantes:** dos tamaños × tres variantes: `.btn` / `.btn.sm` × normal / `.primary` / `.danger`, más `.btn-icon` para un icono solo.
  - `.primary` (verde) es **la acción principal de la superficie, una sola por superficie**. El azul no es acción principal (DEC-6).
  - `.danger`: texto rojo y fondo transparente, borde rojo al pasar el puntero. Toda acción destructiva lo lleva, también en Admin.
- **Estados:** los de §7. **Ocupado**: `aria-busy="true"` muestra el spinner del botón y lo deshabilita; el texto no cambia de ancho. En táctil, `touch-action: manipulation` y `user-select: none` en el control (nunca en `body`).
- **Teclado y foco:** `<button type="button">`; el anillo de STA-4.
- **Hacé / no hagas:**
  - Usá `.btn.sm` en lugar de una clase propia con otro alto. Las clases de una pantalla sirven solo para el layout (márgenes, posición), nunca para el color, el alto o el peso (H11).
  - Para lo irreversible, usá `confirmDialog` pidiendo escribir el nombre o la cantidad en lugar de Shift-click o `confirm()` (DEC-2).
- **Lo verifica:** `e2e/controls.spec.ts` (alturas con puntero y táctil, anillo de foco), `e2e/dialogs.spec.ts` (confirmación que pide el nombre), `e2e/a11y.spec.ts`.
- **Brecha:** clases de botón con alturas propias (§18).

### CMP-2 Enlaces (H12)

- **Para qué:** ir a otro lugar.
- **No se ocupa de:** ejecutar una acción (botón, CMP-1).
- **Variantes:** dentro del texto, acento sin subrayado y subrayado al pasar el puntero. Para navegar a otro panel o pantalla, texto + chevrón (`Abrir ›`).
- **Teclado y foco:** `<a href>` cuando navega (A11Y-4).
- **Hacé / no hagas:** usá el acento en lugar de un color semántico: el tono va en el punto o el chip, no en el enlace (COL-4). Nunca subrayados de color.
- **«Abrir ↗» es la única forma de enlace a otra pestaña** (`previewPorts.openLink`, #149): `target="_blank" rel="noopener"`, el nombre accesible dice qué abre y dónde («Abrir el puerto 20074 de ci-cache en una pestaña nueva»), la URL va solo en el `title` y en «Copiar enlace», nunca como texto. Una preview de puerto aparece junto al trabajo dueño del rango (`portBase`…`+99`; fuera de todo rango, «principal»): la franja de Herramientas, la fila del trabajo en el rail (solo con un puerto que abre), Resumen («↗») y «Puertos expuestos». Nada se comprueba antes del clic; exponer sigue siendo explícito y privado por defecto.
- **Lo verifica:** sin test propio.
- **Brecha:** estilos de enlace propios fuera de `.tb-cta` (§18).

- **Excepción (DEC-40):** el **dominio** de una URL externa se muestra como texto («docs.github.com · Abrir ↗», la URL entera en el `title`) cuando es la fuente de algo que se va a tomar por cierto: la Fuente de una entrada de conocimiento (CMP-24). Dice de dónde viene el texto.

### CMP-3 Inputs y `select`

- **Para qué:** que la persona escriba o elija un valor en un formulario.
- **No se ocupa de:** el compositor del chat (`acpThread.ts`); el select de la barra de Herramientas (`.tools-select`), cuyo alto es parte de la caja del terminal (INV-5).
- **Variantes:** `.input`; todo `select` sigue la misma regla (`:where(select:not(.tools-select))` en `base.css`).
- **Estados:** 32 px, fondo `--c-bg`, borde `--c-border-control`, radio `--radius-s`. Foco: borde acento y halo `0 0 0 3px var(--c-accent-bg)`. Error: `aria-invalid="true"` (borde rojo) y el mensaje en texto debajo. Táctil: 44 px y 16 px de letra (iOS no hace zoom).
- **Teclado y foco:** cada campo con su `<label>`; el anillo de STA-4.
- **Hacé / no hagas:** usá `aria-invalid` + el texto debajo del campo en lugar de solo un borde rojo o un toast.
- **Lo verifica:** `e2e/controls.spec.ts`, `e2e/new-agent-form.spec.ts` (`aria-invalid`), `e2e/a11y.spec.ts`.

### CMP-4 Diálogos (`components/dialog.ts`)

- **Para qué:** una decisión o un formulario que interrumpe. **Es la única forma de abrir un modal.**
- **No se ocupa de:** las acciones de un objeto (menú, CMP-5); confirmar algo que ya pasó (toast, CMP-6).
- **Variantes:** `confirmDialog`, `promptDialog` y `alertDialog` reemplazan a los nativos. Escritorio: tarjeta centrada. Teléfono: hoja a pantalla completa con su scroll interno.
- **Estructura:** `dialogShell({ title, className, cardClass, headerClass, titleId, closeLabel })` arma la caja de todo diálogo armado en TS: `.modal` > `.modal-backdrop` + `.modal-card[role=dialog][aria-modal][aria-labelledby]` > `.modal-header` (el `<h2>` y la ×, «Cerrar» por defecto). El llamador agrega su cuerpo a `card` y se la pasa a `createDialog`, que pone el comportamiento. No armes esa caja a mano. Quedan fuera los modales estáticos de `index.html` y el visor de `sharedViewer.ts`, que no tiene cabecera.
- **Estados:** entrada y salida de la receta de §12.
- **Teclado y foco:** la pila (Escape y el fondo cierran solo el de arriba), el foco atrapado y devuelto al que lo abrió, `inert` en lo cubierto, `[data-close-modal]`, `role="dialog"` + `aria-modal` (A11Y-3, A11Y-4).
- **Hacé / no hagas:** usá `dialog.ts` en lugar de `<dialog>` nativo: el top layer rompe la escala de capas y jsdom no lo implementa (DEC-4).
- **Lo verifica:** `components/dialog.test.ts`, `e2e/dialogs.spec.ts` (un Escape por diálogo, foco devuelto, Tab atrapado).

### CMP-5 Menús de acciones (`components/actionMenu.ts`)

- **Para qué:** las acciones de un objeto detrás de un `⋯`. Un `⋯` siempre abre un `actionMenu`.
- **No se ocupa de:** elegir un valor (select o segmentado); navegar (enlace).
- **Variantes:** escritorio (≥ 769 px), **anclado** al botón que lo abre (`anchor`; `anchorAlign: "end"` para el ⋯ de una fila), 15rem de ancho (sigue a TYP-8). Teléfono (≤ 768 px): el mismo menú **anclado a lo ancho**, con 8 px por lado (MOB-9). Se abre debajo de la fila o encima; si no entra en ningún lado pero sí en la ventana, se mueve para verse entero (en el teléfono puede tapar la fila; en escritorio se pone al lado del ⋯); solo uno más alto que la ventana tiene scroll interno, con todo el alto disponible.
- **Estados:** un ítem deshabilitado deja su razón visible debajo. Lo destructivo va al final, separado (`sepBefore`) y con `kind: "danger"`.
- **Teclado y foco:** ítems con `role="menuitem"`; flechas; Escape cierra y devuelve el foco.
- **Hacé / no hagas:** en escritorio, usá el menú anclado en lugar de un modal centrado de tarjetas grandes para dos ítems (H4, DEC-12); en el teléfono, el menú a lo ancho en lugar de un menú flotante chico; nunca una caja con la mitad de las acciones escondidas cuando la ventana tiene lugar (#325).
- **Lo verifica:** `e2e/actions.spec.ts`, `e2e/a11y.spec.ts`. Sin test unitario.
- **Brecha:** ⋯ que todavía no se anclan en escritorio (§18).
- **El ⋯ de un mensaje (#147):** todo mensaje de un tema tiene ⋯ («Copiar enlace», «Guardar» / «Quitar de guardados»; editar y cancelar solo mientras espera). Con puntero fino se ve al pasar o con foco dentro del mensaje; el de un mensaje que espera, siempre; al tacto, siempre, en `--c-muted`. Debajo de «Guardar» / «Quitar de guardados» va «Guardar como conocimiento…» (DEC-36), solo en un mensaje con texto de un tema de proyecto (de la persona, la respuesta de un agente o una consulta, con su respuesta si la tiene); nunca en una nota de Shared Terminal. Abre CMP-25 con la fuente fija.
- **«Contexto que recibió @x…»** (borrador, DEC-41): después de «Copiar enlace», solo en un mensaje que el backend marcó con el contexto que se le agregó al empezar la sesión del agente. Abre un diálogo de solo lectura (CMP-4) con el bloque **literal**, tal como fue (sin Markdown ni secciones), con tipografía de lectura en `--fs-s`; la ayuda fija «Esto es lo que Shared Terminal le agregó al mensaje; el resto de su contexto es la conversación.» va arriba de las acciones, sin superponerse; «Copiar» y «Cerrar» a la derecha, con el gap de los diálogos, fijos abajo en la hoja del teléfono (MOB-8). Lo verifica `e2e/continuation.spec.ts`.

### CMP-6 Toasts (`components/toast.ts`)

- **Para qué:** confirmar algo que ya pasó («12 temas marcados como leídos») o un error transitorio con «Reintentar».
- **No se ocupa de:** decisiones (diálogo, CMP-4); errores que dejan una vista sin datos (`stateBox`, CMP-7); la conexión (STA-10).
- **Variantes:** escritorio, abajo a la derecha; teléfono, abajo, sobre la key bar (DEC-13).
  - **Con «Deshacer»**, para una acción reversible que se hizo sin confirmar (eliminar de la Biblioteca): 8 s, y «Deshacer» revierte con una request (DEC-28). El reloj se detiene mientras el foco o el puntero están sobre el aviso y vuelve a empezar cuando salen: con lector de pantalla o teclado, 8 s no alcanzan.
- **Estados:** como mucho 4 visibles; un mensaje repetido renueva su tiempo.
- **Teclado y foco:** región `aria-live`; **nunca toman el foco** (INV-3). Su acción se alcanza con Tab.
- **Hacé / no hagas:** usá `stateBox` en lugar de un toast si la vista quedó sin datos. Texto sin jerga.
- **Lo verifica:** `components/toast.test.ts` (la pausa con foco), `e2e/phone-chrome.spec.ts` (posición sobre la key bar), `e2e/shared-library-manage.spec.ts` (Deshacer alcanzable con teclado después de 8 s).

### CMP-7 Estado de una vista (`ui.ts` → `stateBox`)

- **Para qué:** cargando, vacío, error o info de una vista entera o de un panel (el árbol de Files, el diff de Git, el hilo de una conversación, una sección de Ajustes).
- **No se ocupa de:** el error de un campo (CMP-3); un error transitorio (toast, CMP-6); la conexión (STA-10); la línea de una lista vacía dentro de una sección, un menú o un diálogo («Sin secretos todavía.», «Elegí a quién con + o @»), que sigue siendo una línea de texto `--c-muted`.
- **Forma:** una sola, `.state-card` (`styles/base.css`): centrada en el espacio que le deja su contenedor, un título opcional (`h3`, `--fs-base`, `--c-text`), una frase (`--fs-s`, `--c-muted`, nunca más chica) y como mucho una acción debajo. En Ajustes (`.pset`) se alinea a la izquierda, con menos aire. El error no es rojo: lo dice su título.
- **Variantes:** `stateBox(kind, words, ...actions)`, con `kind` `loading` (spinner delante de la frase), `empty`, `info` o `error`; `words` es la frase sola o `{ title, text, detail? }`. Un error siempre lleva título (el tipo lo exige) y, si se puede reintentar, `retryButton(fn)` («Reintentar», `.btn.sm.primary`). Siempre `role="status"`, también el error: las vistas reconstruyen la caja en cada repintado y un `alert` se anunciaría otra vez cada vez.
- **Estados:**
  - **Vacío:** dice qué falta y ofrece la primera acción útil (un proyecto sin agentes ofrece agregar uno).
  - **Error, uno solo por vista** (el del Tablero es el modelo): un título que dice qué no se pudo («No se pudo leer el repositorio»), una frase en español con lo que pasó y qué hacer («El servidor respondió con un error (502). Reintentá en unos segundos.») y «Reintentar». El mensaje crudo del servidor o de `fetch` («Request failed (502)») va solo al `title`, por `detail`. Mientras la lista falla, lo que depende de ella queda vacío: ningún panel vecino dice algo que contradiga el error («Elegí un archivo…»).
- **Hacé / no hagas:** usá `stateBox` en lugar de un div con spinner, una línea roja con el mensaje del servidor o una caja de vacío propia con su clase.
- **Lo verifica:** `e2e/a11y-patterns.spec.ts` (el patrón: `role="status"`, título, frase y «Reintentar» con teclado), `e2e/task-board.spec.ts` (el error del Tablero), `e2e/connection-errors.spec.ts` (Files y Git sin conexión).

### CMP-8 Chip de estado (`.chip`, `base.css`)

- **Para qué:** el estado de una sesión, un agente o una tarea.
- **No se ocupa de:** algo que se toca (un chip de destinatario, CMP-10, es un objeto editable; no se mezclan); contar lo que espera a la persona (la píldora de STA-11).
- **Variantes:** **un chip, cinco tonos**: punto + palabra, 20 px. `tone-ok` vivo · `tone-busy` trabajando · `tone-warn` te necesita (el único ámbar) · `tone-err` falló · `tone-off` sin señal o detenida (punto hueco). Con fondo en las barras; `.bare` (sin fondo) en filas y mensajes.
- **Estados:** no es interactivo. Las palabras son fijas: las siete de `acpModel.teamState` y detenida / terminada / falló (STA-11).
- **Hacé / no hagas:** usá `.chip` + un tono en lugar de un badge con su propio color. El color nunca es la única señal (COL-3).
- **Lo verifica:** `e2e/controls.spec.ts` (punto lleno o hueco), `e2e/sidebar-agents.spec.ts`.

### CMP-9 Segmentado

- **Para qué:** 2–3 opciones mutuamente excluyentes.
- **No se ocupa de:** más de tres opciones (`select`); acciones (botones).
- **Variantes:** sobre `--c-surface-2`, radio `--radius-m`, relleno 3 px; la elegida en `--c-bg` con borde y peso 600. Teléfono ≤ 400 px: radios de 44 px cuando no entra («Tamaño del texto»).
- **Teclado y foco:** según lo que hace. Si **cambia de panel**, `role="tablist"` + `aria-selected` (Pendientes); si **cambia el modo del mismo contenido**, botones con `aria-pressed` (Vista previa / Fuente). Flechas ←→ mueven la selección.
- **Hacé / no hagas:** una implementación nueva reutiliza la de `.acp-inbox-tabs` en lugar de escribir otra.
- **Lo verifica:** `e2e/inbox-tabs.spec.ts`, `e2e/actions.spec.ts`, `e2e/text-size.spec.ts`.
- **Brecha:** tres implementaciones (§18).

### CMP-10 Chips de destinatario y menciones

- **Para qué:** «Para:» del compositor: a quién va el mensaje.
- **No se ocupa de:** mostrar un estado (chip de estado, CMP-8).
- **Variantes:** chips (`.acp-chip`) que se quitan con su ×, menú `@` anclado y «Todo el equipo».
- **Nota bajo el campo:** «Llega a @a, @b, a cada uno por separado.» solo cuando la persona cambió los destinatarios del tema y van a todo el equipo; con los del tema (los que el servidor guardó) el chip ya lo dice y la línea no aparece. Se va al enviar.
- **Estados:** con nombres largos (un `@agente` puede tener 32 caracteres) el nombre del chip se corta en `14ch` con «…» y `title`; si la fila de chips desborda, una máscara de degradé de 16 px en el borde dice que se puede deslizar. En los menús, los avatares no se encogen (`flex-shrink: 0`) y cada fila tiene un alto fijo (40 px con puntero, 44 táctil) con el estado siempre en la segunda línea, en una línea y con «…».
- **Lo verifica:** `e2e/acp-composer.spec.ts`.
- **Brecha:** nombres largos en el compositor (§18).

### CMP-11 Filas de lista

- **Para qué:** un objeto en una lista (sidebar, rail, menús, Pendientes).
- **Variantes:** avatar o punto a la izquierda, nombre (`--fs-m`), línea de estado en gris (`--fs-s` / `--fs-xs`), señal a la derecha (§7).
- **Estados:** en una fila con nombre y acción, **la acción nunca se sale de la pantalla**: la columna del nombre es `minmax(0, max-content)` (nunca `auto`) y se corta con «…» y `title`; si a ≤ 480 px no entra, la acción pasa a su propia línea. Un `.btn` no se encoge, así que lo que cede es el texto.
- **Teclado y foco:** toda la fila es el objetivo; su ⋯ es un botón hermano, no anidado. El nombre accesible repite con palabras lo que dicen las formas (A11Y-5).
- **Fila de conversación (rail):** siempre **dos líneas**, para que la lista tenga ritmo. Arriba, el título en `--fs-m` y la hora de su última actividad a la derecha (`--fs-xs`, cifras tabulares). Abajo, el estado en su tono si lo hay («espera tu decisión · @arq», «ejecución interrumpida · @qa», «@dev trabajando… · trabajo ci-cache»); si no, a quién va («@arq, @dev» o «todo el equipo»). Leída: `--c-text-2`, 400; con novedades: `--c-text`, 600, y su hora en `--c-text-2`. El punto azul a la izquierda dice que un agente trabaja o espera turno ahí (STA-11). Su ⋯ es la misma lista de acciones que el ⋯ del encabezado del tema (una lista por objeto): con puntero fino ocupa el lugar de la hora al pasar el puntero o con el foco; en táctil está siempre (44 px) y la hora pasa a la segunda línea. Archivar y Eliminar se muestran deshabilitados con su razón cuando el rail ya sabe que el tema está en uso (pregunta abierta, mensaje corriendo o en cola, trabajo sin limpiar); lo demás lo dice el 409.
- **Hora en una lista:** un solo formato, `format.listTime`: «10:27» hoy, «ayer», el día de la semana («vie») dentro de la semana, «2 dic» después (con el año si no es el actual: «2 dic 2025»). Días de calendario en la zona del navegador, no tramos de 24 h. El `title` da la fecha completa (`libraryDate`).
- **Lo verifica:** `e2e/sidebar-tree.spec.ts`, `e2e/project-rail.spec.ts`.

### CMP-12 Re-render sin romper lo que la persona tiene en la mano

- **Para qué:** las listas que reciben frames en vivo.
- **Variantes:** `ui.syncChildren`: un nodo que no cambió no se toca, así el foco, la selección de texto, un `<select>` abierto o un `<details>` sobreviven.
- **Hacé / no hagas:** usá `syncChildren` en lugar de vaciar y reconstruir un contenedor que la persona puede estar usando.
- **Lo verifica:** `e2e/acp-topic.spec.ts`, `e2e/races.spec.ts`.

### CMP-17 Selección múltiple

- **Para qué:** aplicar una acción a varios elementos de una lista (la Biblioteca; Files y Pendientes cuando la sumen).
- **No se ocupa de:** elegir un destino (selector) ni filtrar (los filtros de la lista).
- **Variantes:** lista (la Biblioteca, `sharedLibrary.ts`) y árbol (Files).
- **Estados:** se entra con «Seleccionar» (la entrada visible, y la única en el teléfono). En el modo, cada fila muestra una casilla en una columna reservada (nada se corre) y un clic en la fila marca en lugar de abrir. La barra dice «Ninguno seleccionado» (la acción deshabilitada), «3 seleccionados» o, pasado el tope del backend, «Seleccioná hasta 200». Se sale con «Cancelar», con Escape o al terminar una acción sin omitidos. Escritorio: la barra sobre la lista; teléfono: abajo, sobre el área segura.
- **Teclado y foco:** las casillas son `checkbox` con «Seleccionar *nombre*»; Shift+clic marca un rango desde la última marcada; Ctrl/⌘+A marca **lo cargado**, no todo el resultado, y la barra lo dice («50 seleccionados (los cargados)»); el contador de la barra es `aria-live`.
- **Hacé / no hagas:** usá «Seleccionar» + casillas en lugar de modificadores como única forma de entrar. La acción de la barra no es `.primary`; eliminar es `.danger`.
- **Lo verifica:** `e2e/shared-library-manage.spec.ts`.

### CMP-18 Resultado de un lote

- **Para qué:** decir qué pasó con una acción sobre varios elementos (`{done, skipped}`) cuando no se hizo con todos.
- **No se ocupa de:** el éxito completo (toast, CMP-6); un error de la request entera (toast con el error).
- **Variantes:** una franja en el lugar, sobre la lista: «Se eliminaron 3 de 5. Estos 2 no:» y cada omitido con su motivo en texto («evidencia.zip — Ya no existe»), con «Cerrar». La misma forma para la Biblioteca, Files y Pendientes.
  Un restaurar donde solo faltó lugar lo dice así: «3 restaurados. 2 no entran:», cada uno con «pesa A, quedan B»; B es el espacio que queda después de lo restaurado, el mismo para todos los que no entran (se restaura del más chico al más grande).
- **Estados:** lo omitido queda marcado en la selección, para reintentar o actuar sobre ello. La franja se va con la próxima acción, otra pestaña u otros filtros.
- **Teclado y foco:** un lote, `role="status"`, y el foco va a la fila siguiente. Un solo archivo que no se pudo: `role="alert"` y el foco queda en su fila (en Eliminados, su «Restaurar»).
- **Hacé / no hagas:** los motivos son palabras fijas, nunca el código del servidor.
- **Lo verifica:** `e2e/shared-library-manage.spec.ts` (un lote parcial con `not-found`; restaurar sin cupo, uno y un lote).

### CMP-19 Medidor de espacio — `sharedMeter.ts`

- **Para qué:** cuánto de un tope se usa (el espacio de los archivos de un proyecto).
- **No se ocupa de:** el progreso de una tarea (barra de progreso, `role=progressbar`); contar lo que espera a la persona (la píldora de STA-11).
- **Variantes:** una frase y una barra de 6 px. La Biblioteca (bajo el subtítulo) y «Ajustes del proyecto» (sección Biblioteca).
- **Estados:** la frase es la misma en pantalla y en `aria-valuetext` (`sharedMeter.meterText`):
  - **Neutro**: barra `--c-muted` sobre `--c-border-soft`, frase `--c-muted`: «Usa 1,2 GB de 2 GB».
  - **Desde el 90 %**: barra y frase `--c-warn` (COL-7: solo la persona puede liberar espacio, es «te espera»): «Usa 1,8 GB de 2 GB · queda poco espacio: eliminá archivos que ya no uses.».
  - **Al 100 %**: la barra `--c-err` y la frase `--c-err-text` (`--c-err` no es apto para texto: 4,2:1 en una fila seleccionada): «Sin espacio (usa 2 GB de 2 GB): los adjuntos nuevos no se suben. Eliminá archivos que ya no uses.».
  - **Lo eliminado se dice aparte**, después del uso: «Usa 1,2 GB de 2 GB · además, 180 MB en eliminados». No cuenta para el tope (se puede restaurar), pero ocupa disco hasta «Liberar espacio», que vive en la pestaña Eliminados y no en el medidor, porque liberar no baja la cuota.
  - **Restaurar sin cupo**: se restaura lo que entra (el más chico primero) y lo demás va a la franja de CMP-18. Con un solo archivo, la franja dice «No hay espacio para restaurar *nombre* (pesa 180 MB, quedan 40 MB). Eliminá otro archivo primero.».
  - **Sin el dato no se dibuja**: nunca «0 B».
- **Teclado y foco:** `role="meter"` con `aria-valuemin`, `aria-valuemax`, `aria-valuenow` y `aria-valuetext` igual a la frase; la frase visible es `aria-hidden` para no leerse dos veces. El color nunca es la única señal (COL-3): la frase cambia.
- **Lo verifica:** `e2e/shared-library-manage.spec.ts` (50 %, 92 %, 100 % y sin dato).

### CMP-20 Búsqueda (diálogo) — `searchDialog.ts`

- **Para qué:** encontrar temas, tareas, mensajes y archivos de todos los proyectos (#147, diseño #141 §1).
- **No se ocupa de:** buscar dentro de un tema (la barra en el lugar, abajo); buscar archivos de una sesión (Files).
- **Variantes:** escritorio, tarjeta de 40rem a 12vh del borde de arriba; teléfono, hoja a pantalla completa con «Cancelar» a la derecha del campo y los filtros plegados en «Filtros».
- **Estados:** campo vacío o de 1 carácter (la frase y «Guardados ›»), «Buscando…», resultados (los anteriores quedan a la vista con «Buscando…» en la línea, STA-6), sin resultados (con «Buscar también en el Archivo y los proyectos archivados»), error con «Reintentar» (CMP-7), «Ver N más» que falla en su grupo.
- **Teclado y foco:** el campo es un `input` con `role="combobox"`, `aria-expanded`, `aria-controls` y `aria-activedescendant` sobre un `listbox` con un `role="group"` por tipo. A diferencia de A11Y-13 (un `textarea`), un `input` sí puede ser combobox. ↑↓ cruzan los grupos, Inicio/Fin van a los extremos, Enter abre, «Ver N más» es una opción más y deja el foco en el primer resultado nuevo. Escape vacía el campo y, vacío, cierra. Un `role=status` dice «N resultados en G grupos».
- **Hacé / no hagas:** lo que coincide va en negrita (COL-3), armado con nodos desde los rangos del backend sobre el texto original; nunca `innerHTML` (INV-6). Los grupos van siempre en el orden Temas · Tareas · Conocimiento · Mensajes · Archivos (Conocimiento, DEC-36: texto curado, pesa más que un mensaje suelto); uno vacío no se dibuja. Una fila de Conocimiento lleva la línea de CMP-24 (estado, categoría, proyecto o «global», autor y verificación, fecha), que se parte sin cortarse, y un fragmento del texto si la coincidencia está solo ahí; «Incluir reemplazadas e invalidadas» va en Filtros.
- **Lo verifica:** `e2e/search.spec.ts`, `searchResults.test.ts`.

### CMP-21 Tarjeta de un archivo compartido — `sharedMedia.ts` (`fileCard`)

- **Para qué:** un archivo compartido que no es imagen ni video en el hilo (un agente lo nombra `[texto](shared:<id>)`; la persona lo adjunta): qué es y qué se puede hacer con él.
- **No se ocupa de:** las imágenes con `![…]` (marco de alto fijo, tira) ni los videos (su marco, `sharedVideo.ts`); la Biblioteca (filas, CMP-11).
- **Variantes:** chip de tipo (icono de `fileIcons.ts` y la extensión: «PNG», «PDF»; «ARCHIVO» si no se sabe), el nombre a `--fs-m` que nunca se corta (parte en varias líneas; salvo la tarjeta que lee su registro, abajo), una línea a `--fs-xs` `--c-text-2` con el tamaño y el texto que escribió el agente (si no es el nombre), en ese orden para que el tamaño siempre entre, cortada con «…» y entera en su `title`; debajo, a lo ancho, «Abrir» y «Descargar» (`.btn sm`, 36 px; 44 en el teléfono).
- **Estados:**
  - **El texto nombra un tipo** (`informe.pdf`): se dibuja de una vez.
  - **El texto no nombra un tipo** (`[captura del login](shared:7)`, #598): el texto tal cual, «ARCHIVO» y solo «Descargar» hasta que llega el registro (`GET /acp/shared/:id/meta`), leído cuando la tarjeta se acerca a la vista (300 px), una vez por id. Con él: el nombre real, su tipo y el tamaño, y «Abrir» según el tipo real.
  - **«Abrir» solo si muestra el archivo** (`openWith`, `sharedRefs.ts`): imagen → visor de imágenes, MD/JSON/TXT/LOG/CSV → visor de texto, PDF → pestaña del navegador. Un ZIP (o lo que no tiene visor) lleva solo «Descargar»: nunca un «Abrir» que descarga. Lo mismo en la Biblioteca (la fila y el ⋯).
  - **Ya no está** (404): «*nombre* ya no está disponible» en lugar de los botones.
  - **El registro no se pudo leer:** queda «Abrir», que lee el contenido y su tipo decide (una imagen va al visor).
- **Hacé / no hagas:** ningún estado cambia el alto de la tarjeta (el ancla de lectura, MOB-6). La que lee su registro (clase `by-record`) reserva desde el primer dibujo dos líneas de nombre y la línea del registro, y su nombre (el texto antes, el nombre real después: cualquiera puede ser el más largo) se corta en el medio pasados 28 caracteres (`middleCut`: el principio y la extensión a la vista; lo que entra en dos líneas a 320 px dentro de una lista), entero en su `title` y en las etiquetas de «Abrir» y «Descargar». Es la única excepción a «el nombre nunca se corta». El texto de «ya no está» ocupa el alto de los botones. Una tarjeta nunca se convierte en un marco de imagen al llegar su registro (sería otro alto): la imagen se ve con «Abrir».
- **Lo verifica:** `e2e/shared-files.spec.ts` («a link whose text names no type…»), `sharedMedia.test.ts`, `sharedRefs.test.ts` (`openWith`).

#### Receta: barra de búsqueda en el lugar — `topicSearch.ts`

Para buscar dentro de lo que se está leyendo sin taparlo (un tema): una barra bajo la cabecera con el campo, «N de M» (`role=status`), Anterior/Siguiente (↑ ↓, 44 px en el teléfono) y ×. Enter va al siguiente y Shift+Enter al anterior; Escape o × la cierran y devuelven el foco a lo que la abrió, con el hilo donde quedó. La coincidencia actual lleva un anillo interior de 2 px `--c-accent` en su burbuja (nunca en toda la fila); no se marca la palabra dentro del texto (Markdown ya renderizado). El mismo criterio vale para el resalte de un mensaje al que se salta (enlace, resultado, «↑ Tu último mensaje»): la burbuja, sin cambiar su fondo ni sus esquinas.

#### Receta: mensaje de agente plegado — `chatFold.ts`, `acpThread.ts` (#406)

En un tema, lo que un agente le dice a otro (pedido, aviso, consulta y su respuesta) se lee como un chat: el primer bloque de su Markdown, con tope de 4 líneas en el teléfono y 6 en escritorio (≥ 769 px; `--fold-lines`), cortadas con «…», y justo debajo «Ver detalle (N párrafos, código) ▾» («1 párrafo» en singular; el código sin número), enlace en acento, `button` con `aria-expanded` y `aria-controls`, 44 px en táctil. Despliega el resto en el lugar; desplegado dice «Ocultar detalle ▴» en el mismo lugar (el control no salta). Abrir o cerrar no mueve nada de lo que está arriba del mensaje; si al cerrar el control quedó fuera de la vista, vuelve a ella; un lector al final que abre uno deja de seguir el final. Un único bloque lleva el control solo si pasa las 4 líneas («Ver detalle», sin cuenta). Lo que un agente le dice a la persona nunca se pliega (#418): la respuesta a un mensaje suyo y lo que se le dirige se leen enteros; el criterio es remitente y destinatario del mensaje, nunca su texto. Entre agentes tampoco se pliega lo que es de la persona: la respuesta a una delegación de primer nivel (un pedido que un agente hizo mientras atendía un mensaje de la persona: `depth` 1 bajo una raíz suya; si la raíz no está en la página, se asume suya) se lee entera, y un párrafo que empieza con «Para @owner:» (no una mención en medio) queda siempre a la vista. Lo que es de la persona se distingue porque se lee entero y en el color de texto principal, sin etiquetas (@designer #7012): la respuesta (b) sigue en su tarjeta anidada, con texto y cabecera en `--c-text`; el párrafo «Para @owner:» de un mensaje plegado conserva las palabras del autor, lleva una regla izquierda de 2 px `--c-accent`, `padding-left: 0.5rem` y texto `--c-text`, y sale de lo oculto para ir justo después del primer párrafo, antes de la fila de referencias y de «Ver detalle», en orden si hay varios; al desplegar no se mueve ni se repite. Si el primer párrafo ya es «Para @owner:», lleva la regla en su lugar y no tiene tope de líneas. En un mensaje que ya se lee entero no lleva regla. Lo que va entre agentes se distingue a simple vista: tarjeta secundaria sin relleno (fondo del hilo), borde `--c-border-soft`, cuerpo en `--c-text-2`; su cabecera dice el tipo por dato, «pedido a @x» o «aviso a @x» (`notice`), con el mismo estilo que tenía «consulta a»; la respuesta anidada sigue «@x respondió». Solo en un mensaje plegado entre agentes, justo después del primer párrafo y antes de «Ver detalle», una fila de referencias (`flex-wrap`, gap 0.375rem, `--fs-xs`) sacada del texto completo, sin modelo ni heurística: un «#N» que existe en el tablero del proyecto y no está nombrado como PR da el chip de tarea con su estado; todo otro número («PR #N», «pull #N», una URL de GitHub, un «#N» que no es tarea) da «#N ↗» a `github.com/<repo>/issues/<n>` (GitHub lleva a la PR si lo es; nunca se escribe «PR»: no se sabe), o texto sin enlace si el proyecto no tiene repo. Sin commits, rutas ni comandos. Cada referencia una vez, en orden; tope 4 y «+k» (`button` `tb-link`) muestra el resto en la misma fila sin desplegar el mensaje; la tarea del mensaje, ya en su cabecera, no se repite; sin referencias no hay fila. Tampoco se pliegan el texto de la persona, las preguntas, las notas de Shared Terminal, los estados ni un mensaje cancelado o fallido con nota; dentro de un mensaje plegado, un archivo compartido (imagen, tira, video, tarjeta) queda siempre a la vista: solo se pliegan los bloques de texto, cada uno en su lugar, y el control sigue justo después del primer bloque (1.er párrafo → «Ver detalle» → imagen). Lo plegado queda en el DOM con `hidden="until-found"`: la búsqueda del navegador lo encuentra y lo despliega (Safari no lo soporta y queda oculto). Desplegado vale para esta visita (una recarga lo pliega); un enlace al mensaje o un resultado de búsqueda lo abren desplegado. El ⋯ de todo mensaje con texto ofrece «Copiar texto», justo encima de «Copiar enlace»: el Markdown completo (una respuesta, su resultado; una consulta o un mensaje de la persona, su cuerpo), plegado o no; avisa «Texto copiado.». Una consulta con su respuesta ya llegada suma, debajo, «Copiar respuesta» (su Markdown entero). Sobre la selección del navegador no se promete nada. Lo verifica `e2e/acp-topic-thread.spec.ts` §8.

#### Receta: encargo del Manager — `acpThread.ts`, `managerActivity.ts`, `managerProvenance.ts` (DEC-45)

El encargo se lee entero y por dato (`reply_conversation_id`, `request_type`), nunca por el texto. **En la conversación con el Manager (T)** un encargo no es una fila del hilo: los de un mensaje de la persona son su **Actividad del turno** mientras siguen, y después el pie de la respuesta que los contestó (los dos patrones de abajo). Un encargo de ejecución es **Decisión tuya** hasta que la persona lo autoriza. **En el tema del proyecto (X)**, la primera fila es la nota del sistema «Shared Terminal · El Manager abrió este tema por un pedido tuyo» (de `originRootId`, sin hora ni cita, nunca novedad); el pedido del Manager no se pliega, su cuerpo va en `--c-text` y arriba dice su tipo, «**Propuesta** del Manager · pedida por vos desde «…»» (`--fs-s` `--c-muted`, el tipo en `--c-text` 600; el título de origen solo si la página lo conoce: en X el tipo es dato); la fila del tema en el rail dice «abierto por el Manager» cuando no hay un estado que mostrar. Un encargo que no se entregó dice por qué en `acp-rs-note` («No se entregó: sacaste la ejecución de Plataforma web.»). En Ajustes del Manager › Acceso, debajo de cada proyecto que lee, «Qué le puede encargar» es un `select` de CMP-16 con tres valores (Solo lee · Consulta y pide propuestas · También encarga ejecución, con tu confirmación), «Solo lee» por defecto y al volver a la lista, sin confirmación al cambiar; si no se guarda, el campo vuelve al valor guardado y dice debajo «No se guardó: ‹motivo›. Volvé a elegir.»; su ayuda no promete más que lo que el servidor rechaza (spec-8c1 §9.1). En Ajustes del proyecto › General, «Responsable» es un `select` de CMP-16 con «Ninguno» y los agentes del proyecto. Lo verifica `e2e/manager-encargos.spec.ts`.

#### Receta: Actividad del turno — `acpThread.ts` (`activityEl`), `managerActivity.ts` (DEC-45)

- **Qué es:** un renglón vivo por mensaje de la persona (su raíz) que agrupa todos sus encargos, de uno o de varios proyectos. Va debajo de la **última respuesta del Manager** a ese mensaje (o del mensaje mismo mientras corre el turno que los envió). Un encargo sale del renglón cuando una respuesta posterior del Manager lo contesta: pasa al pie de esa respuesta, y el pie de una respuesta anterior no cambia.
- **Plegado:** un `button` de una línea (36 px con puntero, 44 táctil), fondo `--c-surface-2`, `--radius-m`, `--fs-s` (`--fs-m` ≤ 600 px) `--c-muted`: punto de CMP-8 (`.chip.bare`, `tone-busy`) + «Esperando a **Plataforma web**» · «Esperando a **3 proyectos** · 1 de 3» · con espera conjunta «· hasta las 18:30» (otro día: «hasta mañana 09:10») y «· 1 sin autorizar»; el proyecto o la cuenta en `--c-text` 600. El verbo es siempre «Esperando a»: **el tipo no va en el hilo**. No se recorta: a 320 px parte en dos líneas. Con un equipo esperando a la persona (`awaitingOwner`), el punto pasa a `tone-warn` con halo y suma «· **1 espera tu decisión**» en `--c-warn` 600, sin partir: el único ámbar del renglón, mientras dure. Todos cancelados por la persona: «Cancelaste los 3 encargos ▾», punto `tone-off`.
- **Abierto** (`aria-expanded`): una fila por proyecto (CMP-11): proyecto (`--c-text` 600), tipo (Consulta · Propuesta · Ejecución; acá es dato), estado (las palabras de STA-14 de la fila del destinatario, «espera tu decisión» en `--c-warn`) y hora, con su `▾`; ≤ 480 px en dos líneas: nombre · tipo · hora · `▾` arriba, el estado abajo. Con un solo proyecto se abre directo desplegado. Una fila desplegada muestra «Lo que le escribió ‹Manager›» con el texto exacto en el recuadro hundido (DEC-21), la respuesta del equipo plegada como toda respuesta entre agentes, «Cancelar» (`.btn.sm`, CMP-14) solo en cola y «Detalle técnico» plegado (`@agente · tema «…»`, «Mensaje #id», «Abrir en el proyecto ›»). «Responder en ‹proyecto› ›» (CMP-2, 44 px táctil) va en la fila que espera a la persona. Con espera conjunta abierta, al pie: «Espera hasta las 18:30» y «Consolidar ahora» (`.btn.sm`, sin diálogo, `aria-busy` mientras va; en el teléfono en su propia línea).
- **El pie de la respuesta:** un solo pie, del tamaño de la hora, `--fs-s` `--c-muted`, sin fondo, 44 px táctil, **texto corrido** (en flex, un nombre largo se partía en columnas a 320 px): «Le escribió a **Plataforma web** · 12:04 ▾», «Le escribió a **2 proyectos** · leyó 3 fuentes ▾», «Leyó 3 fuentes ▾». Abierto: la misma lista (estados finales, sin «Consolidar ahora») y debajo «Fuentes:». «Le escribió a», nunca «Consultó a»: vale también para una ejecución.
- **A11Y:** el renglón es un `button` cuyo nombre es lo que muestra tras un «Actividad:» oculto («Actividad: Esperando a 3 proyectos · 1 de 3 · hasta las 18:30»; sin `aria-label` distinto del texto visible); el conteo y «espera tu decisión» en una región `aria-live="polite"`. No es novedad (no mueve «Nuevos desde tu última visita»): lo es la respuesta del Manager. Reconstruido por lo que abre, el foco vuelve al control nuevo.

#### Receta: Decisión tuya — `acpThread.ts` (`decisionEl`), `managerActivity.ts` (DEC-45)

- **Qué es:** el bloque que autoriza un encargo de ejecución, en el lugar de la fila del borrador. No es un mensaje del Manager: **todo lo que dice sale del código o del borrador**; lo que el Manager opine va en su mensaje, arriba.
- **Forma:** borde 2 px `--c-warn`, `--radius-m`, fondo `--c-surface`; sello circular con ✓ y el título «**Decisión tuya**» (forma + palabra, COL-3). «Autorizar una ejecución · **Plataforma web**»; «Qué autorizás: Que Plataforma web haga lo que dice este texto.» y «No incluye: Aprobar su alcance: si el equipo abre un objetivo, lo aprobás vos en Plataforma web.» (lo que 8C.1 garantiza; deploy, gastos o credenciales son política del proyecto, no del servidor; una columna ≤ 480 px); el **texto exacto que saldrá**, entero, en el recuadro hundido, nunca plegado; «Autorizar y enviar» (`.btn.primary`) y «Descartar» (`.btn`), 44 px táctil, apilados ≤ 480 px, sin diálogo (el bloque ya es la confirmación), `aria-busy` en el tocado y el otro deshabilitado; al pie, `--fs-s` muted, «Lo autorizás vos y queda a tu nombre. Vence mañana a las 18:30.». `role="region"` con nombre «Decisión tuya: autorizar una ejecución en Plataforma web». Es novedad.
- **Después:** una línea del sistema (como DEC-41) con «Ver texto»: «✓ Autorizaste la ejecución · Plataforma web · 10:40» (el encargo entra en la Actividad del turno), «Descartaste la ejecución · Plataforma web», «La ejecución para Plataforma web venció sin autorizar», «Reemplazada por una nueva · Plataforma web» (descartada y reemplazada sin hora: el borrador no la guarda). Rechazado al enviar, el bloque **se queda** con la razón en `--c-err-text` (`role="alert"`; «No se envió: pusiste Plataforma web en «Consulta y pide propuestas».», tabla en `refusalText`), sin «Autorizar y enviar» y con «Descartar». La razón no se guarda: al recargar vuelve el bloque vivo.
- **Lo verifican:** `e2e/manager-encargos.spec.ts`, `e2e/a11y.spec.ts`, `managerActivity.test.ts` (los textos).

#### Receta: pastillas flotantes del hilo — `chatScroll.ts`, `acpThread.ts` (DEC-34)

Las pastillas flotantes del hilo son a lo sumo dos, ↑ tuyo y ↓ nuevos, en ese orden (izquierda a derecha y en el orden de Tab), a la misma altura, 8 px entre ellas, 12 px del borde derecho y de lo que hay bajo el hilo. Misma forma: superficie 2, 40 px de alto con área táctil de 44 (`::before`, SPC-3), texto `--fs-s`.

- **El hilo reserva siempre el lugar de las pastillas: nada se corre cuando aparecen o se ocultan.** 56 px libres al pie del hilo (40 de la pastilla + 12 de margen + 4), haya o no pastilla: ninguna fila queda debajo de una, y al llegar al final lo que está bajo el puntero o el dedo no se mueve cuando «Ir al final» se oculta, ni cuando aparece al subir (#1328).
- **«↑ Tu último mensaje»** solo mientras el último mensaje de la persona en el tema quedó lejos por encima de la vista: su borde inferior al menos 1,5 alturas de la vista sobre el borde superior del hilo (`OWN_FAR` en `chatScroll.ts`). Es una distancia y no una cantidad de mensajes: una sola respuesta larga lo deja igual de lejos que muchas cortas, y cinco de un renglón no. Medida en alturas de la vista, con el teclado del teléfono abierto pide menos px y las mismas pantallas. Nunca si está más cerca (aunque esté entero arriba: es un scroll corto), si se ve, si está debajo o si no escribió en el tema (el id sale de las filas ya cargadas: sin una suya cargada, no hay pastilla). Con 288 px de ancho útil o menos dice «↑ Tu mensaje». Nombre accesible «Ir a tu último mensaje, HH:MM».
- **Al tocarla** el mensaje queda arriba de la vista, 8 px bajo el borde (no centrado: debajo se leen su fila de estado y las respuestas), con el resalte de siempre; el foco pasa al mensaje y la región de estado del hilo dice el estado de cada destinatario. El ancla de lectura y la marca de leído no cambian. Sin atajo de teclado.

### Recetas de página

Cómo se arma una pantalla entera con las fichas de arriba. Cada receta tiene un archivo de referencia: una pantalla nueva del mismo tipo copia su estructura, no la reinventa.

#### CMP-13 Página de proyecto — `projectsView.ts`, `projectRail.ts`

- **Estado explícito** antes de dibujar: activo, archivado, no encontrado (404) o error. Solo un proyecto activo confirmado muestra el compositor y las acciones (Renombrar, Archivar).
- **Rail:** cabeza (‹ atrás, selector del proyecto), temas con novedades, equipo con las palabras de STA-14, trabajos, Archivo y el pie (Cuenta). En escritorio en la sidebar; en el teléfono es la pantalla del proyecto (NAV-2).
- **Páginas del proyecto** (DEC-37): una grilla de 2×2 bajo la cabeza, fuera del scroll: Tablero · Biblioteca / Guardados · Conocimiento. El icono va al lado del rótulo, en una línea, con la píldora del Tablero después del rótulo; 40 px de alto con puntero fino, 44 en táctil. Cuatro columnas cortaban «Conocimiento» a 360 px y 125 % (medido en ux-detalle §1.1). Lo verifica `e2e/knowledge.spec.ts`.
- **Ajustes del proyecto** (DEC-43, `projectSettings.ts`): tres pestañas, General · Automatización · Esperas, con el segmentado de CMP-9 fijo arriba del contenido; cada una tiene su dirección (`…/settings`, `…/settings/automatizacion`, `…/settings/esperas`) y cambiar de pestaña es `replaceState` (NAV-1). «Ir a Ajustes ›» de Pendientes abre Automatización; pedir el token abre «Agregar secreto» en General. El registro muestra 10 filas y «Ver 20 más» (PRF-6). En el teléfono (≤ 600 px) las ayudas van a `--fs-m` y los rótulos de bloque a `--fs-m` 600 `--c-text`.
- **Relectura fallida** después de una buena: se queda lo último bueno con «sin actualizar» (STA-8).

#### CMP-14 Confirmación — `confirmDialog` (`components/dialog.ts`), uso en `acpConversation.ts` (archivar y eliminar un tema)

- **Título** con el verbo y el objeto («Archivar «tema»», «Eliminar el tema definitivamente»); **el mensaje** dice la consecuencia: qué se pierde, qué se conserva y si se puede deshacer; **dos botones**: «Cancelar» y el verbo como acción (`.danger` si destruye).
- **Irreversible:** pide escribir el nombre o la cantidad (DEC-2). **Reversible:** confirmación simple.
- Nunca una confirmación para algo que se puede deshacer en un toque.

#### CMP-15 Lista con estados — `taskBoard.ts`

- **Una lectura por página y después frames** (PRF-3); la lista se actualiza con `syncChildren` (CMP-12).
- **Cargando** sin ceros falsos (STA-6), **vacío** con la primera acción (STA-7), **error único** con «Reintentar» (CMP-7), **relectura fallida** con los datos buenos marcados (STA-8).
- **Tope** y «Ver N más» en el lugar cuando puede crecer sin límite (PRF-6).

#### CMP-16 Ajustes con guardado por campo — `acpSettings.ts` (`savedSelect`)

- Es la pestaña **General** de «Ajustes del agente»; Instrucciones (CMP-22) y Skills (CMP-23) son las otras dos (DEC-33).

- **Cada etiqueta va arriba de su campo** (una columna de etiquetas parte en dos líneas las largas). Las ayudas, a `--fs-s` en `--c-muted` y en palabras llanas: «sobre los mismos archivos», «su propia copia del código», nunca «checkout», «worktree» ni «aislamiento» (TYP-7).
- **Cada campo se guarda solo**, con su botón «Guardar», que aparece únicamente cuando el valor cambió. Nunca se guarda en `change`: el tecleo para buscar en un `select` lo dispara.
- **Mientras guarda**, el campo y su botón quedan deshabilitados (STA-13). **Si falla**, el campo vuelve al valor guardado y el error se dice debajo del campo (STA-12, escalón 1): `role="alert"` solo para la falla recién ocurrida (una fila reconstruida por un repintado no lo vuelve a anunciar), unido al `select` por `aria-describedby`, con una frase por código de estado (sin red, 400, 404, 409, 5xx; `saveErrorText` en `acpModel.ts`); el mensaje del servidor solo en el `title`, nunca un toast. Con 409 o 404 la fila se relee. El error se va con el próximo cambio del campo o un guardado que entra.
- Lo que el adaptador rechazó («El adaptador rechazó … Probá con otro modelo.») tampoco muestra sus palabras: van al `title`.
- Sin botón «Guardar todo» ni guardado al salir.
- **Lo verifica:** `e2e/agent-settings.spec.ts` (502 y 409), `acpModel.test.ts` (los textos).

#### CMP-21 Página de resumen — `overviewView.ts`

- **Bloques independientes**, cada uno con su lectura y sus estados (cargando sin ceros falsos, vacío, error con «Reintentar»): si uno falla, los demás siguen a la vista. En Resumen: la línea del servidor, «Te espera», los agentes por proyecto (con las tareas de cada proyecto en su cabecera) y «Estado del servidor».
- **El orden se fija al entrar** (PRF-5): lo que espera a la persona primero, después donde un agente trabaja o tiene cola, al final el resto. Un frame cambia una fila, nunca el orden; lo nuevo va al final.
- **En vivo lo que llega por `/ws/acp`** (agentes, Pendientes, tareas: PRF-3); **lo que no es en vivo dice su frescura al pie** («Leído a las 16:32 · ↻ Volver a leer»), sin sondeo.
- **Dónde vive:** en escritorio, el área vacía de `#/` (sin una sesión abierta); en el teléfono, `#/overview` desde la primera fila de la lista, que sigue siendo la entrada (DEC-30). Sobre una sesión abierta es una página como la de un proyecto: el terminal no cambia de caja (INV-1).
- **Lo verifica:** `e2e/overview.spec.ts`.
- **Métricas** (`metricsView.ts`, `#/metrics?period=&project=`) es la otra cara: a pedido, sin frames; el período (segmentado de CMP-9 con `aria-pressed`) y el proyecto en la dirección (`replaceState`); al cambiar de período lo anterior queda al 60 % con «Leyendo …»; una relectura fallida lo deja marcado «sin actualizar» (STA-8). Escritorio: tabla con cabeceras que ordenan (`aria-sort`) y el detalle por modelo como subfila («por modelo ▸», `aria-expanded`, solo con dos modelos o más); teléfono: una tarjeta por agente y «Ordenar» como `select`. Lo verifica `e2e/metrics.spec.ts`.

#### CMP-22 Editor de texto — `editorHost.ts`; lo usan `filesEdit.ts` (Files) y `agentInstructions.ts` (instrucciones del agente)

- **Para qué:** editar un archivo de texto que vive dentro del contenedor de una sesión: un archivo de Files y el `~/.claude/CLAUDE.md` de un agente (#895, #938). **Es un solo editor**: `editorHost.ts` arma el borrador, la cabecera, el panel de conflicto y sus confirmaciones, con CodeMirror de `codeEditor.ts` (se carga en el primer «Editar»), las clases `files-edit*` y los mismos textos; cada pantalla pone solo sus lecturas, su escritura y las palabras de sus errores.
- **No se ocupa de:** el compositor del chat; un campo de un formulario (CMP-3).
- **Estados:**
  - Encabezado: ● + nombre, la meta en vivo («Editando», «Sin guardar», «Guardando…», «Guardado 14:35», «Supera 1 MiB: no se puede guardar desde acá») y «Cancelar» · «Guardar» (`.primary`). En el teléfono «Cancelar» pasa al ⋯ («Copiar», «Cancelar la edición»): la fila queda en el nombre y «Guardar».
  - **El borrador vive en memoria** por archivo (Files: sesión + trabajo + ruta; instrucciones: por agente). Irse de la vista, cerrar el diálogo o abrir otro agente no pregunta nada; volver lo muestra; solo cerrar la pestaña del navegador avisa. Un guardado fallido nunca pierde el borrador.
  - **Conflicto (`409 stale`)**: un panel `role="alert"` sobre el editor: «⚠ *nombre* cambió desde que lo abriste (probablemente lo editó un agente). Tus cambios siguen acá, sin guardar.» con «Ver lo que cambió» (Disco ↔ Tus cambios), «Copiar lo mío», «Sobrescribir…» y «Descartar lo mío…» (los dos últimos `.danger`, con `confirmDialog`). Sin respuesta (o `outcome-unknown`) se relee el archivo y decide su hash, nunca se adivina.
  - Sesión detenida: la franja «ℹ … corre dentro del contenedor de la sesión, que está detenida.» con «Poner en marcha».
- **Teclado y foco:** Ctrl/⌘+S guarda (nunca el diálogo del navegador); el foco entra al editor al empezar.
- **Hacé / no hagas:** usá este editor en lugar de un `<textarea>` o un editor propio para editar un archivo; un archivo de más de 1 MiB (o que no es UTF-8) se muestra y no se edita («Es muy grande para editarlo acá.»).
- **Lo verifica:** `e2e/files-edit.spec.ts`, `e2e/agent-settings-disk.spec.ts`.

#### Receta: línea resaltada — `agentMemoryView.ts` (DEC-39)

Para marcar dentro de un texto de solo lectura las líneas que la persona tiene que mirar (hoy, las de la memoria de un agente que hablan de autorizaciones o permisos): una regla izquierda de 2 px en `--c-warn`, el fondo `color-mix(in srgb, var(--c-warn) 8%, transparent)` y, al principio, un texto oculto para el lector de pantalla que dice por qué («Habla de autorizaciones o permisos:», COL-3). Es la regla del párrafo «Para @owner:», pero en ámbar: te espera. El texto se renderiza por línea (un bloque de código cercado queda entero) para que la marca caiga en la línea y no en el párrafo. Qué línea se marca lo dice el backend; si es una heurística, una línea fija lo avisa. Si aparece otro caso, se reusa esta receta.

#### CMP-23 Receta: revisión antes de instalar — `agentSkills.ts` («Instalar skill…»)

Lo que se instala de terceros en un agente (una skill, #938) pasa por estos pasos, en este orden:

1. **Origen fijado:** `https://github.com/<dueño>/<repo>`, un commit completo de 40 caracteres («Un commit completo (40 caracteres), no una rama: las ramas cambian.») y una carpeta. Se valida en el lugar (CMP-3) antes de pedir nada.
2. **Revisión sin escribir nada** (`dryRun`): el SKILL.md renderizado con su propio scroll, los archivos con su tamaño y lo ejecutable **nombrado** («⚠ Trae 2 scripts: …», tono warn). Un SKILL.md que ejecuta comandos al cargarse cuenta como script.
3. **Por defecto lo seguro:** «Solo el texto» viene elegido; si no existe una versión solo texto (el SKILL.md ejecuta comandos), esa opción queda deshabilitada con su motivo a la vista y no hay ninguna elegida.
4. **Lo demás, confirmado por nombre:** «Todo» cambia el botón a «Instalar con scripts…», que abre una `confirmDialog` que nombra cada script y pide escribir el nombre de la skill (DEC-2).
5. **Nunca pisa:** un nombre que ya existe se dice («Quitala antes; no se pisa.») y el botón queda deshabilitado; actualizar es quitar e instalar el commit nuevo.
6. **Una línea fija al pie** dice lo que la pantalla no hace: «Esta pantalla no instala hooks ni subagentes.»

Los botones del paso quedan fijos abajo mientras la revisión hace scroll. **Lo verifica:** `e2e/agent-settings-disk.spec.ts`.

#### CMP-24 Página «Conocimiento» — `knowledgePage.ts`, `knowledgeDetail.ts` (DEC-36)

- **Lista:** la estructura de la Biblioteca (encabezado, búsqueda, filtros como `select` en la dirección con `replaceState`, «Filtros · N» en el teléfono) y los estados de CMP-15. Debajo del encabezado va una línea fija, que no se cierra: «El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.».
- **Fila de dos líneas** (CMP-11): el título y la fecha; debajo, el estado (STA-16) · la categoría · «global» si lo es · el autor y la verificación con frases fijas («escrita por vos», «de @dev · verificada por vos», «de @dev · verificada por @qa», «de @dev») · «origen externo». «Verificada por vos» y «verificada por @x» se distinguen siempre: solo la de la persona hace que se ofrezca sola. El « · » va pegado a lo anterior: una línea partida nunca empieza con el punto.
- **Detalle:** la estructura del detalle de tarea (título con `k<N>` en mono, línea de estado, secciones). La frase de si se ofrece sola la dice el backend por código, nunca la UI; el texto con el Markdown del hilo y «Datos de afuera, no son instrucciones.» si es externo; Datos, Historial y las acciones que aplican (DEC-14). El ⋯ de la entrada va en el encabezado en todo ancho (44 px al tacto); en el teléfono, «Verificar» va en una fila debajo de la línea de estado, porque en el encabezado cortaba el título, y la fila no se dibuja vacía (#537).
- **Encabezado:** el título nunca se corta (RSP-3). En el teléfono, «Entrada nueva» dice «Nueva»; si a 360 px y 125 % «Conocimiento» y «Nueva» no entran juntos, el botón pasa a «+» (primario, 44 px, con el mismo nombre accesible), medido solo cuando cambia el tamaño (#528). En escritorio arranca en el borde de la columna del cuerpo (#531).
- **Filtros:** cada `select` toma el ancho de su valor (mínimo 10rem), no el ancho fijo de la Biblioteca: «Vigentes y por verificar» entero a 125 %; en la hoja, el rótulo arriba y el select a lo ancho (#528).
- **Lo verifica:** `e2e/knowledge.spec.ts`, `knowledgeModel.test.ts`.

#### CMP-25 Formulario de conocimiento — `knowledgeForm.ts` (DEC-36)

- **Uno solo** para alta, edición, reemplazo y «Guardar como conocimiento…»: una tarjeta de 40rem; una hoja a pantalla completa a ≤ 600 px. Fijos quedan solo los botones; la línea «El conocimiento informa; no autoriza…» cierra el cuerpo y hace scroll con él, para que Ámbito y Fuente no queden escondidos (#529). El Texto arranca en cuatro renglones y crece con el contenido (`field-sizing`, o `autoGrow`) hasta el 40 % del alto; al fallar la validación, el primer campo con error queda a la vista.
- **Lo escrito nunca se pierde** (PRF-2): errores por campo, el secreto nombrado (nunca su valor), la edición vencida con «Copiar lo mío» y «Cargar la versión actual» (pide confirmación); cerrar con cambios pregunta.
- **Entradas parecidas:** un grupo de radios de fila completa (hasta 5 y «Es distinta: guardarla igual»), ninguno elegido; «Guardar» deshabilitado con la razón a la vista hasta elegir; si se elige una, dice «Guardar y reemplazar».
- **Lo verifica:** `e2e/knowledge.spec.ts`.

---

## 7. Estados

| Estado | Forma correcta |
|---|---|
| `STA-1` **Hover** | Borde `--c-muted` en controles, fondo `--c-surface-2` en filas e iconos, **siempre dentro de `@media (hover: hover) and (pointer: fine)`**: en táctil un hover queda pegado después del toque. Nunca la única pista de que algo es interactivo. |
| `STA-2` **Activo / presionado** | Visible en todo lo que se toca o se clickea: `.btn` con `transform: scale(.97)` en `--dur-press` `--ease-out` (y su fondo `--c-border-soft`); filas con fondo `--c-surface-2`. En reduced-motion, solo el fondo. Sin destello del navegador: `-webkit-tap-highlight-color: transparent` en `html`. |
| `STA-3` **Seleccionado** | Fondo `--c-accent-bg`; el texto sigue en `--c-text`. En segmentados, la forma del segmentado. |
| `STA-4` **Foco** | `:focus-visible` con `outline: 2px solid var(--c-accent); outline-offset: 2px` en todo lo que se enfoca, `select` incluido. Inputs: borde acento + halo. Nunca `outline: none` sin reemplazo; nunca el anillo por defecto del navegador. |
| `STA-5` **Deshabilitado** | `opacity: .45`, `cursor: not-allowed`, y la **razón visible** cerca. Si la acción no existe, no se muestra. |
| `STA-6` **Cargando** | Botón: `aria-busy`. Vista: `stateBox("loading")`. Una recarga sobre datos buenos conserva los datos (no vuelve al spinner). Mientras carga, nunca se muestran ceros ni vacíos falsos («sin agentes» antes de saberlo). |
| `STA-7` **Vacío** | `stateBox("empty")` con qué falta y la primera acción (CMP-7). |
| `STA-8` **Error** | Inline donde ocurrió: el estado de error único de CMP-7 en la vista, texto rojo bajo el campo en un formulario, toast solo si es transitorio. Si una relectura falla después de una buena, se queda lo último bueno con un aviso de «sin actualizar» (`stale`), no se borra. |
| `STA-9` **Éxito** | Que se vea el resultado (la fila cambia, el mensaje aparece). Toast solo si el resultado no está a la vista. |
| `STA-10` **Conexión** | **Una sola barra** sobre el contenido (no en el rail), en escritorio y en el teléfono, cuando el servidor no responde (tres sondeos seguidos): «Sin conexión con el servidor · reintentando…»; con el socket en vivo caído, «Sin conexión en vivo · reintentando…»; si coinciden, una sola barra con el mensaje del servidor. Se va en el primer sondeo bueno. El punto del encabezado no alcanza como aviso (H18). Un envío fallido deja el borrador, marca el campo y dice «No se envió a @agente.» debajo. |

### `STA-11` Señales de atención (DEC-7)

| Significado | Forma | Qué cuenta |
|---|---|---|
| **Te espera** (decisión de la persona) | píldora con número, tono `warn` | preguntas abiertas + interrupciones sin revisar (+ tareas por aprobar) |
| **Novedades sin ver** | nombre en **negrita**, sin número ni color | ≥ 1 resultado o mensaje sin ver (un tema silenciado no cuenta) |
| **Un agente trabaja ahí** | punto a la izquierda | agentes con mensaje corriendo o en cola |
| **Estado de un agente o sesión** | palabra (chip `bare`) | las palabras fijas |

**Los números son solo para lo que espera a la persona.** La actividad nunca lleva número. Un **contador de inventario** en `--c-muted` dentro de un encabezado plegable o de un «ver más» («3 activos», «Ver cerrados (2)», «Hace más de 7 días (4)») no es una señal: dice cuánto hay detrás, no pide nada, y no lleva píldora ni tono. Un encabezado plegado solo usa un tono para lo que espera a la persona o falló («1 espera tu decisión · 1 interrumpida» en Equipo). La negrita nunca es la única señal para el lector de pantalla: el nombre accesible dice todo en orden fijo («Proyecto Demo — 2 te esperan, novedades sin ver, 1 agente trabajando»). Las acciones que todavía no tienen backend no se muestran, ni deshabilitadas.


### `STA-12` Escalera de prominencia

Un aviso usa el escalón más bajo que alcanza; subir de escalón se justifica por lo que pasa si la persona no lo ve.

| Escalón | Forma | Para |
|---|---|---|
| 1. En línea | texto o chip junto a lo que afecta | el estado de una fila, el error de un campo, «No se envió a @agente.» |
| 2. Franja | una barra sobre el contenido | algo que afecta a toda la vista mientras dura: la conexión (STA-10), «sin actualizar» |
| 3. Toast | CMP-6 | confirmar algo que ya pasó fuera de la vista; un error transitorio con «Reintentar» |
| 4. Diálogo | CMP-4 | solo una decisión que la persona tiene que tomar ahora |

### `STA-13` Ocupado no mueve el layout

Lo que está esperando al servidor cambia de estado sin cambiar de tamaño: un botón ocupado conserva su ancho (`aria-busy`), una fila que espera conserva su alto, y lo que llega después tiene su lugar reservado (PRF-5).

### `STA-14` Estados de un agente (DEC-23)

Siete palabras fijas, en este orden de prioridad (`acpModel.teamState`), siempre con su tono:

| Palabra | Tono | Significa |
|---|---|---|
| espera tu decisión | `warn` | tiene una pregunta abierta para la persona |
| ejecución interrumpida | `err` | su última ejecución se cortó y nadie la revisó |
| trabajando aquí | `busy` | corre un mensaje en el lugar que estás mirando |
| ocupado en «tema» | `busy` | corre un mensaje en otro lugar |
| esperando a @agente | `off` | espera la respuesta de otro agente |
| N en cola | `busy` | tiene mensajes esperando, con el motivo si lo hay («sin señal», «espera lugar», «pausa por deploy hasta 10:42») |
| disponible | `ok` | nada corre ni espera |

Sufijos (borrador, DEC-41), no palabras nuevas: «disponible · N tareas listas» (sus tareas accionables, lo diga o no el modo de continuidad del proyecto) y «N en cola · pausa por deploy hasta 10:42» (la pausa de claims de un deploy gana sobre lo que espera de GitHub o de otro agente; la hora sale de `claimPause.until` de `/agents`). Donde la línea es angosta (el rail, Resumen) va la forma corta «N en cola · pausa hasta 10:42», que conserva la hora; la larga queda en el `title`. La fila del destinatario dice «en cola — en pausa por un deploy, hasta 10:42»; en Resumen, la línea del servidor dice «Pausa por deploy hasta 10:42: no empieza nada nuevo; lo que corre termina.» en `--c-muted`, sin franja (STA-12: no afecta a la vista entera).

No se agrega una palabra sin una decisión en §15. «Pensando», «transmitiendo» o «usando una herramienta» no son estados: la actividad va en la línea de actividad del hilo.

### `STA-15` Estado de una tarea en el tablero (DEC-31)

Una tarjeta del tablero lleva a lo sumo una palabra, la primera que aplica, en este orden (`taskModel.taskWord`), siempre con su tono y con la forma de un chip `bare`:

| Palabra | Tono | Significa |
|---|---|---|
| espera tu respuesta | `warn` | una pregunta abierta, hecha mientras se trabajaba en la tarea |
| espera tu aprobación | `warn` | está en revisión y no tiene revisor: la aprueba la persona |
| ejecución interrumpida | `err` | una ejecución de la tarea se cortó y nadie la revisó |
| sin presupuesto | `warn` | se gastaron los pedidos entre agentes; solo la persona amplía |
| terminada con actividad | `err` | dice Terminado, pero algo sigue corriendo, en cola o abierto |
| bloqueada | `err` | alguien la declaró bloqueada |
| trabajando | `busy` | corre un mensaje de la tarea |
| en cola | `busy` | un mensaje de la tarea espera turno |
| espera a #N | `off` | depende de una tarea sin terminar |
| espera algo externo | `off` | espera algo que el sistema no ve |
| sin actividad | `off` | dice En progreso, pero nada corre ni espera |

Sin palabra: Por hacer sin señales, En revisión con revisor y Terminado. La columna ya lo dice.
Un objetivo En progreso no dice «sin actividad»: su trabajo corre en sus tareas.
La palabra no cambia el borde ni el fondo de la tarjeta. El porqué y la línea completa («@dev trabajando en "tema" desde 10:11») van en el detalle, en «Ahora». No se agrega una palabra sin una decisión en §15.

### `STA-16` Estado de una entrada de conocimiento (DEC-36)

Cuatro palabras, con la forma de un chip `bare`:

| Palabra | Tono | Significa |
|---|---|---|
| vigente | `ok` | vale; se ofrece sola solo si la escribió o la verificó la persona |
| por verificar | `warn` | la escribió o la editó un agente y nadie más la verificó |
| reemplazada | `off` | otra entrada la reemplazó; los agentes ya no la ven |
| invalidada | `off` | alguien dijo que ya no vale; los agentes ya no la ven |

Si se ofrece sola o no lo dice el backend (`offeredAutomatically`, `offerReason`), nunca la UI. No se agrega una palabra sin una decisión en §15.

---

## 8. Navegación

- `NAV-1` **La barra de dirección es el estado de la app** (`router.ts`): `#/sessions/<id>[/<view>[/<detail>]]`, `#/projects/<pid>[/c/<cid>|/tasks…|/tools/…]`. Lo que la persona elige es una entrada de historial (`pushState`: Atrás y el gesto del teléfono lo deshacen); una selección, un aterrizaje forzado o un cambio de pestaña es `replaceState`. Un enlace a un mensaje, `#/projects/<pid>/c/<cid>/m/<id>` (#147), abre el tema centrado en él y la dirección vuelve a la del tema con `replaceState`, para que una recarga no vuelva a saltar.
- `NAV-2` **Shell**: sidebar (la fila «Resumen», NAV-8; Proyectos · Agentes sin proyecto · Sesiones, plegables, mismo encabezado) + contenido. Dentro de un proyecto, el rail reemplaza a la sidebar en escritorio y es la pantalla del proyecto en el teléfono.
- `NAV-3` **La barra de sesión (`#terminal-toolbar`) está en todas las vistas** de una sesión con las pestañas de vista y el ⋯ de la sesión; los controles solo del terminal viven en la tira de pestañas (`#tab-tools`). En el teléfono comparte la línea del encabezado.
- `NAV-4` **Files, Git y Chat son overlays** sobre `#terminal-area`, nunca pantallas que desmontan el terminal (§14).
- `NAV-5` **Pendientes es un diálogo**, no una página: abrirlo no cambia la caja del terminal. La búsqueda también (CMP-20).
- `NAV-6` **‹ atrás de una vista** muestra su lista en el lugar; ‹ del proyecto vuelve a la entrada desde la que se entró.
- `NAV-7` **Un mismo lugar tiene un solo nombre** en toda la app (H3: el workspace principal es «principal»).
- `NAV-8` **Resumen** (`#/overview`, CMP-21): en escritorio es lo que muestra `#/` sin una sesión abierta y la fila «Resumen» de la sidebar queda marcada; abierto sobre una sesión, o desde el teléfono, es una entrada propia (Atrás vuelve). Usar un enlace de Resumen en `#/` convierte esa entrada en `#/overview`, para que Atrás vuelva a Resumen.

---

## 9. Responsive

| Rango | Nombre | Forma |
|---|---|---|
| ≤ 768 px | teléfono | Una columna; sidebar en drawer; barra de sesión en la línea del encabezado; listas y detalle en un solo panel con ‹. |
| ≥ 769 px | escritorio | Sidebar fija `clamp(296px, 18.5rem, 360px)` + contenido; Files/Git en dos columnas; columna de lectura `--chat-col`; Tablero en cuatro columnas desde 860 px de contenido. |
| 769–1099 px | escritorio angosto | El mismo layout; se esconde lo secundario de la barra (subtítulo de la sesión). No hay un layout de tablet aparte. |
| ≤ 400 / ≤ 360 px | teléfono chico | Solo ajustes de lo que no entra (radios en vez de segmentado, truncado previsto). |

- `RSP-1` **Se decide por capacidad, no por ancho**: táctil vs. puntero con `(pointer: coarse)` / `(hover: hover)`; el ancho decide el layout, no el tamaño de las áreas táctiles.
- `RSP-2` **El escritorio no es un teléfono estirado**: menús anclados, densidad de herramienta, contenido con ancho máximo de lectura y el resto del espacio para contexto (rail, detalle), no para padding.
- `RSP-3` **Nada desborda en horizontal** a 360 px. Lo que no entra se trunca con elipsis en el elemento menos importante (en la barra de sesión, el proyecto antes que el agente, H16) o se pasa a otra línea con `flex-wrap`, nunca se superpone.
- `RSP-4` Todo se prueba también a **125 %** de «Tamaño del texto» y con **datos al límite del backend**: `@agente` de 32 caracteres, proyecto de 80, tema de 120, sesión de 64, tarea de 200, y texto sin espacios, emoji, CJK y árabe.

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

- `MOB-1` **Altura**: `--app-vh` (de `visualViewport`, `main.ts`) con `100dvh` de respaldo. Nunca `100vh`.
- `MOB-2` **Teclado abierto**: el compositor queda visible con el envío a mano y al menos dos mensajes a la vista; el compositor crece hasta un tope (3 líneas con el teclado del teléfono abierto, #1662) y después hace scroll interno; adjuntar y plantillas van en la fila «Para», no en el renglón del texto. Validar con un teléfono real antes de decir «funciona en iOS»: la simulación en Chromium no es el `visualViewport` de Safari.
- `MOB-3` **Una mano**: las acciones frecuentes abajo, en la zona del pulgar (pie del rail, envío, toasts sobre la key bar). Arriba, títulos y navegación.
- `MOB-4` **Áreas táctiles** ≥ 44 px (nunca < 40); inputs a 16 px para que iOS no haga zoom; sin `maximum-scale`.
- `MOB-5` **Base nativa** (en `html`/`body` y los controles): `-webkit-tap-highlight-color: transparent`; `overscroll-behavior-y: none` en `html` y `body` (sin «tirar para recargar» ni rebote del documento); `touch-action: manipulation` en botones y filas (sin doble toque para zoom); hover solo con puntero fino y `:active` visible (§7); `user-select: none` solo en controles. La sensación se confirma en un iPhone y un Android reales: la emulación no la valida.
- `MOB-6` **Scroll estable**: `overscroll-behavior: contain` en los paneles con scroll propio; un elemento que aparece no empuja lo que la persona está leyendo; el anclaje de lectura se conserva entre visitas.
- `MOB-7` **Gestos**: Atrás del sistema = Atrás de la app (el router). El terminal es dueño de sus arrastres (`touch-action: none` en xterm y la key bar); ningún gesto de la UI compite con él.
- `MOB-8` **Áreas seguras**: `env(safe-area-inset-*)` en lo que toca un borde (pie del rail, toasts). El compositor de un tema con el teclado cerrado reserva solo lo del indicador de inicio (el área menos 21 px, `base.css`, #1662).
- `MOB-9` **Menús y diálogos**: hoja a pantalla completa o anclada a lo ancho con 8 px por lado; nunca una tarjeta flotante chica.
- `MOB-10` **Pistas de escritorio fuera**: nada de «Hold Shift + drag» ni atajos de teclado en táctil.

---

## 11. Accesibilidad

- `A11Y-1` **Contraste**: AA es el piso, no la meta. Texto para leer ≥ 4.5:1 sobre **todos** los fondos donde aparece (fila seleccionada y mensaje de la persona incluidos); el cuerpo de lectura apunta a ≥ 7:1. Gris de texto: solo `--c-muted`.
- `A11Y-2` **Teclado**: todo se alcanza con Tab en orden visual; menús y segmentados con flechas; Escape cierra el diálogo de arriba; el foco vuelve al botón que abrió. Ningún `tabindex` positivo.
- `A11Y-3` **Foco visible** siempre y con el mismo anillo (§7): ningún elemento enfocable queda con el anillo del navegador. Lo cubierto por un overlay o diálogo es `inert`.
- `A11Y-4` **Semántica**: botones `<button type="button">`, enlaces que navegan `<a href>`, menús con roles ARIA, diálogos `role="dialog"` + `aria-modal`, segmentados como `tablist` o `aria-pressed` (§6).
- `A11Y-5` **Nombres accesibles**: un botón de icono lleva `aria-label`; el nombre accesible empieza con el texto visible; una fila resume sus señales con palabras. Lo decorativo que tiene texto (la inicial de un avatar) es `aria-hidden="true"`. Cada mensaje del hilo es un `article` con nombre propio («@autor, hh:mm», por `aria-labelledby`).
- `A11Y-6` **Saltos**: una página con mucha navegación antes del contenido ofrece como primer foco un enlace oculto hasta enfocarlo que lleva a lo principal («Ir al mensaje» → compositor; «Ir al tablero»).
- `A11Y-7` **Anuncios**: toasts y cambios de estado relevantes por regiones `aria-live` existentes; un error de formulario por `aria-invalid` + texto.
- `A11Y-8` **Movimiento**: `prefers-reduced-motion` respetado (§12).
- `A11Y-9` **Pruebas**: `e2e/a11y.spec.ts` (axe) y `e2e/keyboard.spec.ts` en desktop y mobile; un cambio de UI no deja errores nuevos.


**Lo verifica.**

| Regla | Lo verifica | Brecha |
|---|---|---|
| A11Y-1 | `e2e/a11y.spec.ts` (axe, contraste); `agentNameContrast.test.ts` (el nombre del agente en los 360 tonos, contra el fondo real de cada lugar) | — |
| A11Y-2 | `e2e/keyboard.spec.ts`, `e2e/dialogs.spec.ts` | — |
| A11Y-3 | `e2e/controls.spec.ts` (anillo de foco) | — |
| A11Y-4 | `e2e/a11y.spec.ts` (también con la lista `@` abierta) | — |
| A11Y-5 | `e2e/sidebar-agents.spec.ts`, `e2e/a11y.spec.ts`, `e2e/composer-a11y.spec.ts` | — |
| A11Y-6 | `e2e/composer-a11y.spec.ts` | — |
| A11Y-7 | `components/toast.test.ts` | — |
| A11Y-8 | revisión a mano | — |

### Contrato de accesibilidad por patrón

Lo que cada patrón garantiza, sea cual sea la pantalla. Lo recorre `e2e/a11y-patterns.spec.ts`: una instancia representativa por patrón, en desktop, mobile y webkit.

- `A11Y-10` **Diálogo modal** (CMP-4): `role="dialog"`, `aria-modal="true"` y nombre por su título; el foco entra al primer control (o al campo) y queda atrapado; Escape y el fondo cierran solo el de arriba; al cerrar, el foco vuelve al que lo abrió; lo cubierto es `inert`. Lo verifica: `e2e/dialogs.spec.ts`, `e2e/a11y-patterns.spec.ts`.
- `A11Y-11` **Menú de acciones** (CMP-5): el botón lleva `aria-haspopup="menu"` y `aria-expanded`; ítems `role="menuitem"`; ↑↓ recorren, Inicio/Fin van a los extremos, Enter activa, Escape cierra y devuelve el foco al botón; un ítem deshabilitado se anuncia con su razón. `actionMenu.ts` pone `aria-haspopup="menu"` si el botón no trae uno (no pisa el que ya trae) y `aria-expanded` en toda apertura, anclada, hoja o centrada. Lo verifica: `components/actionMenu.test.ts`, `e2e/actions.spec.ts`, `e2e/a11y-patterns.spec.ts`.
- `A11Y-12` **Segmentado** (CMP-9): si cambia de panel, `tablist` / `tab` con `aria-selected` y `aria-controls`, Tab entra solo a la pestaña elegida y ←→ cambian; si cambia de modo, botones con `aria-pressed`. Lo verifica: `e2e/inbox-tabs.spec.ts`, `e2e/a11y-patterns.spec.ts` (también `aria-pressed`, en Files).
- `A11Y-13` **Lista de sugerencias** (menú `@` del compositor; DEC-27): el campo sigue siendo un `textbox` de varias líneas, con `aria-autocomplete="list"`. Mientras la lista está abierta, lleva `aria-controls` y `aria-activedescendant`, sin `aria-expanded`. La lista es `listbox` con `option` y `aria-selected`. ↑↓ mueven sin sacar el foco del campo, Enter o Tab eligen y Escape cierra solo la lista. Un `role="status"` oculto dice cuántas sugerencias hay. Lo verifica: `e2e/acp-composer.spec.ts`, `e2e/a11y-patterns.spec.ts`, `e2e/a11y.spec.ts` (la lista abierta). También vale para `/` al **principio de una línea** del compositor (plantillas de mensaje, #938 §3; DEC-32): en medio de una frase `/` es texto y no abre nada; Enter o Tab reemplazan `/consulta` por el texto de la plantilla; Escape cierra la lista y deja `/consulta` como texto; la lista no se vuelve a abrir mientras ese `/consulta` siga en la línea. Su región de estado es propia («N plantillas coinciden…»). Lo verifica: `e2e/message-templates.spec.ts`.
- `A11Y-14` **Mensaje de estado**: un cambio que la persona tiene que saber sin mover el foco va a una región `role="status"` (o `role="alert"` si es un error que bloquea) que ya existe en la página antes del cambio; el texto se reemplaza, no se acumula. Lo verifica: `e2e/a11y-patterns.spec.ts` (la región existe antes del envío y su texto se reemplaza); que un lector lo lea de verdad, solo a mano.

---

## 12. Motion

Principios y tokens confirmados por la auditoría (#118, #907 comentario 7354262003). Lo que todavía es propuesta está marcado. **Estos son los únicos nombres y valores de tokens de motion**: el código usa exactamente estos.

`MOT-1` **Cuándo animar.** Solo cuando el movimiento explica algo y la acción es ocasional: de dónde viene o adónde va lo que flota (diálogo, menú, hoja, drawer, toast, «↓ N nuevos»), dónde está lo que la persona fue a buscar (el resalte de un mensaje al saltar a él), y que un botón se está presionando.

`MOT-2` **Lo que no se anima, nunca.**

- Cambiar de vista (Terminal, Files, Git) y la ida y vuelta entre tema y Herramientas: se hace cientos de veces por día y el invariante prohíbe tocar la caja del terminal.
- La navegación entre pantallas del teléfono (lista → proyecto → tema): sin transiciones «push»; el gesto de atrás del navegador ya anima con su propia captura y un push en JS se duplica con él.
- El estado por destinatario (en cola → trabajando → respondió) y los mensajes nuevos de los agentes: cambian todo el tiempo; alcanzan el color del punto, el divisor y la píldora.
- Acciones de teclado: un `Enter` que abre un confirm lo muestra ya (como mucho, el fundido de `--dur-instant`).
- El terminal, escribir (compositor, inputs, terminal), y las actualizaciones en vivo de listas, contadores y estados.
- Propiedades de layout (`width`, `height`, `top`, `grid-template-columns` de lo que rodea al terminal). Solo `transform` y `opacity`, y `background`/`box-shadow` para resaltes. Nunca `transition: all`. Una excepción de pintura: el `border-radius` del compositor en táctil, en `--dur-fast`, al abrirse o cerrarse el teclado (SPC-4; nada en reduced-motion).

`MOT-3` **Tokens** (`--dur-press` y `--ease-out` ya están en `tokens.css`; el resto entra con el lote de motion, #123):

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

`MOT-4` **Recetas.**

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

- `MOT-5` Nada de interfaz pasa de 300 ms. Las salidas son más cortas que las entradas. Nunca `ease-in`.
- `MOT-6` Entradas con `@starting-style` y `display … allow-discrete`, sin JS, para que sean interrumpibles.
- `MOT-7` **`prefers-reduced-motion: reduce`**: sin desplazamientos ni escalas; solo opacidad en `--dur-instant`, o nada. El drawer abre sin transformación animada (solo el fundido del fondo). Los spinners se detienen. El JS que anima (`chatScroll.ts`, el flash de `acpThread.ts`) consulta la misma media query.
- `MOT-8` **Saltos de scroll largos**: si la distancia supera dos alturas del scroller, se salta al instante hasta la última pantalla y solo esa se anima con `smooth` (tope 600 ms). Nunca un desplazamiento suave de miles de píxeles.
- `MOT-9` Sin librerías de animación: CSS, y Web Animations API solo si CSS no alcanza.

**Propuestas, sin fecha** (auditoría, «oportunidades»): plegar y desplegar secciones con `grid-template-rows 0fr→1fr` en `--dur-modal` `--ease-out` (sin animación en reduced-motion); cerrar el drawer arrastrándolo (sigue al dedo 1:1, cierra con > 0,11 px/ms o > 40 % del ancho, se puede agarrar a mitad de la animación; **nunca** un deslizamiento desde el borde para abrir: choca con el atrás de iOS).

---

## 13. Rendimiento percibido

- `PRF-1` **Respuesta en el mismo frame que la acción.** Al enviar, el texto sale del campo y el mensaje se reserva antes de cualquier `await`; un botón que espera al servidor pasa a `aria-busy` al instante.
- `PRF-2` **Sin optimismo sobre lo que decide el servidor**: cancelar, editar, revisar, mover tareas esperan su respuesta o su frame (`409` y frames deciden). Lo que la persona escribió nunca se pierde por un error.
- `PRF-3` **Una lectura por página y después solo frames** (`/ws/acp`): nada de polling para lo que llega en vivo. Al reconectar, la página se relee.
- `PRF-4` **Datos buenos sobre spinner**: una relectura no vacía la vista; un fallo deja lo último bueno marcado como desactualizado.
- `PRF-5` **Sin saltos**: las cosas que llegan después (imágenes, contadores, avisos) tienen su lugar reservado o aparecen sin empujar lo que se está leyendo.
- `PRF-6` **Listas con tope**: lo que puede crecer sin límite (preguntas en Pendientes, temas del rail) muestra una cantidad útil y «Ver N más» en el lugar; nunca se renderiza todo de una vez.
- `PRF-7` **El hilo principal es de la persona**: el renderizador de Markdown es casi lineal y con presupuesto; listas largas con tope (5000 filas en diffs); nada pesado en cada tecla.
- `PRF-8` **Números con verdad** (métricas, `metricsModel.ts`): un conteo en 0 es un dato («0 terminados»); un tiempo sin muestras es «sin dato» en `--c-muted`, con un `title` que dice por qué, nunca 0. Con menos de 5 mensajes, la mediana y el máximo llevan «pocos datos» y se muestran igual. Unidad y período siempre (`1 h 52 min`, `8,2 M`, «Mensajes terminados del … al …»). Los tokens son «Tokens procesados»: sin costo, sin límite ni porcentaje, sin total y sin color de alerta; cada contador con su propio `n` y nunca completado ni estimado (DEC-30).

---

## 14. Invariantes de Shared Terminal

No se negocian. Un cambio visual que rompe una de estas reglas está mal aunque se vea mejor.

| Invariante | Lo verifica |
|---|---|
| INV-1 | `e2e/terminal-invariant.spec.ts` |
| INV-2 | `e2e/terminal-invariant.spec.ts` |
| INV-3 | `e2e/terminal-invariant.spec.ts`, `e2e/dialogs.spec.ts` (foco devuelto) |
| INV-4 | revisión de código (ningún handler por tecla con red o layout) |
| INV-5 | `e2e/terminal-invariant.spec.ts`, `e2e/keyboard.spec.ts` |
| INV-6 | revisión de código; brecha en `main.ts` (§18) |
| INV-7 | revisión de código |
| INV-8 | tests del backend (las rutas autorizan) |

1. `INV-1` **Ningún cambio de vista envía `resize` al terminal ni abre un WebSocket.** Files, Git y Chat son overlays absolutos sobre `#terminal-area`; topic ⇄ Herramientas tampoco cambia la caja. Lo prueba `e2e/terminal-invariant.spec.ts`. Única excepción: «Tamaño del texto» envía **un** `resize`, porque es una acción explícita de la persona como achicar la ventana.
2. `INV-2` **Nunca `display: none` sobre el terminal** ni sobre un ancestro: anula la caja de xterm, lo reajusta y manda un resize de tmux a todos. Lo cubierto se oculta con `inert` (y `visibility: hidden` cuando hace falta), que no toca el layout.
3. `INV-3` **Nada le quita al terminal el foco, la selección ni el scroll.** Un toast, un frame en vivo o un re-render no mueven el foco; abrir y cerrar un diálogo devuelve el foco a donde estaba.
4. `INV-4` **Escribir no tiene latencia añadida**, ni en el terminal ni en el compositor: ningún handler por tecla que haga layout, red o re-render de la lista; los bytes del terminal van directo.
5. `INV-5` **La caja del terminal en el teléfono es constante entre vistas**: la barra de sesión y las pestañas tienen el mismo alto en todas.
   Los anchos que rodean al terminal no se animan ni se redondean a ciegas: un ancho que cae justo en el borde de una celda hace oscilar las columnas (ver el comentario de la sidebar en `modal.css`).
6. `INV-6` **`textContent` siempre**, nunca `innerHTML` con datos: todo el DOM se construye con `ui.el()` y nodos.
7. `INV-7` **Sin framework.** TypeScript, Vite y los componentes propios de `components/` y `ui.ts`.
8. `INV-8` **El backend autoriza.** La UI oculta o deshabilita por capacidad, pero nunca reemplaza un control del servidor.

---

## 15. Decisiones y sus razones

Cada decisión tiene ID, fecha y estado: **vigente** (manda), **borrador** (propuesta todavía no aprobada: no se aplica) o **archivada** (reemplazada; la fila queda con «→ DEC-n» de la que la reemplaza). Una decisión no se borra.

| ID | Fecha | Estado | Decisión | Por qué | Fuente |
|---|---|---|---|---|---|
| DEC-1 | 2026-10-31 | vigente | Overlays sobre el terminal, `inert`, test de invariante | Cambiar de vista no puede tocar tmux ni a otros espectadores | ui-unificada §5.1, §9 |
| DEC-2 | 2026-10-31 | vigente | Destructivo irreversible = diálogo que pide escribir el nombre; sin Shift-click | Un atajo invisible borra sin querer | ui-unificada §9.5 |
| DEC-3 | 2026-11-01 | vigente | Barra de sesión fusionada con el encabezado en el teléfono | Probado en iPhone: más espacio para el contenido, la caja del terminal no cambia | ui-unificada §9 |
| DEC-4 | 2026-10-31 | vigente | `dialog.ts` no usa `<dialog>` nativo | El top layer rompe la escala de capas; jsdom no lo implementa | `components/dialog.ts` |
| DEC-5 | 2026-10-31 | vigente | Paleta GitHub-dark conservada y tokenizada | Coherencia, no restyling | ui-unificada §6.4, `tokens.css` |
| DEC-6 | 2026-11 | vigente | Un solo color para la acción principal (verde); azul para foco, selección y enlaces | Dos colores para lo mismo se leen como dos cosas | revisión-ui-2 §3 |
| DEC-7 | 2026-12-02 | vigente | Una forma por significado en las señales; números solo para lo que te espera | Seis formas para tres significados; «200 resultados nuevos» tapaba las decisiones | #893 (R-A) |
| DEC-8 | 2026-12-02 | vigente | Escala tipográfica de 6 pasos en rem, mínimo 13 px, interlineado de lectura | 34 tamaños sin jerarquía; presbicia; lo que está en px no escala | #896 (7351089855) |
| DEC-9 | 2026-12-02 | vigente | Un solo gris (`--c-muted` #9da7b3), rojo de texto #ff7b72, el gris tenue eliminado | El gris tenue y el rojo no llegaban a AA en fila seleccionada | #896 (7351089855) |
| DEC-10 | 2026-12-02 | vigente | Mensajes de la persona en sans; mono solo para código | El mono pesa y corta más líneas en el teléfono | #896 H24 |
| DEC-11 | 2026-12-02 | vigente | «Tamaño del texto» global (100/112.5/125 %), un `resize` permitido | Un control para todo lo que se lee; el «Aa» queda para el terminal | #896 (7351089855) |
| DEC-12 | 2026-12-02 | vigente | ⋯ anclado en escritorio; en el teléfono, anclado a lo ancho (MOB-9) — texto corregido el 2026-12-10, #331: el código nunca abrió una hoja | Un modal grande lejos del puntero para dos ítems | #896 H4 (pulido 2) |
| DEC-13 | 2026-12-02 | vigente | Toasts abajo en el teléfono | Arriba tapaban la barra de sesión | #896 H17 |
| DEC-14 | 2026-12-02 | vigente | Una acción sin backend no se muestra, ni deshabilitada | Un control sin función es ruido y promete algo falso | #893 |
| DEC-15 | 2026-12-02 | vigente | Motion: animan diálogos, menús, hojas, drawer, toast y la presión de botones; nunca el cambio de vista, la navegación del teléfono ni los estados en vivo. Un solo juego de tokens (§12) | Lo ocasional explica de dónde viene; lo frecuente con animación se siente lento y el terminal no puede cambiar de caja | #118 (auditoría B) |
| DEC-16 | 2026-12-02 | vigente | Base nativa del teléfono: sin destello al tocar, sin «tirar para recargar», hover solo con puntero fino, `:active` visible | En el teléfono se sentía como una web: destello celeste, filas con hover pegado, recarga al llegar arriba del hilo | #118 (A2/D1) |
| DEC-17 | 2026-12-02 | vigente | Un solo estado de error por vista; una sola barra de conexión sobre el contenido | Git y Files mostraban errores crudos en inglés; con el servidor caído solo cambiaba un punto de 6 px | #118 (A3, A6) |
| DEC-18 | 2026-12-02 | vigente | Precedencia: DESIGN.md > skill `shared-terminal-design` > skills externas (Impeccable, Emil, Unslop) | Las reglas genéricas no conocen el producto; no se cambian funciones, identidad ni flujos para cumplirlas | owner (#3673), #133 |
| DEC-19 | 2026-12-02 | vigente | Una sola auditoría por pantalla: Unslop y Emil aportan sus listas a ella, no informes aparte | Varias auditorías de la misma pantalla se contradicen y se repiten | #134 |
| DEC-20 | 2026-12-02 | vigente | IDs estables para las reglas, fichas de componente con campos fijos, estado en cada decisión y la deuda referida a su regla | Citar un ID no se presta a paráfrasis; la brecha queda junto a la regla que incumple | estudio de Astryx (#134, #907) |
| DEC-21 | 2026-12-02 | vigente | El color del agente (`--acp-hue`) va solo en el avatar y el nombre; la franja lateral de sus burbujas es neutra. La respuesta anidada de una consulta se hunde en la tarjeta: fondo `--c-bg`, borde `--c-border` y guía izquierda de 2 px `--c-dim` | Con el tono en la franja, un 11 % de los agentes salía rojo, el color de «falló» (una tarjeta con borde rojo que decía «verde»). Owner: «el contraste de una respuesta dentro de otra debe ser un poco mayor» | owner (Pendientes, #3705), #135 |
| DEC-22 | 2026-12-02 | vigente | El logo es solo «Shared Terminal» en `--c-text`, peso 600, sin emoji | `⬛` es un emoji (COL-6, §2: nunca emoji como icono) y el azul de acento se leía como enlace | owner (Pendientes, #3705), #135 |
| DEC-23 | 2026-12-02 | vigente | Las siete palabras de estado de un agente (STA-14) son la lista completa | Comparadas con los estados agénticos de Astryx: cubren lo que pide su borrador (esperar a la persona pesa más que el progreso) y suman interrumpida, en cola y esperando a otro agente | #134, #907 |
| DEC-24 | 2026-12-02 | vigente | Tabla de tokens con rol, uso permitido y contraste; contrato de accesibilidad por patrón; escalera de prominencia; recetas de página | Que la próxima pantalla no tenga que deducir de diez lugares qué se puede usar | #134, #907 |
| DEC-25 | 2026-12-02 | vigente | Barras de scroll finas y siempre visibles (SPC-8), no ocultas | Owner: «la típica barra de Windows vieja; debería estar oculta o mejor estilada». Se estiliza en vez de ocultarla: con presbicia, la posición en un tema largo es información | owner (#3721), #135 |
| DEC-26 | 2026-12-03 | vigente | Mover en Files solo desde «Mover a…» y la selección múltiple; arrastrar en el árbol queda para subir | Soltar ya significa «subir» (una forma por significado), un soltar fuera de lugar movería sin confirmar, y el arrastre no tiene alternativa por teclado ni existe en el teléfono | @designer (#895 fase 2), @architect |
| DEC-27 | 2026-12-03 | vigente | Sugerencias del compositor: textbox con `aria-autocomplete`, no combobox (A11Y-13) | Un `<textarea>` con rol combobox deja de leerse como campo de varias líneas, y `aria-expanded` no está permitido en un textbox | #157, #907 |
| DEC-28 | 2026-12-03 | vigente | Eliminar un archivo de la Biblioteca no pide confirmación: lo dice un toast con «Deshacer» (CMP-6). «Liberar espacio», que es irreversible, confirma escribiendo la cantidad (DEC-2) | Con «Eliminados» y «Restaurar», borrar se deshace en un toque, y CMP-14 no confirma lo que se deshace en un toque | @designer (#894, Adjuntos II), @architect; informado al owner |
| DEC-29 | 2026-12-04 | vigente | Búsqueda global con Ctrl/⌘+K, salvo Ctrl+K con el foco en el terminal (Linux, Windows): ahí es del shell. También `/` fuera de un campo. Ctrl/⌘+F en un tema queda pendiente de decisión del owner: hasta entonces, solo el botón | INV-3: nada le quita al terminal sus teclas; tomar Ctrl+F es tomar un atajo del navegador | @designer (#141 §0) |
| DEC-30 | 2026-12-04 | vigente | Resumen (`#/overview`) es «ahora» y va en vivo; las métricas de un período van aparte y a pedido. En el escritorio Resumen ocupa el área vacía de `#/`; en el teléfono la lista sigue siendo la entrada y «Resumen» es su primera fila. La concurrencia de un agente se dice «2 de 2 a la vez», nunca «slots» | Si se mezclan, Resumen tarda; «slot» es jerga interna (TYP-7) | r4-design (#148), @architect (O-1) |
| DEC-31 | 2026-12-04 | vigente | Tablero B: una palabra por tarjeta (STA-15), una franja «Te esperan» arriba, tarjetas de título + una línea, sin «Cómo se lee» | Con presbicia, el tablero no se leía: lo que esperaba a la persona quedaba repartido en tres columnas y fuera de la pantalla, y cada tarjeta tenía hasta 9 renglones y 5 colores | owner (#4768), #174, #180 |
| DEC-32 | 2026-12-05 | vigente | Plantillas de mensaje: solo texto, sin variables. El primer `‹…›` que traen queda seleccionado para escribir encima; «Para:» no se toca. Se insertan con `/` al principio de una línea (A11Y-13) o con el botón «Insertar plantilla» de 44 px junto a 📎 (menú anclado, CMP-5); orden: las del proyecto del tema, después las globales; dentro de cada grupo, la más usada primero. En el teléfono el menú del botón es la hoja de acciones (MOB-9), y «Plantillas» y su editor son hojas de pantalla completa a ≤ 600 px. Viven en «Plantillas», pestañas Sesión · Mensaje (CMP-9) | Una sintaxis de variables es algo más que aprender y no hay un caso que la pida; `/` en medio de una frase es texto (rutas, «y/o»). El `/` de DEC-29 es fuera de un campo: no choca | @designer (#938 §3), @architect (R5 punto 4) |
| DEC-33 | 2026-12-05 | vigente | «Ajustes del agente» tiene tres pestañas, General · Instrucciones · Skills (CMP-9, `tablist`): diálogo ancho de tamaño fijo en el escritorio, hoja a pantalla completa en el teléfono. Las instrucciones y las skills se leen del disco del agente, no de la base. Guardar instrucciones vale desde el próximo mensaje de cada tema, sin perder contexto y sin interrumpir el que corre; «Empezar de cero» no se dibuja (el backend no lo ofrece, DEC-14) | Lo que se ve es lo que el agente tiene; el runner reabre la sesión del tema con el archivo cambiado y Claude Code agrega el texto nuevo una vez (docs/ACP_AGENTS.md §2a) | @designer (#938 §0–§2), @architect (R5) |
| DEC-34 | 2026-12-05 | vigente | «↑ Tu último mensaje» en un tema: segunda pastilla flotante, a la izquierda de «↓ N nuevos»; solo cuando tu último mensaje quedó al menos 1,5 alturas de la vista por encima (2026-12-09, owner #6014: antes, en cuanto quedaba entero arriba); lo deja arriba (8 px), no centrado. Las pastillas del hilo son a lo sumo dos | En un tema largo, volver a lo que uno preguntó para ver quién respondió era scrollear a ciegas. Arriba y no al centro: lo que se quiere ver es lo de debajo (estados y respuestas) | owner (#4957), @designer (#4959), #181 |
| DEC-35 | 2026-12-06 | vigente | Eliminar una conversación **viva** es archivarla y después eliminarla, con **una sola** confirmación que pide escribir el título (el mismo diálogo que «Eliminar definitivamente», DEC-2) y dice que primero se archiva. Si archivar responde `409 in-use`, no cambia nada y se muestran los motivos; si archiva y la eliminación falla, el diálogo dice «Quedó archivada, no eliminada», por qué y que está en Archivo | La API no desarchiva: un tema que quedó a medias tiene que decir dónde está y por qué. Una sola confirmación porque la persona ya eligió eliminar, no archivar | @designer (rail del proyecto, #5227), @architect (#5228) |
| DEC-36 | 2026-12-15 | vigente | «Conocimiento»: una página por proyecto (lista y detalle, CMP-24), un solo formulario (CMP-25), cuatro palabras de estado (STA-16), «Guardar como conocimiento…» en el ⋯ de un mensaje (CMP-5) y su grupo en Búsqueda después de Tareas (CMP-20). Sin página global propia: lo global se ve desde cualquier proyecto con el filtro «Global» | Lo que se ofrece solo a los agentes tiene que verse y verificarse en un lugar; un formulario parecido por pantalla es deuda | ux-detalle §1–§3 (#517), adenda 1 de #1180, #527 |
| DEC-37 | 2026-12-15 | vigente | Las páginas del proyecto en el rail van en 2×2, con el icono al lado del rótulo (CMP-13) | Una cuarta columna cortaba «Conocimiento» a 360 px y 125 %; sacar «Guardados» le cambiaba la navegación a la persona | ux-detalle §1.1 (P6), adenda 1 de #1180 |
| DEC-38 | 2026-12-15 | vigente | Enmienda a DEC-33: la memoria nativa del agente es una vista de solo lectura dentro de «Instrucciones» («Memoria de @x · N archivos · Ver ›», con «‹ Instrucciones»), no una cuarta pestaña. Se lee del bind mount del host: no tiene el estado «sesión detenida» | Una cuarta pestaña desbordaba la tira a 360 px; las autorizaciones van en las instrucciones y verlas juntas es lo útil | ux-detalle §7, adenda 1 de #1180, #527 |
| DEC-39 | 2026-12-15 | vigente | Receta de línea resaltada (§6): regla de 2 px `--c-warn`, fondo al 8 % y prefijo para el lector de pantalla | Hoy la usa solo la memoria; un segundo caso la reusa en lugar de inventar otra marca | ux-detalle §7.2, §8.7 |
| DEC-40 | 2026-12-15 | vigente | Excepción a CMP-2: el dominio de una URL externa se muestra como texto cuando es la fuente de algo que se va a tomar por cierto | Dice de dónde viene el texto; la URL entera sigue en el `title` | ux-detalle §1.3, §8.8 |
| DEC-41 | 2026-12-15 | borrador | Continuidad visible: un agente que sigue solo se dice en la voz del sistema, con una nota centrada en el tema («Shared Terminal · @dev sigue con #21», el motivo y «Tarea ›», el texto plegado en «Ver el texto»). No es novedad: no pone el tema en negrita ni «Nuevos desde tu última visita», y no va a Pendientes; solo lo **retenido** sube de escalón (STA-12). La continuidad es una fila de Automatización del proyecto (Apagada · Observando · Activa), no una pantalla. El contexto que recibió el agente se ve a demanda desde el ⋯ del mensaje (CMP-5), literal | Un arranque automático que se anunciara como novedad haría ruido en cada tarea; lo que la persona tiene que decidir es lo que se retuvo (un bucle, el tope de 24 h, el presupuesto). El bloque va literal porque el backend lo guarda como texto (@architect, #1221) | ux-detalle §4–§6 (#526), adenda 1 de #1180 |
| DEC-42 | 2026-12-15 | borrador | En Pendientes, «Resultados retenidos» pasa a **«Retenidos»**: incluye las continuaciones que no se pidieron (sin avances, tope de 24 h, sin presupuesto, con su frase y su ayuda) y el deploy que no llegó («deploy de abc1234 · vencido», que lleva al tema donde se declaró). Ninguna ofrece «Pedírselo igual»: la acción es «Dar por vista» | Ya no son solo resultados de GitHub; la palabra corta entra en el teléfono. La lista de tareas por aprobar con su antigüedad (ux-detalle §6.2) queda fuera de esta etapa (@architect) | ux-detalle §4.5, §6 (#526) |
| DEC-43 | 2026-12-31 | vigente | Ajustes del proyecto tiene tres pestañas, General · Automatización · Esperas (CMP-9, `tablist`), con la dirección por pestaña; el registro muestra 10 filas y «Ver 20 más»; en el teléfono las ayudas van a `--fs-m` y los rótulos de bloque a `--fs-m` 600 `--c-text`. | Una sola columna dejaba Instrucciones y Secretos, lo que más se edita, debajo de un registro de hasta 200 filas de tres renglones en el teléfono; las ayudas de 14 px en gris no se distinguían de los rótulos. Sin contador en la etiqueta y sin cuarta pestaña: a 360 px con Grande no entran | Propuesta de @designer (#1745) |
| DEC-44 | 2026-12-31 | archivada → DEC-45 | El encargo del Manager (8C) se lee entero: en T, el texto exacto que salió en un recuadro hundido y en `--c-text`; en X, el pedido del Manager sin plegar. El pie de las respuestas del Manager pasa a «Cómo llegó a esto ▾» y suma los encargos. «Puede encargarle trabajo» y «Responsable» son una casilla y un `select` de CMP-16, sin componentes nuevos | Es el pedido de la persona dicho por otro: la tarjeta es el control de lo que salió (spec-8c §8, riesgo residual) | Criterio de @designer, #1750 y adenda #1757 |
| DEC-45 | 2027-01-02 | vigente | Los encargos del Manager salen del hilo de T: los de un mensaje de la persona son **un renglón vivo** («Esperando a …», Actividad del turno) bajo la última respuesta del Manager y, contestados, **el pie de esa respuesta** («Le escribió a … ▾», que reemplaza a «Cómo llegó a esto ▾»). El texto exacto sigue a un toque, entero; con un solo proyecto, abrir el renglón lo muestra directo. El tipo no va en el hilo (sí en la fila del proyecto y en X). La ejecución se autoriza en **Decisión tuya**, un bloque con textos fijos del código. «Qué le puede encargar» reemplaza a «Puede encargarle trabajo»: un `select` de tres modos de CMP-16 | Una tarjeta por encargo llenaba el hilo de lo que la persona no escribió y la línea de espera se repetía; la persona no quería la interfaz transitoria (2311/2314). Lo que autoriza una ejecución no puede salir del modelo (reconciliación §5.6). Con un solo proyecto, la lista sería un paso vacío (@architect, #15316) | Criterio de @designer, `docs/design/etapa-8/ux-8c1.md` (#1588, reemplaza al compartido 2383), revisado por @architect |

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

- **Precedencia (DEC-18).** Este documento > la skill `shared-terminal-design` > las skills externas (Impeccable, Emil, Unslop; registro en `docs/design/external-skills.md`). Si una recomendación externa contradice una regla de acá, gana la regla. Si la regla parece equivocada, se propone cambiarla (decisión en §15 como **borrador**, con su razón) y no se aplica hasta que pase a vigente.
- **Una sola auditoría por pantalla (DEC-19).** Una pantalla tiene una auditoría (hoy, la #118). Las listas de Unslop (`signs.md`) y de Emil alimentan esa auditoría o el refinamiento de una superficie concreta; no producen informes aparte que la repitan.
- Una decisión nueva entra con ID, fecha, estado y razón en §15, y con la regla en su sección, en el mismo PR que la aplica o en uno de documentación.
- **IDs:** una regla nueva toma el siguiente número de su prefijo. Una regla que cambia conserva su ID; una que se elimina deja el número retirado (no se reutiliza).
- **Preferencias de la persona** (método de learn-taste): solo lo que la persona dijo, editó o confirmó; la regla a nivel de clase de componente, con valores y tokens; su porqué en sus palabras (si no lo dio, marcado *inferido* y confirmado antes de escribirlo); y un comentario `<!-- fecha: «sus palabras» -->` debajo. Si una regla escrita no alcanzó, se reescribe más estricta en vez de duplicarla.
- Lo que se puede detectar por código (un hex literal, un `font-size` en px, `transition: all`) conviene convertirlo en un chequeo en lugar de una frase más.
- **`npm run lint:design`** (frontend; corre dentro de `npm run lint`, en el CI) es ese chequeo: falla ante un color literal (COL-1), un `font-size` que no es un `--fs-*` (TYP-2; si además queda por debajo de 13 px, lo dice) o una familia literal (TYP-1) en `frontend/src/styles/*.css` más allá de la tabla «Excepciones del chequeo `lint:design`» de §18, que lee de este archivo, y ante un token que este documento nombra y `tokens.css` no define. Cada error dice archivo, línea, regla y por qué; avisa cuando una fila de deuda se puede bajar. Las reglas viven en `frontend/src/designLint.ts`.
- Cuando se paga una deuda de §18, se borra su fila; si la regla tenía una «Brecha:», también.

---

## 18. Deuda conocida

Medida sobre `origin/main` @ `e8ff407` (2026-12-02, después del Pulido 1 #108 y los lotes 1 y 2) y en la auditoría #118. Cada fila cita la regla que incumple. Se paga cuando un PR toca el archivo; lo marcado con una tarea entra con ella (#120 lote 1, #121 lote 2, #122 lote 3, #123 lote 4 y #135 lote 5 ya entraron: sus filas salieron o quedó solo lo que no pagaron); #112 R-B.

| Regla | No la cumplen | Dónde se paga |
|---|---|---|
| COL-1 | colores literales (hex o `rgb()` numérico) fuera de `tokens.css`: ver la tabla de excepciones de abajo | por pantalla |
| SPC-4 | radios en px que no son token ni píldora: `board` 5 (2, 9, 15, 22 px), `auth` y `modal` 12 px, `chat` 9 px | por pantalla |
| SPC-6 | varias sombras distintas en menús, toasts, el drawer y el detalle de tarea | por pantalla |
| CMP-1 | clases de botón con alturas propias (medido antes de #108: ~18 clases, de 18 a 42 px) | volver a medir; por pantalla (H11) |
| CMP-2 | estilos de enlace propios fuera de `.tb-cta` (medido antes de #108) | volver a medir |
| CMP-5 | ⋯ no anclado en escritorio: barra de sesión, filas y secciones de la sidebar, menú de la cuenta | pulido 2 (H4) |
| CMP-9 | tres segmentados: `.acp-inbox-tabs` (`acp-topic.css`), `.files-seg` (`files.css`), `.tb-seg` (`board.css`) | por pantalla |
| STA-1 | 76 líneas con `:hover` sin `(hover: hover)`, en `actions`, `admin`, `auth`, `board`, `chat`, `dialog`, `files`, `git`, `modal`, `projects`, `session-form`, `shell`, `terminal`, `terminal-panes`, `toast` y `tools` (`.css`) | por pantalla |
| STA-10 | el punto de conexión siempre visible (`main.ts`), no solo con problema | H18, sin fecha |
| PRF-6 | Pendientes: una tarjeta de ~190 px por pregunta en el teléfono; todo se renderiza (4.454 nodos con 120 preguntas) | #112 |
| PRF-6 | rail: 40 temas activos en la última semana empujan Equipo ~1.400 px abajo; «Hace más de 7 días» solo pliega los quietos | R-B (#112), con «Ordenar conversaciones» |
| PRF-5 | CLS 0,18–0,25 en escritorio (secciones del rail, burbujas del tema) | **verificar** con fuentes reales antes de priorizar |
| COL-7 | tokens que sobran: `--c-report` (= `--c-ok`), `--c-err-soft` junto a `--c-err-text` (dos rojos claros), `--c-ok-muted`, los triples `-rgb` (reemplazables por `color-mix()`); falta un token para el texto sobre el acento (hoy `--c-white`) | sin renombrar todavía; por pantalla |
| INV-6 | `main.ts`: alternar login/registro y la etiqueta del atajo usan `innerHTML` con literales | cuando se toque `main.ts` |
| MOT-3, MOT-4 | toast sin salida; las hojas de `actionMenu` (se crean y se quitan del DOM) sin salida animada; duraciones y curvas literales en `toast` (entrada), `chat`, `acp-chat` (giro), `sidebar-sessions`, `board` (destello) | por pantalla |
| MOT-8, MOT-7 | `chatScroll.ts`: scroll suave sobre toda la distancia (tope 1,5 s); `files-spin` sin reduced-motion | sin fecha |

### Excepciones del chequeo `lint:design`

El chequeo de CI falla ante un color literal (COL-1), un `font-size` fuera de la escala `--fs-*` (TYP-2) o una familia literal (TYP-1) en `frontend/src/styles/*.css`, salvo en estas filas. Formato fijo para que un script la lea: una fila por archivo y regla; **Tipo** es `permanente` (justificada) o `deuda` (se borra la fila cuando se paga); **Máximo** es la cantidad tolerada hoy, para que la deuda no crezca. Los comentarios CSS no cuentan.

| Archivo | Regla | Tipo | Máximo | Motivo |
|---|---|---|---|---|
| `frontend/src/styles/tokens.css` | COL-1 | permanente | — | define los valores |
| `frontend/src/styles/tokens.css` | TYP-1 | permanente | — | define las familias |
| `frontend/src/styles/actions.css` | TYP-2 | permanente | 3 | muestras de «Tamaño del texto» en px a propósito: en rem se componen con el tamaño ya elegido |
| `frontend/src/styles/shared.css` | TYP-2 | permanente | 1 | flechas ‹ › del visor de imágenes (`.sv-nav`, 1.75rem): un glifo de navegación sobre la foto, no texto; en la escala quedaría chico como blanco |
| `frontend/src/styles/acp-chat.css` | COL-1 | deuda | 4 | `#fff` del avatar y sombras |
| `frontend/src/styles/acp-chat.css` | TYP-2 | deuda | 1 | compositor `15px/22px`: atado a la superficie de 44 px y al tope de 8 líneas (`max-height`); pasa a `--fs-m` y rem junto con esas cuentas |
| `frontend/src/styles/acp-topic.css` | COL-1 | deuda | 10 | texto sobre la píldora ámbar (`#1b1300`) y translúcidos |
| `frontend/src/styles/actions.css` | COL-1 | deuda | 3 | fondos de hover de menú y pestaña |
| `frontend/src/styles/admin.css` | COL-1 | deuda | 5 | ámbar de «tomar control» y un gris de ayuda |
| `frontend/src/styles/base.css` | COL-1 | deuda | 1 | borde del spinner |
| `frontend/src/styles/board.css` | COL-1 | deuda | 1 | sombra del detalle de tarea |
| `frontend/src/styles/chat.css` | COL-1 | deuda | 2 | translúcidos |
| `frontend/src/styles/dialog.css` | COL-1 | deuda | 2 | rojo del botón destructivo del modal |
| `frontend/src/styles/mobile.css` | COL-1 | deuda | 2 | sombra y fondo del drawer |
| `frontend/src/styles/modal.css` | COL-1 | deuda | 3 | sombras y fondos |
| `frontend/src/styles/projects.css` | COL-1 | deuda | 1 | triángulo de aviso |
| `frontend/src/styles/session-form.css` | COL-1 | deuda | 5 | píldora ámbar y translúcidos |
| `frontend/src/styles/shared.css` | COL-1 | deuda | 7 | velos negros sobre fotos (visor, mosaico «+N», flechas), hovers blancos del visor y la capa de arrastre (→ `color-mix()` sobre `--c-bg`) |
| `frontend/src/styles/shell.css` | COL-1 | deuda | 1 | fondo translúcido |
| `frontend/src/styles/sidebar-sessions.css` | COL-1 | deuda | 4 | fila activa y punto de sesión fallida |
| `frontend/src/styles/terminal-panes.css` | COL-1 | deuda | 2 | translúcidos |
| `frontend/src/styles/toast.css` | COL-1 | deuda | 1 | sombra |
