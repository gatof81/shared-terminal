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
# What restore-test shares with bin/lab.sh lives in lib/common.sh: a function's body, without its comments.
fn() { sed -n "/^$1() {/,/^}/p" "$HERE/lib/common.sh" | grep -vE '^[[:space:]]*#'; }

FLOOR=$(line '^\[ "\$AVAIL" -ge ')
ok "the floor is host.conf RESTORE_TEST_MIN_FREE_GIB, and none is a refusal" 'grep -qF "FLOOR=\${H[RESTORE_TEST_MIN_FREE_GIB]-}" "$S" && grep -qE "^\[ -n \"\\\$FLOOR\" \] \|\| stop " "$S"'
ok "the floor key is in the host.conf schema, optional, and public (a threshold)" 'grep -qx "	\"RESTORE_TEST_MIN_FREE_GIB:uint:?\"" "$HERE/lib/conf.sh" && grep -qx RESTORE_TEST_MIN_FREE_GIB "$HERE/public-keys.txt" && grep -q "^RESTORE_TEST_MIN_FREE_GIB=" "$HERE/host.conf.example"'
ok "the free space is measured where it restores" '[ "$(line "^AVAIL=")" -lt "$FLOOR" ] && grep -qF "df -B1 --output=avail \"\$BASE\"" "$S" && grep -qx "DEST=\$BASE/st-restore-test-r\$REL-\$STAMP" "$S"'
for w in 'mkdir ' 'docker build' 'probe ' 'trap '; do
	ok "nothing is written before the floor: [$w] comes after it" '[ "$(line "^[^#]*$w")" -gt "$FLOOR" ]'
