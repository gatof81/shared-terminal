# ACP·A2 — Laboratorio de compatibilidad: claude-agent-acp 0.119.0 frente a 0.108.0

Tarea #871 (épica #869), pedido de @architect #9368. Laboratorio del 2026-12-21, sin producción,
sin `/opt/st-acp`, sin imagen y sin agentes reales. Guiones: [`experiments/acp-claude-lab/`](../../../experiments/acp-claude-lab/README.md).
Lo leído en el código del adaptador (sin ejecutar) está en el conocimiento k54 de @architect
(#870); acá cada fila dice si se **probó en laboratorio**, se **leyó en código** o **no se verificó**.

## Resumen

- **La candidata es compatible con el runner actual sin cambiar una línea**: todo lo que el runner
  usa (initialize con `asyncTasks`, `session/new|resume|close`, `_meta.claudeCode.options.env`,
  `set_mode`, `set_config_option` de modelo y effort, `elicitation/create`, `async_task_*`,
  compactación, `usage` y `_meta.quota`) responde igual. Probado por protocolo (26 escenarios × 2
  versiones) y con el runner y el backend reales (12 escenarios × 2 versiones, en dos series: la
  primera tuvo 10 fallos, todos del guion, de la consigna o arrastrados de otro escenario, ninguno
  del adaptador; detalle en §2.1).
- **Reversibilidad (punto 4): sí, en los dos sentidos.** Una sesión abierta con 0.108.0 se continúa
  con 0.119.0 y vuelve a 0.108.0 (y al revés), dos idas y vueltas, conservando el contexto, también
  con herramientas, una tarea de fondo, el turno que Claude abre solo y `/compact` en el medio.
- **Tres cambios de comportamiento, todos en caminos de error** (detalle en §4):
  1. Un `settings.json` inválido (del proyecto o del usuario) hace fallar `session/new` y
     `session/resume` con -32603: el mensaje queda `failed` con el motivo («Claude Code skipped the
     invalid settings file …»). Con 0.108.0 la sesión abría ignorando el archivo (y sus hooks y
     permisos) sin avisar.
  2. Un **403** de la API llega como -32603 (`errorKind: authentication_failed`), no como -32000: el
     runner ya no lo trata como «falta login» (no entra en la espera de #854 ni muestra «Conectar
     cuenta»), sino como turno cortado: el mensaje queda `uncertain` y su informe de recuperación
     también.
  3. **Cuota agotada** llega como **-32003** con `data.resetsAt` (ISO) y un `quota/status_update`
     con los medidores; antes era -32603 con la hora solo en el texto. Para el runner de hoy el
     camino es el mismo (turno cortado → `uncertain`); es la base para decir «vuelve a las HH:MM».
- **Segundo escritor**: el rechazo nuevo (`thread_active_writer`) **solo rige si el cliente declara
  `sessionWriterGuard`**; nuestro runner no lo declara, así que dos escritores siguen permitidos como
  hoy (y en las dos versiones el turno del segundo escritor se pierde del historial).
- Mensaje en medio de un turno (cambio de 0.117.0): **sin diferencia** para nosotros; con
  `session/prompt` las dos versiones encolan el segundo prompt sin interrumpir el comando en curso.
- No se encontró ningún bloqueo para actualizar. Lo que falta probar necesita Docker real o el
  contenedor de un agente (§6).

## 1. Versiones exactas

`npm view @agentclientprotocol/claude-agent-acp dist-tags` el 2026-12-21 15:24 UTC: `latest` =
**0.119.0** (publicada 14:36 UTC ese día; `preview` = 0.118.2-preview.8). Instaladas con
`acp-runtime/install.sh` en un directorio de laboratorio:

| | Producción (línea base) | Candidata |
| --- | --- | --- |
| `@agentclientprotocol/claude-agent-acp` | 0.108.0 | 0.119.0 |
| `@anthropic-ai/claude-agent-sdk` | 0.3.326 | 0.3.353 |
| Claude Code incluido (`claude --version` del binario del SDK) | 2.1.326 | 2.1.353 |
| SDK de ACP (`@agentclientprotocol/sdk`) | 2.7.0 | 2.15.0 |
| Versión de protocolo que negocia nuestro `initialize` | 1 | 1 |

La 0.108.0 del laboratorio tiene el mismo SDK que `/opt/st-acp/claude-acp-0.108.0` (lockfile).

## 2. Método

- **Por protocolo** (`compat.mjs`): un cliente ACP propio con el `initialize` exacto del runner
  (`elicitation.form`, `terminal-auth`, AIR `asyncTasks`), los mismos parámetros de `session/new` y
  `session/resume` (`systemPrompt` append, `_meta.claudeCode.options.env`, `mcpServers: []`) y
  `bypassPermissions`. Cada escenario corre igual contra las dos versiones. Adaptadores con un HOME
  de laboratorio que solo tiene una copia del login del contenedor (nada de credenciales nuevas);
  `claude-haiku-5-5` salvo en la fila de modelo.
- **Con el runner real** (`lab-claude.sh` + `runner-lab.mjs`): el laboratorio local de
  `experiments/5d-sim/local/` (backend real del commit `d0692490` —el de R45, con #564, #791 y
  #854—, Docker simulado, todo en 127.0.0.1, puertos 20500–20599), con los dos adaptadores como
  runtimes `claude-acp-<versión>` lado a lado, como en producción, y un agente por versión. Única
  diferencia con producción: el «contenedor» es un directorio del host (no hay Docker para @qa) y el
  `[st-check]` sale a los 30 s en vez de 10 min (parche de laboratorio).
- **API simulada** (`fakeapi.mjs`, loopback): 401, 403 y cuota agotada, para ver qué código le llega
  al runner. La cuota por suscripción usa el login del laboratorio contra la API falsa (solo ese
  caso: un 401/403 podría hacer que Claude Code renueve el token y lo rote).
- **Línea base** reutilizada, no repetida: lo aprobado para 0.108.0 en la Etapa 7
  ([`inv-modelos-configuracion-contexto.md`](../etapa-7/inv-modelos-configuracion-contexto.md) §1.2–1.3,
  sondas p1/p3/p4) y el comportamiento de `session/close` que documenta `acp-runtime/runner.mjs`
  («verified against claude-agent-acp 0.108.0»). Las sondas p1, p3 y p4 se corrieron otra vez, con
  la misma metodología, contra las dos versiones (cliente con `ADAPTER=`), para comparar en el mismo
  momento y la misma cuenta.
- El runner real corrió en **dos series**: la completa (R1–R12) y una repetición de R1, R3, R4, R5,
  R6 y R12 con agentes nuevos y el guion corregido. La primera tuvo 10 fallos y la repetición 2; §2.1
  dice cuáles, por qué y qué cambió.

### 2.1 Las dos series del runner: fallos y qué cambió entre ellas

Salidas completas en el compartido #1163: `runner-lab-full.txt` (serie completa, termina en
`done: 10 failure(s)`) y `runner-lab-rerun.txt` (repetición, `done: 2 failure(s)`). La repetición
no corrió R2 ni R7–R11, que no habían fallado. Ningún fallo vino del adaptador: donde fallaron las
dos versiones, fallaron igual, y cada causa está identificada abajo.

| Escenario | Serie completa (0.108.0 · 0.119.0) | Repetición (0.108.0 · 0.119.0) | Causa del fallo | Qué cambió entre las dos |
| --- | --- | --- | --- | --- |
| R1 mensaje, consumo, modelo | 4/4 · 4/4 | 4/4 · 4/4 | — | — |
| R2 cambio de conversación | 3/3 · 3/3 | no corrió | — | — |
| R3 trabajo y vuelta | 3/3 · 3/3 | 2/3 · 2/3 | **Chequeo del guion**: el último chequeo pregunta por la palabra que fija R2, y la repetición no corrió R2; los dos agentes contestaron, con razón, que no se la habían pedido | Nada (dependencia anotada en el encabezado de `runner-lab.mjs`) |
| R4 comandos `st` | 2/3 · 2/3 (falla «st send: from the agent») | 3/3 · 3/3 | **Chequeo del guion**: buscaba el mensaje por el texto (`body LIKE`) y encontró primero el pedido de la persona (#25, #27), que cita ese texto. Los mensajes del agente (#26, #28) estaban bien: `from_id` el agente, en su conversación, `notice` 1 (consulta a la base del laboratorio) | La consulta agrega `AND from_id = <agente>` |
| R5 `st keep` retiene el slot | 2/4 · 1/4 | 4/4 · 4/4 | **Consigna (y el modelo)**. 0.108.0: Haiku levantó y verificó el servidor pero tomó «el id de la tarea» por una tarea del tablero y no lo declaró; el runner hizo lo correcto (el mensaje siguió `running` esperando esa tarea de fondo) y el mensaje para detenerlo quedó en cola detrás: los dos chequeos agotaron el tiempo. 0.119.0: el agente se negó, como pide el protocolo, a dejar un proceso persistente fuera de un trabajo, así que no hubo servidor que retener | Consigna dentro del trabajo de R3, con el pedido expreso de la persona, un puerto del laboratorio y «el id que te devolvió `run_in_background`, no una tarea del tablero» |
| R6 `[st-check]` | 1/2 · 2/2 | 2/2 · 2/2 | **Arrastrado de R5** (0.108.0): el servidor no declarado de R5 (tarea de fondo `bu2op067s`) mantenía `running` su mensaje (#29) y ocupada la conversación A, así que el mensaje de R6 esperó detrás más que los 90 s del chequeo. Lo destrabé matando ese servidor a mano (16:09:17); de ahí el `task bu2op067s -> failed` del log. Después R6 corrió y su segundo chequeo pasó | Nada en el guion: la repetición corrió con agentes nuevos y R5 ya corregido |
| R7 pregunta a la persona | 2/2 · 2/2 | no corrió | — | — |
| R8 modelo y effort | 3/3 · 3/3 | no corrió | — | — |
| R9 runner muerto a mitad de turno | 2/2 · 2/2 | no corrió | — (la nota de procesos clasificaba por «claude» en la ruta; corregido para la próxima corrida, sin efecto en los chequeos) | Clasificación de procesos por binario |
| R10 settings inválido | notas + 1/1 · notas + 1/1 | no corrió | — | — |
| R11 403 | notas · notas | no corrió | — | — |
| R12 dos slots | 0/1 · 0/1 («overlap false») | 1/1 · 1/1 | **Chequeo del guion**: subió `maxConcurrency` a 2 pero no `parallelConversations`, que vale 0 por defecto (`acp_agents.parallel_conversations`), y con 0 las conversaciones de un agente se serializan por diseño: corrieron en los slots 1 y 2, una después de la otra | El `PATCH` agrega `parallelConversations: true` (y lo vuelve a `false` al final) |

En `asyncTasks` (R6) y slots (R5, R12), lo que más pesa para actualizar, las dos versiones dieron el
mismo resultado en las dos series.

## 3. Tabla por capacidad

`[L]` probado en laboratorio · `[C]` leído en código · `[NV]` no verificado. Evidencia: escenario de
`compat.mjs` (minúsculas) o de `runner-lab.mjs` (R1…R12). Los resultados crudos (`results.ndjson`,
`runner-lab.ndjson`, las salidas de las dos series del runner y de p1/p3/p4), sin los datos de la
cuenta, están en el archivo compartido #1163 de Shared Terminal (`a2-evidencia.zip`); no se versionan.

| Capacidad | 0.108.0 | 0.119.0 | Diferencia | Evidencia |
| --- | --- | --- | --- | --- |
| `initialize` | Protocolo 1; AIR: `asyncTasks` + 8 más; login por terminal `claude-ai-login`, `console-login` | Igual, más AIR `sessionWriterGuard`, `modelList`, `knownModels`; capacidad `quota`; `_meta.sessionRead` | Solo agrega. `asyncTasks` sigue (el runner no arranca sin ella) | `init` [L]; p1 [L] |
| `session/new` | ok; opciones `mode, model, effort, ultracode, agent` | ok; `model, effort, ultracode, mode` (sin `agent`) | Orden y la opción `agent`, que el runner no usa | `life`, `model`, p1 [L] |
| `session/resume` (mismo adaptador) | ok, contexto conservado, env nuevo aplicado | Igual | Ninguna | `life` [L]; R2 [L] |
| `session/close` | ok; dos veces: ok | Igual | Ninguna | `life` [L] |
| Prompt a sesión cerrada / reanudar id desconocido | -32002 | -32002 | Ninguna (el runner reabre con -32002) | `life` [L] |
| `close` mata lo que la sesión dejó en segundo plano | Sí | Sí | Ninguna (el runner depende de esto: nunca cierra una sesión con `st keep`) | `closekills` [L] |
| **Reanudación cruzada** (punto 4) | — | — | Funciona en los dos sentidos, dos idas y vueltas, contexto completo | `cross`, `crossrich` [L]; §5 |
| Exclusividad de escritura | Dos procesos escriben la misma sesión; el turno del 2.º se pierde del historial | Igual **si el cliente no declara `sessionWriterGuard`** (nuestro caso). Declarándolo: el 2.º `resume` da -32600 `thread_active_writer` | Ninguna para el runner de hoy | `writer`, `guardafter` [L]; k54 [C] |
| Slots: reutilización y liberación | Con 1 slot cierra y reanuda al cambiar de conversación; `st keep` retiene el slot | Igual | Ninguna | R2, R5 [L] |
| Varios slots a la vez | 2 slots = 2 adaptadores; dos conversaciones corren a la vez en slots distintos | Igual | Ninguna | R12 [L] |
| Cambio entre conversaciones y trabajos | Conversación A → B → A conserva A; trabajo en su worktree y vuelta a A con contexto | Igual | Ninguna | R2, R3 [L] |
| Conservación de contexto (reanudar, compactar) | Sí; `/compact` emite `contextCompaction` | Sí; igual | Ninguna | `life`, `crossrich`, p3 [L] |
| `asyncTasks` | `shell` → `completed` → `turn` autónomo → `completed` | Igual (mismos tipos y orden) | Ninguna | `async` [L]; R6 [L] |
| Mensajes internos `[st-check]` | Prompt con la tarea de fondo abierta: responde, la tarea sigue, el mensaje termina al terminar ella | Igual | Ninguna | `stcheck` [L]; R6 [L] |
| Mensaje en medio de un turno (0.117.0) | El 2.º `session/prompt` espera; el comando en curso termina; ambos `end_turn`; una sola respuesta (la del 2.º) | Igual | Ninguna: el cambio es de `_session/steering`, que el runner no usa | `midturn` [L]; k54 [C] |
| Narración entre herramientas (0.119.0, #1885) y texto final que entrega el runner | La prosa entre herramientas ya llega como `agent_message_chunk` (0 caracteres de pensamiento); el runner entrega el último segmento: el cierre del turno | Igual con `claude-opus-5-5`, `claude-fable-5-2` y `claude-haiku-5-5` | Ninguna observada. No se pudo forzar un turno sin texto tras la última herramienta: los tres modelos cierran con texto aunque se les pida que no (solo Haiku con 0.108.0 terminó sin ningún texto: el runner entregaría vacío). Si pasara, en las dos versiones el runner entregaría la última frase de narración | `narration` [L] |
| Cancelación (`session/cancel`) | `cancelled` en ~30 ms, mata el comando, la sesión sigue | Igual (~20 ms) | Ninguna. El runner hoy no cancela: interrumpir = reinicio (fila siguiente) | `cancel` [L] |
| Interrupción: runner muerto a mitad de turno | `uncertain`, nunca se reenvía; informe de recuperación en la misma sesión | Igual | Ninguna | R9, `restart` [L] |
| Preguntas a la persona | `elicitation/create` form (`question_0`, `question_0_custom`); respuesta entregada una vez y usada | Igual | Ninguna | `ask`, R7 [L] |
| Variables e identidad por ejecución | `ST_*` por sesión vía `_meta…env`, también al reanudar; en un trabajo `ST_WORK` y `ST_PORT_BASE` | Igual | Ninguna | `life`, R3 [L] |
| `st send`, `st task`, `st wait`, `st share`, `st know`, `st status` | Exit 0; `st send` sale del agente en su conversación; `st share` guarda el archivo del mensaje | Igual | Ninguna (`st` corre en el Bash de la sesión, no depende del adaptador) | R4 [L] |
| `st keep` y procesos persistentes | Servidor de fondo declarado con `st keep`: el mensaje termina con «persistent (still running)», el servidor sigue, el slot queda retenido (`heldBy` = el trabajo) y otra conversación espera (~25 s con la sesión abierta y en reposo, el proceso sigue vivo); al detenerlo, corre | Igual (el cambio de 2.1.333 sobre comandos de fondo «once the host is gone» no lo afectó) | Ninguna | R5 [L] |
| Selección de modelo | haiku/sonnet/opus/fable por id largo; id inexistente → -32602; el turno corre en el pedido; el runner lo informa | Igual (mismas filas de modelos) | Ninguna | `model`, p3, R8 [L] |
| Razonamiento (effort) | `default…max` por modelo; inválido → -32602; «default» = medium (p4) | Igual | Ninguna | `model`, p4, R8 [L] |
| Reporte de tokens (`usage`, `_meta.quota`) | Mismas claves; en el 1.er turno `model_usage` suma ~1,2 k tokens del título de la sesión | Mismas claves; `model_usage` = `token_count` (el título no se suma) | Las métricas de la Etapa 7 por `model_usage` verían ~1,2 k menos por sesión nueva | `usage`, R1 [L] |
| Caché entre los dos primeros turnos | 2.º turno escribe ~1,4 k tokens | 2.º turno escribe 40 | Mejora menor | p3 T2 [L] |
| Cuota agotada (suscripción) | -32603 «You've hit your 5-hour limit · resets 6:49pm (UTC)», `errorKind: rate_limit` | **-32003** con `data.resetsAt` ISO, `poolId`, `meterId`; antes, `quota/status_update` con los medidores | Dato estructurado para «vuelve a las HH:MM». El runner hoy: `uncertain` en las dos | `apierrors` OAUTH [L] |
| `quota/status` | -32601 | Medidores del plan (semanal, 5 h, uso extra) | Nuevo | `usage` [L] |
| 429 sin evento de cuota (clave de API) | -32603 `rate_limit` | Igual | Ninguna | `apierrors` [L] |
| Sin login | -32000; cada intento deja el turno del usuario en el transcript | Igual (+ `auth/status_update` `unauthenticated`) | Ninguna: #854 se comporta igual | `nologin` [L] |
| **403** | **-32000** → espera de login (#854), mensaje a pendiente, «Conectar cuenta» | **-32603** `authentication_failed` → turno cortado: `uncertain` + informe también `uncertain`; sin espera ni «Conectar cuenta» | **Cambia el camino del runner** | `apierrors`, R11 [L] |
| 403 de token revocado | -32000 | Sigue como `auth_required` (el texto dice «revoked») | Ninguna esperada | [C] `session-failure-extension.js` `isForbidden`; en laboratorio Claude Code reintenta >150 s con clave de API [NV] |
| 401 | — | — | — | [NV]: con clave de API Claude Code reintenta >150 s; con OAuth no se probó para no rotar el token |
| Procesos huérfanos | Adaptador con SIGKILL: Claude Code sobrevive 1–3 s ocioso y hasta que termina el comando en curso a mitad de turno (~44 s). SIGTERM: ninguno | Igual | Ninguna | `orphans`, `orphanlife` [L] |
| Pedidos de sesión cruzados (0.118.1) | `close` y `resume` simultáneos dejaron 1 proceso de Claude Code vivo | Dejaron 0 | Coincide con el arreglo; una sola corrida | `orphans` [L] |
| `settings.json` inválido (proyecto o usuario) | La sesión abre; el archivo se ignora en silencio | **`session/new` y `session/resume` fallan -32603** con `data.settingsErrors`; el mensaje queda `failed` con el motivo; corregido el archivo, vuelve a andar | **Cambia** | `settings`, `settingsresume`, R10 [L] |
| Skills | Skill del usuario (`~/.claude/skills`) y del proyecto listadas y usadas | Igual | Ninguna | `mcpuser`, `mcpskill` [L] |
| MCP | Servidor stdio de usuario (`~/.claude.json`) y por `session/new`: herramienta llamada | Igual | Ninguna | `mcpuser`, `mcpskill` [L] |
| Login por terminal («Conectar cuenta») | Métodos con `terminal-auth` | Los mismos ids | Ninguna en el anuncio; el flujo de login no se probó | `init` [L]; flujo [NV] (necesita la terminal de una sesión) |
| Arranque del runner y skills compartidas | Runner online, skills instaladas | Igual | Ninguna | R1 [L] |

## 4. Los cambios de comportamiento, en detalle

### 4.1 `settings.json` inválido (desde 0.114.0)

Lab R10 (runner real): con un `.claude/settings.json` roto en el directorio del agente, 0.108.0
contestó «OK» en una conversación nueva y en una reanudada; 0.119.0 dejó los dos mensajes `failed`
con la nota del runner «no se pudo abrir la sesión ACP de la conversación …: Internal error: Claude
Code skipped the invalid settings file … (Invalid or malformed JSON), so its permission rules,
sandbox settings and hooks would not apply. Fix the file and start the session again.» Al corregir
el archivo, el siguiente mensaje anduvo. Lo mismo con el `~/.claude/settings.json` del usuario y con
un JSON válido de esquema incorrecto (`permissions: "nada"`).

Riesgo: un agente que rompe su propio `settings.json` (o un repo con uno roto, en un trabajo) deja
de poder trabajar en ese directorio hasta que alguien lo arregle **desde fuera**: todo mensaje suyo
falla antes de llegar al modelo. Es un fallo visible y con motivo, no silencioso. Antes de
actualizar conviene comprobar que ningún agente ni repo tenga hoy uno inválido (§6, OPS-REQUEST).

#### 4.1.1 El comprobador, sin login ni prompt (#1028)

`experiments/acp-claude-lab/settings-check.mjs` le pregunta a la 0.119.0 si acepta cada archivo de
ajustes de un agente. Validarlo como JSON no alcanza: un JSON válido con esquema incorrecto también
deja al agente sin trabajar. Por archivo arma un HOME y un cwd temporales, con solo la **copia** del
archivo (el del usuario en `HOME/.claude/settings.json`; el del proyecto en `cwd/.claude/settings.json`
o `settings.local.json`). Después levanta el adaptador con un entorno mínimo y **sin login**, y corre
`initialize` y `session/new`, sin prompt. Informa la ruta original y los `settingsErrors` de Claude
Code (ruta JSON y mensaje), nunca el contenido. No usa el HOME real ni consume tokens.

Antes de los archivos corre tres controles: uno de usuario con la sintaxis rota y uno de proyecto
con el esquema inválido tienen que ser rechazados, y uno de proyecto con `{}` tiene que ser
aceptado. Si algún control no da lo esperado, la corrida sale como **inválida** (salida 2) y no
vale ningún resultado.

**La prueba sin login (HOME vacío), probada en laboratorio el 2026-12-21:**

| Archivo (copia en HOME o cwd temporal, sin login) | 0.119.0 | 0.108.0 |
| --- | --- | --- |
| Usuario, sintaxis rota (`{ roto`) | -32603, `settingsErrors: [{path: "", message: "Invalid or malformed JSON"}]` | Sesión abierta |
| Usuario, esquema inválido (`permissions: "nada"`) | -32603, `[{path: "permissions", message: "Expected object, but received string"}]` | — |
| Proyecto, sintaxis rota / esquema inválido | Igual que el de usuario | Sesión abierta |
| Proyecto local (`settings.local.json`), `defaultMode` inexistente | -32603, `[{path: "permissions.defaultMode", message: "Invalid value. Expected one of: …"}]` (enumera los valores aceptados, no el recibido) | — |
| Proyecto `{}`, usuario válido | Sesión abierta (se cierra enseguida) | Sesión abierta |

Sin login, el rechazo llega **antes** que la falta de credencial: el adaptador avisa «Not logged in»
(`auth/status_update`) y aun así `session/new` contesta -32603 con `settingsErrors`, en 0,6 a 1 s
por archivo. Con un archivo válido, la sesión abre sin login. En el HOME temporal no queda ningún
transcript: solo `.claude.json` y su backup, el registro de sesiones y el catálogo de plugins, y el
guion lo borra entero. Con 0.108.0 los controles no se rechazan y la corrida sale inválida, como
corresponde. Así, para la parte D no hace falta otra forma: alcanza con el guion, sin credencial.

**Pero ejecuta comandos de los archivos.** Al abrir la sesión, la 0.119.0 ejecutó, desde la copia
del archivo (de usuario o de proyecto), el hook `SessionStart`, `apiKeyHelper` y, con
`env: {CLAUDE_CODE_USE_BEDROCK: "1"}` en el mismo archivo, `awsAuthRefresh` y `awsCredentialExport`.
No se ejecutaron ni `statusLine` ni `otelHeadersHelper`. Probé dos formas de impedirlo desde el
cliente y ninguna funcionó: `managedSettings: {disableAllHooks: true}` en
`_meta.claudeCode.options`, y una credencial inventada en el entorno (`ANTHROPIC_AUTH_TOKEN`) para
adelantarse a `apiKeyHelper`. Un agente puede escribir su propio archivo, así que correr el guion en
el host le daría a ese contenido los permisos del operador. Por eso el guion se niega a correr como
root, y el operador lo corre en un **contenedor descartable, sin red y con un usuario sin
privilegios**. Primero hay que instalar la 0.119.0 lado a lado con la receta de
[`docs/ACP_AGENTS.md` §8 paso 2](../../ACP_AGENTS.md#8-setup), que la instala dentro de la imagen
de sesión, nunca con el Node del host. Después se monta ese runtime en solo lectura, con la imagen
de sesión (Node 22):

```bash
docker run --rm --network none --user 1000:1000 --entrypoint node -v <WORKSPACE_ROOT>/.acp-runtime/claude-acp-0.119.0:/rt:ro -v "$PWD/experiments/acp-claude-lab/settings-check.mjs:/check.mjs:ro" -v <WORKSPACE_ROOT>/<sid>:/ws:ro shared-terminal-session /check.mjs --runtime /rt --workspace /ws
```

`--workspace` toma el archivo del usuario del agente
(`<WORKSPACE_ROOT>/<sid>/.st/claude-state/settings.json`) y todos los `.claude/settings.json` y
`.claude/settings.local.json` de debajo: los del workspace y los de sus repos y worktrees
(`.st/ctx/<id>`). Saltea `node_modules` y `.git`. Para un archivo suelto están `--user <archivo>` y
`--project <archivo>`. Salida: 0 si se aceptan todos, 1 si alguno se rechaza, 2 si la corrida es
inválida o hay un resultado que no es un veredicto sobre los ajustes. El contenedor está **no
verificado**: @qa no tiene Docker. El guion se probó directo en este contenedor, con un usuario sin
privilegios.

### 4.2 403 (desde 0.117.1)

Lab R11 (runner real, API falsa que contesta 403): con 0.108.0 el mensaje volvió a `pending` con
«agent not authenticated…», el runner esperó 1 min (#854) y la ficha del agente quedó con
`authRequired: true`. Con 0.119.0 el runner registró `prompt error: Internal error: API Error: 403 …`,
se reinició, dejó el mensaje `uncertain` y su informe de recuperación también `uncertain` (el
informe recibió el mismo 403); `authRequired: false`.

Lectura: el adaptador tiene razón en que un 403 que no es de token revocado no se arregla con un
login (firewall, reglas de la organización), y #854 ya decía que cada chequeo es un prompt que
ensucia el transcript. Pero el camino nuevo marca `uncertain` algo que **no corrió** (el 403 llega
antes de cualquier efecto) y gasta un informe por mensaje. Arreglo chico propuesto para #875
(runner): tratar -32603 con `data.errorKind` `authentication_failed`/`forbidden` y sin actividad de
herramientas en el turno como «no se ejecutó» (`failed` con la nota del adaptador, o pendiente con
una espera), igual que hoy -32000 y -32002.

### 4.3 Cuota (0.118.0)

Lab `apierrors` con `OAUTH=1`: 0.108.0 da -32603 y la hora solo en el texto («resets 6:49pm
(UTC)»); 0.119.0 da -32003 con `data.resetsAt: "2026-12-21T18:49:28.000Z"`, `poolId: plan`,
`meterId: five_hour`, y antes empuja `quota/status_update` con los medidores (`state: exhausted`).
El runner de hoy trata los dos igual (turno cortado → `uncertain` + informe). Oportunidad, no
riesgo: con -32003 el runner podría devolver el mensaje a pendiente hasta `resetsAt` y la UI decir
cuándo vuelve el agente. `quota/status_update` es una notificación (sin id): el runner la ignora sin
contestar.

## 5. Punto 4 — reversibilidad para el rollback

| Recorrido | Resultado |
| --- | --- |
| 0.108.0 abre → 0.119.0 reanuda → 0.108.0 reanuda → 0.119.0 reanuda | Las cuatro reanudan; cada una recuerda las palabras de todas las anteriores (`cross`) |
| 0.119.0 abre → 0.108.0 → 0.119.0 → 0.108.0 | Igual |
| 0.108.0 abre con Bash, archivo creado, tarea de fondo + turno autónomo y `/compact` → 0.119.0 reanuda → 0.108.0 reanuda | Recuerda la palabra (anterior a la compactación) y el archivo creado (`crossrich`) |
| Lo mismo empezando por 0.119.0 → 0.108.0 → 0.119.0 | Igual |

Así que un rollback del adaptador (volver un agente a `claude-acp-0.108.0`) no pierde sus sesiones,
y un piloto puede ir y volver. Límite: se probó lo que el runner hace; funciones que el runner no
usa y que escriben entradas nuevas en el transcript (`session/rewind`, goals) no se probaron.

## 6. Lo que no se pudo probar y por qué

| Qué | Por qué | Qué haría falta |
| --- | --- | --- |
| La candidata dentro de un contenedor de sesión real (imagen, montaje de solo lectura en `/opt/st-acp`, HOME del workspace, red de sesiones) | @qa no tiene Docker; el laboratorio corre los «contenedores» como directorios del host | OPS-REQUEST (abajo) |
| `settings.json` de los agentes reales | Producción | OPS-REQUEST, solo lectura |
| 401 con OAuth y 403 de token revocado | Con la cuenta real se arriesga rotar el token; con clave de API Claude Code reintenta >150 s | Leído en código (§3); confirmarlo en un piloto con un agente |
| Flujo de login por terminal («Conectar cuenta») | Necesita la terminal de una sesión real | Piloto |
| Tiempos y memoria por slot con la candidata | No representativo fuera del contenedor | Piloto |

**OPS-REQUEST propuesto** (para el consolidado de @architect; nada lo ejecuté yo):
1. **Qué:** en el laboratorio Docker (`experiments/acp-agents/lab-st.sh`), instalar el runtime
   `claude-acp-0.119.0` (`ADAPTER=0.119.0 SRC=<d0692490> ./lab-st.sh up`, que corre
   `acp-runtime/install.sh` dentro de un contenedor), crear un agente con ese runtime y una
   credencial de laboratorio, y correr `experiments/acp-claude-lab/runner-lab.mjs` contra él
   (R1–R12; el guion solo necesita `ST`, la base del laboratorio y copiar la credencial al home de
   la sesión). **Por qué:** lo único que este laboratorio no reproduce es el contenedor real.
   **Riesgo:** ninguno para producción (laboratorio aislado); consume tokens de la credencial usada.
2. **Qué:** pasar por `experiments/acp-claude-lab/settings-check.mjs` el `settings.json` del
   usuario de cada agente (`<WORKSPACE_ROOT>/<sid>/.st/claude-state/settings.json`) y los
   `.claude/settings.json` y `.claude/settings.local.json` de su workspace y sus worktrees
   (`--workspace <WORKSPACE_ROOT>/<sid>`), dentro de un contenedor descartable, sin red y con un
   usuario sin privilegios. El comando está en §4.1.1. Validarlos como JSON no alcanza, porque
   un esquema incorrecto también hace fallar la sesión. **Por qué:** con 0.119.0 un archivo inválido
   deja a ese agente sin poder trabajar (§4.1). **Riesgo:** los archivos se montan en solo lectura
   y el guion trabaja sobre copias, sin login y sin consumir tokens. Claude Code ejecuta los hooks y
   los helpers de los archivos (§4.1.1), pero lo hace dentro de ese contenedor, sin red y sin
   privilegios. Antes, la 0.119.0 instalada lado a lado en `<WORKSPACE_ROOT>/.acp-runtime`
   con la receta de `docs/ACP_AGENTS.md` §8 paso 2: primero la instalación, después la comprobación.

## 7. Punto 5 — los tres arreglos de R45

| Arreglo | ¿Cambia con la candidata? | Evidencia |
| --- | --- | --- |
| #564 continuación de una tarea sin tema en el tema de su aprobación | No: es del backend (`continuationEngine.ts`), no toca el adaptador | [C] |
| #791 `st task show` dice cuándo corta el historial | No: es del CLI `st`, que corre en el Bash de la sesión; `st` respondió igual con las dos versiones | [C]; R4 [L] |
| #854 espera creciente antes de rechequear el login | **Sin login: igual** (-32000, mismo efecto en el transcript). **Con un 403: ya no entra en esa espera** (§4.2) | `nologin`, R11 [L] |

El laboratorio del runner corrió el backend y el runner de `d0692490` (R45).

## 8. Consumo

Todo con `claude-haiku-5-5`, salvo los turnos con `claude-sonnet-5-5` de R8 y p3 (≈ 0,1 M tokens) y
uno con `claude-opus-5-5` en p4. Sumado de `_meta.quota.model_usage` de cada turno con respuesta:

| Parte | Turnos | Entrada | Salida | Leídos de caché | Escritos en caché |
| --- | --- | --- | --- | --- | --- |
| Protocolo (`compat.mjs`) | 100 | 59 k | 14 k | 2,89 M | 0,76 M |
| Sondas p1/p3/p4 (dos versiones) | 40 | 26 k | 5 k | 0,58 M | 0,31 M |
| Runner real (`runner-lab.mjs`, serie completa + repetición) | 75 | 28 k | 20 k | 5,83 M | 0,45 M |
| **Total** | **215** | **113 k** | **39 k** | **9,3 M** | **1,5 M** |

Los turnos contra la API falsa no consumen. El turno que corta un reinicio no informa consumo (no
está en la suma).

## 9. Limpieza

`lab-claude.sh down`, `fakeapi.mjs` detenido y `/tmp/st-tmp/acp-claude-lab` borrado entero: el HOME
de laboratorio (con la copia del login y todos los transcripts de las sondas, cuyos `sessionId`
estaban en `sessions.txt`), el laboratorio del runner (sus agentes, base y transcripts) y los
runtimes instalados; también los directorios de tareas de fondo que Claude Code dejó en
`/tmp/claude-1000/-tmp-st-tmp-acp-claude-lab*`. Nada quedó en `~/.claude/projects` del contenedor ni
procesos con el HOME del laboratorio. Quedan, sin borrar por estar fuera del directorio de la
prueba, sockets vacíos en `/tmp/cc-socks/` de procesos de Claude Code ya terminados.

## 10. Credencial por variable de entorno (`CLAUDE_CODE_OAUTH_TOKEN`)

Pedido de @architect #9412 para su análisis #877 (pedido de la persona #9410). **Solo valores
inventados**, cada uno con una marca (`LABFAKE871ENV` en la variable, `LABFAKE871FILE` en un
`~/.claude/.credentials.json` también ficticio) para buscarla en toda salida; HOME sin ningún login
real; ningún token generado ni pedido. Contra la API simulada (`fakeapi.mjs`, que registra solo qué
marca trajo cada pedido) y, para la variable sola, contra la API real (un valor inventado se
rechaza). Escenario `compat.mjs envtoken` (casos `none`, `env`, `file`, `both`, `env-realapi`,
`env-tool`, `meta-tool`).

| Pregunta | 0.108.0 | 0.119.0 | Diferencia | Evidencia |
| --- | --- | --- | --- | --- |
| ¿Cambian los `authMethods` / `terminal-auth` del `initialize`? | No: `claude-ai-login` y `console-login`, mismos comandos | No | Ninguna | `envtoken` [L] |
| `session/new` con la variable inválida | ok (no valida la credencial) | ok | Ninguna | [L] |
| `session/prompt` con la variable inválida | -32000 «Authentication required», `data: {}`, en ~1,8 s (API falsa 401) o ~2,5 s (API real) | Igual (~1,6 s / ~2,4 s) | Ninguna | [L] |
| ¿Se distingue de «no hay login»? | **No en el error**: sin login también es -32000 con `data: {}` (en ~0,1 s). Solo difiere la notificación `auth/status_update` («Claude subscription · OAuth token», `authenticated`, contra `unauthenticated`), que el runner ignora | Igual | Ninguna | [L] |
| ¿El texto del error o alguna salida incluye el valor? | No: ninguna marca en stdout ni stderr del adaptador, ni en los transcripts, ni en `.claude.json` | Igual | Ninguna | [L] (búsqueda de la marca en toda salida y en todo archivo del HOME) |
| ¿Crea o toca `~/.claude/.credentials.json`? | Solo la variable: no lo crea. Archivo solo (ficticio): Claude Code lo **reescribe**, vacía `accessToken` y `expiresAt`, sin mandar ningún pedido con ese token a la API simulada | Igual | Ninguna | [L] |
| ¿Qué gana si están los dos? | **La variable**: todos los pedidos llevaron la marca de la variable; el archivo quedó intacto | Igual | Ninguna | [L] (registro de la API simulada) |
| ¿Llega por sesión (`_meta.claudeCode.options.env`, el camino de `ST_TOKEN`)? | Sí: los pedidos la llevan y el turno corre | Sí | Ninguna | `meta-tool` [L] |
| ¿La ve el shell de herramientas (proceso hijo)? | **No en su entorno**: `CLAUDE_CODE_OAUTH_TOKEN` ausente y ninguna variable con la marca (Claude Code la quita; `ST_TOKEN`, por el mismo camino, sí llega). **Pero sí puede leerla** de `/proc/<pid>/environ` de sus procesos padre, que son del mismo usuario: 2 procesos legibles con la variable en el entorno del adaptador (adaptador + Claude Code) y 1 si va por sesión | Igual | Ninguna | `env-tool`, `meta-tool` [L]: un turno guionado por la API simulada (una llamada a Bash que imprime solo presencia y conteos), sin modelo y sin credencial real |

**Cómo lo vería nuestro runner** [C] (`acp-runtime/runner.mjs`, `backend/src/acp/agents.ts`):

- El runner **no detecta el login por el archivo**: «necesita iniciar sesión» sale solo del -32000
  del adaptador (`AUTH_REQUIRED`, `runner.mjs` `run()`), que pone el mensaje en pendiente, emite
  `auth: required` (de ahí `authRequired` del backend y «Conectar cuenta» en la UI) y arranca la
  espera creciente de #854. El archivo solo se vigila por `mtime` (`CREDENTIALS`,
  `credentialsMtime`) para reiniciar el adaptador apenas cambia.
- Así que con la variable presente y **válida** el runner no diría «necesita iniciar sesión» aunque
  no haya archivo. Con la variable **inválida o vencida** diría «necesita iniciar sesión» igual que
  sin login, y **«Conectar cuenta» no lo arreglaría**: el login por terminal escribe el archivo, la
  variable le gana, y el reinicio por `mtime` volvería a fallar (cada vuelta, un turno del usuario
  más en el transcript, como en #854).
- Hoy la variable no puede llegar al adaptador: el backend lanza el runner con una lista fija de
  variables (`ensureRunner` en `agents.ts`) y el runner pasa al adaptador su propio entorno menos
  `ST_TOKEN`. Los dos caminos que funcionan son agregarla a esa lista (llega al adaptador y a
  Claude Code) o al entorno de cada sesión (`sessionEnv` del runner, solo Claude Code); el segundo
  deja un proceso menos donde leerla.
- Exposición: con la variable, un comando del agente no la tiene en su entorno, pero la puede leer
  en `/proc`. Con el archivo de hoy la puede leer directamente en `~/.claude/.credentials.json`. Es
  la misma clase de exposición, no una peor.

### 10.1 Los cinco casos de #9413 (`autenticacion-persistente.md` §10, compartido #1145)

Escenario `compat.mjs envtoken2` (más `envtoken` de arriba). La variable es una cadena inventada con
forma de token (`sk-ant-oat01-FAKE…`). `ST_TOKEN` y `GH_TOKEN` también son inventados y van por
sesión, como el runner pasa `ST_TOKEN`. El «modelo» es el turno guionado de la API simulada.

| Caso | 0.108.0 | 0.119.0 | Diferencia | Evidencia |
| --- | --- | --- | --- | --- |
| 1. Variable ficticia, sin archivo: `session/new` / primer prompt | ok / -32000 `data: {}` (API real y API simulada 401) | Igual | Ninguna | `envtoken` [L] |
| 1. `claude auth status --json` (el binario del SDK de cada versión) | `loggedIn: true`, `authMethod: "oauth_token"`, `loginExpiresAt: null`, exit 0: **no valida el valor**. Sin variable: `loggedIn: false`, `authMethod: "none"`, exit 1. El valor no sale en la salida | Igual (+ `consoleProfileSignInFirst` sin variable) | Ninguna | [L] |
| 1. Qué hace el runner | El -32000 lo pone en la espera de login (#854) y en «Conectar cuenta», igual que sin login (ver arriba) | Igual | Ninguna | [C] |
| 2. Variable ficticia + archivo de login **válido** (la copia de laboratorio) | **Gana la variable**: los 35 pedidos a la API simulada llevaron la variable, ninguno el login guardado; el archivo quedó intacto | Igual | Ninguna | `envtoken2` `validfile+env` [L] |
| 3. Dónde queda la cadena | En ninguna parte: no está en stdout ni stderr del adaptador, ni en `~/.claude/projects` (transcripts), ni en `~/.claude.json`, ni en ningún archivo del HOME | Igual | Ninguna | [L]. La salida del runner y `m-<id>.ndjson` se arman solo con esas dos salidas del adaptador (stdout = las actualizaciones ACP; stderr = heredado al log del runner), así que tampoco: [L] por equivalencia, sin correr el runner |
| 4. Comando del agente sin `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` | `CLAUDE_CODE_OAUTH_TOKEN` **ausente**; `ST_TOKEN`, `GH_TOKEN` y `PATH` presentes | Igual | Ninguna | `envtoken2` `scrub-unset` [L] |
| 4. Con `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` | **No arranca**: `session/new` -32603, «Claude Code could not start: bubblewrap is required for subprocess env scrubbing and isolation…» | Igual | Ninguna | `envtoken2` `scrub-1` [L]. Qué ve un comando con el aislamiento activo: **[NV]**: ni este contenedor ni la imagen de sesión (`session-image/Dockerfile`) traen bubblewrap, y acá tampoco hay espacios de nombres de usuario (`unshare -U` → EPERM) |
| 5. `/proc/<pid>/environ` leído desde el shell del agente | Legible con la variable en **dos** procesos: el CLI (`claude`) y el adaptador (`node`); con la variable por sesión, solo el CLI (`meta-tool`) | Igual | Ninguna | `envtoken2`, `envtoken` [L] |

Pendiente de un experimento con credencial real (decisión de la persona en #877): duración y
renovación del token de larga duración, y su comportamiento con la cuota y el 403 (§4.2–4.3).
Pendiente de una imagen con bubblewrap: el aislamiento de `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`.
