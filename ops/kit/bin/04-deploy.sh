#!/bin/bash
# 04-deploy.sh — the only step that changes production: checkout TARGET in the deployed checkout, build the app
# image, prove it is the clean build of the target (M) with the release's markers and migration step, run the
# new code's image-pin gate, then recreate the app container ONLY (`up --no-deps --no-build`).
#
# Gates, before anything moves: 02 complete; the NAS copy fully verified (02b); rollback tag on the running
# image; HEAD = FROM; worktree = the approved exception; sessions, MAIN Claude processes, app container, .env,
# compose environment and .env key names exactly as 01 recorded; the operations gate clear — under the backend's
# claim pause, which 04 orders first: pending messages wait for the new backend, and 04 waits up to
# CLAIM_DRAIN_SECONDS (host.conf) for the running ones to end (BUSY if they do not). A 04 that stops before the
# restart lifts the pause; the new backend starts without it.
# If a gate fails AFTER the checkout/build (re-checks before the restart), 04 puts the checkout back at FROM and
# :latest back on the running image before it exits: a FAIL or BUSY of 04 never leaves a half-prepared deploy.
# Never retries, never rolls back automatically once the container was recreated (see <LOG>/ROLLBACK.md).
#
# Usage: bash bin/04-deploy.sh --detach <LOG> [--exclude-message <id>]...   systemd unit (normal use)
#        bash bin/04-deploy.sh <LOG> [--exclude-message <id>]...            foreground
# Output when detached: <LOG>/04-deploy.out and <LOG>/04-deploy.result
# Last line: RESULT 04-deploy <OK|FAIL|USAGE|BUSY> rc=<n>   (exit 0 / 1 / 2 / 3). --detach: OK = the unit started.
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin 04-deploy
MODE=foreground
case ${1-} in
--detach) MODE=detach && shift ;;
--detached-child) MODE=child && shift ;;
esac
[ $# -ge 1 ] || usage "04-deploy.sh [--detach] <LOG> [--exclude-message <id>]..."
LOGARG=$1
shift
[ "$MODE" = child ] && child_result 04-deploy "$LOGARG"
load_run "$LOGARG"
parse_exclude "$@"
if [ "$MODE" = detach ]; then
	ARGS=()
	for x in "${EXCLUDE[@]}"; do ARGS+=(--exclude-message "$x"); done
	detach 04-deploy 3600 04-deploy.sh "$LOG" "${ARGS[@]}"
	exit 0
fi
test ! -e "$LOG/deploy-started.txt" || stop "04 already restarted the app for this LOG"
OLD=$(cat "$LOG/old-image.txt")
[ ${#EXCLUDE[@]} = 0 ] || echo "  operator's own ACP message(s), not waited for: ${EXCLUDE[*]}"

# ── After the checkout, any refusal first puts things back (checkout at FROM, :latest on the running image) ──
MOVED=0
put_back() {
	[ "$MOVED" = 1 ] || return 0
	echo "  putting back: checkout -> ${FROM:0:7}, ${H[APP_IMAGE_REPO]}:latest -> ${OLD:7:12}"
	(umask 022 && gw checkout -q --detach "$FROM") &&
		docker tag "$OLD" "${H[APP_IMAGE_REPO]}:latest" &&
		[ "$(g rev-parse HEAD)" = "$FROM" ] &&
		[ "$(docker image inspect "${H[APP_IMAGE_REPO]}:latest" --format '{{.Id}}')" = "$OLD" ] &&
		[ "$(g status --porcelain --untracked-files=all | tr '\n' ';')" = "$( [ -n "$EXC" ] && echo " M $EXC;")" ] && {
		echo "  ok: put back; production was not restarted"
		MOVED=0
		return 0
	}
	echo "  FAIL: could not put back the checkout/tag — follow $LOG/ROLLBACK.md steps 1-2 (no restart happened)"
	return 1
}
pstop() {
	echo "STOP: $*"
	put_back
	exit 1
}
pgate() {
	local rc=0
	claims_pause
	ops_gate_drained "${EXCLUDE[@]}" || rc=$?
	case $rc in
	0) return 0 ;;
	3)
		echo "BUSY: an incompatible operation is in flight"
		put_back || exit 1
		exit 3
		;;
	*) pstop "the operations gate could not decide (a probe failed)" ;;
	esac
}
expected_worktree() { [ -n "$EXC" ] && echo " M $EXC;"; }
# Also on a signal (unit stopped, RuntimeMaxSec) between the checkout and the restart.
# The pause is lifted only by a 04 that did not restart the app: the new backend starts without it.
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; put_back; [ -e "$LOG/deploy-started.txt" ] || claims_resume; (exit $_rc); _kit_exit' EXIT

