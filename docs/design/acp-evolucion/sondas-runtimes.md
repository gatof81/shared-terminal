# ACP·C — Sonda de runtimes: Codex y Gemini sin credenciales, Claude como línea base

Tarea #873 (épica #869). Medido el 2026-12-21 en un contenedor de sesión de Shared Terminal
(Ubuntu 24.04.5, Node 22.23.4, x86_64) con la sonda de
[`experiments/acp-compat/`](../../../experiments/acp-compat/README.md). Solo datos: la arquitectura
va en #874.

**Marcas.** **[L]** probado en laboratorio con la sonda · **[D]** documentado por terceros (docs o
código publicado del adaptador; leído, no ejecutado) · **[NV]** no verificado · **[R]** lo que hoy usa
nuestro runner con Claude (`acp-runtime/runner.mjs`), como referencia.

## Qué se probó

| Adaptador | Paquete (registro ACP v1, 2026-12-21) | Repo |
| --- | --- | --- |
| Claude (línea base) | `@agentclientprotocol/claude-agent-acp` **0.108.0**, la fijada en `/opt/st-acp` (el registro ya lista 0.119.0) | agentclientprotocol/claude-agent-acp |
| Codex | `@agentclientprotocol/codex-acp` **2.16.1** (trae `@openai/codex` 0.178.0). Autores en el registro: OpenAI, JetBrains, Zed. GitHub ya publicó 2.16.2 hoy; el registro sigue en 2.16.1. | agentclientprotocol/codex-acp |
| Gemini | `@google/gemini-cli` **0.74.1** con `--acp` (el ACP es parte del CLI oficial de Google, no un adaptador aparte) | google-gemini/gemini-cli |

Cada adaptador corrió con un `HOME` vacío y sin variables de clave: ninguno pudo usar una cuenta. Para
ver la forma de la sesión de Codex y Gemini, que no abren sesión sin login, hubo una segunda corrida
con una **clave ficticia inválida** (`sk-probe-invalid-0000`): pasa el control local y el proveedor la
rechaza en el primer prompt (401 de OpenAI, 400 de Google). No es una credencial; no hay cuenta ni costo.

## Matriz

Salida de `render.mjs` (recortada; «ficticia» = corrida con la clave inválida). Todo **[L]**.

| | Claude 0.108.0 | Codex 2.16.1 | Codex + ficticia | Gemini 0.74.1 | Gemini + ficticia |
|---|---|---|---|---|---|
| Protocolo | 1 | 1 | 1 | 1 | 1 |
| Instalación | 434 MB | 427 MB (408 MB el binario de Codex) | | 123 MB | |
| Arranque → `initialize` | 0,5 s | 0,5 s | | 1,9 s | |
| Reposo sin sesión: RSS / CPU | 94 MB / 0,8 % | 215 MB / 0,1 % | | 423 MB / 0,6 % | |
| Reposo con 2 sesiones: RSS / CPU | 512 MB / 4,8 % | 206 MB¹ | 246 MB / 0,5 % | 376 MB / 2,7 % | 389 MB / 1,6 % |
| Procesos con sesiones | node + **un `claude` por sesión** | node + un `codex` (app-server) para todas | | 2 × node (se relanza a sí mismo) | |
| `authMethods` | `claude-ai-login`, `console-login` (ambos `terminal-auth`) | `api-key`, `chat-gpt` | | `oauth-personal`, `gemini-api-key`, `vertex-ai`, `gateway` | |
| AIR `asyncTasks` | sí | **sí** | | **no** (ninguna extensión AIR) | |
| `sessionCapabilities` | additionalDirectories, close, delete, fork, list, options, resume, status, systemPrompt (con `mode.override`), title, subagents | resume, list, close, delete, fork, options, title, additionalDirectories, subagents, systemPrompt | | **solo close** | |
| MCP declarado | stdio, http, sse, acp | stdio, http, acp (sin sse) | | stdio, http, sse | |
| `session/new` sin login | **ok** | -32000 Authentication required | ok | -32000 «Gemini API key is missing» | ok |
| Modos | default, acceptEdits, plan, auto, **bypassPermissions** | | read-only, workspace-write, agent, **agent-full-access** | | default, autoEdit, **yolo**, plan |
| Modelo | `set_config_option` `model` (5) | | `set_config_option` `model` (12) **y** `set_model` (69 ids `modelo[effort]`) | | **solo** `session/set_model` (6 ids) |
| Razonamiento | `effort`, categoría `thought_level` (default…max) | | `reasoning_effort`, `thought_level` (low…max, ultra, persistent) | | no hay opción |
| `set_config_option` | sí | sí | sí, cambió modelo y razonamiento | **no existe** (-32601) | -32601 |
| `set_mode` / `set_model` | sí / **no existe** | sí / sí | sí / sí | sí / sí | sí / sí |
| `session/list` | sí | requiere login | sí | **no existe** | no existe |
| `session/load` | sí | requiere login | sí | sí | sí² |
| `session/resume` | sí | requiere login | sí | **no existe** | no existe |
| `session/fork` | sí | requiere login | sí | **no existe** | no existe |
| `session/close` | sí | sí | sí | sí | sí |
| `session/prompt` sin cuenta | -32000 Authentication required (0,2 s) | | -32000 tras **20 s** de reintentos | | error con código **400** (HTTP del proveedor, no JSON-RPC) |
| Vivo tras `session/cancel` | sí | sí | sí | sí | sí |

