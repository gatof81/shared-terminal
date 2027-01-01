#!/bin/bash
# owner-approval.sh — read-only: whether ACP message <id> is the OWNER's approval of a st-ops request, so the
# dispatcher's `approve <id> <message id>` can accept a chat message instead of a signature (st-ops, owner decision
# 2026-11-23: a single-user host, the owner's word in Chat is the approval).
#
# Why a chat message can prove the owner: agent_messages.from_id = 'owner' is written ONLY for a message sent with
# the owner's login cookie (routes/acp.ts); an agent's `st send` is stored under its own name, and 'owner' is a
# reserved agent name. So an agent cannot produce a row from 'owner'.
#
# One SELECT through the running backend, or on its database file when the backend is down (KIT_DB, lib/common.sh).
# The body is matched INSIDE the database and never leaves it: nothing of the message text is read or printed here.
#
# Usage: bash bin/owner-approval.sh <message id> <agent name> <approval code>
#   <approval code> = r<RELEASE>-<sha7 of TARGET>, as st-ops prints it for a deploy, or
#   r<RELEASE>-<sha7>-verify-fail-<12 hex>-bug<N> for accepting a failed verify (7P·2), or
#   r<RELEASE>-<sha7>-acceptance-fail-<12 hex>-bug<N> for accepting a failed acceptance (#1788), or
#   r<RELEASE>-<sha7>-rollback|-settle|-close for a release's rollback, settling a step or closing it,
#   kit-<sha7> (moving the kit), img-<sha7> (the session image) or clean-<12 hex> (a cleanup plan); nothing else
#   (approval_code_ok, lib/common.sh).
#   The message must be ONLY the approval: "ok <code>" (any case, surrounding whitespace ignored), or
#   "@<agent> ok <code>" — the leading mention Project Chat adds. Never a substring: "todavía no le des OK r16-…"
#   or a quoted agent question that holds the code (Chat's "send the decision as a message" prefills the agent's
#   own words) must not approve.
# Output (stdout), KEY=value lines in this order, then the RESULT line:
#   MESSAGE_ID=<id>
#   FROM=<sender>                  must be `owner`
#   TO=<recipient>                 must be <agent name>
#   KIND=request|reply             must be `request`
#   AGENT_EXISTS=yes|no            <agent name> is a live agent of the same owner
#   OWNER_IS_TOKEN_OWNER=yes|no    the message's owner is host.conf TOKEN_OWNER_USER_ID
#   APPROVES_CODE=yes|no           the body is exactly "ok <code>" or "@<agent> ok <code>", case-insensitive
#   CREATED_EPOCH=<seconds>        agent_messages.created_at (the database's clock, UTC)
# Last line: RESULT owner-approval <OK|FAIL|USAGE> rc=<n>   0 = all of the above hold / 1 = not / 2 = usage
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin owner-approval
[ $# = 3 ] || usage "owner-approval.sh <message id> <agent name> <approval code>"
conf_check_value uint "$1" || usage "message id [$1] is not a number"
conf_check_value name "$2" || usage "agent name [$2] is not a valid name"
approval_code_ok "$3" || usage "approval code [$3] is not one st-ops asks for (approval_code_ok)"
conf_file_safe "$KIT_ETC/host.conf" || usage "$KIT_ETC/host.conf must be root's and not writable by group/others"
conf_load "$KIT_ETC/host.conf" HOST_SCHEMA || usage "invalid $KIT_ETC/host.conf"
conf_into H
docker inspect "${H[APP_CONTAINER]}" >/dev/null 2>&1 || stop "app container ${H[APP_CONTAINER]} not found"
# With the backend down the same SELECT reads the database file (lib/common.sh, kit_db_auto): an approval the
# owner wrote before it fell is still in it.
kit_db_auto
ROWS=$(q "SELECT m.id, m.from_id, m.to_id, m.kind, m.created_at,
  (SELECT COUNT(*) FROM acp_agents a WHERE a.name = ? AND a.owner_user_id = m.owner_user_id) AS agent,
  CASE WHEN m.owner_user_id = ? THEN 1 ELSE 0 END AS mine,
  CASE WHEN lower(trim(m.body, ' ' || char(9) || char(10) || char(13))) IN ('ok ' || ?, '@' || ? || ' ok ' || ?)
    THEN 1 ELSE 0 END AS approves
  FROM agent_messages m WHERE m.id = ?" "$2" "${H[TOKEN_OWNER_USER_ID]}" "$3" "${2,,}" "$3" "$1")
[[ $ROWS == \[* ]] || stop "the query failed"
python3 -I -c '
import json, re, sys
from datetime import datetime, timezone
rows = json.loads(sys.argv[1])
if len(rows) != 1: sys.exit(3)
r = rows[0]
for k in ("from_id", "to_id", "kind"):
    if not re.fullmatch(r"[A-Za-z0-9_.@:-]{1,128}", str(r[k])): sys.exit(4)
# The database writes created_at as %Y-%m-%dT%H:%M:%fZ (UTC).
try:
    created = int(datetime.strptime(str(r["created_at"]), "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc).timestamp())
except ValueError:
    sys.exit(4)
print("MESSAGE_ID=%s" % r["id"]); print("FROM=%s" % r["from_id"]); print("TO=%s" % r["to_id"])
print("KIND=%s" % r["kind"])
print("AGENT_EXISTS=%s" % ("yes" if r["agent"] else "no"))
print("OWNER_IS_TOKEN_OWNER=%s" % ("yes" if r["mine"] else "no"))
print("APPROVES_CODE=%s" % ("yes" if r["approves"] else "no"))
print("CREATED_EPOCH=%d" % created)
agent = sys.argv[2]
if r["from_id"] != "owner": print("CHECK: not written by the owner"); sys.exit(5)
if r["to_id"] != agent: print("CHECK: not addressed to @%s" % agent); sys.exit(5)
if r["kind"] != "request": print("CHECK: not a request"); sys.exit(5)
if not r["agent"]: print("CHECK: @%s is not a live agent" % agent); sys.exit(5)
if not r["mine"]: print("CHECK: the message does not belong to the configured owner"); sys.exit(5)
if not r["approves"]: print("CHECK: the message is not exactly \"ok %s\"" % sys.argv[3]); sys.exit(5)
print("CHECK: the owner approves %s" % sys.argv[3])' "$ROWS" "$2" "$3"
case $? in
0) exit 0 ;;
3) stop "no message $1" ;;
5) stop "message $1 is not the owner's approval of $3 to @$2" ;;
*) stop "unexpected field format in message $1" ;;
esac
