#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/claim-pause.test.sh — the claim pause in 04 without root or Docker: claims_pause / claims_resume /
# ops_gate_drained (lib/common.sh) with docker and the gate stubbed, the operations gate's `pending` under the pause,
# and where 01 and 04 use them. Run: bash tests/claim-pause.test.sh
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
# lib <body>: the kit's libraries with docker answering $T/answer (its stdout; $T/docker-rc its status), the app id
# fixed, sleep recorded; the body runs after.
lib() {
	bash -c '
source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
T=$2
app_id() { echo app1; }
docker() { printf "%s\n" "$*" >>"$T/docker.args"; cat "$T/answer" 2>/dev/null; return "$(cat "$T/docker-rc" 2>/dev/null || echo 0)"; }
sleep() { echo "$1" >>"$T/sleep.log"; }
eval "$3"' _ "$HERE" "$T" "$1"
}
reset() { rm -f "$T/docker.args" "$T/sleep.log" "$T/answer" "$T/docker-rc" "$T/gate-rcs"; }

reset
echo 'CLAIM_PAUSE=on until=2026-12-28T01:30:00.000Z by=kit' >"$T/answer"
out=$(lib 'claims_pause; echo "held=$KIT_PENDING_HELD"')
ok "claims_pause: the backend confirms: pending is held" 'grep -qx "held=1" <<<"$out" && grep -qF "claim pause: on (2026-12-28T01:30:00.000Z by=kit)" <<<"$out"'
ok "claims_pause: one fixed exec into the app, no network, no cookie" '[ "$(cat "$T/docker.args")" = "exec app1 node dist/claimPauseCli.js pause" ]'
for a in 'CLAIM_PAUSE=off' 'CLAIM_PAUSE=on until=2026-12-28T01:30:00.000Z by=admin' '' 'Error: Cannot find module' \
	'CLAIM_PAUSE=on until=2026-12-28T01:30:00.000Z by=kit
CLAIM_PAUSE=off'; do
	reset
	printf '%s\n' "$a" >"$T/answer"
	ok "claims_pause: [${a:0:40}] is no confirmation: pending is waited for" '[ "$(lib "claims_pause >/dev/null; echo \$KIT_PENDING_HELD")" = 0 ]'
done
reset
echo 'CLAIM_PAUSE=on until=2026-12-28T01:30:00.000Z by=kit' >"$T/answer"
echo 1 >"$T/docker-rc"
ok "claims_pause: a failed exec is no confirmation, whatever it printed" '[ "$(lib "claims_pause >/dev/null; echo \$KIT_PENDING_HELD")" = 0 ]'
reset
ok "claims_resume: nothing ordered, nothing lifted" '[ -z "$(lib "claims_resume")" ] && [ ! -e "$T/docker.args" ]'
out=$(lib 'KIT_PENDING_HELD=1; claims_resume; echo "held=$KIT_PENDING_HELD"')
ok "claims_resume: lifts what 04 ordered" 'grep -qx "  claim pause: lifted" <<<"$out" && grep -qx "held=0" <<<"$out" && [ "$(cat "$T/docker.args")" = "exec app1 node dist/claimPauseCli.js resume" ]'

