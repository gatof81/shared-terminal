#!/bin/bash
# shellcheck disable=SC2016 # every check is a single-quoted expression evaluated by ok(), on purpose
# tests/conf.test.sh — lib/conf.sh: what it accepts, what it refuses, and that nothing is ever executed.
# Runs anywhere (no root, no Docker): bash tests/conf.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=lib/conf.sh
source "$HERE/lib/conf.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}

# shellcheck disable=SC2034
S=("A:sha40:1" "B:uint:?" "L:imagetext:*" "P:abspath:1" "R:name:+")
good() { printf '%s\n' "# comment" "" "A=$(printf 'a%.0s' {1..40})" "P=/srv/k/x/y.txt" "R=one" "R=two" "$@" >"$T/c"; }

good
ok "minimal file loads" 'conf_load "$T/c" S 2>/dev/null'
ok "scalar read" '[ "${CONF[P]}" = /srv/k/x/y.txt ]'
ok "list read in order" '[ "$(conf_list R | tr "\n" ,)" = "one,two," ]'
ok "empty optional list prints nothing" '[ -z "$(conf_list L)" ]'

good "B=7"
ok "optional scalar" 'conf_load "$T/c" S 2>/dev/null && [ "${CONF[B]}" = 7 ]'

good 'L=/app/dist/acp/agents.js|isBootstrapPending' 'L=/acp-runtime/runner.mjs|tu texto final no se le entrega' 'L=/app/dist/x.js|a|b $(id) `id`'
ok "text markers keep spaces, pipes and shell metacharacters verbatim" 'conf_load "$T/c" S 2>/dev/null && [ "$(conf_list L | sed -n 3p)" = "/app/dist/x.js|a|b \$(id) \`id\`" ]'

# Refusals: each must make conf_load fail.
refuse() {
	good "$@"
	! conf_load "$T/c" S 2>/dev/null
}
ok "unknown key" 'refuse "Z=1"'
ok "scalar twice" 'refuse "B=1" "B=2"'
ok "required missing" 'printf "R=x\nP=/a\n" >"$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "required list missing" 'printf "A=%s\nP=/a\n" "$(printf "a%.0s" {1..40})" >"$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "lowercase key" 'refuse "b=1"'
ok "space before =" 'refuse "B =1"'
ok "leading blank in value" 'refuse "B= 1"'
ok "trailing blank in value" 'refuse "B=1 "'
ok "quotes are not stripped (so a quoted uint is invalid)" "refuse 'B=\"1\"'"
ok "command substitution in a typed value" 'refuse "B=\$(id)"'
ok "uint with a leading zero" 'refuse "B=07"'
ok "short sha" 'refuse "A=abc"'
ok "uppercase sha" 'good; sed -i "s/^A=.*/A=$(printf "A%.0s" {1..40})/" "$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "path with .." 'good; sed -i "s|^P=.*|P=/srv/k/../etc/shadow|" "$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "path with ." 'good; sed -i "s|^P=.*|P=/srv/k/./x|" "$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "relative path where absolute required" 'good; sed -i "s|^P=.*|P=root/x|" "$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "path with a space" 'good; sed -i "s|^P=.*|P=/srv/k/a b|" "$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "marker path outside the image dirs" 'refuse "L=/etc/passwd|root"'
ok "marker path with .." 'refuse "L=/app/dist/../../etc/passwd|root"'
ok "marker without text" 'refuse "L=/app/dist/x.js|"'
ok "marker without separator" 'refuse "L=/app/dist/x.js"'
ok "carriage return" 'good; printf "B=1\r\n" >>"$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "tab inside a value" 'good; printf "R=a\tb\n" >>"$T/c"; ! conf_load "$T/c" S 2>/dev/null'
ok "missing file" '! conf_load "$T/nope" S 2>/dev/null'

# Nothing executes: a value that would create a file if evaluated, in a text type, loads and creates nothing.
good "L=/app/dist/x.js|\$(touch $T/pwned)" "L=/app/dist/x.js|\`touch $T/pwned2\`"
conf_load "$T/c" S 2>/dev/null
conf_list L >/dev/null
ok "no evaluation of values" '[ ! -e "$T/pwned" ] && [ ! -e "$T/pwned2" ]'

