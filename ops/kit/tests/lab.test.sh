#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(): what it reads looks unused
# tests/lab.test.sh — the lab (bin/lab.sh, lib/lab.sh) without root or Docker: what it may remove (only what has its
# name AND its label, never another lab's or production's), the one-at-a-time rule, that no production filter takes
# a lab's names for a session's, and the order and limits of the script itself. Run: bash tests/lab.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(cd "$HERE/../.." && pwd)
S=$HERE/bin/lab.sh
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
ok() {
	if eval "$2"; then pass=$((pass + 1)); else
		echo "FAIL: $1"
		fail=$((fail + 1))
	fi
}
# shellcheck source=../lib/checks.sh
source "$HERE/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$HERE/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$HERE/lib/common.sh"
LAB_BASE=$T/base
# shellcheck source=lib/lab.sh
source "$HERE/lib/lab.sh"
mkdir -m 0700 "$LAB_BASE"

# docker, from fixtures: $T/containers and $T/images hold `<name> <lab label or ->` lines; $T/docker-fail fails it.
: >"$T/containers"
: >"$T/images"
# shellcheck disable=SC2032 # the libraries call it directly, never through xargs
docker() {
	[ -e "$T/docker-fail" ] && return 1
	local f want
	case "$1 $2" in
	"ps -a" | "image ls")
		f=$T/containers
		[ "$1" = image ] && f=$T/images
		if [ "$3" = --filter ]; then
			want=${4#label=st-ops.lab}
			awk -v w="${want#=}" -v any="$([ -z "$want" ] && echo 1)" '$2 != "-" && (any || $2 == w) { print $1 }' "$f"
		else awk '{ print $1 }' "$f"; fi
		;;
	"container inspect" | "image inspect")
		f=$T/containers
		[ "$1" = image ] && f=$T/images
		awk -v r="${!#}" '$1 == r { print ($2 == "-" ? "<no value>" : $2); found = 1 } END { exit !found }' "$f"
		;;
	*) return 9 ;;
	esac
}
obj() { lab_objects "$1" | LC_ALL=C sort | paste -sd'|'; }
labdir() { mkdir -m 0700 "$LAB_BASE/stlab-$1" && echo "${2:-$1}" >"$LAB_BASE/stlab-$1/.stlab"; }

# ── names ──
H12=0123456789ab # shape-ok: a tag of 12 hex, as run builds
for n in ab a1b2c3d4e5f6 0; do ok "name [$n] is a lab name" '[[ $n =~ $LAB_NAME_RE ]]'; done # shape-ok
for n in "" Ab a-b a_b a.b ../x abcdefghijklm "a b"; do ok "name [$n] is not a lab name" '! [[ $n =~ $LAB_NAME_RE ]]'; done
lab_names ab
ok "the names of lab ab" '[ "$LAB_DIR|$LAB_APP|$LAB_TOOL|$LAB_REPO" = "$LAB_BASE/stlab-ab|stlab-ab-app|stlab-ab-tool|stlab-ab" ]'
ok "the script refuses a name off the pattern before anything (USAGE)" 'grep -qF "esac && [[ \$NAME =~ \$LAB_NAME_RE ]] || usage " "$S"'

