#!/bin/bash
# shellcheck disable=SC2016 # every check is a single-quoted expression evaluated by ok(), on purpose
# tests/common.test.sh — the parts of lib/common.sh that need neither root nor Docker: the result protocol,
# argument parsing, cross-key rules, the LOG name, NAS_DEST parsing. Run: bash tests/common.test.sh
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
# A subshell that loads the libraries, installs the result trap and runs the given body.
step() {
	bash -c '
source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
KIT_STEP=t; trap _kit_exit EXIT; KIT_RESULT_FILE=${3:-}
eval "$2"' _ "$HERE" "$1" "${2:-}"
}

# ── result protocol ──
ok "exit 0 → RESULT OK rc=0" '[ "$(step "true" | tail -1)" = "RESULT t OK rc=0" ]'
ok "stop → STOP line, RESULT FAIL rc=1, exit 1" 'out=$(step "stop nope"); rc=$?; [ $rc = 1 ] && [ "$(sed -n 1p <<<"$out")" = "STOP: nope" ] && [ "$(tail -1 <<<"$out")" = "RESULT t FAIL rc=1" ]'
ok "usage → RESULT USAGE rc=2, exit 2" 'out=$(step "usage x" 2>/dev/null); rc=$?; [ $rc = 2 ] && [ "$(tail -1 <<<"$out")" = "RESULT t USAGE rc=2" ]'
ok "busy → RESULT BUSY rc=3, exit 3" 'out=$(step "busy x"); rc=$?; [ $rc = 3 ] && [ "$(tail -1 <<<"$out")" = "RESULT t BUSY rc=3" ]'
ok "any other status → FAIL, exit 1, original status in the line" 'out=$(step "exit 143"); rc=$?; [ $rc = 1 ] && [ "$(tail -1 <<<"$out")" = "RESULT t FAIL rc=143" ]'
ok "the RESULT line is the last line" 'out=$(step "echo a; echo b; exit 0"); [ "$(tail -1 <<<"$out")" = "RESULT t OK rc=0" ] && [ "$(wc -l <<<"$out")" = 3 ]'
ok "result file written for a detached step" 'step "busy x" "$T/r.result" >/dev/null; grep -qx "RESULT=BUSY" "$T/r.result" && grep -qx "RC=3" "$T/r.result" && grep -qx "LAST=RESULT t BUSY rc=3" "$T/r.result"'
ok "result file is valid KEY=value data" 'grep -qE "^FINISHED=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$" "$T/r.result" && [ "$(grep -cvE "^[A-Z]+=" "$T/r.result")" = 0 ]'
ok "07-style: RESULT on stderr when KIT_RESULT_FD=2" '[ -z "$(step "KIT_RESULT_FD=2; true" 2>/dev/null)" ] && [ "$(step "KIT_RESULT_FD=2; true" 2>&1 >/dev/null)" = "RESULT t OK rc=0" ]'

# ── --exclude-message ──
ok "parse_exclude collects ids" '[ "$(step "parse_exclude --exclude-message 12 --exclude-message 7; echo \${EXCLUDE[*]}" | head -1)" = "12 7" ]'
ok "parse_exclude refuses a non-number" 'step "parse_exclude --exclude-message 1x" >/dev/null 2>&1; [ $? = 2 ]'
ok "parse_exclude refuses a missing value" 'step "parse_exclude --exclude-message" >/dev/null 2>&1; [ $? = 2 ]'
ok "parse_exclude refuses an unknown argument" 'step "parse_exclude --force" >/dev/null 2>&1; [ $? = 2 ]'

# ── cross-key rules ──
coh() { step "declare -A H=([NIGHTLY_WINDOW_UTC]=$1 [WORKTREE_EXCEPTION_PATH]=x [WORKTREE_EXCEPTION_SHA256]=a [WORKTREE_EXCEPTION_DIFF_SHA256]=b) R=([FROM]=$2 [TARGET]=$3 [MIGRATION]=$4 [LEDGER_VERSION]=22 [ACP_RUNTIME]=\$'a\\nst-test-agent' [ACP_DEFAULT_RUNTIME]=${5:-a}); release_coherent" >/dev/null 2>&1; }
ok "coherent release passes" 'coh 0100-0200 a b none'
ok "FROM = TARGET refused" 'coh 0100-0200 a a none; [ $? = 2 ]'
ok "MIGRATION not above the ledger refused" 'coh 0100-0200 a b 22; [ $? = 2 ]'
ok "MIGRATION above the ledger accepted" 'coh 0100-0200 a b 23'

# ── a migration that drops (#429) ──
cohd() { step "declare -A H=([NIGHTLY_WINDOW_UTC]=0100-0200) R=([FROM]=a [TARGET]=b [MIGRATION]=$1 [LEDGER_VERSION]=50 [ACP_RUNTIME]=st-test-agent [MIGRATION_DROPS]=\$'$2'); release_coherent" >/dev/null 2>&1; }
ok "MIGRATION_DROPS without a MIGRATION refused" 'cohd none "old_table"; [ $? = 2 ]'
ok "MIGRATION_DROPS with a MIGRATION accepted" 'cohd 51 "old_table\nsessions.old_col"'
dl() { step "declare -A R=([MIGRATION_DROPS]=\$'t1\\ns.c1\\nt2'); $1 | paste -sd," | head -1; }
ok "drops_tables / drops_columns split the list" '[ "$(dl drops_tables)" = "t1,t2" ] && [ "$(dl drops_columns)" = "s.c1" ]'
ok "no drops: both lists empty" '[ -z "$(step "declare -A R=(); drops_tables; drops_columns" | sed \$d)" ]'
printf '%s\n' "index idx_old 1111 old_table" "index idx_keep 2222 keep" "table keep 3333 keep" "table old_table 4444 old_table" "trigger trg_keep 5555 keep" >"$T/sb"
printf '%s\n' "index idx_keep 2222 keep" "table keep 9999 keep" "trigger trg_keep 5555 keep" "table new_one 7777 new_one" >"$T/sa"
ok "schema_missing: a dropped table and its index are not missing when declared" '[ -z "$(step "schema_missing $T/sb $T/sa old_table" | sed \$d)" ]'
ok "schema_missing: the same loss undeclared is reported" '[ "$(step "schema_missing $T/sb $T/sa \"\"" | head -1)" = "index:idx_old table:old_table" ]'
ok "schema_missing: an object of another table gone is reported even with drops declared" 'grep -v trg_keep "$T/sa" >"$T/sa2"; [ "$(step "schema_missing $T/sb $T/sa2 old_table" | head -1)" = "trigger:trg_keep" ]'
ok "schema_missing: a changed sql hash is not a missing object" '[ -z "$(step "schema_missing $T/sb $T/sa old_table" | sed \$d)" ]'

ok "schema_changed: a new object and a changed sql are named; an unchanged one is not" '[ "$(step "schema_changed $T/sb $T/sa" | head -1)" = "table:keep(sql) table:new_one(new)" ]'
ok "schema_changed: identical snapshots give nothing" '[ -z "$(step "schema_changed $T/sb $T/sb" | sed \$d)" ]'
ok "schema_missing with no drops declared names the missing object" '[ "$(step "schema_missing $T/sb $T/sa2 \"\"" | head -1)" = "index:idx_old table:old_table trigger:trg_keep" ]'

