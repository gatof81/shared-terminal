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

# ── the backend down: the same reads on the database file (KIT_DB=stopped, db_node) ──
IMG=sha256:$(printf 'b%.0s' {1..64})
# stopped <body> [<app container id>] — a stubbed docker: inspect answers the app's image and its database mount
# ($T/s/mount, empty = none), run records its argv and answers what $T/s/answer says.
stopped() {
	rm -rf "$T/s" && mkdir "$T/s"
	printf '%s' "${MOUNT-/srv/db-dir}" >"$T/s/mount"
	bash -c '
source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
S=$2 IMG=$3 APP=$5
app_id() { printf "%s" "$APP"; }
docker() {
	case $1 in
	inspect) case "$*" in *Mounts*) cat "$S/mount" ;; *.Image*) echo "$IMG" ;; *State*) cat "$S/state" ;; esac ;;
	run) printf "%s\n" "$@" >"$S/run.args"; [ -f "$S/answer" ] && sh -c "$(cat "$S/answer")" ;;
	exec) echo exec >>"$S/exec.log" ;;
	esac
}
KIT_DB=stopped
eval "$4"' _ "$HERE" "$T/s" "$IMG" "$1" "${2-app1}"
}
args() { paste -sd' ' "$T/s/run.args"; }
echo 'echo "[{\"n\":3}]"' >"$T/answer-n3"
out=$(stopped 'cp "$S/../answer-n3" "$S/answer"; q "SELECT COUNT(*) AS n FROM sessions WHERE status = ?" running')
ok "stopped: q answers the rows the file gives" '[ "$out" = "[{\"n\":3}]" ]'
ok "stopped: a throwaway container of the app's image, no network, never pulled" '[[ "$(args)" == "run --rm --pull never --network none "* ]] && grep -qx -- "--entrypoint" "$T/s/run.args" && [ "$(grep -A1 -x -- "--entrypoint" "$T/s/run.args" | tail -1)" = node ] && [ "$(grep -A2 -x -- "--entrypoint" "$T/s/run.args" | tail -1)" = "$IMG" ]'
ok "stopped: the app's database mount, at its own path, with DB_PATH there" 'grep -qxF -- "/srv/db-dir:/var/lib/shared-terminal/db" "$T/s/run.args" && grep -qxF -- "DB_PATH=/var/lib/shared-terminal/db/db.sqlite" "$T/s/run.args"'
ok "stopped: the SQL and its parameters as data, never spliced" 'grep -qxF -- "SQL=SELECT COUNT(*) AS n FROM sessions WHERE status = ?" "$T/s/run.args" && grep -qxF -- "PARAMS=[\"running\"]" "$T/s/run.args"'
ok "stopped: read-only, node:sqlite, never the db layer of the backend (openDb migrates)" 'grep -qF "readOnly:true" "$T/s/run.args" && ! grep -qF "dist/db.js" "$T/s/run.args"'
ok "stopped: no docker exec into the app" '[ ! -e "$T/s/exec.log" ]'
ok "stopped: no environment of the app is passed (its secrets)" '! grep -qE -- "--env-file|SECRETS|JWT" "$T/s/run.args"'
out=$(stopped 'echo "exit 1" >"$S/answer"; q "SELECT 1"')
ok "stopped: a failed read is an ERR text, never an empty answer" '[[ $out == ERR* ]]'
out=$(MOUNT='' stopped 'q "SELECT 1"; echo; db_node "x"; echo "rc=$?"')
ok "stopped: no database mount on the app container: ERR, and no container run" '[[ $(head -1 <<<"$out") == ERR* ]] && grep -qx "rc=1" <<<"$out" && [ ! -e "$T/s/run.args" ]'
out=$(MOUNT=relative stopped 'db_node "x"; echo "rc=$?"')
ok "stopped: a mount source that is not an absolute path: refused" 'grep -qx "rc=1" <<<"$out" && [ ! -e "$T/s/run.args" ]'
out=$(stopped 'db_node "x"; echo "rc=$?"' "")
ok "stopped: no app container: refused" 'grep -qx "rc=1" <<<"$out" && [ ! -e "$T/s/run.args" ]'
out=$(stopped 'printf "%s" "printf \"jefe\\trunning\\nend\\t1\\n\"" >"$S/answer"; mkdir "$S/g"; manager_gate_reads "$S/g"; echo 0 >"$S/g/running.txt"; manager_rollback_gate "$S/g/managers.tsv" "$S/g/running.txt"; echo "gate rc=$?"')
ok "stopped: the Manager reads come from the file, and the gate still refuses a running Manager" '[ "$(tail -1 <<<"$out")" = "gate rc=1" ] && grep -qF "Manager [jefe]" <<<"$out" && [ ! -e "$T/s/exec.log" ]'
out=$(stopped 'mkdir "$S/g"; manager_gate_reads "$S/g"; manager_rollback_gate "$S/g/managers.tsv" "$S/g/running.txt"; echo "gate rc=$?"')
ok "stopped: an unreadable file is a refusal of the Manager gate, never no Manager" '[ "$(tail -1 <<<"$out")" = "gate rc=1" ]'
auto() { stopped "echo \"$1\" >\"\$S/state\"; declare -A H=([APP_CONTAINER]=app); kit_db_auto; echo \$KIT_DB"; }
ok "kit_db_auto: a running app container is read through the backend" '[ "$(auto "true false")" = live ]'
ok "kit_db_auto: a stopped one from the file" '[ "$(auto "false false")" = stopped ]'
ok "kit_db_auto: one between two restarts from the file" '[ "$(auto "true true")" = stopped ]'
ok "kit_db_auto: an unreadable state from the file (the read refuses if that fails too)" '[ "$(auto "")" = stopped ]'
for f in owner-approval.sh message-info.sh; do
	ok "$f chooses where to read (kit_db_auto) before its SELECT" '[ "$(grep -n "^kit_db_auto$" "$HERE/bin/$f" | cut -d: -f1)" -lt "$(grep -n "q \"SELECT" "$HERE/bin/$f" | cut -d: -f1)" ]'
