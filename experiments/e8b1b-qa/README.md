# e8b1b-qa — qué deja en disco la sesión del Manager (#1623)

La medición de la spec 8B.1-b §6, con el informe en
[`medicion-purga-8b1b.md`](../../docs/design/etapa-8/8b1/medicion-purga-8b1b.md). Corre sobre el laboratorio de
[`../e8b-qa`](../e8b-qa/README.md) con el adaptador real `claude-acp-0.108.0` (Claude Code 2.1.326), datos ficticios y
una copia del login que se borra al final. Cada mensaje lleva un centinela único (`CENTINELA-8B1B-<n>`), y también el
adjunto y la lectura larga: un archivo «tiene texto de conversación» cuando contiene uno, o el título de una tarea de
Proyecto A que el Manager leyó con `st`.

```bash
export LAB=/tmp/st-tmp/<trabajo>/lab PORT_BASE=<base> RT=/tmp/st-tmp/<trabajo>/rt
bash ../acp-claude-lab/lab-claude.sh up <ref> 0.108.0
eval "export $(bash ../5d-sim/local/lab.sh env)"
node --no-warnings medicion.mjs patch          # el /tmp del runner → el del contenedor falso (ver abajo)
bash ../5d-sim/local/lab.sh be stop && bash ../5d-sim/local/lab.sh be start
mkdir -p $LAB/home/.claude && cp ~/.claude/.credentials.json $LAB/home/.claude/
(cd ../e8b-qa && node --no-warnings rc.mjs seed manager world statelink)   # «fresh database at v58» falla: es esperado
node --no-warnings medicion.mjs inv t0         # vacío
node --no-warnings medicion.mjs convs          # 3 conversaciones: lectura larga en partes, adjunto, memoria
node --no-warnings medicion.mjs inv t1
bash ../5d-sim/local/lab.sh be stop && bash ../5d-sim/local/lab.sh be start
node --no-warnings medicion.mjs resumed        # la misma conversación, reanudada
node --no-warnings medicion.mjs ctxreset       # «Reiniciar contexto» + un turno
node --no-warnings medicion.mjs inv t2         # antes
node --no-warnings medicion.mjs memreset       # «Reiniciar memoria completa»
node --no-warnings medicion.mjs inv t3         # después
node --no-warnings medicion.mjs diff t2 t3
node --no-warnings medicion.mjs after          # un turno después del reinicio
```

`inv` escribe `$LAB/inv-<tag>.json`: por raíz (`~/.claude` = `.st/claude-state`, `.st/acp`, el resto del workspace, el
home del contenedor, su `/tmp`) y por patrón, cantidad, bytes, cuántos archivos tienen texto y qué centinelas. Los
sondeos de la purga del informe (§6) se hicieron con `turn` y borrando a mano los archivos de la lista.

**La validación de la candidata (#1628, informe en
[`validacion-8b1b.md`](../../docs/design/etapa-8/8b1/validacion-8b1b.md)).** Después de `ctxreset`, con el
frontend del mismo commit en vite (`VITE_API_URL=http://localhost:<base+10> npx vite --port <base+20>`):

```bash
node --no-warnings medicion.mjs plant          # una entrada anotada en el espacio (V5)
PLAYWRIGHT_MJS=<frontend>/node_modules/playwright/index.mjs OUT=/tmp/st-tmp/<trabajo>/ui node ui.mjs
node --no-warnings medicion.mjs hashes v1a && node --no-warnings medicion.mjs state v5a
node --no-warnings medicion.mjs memreset
node --no-warnings medicion.mjs hashes v1b && node --no-warnings medicion.mjs state v5b
node --no-warnings medicion.mjs cmp v1a v1b    # V1: la lista en 0, fuera de ella igual, mismo login
node --no-warnings medicion.mjs turn a "…"     # V2 (y b, c): sesión nueva, sin «cannot open»
node --no-warnings medicion.mjs busyreset      # V3: reinicio con un turno en curso → 409, nada borrado
```

`ui.mjs` (escritorio y teléfono, contra el backend real): las cinco páginas y la tira a 288 y 360 px con
texto normal y «Muy grande», el teclado, un borrador abandonado y uno enviado (contados en la base),
«Preguntarle a Ada…» en un proyecto marcado y en uno sin marcar, y el diálogo de «Reiniciar memoria
completa» (cancelado).

**El parche de `/tmp` (solo laboratorio).** El contenedor falso reescribe `/tmp/` en los argumentos y el entorno de un
exec, no dentro del código: sin el parche, el runner baja los adjuntos y `st` guarda las lecturas largas en el `/tmp`
de este contenedor, mezclados con lo que haya ahí. `patch` le pone al runner `TMPDIR=<contenedor>/tmp` (lo heredan el
adaptador, Claude Code y `st`). En producción `TMPDIR` no está y `/tmp` es el del contenedor de la sesión.

**Otras diferencias con producción:** el contenedor falso no corre el entrypoint, así que `~/.claude.json` queda en el
home del contenedor (en producción es `.st/claude.json`), y el `cwd` es una ruta del laboratorio: la carpeta de
`projects/` se llama por ella, no `-home-developer-workspace`.

**Limpieza:** `../acp-claude-lab/lab-claude.sh down` y borrar `/tmp/st-tmp/<trabajo>` entero (bases, workspaces y la
copia del login).
