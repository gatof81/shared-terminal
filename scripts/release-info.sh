#!/usr/bin/env bash
# release-info.sh <base> <head>  — qué entra en un release, sin modelo: PRs, qué despliega, migraciones, matriz, autores.
# Solo lee git. Ej.: release-info.sh origin/main origin/integration/e6
set -euo pipefail
B=$1; H=$2; R="$B..$H"
echo "## Release: $(git rev-parse --short "$B") → $(git rev-parse --short "$H") · $(git rev-list --count "$R") commits"
echo; echo "### PRs"
git log --reverse --format='%s' "$R" | sed -n 's/^\(.*\) (#\([0-9]\+\))$/- #\2 \1/p'
n=$(git log --format='%s' "$R" | grep -vcE '\(#[0-9]+\)$' || true); [ "$n" = 0 ] || echo "- ($n commits sin número de PR)"
echo; echo "### Qué despliega"
f=$(git diff --name-only "$B" "$H")
area(){ local c; c=$(grep -cE "$2" <<<"$f" || true); printf -- '- %s: %s\n' "$1" "$([ "$c" = 0 ] && echo no || echo "SÍ ($c archivos)")"; }
area "Backend (deploy con GO de la persona)" '^(backend/|acp-runtime/|Dockerfile|docker-compose|\.dockerignore$)'
area "Runner / st / skills (reinicia runners al quedar ociosos)" '^acp-runtime/'
area "Frontend (Cloudflare Pages)" '^frontend/'
area "Imagen de sesión (rebuild por scripts/build-session-image.sh)" '^session-image/'
area "Kit de operación" '^ops/'
area "CI" '^\.github/'
echo; echo "### Migraciones nuevas"
v=$(git diff "$B" "$H" -- backend/src/db.ts | sed -n 's/^+\s*version:\s*\([0-9]\+\),.*/v\1/p' | paste -sd' ' -)
echo "- ${v:-ninguna}"
echo; echo "### Matriz (docs/REGRESSIONS.md)"
echo "- filas cambiadas: $(git diff "$B" "$H" -- docs/REGRESSIONS.md | grep -cE '^\+\| [0-9]+\.[0-9]+ ' || true)"
echo; echo "### Autores (para los trailers del squash)"
# Solo los trailers: el autor de un squash en main es la cuenta de GitHub del owner, no un agente (CLAUDE.md →
# Agent identification). Un commit sin trailer no se adivina: va el agente que abrió su PR, a mano.
git log --format='%(trailers:key=Co-authored-by,valueonly)' "$R" | grep -v '^$' | sort -u | sed 's/^/Co-authored-by: /' || true
echo "Merged-by: $(git config user.name)"
