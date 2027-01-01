#!/bin/bash
# qa-8c phase G: the lab's backend on another build over the SAME database and workspaces.
#   LAB=… PORT_BASE=… ./swap.sh from|target   (from = the deployed image's backend, built in $FROM_LAB/src)
set -euo pipefail
LAB=${LAB:?}; FROM_LAB=${FROM_LAB:-/tmp/st-tmp/qa-8c/from}
LABSH=$(cd "$(dirname "$0")/../5d-sim/local" && pwd)/lab.sh
bash "$LABSH" be stop
case $1 in
from) [ -L "$LAB/src" ] || mv "$LAB/src" "$LAB/src.target"; ln -sfn "$FROM_LAB/src" "$LAB/src" ;;
target) [ -L "$LAB/src" ] && rm "$LAB/src" && mv "$LAB/src.target" "$LAB/src" ;;
esac
bash "$LABSH" be start
