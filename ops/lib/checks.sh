# shellcheck shell=bash
# ops/lib/checks.sh — the checks the host's deploy/activation scripts rely on, as tested functions.
#
# Every function here exists because an inline version of it was wrong during the project-conversation rollout
# (2026-11-12) and a gate either stopped for nothing or — worse — passed without having looked:
#   - an ID query that failed returned "" and every route check after it hit /projects//… (vacuous 404s);
#   - `diff`'s hunk header ("20a21") made a one-key .env change look like an unexpected change;
#   - an informational log line ("writer lock held") matched a refusal regex;
#   - `docker run --rm` removes its container asynchronously, so an immediate `docker image rm` raced it;
#   - a compose key forwarded EMPTY (since #591) is not the same as an absent one.
# No host-specific value (paths, domains, ids) lives here: callers pass everything in.
#
# Usage: source this file; set FAIL=0 (and CHK_FAILS=0) before using chk; `stop` exits 1.

# ── Reporting ────────────────────────────────────────────────────────────────

# chk <label> <got> <want> [<id>] — prints ok/FAIL and, on a mismatch, adds 1 to FAIL (never exits).
# With an <id> and the run's mark in ST_CHECK_MARK (st-ops sets it for 05-verify, 7P·2), the line is
# `  ok[<id>@<mark>]: …` / `  FAIL[<id>@<mark>]: …`: st-ops' accept-request reads only those lines to decide
# whether a failed verify may be accepted. Two things keep a value from forging one:
#   - every control byte of the label and values (\r, \n, …) becomes `?`: the line stays ONE line, so a value
#     (a log line, a container name) can never start a line of its own that looks like `  ok[<id>@…]`;
#   - the mark is random per run and printed nowhere else: a line with another mark, or none, is refused.
# Without a mark (or with an id or mark that is not plain), the line is printed as before, with no id: the check
# still runs, it just can never be accepted.
chk() {
	local tag='' l=$1 g=$2 w=$3
	if [ -n "${4:-}" ] && [[ $4 =~ ^[a-z0-9][a-z0-9._-]{0,63}$ && ${ST_CHECK_MARK:-} =~ ^[0-9a-f]{16,64}$ ]]; then
		tag="[$4@$ST_CHECK_MARK]"
		l=$(printf '%s' "$l" | LC_ALL=C tr '[:cntrl:]' '?')
		g=$(printf '%s' "$g" | LC_ALL=C tr '[:cntrl:]' '?')
		w=$(printf '%s' "$w" | LC_ALL=C tr '[:cntrl:]' '?')
	fi
	if [ "$2" = "$3" ]; then
		echo "  ok$tag: $l ($g)"
	else
		echo "  FAIL$tag: $l (got '$g', want '$w')"
		# Two counts, kept apart on purpose: CHK_FAILS moves only here, next to the line it counts; FAIL is the
		# sourcing script's, which may also set it by hand. chk_tally compares them (#1442).
		CHK_FAILS=$((${CHK_FAILS:-0} + 1))
		FAIL=$((${FAIL:-0} + 1))
	fi
}

# chk_tally <id> — the closing check of a step whose failures must all be printed (05-verify, #1442): the FAIL
# lines chk printed against the times FAIL was marked. A `FAIL=1` (or `|| FAIL=1`) outside chk marks a failure
# that left no line, or resets the count of those that did: either way the two differ and this check fails, under
# its own id, which never goes on the list of acceptable failures. It must run in the step's own shell (a chk
# inside `$(…)` or a pipe counts in a subshell and is lost) and be the step's last check.
chk_tally() {
	local p=${CHK_FAILS:-0} m=${FAIL:-0}
	# No "FAIL" in the label: st-ops refuses an ok line that contains the word (#1184).
	chk "failure lines printed = failures marked" "$p printed, $m marked" "$m printed, $m marked" "$1"
}

# stop <message> — a gate failed: say why and exit 1 (callers never continue past it).
stop() {
	echo "STOP: $*"
	exit 1
}

# ── Identifiers ──────────────────────────────────────────────────────────────

