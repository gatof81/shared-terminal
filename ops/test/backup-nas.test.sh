#!/usr/bin/env bash
# ops/test/backup-nas.test.sh — ops/backup/st-backup-nas.sh against a local directory standing in for
# the NAS (rsync is the only transport either way). No network, no Docker.
set -uo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/backup/st-backup-nas.sh
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
FAILS=0
ok() { echo "ok: $1"; }
bad() {
	echo "FAIL: $1"
	FAILS=$((FAILS + 1))
}
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', want '$3')"; fi; }

# A stand-in for `npm run backup -- <dir>`: a manifest-complete backup with one table and one workspace.
cat >"$T/fake-backup.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[ ! -e "${FAKE_BACKUP_FAIL:-/nonexistent}" ] || exit 1
d=$1
mkdir -p "$d/workspaces" "$T_SRC"
echo "payload $RANDOM $d" >"$T_SRC/file.txt"
tar -czf "$d/workspaces/sid-1.tar.gz" -C "$T_SRC" file.txt
# FAKE_SHARED: what shared.tar.gz, manifest.shared and the database's shared_files look like
# (unset = none of them, as before v35). Members are named by their content's sha256, as backup.ts
# writes them; the database names what the case needs.
named= shared= stables=
if [ -n "${FAKE_SHARED:-}" ]; then
	mkdir -p "$T_SRC/.shared"
	echo "shared $RANDOM $d" >"$T_SRC/content"
	h=$(sha256sum "$T_SRC/content" | cut -d' ' -f1)
	[ "$FAKE_SHARED" != badname ] || h=$(printf '%064d' 7)
	cp "$T_SRC/content" "$T_SRC/.shared/$h"
	members=".shared/$h"
	[ "$FAKE_SHARED" != foreign ] || { echo x >"$T_SRC/.shared/notes.txt"; members="$members .shared/notes.txt"; }
	# shellcheck disable=SC2086 # the member list is split on purpose
	case "$FAKE_SHARED" in nofile | oldbuild) ;; *) tar -czf "$d/shared.tar.gz" -C "$T_SRC" $members ;; esac
	rm -rf "$T_SRC/.shared"
	count=1 miss= gone=$(printf '%064d' 9)
	named="$h"
	[ "$FAKE_SHARED" != count ] || count=2
	[ "$FAKE_SHARED" != missing ] || { miss=",\"missing\":[\"$gone\"]"; named="$h $gone"; }
	[ "$FAKE_SHARED" != unlisted ] || named="$h $gone"
	[ "$FAKE_SHARED" != badmissing ] || miss=',"missing":"x"'
	tb=$(stat -c %s "$d/shared.tar.gz" 2>/dev/null || echo 10)
	# Same size, other bytes: only reading the gzip to its end (CRC) or hashing the members tells.
	[ "$FAKE_SHARED" != corrupt ] || printf '\377\377\377\377' | dd of="$d/shared.tar.gz" bs=1 seek=$((tb / 2)) conv=notrunc status=none
	case "$FAKE_SHARED" in undeclared | oldbuild) ;; *) shared=",\"shared\":{\"fileCount\":$count,\"tarBytes\":$tb$miss}" ;; esac
	stables=",\"shared_files\":$(wc -w <<<"$named")"
fi
python3 -I -c 'import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.executescript("CREATE TABLE users (id INTEGER, name TEXT); INSERT INTO users VALUES (1, hex(randomblob(5000)));")
if sys.argv[2] != "-":
    c.execute("CREATE TABLE shared_files (id INTEGER PRIMARY KEY, sha256 TEXT)")
    c.executemany("INSERT INTO shared_files (sha256) VALUES (?)", [(x,) for x in sys.argv[2].split()])
    c.commit()' "$d/db.sqlite" "${named:--}"
