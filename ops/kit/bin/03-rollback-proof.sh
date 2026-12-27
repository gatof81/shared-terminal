#!/bin/bash
# 03-rollback-proof.sh — protect the running image with the rollback tag and PROVE, on this host's Docker and
# compose, that "retag + up --no-build" starts exactly that image id. The proof runs in an isolated throwaway
# compose project (st-rbprobe: sleep entrypoint, no network, no mounts); production only gains one tag.
# Writes <LOG>/ROLLBACK.md with the exact commands for this run.
#
# Usage: bash bin/03-rollback-proof.sh <LOG>
# Last line: RESULT 03-rollback-proof <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin 03-rollback-proof
[ $# = 1 ] || usage "03-rollback-proof.sh <LOG>"
load_run "$1"
FAIL=0
OLD=$(cat "$LOG/old-image.txt")
[ "$OLD" = "${R[FROM_IMAGE]}" ] || stop "old-image.txt is not FROM_IMAGE"

echo "── 1. protect the running image ──"
docker tag "$OLD" "$RB_TAG" || stop "docker tag"
chk "$RB_TAG = running image" "$(docker image inspect "$RB_TAG" --format '{{.Id}}')" "$OLD"
echo "$RB_TAG" >"$LOG/rollback-tag.txt"

echo "── 2. what compose starts for ${H[APP_SERVICE]} ──"
chk "compose project of the running app" "$(docker inspect "$(cat "$LOG/app-container-before.txt")" --format '{{index .Config.Labels "com.docker.compose.project"}}')" "${H[COMPOSE_PROJECT]}"
chk "image name compose uses for the app" "$(dc config --images 2>/dev/null | grep -xF -- "${H[APP_IMAGE_REPO]}" | head -1)" "${H[APP_IMAGE_REPO]}"
chk "app service has no explicit image/pull_policy" "$(dc config --format json 2>/dev/null | python3 -I -c 'import json,sys; a=json.load(sys.stdin)["services"][sys.argv[1]]; print(sorted(k for k in a if k in ("image","pull_policy")))' "${H[APP_SERVICE]}")" "[]"

echo "── 3. isolated proof (project st-rbprobe) ──"
P=$(mktemp -d)
cleanup() {
	docker compose -p st-rbprobe -f "$P/compose.yml" down >/dev/null 2>&1
	docker image rm st-rbprobe-app:latest >/dev/null 2>&1
	rm -rf "$P"
}
# Keep the step's own status for the result line: cleanup must not replace it.
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; cleanup; (exit $_rc); _kit_exit' EXIT
printf 'FROM scratch\n' >"$P/Dockerfile"
cat >"$P/compose.yml" <<'YML'
services:
  app:
    build: { context: . }
    entrypoint: ["sleep", "600"]
    network_mode: none
YML
pc() { docker compose -p st-rbprobe -f "$P/compose.yml" "$@"; }
img() { docker inspect "$(pc ps -q app)" --format '{{.Image}}'; }
OTHER=$(docker image inspect "${H[SESSION_IMAGE]}" --format '{{.Id}}')
docker tag "$OLD" st-rbprobe-app:latest
pc up -d --no-build app >"$LOG/rbprobe.log" 2>&1
chk "probe starts the tagged image (old app image)" "$(img)" "$OLD"
docker tag "$OTHER" st-rbprobe-app:latest
pc up -d --no-build app >>"$LOG/rbprobe.log" 2>&1
chk "re-tag + up --no-build recreates with the new id (simulated deploy)" "$(img)" "$OTHER"
docker tag "$RB_TAG" st-rbprobe-app:latest
pc up -d --no-build app >>"$LOG/rbprobe.log" 2>&1
chk "rollback tag + up --no-build brings back the EXACT old id" "$(img)" "$OLD"
pc down >>"$LOG/rbprobe.log" 2>&1
chk "probe removed" "$(docker ps -aq --filter label=com.docker.compose.project=st-rbprobe | wc -l)" 0

echo "── 4. production untouched ──"
chk "running app container unchanged" "$(app_id)" "$(cat "$LOG/app-container-before.txt")"
chk "${H[APP_IMAGE_REPO]}:latest still the running image" "$(docker image inspect "${H[APP_IMAGE_REPO]}:latest" --format '{{.Id}}')" "$OLD"
chk "session containers identical" "$(sessions_snapshot | diff -q "$LOG/sessions-before.txt" - >/dev/null && echo same || echo differ)" same
sessions_changed "$LOG/sessions-before.txt"

cat >"$LOG/ROLLBACK.md" <<MD
Rollback of the backend to P = ${FROM:0:7} (release R$REL's FROM; exact image $OLD), proven by 03-rollback-proof.sh.
Never automatic. The way: st-ops rollback <id> <message> (the owner's OK r$REL-${TARGET:0:7}-rollback), which runs
bash $KIT/bin/rollback.sh $LOG — the order below, with its gates in front (the operations gate and, going back to
a backend without the Manager, the two reads and manager_rollback_gate) and its checks after (image, dist, health,
the runner files of that backend). With the backend down the script reads those gates from the database file
itself. By hand only if the script cannot run; the Manager gate is then yours to run first: docs/DEPLOYMENT.md →
"Rolling back a release with the Manager (Etapa 8B)". Order:
  0. Gates first: bash $KIT/bin/01-preflight.sh is NOT needed, but the operations gate must be clear (no recreation,
     backup, bootstrap or exec in flight; no ACP message pending/running/uncertain), outside ${H[NIGHTLY_WINDOW_UTC]} UTC.
     .env needs no change unless this release changed it (the kit never does).
  1. git -c safe.directory=$ST -C $ST checkout -q --detach $FROM   # BEFORE up: compose uses P's config; never build from it
     (the worktree must stay exactly the approved exception: ${EXC:-none})
  2. docker tag $RB_TAG ${H[APP_IMAGE_REPO]}:latest        # without this, up --no-build starts the new image again
  3. cd $ST && docker compose -p ${H[COMPOSE_PROJECT]} up -d --no-deps --no-build --force-recreate -t 30 ${H[APP_SERVICE]}
  4. docker inspect ${H[APP_CONTAINER]} --format '{{.Image}}'   # must print $OLD
     docker exec ${H[APP_CONTAINER]} sh -c 'cd /app && find dist -type f | LC_ALL=C sort | xargs sha256sum' | diff -q - ${R[P_DIST_FILE]}
     curl -sf http://localhost:${RUN[API_PORT]}/health
$(rollback_data_text "$REL" "$(cat "$LOG/backup-dir.txt" 2>/dev/null)")
Frontend: Pages serves main independently; revert a frontend change with a PR, not with this.
ACP runners restart themselves into the runner of the restored image when idle (same ACP session).
MD
echo "  wrote $LOG/ROLLBACK.md"
[ "$FAIL" = 0 ]
