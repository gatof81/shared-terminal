#!/usr/bin/env bash
# Lab of the 4C benchmark (issue #865, T1), isolated like experiments/acp-agents/lab-st.sh:
# own network, own WORKSPACE_ROOT, everything on 127.0.0.1, label acp-lab=1. See README.md.
#   D1_ENV_FILE=/home/diego/lab-d1.env ./lab.sh wipe|up|setup|seed|run|pause|status|spent <read> <written>|down
#   ENGINE=shim ./lab.sh …            no Cloudflare: a rehearsal of the same steps
#   ENGINE=sqlite BACKEND_ARGS='-v … -e …' ./lab.sh …   after PR1: no proxy, the args the engine needs
# Credentials (ENGINE=d1): D1_ENV_FILE is mounted read-only and read by `node --env-file` inside the
# containers: never in an argument, in an image, in `docker inspect` nor in a file of the lab.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${SRC:-$(cd "$HERE/../.." && pwd)}
ENGINE=${ENGINE:-d1}
LAB=${LAB:-$HOME/bench-4c-$ENGINE}
NAME=${LAB_NAME:-bench4c-$ENGINE}
PORT=${PORT:-3141}
PROXY_PORT=${PROXY_PORT:-3142}
PROBE_PORT=${PROBE_PORT:-3199}
NODE_IMG=${NODE_IMG:-shared-terminal-session:latest} # only used as "a Node 22 image"
TAG=st-bench-4c:${TAG:-$ENGINE}
NET=$NAME-net
WS=$LAB/ws
ENV_FILE=$LAB/backend.env
# What every in-container command of the backend image starts with.
case "$ENGINE" in
d1)
	: "${D1_ENV_FILE:?the file with CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and D1_DATABASE_ID}"
	NODE=(node --env-file=/run/d1.env)
	CRED=(-v "$(realpath "$D1_ENV_FILE"):/run/d1.env:ro" -e "D1_API_BASE=http://$NAME-proxy:8787")
	;;
shim)
	NODE=(node)
	CRED=(-e CLOUDFLARE_ACCOUNT_ID=lab -e CLOUDFLARE_API_TOKEN=lab -e D1_DATABASE_ID=lab -e "D1_API_BASE=http://$NAME-shim:8787")
	;;
sqlite)
	NODE=(node)
	CRED=()
	;;
*)
	echo "ENGINE must be d1, shim or sqlite" >&2
	exit 2
	;;
esac
read -r -a EXTRA <<<"${BACKEND_ARGS:-}"

# Never production's account or database (same host): compared by hash, nothing printed.
guard_production() {
	[ "$ENGINE" = d1 ] || return 0
	local prod=${PROD_ENV_FILE:-/home/diego/shared-terminal/.env} k a b
	[ -r "$prod" ] || { echo "cannot read $prod to tell the lab's D1 from production's (PROD_ENV_FILE)" >&2; exit 3; }
	for k in CLOUDFLARE_ACCOUNT_ID D1_DATABASE_ID; do
		a=$(sed -n "s/^$k=//p" "$D1_ENV_FILE" | tr -d "\"'\r" | sha256sum)
		b=$(sed -n "s/^$k=//p" "$prod" | tr -d "\"'\r" | sha256sum)
		[ "$a" != "$b" ] || { echo "$k is production's: refusing" >&2; exit 3; }
	done
}
infra() {
	guard_production
	docker network inspect "$NET" >/dev/null 2>&1 || docker network create --label acp-lab=1 "$NET" >/dev/null
	mkdir -p "$WS" "$LAB/ledger" "$LAB/shim"
	if [ ! -f "$ENV_FILE" ]; then
		(
			umask 077
			printf 'JWT_SECRET=%s\nSECRETS_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -base64 32)" >"$ENV_FILE"
		)
	fi
	docker build -q -t "$TAG" "$SRC" >/dev/null # cached when the checkout did not change
	if [ "$ENGINE" = d1 ] && ! docker ps -q --filter "name=^$NAME-proxy$" | grep -q .; then
		docker rm -f "$NAME-proxy" >/dev/null 2>&1 || true
		docker run -d --name "$NAME-proxy" --label acp-lab=1 --network "$NET" -u "$(id -u):$(id -g)" \
			-p "127.0.0.1:$PROXY_PORT:8787" -v "$LAB/ledger:/data" -v "$HERE:/opt/bench:ro" \
			--entrypoint node "$NODE_IMG" /opt/bench/d1-proxy.mjs >/dev/null
		for _ in $(seq 20); do curl -fsS -o /dev/null "http://127.0.0.1:$PROXY_PORT/__ledger" && break; sleep 0.5; done
	fi
	if [ "$ENGINE" = shim ] && ! docker ps -q --filter "name=^$NAME-shim$" | grep -q .; then
		docker rm -f "$NAME-shim" >/dev/null 2>&1 || true
		docker run -d --name "$NAME-shim" --label acp-lab=1 --network "$NET" -u 0 -v "$LAB/shim:/data" \
			-v "$SRC/experiments/acp-agents:/opt/shim:ro" --entrypoint node "$NODE_IMG" --no-warnings /opt/shim/d1-shim.mjs >/dev/null
	fi
}
# One command in a throwaway container of the backend image (the backend may be down).
once() {
	docker run --rm --label acp-lab=1 --network "$NET" --env-file "$ENV_FILE" "${CRED[@]}" ${EXTRA[@]+"${EXTRA[@]}"} \
		-v "$HERE:/opt/bench:ro" "$TAG" "${NODE[@]}" --disable-warning=ExperimentalWarning "$@"
}
ledger() { [ "$ENGINE" != d1 ] || curl -fsS "http://127.0.0.1:$PROXY_PORT/__ledger" | node -e '
	const l = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
	console.log(`D1 ${l.day} UTC: ${l.read}/${l.cap.read} read, ${l.written}/${l.cap.written} written, ${l.statements} statements, uncounted ${l.uncounted}, refused ${l.refused}, latch: ${l.latched?.why ?? "no"}`)'; }
bench() {
	ST=http://127.0.0.1:$PORT PROBE=http://127.0.0.1:$PROBE_PORT STATE=$LAB/state.json ENGINE=$ENGINE \
		PROXY=$([ "$ENGINE" = d1 ] && echo "http://127.0.0.1:$PROXY_PORT" || true) \
		STOP_CMD="docker stop -t 30 $NAME-backend" START_CMD="docker start $NAME-backend" \
		BACKUP_CMD="docker exec -w /app $NAME-backend ${NODE[*]} dist/backup.js backup $WS/.backups/{name}" \
		node "$HERE/bench.mjs" "$@"
}

case "${1:-}" in
wipe) # empties the lab's database and workspaces; the ledger of spent rows stays
	docker rm -f "$NAME-backend" >/dev/null 2>&1 || true
	docker ps -aq --filter "network=$NET" --filter "name=^st-" | xargs -r docker rm -f >/dev/null
	infra
	case "$ENGINE" in
	sqlite) echo "ENGINE=sqlite: remove the database file yourself and create it with the backend's own command" ;;
	*) once /opt/bench/seed.mjs wipe ;;
	esac
	docker run --rm -u 0 -v "$LAB:/lab" --entrypoint sh "$NODE_IMG" -c 'rm -rf /lab/ws /lab/state.json'
	ledger
	;;
