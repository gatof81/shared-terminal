#!/bin/bash
# ops/st-ops/test/run.sh — tests for st-ops, no root, no Docker, no network. `bash ops/st-ops/test/run.sh`
# Real git repositories and a fake kit (a git repo whose scripts print `RESULT … rc=`; its message-info.sh and
# owner-approval.sh answer from fixtures); GitHub and logger are stubbed.
# SC2015: `check && ok || ko` is the idiom here (ok never fails). SC2016: the fake kit's bodies are literal.
# SC2317: the stubs are called by the sourced library.
# shellcheck disable=SC2015,SC2016,SC2317
set -uo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
ok() { pass=$((pass + 1)); }
ko() { fail=$((fail + 1)); echo "FAIL: $*"; }
expect_rc() { # $1 = expected rc, $2 = label, rest = command
	local want=$1 label=$2 got
	shift 2
	"$@" >"$T/out" 2>&1
	got=$?
	[[ $got == "$want" ]] && ok || ko "$label (rc $got, want $want): $(head -c 400 "$T/out")"
}
expect_out() { grep -qE -- "$1" "$T/out" && ok || ko "$2: output lacks /$1/: $(head -c 400 "$T/out")"; }
expect_no() { grep -qE -- "$1" "$T/out" && ko "$2: output has /$1/" || ok; }
expect_line() { grep -qxF -- "$1" "$T/out" && ok || ko "$2: output lacks the line [$1]: $(head -c 400 "$T/out")"; }

# ── Keys (the operator identities' SSH keys) ──
for k in other qa ops2 arq ro roag; do ssh-keygen -q -t ed25519 -N '' -C "$k" -f "$T/$k"; done
fp() { ssh-keygen -lf "$T/$1.pub" | awk '{print $2}'; }
fp_qa=$(fp qa) fp_ops2=$(fp ops2)

# ── Dispatcher ──
mkdir -p "$T/fakebin"
cat >"$T/fakebin/sudo" <<'EOF'
#!/bin/bash
printf 'ARGV:'; printf ' [%s]' "$@"; echo
EOF
chmod +x "$T/fakebin/sudo"
echo "publickey $(cut -d' ' -f1,2 "$T/qa.pub")" >"$T/auth"
disp() { SSH_USER_AUTH="$T/auth" SSH_ORIGINAL_COMMAND="$1" PATH="$T/fakebin:$PATH" bash "$here/bin/st-ops-dispatch"; }
expect_rc 0 "dispatch status" disp "status"
[[ $(cat "$T/out") == "ARGV: [-n] [/usr/local/lib/st-ops/st-ops-root] [$fp_qa] [status]" ]] && ok || ko "dispatch passes fingerprint + words: $(cat "$T/out")"
expect_rc 0 "dispatch empty command = help" disp ""
for bad in 'status; id' 'status $(id)' 'status `id`' 'result |cat' 'step a b c d' "status 'x'" 'status >/tmp/x' 'step x ../../root' "$(printf 'x%.0s' {1..201})"; do
	expect_rc 2 "dispatch refuses: ${bad:0:30}" disp "$bad"
done
SSH_ORIGINAL_COMMAND=status PATH="$T/fakebin:$PATH" bash "$here/bin/st-ops-dispatch" >"$T/out" 2>&1
[[ $? == 2 ]] && ok || ko "dispatch without SSH_USER_AUTH must refuse"

# systemd-run records its argv; $T/sdrun-fail makes it fail.
cat >"$T/fakebin/systemd-run" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/systemd-run.log"
[[ ! -e $T/sdrun-fail ]]
EOF
chmod +x "$T/fakebin/systemd-run"

# ── Upstream repo (stands in for GitHub) ──
up="$T/upstream"
git init -q -b main "$up"
gc() { git -C "$up" -c user.name=t -c user.email=t@t commit -q --allow-empty "$@"; }
gc -m base; base=$(git -C "$up" rev-parse HEAD)
gc -m two; two=$(git -C "$up" rev-parse HEAD)
git -C "$up" checkout -q -b side
gc -m side; side=$(git -C "$up" rev-parse HEAD)
git -C "$up" checkout -q main
git -C "$up" -c user.name=t -c user.email=t@t merge -q --no-ff side -m merge
gc -m $'three \e[31mred\a'; three=$(git -C "$up" rev-parse HEAD)

# ── Fake kit: every script logs its argv and prints RESULT; $T/fail-<n> makes step <n> fail ──
# The kit is ops/kit of root's clone (st-ops.conf KIT_CLONE). Here the clone is the upstream repo itself, so a kit
# commit is on main's first parent (propose requires it); its host data lives outside, in ST_OPS_KIT_ETC.
export ST_OPS_ETC="$T/etc" ST_OPS_STATE="$T/state" ST_OPS_LIB="$here/lib" ST_OPS_KIT_ETC="$T/kit-etc" ST_OPS_LOG_BASE="$T/root"
KITDIR=$up/ops/kit   # the library derives its ST_OPS_KIT from KIT_CLONE
mkdir -p "$ST_OPS_ETC" "$ST_OPS_STATE" "$KITDIR/bin" "$ST_OPS_KIT_ETC" "$ST_OPS_LOG_BASE"
ln -s "$here/../lib/checks.sh" "$T/checks.sh"
kit_script() { # $1 = file, $2 = body before the RESULT line
	cat >"$KITDIR/bin/$1" <<EOF
#!/bin/bash
T=$T
n=$1
echo "\$n \$*" >>"\$T/kit.log"
echo "\$n ST_KIT_ETC=\${ST_KIT_ETC-unset}" >>"\$T/kit-etc.log"
$2
if [[ -e \$T/busy-\${n%%-*} ]]; then rm "\$T/busy-\${n%%-*}"; echo "RESULT \${n%.sh} BUSY rc=3"; exit 3; fi
if [[ -e \$T/fail-\${n%%-*} ]]; then echo "RESULT \${n%.sh} FAIL rc=1"; exit 1; fi
if [[ -e \$T/noresult-\${n%%-*} ]]; then echo "something went wrong"; exit 0; fi
echo "RESULT \${n%.sh} OK rc=0"
EOF
	chmod +x "$KITDIR/bin/$1"
}
kit_script 01-preflight.sh '
[[ $1 == --release-file && $2 == /* ]] || { echo "RESULT 01-preflight USAGE rc=2"; exit 2; }
t=$(grep -E "^TARGET=" "$2" | cut -d= -f2); r=$(grep -E "^RELEASE=" "$2" | cut -d= -f2)
# What the real 01 checks of --release-file: name r<RELEASE>.conf, file and dir ours, not g/o-writable, no symlink.
[[ ${2##*/} == "r$r.conf" && ! -L $2 && ! -L ${2%/*} && $(stat -c %u "$2") == $(id -u) && $(stat -c %u "${2%/*}") == $(id -u) &&
	$(( 0$(stat -c %a "$2") & 022 )) == 0 && $(( 0$(stat -c %a "${2%/*}") & 022 )) == 0 ]] || { echo "RESULT 01-preflight USAGE rc=2"; exit 2; }
[[ -e $T/badrel ]] && r=99
log=$T/root/st-deploy-r$r-${t:0:7}-$(date -u +%Y%m%dT%H%M%SZ)
[[ -e $T/badlog ]] && log=$T/elsewhere
mkdir -p "$log"; cp "$2" "$log/release.conf"
printf "KIT_HEAD=%s\nRELEASE_CONF_SHA256=%s\nHOST_CONF_SHA256=x\n" "$(git rev-parse HEAD)" "$([[ -e $T/badsum ]] && echo 0 || sha256sum <"$2" | cut -d" " -f1)" >"$log/run.conf"
echo "LOG=$log"'
detached='
if [[ $1 == --detach ]]; then
	if [[ -f $2/${n%.sh}.result ]]; then
		grep -qx RESULT=BUSY "$2/${n%.sh}.result" || { echo "RESULT ${n%.sh} USAGE rc=2"; exit 2; }
		mv "$2/${n%.sh}.result" "$2/${n%.sh}.result.busy-$(date -u +%s%N)"
	fi
	r=OK rc=0; [[ -e $T/fail-${n%%-*} ]] && r=FAIL rc=1
	[[ -e $T/busy-${n%%-*} ]] && { rm "$T/busy-${n%%-*}"; r=BUSY rc=3; }
	printf "STEP=%s\nRESULT=%s\nRC=%s\nFINISHED=now\nLAST=x\n" "${n%.sh}" "$r" "$rc" >"$2/${n%.sh}.result"
	echo "RESULT ${n%.sh} OK rc=0"; exit 0
fi'
kit_script 02-backup.sh ''
kit_script 02b-offhost.sh "$detached"
kit_script 03-rollback-proof.sh ''
kit_script 04-deploy.sh "$detached"
# $T/v05.sh, if present, is what 05 prints before its RESULT line: it may call the real chk (ops/lib/checks.sh).
kit_script 05-verify.sh '[[ -f $T/v05.sh ]] && { source "$T/checks.sh"; FAIL=0; source "$T/v05.sh"; }'
kit_script 06-acp-acceptance.sh ''
kit_script 07-mint-ui-token.sh 'touch "$T/07-ran"'
# rollback.sh: $T/rb-noresult makes it end without a RESULT line. Without --check it restarts the app (its
# rollback-started.txt in the LOG) unless $T/rb-nomove says a gate refused first (or it answers BUSY).
kit_script rollback.sh '[[ -e $T/rb-noresult ]] && { echo "gates: something"; exit 0; }
[[ $1 == --auto ]] && shift
if [[ $1 == --check ]]; then echo "  --check: every gate passed; nothing moved"
elif [[ ! -e $T/rb-nomove && ! -e $T/busy-rollback.sh ]]; then date -u >"$1/rollback-started.txt"; echo "  rolled back"; fi'
# $T/rt-evidence: what restore-test prints as its evidence line (the previous image on the migrated copy).
kit_script restore-test.sh 'echo "  restored and migrated twice"; [[ -f $T/rt-evidence ]] && cat "$T/rt-evidence"'
kit_script session-image.sh 'echo "  built by its gated script"'
kit_script lab.sh 'echo "  lab $1 $2"'
# cleanup.sh plan prints a list and PLAN=<$T/plan-id, else 0123456789ab>; apply prints the control.
kit_script cleanup.sh 'if [[ $1 == plan ]]; then echo "  image st-backup-tool:x 10"; echo "TOTAL_BYTES=10"; echo "PLAN=$(cat "$T/plan-id" 2>/dev/null || echo 0123456789ab)"
else echo "  sessions ⊆ folders: ok"; fi'
# message-info.sh answers from $T/msg/<id> (its stdout) and $T/msg/<id>.rc; no file = not found.
cat >"$KITDIR/bin/message-info.sh" <<EOF
#!/bin/bash
echo "message-info.sh \$*" >>"$T/kit.log"
[[ -f $T/msg/\$1 ]] || { echo "RESULT message-info FAIL rc=1"; exit 1; }
cat "$T/msg/\$1"; exit "\$(cat "$T/msg/\$1.rc" 2>/dev/null || echo 0)"
EOF
mkdir -p "$T/msg"
# owner-approval.sh answers from $T/appr/<id> the same way.
cat >"$KITDIR/bin/owner-approval.sh" <<EOF
#!/bin/bash
echo "owner-approval.sh \$*" >>"$T/kit.log"
[[ -f $T/appr/\$1 ]] || { echo "RESULT owner-approval FAIL rc=1"; exit 1; }
# \$T/appr/<id>.code: what the owner's message says after "OK": another code is not approved, as in the real SELECT.
if [[ -f $T/appr/\$1.code && \$(cat "$T/appr/\$1.code") != "\$3" ]]; then
	sed -e 's/^APPROVES_CODE=yes\$/APPROVES_CODE=no/' -e '\$d' "$T/appr/\$1"; echo "RESULT owner-approval FAIL rc=1"; exit 1
fi
cat "$T/appr/\$1"; exit "\$(cat "$T/appr/\$1.rc" 2>/dev/null || echo 0)"
EOF
mkdir -p "$T/appr"
# $1 = id, $2 = FROM, $3 = TO, $4 = KIND, $5 = APPROVES_CODE, $6 = CREATED_EPOCH
appr() {
	printf 'MESSAGE_ID=%s\nFROM=%s\nTO=%s\nKIND=%s\nAGENT_EXISTS=yes\nOWNER_IS_TOKEN_OWNER=yes\nAPPROVES_CODE=%s\nCREATED_EPOCH=%s\nRESULT owner-approval OK rc=0\n' "$@" >"$T/appr/$1"
	rm -f "$T/appr/$1.rc"
}
msg() { # $1 = id, $2 = TO, $3 = STATE, $4 = AGENT_EXISTS, $5 = OWNER_IS_TOKEN_OWNER
	printf 'MESSAGE_ID=%s\nTO=%s\nFROM=architect\nKIND=request\nSTATE=%s\nAGENT_EXISTS=%s\nOWNER_IS_TOKEN_OWNER=%s\nOPEN=yes\nRESULT message-info OK rc=0\n' "$@" >"$T/msg/$1"
	rm -f "$T/msg/$1.rc"
}
# propose reads the data with the kit's own parser and rules: the real lib/conf.sh, committed with the fake kit.
mkdir -p "$KITDIR/lib" && cp "$here/../kit/lib/conf.sh" "$KITDIR/lib/conf.sh"
git -C "$up" add -A && git -C "$up" -c user.name=t -c user.email=t@t commit -q -m kit
kit_move() { git -C "$KITDIR" -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved; }

# ── Config ──
printf 'qa %s qa\nops2 %s\narq-ops %s arq\nro %s read\nro-ag %s roag read\n' "$fp_qa" "$fp_ops2" "$(fp arq)" "$(fp ro)" "$(fp roag)" >"$ST_OPS_ETC/identities"
conf() { # $1 = WRITE_VERBS, $2 = its key name (SIGNED_VERBS before the chat approval)
	cat >"$ST_OPS_ETC/st-ops.conf" <<EOF
REPO_URL=https://github.com/example/shared-terminal.git
REQUIRED_WORKFLOW=.github/workflows/ci.yml
REQUIRED_CHECKS="Backend (tsc + vitest)|Frontend (tsc + vite build)"
REQUEST_TTL=7200
APPROVAL_TTL=21600
COMPOSE_PROJECT=shared-terminal
KIT_CLONE=$up
${2:-WRITE_VERBS}=$1
${CONF_EXTRA:-}
EOF
}
conf on

# CI fixture: the push run of ci.yml on main for the SHA (suite 500) and its check-runs; a spoof from another suite.
# $4/$5: Session Image's run and its gate (suite 600), default success.
ci_fixture() { # $1 = run conclusion, $2 = backend check conclusion, $3 = spoof yes|no, $4 = image run, $5 = image gate
	cat >"$T/runs.json" <<EOF
{"workflow_runs":[
 {"id":10,"run_attempt":1,"path":".github/workflows/ci.yml","event":"push","head_branch":"main","head_sha":"@SHA@","status":"completed","conclusion":"$1","check_suite_id":500},
 {"id":12,"run_attempt":1,"path":".github/workflows/session-image.yml","event":"push","head_branch":"main","head_sha":"@SHA@","status":"completed","conclusion":"${4:-success}","check_suite_id":600},
 {"id":11,"run_attempt":1,"path":".github/workflows/evil.yml","event":"push","head_branch":"main","head_sha":"@SHA@","status":"completed","conclusion":"success","check_suite_id":999}
]}
EOF
	local spoof=""
	[[ ${3:-no} == yes ]] && spoof=',
 {"id":9,"name":"Backend (tsc + vitest)","head_sha":"@SHA@","status":"completed","conclusion":"success","started_at":"2026-11-19T12:00:00Z","app":{"slug":"github-actions"},"check_suite":{"id":999}}'
	cat >"$T/checks.json" <<EOF
{"check_runs":[
 {"id":2,"name":"Backend (tsc + vitest)","head_sha":"@SHA@","status":"completed","conclusion":"$2","started_at":"2026-11-19T11:00:00Z","app":{"slug":"github-actions"},"check_suite":{"id":500}},
 {"id":3,"name":"Frontend (tsc + vite build)","head_sha":"@SHA@","status":"completed","conclusion":"success","started_at":"2026-11-19T11:00:00Z","app":{"slug":"github-actions"},"check_suite":{"id":500}},
 {"id":4,"name":"Session image gate","head_sha":"@SHA@","status":"completed","conclusion":"${5:-success}","started_at":"2026-11-19T11:00:00Z","app":{"slug":"github-actions"},"check_suite":{"id":${IMG_SUITE:-600}}}$spoof
]}
EOF
}
ci_fixture success success

# One verb as the root side runs it (the same `set -euo pipefail` as st-ops-root), in a subshell: die() exits.
# $1 = identity key name, rest = verb + words; stdin passes through.
st() {
	local who=$1
	shift
	(
		set -euo pipefail
		# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
		source "$here/lib/st-ops-lib.sh"
		logger() { echo "$*" >>"$T/audit.log"; }
		mirror_fetch() {
			[[ -d $ST_OPS_STATE/mirror.git ]] || git init -q --bare "$ST_OPS_STATE/mirror.git"
			git -C "$ST_OPS_STATE/mirror.git" fetch -q --no-tags "$up" '+refs/heads/main:refs/heads/main'
		}
		# $T/ci-red-<sha>: no push run of the workflow for that commit (CI not green on it alone).
		fetch_workflow_runs() { if [[ -e $T/ci-red-$1 ]]; then echo '{"workflow_runs":[]}'; else sed "s/@SHA@/$1/g" "$T/runs.json"; fi; }
		fetch_check_runs() { sed "s/@SHA@/$1/g" "$T/checks.json"; }
		# A clock one second ahead per call: request ids (second resolution) never collide here.
		tick=$(($(cat "$T/tick" 2>/dev/null || echo 0) + 1)); echo "$tick" >"$T/tick"
		now_epoch() { if [[ -f $T/now ]]; then cat "$T/now"; else echo $(($(date -u +%s) + tick)); fi; }
		# The chain's unit: a fake systemd-run records it (the tests then run `chain` as the unit would).
		# shellcheck disable=SC2030 # this subshell's own PATH
		PATH="$T/fakebin:$PATH"
		CHAIN_POLL=1 CHAIN_WAIT=1
		# Per-section overrides (release-data's fixture paths).
		# shellcheck source=/dev/null
		[[ -f $T/st-extra.sh ]] && source "$T/st-extra.sh"
		st_ops_main "$(fp "$who")" "$@"
	)
}
DIST=/root/st-deploy-r12-0123abc-20261118T101010Z/new-image-dist-all.txt
# A complete release (every key RELEASE_SCHEMA requires, the runtimes 06 needs): propose refuses anything less.
H64=$(printf 'e%.0s' {1..64})
release() {
	printf '# r7\n\nKIT_CONF_VERSION=1\nRELEASE=7\nFROM=%s\nTARGET=%s\nFROM_IMAGE=sha256:%s\nNEW_IMAGE=must-differ\n' "$1" "$2" "$H64"
	printf 'P_DIST_FILE=%s\nP_DIST_LINES=10\nP_DIST_SHA256=%s\nLEDGER_VERSION=60\nMIGRATION=none\n' "${3:-$DIST}" "$H64"
	printf 'PAGES_TEXT=plain value\nACP_RUNTIME=claude-acp-0.108.0\nACP_RUNTIME=st-test-agent\nACP_DEFAULT_RUNTIME=claude-acp-0.108.0\n'
	printf 'PINS_EXCEPTIONS_SHA256=%s\nPINS_GATE=GO\nPINS_PROTECTION=enabled\nPINS_EXCEPTED=0\nPINS_STALE=none\n' "$H64"
}
propose() { release "$@" | st qa propose; }
new_id() { grep -oE '^id: .*' "$T/out" | sed 's/^id: //'; }
created_of() { st qa request-text "$1" | sed -n 's/^created-epoch: //p'; }
code_of() { st qa request-text "$1" | sed -n 's/^approval-code: //p'; }
# The owner's "OK <code>" to qa, a fresh message id each time, written just after the request.
next_msg=5000
approve() {
	next_msg=$((next_msg + 1))
	appr "$next_msg" owner qa request yes "$(($(created_of "$1") + 30))"
	st qa approve "$1" "$next_msg"
}
cancel_active() { local d; for d in "$ST_OPS_STATE"/requests/*/; do st qa cancel "$(basename "$d")" >/dev/null 2>&1; done; }

# ── Identity, verbs, words ──
expect_rc 2 "unknown key is denied" st other status
expect_out "ERROR denied" "unknown key"
expect_rc 0 "status" st qa status
expect_out "^kit-head: [0-9a-f]{40}$" "status shows the kit commit"
expect_out "^write-verbs: on" "status shows the stage"
expect_rc 2 "unknown verb" st qa deploy-now
expect_rc 2 "invalid word" st qa result 'a/b'
expect_rc 2 "invalid verb" st qa 'Rm'
grep -q "ident=qa verb=deploy-now" "$T/audit.log" && grep -q "code=usage" "$T/audit.log" && ok || ko "audit has identity, verb and code"

# ── propose ──
expect_rc 2 "propose: target off main's first parent" propose "$base" "$side"
expect_out "ERROR provenance" "side branch refused"
expect_rc 2 "propose: target not descending from FROM" propose "$three" "$two"
expect_rc 2 "propose: unknown target" propose "$base" "$(printf 'a%.0s' {1..40})"
ci_fixture failure success
expect_rc 2 "propose: CI run failed" propose "$base" "$two"
expect_out "ERROR ci" "ci refusal"
ci_fixture success failure yes
expect_rc 2 "propose: a spoofed check from another suite does not count" propose "$base" "$two"
ci_fixture success success
expect_rc 2 "propose: no TARGET" st qa propose <<<"FROM=$base"
expect_rc 2 "propose: two TARGET lines" st qa propose < <(release "$base" "$two"; echo "TARGET=$two")
expect_rc 2 "propose: control bytes" st qa propose < <(release "$base" "$two"; printf 'X=\033[1m\n')
# The bad line comes right after the fixture's own lines.
BADLINE=$(($(release "$base" "$two" | wc -l) + 1))
expect_out "non-ASCII or control byte at line $BADLINE" "control byte line"
# A NUL makes plain grep say "binary file matches" on stderr and print nothing: the check must still see it.
expect_rc 2 "propose: a NUL byte" st qa propose < <(release "$base" "$two"; printf 'X=a\0b\n')
expect_out "non-ASCII or control byte at line $BADLINE" "NUL line"
expect_rc 2 "propose: UTF-8" st qa propose < <(release "$base" "$two"; echo 'PAGES_TEXT=Proyecto archivado · solo lectura')
expect_out "non-ASCII or control byte at line $BADLINE \(release data is ASCII\)" "non-ASCII line"
expect_rc 2 "propose: oversized" st qa propose < <(release "$base" "$two"; head -c 17000 /dev/zero | tr '\0' a)
expect_rc 2 "propose: P_DIST_FILE elsewhere" propose "$base" "$three" /etc/shadow
expect_out "ERROR data: P_DIST_FILE" "P_DIST_FILE refused"
expect_rc 2 "propose: P_DIST_FILE under a fake LOG name" propose "$base" "$three" /root/st-deploy-r1-0123abc-20261118T101010Z/../../etc/x/new-image-dist-all.txt
expect_rc 2 "propose: no P_DIST_FILE" st qa propose < <(release "$base" "$three" | grep -v P_DIST)
expect_rc 2 "propose: two P_DIST_FILE" st qa propose < <(release "$base" "$three"; echo "P_DIST_FILE=$DIST")
expect_rc 2 "propose: no RELEASE" st qa propose < <(release "$base" "$three" | grep -v RELEASE)
expect_rc 2 "propose: RELEASE 0013" st qa propose < <(release "$base" "$three" | sed 's/^RELEASE=7/RELEASE=0013/')
expect_rc 2 "propose: two RELEASE" st qa propose < <(release "$base" "$three"; echo RELEASE=8)
expect_rc 2 "propose: two FROM" st qa propose < <(release "$base" "$three"; echo "FROM=$base")
# The whole data, read by the kit's parser at kit-head (RELEASE_SCHEMA and release_rules, #1742): what 01 would
# refuse in the data alone is refused here, naming the key.
expect_rc 2 "propose: a required key missing" st qa propose < <(release "$base" "$three" | grep -v '^P_DIST_SHA256=')
expect_line "ERROR data: P_DIST_SHA256 missing" "propose names the missing key"
expect_rc 2 "propose: no MIGRATION" st qa propose < <(release "$base" "$three" | grep -v '^MIGRATION=')
expect_line "ERROR data: MIGRATION missing" "propose names MIGRATION"
expect_rc 2 "propose: an unknown key" st qa propose < <(release "$base" "$three"; echo IMAGE_NOTE=x)
expect_out "^ERROR data: line [0-9]+: unknown key IMAGE_NOTE$" "propose names the unknown key and its line"
expect_rc 2 "propose: no runtime at all (R53, #1740)" st qa propose < <(release "$base" "$three" | grep -v '^ACP_')
expect_line "ERROR data: ACP_RUNTIME=st-test-agent missing: the release does not declare the st-test-agent runtime" "propose: no runtime"
expect_rc 2 "propose: runtimes without st-test-agent" st qa propose < <(release "$base" "$three" | grep -v '^ACP_RUNTIME=st-test-agent$')
expect_out "^ERROR data: ACP_RUNTIME=st-test-agent missing" "propose: no st-test-agent"
expect_rc 2 "propose: a default that is not declared" st qa propose < <(release "$base" "$three" | grep -v '^ACP_RUNTIME=claude-acp')
expect_line "ERROR data: ACP_DEFAULT_RUNTIME is not in ACP_RUNTIME" "propose: undeclared default"
# A kit older than release_rules (its conf.sh has no such function): propose says why instead of an empty error.
cp "$KITDIR/lib/conf.sh" "$T/conf.sh.keep"
sed -i 's/^release_rules() {/old_rules() {/' "$KITDIR/lib/conf.sh"
expect_rc 2 "propose: a kit without release_rules" propose "$base" "$three"
expect_line "ERROR data: the kit at kit-head predates release_rules: kit-update first" "propose: names the old kit"
cp "$T/conf.sh.keep" "$KITDIR/lib/conf.sh"
[[ -z $(ls "$ST_OPS_STATE/requests" 2>/dev/null) ]] && ok || ko "refused proposals leave no request"
# The kit's own commit: on main's first parent and green, like the target (7P·1).
git -C "$up" checkout -q -b kit-unmerged; kit_move
expect_rc 2 "propose: kit-head off main" propose "$base" "$three"
expect_out "^ERROR kit: the kit's commit $(git -C "$up" rev-parse HEAD) is not on main's first-parent history$" "kit off main refused"
git -C "$up" checkout -q main; git -C "$up" branch -q -D kit-unmerged
git -C "$up" checkout -q -b kit-side; kit_move; git -C "$up" checkout -q main
git -C "$up" -c user.name=t -c user.email=t@t merge -q --no-ff kit-side -m 'merge kit'
git -C "$up" checkout -q kit-side
expect_rc 2 "propose: kit-head merged into main but not on its first parent" propose "$base" "$three"
expect_out "^ERROR kit: .* is not on main's first-parent history$" "kit on a merged branch refused"
git -C "$up" checkout -q main; git -C "$up" reset -q --hard HEAD~1; git -C "$up" branch -q -D kit-side
touch "$T/ci-red-$(git -C "$up" rev-parse HEAD)"
expect_rc 2 "propose: CI not green on kit-head (green on the target)" propose "$base" "$three"
expect_out "^ERROR kit: CI is not green on the kit's commit $(git -C "$up" rev-parse HEAD): ci: no push run" "kit CI refused"
rm "$T/ci-red-$(git -C "$up" rev-parse HEAD)"
[[ -z $(ls "$ST_OPS_STATE/requests" 2>/dev/null) ]] && ok || ko "refused kit commits leave no request"
expect_rc 0 "propose OK" propose "$base" "$three"
id=$(new_id)
expect_out "^requested-by: qa$" "text: requester"
expect_out "^release: r7$" "text: release"
expect_out "^release-conf-sha256: $(release "$base" "$three" | sha256sum | cut -d' ' -f1)$" "text: data hash"
expect_out "^kit-head: $(git -C "$KITDIR" rev-parse HEAD)$" "text: kit head"
expect_out "^compare: https://github.com/example/shared-terminal/compare/$base...$three$" "text: compare"
expect_out "^  [0-9a-f]+ three \?\[31mred\?$" "text: commit subjects printable-only"
expect_out "^  ci: run 10 of .github/workflows/ci.yml: completed/success$" "text: CI run"
expect_out "^kit-ci:$" "text: the kit's CI"
[[ $(grep -cx '  ci: run 10 of .github/workflows/ci.yml: completed/success' "$T/out") == 2 ]] && ok || ko "text: CI of the target and of the kit"
expect_out "^runs-as: root \(kit" "text: runs-as"
expect_out "^approval-valid-for: 21600s$" "text: approval window"
expect_out "^approval-code: r7-${three:0:7}$" "text: approval code = release + sha7"
expect_out "^created-epoch: [0-9]+$" "text: created-epoch"
expect_out "^Owner: .*OK r7-${three:0:7}$" "propose tells what the owner writes"
expect_out "^  PAGES_TEXT=plain value$" "text: the data itself"
[[ $(stat -c %a "$ST_OPS_STATE/requests/$id/r7.conf") == 600 ]] && ok || ko "r7.conf is 0600"
[[ $(stat -c %a "$ST_OPS_STATE/requests/$id") == 700 ]] && ok || ko "request dir is 0700"
expect_rc 2 "one active request at a time" propose "$base" "$two"
expect_out "ERROR pending" "pending"

# ── Stage 1: the write verbs refuse ──
conf off
appr 900 owner qa request yes "$(($(created_of "$id") + 30))"
expect_rc 2 "stage 1: approve refused" st qa approve "$id" 900
expect_out "ERROR disabled" "disabled"
expect_rc 2 "stage 1: step refused" st qa step "$id" backup
touch "$T/busy-01"
expect_rc 3 "preflight BUSY exits 3" st qa preflight "$id"
expect_out "answered BUSY" "busy note"
expect_rc 0 "BUSY keeps the request active" st qa result "$id"
expect_out "^state: active$" "active after BUSY"
expect_out "^step preflight: NONE$" "BUSY preflight is not consumed"
expect_rc 0 "stage 1: preflight allowed (after BUSY)" st qa preflight "$id"
conf on

# ── The owner's approval (a chat message) ──
expect_out "^LOG=$T/root/st-deploy-r7-" "preflight prints the LOG"
grep -qx "01-preflight.sh --release-file $ST_OPS_STATE/requests/$id/r7.conf" "$T/kit.log" && ok || ko "01 argv: $(grep 01- "$T/kit.log")"
[[ -z $(git -C "$KITDIR" status --porcelain) ]] && ok || ko "st-ops wrote into the kit"
expect_out "^RESULT 01-preflight OK rc=0$" "preflight passes the RESULT line"
grep -qx "01-preflight.sh ST_KIT_ETC=$ST_OPS_KIT_ETC" "$T/kit-etc.log" && ok || ko "01 gets the kit's data dir: $(cat "$T/kit-etc.log")"
expect_rc 2 "preflight runs once" st qa preflight "$id"
expect_rc 2 "step before approve" st qa step "$id" backup
expect_out "ERROR approval" "not approved"
c=$(created_of "$id") code=$(code_of "$id")
expect_rc 2 "approve: no message id" st qa approve "$id"
expect_rc 2 "approve: not a message id" st qa approve "$id" abc
expect_rc 2 "approve: unknown message" st qa approve "$id" 901
expect_out "ERROR approval" "unknown message"
grep -qx "owner-approval.sh 901 qa $code" "$T/kit.log" && ok || ko "owner-approval argv: $(grep owner-approval "$T/kit.log" | tail -1)"
appr 902 architect qa request yes $((c + 30))
expect_rc 2 "approve: written by an agent, not the owner" st qa approve "$id" 902
appr 902 owner arq request yes $((c + 30))
expect_rc 2 "approve: the owner's message to ANOTHER agent" st qa approve "$id" 902
appr 902 owner qa reply yes $((c + 30))
expect_rc 2 "approve: a reply" st qa approve "$id" 902
appr 902 owner qa request no $((c + 30))
expect_rc 2 "approve: the message does not say OK <code>" st qa approve "$id" 902
appr 902 owner qa request yes $((c - 600))
expect_rc 2 "approve: an OK written before the proposal" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); sed -i 's/^OWNER_IS_TOKEN_OWNER=yes/OWNER_IS_TOKEN_OWNER=no/' "$T/appr/902"
expect_rc 2 "approve: another owner's message" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); sed -i 's/^AGENT_EXISTS=yes/AGENT_EXISTS=no/' "$T/appr/902"
expect_rc 2 "approve: agent deleted" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); echo 1 >"$T/appr/902.rc"
expect_rc 2 "approve: kit rc != 0" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); echo "trailing noise" >>"$T/appr/902"
expect_rc 2 "approve: last line not RESULT" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); sed -i '2a FROM=owner' "$T/appr/902"
expect_rc 2 "approve: FROM repeated" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); sed -i 's/^MESSAGE_ID=.*/MESSAGE_ID=1/' "$T/appr/902"
expect_rc 2 "approve: answer about another message" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30)); sed -i 's/^FROM=owner/FROM=owner2/' "$T/appr/902"
expect_rc 2 "approve: FROM only prefixed by owner" st qa approve "$id" 902
appr 902 owner qa request yes x
expect_rc 2 "approve: CREATED_EPOCH not a number" st qa approve "$id" 902
appr 902 owner qa request yes $((c + 30))
expect_rc 2 "approve: identity without agent" st ops2 approve "$id" 902
expect_out "has no agent" "no agent"
expect_rc 2 "approve: the arq identity cannot use qa's approval" st arq approve "$id" 902
[[ ! -e $ST_OPS_STATE/requests/$id/approved ]] && ok || ko "refused approvals leave no approval"
# Clock slack: a message stamped by the backend a little before this host's request time still counts.
appr 902 owner qa request yes $((c - 60))
idA=$id
expect_rc 0 "approve OK" st qa approve "$idA" 902
expect_out "approved $idA by the owner's message 902" "approve output"
[[ $(cat "$ST_OPS_STATE/requests/$idA/approved/message") == 902 ]] && ok || ko "approval records its message"
expect_rc 2 "approval used once" approve "$idA"
expect_out "already approved" "reused"

