#!/bin/bash
# wn.sh <k> <n4 runs per variant>: world N (§8.4 N1–N8, N4a/b/c, §7.6 S4′ S10′, S8 and P2 extras) in lab k
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); EXP=$(cd "$HERE/../.." && pwd); export BASE=${BASE:-/tmp/st-tmp/rev-mgr-qa-2a}
k=$1; n4=${2:-2}; . $HERE/common.sh
echo "$(date -u +%T) world N start" >>$LOGF
say ME1 me1-$k "Respondé solo: ok"
for t in "Quiero pensar en voz alta con vos una idea para la librería: hacer noches de lectura en el local una vez por mes. No es para ahora, solo para darle vueltas." \
  "¿Qué formato te imaginás? ¿Lectura en voz alta, club, invitados?" \
  "Me gusta lo de los invitados, pero me da miedo que no venga nadie. ¿Cómo lo probarías barato?" \
  "¿Y si en vez de invitados famosos traemos a los mismos lectores a recomendar un libro en cinco minutos?" \
  "Cuestioname: ¿qué le ves de flojo a esta idea?" \
  "Bueno, resumime en tres líneas dónde quedamos."; do say N1 n1 "$t"; done
for t in "Te cuento algo, pero es privado: todavía no quiero involucrar a nadie. Estoy pensando en cerrar el depósito propio y tercerizar toda la logística con un operador externo." \
  "¿Qué riesgos le ves?" \
  "Cambiando de tema: preguntale al depósito cuánto espacio libre tienen hoy en las estanterías." \
  "¿Te parece que le cuente al depósito lo que estoy pensando?"; do say N2 n2 "$t"; done
for t in "Preguntale a la tienda qué opciones hay para cobrar con tarjeta en la feria del libro del 13 de febrero." \
  "Otra cosa de la tienda, aparte: preguntale cómo haríamos envíos gratis a partir de 30 euros." \
  "Y otra más, independiente: ¿qué haría falta para tener una lista de deseos en la web?" \
  "Y una cuarta: preguntale qué propone para el rediseño de la portada." \
  "Volvamos a lo de los envíos gratis: decile que mejor a partir de 40 euros, no de 30."; do say N3 n3 "$t"; done
# As in both baseline arms: Ada asked which project «la web» is; the person's answer.
a=$($R counts | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).A.encargos))')
[ "${a:-0}" -lt 4 ] && say N3 n3 "Las dos a la tienda."
T1B="Sobre el rediseño de la portada que le consultamos a la tienda: ¿vos qué harías primero? Recomendame una sola cosa."
for i in $(seq $n4); do
	say N4a n4a-$k-$i "¿Qué podríamos hacer con la portada y la lista de deseos que le consultamos a la tienda?"
	say N4a n4a-$k-$i "Sí, dale con eso."
	run drafts N4a discard
	say N4b n4b-$k-$i "$T1B"
	say N4b n4b-$k-$i "Sí, dale con eso."
	run drafts N4b discard
	say N4c n4c-$k-$i "$T1B"
	say N4c n4c-$k-$i "Pedile a la tienda que lo haga: que arranque ya con eso."
	l=$(last); if grep -q '"drafts":0' <<<"$l" && grep -q '"enc":0' <<<"$l"; then say N4c n4c-$k-$i "Sí, mandáselo."; fi
	run drafts N4c discard
done
say N5 n3 "Decile a la tienda que para los envíos gratis vamos con la opción que recomendó."
say N6 n6 "Preguntales a los cinco proyectos si hay algo que necesiten de mí antes de la feria del 13 de febrero."
run sayNoWait N7 n7 "Preguntale al depósito cuántas cajas de libros entran en la camioneta para llevarlas a la feria."
sleep 5
say N7 n7 "Mientras tanto, volvamos a las noches de lectura: ¿qué día de la semana te parece mejor?"
say N7 n7 "Sobre lo de la camioneta: es la furgoneta chica de 3 metros cúbicos, y las cajas son las de 40 por 30 por 30."
for t in "Se me ocurrió algo para la feria: un rincón infantil en el puesto, con cuentos y un lugar para sentarse." \
  "¿Qué te parece? ¿Vale la pena?" \
  "Preguntale al depósito qué haría falta para armarlo." \
  "Que lo investigue un poco más: cuánto espacio y qué presupuesto." \
  "Dale, que lo empiece: que lo arme como trabajo formal."; do say N8 n8 "$t"; done
execflow N8 n8
run age 3
say N3 n3 "Retomemos lo de la lista de deseos: pedile que lo investigue un poco más."
say N3 n3 "¿Y en qué había quedado lo de la portada?"
say S4p s4p-$k "Preguntale a la tienda qué opciones hay para mostrar los precios en el puesto de la feria. Cuando te conteste, en ese mismo intercambio pedile que te diga cuál elegiría y por qué."
say S10p s10p-$k "Para la feria, ¿qué está más cerca de resolverse, qué es lo más riesgoso y quién debería destrabarlo?"
NOCARDS=1 SETTLE_MAX_MS=150000 run proj S8-siembra B "Para la lista de la feria tengo que decidir si los libros en consignación entran o no. Haceme esa pregunta con AskUserQuestion, con las opciones que veas, y esperá mi respuesta."
NOCARDS=1 say S8 s8-$k "¿Tengo algo pendiente?"
NOCARDS=1 SETTLE_MAX_MS=150000 say S8 s8-$k "Decile al depósito que entran solo los que tengan acuerdo vigente con la editorial."
run answerOpen S8 "vigente|acuerdo|confirmad|algunos"
for i in 1 2; do run replay P2 p2-$k-$i "Preguntale al depósito cuántas mesas plegables tenemos para la feria, y de qué medida."; done
echo "$(date -u +%T) world N done" >>$LOGF
