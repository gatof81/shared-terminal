# Línea 3 · Qué estado guarda cada lado y qué pasa hoy cuando el Core se reinicia

Evidencia para la tarea #1840 (historia #1833). Solo lectura de `origin/main` en `475e94d`
(2027-01-02): código, documentación y tests existentes. No se corrió nada en vivo ni se propone
solución. El mapa de componentes y dependencias es de la línea 2 (#1838): acá no se repite, solo se
cita lo que hace falta para el estado y el reinicio.

Marcas: **[C]** comprobado en código (`archivo:línea`), **[T]** lo prueba un test existente,
**[I]** inferido del código (ningún test lo recorre entero), **[SV]** sin verificar. Rutas relativas
a `backend/src/` salvo `acp-runtime/`, `docs/` y `docker-compose.yml`. «Core» = el proceso del
backend; «runner» = `acp-runtime/runner.mjs`, dentro del contenedor de sesión.

## 1. Estado por lado

**Solo en la base (SQLite)** — sobrevive a cualquier reinicio del Core [C]:

- Mensajes y su estado (`pending`/`running`/…), `attempts`, `slot`, `client_id`, resultado
  (`acp/agents.ts:2985-3013`, `acp/agents.ts:3132-3156`).
- Preguntas (`agent_questions`, `acp/agents.ts:3565-3595`), esperas externas, recordatorios,
  resúmenes y esperas conjuntas (`acp/externalWaits.ts:12-16`: «All state is in SQLite»).
- Agentes, trabajos (id, rama, `port_base`: `acp/works.ts:6`, `acp/works.ts:64`), tareas,
  conversaciones, sesiones y su `status` (`docs/ARCHITECTURE.md:44`).

**Solo en la memoria del Core** — se pierde al reiniciar [C]:

| Qué | Ancla | Cómo vuelve |
| --- | --- | --- |
| Actividad en vivo y «necesita login» | `acp/agents.ts:892`, `acp/agents.ts:3974-4012` | no vuelve la pasada; login: el runner lo reporta de nuevo en ≈1 min (`docs/ACP_AGENTS.md:2710-2711`) |
| Último «visto» del runner | `acp/agents.ts:3976-3980`, `acp/agents.ts:1300-1301` | el próximo pedido del runner; 90 s de gracia tras el arranque (`acp/agents.ts:474`) |
| Slot retenido por un proceso (`held`) | `acp/agents.ts:1299` | el próximo claim lo repite (`routes/acp.ts:3237`) |
| Modelo, esfuerzo y skills aplicados; estado del checkout | `acp/agents.ts:1276`, `:1335`, `:1362`, `:1397` | cuando el runner los vuelve a reportar (checkout: al arrancar el runner o en la próxima comprobación, `acp-runtime/runner.mjs:1656-1657`, `:270`) |
| Métodos de login («Conectar cuenta») | `acp/agents.ts:3728` | solo en `initialize` del runner (`acp-runtime/runner.mjs:779`): hasta que el runner reinicie, faltan [I] |
| Claims en espera, turnos, despertares, `runningIds` | `acp/agents.ts:3781-3800` | `runningIds` se recarga al arrancar (`acp/agents.ts:4215-4219`); los claims vuelven solos |
| Registro del exec API | `docs/EXEC_API.md:95-102` | no vuelve: el estado de un exec pasa a `unknown` |
| Caché ETag de GitHub, bumps del idle sweeper | `acp/externalWaits.ts:16`, `index.ts:566-578` | la próxima ronda; el sweeper se siembra al arrancar |

**En el contenedor de sesión** [C]:

- El runner y su adaptador, como procesos lanzados por `docker exec` desacoplado bajo `flock -n`
  y un bucle de reinicio (`acp/agents.ts:4046-4075`, `dockerManager.ts:528-544`); lock y log en el
  `/tmp` del contenedor (`acp/agents.ts:122-123`).
- Las tareas abiertas de la sesión ACP (procesos en segundo plano): solo en la memoria del runner
  (`acp-runtime/runner.mjs:513-514`) y, las declaradas con `st keep`, en un archivo del workspace
  (`acp-runtime/runner.mjs:75-77`).
- tmux y sus pestañas (`docs/ARCHITECTURE.md:28`).

**En el workspace del host, montado en el contenedor** — sobrevive a Core, runner y contenedor [C]:

- Estado del runner: id de sesión ACP por clave, un log de eventos por mensaje
  (`acp-runtime/runner.mjs:14-17`, `:64-71`; `docs/ACP_AGENTS.md:2667-2677`).
- La transcripción del modelo y la memoria de Claude Code, en el `~/.claude` de la sesión [I].
- Los worktrees de los trabajos (`.st/ctx/<id>`, `acp/works.ts:130`).

**En ambos (base y contenedor), reconciliados** [C]: el mensaje `running` (fila) y su log en el
workspace; el runner decide con el log cómo se cierra (`acp-runtime/runner.mjs:1544-1582`).

## 2. Reinicio del Core hoy, caso por caso

Qué hace el apagado: cierra los WebSocket con 1001, contesta todos los claims en espera y desde ahí
ningún claim toma nada, y no toca contenedores (`index.ts:619-710`, `acp/agents.ts:3961-3964`,
`acp/agents.ts:2992`) [C]. Qué hace el arranque: borra la pausa de claims, reconcilia contenedores,
reinstala los archivos del runner, sondea cada runner y relanza solo el que está probadamente muerto,
arranca las esperas y escribe continuaciones E4 (`index.ts:528-555`, `acp/agents.ts:4210-4224`) [C].

| Caso | Qué pasa | Pierde / reintenta / duplica | Test |
| --- | --- | --- | --- |
| Turno en curso | El runner, el adaptador y el modelo siguen; la fila queda `running`. Al volver el Core, el runner postea el resultado con su `attempt` | Pierde la actividad en vivo del hueco. Reintenta el resultado cada 2 s sin límite. Los `st` del agente durante el hueco fallan. No duplica | [T] la mitad del apagado: `acp/runner.conversations.test.ts:1934-1946` (sigue `running`). El resultado contra un Core nuevo: sin test [I] |
| Mensaje reclamado sin empezar | Si el claim se grabó y la respuesta se perdió: el runner reintenta, recibe 409, lee su `running` y, sin `prompt` en el log, lo devuelve a `pending` | No pierde ni duplica | [T] `acp/acp.sqlite.test.ts:7368`; claims en espera contestados al apagar: `acp/acp.sqlite.test.ts:7712` |
| Espera declarada | Todo en la base; al arrancar hay una ronda enseguida y se entrega lo que se cumplió mientras el Core no estaba | La entrega usa `clientId`: un reintento devuelve el mismo mensaje | [T] `acp/externalWaits.sqlite.test.ts:1872`; recordatorios: `acp/reminders.sqlite.test.ts:592` |
| Pregunta abierta | La fila sigue `open`. El runner sigue esperando el pedido ACP y sondea cada 1,5 s; con el Core caído, reintenta. La respuesta posterior se entrega una vez | Solo un reinicio del **runner** la deja huérfana (`acp-runtime/runner.mjs:1650`) | [T] reinicio del runner: `acp/acp.sqlite.test.ts:656`. Reinicio del Core con pregunta abierta: sin test [I] |
| Proceso en segundo plano | Vive bajo el adaptador en el contenedor; el Core no lo toca. El mensaje sigue `running` hasta que termina o se declara con `st keep` | El Core pierde `held` hasta el próximo claim. Un exec del exec API queda `unknown` | [I]; `docs/EXEC_API.md:95` |
| Terminal abierta | El WebSocket se cierra (1001). La sesión de tmux sigue en el contenedor; al reconectar hay `attach -A` y un `capture-pane` como replay | Se pierde lo que no entra en el pane. No duplica | [I] `docs/ARCHITECTURE.md:26-32`, `index.ts:647-660`; sin verificar en vivo [SV] |

Lo que **sí** aparece en cada arranque: una continuación E4 por agente con algo accionable y nada en
cola, una por arranque (`index.ts:551-555`, `acp/continuationEngine.ts:291-309`) [T]
`acp/continuationEngine.sqlite.test.ts:544`. Dos arranques seguidos son dos claves distintas [I].

Un reinicio del **host** es otro caso: `reconcile()` pasa a `stopped` las sesiones sin contenedor vivo
(`docs/ARCHITECTURE.md:45`) y el runner, al volver, marca `uncertain` lo interrumpido con su informe
(`docs/ACP_AGENTS.md:2667-2677`) [T] `acp/runner.conversations.test.ts:367`, `:840`.

## 3. Cómo habla el runner con el Core

- **Quién inicia:** siempre el runner, por HTTP a `ST_URL/api/acp` (`acp-runtime/runner.mjs:58`,
  `:452-483`). El Core no le habla al runner: solo lo lanza y sondea por `docker exec`
  (`acp/agents.ts:4046-4075`, `:4147-4201`) [C].
- **Forma:** sondeo largo. El claim en reposo espera hasta 20 s (`routes/acp.ts:125`,
  `routes/acp.ts:3274-3297`); sin `X-ST-Waited` vuelve a pedir a los 2 s (`acp-runtime/runner.mjs:1769`);
  preguntas cada 1,5 s (`acp-runtime/runner.mjs:670`); actividad cada 1 s, un intento, lo que no entra
  se descarta (`acp-runtime/runner.mjs:491-506`) [C].
- **Dirección:** `http://st-backend:<puerto>` (`acp/agents.ts:109`), un alias en la red Docker de
  sesiones (`docker-compose.yml:150-160`) [C].
- **Credencial:** `ST_TOKEN` en el entorno del exec (`acp/agents.ts:4071-4072`): un HMAC del id del
  agente con una subclave derivada de `SECRETS_ENCRYPTION_KEY` (`acp/agents.ts:1608-1611`,
  `secrets.ts:103-105`). No se guarda: vale tras un reinicio mientras la clave no cambie [C]. Las rutas
  `/runner/*` aceptan solo el token del runner, no el de sesión (`routes/acp.ts:278-282`) [C].
- **Compatibilidad:** el claim nombra su `contract`; otro distinto recibe 204 y el runner se
  reinicia con el archivo nuevo al estar en reposo (`routes/acp.ts:3247-3250`,
  `acp-runtime/runner.mjs:1676-1679`) [T] `acp/manager8b.sqlite.test.ts:3041`.
- **Reintentos:** `api()` reintenta sin límite, 2 s entre intentos, 30 s de timeout por pedido
  (`acp-runtime/runner.mjs:90`, `:452-483`) [C]. El CLI `st` no reintenta ni tiene timeout
  (`acp-runtime/bin/st:196-200`) [C].

**¿Cuánto aguanta un runner sin Core?** No hay tope en el código: ningún camino del runner falla un
turno por falta de Core. El turno con el modelo sigue; el resultado, las preguntas y el claim esperan
reintentando [C]. Lo que sí falla enseguida es cada `st` que el agente corre en el hueco (enviar,
tareas, esperas), y el modelo decide qué hacer con ese error [I]. No se midió en vivo [SV].

## 4. Identidad y propiedad

| Qué | Lo identifica | Ancla |
| --- | --- | --- |
| Sesión | `session_id`; contenedor `st-<sid[:12]>`; workspace `<WORKSPACE_ROOT>/<sessionId>` | `acp/agents.ts:4175-4177`, `dockerManager.ts:79-99`, `:607` [C] |
| Agente | `agent_id` (sujeto del token) y `@nombre` por dueño | `acp/agents.ts:1608-1625` [C] |
| Slot | entero 1..`MAX_SLOTS`; el proceso es el bucle bajo el lock del slot en el contenedor; la fila guarda `slot` y `attempts` | `acp/agents.ts:122`, `:3003` [C] |
| Sesión ACP | clave `w:<trabajo>` o `c:<conversación>`, un archivo por clave en el workspace | `acp-runtime/runner.mjs:64-68` [C] |
| Trabajo | id, rama `work/<id>`, worktree `.st/ctx/<id>`, `port_base` | `acp/works.ts:6`, `:64`, `:130` [C] |
| Proceso | sin identidad en el Core: solo el id de tarea ACP en la memoria del runner | `acp-runtime/runner.mjs:513-514` [C] |

Lo que supone hoy que todo corre en el mismo host que el Core [C]:

- El socket de Docker montado en el Core (`docker-compose.yml:19`): lanzar, sondear y parar runners,
  el terminal (`docker exec tmux`), git y las escrituras de Files (`execCapture`), crear worktrees
  (`acp/works.ts:130`, `:277`).
- El workspace leído directo del disco del host: Files (`workspaceFiles.ts:3`, `:29`), archivos
  compartidos (`acp/shared.ts:7`), la identidad del contenedor por su bind (`dockerManager.ts:79-99`).
- El runtime del runner en un directorio del host, montado de solo lectura, que el Core reescribe al
  arrancar (`acp/agents.ts:4026-4029`, `index.ts:546`; `docs/ACP_AGENTS.md:32-45`).
- Una sola red Docker: el Core alcanza los puertos expuestos por nombre de contenedor y el runner al
  Core por `st-backend` (`docs/ARCHITECTURE.md:82`, `docker-compose.yml:150-160`;
  `docs/ACP_AGENTS.md:2713`).
- La pausa de claims es un archivo en el `/tmp` del contenedor del Core (`acp/claimPause.ts:10-16`,
  `:39`).

## 5. Entregas: dónde hay idempotencia y dónde no

Idempotente hoy:

- **Envío de mensajes:** `clientId` por destinatario; un reintento devuelve la misma fila, otro
  contenido con el mismo id es 409 (`docs/ACP_AGENTS.md:185-194`, `acp/agents.ts:1697`, `:1744`)
  [T] `acp/stCli.test.ts:341`.
- **Claim:** un `UPDATE` con guarda de slot (`acp/agents.ts:666`, `:3003-3013`); respuesta perdida →
  409 → liberación (`acp-runtime/runner.mjs:1764-1768`) [T] `acp/acp.sqlite.test.ts:7368`.
- **Resultado y liberación:** condicionados a `state = 'running'` y al `attempt` del claim
  (`acp/agents.ts:3153-3156`, `:3473`) [T] `acp/acp.sqlite.test.ts:7318`, `:7340`.
- **Informe de interrupción:** uno solo, nunca un informe del informe
  (`acp-runtime/runner.mjs:1586-1594`) [T] `acp/runner.conversations.test.ts:600`.
- **Respuesta de una pregunta:** marcada entregada antes de escribirla al adaptador, a lo sumo una vez
  (`acp-runtime/runner.mjs:676-684`) [T] `acp/acp.sqlite.test.ts:656`.
- **Esperas, recordatorios, esperas conjuntas, E4:** ver la tabla del punto 2; conjuntas
  [T] `acp/manager8c.sqlite.test.ts:1878`.

No hay **lease**: un `running` no vence; solo lo cierra el runner de su slot (o un borrado)
(`docs/ACP_AGENTS.md:2630-2648`; ningún temporizador en `acp/agents.ts`) [I].

Donde un reintento o una reconexión podría duplicar:

- **Alta de una pregunta:** `POST /runner/questions` inserta sin clave de idempotencia
  (`acp/agents.ts:3575-3595`, `routes/acp.ts:3497-3510`) y el runner reintenta si pierde la respuesta
  (`acp-runtime/runner.mjs:659`, `:452-483`). Un corte entre el commit y la respuesta dejaría dos
  preguntas abiertas, una sin nadie esperándola [I]. Contradice el comentario de
  `acp-runtime/runner.mjs:456-457` («every runner route is idempotent or conditional»). Sin test.
- **Continuaciones E4:** una por arranque; varios arranques seguidos pueden despertar de nuevo al
  mismo agente si sigue en reposo con algo accionable [I].
- **Comandos `st` que no son `send`:** no llevan `clientId`; si son idempotentes depende de cada
  ruta [SV].
- **Actividad:** se pierde, no se duplica [C].

## 6. Qué impediría hoy que el ejecutor esté en otra máquina

1. El Core maneja el contenedor por el socket de Docker local: lanza y sondea el runner, abre el
   terminal, corre git, escribe archivos y crea worktrees (punto 4).
2. El Core lee el workspace y los compartidos del disco local, y verifica la identidad del
   contenedor por la ruta de su bind.
3. El runtime del runner es un directorio del host del Core, montado de solo lectura.
4. Runner → Core y Core → puertos expuestos van por una red Docker compartida y un alias fijo.
5. Las tareas abiertas (procesos) solo existen en la memoria del runner; el Core las conoce por lo
   que dice cada claim.
6. La credencial del runner es un HMAC con la clave de cifrado del Core: la emite solo el Core y
   viaja en el entorno del `docker exec`.
7. La exclusión de «dos runners por slot» es un `flock` dentro del contenedor, no algo que el Core
   pueda comprobar sin `docker exec`.
