#!/bin/sh
# Every D1 probe, in order. Stops at the first process that does not exit 0 (cap, quota, 429, unexpected error, no answer).
#   d1-compare-all.sh [--from <id>] [--local]     --from skips `run` and the `one` probes before <id>
set -eu
cd "$(dirname "$0")"
from=
if [ "${1:-}" = --from ]; then from=$2; shift 2; fi
cmp() { node --disable-warning=ExperimentalWarning d1-compare.mjs "$@"; }
ids=$(cmp list)
if [ -n "$from" ]; then
	ids=$(printf '%s\n' "$ids" | sed -n "/^$from\$/,\$p")
	[ -n "$ids" ] || { echo "no probe $from" >&2; exit 2; }
	echo "from $from: $(printf '%s\n' "$ids" | wc -l) probes"
else
	cmp run "$@"
fi
for p in $ids; do cmp one "$p" "$@"; done
cmp cleanup "$@"