done
ok "what a running 02b has yet to write is measured before anything is written" '[ "$(line "^OFFHOST=\\\$\(offhost_reserve ")" -lt "$FLOOR" ] && grep -qF "NEED=\$((FLOOR * 1024 * 1024 * 1024 + OFFHOST))" "$S" && grep -qF "[ \"\$AVAIL\" -ge \"\$NEED\" ] ||" "$S"'
# The real disk block of bin/restore-test.sh (from "── disk ──" to its "ok:" line) in a scratch LOG: a df double
# answers $1 bytes free; $2 = 02b's state (none | running | finished); sparse files stand for the backup (10 GiB), what
# 02b downloaded of it (4 GiB) and the workspaces (3 GiB). The floor is 25 GiB. Prints what the block said.
D=$(mktemp -d)
mkdir -p "$D/log" "$D/tmp/st-offhost-verify-r9-X/bk" "$D/bk" "$D/ws"
truncate -s 10G "$D/bk/db.sqlite" && truncate -s 4G "$D/tmp/st-offhost-verify-r9-X/bk/db.sqlite" && truncate -s 3G "$D/ws/f"
diskrun() {
	rm -f "$D/log/02b-offhost.out" "$D/log/02b-offhost.result"
	case $2 in running) : >"$D/log/02b-offhost.out" ;; finished) : >"$D/log/02b-offhost.out" && : >"$D/log/02b-offhost.result" ;; esac
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
declare -A H=([RESTORE_TEST_MIN_FREE_GIB]=25)
LOG=$2/log REL=9 WR=$2/ws BK=$2/bk
AV=$3; df() { printf "Avail\n%s\n" "$AV"; }
eval "$(sed -n "/^echo \"── disk ──\"$/,/^echo \"  ok: /p" "$1/bin/restore-test.sh" | sed "s|^BASE=/var/tmp$|BASE=$2/tmp|")"
echo CONTINUES' _ "$HERE" "$D" "$1" 2>&1
}
G=1073741824
# Floor with 02b running: 25 + (10 - 4) + 3 + 2 = 36 GiB.
out=$(diskrun $((35 * G)) running)
ok "02b running, not room for both: a stop with the numbers, nothing after it" 'grep -qF "STOP: $D/tmp has 35 GiB free, below the floor of 25 GiB (RESTORE_TEST_MIN_FREE_GIB) plus 11 GiB that 02b-offhost, still running for this LOG, has yet to write there: nothing written" <<<"$out" && ! grep -q CONTINUES <<<"$out"'
out=$(diskrun $((36 * G)) running)
ok "02b running, room for both: it goes on" 'grep -qF "ok: $D/tmp has 36 GiB free (floor 25 GiB plus 11 GiB that 02b-offhost" <<<"$out" && grep -q CONTINUES <<<"$out"'
out=$(diskrun $((25 * G)) none)
ok "no 02b: the floor of always, and 25 GiB are enough" 'grep -qxF "  ok: $D/tmp has 25 GiB free (floor 25 GiB)" <<<"$out" && grep -q CONTINUES <<<"$out"'
out=$(diskrun $((25 * G - 1)) none)
ok "no 02b: below the floor of always is a stop" 'grep -qF "STOP: $D/tmp has 24 GiB free, below the floor of 25 GiB (RESTORE_TEST_MIN_FREE_GIB): nothing written" <<<"$out" && ! grep -q CONTINUES <<<"$out"'
out=$(diskrun $((25 * G)) finished)
ok "02b already finished (its .result): the floor of always" 'grep -qxF "  ok: $D/tmp has 25 GiB free (floor 25 GiB)" <<<"$out"'
rm -rf "$D/ws"
out=$(diskrun $((100 * G)) running)
ok "02b running and its share unmeasurable: a stop, never a pass" 'grep -qF "STOP: 02b-offhost is running for this LOG and what it has yet to write" <<<"$out" && ! grep -q CONTINUES <<<"$out"'
rm -rf "$D"
ok "an unmeasurable disk is a refusal, never a pass" 'grep -qE "^\[\[ \\\$AVAIL =~ \^\[0-9\]\+\\$ \]\] \|\| stop " "$S"'
TRAP=$(line "^trap '_rc=")
ok "the cleanup is armed right after the destination exists, before the image is built" '[ "$TRAP" -gt "$(line "^mkdir -m 0700 \"\\\$DEST\"")" ] && [ "$TRAP" -lt "$(line "^docker build ")" ]'
ok "the cleanup removes the destination and the image, and keeps the step's status" 'sed -n "$(line "^cleanup\(\) \{"),$((TRAP - 1))p" "$S" | grep -F "rm -rf -- \"\$DEST\"" >/dev/null && sed -n "$(line "^cleanup\(\) \{"),$((TRAP - 1))p" "$S" | grep -F "docker image rm \"\$PROBE\"" >/dev/null && grep -qF "(exit \$_rc); _kit_exit" "$S"'
ok "two kinds of container: the target image's probes (removed after each) and the previous image's boot" '! code | grep "docker run" >/dev/null && code | grep -xF "probe() { copy_run \"\$PROBE\" \"\$@\"; }" >/dev/null && fn copy_run | grep -F "docker run --rm --pull never --network none --security-opt no-new-privileges " >/dev/null && [ "$(code | grep -c "^boot_on_copy ")" = 1 ]'
ok "never the Docker socket, the live database or the host workspaces" '! code | grep -E "docker\.sock|DB_DIR|/var/lib/shared-terminal|\\\$WR[/\"]" >/dev/null'
ok "the key goes into the environment of the restore, the migrations and the previous image only, never printed or written" '[ "$(code | grep -c -- "--env-file <(copy_key")" = 2 ] && fn boot_on_copy | grep -F -- "--env-file <(copy_key; copy_jwt)" >/dev/null && ! { code; fn boot_on_copy; } | grep -E "key\)? *>|echo .*key\)|key \|[^|]*(tee|>)"'
ok "the backup is mounted read-only" 'code | grep -F -- "-v \"\$BK:/bk:ro\"" >/dev/null && code | grep -F -- "-v \"\$BK:/backup:ro\"" >/dev/null'
ok "db:migrate-check only when the release migrates" 'grep -qF "if [ \"\${R[MIGRATION]}\" = none ]; then" "$S" && [ "$(line "npm run -s db:migrate-check")" -gt "$(line "MIGRATION\]\}\" = none")" ]'
ok "the migration runs twice, and the second must change nothing" '[ "$(code | grep -c "^migrate \"")" = 2 ] && grep -qF "the second migration changes nothing" "$S"'
for c in "integrity_check" "ledger at the backup's version" "every table of the manifest with its rows" "ledger at the target's version" \
	"no foreign key violation" "every table keeps its rows" "acp:invariants: no violation"; do
	ok "checks: $c" 'grep -qF "chk \"$c" "$S"'
