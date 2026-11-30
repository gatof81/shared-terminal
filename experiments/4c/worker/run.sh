#!/bin/sh
# 4C / T0 point 4 — the same worker under tsc+node, tsx, tsx watch and vitest, with the backend's real configs.
set -u
HERE=$(cd "$(dirname "$0")" && pwd); B=$(cd "$HERE/../../../backend" && pwd); W=$(mktemp -d /tmp/4c-wk-XXXX)
cp -r "$HERE/src" "$W/"; cp "$B"/package.json "$B"/tsconfig.json "$B"/vitest.config.* "$W/"; ln -s "$B/node_modules" "$W/node_modules"; cd "$W"
echo "node $(node -v)"
echo "=== tsc"; npx tsc && echo ok
echo "=== node dist/index.js"; node dist/index.js 2>&1
echo "=== node --disable-warning dist/index.js"; node --disable-warning=ExperimentalWarning dist/index.js 2>&1 | grep -c 'ExperimentalWarning:'
echo "=== tsx src/index.ts"; npx tsx src/index.ts 2>&1
echo "=== vitest run"; npx vitest run 2>&1 | grep -E 'stdout|sqlite|FAIL|ok$|✓|×|Tests|Warning|^[0-9]\.'
rm -rf dist
echo "=== tsx watch: edit the importer, then ONLY the worker file"
DBP="$W/x.sqlite" STAY=1 npx tsx watch --clear-screen=false ${WATCH_INCLUDE:-} src/index.ts > w.log 2>&1 & P=$!
sleep 4; echo "[start]"; grep -cE 'STAY pid' w.log; echo "// x" >> src/index.ts; sleep 4; echo "[after index.ts edit]"; grep -cE 'STAY pid' w.log; echo "// x" >> src/dbWorker.ts; sleep 4; echo "[after dbWorker.ts edit]"; grep -cE 'STAY pid' w.log
grep -vE '^$' w.log; for p in $(grep -oE 'STAY pid [0-9]+' w.log | cut -d' ' -f3); do [ -d /proc/$p ] && echo "pid $p alive" || echo "pid $p gone"; done
echo "[processes with the db open]"; ls -l /proc/[0-9]*/fd 2>/dev/null | grep -c "x.sqlite$"
kill $P; sleep 1; rm -rf "$W"
