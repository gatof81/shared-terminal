# ACP·C — sonda de capacidades de adaptadores ACP

Sonda de laboratorio (tarea #873): corre un adaptador ACP por stdio, le habla como nuestro runner y
deja un informe por adaptador. Sin Docker, sin Shared Terminal, sin dependencias. Resultados y
lectura en [`docs/design/acp-evolucion/sondas-runtimes.md`](../../docs/design/acp-evolucion/sondas-runtimes.md).

| Archivo | Qué hace |
| --- | --- |
| `probe.mjs` | La sonda. Escribe `$OUT/<nombre>/report.json` y el intercambio crudo `$OUT/<nombre>/acp.ndjson`. |
| `render.mjs` | Junta los `report.json` de `$OUT` en una tabla Markdown. |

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

**Con credenciales reales, no.** La sonda está hecha para no usar ninguna: para la etapa con cuenta
hace falta la aprobación de la persona y la credencial entra por `st secret run`, nunca por `--env`
en una línea de comando (ver el documento de resultados, «Lo que falta evaluar con credencial»).