# is_uuid <value> — true for a lowercase canonical UUID (what the database stores).
is_uuid() {
	[[ "$1" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]
}

# require_uuid <label> <value> — stop unless value is a UUID. Use it on every ID a later check
# interpolates into a URL or path: an empty ID turns those checks into vacuous passes.
require_uuid() {
	is_uuid "$2" || stop "$1 is not a valid id [$2] — the checks that use it would be vacuous"
}

# ── .env and flags (values never printed) ────────────────────────────────────

# env_key_names <file> — the KEY names of a dotenv file, sorted (values are never read out).
# Accepts what Compose's .env parser accepts: leading spaces, an `export ` prefix, spaces around `=`.
env_key_names() {
	sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=.*/\2/p' "$1" | LC_ALL=C sort
}

# env_key_delta <before> <after> — only the changed key-name lines ("< K" removed, "> K" added),
# never diff's hunk headers. Empty output = same key set. STOPS if either file can't be read: an
# unreadable snapshot must never pass as "nothing changed".
env_key_delta() {
	if [ ! -r "$1" ] || [ ! -r "$2" ]; then stop "env_key_delta: cannot read [$1] / [$2]"; fi
	diff <(env_key_names "$1") <(env_key_names "$2") | grep -E '^[<>] ' || true
}

# flag_transition <before> <after> <KEY> <value> — for two "KEY=value" listings (e.g. a container's
# env), succeed iff the ONLY difference is KEY going from absent or empty to exactly <value>.
flag_transition() {
	local d want_absent want_empty
	d=$(diff <(LC_ALL=C sort "$1") <(LC_ALL=C sort "$2") | grep -E '^[<>] ' | tr '\n' ';' || true)
	want_absent="> $3=$4;"
	want_empty="< $3=;> $3=$4;"
	[ "$d" = "$want_absent" ] || [ "$d" = "$want_empty" ]
}

# ── Logs ─────────────────────────────────────────────────────────────────────

# log_since <log> <iso-time> — the lines of a `--timestamps` compose log at or after a time,
# compared to the second (both sides cut to YYYY-MM-DDTHH:MM:SS: a fractional `…00.123Z` must not
# sort before `…00Z`, or the restart's first second would be dropped). Returns 1 when NO line has a
# timestamp (a log captured without --timestamps), so "0 refusals since …" can't pass vacuously,
# and 2 when the time itself is not a UTC second-precision ISO time.
# Digits are spelled out: mawk before 2020 reads `{4}` literally and would match nothing.
log_since() {
	# The time must be UTC to the second: an EMPTY one (a failed capture) would keep every line, so a
	# positive gate could pass on the previous boot; an offset or a minute-only form compares wrong.
	[[ "$2" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$ ]] || return 2
	awk -v t="${2:0:19}" '
		{ for (i = 1; i <= NF; i++) if ($i ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/) { seen = 1; if (substr($i, 1, 19) >= t) print; break } }
		END { exit !seen }' "$1"
}

# count_fixed <text> <literal> — how many lines contain the literal (grep -F: a message is not a regex).
count_fixed() {
	printf '%s\n' "$1" | grep -cF -- "$2" || true
}

# ── Kernel lock table ────────────────────────────────────────────────────────

# flock_held <file> [locks] — "held" iff a FLOCK lock is on that file (device AND inode), read from
# the kernel lock table (default /proc/locks, whose 6th field is `%02x:%02x:%lu` = major:minor:inode).
# Never tries to take the lock itself: doing so would ACQUIRE it when the owner has lost it, hiding
# exactly the failure being checked. Blocked waiters (`->` lines) shift the fields and never count.
flock_held() {
	local dev ino id
	# %d is st_dev (the filesystem's device) in decimal; decode it like the kernel's new_decode_dev.
	# NOT %t/%T: those are the major/minor a device FILE represents (0:0 for a regular file).
	read -r dev ino < <(stat -c '%d %i' "$1" 2>/dev/null) || { echo "no-file"; return 0; }
	[ -n "$ino" ] || { echo "no-file"; return 0; }
	id=$(printf '%02x:%02x:%s' "$(((dev >> 8) & 0xfff))" "$(((dev & 0xff) | ((dev >> 12) & 0xfff00)))" "$ino")
	awk -v id="$id" '$2 == "FLOCK" && $6 == id { c++ } END { print (c > 0) ? "held" : "not-held" }' "${2:-/proc/locks}"
}

# ── Kit tree ─────────────────────────────────────────────────────────────────

# kit_tree_clean <repo> <subdir> — succeed iff <subdir> of the git clone <repo> is exactly a commit:
# nothing modified, staged, untracked or IGNORED under it, and no host configuration in it by name.
# This is what lets the deploy kit drop SHA256SUMS (#1246, 7P·1): "a clean commit of main" says the
# same, but only if ignored files count, since a .gitignore naming host.conf would otherwise hide the
# one file that must never be there. Scoped to <subdir>: the clone's other files are not the kit's.
# The name check also covers tracked files, so a conf committed by mistake fails too.
# Prints what is wrong (paths only; contents are never read). Returns 1 when not clean, 2 when git
# cannot answer: an unreadable clone is not a clean one.
kit_tree_clean() {
	local st bad
	[ -d "$1/$2" ] || { echo "kit_tree_clean: no directory [$1/$2]"; return 2; }
	st=$(git -C "$1" status --porcelain=v1 --ignored=matching --untracked-files=all -- "$2") || {
		echo "kit_tree_clean: git status failed in [$1]"
		return 2
	}
	# host.conf, rNN.conf, their editor/backup copies (host.conf.bak, r13.conf~), an .env, the
	# rollback-tag list; *.example is the versioned template and the only exception. Not only regular
	# files: a symlink named host.conf pointing at the real one would publish its target path.
	bad=$(cd "$1/$2" && find . -name .git -prune -o ! -type d \( -name '*.conf' -o -name '*.conf.*' -o -name '*.conf~' -o -name '.env*' -o -name KEEP_ROLLBACK_TAGS \) ! -name '*.example' -print | sed 's|^\./||' | LC_ALL=C sort)
	if [ -z "$st" ] && [ -z "$bad" ]; then return 0; fi
	[ -n "$st" ] && printf '%s\n' "$st" | sed 's/^/  not clean: /'
	[ -n "$bad" ] && printf '%s\n' "$bad" | sed 's/^/  host configuration by name: /'
	return 1
}

# ── Manager rollback (Etapa 8B) ──────────────────────────────────────────────

# manager_rollback_gate <managers> <running> — succeed iff a backend that predates 8B may be put back:
# every Manager's session is down and none of its messages is `running` (docs/DEPLOYMENT.md → Rolling
# back a release with the Manager; spec-8b-ajustes §3.3). The two files are the output of the two
# read-only queries of that section, one value per line:
#   <managers>: `<name><TAB><session status>` per Manager, then `end<TAB><count of those lines>`;
#   <running>:  one line, the count of the Managers' `running` messages.
# A read that failed is a refusal, never a zero: a missing or unreadable file, a <managers> without its
# `end` line or whose count disagrees (a query cut short prints no `end`; an empty file would otherwise
# read as "no Manager"), a <running> that is not exactly one number. `stopped` and `terminated` are the
# statuses with no container, so no runner (a soft-deleted session is `terminated`); anything else —
# `running`, `failed`, a status this function does not know — refuses. Prints one line per reason (names
# and statuses only); returns 0 to go on, 1 to refuse.
manager_rollback_gate() {
	local why=() lines n name status rest
	if [ ! -r "$1" ]; then
		why+=("the Managers' read is missing [$1]")
	else
		lines=$(grep -c '' "$1")
		n=0
		while IFS=$'\t' read -r name status rest; do
			n=$((n + 1))
			if [ "$n" -eq "$lines" ]; then
				[[ $name == end && $status =~ ^(0|[1-9][0-9]*)$ && -z $rest && $status -eq $((lines - 1)) ]] ||
					why+=("the Managers' read did not end with its count (cut short or failed)")
			elif [[ -z $name || -n $rest ]]; then
				why+=("the Managers' read has a malformed line $n")
			elif [ "$status" != stopped ] && [ "$status" != terminated ]; then
				why+=("Manager [$name]: its session is [$status], not stopped")
			fi
		done <"$1"
		[ "$lines" -gt 0 ] || why+=("the Managers' read is empty (failed)")
	fi
	if [ ! -r "$2" ]; then
		why+=("the running count's read is missing [$2]")
	elif [ "$(grep -c '' "$2")" != 1 ] || ! grep -qxE '[0-9]+' "$2"; then
		why+=("the running count's read is not one number (failed)")
	elif [ "$(cat "$2")" -ne 0 ]; then
		why+=("$(cat "$2") message(s) of a Manager still running: let them finish, or cancel what waits")
	fi
	[ "${#why[@]}" -eq 0 ] && return 0
	printf '  refused: %s\n' "${why[@]}"
	return 1
}

# ── Docker ───────────────────────────────────────────────────────────────────

# wait_image_unused <image> [seconds] — wait until no container (any state) uses the image.
# `docker run --rm` removes its container asynchronously after the process exits; an `image rm`
# right after it can race that removal. Returns 1 if something still uses it after the wait.
# Returns 2 if Docker itself can't answer: an unreachable daemon is not "unused".
wait_image_unused() {
	local i out
	for ((i = 0; i < ${2:-60}; i++)); do
		out=$(docker ps -aq --filter ancestor="$1") || return 2
		[ -z "$out" ] && return 0
		sleep 1
	done
	return 1
}
