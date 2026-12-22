#!/bin/bash
# ops/kit/tools/shape-check.sh — layer 3 of the kit's leak controls (#1246, 7P·1): looks for things
# SHAPED like host data in the kit, without knowing any real value.
#
# CI runs it on every PR (tests/no-host-values.test.sh) and the operator's pre-commit hook runs it
# next to leak-check.sh. It is a net, not the guard: in a public repository a push is already a
# publication, so the check that prevents a leak is leak-check.sh on the host, before the commit.
#
# Usage: shape-check.sh [<dir|file> …]   (default: ops/kit, the directory above this script)
# Output: one "SHAPE <class> <file>:<line>" per finding, then SHAPE-CHECK OK / SHAPE-CHECK FAILED.
# The matched text is NEVER printed: CI logs of a public repository are public too.
#
# Classes, and what a legitimate line uses instead:
#   ipv4         an address outside loopback (127/8), 0.0.0.0 and the documentation ranges
#                (192.0.2/24, 198.51.100/24, 203.0.113/24, RFC 5737) → use a documentation address
#   root-home    a path under root's home (slash or tilde, then root, then slash) → <root-home> or a variable
#   domain       a host name with a real TLD (or .lan/.local/.home/.internal) outside ALLOWED_DOMAINS
#                → example.com / .example / .test / .invalid
#   email        an address outside those domains → someone@example.com
#   id           a 12- or 64-hex id (container, image, digest; UUIDs are not ids here) or sha256: + 12 hex or more → a fixture line that
#                needs one ends in the marker `shape-ok` (the only class a marker can exempt)
#   private-key  a PEM private key header
#   token        a known credential prefix (GitHub, Anthropic, Slack, AWS, GitLab)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)

# Exact names and their subdomains. Reserved names (RFC 2606/6761) plus the public services the kit
# talks about. Adding one is a reviewed change to this file, never a per-line exemption.
ALLOWED_DOMAINS=(example.com example.net example.org example test invalid localhost
	github.com githubusercontent.com ghcr.io docker.com docker.io anthropic.com claude.com
	cloudflare.com ubuntu.com nodejs.org npmjs.org npmjs.com)

# Real TLDs that a host name in a shell kit would plausibly use, plus the private ones a home lab
# uses. Not every TLD: file extensions (.sh, .md, .py, .conf) must not read as domains.
TLDS='com|net|org|io|dev|app|cloud|ar|me|co|info|xyz|ai|tech|site|online|uk|de|us|es|br|eu|lan|local|home|internal|arpa|example|test|invalid|localhost'

targets=("$@")
[ "${#targets[@]}" -gt 0 ] || targets=("$HERE/..")

files=()
for t in "${targets[@]}"; do
	if [ -d "$t" ]; then
		# Ignored files too: the kit's clean-tree control publishes nothing ignored, but a stray file
		# here is exactly what this net is for.
		while IFS= read -r -d '' f; do files+=("$f"); done < <(find "$t" -name .git -prune -o -type f -print0 | LC_ALL=C sort -z)
	elif [ -f "$t" ]; then
		files+=("$t")
	else
		echo "SHAPE-CHECK ERROR: no such file or directory [$t]"
		exit 2
	fi
done
[ "${#files[@]}" -gt 0 ] || {
	echo "SHAPE-CHECK ERROR: no file to check"
	exit 2
}