echo "── gates ──"
test -s "$LOG/M-dist-all.txt" || stop "M-dist-all.txt missing (02 did not complete)"
grep -q '^PASS migration step' "$LOG/migrate-check.txt" 2>/dev/null || stop "02 did not confirm the migration step"
test -e "$LOG/offhost/DONE" || stop "NAS copy not finished (02b)"
awk -F'\t' -v n="$(basename "$(cat "$LOG/backup-dir.txt")")" 'NR==2 && $1==n && $4 ~ /^ok/ && $6=="ok" && $7=="identical" && $8 ~ /^ok/ && $9 ~ /without errors/ {ok=1} END {exit !ok}' "$LOG/offhost/results.tsv" ||
	stop "NAS copy not fully verified (offhost/results.tsv)"
echo "  ok: this run's backup copied, identical, downloaded and restored from the NAS"
[ "$(docker image inspect "$RB_TAG" --format '{{.Id}}' 2>/dev/null)" = "$OLD" ] && test -s "$LOG/ROLLBACK.md" || stop "rollback tag missing/moved or ROLLBACK.md missing (03)"
echo "  ok: rollback image protected ($RB_TAG)"
[ "$(g rev-parse HEAD)" = "$FROM" ] || stop "HEAD moved since the preflight"
[ "$(g status --porcelain --untracked-files=all | tr '\n' ';')" = "$(expected_worktree)" ] || stop "worktree changed since the preflight"
[ -z "$EXC" ] || [ "$(sha256sum "$ST/$EXC" | cut -d' ' -f1)" = "$(cat "$LOG/exception.sha256")" ] || stop "exception file changed"
APP=$(app_id)
[ "$APP" = "$(cat "$LOG/app-container-before.txt")" ] || stop "app container changed since the preflight"
sessions_snapshot | diff -q "$LOG/sessions-before.txt" - >/dev/null || { sessions_changed "$LOG/sessions-before.txt"; stop "session containers changed since the preflight"; }
main_procs | diff -q "$LOG/claude-main-before.txt" - >/dev/null || stop "a MAIN claude process changed since the preflight (someone started/stopped Claude in a pane): re-run 01"
[ "$(sha256sum "$ST/.env" | cut -d' ' -f1)" = "$(cat "$LOG/env-sha-before.txt")" ] || stop ".env changed since the preflight"
[ "$(env_key_names "$ST/.env" | tr '\n' ' ')" = "$(lst H ENV_KEY | LC_ALL=C sort | tr '\n' ' ')" ] || stop ".env key names differ from host.conf"
compose_env_snapshot | diff -q "$LOG/compose-env-before.txt" - >/dev/null || stop "compose's app environment changed since the preflight"
GL=${H[BACKUP_GROUP_LINE]}
[ "$(getent group "${GL%%:*}")" = "$GL" ] || stop "backup group not as host.conf says"
echo "  ok: checkout, exception, sessions, Claude processes, app container, .env, compose env, backup group as in 01"
claims_pause
gate_or_exit "${EXCLUDE[@]}"

