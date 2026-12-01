#!/usr/bin/env bash
# Lab of Etapa 4.5 on a Docker host: builds ANY ref of this repo with THIS branch's test-agent.mjs and runs the
# harness against it, isolated like experiments/acp-agents/lab-st.sh (which it uses): own network, WORKSPACE_ROOT,
# database, loopback port, label acp-lab=1. Two builds side by side = two NAMEs.
#   NAME=e45-old REF=b84c160 PORT=3161 ./lab.sh up      NAME=e45-new REF=integration/4.5 PORT=3162 ./lab.sh up
#   NAME=… PORT=… ./lab.sh run [section…]               (output also in $LAB/run-<date>.txt)
#   NAME=… REF=<other ref> ./lab.sh swap                 the backend of another ref on the same data (upgrade, rollback)
#   NAME=… ./lab.sh down                                 containers, network and source; the data stays in $LAB
# upgrade: up (old ref) · run upgrade-before · swap (new ref) within 80 s (the image built before: ./lab.sh build)
#   · run upgrade-after. SESSION_IMAGE shared-terminal-session must exist on the host.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
NAME=${NAME:-e45}
export LAB_NAME=$NAME LAB=${LAB:-$HOME/lab-$NAME} PORT=${PORT:-3161} MAX_RUNNING=${MAX_RUNNING:-6}
src() { # the ref's tree, with this branch's test agent on top
	SRC=$LAB/src
	rm -rf "$SRC"
	mkdir -p "$SRC"
	git -C "$REPO" archive "${REF:?REF}" | tar -x -C "$SRC"
	cp "$REPO/acp-runtime/test-agent.mjs" "$SRC/acp-runtime/test-agent.mjs"
	export SRC
	TAG=$NAME-$(git -C "$REPO" rev-parse --short "$REF")
	export TAG
}
case "${1:-}" in
build)
	src
	docker build -q -t "st-acp-lab-backend:$TAG" "$SRC"
	;;
up | swap)
	src
	bash "$REPO/experiments/acp-agents/lab-st.sh" up
	echo "$NAME: $(git -C "$REPO" rev-parse "$REF") en 127.0.0.1:$PORT"
	;;
run)
	shift
	out=$LAB/run-$(date -u +%Y%m%dT%H%M%SZ).txt
	rc=0
	ST=http://127.0.0.1:$PORT STATE=$LAB/e45-state.json RESTART="docker restart -t 30 $NAME-backend" \
		STATS="docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}}' $NAME-backend" ORIGIN=http://localhost:5174 \
		CRASH="docker kill -s KILL $NAME-backend && sleep 1 && docker start $NAME-backend" \
		node --disable-warning=ExperimentalWarning "$HERE/e45.mjs" "$@" 2>&1 | tee "$out" || rc=$?
	echo "salida: $out"
	exit $rc
	;;
down)
	bash "$REPO/experiments/acp-agents/lab-st.sh" down
	rm -rf "$LAB/src"
	;;
*)
	sed -n 2,11p "$0"
	exit 2
	;;
esac
