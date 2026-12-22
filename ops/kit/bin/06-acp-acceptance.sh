#!/bin/bash
# 06-acp-acceptance.sh — end-to-end acceptance of ACP + Project Chat on PRODUCTION through the real API, with the
# deterministic test runtime (st-test-agent: no model, no credentials). Runs the acceptance script of the TARGET
# tree (<LOG>/src, fetched by 02), as TOKEN_OWNER_USER_ID. It creates ONE project ("Aceptación ACP <prefix>") and
# two test sessions, and at the end archives the project and hard-deletes those two sessions. Every other session
# container must come out identical. When everything passed, the release's leftovers are removed
# (lib/retention.sh): pre-deploy backups the NAS holds identical, older ones on the NAS, older rollback tags.
#
# Usage: bash bin/06-acp-acceptance.sh <LOG>
# Last line: RESULT 06-acp-acceptance <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
# shellcheck source=lib/retention.sh
source "$KIT/lib/retention.sh"
kit_begin 06-acp-acceptance
[ $# = 1 ] || usage "06-acp-acceptance.sh <LOG>"
load_run "$1"
test -s "$LOG/deploy-started.txt" || stop "04 did not run for this LOG"
ACC="$LOG/src/experiments/acp-agents/acp-acceptance.mjs"
test -f "$ACC" || stop "acceptance script not in the target tree ($ACC)"
command -v node >/dev/null || stop "node not found on the host"
lst R ACP_RUNTIME | grep -qx st-test-agent || stop "the release does not declare the st-test-agent runtime"
APP=$(app_id)
sessions_snapshot >"$LOG/sessions-before-acceptance.txt"
# The acceptance mints its own short-lived tokens with MINT_CMD. The command is built from validated values only
# (container id, a uuid) and quoted word by word (%q); the token is never printed.
JS='const jwt=require("jsonwebtoken"); const db=require("./dist/db.js"); const query=db.dbQuery||db.d1Query; const {validateJwtSecret}=require("./dist/auth.js"); validateJwtSecret();
(async()=>{const u=await query("SELECT id, username FROM users WHERE id = ?",[process.env.OWNER]); if(u.results.length!==1) process.exit(1);
process.stdout.write(jwt.sign({sub:u.results[0].id,username:u.results[0].username},process.env.JWT_SECRET,{expiresIn:120}));})().catch(()=>process.exit(1));'
# node runs MINT_CMD with /bin/sh (dash): one line, so %q never produces bash-only $'…' quoting.
JS=${JS//$'\n'/ }
MINT_CMD=$(printf '%q ' docker exec -e LOG_LEVEL=warn -e "OWNER=${H[TOKEN_OWNER_USER_ID]}" "$APP" node -e "$JS")
export MINT_CMD="$MINT_CMD 2>/dev/null </dev/null"
RC=0
# pipefail: the pipeline fails when node does (tee only copies the output to the LOG).
ST="$API" node "$ACC" | tee "$LOG/acceptance.txt" || RC=1
sessions_snapshot >"$LOG/sessions-after-acceptance.txt"
if diff -q "$LOG/sessions-before-acceptance.txt" "$LOG/sessions-after-acceptance.txt" >/dev/null; then
	echo "  ok: session containers identical before/after the acceptance run"
else
	echo "  FAIL: session containers changed"
	diff "$LOG/sessions-before-acceptance.txt" "$LOG/sessions-after-acceptance.txt" | cut -c1-120
	RC=1
fi
# The release closed well: its leftovers go (lib/retention.sh). Never after a failure — a failed release keeps
# everything a diagnosis or a rollback may want. In a subshell: this script runs under `set -u`, and a cleanup
# that dies on an unset name must not take the RESULT line of a release that passed with it.
[ "$RC" = 0 ] && { (release_retention) || echo "  retention: aborted (rc=$?) — nothing else removed; the release result is not affected"; }
[ "$RC" = 0 ]