# image_declared_drops: an unreadable list is never an empty one (the Docker side is a stub here).
idd() { step "docker() { $1; }; image_declared_drops img 50 51" 2>/dev/null | sed \$d; }
iddrc() { step "docker() { $1; }; image_declared_drops img 50 51 >/dev/null 2>&1; echo rc=\$?" | head -1; }
ok "declared drops: lines sorted, sentinel removed" '[ "$(idd "printf \"%s\\n\" t2 s.c t1 \"#end 51\"" | paste -sd,)" = "s.c,t1,t2" ]'
ok "declared drops: none declared is an empty list with status 0" '[ -z "$(idd "echo \"#end 51\"")" ] && [ "$(iddrc "echo \"#end 51\"")" = "rc=0" ]'
ok "declared drops: node failed ⇒ status 1" '[ "$(iddrc "echo t1; return 1")" = "rc=1" ]'
ok "declared drops: empty answer with status 0 ⇒ status 1 (no sentinel)" '[ "$(iddrc "true")" = "rc=1" ]'
ok "declared drops: answer cut before the sentinel ⇒ status 1" '[ "$(iddrc "echo t1")" = "rc=1" ]'
# The image's package is a directory here: the docker stub runs the names script on it, as the image would.
mkdir -p "$T/im/bin" "$T/im/skills/a" "$T/rp" && echo r >"$T/im/runner.mjs" && echo s >"$T/im/bin/st" && echo p >"$T/im/package.json" && echo k >"$T/im/skills/a/SKILL.md" && echo t >"$T/im/test-agent.mjs" && cp -a "$T/im/." "$T/rp/"
rps() { step "docker() { sh -c \"\$_RP_NAMES\" sh $T/im; }; runner_package_sums host $1 img" | sed \$d; }
rpn() { sed "s/^[0-9a-f]* *//" | paste -sd,; }
ok "runner_package_sums: the image's names, path order; test-agent.mjs is not one" '[ "$(rps "$T/rp" | rpn)" = "bin/st,package.json,runner.mjs,skills/a/SKILL.md" ]'
ok "runner_package_sums: a file only the host has (a rollback's leftover) does not count" 'echo h >"$T/rp/header.mjs"; echo x >"$T/rp/skills/a/old.md"; [ "$(rps "$T/rp")" = "$(rps "$T/im")" ]'
ok "runner_package_sums: a module the image adds is compared" 'echo h >"$T/im/header.mjs"; [ "$(rps "$T/rp" | rpn)" = "bin/st,header.mjs,package.json,runner.mjs,skills/a/SKILL.md" ] && [ "$(rps "$T/rp")" = "$(rps "$T/im")" ]'
ok "runner_package_sums: the image's module with other bytes on the host ⇒ different" 'echo other >"$T/rp/header.mjs"; [ "$(rps "$T/rp")" != "$(rps "$T/im")" ] && [ "$(rps "$T/rp" | wc -l)" = 5 ]'
ok "runner_package_sums: the image's module missing on the host ⇒ ERR" 'rm "$T/rp/header.mjs"; [ "$(rps "$T/rp")" = "ERR host" ]'
ok "runner_package_sums: an image that cannot be read ⇒ ERR, both sides" '[ "$(step "docker() { return 1; }; runner_package_sums host $T/im img; runner_package_sums image img" | sed \$d | paste -sd,)" = "ERR host,ERR image" ]'
ok "runner_package_sums: host without the image argument ⇒ ERR" '[ "$(step "docker() { sh -c \"\$_RP_NAMES\" sh $T/im; }; runner_package_sums host $T/im" | head -1)" = "ERR host" ]'

# ledger_versions_in_image: the image's dist is a directory here; the docker stub runs the read script on it.
mkdir -p "$T/li-old/dist" "$T/li-new/dist"
printf '%s\n' '{ version: 1, a: 1 }, { version: 12, a: 2 }, { version: 3 }' >"$T/li-old/dist/db.js"
printf '%s\n' 'Object.defineProperty(exports, "MIGRATIONS", { get: function () { return m.MIGRATIONS; } });' >"$T/li-new/dist/db.js"
printf '%s\n' '{ version: 1 }, { version: 63 }, { version: 2 }' >"$T/li-new/dist/migrations.js"
lvi() { step "docker() { sh -c \"\$_LEDGER_SRC\" sh $1; }; ledger_versions_in_image img" | sed \$d | paste -sd,; }
ok "ledger_versions_in_image: an image with dist/migrations.js (#1516) is read there" '[ "$(lvi "$T/li-new")" = "1,2,63" ]'
ok "ledger_versions_in_image: an older image, without it, is read in dist/db.js" '[ "$(lvi "$T/li-old")" = "1,3,12" ]'

# ── tmux panes (#428) ──
printf '%s\n' "st-a tab-1:%0=10 tab-2:%1=20 " "st-b " "st-c main:%0=5 " >"$T/pb"
printf '%s\n' "st-a tab-1:%0=10 tab-2:%1=20 tab-9:%2=99 " "st-b tab-3:%0=30 " "st-c main:%0=5 " "st-d x:%0=1 " >"$T/pa"
ok "panes_lost: panes only added → nothing lost" '[ -z "$(step "panes_lost $T/pb $T/pa" | sed \$d)" ]'
ok "panes_added counts them" '[ "$(step "panes_added $T/pb $T/pa" | head -1)" = 3 ]'
printf '%s\n' "st-a tab-1:%0=10 tab-2:%1=21 " "st-b " >"$T/pa2"
ok "panes_lost: a changed pid and a missing container are losses" '[ "$(step "panes_lost $T/pb $T/pa2" | head -1)" = "st-a:tab-2:%1=20 st-c:main:%0=5" ]'
ok "panes_lost: identical snapshots → nothing" '[ -z "$(step "panes_lost $T/pb $T/pb" | sed \$d)" ]'
ok "window wrapping midnight refused" 'coh 2300-0100 a b none; [ $? = 2 ]'
ok "default runtime not in the list refused" 'coh 0100-0200 a b none zz; [ $? = 2 ]'
# ── the runtimes 06 needs, refused at 01 (#1740/#1742): $1 = ACP_RUNTIME lines ($'a\nb'), $2 = ACP_DEFAULT_RUNTIME ──
cohr() { step "declare -A H=([NIGHTLY_WINDOW_UTC]=0100-0200) R=([FROM]=a [TARGET]=b [MIGRATION]=none [LEDGER_VERSION]=22 [ACP_RUNTIME]=\$'$1' ${2:+[ACP_DEFAULT_RUNTIME]=$2}); release_coherent" 2>&1; }
ok "runtimes: none declared → USAGE naming the missing runtime" 'out=$(cohr ""); [ $? = 2 ] && grep -qx "USAGE: ACP_RUNTIME=st-test-agent missing: the release does not declare the st-test-agent runtime" <<<"$out"'
ok "runtimes: without st-test-agent → USAGE" 'out=$(cohr "claude-acp-0.108.0" claude-acp-0.108.0); [ $? = 2 ] && grep -q "^USAGE: ACP_RUNTIME=st-test-agent missing" <<<"$out"'
ok "runtimes: st-test-agent as part of a longer name does not count" 'cohr "st-test-agent2" >/dev/null; [ $? = 2 ]'
ok "runtimes: a default not declared → USAGE" 'out=$(cohr "st-test-agent" claude-acp-0.108.0); [ $? = 2 ] && grep -qx "USAGE: ACP_DEFAULT_RUNTIME is not in ACP_RUNTIME" <<<"$out"'
ok "runtimes: st-test-agent without a default passes" 'cohr "st-test-agent" >/dev/null'
ok "runtimes: everything declared passes" 'cohr "claude-acp-0.108.0\\nst-test-agent" claude-acp-0.108.0 >/dev/null'

# ── LOG names ──
ok "LOG regex accepts the kit's names" 'step "[[ \$LOG_ROOT/st-deploy-r13-c397de8-20261120T101500Z =~ \$LOG_RE ]]" >/dev/null'
ok "LOG regex refuses other paths" '! step "[[ \$LOG_ROOT/st-deploy-r13-c397de8-20261120T101500Z/.. =~ \$LOG_RE ]]" >/dev/null && ! step "[[ /tmp/x =~ \$LOG_RE ]]" >/dev/null'