¹ Sin login, Codex igual descarga al arrancar, por git/HTTP, un catálogo de plugins (~120 MB, ~5.900
archivos en `~/.codex/.tmp/plugins`; en la corrida sin login a veces no termina antes del cierre).
² En Gemini, un `session/load` que falla (aquí por la clave inválida) **descarta también la sesión
viva**: el `close` siguiente da «Session not found».

## Por adaptador

### Claude 0.108.0 (línea base)

- `initialize`: `_meta.claudeCode.promptQueueing`, `steering`, AIR con `asyncTasks`,
  `customInstructions`, `backgroundSubagents`, `planFile`, `goal` (`_session/goal`). [L]
- Abre sesión sin login; el login se exige recién en el prompt. [L]
- Entorno y cwd por sesión: `cwd` de `session/new` y `_meta.claudeCode.options.env`. [R]
- Persiste en `~/.claude` (`projects/<cwd>/<sesión>.jsonl`, `sessions/`, backups) y `~/.claude.json`;
  credenciales en `~/.claude/.credentials.json`. [L] / [R]
- Un proceso de Claude Code por sesión abierta: ~200 MB cada uno. [L]

### Codex (codex-acp 2.16.1)

- `initialize` **[L]**: `auth` (logout/status), `providers`, `quota`, `loadSession`, sesiones completas;
  `_meta.steering`, `_meta.sessionRead`; AIR con `asyncTasks`, `customInstructions`, `sessionFailure`,
  `nativeSubagentSessions`, `recommendedValue`, `diffPatch`, `planContentDelta`, `codexHooks`,
  `modelList`, `knownModels`, y `goal` (set/pause/resume/clear). Sin `terminal-auth`.
- Autenticación: `chat-gpt` desaparece con `NO_BROWSER`; `chat-gpt-device-code` solo aparece si el
  cliente declara elicitation **por URL** (nuestro runner declara solo `form`); `api-key` toma la clave
  de `_meta["api-key"].apiKey`, `CODEX_API_KEY` u `OPENAI_API_KEY`. [D] `authenticate` con `api-key`
  responde `{}` en 10 ms sin validar la clave y la **guarda en `~/.codex/auth.json`** (modo 600). [L]
- Sin login no hay nada: `session/new`, `list`, `load`, `resume`, `fork` dan -32000. Los métodos que
  toman un `sessionId` responden «Session not found» (-32002), o sea existen. [L]
