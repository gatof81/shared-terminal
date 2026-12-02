# Revisión integral de UX — escritorio y móvil (tarea #106)

**Cómo se hizo.** Usé Chromium headless con Playwright 1.52 sobre el mock del e2e (`e2e/mockBackend.ts`) y Vite en el trabajo `ux-review` (base `5eb8eb1`). Recorrí los dos proyectos de Playwright: `desktop` (1280×800) y `mobile` (390×844, táctil). Agregué 1600×900 y 360×640. Son 77 capturas, cada una con un censo de estilos computados de lo visible: áreas táctiles, tamaños de letra, radios, alturas de botón y desborde horizontal.

**Límites:**
- No probé Safari ni un teléfono real.
- El «teclado abierto» es una simulación: achiqué el viewport a 390×470. No es el `visualViewport` de iOS.
- Las fuentes son las Liberation del e2e. Por eso los glifos vacíos (□ junto al título y en los íconos de la tira de la terminal) vienen del entorno y no son errores del producto.
- El aviso de GPU aparece porque el entorno no tiene WebGL. Igual lo incluyo en H17, porque se ve así en un teléfono que tampoco lo tenga.
- El «chat individual» ya no existe desde 3B F5. Capturé el que quedó en el Archivo, de solo lectura (`20-archive-thread`), y la sesión del agente.

**Capturas:** `assets/ux-review/{desktop,mobile}/NN-*.png` en la rama `work/ux-review`. El script para reproducirlas está en `assets/ux-review/capture.spec.ts`.

**Lo que está bien y no hay que tocar:**
- Ninguna de las 77 capturas desborda en horizontal.
- La línea de tiempo del tema y los estados por destinatario se leen bien en las dos variantes.
- Con el teclado abierto (simulado), el composer deja visibles unos dos mensajes y el envío queda a mano.
- El tablero en lista agrupada funciona bien en el teléfono, y el detalle de la tarea se lee bien.
- La tira «dónde» de Herramientas es clara.
- Todas las vistas de la sesión mantienen el alto de 44 px de las pestañas en el teléfono.

---

## P1 — fricción diaria o información que confunde

### H1 · «Ajustes» del rail abre la cuenta — S · frontend · **pulido**
- **Qué:** el pie del rail dice «Ajustes», pero abre el menú «Cuenta» (Plantillas, Salir). R-B va a sumar los «Ajustes del proyecto», y con este nombre el choque es directo.
- **Dónde:** `projectRail.ts:251`. Capturas: `desktop/21-rail-ajustes`, `mobile/04-project-rail`.
- **Arreglo:** que el pie diga «Cuenta», con el mismo punto de conexión que el botón «Cuenta» de la portada del teléfono. Así «Ajustes» queda libre para R-B.

### H2 · Texto viejo en la sesión detenida — S · frontend · **pulido**
- **Qué:** dice «Files y el historial del **Chat** siguen disponibles», pero una sesión ya no tiene Chat.
- **Dónde:** `sessionActions.ts:219` y su test. Captura: `desktop/13-terminal-stopped`.
- **Arreglo:** «Files sigue disponible. Ponela en marcha para usar la terminal y Git.»

### H3 · Tres nombres para el workspace principal — S · frontend · **pulido**
- **Qué:** el mismo workspace aparece con tres nombres:
  - «Sesión completa» en el selector Workspace de Herramientas y en la nota de la terminal en el teléfono.
  - «Files · principal» y «Git · principal» en el ⋯ del agente en el rail.
  - «Ver workspace principal» en el estado de trabajo inexistente.
- **Dónde:** `toolsView.ts:126,184,361,378`. Capturas: `desktop/11-tools-terminal`, `desktop/22-agent-menu`.
- **Arreglo:** usar una sola palabra, «principal»: la opción del selector se llama «principal» y la nota de la terminal dice «se abre en ~/workspace». «Sesión completa» describe la terminal, no el workspace, y por eso confunde.

### H4 · El mismo ⋯ abre dos formas de menú en escritorio — S–M · frontend (uso de un componente compartido: coordinar) · **pulido 2 o R-B**
- **Qué:**
  - El ⋯ de un agente en el rail y el de una tarjeta del tablero abren un desplegable anclado (`22-agent-menu`, `10b-board-menu`).
  - El ⋯ de la barra de sesión, el de las filas y secciones de la sidebar y el avatar abren un modal centrado de tarjetas grandes, lejos del puntero (`14-session-menu`, `17-user-menu`). Para dos ítems («Plantillas», «Salir») ocupa media pantalla.
- **Arreglo:** `actionMenu` ya tiene `anchor`. En ≥769 px, pasarlo en todos los ⋯ y en el avatar. El teléfono conserva la hoja.
- **Nota:** en iter3 esto había quedado afuera («desktop popover menus»). Hoy el componente ya lo resuelve.

