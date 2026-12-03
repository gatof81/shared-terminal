#!/usr/bin/env bash
# ops/backup/st-backup-nas.sh — nightly backup whose history lives on the NAS, not on the host.
#
#   run           make a backup, verify it, copy it, verify the copy, publish it, then retention
#   adopt <name>  publish a backup that already exists locally (same verify → copy → verify → publish)
#   status        what is published / unpublished on the NAS and what is kept locally
#
# What it replaces (2026-11): a `rsync --delete` MIRROR of the host's last 7 backups. A mirror is not a
# history: whatever the host drops, the NAS drops in the same run, and a copy was never checked at the
# destination. Here:
#   - a backup is PUBLISHED only by its `<name>.COMPLETE` marker, uploaded last, after the NAS's own
#     checksums matched every local file. Anything without the marker is not a backup to this script:
#     it is reported, never counted and never removed;
#   - the host keeps the NEWEST backup and removes an older one only once it is published;
#   - NAS retention removes backups BY NAME (retention.py), only in a run that just published one;
#   - a failure never deletes anything, on either side, and ends non-zero with a status file.
#
# The NAS credential is expected to be an rrsync-restricted key (no shell): everything here is rsync —
# listing, upload, checksum comparison (`-c -n -i`), and removal (`--delete` from an empty directory
# with an include filter naming exactly one backup).
#
# Config: a file of KEY=value lines (default /etc/st-backup-nas.conf, or $ST_BACKUP_CONF). No
# host-specific value lives in this repository.
#   BACKUPS_DIR   the host's backup directory (<WORKSPACE_ROOT>/.backups)
#   BACKUP_CMD    command that writes a backup into the directory given as its last argument
#   NAS_DEST      rsync destination root, e.g. user@host:./  (or a local path, which the tests use)
#   NAS_RSH       remote shell for rsync (ssh -i … -o StrictHostKeyChecking=yes); empty for a local path
#   STATE_DIR     where the lock, the inventories and status.json live
#   DAILY=3 WEEKLY=1 MIN_FREE_GB=15
#   ALERT_CMD     optional; run with one argument (the failure line) when a run fails
set -uo pipefail
umask 077
export LC_ALL=C

CONF=${ST_BACKUP_CONF:-/etc/st-backup-nas.conf}
[ -r "$CONF" ] || { echo "STOP: no config at $CONF" >&2; exit 2; }
# shellcheck disable=SC1090
. "$CONF"
: "${BACKUPS_DIR:?}" "${BACKUP_CMD:?}" "${NAS_DEST:?}" "${STATE_DIR:?}"
NAS_RSH=${NAS_RSH:-}
DAILY=${DAILY:-3}
WEEKLY=${WEEKLY:-1}
MIN_FREE_GB=${MIN_FREE_GB:-15}
ALERT_CMD=${ALERT_CMD:-}
HERE=$(cd "$(dirname "$0")" && pwd)
NAME_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z$'

mkdir -p "$STATE_DIR" || exit 2
EMPTY="$STATE_DIR/empty"
mkdir -p "$EMPTY"

log() { echo "$(date -u +%FT%TZ) $*"; }

# ── rsync against the NAS ────────────────────────────────────────────────────

nas_rsync() {
	# 9>&-: the lock is this script's, not its children's — an rsync helper that outlives a failed
	# transfer by a moment must not hold it against the next run.
	if [ -n "$NAS_RSH" ]; then rsync -e "$NAS_RSH" "$@" 9>&-; else rsync "$@" 9>&-; fi
}

# Names at the NAS root, one per line. Fails (non-zero) when the listing fails: an unreachable NAS
# must never read as "nothing is published".
nas_root() {
	local out
	out=$(nas_rsync --list-only "$NAS_DEST/") || return 1
	awk '{print $NF}' <<<"$out" | grep -v '^\.$' || true
}

# ── Local verification ───────────────────────────────────────────────────────

