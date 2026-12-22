#!/bin/bash
# lib/retention.sh — what a release leaves behind once it has closed well (06 OK). Owner decision 2026-11-24:
# no pre-deploy backup stays on the host, the NAS keeps only the latest one, and only the current rollback tag
# stays. Before that every release left 4-6 GB under .backups for good, until the nightly backup refused to run
# (2026-11-24: 14 GiB free, minimum 15).
#
# Rules, all of them conservative:
#   - only the kit's own names are ever touched (PRE_RE); a nightly, a manual copy, an .st-control copy is not;
#   - a host backup goes only when the NAS holds it IDENTICAL (its checksums, same file count), compared now;
#   - the NAS loses older pre-deploy backups only when this run's backup is on it, identical, and is the newest;
#   - nothing here fails the release: a doubt keeps the thing and says so.
# Needs: LOG, FROM, H[] (load_run), nas_host / nas_ssh (lib/common.sh).

PRE_RE='^pre-r[0-9]+-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z$'

# retention_plan <keep> — names on stdin; prints the kit's pre-deploy names to remove: all but the newest <keep>,
# by the timestamp the name ends with (the release number is not an order: a release can be proposed twice).
retention_plan() {
	grep -E "$PRE_RE" | awk -F- '{print $NF "\t" $0}' | sort | cut -f2 | head -n -"$1"
}

# The three NAS operations, one function each so a test can stand in for them.
_ret_nas() { rsync -e "$(nas_ssh)" "$@"; }
# nas_manual_names — the directories under the NAS's manual dir, one per line.
nas_manual_names() {
	local out
	out=$(_ret_nas --list-only "$RET_NAS:./${H[NAS_MANUAL_DIR]}/" 2>/dev/null) || return 1
	awk '$1 ~ /^d/ && $NF != "." {print $NF}' <<<"$out"
}
# nas_identical <host dir> <name> — the NAS copy has every file of the host dir with the same checksum, and no
# other file. A missing copy lists every file as a difference, so it is never "identical".
nas_identical() {
	local diff nl nr
	diff=$(_ret_nas -rlc -n -i "$1/" "$RET_NAS:./${H[NAS_MANUAL_DIR]}/$2/" 2>&1) || return 1
	[ -z "$diff" ] || return 1
	nl=$(find "$1" -type f | wc -l)
	nr=$(_ret_nas -r --list-only "$RET_NAS:./${H[NAS_MANUAL_DIR]}/$2/" 2>/dev/null | grep -c '^-') || true
	[ "$nl" -gt 0 ] && [ "$nl" = "$nr" ]
}
# nas_remove_manual <name> — removes exactly that directory and its inventory from the manual dir: a --delete
# from an empty directory whose filter names nothing else (the same way the nightly removes its own).
nas_remove_manual() {
	local empty rc=0
	[[ $1 =~ $PRE_RE ]] || return 1
	empty=$(mktemp -d) || return 1
	_ret_nas -r --delete --include="/$1/***" --include="/$1.INVENTORY.sha256" --exclude='/*' \
		"$empty/" "$RET_NAS:./${H[NAS_MANUAL_DIR]}/" >/dev/null 2>&1 || rc=1
	rmdir "$empty"
	return $rc
}

release_retention() {
	local src name root d n names newest old tag this_ok=no
	echo "── retention (information: nothing here fails the release; in doubt, nothing is removed) ──"
	src=$(cat "$LOG/backup-dir.txt" 2>/dev/null) || true
	name=$(basename "${src:-x}")
	root=$(dirname "${src:-/x}")
	if ! [[ $name =~ $PRE_RE ]] || [ ! -d "$root" ]; then
		echo "  nothing done: this run's backup dir is not a kit pre-deploy backup ($name)"
		return 0
	fi
	if ! RET_NAS=$(nas_host) || ! names=$(nas_manual_names); then
		echo "  nothing done: the NAS cannot be listed"
		return 0
	fi
	# Host: every pre-deploy backup the NAS holds identical, this run's included.
	for d in "$root"/pre-r*; do
		n=$(basename "$d")
		[[ $n =~ $PRE_RE ]] && [ -d "$d" ] && [ ! -L "$d" ] || continue
		if grep -qxF "$n" <<<"$names" && nas_identical "$d" "$n"; then
			[ "$n" = "$name" ] && this_ok=yes
			rm -rf -- "${root:?}/$n" && echo "  removed from the host (identical on the NAS): $n"
		else
			echo "  kept on the host (not identical on the NAS): $n"
		fi
	done
	# NAS: older pre-deploy backups, only behind a verified newest that is this run's.
	newest=$(grep -E "$PRE_RE" <<<"$names" | awk -F- '{print $NF "\t" $0}' | sort | cut -f2 | tail -1)
	if [ "$this_ok" != yes ] || [ "$newest" != "$name" ]; then
		echo "  NAS untouched: this run's backup is not the verified newest there (newest: ${newest:-none})"
	else
		while read -r old; do
			[ -n "$old" ] || continue
			if nas_remove_manual "$old"; then echo "  removed from the NAS: $old"; else echo "  could not remove from the NAS: $old"; fi
		done < <(retention_plan 1 <<<"$names")
		echo "  NAS keeps: $name"
	fi
	# Rollback tags: this release's stays (ROLLBACK.md names it). Removing a tag never removes an image in use.
	# KEEP_ROLLBACK_TAGS in the kit's config directory (any content) keeps every tag: the release after the D1 → SQLite
	# cut must not take the last image that speaks D1 before D1 itself is retired.
	if [ -e "${KIT_ETC:-/nonexistent}/KEEP_ROLLBACK_TAGS" ]; then
		echo "  rollback tags untouched ($KIT_ETC/KEEP_ROLLBACK_TAGS exists)"
		return 0
	fi
	while read -r tag; do
		[ -n "$tag" ] && [ "$tag" != "rollback-${FROM:0:7}" ] || continue
		docker rmi "${H[APP_IMAGE_REPO]}:$tag" >/dev/null 2>&1 && echo "  removed rollback tag: $tag"
	done < <(docker images "${H[APP_IMAGE_REPO]}" --format '{{.Tag}}' 2>/dev/null | grep '^rollback-[0-9a-f]\{7\}$')
	return 0
}
