#!/bin/bash
# Local isolation lab for iso.mjs (5A·D, #202): the backend of a repo snapshot on
# this host and a fake Docker (fakedock.mjs, from 5a-faults). No Docker needed;
# processes of the fake containers share this /proc.
#   LAB=/tmp/e5i PORT_BASE=20300 ./lab.sh build <git ref> [node_modules dir]
#   ./lab.sh reset            everything down, fresh database, all up
#   ./lab.sh down             everything down (run it before removing $LAB: the fake
#                             containers' runners otherwise retry a dead backend for ever)
#   ./lab.sh be start|stop|crash
#   ./lab.sh env              the variables faults.mjs needs
# Ports: PORT_BASE+10 backend, +3 fake Docker.
set -euo pipefail
LAB=${LAB:-/tmp/cu1f1}
PB=${PORT_BASE:-20300}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(git -C "$HERE" rev-parse --show-toplevel)
BEP=$((PB + 10)) FDP=$((PB + 3))
mkdir -p "$LAB/db" "$LAB/ws" "$LAB/home"
if [ ! -f "$LAB/env" ]; then
	umask 077
	cat >"$LAB/env" <<E
JWT_SECRET=$(openssl rand -hex 32)
SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32)
DB_PATH=$LAB/db/n.sqlite
WORKSPACE_ROOT=$LAB/ws
PORT=$BEP
ACP_BACKEND_URL=http://127.0.0.1:$BEP
ACP_RUNNER_SRC=$LAB/src/acp-runtime
DOCKER_HOST=tcp://127.0.0.1:$FDP
NODE_ENV=production
CORS_ORIGINS=http://localhost:$((PB + 20))
TRUST_PROXY=0
SESSION_IMAGE_PINS=off
ACP_TEST_RUNTIME=1
ACP_DEFAULT_RUNTIME=st-test-agent
ACP_MAX_RUNNING=6
HOME=$LAB/home
PORT_PROXY_BASE_DOMAIN=lab.test
E
fi
be() {
	case $1 in
	start)
		(cd "$LAB/src/backend" && set -a && . "$LAB/env" && set +a &&
			setsid -f sh -c "echo \$\$ >$LAB/be.pid; exec node --disable-warning=ExperimentalWarning dist/index.js" >>"$LAB/be.log" 2>&1 </dev/null)
		for _ in $(seq 100); do curl -fsS -o /dev/null "http://127.0.0.1:$BEP/api/auth/status" 2>/dev/null && return 0; sleep .3; done
		echo "backend not up" >&2
		return 1
		;;
	stop | crash)
		local pid
		pid=$(cat "$LAB/be.pid")
		kill "-$([ "$1" = stop ] && echo TERM || echo KILL)" "$pid" 2>/dev/null || true
		while kill -0 "$pid" 2>/dev/null; do sleep .1; done
		;;
	esac
}
# Processes of this lab only: by cwd (never by a name that is in our own command line).
own() { for p in /proc/[0-9]*; do [ "$(readlink "$p/cwd" 2>/dev/null)" = "$1" ] && tr '\0' ' ' <"$p/cmdline" 2>/dev/null | grep -q "^node .*$2" && echo "${p#/proc/}"; done; true; }
# Backend, fake Docker and every process of the fake containers (runners, agents).
down() {
	[ -f "$LAB/be.pid" ] && be stop || true
	for p in $(own "$LAB" fakedock.mjs); do kill "$p"; done
	python3 "$HERE/killdir.py" "$LAB/fk"
}
case "${1:-}" in
build)
	rm -rf "$LAB/src" && mkdir "$LAB/src"
	git -C "$REPO" archive "${2:?ref}" | tar -x -C "$LAB/src"
	if [ -n "${3:-}" ]; then ln -s "$3" "$LAB/src/backend/node_modules"; else (cd "$LAB/src/backend" && npm ci --no-audit --no-fund); fi
	(cd "$LAB/src/backend" && node_modules/.bin/tsc)
	# The fake container has no /opt/st-acp mount: the test runtime's shim finds the agent next to itself.
	sed -i 's#exec node ${exports.RUNTIME_MOUNT}/st/test-agent.mjs#exec node "$(dirname "$0")/../st/test-agent.mjs"#; s#exec node ${RUNTIME_MOUNT}/st/test-agent.mjs#exec node "$(dirname "$0")/../st/test-agent.mjs"#' "$LAB/src/backend/dist/acp/agents.js"
	grep -q 'dirname "$0")/../st/test-agent.mjs' "$LAB/src/backend/dist/acp/agents.js"
	;;
reset)
	down
	rm -rf "$LAB/fk" "$LAB/ws" "$LAB/db/n.sqlite"* "$LAB/fk-delay"
	mkdir -p "$LAB/ws" "$LAB/db"
	(cd "$LAB" && LAB=$LAB FAKEDOCK_PORT=$FDP FK_LD="$(. /home/developer/workspace/.st/pwlibs/env.sh; echo $LD_LIBRARY_PATH)" setsid -f node --max-http-header-size=4194304 "$HERE/fakedock.mjs" >"$LAB/fd.log" 2>&1 </dev/null)
	sleep .5
	(cd "$LAB/src/backend" && set -a && . "$LAB/env" && set +a && node -e "require('./dist/db.js').initDb().then(()=>process.exit(0))" >/dev/null 2>&1)
	be start
	;;
down) down ;;
be) be "${2:?start|stop|crash}" ;;
env)
	echo "ST=http://127.0.0.1:$BEP DOCKER=http://127.0.0.1:$FDP DB_PATH=$LAB/db/n.sqlite WORKSPACE_ROOT=$LAB/ws FK_DELAY=$LAB/fk-delay BE='$HERE/lab.sh be'"
	;;
*)
	sed -n 2,11p "$0"
	exit 2
	;;
esac
