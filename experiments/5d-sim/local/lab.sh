#!/bin/bash
# Local lab for the 5D matrix (#223): the backend of a repo snapshot on this
# host, a fake Docker (fakedock.mjs, from 5a-faults) and the simulated GitHub
# (../ghsim.mjs). No Docker, nothing exposed: everything on 127.0.0.1.
#   LAB=/tmp/e5d PORT_BASE=20400 ./lab.sh build <git ref> [node_modules dir]
#   ./lab.sh reset            everything down, fresh database, all up
#   ./lab.sh be start|stop|crash
#   ./lab.sh env              the variables sim.mjs needs
# Ports: PORT_BASE+10 backend, +3 fake Docker, +1 simulated GitHub.
# $LAB/env.extra (optional) is read after $LAB/env on every backend start
# (ST_BUILD_SHA, a shorter ACP_WAIT_TTL_MS…).
set -euo pipefail
LAB=${LAB:-/tmp/e5d}
PB=${PORT_BASE:-20400}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(git -C "$HERE" rev-parse --show-toplevel)
BEP=$((PB + 10)) FDP=$((PB + 3)) GHP=$((PB + 1))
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
ACP_GITHUB_API_URL=http://127.0.0.1:$GHP
ACP_WAIT_POLL_MS=1000
ACP_WAIT_TTL_MS=3600000
E
fi
be() {
	case $1 in
	start)
		(cd "$LAB/src/backend" && set -a && . "$LAB/env" && { [ ! -f "$LAB/env.extra" ] || . "$LAB/env.extra"; } && set +a &&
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
case "${1:-}" in
build)
	rm -rf "$LAB/src" && mkdir "$LAB/src"
	git -C "$REPO" archive "${2:?ref}" | tar -x -C "$LAB/src"
	if [ -n "${3:-}" ]; then ln -s "$3" "$LAB/src/backend/node_modules"; else (cd "$LAB/src/backend" && npm ci --no-audit --no-fund); fi
	(cd "$LAB/src/backend" && node_modules/.bin/tsc)
	# The fake container has no /opt/st-acp mount: the test runtime's shim finds the agent next to itself.
	sed -i 's#exec node ${exports.RUNTIME_MOUNT}/st/test-agent.mjs#exec node "$(dirname "$0")/../st/test-agent.mjs"#; s#exec node ${RUNTIME_MOUNT}/st/test-agent.mjs#exec node "$(dirname "$0")/../st/test-agent.mjs"#' "$LAB/src/backend/dist/acp/agents.js"
	grep -q 'dirname "$0")/../st/test-agent.mjs' "$LAB/src/backend/dist/acp/agents.js"
	# Lab-only directives for the 5D matrix, driven by marker files in <state>/test-agent:
	# - rewait (§8 row 17, loops): a delivered «fallaron» result of PR N makes the test agent
	#   declare `st wait pr N checks` again 2 s later, inside that delivery (its task, key and
	#   root), as a looping agent would;
	# - hold-system (§8 row 10): a delivered result («[Shared Terminal · …») runs a 25 s tool call before answering,
	#   so a delivery can be cut mid-turn.
	python3 - "$LAB/src/acp-runtime/test-agent.mjs" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = '\tif (/^\\[st-recovery\\]/.test(header) || /^\\[st-recovery\\]/.test(body) || header.includes("de @system")) {'
assert old in s, "test-agent anchor not found"
new = ('\tif (header.includes("de @system") && existsSync(`${DIR}/hold-system`) && /^\\[Shared Terminal · /.test(body)) {\n'
	'\t\tconst id = `t${++tool}`;\n'
	'\t\tupdate(sessionId, { sessionUpdate: "tool_call", toolCallId: id, title: "hold-system 25", kind: "execute", status: "in_progress" });\n'
	'\t\tawait sleep(25000);\n'
	'\t\tupdate(sessionId, { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });\n'
	'\t\tawait say(`hold-system terminado ${ctx}`);\n'
	'\t} else if (header.includes("de @system") && existsSync(`${DIR}/rewait`) && /^Resultado: fallaron/m.test(body) && (m = /^Qué: checks del PR #(\\d+)/m.exec(body))) {\n'
	'\t\tawait sleep(2000);\n\t\tawait stTool(["wait", "pr", m[1], "checks"]);\n\t} else ' + old[1:])
open(p, 'w').write(s.replace(old, new, 1))
PY
	# Lab-only: every prompt's header and body to <state>/test-agent/headers.ndjson.
	python3 "$HERE/hdrpatch.py" "$LAB/src/acp-runtime/test-agent.mjs"
	;;
reset)
	[ -f "$LAB/be.pid" ] && be stop || true
	for p in $(own "$LAB" fakedock.mjs) $(own "$LAB" ghsim.mjs); do kill "$p"; done
	python3 "$HERE/killdir.py" "$LAB/fk"
	rm -rf "$LAB/fk" "$LAB/ws" "$LAB/db/n.sqlite"* "$LAB/fk-delay"
	mkdir -p "$LAB/ws" "$LAB/db"
	(cd "$LAB" && LAB=$LAB FAKEDOCK_PORT=$FDP setsid -f node "$HERE/fakedock.mjs" >"$LAB/fd.log" 2>&1 </dev/null)
	(cd "$LAB" && PORT=$GHP setsid -f node "$HERE/../ghsim.mjs" >"$LAB/gh.log" 2>&1 </dev/null)
	sleep .5
	(cd "$LAB/src/backend" && set -a && . "$LAB/env" && set +a && node -e "require('./dist/db.js').initDb().then(()=>process.exit(0))" >/dev/null 2>&1)
	be start
	;;
be) be "${2:?start|stop|crash}" ;;
env)
	echo "ST=http://127.0.0.1:$BEP GH=http://127.0.0.1:$GHP DOCKER=http://127.0.0.1:$FDP DB_PATH=$LAB/db/n.sqlite ENVFILE=$LAB/env DIST=$LAB/src/backend/dist LAB=$LAB BE='$HERE/lab.sh be'"
	;;
*)
	sed -n 2,9p "$0"
	exit 2
	;;
esac