echo "── checkout $TARGET ──"
gw fetch -q origin || stop "fetch"
g cat-file -e "$TARGET^{commit}" || stop "target commit missing after fetch"
g merge-base --is-ancestor "$TARGET" origin/main || stop "the target is not on origin/main"
# The build/config files that change must be exactly the ones the release declares (01 checked the same on a
# copy of the trees; this is the deployed repo itself): anything else stops here, before anything moves.
build_files_check g || stop "the build/config changes are not the declared ones: nothing moved"
MOVED=1
(umask 022 && gw checkout -q --detach "$TARGET") || pstop "checkout failed"
[ "$(g rev-parse HEAD)" = "$TARGET" ] || pstop "HEAD is not the target"
[ "$(g rev-parse 'HEAD^{tree}')" = "$(cat "$LOG/target-tree.txt")" ] || pstop "tree differs from the one 02 backed up with"
[ "$(g status --porcelain --untracked-files=all | tr '\n' ';')" = "$(expected_worktree)" ] || pstop "worktree after checkout is not exactly the exception"
[ -z "$EXC" ] || [ "$(sha256sum "$ST/$EXC" | cut -d' ' -f1)" = "$(cat "$LOG/exception.sha256")" ] || pstop "exception file changed by the checkout"
compose_env_snapshot >"$LOG/compose-env-checkout.txt"
# Exactly what 01 resolved from the target's compose, and before → after only by the declared keys.
diff -q "$LOG/compose-env-target.txt" "$LOG/compose-env-checkout.txt" >/dev/null || pstop "compose's app environment after the checkout is not the one 01 resolved from the target"
env_delta_check "compose app environment after the checkout" "$LOG/compose-env-before.txt" "$LOG/compose-env-checkout.txt" || pstop "compose's app environment after the checkout is not the declared change"
echo "  ok: HEAD = target, tree = 02's, exception intact, compose environment as declared"

echo "── build ${H[APP_SERVICE]} (no restart yet) ──"
# ST_BUILD_SHA (5C, #1019 E5-C1): the target's compose passes it as a build arg and the Dockerfile bakes it into
# the image; the backend answers it at GET /api/version and `st wait deploy <sha>` compares against it. Only
# this build gets it: no other compose call builds, and the shell's value wins over any .env line.
ST_BUILD_SHA=$TARGET dc build "${H[APP_SERVICE]}" >"$LOG/build.log" 2>&1 || pstop "build failed (build.log)"
NEWIMG=$(docker image inspect "${H[APP_IMAGE_REPO]}:latest" --format '{{.Id}}')
# An image that declares the variable must carry exactly the target; one that does not (a target before 5C)
# is only noted. Checked BEFORE any restart: a build path that lost the arg never reaches production.
BS=$(image_build_sha "$NEWIMG") || pstop "could not read the new image's environment"
case $BS in
absent) echo "  note: the target's image declares no ST_BUILD_SHA (a target before 5C): /api/version is not checked" ;;
"$TARGET") echo "  ok: the new image carries ST_BUILD_SHA = TARGET" ;;
*) pstop "the new image's ST_BUILD_SHA is '${BS}', not the target $TARGET" ;;
esac
if [ "$NEWIMG" = "$OLD" ]; then
	[ "${R[NEW_IMAGE]}" = may-equal ] || pstop "the build gave back the running image and NEW_IMAGE=must-differ"
	echo "  note: the build gave back the running image ${OLD:7:12} (NEW_IMAGE=may-equal: no backend change in this release)"
fi
[ "$(docker image inspect "$RB_TAG" --format '{{.Id}}')" = "$OLD" ] || pstop "rollback image lost by the build"
echo "  ok: built ${NEWIMG:7:12}; running image ${OLD:7:12} protected by $RB_TAG"

