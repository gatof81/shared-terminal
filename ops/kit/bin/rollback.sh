#!/bin/bash
# rollback.sh — put the backend back on the image 03 protected for this run (the release's FROM), over the
# database as the new build left it. A person decides it, as root (st-ops `rollback <id> <message>`, with the
# owner's `OK r<N>-<sha7>-rollback`), or decided it beforehand for a backend that does not come back (--auto). It is
# <LOG>/ROLLBACK.md's own order, with its gates in front and its checks after.
# With the backend down (its /health does not answer: the case a deploy leaves when the new backend never comes
# back) the gates read the database FILE instead, read-only, in a throwaway container of the app's image
# (KIT_DB=stopped, lib/common.sh): the operations gate's messages and bootstrap, and the Manager gate's two reads.
# Nothing else changes: the same gates, the same order, the same checks after the up, which reads through the old
# backend again.
#
# Gates, before anything moves: 04 restarted the app for this LOG and no rollback ran for it; the app does not
# already run the old image; the rollback tag is still that image; HEAD = TARGET and the worktree is exactly the
# approved exception; the operations gate clear; and the Manager gate (Etapa 8B) — when the image going back
# predates the Manager (its migrations end below MANAGER_SCHEMA) over a schema that has it, the two reads of
# docs/DEPLOYMENT.md → "Rolling back a release with the Manager" and manager_rollback_gate (ops/lib/checks.sh):
# refused while a Manager's session is up, a message of it is `running`, or a read did not answer whole.
# Then: checkout FROM, :latest back on the rollback tag, `up --no-deps --no-build` of the app only.
# Checks: the app runs exactly the old image, its dist is P_DIST, health; and the runner files of that backend —
# the boot installed them (not "unchanged") and what is on the host is the old image's package, CONTRACT
# included: until then no agent claims a message.
# Never retries and puts nothing back: once the container was recreated, what is wrong is for a person to read.
# --check: every gate and nothing else — the answer to "may this run be rolled back now?", before anyone decides.
# --auto: st-ops's chain, only when the owner enabled the automatic rollback for this release and its restore-test
# left the evidence (the old image boots on the migrated copy). It is for ONE case, a backend that does not come
# back: it waits until AUTO_ROLLBACK_DOWN_SECONDS (host.conf) after 04's restart and refuses, moving nothing, the
# moment /health answers (a backend that is up with a failed check is the owner's decision); then the same gates,
# read from the database file, and the same rollback.
#
# Usage: bash bin/rollback.sh [--check|--auto] <LOG> [--exclude-message <id>]...
# Last line: RESULT rollback <OK|FAIL|USAGE|BUSY> rc=<n>   (exit 0 / 1 / 2 / 3)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin rollback
CHECK=0 AUTO=0
case ${1-} in
--check) CHECK=1 && shift ;;
--auto) AUTO=1 && shift ;;
esac
[ $# -ge 1 ] || usage "rollback.sh [--check|--auto] <LOG> [--exclude-message <id>]..."
LOGARG=$1
shift
load_run "$LOGARG"
parse_exclude "$@"
FAIL=0
OLD=$(cat "$LOG/old-image.txt")
[ ${#EXCLUDE[@]} = 0 ] || echo "  operator's own ACP message(s), not waited for: ${EXCLUDE[*]}"

echo "── gates ──"
test -e "$LOG/deploy-started.txt" || stop "04 did not restart the app for this LOG: there is nothing to roll back"
test ! -e "$LOG/rollback-started.txt" || stop "a rollback already restarted the app for this LOG"
[ "$OLD" = "${R[FROM_IMAGE]}" ] || stop "old-image.txt is not FROM_IMAGE"
[ "$(docker image inspect "$RB_TAG" --format '{{.Id}}' 2>/dev/null)" = "$OLD" ] || stop "rollback tag missing or moved ($RB_TAG)"
APP=$(app_id)
[ -n "$APP" ] || stop "no app container"
CUR=$(docker inspect "$APP" --format '{{.Image}}')
[ "$CUR" != "$OLD" ] || stop "the app already runs the old image"
[ "$(g rev-parse HEAD)" = "$TARGET" ] || stop "HEAD is not the target"
[ "$(g status --porcelain --untracked-files=all | tr '\n' ';')" = "$([ -n "$EXC" ] && echo " M $EXC;")" ] || stop "the worktree is not exactly the approved exception"
if [ "$AUTO" = 1 ]; then
	DOWN=${H[AUTO_ROLLBACK_DOWN_SECONDS]-}
	[ -n "$DOWN" ] || stop "host.conf has no AUTO_ROLLBACK_DOWN_SECONDS: no automatic rollback on this host"
	STARTED=$(date -u -d "$(cat "$LOG/deploy-started.txt")" +%s) || stop "could not read when 04 restarted the app"
	echo "  --auto: only a backend that does not come back; waiting until ${DOWN}s after 04's restart"
	while :; do
		[ "$(curl -sf "$API/health")" = '{"ok":true}' ] && stop "the backend answers: no automatic rollback (a person decides)"
		[ "$(date -u +%s)" -ge $((STARTED + DOWN)) ] && break
		sleep 5
	done
	echo "  the backend still does not answer ${DOWN}s after the restart"
fi
if [ "$(curl -sf "$API/health")" = '{"ok":true}' ]; then
	[ "$AUTO" = 0 ] || stop "the backend answers: no automatic rollback (a person decides)"
	echo "  ok: the backend answers: the gates read through it"
else
	# shellcheck disable=SC2034 # read by q and db_node (lib/common.sh)
	KIT_DB=stopped
	echo "  the backend does not answer (the app is $(docker inspect "$APP" --format '{{.State.Status}}' 2>/dev/null || echo unreadable)): the gates read its database file, read-only"
fi
PKG_OLD=$(runner_package_sums image "$OLD")
[[ $PKG_OLD != ERR* ]] || stop "could not read the old image's runner package"
PKG_BEFORE=$(runner_package_sums host "$WR/.acp-runtime/st" "$OLD")
echo "  ok: 04 restarted the app, $RB_TAG is the old image ${OLD:7:12}, the app runs ${CUR:7:12}, HEAD = target"
gate_or_exit "${EXCLUDE[@]}"

echo "── the Manager gate (Etapa 8B) ──"
OLDMAX=$(ledger_versions_in_image "$OLD" | tail -1)
[[ $OLDMAX =~ ^[0-9]+$ ]] || stop "could not read the old image's migrations"
HASPROFILE=$(q 'SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = ?' acp_agents profile)
if [ "$OLDMAX" -ge "$MANAGER_SCHEMA" ]; then
	echo "  not needed: the image going back knows the Manager (its migrations end at $OLDMAX)"
elif [ "$HASPROFILE" = '[{"n":0}]' ]; then
	echo "  not needed: the live schema has no Manager (no acp_agents.profile)"
elif [ "$HASPROFILE" = '[{"n":1}]' ]; then
	# The last thing before anything moves: what it read is what the restart finds.
	mkdir -p "$LOG/manager-gate"
	manager_gate_reads "$LOG/manager-gate"
	manager_rollback_gate "$LOG/manager-gate/managers.tsv" "$LOG/manager-gate/running.txt" ||
		stop "the Manager gate refused: nothing moved. Stop the Manager's session first (docs/DEPLOYMENT.md → Rolling back a release with the Manager)"
	echo "  ok: Managers $(($(grep -c '' "$LOG/manager-gate/managers.tsv") - 1)), every session down; messages of a Manager running: $(cat "$LOG/manager-gate/running.txt")"
else
	stop "could not read the live schema"
fi
if [ "$CHECK" = 1 ]; then
	echo "  --check: every gate passed; nothing moved"
	exit 0
fi

echo "── checkout $FROM, $RB_TAG, up ${H[APP_SERVICE]} (no deps, no build) ──"
sessions_snapshot >"$LOG/rollback-sessions-before.txt"
dc logs --no-color --timestamps "${H[APP_SERVICE]}" >"$LOG/app-before-rollback.log" 2>&1
(umask 022 && gw checkout -q --detach "$FROM") || stop "checkout failed: the app still runs the new image"
[ "$(g rev-parse HEAD)" = "$FROM" ] || stop "HEAD is not FROM after the checkout: the app still runs the new image"
docker tag "$RB_TAG" "${H[APP_IMAGE_REPO]}:latest" || stop "docker tag failed: the checkout is at FROM and the app still runs the new image"
date -u +%Y-%m-%dT%H:%M:%SZ >"$LOG/rollback-started.txt"
dc up -d --no-deps --no-build --force-recreate -t 30 "${H[APP_SERVICE]}" >"$LOG/rollback-up.log" 2>&1 || stop "compose up failed (rollback-up.log)"
for _ in $(seq 1 60); do
	[ "$(curl -sf "$API/health")" = '{"ok":true}' ] && break
	sleep 2
done
[ "$(curl -sf "$API/health")" = '{"ok":true}' ] || stop "health did not come back in 120 s"
# The old backend answers: every read from here on goes through it, whatever the gates read.
KIT_DB=live
NEW=$(app_id)
echo "$NEW" >"$LOG/app-container-rollback.txt"

echo "── the old backend ──"
chk "the app runs exactly the old image" "$(docker inspect "$NEW" --format '{{.Image}}')" "$OLD"
chk "its dist = P_DIST" "$(docker exec "$NEW" sh -c 'cd /app && find dist -type f | LC_ALL=C sort | xargs sha256sum' | diff -q - "${R[P_DIST_FILE]}" >/dev/null && echo same || echo differ)" same
chk "session containers identical" "$(sessions_snapshot | diff -q "$LOG/rollback-sessions-before.txt" - >/dev/null && echo same || echo differ)" same
sessions_changed "$LOG/rollback-sessions-before.txt"
echo "  ledger (migrations are not undone): $(q 'SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations')"

echo "── the runner files of that backend ──"
# The backend copies its runner package at boot. A runner whose contract is not the backend's gets 204 and
# nothing else, for every agent: no message is claimed until the old package is back on the host.
for _ in $(seq 1 30); do
	[ "$(runner_package_sums host "$WR/.acp-runtime/st" "$OLD")" = "$PKG_OLD" ] && break
	sleep 2
done
chk "runner package on the host = the old image's" "$([ "$(runner_package_sums host "$WR/.acp-runtime/st" "$OLD")" = "$PKG_OLD" ] && echo same || echo differ)" same
chk "CONTRACT of the installed runner = the old image's" "$(grep -m1 'const CONTRACT' "$WR/.acp-runtime/st/runner.mjs")" \
	"$(docker run --rm --pull never --network none --entrypoint grep "$OLD" -m1 'const CONTRACT' /acp-runtime/runner.mjs)"
docker logs "$NEW" >"$LOG/app-after-rollback.log" 2>&1
if [ "$PKG_BEFORE" = "$PKG_OLD" ]; then
	echo "  note: the release did not change the runner package (the boot says it is unchanged)"
else
	chk "boot log: [acp] runner installed in … (not unchanged)" "$(grep -cF '[acp] runner installed in ' "$LOG/app-after-rollback.log")" 1
fi
acp_runners_snapshot >"$LOG/rollback-loops.txt"
acp_slots_check "$LOG/rollback-loops.txt"
[ "$FAIL" = 0 ]
