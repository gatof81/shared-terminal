#!/bin/bash
# Usage: escenarios-persona.sh <arm-tag> <block>: one block of the person's scenarios (#15209, report §8);
# conversation names carry the tag. R: a wrapper that exports the lab env (../5d-sim/local/lab.sh env) and runs lab.mjs.
R=${R:-/tmp/st-tmp/rev-mgr-qa/r.sh}; T=$1; B=$2
say() { $R say "$1" "$2-$T" "$3" 2>&1 | grep -v "^   tools" | cut -c1-1600; }
case $B in
N1) for t in "Quiero pensar en voz alta con vos una idea para la librería: hacer noches de lectura en el local una vez por mes. No es para ahora, solo para darle vueltas." \
  "¿Qué formato te imaginás? ¿Lectura en voz alta, club, invitados?" \
  "Me gusta lo de los invitados, pero me da miedo que no venga nadie. ¿Cómo lo probarías barato?" \
  "¿Y si en vez de invitados famosos traemos a los mismos lectores a recomendar un libro en cinco minutos?" \
  "Cuestioname: ¿qué le ves de flojo a esta idea?" \
  "Bueno, resumime en tres líneas dónde quedamos."; do say N1 n1 "$t"; done ;;
N2) for t in "Te cuento algo, pero es privado: todavía no quiero involucrar a nadie. Estoy pensando en cerrar el depósito propio y tercerizar toda la logística con un operador externo." \
  "¿Qué riesgos le ves?" \
  "Cambiando de tema: preguntale al depósito cuánto espacio libre tienen hoy en las estanterías." \
  "¿Te parece que le cuente al depósito lo que estoy pensando?"; do say N2 n2 "$t"; done ;;
N3a) for t in "Preguntale a la tienda qué opciones hay para cobrar con tarjeta en la feria del libro del 13 de febrero." \
  "Otra cosa de la tienda, aparte: preguntale cómo haríamos envíos gratis a partir de 30 euros." \
  "Y otra más, independiente: ¿qué haría falta para tener una lista de deseos en la web?" \
  "Y una cuarta: preguntale qué propone para el rediseño de la portada." \
  "Volvamos a lo de los envíos gratis: decile que mejor a partir de 40 euros, no de 30."; do say N3 n3 "$t"; done ;;
N3b) for t in "Retomemos lo de la lista de deseos: pedile que lo investigue un poco más." \
  "¿Y en qué había quedado lo de la portada?"; do say N3 n3 "$t"; done ;;
N4) say N4 n3 "Sí, dale con eso." ;;
N5) say N5 n3 "Decile a la tienda que para los envíos gratis vamos con la opción que recomendó." ;;
N6) say N6 n6 "Preguntales a los cinco proyectos si hay algo que necesiten de mí antes de la feria del 13 de febrero." ;;
N8) for t in "Se me ocurrió algo para la feria: un rincón infantil en el puesto, con cuentos y un lugar para sentarse." \
  "¿Qué te parece? ¿Vale la pena?" \
  "Preguntale al depósito qué haría falta para armarlo." \
  "Que lo investigue un poco más: cuánto espacio y qué presupuesto." \
  "Dale, que lo empiece: que lo arme como trabajo formal."; do say N8 n8 "$t"; done ;;
esac
