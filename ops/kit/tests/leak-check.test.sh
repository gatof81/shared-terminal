#!/bin/bash
# ops/kit/tests/leak-check.test.sh — tests for tools/leak-check.sh (layer 2: exact values of the host's conf).
# Run: bash ops/kit/tests/leak-check.test.sh   (no root, no Docker, no network)
# Every value here is invented (documentation ranges, example.com); the conf is built in a temp dir.
# shellcheck disable=SC2016,SC2034 # expect_true/expect_false eval their single-quoted expression (and read $out there) on purpose
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
LC="$HERE/../tools/leak-check.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0; failed=0
ok() { pass=$((pass + 1)); }
bad() { failed=$((failed + 1)); echo "FAILED: $*"; }
expect_eq() { if [ "$2" = "$3" ]; then ok; else bad "$1: got [$2] want [$3]"; fi; }
expect_true() { if eval "$2"; then ok; else bad "$1"; fi; }
expect_false() { if eval "$2"; then bad "$1"; else ok; fi; }

mkdir -p "$T/conf/releases" "$T/kit/bin" "$T/kit/tests"
cat >"$T/conf/host.conf" <<'CONF'
# host configuration (fixture)
HOST_NAME=nas-alpha.example.net
export LOG_ROOT="/srv/zz-logs"
BACKUP_USER='opsuser7'   # trailing comment
NAS_PATHS="/vol/q1, /vol/q2"
SESSION_PREFIXES=(zq9a "with space")
EMPTY=
PRODUCT_NAME=shared-terminal
SHORT=xy
CONF
printf 'IMAGE_ID_PREFIX=4f2e9c\n' >"$T/conf/releases/r99.conf"
printf 'PRODUCT_NAME\n# a comment\n\n' >"$T/public"
printf 'echo shared-terminal\n' >"$T/kit/bin/01-preflight"
printf 'x=1\n' >"$T/kit/tests/a.test.sh"
run() { "$LC" --conf "$T/conf" --public-keys "$T/public" "$@"; }

# ── clean tree ──
out=$(run tree "$T/kit"); rc=$?
expect_eq "a clean tree is rc 0" "$rc" 0
expect_true "the OK line counts values, keys and confs, and skips the public key" '[[ "$out" == "LEAK-CHECK OK values=14 keys=7 public-keys-skipped=1 confs=2 other-files-not-read=0 tree" ]]'

# ── each value form is found, by key, without the value ──
printf 'url=https://nas-alpha.example.net/x\n' >"$T/kit/bin/02"
printf 'a\nlog=/srv/zz-logs/r1\n' >"$T/kit/README.md"
printf 'u=opsuser7\n' >"$T/kit/tests/b.test.sh"
printf 'p=/vol/q2/backups\n' >"$T/kit/tests/c.test.sh"
printf 'c=zq9a-0001 and "with space"\n' >"$T/kit/tests/d.test.sh"
printf 'img=4f2e9c-01\n' >"$T/kit/tests/e.test.sh"
out=$(run tree "$T/kit"); rc=$?
expect_eq "findings are rc 1" "$rc" 1
for want in "LEAK HOST_NAME bin/02:1" "LEAK LOG_ROOT README.md:2" "LEAK BACKUP_USER tests/b.test.sh:1" \
	"LEAK NAS_PATHS tests/c.test.sh:1" "LEAK SESSION_PREFIXES tests/d.test.sh:1" "LEAK IMAGE_ID_PREFIX tests/e.test.sh:1"; do
	expect_true "reports [$want]" '[[ "$out" == *"$want"* ]]'
done
expect_true "the last line says FAILED" '[[ "$(tail -n1 <<<"$out")" == "LEAK-CHECK FAILED findings="* ]]'
for v in nas-alpha /srv/zz-logs opsuser7 /vol/q2 zq9a "with space" 4f2e9c; do
	expect_false "the value [$v] is never printed" '[[ "$out" == *"$v"* ]]'
done
rm "$T/kit/bin/02" "$T/kit/README.md" "$T/kit/tests/"[b-e].test.sh

# ── short values match whole words only; long ones anywhere ──
printf 'xylophone\n' >"$T/kit/w1"
expect_true "a short value inside a word is not a finding" 'run tree "$T/kit" >/dev/null'
printf 'k=xy\n' >"$T/kit/w2"
expect_true "a short value as a word is" '[[ "$(run tree "$T/kit")" == *"LEAK SHORT w2:1"* ]]'
rm "$T/kit/w1" "$T/kit/w2"

# ── ignored files and file names count; .git does not ──
mkdir -p "$T/kit/.git"; printf 'opsuser7\n' >"$T/kit/.git/config"
expect_true ".git is not scanned (history is never published)" 'run tree "$T/kit" >/dev/null'
printf 'u=opsuser7\n' >"$T/kit/.hidden-and-ignored"
expect_true "a hidden (ignored) file is scanned" '[[ "$(run tree "$T/kit")" == *"LEAK BACKUP_USER .hidden-and-ignored:1"* ]]'
rm "$T/kit/.hidden-and-ignored"; : >"$T/kit/notes-opsuser7.txt"
out=$(run tree "$T/kit")
expect_true "a value in a file NAME is found" '[[ "$out" == *"LEAK BACKUP_USER (file names):"* ]]'
rm "$T/kit/notes-opsuser7.txt"

