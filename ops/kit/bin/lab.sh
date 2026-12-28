#!/bin/bash
# lab.sh — a lab on this host, for what a release must prove on production's real rows before it is deployed: a
# migration, the rollback over the new schema and the restore (st-ops `lab up|run|down <name> [<sha>]`; no approval:
# it writes nothing of production; one lab at a time and never with a production request active, which st-ops
# checks). Everything it creates is named stlab-<name>… AND labelled st-ops.lab=<name> (lib/lab.sh); it has no
# network or volume of its own.
#
#   up <name>         nothing of any lab on the host; LAB_MIN_FREE_GIB (host.conf) free in LAB_BASE, measured before
#                     anything is written; the newest backup on the host restored (`npm run restore`, the running
#                     image) into LAB_DIR (0700), and a backend of the running image started on it (its /health).
#   run <name> <sha>  the rehearsal on the lab's copy (st-ops checked <sha>: main's first parent, CI green):
#                     the floor again (the lab's backup doubles its workspaces); 1. the lab's backup, by its own backend;
#                     2. the image of <sha>, built from its tree; 3. that image booted on the copy (its boot migrates):
#                     /health, ledger at its last migration, integrity, foreign keys, what it changed in the schema
#                     (added, removed, the SQL before and after of what changed; printed, not a check),
#                     acp:invariants; 4. the previous
#                     image (the lab's, the one running when it went up) on the new schema: /health — the same
#                     boot_on_copy as restore-test's last step; 5. `npm run restore --force` of step 1's backup with the
#                     previous image, every table with the backup's rows, and its backend again: /health. The lab ends
#                     as it began (the previous image on the lab's data), and its backup is removed.
#   down <name>       exactly what has the lab's name and label (lib/lab.sh lab_objects), also after a failed up or
#                     run; anything with one mark and not the other is left and makes it FAIL.
# The one production value it reads is the app container's SECRETS_ENCRYPTION_KEY (copy_key, lib/common.sh), straight
# into a container's environment. No container of the lab gets the network or the Docker socket: its backend starts
# with the real database and its tokens, and must not reach GitHub, send a notification or start a session.
#
# Usage: bash bin/lab.sh up <name> | run <name> <sha40> | down <name>
# Last line: RESULT lab <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
# shellcheck source=lib/lab.sh
source "$KIT/lib/lab.sh"
kit_begin lab
MODE=${1-} NAME=${2-}
case $MODE in
up | down) [ $# = 2 ] ;;
run) [ $# = 3 ] && conf_check_value sha40 "$3" ;;
*) false ;;
esac && [[ $NAME =~ $LAB_NAME_RE ]] || usage "lab.sh up <name> | run <name> <sha40> | down <name>   (name: 1-12 of a-z 0-9)"
conf_file_safe "$KIT_ETC/host.conf" || usage "$KIT_ETC/host.conf must be root's and not writable by group/others"
conf_load "$KIT_ETC/host.conf" HOST_SCHEMA || usage "invalid $KIT_ETC/host.conf"
conf_into H
lab_names "$NAME"
LBL=(--label "$LAB_LABEL=$NAME")
FAIL=0

