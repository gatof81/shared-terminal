#!/bin/bash
# 07-mint-ui-token.sh — prints, to stdout, a 15-minute owner token (TOKEN_OWNER_USER_ID) for the browser acceptance
# (experiments/acp-agents/acp-ui-check.mjs), signed inside the backend with its own JWT secret. Refuses to print to
# a terminal: stdout must be a pipe into the check. Everything else, the RESULT line included, goes to stderr.
#
# Usage: bash bin/07-mint-ui-token.sh <LOG> | <browser check reading the token on stdin>
# Last line (stderr): RESULT 07-mint-ui-token <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
KIT_RESULT_FD=2
exec 3>&1 1>&2 # fd 3 = the pipe the token goes to; anything else this step prints lands on stderr
kit_begin 07-mint-ui-token
[ $# = 1 ] || usage "07-mint-ui-token.sh <LOG>"
[ -t 3 ] && stop "stdout is a terminal; pipe it into the check"
load_run "$1"
TOKEN=$(mint_token 900)
[ -n "$TOKEN" ] || stop "could not mint the token"
printf '%s' "$TOKEN" >&3
