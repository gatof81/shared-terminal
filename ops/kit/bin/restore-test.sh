#!/bin/bash
# restore-test.sh — the release's pre-deploy backup (02's, <LOG>/backup-dir.txt) restored for real into a throwaway
# directory of this host, with an image of the TARGET built from 02's tree (<LOG>/src), then the target's own
# migration on that copy, twice, and the ACP invariants: what a release with a migration must prove on production's
# rows before its deploy, without them leaving the host and without touching the live database (st-ops
# `restore-test <id>`; no approval: it writes nothing of production).
#
#   1. disk: RESTORE_TEST_MIN_FREE_GIB (host.conf) free where it restores, measured before anything is written;
#   2. db:migrate-check on the backup (read-only mount), when the release has a MIGRATION;
#   3. npm run restore of the backup into <dest>/db and <dest>/ws (no network, no Docker socket);
#   4. the restored copy: integrity, the ledger at the backup's version, every table with the manifest's rows;
#   5. db:migrate on it: the ledger at the target's version, integrity, no foreign key violation, every table with
#      the rows it had (a table the release declares dropped excepted);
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
# happened.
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
[ "$AVAIL" -ge $((FLOOR * 1024 * 1024 * 1024)) ] ||
	stop "$BASE has $((AVAIL / 1073741824)) GiB free, below the floor of $FLOOR GiB (RESTORE_TEST_MIN_FREE_GIB): nothing written"
echo "  ok: $BASE has $((AVAIL / 1073741824)) GiB free (floor $FLOOR GiB)"

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT=$LOG/restore-test-$STAMP
DEST=$BASE/st-restore-test-r$REL-$STAMP
PROBE=st-restore-test:${TARGET:0:12}
OLDBOOT=st-restore-test-old-r$REL-$STAMP
mkdir "$OUT" || stop "mkdir $OUT"
mkdir -m 0700 "$DEST" "$DEST/db" "$DEST/ws" || stop "mkdir $DEST"
cleanup() {
	docker rm -f "$OLDBOOT" >/dev/null 2>&1
	rm -rf -- "$DEST"
	wait_image_unused "$PROBE" 60 >/dev/null 2>&1
	docker image rm "$PROBE" >/dev/null 2>&1
	echo "  removed $DEST, $PROBE and $OLDBOOT"
}
# Keep the step's own status for the result line: cleanup must not replace it.
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; cleanup; (exit $_rc); _kit_exit' EXIT

echo "── the target's image ──"
docker build -q -t "$PROBE" "$LOG/src" >"$OUT/build.log" 2>&1 || stop "the target image did not build (build.log)"
echo "  ok: $PROBE built from 02's tree of ${TARGET:0:12}"
key() { docker inspect "$(app_id)" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E '^SECRETS_ENCRYPTION_KEY=.'; }
[ "$(key | wc -l)" = 1 ] || stop "SECRETS_ENCRYPTION_KEY not found in the app container"
# probe <docker run options…> -- <command…>: the target's image, no network, the copy's directories mounted.
probe() {
	local opts=()
	while [ "$1" != -- ]; do opts+=("$1") && shift; done
	shift
	docker run --rm --pull never --network none --security-opt no-new-privileges -e NODE_ENV=production -e LOG_LEVEL=warn "${opts[@]}" "$PROBE" "$@" </dev/null
}
# The copy as numbers, one line each, sorted: every table's rows, every schema object's sql hashed, the ledger,
# integrity_check and the foreign key violations. Never a row or a value.
# shellcheck disable=SC2016 # JavaScript, not shell: its ${…} are template literals
SNAP_JS='const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync("/db/db.sqlite", { readOnly: true });
const { createHash } = require("node:crypto");
const out = [];
for (const o of d.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE ? ORDER BY type, name").all("sqlite_%")) {
	out.push(`schema ${o.type} ${o.name} ${createHash("sha256").update(o.sql ?? "").digest("hex").slice(0, 16)}`);
	if (o.type === "table") out.push(`rows ${o.name} ${d.prepare(`SELECT COUNT(*) AS n FROM "${o.name.replaceAll("\"", "\"\"")}"`).all()[0].n}`);
}
const l = d.prepare("SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations").all()[0];
out.push(`ledger ${l.v} ${l.n}`);
out.push(`integrity ${d.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check).join(",")}`);
out.push(`fk ${d.prepare("PRAGMA foreign_key_check").all().length}`);
d.close();
console.log(out.sort().join("\n"));'
snap() { probe -v "$DEST/db:/db" -- node --disable-warning=ExperimentalWarning -e "$SNAP_JS" 2>/dev/null; }
field() { sed -n "s/^$1 //p" "$2"; } # <kind> <snapshot>: the rest of each line of that kind

if [ "${R[MIGRATION]}" = none ]; then
	echo "── db:migrate-check: not run, the release has no migration ──"
