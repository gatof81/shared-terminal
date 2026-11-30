#!/usr/bin/env bash
# Lab of 4C's T2 (issue #865) on the real engine, isolated like experiments/acp-agents/lab-st.sh:
# own network, own WORKSPACE_ROOT, own database directory, everything on 127.0.0.1, label acp-lab=1.
#   ./lab.sh up | setup | seed | run | t2 <section>… | pause | down | wipe
# The D1 baseline is the same steps from branch work/4c-bench (that backend still speaks D1).
# Data stays in $LAB (default ~/t2-4c) until `wipe`. See README.md.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "$HERE/../.." && pwd)
export HERE SRC
export LAB=${LAB:-$HOME/t2-4c} NAME=${LAB_NAME:-t2-4c} PORT=${PORT:-3151} PROBE_PORT=${PROBE_PORT:-3152}
export IMG=${IMG:-st-t2-4c:dev} NET=${NET:-$NAME-net} WS=$LAB/ws DB=$LAB/db ENV_FILE=$LAB/backend.env
NODE_IMG=${NODE_IMG:-shared-terminal-session:latest} # only used as "an image with a shell"

wait_up() { for _ in $(seq 90); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/auth/status" 2>/dev/null && return; sleep 1; done; echo "the backend does not answer on $PORT" >&2; return 1; }
infra() {
	docker network inspect "$NET" >/dev/null 2>&1 || docker network create --label acp-lab=1 "$NET" >/dev/null
	mkdir -p "$WS" "$DB"
	if [ ! -f "$ENV_FILE" ]; then
		(
			umask 077
			printf 'JWT_SECRET=%s\nSECRETS_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -base64 32)" >"$ENV_FILE"
		)
	fi
	docker build -q -t "$IMG" "$SRC" >/dev/null # cached when the checkout did not change
}
# One command in a throwaway container of the backend image (the backend is down).
once() { docker run --rm --label acp-lab=1 -v "$DB:$DB" -v "$HERE:$HERE:ro" -e NODE_ENV=production -e "DB_PATH=$DB/db.sqlite" -e "SQLITE_FILE=$DB/db.sqlite" "$IMG" "$@"; }
bench() {
	ST=http://127.0.0.1:$PORT PROBE=http://127.0.0.1:$PROBE_PORT STATE=$LAB/state.json ENGINE=sqlite \
		STOP_CMD="docker stop -t 30 $NAME-backend" START_CMD="docker start $NAME-backend" \
		BACKUP_CMD="docker exec -w /app $NAME-backend node --disable-warning=ExperimentalWarning dist/backup.js backup $WS/.backups/{name}" \
		node "$HERE/bench.mjs" "$@"
}

case "${1:-}" in
up)
	infra
	docker rm -f "$NAME-backend" >/dev/null 2>&1 || true
	[ -f "$DB/db.sqlite" ] || once npm run -s db:init
	docker run -d --name "$NAME-backend" --label acp-lab=1 --network "$NET" --network-alias st-backend --ulimit core=0 \
		-p "127.0.0.1:$PORT:3001" -p "127.0.0.1:$PROBE_PORT:3999" --env-file "$ENV_FILE" \
		-v /var/run/docker.sock:/var/run/docker.sock -v "$WS:$WS" -v "$DB:$DB" -v "$HERE:$HERE:ro" \
		-e PORT=3001 -e NODE_ENV=production -e CORS_ORIGINS=http://localhost:5174 -e TRUST_PROXY=0 \
		-e "DB_PATH=$DB/db.sqlite" -e "WORKSPACE_ROOT=$WS" -e "SESSIONS_NETWORK=$NET" -e SESSION_IMAGE=shared-terminal-session \
		-e SESSION_IMAGE_PINS=off -e "BACKUP_GROUP_GID=$(id -g)" \
		-e ACP_TEST_RUNTIME=1 -e ACP_DEFAULT_RUNTIME=st-test-agent -e ACP_MAX_RUNNING=8 \
		"$IMG" node --disable-warning=ExperimentalWarning --require "$HERE/probe.cjs" --require "$HERE/stall.cjs" dist/index.js >/dev/null
	wait_up
	docker logs "$NAME-backend" 2>&1 | grep -E "SQLite|migrations complete|listening|rror" | head -5 || true
	;;
setup) bench setup ;;
seed) # nobody else opens the live file: the backend is down while it is written
	docker stop -t 30 "$NAME-backend" >/dev/null
	rc=0
	once node --disable-warning=ExperimentalWarning "$HERE/seed.mjs" history "$(cat "$LAB/state.json")" || rc=$?
	docker start "$NAME-backend" >/dev/null
	wait_up
	exit $rc
	;;
run)
	out=$LAB/result-${LABEL:-sqlite}-$(date -u +%Y%m%dT%H%M%SZ)
	rc=0
	OUT=$out.json LABEL=${LABEL:-sqlite} bench run | tee "$out.md" || rc=$?
	echo "result: $out.json"
	exit $rc
	;;
t2)
	shift
	infra
	exec node "$HERE/t2.mjs" "$@"
	;;
pause) docker stop -t 30 "$NAME-backend" >/dev/null ;;
down) # this lab's containers, its compose project, network and images; the data stays
	docker ps -aq --filter "network=$NET" | xargs -r docker rm -f >/dev/null
	for p in "$NAME-b" "$NAME-boot" "$NAME-stall"; do docker rm -f "$p" >/dev/null 2>&1 || true; done
	docker ps -aq --filter "label=com.docker.compose.project=$NAME-compose" | xargs -r docker rm -f >/dev/null
	docker network rm "$NET" "$NAME-b-net" "$NAME-compose-net" >/dev/null 2>&1 || true
	docker rmi "$IMG" "$NAME-compose-app" >/dev/null 2>&1 || true
	;;
wipe) # after `down`
	docker run --rm -u 0 -v "$LAB:/lab" --entrypoint sh "$NODE_IMG" -c 'find /lab -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
	;;
*)
	sed -n 2,7p "$0"
	exit 2
	;;
esac
