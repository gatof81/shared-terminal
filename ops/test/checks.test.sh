#!/bin/bash
# ops/test/checks.test.sh — tests for ops/lib/checks.sh. Each case reproduces a failure seen in the
# project-conversation rollout (2026-11-12) and its opposite, so a check can neither stop for nothing nor pass without looking.
# Run: bash ops/test/checks.test.sh   (no network, no Docker: `docker` is a stub on PATH)
# shellcheck disable=SC2016 # expect_true/expect_false eval their single-quoted expression on purpose
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=../lib/checks.sh
source "$HERE/../lib/checks.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0; failed=0
ok() { pass=$((pass + 1)); }
bad() { failed=$((failed + 1)); echo "FAILED: $*"; }
expect_eq() { if [ "$2" = "$3" ]; then ok; else bad "$1: got [$2] want [$3]"; fi; }
expect_true() { if eval "$2"; then ok; else bad "$1"; fi; }
expect_false() { if eval "$2"; then bad "$1"; else ok; fi; }

# ── chk / stop ──
FAIL=0; out=$(chk "x" a a); expect_eq "chk ok line" "$out" "  ok: x (a)"; expect_eq "chk ok keeps FAIL=0" "$FAIL" 0
FAIL=0; chk "x" a b >/dev/null; expect_eq "chk mismatch sets FAIL" "$FAIL" 1
# chk with an id (7P·2): the run's mark from the environment; control bytes never split the line.
M=0123456789abcdef
FAIL=0; out=$(ST_CHECK_MARK=$M chk "x" a a runner-log); expect_eq "chk id ok line" "$out" "  ok[runner-log@$M]: x (a)"
FAIL=0; out=$(ST_CHECK_MARK=$M chk "x" a b runner-log); expect_eq "chk id FAIL line" "$out" "  FAIL[runner-log@$M]: x (got 'a', want 'b')"
FAIL=0; ST_CHECK_MARK=$M chk "x" a b runner-log >/dev/null; expect_eq "chk id mismatch sets FAIL" "$FAIL" 1
FAIL=0; out=$(ST_CHECK_MARK=$M chk $'l\x01' $'v\n  ok[runner-hash@'"$M"$']: x\r\x1b[0m' "want" runner-log)
expect_eq "chk id: \\n, \\r and control bytes become ? (one line)" "$out" "  FAIL[runner-log@$M]: l? (got 'v?  ok[runner-hash@$M]: x??[0m', want 'want')"
expect_eq "chk id: exactly one line" "$(printf '%s\n' "$out" | wc -l)" 1
out=$(ST_CHECK_MARK='' chk "x" a b runner-log); expect_eq "chk id without a mark: no id" "$out" "  FAIL: x (got 'a', want 'b')"
out=$(ST_CHECK_MARK='zz' chk "x" a a runner-log); expect_eq "chk id with a mark that is not hex: no id" "$out" "  ok: x (a)"
out=$(ST_CHECK_MARK=$M chk "x" a a 'Bad]id'); expect_eq "chk with an id that is not plain: no id" "$out" "  ok: x (a)"
out=$(ST_CHECK_MARK=$M chk "x" $'a\nb' $'a\nb'); expect_eq "chk without an id prints as before" "$out" $'  ok: x (a\nb)'
# chk_tally (#1442): the FAIL lines chk printed against the times FAIL was marked.
FAIL=0; CHK_FAILS=0; chk "x" a b >/dev/null; chk "y" a b >/dev/null
expect_eq "chk counts each FAIL line and each mark" "$CHK_FAILS $FAIL" "2 2"
out=$(ST_CHECK_MARK=$M chk_tally close); expect_eq "chk_tally: equal counts are ok" "$out" "  ok[close@$M]: failure lines printed = failures marked (2 printed, 2 marked)"
FAIL=0; CHK_FAILS=0; out=$(ST_CHECK_MARK=$M chk_tally close); expect_eq "chk_tally: no failure is ok" "$out" "  ok[close@$M]: failure lines printed = failures marked (0 printed, 0 marked)"
FAIL=0; CHK_FAILS=0; FAIL=1; out=$(ST_CHECK_MARK=$M chk_tally close)
expect_eq "chk_tally: a FAIL=1 that printed no line fails, with its id" "$out" "  FAIL[close@$M]: failure lines printed = failures marked (got '0 printed, 1 marked', want '1 printed, 1 marked')"
FAIL=0; CHK_FAILS=0; chk "x" a b >/dev/null; chk "y" a b >/dev/null; FAIL=1; out=$(ST_CHECK_MARK=$M chk_tally close)
expect_eq "chk_tally: a FAIL=1 after two printed failures (reset) fails" "$out" "  FAIL[close@$M]: failure lines printed = failures marked (got '2 printed, 1 marked', want '1 printed, 1 marked')"
FAIL=0; CHK_FAILS=0; FAIL=1; ST_CHECK_MARK=$M chk_tally close >/dev/null; expect_eq "chk_tally: its own failure is marked too" "$FAIL" 2
(unset FAIL CHK_FAILS; set -u; chk "x" a b >/dev/null; echo "$CHK_FAILS $FAIL") >"$T/unset" 2>&1
expect_eq "chk with FAIL and CHK_FAILS unset (set -u) starts both at 0" "$(cat "$T/unset")" "1 1"
out=$( (stop "boom"); echo "rc=$?"); expect_eq "stop exits 1 with its reason" "$out" "STOP: boom
rc=1"

