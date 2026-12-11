# Etapa 5.5 S12 (#305): slots, colas, trabajos y esperas externas

`s12.mjs` corre contra un laboratorio local (`../5d-sim/local/lab.sh`: Docker falso, GitHub simulado,
agente de prueba determinista). El bloque A de la 4.5 (`../4.5/e45.mjs`) corre en el mismo laboratorio.

    LAB=/tmp/e55s PORT_BASE=20400 ../5d-sim/local/lab.sh build origin/integration/e55 <node_modules>
    LAB=/tmp/e55s PORT_BASE=20400 ../5d-sim/local/lab.sh reset
    eval "export $(LAB=/tmp/e55s PORT_BASE=20400 ../5d-sim/local/lab.sh env)"; export PORT_BASE=20400
    RESULTS=/tmp/e55s/s12.json node --no-warnings s12.mjs [A1 B1 C5 …]

Bloques: A1 (reinicio del mismo build), B1–B10 (esperas × slots), C1–C7 (trabajos y worktrees),
D1–D8 (estados de mensajes, vistas, orden, idempotencia, adjuntos, avisos, requeue, doble claim),
E1–E2 (waitReason contra el claim). Toda evidencia sale de otra fuente que la llamada que actuó:
la base (solo lectura), /proc, git dentro de la sesión, los logs del runner.

`w339.mjs` (#339 sobre integration/e55): fuente de deploy por proyecto (#338: D1–D9) y «checks» con
CheckRun ocultos leídos por jobs de Actions + estado agregado (#263: H1–H12). Necesita el `ghsim.mjs`
con `/_sim/actions`, `/_sim/deploy` y `rollupState`.

    LAB=/tmp/e55m PORT_BASE=20300 ../5d-sim/local/lab.sh build origin/integration/e55
    LAB=/tmp/e55m PORT_BASE=20300 ../5d-sim/local/lab.sh reset
    eval "export $(LAB=/tmp/e55m PORT_BASE=20300 ../5d-sim/local/lab.sh env)"
    RESULTS=/tmp/e55m/w339.json node --no-warnings w339.mjs [D1 H3 …]

`w335.mjs` (#335): diagnóstico de acceso a GitHub por proyecto (X1–X7): rechazo al declarar, cierre
`access-unavailable` de lo abierto (una entrega en activo, suprimida en observar), 403 con
retry-after / 502 que no cierran nada, recálculo al cambiar el token o pasar a activo, y el motivo
en `st wait list`. Mismo laboratorio que `w339.mjs`.

`w350.mjs` (#284, #349, @architect #7185): el tablero por `st` (T12: cada subcomando de `st task`,
T13: archivar una épica hecha y `--undo`, T14: alcance aprobado por mensaje o pregunta de la
persona), P17 (crear proyecto idempotente por `clientRequestId`) y O18 (el control de `Origin` en
escrituras y en el upgrade de `/ws/acp`). Mismo laboratorio que `w339.mjs`.