### H5 · Áreas táctiles menores a 44 px en el teléfono — S · CSS · **pulido**
- **Qué (medido en el censo):**
  - Tira de la terminal: × de pestaña 20×22, buscar 28×20, «Aa 14» 52×20, «+» de acciones 34×28 y «+» de pestaña nueva 28×33 (`mobile/03-terminal`).
  - × de los diálogos 26×22: aparece en todos (`16-new-session`, `15-agent-settings`, `18-admin`).
  - Files: «Vista previa», «Fuente», «Copiar» y «Descargar» miden 27–29 de alto (`12b-files-preview`).
  - Inputs de Sesión nueva: 34 de alto.
  - Enlaces de una línea: «Ir a la respuesta» mide 15 de alto y los títulos `tb-open` del tablero 16.
- **Arreglo:** en `mobile.css`, `@media (pointer: coarse)`: `min-height: 44px` en botones y `min-width: 40px` como mínimo, que es la regla de #515: nunca menos de 40. Los inputs, a 44.

### H6 · Pendientes en el teléfono no ocupa toda la pantalla — S · CSS · **dentro de R-A** · *necesita verificación*
- **Qué:** la hoja mide 381 de 390 px. A la derecha se ve el tema de abajo, y hay un borde suelto a 707 px (`mobile/08-inbox`). El comentario de `acp-topic.css:530` dice «the whole screen (phone)».
- **Arreglo:** que en el teléfono `.acp-inbox-card` ocupe todo con `inset: 0`. Como R-A rehace Pendientes, conviene resolverlo ahí.

---

## P2 — consistencia visual (lo que hace que la app «no parezca una»)

### H7 · No hay escala tipográfica — L en total, S por archivo · CSS · **tokens en pulido; migración por pantalla en R-B/R-C/R-D**
- **Qué:**
  - El CSS declara 40 `font-size` distintos, y en pantalla se ven 34 tamaños computados.
  - Entre 0.7 y 0.9 rem hay 13 escalones: .70 .72 .74 .75 .76 .78 .80 .82 .84 .85 .86 .88 .90. Además hay valores en px: 10, 10.5, 11, 11.5, 12, 12.5, 13, 15 y 18.
  - El ojo no distingue esos escalones: se lee como «chiquito y apenas más chiquito» sin jerarquía.
- **Arreglo:** seis tokens en `tokens.css`: `--fs-xs .72`, `--fs-s .8`, `--fs-m .9`, `--fs-base 1`, `--fs-l 1.15`, `--fs-title 1.3`. Cada pantalla los adopta cuando su PR la toque. No hace falta un PR grande.

### H8 · Los tokens de radio existen pero casi no se usan — S · CSS · **pulido**
- **Qué:**
  - `--radius-s/m/l` existen, pero el CSS escribe a mano 6px (48 veces), 4px (22), 8px (14), 10px, 3px, 9px, 12px, 15px y 22px.
  - En pantalla, los botones salen con radios de 6, 4, 8, 10, 3, 15 o 999 px.
- **Arreglo:** 3–4 px → `--radius-xs` (nuevo, 4 px), 6 → `-s`, 8–10 → `-m`. Las píldoras quedan en 999px.

### H9 · La fuente mono está declarada de siete maneras — S · CSS · **pulido**
- **Qué:** `--font-mono` existe, pero `files`, `git`, `dialog`, `modal`, `keybar`, `admin`, `session-form` y `sidebar-sessions` tienen su propia lista de fuentes, con fallbacks distintos. En macOS eso da SF Mono en un lugar y Monaco o Cascadia en otro.
- **Arreglo:** usar `var(--font-mono)` en todos lados.

### H10 · `<select>` nativos sin estilo propio y con anillo de foco del navegador — S · CSS · **pulido**
- **Dónde:**
  - La barra de Herramientas: Agente y Workspace.
  - Ajustes del agente: Modelo, Esfuerzo, Mensajes, En paralelo y Proyecto.
- **Qué:**
  - El foco cae en el anillo por defecto: naranja en el teléfono (`mobile/15-agent-settings`) y blanco en escritorio. En el resto de la app es azul de 2 px.
  - Las alturas tampoco coinciden con las de los inputs.
- **Arreglo:** una regla base para `select` en `base.css`, con la misma altura, borde y radio que `input` y `:focus-visible` con `--c-accent`. Conviene antes de R-B, que va a sumar formularios de ajustes.