# ── IDs: the vacuous-404 case (an empty id from a failed query) ──
expect_true "uuid accepted" 'is_uuid a06113d8-a0de-407f-8e21-1345b5f05a4f'
for v in "" "ERR no such column: deleted_at" "a06113d8" "A06113D8-A0DE-407F-8E21-1345B5F05A4F" "../etc" "a06113d8-a0de-407f-8e21-1345b5f05a4f/x"; do
	expect_false "not a uuid: [$v]" "is_uuid '$v'"
done
out=$( (require_uuid "Pilot project id" ""); echo "rc=$?")
expect_true "require_uuid stops on an empty id, naming the risk" '[[ "$out" == *"STOP: Pilot project id is not a valid id []"*"vacuous"* && "$out" == *"rc=1" ]]'
out=$( (require_uuid "Pilot project id" a06113d8-a0de-407f-8e21-1345b5f05a4f); echo "rc=$?")
expect_eq "require_uuid passes a real id silently" "$out" "rc=0"

# ── .env key delta: the hunk-header case ──
printf 'A=1\nB=secret-value\nC=\n# comment\n' >"$T/env.before"
cp "$T/env.before" "$T/env.after"; printf 'PROJECT_CONVERSATION_ENABLED=true\n' >>"$T/env.after"
expect_eq "one added key ⇒ exactly that line (no '4a5' header)" "$(env_key_delta "$T/env.before" "$T/env.after")" "> PROJECT_CONVERSATION_ENABLED"
expect_eq "same keys ⇒ empty delta" "$(env_key_delta "$T/env.before" "$T/env.before")" ""
printf 'A=1\nB=other\nC=\n' >"$T/env.valchange"
expect_eq "a value change alone is not a key change" "$(env_key_delta "$T/env.before" "$T/env.valchange")" ""
printf 'A=1\nC=\nD=1\n' >"$T/env.swap"
expect_eq "removed + added keys both show" "$(env_key_delta "$T/env.before" "$T/env.swap" | tr '\n' ';')" "< B;> D;"
expect_false "the delta never prints a value" '[[ "$(env_key_delta "$T/env.before" "$T/env.after")" == *secret* ]]'
out=$( (env_key_delta "$T/nope.a" "$T/nope.b"); echo "rc=$?")
expect_true "unreadable snapshots STOP (never 'same keys')" '[[ "$out" == *"STOP: env_key_delta: cannot read"*"rc=1" ]]'
printf 'A=1\n' >"$T/env.min"; printf 'A=1\nexport NEWKEY=x\n  SPACED=1\nK2 = v\n' >"$T/env.compose"
expect_eq "export-prefixed, indented and spaced keys are seen" "$(env_key_delta "$T/env.min" "$T/env.compose" | tr '\n' ';')" "> K2;> NEWKEY;> SPACED;"

