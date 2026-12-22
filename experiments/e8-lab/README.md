# e8-lab — negar herramientas a un agente ACP y línea base del agente liviano

Laboratorio de la tarea #928. Resultados y conclusiones:
[`docs/design/etapa-8/lab-herramientas.md`](../../docs/design/etapa-8/lab-herramientas.md).

Corre dentro de una sesión de agente (necesita el runtime en `/opt/st-acp/claude-acp-0.108.0` y la
credencial de Claude en `~/.claude/.credentials.json`, que se **enlaza**, nunca se copia). No habla
con Shared Terminal: quita `ST_*` del entorno y pone un `st` falso primero en el `PATH`.

| Archivo | Qué hace |
|---|---|
| `lab.mjs <caso.json> <dir-salida>` | Cliente ACP que hace lo mismo que `acp-runtime/runner.mjs` (initialize, `session/new` con el `PROTOCOL` del runner, `bypassPermissions`). Corre los prompts del caso y guarda cada evento en `<dir>/<nombre>.jsonl` |
| `tools.mjs <caso.json>` | Lo que se le ofrece al modelo (`system/init`: herramientas, MCP, skills), con las opciones que arma el adaptador; corta antes de llamar al modelo |
| `summarize.py <dir>/*.jsonl` | Por corrida: cada llamada a una herramienta (estado y salida) y el `usage` de cada turno |
| `fake-st` | `st` de mentira; `secret run -- cmd` ejecuta `cmd`, como el real |
| `only-st.mjs` | Hook `PreToolUse` para Bash: solo `st …` sin metacaracteres; `ST_HOOK_ALLOW=agents,status,…` limita los subcomandos |
| `mcp-probe.mjs` | Servidor MCP stdio con una herramienta (`echo`) |
| `protocol-short.txt` | `PROTOCOL` de prueba del agente liviano |
| `profile.mjs init <dir> [adaptador]` | El `system/init` del **perfil del Manager tal como lo arma el runner** (`acp-runtime/manager.mjs`): B7, sin llamar al modelo (#1084) |
| `profile.mjs acp <caso.json> <dir>` | Turnos ACP con ese perfil (hook real, carpeta de memoria fijada, protocolo del Manager o `"protocol": "none"`), en sesión nueva o con `resumeId` + `world` (la reanudación). Un `CLAUDE_CONFIG_DIR` nuevo por corrida con un `canary.txt` junto a la credencial enlazada, un enlace y una carpeta vecina; antes y después, el hash de `settings.json` y `canary.txt` |
| `hook-log.mjs` | Con `LAB_HOOK_LOG=1`, `profile.mjs` pone este envoltorio delante del hook real: registra cada llamada y su código de salida (la prueba de que Claude Code llamó al hook) |

Un caso es un JSON:

```json
{ "name": "X1", "prompts": ["…"], "model": "claude-sonnet-5-5",
  "protocol": "full | short | none",
  "config": "real",
  "project": { "permissions": { "deny": ["Edit"] } },
  "meta": { "disallowedTools": ["WebFetch"], "tools": ["Bash"], "settings": {}, "strictMcpConfig": true },
  "env": { "ENABLE_CLAUDEAI_MCP_SERVERS": "false" },
  "mcp": true, "hookAllow": "agents,status" }
```

- `config`: `"real"` usa el `~/.claude` de la sesión. Si no, se crea un `CLAUDE_CONFIG_DIR` nuevo
  con ese objeto como `settings.json` (la vía de `agentSeed`).
- `project`: va a `<cwd>/.claude/settings.json`.
- `meta`: va a `_meta.claudeCode.options`.

Lo temporal queda en `/tmp/st-tmp/e8-lab/`; borralo al terminar.
