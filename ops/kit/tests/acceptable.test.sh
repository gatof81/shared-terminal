#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/acceptable.test.sh — bin/verify-acceptable.txt, the list of 05's failures the owner may accept (st-ops
# `accept-request`, 7P·2), and the codes owner-approval.sh admits. st-ops refuses a malformed list on its own
# (ops/st-ops/test/run.sh); this keeps the list tied to 05: every id is a check 05 runs, once. verify-fail-count
# never on the list: tests/verify.test.sh. Run: bash tests/acceptable.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
L=$HERE/bin/verify-acceptable.txt
V=$HERE/bin/05-verify.sh
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}

# The whole list, comments aside. A fixed copy on purpose: an entry makes a failure acceptable, so adding one has
# to touch this test too (and come with the approval #1246 asks for).
FIXED='runner-log requires=runner-hash'
ENTRIES=$(grep -vE '^(#|$)' "$L")
# Every id 05 reports, the last word of each call (as tests/verify.test.sh reads them).
IDS05=$(grep -E '^[[:space:]]*(chk|chk_tally|acp_slots_check|env_delta_check) ' "$V" | awk '{print $NF}' | tr -d '"')
KEYS=$(awk '{print $1}' <<<"$ENTRIES")
REQS=$(awk -F ' requires=' '{print $2}' <<<"$ENTRIES" | tr ',' '\n')
# in05 <id> — 05 has exactly one check with that id.
in05() { [ "$(grep -cxF "$1" <<<"$IDS05")" = 1 ]; }

ok "the list is the fixed copy above" '[ "$ENTRIES" = "$FIXED" ]'
ok "every line is a comment, empty, or <id> requires=<id>[,<id>…] (ASCII, no CR)" '! LC_ALL=C grep -vxE "(#[ -~]*)?|[a-z0-9][a-z0-9._-]{0,63} requires=[a-z0-9][a-z0-9._-]{0,63}(,[a-z0-9][a-z0-9._-]{0,63})*" "$L"'
ok "every entry is a check of 05, exactly once" '(for i in $KEYS; do in05 "$i" || exit 1; done)'
ok "every backup is a check of 05, exactly once" '(for i in $REQS; do in05 "$i" || exit 1; done)'
ok "no entry twice" '[ -z "$(sort <<<"$KEYS" | uniq -d)" ]'
ok "no backup twice in one entry" '(while read -r e; do [ -z "$(sed "s/.* requires=//" <<<"$e" | tr "," "\n" | sort | uniq -d)" ] || exit 1; done <<<"$ENTRIES")'
ok "no backup is also an entry" '[ -z "$(comm -12 <(sort -u <<<"$KEYS") <(sort -u <<<"$REQS"))" ]'

# owner-approval.sh needs root and the running backend; the shape of the code is approval_code_ok (lib/common.sh).
H=3f9a1c2d9e01 # shape-ok: the 12 hex of an accept code (sample)
code() { bash -c 'source "$1/lib/common.sh"; approval_code_ok "$2"' _ "$HERE" "$1"; }
ok "owner-approval.sh checks the code with approval_code_ok, and nowhere else" '[ "$(grep -c "approval_code_ok" "$HERE/bin/owner-approval.sh")" = 2 ] && grep -qE "^approval_code_ok \"\\\$3\" \|\| usage " "$HERE/bin/owner-approval.sh" && ! grep -qE "=~.*\[0-9a-f\]" "$HERE/bin/owner-approval.sh"'
ok "admits a deploy's code" 'code r45-0a1b2c3 && code r1-abcdef0 && code r9999-0000000'
ok "admits an accepted verify's code" 'code r45-0a1b2c3-verify-fail-${H}-bug901 && code r1-abcdef0-verify-fail-000000000000-bug1 && code r45-0a1b2c3-verify-fail-${H}-bug999999'
ok "admits an accepted acceptance's code (#1788)" 'code r53-0a1b2c3-acceptance-fail-${H}-bug1787 && code r1-abcdef0-acceptance-fail-000000000000-bug1'
ok "admits a rollback's code" 'code r45-0a1b2c3-rollback && code r9999-0000000-rollback'
ok "admits settling a step and closing a release" 'code r45-0a1b2c3-settle && code r45-0a1b2c3-close'
ok "admits enabling the automatic rollback" 'code r45-0a1b2c3-auto-rollback && code r9999-0000000-auto-rollback'
ok "admits a kit update, a session image and a cleanup plan" 'code kit-0a1b2c3 && code img-0a1b2c3 && code clean-$H'
for bad in r45-0a1b2c3-rollbackx r45-0a1b2c3-roll r45-0a1b2c3-Rollback rollback-r45-0a1b2c3 r45-rollback \
	r45-0a1b2c3-rollback-rollback r45-0a1b2c3-verify-fail-${H}-bug901-rollback r45-0a1b2c3-rollback-verify-fail-${H}-bug901 \
	kit-0a1b2c3d kit-0a1b2c img-0A1B2C3 imgs-0a1b2c3 kit-r45-0a1b2c3 clean-3f9a1c2d9e0 clean-3f9a1c2d9e01a clean-${H^^} \
	r45-0a1b2c3-close-rollback r45-0a1b2c3-settled kit-0a1b2c3-rollback \
	r45-0a1b2c3-auto r45-0a1b2c3-autorollback r45-0a1b2c3-rollback-auto r45-0a1b2c3-auto-rollback-rollback \
	r45-0a1b2c3-auto-rollbackx auto-rollback-r45-0a1b2c3 kit-0a1b2c3-auto-rollback; do
	ok "rejects the code [$bad]" '! code "$bad"'
done
for bad in '' r45 r045-0a1b2c3 r0-0a1b2c3 r10000-0a1b2c3 r45-0a1b2c 'r45-0a1b2c3 ' R45-0a1b2c3 r45-0A1B2C3 r45-0a1b2c3d \
	r45-0a1b2c3-verify-fail r45-0a1b2c3-verify-fail-${H} r45-0a1b2c3-verify-fail-${H%?}-bug901 \
	r45-0a1b2c3-verify-fail-${H}2-bug901 r45-0a1b2c3-verify-fail-${H^^}-bug901 \
	r45-0a1b2c3-verify-fail-${H}-bug0 r45-0a1b2c3-verify-fail-${H}-bug1234567 \
	r45-0a1b2c3-verify-fail-${H}-bug r45-0a1b2c3-verify-fail-${H}-bug901x \
	r45-0a1b2c3-acceptance-fail-${H} r45-0a1b2c3-acceptance-fail-${H}-bug0 r45-0a1b2c3-acceptance-${H}-bug901 \
	r45-0a1b2c3-acceptance-fail-${H}-bug901-close r45-0a1b2c3-deploy-fail-${H}-bug901 \
	r45-0a1b2c3-accept-${H}-bug901 r45-0a1b2c3-bug901 'r45-0a1b2c3
r46-0a1b2c3'; do
	ok "rejects the code [$bad]" '! code "$bad"'
done

echo "acceptable tests: $pass passed, $fail failed"
[ "$fail" = 0 ]
