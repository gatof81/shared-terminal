#!/bin/bash
# message-info.sh — read-only: who an ACP message is addressed to and what state it is in, so a dispatcher can
# check an id BEFORE passing it to `--exclude-message` (that it is addressed to the operator itself and still
# open). One SELECT through the running backend; the message body and result text are never read or printed.
#
# Usage: bash bin/message-info.sh <message id> [<agent name>]
#   With <agent name> (the dispatcher's --exclude-message check, PR #698): exit 0 ONLY if the message is
#   `running`, addressed to that agent, the agent exists, AND the message belongs to host.conf's
#   TOKEN_OWNER_USER_ID; otherwise FAIL (rc 1) saying why. Same output.
# Output (stdout), KEY=value lines in this order, then the RESULT line:
#   MESSAGE_ID=<id>
#   TO=<recipient name>            agent_messages.to_id (an agent name)
#   FROM=<sender>                  agent_messages.from_id (an agent name, or the owner)
#   KIND=request|reply
#   STATE=pending|running|done|failed|uncertain
#   AGENT_EXISTS=yes|no            TO is a live agent of the same owner (no = a deleted agent)
#   OWNER_IS_TOKEN_OWNER=yes|no    the message's owner is host.conf TOKEN_OWNER_USER_ID
#   OPEN=yes|no                    STATE is pending, running or uncertain (what the operations gate waits for)
# Last line: RESULT message-info <OK|FAIL|USAGE> rc=<n>   0 found / 1 not found or the query failed / 2 usage
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin message-info
if [ $# -lt 1 ] || [ $# -gt 2 ] || ! conf_check_value uint "$1"; then usage "message-info.sh <message id> [<agent name>]"; fi
if [ $# = 2 ] && ! conf_check_value name "$2"; then usage "agent name [$2] is not a valid name"; fi
conf_file_safe "$KIT_ETC/host.conf" || usage "$KIT_ETC/host.conf must be root's and not writable by group/others"
conf_load "$KIT_ETC/host.conf" HOST_SCHEMA || usage "invalid $KIT_ETC/host.conf"
conf_into H
docker inspect "${H[APP_CONTAINER]}" >/dev/null 2>&1 || stop "app container ${H[APP_CONTAINER]} not found"
# With the backend down the same SELECT reads the database file (lib/common.sh, kit_db_auto): the operator's
# message that was running when it fell is still `running` in it.
kit_db_auto
ROWS=$(q "SELECT m.id, m.to_id, m.from_id, m.kind, m.state,
  (SELECT COUNT(*) FROM acp_agents a WHERE a.name = m.to_id AND a.owner_user_id = m.owner_user_id) AS agent,
  CASE WHEN m.owner_user_id = ? THEN 1 ELSE 0 END AS mine
  FROM agent_messages m WHERE m.id = ?" "${H[TOKEN_OWNER_USER_ID]}" "$1")
[[ $ROWS == \[* ]] || stop "the query failed"
python3 -I -c '
import json, re, sys
rows = json.loads(sys.argv[1])
if len(rows) != 1: sys.exit(3)
r = rows[0]
# Names are printed as data lines: refuse anything that could break the KEY=value format.
for k in ("to_id", "from_id", "kind", "state"):
    if not re.fullmatch(r"[A-Za-z0-9_.@:-]{1,128}", str(r[k])): sys.exit(4)
print("MESSAGE_ID=%s" % r["id"]); print("TO=%s" % r["to_id"]); print("FROM=%s" % r["from_id"])
print("KIND=%s" % r["kind"]); print("STATE=%s" % r["state"])
print("AGENT_EXISTS=%s" % ("yes" if r["agent"] else "no"))
print("OWNER_IS_TOKEN_OWNER=%s" % ("yes" if r["mine"] else "no"))
print("OPEN=%s" % ("yes" if r["state"] in ("pending", "running", "uncertain") else "no"))
want = sys.argv[2]
if want:
    if r["to_id"] != want: print("CHECK: not addressed to @%s" % want); sys.exit(5)
    if r["state"] != "running": print("CHECK: not running (%s)" % r["state"]); sys.exit(5)
    if not r["agent"]: print("CHECK: @%s is not a live agent" % want); sys.exit(5)
    if not r["mine"]: print("CHECK: the message does not belong to the configured owner"); sys.exit(5)
    print("CHECK: running, addressed to @%s" % want)' "$ROWS" "${2-}"
case $? in
0) exit 0 ;;
3) stop "no message $1" ;;
5) stop "message $1 is not a running message of @$2 owned by the configured owner" ;;
*) stop "unexpected field format in message $1" ;;
esac