# ── flag transition: absent vs forwarded-empty (since #591) ──
printf 'NODE_ENV=production\nCONVERSATION_ENABLED=true\nPROJECT_CONVERSATION_ENABLED=\n' >"$T/f.empty"
printf 'NODE_ENV=production\nCONVERSATION_ENABLED=true\n' >"$T/f.absent"
printf 'NODE_ENV=production\nCONVERSATION_ENABLED=true\nPROJECT_CONVERSATION_ENABLED=true\n' >"$T/f.on"
expect_true "empty → true is the one transition" 'flag_transition "$T/f.empty" "$T/f.on" PROJECT_CONVERSATION_ENABLED true'
expect_true "absent → true is the one transition" 'flag_transition "$T/f.absent" "$T/f.on" PROJECT_CONVERSATION_ENABLED true'
printf 'NODE_ENV=development\nCONVERSATION_ENABLED=true\nPROJECT_CONVERSATION_ENABLED=true\n' >"$T/f.on.other"
expect_false "another flag changing too is refused" 'flag_transition "$T/f.empty" "$T/f.on.other" PROJECT_CONVERSATION_ENABLED true'
printf 'NODE_ENV=production\nCONVERSATION_ENABLED=true\nPROJECT_CONVERSATION_ENABLED=1\n' >"$T/f.on1"
expect_false "a different value is refused" 'flag_transition "$T/f.empty" "$T/f.on1" PROJECT_CONVERSATION_ENABLED true'
expect_false "no change at all is refused" 'flag_transition "$T/f.empty" "$T/f.empty" PROJECT_CONVERSATION_ENABLED true'

# ── logs: an informational line is not a refusal ──
cat >"$T/app.log" <<'LOG'
app-1  | 2026-11-12T17:10:00.000Z {"level":30,"msg":"[server] old boot"}
app-1  | 2026-11-12T17:16:48.041Z {"level":30,"msg":"[projects] writer lock held"}
app-1  | 2026-11-12T17:16:48.100Z {"level":30,"msg":"[server] project conversation ENABLED (D1)"}
LOG
since=$(log_since "$T/app.log" 2026-11-12T17:16:00Z)
expect_eq "log_since drops the old boot" "$(printf '%s\n' "$since" | wc -l | tr -d ' ')" 2
expect_eq "the positive lock line is found literally" "$(count_fixed "$since" '[projects] writer lock held')" 1
expect_eq "no refusal in it" "$(count_fixed "$since" 'project-writer-unavailable')" 0
expect_eq "count_fixed treats brackets literally (not a regex class)" "$(count_fixed "$since" '[x]')" 0
cat >"$T/boundary.log" <<'LOG'
app-1  | 2026-11-12T17:16:00.000000000Z {"msg":"[projects] project-writer-unavailable"}
app-1  | 2026-11-12T17:16:00.500000000Z {"msg":"[server] listening"}
LOG
expect_eq "a line in the restart's own second is kept (fraction vs Z)" "$(log_since "$T/boundary.log" 2026-11-12T17:16:00Z | grep -c writer-unavailable)" 1
printf 'app-1  | {"msg":"no timestamps here"}\n' >"$T/nots.log"
expect_false "a log without --timestamps fails (rc 1), never an empty pass" 'log_since "$T/nots.log" 2026-11-12T17:16:00Z >/dev/null'
for badt in "" "2026-11-12T14:16:00-03:00" "2026-11-12T17:16Z" "17:16:00Z" "2026-11-12 17:16:00Z"; do
	log_since "$T/app.log" "$badt" >/dev/null; rc=$?
	expect_eq "a malformed time [$badt] is rc 2, never 'every line'" "$rc" 2
done
expect_eq "a fractional UTC time is accepted" "$(log_since "$T/app.log" 2026-11-12T17:16:00.250Z | wc -l | tr -d ' ')" 2
# Only the AWK program matters (bash's =~ is ERE and fine): from `awk -v t=` to its END.
expect_true "the awk program has no {n} repetition (old mawk reads it literally)" '! sed -n "/awk -v t=/,/END {/p" "$HERE/../lib/checks.sh" | grep -E "\[0-9\]\{[0-9]+\}" >/dev/null' 

