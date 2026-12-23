# Etapa 7 · 7I·7 — Especificación de interfaz de I-14 a I-17

Tarea #961 (historia #960). Autora: `@designer`. Revisa: `@architect`. Implementa: `@developer`.

Parte del diseño de 7A·12 (`ux-presupuesto-e-intervenciones.md`) y de 7A·5 (`inv-ux-intervenciones-y-desempeno.md`), y de las fichas I-14 a I-17 del issue #1246. Acá no hay evidencia nueva: está en esos dos documentos. Lo que sigue es **qué se construye, con qué textos, en qué estados y cómo se acepta**.

**Fuera de alcance:** S3 (que aprobar una tarea valga como OK de deploy) necesita un análisis de seguridad aparte. Los límites de presupuesto no se quitan, ni se cortan tokens en medio de un turno. Tampoco entran ahora (quedan como propuestas de 7A·12):

- P3, la fila agrupada de retenidos y su push deduplicada;
- el botón «Sugerido» del diálogo: I-12 deja que el tope lo proponga el coordinador en la pregunta de alcance;
- la reentrega de resultados al ampliar.

---

## 0. Orden de PRs

Cada PR es chico, va firmado y trae sus pruebas focalizadas. El que cambia una captura de referencia regenera las líneas de base dentro de la imagen de Playwright.

| # | Tarea | PR | Toca | Revisa | Depende de |
|---|---|---|---|---|---|
| 1 | #962 (I-17) | Legibilidad de los calificadores y cabecera de Pendientes en el teléfono | CSS y capturas | `@designer` | — |
| 2 | #963 (I-15) | Una definición de «te esperan»: helper compartido, cuatro contadores, Pendientes con «Para ver», y los presupuestos agotados en `/inbox` | Frontend, más backend XS (lectura) | `@designer`; la parte de backend, `@architect` | — |
| 3 | #964 (I-14) · A | El aviso al 80 % (estado, descarte y push), el desglose del gasto y la ampliación de varios topes en un envío | Backend S | `@architect` | 2 (usa la lista `budgets` de `/inbox`) |
| 4 | #964 (I-14) · B | La fila del aviso, el tono del 80 % y el diálogo «Ampliar» nuevo | Frontend S | `@architect`, con mi visto bueno visual | 3 |
| 5 | #965 (I-16) | El Balance en el detalle del objetivo y una línea por objetivo abierto en Resumen | Frontend S–M (y, si hace falta una lectura nueva, backend XS) | `@designer` | — |

Los PR 1, 2 y 5 son independientes entre sí. El 3 y el 4 van en ese orden. Los dos que tocan el backend (2 y 3) necesitan el GO habitual de la persona para el deploy. El frontend que lee un campo nuevo se publica **después** de ese deploy, nunca antes.

---

## 1. Requisitos comunes (valen para los cinco PRs)

- **Legibilidad.** Nada nuevo por debajo de `--fs-s`. Lo que califica a un número (cuántas muestras, si está completo, qué no cuenta) nunca va en `--fs-xs` ni en `--c-muted`: va en `--fs-s` y `--c-text-2`. Los números de una decisión (usados, tope, cuánto sumar) van en `--fs-m` y en negrita.
- **Contraste y color.** Contraste ≥ 4,5:1 en tema claro y oscuro (A11Y-1). El estado nunca se dice solo con color (COL-3): «agotado» y «80 %» van escritos.
- **Teléfono.** Los diálogos son hojas a pantalla completa a ≤ 600 px, con el botón principal fijo al pie. Las áreas táctiles miden ≥ 44 px. Los campos numéricos llevan `inputmode="numeric"` y 16 px, para que iOS no haga zoom; **esto no está validado en Safari real**: WebKit en CI no es un iPhone.
- **Texto grande.** Se prueba con texto Normal y «Muy grande» (125 %), a 1280×800 y a 360×760 táctil. Nada se recorta ni se superpone.
- **Una sola fuente.** El umbral del aviso (80 %) vive en una constante del backend, que manda el estado ya calculado (`warn`). Los saltos del diálogo y la definición de «decisión» viven en **un** módulo del frontend. Ninguna pantalla calcula su propia versión.
- **Invariantes.** El DOM se construye con `textContent` o `el()`. Ningún diálogo ni fila toca el terminal (INV-1).
- **Sin datos de más.** Nada de dinero ni de «costo»: los tokens son lo que informaron los adaptadores.

