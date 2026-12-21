# Claude ACP 0.108.0 → 0.119.0: qué cambia y qué nos toca

Tarea #870 (épica #869). Investigación: no cambia código ni producción. Fecha: 2026-12-21.

Cada afirmación lleva su origen:

- **[N]** leído en las notas de versión oficiales o en la descripción del PR que citan.
- **[C]** verificado en código: `dist/` publicado de 0.108.0 (el instalado en `/opt/st-acp`) frente al de
  0.119.0 (tarball de npm), y `acp-runtime/runner.mjs` de `main` (d069249).
- **[L]** probado en laboratorio por @qa (#871, `lab-claude-acp.md`, PR #1270), con el escenario entre
  paréntesis. Agregado en la revisión del 2026-12-21 tras ese laboratorio.
- **[H]** hipótesis: se deduce, nadie lo ejecutó. Va a la lista de pruebas de @qa (§7).

La primera versión de este documento no se probó contra un adaptador en marcha. El laboratorio #871 lo
hizo después y **corrigió una afirmación** (§4.4): donde difieren, vale el laboratorio.

## 1. Resumen

- **No encontré ninguna incompatibilidad dura** en los puntos de contacto del runner: todos siguen
  presentes en 0.119.0 con el mismo nombre y forma [C] (§3).
- **Tres cambios de comportamiento nos alcanzan, los tres en caminos de error** (§4), confirmados en
  laboratorio [L]: un archivo de ajustes inválido ahora impide abrir la sesión; un 403 deja de ser «falta
  login»; la cuota agotada llega con código propio y hora de reposición. El cambio de la narración entre
  herramientas (0.119.0) **no** es uno de ellos: sin diferencia observada en nuestro uso (§4.4).
- **Dos riesgos del informe del 20-dic quedan descartados** [C]: el rechazo del «segundo escritor»
  (0.116.0) solo se aplica a un cliente que lo pide, y el cambio de «steer» (0.117.0) es de un método que
  el runner no usa. `[st-check]` no cambia por eso.
- **La actualización no apaga las sugerencias de prompt** (Etapa 7, O2): para el adaptador somos un
  cliente AIR y las sigue pidiendo [C]. O2 sigue siendo una línea nuestra.
- **ACP v2: no migrar.** Sigue en «Preview, no congelado» y no tiene `asyncTasks`, de lo que depende la
  regla «un mensaje no termina con trabajo de fondo abierto» (§6).
- **Lo más valioso que trae** está en el CLI que arrastra (Claude Code 2.1.326 → 2.1.353): arreglos de
  reanudación y de compactación en sesiones SDK, que es exactamente como lo usamos (§5).

Recomendación: la de [`estrategia-actualizacion.md`](./estrategia-actualizacion.md) (#875), que ya
incorpora el laboratorio.

## 2. Versiones y dependencias

Reconfirmado con `npm view` el 2026-12-21 [C]:

| | En producción | Última estable |
|---|---|---|
| `@agentclientprotocol/claude-agent-acp` | 0.108.0 (2026-11-17) | **0.119.0** (2026-12-21 14:36 UTC) |
| `@anthropic-ai/claude-agent-sdk` | 0.3.326 | 0.3.353 |
| Claude Code que trae el SDK | 2.1.326 | 2.1.353 |
| `@agentclientprotocol/sdk` | 2.7.0 | 2.15.0 |
| `zod`, `diff`, Node | 4.6.7, 9.0.0, ≥ 22 | sin cambio |

- 0.119.0 salió hoy; la anterior es 0.118.1 (16-dic). El informe del 20-dic decía 0.118.1 y SDK de ACP
  «2.8.x» en producción: es 2.7.0 [C].
- Son 17 versiones estables en 34 días, y entre cada una hay varias `preview`. La etiqueta `latest` de
  npm apunta siempre a una estable [C].
- El runner no usa el SDK de ACP (habla JSON-RPC directo), así que su salto 2.7 → 2.15 no nos toca [C].
- 0.119.0 declara `minimumClaudeCodeVersion: 2.1.327` [C]. Solo importa a quien fija
  `CLAUDE_CODE_EXECUTABLE`; nosotros no lo fijamos (grep sin resultados en `backend/src`, `acp-runtime`,
  `session-image`) y usamos el CLI que trae el SDK [C].
- El `claude` de la terminal es otro binario (imagen: 2.1.314 fijado; en mi contenedor hoy 2.1.328) y
  comparte `~/.claude` con el del adaptador. Con la actualización la distancia entre ambos pasa de 2 a 25
  versiones [C]; no encontré en el changelog un cambio de formato que lo rompa, pero no lo probé [H].
- Disco: el binario linux-x64 del SDK baja de 371 MB a 324 MB [C]. Lado a lado son ≈ 400 MB más en el
  directorio de runtimes del host, una sola vez.

## 3. Puntos de contacto del runner: todos siguen [C]

| Qué usa el runner (`runner.mjs`) | 0.119.0 |
|---|---|
| `initialize` con `protocolVersion: 1` (:593) | Sirve v1 a quien pide 1 (`v1/acp-agent.js:563`) |
| Capacidad AIR `asyncTasks` (:602–606) | Se sigue anunciando (`v1/acp-agent.js:619`) |
| `async_task_spawned` / `async_task_state_update`, tipo `turn` (:410–422) | Mismos nombres y campos (`async-tasks.js`) |
| Señal de compactación: `_meta.jetbrains.air.contextCompaction` y título «Compact conversation» (:409, :425) | Ambos iguales (`tool-calls/reporters/compaction.js:3`) |
| Entorno por sesión `_meta.claudeCode.options.env` (:827) | Se sigue aplicando en new y resume (`v1/acp-agent.js:8391`) |
| `systemPrompt` en `session/new` y `session/resume` (:816) | Igual |
| `session/set_mode` → `bypassPermissions` (:848) | Igual; `permissions/modes.js` solo agrega una constante |
| `session/set_config_option` con `model` y `effort` (:882, :950) | Mismos ids. Cambia el orden de la lista y 0.119.0 quita la opción `agent`; `ultracode` ya estaba en 0.108.0 y `fast` no apareció con Haiku [L: `model`, p1]. El runner busca por id |
| `elicitation/create` en modo `form` (:572) | Igual; agrega una clave `_meta` que no leemos |
| `-32000` falta login (:1174) y `-32002` sesión perdida (:1181) | Siguen existiendo |
| `terminal-auth` en `authMethods` (:607) | `auth-methods.js` sin diferencias |
| `usage` y `_meta.quota.{token_count, model_usage}` (:1202) | Misma forma (`session-usage.js`) |
| Compactación en reposo | `idle-compaction.js` sin diferencias en el adaptador |

Que estén no prueba que se comporten igual. El laboratorio midió después lo que importaba [L]:

- `session/close` sigue terminando lo que la sesión dejó en segundo plano (`closekills`).
- Un proceso con `st keep` sobrevive con la sesión abierta y en reposo, unos 25 s medidos, y retiene el
  slot (R5). El cambio del CLI 2.1.333 no lo afectó.
- Un segundo `session/prompt` a mitad de turno espera sin interrumpir, igual en las dos versiones
  (`midturn`).
- Dos escritores de una sesión siguen permitidos si el cliente no declara `sessionWriterGuard`, y el
  turno del segundo se pierde del historial en las dos versiones (`writer`, `guardafter`).
- Pedidos de sesión cruzados: 0.108.0 dejó un proceso de Claude Code vivo y 0.119.0 ninguno, en una sola
  corrida (`orphans`).

Sigue sin medir: el prompt del sistema ignorado en un resume [H].

## 4. Cambios de comportamiento que nos alcanzan

### 4.1 Un archivo de ajustes inválido impide abrir la sesión (0.114.0, #1719) — incompatible

- Antes: Claude Code salteaba en silencio un `settings.json` con error y la sesión abría sin esos
  ajustes. Ahora `session/new` y `session/resume` fallan con `-32603` y el texto «Claude Code skipped the
  invalid settings file …» [N][C: `startup-failure.js:59`]. Confirmado [L: `settings`, `settingsresume`,
  R10]: el error trae `data.settingsErrors`, y pasa igual con un JSON válido de esquema incorrecto
  (`permissions: "nada"`) y con el archivo del usuario o el del proyecto. Corregido el archivo, vuelve a
  andar.
- Efecto acá [C en el runner]: `openSession` lanza, y el bucle marca **`failed` cada mensaje que reclama**
  (`runner.mjs:1438–1450`), uno tras otro, hasta que alguien arregle el archivo. No hay espera ni se
  devuelve a la cola.
- Es probable, no teórico: los agentes editan su propio `~/.claude/settings.json`, y la Etapa 7 (O1–O5)
  propone justamente cambios ahí.
- Propuesta para #875: antes de adoptar la versión, que el runner trate ese error como trata la falta de
  login (devolver el mensaje y esperar a que el archivo cambie), y validar los ajustes de cada agente
  antes del cambio. Es una decisión de alcance, no la tomo acá.

### 4.2 Un 403 ya no es «falta login» (0.117.1, #1818) — corrección, con efecto nuevo

- Antes: 401 y 403 daban `-32000`. Ahora un 403 que no sea de un token revocado da un error interno
  (`-32603`, `errorKind: authentication_failed`) para un cliente sin la extensión `sessionFailure`, como
  nosotros [N][C: `session-failure-extension.js:419`].
- Efecto [C en el runner]: deja el camino de `-32000` (devolver + espera de login, `:1174`) y entra en
  `abandon` (`:1194`): el mensaje queda `uncertain` y sale un informe de recuperación, que también falla
  si el 403 sigue. Confirmado [L: `apierrors`, R11]: el informe queda `uncertain` también, y la ficha del
  agente queda con `authRequired: false`, así que no se ofrece «Conectar cuenta».
- Es más correcto (no manda a loguearse por algo que el login no arregla) y saca casos del problema de
  #854 (copias del mismo mensaje en el transcript). El costo es un `uncertain` por mensaje mientras dure
  el 403. Contra `api.anthropic.com` directo un 403 es raro.

### 4.3 Cuota agotada: código propio y hora de reposición — capacidad nueva

- En 0.108.0 un turno rechazado por límite de uso termina en `-32603` genérico. En 0.119.0 termina en
  **`-32003`** con `data.resetsAt` (cuándo puede pasar un reintento; nombra la ventana que se repone
  última, #1821) [C: `quota-status.js:232`; no existe en el `dist` de 0.108.0]. Confirmado [L:
  `apierrors` con login]: `data` trae además `poolId` y `meterId`, y antes del error llega un
  `quota/status_update` con los medidores, que el runner ignora sin contestar.
- Efecto hoy [C en el runner]: ninguno, los dos caen en `abandon` → `uncertain` + informe, por cada
  mensaje en cola mientras no haya cuota.
- Lo que permite: que el runner reconozca `-32003`, deje de reclamar hasta `resetsAt` y lo muestre («sin
  cuota hasta las 18:00»). Es el mismo patrón que `authWait.mjs`. Un límite puede cortar un turno a
  mitad, así que el mensaje en curso seguiría siendo `uncertain`; lo que se evita es quemar la cola.
- También nuevo: `quota/status` y `quota/status_update`, el uso del plan por ventana (5 horas, semanal,
  por modelo) [C: `v1/acp-agent.js:590, 9531`]. Sirve para las métricas de consumo de la Etapa 7.

### 4.4 Narración entre herramientas (0.119.0, #1885): sin diferencia observada — corregido

**Corrección.** La primera versión daba esto como un cuarto cambio de comportamiento. El laboratorio lo
contradice [L: `narration`]: con 0.108.0 la prosa entre herramientas **ya llega** como
`agent_message_chunk`, con cero caracteres de pensamiento, igual que con 0.119.0, con `claude-opus-5-5`,
`claude-fable-5-2` y `claude-haiku-5-5`.

- Lo que dicen las notas [N][C: `sdk-to-acp.js:227`]: un bloque de «narración» que antes salía como
  `agent_thought_chunk` ahora sale como `agent_message_chunk`. Es cierto para ese tipo de bloque; en
  nuestros turnos no apareció.
- El runner entrega el último segmento con texto (`:435–438`, `:453`), que en las dos versiones fue el
  cierre del turno [L].
- No se pudo forzar un turno sin texto tras la última herramienta: los tres modelos cierran con texto.
  Si pasara, las dos versiones entregarían la última frase de narración [L]. No es una diferencia entre
  versiones.

### 4.5 Menores

- **Modelo y effort informados = los que corren** (0.117.1 #1816, 0.118.1 #1832, 0.117.0 #1767) [N]. El
  runner informa lo que el adaptador dice (`applyModel`, `applyEffort`): con esto el informe es más fiel.
  `applyEffort` se saltea el cambio cuando el nivel actual ya es el pedido (`:948`): ahora compara contra
  el nivel real, no contra el del archivo de ajustes.
- **Pedidos de sesión en orden** (0.118.1 #1860) [N]: `session/close`, `load` y `resume` de una misma
  sesión pasan por una cola en el adaptador para todo cliente, y ya no queda un proceso de Claude Code
  huérfano si se cruzan. Nuestros slots cierran y reanudan seguido: corrección útil.
- **Modo de permisos que informa Claude Code** (0.114.0 #1737, #1740) [N]: si los ajustes impiden
  `bypassPermissions`, el adaptador ahora lo dice con una actualización de modo. El runner no la lee;
  responde «permitir» a lo que pregunte (`:566`).
- **`askWhenAutoModeCannotCheck`** (0.117.0 #1814) [N]: solo en modo `auto`. Si algún día un agente pasa
  a `auto`, hay que apagarlo (`false`), porque el runner aprueba solo.

## 5. Nota por nota

Clasificación: **útil** (corrección que nos sirve), **incompatible**, **nueva** (capacidad), **—** (no nos
toca: solo v2, solo AIR con capacidades que no declaramos, Windows, gateways, proveedores, interfaz de
otro cliente). Todo es [N] salvo donde dice [C].

| Versión | Cambio | Clase | Efecto acá |
|---|---|---|---|
| 0.108.1 | Cierra una llamada a herramienta de servidor cuya respuesta Claude Code abandonó (#1604) | útil | Antes el turno v1 fallaba con `incomplete_tool_call`; solo fuera de la API de Anthropic |
| | Rechaza sesión con proveedor incompatible; arranca sin un servidor MCP-sobre-ACP que no abre; `-32602` para sesiones de subagente; fin de turno para clientes RFD; SDK ACP 2.8.0 | — | No usamos proveedores, MCP por ACP ni la forma RFD |
| 0.109.0 | Sugerencias como `prompt_suggestions_update`; la opción del SDK se enciende solo para AIR o para quien la pide (#1660) | — | **Somos AIR** (mandamos `_meta.jetbrains.air`): siguen encendidas [C: `air-extension.js:143`]. O2 sigue pendiente |
| | Orden de opciones: model, effort, fast, ultracode, mode, agent; Fast en categoría `speed` | — | El runner busca por id [C] |
| | Ajustes de la sesión por stdin (#1669) | — | Solo con el CLI incluido, que es nuestro caso; sin efecto visible |
| | Cursores y `idempotencyKey` en v2; SDK 0.3.328 | — | Solo v2 |
| 0.109.1 | Títulos legibles de llamadas MCP | útil | Mejor texto en la actividad en vivo |
| | Suscripción inutilizable = sin autenticar (#1678) | — | Solo con `--hide-claude-auth` |
| | Subagentes al recargar; ruta de proveedor; `session/options`; selector de agentes; SDK 0.3.330, ACP 2.9.1 | — | |
| 0.110.0 | Niveles de effort de cada modelo en su opción (`_meta…reasoningEfforts`) | nueva | El adaptador da los niveles por modelo sin cambiar de modelo [C: `air-extension.js`]. Hoy el backend los aprende de a uno |
| 0.110.1 | Cierre de huecos de v2; finales de línea en terminal v2 | — | Solo v2 |
| 0.111.0 | Arranca sin los servidores MCP que Claude Code rechaza (#1708) | — | Solo con ajustes administrados |
| | Mensajes de error en texto plano (#1709) | — | Trece mensajes `-32602`; el runner decide por código, no por texto [C] |
| | Sesión y llamada en pedidos MCP por ACP; SDK 0.3.331 | — | |
| 0.112.0 | Rebobinar la sesión al editar un mensaje; suelta un pedido MCP que Claude Code abandonó | — | |
| 0.113.0 | `/plugin` en sesiones ACP; Remote Control | — | |
| | Mantiene la llamada cuya tarea entra tarde al conjunto vivo (#1639) | — | El cambio está en el núcleo v2 (`v2/tasks`) |
| 0.114.0 | **No abre sesión si hay un archivo de ajustes inválido (#1719)** | **incompatible** | §4.1 |
| | Sigue y registra el modo de permisos que informa Claude Code (#1737, #1740) | útil | §4.5 |
| | Detener un turno autónomo mientras un prompt espera (#1727) | — | Es de `_session/async_task/stop`, que no llamamos |
| | Lectura de sesiones guardadas por cursor (#1729) | nueva | Base de `_session/read` (0.115.0) |
| | Ajustes administrados remotos; `CLAUDE_CODE_EXECUTABLE`; `/mcp reconnect`; SDK 0.3.333 | — | |
| 0.115.0 | `_session/read`: leer y seguir una sesión guardada, con subagentes a demanda | nueva | Leer un transcript sin abrir la sesión ni un segundo proceso. Sin uso definido hoy |
| | Conserva la historia anterior a una compactación cuyo padre falta (#1760) | útil | Solo en lecturas y replays; no usamos `session/load` |
| | `_providers/models`; rendimiento de lecturas | — | |
| 0.115.1 | Solo los prompts del cliente van marcados como escritos por una persona (#1785) | — | Los nuestros (`[st-msg]`, `[st-check]`, `[st-recovery]`) siguen marcados `human`: no cambia [N] |
| | Oculta comandos de Claude Code que no hacen nada por ACP; SDK 0.3.337 | — | |
| 0.116.0 | Rechaza un segundo escritor de una sesión tomada (#1759) | nueva (opcional) | **Solo para el cliente que declara `sessionWriterGuard`** [C: `v1/acp-agent.js:1054`]. No lo declaramos: sin efecto. Ver §6.2 |
| | Termina un subagente de fondo en su notificación | — | Solo en replays |
| | Informa cierre de sesión si la lectura tras un logout vence (#1788); ACP 2.13.2 | — | No llamamos `logout` |
| 0.117.0 | «Steer» en el próximo límite de herramienta, sin interrumpir (#1809) | — | Es `_session/steering` en v1 y un prompt en sesión ocupada en v2 [C: `v1/acp-agent.js:2082`]. El runner no manda prompts con uno abierto. `[st-check]` no cambia |
| | Avisa de una clave de API rechazada mientras reintenta (#1800) | — | Usamos login de suscripción |
| | Respeta `ANTHROPIC_MODEL` de `settings.env`; publica el título renombrado; plan por etiqueta | útil | §4.5 |
| | Pregunta por lo que el modo auto no puede comprobar (#1814) | — | §4.5 |
| | Índice de sesiones AIR; modelos de gateway; arreglos v1 de skills, ReportFindings, marketplaces; SDK 0.3.341, ACP 2.14.0 | — | |
| 0.117.1 | **Un 403 es un pedido rechazado, no un cierre de sesión (#1818)** | útil, con efecto | §4.2 |
| | Nombra la ventana que se repone última en un error de cuota (#1821) | nueva | §4.3 |
| | Muestra el effort que corre (#1816) | útil | §4.5 |
| | Rechaza `/clear`; quita «limpiar contexto» del plan; modo del fork | — | Ningún mensaje nuestro empieza con `/` (lleva encabezado) |
| 0.118.0 | Informa cuándo se repone una cuota rechazada (#1828) | — | El campo va en el registro `sessionFailure`, que no pedimos. El `resetsAt` que sí recibimos es el de `-32003` (§4.3) |
| | Informa cada ventana que midió un `rate_limit_event` (#1839); avisos de cuota frescos primero | nueva | Alimenta `quota/status` (§4.3) |
| | `session/rewind` en v1 y v2 | nueva | Sin uso definido |
| | Saltea hooks y arranque de MCP en las sondas de descubrimiento (#1836) | útil | Menos trabajo al abrir |
| | Forks, tareas de subagentes en su plan, Windows; SDK 0.3.347 | — | |
| 0.118.1 | **Sin proceso de Claude Code huérfano cuando se cruzan pedidos de sesión (#1860)** | útil | §4.5 |
| | Muestra el modelo que corre en una sesión nueva (#1832) | útil | §4.5 |
| | Bloques de código en errores; texto anterior de un Write | — | |
| 0.119.0 | Narración entre herramientas como parte de la respuesta (#1885) | — | Sin diferencia observada en nuestro uso [L: `narration`]; §4.4 |
| | Declara la versión mínima de Claude Code (#1884) | — | §2 |
| | Listas de sesiones por `cwd`; comandos auxiliares en `session/options`; SDK 0.3.353 | — | |

### Lo que arrastra el CLI (Claude Code 2.1.327 → 2.1.353)

Son 2.879 entradas en 24 versiones. **No las leí una por una**: filtré por sesiones SDK/headless,
reanudación, tareas de fondo, compactación, login, límites de uso y cambios marcados «breaking», y
descarté lo de VS Code, escritorio, nube, Windows y el «self-hosted runner». Lo que queda y nos toca [N]:

| CLI | Cambio | Por qué importa acá |
|---|---|---|
| 2.1.352 | Sesiones SDK ya no pierden la conversación anterior al reanudar (p. ej. tras el informe de una tarea de fondo) | Cada cambio de conversación de un slot es un `session/resume` |
| 2.1.352 | Transcripts de sesiones largas ya no crecen gigabytes por compactación | Disco del workspace y tiempo de reanudación |
| 2.1.353 | La compactación en reposo ya no se repite tras cada pausa liberando casi nada, en sesiones con muchas herramientas o instrucciones grandes | Nuestro perfil exacto; cada compactación reenvía `[st-contexto]` |
| 2.1.332 | La compactación en reposo ya no se saltea para suscriptores bajo su límite semanal | Puede haber **más** compactaciones en reposo que hoy [H] |
| 2.1.349 | Tras un corte a mitad de respuesta, a Claude se le dice que el comando pudo haber corrido | Complementa `[st-recovery]` |
| 2.1.339 | El primer mensaje tras una pausa o un resume ya no se manda (y cuenta) dos veces a veces | Consumo; Etapa 7 |
| 2.1.336 | Una herramienta terminada ya no vuelve a correr con transcripts de más de 5 MB | Efectos duplicados |
| 2.1.346 | Comandos con `timeout` de más de 10 min ya no se cortan antes en el SDK; «Prompt is too long» tras cambiar un `CLAUDE.md` grande | Builds largos; reapertura por instrucciones |
| 2.1.335 | Un resume ya no muestra «Background shell command didn't finish» por un Monitor que había terminado | Es el aviso que el runner espera tras reanudar (`STARTUP_WINDOW_MS`) |
| 2.1.333 | **Cambio:** las sesiones SDK terminan comandos de fondo, monitores y despertadores cuando el host se fue y no corre ningún subagente (`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` lo evita) | Toca `st keep`: comprobar que un proceso declarado sobrevive horas con la sesión abierta y en reposo [H] |
| 2.1.348 | **Cambio:** `MEMORY.md` ya no se presenta como instrucciones a seguir al pie de la letra | Los agentes con memoria propia pueden pesarla menos [H] |
| 2.1.341 | **Cambio (despliegue gradual):** `claude -p` se detiene antes de continuar la sesión de otra cuenta | Solo nombra `-p`; si alcanza al SDK, un cambio de cuenta del dueño podría frenar reanudaciones [H] |
| 2.1.347 | **Breaking:** con `CLAUDE_CONFIG_DIR` dejan de cargarse las instrucciones de `~/.claude` | No lo usamos (enlaces simbólicos, `entrypoint.sh:292`) [C] |

No encontré en el filtro nada sobre el tamaño del contexto base ni sobre el vencimiento de la caché al
reanudar, los dos hallazgos de costo de la Etapa 7.

## 6. Relación con R45, la Etapa 7 y ACP v2

### 6.1 R45 (#564, #791, #854)

- **#564** (tema de la continuación) y **#791** (`st task show`): backend y CLI propios. Sin relación con
  el adaptador [C].
- **#854** (espera creciente antes de reintentar el login): depende de que la falta de login siga
  llegando como `-32000` antes de que corra el modelo. El código sigue [C], y el laboratorio lo probó con
  las dos versiones [L: `nologin`]: mismo `-32000`, y cada intento deja el turno del usuario en el
  transcript. La causa de fondo (el CLI guarda el turno del usuario antes de contestar «no hay login»,
  y cada reintento suma una copia) no aparece arreglada en ninguna nota [N]. §4.2 le quita los 403.
- **Orden:** R45 ya está en producción con 0.108.0, así que una regresión del adaptador se puede
  atribuir.

### 6.2 Etapa 7

| Hallazgo | Qué aporta la actualización |
|---|---|
| O2, sugerencias de prompt (+6 puntos de tokens) | Nada: siguen encendidas para nosotros [C]. `promptSuggestions: false` en el `_meta` sigue siendo el arreglo, y el adaptador lo respeta en las dos versiones [C: comentario en 0.108.0 `v1/acp-agent.js:7572`; #1660] |
| Contexto base ≈ 40 mil tokens | Desconocido: el CLI nuevo puede traer otras definiciones de herramientas. Volver a medir con las sondas de `experiments/e7-context/` [H] |
| 1 de cada 3 reanudaciones reescribe el contexto | Nada en las notas. Los arreglos de compactación en reposo (2.1.353, 2.1.332) pueden moverlo en cualquier dirección [H] |
| Modelo y effort por trabajo | 0.110.0 da los niveles por modelo sin cambiar de modelo; §4.5 hace fiel lo informado |
| Métricas de consumo | `quota/status` (§4.3): porcentaje del plan por ventana. `_meta.quota` conserva las claves [C], pero `model_usage` da unos 1,2 mil tokens menos por sesión nueva: 0.108.0 sumaba ahí el título de la sesión y 0.119.0 no [L: `usage`]. Las series de la Etapa 7 por `model_usage` van a mostrar ese escalón |

Capacidad opcional, sin recomendar todavía: declarar `sessionWriterGuard` haría que el adaptador rechace
(`-32600`, `thread_active_writer`) abrir una sesión que otro proceso de Claude Code tiene tomada. Hoy eso
lo evita solo la marca `slot` del archivo de sesión. El riesgo es el inverso: un `claude --resume` del
dueño en la terminal, o un proceso zombi, haría fallar mensajes. No vale sin una prueba [H].

### 6.3 ACP v1 frente a v2

Estado [C: README de 0.119.0]: v2 está en **Preview**, «not frozen yet, and this surface changes with
it». El adaptador sirve v1 a quien pide `protocolVersion: 1` y no hay aviso de retiro de v1.

| | v1 (hoy) | v2 |
|---|---|---|
| Tareas de fondo | `async_task_*` con tipo `turn`: el runner sabe cuándo el agente está realmente en reposo | No hay `asyncTasks`; el trabajo de fondo es una lista `background` en el estado de la sesión, con otro modelo [C: `v2/tasks.js`] |
| Errores estructurados y reintentos | `-32000`, `-32002`, `-32003` | Parecido; no sirve `sessionFailure` |
| Reintento sin duplicar | No hay | **`idempotencyKey`**: un prompt reenviado con la misma clave se inserta una vez |
| Cursores, fork, rewind | Con capacidad declarada | Nativos |
| MCP por stdio | Ruta relativa aceptada | Exige ruta absoluta |

- **Beneficio concreto de v2:** uno solo, `idempotencyKey`. Atacaría de raíz las copias de #854.
- **Costo:** reescribir la detección de reposo del runner (estimo unas 300 líneas alrededor de `live`,
  `blockingTasks`, `checkIdle`, `judgeInterrupted`) sobre una superficie que el propio adaptador declara
  inestable, y volver a verificar cierre, reanudación y recuperación.
- **Conclusión: no migrar.** Reevaluar cuando v2 se congele o cuando el adaptador anuncie el retiro de
  v1. Mientras tanto, `CLAUDE_AGENT_ACP_PROTOCOL=v1` en el entorno del adaptador fijaría v1 de forma
  explícita; hoy no hace falta porque pedimos 1.

## 7. Puntos a probar (#871)

Contra 0.119.0 instalado lado a lado, en un agente de laboratorio, con 0.108.0 como referencia.

**Estado tras el laboratorio #871** (`lab-claude-acp.md`, PR #1270): probados **1–10, 13–16, 19 y 21**;
sin probar **11, 12, 17, 18 y 20**. Del 4, falta la lectura de los ajustes de producción (pedido a
operación); del 15 y el 16, se probaron con una API simulada.

**Bloqueantes: si alguno falla, no se actualiza sin arreglarlo.**

1. `initialize` anuncia `asyncTasks`; un comando en segundo plano produce `async_task_spawned` y su
   estado final; el mensaje no cierra mientras corre.
2. `session/close` y `session/resume` siguen terminando lo que la sesión dejó corriendo, y un proceso
   con `st keep` sobrevive con la sesión abierta y en reposo durante horas (CLI 2.1.333).
3. La credencial de la sesión (`ST_TOKEN`, `ST_WORK`, `ST_PORT_BASE`) llega al entorno de las
   herramientas en una sesión nueva **y** en una reanudada.
4. `settings.json` inválido (JSON roto, y clave con tipo incorrecto): qué error llega y qué hace el
   runner con la cola (§4.1). Y que los ajustes actuales de cada agente abren sesión.
5. Sin login: sigue llegando `-32000` antes de que corra el modelo, y la espera de R45 funciona. Contar
   las copias del mensaje en el transcript.
6. Compactación: llega la señal (`contextCompaction` o el título) y el siguiente prompt lleva
   `[st-contexto]`. Medir cada cuánto compacta en reposo frente a 0.108.0.
7. Respuesta final de un turno que termina (a) con texto tras la última herramienta y (b) sin texto
   final: qué texto se entrega (§4.4), con Opus 5.5 y Fable 5.2.
8. Recuperación: matar el adaptador a mitad de turno; el informe `[st-recovery]` cierra el turno
   huérfano y el mensaje queda `uncertain` una sola vez.
9. `[st-check]` con una tarea de fondo abierta pasados los 10 minutos (acortar `BG_CHECK_MS`): se
   responde dentro del mismo mensaje.

**De comportamiento: comparar con 0.108.0.**

10. Cambio de modelo y de effort entre mensajes; lo informado coincide con lo que corre; niveles por
    modelo en `_meta…reasoningEfforts`.
11. Prompt del sistema en un resume: ¿sigue ignorándose el que se manda? (Decide si `protocolBlock`
    sigue haciendo falta.)
12. Cambio de `~/.claude/CLAUDE.md` con la sesión cerrada: el texto nuevo llega una vez al reanudar.
13. Pregunta a la persona (`elicitation/create`): llega, se responde, se retira al cancelar.
14. Dos slots sobre sesiones distintas cerrando y reanudando a la vez: no quedan procesos `claude`
    huérfanos (#1860).
15. Cuota agotada, si se puede provocar sin costo: llega `-32003` con `resetsAt`. Si no se puede, queda
    como no verificado.
16. 403 simulado (endpoint local): llega `-32603` y no `-32000`.

**De costo: Etapa 7.**

17. Contexto base de una sesión nueva (sondas de `experiments/e7-context/`) frente a ≈ 40 mil tokens.
18. `promptSuggestions: false` en el `_meta`: ¿desaparece la llamada lateral? (Pendiente de O2, vale
    para las dos versiones.)
19. `usage` y `_meta.quota` por turno con la misma forma; `quota/status` responde.
20. Convivencia: el `claude` de la terminal (2.1.314–2.1.328) y el del adaptador (2.1.353) sobre el
    mismo `~/.claude`: login, ajustes y reanudar desde la terminal una sesión del agente.

**De vuelta atrás.**

21. Reanudación cruzada: una sesión creada con 0.108.0 se reanuda con 0.119.0 (el camino del cambio) y
    una sesión que ya corrió con 0.119.0 se reanuda con 0.108.0 (el camino del rollback: el CLI 2.1.326
    leyendo un transcript escrito por el 2.1.353). Sin esto, volver atrás no está probado.

## 8. Fuentes

- Notas de versión, las 17 de v0.108.1 a v0.119.0: <https://github.com/agentclientprotocol/claude-agent-acp/releases>
- Descripción de 32 PR del adaptador (los citados arriba, con `gh pr view`).
- Código: `/opt/st-acp/claude-acp-0.108.0/…/dist` frente al tarball de npm de 0.119.0; 92 archivos
  difieren y hay 28 `.js` nuevos. Solo se compararon los puntos de §3 y §4, no el diff completo.
- Changelog de Claude Code: <https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md>, 2.1.327 a
  2.1.353, por filtro.
- Punto de partida: informe del 2026-12-20, §7 (`st shared get 1131`).
