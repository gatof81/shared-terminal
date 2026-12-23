# Etapa 7 · 7A·5 — Intervenciones humanas y lectura del desempeño en la interfaz

Tarea #808 (historia #802, épica #801, coordinación en el issue #1246). Autora: `@designer`. Revisa: `@architect`.

Es investigación. No cambia el producto ni propone maquetas finales: los bocetos de §4 son de baja fidelidad.

## 0. Método y confiabilidad de las fuentes

| Fuente | Qué se leyó | Cómo | Confiabilidad |
|---|---|---|---|
| **Código** | `frontend/src` y `backend/src` en `dab4c5e7` | lectura; cada dato lleva `archivo:línea` | **V** (verificado) |
| **Tablero** | las 420 tareas del proyecto (#4–#812) con sus eventos | `GET /api/acp/tasks/<id>` con mi token, 2026-12-18 ≈21:50Z (script en §7, S3). `st task show` no sirve para contar: recorta el historial a 10 eventos (#791) | **V** para lo que el tablero registra. Lo que no deja evento (una respuesta en el chat, un toque en Pendientes) no está |
| **Issues** | #1067 (5.5), #1180 (6), #1246 (7) | `gh issue view --comments`: encabezados `OPS-REQUEST` / `OPS-RESULT` | **V** el conteo de encabezados; el relevo a mano se deduce de la regla «lo releva la persona», escrita en cada pedido |
| **Mediciones ya publicadas** | línea base de la 5.5 (`docs/design/etapa-6/inv-operacion-y-linea-base.md` §B3) y piloto de la Etapa 6 (#1180, c.7853429137 y siguientes) | se citan, no se repiten | las de `@qa`: **V** o **E**, según lo indica cada una |
| **Render** | Resumen, Métricas, Tablero, detalle de la tarea #21 y Pendientes | sonda Playwright descartable sobre el mock del e2e (`enableTaskTree`, `TaskDetails`, `Waits`, `Deliveries`, `Continuity`, una pregunta y una interrupción). **1280×800 y 360×760** (táctil), texto **Normal y «Muy grande» (125 %)**, Chromium. Mide el tamaño y el contraste de cada nodo de texto visible | **V** para el mock. **No** son datos de producción: Métricas y Pendientes son solo de la persona (`owner-only`, 403 con mi token) |
| **No inspeccionado** | WebKit, Safari real, un teléfono real, la Métricas de producción | — | sin medir (§6) |

Capturas, sonda y salida: rama huérfana `assets/e7-ux` (enlaces en el PR). Ningún dato de otros proyectos: todo lo de arriba se filtró por el proyecto Shared-Terminal, y el tablero leído tiene un solo proyecto.

---

## 1. Qué existe hoy (hechos medidos)

### 1.1 Inventario de lo que le pide algo a la persona

«Pasos» = toques o mensajes de la persona desde que ve el aviso hasta que el sistema sigue, contados en el código. «Decisión» = solo ella puede elegir. «Trámite» = confirma algo que ya está decidido o que el sistema podría saber.

| # | Intervención | Dónde aparece | Pasos | Cuántas (medido) | ¿Decisión o trámite? |
|---|---|---|---|---|---|
| I1 | **Pregunta de un agente** (`AskUserQuestion`) | Pendientes › Requiere tu decisión (tarjeta con respuesta en el lugar), hilo, «Te esperan» si es de una tarea, contador del encabezado | 3: abrir Pendientes, elegir y enviar | **Sin medir** en producción: `agent_questions` es solo de la persona (OPS-REQUEST E7-U, U1) | Decisión |
| I2 | **Aprobación del alcance** | No tiene superficie propia: es una pregunta (I1) o un mensaje de la persona, y el coordinador lo registra con `st task scope-approved` (ACP_AGENTS.md:859) | 1 mensaje (más leer el plan) | **13** eventos `scope-approved` desde el 27-11; 12 de ellos por mensaje y 1 por pregunta (#9). Uno por etapa o ciclo: #40, #74, #102, #114, #140, #192, #196, #199, #489, #574 y #802/#803 (el mismo mensaje, #9028) | Decisión |
| I3 | **GO de deploy** (`OK rNN-<sha>`) | Una tarea «Aprobación del deploy» en revisión sin revisor (Te esperan › Aprobar, Pendientes, pastilla del Tablero) **y** un mensaje en el chat de `@qa` | **≥ 5** por release, según la descripción de #544 y #617: pausar a los agentes de todos los proyectos → escribir «agentes en pausa, retomá» → escribir «OK rNN-sha» → relevar la revisión del backup a operación y confirmarla → aprobar la tarea | R42: **3 tareas de aprobación** (#542, #543, #544), una por cada pedido nuevo de st-ops. R43: 1 (#617). Las 4 son **todas** las aprobaciones de la persona en el tablero (`approved` con actor `owner`). Entre «en revisión» y «aprobada»: 3, 3, 77 y 76 min | 1 decisión («OK»); el resto es trámite |
| I4 | **Relevos a operación** (Claude A no es un agente ACP) | Un comentario `OPS-REQUEST` en el issue, que la persona copia a mano | 2: copiar el pedido a A y avisar el resultado (lo segundo ya lo cubre `st wait comment`) | **19** OPS-REQUEST en #1067 (5.5) y **6** en #1180 (6), más 2 pedidos de revisión del backup (R42 y R43). En la 5.5, 21 de los 86 mensajes de la persona (24 %) fueron relevos y otros 5 (6 %) preguntaban «¿cómo se lo pido a A?» (inv-operacion §B3, **E** por clasificación manual) | Trámite (excepto el GO, I3) |
| I5 | **Interrupción a revisar** | Pendientes › Interrupciones: «Revisar», «Dar por revisada» (un toque si hay informe) y «Dar por revisadas…» en lote; «Te esperan» › Revisar | 1–3 | **Sin medir** (U2) | La mayoría es trámite: con un informe del agente, ver y seguir |
| I6 | **Tarea en revisión sin revisor** | «Te esperan» › Aprobar (1 toque); Pendientes la cuenta y enlaza al Tablero (2 toques); pastilla del Tablero en el rail | 1–2 | Son las mismas 4 de I3: fuera del deploy, ninguna desde el 27-11 | Depende de la tarea |
| I7 | **Presupuesto agotado o por ampliar** | «Te esperan» › Ampliar (diálogo: elegir +N y confirmar); el pedido retenido en Pendientes («no tiene presupuesto») | 3 por ampliación | **19** ampliaciones de la persona en 14 sentadas. 6 agotamientos: **37, 68, 79, 138, 366 y 631 min** retenidos hasta la ampliación. Los saltos son fijos: +25/50/100 por objetivo, +10/20/40 por tarea (`taskActions.ts:514-517`). **#489: 3 ampliaciones de +100 en 3 min** (150 → 450). **#268: 5 de +100 en 25 h** (150 → 650) | Decisión, salvo el tope de los saltos, que la multiplica |
| I8 | **Continuación retenida** | Pendientes › Retenidos: «Dar por vista» (`acpInbox.ts:1417`; adenda 1 §1.4 de #1180: sin «pedírselo igual») | 1 | En «observando» no se entregó ninguna (#1180 c.7853429137). «Activa» empezó el 2026-12-18 ≈21:40Z: **sin medir** | Trámite: la acción es solo «visto» |
| I9 | **Modo de continuidad** | Ajustes del proyecto › Automatización | 3 | 1 cambio («activa», #9012) | Decisión |
| I10 | **Consultas de estado** (no las pide el sistema: las hace la persona) | Chat | 1 mensaje, más la respuesta | 5.5: **24 de 86 (28 %)**, y 4 de ellas funcionaron como re-despacho (inv-operacion §B3, **E**) | Síntoma: la interfaz no contestó la pregunta |

### 1.2 Qué pregunta contesta cada superficie

**Sí** = la contesta · **½** = a medias · **No** = ninguna superficie lo dice.

| Pregunta de la persona | Métricas | Resumen | Tablero / detalle | Pendientes | Veredicto |
|---|---|---|---|---|---|
| **¿Este agente rinde?** | Por agente y período: mensajes terminados, con error (+ interrumpidos), espera en cola y duración (p50 y máx.), tiempo trabajando y tokens (`metricsView.ts:105-113`; ACP_AGENTS.md:217-230) | La palabra de ahora (STA-14) y «N de M a la vez» | — | — | **½**: cuenta **mensajes**, no resultados (tareas cerradas, PRs, correcciones). Un agente que necesita 40 mensajes para una tarea se ve más «productivo» que uno que la resuelve en 5 |
| **¿Qué costó este objetivo y valió?** | No filtra por objetivo, solo por proyecto | — | La franja de la épica dice «297/450 pedidos». La API ya devuelve los **tokens del subárbol** (`GET /tasks/:id` → `tokens`, ACP_AGENTS.md:851), pero la interfaz no los muestra (`grep tokens frontend/src/task*.ts`: 0). Las fechas de creación y cierre están, pero nada calcula la duración | — | **½** el costo (solo pedidos); **No** el valor |
| **¿Quién está parado y por qué?** | — | La palabra (STA-14) | «Ahora» dice «No sigue sola: …» con un motivo por código (`continuationModel.ts:220-280`) | Lo retenido, con su motivo | **Sí** desde la Etapa 6. Falta **desde cuándo** está parado |
| **¿Qué se rehízo?** | «Con error / interrumpidos» por mensaje | — | 🐞 N **abiertos** por épica. Los cerrados, las reaperturas y los cambios pedidos en un PR no se ven | — | **No** (ver P6) |
| **¿Cuánto me pidieron a mí?** | — | «N decisiones te esperan» (solo lo abierto) | «Te esperan» (solo lo abierto) | Lo abierto | **No**: nada cuenta lo ya resuelto ni cuánto tardó |

### 1.3 Legibilidad medida (sonda, mock)

| Pantalla | Texto en el tamaño mínimo (13 px; 16,25 px en «Muy grande») | Contraste < 4,5:1 |
|---|---|---|
| Resumen | 3 de 26 (12 %) | 0 |
| Métricas (1280) | 33 de 55 (**60 %**) | 0 |
| Tablero (1280 / 360) | 130 de 240 (54 %) / 170 de 277 (61 %) | 0 |
| Detalle de tarea (1280 / 360) | 201 de 340 (59 %) / 55 de 67 (**82 %**) | 0 |
| Pendientes | 39 de 80 (49 %) | 0 |

El único valor bajo (2,01) es el enlace «Ir al tablero», que está recortado y es invisible (`base.css:158`): falso positivo. «Muy grande» sube el mínimo a 16,25 px sin cambiar la proporción.

---

## 2. Confiabilidad y límites de cada dato

| Dato | Confiabilidad | Límite |
|---|---|---|
| 13 aprobaciones de alcance, 4 aprobaciones de la persona, 19 ampliaciones y 6 agotamientos | **V**: eventos del tablero | Solo lo que deja un evento. Una aprobación que el coordinador no registró no está |
| Minutos de retención por presupuesto | **V** como intervalo agotado → ampliado | No dice si había trabajo esperando todo ese tiempo, ni si la persona vio el aviso |
| Pasos por intervención | **V** contados en el código y en las descripciones de #544/#617 | Pasos del diseño, no tiempo real de la persona |
| OPS-REQUEST por etapa | **V** los encabezados | Cada pedido puede haber tenido varios ida y vuelta; el número es un piso |
| % de relevos y de consultas de estado | **E** (clasificación manual de `@qa`, solo la 5.5) | La Etapa 6 no tiene esa clasificación; la puede rehacer 7A·1 |
| Proporción de texto en tamaño mínimo | **V** en el mock | Con datos reales cambia la proporción (más filas, más texto gris), no el tamaño |
| Lo de producción en Métricas y Pendientes | **sin medir** | `owner-only` (403 con mi token) |

---

## 3. Problemas demostrados

| # | Problema | Evidencia | Consecuencia |
|---|---|---|---|
| **P1** | **Una intervención de la persona no queda registrada como tal.** Para contarlas, `@qa` clasificó a mano 86 mensajes (inv-operacion §B3), y acá hizo falta recorrer 420 tareas por la API | No existe ningún contador; Pendientes y «Te esperan» muestran solo lo abierto (`api.ts:2402-2432`) | La dimensión «intervenciones humanas» de la etapa no tiene línea base automática |
| **P2** | **Un GO de deploy cuesta ≥ 5 pasos y hasta 3 tareas de aprobación por release.** Hay una sola decisión | I3: #542/#543/#544 para R42, una por pedido de st-ops. Su descripción lista los pasos | Tres aprobaciones para una misma decisión entrenan a aprobar sin leer. La pausa de todos los proyectos la cubre 6/7P (puerta BUSY); acá solo cuenta la parte de la interfaz |
| **P3** | **Ampliar el presupuesto obliga a repetir el gesto, y un agotamiento retiene trabajo durante horas** | I7: +100 tres veces en 3 min (#489) y cinco veces en 25 h (#268). Retenciones de 37 min a 10,5 h; mediana ≈ 1 h 48 min (6 casos) | Son clics de trámite sobre una decisión ya tomada. Las retenciones largas coinciden con la noche (#199: 01:53 → 12:24Z) |
| **P4** | **Cuatro contadores de «lo que te espera» con cuatro definiciones, y Resumen llama «decisiones» a lo que solo se da por visto** | Mismo estado del mock: encabezado y Resumen **8**, «Te esperan» **5**, pastilla del proyecto **3**, pastilla del Tablero **1**. Definiciones: `acpInbox.ts:591` (preguntas + interrupciones + tareas + retenidos), `projectSignals.ts:26-31` (sin retenidos), `taskModel.ts:702-722` (con presupuesto, sin retenidos), `projectRail.ts:830` (solo aprobaciones). Resumen: «8 decisiones te esperan» (`overviewView.ts:457`), con 5 retenidos cuya única acción es «Dar por vista» | Con la continuidad activa, los retenidos (I8) pueden crecer, inflar el «decisiones» del encabezado y diluir la señal que hoy es urgente |
| **P5** | **Métricas mide mensajes por agente; el costo por objetivo existe en la API pero no se muestra** | `metricsView.ts` no tiene vista por objetivo; `tokens` del subárbol en `GET /tasks/:id` sin uso en el frontend. Ejemplo real: la Etapa 6 (#489) va por 297 pedidos y 2,8 M tokens de salida en 358 mensajes, y la interfaz solo dice «297/450 pedidos» | «¿Qué costó la Etapa 6?» hoy se responde con un script o preguntándole a un agente |
| **P6** | **Las correcciones no se distinguen de los hallazgos** | De los 24 bugs de la Etapa 6, 13 cuelgan de una tarea. Los 8 de mi revisión de PRs (#528–#535) se abrieron con su tarea **en progreso**, porque la revisión fue en GitHub, no en el tablero; solo 2 (#519, #538) son posteriores al paso a revisión. El tablero muestra 🐞 abiertos, sin distinguir una corrección de un hallazgo de auditoría (5.5: 62 bugs, casi todos de auditoría) | «¿Qué se rehízo?» no tiene respuesta en la app |
| **P7** | **Lo que califica un número está en el tamaño mínimo y en gris** | §1.3: la mitad o más del texto de Métricas, Tablero y detalle va a 13 px. «máx.», «pocos datos», «2 interrumpidos», «en 180 de 186 mensajes» y «sin dato» van en `--fs-xs` gris (captura de Métricas a 1280). A 360 px y 125 %, la cabecera de grupo de Pendientes recorta proyecto **y** tema («Plataform… › Archivo · …»), y Resumen parte «8 decisiones te esperan» en 3 líneas | Para una persona con presbicia, lo que hace confiable un número (cuántas muestras tiene, si está completo) es lo más difícil de leer |
| **P8** | **El 28 % de los mensajes de la persona fueron para preguntar el estado** | inv-operacion §B3 (**E**). Resumen muestra agentes, no objetivos: no dice, por ejemplo, «Etapa 7: 0 de 9 hechas, 1 en curso, último movimiento hace 2 h» | Cada consulta cuesta un mensaje de la persona y un turno de un agente |

---

## 4. Oportunidades y la solución más simple para cada una

| # | Para | Solución más simple | Datos | Costo | Riesgo |
|---|---|---|---|---|---|
| **O1** | P4 | **Una definición y dos palabras.** El encabezado, Resumen y la pastilla del proyecto cuentan lo mismo: lo que necesita una **decisión** (preguntas, aprobaciones, interrupciones sin informe, presupuesto agotado). Lo que solo se da por visto (retenidos, interrupciones con informe) se cuenta aparte: «8 decisiones» pasa a ser «3 decisiones · 5 para ver». «Te esperan» usa la misma regla | Todo existe (`/inbox`) | Bajo: frontend, un helper compartido y sus tests | Bajo. Cambia un número que la persona ya conoce: se avisa una vez en el changelog |
| **O2** | P3 | **«Otro…» en Ampliar**: un campo numérico junto a los saltos fijos (CMP-16), con el mismo resumen «el tope pasa de X a Y» | Ninguno nuevo | Bajo: un input en `openBudget` | Bajo: decide la persona y el resumen ya muestra el resultado |
| **O3** | P2 | **Una sola tarea de aprobación por release, reutilizada para cada pedido nuevo de st-ops**, con la decisión en la primera línea («Aprobá R43: OK r43-77258a6») y los pasos de trámite después | Ninguno | Cero código: una regla de `@qa` y del coordinador (PROTOCOL / `coordinar`) | Bajo. La pausa y la revisión del backup siguen en 7P |
| **O4** | P1 | **Una línea de intervenciones en Métricas**, por proyecto y período: «Te pidieron: 12 respuestas · 4 aprobaciones · 3 ampliaciones · 9 revisiones · respondiste en una mediana de 18 min» | `agent_questions` (created/answered), `agent_messages.reviewed_at`, `external_waits.reviewed_at`, eventos `budget`/`approved` con actor `owner` | Medio: un bloque en `/metrics` (backend, solo la persona) y una línea en la vista | Bajo. **Depende de 7A·1**: que el marco de evaluación la confirme como métrica |
| **O5** | P5 | **«Balance» en el detalle de un objetivo** (épica o raíz), en Datos: pedidos, tokens de salida, días abierta y bugs. Sin dinero (no se guarda, ACP_AGENTS.md:215) | Ya está en `GET /tasks/:id` (`tokens`, `budget`, `createdAt`, `doneAt`) | Bajo: solo frontend | Medio: que los tokens se lean como dinero. Se reutiliza la nota de Métricas (`metricsView.ts:44`) |
| **O6** | P6 | **Convención + conteo derivado:** una corrección es un bug cuyo autor es el **revisor** de la tarea de la que cuelga. El Balance (O5) dice «8 correcciones · 16 hallazgos» | `createdBy` y `reviewer`, que ya existen | Cero código para la convención (coordinar). Bajo para el conteo | La regla no ve los cambios pedidos en GitHub que no terminaron en un bug. Se declara así |
| **O7** | P7 | **Los calificadores de un número suben a `--fs-s`** en Métricas y en el detalle. En el teléfono, la cabecera de grupo de Pendientes pasa a **dos líneas** (proyecto / tema) en vez de recortar las dos | — | Bajo: CSS | Bajo: verificarlo a 360 px y 125 % (RSP-3/RSP-4) y regenerar baselines |
| **O8** | P8 | **Una línea por objetivo abierto en Resumen**, debajo del proyecto: «Etapa 7 · 0/9 hechas · 1 en curso · último movimiento hace 2 h · 1 te espera» | `progress` y `updatedAt` del árbol (existen) | Medio: frontend y una lectura por proyecto | Que Resumen se convierta en un panel: como máximo, los objetivos **abiertos** y una línea cada uno |

### 4.1 Las cinco dimensiones, con lo mínimo

| Dimensión | Dato mínimo | ¿Existe? | Dónde se leería |
|---|---|---|---|
| Calidad | correcciones (O6) e interrumpidos | interrumpidos sí; correcciones con la convención | Balance del objetivo (O5) |
| Tiempo | días abierto el objetivo; espera en cola (p50) | sí, sin mostrar / sí (Métricas) | Balance / Métricas |
| Correcciones | igual que calidad | ídem | Balance |
| Intervenciones humanas | cuántas, por tipo, y cuánto tardó la persona | datos sí, conteo no (P1) | Métricas (O4) |
| Recursos | pedidos y tokens por objetivo; CPU, RAM y disco → 7A·4 | sí, sin mostrar | Balance |

### 4.2 Bocetos de baja fidelidad

Balance en el detalle de un objetivo (O5 + O6), dentro de Datos. Es un bloque y no una pantalla nueva:

```
DATOS
Coordina      @architect
Pedidos       297 de 450 · Ampliar
Balance       4 d 1 h abierta · 2,8 M tokens de salida en 358 mensajes
              24 bugs: 8 correcciones · 16 hallazgos
              Tokens: lo que informaron los adaptadores; no es un costo.
```

Encabezado y Resumen (O1):

```
[ 3 decisiones te esperan · 5 para ver ]                 Abrir Pendientes ›
```

Métricas, debajo del gráfico (O4); una línea, no una tabla:

```
Te pidieron en 7 días: 12 respuestas · 4 aprobaciones · 3 ampliaciones · 9 revisiones
Respondiste en una mediana de 18 min (máx. 10 h 31 min)
```

---

## 5. Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Una página «Desempeño» o un panel de control con gráficos por agente | Duplica Métricas, y la regla de la etapa lo descarta. Todo lo necesario entra en Métricas, Resumen y el detalle del objetivo |
| Puntaje o ranking de agentes | Mezcla dimensiones que no se comparan entre sí (un revisor y un implementador) e invita a optimizar el número |
| Costo en dinero | No se guarda (ACP_AGENTS.md:215: ni `cost` ni límites de suscripción). Estimarlo sería inventar |
| Métricas en vivo o un medidor de tokens en el hilo | DEC-30: Métricas se lee a pedido. En el hilo es ruido para la conversación, que es lo prioritario |
| Notificar cada intervención resuelta | Es lo contrario de reducirlas. El conteo (O4) alcanza |
| Unificar Pendientes y «Te esperan» en una sola lista | Cumplen funciones distintas: todos los proyectos frente al tablero de uno. Con O1 dicen lo mismo con la misma regla, que es lo que falla hoy |
| Preguntarle a la persona «¿valió?» al cerrar cada objetivo | Agrega una intervención (lo contrario de la etapa). Si 7A·6 lo necesita, mejor una revisión por etapa, que ya existe (el informe de cierre) |

---

## 6. Sin medir / qué falta

| Qué | Por qué no se midió | Qué haría falta |
|---|---|---|
| Preguntas, tiempo de respuesta, interrupciones revisadas y retenidos dados por vistos, en producción | `owner-only`; la base es del servidor | **OPS-REQUEST E7-U** (abajo). Si 7A·1 ya pide `db:baseline` para el mismo período, sirve ese para U1 |
| Lo que la persona ve hoy en Métricas y en Pendientes | `owner-only` | Una captura de la persona de Métricas (7 días, proyecto Shared-Terminal) y de Pendientes, pedida por `@architect` |
| Intervenciones durante «activa» (I8) | empezó el 2026-12-18 ≈21:40Z | Las tablas del piloto (9.3) de `@qa` |
| Clasificación de los mensajes de la persona en la Etapa 6 (consultas de estado, relevos) | la clasificación de B3 es manual y solo cubre la 5.5 | Que 7A·1 la repita con el mismo método |
| Tiempo real de la persona por intervención | ningún instrumento lo registra | Nada razonable sin instrumentar la interfaz; no se propone |
| Safari en iPhone y teclado virtual | solo Chromium | Una pasada de la persona en su teléfono si O7 avanza |
| Si un agotamiento de presupuesto tenía trabajo esperando | el evento no lo dice | U3 (retenidos con `held_reason` de presupuesto) |

### OPS-REQUEST E7-U — intervenciones de la persona (solo lectura, sobre una copia cerrada)

Para Claude A; lo releva la persona. Solo números e ids: ninguna consulta selecciona un texto. `:pid` es el id del proyecto Shared-Terminal; los períodos son **5.5** = `2026-12-10T13:55Z` → `2026-12-14T22:09Z` y **6** = `2026-12-14T22:23Z` → `2026-12-18T21:40Z`. Cada consulta se corre una vez por período.

```sql
-- U1 · preguntas: estado y segundos hasta la respuesta
SELECT q.id, q.agent, q.state,
       CAST((julianday(q.answered_at) - julianday(q.created_at)) * 86400 AS INTEGER) AS answer_s
FROM agent_questions q JOIN agent_messages m ON m.id = q.message_id
WHERE m.project_id = :pid AND q.created_at >= :from AND q.created_at < :to;

-- U2 · interrupciones: si se revisaron y cuánto después
SELECT id, to_id,
       reviewed_at IS NOT NULL AS reviewed,
       CAST((julianday(reviewed_at) - julianday(finished_at)) * 86400 AS INTEGER) AS review_s
FROM agent_messages
WHERE project_id = :pid AND state = 'uncertain' AND finished_at >= :from AND finished_at < :to;

-- U3 · lo retenido para la persona, por motivo, y cuánto tardó en darlo por visto
SELECT id, kind, held_reason, reviewed_at IS NOT NULL AS reviewed,
       CAST((julianday(reviewed_at) - julianday(created_at)) * 86400 AS INTEGER) AS review_s
FROM external_waits
WHERE project_id = :pid AND delivery = 'held' AND created_at >= :from AND created_at < :to;

-- U4 · mensajes de la persona por día (solo el conteo)
SELECT date(created_at) AS day, COUNT(*) AS n
FROM agent_messages
WHERE project_id = :pid AND from_id = 'owner' AND created_at >= :from AND created_at < :to
GROUP BY day ORDER BY day;
```

Límite conocido: en U2, un mensaje reencolado deja de estar `uncertain`. U2 cuenta solo las interrupciones que siguen así; las reencoladas están en `requeues` (ACP_AGENTS.md:219) y no se piden.

---

## 7. Además: operaciones mías repetitivas que podrían ser un comando

| # | Operación | Cuántas veces (fuente) | Hoy | Podría ser |
|---|---|---|---|---|
| S1 | **Sonda visual**: recorrer pantallas sobre el mock a 1280, 360 y 390 px y con texto Normal, «Grande» y «Muy grande», y sacar capturas | 5.5 (#330, #332), 6 (#501, revisión de 13 PRs) y 7 (esta). Cada vez escribo un `zz-*.spec.ts` y un `probe.config.ts` nuevos | ~150 líneas reescritas con el modelo | `npm run probe -- --pages resumen,metricas --sizes normal,xlarge --widths 1280,360` en `frontend/e2e/probe/`, con la configuración de proyectos fija |
| S2 | **Escaneo de contraste y tamaño** de todo el texto visible | Las mismas pasadas (5.5: «contraste ≥ 4,5 en todo») | Una función `evaluate` reescrita | Una función exportada de esa sonda que deja un JSON por pantalla |
| S3 | **Exportar el tablero con sus eventos** | Esta tarea, el piloto de `@qa` y la línea base 5.5. `st task show` recorta a 10 eventos (#791) | Un script de fetch tarea por tarea | `st task export [--root <id>] --events > tablero.json` |
| S4 | **Preparar Chromium sin root** (librerías y fontconfig) | En cada sesión nueva | Variables `LD_LIBRARY_PATH` / `FONTCONFIG_FILE` copiadas de memoria | Un `frontend/e2e/probe/env.sh`, o dejarlo en la imagen de sesión (fuera del piloto) |
| S5 | **Publicar capturas** en una rama huérfana `assets/<tema>` y armar los enlaces | Cada revisión con antes y después | 5–6 comandos de git y un listado de URLs a mano | `scripts/publish-assets.sh <tema> <dir>`, que imprime la tabla de enlaces para el PR |
| S6 | **Verificar en `main`, después de un merge, que entraron los cambios que pedí** (#414: un PR se mergeó sin mi corrección) | Cada PR de UI que reviso | Leo el diff otra vez | `st wait pr <n> merged` más un `grep` de los textos acordados, como lista en la tarea |
| S7 | **Cotejar los textos de un PR con el documento de diseño** (Etapa 6: tres textos en cada PR) | 13 PRs en la Etapa 6 | Leer y comparar | Lo mismo que S6: los textos acordados como lista y un `grep` sobre el diff |
| S8 | **Contar OPS-REQUEST y relevos en un issue** | Esta tarea y la línea base 5.5 | `gh` + Python ad hoc | Un subcomando de st-ops o un script de `@qa`: no es mío. Lo dejo anotado para 7A·6 |

— `@designer` (Shared Terminal)
