#!/usr/bin/env bash
# Block B of the pre-release essential set (docs/REGRESSIONS.md › Conjunto esencial, #352), in
# one command on the lab's Docker host: lab A up (lab-st.sh, budgets and MAX_RUNNING the scripts
# need), a fresh lab B for the restore of tasks-acceptance S15, then acp-acceptance.mjs (with
# RESTART_CMD), tasks-acceptance.mjs, slots-pilot.mjs and, when present, the terminal check of
# block C. Each step's output goes to one log file (attach it as evidence: st share <log>); at the
# end, a summary with each step's PASS/FAIL count, exit code and time, and the total.
#   SRC=<repo snapshot> ./block-b.sh [log file]
#   DRY=1 ./block-b.sh            prints the steps, runs nothing
# Defaults (override in the environment): ACP_GOAL_BUDGET=150 ACP_TASK_BUDGET=3 MAX_RUNNING=3
# (what tasks-acceptance and slots-pilot are written for), IDLE_MS=120000 (tasks S14; its own
# default is 10 min). Lab B lives in a new directory per run ($HOME/acp-lab2-<run>, never reused:
# S15 needs one nobody logged into); it is stopped at the end, its directory stays.
# Exit 1 if any step failed.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
RUN=$(date -u +%Y%m%dT%H%M%SZ)
LOG=${1:-${LAB:-$HOME/acp-lab}/block-b-$RUN.log}
PORT_A=${PORT:-3101}
PORT_B=${PORT_B:-3102}
LAB_A=${LAB:-$HOME/acp-lab}
LAB_B=$HOME/acp-lab2-$RUN
NAME_A=${LAB_NAME:-acplab}
# Both labs run the same snapshot (lab-st.sh defaults SRC to $LAB/src, which lab B's new dir lacks).
export SRC=${SRC:-$LAB_A/src}
export ACP_GOAL_BUDGET=${ACP_GOAL_BUDGET:-150} ACP_TASK_BUDGET=${ACP_TASK_BUDGET:-3} MAX_RUNNING=${MAX_RUNNING:-3}
export IDLE_MS=${IDLE_MS:-120000}
ST_A=http://127.0.0.1:$PORT_A

steps=() results=()
step() { # step <name> <command…>
	local name=$1 start code pass fail
	shift
	steps+=("$name")
	if [ -n "${DRY:-}" ]; then
		echo "[$name] $*"
		results+=("dry")
		return 0
	fi
	echo "── $name ── $(date -u +%FT%TZ)" | tee -a "$LOG"
	start=$(date +%s)
	"$@" 2>&1 | tee -a /dev/stderr >>"$LOG"
	code=${PIPESTATUS[0]}
	pass=$(sed -n "/^── $name ──/,\$p" "$LOG" | grep -cE '^PASS [^—]' || true)
	fail=$(sed -n "/^── $name ──/,\$p" "$LOG" | grep -cE '^FAIL [^—]' || true)
	results+=("exit $code · PASS $pass · FAIL $fail · $(($(date +%s) - start)) s")
	return "$code"
}

[ -n "${DRY:-}" ] || {
	mkdir -p "$(dirname "$LOG")"
	echo "block B · run $RUN · SRC=$SRC · $ST_A · budgets goal=$ACP_GOAL_BUDGET task=$ACP_TASK_BUDGET · MAX_RUNNING=$MAX_RUNNING · IDLE_MS=$IDLE_MS" | tee "$LOG"
}
t0=$(date +%s)

# The labs first: without them nothing else is meaningful, so a failure here stops the run.
if ! step "lab A up" "$HERE/lab-st.sh" up ||
	! step "lab B up (fresh)" env LAB="$LAB_B" LAB_NAME=acplab2 PORT="$PORT_B" ENV_FILE="$LAB_A/backend.env" "$HERE/lab-st.sh" up; then
	echo "a lab did not come up: see $LOG" >&2
	exit 1
fi
step "acp-acceptance" env ST="$ST_A" LAB_LOGIN=1 RESTART_CMD="docker restart $NAME_A-backend" node "$HERE/../../ops/kit/tools/acp-acceptance.mjs"
step "tasks-acceptance" env ST="$ST_A" LAB_LOGIN=1 LAB_B_ST="http://127.0.0.1:$PORT_B" LAB_A_CONTAINER="$NAME_A-backend" LAB_B_CONTAINER=acplab2-backend node "$HERE/tasks-acceptance.mjs"
step "slots-pilot" env ST="$ST_A" node "$HERE/slots-pilot.mjs"
if [ -f "$HERE/../terminal/terminal-check.mjs" ]; then
	step "terminal (block C)" env ST="$ST_A" LAB_LOGIN=1 DOCKER_CLI=1 RESTART_CMD="docker restart $NAME_A-backend" node "$HERE/../terminal/terminal-check.mjs"
fi
step "lab B down" env LAB="$LAB_B" LAB_NAME=acplab2 "$HERE/lab-st.sh" down

[ -n "${DRY:-}" ] && exit 0
failed=0
{
	echo
	echo "── summary ── run $RUN · total $(($(date +%s) - t0)) s"
	for i in "${!steps[@]}"; do
		echo "${steps[$i]}: ${results[$i]}"
		case ${results[$i]} in "exit 0 "* | dry) ;; *) failed=1 ;; esac
	done
	echo "$([ $failed = 0 ] && echo PASS || echo FAIL) — log: $LOG"
} | tee -a "$LOG"
grep -q '^PASS — log:' <(tail -1 "$LOG")