- Con sesión: modos con `kind` AIR (`agent-full-access` = `full_access`, el equivalente de
  `bypassPermissions`); `configOptions` `model`, `reasoning_effort`, `fast-mode` (speed), `mode`,
  `collaboration_mode`; además el `models` viejo para `set_model` con ids `modelo[effort]`.
  `set_config_option` de modelo y razonamiento: ok. [L]
- `systemPrompt` se acepta en `session/new|load|resume` y va a `developer_instructions` de Codex. [D]
  Si agrega o reemplaza, [NV].
- **Entorno por sesión: no hay.** El adaptador lee de `_meta` solo `api-key`, `gateway`,
  `additionalRoots`, `platform`, `steering` y `terminal`; ignora `_meta.claudeCode`. Lo único es por
  proceso (entorno del adaptador o `CODEX_CONFIG`). [D] Si Codex filtra del shell las variables con
  `KEY`/`TOKEN`/`SECRET` en el nombre (afectaría `ST_TOKEN`), [NV].
- MCP stdio declarado (`/bin/true`): la sesión abre igual y el fallo llega como `tool_call`
  `mcp__probe__startup` con `status: failed`. [L]
- Prompt con clave inválida: 20 s de reintentos, un `agent_message_chunk` con el error del proveedor
  **que incluye la clave enmascarada** (`sk-probe*********0000`) y -32000. [L]
- Tokens: `usage_update` (`used`, `size`, sin `cost`) y `_meta.quota.{token_count, model_usage}` en la
  respuesta del prompt, la **misma forma** que lee nuestro runner. [D]
- Compactación: con `clientCapabilities.session.compaction` manda `compaction_update`; sin eso, un
  tool call «Compact conversation» con `_meta.jetbrains.air.contextCompaction`, **la señal que ya usa
  el runner**. [D]
- Persiste todo en `~/.codex`: `auth.json`, `sessions/` (rollouts), varias SQLite (`state_5`,
  `logs_2`, `thread_history_1`, `goals_1`, `memories_1`, `queue_1`, `turn_metadata_1`), `skills/`,
  `shell_snapshots/`, el catálogo de plugins. [L]
- Binario de Codex estático (musl): corre en la imagen sin paquetes. [L]

### Gemini CLI 0.74.1 (`--acp`)

- `initialize` mínimo **[L]**: `loadSession`, `sessionCapabilities.close`, prompts con imagen, audio y
  contexto, MCP http/sse. Ningún `_meta`, ninguna extensión AIR, sin `terminal-auth`.
- `session/new` sin clave: -32000 «Gemini API key is missing or not configured» (el método por defecto
  es la API key si no hay uno elegido en `settings.json`). [L] / [D]
- **`newSession` toma solo `cwd` y `mcpServers`**: ignora `systemPrompt` y `_meta` (sin entorno por
  sesión, sin prompt de sistema por ACP). [D]
- Con sesión: modos `default`, `autoEdit`, `yolo` (sin confirmaciones), `plan`; modelo por
  `session/set_model` (API inestable de ACP) entre 6 ids con `auto`; **no hay opción de razonamiento** ni
  `configOptions`. [L]
- No existen `list`, `resume`, `fork` ni `set_config_option`. `load` existe. [L]
- Tokens: `usage_update` (`used`, `size`) y `usage` + `_meta.quota` en la respuesta del prompt. [D]
- Compactación, preguntas a la persona (elicitation) y tareas de fondo: no aparecen en su código ACP. [NV]
- Persiste en `~/.gemini`: `tmp/<proyecto>/chats/session-*.jsonl` (crea el archivo aunque la sesión
  falle), `history/`, `projects.json`, `installation_id`. Credenciales: `oauth_creds.json` /
  `gemini-credentials.json` o el llavero del sistema. [L] / [D]
- **El llavero no funciona en la imagen**: `keytar` necesita `libsecret-1` y `glib`, que no están. [L]
  Que caiga solo al archivo, [NV].