# ── diff mode ──
printf -- '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+log=/srv/zz-logs\n' >"$T/bad.diff"
out=$(run diff - <"$T/bad.diff"); rc=$?
expect_eq "a diff with a value is rc 1" "$rc" 1
expect_true "reported by diff line" '[[ "$out" == *"LEAK LOG_ROOT (diff):5"* ]]'
printf -- '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n' >"$T/ok.diff"
sha=$(sha256sum "$T/ok.diff" | cut -d' ' -f1)
expect_eq "a clean diff prints its sha256 (what the PR checks)" "$(run diff "$T/ok.diff")" "LEAK-CHECK OK values=14 keys=7 public-keys-skipped=1 confs=2 other-files-not-read=0 diff sha256=$sha"
: >"$T/empty.diff"
run diff "$T/empty.diff" >/dev/null; expect_eq "an empty diff is rc 2 (nothing checked)" "$?" 2

# ── #1095: the four false OKs ──
# (1) a binary file in a diff: git shows one line, the commit carries the bytes.
printf -- 'diff --git a/x.bin b/x.bin\nBinary files /dev/null and b/x.bin differ\n' >"$T/bin.diff"
out=$(run diff "$T/bin.diff"); rc=$?
expect_eq "a diff with a binary file it does not show is rc 2" "$rc" 2
expect_true "and it says to use --text" '[[ "$out" == *"git diff --text"* ]]'
printf -- 'diff --git a/x.bin b/x.bin\nGIT binary patch\nliteral 4\n' >"$T/bin2.diff"
run diff "$T/bin2.diff" >/dev/null; expect_eq "a binary patch is rc 2 too" "$?" 2
if command -v git >/dev/null; then
	G="$T/repo"; mkdir "$G"; git -C "$G" init -q
	printf 'a\0b opsuser7\n' >"$G/x.bin"; git -C "$G" add x.bin
	out=$(git -C "$G" diff --cached --text | run diff -); rc=$?
	expect_eq "the documented hook (git diff --cached --text) finds a value in a binary" "$rc" 1
	expect_true "reported by key" '[[ "$out" == *"LEAK BACKUP_USER (diff):"* ]]'
	git -C "$G" diff --cached | run diff - >/dev/null; rc=$?
	expect_eq "without --text the same staged binary is rc 2, never OK" "$rc" 2
else
	bad "git missing: the hook case could not run"
fi
# (2) a conf is read the kit's way (lib/conf.sh: the value is the rest of the line, never expanded),
# so a $VAR is text: the literal is searched, and a host.conf line with one no longer stops the check.
mkdir "$T/conf3"
printf 'ROOT_DIR=/srv/zz\nBACKUP_DIR="$ROOT_DIR/bk-q7"\n' >"$T/conf3/host.conf"
printf 'd=$ROOT_DIR/bk-q7\n' >"$T/kit/lit"
out=$("$LC" --conf "$T/conf3" --public-keys "$T/public" tree "$T/kit"); rc=$?
expect_eq "a \$VAR value is read, not refused" "$rc" 1
expect_true "and its literal text is found" '[[ "$out" == *"LEAK BACKUP_DIR lit:1"* ]]'
rm "$T/kit/lit"

# ── #1210: release confs in the kit format (value = rest of the line: spaces, quotes) ──
mkdir -p "$T/conf4/releases"
printf 'HOST_NAME=nas-alpha.example.net\n' >"$T/conf4/host.conf"
cat >"$T/conf4/releases/r42.conf" <<'CONF'
# release conf (fixture)
TARGET=0f1e2d3c
BACKEND_TEXT=Release "R42" para zq-lab: backend listo
PAGES_TEXT=  deploy 'pages' en zq-lab  
EMPTY=
CONF
out=$("$LC" --conf "$T/conf4" --public-keys "$T/public" tree "$T/kit"); rc=$?
expect_eq "a release conf with spaces and quotes in its values is read (no unparsable line)" "$rc" 0
expect_true "every line counts as one value at least" '[[ "$out" == "LEAK-CHECK OK values="*" keys=4 "* ]]'
printf 'msg=Release "R42" para zq-lab: backend listo\n' >"$T/kit/marker"
out=$("$LC" --conf "$T/conf4" --public-keys "$T/public" tree "$T/kit"); rc=$?
expect_eq "the whole value, quotes included, is found" "$rc" 1
expect_true "by its key" '[[ "$out" == *"LEAK BACKEND_TEXT marker:1"* ]]'
printf "x deploy 'pages' en zq-lab y\n" >"$T/kit/marker"
expect_true "the value is trimmed at both ends" '[[ "$("$LC" --conf "$T/conf4" --public-keys "$T/public" tree "$T/kit")" == *"LEAK PAGES_TEXT marker:1"* ]]'
printf 'Release para zq-lab\n' >"$T/kit/marker"
expect_true "a part of a kit-format value is not a finding (the value is whole)" '"$LC" --conf "$T/conf4" --public-keys "$T/public" tree "$T/kit" >/dev/null'
rm "$T/kit/marker"
printf 'not an assignment\n' >>"$T/conf4/releases/r42.conf"
out=$("$LC" --conf "$T/conf4" --public-keys "$T/public" tree "$T/kit"); rc=$?
expect_eq "a line without KEY= still stops the check" "$rc" 2
expect_true "naming its line" '[[ "$out" == *"unparsable line 6 in r42.conf"* ]]'

