#!/bin/bash
# restore-test.sh — the release's pre-deploy backup (02's, <LOG>/backup-dir.txt) restored for real into a throwaway
# directory of this host, with an image of the TARGET built from 02's tree (<LOG>/src), then the target's own
# migration on that copy, twice, and the ACP invariants: what a release with a migration must prove on production's
# rows before its deploy, without them leaving the host and without touching the live database (st-ops
# `restore-test <id>`; no approval: it writes nothing of production).
#
#   1. disk: RESTORE_TEST_MIN_FREE_GIB (host.conf) free where it restores, measured before anything is written, plus
#      what a 02b of this LOG still running has yet to write there (the two run side by side);
#   2. db:migrate-check on the backup (read-only mount), when the release has a MIGRATION;
#   3. npm run restore of the backup into <dest>/db and <dest>/ws (no network, no Docker socket);
#   4. the restored copy: integrity, the ledger at the backup's version, every table with the manifest's rows;
#   5. db:migrate on it: the ledger at the target's version, integrity, no foreign key violation, every table with
#      the rows it had (a table the release declares dropped excepted);
#      and what it changed in the schema: every object added or removed, and the SQL before and after of every one
#      changed (only printed; "no schema change" when there is none);
#   6. db:migrate again: nothing changes (schema, rows, ledger);
#   7. acp:invariants on the migrated copy: no violation;
#   8. the previous image (FROM_IMAGE, what a rollback goes back to) started on the migrated copy, without network
#      or the Docker socket: its /health has to answer. With that, every check above passed and a rollback that the
#      Manager gate does not concern (the previous image knows the Manager), it prints the release's evidence for an
#      automatic rollback, `ROLLBACK_EVIDENCE=yes image=<FROM_IMAGE> ledger=<v> manager-gate=not-needed`, and keeps it
#      in rollback-evidence.txt: st-ops offers the owner that option only with this line (ops/st-ops/README.md).
# The only production value it reads is the app container's SECRETS_ENCRYPTION_KEY (the restore refuses without
# the key that encrypted the backup), as 02b does, straight into the restore's environment: never printed or
# written; the previous image also gets a throwaway JWT_SECRET (it refuses to start without one), drawn here and
# never kept. The destination, the image and the previous image's container are removed at the end, whatever
# happened, and looked for after: one still there ends the step in FAIL, its evidence file withdrawn (a container
# left over would only fail 05-verify after the deploy).
#
# Usage: bash bin/restore-test.sh <LOG>
# Output: <LOG>/restore-test-<UTC>/ (build, restore and migration logs, the snapshots, the invariants' counts)
# Last line: RESULT restore-test <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin restore-test
[ $# = 1 ] || usage "restore-test.sh <LOG>"
load_run "$1"
FAIL=0
test -e "$LOG/backup-verified" && test -s "$LOG/backup-dir.txt" || stop "02 did not verify a backup for this LOG"
BK=$(cat "$LOG/backup-dir.txt")
test -f "$BK/manifest.json" || stop "the backup is no longer on the host ($BK): after 06 it is only on the NAS"
test -d "$LOG/src" || stop "02 left no target tree in the LOG ($LOG/src)"

echo "── disk ──"
FLOOR=${H[RESTORE_TEST_MIN_FREE_GIB]-}
[ -n "$FLOOR" ] || stop "host.conf has no RESTORE_TEST_MIN_FREE_GIB (this test's disk floor): nothing written"
BASE=/var/tmp
AVAIL=$(df -B1 --output=avail "$BASE" | tail -1 | tr -d ' ')
[[ $AVAIL =~ ^[0-9]+$ ]] || stop "could not measure the free space of $BASE"
# A 02b of this LOG still running writes in the same $BASE (offhost_reserve, lib/common.sh): its share goes on top.
OFFHOST=$(offhost_reserve "$BASE" "$BK") ||
	stop "02b-offhost is running for this LOG and what it has yet to write in $BASE could not be measured: nothing written"
NEED=$((FLOOR * 1024 * 1024 * 1024 + OFFHOST))
WITH=""
[ "$OFFHOST" = 0 ] || WITH=" plus $(((OFFHOST + 1073741823) / 1073741824)) GiB that 02b-offhost, still running for this LOG, has yet to write there"
[ "$AVAIL" -ge "$NEED" ] ||
	stop "$BASE has $((AVAIL / 1073741824)) GiB free, below the floor of $FLOOR GiB (RESTORE_TEST_MIN_FREE_GIB)$WITH: nothing written"
echo "  ok: $BASE has $((AVAIL / 1073741824)) GiB free (floor $FLOOR GiB$WITH)"

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT=$LOG/restore-test-$STAMP
DEST=$BASE/st-restore-test-r$REL-$STAMP
PROBE=st-restore-test:${TARGET:0:12}
# Not "-old-": the host reserves that pattern for containers it keeps, and refuses their rm.
OLDBOOT=st-restore-test-prev-r$REL-$STAMP
mkdir "$OUT" || stop "mkdir $OUT"
mkdir -m 0700 "$DEST" "$DEST/db" "$DEST/ws" || stop "mkdir $DEST"
# What it removes is said one by one, and only once it is gone (remove_container looks for the container after its
# rm); what it could not remove is said as NOT REMOVED and makes it answer 1: the trap then ends the step in FAIL even
# when every check passed, so a restore-test in OK never leaves anything behind (verify would fail on that container,
# and st-ops keeps the rollback evidence only of a run in OK).
cleanup() {
	# To the end: kit_begin's `exit 143` on a TERM, INT or HUP now would cut it before the container is gone.
	trap '' TERM INT HUP
	local gone=() err left=0
	remove_container "$OLDBOOT" && gone+=("$OLDBOOT") || left=1
	if rm -rf -- "$DEST"; then gone+=("$DEST"); else echo "  NOT REMOVED: $DEST" && left=1; fi
	wait_image_unused "$PROBE" 60 >/dev/null 2>&1
	if ! docker image inspect "$PROBE" >/dev/null 2>&1; then
		gone+=("$PROBE")
	elif err=$(docker image rm "$PROBE" 2>&1 >/dev/null); then
		gone+=("$PROBE")
	else
		echo "  NOT REMOVED: image $PROBE ($(tr '\n' ' ' <<<"$err"))" && left=1
	fi
	[ ${#gone[@]} = 0 ] || echo "  removed ${gone[*]}"
	[ "$left" = 0 ] && return 0
	echo "  FAIL: the cleanup left what is NOT REMOVED above on this host, and the step fails whatever its checks said: st-ops cleanup-plan lists it, cleanup <plan> removes it"
	# The evidence of an automatic rollback is only a run in OK's: the file of one that ends in FAIL is withdrawn (st-ops
	# reads the line only of a run in OK, record_evidence; the file must not say otherwise to whoever reads the LOG).
	if [ -e "$OUT/rollback-evidence.txt" ]; then
		rm -f -- "$OUT/rollback-evidence.txt" && echo "  rollback evidence withdrawn: $OUT/rollback-evidence.txt removed, the step fails"
	fi
	return 1
}
# Keep the step's own status for the result line; a cleanup that left something turns an OK into a FAIL (never the
# other way round).
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; cleanup || { [ "$_rc" != 0 ] || _rc=1; }; (exit $_rc); _kit_exit' EXIT

echo "── the target's image ──"
docker build -q -t "$PROBE" "$LOG/src" >"$OUT/build.log" 2>&1 || stop "the target image did not build (build.log)"
echo "  ok: $PROBE built from 02's tree of ${TARGET:0:12}"
[ "$(copy_key | wc -l)" = 1 ] || stop "SECRETS_ENCRYPTION_KEY not found in the app container"
# probe <docker run options…> -- <command…>: the target's image on the copy (copy_run, lib/common.sh).
probe() { copy_run "$PROBE" "$@"; }
snap() { copy_snapshot "$PROBE" "$DEST/db"; }

if [ "${R[MIGRATION]}" = none ]; then
	echo "── db:migrate-check: not run, the release has no migration ──"
else
	echo "── db:migrate-check on the backup (read-only) ──"
	probe -v "$BK:/backup:ro" -- npm run -s db:migrate-check -- /backup >"$OUT/migrate-check.txt" 2>&1
	RC=$?
	chk "db:migrate-check v${R[LEDGER_VERSION]} -> v${R[MIGRATION]} (migrate-check.txt)" "rc=$RC $(tail -1 "$OUT/migrate-check.txt" | cut -c1-80)" "rc=0 PASS"
fi

echo "── npm run restore of $(basename "$BK") ──"
# Decided by its exit code: probe runs with LOG_LEVEL=warn (copy_run), so "[restore] complete" is never in the log.
probe --env-file <(copy_key) -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws -v "$DEST/db:/db" -v "$DEST/ws:/ws" -v "$BK:/bk:ro" -- \
	npm run -s restore -- /bk >"$OUT/restore.log" 2>&1 ||
	stop "npm run restore failed (rc=$?): $(grep -vE '\[restore\] workspace ' "$OUT/restore.log" | tail -1 | cut -c1-200)"
echo "  ok: restored into $DEST"

echo "── the restored copy ──"
snap >"$OUT/snap-restored.txt" && test -s "$OUT/snap-restored.txt" || stop "could not read the restored copy"
schema() { copy_schema "$PROBE" "$DEST/db" >"$1"; } # its SQL, for the schema's diff only: a failure is said there
schema "$OUT/schema-restored.jsonl"
chk "integrity_check" "$(snap_field integrity "$OUT/snap-restored.txt")" ok
chk "ledger at the backup's version" "$(snap_field ledger "$OUT/snap-restored.txt")" "${R[LEDGER_VERSION]} ${R[LEDGER_VERSION]}"
manifest_rows "$BK" >"$OUT/manifest-rows.txt" ||
	stop "could not read the manifest's tables"
chk "every table of the manifest with its rows" "$(rows_lost "$OUT/manifest-rows.txt" <(snap_field rows "$OUT/snap-restored.txt"))" ""

echo "── db:migrate on the copy ──"
migrate() { # $1 = log file
	probe --env-file <(copy_key) -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws -v "$DEST/db:/db" -v "$DEST/ws:/ws" -- npm run -s db:migrate >"$1" 2>&1 &&
		[ "$(tail -1 "$1")" = "done" ]
}
migrate "$OUT/migrate-1.log" || stop "db:migrate failed on the restored copy (migrate-1.log)"
snap >"$OUT/snap-migrated.txt" && test -s "$OUT/snap-migrated.txt" || stop "could not read the migrated copy"
chk "ledger at the target's version" "$(snap_field ledger "$OUT/snap-migrated.txt")" "$(expected_ledger) $(expected_ledger)"
chk "integrity_check after the migration" "$(snap_field integrity "$OUT/snap-migrated.txt")" ok
chk "no foreign key violation after the migration" "$(snap_field fk "$OUT/snap-migrated.txt")" 0
# Rows are never lost by a migration: every table keeps its count, but one the release declares dropped and the
# ledger. schema_migrations gains one row per version applied, so its count changes by design whenever the release
# migrates; "ledger at the target's version" above already checks it exactly (its max and its count).
snap_field rows "$OUT/snap-restored.txt" | while read -r t n; do [ "$t" = schema_migrations ] || grep -qxF -- "$t" <<<"$(drops_tables)" || echo "$t $n"; done >"$OUT/rows-kept.txt"
chk "every table keeps its rows (but the declared drops)" "$(rows_lost "$OUT/rows-kept.txt" <(snap_field rows "$OUT/snap-migrated.txt"))" ""

echo "── the schema: what the migration changed (read only, not a check) ──"
schema "$OUT/schema-migrated.jsonl"
schema_diff "$OUT/schema-restored.jsonl" "$OUT/schema-migrated.jsonl"

echo "── db:migrate again: nothing to do ──"
migrate "$OUT/migrate-2.log" || stop "the second db:migrate failed (migrate-2.log)"
snap >"$OUT/snap-again.txt" && test -s "$OUT/snap-again.txt" || stop "could not read the copy after the second migration"
chk "the second migration changes nothing" "$(diff "$OUT/snap-migrated.txt" "$OUT/snap-again.txt" | grep -c '^[<>]')" 0

echo "── acp:invariants on the migrated copy ──"
probe -v "$DEST/db:/db" -- npm run -s acp:invariants -- /db/db.sqlite --counts >"$OUT/invariants.txt" 2>&1
RC=$?
chk "acp:invariants: no violation (invariants.txt)" "rc=$RC" rc=0

echo "── the previous image on the migrated copy ──"
OLD=$(cat "$LOG/old-image.txt")
[ "$OLD" = "${R[FROM_IMAGE]}" ] || stop "old-image.txt is not FROM_IMAGE"
# What a rollback starts: the previous backend over the schema this release leaves. Its boot writes into the copy
# (its own migrations find nothing to do, the runner files go to /ws), which is thrown away; no Docker socket, so its
# reconcile and its runners only log that Docker does not answer.
boot_on_copy "$OLDBOOT" "$OLD" "$DEST/db" "$DEST/ws" "$OUT/old-image-boot.log" || stop "the previous image did not start (old-image-boot.log)"
chk "the previous image ${OLD:7:12} answers /health on the migrated copy (old-image-boot.log)" "$BOOTED" yes
OLDMAX=$(ledger_versions_in_image "$OLD" | tail -1)
if [[ $OLDMAX =~ ^[0-9]+$ ]] && [ "$OLDMAX" -ge "$MANAGER_SCHEMA" ]; then
	MGR=not-needed
	echo "  ok: the Manager gate does not concern this rollback: the previous image knows the Manager (migrations up to $OLDMAX)"
else
	MGR=applies
	echo "  note: the Manager gate concerns this rollback (the previous image's migrations end at ${OLDMAX:-?}): no evidence for an automatic one"
fi
echo "  results: $OUT"
if [ "$FAIL" = 0 ] && [ "$BOOTED" = yes ] && [ "$MGR" = not-needed ]; then
	echo "ROLLBACK_EVIDENCE=yes image=$OLD ledger=$(expected_ledger) manager-gate=not-needed" | tee "$OUT/rollback-evidence.txt"
fi
[ "$FAIL" = 0 ]
