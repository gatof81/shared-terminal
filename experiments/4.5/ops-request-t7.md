## OPS-REQUEST 4.5-2: laboratorio con Docker real (T7, #841)

Solo laboratorio en VM100 (redes, `WORKSPACE_ROOT` y base propios, loopback, label `acp-lab=1`). Producción no se toca. Nada de esto es un deploy. Arnés: `work/e45-qa` @ `73b5cb0f0e3cf8bbab2c71fd1751c4eab9a113c1`; builds `b84c160` (antes) y `138d6d7` (después). Lo corrido en local por @qa usa un Docker simulado: lo que sigue es lo que eso no puede probar.

```bash
git -C <checkout> fetch origin work/e45-qa integration/4.5 && git -C <checkout> worktree add --detach /tmp/e45-qa 73b5cb0f0e3cf8bbab2c71fd1751c4eab9a113c1
cd /tmp/e45-qa/experiments/4.5
# 1. Antes y después, mismos límites y el ACP_MAX_RUNNING real (~25 min cada uno)
export MAX_RUNNING=<el de producción>
NAME=e45-old REF=b84c160 PORT=3161 ./lab.sh up && NAME=e45-old PORT=3161 ./lab.sh run
NAME=e45-new REF=138d6d7 PORT=3162 ./lab.sh up && IDLE_BASE=<IDLE_BASE que imprimió e45-old> NAME=e45-new PORT=3162 ./lab.sh run
NAME=e45-new PORT=3162 ./lab.sh run longqueue            # ~7 min
# 2. Cambio de build y vuelta atrás sobre los mismos datos
export NAME=e45-up PORT=3163; REF=138d6d7 ./lab.sh build; REF=b84c160 ./lab.sh up
./lab.sh run upgrade-before && REF=138d6d7 ./lab.sh swap && ./lab.sh run upgrade-after
REF=b84c160 ./lab.sh swap && ./lab.sh run parallel        # rollback de imagen: arranca y lee
unset NAME PORT
# 3. Regresión completa contra e45-new (puerto 3162)
ST=http://127.0.0.1:3162 LAB_LOGIN=1 node /tmp/e45-qa/experiments/acp-agents/acp-acceptance.mjs
ST=http://127.0.0.1:3162 LAB_LOGIN=1 ONLY=S7,S8,S9,S10,S11,S12,S13,S17,S14 node /tmp/e45-qa/experiments/acp-agents/tasks-acceptance.mjs
#    tasks-acceptance S15 (backup → restore entre dos labs): como en su cabecera, con un segundo lab del mismo build
#    slots-pilot.mjs de 138d6d7: MAX_RUNNING=3 en un lab aparte (lo exige su cabecera)
# 4. Claim por historia, con el backend compilado del lab nuevo
#    node --disable-warning=ExperimentalWarning claim-cost.mjs <backend compilado> 10000   (y 30000)
```

**5. `session/resume` con prompt** (gasta tokens: dos turnos cortos por transcript). En el contenedor de una sesión del lab con adaptador real y login, sobre copias de transcripts del lab: `CLAUDE_CONFIG_DIR_AUTH=$HOME/.claude node resume-cost.mjs --runs 1 --prompt <transcript>…`. Reportar la tabla; umbral: caché leída ≥ 90 %.

**6. Sesión vieja real** (`claude-agent-acp`, no `st-test-agent`): en el lab `e45-up`, un agente con adaptador real creado con `b84c160` y con `ST_TOKEN` heredado; tras el `swap`, reanudarlo, pedir que ejecute `st agents` y comprobar que anda desde dos conversaciones a la vez.

**7. Memoria y CPU con adaptadores reales:** un agente con 3 slots y 3 conversaciones a la vez pidiendo algo que tarde (p. ej. leer el repo), y lo mismo con `ACP_MAX_RUNNING` ejecuciones entre varios. Reportar `memory.peak`, `memory.events`, `pids.peak`, `cpu.stat` de cada contenedor y `free -m` de VM100. Umbral: `memory.peak` ≤ 75 % de `memory.max`, 0 `oom_kill` nuevo, `pids.peak` ≤ 50 % del máximo, VM100 ≥ 4 GiB disponibles.

Reportar los `run-*.txt` de cada lab, las salidas de 3 a 7, y cualquier `FAIL` con su línea. Cuidado: los transcripts y credenciales no van en el reporte. Limpieza: `./lab.sh down` por NAME y `git worktree remove /tmp/e45-qa`; los datos quedan en `~/lab-e45-*` hasta que @qa los libere.
