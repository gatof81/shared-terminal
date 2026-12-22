#!/bin/bash
# 02-backup.sh — a fresh backup of the database + every workspace, taken by the RUNNING backend (as the nightly
# does: only the backend's own image opens the live SQLite file), verified against its own manifest. Builds an
# image of the TARGET tree (fetched by full sha from REPO_URL; the deployed checkout is not touched) and writes
# <LOG>/M-dist-all.txt (the clean build 04 must reproduce) and keeps the target tree in <LOG>/src (06 runs the
# acceptance from it).
#
# Usage: bash bin/02-backup.sh <LOG>
# Last line: RESULT 02-backup <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
# shellcheck source=lib/backup.sh
source "$KIT/lib/backup.sh"
kit_begin 02-backup
[ $# = 1 ] || usage "02-backup.sh <LOG>"
load_run "$1"
test ! -e "$LOG/backup-dir.txt" || stop "02 already ran for this LOG"

SRCGIT="$LOG/src.git"
SRC="$LOG/src"
git init -q --bare "$SRCGIT" || stop "git init"
git -C "$SRCGIT" fetch -q --depth=1 "${H[REPO_URL]}" "$TARGET" || stop "fetch of $TARGET failed"
[ "$(git -C "$SRCGIT" rev-parse FETCH_HEAD)" = "$TARGET" ] || stop "fetched commit is not the target"
git -C "$SRCGIT" rev-parse "$TARGET^{tree}" >"$LOG/target-tree.txt"
echo "  target tree $(cat "$LOG/target-tree.txt")"
(umask 022 && mkdir "$SRC" && git -C "$SRCGIT" archive "$TARGET" | tar -x -C "$SRC") || stop "archive of the target failed"

TOOL="st-backup-tool:${TARGET:0:12}"
docker image inspect "$TOOL" >/dev/null 2>&1 && stop "$TOOL already exists"
# From here on the image is this run's own: a stop before the manifest check removes it (tool_cleanup).
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; tool_cleanup; (exit $_rc); _kit_exit' EXIT
docker build --label "io.shared-terminal.backup-tool=$TARGET" -t "$TOOL" "$SRC" >"$LOG/backup-tool-build.log" 2>&1 || stop "tool build failed (backup-tool-build.log)"
echo "── the tool is the target (backend markers, literal) ──"
markers_check "$TOOL" || stop "the tool built from $TARGET lacks the release's backend markers"

BK=pre-r$REL-${TARGET:0:7}-$(date -u +%Y%m%dT%H%M%SZ)
HOSTDIR="$WR/.backups/$BK"
test ! -e "$HOSTDIR" || stop "$HOSTDIR exists"
APP=$(app_id)
START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "── backup $BK ──"
# In the backend's container the workspaces are always at this path, whatever WORKSPACE_ROOT is on the host.
# BACKUP_GROUP_GID unset for this one process: a pre-* backup is private whatever the nightly's group is (#570).
# shellcheck disable=SC2016 # $1 belongs to the sh inside the container
docker exec "$APP" sh -c 'unset BACKUP_GROUP_GID; exec npm run -s backup -- "$1"' sh "/var/shared-terminal/workspaces/.backups/$BK" >"$LOG/backup.txt" 2>&1 </dev/null || {
	tail -20 "$LOG/backup.txt"
	stop "backup failed"
}
test -d "$HOSTDIR" || stop "the backup is not at $HOSTDIR"
echo "$HOSTDIR" >"$LOG/backup-dir.txt"

echo "── manifest check ──"
backup_content_check "$HOSTDIR" || stop "the backup failed its manifest check (see above)"
python3 -I - "$HOSTDIR" "$START" "$WR" "${R[LEDGER_VERSION]}" "${H[RESTORE_TEST_SESSION]}" <<'PY' || stop "the backup failed its manifest check (see above)"
import hashlib, json, os, re, subprocess, sys
d, start, wr, ledger, restore_sid = sys.argv[1:6]
m = json.load(open(os.path.join(d, "manifest.json")))
assert m.get("version") == 2 and m["createdAt"][:19] >= start[:19] and m.get("tables"), "manifest header"
# The backup is taken BEFORE any migration of this release: its schema is the live one.
assert m["schemaVersion"] == int(ledger), f"schemaVersion {m['schemaVersion']} != {ledger}"
# #570: a pre-* backup is PRIVATE whatever BACKUP_GROUP_GID says: 0700 dirs, 0600 files.
assert os.stat(d).st_mode & 0o7777 == 0o700, "backup dir mode"
for root_, ds, fs_ in os.walk(d):
    for x in ds: assert os.stat(os.path.join(root_, x)).st_mode & 0o7777 == 0o700, f"dir mode {x}"
    for x in fs_: assert os.stat(os.path.join(root_, x)).st_mode & 0o7777 == 0o600, f"file mode {x}"
dbf = os.path.join(d, "db.sqlite")
assert os.path.getsize(dbf) == m["database"]["bytes"], "db.sqlite bytes"
h = hashlib.sha256()
with open(dbf, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""): h.update(chunk)
assert h.hexdigest() == m["database"]["sha256"], "db.sqlite sha256"
ws = os.path.join(d, "workspaces")
assert sorted(os.listdir(ws)) == sorted(f"{s}.tar.gz" for s in m["workspaces"]), "workspace tarball set"
on_disk = {n for n in os.listdir(wr) if re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", n)}
assert set(m["workspaces"]) <= on_disk and m["workspaces"], "workspace set"
assert restore_sid in m["workspaces"], f"RESTORE_TEST_SESSION {restore_sid} is not in the backup (02b could not test a restore)"
important = []
for sid, w in m["workspaces"].items():
    p = os.path.join(ws, f"{sid}.tar.gz"); assert os.path.getsize(p) == w["tarBytes"], sid
    r = subprocess.run(["tar", "-tzf", p], capture_output=True, env={**os.environ, "LC_ALL": "C"})
    assert r.returncode == 0 and not r.stderr, f"{sid} unreadable"
    assert len([x for x in r.stdout.split(b"\n") if x]) == w["fileCount"], f"{sid} count"
    cc = w.get("concurrentChanges")
    if not cc: continue
    if cc["truncated"]: important.append(f"{sid} truncated")
    s = re.escape(sid)
    for e in cc["paths"]:
        p_, k = e["path"], e["kind"]
        # Volatile by design: the CLI's own state, transcripts being appended, caches and test output.
        vol = ((k in ("changed","removed") and re.fullmatch(s + r"/\.st(/claude\.json(\.tmp\.[^/]+)?|/claude-state(/.*)?)?", p_)
                and not re.fullmatch(s + r"/\.st/claude-state/projects/.+\.jsonl", p_))
               or (k == "changed" and re.fullmatch(s + r"/\.st/claude-state/projects/.+\.jsonl", p_))
               or re.fullmatch(s + r"/(.+/)?(test-results|playwright-report|node_modules/\.cache|\.cache)(/.*)?", p_))
        if not vol: important.append(f"{sid[:8]} {k} {p_[len(sid)+1:][:80]}")
print("  manifest", m["createdAt"], "schema", m["schemaVersion"], "tables", len(m["tables"]), "workspaces", len(m["workspaces"]))
if important:
    print("  NON-VOLATILE concurrent changes:"); print("\n".join(important[:40])); sys.exit(1)
PY
touch "$LOG/backup-verified"
echo "  ok: manifest verified"
backup_tail
