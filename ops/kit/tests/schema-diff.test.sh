#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/schema-diff.test.sh — what restore-test and lab run print of the schema a migration changed (lib/common.sh
# schema_diff over two copy_schema dumps), without root or Docker: added, removed, changed (its SQL before and after),
# no change said in words, a dump that cannot be read said as such, and never a check of the step.
# Run: bash tests/schema-diff.test.sh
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
# shellcheck source=../lib/checks.sh
source "$HERE/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$HERE/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$HERE/lib/common.sh"

# Dumps as copy_schema writes them: one JSON line per object.
cat >"$T/before.jsonl" <<'J'
{"type":"index","name":"idx_msg_topic","sql":"CREATE INDEX idx_msg_topic ON messages(topic_id)"}
{"type":"table","name":"messages","sql":"CREATE TABLE messages (\n  id INTEGER PRIMARY KEY,\n  topic_id INTEGER\n)"}
{"type":"table","name":"old_drafts","sql":"CREATE TABLE old_drafts (id INTEGER PRIMARY KEY)"}
{"type":"table","name":"users","sql":"CREATE TABLE users (id INTEGER PRIMARY KEY)"}
J
cat >"$T/after.jsonl" <<'J'
{"type":"index","name":"idx_msg_topic","sql":"CREATE INDEX idx_msg_topic ON messages(topic_id)"}
{"type":"index","name":"idx_shared_owner","sql":"CREATE INDEX idx_shared_owner ON shared_files(owner)"}
{"type":"table","name":"messages","sql":"CREATE TABLE messages (\n  id INTEGER PRIMARY KEY,\n  topic_id INTEGER,\n  edited_at TEXT\n)"}
{"type":"table","name":"shared_files","sql":"CREATE TABLE shared_files (id INTEGER PRIMARY KEY, owner TEXT)"}
{"type":"table","name":"users","sql":"CREATE TABLE users (id INTEGER PRIMARY KEY)"}
J
OUT=$(schema_diff "$T/before.jsonl" "$T/after.jsonl")
RC=$?
has() { grep -qxF -- "$1" <<<"$OUT"; }
# ── added ──
ok "an added table is named, with its SQL" 'has "  added table shared_files" && has "      CREATE TABLE shared_files (id INTEGER PRIMARY KEY, owner TEXT)"'
ok "an added index is named, with its SQL" 'has "  added index idx_shared_owner" && has "      CREATE INDEX idx_shared_owner ON shared_files(owner)"'
# ── removed ──
ok "a removed table is named, with the SQL it had" 'has "  removed table old_drafts" && has "      CREATE TABLE old_drafts (id INTEGER PRIMARY KEY)"'
# ── changed ──
CH=$(sed -n "/^  changed table messages$/,/^  [a-z]/p" <<<"$OUT")
ok "a changed table is named once" '[ "$(grep -c "^  changed " <<<"$OUT")" = 1 ] && has "  changed table messages"'
ok "its SQL before, line by line" 'sed -n "/^    before:$/,/^    after:$/p" <<<"$CH" | grep -qxF "        topic_id INTEGER" && ! sed -n "/^    before:$/,/^    after:$/p" <<<"$CH" | grep -qF edited_at'
ok "its SQL after, line by line" 'sed -n "/^    after:$/,\$p" <<<"$CH" | grep -qxF "        edited_at TEXT"'
ok "what did not change is not listed" '! grep -qE "(users|idx_msg_topic)$" <<<"$OUT"'
ok "the counts close it" '[ "$(tail -1 <<<"$OUT")" = "  schema: 2 added, 1 removed, 1 changed" ]'
ok "it answers 0" '[ "$RC" = 0 ]'
ok "every line it prints is indented: nothing can pass for a RESULT or a ROLLBACK_EVIDENCE line" '! grep -qvE "^  " <<<"$OUT"'
# ── no change ──
OUT=$(schema_diff "$T/before.jsonl" "$T/before.jsonl")
ok "no change is said in words, and only that" '[ "$OUT" = "  no schema change (4 objects, the same SQL): what a release without a migration leaves" ]'
# ── a dump that cannot be read ──
: >"$T/empty.jsonl"
echo 'not json' >"$T/bad.jsonl"
for c in "$T/missing.jsonl:$T/after.jsonl:before" "$T/before.jsonl:$T/empty.jsonl:after" "$T/before.jsonl:$T/bad.jsonl:after"; do
	IFS=: read -r a b which <<<"$c"
	OUT=$(schema_diff "$a" "$b")
	RC=$?
	ok "an unreadable $which dump ($(basename "$([ "$which" = before ] && echo "$a" || echo "$b")")) is said, never a change, and answers 0" '[ "$RC" = 0 ] && [ "$OUT" = "  schema diff: not available (the $which dump could not be read)" ]'