# ── NAS_DEST ──
nas() { printf '%s\n' "# nightly" "BACKUPS_DIR=/x" "$1" 'NAS_RSH="ssh -i /k"' >"$T/nas.conf"; step "declare -A H=([NAS_CONF]=$T/nas.conf); nas_host" | head -1; }
ok "NAS_DEST user@ip:. → user@ip" '[ "$(nas "NAS_DEST=bk@192.0.2.3:.")" = "bk@192.0.2.3" ]'
ok "NAS_DEST user@host → user@host" '[ "$(nas "NAS_DEST=bk@nas.example")" = "bk@nas.example" ]'
ok "NAS_DEST with a path is refused" '[ "$(nas "NAS_DEST=bk@nas.example:/srv/x")" = "RESULT t FAIL rc=1" ]'
ok "NAS_DEST with a command is refused" '[ "$(nas "NAS_DEST=bk@\$(id)")" = "RESULT t FAIL rc=1" ]'
ok "NAS_DEST missing is refused" '[ "$(nas "OTHER=1")" = "RESULT t FAIL rc=1" ]'

# ── data file permissions (review: write bit for group/others) ──
for m in 600 644 640 400 755 0600 1644 511 455; do
	ok "mode $m accepted" 'step "conf_mode_safe root $m" >/dev/null'
done
for m in 620 602 660 606 664 666 622 670 607 730 2620; do
	ok "mode $m refused (group/others can write)" '! step "conf_mode_safe root $m" >/dev/null'
done
ok "a non-root owner refused" '! step "conf_mode_safe alice 600" >/dev/null'

# ── the operations gate fails closed (review) ──
ok "ops_gate: no readable .st-control → could not decide (1)" 'step "WR=$T/nowr; declare -A H=([NIGHTLY_WINDOW_UTC]=0000-0001 [RECENT_SESSION_MINUTES]=15); ops_gate; echo rc=\$?" | grep "^rc=1$" >/dev/null'
ok "ops_gate: unreadable .st-control → could not decide (1)" 'mkdir -p "$T/wr/.st-control" && chmod 000 "$T/wr/.st-control"; out=$(step "WR=$T/wr; declare -A H=([NIGHTLY_WINDOW_UTC]=0000-0001 [RECENT_SESSION_MINUTES]=15); ops_gate; echo rc=\$?"); chmod 700 "$T/wr/.st-control"; [ "$(id -u)" = 0 ] || grep -q "^rc=1$" <<<"$out"'
# ── slots: the gate counts every open message, an agent may have several running ──
# Fixtures live in files and the bodies only name them: no JSON inside three levels of quotes.
mkdir -p "$T/wrg/.st-control"
cat >"$T/gate.sh" <<GATE
WR=$T/wrg; declare -A H=([NIGHTLY_WINDOW_UTC]=0000-0001 [RECENT_SESSION_MINUTES]=15)
docker() { :; }; pgrep() { return 1; }; running_execs() { :; }
q() { case \$1 in *bootstrapped_at*) echo "[]" ;; *"COUNT(*) AS n"*) echo '[{"n":0}]' ;; *) cat "\$ROWS" ;; esac; }
GATE
echo '[{"id":11,"name":"dev","state":"running"},{"id":12,"name":"dev","state":"running"}]' >"$T/two.json"
echo '[]' >"$T/none.json"
gate() { # $1 = rows fixture, rest = excluded message ids
	local rows=$1
	shift
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; source "$2/gate.sh"; ROWS=$2/$3.json; shift 3; ops_gate "$@"; echo "rc=$?"' _ "$HERE" "$T" "$rows" "$@"
}
ok "ops_gate: two running messages of ONE agent → both named, busy (3)" 'out=$(gate two); grep -q "busy: acp message #11 to @dev running" <<<"$out" && grep -q "busy: acp message #12 to @dev running" <<<"$out" && grep -q "^rc=3$" <<<"$out"'
ok "ops_gate: the operator excludes exactly its id; the same agent’s other running message still blocks" 'out=$(gate two 11); grep -q "excluded (operator): acp message #11" <<<"$out" && grep -q "busy: acp message #12" <<<"$out" && grep -q "^rc=3$" <<<"$out"'
ok "ops_gate: both excluded → clear (0)" 'gate two 11 12 | grep "^rc=0$" >/dev/null'
ok "ops_gate: nothing open → clear (0)" 'gate none | grep "^rc=0$" >/dev/null'
echo '[{"id":21,"name":"dev","state":"uncertain","reviewed":1},{"id":22,"name":"qa","state":"uncertain","reviewed":1}]' >"$T/reviewed.json"
echo '[{"id":21,"name":"dev","state":"uncertain","reviewed":1},{"id":23,"name":"dev","state":"uncertain","reviewed":0}]' >"$T/unreviewed.json"
echo '[{"id":21,"name":"dev","state":"uncertain","reviewed":1},{"id":24,"name":"dev","state":"pending","reviewed":0},{"id":25,"name":"qa","state":"running","reviewed":0}]' >"$T/open.json"
ok "ops_gate: uncertain messages the person reviewed → not waited for, counted in the log, clear (0)" 'out=$(gate reviewed); ! grep -q "busy: acp" <<<"$out" && grep -qx "  info: uncertain messages already reviewed by the person (not waited for): 2" <<<"$out" && grep -q "^rc=0$" <<<"$out"'
ok "ops_gate: an uncertain message nobody reviewed → busy (3); the reviewed one beside it is not named" 'out=$(gate unreviewed); grep -q "busy: acp message #23 to @dev uncertain" <<<"$out" && ! grep -q "#21" <<<"$out" && grep -q "reviewed by the person (not waited for): 1$" <<<"$out" && grep -q "^rc=3$" <<<"$out"'
ok "ops_gate: pending and running still block beside a reviewed uncertain → busy (3)" 'out=$(gate open); grep -q "busy: acp message #24 to @dev pending" <<<"$out" && grep -q "busy: acp message #25 to @qa running" <<<"$out" && ! grep -q "#21" <<<"$out" && grep -q "^rc=3$" <<<"$out"'
ok "ops_gate: nothing open → the reviewed count is 0 in the log" 'out=$(gate none); grep -qx "  info: uncertain messages already reviewed by the person (not waited for): 0" <<<"$out"'

