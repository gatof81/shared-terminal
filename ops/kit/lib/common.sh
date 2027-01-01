# shellcheck shell=bash
# lib/common.sh — what every step shares: the result protocol, the frozen data of a run, database reads through the
# running backend, owner tokens, snapshots, the operations gate, image markers.
# Sourced by bin/*.sh only (never by a data file). Requires lib/checks.sh and lib/conf.sh first.

# ── Result protocol ──────────────────────────────────────────────────────────
# Exit codes (README.md → "Exit codes"):
#   0 OK       every check passed / the step did what it says
#   1 FAIL     a check failed or a gate said STOP (nothing more is done; no automatic retry or rollback)
#   2 USAGE    bad arguments, or a data file (host.conf, release, run.conf) is invalid
#   3 BUSY     an incompatible operation is in flight (operations gate): nothing was changed; retry later
# The LAST line a step prints is always:  RESULT <step> <OK|FAIL|USAGE|BUSY> rc=<n>
# (07 prints it on stderr: its stdout is the token pipe). A detached step also writes <LOG>/<step>.result.
KIT_STEP=""
KIT_RESULT_FD=1
KIT_RESULT_FILE=""

usage() {
	echo "USAGE: $*" >&2
	exit 2
}
busy() {
	echo "BUSY: $*"
	exit 3
}
# stop() comes from lib/checks.sh: echo "STOP: …"; exit 1.

_kit_exit() {
	local rc=$? word
	case $rc in
	0) word=OK ;;
	2) word=USAGE ;;
	3) word=BUSY ;;
	*) word=FAIL ;;
	esac
	# A FAIL always exits 1; the original status (e.g. 143 after SIGTERM) is kept in the line for the reader.
	local line="RESULT $KIT_STEP $word rc=$rc"
	[ "$word" = FAIL ] && rc=1
	if [ -n "$KIT_RESULT_FILE" ]; then
		local tmp="$KIT_RESULT_FILE.tmp.$$"
		printf 'STEP=%s\nRESULT=%s\nRC=%s\nFINISHED=%s\nLAST=%s\n' "$KIT_STEP" "$word" "$rc" \
			"$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$line" >"$tmp" && mv -f "$tmp" "$KIT_RESULT_FILE"
	fi
	echo "$line" >&"$KIT_RESULT_FD"
	exit "$rc"
}

# KIT_ETC — the host's data for the kit (host.conf, release files given relative, KEEP_ROLLBACK_TAGS): a
# directory of root OUTSIDE the tree, so the tree carries no host value. ST_KIT_ETC points the tests and a
# lab at theirs.
# shellcheck disable=SC2034 # read by bin/*.sh and lib/retention.sh
KIT_ETC=${ST_KIT_ETC:-/etc/st-deploy-kit}

# kit_begin <step> — every bin/*.sh calls this first. Root on the host (never in a container), umask 077,
# the result trap, and the kit itself verified: its two directories exactly as committed, no host data inside.
kit_begin() {
	KIT_STEP=$1
	umask 077
	trap _kit_exit EXIT
	trap 'exit 143' TERM INT HUP
	[ "$(id -u)" = 0 ] || stop "run as root"
	[ -f /.dockerenv ] && stop "inside a container"
	kit_integrity
	kit_etc_safe
}

# kit_etc_safe — KIT_ETC, and releases/ inside it when present, are root's real directories that nobody else can
# write: otherwise someone else could swap host.conf, a release file or KEEP_ROLLBACK_TAGS between the check of a
# file and its use (conf_file_safe only covers the file). Every step, whatever it reads from there, before it
# writes anything (01 creates the LOG later). A releases/ that does not exist is left to 01: the file inside it
# is refused then.
kit_etc_safe() {
	conf_dir_safe "$KIT_ETC" || usage "$KIT_ETC must be a directory (not a link) of root's, not writable by group/others"
	if [ -e "$KIT_ETC/releases" ] || [ -L "$KIT_ETC/releases" ]; then
		conf_dir_safe "$KIT_ETC/releases" || usage "$KIT_ETC/releases must be a directory (not a link) of root's, not writable by group/others"
	fi
	return 0
}

# The kit is ops/kit of a clone; what it runs is ops/kit and ops/lib (checks.sh).
kit_git() { git -c safe.directory="$(cd "$KIT/../.." && pwd)" -C "$KIT" "$@"; }

# kit_integrity — the scripts that run are the committed ones and the tree holds no host data: ops/kit and
# ops/lib exactly as the commit (nothing modified, untracked or ignored) and no conf by name, by the shared
# kit_tree_clean (ops/lib/checks.sh). The rest of the clone is not the kit's business.
kit_integrity() {
	local top d out
	KIT_HEAD=$(kit_git rev-parse HEAD 2>/dev/null) || stop "kit is not inside a git repository: $KIT"
	top=$(cd "$KIT/../.." && pwd -P)
	[ "$(cd "$KIT" && pwd -P)" = "$top/ops/kit" ] && [ -f "$top/ops/lib/checks.sh" ] || stop "kit is not ops/kit of a clone: $KIT"
	for d in ops/kit ops/lib; do
		out=$(kit_tree_clean "$top" "$d") || {
			printf '%s\n' "$out"
			stop "kit tree is not clean or holds host configuration ($d)"
		}
	done
}

# conf_into <assoc-array-name> — copy the last conf_load result (CONF) into another array.
conf_into() {
	local -n _dst=$1
	local k
	# shellcheck disable=SC2004 # an associative subscript, not arithmetic
	for k in "${!CONF[@]}"; do _dst[$k]=${CONF[$k]}; done
}
# lst <assoc-array-name> <key> — a list value, one element per line.
lst() {
	local -n _src=$1
	[ -n "${_src[$2]-}" ] && printf '%s\n' "${_src[$2]}"
	return 0
}

# ── The data of a run ────────────────────────────────────────────────────────
declare -gA H=() R=() RUN=()

# load_host_release <host.conf> <release.conf> — parse + validate both (exit 2 on any problem).
load_host_release() {
	conf_file_safe "$1" || usage "$1 must be root's and not writable by group/others"
	conf_file_safe "$2" || usage "$2 must be root's and not writable by group/others"
	conf_load "$1" HOST_SCHEMA || usage "invalid $1"
	conf_into H
	conf_load "$2" RELEASE_SCHEMA || usage "invalid $2"
	conf_into R
	release_coherent
}

# release_coherent — rules across keys that a per-key type can't express: the release's own (release_rules,
# lib/conf.sh: st-ops propose applies the same ones) and those that also need host.conf.
release_coherent() {
	local why
	why=$(release_rules R) || usage "$why"
	if [ -n "${H[WORKTREE_EXCEPTION_PATH]-}" ]; then
		[ -n "${H[WORKTREE_EXCEPTION_SHA256]-}" ] && [ -n "${H[WORKTREE_EXCEPTION_DIFF_SHA256]-}" ] ||
			usage "WORKTREE_EXCEPTION_PATH needs both WORKTREE_EXCEPTION_SHA256 and WORKTREE_EXCEPTION_DIFF_SHA256"
	fi
	[[ ${H[NIGHTLY_WINDOW_UTC]:0:4} < ${H[NIGHTLY_WINDOW_UTC]:5:4} ]] || usage "NIGHTLY_WINDOW_UTC must not wrap midnight"
	return 0
}

# Root's home, where every run's LOG lives (unchanged). Written with a tilde so the tree carries no literal path.
LOG_ROOT=~root
LOG_RE="^$LOG_ROOT/st-deploy-r[0-9]+-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z\$"
# child_result <step> <LOG> — a detached child writes <LOG>/<step>.result even when the LOG itself fails to load
# (as long as the argument is a well-formed, existing LOG directory).
child_result() {
	[[ $2 =~ $LOG_RE ]] && [ -d "$2" ] && KIT_RESULT_FILE="$2/$1.result"
	return 0
}

# load_run <LOG> — later steps: the run's frozen copies (written by 01) and the kit commit 01 ran with.
load_run() {
	local log=$1
	[[ $log =~ $LOG_RE ]] ||
		usage "LOG must be $LOG_ROOT/st-deploy-r<N>-<sha7>-<UTC stamp> (got [$log])"
	[ -d "$log" ] || usage "no such LOG: $log"
	conf_load "$log/run.conf" RUN_SCHEMA || usage "invalid $log/run.conf"
	conf_into RUN
	[ "${RUN[LOG]}" = "$log" ] || usage "run.conf belongs to ${RUN[LOG]}"
	[ "$(sha256sum "$log/host.conf" | cut -d' ' -f1)" = "${RUN[HOST_CONF_SHA256]}" ] || stop "the run's host.conf changed since 01"
	[ "$(sha256sum "$log/release.conf" | cut -d' ' -f1)" = "${RUN[RELEASE_CONF_SHA256]}" ] || stop "the run's release.conf changed since 01"
	[ "$KIT_HEAD" = "${RUN[KIT_HEAD]}" ] || stop "the kit moved since 01 (01 ran ${RUN[KIT_HEAD]:0:12}, now ${KIT_HEAD:0:12}): start a new run"
	load_host_release "$log/host.conf" "$log/release.conf"
	LOG=$log
	WR=${RUN[WR]}
	# shellcheck disable=SC2034 # read by the sourcing step
	API=http://localhost:${RUN[API_PORT]}
	common_names
}