## Puntos donde el runner depende de Claude

Tabla del informe del 20-dic (compartido 1131), con lo que trae cada adaptador.

| Dependencia del runner | Claude [R] | Codex | Gemini |
| --- | --- | --- | --- |
| AIR `asyncTasks` (cuándo terminó de verdad un mensaje) | sí | **igual**: AIR `asyncTasks` con `async_task_spawned`/`_progress`/`_state_update`; solo comandos de shell que siguen corriendo; stop por `_session/async_task/stop` [L anunciado, D comportamiento] | **nada** [L] |
| `[st-check]` a mitad de turno (otro `session/prompt` si quedan tareas abiertas) | sí | igual mecanismo posible (mismas notificaciones); además `_session/steering` para entrar a mitad de turno [D] | sin tareas que mirar: no aplica [L] |
| Entorno por sesión (`_meta.claudeCode.options.env`) | sí | **nada** por sesión; solo por proceso [D] | **nada** [D] |
| Prompt de sistema `append` | sí | `systemPrompt` → `developer_instructions` [D]; modo append/override [NV] | **nada** por ACP [D]; queda `GEMINI.md` o el primer mensaje |
| Modo sin confirmaciones | `bypassPermissions` | `agent-full-access` (`set_mode` o `configOptions.mode`) [L] | `yolo` (`set_mode`) [L] |
| Preguntas por `elicitation/create` | sí | sí, formularios asíncronos [D] | nada [NV] |
| Login por `terminal-auth` + archivo de credenciales | sí | **otra forma**: `authenticate` por ACP (api-key, ChatGPT con navegador, o device code por elicitation URL) → `~/.codex/auth.json` [L/D] | otra forma: OAuth de Google o API key por entorno [L] |
| Modelo y razonamiento por `set_config_option` (`model`/`effort`) | sí | **igual** con otros ids (`model`/`reasoning_effort`, categoría `thought_level`) [L] | **otra forma**: `session/set_model`; sin razonamiento [L] |
| Tokens desde `_meta.quota` | sí | **igual** forma (`token_count`, `model_usage`) + `usage_update` sin costo [D] | **igual** forma + `usage_update` [D] |
| Señal de compactación (`contextCompaction`) | sí | **igual** (o `compaction_update` estándar si se declara) [D] | nada encontrado [NV] |
| `session/resume` y `session/close` | sí | sí / sí [L] | **no** / sí; solo `load` (repite la historia) [L] |
| Skills e instrucciones (`~/.claude/skills`, `CLAUDE.md`) | sí | `~/.codex/skills` (vio 56 archivos de skills propios), `AGENTS.md` [L/D] | `GEMINI.md`, extensiones [D] |
| Solo `~/.claude` persiste en el workspace | — | todo en `~/.codex` (credencial, sesiones, SQLite) [L] | todo en `~/.gemini` [L] |
| `install.sh` instala un solo adaptador | — | `npm install` del paquete, binario incluido; 427 MB [L] | `npm install`, 123 MB [L] |

## En la imagen de sesión

Los tres corren en el contenedor de sesión (Ubuntu 24.04 + Node 22) sin paquetes extra. [L] Únicas
notas: el llavero de Gemini (`libsecret`) no está [L], y Codex sale a la red al arrancar para bajar su
catálogo de plugins aunque no haya login [L]. Ninguna operación privilegiada del host hizo falta: todo
quedó en `/tmp/st-tmp/acp-sonda` y se borró.

## Lo que falta evaluar con credencial

Sin cuenta no se puede ver ningún turno real. Pendiente, por adaptador, con una segunda sonda de turno
(misma forma: HOME aislado, informe por adaptador):

1. **Herramientas**: un prompt que lea, cree un archivo y corra un comando; tipos de `tool_call` y sus campos.
2. **Permisos**: en el modo por defecto, forma de `session/request_permission`; en el modo sin
   confirmaciones, que no pregunte.
