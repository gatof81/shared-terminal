# Auditoría inicial de UI/UX sobre la app real (tarea #118, objetivo #114)

Esta auditoría parte de la revisión de 24 hallazgos (H1–H24, #896) y no los repite. Cubre lo que aquella no recorrió: datos extremos, motion, el teléfono como app nativa, teclado y lectores de pantalla, errores y reconexión, estabilidad del layout, y el compositor, los estados del hilo y el Git en profundidad.

## Cómo se midió y qué límites tiene

- **Navegador:** Chromium headless 1.52 de Playwright, con dos proyectos: `desktop` (1280×800) y `mobile` (390×844, `isMobile` + `hasTouch`, coarse). La base es la rama `work/ux-review`, con `origin/main` @ `78db571` (R-A) mergeado.
- **WebKit:** no se pudo correr. `npx playwright install webkit` bajó el binario (`webkit-2158`), pero el host no tiene 44 bibliotecas del sistema: gstreamer, flite, epoxy, enchant, libavif y otras. No las instalé. **No hay cobertura de Safari ni de WebKit**, y nada de este informe está validado en un iPhone.
- **Datos extremos:** el mock del e2e (`e2e/mockBackend.ts`) se amplió solo en el trabajo, con la función `extreme()` de `assets/ux-audit/audit.spec.ts`. Carga:
  - 14 agentes, con nombres de hasta 32 caracteres (el límite del backend, `acp/agents.ts:129`);
  - 5 proyectos, uno de 80 caracteres (el límite, `projects/directory.ts:21`);
  - 40 temas, uno de 120 caracteres (el límite, `acp/conversations.ts:27`), uno sin espacios, con emoji, japonés y árabe;
  - un tema con 300 mensajes (el cliente pide páginas de 100);
  - 60 tareas, una de 200 caracteres;
  - 200 ítems en Pendientes (120 preguntas abiertas y 80 interrupciones);
  - 33 sesiones, una de 64 caracteres.
- **Errores:** se forzaron con `page.route` (502) y cortando los sockets.
- **Fuentes:** son las Liberation del e2e. El emoji y el CJK salen como cuadrados vacíos, así que **no evalué glifos de emoji ni de CJK**, solo su caja.
- **Teclado abierto:** no lo medí de nuevo. Ya está en la revisión anterior, con su simulación.
- **Mediciones por captura (`*.json`):**
  - inputs con letra menor a 16 px;
  - texto que desborda su caja o sale de la pantalla;
  - CLS (con PerformanceObserver `layout-shift`);
  - nodos del DOM.
  - Aparte, el orden de Tab y el anillo de foco (`K1-tab-order.txt`), la devolución del foco en diálogos (`K2-dialog-focus.txt`), el árbol de accesibilidad (`K3*.yml`) y los fotogramas del drawer (`M3`).
- **Evidencia:** `assets/ux-audit/{desktop,mobile}/*.png`, junto con las mediciones. Las citas como `mobile/X4c` se refieren a esas capturas.

**Cómo leer las marcas:**
- **Tamaño:** S, M o L.
- **Alcance:** «CSS» o «front» (frontend).
- **Duplicados:**
  - **=#108** significa que ya está en Pulido 1.
  - **=R-B #112 / =R-C #113 / =R-D** significa que ya está en esa entrega.
  - **=#906** significa que ya está en el PR abierto de H6/H13.
  - **NUEVO** significa que no está en curso.

---

## A. Lo que más afecta el uso real

### A1 · En el teléfono, «Revisar interrupción» queda fuera de la pantalla — **Broken** · S · CSS · NUEVO
- **Qué:** con un agente de nombre largo (válido hasta 32 caracteres), la fila de estado por destinatario empuja el botón hasta x=423 en un viewport de 390. El botón queda cortado y no se puede tocar entero (`mobile/X4c`, `X4b`; medido en `spill`).
- **Por qué:** `acp-topic.css:248` usa `grid-template-columns: 20px auto minmax(0,1fr)`. La columna `auto` del nombre se queda con el ancho, y `.btn` tiene `white-space:nowrap; flex-shrink:0` (`base.css:54`).
- **Arreglo:**
  - `.acp-rs { grid-template-columns: 20px minmax(0,max-content) minmax(0,1fr) }`
  - `.acp-rs-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }`
  - A ≤480 px: `.acp-rs .acp-review-btn { grid-column: 2 / -1; justify-self:start }`.
- *Ya se lo mandé a @architect como adelanto (#3354, ítem 1).*

### A2 · El teléfono no se siente como una app: hay destello al tocar, hover que queda pegado y «tirar para recargar» — S · CSS · NUEVO (el detalle de cada caso, en D)
- **Qué se midió (`mobile/M1-native.json`):**
  - `-webkit-tap-highlight-color` vale el de defecto (`rgba(51,181,229,.4)`).
  - Hay 102 reglas `:hover`, y ninguna está bajo `@media (hover:hover)`.
  - `overscroll-behavior-y` vale `auto` en html y body.
  - No hay `touch-action: manipulation` ni `:active` en `.btn` y las filas.
- **Impacto:** cada toque da un destello celeste; en iOS la fila tocada conserva el fondo de hover; en Chrome Android, al llegar arriba del hilo se puede recargar la app; y en ningún botón se nota que se está presionando.
- **Arreglo:** está en D1. *Adelanto #3354, ítem 2.*

### A3 · Cuando el servidor no responde, solo cambia un punto de 6 px, y en el teléfono ni eso se ve — M · front · NUEVO (se relaciona con H18)
- **Qué:** con todas las llamadas devolviendo 502 durante 16 s, lo único que cambia es el punto del encabezado, que pasa a ámbar (`desktop/E4b`). En el teléfono ese punto está dentro del botón «Cuenta» del drawer, así que no se ve desde el tema. El hilo sigue igual, como si estuviera en vivo.
- **Impacto:** la persona sigue escribiendo y esperando respuestas que no van a llegar.
- **Arreglo:**
  - Cuando `setServerReachable(false)` dura tres sondeos (`main.ts:344`, el mismo criterio de hoy), mostrar sobre el contenido la barra que ya existe para el socket ACP: «Sin conexión con el servidor · reintentando…». Es la de `acpLiveBanner`: en el teléfono se ve bien bajo el encabezado (`mobile/E2`); en escritorio va arriba del contenido, no en la columna del rail.
  - Si los dos problemas coinciden, la barra es una sola y gana el mensaje del servidor.
  - Al volver la conexión, la barra se va.

### A4 · Las listas largas del rail tapan al equipo — M · front · **coordinar con R-B #112 («Ordenar conversaciones»)**
- **Qué:** con 40 temas, Tareas, Equipo y Trabajos quedan unos 1.400 px más abajo, en escritorio y en el teléfono (`desktop/X2`, `mobile/X2b`). El estado de los agentes, que es lo que más se consulta, queda fuera de vista. No hay tope ni «ver más».
- **Arreglo:** mostrar 8 temas: los que tienen algo sin leer o que espera a la persona, y después los más recientes. Al final, una fila «Ver los N temas restantes», que expande en el lugar. El orden es el que defina R-B.

### A5 · Pendientes con 200 ítems: cada pregunta ocupa unos 190 px en el teléfono — M · front · **seguimiento de R-A** (=#906 solo en lo de pantalla completa)
- **Qué:** cada pregunta es una tarjeta (pregunta + Responder + Omitir) con un botón «Ver en el tema» aparte debajo (`mobile/X5`). Con 120 preguntas son unos 23.000 px de scroll y 4.454 nodos, porque se renderiza todo sin cortar.
- **Arreglo:**
  - Fila compacta: pregunta en una línea con clamp 2, a su lado «Responder» (44 px), y el tema como enlace de la fila en lugar del botón suelto.
  - Mostrar 20 por tema y, después, «Ver N más».
- Además, la pestaña «Requiere tu decisión · …» corta justamente el número. *Adelanto #3354, ítem 3: separar el conteo en un span con `flex-shrink:0`, usar «Decidir» a ≤400 px y `min-height:44px`.*

### A6 · Los estados de error no se parecen entre sí, y Git muestra texto en inglés — S · front · NUEVO
- **Qué:**
  - El tablero tiene título, explicación y «Reintentar» (`desktop/E5`). Está bien.
  - Git muestra una línea roja: «No se pudo leer el repositorio: **Request failed (502)**», con un botón chico, y el panel derecho sigue diciendo «Elegí un archivo con cambios para ver su diff», lo que contradice el error (`desktop/E6`). Files hace algo parecido (`E6b`).
- **Arreglo:**
  - Un solo estado de error, el del tablero: título («No se pudo leer el repositorio»), una frase en español («El servidor respondió con un error (502). Reintentá en unos segundos.») y «Reintentar» como `.btn`.
  - Mientras la lista falla, el panel de diff queda vacío.
  - Nada de `Request failed` en la UI: el mensaje crudo va solo al `title`.

### A7 · Los nombres largos rompen los menús del compositor — S · CSS · NUEVO
- **Menú «@» en el teléfono:** los avatares de los agentes de nombre largo quedan aplastados en óvalo, la «P» y la «F» de `mobile/X4`.
  - Arreglo: `flex-shrink:0` en `.acp-avatar` dentro del menú.
- **Menú «+» de destinatarios en escritorio:** las filas tienen dos formas, con el estado al lado o abajo, y el estado de un agente ocupado en un tema de 120 caracteres llega a 3 líneas (`desktop/X4b`).
  - Arreglo: el estado siempre en la segunda línea, con `white-space:nowrap; overflow:hidden; text-overflow:ellipsis`. Filas de alto fijo: 44 px en coarse, 40 en fine.
- **Chips «Para» en el teléfono:** un chip de nombre largo mide unos 280 px. La fila desborda (llega a x=538) y no hay ninguna señal de que se puede deslizar (`mobile/X4c`).
  - Arreglo: `.acp-chip-name { max-width: 14ch; overflow:hidden; text-overflow:ellipsis }` con `title`, más una máscara de degradé de 16 px en el borde derecho cuando hay desborde.

---

## B. Motion: qué anima hoy, qué debería y qué no

Las reglas aplicadas son las de las skills improve-animations y find-animation-opportunities, en modo auditoría y sin subagentes: entrar y salir con ease-out; nada de ease-in en UI; animar solo transform y opacity; respetar reduced-motion; y no animar lo que se repite decenas de veces por día.

### Inventario real

Lo obtuve con grep sobre `src/styles` y `src/*.ts`. En el drawer, además, leí los fotogramas.

| Superficie | Hoy | Frecuencia | Veredicto |
|---|---|---|---|
| Drawer del teléfono (`mobile.css:47`) | `transform .2s ease` (fotogramas: −155, −59, −8, 0 px a ~40 ms) | Decenas por día | Curva débil y sin reduced-motion (B2) |
| Fondo del drawer | Aparece de golpe (`display:block`, sin transición) | Ídem | Fundido de 200 ms (B2) |
| Diálogos, menús ⋯, hoja de acciones, Pendientes, panel de detalle de tarea | **Nada**: aparecen y desaparecen en un fotograma | Ocasional | Deberían animar (B1) |
| Toast (`toast.css:34`) | `toast-in` 180 ms ease-out (keyframes), sale de golpe | Ocasional | Bien la entrada; falta la salida (B4) |
| Píldora «↓ N nuevos» (`chat.css:48`) | 160 ms ease-out de entrada, 120 ms de salida, `@starting-style`, reduced-motion | Decenas | **Correcto**: es el modelo a copiar |
| Salto al final (`chatScroll.ts:114`) | `scrollTo smooth` sobre toda la distancia (con 79 nuevos, unos 8.000 px) | Decenas | Recortar (B3) |
| Flash del mensaje al que se va (`acp-chat.css:705`) | 1,2 s quieto + 600 ms ease-out, sombra y fondo; reduced-motion | Ocasional | Correcto: tiene propósito y no mueve el layout |
| Flash de tarjeta en el tablero (`board.css:972`) | Keyframe de 1,8 s, solo tras un 409 | Rara | Correcto |
| Spinners (`base`, `files`, `git`, `acp-chat`) | 0,8 s linear | — | Correcto. `files-spin` no tiene reduced-motion (LOW) |
| Hover de filas de la sidebar | `background .1s` | Decenas | Correcto |
| Cambio de vista Terminal, Files y Git | Nada | Cientos | **No debe animar**: es frecuente y lo cubre el invariante de la terminal |

### B1 · Diálogos, menús y hojas aparecen y desaparecen de golpe — M · CSS (`modal.css`, `actions.css`) · NUEVO (complementa H4 de #896)
- **Por qué importa:** son acciones ocasionales. Que se abran sin transición hace que el contenido «salte» al frente, y en el teléfono la hoja no dice de dónde viene.
- **Valores (usan el mismo patrón que ya tiene `chat.css:48`: `@starting-style` + `display … allow-discrete`, interrumpible):**
  - Tokens nuevos en `tokens.css`:
    - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`
    - `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`
    - `--dur-fast: 150ms`
    - `--dur-modal: 200ms`
  - Diálogo centrado: entra con `opacity 0→1` y `scale .97→1`, `var(--dur-modal) var(--ease-out)`, origen center. Sale con opacidad sola, en 150 ms. El fondo, con opacidad en 200 ms.
  - Menú anclado (⋯): entra con `opacity` y `scale .97→1` en 150 ms `var(--ease-out)`, con `transform-origin` en la esquina del disparador (`top right` con `anchorAlign:"end"`, si no `top left`). No sale con animación.
  - Hoja del teléfono (hoja de acciones, Pendientes a pantalla completa): `translateY(24px)→0` + opacidad, 240 ms `var(--ease-drawer)`. Sale en 180 ms.
  - Panel de detalle de tarea en escritorio: `translateX(16px)→0` + opacidad, 200 ms `var(--ease-out)`.
  - `@media (prefers-reduced-motion: reduce)`: solo opacidad, en 100 ms.
- **No animar:** los diálogos de confirmación que se abren con teclado como resultado inmediato de una acción. Un `Enter` que abre un confirm tiene que mostrarlo ya. A esos se aplica solo la opacidad de 100 ms.

### B2 · El drawer del teléfono: curva débil, fondo sin transición y sin reduced-motion — S · CSS · NUEVO
- **Arreglo:**
  - `#sidebar { transition: transform 280ms var(--ease-drawer) }` al abrir y 200 ms al cerrar (`main:not(.sidebar-open) #sidebar { transition-duration:200ms }`).
  - Fondo: `opacity 0→1` en 200 ms, con `@starting-style`.
  - En reduced-motion: `transition: none` en la transformación y solo el fundido del fondo.
- **Gesto de arrastre:** está en D2.

### B3 · «↓ N nuevos» anima en suave a lo largo de miles de píxeles — S · front (`chatScroll.ts:114`) · NUEVO
- **Por qué importa:** con 79 nuevos, el desplazamiento suave recorre unos 8.000 px. Se ve el contenido pasar sin poder leerlo, y la animación «reclama» el scroll hasta 1,5 s (`JUMP_MAX_MS`).
- **Arreglo:** si la distancia supera 2 alturas del scroller, saltar al instante a `top − clientHeight` y animar solo la última pantalla con `smooth`. `JUMP_MAX_MS` baja a 600.

### B4 · El toast sale de golpe — S · CSS · LOW · NUEVO
- **Arreglo:** salida con `opacity` en 150 ms `ease-out`, con la clase `.leaving` antes de quitarlo.
- **Nota:** la ubicación del toast en el teléfono ya está en H17 (=#108).

### Qué NO debería animar (se descartan a propósito)
- **Cambio de vista Terminal, Files y Git, y la ida y vuelta entre tema y Herramientas.** Es de alta frecuencia y cada fotograma retrasa el trabajo. Además, el invariante exige que no haya resize de la terminal.
- **Transiciones «push» entre pantallas en el teléfono** (lista → proyecto → tema). El gesto de atrás de Safari y de Chrome ya anima con su propia captura; un push en JS se duplica con el gesto y deja saltos. La navegación queda instantánea.
- **El cambio de estado por destinatario** (en cola → trabajando → respondió). Con 14 agentes cambia todo el tiempo, y animarlo sería ruido. Alcanza con el color del punto, que ya cambia.
- **Los mensajes nuevos de los agentes.** Ya los señalan el divisor y la píldora, que alcanzan. Un deslizamiento por mensaje con 14 agentes activos sería ruido.

### Oportunidades que conviene tomar (find-animation-opportunities)
- **Plegar y desplegar secciones** (sidebar, «Conversaciones archivadas»): hoy es instantáneo. Es ocasional y ayuda a ver qué se abrió. Se puede hacer con `grid-template-rows 0fr→1fr` en 200 ms `var(--ease-out)`, y sin animación en reduced-motion. LOW.
- **Presión de los botones** (`:active`) con `scale(.97)` en 120 ms. Está en D1.

---

## C. Teclado y lectores de pantalla

**Lo que ya funciona:**
- El anillo de foco es visible en todo lo recorrido: 2 px `--c-accent` en la mayoría, y en el compositor un borde de acento (`K4-focus-*.png`).
- El foco entra y vuelve en los diálogos: Sesión nueva → input → Esc → «+ Sesión nueva»; el menú de cuenta con flechas y Esc vuelve al avatar; Pendientes con Esc vuelve a su botón (`K2-dialog-focus.txt`).
- El orden de Tab es lógico: encabezado → rail → tema → hilo → compositor (`K1-tab-order.txt`).
- Hay landmarks y encabezados: `banner`, `main`, `complementary`, `navigation "Proyecto"`, regiones con `h2` (`K3-aria-topic.yml`).

### C1 · No hay salto al compositor — S · front · NUEVO
- **Qué:** desde el principio de la página de un tema hay 18 paradas de Tab por el rail antes de llegar al hilo y al compositor (`K1-tab-order.txt`).
- **Arreglo:** que el primer foco sea un enlace «Ir al mensaje», visualmente oculto hasta recibir el foco (como `.visually-hidden:focus`), que lleve a `textarea.acp-chat-input`. En el tablero, «Ir al tablero».

### C2 · El lector lee la inicial del avatar y los mensajes no tienen nombre — S · front · NUEVO
- **Qué:** el lector dice «article: A @arq 10:15 Faltan los estados…», con la «A» del avatar delante (`K3-aria-topic.yml`). Los `article` no tienen nombre propio.
- **Arreglo:** `aria-hidden="true"` en `.acp-avatar`. En cada `article`, `aria-labelledby` apuntando al autor y a la hora («@arq, 10:15»).

### C3 · Hay anillos de foco del navegador mezclados con los de la app — S · CSS · =#108 (H10 cubre los select)
- **Qué:** `.acp-rs-check` («✓ @arq»), `.acp-link` y `#sidebar-toggle` usan el anillo `auto` del navegador (blanco y negro, `K4-focus-rs-check.png`), no el de acento.
- **Arreglo:** agregar esos tres selectores a la regla `:focus-visible` de `base.css:89`.

### C4 · No hay atajos globales — P3 · NUEVO (propuesta)
- **Qué:** no hay forma de ir a Pendientes ni al siguiente tema sin leer usando el teclado.
- **Propuesta:** `Alt+Shift+P` para Pendientes y `Alt+↓`/`Alt+↑` para el tema siguiente o anterior con algo sin leer. Solo cuando el foco no está en la terminal, que se queda con todas las teclas. Queda para una entrega posterior.

---

## D. El teléfono como app nativa

### D1 · La base nativa — S · CSS · NUEVO (es el A2)
Son los arreglos de la skill mobile-native que hoy faltan, con valores exactos:
- `html { -webkit-tap-highlight-color: transparent }`
- `html, body { overscroll-behavior-y: none }`. Los scrollers internos ya tienen `contain` (`acp-topic.css:167`, etc.).
- `button, [role="button"], a.rail-row, .rail-row, .session-item { touch-action: manipulation }`, para quitar el doble toque para hacer zoom en los botones.
- Los `:hover` de `.btn`, las filas de rail y sidebar y los chips van dentro de `@media (hover: hover) and (pointer: fine)`. Se puede hacer archivo por archivo, empezando por `base.css`, `rail.css`, `sidebar*.css` y `acp-*.css`.
- `:active` en `.btn` y las filas: `.btn:active { transform: scale(.97) }` con `transition: transform 120ms var(--ease-out)`, y `background: var(--c-surface-2)` en las filas. En reduced-motion, solo el fondo.
- `user-select: none` solo en controles (`.btn`, `.rail-row`, chips), nunca en `body`.
- **Aceptación** (proyecto mobile): el computed de `-webkit-tap-highlight-color` es `rgba(0,0,0,0)` y el de `overscroll-behavior-y` en body es `none`. Una fila tocada y soltada vuelve a su fondo. **La sensación hay que confirmarla en un iPhone y un Android reales.**

### D2 · El drawer no se cierra arrastrando — M · front · NUEVO (skill gestures)
- **Qué:** el drawer se cierra solo tocando el fondo. Lo natural es arrastrarlo hacia la izquierda.
- **Arreglo:**
  - Pointer events sobre `#sidebar`, con `touch-action: pan-y`. El drawer sigue al dedo 1:1 en x ≤ 0.
  - Se cierra si la velocidad supera 0,11 px/ms o si se desplazó más de un 40 % del ancho; si no, vuelve con la misma curva `--ease-drawer`.
  - Hay que poder agarrarlo a mitad de la animación.
- **No** agregar un deslizamiento desde el borde para abrir, porque choca con el gesto de atrás de iOS.

### D3 · Lo que ya funciona (por código y por medición; falta confirmarlo en un dispositivo real)
- `viewport-fit=cover` con `env(safe-area-inset-*)` en `body`, toasts y el pie del rail.
- `--app-vh` sale de `visualViewport` y hay `interactive-widget=resizes-content`.
- **Zoom por foco:** todos los inputs, textarea y select del teléfono tienen 16 px o más (cero en `zoomInputs` en todas las capturas del teléfono). El de 15 px del compositor es solo de escritorio.
- **Posición de scroll:** se conserva tema → tablero → atrás y tema → Herramientas → atrás (`M2-scroll.json`: 7.967 px en los tres momentos).
- **Atrás:** la navegación usa `pushState` y el gesto de atrás deshace la vista (lo cubre el e2e).
- **Terminal:** la key bar tiene `touch-action:none` y `user-select:none`, y el resto queda como está.

---

## E. Errores, vacíos y reconexión

- **E1 · El servidor no responde:** está en A3.
- **E2 · Estados de error distintos y texto en inglés:** está en A6.
- **E3 · Envío fallido (502):** el borrador queda, el campo se marca en rojo y aparece «No se envió a @arq.» debajo (`desktop/E4`). **Está bien.** Mejora menor: que esa línea incluya un «Reintentar» que reenvíe con el mismo `client_id`. S · LOW.
- **E4 · Socket ACP caído:** la barra «Sin conexión en vivo · reintentando…» está bien en el teléfono (`mobile/E2`), pero en escritorio aparece arriba de la columna del rail, lejos del hilo que se está leyendo (`desktop/E2`). Va arriba del contenido, junto con A3. S.
- **E5 · Socket de la terminal (1006):** el mock acepta la reconexión de inmediato, así que no pude ver el estado de fallo. **No concluyente**: lo cubren los smokes de la imagen de sesión.
- **E6 · Proyecto vacío y tablero vacío:** están bien, con texto útil y el equipo primero en el teléfono (`mobile/E7`, `E7b`). El «+» para crear la primera conversación mide 22 px; ese tamaño ya está en H5 (=#108).
- **E7 · Git cargando** (con 4 s de demora): spinner y «Leyendo el estado de git…». Está bien (`desktop/E8`).

---

## F. Estabilidad del layout

- **Qué se midió (CLS sin interacción, desde la carga):**
  - Escritorio: 0,18 al entrar a un proyecto (rail), 0,25 en el tema de 300 mensajes y 0,23 en Pendientes.
  - Teléfono: 0 en todos.
- **De dónde vienen los saltos:** `section.rail-section` y `button.rail-more`, que se desplazan cuando llegan las secciones posteriores (tareas y trabajos), y `div.acp-bubble` en el tema.
- **Ojo:** las fuentes del e2e se cargan por red y aportan unos 0,016 (`body`). **Hay que verificarlo:** confirmar en la app real con las fuentes del sistema antes de priorizarlo.
- **Arreglo si se confirma:** reservar la altura de las secciones del rail mientras cargan (`min-height` de una fila con el estado «Cargando…»). En el tema, fijar el scroll al ancla de lectura antes de pintar, no después. M · front.

---

## G. Superficies que pidió el owner, en profundidad

- **Compositor con menciones y destinatarios:** A1, A7 y C1.
  - Lo que está bien: el menú «@» se navega con flechas, Enter y Esc (`acpThread.ts:2732`); «Todo el equipo · 14» aparece primero; el borrador sobrevive a un error.
- **Estados de ejecución, cola e interrupción en el hilo:** A1. Las palabras de estado son coherentes («trabajando», «en cola — ocupado en «…»», «espera tu decisión», «interrumpida» con «Revisar interrupción»).
  - Con 14 agentes, una publicación a todo el equipo apila 14 filas de estado: unos 300 px en el teléfono. **Propuesta:** con más de 5 destinatarios, mostrar un resumen («3 trabajando · 9 respondieron · 2 en cola») que se expande. M · front · NUEVO · P3.
- **Git:** A6. El listado y el diff ya estaban bien en la revisión anterior.
- **Configuración de agentes:** H23 (=R-B #112) y H10 (=#108). No encontré nada nuevo con datos extremos: el nombre largo en el selector de Herramientas se corta con «…» de forma nativa (`mobile/X7`).

## H. Lo que aguantó los datos extremos (no tocar)

- **Tablero con 60 tareas:** títulos de 200 caracteres en clamp de 2 líneas, asignados de 32 caracteres que pasan a 2 líneas sin romper la tarjeta, columnas estables (`desktop/X6`).
- **Sidebar:** 33 sesiones, nombre de 64 caracteres y 5 proyectos, uno de 80 caracteres: todo con ellipsis, y la fila activa conserva su ⋯ (`desktop/X8`, `mobile/X1`).
- **Barra de sesión:** el nombre de 64 caracteres entra entero en escritorio (`desktop/X8`).
- **Subtítulo de proyecto de 80 caracteres** en el encabezado del tema y del tablero: entero en escritorio, con ellipsis en el teléfono.
- **Título de tema de 120 caracteres:** ellipsis con `title` (`acpConversation.ts:254`). En el teléfono no hay forma de leerlo entero; **propuesta:** clamp de 2 líneas solo a ≤480 px. S · CSS · LOW.
- **El árabe** se ve alineado y sin romper la fila.
- **Ninguna captura desborda en horizontal** (`overflowX:false` en todas).

---

## Las 8 mejoras que propongo para la primera entrega

Cada una es independiente, se puede mergear sola y se valida en Chromium con el proyecto desktop o mobile del e2e. Cuando la validación necesita un teléfono real, lo digo.

**1. Fila de estado por destinatario que no se desborda (A1).** S · CSS.
- **Aceptación:** a 360 y a 390 px, con un agente de 32 caracteres en un tema, ningún elemento de `.acp-rs` termina más allá de `innerWidth`. «Revisar interrupción» se ve entero y mide ≥44 px de alto en coarse. El nombre se corta con «…» y su `title` muestra el nombre completo.

**2. La base nativa del teléfono (A2/D1).** S · CSS.
- **Aceptación** (proyecto mobile): el computed de `-webkit-tap-highlight-color` es `rgba(0, 0, 0, 0)` y el de `overscroll-behavior-y` en body es `none`. Ninguna regla `:hover` de `base.css`, `rail.css` ni `sidebar*.css` queda fuera de `@media (hover:hover) and (pointer:fine)`. `.btn:active` tiene `transform: scale(0.97)`.
- La sensación hay que confirmarla en un iPhone y un Android reales: no se valida con emulación.

**3. Barra «Sin conexión con el servidor» (A3, más E4 en escritorio).** M · front.
- **Aceptación:** con todo `/api/` en 502, a los 3 sondeos aparece la barra arriba del contenido, en escritorio y en el teléfono, en el tema, el tablero y la terminal. Desaparece en el primer sondeo bueno. Con el socket ACP caído, la misma barra aparece arriba del hilo en escritorio, no en el rail. Si las dos fallas coinciden, la barra es una sola.

**4. Un solo estado de error, sin inglés (A6).** S · front.
- **Aceptación:** con `/git/status` y `/fs/list` en 502, Git y Files muestran título, una frase en español y «Reintentar» (`.btn`), con el mismo estilo que el tablero (`E5`). El panel de diff queda vacío. El texto «Request failed» no aparece en el DOM visible.

**5. Nombres largos en el compositor (A7).** S · CSS.
- **Aceptación:** con agentes de 32 caracteres:
  - en el menú «@» todos los avatares miden 22×22 (no se aplastan);
  - en el menú «+» todas las filas miden lo mismo, con el estado en una línea y «…»;
  - el chip «Para» mide ≤14ch más el avatar, tiene `title` y, con desborde, se ve el degradé del borde.

**6. Pendientes que escala (A5, más la pestaña del adelanto 3).** M · front · seguimiento de R-A.
- **Aceptación:** con 120 preguntas y 80 interrupciones:
  - en el teléfono cada pregunta mide ≤96 px de alto;
  - se ven 20 por tema y después «Ver N más»;
  - el DOM inicial tiene menos de 1.500 nodos;
  - el número de las dos pestañas se ve entero a 360 px.

**7. Diálogos, menús y hojas con entrada y salida, y drawer con mejor curva (B1 + B2).** M · CSS. Se complementa con H4 (menús anclados).
- **Aceptación:**
  - `tokens.css` define `--ease-out: cubic-bezier(0.23,1,0.32,1)`, `--ease-drawer: cubic-bezier(0.32,0.72,0,1)`, `--dur-fast: 150ms` y `--dur-modal: 200ms`.
  - El diálogo entra en 200 ms con opacidad y escala .97→1, y sale en 150 ms.
  - El menú anclado entra en 150 ms desde la esquina del disparador.
  - El drawer abre en 280 ms con `--ease-drawer` y su fondo se funde en 200 ms.
  - Con `prefers-reduced-motion: reduce`, solo opacidad en ≤100 ms y el drawer sin transformación animada.
  - El cambio de vista Terminal, Files y Git sigue sin animación y sin `resize` (pasa el spec del invariante).

**8. Accesibilidad del tema (C1 + C2 + C3).** S · front.
- **Aceptación:**
  - Desde la carga, Tab una vez lleva a «Ir al mensaje» y Enter pone el foco en el compositor.
  - En el árbol de accesibilidad, cada `article` del hilo se llama «@autor, hh:mm» y no contiene la inicial del avatar.
  - `.acp-rs-check`, `.acp-link` y `#sidebar-toggle` muestran el anillo de 2 px `--c-accent` con `:focus-visible`.

**Siguen después:** A4 (tope de temas en el rail), porque depende de cómo R-B defina «Ordenar conversaciones»; F (layout shift), que hay que confirmar con fuentes reales; D2 (arrastrar el drawer); B3 y B4; C4 (atajos); y el resumen de estados con más de 5 destinatarios.