# ── Order, one-shot, inputs as signed ──
expect_rc 2 "step out of order" st qa step "$idA" deploy
expect_out "ERROR order" "out of order"
expect_rc 2 "unknown step" st qa step "$idA" mint-ui-token
expect_rc 2 "07 by its number" st qa step "$idA" 07-mint-ui-token
expect_rc 2 "verify before deploy" st qa verify "$idA"
touch "$T/busy-02"
expect_rc 3 "backup BUSY" st qa step "$idA" backup
expect_rc 2 "offhost refused after a BUSY backup" st qa step "$idA" offhost
expect_rc 0 "backup" st qa step "$idA" backup
expect_out "^RESULT 02-backup OK rc=0$" "backup's RESULT"
grep -q "^02-backup.sh $T/root/st-deploy-r7-" "$T/kit.log" && ok || ko "backup gets the LOG"
expect_rc 2 "backup runs once" st qa step "$idA" backup
touch "$T/busy-02b"
expect_rc 0 "offhost launched, then BUSY in its .result" st qa step "$idA" offhost
expect_rc 0 "result" st qa result "$idA"
expect_out "^step offhost: BUSY$" "detached BUSY"
expect_out "^state: active$" "detached BUSY keeps the request"
expect_rc 2 "rollback-proof refused after a BUSY offhost" st qa step "$idA" rollback-proof
expect_rc 0 "offhost (detached), relaunched after BUSY" st qa step "$idA" offhost
grep -q "^02b-offhost.sh --detach $T/root/" "$T/kit.log" && ok || ko "offhost gets --detach LOG"
expect_rc 0 "result of a detached step" st qa result "$idA" offhost
expect_out "^RESULT=OK$" "result shows the .result"
expect_out "^step offhost: OK$" "result: offhost OK"
# Data changed after the signature (the copy st-ops keeps).
cp "$ST_OPS_STATE/requests/$idA/r7.conf" "$T/keep"
echo "EXTRA=1" >>"$ST_OPS_STATE/requests/$idA/r7.conf"
expect_rc 2 "data changed after signing" st qa step "$idA" rollback-proof
expect_out "ERROR data" "data"
cp "$T/keep" "$ST_OPS_STATE/requests/$idA/r7.conf"
# …and the LOG's frozen copy, which the later steps read.
log=$(cat "$ST_OPS_STATE/requests/$idA/log")
echo "EXTRA=1" >>"$log/release.conf"
expect_rc 2 "frozen data changed after signing" st qa step "$idA" rollback-proof
expect_out "ERROR data" "frozen data"
cp "$T/keep" "$log/release.conf"
kit_move
expect_rc 2 "kit moved after signing" st qa step "$idA" rollback-proof
expect_out "ERROR kit" "kit"
git -C "$KITDIR" reset -q --hard HEAD~1
[[ ! -e $ST_OPS_STATE/requests/$idA/steps/rollback-proof.started ]] && ok || ko "refused steps are not consumed"
expect_rc 0 "rollback-proof" st qa step "$idA" rollback-proof

# ── --exclude-message ──
expect_rc 2 "exclude: another agent's message" st qa step "$idA" deploy 4242
expect_out "ERROR message" "not proven"
msg 4242 arq running yes yes
expect_rc 2 "exclude: a running message to ANOTHER agent" st qa step "$idA" deploy 4242
expect_out "ERROR message" "another agent"
expect_rc 2 "exclude: identity without agent" st ops2 step "$idA" deploy 4242
expect_out "has no agent" "no agent"
expect_rc 2 "exclude: not a message id" st qa step "$idA" deploy abc
# Each of these must be refused by the real message_is_own_running.
msg 4242 qa pending yes yes
expect_rc 2 "exclude: own message, pending" st qa step "$idA" deploy 4242
msg 4242 qa running no yes
expect_rc 2 "exclude: agent deleted" st qa step "$idA" deploy 4242
msg 4242 qa running yes no
expect_rc 2 "exclude: another owner's token" st qa step "$idA" deploy 4242
msg 4242 qa running yes yes; echo 1 >"$T/msg/4242.rc"
expect_rc 2 "exclude: rc != 0" st qa step "$idA" deploy 4242
msg 4242 qa running yes yes; echo "trailing noise" >>"$T/msg/4242"
expect_rc 2 "exclude: last line not RESULT" st qa step "$idA" deploy 4242
msg 4242 qa running yes yes; sed -i '2a TO=qa' "$T/msg/4242"
expect_rc 2 "exclude: TO repeated" st qa step "$idA" deploy 4242
msg 4242 qa running yes yes; sed -i 's/^MESSAGE_ID=.*/MESSAGE_ID=1/' "$T/msg/4242"
expect_rc 2 "exclude: answer about another message" st qa step "$idA" deploy 4242
msg 4242 qa running yes yes; sed -i 's/^TO=qa/TO=qa2/' "$T/msg/4242"
expect_rc 2 "exclude: TO only prefixed by the agent" st qa step "$idA" deploy 4242
expect_out "ERROR message" "refused as message"
msg 4242 qa running yes yes
expect_rc 2 "exclude: qa's running message asked by the arq identity" st arq step "$idA" deploy 4242
msg 4242 qa running yes yes
expect_rc 2 "exclude: a step that takes none" st qa step "$idA" acceptance 4242
grep -q "^04-deploy" "$T/kit.log" && ko "deploy ran during refusals" || ok
expect_rc 0 "deploy with its own running message excluded" st qa step "$idA" deploy 4242
grep -qx "04-deploy.sh --detach $log --exclude-message 4242" "$T/kit.log" && ok || ko "deploy argv: $(grep 04- "$T/kit.log")"
grep -qx -- "--quiet --collect --unit st-ops-chain-$idA -- $here/lib/st-ops-root $fp_qa chain $idA" "$T/systemd-run.log" && ok ||
	ko "deploy starts the chain unit: $(cat "$T/systemd-run.log")"
expect_out "verify and acceptance follow on their own" "deploy announces the chain"
expect_rc 0 "result shows the queued chain" st qa result "$idA"
expect_out "^chain: queued" "chain queued"
# The chain unit did not run here (fake systemd-run): the operator's verbs still work as before.
expect_rc 2 "acceptance before verify" st qa step "$idA" acceptance
expect_out "verify has not finished OK" "verify first"
touch "$T/fail-05"
expect_rc 1 "verify FAIL" st qa verify "$idA"
rm "$T/fail-05"
expect_rc 2 "acceptance after a failed verify" st qa step "$idA" acceptance
expect_rc 0 "verify after deploy" st qa verify "$idA"
expect_out "^RESULT 05-verify OK rc=0$" "verify output"
expect_rc 0 "acceptance" st qa step "$idA" acceptance
expect_rc 0 "result after the last step" st qa result "$idA"
expect_out "^state: closed done$" "request done"
expect_rc 2 "a closed request cannot be cancelled" st qa cancel "$idA"
[[ ! -e $T/07-ran ]] && ok || ko "07 ran"
grep -q "07" <(grep -vE '^\s*#' "$here/lib/st-ops-lib.sh" | grep -E '0[0-9]-|0[0-9]b-') && ko "the lib names 07" || ok

# ── Failures close the request; exit code is the kit's ──
expect_rc 0 "propose after done" propose "$base" "$two"
id=$(new_id)
expect_rc 0 "preflight 2" st qa preflight "$id"
expect_rc 0 "approve 2" approve "$id"
touch "$T/fail-02"
expect_rc 1 "a failing step exits with the kit's code" st qa step "$id" backup
expect_out "^RESULT 02-backup FAIL rc=1$" "FAIL line"
rm "$T/fail-02"
expect_rc 2 "nothing runs after a failure" st qa step "$id" offhost
expect_out "request is closed failed backup" "closed"
expect_rc 0 "propose after a failure" propose "$base" "$two"
id=$(new_id)
st qa preflight "$id" >/dev/null 2>&1; approve "$id" >/dev/null 2>&1; st qa step "$id" backup >/dev/null 2>&1
touch "$T/fail-02b"
expect_rc 0 "detached launch OK" st qa step "$id" offhost
rm "$T/fail-02b"
expect_rc 2 "a detached step's FAIL .result stops the next step" st qa step "$id" rollback-proof
expect_rc 0 "propose after a detached failure" propose "$base" "$two"
id=$(new_id)
touch "$T/noresult-01"
expect_rc 1 "no RESULT line = FAIL" st qa preflight "$id"
expect_out "kit printed no RESULT line" "no RESULT"
rm "$T/noresult-01"
expect_rc 0 "propose after preflight failure" propose "$base" "$two"
id=$(new_id)
touch "$T/badlog"
expect_rc 1 "preflight LOG outside the kit's place" st qa preflight "$id"
rm "$T/badlog"
expect_rc 0 "propose" propose "$base" "$two"
id=$(new_id)
touch "$T/badsum"
expect_rc 1 "preflight run.conf with another data hash" st qa preflight "$id"
rm "$T/badsum"
expect_rc 0 "propose" propose "$base" "$two"
id=$(new_id)
touch "$T/badrel"
expect_rc 1 "preflight LOG of another release" st qa preflight "$id"
rm "$T/badrel"
expect_rc 0 "propose" propose "$base" "$two"
id=$(new_id)
expect_rc 2 "preflight: another agent's message" st qa preflight "$id" 77
expect_out "ERROR message" "preflight exclusion unproven"
msg 77 qa running yes yes
expect_rc 0 "preflight with its own running message excluded" st qa preflight "$id" 77
grep -qx "01-preflight.sh --release-file $ST_OPS_STATE/requests/$id/r7.conf --exclude-message 77" "$T/kit.log" && ok || ko "01 exclude argv"
st qa cancel "$id" >/dev/null 2>&1

# ── Expiry, cancel, a message that already approved another request ──
expect_rc 0 "propose" propose "$base" "$two"
idB=$(new_id)
expect_rc 0 "cancel before writing steps" st qa cancel "$idB"
expect_rc 0 "propose C" propose "$base" "$two"
idC=$(new_id)
appr 902 owner qa request yes $(($(created_of "$idC") + 30))
expect_rc 2 "a message that approved another request" st qa approve "$idC" 902
expect_out "ERROR approval" "message reused"
appr 903 owner qa request yes $(($(created_of "$idC") + 30))
expect_rc 2 "approve a cancelled request" st qa approve "$idB" 903
echo $(($(date -u +%s) + $(cat "$T/tick") + 7300)) >"$T/now"
expect_rc 2 "expired" st qa approve "$idC" 903
expect_out "expired" "expired"
rm "$T/now"
# A request proposed before the chat approval (no created-epoch) cannot be approved by a message.
sed -i '/^created-epoch: /d' "$ST_OPS_STATE/requests/$idC/request.txt"
expect_rc 2 "a pre-chat request" st qa approve "$idC" 903
expect_out "propose it again" "pre-chat request"
# An approval lapses: no writing step after APPROVAL_TTL, and the request stops blocking new ones.
st qa cancel "$idC" >/dev/null 2>&1
expect_rc 0 "propose D" propose "$base" "$two"
idD=$(new_id)
st qa preflight "$idD" >/dev/null 2>&1
expect_rc 0 "approve D" approve "$idD"
expect_rc 0 "backup D" st qa step "$idD" backup
echo $(($(date -u +%s) + $(cat "$T/tick") + 21700)) >"$T/now"
expect_rc 2 "a lapsed approval runs nothing" st qa step "$idD" offhost
expect_out "approval lapsed|expired \(approval\)" "lapsed"
expect_rc 0 "result D" st qa result "$idD"
expect_out "^state: expired \(approval\)$" "lapsed state"
expect_rc 0 "a lapsed request no longer blocks" propose "$base" "$two"
rm "$T/now"
# Back on the real clock D's approval holds again: close both so E starts alone.
st qa cancel "$(new_id)" >/dev/null 2>&1; st qa cancel "$idD" >/dev/null 2>&1

# Cancel after writing steps (R15: deployed, verify failed on a kit bug): allowed, and it unblocks the next request;
# refused while a detached step's outcome is unknown.
expect_rc 0 "propose E" propose "$base" "$two"
idE=$(new_id)
st qa preflight "$idE" >/dev/null 2>&1
expect_rc 0 "approve E" approve "$idE"
expect_rc 0 "backup E" st qa step "$idE" backup
expect_rc 0 "offhost E" st qa step "$idE" offhost
logE=$(cat "$ST_OPS_STATE/requests/$idE/log")
mv "$logE/02b-offhost.result" "$T/keep-result"
expect_rc 2 "cancel refused while a step is RUNNING" st qa cancel "$idE"
expect_out "outcome is still unknown" "running"
mv "$T/keep-result" "$logE/02b-offhost.result"
expect_rc 2 "propose while E is active" propose "$base" "$two"
expect_rc 0 "cancel after writing steps" st qa cancel "$idE"
expect_out "steps run: preflight backup offhost" "cancel names the steps run"
grep -q "^by qa at [0-9]*; steps run: preflight backup offhost$" "$ST_OPS_STATE/requests/$idE/cancelled/note" && ok || ko "cancel note"
expect_rc 2 "no step after cancel" st qa step "$idE" rollback-proof
expect_rc 0 "propose after cancelling E" propose "$base" "$two"
st qa cancel "$(new_id)" >/dev/null 2>&1

# ── The chain after deploy: verify, then acceptance, without the operator ──
upto_deploy() { # $1 = request id: preflight … deploy, all OK
	sleep 1 # the fake 01 names its LOG by the second: two requests for the same target must not share one
	st qa preflight "$1" >/dev/null 2>&1; approve "$1" >/dev/null 2>&1
	for s in backup offhost rollback-proof; do st qa step "$1" "$s" >/dev/null 2>&1; done
	st qa step "$1" deploy
}
expect_rc 0 "propose F" propose "$base" "$two"
idF=$(new_id)
expect_rc 2 "chain before approve" st qa chain "$idF"
expect_out "ERROR approval" "chain needs the owner's approval"
expect_rc 0 "deploy F" upto_deploy "$idF"
logF=$(cat "$ST_OPS_STATE/requests/$idF/log")
expect_rc 0 "chain F: deploy OK, verify OK, acceptance OK" st qa chain "$idF"
grep -qx "05-verify.sh $logF" "$T/kit.log" && grep -qx "06-acp-acceptance.sh $logF" "$T/kit.log" && ok || ko "chain ran 05 and 06 on F's LOG"
expect_rc 0 "result F" st qa result "$idF"
expect_out "^state: closed done$" "the chain closes the request"
expect_out "^step verify: OK$" "verify recorded"
expect_out "^step acceptance: OK$" "acceptance recorded"
expect_out "^chain: done" "chain done"
expect_no "later by hand" "a chain that ended adds nothing"
expect_rc 0 "result F acceptance shows its output" st qa result "$idF" acceptance
expect_out "^RESULT 06-acp-acceptance OK rc=0$" "acceptance's output"
expect_rc 2 "chain on a closed request" st qa chain "$idF"
# verify on a closed request (R24): refused before the kit runs, rc ≠ a verification FAIL, the record untouched. fail-05
# proves the kit is not reached: it would answer rc 1 and record FAIL.
stepsum() { (cd "$ST_OPS_STATE/requests/$1/steps" && find . -type f -exec sha256sum {} + | sort); }
stepsF=$(stepsum "$idF"); callsF=$(wc -l <"$T/kit.log")
touch "$T/fail-05"
expect_rc 2 "verify on a closed request" st qa verify "$idF"
rm "$T/fail-05"
expect_out "^ERROR closed: pedido cerrado \(closed done\): verify ya corrió antes del cierre; resultado registrado: OK$" "closed verify names the recorded outcome"
expect_no "RESULT" "closed verify prints no kit result"
[[ $(wc -l <"$T/kit.log") == "$callsF" ]] && ok || ko "verify on a closed request called the kit"
[[ $(stepsum "$idF") == "$stepsF" ]] && ok || ko "verify on a closed request changed the steps' records"
grep -q "ident=qa verb=chain args=\[$idF\] rc=0" "$T/audit.log" && ok || ko "the chain is audited as the caller's identity"

# A failed verify stops the chain: acceptance does not run; the operator's verbs take over.
expect_rc 0 "propose G" propose "$base" "$two"
idG=$(new_id)
expect_rc 0 "deploy G" upto_deploy "$idG"
logG=$(cat "$ST_OPS_STATE/requests/$idG/log")
touch "$T/fail-05"
expect_rc 1 "chain G stops on verify FAIL" st qa chain "$idG"
rm "$T/fail-05"
grep -q "06-acp-acceptance.sh $logG" "$T/kit.log" && ko "acceptance ran after a failed verify" || ok
expect_rc 0 "result G" st qa result "$idG"
expect_out "^step acceptance: NONE$" "no acceptance"
# #510: the failed verify's output, as the kit printed it; read only (the records do not change); none for acceptance.
stepsG=$(stepsum "$idG")
expect_rc 0 "result G verify shows its output" st qa result "$idG" verify
expect_out "^RESULT 05-verify FAIL rc=1$" "verify's output"
[[ $(stepsum "$idG") == "$stepsG" ]] && ok || ko "result verify changed the steps' records"
expect_rc 2 "result G acceptance before it ran" st qa result "$idG" acceptance
expect_out "no output of acceptance yet" "acceptance has no output yet"
expect_out "^chain: stopped: verify FAIL rc=1 · at [0-9T:-]+Z$" "chain says where it stopped, and when"
expect_no "later by hand" "a stop with nothing run after it adds nothing"
expect_out "^state: active$" "the request waits for the operator"
expect_rc 0 "verify G by hand" st qa verify "$idG"
expect_rc 0 "acceptance G by hand" st qa step "$idG" acceptance
# #1619: the stop stays as the chain wrote it, and the steps run by hand after it say their outcome now.
expect_rc 0 "result G after the steps by hand" st qa result "$idG"
expect_out "^chain: stopped: verify FAIL rc=1 · at [0-9T:-]+Z · later by hand: verify OK, acceptance OK$" "result: what ran after the stop"

# A deploy whose outcome is still unknown: the chain waits CHAIN_WAIT, then stops without touching anything.
expect_rc 0 "propose H" propose "$base" "$two"
idH=$(new_id)
expect_rc 0 "deploy H" upto_deploy "$idH"
logH=$(cat "$ST_OPS_STATE/requests/$idH/log")
mv "$logH/04-deploy.result" "$T/keep-result"
expect_rc 1 "chain H: deploy still RUNNING" st qa chain "$idH"
grep -q "05-verify.sh $logH" "$T/kit.log" && ko "verify ran while deploy was RUNNING" || ok
expect_rc 0 "result H" st qa result "$idH"
expect_out "^chain: stopped: deploy still RUNNING" "chain timed out"
mv "$T/keep-result" "$logH/04-deploy.result"
expect_rc 0 "chain H again once deploy is readable" st qa chain "$idH"
expect_rc 0 "result H done" st qa result "$idH"
expect_out "^state: closed done$" "H done"

# verify on a cancelled request: the same refusal, whatever was recorded (a FAIL, or nothing).
expect_rc 0 "propose J" propose "$base" "$two"
idJ=$(new_id)
expect_rc 0 "deploy J" upto_deploy "$idJ"
touch "$T/fail-05"
expect_rc 1 "verify J FAIL" st qa verify "$idJ"
rm "$T/fail-05"
expect_rc 0 "cancel J" st qa cancel "$idJ"
stepsJ=$(stepsum "$idJ"); callsJ=$(wc -l <"$T/kit.log")
expect_rc 2 "verify on a cancelled request" st qa verify "$idJ"
expect_out "^ERROR closed: pedido cerrado \(cancelled\): .*resultado registrado: FAIL rc=1$" "cancelled verify names the recorded FAIL"
[[ $(wc -l <"$T/kit.log") == "$callsJ" && $(stepsum "$idJ") == "$stepsJ" ]] && ok || ko "verify on a cancelled request left a trace"
rm "$ST_OPS_STATE/requests/$idJ/steps/verify"
expect_rc 2 "verify on a closed request it never ran for" st qa verify "$idJ"
expect_out "^ERROR closed: .*verify no corrió antes del cierre" "closed verify with no record"
[[ ! -e $ST_OPS_STATE/requests/$idJ/steps/verify ]] && ok || ko "a refused verify recorded an outcome"

# A failed deploy: no verify; and a unit that cannot be created is reported, the deploy launch is not undone.
expect_rc 0 "propose I" propose "$base" "$two"
idI=$(new_id)
touch "$T/fail-04" "$T/sdrun-fail"
expect_rc 0 "deploy I launches (its .result says FAIL)" upto_deploy "$idI"
rm "$T/fail-04" "$T/sdrun-fail"
expect_out "WARNING the chain unit could not be created" "unit failure reported"
expect_rc 1 "chain I stops on deploy FAIL" st qa chain "$idI"
logI=$(cat "$ST_OPS_STATE/requests/$idI/log")
grep -q "05-verify.sh $logI" "$T/kit.log" && ko "verify ran after a failed deploy" || ok
grep -q "^rollback.sh" "$T/kit.log" && ko "a deploy that restarted nothing was rolled back" || ok
expect_rc 0 "result I" st qa result "$idI"
expect_out "^state: closed failed deploy$" "I closed by the deploy"
expect_out "^chain: stopped: deploy FAIL · at [0-9T:-]+Z$" "chain stopped on deploy"
expect_line "notify: not sent: no notify-url on this host" "no notify-url: nothing sent, and result says so"

# ── Accepting a failed verify (7P·2): the classification of steps/verify.out ──
# classify_verify on its own, against lists committed to the kit (it reads the list at the request's kit commit,
# from git): $1 = kit commit, $2 = mark, $3 = recorded rc; verify.out is $T/vo. Output in $T/out.
cancel_active
klist() { # $1 = the list's content ('-' = no file); prints the kit commit that has it
	if [[ $1 == - ]]; then rm -f "$KITDIR/bin/verify-acceptable.txt"; else printf '%s' "$1" >"$KITDIR/bin/verify-acceptable.txt"; fi
	git -C "$KITDIR" add -A && git -C "$KITDIR" -c user.name=t -c user.email=t@t commit -q --allow-empty -m list
	git -C "$KITDIR" rev-parse HEAD
}
LIST=$'# acceptable failures of 05 (7P-2)\nrunner-log requires=runner-hash\nbanner requires=runner-hash,ledger\n'
kgood=$(klist "$LIST")
knone=$(klist -)
kbadline=$(klist $'runner-log requires=runner-hash\nrunner-log\n')
kdup=$(klist $'runner-log requires=runner-hash\nrunner-log requires=ledger\n')
kreqentry=$(klist $'runner-log requires=runner-hash\nrunner-hash requires=ledger\n')
kcrlf=$(klist $'runner-log requires=runner-hash\r\n')
kempty=$(klist $'# nothing is acceptable yet\n')
kreqdup=$(klist $'runner-log requires=runner-hash,runner-hash\n')
kbig=$(klist "$(printf 'runner-log requires=runner-hash\n'; for ((i = 0; i < 2200; i++)); do echo '# padding padding padding padding'; done)")
# Not a regular file: a directory, a symlink (to a valid list).
kcommit() { git -C "$KITDIR" add -A && git -C "$KITDIR" -c user.name=t -c user.email=t@t commit -q -m list && git -C "$KITDIR" rev-parse HEAD; }
rm -f "$KITDIR/bin/verify-acceptable.txt"
mkdir "$KITDIR/bin/verify-acceptable.txt"; printf '%s' "$LIST" >"$KITDIR/bin/verify-acceptable.txt/x"
kdir=$(kcommit)
rm -rf "$KITDIR/bin/verify-acceptable.txt"
printf '%s' "$LIST" >"$KITDIR/bin/real-list.txt"; ln -s real-list.txt "$KITDIR/bin/verify-acceptable.txt"
klink=$(kcommit)
[[ $(git -C "$KITDIR" ls-tree "$kdir" -- bin/verify-acceptable.txt | cut -c1-11) == "040000 tree" &&
	$(git -C "$KITDIR" ls-tree "$klink" -- bin/verify-acceptable.txt | cut -c1-11) == "120000 blob" ]] && ok ||
	ko "the directory and symlink fixtures are what they claim"
