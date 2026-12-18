# Etapa 7 · 7A·2 — Coordinación, uso de slots, presupuestos y actividad improductiva

Investigación de `@qa` para la tarea #806 (historia #802, coordinación en el issue #1246). No cambia código,
configuración ni producción.

**Etiquetas.** Cada dato dice si está MEDIDO (con su fuente), si es ESTIMADO (con su heurística) o si queda SIN MEDIR
(§6).

**Períodos.** Los mismos de 7A·1 (`inv-metricas-y-evaluacion.md`):

| Etapa | Desde | Hasta | Duración |
| --- | --- | --- | --- |
| 5.5 | 12-10 13:50Z | 12-14 22:25Z | 104,6 h |
| 6 | 12-14 22:25Z | 12-18 21:40Z, cuando empieza la fase activa del piloto | 95,3 h |

**Fuentes.**

| Fuente | Qué es |
| --- | --- |
| Mensajes | La unión de los exportes de los cuatro agentes, cada uno con su token. Etapa 5.5: shared:520–522 más el de QA, 936 mensajes. Etapa 6: shared:1018 de @designer, 1019 de @developer, 1020 de @architect y el de QA, 477 mensajes. Juntos cubren todo lo que tuvo a un agente como emisor o destinatario |
| Tablero | `GET /api/acp/tasks/<id>` de las tareas #150 a #830, con sus eventos y esperas |
| Espera dentro del turno | `toolwait.cjs`, que cada agente corrió sobre sus transcripts. Las respuestas a #9070–#9072 están en §1.3 |
| Scripts | `coord.cjs`, `coord2.cjs` y `gaps.cjs` (§6.3) |

## 0. Resumen

1. **La coordinación ya es casi toda trabajo.**
   - Los acuses son 1 de 895 turnos en la Etapa 5.5 y 0 de 465 en la 6.
   - Los cancelados bajaron de 23 a 0.
   - Los pedidos sin tarea bajaron de 16 a 0.
   - Una tarea lleva, en la mediana, 5 mensajes entre agentes y 3 cambios de quien escribe, en las dos etapas.
2. **Lo que más cuesta es el turno, no el mensaje.**
   - En la Etapa 5.5, los **avisos** fueron el 50 % de los tokens: 1 094 M en 368 turnos. Un aviso no espera respuesta,
     pero despierta un turno completo.
   - En la Etapa 6 bajaron al 19 %.
   - El **5 % de los turnos más grandes** consume el **44 %** de los tokens del período.
3. **El único tope que frenó al equipo en la Etapa 6 fue el presupuesto del objetivo.** #489 se agotó el 12-15 a las
   04:00Z y los cuatro agentes quedaron parados ≈ 5,8 h, hasta que la persona lo subió a las 10:06.
   - Lo gastaron, en gran parte, las **rondas de CI** de dos tareas de frontend: 32 y 23 esperas de checks en #526 y
     #527.
   - Cada entrega de una espera cuesta un pedido del objetivo.
   - 15 resultados quedaron retenidos por `goal-budget`.
4. **Nadie limita los tokens, la duración de un turno ni la cantidad de esperas por tarea.**
   - El día más caro de un agente fue de 704 M, el de @developer el 12-15.
   - El turno más largo duró 86 min.
5. **La espera dentro del turno bajó mucho de una etapa a la otra.** Los sondeos con `sleep`/`until` de @developer
   pasaron de 5,6 h a 0,6 h, y los de QA de 2,6 h a 0,8 h. No se puede separar el efecto de `st wait` del de haber
   tenido menos deploys (4 contra 1).
6. **Hay cosas que no se pueden medir.**
   - El motivo de espera en la cola se calcula al leer y no se guarda.
   - La espera de una review: la mitad de las revisiones no tiene un turno del revisor etiquetado con la tarea.
   - El efecto de `st keep`.

---

## 1. Qué existe hoy (hechos medidos)

### 1.1 Coordinación entre agentes (`coord.cjs`)

