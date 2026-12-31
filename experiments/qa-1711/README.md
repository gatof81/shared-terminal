# #1711: instrucciones del proyecto (#1709) y «tu checkout avanzó» (#1721) con sesiones reales

El backend y el runner reales de un ref en el laboratorio local de `../acp-claude-lab/lab-claude.sh` (Docker falso, todo en 127.0.0.1). La mecánica corre con `st-test-agent`; lo que el modelo ve, con `claude-agent-acp` 0.108.0 (haiku) y una copia del login en `$L/home` (mirá antes su `expiresAt`).

```bash
L=/tmp/st-tmp/qa-1711
export LAB=$L/lab RT=$L/rt PORT_BASE=20600
../acp-claude-lab/lab-claude.sh up HEAD 0.108.0 0.119.0
D=$LAB/ws/.acp-runtime/claude-acp-0.108.0
mkdir -p $L/ctl $L/bin $L/home/.claude && (umask 077; cp ~/.claude/.credentials.json $L/home/.claude/)
# El adaptador real detrás de proxy.mjs (transparente; fuerza /compact a pedido)
for v in 0.108.0 0.119.0; do D=$LAB/ws/.acp-runtime/claude-acp-$v; printf '#!/bin/sh\nexec node "%s" "%s" "%s"\n' "$PWD/proxy.mjs" "$D/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js" $L/ctl >$D/agent; done
printf '#!/bin/sh\necho "$(date -u +%%FT%%T.%%NZ) $*" >>%s/fetches.log\nexec git-upload-pack "$@"\n' $L >$L/bin/upload-pack-count && chmod 755 $L/bin/upload-pack-count
L=$L node lab.mjs t1 t4 a1 a2          # st-test-agent
L=$L node lab.mjs r1 r3 t5 r5 r6 grep  # modelo real (≈20 turnos de haiku)
L=$L node lab.mjs f1 f3                 # rama de referencia y trabajos viejos (#1710), st-test-agent
L=$L node lab.mjs f2 ad                 # modelo real: encabezado «en otra rama» y 0.119.0
```

## Cómo se fuerza una compactación con el adaptador real

`proxy.mjs` se pone como `agent` del runtime `claude-acp-0.108.0`. Pasa todo sin tocarlo. Cuando aparece `$L/ctl/<sessionId>.compact` y no hay ningún `session/prompt` del runner en vuelo, le manda a esa sesión un `session/prompt` propio con el texto `/compact`, el comando de Claude Code. El adaptador emite las mismas notificaciones que en su compactación ociosa (`tool_call` «Compact conversation» y `_meta.jetbrains.air.contextCompaction`, con `trigger: "manual"`). El proxy se las reenvía al runner, se traga la respuesta y la deja en `<sessionId>.done`.

Además deja en `system-prompts.ndjson` qué trajo cada `session/new` y `session/resume` de la sección `[st-proyecto]`: ningún transcript guarda el system prompt.

La compactación ociosa propia del adaptador no sirve para provocarla: solo corre con más de 200 000 tokens de contexto (`[idle-compaction] skip: context … is below the 200000 minimum`).

## Casos

| Caso | Qué valida |
| --- | --- |
| `t1` | Un cambio llega una sola vez y en un punto seguro. Mismo texto (CRLF, blancos): nada. Con un proceso declarado: espera. A mitad de un mensaje: va en el siguiente. Al borrarlo: el aviso de que ya no rigen. |
| `t4` | Aislamiento A/B, `st instructions`, mover de proyecto (en un trabajo), salir del proyecto (`no-project`), secreto redactado, el token de un agente no puede hacer el PATCH. |
| `a1` `a2` | El aviso «tu checkout avanzó» de #1721: avance, lockfile anidado, propio, reset, commit borrado, sesión sin `lastHead`. |
| `r1` | Modelo real: cambio, borrado y el aviso de #1721 citado por el modelo. |
| `r3` | Modelo real: compactación con el texto cambiado y con el retirado (`bornProject`). |
| `t5` | Manager real: sin sección y con sus preferencias. |
| `r5` | Modelo real: el secreto llega redactado. |
| `r6` | Borde: una sesión nació sin sección, la recibió por bloque, se retiró y se compactó. |
| `f1` `f3` | Rama de referencia (#1710): otra rama, develop, una que no está en origin, nombres inválidos, base de trabajos; trabajos viejos intactos y #1721 dentro de un trabajo. `f3`: rama recién creada en origin. El fetch solo corre pasado `CHECKOUT_EVERY_MS`: el script lo hace a mano. |
| `f2` `ad` | Modelo real: el encabezado «en otra rama», y las instrucciones del proyecto con 0.119.0. |
| `grep` | El valor del secreto fuera de la base. |

## Limpieza

1. `../acp-claude-lab/lab-claude.sh down`.
2. Comprobá que no quede ningún proceso con `HOME` bajo `$L`.
3. Borrá `$L` entero, también la copia del login.