done

# The operations gate with the backend down: open messages cannot move, so they are listed and never waited for;
# the rest of the gate still blocks.
mkdir -p "$T/wrg/.st-control"
cat >"$T/gate.sh" <<GATE
WR=$T/wrg; declare -A H=([NIGHTLY_WINDOW_UTC]=0000-0001 [RECENT_SESSION_MINUTES]=15)
docker() { :; }; pgrep() { return 1; }; running_execs() { [ -z "\${EXECS-}" ] || echo "\$EXECS"; }
q() { case \$1 in *bootstrapped_at*) echo "[]" ;; *"COUNT(*) AS n"*) echo '[{"n":0}]' ;; *) cat "\$ROWS" ;; esac; }
GATE
echo '[{"id":24,"name":"dev","state":"pending","reviewed":0},{"id":25,"name":"qa","state":"running","reviewed":0},{"id":26,"name":"qa","state":"uncertain","reviewed":0}]' >"$T/open.json"
ogate() { # $1 = KIT_DB, rest = excluded ids
	local mode=$1
	shift
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; source "$2/gate.sh"; ROWS=$2/open.json; KIT_DB=$3; shift 3; ops_gate "$@"; echo "rc=$?"' _ "$HERE" "$T" "$mode" "$@"
}
out=$(ogate live)
ok "backend up: open messages block the gate (3)" 'grep -q "busy: acp message #24" <<<"$out" && grep -q "^rc=3$" <<<"$out"'
out=$(ogate stopped 25)
ok "backend down: pending, running and uncertain are listed, not waited for: clear (0)" '[ "$(grep -c "info (not waited for: the backend is down): acp message #2[46]" <<<"$out")" = 2 ] && ! grep -q "busy: acp" <<<"$out" && grep -q "excluded (operator): acp message #25" <<<"$out" && grep -q "^rc=0$" <<<"$out"'
out=$(EXECS="st-aaaaaaaa-aaa npm test" ogate stopped)
ok "backend down: the rest of the gate still blocks (a running exec: 3)" 'grep -q "busy: exec st-aaaaaaaa-aaa" <<<"$out" && grep -q "^rc=3$" <<<"$out"'
ok "the file reads wait out a short lock (busy_timeout), in q and both Manager reads" '[ "$(grep -c "PRAGMA busy_timeout=5000" "$HERE/lib/common.sh")" = 3 ]'
ok "the throwaway container gains no privileges" 'grep -qF -- "--network none --security-opt no-new-privileges" "$HERE/lib/common.sh"'

