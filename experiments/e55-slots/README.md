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
