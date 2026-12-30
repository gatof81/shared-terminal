# CX·E0·2 (#1687) — laboratorio de memoria y contexto de un especialista que atiende a varios productos

Qué se separa de verdad cuando un mismo agente trabaja «para Producto A» y «para Producto B». Resultados
y lectura en [`docs/design/colaboracion-proyectos/etapa-0/lab-memoria.md`](../../docs/design/colaboracion-proyectos/etapa-0/lab-memoria.md).

**Cómo mide.** El adaptador de producción (`claude-agent-acp` 0.108.0, que trae Claude Code 2.1.326), con
los mismos parámetros que usa el runner, corre contra `capapi.mjs`: una API de Anthropic simulada que
**guarda el cuerpo entero de cada pedido**. Ese cuerpo es exactamente lo que el modelo recibiría (system
prompt, mensajes, herramientas). Entonces cada control es «¿este marcador sintético está en el contexto
automático del modelo?», y se responde leyendo el pedido, sin preguntarle nada a un modelo.

- **Sin login, sin modelo, sin secretos.** El HOME de laboratorio no tiene credenciales (el script se
  niega a correr si las tiene). La clave de API es inventada y el tráfico no esencial está apagado: nada
  sale hacia Anthropic.
- **Sin tocar producción.** El adaptador se ejecuta desde `RT` (por defecto `/opt/st-acp`) y no se
  modifica. Ningún agente, proyecto ni configuración real interviene. Todo queda bajo `LAB` y se borra con él.
- **Datos ficticios.** Cada dato plantado es un `MARCADOR-…` que dice qué es y dónde se plantó.

| Archivo | Qué hace |
| --- | --- |
| `capapi.mjs` | API simulada en `127.0.0.1:PORT` (21510 por defecto). Contesta con un texto corto y guarda cada pedido en `$CAP/<n>.json`. Con `POST /_bash` (el comando en el cuerpo), el próximo pedido principal recibe ese comando como un `tool_use` de Bash. Así se mide qué **alcanza** una sesión: la salida vuelve en el pedido siguiente, que también queda guardado. No registra cabeceras. |
| `mem-lab.mjs [D P S R]` | Arma el árbol de laboratorio y corre los escenarios. Cada pedido capturado se atribuye a su sesión por `metadata.user_id.session_id`, así que un pedido tardío de otra sesión no cuenta para esta. Escribe `$OUT/results.ndjson` e imprime la tabla. |

Escenarios:

- **D**: qué carga cada directorio: memoria nativa, `CLAUDE.md`, skills, MCP y dónde queda el transcript.
  Se corre en siete cwd: el repo, `clientes/producto-a`, `clientes/producto-b`, un worktree
  `.st/ctx/<id>`, un repo anidado, un workspace sin git y su `clientes/producto-c`. En **cada** slug
  candidato se planta un `MEMORY.md` con su propio marcador: el que aparece dice qué slug resolvió
  Claude Code.
- **P**: memoria fijada por sesión (`autoMemoryDirectory`). Se fija por las opciones de la sesión (como
  el runner ya lo hace con el Manager), por `.claude/settings.json` o por `.claude/settings.local.json`
  del directorio. Se mide quién gana entre opciones y settings del proyecto, una escritura cruzada con
  Bash y la memoria apagada (opción y variable de entorno).
- **S**: una sesión por tema: separación, continuidad, reinicio del adaptador (lo mismo que hace el runner
  al reiniciar o al recrearse el contenedor) y reanudación desde otro cwd.
- **R**: qué alcanza una sesión de B mientras corre una de A en el mismo agente: transcripts, `/tmp`,
  `HOME`, archivos del workspace y el entorno de los procesos vivos de A. Solo se leen rutas del
  laboratorio y el `/proc/<pid>/environ` de los descendientes del adaptador de laboratorio, y solo se
  imprimen conteos y nombres, nunca un valor.

```bash
L=/tmp/st-tmp/cx-e0-lab
cd experiments/cx-e0-mem
PORT=21510 CAP=$L/cap node capapi.mjs > $L/capapi.log 2>&1 &
LAB=$L/lab CAP=$L/cap node mem-lab.mjs          # o: node mem-lab.mjs D P
```

Variables: `RT` (raíz de los adaptadores, `/opt/st-acp`), `VERSION` (`0.108.0`), `CAPAPI`
(`http://127.0.0.1:21510`), `CAP`, `LAB`, `OUT` (`$LAB/out`). Usa `../acp-claude-lab/acp.mjs` (el
cliente ACP con el `initialize` exacto del runner) y `../acp-claude-lab/mcp-probe.mjs` (un MCP mínimo).

**Si cambia el adaptador, hay que volver a medir.** Lo que D y P muestran es el comportamiento de esa
versión de Claude Code, no un contrato: cómo arma el slug, qué settings respeta y en qué orden.

**Limpieza:** matar `capapi.mjs` y borrar `$L` entero (el HOME de laboratorio, los transcripts, las
capturas y el árbol).