[[ $(git -C "$KITDIR" show "$kbig:ops/kit/bin/verify-acceptable.txt" | wc -c) -gt 65536 ]] && ok || ko "the big list is over 64 KiB"
# A valid list at the clone's root (bin/, outside ops/kit) and none in the kit: it is not the kit's list.
rm -rf "$KITDIR/bin/verify-acceptable.txt" "$KITDIR/bin/real-list.txt"
mkdir -p "$up/bin"; printf '%s' "$LIST" >"$up/bin/verify-acceptable.txt"
kroot=$(kcommit)
rm -rf "${up:?}/bin"
git -C "$KITDIR" reset -q --hard "$kgood"
M=0123456789abcdef0123456789abcdef
cls() {
	local u=$T/cls
	rm -rf "$u"; mkdir -p "$u/steps"
	printf 'kit-head: %s\n' "$1" >"$u/request.txt"
	echo "FAIL rc=${3:-1}" >"$u/steps/verify"
	cp "$T/vo" "$u/steps/verify.out"
	[[ -n $2 ]] && echo "$2" >"$u/steps/verify.mark"
	(
		set -euo pipefail
		# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
		source "$here/lib/st-ops-lib.sh"
		KIT_CLONE=$up   # load_conf's, from st-ops.conf
		classify_verify "$u"
		printf '%s\n' "$ACCEPT_IDS"
	) >"$T/out" 2>&1
}
# Every output carries 05's closing line in ok (#1442), unless NOCL is set: the cases below are about the others.
vo() { { [[ -n ${NOCL-} ]] || okl verify-fail-count; printf '%s\n' "$@"; } >"$T/vo"; }
okl() { echo "  ok[$1@$M]: $1 (x)"; }
fl() { echo "  FAIL[$1@$M]: $1 (got 'a', want 'b')"; }
R='RESULT 05-verify FAIL rc=1'
expect_cls() { # $1 = rc, $2 = label, $3 = output regex
	cls "${KH:-$kgood}" "${MK-$M}" "${RC:-1}"
	local got=$?
	[[ $got == "$1" ]] && ok || ko "classify: $2 (rc $got, want $1): $(head -c 400 "$T/out")"
	expect_out "$3" "classify: $2"
}
vo "$(okl runner-hash)" "$(fl runner-log)" '  ok: sessions identical (x)' "$R"
expect_cls 0 "one listed failure, its backup ok" '^runner-log requires=runner-hash$'
vo "$(okl runner-hash)" "$(okl ledger)" "$(fl runner-log)" "$(fl banner)" "$R"
expect_cls 0 "two listed failures, their backups ok" '^banner requires=runner-hash,ledger$'
expect_out '^runner-log requires=runner-hash$' "classify: both in the record"
vo "$(fl runner-hash)" "$(fl runner-log)" "$R"
expect_cls 2 "the backup in FAIL (itself a failure not on the list)" '^ERROR not-acceptable: runner-hash: no está en la lista'
vo "$(fl runner-log)" "$R"
expect_cls 2 "the backup missing" 'su respaldo runner-hash no está en ok'
vo "$(okl runner-hash)" "$(fl runner-log)" '  FAIL: sessions identical (got 2, want 3)' "$R"
expect_cls 2 "a failure without id" "^ERROR not-acceptable: sin identificador: FAIL: sessions identical \(got 2, want 3\)$"
# #1184: FAIL anywhere in a line is a failure, not only at its start (05's WebSockets block prints "  WS: FAIL").
vo "$(okl runner-hash)" "$(fl runner-log)" '  WS: FAIL' "$R"
expect_cls 2 "a failure that does not start with FAIL (WS)" '^ERROR not-acceptable: sin identificador: WS: FAIL$'
vo "$(okl runner-hash)" "$(fl runner-log)" '12:00 FAIL: panes changed' "$R"
expect_cls 2 "a failure after a timestamp" '^ERROR not-acceptable: sin identificador: 12:00 FAIL: panes changed$'
vo "  ok[runner-hash@$M]: runner = image (FAIL: hash differs)" "$(fl runner-log)" "$R"
expect_cls 2 "FAIL inside the value of an ok line" '^ERROR not-acceptable: runner-hash: FAIL dentro de una línea ok: ok\[runner-hash@'
vo "$(okl runner-hash)" "  FAIL[runner-log@$M]: runner log line (got 'FAIL', want 'installed')" "$R"
expect_cls 0 "FAIL in the value of a listed FAIL line is that same failure" '^runner-log requires=runner-hash$'
vo "$(okl runner-hash)" "$(fl panes)" "$R"
expect_cls 2 "an id not on the list" '^ERROR not-acceptable: panes: no está en la lista: FAIL\[panes@'
vo "$(okl runner-hash)" "$(fl runner-log)" "$(fl panes)" "$R"
expect_cls 2 "one listed failure and one never acceptable" 'panes: no está en la lista'
vo "$(okl runner-hash)" "$(fl runner-log)" 'STOP: ledger unreadable' "$R"
expect_cls 2 "a STOP" '^ERROR not-acceptable: sin identificador: el paso se detuvo: STOP: ledger unreadable$'
vo "$(okl runner-hash)" '  ok: sessions identical (x)' "$R"
expect_cls 2 "RESULT FAIL with no failure line" '^ERROR not-acceptable: sin líneas FAIL\[<id>\]'
vo "$(okl runner-hash)" "$(fl runner-log)" 'RESULT 05-verify FAIL rc=1' 'trailing'
expect_cls 2 "the last line is not RESULT" 'no termina en RESULT 05-verify FAIL rc=1'
vo "$(okl runner-hash)" "$(fl runner-log)" "$R"
RC=4 expect_cls 2 "the final rc is not the recorded one" 'no termina en RESULT 05-verify FAIL rc=4'
MK='' expect_cls 2 "no mark recorded (a verify from before 7P·2)" 'sin marca de la corrida'
# Forged lines: the real backup FAIL plus a forged ok (same mark: as if a value got through unsanitized); the
# real one missing and a forged one with another mark, or with none.
vo "$(fl runner-hash)" "$(okl runner-hash)" "$(fl runner-log)" "$R"
expect_cls 2 "a forged ok next to the real FAIL (seen twice)" 'runner-hash: aparece 2 veces'
vo "  ok[runner-hash@ffffffffffffffffffffffffffffffff]: x" "$(fl runner-log)" "$R"
expect_cls 2 "a backup line with another run's mark" '^ERROR not-acceptable: identificador sin la marca de esta corrida: ok\[runner-hash@ffff'
vo "  ok[runner-hash]: x" "$(fl runner-log)" "$R"
expect_cls 2 "a backup line without mark" 'identificador sin la marca de esta corrida: ok\[runner-hash\]'
vo "$(okl runner-hash)" "$(fl runner-log)" "$(fl runner-log)" "$R"
expect_cls 2 "the listed failure seen twice" 'runner-log: aparece 2 veces'
vo "$(okl runner-hash)" "$(fl runner-log)" "$R"
KH=$knone expect_cls 2 "no list in the kit" '^ERROR not-acceptable: lista ilegible: no hay ops/kit/bin/verify-acceptable.txt'
KH=$kdir expect_cls 2 "the list is a directory" 'lista ilegible: no hay ops/kit/bin/verify-acceptable.txt \(un archivo\)'
KH=$klink expect_cls 2 "the list is a symlink (to a valid list)" 'lista ilegible: no hay ops/kit/bin/verify-acceptable.txt \(un archivo\)'
KH=$kroot expect_cls 2 "a list at the clone's root, not in ops/kit" 'lista ilegible: no hay ops/kit/bin/verify-acceptable.txt \(un archivo\)'
KH=$kreqdup expect_cls 2 "a backup named twice" 'lista ilegible: runner-log nombra dos veces el mismo respaldo'
KH=$kbig expect_cls 2 "a list over 64 KiB" 'lista ilegible: más de 64 KiB'
KH=$kbadline expect_cls 2 "a malformed line" 'lista ilegible: línea 2 mal formada'
KH=$kdup expect_cls 2 "an id listed twice" 'lista ilegible: runner-log repetido'
KH=$kreqentry expect_cls 2 "a backup that is also an entry" 'lista inválida: runner-hash es respaldo y también entrada'
KH=$kcrlf expect_cls 2 "a CRLF list" 'lista ilegible: línea 1 mal formada'
KH=$kempty expect_cls 2 "an empty list accepts nothing" 'runner-log: no está en la lista'
KH=$(klist $'# lista \xc2\xb7 7P\nrunner-log requires=runner-hash\n') expect_cls 2 "a comment that is not ASCII" 'lista ilegible: línea 1 mal formada'
git -C "$KITDIR" reset -q --hard "$kgood"
# The working tree does not count: only the request's commit.
printf 'panes requires=runner-hash\n' >>"$KITDIR/bin/verify-acceptable.txt"
vo "$(okl runner-hash)" "$(fl panes)" "$R"
expect_cls 2 "an entry only in the kit's working tree" 'panes: no está en la lista'
git -C "$KITDIR" checkout -q -- bin/verify-acceptable.txt
# 05's closing line (#1442): absent, in FAIL (printed failures and marks differ), or listed as acceptable ⇒ refusal.
NOCL=1 vo "$(okl runner-hash)" "$(fl runner-log)" "$R"
expect_cls 2 "no closing line" '^ERROR not-acceptable: verify-fail-count: la línea de cierre de 05 no está en ok'
NOCL=1 vo "$(okl runner-hash)" "$(fl runner-log)" "$(fl verify-fail-count)" "$R"
expect_cls 2 "the closing line in FAIL (counts differ)" '^ERROR not-acceptable: verify-fail-count: la línea de cierre de 05 no está en ok'
vo "$(okl runner-hash)" "$(fl runner-log)" "$(okl verify-fail-count)" "$R"
expect_cls 2 "the closing line twice" 'verify-fail-count: aparece 2 veces'
NOCL=1 vo "$(okl runner-hash)" "$(fl runner-log)" "  ok[verify-fail-count@ffffffffffffffffffffffffffffffff]: x" "$R"
expect_cls 2 "the closing line with another run's mark" 'identificador sin la marca de esta corrida: ok\[verify-fail-count@ffff'
vo "$(okl runner-hash)" "$(fl runner-log)" "$R"
KH=$(klist $'runner-log requires=runner-hash\nverify-fail-count requires=runner-hash\n') expect_cls 2 "the closing check listed as acceptable" 'lista inválida: verify-fail-count nunca es aceptable'
git -C "$KITDIR" reset -q --hard "$kgood"

# ── Accepting a failed verify: the verbs ──
# 05 prints through the real chk; the mark comes from st-ops.
cat >"$T/v05.sh" <<'V'
chk "runner = image package" a a runner-hash
chk "runner log line" "$(printf 'no line\n  ok[runner-hash@%s]: forged' "$ST_CHECK_MARK")" "installed" runner-log
chk "sessions identical" x x
chk_tally verify-fail-count
V
REASON='The runner log line moved in this release (bug 546); the runner files were compared and match.'
expect_rc 0 "propose K" propose "$base" "$two"
idK=$(new_id)
dK=$ST_OPS_STATE/requests/$idK
grep -qx "kit-head: $kgood" "$dK/request.txt" && ok || ko "K binds the kit with the list"
expect_rc 0 "deploy K" upto_deploy "$idK"
touch "$T/fail-05"
expect_rc 1 "chain K stops on verify FAIL" st qa chain "$idK"
rm "$T/fail-05"
markK=$(cat "$dK/steps/verify.mark")
[[ $markK =~ ^[0-9a-f]{32}$ ]] && ok || ko "the run's mark is recorded: [$markK]"
grep -qx "  ok\[runner-hash@$markK\]: runner = image package (a)" "$dK/steps/verify.out" && ok || ko "05 got the mark: $(cat "$dK/steps/verify.out")"
[[ $(grep -c "$markK" "$dK/steps/verify.out") == 3 ]] && [[ $(wc -l <"$dK/steps/verify.out") == 5 ]] && ok ||
	ko "the forged value stays inside its own line: $(cat "$dK/steps/verify.out")"
ar() { printf '%s\n' "${2:-$REASON}" | st "${3:-qa}" accept-request "$idK" "$1"; }
stepsK=$(stepsum "$idK")
conf off
expect_rc 2 "accept-request: write verbs off" ar 546
expect_out "ERROR disabled" "accept-request disabled"
conf on
expect_rc 2 "accept-request: identity without agent" ar 546 "" ops2
expect_out "has no agent" "accept-request needs an agent"
expect_rc 2 "accept-request: bug not a number" ar abc
expect_rc 2 "accept-request: bug 0" ar 0
expect_rc 2 "accept-request: bug of 7 digits" ar 1234567
arnul() { { printf '%s' "$REASON"; printf '\0 then anything\n'; } | st qa accept-request "$idK" 546; }
expect_rc 2 "accept-request: reason with a NUL byte" arnul
expect_out "ERROR reason: non-ASCII or control byte at line 1" "NUL in the reason"
expect_rc 2 "accept-request: no bug" st qa accept-request "$idK" </dev/null
expect_rc 2 "accept-request: no reason" st qa accept-request "$idK" 546 </dev/null
expect_out "ERROR reason" "no reason"
expect_rc 2 "accept-request: reason too short" ar 546 "kit bug"
expect_rc 2 "accept-request: reason with a control byte" ar 546 "$REASON"$'\e[1m'
expect_out "non-ASCII or control byte at line 1" "control byte in the reason"
expect_rc 2 "accept-request: reason not ASCII" ar 546 "$REASON · ok"
expect_rc 2 "accept-request: reason too long" ar 546 "$(head -c 5000 /dev/zero | tr '\0' a)"
expect_rc 2 "accept-request: unknown request" st qa accept-request 20990101T000000Z-0123456789ab 546 <<<"$REASON"
[[ ! -e $dK/accept-request && ! -e $dK/accepted && $(stepsum "$idK") == "$stepsK" ]] && ok || ko "refused accept-requests left a trace"
compgen -G "$dK/accept-request.*" >/dev/null && ko "a refused accept-request left its temp dir" || ok
expect_rc 0 "accept-request K" ar 546
vsum=$(sha256sum <"$dK/steps/verify.out" | cut -d' ' -f1)
h=$(printf '%s\n%s\n%s\n' "$vsum" 546 "$(printf '%s\n' "$REASON" | sha256sum | cut -d' ' -f1)" | sha256sum | cut -c1-12)
codeK="r7-${two:0:7}-verify-fail-$h-bug546"
expect_out "^Owner: .*OK $codeK$" "the code: release, sha7, 12 hex of output + bug + reason, bug"
expect_out "^  runner-log requires=runner-hash$" "accept-request names the accepted id and its backup"
expect_out "^  FAIL\[runner-log@$markK\]: runner log line" "accept-request shows the failed line"
expect_line "  $REASON" "accept-request shows the reason"
expect_out "backup stays only on the NAS" "accept-request says where the backup stays"
[[ $(stepsum "$idK") == "$stepsK" ]] && ok || ko "accept-request touched steps/"
expect_rc 0 "result K: request pending" st qa result "$idK"
expect_out "^accept-request: pendiente de la firma de la persona · bug #546 · OK $codeK$" "result shows the pending request"
expect_out "^state: active$" "still active"
# The reason does not decide: the same reason with another bug is another code; a repeat replaces the request.
expect_rc 0 "accept-request again (bug 547)" ar 547
expect_no "OK $codeK$" "another bug, another code"
expect_rc 0 "accept-request again (bug 546): the last one counts" ar 546
expect_out "OK $codeK$" "the same inputs give the same code"
atK=$(cat "$dK/accept-request/request-at")
# The owner's signature: refusals.
appr 6001 owner qa request yes $((atK + 10))
expect_rc 2 "accept: no message id" st qa accept "$idK"
expect_rc 2 "accept: identity without agent" st ops2 accept "$idK" 6001
conf off
expect_rc 2 "accept: write verbs off" st qa accept "$idK" 6001
conf on
appr 6002 architect qa request yes $((atK + 10))
expect_rc 2 "accept: written by an agent" st qa accept "$idK" 6002
expect_out "ERROR approval" "agent's message"
appr 6002 owner arq request yes $((atK + 10))
expect_rc 2 "accept: the owner's message to another agent" st qa accept "$idK" 6002
appr 6002 owner qa request no $((atK + 10))
expect_rc 2 "accept: the message does not say OK <code> (a short code, other text)" st qa accept "$idK" 6002
appr 6002 owner qa request yes $((atK - 600))
expect_rc 2 "accept: an OK written before the accept-request" st qa accept "$idK" 6002
approvedK=$(cat "$dK/approved/message")
appr "$approvedK" owner qa request yes $((atK + 10))
expect_rc 2 "accept: the message that approved the deploy" st qa accept "$idK" "$approvedK"
expect_rc 2 "accept: the arq identity with qa's message" st arq accept "$idK" 6001
grep -qx "owner-approval.sh 6002 qa $codeK" "$T/kit.log" && ok || ko "accept asks for the long code: $(grep owner-approval "$T/kit.log" | tail -1)"
[[ ! -e $dK/accepted ]] && ok || ko "a refused accept wrote the record"
# The kit moved after the request (another list, maybe): refused by the request's kit commit.
kit_move
expect_rc 2 "accept: the kit moved" st qa accept "$idK" 6001
expect_out "ERROR kit" "kit moved"
git -C "$KITDIR" reset -q --hard "$kgood"
# The approval lapsed: neither verb runs (state expired (approval)).
echo $(($(date -u +%s) + $(cat "$T/tick") + 21700)) >"$T/now"
expect_rc 2 "accept-request: approval lapsed" ar 546
expect_out "ERROR request: request is expired \(approval\)" "accept-request after the approval lapsed"
expect_rc 2 "accept: approval lapsed" st qa accept "$idK" 6001
expect_out "ERROR request: request is expired \(approval\)" "accept after the approval lapsed"
rm "$T/now"
# A step whose outcome is unknown (deploy's .result gone: RUNNING): neither verb runs.
mv "$(cat "$dK/log")/04-deploy.result" "$T/keep-result"
expect_rc 2 "accept-request: a step RUNNING" ar 546
expect_out "ERROR order: a step's outcome is still unknown \(RUNNING\)" "accept-request with a step RUNNING"
expect_rc 2 "accept: a step RUNNING" st qa accept "$idK" 6001
expect_out "ERROR order: a step's outcome is still unknown \(RUNNING\)" "accept with a step RUNNING"
mv "$T/keep-result" "$(cat "$dK/log")/04-deploy.result"
[[ -d $dK/accept-request && ! -e $dK/accepted ]] && ok || ko "the refusals changed the pending request"
expect_rc 0 "accept K" st qa accept "$idK" 6001
expect_out "verify stays FAIL rc=1, bug #546; next: step $idK acceptance" "accept output"
expect_out "never done" "accept says it never closes done"
[[ $(stepsum "$idK") == "$stepsK" ]] && ok || ko "accept touched steps/ (verify and its output must stay byte for byte)"
for f in message at by agent bug reason code ids fail-lines verify-sha256 verify-outcome request-at request-by backup-note; do
	[[ -s $dK/accepted/$f ]] || ko "accepted/$f missing"
done
[[ $(cat "$dK/accepted/message") == 6001 && $(cat "$dK/accepted/ids") == "runner-log requires=runner-hash" &&
	$(cat "$dK/accepted/verify-sha256") == "$vsum" && ! -e $dK/accept-request ]] && ok || ko "the record: $(ls "$dK/accepted")"
# Frozen: verify, accept-request and accept again are refused; the kit is not called.
callsK=$(wc -l <"$T/kit.log")
expect_rc 2 "verify after accept" st qa verify "$idK"
expect_out "^ERROR closed: aceptado por la persona: vale el resultado registrado: FAIL rc=1$" "verify frozen"
expect_rc 2 "accept-request after accept" ar 546
expect_out "already accepted" "accept-request after accept"
appr 6003 owner qa request yes $((atK + 20))
expect_rc 2 "accept twice" st qa accept "$idK" 6003
[[ $(wc -l <"$T/kit.log") == "$callsK" && $(stepsum "$idK") == "$stepsK" ]] && ok || ko "the refusals after accept left a trace"
# The chain by hand: acceptance only, verify not repeated.
expect_rc 0 "chain K after accept" st qa chain "$idK"
[[ $(sed -n "$((callsK + 1)),\$p" "$T/kit.log") == "06-acp-acceptance.sh $(cat "$dK/log")" ]] && ok ||
	ko "the chain after accept ran: $(sed -n "$((callsK + 1)),\$p" "$T/kit.log")"
