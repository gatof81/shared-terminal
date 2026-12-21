#!/usr/bin/env bash
# prs.sh <desde AAAA-MM-DD> [hasta AAAA-MM-DD] — exporta los PRs mergeados en ese tramo para rondas.mjs.
# uso: scripts/medicion/prs.sh 2026-12-14 > /tmp/…/prs.json
# La salida TIENE TEXTO (cuerpos y comentarios de los PRs): queda en /tmp; se publica solo lo que imprime rondas.mjs.
set -euo pipefail
DESDE=${1:?uso: prs.sh <desde> [hasta]}; HASTA=${2:-*}
FIELDS=number,title,body,createdAt,mergedAt,state,baseRefName,author,commits,comments,reviews,additions,deletions
gh pr list --state merged --search "merged:$DESDE..$HASTA" --limit 1000 --json number --jq '.[].number' |
	while read -r n; do gh pr view "$n" --json "$FIELDS"; done | jq -s .