rows=${FAKE_ROWS:-1} tables=$stables
[ -z "${FAKE_TABLE:-}" ] || tables="$tables,\"$FAKE_TABLE\":0"
# What integrity_check sees and the sha256 does not: the second page loses its header before both are taken.
[ "${FAKE_DB:-}" != corrupt ] || printf '\377\377\377\377' | dd of="$d/db.sqlite" bs=1 seek=4096 conv=notrunc status=none
sha=$(sha256sum "$d/db.sqlite" | cut -d' ' -f1)
bytes=$(stat -c %s "$d/db.sqlite")
# After the manifest's numbers are taken: a database that no longer is the one the manifest names.
case "${FAKE_DB:-}" in
byte) printf x | dd of="$d/db.sqlite" bs=1 seek=$((bytes - 1)) conv=notrunc status=none ;;
short) truncate -s 4096 "$d/db.sqlite" ;;
missing) rm "$d/db.sqlite" ;;
wal) echo x >"$d/db.sqlite-wal" ;;
esac
rev=
if [ -n "${FAKE_REVOKED:-}" ]; then rev=',"globalRevocation":true'; fi
[ "${FAKE_REVOKED:-}" != file ] || echo r >"$d/REVOKED_ALL"
printf '{"version":2,"schemaVersion":30,"database":{"sha256":"%s","bytes":%s},"tables":{"users":%s%s},"workspaces":{"sid-1":{"tarBytes":%s,"fileCount":1}}%s%s}\n' \
	"$sha" "$bytes" "$rows" "$tables" "$(stat -c %s "$d/workspaces/sid-1.tar.gz")" "$rev" "$shared" >"$d/manifest.json"
SH
chmod +x "$T/fake-backup.sh"
export T_SRC="$T/src"

# new_env <name> — a fresh host + NAS; sets B (backups), N (nas), ST (state), and the config.
new_env() {
	E="$T/$1"
	B="$E/backups" N="$E/nas" ST="$E/state"
	mkdir -p "$B" "$N" "$ST"
	cat >"$E/conf" <<EOF
BACKUPS_DIR=$B
BACKUP_CMD=$T/fake-backup.sh
NAS_DEST=$N
STATE_DIR=$ST
MIN_FREE_GB=0
ALERT_CMD=$T/alert.sh
EOF
	export ST_BACKUP_CONF="$E/conf"
	: >"$T/alerts"
}
# shellcheck disable=SC2016 # $1 belongs to the generated script
printf '#!/usr/bin/env bash\necho "$1" >>%q\n' "$T/alerts" >"$T/alert.sh"
chmod +x "$T/alert.sh"
run() { bash "$S" "$@" >"$E/out.txt" 2>&1; }
locals() { find "$B" -mindepth 1 -maxdepth 1 -type d | wc -l; }
published() { find "$N" -maxdepth 1 -name '*.COMPLETE' | wc -l; }
# seed <name> [unpublished] — an older backup already on the NAS (and not on the host).
seed() {
	mkdir -p "$N/$1"
	echo x >"$N/$1/manifest.json"
	[ "${2:-}" = unpublished ] || { echo x >"$N/$1.INVENTORY.sha256"; echo x >"$N/$1.COMPLETE"; }
}

# ── A run publishes; the host keeps only the newest ──────────────────────────
new_env happy
run run
is "first run succeeds" "$?" 0
is "one backup published" "$(published)" 1
is "one local backup" "$(locals)" 1
first=$(ls "$B")
is "the NAS holds the same bytes" "$(cd "$N/$first" && find . -type f -exec sha256sum {} + | sort)" "$(cd "$B/$first" && find . -type f -exec sha256sum {} + | sort)"
is "the marker names the inventory's hash" "$(cut -d' ' -f1 "$N/$first.COMPLETE")" "$(sha256sum "$N/$first.INVENTORY.sha256" | cut -d' ' -f1)"
is "status says ok" "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["lastResult"])' "$ST/status.json")" ok
sleep 0.01
run run
is "second run succeeds" "$?" 0
is "two published" "$(published)" 2
is "the older local one is gone (it is published)" "$(locals)" 1
if [ ! -d "$B/$first" ]; then ok "…and it is the first that went"; else bad "the first local backup is still there"; fi
is "no alert on success" "$(wc -l <"$T/alerts")" 0