echo "── the new image = a clean build of the target, BEFORE any restart ──"
docker run --rm --network none --entrypoint sh "$NEWIMG" -c 'cd /app && find dist -type f | LC_ALL=C sort | xargs sha256sum' >"$LOG/new-image-dist-all.txt"
diff -q "$LOG/new-image-dist-all.txt" "$LOG/M-dist-all.txt" >/dev/null || {
	diff "$LOG/M-dist-all.txt" "$LOG/new-image-dist-all.txt" | head -20
	pstop "new image dist differs from the clean build of the target"
}
markers_check "$NEWIMG" || pstop "the new image lacks the release's backend markers"
[ "$(ledger_versions_in_image "$NEWIMG" | tail -1)" = "$(expected_ledger)" ] || pstop "the new image's highest migration is not $(expected_ledger)"
[ "$(q 'SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations')" = "[{\"v\":${R[LEDGER_VERSION]},\"n\":${R[LEDGER_VERSION]}}]" ] ||
	pstop "the live ledger is not exactly v${R[LEDGER_VERSION]}"
echo "  ok: dist = M ($(wc -l <"$LOG/new-image-dist-all.txt") files), markers present, migration step ${R[LEDGER_VERSION]} -> $(expected_ledger)"

echo "── the new code's image-pin gate, BEFORE any restart ──"
# Non-mutating by implementation: `images:pins status` lists containers and inspects images (GETs).
PT=$(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -c '^shared-terminal-session-pin:')
G=$(docker run --rm --network none -e WORKSPACE_ROOT="$WR" \
	-v /var/run/docker.sock:/var/run/docker.sock -v "$WR/.st-image-pins:$WR/.st-image-pins:ro" \
	--entrypoint node "$NEWIMG" dist/imagePinsCli.js status 2>&1)
RC=$?
echo "$G" >"$LOG/gate-pre.json"
SUM=$(pins_summary "$G")
echo "  gate (new code, before restart): rc=$RC $SUM"
[ "$RC" = 0 ] && [ "$SUM" = "$(pins_expected)" ] || pstop "the pin gate is not '$(pins_expected)'"
[ "$(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -c '^shared-terminal-session-pin:')" = "$PT" ] || pstop "the gate run created a pin tag"

echo "── re-check right before the restart ──"
[ "$(sha256sum "$ST/.env" | cut -d' ' -f1)" = "$(cat "$LOG/env-sha-before.txt")" ] || pstop ".env changed"
sessions_snapshot | diff -q "$LOG/sessions-before.txt" - >/dev/null || { sessions_changed "$LOG/sessions-before.txt"; pstop "session containers changed"; }
pgate
dc logs --no-color --timestamps "${H[APP_SERVICE]}" >"$LOG/app-before-up.log" 2>&1
echo "── up ${H[APP_SERVICE]} (no deps, no build) ──"
MOVED=0 # from here on a failure is a rollback decision (ROLLBACK.md), never an automatic put-back
# Written only now: a signal before this line puts things back, and the LOG must not then claim a restart.
date -u +%Y-%m-%dT%H:%M:%SZ >"$LOG/deploy-started.txt"
dc up -d --no-deps --no-build --force-recreate -t 30 "${H[APP_SERVICE]}" >"$LOG/up.log" 2>&1 || stop "compose up failed (up.log) — rollback is a separate decision: $LOG/ROLLBACK.md"
for _ in $(seq 1 60); do
	[ "$(curl -sf "$API/health")" = '{"ok":true}' ] && break
	sleep 2
done
# backend-down.txt tells st-ops's chain that the backend did not come back (its automatic rollback, if the owner
# enabled it, is a separate run of rollback.sh --auto that checks it again).
[ "$(curl -sf "$API/health")" = '{"ok":true}' ] || {
	date -u +%Y-%m-%dT%H:%M:%SZ >"$LOG/backend-down.txt"
	stop "health did not come back in 120 s — NOT rolling back here: $LOG/ROLLBACK.md"
}
NEW=$(app_id)
docker inspect "$NEW" --format '{{.Image}}' >"$LOG/new-image.txt"
echo "$NEW" >"$LOG/app-container-after.txt"
echo "  ok: backend healthy; container ${NEW:0:12}, image $(cut -c8-19 "$LOG/new-image.txt")"
[ "$(cat "$LOG/new-image.txt")" = "$NEWIMG" ] || stop "the recreated container does not run the image just built"
