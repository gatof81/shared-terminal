# Dependencias de Claude y arquitectura mínima para un segundo runtime

Tarea #874 (épica #869), frente D del pedido #9361, con sus §5, §7, §8 y §10. Propuesta de diseño: no
cambia código y nada de lo que describe está autorizado. Fecha: 2026-12-21.

Insumos: `sondas-runtimes.md` (#873, PR #1262), [`runtimes-alternativos.md`](./runtimes-alternativos.md)
(#872), `lab-claude-acp.md` (#871, PR #1270) y, de la Etapa 8, `lab-herramientas.md` (#928, PR #1275).

Origen de cada afirmación:

- **[C]** verificado en código de `main`, con archivo y línea.
- **[L]** probado en laboratorio: por @developer con la sonda sin credenciales (#873), o por @qa (#871).
- **[D]** documentado por terceros: documentación o código publicado del adaptador, leído y no ejecutado.
- **[H]** hipótesis o propuesta. Ningún turno real de Codex se ejecutó: no hay credencial.

## 1. Resumen

- **Shared Terminal depende de Claude en menos lugares de los que parece.** Mensajes, cola, slots,
  trabajos, tareas, esperas, conocimiento, secretos y el comando `st` no nombran a Claude en ninguna
  línea [C]. La dependencia está en el runner, en cuatro archivos del backend que leen `~/.claude`, en la
  imagen (qué directorio persiste) y en textos y una lista de modelos del frontend.
- **Un segundo runtime real (Codex) son unas 300 líneas en 10 a 12 archivos**, un release de backend y
  ningún servicio, tabla ni proceso nuevo [H, estimación]. La forma: una tabla chica por runtime dentro
  del runner, no una abstracción.
- **Hay un hueco duro: la credencial de `st` por sesión.** Codex solo acepta entorno por proceso [D]. La
  salida más simple es un adaptador por sesión abierta: el slot ya tiene una sola sesión a la vez, y se
  relanza el adaptador al cambiar de sesión (§4.1).
- **Gemini CLI no entra con esta arquitectura:** no tiene `resume`, ni tareas de fondo, ni preguntas, ni
  prompt de sistema por protocolo [L]. Y ya no admite planes de consumidor.
- **Nada de esto se puede decidir del todo sin un turno real de Codex.** La lista de lo que falta ver
  está en §9; necesita una credencial y por lo tanto tu aprobación.

## 2. Inventario de dependencias de Claude

Columnas: si hace falta de verdad, si hay equivalente estándar, y cómo se resuelve con otro runtime
(**config** = un valor en la tabla del runtime; **código** = una rama específica).

### 2.1 Runner (`acp-runtime/runner.mjs`) [C]

| Dependencia | Línea | ¿Necesaria? | ¿Estándar ACP? | Con Codex | Si falta |
|---|---|---|---|---|---|
| Extensión AIR `asyncTasks`; sin ella no arranca | 602–606 | Sí, donde haya trabajo de fondo | No: extensión de JetBrains que Claude y Codex comparten | Igual [L anunciada] | No se sabe cuándo terminó un mensaje. O se apaga el trabajo de fondo de forma explícita, o el runtime no sirve para ese rol |
| Tarea de tipo `turn` (el turno que el agente abre solo) | 357, 435 | Sí con Claude | No | Solo vi el tipo `shell` [D] | Un turno autónomo no se vería como tarea [H] |
| Entorno por sesión `_meta.claudeCode.options.env` | 822–827 | **Sí**: es la identidad de cada mensaje | No | **No existe** [D] | §4.1 |
| `systemPrompt` en modo `append` | 816 | Sí: el protocolo de `st` | Sí, capacidad de sesión | Sí; si agrega o reemplaza, sin verificar [D] | El protocolo iría como primer bloque del primer prompt; ya existe ese camino (`protocolBlock`, 623) |
| El prompt de sistema de un `resume` se ignora | 150–156 | Particularidad de Claude Code | — | Sin verificar | Ninguna: el runner ya reenvía el protocolo cuando cambia |
| Modo `bypassPermissions` | 848 | Sí: agentes sin confirmaciones | El método sí; el nombre del modo no | `agent-full-access` [L] | **config** |
| Respuesta automática a `session/request_permission` | 566–571 | Sí | Sí | Igual [H] | — |
| Preguntas por `elicitation/create` en modo `form` | 572, 490 | Para agentes que preguntan | Sí | Sí, asíncronas [D] | El agente no puede preguntar con tarjeta: se declara, no se oculta |
| Login: `terminal-auth` en `authMethods` | 602, 607–610 | Hace falta algún login | No: convención del adaptador de Claude | No lo anuncia [L] | **código** chico: el comando de login sale de la tabla |
| Detección de login nuevo por `~/.claude/.credentials.json` | 91, 107–113 | Conveniencia | No | `~/.codex/auth.json` [L] | **config**; sin ella rige la espera creciente |
| «Falta login» = `-32000`; sesión perdida = `-32002` | 81–87 | Sí | Sí, códigos de ACP | `-32000` y `-32002` [L] | — |
| Modelo por `set_config_option` `model` | 882 | Sí | Sí | Igual [L] | — |
| Razonamiento por `set_config_option` `effort` | 950 | Opcional | La categoría `thought_level` sí; el id no | `reasoning_effort` [L] | **config**; o buscar por categoría |
| Comparación de modelo `claude-<familia>-<n>-<m>` | 870–876 | No: defensa contra un id mal resuelto | — | No aplica | **código**: saltearla fuera de Claude |
| `ANTHROPIC_MODEL` en el log y como modelo de arranque | 1340 | No | — | Otra variable o ninguna | — |
| Señal de compactación (`contextCompaction` o el título) | 409, 425, 647 | Sí: reenvía `[st-contexto]` | Hay una estándar (`session.compaction`) que no usamos | La misma clave [D] | Sin señal, `[st-contexto]` solo va al abrir sesión |
| Compactación en reposo a los ~54 minutos | 643 (comentario) | Particularidad de Claude | — | Sin verificar | — |
| `session/close` y `resume` matan lo que la sesión dejó corriendo | 34–38 | El runner se apoya en eso para `st keep` | No está especificado | Sin verificar | Hay que medirlo antes de permitir `st keep` |
| Procesos de fondo como grupos bajo el adaptador | 703–708, 727 | Solo para cerrar un trabajo con tareas | No | Codex usa un solo proceso servidor para todo [L] | Revisar `closeWithTasks` [H] |
| `usage` y `_meta.quota` | 1202 | Para métricas | `usage` sí; `_meta.quota` no | La misma forma [D] | Métricas vacías, nada se rompe |
| Skills en `~/.claude/skills` | 189–190 | Para la skill `coordinar` | No | `~/.codex/skills` [L] | **config** |
| Instrucciones en `~/.claude/CLAUDE.md` y reapertura al cambiar | 169, 808–812 | Conveniencia | No | `AGENTS.md` [D] | **config** |
| Texto «log in with `claude`» | `authWait.mjs:15` | No | — | Otro texto | **config** |

`header.mjs` y `prune.mjs` no nombran a Claude [C].

### 2.2 Instalador, imagen y backend [C]

| Dónde | Dependencia | Con Codex |
|---|---|---|
| `acp-runtime/install.sh` | Instala un solo paquete y arma su punto de entrada | Un caso más: otro paquete y otra ruta de entrada. El directorio `codex-acp-<versión>/agent` cumple el mismo contrato |
| `session-image/entrypoint.sh` | Solo `~/.claude` y `~/.claude.json` persisten en el workspace | `~/.codex` se perdería al recrear el contenedor [L]. Ver §4.3 |
| `acp/agents.ts:82–83` | Runtime y modelo por defecto de Claude | El modelo por defecto pasa a depender del runtime |
| `acp/agents.ts:2754` | `ANTHROPIC_MODEL` en el entorno del runner | Inofensivo para Codex; falta decirle al runner qué runtime es (una variable más) |
| `acp/agentDisk.ts:37–38`, `agentSkills.ts:24–27`, `agentMemory.ts:27` | Leen y escriben instrucciones, skills y memoria bajo `~/.claude` | Instrucciones y skills: la ruta sale del runtime. Memoria: es de Claude Code; se oculta para otros |
| `bootstrap/agentSeed.ts` | Siembra `~/.claude/settings.json` y `CLAUDE.md` | Solo para Claude; Codex usa `~/.codex/config.toml` y `AGENTS.md` |
| `routes/acp.ts:1302` | Valida el modelo con una expresión genérica | Ya admite ids de otros proveedores |
| `acp/usage.ts` | Contadores de `usage` y `_meta.quota` | Misma forma [D] |
| `acp/projectSecrets.ts` | Redacta valores de secretos conocidos | No tapa una clave enmascarada. Ver §4.2 |

Sin dependencia de Claude [C]: `acp_agents.runtime` es texto libre; el reclamo, la cola, `waitReason`, los
trabajos y worktrees, las continuaciones, las esperas de GitHub, el conocimiento y los compartidos.

### 2.3 Frontend y `st` [C]

| Dónde | Dependencia | Con Codex |
|---|---|---|
| `frontend/src/acpModel.ts:11–15` | Lista fija de tres modelos de Claude | Lista por runtime |
| `acpSettings.ts:342–370` | Texto y comandos de «Conectar cuenta» (`claude auth login`) | Texto y comando por runtime |
| `agentInstructions.ts:50–51` | `CLAUDE.md` como nombre y ruta | Por runtime |
| `agentSkills.ts:190–191`, `agentMemoryView.ts` | Rutas `.claude/skills` y memoria | Por runtime; memoria oculta |
| `newSession.ts` | Semilla de `settings.json` y `CLAUDE.md` | Solo para Claude |
| `acp-runtime/bin/st` | **Ninguna.** Usa `ST_TOKEN`, `ST_WORK`, `ST_KEEP` del entorno | Funciona igual si esas variables llegan al shell del agente |

## 3. La solución más chica para Claude + Codex

**Un solo runner con una tabla por runtime.** Nada de clases, interfaces ni carga dinámica: un objeto con
una decena de valores, elegido por el nombre del runtime que el backend ya conoce.

Valores de la tabla [H]:

| Clave | Claude | Codex |
|---|---|---|
| Modo sin confirmaciones | `bypassPermissions` | `agent-full-access` |
| Id de la opción de razonamiento | `effort` | `reasoning_effort` |
| Entorno de la sesión | por `_meta` | por proceso |
| Archivo de credenciales que se vigila | `~/.claude/.credentials.json` | `~/.codex/auth.json` |
| Comando de login para la terminal | el que anuncia el adaptador | `codex login --device-auth` |
| Directorio de skills | `~/.claude/skills` | `~/.codex/skills` |
| Archivo de instrucciones | `~/.claude/CLAUDE.md` | `~/.codex/AGENTS.md` |
| Comparar el modelo confirmado | sí | no |
| Texto de «falta login» | el actual | uno propio |

Todo lo demás del runner queda compartido: reclamo, sesiones por clave, `asyncTasks`, `st keep`,
recuperación, `[st-check]`, `[st-contexto]`, preguntas, uso.

Cuántos cambios [H, estimación]:

| Archivo | Cambio | Líneas |
|---|---|---|
| `acp-runtime/runner.mjs` | La tabla; adaptador por sesión (§4.1); cinco usos que leen la tabla | ~120 |
| `acp-runtime/install.sh` | Caso `codex-acp` | ~10 |
| `backend/src/acp/agents.ts` | Nombre del runtime al runner; modelo por defecto por runtime | ~15 |
| `backend/src/acp/agentDisk.ts`, `agentSkills.ts`, `agentMemory.ts` | Rutas según el runtime | ~40 |
| `backend/src/acp/projectSecrets.ts` o donde se redacta | Patrón de clave enmascarada (§4.2) | ~10 |
| `frontend/src/acpModel.ts`, `acpSettings.ts`, `agentInstructions.ts`, `agentSkills.ts`, `agentMemoryView.ts` | Modelos y textos por runtime | ~80 |
| Pruebas y `docs/ACP_AGENTS.md` | Lo que corresponda a cada cambio | — |

Total: unas 300 líneas en 10 a 12 archivos, un release de backend, frontend aparte. Sin migración de
base, sin servicio nuevo, sin cambios en `st`.

Alternativas que descarto, y por qué:

- **Un runner por proveedor:** duplicaría las 1.400 líneas de ciclo de mensaje, recuperación y slots, que
  son las difíciles y las que no dependen del proveedor.
- **Capacidades negociadas en vez de tabla:** lo que difiere (nombre del modo, ruta de credenciales,
  comando de login) no se anuncia en `initialize`. Lo que sí se anuncia (`asyncTasks`, `resume`,
  `elicitation`) ya se comprueba ahí.
- **Una capa de adaptación propia entre el runner y el adaptador:** sería escribir un adaptador, que es
  justo lo que se quiere evitar.

## 4. Los huecos duros

### 4.1 Identidad por sesión cuando el entorno es por proceso

El problema [C]: cada sesión recibe su propia credencial (`ST_TOKEN` de trabajo o de conversación, más
`ST_WORK`, `ST_PORT_BASE`, `ST_KEEP`), y de ahí sale a qué mensaje se atribuye un `st send`. Con Claude va
por `_meta`. Codex ignora ese `_meta` [D].

Opciones:

| Opción | Evaluación |
|---|---|
| **A. Un adaptador por sesión abierta.** Al cambiar de sesión, el slot cierra la sesión, termina el adaptador y lanza otro con el entorno de la sesión nueva | **Recomendada.** Un slot ya tiene una sola sesión a la vez [C], y cambiar de sesión ya cierra y reanuda. Lo medido son 0,5 s desde el arranque hasta `initialize`, sin login [L]. El costo real de cambiar de sesión (arranque, login, `session/resume` y la sincronización del catálogo de plugins, unos 120 MB la primera vez) **no está medido** (§9). Un slot retenido por `st keep` no cambia de sesión, así que no pierde su proceso |
| B. `st` lee la credencial de un archivo según el directorio | Descartada: dos conversaciones comparten el checkout principal y serían indistinguibles. La atribución se degradaría en silencio |
| C. La credencial en el texto del prompt | Descartada: queda en el transcript y a la vista del modelo |
| D. Pedir al proyecto del adaptador un entorno por sesión | Vale como pedido aparte; no se puede depender de eso |

Cómo trata Codex el entorno de sus comandos [D: openai/codex, etiqueta `rust-v0.178.0`, la versión que
trae el adaptador, `codex-rs/config/src/shell_environment_policy.rs:135–136`; lo cubre la prueba
`test_core_inherit_defaults_keep_sensitive_vars`]:

- Por defecto **hereda todo** el entorno (`inherit = all`) y **no aplica** las exclusiones de nombres con
  `KEY`, `TOKEN` o `SECRET` (`ignore_default_excludes = true`).
- Entonces `ST_TOKEN` llega al shell del agente sin configurar nada. Solo falta confirmarlo en el turno
  real. Codex agrega además `CODEX_THREAD_ID`.
- Para Claude no cambia nada: sigue con `_meta` y un adaptador por slot.

**El mismo comportamiento expone la credencial del proveedor.** Detectado en la revisión de @developer
(#1026):

- Si la credencial de OpenAI va en el entorno del adaptador (`OPENAI_API_KEY`, `CODEX_API_KEY`), el
  agente la lee con un `env`. Con Claude no pasa: Claude Code quita su token del entorno de los comandos
  (`lab-claude-acp.md` §10).
- Mitigaciones, y su límite:
  - `[shell_environment_policy]` con `exclude` en la configuración que pone el runner (`CODEX_CONFIG`):
    saca la variable del shell, pero sigue legible en `/proc/<pid>/environ` del adaptador y de Codex.
  - Credencial por `authenticate`, que la guarda en `~/.codex/auth.json` (modo 600): no está en ningún
    entorno, pero el agente puede leer el archivo.
- **Ninguna la oculta del todo.** Es la misma clase de exposición que `~/.claude/.credentials.json` hoy:
  un riesgo que se acepta a la vista, no un problema resuelto.
- El caso principal es el segundo: la persona eligió el plan de ChatGPT, así que lo que queda en
  `auth.json` es el token renovable de su cuenta (§4.3). Con plan no hay clave en el entorno.

### 4.2 La clave que Codex devuelve enmascarada

Medido [L]: con una clave inválida, el error del proveedor llega como texto del agente con la clave
parcialmente tapada (`sk-probe*********0000`): se ven el comienzo y el final.

Efecto [C]: ese texto se guarda como respuesta del mensaje. La redacción actual compara contra valores
completos de secretos conocidos, de 8 caracteres o más; una forma enmascarada no coincide con ninguno.

Propuesta [H]: un patrón más en la redacción del backend, que es el único lugar por donde pasa todo
texto de agente antes de guardarse: prefijo de clave, tres o más asteriscos, sufijo. Es agnóstico del
proveedor y no afecta a Claude. Con login de ChatGPT en vez de clave de API el caso no se da, pero la
redacción no debe depender de eso.

### 4.3 Persistencia de `~/.codex`

Todo el estado de Codex vive en `~/.codex` (credencial, sesiones, varias bases SQLite) [L], que hoy no
persiste. Dos caminos:

- Enlace al workspace en `entrypoint.sh`, como `~/.claude`. Es un cambio de imagen: reconstrucción por
  el camino controlado y tu GO.
- `CODEX_HOME` apuntando al workspace, puesto por el runner en el entorno del adaptador. Sin tocar la
  imagen. Que el adaptador y el CLI lo respeten no está verificado [H]. El `codex` de la terminal
  necesitaría la misma variable.

La credencial termina en ese directorio, sea cual sea el camino [L]:

- Con clave de API, `authenticate` la escribe **en claro** en `~/.codex/auth.json` (modo 600) sin
  validarla. Un secreto del proyecto dejaría así de estar solo en el almacén cifrado: quedaría en el HOME
  del agente, legible por él y dentro del respaldo del workspace.
- Con el plan de ChatGPT, que es lo que eligió la persona, `auth.json` lleva el token renovable de la
  cuenta. Es la misma clase de exposición que el login de Claude de hoy (`docs/SECURITY.md`, «Backups
  carry the tools' credentials»), y hay que aceptarla igual de explícitamente.

Además [L]: Codex baja al arrancar un catálogo de plugins de unos 120 MB aunque no haya login. Hay que
ver si se puede apagar antes de multiplicarlo por agente.

## 5. Matriz de capacidades

Clasificación del pedido: **V** soportada y verificada · **D** soportada según documentación ·
**A** implementable con una adaptación sencilla · **O** opcional según el tipo de agente ·
**X** incompatible hoy · **NV** no verificada. «Origen» dice de quién es el requisito.

| Capacidad | Origen | Claude | Codex | Gemini CLI | OpenCode |
|---|---|---|---|---|---|
| Sesión nueva, prompt, cancelar, cerrar | Estándar ACP | V | V sin turno real | V sin turno real | D |
| Reanudar sin repetir la historia | Estándar ACP (opcional) | V | V sin turno real | **X** | D |
| Identidad por sesión | **Shared Terminal** | V | A (§4.1) | A (§4.1) | A (§4.1) |
| Saber cuándo terminó el trabajo de fondo | **Shared Terminal**, hoy por extensión AIR | V | D | **X** | **X** |
| Procesos persistentes (`st keep`) | **Shared Terminal** | V | NV | X | NV |
| Prompt de sistema agregado | Estándar ACP (opcional) | V | D | A (primer mensaje) | A (primer mensaje) |
| Modo sin confirmaciones | Estándar ACP; el nombre es de cada uno | V | V | V | D |
| Preguntas a la persona | Estándar ACP | V | D | X | D |
| Modelo por configuración | Estándar ACP | V | V | A (otro método) | D |
| Razonamiento | Estándar ACP (categoría) | V | V | X | NV |
| Señal de compactación | Extensión AIR; hay una estándar | V | D | NV | D (la estándar) |
| Tokens por turno | `usage` estándar; `_meta.quota` extensión | V | D | D | NV |
| Cuota con hora de reposición | Estándar ACP reciente | V desde 0.119.0 | D | NV | NV |
| Login desde la terminal | Convención del adaptador | V | A | A | D |
| Skills | Del runtime | V | D | D (extensiones) | NV |
| MCP | Estándar ACP | V | D | D | NV |
| Recuperación tras un corte | **Shared Terminal** | V | NV | NV | NV |
| Uso con plan de consumidor | Condiciones del proveedor | Sí | Sí, con dudas | **No** | Según proveedor |

No confundir: `asyncTasks`, el entorno por `_meta` y `terminal-auth` son la forma en que lo resolvimos con
Claude. El requisito del producto es el de la columna «Origen»: identidad, saber cuándo terminó, poder
loguearse.

## 6. Capacidades por tipo de agente

Lo que cada rol necesita de verdad, sin armar un sistema de perfiles:

| Rol | Trabajo de fondo y `st keep` | Worktrees | Preguntas | Reanudar | Runtime reducido posible |
|---|---|---|---|---|---|
| Developer | Sí: servidores, builds largos | Sí | Sí | Sí | No |
| QA | Sí: suites, navegador | Sí | Sí | Sí | No |
| Architect | A veces | Sí, para documentos | Sí | Sí | Con trabajo de fondo apagado |
| Designer | A veces: vista previa | Sí | Sí | Sí | Con trabajo de fondo apagado |
| Researcher, especialistas que no programan, sesiones sin repositorio | No | No | Sí | Sí | Sí |
| Personal Manager | No | No | Sí | Sí | Sí |

Regla propuesta: **una capacidad que falta se apaga a la vista, nunca se simula.** Para un runtime sin
`asyncTasks` eso significa arrancar al agente con el trabajo de fondo deshabilitado en el propio runtime y
decirlo en su ficha, no dejar que lance algo que el runner no ve. Con Claude existe el interruptor
(`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`) [D: changelog]; con otros hay que comprobarlo.

Lo que no se degrada, y quién lo garantiza:

| Garantía | Dónde vive hoy | ¿Depende del runtime? |
|---|---|---|
| Identidad y atribución de mensajes | Credencial por sesión firmada por el backend | Solo en cómo llega al shell (§4.1). Sin eso, el runtime se descarta |
| Seguridad de credenciales | Secretos cifrados, redacción | Sí. Codex hereda todo el entorno al shell (§4.1), guarda su credencial en un archivo que el agente puede leer (§4.3) y devuelve la clave enmascarada en errores (§4.2). Queda al nivel del login de Claude de hoy, no mejor |
| Aislamiento | Contenedor por sesión, worktree por trabajo | No |
| Integridad de resultados | Nunca reenviar; `uncertain` ante la duda | No: es del runner y el backend |
| Exclusividad de sesiones | Marca `slot` en el archivo de sesión | No |
| Recuperación de interrupciones | `judgeInterrupted` y `recover` | Necesita `resume`: sin él, el runtime se descarta para trabajo con efectos |
| Finalización efectiva | `asyncTasks` | Sí. Sin él: trabajo de fondo apagado o runtime descartado |
| Control de permisos | Modo sin confirmaciones dentro del contenedor | El modo existe en los cuatro; lo que restringe de verdad es el backend |
| Aprobaciones humanas | Tareas, alcance, preguntas en el backend | No. Sin `elicitation` el agente no pregunta con tarjeta, pero las aprobaciones del tablero siguen |

Con esa tabla: **Gemini CLI se descarta** (sin `resume`, sin trabajo de fondo visible). **OpenCode** solo
serviría para roles sin trabajo de fondo. **Codex** es candidato para cualquier rol, pendiente de §9.

## 7. Equipos mixtos

Lo que ya es agnóstico [C]: un agente le habla a otro por `st send`, y el receptor ve un mensaje con
encabezado, no un proveedor. Tareas, conocimiento, compartidos, esperas y presupuestos viven en el
backend. Un Developer con Codex y un Architect con Claude no necesitan saber nada el uno del otro.

Lo que no se sabe y solo un piloto responde [H]:

- **Cumplimiento del protocolo de `st`.** Son unas 1.500 palabras afinadas y medidas solo con Claude: la
  primera línea en lenguaje llano, no esperar respuestas, declarar esperas, notas de tarea. Otro modelo
  puede interpretarlas distinto.
- **La skill `coordinar`**: si Codex la descubre y la usa igual.
- **Revisión cruzada**: puede ser una ventaja real (un revisor que no comparte los sesgos del autor), y es
  lo primero que mediría.
- **Presupuestos y esperas**: cuentan mensajes y tareas, no tokens, así que funcionan igual. Las métricas
  de tokens no son comparables entre proveedores; se compara con la metodología de la Etapa 7 (calidad,
  correcciones, intervenciones humanas).
- **Costo**: con clave de API, un agente que relee mucho contexto paga cada lectura.

No propongo selección automática de proveedor ni cambio dinámico de modelo.

## 8. Lo mínimo para el agente liviano del Manager

La Etapa 8 ya midió y diseñó esto (`lab-herramientas.md`, #928); acá solo va lo que toca al runtime.

- **Capacidades mínimas de runtime:** sesión nueva, reanudar y cerrar; identidad por sesión; prompt de
  sistema o primer mensaje; preguntas a la persona; modelo configurable. **No necesita** trabajo de
  fondo, `st keep`, worktrees ni repositorio.
- **Con Claude ya se puede** [L, Etapa 8]: herramientas negadas por `_meta` desaparecen también para el
  modelo, y el contexto base baja de unos 28 mil a unos 6 mil tokens.
- **Garantías que van en el backend, sea cual sea el proveedor:** qué puede hacer la credencial de ese
  agente (qué proyectos lee, a quién delega), no qué herramientas tiene. La Etapa 8 lo dice igual: lo que
  `st` puede hacer con ese `ST_TOKEN` lo puede hacer cualquier proceso que lo tenga.
- **El Manager no depende de esta iniciativa.** Sale con Claude. Si más adelante se quiere con otro
  runtime, la tabla de §3 es la misma, con el trabajo de fondo apagado.
- **Punto de contacto entre las dos etapas:** la Etapa 8 propone un perfil por agente que el runner
  traduce en `_meta`. Es la misma tabla de §3 vista desde otro lado. Conviene que sea **una sola
  estructura** en el runner, con dos entradas: el runtime y el perfil del agente. Lo anoto en la
  especificación de 8B (#932) para no construirla dos veces.

## 9. Lo que no se puede afirmar sin un turno real de Codex

De la lista de @developer (`sondas-runtimes.md`), lo que decide esta arquitectura:

1. Que el shell del agente recibe `ST_TOKEN` cuando va en el entorno del proceso. Por defecto Codex no
   lo filtra [D: §4.1]; falta verlo.
2. Qué notificaciones llegan con un comando que queda corriendo, y si los turnos que el agente abre solo
   aparecen como tarea.
3. Si llegan actualizaciones después de la respuesta del prompt: cuándo terminó de verdad.
4. Si `session/close` y `resume` terminan lo que la sesión dejó corriendo.
5. Persistencia de contexto al reanudar en otro proceso, y recuperación tras matar el adaptador.
6. Si el `systemPrompt` se agrega o reemplaza, y si el protocolo de `st` se cumple.
7. Si se descubren las skills y si `elicitation/create` llega.
8. Forma real de `usage` y `_meta.quota`, y la compactación.
9. Costo real de cambiar de sesión con un adaptador por sesión: arranque, login, `session/resume` y la
   sincronización del catálogo de plugins.
10. Permisos: que `agent-full-access` no mande `session/request_permission`, y cómo se comporta el
    aislamiento propio de Codex (Landlock y seccomp) dentro del contenedor.
11. Cancelación: `session/cancel` a mitad de un comando largo, `stopReason: cancelled` y qué queda vivo.

Qué hace falta para verlo: una credencial de OpenAI. @developer recomendaba una clave de API con tope de
gasto; la persona eligió usar su plan de ChatGPT, y la sonda con turno real es la tarea #999. Las
condiciones de uso de esa opción están en `runtimes-alternativos.md` §4: OpenAI recomienda clave de API
para automatizar y no dice si un plan de consumidor cubre el uso desatendido. Esa lectura ya es una
decisión tomada por la persona, no una conclusión de este documento.

## 10. Plan de incorporación de Codex, condicionado

| Paso | Qué | Condición |
|---|---|---|
| 1 | Sonda con turno real de los once puntos de §9, en laboratorio (#999) | El login de ChatGPT en el laboratorio, hecho por la persona |
| 2 | Decisión: seguir o descartar | Los puntos 1 a 5 de §9 dan bien. Si la identidad o la finalización no se sostienen, se descarta |
| 3 | Implementar §3 y §4 detrás del nombre del runtime; Claude no cambia de camino | Tu aprobación del alcance; release de backend |
| 4 | Piloto: un agente nuevo con Codex en rol de revisor, sin `st keep`, en un proyecto real | Runtime instalado al lado; credencial definitiva y sus condiciones aceptadas |
| 5 | Comparar con la línea de la Etapa 7 y decidir si se amplía | Dos semanas o unos 100 mensajes |

Orden respecto de lo demás: después de migrar Claude a 0.119.0 (`estrategia-actualizacion.md`). No
conviene mover el runner por dos motivos a la vez.

## 11. Decisiones que quedan para la persona

1. La credencial para la sonda con turno real: la persona eligió el plan de ChatGPT (la sonda es #999).
   Queda por acordar el procedimiento de login en el laboratorio y cómo se retira después.
2. Si la sonda da bien: ¿aprobás como alcance los cambios de §3 y §4?
3. `~/.codex`: ¿cambio de imagen, o probar primero `CODEX_HOME` sin tocarla?
4. ¿Confirmás que Gemini CLI queda fuera y OpenCode en espera?
