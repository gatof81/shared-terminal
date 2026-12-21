#!/usr/bin/env bash
# matrix-count.sh [archivo]  — totales de la matriz de regresión por resultado y por ★, sin contar a mano.
F=${1:-docs/REGRESSIONS.md}
awk -F'|' '/^\| [0-9]+\.[0-9]+ / && NF>=14 { r=$11; gsub(/^ +| +$/,"",r); split(r,a," "); k=a[1]; if(a[1]=="NOT")k="NOT TESTED"; if(k!~/^(PASS|FAIL|BLOCKED|NOT TESTED|N\/A)$/){k="(revisar fila)"; id=$2; gsub(/ /,"",id); bad=bad" "id}; n[k]++; t++; if($10 ~ /★/){s[k]++; st++} }
END { printf "filas: %d (★ %d)\n", t, st; for(k in n) printf "  %-11s %4d   ★ %d\n", k, n[k], s[k]+0; if(bad) print "a revisar (un | de más o resultado ilegible):" bad }' "$F"
