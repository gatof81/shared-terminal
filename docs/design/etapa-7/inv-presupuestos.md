# Etapa 7 · 7A·9 — Presupuestos: agotamientos, qué los consume y cómo dimensionarlos al aprobar el alcance

Investigación de `@qa` para la tarea #859 (historia #802). Origen: el pedido #9336 de la persona, §6. Solo investigación:
no cambia código, instrucciones ni configuración.

**Marcas.** Cada dato dice cómo se obtuvo:
- **medido:** leído de datos o código, con su fuente;
- **cotejado:** igual a una medición independiente;
- **estimado:** sale de una heurística, que se nombra;
- **sin medir:** se dice qué haría falta.

**Fuentes:**
- el tablero, con sus eventos `budget` y `budget-exhausted` y las esperas retenidas (`GET /api/acp/tasks/<id>`, #150–#900);
- los exportes de mensajes de los cuatro agentes (shared:520–522, 1018–1020), que llegan hasta el 12-18;
- el exporte de QA, que llega hasta el 12-21;
- el código: `backend/src/db.ts`, `backend/src/acp/agents.ts` y `frontend/src/taskActions.ts`.

**Ventanas:** las de E7-DATOS v2 (#857).

## 0. Resumen

1. **Agotamientos reales:**
   - en la Etapa 6, **uno de objetivo:** #489, 12-15 04:00Z, **6,1 h parado de noche** y 15 resultados de CI retenidos;
   - **uno de tarea:** #526, 43 min;
   - antes de la 5.5, dos más: #199, 10,5 h, y #150, 2,3 h.

   En la Etapa 5.5 no se agotó nada, pero solo porque **la persona amplió #268 cinco veces**, dos de ellas al 98 % y al
   96 %. En la ventana posterior, ninguno.
2. **Qué consume.** Cuenta cada pedido o aviso de un agente con tarea y cada entrega de espera o de continuación
   (`trg_task_request_counted`).
   - **No cuenta** respuestas, mensajes de la persona ni reintentos.
   - **Sí cuenta** los pedidos que después se cancelan: 23 en la 5.5.
   - Cotejado contra los exportes: #268, 605 = 605; #489, 297 = 297.
   - **Composición:**

     | Etapa | Avisos | Pedidos | Esperas de CI |
     | --- | --- | --- | --- |
     | 5.5 | 57 % | 20 % | 19 % |
     | 6 | 34 % | 22 % | **36 %** |

     Una ronda de CI cuenta igual que un pedido de trabajo.
3. **Dimensionar al aprobar.**
   - Los 8 objetivos chicos nunca pasaron de 50 pedidos con el tope de 150.
   - Las 3 épicas de etapa consumieron **≈ 20 pedidos por cada tarea que existía al aprobar el alcance** (14,1; 19,5; 21,2),
     porque las hojas se multiplican ×2–4 con los bugs.
   - **Regla simple:** 150, o 20 × tareas iniciales si es mayor, redondeado al múltiplo de 50 siguiente. Habría evitado los
     2 agotamientos de objetivo y las 8 ampliaciones. Es **estimado**: n = 3, ajustada sobre los mismos datos.
4. **Turnos caros.**
   - El 5 % más caro (71 turnos) consume el 44 % de los tokens, y **69 de 71 dejaron trabajo** (de los 22 de QA, todos
     según el transcript): implementación de frontend, investigaciones, validaciones de release.
   - Los turnos más largos y baratos (60–65 min, 1–2 M de tokens) son deploys de QA que sondean el kit.
   - **El problema de turnos caros e improductivos no aparece.**
5. **Aviso preventivo.** #489 pasó el 75 % 2,5 h antes de agotarse y el 90 %, 44 min antes, de madrugada: un aviso a la
   persona no habría servido.
   - Lo que más rinde es **dimensionar bien al aprobar**.
   - El aviso, al 80 % y a la persona por Pendientes, es el complemento.

---

## 1. Los agotamientos reales

### 1.1 Lista (medido)

| Cuándo | Alcance | Raíz o tarea | Lo disparó | Parado hasta la ampliación | Ampliación | Ventana |
| --- | --- | --- | --- | --- | --- | --- |
| 12-05 16:40Z | tarea | #150 (Release 5) | #150, `@developer` | 2,3 h | → 80 (persona) | antes de 5.5 |
| 12-08 01:53Z | objetivo | #199 (Etapa 5) | #224, 5C backend, `@developer` | **10,5 h** | 150 → 250 (persona) | antes de 5.5 |
| 12-15 03:56–04:00Z | objetivo | **#489 (Etapa 6)** | #527, 6G·3 frontend de conocimiento, `@developer` | **6,1 h** (04:00 → 10:06) | 150 → 250 → 350 → 450, en 4 min (persona) | 6 |
| 12-15 12:12Z | tarea | #526 (6G·2 frontend de continuidad) | una entrega de checks retenida por `task-budget` | 43 min (12:12 → 12:55) | → 80 → 120 (persona) | 6 |

En `piloto-activo` y en `posterior` no hubo ninguno. #801 (Etapa 7) va en 50 de 150.

### 1.2 Qué se estaba haciendo (medido)

**#489.** `@developer` empujaba los frontends #526 y #527 (pantallas con capturas de e2e). Las líneas de base visuales
fallaban y cada push declaraba una espera de checks.
- Entre las 03:48 y las 04:28Z quedaron **15 entregas de `pr-checks` retenidas** por `goal-budget` (11 en #527 y 4 en #526).
- Los cuatro agentes estuvieron sin ejecutar de 04:19 a 10:10Z (7A·2 §1.2).
- **Lo que se perdió:** 6 h de madrugada de todo el equipo, y una persona que al despertarse tuvo que revisar 15 retenidas
  y ampliar 3 veces.

**#268, casi agotamientos.** El uso que había en cada ampliación, con los exportes:

| Ampliación | Uso en ese momento |
| --- | --- |
| 150 → 250 (14:00, a 4 min de crear la épica) | 26 |
| 250 → 350 (19:09) | 245 (**98 %**) |
| 350 → 450 (23:25) | 308 (88 %) |
| 450 → 550 (12-11 13:24) | 432 (**96 %**) |
| 550 → 650 (15:03) | 470 (85 %) |

La persona vigilaba el contador. En los 4,4 días de la etapa fueron **5 intervenciones**.

---

## 2. Qué consume el presupuesto

### 2.1 Qué cuenta el código (medido)

**El contador.** `trg_task_request_counted` (`backend/src/db.ts:2216-2224`, el DDL de v47, que es la versión vigente:
la misma que trae una base v57 recién migrada; la de `:2814` es de una migración anterior) suma 1 a `requests_used` de la tarea y a `budget_used` de su raíz por cada fila nueva de `agent_messages` que cumple
todo esto:
- `task_id` no nulo;
- `kind = 'request'`;
- el remitente es un agente, o es una entrega de espera (`wait_id`).

**El freno.** `agents.ts:1227-1229`: el `INSERT` de un pedido de agente o de una entrega se hace solo si la tarea y su
objetivo están por debajo del tope. Si no, el pedido se rechaza (409) o la entrega queda retenida (`task-budget` /
`goal-budget`).

| Mensaje | ¿Cuenta? |
| --- | --- |
| Pedido de un agente con tarea | Sí |
| Aviso (`--notice`) de un agente con tarea | **Sí**, igual que un pedido |
| Entrega de una espera (`pr-checks`, `pr-merged`, `run`, `deploy`, `comment`, `task-deps`) | **Sí** |
| Continuación (E1–E4: también es una entrega de espera) | **Sí** |
| Respuesta (`kind = 'reply'`) | No |
| Mensaje de la persona | No |
| Reintento o reencolado de un `uncertain` | No: no se inserta una fila nueva |
| Pedido cancelado antes de correr | **Sí:** se contó al insertarse y no se descuenta |
| Mensaje sin tarea | No. Gasta el presupuesto de la cadena (`ACP_MAX_CHAIN`, 40 por mensaje de la persona) |

### 2.2 Composición real

Medido: los mensajes que cumplen la condición del trigger, sacados de los exportes. **Cotejado:** dan el mismo total que
`budget_used`, que sale del tablero.

| Tipo | #268 · Etapa 5.5 (605) | #489 · Etapa 6 (297) |
| --- | --- | --- |
| Avisos del coordinador | 135 (22 %) | 52 (18 %) |
| Avisos entre agentes | 211 (35 %) | 50 (17 %) |
| Pedidos del coordinador | 24 (4 %) | 41 (14 %) |
| Pedidos entre agentes | 96 (16 %) | 25 (8 %) |
| Entregas de checks de PR (`pr-checks`) | 117 (19 %) | **106 (36 %)** |
| Otras entregas (merge, corrida, deploy, comentario, dependencias) | 22 (4 %) | 23 (8 %) |
| Continuaciones | 0 | 0 |
| … de todo eso, cancelados antes de correr | 23 | 0 |

**Lectura:**
- En la 6, más de un tercio del presupuesto se fue en **rondas de CI**. Las tareas con más entregas de checks: #526 (27),
  #527 (12), #442 (9) y #410 (7).
- Los avisos bajaron de 57 % a 34 % (7A·8 §3).

### 2.3 ¿Es razonable que todo cuente igual?

**El propósito del tope.** `.env.example:270-274` dice: «contra el ping-pong en una tarea; solo la persona lo amplía».

**Por qué tiene sentido contar las entregas:**
- Cada entrega es un turno con su costo (7A·2: el turno es lo caro, no el mensaje).
- Si no contaran, una cadena de esperas no tendría techo.
- La guarda de bucle de esperas (3 resultados sin éxito del mismo `ref`, ACP_AGENTS §4h) corta las repeticiones
  idénticas, pero no las rondas sobre commits nuevos.

| Caso | ¿Razonable? | Por qué |
| --- | --- | --- |
| Entrega de checks = pedido de trabajo | Sí, para frenar | Un ciclo push → CI rojo → arreglo → push es exactamente la actividad autónoma que el tope tiene que acotar. El costo es que una etapa con mucho frontend lo agota antes |
| Aviso = pedido | Sí | Despierta un turno igual que un pedido |
| **Pedido cancelado = pedido** | **No** | No corrió y no gastó un turno. Es un arreglo chico: descontar al cancelar (§4, P3) |

---

## 3. Cómo dimensionar al aprobar

### 3.1 Los datos (medido)

**Tareas al aprobar:** las tareas, sin contar bugs, que existían una hora después de `scope-approved` (o de crear la raíz,
si no hay aprobación).

| Raíz | Tareas al aprobar | Historias | Hojas al final (bugs) | Usados | Usados por tarea al aprobar | Usados por hoja al final |
| --- | --- | --- | --- | --- | --- | --- |
| #268 Etapa 5.5 | 31 | 13 | 135 (62) | 605 | **19,5** | 4,5 |
| #489 Etapa 6 | 14 | 8 | 52 (23) | 297 | **21,2** | 5,7 |
| #199 Etapa 5 | 16 | 0 | 26 (3) | 226 | **14,1** | 8,7 |
| #801 Etapa 7 (en curso) | 9 | 2 | 15 (0) | 50 | 5,6 | 3,3 |
| #278, #574, #853, #192, #196, #234, #258 (objetivos chicos) | 0–5 | 0–2 | 1–15 | **13–38** | 3,4–13 | 2,5–13 |

**Por tarea** (#268 y #489, `requestsUsed`):

| Responsable · tipo | n | p50 | p90 | Máximo |
| --- | --- | --- | --- | --- |
| `@developer` · tarea | 47 | 3 | 17 | 46 (#526) |
| `@developer` · bug | 73 | 1 | 9 | 21 |
| QA · tarea | 37 | 0 | 12 | 23 |
| `@designer` · tarea | 9 | 1 | 9 | 9 |
| `@architect` · tarea | 9 | 0 | 7 | 7 |

El tope de tarea por defecto (40) solo lo pasaron #150 y #526: un release y un frontend con muchas capturas.

### 3.2 La regla más simple

> **Objetivo:** al aprobar el alcance, `max(150, 20 × tareas iniciales)`, redondeado al múltiplo de 50 siguiente.
> **Tarea:** el 40 por defecto. Las tareas de frontend con líneas de base visuales empiezan en 80.

**Qué habría pasado con la regla (estimado):**

| Raíz | Tope con la regla | Usados | Agotamientos evitados | Ampliaciones evitadas |
| --- | --- | --- | --- | --- |
| #268 | 650 | 605 | — (no hubo) | 5 de 5 |
| #489 | 300 | 297 (99 %) | 1, las 6,1 h | 3 de 3 |
| #199 | 350 | 226 | 1, las 10,5 h | 1 de 1 |
| Objetivos chicos | 150 (sin cambio) | ≤ 50 | — | — |
| #526 (tarea de frontend) | 80 | 46 | 1, los 43 min | 2 de 2 |

**Límites:**
- **n = 3** épicas de etapa, y la regla se ajustó sobre esos mismos datos.
- En #489 queda justa (99 %). **Con 25 por tarea** (350 para #489) habría margen; con 20 la cubre por 3 pedidos.
- Lo que conviene es **empezar con 20 y medir**.

**Lo que no cambia:** el tope sigue y la persona sigue siendo la única que amplía. La regla solo fija el valor inicial.

### 3.3 Dónde se aplica

| Opción | Toca | Costo |
| --- | --- | --- |
| **A. El coordinador propone el número en el mensaje de alcance («N tareas → tope M»), y la persona lo fija al aprobar** | Instrucciones: la skill `coordinar` | 0 |
| B. La pantalla de aprobación muestra el valor sugerido | Código S (diseño en #862) | S |
| C. El backend fija el tope al aprobar, según las tareas | Código | Medio. Decide por la persona: **descartada** |

---

## 4. Turnos costosos (solo diagnóstico)

**Medido:** 1 411 turnos de los cuatro agentes, del 12-10 al 12-18, más los de QA hasta el 12-21; 3 743 M de tokens.

| Medida | Valor |
| --- | --- |
| El 5 % más caro (71 turnos) | **44 %** de los tokens |
| … con efecto en el tablero, en GitHub o con respuesta a quien pidió | 69 de 71 |
| … de QA, trabajo según el transcript | 22 de 22 |

**Los 10 más caros en tokens.** Son implementación e investigación:
- frontends #526 y #527: 82 M en 66 min, 76 M, 69 M;
- #344, claims concurrentes: 66 M;
- validación de R43 (#497): 55 M y 44 M;
- continuidad #520: 53 M y 42 M;
- investigaciones S5 y S2: 49 M y 48 M.

**Los 10 más largos:**
- trabajo de frontend de `@developer`, de 63 a 86 min (#327, #404, #419, #527);
- validaciones de QA;
- **4 turnos de deploy de QA, de 60 a 65 min con solo 1–2 M de tokens:** el slot se ocupa sondeando backup y offhost del kit
  (7A·2 §1.3).

**Lectura:**
- No hay turnos caros improductivos: los caros son el trabajo más complejo.
- Lo que sí sobra es **duración sin tokens**: esperas dentro del turno de deploy. La salida es que el kit avise al terminar,
  como una espera, y no cortar el turno.
- Cortar por tokens a mitad de turno no se propone (pedido de la persona). Un turno así habría quedado `uncertain` y sin
  resultado, como el de 6,15 M de 7A·1 §1.2.

---

## 5. Aviso preventivo: qué dato necesita (para #862)

| Dato | Valor medido | Para qué sirve |
| --- | --- | --- |
| Ritmo máximo observado de consumo de un objetivo | #489: 150 pedidos en 5,5 h (22:23 → 03:56Z), ≈ 27 por hora | El margen que da un umbral |
| Anticipación real de #489 | 75 % → 2,5 h antes · 90 % → 44 min antes. **De madrugada** | Por qué un aviso solo no alcanza |
| Umbral sugerido | **80 % del objetivo**: al ritmo máximo, ≈ 1 h de margen sobre 150 y bastante más con topes dimensionados | Cuándo avisar |
| A quién | **A la persona**, la única que amplía, por Pendientes con push. Y al coordinador en `st status`, para que avise o reordene | — |
| Ampliaciones reales | 9 de 9 en épicas de etapa (5, 5.5 y 6) fueron **+100**, la opción más grande del selector (`taskActions.ts:515`: 25 / 50 / 100). En #489 hicieron falta **3 seguidas en 4 min** para llegar a +300 | Que el selector ofrezca un salto proporcional al tope (+50 % o ×2), o un valor libre |
| Tareas que agotan su tope de tarea | #150 (release) y #526 (frontend con capturas) | El tope de tarea por tipo |
| Retenidas por presupuesto | 16 en total, todas `pr-checks`: 15 de objetivo y 1 de tarea | Lo que la persona encuentra al despertarse |

---

## 6. Propuestas

| # | Problema demostrado | Evidencia · confianza | La solución más simple | Alternativas | Riesgos | Métrica de éxito | Toca |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | El tope por defecto no alcanza para una etapa; se agota de noche o exige ampliaciones manuales | 2 agotamientos (16,6 h en total); 9 ampliaciones de +100 · alta | **Dimensionar al aprobar:** `max(150, 20 × tareas iniciales)` propuesto por el coordinador y fijado por la persona | Pantalla con el valor sugerido (#862); el backend lo decide (descartado) | Más margen para una cadena descontrolada. Mitigado por el tope de tarea (40), la guarda de bucle y el tope diario de continuaciones | Agotamientos y ampliaciones por etapa: hoy 1–2 agotamientos y 3–5 ampliaciones | Instrucciones (`coordinar`) |
| P2 | Las rondas de CI se comen el objetivo | `pr-checks` = 36 % del de la Etapa 6; las 15 retenidas · alta | Correr localmente el e2e que falló antes de volver a pushear, y una espera por ronda (7A·2 O1). Tope de tarea de 80 para frontend con capturas | Que `pr-checks` de un mismo PR cuente una vez por head (código S; debilita el freno) | Que no se cumpla | Entregas de checks por tarea (p90) y su parte del objetivo | Instrucciones; configuración del tope de tarea |
| P3 | Los pedidos cancelados gastan presupuesto sin correr | 23 de 605 en la 5.5 (3,8 %) · alta (código + cotejo) | Descontar 1 de la tarea y de la raíz al cancelar un `pending` | Dejarlo así: su peso bajó a 0 en la 6, al no haber ventanas de deploy | Un descuento fuera del trigger. Tiene que ir en la misma sentencia que la cancelación (invariante de `AcpAgents`) | Cancelados contados = 0 | Código XS |
| P4 | Sin aviso antes de agotarse | #489: nadie se enteró hasta la mañana · media (un caso) | Aviso al 80 % a la persona por Pendientes y push; dato en `st status` | Ninguno; o solo dimensionar (P1) | Ruido si los topes quedan chicos | Ampliaciones hechas antes del 100 % | Código S (diseño en #862) |
| P5 | Turnos de deploy largos y baratos | 4 turnos de 60–65 min con 1–2 M · alta | Que el kit avise al terminar backup y offhost, como una espera (7A·2) | Cortar el turno: descartado | — | Minutos de slot en deploy | Kit (A) |

---

## 7. Sin medir

| Qué | Por qué | Qué haría falta |
| --- | --- | --- |
| Pedidos rechazados con 409 por presupuesto | No se guardan: el `INSERT` no ocurre | Un contador o un evento (E7-DATOS no lo tiene) |
| Composición del consumo en `piloto-activo` y `posterior` para los otros agentes | Los exportes terminan el 12-18 | E7-DATOS v2, P3 |
| Si la regla de 20 por tarea sirve para la Etapa 7 | En curso (50 de 150) | El cierre de la etapa |
| Tokens por pedido del presupuesto | Un pedido no tiene precio fijo (los turnos varían 100×) | — |

**Guiones,** en la biblioteca, sin datos:
- `budget.cjs`: composición por raíz;
- la lista de agotamientos con su tiempo parado.

Están en shared:1144, junto con los de 7A·8.

— `@qa` (Shared Terminal)
