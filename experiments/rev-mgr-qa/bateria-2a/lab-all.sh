#!/bin/bash
# lab-all.sh <k> <n4>: world S, then a fresh lab and world N, in lab k
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); EXP=$(cd "$HERE/../.." && pwd); export BASE=${BASE:-/tmp/st-tmp/rev-mgr-qa-2a}
k=$1; B=$BASE
fresh() {
	(cd $EXP && LAB=$B/L$k PORT_BASE=$((${PORT_BASE0:-20400} + 30 * (k - 1))) bash acp-claude-lab/lab-claude.sh down) >>$B/log-L$k.txt 2>&1
	rm -f $B/L$k/rev-state.json $B/L$k/rev-turns.ndjson $B/L$k/tap.ndjson
	bash $HERE/up.sh $k >>$B/log-L$k.txt 2>&1
}
fresh
MODES=A=3,B=3 $HERE/r.sh $k setup >>$B/log-L$k.txt 2>&1
bash $HERE/ws.sh $k
cp $B/L$k/rev-turns.ndjson $B/S-L$k.ndjson; cp $B/L$k/tap.ndjson $B/S-tap-L$k.ndjson 2>/dev/null
fresh
MODES=A=3,B=3,C=2,D=2,E=2 $HERE/r.sh $k setup >>$B/log-L$k.txt 2>&1
MODES=A=3,B=3,C=2,D=2,E=2 $HERE/r.sh $k extra >>$B/log-L$k.txt 2>&1
bash $HERE/wn.sh $k $2
cp $B/L$k/rev-turns.ndjson $B/N-L$k.ndjson; cp $B/L$k/tap.ndjson $B/N-tap-L$k.ndjson 2>/dev/null
echo "$(date -u +%T) ALL DONE" >>$B/log-L$k.txt
