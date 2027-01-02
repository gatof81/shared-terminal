#!/bin/bash
# up.sh <k>: lab k from b547ec0f with the real adapter 0.108.0, the tap in front of it and the login copy
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); EXP=$(cd "$HERE/../.." && pwd); export BASE=${BASE:-/tmp/st-tmp/rev-mgr-qa-2a}
set -euo pipefail
k=$1
export LAB=$BASE/L$k PORT_BASE=$((${PORT_BASE0:-20400} + 30 * (k - 1))) RT=$BASE/rt
H=$EXP
bash $H/acp-claude-lab/lab-claude.sh up "${REF:-b547ec0f}" 0.108.0
A=$LAB/ws/.acp-runtime/claude-acp-0.108.0
printf '#!/bin/sh\nexec node "%s" "%s" node "%s/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js" "$@"\n' "$EXP/rev-mgr-qa/tap.mjs" "$LAB/tap.ndjson" "$A" >$A/agent
chmod 755 $A/agent
mkdir -p $LAB/home/.claude && (umask 077; cp ~/.claude/.credentials.json $LAB/home/.claude/)