expect_rc 0 "result K" st qa result "$idK"
expect_out "^state: closed accepted-with-failure verify$" "the new final state"
expect_out "^step verify: FAIL rc=1$" "verify still FAIL"
expect_out "^step acceptance: OK$" "acceptance OK"
expect_out "^accepted: verify FAIL rc=1 · firmado por la persona \(mensaje 6001\) · [0-9T:-]+Z · bug #546$" "result: the accepted line"
expect_out "^chain: done: deploy OK, verify FAIL rc=1 accepted by the owner \(bug #546\), acceptance OK · at [0-9T:-]+Z$" "chain note"
expect_no "done$|verify: OK|step verify: OK|closed done" "result K never says done or verify OK"
expect_rc 0 "result K accept" st qa result "$idK" accept
expect_out "^record: accepted" "result accept: the record"
expect_out "^code: $codeK$" "result accept: code"
expect_out "^message: 6001$" "result accept: message"
expect_out "^  runner-log requires=runner-hash$" "result accept: ids"
expect_line "  $REASON" "result accept: reason"
expect_out "^backup: .*only on the NAS" "result accept: the backup note"
# status shows the newest request: an earlier section's clock left one "in the future", set aside meanwhile.
mkdir "$T/aside"
for d in "$ST_OPS_STATE"/requests/*; do [[ ${d##*/} > $idK ]] && mv "$d" "$T/aside/"; done
expect_rc 0 "status after K" st qa status
mv "$T/aside"/* "$ST_OPS_STATE/requests/" 2>/dev/null; rmdir "$T/aside"
expect_out "^last-request: $idK closed accepted-with-failure verify \(bug #546\)$" "status line"
expect_no "closed done" "status never says done for K"
expect_rc 0 "request-text K" st qa request-text "$idK"
expect_no "done|verify: OK" "request-text never says done"
expect_rc 2 "accept-request on K once closed" ar 546
expect_out "ERROR request: request is closed accepted-with-failure verify" "closed: accept-request"
appr 6004 owner qa request yes $((atK + 20))
expect_rc 2 "accept on K once closed" st qa accept "$idK" 6004
expect_out "ERROR request: request is closed accepted-with-failure verify" "closed: accept"
expect_rc 2 "verify on K once closed" st qa verify "$idK"
expect_out "^ERROR closed: pedido cerrado \(closed accepted-with-failure verify\)" "closed K"
# The next release: no cancel needed, and the text the owner approves says where it starts from.
expect_rc 0 "propose after an accepted request" propose "$two" "$three"
expect_out "^from-accepted: $idK verify FAIL, bug #546$" "propose: from-accepted"
expect_rc 0 "request-text has from-accepted" st qa request-text "$(new_id)"
expect_out "^from-accepted: $idK verify FAIL, bug #546$" "request-text: from-accepted"
cancel_active
# A release that does not start at K's target does not come from K: no from-accepted.
expect_rc 0 "propose from another FROM" propose "$base" "$three"
expect_no "^from-accepted:" "from-accepted only when FROM is the accepted request's target"
cancel_active

# accept-request and accept refuse what the output does not allow, end to end: a failure without id; a final rc
# that is not the recorded one; a verify from before the mark. A verify repeated after the request voids it.
expect_rc 0 "propose N" propose "$base" "$two"
idN=$(new_id)
dN=$ST_OPS_STATE/requests/$idN
expect_rc 0 "deploy N" upto_deploy "$idN"
ar_n() { printf '%s\n' "$REASON" | st qa accept-request "$idN" 546; }
expect_rc 2 "accept-request with no verify" ar_n
expect_out "ERROR order: verify is NONE" "no verify"
expect_rc 0 "verify N OK" st qa verify "$idN"
expect_rc 2 "accept-request with verify OK" ar_n
expect_out "ERROR order: verify is OK" "verify OK"
touch "$T/fail-05"
printf '%s\n' 'chk "runner = image package" a a runner-hash' 'chk "runner log line" a b runner-log' 'chk "sessions identical" 2 3' >"$T/v05.sh"
expect_rc 1 "verify N: a never-acceptable failure" st qa verify "$idN"
stepsN=$(stepsum "$idN")
expect_rc 2 "accept-request: the same reason, a failure without id" ar_n
expect_out "^ERROR not-acceptable: sin identificador: FAIL: sessions identical \(got '2', want '3'\)$" "never acceptable, whatever the reason"
[[ ! -e $dN/accept-request && $(stepsum "$idN") == "$stepsN" ]] && ok || ko "a not-acceptable refusal left a trace"
printf '%s\n' 'chk "runner = image package" a a runner-hash' 'chk "runner log line" a b runner-log' 'echo "RESULT 05-verify FAIL rc=1"; exit 4' >"$T/v05.sh"
expect_rc 4 "verify N: RESULT says rc=1, the kit exits 4" st qa verify "$idN"
expect_rc 2 "accept-request: rc mismatch" ar_n
expect_out "no termina en RESULT 05-verify FAIL rc=4" "rc mismatch"
printf '%s\n' 'chk "runner = image package" a a runner-hash' 'chk "runner log line" a b runner-log' 'chk_tally verify-fail-count' >"$T/v05.sh"
expect_rc 1 "verify N: acceptable" st qa verify "$idN"
mv "$dN/steps/verify.mark" "$T/mark"
expect_rc 2 "accept-request: no mark" ar_n
expect_out "sin marca de la corrida" "no mark"
mv "$T/mark" "$dN/steps/verify.mark"
expect_rc 0 "accept-request N" ar_n
cp "$dN/accept-request/request-at" "$T/atN"
expect_rc 1 "verify N repeated after the request" st qa verify "$idN"
[[ ! -e $dN/accept-request ]] && ok || ko "a new verify voids the pending request"
expect_rc 0 "result N: no pending request" st qa result "$idN"
expect_no "^accept-request:" "no pending request shown"
appr 6101 owner qa request yes "$(($(cat "$T/atN") + 10))"
expect_rc 2 "accept with the request voided" st qa accept "$idN" 6101
expect_out "no pending accept-request" "voided"
expect_rc 0 "accept-request N again" ar_n
appr 6101 owner qa request yes "$(($(cat "$dN/accept-request/request-at") + 10))"
cp "$dN/steps/verify.out" "$T/keep-out"; echo "  ok: tampered" >>"$dN/steps/verify.out"
expect_rc 2 "accept: the output changed since the request" st qa accept "$idN" 6101
cp "$T/keep-out" "$dN/steps/verify.out"
expect_rc 0 "accept N" st qa accept "$idN" 6101
# acceptance FAIL after accept: closed failed acceptance, the record kept.
touch "$T/fail-06"
expect_rc 1 "acceptance N fails" st qa step "$idN" acceptance
rm "$T/fail-06"
expect_rc 0 "result N" st qa result "$idN"
expect_out "^state: closed failed acceptance$" "acceptance FAIL closes as today"
expect_out "^accepted: verify FAIL rc=1 · firmado por la persona \(mensaje 6101\)" "the record is kept"
# A message used by an acceptance cannot approve another request.
expect_rc 0 "propose O" propose "$base" "$two"
idO=$(new_id)
st qa preflight "$idO" >/dev/null 2>&1
appr 6101 owner qa request yes $(($(created_of "$idO") + 30))
expect_rc 2 "approve with a message used by an acceptance" st qa approve "$idO" 6101
expect_out "ERROR approval" "acceptance message reused"
# Cancel after accept: cancelled, the record kept.
expect_rc 0 "approve O" approve "$idO"
for s in backup offhost rollback-proof; do st qa step "$idO" "$s" >/dev/null 2>&1; done
expect_rc 0 "deploy O" st qa step "$idO" deploy
expect_rc 1 "verify O" st qa verify "$idO"
printf '%s\n' "$REASON" | st qa accept-request "$idO" 546 >"$T/out" 2>&1 && ok || ko "accept-request O: $(cat "$T/out")"
appr 6201 owner qa request yes "$(($(cat "$ST_OPS_STATE/requests/$idO/accept-request/request-at") + 10))"
expect_rc 0 "accept O" st qa accept "$idO" 6201
expect_rc 0 "cancel O after accept" st qa cancel "$idO"
expect_rc 0 "result O" st qa result "$idO"
expect_out "^state: cancelled$" "cancelled as today"
expect_out "^accepted: verify FAIL rc=1" "record kept after cancel"
ar_o() { printf '%s\n' "$REASON" | st qa accept-request "$idO" 546; }
expect_rc 2 "accept-request on a cancelled request" ar_o
expect_out "ERROR request: request is cancelled" "cancelled: accept-request"
appr 6202 owner qa request yes "$(($(cat "$ST_OPS_STATE/requests/$idO/accepted/request-at") + 20))"
expect_rc 2 "accept on a cancelled request" st qa accept "$idO" 6202
expect_out "ERROR request: request is cancelled" "cancelled: accept"
rm -f "$T/v05.sh" "$T/fail-05"

# ── Accepting a failed acceptance (#1788): deploy OK, verify OK, 06 FAIL; the request already closed ──
expect_rc 0 "propose Q" propose "$base" "$two"
idQ=$(new_id)
dQ=$ST_OPS_STATE/requests/$idQ
expect_rc 0 "deploy Q" upto_deploy "$idQ"
touch "$T/fail-06"
expect_rc 1 "chain Q: verify OK, acceptance FAIL" st qa chain "$idQ"
rm "$T/fail-06"
expect_rc 0 "result Q" st qa result "$idQ"
expect_out "^state: closed failed acceptance$" "Q closed by 06's FAIL"
arq() { printf '%s\n' "${2:-$REASON}" | st "${3:-qa}" accept-request "$idQ" "$1"; }
stepsQ=$(stepsum "$idQ")
expect_rc 2 "accept-request Q: no bug" st qa accept-request "$idQ" </dev/null
expect_rc 2 "accept-request Q: bug not a number" arq abc
expect_rc 2 "accept-request Q: no reason" st qa accept-request "$idQ" 1787 </dev/null
expect_out "ERROR reason" "Q: no reason"
expect_rc 2 "accept-request Q: identity without agent" arq 1787 "" ops2
conf off
expect_rc 2 "accept-request Q: write verbs off" arq 1787
conf on
# 06's FAIL as the kit printed it, nothing else: a step the owner settled (outcome never known) is not one.
cp "$dQ/steps/acceptance" "$T/keep-acc"; echo "FAIL settled by the owner (message 1)" >"$dQ/steps/acceptance"
expect_rc 2 "accept-request Q: a settled acceptance" arq 1787
expect_out "^ERROR not-acceptable: acceptance is FAIL settled" "settled refused"
cp "$T/keep-acc" "$dQ/steps/acceptance"
cp "$dQ/steps/acceptance.out" "$T/keep-acc-out"; echo "trailing" >>"$dQ/steps/acceptance.out"
expect_rc 2 "accept-request Q: an output that does not end in 06's RESULT" arq 1787
cp "$T/keep-acc-out" "$dQ/steps/acceptance.out"
# Verify must have been OK.
cp "$dQ/steps/verify" "$T/keep-ver"; echo "FAIL rc=1" >"$dQ/steps/verify"
expect_rc 2 "accept-request Q: verify not OK" arq 1787
expect_out "^ERROR order: verify is FAIL rc=1: only a failed acceptance after a verify OK" "verify FAIL refused"
cp "$T/keep-ver" "$dQ/steps/verify"
[[ ! -e $dQ/accept-request && ! -e $dQ/accepted && $(stepsum "$idQ") == "$stepsQ" ]] && ok || ko "refused accept-requests on Q left a trace"
# The approval lapsed and the kit moved on (the next release's kit-update): neither matters, nothing runs.
kit_move
echo $(($(date -u +%s) + $(cat "$T/tick") + 21700)) >"$T/now"
: >"$T/kit.log"
expect_rc 0 "accept-request Q" arq 1787
rm "$T/now"
asum=$(sha256sum <"$dQ/steps/acceptance.out" | cut -d' ' -f1)
h=$(printf '%s\n%s\n%s\n' "$asum" 1787 "$(printf '%s\n' "$REASON" | sha256sum | cut -d' ' -f1)" | sha256sum | cut -c1-12)
codeQ="r7-${two:0:7}-acceptance-fail-$h-bug1787"
expect_out "^accept-request $idQ: acceptance FAIL rc=1 after deploy OK and verify OK, bug #1787$" "accept-request Q: what is accepted"
expect_out "^RESULT 06-acp-acceptance FAIL rc=1$" "accept-request Q: 06's failed lines"
expect_line "  $REASON" "accept-request Q: the reason"
expect_out "^Owner: .*OK $codeQ$" "the code names the acceptance"
[[ ! -s $T/kit.log && $(stepsum "$idQ") == "$stepsQ" ]] && ok || ko "accept-request Q ran the kit or touched steps/"
expect_rc 0 "result Q pending" st qa result "$idQ"
expect_out "^state: closed failed acceptance$" "pending: still failed acceptance"
expect_out "^accept-request: pendiente de la firma de la persona · bug #1787 · OK $codeQ$" "pending request shown"
atQ=$(cat "$dQ/accept-request/request-at")
appr 6301 architect qa request yes $((atQ + 10))
expect_rc 2 "accept Q: written by an agent" st qa accept "$idQ" 6301
appr 6301 owner qa request no $((atQ + 10))
expect_rc 2 "accept Q: not OK <code>" st qa accept "$idQ" 6301
appr 6301 owner qa request yes $((atQ - 600))
expect_rc 2 "accept Q: an OK older than the request" st qa accept "$idQ" 6301
appr "$(cat "$dQ/approved/message")" owner qa request yes $((atQ + 10))
expect_rc 2 "accept Q: the deploy's approval message" st qa accept "$idQ" "$(cat "$dQ/approved/message")"
appr 6301 owner qa request yes $((atQ + 10))
cp "$dQ/steps/acceptance.out" "$T/keep-acc-out"; sed -i '1i tampered' "$dQ/steps/acceptance.out"
expect_rc 2 "accept Q: 06's output changed since the request" st qa accept "$idQ" 6301
cp "$T/keep-acc-out" "$dQ/steps/acceptance.out"
[[ ! -e $dQ/accepted ]] && ok || ko "a refused accept on Q wrote the record"
expect_rc 0 "accept Q" st qa accept "$idQ" 6301
grep -qx "owner-approval.sh 6301 qa $codeQ" "$T/kit.log" && ok || ko "accept Q asks for the acceptance code"
expect_out "acceptance stays FAIL rc=1, bug #1787; the request is closed accepted-with-failure acceptance$" "accept Q output"
[[ $(stepsum "$idQ") == "$stepsQ" && $(cat "$dQ/closed") == "failed acceptance" ]] && ok || ko "accept Q touched steps/ or closed"
[[ $(cat "$dQ/accepted/step") == acceptance && $(cat "$dQ/accepted/message") == 6301 && $(cat "$dQ/accepted/acceptance-sha256") == "$asum" &&
	! -e $dQ/accepted/backup-note && ! -e $dQ/accept-request ]] && ok || ko "the record of Q: $(ls "$dQ/accepted")"
expect_rc 0 "result Q" st qa result "$idQ"
expect_out "^state: closed accepted-with-failure acceptance$" "the final state"
expect_out "^step acceptance: FAIL$" "acceptance still FAIL"
expect_out "^accepted: acceptance FAIL rc=1 · firmado por la persona \(mensaje 6301\) · [0-9T:-]+Z · bug #1787$" "result: accepted line"
expect_no "closed done|acceptance: OK|acceptance OK" "result Q never says done or acceptance OK"
expect_rc 0 "result Q accept" st qa result "$idQ" accept
expect_out "^step: acceptance$" "result accept: the step"
expect_out "^code: $codeQ$" "result accept: the code"
expect_no "^accepted-ids:" "result accept: no ids for 06"
expect_rc 0 "request-text Q" st qa request-text "$idQ"
expect_no "done|acceptance: OK" "request-text Q never says done"
expect_rc 2 "accept-request Q once accepted" arq 1787
expect_out "already accepted: acceptance's recorded outcome stands" "accepted once"
appr 6302 owner qa request yes $((atQ + 20))
expect_rc 2 "accept Q twice" st qa accept "$idQ" 6302
mkdir "$T/aside"
for d in "$ST_OPS_STATE"/requests/*; do [[ ${d##*/} > $idQ ]] && mv "$d" "$T/aside/"; done
expect_rc 0 "status after Q" st qa status
mv "$T/aside"/* "$ST_OPS_STATE/requests/" 2>/dev/null; rmdir "$T/aside"
expect_out "^last-request: $idQ closed accepted-with-failure acceptance \(bug #1787\)$" "status: Q"
lastQ=$(
	# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
	source "$here/lib/st-ops-lib.sh"
	last_done_request
)
[[ $lastQ == "$dQ" ]] && ok || ko "Q is the last origin: $lastQ"
expect_rc 0 "propose after Q" propose "$two" "$three"
expect_out "^from-accepted: $idQ acceptance FAIL, bug #1787$" "propose: from-accepted acceptance"
cancel_active
git -C "$KITDIR" reset -q --hard "$kgood"
# What stays refused: a deploy FAIL (acceptance never ran), an accepted verify whose acceptance then failed (N).
expect_rc 0 "propose R" propose "$base" "$two"
idR=$(new_id)
touch "$T/fail-04"
upto_deploy "$idR" >/dev/null 2>&1
rm "$T/fail-04"
expect_rc 2 "accept-request after a failed deploy" st qa accept-request "$idR" 1787 <<<"$REASON"
expect_out "ERROR request: request is closed failed deploy" "deploy FAIL refused"
expect_rc 2 "accept-request on N (verify accepted, acceptance FAIL)" st qa accept-request "$idN" 1787 <<<"$REASON"
expect_out "already accepted: verify's recorded outcome stands" "N refused"
cancel_active

# The key's old name is refused (the install renames it).
conf on SIGNED_VERBS
expect_rc 2 "SIGNED_VERBS is an unknown key" st qa status
expect_out "ERROR conf: unknown key SIGNED_VERBS" "old key refused"
conf on

# The kit's clone comes from st-ops.conf (KIT_CLONE): required, absolute, no . or .. segment; st-ops-root fixes no
# kit path, and its kit data directory is the kit's own default.
conf on; sed -i '/^KIT_CLONE=/d' "$ST_OPS_ETC/st-ops.conf"
expect_rc 2 "st-ops.conf without KIT_CLONE" st qa status
expect_out "^ERROR conf: missing KIT_CLONE" "missing KIT_CLONE said as such"
for bad in relative/clone "$up/../x" "$up/./x" "$up/" '/srv/$(id)' '/a b'; do
	conf on; sed -i "s|^KIT_CLONE=.*|KIT_CLONE=$bad|" "$ST_OPS_ETC/st-ops.conf"
	expect_rc 2 "KIT_CLONE refused: $bad" st qa status
	expect_out "^ERROR conf: KIT_CLONE$" "KIT_CLONE $bad"
done
conf on; sed -i "s|^KIT_CLONE=.*|KIT_CLONE=$T/other-clone|" "$ST_OPS_ETC/st-ops.conf"
expect_rc 2 "propose with KIT_CLONE naming no clone" propose "$base" "$three"
expect_out "^ERROR conf: KIT_CLONE: $T/other-clone must be a directory" "no clone refused by conf"
conf on
# The clone, its .git, ops and ops/kit: directories (not links) of root, not writable by group or others (#1267):
# .git/config is covered neither by kit-head nor by the kit's clean-tree check, and the kit runs git as root.
# Every refusal comes before any git on the clone: nothing reaches the kit.
nreq=$(find "$ST_OPS_STATE/requests" -mindepth 1 -maxdepth 1 | wc -l)
for d in "$up" "$up/.git" "$up/ops" "$KITDIR"; do
	for m in 0770 0702; do
		chmod "$m" "$d"; : >"$T/kit.log"
		expect_rc 2 "KIT_CLONE refused: ${d#"$T"/} $m" propose "$base" "$three"
		expect_out "^ERROR conf: KIT_CLONE: $d must be a directory \(not a link\) of root" "${d#"$T"/} $m said as such"
		[[ ! -s $T/kit.log ]] && ok || ko "${d#"$T"/} $m: the kit ran"
		chmod 0755 "$d"
	done
done
[[ $(find "$ST_OPS_STATE/requests" -mindepth 1 -maxdepth 1 | wc -l) == "$nreq" ]] && ok || ko "a refused clone leaves no request"
ln -s "$up" "$T/clone-link"
conf on; sed -i "s|^KIT_CLONE=.*|KIT_CLONE=$T/clone-link|" "$ST_OPS_ETC/st-ops.conf"
expect_rc 2 "KIT_CLONE that is a link" st qa status
expect_out "^ERROR conf: KIT_CLONE: $T/clone-link must be a directory \(not a link\)" "link refused"
conf on
mv "$KITDIR" "$up/ops/kit-real"; ln -s kit-real "$KITDIR"
expect_rc 2 "ops/kit that is a link" st qa status
expect_out "^ERROR conf: KIT_CLONE: $KITDIR must be a directory" "ops/kit link refused"
rm "$KITDIR"; mv "$up/ops/kit-real" "$KITDIR"; rm "$T/clone-link"
expect_rc 0 "status reads the kit at KIT_CLONE/ops/kit" st qa status
expect_out "^kit-head: $(git -C "$up" rev-parse HEAD)$" "kit-head is the clone's"
grep -q 'ST_OPS_KIT=' "$here/bin/st-ops-root" && ko "st-ops-root still fixes a kit path" || ok
root_etc=$(sed -n 's/^ST_OPS_KIT_ETC=//p' "$here/bin/st-ops-root")
kit_etc=$(sed -n 's/^KIT_ETC=\${ST_KIT_ETC:-\(.*\)}$/\1/p' "$here/../kit/lib/common.sh")
[[ -n $root_etc && $root_etc == "$kit_etc" ]] && ok || ko "st-ops-root's kit data dir [$root_etc] is the kit's default [$kit_etc]"

# ── A release that migrates is deployed only after ITS request's restore-test passed ──
# (MIGRATION=none: every deploy above ran without a restore-test, as before.)
cancel_active
upto_rproof() { # $1 = request id: preflight … rollback-proof, all OK
	sleep 1
	st qa preflight "$1" >/dev/null 2>&1; approve "$1" >/dev/null 2>&1
	for s in backup offhost rollback-proof; do st qa step "$1" "$s" >/dev/null 2>&1; done
}
# M1 migrates (data without a MIGRATION line never get a request: propose refuses them with the kit's parser).
release "$base" "$two" | sed 's/^MIGRATION=none$/MIGRATION=62/' | st qa propose >"$T/out" 2>&1
idM1=$(new_id)
upto_rproof "$idM1"
: >"$T/kit.log"
expect_rc 2 "migration gate: a migration, no restore-test" st qa step "$idM1" deploy
expect_line "ERROR order: the release migrates and restore-test has not finished OK for this request (not run): run restore-test $idM1 first" "migration gate: says what is missing"
grep -q "^04-deploy" "$T/kit.log" && ko "migration gate: deploy ran" || ok
expect_rc 0 "migration gate: M1's restore-test" st qa restore-test "$idM1"
st qa cancel "$idM1" >/dev/null 2>&1
# M2 migrates: M1's restore-test OK is another request's, it does not count.
release "$base" "$two" | sed 's/^MIGRATION=none$/MIGRATION=62/' | st qa propose >"$T/out" 2>&1
idM2=$(new_id)
upto_rproof "$idM2"
: >"$T/kit.log"
expect_rc 2 "migration gate: another request's restore-test OK does not count" st qa step "$idM2" deploy
expect_out "^ERROR order: the release migrates and restore-test has not finished OK for this request \(not run\)" "migration gate: M2 not run"
touch "$T/fail-restore"
st qa restore-test "$idM2" >/dev/null 2>&1
rm "$T/fail-restore"
expect_rc 2 "migration gate: restore-test FAIL" st qa step "$idM2" deploy
expect_out "^ERROR order: the release migrates and restore-test has not finished OK for this request \(FAIL rc=1\)" "migration gate: names the FAIL"
grep -q "^04-deploy" "$T/kit.log" && ko "migration gate: deploy ran after refusals" || ok
expect_rc 0 "migration gate: restore-test OK" st qa restore-test "$idM2"
expect_rc 0 "migration gate: deploy after its restore-test OK" st qa step "$idM2" deploy
grep -q "^04-deploy" "$T/kit.log" && ok || ko "migration gate: deploy did not run"

# ── rollback (the owner's OK r<N>-<sha7>-rollback) and restore-test ──
cancel_active
# The owner's message to qa whose text is "OK $2", for request $1: its id in m (no subshell: next_msg moves).
said() {
	next_msg=$((next_msg + 1))
	appr "$next_msg" owner qa request yes "$(($(created_of "$1") + 30))"
	echo "$2" >"$T/appr/$next_msg.code"
	m=$next_msg
}
expect_rc 0 "propose K" propose "$base" "$two"
idK=$(new_id)
sleep 1
st qa preflight "$idK" >/dev/null 2>&1
approve "$idK" >/dev/null 2>&1
deploy_msgK=$next_msg
logK=$(cat "$ST_OPS_STATE/requests/$idK/log")
expect_rc 2 "restore-test before backup" st qa restore-test "$idK"
expect_out "^ERROR order: backup has not finished OK" "restore-test needs the backup"
st qa step "$idK" backup >/dev/null 2>&1
: >"$T/kit.log"; : >"$T/kit-etc.log"
expect_rc 0 "restore-test" st qa restore-test "$idK"
[[ $(cat "$T/kit.log") == "restore-test.sh $logK" ]] && ok || ko "restore-test argv: $(cat "$T/kit.log")"
grep -qx "restore-test.sh ST_KIT_ETC=$ST_OPS_KIT_ETC" "$T/kit-etc.log" && ok || ko "restore-test: the kit gets its data dir"
expect_line "RESULT restore-test OK rc=0" "restore-test: the kit's output passes through"
expect_rc 0 "result K" st qa result "$idK"
expect_line "restore-test: OK" "result shows the restore-test"
expect_line "step offhost: NONE" "restore-test is no step: the order is untouched"
expect_rc 0 "result K restore-test" st qa result "$idK" restore-test
expect_line "  restored and migrated twice" "result restore-test: the kit's output"
touch "$T/fail-restore"
expect_rc 1 "restore-test FAIL: the kit's rc" st qa restore-test "$idK"
rm "$T/fail-restore"
expect_rc 0 "result K after a FAIL" st qa result "$idK"
expect_line "restore-test: FAIL rc=1" "the last run counts"
expect_line "state: active" "a failed restore-test closes nothing"
touch "$T/noresult-restore"
expect_rc 1 "restore-test without a RESULT line is FAIL" st qa restore-test "$idK"
rm "$T/noresult-restore"
expect_rc 0 "restore-test again: repeatable" st qa restore-test "$idK"
conf off
expect_rc 2 "stage 1: restore-test refused" st qa restore-test "$idK"
expect_out "^ERROR disabled" "restore-test is a write verb"
conf on
kit_move
: >"$T/kit.log"
expect_rc 2 "restore-test with the kit moved" st qa restore-test "$idK"
expect_out "^ERROR kit" "restore-test: kit moved refused"
git -C "$up" reset -q --hard HEAD~1
[[ ! -s $T/kit.log ]] && ok || ko "a refused restore-test ran the kit"
rbK=r7-${two:0:7}-rollback
said "$idK" "$rbK"
expect_rc 2 "rollback before deploy" st qa rollback "$idK" "$m"
expect_out "^ERROR order: deploy did not run" "nothing to roll back before deploy"
for s in offhost rollback-proof deploy; do st qa step "$idK" "$s" >/dev/null 2>&1; done
expect_rc 0 "restore-test after deploy (acceptance not run yet)" st qa restore-test "$idK"
: >"$T/kit.log"
# The code names what it approves: the deploy's OK, an acceptance's OK, or a rollback of another release do not.
for other in "r7-${two:0:7}" "r7-${two:0:7}-verify-fail-3f9a1c2d9e01-bug9" "r8-${two:0:7}-rollback" "r7-${three:0:7}-rollback"; do
	said "$idK" "$other"
	expect_rc 2 "rollback refused: the owner wrote OK $other" st qa rollback "$idK" "$m"
	expect_out "^ERROR approval: message $m is not the owner's \"OK $rbK\" to qa" "OK $other: the refusal names the code"
done
grep -q "^owner-approval.sh [0-9]* qa $rbK$" "$T/kit.log" && ok || ko "rollback asks the kit for the rollback's code: $(cat "$T/kit.log")"
expect_rc 2 "rollback refused: the message that approved the deploy" st qa rollback "$idK" "$deploy_msgK"
grep -q "^rollback.sh" "$T/kit.log" && ko "a refused rollback ran the kit" || ok
said "$idK" "$rbK"
conf off
expect_rc 2 "stage 1: rollback refused" st qa rollback "$idK" "$m"
expect_out "^ERROR disabled" "rollback is a write verb"
conf on
expect_rc 2 "rollback: an identity without agent" st ops2 rollback "$idK" "$m"
expect_out "^ERROR message: identity ops2 has no agent" "rollback needs an agent"
expect_rc 2 "rollback: one word too few" st qa rollback "$idK"
expect_rc 2 "rollback: a bad message id" st qa rollback "$idK" 12x
kit_move
expect_rc 2 "rollback with the kit moved since the request" st qa rollback "$idK" "$m"
expect_out "^ERROR kit: the kit is not at the request's commit" "no rollback with another kit"
git -C "$up" reset -q --hard HEAD~1
mv "$logK/04-deploy.result" "$T/keep-result"
expect_rc 2 "rollback while deploy is RUNNING" st qa rollback "$idK" "$m"
expect_out "^ERROR order: a step's outcome is still unknown" "rollback waits for deploy's outcome"
mv "$T/keep-result" "$logK/04-deploy.result"
expect_rc 2 "rollback of another release while K is active" st qa rollback "$idF" "$m"
expect_out "^ERROR pending: request $idK is active" "rollback under an active request refused"
[[ ! -e $ST_OPS_STATE/requests/$idK/rollback-attempts ]] && ok || ko "a refused rollback left an attempt"
# BUSY and a gate that refuses move nothing: the attempt is kept, its message is used, the request stays as it was.
: >"$T/kit.log"
touch "$T/busy-rollback.sh"
expect_rc 3 "rollback BUSY" st qa rollback "$idK" "$m"
expect_out "before anything moved: the app was not touched; another try needs another OK $rbK" "BUSY moved nothing"
[[ $(grep -v '^owner-approval\|^message-info' "$T/kit.log") == "rollback.sh $logK" ]] && ok || ko "rollback argv (never --check): $(cat "$T/kit.log")"
expect_rc 2 "the same message again" st qa rollback "$idK" "$m"
expect_out "^ERROR approval" "an attempt uses its message"
said "$idK" "$rbK"
touch "$T/rb-nomove" "$T/fail-rollback.sh"
expect_rc 1 "rollback: a gate refuses" st qa rollback "$idK" "$m"
rm "$T/rb-nomove" "$T/fail-rollback.sh"
expect_rc 0 "result K after two attempts" st qa result "$idK"
expect_line "rollback: not run; attempts that moved nothing: 2" "result counts the attempts"
expect_line "state: active" "attempts close nothing"
expect_rc 0 "result K rollback: the last attempt" st qa result "$idK" rollback
expect_line "record: the last attempt (nothing moved)" "the attempt's output"
# The rollback: the operator's own running message excluded from the gate; recorded once; the request closes.
said "$idK" "$rbK"
msg "$m" qa running yes yes
: >"$T/kit.log"; : >"$T/kit-etc.log"
expect_rc 0 "rollback K" st qa rollback "$idK" "$m"
rbmK=$m
[[ $(grep '^rollback.sh' "$T/kit.log") == "rollback.sh $logK --exclude-message $m" ]] && ok || ko "rollback excludes its own message: $(cat "$T/kit.log")"
grep -qx "rollback.sh ST_KIT_ETC=$ST_OPS_KIT_ETC" "$T/kit-etc.log" && ok || ko "rollback: the kit gets its data dir"
expect_line "RESULT rollback OK rc=0" "rollback: the kit's output"
expect_out "^st-ops: rollback OK: the app was restarted on the old image" "rollback recorded"
expect_rc 0 "result K rolled back" st qa result "$idK"
expect_line "state: closed rolled-back" "a rollback closes the active request"
expect_out "^rollback: OK · firmado por la persona \(mensaje $rbmK\)" "result shows the rollback and its message"
expect_rc 0 "result K rollback" st qa result "$idK" rollback
expect_line "record: rollback (the app was restarted on the old image)" "the record"
expect_line "  rolled back" "the record holds the kit's output"
said "$idK" "$rbK"
expect_rc 2 "a second rollback of the same request" st qa rollback "$idK" "$m"
expect_out "^ERROR order: a rollback already ran for this request \(OK\)" "once per request"
expect_rc 2 "acceptance after the rollback" st qa step "$idK" acceptance
expect_rc 2 "restore-test after the rollback" st qa restore-test "$idK"
grep -q "ident=qa verb=rollback args=\[$idK $rbmK\] rc=0" "$T/audit.log" && ok || ko "the rollback is audited"
# A request closed done that is rolled back no longer says what runs: release-data and propose read the one before.
expect_rc 0 "propose L" propose "$base" "$two"
idL=$(new_id)
upto_deploy "$idL" >/dev/null 2>&1
expect_rc 0 "chain L" st qa chain "$idL"
lastdone() {
	# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
	(source "$here/lib/st-ops-lib.sh"; last_done_request)
}
[[ $(lastdone) == "$ST_OPS_STATE/requests/$idL" ]] && ok || ko "L is the last request closed done: $(lastdone)"
said "$idL" "$rbK"
msg "$m" qa running yes yes
expect_rc 0 "rollback of a request closed done" st qa rollback "$idL" "$m"
expect_rc 0 "result L" st qa result "$idL"
expect_line "state: closed done" "its closing stays"
[[ $(lastdone) != "$ST_OPS_STATE/requests/$idL" && -n $(lastdone) ]] && ok || ko "a rolled-back request is not the last done: $(lastdone)"
# Without its message running, no exclusion: the gate waits for it like for any other.
expect_rc 0 "propose N" propose "$base" "$two"
idN=$(new_id)
upto_deploy "$idN" >/dev/null 2>&1
said "$idN" "$rbK"
: >"$T/kit.log"
expect_rc 0 "rollback N, its message not running" st qa rollback "$idN" "$m"
[[ $(grep '^rollback.sh' "$T/kit.log") == "rollback.sh $(cat "$ST_OPS_STATE/requests/$idN/log")" ]] && ok || ko "no exclusion without a running message: $(cat "$T/kit.log")"
cancel_active
expect_rc 0 "propose P" propose "$base" "$two"
idP=$(new_id)
upto_deploy "$idP" >/dev/null 2>&1
said "$idP" "$rbK"
touch "$T/rb-noresult"
expect_rc 1 "rollback without a RESULT line" st qa rollback "$idP" "$m"
expect_out "^st-ops: RESULT rollback FAIL rc=0 \(the kit printed no RESULT line\)$" "no RESULT is FAIL"
rm "$T/rb-noresult"
cancel_active

# ── close, kit-update, session-image, settle, cleanup (the owner's OK, each with its own code) ──
cancel_active
# A fresh owner's message to qa saying "OK $1", written now: its id in m.
said_now() {
	next_msg=$((next_msg + 1))
	appr "$next_msg" owner qa request yes "$(date -u +%s)"
	echo "$1" >"$T/appr/$next_msg.code"
	m=$next_msg
}
# systemctl is-active answers 0 for the units named in $T/units-active; pgrep finds a kit process if $T/kit-alive.
cat >"$T/fakebin/systemctl" <<EOF
#!/bin/bash
[[ \$1 == is-active ]] && { grep -qxF -- "\${@: -1}" "$T/units-active" 2>/dev/null; exit; }
exit 0
EOF
cat >"$T/fakebin/pgrep" <<EOF
#!/bin/bash
[[ -e $T/kit-alive ]]
EOF
chmod +x "$T/fakebin/systemctl" "$T/fakebin/pgrep"
lastP=$idP
rcP=r7-${two:0:7}
# kit-update while the last release (P: its deploy ran) is not closed.
gc -m 'kit next'; kitC=$(git -C "$up" rev-parse HEAD)
git -C "$up" checkout -q --detach HEAD~1
kitB=$(git -C "$up" rev-parse HEAD)
said_now "kit-${kitC:0:7}"
: >"$T/kit.log"
expect_rc 2 "kit-update with the last release not closed" st qa kit-update "$kitC" "$m"
expect_out "^ERROR open: the last release \($lastP\) is not closed: .*OK $rcP-close" "kit-update names the release to close and its code"
# close
expect_rc 0 "propose Q" propose "$base" "$two"
idQ=$(new_id)
upto_deploy "$idQ" >/dev/null 2>&1
said "$idQ" "$rcP-close"
expect_rc 2 "close an active request" st qa close "$idQ" "$m"
expect_out "^ERROR order: request $idQ is active" "close waits for the request to end"
expect_rc 2 "kit-update with a request active" st qa kit-update "$kitC" "$m"
expect_out "^ERROR pending" "kit-update: no request active"
expect_rc 2 "session-image with a request active" st qa session-image "$kitC" "$m"
expect_out "^ERROR pending" "session-image: no request active"
expect_rc 2 "cleanup-plan with a request active" st qa cleanup-plan
# settle: Q's deploy without its .result (the unit died): RUNNING.
logQ=$(cat "$ST_OPS_STATE/requests/$idQ/log")
mv "$logQ/04-deploy.result" "$T/keep-resultQ"
said "$idQ" "$rcP-settle"
echo "st-kit-r7-04-deploy" >"$T/units-active"
expect_rc 2 "settle while the step's unit is active" st qa settle "$idQ" "$m"
expect_out "^ERROR order: unit st-kit-r7-04-deploy is still active" "settle: the unit runs"
: >"$T/units-active"; touch "$T/kit-alive"
expect_rc 2 "settle while a kit process is alive" st qa settle "$idQ" "$m"
expect_out "^ERROR order: a process of a kit step is still alive" "settle: a process runs"
rm "$T/kit-alive"
for other in "$rcP" "$rcP-rollback" "$rcP-close"; do
	said "$idQ" "$other"
	expect_rc 2 "settle refused: the owner wrote OK $other" st qa settle "$idQ" "$m"
	expect_out "^ERROR approval: message $m is not the owner's \"OK $rcP-settle\"" "settle: OK $other is not its code"
done
said "$idQ" "$rcP-settle"
expect_rc 0 "settle Q" st qa settle "$idQ" "$m"
expect_out "^settled $idQ: deploy FAIL by the owner's message $m; the request is closed failed deploy$" "settle closes the request"
expect_out "^st-ops: check with status which image runs; if it is the new one, rollback $idQ is still there$" "settle of a deploy points at what may still run"
expect_rc 0 "result Q" st qa result "$idQ"
expect_line "step deploy: FAIL" "the settled step is FAIL"
expect_out "^settled: deploy FAIL · firmado por la persona \(mensaje $m\)" "result shows the settle"
said "$idQ" "$rcP-settle"
expect_rc 2 "settle with nothing RUNNING" st qa settle "$idQ" "$m"
expect_out "^ERROR order: no step of request $idQ is RUNNING" "nothing to settle"
mv "$T/keep-resultQ" "$logQ/04-deploy.result"
# close: Q is closed now (its deploy ran).
for other in "$rcP" "$rcP-rollback" "$rcP-settle"; do
	said "$idQ" "$other"
	expect_rc 2 "close refused: the owner wrote OK $other" st qa close "$idQ" "$m"
	expect_out "^ERROR approval: message $m is not the owner's \"OK $rcP-close\"" "close: OK $other is not its code"
done
said "$idQ" "$rcP-close"
expect_rc 0 "close Q" st qa close "$idQ" "$m"
expect_out "^closed release r7 \($idQ\)" "close says it"
expect_rc 0 "result Q closed" st qa result "$idQ"
expect_out "^release-closed: firmado por la persona \(mensaje $m\)" "result shows the closing"
said "$idQ" "$rcP-close"
expect_rc 2 "close twice" st qa close "$idQ" "$m"
said "$idQ" "$rcP-rollback"
expect_rc 2 "rollback of a closed release" st qa rollback "$idQ" "$m"
expect_out "^ERROR order: the owner closed this release" "no rollback after close"
said "$idQ" "$rcP-close"
expect_rc 0 "propose R" propose "$base" "$two"
idR=$(new_id)
expect_rc 0 "cancel R before anything" st qa cancel "$idR"
expect_rc 2 "close a release that never deployed" st qa close "$idR" "$m"
expect_out "^ERROR order: deploy did not run" "close needs a deploy"
# kit-update now: Q is the last deployed release, closed.
said_now "kit-${kitC:0:7}"
expect_rc 2 "kit-update to the kit's own commit" st qa kit-update "$kitB" "$m"
expect_out "^ERROR order: the kit is already at" "kit-update: nowhere to go"
expect_rc 2 "kit-update off main's first parent" st qa kit-update "$side" "$m"
expect_out "^ERROR provenance" "kit-update: main only"
expect_rc 2 "kit-update backwards" st qa kit-update "$base" "$m"
expect_out "^ERROR order: .* does not descend from the kit's commit" "kit-update: forward only"
for other in "img-${kitC:0:7}" "kit-${kitB:0:7}" "clean-${kitC:0:12}"; do
	said_now "$other"
	expect_rc 2 "kit-update refused: the owner wrote OK $other" st qa kit-update "$kitC" "$m"
	expect_out "^ERROR approval: message $m is not the owner's \"OK kit-${kitC:0:7}\"" "kit-update: OK $other is not its code"
done
next_msg=$((next_msg + 1)); appr "$next_msg" owner qa request yes "$(($(date -u +%s) - 8000))"; echo "kit-${kitC:0:7}" >"$T/appr/$next_msg.code"
expect_rc 2 "kit-update with an OK older than REQUEST_TTL" st qa kit-update "$kitC" "$next_msg"
touch "$T/ci-red-$kitC"
said_now "kit-${kitC:0:7}"
expect_rc 2 "kit-update to a commit whose CI is not green" st qa kit-update "$kitC" "$m"
expect_out "^ERROR ci" "kit-update: CI"
rm "$T/ci-red-$kitC"
[[ $(git -C "$up" rev-parse HEAD) == "$kitB" ]] && ok || ko "a refused kit-update moved the kit"
conf off
expect_rc 2 "stage 1: kit-update refused" st qa kit-update "$kitC" "$m"
conf on
expect_rc 2 "kit-update: an identity without agent" st ops2 kit-update "$kitC" "$m"
expect_rc 0 "kit-update" st qa kit-update "$kitC" "$m"
expect_out "^kit: ${kitB:0:12} -> ${kitC:0:12}" "kit-update says from and to"
[[ $(git -C "$up" rev-parse HEAD) == "$kitC" ]] && ok || ko "kit-update moved the kit to the commit"
rk=$(printf '%s\n' "$ST_OPS_STATE"/ops/*-kit-update | tail -1)
[[ $(<"$rk/outcome") == OK && $(<"$rk/from") == "$kitB" && $(<"$rk/to") == "$kitC" && $(<"$rk/message") == "$m" ]] && ok || ko "kit-update record"
expect_rc 2 "the same message again" st qa kit-update "$kitC" "$m"
expect_out "^ERROR (approval|order)" "a kit-update message is used"
# The kit-update's message signed that and nothing else (its record is under ops/).
m=$(<"$rk/message"); appr "$m" owner qa request yes "$(date -u +%s)"; echo "img-${kitC:0:7}" >"$T/appr/$m.code"
expect_rc 2 "the kit-update's message cannot approve a session image" st qa session-image "$kitC" "$m"
expect_out "^ERROR approval" "a message of a record under ops/ is used"
git -C "$up" checkout -q main
# session-image
: >"$T/kit.log"; : >"$T/kit-etc.log"
said_now "kit-${kitC:0:7}"
expect_rc 2 "session-image refused: the owner wrote OK kit-…" st qa session-image "$kitC" "$m"
expect_out "^ERROR approval: message $m is not the owner's \"OK img-${kitC:0:7}\"" "session-image: its own code"
said_now "img-${side:0:7}"
expect_rc 2 "session-image of a commit off main's first parent" st qa session-image "$side" "$m"
expect_out "^ERROR provenance" "session-image: main only"
# The image's own proof: Session Image's gate on that commit, from its own run's suite.
said_now "img-${kitC:0:7}"
for f in "success failure" "failure success" "success success 999"; do
	read -r ir ig is <<<"$f"
	IMG_SUITE=${is:-600} ci_fixture success success no "$ir" "$ig"
	: >"$T/kit.log"
	expect_rc 2 "session-image refused: Session Image run $ir, gate $ig${is:+ from another suite}" st qa session-image "$kitC" "$m"
	expect_out "^ERROR ci: the session image is not proven on $kitC" "session-image needs its own gate"
	grep -q '^session-image.sh' "$T/kit.log" && ko "session-image built without its gate" || ok
done
ci_fixture success success
expect_rc 0 "session-image" st qa session-image "$kitC" "$m"
[[ $(grep -v '^owner-approval' "$T/kit.log") == "session-image.sh $kitC" ]] && ok || ko "session-image argv: $(cat "$T/kit.log")"
grep -qx "session-image.sh ST_KIT_ETC=$ST_OPS_KIT_ETC" "$T/kit-etc.log" && ok || ko "session-image: the kit gets its data dir"
expect_line "RESULT session-image OK rc=0" "session-image: the kit's output"
touch "$T/fail-session"
said_now "img-${kitC:0:7}"
expect_rc 1 "session-image FAIL: the kit's rc" st qa session-image "$kitC" "$m"
rm "$T/fail-session"
rs=$(printf '%s\n' "$ST_OPS_STATE"/ops/*-session-image | tail -1)
[[ $(<"$rs/outcome") == "FAIL rc=1" ]] && ok || ko "session-image records its FAIL"
# cleanup
# The owner's "OK $1" written just after the plan $2 was made: its id in m.
said_plan() {
	next_msg=$((next_msg + 1))
	appr "$next_msg" owner qa request yes "$(($(head -1 "$ST_OPS_STATE/ops/cleanup-plans/$2") + 5))"
	echo "$1" >"$T/appr/$next_msg.code"
	m=$next_msg
}
: >"$T/kit.log"
expect_rc 0 "cleanup-plan" st qa cleanup-plan
expect_line "PLAN=0123456789ab" "cleanup-plan: the kit's plan"
expect_out "^Owner: .*OK clean-0123456789ab$" "cleanup-plan says the owner's code"
[[ $(cat "$T/kit.log") == "cleanup.sh plan" ]] && ok || ko "cleanup-plan argv: $(cat "$T/kit.log")"
[[ -f $ST_OPS_STATE/ops/cleanup-plans/0123456789ab ]] && ok || ko "the plan is kept"
said_plan clean-0123456789ab 0123456789ab
expect_rc 2 "cleanup of a plan nobody made" st qa cleanup ba9876543210 "$m"
expect_out "^ERROR cleanup: no plan ba9876543210" "cleanup: an unknown plan"
said_plan "img-${kitC:0:7}" 0123456789ab
expect_rc 2 "cleanup refused: the owner wrote OK img-…" st qa cleanup 0123456789ab "$m"
next_msg=$((next_msg + 1)); appr "$next_msg" owner qa request yes "$(($(head -1 "$ST_OPS_STATE/ops/cleanup-plans/0123456789ab") - 600))"; echo clean-0123456789ab >"$T/appr/$next_msg.code"
expect_rc 2 "cleanup with an OK written before the plan" st qa cleanup 0123456789ab "$next_msg"
expect_rc 2 "cleanup: a bad plan id" st qa cleanup 0123 "$m"
said_plan clean-0123456789ab 0123456789ab
: >"$T/kit.log"
expect_rc 0 "cleanup" st qa cleanup 0123456789ab "$m"
[[ $(grep -v '^owner-approval' "$T/kit.log") == "cleanup.sh apply 0123456789ab" ]] && ok || ko "cleanup argv: $(cat "$T/kit.log")"
expect_line "  sessions ⊆ folders: ok" "cleanup: the kit's control passes through"
touch "$T/fail-cleanup.sh"
said_plan clean-0123456789ab 0123456789ab
expect_rc 1 "cleanup FAIL (e.g. sessions ⊆ folders): the kit's rc" st qa cleanup 0123456789ab "$m"
rm "$T/fail-cleanup.sh"
echo none >"$T/plan-id"
expect_rc 0 "cleanup-plan with nothing to clean" st qa cleanup-plan
expect_line "st-ops: nothing to clean" "an empty plan"
rm "$T/plan-id"
cancel_active

# ── GitHub token (/etc/st-ops/github-token) ──
# A fake curl: it writes the header block for -D -, expands -w like curl does (%{http_code}, \n), records its argv and the header file it
# was given, and answers by $T/gh-mode: ok | quota | reject (reject = 401 to any token).
TOKEN=ghp_FAKEtoken0123456789abcdefABCDEF0123
cat >"$T/fakebin/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/curl.argv"
w='' auth=''
args=("\$@")
for ((i = 0; i < \${#args[@]}; i++)); do
	[[ \${args[i]} == -w ]] && w=\${args[i+1]}
	[[ \${args[i]} == -H && \${args[i+1]} == @* ]] && auth=\$(cat "\${args[i+1]#@}")
done
printf '%s\n' "\$auth" >>"$T/curl.auth"
mode=\$(cat "$T/gh-mode" 2>/dev/null || echo ok)
if [[ -n \$auth ]]; then limit=5000 rem=4990; else limit=60 rem=34; fi
code=200 body="{\"resources\":{\"core\":{\"limit\":\$limit,\"remaining\":\$rem,\"reset\":1796428740}},\"workflow_runs\":[]}"
if [[ -n \$auth && \$mode == reject ]]; then code=401 body='{"message":"Bad credentials"}' rem=''; fi
if [[ -z \$auth && \$mode == quota ]]; then code=403 body='{"message":"API rate limit exceeded"}' rem=0; fi
# -D - : the header block (CRLF, the rate-limit headers the API sends) before the body, as curl writes it.
if [[ " \$* " == *" -D - "* ]]; then
	printf 'HTTP/2 %s\r\nx-ratelimit-limit: %s\r\n' "\$code" "\$limit"
	[[ -n \$rem ]] && printf 'x-ratelimit-remaining: %s\r\nx-ratelimit-reset: 1796428740\r\n' "\$rem"
	printf '\r\n'
fi
printf '%s' "\$body"
[[ \$w == *%header* ]] && exit 2   # needs curl >= 7.84: the library must not depend on it
w=\${w//'%{http_code}'/\$code}
printf '%b' "\$w"
EOF
chmod +x "$T/fakebin/curl"
gh() { # gh_api as propose calls it, with the fake curl
	(
		set -euo pipefail
		# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
		source "$here/lib/st-ops-lib.sh"
		# shellcheck disable=SC2030,SC2031 # this subshell's own PATH, like st()'s
		PATH="$T/fakebin:$PATH"
		load_conf
		gh_api "actions/runs?head_sha=$three&event=push&branch=main&per_page=100"
	)
}
tok=$ST_OPS_ETC/github-token
rm -f "$tok" "$T/curl.argv" "$T/curl.auth" "$T/gh-mode"
expect_rc 0 "gh_api without a token file" gh
[[ $(cat "$T/curl.auth") == "" ]] && ok || ko "no token file: no Authorization header"
printf '%s\n' "$TOKEN" >"$tok"; chmod 0600 "$tok"
: >"$T/curl.auth"
expect_rc 0 "gh_api with the token file" gh
[[ $(cat "$T/curl.auth") == "Authorization: Bearer $TOKEN" ]] && ok || ko "token sent as the header: $(cat "$T/curl.auth")"
expect_no "$TOKEN" "the token is not in the output"
grep -q "$TOKEN" "$T/curl.argv" && ko "the token reached curl's argv (ps)" || ok
grep -q 'Authorization' "$T/curl.argv" && ko "the header is in curl's argv" || ok
# Set -x prints nothing of it either (it is never in a variable).
( set -x; gh ) >"$T/out" 2>&1
expect_no "$TOKEN" "set -x does not print the token"
for m in 0644 0640 0604; do
	chmod "$m" "$tok"; : >"$T/curl.argv"
	expect_rc 1 "token file $m refused" gh
	expect_out "github-token rechazado: tiene que ser un archivo de root con permisos 0600" "token file $m: clear error"
	[[ ! -s $T/curl.argv ]] && ok || ko "token file $m: curl was called"
done
chmod 0600 "$tok"
printf '%s\n%s\n' "$TOKEN" "$TOKEN" >"$tok"
expect_rc 1 "a two-line token file is refused" gh
expect_out "una sola línea" "two lines: clear error"
printf '%s\n' "$TOKEN" >"$tok"
ln -s "$tok" "$T/tok-link"; mv "$tok" "$T/tok-real"; ln -s "$T/tok-real" "$tok"
expect_rc 1 "a symlinked token file is refused" gh
rm "$tok"; mv "$T/tok-real" "$tok"; rm "$T/tok-link"
echo reject >"$T/gh-mode"; : >"$T/curl.argv"
expect_rc 1 "a rejected token fails" gh
expect_out "github: token rechazado \(HTTP 401\)" "rejected token said as such"
expect_no "cuota" "a rejected token is not a quota"
[[ $(wc -l <"$T/curl.argv") == 1 ]] && ok || ko "a rejected token must not fall back to the public quota"
rm "$tok"; echo quota >"$T/gh-mode"
expect_rc 1 "public quota exhausted fails" gh
expect_out "github: cuota agotada \(public, HTTP 403\), se repone 2026-12-04T" "quota said as such"
rm -f "$T/gh-mode"

# ── release-data ──
# The host: the kit's host.conf (ST_DIR, APP_CONTAINER), the deployed checkout (a root-owned git repo), the app
# container (fake docker) with its workspaces mount and DB_PATH, and its root under a fake /proc.
H=$T/host
CR=$H/proc/4242/root
mkdir -p "$H/ws/.st-image-pins" "$H/ws/.backups/2026-12-04T08-17-01-759Z" "$H/ws/.backups/pre-r31-f490b59-x" \
	"$H/ws/.backups/st-control-20261204" "$H/db" "$H/co/backend" "$CR/app/dist/routes"
chmod 0755 "$H/co"
printf 'ST_DIR=%s\nCOMPOSE_PROJECT=shared-terminal\nAPP_CONTAINER="shared-terminal-app-1"\nMIN_FREE_GIB=15\n' "$H/co" >"$ST_OPS_KIT_ETC/host.conf"
echo '[{"containerId":"c1","imageId":"i1"}]' >"$H/ws/.st-image-pins/exceptions.json"
echo '{"version":2,"schemaVersion":40}' >"$H/ws/.backups/2026-12-04T08-17-01-759Z/manifest.json"
echo 'x' >"$H/co/backend/x.ts"
git -C "$H/co" init -q && git -C "$H/co" add -A && git -C "$H/co" -c user.name=t -c user.email=t@t commit -q -m co
co_head=$(git -C "$H/co" rev-parse HEAD)
echo 'compiled' >"$CR/app/dist/index.js"
echo 'routes' >"$CR/app/dist/routes/acp.js"
# A live-like database: v1..v40 checkpointed in the main file, v41 only in the WAL (copied while the writer has it
# open). immutable=1 would read 40.
python3 -I - "$H/db" <<'PY'
import os, shutil, sqlite3, sys
d = sys.argv[1]
src = os.path.join(d, "..", "writer.sqlite")
con = sqlite3.connect(src, isolation_level=None)
con.execute("PRAGMA journal_mode=WAL"); con.execute("PRAGMA wal_autocheckpoint=0")
con.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, description TEXT)")
for v in range(1, 41): con.execute("INSERT INTO schema_migrations VALUES (?, 'm')", (v,))
con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
con.execute("INSERT INTO schema_migrations VALUES (41, 'm')")
shutil.copy(src, os.path.join(d, "db.sqlite")); shutil.copy(src + "-wal", os.path.join(d, "db.sqlite-wal"))
PY
# The ledger exec runs the library's real script with a real node:sqlite when this machine has one (Node >= 22.5),
# against a COPY of the fixture (the copy keeps the live fixture untouched); else it answers "41 41".
# $T/ledger-gap answers a max that is not the row count.
if node -e 'require("node:sqlite")' 2>/dev/null; then real_node=1; else real_node=0; echo "note: no node:sqlite here, the ledger script is not run"; fi
APP=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
IMG=sha256:6a3c0fd41e04e5b9663f8344a384badd8fc3209a5dda3f0f2537140b239aeea1
cat >"$T/fakebin/docker" <<EOF
#!/bin/bash
# The first five words only: the ledger script (the sixth) spans lines; ledger.js keeps it.
printf '%s\n' "\${*:1:5}" >>"$T/docker.log"
case \$1 in
inspect)
	[[ \$2 == --format && \$# == 4 && \$4 == shared-terminal-app-1 ]] || exit 1
	[[ \$3 == *'{{if eq .Destination "/var/shared-terminal/workspaces"}}{{.Source}}{{end}}'* ]] || exit 1
	echo "$APP $IMG \$([[ -e $T/rd-stopped ]] && echo false || echo true) 4242 $H/ws" ;;
exec)
	[[ \$2 == $APP ]] || exit 9
	if [[ \$3 == printenv && \$4 == DB_PATH && \$# == 4 ]]; then
		echo "$H/db/db.sqlite"
	elif [[ \$3 == node && \$4 == dist/imagePinsCli.js && \$5 == status && \$# == 5 ]]; then
		cat "$T/pins.json"; exit "\$(cat "$T/pins.rc" 2>/dev/null || echo 0)"
	elif [[ \$3 == node && \$4 == --disable-warning=ExperimentalWarning && \$5 == -e && \$# == 6 ]]; then
		printf '%s' "\$6" >"$T/ledger.js"
		[[ -e $T/ledger-fail ]] && exit 1
		[[ -e $T/ledger-gap ]] && { echo "41 40"; exit 0; }
		if [[ $real_node == 1 ]]; then
			rm -rf "$T/dbcopy"; mkdir "$T/dbcopy"; cp "$H/db/db.sqlite" "$H/db/db.sqlite-wal" "$T/dbcopy/"
			DB_PATH=$T/dbcopy/db.sqlite node --disable-warning=ExperimentalWarning -e "\$6"
		else echo "41 41"; fi
	else exit 9; fi ;;
*) exit 9 ;;
esac
EOF
chmod +x "$T/fakebin/docker"
cat >"$T/pins.json" <<'EOF'
{"gate":"GO","reasons":[],"protection":"enabled",
 "rows":[{"result":"pinned"},{"result":"excepted"},{"result":"excepted"}],
 "staleExceptions":[{"containerId":"d4ac5ecf74db0000","imageId":"x"},{"containerId":"5be0a71740b70000","imageId":"y"}]}
EOF
# Its own state: a request closed done (R31: target = the checkout's HEAD) whose LOG has the dist list as 04 writes
# it, and a newer failed one and a newer cancelled one that must not count.
export RD_STATE=$T/state-rd
mkdir -m 0700 "$RD_STATE"
echo "ST_OPS_STATE=$RD_STATE ST_OPS_PROC=$H/proc" >"$T/st-extra.sh"
rdreq() { # $1 = id, $2 = closed text ('' = none), $3 = target, $4 = LOG
	local d=$RD_STATE/requests/$1
	mkdir -p "$d/steps"
	printf 'st-ops kit request v1\nid: %s\nrelease: r31\ntarget: %s\n' "$1" "$3" >"$d/request.txt"
	[[ -n $2 ]] && echo "$2" >"$d/closed"
	[[ -n $4 ]] && echo "$4" >"$d/log"
	return 0
}
LOG31=$ST_OPS_LOG_BASE/st-deploy-r31-${co_head:0:7}-20261204T194128Z
LOG32=$ST_OPS_LOG_BASE/st-deploy-r32-${two:0:7}-20261204T200000Z
mkdir -p "$LOG31" "$LOG32"
(cd "$CR/app" && find dist -type f | LC_ALL=C sort | xargs sha256sum) >"$LOG31/new-image-dist-all.txt"
echo other >"$LOG32/new-image-dist-all.txt"
rdreq "20261204T194125Z-${co_head:0:12}" "done" "$co_head" "$LOG31"
rdreq "20261204T200000Z-${two:0:12}" "failed deploy" "$two" "$LOG32"
rdreq "20261204T210000Z-${two:0:12}" "done" "$two" "$LOG32"; mkdir "$RD_STATE/requests/20261204T210000Z-${two:0:12}/cancelled"
printf '%s\n' "$TOKEN" >"$tok"; chmod 0600 "$tok"
conf off   # stage 1: release-data is read-only
snapshot() { # everything release-data could touch: names, sizes, modes, mtimes and contents
	find "$RD_STATE" "$H" "$ST_OPS_LOG_BASE" "$ST_OPS_ETC" -printf '%p %s %m %T@\n' | sort
	find "$RD_STATE" "$H" "$ST_OPS_LOG_BASE" "$ST_OPS_ETC" -type f -exec sha256sum {} + | sort
	git -C "$KITDIR" status --porcelain
}
before=$(snapshot)
: >"$T/docker.log"
st qa release-data >"$T/out" 2>"$T/err"
rc=$?
[[ $rc == 0 ]] && ok || ko "release-data full (rc $rc): $(cat "$T/err")"
[[ ! -s $T/err ]] && ok || ko "release-data full: stderr $(cat "$T/err")"
want="FROM=$co_head
FROM_IMAGE=$IMG
P_DIST_FILE=$LOG31/new-image-dist-all.txt
P_DIST_LINES=2
P_DIST_SHA256=$(sha256sum <"$LOG31/new-image-dist-all.txt" | cut -d' ' -f1)
LEDGER_VERSION=41
PINS_GATE=GO
PINS_PROTECTION=enabled
PINS_EXCEPTED=2
PINS_STALE=5be0a71740b7,d4ac5ecf74db
PINS_EXCEPTIONS_SHA256=$(sha256sum <"$H/ws/.st-image-pins/exceptions.json" | cut -d' ' -f1)
# KIT_HEAD=$(git -C "$KITDIR" rev-parse HEAD)
# P_DIST_MATCHES_RUNNING=yes
# DB_BYTES=$(stat -c %s "$H/db/db.sqlite")
# DB_WAL_BYTES=$(stat -c %s "$H/db/db.sqlite-wal")
# WORKSPACE_ROOT_FREE_BYTES=x
# WORKSPACE_ROOT_SIZE_BYTES=$(df -B1 --output=size "$H/ws" | tail -n 1 | tr -d ' ')
# LOCAL_BACKUPS=2026-12-04T08-17-01-759Z:v40,pre-r31-f490b59-x:no-manifest
# GITHUB_AUTH=token
# GITHUB_QUOTA_REMAINING=4990
# GITHUB_QUOTA_LIMIT=5000
# GITHUB_QUOTA_RESET=2026-12-04T23:59:00Z"
got=$(grep -v '^# st-ops release-data' "$T/out")
# Free bytes move with the disk: compared by shape only.
[[ $(grep -v FREE_BYTES <<<"$got") == "$(grep -v FREE_BYTES <<<"$want")" ]] && ok || ko "release-data block: $(diff <(echo "$want") <(echo "$got"))"
grep -qE '^# WORKSPACE_ROOT_FREE_BYTES=[0-9]+$' "$T/out" && ok || ko "free bytes"
grep -q "$TOKEN" "$T/out" "$T/err" && ko "release-data printed the token" || ok
[[ $(snapshot) == "$before" ]] && ok || ko "release-data wrote something: $(diff <(echo "$before") <(snapshot) | head -5)"
[[ ! -e $H/db/db.sqlite-shm && ! -e $H/db/db.sqlite-journal ]] && ok || ko "release-data opened the live database from the host"
# Docker: the one inspect and the three fixed execs; never the container's Env, never another verb.
grep -vE "^(inspect --format .* shared-terminal-app-1|exec $APP (printenv DB_PATH|node dist/imagePinsCli.js status|node --disable-warning=ExperimentalWarning -e))$" "$T/docker.log" &&
	ko "release-data ran another docker command" || ok
grep -q 'Env' "$T/docker.log" && ko "release-data read the container's Env" || ok
# The ledger script: read-only, .all() only, no PRAGMA, no write.
grep -q 'readOnly: true' "$T/ledger.js" && ! grep -qiE 'pragma|\.get\(|\.run\(|\.exec\(|insert|update|delete' "$T/ledger.js" && ok ||
	ko "ledger script is not plainly read-only: $(cat "$T/ledger.js")"
# The output pastes into a release file as is: the propose parser reads it.
# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
(source "$here/lib/st-ops-lib.sh"; data_value "$T/out" FROM '^[0-9a-f]{40}$') >/dev/null && ok || ko "FROM readable by data_value"
# Only the release data's keys are KEY=value lines: the rest are comments, which no data parser reads.
[[ $(grep -vE '^#' "$T/out" | cut -d= -f1 | tr '\n' ' ') == "FROM FROM_IMAGE P_DIST_FILE P_DIST_LINES P_DIST_SHA256 LEDGER_VERSION PINS_GATE PINS_PROTECTION PINS_EXCEPTED PINS_STALE PINS_EXCEPTIONS_SHA256 " ]] &&
	ok || ko "release data keys only, in order: $(grep -vE '^#' "$T/out" | cut -d= -f1 | tr '\n' ' ')"

# Without the token: the public way and its quota.
rm "$tok"
expect_rc 0 "release-data public" st qa release-data
expect_out "^# GITHUB_AUTH=public$" "public way named"
expect_out "^# GITHUB_QUOTA_REMAINING=34$" "public quota"
expect_out "^# GITHUB_QUOTA_LIMIT=60$" "public limit"
# A rejected token: named, no quota invented.
printf '%s\n' "$TOKEN" >"$tok"; chmod 0600 "$tok"; echo reject >"$T/gh-mode"
expect_rc 1 "release-data with a rejected token" st qa release-data
expect_out "^# GITHUB_AUTH=token$" "token way named"
expect_out "^# GITHUB_QUOTA_REMAINING=unknown$" "no quota invented"
expect_out "release-data: GITHUB_QUOTA_REMAINING: github: token rechazado" "reason on stderr"
rm -f "$T/gh-mode"
chmod 0644 "$tok"
expect_rc 1 "release-data with a bad token file" st qa release-data
expect_out "^# GITHUB_AUTH=unknown$" "bad token file: way unknown"
expect_out "release-data: GITHUB_AUTH: github: .* rechazado" "bad token file: reason"
chmod 0600 "$tok"

# rd_case <label> <key> <reason regex> [<unknowns>]: that value unknown with its reason, the rest still read, exit 1.
rd_case() {
	expect_rc 1 "release-data: $1" st qa release-data
	expect_out "^$2=unknown$" "$1: $2 unknown"
	expect_out "release-data: $2: .*$3" "$1: reason"
	expect_out "release-data: ${4:-1} value\(s\) unknown" "$1: count of unknowns"
	expect_out "^PINS_GATE=GO$" "$1: the rest is still read"
}
mv "$H/ws/.st-image-pins/exceptions.json" "$T/exc.json"
rd_case "exceptions file missing" PINS_EXCEPTIONS_SHA256 "no .*exceptions.json"
mv "$T/exc.json" "$H/ws/.st-image-pins/exceptions.json"
# FROM: the last done request's target, and that request's dist running — else unknown. No git status: an index
# the reader cannot open (on the host: the kit's 04 leaves .git/index root's 0600) still gives FROM.
chmod 000 "$H/co/.git/index"
expect_rc 0 "release-data with an unreadable index" st qa release-data
expect_out "^FROM=$co_head$" "unreadable index: FROM still read"
chmod 0644 "$H/co/.git/index"
git -C "$H/co" -c user.name=t -c user.email=t@t commit -q --allow-empty -m later
rd_case "checkout ahead of the last done request" FROM "is not the target of the last request closed done"
git -C "$H/co" reset -q --hard "$co_head"
chmod 0775 "$H/co"
rd_case "group-writable root checkout" FROM "is root's but group/other-writable"
chmod 0755 "$H/co"
# The host's checkout belongs to the host user (on the host: 775/775/664): git runs as that owner through setpriv, never
# as root. A fake stat reports uid/gid 1234 for the checkout (the tests cannot chown; 5678 for .git/config when
# $T/co-config-other exists); a fake setpriv records its argv and runs the rest.
cat >"$T/fakebin/stat" <<EOF
#!/bin/bash
if [[ -e $T/co-owner && \$1 == -c && \${*: -1} == $H/co* ]]; then
	id=1234; [[ -e $T/co-config-other && \${*: -1} == $H/co/.git/config ]] && id=5678
	f=\${2//%u/\$id}; f=\${f//%g/\$id}
	exec /usr/bin/stat -c "\$f" "\${@:3}"
fi
exec /usr/bin/stat "\$@"
EOF
cat >"$T/fakebin/setpriv" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/setpriv.log"
[[ -e $T/setpriv-fail ]] && { echo "setpriv: setresuid failed" >&2; exit 1; }
while [[ \$1 != -- ]]; do shift; done
shift
exec "\$@"
EOF
chmod +x "$T/fakebin/stat" "$T/fakebin/setpriv"
touch "$T/co-owner"; chmod 0775 "$H/co" "$H/co/.git"; chmod 0664 "$H/co/.git/config"; : >"$T/setpriv.log"
expect_rc 0 "release-data with the checkout of another user" st qa release-data
expect_out "^FROM=$co_head$" "another owner: FROM read"
# Every git on the checkout went through setpriv with the owner's numeric ids and no groups, in a clean environment.
sp='^--reuid=1234 --regid=1234 --clear-groups -- '
gitenv='env -i PATH=[^ ]+ HOME=/nonexistent LC_ALL=C GIT_OPTIONAL_LOCKS=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c safe.directory=[^ ]+ -c core.fsmonitor=false -C [^ ]+ '
grep -qE "${sp}true$" "$T/setpriv.log" && grep -qE "${sp}${gitenv}rev-parse HEAD$" "$T/setpriv.log" &&
	[[ $(wc -l <"$T/setpriv.log") == 2 ]] &&
	ok || ko "git as the owner: $(cat "$T/setpriv.log")"
touch "$T/setpriv-fail"
rd_case "setpriv cannot drop" FROM "setpriv could not drop to uid 1234 gid 1234"
rm "$T/setpriv-fail"
echo "ST_OPS_SETPRIV=/nonexistent/setpriv" >>"$T/st-extra.sh"; : >"$T/setpriv.log"
rd_case "no setpriv" FROM "no setpriv .*not run as root"
[[ ! -s $T/setpriv.log ]] && ok || ko "no setpriv: something ran"
sed -i '$d' "$T/st-extra.sh"
touch "$T/co-config-other"; : >"$T/setpriv.log"
rd_case ".git/config of another owner" FROM "must have the owner of"
[[ ! -s $T/setpriv.log ]] && ok || ko ".git/config of another owner: something ran"
rm "$T/co-owner" "$T/co-config-other" "$T/fakebin/stat" "$T/fakebin/setpriv"
chmod 0755 "$H/co" "$H/co/.git"; chmod 0644 "$H/co/.git/config"
echo 'changed' >>"$CR/app/dist/index.js"
expect_rc 1 "release-data with another dist running" st qa release-data
expect_out "^# P_DIST_MATCHES_RUNNING=no$" "dist mismatch reported (a value, not unknown)"
expect_out "^FROM=unknown$" "dist mismatch: FROM not claimed"
expect_out "release-data: FROM: the running dist is not proven" "dist mismatch: reason"
sed -i '$d' "$CR/app/dist/index.js"
mv "$CR/app/dist" "$T/dist.bak"
expect_rc 1 "release-data with no readable running dist" st qa release-data
expect_out "^# P_DIST_MATCHES_RUNNING=unknown$" "unreadable dist: unknown"
mv "$T/dist.bak" "$CR/app/dist"
# The ledger: max(version) must be the row count (01's rule); a failed read is unknown.
touch "$T/ledger-gap"
rd_case "ledger with a gap" LEDGER_VERSION "max version 41 but 40 rows"
rm "$T/ledger-gap"
touch "$T/ledger-fail"
rd_case "ledger read fails" LEDGER_VERSION "could not read schema_migrations"
rm "$T/ledger-fail"
mv "$H/ws/.backups" "$T/backups.bak"; mkdir -p "$H/ws/.backups/st-control-x"
expect_rc 0 "release-data with no backup" st qa release-data
expect_out "^# LOCAL_BACKUPS=none$" "no backup: none"
rm -r "$H/ws/.backups"; mv "$T/backups.bak" "$H/ws/.backups"
# Pins: no stale exception is the word none; NO-GO is a value; a broken gate is unknown.
sed -i 's/"staleExceptions":\[.*\]}/"staleExceptions":[]}/' "$T/pins.json"
expect_rc 0 "release-data with no stale exception" st qa release-data
expect_out "^PINS_STALE=none$" "no stale exception: none"
sed -i 's/"gate":"GO"/"gate":"NO-GO"/' "$T/pins.json"; echo 1 >"$T/pins.rc"
expect_rc 0 "release-data with pins NO-GO" st qa release-data
expect_out "^PINS_GATE=NO-GO$" "NO-GO reported"
echo 2 >"$T/pins.rc"
expect_rc 1 "release-data with images:pins failing" st qa release-data
expect_out "^PINS_GATE=unknown$" "failed gate is unknown"
sed -i 's/"gate":"NO-GO"/"gate":"GO"/' "$T/pins.json"; rm "$T/pins.rc"
# The app container stopped, or host.conf missing: what comes from them is unknown, the rest is read.
touch "$T/rd-stopped"
expect_rc 1 "release-data with the app stopped" st qa release-data
expect_out "release-data: FROM_IMAGE: shared-terminal-app-1 is not running" "stopped app: reason"
expect_out "^LEDGER_VERSION=unknown$" "stopped app: ledger unknown"
expect_out "^# KIT_HEAD=[0-9a-f]{40}$" "stopped app: kit still read"
rm "$T/rd-stopped"
mv "$ST_OPS_KIT_ETC/host.conf" "$T/host.conf"
cp "$T/host.conf" "$KITDIR/host.conf"   # the old place, inside the kit's tree: not read
expect_rc 1 "release-data without host.conf" st qa release-data
rm "$KITDIR/host.conf"
expect_out "release-data: FROM: no $ST_OPS_KIT_ETC/host.conf$" "no host.conf: names the kit's data dir"
expect_out "release-data: FROM: no .*host.conf" "no host.conf: FROM reason"
expect_out "^FROM_IMAGE=unknown$" "no host.conf: no container"
mv "$T/host.conf" "$ST_OPS_KIT_ETC/host.conf"
printf 'ST_DIR=%s\nAPP_CONTAINER=$(id)\n' "$H/co" >"$ST_OPS_KIT_ETC/host.conf.bad"
mv "$ST_OPS_KIT_ETC/host.conf" "$T/host.conf"; mv "$ST_OPS_KIT_ETC/host.conf.bad" "$ST_OPS_KIT_ETC/host.conf"
expect_rc 1 "release-data with a host.conf value that is not a plain name" st qa release-data
expect_out "release-data: FROM_IMAGE: .*invalid APP_CONTAINER" "host.conf value refused, never evaluated"
mv "$T/host.conf" "$ST_OPS_KIT_ETC/host.conf"
# 7P·2: a newer request closed `accepted-with-failure verify` is the origin, with the same proofs, and says so; one
# whose acceptance failed after accept does not count.
idACC=20261205T100000Z-${co_head:0:12} idACF=20261205T110000Z-${two:0:12}
rdreq "$idACC" "accepted-with-failure verify" "$co_head" "$LOG31"
mkdir "$RD_STATE/requests/$idACC/accepted"; echo 546 >"$RD_STATE/requests/$idACC/accepted/bug"
expect_rc 0 "release-data from an accepted request" st qa release-data
expect_out "^FROM=$co_head$" "accepted origin: FROM"
expect_out "^P_DIST_FILE=$LOG31/new-image-dist-all.txt$" "accepted origin: P_DIST"
expect_out "^# FROM_ACCEPTED=$idACC verify-fail bug=546$" "accepted origin: FROM_ACCEPTED"
rdreq "$idACF" "failed acceptance" "$two" "$LOG32"
mkdir "$RD_STATE/requests/$idACF/accepted"; echo 547 >"$RD_STATE/requests/$idACF/accepted/bug"
expect_rc 0 "release-data with a later failed acceptance" st qa release-data
expect_out "^# FROM_ACCEPTED=$idACC verify-fail bug=546$" "failed acceptance after accept does not count"
# #1788: a newer request closed `failed acceptance` whose acceptance the owner accepted is the origin, with the same proofs.
idAAF=20261205T120000Z-${co_head:0:12}
rdreq "$idAAF" "failed acceptance" "$co_head" "$LOG31"
mkdir "$RD_STATE/requests/$idAAF/accepted"; echo 1787 >"$RD_STATE/requests/$idAAF/accepted/bug"; echo acceptance >"$RD_STATE/requests/$idAAF/accepted/step"
expect_rc 0 "release-data from an accepted failed acceptance" st qa release-data
expect_out "^FROM=$co_head$" "accepted acceptance: FROM"
expect_out "^P_DIST_FILE=$LOG31/new-image-dist-all.txt$" "accepted acceptance: P_DIST"
expect_out "^# P_DIST_MATCHES_RUNNING=yes$" "accepted acceptance: the running dist is checked"
expect_out "^# FROM_ACCEPTED=$idAAF acceptance-fail bug=1787$" "accepted acceptance: FROM_ACCEPTED"
rm -r "${RD_STATE:?}/requests/$idAAF"
rm -r "${RD_STATE:?}/requests/$idACC" "${RD_STATE:?}/requests/$idACF"
expect_rc 0 "release-data from a done request" st qa release-data
expect_no "FROM_ACCEPTED" "no FROM_ACCEPTED from a request closed done"
expect_rc 2 "release-data takes no arguments" st qa release-data x
expect_rc 2 "release-data needs a known key" st other release-data
rm -f "$T/st-extra.sh" "$tok" "$ST_OPS_KIT_ETC/host.conf"
conf on

# ── Read-only identities: the `read` column ──
RID=20261227T100000Z-aaaaaaaaaaaa
nreq=$(find "$ST_OPS_STATE/requests" -mindepth 1 -maxdepth 1 | wc -l)
: >"$T/kit.log"
expect_rc 0 "read identity: status" st ro status
expect_rc 0 "read identity: help" st ro help
for v in propose "preflight $RID" "approve $RID 1" "step $RID backup" "verify $RID" "cancel $RID" "accept-request $RID 5" \
	"accept $RID 1" "chain $RID" "rollback $RID 1" "restore-test $RID" "auto-rollback $RID 1" "close $RID 1" "kit-update $base 1" \
	"session-image $base 1" "settle $RID 1" cleanup-plan "cleanup 0123456789ab 1" deploy-now; do
	# shellcheck disable=SC2086 # the verb and its words
	expect_rc 2 "read identity refused: $v" st ro $v </dev/null
	expect_out "^ERROR denied: identity ro is read-only: ${v%% *} is not one of its verbs" "read identity: $v names the refusal"
done
expect_rc 2 "read identity with an agent refused: step" st roag step "$RID" backup
expect_out "^ERROR denied: identity ro-ag is read-only" "read identity with an agent: refusal"
expect_rc 2 "read identity with an agent refused: preflight with its message" st roag preflight "$RID" 77
[[ $(find "$ST_OPS_STATE/requests" -mindepth 1 -maxdepth 1 | wc -l) == "$nreq" && ! -s $T/kit.log ]] && ok ||
	ko "a refused read identity left a request or ran the kit"
grep -q "ident=ro verb=propose .*code=denied" "$T/audit.log" && ok || ko "the refusal of a read identity is audited"
cp "$ST_OPS_ETC/identities" "$T/identities.keep"
for line in "read extra" "qa qa" "read read" "READ" "qa read read"; do
	printf 'ro %s %s\n' "$(fp ro)" "$line" >"$ST_OPS_ETC/identities"
	expect_rc 2 "identities: [$line] after the fingerprint is refused" st ro status
	expect_out "^ERROR denied: bad (identities line|agent name)" "identities: [$line] refusal"
done
cp "$T/identities.keep" "$ST_OPS_ETC/identities"

# ── diag ──
ROS=$T/state-ro
mkdir -m 0700 "$ROS"
echo "ST_OPS_STATE=$ROS" >"$T/st-extra.sh"
printf 'ST_DIR=%s\nAPP_CONTAINER=shared-terminal-app-1\n' "$H/co" >"$ST_OPS_KIT_ETC/host.conf"
expect_rc 2 "diag without DIAG_MAX_LINES" st ro diag containers
expect_out "^ERROR conf: diag needs DIAG_MAX_LINES" "diag: its cap is the host's"
CONF_EXTRA=DIAG_MAX_LINES=5000x conf on
expect_rc 2 "DIAG_MAX_LINES must be a number" st ro status
CONF_EXTRA=DIAG_MAX_LINES=5 conf on
expect_rc 2 "diag without a topic" st ro diag
expect_out "containers \| units \| disk" "diag lists its topics"
expect_rc 2 "diag: a topic not on the list" st ro diag env
mkdir -p "$T/dockerroot"
printf '%s\n' '2026-12-27T10:00:01Z boot' 'JWT_SECRET=leakedvalue1' 'Authorization: Bearer abcdefghijklmnop' \
	'line 4' 'line 5' 'line 6' 'line 7' 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 last' >"$T/applog"
cat >"$T/fakebin/docker" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/docker.log"
case \$1 in
ps) [[ \$# == 4 && \$2 == -a && \$3 == --format && \$4 == '{{.Names}}\t{{.Image}}\t{{.Status}}' ]] || exit 9
	for i in 1 2 3 4 5 6 7; do printf 'c%s\timg\tUp 2 hours\n' "\$i"; done
	echo 'evil	img	Exited (1) DB_PASSWORD=hunter2' ;;
logs) [[ \$# == 5 && \$2 == --tail && \$4 == --timestamps && \$5 == shared-terminal-app-1 ]] || exit 9
	[[ -e $T/logs-fail ]] && { echo "Error: No such container" >&2; exit 1; }
	tail -n "\$3" "$T/applog" ;;
info) echo "$T/dockerroot" ;;
inspect) echo "$APP $IMG true 4242 $H/ws" ;;
*) exit 9 ;;
esac
EOF
cat >"$T/fakebin/systemctl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/systemctl.log"
echo 'st-ops-chain-x.service loaded failed failed st-ops chain'
EOF
chmod +x "$T/fakebin/docker" "$T/fakebin/systemctl"
: >"$T/docker.log"
expect_rc 0 "diag containers" st ro diag containers
expect_line "c1	img	Up 2 hours" "diag containers: name, image, status"
expect_line "diag: cut at 5 lines (3 more)" "diag containers: the line cap"
expect_no "c6" "diag containers: nothing past the cap"
[[ $(cat "$T/docker.log") == "ps -a --format {{.Names}}\t{{.Image}}\t{{.Status}}" ]] && ok || ko "diag containers ran another docker command: $(cat "$T/docker.log")"
CONF_EXTRA=DIAG_MAX_LINES=50 conf on
expect_rc 0 "diag containers (all)" st ro diag containers
expect_line "evil	img	Exited (1) DB_PASSWORD=[redacted]" "diag containers: a secret in a status is redacted"
expect_no "hunter2" "diag containers: no secret"
expect_rc 0 "diag units" st ro diag units
expect_out "^st-ops-chain-x.service loaded failed" "diag units: the list"
[[ $(cat "$T/systemctl.log") == "list-units --all --plain --no-legend --no-pager st-ops-chain-* st-kit-*" ]] && ok || ko "diag units: argv $(cat "$T/systemctl.log")"
expect_rc 2 "diag units takes no argument" st ro diag units x
expect_rc 0 "diag disk" st ro diag disk
expect_out "^Mounted on +1B-blocks" "diag disk: df in bytes"
expect_no "not measured" "diag disk: workspaces and docker root measured"
CONF_EXTRA=DIAG_MAX_LINES=5 conf on
: >"$T/docker.log"
expect_rc 0 "diag backend-log" st ro diag backend-log
[[ $(cat "$T/docker.log") == "logs --tail 5 --timestamps shared-terminal-app-1" ]] && ok || ko "backend-log: argv $(cat "$T/docker.log")"
[[ $(wc -l <"$T/out") == 5 ]] && ok || ko "backend-log: the last 5 lines: $(cat "$T/out")"
expect_line "token [redacted] last" "backend-log: a GitHub token redacted"
expect_rc 0 "diag backend-log 3" st ro diag backend-log 3
expect_line "line 6" "backend-log 3: the last 3"
expect_no "line 5" "backend-log 3: only 3"
expect_rc 0 "diag backend-log 5" st ro diag backend-log 5
for n in 6 0 x 99999; do expect_rc 2 "diag backend-log $n refused" st ro diag backend-log "$n"; done
CONF_EXTRA=DIAG_MAX_LINES=8 conf on
expect_rc 0 "diag backend-log 8" st ro diag backend-log 8
expect_line "JWT_SECRET=[redacted]" "backend-log: a key=value secret redacted"
expect_line "Authorization: [redacted]" "backend-log: a header redacted"
expect_no "leakedvalue1|abcdefghijklmnop|ghp_" "backend-log: no secret"
touch "$T/logs-fail"
expect_rc 2 "diag backend-log with docker failing" st ro diag backend-log
expect_out "^Error: No such container$" "backend-log: docker's own error, through the filter"
expect_out "^ERROR diag: docker answered rc=1$" "backend-log: the failure"
rm "$T/logs-fail"
mv "$ST_OPS_KIT_ETC/host.conf" "$T/host.conf.keep"
expect_rc 2 "diag backend-log without host.conf" st ro diag backend-log
expect_out "^ERROR diag: no .*host.conf" "backend-log: names the missing host.conf"
mv "$T/host.conf.keep" "$ST_OPS_KIT_ETC/host.conf"
# diag log: a request with its LOG, the files on the list and the ones that are not.
CONF_EXTRA=DIAG_MAX_LINES=5 conf on
LOG40=$ST_OPS_LOG_BASE/st-deploy-r40-abcdef0-20261227T100000Z
ID40=20261227T100000Z-abcdef012345 ID41=20261227T110000Z-abcdef012345 ID42=20261227T120000Z-abcdef012345
mkdir -p "$LOG40" "$ROS/requests/$ID40" "$ROS/requests/$ID41" "$ROS/requests/$ID42"
printf 'step %s\n' 1 2 3 4 5 6 7 8 9 >"$LOG40/04-deploy.out"
echo 'curl https://kit:pa55word@example.org/x' >>"$LOG40/04-deploy.out"
echo 'SECRET=x' >"$LOG40/host.conf"; echo 'JWT_SECRET' >"$LOG40/env-full-before.txt"; echo x >"$LOG40/run.conf"
ln -s /etc/hostname "$LOG40/up.log"
echo "$LOG40" >"$ROS/requests/$ID40/log"
echo "$T/elsewhere/st-deploy-r40-abcdef0-20261227T100000Z" >"$ROS/requests/$ID41/log"
for i in "$ID40" "$ID41" "$ID42"; do printf 'st-ops kit request v1\nid: %s\nkit-head: %s\n' "$i" "$(git -C "$KITDIR" rev-parse HEAD)" >"$ROS/requests/$i/request.txt"; done
rosnap() { find "$ROS" "$ST_OPS_LOG_BASE" -printf '%p %s %m %T@\n' | sort; find "$ROS" "$ST_OPS_LOG_BASE" -type f -exec sha256sum {} + | sort; }
before=$(rosnap)
expect_rc 0 "diag log 04-deploy.out" st ro diag log "$ID40" 04-deploy.out
expect_line "curl https://[redacted]@example.org/x" "diag log: credentials in a URL redacted"
expect_line "step 6" "diag log: the last lines"
expect_no "step 5|pa55word" "diag log: within the cap, no secret"
for f in host.conf env-full-before.txt run.conf release.conf src; do
	expect_rc 2 "diag log: $f is not on the list" st ro diag log "$ID40" "$f"
	expect_out "^ERROR usage: diag log: $f is not one of" "diag log: $f refusal"
done
expect_rc 2 "diag log: a file on the list that is a link" st ro diag log "$ID40" up.log
expect_out "^ERROR diag: no up.log in the request's LOG" "diag log: link refused"
expect_rc 2 "diag log: a file on the list not written yet" st ro diag log "$ID40" build.log
expect_rc 2 "diag log: a LOG outside the kit's root" st ro diag log "$ID41" 04-deploy.out
expect_out "^ERROR request: request $ID41 has no valid LOG" "diag log: foreign LOG refused"
expect_rc 2 "diag log: a request without LOG" st ro diag log "$ID42" 04-deploy.out
expect_rc 2 "diag log: no such request" st ro diag log 20261227T130000Z-abcdef012345 04-deploy.out
expect_rc 2 "diag log: a path, not a request id" st ro diag log "$LOG40" 04-deploy.out
[[ $(rosnap) == "$before" ]] && ok || ko "diag wrote something: $(diff <(echo "$before") <(rosnap) | head -5)"

# diag lab-log: the open lab's files (up's, or its newest run's), only with one open, only the list, never a link.
LB=$T/labbase
echo "ST_LAB_BASE=$LB" >>"$T/st-extra.sh"
expect_rc 2 "diag lab-log without a lab" st ro diag lab-log up-boot.log
expect_out "^ERROR lab: no lab is open$" "diag lab-log: needs an open lab"
expect_rc 2 "diag lab-log without a file" st ro diag lab-log
expect_out "^ERROR usage: diag lab-log <file> +\(files: up-restore.log up-boot.log backup.log .* restored-boot.log\)$" "diag lab-log: its list"
for f in manifest-rows.txt snap-migrated.txt schema-before.jsonl db.sqlite .stlab base-image run-20261227T110000Z; do
	expect_rc 2 "diag lab-log: $f is not on the list" st ro diag lab-log "$f"
	expect_out "^ERROR usage: diag lab-log: $f is not one of" "diag lab-log: $f refusal"
done
expect_rc 2 "diag lab-log: a path" st ro diag lab-log ../up-boot.log
expect_rc 2 "diag lab-result without a lab" st ro diag lab-result
expect_out "^ERROR lab: no lab is open$" "diag lab-result: needs an open lab"
expect_rc 2 "diag lab-result takes no argument" st ro diag lab-result out
mkdir -p "$ROS/labs/ab"
expect_rc 2 "diag lab-log: the lab has no directory" st ro diag lab-log up-boot.log
expect_out "^ERROR diag: lab ab has no directory of the kit's in $LB$" "diag lab-log: no directory"
mkdir -p "$LB" "$T/labelsewhere"
ln -s "$T/labelsewhere" "$LB/stlab-ab"
expect_rc 2 "diag lab-log: the lab's directory is a link" st ro diag lab-log up-boot.log
rm "$LB/stlab-ab"
mkdir -m 0755 "$LB/stlab-ab"
echo ab >"$LB/stlab-ab/.stlab"
printf 'boot %s\n' 1 2 3 4 5 6 >"$LB/stlab-ab/up-boot.log"
echo 'JWT_SECRET=leakedvalue2' >>"$LB/stlab-ab/up-boot.log"
expect_rc 2 "diag lab-log: a directory that is not 0700" st ro diag lab-log up-boot.log
chmod 0700 "$LB/stlab-ab"
echo cd >"$LB/stlab-ab/.stlab"
expect_rc 2 "diag lab-log: a directory marked for another lab" st ro diag lab-log up-boot.log
echo ab >"$LB/stlab-ab/.stlab"
expect_rc 0 "diag lab-log up-boot.log" st ro diag lab-log up-boot.log
expect_line "diag: $LB/stlab-ab/up-boot.log, last 5 lines" "diag lab-log: which file"
expect_line "JWT_SECRET=[redacted]" "diag lab-log: through the filter"
expect_no "boot 1|leakedvalue2" "diag lab-log: within the cap, no secret"
ln -s /etc/hostname "$LB/stlab-ab/up-restore.log"
expect_rc 2 "diag lab-log: a file on the list that is a link" st ro diag lab-log up-restore.log
expect_out "^ERROR diag: no up-restore.log in $LB/stlab-ab$" "diag lab-log: link refused"
expect_rc 2 "diag lab-log: a run's file before any run" st ro diag lab-log backup.log
expect_out "^ERROR diag: lab ab has no run yet$" "diag lab-log: no run yet"
mkdir "$LB/stlab-ab/run-20261227T100000Z" "$LB/stlab-ab/run-20261227T110000Z" "$T/labrun"
echo 'old run' >"$LB/stlab-ab/run-20261227T100000Z/backup.log"
echo 'new run' >"$LB/stlab-ab/run-20261227T110000Z/backup.log"
echo 'linked run' >"$T/labrun/backup.log"
ln -s "$T/labrun" "$LB/stlab-ab/run-20261227T120000Z"
mkdir "$LB/stlab-ab/run-x"; echo 'odd run' >"$LB/stlab-ab/run-x/backup.log"
ln -s /etc/hostname "$LB/stlab-ab/run-20261227T110000Z/restore.log"
expect_rc 0 "diag lab-log backup.log" st ro diag lab-log backup.log
expect_line "new run" "diag lab-log: the newest run's"
expect_no "old run|linked run|odd run" "diag lab-log: no older, linked or misnamed run"
expect_rc 2 "diag lab-log: a run's file that is a link" st ro diag lab-log restore.log
expect_rc 2 "diag lab-log: a run's file not written yet" st ro diag lab-log invariants.txt
expect_out "^ERROR diag: no invariants.txt in $LB/stlab-ab/run-20261227T110000Z$" "diag lab-log: names the run"
# diag lab-result: st-ops's record of the newest `lab run` (labs/<name>/<UTC>-run/): outcome, then the end of out.
expect_rc 2 "diag lab-result before any run" st ro diag lab-result
expect_out "^ERROR diag: lab ab has no run yet$" "diag lab-result: no run yet"
LR=$ROS/labs/ab
mkdir "$LR/20261227T100000Z-up" "$LR/20261227T100100Z-run" "$LR/20261227T110000Z-run" "$T/labrec"
echo OK >"$LR/20261227T100000Z-up/outcome"; echo 'up out' >"$LR/20261227T100000Z-up/out"
echo OK >"$LR/20261227T100100Z-run/outcome"; echo 'old run out' >"$LR/20261227T100100Z-run/out"
echo 'FAIL rc=1' >"$LR/20261227T110000Z-run/outcome"
printf 'kit line %s\n' 1 2 3 4 5 >"$LR/20261227T110000Z-run/out"
printf '%s\n' 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' 'RESULT lab FAIL rc=1' >>"$LR/20261227T110000Z-run/out"
echo 'linked out' >"$T/labrec/out"; echo OK >"$T/labrec/outcome"
ln -s "$T/labrec" "$LR/20261227T120000Z-run"
expect_rc 0 "diag lab-result" st ro diag lab-result
expect_line "diag: $LR/20261227T110000Z-run/outcome" "diag lab-result: the newest run's record"
expect_line "FAIL rc=1" "diag lab-result: the outcome, whole"
expect_line "diag: $LR/20261227T110000Z-run/out, last 5 lines" "diag lab-result: which out"
expect_line "RESULT lab FAIL rc=1" "diag lab-result: the end of out"
expect_line "token [redacted]" "diag lab-result: out through the filter"
expect_out "^diag: cut at 5 lines|^kit line 3$" "diag lab-result: out within the cap"
expect_no "kit line 1|ghp_|old run out|up out|linked out" "diag lab-result: within the cap, no older, up or linked record"
rm "$LR/20261227T110000Z-run/outcome"
expect_rc 0 "diag lab-result of a run not ended" st ro diag lab-result
expect_line "diag: $LR/20261227T110000Z-run: no outcome (the run has not ended)" "diag lab-result: a run still going"
ln -s /etc/hostname "$LR/20261227T110000Z-run/outcome"
expect_rc 2 "diag lab-result: an outcome that is a link" st ro diag lab-result
rm "$LR/20261227T110000Z-run/outcome"
mv "$LR/20261227T110000Z-run/out" "$T/labrec/out2"; ln -s "$T/labrec/out2" "$LR/20261227T110000Z-run/out"
expect_rc 2 "diag lab-result: an out that is a link" st ro diag lab-result
expect_out "^ERROR diag: no out in $LR/20261227T110000Z-run$" "diag lab-result: link refused"
rm -r "$ROS/labs" "$LB" "$T/labelsewhere" "$T/labrun" "$T/labrec"
echo "ST_OPS_STATE=$ROS" >"$T/st-extra.sh"

# status: the newest release deployed and whether it may still go back (release_state, as kit-update reads it).
expect_rc 0 "status without a deployed release" st ro status
expect_line "last-deployed: none" "status: no release deployed"
mkdir "$ROS/requests/$ID40/steps" "$ROS/requests/$ID40/steps/deploy.started"
echo OK >"$ROS/requests/$ID40/steps/deploy"
expect_rc 0 "status with an open release" st ro status
expect_line "last-deployed: $ID40 open" "status: the newest deployed (not the newest request), open"
mkdir "$ROS/requests/$ID40/release-closed"
expect_rc 0 "status with a closed release" st ro status
expect_line "last-deployed: $ID40 closed" "status: closed by the owner"
rmdir "$ROS/requests/$ID40/release-closed"
mkdir "$ROS/requests/$ID40/rollback"
expect_rc 0 "status with a rolled-back release" st ro status
expect_line "last-deployed: $ID40 rolled-back" "status: rolled back"
rm -r "$ROS/requests/$ID40/steps" "$ROS/requests/$ID40/rollback"

# ── nightly-status ──
expect_rc 2 "nightly-status without its keys" st ro nightly-status
expect_out "^ERROR conf: nightly-status needs NIGHTLY_SCRIPT, NIGHTLY_STATUS and NIGHTLY_MAX_AGE" "nightly-status: the host's values"
mkdir -p "$up/ops/backup" "$T/nightly"
cp "$here/../backup/st-backup-nas.sh" "$up/ops/backup/"
git -C "$up" add -A && git -C "$up" -c user.name=t -c user.email=t@t commit -q -m backup
cp "$here/../backup/st-backup-nas.sh" "$T/nightly/"
CONF_EXTRA="NIGHTLY_SCRIPT=$T/nightly/st-backup-nas.sh
NIGHTLY_STATUS=$T/nightly/status.json
NIGHTLY_MAX_AGE=93600" conf on
nightly() { # $1 = result, $2 = seconds since the last publication, $3 = message
	printf '{"lastRunAt":"%s","lastResult":"%s","lastMessage":"%s","lastPublished":"2026-12-27T01-00-00-000Z","lastPublishedAt":"%s"}\n' \
		"$(date -u +%FT%TZ)" "$1" "$3" "$(date -u -d "@$(($(date -u +%s) - $2))" +%FT%TZ)" >"$T/nightly/status.json"
}
nightly ok 3600 "published; retention applied"
expect_rc 0 "nightly-status OK" st ro nightly-status
expect_line "NIGHTLY=OK" "nightly-status: verdict"
expect_line "NIGHTLY_LAST_RESULT=ok" "nightly-status: the last result"
expect_line "NIGHTLY_LAST_PUBLISHED=2026-12-27T01-00-00-000Z" "nightly-status: the last published"
expect_line "NIGHTLY_SCRIPT_IS_MAIN=yes" "nightly-status: the installed script is main's"
expect_line "NIGHTLY_MAIN_COMMIT=$(git -C "$up" rev-parse HEAD)" "nightly-status: main's commit"
expect_out "^NIGHTLY_PUBLISHED_AGE_SECONDS=[0-9]+$" "nightly-status: the age"
expect_line "NIGHTLY_FRESH=yes" "nightly-status: fresh"
# The fetch under the st-ops lock (two fetches into the mirror at once fail): held by another operation, the script
# is not compared (unknown, never yes) and nothing waits; the lock is the fetch's only, free again afterwards.
exec 8>"$ROS/st-ops.lock"
flock -n 8
expect_rc 1 "nightly-status while another st-ops operation holds the lock" st ro nightly-status
expect_line "NIGHTLY_SCRIPT_IS_MAIN=unknown" "locked: the script is not compared"
expect_out "^NIGHTLY=FAIL \(another st-ops operation holds the lock: main's ops/backup/st-backup-nas.sh not compared" "locked: the reason"
exec 8>&-
expect_rc 0 "nightly-status once the lock is free" st ro nightly-status
expect_line "NIGHTLY_SCRIPT_IS_MAIN=yes" "the lock free: compared again"
nightly ok 200000 "published; retention applied"
expect_rc 1 "nightly-status: stale" st ro nightly-status
expect_out "^NIGHTLY=FAIL \(no backup published in the last 93600s\)$" "stale: reason"
nightly failed 3600 "rsync failed for token=abc123"
expect_rc 1 "nightly-status: last run failed" st ro nightly-status
expect_line "NIGHTLY_LAST_MESSAGE=rsync failed for token=[redacted]" "failed: its message, filtered"
expect_out "^NIGHTLY=FAIL \(the last run is not ok\)$" "failed: reason"
nightly ok 3600 "ok"
echo '# local edit' >>"$T/nightly/st-backup-nas.sh"
expect_rc 1 "nightly-status: the installed script is not main's" st ro nightly-status
expect_line "NIGHTLY_SCRIPT_IS_MAIN=no" "script differs"
cp "$here/../backup/st-backup-nas.sh" "$T/nightly/"
echo "mirror_fetch() { return 2; }" >>"$T/st-extra.sh"
expect_rc 1 "nightly-status: main cannot be fetched" st ro nightly-status
expect_line "NIGHTLY_SCRIPT_IS_MAIN=unknown" "no fetch: unknown, never yes"
echo "ST_OPS_STATE=$ROS" >"$T/st-extra.sh"
rm "$T/nightly/status.json"
expect_rc 1 "nightly-status: no status.json" st ro nightly-status
expect_out "^NIGHTLY=FAIL \(.*status.json is missing" "no status: reason"
echo 'not json' >"$T/nightly/status.json"
expect_rc 1 "nightly-status: status.json unreadable" st ro nightly-status
ln -sf "$T/nightly/st-backup-nas.sh" "$T/nightly/status.json.link"
CONF_EXTRA="NIGHTLY_SCRIPT=$T/nightly/st-backup-nas.sh
NIGHTLY_STATUS=$T/nightly/status.json.link
NIGHTLY_MAX_AGE=93600" conf on
expect_rc 1 "nightly-status: status.json as a link" st ro nightly-status
CONF_EXTRA="NIGHTLY_SCRIPT=relative/path" conf on
expect_rc 2 "NIGHTLY_SCRIPT must be absolute" st ro status

# ── status: which st-ops runs ──
CONF_EXTRA='' conf on
mkdir -p "$up/ops/st-ops/bin" "$up/ops/st-ops/lib" "$T/inst"
cp "$here/bin/st-ops-dispatch" "$here/bin/st-ops-root" "$up/ops/st-ops/bin/"
cp "$here/lib/st-ops-lib.sh" "$up/ops/st-ops/lib/"
git -C "$up" add -A && git -C "$up" -c user.name=t -c user.email=t@t commit -q -m 'st-ops v1'
v1=$(git -C "$up" rev-parse HEAD)
gc -m 'unrelated'
git -C "$ROS/mirror.git" fetch -q --no-tags "$up" '+refs/heads/main:refs/heads/main'
cp "$here/bin/st-ops-dispatch" "$here/bin/st-ops-root" "$here/lib/st-ops-lib.sh" "$T/inst/"
echo "ST_OPS_STATE=$ROS ST_OPS_LIB=$T/inst" >"$T/st-extra.sh"
expect_rc 0 "status: the version" st ro status
expect_out "^st-ops-version: $v1 \(main's latest st-ops as of [0-9T:-]+Z\)$" "status: the installed st-ops is main's latest"
echo '# v2' >>"$up/ops/st-ops/lib/st-ops-lib.sh"
git -C "$up" -c user.name=t -c user.email=t@t commit -q -am 'st-ops v2'
git -C "$ROS/mirror.git" fetch -q --no-tags "$up" '+refs/heads/main:refs/heads/main'
expect_rc 0 "status: an older st-ops" st ro status
expect_out "^st-ops-version: $v1 \(main has a newer st-ops, $(git -C "$up" rev-parse --short=12 HEAD)," "status: older than main's"
echo '# local' >>"$T/inst/st-ops-dispatch"
expect_rc 0 "status: an st-ops that is no commit of main" st ro status
expect_out "^st-ops-version: unknown \(the installed files are no commit of main" "status: unknown version"
rm "$T/inst/st-ops-dispatch"
expect_rc 0 "status: an installation without the dispatcher" st ro status
expect_out "^st-ops-version: unknown \(no $T/inst/st-ops-dispatch\)$" "status: missing file"
echo "ST_OPS_STATE=$T/state-none ST_OPS_LIB=$T/inst" >"$T/st-extra.sh"
expect_rc 0 "status without a mirror" st ro status
expect_out "^st-ops-version: unknown \(no mirror of main yet" "status: no mirror"
rm -rf "$T/state-none"

# ── status: which container is the deployed app ──
# A docker whose ps applies its label filters to $T/ps-table (image id labels...), as docker does. A lab's container
# is a `docker run` of the image compose built, so it carries that image's project/service labels; only compose's own
# service container has oneoff=False.
cat >"$T/fakebin/docker" <<EOF
#!/bin/bash
[[ \$1 == ps ]] || exit 9
shift
want=()
while ((\$#)); do
	case \$1 in
	--filter) [[ \$2 == label=* ]] || exit 9; want+=("\${2#label=}"); shift 2 ;;
	--format) [[ \$2 == '{{.Image}} {{.ID}}' ]] || exit 9; shift 2 ;;
	*) exit 9 ;;
	esac
done
while read -r img id labels; do
	for w in "\${want[@]}"; do [[ " \$labels " == *" \$w "* ]] || continue 2; done
	echo "\$img \$id"
done <"$T/ps-table"
EOF
chmod +x "$T/fakebin/docker"
echo "ST_OPS_STATE=$ROS" >"$T/st-extra.sh"
ps_compose='shared-terminal-app abc123 com.docker.compose.project=shared-terminal com.docker.compose.service=app com.docker.compose.oneoff=False'
ps_lab='shared-terminal-app lab456 com.docker.compose.project=shared-terminal com.docker.compose.service=app st-ops.lab=1'
printf '%s\n' "$ps_lab" "$ps_compose" >"$T/ps-table"
expect_rc 0 "status: a lab's container listed first" st ro status
expect_line "deployed-app: shared-terminal-app abc123" "status: deployed-app is compose's container, not the lab's"
printf '%s\n' "$ps_lab" >"$T/ps-table"
expect_rc 0 "status: only a lab's container" st ro status
expect_line "deployed-app: not running" "status: a lab's container is not the deployed app"

# ── rollback-check ──
echo "ST_OPS_STATE=$ROS" >"$T/st-extra.sh"
for i in "$ID40" "$ID41" "$ID42"; do printf 'st-ops kit request v1\nid: %s\nkit-head: %s\n' "$i" "$(git -C "$KITDIR" rev-parse HEAD)" >"$ROS/requests/$i/request.txt"; done
: >"$T/kit.log"; : >"$T/kit-etc.log"
expect_rc 0 "rollback-check" st ro rollback-check "$ID40"
[[ $(cat "$T/kit.log") == "rollback.sh --check $LOG40" ]] && ok || ko "rollback-check argv: $(cat "$T/kit.log")"
grep -qx "rollback.sh ST_KIT_ETC=$ST_OPS_KIT_ETC" "$T/kit-etc.log" && ok || ko "rollback-check: the kit gets its data dir"
expect_line "RESULT rollback OK rc=0" "rollback-check: the kit's RESULT"
expect_line "  --check: every gate passed; nothing moved" "rollback-check: the kit's output"
touch "$T/fail-rollback.sh"
expect_rc 1 "rollback-check: a gate refuses" st ro rollback-check "$ID40"
expect_line "RESULT rollback FAIL rc=1" "rollback-check: FAIL passes through"
rm "$T/fail-rollback.sh"; touch "$T/busy-rollback.sh"
expect_rc 3 "rollback-check: BUSY" st ro rollback-check "$ID40"
touch "$T/rb-noresult"
expect_rc 1 "rollback-check: no RESULT line" st ro rollback-check "$ID40"
expect_out "^st-ops: RESULT rollback-check FAIL rc=0 \(the kit printed no RESULT line\)$" "rollback-check: no RESULT is FAIL"
rm "$T/rb-noresult"
: >"$T/kit.log"
expect_rc 2 "rollback-check: a message from an identity without agent" st ro rollback-check "$ID40" 78
expect_out "^ERROR message: identity ro has no agent" "rollback-check: exclusion needs an agent"
msg 78 roag running yes yes
expect_rc 0 "rollback-check: the caller's own running message excluded" st roag rollback-check "$ID40" 78
grep -qx "rollback.sh --check $LOG40 --exclude-message 78" "$T/kit.log" && ok || ko "rollback-check: --exclude-message: $(cat "$T/kit.log")"
msg 79 qa running yes yes
expect_rc 2 "rollback-check: another agent's message" st roag rollback-check "$ID40" 79
expect_out "^ERROR message: message 79 is not proven" "rollback-check: foreign message refused"
: >"$T/kit.log"
expect_rc 2 "rollback-check: a LOG outside the kit's root" st ro rollback-check "$ID41"
expect_rc 2 "rollback-check: no LOG" st ro rollback-check "$ID42"
expect_out "^ERROR request: request $ID42 has no valid LOG" "rollback-check: no LOG refused"
expect_rc 2 "rollback-check: no such request" st ro rollback-check 20261227T130000Z-abcdef012345
expect_rc 2 "rollback-check: bad id" st ro rollback-check x
printf 'st-ops kit request v1\nid: %s\nkit-head: %s\n' "$ID40" "$base" >"$ROS/requests/$ID40/request.txt"
expect_rc 2 "rollback-check: the kit moved since the request" st ro rollback-check "$ID40"
expect_out "^ERROR kit: the kit is not at the request's commit ${base:0:12}" "rollback-check: kit moved refused"
[[ ! -s $T/kit.log ]] && ok || ko "a refused rollback-check ran the kit: $(cat "$T/kit.log")"
printf 'st-ops kit request v1\nid: %s\nkit-head: %s\n' "$ID40" "$(git -C "$KITDIR" rev-parse HEAD)" >"$ROS/requests/$ID40/request.txt"
exec 8>"$ROS/st-ops.lock"
flock -n 8
expect_rc 2 "rollback-check while another st-ops operation runs" st ro rollback-check "$ID40"
expect_out "^ERROR busy" "rollback-check: under the lock"
exec 8>&-
rm -f "$T/st-extra.sh" "$ST_OPS_KIT_ETC/host.conf"
CONF_EXTRA='' conf on

# ── The chain's notice (/etc/st-ops/notify-url) and the automatic rollback (OK r<N>-<sha7>-auto-rollback) ──
cancel_active
: >"$T/n-out"
# Every output of this section is kept: the notify URL must be in none of them.
run() { expect_rc "$@"; cat "$T/out" >>"$T/n-out"; }
# A fake curl for the notice: argv to curl.argv, the -K config to curl.k, the body to curl.data; it answers the HTTP
# code in $T/notify-code (200) or exits with $T/notify-rc.
cat >"$T/fakebin/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/curl.argv"
args=("\$@")
for ((i = 0; i < \${#args[@]}; i++)); do [[ \${args[i]} == -K ]] && cat "\${args[i+1]}" >>"$T/curl.k"; done
cat >>"$T/curl.data"
[[ -f $T/notify-rc ]] && exit "\$(cat "$T/notify-rc")"
printf '%s' "\$(cat "$T/notify-code" 2>/dev/null || echo 200)"
EOF
chmod +x "$T/fakebin/curl"
SECRET_TOPIC='st-topic-Zq8vN3kP0wXy7'
NURL=https://ntfy.example.org/$SECRET_TOPIC
nurl=$ST_OPS_ETC/notify-url
notify_reset() { rm -f "$T/curl.argv" "$T/curl.k" "$T/curl.data" "$T/notify-rc" "$T/notify-code"; }
IMGF=sha256:$(printf 'f%.0s' {1..64})
release_ev() { release "$base" "$two" | sed "s/^FROM_IMAGE=.*/FROM_IMAGE=$IMGF/; s/^LEDGER_VERSION=.*/LEDGER_VERSION=61/"; }
evidence() { echo "ROLLBACK_EVIDENCE=yes image=${1:-$IMGF} ledger=${2:-61} manager-gate=not-needed" >"$T/rt-evidence"; }
upto_backup() { # $1 = request id: preflight, the owner's OK, backup
	sleep 1
	st qa preflight "$1" >/dev/null 2>&1; approve "$1" >/dev/null 2>&1; st qa step "$1" backup >/dev/null 2>&1
}
deploy_fails() { # $1 = request id, $2 = files 04 leaves in the LOG: 04 restarted the app and FAILED
	local f
	for s in offhost rollback-proof; do st qa step "$1" "$s" >/dev/null 2>&1; done
	touch "$T/fail-04"
	st qa step "$1" deploy >/dev/null 2>&1
	rm "$T/fail-04"
	for f in $2; do date -u +%Y-%m-%dT%H:%M:%SZ >"$(cat "$ST_OPS_STATE/requests/$1/log")/$f"; done
}
# The owner's "OK $2" to qa, written $3 (default: right after the release's evidence).
said_ev() {
	next_msg=$((next_msg + 1))
	appr "$next_msg" owner qa request yes "${3:-$(($(cat "$ST_OPS_STATE/requests/$1/steps/rollback-evidence.at" 2>/dev/null || date -u +%s) + 1))}"
	echo "$2" >"$T/appr/$next_msg.code"
	m=$next_msg
}
arc=r7-${two:0:7}-auto-rollback