# common_names — derived names every step uses (from validated data only).
# shellcheck disable=SC2034 # read by the sourcing step
common_names() {
	ST=${H[ST_DIR]}
	REL=${R[RELEASE]}
	FROM=${R[FROM]}
	TARGET=${R[TARGET]}
	RB_TAG=${H[APP_IMAGE_REPO]}:rollback-${FROM:0:7}
	EXC=${H[WORKTREE_EXCEPTION_PATH]-}
}

# GIT_OPTIONAL_LOCKS=0: a git that only reads (status) never rewrites .git/index. As root with umask 077 that
# rewrite leaves the index root's 0600, after gw gave .git back to its owner. gc.auto / maintenance.auto off:
# a fetch may otherwise start a DETACHED gc that keeps writing packs as root after git_owner_back has run.
g() { GIT_OPTIONAL_LOCKS=0 git -c safe.directory="$ST" -c gc.auto=0 -c maintenance.auto=false -C "$ST" "$@"; }

# git_owner_back — everything under the checkout's .git belongs to the checkout's owner again. The kit is root
# with umask 077 and the checkout is an unprivileged user's: what root's git creates there (objects, refs,
# packed-refs, HEAD, index) that user cannot read, and `st-ops release-data`, which reads HEAD as the owner,
# answers FROM=unknown (seen after R43 and R44). Owner only, never a mode; -h: a link is never followed.
# A checkout directory that is root's has no owner to give anything back to: refused, or every file of the
# real owner under .git would become root's. Every failure says so (WARN) and answers 1.
git_owner_back() {
	local o
	o=$(stat -c '%u:%g' "$ST") || { echo "WARN: cannot read the owner of $ST: .git not given back" >&2; return 1; }
	[ "${o%:*}" != 0 ] || { echo "WARN: $ST is root's: .git not given back to anyone" >&2; return 1; }
	find "$ST/.git" -xdev ! -uid "${o%:*}" -exec chown -h "$o" {} + ||
		{ echo "WARN: .git of $ST could not be given back to $o (release-data may answer FROM=unknown)" >&2; return 1; }
}

# gw <git arguments> — a git call that writes under .git (04's fetch and checkouts): `g`, then git_owner_back
# whatever git answered, because a fetch that fails halfway has already written. Answers git's status and
# nothing else: a .git that could not be given back is a WARN, never a reason to stop a deploy whose git
# step worked (04 is past the point of return at its checkout).
gw() {
	local rc=0
	g "$@" || rc=$?
	git_owner_back || true
	return "$rc"
}
dc() { (cd "$ST" && docker compose -p "${H[COMPOSE_PROJECT]}" "$@"); }
app_id() { docker inspect "${H[APP_CONTAINER]}" --format '{{.Id}}' 2>/dev/null; }

# image_build_sha <image> — the ST_BUILD_SHA baked into an image: its value (possibly empty), or "absent" when
# the image declares no such variable. Returns 1 when the image cannot be inspected.
image_build_sha() {
	local env
	env=$(docker image inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}') || return 1
	if grep -q '^ST_BUILD_SHA=' <<<"$env"; then sed -n 's/^ST_BUILD_SHA=//p' <<<"$env" | head -1; else echo absent; fi
}

