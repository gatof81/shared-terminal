#!/bin/bash
# 02b-offhost.sh — copy this run's pre-deploy backup to the NAS and prove what the NAS stores: inventory →
# local check → copy (never --delete, never overwrite: --ignore-existing, no --partial) → the NAS's own
# checksums → download it back and sha256 every file → RESTORE that download for real (npm run restore with an
# image of the target, into a throwaway destination, no network). Destination: <NAS_DEST>/<NAS_MANUAL_DIR>/<backup>/ (outside the nightly's retention).
# NAS_DEST is read from the nightly's config (host.conf NAS_CONF), never from anywhere else.
#
# Usage: bash bin/02b-offhost.sh --detach <LOG>     start it as a systemd unit (normal use) and return
#        bash bin/02b-offhost.sh <LOG>              run it in the foreground
# Output: <LOG>/offhost/{log.txt,results.tsv,DONE}; detached: also <LOG>/02b-offhost.out and .result
# Last line: RESULT 02b-offhost <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2). --detach: OK = the unit started.
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin 02b-offhost
MODE=foreground
case ${1-} in
--detach) MODE=detach && shift ;;
--detached-child) MODE=child && shift ;;
esac
[ $# = 1 ] || usage "02b-offhost.sh [--detach] <LOG>"
[ "$MODE" = child ] && child_result 02b-offhost "$1"
load_run "$1"
test -s "$LOG/backup-dir.txt" && test -s "$LOG/st-control-copy-dir.txt" || stop "02 did not complete for this LOG"
NAS=$(nas_host) || stop "NAS_DEST in ${H[NAS_CONF]} missing or not user@host[:.]"
if [ "$MODE" = detach ]; then
	detach 02b-offhost 10800 02b-offhost.sh "$LOG"
	exit 0
fi

export LC_ALL=C
SRC=$(cat "$LOG/backup-dir.txt")
NAME=$(basename "$SRC")
OUT=$LOG/offhost
test ! -e "$OUT/DONE" || stop "02b already completed for this LOG"
mkdir -p "$OUT"
VERIFY=/var/tmp/st-offhost-verify-r$REL-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -m 0700 "$VERIFY" || stop "mkdir $VERIFY"
E=$(nas_ssh)
DEST=${H[NAS_MANUAL_DIR]}/$NAME
SID=${H[RESTORE_TEST_SESSION]}
RES=$OUT/results.tsv
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$OUT/log.txt"; }
printf 'backup\tbytes\tfiles\tlocal_check\tnas_location\tcopy\tnas_checksum\tnas_download_sha256\trestore_test\n' >"$RES"

# check_backup <dir> — the npm-run-backup format (manifest version 2), read-only: db.sqlite against the
# manifest's bytes and sha256, tarballs readable with their counts.
check_backup() {
	python3 -I - "$1" <<'PY'
import hashlib, json, os, subprocess, sys
d = sys.argv[1]
m = json.load(open(os.path.join(d, "manifest.json")))
assert m.get("version") == 2 and m.get("tables")
dbf = os.path.join(d, "db.sqlite")
assert os.path.getsize(dbf) == m["database"]["bytes"], "db.sqlite bytes"
h = hashlib.sha256()
with open(dbf, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""): h.update(chunk)
assert h.hexdigest() == m["database"]["sha256"], "db.sqlite sha256"
ws = os.path.join(d, "workspaces")
assert sorted(os.listdir(ws)) == sorted(f"{s}.tar.gz" for s in m["workspaces"])
for sid, w in m["workspaces"].items():
    p = os.path.join(ws, f"{sid}.tar.gz"); assert os.path.getsize(p) == w["tarBytes"], sid
    r = subprocess.run(["tar", "-tzf", p], capture_output=True)
    assert r.returncode == 0 and not r.stderr, f"{sid} unreadable"
    assert len([x for x in r.stdout.split(b"\n") if x]) == w["fileCount"], f"{sid} count"
print(f"manifest {m['createdAt']} schema {m['schemaVersion']} tables {len(m['tables'])} workspaces {len(m['workspaces'])}")
PY
}

log "== $NAME -> NAS ./$DEST/"
INV=$OUT/$NAME.INVENTORY.sha256
BYTES=$(du -sb "$SRC" | cut -f1)
FILES=$(find "$SRC" -type f | wc -l)
(cd "$SRC" && find . -type f -print0 | sort -z | xargs -0 sha256sum) >"$INV"
LC=$(check_backup "$SRC" 2>&1 | tail -1)
[[ $LC == manifest* ]] && LC="ok ($LC)" || LC="FAILED: $LC"
log "local check: $LC"
# ./<manual>/ itself: rsync creates only the last path component (the NAS runs rsync 3.1.2: no --mkpath).
EMPTY=$OUT/empty
mkdir -p "$EMPTY"
rsync -rlt --ignore-existing --chmod=D0700 -e "$E" "$EMPTY/" "$NAS:./${H[NAS_MANUAL_DIR]}/" >>"$OUT/log.txt" 2>&1 || stop "cannot create ./${H[NAS_MANUAL_DIR]}/ on the NAS"
if rsync -rlt --ignore-existing --chmod=D0700,F0600 -e "$E" "$SRC/" "$NAS:./$DEST/" >>"$OUT/rsync.log" 2>&1 &&
	rsync -t --ignore-existing --chmod=F0600 -e "$E" "$INV" "$NAS:./${H[NAS_MANUAL_DIR]}/" >>"$OUT/rsync.log" 2>&1; then
	COPY=ok
else
	COPY="FAILED rc=$?"
fi
log "copy: $COPY"
# What the NAS stores, by content: only real transfers count (> < = content would be sent, c = created).
DIFF=$(rsync -rlt --checksum --dry-run --itemize-changes -e "$E" "$SRC/" "$NAS:./$DEST/" 2>&1 | grep -E '^[<>c]|rsync:|error' || true)
if [ -z "$DIFF" ]; then NASCK=identical; else
	NASCK=DIFFERS
	printf '%s\n' "$DIFF" >"$OUT/nas-diff.txt"
fi
log "nas checksum: $NASCK"
BACK=$VERIFY/$NAME
mkdir -p "$BACK"
if rsync -rlt -e "$E" "$NAS:./$DEST/" "$BACK/" >>"$OUT/rsync.log" 2>&1 && (cd "$BACK" && sha256sum -c --quiet "$INV") >"$OUT/sha256-check.txt" 2>&1; then
	DL="ok ($FILES files)"
else
	DL="FAILED (see sha256-check.txt)"
fi
log "download+sha256: $DL"
# Restore test on the copy that came back FROM the NAS: the real `npm run restore`, with an image of the target,
# into a throwaway destination, without network and without the Docker socket. A tar extraction is not that test:
# it never ran the restore's own checks (2026-12-01: the restore refused every production backup for weeks over a
# file NAME, and the extraction kept passing).
PROBE="st-restore-probe:${TARGET:0:12}"
RT=$(
	r=$VERIFY/restore
	mkdir -m 0700 "$r" "$r/db" "$r/ws" || { echo "cannot create the restore destination"; exit 0; }
	want=$(python3 -I -c 'import json,sys; m=json.load(open(sys.argv[1])); print(m["workspaces"][sys.argv[2]]["fileCount"], m["tables"]["sessions"])' "$BACK/manifest.json" "$SID" 2>/dev/null) || {
		echo "restore session $SID not in the downloaded manifest"
		exit 0
	}
	read -r wantfiles wantsessions <<<"$want"
	# The destination holds every workspace extracted: refuse before starting, with the numbers, never fall back.
	need=$(du -sb --exclude=.backups --exclude=.acp-runtime "$WR" 2>/dev/null | cut -f1)
	avail=$(df -B1 --output=avail "$r" | tail -1 | tr -d ' ')
	if ! [[ $need =~ ^[0-9]+$ && $avail =~ ^[0-9]+$ ]] || [ "$avail" -lt $((need + 2 * 1024 * 1024 * 1024)) ]; then
		echo "restore not started: the destination needs about $((${need:-0} / 1048576)) MiB plus 2048 MiB of margin, $((${avail:-0} / 1048576)) MiB free"
		exit 0
	fi
	docker build -q -t "$PROBE" "$LOG/src" >"$OUT/restore-probe-build.log" 2>&1 || { echo "the target image for the restore did not build (restore-probe-build.log)"; exit 0; }
	key() { docker inspect "$(app_id)" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^SECRETS_ENCRYPTION_KEY=.'; }
	[ "$(key | wc -l)" = 1 ] || { echo "SECRETS_ENCRYPTION_KEY not found in the app container"; exit 0; }
	if docker run --rm --network none --env-file <(key) -e NODE_ENV=production -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws \
		-v "$r/db:/db" -v "$r/ws:/ws" -v "$BACK:/bk:ro" "$PROBE" npm run -s restore -- /bk >"$OUT/restore.log" 2>&1 &&
		grep -q '\[restore\] complete' "$OUT/restore.log"; then
		got=$(tar -tzf "$BACK/workspaces/$SID.tar.gz" | wc -l)
		onfs=$(cd "$r/ws" && find "$SID" ".uploads/$SID" -mindepth 0 2>/dev/null | wc -l)
		chk=$(docker run --rm --network none -v "$r/db:/db:ro" "$PROBE" node --disable-warning=ExperimentalWarning -e '
const {DatabaseSync}=require("node:sqlite"); const d=new DatabaseSync("/db/db.sqlite",{readOnly:true});
process.stdout.write(d.prepare("PRAGMA integrity_check").all().map(r=>r.integrity_check).join(",")+" "+d.prepare("SELECT COUNT(*) n FROM sessions").get().n)' 2>/dev/null)
		if [ "$(ls -A "$r/db")" != db.sqlite ]; then
			# shellcheck disable=SC2012 # the names in the one directory the restore just wrote, shown as text
			echo "restore: the database directory holds [$(ls -A "$r/db" | tr '\n' ' ')]"
		elif [ "$chk" != "ok $wantsessions" ]; then
			echo "restore: integrity and sessions are [$chk], expected [ok $wantsessions]"
		elif [ "$got" != "$wantfiles" ]; then
			echo "restore: tar lists $got entries of $SID, manifest says $wantfiles"
		else
			echo "restored without errors: integrity ok, $wantsessions sessions, $SID with $wantfiles archive entries, $onfs on disk"
		fi
	else
		echo "npm run restore failed: $(grep -vE '\[restore\] workspace ' "$OUT/restore.log" | tail -1 | cut -c1-200)"
	fi
)
docker image rm "$PROBE" >/dev/null 2>&1 || true
rm -rf -- "$VERIFY"
log "restore test: $RT"
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$NAME" "$BYTES" "$FILES" "$LC" "$DEST" "$COPY" "$NASCK" "$DL" "$RT" >>"$RES"
echo "done" >"$OUT/DONE"
# The row 04 requires, and nothing less: every column green.
awk -F'\t' -v n="$NAME" 'NR==2 && $1==n && $4 ~ /^ok/ && $6=="ok" && $7=="identical" && $8 ~ /^ok/ && $9 ~ /without errors/ {ok=1} END {exit !ok}' "$RES" ||
	stop "the NAS copy is not fully verified (results.tsv) — 04 will refuse; nothing on the NAS or the host is deleted"
log "verified: $NAME on the NAS, identical, downloaded and restored ($SID)"