release_ev | st qa propose >"$T/out" 2>&1
idA=$(new_id)
upto_backup "$idA"
DA=$ST_OPS_STATE/requests/$idA
rm -f "$T/rt-evidence"
run 0 "restore-test without the evidence line" st qa restore-test "$idA"
expect_line "st-ops: no rollback evidence from this run: the automatic rollback is not offered for this release" "no evidence: not offered"
expect_no "auto-rollback" "no evidence: no code offered"
run 0 "result without evidence" st qa result "$idA"
expect_line "rollback-evidence: none (the automatic rollback is not offered)" "result: no evidence"
said_ev "$idA" "$arc" "$(date -u +%s)"
run 2 "auto-rollback without evidence: refused" st qa auto-rollback "$idA" "$m"
expect_out "^ERROR evidence: this release has no rollback evidence .*: the automatic rollback is not offered$" "no evidence, no automatic rollback"
# Evidence of another image, of another ledger, twice, or from a run that failed: none of them is this release's.
for e in "sha256:$(printf 'e%.0s' {1..64}) 61" "$IMGF 62" "$IMGF 61 twice" "$IMGF 61 failed"; do
	read -r eimg eled _ <<<"$e"
	evidence "$eimg" "$eled"
	[[ $e == *twice ]] && cat "$T/rt-evidence" "$T/rt-evidence" >"$T/rt2" && mv "$T/rt2" "$T/rt-evidence"
	[[ $e == *failed ]] && touch "$T/fail-restore"
	run "$([[ $e == *failed ]] && echo 1 || echo 0)" "restore-test with evidence [$e]" st qa restore-test "$idA"
	rm -f "$T/fail-restore"
	[[ ! -e $DA/steps/rollback-evidence ]] && ok || ko "evidence [$e] was recorded"
