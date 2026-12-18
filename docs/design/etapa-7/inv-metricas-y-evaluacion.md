# Etapa 7 · 7A·1 — Métricas actuales, su confiabilidad y marco de evaluación

Investigación de `@qa` para la tarea #805 (historia #802, épica #801, coordinación en el issue #1246). No cambia
código, configuración ni producción.

**Etiquetas de cada dato:**
- **MEDIDO:** sale de datos o código, y se cita la fuente.
- **ESTIMADO:** sale de una heurística, y se dice cuál.
- **SIN MEDIR:** falta la fuente, y se dice qué haría falta (§6).

**Períodos:**
- Etapa 5.5: 2026-12-10 13:50Z → 12-14 22:25Z (104,6 h). Es el mismo período de la línea base de la Etapa 6
  (`docs/design/etapa-6/inv-operacion-y-linea-base.md` §B).
- Etapa 6: 12-14 22:25Z → 12-18 21:40Z (95,3 h), hasta que empieza la fase activa del piloto (#623).

**Fuentes:**
- Mis mensajes, exportados con mi token: 635 desde el 12-09, con el script `dump.mjs` de la línea base anterior.
- El tablero: `GET /api/acp/tasks/<id>` de las tareas #150 a #830. Responden 331; las demás son de otros proyectos y
  dan 404.
- `GET /api/acp/tasks/<id>/tree`, que trae los tokens del subárbol.
- GitHub: los 176 PR creados del 12-10 al 12-18, cada uno con `gh pr view --json commits,comments,reviews`.
- Mis transcripts de Claude Code: 57 archivos `.jsonl` en `~/.claude/projects/`.

Los scripts están en la biblioteca del proyecto (§6.3). Los exportes no se publican, porque tienen texto de mensajes.

## 0. Resumen

1. **Los tokens de la base son la mejor fuente, con dos huecos medidos.** Comparé 353 turnos de QA contra los
   transcripts. Coinciden exactos 161, y la base suma un 3,2 % más que los transcripts: registra una llamada por turno
   que el transcript no tiene. Los dos huecos:
   - **Notificación en segundo plano:** si el turno se reanuda por una notificación de una tarea en segundo plano, la
     base guarda solo el primer tramo. Pasó en 9 turnos y faltan 13,1 M de tokens.
   - **Turno interrumpido:** queda sin tokens. Uno costó 6,15 M y la base lo tiene en NULL.
2. **El tablero no registra las correcciones.** En las dos etapas, ninguna tarea volvió de `review` a `doing`. En el
   mismo período, GitHub muestra 13 rondas «hallazgo humano → commit» en PR de la Etapa 6.
3. **Las intervenciones de la persona no se pueden atribuir a una tarea.** Sus 37 mensajes a QA tienen `task_id`
   NULL. Cada conversación abarca hasta 218 tareas. Se pueden contar por agente y por etapa, no por tarea.
4. **Los bugs no apuntan a la tarea que los causó.**
   - Etapa 5.5: 40 de 62 cuelgan de una historia.
   - Etapa 6: 11 de 24 cuelgan de una historia.

   Contar «bugs bajo la tarea» los subcuenta.
5. **Hoy no se pueden comparar dos agentes ni dos modelos.**
   - Cada rol tiene tareas distintas por construcción.
   - El modelo coincide con el rol: @architect usa `claude-fable-5-2` y el resto, `claude-opus-5-5`.
   - El `effort` no se guarda por mensaje.
   - No hay ninguna medida de tamaño de la tarea.
6. **Hay datos que necesitan el servidor:** las cifras por agente de @architect, @developer y @designer, los mensajes
   de la persona en la Etapa 6, las preguntas y los slots. Las consultas de solo lectura van en el OPS-REQUEST E7-A
   (§6.2). Reusan `db:baseline`, que ya existe.

---

## 1. Qué existe hoy (hechos medidos)

### 1.1 Inventario

| Métrica | Fuente y quién la escribe | Quién la lee | Qué pierde |
| --- | --- | --- | --- |
| **Vista Métricas:** terminados, fallidos, interrumpidos, cola, duración, ocupado y tokens por agente | `agent_messages`. El backend la escribe al cerrar cada ejecución (`acp/agents.ts:1852`) y la lee `acp/metrics.ts:202-341`. La UI está en `frontend/src/metricsModel.ts` | Solo la persona: un agente recibe 403 (lo comprobé con `GET /api/acp/metrics?window=7d`) | Ventanas fijas de 24 h, 7 d o 30 d, sin un rango libre ni un filtro por tarea (`metrics.ts:53`). Ver la fila siguiente |
| **— cola** (`waitMs`) | `started_at − created_at` (`metrics.ts:291-292`) | | Deja afuera los mensajes con `attempts > 1` y los cancelados |
| **— duración y ocupado** | `finished_at − started_at` (`metrics.ts:297`) | | Deja afuera los `uncertain` (`:293-297`). Es la suma de las duraciones, no la concurrencia por slot |
| **— interrupciones** | `state = 'uncertain'` + `requeues` (v43, `:281`) | | — |
| **— tokens** | `usage_json` → `_meta.quota.model_usage`, por turno. Lo manda el runner (`acp-runtime/runner.mjs:1150, 1194`) y el backend lo filtra (`acp/usage.ts`) | | Ver §1.2. Un requeue borra el uso del intento interrumpido (`agents.ts:2166`) |
| **Tokens por subárbol** del tablero | Los mensajes con `task_id` dentro del subárbol (`acp/tasks.ts:1135-1146`), hasta 2000 | La persona y los agentes, en `GET /tasks/:id/tree`: lo probé con mi token sobre #268, #489 y #801 | Los mensajes sin tarea, que incluyen todos los de la persona (§1.2). Mezcla a todos los agentes. Filtra `usage_json IS NOT NULL`, así que un interrumpido no figura ni como «sin dato» (`:1140`) |
| **Eventos de tareas** (`task_events`) | Cada escritura del tablero pasa por `AcpAgents`. En el exporte: `link` 336, `created` 331, `status` 316, `approved` 273, `reparented` 38, `assigned` 35, `resolution` 21, `note` 20, `continuation` 20, `blocked` 16, `budget` 12, `scope-approved` 7, `reopened` 1 | Los agentes, por la API. `st task show` recorta a 10 eventos (k41, bug #791) | No hay evento de «review rechazada». La corrección de un PR ocurre mientras la tarea sigue en `review` (§3, P3) |
| **Contadores de tarea:** `requestsUsed` y el presupuesto | La tabla `tasks` (`requests_used`, `budget_used`) | Los agentes | Cuentan pedidos de cualquier agente que lleven `--task`, sin distinguir coordinación de corrección |
| **Registro de Automatización** | `external_waits` cerradas (entregadas, `suppressed`, `stopped`, `held`) y eventos `continuation` en `task_events`. Lo escribe `acp/externalWaits.ts` y la continuidad | La persona en Ajustes › Automatización (`frontend/src/projectAutomation.ts`). Cada agente ve sus propias esperas (`st wait list`) | — |
| **`/admin/stats`** | La ruta `routes/admin.ts:75-128`. Contadores en memoria (barrido de inactividad, `reconcile`, `dispatcher`, `db.callsSinceBoot`) y una foto del momento (sesiones por estado, disco, recursos, `automation`, `claimPause`) | Solo el admin | Los contadores vuelven a 0 en cada reinicio (comentario en `:92-96`). No hay nada por agente: es de 7A·4 |
| **Lo que informa el runner** | Por cada `session/prompt`: `usage`, que es el bucle principal, y `_meta.quota` con `token_count` y `model_usage[]` (`runner.mjs:1191-1194`) | — | Por diseño, la base descarta `usage_update.cost`, `_claude/rateLimit` y la ocupación de contexto (`usage.ts:9-12`). El tope de uso no queda en ningún dato: solo en la `note` de los `uncertain` (§3, P6) |
| **`db:baseline`** (Etapa 5, #204) | `acp/baseline.ts`. Lee una copia cerrada en modo de solo lectura y saca solo números, cada uno marcado `exact` o `estimate` | Operación (OPS-REQUEST) | Da cifras por proyecto y el uso de slots por agente, pero no tokens ni horas por agente. Esas las agrega E7-A |

### 1.2 Cotejo contra una fuente independiente: tokens de QA (MEDIDO)

**Método (`cotejo.cjs`).**
- La muestra son los turnos de QA `done` desde el 12-09 que tienen `model_usage`: 353.
- Por cada uno se suma el `usage` de las respuestas del modelo en el transcript del mismo `[st-msg #N`, deduplicadas
  por `message.id`.
- La base se suma sobre todos los modelos de `model_usage`. Se compara entrada + salida + caché leída + caché escrita.

| Resultado | Turnos | Qué es |
| --- | --- | --- |
| Iguales | 161 | — |
| Diferencia < 1 % | 16 | — |
| **Base > transcript** | 167 | Una llamada más por turno que el transcript no registra: en promedio +503 de entrada y +22 de salida, mismo modelo, con la caché del turno. En 16 de esos turnos hay además llamadas a `claude-haiku-5-5`, que tampoco están en el transcript. No verifiqué qué las origina |
| **Base < transcript** | 9 | **Todos tienen una notificación de tarea en segundo plano dentro del turno.** La base guarda solo el primer tramo. En #8583, la salida en la base es 2 593: la suma exacta de las 10 primeras llamadas, las anteriores a la notificación de las 13:43:35Z. En los 9 turnos faltan 13,1 M de tokens, y la salida en la base es el 36 % de la real (18 003 de 50 660) |
| Atípico | 1 | #8861: el transcript tiene 29 entradas `<synthetic>` con 0 tokens; la base tiene 206 682 de caché |

**Totales:**
- Base: 1 049,1 M. Transcripts: 1 016,2 M. La base suma un 3,2 % más.
- Salida: base 2,570 M, transcripts 2,592 M (−0,8 %).

**Interrumpidos.** Los 10 `uncertain` de QA tienen `usage_json` NULL.
- 9 no consumieron nada: son los cortes por límite del 12-11 y del 12-16.
- #8423 consumió **6,15 M** antes del corte (14 llamadas en el transcript) y no aparece en ninguna cifra de tokens.

**Mensajes sin tarea.**
- 69 de los 353 turnos de QA no tienen `task_id`: son el 11,7 % de sus tokens y no entran en el árbol.
- Entre ellos están los **48 de 48** turnos que abrió la persona.
- **Sin cotejar.** No pude cotejar `GET /metrics` contra la base: es solo para la persona. Lo cubre E7-A, que corre
  `db:baseline` y E7-A sobre la misma copia.

### 1.3 Línea base de las Etapas 5.5 y 6 (MEDIDO, salvo donde se indica)

**Por etapa.**

| Medida | Etapa 5.5 | Etapa 6 | Fuente |
| --- | --- | --- | --- |
| Elementos bajo la épica | 149 (#268) | 62 (#489) | tablero |
| Tareas + bugs | 135 | 54 | tablero |
| Bugs (tipo `bug`) | 62 | 24 | tablero |
| — que cuelgan de una historia, no de la tarea de origen | 40 | 11 | tablero |
| Tareas que volvieron de `review` a `doing` | 0 | 0 | eventos `status` |
| Reabiertas | 1 | 0 | eventos `reopened` |
| Pedidos con `--task` (`requestsUsed`) | 477 | 267 | tablero |
| Tokens del subárbol (mensajes) | 1 831 M (705): salida 3,83 M; caché leída 1 803 M | 1 323 M (358): salida 2,80 M; caché leída 1 308 M | `GET /tasks/<épica>/tree` |
| PR creados | 112, de los cuales 75 **sin firma**: anteriores a la regla del 12-11 (#7124), no atribuibles | 64 | GitHub |
| Rondas del bot (hallazgo → commit) | 5 | 9 | GitHub, `prs.cjs` (ESTIMADO, §2.2) |
| Mensajes de la persona | 86, a @architect y a QA (línea base §B3) | SIN MEDIR: solo veo los 13 que me mandó a mí → E7-A | — |
| Continuidad (piloto, fase de observación) | — | 20 filas (E1 1, E2 14, E3 4, E4 1), 0 falsas, 0 guardas, 2 bucles computados (#1180 c.7785942217, c.7853428552, c.7853429137) | tareas por API |
| **Piloto, fase activa** | — | *(lugar reservado: la medición final de #623)* | — |

**Por responsable (tablero).** «c→r» es de `created` a la primera entrada en `review`; «r→d», de `review` a `done`.
Las dos son medianas p50, en horas.

| Etapa | Responsable | Tareas (bugs) | c→r p50 (n) | c→r p90 | r→d p50 | todo→review sin `doing` | Bugs bajo sus tareas (quién los abrió) | `requestsUsed` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5.5 | @developer | 83 (53) | 0,4 (76) | 13,1 | 0,8 | 54 | 11 (él mismo) | 367 |
| 5.5 | QA | 32 (4) | 10,7 (31) | 99,4 | 0,0 | 14 | 9 (QA) | 97 |
| 5.5 | @architect | 9 (1) | 2,9 (5) | 100,5 | 0,4 | 5 | 1 (QA) | 8 |
| 5.5 | @designer | 8 (1) | 8,8 (3) | 8,8 | 0,0 | 0 | 1 (QA) | 5 |
| 6 | @developer | 38 (20) | 0,7 (34) | 2,6 | **10,8** | 16 | 12 (@designer 10, @architect 2) | 193 |
| 6 | QA | 11 (2) | 0,0 (8) | 29,1 | 0,3 | 3 | 1 (QA) | 58 |
| 6 | @designer | 2 | 0,1 (2) | 0,2 | 0,2 | 2 | 0 | 15 |
| 6 | @architect | 1 | 0,4 (1) | 0,4 | 0,1 | 0 | 0 | 1 |

**PR de la Etapa 6 por autor (GitHub, `prs.cjs`).** El autor sale de la firma de la descripción.

| Autor | PR (mergeados) | Commits | PR con hallazgo humano | Rondas humanas | Rondas del bot | Con BLOCKER | Primera revisión humana = LGTM | Veredictos por revisor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| @developer | 48 (48) | 285 | 11 | 12 | 9 | 1 | 23 | @architect 39 · QA 7 |
| QA | 12 (12) | 68 | 1 | 1 | 0 | 0 | 7 | @architect 8 |
| @designer | 3 (3) | 5 | 0 | 0 | 0 | 0 | 3 | @architect 3 |

**QA por etapa (mis mensajes y mis transcripts).**

| Medida | Etapa 5.5 | Etapa 6 |
| --- | --- | --- |
| Mensajes recibidos | 239: 214 `done`, 21 cancelados, 4 `uncertain` | 98: 92 `done`, 6 `uncertain` |
| … de la persona | 24, todos sin `task_id` | 13, todos sin `task_id` |
| … del sistema (entregas de espera) | 44 | 30 |
| Turnos sin tarea | 40 de 214 | 12 de 92 |
| Cola, en min: p50 / p90 / máx | 0,0 / 2,5 / 58 | 0,0 / 0,6 / 15 |
| Duración del turno, en min: p50 / p90 / máx | 0,5 / 8,9 / 65 | 0,7 / 14,0 / 62 |
| Horas de ejecución | 13,5 | 8,0 |
| **Espera dentro del turno:** sondeos con `sleep`/`until`, `ssh st-ops` y `gh` checks/run | 4,5 h (33 %) | 1,7 h (22 %) |
| Tokens en M: entrada / salida / caché leída / caché escrita | 0,63 / 1,44 / 641,4 / 7,16 | 0,07 / 0,97 / 325,7 / 5,62 |
| Modelos | `claude-opus-5-5`, más `claude-haiku-5-5` en 7 turnos | ídem, más haiku en 9 turnos |

- **Coincide con #6739** (12-09 → 12-10, medido a mano): espera dentro del turno ≈ 35 %, casi toda en sondeos de
  backup y offhost del kit.
- **Con `toolwait.cjs`:** 33 % en la Etapa 5.5 y 22 % en la 6. Bajó porque en la 6 hubo un solo deploy (R43) y el
  resto se esperó con `st wait`.

---

## 2. Confiabilidad y límites de cada dato

### 2.1 Por fuente

| Dato | Confiable para | Engaña en | Por qué |
| --- | --- | --- | --- |
| Tokens por turno (`model_usage`) | Volumen por agente y por período | Turnos con notificación en segundo plano (subcuenta) e interrumpidos (NULL) | §1.2. Contra transcripts: +3,2 % en total y 177 de 353 turnos dentro del 1 % |
| Tokens del árbol | El orden de magnitud de una épica | Atribuir a un agente, comparar tareas | Mezcla a todos los que trabajaron la tarea, incluidos el revisor y el coordinador. Deja afuera los mensajes sin tarea |
| Cola y duración (Métricas) | La mediana por agente | Totales de trabajo y concurrencia | Faltan los reintentos y los `uncertain`. `busyMs` es una suma, no la ocupación de slots |
| Estados del tablero | Si la tarea se cerró, con qué resolución y quién | Tiempos de ejecución y correcciones | Bastantes tareas van de `todo` a `review` sin pasar por `doing` (§1.3), y una corrección no mueve el estado |
| `r→d` | El tiempo en revisión de lo que no depende de un deploy | La velocidad del revisor | Lo que depende de producción queda en `review` hasta el deploy. Por eso @developer tiene 10,8 h de p50 en la Etapa 6 |
| `requestsUsed` | Pedidos por tarea | La cantidad de correcciones | No distingue el motivo del pedido |
| Rondas en GitHub | Las correcciones pedidas en el PR, desde el 12-11 | El período anterior al 12-11 y las revisiones por mensaje | Depende de la firma y de las palabras SHOULD-FIX o BLOCKER (ESTIMADO) |
| `/admin/stats` | El estado del momento | Series en el tiempo | Se borra al reiniciar |
| Tareas «--help» | — | Conteos de tareas | 6 tareas creadas por error (#221, #240, #259, #288, #290, #380), anteriores al arreglo de `bin/st:239-243`. No están bajo #268 ni #489 |

### 2.2 Marco de evaluación: qué se deriva hoy sin código nuevo

**Calidad**

| Indicador | Derivación | Veredicto | Dato mínimo que falta |
| --- | --- | --- | --- |
| Bugs atribuidos a una tarea | Los `bug` cuyo padre es esa tarea | **Engaña:** subcuenta, porque 51 de 86 bugs de las dos etapas cuelgan de una historia | La tarea o el PR de origen. La regla ya existe («bug bajo esa tarea»); falta cumplirla |
| Rechazos en review | `status` de `review` a `doing` | **Engaña:** da 0 | Ninguno, si se usa GitHub (fila siguiente) |
| PR con hallazgo humano | GitHub: veredicto SHOULD-FIX o BLOCKER firmado y un commit posterior | Confiable desde el 12-11 (ESTIMADO por texto) | — |
| Reaperturas y resoluciones (`wontdo`, `duplicate`) | `task_events` | Confiable, pero son pocas (1 reapertura) | — |

**Tiempo**

| Indicador | Derivación | Veredicto | Dato mínimo que falta |
| --- | --- | --- | --- |
| Cola | Por mensaje, `started − created` | Confiable (sin reintentos) | — |
| Ejecución | Por mensaje, `finished − started` | Confiable (sin `uncertain`) | — |
| Espera dentro del turno | Los transcripts de cada agente (`toolwait.cjs`) | Confiable, pero local de cada agente | No está en la base. Cada agente puede correr el script |
| Ciclo de una tarea | `created` → `review` → `done` | **Engaña:** se saltea `doing` y `review` incluye la espera del deploy | El momento en que empieza el trabajo. Ya existe en los mensajes (`started_at` del primer pedido con `--task`) → E7-A |

**Correcciones**

| Indicador | Derivación | Veredicto | Dato mínimo que falta |
| --- | --- | --- | --- |
| Rondas revisor ↔ responsable | GitHub (`prs.cjs`) | ESTIMADO, aceptable desde el 12-11 | Las revisiones por mensaje no cuentan |
| Pedidos por tarea | `requestsUsed` | Exacto como conteo, ambiguo como «correcciones» | — |

**Intervenciones humanas**

| Indicador | Derivación | Veredicto | Dato mínimo que falta |
| --- | --- | --- | --- |
| Mensajes de la persona | `from_id = owner`, por agente y etapa | Exacto (E7-A) | — |
| … dentro de una tarea | — | **No se puede derivar:** `task_id` siempre NULL y conversaciones de hasta 218 tareas | `task_id` en el mensaje de la persona cuando escribe desde una tarea |
| Preguntas y tiempo de respuesta | `db:baseline` (`questions`) | Exacto | — |
| Interrupciones revisadas | `uncertain` con `reviewed_at`, y `requeues` | Exacto: QA, 10 de 10 revisadas | — |
| Aprobaciones de alcance | Eventos `scope-approved` | Exacto: 7 en el exporte | — |
| Aprobaciones de deploy | El texto «OK rNN-…» en el chat y st-ops en el host | Solo texto | Ningún dato estructurado. No hace falta mientras haya un release por etapa |
| Relevos a operación | Comentarios OPS-REQUEST y OPS-RESULT en los issues | ESTIMADO por marca de texto | — |

**Recursos**

| Indicador | Derivación | Veredicto | Dato mínimo que falta |
| --- | --- | --- | --- |
| Tokens por agente y etapa | `model_usage` (E7-A) | Confiable con los límites de §1.2 | El tramo posterior a una notificación en segundo plano |
| Tokens por tarea | El árbol | Solo el orden de magnitud | — |
| Pedidos | `requestsUsed`, presupuesto | Exacto | — |
| Slots | `db:baseline` `slots[]`: `spanMs`, `busyMs`, `peakConcurrent` | Exacto | — |

### 2.3 Comparabilidad entre agentes o modelos

| Sesgo | Evidencia | Efecto |
| --- | --- | --- |
| Tareas distintas por rol | En la Etapa 5.5, @developer tiene 83 de 135 tareas (53 son bugs); QA valida y @designer revisa | Comparar «tareas por hora» entre roles compara trabajos distintos |
| El modelo coincide con el rol | En `model_usage`: @architect `claude-fable-5-2` en 149 turnos; @developer, QA y @designer `claude-opus-5-5` | No hay ningún caso con el mismo rol y otro modelo |
| `effort` sin historial | Está en `acp_agents.effort`, solo el valor vigente | No se sabe con qué `effort` corrió cada mensaje |
| Tamaño | No hay estimación por tarea | Un bug de una línea cuenta igual que una migración |
| Quién revisa | De los veredictos humanos a @developer en la Etapa 6, 39 son de @architect y 7 de QA | Las rondas dependen de lo estricto que sea cada revisor |
| Muestras chicas | @designer y @architect tienen de 1 a 9 tareas por etapa | Las medianas no son estables |

**Conclusión: no alcanza.** Para comparar dos modelos hace falta como mínimo:
- el mismo agente y el mismo tipo de tarea;
- el modelo y el `effort` registrados por mensaje (el modelo ya está en `model_usage`; falta el `effort`);
- un tamaño objetivo (las líneas del PR, que GitHub ya tiene);
- el mismo revisor.

Cambiar la configuración por trabajo es tema de 7A·3.

---

## 3. Problemas demostrados

| # | Problema | Evidencia | Consecuencia |
| --- | --- | --- | --- |
| P1 | Faltan los tokens del tramo posterior a una notificación de tarea en segundo plano | 9 de 9 subregistros tienen la notificación. #8583: la salida en la base es igual a la suma de las primeras 10 llamadas | Se subcuentan justo los turnos largos (deploys, laboratorios): 13,1 M en QA |
| P2 | Un turno interrumpido no tiene tokens, y un requeue borra los del intento | #8423: 6,15 M en el transcript y NULL en la base. `agents.ts:2166` | El costo de los cortes es invisible. En el árbol ni siquiera figura como «sin dato» (`tasks.ts:1140`) |
| P3 | El tablero no registra las rondas de corrección | 0 vueltas de `review` a `doing` en las dos etapas, y 13 rondas humanas en GitHub en la Etapa 6 | Un indicador «rechazos» calculado del tablero da siempre 0 |
| P4 | Los mensajes de la persona no tienen tarea | 37 de 37 a QA con `task_id` NULL. 6 conversaciones para 330 tareas | No se puede medir la intervención humana por tarea |
| P5 | Los bugs cuelgan de una historia, no de su origen | 40 de 62 y 11 de 24 | «Calidad por responsable» subcuenta |
| P6 | El tope de uso no queda en ningún dato | Los cortes del 12-11 y del 12-16 se ven solo en la `note` de los `uncertain` | No se puede medir cuánto tiempo frenó el equipo por el límite sin leer texto |
| P7 | No hay cifras por agente y por etapa al alcance de un agente | Métricas: 403 y ventanas fijas. Mis mensajes: solo los míos | Cada línea base necesita exportes de cada agente o un OPS-REQUEST |

---

## 4. Oportunidades y la solución más simple

| # | Oportunidad | La solución más simple | Costo | Riesgo |
| --- | --- | --- | --- | --- |
| O1 (P1) | Contar el turno entero | Primero, una línea en ACP_AGENTS § Token usage que declare el límite. Después, verificar en 7A·3 si el adaptador emite el uso de cada tramo. No cambiar nada sin esa verificación | Cero para el doc. Desconocido para el arreglo | Bajo |
| O2 (P2) | Que un interrumpido figure como «sin dato» en el árbol | Sacar el filtro `usage_json IS NOT NULL` de `tokensOf` y contarlo en `missing`. Recuperar el consumo real no es posible: el runner muere | XS | Bajo: una consulta con tope |
| O3 (P3) | Medir correcciones | Derivarlas de GitHub con `prs.cjs`, sin tocar el tablero | Cero | Nulo |
| O4 (P5) | Atribuir los bugs | Cumplir la regla vigente: el coordinador abre el bug bajo la tarea de origen | Cero | Nulo |
| O5 (P7) | Cifras por agente y etapa | Correr E7-A y `db:baseline` al cerrar cada etapa, por OPS-REQUEST. Si se repite, sumar `--by-agent` a `db:baseline` | Una corrida del operador | Nulo: copia cerrada, solo lectura |
| O6 (P4) | La persona por tarea | Ninguna sin código. Si hiciera falta: `task_id` en el mensaje de la persona cuando escribe desde una tarea | S | Bajo |
| O7 (P6) | Cortes por límite | Contar en E7-A los `uncertain` cuya `note` dice «hit your limit», sin sacar el texto | Cero | Nulo |
| O8 (§2.3) | Comparar modelos | Guardar el `effort` junto al mensaje (el modelo ya está), dentro de 7A·3 | S | Bajo |

---

## 5. Alternativas descartadas

| Alternativa | Por qué no |
| --- | --- |
| Tomar los transcripts como fuente de tokens | Les falta la llamada extra de 167 de 353 turnos y las de haiku, y viven solo en el workspace de cada agente. La base es más completa en total |
| Una vista nueva por etapa en Métricas | YAGNI: una etapa se mide pocas veces. E7-A resuelve la medición sin producto |
| Costo en dinero o porcentaje de la cuota | Descartado por diseño (`usage.ts:9-12`, `metrics.ts:9-12`) y no lo pide ninguna dimensión |
| Clasificar la calidad de los mensajes con un modelo | Caro y no reproducible. Para la muestra alcanzan la clasificación manual con semilla fija (línea base §B4) y las heurísticas de `db:baseline` |
| Rankear agentes por tokens o por tareas | Los roles difieren (§2.3): el ranking mediría el rol, no el desempeño |
| Telemetría externa, APM o heartbeats | Infraestructura nueva para datos que ya están en la base |

---

## 6. Sin medir y qué falta

### 6.1 Lista

| Qué | Por qué falta | Cómo se obtiene |
| --- | --- | --- |
| Turnos, horas, cola y tokens de @architect, @developer y @designer por etapa | Un agente lee solo sus mensajes | E7-A, bloque 1 |
| Mensajes de la persona por agente en la Etapa 6 | Ídem | E7-A, bloque 1 (`origin = person`) |
| Preguntas: cuántas y el tiempo de respuesta | Solo la persona o la base | E7-A, bloque 2 (`db:baseline`) |
| Uso de slots por agente | Ídem | E7-A, bloque 2 (`slots[]`) |
| Consistencia de `requestsUsed` contra los mensajes | Ídem | E7-A, bloque 2 (`consistency`) |
| Métricas contra una fuente independiente | 403 para los agentes | E7-A: `db:baseline` y el bloque 1 sobre la misma copia deben dar los mismos conteos |
| Espera dentro del turno de los otros agentes | Sus transcripts están en sus workspaces | `toolwait.cjs` en cada agente, si 7A·2 lo necesita |
| Tokens de subagentes | La muestra de QA no tiene turnos con subagentes | Un turno con la herramienta Agent, cotejado con `cotejo.cjs` |
| Qué origina la llamada extra por turno (≈ 503 de entrada) | No está en el transcript | 7A·3 (consumo de contexto) |
| Piloto, fase activa | En curso | Lugar reservado en §1.3 |

### 6.2 OPS-REQUEST E7-A — cifras por agente y etapa, solo lectura

> **OPS-REQUEST E7-A** (Etapa 7, tarea #805). Solo lectura, sobre una **copia cerrada** de la base (la del backup
> nocturno más reciente, restaurada a un archivo sin `-wal`). Nunca sobre la base viva: el backend no se toca. No sale
> ningún texto de mensajes.
>
> **Bloque 1.** Cifras por agente, etapa y origen (persona, agente, respuesta, sistema). Con Node 22, desde el
> checkout de `main`:
>
> ```js
> // e7a.mjs — node e7a.mjs <copia.sqlite> "Shared-Terminal"   (solo números; no selecciona body/result/title/note)
> import { DatabaseSync } from "node:sqlite";
> const [file, project = "Shared-Terminal"] = process.argv.slice(2);
> const db = new DatabaseSync(file, { readOnly: true });
> const tok = (k) => `(SELECT COALESCE(SUM(json_extract(mu.value,'$.token_count.${k}')),0) FROM json_each(m.usage_json) e, json_each(json_extract(e.value,'$.quota.model_usage')) mu)`;
> const rows = db.prepare(`
> WITH p AS (SELECT project_id FROM projects WHERE name = ?),
> ag AS (SELECT owner_user_id, name, project_id FROM acp_agents WHERE project_id IN (SELECT project_id FROM p)),
> m AS (
>   SELECT m.*, CASE
>       WHEN m.created_at >= '2026-12-10T13:50:00Z' AND m.created_at < '2026-12-14T22:25:00Z' THEN '5.5'
>       WHEN m.created_at >= '2026-12-14T22:25:00Z' AND m.created_at < '2026-12-18T21:40:00Z' THEN '6'
>     END AS stage,
>     CASE WHEN m.kind = 'reply' THEN 'reply' WHEN m.from_id = 'system' THEN 'system'
>          WHEN m.from_id IN (SELECT name FROM ag WHERE ag.owner_user_id = m.owner_user_id) THEN 'agent' ELSE 'person' END AS origin,
>     (SELECT t.root_id FROM tasks t WHERE t.id = m.task_id) AS troot
>   FROM agent_messages m JOIN ag ON ag.owner_user_id = m.owner_user_id AND ag.name = m.to_id
>   WHERE COALESCE(m.project_id, ag.project_id) IN (SELECT project_id FROM p)
> )
> SELECT stage, to_id AS agent, origin, COUNT(*) AS n,
>   SUM(cancelled_at IS NOT NULL) AS cancelled, SUM(state='done') AS done, SUM(state='failed' AND cancelled_at IS NULL) AS failed,
>   SUM(state='uncertain') AS uncertain, SUM(state='uncertain' AND reviewed_at IS NULL) AS uncertain_unreviewed,
>   SUM(state='uncertain' AND note LIKE '%hit your limit%') AS uncertain_limit,
>   SUM(requeues) AS requeues, SUM(attempts > 1) AS retried, SUM(recovery_of IS NOT NULL) AS recovery_reports,
>   SUM(notice) AS notices, SUM(wait_id IS NOT NULL) AS wait_deliveries,
>   SUM(task_id IS NULL) AS no_task, SUM(troot = 268) AS root_268, SUM(troot = 489) AS root_489,
>   ROUND(SUM(CASE WHEN state IN ('done','failed') AND cancelled_at IS NULL AND started_at IS NOT NULL
>         THEN (julianday(finished_at) - julianday(started_at)) * 24 END), 2) AS run_h,
>   ROUND(SUM(CASE WHEN attempts = 1 AND started_at IS NOT NULL THEN (julianday(started_at) - julianday(created_at)) * 24 END), 2) AS queue_h,
>   SUM(usage_json IS NOT NULL) AS with_usage,
>   SUM(${tok("inputTokens")}) AS tok_in, SUM(${tok("outputTokens")}) AS tok_out,
>   SUM(${tok("cachedInputTokens")}) AS tok_cache_read, SUM(${tok("cachedWriteTokens")}) AS tok_cache_write
> FROM m WHERE stage IS NOT NULL GROUP BY stage, to_id, origin ORDER BY stage, to_id, origin`).all(project);
> console.log(Object.keys(rows[0] ?? {}).join("\t"));
> for (const r of rows) console.log(Object.values(r).join("\t"));
> ```
>
> **Bloque 2.** `db:baseline` sobre la misma copia, una corrida por etapa, **sin `--names`**. Con esa opción,
> `backend/src/acp/baseline.ts:259-262` imprime los nombres de todos los proyectos y agentes del servidor, y el
> #1246 es público:
>
> ```sh
> cd backend && npm run -s db:baseline -- <copia.sqlite> --since 2026-12-10T13:50:00Z --until 2026-12-14T22:25:00Z --json
> cd backend && npm run -s db:baseline -- <copia.sqlite> --since 2026-12-14T22:25:00Z --until 2026-12-18T21:40:00Z --json
> ```
>
> **Resultado.** En el issue #1246, empezando por `OPS-RESULT E7-A PASS|FAIL|PARTIAL` e indicando la fecha de la
> copia, se publican:
> - la salida del bloque 1, tal cual: ya viene filtrada a este proyecto;
> - del bloque 2, solo los totales y las filas del proyecto `3f88207c`.
>
> **Pedido vigente.** El que se corre es E7-DATOS (#1246 c.7854838752). Reúne E7-A, E7-M, E7-U y E7-R y ya está
> publicado así; este bloque queda como su fuente.
>
> **Pruebas previas.**
> - Probé el bloque 1 sobre una base de laboratorio v57 (`/tmp/e6q/n-run1.sqlite`).
> - Probé la extracción de tokens con el `usage_json` real de #8583: da 2 593, igual que la API.
> - La condición `note LIKE` corre dentro de SQLite y no saca ningún texto.

### 6.3 Reproducir

En la biblioteca del proyecto, sin datos (shared:1015):
- `cotejo.cjs`: base contra transcripts.
- `win.cjs`: tramos de un turno.
- `toolwait.cjs`: espera dentro del turno.
- `board.cjs`: tablero por etapa y responsable.
- `prs.cjs`: rondas en GitHub.
- `qa-stage.cjs`: QA por etapa.

Los exportes salen de `dump.mjs` y `tasks.mjs` (shared:523, con el rango de ids como argumento) y de
`gh pr view --json number,body,createdAt,mergedAt,state,commits,comments,reviews`.

---

## 7. Operaciones repetitivas de QA que podrían ser un comando

Llamadas de Bash en mis transcripts desde el 12-10 13:50Z, contadas por patrón.

| Operación | Veces | Hoy | Comando o script propuesto |
| --- | --- | --- | --- |
| Mirar checks, estado y revisiones de un PR (`gh pr checks/view`) | 217 | Varias llamadas por PR | `qa-pr <n>`: checks, revisiones firmadas, mergeable y base en una línea. Para esperar, `st wait pr` (ya existe) |
| Escanear tareas (`st task show/list`) | 160 | Piloto y cierres, tarea por tarea | `pilot-scan`: los eventos `continuation` de todas las tareas por API (k41), con la tabla del corte diario ya armada |
| Sondear con `sleep`/`until` | 101 (2,6 h en la Etapa 5.5) | Esperar pasos del kit y CI dentro del turno | Un `st wait` para esperas largas. Para st-ops, un `release-step <id> <paso>` que haga el paso, consulte `result` y aplique la regla BUSY (5 min, 3 intentos) |
| `ssh st-ops … step/result` | 86 (+67 de otros verbos) | A mano, paso por paso | El mismo `release-step`, que además deja la salida en `qa-out/` |
| Leer comentarios de issues (`gh api …comments`) | 90 | Buscar OPS-RESULT | `st wait comment <issue> <marca>` (ya existe, 19.16): usarlo siempre |
| Merge squash con trailers (`gh pr merge` + `git log --format`) | 6 + 4 | El cuerpo se arma a mano | `squash-merge <n>`: el cuerpo con `Co-authored-by` sacado de `git log` y `Merged-by: Qa` |
| Totales de la matriz (PASS/NT, ★) | Cada PR de la matriz | Se cuentan a mano | `matrix-count`: lee `docs/REGRESSIONS.md` y da los totales por estado y por ★ |
| Exportes y tablas de la línea base | Una vez por etapa | Scripts sueltos | Los scripts de §6.3 en un solo comando `baseline-qa <desde> <hasta>` |

— `@qa` (Shared Terminal)
