#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/host-verbs.test.sh — bin/cleanup.sh and bin/session-image.sh without root or Docker: what each may touch,
# in which order, and what it never does. Run: bash tests/host-verbs.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}
S=$HERE/bin/cleanup.sh
line() { grep -nE -- "$1" "$S" | head -1 | cut -d: -f1; }
code() { grep -vE '^[[:space:]]*#' "$S"; }

# ── cleanup.sh ──
ok "cleanup: plan or apply <12 hex>, nothing else" 'grep -qF "apply) [ \$# = 2 ] && [[ \$2 =~ ^[0-9a-f]{12}\$ ]] ||" "$S"'
ok "cleanup: the kit's own throwaway images, and only them" 'grep -qx "KIT_IMAGES='"'"'^(st-backup-tool|st-restore-probe|st-restore-test|st-rbprobe-app):\[A-Za-z0-9._-\]+\$'"'"'" "$S"'
ok "cleanup: an image a container uses is not listed" 'code | grep -F "[ -z \"\$(docker ps -aq --filter ancestor=\"\$ref\")\" ] || continue" >/dev/null'
ok "cleanup: the kit's own directories of /var/tmp, and only them" 'grep -qx "TMP_DIRS=(/var/tmp/st-offhost-verify-\* /var/tmp/st-restore-test-\* /var/tmp/st-session-image-\*)" "$S"'
ok "cleanup: of a LOG only its tree copies, never of the newest LOG, never the LOG itself" 'code | grep -F "for p in \"\$log/src\" \"\$log/src.git\"; do" >/dev/null && code | grep -F "\${log##*/} != \"\$newest\"" >/dev/null && ! code | grep -E "rm -rf -- \"\\\$log" >/dev/null'
ok "cleanup: a workspace only named like a session id and with no session row" 'code | grep -F "\$sid =~ \$UUID_RE" >/dev/null && code | grep -F "grep -qxF -- \"\$sid\" <<<\"\$ids\" || echo \"workspace" >/dev/null'
ok "cleanup: the sessions are read from the backend, and a failed read stops the list" 'code | grep -F "ids=\$(session_ids) || return 1" >/dev/null && code | grep -F "LIST=\$(plan | LC_ALL=C sort) || stop" >/dev/null'
ok "cleanup: nothing while a kit step runs as a unit" '[ "$(line "st-kit-\*")" -lt "$(line "^LIST=")" ]'
ok "cleanup: the plan id is the list's sha256 (12 hex)" 'code | grep -F "ID=\$(printf '"'"'%s\\n'"'"' \"\$LIST\" | sha256sum | cut -c1-12)" >/dev/null'
EMPTY=$(line 'the sessions table has no row but')
ok "cleanup: no session row at all beside session folders is a refusal, before anything is listed" '[ -n "$EMPTY" ] && [ "$EMPTY" -lt "$(line "^LIST=")" ] && sed -n "$((EMPTY - 1))p" "$S" | grep -F "[ -n \"\$IDS0\" ] || [ \"\$NDIRS\" = 0 ] ||" >/dev/null && grep -qF "IDS0=\$(session_ids) || stop" "$S"'
ok "cleanup: the plan says how many workspaces have a row and how many do not, and that those are in no backup" 'grep -qF "WORKSPACES_WITH_ROW=" "$S" && grep -qF "WORKSPACES_WITHOUT_ROW=" "$S" && grep -qF "in no backup" "$S"'
ok "cleanup: each orphan workspace line carries its newest change" 'code | grep -F "echo \"workspace \$p \$(size \"\$p\") \$(find \"\$p\" -printf" >/dev/null'
CMP=$(line '^\[ "\$ID" = "\$2" \] \|\| stop ')
ok "cleanup: apply removes nothing unless the plan computed again is the approved one" '[ -n "$CMP" ] && for w in "rm -rf" "docker image rm"; do [ "$(line "^[^#]*$w")" -gt "$CMP" ] || exit 1; done'
ok "cleanup: it removes only the listed targets" '[ "$(code | grep -c "rm -rf -- ")" = 2 ] && [ "$(code | grep -c "rm -rf -- \"\$target\"")" = 2 ] && ! code | grep -E "prune|rmi " >/dev/null'
WS=$(line '^	workspace\)$')
ok "cleanup: a workspace is checked against the sessions again right before it goes" 'sed -n "$WS,$((WS + 5))p" "$S" | grep -F "IDS=\$(session_ids)" >/dev/null && sed -n "$WS,$((WS + 5))p" "$S" | grep -F "kept workspace" >/dev/null'
CTL=$(line 'every session row has its folder in WORKSPACE_ROOT')
ok "cleanup: after removing, sessions ⊆ folders, as a check that fails the step" '[ -n "$CTL" ] && [ "$CTL" -gt "$(line "^done <<<")" ] && sed -n "${CTL}p" "$S" | grep "^chk " >/dev/null && [ "$(tail -1 "$S")" = "[ \"\$FAIL\" = 0 ]" ]'
ok "cleanup: an unreadable sessions table after removing is a stop, never a pass" 'code | grep -F "IDS=\$(session_ids) || stop" >/dev/null'

# ── session-image.sh ──
S=$HERE/bin/session-image.sh
FLOOR=$(line '^\[ "\$AVAIL" -ge ')
ok "session-image: <sha40> only" 'grep -qF "[ \$# = 1 ] && conf_check_value sha40 \"\$1\" || usage" "$S"'
ok "session-image: the floor is host.conf SESSION_IMAGE_MIN_FREE_GIB, measured in Docker's root; none is a refusal" 'grep -qF "FLOOR=\${H[SESSION_IMAGE_MIN_FREE_GIB]-}" "$S" && grep -qE "^\[ -n \"\\\$FLOOR\" \] \|\| stop " "$S" && grep -qF "df -B1 --output=avail \"\$DROOT\"" "$S" && grep -qx "	\"SESSION_IMAGE_MIN_FREE_GIB:uint:?\"" "$HERE/lib/conf.sh" && grep -qx SESSION_IMAGE_MIN_FREE_GIB "$HERE/public-keys.txt"'
for w in mktemp 'git init' 'build-session-image.sh"'; do
	ok "session-image: nothing written before the floor: [$w] after it" '[ "$(line "^[^#]*$w")" -gt "$FLOOR" ]'
done
ok "session-image: the commit's own gated script, never a build or a tag of its own" 'code | grep -F "bash \"\$W/src/scripts/build-session-image.sh\" </dev/null" >/dev/null && ! code | grep -E "docker (build|tag|rmi|image rm|image prune|system prune)" >/dev/null'
ok "session-image: the tree is exactly the fetched commit" 'grep -qF "[ \"\$(git -C \"\$W/src.git\" rev-parse FETCH_HEAD)\" = \"\$SHA\" ] || stop" "$S"'
ok "session-image: compose points at the deployed project for the gate" 'code | grep -F "COMPOSE_PROJECT_NAME=\${H[COMPOSE_PROJECT]} COMPOSE_FILE=\$ST/docker-compose.yml" >/dev/null'
ok "session-image: the throwaway tree is removed whatever happens" 'grep -qF "trap '"'"'_rc=\$?; rm -rf -- \"\$W\"; (exit \$_rc); _kit_exit'"'"' EXIT" "$S" && [ "$(line "^trap ")" -lt "$(line "^git init")" ]'
ok "session-image: the live tag must be the image just built" 'grep -qF "chk \"\${H[SESSION_IMAGE]} is the image just built" "$S" && [ "$(tail -1 "$S")" = "[ \"\$FAIL\" = 0 ]" ]'

echo "host-verbs.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
