# Línea 1 — qué usa hoy el Manager del Core (evidencia para el contrato)

> **Tarea:** #1835 (historia #1831, épica #1830). Solo lectura: no cambia código ni producción. No propone diseño.
> **Base:** `origin/main` en `475e94d5`. Rutas relativas a `backend/src/`, salvo `acp-runtime/` y `frontend/`.
> **Marcas:** **[C]** comprobado en el código, con ancla · **[I]** inferido, no verificado ·
> **[cit]** sale de otro documento, no lo volví a medir.
> **Parte de** `docs/design/etapa-8/revision/inv-runtime-actual.md` (PR #1589, abierto; en adelante *INV*),
> que no se repite: su §1 dice qué pieza de la sesión usa el Manager y su §2.1 la tabla
> subcomando → ruta → barrera. Las anclas de INV son de `cc3bc6f1`; las de acá, de `475e94d5`.

## 0. En pocas líneas

- **Todo lo que hace el modelo pasa por rutas.** Ni el Manager ni su runner escriben la base. Lo que
  no es ruta es el **disco**: transcripciones, memoria, CLAUDE.md, el mapa de sesiones y la
  credencial del modelo viven en el workspace de su sesión. El backend los toca por `docker exec` o
  leyendo el bind mount (§1.3, §3).
- **El Core le llega al runner por un solo canal:** un long-poll `POST /runner/claim`, más los
  encabezados `X-ST-*`. No hay WebSocket ni push hacia el agente (§2).
- **Lo que supone el contenedor:** el lanzamiento (`docker exec` con `ST_TOKEN` en el entorno), la
  supervisión (`flock`, `pgrep`) y «runner caído», que se deriva del estado de la sesión (§2.2).
- **La credencial es un HMAC recomputable**, derivado de `SECRETS_ENCRYPTION_KEY`. No se guarda, no
  vence y no se revoca por agente (§4).
- **El versionado es un solo entero, `contract: 4`.** El runner se instala con el backend, así que
  hoy nunca quedan desfasados. Si uno queda atrás, el runner no toma nada y no falla (§6).

## 1. Superficie que consume

### 1.1 Rutas del modelo (credencial de sesión)

Son las de INV §2.1. Desde `cc3bc6f1` no cambió la lista del hook [C]
(`acp-runtime/manager-hook.mjs:37`). Lo que vale para todas:

| Regla | Ancla | |
| --- | --- | --- |
| Identidad = agente + clave de sesión, sacados del token | `routes/acp.ts:265-290` | [C] |
| Un token de sesión en `/runner/*` da 403 `runner-only`, y el del runner fuera de esa ruta `session-credential-required` | `routes/acp.ts:278-282` | [C] |
| Toda escritura exige un turno `running` de esa clave (409 `execution-ended`) | `routes/acp.ts:430-458` | [C] |
| Las rutas del Manager chequean el perfil en cada llamada (`acp.current(...).profile`): `/changes`, `/manager/reminders`, `/manager/encargos` | `routes/acp.ts:612, 1577, 1683, 1722` | [C] |
| Secretos: 404 por perfil antes que nada | `routes/acp.ts:2311-2316` | [C] |
| Nadie más le escribe al Manager (403 `manager-owner-only`) | `routes/acp.ts:791-795` | [C] |
| Adjuntos de la persona: `GET /shared/:id` con el token de sesión | `acp-runtime/runner.mjs:435-437` | [C] |

### 1.2 Rutas del runner (credencial del runner)

`/runner/claim`, `/running`, `/messages/:id/{result,release,interrupted,context}`, `/activity`,
`/questions*`, `/model`, `/effort`, `/skills`, `/checkout` y `/auth-methods` [C]
(`routes/acp.ts:3190-3571`; llamadas en `acp-runtime/runner.mjs:260-1767`).

### 1.3 Rutas de la persona sobre el Manager (cookie) que tocan el contenedor o el workspace

| Ruta | Qué toca | Cómo | |
| --- | --- | --- | --- |
| `GET /agents/:name/memory` | `~/.claude/projects/*/memory/*.md` | lee el bind mount en el host, sin exec | [C] `routes/acp.ts:2109-2121`; `acp/agentMemory.ts:1-15` |
| `DELETE /manager/memory/:file` | un archivo de memoria y su línea del índice | `docker exec`; con la sesión parada la rechaza | [C] `routes/acp.ts:1659-1675`; `acp/managerMemory.ts:9-15` |
| `POST /manager/reset` (`memory`) | memoria, transcripciones y logs del runner | lista por bind mount, borra por exec | [C] `acp/managerReset.ts:10-13`; `acp/managerPurge.ts:7-11` |
| `GET/PUT /agents/:name/instructions` | `~/.claude/CLAUDE.md` (4 KiB el del Manager) | `docker exec` | [C] `routes/acp.ts:2081-2106`; `acp/agentDisk.ts:5-13` |
| `POST /agents/:name/login` | abre una pestaña tmux con el login del CLI | sesión en marcha, si no 409 | [C] `routes/acp.ts:2838-2857` |

### 1.4 ¿Algo sin ruta?

- **Base:** nada. El runner y `st` solo hablan HTTP [C] (`acp-runtime/runner.mjs:58`, `API`).
  Lo que escribe la base por el Manager lo escribe el backend: el trigger de respuesta, los avisos y
  las esperas [C] (`migrations.ts:1500-1516`; `acp/agents.ts:1781-1790`).
- **Variables:** el runner recibe `ST_URL`, `ST_TOKEN`, `ST_AGENT`, `ANTHROPIC_MODEL` y rutas
  [C] (`acp/agents.ts:4069-4078`). La sesión del modelo recibe su token de sesión, `ST_PROFILE` y
  `ST_TZ` [C] (`acp-runtime/manager.mjs:37`; INV §2.1.1).
- **Disco del workspace** (escribe el runner o Claude Code, no el backend) [C]:
  - `.st/acp/conv/<id>.json`, el mapa conversación → sesión ACP (`acp-runtime/runner.mjs:65-66`);
  - `.st/acp/log/m-<id>.ndjson` y `.st/acp/keep/` (`runner.mjs:72-78`);
  - `~/.claude`, con transcripciones y memoria (§3).
- **Volúmenes:** el runtime se monta de solo lectura en `/opt/st-acp` (`acp/agents.ts:4028-4030, 116`) [C].

## 2. Qué le entrega el Core al Manager

### 2.1 Canal y contenido

| Pieza | Canal | Ancla | |
| --- | --- | --- | --- |
| Despacho de un turno | respuesta JSON del long-poll `POST /runner/claim` (`wait: true`, hasta 20 s) | `routes/acp.ts:125, 3202-3322` | [C] |
| Despertar | en proceso: `waitForWork` termina el long-poll. El runner no tiene WebSocket; `/ws/acp` es el de la interfaz | `routes/acp.ts:3274-3285`; `wsHandler.ts:160` | [C] |
| Encabezados de control | `X-ST-Model`, `-Effort`, `-Profile`, `-Connectors` (siempre `0` para el Manager), `-Release`, `-Waited` | `routes/acp.ts:3304-3316, 144-145` | [C] |
| Contexto del mensaje | conversación, proyecto, tarea, `encargo`, `sessionToken`, adjuntos y `alsoRunning` | `routes/acp.ts:321-366` | [C] |
| Solo Manager (contrato 4) | `contextEpoch`, `managerProfile`, `managerReminders`, `managerEncargos` | `routes/acp.ts:370-398` | [C] |
| Encabezado `[st-msg]`, protocolo y Perfil como texto | los arma **el runner** con el JSON del claim | `acp-runtime/header.mjs`; `acp-runtime/manager.mjs` | [C] |
| Reactivaciones | filas `pending` que el backend escribe: respuesta de un proyecto (trigger), despertar de la espera conjunta y resumen diario. Los recordatorios nacen `done`, sin turno | `migrations.ts:1500-1516`; `acp/encargoWaits.ts:1-25`; `acp/digest.ts:13-18`; `acp/agents.ts:1781-1790` | [C] |

### 2.2 Lo que supone un contenedor de sesión lanzado por el backend

| Supuesto | Ancla | |
| --- | --- | --- |
| El agente es una sesión: `acp_agents.session_id NOT NULL UNIQUE`, y se borra en cascada con ella | `migrations.ts:3257` | [C] |
| Se lanza al arrancar el contenedor (`onStarted` → `ensureRunner`) con `docker exec` y un bucle `sh` bajo `flock` | `acp/agents.ts:4034-4085` | [C] |
| La credencial del runner llega por el entorno del exec | `acp/agents.ts:4072` | [C] |
| Supervisión: el watchdog mira el contenedor (inspect) y el proceso (`pgrep`), y relanza | `acp/agents.ts:142-143, 4117-4190` | [C] |
| «Runner caído» = sesión no `running`, o 90 s sin señales y sin turno en curso | `acp/agents.ts:474, 1500-1501` | [C] |
| El sweeper de inactividad nunca para la sesión de un agente | `idleSweeper.ts:166-170` | [C] |
| El claim, el contexto, las reactivaciones y las barreras no miran el contenedor: dependen del token y la base | §1.1 | [I] |

## 3. Dónde vive cada cosa y quién es su dueño

| Dato | Dónde | Dueño | |
| --- | --- | --- | --- |
| Conversaciones, mensajes, encargos, esperas, recordatorios, tareas | SQLite (`agent_messages`, `conversations`, `external_waits`…) | Core | [C] |
| Configuración del agente: modelo, esfuerzo, slots, perfil, época | `acp_agents` | Core | [C] `migrations.ts:3256-3262` |
| Perfil de la persona, lista de proyectos y modo | `manager_profile` (por persona, sobrevive al Manager) y `manager_projects` | Core | [C] `migrations.ts:1519-1530, 1683-1693` |
| Instrucciones del Manager (CLAUDE.md) | `<workspace>/.st/claude-state/CLAUDE.md` | contenedor/workspace; el Core lo edita por exec | [C] `acp/agentDisk.ts:11-13` |
| Memoria nativa | `~/.claude/projects/<cwd>/memory/` (= workspace) | la escribe Claude Code; el Core la lee y la borra | [C] `acp-runtime/manager.mjs:25, 41`; `acp/agentMemory.ts:6-8` |
| Conocimiento (`know add -t`) | SQLite, espacio personal | Core | [C] INV §1 |
| Transcripciones por conversación | `~/.claude/projects/*/<uuid>.jsonl` | Claude Code; el Core solo las purga | [C] `acp/managerPurge.ts:19-22` |
| Conversación → sesión ACP, logs del turno | `.st/acp/conv/`, `.st/acp/log/` | runner | [C] `acp-runtime/runner.mjs:65-72` |
| Credencial del modelo | `~/.claude/.credentials.json` | contenedor (login del CLI) | [C] `acp-runtime/runner.mjs:93` |

## 4. Credencial

**Lo que existe [C]** (`acp/agents.ts:1589-1633`, `890`):

- **Dos formas**, `acp1.<agente>.<hmac>` (runner) y `acp1.<agente>.{w|c}.<clave>.<hmac>` (sesión). El
  HMAC-SHA256 usa una subclave HKDF de `SECRETS_ENCRYPTION_KEY` (`secrets.ts:51, 60-68, 103-105`).
- **Emisión:** el token del runner va en el entorno del `docker exec`. El de sesión va en cada claim,
  recomputado (`sessionToken`). El runner no puede acuñar uno.
- **Alcance:** el del runner solo entra en `/runner/*`, el de sesión en todo lo demás. Lo que puede
  hacer cada uno lo decide el perfil de la fila, releído en cada llamada (§1.1).
- **Revocación:** no hay. El token vale mientras exista la fila del agente (`verifyToken` la busca).
  Se invalida al borrar el agente, y su sesión en cascada, o al rotar `SECRETS_ENCRYPTION_KEY`, que
  invalida **todos** los tokens y los secretos cifrados.
- **Vencimiento:** no hay. Tampoco registro de emisión ni de uso por token [I]. No encontré otra
  credencial de máquina: el Exec API usa la cookie JWT (`docs/EXEC_API.md`, «Trust model»). Lo busqué
  con grep de `api_tokens|apiToken`, sin resultados.

### 4.1 La cuenta de Claude del contenedor

Esta credencial es otra: es la del modelo, no la del Core.

- **Cómo se obtiene:** con el login oficial del CLI. La persona lo corre desde «Conectar cuenta», que
  abre una pestaña de terminal en la sesión con el comando que anuncia el adaptador
  (`terminal-auth`), o con `claude` y `/login` en la terminal. Shared Terminal no tiene un OAuth
  propio [C] (`acp-runtime/runner.mjs:765-779`; `acp/agents.ts:3765-3770`).
- **Dónde queda:** en `~/.claude/.credentials.json` de la sesión, que es
  `<workspace>/.st/claude-state/`, en claro con `chmod 600` [C] (`session-image/entrypoint.sh:277`;
  `docs/SECURITY.md:170-171`).
- **Alternativa:** una variable secreta `CLAUDE_CODE_OAUTH_TOKEN` en la sesión
  [cit] (`docs/ACP_AGENTS.md` §7). Sin verificar que llegue al proceso del runner: se lanza por
  `docker exec` con un entorno propio (`acp/agents.ts:4069-4078`).
- **Cómo lo sabe el Core:**
  - el adaptador contesta `authRequired` y el runner devuelve el mensaje, que queda `pending`
    («esperando login»);
  - el backend lo deduce de los eventos de actividad (`authRequired`);
  - el runner vigila el archivo cada segundo y reinicia el adaptador cuando cambia.

  [C] `acp-runtime/runner.mjs:1459, 1662-1669`; `acp-runtime/authWait.mjs:1-15`;
  `acp/agents.ts:4008-4015`.
- **Sin verificar:** qué tipo de cuenta es, cuándo vence y cómo se renueva. Lo decide el CLI y no
  está en este repo. No abrí ninguna credencial.

**Lo que no existe para una credencial de servicio:** un emisor que no sea el lanzamiento por exec,
un alcance que no derive de un agente atado a una sesión, la revocación y la rotación por agente,
el vencimiento y un registro de uso [C/I].

## 5. Qué hace el Core cuando el Manager no está

| Caso | Qué pasa | |
| --- | --- | --- |
| Mensaje nuevo de la persona o respuesta de un proyecto | queda `pending`. Su motivo de espera es `runner-down` | [C] `acp/waitReason.ts:72`; `acp/agents.ts:1500` |
| Turno en curso cuando cae el runner | sigue `running` hasta que un runner de ese slot lo recupera como `uncertain`, con un informe | [C] `acp/agents.ts:4087-4099`; `acp-runtime/runner.mjs:1591-1606` |
| Pregunta abierta de ese turno | `orphaned` al reiniciar el runner | [C] `acp-runtime/runner.mjs:1650`; INV §5 |
| Recordatorio | se entrega igual: nace `done`, sin modelo | [C] `acp/agents.ts:1781-1790` |
| Resumen diario | no se encola: «No corrió» en Resúmenes, con el motivo | [C] `acp/digest.ts:13-17` |
| Espera conjunta | cierra por plazo y escribe el despertar como `pending` | [C] `acp/encargoWaits.ts:14-17` · [I] que espere como cualquier mensaje |
| Confirmar un borrador (tarjeta en T) | es una ruta de la persona y no necesita al runner | [I] `routes/acp.ts:2511-2520` |
| Contenedor parado | el watchdog no relanza. Memoria, reset y login devuelven error («a stopped session refuses») | [C] `acp/agents.ts:4117-4120`; `acp/managerMemory.ts:14` |
| Interfaz | Ajustes del Manager muestra «Sesión: detenida» y «Ponelo en marcha» | [C] `frontend/src/managerPages.ts:544-560` |

## 6. Versionado

- **Un número:** `RUNNER_CONTRACT = 4` en el backend y `CONTRACT = 4` en el runner, que lo manda en
  cada claim [C] (`routes/acp.ts:127-138, 3247-3250`; `acp-runtime/runner.mjs:91, 1697-1698`). No hay
  negociación ni rango: es igualdad.
- **Distinto:** el backend contesta 204 sin mensaje. El runner vuelve a pedir en 2 s y **nada
  falla**: los mensajes esperan [C] (`routes/acp.ts:3242-3250`). El comentario lo da por hecho en las
  dos direcciones, runner atrás y backend revertido (`routes/acp.ts:133-137`).
- **El runner viaja con el backend:** se copia al arrancar el backend (`installRunnerFiles`) y se
  reinicia solo, estando ocioso, cuando cambian sus archivos [C] (`acp/agents.ts:932-940`;
  `acp-runtime/runner.mjs:1675-1678`). `bin/st` va en el mismo paquete. Hoy no pueden quedar
  desfasados más que unos segundos.
- **Sin número:** los campos del claim (el `encargo` de 8C.1 se lee «cualquier valor verdadero» por
  un runner de 8C, `routes/acp.ts:334-340`), los encabezados `X-ST-*`, las respuestas de las rutas
  que lee `st` y la versión del adaptador. Esta última se fija aparte, en
  `MANAGER_ADAPTERS` (`acp-runtime/manager.mjs:18`) [C].
- **Si un proceso externo queda una versión atrás [I]:**
  - con el contrato distinto, se queda sin turnos y sin aviso en la interfaz más allá de la espera;
  - con el mismo contrato, un campo nuevo del claim o un cambio en una respuesta que lee `st` pasa
    sin que nada lo detecte.

## 7. Qué falta o sobra para que un proceso externo haga lo mismo sin tocar la base

**Falta [C/I]:**

1. **Un agente sin sesión:** `session_id NOT NULL UNIQUE` pide una migración, o una sesión detenida
   como ancla (INV §2.1.5).
2. **Emitir y revocar la credencial** sin `docker exec`, con alcance y rotación por agente (§4).
3. **Saber si está vivo** sin `session_status` del contenedor. Hoy, con la sesión parada, todo queda
   `runner-down` aunque el proceso reclame [I, por `acp/agents.ts:1500`].
4. **Memoria, transcripciones e instrucciones:** o rutas que el proceso consuma, o que el backend
   deje de tocarlas por exec y bind mount (§1.3, §3).
5. **La credencial del modelo:** hoy es el login del CLI en una pestaña tmux (`/agents/:name/login`,
   `/runner/auth-methods`).
6. **Versionado más allá de un entero igual**, si el proceso deja de desplegarse con el backend (§6).

**Sobra para el Manager [C/I]:**

- `/runner/checkout` y `/runner/skills`: su checkout termina en `not-repo` y sus skills se borran
  (INV §1).
- `X-ST-Connectors`, siempre `0` para él.
- El campo `work` del claim: el Manager no corre trabajos [I].
- `/runner/questions*`, si el proceso no usa el permiso del adaptador [I].

**Sirve tal cual [C/I]:** el claim y su contexto, `result`/`release`/`interrupted`/`activity`, el
token de sesión con sus barreras (§1.1), `/shared/:id` para los adjuntos y todo lo que el backend ya
escribe solo (§2.1, reactivaciones).

## 8. Qué leí y qué no

- Todo lo [C] lo leí en `475e94d5`. No corrí tests ni levanté servicios.
- Sin verificar: qué muestra el chip del mensaje con `runner-down`, y si el despertar de la espera
  conjunta espera igual que un mensaje con el Manager caído.
- Lo del host (la URL interna del backend, los volúmenes reales) no entra acá: no hizo falta para
  responder.

— `@developer` (Shared Terminal)