lab_floor() {
	local floor=${H[LAB_MIN_FREE_GIB]-} avail
	[ -n "$floor" ] || stop "host.conf has no LAB_MIN_FREE_GIB (the lab's disk floor): nothing written"
	avail=$(df -B1 --output=avail "$LAB_BASE" | tail -1 | tr -d ' ')
	[[ $avail =~ ^[0-9]+$ ]] || stop "could not measure the free space of $LAB_BASE"
	[ "$avail" -ge $((floor * 1073741824)) ] ||
		stop "$LAB_BASE has $((avail / 1073741824)) GiB free, below the floor of $floor GiB (LAB_MIN_FREE_GIB): nothing written"
	echo "  ok: $LAB_BASE has $((avail / 1073741824)) GiB free (floor $floor GiB)"
}
# restore <image> <backup dir inside the lab's containers or on the host as /bk> <log> [--force]: npm run restore into
# the lab's copy, in the lab's tool container (removed when it ends). Its answer is the restore's exit code: copy_run
# runs with LOG_LEVEL=warn, so the restore's info lines ("[restore] complete …") are never in <log>.
lab_restore() {
	local img=$1 log=$3 mounts=() force=()
	[ "${4-}" = --force ] && force=(--force)
	[[ $2 == /ws/* ]] || mounts=(-v "$2:/bk:ro")
	copy_run "$img" --name "$LAB_TOOL" "${LBL[@]}" --env-file <(copy_key) -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws \
		-v "$LAB_DIR/db:/db" -v "$LAB_DIR/ws:/ws" "${mounts[@]}" -- npm run -s restore -- "$([[ $2 == /ws/* ]] && echo "$2" || echo /bk)" "${force[@]}" >"$log" 2>&1
}
lab_app_ours() { [ "$(lab_label_of container "$LAB_APP")" = "$NAME" ]; }

case $MODE in
up)
	echo "── one lab at a time ──"
	ANY=$(lab_any)
	case $? in
	1) echo "  ok: nothing of a lab on this host" ;;
	0) printf '%s\n' "$ANY" | sed 's/^/  /' && stop "a lab, or what one left, is on this host: lab down <its name> first; nothing written" ;;
	*) stop "could not read Docker's containers and images: nothing written" ;;
	esac
	echo "── disk ──"
	lab_floor
	APP=$(app_id)
	[ -n "$APP" ] || stop "no app container"
	IMG=$(docker inspect "$APP" --format '{{.Image}}')
	[[ $IMG =~ ^sha256:[0-9a-f]{64}$ ]] || stop "could not read the app's image"
	WR=$(docker inspect "$APP" --format '{{range .Mounts}}{{if eq .Destination "/var/shared-terminal/workspaces"}}{{.Source}}{{end}}{{end}}')
	[[ $WR =~ ^/[A-Za-z0-9._/:-]+$ && -d $WR ]] || stop "could not read WORKSPACE_ROOT from the app container's mount"
	[ "$(copy_key | wc -l)" = 1 ] || stop "SECRETS_ENCRYPTION_KEY not found in the app container"
	BK=$(lab_backup "$WR") || stop "no backup with its manifest in $WR/.backups: nothing written"
	echo "── lab $NAME: $LAB_DIR ──"
	mkdir -m 0700 "$LAB_DIR" "$LAB_DIR/db" "$LAB_DIR/ws" || stop "mkdir $LAB_DIR"
	echo "$NAME" >"$LAB_DIR/.stlab"
	echo "$IMG" >"$LAB_DIR/base-image"
	echo "${BK##*/}" >"$LAB_DIR/backup"
	echo "── npm run restore of ${BK##*/} (the running image ${IMG:7:12}) ──"
	lab_restore "$IMG" "$BK" "$LAB_DIR/up-restore.log" ||
		stop "npm run restore failed (rc=$?): $(grep -vE '\[restore\] workspace ' "$LAB_DIR/up-restore.log" | tail -1 | cut -c1-200); lab down $NAME removes what was made"
	echo "  ok: restored into $LAB_DIR"
	echo "── the lab's backend ──"
	boot_on_copy "$LAB_APP" "$IMG" "$LAB_DIR/db" "$LAB_DIR/ws" "$LAB_DIR/up-boot.log" "${LBL[@]}" ||
		stop "the lab's backend did not start (up-boot.log); lab down $NAME removes what was made"
	chk "the lab's backend ${IMG:7:12} answers /health on the copy of ${BK##*/}" "$BOOTED" yes
	echo "  lab $NAME: $(du -sh "$LAB_DIR" 2>/dev/null | cut -f1) in $LAB_DIR"
	;;
run)
	SHA=$3
	lab_dir_ours "$NAME" || stop "no lab $NAME on this host (lab up $NAME)"
	lab_app_ours && [ "$(docker inspect "$LAB_APP" --format '{{.State.Running}}' 2>/dev/null)" = true ] ||
		stop "the lab's backend $LAB_APP is not running: lab down $NAME, then lab up $NAME"
	BASE=$(cat "$LAB_DIR/base-image")
	[[ $BASE =~ ^sha256:[0-9a-f]{64}$ ]] || stop "the lab has no base image"
	[ "$(copy_key | wc -l)" = 1 ] || stop "SECRETS_ENCRYPTION_KEY not found in the app container"
	echo "── disk, before the lab's backup ──"
	lab_floor
	STAMP=$(date -u +%Y%m%dT%H%M%SZ)
	OUT=$LAB_DIR/run-$STAMP
	LBK=stlab-run-$STAMP
	TIMG=$LAB_REPO:${SHA:0:12}
	mkdir "$OUT" || stop "mkdir $OUT"
	# The lab's backup doubles its workspaces, and the tree is the size of the repo: neither is kept, whatever happened.
	# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
	trap '_rc=$?; rm -rf -- "$LAB_DIR/ws/.backups/$LBK" "$OUT/src" "$OUT/src.git"; (exit $_rc); _kit_exit' EXIT

	echo "── 1. the lab's backup, by its own backend ──"
	# shellcheck disable=SC2016 # $1 belongs to the sh inside the container
	docker exec "$LAB_APP" sh -c 'unset BACKUP_GROUP_GID; exec npm run -s backup -- "$1"' sh "/ws/.backups/$LBK" >"$OUT/backup.log" 2>&1 </dev/null ||
		stop "the lab's backup failed (backup.log)"
	manifest_rows "$LAB_DIR/ws/.backups/$LBK" >"$OUT/manifest-rows.txt" 2>/dev/null && test -s "$OUT/manifest-rows.txt" ||
		stop "the lab's backup has no readable manifest"
	echo "  ok: $LBK"

	echo "── 2. the image of ${SHA:0:12} ──"
	git init -q --bare "$OUT/src.git" || stop "git init"
	git -C "$OUT/src.git" fetch -q --depth=1 "${H[REPO_URL]}" "$SHA" || stop "fetch of $SHA failed"
	[ "$(git -C "$OUT/src.git" rev-parse FETCH_HEAD)" = "$SHA" ] || stop "fetched commit is not $SHA"
	mkdir "$OUT/src" && git -C "$OUT/src.git" archive "$SHA" | tar -x -C "$OUT/src" || stop "archive of $SHA failed"
	docker build -q "${LBL[@]}" -t "$TIMG" "$OUT/src" >"$OUT/build.log" 2>&1 || stop "the image of $SHA did not build (build.log)"
	TMAX=$(ledger_versions_in_image "$TIMG" | tail -1)
	[[ $TMAX =~ ^[0-9]+$ ]] || stop "could not read the migrations of $TIMG"
	echo "  ok: $TIMG, migrations up to $TMAX"

	echo "── 3. the target's backend on the lab's copy (its boot migrates) ──"
	lab_app_ours && docker rm -f "$LAB_APP" >/dev/null || stop "could not stop the lab's backend"
	copy_schema "$BASE" "$LAB_DIR/db" >"$OUT/schema-before.jsonl" # for the schema's diff only: a failure is said there
	boot_on_copy "$LAB_APP" "$TIMG" "$LAB_DIR/db" "$LAB_DIR/ws" "$OUT/target-boot.log" "${LBL[@]}" || stop "the target did not start (target-boot.log)"
	chk "the target ${SHA:0:12} answers /health on the lab's copy (target-boot.log)" "$BOOTED" yes
	docker rm -f "$LAB_APP" >/dev/null || stop "could not stop the target's backend"
	copy_snapshot "$TIMG" "$LAB_DIR/db" >"$OUT/snap-migrated.txt" && test -s "$OUT/snap-migrated.txt" || stop "could not read the migrated copy"
	chk "ledger at the target's last migration" "$(snap_field ledger "$OUT/snap-migrated.txt")" "$TMAX $TMAX"
	chk "integrity_check after the migration" "$(snap_field integrity "$OUT/snap-migrated.txt")" ok
	chk "no foreign key violation after the migration" "$(snap_field fk "$OUT/snap-migrated.txt")" 0
	echo "── the schema: what the target's migration changed (read only, not a check) ──"
	copy_schema "$TIMG" "$LAB_DIR/db" >"$OUT/schema-migrated.jsonl"
	schema_diff "$OUT/schema-before.jsonl" "$OUT/schema-migrated.jsonl"
	copy_run "$TIMG" -v "$LAB_DIR/db:/db" -- npm run -s acp:invariants -- /db/db.sqlite --counts >"$OUT/invariants.txt" 2>&1
	RC=$?
	chk "acp:invariants: no violation (invariants.txt)" "rc=$RC" rc=0

	echo "── 4. the previous image ${BASE:7:12} on the new schema: the rollback ──"
	boot_on_copy "$LAB_APP" "$BASE" "$LAB_DIR/db" "$LAB_DIR/ws" "$OUT/rollback-boot.log" "${LBL[@]}" || stop "the previous image did not start (rollback-boot.log)"
	chk "the previous image ${BASE:7:12} answers /health on the migrated copy (rollback-boot.log)" "$BOOTED" yes
	docker rm -f "$LAB_APP" >/dev/null || stop "could not stop the previous image's backend"

	echo "── 5. the restore of $LBK (--force), then the lab's backend ──"
	lab_restore "$BASE" "/ws/.backups/$LBK" "$OUT/restore.log" --force ||
		stop "npm run restore failed (rc=$?): $(grep -vE '\[restore\] workspace ' "$OUT/restore.log" | tail -1 | cut -c1-200)"
	rm -f -- "$LAB_DIR"/db/db.sqlite.replaced-*
	copy_snapshot "$BASE" "$LAB_DIR/db" >"$OUT/snap-restored.txt" && test -s "$OUT/snap-restored.txt" || stop "could not read the restored copy"
	chk "integrity_check after the restore" "$(snap_field integrity "$OUT/snap-restored.txt")" ok
	chk "every table of the lab's backup with its rows" "$(rows_lost "$OUT/manifest-rows.txt" <(snap_field rows "$OUT/snap-restored.txt"))" ""
	boot_on_copy "$LAB_APP" "$BASE" "$LAB_DIR/db" "$LAB_DIR/ws" "$OUT/restored-boot.log" "${LBL[@]}" || stop "the lab's backend did not start after the restore"
	chk "the lab's backend answers /health on the restored copy (restored-boot.log)" "$BOOTED" yes
	echo "  results: $OUT"
	;;
down)
	echo "── lab $NAME: what has its name and its label ──"
	LIST=$(lab_objects "$NAME") || stop "could not read Docker's containers and images: nothing removed"
	[ -n "$LIST" ] || echo "  nothing of lab $NAME on this host"
	if grep -q '^keep ' <<<"$LIST"; then
		grep '^keep ' <<<"$LIST" | sed 's/^keep /  FAIL: kept /'
		FAIL=1
	fi
	# Containers first (they bind the directory and use the images), then images, then the directory.
	for kind in container image dir; do
		while read -r what k ref; do
			[ "$what" = own ] && [ "$k" = "$kind" ] || continue
			case $kind in
			container) docker rm -f "$ref" >/dev/null && echo "  removed container $ref" || { echo "  FAIL: could not remove container $ref"; FAIL=1; } ;;
			image) docker image rm "$ref" >/dev/null && echo "  removed image $ref" || { echo "  FAIL: could not remove image $ref"; FAIL=1; } ;;
			dir)
				SIZE=$(du -sh "$ref" 2>/dev/null | cut -f1)
				rm -rf -- "$ref" && echo "  removed $ref (${SIZE:-?})" || { echo "  FAIL: could not remove $ref"; FAIL=1; }
				;;
			esac
		done <<<"$LIST"
	done
	;;
esac
[ "$FAIL" = 0 ]