# ── kernel lock table: device AND inode ──
touch "$T/.writer.lock"
# The fixtures take the device from stat's %D (hex major/minor), NOT from the formula under test.
read -r hexdev ino < <(stat -c '%D %i' "$T/.writer.lock")
dev=$(printf '%02x:%02x' "$((16#$hexdev >> 8))" "$((16#$hexdev & 0xff))")
printf '1: FLOCK  ADVISORY  WRITE 4242 %s:%s 0 EOF\n2: POSIX  ADVISORY  WRITE 1 %s:999 0 EOF\n' "$dev" "$ino" "$dev" >"$T/locks.held"
expect_eq "FLOCK on this device+inode ⇒ held" "$(flock_held "$T/.writer.lock" "$T/locks.held")" held
printf '1: POSIX  ADVISORY  WRITE 4242 %s:%s 0 EOF\n2: FLOCK  ADVISORY  WRITE 7 %s:%s1 0 EOF\n' "$dev" "$ino" "$dev" "$ino" >"$T/locks.not"
expect_eq "POSIX lock, or another inode with the same prefix ⇒ not-held" "$(flock_held "$T/.writer.lock" "$T/locks.not")" not-held
printf '1: FLOCK  ADVISORY  WRITE 4242 fe:ff:%s 0 EOF\n' "$ino" >"$T/locks.otherdev"
expect_eq "same inode number on ANOTHER device ⇒ not-held" "$(flock_held "$T/.writer.lock" "$T/locks.otherdev")" not-held
printf '1: FLOCK  ADVISORY  WRITE 99 %s:%s 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 100 %s:%s 0 EOF\n' "$dev" "$((ino + 1))" "$dev" "$ino" >"$T/locks.waiter"
expect_eq "only a blocked waiter (->) on it ⇒ not-held" "$(flock_held "$T/.writer.lock" "$T/locks.waiter")" not-held
expect_eq "missing lock file ⇒ no-file" "$(flock_held "$T/nope" "$T/locks.held")" no-file
# Independent of every formula above: a REAL flock, read back from the REAL /proc/locks.
if command -v flock >/dev/null; then
	# -o: the lock's fd is closed in the child, so ONLY the flock process holds it (as the backend's
	# helper does); otherwise `sleep` inherits it and keeps the lock after flock is killed.
	flock -n -o "$T/.writer.lock" sleep 30 &
	holder=$!
	for _ in 1 2 3 4 5 6 7 8 9 10; do grep -q FLOCK /proc/locks && [ "$(flock_held "$T/.writer.lock")" = held ] && break; sleep 0.1; done
	expect_eq "a real flock on the file ⇒ held (kernel table)" "$(flock_held "$T/.writer.lock")" held
	pkill -P "$holder" sleep 2>/dev/null; kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
	expect_eq "after its holder exits ⇒ not-held" "$(flock_held "$T/.writer.lock")" not-held
else
	bad "flock(1) missing: the real-lock test could not run"
fi

