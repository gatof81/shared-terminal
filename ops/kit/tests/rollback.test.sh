#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/rollback.test.sh — the Manager gate of bin/rollback.sh without root or Docker: manager_gate_reads
# (lib/common.sh) with the Docker side stubbed, feeding manager_rollback_gate (ops/lib/checks.sh, whose own
# cases are in ops/test/checks.test.sh), and the place the script calls it from. Run: bash tests/rollback.test.sh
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
# gate <what the Managers' read prints> <what the running count's read prints> [<app container id>] — the two
# reads through a stubbed docker (it tells them apart by the query it is given), then the gate. Each stub is a
# shell snippet: its output is the read's answer, its status the read's.
gate() {
	rm -rf "$T/g" && mkdir "$T/g"
	bash -c '
source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
M=$2 N=$3 G=$4 APP=$5
app_id() { printf "%s" "$APP"; }
docker() { echo "$2" >>"$G/docker.args"; case "$*" in *"ORDER BY a.name"*) (eval "$M") ;; *"m.state = ?"*) (eval "$N") ;; *) return 1 ;; esac; }
manager_gate_reads "$G"; echo "reads rc=$?"
manager_rollback_gate "$G/managers.tsv" "$G/running.txt"; echo "gate rc=$?"' _ "$HERE" "$1" "$2" "$T/g" "${3-app1}"
}
rc() { tail -1 <<<"$1"; }

out=$(gate 'printf "end\t0\n"' 'echo 0')
ok "no Manager: the gate passes and says nothing" '[ "$(rc "$out")" = "gate rc=0" ] && [ "$(wc -l <<<"$out")" = 2 ]'
ok "the reads run inside the app container" '[ "$(sort -u "$T/g/docker.args")" = app1 ] && [ "$(wc -l <"$T/g/docker.args")" = 2 ]'
ok "the reads never decide by their status" 'grep -qx "reads rc=0" <<<"$(gate "exit 1" "exit 1")"'
out=$(gate 'printf "jefe\tstopped\nend\t1\n"' 'echo 0')
ok "a stopped Manager with nothing running: passes" '[ "$(rc "$out")" = "gate rc=0" ]'
out=$(gate 'printf "jefe\trunning\nend\t1\n"' 'echo 0')
ok "a Manager whose session is running: refused, with its name" '[ "$(rc "$out")" = "gate rc=1" ] && grep -qF "Manager [jefe]: its session is [running]" <<<"$out"'
out=$(gate 'printf "jefe\tstopped\nend\t1\n"' 'echo 1')
ok "a message of a Manager running: refused" '[ "$(rc "$out")" = "gate rc=1" ] && grep -qF "1 message(s) of a Manager still running" <<<"$out"'
out=$(gate 'printf "jefe\tstopped\n"; exit 1' 'echo 0')
ok "the Managers read cut short (no end line): refused" '[ "$(rc "$out")" = "gate rc=1" ] && grep -qF "cut short or failed" <<<"$out"'
out=$(gate 'exit 1' 'echo 0')
ok "the Managers read failed (empty): refused, never read as no Manager" '[ "$(rc "$out")" = "gate rc=1" ] && grep -qF "is empty (failed)" <<<"$out"'
out=$(gate 'printf "end\t0\n"' 'exit 1')
ok "the running count read failed: refused, never read as zero" '[ "$(rc "$out")" = "gate rc=1" ] && grep -qF "not one number" <<<"$out"'
out=$(gate 'printf "end\t0\n"' 'echo "ERR no such column"')
ok "the running count read answered an error text: refused" '[ "$(rc "$out")" = "gate rc=1" ]'
out=$(gate '[ "$2" != none ] && printf "end\t0\n"' '[ "$2" != none ] && echo 0' "")
ok "no app container: both reads fail and the gate refuses" '[ "$(rc "$out")" = "gate rc=1" ] && [ "$(sort -u "$T/g/docker.args")" = none ]'

# ── where bin/rollback.sh calls it ──
S=$HERE/bin/rollback.sh
line() { grep -nE -- "$1" "$S" | head -1 | cut -d: -f1; }
GATE=$(line '^[[:space:]]*manager_rollback_gate ')
ok "rollback.sh runs the two reads and then the gate" '[ -n "$GATE" ] && [ "$(line "^[[:space:]]*manager_gate_reads ")" -lt "$GATE" ]'
ok "a refusal of the gate stops the script" 'sed -n "$((GATE + 1))p" "$S" | grep -qE "^[[:space:]]*stop "'
for w in 'gw checkout' 'docker tag ' 'dc up '; do
	ok "nothing moves before the gate: [$w] comes after it" '[ "$(line "^[^#]*$w")" -gt "$GATE" ]'
done
ok "the gate is skipped only for an image that knows the Manager or a schema without it" '[ "$(grep -c "not needed:" "$S")" = 2 ] && grep -qF "\"\$OLDMAX\" -ge \"\$MANAGER_SCHEMA\"" "$S"'
ok "--check leaves after the gates, before anything moves" '[ "$(line "--check: every gate passed")" -gt "$GATE" ] && [ "$(line "--check: every gate passed")" -lt "$(line "^[^#]*gw checkout")" ]'
ok "an unreadable schema is a refusal" 'grep -qF "stop \"could not read the live schema\"" "$S"'

echo "rollback.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