done
OUT=$(python3() { return 1; } && schema_diff "$T/before.jsonl" "$T/after.jsonl")
ok "python3 failing is said, and answers 0" '[ "$OUT" = "  schema diff: not available (python3 failed)" ]'

# ── the dump ──
DUMP=$(sed -n "/^COPY_SCHEMA_JS=/,/^copy_schema()/p" "$HERE/lib/common.sh")
ok "the dump opens the copy read-only and reads sqlite_master only, never a row" 'grep -qF "readOnly: true" <<<"$DUMP" && [ "$(grep -c "d.prepare(" <<<"$DUMP")" = 1 ] && grep -qF "FROM sqlite_master WHERE name NOT LIKE ?" <<<"$DUMP"'
ok "the same objects as the snapshot's schema lines" '[ "$(grep -oF "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE ? ORDER BY type, name\").all(\"sqlite_%\")" "$HERE/lib/common.sh" | wc -l)" = 2 ]'
ok "it runs in the throwaway container of the copy (copy_run)" 'grep -qxF "copy_schema() { copy_run \"\$1\" -v \"\$2:/db\" -- node --disable-warning=ExperimentalWarning -e \"\$COPY_SCHEMA_JS\" 2>/dev/null; } # <image> <db dir>" "$HERE/lib/common.sh"'

# ── where restore-test and lab run print it ──
line() { grep -nE -- "$2" "$1" | head -1 | cut -d: -f1; }
RT=$HERE/bin/restore-test.sh
ok "restore-test: the restored copy's schema before the migration" '[ "$(line "$RT" "^schema \"\\\$OUT/schema-restored.jsonl\"")" -lt "$(line "$RT" "^migrate \"\\\$OUT/migrate-1.log\"")" ] && [ "$(line "$RT" "^schema \"\\\$OUT/schema-restored.jsonl\"")" -gt "$(line "$RT" "^snap >\"\\\$OUT/snap-restored.txt\"")" ]'
ok "restore-test: the migrated copy's schema after it, then the diff, before the second migration" '[ "$(line "$RT" "^schema \"\\\$OUT/schema-migrated.jsonl\"")" -gt "$(line "$RT" "^migrate \"\\\$OUT/migrate-1.log\"")" ] && [ "$(line "$RT" "^schema_diff \"\\\$OUT/schema-restored.jsonl\" \"\\\$OUT/schema-migrated.jsonl\"$")" -lt "$(line "$RT" "^migrate \"\\\$OUT/migrate-2.log\"")" ]'
LB=$HERE/bin/lab.sh
ok "lab run: the lab's schema before the target boots, the target's after, then the diff" '[ "$(line "$LB" "copy_schema \"\\\$BASE\" \"\\\$LAB_DIR/db\" >\"\\\$OUT/schema-before.jsonl\"")" -lt "$(line "$LB" "boot_on_copy \"\\\$LAB_APP\" \"\\\$TIMG\"")" ] && [ "$(line "$LB" "copy_schema \"\\\$TIMG\" \"\\\$LAB_DIR/db\" >\"\\\$OUT/schema-migrated.jsonl\"")" -gt "$(line "$LB" "snap-migrated.txt\" && test -s")" ] && grep -qxF "	schema_diff \"\$OUT/schema-before.jsonl\" \"\$OUT/schema-migrated.jsonl\"" "$LB"'
ok "never a check: no chk, stop or FAIL on a schema dump or its diff" '! grep -hE "schema(-[a-z]+)?\.jsonl|schema_diff" "$RT" "$LB" | grep -E "chk |stop |FAIL" >/dev/null'

echo "schema-diff.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