### H11 · 18 clases de botón y alturas de 18 a 42 px — M · CSS + clases · **parte en pulido (peligro), el resto por pantalla**
- **Qué:**
  - Hay 18 clases: `.btn`, `.files-btn`, `.pv-btn`, `.tab-chip-btn`, `.terminal-state-btn`, `.session-action-btn`, `.invite-action-btn`, `.acp-cbtn`, `.tb-legend-btn`, `.rail-foot-btn`, etc.
  - Para la misma función secundaria, «Revisar interrupción» (tema), «Ampliar» (tablero), «Cómo se lee» y las acciones de Pendientes tienen otro peso, relleno o alto.
  - En Admin, «Terminar» y «Eliminar definitivamente» tienen el mismo estilo que «Abrir» (`18-admin`), mientras que el ⋯ de la sesión los pinta en rojo (`14-session-menu`).
- **Arreglo:** dos tamaños (`.btn`, `.btn.sm`) por tres variantes (normal, `primary`, `danger`). Las clases propias quedan solo para el layout. Si es posible, poner `danger` a los dos de Admin en el pulido.

### H12 · Cuatro estilos de enlace para «ir a otro lado» — S · CSS · **pulido**
- **Qué:**
  - Subrayado en negrita: «Ver en el tema» y «Herramientas» en «Ahora».
  - Subrayado de color: «Responder» en amarillo y «Revisar» en rojo, en las tarjetas.
  - Acento sin subrayado: «Reasignar», «Ampliar», «Ir a la respuesta», «ver».
  - Con chevrón: «Abrir ›» y «Herramientas ›».
  - En el detalle de la tarea, «Herramientas» aparece dos veces con dos estilos distintos (`10c-task-detail`).
- **Arreglo:** dentro del texto, acento sin subrayado (subrayado al pasar el mouse). Para navegar dentro de un panel, chevrón. El color semántico va solo en el punto, no en el enlace.

### H13 · Tres formas de mostrar el estado de un agente — S–M · frontend · **dentro de R-A (es el mismo lenguaje de señales)**
- **Qué:**
  - En la sidebar, texto verde en línea: «@solo ● disponible» (`02-home`).
  - En el rail, una segunda línea gris y un punto sobre el avatar (`04-project-rail`).
  - En la barra de sesión, una píldora con punto: «● disponible» (`14-session-menu`).
  - Las sesiones lo hacen de otra manera: punto más «Detenida» en gris chico.
- **Arreglo:** usar el modelo del rail (avatar con punto y estado como segunda línea o en gris) en la sidebar. La píldora queda solo en la barra. Va junto con la regla de R-A: «número = te espera, negrita = novedades, punto = trabajando».

### H14 · Mayúsculas y orden de palabras — S · copy · **pulido**
- **Qué:**
  - «Detenida» en la sidebar y «detenida» en la píldora de la barra.
  - «Sesión nueva» y «+ Proyecto nuevo…», pero «Nueva conversación».
- **Arreglo:** estados siempre en minúscula. Acciones de creación como sustantivo + «nuevo/a», en las tres.

### H15 · El encabezado de sección cambia de forma en la misma columna — S · CSS · P3
- **Qué:** la sidebar usa «Proyectos 1 +» en negrita, con mayúscula inicial y chevrón. Al entrar a un proyecto, la misma columna pasa a «CONVERSACIONES +» en mayúsculas espaciadas. Además, cada sección de la sidebar trae algo distinto: «+», nada o «⋯».
- **Arreglo:** el mismo tamaño, peso y caja para los dos; el chevrón solo donde la sección se pliega.

### H16 · La barra de sesión en el teléfono trunca el nombre del agente — S · CSS · **pulido**
- **Qué:** se ve «@s… · Educac» (`mobile/15-agent-settings`) porque el enlace al proyecto compite con el nombre.
- **Arreglo:** en ≤768 px, ocultar el enlace al proyecto, que ya está en el ⋯ y en Ajustes del agente. Si no, truncar solo el proyecto.

### H17 · Los avisos (toasts) tapan la barra en el teléfono — S · CSS + copy · **pulido**
- **Qué:** el aviso de GPU aparece arriba y tapa la tira de pestañas y la barra (`mobile/11z-toast-gpu`). Además expone jerga: «(addon init failed)».
- **Arreglo:** en el teléfono, ubicar los avisos abajo, sobre la key bar. Texto: «La terminal usa el modo compatible (sin GPU). Recargá para reintentar.»

---

## P3 — menor o de baja frecuencia

### H18 · El punto verde del encabezado — S
- **Qué:** el punto de conexión está siempre visible, sin texto (escritorio, junto a Pendientes). Solo informa algo cuando se vuelve ámbar.
- **Arreglo:** ocultarlo mientras la conexión está bien, y mostrar el punto ámbar con «Sin conexión» cuando falle (`main.ts:344`).

### H19 · Admin — M · frontend
- **Qué:**
  - Los contadores van primero y la lista accionable queda debajo del pliegue en el teléfono (`mobile/18-admin`).
  - Todos los valores están en azul acento, como si fueran enlaces.
  - La fila «Sesiones6 (con estadísticas: 6/6)» está mal alineada.
