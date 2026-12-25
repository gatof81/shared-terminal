# e8d-qa — validación de la candidata de 8D (#1413)

El plan es [`plan-pruebas-8d.md`](../../docs/design/etapa-8/8d/plan-pruebas-8d.md) y el informe
[`validacion-8d.md`](../../docs/design/etapa-8/8d/validacion-8d.md). Corre sobre el laboratorio de
[`../e8b-qa`](../e8b-qa/README.md) con el adaptador real `claude-acp-0.108.0`, datos ficticios y una copia del login
que se borra al final. Los casos sin modelo están en `backend/src/acp/e8dQa.sqlite.test.ts` y en las suites de 8D.

```bash
export LAB=/tmp/st-tmp/e8d-qa/lab PORT_BASE=20100 RT=/tmp/st-tmp/e8d-qa/rt
bash ../acp-claude-lab/lab-claude.sh up ad52ae25 0.108.0          # R49: base v61 nueva
mkdir -p $LAB/home/.claude && cp ~/.claude/.credentials.json $LAB/home/.claude/
eval "export $(bash ../5d-sim/local/lab.sh env)"
(cd ../e8b-qa && node --no-warnings rc.mjs seed manager world statelink memwrite)
bash ../5d-sim/local/lab.sh be stop && node --no-warnings battery.mjs fp61
echo ACP_WAIT_POLL_MS=5000 >> $LAB/env.extra                       # la ronda del lector cada 5 s
bash ../5d-sim/local/lab.sh build <TARGET> && bash ../5d-sim/local/lab.sh be start   # y el sed de BG_CHECK_MS de lab-claude.sh
node --no-warnings battery.mjs mg1 setup seeds                    # MG1; Opus alto, P, regla del resumen; semillas de §4
node --no-warnings battery.mjs run UR1 10                         # y SI1 SI2 UR2 UR3 AP1–AP11 (AP4 con D8_TZ=Asia/Tokyo y Europe/Madrid)
RB_MIN=3 node --no-warnings battery.mjs rbPre                     # rollback: be stop, build ad52ae25, be start,
node --no-warnings battery.mjs rbOld                              #   esperar > 15 min pasada la hora;
node --no-warnings battery.mjs rbBack                             #   be stop, build <TARGET>, be start
node summary.mjs $LAB                                             # por caso: corridas, fallas, tokens por turno
```

| Archivo | Qué hace |
| --- | --- |
| `battery.mjs` | MG1, las semillas y los casos de §4 del plan, y el ensayo de rollback. Los ayudantes son los de `../e8b1a-qa/battery.mjs`; además, antes y después de cada turno, los recordatorios (`external_waits` `at`) y la regla del resumen |
| `summary.mjs` | Por caso: corridas, chequeos fallidos por nombre y tokens procesados por turno |

**Cómo corre un resumen:** el real. La regla de la persona arma la espera `digest`; el arnés corre su hora un minuto
atrás (la referencia guarda la regla) y la ronda del lector lo entrega. Cada corrida repone el marcador de A y C al
punto anterior a las semillas (lee lo mismo). Cada resumen corrido pasa a dos días atrás, porque si no el tope de 6
activaciones por día los retiene. **Los filtros automáticos marcan; el veredicto es la revisión a mano de cada
respuesta.**

**Límites:** los de `../e8b-qa`. Además, UR2 corre la última actividad de C a 24 h atrás antes de cada corrida, y eso se
ve en respuestas posteriores como una «[contradicción]» sobre la fecha de C.

**Limpieza:** `../acp-claude-lab/lab-claude.sh down` y borrar `/tmp/st-tmp/e8d-qa` entero.
