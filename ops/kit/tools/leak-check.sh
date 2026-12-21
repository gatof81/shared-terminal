#!/bin/bash
# ops/kit/tools/leak-check.sh — layer 2 of the kit's leak controls (#1246, 7P·1): looks for the EXACT
# values of the host's configuration in a tree or a diff before anything leaves the host.
#
# It runs on the host, where the values are, because only there can it know them: the agents that
# write this repository never see host.conf, so a test in CI can only look for shapes
# (tests/no-host-values.test.sh). A value in a public commit cannot be taken back, so this runs
# BEFORE a commit is created or a diff is published:
#   (a) as the pre-commit hook of the operator's working clone (.git/hooks/pre-commit):
#         #!/bin/sh
#         git diff --cached --text | ops/kit/tools/leak-check.sh --conf <config-dir> diff - &&
#           ops/kit/tools/shape-check.sh ops/kit
#       --text matters: without it a binary file is only "Binary files … differ" and its bytes,
#       which the commit does carry, would never be searched (diff mode refuses such a diff).
#   (b) on a diff about to be published:  leak-check.sh --conf <config-dir> diff change.diff
#   (c) in 01-preflight, on the installed kit:  leak-check.sh --conf <config-dir>/host.conf tree <kit>
#       host.conf ONLY: a release conf's data (commits, the product's markers and texts) may match the
#       kit's own text legitimately, and a false positive there would block a deploy. Release confs
#       are checked where they matter, in (a) and (b), with the whole <config-dir>.
#
# Usage: leak-check.sh --conf <file|dir> [--conf …] [--public-keys <file>] (tree <dir> | diff <file|->)
#   --conf         host.conf, a release conf, or a directory (every *.conf under it). Repeatable.
#   --public-keys  key NAMES whose values are public (default: ../public-keys.txt). Every other key
#                  is private, so a key added to host.conf is checked from the start.
#
# Output: one "LEAK <KEY> <file>:<line>" per finding and a last line, LEAK-CHECK OK or LEAK-CHECK FAILED.
# A value is NEVER printed (this output goes into OPS-RESULT and comments). Exit 0 clean, 1 with
# findings, 2 when it could not check (bad arguments, an unparsable conf line, no private value at all).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)

die() {
	echo "LEAK-CHECK ERROR: $*"
	exit 2
}

confs=()
public_keys="$HERE/../public-keys.txt"
while [ $# -gt 0 ]; do
	case "$1" in
	--conf) [ $# -ge 2 ] || die "--conf needs a path"; confs+=("$2"); shift 2 ;;
	--public-keys) [ $# -ge 2 ] || die "--public-keys needs a file"; public_keys=$2; shift 2 ;;
	tree | diff) break ;;
	*) die "unknown argument [$1]" ;;
	esac