# ── kit tree: clean, ignored files included, no conf by name ──
if command -v git >/dev/null; then
	R="$T/clone"; mkdir -p "$R/ops/kit/bin" "$R/app"
	git -C "$R" init -q
	printf 'echo step\n' >"$R/ops/kit/bin/01-preflight"; printf 'KEY=<value>\n' >"$R/ops/kit/host.conf.example"
	printf 'host.conf\n' >"$R/ops/kit/.gitignore"; printf 'x\n' >"$R/app/main.ts"
	git -C "$R" add -A && git -C "$R" -c user.name=t -c user.email=t@example.com commit -qm init
	expect_true "a committed kit with only its template is clean" 'kit_tree_clean "$R" ops/kit >/dev/null'
	printf 'y\n' >"$R/app/main.ts"; printf 'n\n' >"$R/app/untracked"
	expect_true "changes outside the kit do not count" 'kit_tree_clean "$R" ops/kit >/dev/null'
	printf 'K=v\n' >"$R/ops/kit/host.conf"
	out=$(kit_tree_clean "$R" ops/kit); rc=$?
	expect_eq "an IGNORED host.conf fails (a .gitignore cannot hide it)" "$rc" 1
	expect_true "it is named, by path, as host configuration" '[[ "$out" == *"host configuration by name: host.conf"* && "$out" == *"not clean: !! ops/kit/host.conf"* ]]'
	expect_false "the conf's contents are never printed" '[[ "$out" == *K=v* ]]'
	rm "$R/ops/kit/host.conf"
	for name in releases/r13.conf host.conf.bak r13.conf~ .env KEEP_ROLLBACK_TAGS; do
		mkdir -p "$(dirname "$R/ops/kit/$name")"; printf 'x\n' >"$R/ops/kit/$name"
		expect_false "[$name] in the kit fails" 'kit_tree_clean "$R" ops/kit >/dev/null'
		# Committed, git status is clean: only the rule by name can catch it.
		git -C "$R" add -f "ops/kit/$name" && git -C "$R" -c user.name=t -c user.email=t@example.com commit -qm "add $name"
		out=$(kit_tree_clean "$R" ops/kit); rc=$?
		expect_eq "[$name] COMMITTED to the kit fails" "$rc" 1
		expect_true "[$name] committed is named as host configuration, not as a dirty tree" '[[ "$out" == *"host configuration by name: $name"* && "$out" != *"not clean:"* ]]'
		git -C "$R" rm -q "ops/kit/$name" && git -C "$R" -c user.name=t -c user.email=t@example.com commit -qm "rm $name"
	done
	ln -s /etc/kit/host.conf "$R/ops/kit/host.conf"
	expect_true "a SYMLINK named host.conf is caught by name" '[[ "$(kit_tree_clean "$R" ops/kit)" == *"host configuration by name: host.conf"* ]]'
	rm "$R/ops/kit/host.conf"
	printf 'x\n' >"$R/ops/kit/notes.txt"
	expect_false "an untracked file fails" 'kit_tree_clean "$R" ops/kit >/dev/null'
	rm "$R/ops/kit/notes.txt"; printf 'echo changed\n' >"$R/ops/kit/bin/01-preflight"
	expect_false "a modified tracked file fails" 'kit_tree_clean "$R" ops/kit >/dev/null'
	git -C "$R" checkout -q -- ops/kit; rm "$R/ops/kit/bin/01-preflight"
	expect_false "a deleted tracked file fails" 'kit_tree_clean "$R" ops/kit >/dev/null'
	git -C "$R" checkout -q -- ops/kit
	mkdir -p "$R/ops/kit/releases"; printf 'K=v\n' >"$R/ops/kit/releases/r13.conf"
	git -C "$R" add -f ops/kit/releases/r13.conf && git -C "$R" -c user.name=t -c user.email=t@example.com commit -qm oops
	expect_false "a conf COMMITTED to the kit fails by name (status alone is clean)" 'kit_tree_clean "$R" ops/kit >/dev/null'
	git -C "$R" rm -q ops/kit/releases/r13.conf && git -C "$R" -c user.name=t -c user.email=t@example.com commit -qm fix
	expect_true "clean again after removing it" 'kit_tree_clean "$R" ops/kit >/dev/null'
	kit_tree_clean "$T/nope" ops/kit >/dev/null; expect_eq "a missing clone is rc 2, never clean" "$?" 2
	mkdir -p "$T/notgit/ops/kit"
	kit_tree_clean "$T/notgit" ops/kit >/dev/null 2>&1; expect_eq "a directory that is not a git clone is rc 2" "$?" 2
else
	bad "git missing: the kit tree tests could not run"
fi

# ── docker: the --rm removal race ──
mkdir "$T/bin"; cat >"$T/bin/docker" <<'STUB'
#!/bin/bash
# stub: `ps -aq --filter ancestor=…` answers a container id while $STATE/n > 0, decrementing it.
n=$(cat "$STATE/n"); if [ "$n" -gt 0 ]; then echo c71539d1d683; echo $((n - 1)) >"$STATE/n"; fi
STUB
chmod +x "$T/bin/docker"
export STATE="$T"
echo 2 >"$T/n"
expect_true "waits out a container still being removed" 'PATH="$T/bin:$PATH" wait_image_unused st-backup-tool:x 5'
echo 99 >"$T/n"
expect_false "gives up (rc 1) if something keeps using it" 'PATH="$T/bin:$PATH" wait_image_unused st-backup-tool:x 2'
mkdir "$T/bad"; printf '#!/bin/bash\necho "Cannot connect to the Docker daemon" >&2; exit 1\n' >"$T/bad/docker"; chmod +x "$T/bad/docker"
PATH="$T/bad:$PATH" wait_image_unused st-backup-tool:x 2; expect_eq "an unreachable daemon is rc 2, not 'unused'" "$?" 2