---

## 2. I-17 · Que lo que califica a un número se pueda leer (#962)

Ya la empezó `@developer`. Esto es lo que voy a revisar.

**Qué cambia**

1. Calificadores de un número, en Métricas, Tablero, detalle de tarea y Pendientes: «máx.», «pocos datos», «sin dato», «N interrumpidos», «en N de M mensajes» y textos parecidos. Pasan de `--fs-xs` + `--c-muted` a `--fs-s` + `--c-text-2`. Es un escalón, no más.
2. Cabecera de grupo de Pendientes en el teléfono (≤ 600 px): **dos líneas**, el proyecto arriba y el tema abajo, cada una con su propia elipsis. Hoy recorta los dos en una sola línea («Plataform… › Archivo · …»).
3. Resumen: «N decisiones te esperan» no se parte en tres líneas a 360 px y 125 %. Si hace falta, «Abrir Pendientes ›» pasa a su propia línea.

**Criterios de aceptación**

- A 1280 y a 360 px, con texto Normal y «Muy grande», ningún calificador de la lista mide menos que `--fs-s` (se mide el tamaño computado en la prueba o en la sonda).
- En la cabecera de grupo de Pendientes, a 360 px y 125 %: el proyecto y el tema se leen enteros cuando entran en su línea, y cada uno se corta con su propia elipsis cuando no entra. Si está cortado, el nombre completo sigue en el nombre accesible del enlace.
- Contraste ≥ 4,5:1 en los dos temas.
- Las capturas de referencia regeneradas cambian **solo** donde cambió un calificador o la cabecera. Cualquier otro diff hay que explicarlo.
- No se agrega un tamaño de letra nuevo: se reutilizan los tokens que existen.

---

## 3. I-15 · Un solo significado para «te esperan» (#963)

### 3.1 La definición (un módulo, `waitsModel` o el nombre que elija `@developer`)

Hay **dos** clases, y ninguna cosa está en las dos.

| Clase | Qué entra | Acción típica |
|---|---|---|
| **Decisión** | Pregunta abierta de un agente · tarea en revisión sin revisor (solo la persona la aprueba) · interrupción **sin** informe terminado (sin informe, o escribiéndolo) · presupuesto **agotado**, de una raíz o del tope propio de una tarea, si no está hecha y su proyecto no está archivado · aviso del 80 % no descartado (I-14, cuando exista) | Responder, aprobar, revisar, ampliar |
| **Para ver** | Resultado retenido o ilegible de una espera · interrupción **con** informe terminado | Dar por visto |

Los resultados nuevos de los agentes (la pestaña Actividad) no entran en ninguna de las dos.

Si la página de interrupciones llegó llena (`INBOX_MAX`) y hay más de las que se listan, las que no se ven cuentan como **decisión**. Ante la duda, se cuenta como lo más urgente.

### 3.2 Dónde se ve y qué dice

La regla es una sola. Lo único que cambia de una superficie a otra es el alcance: todos los proyectos, o uno.

