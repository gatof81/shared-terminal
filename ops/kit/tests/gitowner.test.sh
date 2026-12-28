#!/bin/bash
# shellcheck disable=SC2016,SC2034 # every check is a single-quoted expression evaluated by ok(), on purpose (so are the variables it reads)
# tests/gitowner.test.sh — the checkout's .git stays its owner's after the git calls 04 makes as root
# (lib/common.sh: g, gw, git_owner_back). Part 1 needs neither root nor Docker: chown is a recorder first in
# PATH and the checkout's owner is faked through `stat`. Part 2 is the real thing — root, umask 077, a checkout
# owned by `nobody` — and runs only as root (elsewhere it says SKIP). Run: bash tests/gitowner.test.sh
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
gitq() { git -c user.name=t -c user.email=t@t -c init.defaultBranch=main "$@"; }
# origin with two commits; ST = a clone of it at the first one, detached, as the deployed checkout is.
mkrepos() { # $1 = dir
	mkdir -p "$1" && gitq init -q "$1/origin" && echo a >"$1/origin/f" && gitq -C "$1/origin" add f &&
		gitq -C "$1/origin" commit -qm one && gitq clone -q "$1/origin" "$1/st" &&
		gitq -C "$1/st" checkout -q --detach HEAD && echo b >"$1/origin/f" && gitq -C "$1/origin" commit -qam two
}
# The libraries loaded, ST set, then the body. $3 = a directory put first in PATH.
lib() {
	PATH="${3:+$3:}$PATH" bash -c '
source "$1/../lib/checks.sh"; source "$1/lib/conf.sh"; source "$1/lib/common.sh"
ST=$2; eval "$3"' _ "$HERE" "$1" "$2"
}

# ── part 1: no root ──
mkrepos "$T/a"
ST=$T/a/st
mkdir "$T/bin"
printf '#!/bin/bash\nprintf "%%s\\n" "$@" >>"%s"\n' "$T/chown.args" >"$T/bin/chown"
chmod +x "$T/bin/chown"
ln -s /etc/passwd "$ST/.git/a-link"
echo x >"$ST/outside-git"
# As root the fixture would be root's own, which git_owner_back refuses by design: hand it to nobody
# (-h: the link above points at a system file).
if [ "$(id -u)" = 0 ]; then chmod 755 "$T" && chown -hR nobody: "$T/a"; fi

