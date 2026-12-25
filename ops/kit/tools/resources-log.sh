#!/bin/bash
# tools/resources-log.sh — cheap periodic record of the host's memory, CPU and disk (7A·4 P2, task #949).
#
# Not a step of the deploy order: cron runs it (every 15 min, README.md → "Registro de recursos"). Each run
# APPENDS to one file the lines below, and once per UTC day the first-level du of the given directories:
#
#   <ts> host  load=<1m>,<5m>,<15m> cpu=<user>,<nice>,<system>,<idle>,<iowait>,<irq>,<softirq>,<steal>
#              mem_total=<B> mem_avail=<B> swap_used=<B>
#   <ts> df    size=<B> avail=<B> path=<p>
#   <ts> ctr   id=<12 hex> mem=<B> anon=<B> peak=<B> oom_kill=<n> cpu_usec=<n> nr_throttled=<n>
#              throttled_usec=<n> pids=<n> name=<container name or ->
#   <ts> du    bytes=<B> path=<p>          (once per day)
#
# cpu= are /proc/stat's cumulative jiffies and the ctr counters are cumulative too: the reader takes the
# difference between two lines. A value that cannot be read is "-". path= and name= go last, so a path with
# spaces still parses. Only reads: /proc, the containers' cgroup v2 files, df, du, and `docker ps` for names.
#
# Size cap: when the file reaches --max-bytes it moves to <file>.1 (the previous .1 is dropped), so the
# record never takes more than twice the cap.
#
# Usage: resources-log.sh --out <file> [--max-bytes <n>] [--df <path>]... [--du <dir>]...
# Exit: 0 written (or another run still holds the lock: skipped), 1 could not write, 2 usage.
set -uo pipefail
umask 077

PROC=${ST_RES_PROC:-/proc}
CGROUP=${ST_RES_CGROUP:-/sys/fs/cgroup}
OUT="" MAX=$((8 * 1024 * 1024)) DF=() DU=()

usage() {
	echo "USAGE: $*" >&2
	echo "resources-log.sh --out <file> [--max-bytes <n>] [--df <path>]... [--du <dir>]..." >&2
	exit 2
}
while [ $# -gt 0 ]; do
	[ $# -ge 2 ] || usage "$1 needs a value"
	case $1 in
	--out) OUT=$2 ;;
	--max-bytes) MAX=$2 ;;
	--df) DF+=("$2") ;;
	--du) DU+=("$2") ;;
	*) usage "unknown argument: $1" ;;
	esac
	shift 2
done
[ -n "$OUT" ] || usage "--out is required"
[[ $MAX =~ ^[1-9][0-9]{3,10}$ ]] || usage "--max-bytes must be an integer of at least 1000"

# A daily du of a large tree can outlast the 15 minutes: the next run skips instead of piling up.
exec 9>>"$OUT.lock" || exit 1
flock -n 9 || exit 0

TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
DAY=${TS%%T*}

# val <file> — the file's first line, or "-".
val() {
	local v
	{ IFS= read -r v <"$1"; } 2>/dev/null && [ -n "$v" ] && echo "$v" || echo -
}
# key <file> <key> — the value of "<key> <n>" in a flat-keyed file (memory.stat, cpu.stat, memory.events).
key() {
	local k v
	while read -r k v; do [ "$k" = "$2" ] && { echo "$v"; return; }; done 2>/dev/null <"$1"
	echo -
}

host_line() {
	local l1 l5 l15 _ c user nice sys idle iow irq sirq steal k v total=- avail=- st=- sf=-
	read -r l1 l5 l15 _ 2>/dev/null <"$PROC/loadavg" || l1=- l5=- l15=-
	read -r c user nice sys idle iow irq sirq steal _ 2>/dev/null <"$PROC/stat"
	[ "${c:-}" = cpu ] || user=- nice=- sys=- idle=- iow=- irq=- sirq=- steal=-
	while read -r k v _; do
		case $k in
		MemTotal:) total=$((v * 1024)) ;;
		MemAvailable:) avail=$((v * 1024)) ;;
		SwapTotal:) st=$v ;;
		SwapFree:) sf=$v ;;
		esac
	done 2>/dev/null <"$PROC/meminfo"
	local swap=-
	[ "$st" != - ] && [ "$sf" != - ] && swap=$(((st - sf) * 1024))
	echo "$TS host load=$l1,$l5,$l15 cpu=$user,$nice,$sys,$idle,$iow,$irq,$sirq,$steal mem_total=$total mem_avail=$avail swap_used=$swap"
}

df_lines() {
	local p size avail
	for p in "${DF[@]}"; do
		if read -r size avail < <(df -P -B1 -- "$p" 2>/dev/null | awk 'NR==2 {print $2, $4}') && [ -n "$avail" ]; then
			echo "$TS df size=$size avail=$avail path=$p"
		else
			echo "$TS df size=- avail=- path=$p"
		fi
	done
}

# Docker's container cgroups: docker-<id>.scope with the systemd driver, docker/<id> with cgroupfs.
ctr_lines() {
	local -A names=()
	local id n d full
	if command -v docker >/dev/null 2>&1; then
		while read -r id n; do [ -n "$id" ] && names[$id]=$n; done < <(docker ps --no-trunc --format '{{.ID}} {{.Names}}' 2>/dev/null)
	fi
	shopt -s nullglob
	for d in "$CGROUP"/system.slice/docker-*.scope "$CGROUP"/docker/*; do
		[ -f "$d/memory.current" ] || continue
		full=${d##*/}
		full=${full#docker-}
		full=${full%.scope}
		[[ $full =~ ^[0-9a-f]{64}$ ]] || continue
		echo "$TS ctr id=${full:0:12} mem=$(val "$d/memory.current") anon=$(key "$d/memory.stat" anon)" \
			"peak=$(val "$d/memory.peak") oom_kill=$(key "$d/memory.events" oom_kill)" \
			"cpu_usec=$(key "$d/cpu.stat" usage_usec) nr_throttled=$(key "$d/cpu.stat" nr_throttled)" \
			"throttled_usec=$(key "$d/cpu.stat" throttled_usec) pids=$(val "$d/pids.current") name=${names[$full]:--}"
	done
	shopt -u nullglob
}

# Once per UTC day, at the lowest CPU and I/O priority. The day is recorded only after du finished, so a run
# killed halfway is retried by the next one.
du_lines() {
	[ "${#DU[@]}" -gt 0 ] || return 0
	[ "$(val "$OUT.du-day")" = "$DAY" ] && return 0
	local d e b
	local low=(nice -n 19)
	command -v ionice >/dev/null 2>&1 && low+=(ionice -c 3)
	shopt -s nullglob dotglob
	for d in "${DU[@]}"; do
		[ -d "$d" ] || { echo "$TS du bytes=- path=$d"; continue; }
		for e in "${d%/}"/*; do
			b=$("${low[@]}" du -sx -B1 -- "$e" 2>/dev/null | awk 'END {print $1}')
			echo "$TS du bytes=${b:--} path=$e"
		done
	done
	shopt -u nullglob dotglob
	echo "$DAY" >"$OUT.du-day"
}

lines=$(host_line; df_lines; ctr_lines; du_lines)

if [ -f "$OUT" ] && [ "$(stat -c %s -- "$OUT")" -ge "$MAX" ]; then
	mv -f -- "$OUT" "$OUT.1" || exit 1
fi
# One write per run: a reader never sees half a run.
printf '%s\n' "$lines" >>"$OUT" || exit 1
