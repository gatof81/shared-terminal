# shellcheck shell=bash
# lib/lab.sh — what is a lab's on this host, and nothing else (bin/lab.sh): its names, how its objects are told apart
# from everything else, and the one-at-a-time rule. Sourced by bin/lab.sh only; tests/lab.test.sh runs it with a
# stubbed docker.
#
# A lab shares the host with production. Everything it creates has BOTH its name and its label:
#   directory  $LAB_BASE/stlab-<name>   root's, 0700 (the copy carries the sessions' repos and credentials), with a
#                                       .stlab file that holds <name>
#   containers stlab-<name>-app (its backend) and stlab-<name>-tool (its restores), label st-ops.lab=<name>
#   images     stlab-<name>:<12 hex>    (a target built by `run`), label st-ops.lab=<name>
# No network and no volume of its own: its containers run with --network none and bind the directory. `down` removes
# what has both marks and leaves, as a FAIL, anything that has one without the other.
#
# Never a name that starts with `st-`: the kit (session_lines, `docker ps --filter name=^/st-`) and the backend
# (imagePins.ts CANONICAL_NAME_RE / RESERVED_NAME_RE, the label io.shared-terminal.session) recognise sessions by it,
# and a lab container named st-… was once counted by a production check. tests/lab.test.sh proves none of them
# recognises a lab's name.

LAB_BASE=${LAB_BASE:-/var/tmp}
LAB_LABEL=st-ops.lab
# shellcheck disable=SC2034 # read by bin/lab.sh
LAB_NAME_RE='^[a-z0-9]{1,12}$'

# lab_names <name> — LAB_DIR, LAB_APP, LAB_TOOL, LAB_REPO.
lab_names() {
	LAB_DIR=$LAB_BASE/stlab-$1
	LAB_APP=stlab-$1-app
	LAB_TOOL=stlab-$1-tool
	LAB_REPO=stlab-$1
}

# lab_label_of <container|image> <ref> — the value of its lab label, empty when it has none or cannot be read.
lab_label_of() {
	local v
	v=$(docker "$1" inspect --format "{{index .Config.Labels \"$LAB_LABEL\"}}" "$2" 2>/dev/null) || return 0
	[ "$v" = "<no value>" ] || printf '%s' "$v"
}

# lab_dir_ours <name> — its directory is a real directory of ours (root on the host), 0700, marked with its name.
lab_dir_ours() {
	local d=$LAB_BASE/stlab-$1
	[[ -d $d && ! -L $d && $(stat -c %u "$d") == "$EUID" && $(stat -c %a "$d") == 700 && -f $d/.stlab && ! -L $d/.stlab ]] &&
		[ "$(cat "$d/.stlab")" = "$1" ]
}

# lab_any — whatever of ANY lab is on this host, one `<kind> <name>` line each. 0 = something, 1 = nothing,
# 2 = Docker could not be read (never "nothing").
lab_any() {
	local c1 c2 i1 i2 d
	c1=$(docker ps -a --filter "label=$LAB_LABEL" --format '{{.Names}}') || return 2
	c2=$(docker ps -a --format '{{.Names}}') || return 2
	i1=$(docker image ls --filter "label=$LAB_LABEL" --format '{{.Repository}}:{{.Tag}}') || return 2
	i2=$(docker image ls --format '{{.Repository}}:{{.Tag}}') || return 2
	{
		[ -z "$c1" ] || awk '{ print "container " $0 }' <<<"$c1"
		grep -E '^stlab-' <<<"$c2" | sed 's/^/container /'
		[ -z "$i1" ] || awk '{ print "image " $0 }' <<<"$i1"
		grep -E '^stlab-' <<<"$i2" | sed 's/^/image /'
		for d in "$LAB_BASE"/stlab-*; do [[ -e $d || -L $d ]] && echo "dir $d"; done
	} | LC_ALL=C sort -u | grep . && return 0
	return 1
}

# lab_objects <name> — every object that carries the lab's name or its label, one line each:
#   own <container|image|dir> <ref>       both marks: `down` removes it
#   keep <container|image|dir> <ref>: <why>   one mark without the other: never removed
# A prefix of another lab's name is not this lab's (stlab-ab- is not stlab-abc-). Answers 2 if Docker cannot be read.
lab_objects() {
	local n=$1 all lab names ref lbl
	lab_names "$n"
	all=$(docker ps -a --format '{{.Names}}') || return 2
	lab=$(docker ps -a --filter "label=$LAB_LABEL=$n" --format '{{.Names}}') || return 2
	names=$( { grep -E "^stlab-$n-" <<<"$all"; [ -z "$lab" ] || echo "$lab"; } | LC_ALL=C sort -u)
	for ref in $names; do
		lbl=$(lab_label_of container "$ref")
		if [[ $ref != "$LAB_APP" && $ref != "$LAB_TOOL" ]]; then echo "keep container $ref: not a name of lab $n"
		elif [ "$lbl" != "$n" ]; then echo "keep container $ref: it has the lab's name but not its label"
		else echo "own container $ref"; fi
	done
	all=$(docker image ls --format '{{.Repository}}:{{.Tag}}') || return 2
	lab=$(docker image ls --filter "label=$LAB_LABEL=$n" --format '{{.Repository}}:{{.Tag}}') || return 2
	names=$( { grep -E "^$LAB_REPO:" <<<"$all"; [ -z "$lab" ] || echo "$lab"; } | LC_ALL=C sort -u)
	for ref in $names; do
		lbl=$(lab_label_of image "$ref")
		if [[ ! $ref =~ ^$LAB_REPO:[0-9a-f]{12}$ ]]; then echo "keep image $ref: not a name of lab $n"
		elif [ "$lbl" != "$n" ]; then echo "keep image $ref: it has the lab's name but not its label"
		else echo "own image $ref"; fi
	done
	if [[ -e $LAB_DIR || -L $LAB_DIR ]]; then
		if lab_dir_ours "$n"; then echo "own dir $LAB_DIR"; else echo "keep dir $LAB_DIR: not a 0700 directory of root's marked .stlab=$n"; fi
	fi
	return 0
}

# lab_backup <WORKSPACE_ROOT> — the newest backup on the host with its manifest (a real directory, not the kit's
# st-control-* copies), by the manifest's time: what `up` restores.
lab_backup() {
	local p best='' bt=0 t
	for p in "$1"/.backups/*; do
		[[ -d $p && ! -L $p && ${p##*/} =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$ && ${p##*/} != st-control-* && -f $p/manifest.json && ! -L $p/manifest.json ]] || continue
		t=$(stat -c %Y "$p/manifest.json")
		((t > bt)) && best=$p bt=$t
	done
	[ -n "$best" ] && echo "$best"
}
