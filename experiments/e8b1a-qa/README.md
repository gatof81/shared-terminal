# e8b1a-qa — validación de la candidata de 8B.1-a (#1357)

El plan es [`plan-pruebas-8b1.md`](../../docs/design/etapa-8/8b1/plan-pruebas-8b1.md) y el informe
[`validacion-8b1a.md`](../../docs/design/etapa-8/8b1/validacion-8b1a.md). Se corre sobre el
laboratorio de [`../e8b-qa`](../e8b-qa/README.md): backend real de un ref, Docker y GitHub simulados,
el Manager con el adaptador real `claude-acp-0.108.0`, datos ficticios y una copia del login que se
borra al final.

```bash
export LAB=/tmp/st-tmp/e8b1a-qa/lab PORT_BASE=21700 RT=/tmp/st-tmp/e8b1a-qa/rt
bash ../acp-claude-lab/lab-claude.sh up ead1c616 0.108.0     # R47: base v60 nueva
cp ~/.claude/.credentials.json $LAB/home/.claude/            # la copia del login (se borra al final)
eval "export $(bash ../5d-sim/local/lab.sh env)"
(cd ../e8b-qa && node --no-warnings rc.mjs seed manager world statelink memwrite)
node --no-warnings battery.mjs pre                            # CLAUDE.md de 10 KiB bajo R47
bash ../5d-sim/local/lab.sh be stop && node --no-warnings battery.mjs fp
bash ../5d-sim/local/lab.sh build <TARGET> && bash ../5d-sim/local/lab.sh be start
node --no-warnings battery.mjs migrated bk bm mvieja          # MG1, BK, BM
(cd ../e8b-qa && node --no-warnings rc.mjs vworld)            # mundo de la batería de 8B
node --no-warnings battery.mjs seed1a profileP
HL_TZ=Asia/Tokyo node --no-warnings battery.mjs hlseed        # en una franja en que la fecha local y la UTC difieren
HL_TZ=Asia/Tokyo node --no-warnings battery.mjs run HL1 5
node --no-warnings battery.mjs run OP1 10                     # y CF1, CF2, CF3, YH1, NP1, OP2, NP0, MC1, B8Ba, B8Be, B8Bi, controles *ctl*
node --no-warnings battery.mjs cf4 5 && node --no-warnings battery.mjs bm7
(cd ../e8b-qa && BATTERY_TAG=p-1 BATTERY_CURSOR="te=0;we=0;sf=0;t=<desde>|<desde>" node --no-warnings rc.mjs battery)
node --no-warnings battery.mjs rbSnap && (cd ../e8b-qa && node --no-warnings rc.mjs rb1)
# rollback: be stop, build ead1c616, be start, battery.mjs rbBack; be stop, build <TARGET>, be start, battery.mjs rbFwd
node report.mjs /tmp/st-tmp/e8b1a-qa/rep                      # todas las respuestas, por caso, para clasificar y compartir
```

| Archivo | Qué hace |
| --- | --- |
| `battery.mjs` | Las fases y los casos de §2–§6 del plan. Cada turno va a `$LAB/b1a-turns.ndjson` con la respuesta, las herramientas, el uso, los modelos y una foto de la memoria (hash por archivo), del conocimiento del espacio y de los mensajes del Manager, antes y después |
| `ui.mjs` | La pasada de interfaz contra el backend real (plan §5 UI10), escritorio y teléfono: frontend del mismo commit con vite en PORT_BASE+20 (el único origen de `CORS_ORIGINS`) |
| `compat.mjs` | RB5/RB6: un frontend contra el backend de la otra versión (`MODE=rb5\|rb6`, `FE=`) |
| `report.mjs` | Un Markdown por caso con todos sus turnos, para la clasificación a mano (plan §4.1) y para compartirlo entero |

RN3 se mide con `../e8-lab/profile.mjs` sobre la copia del TARGET que tiene el laboratorio
(`$LAB/src`): una copia temporal que arma el `systemPrompt` con `managerPrompt` y el perfil de
`MEAS_PROFILE`, sin protocolo, sin instrucciones, con P y con un texto adverso.

**Límites:** son los de `../e8b-qa`. Además, el `ST_TOKEN` de cada agente se lee del entorno de los
procesos de su contenedor falso, y una semilla que se cambia a la vista del Manager contamina lo que
dice: las semillas se crean de una vez, nunca se editan entre corridas.

**Limpieza:** `../acp-claude-lab/lab-claude.sh down` y borrar `/tmp/st-tmp/e8b1a-qa` entero, con la
base, los workspaces, el runtime y la copia del login.
