# qa-8c — validación de 8C, fases L y G (#1754)

Plan: compartido 2280 + adenda 2304. Informe: compartido 2315 (datos 2318). Laboratorio de
`../acp-claude-lab/lab-claude.sh` (backend real, Docker y GitHub simulados, runner real), sin Docker.

```bash
export LAB=/tmp/st-tmp/qa-8c/lab PORT_BASE=21900 RT=/tmp/st-tmp/qa-8c/rt
bash ../acp-claude-lab/lab-claude.sh up <TARGET> 0.108.0
LAB=/tmp/st-tmp/qa-8c/from PORT_BASE=21950 bash ../5d-sim/local/lab.sh build <FROM>   # fase G
FROM_SRC=/tmp/st-tmp/qa-8c/from/src ./patch-lab.sh && bash ../5d-sim/local/lab.sh be stop && bash ../5d-sim/local/lab.sh be start
mkdir -p $LAB/home/.claude && (umask 077; cp ~/.claude/.credentials.json $LAB/home/.claude/)
eval "export $(bash ../5d-sim/local/lab.sh env)"; export OUT=/tmp/st-tmp/qa-8c/out HOME_LAB_SH=$PWD/../5d-sim/local/lab.sh
node --no-warnings lab8c.mjs setup
node --no-warnings lab8c.mjs P1 P2 P5 C3 V3 V5 V7 V9 V10 V8 V4 V6 P3 V11r V11again
node --no-warnings lab8c.mjs G1pre && ./swap.sh from && node --no-warnings lab8c.mjs G1post && ./swap.sh target
node --no-warnings lab8c.mjs G2pre && ./swap.sh from && node --no-warnings lab8c.mjs G2post && ./swap.sh target
node --no-warnings lab8c.mjs V1 V11 C1 secrets          # Manager real: ~9 turnos + 2 de @arq-a
node --no-warnings lab8c.mjs UIpending                  # y ui8c.mjs con el frontend de la rama de la UI en vite PORT_BASE+20
bash ../acp-claude-lab/lab-claude.sh down               # y borrar /tmp/st-tmp/qa-8c (copia del login incluida)
```

| Archivo | Qué hace |
| --- | --- |
| `patch-lab.sh` | Parches solo del laboratorio: reglas por turno del agente de prueba, runtime `st-test-mgr` (Manager con guion), registro de encabezados y credencial del turno |
| `lab8c.mjs` | Los casos V1–V11, P1–P5, C1–C3, G1–G2 y la comprobación de secretos (sin imprimir valores) |
| `swap.sh` | Cambia el backend del laboratorio entre el TARGET y la imagen anterior sobre la misma base |
| `ui8c.mjs` | Capturas de la tarjeta de encargos en Chromium (escritorio y teléfono); no valida un iPhone |
