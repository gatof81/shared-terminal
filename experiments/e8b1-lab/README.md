# e8b1-lab — qué carga de verdad la sesión del Manager

Laboratorio de la tarea #1346 (8B.1). Resultados: [`docs/design/etapa-8/8b1/inv-tecnica.md`](../../docs/design/etapa-8/8b1/inv-tecnica.md) §1 y §8.

Corre dentro de una sesión de agente con el runtime en `/opt/st-acp/claude-acp-0.108.0` y la credencial de
Claude en `~/.claude/.credentials.json` (se **enlaza**, nunca se copia). No habla con Shared Terminal: quita
`ST_*` y `ANTHROPIC_*` del entorno y pone el `st` falso de `../e8-lab/fake-st` primero en el `PATH`.

| Archivo | Qué hace |
|---|---|
| `proxy.mjs <puerto> <dir>` | Reenvía a `api.anthropic.com` y guarda el **cuerpo** de cada pedido a `/v1/messages` (nunca los encabezados: llevan la credencial). Lo que se lee de ahí es dónde cae cada fuente en el pedido real al modelo |
| `lab.mjs world <world.json>` | Un mundo nuevo: `HOME`, `CLAUDE_CONFIG_DIR` y directorio de trabajo, con un `CANARIO-*` en cada fuente posible (CLAUDE.md de usuario, reglas, ancestro, proyecto, `.claude/`, local, índice y archivo de memoria, estilo de salida, skill de usuario y de proyecto, comando, subagente) |
| `lab.mjs run <world.json> <caso.json> <salida.jsonl>` | Turnos ACP con el perfil del Manager **tal como lo arma el runner** (`acp-runtime/manager.mjs`: `managerOptions` + `managerProtocol`, hook real), en sesión nueva o reanudada (`resume`) |
| `where.mjs <req.json>…` | Dónde cae cada canario y el protocolo: bloque del prompt del sistema o mensaje |

Un caso: `{ "proxy": "http://127.0.0.1:<puerto>", "prompts": ["…"], "saveSession": "<archivo>", "resume": "<archivo>", "extraBlocks": ["texto"], "air": { "customInstructions": "texto" } }`.
`extraBlocks` agrega bloques al `systemPrompt` después del protocolo (el runner manda uno solo); `air` va a
`_meta.jetbrains.air`.

**Cuidado:** los pedidos guardados traen el contexto completo, incluido el email de la cuenta conectada. Lo
temporal va en `/tmp/st-tmp/<trabajo>/` y se borra al terminar; nada de eso va al repo.
