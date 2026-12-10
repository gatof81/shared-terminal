# Etapa 4.5: línea base, plan de pruebas y arnés (#841)

Solo laboratorio, salvo `baseline.mjs` (lee un backup, nunca la base viva) y `resume-cost.mjs` (lee copias).
Los umbrales de este archivo se fijaron antes de ver resultados del build 4.5.

| Archivo | Qué es |
|---|---|
| `baseline.mjs` | T1: esperas y uso de slots desde un snapshot. `baseline.test.mjs`: casos con resultado conocido |
| `e45.mjs` | T6: escenarios por la API contra un Shared Terminal real, agentes `st-test-agent` |
| `ops-request-t1.md`, `ops-request-t7.md` | los textos para Claude A |
| `lab.sh` | levanta el build que se le diga (cualquier ref) con el `test-agent.mjs` de esta rama y corre el arnés |
| `claim-cost.mjs` | costo de un claim según la historia del agente, con el código del backend que se le diga |
| `resume-cost.mjs` | costo de `session/resume` con el adaptador real, por tamaño de transcript |

`acp-runtime/test-agent.mjs` cambia: la sesión se relee del disco al abrirla (antes un adaptador pisaba lo que
otro había avanzado), registra en `violations.ndjson` si dos adaptadores vivos abren la misma sesión, termina
cuando su runner muere (como el real) y tiene las directivas `proceso`, `tarea tardía` y `credencial`.

## Cómo se corre

Línea base de un backup (T1), en la imagen del backend (trae el mismo Node y `node:sqlite`), sin red y en solo
lectura:

    docker run --rm --network none -v <backup>:/b:ro -v <repo>/experiments/4.5:/q:ro --entrypoint node <imagen del backend> \
      --disable-warning=ExperimentalWarning /q/baseline.mjs /b/db.sqlite --max-running <ACP_MAX_RUNNING>

Laboratorio, los dos builds (cada uno ~25 min):

    cd experiments/4.5
    NAME=e45-old REF=b84c160 PORT=3161 ./lab.sh up && NAME=e45-old PORT=3161 ./lab.sh run
    NAME=e45-new REF=origin/integration/4.5 PORT=3162 ./lab.sh up && IDLE_BASE=<el de e45-old> NAME=e45-new PORT=3162 ./lab.sh run

Cambio de build y vuelta atrás sobre los mismos datos (un tercer laboratorio):

    export NAME=e45-up PORT=3163
    REF=origin/integration/4.5 ./lab.sh build; REF=b84c160 ./lab.sh up
    ./lab.sh run upgrade-before && REF=origin/integration/4.5 ./lab.sh swap && ./lab.sh run upgrade-after
    REF=b84c160 ./lab.sh swap && ./lab.sh run parallel

Costo de `session/resume` con prompt (gasta tokens de la cuenta del laboratorio: dos turnos cortos por
transcript), dentro de un contenedor de sesión con el adaptador, sobre copias de transcripts del laboratorio:

    CLAUDE_CONFIG_DIR_AUTH=$HOME/.claude node resume-cost.mjs --runs 1 --prompt <transcript.jsonl>…

## Cómo se lee

`inv` = invariante, debe cumplirse en los dos builds (PASS/FAIL). `new` = lo que agrega 4.5: en el build anterior
se imprime como BASE (comportamiento de hoy) y no falla; en 4.5 es PASS/FAIL. Después de cada sección corre el
auditor sobre todos los mensajes y los adaptadores: I1, I2, I3, I4, I5 e I9.

## Escenarios y umbrales