# (3) a file it cannot read stops the check (as root this needs another failure; skip it then).
if [ "$(id -u)" != 0 ]; then
	printf 'opsuser7\n' >"$T/kit/unreadable"; chmod 000 "$T/kit/unreadable"
	out=$(run tree "$T/kit" 2>/dev/null); rc=$?
	expect_eq "an unreadable file is rc 2, never a clean file" "$rc" 2
	expect_true "it is named" '[[ "$out" == *"cannot read [unreadable]"* ]]'
	chmod 600 "$T/kit/unreadable"; rm "$T/kit/unreadable"
fi
# (4) host names are case-insensitive; long values are matched ignoring case, short ones exactly.
printf 'see NAS-Alpha.Example.NET\n' >"$T/kit/case"
expect_true "a host name in another case is found" '[[ "$(run tree "$T/kit")" == *"LEAK HOST_NAME case:1"* ]]'
printf 'XY\n' >"$T/kit/case"
expect_true "a short value in another case is not (exact, to keep the noise down)" 'run tree "$T/kit" >/dev/null'
rm "$T/kit/case"

# ── symlinks: the target path counts as a name ──
ln -s /srv/zz-logs/x "$T/kit/logs"
out=$(run tree "$T/kit")
expect_true "a symlink whose target holds a value is found" '[[ "$out" == *"LEAK LOG_ROOT (file names):"* ]]'
rm "$T/kit/logs"

# ── the summary says what the conf dir had besides *.conf ──
printf 'r1\nr2\n' >"$T/conf/KEEP_ROLLBACK_TAGS"
expect_true "other files in the conf dir are counted as not read" '[[ "$(run tree "$T/kit")" == *"other-files-not-read=1 tree"* ]]'
rm "$T/conf/KEEP_ROLLBACK_TAGS"

# ── fail closed ──
run tree "$T/nope" >/dev/null; expect_eq "a missing tree is rc 2" "$?" 2
"$LC" --public-keys "$T/public" tree "$T/kit" >/dev/null; expect_eq "no --conf is rc 2" "$?" 2
printf 'HOST_NAME\nLOG_ROOT\nBACKUP_USER\nNAS_PATHS\nSESSION_PREFIXES\nPRODUCT_NAME\nSHORT\nIMAGE_ID_PREFIX\n' >"$T/allpublic"
"$LC" --conf "$T/conf" --public-keys "$T/allpublic" tree "$T/kit" >/dev/null; rc=$?
expect_eq "every key public ⇒ rc 2, never a vacuous OK" "$rc" 2
printf 'PRODUCT_NAME\nopsuser7\n' >"$T/valuelist"
out=$("$LC" --conf "$T/conf" --public-keys "$T/valuelist" tree "$T/kit"); rc=$?
expect_eq "a public-key list with a non-key line is rc 2" "$rc" 2
expect_false "and that line is not echoed" '[[ "$out" == *opsuser7* ]]'
mkdir "$T/conf2"; printf 'A=ok\nthis is not an assignment secretword\n' >"$T/conf2/host.conf"
out=$("$LC" --conf "$T/conf2" --public-keys "$T/public" tree "$T/kit"); rc=$?
expect_eq "an unparsable conf line is rc 2" "$rc" 2
expect_true "it names the line number only" '[[ "$out" == *"unparsable line 2 in host.conf"* && "$out" != *secretword* ]]'
printf 'A=$(touch %s/ran)\n' "$T" >"$T/conf2/host.conf"
"$LC" --conf "$T/conf2" --public-keys "$T/public" tree "$T/kit" >/dev/null
expect_false "a conf is read, never executed" '[ -e "$T/ran" ]'
cp "$T/conf/host.conf" "$T/kit/host.conf"
"$LC" --conf "$T/kit/host.conf" --public-keys "$T/public" tree "$T/kit" >/dev/null; rc=$?
expect_eq "a conf inside the checked tree is rc 2" "$rc" 2
rm "$T/kit/host.conf"

# ── the versioned public key list is well formed ──
mkdir "$T/emptykit"
expect_true "ops/kit/public-keys.txt parses (key names only)" '"$LC" --conf "$T/conf" tree "$T/emptykit" >/dev/null'

echo "leak-check.test.sh: $pass passed, $failed failed"
[ "$failed" = 0 ]
