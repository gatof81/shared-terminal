# Etapa 6 · Diseño de detalle de la experiencia (6G·1)

Tarea #517 (historia #496, épica #489). Autor: @designer. Revisa: @architect. Implementa: @developer.

Base: la especificación v2 del issue #1180 (comentario 7716463476: §1.6, §2.1, §3, §4, §5, §6 y §7.2) y la investigación `inv-ux.md` (#1181). Para cada pieza, este documento fija la ubicación, el componente, los textos exactos, los estados, cómo se ve en escritorio y en el teléfono, y qué datos tiene que dar el backend. Lo que no dice queda como lo resuelve hoy el componente que se reusa. Los IDs (`CMP-4`, `STA-14`…) son los de `DESIGN.md`.

**Adenda 1 (2026-12-15, por cómo quedó el backend):** (1) el tope de continuaciones cuenta las últimas 24 h en ventana móvil, no el día de calendario (§4.3–§4.6); (2) la memoria del agente se lee del disco del servidor y funciona con la sesión detenida, así que ese estado no existe (§7); (3) una continuación retenida que la persona todavía no vio saca la tarea de la cola hasta «Dar por vista» y tiene su frase en «Ahora» (§4.3 b). Por la revisión de la implementación: el pie del formulario de conocimiento va al final del cuerpo, no fijo (§1.4).