# ── slots: expected lines from D1 rows; process lines from command lines ──
echo '[{"session_id":"11111111-2223-4000-8000-000000000000","max_concurrency":1},{"session_id":"22222222-3334-4000-8000-000000000000","max_concurrency":2}]' >"$T/sl.json"
echo '[{"session_id":"x","max_concurrency":0}]' >"$T/sl0.json"
lines() { bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; acp_slots_lines slot "$2"' _ "$HERE" "$1"; }
ok "acp_slots_lines: slot 1 always, slot k only up to max_concurrency, sorted" '[ "$(lines "$(cat "$T/sl.json")" | tr "\n" ";")" = "st-11111111-222 slot 1;st-22222222-333 slot 1;st-22222222-333 slot 2;" ]'
ok "acp_slots_lines: no agents → no lines" '[ "$(lines "[]")" = "" ]'
ok "acp_slots_lines: a failed query never looks like an expectation" 'lines "ERR boom" | grep "^ERR " >/dev/null'
ok "acp_slots_lines: a cap that is not a positive integer → ERR" 'lines "$(cat "$T/sl0.json")" | grep "^ERR " >/dev/null'
# docker exec <c> pgrep -af -- <pattern>: the stand-in greps the pattern over fixed command lines, as pgrep -f would.
cat >"$T/cmdlines" <<'CMDS'
35 flock -n /tmp/st-acp-runner.lock sh -c while true; do node --no-warnings /opt/st-acp/st/runner.mjs >> /tmp/st-acp-runner.log 2>&1; sleep 3; done st-acp-runner-loop
41 sh -c while true; do node --no-warnings /opt/st-acp/st/runner.mjs >> /tmp/st-acp-runner.log 2>&1; sleep 3; done st-acp-runner-loop
50 sh -c while true; do node --no-warnings /opt/st-acp/st/runner.mjs 2 >> /tmp/st-acp-runner-2.log 2>&1; sleep 3; done st-acp-runner-loop-2
60 node --no-warnings /opt/st-acp/st/runner.mjs
61 node --no-warnings /opt/st-acp/st/runner.mjs 2
70 node /opt/st-acp/claude-acp-0.108.0/node_modules/x/dist/index.js
80 node --no-warnings /opt/st-acp/st/runner.mjs 2 extra
CMDS
procs() { # $1 = the function under test
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
docker() { if [ "$1" = ps ]; then printf "%s\n" st-aaaaaaaa-aaa st-c1-dind st-otro; else while read -r pid rest; do grep -qE -- "$6" <<<"$rest" && echo "$pid $rest"; done <"$F"; fi; }
F=$2/cmdlines; $3' _ "$HERE" "$T" "$1"
}
ok "acp_runners_snapshot: one line per loop with its slot; the flock parent is not a loop; st-c1-dind and st-otro are not sessions (#546)" '[ "$(procs acp_runners_snapshot | tr "\n" ";")" = "st-aaaaaaaa-aaa slot 1;st-aaaaaaaa-aaa slot 2;" ]'
ok "acp_runner_procs: one line per runner with its slot; adapter and look-alikes are not runners" '[ "$(procs acp_runner_procs | tr "\n" ";")" = "st-aaaaaaaa-aaa runner 1;st-aaaaaaaa-aaa runner 2;" ]'

# acp_slots_check (01 and 05): the same fixture; the database knows st-aaaaaaaa-aaa with two slots.
slots() { # $1 = names docker lists, $2 = rows of the database, $3 = the id prefix (optional, as 05 passes it)
	bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
docker() { if [ "$1" = ps ]; then printf "%s\n" $NAMES; else while read -r pid rest; do grep -qE -- "$6" <<<"$rest" && echo "$pid $rest"; done <"$F"; fi; }
q() { echo "$ROWS"; }; sleep() { :; }
F=$2/cmdlines; NAMES=$3; ROWS=$4; FAIL=0; ACP_RUNNERS_TRIES=1; acp_runners_snapshot >"$2/loops"; acp_slots_check "$2/loops" "$5"; echo "FAIL=$FAIL"' _ "$HERE" "$T" "$1" "$2" "${3:-}"
}
# shellcheck disable=SC2034 # used inside the single-quoted checks below
ROW_A='{"session_id":"aaaaaaaa-aaa0-4000-8000-000000000000","max_concurrency":2}'
ok "acp_slots_check: loops and runners as the database says → two ok, FAIL stays 0" 'out=$(slots "st-aaaaaaaa-aaa st-c1-dind" "[$ROW_A]"); [ "$(grep -c "^  ok: ACP runner" <<<"$out")" = 2 ] && grep -qx "FAIL=0" <<<"$out"'
ok "acp_slots_check: a container with a session name the database does not know → both FAIL, its name in the line" 'out=$(slots "st-aaaaaaaa-aaa st-bbbbbbbb-bbb" "[$ROW_A]"); [ "$(grep -c "^  FAIL: ACP runner.*st-bbbbbbbb-bbb" <<<"$out")" = 2 ] && grep -qx "FAIL=2" <<<"$out"'
ok "acp_slots_check: an agent capped at 1 with a second loop → both FAIL" 'out=$(slots "st-aaaaaaaa-aaa" "[${ROW_A/:2\}/:1\}}]"); [ "$(grep -c "^  FAIL: ACP runner" <<<"$out")" = 2 ] && grep -qx "FAIL=2" <<<"$out"'
ok "acp_slots_check with an id: <id>.loops and <id>.runners" 'out=$(ST_CHECK_MARK=0123456789abcdef slots "st-aaaaaaaa-aaa" "[$ROW_A]" s); grep -q "^  ok\[s.loops@0123456789abcdef\]: ACP runner loops" <<<"$out" && grep -q "^  ok\[s.runners@0123456789abcdef\]: ACP runners" <<<"$out"'
ok "01 and 05 both call acp_slots_check, and neither keeps a comparison of its own" '[ "$(grep -c "^acp_slots_check \"\$LOG/acp-runners-" "$HERE/bin/01-preflight.sh" "$HERE/bin/05-verify.sh" | paste -sd, | sed "s#$HERE/##g")" = "bin/01-preflight.sh:1,bin/05-verify.sh:1" ] && ! grep -q "acp_slots_expected" "$HERE"/bin/*.sh'

# ── session containers: one predicate, an exact name (#546) ──
# shellcheck disable=SC2034 # used inside the single-quoted checks below
LIST='docker() { [ "$1" = ps ] || { echo "inspect $*"; return 0; }; printf "%s\n" st-0a1b2c3d-4e5 st-c1-dind st-otro st-0a1b2c3d-4e5f xst-0a1b2c3d-4e5 st-0A1B2C3D-4E5 st-99999999-000; }'
ok "session_containers: only st-<8 hex>-<3 hex>; a longer, prefixed, upper-case or other st- name is not a session" '[ "$(step "$LIST; session_containers" | sed \$d | paste -sd,)" = "st-0a1b2c3d-4e5,st-99999999-000" ]'
ok "session_containers: a failed listing fails, it is never an empty list" 'step "docker() { return 1; }; session_containers; echo rc=\$?" | grep "^rc=1$" >/dev/null'
ok "session_lines: the name is the first field of a line" '[ "$(printf "%s\n" "st-0a1b2c3d-4e5 2026-12-15 10:00:00 -0300 -03" "st-c1-dind 2026-12-15 10:00:00 -0300 -03" | step "session_lines" | sed \$d)" = "st-0a1b2c3d-4e5 2026-12-15 10:00:00 -0300 -03" ]'
# sessions_snapshot hands the names to xargs, which runs the docker on PATH, not a shell function: a fake one.
mkdir -p "$T/fakebin" && printf '%s\n' '#!/bin/sh' 'if [ "$1" = ps ]; then printf "%s\n" st-0a1b2c3d-4e5 st-c1-dind st-otro st-99999999-000; else echo "inspected: $*"; fi' >"$T/fakebin/docker" && chmod 755 "$T/fakebin/docker"
ok "sessions_snapshot: only the session containers are inspected" '[ "$(step "PATH=$T/fakebin:\$PATH; sessions_snapshot" | sed \$d | sed "s/.*}} //")" = "st-0a1b2c3d-4e5 st-99999999-000" ]'
ok "panes_snapshot: one line per session container, none for st-c1-dind or st-otro" '[ "$(step "docker() { if [ \"\$1\" = ps ]; then printf \"%s\\n\" st-0a1b2c3d-4e5 st-c1-dind st-otro; fi; }; panes_snapshot" | sed \$d | cut -d" " -f1 | paste -sd,)" = "st-0a1b2c3d-4e5" ]'

# running_execs with Docker and curl replaced by shell functions.
# shellcheck disable=SC2034 # used inside the single-quoted checks below
fake='docker() { case "$1 $2" in "ps --filter") echo st-aaaaaaaa-aaa ;; inspect\ st-aaaaaaaa-aaa) echo "e1 e2" ;; esac; }'
ok "running_execs: a failing exec query → 1" 'step "$fake; curl() { return 7; }; running_execs; echo rc=\$?" | grep "^rc=1$" >/dev/null'
ok "running_execs: a failing inspect → 1" 'step "docker() { case \"\$1\" in ps) echo st-aaaaaaaa-aaa ;; inspect) return 1 ;; esac; }; running_execs; echo rc=\$?" | grep "^rc=1$" >/dev/null'
ok "running_execs: a failing listing → 1" 'step "docker() { return 1; }; running_execs; echo rc=\$?" | grep "^rc=1$" >/dev/null'
ok "running_execs: an exec gone (404) is not an error" 'step "$fake; curl() { printf \"{}\\n404\"; }; running_execs; echo rc=\$?" | grep "^rc=0$" >/dev/null'
ok "running_execs: a running non-terminal exec is listed, rc 0" 'out=$(step "$fake; curl() { printf \"%s\\n200\" \"{\\\"Running\\\": true, \\\"ProcessConfig\\\": {\\\"entrypoint\\\": \\\"npm\\\", \\\"arguments\\\": [\\\"run\\\", \\\"x\\\"]}}\"; }; running_execs; echo rc=\$?"); grep -q "^st-aaaaaaaa-aaa npm run x$" <<<"$out" && grep -q "^rc=0$" <<<"$out"'
ok "running_execs: a terminal attach is not listed" 'out=$(step "$fake; curl() { printf \"%s\\n200\" \"{\\\"Running\\\": true, \\\"ProcessConfig\\\": {\\\"entrypoint\\\": \\\"tmux\\\", \\\"arguments\\\": [\\\"new-session\\\", \\\"-A\\\"]}}\"; }; running_execs; echo rc=\$?"); ! grep -q "^st-aaaaaaaa-aaa " <<<"$out" && grep -q "^rc=0$" <<<"$out"'
ok "running_execs: an unparsable answer → 1" 'step "$fake; curl() { printf \"garbage\\n200\"; }; running_execs; echo rc=\$?" 2>/dev/null | grep "^rc=1$" >/dev/null'

# ── 02's tool cleanup (lib/backup.sh) ──
tc() { bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; source "$1/lib/backup.sh"
LOG=$2; TOOL=st-backup-tool:abc; docker() { echo "docker $*" >>"$LOG/calls"; return 0; }; wait_image_unused() { return 0; }; tool_cleanup' _ "$HERE" "$1"; }
# backup_content_check: shared.tar.gz exactly when the manifest declares `shared`, and then the manifest's.
bcc() { bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; source "$1/lib/backup.sh"; backup_content_check "$2"; echo "rc=$?"' _ "$HERE" "$1"; }
mkbk() { # $1 = dir, $2 = manifest `shared` value (JSON) or "" for none
	mkdir -p "$1/workspaces"; : >"$1/db.sqlite"
	if [ -n "$2" ]; then echo "{\"version\":2,\"shared\":$2}" >"$1/manifest.json"; else echo '{"version":2}' >"$1/manifest.json"; fi
}
mkdir -p "$T/sh/.shared"; printf 'one' >"$T/sh/f1"; printf 'two' >"$T/sh/f2"
S1=$(sha256sum <"$T/sh/f1" | cut -c1-64); S2=$(sha256sum <"$T/sh/f2" | cut -c1-64)
cp "$T/sh/f1" "$T/sh/.shared/$S1"; cp "$T/sh/f2" "$T/sh/.shared/$S2"
tar -C "$T/sh" -czf "$T/sh/good.tar.gz" ".shared/$S1" ".shared/$S2"
cp "$T/sh/f1" "$T/sh/.shared/$S2"; tar -C "$T/sh" -czf "$T/sh/badhash.tar.gz" ".shared/$S1" ".shared/$S2"
GB=$(stat -c %s "$T/sh/good.tar.gz"); BB=$(stat -c %s "$T/sh/badhash.tar.gz")
mkbk "$T/b0" ""
ok "backup_content_check: no shared declared, no shared.tar.gz → ok" 'bcc "$T/b0" | grep "^rc=0$" >/dev/null'
mkbk "$T/b1" ""; cp "$T/sh/good.tar.gz" "$T/b1/shared.tar.gz"
ok "backup_content_check: shared.tar.gz the manifest does not declare → refused" 'out=$(bcc "$T/b1"); grep -q "FAIL: backup dir content" <<<"$out" && grep -q "^rc=1$" <<<"$out"'
mkbk "$T/b2" "{\"tarBytes\":$GB,\"fileCount\":2}"
ok "backup_content_check: shared declared, shared.tar.gz absent → refused" 'out=$(bcc "$T/b2"); grep -q "FAIL: backup dir content" <<<"$out" && grep -q "^rc=1$" <<<"$out"'
cp "$T/sh/good.tar.gz" "$T/b2/shared.tar.gz"
ok "backup_content_check: shared declared and present, the manifest’s bytes and files → ok, counted" 'out=$(bcc "$T/b2"); grep -q "shared.tar.gz 2 file(s), $GB bytes, 0 declared missing" <<<"$out" && grep -q "^rc=0$" <<<"$out"'
mkbk "$T/b3" "{\"tarBytes\":$GB,\"fileCount\":3}"; cp "$T/sh/good.tar.gz" "$T/b3/shared.tar.gz"
ok "backup_content_check: a file count that is not the manifest’s → refused" 'out=$(bcc "$T/b3"); grep -q "2 files, manifest says 3" <<<"$out" && grep -q "^rc=1$" <<<"$out"'
mkbk "$T/b4" "{\"tarBytes\":$((GB + 1)),\"fileCount\":2}"; cp "$T/sh/good.tar.gz" "$T/b4/shared.tar.gz"
ok "backup_content_check: a size that is not the manifest’s → refused" 'out=$(bcc "$T/b4"); grep -q "shared.tar.gz: size" <<<"$out" && grep -q "^rc=1$" <<<"$out"'
mkbk "$T/b5" "{\"tarBytes\":$BB,\"fileCount\":2}"; cp "$T/sh/badhash.tar.gz" "$T/b5/shared.tar.gz"
ok "backup_content_check: a member that does not hash to its name → refused" 'out=$(bcc "$T/b5"); grep -q "does not hash to its name" <<<"$out" && grep -q "^rc=1$" <<<"$out"'
mkbk "$T/b6" ""; : >"$T/b6/extra"
ok "backup_content_check: any other entry in the backup dir → refused" 'bcc "$T/b6" | grep "^rc=1$" >/dev/null'
ok "tool_cleanup removes the image when the manifest did not pass" 'mkdir -p "$T/l1"; tc "$T/l1" >/dev/null; grep -q "docker image rm st-backup-tool:abc" "$T/l1/calls"'
ok "tool_cleanup keeps the image once the manifest passed (02c needs it)" 'mkdir -p "$T/l2"; touch "$T/l2/backup-verified"; tc "$T/l2" >/dev/null; [ ! -e "$T/l2/calls" ]'

# ── detach: a BUSY result may be relaunched, any other result stands ──
dt() { bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
KIT_STEP=t; trap _kit_exit EXIT; LOG=$2; REL=13; KIT=/k
systemctl() { return 0; }; systemd-run() { echo "systemd-run $*" >>"$LOG/calls"; }; detach 04-deploy 3600 04-deploy.sh "$LOG"' _ "$HERE" "$1"; }
ok "detach: no previous result → launches" 'mkdir -p "$T/d1"; dt "$T/d1" >/dev/null; grep -q "^systemd-run --unit st-kit-r13-04-deploy" "$T/d1/calls"'
ok "detach: previous BUSY → kept aside and launched again" 'mkdir -p "$T/d2"; printf "STEP=04-deploy\nRESULT=BUSY\nRC=3\n" >"$T/d2/04-deploy.result"; dt "$T/d2" >/dev/null && [ ! -e "$T/d2/04-deploy.result" ] && ls "$T/d2"/04-deploy.result.busy-* >/dev/null && grep -q systemd-run "$T/d2/calls"'
ok "detach: previous FAIL → refused, nothing launched" 'mkdir -p "$T/d3"; printf "STEP=04-deploy\nRESULT=FAIL\nRC=1\n" >"$T/d3/04-deploy.result"; ! dt "$T/d3" >/dev/null && [ -e "$T/d3/04-deploy.result" ] && [ ! -e "$T/d3/calls" ]'
ok "detach: previous OK → refused" 'mkdir -p "$T/d4"; printf "STEP=04-deploy\nRESULT=OK\nRC=0\n" >"$T/d4/04-deploy.result"; ! dt "$T/d4" >/dev/null && [ ! -e "$T/d4/calls" ]'

# ── declared build/config changes ──
cohb() { step "declare -A H=([NIGHTLY_WINDOW_UTC]=0100-0200) R=([FROM]=a [TARGET]=b [MIGRATION]=none [LEDGER_VERSION]=22 [ACP_RUNTIME]=st-test-agent [BUILD_FILE_CHANGED]=\$'$1' [COMPOSE_ENV_REMOVED]=\$'$2' [COMPOSE_ENV_ADDED]=\$'$3'); release_coherent" >/dev/null 2>&1; }
ok "coherent: compose keys removed with docker-compose.yml declared" 'cohb "docker-compose.yml\\nDockerfile" "A\\nB" ""'
ok "coherent: COMPOSE_ENV_* without docker-compose.yml refused" '! cohb "Dockerfile" "A" ""'
ok "coherent: a key both removed and added refused" '! cohb "docker-compose.yml" "A" "A"'
ok "coherent: a duplicated BUILD_FILE_CHANGED refused" '! cohb "Dockerfile\\nDockerfile" "" ""'
ok "coherent: nothing declared is fine" 'cohb "" "" ""'

G="$T/bf"
git init -q "$G" && git -C "$G" -c user.email=t@t -c user.name=t commit -q --allow-empty -m 0 &&
	printf 'a\n' >"$G/Dockerfile" && printf 'x\n' >"$G/other.txt" && git -C "$G" add -A &&
	git -C "$G" -c user.email=t@t -c user.name=t commit -q -m 1 &&
	printf 'b\n' >"$G/Dockerfile" && printf 'E=1\n' >"$G/.env.example" && printf 'y\n' >"$G/other.txt" &&
	mkdir -p "$G/session-image" && printf 's\n' >"$G/session-image/Dockerfile" && git -C "$G" add -A &&
	git -C "$G" -c user.email=t@t -c user.name=t commit -q -m 2
BF=$(git -C "$G" rev-parse HEAD~1) BT=$(git -C "$G" rev-parse HEAD)
bfc() { step "FROM=$BF TARGET=$BT; declare -A R=([BUILD_FILE_CHANGED]=\$'$1'); build_files_check git -C '$G'"; }
ok "build files: exactly the declared ones → ok" 'grep -q "ok: build/config files changed" <<<"$(bfc ".env.example\\nDockerfile")"'
ok "build files: order of the declaration does not matter" 'grep -q "ok: build/config" <<<"$(bfc "Dockerfile\\n.env.example")"'
ok "build files: an undeclared change → FAIL" 'out=$(bfc "Dockerfile"); [ $? = 1 ] && grep -q "FAIL: build/config files changed" <<<"$out"'
ok "build files: a declared change that does not happen → FAIL" '! bfc ".env.example\\nDockerfile\\ndocker-compose.yml" >/dev/null'
ok "build files: nothing declared but changes → FAIL (the old refusal)" '! bfc "" >/dev/null'
ok "build files: session-image/ and other files are not build files" 'grep -q "\[.env.example Dockerfile\]" <<<"$(bfc ".env.example\\nDockerfile")"'

printf 'A=1\nB=2\nC=3\n' >"$T/e0"
edc() { printf '%b' "$1" >"$T/e1"; step "declare -A R=([COMPOSE_ENV_REMOVED]=\$'$2' [COMPOSE_ENV_ADDED]=\$'$3'); env_delta_check t '$T/e0' '$T/e1'"; }
ok "env delta: identical, nothing declared → ok" 'grep -qx "  ok: t (3 keys, identical to before)" <<<"$(edc "A=1\\nB=2\\nC=3\\n" "" "")"'
ok "env delta: declared removals → ok" 'grep -q "removed 2, added 0" <<<"$(edc "A=1\\n" "B\\nC" "")"'
ok "env delta: declared addition → ok" 'grep -q "added 1" <<<"$(edc "A=1\\nB=2\\nC=3\\nD=4\\n" "" "D")"'
ok "env delta: an undeclared removal → FAIL" 'out=$(edc "A=1\\nB=2\\n" "" ""); [ $? = 1 ] && grep -q "C disappeared" <<<"$out"'
ok "env delta: an undeclared addition → FAIL" 'grep -q "D appeared" <<<"$(edc "A=1\\nB=2\\nC=3\\nD=4\\n" "" "")"'
ok "env delta: a changed value → FAIL, no value printed" 'out=$(edc "A=9\\nB=2\\nC=3\\n" "" ""); [ $? = 1 ] && grep -q "A changed value" <<<"$out" && ! grep -q "9" <<<"$out"'
ok "env delta: declared removed but still there → FAIL" '! edc "A=1\\nB=2\\nC=3\\n" "C" "" >/dev/null'
ok "env delta: declared removed but never there → FAIL" 'grep -q "Z declared removed but not there before" <<<"$(edc "A=1\\nB=2\\nC=3\\n" "Z" "")"'
ok "env delta: declared added but missing → FAIL" '! edc "A=1\\nB=2\\nC=3\\n" "" "D" >/dev/null'
ok "env delta: an empty snapshot → FAIL (vacuous)" '! edc "" "" "" >/dev/null'
# #1442: one chk line per call, every problem in it, and FAIL marked once — the caller adds no `|| FAIL=1`.
ok "env delta: two problems → one FAIL line naming both, FAIL marked once" 'out=$(printf "A=9\nB=2\n" >"$T/e1"; step "trap - EXIT; FAIL=0; declare -A R=([COMPOSE_ENV_REMOVED]= [COMPOSE_ENV_ADDED]=); env_delta_check t $T/e0 $T/e1; echo FAIL=\$FAIL"); [ "$(grep -c FAIL <<<"$out")" = 2 ] && grep -qx "  FAIL: t (got .A changed value; C disappeared (not declared)., want .only the declared keys differ.)" <<<"$out" && grep -qx "FAIL=1" <<<"$out"'
ok "env delta: with an id and a mark, the line carries it" 'out=$(printf "A=1\nB=2\nC=3\n" >"$T/e1"; ST_CHECK_MARK=0123456789abcdef step "trap - EXIT; declare -A R=([COMPOSE_ENV_REMOVED]= [COMPOSE_ENV_ADDED]=); env_delta_check t $T/e0 $T/e1 env-x"); [ "$out" = "  ok[env-x@0123456789abcdef]: t (3 keys, identical to before)" ]'
ok "env delta: a snapshot that cannot be read → FAIL, never ok" 'out=$(step "trap - EXIT; declare -A R=([COMPOSE_ENV_REMOVED]= [COMPOSE_ENV_ADDED]=); env_delta_check t $T/nope $T/e0" 2>/dev/null); [ $? = 1 ] && grep -qx "  FAIL: t (got .the comparison did not run., want .only the declared keys differ.)" <<<"$out"'

# sessions_changed: names what differs between two snapshots (name, never anything else of the container).
printf '/st-a x i1 running t1\n/st-b y i1 running t1\n/st-c z i1 running t1\n' >"$T/sb.txt"
printf '/st-a x i1 exited t1\n/st-b y2 i1 running t2\n/st-d w i1 running t1\n' >"$T/sa.txt"
# shellcheck disable=SC2034 # read by the quoted test bodies below
SC_OUT=$(step "trap - EXIT; sessions_changed $T/sb.txt $T/sa.txt")
ok "sessions_changed: a stop is named with its status" 'grep -qx "    changed: /st-a status running -> exited" <<<"$SC_OUT"'
ok "sessions_changed: a replaced container" 'grep -qx "    changed: /st-b container-id restarted" <<<"$SC_OUT"'
ok "sessions_changed: gone and new" 'grep -qx "    changed: /st-c is gone" <<<"$SC_OUT" && grep -qx "    changed: /st-d is new (running)" <<<"$SC_OUT"'
ok "sessions_changed: identical snapshots print nothing" '[ -z "$(step "trap - EXIT; sessions_changed $T/sb.txt $T/sb.txt")" ]'

# ── kit_integrity: ops/kit and ops/lib exactly as committed, no host data inside ──
mkkit() { # $1 = dir: a clone with ops/kit and ops/lib committed, plus a file outside them
	mkdir -p "$1/ops/kit/lib" "$1/ops/lib" && echo x >"$1/ops/kit/lib/a.sh" && echo y >"$1/ops/lib/checks.sh" && echo z >"$1/other.txt" &&
		git init -q "$1" && git -C "$1" add -A && git -C "$1" -c user.email=t@t -c user.name=t commit -q -m 0
}
ki() { step "KIT=$1/ops/kit; KIT_ETC=/nonexistent; kit_integrity; echo head=\$KIT_HEAD"; }
mkkit "$T/k1"
ok "kit_integrity: a clean clone passes and sets KIT_HEAD" 'ki "$T/k1" | grep -E "^head=[0-9a-f]{40}$" >/dev/null'
ok "kit_integrity: a change outside ops/kit and ops/lib is not the kit's business" 'echo more >>"$T/k1/other.txt"; : >"$T/k1/new-outside"; ki "$T/k1" | grep -E "^head=[0-9a-f]{40}$" >/dev/null'
ok "kit_integrity: a modified kit file stops" 'mkkit "$T/k2"; echo more >>"$T/k2/ops/kit/lib/a.sh"; out=$(ki "$T/k2"); grep -q "^STOP: kit tree is not clean or holds host configuration" <<<"$out"'
ok "kit_integrity: a modified ops/lib file stops" 'mkkit "$T/k3"; echo more >>"$T/k3/ops/lib/checks.sh"; out=$(ki "$T/k3"); grep -q "^STOP: kit tree is not clean or holds host configuration" <<<"$out"'
ok "kit_integrity: an untracked file in the kit stops" 'mkkit "$T/k4"; : >"$T/k4/ops/kit/new.sh"; out=$(ki "$T/k4"); grep -q "^STOP: kit tree is not clean or holds host configuration" <<<"$out"'
ok "kit_integrity: an IGNORED file in the kit stops" 'mkkit "$T/k5"; echo "ops/kit/secret" >"$T/k5/.gitignore"; git -C "$T/k5" add .gitignore; git -C "$T/k5" -c user.email=t@t -c user.name=t commit -q -m 1; : >"$T/k5/ops/kit/secret"; out=$(ki "$T/k5"); grep -q "^STOP: kit tree is not clean or holds host configuration" <<<"$out"'
ok "kit_integrity: a COMMITTED conf inside the tree stops, by name" 'mkkit "$T/k6"; echo A=1 >"$T/k6/ops/kit/host.conf"; git -C "$T/k6" add -A; git -C "$T/k6" -c user.email=t@t -c user.name=t commit -q -m 1; out=$(ki "$T/k6"); grep -q "host configuration by name: .*host.conf" <<<"$out" && grep -q "^STOP: kit tree is not clean or holds host configuration (ops/kit)$" <<<"$out"'
ok "kit_integrity: a committed KEEP_ROLLBACK_TAGS inside the tree stops" 'mkkit "$T/k7"; : >"$T/k7/ops/kit/KEEP_ROLLBACK_TAGS"; git -C "$T/k7" add -A; git -C "$T/k7" -c user.email=t@t -c user.name=t commit -q -m 1; out=$(ki "$T/k7"); grep -q "^STOP: kit tree is not clean or holds host configuration" <<<"$out"'
ok "kit_integrity: the example files are not host data" 'mkkit "$T/k8"; echo A=1 >"$T/k8/ops/kit/host.conf.example"; git -C "$T/k8" add -A; git -C "$T/k8" -c user.email=t@t -c user.name=t commit -q -m 1; ki "$T/k8" | grep -E "^head=[0-9a-f]{40}$" >/dev/null'
ok "kit_integrity: a kit that is not ops/kit of a clone stops" 'mkdir -p "$T/k9/kit" && git init -q "$T/k9" && out=$(step "KIT=$T/k9/kit; kit_integrity"); grep -q "^STOP: kit is not" <<<"$out"'
ok "KIT_ETC: default and ST_KIT_ETC" '[ "$(step "trap - EXIT; echo \$KIT_ETC")" = /etc/st-deploy-kit ] && [ "$(ST_KIT_ETC=/x/y step "trap - EXIT; echo \$KIT_ETC")" = /x/y ]'

# ── kit_etc_safe (#1262): KIT_ETC and releases/ — stat reports root as the owner, so without root what is judged
# is the mode and the type (a non-root owner is conf.test.sh's case).
ets() { ST_KIT_ETC=$1 step 'stat() { command stat "$@" | sed "s/^[^ ]* /root /"; }; kit_etc_safe; echo reached' 2>/dev/null; }
etsr() { local out rc; out=$(ets "$1"); rc=$?; [ $rc = 2 ] && [ "$(tail -1 <<<"$out")" = "RESULT t USAGE rc=2" ] && ! grep -q reached <<<"$out"; }
mkdir -p "$T/etc/ok/releases" "$T/etc/g770" "$T/etc/o702" "$T/etc/rel770/releases" "$T/etc/rellink" "$T/etc/norel" && chmod 755 "$T/etc/ok" "$T/etc/ok/releases" "$T/etc/rel770" "$T/etc/rellink" "$T/etc/norel" && chmod 770 "$T/etc/g770" "$T/etc/rel770/releases" && chmod 702 "$T/etc/o702" && ln -s "$T/etc/ok" "$T/etc/link" && ln -s "$T/etc/ok/releases" "$T/etc/rellink/releases"
ok "kit_etc_safe: a 755 KIT_ETC with a 755 releases/ passes" 'ets "$T/etc/ok" | grep -x reached >/dev/null'
ok "kit_etc_safe: no releases/ is left to 01, KIT_ETC alone passes" 'ets "$T/etc/norel" | grep -x reached >/dev/null'
ok "kit_etc_safe: KIT_ETC 770 → USAGE rc 2" 'etsr "$T/etc/g770"'
ok "kit_etc_safe: KIT_ETC 702 → USAGE rc 2" 'etsr "$T/etc/o702"'
ok "kit_etc_safe: KIT_ETC a link to a good directory → USAGE rc 2" 'etsr "$T/etc/link"'
ok "kit_etc_safe: KIT_ETC missing → USAGE rc 2" 'etsr "$T/etc/nope"'
ok "kit_etc_safe: releases/ 770 → USAGE rc 2" 'etsr "$T/etc/rel770"'
ok "kit_etc_safe: releases/ a link to a good directory → USAGE rc 2" 'etsr "$T/etc/rellink"'
ok "kit_begin ends with kit_etc_safe" '[ "$(step "trap - EXIT; declare -f kit_begin" | grep -v "^ *}$" | tail -1 | tr -d " ;")" = kit_etc_safe ]'
# Nothing a step does comes before kit_begin, so a refused KIT_ETC leaves no LOG and reads no conf (07 only moves
# its result line to stderr first).
ok "every bin/*.sh calls kit_begin before anything else" '(for f in "$HERE"/bin/*.sh; do grep -q "^kit_begin " "$f" || exit 1; [ -z "$(awk "/^kit_begin /{exit} !/^#/ && !/^\$/ && !/^set -uo pipefail\$/ && !/^KIT=/ && !/^source / && !/^KIT_RESULT_FD=2\$/ && !/^exec 3>&1 1>&2 /" "$f")" ] || { echo "before kit_begin: $f"; exit 1; }; done)'

# ── ops_gate: the backup processes it looks for (the backend's CLI + host.conf BACKUP_SCRIPT) ──
cat >"$T/gatebk.sh" <<GATE
WR=$T/wrg; docker() { :; }; running_execs() { :; }; pgrep() { echo "\$2" >"$T/pgrep.pat"; return 1; }
q() { case \$1 in *bootstrapped_at*) echo "[]" ;; *"COUNT(*) AS n"*) echo '[{"n":0}]' ;; *) echo "[]" ;; esac; }
GATE
gbk() { bash -c 'source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"; source "$2/gatebk.sh"; declare -A H=([NIGHTLY_WINDOW_UTC]=0000-0001 [RECENT_SESSION_MINUTES]=15); [ -z "$3" ] || H[BACKUP_SCRIPT]=$3; ops_gate >/dev/null; cat "$2/pgrep.pat"' _ "$HERE" "$T" "$1"; }
ok "ops_gate: without BACKUP_SCRIPT only the backend's backup CLI is looked for" '[ "$(gbk "")" = "dist/backup\.js backup" ]'
ok "ops_gate: every BACKUP_SCRIPT is looked for, dots literal" '[ "$(gbk "$(printf "a-b.sh\nold.sh")")" = "old\.sh|a-b\.sh|dist/backup\.js backup" ]'

# ── remove_container: gone only when Docker no longer lists it ──
# The double: `docker rm` answers $T/rm-rc (and says $T/rm-err on stderr); `docker ps` answers $T/ps-rc and lists the
# container when $T/ps-left is 1.
rmc() {
	rm -f "$T/docker.log"
	step "docker() { echo \"\$*\" >>$T/docker.log; case \$1 in
rm) cat $T/rm-err >&2 2>/dev/null; return \$(cat $T/rm-rc) ;;
ps) [ \"\$(cat $T/ps-left)\" = 1 ] && echo abc123; return \$(cat $T/ps-rc) ;;
esac; }
remove_container st-old-x; echo rc=\$?" | sed \$d
}
rmset() { echo "$1" >"$T/rm-rc"; echo "$2" >"$T/ps-left"; echo "$3" >"$T/ps-rc"; printf %s "${4-}" >"$T/rm-err"; }
rmset 0 0 0
ok "remove_container: rm and nothing listed ⇒ 0, silent, by its exact name, one rm and one look" '[ "$(rmc)" = rc=0 ] && [ "$(paste -sd, "$T/docker.log")" = "rm -f st-old-x,ps -aq --filter name=^/st-old-x\$" ]'
rmset 0 1 0
ok "remove_container: rm answers 0 but the container is still listed ⇒ 1, NOT REMOVED" 'out=$(rmc); [ "$(tail -1 <<<"$out")" = rc=1 ] && grep -q "^  NOT REMOVED: container st-old-x is still there" <<<"$out" && ! grep -q removed <<<"$out"'
rmset 1 1 0 "Error response from daemon: cannot kill container"
ok "remove_container: rm fails ⇒ 1, with the error of Docker in the line" 'out=$(rmc); [ "$(tail -1 <<<"$out")" = rc=1 ] && grep -qF "(docker rm -f: Error response from daemon: cannot kill container" <<<"$out"'
rmset 0 0 1
ok "remove_container: Docker cannot be listed ⇒ 1, never taken as gone" 'out=$(rmc); [ "$(tail -1 <<<"$out")" = rc=1 ] && grep -q "NOT REMOVED" <<<"$out"'