ok "owner's own .git: nothing to give back, chown never runs" 'lib "$ST" git_owner_back "$T/bin" && [ ! -e "$T/chown.args" ]'
# Another owner (uid 54321): every entry under .git is foreign.
FAKE='stat() { echo 54321:54322; }; '
ok "foreign entries: git_owner_back answers 0" 'lib "$ST" "$FAKE git_owner_back" "$T/bin"'
ok "chown gets -h and the checkout owner's uid:gid" '[ "$(sed -n 1p "$T/chown.args")" = -h ] && [ "$(sed -n 2p "$T/chown.args")" = 54321:54322 ]'
ok "every entry under .git is handed over, .git itself and the link included" '[ "$(grep -c "^$ST/\.git" "$T/chown.args")" = "$(find "$ST/.git" | wc -l)" ] && grep -qx "$ST/.git" "$T/chown.args" && grep -qx "$ST/.git/a-link" "$T/chown.args"'
ok "nothing outside .git, and the link's target is not named" '! grep -v "^-h$\|^54321:54322$" "$T/chown.args" | grep -v "^$ST/\.git\(/\|$\)" >/dev/null'
printf '#!/bin/bash\nexit 1\n' >"$T/bin/chown"
ok "a chown that fails: git_owner_back answers non-zero" '! lib "$ST" "$FAKE git_owner_back" "$T/bin" 2>/dev/null'
# A checkout directory that is root's: nobody to give back to. chown must not run at all.
rm -f "$T/ran"; printf '#!/bin/bash\ntouch "%s"\nexit 0\n' "$T/ran" >"$T/bin/chown"
ok "checkout owned by uid 0: refused (1, WARN), chown never runs" 'e=$(lib "$ST" "stat() { echo 0:0; }; git_owner_back" "$T/bin" 2>&1); [ $? = 1 ] && [ ! -e "$T/ran" ] && case $e in *WARN*) true ;; *) false ;; esac'
ok "gw on a root-owned checkout: git's status (0), chown never runs" 'lib "$ST" "stat() { echo 0:0; }; gw rev-parse -q --verify HEAD >/dev/null" "$T/bin" 2>/dev/null && [ ! -e "$T/ran" ]'
printf '#!/bin/bash\nexit 1\n' >"$T/bin/chown"
ok "gw: git fine and the give-back failed → still 0, with a WARN" 'e=$(lib "$ST" "$FAKE gw rev-parse -q --verify HEAD >/dev/null" "$T/bin" 2>&1); [ $? = 0 ] && case $e in *WARN*) true ;; *) false ;; esac'
ok "gw: git's own failure status is kept (also when the give-back fails)" 'lib "$ST" "gw cat-file -e 0000000000000000000000000000000000000000" "$T/bin" 2>/dev/null; a=$?; lib "$ST" "$FAKE gw cat-file -e 0000000000000000000000000000000000000000" "$T/bin" 2>/dev/null; b=$?; [ $a != 0 ] && [ $b = $a ]'
ok "gw: git fine and nothing foreign → 0" 'lib "$ST" "gw rev-parse -q --verify HEAD >/dev/null" "$T/bin"'
rm "$T/chown.args" "$ST/.git/a-link"
printf '#!/bin/bash\nprintf "%%s\\n" "$@" >>"%s"\n' "$T/chown.args" >"$T/bin/chown"
ok "gw gives back after a git call that FAILED (a fetch that dies halfway has written)" 'lib "$ST" "$FAKE gw fetch -q no-such-remote" "$T/bin" 2>/dev/null; [ $? != 0 ] && grep -qx "$ST/.git" "$T/chown.args"'
# A tracked file with new stat data and the same content: a plain `git status` refreshes and REWRITES the index.
sleep 1; touch "$ST/f"
i0=$(stat -c '%i %Y' "$ST/.git/index")
ok "g status does not rewrite .git/index (GIT_OPTIONAL_LOCKS=0)" 'lib "$ST" "g status --porcelain --untracked-files=all >/dev/null" && [ "$(stat -c "%i %Y" "$ST/.git/index")" = "$i0" ]'
ok "g status still reports the worktree" '[ "$(lib "$ST" "g status --porcelain --untracked-files=all" | tr "\n" ";")" = "?? outside-git;" ]'
ok "(control) without it, git status does rewrite the index" 'git -c safe.directory="$ST" -C "$ST" status --porcelain >/dev/null && [ "$(stat -c "%i %Y" "$ST/.git/index")" != "$i0" ]'

# gc.auto=1 in the checkout's own config and enough loose objects for `gc --auto` to act: g must not start it.
mkrepos "$T/gc"
GC=$T/gc/st
git -C "$GC" config gc.auto 1
# A newer git (2.56 on the CI runner) runs geometric maintenance on an auto fetch, which leaves the loose
# objects in place: strategy gc keeps the same hazard, for g and for the control below, on every git version.
git -C "$GC" config maintenance.strategy gc
n=0
mkdir "$GC/gcf"
# Reachable ones (committed): gc --auto leaves unreachable loose objects alone.
while [ "$(find "$GC/.git/objects/17" -type f 2>/dev/null | wc -l)" -lt 2 ]; do
	n=$((n + 1))
	for i in $(seq 1 300); do echo "gc-$n-$i" >"$GC/gcf/$n-$i"; done
	gitq -C "$GC" add gcf
