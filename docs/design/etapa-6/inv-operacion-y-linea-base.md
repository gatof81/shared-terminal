# Etapa 6 · 6A·I3 — Operación de deploys, línea base y esqueleto del plan 6H

Investigación de `@qa` para la tarea #500 (épica #489, coordinación en el issue #1180). Cubre los hallazgos 3, 7, 8 y 12
del informe final de la Etapa 5.5 (#1067, c.7714971517, §6), mide la línea base del período 5.5 y deja el esqueleto
del plan de validación 6H. Es investigación: no cambia código ni infraestructura.

Cada número dice si está **VERIFICADO** (leído de datos o código, con su fuente) o **ESTIMADO** (inferido, con el
motivo). Los datos de otros proyectos del owner no se nombran: aparecen como «otro proyecto».

## 0. Resumen

1. **El deploy deja parado al equipo por la puerta BUSY y por el congelamiento que la rodea, no por el reinicio en sí.**
   Un mensaje en curso sobrevive al reinicio del backend: su runner vive en el contenedor de la sesión y reintenta
   hasta que el backend vuelve (`acp-runtime/runner.mjs:318-342`; fila 19.09 PASS con Docker real). La hipótesis
   «reiniciar deja `uncertain` lo que corre» **no se cumple**: `uncertain` sale solo de un runner o un adaptador
   que muere.
2. **El «≈ 2 días» (62 h) fue un congelamiento del equipo antes de un preflight.** Al proponer R41 (12-12 00:56Z),
   la coordinación dejó de despachar a todos («No le mando nada a ningún agente hasta que R41 esté desplegado o
   frenado», resultado de #7295). La acción que faltaba era de la persona (pausar todos los proyectos y dar el
   código). Nadie se la recordó, y el pedido venció el 12-13 sin que nadie se enterara. Los cuatro agentes
   estuvieron 62–67 h sin un solo turno, con tareas abiertas asignadas.
3. **El «≈ 3 h» fue después de R39, no de R41.** Los cuatro agentes estuvieron parados del 12-10 ≈ 23:15Z al
   12-11 ≈ 02:40Z. El deploy había terminado bien, y nadie tenía un pedido abierto ni una espera.
4. **La persona es el canal entre QA y Claude A.** De sus 86 mensajes del período, 26 (30 %) fueron relevos de A o
   preguntas de cómo pedirle algo. Otros 24 (28 %) fueron consultas de estado.
5. **Un pedido cuyo `verify` falla no se cierra por diseño.** `verify` es repetible y `settle()` no lo cuenta como
   un paso fallido. La única salida es `cancel`, que no escribe `closed`. Por eso `release-data` no da el FROM
   siguiente, el paso 06 nunca corre y el kit de A trató R41 como abierto.
6. **Línea base:** 12 casos de trabajo duplicado, obsoleto o contradictorio en 4,4 días, de los cuales 8 son de
   sesiones del mismo agente. En una muestra de 120 mensajes entre agentes (30 por agente), el 77 % es
   coordinación necesaria. El 23 % evitable se reparte en: rodeos de herramienta (6 %), ventanas de deploy
   (7 %), LGTM reenviado (3 %), avisos que GitHub o el tablero ya muestran (3 %), duplicados (3 %) y otros (2 %).

## 1. Fuentes y método

| Fuente | Qué es | Límite |
| --- | --- | --- |
| Mensajes de los cuatro agentes | `GET /api/acp/messages` con el token de cada agente, del 12-09 al 12-14 (QA: 482; @architect: 580, shared:521; @developer: 654, shared:520; @designer: 188, shared:522). La unión da **1 105** mensajes únicos; **936** caen en el período 5.5 (12-10 13:50Z → 12-14 22:25Z) | Un agente solo lee sus propios mensajes, así que hizo falta la exportación de cada uno. La unión cubre todo lo que tuvo a un agente como emisor o destinatario. Los mensajes de la persona a @developer y a @designer son 0 en el período: la persona solo les escribe a @architect y a QA |
| Tablero | `GET /api/acp/tasks/<id>` de 261 tareas (#150–#510), con su historial de eventos | Lo que está en `todo`/`doing` no siempre está priorizado ni autorizado (ver §B2) |
| st-ops | `ops/st-ops/` en este repo: código y README | El kit (`01`–`06`) es privado del host: lo que se dice de él sale de su salida, registrada en los LOG de QA, o queda como pregunta para A (OPS-REQUEST E6-I3, #1180 c.7716185240) |
| Salidas de st-ops de QA | Archivos `rNN-*.txt` del workspace de QA: propose, preflight, step, result | Solo lo que imprime st-ops |
| Issue #1067 | OPS-LOG, OPS-REQUEST y OPS-RESULT de la 5.5 | — |

Las horas son UTC. Los scripts de medición están en el apéndice: con las mismas exportaciones dan los mismos números.

---

## A. Operación de deploys

### A1. Secuencia real de R40 y R41

**R40 (2026-12-11, migración v50).** Canal: «Chat» es un mensaje de Shared Terminal; «GH» es un comentario en GitHub.

| Hora | Quién → quién | Canal | Qué |
| --- | --- | --- | --- |
| 16:26 | A → issue | GH #1067 c.7627145406 | OPS-RESULT E55-M2 (ensayo de migración y bloque B) |
| 16:58 | persona → @architect | Chat #7026 | «E55-M2 está completado» — **relevo 1** (32 min después) |
| 16:59–17:02 | @architect ↔ QA | Chat #7027–#7037 | Merge del PR de release (el merge commit fue rechazado; squash a `9008e7f0`); espera sobre el CI de `main` |
| 17:24 | sistema → QA | espera #179 | CI verde; QA le pide a @architect frenar al equipo (#7048); `propose` |
| 17:25–18:49 | — | — | Nada: el preflight necesita un turno sin mensajes pendientes en ningún proyecto, y QA espera a la persona |
| 18:49 | persona → QA | Chat #7059 | «ok r40-9008e7f», **antes** del preflight: no aprueba nada |
| 18:49–19:00 | QA → st-ops | ssh | Preflight **BUSY 3/3**, siempre por agentes de otro proyecto corriendo (#7073) |
| 19:06 | persona → QA | Chat #7080 | «todos los agentes en pausa» (**control 1**: pausar el otro proyecto) |
| 19:07 | QA → st-ops | ssh | Preflight OK (4.º intento, con el tope de 3 dispensado por la persona) |
| 19:08 | persona → QA | Chat #7082 | «OK r40-9008e7f» (**control 2**: la aprobación) |
| 19:08–20:12 | QA → st-ops | ssh | approve, backup, offhost (≈ 60 min), rollback-proof; QA frena por la migración |
| 20:12–20:22 | persona ↔ A | fuera del sistema | A revisa el backup |
| 20:22 | persona → QA | Chat #7084 | «A revisó el backup, haz el deploy» — **relevo 2**; deploy OK a las 20:22:51 |
| 20:22 | cadena st-ops | — | `verify` FAIL rc=1; `acceptance` no corre |
| 20:35 | persona → QA | Chat #7085 | «¿salió el release?» — QA no puede leer la salida de `verify` (§A2) |
| 20:42 | persona → QA | Chat #7087 | Análisis de A pegado: solo falló «tmux panes identical»; aceptar — **relevo 3** |
| 20:43 | @architect → equipo | Chat #7090… | Retoma |
| 21:04 / 21:11 | persona → QA | Chat #7173, #7178 | Repetir verify (otra vez FAIL); «cancelá, R40 es un éxito» |
| 21:40 | persona → @architect → QA | Chat #7204, #7205 | El kit corregido por A (#428, #429) — **relevo 4** |

**R41 (2026-12-12 → 12-14, migración v51 que borra datos).**

| Hora | Quién → quién | Canal | Qué |
| --- | --- | --- | --- |
| 12-11 21:18 | persona → @architect → QA | Chat #7184, #7186 | GO de R41, pérdida de datos incluida |
| 12-12 00:19 | @architect → QA | Chat #7288 | E55-M3 PASS (relevado antes por la persona) y kit revisado |
| 00:20–00:55 | QA | GH, espera #213 | PR #1170, squash `8e38bf65`, CI verde |
| 00:56 | QA → @architect | aviso #7295 | `propose`; el pedido vence el 12-13 00:56Z. @architect: «No le mando nada a ningún agente hasta que R41 esté desplegado o frenado» |
| 12-13 00:56 | st-ops | — | **Vence el pedido**: nadie se entera |
| 12-14 15:11 | persona → @architect | Chat #7296 | «¿cómo venimos?» (62 h sin ningún turno de ningún agente; §B2) |
| 15:12 | @architect → QA → @architect | #7297, #7298 | «El pedido venció; producción sigue en R40» |
| 15:33–15:34 | persona → @architect, QA | #7299, #7300 | «¿podemos retomar?»; «agentes de todos los proyectos en pausa» (**control 1**) |
| 15:34 | QA → st-ops | ssh | `propose` de nuevo y preflight OK al primer intento |
| 15:39 | persona → QA | #7302 | «OK r41-8e38bf6» (**control 2**) |
| 15:39–16:43 | QA → st-ops | ssh | approve, backup, offhost, rollback-proof; QA frena por la migración |
| 16:44–17:38 | persona ↔ A | fuera del sistema | A revisa el backup (17:18) |
| 17:38 | persona → QA | #7304 | Revisión de A pegada — **relevo 1**; deploy OK a las 17:39:44; `verify` FAIL |
| 17:53 | persona → QA | #7305 | «¿cómo salió el deploy?» |
| 18:07 | persona → QA | #7306 | Análisis de A pegado: 80/81, falla una línea de log del kit (#454) — **relevo 2** |
| 18:08–18:12 | QA, @architect | #7307, #7309, #7313 | Cancelación del pedido; el equipo retoma |
| 18:52 / 19:15 | persona → @architect | #7361, #7388 | A no commitea el arreglo de #454 «porque R41 sigue abierto» — **relevos 3 y 4** (§A2) |

**Relevos y por qué no viajan solos.** VERIFICADO con los mensajes citados.

| Información | Origen → destino | Qué impide que viaje sola |
| --- | --- | --- |
| «Hay un OPS-REQUEST nuevo» | QA → A | A no es un agente ACP: no recibe mensajes. La persona le pasa el pedido (pregunta 5a del OPS-REQUEST E6-I3) |
| «Salió el OPS-RESULT» (E55-M2, M3, C1) | A → QA/@architect | A publica en GitHub (#1067), pero no hay ninguna espera sobre comentarios de un issue: `st wait` cubre PR, corrida y deploy (`acp-runtime/bin/st`, `st wait`) |
| Revisión del backup antes de una migración | A → QA | Es una regla de la persona («el deploy con migración se lanza cuando A revisó el backup»), no una limitación técnica. El paso 02 ya valida el backup (manifest, esquema, tablas, y en R41 los borrados declarados) |
| Salida de `verify` cuando falla | st-ops → QA | `result <id>` imprime solo el `.result` de los pasos desacoplados (`ops/st-ops/lib/st-ops-lib.sh:1066-1080`). La salida de `verify` está en `steps/verify.out` (`:453`), en un directorio de root 0700 sin verbo que la lea: **candidato a bug** (§A6) |
| «Todos los proyectos quietos» | persona → QA | La puerta abarca todos los proyectos (§A3) y ningún agente puede pausar a los de otro proyecto (`recipient-other-project`) |
| Aprobación `OK rNN-<sha7>` | persona → QA | Es el control del diseño (`ops/st-ops/README.md`, «La aprobación del owner»): **tiene que** pasar por la persona |
| «El kit trata el pedido como abierto» | A → QA | Lo mismo que el OPS-RESULT, más §A2 |
| «¿Salió el deploy?» | QA → persona | QA no declara `st wait deploy` (§A2): el reinicio no despierta a nadie, y QA informa recién cuando la persona pregunta |

De los relevos, solo la aprobación tiene que pasar por la persona. La pausa de los otros proyectos deja de hacer falta
con §A3. El resultado de `verify` es un defecto chico de st-ops. Lo único que necesita un canal nuevo es el aviso «A
publicó un resultado».

### A2. Cómo se representa hoy el estado de una operación

VERIFICADO en `ops/st-ops/lib/st-ops-lib.sh`, salvo donde se indica.

| Estado | Dónde queda | ¿Lo sabe el backend? |
| --- | --- | --- |
| Pedido (`propose`) | `/var/lib/st-ops/requests/<id>/request.txt` (root 0700) | No. Solo el aviso de QA a @architect, en texto |
| Preflight OK o BUSY | `steps/preflight{,.busy-*}.out`, el LOG del kit | No |
| Aprobación | El mensaje de la persona (`agent_messages`) y `approved/` en st-ops | El mensaje sí; su significado no |
| Backup, offhost, rollback-proof | `steps/<paso>`, `<LOG>/*.result` | No |
| Deploy (04) | `<LOG>/04-deploy.result` | **Indirectamente sí:** el backend nuevo arranca con `ST_BUILD_SHA` = TARGET, y una espera `st wait deploy <sha>` con fuente «Este servidor» se cumple (`backend/src/acp/externalWaits.ts:104-110, 2125`) |
| Verify | `steps/verify` = `FAIL rc=1`; `steps/chain` = `stopped: verify FAIL rc=1` | No |
| Acceptance | `steps/acceptance`; con OK, `closed` = `done` | No |
| Cancelación | `cancelled/note` | No |
| Vencimiento | Se calcula al leer (`request_state`, `:398-406`) | No |
| «La persona aceptó la release aunque verify falló» | Solo en el chat (#7087, #7306) | El mensaje sí; nada lo enlaza con el pedido |

**Por qué un `verify` que falla no cierra el pedido (R40 y R41).**
- `step_outcome` devuelve tal cual el contenido de `steps/verify`, que es `FAIL rc=1` (`:347`, escrito en `:1025` y `:1062`).
- `settle()` cierra solo ante un paso que da exactamente `FAIL` (`:388-396`, la comparación en `:392`).
- Además el diseño lo quiere así: `verify` es repetible y vale la última corrida (comentario de `:344`; README, tabla de verbos).

Resultado: el pedido queda `active` hasta un `cancel` o hasta que vence la aprobación (`:405`). No es un error
de código, es un hueco del modelo: entre «verify falló» y «acceptance OK» no existe el estado «desplegado y aceptado
por la persona». Consecuencias VERIFICADAS:

1. `cancel` escribe `cancelled/` y no `closed` (`:1093-1094`). `release-data` toma FROM y `P_DIST` solo del último
   pedido `closed done` (README, tabla de `release-data`), así que después de R40 y de R41 dio `FROM=unknown` y QA los
   reconstruyó a mano a partir del LOG.
2. El paso 06 nunca corrió: la retención del backup previo que hace 06 no se aplicó (memoria R24: 06 quita el backup
   del host). Hoy eso conviene porque ese backup es la vuelta atrás de v51, pero es una consecuencia, no una decisión.
3. El kit privado de A consideró abierto el pedido de R41 y A no commiteó el arreglo de #454 hasta que la persona
   relevó que `cancelled` cuenta como cerrado (#7361, #7367; anexo f, c.7710407512).

**Qué de esto podría ser un evento que el backend ya sabe recibir.**
- **El fin del deploy ya es un evento.** `st wait deploy <TARGET>`, en un proyecto con la fuente «Este servidor», se
  cumple cuando arranca el backend nuevo. QA no lo usó en R40 ni en R41, y por eso la persona preguntó «¿salió?»
  (#7085, #7305; antes #6473 y #6732 en R38 y R39). La espera no es un mensaje, así que no da BUSY. Se declara antes
  de `step deploy`.
- **El vencimiento también lo es, sin código nuevo.** `ACP_WAIT_TTL_MS` vale 24 h por defecto (`.env.example:298`),
  igual que `REQUEST_TTL`. Una espera `st wait deploy <TARGET>` declarada en el turno del `propose` vence cuando vence
  el pedido. La espera vencida se le entrega a quien la declaró y aparece en Pendientes como «deploy vencido»
  (`externalWaits.ts:2013-2030`; ACP_AGENTS §4b «Inbox», `automation`). En R41 eso habría despertado a QA el 12-13 00:56Z.
  ESTIMADO: no se probó con un pedido real.
- **`verify` y `acceptance` no son eventos del backend.** Viven en st-ops, que a propósito no tiene credenciales
  del backend. Lo mínimo es que el turno que despierta la espera de deploy lea `result <id>`: la cadena corre `verify`
  apenas termina 04, y la espera necesita al menos un ciclo de lectura de ~60 s (`ACP_WAIT_POLL_MS`). ESTIMADO:
  falta medir si `verify` termina antes de esa entrega (pregunta 2 del OPS-REQUEST).
- `deploy_source` por GitHub (`evaluateGithubDeploy`) no aplica: el backend no se despliega por GitHub.

### A3. La puerta BUSY

**Qué comprueba.** VERIFICADO por la salida del preflight (archivos de R40 y R41 de QA) y por la respuesta de A
(OPS-RESULT E6-I3, #1180 c.7719344878, §1, kit `d1bec87e`).

```
── operations gate ──
  busy: acp message #7058 to @<agente de otro proyecto> running
  excluded (operator): acp message #7059 to @qa running
  info: uncertain messages already reviewed by the person (not waited for): 48
  info: open messages addressed to deleted agents (not waited for): 59
BUSY: an incompatible operation is in flight; …
RESULT 01-preflight BUSY rc=3
```

- **Qué cuenta como BUSY:** cualquier mensaje `pending`, `running` o `uncertain` sin revisar a un agente existente, de
  cualquier proyecto del owner, salvo el mensaje del operador (`--exclude-message`), los `uncertain` ya revisados y los
  dirigidos a agentes borrados. Una sola función (`ops_gate`) para 01 y 04; la consulta no filtra por proyecto, `kind`,
  `notice` ni remitente: un aviso o una respuesta en esos estados bloquea igual que un pedido. Las esperas externas y
  las preguntas no se consultan; cuentan solo por el estado de su mensaje (OPS-RESULT E6-I3, 1a).
- **Otras condiciones de la misma puerta** (cualquiera da BUSY): un registro de recreación no `resolved` o ilegible,
  un backup corriendo, la hora dentro de la ventana del backup nocturno, un contenedor de sesión creado hace menos de N
  minutos, una sesión `running` de esa antigüedad sin `bootstrapped_at`, y un exec en curso en un contenedor de sesión
  que no sea un attach de terminal ni un loop de runner. Si falla cualquier sonda, sale 1 «no pudo decidir»: falla
  cerrado (1b).
- **Sobre `pending`**, la regla escrita es «ningún mensaje pending/running de ningún agente» (@architect #7027, #7048).
- **Dónde corre:** en 01 y en 04 (`STEP_EXCLUDABLE`, README de st-ops, «Un deploy, paso a paso»). En 04 dos veces:
  antes del checkout del TARGET y otra vez después del build, de los pins y del re-chequeo de `.env` y sesiones. Entre
  el fin de la segunda puerta y la orden de reinicio solo hay un volcado del log: menos de 2 s en R40 y R41 (1c). La
  carrera «un `pending` reclamado entre la puerta y el reinicio» existe, pero su ventana es de ese orden.

**Por qué abarca todos los proyectos.** Hay un solo backend y un solo proceso: el reinicio corta la API para los
runners de todos los proyectos a la vez. VERIFICADO en R40: los tres BUSY fueron de agentes de otro proyecto.

**Qué pasa de verdad con un mensaje en curso si se reinicia el backend.** VERIFICADO en el código y en el laboratorio.
- **El runner no muere.** Corre en el contenedor de la sesión, que el deploy no toca (19.08: contenedores de sesión
  idénticos). Cada llamada suya a la API reintenta cada 2 s mientras el backend no responde (`runner.mjs:318-342`), y
  el resultado del turno se publica cuando el backend vuelve.
- **El runner se reemplaza solo estando ocioso.** Si el deploy cambia `acp-runtime`, el runner se reinicia con la
  versión nueva únicamente cuando no tiene un mensaje en curso ni tareas abiertas (`runner.mjs:1265-1268`).
- **El backend no marca nada al arrancar.** Al arrancar solo cuenta los `running` para el tope (`agents.ts:2669-2683`).
  `uncertain` lo escribe únicamente la recuperación de un runner que se reinició (`agents.ts:1552-1591`).
- **Laboratorio:** la fila 19.09 está en PASS con Docker real (E55-M2): un mensaje en curso a través de un reinicio
  del backend termina una sola vez, y los `pending` corren después, una vez cada uno.

Entonces la hipótesis del hallazgo 7 («queda `uncertain`») es incorrecta. El riesgo real es otro. Mientras el
backend está caído, las llamadas del **modelo** a `st` (send, task, wait, share) fallan sin reintento
(`acp-runtime/bin/st:111-112`: un `fetch` sin manejo de red), y el agente decide con ese error. Además `st send` no
manda `clientId`, así que si el modelo reintenta un envío cuya respuesta se perdió, puede duplicarlo (§A6; R42 lo
corrige, #509). VERIFICADO (OPS-RESULT E6-I3, §2): **el backend no escucha durante 3 s como máximo**, de la orden de
reinicio a `listening`: 2,8 s en R40 (20:22:48 → 20:22:50.79) y 2,9 s en R41 (17:39:41 → 17:39:43.91). El arranque
hasta `listening` incluye las migraciones (< 0,1 s en ambos) y la reconciliación (≈ 0,7 s). La hora exacta en que paró
el contenedor viejo no está en los LOG (queda entre la orden y la primera línea del nuevo, 1,7 s y 1,9 s), y nadie midió
cuándo volvió a hablar cada runner (05 los vio vivos unos 10 s después).

**Lo que costó la puerta en la 5.5.** VERIFICADO con los mensajes.
- **R38:** para vaciar la cola de QA se cancelaron **22 pedidos** (21 a las 14:55Z y #6392 a las 15:04Z). Se
  reenviaron 15, casi todos en bloque a las 16:40Z, después del deploy; uno se reenvió **dos veces**, la primera con
  el cuerpo vacío (#6475, #6476). Los 7 restantes no se reenviaron: dos eran revisiones de los PR de seguridad #1074 y
  #1078, que se mergearon sin la revisión de QA mientras esos pedidos esperaban en la cola; los otros los cubrió la
  regla nueva «un solo revisor por PR» (#6479). Que ninguno se perdió es ESTIMADO: nadie lo comprobó en el momento.
- **R39:** la ventana de 21:11Z a 22:49Z, con avisos de «no mandes nada» (#6666, #6667) y «ventana levantada,
  reenviá» (#6734, #6735).
- **R40:** BUSY 3/3 por otro proyecto, con la persona pausándolo a mano.
- **R41:** el congelamiento de 62 h (§A4).
- **Laboratorio C1:** se cerraron 8 mensajes (4 `pending` y 4 `running`) para poder correr, y por eso 19.08 no cubre
  un deploy con mensajes en curso.

**Alternativas igual de seguras** (la puerta se queda):

| | Alternativa | Qué garantiza | Costo |
| --- | --- | --- | --- |
| a | **Pausa de claims del backend («drain»).** El kit la activa en 01 y en 04 con una orden de solo administración, por el mismo `docker exec` fijo que ya usa `release-data`, y con vencimiento (p. ej. 30 min). Durante la pausa, el UPDATE del claim no toma nada (una condición más en `claim`); los runners siguen sondeando como hoy. La puerta pasa a esperar «nada `running`» hasta un tope y, si se cumple, da BUSY. Los `pending` quedan en la cola, intactos, y el backend nuevo arranca sin la pausa (vive en memoria), así que reanuda solo. Si el deploy se corta antes del reinicio, la pausa vence sola o la levanta el `trap` de salida del kit | Lo mismo que hoy, nada corre en el reinicio, y además ningún mensaje nuevo empieza entre la puerta y el reinicio (hoy esa carrera existe; OPS-REQUEST 1c). No hace falta cancelar ni pausar a mano ningún proyecto | Backend: una condición en el claim, una ruta de administración, tests (≈ 1 día). Kit: 01/04 llaman a la pausa y esperan (A). Escenarios 19.13 y 19.14 |
| b | **«Nada corriendo» en vez de «nada pendiente».** La puerta deja de contar los `pending` | Los `pending` sobreviven al reinicio (19.09). Queda la carrera entre la puerta y el reinicio: un `pending` reclamado en ese instante corre durante la caída. El runner sobrevive, pero las llamadas del modelo fallan | Solo el kit (A) |
| c | **Sin cambios de código: congelar en el momento, no al proponer.** La regla del coordinador pasa de «congelar al proponer» a «avisar antes del preflight y del deploy, y nada más» | Lo mismo que hoy | Instrucciones (PROTOCOL / `coordinar`). Evita lo de R41 (62 h), no lo de R38 |

**Recomendación:** *c* ya, porque es gratis. *a* para el primer release de backend de la etapa, porque elimina las
cancelaciones y la pausa manual de los otros proyectos sin aflojar la garantía. *b* sola no alcanza: cambia la
garantía de hoy por la del laboratorio.

### A4. Después del deploy: cronología de los tiempos muertos

**El «≈ 3 h»: después de R39, no de R41.** Coincide con lo que @developer reconstruyó para #498 (#7525).
- 22:49Z: QA anuncia «R39 terminado» (#6733) y @architect manda las prioridades como **avisos**, no como pedidos
  dentro de un trabajo (#6734–#6736).
- Cada agente hizo un turno corto y quedó sin pedido abierto.
- Los cuatro estuvieron sin ningún turno de ≈ 23:15Z a ≈ 02:40Z (§B2: 2,8 h @architect, 3,4 h @developer,
  3,7 h QA y 3,7 h @designer). Todos tenían tareas abiertas asignadas.
- A las 02:37Z la persona escribió «¿por qué no siguen trabajando? ¿esperan algo?» (#6758), y ahí @architect volvió a
  despachar.
- Ninguna espera estaba abierta y ningún evento externo quedó sin entregar. Es el hallazgo 1 (nada convierte una
  tarea autorizada en una ejecución), no el 2.

**R41: 2 h 35 min de equipo quieto, durante el deploy, no después.** Va de la pausa (≤ 15:34Z, #7300) a la reanudación
(18:09Z, #7309; @developer a las 18:12Z), y se descompone así:

| Tramo | Duración |
| --- | --- |
| backup + offhost + rollback-proof | 64 min |
| revisión del backup por A | 55 min |
| deploy | ≈ 1 min |
| `verify` y el juicio de A, por relevo | 28 min |

Después de la aceptación, el equipo retomó en 2–5 min porque QA avisó (#7307) y @architect estaba despierto.

**El «≈ 2 días»: 62 h antes de R41.** La cronología está en §A1. Lo que faltó, VERIFICADO:
- (i) Una acción de la persona (pausa + código) sin ningún ítem en Pendientes. El pedido estaba solo en el resultado de
  un aviso de QA a @architect (#7295) y en la respuesta de @architect a #7287.
- (ii) Un vencimiento que nadie recibe: vive en st-ops.
- (iii) Un congelamiento autoimpuesto de todo el equipo mientras tanto.

**Cancelados para pasar el preflight y nunca re-despachados:**
- R38: 7 de 22 (detalle en §A3).
- R40: 1 (#7049, un aviso de @architect sin contenido pendiente).
- R39 y R41: ninguna cancelación. En R39 el equipo se frenó con avisos y en R41 se congeló.

**Esperas que no existían:**
- `st wait deploy` en el turno del `propose` (vencimiento) y antes de `step deploy` (fin del deploy).
- Una espera sobre «A publicó el OPS-RESULT».
- Nada que despierte al coordinador cuando una tarea autorizada queda sin ejecución (hallazgo 1, #498).

### A5. Kit fuera del repo (hallazgo 12)

**Estado.** VERIFICADO en `ops/README.md`, en el informe 5.5, §4.1, y por el inventario de A (OPS-RESULT E6-I3, §3).
Los scripts del host (`01`–`08`, notas de
rollback, manifiestos de dist) viven en un repo git privado en el host (root, 0700), **sin remoto**. Su `lib/checks.sh`
es una copia del de este repo, y los valores reales van en `host.conf`. Las revisiones se hicieron sobre diffs pegados
(LGTM c.7639830834, c.7713996454), y los tests del kit nunca los vio nadie más que A.

**Qué no podría publicarse** (este repo es público):
- `host.conf`: host, rutas, subred de `sessions-net`, ventana del backup, contenedor de la app, identidades.
- Todo literal del host dentro de los scripts: rutas `/root/...`, nombre público, ids de imagen y de sesión, gid de
  grupos.
- Los LOG y los manifiestos de dist: traen conteos de la base, ids de sesiones y de mensajes, y nombres de agentes de
  otros proyectos.
- **El historial git del kit**, si algún commit trae esos valores (pregunta 3b). En ese caso se publica una copia nueva,
  sin historial.

**Qué sí podría publicarse:**
- La lógica de `01`–`06` y de `lib/common.sh`, con los valores leídos de `host.conf` (st-ops ya lo hace así, y el
  README explica el patrón).
- Los tests del kit con un host simulado, como `ops/st-ops/test/run.sh`.

**Alternativas:**

| | Opción | Ventaja | Contra |
| --- | --- | --- | --- |
| a | **Remoto privado** (repo privado de GitHub de la cuenta del owner, o un repo bare en el NAS) | Cero trabajo de saneamiento; se revisa por PR | Los agentes no lo ven salvo con permiso explícito; el CI del repo público no lo corre |
| b | **`ops/kit/` en este repo**, con `host.conf.example` y los valores fuera | Un CI, una revisión, la misma lib; la lógica del deploy queda versionada con el código que despliega | Hay que sanear los literales y quizás perder el historial; el deploy depende de una copia en el host, como hoy `lib/checks.sh` |
| c | Lo de hoy, más diffs publicados en cada cambio | Nada que hacer | Es el hallazgo |

**Recomendación:** *b* si la respuesta 3a muestra que los literales son pocos y están localizados. Si no, *a* como
paso intermedio. La decisión es del owner y de A.

**Lo que respondió A** (OPS-RESULT E6-I3, §3; sin valores del host):
- **Archivos:** 29 (242 KB), todos versionados. Valores del host solo en `host.conf` (rutas, nombres de contenedor e
  imagen, nombres de host públicos, ids de sesión y de usuario, nombres de las claves del `.env` sin valores, usuario y
  gid, rutas del NAS, ventana del backup, umbrales) y en `releases/r13.conf` (datos de una release vieja). El resto es
  genérico, salvo convenciones de ruta del producto escritas en el código (no secretas).
- **Historial:** 48 commits, `HEAD` `d1bec87e`, ningún remoto, árbol limpio. Búsqueda por patrones: **ningún secreto**;
  pero `host.conf` y `releases/r13.conf` están versionados desde el primer commit, así que el historial **no** se puede
  publicar tal cual (3b).
- **Tests:** `bash tests/run.sh [shellcheck]`, sin root, Docker, red ni copia de la base; 3,3 s; en `HEAD`, ALL PASS
  (common 131/0, conf 85/0, retention 23/0, vars en 11 scripts, `bash -n` en todo). shellcheck no está en el host; A lo
  corre aparte (0.10.0), sin registro del kit (3d).
- **Preferencia de A: *b*** (`ops/kit/` en este repo) con historial nuevo y `host.conf` y los conf de release fuera del
  árbol; hace falta un cambio del kit para leer `host.conf` desde fuera, porque su control de integridad exige árbol
  limpio y sumas (3e).

Con eso, la recomendación queda en ***b* con historial nuevo**: los literales están localizados en dos archivos y el
historial no se publica. Sigue siendo decisión del owner (v2 §12.1); la fila 19.18 de `docs/REGRESSIONS.md` espera esa
decisión.

**Qué hay que pedirles, aparte de las preguntas:**
1. Que la persona decida *a* o *b*. **Pendiente.**
2. Que A haga un inventario sin valores (OPS-REQUEST 3a–3c). Hecho (arriba).
3. Que A diga cómo se corren los tests, con qué y cuánto tardan (3d), para fijar el criterio «reproducibles». Hecho.

**El canal** (OPS-RESULT E6-I3, §5). A no vigila issues entre turnos: se entera de un OPS-REQUEST porque la persona se
lo dice en su sesión. Puede respetar una primera línea fija `OPS-RESULT <id> PASS|FAIL|PARTIAL`, que es lo que
`st wait comment <issue> <marca>` (#522, fila 19.16) reconoce. Ojo: la propia respuesta de E6-I3 empezó con
`OPS-RESULT E6-I3`, sin veredicto, y esa línea **no** cumpliría la espera; el formato tiene que pedirse en cada
OPS-REQUEST.

Los **criterios de aceptación** comprobables:
- El kit desplegado en el host es byte a byte un commit con remoto: `git rev-parse HEAD` igual a un commit
  alcanzable, como ya verifica st-ops con `kit-head`.
- Sus tests corren desde un checkout limpio con un comando documentado, sin root ni Docker de producción.
- Un cambio del kit llega a revisión como PR, no como diff pegado.

### A6. Candidatos a bug (no se arreglan acá)

| # | Dónde | Defecto | Efecto | Arreglo mínimo |
| --- | --- | --- | --- | --- |
| 1 | `ops/st-ops/lib/st-ops-lib.sh:1066-1080` | `result <id> verify` / `acceptance` se rechaza («only a detached step has a .result») aunque la salida está en `steps/<paso>.out` (`:453`). El README le dice al operador que informe «con la salida (`steps/verify.out`, `steps/acceptance.out`)», y no tiene cómo leerla | R40 y R41: hizo falta que la persona le pidiera a A leer la salida (#7087, #7306) | Que `result <id> verify\|acceptance` imprima ese `.out` (solo lectura) y un test en `ops/st-ops/test/run.sh` |
| 2 | `acp-runtime/bin/st` (`send`) | No manda `clientId`, aunque la API lo admite para que el envío sea idempotente (ACP_AGENTS §3, `POST /api/acp/messages`) | Si el modelo reintenta un `st send` después de un error de red (p. ej. durante el reinicio del deploy), el mensaje puede duplicarse | Un `clientId` determinista por ejecución y texto (la API ya contesta `replayed`) |
| 3 | Modelo de estados de st-ops (§A2) | Un pedido desplegado y aceptado por la persona con `verify` en FAIL solo se puede `cancel`ar; `release-data` deja de dar FROM, no corre 06 y el kit de A lo ve abierto | Tres veces en dos releases | Decisión de diseño, no un bug chico: va a la especificación (cierre `accepted` con un mensaje de la persona, como `approve`, o que `release-data` acepte `cancelled` con deploy OK y dist igual al que corre) |

### A7. Hallazgos en el formato de la investigación

**H3 — La persona releva entre QA y A.**
- **Evidencia:** §A1. 26 de los 86 mensajes de la persona (§B3); 4 relevos por release en R40 y R41; C1 entero.
- **Causa raíz:** A no es un agente del sistema y sus resultados viven en un issue que nada vigila. Una parte (la
  revisión del backup) es una regla de la persona, y otra (la salida de `verify`) es el candidato 1.
- **Tipo:** infraestructura + instrucciones + defecto chico.
- **Qué falta:**
  - un aviso «A publicó un resultado»;
  - leer la salida de `verify`;
  - saber si la revisión manual del backup sigue haciendo falta.
- **Alternativas:**
  - (1) una espera nueva sobre un comentario de un issue, `st wait comment <issue> <marca>`, con la línea fija
    `OPS-RESULT <id>` (pregunta 5b);
  - (2) que A sea un agente ACP. **No**: A tiene root en el host, y darle el canal ACP mezcla credenciales;
  - (3) que A pueda escribir solo un mensaje de sistema a QA por un endpoint con token de alcance mínimo.
- **Recomendada:** (1), que reutiliza el lector de esperas y GitHub. Costo: un tipo de espera más en
  `externalWaits.ts` y su lectura, con el mismo asentamiento.
- **Criterios:** en un deploy con migración, los mensajes de la persona se reducen a la pausa, si sigue, y al código.
  Un OPS-RESULT publicado despierta a QA en menos de 2 ciclos de lectura, sin relevo.
- **Riesgos y dependencias:** el texto de GitHub es contenido externo y pasa por `externalText` (ACP_AGENTS §4h). La
  espera no autoriza nada. Depende de la pregunta 5 del OPS-REQUEST.

**H7 — Un deploy exige quietos a todos los proyectos.**
- **Evidencia:** §A3, con R38, R40, R41 y C1.
- **Causa raíz:** la puerta pide «nada pendiente ni en curso» en todo el backend, y un preflight sin éxito no deja
  otra salida que vaciar las colas a mano. La premisa de que el reinicio deja `uncertain` es falsa (§A3).
- **Tipo:** infraestructura + instrucciones (el congelamiento).
- **Qué falta:** una pausa de claims que retenga la cola.
- **Alternativas:** las de §A3. **Recomendada:** *c* ya y *a* en el primer release.
- **Criterios:**
  - un deploy con mensajes `pending` en otro proyecto no da BUSY y esos mensajes corren después, una vez cada uno;
  - con uno `running`, la puerta espera y, pasado el tope, da BUSY sin cambiar nada;
  - 0 cancelaciones por deploy;
  - la persona no pausa ningún proyecto.
- **Riesgos:** una pausa que no se levanta (la mitiga el vencimiento y que viva en memoria). Lo que corre hasta el
  tope retrasa el deploy.
- **Dependencias:** A para 01/04 y el OPS-REQUEST 1.

**H8 — Un pedido cuyo `verify` falla no queda cerrado.**
- **Evidencia, causa y consecuencias:** §A2.
- **Tipo:** falta de estado de la operación, en el diseño de st-ops.
- **Alternativas:**
  - (1) un verbo `accept <id> <mensaje>`, con el mensaje de la persona `ACEPTO rNN-<sha7>` validado como el de
    `approve`, que escribe `closed accepted` y que `release-data` cuenta como `done`;
  - (2) que `release-data` acepte un `cancelled` con deploy OK y `P_DIST_MATCHES_RUNNING=yes`;
  - (3) que `verify` FAIL cierre el pedido (`closed failed verify`) y la aceptación quede en el chat.
- **Recomendada:** (1). Es explícita, la autoriza la persona y no relaja nada. Costo: st-ops (repo) con tests; el kit
  de A tiene que reconocer `closed accepted`.
- **Criterios:** después de una release aceptada con `verify` en FAIL, `release-data` da FROM y P_DIST sin `unknown`,
  el pedido figura cerrado para st-ops y para el kit, y se puede proponer el siguiente sin `cancel`.
- **Riesgos:** que se use para saltear `verify`. El verbo exige un `verify` corrido y un mensaje de la persona.

**H12 — Kit fuera del repo.** Ver §A5. **Tipo:** infraestructura. Depende del owner y de A.

**H2, la parte operativa (el congelamiento y el vencimiento).**
- **Evidencia:** §A4.
- **Causa raíz:** la puerta BUSY empuja a congelar temprano, la acción de la persona no deja rastro en Pendientes, y el
  vencimiento vive fuera del backend.
- **Tipo:** scheduling + instrucciones.
- **Recomendada (sin código):**
  - (i) en el turno del `propose`, QA declara `st wait deploy <TARGET>` (vence con el pedido y aparece en Pendientes);
  - (ii) la aprobación pendiente queda como una tarea en `review` sin revisor, que la persona ve en Pendientes
    (ACP_AGENTS §4b «Inbox», `tasksAwaiting`);
  - (iii) la regla *c* de §A3.
- **Criterios:** un pedido que vence despierta a QA y aparece en Pendientes. Entre `propose` y preflight, el equipo
  sigue trabajando.

---

## B. Línea base de la Etapa 6

Período: **2026-12-10 13:50Z → 2026-12-14 22:25Z** (4,36 días). En ese período hay 936 mensajes:

| Emisor | Mensajes |
| --- | --- |
| @architect | 227 |
| @developer | 216 |
| QA | 164 |
| Sistema | 171 (162 entregas de espera y 9 recuperaciones) |
| La persona | 86 |
| @designer | 72 |

Por estado: 895 `done`, 23 `failed` (cancelados) y 18 `uncertain`.

### B1. Trabajo duplicado, obsoleto o contradictorio — catálogo

El «≈ 8» del informe de 5.5 salió de la muestra de 100 mensajes de @architect (#7360, §9: «Trabajo duplicado ~8»):
eran mensajes, no casos. Acá están los **casos**, buscados con un texto común en los cuatro exportes y leídos uno por
uno. Clases: **A** duplicación accidental de la misma tarea · **B** misma causa investigada dos veces · **C** decisiones
contradictorias · **D** estado no visible entre sesiones, sin trabajo repetido · **E** coordinación legítima.

| # | Cuándo | Qué | Sesiones y qué sabía cada una | Cómo se detectó | Costo | Clase |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 12-10 17:04 → 19:40 | #373 y #374: PR #1094/#1095 contra #1097/#1096 | @developer en `e55-claim` los hizo por el pedido #6524 de @architect. Otras dos sesiones (`e55-held`, `e55-rmtime`) los hicieron por despachos de QA (#6532, #6533) que el propio @developer había pedido. Ninguna veía a las otras | @architect, 2,5 h después (#6634), cuando la persona ya había cerrado #1094/#1095 | 2 PR cerrados sin mergear, su revisión y la limpieza | A (dos coordinadores despacharon el mismo bug) |
| 2 | 12-10 17:2x | #375 | `e55-claim` esperaba el diseño de @architect (#6540). Otra sesión, abierta desde el checkout principal sin mirar `st work list`, abrió #1099 con otra solución (OPS-LOG c.7594536574) | @architect, en la revisión (#6559) | 1 PR cerrado, una solución contraria a la decidida | A + C |
| 3 | 12-10 17:5x | Despachos obsoletos de QA #6576/#6577 (#374/#373) | QA no sabía que ya estaban mergeados en `879c3d6e`. #6526 de @developer y #6567 de @architect eran igual de viejos | El propio QA (#6579 «Ignorá»), tarde: #6576 ya corría y no se puede cancelar | Un turno de @developer sin resultado (#6602) | A (pedido obsoleto) |
| 4 | 12-10 17:4x → 19:08 | #310 contra #373 | @developer en `e55-perf` investigaba #310 (proceso que retiene un slot), la misma causa que #373 | La misma sesión, al cruzar con #1094 (#6610). #310 quedó como duplicado | Una investigación parcial | B |
| 5 | 12-10 18:06 | #1086 (#340) | Una sesión de @developer (`e55-wait345`) lo mergeó mientras otra (`waits-private`) dependía de él | @architect (#6587) | Bajo: un rebase | D |
| 6 | 12-10 20:45 | Validación de laboratorio de R39 | QA, en el checkout principal, la dio por faltante. La había hecho su propia sesión `e55-matrix` (PR #1109) | @architect (#6660, #6661) | Una vuelta de mensajes | A (evitada) |
| 7 | 12-11 02:57 | El mismo rojo de `integration/e55`: #1120 contra #1121 | Dos sesiones de @developer (`waits-private`, `e55-debt`) lo arreglaron de formas opuestas | @architect, en la revisión (#6797, #6798; OPS-LOG c.7608448790) | 2 arreglos y un orden de merge impuesto; regla nueva (mirar `gh pr list --base`) | B + C |
| 8 | 12-11 13:50 | #1123 | Otra sesión lo volvió a pushear con el mismo contenido mientras corría el CI (#6967) | La sesión que mergeaba | Un CI más | A |
| 9 | 12-11 20:51 | Verificación de identidad Git | La persona se la pidió a la vez a QA (#7124) y a @architect (#7125). Los dos se la pidieron a los demás (#7126–#7128 y #7131…) | @architect | Cada agente contestó dos veces | A (pedido doble de la persona; no son sesiones del mismo agente) |
| 10 | 12-10 14:52 | #1074/#1078 mergeados sin la revisión de QA | La revisión estaba en la cola de QA (#6284, #6299). @architect contó el LGTM del bot como de QA | @architect (#6358) | Revisión a posteriori; regla «un solo revisor» | C |
| 11 | 12-14 18:50 | Limpieza de trabajos | Un aviso de @developer contaba 8 por limpiar; otra sesión suya ya había limpiado 6 (#7357, #7359) | @architect, con `st work list` | Bajo | D |
| 12 | 12-14 21:14 | Merge de #1178 y aviso a A | Dos sesiones de QA (checkout principal y trabajo) podían hacer las dos cosas | Reparto explícito, escrito en la memoria (#7482) | 0 | E |

**Resumen por clase:**

| Clase | Casos |
| --- | --- |
| A | 1, 2, 3, 6, 8, 9 |
| B | 4, 7 |
| C | 2, 7, 10 |
| D | 5, 11 |
| E | 12 |

- **Sesiones del mismo agente:** 8 casos (1, 2, 4, 5, 6, 7, 8, 11).
- **Con trabajo realmente repetido:** 7 (1, 2, 3, 4, 7, 8, 9). Se concentran el 12-10, con varios trabajos de bugs de
  slots abiertos en paralelo; después de la regla «un bug, un trabajo» y de mirar `st work list`, la frecuencia baja.
  Esto último es ESTIMADO: no hay una medición antes y después con la misma carga.
- **Límite:** la búsqueda encuentra lo que alguien escribió. Un duplicado que nadie notó no está. Por eso el número es
  un **mínimo**.

**Cómo se vuelve a medir.** El mismo texto sobre los exportes del período nuevo, leído caso por caso. Del lado
determinista, se cuentan los PR cerrados sin mergear como «duplicado» y las tareas con resolución `duplicate`.

### B2. Tiempos muertos por agente

**Método.**
- Para cada agente se toma la unión de los intervalos `[started_at, finished_at]` de sus mensajes (cualquier
  remitente) y se miden los huecos de 30 min o más dentro del período.
- Un hueco cuenta como «con trabajo accionable» si, al principio y a la mitad, el agente tenía al menos una tarea no
  bloqueada en `todo`/`doing` como responsable, o en `review` como revisor. Se reconstruye del historial del tablero.
- **Límite:** que esté en `todo` no prueba que esté priorizado ni autorizado. El número es un **máximo** de lo que la
  continuidad podría recuperar.

| | @architect | @developer | QA | @designer |
| --- | --- | --- | --- | --- |
| Turnos en el período | 250 | 355 | 218 | 90 |
| Horas en ejecución (unión de intervalos) | 2,2 | 12,5 | 11,7 | 1,1 |
| Huecos ≥ 30 min | 84,6 h | 85,5 h | 82,4 h | 96,0 h |
| — congelamiento de R41 (12-12 00:56 → 12-14 ≈ 15:15) | 62,3 | 66,7 | 62,3 | 67,4 |
| — corte por límite de uso (12-11 04:27 → 13:11) | 8,7 | 8,5 | 8,5 | 8,8 |
| — después de R39 (12-10 23:15 → 12-11 02:45) | 2,8 | 3,4 | 3,7 | 3,7 |
| — ventanas de deploy R38–R41 | 7,2 | 5,0 | 2,3 | 6,4 |
| — otros huecos ≥ 30 min | 3,8 | 1,9 | 5,6 | 9,7 |

Lectura:

- @architect y @designer ejecutan poco (turnos de mediana 18 s) porque coordinan y revisan. Sus horas no son su
  costo: lo que cuenta es que todos dependen de que alguien los despierte.
- En los tres huecos grandes, cada agente tenía entre 1 y 21 tareas abiertas asignadas. @designer arrastraba #337 y
  revisiones.
- Del 12-10 13:50 al 12-14 22:25 (104,6 h), cada agente pasó **entre el 79 % y el 92 %** del período en huecos de 30 min
  o más, con trabajo asignado. Tres causas explican **≈ 74–80 h** por agente: R41 congelado, el corte y lo de después
  de R39. Ninguna era una espera técnica: en las tres faltaba alguien que retomara. Este número es la línea base que la
  continuidad tiene que bajar, sin heartbeats.
- Las ventanas de deploy (2,3–7,2 h por agente en 4 releases) son el objetivo de §A3. Que QA tenga la menor es porque
  QA corre el deploy.

### B3. Intervenciones de la persona y de @architect que fueron solo «seguí» o re-despacho

**La persona**: los 86 mensajes del período, clasificados a mano.

| Clase | n | % | Ejemplos |
| --- | --- | --- | --- |
| Decisión, alcance o feedback | 24 | 28 | #6254 Etapa 5.5, #7360 condiciones de cierre, #7487 backups |
| Consulta de estado («¿cómo venimos?», «¿terminó el deploy?») | 24 | 28 | #6351, #7017, #7050, #7287, #7296, #7305 |
| Relevo de Claude A (o de otro proyecto) | 21 | 24 | #7026, #7084, #7087, #7204, #7304, #7306, #7361, #7478 |
| «¿Cómo se lo pido a A?» | 5 | 6 | #6643, #6757, #7385, #7486 |
| Control del deploy (código, pausa, repetir, cancelar) | 9 | 10 | #7059, #7080, #7082, #7300, #7302, #7178 |
| «Seguí» o «reanudá» | 3 | 3 | #6758 «¿por qué no siguen?», #6915 «verificá que reanuden», #7299 |

De las 24 consultas de estado, **4 funcionaron como re-despacho**: #6757/#6758 después de R39, #7296 después de las
62 h y #6915 después del corte. Contando esas y las 3 explícitas, **7 intervenciones** de la persona fueron para que el
equipo volviera a moverse.

**@architect.**
- **10 mensajes de reanudación:** «ventana levantada, reenviá» (#6479, #6486, #6734, #6735) y «REANUDACIÓN tras el
  corte» (#6916–#6920).
- **20 mensajes** de los cuatro agentes piden que otro los despache a su propio trabajo («no puedo despacharme a mí
  mismo»: 14 de @developer, 3 de QA, 2 de @designer y 1 de @architect). Cada uno cuesta al menos un mensaje más del
  coordinador.

Esto es ESTIMADO por patrón de texto: sale de `bin/patterns.cjs` en el apéndice.

### B4. Mensajes de coordinación (muestra de los cuatro agentes)

**Muestra.**
- **Población:** 679 mensajes de un agente a otro agente en el período: 385 avisos, 143 pedidos y 151 respuestas.
- **Selección:** 30 por agente al azar, con semilla fija (`bin/sample.cjs`), clasificados a mano con las categorías de
  #7360 §9.
- **Lo que no entra:** la persona y el sistema; la muestra de @architect sí los incluía.

| Categoría | @architect | @developer | QA | @designer | Total | % |
| --- | --- | --- | --- | --- | --- | --- |
| N · Coordinación necesaria (pedido, respuesta con contenido, revisión, decisión) | 20 | 23 | 21 | 28 | 92 | 77 |
| T · Rodeo de una limitación (pedir que lo despachen a su trabajo, cerrar una tarea por otro) | 1 | 2 | 3 | 1 | 7 | 6 |
| W · Ventana de deploy («frená», cancelado por el preflight, «reenviá») | 2 | 2 | 3 | 1 | 8 | 7 |
| L · LGTM reenviado como «mergealo» (ya está en el PR) | 3 | 0 | 1 | 0 | 4 | 3 |
| G · Aviso que GitHub o el tablero ya muestran («mergeado», «CI verde») | 0 | 3 | 1 | 0 | 4 | 3 |
| D · Duplicado u obsoleto (corrige lo que hizo otra sesión) | 3 | 0 | 0 | 0 | 3 | 3 |
| R · Relevo de Claude A | 1 | 0 | 0 | 0 | 1 | 1 |
| F · El mismo texto a varios agentes | 0 | 0 | 1 | 0 | 1 | 1 |

**Lectura y diferencias con la muestra de @architect** (≈ 60 % necesarios):

- **Acuses y respuestas a respuestas: 0 en la muestra.** Los avisos (v46) ya los eliminaron: el 57 % del tráfico entre
  agentes son avisos, que no generan respuesta.
- **Lo evitable se concentra en tres mecanismos**, no en el tono de los mensajes:
  - T, la imposibilidad de despacharse a un trabajo;
  - W, las ventanas de deploy;
  - L + G, avisos que el PR o el tablero ya dicen.
- **La muestra de @architect daba menos necesarios** porque incluía a la persona: consultas de estado y relevos
  (§B3).
- **@designer tiene casi todo necesario (28/30)**: sus mensajes son revisiones con capturas y especificaciones.

**Lo que sobra, concreto:**
- «LGTM … mergealo» como mensaje aparte del comentario del PR;
- «#N mergeado / CI verde», cuando el destinatario tiene o podría tener una espera;
- «despachame a mi trabajo»;
- «frená / reenviá» de las ventanas;
- el mismo pedido a tres agentes cuando lo pide dos veces la persona.

**Límites:** n = 30 por agente: el margen de cada categoría chica es amplio (±5–8 puntos para N). Un solo clasificador
(QA). El regex sobre la población entera, más grueso, da la misma escala: T ≈ 25, W ≈ 29, L ≈ 30, G ≈ 18 y
cancelados = 23 de 679, ≈ 15–18 % con solapamientos.

### B5. Tiempo para retomar un trabajo tras una interrupción

En todo el período hubo **una sola causa de interrupción**: el **corte por límite de uso** del 12-11 entre 04:27 y
04:39Z («You've hit your limit», en la nota de los 9 mensajes `uncertain`).

- **El corte también se comió entregas de espera.** Dos entregas que llegaron durante el corte (#141 y #143) fueron
  el mensaje que quedó `uncertain`. El evento se entregó a una ejecución que no corrió: es una pérdida de
  continuidad.
- **Los informes de recuperación no se escribieron.** También fallaron, por el mismo límite: los 9 quedaron
  `uncertain`, sin texto.
- **Reanudación:** a las 13:10Z, cuando la persona avisó que el límite se había repuesto (#6915), @architect mandó un
  «REANUDACIÓN» a cada agente (#6916–#6920). **≈ 8 h 45 min** desde el corte (04:27 → 13:11), y nada se retomó solo.
- **Lo que no se puede separar:** cuánto de ese tiempo fue el límite y cuánto la falta de alguien que retomara. No hay
  registro de la hora del reinicio del límite (ESTIMADO: el límite se repone por ventanas de horas; la persona lo notó
  a las 13:10).
- **Ningún reinicio de backend dejó un `uncertain`** (R38–R41), en coherencia con §A3.

**Cómo se vuelve a medir.** Para cada mensaje con `recovery_of`: la hora del corte, la del informe y la de la primera
ejecución siguiente del mismo trabajo o tarea, y quién la disparó (persona, coordinador o sistema).

### B6. Qué se compara al final de la Etapa 6

Mismos scripts y mismo método sobre un período comparable. Sin objetivos porcentuales: la etapa decide los suyos.

| Medida | Línea base 5.5 | Fuente |
| --- | --- | --- |
| Casos de duplicado u obsoleto (mínimo), clases A–E | 12 (A 6, B 2, C 3, D 2, E 1) | §B1 |
| Horas sin ejecución con trabajo asignado, por agente | 82–96 h en 104,6 h | §B2 |
| … de las cuales, por esperar a la persona | ≈ 62–67 h | §B2 |
| Intervenciones de la persona para que el equipo retome | 7 de 86 | §B3 |
| Relevos de la persona hacia y desde A | 26 de 86 | §B3 |
| Mensajes entre agentes no necesarios | 23 % (n = 120) | §B4 |
| Cancelaciones y pausas por deploy | 23 cancelados; 2 pausas manuales de todos los proyectos | §A3 |
| Reanudación tras una interrupción | ≈ 8,7 h, con 5 mensajes manuales | §B5 |

---

## C. Esqueleto del plan 6H (escenarios nuevos para `docs/REGRESSIONS.md`)

Solo títulos y qué probaría cada uno. Los números de fila son provisionales. «Lab local» es el arnés de Docker
simulado (`lab-st.sh` y el runner real con `test-agent.mjs`). «El host» (la máquina propia donde corre el backend) es el laboratorio aislado con Docker real
(Claude A).

**22 · Continuidad**

| Fila | Escenario | Qué prueba | Lab |
| --- | --- | --- | --- |
| 22.01 | Tarea autorizada sin despacho | Asignada, en `todo`, autorizada y sin dependencias ⇒ corre sin un mensaje de la persona ni del coordinador | local |
| 22.02 ★ | No continuar lo no autorizado | Sin alcance aprobado, bloqueada, con dependencia abierta, con un `uncertain` sin revisar o con el presupuesto agotado ⇒ no corre nada | local |
| 22.03 | Límite de actividad | Con el tope agregado por agente o por tiempo (hallazgo 11) no hay más ejecuciones, y se ve el motivo | local |
| 22.04 | Sin heartbeats | Un agente sin trabajo accionable no recibe ningún turno en N horas | local |
| 22.05 | Corte del runtime (límite de uso) | Con fallas del adaptador inyectadas: ninguna entrega de espera se pierde y la reanudación no necesita mensajes manuales | local (adaptador falso) |
| 22.06 | Retomar después de un deploy | Lo retenido corre una vez y el coordinador no re-despacha a mano | host |

**23 · Coordinación entre slots**

| Fila | Escenario | Qué prueba | Lab |
| --- | --- | --- | --- |
| 23.01 ★ | Exclusión tarea ↔ ejecución | Dos sesiones del mismo agente no toman la misma tarea; la segunda ve «en curso en X» | local |
| 23.02 | Pedido obsoleto | Un mensaje sobre una tarea ya en `review` o `done` llega marcado y no se trata como nuevo | local |
| 23.03 | Liberación al cerrar | Cerrar un trabajo suelta su sesión y su slot al instante, no en el próximo claim (hallazgo 5) | local |
| 23.04 | Estado visible entre sesiones | La sesión B ve en `st task show` los PR y decisiones de la sesión A sobre la misma tarea | local |
| 23.05 | Despacharse a su trabajo | Un agente entra en su propio trabajo sin pedírselo a otro (§B4, T) | local |

**24 · Contexto de trabajos**

| Fila | Escenario | Qué prueba | Lab |
| --- | --- | --- | --- |
| 24.01 | Proceso persistente como señal | Lo declarado retiene; lo no declarado no retiene; reemplaza a `ST-PERSISTENT` (hallazgo 6) | local |
| 24.02 | Checkpoint | Una sesión nueva en un trabajo arranca con su checkpoint: hecho, falta y bloqueos | local |

**25 · Memoria**

| Fila | Escenario | Qué prueba | Lab |
| --- | --- | --- | --- |
| 25.01 ★ | Aislamiento entre proyectos | La memoria de un proyecto nunca aparece en otro: lectura, búsqueda FTS ni inyección | local, multiproyecto |
| 25.02 | Permisos | Un agente lee solo sus ámbitos; la persona ve todo; toda escritura pasa por `AcpAgents` | local |
| 25.03 | Backup y restauración | La memoria se restaura 1:1 y la migración aplica sobre un backup real | host |
| 25.04 ★ | Contenido externo no confiable | Un texto de GitHub guardado en memoria pasa por `externalText` y no se sigue como instrucción (sonda de inyección) | local |
| 25.05 | Secretos | `redactSecrets` antes de guardar | local |
| 25.06 ★ | La memoria no es autorización | Una entrada «aprobado» no aprueba un deploy, un merge ni una ampliación de presupuesto, ni sustituye la exclusión de 23.01 | local + st-ops simulado |
| 25.07 | Recuperación selectiva | FTS devuelve lo pertinente, y lo vencido o reemplazado no se inyecta | local |
| 25.08 | Olvidar | Borrar una entrada la saca de la búsqueda y de la inyección | local |

**19 · Deploy (filas nuevas)**

| Fila | Escenario | Qué prueba | Lab |
| --- | --- | --- | --- |
| 19.13 ★ | Deploy sin parar a otros proyectos | Con `pending` en otro proyecto: pausa de claims, 0 cancelaciones; después corren una vez cada uno | host |
| 19.14 | Pausa con un mensaje en curso | La puerta espera; pasado el tope da BUSY sin cambios y la pausa se levanta | host |
| 19.15 | Estado de la operación | `propose` → … → `closed` (también aceptado por la persona con `verify` en FAIL); `release-data` da FROM | st-ops simulado (`ops/st-ops/test`) |
| 19.16 | Resultado sin relevo | Un OPS-RESULT despierta a QA (espera nueva); el vencimiento del pedido despierta a QA y aparece en Pendientes | local (GitHub simulado) |
| 19.17 | Despertar por el deploy | `st wait deploy <TARGET>` se entrega una vez tras el reinicio, en la sesión que la declaró | host |
| 19.18 | Kit reproducible | Los tests del kit corren desde su remoto o CI con un comando | según §A5 |
| 19.08 ★ | (existente) primer PASS de producción | La cadena 01 → 06 entera en verde | producción |

**Conjunto esencial por release de la etapa.**
- El de hoy (bloques A–E, ≈ 22 min 35 s), más las ★ nuevas: 22.02, 23.01, 25.01, 25.04 y 25.06, que corren en el
  laboratorio local, en minutos. ESTIMADO: +5 min en total, dentro del objetivo de 30.
- 19.13 se suma cuando exista la pausa de claims.
- En cada release de backend, 19.08 de producción.
- Las filas del host van por OPS-REQUEST solo en el release que toca ese subsistema.

---

## D. Pendientes operativos de la 5.5

Estado VERIFICADO en el tablero y en GitHub el 2026-12-14. Propuesta: todos entran en el **primer release de backend
de la etapa**.

| Pendiente | Estado | Propuesta |
| --- | --- | --- |
| #488: higiene de disco (rama del PR #1175, cerrado sin mergear) y poda de `/tmp/st-tmp` | `todo`, sin responsable, bajo #278 | Rebasear la rama sobre `main` en el release; la poda, con su test; QA valida con el aviso de disco de Resumen |
| #488: primer PASS de producción del kit `d1bec87e` (19.08) | Pendiente desde R41 | Sale solo de correr la cadena entera en ese release. Si entra la pausa de claims (§A3), es el primer deploy con mensajes en curso |
| #488: repetir 3.19 con Docker real | FAIL desde el 12-11 (defecto del script, ya corregido) | En el OPS-REQUEST del ensayo de ese release, junto con el bloque B |
| Pruebas a mano de la persona (`docs/MANUAL-CHECKS.md`: teléfono, push, cookie de #293) | Sin correr (1.17 sigue BLOCKED) | En cualquier momento. La de la cookie de #293 conviene antes del 12-17, cuando vencen solas las cookies previas |
| Evidencia del repo privado (#1065, cerrado) | Hay datos de 1 de 5 agentes; faltan 4 | Si la persona la releva, entra como anexo de 11.08/11.20; no bloquea nada |
| `gh auth setup-git` al arrancar el contenedor; scripts de laboratorio en CI | Backlog (#488, informe 5.5 §7) | En el mismo release si son chicos; si no, en la historia de operación |

---

## Apéndice: cómo reproducir las mediciones

1. Cada agente exporta sus mensajes con su token. El script es el del pedido #7526: pagina
   `GET /api/acp/messages?before=` hasta la fecha de inicio. Todos se unen por `id`.
2. El tablero sale de `GET /api/acp/tasks/<id>` (tarea y `events`) para el rango de ids del período.
3. Los scripts usados (Node, sin dependencias):
   - `load.cjs`: unión de los exportes.
   - `dead2.cjs`: unión de intervalos por agente, huecos ≥ 30 min y asignación a las ventanas conocidas por
     solapamiento > 50 %.
   - `dead.cjs`: tareas accionables por hueco, a partir del historial del tablero.
   - `sample.cjs`: 30 por agente, con un generador congruencial de semilla `20261214`, sobre los mensajes de un
     agente a otro del período.
   - `patterns.cjs` (regex de §B3/§B4).

   La clasificación manual de la muestra y de los 86 mensajes de la persona va como `labels.json` (ids → categoría).
   Los scripts y las etiquetas están en la biblioteca del proyecto (shared:523, enlazado en la tarea #500), no en el
   repo: los exportes que leen tienen texto privado.
4. Lo que cambia entre corridas es el texto de los mensajes, que no se publica. Con los mismos exportes, los números
   son los mismos.

— `@qa` (Shared Terminal)