# The backup is whole by its own manifest (written last by `npm run backup`): the database snapshot has
# the size and sha256 it says, passes SQLite's integrity check and has exactly the tables and rows it
# says; every workspace tarball has the size it says and is a readable gzip, and the tarballs are exactly
# the manifest's; shared.tar.gz matches manifest.shared; REVOKED_ALL is there iff the manifest says so.
# The snapshot is opened read-only AND immutable: the host's SQLite is older than the backend's, so it
# may only read a finished copy, and it must create nothing next to it. Never point this at DB_DIR.
verify_local() {
	python3 -I - "$1" <<'PY'
import glob, gzip, hashlib, json, os, re, sqlite3, sys, tarfile, zlib
from urllib.parse import quote
d = sys.argv[1]
m = json.load(open(os.path.join(d, "manifest.json")))
assert m.get("version") == 2 and m.get("tables") and m.get("database"), "manifest"
db = os.path.join(d, "db.sqlite")
beside = glob.glob(glob.escape(db) + "-*")
assert not beside, f"{os.path.basename(beside[0])} is next to the database"
h, size = hashlib.sha256(), 0
with open(db, "rb") as f:
    while b := f.read(1 << 20):
        h.update(b)
        size += len(b)
assert size == m["database"]["bytes"], f"database: {size} bytes, manifest says {m['database']['bytes']}"
assert h.hexdigest() == m["database"]["sha256"], "database: sha256"
con = sqlite3.connect(f"file:{quote(os.path.abspath(db))}?mode=ro&immutable=1", uri=True)
assert con.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "database: integrity_check"
names = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'") if not r[0].startswith("sqlite_")]
assert sorted(names) == sorted(m["tables"]), "database: tables differ from the manifest"
for t, n in m["tables"].items():
    ident = t.replace('"', '""')
    rows = con.execute(f'SELECT COUNT(*) FROM "{ident}"').fetchone()[0]
    assert rows == n, f"{t}: {rows} rows, manifest says {n}"
# The shared files the snapshot names (v35+): what a restore will demand (backup.ts preflightShared).
named = set()
if con.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'shared_files'").fetchone():
    named = {r[0] for r in con.execute("SELECT DISTINCT sha256 FROM shared_files")}
con.close()
ws = os.path.join(d, "workspaces")
have = sorted(os.listdir(ws)) if os.path.isdir(ws) else []
assert have == sorted(f"{s}.tar.gz" for s in m.get("workspaces", {})), "workspace tarballs differ from the manifest"
for sid, w in m.get("workspaces", {}).items():
    p = os.path.join(ws, f"{sid}.tar.gz")
    assert os.path.getsize(p) == w["tarBytes"], f"{sid}: size"
    with gzip.open(p, "rb") as g:
        while g.read(1 << 20):
            pass
assert os.path.isfile(os.path.join(d, "REVOKED_ALL")) == (m.get("globalRevocation") is True), "REVOKED_ALL differs from the manifest"
# shared.tar.gz (#894) exists iff the manifest declares it, with its bytes and exactly `fileCount` regular
# `.shared/<sha256>` members whose content hashes to their name, the gzip read to its end (CRC) — the
# same rules restore applies before it writes anything. `missing` lists files already lost when the
# backup ran: tolerated, but it must be a list of sha256. And every sha the database names must be in
# the tarball or in `missing`: else no build restores the backup (a nightly of an older build on a
# database that already has shared files — a rollback — fails here, before retention removes anything).
sh, shp = m.get("shared"), os.path.join(d, "shared.tar.gz")
assert os.path.isfile(shp) == (sh is not None), "shared.tar.gz differs from the manifest"
have, miss = set(), []
if sh is not None:
    assert os.path.getsize(shp) == sh["tarBytes"], "shared.tar.gz: size"
    count = 0
    try:
        with tarfile.open(shp, "r:gz") as tf:
            for t in tf:
                assert t.isfile() and re.fullmatch(r"\.shared/[0-9a-f]{64}", t.name), "shared.tar.gz: a member is not a .shared/<sha256> file"
                f = tf.extractfile(t)
                fh = hashlib.sha256()
                while b := f.read(1 << 20):
                    fh.update(b)
                assert fh.hexdigest() == t.name[8:], f"shared.tar.gz: {t.name} does not hash to its name"
                have.add(t.name[8:])
                count += 1
        with gzip.open(shp, "rb") as g:
            while g.read(1 << 20):
                pass
    except (OSError, EOFError, tarfile.TarError, zlib.error) as e:
        raise AssertionError(f"shared.tar.gz: unreadable ({type(e).__name__}: {e})")
    assert count == sh["fileCount"], f"shared.tar.gz: {count} files, manifest says {sh['fileCount']}"
    miss = sh.get("missing", [])
    assert isinstance(miss, list) and all(isinstance(s, str) and re.fullmatch(r"[0-9a-f]{64}", s) for s in miss), "shared: missing is not a list of sha256"
lack = named - have - set(miss)
assert not lack, f"shared: the database names {len(lack)} shared file(s) neither in shared.tar.gz nor in manifest.shared.missing — no build restores this backup (an older build's backup during a rollback?)"
print(f"tables {len(m['tables'])} workspaces {len(m.get('workspaces', {}))} shared {sh['fileCount'] if sh else 0} schema {m.get('schemaVersion')}")
PY
}

