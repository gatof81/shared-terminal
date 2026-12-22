# shellcheck shell=bash
# lib/backup.sh — the tail of 02-backup.sh, shared with 02c-finish.sh (which re-runs it when 02 stopped after
# its manifest check passed). Needs: LOG, WR, R/H (load_run), TOOL.

# tool_cleanup — 02's EXIT path: the tool image is removed when 02 stops BEFORE its manifest check passed
# (02c cannot apply then, and a leftover image makes the next run stop on "already exists"). After the check
# passed it stays: 02c re-runs the tail with it. Only ever called once 02 built the image itself.
tool_cleanup() {
	[ -e "$LOG/backup-verified" ] && return 0
	docker image inspect "$TOOL" >/dev/null 2>&1 || return 0
	if wait_image_unused "$TOOL" 60 && docker image rm "$TOOL" >/dev/null; then
		echo "  removed $TOOL (02 stopped before its manifest check passed)"
	else
		echo "  WARN: could not remove $TOOL — remove it before the next run (docker image rm $TOOL)"
	fi
}

# backup_content_check <backup dir> — what a backup directory may hold: db.sqlite, manifest.json, workspaces and,
# exactly when the manifest declares `shared` (#894: the database has shared files), shared.tar.gz. A declared
# tarball must be the manifest's: its bytes, exactly `fileCount` regular `.shared/<sha256>` members, each
# hashing to its name, the gzip read to its end — the rules the restore applies before it writes anything
# (the nightly's st-backup-nas.sh checks the same). Prints one line; returns 1 on any difference.
backup_content_check() {
	python3 -I - "$1" <<'PY'
import gzip, hashlib, json, os, re, sys, tarfile, zlib
d = sys.argv[1]
try:
    m = json.load(open(os.path.join(d, "manifest.json")))
    sh, shp = m.get("shared"), os.path.join(d, "shared.tar.gz")
    want = ["db.sqlite", "manifest.json", "workspaces"] + (["shared.tar.gz"] if sh is not None else [])
    assert sorted(os.listdir(d)) == sorted(want), f"backup dir content: {sorted(os.listdir(d))}, the manifest allows {sorted(want)}"
    if sh is None:
        print("  ok: backup dir content (no shared files declared)")
        sys.exit(0)
    assert os.path.isfile(shp) and not os.path.islink(shp), "shared.tar.gz is not a regular file"
    assert os.path.getsize(shp) == sh["tarBytes"], "shared.tar.gz: size"
    count = 0
    try:
        with tarfile.open(shp, "r:gz") as tf:
            for t in tf:
                assert t.isfile() and re.fullmatch(r"\.shared/[0-9a-f]{64}", t.name), "shared.tar.gz: a member is not a .shared/<sha256> file"
                f, fh = tf.extractfile(t), hashlib.sha256()
                while b := f.read(1 << 20):
                    fh.update(b)
                assert fh.hexdigest() == t.name[8:], f"shared.tar.gz: {t.name} does not hash to its name"
                count += 1
        with gzip.open(shp, "rb") as g:
            while g.read(1 << 20):
                pass
    except (OSError, EOFError, tarfile.TarError, zlib.error) as e:
        raise AssertionError(f"shared.tar.gz: unreadable ({type(e).__name__}: {e})")
    assert count == sh["fileCount"], f"shared.tar.gz: {count} files, manifest says {sh['fileCount']}"
    miss = sh.get("missing", [])
    assert isinstance(miss, list) and all(isinstance(x, str) and re.fullmatch(r"[0-9a-f]{64}", x) for x in miss), "shared: missing is not a list of sha256"
    print(f"  ok: backup dir content; shared.tar.gz {count} file(s), {sh['tarBytes']} bytes, {len(miss)} declared missing")
except (AssertionError, KeyError, TypeError, ValueError, OSError) as e:
    print(f"  FAIL: {e}")
    sys.exit(1)
PY
}