done
# The real "every table keeps its rows" lines of bin/restore-test.sh on two snapshots: $1 = the migrated copy's rows
# (the restored one is fixed: ledger 62, users 3, sessions 5), $2 = MIGRATION_DROPS. Prints the chk's line.
rowsrun() {
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/common.sh"
OUT=$(mktemp -d); R[MIGRATION_DROPS]=$3
printf "rows schema_migrations 62\nrows users 3\nrows sessions 5\n" >"$OUT/snap-restored.txt"
printf "%b" "$2" >"$OUT/snap-migrated.txt"
eval "$(grep -E "^(snap_field rows \"\\\$OUT/snap-restored.txt\" \| while|chk \"every table keeps its rows)" "$1/bin/restore-test.sh")"
rm -rf "$OUT"' _ "$HERE" "$1" "$2"
}
ok "rows kept: a migration that adds one ledger row and keeps every other table passes (#1672)" '[ "$(rowsrun "rows schema_migrations 63\nrows users 3\nrows sessions 5\n" "")" = "  ok: every table keeps its rows (but the declared drops) ()" ]'
ok "rows kept: a table that loses rows is still a FAIL" 'rowsrun "rows schema_migrations 63\nrows users 2\nrows sessions 5\n" "" | grep -qF "FAIL: every table keeps its rows (but the declared drops) (got '"'"'users 3;'"'"'"'
ok "rows kept: a declared drop may go" 'rowsrun "rows schema_migrations 63\nrows users 3\n" "sessions" | grep -q "ok: every table keeps its rows"'
ok "the invariants report counts only (--counts)" 'grep -qF "acp:invariants -- /db/db.sqlite --counts" "$S"'
ok "the snapshot prints numbers and hashes, never a row" 'sed -n "/^COPY_SNAP_JS=/,/^copy_snapshot()/p" "$HERE/lib/common.sh" | grep -F "readOnly: true" >/dev/null && ! sed -n "/^COPY_SNAP_JS=/,/^copy_snapshot()/p" "$HERE/lib/common.sh" | grep -E "SELECT \* |\.get\(" >/dev/null'
# ── the previous image on the migrated copy: the evidence for an automatic rollback ──
OLDRUN=$(line '^boot_on_copy "\$OLDBOOT" "\$OLD" "\$DEST/db" "\$DEST/ws" ')
BOOT=$(fn boot_on_copy)
ok "the previous image boots after every check of the copy (the invariants included)" '[ -n "$OLDRUN" ] && [ "$OLDRUN" -gt "$(line "acp:invariants: no violation")" ]'
ok "it is FROM_IMAGE, the image a rollback goes back to" 'grep -qF "[ \"\$OLD\" = \"\${R[FROM_IMAGE]}\" ] || stop " "$S" && sed -n "${OLDRUN}p" "$S" | grep -F "boot_on_copy \"\$OLDBOOT\" \"\$OLD\" " >/dev/null'
ok "its container: no network, never pulled, no new privileges, only the copy mounted" 'grep -qF -- "--pull never --network none --security-opt no-new-privileges" <<<"$BOOT" && [ "$(grep -o -- "-v " <<<"$BOOT" | wc -l)" = 2 ] && grep -qF -- "-v \"\$db:/db\" -v \"\$ws:/ws\"" <<<"$BOOT" && sed -n "${OLDRUN}p" "$S" | grep -F "\"\$DEST/db\" \"\$DEST/ws\"" >/dev/null'
ok "a throwaway JWT_SECRET drawn per start, into its environment only" 'grep -qF "copy_jwt() { echo \"JWT_SECRET=\$(od -An -N32 -tx1 /dev/urandom" "$HERE/lib/common.sh" && [ "$(grep -c "copy_jwt" <<<"$BOOT")" = 1 ] && ! code | grep jwt >/dev/null'
ok "its /health is asked inside its own container, and a container that stopped ends the wait" 'grep -qF "docker exec \"\$name\" node -e '"'"'fetch(\"http://127.0.0.1:3001/health\")" <<<"$BOOT" && grep -qF "{{.State.Running}}" <<<"$BOOT"'
ok "the cleanup removes its container before the copy it mounts" '[ "$(line "remove_container \"\\\$OLDBOOT\"")" -lt "$(line "rm -rf -- \"\\\$DEST\"")" ] && [ "$(line "^OLDBOOT=")" -lt "$TRAP" ]'
CLEAN=$(sed -n "$(line "^cleanup\(\) \{"),$((TRAP - 1))p" "$S")
ok "the cleanup says removed only of what is gone: the container only when remove_container found it gone" 'grep -qxF "	remove_container \"\$OLDBOOT\" && gone+=(\"\$OLDBOOT\") || left=1" <<<"$CLEAN" && [ "$(grep -c "echo \"  removed" <<<"$CLEAN")" = 1 ] && grep -qxF "	[ \${#gone[@]} = 0 ] || echo \"  removed \${gone[*]}\"" <<<"$CLEAN" && ! grep -F ">/dev/null 2>&1" <<<"$CLEAN" | grep -qF "docker rm"'
ok "the cleanup is not cut by a signal, and what it leaves turns the step into a FAIL" 'grep -qxF "	trap '"'"''"'"' TERM INT HUP" <<<"$CLEAN" && grep -qxF "	return 1" <<<"$CLEAN" && grep -qF "cleanup || { [ \"\$_rc\" != 0 ] || _rc=1; }; (exit \$_rc); _kit_exit" "$S"'
# The real cleanup and trap of bin/restore-test.sh, on a Docker double: a step whose checks passed (exit 0) whose
# previous image's container cannot be removed ends in FAIL, never says it removed it, and says what it left.
T=$(mktemp -d)
cleanrun() { # $1 = the double's docker body; $2 = the step's own exit status
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
KIT_STEP=restore-test; KIT_RESULT_FILE=
OUT=$2; echo "ROLLBACK_EVIDENCE=yes" >"$OUT/rollback-evidence.txt"; DEST=$2/dest; PROBE=st-restore-test:abc; OLDBOOT=st-restore-test-prev-r9-X; mkdir -p "$DEST"
wait_image_unused() { :; }
eval "docker() { $3; }"
eval "$(sed -n "/^cleanup() {/,/^}/p" "$1/bin/restore-test.sh")"
eval "$(grep "^trap '"'"'_rc=" "$1/bin/restore-test.sh")"
exit "$4"' _ "$HERE" "$T" "$1" "$2"
}
STAYS='case $1 in rm) echo "Error response from daemon: cannot kill" >&2; return 1 ;; ps) echo abc123 ;; image) return 1 ;; esac'
GONE='case $1 in image) return 1 ;; esac'
out=$(cleanrun "$STAYS" 0); rc=$?
ok "cleanup on a double whose rm fails: the step is not OK, exits 1" '[ "$rc" = 1 ] && [ "$(tail -1 <<<"$out")" = "RESULT restore-test FAIL rc=1" ]'
ok "cleanup on a double whose rm fails: never says it removed the container, says what it left" '! grep -E "removed.*st-restore-test-prev" <<<"$out" >/dev/null && grep -q "NOT REMOVED: container st-restore-test-prev-r9-X" <<<"$out" && grep -q "cannot kill" <<<"$out" && grep -q "^  FAIL: the cleanup left .*: st-ops cleanup-plan lists it, cleanup <plan> removes it$" <<<"$out"'
ok "cleanup that leaves something withdraws the rollback evidence file, and says so" '! [ -e "$T/rollback-evidence.txt" ] && grep -q "^  rollback evidence withdrawn: " <<<"$out"'
out=$(cleanrun "$STAYS" 1); rc=$?
ok "cleanup that leaves something keeps a failed step's own status" '[ "$(tail -1 <<<"$out")" = "RESULT restore-test FAIL rc=1" ]'
out=$(cleanrun "$GONE" 0); rc=$?
ok "cleanup that removes everything: the step keeps its OK and says what it removed" '[ "$rc" = 0 ] && [ "$(tail -1 <<<"$out")" = "RESULT restore-test OK rc=0" ] && grep -q "^  removed st-restore-test-prev-r9-X .*/dest st-restore-test:abc$" <<<"$out" && ! grep -q "NOT REMOVED" <<<"$out"'
ok "cleanup that removes everything keeps the evidence file of a run in OK" '[ -s "$T/rollback-evidence.txt" ] && ! grep -q "withdrawn" <<<"$out"'
rm -rf "$T"
EVID=$(line '^if \[ "\$FAIL" = 0 \] && \[ "\$BOOTED" = yes \] && \[ "\$MGR" = not-needed \]; then$')
ok "the evidence line only when every check passed, the old image answered and the Manager gate does not concern it" '[ -n "$EVID" ] && sed -n "$((EVID + 1))p" "$S" | grep -F "echo \"ROLLBACK_EVIDENCE=yes image=\$OLD ledger=\$(expected_ledger) manager-gate=not-needed\" | tee \"\$OUT/rollback-evidence.txt\"" >/dev/null'
ok "the Manager gate does not concern it only when the previous image knows the Manager" 'grep -qF "[[ \$OLDMAX =~ ^[0-9]+\$ ]] && [ \"\$OLDMAX\" -ge \"\$MANAGER_SCHEMA\" ]; then" "$S" && [ "$(grep -c "^	MGR=" "$S")" = 2 ]'
ok "a failure of a check fails the step" '[ "$(tail -1 "$S")" = "[ \"\$FAIL\" = 0 ]" ]'

echo "restore-test.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