done
gitq -C "$GC" commit -qm loose
packs() { find "$GC/.git/objects/pack" -name '*.pack' | wc -l; }
p0=$(packs)
# The loose objects of objects/17 by name, not by count: the fetch itself brings commit «two» in loose (fewer
# objects than transfer.unpackLimit), and its hash depends on the clock — about one run in 256 it lands in
# objects/17 too, a count goes up by one with no gc at all (#1548). What gc does is pack and remove these.
find "$GC/.git/objects/17" -type f >"$T/loose17"
gone17() { local f n=0; while read -r f; do [ -e "$f" ] || n=$((n + 1)); done <"$T/loose17"; echo "$n"; }
ok "g fetch with gc.auto=1 starts no gc (loose objects and packs as they were)" 'lib "$GC" "g fetch -q origin" && [ "$(gone17)" = 0 ] && [ "$(packs)" = "$p0" ]'
# The control's gc may run detached (that is the hazard): wait for it to pack them and to finish (gc.pid gone),
# or the trap's rm races its last writes.
gcwait() { local i; for i in $(seq 1 100); do [ "$(gone17)" -gt 0 ] && [ ! -e "$GC/.git/gc.pid" ] && return 0; sleep 0.1; done; return 1; }
ok "(control) without it, the same fetch packs them" 'git -c safe.directory="$GC" -C "$GC" fetch -q origin 2>/dev/null; gcwait'

# ── part 2: the real thing, as root ──
if [ "$(id -u)" = 0 ] && id nobody >/dev/null 2>&1; then
	R=$(mktemp -d /var/tmp/kit-gitowner.XXXXXX)
	trap 'rm -rf "$T" "$R"' EXIT
	chmod 755 "$R"
	mkrepos "$R" && chown -R nobody: "$R/st"
	ST=$R/st
	TGT=$(git -C "$R/origin" rev-parse HEAD)
	asowner() { setpriv --reuid=nobody --regid="$(id -g nobody)" --clear-groups env -i PATH="$PATH" HOME=/nonexistent git -c safe.directory="$ST" -C "$ST" "$@"; }
	foreign() { find "$ST/.git" ! -user nobody | wc -l; }
	# What 04 did until now: the reason for the change.
	cp -a "$ST" "$R/old"
	(umask 077 && git -c safe.directory="$R/old" -C "$R/old" fetch -q origin && git -c safe.directory="$R/old" -C "$R/old" pack-refs --all &&
		umask 022 && git -c safe.directory="$R/old" -C "$R/old" checkout -q --detach "$TGT")
	ok "(control) plain root git leaves root's files and the owner cannot read HEAD" '[ "$(find "$R/old/.git" ! -user nobody | wc -l)" -gt 0 ] && ! (ST=$R/old; asowner rev-parse HEAD >/dev/null 2>&1)'
	# 04's own sequence, with gw.
	ok "04's fetch + checkout through gw succeed" '(umask 077; lib "$ST" "gw fetch -q origin && g pack-refs --all && git_owner_back && (umask 022 && gw checkout -q --detach $TGT)")'
	ok "nothing under .git is root's" '[ "$(foreign)" = 0 ]'
	ok "the owner reads HEAD = the target" '[ "$(asowner rev-parse HEAD)" = "$TGT" ]'
	ok "the owner's git status works (index readable)" '[ -z "$(asowner status --porcelain)" ]'
	touch "$ST/f"
	ok "root's g status afterwards leaves nothing of root's" '(umask 077; lib "$ST" "g status --porcelain --untracked-files=all" >/dev/null) && [ "$(foreign)" = 0 ]'
	m0=$(find "$ST/.git" -printf '%m %P\n' | LC_ALL=C sort | sha256sum)
	ok "git_owner_back changes no mode and is idempotent" 'lib "$ST" git_owner_back && [ "$(find "$ST/.git" -printf "%m %P\n" | LC_ALL=C sort | sha256sum)" = "$m0" ] && [ "$(foreign)" = 0 ]'
	FROMC=$(git -C "$R/origin" rev-parse HEAD~1)
	ok "put_back's checkout (back to FROM) through gw: still nothing of root's" '(umask 022; lib "$ST" "gw checkout -q --detach $FROMC") && [ "$(foreign)" = 0 ] && [ "$(asowner rev-parse HEAD)" = "$FROMC" ]'
else
	echo "SKIP: part 2 (real root git on a checkout owned by nobody) needs root"
fi

echo "gitowner tests: $pass passed, $fail failed"
[ "$fail" = 0 ]