# ── The backup command fails: nothing published, nothing removed, alert ──────
new_env cmdfail
run run
touch "$E/fail"
FAKE_BACKUP_FAIL="$E/fail" run run
is "a failing backup command ends non-zero" "$?" 1
is "nothing new published" "$(published)" 1
is "the existing local backup stays" "$(locals)" 1
is "status says failed" "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["lastResult"])' "$ST/status.json")" failed
is "the last published one is still recorded" "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["lastPublished"])' "$ST/status.json")" "$(ls "$B")"
is "one alert" "$(wc -l <"$T/alerts")" 1

# ── A backup that contradicts its own manifest is not copied ─────────────────
new_env badlocal
FAKE_ROWS=2 run run
is "a manifest mismatch ends non-zero" "$?" 1
is "nothing published" "$(published)" 0
is "nothing reached the NAS" "$(find "$N" -mindepth 1 | wc -l)" 0

# ── The database is the manifest's, whole, and verifying it leaves nothing behind ──
new_env baddb
for how in corrupt:integrity_check byte:sha256 short:bytes missing:db.sqlite wal:db.sqlite-wal; do
	FAKE_DB=${how%%:*} run run
	is "database ${how%%:*}: ends non-zero" "$?" 1
	if grep "FAILED" "$E/out.txt" | grep -iE "${how##*:}|malformed|No such file" >/dev/null; then ok "…and says why"; else bad "unexpected reason: $(tail -2 "$E/out.txt")"; fi
	sleep 0.01
done
FAKE_TABLE=ghost run run
is "a manifest with a table the database lacks ends non-zero" "$?" 1
sleep 0.01
is "nothing of any of them reached the NAS" "$(find "$N" -mindepth 1 | wc -l)" 0
is "no -wal, -shm or -journal was created" "$(find "$B" -name 'db.sqlite-*' ! -name '*-wal' | wc -l)" 0
new_env revoked
sleep 0.01
FAKE_REVOKED=1 run run
is "a manifest that declares REVOKED_ALL without the file ends non-zero" "$?" 1
sleep 0.01
FAKE_REVOKED="file" run run
is "with the file it is published" "$?" 0
if [ "$(find "$N" -mindepth 2 -maxdepth 2 -name REVOKED_ALL | wc -l)" = 1 ]; then ok "…and REVOKED_ALL travels"; else bad "REVOKED_ALL not on the NAS"; fi

# ── shared.tar.gz is the manifest's ──────────────────────────────────────────
new_env shared
for how in nofile undeclared count foreign badmissing corrupt badname unlisted oldbuild; do
	sleep 0.01
	FAKE_SHARED=$how run run
	is "shared $how: ends non-zero" "$?" 1
	if grep "FAILED" "$E/out.txt" | grep "shared" >/dev/null; then ok "…and says why"; else bad "unexpected reason: $(tail -2 "$E/out.txt")"; fi
done
is "nothing of any of them reached the NAS" "$(find "$N" -mindepth 1 | wc -l)" 0
for how in ok missing; do
	sleep 0.01
	FAKE_SHARED=$how run run
	is "shared $how: published" "$?" 0
done
is "shared.tar.gz travels" "$(find "$N" -mindepth 2 -maxdepth 2 -name shared.tar.gz | wc -l)" 2

# ── The NAS is unreachable: locals accumulate, nothing is deleted ────────────
new_env nasdown
run run
sed -i "s|^NAS_DEST=.*|NAS_DEST=$E/missing/nas|" "$E/conf"
sleep 0.01
run run
is "an unreachable NAS ends non-zero" "$?" 1
sleep 0.01
run run
is "three local backups are kept (two unpublished)" "$(locals)" 3
sed -i "s|^NAS_DEST=.*|NAS_DEST=$N|" "$E/conf"
sleep 0.01
run run
is "the NAS is back: the run succeeds" "$?" 0
is "published locals went; unpublished ones and the newest stay" "$(locals)" 3
mid=$(find "$B" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | head -1)
run adopt "$mid"
is "adopt publishes an older local backup" "$?" 0
if [ -f "$N/$mid.COMPLETE" ]; then ok "…with its marker"; else bad "no marker for the adopted backup"; fi

