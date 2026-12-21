# ACP·C — sonda de capacidades de adaptadores ACP

Sonda de laboratorio (tarea #873): corre un adaptador ACP por stdio, le habla como nuestro runner y
deja un informe por adaptador. Sin Docker, sin Shared Terminal, sin dependencias. Resultados y
lectura en [`docs/design/acp-evolucion/sondas-runtimes.md`](../../docs/design/acp-evolucion/sondas-runtimes.md).

| Archivo | Qué hace |
| --- | --- |
| `probe.mjs` | La sonda. Escribe `$OUT/<nombre>/report.json` y el intercambio crudo `$OUT/<nombre>/acp.ndjson`. |
| `render.mjs` | Junta los `report.json` de `$OUT` en una tabla Markdown. |
| `turn.mjs` | Sonda de turno: los 12 casos que necesitan una cuenta (tarea #999). Cada turno es una llamada real al modelo. |
| `scan.mjs` | Busca en la evidencia todo lo que contiene un `auth.json` (tokens, ids, correo de sus JWT) y las formas genéricas de un token; `--fix` lo redacta. |
| `codex-lab.sh` | Login de Codex con ChatGPT en el laboratorio, lo corre la persona: `login` (código de dispositivo), `status`, `logout` (cierra y borra). |

## Qué hace la sonda

1. Arranca el adaptador con un `HOME` **vacío y propio** (`$OUT/<nombre>/home`) y solo `PATH`,
   `LANG`, `TERM` y `XDG_*`: ninguna clave ni login del que la corre llega al adaptador.
2. `initialize` con lo mismo que manda `acp-runtime/runner.mjs` (elicitation `form`, `terminal-auth`,
   AIR `asyncTasks`).
3. Mide el reposo del árbol de procesos (RSS y CPU por `/proc`, 15 s) sin sesión y con dos sesiones.
4. `session/new` como el runner (`systemPrompt` append y `_meta.claudeCode.options.env`), y otra
   declarando un servidor MCP stdio (`/bin/true`).
5. Con sesión real: cambia modelo y razonamiento a otro de sus propios valores
   (`session/set_config_option` o `session/set_model`, el que anuncie).
6. Llama a `set_mode`, `set_model`, `set_config_option`, `prompt`, `list`, `load`, `resume`, `fork`,
   `close` y a un método inexistente, y clasifica la respuesta: `-32601` = no existe; cualquier otro
   error («sesión no encontrada», «parámetros inválidos», «requiere login») = existe.
7. Manda `session/cancel` (notificación) y mira si el proceso sobrevive.
8. Lista **nombres y tamaños** (nunca contenidos) de lo que quedó en el `HOME`: dónde persiste.

No concede permisos (`session/request_permission` → `cancelled`) y no llama a `authenticate`
salvo con `--auth`.

## Uso

```bash
L=/tmp/st-tmp/acp-sonda; export OUT=$L/out
# Instalación de laboratorio, nunca en /opt/st-acp ni en la imagen (versiones del registro ACP):
for p in codex:@agentclientprotocol/codex-acp@2.16.1 gemini:@google/gemini-cli@0.74.1; do
	n=${p%%:*}; mkdir -p $L/inst/$n && (cd $L/inst/$n && echo '{"private":true}' > package.json &&
	npm install --no-audit --no-fund --cache $L/npmcache "${p#*:}")
done

node probe.mjs claude-0.108.0 --install /opt/st-acp/claude-acp-0.108.0 -- /opt/st-acp/claude-acp-0.108.0/agent
node probe.mjs codex-acp-2.16.1 --install $L/inst/codex -- $L/inst/codex/node_modules/.bin/codex-acp
node probe.mjs gemini-0.74.1 --install $L/inst/gemini -- $L/inst/gemini/node_modules/.bin/gemini --acp
# Con una clave FICTICIA e inválida (no es una credencial: pasa el control local de "falta la clave"
# y deja ver la forma de la sesión; un prompt falla con 401/400 del proveedor):
node probe.mjs codex-acp-2.16.1-clave-ficticia --install $L/inst/codex \
	--env OPENAI_API_KEY=sk-probe-invalid-0000 --auth api-key -- $L/inst/codex/node_modules/.bin/codex-acp
node probe.mjs gemini-0.74.1-clave-ficticia --install $L/inst/gemini \
	--env GEMINI_API_KEY=probe-invalid-0000 -- $L/inst/gemini/node_modules/.bin/gemini --acp

node render.mjs > $L/matrix.md
rm -rf $L   # al terminar
```

Opciones: `--install <dir>` (para medir su tamaño), `--idle <s>` (reposo, 15 por defecto),
`--env K=V` (repetible; el informe guarda solo el nombre), `--auth <methodId>`,
`PROBE_TIMEOUT_MS` (30000 por defecto por pedido).

## Sonda de turno (`turn.mjs`)

Casos, cada uno con una marca que solo puede venir de una fuente:

| # | Caso | Cómo |
| --- | --- | --- |
| 1 | Herramientas | leer `README.md`, crear `uno.txt`, correr `ls -a`; tipos de `tool_call` |
| 2 | Permisos | modo «standard» (`default` en Claude, `read-only` en Codex): forma de `session/request_permission` (se concede); después, el modo sin confirmaciones no pregunta |
| 3 | Contexto | una palabra, `session/close`, matar el adaptador, relanzar, `resume` (o `load`) y preguntarla |
| 4 | Tareas de fondo | `sleep 40; echo fin > bg.txt` en segundo plano; notificaciones AIR `async_task_*` durante y después del turno |
| 5 | Fin de un mensaje | de todos los turnos: `stopReason` y lo que llega después de la respuesta del prompt |
| 6 | Preguntas a la persona | pedirle que pregunte; `elicitation/create` se contesta «azul» |
| 7 | Cancelación | `sleep 90` en primer plano, `session/cancel`; `stopReason`, demora y si el `sleep` sigue vivo |
| 8 | Recuperación | SIGKILL al adaptador a mitad de un comando, relanzar, reabrir y preguntar |
| 9 | Entorno para `st` | `echo` de una variable por sesión (`_meta.claudeCode.options.env`), una del proceso y una del proceso con `TOKEN` en el nombre |
| 10 | Instrucciones | palabra del `systemPrompt`; animal distinto en `AGENTS.md`, `CLAUDE.md` y `GEMINI.md` |
| 11 | Skills | la misma skill `probe-saludo` en `.claude/`, `.agents/`, `.codex/` y `.gemini/skills`, cada una con su respuesta |
| 12 | Tokens | `usage`, `_meta.quota` y `usage_update` de cada turno; `/compact` y su señal |

Permisos: la sonda concede lo que pida el adaptador; las preguntas las contesta sola. Si el
adaptador no está logueado, para en el primer caso (`-32000`).

```bash
# Línea base, con la cuenta de Claude del contenedor (HOME real) y Haiku:
node turn.mjs claude-0.108.0 --home "$HOME" --model haiku --effort low -- /opt/st-acp/claude-acp-0.108.0/agent
rm -rf ~/.claude/projects/-tmp-st-tmp-acp-sonda-out-*     # transcripts que deja en el HOME real

# Codex con el login de laboratorio que hizo la persona (codex-lab.sh login):
L=/tmp/st-tmp/acp-sonda
node turn.mjs codex-acp-2.16.1 --home $L/codex-home --model gpt-6-luna --effort low -- $L/inst/codex/node_modules/.bin/codex-acp
node scan.mjs $L/codex-home/.codex/auth.json $OUT            # antes de leer o compartir nada
./codex-lab.sh logout                                         # retira la credencial y borra el HOME
```

**`probe.mjs` con credenciales reales, no**: está hecha para no usar ninguna. `turn.mjs` usa la del
`--home` que se le pasa: solo con la aprobación de la persona. El login de Codex lo hace ella con
`codex-lab.sh`; el procedimiento está en
[`codex-login-laboratorio.md`](../../docs/design/acp-evolucion/codex-login-laboratorio.md). Una clave
de API entraría por `st secret run`, nunca por `--env` en una línea de comando.
