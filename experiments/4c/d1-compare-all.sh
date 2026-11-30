#!/bin/sh
# Every D1 probe, in order. Stops at the first process that does not exit 0 (cap, unexpected error, no answer).
# About 75 calls for `run` and 2-20 for each `one` (measured total against a mock: see README).
set -eu
cd "$(dirname "$0")"
node --disable-warning=ExperimentalWarning d1-compare.mjs run "$@"
for p in $(node --disable-warning=ExperimentalWarning d1-compare.mjs list); do
	node --disable-warning=ExperimentalWarning d1-compare.mjs one "$p" "$@"
done
node --disable-warning=ExperimentalWarning d1-compare.mjs cleanup "$@"