inventory() { (cd "$1" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum); }

# ── Publish: copy, verify at the destination, mark ───────────────────────────

publish() {
	local name=$1 src="$BACKUPS_DIR/$1" inv="$STATE_DIR/$1.INVENTORY.sha256" marker="$STATE_DIR/$1.COMPLETE" v diff nlocal nremote
	v=$(verify_local "$src" 2>&1) || { FAILURE="local verification of $name: $(tail -1 <<<"$v")"; return 1; }
	log "local ok: $v"
	inventory "$src" >"$inv" || { FAILURE="inventory of $name"; return 1; }
	# No --delete, no --partial: an interrupted file is discarded, never kept truncated.
	nas_rsync -rlt --chmod=D0700,F0600 "$src/" "$NAS_DEST/$name/" || { FAILURE="copy of $name to the NAS"; return 1; }
	# The NAS's own checksums against the local files: any line is a file that differs or is missing there.
	diff=$(nas_rsync -rlc -n -i "$src/" "$NAS_DEST/$name/") || { FAILURE="checksum comparison of $name"; return 1; }
	[ -z "$diff" ] || { FAILURE="$name differs on the NAS: $(head -1 <<<"$diff")"; return 1; }
	nlocal=$(grep -c '' "$inv")
	nremote=$(nas_rsync -r --list-only "$NAS_DEST/$name/" | grep -c '^-') || true
	[ "$nlocal" = "$nremote" ] || { FAILURE="$name: $nremote files on the NAS, $nlocal here"; return 1; }
	printf '%s  %s\n' "$(sha256sum "$inv" | cut -d' ' -f1)" "$name.INVENTORY.sha256" >"$marker"
	nas_rsync -t --chmod=F0600 "$inv" "$NAS_DEST/" || { FAILURE="inventory upload of $name"; return 1; }
	# The marker goes last: it is the publication.
	nas_rsync -t --chmod=F0600 "$marker" "$NAS_DEST/" || { FAILURE="marker upload of $name"; return 1; }
	log "published $name ($nlocal files)"
}

# ── Retention ────────────────────────────────────────────────────────────────

# Remove one published backup from the NAS, by name. The marker goes FIRST, so a removal that stops
# half-way leaves an unpublished directory (reported), never a published backup with missing files.
nas_remove() {
	local name=$1
	[[ $name =~ $NAME_RE ]] || return 1
	nas_rsync -r --delete --include="/$name.COMPLETE" --exclude='/*' "$EMPTY/" "$NAS_DEST/" || return 1
	nas_rsync -r --delete --include="/$name/***" --include="/$name.INVENTORY.sha256" --exclude='/*' "$EMPTY/" "$NAS_DEST/"
}