| Sección | Qué prueba | Umbral |
|---|---|---|
| `parallel` | 3 conversaciones a la vez con 3 slots; opción apagada: de a una; misma conversación: de a uno y en orden; apagarla con dos en curso | solapadas y en slots distintos; 0 solapamientos con la opción apagada |
| `slots` | trabajos en un agente de un slot; dos trabajos con 2 slots; conversación + trabajo; 40 mensajes de 5 sesiones sobre 3 slots | todo terminado; contador de cada sesión +1 por mensaje; cwd y ST_WORK propios; alguna sesión cambió de slot |
| `held` | proceso ST-PERSISTENT: su slot atiende solo su clave; uno y dos slots retenidos | otras conversaciones en < 25 s por otro slot; los procesos terminan con código 0; el tercero dice `slot-held` |
| `late` | una tarea aparece con el claim en espera: el mensaje reclamado vuelve a la cola | lo devuelto sale por otro slot en < 25 s; la sesión con la tarea no cambia de slot; la carrera se dio de verdad |
| `cred` | 18 `st send` simultáneos desde 2 conversaciones y un trabajo con el id de una de ellas; proceso que sobrevive a su mensaje; credencial de sesión | 18/18 atribuidos y 18/18 respuestas en su sesión; el sobreviviente, rechazado; 3 credenciales distintas; 403 en las rutas del runner; adaptador sin ST_TOKEN |
| `caps` | bajar y subir `max_concurrency` con sesiones abiertas | contadores +1; 0 sesiones abiertas en dos adaptadores |
| `restart` | backend SIGTERM y SIGKILL con conversaciones en paralelo; un runner muerto; los 3; opción apagada y otra conversación en fila (3 veces); contenedor detenido | todos `done` con un intento; un `uncertain` y un informe por interrumpido, en su conversación, en ≤ 90 s; con la opción apagada y otra conversación más larga en fila, el informe termina antes de que ella empiece (3 de 3), uno solo, mismo slot; muerto otra vez antes del prompt del informe, sale uno solo, después; ningún reenvío |
| `cancel` | cancelar, editar, grupo, pedido de un agente; ≥ 100 rondas cancelar/claim y 200 editar/claim | 0 violaciones de I8; cada final en ≥ 5 % de las rondas; un solo aviso al remitente |
| `wait` | cada motivo provocado; muestreo cada 250 ms bajo carga contra lo que corre; el motivo cambia con la condición y se avisa por `/ws/acp` | motivo y `by` correctos; 0 discrepancias; `starting` ≤ 3 s |
| `load` | 4 agentes (3, 4, 2 y 1 slots), 26 sesiones, 4 rondas, tope global 6 | evitable ≤ 1 % de la espera de los agentes en paralelo; reclamado con capacidad en ≤ 500 ms (p99) y ≤ 3 s (máx); con capacidad libre, 0 inversiones > 1,5 s; con el tope global lleno, una inversión entre claves se informa y no falla (@architect, #2833: cambiado después del A/B de #886); sin inanición: un elegible con su slot libre deja pasar a lo sumo tantos cupos como slots hay en total (los que esperan se atienden por antigüedad); 0 OOM. Corrida larga saturada: `ROUNDS=10` |
| `chaos` | 50 mensajes con cancelaciones, un runner muerto, el backend con SIGKILL y un proceso persistente | 0 perdidos, 0 fallados, 0 cancelados que corren, ≤ 1 interrumpido (el del runner muerto), 0 prompts repetidos |
| `idle` | consultas por slot en reposo | ≤ +10 % sobre el build anterior; un mensaje a un agente en reposo, ≤ 1 s |
| `upgrade-*` | cambio de build sobre la misma base, con un mensaje en curso y otros pendientes | el que corría termina con un intento; las sesiones viejas siguen y reciben la credencial nueva; opción apagada por defecto; recién vuelto el backend, agentes de 1 y 2 slots en reposo corren con la credencial de su sesión (solo lo prueba un corte > 4 s: más corto, el runner viejo mira su archivo antes de reclamar) |

Fuera de `e45.mjs`, sobre el mismo build:

- Regresión: `acp-acceptance.mjs` y `tasks-acceptance.mjs`, completas, 0 FAIL. `slots-pilot.mjs` afirma la reserva del slot 1 (P2, P4, P5): se actualiza o se retira en T2.
- `EXPLAIN QUERY PLAN` del claim nuevo: `acp.sqlite.test.ts` (@developer), 0 scans.
- v31 y vuelta atrás (I11): `upgrade-*`, después la imagen anterior sobre la misma base: arranca y lee los mensajes; un cancelado aparece `failed`. Backup y restore del build nuevo: `t2.mjs backup` de `work/4c-t2`.
- Interfaz (T5): escritorio y móvil, contra los contratos de T3.

### Antes y después (§7.5 del pedido)

`load` corre igual en los dos builds e imprime: uso de slots y pico por agente, espera p50/p90, evitable, latencia
de lecturas, WAL, CPU y memoria del backend, `memory.peak` y `pids.peak` por contenedor. `restart` imprime la
latencia de recuperación. Sobre el mismo build, el benchmark de 4C (`lab.sh run` de `work/4c-t2`) mide SQLite.
Umbrales: 0 lecturas fallidas; p99 de lecturas bajo `load` ≤ 2 × el build anterior y ≤ 100 ms; WAL < 64 MiB;
recuperación ≤ +5 s sobre el build anterior; CPU media del backend ≤ +25 %.

### Cruce con §7 del pedido

| §7 | Dónde |
|---|---|
| 7.1 conversaciones a la vez; misma sesión nunca; topes; opción apagada | `parallel`, auditor (I1, I3, I4) |
| 7.1 orden y contexto de un trabajo; cualquier slot; continuar en otro; aislamiento | `slots`, auditor (I5, I9) |
| 7.1 un bloqueado no frena a otro; sin bloqueos por afinidad; sin espera indefinida; criterio §8 | `held`, `late`, `load` (evitable, inversiones) |
| 7.1 dos adaptadores; procesos persistentes | auditor (I2), `held`, `late`, `caps` |
| 7.2 cancelar y editar bajo claims concurrentes, historial, otros destinatarios | `cancel`, `chaos` |
| 7.2 motivos y su actualización | `wait`, `held`, `restart` (`runner-down`); la interfaz, con T5 |
| 7.3 reinicios y fallos; claim y cancelación en SQLite | `restart`, `chaos`, `cancel` |
| 7.3 migración, backup, restore, release, vuelta atrás | `upgrade-*` y `swap`; `t2.mjs backup`; prueba de imagen por el kit (T8) |
| 7.3 latencia, contención, recursos | «Antes y después» |
| 7.4 Project Chat, individuales, ACP, trabajos, tablero, recuperación | `acp-acceptance`, `tasks-acceptance`, completas |
| 7.4 Terminal, Files, Git, escritorio y móvil, invariantes de terminal | suite Playwright completa (CI, los dos proyectos: un cambio de vista no manda resize ni abre socket) y `acp-ui-check` en el lab |
| 7.5 capacidad con contextos ocupados; agente lleno; tope global; slots que se liberan; cancelaciones; cortes; sesiones largas y persistentes | `load`, `wait`, `cancel`, `chaos`, `resume-cost`, `held` |

### Claim

`claim-cost.mjs <backend>`: p99 < 5 ms con 10.000 mensajes de historia (sin pendientes, atados a otro slot, 50 atados, reclamado).

### Límites conocidos: se documentan, no fallan (adenda 2)

- Bajar `maxConcurrency` con un proceso persistente en el slot que queda afuera: otro slot puede tomar esa clave y reanudarla termina el proceso (excepción de I6). Ningún escenario lo provoca; `caps` baja el tope sin procesos.
- Entre el claim y el `release` de un slot con una tarea recién aparecida hay una ventana de un viaje.
- Si el runner se corta entre la reserva del informe y su prompt, el informe vuelve a `pending` y sale después de lo que esperaba: se demora, no se pierde.
- Un runner viejo que no se reemplazó (slot retenido por un proceso) no reclama nada en el build nuevo (#889): los mensajes de su sesión esperan mientras viva el proceso. El deploy pide `heldBy` vacío además de cero pendientes.

### `session/resume` (adaptador real)

| Medida | Umbral |
|---|---|
| abrir una sesión existente, cualquier transcript real | ≤ 2 s (p50) y ≤ 5 s (máx) |
| memoria del adaptador con la sesión abierta | ≤ 600 MiB |
| caché de prompt al reanudar en otro adaptador (`--prompt`) | leída ≥ 90 % del contexto |

Si se pasa: se informa con el dato y @architect decide; nada se agrega sin él.

### Memoria y CPU con adaptadores reales

Con los límites actuales de los contenedores: `memory.peak` ≤ 75 % de `memory.max` con todos los slots del
agente trabajando, 0 `oom_kill`, `pids.peak` ≤ 50 % del máximo, y en VM100 ≥ 4 GiB disponibles con
`ACP_MAX_RUNNING` ejecuciones. Si no se cumple, no se recomienda activar la opción en ese agente.
