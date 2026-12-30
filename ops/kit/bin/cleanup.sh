#!/bin/bash
# cleanup.sh — the host's leftovers of the kit and of deleted sessions, listed with their size (plan), and that exact
# list removed (apply). st-ops: `cleanup-plan` (no approval) and `cleanup <plan> <message>` with the owner's
# `OK clean-<plan>`: the plan id is 12 hex of the list's sha256, so the owner approves exactly what is removed.
#
# What can be on the list, and nothing else (every name is the kit's own, or a workspace nobody owns):
#   container <name> 0 <image> <state>  a container of restore-test's previous image (st-restore-test-prev-r<n>-<UTC>,
#                             that exact name) that its cleanup could not remove: it would fail the next 05-verify
#   image <ref> <bytes>       the kit's throwaway images (st-backup-tool, st-restore-probe, st-restore-test,
#                             st-rbprobe-app), when no container uses them
#   tmpdir <path> <bytes>     the kit's throwaway directories in /var/tmp (02b's download, restore-test's restore,
#                             session-image's tree)
#   logsrc <path> <bytes>     the target tree copies (src, src.git) of every LOG but the newest: 02 fetches them again;
#                             the LOG itself (the run's record) is never removed
#   workspace <path> <bytes> <newest change>  a directory of WORKSPACE_ROOT named like a session id with NO row in the
#                             sessions table (in no backup: removing it is final). Refused when the table has no row at
#                             all and there are session folders: that is a backend on another database, not orphans.
# Refused while a kit step runs as a unit (st-kit-*): its directory would be on the list. A workspace is checked again
# right before it is removed: a row that appeared meanwhile keeps it. After removing, the control "every session of
# the database has its folder on disk" (sessions ⊆ folders) runs and is a FAIL if it does not hold.
#
# Usage: bash bin/cleanup.sh plan            prints the list, then PLAN=<12 hex> (no list: PLAN=none)
#        bash bin/cleanup.sh apply <12 hex>  the plan computed again must be that one; then removes it
# Last line: RESULT cleanup <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin cleanup
MODE=${1-}
case $MODE in
plan) [ $# = 1 ] || usage "cleanup.sh plan | apply <12 hex>" ;;
apply) [ $# = 2 ] && [[ $2 =~ ^[0-9a-f]{12}$ ]] || usage "cleanup.sh plan | apply <12 hex>" ;;
*) usage "cleanup.sh plan | apply <12 hex>" ;;
esac
conf_file_safe "$KIT_ETC/host.conf" || usage "$KIT_ETC/host.conf must be root's and not writable by group/others"
conf_load "$KIT_ETC/host.conf" HOST_SCHEMA || usage "invalid $KIT_ETC/host.conf"
conf_into H
FAIL=0
KIT_IMAGES='^(st-backup-tool|st-restore-probe|st-restore-test|st-rbprobe-app):[A-Za-z0-9._-]+$'
TMP_DIRS=(/var/tmp/st-offhost-verify-* /var/tmp/st-restore-test-* /var/tmp/st-session-image-*)
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
SAFE_RE='^/[A-Za-z0-9._/:-]+$'
OLDBOOT_RE='^st-restore-test-prev-r[0-9]+-[0-9TZ]+$'

[ -z "$(systemctl list-units --plain --no-legend --state=active 'st-kit-*' 2>/dev/null)" ] ||
	stop "a kit step runs as a unit (st-kit-*): its files would be on the list; nothing listed or removed"
