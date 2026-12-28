#!/bin/bash
# shellcheck disable=SC2016 # every check is a single-quoted expression evaluated by ok(), on purpose
# tests/verify.test.sh — how 05-verify reports (#1442): every failure is a chk line with its own, stable id, and
# the step ends with chk_tally. 05 needs root, Docker and a deployed host, so this reads the script; chk and
# chk_tally themselves are tested in ops/test/checks.test.sh, the classification in ops/st-ops/test/run.sh.
# Run: bash tests/verify.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
V=$HERE/bin/05-verify.sh
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}

# The ids, in the order 05 runs them. A fixed copy on purpose: st-ops' list of acceptable failures
# (bin/verify-acceptable.txt, #975) names these, so renaming one, or adding a check without one, has to touch
# this test. The two `.$n` are the n-th PAGES_TEXT / PAGES_ABSENT_TEXT of the release.
# shellcheck disable=SC2034 # read by the quoted checks below
IDS='health-loopback health-public auth-status checkout-head api-version checkout-tree exception-intact
worktree-exception-only worktree-clean running-image image-unchanged-allowed running-dist rollback-tag
probe-tag-gone session-image sessions-identical containers-changed main-claude-procs tmux-panes acp-runner-loops
acp-slots env-file env-container env-compose features-on migrations-applied migrations-complete ledger
migration-drops schema-kept schema-unchanged schema-identical schema-kept-but-drops drops-applied acp-counts
acp-agents-identical fence-column-dropped sessions-count sessions-fence backup-tables capture-files
conversations-retired pins-excepted pins-no-nogo pins-gate-go images-pins pin-tags prune-refused websockets
projects-list projects-archive-route acp-agents-api acp-runtimes acp-running-context acp-max-concurrency
runner-log runner-hash projects-bytes projects-lock pages-bundle pages-text.$n pages-absent.$n verify-fail-count'

# Every call that reports: chk itself and the helpers that report through it. The id is the last word.
CALLS='^[[:space:]]*(chk|chk_tally|acp_slots_check|env_delta_check) '
# shellcheck disable=SC2034 # read by the quoted checks below
GOT=$(grep -E "$CALLS" "$V" | awk '{print $NF}' | tr -d '"' | paste -sd' ')

ok "every check of 05 has its id, in this order (the fixed copy above)" '[ "$GOT" = "$(tr "\n" " " <<<"$IDS" | sed "s/ $//")" ]'
ok "no id twice" '[ -z "$(tr " " "\n" <<<"$GOT" | sort | uniq -d)" ]'
ok "every id is one chk accepts" '! tr " " "\n" <<<"$GOT" | sed "s/\.\$n$/.1/" | grep -vxE "[a-z0-9][a-z0-9._-]{0,63}"'
ok "chk is only ever called at the start of a line (never inside \$(…) or a pipe, where its counts are lost)" '! grep -vE "^[[:space:]]*#" "$V" | grep -E "(^|[^_a-z])chk(_tally)? " | grep -vE "$CALLS" >/dev/null'
ok "05 marks FAIL only through chk: no FAIL= but the initial FAIL=0" '[ "$(grep -cE "(^|[^A-Z_])FAIL=" "$V")" = 1 ] && grep -qx "FAIL=0" "$V"'
# What 05 sources marks FAIL too: only chk may, so a helper's `|| FAIL=1` cannot slip in through a library (#1422).
ok "lib/common.sh never assigns FAIL (outside comments)" '! grep -vE "^[[:space:]]*#" "$HERE/lib/common.sh" | grep -E "(^|[^A-Z_])FAIL=" >/dev/null'
ok "ops/lib/checks.sh assigns FAIL only in chk, once" '[ "$(grep -vE "^[[:space:]]*#" "$HERE/../lib/checks.sh" | grep -E "(^|[^A-Z_])FAIL=" | tr -d "\t")" = "FAIL=\$((\${FAIL:-0} + 1))" ]'
ok "05 prints no FAIL of its own: the word appears only in comments, FAIL=0 and the final test" '! grep -nwE "FAIL" "$V" | grep -vE "^[0-9]+:[[:space:]]*#|^[0-9]+:FAIL=0$|^[0-9]+:\[ \"\\\$FAIL\" = 0 \]$"'
ok "05 starts both counts at 0" 'grep -qx "FAIL=0" "$V" && grep -qx "CHK_FAILS=0" "$V"'
ok "chk_tally verify-fail-count is the last check, right before the final test" '[ "$(grep -E "$CALLS" "$V" | tail -1)" = "chk_tally verify-fail-count" ] && [ "$(tail -2 "$V" | paste -sd";")" = "chk_tally verify-fail-count;[ \"\$FAIL\" = 0 ]" ]'
ok "the closing id is never acceptable: not in the kit's list, if there is one" '[ ! -e "$HERE/bin/verify-acceptable.txt" ] || ! grep -qE "^verify-fail-count " "$HERE/bin/verify-acceptable.txt"'

echo "verify tests: $pass passed, $fail failed"
[ "$fail" = 0 ]