# ── no production filter takes a lab's names for a session's ──
LABNAMES="stlab-ab-app stlab-ab-tool stlab-a1b2c3d4e5f6-app stlab-0-tool stlab-ab" # shape-ok
ok "session_lines (the kit's sessions) recognises no lab name" '[ -z "$(printf "%s\n" $LABNAMES | session_lines)" ]'
ok "session_lines still recognises a session (the check has teeth)" '[ "$(echo st-0a1b2c3d-4e5 | session_lines)" = st-0a1b2c3d-4e5 ]'
ok "no lab name starts with st- (docker ps --filter name=^/st- is a prefix)" '! printf "%s\n" $LABNAMES | grep "^st-" >/dev/null'
re_of() { sed -nE "s|^(export )?const $1 = /(.*)/;\$|\\2|p" "$2"; }
CANON=$(re_of CANONICAL_NAME_RE "$REPO/backend/src/imagePins.ts")
RESERVED=$(re_of RESERVED_NAME_RE "$REPO/backend/src/dockerErrors.ts")
ok "the backend's two session-name patterns were read from its source" '[ -n "$CANON" ] && [ -n "$RESERVED" ]'
backend_match() { python3 -I -c 'import re,sys; print("\n".join(n for n in sys.argv[3:] if re.search(sys.argv[1], n) or re.search(sys.argv[2], n)))' "$CANON" "$RESERVED" "$@"; }
ok "isSessionContainer's names (CANONICAL_NAME_RE, RESERVED_NAME_RE) recognise no lab name" '[ -z "$(backend_match $LABNAMES)" ]'
ok "and they do recognise a session's (the check has teeth)" '[ "$(backend_match st-0a1b2c3d-4e5 st-0a1b2c3d-4e5-old-1 | wc -l)" = 2 ]'
ok "the lab never sets the backend's session label nor binds a session's workspace path" '! grep -hvE "^[[:space:]]*#" "$S" "$HERE/lib/lab.sh" | grep -E "io\.shared-terminal|/home/developer/workspace" >/dev/null'

# ── lab_objects: only what has both marks ──
ok "nothing of lab ab: no line" '[ -z "$(obj ab)" ]'
printf '%s\n' "stlab-ab-app ab" "stlab-ab-tool ab" "stlab-abc-app abc" "st-0a1b2c3d-4e5 -" "shared-terminal-app-1 -" >"$T/containers"
printf '%s\n' "stlab-ab:$H12 ab" "stlab-abc:$H12 abc" "shared-terminal-app:latest -" >"$T/images"
labdir ab
labdir abc
ok "both marks: its two containers, its image, its directory" '[ "$(obj ab)" = "own container stlab-ab-app|own container stlab-ab-tool|own dir $LAB_BASE/stlab-ab|own image stlab-ab:$H12" ]'
ok "a lab whose name extends another's is not that lab (stlab-abc is not ab's)" '! lab_objects ab | grep abc >/dev/null'
ok "production's containers and images are never listed" '! lab_objects ab | grep -E "st-0a1b2c3d|shared-terminal" >/dev/null'
printf '%s\n' "stlab-ab-app -" >"$T/containers"
ok "the lab's name without its label is kept" '[ "$(obj ab | tr "|" "\n" | grep container)" = "keep container stlab-ab-app: it has the lab'"'"'s name but not its label" ]'
printf '%s\n' "stlab-ab-app abc" >"$T/containers"
ok "the lab's name with another lab's label is kept" 'obj ab | grep -F "keep container stlab-ab-app: it has the lab'"'"'s name but not its label" >/dev/null'
printf '%s\n' "prod-worker ab" "stlab-ab-other ab" >"$T/containers"
ok "the lab's label on a name that is not the lab's is kept (production's or not)" 'obj ab | grep -F "keep container prod-worker: not a name of lab ab" >/dev/null && obj ab | grep -F "keep container stlab-ab-other: not a name of lab ab" >/dev/null'
: >"$T/containers"
printf '%s\n' "stlab-ab:latest ab" "stlab-ab:$H12 -" "app-image:rollback-1234567 ab" >"$T/images"
ok "images: a tag that is not 12 hex, the name without the label, the label on another repository: all kept" '[ "$(obj ab | tr "|" "\n" | grep -c "^keep image")" = 3 ] && ! obj ab | grep "^own image" >/dev/null'
: >"$T/images"
rm "$LAB_BASE/stlab-ab/.stlab"
ok "a directory without its mark is kept" 'obj ab | grep -F "keep dir $LAB_BASE/stlab-ab: not a 0700 directory" >/dev/null'
echo abc >"$LAB_BASE/stlab-ab/.stlab"
ok "a directory marked with another name is kept" 'obj ab | grep "^keep dir" >/dev/null'
echo ab >"$LAB_BASE/stlab-ab/.stlab"
chmod 0755 "$LAB_BASE/stlab-ab"
ok "a directory that is not 0700 is kept (the copy carries credentials)" 'obj ab | grep "^keep dir" >/dev/null'
chmod 0700 "$LAB_BASE/stlab-ab"
rm -r "$LAB_BASE/stlab-ab"
mkdir -m 0700 "$T/elsewhere" && echo ab >"$T/elsewhere/.stlab"
ln -s "$T/elsewhere" "$LAB_BASE/stlab-ab"
ok "a link in the directory's place is kept, never followed" 'obj ab | grep "^keep dir" >/dev/null && [ -d "$T/elsewhere" ]'
rm "$LAB_BASE/stlab-ab"
touch "$T/docker-fail"
ok "Docker unreadable: lab_objects answers 2, never an empty list" 'lab_objects ab >/dev/null; [ $? = 2 ]'
rm "$T/docker-fail"

