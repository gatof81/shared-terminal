#!/bin/bash
# shellcheck disable=SC2016 # every check is a single-quoted expression evaluated by ok(), on purpose
# tests/retention.test.sh — lib/retention.sh with the NAS and Docker replaced by stand-ins: what goes, what
# stays, and that a doubt removes nothing. Run: bash tests/retention.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}
A=pre-r16-847526e-20261123T220004Z
B=pre-r17-f369076-20261124T015954Z
C=pre-r15-05090a4-20261123T162844Z

plan() { printf '%s\n' "$@" | bash -c 'source "$1/lib/retention.sh"; retention_plan 1' _ "$HERE" | tr '\n' ' '; }
ok "plan: all but the newest, by the timestamp at the end of the name" '[ "$(plan $B $A $C)" = "$C $A " ]'
ok "plan: a re-proposed older release number with a later timestamp is the newest" '[ "$(plan pre-r9-aaaaaaa-20261201T000000Z $B)" = "$B " ]'
ok "plan: names that are not the kit pre-deploy names are never listed" '[ "$(plan $B demo-poststop-20261102T155007Z 2026-11-23T08-17-01-695Z pre-3.2-20261031T142720Z st-control-20261124T020938Z pre-legacy-20261031T231348Z)" = "" ]'
ok "plan: one backup → nothing to remove" '[ "$(plan $B)" = "" ]'

# A run: host has A, B (this run) and a nightly; the stand-ins read what the NAS "has" and which copies differ.
setup() {
	rm -rf "$T/r" && mkdir -p "$T/r/bk/$A" "$T/r/bk/$B" "$T/r/bk/2026-11-24T13-49-45-966Z" "$T/r/log"
	echo x >"$T/r/bk/$A/f" && echo x >"$T/r/bk/$B/f" && echo x >"$T/r/bk/2026-11-24T13-49-45-966Z/f"
	echo "$T/r/bk/$B" >"$T/r/log/backup-dir.txt"
	printf '%s\n' "$@" >"$T/r/nas"
	: >"$T/r/differs" && : >"$T/r/removed" && : >"$T/r/rmi"
}
run() {
	bash -c '
source "$1/lib/retention.sh"; R=$2/r; LOG=$R/log; FROM=847526e; declare -A H=([APP_IMAGE_REPO]=app [NAS_MANUAL_DIR]=manual)
nas_host() { [ ! -e "$R/nonas" ] && echo u@h; }
nas_manual_names() { cat "$R/nas"; }
nas_identical() { ! grep -qxF "$2" "$R/differs"; }
nas_remove_manual() { echo "$1" >>"$R/removed"; }
docker() { if [ "$1" = images ]; then printf "%s\n" latest rollback-847526e rollback-05090a4 rollback-503adb2; else echo "$2" >>"$R/rmi"; fi; }
release_retention; echo "rc=$?"' _ "$HERE" "$T"
}
setup "$A" "$B" "$C" demo-poststop-20261102T155007Z
out=$(run)
ok "run: host backups identical on the NAS are removed, the nightly is not" '[ ! -e "$T/r/bk/$A" ] && [ ! -e "$T/r/bk/$B" ] && [ -e "$T/r/bk/2026-11-24T13-49-45-966Z/f" ]'
ok "run: the NAS loses the older pre-deploy backups and keeps this run and the rest" '[ "$(sort "$T/r/removed" | tr "\n" " ")" = "$C $A " ]'
ok "run: older rollback tags go, this release keeps its own, latest is not touched" '[ "$(sort "$T/r/rmi" | tr "\n" " ")" = "app:rollback-05090a4 app:rollback-503adb2 " ]'
ok "run: always rc 0" 'grep -q "^rc=0$" <<<"$out"'
# KEEP_ROLLBACK_TAGS in the kit's config directory: backups are handled as always, no rollback tag is removed.
setup "$A" "$B" "$C"
mkdir -p "$T/etc" && : >"$T/etc/KEEP_ROLLBACK_TAGS"
out=$(KIT_ETC="$T/etc" run)
ok "KEEP_ROLLBACK_TAGS: no rollback tag is removed, and it says so" '[ ! -s "$T/r/rmi" ] && grep -q "rollback tags untouched" <<<"$out"'
ok "KEEP_ROLLBACK_TAGS: the backups are still handled, rc 0" '[ ! -e "$T/r/bk/$B" ] && [ "$(sort "$T/r/removed" | tr "\n" " ")" = "$C $A " ] && grep -q "^rc=0$" <<<"$out"'
rm -rf "$T/kit"

setup "$A" "$B" "$C"
echo "$B" >"$T/r/differs"
out=$(run)
ok "this run differs on the NAS → it stays on the host and the NAS is not touched" '[ -e "$T/r/bk/$B/f" ] && [ ! -s "$T/r/removed" ] && grep -q "NAS untouched" <<<"$out" && grep -q "^rc=0$" <<<"$out"'
ok "…while another one that IS identical still leaves the host" '[ ! -e "$T/r/bk/$A" ]'