else
	echo "── db:migrate-check on the backup (read-only) ──"
	probe -v "$BK:/backup:ro" -- npm run -s db:migrate-check -- /backup >"$OUT/migrate-check.txt" 2>&1
	RC=$?
	chk "db:migrate-check v${R[LEDGER_VERSION]} -> v${R[MIGRATION]} (migrate-check.txt)" "rc=$RC $(tail -1 "$OUT/migrate-check.txt" | cut -c1-80)" "rc=0 PASS"
fi

echo "── npm run restore of $(basename "$BK") ──"
probe --env-file <(key) -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws -v "$DEST/db:/db" -v "$DEST/ws:/ws" -v "$BK:/bk:ro" -- \
	npm run -s restore -- /bk >"$OUT/restore.log" 2>&1
grep -q '\[restore\] complete' "$OUT/restore.log" ||
	stop "npm run restore failed: $(grep -vE '\[restore\] workspace ' "$OUT/restore.log" | tail -1 | cut -c1-200)"
echo "  ok: restored into $DEST"

echo "── the restored copy ──"
snap >"$OUT/snap-restored.txt" && test -s "$OUT/snap-restored.txt" || stop "could not read the restored copy"
chk "integrity_check" "$(field integrity "$OUT/snap-restored.txt")" ok
chk "ledger at the backup's version" "$(field ledger "$OUT/snap-restored.txt")" "${R[LEDGER_VERSION]} ${R[LEDGER_VERSION]}"
python3 -I -c 'import json,sys; [print(k, v) for k, v in sorted(json.load(open(sys.argv[1]))["tables"].items())]' "$BK/manifest.json" >"$OUT/manifest-rows.txt" ||
	stop "could not read the manifest's tables"
# rows_lost <before> <after>: "<table> <rows>" of the first list that the second does not have exactly (at most 5).
rows_lost() { LC_ALL=C comm -23 <(LC_ALL=C sort "$1") <(LC_ALL=C sort "$2") | head -5 | tr '\n' ';'; }
chk "every table of the manifest with its rows" "$(rows_lost "$OUT/manifest-rows.txt" <(field rows "$OUT/snap-restored.txt"))" ""

echo "── db:migrate on the copy ──"
migrate() { # $1 = log file
	probe --env-file <(key) -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws -v "$DEST/db:/db" -v "$DEST/ws:/ws" -- npm run -s db:migrate >"$1" 2>&1 &&
		[ "$(tail -1 "$1")" = "done" ]
}
migrate "$OUT/migrate-1.log" || stop "db:migrate failed on the restored copy (migrate-1.log)"
snap >"$OUT/snap-migrated.txt" && test -s "$OUT/snap-migrated.txt" || stop "could not read the migrated copy"
chk "ledger at the target's version" "$(field ledger "$OUT/snap-migrated.txt")" "$(expected_ledger) $(expected_ledger)"
chk "integrity_check after the migration" "$(field integrity "$OUT/snap-migrated.txt")" ok
chk "no foreign key violation after the migration" "$(field fk "$OUT/snap-migrated.txt")" 0
# Rows are never lost by a migration: every table keeps its count, but one the release declares dropped.
field rows "$OUT/snap-restored.txt" | while read -r t n; do grep -qxF -- "$t" <<<"$(drops_tables)" || echo "$t $n"; done >"$OUT/rows-kept.txt"
chk "every table keeps its rows (but the declared drops)" "$(rows_lost "$OUT/rows-kept.txt" <(field rows "$OUT/snap-migrated.txt"))" ""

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
jwt() { echo "JWT_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"; }
# What a rollback starts: the previous backend over the schema this release leaves. Its boot writes into the copy
# (its own migrations find nothing to do, the runner files go to /ws), which is thrown away; no Docker socket, so its
# reconcile and its runners only log that Docker does not answer.
docker run -d --name "$OLDBOOT" --pull never --network none --security-opt no-new-privileges --env-file <(key; jwt) \
	-e NODE_ENV=production -e LOG_LEVEL=warn -e PORT=3001 -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws \
	-v "$DEST/db:/db" -v "$DEST/ws:/ws" "$OLD" >/dev/null 2>"$OUT/old-image-run.log" || stop "the previous image did not start (old-image-run.log)"
BOOTED=no
for _ in $(seq 1 60); do
	# shellcheck disable=SC2016 # JavaScript, not shell
	[ "$(docker exec "$OLDBOOT" node -e 'fetch("http://127.0.0.1:3001/health").then((r) => r.text()).then((t) => process.stdout.write(t), () => process.exit(1))' 2>/dev/null)" = '{"ok":true}' ] &&
		BOOTED=yes && break
	[ "$(docker inspect "$OLDBOOT" --format '{{.State.Running}}' 2>/dev/null)" = true ] || break
	sleep 2
done
docker logs "$OLDBOOT" >"$OUT/old-image-boot.log" 2>&1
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
