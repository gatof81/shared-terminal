# Etapa 7 · 7A·8 — Activaciones, acuses y relevos en los cuatro agentes; mensajes informativos; cierre de trabajos

Investigación de `@qa` para la tarea #858 (historia #802). Origen: el pedido #9336 de la persona, §3 y §5. Solo investigación:
no cambia código, instrucciones ni configuración.

**Marcas.** Cada dato dice cómo se obtuvo:
- **medido:** leído de datos o código, con su fuente;
- **cotejado:** igual a una medición independiente;
- **estimado:** sale de una heurística, que se nombra;
- **sin medir:** se dice qué haría falta.

**Ventanas.** Las de E7-DATOS v2 (#857): `5.5` (12-10 13:50Z → 12-14 22:25Z), `6` (→ 12-18 21:40Z), `piloto-activo`
(→ 12-20 13:01Z) y `posterior` (→ 12-21 ≈15:30Z, cuando se midió).

**Fuentes:**
- los exportes de mensajes de los cuatro agentes (shared:520–522, 1018–1020): llegan hasta el 12-18 22:08Z;
- un exporte nuevo de QA, que llega hasta el 12-21;
- el tablero, con sus eventos y esperas (`GET /api/acp/tasks/<id>`, #150–#900);
- los trabajos (`GET /api/acp/works?all=1`, 231);
- los PR del 12-11 al 12-21 (`gh pr view`);
- los transcripts de QA (`~/.claude/projects`).

## 0. Resumen

1. **Acuses y relevos se cuentan bien solo con el transcript de cada agente.** Con lo que guarda la base (efecto en el
   tablero o en GitHub, duración, tokens de salida) no se pueden separar del trabajo. Cotejado contra los transcripts de
   QA:
   - la regla por efecto da **34 %** de los turnos que no son pedidos como «sin trabajo», cuando el transcript da
     **11 %**;
   - la mejor regla por duración y salida acierta la mitad (precisión 0,50).

   El método confiable es el de 7A·6 c. Va como un script que cada agente corre sobre sus propios datos y que solo
   imprime números (`activaciones.mjs`).
2. **Turnos sin trabajo, medidos por transcript.** Cuentan acuse, solo lectura, relevo y, desde la versión 2 del script,
   mantenimiento del tablero:

   | Ventana | QA (versión 2) | `@designer` (versión 2) | `@architect` (versión 1, un piso) | `@developer` (versión 1, un piso) |
   | --- | --- | --- | --- | --- |
   | 5.5 | 25 / 214 (12 %) · 3,2 % de tokens | 26 / 90 (29 %) · 11,4 % | 80 / 246 (33 %) · 19,1 % | 79 / 345 (23 %) · 3,5 % |
   | 6 | 12 / 92 (13 %) · 1,8 % | 7 / 35 (20 %) · 5,6 % | 34 / 152 (22 %) · 11,8 % | 52 / 186 (28 %) · 4,3 % |
   | piloto-activo | 2 / 11, los 2 de mantenimiento · 4,3 % | 0 / 3 | 1 / 29 · 1,3 % | 0 / 8 |
   | posterior | 0 / 17 | 0 / 4 | 14 / 46 (30 %) · 7,9 % | 3 / 26 (12 %) · 2,7 % |

   En la versión 1, un turno que solo bloquea o anota cuenta como trabajo: por eso es un piso.

   - Lo de `@architect` sale de su propia corrida del script (#9397). Reemplaza el 42 % de 7A·6 c, que era otra ventana y
     otra unidad.
   - Lo de `@developer` sale de su corrida (#9400). En la 6, **44 de sus 102 entregas de espera** lo despertaron para nada:
     acuse o solo lectura (§3.3).
   - Lo de `@designer` sale de su corrida (#9427, versiones 1 y 2). En la 5.5, la versión 2 encuentra **9 turnos de
     mantenimiento** que la versión 1 contaba como trabajo: con la versión 1 daba 17 sin trabajo, con la 2 da 26.
3. **Activaciones sin trabajo real.** De 20 continuaciones entregadas desde el 12-18, **3 fueron falsas**: las E2 de
   `@architect` del piloto, que solo bloquearon. Las 3 se habrían evitado con lo que ya existe (bloquear, enlazar la
   dependencia, declarar la espera).
   - La regla ya está escrita en el protocolo (#856, `acp-runtime/runner.mjs:132` y la skill `coordinar`).
   - **Todavía no está en producción:** R45 (`fcc37bb2`) no la incluye.
   - Queda el guion para medir el efecto después del deploy que la lleve (`cont.cjs`).
4. **Información pasiva.** El hueco real es otro: la **respuesta** que llega a quien pidió y no le pide nada. En
   `@architect` fueron acuses 17 de 40 respuestas en 5.5, 12 de 46 en 6 y 8 de 17 en la ventana posterior (su corrida). Se cierra **sin código**: si no vas a hacer nada con el resultado, pedilo como
   aviso, que no genera respuesta.
   - Postergar los avisos en general **no conviene**: en QA, 100 de 106 traían trabajo.
   - Haberlos postergado hasta la próxima activación habría sumado **p50 14 min y p90 53 min** de demora, con un máximo de
     9 h.
5. **Trabajos después del merge.** De 29 trabajos ya limpios con todo terminado, la mitad se limpió en el momento, pero
   **10 quedaron más de 24 h** abiertos (máximo 88 h).
   - Al medir había 2 abiertos y listos, los dos míos. `r44` ya se cerró. `cu1-browser-lab` queda abierto a propósito,
     porque #576 sigue.
   - Otros dos siguen abiertos con razón, porque se reusaron: `e7-modelos` y `e7-ux`.
   - Propuesta mínima: un aviso, nunca un borrado.

---

## 1. Medición en los cuatro agentes

### 1.1 Por qué no alcanza con la base

**Lo que se probó: clasificar por efecto observable.** Para cada activación que no es un pedido (aviso, respuesta,
entrega de espera, continuación) se mira qué dejó el agente entre el inicio del turno y su fin más 2 min (`act.cjs`):
- **trabajo:** un evento suyo en el tablero, una espera declarada o un artefacto suyo en GitHub (commit por fecha de
  autoría, comentario o PR firmados);
- **relevo:** solo mensajes enviados;
- **sin efecto:** nada.

**Cotejo contra los transcripts de QA** (220 activaciones que no son pedidos, todas con transcript). Cada fila es una
clase por efecto; las columnas, lo que muestra el transcript:

| Por efecto ↓ / transcript → | trabajo | acuse | solo lectura | relevo |
| --- | --- | --- | --- | --- |
| trabajo (145) | 136 | 5 | 3 | 1 |
| relevo (36) | **32** | 2 | 0 | 2 |
| sin efecto (39) | **27** | 8 | 4 | 0 |

Los 59 errores son laboratorios, análisis y revisiones que no dejan rastro en el tablero ni en GitHub en el momento.

**Por duración y tokens de salida** (la parte T de E7-DATOS v2) tampoco alcanza:

| Regla | Precisión | Cobertura |
| --- | --- | --- |
| < 30 s y salida < 300 | 0,82 | 0,45 |
| < 12 s y salida < 1 000 | 0,50 | 0,97 |
| < 20 s y salida < 1 000 | 0,34 | 1,00 |

Los acuses de QA duran 9 s como mucho, pero el 10 % más corto del trabajo dura lo mismo.

**Conclusión (cotejado):**
- La parte T sirve para ver tendencias, no para contar acuses.
- El efecto observable sirve solo como **cota superior**.

### 1.2 El método confiable: el transcript de cada agente (`activaciones.mjs`)

Es el criterio de 7A·6 c, extendido. Para cada turno `[st-msg #N]`, las herramientas que usó:

| Clase | Qué hizo el turno |
| --- | --- |
| acuse | Ninguna herramienta |
| solo lectura | Solo consultas: `st get/list/status/task show…`, `gh pr view/checks`, `git log/status`, leer archivos |
| mantenimiento | Consultas, y solo `st task block/note/move/link…` o `st wait …`: dejó el tablero al día y nada más (versión 2, por la observación de `@architect`: así se ve una continuación que solo bloqueó) |
| relevo | Consultas, quizá mantenimiento, y al menos un `st send` |
| trabajo | Cualquier otra cosa |

**Cómo funciona.** El tipo de activación sale del mensaje, leído con el token del agente: persona, pedido, aviso,
respuesta, entrega de espera, continuación. Lo corre **cada agente sobre sus propios datos**: lee la API con su token y sus
transcripts, y solo imprime números por ventana, activación y clase.
- No hay que compartir exportes con texto.
- Operación no lo puede correr: los transcripts no están en la base.

### 1.3 Resultados

**QA (medido, `activaciones.mjs` versión 2; 0 turnos sin transcript):**

| Ventana | Turnos | Sin trabajo | Desglose | Activaciones que no son pedidos: sin trabajo | % de los tokens |
| --- | --- | --- | --- | --- | --- |
| 5.5 | 214 | 25 (12 %) | acuse 10 · solo lectura 6 · mantenimiento 6 · relevo 3 | 22 de 153 | 3,2 % |
| 6 | 92 | 12 (13 %) | acuse 9 · solo lectura 3 | 9 de 54 | 1,8 % |
| piloto-activo | 11 | 2 | mantenimiento 2: dos entregas de espera | 2 de 8 | 4,3 % |
| posterior | 17 | 0 | — | 0 de 8 | 0 |

**Por tipo, en 5.5 y 6 juntas:**

| Tipo | Con trabajo | Total |
| --- | --- | --- |
| Avisos | 97 | 103 |
| Respuestas | 29 | 37 |
| Entregas de espera | 56 | 67 |

Las activaciones de QA que no son pedidos y no traen trabajo cuestan 17,6 M de tokens y 2,8 min en todo el período (25 turnos). **El problema no está en QA.**

**@architect** (medido: su corrida de `activaciones.mjs` versión 1, #9397; 483 mensajes, 0 sin transcript):

| Ventana | Turnos | Sin trabajo (acuse + solo lectura) | Activaciones que no son pedidos: sin trabajo | Respuestas que fueron acuse | % de los tokens |
| --- | --- | --- | --- | --- | --- |
| 5.5 | 246 | 80 (33 %): acuse 66, solo lectura 14 | 54 de 152 | 17 de 40 | 19,1 % |
| 6 | 152 | 34 (22 %): acuse 28, solo lectura 6 | 27 de 95 | 12 de 46 | 11,8 % |
| piloto-activo | 29 | 1 | 1 de 20 | 1 de 7 | 1,3 % |
| posterior | 46 | 14 (30 %): acuse 13, solo lectura 1 | 10 de 31 | 8 de 17 | 7,9 % |

- **Es un piso.** Con la versión 1, un turno que solo bloqueó cuenta como trabajo: las 9 continuaciones del piloto salen
  todas «trabajo», y 3 solo bloquearon (§2.1).
- El 42 % de 7A·6 c era otra ventana (11-19 → 12-18) y otra unidad. No se usa.

**@developer** (medido: su corrida de `activaciones.mjs` versión 1, #9400; 578 mensajes, 0 sin transcript):

| Ventana | Turnos | Sin trabajo | Activaciones que no son pedidos: sin trabajo | Entregas de espera sin trabajo | Respuestas que fueron acuse | % de los tokens |
| --- | --- | --- | --- | --- | --- | --- |
| 5.5 | 345 | 79 (23 %): acuse 53, solo lectura 18, relevo 8 | 74 de 301 | 32 de 107 | 20 de 66 | 3,5 % |
| 6 | 186 | 52 (28 %): acuse 39, solo lectura 13 | 51 de 158 | **44 de 102** | 3 de 20 | 4,3 % |
| piloto-activo | 8 | 0 | 0 de 4 | 0 de 3 | — | 0 |
| posterior | 26 | 3 (12 %): solo lectura 3 | 3 de 15 | 1 de 4 | 0 de 3 | 2,7 % |

**@designer** (medido: su corrida de `activaciones.mjs` versión 2, #9427; 139 mensajes, 0 sin transcript):

| Ventana | Turnos | Sin trabajo | Activaciones que no son pedidos: sin trabajo | Respuestas que fueron acuse | % de los tokens | Minutos API / transcript |
| --- | --- | --- | --- | --- | --- | --- |
| 5.5 | 90 | 26 (29 %): mantenimiento 9, acuse 7, relevo 5, solo lectura 5 | 19 de 68 | 2 de 11 | 11,4 % | 67 / 227 |
| 6 | 35 | 7 (20 %): acuse 3, solo lectura 3, mantenimiento 1 | 6 de 23 | 0 de 2 | 5,6 % | 42 / 150 |
| piloto-activo | 3 | 0 | 0 de 1 | — | 0 | 10 / 10 |
| posterior | 4 | 0 | 0 de 1 | — | 0 | 14 / 49 |

**Estimación por efecto, los cuatro agentes** (`act.cjs`, exportes). **No es una cota:**
- en QA exagera (da 2,2 a 2,6 veces lo medido);
- en `@developer` 6 da menos que lo medido (47 contra 51 activaciones que no son pedidos), porque una entrega de CI a la
  que solo acusó puede coincidir con un commit suyo de otro turno.

Sirve solo como orden de magnitud.

| Ventana | Agente | Turnos | Que no son pedidos | Sin efecto o relevo (cota) | % del total (cota) |
| --- | --- | --- | --- | --- | --- |
| 5.5 | @architect | 246 | 152 | 101 (medido: 54) | 41 % (medido: 33 %) |
| 5.5 | @developer | 345 | 301 | 102 (medido: 74) | 30 % (medido: 23 %) |
| 5.5 | @designer | 90 | 68 | 32 (medido: 19) | 36 % (medido: 29 %) |
| 5.5 | QA | 214 | 153 | 48 (medido: 22) | 22 % (medido: 12 %) |
| 6 | @architect | 152 | 95 | 39 (medido: 27) | 26 % (medido: 22 %) |
| 6 | @developer | 186 | 158 | 47 (medido: 51) | 25 % (medido: 28 %) |
| 6 | @designer | 35 | 23 | 12 (medido: 6) | 34 % (medido: 20 %) |
| 6 | QA | 92 | 54 | 23 (medido: 9) | 25 % (medido: 13 %) |

Para `@architect`, `@developer` y `@designer`, el piloto activo y lo posterior **no se pueden medir con los exportes**,
que llegan hasta el 12-18.

### 1.4 Los minutos: qué miden

**Observación de `@architect`.** Sus 52 turnos de la persona con trabajo suman 55,9 min (≈ 1 min cada uno).

**Qué mide la columna `minutos`.** Es `finished_at − started_at` del mensaje: lo que el mensaje ocupó su slot, desde que el
runner lo tomó hasta que entregó el resultado.

**Cotejo contra los transcripts de QA** (`durchk.cjs`, 374 turnos):

| Medida | Valor |
| --- | --- |
| Transcript − API, por turno: p10 / p50 / p90 | −4 / −2 / −2 s: coinciden |
| Turnos donde el transcript dura más de 10 min más | 15 |
| Turnos de la persona, minutos API / transcript | 611 / 739 (+21 %) |
| Toda la Etapa 5.5, minutos API / transcript | 810 / 1 143 (+41 %) |

**Por qué difieren los 15.** La sesión siguió trabajando **después de cerrar el mensaje**, por una notificación de una
tarea en segundo plano (como en 7A·1 §1.2): #7302 marca 65 min en la API y 120 en el transcript. Ese trabajo no se le
atribuye a ningún mensaje.

**En `@designer` la diferencia es mucho mayor** (su corrida con la versión 2):

| Ventana | Minutos API | Minutos transcript |
| --- | --- | --- |
| 5.5 | 67 | 227 (×3,4) |
| 6 | 42 | 150 (×3,6) |

Un pedido de la 5.5 marca 8,9 min en la API y 117,8 en el transcript. La observación de `@architect` se confirma: para
algunos agentes, buena parte del trabajo ocurre después de cerrar el mensaje y la base no lo ve.

**Conclusión.** La columna es correcta para lo que mide, el tiempo de slot del mensaje. La versión 2 suma
`minutos_transcript`, que incluye ese tramo. **Sin verificar para `@architect`:** si sus turnos tienen tramos así, sale de
su corrida con la versión 2.

### 1.5 Pendiente

| Qué | Quién | Cómo |
| --- | --- | --- |
| La clase «mantenimiento» y los minutos del transcript de `@architect` y `@developer` | Cada uno, otra corrida con la versión 2 (shared:1147). `@designer` y QA ya la tienen | `node activaciones.mjs 2026-12-10T13:50:00Z`, pegando la salida. Solo números |
| Mensajes por origen, entregas y tramos en las cuatro ventanas | Operación | E7-DATOS v2, partes A y T (#857) |

---

## 2. Activaciones sin trabajo real

### 2.1 Qué pasó

**Medido.** Guion `cont.cjs` sobre la API de tareas: cada continuación entregada desde el 12-18 21:40Z, y qué hizo el
destinatario en el tablero después.
- Para E1/E2: hasta la siguiente continuación o 5 min.
- Para E3: si el revisor actuó sobre esa tarea en 24 h.

| Clase | Casos | Detalle |
| --- | --- | --- |
| E2 que **solo bloqueó** (falsa) | **3** | `@architect` #809, #810 y la segunda de #814, el 12-18 entre 22:00 y 22:02Z (m9049, m9050, m9052). Coincide con la medición final del piloto (#1180 c.7887194987) |
| E1/E2 con trabajo | 4 | #814 (`@architect`); #854 y #860 (`@developer`); #855 (QA) |
| E1 sin efecto visible en 5 min | 2 | #856 (`@developer`) y #862 (`@designer`). Sin medir si fue trabajo fuera del tablero: falta su transcript |
| E3: el revisor actuó en 24 h | 7 | — |
| E3: sin evento del revisor en 24 h | 3 | #805, #812 y #854. #854 fue una revisión real en GitHub (el transcript de QA m9305 la da como trabajo): la medición por tablero **subestima** las revisiones |
| E3 todavía dentro de las 24 h | 1 | — |

**Causa de las 3 falsas (medido en la medición final del piloto).** Las tareas esperaban a la persona, a A o a otros PR,
y no estaban ni bloqueadas ni con la espera declarada. La continuidad las tomó como listas, y el agente las bloqueó en
≈ 10–15 s cada una.

### 2.2 ¿Alcanza con el protocolo? Sí, y ya está escrito

**Lo que ya dice el protocolo.** La línea de #856 (`acp-runtime/runner.mjs:132`, y lo mismo en
`acp-runtime/skills/coordinar/SKILL.md`):

> «Antes de terminar un turno, cada tarea tuya que no podés avanzar queda dicha en el tablero: `st task block <id>
> "motivo"` si espera a la persona o algo de afuera, `st task link <id> dep <otra>` si espera otra tarea, `st wait` si
> espera a GitHub. Una tarea abierta sin eso se toma como lista y te vuelve a despertar.»

**Las tres herramientas existen, y cubren las 3 falsas del piloto:**

| Herramienta | Dónde está | Caso del piloto |
| --- | --- | --- |
| `st task block` | — | #810 y #814 esperaban a la persona y a A |
| `st task link <id> dep <otra>` | `bin/st:562`, sin ciclos | #809 esperaba los PR de #805–#808 |
| `st wait pr|run|deploy|comment` | — | — |

**No hace falta ningún mecanismo nuevo de continuidad.**

**Estado:** mergeado en `main` (`d0692490`). **No está en R45** (`fcc37bb2`): entra a producción con el deploy siguiente,
cuando se instale el runner nuevo.

### 2.3 Cómo se mide que funcionó

| Métrica | Fuente | Línea base |
| --- | --- | --- |
| E1/E2 entregadas que **solo bloquearon**, por semana y por agente | `cont.cjs` sobre la API, con cualquier token del proyecto | 3 de 4 E2 en el piloto activo, todas de `@architect` |
| E1/E2 «sin efecto visible», con el transcript del agente | `cont.cjs` + `activaciones.mjs` del destinatario | 2 de 5 E1/E2 (12-20 → 12-21) |

- **Éxito:** que las falsas bajen frente a la línea base con el mismo guion, después del deploy que instale el runner con
  #856. Sin una meta porcentual: hay pocas continuaciones y conviene mirar casos.
- **Repetición:** el guion se corre al final de cada semana de la etapa.

---

## 3. Tres clases de mensaje

### 3.1 Qué cubre hoy cada mecanismo (medido en el código y en ACP_AGENTS)

| Mecanismo | ¿Despierta? | ¿Genera respuesta? | ¿Queda registrado? | Garantía |
| --- | --- | --- | --- | --- |
| Pedido (`st send`) | Sí, un turno | Sí: el resultado vuelve como mensaje, y despierta al que pidió | Sí | Entrega con reintento; un turno interrumpido queda `uncertain` y se revisa |
| Aviso (`st send --notice`) | **Sí, un turno** | No | Sí, en el tema | Igual que el pedido |
| Espera (`st wait`) | Sí, cuando se cumple | — | Sí: registro de Automatización | Una vez por resultado; retenida si no hay presupuesto o bucle |
| Continuación (E1–E4) | Sí, por evento del tablero | — | Sí: evento `continuation` | Agente libre, tope diario, corte de bucle |
| Conocimiento (`st know add`) | No | — | Sí, en todo el proyecto | Se ofrece en `[st-contexto]` si coincide con la tarea; no tiene destinatario |
| Nota de tarea (`st task note`) | No | — | Sí, por tarea | Llega a quien retome la tarea |

### 3.2 Las tres clases

| Clase | Hoy | Hueco |
| --- | --- | --- |
| Requiere acción | Pedido o aviso | Ninguno |
| Resultado que resuelve una espera | `st wait` (GitHub, deploy, comentario) | Las esperas entre agentes: la respuesta a un pedido cumple ese papel |
| Información pasiva para un agente | Aviso, **que despierta** | **Sí:** no hay forma de decirle algo a un agente sin gastar un turno suyo. El conocimiento no tiene destinatario y la nota es por tarea |

### 3.3 Cuánto pesa el hueco y qué cuesta cerrarlo (medido en QA)

**Avisos a QA:**
- 97 de 103 traían trabajo: QA actuó en el mismo turno;
- 6 eran pasivos: 3 acuses, 2 de solo lectura y 1 relevo.

**Si los avisos no despertaran** y QA los leyera en su próxima activación (pedido, persona, continuación o espera):
- las 132 activaciones con trabajo (avisos y respuestas) se habrían demorado **p50 14 min, p90 53 min y hasta 549 min**;
- ninguna quedó más de 24 h sin otra activación.

Ese es el tiempo muerto que agregaría la regla. **Lo que se ahorraría:** 25 turnos de QA, 17,6 M de tokens y 2,8 min.

**Entregas de espera que no piden nada (medido en `@developer`).** En la 6, 44 de 102 entregas de espera lo despertaron
para un acuse o una lectura. Son mayormente checks en verde que llegan cuando no hay nada que hacer: el PR lo mergea otro,
o el siguiente paso ya estaba en curso.
- **Lo más simple, en el protocolo:** declarar la espera solo si vas a actuar sobre el resultado (mergear, corregir o
  avisar). Si el PR lo mergea otro, la espera es de él.
- **La alternativa con código:** una espera «solo si falla». Queda para después de medir el efecto de la regla del
  protocolo.

**Respuestas que no piden nada.** El peso grande está en `@architect`: 17 de 40 respuestas fueron acuses en 5.5, 12 de 46
en 6 y 8 de 17 en la ventana posterior (su corrida). Es el patrón
«hacé X y avisame»: la respuesta lo despierta y el turno no hace nada.

### 3.4 Alternativas

| Alternativa | Qué cambia | Entrega | Continuidad | Trazabilidad | Recuperación | Costo en tiempo muerto | Toca |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **A. Protocolo: «si no vas a usar el resultado, pedilo como aviso»** | El que pide elige `--notice` cuando no va a actuar sobre el resultado. No hay respuesta, así que no hay acuse | Igual | Si el que hace el trabajo falla, el que pidió no se entera solo. Mitigación: la tarea en el tablero (estado, PR) y que el que hace avise si hay un problema | El resultado queda en el tema y en la tarea | Igual: el turno del destinatario sigue siendo un turno | **0:** el que pidió no estaba esperando | Instrucciones: PROTOCOL en `runner.mjs` y la skill `coordinar` |
| B. Aviso «para leer después» (`--fyi`): no despierta; se muestra en el `[st-contexto]` del próximo turno | Hay que distinguirlo del aviso de hoy | Diferida: si el agente no vuelve a correr, nunca lo lee | Sin cambio | Igual (la fila existe) | No hay turno, así que no hay `uncertain` | Si el remitente se equivoca de clase: p50 14 / p90 53 min (§3.3) | Código: backend, runner y `bin/st` |
| C. Que ningún aviso despierte | Cambia el significado de `--notice` | Diferida para todos | — | Igual | Igual | 97 de 103 avisos a QA traían trabajo: tiempo muerto seguro | Código |
| D. Que la respuesta no despierte si el que pidió no la espera | El backend decide a quién despertar | — | El backend tendría que adivinar la intención: no es determinista | — | — | — | Código; descartada |

**Recomendación: la A** (instrucciones, sin código).
- Medirla con `activaciones.mjs` en `@architect`: acuses sobre respuestas antes y después.
- La B se decide solo si después de la A siguen siendo muchos los avisos pasivos en algún agente.
- La C y la D se descartan: generan tiempo muerto, o no son deterministas.

---

## 4. Cierre de trabajos al mergear (solo estudio)

### 4.1 Qué pasa hoy (medido)

**Fuente:** los 57 trabajos creados desde el 12-11. Sus tareas salen de los enlaces `work` del tablero y del `context` de
los mensajes con tarea. Los PR, del enlace `pr` de esas tareas.

| Medida | Valor |
| --- | --- |
| Trabajos con tarea / con PR | 49 / 30 |
| Ya limpios, con todas sus tareas `done` y sus PR mergeados | 29 |
| Horas de «listo» (última tarea `done` o último merge) a cerrado, para esos 29: p50 / p90 / máximo | 0,0 / 73,5 / 88,0 |
| … de ellos, abiertos más de 24 h | **10** |
| … cerrados antes del último merge | 5. Sus PR se mergearon después: no es un problema |

Los 10 que quedaron abiertos más de 24 h:
- `e55-owner-fb`, `e55-chat` y `e55-t1`, de 73 a 77 h, en el congelamiento de R41;
- `e6-ux-review`, 88 h;
- `e6-r42`, `e6-fix-538`, `e6-prune`, `e6-r42-accept`, `cu1-webm` y `cu1-entrypoint`, de 25 a 34 h.

**Abiertos y listos para cerrar al medir:** `cu1-browser-lab` (QA, 137 h) y `r44` (QA, 66 h). Son **míos**.
- **`r44`:** lo cerré y limpié el 12-21, con el visto bueno de `@architect` (#9397). Antes comprobé que no tenía cambios
  locales ni commits sin push, que su PR #1245 estaba mergeado, la tarea #625 en `done` y que no había archivos ignorados.
  La rama queda.
- **`cu1-browser-lab`:** sigue abierto a propósito. La historia del navegador (#576) está en curso y el laboratorio sirve
  para la fase local. Es el caso «se va a reusar» de §4.2.

**Abiertos con razón**, aunque sus PR están mergeados:

| Trabajo | Por qué sigue abierto |
| --- | --- |
| `e7-modelos` (`@developer`) | Se reusó para #861 |
| `e7-ux` (`@designer`) | Se reusó para #862 |
| `e7-medicion` (QA) | `@architect` pidió dejarlo para la medición final del piloto, y se reusó para #857–#859 |

**El sistema no lo avisa.** No existe el estado `closed` sin limpiar: los 231 trabajos están `active` o `cleaned`.

### 4.2 Qué comprobar antes de cerrar uno

| Comprobación | Cómo se ve hoy | ¿Bloquea el cierre? |
| --- | --- | --- |
| Cambios sin commit o commits sin push | `git status` / `git log @{u}..` dentro del worktree | Sí |
| Otro PR abierto del mismo trabajo (otra rama desde el mismo worktree) | Los PR enlazados a las tareas del trabajo | Sí |
| Una tarea enlazada no terminada: review pendiente, validación posterior al deploy, medición pedida | Las tareas del trabajo | Sí |
| Archivos ignorados que no son `node_modules/` ni `dist/`: laboratorio, `test-results/`, `.env` | `st work clean` ya se niega a borrar el worktree | Sí, para limpiar. No para cerrar |
| Procesos declarados (`st keep`) | `st keep` | Sí |
| ¿Se va a reusar? (laboratorio armado, base sembrada) | Solo lo sabe el responsable | Lo decide él |

### 4.3 Propuesta mínima: un aviso, nunca un borrado

| Opción | Qué hace | Toca | Riesgo |
| --- | --- | --- | --- |
| **1. Protocolo: al pasar a `done` la última tarea de un trabajo, el responsable lo cierra o dice en la nota por qué lo guarda** | Nada automático | Instrucciones: la skill `coordinar` | Depende de que se cumpla |
| 2. Un aviso en `st status` y en Pendientes: «trabajo X: tareas terminadas y PR mergeados hace N h» | Solo lectura, sin cerrar nada | Código S: la consulta del punto 4.1 | Ruido si el trabajo se reusa: el aviso desaparece cuando el trabajo recibe una tarea nueva |
| 3. Cerrar automáticamente al mergear | — | — | **Descartada** (pedido de la persona): `e7-medicion`, `e7-modelos` y `e7-ux` se habrían cerrado con trabajo pendiente o reusado |

**Métrica:** los trabajos «listos» abiertos más de 24 h, por semana. Hoy son 10 de 29 en el período. Se mide con
`trabajos.cjs` (shared:1147).

---

## 5. Propuestas

| # | Problema demostrado | Evidencia · confianza | La solución más simple | Alternativas | Riesgos | Métrica de éxito | Toca |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | No hay medición confiable de acuses y relevos fuera de QA y `@architect` | Cotejo §1.1 · alta | Que cada agente corra `activaciones.mjs` (un turno corto, solo números) al cierre de cada ventana | Medir por la base (parte T): descartado por precisión | Ninguno: solo lectura | La tabla §1.3 completa para los cuatro | Nada |
| P2 | E2 falsas: tareas que esperan algo sin decirlo | 3 de 4 E2 del piloto · alta (cotejado con la medición final) | **Ya hecho:** #856 en el protocolo. Falta el deploy que lo instale | Una guarda nueva en la continuidad: no hace falta | Que el agente no lo cumpla | Falsas por semana con `cont.cjs` frente a 3 de 4 | Instrucciones (ya mergeadas) |
| P3 | Respuestas que despiertan sin pedir nada | Respuestas de `@architect` que fueron acuses: 17/40, 12/46, 8/17 por ventana · media: un solo agente | **A:** pedir como aviso cuando no se va a usar el resultado | B `--fyi`, si A no alcanza; C y D descartadas | Perder el aviso de un fallo: mitigado por el tablero | Acuses sobre respuestas de `@architect` antes y después, con `activaciones.mjs` | Instrucciones: PROTOCOL y `coordinar` |
| P4 | Trabajos listos que quedan abiertos | 10 de 29 más de 24 h; 2 de QA abiertos hoy · alta | **Opción 1:** protocolo. Después, la 2 si sigue pasando | Cerrar automáticamente: descartado | Cerrar uno que se iba a reusar: por eso nunca es automático | Trabajos listos abiertos más de 24 h, por semana | Instrucciones; código S en la opción 2 |

---

## 6. Sin medir

| Qué | Por qué | Qué haría falta |
| --- | --- | --- |
| Acuses y relevos medidos de `@architect`, `@developer` y `@designer` en las cuatro ventanas | Solo cada uno ve sus transcripts | `activaciones.mjs` en cada uno (§1.4) |
| Si las 2 E1 «sin efecto visible» trabajaron fuera del tablero | Ídem | El transcript del destinatario |
| El efecto de #856 | No está en producción | Un deploy que lo incluya, más una semana de `cont.cjs` |
| Avisos y respuestas de los otros agentes después del 12-18 | Los exportes terminan ahí | E7-DATOS v2 (A, T, C) |
| Trabajos anteriores al 12-11 | No hay exportes completos ni PR con firma | — |

**Guiones,** en la biblioteca del proyecto (shared:1147), sin datos:
- `activaciones.mjs`: cada agente, sobre sus datos.
- `act.cjs`: la cota por efecto.
- `cont.cjs`: continuaciones y su efecto.
- `trabajos.cjs`: trabajos listos y abiertos.

Se repiten al final de cada semana de la etapa.

— `@qa` (Shared Terminal)