# ── rollback_data_text (#1393): the backup is the way back only after a migration that drops ──
rdt() { step "R[LEDGER_VERSION]=60; R[MIGRATION]=$1; R[MIGRATION_DROPS]=\$'$2'; H[NAS_MANUAL_DIR]=manual; rollback_data_text 49 /bk/pre-r49" | sed '$d'; }
ok "rollback text: no migration — same schema, nothing to restore" 'out=$(rdt none ""); grep -q "^Schema: R49 has no migration (ledger stays v60)" <<<"$out" && grep -q "do NOT restore the backup" <<<"$out" && ! grep -q "npm run restore" <<<"$out"'
ok "rollback text: additive migration — old image on the new schema, do NOT restore" 'out=$(rdt 61 ""); grep -q "^Schema: R49 MIGRATES v60 -> v61, additively" <<<"$out" && grep -q "Do NOT restore the pre-deploy backup" <<<"$out" && grep -q "would lose everything written since" <<<"$out" && ! grep -qE "ALSO needs|npm run restore" <<<"$out"'
ok "rollback text: a migration that drops — restore from that backup, owner decision" 'out=$(rdt 61 "t\nt.c"); grep -q "means restoring /bk/pre-r49 (npm run restore" <<<"$out" && grep -q "DELETES data (t t.c )" <<<"$out" && grep -q "ALSO needs the pre-deploy backup restored" <<<"$out" && grep -q "owner decision only" <<<"$out" && grep -q "under ./manual/" <<<"$out"'
ok "rollback text: two paragraphs, Schema then Database" '(for a in "none \"\"" "61 \"\"" "61 t"; do eval "out=\$(rdt $a)"; [ "$(grep -c "^Schema: " <<<"$out") $(grep -c "^Database: " <<<"$out")" = "1 1" ] || exit 1; done)'

