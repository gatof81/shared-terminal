#!/usr/bin/env bash
# matrix-count.sh [archivo]  — totales de la matriz de regresión por resultado y por ★, sin contar a mano.
# Un `\|` es un | escapado dentro de una celda (GFM): se cambia por / antes de partir por columnas, o la fila tendría
# una columna de más. «PASS PARCIAL» cuenta como PASS, como en la matriz (párrafo de la 11.20).
F=${1:-docs/REGRESSIONS.md}
awk -F'|' '/^\| [0-9]+\.[0-9]+ / { gsub(/\\\|/, "/"); $0 = $0 }
/^\| [0-9]+\.[0-9]+ / && (NF == 13 || NF == 15) { print "revisar (columnas): " $2 > "/dev/stderr" }
/^\| [0-9]+\.[0-9]+ / && NF == 14 { r=$11; gsub(/^ +| +$/,"",r); k=r; sub(/ [0-9]{4}-.*/,"",k); if (k ~ /^PASS/) k="PASS"; if(k!~/^(PASS|FAIL|BLOCKED|NOT TESTED|NOT APPLICABLE)$/){k="(revisar fila)"; print "revisar: " $2 > "/dev/stderr"}; n[k]++; t++; if($10 ~ /★/){s[k]++; st++} }
END { printf "filas: %d (★ %d)\n", t, st; for(k in n) printf "  %-14s %4d   ★ %d\n", k, n[k], s[k]+0 }' "$F"