up)
	infra
	[ "$ENGINE" = sqlite ] || once /opt/bench/seed.mjs guard
	docker rm -f "$NAME-backend" >/dev/null 2>&1 || true
	docker run -d --name "$NAME-backend" --label acp-lab=1 --network "$NET" --network-alias st-backend \
		-p "127.0.0.1:$PORT:3001" -p "127.0.0.1:$PROBE_PORT:3999" --env-file "$ENV_FILE" "${CRED[@]}" ${EXTRA[@]+"${EXTRA[@]}"} \
		-v /var/run/docker.sock:/var/run/docker.sock -v "$WS:$WS" -v "$HERE:/opt/bench:ro" \
		-e PORT=3001 -e NODE_ENV=production -e CORS_ORIGINS=http://localhost:5174 -e TRUST_PROXY=0 \
		-e WORKSPACE_ROOT="$WS" -e SESSIONS_NETWORK="$NET" -e SESSION_IMAGE=shared-terminal-session \
		-e ACP_TEST_RUNTIME=1 -e ACP_DEFAULT_RUNTIME=st-test-agent -e ACP_MAX_RUNNING=8 \
		"$TAG" "${NODE[@]}" --disable-warning=ExperimentalWarning --require /opt/bench/probe.cjs dist/index.js >/dev/null
	for _ in $(seq 90); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/auth/status" 2>/dev/null && break; sleep 2; done
	docker logs "$NAME-backend" 2>&1 | grep -E "migrations complete|listening|rror" | head -5 || true
	ledger
	;;
setup)
	bench setup
	ledger
	;;
seed) # exit 5: the day's budget is spent; run it again after 00:00 UTC
	rc=0
	if [ "$ENGINE" = sqlite ]; then
		# Nobody else opens the live file: the backend is down while it is written.
		docker stop -t 30 "$NAME-backend" >/dev/null
		once /opt/bench/seed.mjs history "$(cat "$LAB/state.json")" || rc=$?
		docker start "$NAME-backend" >/dev/null
	else
		once /opt/bench/seed.mjs history "$(cat "$LAB/state.json")" || rc=$?
	fi
	ledger
	exit $rc
	;;
run)
	out=$LAB/result-${LABEL:-$ENGINE}-$(date -u +%Y%m%dT%H%M%SZ)
	rc=0
	OUT=$out.json LABEL=${LABEL:-$ENGINE} bench run | tee "$out.md" || rc=$?
	ledger
	echo "result: $out.json"
	exit $rc
	;;
pause) # between days: without the backend nothing asks D1 anything; sessions and data stay, `up` resumes
	docker stop -t 30 "$NAME-backend" >/dev/null
	ledger
	;;
status) ledger ;;
spent) # spent <read> <written>: rows other scripts (T0) used on that D1 today
	infra
	curl -fsS -X POST "http://127.0.0.1:$PROXY_PORT/__spent" -d "{\"read\":${2:?read},\"written\":${3:?written}}"
	ledger
	;;
down)
	docker ps -aq --filter "network=$NET" | xargs -r docker rm -f >/dev/null
	docker network rm "$NET" >/dev/null 2>&1 || true
	docker rmi "$TAG" >/dev/null 2>&1 || true
	;;
*)
	sed -n 2,10p "$0"
	exit 2
	;;
esac
