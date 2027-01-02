#!/bin/bash
# r.sh <k> <lab.mjs args…>: lab k (1..3) of #1812
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); EXP=$(cd "$HERE/../.." && pwd); export BASE=${BASE:-/tmp/st-tmp/rev-mgr-qa-2a}
k=$1; shift
export LAB=$BASE/L$k PORT_BASE=$((${PORT_BASE0:-20400} + 30 * (k - 1))) RT=$BASE/rt
eval "export $(bash $EXP/5d-sim/local/lab.sh env)"
cd $EXP/rev-mgr-qa && exec node --no-warnings lab.mjs "$@"
