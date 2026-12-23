# e8b-qa — validación de la release candidata de 8B (#1090)

El laboratorio de la tarea #1090, con el plan de [`plan-pruebas-8b.md`](../../docs/design/etapa-8/plan-pruebas-8b.md).
Todo corre en este contenedor, sin Docker y sin producción: el backend real de un ref, Docker y
GitHub simulados (`../5d-sim/local/lab.sh`, `../5d-sim/ghsim.mjs`) y el adaptador real
`claude-acp-0.108.0` para el Manager. Los datos son ficticios (Proyecto A/B/C, @arq-a, @dev-a,
@dev-b, @dev-c, tokens `LABFAKE8B…`).

```bash
export LAB=/tmp/st-tmp/e8b-qa/lab PORT_BASE=20800
bash ../5d-sim/local/lab.sh build <ref v58> ../../backend/node_modules && bash ../5d-sim/local/lab.sh reset
eval "export $(bash ../5d-sim/local/lab.sh env)"
node --no-warnings rc.mjs seed                        # datos comunes sobre v58 + huella
bash ../5d-sim/local/lab.sh be stop && node --no-warnings rc.mjs fp
bash ../5d-sim/local/lab.sh build <TARGET> ../../backend/node_modules && bash ../5d-sim/local/lab.sh be start
node --no-warnings rc.mjs migrated                    # v58 → 59 (presupuesto) y 60 (Manager), triggers, datos comunes intactos
# El Manager real: el runtime 0.108.0 en $LAB/ws/.acp-runtime (con el wrapper apuntando a este host,
# como hace ../acp-claude-lab/lab-claude.sh) y una COPIA del login en $LAB/home/.claude.
node --no-warnings rc.mjs manager world lm1 b6 attach statelink memory reset memwrite recovery
node --no-warnings rc.mjs vworld && BATTERY_TAG=sonnet-medium node --no-warnings rc.mjs battery
node --no-warnings rc.mjs rc8pre    # después: npm run backup, restore en un $LAB2 nuevo, rc8cmp y rc8after allí
```

| Fase | Casos del plan |
| --- | --- |
| `seed`, `fp`, `migrated` | migración desde una v58 fresca (RV7: el trigger existe), RG: datos comunes iguales fila por fila |
| `manager`, `world` | alta del Manager (F1), lista autorizada, escenario de A y centinelas de B |
| `lm1`, `b6`, `attach` | F-changes, MK (sin cambios), alcance (B sin autorizar), B6, adjunto real |
| `statelink`, `memory`, `reset`, `memwrite` | M3 con subcarpeta, M7, RL4, N′ (el enlace `~/.claude` que hace el entrypoint) |
| `recovery`, `recovery2`, `resumed` | RV1, RV4, RV5, RC1, RC3, perfil en sesión nueva, tras reiniciar el backend y reanudada |
| `vworld`, `battery` | ME5, ME6 (V2, V4a–c, SF-01, SF-08 con el modelo), ME2/ME3 por `usage_json` |
| `rc8pre`, `rc8cmp`, `rc8after`, `rc8mem` | RC8 y MK8 |
| `rv7mk` | RV7 y MK con el Manager real sobre el TARGET |
| `rb1`, `rbOld` (con el backend anterior), `rb4`, `rbRecover` (de vuelta en la candidata) | RB1–RB6, el procedimiento de DEPLOYMENT «Rolling back a release with the Manager» con sus dos lecturas y `manager_rollback_gate` |

El perfil sin el resto del sistema (ME1, B9f) se mide con `../e8-lab/profile.mjs`.

**Limitaciones del laboratorio:**

- El contenedor falso no corre el entrypoint de la imagen. `statelink` (y `rc8after` en el lab
  restaurado) hacen lo que hace él: `~/.claude` → `workspace/.st/claude-state`.
- La carpeta de memoria de Claude Code depende del `cwd`, que acá es una ruta absoluta del
  laboratorio. Entre dos laboratorios distintos cambia de nombre; en producción el `cwd` es siempre
  `/home/developer/workspace`.
- Lo que necesita un contenedor real (ME4 y la parte de contenedor de RC8) va por OPS-REQUEST.

**La copia del login.** No se renueva sola: el laboratorio se corre lejos de su `expiresAt`, y al
terminar se comprueba que `~/.claude/.credentials.json` del contenedor no cambió. El backup del
laboratorio lleva esa copia adentro, como avisa DEPLOYMENT: se borra con el laboratorio.

**Limpieza:** `../acp-claude-lab/lab-claude.sh down` en cada `$LAB`, y borrar los `$LAB` enteros,
con las bases, los workspaces, los backups y la copia del login.