retention() {
	local root published remove name newest
	root=$(nas_root) || { FAILURE="NAS listing for retention"; return 1; }
	published=$(sed -n 's/\.COMPLETE$//p' <<<"$root" | grep -E "$NAME_RE" || true)
	# Host: the newest stays whatever its state; an older one goes only if it is published.
	newest=$(find "$BACKUPS_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | grep -E "$NAME_RE" | sort | tail -1)
	while read -r name; do
		if [ -z "$name" ] || [ "$name" = "$newest" ]; then continue; fi
		grep -qxF "$name" <<<"$published" || { log "kept locally (not published): $name"; continue; }
		[ -f "$BACKUPS_DIR/$name/manifest.json" ] || continue
		rm -rf -- "${BACKUPS_DIR:?}/$name" && log "removed locally: $name"
	done < <(find "$BACKUPS_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | grep -E "$NAME_RE" | sort)
	# NAS: by name, from the published set only.
	remove=$(python3 -I "$HERE/retention.py" --daily "$DAILY" --weekly "$WEEKLY" <<<"$published") || { FAILURE="retention plan"; return 1; }
	while read -r name; do
		[ -n "$name" ] || continue
		if nas_remove "$name"; then log "removed from the NAS: $name"; else
			FAILURE="removing $name from the NAS"
			return 1
		fi
	done <<<"$remove"
}

# ── Status ───────────────────────────────────────────────────────────────────

write_status() { # $1 = ok|failed, $2 = name, $3 = message
	python3 -I - "$STATE_DIR/status.json" "$1" "$2" "$3" <<'PY'
import json, os, sys, time
path, result, name, msg = sys.argv[1:5]
try:
    s = json.load(open(path))
except Exception:
    s = {}
now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
s["lastRunAt"], s["lastResult"], s["lastMessage"] = now, result, msg
if result == "ok":
    s["lastPublished"], s["lastPublishedAt"] = name, now
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(s, f, indent=1)
    f.write("\n")
os.replace(tmp, path)
PY
}

fail() {
	log "FAILED: $FAILURE"
	write_status failed "${1:-}" "$FAILURE"
	if [ -n "$ALERT_CMD" ]; then $ALERT_CMD "st-backup-nas: $FAILURE" 9>&- || true; fi
	exit 1
}

# ── Commands ─────────────────────────────────────────────────────────────────

FAILURE=""
exec 9>"$STATE_DIR/lock"
flock -n 9 || { echo "STOP: another run holds the lock" >&2; exit 2; }

case "${1:-}" in
run)
	avail_gb=$(($(df --output=avail -k "$BACKUPS_DIR" | tail -1) / 1048576))
	if [ "$avail_gb" -lt "$MIN_FREE_GB" ]; then
		FAILURE="only ${avail_gb} GiB free under $BACKUPS_DIR (minimum $MIN_FREE_GB): no backup made"
		fail
	fi
	name=$(date -u +%Y-%m-%dT%H-%M-%S-%3NZ)
	log "backup $name"
	$BACKUP_CMD "$BACKUPS_DIR/$name" 9>&- || { FAILURE="the backup command failed"; fail "$name"; }
	publish "$name" || fail "$name"
	retention || fail "$name"
	write_status ok "$name" "published; retention applied"
	log "done"
	;;
adopt)
	name=${2:-}
	if ! [[ $name =~ $NAME_RE ]] || [ ! -d "$BACKUPS_DIR/$name" ]; then
		echo "STOP: adopt needs the name of a local backup" >&2
		exit 2
	fi
	publish "$name" || fail "$name"
	write_status ok "$name" "adopted"
	;;
status)
	root=$(nas_root) || { echo "NAS: unreachable"; exit 1; }
	echo "published on the NAS:"
	sed -n 's/\.COMPLETE$//p' <<<"$root" | grep -E "$NAME_RE" | sed 's/^/  /' || true
	echo "on the NAS without a marker (not counted, never removed here):"
	grep -E "$NAME_RE" <<<"$root" | while read -r n; do grep -qxF "$n.COMPLETE" <<<"$root" || echo "  $n"; done
	echo "local:"
	find "$BACKUPS_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | while read -r n; do
		# What a failed backup command leaves: retention never counts or removes it, so say so.
		# Only a directory with a nightly's name can be this script's leftover; anything else in the
		# directory (a manual pre-deploy backup, a control-dir copy) is someone else's and is just listed.
		if [ -f "$BACKUPS_DIR/$n/manifest.json" ] || ! [[ $n =~ $NAME_RE ]]; then echo "  $n"; else echo "  $n  (no manifest: incomplete, remove by hand)"; fi
	done
	[ -r "$STATE_DIR/status.json" ] && cat "$STATE_DIR/status.json"
	;;
*)
	echo "usage: $0 run | adopt <name> | status" >&2
	exit 2
	;;
esac
