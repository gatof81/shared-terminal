#!/bin/bash
# tests/run.sh — every test of the kit, plus bash -n and (when available) shellcheck on every script.
# Needs neither root nor Docker. Usage: bash tests/run.sh [path-to-shellcheck]
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
rc=0
for t in "$HERE"/tests/*.test.sh; do bash "$t" | tail -1 || rc=1; done
for f in "$HERE"/bin/*.sh "$HERE"/lib/*.sh "$HERE"/tests/*.sh "$HERE"/../lib/*.sh; do bash -n "$f" || { echo "syntax: $f"; rc=1; }; done
SC=${1:-$(command -v shellcheck || true)}
if [ -n "$SC" ]; then
	(cd "$HERE" && "$SC" -x -P SCRIPTDIR/.. bin/*.sh lib/*.sh tests/*.sh) && echo "shellcheck: clean" || rc=1
else
	echo "shellcheck: not available (skipped)"
fi
echo "ALL: $([ $rc = 0 ] && echo PASS || echo FAIL)"
exit $rc