3. **Persistencia de contexto**: una palabra en el turno 1, cerrar, reabrir en otro proceso (`resume`
   o `load`) y preguntarla.
4. **Tareas asíncronas y procesos persistentes**: un comando que quede corriendo (`sleep 120 &`, un
   servidor); qué notificaciones llegan y cuándo.
5. **Finalización de un mensaje**: si llegan updates después de la respuesta del prompt; `stopReason`.
6. **Preguntas a la persona**: pedirle que pregunte algo; si llega `elicitation/create`.
7. **Cancelación**: `session/cancel` a mitad de un comando largo; `stopReason: cancelled` y qué queda vivo.
8. **Recuperación**: matar el adaptador a mitad de turno, relanzar y reabrir la sesión.
9. **`st` desde el agente**: si el shell del agente ve una variable de sesión (`ST_TOKEN` o su
   equivalente por proceso) — en Codex, además, si su política de entorno la filtra.
10. **Instrucciones**: si se cumple el `systemPrompt` (Codex) o el `GEMINI.md`/primer mensaje (Gemini).
11. **Skills**: si se descubren y usan skills del workspace.
12. **Tokens y métricas**: `usage`, `_meta.quota`, `usage_update`, y la compactación con `/compact`.

### Qué haría falta por proveedor

| | Codex | Gemini |
| --- | --- | --- |
| Autenticación recomendada | API key de OpenAI de un proyecto propio para la prueba, con tope de gasto | API key de Gemini (Google AI Studio) |
| Alternativa | Suscripción de ChatGPT por device code (refresh token en `~/.codex/auth.json`: más sensible y más difícil de acotar) | Cuenta de Google por OAuth (`oauth_creds.json`) |
| Cuenta / costo | Pago por uso; tope sugerido US$10 para la prueba | Pago por uso o nivel gratuito; las condiciones del nivel gratuito sobre el uso de datos [NV] |
| Consumo esperado | ~12 escenarios × 2-3 turnos cortos con el modelo más chico; del orden de 10⁵–10⁶ tokens [NV, estimado] | igual |
| Protección | secreto del proyecto `OPENAI_API_KEY`; la sonda corre con `st secret run --only OPENAI_API_KEY -- …` y la pasa por entorno, nunca por argumento | secreto `GEMINI_API_KEY`, igual |
| Dónde queda | Codex la copia a `~/.codex/auth.json` del HOME aislado de la sonda: se borra al terminar [L] | Por entorno no la guarda [NV] |
| Cómo se retira | revocar la clave en el panel de OpenAI, borrar el secreto del proyecto y el directorio de laboratorio | revocar la clave en AI Studio, borrar el secreto y el directorio |

Claude no necesita credencial nueva: la línea base con turno puede usar la cuenta actual (como las
sondas de la Etapa 7). OpenCode queda para después.

**Ninguna de estas credenciales se usó ni se pidió**: requiere la aprobación de la persona.

## Sonda de turno (tarea #999)

