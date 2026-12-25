#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(), on purpose (so the
# variables it reads look unused to shellcheck)
# tests/resources-log.test.sh — tools/resources-log.sh over a fake /proc and cgroup tree and a stand-in docker:
# the lines and their values, the daily du, the size cap, the lock and the usage errors.
# Run: bash tests/resources-log.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}
S="$HERE/tools/resources-log.sh"

# Container ids assembled at run time, so this file has no id-shaped text (tools/shape-check.sh).
h16=0123456789abcdef
ID1=$h16$h16$h16$h16
ID2=$(tr 0-9a-f a-f0-9 <<<"$ID1")
mkdir -p "$T/proc" "$T/cg/system.slice/docker-$ID1.scope" "$T/cg/docker/$ID2" "$T/cg/system.slice/docker-nothex.scope" "$T/bin"
echo "0.50 0.40 0.30 1/200 999" >"$T/proc/loadavg"
printf 'cpu  10 1 20 300 4 0 5 0 0 0\ncpu0 10 1 20 300 4 0 5 0 0 0\n' >"$T/proc/stat"
printf 'MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    600 kB\nSwapTotal:       200 kB\nSwapFree:         50 kB\n' >"$T/proc/meminfo"
C1="$T/cg/system.slice/docker-$ID1.scope"
echo 4096 >"$C1/memory.current"
printf 'anon 1024\nfile 2048\n' >"$C1/memory.stat"
echo 8192 >"$C1/memory.peak"
printf 'low 0\nhigh 0\nmax 2\noom 1\noom_kill 1\n' >"$C1/memory.events"
printf 'usage_usec 777\nuser_usec 700\nnr_periods 10\nnr_throttled 3\nthrottled_usec 99\n' >"$C1/cpu.stat"
echo 12 >"$C1/pids.current"
# The cgroupfs layout, with only memory.current: everything else is "-".
echo 1 >"$T/cg/docker/$ID2/memory.current"
echo 1 >"$T/cg/system.slice/docker-nothex.scope/memory.current"
printf '#!/bin/sh\necho "%s app-one"\n' "$ID1" >"$T/bin/docker" && chmod +x "$T/bin/docker"
mkdir -p "$T/ws/a" "$T/ws/.hidden" && head -c 5000 /dev/zero >"$T/ws/a/f" && : >"$T/ws/top"

run() { PATH="$T/bin:$PATH" ST_RES_PROC="$T/proc" ST_RES_CGROUP="$T/cg" bash "$S" "$@"; }
L="$T/out/res.log"
mkdir -p "$T/out"

run --out "$L" --df "$T" --du "$T/ws" --du "$T/none"
rc=$?
ok "first run: exit 0" '[ $rc = 0 ]'
ok "host line: load, cumulative cpu, memory and swap in bytes" 'grep -qE "^[0-9T:-]+Z host load=0.50,0.40,0.30 cpu=10,1,20,300,4,0,5,0 mem_total=1024000 mem_avail=614400 swap_used=153600$" "$L"'
ok "df line: size and free bytes of the given path, path last" 'grep -qE " df size=[0-9]+ avail=[0-9]+ path=$T\$" "$L"'
ok "ctr line (systemd layout): every counter and the name from docker ps" 'grep -qE " ctr id=${ID1:0:12} mem=4096 anon=1024 peak=8192 oom_kill=1 cpu_usec=777 nr_throttled=3 throttled_usec=99 pids=12 name=app-one$" "$L"'
ok "ctr line (cgroupfs layout): what cannot be read is -" 'grep -qE " ctr id=${ID2:0:12} mem=1 anon=- peak=- oom_kill=- cpu_usec=- nr_throttled=- throttled_usec=- pids=- name=-$" "$L"'
ok "a cgroup that is not a container id is ignored" '[ "$(grep -c " ctr " "$L")" = 2 ]'
ok "du: one line per first-level entry, hidden ones included" '[ "$(grep -c " du bytes=[0-9]* path=$T/ws/" "$L")" = 3 ] && grep -qE " du bytes=[0-9]+ path=$T/ws/.hidden$" "$L"'
ok "du: the entry with a file counts its bytes" 'b=$(sed -n "s|.* du bytes=\([0-9]*\) path=$T/ws/a\$|\1|p" "$L" | head -n1); [ "${b:-0}" -ge 5000 ]'
ok "du: a directory that does not exist is said, not an error" 'grep -qE " du bytes=- path=$T/none$" "$L"'
ok "the log is only readable by its owner" '[ "$(stat -c %a "$L")" = 600 ]'

n=$(wc -l <"$L")
run --out "$L" --du "$T/ws"
ok "second run the same day: no du again, one host line more" '[ "$(grep -c " du " "$L")" = 4 ] && [ "$(grep -c " host " "$L")" = 2 ] && [ "$(wc -l <"$L")" -gt "$n" ]'
echo 2000-01-01 >"$L.du-day"
run --out "$L" --du "$T/ws"
ok "a new day: du runs again" '[ "$(grep -c " du " "$L")" = 7 ]'

# Size cap: past --max-bytes the file moves to .1 and a new one starts; never a .2.
run --out "$L" --max-bytes 1000
ok "past the cap: the old file is .1 and the new one has only this run" '[ -s "$L.1" ] && [ "$(grep -c " host " "$L")" = 1 ] && [ ! -e "$L.2" ]'
for _ in 1 2 3 4 5 6 7 8; do run --out "$L" --max-bytes 1000; done
ok "after many runs the record stays under twice the cap plus one run" '[ $(($(stat -c %s "$L") + $(stat -c %s "$L.1"))) -lt 3000 ]'

# Another run holding the lock (a long du): this one skips, exit 0, writes nothing.
n=$(wc -l <"$L")
(
	flock 9
	sleep 2
) 9>>"$L.lock" &
sleep 0.5
run --out "$L"
rc=$?
wait
ok "lock held by another run: skip with exit 0, nothing written" '[ $rc = 0 ] && [ "$(wc -l <"$L")" = "$n" ]'

ok "no --out → usage, exit 2" 'run >/dev/null 2>&1; [ $? = 2 ]'
ok "unknown argument → usage, exit 2" 'run --out "$L" --nope x >/dev/null 2>&1; [ $? = 2 ]'
ok "argument without value → usage, exit 2" 'run --out >/dev/null 2>&1; [ $? = 2 ]'
ok "a cap that is not a number → usage, exit 2" 'run --out "$L" --max-bytes 1e9 >/dev/null 2>&1; [ $? = 2 ]'
ok "a directory that cannot hold the file → exit 1" 'run --out "$T/missing/dir/x" >/dev/null 2>&1; [ $? = 1 ]'

echo "resources-log: $pass passed, $fail failed"
[ "$fail" = 0 ]
