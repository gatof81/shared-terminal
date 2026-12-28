#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/restore-test.test.sh — bin/restore-test.sh without root or Docker: its order (the disk floor before anything
# is written, the cleanup armed before the first container), what it never does (network, the Docker socket, the
# live database, printing the key) and the checks it makes. Run: bash tests/restore-test.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
S=$HERE/bin/restore-test.sh
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}
line() { grep -nE -- "$1" "$S" | head -1 | cut -d: -f1; }
code() { grep -vE '^[[:space:]]*#' "$S"; }

FLOOR=$(line '^\[ "\$AVAIL" -ge ')
ok "the floor is host.conf RESTORE_TEST_MIN_FREE_GIB, and none is a refusal" 'grep -qF "FLOOR=\${H[RESTORE_TEST_MIN_FREE_GIB]-}" "$S" && grep -qE "^\[ -n \"\\\$FLOOR\" \] \|\| stop " "$S"'
ok "the floor key is in the host.conf schema, optional, and public (a threshold)" 'grep -qx "	\"RESTORE_TEST_MIN_FREE_GIB:uint:?\"" "$HERE/lib/conf.sh" && grep -qx RESTORE_TEST_MIN_FREE_GIB "$HERE/public-keys.txt" && grep -q "^RESTORE_TEST_MIN_FREE_GIB=" "$HERE/host.conf.example"'
ok "the free space is measured where it restores" '[ "$(line "^AVAIL=")" -lt "$FLOOR" ] && grep -qF "df -B1 --output=avail \"\$BASE\"" "$S" && grep -qx "DEST=\$BASE/st-restore-test-r\$REL-\$STAMP" "$S"'
for w in 'mkdir ' 'docker build' 'probe ' 'trap '; do
	ok "nothing is written before the floor: [$w] comes after it" '[ "$(line "^[^#]*$w")" -gt "$FLOOR" ]'
done
ok "an unmeasurable disk is a refusal, never a pass" 'grep -qE "^\[\[ \\\$AVAIL =~ \^\[0-9\]\+\\$ \]\] \|\| stop " "$S"'
TRAP=$(line "^trap '_rc=")
ok "the cleanup is armed right after the destination exists, before the image is built" '[ "$TRAP" -gt "$(line "^mkdir -m 0700 \"\\\$DEST\"")" ] && [ "$TRAP" -lt "$(line "^docker build ")" ]'
ok "the cleanup removes the destination and the image, and keeps the step's status" 'sed -n "$(line "^cleanup\(\) \{"),$((TRAP - 1))p" "$S" | grep -qF "rm -rf -- \"\$DEST\"" && sed -n "$(line "^cleanup\(\) \{"),$((TRAP - 1))p" "$S" | grep -qF "docker image rm \"\$PROBE\"" && grep -qF "(exit \$_rc); _kit_exit" "$S"'
ok "every container: no network, the target image, removed after" '[ "$(code | grep -c "docker run")" = 1 ] && code | grep -qF "docker run --rm --pull never --network none --security-opt no-new-privileges " && code | grep -qF "\"\$PROBE\" \"\$@\""'
ok "never the Docker socket, the live database or the host workspaces" '! code | grep -qE "docker\.sock|DB_DIR|/var/lib/shared-terminal|\\\$WR[/\"]"'
ok "the key goes into the environment of the restore and the migrations only, never printed or written" '[ "$(code | grep -c -- "--env-file <(key)")" = 2 ] && ! code | grep -E "key\)? *>|echo .*key\)|key \|[^|]*(tee|>)"'
ok "the backup is mounted read-only" 'code | grep -qF -- "-v \"\$BK:/bk:ro\"" && code | grep -qF -- "-v \"\$BK:/backup:ro\""'
ok "db:migrate-check only when the release migrates" 'grep -qF "if [ \"\${R[MIGRATION]}\" = none ]; then" "$S" && [ "$(line "npm run -s db:migrate-check")" -gt "$(line "MIGRATION\]\}\" = none")" ]'
ok "the migration runs twice, and the second must change nothing" '[ "$(code | grep -c "^migrate \"")" = 2 ] && grep -qF "the second migration changes nothing" "$S"'
for c in "integrity_check" "ledger at the backup's version" "every table of the manifest with its rows" "ledger at the target's version" \
	"no foreign key violation" "every table keeps its rows" "acp:invariants: no violation"; do
	ok "checks: $c" 'grep -qF "chk \"$c" "$S"'
done
ok "the invariants report counts only (--counts)" 'grep -qF "acp:invariants -- /db/db.sqlite --counts" "$S"'
ok "the snapshot prints numbers and hashes, never a row" '! sed -n "/^SNAP_JS=/,/^snap()/p" "$S" | grep -qE "SELECT \* |\.get\("'
ok "a failure of a check fails the step" '[ "$(tail -1 "$S")" = "[ \"\$FAIL\" = 0 ]" ]'

echo "restore-test.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