# ── The copy differs at the destination: not published ───────────────────────
new_env corrupt
mkdir -p "$E/bin"
cat >"$E/bin/rsync" <<SH
#!/usr/bin/env bash
# The real rsync; after the copy (the only call with -rlt) one file on the "NAS" loses its content.
$(command -v rsync) "\$@"
rc=\$?
for a in "\$@"; do [ "\$a" = "-rlt" ] && find "$N" -name db.sqlite -exec sh -c 'echo x >>"\$1"; touch -r "\$2" "\$1"' _ {} "$T/fake-backup.sh" \;; done
exit \$rc
SH
chmod +x "$E/bin/rsync"
PATH="$E/bin:$PATH" run run
is "a copy that differs ends non-zero" "$?" 1
is "it is not published" "$(published)" 0
is "the local backup stays" "$(locals)" 1
if grep -q "differs on the NAS" "$E/out.txt"; then ok "the log says which backup differs"; else bad "no 'differs' line: $(tail -2 "$E/out.txt")"; fi

# ── NAS retention: by name, published only ───────────────────────────────────
new_env retention
for d in 2020-01-01 2020-01-02 2020-01-03 2020-01-04 2020-01-05; do seed "${d}T08-17-01-000Z"; done
seed 2019-12-20T08-17-01-000Z unpublished
mkdir -p "$N/manual/pre-abc" && echo keep >"$N/manual/pre-abc/f"
run run
is "the run succeeds" "$?" 0
# Newest three: today's, 01-05, 01-04. Weekly: the newest of the newest earlier ISO week = 01-05 (kept already).
is "published after retention" "$(find "$N" -maxdepth 1 -name '*.COMPLETE' -printf '%f\n' | grep -c .)" 3
if [ ! -e "$N/2020-01-03T08-17-01-000Z" ] && [ ! -e "$N/2020-01-03T08-17-01-000Z.INVENTORY.sha256" ]; then ok "an expired backup is gone with its files"; else bad "expired backup left behind"; fi
if [ -d "$N/2020-01-04T08-17-01-000Z" ] && [ -d "$N/2020-01-05T08-17-01-000Z" ]; then ok "the dailies stay"; else bad "a daily was removed"; fi
if [ -d "$N/2019-12-20T08-17-01-000Z" ]; then ok "a directory without a marker is never removed"; else bad "the unpublished directory was removed"; fi
if [ -f "$N/manual/pre-abc/f" ]; then ok "anything else on the NAS is untouched"; else bad "manual/ was touched"; fi
run status
if grep -q "2019-12-20T08-17-01-000Z" "$E/out.txt"; then ok "status reports the unmarked directory"; else bad "status does not list it"; fi

# ── Low disk: no backup is made ──────────────────────────────────────────────
new_env lowdisk
sed -i 's/^MIN_FREE_GB=.*/MIN_FREE_GB=100000000/' "$E/conf"
run run
is "below the free-space minimum ends non-zero" "$?" 1
is "and makes no backup" "$(locals)" 0

# ── What a failed backup command left behind is named ────────────────────────
new_env leftovers
run run
mkdir "$B/2020-01-01T08-17-01-000Z" "$B/st-control-20200101T000000Z"
run status
if grep -q "2020-01-01T08-17-01-000Z  (no manifest" "$E/out.txt"; then ok "status marks a local directory without a manifest"; else bad "status does not mark it"; fi
is "…and only that one" "$(grep -c "no manifest" "$E/out.txt")" 1
if grep -qx "  st-control-20200101T000000Z" "$E/out.txt"; then ok "a directory that is not a nightly is listed without a verdict"; else bad "the foreign directory is mislabelled or missing"; fi

if [ "$FAILS" = 0 ]; then echo "all backup-nas tests passed"; else
	echo "$FAILS backup-nas test(s) FAILED"
	exit 1
fi