# ── lab_any: one lab at a time ──
rm -r "$LAB_BASE"/stlab-*
ok "nothing of any lab: 1" 'lab_any >/dev/null; [ $? = 1 ]'
printf '%s\n' "st-0a1b2c3d-4e5 -" "shared-terminal-app-1 -" >"$T/containers"
printf '%s\n' "shared-terminal-app:latest -" >"$T/images"
ok "production alone is not a lab" 'lab_any >/dev/null; [ $? = 1 ]'
labdir zz
ok "a lab's directory alone counts" '[ "$(lab_any)" = "dir $LAB_BASE/stlab-zz" ]'
rm -r "$LAB_BASE/stlab-zz"
echo "anything zz" >>"$T/containers"
ok "a container with a lab label counts, whatever its name" '[ "$(lab_any)" = "container anything" ]'
printf '%s\n' "stlab-q-app -" >"$T/containers"
ok "a container with a lab name counts, label or not" '[ "$(lab_any)" = "container stlab-q-app" ]'
: >"$T/containers"
echo "stlab-q:$H12 q" >"$T/images"
ok "a lab's image counts" '[ "$(lab_any)" = "image stlab-q:$H12" ]'
touch "$T/docker-fail"
ok "Docker unreadable: 2, never nothing" 'lab_any >/dev/null; [ $? = 2 ]'
rm "$T/docker-fail"