done
[ $# -eq 2 ] || die "usage: leak-check.sh --conf <file|dir> [--public-keys <file>] (tree <dir> | diff <file|->)"
mode=$1 target=$2
[ "${#confs[@]}" -gt 0 ] || die "no --conf given: without the host's values there is nothing to compare"
[ -r "$public_keys" ] || die "cannot read the public key list [$public_keys]"

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

# ── Public keys ──────────────────────────────────────────────────────────────

# Only key names may live in that file (it is versioned): a line that is not one is refused, so the
# list can never become a place where a value is written down.
declare -A public=()
n=0
while IFS= read -r line || [ -n "$line" ]; do
	n=$((n + 1))
	line=${line%%#*}
	line=${line//[[:space:]]/}
	[ -z "$line" ] && continue
	[[ "$line" =~ ^[A-Z_][A-Z0-9_]*$ ]] || die "public key list line $n is not a KEY name"
	public[$line]=1
done <"$public_keys"

# ── Values from the confs ────────────────────────────────────────────────────

conf_files=()
not_read=0
for c in "${confs[@]}"; do
	if [ -d "$c" ]; then
		while IFS= read -r -d '' f; do conf_files+=("$f"); done < <(find "$c" -type f -name '*.conf' -print0 | LC_ALL=C sort -z)
		# Said in the summary, so whoever reads the OK line knows what it covered (a rollback-tag list
		# or a token file there gives no values).
		not_read=$((not_read + $(find "$c" -name .git -prune -o ! -type d ! -name '*.conf' -print | wc -l)))
	elif [ -r "$c" ]; then
		conf_files+=("$c")
	else
		die "cannot read conf [$c]"
	fi
done
[ "${#conf_files[@]}" -gt 0 ] || die "no *.conf found under the given --conf paths"

# The confs are read as text, never sourced: this must not run whatever a conf contains.
# A line is KEY=<value> (optional `export`; blank lines and # comments skipped); anything else stops
# the check (exit 2): a line it cannot read is a value it cannot look for. Each line gives:
#   - the rest of the line after `=`, trimmed, as ONE value. That is how the kit reads its confs
#     (lib/conf.sh: no quoting, no expansion), and a release conf's markers carry spaces and quotes
#     (#1210): requiring shell syntax made the check stop on every real release conf;
#   - when the line is also a plain shell assignment (KEY=v, KEY="v w", KEY='v', KEY=(a "b c")), its
#     unquoted value and, for a list, each element, so a single path or host out of a list is found
#     too. A $VAR there is not expanded: the kit never expands it either, so the text is the value.
# Output: "KEY<TAB>value" lines, one per value to look for.
parse_conf() {
	awk '
		function emit(k, v) { if (v != "") print k "\t" v }
		function unquote(s) {
			if (s ~ /^".*"$/ || s ~ /^\x27.*\x27$/) return substr(s, 2, length(s) - 2)
			return s
		}
		{
			line = $0
			sub(/\r$/, "", line)
			if (line ~ /^[ \t]*(#.*)?$/) next
			sub(/^[ \t]*(export[ \t]+)?/, "", line)
			if (!match(line, /^[A-Za-z_][A-Za-z0-9_]*=/)) { print "ERR\t" NR; next }
			key = substr(line, 1, RLENGTH - 1); rest = substr(line, RLENGTH + 1)
			whole = rest; gsub(/^[ \t]+|[ \t]+$/, "", whole)
			emit(key, whole)
			if (rest ~ /^\(/) {
				if (!match(rest, /^\([^)]*\)[ \t]*(#.*)?$/)) next
				body = rest; sub(/^\(/, "", body); sub(/\)[ \t]*(#.*)?$/, "", body)
				while (body != "") {
					sub(/^[ \t]+/, "", body)
					if (body == "") break
					if (!(match(body, /^"[^"]*"/) || match(body, /^\x27[^\x27]*\x27/) || match(body, /^[^ \t"\x27]+/))) break
					emit(key, unquote(substr(body, 1, RLENGTH))); body = substr(body, RLENGTH + 1)
				}
				next
			}
			if (!(match(rest, /^"[^"]*"/) || match(rest, /^\x27[^\x27]*\x27/) || match(rest, /^[^ \t"\x27]*/))) next
			val = unquote(substr(rest, 1, RLENGTH)); tail = substr(rest, RLENGTH + 1)
			if (tail !~ /^[ \t]*(#.*)?$/) next
			emit(key, val)
			# A quoted value with spaces or commas is a list: each element is a value of its own.
			if (val ~ /[ \t,]/) {
				m = split(val, parts, /[ \t,]+/)
				for (i = 1; i <= m; i++) emit(key, parts[i])
			}
		}' "$1"
}

: >"$T/values"
for f in "${conf_files[@]}"; do
	parse_conf "$f" >"$T/parsed" || die "cannot read conf [$f]"
	if err=$(grep -m1 '^ERR	' "$T/parsed"); then
		# The line number only: the line itself holds a value.
		die "unparsable line ${err#ERR	} in $(basename "$f") (not KEY=value): fix it, then check again"
	fi
	cat "$T/parsed" >>"$T/values"
done

declare -a keys=() vals=()
declare -A seen_key=() skipped=()
while IFS=$'\t' read -r k v; do
	if [ -n "${public[$k]:-}" ]; then
		skipped[$k]=1
		continue
	fi
	seen_key[$k]=1
	keys+=("$k")
	vals+=("$v")
done < <(LC_ALL=C sort -u "$T/values")
# A conf with no private value would make every run a vacuous OK.
[ "${#vals[@]}" -gt 0 ] || die "no private value to look for (every key is in the public list, or the confs are empty)"

# ── What to look in ──────────────────────────────────────────────────────────

case "$mode" in
tree)
	[ -d "$target" ] || die "not a directory [$target]"
	root=$(cd "$target" && pwd -P)
	# A conf inside the tree is itself the leak (layer 1), and it would match itself.
	for f in "${conf_files[@]}"; do
		fp=$(cd "$(dirname "$f")" && pwd -P)/$(basename "$f")
		case "$fp" in "$root"/*) die "a conf is inside the tree being checked: move it out first" ;; esac
	done
	# Every file on disk, ignored ones included: what .gitignore hides still gets published by a
	# careless `git add -f` or a tarball. Only .git is skipped (the history is checked by not publishing it).
	(cd "$root" && find . -name .git -prune -o -type f -print | sed 's|^\./||' | LC_ALL=C sort) >"$T/files"
	# File NAMES can carry a value too; they are checked as one more "file". So does a symlink's
	# target (a link to the host's configuration publishes its path), listed as "link -> target".
	{
		cat "$T/files"
		(cd "$root" && find . -name .git -prune -o -type l -printf '%P -> %l\n' | LC_ALL=C sort)
	} >"$T/(file names)"
	label="tree"
	;;
diff)
	if [ "$target" = - ]; then cat >"$T/(diff)"; else
		[ -r "$target" ] || die "cannot read diff [$target]"
		cat -- "$target" >"$T/(diff)"
	fi
	[ -s "$T/(diff)" ] || die "the diff is empty: nothing was checked"
	# A binary file shows up as one line, not its bytes; the commit carries the bytes.
	if grep -qaE '^(Binary files .* differ|GIT binary patch)$' "$T/(diff)"; then
		die "the diff has a binary file whose contents it does not show: use git diff --text, or check the tree"
	fi
	root=$T
	printf '(diff)\n' >"$T/files"
	label="diff sha256=$(sha256sum "$T/(diff)" | cut -d' ' -f1)"
	;;
esac

# ── Search ───────────────────────────────────────────────────────────────────

findings=0
# search <file> — line numbers of "$v" in it; grep's 1 is "none", anything above is "could not
# read", which must stop the check, never count as a clean file.
# The matched line never goes through a variable: it can hold binary (NUL) bytes.
search() {
	grep -naF "${opts[@]}" -- "$v" "$1" | cut -d: -f1
	[ "${PIPESTATUS[0]}" -le 1 ]
}
report() { # <key> <file> <grep -n output>
	local ln
	while IFS= read -r ln; do
		echo "LEAK $1 $2:${ln%%:*}"
		findings=$((findings + 1))
	done <<<"$3"
}
for i in "${!vals[@]}"; do
	v=${vals[$i]} k=${keys[$i]}
	# Values under 4 characters ("02", "ops") are matched exactly and as whole words only; longer
	# ones anywhere and ignoring case, so an id prefix inside a full id or a host name inside a URL
	# (host names and domains are case-insensitive) is still found.
	opts=(-i)
	[ "${#v}" -lt 4 ] && opts=(-w)
	while IFS= read -r f; do
		hits=$(search "$root/$f") || die "cannot read [$f]: nothing was checked there"
		[ -n "$hits" ] && report "$k" "$f" "$hits"
	done <"$T/files"
	if [ "$mode" = tree ]; then
		hits=$(search "$T/(file names)") || die "cannot read the file name list"
		[ -n "$hits" ] && report "$k" "(file names)" "$hits"
	fi
done

summary="values=${#vals[@]} keys=${#seen_key[@]} public-keys-skipped=${#skipped[@]} confs=${#conf_files[@]} other-files-not-read=$not_read $label"
if [ "$findings" -gt 0 ]; then
	echo "LEAK-CHECK FAILED findings=$findings $summary"
	exit 1
fi
echo "LEAK-CHECK OK $summary"
