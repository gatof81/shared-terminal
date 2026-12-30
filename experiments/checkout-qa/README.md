# #1707: laboratorio de la sincronización del checkout principal (#1706)

El runner y el backend reales de un ref, en el laboratorio local de `../acp-claude-lab/lab-claude.sh` (Docker falso, todo en 127.0.0.1), contra repos git descartables:

- un remoto bare con `origin/HEAD`;
- el clon de «el que mergea»;
- el workspace del agente, como clon con `origin` real.

La mecánica corre con `st-test-agent`, sin modelo. El caso de instrucciones (`c6`) usa `claude-agent-acp` 0.108.0 con una copia del login en `$L/home`; mirá antes su `expiresAt`.

```bash
L=/tmp/st-tmp/checkout-qa
export LAB=$L/lab RT=$L/rt PORT_BASE=20200
../acp-claude-lab/lab-claude.sh up HEAD 0.108.0
# Solo de laboratorio: umbral de 30 s. El backend ya copió el runner al levantar, así que se parchean las dos copias.
sed -i 's/env.CHECKOUT_EVERY_MS ?? 10 \* 60_000/env.CHECKOUT_EVERY_MS ?? 30_000/' $LAB/src/acp-runtime/runner.mjs $LAB/ws/.acp-runtime/st/runner.mjs
mkdir -p $L/home/.claude $L/bin && (umask 077; cp ~/.claude/.credentials.json $L/home/.claude/)
printf '#!/bin/sh\necho "$(date -u +%%FT%%T.%%NZ) $*" >>%s/fetches.log\nexec git-upload-pack "$@"\n' $L >$L/bin/upload-pack-count && chmod 755 $L/bin/upload-pack-count
L=$L node lab.mjs              # c10 c10h c1 c2 c2b c3danger c3 c4 c5 c7 c8 (y c6, c9 por nombre)
```

## Archivos

| Archivo | Qué hace |
| --- | --- |
| `lab.mjs` | Los casos. El estado entre corridas (proyecto, agentes, repos) queda en `$OUT/lab-state.json`; cada check, en `$OUT/lab.ndjson`. |
| `lib.mjs` | API, base de datos (solo lectura), contenedores falsos, logs del runner y git. |
| `slowproxy.mjs` | Proxy TCP que limita el sentido servidor → cliente, para medir el timeout de 20 s. |

## Casos

| Caso | Qué valida |
| --- | --- |
| `c1` | Avance normal, con HEAD en main y con HEAD suelto. |
| `c2` | Dos aperturas a la vez: un solo fetch y un solo merge. |
| `c2b` | Un turno en curso bloquea el avance. |
| `c3` | Cambios locales: versionados, en el índice, sin versionar, ignorados y padre que es archivo. |
| `c3danger` | git puro: `merge --ff-only` pisa un ignorado sin avisar. |
| `c4` | Otra rama, divergente y solo adelante. |
| `c5` | Merge, rebase (dos variantes) y cherry-pick en curso. |
| `c6` | Modelo real: el CLAUDE.md y `.claude/rules` nuevos llegan con una sola reapertura, y también se ve el borrado. |
| `c7` | El trabajo queda intacto y un mensaje del trabajo no sincroniza. |
| `c8` | Remoto caído o rechazado, y el umbral de fetch. |
| `c9` | Remoto lento detrás de `slowproxy.mjs`. |
| `c10` y `c10h` | Textos y el encabezado «atrasado» una sola vez. |

## Revalidación de #1734 y #1735 (main e5a8e460)

`c8` y `c9` verifican el arreglo de #1560:

- `c8`: el `fetch-error` se mantiene dentro del umbral, el encabezado lo dice una vez y un fetch correcto lo limpia.
- `c9`: el corte borra solo los `tmp_pack_*` de ese intento (con un señuelo ajeno que no se toca), no corre gc ni prune, y converge con 120 s.

Dos parches más, solo de laboratorio, aplicados en `$LAB/src/acp-runtime` antes de `lab.sh reset`:

- `FETCH_S = 20` en `checkout.mjs`, para el corte (`C9=a node lab.mjs c9`). Después se vuelve a 120 en `$LAB/ws/.acp-runtime/st/checkout.mjs`; el runner se reinicia solo. Luego se corre `C9=b node lab.mjs c9`.
- En `test-agent.mjs`, un eco del encabezado «el fetch del checkout principal falló …» (` · checkout fetch-error: …`).

## Cómo se prepara `c9`

`c9` necesita:

- `$L/git/daemon/many.git`: 2000 objetos de 100 KB en un commit encima de `init`;
- `manymg`: el clon de «el que mergea»;
- `git daemon` en 20290;
- el proxy en 20291, a 4 MB/s:

```bash
git daemon --export-all --base-path=$L/git/daemon --listen=127.0.0.1 --port=20290 $L/git/daemon &
LISTEN=20291 UPSTREAM=20290 RATE=4000000 node slowproxy.mjs &
```

## Limpieza

1. `../acp-claude-lab/lab-claude.sh down`.
2. Matá el daemon y el proxy.
3. Comprobá que no quede ningún proceso con `HOME` bajo `$L` (`/proc/*/environ`).
4. Borrá `$L` entero, también la copia del login.