setup "$A" "$B" pre-r18-0123abc-20261130T000000Z
out=$(run)
ok "a newer pre-deploy backup on the NAS than this run → NAS not touched" '[ ! -s "$T/r/removed" ] && grep -q "NAS untouched" <<<"$out"'

setup "$A"
out=$(run)
ok "this run not on the NAS → it stays on the host, NAS not touched" '[ -e "$T/r/bk/$B/f" ] && [ ! -s "$T/r/removed" ]'

setup "$A" "$B"
touch "$T/r/nonas"
out=$(run)
ok "no NAS → nothing removed anywhere, rc 0" '[ -e "$T/r/bk/$A/f" ] && [ -e "$T/r/bk/$B/f" ] && [ ! -s "$T/r/removed" ] && [ ! -s "$T/r/rmi" ] && grep -q "^rc=0$" <<<"$out"'
rm "$T/r/nonas"

setup "$A" "$B"
echo "$T/r/bk/2026-11-24T13-49-45-966Z" >"$T/r/log/backup-dir.txt"
out=$(run)
ok "a backup dir that is not a kit pre-deploy name → nothing done" '[ -e "$T/r/bk/$A/f" ] && [ ! -s "$T/r/removed" ] && [ ! -s "$T/r/rmi" ] && grep -q "nothing done" <<<"$out"'

setup "$A" "$B"
ln -s "$T/r/bk/2026-11-24T13-49-45-966Z" "$T/r/bk/pre-r1-0000000-20260101T000000Z"
printf '%s\n' "$A" "$B" pre-r1-0000000-20260101T000000Z >"$T/r/nas"
out=$(run)
ok "a symlink with a kit name is never followed or removed" '[ -L "$T/r/bk/pre-r1-0000000-20260101T000000Z" ] && [ -e "$T/r/bk/2026-11-24T13-49-45-966Z/f" ]'

ok "nas_remove_manual refuses a name that is not the kit pre-deploy name" '! bash -c "source \"$HERE/lib/retention.sh\"; _ret_nas() { echo CALLED; }; nas_remove_manual demo-poststop-20261102T155007Z" | grep CALLED >/dev/null'

# The caller's line, exactly as 06 has it and under 06's shell options: whatever the cleanup does, 06 goes on.
CALL=$(grep -F '(release_retention)' "$HERE/bin/06-acp-acceptance.sh")
OPTS=$(grep -m1 '^set -' "$HERE/bin/06-acp-acceptance.sh")
caller() { # $1 = declarations for H, $2 = body of nas_manual_names
	bash -c '
'"$OPTS"'
source "$1/lib/retention.sh"; R=$2/r; LOG=$R/log; FROM=847526e; RC=0; '"$1"'
nas_host() { echo u@h; }
nas_manual_names() { '"$2"'; }
nas_identical() { return 0; }
nas_remove_manual() { echo "$1" >>"$R/removed"; }
docker() { if [ "$1" = images ]; then echo rollback-05090a4; else echo "$2" >>"$R/rmi"; fi; }
'"$CALL"'
echo "after rc=$RC"' _ "$HERE" "$T"
}
ok "06 calls the retention in a subshell and has shell options to protect against" '[ -n "$CALL" ] && grep -q u <<<"$OPTS"'
setup "$A" "$B"
out=$(caller 'declare -A H=([NAS_MANUAL_DIR]=manual)' 'cat "$R/nas"' 2>/dev/null)
ok "H[] without APP_IMAGE_REPO under 06’s options → the caller goes on" '[ "$(tail -1 <<<"$out")" = "after rc=0" ]'
setup "$A" "$B"
out=$(caller 'declare -A H=([APP_IMAGE_REPO]=app [NAS_MANUAL_DIR]=manual); unset FROM' 'cat "$R/nas"' 2>/dev/null)
ok "an unset name inside the cleanup (FROM) → it aborts and says so, the caller goes on" 'grep -q "retention: aborted" <<<"$out" && [ "$(tail -1 <<<"$out")" = "after rc=0" ]'
setup demo-poststop-20261102T155007Z
out=$(caller 'declare -A H=([APP_IMAGE_REPO]=app [NAS_MANUAL_DIR]=manual)' 'cat "$R/nas"' 2>/dev/null)
ok "a NAS with no pre-deploy backup at all → nothing removed, the caller goes on" '[ ! -s "$T/r/removed" ] && [ -e "$T/r/bk/$B/f" ] && [ "$(tail -1 <<<"$out")" = "after rc=0" ]'
setup "$A" "$B"
# shellcheck disable=SC2034 # read inside the single-quoted check below
out=$(caller 'declare -A H=([APP_IMAGE_REPO]=app [NAS_MANUAL_DIR]=manual)' 'exit 7' 2>/dev/null)
ok "a cleanup that exits by itself → the caller goes on" '[ "$(tail -1 <<<"$out")" = "after rc=0" ]'

echo "retention tests: $pass passed, $fail failed"
[ "$fail" = 0 ]
