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
# restore-test's previous image containers: the real plan_containers and apply_container of bin/cleanup.sh, with
# remove_container (lib/common.sh), on a Docker double. $T/ps is what `docker ps -a` lists; `docker rm -f` removes the
# name from it unless $T/rm-keeps says so.
T=$(mktemp -d)
cct() { # $1 = shell body run after the functions are loaded
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
T=$2; OLDBOOT_RE=$(grep "^OLDBOOT_RE=" "$1/bin/cleanup.sh" | cut -d= -f2- | tr -d "'"'"'")
docker() { echo "$*" >>"$T/docker.log"; case $1 in
ps) [ -e "$T/ps-fails" ] && return 1; if [ "$2" = -aq ]; then n=${4#name=^/}; awk -v n="${n%\$}" "\$1 == n { print \$2 }" "$T/ps"; else cat "$T/ps"; fi ;;
rm) [ -e "$T/rm-keeps" ] && { echo "Error response from daemon: cannot kill" >&2; return 1; }; grep -v "^$3 " "$T/ps" >"$T/ps.new"; mv "$T/ps.new" "$T/ps" ;;
esac; }
eval "$(sed -n "/^plan_containers() {/,/^}/p; /^apply_container() {/,/^}/p" "$1/bin/cleanup.sh")"
eval "$3"' _ "$HERE" "$T" "$1"
}
printf '%s\n' "st-restore-test-prev-r51-20261229T010917Z sha256:aaa running" "st-restore-test-prev-x sha256:bbb running" "st-restore-test-prev-r51-20261229T010917Z-copy sha256:ccc exited" "st-0fc38090-58f sha256:ddd running" >"$T/ps"
ok "cleanup: the plan lists restore-test's previous image containers, by that exact name, with image and state" '[ "$(cct plan_containers)" = "container st-restore-test-prev-r51-20261229T010917Z 0 sha256:aaa running" ]'
ok "cleanup: the pattern is exactly st-restore-test-prev-r<n>-<UTC>" 'grep -qx "OLDBOOT_RE='"'"'^st-restore-test-prev-r\[0-9\]+-\[0-9TZ\]+\$'"'"'" "$S"'
# Every container name the kit creates and then removes (docker rm through remove_container): restore-test's previous
# image boot, as restore-test.sh builds it and as cleanup.sh's pattern accepts it, and the lab's. None may look like
# st-*-old-* or st-*-new-*: the host keeps containers with those names and refuses their rm.
kit_rm_names() {
	local REL=52 STAMP=20261230T010000Z OLDBOOT LAB_BASE=/x LAB_APP LAB_TOOL n re
	eval "$(grep -x "OLDBOOT=[^ ;]*" "$HERE/bin/restore-test.sh")"
	re=$(grep "^OLDBOOT_RE=" "$HERE/bin/cleanup.sh" | cut -d= -f2- | tr -d "'")
	[[ $OLDBOOT =~ $re ]] || { echo "restore-test's name does not fit cleanup's pattern: $OLDBOOT"; return 1; }
	eval "$(sed -n "/^lab_names() {/,/^}/p" "$HERE/lib/lab.sh")"
	lab_names demo
	for n in "$OLDBOOT" "$LAB_APP" "$LAB_TOOL"; do
		[ -n "$n" ] || return 1
		[[ $n == st-*-old-* || $n == st-*-new-* ]] && { echo "reserved name: $n"; return 1; }
	done
	return 0
}
ok "the containers the kit removes never have a name the host reserves (st-*-old-*, st-*-new-*)" 'kit_rm_names'
ok "cleanup: Docker that cannot be listed fails the plan" 'touch "$T/ps-fails"; cct plan_containers >/dev/null; rc=$?; rm -f "$T/ps-fails"; [ "$rc" = 1 ]'
ok "cleanup: plan() lists the containers and fails with them" 'code | sed -n "/^plan() {/,/^}/p" | grep -qxF "	plan_containers || return 1"'
out=$(cct 'apply_container st-restore-test-prev-r51-20261229T010917Z; echo rc=$?')
ok "cleanup: apply removes it, says so, and the other names stay" '[ "$(tail -1 <<<"$out")" = rc=0 ] && grep -qx "  removed container st-restore-test-prev-r51-20261229T010917Z" <<<"$out" && [ "$(cut -d" " -f1 "$T/ps" | paste -sd,)" = "st-restore-test-prev-x,st-restore-test-prev-r51-20261229T010917Z-copy,st-0fc38090-58f" ]'
rm -f "$T/docker.log"
out=$(cct 'apply_container st-0fc38090-58f; echo rc=$?; apply_container st-restore-test-prev-x; echo rc=$?')
ok "cleanup: apply never touches another name (a session, a near miss)" '[ "$(grep -c "^rc=1$" <<<"$out")" = 2 ] && ! grep -q "^rm " "$T/docker.log" 2>/dev/null && grep -q "^st-0fc38090-58f " "$T/ps"'
printf '%s\n' "st-restore-test-prev-r52-20261230T010000Z sha256:aaa running" >"$T/ps"; touch "$T/rm-keeps"; rm -f "$T/docker.log"
out=$(cct 'apply_container st-restore-test-prev-r52-20261230T010000Z; echo rc=$?')
ok "cleanup: a container that is not removed is a FAIL, with the error, never removed" '[ "$(tail -1 <<<"$out")" = rc=1 ] && grep -q "NOT REMOVED: container st-restore-test-prev-r52-20261230T010000Z" <<<"$out" && grep -q "cannot kill" <<<"$out" && grep -qx "  FAIL: could not remove container st-restore-test-prev-r52-20261230T010000Z" <<<"$out" && ! grep -q "^  removed" <<<"$out"'
ok "cleanup: apply sends a container line to apply_container, and its failure fails the step" 'code | grep -qxF "	container) apply_container \"\$target\" || FAIL=1 ;;"'
rm -rf "$T"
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