# ── lab_restore: decided by the restore's exit code ──
# The double is the restore as the backend runs it: its info line "[restore] complete" only when the container's
# LOG_LEVEL lets info through, its error on stderr and exit 1 when it fails ($T/restore-fail).
eval "$(sed -n '/^lab_restore() {/,/^}/p' "$S")"
# shellcheck disable=SC2317 # its docker and copy_key are called by lab_restore
restore_double() {
	docker() {
		[ "$1" = run ] || return 9
		[[ " $* " == *" npm run -s restore "* ]] || return 9
		local lvl=info a
		for a in "$@"; do [[ $a == LOG_LEVEL=* ]] && lvl=${a#LOG_LEVEL=}; done
		[ -e "$T/restore-fail" ] && { echo "the backup's schema is newer than this code" >&2; return 1; }
		[[ $lvl == info || $lvl == debug ]] && echo "[restore] complete from /bk (backup of 2026-01-01T00:00:00Z)"
		return 0
	}
	copy_key() { echo SECRETS_ENCRYPTION_KEY=x; }
	lab_names ab
	LBL=(--label "$LAB_LABEL=ab")
	lab_restore img "$T/bk" "$T/restore.log"
}
ok "lab_restore: the restore under copy_run's LOG_LEVEL=warn, exit 0 ⇒ restored" '(restore_double)'
ok "lab_restore: and its log does not hold the info line (the double has teeth)" '! grep -q "restore\] complete" "$T/restore.log"'
touch "$T/restore-fail"
ok "lab_restore: the restore exits 1 ⇒ failed, its error in the log" '! (restore_double) && grep -qx "the backup'"'"'s schema is newer than this code" "$T/restore.log"'
rm "$T/restore-fail"
# 02b-offhost keeps it: its restore runs at the production default (info) and the exit code decides first.
ok "no other script of the kit decides a restore by an info line of its log" '! grep -rnF "restore\\] complete" "$HERE/bin" "$HERE/lib" | grep -v "/02b-offhost.sh:" >/dev/null'

# ── lab_backup: what up restores ──
mkdir -p "$T/wr/.backups/2026-12-20T01-00-00-000Z" "$T/wr/.backups/pre-r9-0123abc-x" "$T/wr/.backups/st-control-20261227" "$T/wr/.backups/half" "$T/other"
for b in 2026-12-20T01-00-00-000Z pre-r9-0123abc-x st-control-20261227; do echo '{}' >"$T/wr/.backups/$b/manifest.json"; done
echo '{}' >"$T/other/manifest.json"
touch -d '2026-12-20 01:05' "$T/wr/.backups/2026-12-20T01-00-00-000Z/manifest.json"
touch -d '2026-12-25 10:00' "$T/wr/.backups/pre-r9-0123abc-x/manifest.json"
touch -d '2026-12-27 10:00' "$T/wr/.backups/st-control-20261227/manifest.json" "$T/other/manifest.json"
ln -s "$T/other" "$T/wr/.backups/2026-12-28T01-00-00-000Z"
ok "the newest backup with its manifest; not a st-control copy, not a link, not one without a manifest" '[ "$(lab_backup "$T/wr")" = "$T/wr/.backups/pre-r9-0123abc-x" ]'
ok "no backup: it answers 1" '! lab_backup "$T/nowhere"'

# ── the script ──
line() { grep -nE -- "$1" "$S" | head -1 | cut -d: -f1; }
code() { grep -vE '^[[:space:]]*#' "$S"; }
ok "the floor is host.conf LAB_MIN_FREE_GIB, and none is a refusal" 'grep -qF "local floor=\${H[LAB_MIN_FREE_GIB]-} avail" "$S" && grep -qF "[ -n \"\$floor\" ] || stop " "$S"'
ok "the floor key is in the host.conf schema, optional, and public (a threshold)" 'grep -qx "	\"LAB_MIN_FREE_GIB:uint:?\"" "$HERE/lib/conf.sh" && grep -qx LAB_MIN_FREE_GIB "$HERE/public-keys.txt" && grep -q "^LAB_MIN_FREE_GIB=" "$HERE/host.conf.example"'
ok "an unmeasurable disk is a refusal, never a pass" 'grep -qF "[[ \$avail =~ ^[0-9]+\$ ]] || stop " "$S"'
L_UP=$(line '^up\)$') L_RUN=$(line '^run\)$') L_DOWN=$(line '^down\)$')
ok "up: one lab at a time, then the floor, before the directory exists" '[ "$(line "ANY=\\\$\(lab_any\)")" -gt "$L_UP" ] && [ "$(line "^	lab_floor$")" -gt "$(line "ANY=")" ] && [ "$(line "mkdir -m 0700 \"\\\$LAB_DIR\"")" -gt "$(line "^	lab_floor$")" ]'
ok "up: Docker unreadable refuses (any answer but 1 and 0)" 'sed -n "$L_UP,${L_RUN}p" "$S" | grep -F "*) stop \"could not read Docker" >/dev/null'
ok "up: the directory and its two subdirectories are 0700, marked with the name" 'grep -qF "mkdir -m 0700 \"\$LAB_DIR\" \"\$LAB_DIR/db\" \"\$LAB_DIR/ws\"" "$S" && grep -qF "echo \"\$NAME\" >\"\$LAB_DIR/.stlab\"" "$S"'
RUNFLOOR=$(sed -n "$L_RUN,${L_DOWN}p" "$S" | grep -nx "	lab_floor" | cut -d: -f1)
RUNBK=$(sed -n "$L_RUN,${L_DOWN}p" "$S" | grep -n "npm run -s backup" | cut -d: -f1)
ok "run: the floor measured again, before the lab's backup" '[ -n "$RUNFLOOR" ] && [ -n "$RUNBK" ] && [ "$RUNFLOOR" -lt "$RUNBK" ]'
ok "run: the lab's backup and the tree are removed whatever happened" 'grep -qF "trap '"'"'_rc=\$?; rm -rf -- \"\$LAB_DIR/ws/.backups/\$LBK\" \"\$OUT/src\" \"\$OUT/src.git\"; (exit \$_rc); _kit_exit'"'"' EXIT" "$S"'
ok "run: the five steps, in order" 'a=$(line "── 1\\. "); b=$(line "── 2\\. "); c=$(line "── 3\\. "); d=$(line "── 4\\. "); e=$(line "── 5\\. "); [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$d" ] && [ "$d" -lt "$e" ]'
ok "run: the previous image on the new schema is restore-test's own boot_on_copy, not a copy" '[ "$(code | grep -c "boot_on_copy ")" = 4 ] && grep -q "^boot_on_copy \"\$OLDBOOT\"" "$HERE/bin/restore-test.sh" && ! code | grep -F "fetch(\"http://127.0.0.1:3001/health\")" >/dev/null'
for c in "answers /health on the lab's copy" "ledger at the target's last migration" "integrity_check after the migration" "no foreign key violation after the migration" \
	"acp:invariants: no violation" "answers /health on the migrated copy" "every table of the lab's backup with its rows" "answers /health on the restored copy"; do
	ok "run checks: $c" 'grep -qF "$c" "$S" && grep -F "$c" "$S" | grep "chk " >/dev/null'
done
ok "every container of the lab carries its name and its label" '[ "$(code | grep -cE "boot_on_copy \"\\\$LAB_APP\" .*\"\\\$\{LBL\[@\]\}\"")" = 4 ] && grep -qF "copy_run \"\$img\" --name \"\$LAB_TOOL\" \"\${LBL[@]}\"" "$S"'
ok "the target's image carries the lab's name and its label" 'grep -qF "docker build -q \"\${LBL[@]}\" -t \"\$TIMG\"" "$S" && grep -qx "	TIMG=\$LAB_REPO:\${SHA:0:12}" "$S"'
ok "no network, no volume, no Docker socket of its own" '! code | grep -E "docker (network|volume)|docker\.sock|--network [^n]" >/dev/null'
ok "the lab's backend is removed only after its label is checked" 'grep -qF "lab_app_ours && remove_container \"\$LAB_APP\" || stop" "$S" && ! code | grep -q "docker rm" && [ "$(code | grep -c "remove_container \"\$LAB_APP\" || stop")" = 3 ]'
ok "down removes each container through remove_container (looked for after its rm)" 'sed -n "$L_DOWN,\$p" "$S" | grep -F "container) remove_container \"\$ref\" && echo \"  removed container \$ref\" ||" >/dev/null'
ok "down removes only lab_objects' own lines; a kept one makes it FAIL" 'sed -n "$L_DOWN,\$p" "$S" | grep -F "[ \"\$what\" = own ] && [ \"\$k\" = \"\$kind\" ] || continue" >/dev/null && sed -n "$L_DOWN,\$p" "$S" | grep -F "grep '"'"'^keep '"'"'" >/dev/null'
ok "down: containers before images before the directory" 'grep -qx "	for kind in container image dir; do" "$S"'
ok "never the live database, the host's workspaces or production's names" '! code | grep -E "DB_DIR|/var/lib/shared-terminal|\\\$WR/[^.]|docker (rm|stop|restart) \"\\\$APP\"" >/dev/null'
ok "a failure of a check fails the step" '[ "$(tail -1 "$S")" = "[ \"\$FAIL\" = 0 ]" ]'

echo "lab.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