# ── The database through the running backend (read-only SELECTs; parameters never spliced into SQL) ──
# KIT_DB says where a read goes. live (the default): into the running app container. stopped: the backend does
# not answer (bin/rollback.sh decides it by /health; owner-approval.sh and message-info.sh by the container's
# state, kit_db_auto), so the same reads open the database FILE, read-only, in a throwaway container of the app's
# own image: no network, no environment of the app (it holds secrets), node:sqlite with `.all()` only. Never the
# backend's db layer there: openDb() migrates, and a read must not write the schema the rollback goes back over.
KIT_DB=live
# Where compose mounts DB_DIR in the app container, and the DB_PATH it sets (docker-compose.yml): the same path
# inside the throwaway container, so the -wal and -shm beside the file are the ones the backend uses.
APP_DB_DIR=/var/lib/shared-terminal/db
# db_node <JavaScript> [docker -e KEY=value…] — runs the script with DB_PATH set, where KIT_DB says. stopped: the
# database directory is the app container's own mount (docker inspect answers for a stopped container too), read
# and written by SQLite's locks only: a crash-looping backend may open it in between, and SQLite's locking is what
# makes that safe, as for any second reader; busy_timeout covers the short exclusive lock a booting backend takes to
# recover the WAL. Prints what the script prints; its status is the script's (1 when the
# container, its image or its mount cannot be read).
db_node() {
	local js=$1 app img src
	shift
	app=$(app_id)
	if [ "$KIT_DB" = stopped ]; then
		[ -n "$app" ] || return 1
		img=$(docker inspect "$app" --format '{{.Image}}' 2>/dev/null) && [[ $img =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
		src=$(docker inspect "$app" --format "{{range .Mounts}}{{if eq .Destination \"$APP_DB_DIR\"}}{{.Source}}{{end}}{{end}}" 2>/dev/null) &&
			[[ $src == /* ]] || return 1
		docker run --rm --pull never --network none --security-opt no-new-privileges -v "$src:$APP_DB_DIR" -e DB_PATH="$APP_DB_DIR/db.sqlite" "$@" \
			--entrypoint node "$img" --disable-warning=ExperimentalWarning -e "$js" 2>/dev/null </dev/null
	else
		docker exec "$@" "${app:-none}" node --disable-warning=ExperimentalWarning -e "$js" 2>/dev/null </dev/null
	fi
}
# kit_db_auto — the dispatcher's reads (owner-approval.sh, message-info.sh): through the app while its container
# runs (and is not between two restarts), from the database file when it does not. A container that dies between
# this and the read leaves a failed read, which both scripts refuse.
kit_db_auto() {
	if [ "$(docker inspect "${H[APP_CONTAINER]}" --format '{{.State.Running}} {{.State.Restarting}}' 2>/dev/null)" = "true false" ]; then
		KIT_DB=live
	else
		KIT_DB=stopped
	fi
}
# LOG_LEVEL=warn: a process of the SQLite build logs "[db] … open" on stdout before its answer, and every caller
# compares the answer exactly.
# q <SQL> [param...] — JSON rows on stdout; "ERR …" on failure (callers compare exact strings, so an error
# never passes as an expected answer). With KIT_DB=stopped the same rows from the file (db_node): a statement
# that is not a read fails there, as node:sqlite refuses to write a database opened read-only.
q() {
	local sql=$1
	shift
	local params
	params=$(python3 -I -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "$@")
	if [ "$KIT_DB" = stopped ]; then
		db_node '
const d=new (require("node:sqlite").DatabaseSync)(process.env.DB_PATH,{readOnly:true});
try{d.exec("PRAGMA busy_timeout=5000");process.stdout.write(JSON.stringify(d.prepare(process.env.SQL).all(...JSON.parse(process.env.PARAMS))))}
catch(e){process.stdout.write("ERR "+e.message)}' -e SQL="$sql" -e PARAMS="$params" || echo "ERR the database could not be read"
		return 0
	fi
	docker exec -e LOG_LEVEL=warn -e SQL="$sql" -e PARAMS="$params" "$(app_id)" node -e '
const db=require("./dist/db.js"); const query=db.dbQuery;
(async()=>{const r=await query(process.env.SQL,JSON.parse(process.env.PARAMS));process.stdout.write(JSON.stringify(r.results))})()
.catch(e=>{process.stdout.write("ERR "+e.message);})' 2>/dev/null </dev/null
}

# MINT_JS — run by node inside the backend container (cwd /app): an owner token for $OWNER, signed with the
# backend's own JWT secret, valid $TTL seconds, on stdout. `tv` is the account's `users.token_version` (#1483):
# the backend refuses a token without the current one. The whole row is read because the steps before a deploy
# run on the schema before that column (no column ⇒ 0, and the backend of before ignores the claim).
# One line: 06 hands it to /bin/sh (dash) through MINT_CMD, where %q must not produce bash-only $'…' quoting.
MINT_JS='const jwt=require("jsonwebtoken"); const db=require("./dist/db.js"); const query=db.dbQuery; const {validateJwtSecret}=require("./dist/auth.js"); validateJwtSecret(); (async()=>{const u=await query("SELECT * FROM users WHERE id = ?",[process.env.OWNER]); if(u.results.length!==1) process.exit(1); const r=u.results[0]; process.stdout.write(jwt.sign({sub:r.id,username:r.username,tv:r.token_version??0},process.env.JWT_SECRET,{expiresIn:Number(process.env.TTL)}));})().catch(()=>process.exit(1));'

# mint_token <seconds> — MINT_JS for TOKEN_OWNER_USER_ID (same claims as the CLI token), on stdout. Never
# printed to a terminal by any step.
mint_token() {
	docker exec -e LOG_LEVEL=warn -e OWNER="${H[TOKEN_OWNER_USER_ID]}" -e TTL="$1" "$(app_id)" node -e "$MINT_JS" 2>/dev/null </dev/null
}

# approval_code_ok <code> — the codes st-ops asks the owner to write (owner-approval.sh): a deploy's
# `r<RELEASE>-<sha7>`, an accepted failed verify's `r<RELEASE>-<sha7>-verify-fail-<12 hex>-bug<N>` (7P·2,
# ops/st-ops/README.md: accept_code; the bug, 1 to 6 digits, as `accept-request` takes it) and an accepted failed
# acceptance's `r<RELEASE>-<sha7>-acceptance-fail-<12 hex>-bug<N>` (#1788), a release's
# `r<RELEASE>-<sha7>-rollback`, `-settle`, `-close` and `-auto-rollback` (the chain's automatic rollback enabled), the
# kit's `kit-<sha7>`, the session image's `img-<sha7>` and a cleanup plan's `clean-<12 hex>`. Each one names what it approves: the body must be exactly `ok <code>`, so
# an OK for a deploy never approves its rollback, nor a kit update a session image. Nothing else: the code goes
# into the SELECT's comparison as a parameter, but a loose shape would let one code pass for another.
approval_code_ok() {
	[[ $1 =~ ^r[1-9][0-9]{0,3}-[0-9a-f]{7}(-(verify|acceptance)-fail-[0-9a-f]{12}-bug[1-9][0-9]{0,5}|-rollback|-settle|-close|-auto-rollback)?$ ||
		$1 =~ ^(kit|img)-[0-9a-f]{7}$ || $1 =~ ^clean-[0-9a-f]{12}$ ]]
}

# ── Session containers ───────────────────────────────────────────────────────
# A session container is named st-<first 12 characters of its session id>: "st-", 8 hex, a dash, 3 hex — and
# nothing else is one. Docker's own `--filter name=^/st-` is a prefix: on R42 it took a lab container named
# st-c1-dind for a session, its nested runners were counted and 05 failed (#546). Every listing of session
# containers goes through this one predicate.
# session_lines — filter: keeps the lines whose first field is a session container's name.
session_lines() { grep -E '^st-[0-9a-f]{8}-[0-9a-f]{3}( |$)' || true; }
# session_containers [docker ps options] — the session containers' names, one per line. Fails when the listing
# does, which only running_execs reads today (its gate must never take a failed listing for "nothing running");
# the snapshots use it inside a pipe or $( … | sort), where that status is lost and a failed listing is an empty
# snapshot — as before this function, and a comparison with the earlier snapshot shows it.
session_containers() {
	local out
	out=$(docker ps "$@" --filter name=^/st- --format '{{.Names}}') || return 1
	session_lines <<<"$out"
}

# ── Snapshots (compared before/after) ────────────────────────────────────────
sessions_snapshot() {
	session_containers -a | xargs -r docker inspect --format '{{.Name}} {{.Id}} {{.Image}} {{.State.Status}} {{.State.StartedAt}}' | sort
}
# sessions_changed <before file> [<after file>] — one line per session container that differs from the snapshot
# (after = a fresh snapshot when not given): its name and WHAT changed, so a failed comparison says which session
# was started, stopped or replaced (R16's first try: "differ", and the container had to be found by hand).
sessions_changed() {
	local after=${2-}
	if [ -z "$after" ]; then after=$(mktemp) && sessions_snapshot >"$after"; fi
	awk 'NR == FNR { b[$1] = $0; next }
		{ a[$1] = 1
		  if (!($1 in b)) { print "    changed: " $1 " is new (" $4 ")"; next }
		  split(b[$1], o, " "); what = ""
		  if (o[2] != $2) what = what " container-id"
		  if (o[3] != $3) what = what " image"
		  if (o[4] != $4) what = what " status " o[4] " -> " $4
		  if (o[5] != $5) what = what " restarted"
		  if (what != "") print "    changed: " $1 what }
		END { for (k in b) if (!(k in a)) print "    changed: " k " is gone" }' "$1" "$after" | sort
	[ -n "${2-}" ] || rm -f "$after"
}
# MAIN = the claude that is a pane's own process or a direct child of it (the conversation's CLI, what a deploy
# must never touch). The CLI's process title can be its version, hence the /proc/<pid>/exe test.
main_procs() {
	local c
	for c in $(session_containers | sort); do
		docker exec "$c" bash -c '
  for pp in $(tmux list-panes -a -F "#{pane_pid}" 2>/dev/null); do
    for p in $pp $(pgrep -P "$pp"); do
      [ "$(cat /proc/$p/comm 2>/dev/null)" = claude ] || [ "$(basename -- "$(tr "\0" "\n" </proc/$p/cmdline 2>/dev/null | head -n1)")" = claude ] || readlink /proc/$p/exe 2>/dev/null | grep -q "/claude/versions/" || continue
      echo "$p:$(cut -d" " -f22 /proc/$p/stat)"
    done
  done | sort -u | tr "\n" " "' 2>/dev/null | sed "s/^/$c /"
		echo
	done | sed '/^$/d'
}
panes_snapshot() {
	local c
	for c in $(session_containers | sort); do
		echo "$c $(docker exec "$c" tmux list-panes -a -F '#{session_name}:#{pane_id}=#{pane_pid}' 2>/dev/null | tr '\n' ' ')"
	done
}
# panes_lost <before> <after> — "<container> <session:pane=pid>" of every pane of the first snapshot that the
# second lacks (gone, or another pid), space-joined; nothing when all are there. A pane that only the second
# has is NOT a loss: a person opening a terminal tab during the run adds one (R40, #428), and a deploy that
# only adds panes touched nobody's work.
panes_lost() {
	python3 -I - "$1" "$2" <<'PY'
import sys
def load(p):
    d = {}
    for line in open(p):
        f = line.split()
        if f: d[f[0]] = set(f[1:])
    return d
b, a = load(sys.argv[1]), load(sys.argv[2])
print(" ".join(f"{c}:{t}" for c in sorted(b) for t in sorted(b[c]) if t not in a.get(c, ())))
PY
}
# panes_added <before> <after> — how many panes only the second snapshot has (information).
panes_added() {
	python3 -I - "$1" "$2" <<'PY'
import sys
def load(p):
    d = {}
    for line in open(p):
        f = line.split()
        if f: d[f[0]] = set(f[1:])
    return d
b, a = load(sys.argv[1]), load(sys.argv[2])
print(sum(len(a[c] - b.get(c, set())) for c in a))
PY
}
# ── The Manager gate's two reads (Etapa 8B) ──────────────────────────────────
# MANAGER_SCHEMA — the migration that brought the Manager. An image whose migrations end below it predates 8B:
# to that code a Manager is one more agent (docs/DEPLOYMENT.md → "Rolling back a release with the Manager").
# shellcheck disable=SC2034 # read by bin/rollback.sh
MANAGER_SCHEMA=60
# manager_gate_reads <dir> — writes <dir>/managers.tsv (one `<name><TAB><session status>` per Manager, then
# `end<TAB><count>`) and <dir>/running.txt (the count of the Managers' `running` messages): the two files
# manager_rollback_gate (ops/lib/checks.sh) reads. Inside the app container, with Node's own read-only
# connection (db_node: the file itself when the backend is down) — the queries of that section of DEPLOYMENT.md,
# literal. Its status says nothing on purpose: a read that failed leaves a file without its `end` line, or without
# its one number, and the gate refuses those.
manager_gate_reads() {
	# shellcheck disable=SC2016 # JavaScript, not shell: its ${…} are template literals
	db_node '
const d = new (require("node:sqlite").DatabaseSync)(process.env.DB_PATH, { readOnly: true });
d.exec("PRAGMA busy_timeout=5000");
const r = d.prepare("SELECT a.name, s.status FROM acp_agents a JOIN sessions s ON s.session_id = a.session_id WHERE a.profile = ? ORDER BY a.name").all("manager");
for (const x of r) console.log(`${x.name}\t${x.status}`);
console.log(`end\t${r.length}`);' >"$1/managers.tsv"
	db_node '
const d = new (require("node:sqlite").DatabaseSync)(process.env.DB_PATH, { readOnly: true });
d.exec("PRAGMA busy_timeout=5000");
console.log(d.prepare("SELECT COUNT(*) AS n FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.to_id WHERE a.profile = ? AND m.state = ?").all("manager", "running")[0].n);' >"$1/running.txt"
	return 0
}

# ── ACP runners, per slot ────────────────────────────────────────────────────
# An agent's container runs one restart loop per slot it may use (slot 1 always; slot k only with
# max_concurrency >= k), each with its own lock and runner process:
#   loop    sh -c while true; do node --no-warnings /opt/st-acp/st/runner.mjs [<k>] >> …; done st-acp-runner-loop[-<k>]
#   runner  node --no-warnings /opt/st-acp/st/runner.mjs [<k>]
# The patterns are anchored on the whole command line: the `flock` parent of a loop and the adapter / claude
# children of a runner never match. A line per PROCESS, not per slot: two loops of one slot are two lines, and a
# comparison with what is expected then fails, as it must.
# acp_runners_snapshot — "<container> slot <k>" per restart loop.
acp_runners_snapshot() { _acp_procs slot '^sh -c while true; do node --no-warnings /opt/st-acp/st/runner\.mjs( [0-9]+)? >> .*; done st-acp-runner-loop(-[0-9]+)?$' 's/.* st-acp-runner-loop(-([0-9]+))?$/\2/p'; }
# acp_runner_procs — "<container> runner <k>" per runner process.
acp_runner_procs() { _acp_procs runner '^node --no-warnings /opt/st-acp/st/runner\.mjs( [0-9]+)?$' 's/.*runner\.mjs( ([0-9]+))?$/\2/p'; }
_acp_procs() { # $1 = word, $2 = pgrep -f pattern, $3 = sed -nE script that prints the slot ('' = slot 1)
	local c
	session_containers | while read -r c; do
		docker exec "$c" pgrep -af -- "$2" 2>/dev/null | sed -nE "$3" | sed -e 's/^$/1/' -e "s/^/$c $1 /"
	done | sort
}
# runner_package_sums host <dir> <image> | image <image> — sha256 of what the backend installs as the runner,
# one "<sha256>  <path>" per line in path order. The list of names comes from the IMAGE on both sides
# (runner_package_names): bin/st, package.json, every first-level *.mjs except test-agent.mjs (a separate
# runtime) and the skills tree — so a module a release adds (header.mjs in R42) is compared without a change
# here, and a file only the host has (the newer release's module, left behind by a rollback) does not count.
# "ERR <side>" when the image cannot be read or a listed file is missing on that side, so the two sides of the
# comparison can never both be empty.
# shellcheck disable=SC2016 # scripts for sh -c: $1 and $f are their own
_RP_NAMES='cd "$1" || exit 1; for f in runner.mjs bin/st package.json; do [ -f "$f" ] || exit 1; done; [ -d skills ] || exit 1; { printf "%s\n" bin/st package.json; find . -maxdepth 1 -type f -name "*.mjs" ! -name test-agent.mjs | sed "s|^\./||"; find skills -type f; } | LC_ALL=C sort'
# shellcheck disable=SC2016
_RP_SUMS='cd "$1" || exit 1; while IFS= read -r f; do [ -f "$f" ] || exit 1; sha256sum -- "$f" || exit 1; done'
runner_package_names() { # <image>
	docker run --rm --pull never --network none --entrypoint sh "$1" -c "$_RP_NAMES" sh /acp-runtime 2>/dev/null </dev/null
}
runner_package_sums() {
	local names out="" image
	case $1 in host) image=${3:-} ;; image) image=${2:-} ;; *) image="" ;; esac
	names=$([ -n "$image" ] && runner_package_names "$image") || names=""
	if [ -n "$names" ]; then
		case $1 in
		host) out=$(sh -c "$_RP_SUMS" sh "$2" <<<"$names" 2>/dev/null) || out="" ;;
		image) out=$(docker run --rm -i --pull never --network none --entrypoint sh "$image" -c "$_RP_SUMS" sh /acp-runtime <<<"$names" 2>/dev/null) || out="" ;;
		esac
	fi
	if [ -n "$out" ] && [ "$(wc -l <<<"$out")" = "$(wc -l <<<"$names")" ]; then printf '%s\n' "$out"; else echo "ERR $1"; fi
}
# acp_slots_check <file with acp_runners_snapshot's lines> [<id>] — the loops and the runner processes against the
# database (acp_slots_expected), with chk: slot 1 for every agent, slot k only where max_concurrency >= k, and
# nothing more (an agent capped at 1 must have no second loop and no `runner.mjs <k>` process). 01 runs it before
# anything is written and 05 after the deploy, so the two can never compare different things. With an <id>, the
# two checks are <id>.loops and <id>.runners (05, #1442).
acp_slots_check() {
	local got="" want _
	chk "ACP runner loops: exactly one per slot each agent may use" "$(tr '\n' ';' <"$1")" "$(acp_slots_expected slot | tr '\n' ';')" "${2:+$2.loops}"
	# A runner restarts itself into the new runner file while idle (its loop sleeps 3 s in between): a slot may be
	# without its process for a moment, so this one waits, with a limit, for the exact set.
	want=$(acp_slots_expected runner | tr '\n' ';')
	for _ in $(seq 1 "${ACP_RUNNERS_TRIES:-15}"); do
		got=$(acp_runner_procs | tr '\n' ';')
		[ "$got" = "$want" ] && break
		sleep 2
	done
	chk "ACP runners: one process alive per expected slot, none more" "$got" "$want" "${2:+$2.runners}"
}
# acp_slots_expected <word> — the lines the two above must give, from the database: every RUNNING session that is an agent's,
# slots 1..max_concurrency. "ERR …" when the query fails, so it never equals a snapshot.
acp_slots_expected() {
	acp_slots_lines "$1" "$(q "SELECT a.session_id, a.max_concurrency FROM acp_agents a JOIN sessions s ON s.session_id = a.session_id WHERE s.status = 'running'")"
}
# acp_slots_lines <word> <rows JSON> — pure: the container name is st-<first 12 characters of the session id>.
acp_slots_lines() {
	python3 -I -c '
import json, sys
try:
    rows = json.loads(sys.argv[2]); out = []
    for r in rows:
        n = r["max_concurrency"]
        if not isinstance(n, int) or isinstance(n, bool) or n < 1: raise ValueError(n)
        out += ["st-%s %s %d" % (r["session_id"][:12], sys.argv[1], k) for k in range(1, n + 1)]
    for l in sorted(out): print(l)
except Exception as e:
    print("ERR " + (repr(e) if sys.argv[2].startswith("[") else sys.argv[2][:80].removeprefix("ERR ")))' "$1" "$2"
}
# envsnap <container> <image> — the container's FULL Config.Env as KEY=sha256(value), never the values; lines
# inherited verbatim from the image's own Config.Env are dropped. Empty output = a failed inspect.
envsnap() {
	python3 -I -c '
import hashlib, json, subprocess, sys
def env(*a): return json.loads(subprocess.run(["docker", *a, "--format", "{{json .Config.Env}}"], capture_output=True, check=True, text=True).stdout) or []
img = set(env("image", "inspect", sys.argv[2]))
for e in sorted(env("inspect", sys.argv[1])):
    if e in img: continue
    k, _, v = e.partition("=")
    print(k + "=" + hashlib.sha256(v.encode()).hexdigest())
' "$1" "$2" 2>/dev/null
}
# compose_env_snapshot — the app service environment as compose resolves it now, KEY=sha256(value).
compose_env_snapshot() { _compose_env; }
# compose_env_snapshot_of <compose file> — the same for another compose file (01: the TARGET's), resolved
# against the deployed checkout's directory and .env: what the target's compose will see after 04's checkout.
# --project-directory: otherwise compose takes the FILE's directory, and its .env, as the project's.
compose_env_snapshot_of() { _compose_env -f "$1" --project-directory "$ST"; }
_compose_env() {
	dc "$@" config --format json 2>/dev/null | python3 -I -c '
import hashlib, json, sys
e = json.load(sys.stdin)["services"][sys.argv[1]].get("environment") or {}
for k in sorted(e): print(k + "=" + hashlib.sha256(("" if e[k] is None else str(e[k])).encode()).hexdigest())
' "${H[APP_SERVICE]}"
}
# ── Declared build/config changes (release.conf BUILD_FILE_CHANGED, COMPOSE_ENV_REMOVED/ADDED) ──────────
# The files that decide how the app image is built and configured. A release that changes any of them must
# declare exactly which (BUILD_FILE_CHANGED); an undeclared change, or a declared one that does not happen,
# stops the run before anything moves.
BUILD_FILES=(docker-compose.yml .env.example Dockerfile .dockerignore backend/Dockerfile)

# build_files_check <git command...> — compares the BUILD_FILES that differ between FROM and TARGET (asked of
# the given git, e.g. `g` or `git -C <bare repo>`) with the release's BUILD_FILE_CHANGED. Prints the outcome;
# returns 1 on any difference or git error.
build_files_check() {
	local got want
	got=$("$@" diff --name-only "$FROM" "$TARGET" -- "${BUILD_FILES[@]}") || { echo "  FAIL: git diff of the build files failed"; return 1; }
	got=$(LC_ALL=C sort <<<"$got" | sed '/^$/d' | tr '\n' ' ')
	want=$(lst R BUILD_FILE_CHANGED | LC_ALL=C sort | tr '\n' ' ')
	if [ "$got" != "$want" ]; then
		echo "  FAIL: build/config files changed between FROM and TARGET: [${got% }]; the release declares BUILD_FILE_CHANGED: [${want% }]"
		return 1
	fi
	echo "  ok: build/config files changed between FROM and TARGET = the declared ones: [${got% }]"
}

# env_delta_check <label> <before file> <after file> [<id>] — two KEY=sha256 snapshots differ EXACTLY by the
# release's COMPOSE_ENV_REMOVED (in before, gone after) and COMPOSE_ENV_ADDED (absent before, present after); every
# other key in both with the same hash. One chk line (with the <id>, if given) that names every problem; returns 1
# if any. Through chk so that 05 counts it and can give it an id (#1442): its own FAIL lines plus the caller's
# `|| FAIL=1` were reports chk never saw.
env_delta_check() {
	local out
	if out=$(python3 -I - "$2" "$3" "$(lst R COMPOSE_ENV_REMOVED | tr '\n' ' ')" "$(lst R COMPOSE_ENV_ADDED | tr '\n' ' ')" <<'PY'
import sys
bf, af, removed, added = sys.argv[1:5]
def snap(p):
    d = {}
    for l in open(p, encoding="ascii"):
        l = l.rstrip("\n")
        if not l: continue
        k, sep, v = l.partition("=")
        if not sep or k in d: print(f"malformed or duplicated line in {p}"); sys.exit(1)
        d[k] = v
    return d
b, a = snap(bf), snap(af)
if not b or not a: print("an empty snapshot (the comparison would be vacuous)"); sys.exit(1)
rem, add = set(removed.split()), set(added.split())
bad = []
for k in sorted(rem):
    if k not in b: bad.append(f"{k} declared removed but not there before")
    if k in a: bad.append(f"{k} declared removed but still there")
for k in sorted(add):
    if k in b: bad.append(f"{k} declared added but already there before")
    if k not in a: bad.append(f"{k} declared added but missing")
for k in sorted((set(b) | set(a)) - rem - add):
    if k not in a: bad.append(f"{k} disappeared (not declared)")
    elif k not in b: bad.append(f"{k} appeared (not declared)")
    elif a[k] != b[k]: bad.append(f"{k} changed value")
if bad: print("; ".join(bad)); sys.exit(1)
d = f" (removed {len(rem)}, added {len(add)} as declared)" if rem or add else ""
print(f"{len(a)} keys, identical to before{d}")
PY
	); then
		chk "$1" "$out" "$out" "${4:-}"
		return 0
	fi
	chk "$1" "${out:-the comparison did not run}" "only the declared keys differ" "${4:-}"
	return 1
}

# schema_snapshot — every object of the schema, one per line: type, name, sql hashed, table it belongs to.
# Identical before/after unless a migration.
schema_snapshot() {
	q "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name" |
		python3 -I -c 'import hashlib,json,sys; r=json.load(sys.stdin); [print(x["type"], x["name"], hashlib.sha256((x["sql"] or "").encode()).hexdigest()[:16], x["tbl_name"]) for x in r]'
}

# ── A migration that DROPS (#429) ────────────────────────────────────────────
# A release whose migration deletes tables or columns says so, one MIGRATION_DROPS line each (`table` or
# `table.column`). 02 requires that list to be exactly what the target's pending migrations declare (`drops` in
# dist/db.js), so data is never lost by a release that did not announce it; 05 requires exactly those to be
# gone and every other object of the preflight to be still there.
drops_tables() { lst R MIGRATION_DROPS | grep -vF . || true; }
drops_columns() { lst R MIGRATION_DROPS | grep -F . || true; }
# rollback_data_text <release> [<backup dir>] — the Schema and Database paragraphs of ROLLBACK.md. Only a
# migration that DROPS (MIGRATION_DROPS) makes the backup the way back: after an additive one the old image runs
# on the new schema (each release's operations request checks it), and restoring the pre-deploy backup would
# only lose everything written since the deploy (#1393).
rollback_data_text() {
	local bk=${2:-the pre-deploy backup}
	if [ "${R[MIGRATION]}" = none ]; then
		echo "Schema: R$1 has no migration (ledger stays v${R[LEDGER_VERSION]}): the old image runs on the same schema."
		echo "Database: the image tag does not touch it, and there is nothing to restore: do NOT restore the backup."
	elif [ -z "$(lst R MIGRATION_DROPS)" ]; then
		echo "Schema: R$1 MIGRATES v${R[LEDGER_VERSION]} -> v${R[MIGRATION]}, additively (no MIGRATION_DROPS). Migrations only go forward:
  this rollback brings back the OLD CODE on the NEW schema, and the old image runs on v${R[MIGRATION]} (the release's
  operations request checks it)."
		echo "Database: the image tag does not touch it (the SQLite file under DB_DIR stays as the new build left it).
  Do NOT restore the pre-deploy backup: nothing was deleted, and restoring would lose everything written since the
  deploy. Restoring is only for a migration that deletes or transforms data, and only by the owner's decision."
	else
		echo "Schema: R$1 MIGRATES v${R[LEDGER_VERSION]} -> v${R[MIGRATION]}. Migrations only go forward: this rollback brings back the OLD CODE on the
NEW schema. Do it only if the release's notes say the old code works on v${R[MIGRATION]}. Getting the old DATA back
means restoring $bk (npm run restore -- <dir> --force):
destructive, loses everything written since — owner decision only. Once the release has closed (06 OK) that
directory is only on the NAS, under ./${H[NAS_MANUAL_DIR]}/ with the same name: download it first and check it
against its .INVENTORY.sha256.
This migration DELETES data ($(lst R MIGRATION_DROPS | tr '\n' ' ')): nothing of it exists after the deploy except in that backup."
		echo "Database: the image tag does not touch it (the SQLite file under DB_DIR stays as the new build left it). If this
  release applied migrations, going back to P's image ALSO needs the pre-deploy backup restored with
  \`npm run restore\` and the backend stopped (destructive: owner decision only)."
	fi
}
# image_declared_drops <image> <ledger-version> [<highest migration expected>] — what the image's migrations ABOVE
# that version declare they drop, one `table` / `table.column` per line, sorted. Nothing, with status 0, for an
# image whose migrations declare none; status 1 (reason on stderr) whenever the list could not be READ, or the
# image's highest migration is not the expected one. Callers must check the status: an unreadable list is not an
# empty one.
image_declared_drops() {
	local out
	# The answer ends with a sentinel line: an empty list is only believed when node itself said "nothing more"
	# (a node that died, an image without /app/dist/db.js or an export that changed name all end here with rc 1,
	# never as "the release drops nothing"). The reason goes to stderr.
	out=$(docker run --rm --pull never --network none -e NODE_ENV=production -e LOG_LEVEL=warn -e LV="$2" -e WANT="${3-}" --entrypoint node "$1" --disable-warning=ExperimentalWarning -e '
const die = (m) => { console.error("drops: " + m); process.exit(1); };
let m;
try { m = require("/app/dist/db.js").MIGRATIONS; } catch (e) { die("cannot load /app/dist/db.js (" + e.message + ")"); }
if (!Array.isArray(m) || !m.length) die("/app/dist/db.js exports no MIGRATIONS list");
const lv = Number(process.env.LV);
if (!Number.isInteger(lv) || lv < 0) die("bad ledger version");
const ident = /^[a-z_][a-z0-9_]{0,63}$/;
const names = (v, what) => { if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !ident.test(x))) die(what + " is not a list of names"); return v; };
const out = new Set();
let max = 0;
for (const x of m) {
	if (!x || !Number.isInteger(x.version) || x.version < 1) die("a migration has no integer version");
	if (x.version > max) max = x.version;
	if (x.version <= lv || x.drops === undefined) continue;
	const d = x.drops;
	if (d === null || typeof d !== "object" || Array.isArray(d)) die("migration " + x.version + ": drops is not an object");
	for (const k of Object.keys(d)) if (k !== "tables" && k !== "columns") die("migration " + x.version + ": unknown key drops." + k);
	if (d.tables !== undefined) for (const t of names(d.tables, "drops.tables of migration " + x.version)) out.add(t);
	if (d.columns !== undefined) {
		if (d.columns === null || typeof d.columns !== "object" || Array.isArray(d.columns)) die("migration " + x.version + ": drops.columns is not an object");
		for (const [t, cs] of Object.entries(d.columns)) {
			if (!ident.test(t)) die("migration " + x.version + ": bad table name in drops.columns");
			for (const c of names(cs, "drops.columns." + t + " of migration " + x.version)) out.add(t + "." + c);
		}
	}
}
if (max < lv) die("the image ends at migration " + max + ", below the ledger (" + lv + ")");
if (process.env.WANT && max !== Number(process.env.WANT)) die("the image ends at migration " + max + ", the release expects " + process.env.WANT);
for (const d of out) console.log(d);
console.log("#end " + max);' </dev/null) || return 1
	[[ ${out##*$'\n'} =~ ^'#end '[0-9]+$ ]] || {
		echo "drops: the answer does not end with its sentinel" >&2
		return 1
	}
	sed '$d' <<<"$out" | LC_ALL=C sort
}
# schema_missing <before> <after> <dropped tables, one per line> — "type:name" of every object of the first
# snapshot that the second lacks and that does not belong to a declared dropped table; nothing when none.
schema_missing() {
	python3 -I - "$1" "$2" "$3" <<'PY'
import sys
def load(p): return [l.split() for l in open(p) if l.strip()]
dropped = set(sys.argv[3].split())
after = {(f[0], f[1]) for f in load(sys.argv[2])}
# 4th field = the object's table; a snapshot line without it (never written by this kit) counts by its own name.
print(" ".join(f"{f[0]}:{f[1]}" for f in load(sys.argv[1]) if (f[0], f[1]) not in after and (f[3] if len(f) > 3 else f[1]) not in dropped))
PY
}
# schema_changed <before> <after> — "<type>:<name>(new)" for every object only the second snapshot has and
# "<type>:<name>(sql)" for every object whose sql hash differs, space-joined; nothing when there is none.
schema_changed() {
	python3 -I - "$1" "$2" <<'PY'
import sys
def load(p): return {(f[0], f[1]): f[2] for f in (l.split() for l in open(p) if l.strip())}
b, a = load(sys.argv[1]), load(sys.argv[2])
print(" ".join(f"{k[0]}:{k[1]}({'new' if k not in b else 'sql'})" for k in sorted(a) if b.get(k) != a[k]))
PY
}
# has_column <table> <column> — 0 iff the live schema has it.
has_column() { [ "$(q 'SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = ?' "$1" "$2")" = '[{"n":1}]' ]; }
# drops_left — every declared drop that is still in the live schema, space-joined; nothing when all are gone.
drops_left() {
	local d
	while IFS= read -r d; do
		[ -n "$d" ] || continue
		[ "$(q "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?" "$d")" = '[{"n":0}]' ] || printf '%s ' "$d"
	done < <(drops_tables)
	while IFS= read -r d; do
		[ -n "$d" ] || continue
		[ "$(q 'SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = ?' "${d%%.*}" "${d#*.}")" = '[{"n":0}]' ] || printf '%s ' "$d"
	done < <(drops_columns)
}
# fence_snapshot — sessions count and the sum of recreate_fence ("no recreation in a deploy"). The column is
# retired data that a migration may drop (v51): without it the sum reads 0, and 05 compares the count.
fence_snapshot() {
	if has_column sessions recreate_fence; then
		q 'SELECT COUNT(*) AS n, COALESCE(SUM(recreate_fence),0) AS s FROM sessions'
	else
		q 'SELECT COUNT(*) AS n, 0 AS s FROM sessions'
	fi
}
# running_execs — "<container> <cmd>" of every RUNNING exec on a session container that is not a terminal attach
# or an ACP runner loop (those are permanent and expected).
# Fails (returns 1) if ANY probe fails — listing, inspect, an exec query or its parse — so the gate can never
# read a failed probe as "nothing running". An exec Docker no longer knows (404: it ended and was collected
# between the inspect and the query) is not running and not an error.
running_execs() {
	local c e cs ids body code rc=0
	cs=$(session_containers) || return 1
	for c in $cs; do
		ids=$(docker inspect "$c" --format '{{range .ExecIDs}}{{.}} {{end}}') || {
			rc=1
			continue
		}
		for e in $ids; do
			body=$(curl -s -w '\n%{http_code}' --unix-socket /var/run/docker.sock "http://x/exec/$e/json") || {
				rc=1
				continue
			}
			code=${body##*$'\n'}
			body=${body%$'\n'*}
			[ "$code" = 404 ] && continue
			[ "$code" = 200 ] || {
				rc=1
				continue
			}
			python3 -I -c '
import json, sys
d = json.loads(sys.argv[2]); c = " ".join([d["ProcessConfig"]["entrypoint"]] + d["ProcessConfig"]["arguments"])
if d.get("Running") and not any(k in c for k in ("tmux-attach", "tmux new-session", "tmux attach", "st-tmux", "TMUX_ATTACH", "st-acp-runner")):
    print(sys.argv[1], c[:110])' "$c" "$body" || rc=1
		done
	done
	return $rc
}

# ── Operations gate ──────────────────────────────────────────────────────────
# ops_gate [message-id…] — is anything in flight that a backend restart would cut or race?
#   recreation  any recreate-attempt.json not `resolved` (or unreadable)
#   backup      a backup process running, or now inside NIGHTLY_WINDOW_UTC
#   bootstrap   a session container younger than RECENT_SESSION_MINUTES, or a running session of that age whose
#               bootstrap has not finished (session_configs.bootstrapped_at NULL)
#   exec        a running exec on a session container other than a terminal attach / ACP runner loop
#   acp         a message pending / running / uncertain addressed to an EXISTING agent, except the ids given
#               (the operator's own message, when the operator is an agent). Messages to deleted agents are
#               reported, never waited for: no runner will ever take them. An `uncertain` message the person
#               REVIEWED (reviewed_at set) is reported and not waited for either: no runner takes an
#               `uncertain` (only the owner's requeue moves it), so a restart can neither cut nor run it, and
#               the review is the person closing the interruption. An unreviewed one still blocks.
#               With KIT_PENDING_HELD=1 (04 ordered the claim pause and the backend confirmed it; 01, which only
#               warns, because 04 will) a `pending` message is listed and not waited for either: under the pause
#               no runner takes it, so the restart cannot cut it, and the new backend (which starts without the
#               pause) takes it. What blocks is what RUNS: `running`, and an unreviewed `uncertain`.
# Returns 0 clear, 3 busy (each reason printed), 1 could not decide (a probe failed: fail closed).
ops_gate() {
	local busy=0 f st rows out list
	local -a excl=("$@")
	# Recreation records: the control tree must be readable and the search must succeed — a find that fails
	# (unreadable dir, I/O error) is "could not decide", never "no recreation".
	if [ ! -d "$WR/.st-control" ] || [ ! -r "$WR/.st-control" ] || [ ! -x "$WR/.st-control" ]; then
		echo "  undecided: $WR/.st-control is not a readable directory"
		return 1
	fi
	list=$(mktemp) || return 1
	if ! find "$WR/.st-control" -name recreate-attempt.json -print0 >"$list"; then
		rm -f "$list"
		echo "  undecided: the search for recreation records failed"
		return 1
	fi
	while IFS= read -r -d '' f; do
		st=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("state"))' "$f" 2>/dev/null) || st=unreadable
		[ "$st" = resolved ] || {
			echo "  busy: recreation ${f#"$WR"/.st-control/} state=$st"
			busy=1
		}
	done <"$list"
	rm -f "$list"
	# The backend's own backup CLI, plus the host's backup scripts (host.conf BACKUP_SCRIPT), dots literal.
	local bpat='dist/backup\.js backup' bs
	while read -r bs; do [ -n "$bs" ] && bpat="${bs//./\\.}|$bpat"; done < <(lst H BACKUP_SCRIPT)
	if pgrep -f "$bpat" >/dev/null; then
		echo "  busy: a backup is running"
		busy=1
	fi
	local now w
	now=$(date -u +%H%M)
	w=${H[NIGHTLY_WINDOW_UTC]}
	if [[ ! $now < ${w:0:4} && ! $now > ${w:5:4} ]]; then
		echo "  busy: inside the nightly backup window ${w} UTC"
		busy=1
	fi
	out=$(docker ps -a --filter name=^/st- --format '{{.Names}} {{.CreatedAt}}' | session_lines | python3 -I -c '
import sys, datetime
lim = int(sys.argv[1]) * 60; n = datetime.datetime.now(datetime.timezone.utc)
for l in sys.stdin:
    p = l.split(); t = datetime.datetime.strptime(" ".join(p[1:3]), "%Y-%m-%d %H:%M:%S")
    tz = p[3]; t = t.replace(tzinfo=datetime.timezone(datetime.timedelta(hours=int(tz[:3]), minutes=int(tz[0] + tz[3:]))))
    if (n - t).total_seconds() < lim: print(p[0])' "${H[RECENT_SESSION_MINUTES]}") || return 1
	[ -z "$out" ] || {
		echo "  busy: session container(s) created < ${H[RECENT_SESSION_MINUTES]} min ago: $(echo "$out" | tr '\n' ' ')"
		busy=1
	}
	rows=$(q "SELECT s.session_id FROM sessions s JOIN session_configs c ON c.session_id = s.session_id WHERE c.bootstrapped_at IS NULL AND s.status = 'running' AND s.created_at > datetime('now', ?)" "-${H[RECENT_SESSION_MINUTES]} minutes")
	[[ $rows == \[* ]] || return 1
	[ "$rows" = "[]" ] || {
		echo "  busy: bootstrap not finished: $rows"
		busy=1
	}
	out=$(running_execs) || {
		echo "  undecided: a Docker exec probe failed"
		return 1
	}
	[ -z "$out" ] || {
		while IFS= read -r f; do echo "  busy: exec $f"; done <<<"$out"
		busy=1
	}
	rows=$(q "SELECT m.id, a.name, m.state, (m.reviewed_at IS NOT NULL) AS reviewed FROM agent_messages m JOIN acp_agents a ON a.name = m.to_id AND a.owner_user_id = m.owner_user_id WHERE m.state IN ('pending','running','uncertain') ORDER BY m.id")
	[[ $rows == \[* ]] || return 1
	# With the backend down (KIT_DB=stopped: bin/rollback.sh) no open message can move: no runner takes one or
	# finishes one against a backend that does not answer, so waiting for them is waiting forever. They are listed,
	# never waited for, as for deleted agents; everything else of this gate still holds.
	out=$(KIT_DB_DOWN=$([ "$KIT_DB" = stopped ] && echo 1) KIT_PENDING_HELD=${KIT_PENDING_HELD-} python3 -I -c '
import json, os, sys
excl = set(int(x) for x in sys.argv[2:])
down = os.environ.get("KIT_DB_DOWN") == "1"
held = os.environ.get("KIT_PENDING_HELD") == "1"
passed = 0
for r in json.loads(sys.argv[1]):
    if r["state"] == "uncertain" and r.get("reviewed") and r["id"] not in excl:
        passed += 1
        continue
    tag = ("excluded (operator)" if r["id"] in excl else "info (not waited for: the backend is down)" if down
           else "info (not waited for: held by the claim pause)" if held and r["state"] == "pending" else "busy")
    print("  %s: acp message #%s to @%s %s" % (tag, r["id"], r["name"], r["state"]))
print("  info: uncertain messages already reviewed by the person (not waited for): %d" % passed)' "$rows" "${excl[@]}") || return 1
	[ -z "$out" ] || echo "$out"
	grep -q '^  busy: acp' <<<"$out" && busy=1
	rows=$(q "SELECT COUNT(*) AS n FROM agent_messages m LEFT JOIN acp_agents a ON a.name = m.to_id AND a.owner_user_id = m.owner_user_id WHERE a.agent_id IS NULL AND m.state IN ('pending','running','uncertain')")
	[[ $rows == \[* ]] && echo "  info: open messages addressed to deleted agents (not waited for): $(python3 -I -c 'import json,sys; print(json.loads(sys.argv[1])[0]["n"])' "$rows")"
	[ $busy = 0 ] && echo "  ok: no incompatible operation in flight"
	[ $busy = 0 ] || return 3
	return 0
}

# ── The claim pause (#513) ──────────────────────────────────────────────────
# The backend's own pause for a deploy (backend/src/acp/claimPause.ts): while it holds, no claim of any agent takes
# a message; what runs ends; what waits stays pending. It lapses 30 min after the last order, and a backend that
# starts clears it. Ordered with a fixed `docker exec` into the app (no network, no cookie), one line back.
# claims_pause — orders (or renews) it; KIT_PENDING_HELD=1 only when the backend answers that it holds, otherwise 0:
# a backend that cannot pause has its pending messages waited for, as before.
KIT_PENDING_HELD=0
claims_pause() {
	local out
	out=$(docker exec "$(app_id)" node dist/claimPauseCli.js pause 2>/dev/null) || out=''
	if [[ $out =~ ^CLAIM_PAUSE=on\ until=[0-9TZ:.-]+\ by=kit$ ]]; then
		KIT_PENDING_HELD=1
		echo "  claim pause: on (${out#*until=}): pending messages wait for the new backend"
	else
		KIT_PENDING_HELD=0
		echo "  claim pause: the backend did not confirm it: pending messages are waited for"
	fi
}
# claims_resume — lifts it (a 04 that stops before the restart). Best effort: unlifted, it lapses by itself.
claims_resume() {
	[ "$KIT_PENDING_HELD" = 1 ] || return 0
	docker exec "$(app_id)" node dist/claimPauseCli.js resume >/dev/null 2>&1 && echo "  claim pause: lifted" ||
		echo "  claim pause: could not lift it (it lapses by itself within 30 min)"
	KIT_PENDING_HELD=0
}
# ops_gate_drained [ids…] — ops_gate; under the pause, a busy answer is asked again every 10 s, renewing the pause,
# for up to CLAIM_DRAIN_SECONDS (host.conf, ≤ 1500: under the pause's 30 min): the running messages end on their
# own and nothing new starts. Same codes as ops_gate; an undecided probe is never retried.
ops_gate_drained() {
	local rc=0 waited=0 max=${H[CLAIM_DRAIN_SECONDS]-0}
	[ "$max" -le 1500 ] || max=1500
	while :; do
		rc=0
		ops_gate "$@" || rc=$?
		[ "$rc" = 3 ] && [ "$KIT_PENDING_HELD" = 1 ] && [ "$waited" -lt "$max" ] || return "$rc"
		echo "  waiting for the running messages under the claim pause (${waited}s of ${max}s)"
		sleep 10
		waited=$((waited + 10))
		claims_pause >/dev/null
	done
}

# gate_or_exit [ids…] — ops_gate (drained under the claim pause), then exit 3 (busy) or 1 (undecidable) unless clear.
gate_or_exit() {
	local rc=0
	ops_gate_drained "$@" || rc=$?
	case $rc in
	0) return 0 ;;
	3) busy "an incompatible operation is in flight (see above): nothing was changed; retry later" ;;
	*) stop "the operations gate could not decide (a probe failed)" ;;
	esac
}

# parse_exclude <args…> — the steps that gate accept `--exclude-message <id>` (repeatable); sets EXCLUDE=().
EXCLUDE=()
parse_exclude() {
	while [ $# -gt 0 ]; do
		case $1 in
		--exclude-message)
			if [ $# -lt 2 ] || ! conf_check_value uint "$2"; then usage "--exclude-message <message id>"; fi
			EXCLUDE+=("$2")
			shift 2
			;;
		*) usage "unknown argument [$1]" ;;
		esac
	done
}

# ── Image markers (literal) ──────────────────────────────────────────────────
# markers_check <image> — BACKEND_FILE (exists), BACKEND_ABSENT (does not), BACKEND_TEXT (path contains the
# literal: grep -F). One throwaway container, no network; the list goes in on stdin as TAB-separated fields
# (validated values contain no control characters, so a TAB cannot occur inside one).
markers_check() {
	local x
	{
		while IFS= read -r x; do [ -n "$x" ] && printf 'F\t%s\n' "$x"; done < <(lst R BACKEND_FILE)
		while IFS= read -r x; do [ -n "$x" ] && printf 'A\t%s\n' "$x"; done < <(lst R BACKEND_ABSENT)
		while IFS= read -r x; do [ -n "$x" ] && printf 'T\t%s\t%s\n' "${x%%|*}" "${x#*|}"; done < <(lst R BACKEND_TEXT)
	} | docker run -i --rm --network none --entrypoint sh "$1" -c '
fail=0; n=0; tab=$(printf "\t")
while IFS="$tab" read -r kind path lit; do
  n=$((n+1))
  case $kind in
    F) [ -e "$path" ] || { echo "  marker missing: $path"; fail=1; } ;;
    A) [ ! -e "$path" ] || { echo "  marker present (must be absent): $path"; fail=1; } ;;
    T) grep -qF -e "$lit" -- "$path" 2>/dev/null || { echo "  marker text not found in $path: $lit"; fail=1; } ;;
    *) echo "  bad marker line"; fail=1 ;;
  esac
done
echo "  markers checked: $n"; exit $fail'
}

# ledger_versions_in_image <image> — the migration versions the image declares, sorted, one per line. Since #1516 they
# live in dist/migrations.js (dist/db.js only re-exports them); an older image, the one a rollback or a restore test
# starts, still has them in dist/db.js. Text, not `require`: loading the backend's db layer is never needed to read it.
# shellcheck disable=SC2016 # a script for sh -c: $1 is its own
_LEDGER_SRC='cat "$1/dist/migrations.js" 2>/dev/null || cat "$1/dist/db.js"'
ledger_versions_in_image() {
	docker run --rm --network none --entrypoint sh "$1" -c "$_LEDGER_SRC" sh /app | grep -oE 'version: [0-9]+' | awk '{print $2}' | sort -n | uniq
}
expected_ledger() { if [ "${R[MIGRATION]}" = none ]; then echo "${R[LEDGER_VERSION]}"; else echo "${R[MIGRATION]}"; fi; }

# ── A copy of the database, outside production (bin/restore-test.sh, bin/lab.sh) ──
# Both restore a backup into a directory of their own and start images on it: never on the network, never with the
# Docker socket, never pulled, the copy's directories the only mounts. The one production value they read is the app
# container's SECRETS_ENCRYPTION_KEY (the restore refuses without the key that encrypted the backup), straight into
# a container's environment through a descriptor: never printed or written.
copy_key() { docker inspect "$(app_id)" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E '^SECRETS_ENCRYPTION_KEY=.'; }
# A backend refuses to start without a JWT_SECRET: a throwaway one, drawn per start and never kept.
copy_jwt() { echo "JWT_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"; }

# copy_run <image> <docker run options…> -- <command…> — one throwaway container of <image> on the copy.
copy_run() {
	local img=$1 opts=()
	shift
	while [ "$1" != -- ]; do opts+=("$1") && shift; done
	shift
	docker run --rm --pull never --network none --security-opt no-new-privileges -e NODE_ENV=production -e LOG_LEVEL=warn "${opts[@]}" "$img" "$@" </dev/null
}

# The copy as numbers, one line each, sorted: every table's rows, every schema object's sql hashed, the ledger,
# integrity_check and the foreign key violations. Never a row or a value.
# shellcheck disable=SC2016 # JavaScript, not shell: its ${…} are template literals
COPY_SNAP_JS='const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync("/db/db.sqlite", { readOnly: true });
const { createHash } = require("node:crypto");
const out = [];
for (const o of d.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE ? ORDER BY type, name").all("sqlite_%")) {
	out.push(`schema ${o.type} ${o.name} ${createHash("sha256").update(o.sql ?? "").digest("hex").slice(0, 16)}`);
	if (o.type === "table") out.push(`rows ${o.name} ${d.prepare(`SELECT COUNT(*) AS n FROM "${o.name.replaceAll("\"", "\"\"")}"`).all()[0].n}`);
}
const l = d.prepare("SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations").all()[0];
out.push(`ledger ${l.v} ${l.n}`);
out.push(`integrity ${d.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check).join(",")}`);
out.push(`fk ${d.prepare("PRAGMA foreign_key_check").all().length}`);
d.close();
console.log(out.sort().join("\n"));'
copy_snapshot() { copy_run "$1" -v "$2:/db" -- node --disable-warning=ExperimentalWarning -e "$COPY_SNAP_JS" 2>/dev/null; } # <image> <db dir>

# The copy's schema as its SQL, one JSON line per object ({"type","name","sql"}): what schema_diff shows of what the
# snapshot's hashes only say changed. The same objects as the snapshot's `schema` lines; definitions, never a row.
# The checks keep comparing the snapshot: this is read for the eye only, and a dump that fails is said, not judged.
# shellcheck disable=SC2016 # JavaScript, not shell
COPY_SCHEMA_JS='const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync("/db/db.sqlite", { readOnly: true });
for (const o of d.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE ? ORDER BY type, name").all("sqlite_%"))
	console.log(JSON.stringify({ type: o.type, name: o.name, sql: o.sql ?? "" }));
d.close();'
copy_schema() { copy_run "$1" -v "$2:/db" -- node --disable-warning=ExperimentalWarning -e "$COPY_SCHEMA_JS" 2>/dev/null; } # <image> <db dir>

# schema_diff <before.jsonl> <after.jsonl> — what changed between two copy_schema dumps: every object added and
# removed (with its SQL when it has one) and, of every object whose SQL changed, the SQL before and after. No change
# is said in words. Only prints, always answers 0: a step's verdict never depends on it. A dump that is missing,
# empty or unreadable is said as such (an empty schema is not a dump: a copy always has tables).
_SCHEMA_DIFF_PY='import json, sys
def load(p):
    try:
        objs = {}
        with open(p) as f:
            for line in f:
                o = json.loads(line)
                objs[(o["type"], o["name"])] = o["sql"]
        return objs or None
    except Exception:
        return None
def sql(s, pad):
    for line in (s or "(no SQL)").splitlines():
        print(pad + line)
a, b = load(sys.argv[1]), load(sys.argv[2])
if a is None or b is None:
    print("  schema diff: not available (the %s dump could not be read)" % ("before" if a is None else "after"))
    sys.exit(0)
added = sorted(b.keys() - a.keys())
removed = sorted(a.keys() - b.keys())
changed = sorted(k for k in a.keys() & b.keys() if a[k] != b[k])
if not (added or removed or changed):
    print("  no schema change (%d objects, the same SQL): what a release without a migration leaves" % len(a))
    sys.exit(0)
for k in added:
    print("  added %s %s" % k)
    sql(b[k], "      ")
for k in removed:
    print("  removed %s %s" % k)
    sql(a[k], "      ")
for k in changed:
    print("  changed %s %s" % k)
    print("    before:")
    sql(a[k], "      ")
    print("    after:")
    sql(b[k], "      ")
print("  schema: %d added, %d removed, %d changed" % (len(added), len(removed), len(changed)))'
schema_diff() { python3 -I -c "$_SCHEMA_DIFF_PY" "$1" "$2" 2>/dev/null || echo "  schema diff: not available (python3 failed)"; return 0; }
snap_field() { sed -n "s/^$1 //p" "$2"; } # <kind> <snapshot>: the rest of each line of that kind
# rows_lost <before> <after>: "<table> <rows>" of the first list that the second does not have exactly (at most 5).
rows_lost() { LC_ALL=C comm -23 <(LC_ALL=C sort "$1") <(LC_ALL=C sort "$2") | head -5 | tr '\n' ';'; }
# manifest_rows <backup dir>: "<table> <rows>" of its manifest, sorted.
manifest_rows() { python3 -I -c 'import json,sys; [print(k, v) for k, v in sorted(json.load(open(sys.argv[1]))["tables"].items())]' "$1/manifest.json"; }

# boot_on_copy <container> <image> <db dir> <ws dir> <log> [docker run options…] — a backend of <image> started
# detached on the copy, as a rollback starts it (its boot migrates what it knows and writes its runner files into the
# copy's workspaces), and its /health asked from inside its own container (it has no network): BOOTED=yes once it
# answers, no if it does not within 120 s or the container stops. Its run error and then its logs go to <log>. The
# container is left as it is: the caller removes it, or keeps it (a lab's backend). Answers 1 only if it did not start.
# shellcheck disable=SC2034 # BOOTED is the caller's answer
boot_on_copy() {
	local name=$1 img=$2 db=$3 ws=$4 log=$5 i
	shift 5
	BOOTED=no
	docker run -d --name "$name" "$@" --pull never --network none --security-opt no-new-privileges --env-file <(copy_key; copy_jwt) \
		-e NODE_ENV=production -e LOG_LEVEL=warn -e PORT=3001 -e DB_PATH=/db/db.sqlite -e WORKSPACE_ROOT=/ws \
		-v "$db:/db" -v "$ws:/ws" "$img" >/dev/null 2>"$log" || return 1
	for i in $(seq 1 60); do
		# shellcheck disable=SC2016 # JavaScript, not shell
		[ "$(docker exec "$name" node -e 'fetch("http://127.0.0.1:3001/health").then((r) => r.text()).then((t) => process.stdout.write(t), () => process.exit(1))' 2>/dev/null)" = '{"ok":true}' ] &&
			BOOTED=yes && break
		[ "$(docker inspect "$name" --format '{{.State.Running}}' 2>/dev/null)" = true ] || break
		[ "$i" = 60 ] || sleep 2
	done
	docker logs "$name" >>"$log" 2>&1
	return 0
}

# remove_container <name> — the container of exactly that name removed, and then looked for: answers 0 only once
# Docker lists no container of that name (one that never existed included). `docker rm -f` alone proves nothing: a
# cleanup that sent its error to /dev/null and checked nothing printed "removed" and left a previous image's
# container running on the host for hours, and the next verify failed on it. One rm, one look: `docker rm -f` answers
# once the daemon has removed it, so a container still listed after it is one that is not going away by itself. If it
# is still there, or Docker cannot be listed, it says so on stdout with Docker's own words and answers 1: the caller
# says what removes it and what that means for its step.
remove_container() {
	local name=$1 err left rc
	err=$(docker rm -f "$name" 2>&1 >/dev/null | tr '\n' ' ')
	left=$(docker ps -aq --filter "name=^/$name\$" 2>&1)
	rc=$?
	[ "$rc" = 0 ] && [ -z "$left" ] && return 0
	echo "  NOT REMOVED: container $name is still there or could not be listed (docker rm -f: ${err:-no error}; docker ps: $(tr '\n' ' ' <<<"${left:-rc=$rc}"))"
	return 1
}

# pins_summary <json> — "gate protection excepted stale-ids" from images:pins status output.
pins_summary() {
	python3 -I -c 'import json,sys; g=json.loads(sys.argv[1]); s=sorted(e.get("containerId","")[:12] for e in g["staleExceptions"]); print(g["gate"], g["protection"], sum(1 for r in g["rows"] if r["result"]=="excepted"), ",".join(s) or "none")' "$1" 2>/dev/null
}
pins_expected() { echo "${R[PINS_GATE]} ${R[PINS_PROTECTION]} ${R[PINS_EXCEPTED]} ${R[PINS_STALE]}"; }

# ── NAS ──────────────────────────────────────────────────────────────────────
# nas_host — "<user>@<host>" from NAS_DEST in the nightly's own config (host.conf NAS_CONF), the single source
# of where backups go. Only that key is read (conf_read_one: no sourcing); the form must be user@host with an
# optional ":." / ":./" (the rrsync root). Anything else: return 1.
nas_host() {
	local v
	v=$(conf_read_one "${H[NAS_CONF]}" NAS_DEST text) || return 1
	[[ $v =~ ^([a-z_][a-z0-9_.-]{0,31}@[A-Za-z0-9.-]{1,253})(:\.?/?)?$ ]] || return 1
	echo "${BASH_REMATCH[1]}"
}
# nas_ssh — the rsync -e value: the nightly's key and known_hosts (host.conf; validated absolute paths, so no
# word in it can be split or expanded into something else).
nas_ssh() {
	echo "ssh -i ${H[NAS_SSH_KEY]} -o BatchMode=yes -o UserKnownHostsFile=${H[NAS_KNOWN_HOSTS]} -o StrictHostKeyChecking=yes -o ConnectTimeout=15"
}

# offhost_reserve <base> <backup dir> — the bytes a 02b of this LOG still running has yet to write in <base>:
# what it has not downloaded of the backup yet, plus its restore of that download (du of the workspaces + 2 GiB,
# the margin its own check asks). 0 when no 02b of this LOG is running. bin/restore-test.sh adds it to its floor:
# the two run side by side (ops/README.md → Release window) and each one measures only its own need, so without
# this either could fill the disk halfway through. Running = started detached (its .out) with no .result yet:
# a unit killed without its result still counts, which only asks for more room, never less. Return 1 when a
# number cannot be measured.
offhost_reserve() {
	local base=$1 bk=$2 total got=0 d n ws
	[ -e "$LOG/02b-offhost.out" ] && [ ! -e "$LOG/02b-offhost.result" ] || {
		echo 0
		return 0
	}
	total=$(du -sb -- "$bk" 2>/dev/null | cut -f1)
	[[ $total =~ ^[0-9]+$ ]] || return 1
	# Its download, in the directory 02b-offhost.sh names (st-offhost-verify-r<REL>-<UTC>/<backup name>).
	for d in "$base/st-offhost-verify-r$REL-"*/"$(basename "$bk")"; do
		[ -d "$d" ] || continue
		n=$(du -sb -- "$d" 2>/dev/null | cut -f1)
		[[ $n =~ ^[0-9]+$ ]] || return 1
		got=$((got + n))
	done
	ws=$(du -sb --exclude=.backups --exclude=.acp-runtime -- "$WR" 2>/dev/null | cut -f1)
	[[ $ws =~ ^[0-9]+$ ]] || return 1
	[ "$got" -lt "$total" ] || got=$total
	echo $((total - got + ws + 2 * 1024 * 1024 * 1024))
}

# ── Detached execution (02b, 04) ─────────────────────────────────────────────
# detach <step> <max-seconds> <script> <args…> — run the step as a transient systemd unit that survives the
# SSH session, with its output in <LOG>/<step>.out and its result in <LOG>/<step>.result (written by the
# step's own EXIT trap; a unit killed with SIGKILL leaves none — `systemctl status <unit>` then says why).
detach() {
	local step=$1 max=$2 script=$3
	shift 3
	local unit="st-kit-r${REL}-${step}"
	# A previous BUSY changed nothing (the gate refuses before any effect; 04 puts back what it moved): the
	# step may be launched again. Its result is kept beside, never overwritten. Any other result stands.
	if [ -e "$LOG/$step.result" ]; then
		grep -qx 'RESULT=BUSY' "$LOG/$step.result" || stop "$step already ran for this LOG ($LOG/$step.result)"
		mv -- "$LOG/$step.result" "$LOG/$step.result.busy-$(date -u +%Y%m%dT%H%M%SZ)" || stop "could not keep the previous BUSY result"
		echo "  previous result was BUSY (kept as $step.result.busy-*): launching again"
	fi
	systemctl list-units --all --plain --no-legend "$unit.service" 2>/dev/null | grep -q . && stop "unit $unit already exists"
	systemd-run --unit "$unit" --collect --quiet -p RuntimeMaxSec="$max" -p UMask=0077 \
		-p StandardOutput=append:"$LOG/$step.out" -p StandardError=append:"$LOG/$step.out" \
		/bin/bash "$KIT/bin/$script" --detached-child "$@" || stop "systemd-run failed"
	echo "  started unit $unit"
	echo "  follow: tail -f $LOG/$step.out"
	echo "  result: $LOG/$step.result (RESULT=OK|FAIL|USAGE|BUSY, RC=…, LAST=…)"
}
