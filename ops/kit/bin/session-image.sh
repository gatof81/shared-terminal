#!/bin/bash
# session-image.sh — rebuild the session image from commit <sha> of main by the gated path the repo defines:
# that commit's own scripts/build-session-image.sh (images:pins GO before the build and again before the live tag
# moves; nothing is removed). st-ops `session-image <sha> <message>` runs it with the owner's `OK img-<sha7>`, once
# it checked that <sha> is on main's first parent with CI green; no argument of the caller reaches the build.
#
#   1. disk: SESSION_IMAGE_MIN_FREE_GIB (host.conf) free in Docker's root, measured before anything is written;
#   2. <sha> fetched by full sha from REPO_URL into a throwaway directory, its tree extracted (the deployed checkout
#      is not touched);
#   3. that tree's scripts/build-session-image.sh, with compose pointed at the deployed checkout (its project and
#      .env: the gate runs in the app container that serves the sessions);
#   4. SESSION_IMAGE is the image the script built (its candidate tag).
#
# Usage: bash bin/session-image.sh <sha40>
# Last line: RESULT session-image <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin session-image
[ $# = 1 ] && conf_check_value sha40 "$1" || usage "session-image.sh <sha40>"
SHA=$1
conf_file_safe "$KIT_ETC/host.conf" || usage "$KIT_ETC/host.conf must be root's and not writable by group/others"
conf_load "$KIT_ETC/host.conf" HOST_SCHEMA || usage "invalid $KIT_ETC/host.conf"
conf_into H
ST=${H[ST_DIR]}
FAIL=0

echo "── disk ──"
FLOOR=${H[SESSION_IMAGE_MIN_FREE_GIB]-}
[ -n "$FLOOR" ] || stop "host.conf has no SESSION_IMAGE_MIN_FREE_GIB (this build's disk floor): nothing written"
DROOT=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) && [[ $DROOT == /* ]] || stop "could not read Docker's root directory"
AVAIL=$(df -B1 --output=avail "$DROOT" | tail -1 | tr -d ' ')
[[ $AVAIL =~ ^[0-9]+$ ]] || stop "could not measure the free space of $DROOT"
[ "$AVAIL" -ge $((FLOOR * 1024 * 1024 * 1024)) ] ||
	stop "$DROOT has $((AVAIL / 1073741824)) GiB free, below the floor of $FLOOR GiB (SESSION_IMAGE_MIN_FREE_GIB): nothing written"
echo "  ok: $DROOT has $((AVAIL / 1073741824)) GiB free (floor $FLOOR GiB)"

echo "── the tree of ${SHA:0:12} ──"
W=$(mktemp -d /var/tmp/st-session-image-XXXXXX) || stop "mktemp"
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; rm -rf -- "$W"; (exit $_rc); _kit_exit' EXIT
git init -q --bare "$W/src.git" || stop "git init"
git -C "$W/src.git" fetch -q --depth=1 "${H[REPO_URL]}" "$SHA" || stop "fetch of $SHA failed"
[ "$(git -C "$W/src.git" rev-parse FETCH_HEAD)" = "$SHA" ] || stop "fetched commit is not $SHA"
mkdir "$W/src" && git -C "$W/src.git" archive "$SHA" | tar -x -C "$W/src" || stop "archive of $SHA failed"
test -f "$W/src/scripts/build-session-image.sh" || stop "$SHA has no scripts/build-session-image.sh"
BEFORE=$(docker image inspect "${H[SESSION_IMAGE]}" --format '{{.Id}}' 2>/dev/null || echo none)
echo "  ok: $SHA; ${H[SESSION_IMAGE]} is ${BEFORE:7:12} before the build"

echo "── scripts/build-session-image.sh of ${SHA:0:12} (gated by images:pins) ──"
# The script runs `docker compose exec -T app …` for its gate: compose has to find the deployed project (its file,
# its directory's .env), not the throwaway tree it was extracted to.
COMPOSE_PROJECT_NAME=${H[COMPOSE_PROJECT]} COMPOSE_FILE=$ST/docker-compose.yml \
	bash "$W/src/scripts/build-session-image.sh" </dev/null 2>&1 | tee "$W/build.out"
RC=${PIPESTATUS[0]}
[ "$RC" = 0 ] || stop "build-session-image.sh answered rc=$RC: per its own rule, nothing was moved past its gate"
CAND=$(sed -n 's/^OK: .* (candidate tag \(.*\) kept)$/\1/p' "$W/build.out" | tail -1)
[ -n "$CAND" ] || stop "build-session-image.sh printed no OK line"
AFTER=$(docker image inspect "${H[SESSION_IMAGE]}" --format '{{.Id}}' 2>/dev/null || echo none)
chk "${H[SESSION_IMAGE]} is the image just built ($CAND)" "$AFTER" "$(docker image inspect "$CAND" --format '{{.Id}}' 2>/dev/null || echo none)"
echo "  ${H[SESSION_IMAGE]}: ${BEFORE:7:12} -> ${AFTER:7:12} (nothing removed; running sessions keep their pinned image)"
[ "$FAIL" = 0 ]