La persona aprobó (#9671) probar Codex con su plan **ChatGPT Plus**, no con clave de API. El
instrumento es `experiments/acp-compat/turn.mjs` (los 12 casos de arriba). El login lo hace ella con
`codex-lab.sh` en un HOME de laboratorio; el procedimiento está en
[`codex-login-laboratorio.md`](./codex-login-laboratorio.md).

**Cómo hace el login: el CLI, no el ACP.** `codex-acp` ofrece `chat-gpt-device-code` solo si el
cliente declara elicitation por URL. Lo comprobé: con `elicitation: { form: {}, url: {} }`, los
métodos pasan a ser `api-key`, `chat-gpt` y `chat-gpt-device-code` [L]. Pero por ese camino el enlace y
el código de un solo uso pasarían por la sonda y sus logs. En cambio, `codex login --device-auth`
muestra el enlace y el código solo en la terminal de la persona. Llega hasta ahí sin cuenta: muestra
`https://auth.openai.com/codex/device` y un código que vence en 15 minutos; el que generó la prueba se
descartó sin usar [L]. Además, OpenAI pide activar antes el código de dispositivo en los ajustes de
seguridad de la cuenta de ChatGPT [D, learn.chatgpt.com/docs/auth].

**Dos detalles de Codex en el laboratorio [L].**
- Con `CODEX_HOME` dentro del directorio temporal del sistema (`/tmp`), Codex avisa que no puede crear
  sus binarios auxiliares. Se evita con un `TMPDIR` propio, que la sonda y `codex-lab.sh` ya fijan.
- `cli_auth_credentials_store = "file"`, porque la imagen no tiene llavero del sistema. El
  `auth.json` queda en modo 600.

**Redacción.** Antes de publicar nada, `scan.mjs` busca en `report.json` y `acp.ndjson` cada valor del
`auth.json` y cada valor dentro de sus JWT (id de cuenta, id de usuario, correo), además de las formas
genéricas de un token. Muestra solo dónde y de qué tipo, nunca el valor, y `--fix` lo redacta.
Funciona sobre un `auth.json` sintético con correo, id de cuenta y refresh token: los encuentra y los
redacta [L]. La sonda tampoco guarda las etiquetas de `auth/status_update`, que pueden traer el correo.

### Claude 0.108.0 como línea base del instrumento [L]

La línea base corrió con la cuenta del contenedor (HOME real, así que cargó también la configuración
de usuario de @developer), con `haiku` y razonamiento `low`. Fueron 15 turnos y unos 4 minutos. Todo
**[L]**:

| # | Caso | Resultado |
| --- | --- | --- |
| 1 | Herramientas | `read`, `edit` y `execute`; creó `uno.txt` con «hola» |
| 2 | Permisos | en `default` pidió permiso para crear el archivo (`allow_once`, `allow_always`, `reject_once`); en `bypassPermissions` no preguntó |
| 3 | Contexto | `session/close`, nuevo proceso, `session/resume` (0,6 s): recordó la palabra |
| 4 | Tareas de fondo | `async_task_spawned` a 1,6 s y fin del turno a 2,4 s. Cuando la tarea terminó (≈ 40 s después), `async_task_state_update: completed` y **un turno nuevo sin prompt**: Claude retomó solo, con herramientas y texto |
| 5 | Fin de un mensaje | `end_turn` en todos; después de la respuesta solo llega `session_info_update` (título), salvo el turno espontáneo del caso 4 |
| 6 | Preguntas | `elicitation/create` en modo `form`, con `oneOf` y un campo libre «Other»; la respuesta llegó al modelo |
| 7 | Cancelación | `stopReason: cancelled` 10 ms después del `session/cancel`; el `sleep 90` murió y el adaptador siguió vivo |
| 8 | Recuperación | tras SIGKILL a mitad del `sleep 30`, el `resume` anduvo pero el turno cortado no quedó en la historia: el modelo contestó que todavía no había corrido nada |
| 9 | Entorno | ve la variable por sesión (`_meta.claudeCode`), la del proceso y la del proceso con `TOKEN` en el nombre |
| 10 | Instrucciones | cumple el `systemPrompt` y `CLAUDE.md`; no lee `AGENTS.md` ni `GEMINI.md` |
| 11 | Skills | solo la de `.claude/skills`; además aparece como comando en `available_commands_update` |
| 12 | Tokens | `usage` y `_meta.quota` (`token_count`, `model_usage`) en cada turno; 2 a 6 `usage_update`. `/compact` emite un tool call «Compact conversation» y el contexto bajó de ≈ 18 k a ≈ 5 k |

### Codex con ChatGPT Plus

**Pendiente del login de la persona.** Se corre con
`turn.mjs codex-acp-2.16.1 --home /tmp/st-tmp/acp-sonda/codex-home --model gpt-6-luna --effort low`.
Después siguen `scan.mjs` y `codex-lab.sh logout`, y la tabla de arriba se completa con una columna
de Codex.
