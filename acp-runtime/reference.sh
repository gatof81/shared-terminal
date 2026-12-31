# The project's reference branch (#1710): the ONE resolution of it, sourced as
# text by the main checkout's sync (checkout.mjs SYNC) and by a new work's base
# (backend works.ts PREFLIGHT), and later by st work clean (#1720).
# $1 = the branch the project names in Ajustes ('' = none: the remote's
# default branch, origin/HEAD, as before #1710). Sets `reference` (the
# branch's name on origin) and `ref` (its remote-tracking ref). Fails (1) when
# there is none: origin/HEAD unset, or the named branch not fetched from origin.
# The name reaches here already validated by the backend (projects/directory.ts);
# `refs/remotes/origin/` in front means it is never read as an option.
reference() {
	if [ -n "$1" ]; then
		reference=$1
		ref=refs/remotes/origin/$1
	else
		ref=$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null) || { reference= ref=; return 1; }
		reference=${ref#refs/remotes/origin/}
	fi
	git rev-parse --verify --quiet "$ref^{commit}" >/dev/null
}
