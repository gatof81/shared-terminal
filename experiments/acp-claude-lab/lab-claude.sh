#!/bin/bash
# A2 lab (#871): the local lab of ../5d-sim/local/lab.sh (backend of a repo ref on this
# host, fake Docker, simulated GitHub; no Docker, all on 127.0.0.1) with the REAL
# claude-agent-acp runtimes installed side by side next to the test one, as
# production keeps them (<runtime dir>/claude-acp-<version>/agent).
#   LAB=/tmp/st-tmp/acp-claude-lab/lab PORT_BASE=20500 ./lab-claude.sh up <git ref> [version…]
#   ./lab-claude.sh down
# Versions default to 0.108.0 0.119.0, installed once in RT (acp-runtime/install.sh) and
# copied into the lab's runtime dir on every `up` (a reset wipes the workspace root).
# Lab-only patch: the runner's [st-check] after 30 s instead of 10 min (BG_CHECK_MS).
# The agents' Claude login is NOT set here: runner-lab.mjs copies the lab home's
# copy into each fake container's home, and nothing else.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(git -C "$HERE" rev-parse --show-toplevel)
LABSH=$HERE/../5d-sim/local/lab.sh
export LAB=${LAB:-/tmp/st-tmp/acp-claude-lab/lab} PORT_BASE=${PORT_BASE:-20500}
RT=${RT:-/tmp/st-tmp/acp-claude-lab/rt}
case "${1:-}" in
up)
	ref=${2:?ref}
	shift 2
	versions=("$@")
	[ ${#versions[@]} -gt 0 ] || versions=(0.108.0 0.119.0)
	bash "$LABSH" build "$ref"
	sed -i 's/env.BG_CHECK_MS ?? 10 \* 60_000/env.BG_CHECK_MS ?? 30_000/' "$LAB/src/acp-runtime/runner.mjs"
	grep -q 'BG_CHECK_MS ?? 30_000' "$LAB/src/acp-runtime/runner.mjs"
	bash "$LABSH" reset
	for v in "${versions[@]}"; do
		bash "$REPO/acp-runtime/install.sh" "$RT" "$v" >/dev/null
		rm -rf "$LAB/ws/.acp-runtime/claude-acp-$v"
		cp -a "$RT/claude-acp-$v" "$LAB/ws/.acp-runtime/"
		# The fake container runs the wrapper as is: it must name this host's path, not /opt/st-acp.
		printf '#!/bin/sh\nexec node "%s/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js" "$@"\n' \
			"$LAB/ws/.acp-runtime/claude-acp-$v" >"$LAB/ws/.acp-runtime/claude-acp-$v/agent"
		chmod 755 "$LAB/ws/.acp-runtime/claude-acp-$v/agent"
	done
	ls "$LAB/ws/.acp-runtime"
	;;
down)
	[ -f "$LAB/be.pid" ] && bash "$LABSH" be stop || true
	for p in /proc/[0-9]*; do
		[ "$(readlink "$p/cwd" 2>/dev/null)" = "$LAB" ] && tr '\0' ' ' <"$p/cmdline" 2>/dev/null | grep -qE '^node .*(fakedock|ghsim)\.mjs' && kill "${p#/proc/}"
	done
	[ -d "$LAB/fk" ] && python3 "$HERE/../5d-sim/local/killdir.py" "$LAB/fk"
	true
	;;
*)
	sed -n 2,12p "$0"
	exit 2
	;;
esac