# ── where bin/rollback.sh calls it ──
S=$HERE/bin/rollback.sh
line() { grep -nE -- "$1" "$S" | head -1 | cut -d: -f1; }
GATE=$(line '^[[:space:]]*manager_rollback_gate ')
ok "rollback.sh runs the two reads and then the gate" '[ -n "$GATE" ] && [ "$(line "^[[:space:]]*manager_gate_reads ")" -lt "$GATE" ]'
ok "a refusal of the gate stops the script" 'sed -n "$((GATE + 1))p" "$S" | grep -E "^[[:space:]]*stop " >/dev/null'
for w in 'gw checkout' 'docker tag ' 'dc up '; do
	ok "nothing moves before the gate: [$w] comes after it" '[ "$(line "^[^#]*$w")" -gt "$GATE" ]'
done
ok "the gate is skipped only for an image that knows the Manager or a schema without it" '[ "$(grep -c "not needed:" "$S")" = 2 ] && grep -qF "\"\$OLDMAX\" -ge \"\$MANAGER_SCHEMA\"" "$S"'
ok "--check leaves after the gates, before anything moves" '[ "$(line "--check: every gate passed")" -gt "$GATE" ] && [ "$(line "--check: every gate passed")" -lt "$(line "^[^#]*gw checkout")" ]'
ok "an unreadable schema is a refusal" 'grep -qF "stop \"could not read the live schema\"" "$S"'
# The backend down: the gates read the file, from the health check on; the old backend answers for the checks after.
DOWN=$(line '^[[:space:]]*KIT_DB=stopped$')
ok "a backend that does not answer is no refusal: the gates read the file (KIT_DB=stopped)" '[ -n "$DOWN" ] && ! grep -qF "does not answer and these gates read through it" "$S"'
ok "the backend down is decided by its health, right before the gates that read" 'sed -n "$((DOWN - 5))p" "$S" | grep -E "^if .*curl -sf .*API/health" >/dev/null && [ "$DOWN" -lt "$(line "^gate_or_exit ")" ] && [ "$DOWN" -lt "$GATE" ]'
ok "nothing moves before it decides where the gates read" '[ "$DOWN" -lt "$(line "^[^#]*gw checkout")" ] && [ "$DOWN" -lt "$(line "^[^#]*docker tag ")" ]'
UP=$(line '^KIT_DB=live$')
ok "after the up, once health answers, every read goes through the old backend again" '[ -n "$UP" ] && [ "$UP" -gt "$(line "health did not come back")" ] && [ "$UP" -lt "$(line "ledger \(migrations are not undone\)")" ] && [ "$UP" -lt "$(line "^acp_slots_check ")" ]'

# --auto: the chain's automatic rollback, only for a backend that does not come back.
ok "--auto and --check are one option: never both" 'grep -qx -- "--check) CHECK=1 \&\& shift ;;" "$S" && grep -qx -- "--auto) AUTO=1 \&\& shift ;;" "$S"'
ok "--auto without AUTO_ROLLBACK_DOWN_SECONDS is a refusal" 'grep -qF "[ -n \"\$DOWN\" ] || stop \"host.conf has no AUTO_ROLLBACK_DOWN_SECONDS" "$S" && grep -qx "	\"AUTO_ROLLBACK_DOWN_SECONDS:uint:?\"" "$HERE/lib/conf.sh"'
ok "--auto waits from 04's restart, not from its own start" 'grep -qF "STARTED=\$(date -u -d \"\$(cat \"\$LOG/deploy-started.txt\")\" +%s)" "$S" && grep -qF -- "-ge \$((STARTED + DOWN)) ] && break" "$S"'
ANS=$(line 'the backend answers: no automatic rollback')
ok "--auto: a backend that answers, while it waits or at the gates, stops it before anything moves" '[ "$(grep -c "stop \"the backend answers: no automatic rollback (a person decides)\"" "$S")" = 2 ] && [ "$ANS" -lt "$(line "^[^#]*gw checkout")" ] && [ "$(grep -n "the backend answers: no automatic" "$S" | tail -1 | cut -d: -f1)" -lt "$DOWN" ]'
ok "--auto decides before the gates, which then read the database file" '[ "$(line "^if \[ \"\\\$AUTO\" = 1 \]; then")" -lt "$DOWN" ]'

echo "rollback.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
