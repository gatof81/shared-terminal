#!/usr/bin/env bash
# squash-body.sh <pr>  — el cuerpo del squash según CLAUDE.md → Agent identification, listo para --body-file.
# Uso: squash-body.sh 1189 > /tmp/body && gh pr merge 1189 --squash --body-file /tmp/body
set -euo pipefail
PR=$1; read -r BASE HEAD < <(gh pr view "$PR" --json baseRefName,headRefName --jq '"\(.baseRefName) \(.headRefName)"')
git fetch -q origin "$BASE" "$HEAD"
gh pr view "$PR" --json body --jq .body | sed -e '/^— `@[a-z]*` (Shared Terminal)$/d' -e '/Generated with \[Claude Code\]/d' | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}'
echo
gh pr view "$PR" --json body --jq .body | grep -iE '^Co-Authored-By: ' || true
git log --format='Co-authored-by: %an <%ae>' "origin/$BASE..origin/$HEAD" | sort -u
echo "Merged-by: $(git config user.name)"