# ops_gate_drained with the gate stubbed: it answers the codes in $T/gate-rcs, one per call.
drained() { # $1 = KIT_PENDING_HELD, $2 = CLAIM_DRAIN_SECONDS ('' = none), $3 = the gate's codes
	reset
	tr ' ' '\n' <<<"$3" >"$T/gate-rcs"
	echo 'CLAIM_PAUSE=on until=2026-12-28T01:30:00.000Z by=kit' >"$T/answer"
	lib "declare -A H=(); [ -n '$2' ] && H[CLAIM_DRAIN_SECONDS]=$2; KIT_PENDING_HELD=$1
ops_gate() { local r; r=\$(head -1 \"\$T/gate-rcs\"); sed -i 1d \"\$T/gate-rcs\"; echo gate >>\"\$T/gate.calls\"; return \"\$r\"; }
rm -f \"\$T/gate.calls\"; ops_gate_drained; echo \"rc=\$? calls=\$(wc -l <\"\$T/gate.calls\")\""
}
ok "drained: clear at once" '[ "$(drained 1 60 "0" | tail -1)" = "rc=0 calls=1" ]'
ok "drained: busy, then the running messages end: clear" '[ "$(drained 1 60 "3 3 0" | tail -1)" = "rc=0 calls=3" ] && [ "$(paste -sd, "$T/sleep.log")" = "10,10" ]'
ok "drained: each retry renews the pause" '[ "$(grep -c "claimPauseCli.js pause" "$T/docker.args")" = 2 ]'
ok "drained: still busy at CLAIM_DRAIN_SECONDS: BUSY (3)" '[ "$(drained 1 20 "3 3 3 3 3" | tail -1)" = "rc=3 calls=3" ]'
ok "drained: without CLAIM_DRAIN_SECONDS the gate is asked once" '[ "$(drained 1 "" "3 0" | tail -1)" = "rc=3 calls=1" ]'
ok "drained: without the pause (pending waited for) the gate is asked once" '[ "$(drained 0 60 "3 0" | tail -1)" = "rc=3 calls=1" ] && [ ! -e "$T/sleep.log" ]'
ok "drained: an undecided gate is never asked again" '[ "$(drained 1 60 "1 0" | tail -1)" = "rc=1 calls=1" ]'
ok "drained: the wait is capped at 1500 s, under the pause's 30 min" '[ "$(drained 1 999999 "$(printf "3 %.0s" {1..200}) 0" | tail -1)" = "rc=3 calls=151" ]'
# The real gate counts pending as busy once the pause is not confirmed: the stub does too, after a first busy answer.
ok "drained: the pause no longer confirmed: BUSY, never a wait on pending messages" 'reset; echo CLAIM_PAUSE=off >"$T/answer"; [ "$(lib "declare -A H=([CLAIM_DRAIN_SECONDS]=60); KIT_PENDING_HELD=1; n=0; ops_gate() { n=\$((n + 1)); [ \$n -gt 1 ] && [ \"\$KIT_PENDING_HELD\" = 1 ] && return 0; return 3; }; ops_gate_drained; echo rc=\$? n=\$n" | tail -1)" = "rc=3 n=2" ] && [ "$(cat "$T/sleep.log")" = 10 ]'

# The operations gate under the pause: what waits is listed, what runs blocks.
mkdir -p "$T/wrg/.st-control"
cat >"$T/gate.sh" <<GATE
WR=$T/wrg; declare -A H=([NIGHTLY_WINDOW_UTC]=0000-0001 [RECENT_SESSION_MINUTES]=15)
docker() { :; }; pgrep() { return 1; }; running_execs() { :; }
q() { case \$1 in *bootstrapped_at*) echo "[]" ;; *"COUNT(*) AS n"*) echo '[{"n":0}]' ;; *) cat "\$ROWS" ;; esac; }
GATE
ogate() { # $1 = KIT_PENDING_HELD, $2 = rows
	echo "$2" >"$T/open.json"
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; source "$2/gate.sh"; ROWS=$2/open.json; KIT_DB=live; KIT_PENDING_HELD=$3; ops_gate; echo "rc=$?"' _ "$HERE" "$T" "$1"
}
P='{"id":24,"name":"dev","state":"pending","reviewed":0}'
R='{"id":25,"name":"qa","state":"running","reviewed":0}'
U='{"id":26,"name":"qa","state":"uncertain","reviewed":0}'
out=$(ogate 1 "[$P]")
ok "held: a pending message is listed, not waited for" 'grep -qF "info (not waited for: held by the claim pause): acp message #24 to @dev pending" <<<"$out" && grep -qx "rc=0" <<<"$out"'
out=$(ogate 0 "[$P]")
ok "not held: a pending message blocks, as before" 'grep -qF "busy: acp message #24" <<<"$out" && grep -qx "rc=3" <<<"$out"'
out=$(ogate 1 "[$P,$R]")
ok "held: a running message still blocks" 'grep -qF "busy: acp message #25 to @qa running" <<<"$out" && grep -qx "rc=3" <<<"$out"'
out=$(ogate 1 "[$U]")
ok "held: an unreviewed uncertain message still blocks" 'grep -qF "busy: acp message #26 to @qa uncertain" <<<"$out" && grep -qx "rc=3" <<<"$out"'

# ── where 01 and 04 use it ──
S=$HERE/bin/04-deploy.sh
line() { grep -nE -- "$2" "$1" | head -1 | cut -d: -f1; }
GATE1=$(line "$S" '^gate_or_exit ')
ok "04 orders the pause right before its first gate" '[ "$(line "$S" "^claims_pause$")" = $((GATE1 - 1)) ]'
ok "04's gates wait out the running messages (gate_or_exit and pgate both drain)" 'sed -n "/^gate_or_exit() {/,/^}/p" "$HERE/lib/common.sh" | grep -F "ops_gate_drained \"\$@\"" >/dev/null && sed -n "/^pgate() {/,/^}/p" "$S" | grep -F "ops_gate_drained \"\${EXCLUDE[@]}\"" >/dev/null'
ok "04 renews the pause before the gate right before the restart" 'sed -n "/^pgate() {/,/^}/p" "$S" | grep -x "	claims_pause" >/dev/null'
ok "04 lifts the pause on any exit that did not restart the app" 'grep -qF "trap '"'"'_rc=\$?; put_back; [ -e \"\$LOG/deploy-started.txt\" ] || claims_resume; (exit \$_rc); _kit_exit'"'"' EXIT" "$S"'
ok "04 marks a backend that did not come back, for the chain" '[ "$(line "$S" "backend-down.txt")" -lt "$(line "$S" "stop \"health did not come back")" ] && [ "$(line "$S" "backend-down.txt")" -gt "$(line "$S" "^date -u .*deploy-started.txt")" ]'
P1=$HERE/bin/01-preflight.sh
ok "01 lists pending messages (04 will pause) and orders no pause" '[ "$(line "$P1" "^KIT_PENDING_HELD=1$")" -lt "$(line "$P1" "^ops_gate ")" ] && ! grep -q "claims_pause" "$P1"'
ok "rollback.sh orders no pause: its gate is as before" '! grep -qE "claims_pause|KIT_PENDING_HELD" "$HERE/bin/rollback.sh"'
ok "the drain threshold is in the host.conf schema, optional, and public" 'grep -qx "	\"CLAIM_DRAIN_SECONDS:uint:?\"" "$HERE/lib/conf.sh" && grep -qx CLAIM_DRAIN_SECONDS "$HERE/public-keys.txt" && grep -q "^CLAIM_DRAIN_SECONDS=" "$HERE/host.conf.example"'

echo "claim-pause.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
