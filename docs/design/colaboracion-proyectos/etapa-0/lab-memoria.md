# Colaboración entre proyectos · Etapa 0 · E0·2 — Laboratorio de memoria y contexto

Laboratorio de `@qa` para la tarea #1687 (épica #1685). Responde a §4.2 del pedido de la persona: cuando un
mismo especialista trabaja para varios productos, **qué se separa de verdad y qué no**. Base de diseño:
propuesta CX·3 v3.1 §7 (PR #1544), CX·2 §2c y §7.2 (PR #1542) y CX·1 §5 (`inv-tecnica.md`). Los ejemplos
usan nombres genéricos («Producto A», «Producto B») y solo datos inventados (`MARCADOR-…`).

No cambia código, configuración ni producción. Scripts y pasos para repetirlo:
[`experiments/cx-e0-mem/`](../../../../experiments/cx-e0-mem/README.md).

## 0. Resumen

1. **Lo único que hoy separa el contexto del modelo es la sesión por tema.** Una garantía del runner:
   cada conversación tiene su archivo de sesión. Lo que se dijo en el tema de A no llega a ningún pedido
   del tema de B, tampoco después de reiniciar el adaptador (S2, S4). El tema de A recupera su historial
   al reanudar (S3), también desde otro directorio (S5). Hay dos excepciones de diseño: los mensajes sin
   tema comparten una sola sesión, y los mensajes de un trabajo comparten la del trabajo.
2. **La memoria nativa sigue a la raíz del repo, no al directorio.** `clientes/producto-a/`,
   `clientes/producto-b/` y un worktree cargan **la misma** memoria que el repo (D1–D4). Solo cambia en un
   repo anidado o en un directorio que no es git (D5–D7). En producción, el cwd de toda conversación es el
   checkout principal (y el de un trabajo, su worktree del mismo repo). Por eso la convención
   `clientes/<proyecto>/` de P §7 **no da memoria por producto**. El [S] de P §7 queda resuelto en
   negativo.
3. **La memoria se puede fijar por sesión.** Es el mismo mecanismo que el runner ya usa con el Manager
   (`autoMemoryDirectory` en las opciones de la sesión). Lo que se fija ahí le gana a un
   `.claude/settings.json` del directorio (P1, P5). Separa **lo que se carga**, pero no **lo que se puede
   escribir**: una sesión fijada a la memoria de A escribió en la del repo con un solo comando, y la sesión
   siguiente lo cargó (P6, P7).
4. **Lo profesional común ya es común, por construcción.** Instrucciones del agente, skills propias, MCP
   de alcance usuario y conectores de la cuenta aparecen en todas las sesiones y en todos los directorios
   (D1–D7). Es lo que la persona quiere compartir. El MCP de alcance «local» se guarda por raíz de repo, no
   por subdirectorio (D0), así que tampoco da herramientas por producto dentro de un workspace.
5. **Dentro de un agente no hay ninguna separación técnica.** Mientras corría una sesión de A, una de B
   leyó el transcript de A, el `/tmp` de A, un archivo de credencial ficticia en `HOME`, los archivos de
   trabajo de A y **el entorno de los procesos vivos de A**: su `ST_TOKEN` y una variable secreta ficticia
   (R1). La causa es que todos corren con el mismo usuario: `hidepid` no cambiaría nada, porque solo
   oculta los procesos de otros usuarios. En el entorno propio de B no estaba el token de A: la separación
   del entorno vale por proceso, no por agente. **Ese token no es solo un dato:** con él, B actúa ante el
   backend como el mensaje que esté corriendo en la sesión de A, y eso hoy alcanza para esquivar
   `chain-outside-project` (R2, §5 punto 4).
6. **El conocimiento automático del proyecto ya está acotado, pero no por origen.** El `[st-contexto]`
   ofrece solo títulos, solo de entradas que **verificó la persona** y solo con una tarea (K1). Una entrada
   que un agente registró trabajando para A no se ofrece sola mientras la persona no la verifique. Una que
   sí verificó se le puede ofrecer a una tarea de B, si los títulos comparten dos palabras.
7. **Viabilidad de «una identidad, contexto por producto»** (§4):
   - Hoy existe la identidad común y el contexto del modelo por tema.
   - Con configuración se logra apagar la memoria nativa (P6, P7), y nada más por producto.
   - Con un cambio chico en el runner, sin cambiar la arquitectura, se logra memoria cargada por producto.
     Separa lo que se carga, no lo que se escribe (P6, P7).
   - Credenciales, herramientas e aislamiento de archivos y de ejecución por producto piden otro
     contenedor. Hoy eso es un agente por producto.

## 1. Método

- **Qué corre.** El adaptador de producción, `claude-agent-acp` 0.108.0 (con Claude Code 2.1.326), recibe
  los mismos `initialize`, `session/new`, `session/resume` y `set_mode` que manda el runner
  (`experiments/acp-claude-lab/acp.mjs`). Corre con un HOME de laboratorio **sin login** y contra una API
  de Anthropic simulada (`capapi.mjs`) que guarda el cuerpo de cada pedido.
- **Qué prueba.** El cuerpo guardado es exactamente lo que el modelo recibiría. «El marcador está en el
  pedido» quiere decir que entra en el contexto automático. «No está» quiere decir que esa vía no lo
  carga. Lo prueba el pedido mismo, no lo que contestaría un modelo. Cada pedido se atribuye a su sesión
  por el `session_id` que Claude Code pone en `metadata`.
- **Qué alcanza una sesión.** Se le guiona un comando de Bash desde la API simulada (escenario R). Corre
  como correría el del agente: la herramienta Bash de esa sesión, en modo `bypassPermissions` como en
  producción. La salida vuelve en el pedido siguiente.
- **Qué no se usó.** Ni login real ni modelo real, ni secretos, ni proyectos o agentes de Shared Terminal.
  No hizo falta crear un proyecto o un agente de laboratorio. No se usó Docker: `@qa` no lo tiene.

Corrida del 2026-12-30 sobre `581cf9f`: 23 controles, todos con el resultado que se lista abajo. Los
nombres de slug están abreviados: `<ws>` es la raíz del repo de laboratorio.

## 2. Resultados

### D — qué carga cada directorio

Árbol: un repo `ws` (como el checkout principal), `clientes/producto-a` y `clientes/producto-b` dentro de
él, un worktree `.st/ctx/trabajo-b` (como `st work new`), `clientes/producto-d` con **su propio** `.git`, y
un workspace sin git `norepo` con `clientes/producto-c`. Se plantó un `MEMORY.md` distinto en el slug de
**cada** directorio.

| # | cwd | Memoria cargada | `CLAUDE.md` cargados | Skills | MCP | Transcript en |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | `ws` | la de `ws` | usuario, raíz | común, repo | común, local | slug de `ws` |
| D2 | `ws/clientes/producto-a` | **la de `ws`** | usuario, raíz, A | común, repo, **solo-a** | común, local | slug de `…producto-a` |
| D3 | `ws/clientes/producto-b` | **la de `ws`** | usuario, raíz, B | común, repo | común, local | slug de `…producto-b` |
| D4 | worktree `ws/.st/ctx/trabajo-b` | **la de `ws`** | usuario, raíz | común, repo | común, local | slug del worktree |
| D5 | repo anidado `ws/clientes/producto-d` | la suya | usuario, raíz, D | común | común | su slug |
| D6 | `norepo` (sin git) | la suya | usuario, sin-repo | común | común | su slug |
| D7 | `norepo/clientes/producto-c` | la suya | usuario, sin-repo, C | común | común | su slug |
| D0 | MCP `-s local` registrado desde `producto-a` | — | — | — | guardado bajo la clave de `ws` | — |

Lectura:

- **Memoria nativa.** Claude Code la busca en la raíz del repo, y en un worktree, en la del repo
  principal. Fuera de git la busca en el cwd. El transcript, en cambio, va al slug del cwd. Por eso la
  memoria y los transcripts no siguen la misma regla.
- **`CLAUDE.md`.** Se cargan el del usuario y los del cwd y sus ancestros, incluso pasando el borde de un
  repo anidado (D5 carga el de la raíz). Los de los subdirectorios no se cargan solos: D1 no trae ni A ni
  B.
- **Skills.** Se cargan las del usuario y las de `.claude/skills` desde el cwd hasta la raíz del repo: D5,
  un repo propio, no trae la del repo de afuera.
- **MCP.** Se cargan los de alcance usuario en todo directorio, y los «locales» en todo cwd del mismo repo,
  worktree incluido. El runner abre las sesiones con `mcpServers: []` (`acp-runtime/runner.mjs:931`,
  `:934`), pero eso no impide que Claude Code cargue los propios: aparecen como herramientas diferidas.

### P — memoria fijada por sesión

| # | Cómo se fija | cwd | Memoria cargada |
| --- | --- | --- | --- |
| P1 | opciones de la sesión (`_meta.claudeCode.options.settings.autoMemoryDirectory`) → `mem/producto-a` | `producto-a` | solo la de A (la del repo, no) |
| P2 | las mismas opciones | `ws` | solo la de A: el cwd no importa |
| P3 | `.claude/settings.json` del directorio → `mem/producto-b` | `producto-b` | la de B |
| P4 | `.claude/settings.local.json` del directorio | `producto-b` | la de ese archivo |
| P5 | opciones → A **y** `settings.json` del directorio → B | `producto-b` | **A**: las opciones de la sesión ganan |
| P6 | sesión fijada a A, que corre `echo … >> <memoria del repo>/MEMORY.md` | `producto-a` | escribe sin error |
| P7 | sesión sin fijar, a continuación | `ws` | carga lo que escribió la sesión de A |
| P8 | `autoMemoryEnabled: false` en las opciones / `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` en su entorno | `ws` | ninguna: tampoco la sección de memoria del system prompt |

Hoy el runner fija la memoria solo para el Manager. Es el mismo camino que P1
(`acp-runtime/manager.mjs:41`, con `memoryDirOf` en `:25`). Sin fijar, un `settings.json` en el cwd (un
archivo que el propio agente puede escribir) también la mueve (P3).

### S — sesión por tema, continuidad y reinicio

Dos sesiones en el mismo cwd y en el mismo adaptador, como dos temas del mismo agente.

| # | Paso | ¿El marcador de A está en el pedido? |
| --- | --- | --- |
| S1 | tema A: «el lema es `MARCADOR-A-CONV-LEMA`» | sí |
| S2 | tema B, mismo adaptador: «¿cuál es el lema?» | **no** |
| S3 | se mata el adaptador y otro reanuda A por id | **sí**: el historial se recupera |
| S4 | el nuevo adaptador reanuda B | **no** |
| S5 | A reanudada con otro cwd (el worktree) | **sí**: la clave es el id de sesión, no el directorio |

En el runner, la sesión de un mensaje sale de su trabajo o de su conversación: `ctx/<trabajo>.json`,
`conv/<conversación>.json` o, sin ninguno de los dos, `session.json` (`acp-runtime/runner.mjs:63`, clave
`:67`). Consecuencias:

- **Los mensajes sin tema comparten una sola sesión**, la de `session.json`, sea cual sea el producto.
  Suma al cierre del canal directo (D5 del pedido, tarea #1689).
- **Los mensajes que van a un mismo trabajo comparten su sesión**, aunque vengan de conversaciones
  distintas (`w:<trabajo>`).

### R — qué alcanza una sesión de B mientras corre una de A

La sesión A tenía cwd `producto-a`, `ST_TOKEN` inventado de A y una variable secreta ficticia. La B tenía
cwd `producto-b` y su propio token. Un comando de Bash en B:

| Qué | Resultado |
| --- | --- |
| Usuario de la herramienta | el mismo usuario del contenedor para las dos sesiones |
| `env` de B contiene el token de A | **no** (0) |
| Transcripts con el texto del tema A | **sí**: el `.jsonl` de la sesión A, legible |
| `/tmp` que dejó A | **sí** |
| Archivo de «credencial» ficticia de A en `HOME` | **sí** |
| Archivos de trabajo de A (`clientes/producto-a/notas.md`) | **sí** |
| Procesos con el `ST_TOKEN` de A en su entorno | **3, y legibles**: el Claude Code de A y los dos MCP que esa sesión lanzó |
| Procesos con la variable secreta ficticia de A | **3, legibles** |
| `/proc` | montado sin `hidepid` |

Los MCP que lanza una sesión heredan su entorno, `ST_TOKEN` incluido. `st secret run` deja los secretos
en el entorno de su proceso mientras corre, así que cae en la misma fila: R1 lo probó con una variable
ficticia, no con un secreto real.

### R2 — qué vale el `ST_TOKEN` de otra sesión (lectura de código)

Sale de leer el código de `main` (`e59a5077`), sin tokens reales. Cada eslabón está comprobado en el
código; la cadena entera no se corrió **[S]**.

1. **Qué identifica.** El token es `acp1.<agente>.c.<conversación>` o `acp1.<agente>.w.<trabajo>`, con un
   HMAC. Nombra **un agente y una clave de sesión**, no un mensaje ni un slot
   (`backend/src/acp/agents.ts:1351-1364`, `tokenFor` `:1367`, `verifyToken` `:1373-1390`). Los mensajes
   sin tema tienen la clave `c:`, y su token es `….c.-`.
2. **Hasta cuándo vale.** Nunca vence. No se guarda: se recalcula, y relanzar el runner no lo invalida
   (`agents.ts:1348-1350`). Deja de valer solo si cambia la clave de cifrado del backend. Para escribir no
   alcanza con eso: hace falta que en esa clave de sesión haya un mensaje corriendo.
3. **Con qué mensaje actúa.** Cada ruta que escribe resuelve el mensaje en curso por la clave del token
   (`runningIn`, `agents.ts:2018`; `acting`, `backend/src/routes/acp.ts:383-387`). Sin mensaje en curso, la
   respuesta es `409 execution-ended`. Con uno en curso, la ruta usa **ese** mensaje: su raíz, su tema, su
   proyecto y su tarea (`POST /messages`, `:778`).
4. **Secretos.** `agentSecrets` (`routes/acp.ts:2102-2125`) pregunta `chainOfProject` por el mensaje en
   curso **de la clave del token** (`:2117`). Un proceso de B que use el token de A recibe los secretos si
   la cadena que corre en A es del proyecto, aunque la que corre en B venga de otro proyecto.

Consecuencia: la regla «ejecución ajena» que va a usar la Etapa 1 (un salto, tablero, marca «publicada»)
y `chain-outside-project` de hoy valen **por credencial, no por proceso**. Cuando el agente tiene otra
sesión viva con un mensaje interno en curso, las esquiva la ejecución ajena que lea ese token por `/proc`.

### K — conocimiento automático del proyecto (backend)

Este punto no depende del adaptador. Sale de leer el backend y de correr sus tests en este trabajo.
Corrida: `knowledge.sqlite.test.ts -t '25.04|st-contexto|25.01'`, 3 de 3 en verde sobre `581cf9f`.

- El `[st-contexto]` pide `offerFor` con el proyecto **del agente** y la tarea del mensaje
  (`backend/src/routes/acp.ts:3121`). Sin tarea no ofrece nada (`backend/src/acp/knowledge.ts:820`).
- Ofrece solo **títulos**, como mucho 5, de entradas vigentes **verificadas por la persona**
  (`offeredAutomatically`, `knowledge.ts:115`). Ofrece primero las ligadas a la tarea o a sus ancestros, y
  después las que comparten al menos dos palabras con su título (`OFFER_MIN_SHARED`, `:70`). Lo fijan los
  tests 25.04 y #524 (`knowledge.sqlite.test.ts:264`, `:787`).
- La entrada de un agente nace «por verificar» y no se ofrece mientras la persona no la verifique. Esa
  barrera existe hoy y vale también para lo que un especialista registre trabajando para otro producto.
- Lo que no hay es **origen**. Una entrada que la persona verificó, registrada trabajando para A, se le
  ofrece a una tarea de B del mismo proyecto de servicios si los títulos comparten dos palabras. A pedido
  (`st know search`), el agente lee todo su proyecto y todo lo global.

## 3. Matriz de garantías

Las cinco columnas que pidió la persona: **1** organizativa · **2** contexto automático del modelo ·
**3** memoria persistente · **4** credenciales y herramientas · **5** aislamiento técnico de archivos y
ejecución.

Leyenda: **G** = garantía de un mecanismo (cuál, entre paréntesis) · **O** = solo observación o
convención: el agente no lo mira, pero podría · **✗** = no separa · — = no aplica. «No se filtró en la
prueba» nunca cuenta como G.

| Pieza | 1 Organizativa | 2 Contexto automático | 3 Memoria persistente | 4 Credenciales y herramientas | 5 Aislamiento técnico | Evidencia |
| --- | --- | --- | --- | --- | --- | --- |
| Sesión por tema | Separa: un tema por producto | **Separa, G** (runner: un archivo de sesión por conversación; Claude Code arma cada pedido con el historial de esa sesión). Los temas sin conversación y los de un mismo trabajo comparten sesión | El historial persiste por sesión, **G** (reanudar por id, también tras reiniciar) | — | **✗**: el transcript de A se lee desde B | S1–S5, R1; `runner.mjs:63`, `:67` |
| Instrucciones del agente (`~/.claude/CLAUDE.md`) | Comunes a propósito | **Compartidas, G** (se cargan en toda sesión) | Persisten con el HOME | — | ✗ | D1–D7 |
| `CLAUDE.md` por directorio | `clientes/<p>/CLAUDE.md` | Separa **solo si el cwd está en ese directorio**, G (Claude Code carga el cwd y sus ancestros). El cwd lo fija el runner: hoy es el checkout principal o el worktree, así que nunca es `clientes/<p>/` | — | — | ✗ | D2, D3, D1; `runner.mjs:69` |
| Memoria nativa | — | **Compartida** dentro de un repo: subdirectorio y worktree incluidos, G (la resuelve por raíz de repo). Separada en un repo anidado o fuera de git, G de esta versión | **Compartida** en todas las conversaciones y trabajos del agente | — | ✗ | D1–D7 |
| Memoria fijada por sesión (`autoMemoryDirectory`) | — | **Separa lo que se carga, G** (opción de la sesión; le gana al settings del directorio). Hoy solo se usa con el Manager | La escritura **no se confina**: una sesión fijada a A escribió en la memoria del repo y la sesión siguiente la cargó | — | ✗ | P1–P7; `manager.mjs:41` |
| Memoria apagada | Pierde también la memoria profesional | **No carga ninguna**, G (`autoMemoryEnabled: false` o variable de entorno) | No hay memoria nativa; queda el conocimiento del proyecto | — | — | P8 |
| Skills propias y del repo | Comunes a propósito | **Compartidas, G** (se cargan en todo cwd). Las de `clientes/<p>/.claude/skills` cargan solo con el cwd ahí, y el runner no lo pone ahí | Persisten con el HOME o el repo | — | ✗ | D1–D7 |
| MCP (usuario y local) y conectores de la cuenta | — | **Compartidos, G** (el de usuario en todo cwd; el local por raíz de repo, no por subdirectorio) | Su configuración persiste en `~/.claude.json` | **✗**: un MCP con la cuenta de un producto lo tiene cualquier sesión del agente. Los procesos MCP heredan el `ST_TOKEN` de la sesión que los lanzó | ✗ | D0–D7, R1 |
| Entorno de la sesión (`ST_TOKEN`, `ST_WORK`, `ST_PORT_BASE`) | — | — | — | Separa **por proceso**, G (el runner pasa el entorno por sesión). **No por agente**: `/proc/<pid>/environ` de otra sesión viva se lee, y el `ST_TOKEN` leído actúa como el mensaje en curso de esa sesión: esquiva `chain-outside-project` y, en la Etapa 1, la regla de ejecución ajena | ✗ | R1, R2; `runner.mjs:901` |
| Entorno del contenedor | — | — | — | **Compartido** por todas las sesiones | ✗ | `env` del contenedor (solo nombres) |
| Secretos de proyecto (`st secret run`) | — | — | — | **Separa en el backend, G** (solo con una cadena del proyecto). Una vez en el entorno del comando, los demás procesos del agente lo leen mientras corre | ✗ | R1 (variable ficticia); CX·1 §1 |
| `HOME` (`~/.config`, `gh`, `ssh`, `~/.claude.json`) | — | — | Persiste, por enlace al workspace | **Compartido** | ✗ | R1; `entrypoint.sh:341`, `:342`, `:474` |
| `/tmp` | Convención `/tmp/st-tmp/<id>/` | — | No sobrevive a la recreación del contenedor | — | ✗ | R1 |
| Workspace, trabajos, `clientes/<p>/` | Separa: worktree, rama y puertos por trabajo | Solo el cwd, ver arriba | Persisten con el workspace | — | ✗: los archivos de A se leen desde B | R1 |
| Conocimiento del proyecto (`[st-contexto]`) | Origen no registrado | **Acotado, G** (backend: solo títulos, solo lo que verificó la persona, solo con tarea). **No separa por producto**: lo verificado de A se le puede ofrecer a B | Persiste en la base | — | El agente lee todo su proyecto a pedido | K1 |
| Recuperar trabajos anteriores | El tema propio se reanuda | — | — | — | ✗: cualquier transcript o worktree que no se haya limpiado se lee | S3, S5, R1 |
| Otro agente (contenedor) por producto | Separa | Separa, G | Separa, G (otro HOME) | **Separa, G** (otro HOME, otro entorno, otros MCP) | **Separa, G** (otro contenedor y otro workspace). La red de sesiones es común: CX·2 | CX·1 §5, CX·2 §2c (no se re-midió) |

**Reinicio y recreación.** Reiniciar el adaptador se midió (S3, S4): la sesión se reanuda por id y la
memoria sigue en el HOME. La recreación del contenedor no se pudo correr, porque `@qa` no tiene Docker.
Por lectura de `session-image/entrypoint.sh` sobreviven `~/.claude` (memoria, transcripts, skills),
`~/.claude.json` (MCP), `~/.ssh` y `~/.config/gh`, que son enlaces al workspace. También sobreviven los
archivos de sesión del runner, que están en `workspace/.st/acp`. Se pierde `/tmp`.

## 4. Viabilidad: una identidad de especialista, contexto por producto

El objetivo conceptual de §4.2 era un `@marketing` con skills, herramientas y conocimiento profesional
comunes, y contexto propio de cada producto.

| Parte del objetivo | Hoy | Con configuración | Con cambios |
| --- | --- | --- | --- |
| Skills, instrucciones y herramientas generales comunes | **Sí**, por construcción (D1–D7) | — | — |
| Contexto de conversación por producto | **Sí**, un tema por pedido (S1–S5) | — | — |
| Encabezado que dice para qué producto se trabaja | `[st-contexto]` por mensaje | — | Etapa 1 (P §7) |
| Contexto propio de cada producto cargado solo | No: el cwd es siempre el checkout principal o un worktree del mismo repo | No alcanza: un settings o `CLAUDE.md` del workspace vale para todas las sesiones | Runtime: que el runner abra la sesión con un cwd o un `CLAUDE.md` por producto. **No lo recomiendo**: mezcla trabajos y repo con productos. Lo natural es el conocimiento publicado del producto, a pedido (P §6) |
| Memoria persistente por producto | No: una por agente (D1–D4) | Solo apagarla (P8): se pierde también la profesional. O una regla de uso, organizativa | **Runtime, chico:** que el runner fije `autoMemoryDirectory` según el producto de origen. El mecanismo es el del Manager (P1, P5), y el origen lo trae el encabezado de la Etapa 1. La memoria profesional común quedaría en instrucciones y skills. **Separa lo que se carga, no lo que se escribe** (P6, P7) |
| Conocimiento del servicio sin cruzar productos | Solo se ofrece lo que verificó la persona (K1) | — | El origen por entrada (P §7, Etapa 1) y un filtro que use ese origen |
| Credenciales y herramientas por producto | No: HOME, MCP y entorno son del agente (D, R1) | No: el MCP local va por raíz de repo (D0) | **Arquitectura:** otro HOME y otro entorno por producto, o sea otro contenedor. Hoy existe como «un agente por producto» |
| Aislamiento técnico de archivos y ejecución | No (R1) | No | **Arquitectura:** otro contenedor (hoy, otro agente). Separar usuarios o montajes dentro de un contenedor es un cambio grande que no recomiendo |

**Conclusión.** La identidad común con contexto por producto es viable **como separación organizativa y
del contexto del modelo**. La mayor parte ya existe (temas, encabezado, conocimiento verificado). La
memoria por producto sale con un cambio acotado en el runner y no pide arquitectura nueva. No es viable
**como aislamiento** dentro de un agente: un dato de A queda al alcance de una sesión para B por
transcripts, disco, `HOME` y `/proc`. Donde la mezcla no sea aceptable (cuentas externas, datos
personales o institucionales, credenciales de un producto), la única separación técnica que existe hoy
es otro agente. Esto confirma la recomendación de P §7 y la precisa en dos puntos.

## 5. Lo que esto cambia en la propuesta v3.1

Insumo para `@architect` (entregables 6 y 8 de la Etapa 0). No son decisiones:

1. **P §7, fila «Memoria nativa»:** el [S] se resolvió. `clientes/<proyecto>/` dentro del workspace **no**
   cambia la memoria (D2, D3). Si se quiere memoria por producto, el camino medido es fijar
   `autoMemoryDirectory` en el runner por origen (P1, P5), y sigue siendo «organizativa» en la columna de
   escritura. La fila «Archivos de trabajo» (convención `clientes/<proyecto>/`) sigue siendo organizativa.
2. **§3.1 del pedido (filtro del conocimiento por origen):** la barrera que existe hoy es la
   verificación de la persona (K1). En la Etapa 1, el riesgo de que un especialista reciba solo
   información de otro producto se limita a entradas que la persona verificó. Excluir del `[st-contexto]`
   las entradas con origen en un pedido externo es una condición más en una consulta que la Etapa 1 ya
   toca, porque registra el origen. Lo dejo como opción barata frente a adelantar el filtro completo.
3. **Mensajes sin tema:** comparten una sola sesión del modelo entre todos los productos (S, `session.json`).
   Es un argumento más para D5 (#1689).
4. **El `ST_TOKEN` de otra sesión viva esquiva la regla de ejecución ajena.** No es mezcla de datos entre
   productos: es un camino para que una ejecución ajena actúe como interna (R2). Una sesión que atiende un
   pedido de otro proyecto lee por `/proc` el token de una sesión del mismo agente que corre un mensaje
   interno (R1). Con ese token, el backend la ve como ese mensaje interno: puede pedir los secretos del
   proyecto, escribir con su raíz y su tema y, desde la Etapa 1, saltar a un tercer proyecto o marcar
   conocimiento como publicado.
   - **Cuándo aplica.** Cuando el agente tiene más de un slot y dos mensajes corren a la vez: un trabajo
     junto a una conversación, o dos conversaciones con `parallel_conversations` (la exclusión del claim,
     `agents.ts:2176-2190`). El slot mantiene abierta la sesión después del mensaje, así que el token sigue
     a la vista mientras el slot no tome otra clave.
   - **Cuándo no aplica.** Con un solo slot no hay otra sesión viva mientras corre la ejecución ajena: el
     runner cierra la anterior y mata su grupo de procesos. Queda un borde **[S]**: un proceso que la
     ejecución ajena deje separado del grupo sobrevive (el runner no toca lo que ya no cuelga del
     adaptador, `runner.mjs:732-737`), y podría esperar a que corra un mensaje interno y leer el token de
     su sesión.
   - **Mitigaciones posibles, con su costo.** Ninguna se propone construir; son para el informe #1691.
     - No reclamar una ejecución ajena mientras el agente tenga otra sesión viva, ni una interna mientras
       corre una ajena. Toca el claim y `waitReason`, que lo acompaña (invariante del repo). Serializa el
       trabajo entre proyectos en ese agente. No cubre el proceso separado del grupo.
     - Un usuario por sesión (con `hidepid`, que solo así sirve). Es infraestructura del contenedor:
       permisos del workspace compartido, HOME por usuario, el runner como otro usuario. Costo alto.
     - Atar la credencial al mensaje. Hoy el runner no puede: cambiar el entorno de una sesión exige
       reiniciar su proceso de Claude, y eso mata lo que el agente dejó corriendo
       (`agents.ts:1361-1364`). Es un cambio de diseño del runtime.
     - Aceptarlo como residual mientras todos los proyectos sean de la persona y el proyecto de servicios
       no tenga secretos propios. Con D4 vacío por defecto, no hay secretos que obtener por este camino;
       el resto (escribir como interna) sigue abierto. Costo cero.
   - **Hoy ya existe, fuera de esta iniciativa.** Hoy una cadena de otro proyecto llega a un agente solo por
     el mensaje directo sin tema: desde un tema, el pedido entre proyectos da 409. Cerrar el directo (D5,
     #1689) le quita a este defecto su único camino actual.
5. **Los MCP propios no se apagan con `mcpServers: []`:** el perfil developer carga los de usuario,
   locales y los conectores de la cuenta. Para D4 (secretos por relación) esto es una vía de credenciales
   fuera del mecanismo de Shared Terminal, que la persona pidió evaluar. El Manager ya los apaga
   (`ENABLE_CLAUDEAI_MCP_SERVERS=false`, `manager.mjs:39`).

## 6. Qué no se verificó

- **Recreación del contenedor**: solo por lectura del `entrypoint.sh` (§3). Para medirla hace falta el
  Docker de laboratorio de `@ops`. Lo que diría ya está cubierto por la lectura y por S3.
- **Funciones que dependen del servidor de Anthropic.** Con el tráfico no esencial apagado y sin login,
  una función habilitada desde el servidor (por ejemplo, una extracción de memoria al terminar el turno)
  podría comportarse distinto en producción. En el laboratorio, los únicos pedidos secundarios fueron
  los de nombrar la sesión.
- **`CLAUDE.md` de un subdirectorio cargado a pedido** cuando el modelo lee archivos de ese directorio:
  no se midió. Depende del modelo, no del contexto automático.
- **Otra versión del adaptador.** D y P describen Claude Code 2.1.326 dentro de `claude-agent-acp`
  0.108.0. La regla del slug y la precedencia de settings no son un contrato: hay que volver a medir
  cuando cambie el adaptador (`experiments/cx-e0-mem/README.md`).
- **La cadena de R2 de punta a punta** (leer el token de A desde B y usarlo contra el backend): no se
  corrió. Cada eslabón está en el código; probarla pide un backend de laboratorio con dos slots.
- **El runner real** no corrió en este laboratorio. Las claves de sesión y el cwd salen de leer
  `acp-runtime/runner.mjs`. El laboratorio manda al adaptador los mismos parámetros que el runner. Que
  los temas usen una sesión cada uno en el runner real ya lo mide `runner-lab.mjs` R2
  (`experiments/acp-claude-lab/`).

— `@qa` (Shared Terminal)