allowed_re=$(printf '%s|' "${ALLOWED_DOMAINS[@]}")
allowed_re=${allowed_re%|}
# [.] rather than \.: awk processes escapes in -v values, and GNU awk warns on \. there.
allowed_re=${allowed_re//./[.]}

findings=0
for f in "${files[@]}"; do
	# One awk pass per file prints "class<TAB>line"; the patterns live in awk so the classes share
	# the same reading of each line (and its marker).
	out=$(awk -v allowed="^(.*[.])?($allowed_re)\$" -v tlds="$TLDS" '
		function rep(s, n,    r) { r = ""; while (n-- > 0) r = r s; return r }
		# each: report the first match of re in line whose core (the token without the context
		# characters the pattern needs around it) is not allowed.
		function each(line, re, cls,    s, m, d) {
			s = line
			while (match(s, re)) {
				m = substr(s, RSTART, RLENGTH); s = substr(s, RSTART + RLENGTH)
				gsub(/^[^A-Za-z0-9~]+|[^A-Za-z0-9]+$/, "", m)
				if (cls == "ipv4" && ip_ok(m)) continue
				if (cls == "domain" && tolower(m) ~ allowed) continue
				if (cls == "email") { d = tolower(m); sub(/^[^@]*@/, "", d); if (d ~ allowed) continue }
				if (cls == "id" && m !~ /[a-f]/) continue   # all digits: a timestamp, not an id
				print cls "\t" NR
				return
			}
		}
		function ip_ok(a,    o, i) {
			split(a, o, ".")
			for (i = 1; i <= 4; i++) if (o[i] + 0 > 255) return 1   # a version string, not an address
			if (o[1] == 127 || a == "0.0.0.0") return 1
			if (o[1] == 192 && o[2] == 0 && o[3] == 2) return 1
			if (o[1] == 198 && o[2] == 51 && o[3] == 100) return 1
			if (o[1] == 203 && o[2] == 0 && o[3] == 113) return 1
			return 0
		}
		BEGIN {
			# No {n} repetitions: older mawk reads them literally (same rule as ops/lib/checks.sh).
			dom = "[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?"
			ip = "(^|[^0-9.])[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+([^0-9.]|$)"
			email = "[A-Za-z0-9._%+-]+@" dom "([.]" dom ")*[.][A-Za-z][A-Za-z]+"
			domain = "(^|[^A-Za-z0-9_.@-])(" dom "[.])+(" tlds ")([^A-Za-z0-9_-]|$)"
			id64 = "(^|[^0-9a-zA-Z])" rep("[0-9a-f]", 64) "([^0-9a-zA-Z]|$)"
			id12 = "(^|[^0-9a-zA-Z])" rep("[0-9a-f]", 12) "([^0-9a-zA-Z]|$)"
			h4 = rep("[0-9a-fA-F]", 4)
			uuid = h4 h4 "-" h4 "-" h4 "-" h4 "-" h4 h4 h4
			sha = "sha256:" rep("[0-9a-f]", 12)
			akia = "AKIA" rep("[0-9A-Z]", 16)
			token = "(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|sk-ant-[A-Za-z0-9_-]+|xox[abprs]-[A-Za-z0-9-]+|glpat-[A-Za-z0-9_-]+|" akia
		}
		{
			each($0, ip, "ipv4")
			if ($0 ~ /(^|[^A-Za-z0-9_.-])[\/~]root\//) print "root-home\t" NR
			each($0, email, "email")
			each($0, domain, "domain")
			if ($0 ~ /-----BEGIN [A-Z ]*PRIVATE KEY-----/) print "private-key\t" NR
			if ($0 ~ token) print "token\t" NR
			if ($0 !~ /shape-ok/) {
				# A UUID ends in 12 hex digits; it is an application id, not a container or image id.
				line = $0; gsub(uuid, "-", line)
				# 12+ hex after sha256: is a digest; "sha256:1" (a type name in the kit schema) is not.
				if (line ~ sha) print "id\t" NR
				else { each(line, id64, "id"); each(line, id12, "id") }
			}
		}' "$f")
	while IFS=$'\t' read -r cls ln; do
		[ -n "$cls" ] || continue
		echo "SHAPE $cls $f:$ln"
		findings=$((findings + 1))
	done <<<"$out"
done

if [ "$findings" -gt 0 ]; then
	echo "SHAPE-CHECK FAILED findings=$findings files=${#files[@]}"
	exit 1
fi
echo "SHAPE-CHECK OK files=${#files[@]}"