# ── mint_token / MINT_JS (#1483): the token carries the account's token_version as `tv`; 0 without the column ──
# A fake backend tree: dist/db.js answers the rows in $FA/row.json, jsonwebtoken "signs" by printing the claims.
FA=$T/fakeapp
mkdir -p "$FA/dist" "$FA/node_modules/jsonwebtoken"
echo 'exports.dbQuery=async()=>({results:JSON.parse(require("fs").readFileSync(__dirname+"/../row.json","utf8"))});' >"$FA/dist/db.js"
echo 'exports.validateJwtSecret=()=>{};' >"$FA/dist/auth.js"
echo 'exports.sign=(p,s,o)=>JSON.stringify({p,s,o});' >"$FA/node_modules/jsonwebtoken/index.js"
# docker exec -e LOG_LEVEL=… -e OWNER=… -e TTL=… <app> node -e <js>: the env and the js, run in the fake tree.
# The token has no newline: the `echo` keeps it off the RESULT line that `sed \$d` drops.
mint() {
	printf '%s' "$1" >"$FA/row.json"
	step "H[TOKEN_OWNER_USER_ID]=u1; app_id() { echo app; }; docker() { (cd $FA && env \"\$3\" \"\$5\" \"\$7\" JWT_SECRET=k node -e \"\${11}\"); }; mint_token 60; echo" | sed \$d
}
if command -v node >/dev/null; then
	ok "mint_token: tv is the row's token_version, with sub, username, the secret and the TTL" '[ "$(mint "[{\"id\":\"u1\",\"username\":\"a\",\"token_version\":3}]")" = "{\"p\":{\"sub\":\"u1\",\"username\":\"a\",\"tv\":3},\"s\":\"k\",\"o\":{\"expiresIn\":60}}" ]'
	ok "mint_token: a schema without the column signs tv 0" '[ "$(mint "[{\"id\":\"u1\",\"username\":\"a\"}]")" = "{\"p\":{\"sub\":\"u1\",\"username\":\"a\",\"tv\":0},\"s\":\"k\",\"o\":{\"expiresIn\":60}}" ]'
	ok "mint_token: no such user ⇒ nothing printed" '[ -z "$(mint "[]")" ]'
else
	echo "mint_token: node not available (skipped)"
fi

echo "common tests: $pass passed, $fail failed"
[ "$fail" = 0 ]