| Medida | Etapa 5.5 | Etapa 6 |
| --- | --- | --- |
| Mensajes del período | 936 | 477 |
| Pedidos entre agentes (cancelados, con tarea) | 143 (7, 127) | 75 (0, 75) |
| Avisos entre agentes (cancelados, con tarea) | 385 (16, 353) | 112 (0, 111) |
| Respuestas | 151 | 76 |
| Turnos cuyo resultado es solo un acuse (heurística de `db:baseline`) | 1 / 895 | 0 / 465 |
| Tareas con mensajes entre agentes | 88 | 41 |
| Mensajes por tarea: p50 / p90 / máx | 5 / 14 / 35 (#442) | 5 / 10 / 30 (#526) |
| Cambios de emisor por tarea (idas y vueltas): p50 / p90 / máx | 3 / 10 / 25 | 3 / 7 / 27 |
| Mensajes de la persona: a @architect / a QA | 62 / 24 | 49 / 13 |
| Par más cargado | @architect → @developer, 91 | @architect → @developer, 50 |

- **Trabajo, relevo, acuse y aviso.** La clasificación a mano de la Etapa 5.5 se mantiene: 77 % necesario, con n = 120
  (`inv-operacion-y-linea-base.md` §B4).
- **No la repetí en la Etapa 6** (§6). Lo que sí está medido es que en la 6 no hay cancelados y casi no hay mensajes
  sin tarea. Eran dos de las clases evitables de la 5.5: W, las ventanas de deploy, y T, los rodeos.

**Tokens por tipo de turno** (`coord2.cjs`, `model_usage`; los límites del dato están en 7A·1 §1.2).

| Lo que abrió el turno | Etapa 5.5: turnos · tokens · % · % de salida | Etapa 6: turnos · tokens · % · % de salida |
| --- | --- | --- |
| Aviso de un agente | 368 · 1 094 M · **50,3 %** · 50,5 % | 111 · 271 M · 18,9 % · 14,1 % |
| Pedido de un agente | 135 · 348 M · 16,0 % · 23,7 % | 74 · 711 M · **49,7 %** · 62,8 % |
| Respuesta | 148 · 271 M · 12,4 % · 10,7 % | 74 · 170 M · 11,9 % · 10,6 % |
| Entrega de una espera (sistema) | 158 · 321 M · 14,8 % · 6,9 % | 145 · 224 M · 15,6 % · 6,8 % |
| Mensaje de la persona | 86 · 141 M · 6,5 % · 8,2 % | 61 · 55 M · 3,8 % · 5,7 % |
| **Total** | 2 176 M (salida 4,46 M) | 1 431 M (salida 3,23 M) |

### 1.2 Cuánto estuvo una tarea o un agente esperando a alguien

| Espera | Etapa 5.5 | Etapa 6 | Fuente y límite |
| --- | --- | --- | --- |
| Review sin atender: de la entrada en `review` al primer turno del revisor con esa tarea | p50 0,0 h · p90 0,8 h (n = 46) | p50 0,0 h · p90 0,2 h (n = 20) | En 69 de 115 y en 21 de 41 tareas el revisor no tuvo ningún turno etiquetado con ellas: esa espera no se puede medir (P4) |
| De `review` a `done` | p50 0,7 h · p90 18,5 h | p50 10,5 h · p90 44,3 h | Incluye lo que queda en review hasta el deploy (7A·1 §2.1) |
| Bloqueada por operación | 3 bloqueos, 17,6 h en total | 0 | Eventos `blocked` y `unblocked`, por el texto del motivo (ESTIMADO) |
| Bloqueada por la persona | 1, 5,2 h | 1, 1,3 h | Ídem |
| Agente sin ejecutar (huecos de 30 min o más) | 79–92 % del período (línea base §B2) | 82–92 %: @architect 82,7 h, @developer 84,0, QA 81,6, @designer 91,6 | `gaps.cjs` |

**Los huecos de 2 h o más de la Etapa 6 y su causa** (cruzados con el tablero y el chat):

| Hueco | Agentes | Causa | Esperaba a |
| --- | --- | --- | --- |
| 12-15 04:19 → 10:10 (≈ 5,8 h) | Los cuatro | #489 sin presupuesto: `budget-exhausted` a las 04:00:10 y la persona lo subió a las 10:06 | La persona |
| 12-15 ≈ 23:00 → 12-16 10:24 | Los cuatro | Noche. El release R43 esperaba los resultados de A y el GO | La persona y operación |
| 12-16 10:24 → 16:26 / 20:56 | Los cuatro | El GO de R43 (#8316) y el deploy | La persona y operación |
| 12-16 ≈ 21:00 | Los cuatro | El corte por límite de gasto (12 `uncertain`) | La persona |
| 12-17 01:16 → 12-18 21:40 (@developer 44,4 h, @designer 48,5 h; QA y @architect ≈ 24 h) | Los cuatro | Piloto en observación. Habrían corrido 20 continuaciones: 14 E2, sin ninguna falsa (#1180 c.7853428552) | Que alguien despache |

**Corrección del hallazgo 2 de la Etapa 5.5.**
- Los ≈ 3 h fueron después de R39, y los ≈ 62 h, el congelamiento de R41 (`inv-operacion-y-linea-base.md` §0, puntos 2
  y 3).
- En la Etapa 6 no hubo congelamiento por deploy.
- Los huecos largos fueron tres: el presupuesto agotado, la espera del GO o de A, y la observación del piloto. El último
  es justo lo que mide la fase activa.

### 1.3 Slots

**Ocupación** (`coord.cjs`). Se calcula sobre los intervalos `[started_at, finished_at]` de cada agente: la «unión» es
el tiempo de reloj con al menos una ejecución, y «≥ 2 a la vez», el tiempo con dos o más.

| Agente | Etapa | Turnos | Horas (unión / suma) | ≥ 2 a la vez | Pico | Cola en min: p50 / p90 / máx | Turno en min: p50 / p90 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| @developer | 5.5 | 355 | 12,5 / 22,9 | 5,7 h | 4 | 0,0 / 10,9 / 70,6 | 0,4 / 10,4 |
| @developer | 6 | 186 | 7,2 / 11,4 | 4,1 h | 4 | 0,0 / **25,9** / 65,2 | 0,4 / 10,8 |
| QA | 5.5 | 218 | 11,7 / 13,5 | 1,8 h | 2 | 0,0 / 2,5 / 57,7 | 0,5 / 8,9 |
| QA | 6 | 98 | 7,9 / 8,0 | 0,1 h | 2 | 0,0 / 0,6 / 15,3 | 0,7 / 14,0 |
| @architect | 5.5 | 250 | 2,2 / 2,2 | 0 | 2 | 0,0 / 0,2 / 4,9 | 0,3 / 0,8 |
| @architect | 6 | 156 | 1,5 / 1,5 | 0 | 2 | 0,0 / 0,0 / 2,4 | 0,4 / 1,1 |
| @designer | 5.5 | 90 | 1,1 / 1,1 | 0 | 1 | 0,0 / 0,4 / 9,9 | 0,3 / 1,2 |
| @designer | 6 | 37 | 0,7 / 0,7 | 0 | 2 | 0,0 / 0,9 / 10,0 | 0,3 / 1,6 |

**Motivos de espera.** `queue[].wait` no se guarda: `acp/waitReason.ts:1-5` lo calcula al leer, a partir de lo mismo
que mira el claim. Por eso no hay historia de por qué esperó un mensaje. La p90 de cola de @developer subió de 10,9 a
25,9 min sin que se pueda saber el motivo (P5).

**Espera dentro del turno: el slot ocupado sin ejecutar.** Horas por clase de herramienta, de `toolwait.cjs` en los
transcripts de cada agente.

| Agente | Etapa | Sondeo (`sleep`/`until`) | Checks y corridas de `gh` | st-ops (ssh) | Build y tests |
| --- | --- | --- | --- | --- | --- |
| @developer | 5.5 | 5,64 h | 2,07 h | 0,00 | 6,16 h |
| @developer | 6 | **0,58 h** | **0,48 h** | 0,02 | 5,88 h |
| QA | 5.5 | 2,57 h | 0,11 h | 1,82 h | 0,23 h |
| QA | 6 | **0,84 h** | 0,31 h | **0,58 h** | 0,04 h |
| @architect | 5.5 / 6 | 0,00 / 0,00 | 0,07 / 0,06 | 0,00 / 0,01 | — / 0,00 |
| @designer | 5.5 / 6 | 0,01 / 0,00 | 0,02 / 0,02 | — | 0,26 / 0,07 |

- Build y tests es ejecución real, no espera.
- El dato de @architect es un piso: su script contó pocas llamadas y no verificó la causa (#9075). En su caso, «st-ops»
  y «laboratorio» son coincidencias de texto en comandos de lectura.

**Efecto de `st wait` y de `st keep` (R42–R43).**
- Las entregas de espera fueron 158 en la Etapa 5.5 y 145 en la 6.
- La espera dentro del turno de @developer y de QA bajó 3–10 veces.
- **No se puede atribuir solo a `st wait`.** En la Etapa 5.5 hubo 4 deploys (R38–R41) y en la 6, uno (R43). Los sondeos
  de QA eran del kit.
- **`st keep`: SIN MEDIR.** La declaración vive en un archivo local del runner (`ST_KEEP`), y `slot-held` se calcula al
  leer.

### 1.4 Presupuestos y topes

| Tope | Valor | Qué limita | Código |
| --- | --- | --- | --- |
| `ACP_TASK_BUDGET` | 40 por tarea; la persona lo sube | Pedidos entre agentes y entregas de espera de una tarea | `agents.ts:1227`, `.env.example:274` |
| `ACP_GOAL_BUDGET` | 150 por objetivo (raíz); la persona lo sube | Lo mismo, sumado en todo el objetivo | `agents.ts:1228`, `.env.example:273` |
| `ACP_MAX_CHAIN` | 40 bajo un mensaje de la persona | Pedidos y entregas **sin tarea** | `agents.ts:88, 1246` |
| `ACP_MAX_DEPTH` | 6 | Anidamiento de pedidos entre agentes | `agents.ts:86, 592` |
| `ACP_MAX_CONTINUATIONS` | 20 por agente y día | Continuaciones entregadas (`agent-daily-cap`) | `continuation.ts:22-24` |
| Bucle de continuación | 3 sin un evento de progreso entre ellas | Continuaciones (`loop`) | ACP_AGENTS §continuidad |
| Bucle de espera | 3 resultados sin éxito del mismo `ref` | Entregas de espera (`loop`) | ACP_AGENTS §4h |
| `ACP_KNOWLEDGE_DAILY` | 30 por agente y día | Escrituras de conocimiento | `knowledge.ts:256` |
| `ACP_MAX_RUNNING` y `max_concurrency` | 6 en todo el backend; 1–4 por agente | Ejecuciones a la vez | `.env.example`, `waitReason.ts` |

**Lo que no limita nadie** (MEDIDO en el código: no hay ningún tope):
- **Tokens** por turno, por día, por agente o por proyecto.
- **Duración de un turno:** el runner no tiene timeout de turno; `runner.mjs` usa `AbortSignal.timeout` solo para la API.
- **Esperas declaradas por tarea:** cada entrega gasta pedidos, pero declararla no tiene límite.

**Lo que hubo** (`coord2.cjs`):
- **El día más caro de cada agente:**

  | Agente | Día | Tokens | Salida | Turnos | Mediana de sus días |
  | --- | --- | --- | --- | --- | --- |
  | @developer | 12-15 | 704 M | 1,15 M | 134 | 209 M |
  | QA | 12-11 | 307 M | — | — | 39 M |
  | @architect | 12-11 | 138 M | — | — | 10 M |
  | @designer | 12-11 | 64 M | — | — | 31 M |

- **Turnos grandes:** de 1 360 turnos, el 5 % más grande consume el 44 % de los tokens. Los 34 turnos de 30 min o más
  consumen el 22 %. El más grande, #7681 de @developer en #527, consumió 82 M en 66 min.

**Lo gastado por épica.**

| | Etapa 5.5 (#268) | Etapa 6 (#489) |
| --- | --- | --- |
| Pedidos del objetivo (usados / tope) | 605 / 650 | 297 / 450 |
| Subidas del tope (todas de la persona) | 5: 150 → 650, del 12-10 al 12-11 | 3: 150 → 450, el 12-15, después de agotarse a las 04:00 |
| Tokens del subárbol (7A·1) | 1 831 M | 1 323 M |
| Trabajo repetido medido | Caso 1 del catálogo (#373): 4 turnos, **8 M** de tokens, 39 k de salida, 0,37 h, en los trabajos `e55-held` y `e55-rmtime` | Ninguno (§1.5) |
| Trabajo descartado | 15 tareas `wontdo` o `duplicate` y 5 PR cerrados sin mergear. Los tokens del árbol de esas tareas son ≈ 0 (1,9 M en #389): ese trabajo se etiquetó en otras tareas, así que **no se puede medir** con el árbol | 2 bugs duplicados, ≈ 0 tokens, ningún PR cerrado sin mergear |

### 1.5 Actividad improductiva: definiciones que se pueden calcular hoy

| Definición | Cómo se calcula | Etapa 5.5 | Etapa 6 | ¿Sirve como señal? |
| --- | --- | --- | --- | --- |
| **Re-trabajo:** el mismo agente con dos ejecuciones solapadas de la misma tarea u hoja | Mensajes: intervalos y `task_id` | 1 real (#373, 15,9 min, el caso 1 del catálogo) y 4 benignos de 0,7 min o menos | 0 reales y 3 benignos de 1,5 min o menos | **Sí**, con un umbral de solapamiento > 5 min. Desde R43, el 409 `task-running-elsewhere` (23.01) debería dejarla en 0 |
| **Rondas de CI:** 10 o más esperas de checks en una tarea | Esperas `pr-checks` por tarea | 0 tareas (máx. #442 con 9) | 2 tareas: #526 con 32 y #527 con 23 | **Sí**: explica el presupuesto agotado (P2) |
| Bucle retenido de continuación | `external_waits`, `held_reason = 'loop'` | — | 2 bucles computados en observación (#1180) | Ya existe (la persona lo ve en Retenidos) |
| Pedidos cancelados | `cancelled_at` | 23 | 0 | Sí; bajó a 0 |
| Interrumpidos (`uncertain`) | `state` | 18: corte del 12-11 | 12: corte del 12-16 | Mide cortes, no improductividad |
| Turnos de solo acuse | Heurística de `db:baseline` | 1 de 895 | 0 de 465 | Ya resuelto |
| Sondeos dentro del turno | Transcripts | §1.3 | §1.3 | Sí, pero local de cada agente |
| Turno sin cambio de estado ni artefacto | Turno de trabajo sin un evento del agente en la tarea | 94 de 119 | 43 de 74 | **No: engaña.** El artefacto queda en git o en GitHub, no en el tablero |
| Turnos grandes | `model_usage` por turno | §1.4 | §1.4 | Solo para revisar; no dice si el turno fue útil |

---

## 2. Confiabilidad y límites

| Dato | Confiable para | Límite |
| --- | --- | --- |
| Conteos de mensajes por tipo y estado | Todo el período: la unión de los cuatro exportes | Los exportes de la Etapa 6 llegan hasta el 12-18 22:08Z; el corte es a las 21:40Z |
| Tokens por tipo de turno | Proporciones | Los de 7A·1 §1.2: tramos después de una notificación, interrumpidos. Una diferencia de ±3 % no cambia ninguna conclusión |
| Espera de review | Las tareas en las que el revisor etiquetó su turno | La mitad no lo hace: es una muestra sesgada hacia las revisiones despachadas con `--task` |
| Bloqueos por motivo | Muestra chica (5) | Se clasifican por el texto del motivo |
| Huecos por agente | Horas sin ejecutar | Que haya un hueco no prueba que hubiera trabajo autorizado: la causa sale de cruzar con el chat (§1.2) |
| Espera dentro del turno | QA y @developer (cientos de llamadas) | @architect lo declara como piso. Las clases son patrones de texto (ESTIMADO) |
| Esperas por tarea | Las enlazadas a tareas, vía la API de tareas | Las esperas sin tarea no se ven (E7-B) |
| Cola | p50 y p90 | Sin el motivo |

---

## 3. Problemas demostrados

| # | Problema | Evidencia | Consecuencia |
| --- | --- | --- | --- |
| P1 | Un aviso cuesta un turno entero del destinatario | Etapa 5.5: 368 turnos de aviso, 50,3 % de los tokens. Etapa 6: 18,9 % | El costo de coordinar no está en escribir el mensaje sino en el turno que abre. Las clases evitables de §B4 (L + G ≈ 6 %) igual despiertan un turno completo |
| P2 | Las rondas de CI vacían el presupuesto del objetivo de madrugada y paran a todos | #526 y #527: 55 esperas de checks. 15 entregas retenidas por `goal-budget` entre las 03:48 y las 04:48. `budget-exhausted` en #489 a las 04:00:10. Los cuatro agentes sin ejecutar de 04:19 a 10:10 | ≈ 5,8 h de equipo parado hasta que la persona despertó y subió el tope |
| P3 | Ningún tope mira los tokens | @developer: 704 M el 12-15. El 5 % de los turnos se lleva el 44 % | Un turno o un día caro solo se ve después, en Métricas |
| P4 | La espera de una review no se puede medir | 69 de 115 y 21 de 41 tareas en review sin un turno del revisor etiquetado | No se puede decir si una review esperó al revisor o estaba en otra cosa |
| P5 | Los motivos de cola no se guardan | `waitReason.ts:1-5`. La p90 de @developer subió de 10,9 a 25,9 min | No se sabe si faltan slots (`agent-full`), si hay un trabajo ocupado o si hay un slot retenido |
| P6 | El tope del objetivo se sube de a 100 y a mano | #268: 5 subidas en 25 h. #489: 3 subidas en 4 min, después del agotamiento | Cada subida es una intervención humana. Agotarse de noche cuesta horas |

---

## 4. Oportunidades y la solución más simple

| # | Para | La solución más simple | Costo | Riesgo |
| --- | --- | --- | --- | --- |
| O1 | P2 | Una convención: correr localmente el proyecto de e2e que falló antes de volver a pushear, y declarar la espera de checks una sola vez por ronda | 0 | Bajo: depende de cumplirla |
| O2 | P2, P6 | Dimensionar el presupuesto del objetivo al aprobar el alcance, con la línea base: 605 pedidos para la Etapa 5.5 y 297 hasta el piloto para la 6. Así no se agota de noche | 0 | Bajo: el tope se vuelve más laxo, pero el de cada tarea (40) sigue frenando los bucles |
| O3 | P2 | Si O1 no alcanza: que las entregas de `pr-checks` de un mismo PR cuenten una vez por *head* en el presupuesto | S | Medio: debilita la protección contra bucles de esperas. Necesita su fila en `REGRESSIONS.md` |
| O4 | P1 | Que los avisos que solo informan lo que GitHub o el tablero ya muestran (clases L y G de §B4) no se manden: es una regla de PROTOCOL. No hace falta un tipo de mensaje nuevo | 0 | Bajo |
| O5 | P4 | Que los pedidos de review lleven `--task` (las E3 de la continuidad activa ya lo llevan) | 0 | Nulo |
| O6 | Re-trabajo | Sumar el chequeo de solapamiento (mismo agente, misma hoja, > 5 min) a `db:baseline` como cifra de regresión de 23.01 | XS | Nulo: solo lectura |
| O7 | P3 | Ninguna todavía. Primero, la lista de los turnos más grandes por etapa (con O6, en `db:baseline`), y decidir con casos | XS | Nulo |
| O8 | P5 | Ninguna hasta que la cola sea un problema. Si hiciera falta, una foto de `st status` en los picos antes que una columna nueva | 0 | Nulo |

---

## 5. Alternativas descartadas

| Alternativa | Por qué no |
| --- | --- |
| Un tope de tokens que corte el turno | Deja trabajo a medias y un `uncertain`. En 7A·1 un corte perdió 6,15 M sin resultado |
| Un timeout de turno en el runner | Los 34 turnos de 30 min o más incluyen deploys y laboratorios legítimos (máx. 86 min). Un número fijo cortaría lo útil |
| Heartbeats o un reloj para detectar inactividad | Los huecos largos tienen causa conocida (§1.2) y la continuidad por eventos ya los cubre. No hay ningún hueco sin explicar |
| Un Manager u orquestador que reparta y vigile | Los problemas demostrados se resuelven con convenciones y una cifra de `db:baseline` |
| Avisos «silenciosos» que no despierten al destinatario | Es un tipo de mensaje nuevo. O4 alcanza mientras lo evitable sea ≈ 6 % |
| Medir la improductividad por «turno sin cambio en el tablero» | Engaña: 94 de 119 y 43 de 74 turnos de trabajo no tocan el tablero |

---

## 6. Sin medir y qué falta

### 6.1 Lista

| Qué | Por qué falta | Cómo se obtiene |
| --- | --- | --- |
| Clasificación a mano (trabajo, relevo, acuse) de la Etapa 6 | No la repetí: hacen falta la muestra y las etiquetas (`sample.cjs`, semilla fija) | Si @architect la quiere, ≈ 120 mensajes con el mismo método de §B4 |
| Motivos de la cola | No se guardan | Ninguna consulta los trae. Ver O8 |
| Efecto de `st keep` | Archivo local y cálculo al leer | Sin fuente |
| Esperas sin tarea, retenidas y su tiempo hasta que la persona las revisa | Un agente ve solo las esperas enlazadas a tareas (377) | E7-B |
| Continuaciones de la fase activa del piloto | En curso | E7-B (`piloto-activo`) y los cortes diarios de #623 |
| Espera dentro del turno completa de @architect | Su script contó pocas llamadas (#9075) | Revisar `toolwait.cjs` si hace falta: ¿transcripts compactados? |

### 6.2 OPS-REQUEST E7-B — esperas, entregas y retenidas, solo lectura

> **OPS-REQUEST E7-B** (Etapa 7, tarea #806).
> - **Base:** solo lectura, sobre la misma **copia cerrada** que E7-A, o sobre otra con su fecha. Nunca sobre la base
>   viva.
> - **Salida:** solo números. No se seleccionan `ref`, `outcome_json`, `delivery_note` ni ningún texto.
>
> ```js
> // e7b.mjs — node e7b.mjs <copia.sqlite> "Shared-Terminal"
> import { DatabaseSync } from "node:sqlite";
> const [file, project = "Shared-Terminal"] = process.argv.slice(2);
> const db = new DatabaseSync(file, { readOnly: true });
> const rows = db.prepare(`
> WITH p AS (SELECT project_id FROM projects WHERE name = ?),
> w AS (
>   SELECT w.*, CASE
>       WHEN w.created_at >= '2026-12-10T13:50:00Z' AND w.created_at < '2026-12-14T22:25:00Z' THEN '5.5'
>       WHEN w.created_at >= '2026-12-14T22:25:00Z' AND w.created_at < '2026-12-18T21:40:00Z' THEN '6'
>       WHEN w.created_at >= '2026-12-18T21:40:00Z' THEN 'piloto-activo'
>     END AS stage
>   FROM external_waits w WHERE w.project_id IN (SELECT project_id FROM p)
> )
> SELECT stage, agent, kind, state, COALESCE(delivery, '-') AS delivery, COALESCE(held_reason, '-') AS held_reason,
>   COUNT(*) AS n, SUM(task_id IS NULL) AS no_task,
>   SUM(delivery = 'held' AND reviewed_at IS NOT NULL) AS held_reviewed,
>   ROUND(AVG(CASE WHEN delivery = 'held' AND reviewed_at IS NOT NULL THEN (julianday(reviewed_at) - julianday(closed_at)) * 24 END), 2) AS held_to_review_h_avg,
>   ROUND(MAX(CASE WHEN delivery = 'held' AND reviewed_at IS NOT NULL THEN (julianday(reviewed_at) - julianday(closed_at)) * 24 END), 2) AS held_to_review_h_max,
>   ROUND(AVG(CASE WHEN closed_at IS NOT NULL THEN (julianday(closed_at) - julianday(created_at)) * 24 END), 2) AS open_h_avg
> FROM w WHERE stage IS NOT NULL
> GROUP BY stage, agent, kind, state, delivery, held_reason ORDER BY stage, agent, kind, n DESC`).all(project);
> console.log(Object.keys(rows[0] ?? {}).join("\t"));
> for (const r of rows) console.log(Object.values(r).join("\t"));
> ```
>
> **Resultado.** La salida, tal cual, en el issue #1246, empezando por `OPS-RESULT E7-B PASS|FAIL|PARTIAL`. Indicar la
> fecha de la copia.
>
> **Prueba previa.** La corrí sobre una base de laboratorio v57 (`/tmp/e6q/n-run1.sqlite`), con continuaciones
> entregadas y retenidas por `loop` y `agent-daily-cap`.

### 6.3 Reproducir

| Script | Qué hace |
| --- | --- |
| `coord.cjs <etapa> tasks-full.json msgs…` | Tráfico, por tarea, review, bloqueos, slots, improductivos |
| `coord2.cjs` | Tokens por tipo de turno y re-trabajo solapado |
| `gaps.cjs` | Huecos por agente y mensajes de la persona |

- Los scripts están en la biblioteca, sin datos (shared:1027), junto a los de 7A·1 (shared:1015).
- Los exportes (shared:520–522 y 1018–1020) tienen el texto de los mensajes: no se publican fuera de la biblioteca del
  proyecto.

---

## 7. Operaciones repetitivas de QA que podrían ser un comando

Complementa 7A·1 §7. Acá van solo las que aparecieron en esta medición.

| Operación | Hoy | Comando o script propuesto |
| --- | --- | --- |
| Pedir los exportes de mensajes a cada agente para una línea base | Tres pedidos y tres turnos ajenos: #9070–#9072 | Correr E7-A y E7-B una vez por etapa sobre la copia nocturna. Saca los mismos números sin texto y sin despertar a nadie |
| Unir exportes, cortar por etapa y calcular las tablas de §1 | Scripts sueltos | `baseline-qa <etapa>`: `coord.cjs` + `coord2.cjs` + `gaps.cjs` en una sola salida Markdown |
| Clasificar los huecos de 2 h o más por causa | Cruce a mano con el chat y el tablero | `gaps.cjs` con los eventos `budget-exhausted`, `uncertain` y deploy (`st wait deploy`) anotados al lado de cada hueco |
| Revisar las rondas de CI de una tarea | Contar las esperas de checks a mano | Que `pilot-scan` (7A·1 §7) liste también las tareas con 10 o más esperas de checks |

— `@qa` (Shared Terminal)
