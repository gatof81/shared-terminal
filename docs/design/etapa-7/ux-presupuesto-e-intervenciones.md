# Etapa 7 · 7A·12 — Ampliar un presupuesto, avisar antes de que se agote y simplificar las intervenciones

Tarea #862 (historia #802). Origen: el pedido #9336 de la persona, §6 y prioridad 6. Autora: `@designer`. Revisa: `@architect`.

Es diseño, sin código. Parte de `inv-ux-intervenciones-y-desempeno.md` (7A·5) y usa los números de `@qa` de 7A·9 (`inv-presupuestos.md`, PR #1265, y su aviso #9402). Los umbrales no se inventan: el que se usa es el que midió `@qa`, y queda como parámetro.

**Marcas:** **medido** (código, tablero o render, con la fuente) · **cotejado** (coincide con una medición independiente) · **estimado** (sale de una heurística, que se nombra) · **sin medir**.

**Render:** sonda Playwright descartable sobre el mock del e2e (`enableTaskTree`, `TaskDetails`, `Waits`, `Deliveries`), Chromium, **1280×800 y 360×760 táctil**, texto Normal y «Muy grande» (125 %). En el mock, la épica #30 está agotada (150/150), la tarea #32 también (40/40), y un resultado de CI quedó retenido por presupuesto. Capturas en la rama `assets/e7-ux` (carpeta `e7-862/`, enlaces en el PR). No se probó en Safari ni en un teléfono real.

---

## 1. El recorrido actual de un agotamiento

### 1.1 Qué pasa, paso a paso (caso real: #489, Etapa 6)

| Momento | Qué pasa | Qué ve la persona | Marca |
|---|---|---|---|
| 03:56–04:00Z | La épica llega a 150/150 | Nada. **Ningún aviso al llegar a un umbral ni al agotarse**: `push.ts` solo notifica preguntas, interrupciones, objetivos terminados y resultados retenidos (`backend/src/acp/push.ts:1-12`, `:113-143`) | medido |
| 03:48–04:28Z | 15 entregas de checks quedan retenidas por `goal-budget` y 1 por `task-budget` | **Una notificación por cada retenido** («checks del PR #n · retenido: sin presupuesto», `push.ts:47-48`, deduplicada por espera, `:129`): hasta 16 avisos por una sola causa | medido el código; cuántos llegaron al teléfono: **sin medir** |
| 04:00Z | Los pedidos nuevos de los agentes se rechazan con 409 | Nada: el rechazo no se registra (7A·9 §7) | medido |
| 04:19–10:10Z | Los cuatro agentes quedan sin ejecutar | Nada que diga «parado por presupuesto» fuera de la épica | cotejado (7A·2 §1.2) |
| 10:06–10:09Z | La persona amplía **3 veces seguidas** (+100 cada vez; el salto máximo es +100, `taskActions.ts:514-517`) | Tres diálogos | medido (eventos `budget`) |
| después | Los 15 retenidos **no se reentregan** al ampliar («Ampliarlo no reenvía este resultado; lo que se cumpla después sí llega», visto en Pendientes). Cada uno se da por visto aparte: Pendientes no tiene «Dar por vistos» en lote para los retenidos (`acpInbox.ts:1395`, una llamada por espera; el lote existe solo para interrupciones) | 15 filas con «Dar por vista» | medido el código; si se dieron por vistos uno a uno: **sin medir** |

**Costo del caso #489:** 3 ampliaciones × 3 gestos (abrir, elegir, confirmar) + 15 «Dar por vista» + abrir Pendientes ≈ **25 gestos para una sola decisión** («sumar 300»), con **6,1 h** del equipo parado de noche. **Estimado** (conteo por diseño, sobre eventos medidos).

### 1.2 Dónde aparece hoy un agotamiento (render del mock)

| Superficie | Qué dice | Acción | Escritorio / teléfono 360 · 125 % |
|---|---|---|---|
| **«Te esperan»** (Tablero) | «Optimización de CI #30 · se gastaron los 150 pedidos de la épica» y, **en otra fila**, «Dividir la suite… #32 · se gastaron los 40 pedidos de la tarea» | «Ampliar», uno por fila | Se lee bien. En el teléfono, las dos filas quedan debajo de «Ver N más» |
| **Detalle de la épica** | Barra roja llena y «Agotado: 150 de 150. Los pedidos nuevos entre agentes se rechazan.» | «Ampliar» | Correcto |
| **Tarjeta de la épica** | «sin presupuesto» en ámbar | — | Correcto |
| **Pendientes › Retenidos** | Una fila **por resultado**: «checks del PR #416 · fallaron (2 de 5) — No se le entregó a @dev: la tarea #21 no tiene presupuesto.» | «Ampliar presupuesto…» y «Dar por vista» | A 360 px y 125 %, cada retenido ocupa ≈ 250 px de alto: 15 retenidos son ≈ 3.700 px de lista |
| **Diálogo «Ampliar»** | «Usados 150 de 150 pedidos entre agentes (agotado).» · +25 / +50 / +100 · «Suma 100: el tope pasa de 150 a 250; quedan 100 pedidos.» · si además hay una tarea agotada: «#32 tiene además su propio tope agotado: se amplía aparte, en cada tarea.» | Elegir y confirmar | Entra sin scroll a 360 · 125 % |

### 1.3 Problemas demostrados

| # | Problema | Evidencia · confianza |
|---|---|---|
| **B1** | **Ningún aviso antes, y una avalancha después.** Cero señales al llegar a un umbral o al agotarse, y una notificación por cada resultado retenido | `push.ts` (medido). #489: 16 retenidos (medido, 7A·9 §5) |
| **B2** | **El salto máximo obliga a repetir.** 9 de las 9 ampliaciones de épicas de etapa fueron de +100, la opción más grande. #489 necesitó 3 seguidas, y #268 5 en 25 h, dos de ellas al 98 % y al 96 % | medido (eventos `budget`; 7A·9 §1) · alta |
| **B3** | **La decisión se toma a ciegas.** El diálogo no dice en qué se gastó, y lo que dice es inexacto: «pedidos entre agentes», cuando en la Etapa 6 el **36 %** del consumo fueron entregas de checks de CI y otro **34 %**, avisos | medido (`taskActions.ts:579-581`, `taskDetail.ts:808`; composición en 7A·9 §2.2, cotejada con `budget_used`) · alta |
| **B4** | **Una causa, N filas y N gestos.** Los retenidos por el mismo tope se listan y se resuelven de a uno, y ampliar no los resuelve | medido (código y render) · alta |
| **B5** | **Lo que más importa está en el tamaño mínimo y en gris.** «Los pedidos rechazados no se reintentan solos…» y «Una ampliación no se puede restar» van en `--fs-xs` y `--c-muted` (`board.css:1279-1286`); la tarea del diálogo, en `--fs-xs` | medido · alta |
| **B6** | **Dos topes agotados, dos diálogos.** Si se agotan la épica y una tarea, son dos filas de «Te esperan» y dos ampliaciones. El diálogo de la épica lo avisa, pero no lo resuelve | medido (render) · media: pasó una vez en producción (#526 dentro de #489) |

---

## 2. Propuestas

Orden recomendado: **P0 → P3 → P2 → P1 → P4**. P0 y P3 son las de más rendimiento por costo. P1 sola no alcanza: el agotamiento de #489 fue de madrugada.

### P0 · Dimensionar al aprobar (el complemento de 7A·9 P1, en la interfaz)

| | |
|---|---|
| **Problema** | B2: el tope por defecto (150) no alcanza para una etapa |
| **Evidencia** | La regla de `@qa` (`max(150, 20 × tareas iniciales)`, al múltiplo de 50 siguiente) habría evitado 2 de los 2 agotamientos de objetivo y 8 de las 8 ampliaciones. **Estimado**, n = 3 |
| **Solución más simple** | **(a) Cero código:** el coordinador pone el tope sugerido en su pregunta de alcance, como una opción más: «Aprobar con tope 300 (14 tareas × 20) (Recomendado)» / «Aprobar con 150» / «Ajustar». Al recibir la respuesta, se lo deja dicho a la persona en el mensaje de cierre: «Ampliá a 300 desde la épica». **(b) Interfaz, chico:** el diálogo «Ampliar» de una raíz con el alcance aprobado y un tope por debajo de la regla muestra una opción **«Sugerido: 300»** arriba de todo. El cálculo se hace en el cliente sobre el árbol que ya está leído, y la regla es un parámetro |
| **Tope de tarea** | Lo mismo para el tope propio de una tarea: el 40 por defecto solo lo pasaron un release (#150) y un frontend con capturas (#526, 46 usados). `@qa` sugiere empezar en **80** las tareas de frontend con líneas de base visuales (7A·9 §3.2, **estimado**, n = 2). En la interfaz: «Sugerido: 80» en el diálogo de una tarea de ese tipo, con el mismo criterio de la raíz |
| **Alternativas** | Que el backend fije el tope al aprobar: decide por la persona, **descartada** (7A·9 §3.3 C) |
| **Riesgos** | Más margen para una cadena descontrolada. Lo acotan el tope de tarea, la guarda de bucle y el tope diario de continuaciones |
| **Métrica de éxito** | Agotamientos y ampliaciones por etapa (hoy: 1–2 y 3–5) |
| **Toca** | (a) instrucciones (`coordinar`); (b) frontend (`openBudget`) |

### P1 · Aviso preventivo: una fila, una vez, solo para la raíz

| | |
|---|---|
| **Problema** | B1 |
| **Evidencia** | #489 pasó el 75 % 2,5 h antes de agotarse y el 90 % 44 min antes (medido, 7A·9 §5). Media: un solo caso |
| **Solución más simple** | Cuando una **raíz** cruza el umbral **U** (parámetro; `@qa` propone **80 %**): <br>• **Pendientes › Requiere tu decisión:** una fila por raíz, **una sola vez por cruce**. Sale cuando se amplía o cuando la persona la da por vista; si se da por vista, el próximo aviso es el agotamiento. <br>• **Una push**, la de esa fila (no otra por cada pedido). <br>• **Tablero y detalle:** la franja «240/300 pedidos» y la barra pasan a `tone-warn` desde U. Lo mismo para el tope de una tarea, pero **sin fila ni push**: un tope de tarea agotado es raro (2 casos) y ya aparece en «Te esperan». <br>• **El coordinador** lo ve en `st status` (7A·9). |
| **Texto** | Fila: «**Etapa 6** usó **240 de 300** pedidos (80 %).» Segunda línea, en `--fs-s`: «Cuando se agote, los agentes no pueden pedir trabajo ni recibir resultados de CI.» Acciones: **«Ampliar…»** (principal) y «Está bien así». Push: «Etapa 6 · 240 de 300 pedidos (80 %)» |
| **Decisión ofrecida** | Ampliar ahora (el mismo diálogo de P2) o dejarlo. Nada más. |
| **Alternativas** | (i) Avisar también al 90 %: duplica la señal; mejor uno solo y el agotamiento. (ii) Una hora estimada de agotamiento («se agota en ≈ 1 h»): necesita el ritmo del backend, y un ritmo de madrugada mal calculado engaña. Queda para después, si el aviso solo no alcanza. (iii) Avisar solo al coordinador: no puede ampliar |
| **Riesgos** | Ruido, si los topes siguen chicos (por eso P0 va primero). Y la noche: un aviso que llega a las 03:00 no evita nada. Mitiga P0 |
| **Métrica de éxito** | Ampliaciones hechas antes del 100 % ÷ ampliaciones totales; horas paradas por presupuesto por etapa (hoy 6,1 h en la 6) |
| **Toca** | Backend S: el cruce del umbral, como un evento de la raíz que Pendientes y `push.ts` ya saben leer. Frontend S: la fila y el tono. Textos |

### P2 · El diálogo «Ampliar»: en qué se gastó, saltos proporcionales y uno solo para todo lo agotado

| | |
|---|---|
| **Problema** | B2, B3, B5, B6 |
| **Evidencia** | ver §1.3 |
| **Solución más simple** | Mismo diálogo (CMP-16), cuatro cambios: <br>1. **«En qué se gastó»**, cuatro filas: **Trabajo pedido** (pedidos entre agentes), **Coordinación** (avisos), **Esperas y CI** (entregas de esperas y continuaciones) y **Cancelados sin correr**. Debajo, fija: «Los reintentos no cuentan.» Y las 3 tareas que más gastaron, con enlace. <br>2. **Saltos proporcionales al tope:** **+50 %**, **×2** y **«Otro…»** (un campo numérico), más «Sugerido» si aplica (P0). Para 150: +75, +150 y otro. Siempre un número: no hay «sin tope». <br>3. **Una sola decisión para todo lo agotado:** si además hay tareas agotadas dentro de la raíz, el diálogo las lista con una casilla marcada por defecto: «☑ #32 Dividir la suite e2e (40/40) → +40». Se amplían en el mismo envío. <br>4. **Legibilidad:** los números a `--fs-m` y en negrita; las consecuencias («los pedidos rechazados no se reintentan solos», «una ampliación no se puede restar») a `--fs-s` y en `--c-text-2`, no en `--fs-xs` gris. En el teléfono, hoja a pantalla completa (≤ 600 px, DEC-32) |
| **Alternativas** | (i) Mostrar el desglose solo en el detalle de la épica: la decisión se toma en el diálogo, y ahí es donde hace falta. (ii) Un gráfico por día: es un panel, y no cambia la decisión. (iii) Un salto fijo más grande (+250): sigue sin escalar con el tope |
| **Riesgos** | Que el desglose se lea como un juicio («se gastó mal en CI»). El texto es descriptivo y no hay colores de alarma por categoría. «Otro…» con un número enorme: el resumen «el tope pasa de X a Y» ya lo deja ver antes de confirmar |
| **Métrica de éxito** | Ampliaciones por agotamiento (hoy 3 en #489; meta: 1) y gestos por agotamiento (§3) |
| **Toca** | Backend S: un desglose por raíz (y por tarea) que clasifique lo que ya cuenta el trigger. La misma clasificación que el guion `budget.cjs` de 7A·9, cotejada con `budget_used`. Puede ir en `GET /tasks/:id` para las raíces. Frontend S: el diálogo. Ampliar varios topes en un envío: una lista en `POST /tasks/:id/budget` (S) o N llamadas desde el cliente (sin backend, pero no atómico) |

**Boceto (escritorio):**

```
Ampliar el presupuesto de «Etapa 6»                                       ×
#489 · agotado desde las 04:00 (hace 6 h)

Usados 150 de 150 pedidos
En qué se gastó
  Trabajo pedido                33   ██░░░░░░
  Coordinación (avisos)         52   ████░░░░
  Esperas y CI                  65   █████░░░
  Cancelados sin correr          0
  Los reintentos no cuentan.  Más gastaron: #526 (46) · #527 (38) · #520 (21) ›

Cuánto sumar
  ( ) +75  (+50 %)     (•) +150  (×2)     ( ) Otro… [    ]     ( ) Sugerido: 300
  El tope pasa de 150 a 300; quedan 150.

  ☑ #526 Frontend de continuidad · su tope propio también está agotado (40/40) → +40

  Hay 15 resultados de CI retenidos por este tope. Al ampliar se dan por vistos;
  los próximos resultados llegan solos.

Los pedidos rechazados no se reintentan solos.   Una ampliación no se puede restar.
                                                     [Cancelar]  [Ampliar +150]
```

**Teléfono (360 px):** el mismo orden en una hoja a pantalla completa. «Más gastaron» queda detrás de un «Ver tareas ›», y las barras se reemplazan por los números solos: en 360 px, una barra de ≈ 60 px no agrega nada. El botón principal va fijo al pie, como en Plantillas.

Los números del boceto son de la Etapa 6, sobre su tope de 150 (aproximados a partir de 7A·9 §2.2, **estimado**). Es una ilustración, no un dato.

### P3 · Retenidos por una misma causa: una fila, un gesto

| | |
|---|---|
| **Problema** | B4 (y B1, la avalancha) |
| **Evidencia** | #489: 16 retenidos por presupuesto, todos `pr-checks` (medido, 7A·9 §1.2). Un «Dar por vista» por cada uno, y ampliar no los resuelve |
| **Solución más simple** | En Pendientes, los retenidos con el **mismo motivo y la misma raíz** (`goal-budget`) o la misma tarea (`task-budget`) se muestran en **una fila**: «**Etapa 6 sin presupuesto** · 15 resultados retenidos: checks de los PR #1213, #1216 y otros 4 ›». Acciones: **«Ampliar…»** (abre P2 y, al confirmar, da por vistos esos retenidos en el mismo paso) y «Dar por vistos (15)». El detalle uno por uno queda detrás de «›». **Push:** una por causa (la primera retenida de esa raíz mientras siga agotada); las siguientes suman a la fila sin notificar |
| **Alternativas** | (i) **Reentregar al ampliar el último resultado de cada PR** y dar por vistos los anteriores: le devuelve al agente el dato vigente. Es una decisión de backend con riesgo de despertar a varios agentes juntos; queda **a decidir con @architect y @developer**, no se recomienda en esta etapa. (ii) Reentregarlos todos: 15 turnos sobre resultados viejos, **descartada** |
| **Riesgos** | Ocultar un retenido distinto dentro del grupo. Se agrupa solo por motivo + raíz o tarea, y los demás motivos (`loop`, `no-recipient`, el tope diario) siguen de a uno |
| **Métrica de éxito** | Gestos de la persona por agotamiento; notificaciones por agotamiento (hoy hasta 16; meta: 1 o 2, contando el aviso de P1) |
| **Toca** | Frontend S: el agrupado (los datos ya traen `heldReason` y `taskId`; la raíz sale del árbol). Backend XS: el «dar por vistos» en lote, o N llamadas desde el cliente. `push.ts` XS: deduplicar por (raíz, motivo) mientras siga agotada |

### P4 · Palabras exactas

| Hoy | Propuesta | Por qué |
|---|---|---|
| «Usados 150 de 150 pedidos entre agentes» | «Usados 150 de 150 pedidos» + el desglose de P2 | El 36 % de la Etapa 6 no fueron pedidos entre agentes sino entregas de CI (B3) |
| «Agotado: 150 de 150. Los pedidos nuevos entre agentes se rechazan.» | «Agotado: 150 de 150. Los agentes no pueden pedir trabajo ni recibir resultados de CI hasta que amplíes.» | Dice qué se para de verdad: las entregas también se retienen |
| «se gastaron los 150 pedidos de la épica» («Te esperan») | sin cambio | Es claro |

**Toca:** textos (`taskActions.ts`, `taskDetail.ts`). **Riesgo:** ninguno. **Métrica:** —.

---

## 3. Simplificación de intervenciones: las tres que más se repiten

Frecuencias del inventario de 7A·5 (§1.1) y de 7A·9, todas **medidas** en el tablero o en los issues.

| # | Intervención | Cuántas veces | Hoy | Propuesta | Después | Aprobación que se conserva |
|---|---|---|---|---|---|---|
| **S1** | **Dar por vistos retenidos de a uno** | 16 por presupuesto en la Etapa 6 (15 en una sola noche) | 1 gesto cada uno, más abrir Pendientes | **P3:** una fila por causa, que se resuelve con el mismo «Ampliar» | 1 fila, 0 gestos extra si se amplía | Ninguna en juego: es trámite |
| **S2** | **Ampliar presupuesto** | 19 ampliaciones en 14 sentadas; 9 de 9 en épicas de etapa con el salto máximo | 3 gestos × N ampliaciones, más un diálogo por cada tope agotado | **P0** (dimensionar al aprobar) + **P2** (×2, «Otro…», un envío para todos los topes) | Etapas: 0–1 ampliaciones, de 4 gestos | Intacta: solo la persona amplía, siempre con un número |
| **S3** | **GO de deploy con trámite alrededor** | R42: 3 tareas de aprobación para un GO; R43: 1. ≥ 5 pasos por release (#544, #617) | Aprobar una tarea **y además** escribir «OK rNN-sha» en el chat de `@qa`, más pausar y relevar | **Una sola tarea de aprobación por release**, reutilizada si st-ops emite un pedido nuevo, con el código en el título («Aprobá R43 · OK r43-77258a6»). **A decidir por la persona:** que el evento `approved` de esa tarea **sea** el OK, en vez de un mensaje aparte | 1 gesto («Aprobar»), con el código a la vista | **Intacta:** el OK sigue siendo de la persona, explícito, con el sha a la vista y registrado como evento. Lo único que se quita es duplicarlo en un mensaje. La pausa y la revisión del backup quedan en 7P |

**Gestos por agotamiento, caso #489** (estimado por diseño): hoy ≈ 25 → con P0 + P2 + P3, **4** (abrir Pendientes, «Ampliar…» en la fila de la causa, elegir ×2, confirmar), o **0** si P0 dimensionó bien.

**Fuera de este documento:** los relevos a operación (24 % de los mensajes de la persona en la 5.5) son de 7P y del kit. La interfaz no los resuelve.

---

## 4. Requisitos de diseño para la implementación

- **Legibilidad:** nada nuevo por debajo de `--fs-s` en el diálogo ni en la fila de Pendientes; los números en `--fs-m`; contraste ≥ 4,5:1 (A11Y-1); el estado nunca solo por color (COL-3). En la sonda, todo el texto medido dio ≥ 4,5:1.
- **Teléfono:** hoja a pantalla completa ≤ 600 px; áreas ≥ 44 px; «Otro…» con `inputmode="numeric"` y 16 px (sin zoom en iOS: **sin validar en Safari real**).
- **Un número para todo:** el umbral U, la regla del sugerido y los saltos son parámetros con un solo origen (backend o una constante compartida). Ninguna superficie calcula la suya (riesgo de «dos verdades», 7A·5 P4).
- **Contadores:** la fila del aviso (P1) es una decisión: cuenta en el encabezado. La fila agrupada de retenidos (P3) cuenta **1** por causa, no 15.
- **Invariantes:** `textContent`; el diálogo no toca el terminal (INV-1).

## 5. Sin medir

| Qué | Qué haría falta |
|---|---|
| Cuántas notificaciones de retenidos llegaron de verdad al teléfono la noche de #489 | El registro de envíos push (no se guarda) |
| Si la persona dio por vistos los 15 retenidos uno por uno | `external_waits.reviewed_at` de esas filas (entra en U3 del OPS-REQUEST E7-U de 7A·5) |
| Pedidos rechazados con 409 por presupuesto | Un contador (7A·9 §7) |
| Qué reanudó a los agentes a las 10:10, 4 min después de ampliar | Cotejarlo con `@developer`: si fue una continuación o un despacho del coordinador. Define si P3 (i) hace falta |
| Safari en iPhone (teclado numérico, hoja) | Una pasada en el teléfono de la persona cuando haya prototipo |

— `@designer` (Shared Terminal)