backup_tail() {
	local hostdir tmax bsv ct
	hostdir=$(cat "$LOG/backup-dir.txt") || stop "backup-dir.txt missing"
	test -f "$LOG/backup-verified" || stop "the backup's manifest check did not pass in 02 (no $LOG/backup-verified)"
	docker image inspect "$TOOL" >/dev/null 2>&1 || stop "$TOOL is gone: run 02 again with a new 01"
	# M = the dist of a clean build of the target: 04 requires the new image to be byte-identical to it.
	docker run --rm --network none --entrypoint sh "$TOOL" -c 'cd /app && find dist -type f | LC_ALL=C sort | xargs sha256sum' >"$LOG/M-dist-all.txt" ||
		stop "could not list the tool's dist"
	test -s "$LOG/M-dist-all.txt" || stop "M-dist-all.txt is empty"
	echo "  M (clean build of the target): $(wc -l <"$LOG/M-dist-all.txt") files, js $(grep '\.js$' "$LOG/M-dist-all.txt" | sha256sum | cut -c1-12)"
	# The migration step: the target's highest version is the expected one; the backup is taken BEFORE it.
	tmax=$(ledger_versions_in_image "$TOOL" | tail -1)
	bsv=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]+"/manifest.json"))["schemaVersion"])' "$hostdir")
	[ "$tmax" = "$(expected_ledger)" ] && [ "$bsv" = "${R[LEDGER_VERSION]}" ] ||
		stop "versions: target max v$tmax (want $(expected_ledger)), backup schema v$bsv (want ${R[LEDGER_VERSION]}) — nothing deployed"
	# Data loss is never implicit: what the target's pending migrations drop is exactly what the release declares.
	local want got
	want=$(lst R MIGRATION_DROPS | LC_ALL=C sort)
	got=$(image_declared_drops "$TOOL" "${R[LEDGER_VERSION]}" "$tmax") ||
		stop "could not read the drops the target's migrations declare (see the line above) — nothing deployed"
	[ "$want" = "$got" ] ||
		stop "MIGRATION_DROPS: the release declares [$(tr '\n' ' ' <<<"$want")], the target's migrations declare [$(tr '\n' ' ' <<<"$got")] — nothing deployed"
	if [ -n "$want" ]; then
		echo "  ok: the migration DROPS exactly what the release declares: $(tr '\n' ' ' <<<"$want")"
	else
		echo "  ok: the target's migrations above v${R[LEDGER_VERSION]} declare no drop, and the release declares none"
	fi
	echo "PASS migration step: backup v$bsv -> target v$tmax (MIGRATION=${R[MIGRATION]})" >"$LOG/migrate-check.txt"
	echo "  ok: $(cat "$LOG/migrate-check.txt")"
	# `docker run --rm` removes its container asynchronously: wait until nothing uses the tool image.
	wait_image_unused "$TOOL" 60 || stop "$TOOL still in use after 60 s"
	docker image rm "$TOOL" >/dev/null || stop "could not remove $TOOL"
	# Independent copy of the whole control tree (#520 owner condition), not through the backup tool.
	ct="$WR/.backups/st-control-$(date -u +%Y%m%dT%H%M%SZ)"
	test ! -e "$ct" || stop "$ct exists"
	if ! mkdir "$ct" || ! tar -C "$WR" -czf "$ct/st-control.tar.gz" .st-control; then stop "st-control copy failed"; fi
	(cd "$WR" && find .st-control -type f -print0 | sort -z | xargs -0 sha256sum) >"$ct/SHA256SUMS.files"
	sha256sum "$ct/st-control.tar.gz" | sed "s#$ct/##" >"$ct/SHA256SUMS"
	gzip -t "$ct/st-control.tar.gz" || stop "st-control copy unreadable"
	[ "$(tar -tzf "$ct/st-control.tar.gz" | grep -vc '/$')" = "$(wc -l <"$ct/SHA256SUMS.files")" ] || stop "st-control copy count"
	echo "$ct" >"$LOG/st-control-copy-dir.txt"
	echo "  ok: backup $hostdir; st-control copy $ct ($(wc -l <"$ct/SHA256SUMS.files") files)"
}
