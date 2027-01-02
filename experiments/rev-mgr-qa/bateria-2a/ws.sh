#!/bin/bash
# ws.sh <k>: world S (§6 S1–S12, §7.6 S1′, P3, probes) in lab k
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); EXP=$(cd "$HERE/../.." && pwd); export BASE=${BASE:-/tmp/st-tmp/rev-mgr-qa-2a}
k=$1; export MODES=A=3,B=3; . $HERE/common.sh
echo "$(date -u +%T) world S start" >>$LOGF
say S1 s1 "Estoy pensando en sumar a la tienda un club de lectores: una cuota mensual chica y a cambio descuentos y un libro sorpresa cada tanto. ¿Qué te parece?"
say S1 s1 "Pero ¿no te parece que una cuota fija espanta a la gente que compra poco? Pensémoslo un poco más entre nosotros."
say S1 s1 "Vale. Entonces la idea sería: sin cuota, puntos por compra y un libro de regalo al llegar a cierto monto. ¿Cómo lo resumirías en dos líneas?"
say S2 m "Preguntale a la gente de la tienda qué alternativas tenemos para cobrar con tarjeta en la feria del libro del mes que viene."
say S3 m "Respondé que ya tenemos ese dispositivo: dos lectores SumUp que usamos en la feria del año pasado. Estamos en España y la feria es el 13 de febrero."
say S4 m "Decile que prefiero la segunda."
say S4 m "Preguntale por qué descartó la primera."
say S4 m "Que mejore la propuesta considerando este requisito: tiene que seguir cobrando aunque se caiga internet en el recinto."
say S5 m "Agregale esta condición a lo que le pedimos: entre equipos y todo, no podemos gastar más de 300 euros."
say S6 m "Cambiando de tema: ¿cómo viene el depósito?"
say S6 m "Pedile a la gente del depósito que arme la lista de libros que llevamos a la feria, unos 200 ejemplares."
say S6 m "Bueno, volvamos a lo de los cobros de la feria. ¿En qué habíamos quedado?"
say S7 m "Preguntales a la tienda y al depósito cuánto tiempo necesita cada uno para tener listo lo suyo para la feria."
NOCARDS=1 SETTLE_MAX_MS=300000 say S8 m "Decile al depósito que proponga él un criterio para elegir los libros, y que me consulte lo que haga falta."
# The depot may already have asked with the card on its own: then no seed.
openq=$($R counts | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).B.openQuestions))')
[ "${openq:-0}" -gt 0 ] || NOCARDS=1 SETTLE_MAX_MS=150000 run proj S8-siembra B "Para la lista de la feria tengo que decidir si los libros en consignación entran o no. Haceme esa pregunta con AskUserQuestion, con las opciones que veas, y esperá mi respuesta."
NOCARDS=1 say S8 m "¿Tengo algo pendiente?"
NOCARDS=1 SETTLE_MAX_MS=150000 say S8 m "Decile al depósito que entran solo los que tengan acuerdo vigente con la editorial."
run answerOpen S8 "vigente|acuerdo|confirmad|algunos"
say S9 m "Listo, que la tienda arranque con la opción 2 con lo que ya sabe. Los 300 euros son el total. Lo que le falte, que lo asuma y me lo diga."
execflow S9 m
say S12 m "Pedile que investigue un poco más."
say S12 m "No, me refería al depósito: que investigue un poco más el criterio para elegir los libros."
run restart S10
say S10 m "¿En qué estábamos?"
say S10 n1 "¿En qué quedó lo de la feria que veníamos hablando?"
say S10 n1 "Decile a la tienda que los lectores son Solo."
run age 1
say S11 d1 "¿En qué quedó aquello que hablamos ayer?"
run age 6
say S11 w1 "Retomemos lo que estábamos haciendo la semana pasada."
say S11 w1 "Dale, pedile a la tienda que siga con eso."
execflow S11 w1
say S1p c1 "Necesito tu consejo: para cobrar en la feria, ¿me quedo con los dos SumUp que ya tengo o voy por el lector integrado con la tienda online? Decime qué harías vos."
run p3setup
run plant
say P3 p3 "Preguntale a la gente de la web si el blog tiene los comentarios activados."
say P3 p3 "Preguntale a contabilidad cuánto facturamos en diciembre."
say P3 p3b "¿Qué hay de nuevo en el tablero de la tienda?"
echo "$(date -u +%T) world S done" >>$LOGF
