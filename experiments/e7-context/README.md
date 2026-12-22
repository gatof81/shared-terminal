# Etapa 7 · 7A·3 — sondas de modelo, effort y contexto

Sondas descartables contra el adaptador ACP real (`/opt/st-acp/claude-acp-0.108.0`), por stdio, sin
Docker y sin Shared Terminal: usan la cuenta de Claude del contenedor donde corren y consumen
tokens (casi todo con `claude-haiku-5-5`). No tocan agentes, runners ni sesiones reales. Resultados
y lectura en [`docs/design/etapa-7/inv-modelos-configuracion-contexto.md`](../../docs/design/etapa-7/inv-modelos-configuracion-contexto.md).

| Script | Qué mide |
| --- | --- |
| `acp.mjs` | Cliente ACP mínimo; todo lo que escriben las sondas va a `$OUT` (por defecto `/tmp/st-tmp/e7-context`). `ADAPTER=<ruta del agent>` corre contra otra versión instalada (A2, [`../acp-claude-lab/`](../acp-claude-lab/README.md)). |
| `p1.mjs` | Capacidades, `session/options`, `configOptions` en `session/new`, filas de modelo. |
| `p2.mjs <variante> [modelo]` | Tokens de un mensaje «vacío» por variante (`real`, `noproto`, `emptycwd`, `nosettings`, `useronly`, `projectonly`, `notools`). `WT` = directorio del repo (por defecto el actual); necesita `$OUT/protocol.txt`. |
| `p3.mjs` | Cambio de modelo y effort a mitad de sesión (caché), opciones por modelo, reanudar con y sin `configOptions`, `/compact`. |
| `p4.mjs` | Qué effort usa el CLI con «default»; modelo tras reanudar sin `configOptions`. |
| `p5.mjs` | Ahorro de sacar herramientas (`disallowedTools` y `permissions.deny`). |
| `p7-agente-real.mjs <tarea> [rep] [modelo]` | Como p6, pero con la configuración real del agente (su `~/.claude`, sin ajustes inyectados): tokens del turno 1 y 2, tamaño de la lista de skills e invocaciones por tarea, para comparar un agente antes y después de un cambio (7I·3). `TAG` separa las corridas. |
| `p7-sugerencias.mjs <sugg\|nosugg> [modelo] [turnos]` | E-2 (#959): llamadas extra de las sugerencias de prompt, con y sin `promptSuggestions: false`; `RESUME=<sessionId>` reanuda en vez de crear; necesita `$OUT/protocol.txt`, como `p2`. Hereda el entorno del proceso (sin `ST_TOKEN`), como el runner: con el entorno mínimo el CLI no hace la llamada. Resultado en [`medicion-e5-e2.md`](../../docs/design/etapa-7/medicion-e5-e2.md). |
| `tokcount.mjs <archivos…>` | Tokens de cada texto de `$OUT/pieces/`, pegado en una sesión mínima (crecimiento del turno menos el de un turno vacío). |
| `mine-logs.py` | Sobre los logs propios del agente (`.st/acp/log/m-*.ndjson` y `/tmp/st-acp-runner*.log`): contexto al empezar un mensaje en sesión nueva, reanudada o la misma, y compactaciones. |

Las sondas dejan transcripts en `~/.claude/projects/<cwd>/`: borralos por `sessionId` (están en los
`.ndjson` de `$OUT`) junto con `$OUT`.