- **Arreglo:** la lista primero; los contadores dentro de un `<details>` «Contadores del proceso»; los valores en `--c-text`; `danger` en las acciones destructivas (H11).

### H20 · Dos «+» juntos en la tira de la terminal — S
- **Qué:** el «+» punteado es «pestaña nueva» y el «+» con borde es «acciones». No se distinguen (`03-terminal`, `11-tools-terminal`).
- **Arreglo:** que el de acciones sea «⋯» o un ícono propio.

### H21 · «+ Sesión nueva» cambia de lugar — M · navegación → coordinar con @architect
- **Qué:** en la portada del teléfono está abajo a la izquierda (`mobile/02-home`); en el drawer y en la sidebar de escritorio, arriba (`03b-drawer`, `desktop/02-home`). Además, la única acción primaria verde es «Sesión nueva», aunque el producto prioriza proyectos, y un proyecto se crea desde un «+» de 22 px.
- **Arreglo:** abajo en los dos casos (zona del pulgar). Qué acción es la primaria lo decide @architect.

### H22 · Jerga y nombres retirados — decisión del owner
- **Qué:**
  - «Agente ACP (opcional)» y «Un proyecto agrupa agentes ACP».
  - «Runtime» y la pestaña «Env».
  - «Project Chat y chats individuales» como nombre del Archivo (`projectRail.ts:745`, `acpArchive.ts:57`).
- **Arreglo:** por la regla de iter3, no traduzco nada. Propongo solo sacar los nombres de lo que ya no existe: que «Project Chat y chats individuales» pase a ser «Mensajes anteriores».

### H23 · Ajustes del agente — M · **R-B**
- **Qué:**
  - «Mensajes: 1 a la vez» y «En paralelo: No» parecen el mismo ajuste, y solo el segundo tiene explicación.
  - El guardado es inmediato, pero el «Aplicado.» aparece solo junto a Esfuerzo (`15-agent-settings`).
- **Arreglo:** agruparlos como «Trabajo simultáneo», con una explicación para cada uno, y dar estado por campo. Entra en el diseño de R-B, que define las páginas de ajustes.

### H24 · (Preferencia, no error) Mensajes de la persona en mono
- **Qué:** los mensajes de la persona van en mono («tal como se tipeó», `acp-chat.css:241`). En el teléfono se ven más pesados y cortan más líneas que las respuestas (`mobile/05-topic`).
- **Propuesta:** dejarlos en sans y usar mono solo para bloques de código. Lo dejo para que lo decida el owner.

---

## Qué va en el PR de pulido (justo después de R-A)

Son cambios de bajo riesgo, casi todo CSS y textos, sin tocar la navegación:

- H1: «Ajustes» del rail pasa a «Cuenta».
- H2: el texto de la sesión detenida.
- H3: una sola palabra para el workspace principal.
- H5: áreas táctiles en el teléfono.
- H8: radios a tokens.
- H9: la fuente mono unificada.
- H10: estilo base para `select`.
- H11: solo `danger` en Admin.
- H12: estilos de enlace.
- H14: mayúsculas y orden de palabras.
- H16: la barra de sesión en el teléfono.
- H17: avisos abajo en el teléfono y su texto.
- H7: solo agregar los tokens de tipografía, sin migrar.

Si conviene repartir: **pulido 1** con todo lo de CSS y texto, y **pulido 2** con H4 (menús anclados), que toca el uso de un componente compartido y tiene que pasar por @architect.

**Dentro de R-A:** H6 (hoja de Pendientes en el teléfono) y H13 (el estado de los agentes en la sidebar con el mismo lenguaje de señales).
**Dentro de R-B:** H23 (Ajustes del agente). Además, las pantallas nuevas tienen que salir ya con los tokens tipográficos de H7, los botones de H11 y el `select` de H10.
**Dentro de R-C y R-D:** migrar a H7 y H11 las pantallas que toquen (Files en R-D).
**Fuera de los cuatro:** H19 (Admin), H20, H21 (requiere decisión de navegación), H22 (decisión del owner sobre el idioma) y H24.

## Efecto sobre el backlog de #896 (una línea por ítem)

- **R-A:** se mantiene primero. Suma H6 y H13, y no cambia de tamaño en forma significativa.
- **Pulido 1 (nuevo):** propongo que vaya **antes de R-B** y no al final. R-B agrega formularios de ajustes, y conviene que nazcan con el `select`, los botones y los tokens corregidos, para no hacerlos dos veces.
- **R-B:** se mantiene. Antes hay que liberar la palabra «Ajustes» (H1) y suma H23.
- **R-C y R-D:** sin cambio de prioridad. Adoptan los tokens en lo que toquen.