done
evidence
run 0 "restore-test with this release's evidence" st qa restore-test "$idA"
expect_line "st-ops: rollback evidence recorded: the previous image boots on the migrated copy" "evidence recorded"
expect_out "OK $arc$" "the owner is offered the automatic rollback, with its own code"
run 0 "result with evidence" st qa result "$idA"
expect_line "rollback-evidence: yes · image=$IMGF ledger=61 manager-gate=not-needed" "result shows the evidence"
# An OK without enabling it does not enable it: the deploy's, the rollback's, another release's, an old one.
for other in "r7-${two:0:7}" "r7-${two:0:7}-rollback" "r8-${two:0:7}-auto-rollback" "r7-${three:0:7}-auto-rollback"; do
	said_ev "$idA" "$other"
	run 2 "auto-rollback refused: the owner wrote OK $other" st qa auto-rollback "$idA" "$m"
	expect_out "^ERROR approval: message $m is not the owner's \"OK $arc\" to qa, written after the evidence" "OK $other refused"
done
said_ev "$idA" "$arc" "$(($(cat "$DA/steps/rollback-evidence.at") - 200))"
run 2 "auto-rollback refused: an OK written before the evidence" st qa auto-rollback "$idA" "$m"
run 2 "auto-rollback refused: the message that approved the deploy" st qa auto-rollback "$idA" "$(cat "$DA/approved/message")"
said_ev "$idA" "$arc"
conf off
run 2 "stage 1: auto-rollback refused" st qa auto-rollback "$idA" "$m"
expect_out "^ERROR disabled" "auto-rollback is a write verb"
conf on
run 2 "auto-rollback: an identity without agent" st ops2 auto-rollback "$idA" "$m"
run 2 "auto-rollback: a read identity" st roag auto-rollback "$idA" "$m"
expect_out "^ERROR denied: identity ro-ag is read-only" "auto-rollback: read identity refused"
[[ ! -e $DA/auto-rollback ]] && ok || ko "a refused auto-rollback left a record"
run 0 "auto-rollback with the owner's OK" st qa auto-rollback "$idA" "$m"
mA=$m
run 0 "result: enabled" st qa result "$idA"
expect_out "^auto-rollback: enabled · firmado por la persona \(mensaje $mA\)" "result shows it enabled"
said_ev "$idA" "$arc"
run 2 "auto-rollback twice" st qa auto-rollback "$idA" "$m"
expect_out "^ERROR order: the automatic rollback is already enabled" "once"
# The backend did not come back: the chain rolls back by itself, with --auto, and notifies.
printf '%s\n' "$NURL" >"$nurl"; chmod 0600 "$nurl"
notify_reset
deploy_fails "$idA" "deploy-started.txt backend-down.txt"
logA=$(cat "$DA/log")
: >"$T/kit.log"
run 1 "chain A: the backend did not come back" st qa chain "$idA"
[[ $(grep '^rollback.sh' "$T/kit.log") == "rollback.sh --auto $logA" ]] && ok || ko "the chain runs rollback.sh --auto on the LOG: $(cat "$T/kit.log")"
run 0 "result A" st qa result "$idA"
expect_out "^rollback: OK · automática \(backend caído\) · firmado por la persona \(mensaje $mA\)" "the automatic rollback is recorded, signed by the enabling OK"
expect_out "^chain: stopped: the backend did not come back; automatically rolled back: OK · at [0-9T:-]+Z$" "chain note"
expect_out "^notify: sent \(HTTP 200\)" "the notice was sent"
[[ $(cat "$T/curl.data") == "Shared Terminal r7: el backend no volvió; vuelta automática hecha" ]] && ok || ko "notice text: $(cat "$T/curl.data")"
[[ $(cat "$T/curl.k") == "url = \"$NURL\"" ]] && ok || ko "the URL reaches curl as its config: $(cat "$T/curl.k")"
grep -qF "$SECRET_TOPIC" "$T/curl.argv" && ko "the URL is in curl's argv" || ok
grep -qE -- '(^| )-s( |$)' "$T/curl.argv" && ! grep -qE -- '(^| )-S|--show-error|-v( |$)|--verbose' "$T/curl.argv" && ok || ko "curl runs silent: $(cat "$T/curl.argv")"
run 1 "chain A again: one rollback per request" st qa chain "$idA"
[[ $(grep -c '^rollback.sh' "$T/kit.log") == 1 ]] && ok || ko "the chain rolled back twice"
# Not enabled: nothing moves, the owner is told.
release_ev | st qa propose >"$T/out" 2>&1
idB=$(new_id)
upto_backup "$idB"
evidence
st qa restore-test "$idB" >/dev/null 2>&1
notify_reset
deploy_fails "$idB" "deploy-started.txt backend-down.txt"
: >"$T/kit.log"
run 1 "chain B: the backend did not come back, automatic rollback not enabled" st qa chain "$idB"
grep -q '^rollback.sh' "$T/kit.log" && ko "an OK that did not enable it rolled back" || ok
run 0 "result B" st qa result "$idB"
expect_out "^chain: stopped: the backend did not come back; no automatic rollback \(not enabled\) · at [0-9T:-]+Z$" "not enabled"
[[ $(cat "$T/curl.data") == "Shared Terminal r7: el backend no volvió; sin vuelta automática (no habilitada): decide la persona" ]] && ok || ko "notice B: $(cat "$T/curl.data")"
# Enabled, then a later restore-test without the evidence: disabled.
release_ev | st qa propose >"$T/out" 2>&1
idC=$(new_id)
upto_backup "$idC"
evidence
st qa restore-test "$idC" >/dev/null 2>&1
said_ev "$idC" "$arc"
run 0 "auto-rollback C" st qa auto-rollback "$idC" "$m"
rm -f "$T/rt-evidence"
st qa restore-test "$idC" >/dev/null 2>&1
deploy_fails "$idC" "deploy-started.txt backend-down.txt"
: >"$T/kit.log"
run 1 "chain C: enabled on an evidence that is gone" st qa chain "$idC"
grep -q '^rollback.sh' "$T/kit.log" && ko "rolled back without the evidence" || ok
run 0 "result C" st qa result "$idC"
expect_out "^chain: stopped: the backend did not come back; no automatic rollback \(the evidence it was enabled on is gone\) · at [0-9T:-]+Z$" "evidence gone"
# Enabled, but 04 restarted nothing, or the backend came back: not the case the automatic rollback is for.
for files in "" "deploy-started.txt"; do
	release_ev | st qa propose >"$T/out" 2>&1
	idD=$(new_id)
	upto_backup "$idD"
	evidence
	st qa restore-test "$idD" >/dev/null 2>&1
	said_ev "$idD" "$arc"
	st qa auto-rollback "$idD" "$m" >/dev/null 2>&1
	deploy_fails "$idD" "$files"
	: >"$T/kit.log"
	run 1 "chain D [$files]: deploy FAIL, the backend not reported down" st qa chain "$idD"
	grep -q '^rollback.sh' "$T/kit.log" && ko "rolled back a backend not reported down [$files]" || ok