APP=$(app_id)
[ -n "$APP" ] || stop "no app container"
WR=$(docker inspect "$APP" --format '{{range .Mounts}}{{if eq .Destination "/var/shared-terminal/workspaces"}}{{.Source}}{{end}}{{end}}')
[[ $WR =~ $SAFE_RE && -d $WR ]] || stop "could not read WORKSPACE_ROOT from the app container's mount"
# Every session row's id (the backend answers: the list is never made from a database nobody reads right now).
session_ids() {
	local rows
	rows=$(q 'SELECT session_id FROM sessions ORDER BY session_id')
	[[ $rows == \[* ]] || return 1
	python3 -I -c 'import json,sys; [print(r["session_id"]) for r in json.loads(sys.argv[1])]' "$rows"
}
size() { du -sb -- "$1" 2>/dev/null | cut -f1; }
# restore-test's previous image containers, by that exact name only: `container <name> 0 <image> <state>`. The image and
# the state (running, exited…), never the status ("Up 14 hours"), so the plan does not change while it waits for its OK.
# Answers 1 if Docker cannot be listed.
plan_containers() {
	local out name img state
	out=$(docker ps -a --filter name=^/st-restore-test-prev- --format '{{.Names}} {{.Image}} {{.State}}') || return 1
	while read -r name img state; do
		[[ $name =~ $OLDBOOT_RE ]] && echo "container $name 0 $img $state"
	done <<<"$out"
	return 0
}
# apply_container <name>: removed and looked for after (remove_container); a name outside the pattern is never touched.
apply_container() {
	[[ $1 =~ $OLDBOOT_RE ]] || { echo "  FAIL: $1 is not a restore-test container: kept"; return 1; }
	remove_container "$1" && echo "  removed container $1" || { echo "  FAIL: could not remove container $1"; return 1; }
}

# The list: one `<kind> <target> <bytes>` line each, sorted, ASCII; a name outside SAFE_RE is never listed.
plan() {
	local ref id p sid ids log newest
	plan_containers || return 1
	docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "$KIT_IMAGES" | while read -r ref; do
		[ -z "$(docker ps -aq --filter ancestor="$ref")" ] || continue
		echo "image $ref $(docker image inspect "$ref" --format '{{.Size}}')"
	done
	for p in "${TMP_DIRS[@]}"; do
		[[ -d $p && ! -L $p && $p =~ $SAFE_RE ]] && echo "tmpdir $p $(size "$p")"
	done
	newest=$(find "$LOG_ROOT" -maxdepth 1 -type d -name 'st-deploy-r*' -printf '%f\n' | grep -E '^st-deploy-r[0-9]+-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z$' |
		sed -E 's/^(.*)-([0-9]{8}T[0-9]{6}Z)$/\2 \1-\2/' | LC_ALL=C sort | tail -1 | cut -d' ' -f2)
	for log in "$LOG_ROOT"/st-deploy-r*; do
		[[ -d $log && ! -L $log && $log =~ $LOG_RE && ${log##*/} != "$newest" ]] || continue
		for p in "$log/src" "$log/src.git"; do
			[[ -d $p && ! -L $p ]] && echo "logsrc $p $(size "$p")"
		done
	done
	ids=$(session_ids) || return 1
	for p in "$WR"/*; do
		sid=${p##*/}
		[[ -d $p && ! -L $p && $sid =~ $UUID_RE ]] || continue
		# Its newest change, so whoever approves sees how old it is (part of the list: a change makes another plan).
		grep -qxF -- "$sid" <<<"$ids" || echo "workspace $p $(size "$p") $(find "$p" -printf '%T@\n' 2>/dev/null | sort -n | tail -1 | cut -d. -f1 | xargs -r -I{} date -u -d @{} +%FT%TZ)"
	done
}
# A sessions table with no row while WORKSPACE_ROOT holds session folders is a backend on the wrong or an empty
# database (a bad DB_PATH, a restore halfway), not a host where every workspace is an orphan: listing them all would
# put every workspace on the plan, and a workspace without a row is in no backup.
uuid_dirs() { local p; for p in "$WR"/*; do [[ -d $p && ! -L $p && ${p##*/} =~ $UUID_RE ]] && echo "$p"; done; }
IDS0=$(session_ids) || stop "the sessions could not be read: nothing listed or removed"
NDIRS=$(uuid_dirs | grep -c .)
[ -n "$IDS0" ] || [ "$NDIRS" = 0 ] ||
	stop "the sessions table has no row but $WR holds $NDIRS session folders: the backend reads another database? nothing listed or removed"
LIST=$(plan | LC_ALL=C sort) || stop "the list could not be made (a read failed): nothing removed"
if [ -n "$LIST" ]; then ID=$(printf '%s\n' "$LIST" | sha256sum | cut -c1-12); else ID=none; fi

if [ "$MODE" = plan ]; then
	[ -z "$LIST" ] || printf '%s\n' "$LIST" | sed 's/^/  /'
	echo "TOTAL_BYTES=$(awk '{ s += $3 } END { print s + 0 }' <<<"$LIST")"
	ORPHANS=$(grep -c '^workspace ' <<<"$LIST")
	echo "WORKSPACES_WITH_ROW=$((NDIRS - ORPHANS))"
	echo "WORKSPACES_WITHOUT_ROW=$ORPHANS   (a workspace without a row is in no backup: removing it is final)"
	echo "PLAN=$ID"
	exit 0
fi

[ "$ID" = "$2" ] || stop "the host changed since the plan: it is now $ID, not $2 (run cleanup-plan again); nothing removed"
echo "── removing plan $ID ──"
while read -r kind target bytes _; do
	[ -n "$kind" ] || continue
	case $kind in
	# Sorted, `container` lines come first: the container mounts restore-test's directory in /var/tmp, also listed.
	container) apply_container "$target" || FAIL=1 ;;
	image) docker image rm "$target" >/dev/null && echo "  removed image $target ($bytes bytes)" || { echo "  FAIL: could not remove image $target"; FAIL=1; } ;;
	tmpdir | logsrc) rm -rf -- "$target" && echo "  removed $kind $target ($bytes bytes)" || { echo "  FAIL: could not remove $target"; FAIL=1; } ;;
	workspace)
		# Again, right before: a session created since the plan owns it now.
		if ! IDS=$(session_ids); then echo "  FAIL: the sessions could not be read: $target kept"; FAIL=1; continue; fi
		if grep -qxF -- "${target##*/}" <<<"$IDS"; then echo "  kept workspace $target: it has a session row now"; continue; fi
		rm -rf -- "$target" && echo "  removed workspace $target ($bytes bytes)" || { echo "  FAIL: could not remove $target"; FAIL=1; }
		;;
	*) echo "  FAIL: unknown kind $kind"; FAIL=1 ;;
	esac
done <<<"$LIST"

echo "── sessions of the database ⊆ folders on disk ──"
IDS=$(session_ids) || stop "the sessions could not be read after the cleanup: the control did not run"
MISSING=$(while read -r sid; do [ -z "$sid" ] || [ -d "$WR/$sid" ] || echo "$sid"; done <<<"$IDS" | head -10 | tr '\n' ' ')
chk "every session row has its folder in WORKSPACE_ROOT" "${MISSING:-none}" none
[ "$FAIL" = 0 ]
