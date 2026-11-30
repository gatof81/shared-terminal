#!/usr/bin/env bash
# T3 step (issue #865): after the import's GO and BEFORE the real start, what a boot of the new build
# writes on the imported database. It boots a COPY, in a container of compose's own `app` (its image,
# environment and mounts) that nobody can talk to: no published port, no `st-backend` alias, so neither
# the runners nor a browser find it. The imported file itself is never opened.
#   t3-boot.sh <DB_DIR with the imported db.sqlite> <empty output directory>
# Run from the deploy checkout, the old backend stopped. COMPOSE (default `docker compose`): the same
# compose command, flags included, that will start the new build. Both directories are absolute.
# Its only effects outside the copy are those of any boot of that build: runner files, image pins, a
# dead runner started again. Exit 0 GO, 1 NO-GO, 2 refused before starting.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${1:?DB_DIR}
OUT=${2:?output directory}
read -r -a COMPOSE <<<"${COMPOSE:-docker compose}"
NAME=${BOOT_NAME:-st-t3-boot}
SECS=10 # under the bell sweeper's 15 s and the watchdog's 30 s: the boot itself, not its timers
refuse() { echo "REFUSED: $*" >&2; exit 2; }
fail() { echo "NO-GO: $*"; docker logs "$NAME" 2>&1 | tail -15 || true; exit 1; }

[[ $SRC = /* && $OUT = /* ]] || refuse "both directories must be absolute"
[ -f "$SRC/db.sqlite" ] || refuse "$SRC/db.sqlite does not exist"
for s in -wal -shm -journal; do [ ! -e "$SRC/db.sqlite$s" ] || refuse "$SRC/db.sqlite$s exists: something opened the imported file"; done
[ -z "$(ls -A "$OUT" 2>/dev/null)" ] || refuse "$OUT is not empty"
[ -z "$("${COMPOSE[@]}" ps -q --status running app)" ] || refuse "the backend is running"
! docker inspect "$NAME" >/dev/null 2>&1 || refuse "a container named $NAME exists"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

sha0=$(sha256sum "$SRC/db.sqlite" | cut -d' ' -f1)
install -d -m 0700 "$OUT" "$OUT/boot"
cp "$SRC/db.sqlite" "$OUT/boot/db.sqlite"
# The image compose would start must be the SQLite build: the old one would boot on D1 and write there.
DB_DIR=$OUT/boot "${COMPOSE[@]}" run --rm --no-deps -T app test -f dist/dbWorker.js >/dev/null 2>&1 || refuse "compose's app image is not the SQLite build (build it first)"
DB_DIR=$OUT/boot "${COMPOSE[@]}" run -d --no-deps -T --name "$NAME" -v "$HERE:$HERE:ro" -v "$OUT:$OUT" -e "TRACE_FILE=$OUT/trace.jsonl" -e CLOUDFLARE_API_TOKEN= \
	app node --disable-warning=ExperimentalWarning --require "$HERE/trace.cjs" dist/index.js >/dev/null
ports=$(docker inspect -f '{{json .HostConfig.PortBindings}}' "$NAME")
nets=$(docker inspect -f '{{json .NetworkSettings.Networks}}' "$NAME")
mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/shared-terminal/db"}}{{.Source}}{{end}}{{end}}' "$NAME")
echo "isolation: ports $ports, database $mount, names $(grep -o '"DNSNames":[^]]*]' <<<"$nets" || true)"
[[ $ports = "{}" || $ports = null ]] || fail "it publishes ports"
[[ $nets != *st-backend* ]] || fail "it answers to st-backend"
[ "$mount" = "$OUT/boot" ] || fail "it has another database directory"
for _ in $(seq 60); do
	grep -q '"ev":"listening"' "$OUT/trace.jsonl" 2>/dev/null && break
	[ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || fail "it ended before listening"
	sleep 1
done
grep -q '"ev":"listening"' "$OUT/trace.jsonl" || fail "not listening after 60 s"
sleep "$SECS"
docker stop -t 30 "$NAME" >/dev/null
docker logs "$NAME" >"$OUT/boot.log" 2>&1
code=$(docker inspect -f '{{.State.ExitCode}}' "$NAME")
grep -o '\[db\][^"]*' "$OUT/boot.log" | head -5 || true
[ "$code" = 0 ] || fail "it ended with exit $code"
grep -q 'schema up to date' "$OUT/boot.log" || fail "it applied migrations"
[ "$(ls -A "$OUT/boot")" = db.sqlite ] || fail "it left more than one file"

rc=0
docker run --rm -v "$HERE:$HERE:ro" -v "$OUT:$OUT" -v "$SRC:$SRC:ro" "$(docker inspect -f '{{.Config.Image}}' "$NAME")" \
	node --disable-warning=ExperimentalWarning "$HERE/t3-verdict.cjs" "$SRC/db.sqlite" "$OUT/boot/db.sqlite" "$OUT/trace.jsonl" | tee "$OUT/verdict.txt" || rc=$?
[ "$rc" = 0 ] || [ "$rc" = 3 ] || fail "see the lines above"
# A session may only have gone to `stopped` if its container is in fact not running.
while read -r _ cid; do
	[ "$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null)" != true ] || fail "container ${cid:0:12} is running, but the boot marked its session stopped"
	echo "container ${cid:0:12}: not running, its session rightly stopped"
done < <(grep '^CONTAINER ' "$OUT/verdict.txt" || true)
[ "$(sha256sum "$SRC/db.sqlite" | cut -d' ' -f1)" = "$sha0" ] && [ ! -e "$SRC/db.sqlite-wal" ] || fail "the imported file changed"
echo "imported file untouched: $sha0"
echo "GO"