done
run 0 "result D" st qa result "$idD"
expect_out "^chain: stopped: deploy FAIL after the restart · at [0-9T:-]+Z$" "the backend came back: the owner decides"
# A chain that ends: its notice. The notify-url as the host keeps it, or refused without curl (on A: a stopped chain
# is repeatable).
release_ev | st qa propose >"$T/out" 2>&1
idE=$(new_id)
notify_reset
run 0 "deploy E" upto_deploy "$idE"
run 0 "chain E done" st qa chain "$idE"
[[ $(cat "$T/curl.data") == "Shared Terminal r7: deploy terminado" ]] && ok || ko "notice E: $(cat "$T/curl.data")"
for bad in mode link lines url; do
	notify_reset
	rm -f "$nurl"
	case $bad in
	mode) printf '%s\n' "$NURL" >"$nurl"; chmod 0644 "$nurl" ;;
	link) printf '%s\n' "$NURL" >"$T/nurl-target"; chmod 0600 "$T/nurl-target"; ln -s "$T/nurl-target" "$nurl" ;;
	lines) printf '%s\n%s\n' "$NURL" "$NURL" >"$nurl"; chmod 0600 "$nurl" ;;
	url) printf '%s\n' "$NURL\" -o /tmp/x" >"$nurl"; chmod 0600 "$nurl" ;;
	esac
	run 1 "chain A again with a notify-url [$bad]" st qa chain "$idA"
	run 0 "result A [$bad]" st qa result "$idA"
	expect_out "^notify: not sent: notify-url rejected \(" "notify-url [$bad] rejected"
	[[ ! -e $T/curl.argv ]] && ok || ko "notify-url [$bad]: curl was called"
