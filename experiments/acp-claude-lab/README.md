# ACP·A2 (#871) — laboratorio de compatibilidad de claude-agent-acp

La versión candidata del adaptador frente a la de producción, con la misma metodología, sin tocar
producción, `/opt/st-acp`, la imagen ni ningún agente real. Resultados y lectura en
[`docs/design/acp-evolucion/lab-claude-acp.md`](../../docs/design/acp-evolucion/lab-claude-acp.md).

Todo corre en este contenedor, sin Docker, con la cuenta de Claude del contenedor (casi todo con
`claude-haiku-5-5`). Las dos versiones se instalan lado a lado con `acp-runtime/install.sh` en
`RT` (por defecto `/tmp/st-tmp/acp-claude-lab/rt`), y los adaptadores corren con un HOME de
laboratorio (`LAB_HOME`) que solo tiene una copia del login del contenedor: los transcripts y el
estado de Claude Code quedan ahí y se borran con él.

```bash
L=/tmp/st-tmp/acp-claude-lab
for v in 0.108.0 0.119.0; do acp-runtime/install.sh $L/rt $v; printf '#!/bin/sh\nexec node "%s/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js" "$@"\n' "$L/rt/claude-acp-$v" >$L/rt/claude-acp-$v/agent; done
mkdir -p $L/home/.claude && (umask 077; cp ~/.claude/.credentials.json $L/home/.claude/)
```

**Ojo con la copia del login:** si Claude Code la renueva dentro del laboratorio (cerca de su
vencimiento, o ante un 401/403), el token renovado rota y el `~/.claude/.credentials.json` del
contenedor queda viejo. Corré el laboratorio lejos del `expiresAt` de la copia, no le mandes 401/403
al login real, y al terminar comprobá que el login del contenedor sigue válido: que el archivo no
cambió (`mtime` y `expiresAt`), `claude auth status --json` → `loggedIn: true`, y que un turno real
de tu sesión sigue andando.

| Script | Qué hace |
| --- | --- |
| `acp.mjs` | Cliente ACP por stdio con el `initialize` exacto del runner; registra todo en `$OUT/<tag>.ndjson` y los resultados en `$OUT/results.ndjson`. |
| `compat.mjs <escenario…>` | Cada escenario contra cada versión de `VERSIONS` (por defecto `0.108.0,0.119.0`): `init life cross crossrich writer guardafter async midturn stcheck cancel ask model usage settings settingsresume orphans orphanlife closekills mcpskill mcpuser restart nologin apierrors narration envtoken envtoken2` (`narration` usa `NARRATION_MODELS`, por defecto Opus 5.5, Fable 5.2 y Haiku 5.5; `envtoken` usa solo valores inventados, `CASES=` elige casos, y necesita `fakeapi.mjs`). |
| `mcp-probe.mjs` | Servidor MCP mínimo por stdio (una herramienta `ping`) para `mcpskill`. |
| `fakeapi.mjs` | API de Anthropic simulada en 127.0.0.1 (`PORT`): cada `/v1/messages` contesta el error del modo (`401`, `403`, `403revoked`, `429quota`, `429burst`; se cambia con `/_mode?m=`), o `tooluse`: un turno guionado que corre una llamada a Bash (presencia de `CLAUDE_CODE_OAUTH_TOKEN` en el shell, nunca su valor) y cierra; registra solo qué marca de credencial inventada trajo cada pedido. Para `apierrors`: con una clave falsa y un HOME sin login, o con `OAUTH=1` el login del laboratorio contra la API falsa, solo en `429quota` (un 401/403 podría hacer que Claude Code renueve el token y lo rote). No registra cabeceras. |
| `lab-claude.sh up <ref> [versiones…] \| down` | El laboratorio local de `../5d-sim/local/lab.sh` (backend real de un ref, Docker simulado, GitHub simulado; todo en 127.0.0.1) con los runtimes reales `claude-acp-<versión>` al lado del de prueba, como en producción. Parche solo de laboratorio: `[st-check]` a los 30 s en vez de 10 min. |
| `settings-check.mjs --runtime <claude-acp-0.119.0> [--workspace <dir>]… [--user <archivo>]… [--project <archivo>]…` | Comprobador de archivos de ajustes (#1028): por archivo, una copia en un HOME o cwd temporal, el adaptador sin login, y `initialize` + `session/new`, sin prompt. Informa ruta y `settingsErrors`, nunca el contenido, después de tres controles (sintaxis rota y esquema inválido rechazados, `{}` aceptado; si no, la corrida es inválida). **Ejecuta los hooks y helpers de los archivos**: no corre como root; en producción, en un contenedor descartable sin red, con el runtime 0.119.0 ya instalado lado a lado por `docs/ACP_AGENTS.md` §8 paso 2 y montado en solo lectura (`lab-claude-acp.md` §4.1.1). |
| `runner-lab.mjs [R1 …]` | El runner real y el backend contra el adaptador real de cada versión: R1 mensaje, consumo y modelo informados · R2 cambio de conversación con contexto · R3 trabajo (worktree, `ST_WORK`, `ST_PORT_BASE`) y vuelta · R4 `st send/know/share/wait/task/status` · R5 `st keep` retiene el slot · R6 `[st-check]` · R7 pregunta a la persona · R8 cambio de modelo y effort · R9 runner muerto a mitad de turno · R10 settings inválido · R11 403 de la API · R12 dos slots. |

```bash
cd experiments/acp-claude-lab
OUT=$L/out node compat.mjs init life cross crossrich writer
PORT=20520 node fakeapi.mjs &    # para apierrors (FAKEAPI_PORT=20520)
LAB=$L/lab PORT_BASE=20500 ./lab-claude.sh up HEAD
LAB=$L/lab node --no-warnings runner-lab.mjs        # todos, o R1 R3 R5 …
./lab-claude.sh down
```

Las sondas de la Etapa 7 (`../e7-context/p1–p5`) aceptan `ADAPTER=<ruta del agent>` para correr
contra otra versión (`HOME=$L/home OUT=$L/e7-<versión>`).

**Limpieza:** `./lab-claude.sh down`, matar `fakeapi.mjs` y borrar `$L` entero (el HOME de
laboratorio con la copia del login, los transcripts —sus `sessionId` están en `$OUT/sessions.txt`—,
el laboratorio y los runtimes).