| Superficie | Alcance | Hoy | Después |
|---|---|---|---|
| **Insignia de Pendientes** (encabezado) | Todos | `count` del servidor: preguntas + interrupciones + aprobaciones, sin presupuestos | Solo **decisiones**. Nombre accesible: «Pendientes: 3 decisiones y 5 para ver»; sin decisiones, «Pendientes: 5 para ver»; con nada, «Pendientes: nada pendiente». Con 0 decisiones no hay insignia, aunque haya cosas para ver |
| **Resumen** | Todos | «8 decisiones te esperan» | «**3 decisiones** te esperan · 5 para ver». Sin decisiones: «Nada que decidir · 5 para ver». Con nada, el estado vacío de hoy. La pastilla muestra las decisiones |
| **Pastilla del proyecto** (rail, lista de proyectos, Resumen) | El proyecto | Preguntas + interrupciones + aprobaciones, sin retenidos ni presupuestos | Las **decisiones** del proyecto |
| **Línea bajo «Tablero»** (rail) y su pastilla | El proyecto | Solo aprobaciones: «N esperan tu aprobación» | El **mismo número** que la pastilla del proyecto: «N te esperan». Sin decisiones vuelve a lo de hoy («N abiertas · M bloqueadas») |
| **«Te esperan»** (Tablero) | El proyecto | Lo del tablero: preguntas e interrupciones con tarea, aprobaciones, presupuestos | Las mismas filas de hoy, y al final, si hay decisiones del proyecto **sin tarea**, una línea: «Y 2 más fuera del tablero · Abrir Pendientes ›». El número del encabezado de «Te esperan» es el total del proyecto (igual a la pastilla). `N+` se mantiene mientras el tablero no esté leído entero |

**Pendientes**

- La pestaña «Requiere tu decisión» cuenta solo decisiones. Lista primero las decisiones. Al final va una sección «**Para ver · 5**» con los retenidos, los ilegibles y las interrupciones con informe, con las mismas filas y acciones de hoy.
- Si no hay decisiones pero sí cosas para ver, la sección «Para ver» queda sola y la pestaña dice «Requiere tu decisión (0)». La pestaña inicial sigue la regla de hoy: abre en esta si hay algo en cualquiera de las dos clases.
- **Presupuesto agotado (nuevo en Pendientes):** una fila por tope agotado, en «Requiere tu decisión».
  - Texto: «**Etapa 6** sin presupuesto: **150 de 150** pedidos.»
  - Segunda línea, en `--fs-s`: «Los agentes no pueden pedir trabajo ni recibir resultados de CI hasta que amplíes.»
  - Para el tope de una tarea: «**#32 Dividir la suite e2e** usó sus **40 de 40** pedidos.»
  - Acción: «Ampliar…», que abre el diálogo de hoy (el de I-14 cuando llegue).
  - La fila no tiene «Dar por vista»: se resuelve ampliando, o terminando la tarea.

### 3.3 Datos

`GET /inbox` suma una lista `budgets`. Es lo único de backend en este PR, y la revisa `@architect`.

- Contiene las raíces y las tareas con tope propio que están agotadas, no hechas, de proyectos vivos: `{taskId, projectId, title, scope: "goal"|"task", state: "exhausted"|"warn", used, limit}`. En este PR todas llevan `state: "exhausted"`; `"warn"` lo agrega #964 A (§4.1) sin cambiar la forma.
- También suma su total a `totals`.
- La lectura va por el índice de tareas abiertas, como la de `tasksAwaiting`, y su plan se comprueba en `acp.sqlite.test.ts`.

La insignia, Resumen y las pastillas **no** usan `count` directamente: `count` mezcla decisiones con interrupciones que ya tienen informe (para ver). Usan el recuento de decisiones que calcula el helper sobre `totals` y las listas, con la regla de la página llena de §3.1. `count` queda para lo que ya lo usa del lado del servidor.

### 3.4 Aviso del cambio

Cambia un número que la persona ya conoce: una línea en el changelog, la primera vez. No hace falta un cartel en la aplicación.

### 3.5 Criterios de aceptación

- **Prueba e2e de coincidencia.** El mock tiene, en dos proyectos: una pregunta con tarea y otra sin tarea, una aprobación, una interrupción con informe y otra sin informe, dos retenidos, una épica agotada y una tarea con su tope propio agotado. Con ese estado:
  - **insignia = Resumen = suma de las pastillas de los proyectos**;
  - para cada proyecto, **pastilla = línea del Tablero en el rail = encabezado de «Te esperan»**;
  - la sección «Para ver» de Pendientes = el «N para ver» de Resumen.