done
rm -f "$nurl"
printf '%s\n' "$NURL" >"$nurl"; chmod 0400 "$nurl"
notify_reset
echo 6 >"$T/notify-rc"
st qa chain "$idA" >/dev/null 2>&1
run 0 "result A: curl failed" st qa result "$idA"
expect_out "^notify: not sent: curl rc=6" "a failed send is said, without the URL"
notify_reset
echo 500 >"$T/notify-code"
st qa chain "$idA" >/dev/null 2>&1
run 0 "result A: the service answered 500" st qa result "$idA"
expect_out "^notify: not sent: curl rc=0, HTTP 500" "an HTTP error is said"
# The URL is a secret: in no output of this section, no audit line, nothing st-ops keeps.
grep -qF "$SECRET_TOPIC" "$T/n-out" && ko "the notify URL reached an output" || ok
grep -qF "$SECRET_TOPIC" "$T/audit.log" && ko "the notify URL reached the audit" || ok
grep -rqF "$SECRET_TOPIC" "$ST_OPS_STATE" && ko "the notify URL reached st-ops's state" || ok
rm -f "$nurl" "$T/rt-evidence"
cancel_active

# ── The owner's emergency command (st-ops-emergency: estado, reiniciar, volver, restaurar) ──
cancel_active
# Its own state: no request of the sections above.
EMS=$T/state-em
mkdir -m 0700 "$EMS"
echo "ST_OPS_STATE=$EMS" >"$T/st-extra.sh"
# The program itself: root only, and the same fixed paths as st-ops-root.
expect_rc 2 "st-ops-emergency refuses a user that is not root" bash "$here/bin/st-ops-emergency" estado
expect_out "^ERROR usage: sudo /usr/local/lib/st-ops/st-ops-emergency" "not root: it says how to run it"
[[ $(grep -E '^ST_OPS_[A-Z_]+=' "$here/bin/st-ops-emergency") == "$(grep -E '^ST_OPS_[A-Z_]+=' "$here/bin/st-ops-root")" ]] && ok ||
	ko "st-ops-emergency and st-ops-root fix different paths"
# The host: the kit's host.conf, a checkout dir for compose, the app's workspaces with their backups.
EMCO=$T/em-co EMWR=$T/em-wr
mkdir -p "$EMCO" "$EMWR/.backups"
printf 'ST_DIR=%s\nCOMPOSE_PROJECT=stproj\nAPP_SERVICE=app\nAPP_CONTAINER=stproj-app-1\n' "$EMCO" >"$ST_OPS_KIT_ETC/host.conf"
EMIMG=sha256:$(printf 'c%.0s' {1..64})
# docker: inspect answers the image, $T/em-state (running) and the workspaces mount, and the loopback port only while
# the backend is "up" ($T/em-up); restart and compose are logged; $T/em-comes-back makes a restart or an up bring
# the backend back; $T/em-restart-fail and $T/em-restore-fail make those fail.
cat >"$T/fakebin/docker" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/em-docker.log"
case \$1 in
inspect)
	[[ \$2 == --format && \$# == 4 && \$4 == stproj-app-1 ]] || exit 9
	if [[ \$3 == *NetworkSettings* ]]; then [[ -e $T/em-up ]] && echo 43001; exit 0; fi
	echo "$EMIMG|\$(cat "$T/em-state" 2>/dev/null || echo running)|$EMWR" ;;
restart) [[ -e $T/em-restart-fail ]] && exit 1; [[ -e $T/em-comes-back ]] && touch "$T/em-up"; exit 0 ;;
compose)
	echo "compose in \$PWD" >>"$T/em-docker.log"
	[[ \$* == *"npm run restore"* && -e $T/em-restore-fail ]] && { echo "[restore] refused: schema newer than this code"; exit 1; }
	[[ \$* == *"up -d"* && -e $T/em-comes-back ]] && touch "$T/em-up"
	exit 0 ;;
*) exit 9 ;;
esac
EOF
cat >"$T/fakebin/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >>"$T/em-curl.log"
[[ \${*: -1} == http://localhost:43001/health && -e $T/em-up ]] && { printf '{"ok":true}'; exit 0; }
exit 7
EOF
# systemctl list-units: the active deploy units in $T/em-units; $T/em-sysfail makes it fail.
cat >"$T/fakebin/systemctl" <<EOF
#!/bin/bash
[[ -e $T/em-sysfail ]] && exit 1
[[ \$1 == list-units ]] && { cat "$T/em-units" 2>/dev/null; exit 0; }
exit 0
EOF
chmod +x "$T/fakebin/docker" "$T/fakebin/curl" "$T/fakebin/systemctl"
# One run as root runs it after sudo: the program's library, a terminal when $T/em-tty exists, stdin = the answer.
em() {
	(
		set -euo pipefail
		# shellcheck source-path=SCRIPTDIR source=../lib/st-ops-lib.sh
		source "$here/lib/st-ops-lib.sh"
		logger() { echo "$*" >>"$T/audit.log"; }
		em_tty() { [[ -e $T/em-tty ]]; }
		# shellcheck disable=SC2031 # this subshell's own PATH
		PATH="$T/fakebin:$PATH"
		EM_POLL=0 EM_TRIES=2
		tick=$(($(cat "$T/tick" 2>/dev/null || echo 0) + 1)); echo "$tick" >"$T/tick"
		now_epoch() { echo $(($(date -u +%s) + tick)); }
		# shellcheck source=/dev/null
		[[ -f $T/st-extra.sh ]] && source "$T/st-extra.sh"
		SUDO_USER=owneruser st_ops_emergency_main "$@"
	)
}
em_reset() {
	rm -f "$T/em-up" "$T/em-state" "$T/em-comes-back" "$T/em-restart-fail" "$T/em-restore-fail" "$T/em-units" "$T/em-sysfail" "$T/em-tty"
	: >"$T/em-docker.log"
}
em_reset
# One word of four, nothing else: no free command, no path.
for bad in "" "estado extra" "reboot" "restaurar /tmp/x" "volver r7" "sh -c id"; do
	read -r -a w <<<"$bad"
	expect_rc 2 "emergency refuses [$bad]" em "${w[@]}"
	expect_out "^ERROR usage: st-ops-emergency estado \| reiniciar \| volver \| restaurar" "refusal [$bad] lists the four words"
done
[[ ! -s $T/em-docker.log ]] && ok || ko "a refused emergency word ran docker: $(cat "$T/em-docker.log")"
grep -q "ident=emergency:owneruser verb=emergency-invalid .*code=usage" "$T/audit.log" && ok || ko "the audit names the owner and the refusal"

# ── estado ──
touch "$T/em-up"
expect_rc 0 "estado, backend up" em estado
expect_line "contenedor: stproj-app-1 running · imagen cccccccccccc" "estado: container and image"
expect_line "backend: responde (/health)" "estado: health"
expect_line "último pedido: ninguno" "estado: no request yet"
expect_line "último backup verificado en el host: ninguno" "estado: no backup yet"
expect_out "^disco:$" "estado: disk"
rm "$T/em-up"
echo restarting >"$T/em-state"
expect_rc 1 "estado, backend down: exit 1" em estado
expect_line "backend: NO responde (/health)" "estado: the backend does not answer"
expect_line "contenedor: stproj-app-1 restarting · imagen cccccccccccc" "estado: the container's state"
grep -vE '^inspect ' "$T/em-docker.log" && ko "estado ran a docker command other than inspect" || ok
compgen -G "$EMS/ops/*-emergency-*" >/dev/null && ko "estado left a record" || ok

# ── reiniciar ──
em_reset
exec 8>"$EMS/st-ops.lock"
flock -n 8
expect_rc 2 "reiniciar while st-ops holds its lock" em reiniciar
expect_out "^ERROR busy: otra operación de st-ops está corriendo" "reiniciar: the lock"
exec 8>&-
echo 'st-kit-7-04-deploy.service loaded active running deploy' >"$T/em-units"
expect_rc 2 "reiniciar during a deploy unit" em reiniciar
expect_out "^ERROR busy: hay un paso de deploy corriendo \(st-kit-7-04-deploy.service\)" "reiniciar: a deploy unit"
rm "$T/em-units"
touch "$T/em-sysfail"
expect_rc 2 "reiniciar when systemctl cannot say" em reiniciar
expect_out "^ERROR busy: no se pudo leer si hay un paso de deploy corriendo" "reiniciar: unreadable is not nothing"
rm "$T/em-sysfail"
grep -q '^restart' "$T/em-docker.log" && ko "a refused reiniciar restarted the app" || ok
touch "$T/em-comes-back"
expect_rc 0 "reiniciar" em reiniciar
[[ $(grep -c '^restart' "$T/em-docker.log") == 1 ]] && grep -qx 'restart -t 30 stproj-app-1' "$T/em-docker.log" && ok ||
	ko "reiniciar: one docker restart of the app only: $(cat "$T/em-docker.log")"
expect_line "backend: responde de nuevo" "reiniciar: health back"
r=$(find "$EMS/ops" -maxdepth 1 -name "*-emergency-reiniciar" | LC_ALL=C sort | tail -n 1)
[[ $(cat "$r/outcome") == OK && $(cat "$r/by") == emergency:owneruser ]] && ok || ko "reiniciar: its record"
em_reset
expect_rc 1 "reiniciar, the backend does not come back" em reiniciar
expect_out "^backend: sigue sin responder" "reiniciar: says it is still down"
touch "$T/em-restart-fail"
expect_rc 2 "reiniciar, docker restart fails" em reiniciar
expect_out "^ERROR restart: docker restart falló" "reiniciar: the failure"
em_reset

# ── volver ──
expect_rc 2 "volver with no deployed release" em volver
expect_out "^ERROR order: no hay a qué volver: st-ops no desplegó ninguna release" "volver: nothing deployed"
expect_rc 0 "propose X" propose "$base" "$two"
idX=$(new_id)
upto_backup "$idX"
for s in offhost rollback-proof deploy; do st qa step "$idX" "$s" >/dev/null 2>&1; done
logX=$(cat "$EMS/requests/$idX/log")
rbX=r7-${two:0:7}-rollback
: >"$T/kit.log"
expect_rc 2 "volver without a terminal" em volver <<<"$rbX"
expect_out "^ERROR confirm: esta orden se confirma escribiendo en la terminal" "volver: never from a pipe"
touch "$T/em-tty"
expect_rc 2 "volver, another text typed" em volver <<<"r8-${two:0:7}-rollback"
expect_out "ERROR confirm: no coincide: no se tocó nada$" "volver: the text must match"
expect_out "Para seguir, escribí exactamente: $rbX" "volver: it asks for the rollback's code"
expect_out "^volver: r7 \(pedido $idX\) a la imagen protegida" "volver: says what it goes back to"
kit_move
expect_rc 1 "estado with the kit moved (backend down)" em estado
expect_out "^volver: no disponible \(el kit ya no es el de esa release: el pedido $idX está atado al commit [0-9a-f]{12}\)$" "estado: with the kit moved it does not promise volver"
expect_rc 2 "volver with the kit moved" em volver <<<"$rbX"
expect_out "^ERROR kit: el kit no está en el commit del pedido .*Para volver a los datos de un backup: restaurar$" "volver: no rollback with another kit, and it points to restaurar"
git -C "$up" reset -q --hard HEAD~1
mv "$logX/04-deploy.result" "$T/keep-result"
expect_rc 2 "volver while deploy is RUNNING" em volver <<<"$rbX"
expect_out "^ERROR busy: un paso del pedido $idX sigue sin resultado" "volver: a RUNNING step"
mv "$T/keep-result" "$logX/04-deploy.result"
st qa cancel "$idX" >/dev/null 2>&1
expect_rc 0 "propose G (active)" propose "$base" "$two"
idG=$(new_id)
expect_rc 2 "volver of X while G is active" em volver <<<"$rbX"
expect_out "^ERROR pending: el pedido $idG está activo" "volver: not under an active request"
st qa cancel "$idG" >/dev/null 2>&1
mkdir "$EMS/requests/$idX/release-closed"
expect_rc 2 "volver of a closed release" em volver <<<"$rbX"
expect_out "^ERROR order: no hay a qué volver: la persona cerró la release del pedido $idX: ya no tiene vuelta atrás. Para volver a los datos de un backup: restaurar$" "volver: a closed release, and it points to restaurar"
rmdir "$EMS/requests/$idX/release-closed"
grep -q '^rollback.sh' "$T/kit.log" && ko "a refused volver ran the kit" || ok
[[ ! -e $EMS/requests/$idX/rollback-attempts ]] && ok || ko "a refused volver left an attempt"
touch "$T/rb-nomove"
expect_rc 0 "volver: a gate refuses, nothing moves" em volver <<<"$rbX"
expect_out "^volver: OK antes de mover nada: el app no se tocó$" "volver: nothing moved"
rm "$T/rb-nomove"
expect_rc 0 "volver" em volver <<<"$rbX"
[[ $(grep '^rollback.sh' "$T/kit.log" | tail -n 1) == "rollback.sh $logX" ]] && ok ||
	ko "volver: the kit's rollback.sh of the LOG, never --check: $(grep rollback.sh "$T/kit.log")"
expect_out "^volver: OK; el app arrancó con la imagen anterior" "volver: moved"
[[ -e $EMS/requests/$idX/rollback/emergency && $(cat "$EMS/requests/$idX/rollback/by") == emergency:owneruser ]] && ok ||
	ko "volver: the request's rollback record, by the owner at the host"
expect_rc 0 "result X after volver" st qa result "$idX"
expect_out "^rollback: OK · por la persona en el host \(st-ops-emergency volver, emergency:owneruser\)" "result: the rollback came from the host"
expect_rc 2 "volver twice" em volver <<<"$rbX"
expect_out "^ERROR order: no hay a qué volver: la release del pedido $idX ya volvió atrás" "volver: once per release"
grep -q 'verb=emergency-volver' "$T/audit.log" && ok || ko "volver: its audit line"

# ── restaurar ──
em_reset
expect_rc 1 "restaurar with no verified backup on the host" em restaurar
expect_out "^restaurar: no hay en este host un backup verificado" "restaurar: no backup"
expect_out "^Hoja de emergencia, paso «Traer un backup del NAS»: copiar el último publicado .* a $EMWR/.backups/<nombre>/, y después restaurar otra vez.$" "restaurar: no backup, the sheet's step"
grep -q '^compose' "$T/em-docker.log" && ko "restaurar without a backup ran compose" || ok
# E's pre-deploy backup, verified by 02; one that 02 did not verify, and a link, do not count.
BKE=$EMWR/.backups/pre-r7-${two:0:7}-x
mkdir -p "$BKE" "$T/elsewhere-bk"
echo '{"version":2}' >"$BKE/manifest.json"
echo '{"version":2}' >"$T/elsewhere-bk/manifest.json"
touch -d '2026-12-20 10:00' "$BKE/manifest.json"
echo "$BKE" >"$logX/backup-dir.txt"
expect_rc 1 "restaurar: a backup 02 did not verify does not count" em restaurar
touch "$logX/backup-verified"
ln -s "$T/elsewhere-bk" "$EMWR/.backups/2026-12-27T01-00-00-000Z"
printf '{"lastPublished":"2026-12-27T01-00-00-000Z","lastPublishedAt":"2026-12-27T01:10:00Z","lastResult":"ok","lastRunAt":"2026-12-27T01:10:00Z"}\n' >"$T/em-status.json"
CONF_EXTRA="NIGHTLY_STATUS=$T/em-status.json
NIGHTLY_MAX_AGE=93600" conf on
expect_rc 2 "restaurar without a terminal" em restaurar <<<"restaurar pre-r7-${two:0:7}-x"
expect_out "^último backup verificado: pre-r7-${two:0:7}-x · 2026-12-20T10:00:00Z · el backup previo al deploy de r7" "restaurar: a link is never the backup"
expect_out "^  docker compose -p stproj run --rm --no-deps app npm run restore -- /var/shared-terminal/workspaces/.backups/pre-r7-${two:0:7}-x --force$" "restaurar: shows the exact steps"
touch "$T/em-tty"
expect_rc 2 "restaurar, another text typed" em restaurar <<<"restaurar"
expect_out "ERROR confirm: no coincide" "restaurar: the name must be typed"
grep -q '^compose' "$T/em-docker.log" && ko "a refused restaurar ran compose" || ok
# The nightly's published backup, newer, is the one.
rm "$EMWR/.backups/2026-12-27T01-00-00-000Z"
BKN=$EMWR/.backups/2026-12-27T01-00-00-000Z
mkdir "$BKN"
echo '{"version":2}' >"$BKN/manifest.json"
touch -d '2026-12-27 01:05' "$BKN/manifest.json"
touch "$T/em-restore-fail"
expect_rc 1 "restaurar: the backend's restore refuses" em restaurar <<<"restaurar 2026-12-27T01-00-00-000Z"
expect_out "· el backup nocturno, publicado en el NAS$" "restaurar: the newest verified one"
expect_out "^Se pierde todo lo escrito después del 2026-12-27 a las 01:05 UTC" "restaurar: what is lost, with its date"
expect_out "el backend está detenido: las sesiones y los agentes$" "restaurar: the sessions stop meanwhile"
[[ $(grep -n "^Se pierde" "$T/out" | cut -d: -f1) -lt $(grep -n "^Para seguir" "$T/out" | cut -d: -f1) ]] && ok || ko "restaurar: what is lost comes before the confirmation"
expect_out "^restaurar: falló en «restore»" "restaurar: says where it stopped"
grep -q 'up -d' "$T/em-docker.log" && ko "restaurar went on after a failed restore" || ok
rm "$T/em-restore-fail"
: >"$T/em-docker.log"
touch "$T/em-comes-back"
expect_rc 0 "restaurar" em restaurar <<<"restaurar 2026-12-27T01-00-00-000Z"
[[ $(grep '^compose -p' "$T/em-docker.log") == "compose -p stproj stop app
compose -p stproj run --rm --no-deps app npm run restore -- /var/shared-terminal/workspaces/.backups/2026-12-27T01-00-00-000Z --force
compose -p stproj up -d app" ]] && ok || ko "restaurar: exactly the documented steps, in order: $(grep '^compose' "$T/em-docker.log")"
grep -qx "compose in $EMCO" "$T/em-docker.log" && ok || ko "restaurar: compose runs in the checkout"
expect_line "restaurar: hecho; el backend responde con los datos de 2026-12-27T01-00-00-000Z" "restaurar: done"
r=$(find "$EMS/ops" -maxdepth 1 -name "*-emergency-restaurar" | LC_ALL=C sort | tail -n 1)
[[ $(cat "$r/outcome") == OK && $(cat "$r/backup") == 2026-12-27T01-00-00-000Z ]] && ok || ko "restaurar: its record"
echo 'st-ops-chain-x.service loaded active running chain' >"$T/em-units"
expect_rc 2 "restaurar during the chain" em restaurar <<<"restaurar 2026-12-27T01-00-00-000Z"
em_reset
conf on
rm -f "$ST_OPS_KIT_ETC/host.conf" "$T/st-extra.sh"

# ── The lab (lab up|run|down <name> [<sha>]): the kit's bin/lab.sh, one at a time, never beside production ──
cancel_active
LABS=$ST_OPS_STATE/labs
: >"$T/kit.log"; : >"$T/kit-etc.log"
expect_rc 2 "lab: a read-only identity" st ro lab up ab
expect_out "^ERROR denied: identity ro is read-only" "lab is not a read verb"
conf off
expect_rc 2 "lab: stage 1" st qa lab up ab
expect_out "^ERROR disabled" "lab is a write verb"
conf on
for bad in "up" "up Ab" "up a-b" "up abcdefghijklm" "up ab extra" "sideways ab" "run ab" "run ab 12345" "down"; do
	read -r -a w <<<"$bad"
	expect_rc 2 "lab refuses [$bad]" st qa lab "${w[@]}"
	expect_out "^ERROR usage: lab up <name> \| lab run <name> <sha40> \| lab down <name>" "lab [$bad]: its usage"
done
[[ ! -s $T/kit.log && ! -e $LABS ]] && ok || ko "a refused lab ran the kit or registered a lab"
# Never with a production request active.
expect_rc 0 "propose L" propose "$base" "$two"
idL=$(new_id)
expect_rc 2 "lab up while a production request is active" st qa lab up ab
expect_out "^ERROR pending: request $idL is active: no lab while a production request is" "no lab beside production"
[[ ! -s $T/kit.log && ! -e $LABS/ab ]] && ok || ko "lab up beside production ran the kit or registered"
# …and a lab open stops production: a step of an active request (a lab registered behind st-ops's back, here).
sleep 1
st qa preflight "$idL" >/dev/null 2>&1
approve "$idL" >/dev/null 2>&1
mkdir -p "$LABS/zz" && date -u +%s >"$LABS/zz/at"
: >"$T/kit.log"
expect_rc 2 "step while a lab is open" st qa step "$idL" backup
expect_out "^ERROR lab: lab zz · open since .* is open: close it first \(lab down zz\)$" "step refused with the lab and how to close it"
grep -q '^02-backup' "$T/kit.log" && ko "step ran the kit with a lab open" || ok
rm -r "$LABS/zz"
cancel_active
# up
: >"$T/kit.log"
expect_rc 0 "lab up" st qa lab up ab
[[ $(cat "$T/kit.log") == "lab.sh up ab" ]] && ok || ko "lab up: the kit's argv: $(cat "$T/kit.log")"
grep -qx "lab.sh ST_KIT_ETC=$ST_OPS_KIT_ETC" "$T/kit-etc.log" && ok || ko "lab: the kit gets its data dir"
expect_line "RESULT lab OK rc=0" "lab up: the kit's output passes through"
[[ -f $LABS/ab/at && $(cat "$LABS/ab/by") == qa ]] && ok || ko "lab up: registered, by whom"
r=$(find "$LABS/ab" -mindepth 1 -maxdepth 1 -name '*-up' -type d)
[[ -n $r && $(cat "$r/outcome") == OK && $(cat "$r/by") == qa ]] && ok || ko "lab up: its record"
expect_rc 0 "status with a lab open" st ro status
expect_out "^lab: ab · open since [0-9T:Z-]+ \(0 h\) · \? in /var/tmp/stlab-ab$" "status: the open lab, its age and size"
expect_rc 2 "a second lab while ab is open" st qa lab up cd
expect_out "^ERROR lab: lab ab · open since .* is open: close it first \(lab down ab\)$" "one lab at a time"
expect_rc 2 "propose while a lab is open" propose "$base" "$two"
expect_out "^ERROR lab: lab ab · .* \(lab down ab\)$" "propose refused with the lab open"
# run
: >"$T/kit.log"
expect_rc 2 "lab run of a lab that is not open" st qa lab run cd "$three"
expect_out "^ERROR lab: no lab cd is open \(lab up cd\)$" "run needs the lab"
expect_rc 2 "lab run: a commit off main's first parent" st qa lab run ab "$side"
expect_out "^ERROR provenance" "run: only main"
touch "$T/ci-red-$three"
expect_rc 2 "lab run: CI not green" st qa lab run ab "$three"
expect_out "^ERROR ci" "run: CI green"
rm "$T/ci-red-$three"
[[ ! -s $T/kit.log ]] && ok || ko "a refused lab run ran the kit"
expect_rc 0 "lab run" st qa lab run ab "$three"
[[ $(cat "$T/kit.log") == "lab.sh run ab $three" ]] && ok || ko "lab run: the kit's argv: $(cat "$T/kit.log")"
touch "$T/fail-lab.sh"
expect_rc 1 "lab run FAIL: the kit's rc" st qa lab run ab "$three"
rm "$T/fail-lab.sh"
[[ -d $LABS/ab ]] && ok || ko "a failed run keeps the lab open"
# down
touch "$T/fail-lab.sh"
expect_rc 1 "lab down FAIL" st qa lab down ab
rm "$T/fail-lab.sh"
expect_out "^st-ops: lab ab is still open" "a failed down keeps the lab open"
[[ -d $LABS/ab ]] && ok || ko "a failed down unregistered the lab"
: >"$T/kit.log"
expect_rc 0 "lab down" st qa lab down ab
[[ $(cat "$T/kit.log") == "lab.sh down ab" ]] && ok || ko "lab down: the kit's argv: $(cat "$T/kit.log")"
expect_line "st-ops: lab ab closed; production requests may run again" "lab down: closed"
[[ ! -e $LABS/ab && $(find "$ST_OPS_STATE/labs-closed" -mindepth 2 -maxdepth 2 -name '*-run' | wc -l) == 2 ]] && ok || ko "lab down: the register closed, its records kept"
expect_rc 0 "status after down" st ro status
expect_line "lab: none" "status: no lab"
expect_rc 0 "propose again after the lab is down" propose "$base" "$two"
cancel_active

# ── install.sh grants nothing (static) ──
inst="$here/install.sh"
grep -qE 'install -o root -g root -m 0644 /dev/null "/etc/st-ops/\$f"' "$inst" && ok || ko "key files created empty"
grep -qE '\[\[ -f /etc/st-ops/\$f \]\] \|\|' "$inst" && ok || ko "existing key files never overwritten"
grep -nE 'authorized_keys|identities|allowed_signers' "$inst" | grep -vE '^[0-9]+:\s*#|for f in|grep -c|-e /etc/st-ops/allowed_signers' &&
	ko "install.sh writes a key file" || ok
grep -qx 'WRITE_VERBS=off' "$here/etc/st-ops/st-ops.conf.example" && ok || ko "stage 1 by default"
grep -qE '^KIT_CLONE=' "$here/etc/st-ops/st-ops.conf.example" && ko "the example sets a KIT_CLONE (a host value)" || ok
grep -q 'set KIT_CLONE=' "$inst" && ok || ko "install.sh says when KIT_CLONE is missing"
grep -qE 'usermod|gpasswd|useradd.* -G' "$inst" && ko "install.sh adds groups" || ok
[[ $(grep -vE '^\s*(#|Defaults|$)' "$here/etc/sudoers.d/st-ops") == "st-ops ALL=(root) NOPASSWD: /usr/local/lib/st-ops/st-ops-root" ]] && ok || ko "sudoers: one line"
grep -qF '"$here/bin/st-ops-emergency" /usr/local/lib/st-ops/' "$inst" && ok || ko "install.sh installs the emergency command"
grep -rqF 'st-ops-emergency' "$here/etc" && ko "the repo grants the emergency command a sudo line" || ok
grep -qE '^<usuario> ALL=\(root\) /usr/local/lib/st-ops/st-ops-emergency estado, ' "$here/README.md" && ok || ko "README: the owner's sudo line"

echo "st-ops tests: $pass passed, $fail failed"
((fail == 0))