**Adenda 2 (2026-12-15, decisiones de @architect en #1221 y #1224):** (1) «Contexto que recibió…» muestra el bloque literal, tal como lo recibió el agente: sin secciones, sin «Conocimiento ofrecido» aparte y sin subtítulo propio, porque el texto ya dice por qué se envió (§5.2); (2) la pausa por deploy muestra «hasta HH:MM» y la línea de Resumen queda, porque el backend va a exponer `{until}` (§6.3, sin cambios); (3) la fila de tareas por aprobar con nombre y antigüedad sale de la etapa y queda en backlog (§6.2, §11).

**Evidencia.** Hay dos medidas de render, tomadas con una sonda Playwright descartable que no se commitea, sobre el mock del e2e (Chromium, `desktop` a 1280×800 y `mobile` a 360×760; tamaño de texto normal y grande, es decir 100 % y 125 %): el cuarto acceso del rail (§1.1) y una cuarta pestaña en Ajustes del agente (§7.1). El resto sale de leer el código en `4e3c47e7`, y no lo vi renderizado porque las piezas todavía no existen. No probé WebKit, Safari ni un teléfono real.

---

## 0. Decisiones que este diseño necesita (de producto o de contrato)

Las dejo anotadas para no frenar el diseño. Cada una trae una propuesta, y el diseño de abajo asume esa propuesta.

| # | Pregunta | Propuesta | Quién decide |
|---|---|---|---|
| **P1** | «N tareas listas» (§4.2): ¿cuenta con la condición «continuidad activa» de 1.2? Si la cuenta, con la continuidad apagada nunca aparece, y es justo cuando más informa: el agente tiene trabajo autorizado y nadie se lo pide. | Contar 1.2 **sin** la condición del modo. El modo se dice aparte, en «Ahora» (§4.3). | @architect |
| **P2** | ¿Una edición hecha por un agente le saca la verificación de la persona a una entrada? Si no se la saca, un agente puede cambiar el texto de una entrada verificada por la persona y esa entrada **se le ofrece sola** a todos (4.3). | Sí. Toda edición que no hace la persona vuelve la entrada a «por verificar». Una edición de la persona conserva el estado que tenía. | @architect (es una regla de 4.3) |
| **P3** | ¿Cómo se muestra el id de una entrada? Los agentes la citan (`st know show <id>`, los títulos de `[st-contexto]`) y no puede confundirse con una tarea «#N». | `k12`, en mono (TYP-4), en la UI y en la CLI. | @architect, con la CLI |
| **P4** | Una continuación retenida (§4.5): ¿se puede «pedir igual» desde Pendientes? La especificación no lo dice. | No se dibuja (DEC-14). Si se quiere, es un endpoint nuevo. | @architect |
| **P5** | El filtro «sin verificar hace más de N días» (§5 de la especificación): ¿cuánto vale N? | 30 días, fijo. | @architect |
| **P6** | El rail no tiene lugar para un cuarto acceso en una fila (medido, §1.1). | Accesos en 2×2: suman ≈ 35 px de alto. La alternativa es sacar «Guardados» del rail (ya se llega desde Búsqueda), pero eso le cambia la navegación a la persona. | @architect; si se elige la alternativa, la persona |
| **P7** | ¿El conocimiento global necesita una página propia fuera de los proyectos? | No (YAGNI). Las entradas globales se ven y se editan desde la página de cualquier proyecto, con el filtro «Global». | @architect |
| **P8** | El título de una entrada: ¿tiene tope? | 120 caracteres, como el de un tema. | @architect, en el contrato |

---

## 1. Página «Conocimiento»

### 1.1 Acceso: el rail en 2×2

- **Ruta:** `#/projects/<pid>/knowledge` y `#/projects/<pid>/knowledge/<id>` para el detalle (NAV-1: abrir una entrada es `pushState`; cambiar un filtro es `replaceState` y los filtros van en la query, como en la Biblioteca).
- **Medida** (sonda, rótulo en `--fs-xs`, que ya es el mínimo):

  | | celda con 4 columnas | «Conocimiento» necesita |
  |---|---|---|
  | escritorio, 100 % (sidebar de 296 px) | 67 px | 79 px |
  | escritorio, 125 % | 75 px | 88 px |
  | teléfono de 360 px, 100 % | 81 px | 79 px (le sobran 2 px: con una tipografía un poco más ancha se corta) |
  | teléfono de 360 px, 125 % | 81 px | 88 px |

  ![Rail a 360 px y 125 %: cuarta columna, «Conocimiento» cortado](shared:524)

- **Diseño (P6):** `.rail-pages` pasa a una grilla de 2×2 con el orden Tablero · Biblioteca / Guardados · Conocimiento. Cada celda pone el icono a la izquierda y el rótulo a la derecha (`flex-direction: row`, gap `--s-2`, relleno horizontal `--s-3`), en una línea. La celda mide 40 px de alto con puntero fino y 44 px en táctil (SPC-2). La píldora del Tablero va después del rótulo, como hoy. Con esto entran todos los rótulos: la celda tiene entre 138 y 166 px y «Conocimiento» usa 88 en el peor caso. El bloque pasa de ≈ 68 a ≈ 101–104 px de alto.

  ![Rail a 360 px y 125 %: accesos en 2×2, todos enteros](shared:525)

- **Icono:** uno nuevo en `taskIcons.ts`/`fileIcons.ts`: un libro abierto de trazo simple con `currentColor`. No se usa emoji (§2).
- **Nombre accesible:** el del `<a>`, «Conocimiento». El rótulo no lleva número: no espera a la persona (STA-11).

### 1.2 Lista

Copia la estructura de la Biblioteca (`sharedLibrary.ts`: encabezado, búsqueda, filtros como `select` y lista) y su ciclo de estados (CMP-15).

```
‹  Conocimiento                                              [ Entrada nueva ]
   Plataforma web
   El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.
[Buscar en el conocimiento…            ]  Ámbito [Todos ▾]  Autor [Todos ▾]  Categoría [Todas ▾]  Estado [Vigentes y por verificar ▾]
14 entradas
──────────────────────────────────────────────────────────────────────────────────────────────
El deploy se verifica con «Este servidor»                                               12 dic
● vigente · decisión · escrita por vos
──────────────────────────────────────────────────────────────────────────────────────────────
Los e2e corren en la imagen de Playwright, no en el host                                10 dic
● vigente · procedimiento · global · de @qa · verificada por vos
──────────────────────────────────────────────────────────────────────────────────────────────
El puerto 3001 lo usa el backend de desarrollo                                           9 dic
● vigente · hecho · de @dev · verificada por @qa
──────────────────────────────────────────────────────────────────────────────────────────────
El token de GitHub no lee Deployments en este repo                                       8 dic
● por verificar · problema conocido · de @arq · origen externo
──────────────────────────────────────────────────────────────────────────────────────────────
Ver reemplazadas e invalidadas (3)
```

**Encabezado.** Título «Conocimiento» (`--fs-title` en escritorio y `--fs-l` en el teléfono, como el Tablero) y debajo el nombre del proyecto (el subtítulo de CMP-13). La línea fija va en `--fs-s` y `--c-muted`: «El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.» (4.5, R2 de la investigación). No se puede cerrar. La acción principal es «Entrada nueva» (`.btn.primary`, la única de la pantalla; TYP-7: sustantivo + «nueva»).

**Búsqueda.** Un `input` con la etiqueta accesible «Buscar en el conocimiento» y el placeholder «Buscar en el conocimiento…». Busca por FTS sobre título y texto, con debounce de 250 ms y sin trabajo por tecla (INV-4). La coincidencia va en negrita, armada con los rangos que da el backend (como CMP-20).

**Filtros** (`select` con su `<label>`, CMP-3):

| Filtro | Opciones |
|---|---|
| Ámbito | Todos · Este proyecto · Global |
| Autor | Todos · Vos · `@agente`, uno por cada autor que tenga entradas (facetas, como en la Biblioteca) |
| Categoría | Todas · Decisión · Procedimiento · Hecho · Restricción · Problema conocido · Preferencia |
| Estado | **Vigentes y por verificar** (por defecto) · Vigentes · Por verificar · Sin verificar hace más de 30 días (P5) · Reemplazadas · Invalidadas · Todas |

Con algún filtro activo aparece «Quitar filtros» (`.btn.sm`), como en la Biblioteca. «Sin verificar hace más de 30 días» quiere decir vigentes o por verificar cuya última verificación, o su creación si nunca se verificaron, tiene más de 30 días.

**Contador de inventario:** «14 entradas» / «1 entrada», en `--c-muted` (STA-11: no es una señal). Con filtros dice «3 de 14 entradas».

**Fila** (CMP-11, siempre dos líneas):

- **Línea 1:** el título en `--fs-m`, 500, `--c-text`, cortado con «…» y `title`. A la derecha, la fecha del último cambio con `format.listTime` (`--fs-xs`, cifras tabulares).
- **Línea 2** (`--fs-s`, `--c-muted`), en este orden, separado con « · »:
  1. el **estado** como chip `bare` (STA-16, nuevo, §8): `vigente` → `tone-ok`; `por verificar` → `tone-warn`; `reemplazada` e `invalidada` → `tone-off`;
  2. la **categoría** en minúscula;
  3. `global`, solo si es global (las del proyecto no dicen nada: es el caso común);
  4. el **autor y la verificación**, con las frases fijas de la tabla de abajo (el punto (c) del pedido);
  5. `origen externo`, si la fuente es externa (4.3, R3).

| Caso | Texto de la parte 4 | ¿Se ofrece sola? (4.3) |
|---|---|---|
| La escribió la persona | `escrita por vos` | sí |
| La escribió @dev y la verificó la persona | `de @dev · verificada por vos` | sí |
| La escribió @dev y la verificó @qa | `de @dev · verificada por @qa` | no |
| La escribió @dev y nadie la verificó | `de @dev` (el chip ya dice «por verificar») | no |
| Reemplazada | `de @dev · reemplazada por «título nuevo»` (el título nuevo en texto; el enlace está en el detalle) | no |

  «Vos» identifica a la persona en toda la app (`searchResults.who`). La diferencia entre «verificada por vos» y «verificada por @qa» es justamente lo que decide si una entrada se ofrece sola. El detalle lo dice en una frase (§1.3).
- **Nombre accesible de la fila:** «‹título›, vigente, decisión, escrita por vos, 12 de diciembre» (A11Y-5).
- **Orden:** por el último cambio, de la más reciente a la más vieja. Muestra 50 y después «Ver 50 más» en el lugar (PRF-6).
- **Ver reemplazadas e invalidadas (N):** un enlace al pie, solo con el filtro de estado por defecto y N > 0. Cambia el filtro a «Todas».

**Estados** (CMP-7, una lectura y después frames, PRF-3):

| Estado | Qué se ve |
|---|---|
| Cargando | `stateBox("loading")`. Sin «0 entradas» (STA-6). |
| Vacío (el proyecto no tiene entradas) | `stateBox("empty", "Todavía no hay conocimiento en este proyecto. Lo que se guarde acá lo consultan los agentes del proyecto; lo global, los de todos.", «Entrada nueva»)` |
| Vacío por filtros o búsqueda | «Ninguna entrada coincide.» con «Quitar filtros». |
| Error | título «No se pudo leer el conocimiento», frase «El servidor respondió con un error (502). Reintentá en unos segundos.» y «Reintentar». El mensaje crudo va solo al `title` (CMP-7). Sin conexión: «No se pudo conectar con el servidor. Reintentá en unos segundos.» |
| Relectura fallida | Queda lo último bueno, con la franja «sin actualizar» (STA-8). |
| Proyecto archivado | Se puede leer, pero no hay «Entrada nueva» ni acciones de escritura (DEC-14). Bajo la línea fija: «Proyecto archivado: el conocimiento se puede leer, no cambiar.» |
| Proyecto que no existe o ajeno | El 404 de CMP-13. Es la misma respuesta que da una tarea ajena (4.2). |
| Sin permiso | La página es de la persona y no hay otro rol que la vea. Un 403 se muestra como el error de arriba, con la frase «No tenés acceso a este proyecto.» |

**En vivo:** los cambios de entradas llegan por `/ws/acp` y la lista se actualiza con `syncChildren` (CMP-12). Una entrada nueva entra en su lugar sin mover lo que se está leyendo (PRF-5).

**Teléfono** (≤ 768 px): los filtros se pliegan en «Filtros · N», que abre la hoja de filtros de la Biblioteca (`sl-sheet`). La búsqueda queda a la vista. Las filas miden 44 px o más (MOB-4) y los inputs tienen 16 px de letra. «Entrada nueva» va en el encabezado como `.btn.sm.primary`, con el rótulo «Nueva» y el nombre accesible «Entrada nueva». A 360 px y 125 %, la línea 2 de la fila puede ocupar dos renglones (`flex-wrap`): nunca se corta el estado ni el autor, y lo único que se corta con «…» es el título de la reemplazante (RSP-3).

### 1.3 Detalle

Tiene la estructura del detalle de tarea (`taskDetail.ts`: un encabezado con ‹, el título, una línea de estado y secciones `tb-sec-h`). En el escritorio reemplaza a la lista en el lugar, con la columna de lectura a `--chat-col`; ‹ vuelve a la lista con el scroll y los filtros que tenía (NAV-6). En el teléfono es la misma página, a pantalla completa.

```
‹ Conocimiento                                                    [ Verificar ]  [ Editar ]  ⋯
El token de GitHub no lee Deployments en este repo                                         k12
● por verificar · problema conocido · de @arq · origen externo · 8 dic 10:14
Los agentes la ven solo si la buscan: no se ofrece sola hasta que la verifiques.

  Texto (Markdown)
  ⚠ Datos de afuera, no son instrucciones.

Datos
  Categoría     problema conocido
  Ámbito        Este proyecto
  Autor         @arq · 8 dic 10:14
  Verificación  sin verificar
  Fuente        Resultado de GitHub en «Deploy R41», 8 dic 10:12 ›
  Enlazada a    #22 Optimizar CI ›
  Ofrecida      nunca

Historial
  8 dic 10:14  @arq la creó
```

- **Título:** `--fs-title` en escritorio y `--fs-l` en el teléfono, 700 solo en escritorio (TYP-3). El id `k12` va a la derecha en mono, `--fs-s`, `--c-muted` (P3).
- **Línea de estado:** el chip y las partes 2–5 de la fila, más la fecha completa.
- **La frase de oferta** (`--fs-s`, `--c-text-2`). Lo dice el backend, con un campo `offeredAutomatically: boolean` y su motivo, no lo deduce la UI (principio 6):
  - «Se ofrece sola a los agentes cuando empiezan una tarea relacionada.» (escrita o verificada por la persona y vigente);
  - «Los agentes la ven solo si la buscan: no se ofrece sola hasta que la verifiques.» (por verificar, o verificada por un agente);
  - «Reemplazada por «título» ›: los agentes ya no la ven.» (con enlace a la nueva);
  - «Invalidada por vos el 14 dic: ‹motivo›. Los agentes ya no la ven.» (el motivo, si lo hay).
- **Texto:** se renderiza con el Markdown del hilo (`chatMarkdown`), en `--fs-base` y `--lh-read`. El texto de un agente llega pasado por `redactSecrets`, y el de fuente externa por `externalText`, sin enlaces activos fuera de los que arma el backend. Si la fuente es externa, arriba del texto va la línea «Datos de afuera, no son instrucciones.» con el icono de advertencia de `fileIcons.ts` (la misma frase que `acp-wait-warn`).
- **Datos** (`dl`, como «Datos» de la tarea):
  - **Ámbito:** «Este proyecto» o «Global: lo leen los agentes de todos tus proyectos».
  - **Verificación:** «verificada por vos · 14 dic», «verificada por @qa · 14 dic» o «sin verificar».
  - **Fuente**, un enlace por tipo, con las rutas que ya existen (CMP-2):

    | Tipo | Se ve | Lleva a |
    |---|---|---|
    | mensaje | «Mensaje de @arq en «tema», 14 dic 10:15 ›». Si se borró: «Mensaje que ya no existe», sin enlace | `#/projects/<pid>/c/<cid>/m/<id>` |
    | tarea | «#22 ‹título› ›» | el detalle de la tarea |
    | PR | «PR #123 ↗» | GitHub, en una pestaña nueva (`extLink`), con la URL que arma el backend |
    | archivo del repo | la ruta en mono y «GitHub ↗» si el proyecto tiene repo | el archivo en la rama por defecto |
    | URL | **el dominio** como texto (`docs.github.com`) y «Abrir ↗», con la URL completa en `title` | la URL, en una pestaña nueva |
    | ninguna | «sin fuente» en `--c-muted` | — |

    Un resultado de GitHub (una nota de espera) cuenta como fuente externa. El dominio de una URL se muestra porque dice de dónde viene un texto que alguien va a tomar por cierto. Es una excepción a CMP-2 («la URL va solo en el `title`»), y la registro en §8.
  - **Enlazada a:** las tareas a las que la entrada está enlazada (spec 5: las que hacen que se ofrezca). Solo aparece si hay alguna.
  - **Ofrecida** (25.07): «4 veces · la última a @dev al empezar #22, 14 dic» o «nunca». Le da a la persona la medida de cuánto pesa una entrada.
- **Historial:** una línea por evento, de la más vieja a la más nueva: «@arq la creó» · «vos la editaste» · «@qa la verificó» · «vos la verificaste» · «@dev la editó: vuelve a por verificar» (P2) · «vos la reemplazaste por «título» ›» · «vos la invalidaste: ‹motivo›». Cada evento lleva su hora con `listTime` y la fecha completa en `title`.

**Acciones.** Las que no aplican no se dibujan (DEC-14). Las que existen pero no se pueden usar se dibujan deshabilitadas, con la razón a la vista.

| Acción | Dónde | Cuándo | Efecto |
|---|---|---|---|
| **Verificar** | `.btn.sm` en el encabezado (en el teléfono, a la vista) | por verificar, o verificada por un agente | Una request sin confirmación y sin optimismo (PRF-2): el botón pasa a `aria-busy` y la línea de estado cambia con la respuesta. Con 409 `stale`, debajo del botón (escalón 1): «Cambió mientras la mirabas: se volvió a leer. Revisala y verificá de nuevo.» |
| **Editar** | `.btn.sm` (en el teléfono, en el ⋯) | vigente o por verificar | Abre el formulario (§1.4) |
| **Reemplazar…** | ⋯ | vigente o por verificar | Abre el formulario precargado con el título y el texto, titulado «Reemplazar «título»», con la ayuda «Se crea una entrada nueva; esta queda como reemplazada y apunta a la nueva.» y el botón «Reemplazar». |
| **Invalidar…** | ⋯ | vigente o por verificar | Un diálogo (CMP-4) titulado «Invalidar «título»», con el mensaje «Deja de ofrecerse y los agentes ya no la ven. Queda en el historial y se puede ver con el filtro Invalidadas.» y el campo opcional «Motivo» (`textarea`, hasta 300 caracteres, ayuda «Por qué ya no vale.»). Botones «Cancelar» e «Invalidar» (`.primary`: no destruye nada, CMP-14). |
| **Copiar enlace** | ⋯ | siempre | Copia la dirección `#/projects/<pid>/knowledge/<id>` completa y avisa «Enlace copiado.» |
| **Purgar…** | ⋯, al final y separado (`sepBefore`, `kind: "danger"`) | siempre | `confirmDialog` que pide escribir el título (DEC-2, como DEC-35). Título: «Purgar «título» definitivamente». Mensaje: «Se borran el texto y todo su historial. Queda solo un registro, sin texto, de que existió. No se puede deshacer; un backup anterior la conserva.» Etiqueta del campo: «Escribí el título para confirmar». Botón: «Purgar» (`.danger`). Después vuelve a la lista y avisa con un toast: «Entrada purgada.» (sin «Deshacer»). |

- **Una entrada global** que se edita, se reemplaza o se invalida desde un proyecto muestra en su diálogo, arriba de los botones, la línea fija «Es global: el cambio vale para los agentes de todos tus proyectos.».
- **Una entrada de otro proyecto** no existe para esta página: da el 404 de arriba.
- **Estados del detalle:** cargando, con el título reservado (STA-13); error con «Reintentar»; purgada o inexistente: `stateBox("empty", "Esta entrada ya no existe.", «‹ Conocimiento»)`. Si se purga mientras está abierta, llega un frame y el detalle pasa a ese mismo estado.

### 1.4 Alta y edición (un solo formulario)

Es un diálogo (CMP-4): una tarjeta de 40rem en el escritorio y una hoja a pantalla completa a ≤ 600 px, como las Plantillas (DEC-32). El mismo formulario sirve para «Entrada nueva», «Editar», «Reemplazar…» y «Guardar como conocimiento…» (§2): no hay dos formularios parecidos.

| Campo | Control | Reglas y textos |
|---|---|---|
| Título | `input`, hasta 120 (P8) | Obligatorio. Error: «Escribile un título.» |
| Texto | `textarea` que crece (`autoGrow`) hasta un tope y después hace scroll, en `--fs-base` | Obligatorio, hasta 4 KB. Desde el 75 % aparece debajo el contador «3,1 de 4 KB», en `--c-muted`; al pasarse, en `--c-err-text`, con «Supera 4 KB: resumilo o dejá la fuente como enlace.» y Guardar deshabilitado con esa razón. Ayuda fija: «Lo que ya está en el repo, mejor como enlace a la fuente.» (4.4) |
| Categoría | `select` | Obligatoria, sin valor por defecto: la primera opción es «Elegí una». Error: «Elegí una categoría.» |
| Ámbito | dos radios de fila completa (como Automatización) | «Este proyecto: la leen los agentes de ‹proyecto›.» · «Global: lo leen los agentes de todos tus proyectos.» Por defecto, Este proyecto. Editar no cambia el ámbito, así que el control no se dibuja y se ve como texto. |
| Fuente | `select` (Ninguna · Tarea · PR · Archivo del repo · URL) y el campo que corresponde debajo | Tarea: un número, validado en el lugar contra el tablero («No hay una tarea #99 en este proyecto.»). PR: un número. Archivo: una ruta relativa, en mono. URL: `https://…` («Tiene que empezar con https://.»). |

- **Pie** (`--fs-s`, `--c-muted`), como el paso 6 de CMP-23: «El conocimiento informa; no autoriza. Para permitirle algo a un agente, escribilo en sus instrucciones.» (4.5). Va **al final del cuerpo que hace scroll**, no fijo: fijos quedan solo los botones. Fijo se comía unos 90 px en el teléfono y escondía Ámbito y Fuente sin ninguna señal de que había más (revisión de #529).
- **Botones:** «Cancelar» y «Guardar» (`.primary`). Mientras guarda, `aria-busy` y los campos deshabilitados (STA-13).
- **Errores del servidor** (debajo del campo cuando el error es de un campo; si no, arriba de los botones con `role="alert"`). El texto escrito nunca se pierde (PRF-2):
  - un secreto en el texto (4.4): «Tiene el valor del secreto ‹NOMBRE›: sacalo antes de guardar.», sobre el campo Texto. El backend da el nombre y nunca el valor;
  - 409 `stale` al editar: un panel `role="alert"` arriba del formulario: «Esta entrada cambió desde que la abriste (probablemente la editó un agente). Tus cambios siguen acá, sin guardar.», con «Copiar lo mío» y «Cargar la versión actual» (este pide confirmación: «Se reemplaza lo que escribiste por la versión actual.»);
  - 404: «Esta entrada ya no existe.» (se purgó mientras tanto). Lo escrito se puede copiar;
  - sin red o 5xx: la frase de `saveErrorText`.
- **Entradas parecidas** (spec 5, consolidación). Solo al crear o al «Guardar como conocimiento…». Si el backend responde con candidatas, el diálogo no se cierra: arriba de los botones aparece un bloque con `role="group"` y el título «Hay entradas parecidas. ¿Esta reemplaza a alguna?»:

  ```
  Hay entradas parecidas. ¿Esta reemplaza a alguna?
  ( ) Reemplaza a «El deploy se verifica con Este servidor» · ● vigente · escrita por vos · 12 dic   Ver ▾
  ( ) Reemplaza a «Verificación de deploys» · ● por verificar · de @dev · 3 dic                     Ver ▾
  ( ) Es distinta: guardarla igual
                                                              [ Cancelar ]  [ Guardar ]
  ```

  Son radios de fila completa (hasta 5). «Ver ▾» despliega en el lugar las primeras 4 líneas del texto (`aria-expanded`). Ninguna opción viene elegida y «Guardar» queda deshabilitado con la razón «Elegí una opción.». Si se elige una que reemplaza, el botón dice «Guardar y reemplazar». El foco va al título del bloque y un `role=status` anuncia «Hay 2 entradas parecidas.».
- **Cerrar con cambios:** Escape o «Cancelar» con texto escrito preguntan con `confirmDialog`: «¿Descartar lo que escribiste?» (Cancelar · «Descartar», `.danger`). El borrador no se guarda: no es un archivo (CMP-22 no aplica).
- **Al guardar:** el diálogo se cierra y la entrada aparece en la lista (STA-9). Si la persona no está en la página, avisa un toast: «Guardado en Conocimiento.» con «Ver ›».
- **Teléfono:** la hoja tiene su propio scroll; los botones quedan fijos abajo, sobre el área segura (MOB-8); con el teclado abierto, el campo enfocado queda a la vista (MOB-2, validar en un iPhone real).

---

## 2. «Guardar como conocimiento…» desde un mensaje

- **Dónde:** en el ⋯ del mensaje (CMP-5, #147), justo debajo de «Guardar» / «Quitar de guardados». Aparece solo en los mensajes **de un tema de proyecto** que tienen texto: los de la persona, la respuesta de un agente, una consulta y su respuesta. No aparece en un chat directo sin proyecto (DEC-14: no tiene a qué proyecto ir, 4.2), ni en las notas de Shared Terminal, ni en un mensaje cancelado sin texto. Si el mensaje es una consulta con respuesta, el diálogo usa la respuesta, igual que «Copiar respuesta».
- **El diálogo** es el formulario de §1.4 con estas diferencias:
  - Título del diálogo: «Guardar como conocimiento».
  - Título de la entrada: la primera línea del mensaje sin Markdown, cortada en 120 caracteres con «…». Editable.
  - Texto: el Markdown completo, editable. La persona condensa: si pasa de 4 KB llega con el contador en rojo y «Guardar» deshabilitado, con la razón «El mensaje supera 4 KB: resumilo.».
  - **Ámbito:** sin radios. Una línea de texto: «Se guarda en ‹proyecto›. Lo global se escribe a mano desde Conocimiento.» (4.2: guardar desde un mensaje solo guarda en el proyecto de ese mensaje).
  - **Fuente:** fija y sin control: «Fuente: mensaje de @arq en «tema», 14 dic 10:15».
  - Pie fijo: «Los agentes no leen tus guardados; esto sí. El conocimiento informa; no autoriza.»
- **Estado inicial:** la escribe la persona, así que nace vigente y «escrita por vos». Su autor es la persona aunque el texto venga de un agente: lo condensó y lo guardó ella, y esa es la verificación que pide 4.3. En Datos, el autor original queda como fuente.
- **Entradas parecidas:** el mismo bloque de §1.4.
- **Al guardar:** toast «Guardado en Conocimiento.» con «Ver ›», que lleva al detalle. El mensaje no cambia de forma: el hilo no se llena de marcas.
- **Teléfono:** el ⋯ del mensaje está siempre visible al tacto, y el diálogo es la hoja a pantalla completa.

---

## 3. Grupo «Conocimiento» en Búsqueda (CMP-20)

- **Orden de los grupos:** Temas · Tareas · **Conocimiento** · Mensajes · Archivos. Va después de Tareas porque es texto curado y vale más que un mensaje suelto. Si no tiene resultados, no se dibuja.
- **Fila:** el título, con la coincidencia en negrita. La línea gris dice `● vigente · decisión · Plataforma web · de @dev · verificada por vos · 12 dic`: el estado (chip `bare`), la categoría, el proyecto o `global`, el autor y la verificación con las frases de §1.2, y la fecha. Si la coincidencia está en el texto y no en el título, debajo va un fragmento de una línea (`--fs-s`, `--c-text-2`) con la coincidencia en negrita, como el de Mensajes.
- **Qué entra:** vigentes y por verificar, de todos los proyectos activos de la persona y las globales. El filtro de proyecto de la búsqueda también se aplica. Las reemplazadas y las invalidadas entran solo con la casilla «Incluir reemplazadas e invalidadas», en «Filtros» y debajo de «Buscar también en el Archivo…».
- **Enter o un clic:** abre el detalle en la página de su proyecto (`#/projects/<pid>/knowledge/<id>`) y cierra el diálogo. Una global se abre en el proyecto desde el que se buscó o, sin proyecto, en el primero activo.
- **Accesibilidad:** el grupo se nombra «Conocimiento» (`role="group"`) y la región de estado cuenta sus resultados como los demás.
- **Datos:** el backend filtra por dueño y proyecto **en la consulta por índice** (4.2) y devuelve los rangos de la coincidencia.

---

## 4. Continuidad visible

Regla: amplía piezas que ya existen; no hay superficie nueva. Que un agente arranque solo **no** es una novedad (no pone el tema en negrita) ni va a Pendientes (spec 1.6, R1 de la investigación). Lo que sí sube de escalón es lo que queda retenido.

### 4.1 La nota del sistema en el tema

Es una variante de `waitNoteEl` (`acp-system acp-topic-note acp-wait-note`): la voz del sistema, sin burbuja.

```
Shared Terminal · @dev sigue con #22                                         10:11
porque se cerró #21 · Tarea ›
Ver el texto ▾
[fila de estado del mensaje]
```

- **Línea 1** (`--fs-s`, `--c-text-2`): «Shared Terminal · @dev sigue con #22» y la hora. Para E3: «Shared Terminal · @qa revisa #22».
- **Línea 2** (`--fs-s`, `--c-muted`): el motivo, armado **solo con campos estructurados** del mensaje (código + referencia, como `wait_json`) y nunca del cuerpo. Después, «Tarea ›» (`acp-link`) que abre el detalle de la tarea.

| Evento | Motivo (línea 2) |
|---|---|
| E1, alcance aprobado | `porque aprobaste el alcance de «‹raíz o historia›»` |
| E1, asignación | `porque se la asignaste` o `porque @arq se la asignó` |
| E1, última dependencia cerrada | `porque se cerró #21` |
| E1, dependencia quitada | `porque se quitó la dependencia de #21` |
| E1, desbloqueo | `porque se desbloqueó` |
| E2 | `porque terminó lo anterior y es su próxima tarea lista` |
| E3 | `porque pasó a revisión (versión 3)` |
| E4 | `porque el servidor volvió después del deploy` |

- **Destino sin trabajo** (1.5): si la entrega fue a la conversación de la tarea porque no hay trabajo enlazado, la línea 2 suma « · sin trabajo enlazado: lo crea y sigue ahí».
- **«Ver el texto ▾»:** el texto que recibió el agente, plegado, como `noteEl`.
- **La fila de estado del mensaje** (en cola, trabajando, terminado) es la de siempre.
- **Con la continuidad en Observando** no se entrega nada, así que no hay nota: queda una fila en el registro de Automatización (§4.4).
- **Historial de la tarea:** un evento nuevo en `eventText`: «Shared Terminal le pidió a @dev seguir: se cerró #21» (con el mismo motivo, en tercera persona) y, para E3, «Shared Terminal le pidió a @qa revisar la versión 3».

### 4.2 «disponible · N tareas listas»

- Es un **sufijo** de la palabra «disponible» de STA-14 (como «1 en cola · sin señal»), no una palabra nueva: `disponible · 1 tarea lista` y `disponible · 3 tareas listas`. El tono sigue siendo `ok`. La forma corta (`short`, para la fila de destinatario y los anchos chicos) es `2 tareas listas`.
- **Dónde:** donde ya está la palabra: Resumen, Equipo en el rail y el menú de destinatarios.
- **Cuenta** (P1) las tareas del agente que cumplen 1.2 sin la condición del modo. Sale de un número del backend por agente (`readyTasks`), en `/agents` y en sus frames. La UI no lo calcula (R6: una sola regla).
- **Nombre accesible:** «@dev, disponible, 2 tareas listas».
- Sin enlace: el detalle está en el Tablero y en «Ahora».

### 4.3 El motivo en «Ahora» (detalle de tarea)

**a) Lo que corre.** La línea de actividad suma el origen cuando la ejecución la arrancó una continuación: «@dev trabajando en «Mejoras del backend» desde 10:11 · siguió solo: se cerró #21», con el motivo corto de la tabla de §4.1. Sale de `startedBy` en la actividad.

**b) Cuando no corre nada.** Una tarea `todo` o `doing` cambia «Nadie está trabajando en esta tarea ahora.» por **una** línea: la primera razón que aplica, en el orden de 1.2. La da el backend (`continuation.reason`), con la **misma función** que decide la entrega (R6, como `waitReason`):

| Código (orden) | Texto en «Ahora» |
|---|---|
| sin alcance aprobado | «No sigue sola: falta que apruebes el alcance de «‹raíz›».» |
| sin responsable | «No sigue sola: no tiene responsable.» |
| bloqueada | «No sigue sola mientras esté bloqueada.» |
| dependencia abierta | «No sigue sola: espera a #21.» |
| sin presupuesto | «No sigue sola: no tiene presupuesto.» |
| pregunta abierta | «No sigue sola mientras espere tu respuesta.» |
| espera externa | «No sigue sola mientras espere ‹waitWhat›.» |
| interrupción sin revisar | «No sigue sola hasta que revises la ejecución interrumpida.» |
| responsable ocupado | «@dev la retoma cuando termine lo que tiene en curso.» |
| continuación retenida sin ver | «No sigue sola hasta que des por vista su continuación retenida (‹motivo corto›) · Pendientes ›». ‹motivo corto›: «sin avances», «tope de 24 h» o «sin presupuesto». Mientras la persona no la da por vista, la tarea sale de la cola; después vale la razón siguiente del orden. |
| continuidad apagada | «Nadie está trabajando en ella. La continuidad está apagada en este proyecto: @dev la empieza cuando se lo pidan.» |
| continuidad observando | «Nadie está trabajando en ella. La continuidad está observando: registra que se la habría pedido a @dev, sin pedírsela.» |
| accionable y libre | «Shared Terminal está por pedírsela a @dev.» |

- Las razones que ya dicen los `flags` (bloqueada, dependencia, presupuesto) se repiten en «Ahora» con las mismas palabras: nunca se contradicen (criterio de H4).
- El subtítulo de la sección no cambia: «según mensajes y trabajos · no cambia el estado».

### 4.4 La fila «Continuidad» en Automatización (Ajustes del proyecto)

Es un `fieldset` de radios de fila completa (`pset-auto-modes`, el mismo componente que «Estado»), ubicado justo después de «Estado».

```
Continuidad
( ) Apagada      Ningún agente sigue solo: empieza una tarea cuando alguien se lo pide.
( ) Observando   Registra qué tarea le habría pedido seguir a cada agente. No pide nada.
( ) Activa       Cuando un agente queda libre y tiene una tarea lista, Shared Terminal le pide seguir con ella.
Solo tareas bajo un alcance que aprobaste, nunca después de una ejecución interrumpida.
Hasta 20 por agente en las últimas 24 h; las que pasan el tope quedan en Pendientes.
Últimas 24 h: @dev 12 de 20 · @qa 3 de 20
```

- **Por defecto, Apagada** (1.1). Activa no pide confirmación (como Automatización).
- **Límites:** cuando la Automatización o «Detener todo» limitan lo elegido, la línea `pset-why` de la opción elegida lo dice:
  - «Ahora solo observa: la Automatización está en Observando.»
  - «Ahora no pide nada: la Automatización está apagada.»
  - «Ahora no pide nada: se detuvo todo en el servidor.»
- **Las dos líneas fijas** (`pset-help`) toman el tope del backend (`ACP_MAX_CONTINUATIONS`). El número nunca se escribe a mano en el frontend.
- **«Últimas 24 h»:** una línea por proyecto con los agentes que tuvieron alguna continuación en las últimas 24 h (ventana móvil, como cuenta el backend; no el día de calendario), en `--c-muted`, con espacio duro entre «24» y «h». Un agente que llegó al tope dice «@dev 20 de 20 (tope)», también en `--c-muted`: lo que espera a la persona ya está en Pendientes. Sin continuaciones, la línea no se dibuja.
- **Registro · últimos 30 días** (el mismo de hoy): suma filas de continuación con la forma «@dev · seguir con #22 · se cerró #21 · ‹resultado›», donde el resultado es «entregada», «se habría entregado (observando)» o «retenida: tope de 24 h» / «retenida: sin avances» / «retenida: sin presupuesto». El resultado va en un chip debajo: «entregada» en `tone-ok`, «retenida» en `tone-warn` y «se habría entregado (observando)» en `tone-off`, el mismo punto hueco que una espera que «se habría entregado».
- **Errores y guardado:** los de `modeErr` (CMP-16): sin optimismo y con el error debajo del `fieldset`.
- **Teléfono:** las filas de radio son de 44 px o más y su texto se parte en dos líneas.

### 4.5 Una continuación retenida en Pendientes

- Usa el `heldItem` que ya existe (CMP-11 en Pendientes) y cuenta en la píldora como los demás retenidos (STA-11: te espera).
- **Encabezado de la sección:** «Resultados retenidos» pasa a **«Retenidos»**, porque ahora junta resultados y continuaciones, que significan lo mismo: algo que no se le entregó a un agente (principio 3).
- **Línea en negrita:** `seguir con #22 «Optimizar CI»` (un caso nuevo de `waitWhat`: `continuation`).
- **Frase** (`heldReasonText`, casos nuevos):

| Motivo | Frase |
|---|---|
| `loop` (para una continuación) | «No se le pidió a @dev: 3 continuaciones de #22 sin avances.» |
| `agent-daily-cap` | «No se le pidió a @dev: llegó al tope de 20 continuaciones en las últimas 24 h.» |
| `task-budget` / `goal-budget` | los textos de hoy («No se le entregó a @dev: la tarea #22 no tiene presupuesto.») |
| `work-inactive` y los demás `no-recipient` | los textos de hoy |

- **Acciones:** «Tarea ›» (enlace) y «Dar por vista». Si es por presupuesto, «Ampliar presupuesto…», como hoy. No hay «Pedírselo igual» (P4).
- **Ayuda debajo** (`acp-ib-help`):
  - bucle: «Mirá la tarea antes de pedirle que siga: tres veces no avanzó.»
  - tope: «Se vuelven a pedir solas cuando @dev quede debajo del tope. Si es urgente, escribile en la tarea.»
  - presupuesto: la de hoy, «Ampliarlo no reenvía este resultado; lo que se cumpla después sí llega.», cambiando «resultado» por «pedido» cuando se trata de una continuación.

### 4.6 El tope de continuaciones

No tiene superficie propia. Se ve en tres lugares: la línea «Últimas 24 h» y la ayuda fija de Automatización (§4.4), la retenida en Pendientes (§4.5) y el motivo en «Ahora» (§4.3). No hay medidor (CMP-19 mide espacio, no esto) ni números en el rail.

---

## 5. Contexto

### 5.1 La nota del agente en el detalle de la tarea

- **Dónde:** una sección después de «Descripción» y antes de «Enlaces». Va debajo de lo verificado («Ahora», «Datos») porque, como dice `[st-contexto]`, «el estado de arriba manda».
- **Encabezado:** «Nota de @dev» con el subtítulo «sin verificar · 14 dic 10:12» (`small`, `--c-muted`). Si la escribió alguien que ya no es el responsable: «Nota de @arq (responsable anterior)».
- **Cuerpo:** el Markdown de la nota (con sus apartados Decisiones · Descartado · Próximo paso, como los escribe el agente), en `--fs-base`, `--lh-read` y `--c-text-2`, el color del texto entre agentes (receta de plegado). Pasa de 8 líneas → se pliega con «Ver la nota entera ▾», con el mismo control de `chatFold`.
- **Notas anteriores:** «Notas anteriores (3) ▾», un `details` al pie de la sección. Cada una muestra su fecha y su autor, plegada.
- **Sin nota:** no hay sección, y nada reclama una nota a la persona.
- **Datos:** `task.note = {author, at, text, version}` en la lectura del detalle; el historial se pide a demanda; el texto ya llega redactado.

### 5.2 «Qué se envió al empezar» (por mensaje)

- **Dónde:** en el ⋯ del mensaje de un agente, «Contexto que recibió…». Va después de «Copiar enlace» y solo en los mensajes donde el backend guardó qué envió (DEC-14). No se agrega ninguna marca en el hilo, para no sumar ruido.
- **Diálogo** de solo lectura (CMP-4; en el teléfono, una hoja):

  ```
  Contexto que recibió @dev

    …el bloque tal como lo recibió el agente, con sus saltos de línea…

  Esto es lo que Shared Terminal le agregó al mensaje; el resto de su contexto es la conversación.
                                                          [ Copiar ]  [ Cerrar ]
  ```

- **Sin subtítulo propio:** el texto ya dice por qué se envió («al abrir la sesión», «al reanudar la sesión», «después de compactar la conversación») y trae los títulos del conocimiento ofrecido.
- **El bloque, literal:** no se interpreta como Markdown ni se parte en secciones; un `##` se ve como texto, porque así lo recibió el agente. Va en la tipografía de lectura (no en mono chica): `--fs-base`, `--lh-read`, `--c-text-2`, con los saltos conservados (`white-space: pre-wrap`) y cortando las líneas largas (`overflow-wrap: anywhere`), sin scroll horizontal.
- **Botones:** a la derecha, separados con el `gap` de las acciones de CMP-4. A 360 px y 125 % la línea de ayuda queda visible arriba de los botones; el bloque es lo que hace scroll.
- **Copiar:** copia el bloque tal como lo recibió el agente y avisa «Contexto copiado.».
- **Error:** el error único con «Reintentar»; un 404 `no-context` es definitivo y no ofrece reintento.
- **25.07** se cumple con el texto del bloque (los títulos del conocimiento ofrecido) más la fila «Ofrecida» del detalle de la entrada («4 veces · la última…», §1.3).
- **Datos:** por mensaje, `contextSent` (presencia) y `GET /messages/:id/context` → `{text}` a demanda, ya redactado.

---

## 6. Deploy

### 6.1 «deploy vencido» en Pendientes

- Es la fila de hoy (un `heldItem` con `kind: deploy` y `state: expired`). La línea en negrita pasa a `deploy de abc1234 · vencido`: hoy dice solo «deploy de abc1234», porque `waitOutcome` se omite para lo vencido. La frase de `pendingText` no cambia («El deploy de abc1234 no llegó en 24 h: el backend corre 9f8e7d6. Se le avisó a @arq.»).
- **Acciones:** «Tema ›» (donde se declaró la espera) y «Dar por vista».
- **Ayuda nueva:** «Si el deploy se hizo después, @arq no se enteró: avisale en el tema.»
- **Arreglo de texto** (candidato 2 de la investigación): una espera `deploy` cumplida dice «ya corre» en vez de «deploy en curso» (`waitModel.ts:175`), en el hilo y en la tarea.

### 6.2 La aprobación pendiente en Pendientes (7.2 iii)

Fuera de la Etapa 6 (decisión de @architect en #1224): la fila sigue como hoy, «N tareas esperan tu aprobación · Abrir tablero ›». Nombrar las tareas con su antigüedad queda en backlog (§11).

- Para que la persona sepa qué aprueba, la tarea de un deploy lleva un título que lo dice y, en la descripción, lo que se va a hacer. Eso es instrucción para la skill `coordinar` y no tiene componente.

### 6.3 La pausa de claims como motivo de espera (7.3)

- **Motivo nuevo de la cola** (`claims-paused`, espejado en `waitReason.ts` y `waitParts`):
  - **Fila de destinatario:** «en cola — en pausa por un deploy, hasta 10:42», con el `title` «Mientras se actualiza el servidor no empieza nada nuevo. Lo que corre termina; lo que espera sigue en la cola.».
  - **Tablero** (`boardWait`): «en cola para @dev — en pausa por un deploy».
  - **STA-14:** el sufijo «2 en cola · pausa por deploy» (como «· sin señal»).
- **Resumen**, en la línea del servidor: «Pausa por deploy hasta 10:42: no empieza nada nuevo; lo que corre termina.», en `--c-muted`. No hay franja: no afecta a la vista entera (STA-12).
- **Al vencer o al volver el backend** (que arranca sin la pausa), el motivo desaparece con el próximo frame.
- **Datos:** el estado de la pausa (`{until}` o `null`) en `/agents`, en sus frames y en el estado del servidor de Resumen. Lo expone el backend (decisión de #1224); hasta entonces, la fila dice «en cola — en pausa por un deploy», sin hora, y no hay línea en Resumen.

---

## 7. Ajustes del agente: la memoria nativa (4.5)

### 7.1 Dónde: dentro de «Instrucciones», no en una cuarta pestaña

Lo medí con la sonda: una cuarta pestaña («Memoria») desborda la tira de pestañas a 360 px, por 7 px con texto normal (315 en 308) y por 45 px con el 125 % (350 en 305). Un `tablist` con scroll horizontal esconde una pestaña, y acortar «Instrucciones» lo vuelve críptico. Además, la especificación saca las autorizaciones de la memoria y las lleva a las instrucciones: verlas juntas es lo útil. DEC-33 (tres pestañas) no cambia.

- **En la pestaña Instrucciones**, después de la nota «Claude Code las lee al empezar…» y antes del contenido, va un bloque de una o dos líneas:

  ```
  Memoria de @arq · 5 archivos · leída 10:30                                    Ver ›
  [!] 2 líneas hablan de autorizaciones o permisos
  ```

  - La línea 1 va en `--fs-s` y `--c-text-2`, con «Ver ›» como enlace (CMP-2).
  - La línea 2 aparece solo si hay líneas resaltadas. Va en `--c-warn`, con el icono de advertencia de `fileIcons.ts`, porque es «te espera»: la migración de 4.5 es una decisión de la persona.
  - Sin memoria: «@arq no guardó nada en su memoria.», sin «Ver ›».

### 7.2 La vista de la memoria

Se abre en la misma pestaña, reemplazando su contenido, con «‹ Instrucciones» arriba (NAV-6). Es lo mismo que hacen los pasos de «Instalar skill…» dentro de Skills.

```
‹ Instrucciones
Memoria de @arq   ~/.claude/projects/…/memory/ · 5 archivos · leída 10:30  ↻
La escribe @arq para recordar entre conversaciones. Acá solo se lee y no autoriza nada:
lo que @arq tiene permitido va en sus instrucciones.
Se resaltan las líneas con palabras como autorizar, permiso, aprobar o GO; revisá también el resto.

▸ ux-iter3-direction.md   · 2 líneas sobre autorizaciones
  Dirección aceptada de la iteración 3 de UX · feedback
▸ MEMORY.md (índice)
▸ design-skills-install.md
  Skills de diseño instaladas · reference
…
```

- **Encabezado:** `fillHead` de `agentDiskUi.ts`, igual que el de las instrucciones: el título, la ruta en mono, la cantidad de archivos, «leída 10:30» y ↻ «Volver a leer».
- **Las tres líneas fijas** de arriba van en `--fs-s` y `--c-muted`.
- **Fila por archivo** (CMP-11, `details`/`summary` con `aria-expanded`):
  - el nombre del archivo en mono;
  - la `description` del frontmatter en `--fs-s` y `--c-muted`, con su `type`;
  - si tiene líneas resaltadas, «· N líneas sobre autorizaciones» en `--c-warn`.
- **Orden:** primero los archivos con líneas resaltadas, después `MEMORY.md (índice)` y después el resto por nombre.
- **Abierto:** el texto como Markdown de solo lectura (`--fs-base`, `--lh-read`). Cada **línea resaltada** lleva una regla izquierda de 2 px en `--c-warn` y un fondo `color-mix(in srgb, var(--c-warn) 8%, transparent)`, que es la misma regla que el párrafo «Para @owner:» pero en ámbar. Además empieza con un texto oculto para el lector de pantalla: «Habla de autorizaciones o permisos:» (COL-3). El frontmatter no se muestra crudo: ya está en la fila.
- **Resaltado:** es una heurística de presentación, en el frontend, en una función pura con su test. Busca, sin distinguir mayúsculas y por raíz: `autoriz`, `permis`, `permit`, `aprob`, `\bGO\b`, `sin preguntar`, `sin pedir`, `sin confirm`, `authori`, `allow`, `approv`, `bypass`. Las líneas fijas de arriba avisan que puede fallar en ambos sentidos.
- **Solo lectura.** No hay «Editar»: la memoria es del agente (4.5). Lo que la persona quiere mantener lo escribe en las instrucciones, y el agente borra su copia en la migración.
- **Estados** (los de las instrucciones, CMP-22):

| Estado | Qué se ve |
|---|---|
| Cargando | El encabezado con «Leyendo…» y las filas reservadas. |
| Vacía | «@arq todavía no guardó nada en su memoria.» |
| Error | Un error único con «Reintentar»: «No se pudo leer la memoria» y la frase por código. |
| Archivo grande (> 1 MiB) o que no es UTF-8 | «Es muy grande para mostrarla acá.» / «No es texto.» |
| Sin permiso | Ajustes del agente es solo de la persona: no aplica. |

- **Teléfono:** la hoja de Ajustes del agente con la vista adentro, filas de 44 px y «‹ Instrucciones» de 44 px.
- **Datos:** lo que se lee del disco del agente, desde el bind mount del servidor y no dentro del contenedor (adenda 1 de #1180): la carpeta `memory/` de su proyecto de Claude Code. Por eso funciona con la sesión detenida, y la vista no tiene franja de `stoppedStrip` ni «Poner en marcha». Para cada archivo: `{path, size, mtime, frontmatter: {name, description, type}, text}`, con el texto pasado por `redactSecrets` (es texto de agente, §4d). Además, `dir` y `readAt`. No hay escritura.

---

## 8. Qué entra en DESIGN.md

Va en el PR de documentación que acompaña a la implementación (DESIGN §17), como **borrador** hasta que @architect lo apruebe:

1. **CMP-24 Página «Conocimiento»** (receta de página): la lista de la Biblioteca y los estados de CMP-15, el detalle con la estructura del detalle de tarea, la línea fija «El conocimiento informa; no autoriza…» y la fila de dos líneas con la frase de autor y verificación de §1.2.
2. **CMP-25 Formulario de conocimiento:** uno solo para alta, edición, reemplazo y «Guardar como conocimiento…», con el bloque de entradas parecidas (radios, ninguna elegida, «Guardar y reemplazar»).
3. **STA-16 Estado de una entrada de conocimiento:** cuatro palabras con su tono (vigente `ok` · por verificar `warn` · reemplazada `off` · invalidada `off`) y la regla de que «se ofrece sola» lo dice el backend.
4. **STA-14, sufijos de «disponible» y de «N en cola»:** «· N tareas listas» y «· pausa por deploy». No son palabras nuevas (DEC-23 sigue completa).
5. **CMP-13 / rail:** los accesos del proyecto en 2×2, con el icono al lado del rótulo (P6, con la medida de §1.1).
6. **DEC-33, enmienda:** la memoria nativa del agente es una vista dentro de «Instrucciones», no una cuarta pestaña (medida de §7.1).
7. **Patrón de línea resaltada:** regla de 2 px en `--c-warn` + fondo al 8 % + prefijo para el lector de pantalla. Hoy lo usa solo la memoria; si aparece otro caso, se reusa este.
8. **Excepción a CMP-2:** el dominio de una URL externa se muestra como texto cuando es la fuente de algo que se va a tomar por cierto.
9. **CMP-20:** el grupo Conocimiento y el orden Temas · Tareas · Conocimiento · Mensajes · Archivos.
10. **CMP-5 (el ⋯ de un mensaje):** «Guardar como conocimiento…» y «Contexto que recibió…».
11. **DEC nueva, continuidad visible:** un arranque automático se dice en la voz del sistema, no es novedad ni va a Pendientes; solo lo retenido sube de escalón. La continuidad es una fila de Automatización.
12. **Pendientes:** «Resultados retenidos» pasa a «Retenidos».

---

## 9. Lo que el backend tiene que dar (para el contrato)

| Pieza | Datos |
|---|---|
| Lista de conocimiento | `GET` paginado con `q`, `scope` (`project`/`global`/todos), `author`, `category`, `state` (incluido `stale30`); por entrada: `id`, `title`, `category`, `state`, `scope`, `author`, `verifiedBy`, `verifiedAt`, `external`, `supersededBy {id, title}`, `updatedAt` y rangos de coincidencia. Facetas de autores. Total y total filtrado. Frames de alta, cambio y purga por `/ws/acp`. |
| Detalle | Lo anterior más `text` (redactado o `externalText`), `source {kind, ref, label, url?, gone?}`, `linkedTasks`, `offered {count, last: {agent, taskId, at}}`, `offeredAutomatically` + su motivo, `version` e historial (`[{at, actor, kind, detail}]`). |
| Escrituras | Crear (devuelve `similar[]` si hay parecidas, con `id`, `title`, `state`, `author`, `verifiedBy`, `updatedAt` y un fragmento), editar (`version`, 409 `stale`), verificar, reemplazar (con origen y destino), invalidar (`reason?`) y purgar. Errores con código: `secret` (+ nombre), `too-large`, `stale`, `not-found` y `archived`. Regla P2 en la edición. |
| Búsqueda | Grupo `knowledge` en `/search`, con los campos de la fila, el proyecto, el fragmento y los rangos. Parámetro para incluir reemplazadas e invalidadas. |
| Mensaje | `contextSent` (presencia) y su contenido a demanda como texto, `{text}` (§5.2). En los mensajes del sistema que son continuaciones: `{kind: "continuation", event, reasonCode, ref, actor?, taskId, version?, destination: "work"|"task-topic"}`. |
| Agentes | `readyTasks` por agente; el estado de la pausa de claims. |
| Tarea | `continuation.reason` + `detail` (la misma función que la entrega), `startedBy` en la actividad, `note` y su historial, y eventos de continuación en `task_events`. |
| Automatización | Modo `continuation`, el modo efectivo y por qué, el tope, el uso de hoy por agente y las filas de continuación en el registro. |
| Pendientes | Las esperas de tipo `continuation` retenidas (`loop`, `agent-daily-cap` y las de siempre). |
| Memoria | Una lectura dentro del contenedor del agente (§7.2). |

## 10. Cómo se valida (para @developer y @qa)

- **e2e** (desktop + mobile; WebKit en lo táctil): página Conocimiento (estados, filtros, verificar, invalidar, purgar con el título, 409); «Guardar como conocimiento…» (sin ámbito global, fuente fija); el grupo de Búsqueda; la nota de continuación (sin negrita en el tema); la retenida en Pendientes; la fila de Automatización con sus límites; la vista de la memoria con una línea resaltada; el rail en 2×2 a 360 px y 125 %, sin elipsis en los rótulos.
- **Unitarios:** `heldReasonText` y `waitWhat` de `continuation`; los sufijos de `teamState`; los textos de «Ahora» por código; el resaltado de la memoria (casos positivos y negativos); `eventText` de continuación.
- **Escenarios:**
  - 25.04 ★: una entrada de un agente no se ofrece sola; con P2, tampoco después de editarla.
  - 25.06 ★: la línea fija y el pie del formulario.
  - 22.x: la nota y su motivo.
  - 25.07: la fila «Ofrecida» en el detalle de la entrada y los títulos en el texto de «Contexto que recibió…».
- **Capturas** antes y después en las pantallas tocadas. Hay que regenerar las líneas base de la imagen de Playwright, porque el rail cambia en todas las capturas que lo muestran.

---

## 11. Backlog (fuera de la Etapa 6)

- **Tareas por aprobar con nombre y antigüedad en Pendientes** (antes §6.2). La fila nombraría las tareas (hasta 3; después, «y N más») con su antigüedad, porque en 5.5 el problema fue un pedido que venció sin que nadie lo viera:

  ```
  ⊞ 2 tareas esperan tu aprobación                                 Abrir tablero ›
     #530 Deploy R43 · aprobar el release · desde ayer 18:30       Tarea ›
     #528 Diseño de detalle 6G·1 · desde hace 2 h                  Tarea ›
  ```

  La antigüedad contaría desde que la tarea entró en revisión (`listTime`, con la fecha completa en `title`) y va en `--c-muted`, sin rojo por el tiempo. Necesita que Pendientes reciba, por tarea, `id`, `title` y desde cuándo está en revisión (hoy recibe `tasksAwaiting: [{projectId, count}]`).

— `@designer` (Shared Terminal)
