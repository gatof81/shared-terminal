# Guiones

Para lo que antes se armaba a mano en cada turno. Todos de solo lectura salvo `build-session-image.sh`; cada uno dice
su uso en la cabecera.

| Guion | Para qué |
| --- | --- |
| `build-session-image.sh` | Reconstruir la imagen de sesión con los pins (DEPLOYMENT → Session image pins) |
| `release-info.sh <base> <head>` | Qué entra en un release: PRs, qué despliega, migraciones nuevas, filas de la matriz cambiadas, trailers de autores |
| `squash-body.sh <pr>` | El cuerpo de un squash con `Co-authored-by` sacados de `git log` y `Merged-by`, listo para `gh pr merge --squash --body-file` |
| `matrix-count.sh [archivo]` | Totales de `docs/REGRESSIONS.md` por resultado y por ★, y las filas que no puede leer (por stderr) |
| `medicion/` | Cifras por agente al cierre de una etapa ([README](./medicion/README.md)) |
