# Autenticación persistente de Claude Code: token de un año frente al login renovable

Tarea #877 (épica #869), pedido de la persona #9410. Investigación: no se generó ningún token, no se tocó
ninguna sesión productiva y no se usó ninguna credencial en un experimento. Fecha: 2026-12-21.

Origen de cada afirmación:

- **[D]** documentado: texto oficial de Anthropic, citado en inglés tal cual, con su enlace en §11.
- **[C]** verificado en código: adaptador 0.108.0 y 0.119.0, `acp-runtime/runner.mjs`, backend, imagen.
- **[M]** medido: en los registros que ya existen de mi propio agente (`@architect`), sin valores secretos.
- **[L]** probado en laboratorio por @qa con valores ficticios (`lab-claude-acp.md` §10, PR #1270).
  Agregado en la revisión del 2026-12-21; corrigió dos afirmaciones de §7 y §8.
- **[H]** hipótesis: nadie lo ejecutó. Nada se probó con una credencial real; ese experimento es §10.

## 1. Recomendación

**No adoptar el token de un año ahora. Arreglar lo que falla de verdad, que es más chico: el login actual
vence a fecha fija y nadie avisa antes.**

1. **Avisar antes del vencimiento.** Claude Code ya dice cuándo termina el login guardado
   (`claude auth status --json` → `loginExpiresAt`, sin exponer ningún secreto) [D][M]. Que Shared Terminal
   lo muestre por agente («el login de @qa vence en 4 días») y lo lleve a Pendientes cuando falten pocos
   días. Renovar es el «Conectar cuenta» que ya existe. Con eso el corte deja de ser una sorpresa.
2. **Dejar R45 (#854) como red:** si igual vence, la espera creciente evita las cientos de copias del
   mensaje.
3. **El token de un año queda como alternativa de reserva**, solo si después de (1) el login mensual
   sigue molestando, solo tras #763, y como decisión tuya sobre las condiciones de uso (§3). Sus
   condiciones mínimas están en §8.

Por qué no el token ahora:

- **Cambia un trámite mensual por un secreto de un año** que el propio agente puede leer, que hoy quedaría
  en claro en la base y en los respaldos, y cuya revocación individual no está documentada.
- **Pierde funciones** que el login actual tiene: los conectores de claude.ai [D] y, probablemente, la
  lectura de uso del plan [H].
- **Rompe el camino de recuperación actual:** con la variable puesta, loguearse desde «Conectar cuenta» no
  arregla nada, porque la variable gana [D][C].
- **Lo medido no lo justifica:** un solo corte en 32 días, a los 30 días del primer inicio [M].

Lo que pido que decidas: (a) si aprobás el alcance del aviso de vencimiento (cambio chico de runner,
backend e interfaz; va como tarea aparte, no lo asigno sin tu visto bueno); (b) si querés igual el
experimento autenticado con el token, cuyo procedimiento está en §10.

## 2. Qué falla hoy de verdad

- El login guardado **tiene fecha de fin y usarlo no la corre** [D]: «Before the earlier date, sign in
  again in the browser with `/login` or `claude auth login`. Using Claude Code doesn't extend the login.»
  Hay dos fechas («Sign-in ends: between … and …»), y Claude Code avisa desde la primera.
- En mi contenedor [M]: el archivo de credenciales guarda un token de acceso que dura unas 4 horas y se
  renueva solo, y un token de renovación con vencimiento propio. `loginExpiresAt` dice 2027-01-16, 27 días
  después del último login (2026-12-20).
- En 32 días de registros de mi runner (desde 2026-11-19, 3 slots) hay **un solo episodio** de «falta
  login»: del 2026-12-19 17:28 al 2026-12-20 03:17 UTC, unas 10 horas, que empezó **30 días** después del
  primer inicio y terminó cuando alguien se logueó [M]. Durante ese episodio el mensaje #9160 se devolvió
  a la cola 532 veces: es el caso que arregla #854.
- Coincide con un vencimiento a fecha fija, no con una falla de renovación. Es una muestra de un agente:
  los demás no los medí (sus registros están en sus contenedores) [H].
- La persistencia **no** es el problema: `~/.claude` es un enlace al workspace
  (`.st/claude-state`), así que el login sobrevive a reiniciar y recrear el contenedor [C:
  `session-image/entrypoint.sh`, `docs/SECURITY.md` «Claude CLI state at rest»].

Conclusión: el costo real es **un login por agente cada ~27–30 días**, y hoy se descubre cuando ya cortó.

## 3. Qué es el token de un año y qué dicen las condiciones

Texto oficial [D]:

- «For CI pipelines, scripts, or other environments where interactive browser login isn't available,
  generate a one-year OAuth token with `claude setup-token`».
- «It does not save the token anywhere; copy it and set it as the `CLAUDE_CODE_OAUTH_TOKEN` environment
  variable wherever you want to authenticate».
- «This token authenticates with your Claude subscription and requires a Pro, Max, Ultra, Team, or
  Enterprise plan. It can't establish Remote Control sessions or fetch claude.ai connectors. MCP servers
  you configure locally still work.»
- «Bare mode does not read `CLAUDE_CODE_OAUTH_TOKEN`.»
- Precedencia, de mayor a menor: proveedor de nube, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`,
  `apiKeyHelper`, **`CLAUDE_CODE_OAUTH_TOKEN` (5)**, perfiles de Anthropic, **login de `/login` (7)**.
- «If you run `/login` while the variable is set, Claude Code switches the current session to the new
  login. To keep that login in new sessions, remove the variable».

No está dicho en la documentación [D, ausencia comprobada en la página]: qué permisos tiene el token, cómo
se revoca uno solo, si pueden convivir varios, ni qué pasa al cambiar de plan.

Condiciones de uso [D], página «Legal and compliance»:

- «OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and
  Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native
  Anthropic applications.»
- «Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code
  and the Agent SDK.»
- «Developers building products or services … including those using the Agent SDK, should use API key
  authentication … Anthropic does not permit third-party developers to offer Claude.ai login into their
  own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of
  their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or
  session tokens — sign-in to a Claude account must complete through Anthropic's own flow.»
- «Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own
  Claude subscription».
- Artículo de ayuda (30-oct-2026): «the Claude Agent SDK and `claude -p` still draw from your subscription
  limits».

Lectura, separando lo dicho de lo que no:

- **Dicho:** vos, con tu suscripción, podés loguearte en el binario sin modificar de Claude Code, y el
  Agent SDK con ese login consume tu plan. Eso es lo que hacemos hoy.
- **Dicho:** el token está pensado para donde «no hay login interactivo por navegador». Acá sí lo hay
  («Conectar cuenta»).
- **No dicho:** si un sistema personal autohospedado que guarda tu propio token y lo inyecta a varios
  agentes es «ordinary, individual usage». Ninguna página lo afirma ni lo niega. **Es tu decisión**, no una
  conclusión técnica.

## 4. Compatibilidad con el adaptador y el SDK

- El adaptador no interpreta la variable: la deja pasar al CLI. En 0.108.0 y en 0.119.0 solo aparece para
  vaciarla cuando hay un gateway y como parte de una clave de caché [C: `providers.js`,
  `context-window.js`]. El SDK la conoce [C: `sdk.d.ts`]. **Las dos versiones son compatibles por igual**;
  la actualización de #870 no cambia nada acá.
- Dos lugares posibles para inyectarla [C]: el entorno del proceso del adaptador (lo arma el backend en
  `ensureRunner`, `agents.ts:2736–2757`) o el entorno por sesión (`_meta.claudeCode.options.env`,
  `runner.mjs:827`). El adaptador consulta el estado de login con el entorno de la sesión incluido
  (`v1/acp-agent.js:1075`).
- Con un valor ficticio, las dos versiones se comportan igual [L: `envtoken`, `envtoken2`]: la variable
  gana sobre un login guardado válido (los 35 pedidos llevaron la variable y el archivo quedó intacto), y
  llega tanto por el entorno del adaptador como por sesión. Que una sesión corra con un token **real** no
  se ejecutó [H]; es el experimento de §10.

## 5. Qué pasa con cada pieza nuestra si la credencial llega por variable

| Pieza | Hoy (archivo) | Con la variable |
|---|---|---|
| «Conectar cuenta» (`terminal-auth`, `runner.mjs:602–610`) | Corre `claude auth login` en una terminal y escribe el archivo | Sigue escribiendo el archivo, pero **no tiene efecto**: la variable gana (precedencia 5 sobre 7) [D]. La persona se loguea y el agente sigue caído |
| Detección de login nuevo (`runner.mjs:107–113`, `:1365–1372`) | Solo durante la espera de login: mira la fecha de `.credentials.json` cada segundo y reinicia el adaptador al cambiar. Fuera de esa espera no vigila el archivo | Un token nuevo no toca ese archivo: el runner solo vuelve a probar por la espera creciente, hasta 60 minutos [C] |
| «Falta login» (`-32000`, `runner.mjs:1174`) | Devuelve el mensaje y espera | Un valor inválido da `-32000` con `data: {}`, exactamente igual que sin login, en las dos versiones [L: `envtoken`]: el runner no puede distinguirlos. `claude auth status` tampoco valida el valor (`loggedIn: true`, `loginExpiresAt: null`) [L]. Lo que hay que hacer ya no es loguearse, es cambiar un secreto y reiniciar los runners |
| Estado «necesita iniciar sesión» (`agents.ts:2685`) | Sale del último evento del runner | Igual; el texto de ayuda («iniciá sesión con `claude`») pasaría a ser falso |
| Espera creciente de R45 (#854, `authWait.mjs`) | Reduce las copias del mensaje | Sigue sirviendo; no depende del origen de la credencial [C] |
| #564 y #791 de R45 | Sin relación con el login | Sin relación [C] |
| El `claude` de la terminal | Usa el mismo archivo | Solo usa el token si la variable está en el entorno del contenedor; si está solo en el del adaptador, la terminal sigue con el archivo. Dos credenciales distintas en una misma sesión |
| Recuperación tras un corte (`recover`) | No depende de la credencial | Igual [C] |

## 6. Compatibilidad con el resto

| | Con el token |
|---|---|
| MCP configurados localmente | Funcionan [D] |
| Conectores de claude.ai | **No** [D]. Hoy los agentes los tienen disponibles (aparecen en mi sesión) |
| Skills | Las locales (`~/.claude/skills`) no dependen del login [C]. Las sincronizadas desde claude.ai, no verificado [H] |
| Modelos y razonamiento | No verificado. La lista de modelos depende del plan que el CLI detecta; con un token sin datos de perfil podría cambiar [H] |
| Uso del plan (`quota/status`, §4.3 de `claude-acp-actualizacion.md`) | Probablemente degradado: el adaptador documenta que la lectura de uso vuelve vacía «for a login without the profile scope» [C: PR #1839]. Qué permisos trae el token no está documentado [H] |
| Slots | Un mismo valor para todos los slots de un agente; sin conflicto esperado [H] |
| Procesos con `st keep` | No dependen de la credencial [C] |
| Remote Control | No [D]; no lo usamos |

## 7. Seguridad

Dónde vive hoy la credencial y quién la ve [C]:

- En `.st/claude-state/.credentials.json`, modo 600, del usuario con el que corre el agente. **El modelo
  ya puede leerla hoy** con un `cat`. No está cifrada y va en claro en cada respaldo del workspace; es un
  riesgo aceptado por decisión tuya del 2026-12-11 (`docs/SECURITY.md`, «Backups carry the tools'
  credentials»).
- Vale poco tiempo: el token de acceso unas 4 horas, el de renovación hasta la fecha de fin [M].

Qué cambia con el token de un año:

| Tema | Efecto |
|---|---|
| Vida | Un año, fija. Una copia filtrada sirve hasta entonces |
| Revocación | No documentada para un token suelto [D]. `/logout` «removes and revokes the credential this sign-in wrote» se refiere al login guardado. Si la única salida es cerrar sesión en la cuenta, cae también todo lo demás [H] |
| Visible para el agente | **No en el entorno de sus comandos:** Claude Code ya quita `CLAUDE_CODE_OAUTH_TOKEN` de ahí sin configurar nada, y `ST_TOKEN`, `GH_TOKEN` y `PATH` siguen llegando [L: `scrub-unset`]. **Sí por `/proc/<pid>/environ`**, legible por el mismo usuario: en dos procesos (adaptador y CLI) si va en el entorno del adaptador, en uno (el CLI) si va por sesión [L: `env-tool`, `meta-tool`]. Eso es lo medido con el cliente de laboratorio. En producción se suma el runner si el valor le llega por su entorno: runner, adaptador y CLI (tres) por `ensureRunner`; runner y CLI (dos) si el runner lo saca de su entorno antes de lanzar el adaptador, como hace con su propio `ST_TOKEN` [C: `runner.mjs:542`]. Queda en uno solo si el runner no lo recibe por entorno (ver §8) Es la misma clase de exposición que el archivo de hoy, no una peor |
| Otros agentes | Cada contenedor es de un agente. Si el token fuera un secreto de proyecto, **todos** los agentes del proyecto lo leerían con `st secret run`: descartado |
| Base de datos | Como variable de sesión quedaría **en claro** en `sessions.env_vars` y la API la devuelve (#763). Como entrada `secret` de la configuración se cifra, pero solo se puede definir al crear la sesión (#763) |
| Respaldos | En claro en el respaldo de la base mientras #763 no esté hecho |
| Logs y transcripts | La redacción de Shared Terminal tapa valores de secretos de proyecto conocidos, no patrones [C: `projectSecrets.ts`]: un token que un agente imprima no se taparía. Por sí solo el valor no aparece en ninguna parte: ni en la salida del adaptador, ni en los transcripts, ni en `~/.claude.json`, ni en ningún archivo del HOME [L: búsqueda de la marca] |
| Rotación | Generar otro, cambiar el secreto y reiniciar el adaptador de cada agente: «To replace an expired token, generate a new one and restart» [D, resumen de la página de variables] |
| Vencimiento | Corte de todos los agentes a la vez, el mismo día, dentro de un año. Peor que el corte escalonado de hoy si nadie lo agenda |
| Cambio de cuenta o de plan | No documentado [D]. Con el archivo, basta loguearse con la otra cuenta |

**Dependencia con #763:** es previa. Sin variables de sesión cifradas, editables después de crear la
sesión y que la API no devuelva, no hay dónde guardar este token de forma aceptable.

## 8. Si igual se adopta: condiciones mínimas

1. #763 terminado; el token como variable cifrada **de la sesión**, nunca secreto de proyecto.
2. Inyectado **por sesión** (el camino de `ST_TOKEN`, `_meta.claudeCode.options.env`), no en el entorno
   del adaptador ni en el del contenedor: llega igual y queda en un proceso menos [L: `meta-tool`].
   **Sin** `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`: con esa variable la sesión no abre (`-32603`, «bubblewrap
   is required») porque la imagen no trae bubblewrap [L: `scrub-1`], y no hace falta para sacar el token
   del entorno de los comandos. Solo tendría sentido si se agrega bubblewrap a la imagen y se vuelve a
   medir. Y el runner **no lo lleva en su propio entorno**: lo recibe como recibe hoy la credencial de
   cada sesión, en la respuesta del reclamo [C: `runner.mjs:823`, `msg.sessionToken`], o lo lee de un
   archivo, y lo pasa solo a la sesión. Así queda legible en un proceso, no en dos ni en tres.
3. El runner distingue el origen: con token, «falta login» pide rotar el secreto y no ofrece «Conectar
   cuenta».
4. Fecha de vencimiento registrada al cargarlo y aviso con un mes de margen (la misma pieza del aviso de
   §1).
5. Un token por agente si Anthropic permite varios a la vez; si no, uno solo y se asume la rotación
   simultánea [H].
6. Aceptar por escrito lo que se pierde (§6) y la lectura de las condiciones (§3).

## 9. Uso personal frente a multiusuario (Etapa 8.5)

- **Personal, hoy:** un dueño, su suscripción, sus contenedores. Todo lo anterior vale para este caso.
- **Multiusuario:** cambia de categoría. El texto oficial [D] dice que cada usuario final «must
  authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference
  provider credential», que quien ofrece el producto no puede «collect, store, or intermediate Claude.ai
  credentials or session tokens», y que correr Claude Code dentro de un producto «requires agreeing to our
  Commercial Terms of Service».
- Consecuencias: un token no se comparte entre usuarios; Shared Terminal no debería guardar el token de
  otro usuario como secreto suyo; cada usuario se loguea en su propia sesión por el flujo de Anthropic
  (lo que hace «Conectar cuenta»). El diseño actual, login por archivo dentro del contenedor de cada
  sesión, es el que encaja; el token centralizado no.
- No lo resuelvo acá: es una condición de diseño para la Etapa 8.5.

## 10. Pruebas

**Sin credenciales, para el laboratorio de @qa (#871), con un token ficticio** (`sk-ant-oat01-FAKE…`):

1. Variable ficticia y sin archivo: qué responde `session/new` y el primer prompt (¿`-32000`?), qué dice
   `claude auth status --json`, y qué hace el runner (espera creciente).
2. Variable ficticia **con** un archivo de login válido de laboratorio, si lo hay: cuál gana. Lo esperado
   es que falle por la variable.
3. Dónde aparece la cadena ficticia después: salida del runner, `m-<id>.ndjson`, `~/.claude/projects`,
   `~/.claude.json`, stderr del adaptador.
4. Entorno de un comando del agente con y sin `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` (necesita un modelo
   simulado local, como el que usan las pruebas del adaptador): ¿ve la variable?, ¿siguen llegando
   `ST_TOKEN`, `GH_TOKEN` y `PATH`?
5. `/proc/<pid>/environ` del adaptador y del CLI desde el shell del agente.

**Experimento autenticado, solo si lo autorizás.** Nada de esto pasa por el chat:

1. En tu máquina, fuera de Shared Terminal: `claude setup-token`, aprobás en el navegador y copiás el
   token a tu gestor de contraseñas.
2. Creás una sesión **nueva y descartable** con el token como entrada `secret` de su configuración
   (`CLAUDE_CODE_OAUTH_TOKEN`), que es lo único que hoy se guarda cifrado. No se usa ninguna sesión
   productiva.
3. En esa sesión, @qa corre sin ver el valor: abrir sesión, un turno, cambio de modelo y razonamiento, un
   conector de claude.ai, `quota/status`, y las pruebas 3 a 5 con el token real, informando solo sí/no.
4. Retiro: borrado definitivo de la sesión descartable; si existe una forma de revocar ese token, usarla,
   y si no, anotar la fecha en que vence. Comprobar que ningún respaldo nocturno la incluyó, o cuál.

## 11. Fuentes

- <https://code.claude.com/docs/en/authentication> (secciones «Credential management», «Check when a stored
  login ends», «Renew an expiring login», «Authentication precedence», «Generate a long-lived token»),
  leída completa el 2026-12-21. La página no tiene fecha.
- <https://code.claude.com/docs/en/legal-and-compliance>, leída completa.
- <https://code.claude.com/docs/en/env-vars>: las filas de `CLAUDE_CODE_OAUTH_*` las tengo por resumen, no
  textuales; `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` sí es textual.
- <https://code.claude.com/docs/en/agent-sdk/overview> y
  <https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan>.
- Código: adaptador 0.108.0 (`/opt/st-acp`) y 0.119.0 (npm); `acp-runtime/runner.mjs`, `authWait.mjs`;
  `backend/src/acp/agents.ts`, `projectSecrets.ts`; `session-image/entrypoint.sh`; `docs/SECURITY.md`.
- Medición: salida del runner de `@architect` desde 2026-11-19 y los metadatos (nombres de campo y fechas,
  ningún valor) de su archivo de credenciales y de `claude auth status --json`.
