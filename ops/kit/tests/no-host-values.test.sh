#!/bin/bash
# ops/kit/tests/no-host-values.test.sh — layer 3 in CI: nothing in ops/kit is shaped like host data
# (tools/shape-check.sh), plus the checker's own cases.
# Run: bash ops/kit/tests/no-host-values.test.sh   (no root, no Docker, no network)
# The bad fixtures are ASSEMBLED at run time from pieces, so this file itself has no host-shaped text
# and the kit check below can include it.
# shellcheck disable=SC2016 # expect_true/expect_false eval their single-quoted expression on purpose
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SC="$HERE/../tools/shape-check.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0; failed=0
ok() { pass=$((pass + 1)); }
bad() { failed=$((failed + 1)); echo "FAILED: $*"; }
expect_eq() { if [ "$2" = "$3" ]; then ok; else bad "$1: got [$2] want [$3]"; fi; }
expect_true() { if eval "$2"; then ok; else bad "$1"; fi; }
expect_false() { if eval "$2"; then bad "$1"; else ok; fi; }

# ── the kit itself ──
out=$("$SC" "$HERE/.."); rc=$?
[ "$rc" = 0 ] || printf '%s\n' "$out"
expect_eq "ops/kit has nothing shaped like host data" "$rc" 0

# ── one line per case: <class or ok> <text> ──
dot=.; at=@; h12=7c1e9a""04b3d2; h64=$(printf '%s%s%s%s' "$h12$h12" "$h12$h12" "$h12" 0a1b)
check() { # <want: a class, or ok> <text>
	printf '%s\n' "$2" >"$T/f"
	local got
	got=$("$SC" "$T/f" | sed -n 's/^SHAPE \([a-z0-9-]*\) .*/\1/p' | head -n1)
	expect_eq "[$2]" "${got:-ok}" "$1"
}
check ipv4 "addr=10${dot}20.30.40"
check ipv4 "nas 192${dot}168.1.9:22"
check ok "lo=127${dot}0.0.1 any=0${dot}0.0.0"
check ok "doc 192${dot}0.2.10 198${dot}51.100.7 203${dot}0.113.200"
check ok "version 1${dot}2.3.400"
check root-home "key=/ro""ot/.ssh/id"
check root-home "cd ~ro""ot/kit"
check ok "/var/root/x and chroot/ and \$ROOT/x"
check domain "host=nas${dot}lan"
check domain "url=https://box${dot}home${dot}arpa/x"
check domain "api=deploy.mycompany${dot}io"
check ok "see https://github${dot}com/o/r and www.example${dot}com, x.test and y.invalid"
check ok "lib/conf.sh tests/run.sh README.md host.conf.example"
check email "to=someone${at}gmail${dot}com"
check ok "to=someone${at}example${dot}org"
check id "c=$h12"
check id "img=$h64"
check id "digest=sha256${dot#.}:${h12}"
check ok "TARGET_DIGEST:sha256:1 (a type name in the kit schema, #1210)"
check id "short digest sha256:${h12}"
check ok "c=$h12 # shape-ok"
check ok "uuid=a06113d8-a0de-407f-8e21-${h12}"
check ok "ts=202612211940"
check ok "short=7c1e9a0 git sha, and ${h12}ff (14 hex)"
check private-key "-----BEGIN OPENSSH PRIV""ATE KEY-----"
check token "t=gh""p_abc123DEF"
check token "t=github_""pat_11ABC_x"
check token "t=sk-""ant-api03-xyz"
check token "t=AK""IAABCDEFGHIJKLMNOP"
check token "shape-ok does not exempt gh""p_abc123"

# ── reporting ──
printf 'a\nb nas%slan\n' "$dot" >"$T/g"
out=$("$SC" "$T/g"); rc=$?
expect_eq "a finding is rc 1" "$rc" 1
expect_true "file and line are named" '[[ "$out" == *"SHAPE domain $T/g:2"* ]]'
expect_false "the matched text is never printed (CI logs are public)" '[[ "$out" == *"nas${dot}lan"* ]]'
expect_true "the last line says FAILED" '[[ "$(tail -n1 <<<"$out")" == "SHAPE-CHECK FAILED findings=1 files=1" ]]'
mkdir -p "$T/d/.git" "$T/d/sub"; printf 'nas%slan\n' "$dot" >"$T/d/.git/x"; printf 'nas%slan\n' "$dot" >"$T/d/sub/.ignored"
out=$("$SC" "$T/d"); rc=$?
expect_eq "hidden files are scanned, .git is not" "$out" "SHAPE domain $T/d/sub/.ignored:1
SHAPE-CHECK FAILED findings=1 files=1"
"$SC" "$T/nope" >/dev/null; expect_eq "a missing path is rc 2" "$?" 2
mkdir "$T/empty"; "$SC" "$T/empty" >/dev/null; expect_eq "nothing to check is rc 2, never OK" "$?" 2

echo "no-host-values.test.sh: $pass passed, $failed failed"
[ "$failed" = 0 ]