# Problems are reported with file:line.
good "B=x"
ok "error names file and line" 'grep -q "c:7: B: not a valid uint" <<<"$(conf_load "$T/c" S 2>&1 >/dev/null)"'

# Types used by the real schemas.
# Built here so the file carries nothing shaped like a real id (tools/shape-check.sh).
H12A=$(printf 'a%.0s' {1..12}) H12B=$(printf 'b%.0s' {1..12}) SHA=sha256
for v in "imageid:sha256:$(printf 'a%.0s' {1..64})" "uuid:11111111-2222-4333-8444-555555555555" "https:https://app.example.org" \
	"gitrepo:https://github.com/example/app.git" "window:0100-0200" "groupline:bkgroup:x:1234:alice" \
	"hex12list:$H12A,$H12B" "hex12list:none" "migration:none" "migration:23" "dropped:old_table" "dropped:sessions.recreate_fence" "imagechange:may-equal" \
	"imagepath:/usr/bin/flock" "text:Proyecto archivado · solo lectura" "relpath:session-image/Dockerfile" "envkey:ACP_AGENTS_ENABLED" \
	"buildfile:docker-compose.yml" "buildfile:.env.example" "buildfile:backend/Dockerfile"; do
	ok "accepts ${v%%:*} ${v#*:}" 'conf_check_value "${v%%:*}" "${v#*:}"'
done
for v in "https:http://x.example" "https:https://x.example/path" "gitrepo:https://github.com/o/r" "window:2400-0100" \
	"hex12list:$H12A," "migration:0" "dropped:a.b.c" "dropped:t;drop" "dropped:T" "dropped:t." "imagepath:/app/distx/a" "text:" "uuid:11111111-2222-4333-8444-55555555555A" \
	"relpath:/abs" "relpath:a/../b" "name:-x" "imageid:$SHA:abc" "nosuchtype:x" \
	"buildfile:session-image/Dockerfile" "buildfile:docker-compose.yaml" "buildfile:./Dockerfile"; do
	ok "refuses ${v%%:*} '${v#*:}'" '! conf_check_value "${v%%:*}" "${v#*:}"'
done

# conf_read_one: one key from a foreign file, quotes stripped once, validated, unique.
printf '# x\nNAS_DEST=u@192.0.2.2:.\nOTHER=$(id)\n' >"$T/n"
ok "read one key from a foreign file" '[ "$(conf_read_one "$T/n" NAS_DEST text)" = "u@192.0.2.2:." ]'
printf 'K="abc"\n' >"$T/n"
ok "one pair of quotes stripped" '[ "$(conf_read_one "$T/n" K name)" = abc ]'
printf 'K=a\nK=b\n' >"$T/n"
ok "a duplicated key is refused" '! conf_read_one "$T/n" K name'
printf 'X=a\n' >"$T/n"
ok "an absent key is refused" '! conf_read_one "$T/n" K name'

# conf_file_safe / conf_dir_safe: symlinks and wrong types are refused whatever their owner.
mkdir -p "$T/d"; : >"$T/d/f"; ln -s "$T/d/f" "$T/lf"; ln -s "$T/d" "$T/ld"
ok "conf_file_safe refuses a symlink" '! conf_file_safe "$T/lf"'
ok "conf_file_safe refuses a directory" '! conf_file_safe "$T/d"'
ok "conf_dir_safe refuses a symlink" '! conf_dir_safe "$T/ld"'
ok "conf_dir_safe refuses a regular file" '! conf_dir_safe "$T/d/f"'
ok "conf_dir_safe refuses a missing dir" '! conf_dir_safe "$T/nope"'
ok "a non-root owner is refused (file and dir)" '[ "$(id -u)" = 0 ] || { ! conf_file_safe "$T/d/f" && ! conf_dir_safe "$T/d"; }'

# The shipped data files load with the shipped schemas.
ok "host.conf.example is valid" 'conf_load "$HERE/host.conf.example" HOST_SCHEMA'

echo "conf tests: $pass passed, $fail failed"
[ "$fail" = 0 ]