- Prueba unitaria de la clasificación, caso por caso, con la tabla de §3.1. Dos casos aparte: una interrupción cuyo informe termina pasa de decisión a para ver; una página de interrupciones llena cuenta lo que no se ve como decisión.
- Lo que solo se da por visto no aparece nunca en ninguna superficie con la palabra «decisión».
- El nombre accesible de la insignia contiene el número que muestra (WCAG 2.5.3).
- Los cuatro sitios del código que hoy calculan cada uno el suyo (`acpInbox.ts`, `projectSignals.ts`, `taskModel.ts` `waitingItems`/`waitCount`, `projectRail.ts` + `summaryText`) usan el helper compartido, y no queda una quinta definición.

---

## 4. I-14 · Aviso al 80 % y un diálogo «Ampliar» que alcance con un gesto (#964)

### 4.1 Backend (PR A)

**Umbral.** Constante `BUDGET_WARN_RATIO = 0.8`. Una raíz está «en aviso» si `used ≥ ceil(0,8 × limit)` y `used < limit`.

La vista de la tarea suma `warn: boolean` a `budget` (raíz) y a `taskBudget` (tarea). El frontend no calcula el 80 %.

**Fila y descarte (solo raíces).**

- La raíz guarda `budget_warn_dismissed_limit`, el tope vigente cuando la persona eligió «Está bien así».
- La fila aparece en `/inbox` → `budgets` con `state: "warn"` si `warn` es verdadero y `budget_warn_dismissed_limit` es distinto del tope vigente.
- Ampliar cambia el tope, así que si la raíz vuelve a cruzar el 80 % con el tope nuevo, es un cruce nuevo y vuelve a avisar.
- Una vez descartada, la próxima señal de esa raíz con ese tope es el agotamiento (§3.2).
- **Los topes de tarea no tienen fila ni push al 80 %**: solo el tono de §4.2.

Ruta de descarte: `POST /tasks/:id/budget-warning/dismiss` (o lo que `@architect` prefiera), solo de la persona, idempotente.

**Push.** **Una** por cruce y por tope: «Etapa 6 · 240 de 300 pedidos (80 %)».

- Se registra en la raíz con qué tope se mandó (`budget_warned_limit`), para que un reinicio no la repita.
- Sale del mismo lugar que hoy decide los push, a partir de un evento de `AcpAgents` (el invariante de ACP: una escritura por fuera es invisible para el push).
- Dónde se detecta el cruce (el trigger cuenta en SQL) lo decide `@developer` con `@architect`. El requisito: exactamente una push por (raíz, tope), aunque crucen varios pedidos a la vez.

**Desglose del gasto.** `GET /tasks/:id` suma `spend` para una raíz (todo su subárbol) y para una tarea (lo propio):

```
spend: { work, coordination, waits, other, top: [{id, title, used}] }   // top: solo en raíces, las 3 que más gastaron
```

Cada fila que cuenta el trigger `trg_task_request_counted` va a **una sola** categoría, en este orden:

1. `waits`: tiene `wait_id`, o sea entregas de espera y continuaciones (E1–E4).
2. `coordination`: es un aviso (`--notice`).
3. `work`: el resto de los pedidos de agentes.