# ── manager_rollback_gate (8B, RB0): refuses unless every Manager is down and none of it runs ──
G="$T/gate"; mkdir "$G"
printf 'end\t0\n' >"$G/none"; printf '0\n' >"$G/zero"; printf '1\n' >"$G/one"
printf 'manager-a\tstopped\nend\t1\n' >"$G/stopped"
printf 'manager-a\tterminated\nend\t1\n' >"$G/terminated"
printf 'manager-a\trunning\nend\t1\n' >"$G/running"
printf 'manager-a\tstopped\nmanager-b\tfailed\nend\t2\n' >"$G/failed"
expect_true "no Manager and 0 running ⇒ goes on" 'manager_rollback_gate "$G/none" "$G/zero" >/dev/null'
expect_true "a stopped Manager, 0 running ⇒ goes on" 'manager_rollback_gate "$G/stopped" "$G/zero" >/dev/null'
expect_true "a terminated (soft-deleted) Manager, 0 running ⇒ goes on" 'manager_rollback_gate "$G/terminated" "$G/zero" >/dev/null'
expect_eq "nothing printed when it goes on" "$(manager_rollback_gate "$G/stopped" "$G/zero")" ""
out=$(manager_rollback_gate "$G/running" "$G/zero"); rc=$?
expect_eq "its session running ⇒ refused" "$rc" 1
expect_true "…naming the Manager and the status" '[[ "$out" == *"Manager [manager-a]: its session is [running], not stopped"* ]]'
expect_false "a session in any other status (failed) ⇒ refused" 'manager_rollback_gate "$G/failed" "$G/zero" >/dev/null'
out=$(manager_rollback_gate "$G/stopped" "$G/one"); rc=$?
expect_eq "a message of it running ⇒ refused" "$rc" 1
expect_true "…saying how many" '[[ "$out" == *"1 message(s) of a Manager still running"* ]]'
# A read that failed is a refusal, never a zero.
: >"$G/empty"
printf 'manager-a\tstopped\n' >"$G/noend"
printf 'end\t0\n' >"$G/lies"; printf 'manager-a\trunning\n' >>"$G/lies"
printf 'manager-a\tstopped\nend\t2\n' >"$G/count"
printf 'manager-a\tstopped\nend\t01\n' >"$G/octal"
printf 'end\t0\n\n' >"$G/blank"
expect_false "an EMPTY Managers' read (the query failed) ⇒ refused, not 'no Manager'" 'manager_rollback_gate "$G/empty" "$G/zero" >/dev/null'
expect_false "a Managers' read without its end line (cut short) ⇒ refused" 'manager_rollback_gate "$G/noend" "$G/zero" >/dev/null'
expect_false "an end line that is not the last ⇒ refused" 'manager_rollback_gate "$G/lies" "$G/zero" >/dev/null'
expect_false "an end count that disagrees with the lines ⇒ refused" 'manager_rollback_gate "$G/count" "$G/zero" >/dev/null'
expect_false "an end count that is not plain decimal ⇒ refused" 'manager_rollback_gate "$G/octal" "$G/zero" >/dev/null'
expect_false "a trailing blank line ⇒ refused" 'manager_rollback_gate "$G/blank" "$G/zero" >/dev/null'
expect_false "a missing Managers' read ⇒ refused" 'manager_rollback_gate "$G/nope" "$G/zero" >/dev/null'
printf '\n' >"$G/blankcount"; printf 'x\n' >"$G/word"; printf '0\n0\n' >"$G/two"
for f in empty blankcount word two nope; do
	expect_false "a running count read [$f] ⇒ refused" 'manager_rollback_gate "$G/none" "$G/$f" >/dev/null'
done
out=$(manager_rollback_gate "$G/running" "$G/one")
expect_eq "every reason is printed, one line each" "$(printf '%s\n' "$out" | grep -c '^  refused: ')" 2

echo "checks.test.sh: $pass passed, $failed failed"
[ "$failed" = 0 ]