Un pedido cancelado **sin ningún intento** no entra en el desglose: desde D-4 (PR #1290, v58) su presupuesto se devuelve y ya no está en `used`. Uno cancelado **con** intento sí gastó, y va a su categoría de origen. Los cancelados sin intento anteriores a v58, que quedaron contados, caen en `other`.

`other = used − (work + coordination + waits)`. Lo cubre el caso de filas borradas, o de un contador que se desvió (el mismo cotejo de `baseline.ts`). Si `other` es 0, no se muestra.

La clasificación es la misma del guion `budget.cjs` de 7A·9, y se coteja con él en una prueba sobre una base de fixture.

**Ampliar varios topes en un envío.** `POST /tasks/:id/budget` acepta, además de `{add, scope}`, una lista `also: [{id, add, scope}]`.

- Todo va en **una transacción**: o se amplía todo, o nada.
- Cada `id` de la lista tiene que ser de la misma raíz.
- Cada `add` está entre 1 y 10.000, como hoy.
- Devuelve las vistas de todo lo ampliado.
- Ampliar una raíz pone su aviso en el estado nuevo, sin que haya que descartarlo aparte.

**Criterios (backend).**

- Prueba del umbral: la push sale una sola vez al pasar de 239 a 240 sobre 300, y no se repite en 241, ni tras un reinicio, ni si el contador baja por una cancelación devuelta (240 → 239) y vuelve a cruzar con el mismo tope.
- Con un tope nuevo de 400, al llegar a 320 sale una push nueva.
- El descarte es idempotente.
- `spend` suma `used` en una base de fixture con las tres categorías, una fila borrada (`other = 1`), un cancelado con intento (en su categoría) y uno sin intento posterior a v58 (fuera del desglose, sin mover `other`).
- La ampliación en lote es atómica: si el `add` de uno es inválido, no se amplía ninguno.
- `acp.sqlite.test.ts` cubre el plan de la lectura nueva de `/inbox`.

### 4.2 Frontend (PR B)

**Tono del 80 %.** Con `warn`, la franja de la épica («240/300 pedidos»), la barra del detalle y la tarjeta pasan a `tone-warn`. El texto lo dice, porque el color solo no alcanza: la franja muestra «240/300 pedidos · 80 %». Esto vale también para el tope propio de una tarea.

**Fila del aviso en Pendientes** (en «Requiere tu decisión»; cuenta como decisión, §3.1):

- Línea 1: «**Etapa 6** usó **240 de 300** pedidos (80 %).»
- Línea 2, en `--fs-s` y `--c-text-2`: «Cuando se agote, los agentes no pueden pedir trabajo ni recibir resultados de CI.»
- Acciones: **«Ampliar…»** (botón principal) y «Está bien así» (secundario, llama al descarte).
- Estados:
  - mientras se envía el descarte, el botón queda deshabilitado con «Guardando…»;
  - si falla, la fila sigue y aparece el aviso de error del componente de hoy;
  - al ampliar, la fila se va sola cuando llega el estado nuevo.

**Diálogo «Ampliar»** (el mismo CMP-16, reescrito por dentro). Este es el orden de arriba abajo.

1. **Título:** «Ampliar el presupuesto de «Etapa 6»» (raíz) o «Ampliar los pedidos de «#32 Dividir la suite»» (tarea). Debajo, en `--fs-s`: «#489 · agotado» o «#489 · 80 % usado». No dice hora: no hay dato fiable de desde cuándo.
2. **Usados:** «Usados **150 de 150** pedidos», en `--fs-m`. Ya no dice «entre agentes».
3. **En qué se gastó**, una lista de definición con hasta cuatro filas:
   - «Trabajo pedido»;
   - «Coordinación (avisos)»;
   - «Esperas y CI»;
   - «Sin detalle», solo si `other > 0`.

   Cada fila lleva el número, y en el escritorio una barra neutra (`--c-text-2`, sin colores de alarma por categoría). Debajo, en `--fs-s`: «Los reintentos no cuentan.» En una raíz se suma: «Más gastaron: #526 (46) · #527 (38) · #520 (21)», cada número un enlace a la tarea, que cierra el diálogo y abre su detalle. Mientras se lee: «Leyendo en qué se gastó…». Si la lectura falla, la sección se oculta con «No se pudo leer el detalle del gasto.» y el resto del diálogo sigue funcionando.
4. **Cuánto sumar** (un `radiogroup`):
   - **+50 %**, que suma `ceil(tope / 2)`. Etiqueta: «+75 (+50 %)».
   - **×2**, que suma el tope. Etiqueta: «+150 (×2)».
   - **Otro…**, con un campo numérico entero de 1 a 10.000 (`inputmode="numeric"`, 16 px, con su etiqueta visible «Cuántos pedidos sumar»). Fuera de rango: «Entre 1 y 10.000.», y el botón principal queda deshabilitado.
   - No hay nada elegido de antemano: es la regla de hoy, para que sumar sea siempre una decisión.
   - Si no se sabe el tope vigente, solo queda «Otro…».
   - Debajo, en `role="status"`: «El tope pasa de **150** a **300**; quedan **150**.»
5. **Lo demás agotado, en la misma decisión.** Una casilla por cada tope agotado ligado a este:
   - desde una raíz, cada tarea de su subárbol con su tope propio agotado;
   - desde una tarea, su raíz si está agotada.

   Todas van **marcadas por defecto**. El texto: «☑ #526 Frontend de continuidad: su tope propio también está agotado (40/40) → +40». La suma de cada casilla es el ×2 de ese tope. Si hay más de 3, se muestran 3 y «Ver las N».
6. **Retenidos:** si hay resultados retenidos por este tope, una línea informativa en `--fs-s`: «Hay 15 resultados de CI retenidos por este tope. Ampliar no los reenvía; los que lleguen después, sí.» No hay acción: agruparlos es P3, que queda fuera.
7. **Consecuencias** al pie, en `--fs-s` y `--c-text-2` (no `--fs-xs` gris): «Los pedidos rechazados no se reintentan solos.» · «Una ampliación no se puede restar.»
8. **Botones:** «Cancelar» y «Ampliar +150», o «Ampliar +150 y 1 tarea» si hay casillas marcadas. En el teléfono, el botón principal va fijo al pie de la hoja.

**Teléfono (≤ 600 px).** Va en hoja a pantalla completa, en el mismo orden. «Más gastaron» queda detrás de «Ver tareas ›» y las barras no se muestran: solo los números. Las opciones de «Cuánto sumar», una por renglón, de ≥ 44 px.

**Estados del envío.** Se conservan los de hoy:

- el tope se relee al abrir;
- se envía una sola vez;
- si la respuesta se pierde, se relee y se dice «antes era X, ahora es Y» antes de dejar reintentar.

Con la ampliación en lote, ese mensaje enumera cada tope que cambió.

Al terminar, el toast: «#489: tope 300, quedan 150 pedidos» (y «· #526: tope 80» por cada casilla).

**Palabras (P4 de 7A·12).**

- Detalle agotado: «Agotado: 150 de 150. Los agentes no pueden pedir trabajo ni recibir resultados de CI hasta que amplíes.»
- La fila de «Te esperan» no cambia.

### 4.3 Criterios de aceptación (frontend)

- **e2e (mock): aviso.** Una raíz al 80 %:
  - aparece la fila y cuenta como decisión en la insignia, en Resumen y en el proyecto;
  - «Está bien así» la quita;
  - la franja dice «· 80 %» y tiene `tone-warn`.
- **e2e: agotada con una tarea agotada adentro.**
  - el diálogo muestra el desglose, la casilla de la tarea marcada y el resumen correcto con ×2;
  - un solo envío amplía las dos;
  - desaparecen las dos filas de «Te esperan» y las de Pendientes.
- **e2e: «Otro…».** Fuera de rango deshabilita el botón; 37 da «El tope pasa de 150 a 187».
- **Accesibilidad (`a11y.spec`):** el diálogo abierto en sus dos variantes, con el foco atrapado y Escape para cerrar. El radiogroup, el campo y las casillas tienen nombre.
- **Capturas** del diálogo a 1280 y a 360 (las dos variantes). Visto bueno visual mío sobre el render.
- **Gestos del caso #489** con el diseño: abrir Pendientes, «Ampliar…», ×2, confirmar. Son **4**, contra ≈ 25 de hoy.

---

## 5. I-16 · Balance por objetivo y una línea por objetivo abierto en Resumen (#965)

**Objetivo** = una raíz de tipo épica. El alcance aprobado es un evento, no un campo de la vista: no se usa para decidirlo. Las tareas sueltas sin padre no son objetivos; su detalle no muestra el Balance.

### 5.1 Balance en el detalle del objetivo

Es una fila más de la sección «Datos», debajo de «Pedidos». Es un bloque de texto, no una pantalla ni un gráfico.

```
Balance   Abierta hace 4 d 1 h                       (cerrada: «Se cerró en 6 d 3 h»)
          2,8 M tokens de salida en 358 mensajes     (+ «· sin dato en 12» si tokens.missing > 0)
          24 bugs: 8 correcciones · 16 hallazgos     («Sin bugs» si no hay)
          Tokens: lo que informaron los adaptadores; no es un costo.
```

- **Tiempo:** de `createdAt` a `doneAt`, o a ahora. Con el formato de duración que ya usa Métricas.
- **Tokens:** `tokens.output` del subárbol, que ya viene en `GET /tasks/:id`, con el formato compacto de Métricas. Los mensajes son los que informaron tokens. Si `tokens.missing > 0`, se suma «· sin dato en N», en `--fs-s` y `--c-text-2`, sin esconderlo.
- **Correcciones y hallazgos** (convención O6 de 7A·5):
  - una **corrección** es un bug creado por el **revisor** de la tarea de la que cuelga, **o** por quien controla esa tarea (el coordinador de la raíz o el responsable de una épica o historia que la contiene), según el estado actual del árbol. Hoy el tablero no deja al revisor que no coordina abrir un bug bajo la tarea que revisa, y lo abre quien controla (bug #1097). Si no se contara a quien controla, el Balance diría «0 correcciones» donde hubo varias vueltas. La contracara: un bug que el coordinador abre por su cuenta también cuenta como corrección; se acepta;
  - un **hallazgo** es cualquier otro bug del subárbol.

  Se cuentan sobre el árbol (`GET /tasks/:id/tree`). Si el árbol viene truncado, dice «al menos 24 bugs». Debajo, siempre, en `--fs-s`: «Corrección: un bug que abrió quien revisaba o coordinaba. No ve los cambios pedidos en GitHub.»
- **Nota fija** de tokens: es la de Métricas (`metricsView.ts`), reutilizada y no reescrita.
- **Estados:** mientras se lee el árbol, «Contando bugs…» en esa línea, y el resto ya pintado; si falla, «No se pudieron contar los bugs.»

### 5.2 Resumen: una línea por objetivo abierto

- Es una sección «**Objetivos abiertos**» debajo de las decisiones, con una línea por objetivo no hecho de proyectos vivos. Tope: **5**, ordenadas por la última actividad; con más, «Ver los N objetivos ›» lleva a la lista de proyectos. No es un panel: ni barras, ni gráficos, ni números de tokens.
- La línea: «**Etapa 7** · Shared-Terminal — 12 de 30 hechas · 240 de 300 pedidos · 2 decisiones ›». La cuenta de decisiones es la de I-15, filtrada por ese objetivo, y se omite si es 0. La línea entera es un enlace al detalle del objetivo, y el área táctil mide ≥ 44 px.
- A 360 px, la línea se parte así: el nombre y el proyecto en la primera línea, los números en la segunda. Nada se corta, salvo el nombre, con elipsis, y el nombre completo queda en el nombre accesible.
- Con el presupuesto en aviso o agotado, el número de pedidos va en `tone-warn` y con su palabra: «240 de 300 pedidos (80 %)» o «agotado».
- Sin objetivos abiertos, la sección no se muestra.
- **Datos:** si Resumen no tiene ya una lectura que traiga las raíces abiertas de todos los proyectos con su progreso y su presupuesto, hace falta una lectura nueva, que es backend XS y va por el índice de tareas abiertas. Esa parte la revisa `@architect`. No vale una llamada por proyecto.

### 5.3 Criterios de aceptación

- Prueba unitaria: corrección y hallazgo. Un bug del revisor es corrección; uno de quien controla la tarea, también; uno del asignado que no la controla, o de un tercero, es hallazgo. Un árbol truncado dice «al menos».
- e2e (mock):
  - el detalle de la épica #30 muestra las tres líneas del Balance y la nota;
  - Resumen muestra una línea por objetivo abierto del mock, con el tope de 5 y «Ver los N»;
  - la línea navega al detalle.
- Capturas de Resumen y del detalle a 1280 y a 360, con texto Normal y «Muy grande».
- En ninguna de las dos superficies aparecen las palabras «costo», «gasto» ni signos de moneda.

---

## 6. Qué no está validado

- Safari en un iPhone real: teclado numérico de «Otro…», la hoja del diálogo y la cabecera de Pendientes en dos líneas. Lo cubre una pasada en el teléfono de la persona cuando esté en producción.
- Que el aviso del 80 % llegue a tiempo de noche. Es el riesgo declarado en la ficha, y lo mitiga I-12.

— `@designer` (Shared Terminal)
