# st-ops-lib.sh — the st-ops dispatcher's root side (ops/st-ops/README.md). It validates, records and calls the
# deploy kit's FIXED scripts; it never builds, backs up, restarts or rolls back anything itself.
# The caller sets ST_OPS_ETC, ST_OPS_STATE, ST_OPS_LIB, ST_OPS_KIT_ETC and ST_OPS_LOG_BASE before sourcing; the
# tests point them at a temp dir. The kit's path comes from st-ops.conf (KIT_CLONE, load_conf).
# shellcheck shell=bash
# `check && check || die …` is safe here: die exits, so it never runs after a passing check.
# shellcheck disable=SC2015

# ── Output and audit ─────────────────────────────────────────────────────

ST_OPS_IDENT=unknown
ST_OPS_FP=''
ST_OPS_AGENT=''
ST_OPS_VERB=none
ST_OPS_ARGS=''
ST_OPS_CODE=''
st_ops_audit() {
	logger -t st-ops -- "ident=$ST_OPS_IDENT verb=$ST_OPS_VERB args=[$ST_OPS_ARGS] $*" 2>/dev/null || true
}

# Every refusal is one line, `ERROR <code>: <text>`, exit 2 (the EXIT trap writes the audit line).
die() {
	ST_OPS_CODE=$1
	echo "ERROR $1: $2" >&2
	exit 2
}

# ── Validation ───────────────────────────────────────────────────────────

is_sha() { [[ $1 =~ ^[0-9a-f]{40}$ ]]; }
is_request_id() { [[ $1 =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}$ ]]; }
is_msg_id() { [[ $1 =~ ^[0-9]{1,12}$ ]]; }
# An absolute path of plain names, without `.` or `..` components.
is_abs_path() { [[ $1 =~ ^(/[A-Za-z0-9._-]+)+$ && ! $1 =~ /\.\.?(/|$) ]]; }

# st-ops.conf is parsed, never sourced: only these keys, plain values.
load_conf() {
	local f="$ST_OPS_ETC/st-ops.conf" k v
	[[ -f $f ]] || die conf "missing $f"
	REPO_URL='' REQUIRED_WORKFLOW='' REQUIRED_CHECKS='' REQUEST_TTL='' APPROVAL_TTL='' WRITE_VERBS='' COMPOSE_PROJECT=''
	KIT_CLONE='' DIAG_MAX_LINES='' NIGHTLY_SCRIPT='' NIGHTLY_STATUS='' NIGHTLY_MAX_AGE=''
	while IFS='=' read -r k v; do
		[[ -z $k || $k == \#* ]] && continue
		v=${v#\"}; v=${v%\"}
		case $k in
		REPO_URL) [[ $v =~ ^https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.git$ ]] || die conf "REPO_URL"; REPO_URL=$v ;;
		REQUIRED_WORKFLOW) [[ $v =~ ^\.github/workflows/[A-Za-z0-9._-]+\.ya?ml$ ]] || die conf "REQUIRED_WORKFLOW"; REQUIRED_WORKFLOW=$v ;;
		REQUIRED_CHECKS) REQUIRED_CHECKS=$v ;;
		REQUEST_TTL) [[ $v =~ ^[0-9]{2,6}$ ]] || die conf "REQUEST_TTL"; REQUEST_TTL=$v ;;
		APPROVAL_TTL) [[ $v =~ ^[0-9]{2,6}$ ]] || die conf "APPROVAL_TTL"; APPROVAL_TTL=$v ;;
		WRITE_VERBS) [[ $v == on || $v == off ]] || die conf "WRITE_VERBS"; WRITE_VERBS=$v ;;
		COMPOSE_PROJECT) [[ $v =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || die conf "COMPOSE_PROJECT"; COMPOSE_PROJECT=$v ;;
		# The absolute path of root's clone of REPO_URL; the kit is its ops/kit. No default: it is this host's.
		KIT_CLONE) is_abs_path "$v" || die conf "KIT_CLONE"; KIT_CLONE=$v ;;
		# The read verbs' host values (optional: only the verb that needs one refuses without it).
		DIAG_MAX_LINES) [[ $v =~ ^[1-9][0-9]{0,3}$ ]] || die conf "DIAG_MAX_LINES (1-9999)"; DIAG_MAX_LINES=$v ;;
		NIGHTLY_SCRIPT) is_abs_path "$v" || die conf "NIGHTLY_SCRIPT"; NIGHTLY_SCRIPT=$v ;;
		NIGHTLY_STATUS) is_abs_path "$v" || die conf "NIGHTLY_STATUS"; NIGHTLY_STATUS=$v ;;
		NIGHTLY_MAX_AGE) [[ $v =~ ^[0-9]{2,7}$ ]] || die conf "NIGHTLY_MAX_AGE"; NIGHTLY_MAX_AGE=$v ;;
		*) die conf "unknown key $k" ;;
		esac
	done <"$f"
	[[ -n $REPO_URL && -n $REQUIRED_WORKFLOW && -n $REQUIRED_CHECKS && -n $REQUEST_TTL && -n $APPROVAL_TTL && -n $WRITE_VERBS ]] || die conf "incomplete"
	[[ -n $KIT_CLONE ]] || die conf "missing KIT_CLONE (the absolute path of root's clone; the kit is its ops/kit)"
	# Before any `git -C` on the clone. kit-head binds the commit and the kit checks that ops/kit and ops/lib are as
	# committed, but neither looks at .git/config: whoever can write the clone can set e.g. core.fsmonitor, and the
	# `git status` the kit runs as root at the start of every step executes it — root without the owner's approval.
	# So the clone, its .git and the path down to the kit: directories, not links, ours (root: st-ops-root runs as
	# root; $EUID so the tests run unprivileged), not writable by group or others (#1267).
	local d
	for d in "$KIT_CLONE" "$KIT_CLONE/.git" "$KIT_CLONE/ops" "$KIT_CLONE/ops/kit"; do
		[[ -d $d && ! -L $d && $(stat -c %u "$d") == "$EUID" && $((0$(stat -c %a "$d") & 022)) == 0 ]] ||
			die conf "KIT_CLONE: $d must be a directory (not a link) of root, not writable by group or others"
	done
	ST_OPS_KIT=$KIT_CLONE/ops/kit
}

# identities: `<name> <SHA256:fingerprint> [<agent>] [read]` per line. A key that is not listed gets nothing, even if
# sshd let it in. <agent> is the ACP agent that identity works as: the only one whose message it may exclude. A last
# word `read` makes the identity read-only (READ_VERBS): the host says so, not the agent's instructions. `read` is
# therefore never an agent name, and anything else after the fingerprint is a refusal, never ignored.
ST_OPS_READONLY=0
resolve_ident() {
	local fp=$1 name f rest words
	[[ $fp =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] || die denied "fingerprint"
	while read -r name f rest; do
		[[ -z $name || $name == \#* ]] && continue
		if [[ $f == "$fp" && $name =~ ^[a-z0-9-]{1,32}$ ]]; then
			read -r -a words <<<"$rest"
			ST_OPS_READONLY=0
			if ((${#words[@]})) && [[ ${words[-1]} == read ]]; then
				ST_OPS_READONLY=1
				unset 'words[-1]'
			fi
			((${#words[@]} <= 1)) || die denied "bad identities line: <name> <fingerprint> [<agent>] [read]"
			[[ -z ${words[0]:-} || (${words[0]} =~ ^[a-z][a-z0-9-]{1,31}$ && ${words[0]} != read) ]] ||
				die denied "bad agent name in identities"
			ST_OPS_IDENT=$name
			ST_OPS_AGENT=${words[0]:-}
			ST_OPS_FP=$fp
			return 0
		fi
	done <"$ST_OPS_ETC/identities"
	die denied "unknown key"
}
# What a read-only identity may run: verbs that change nothing the deploy depends on. rollback-check runs the kit's
# rollback.sh --check (its gates only; it leaves its reads in the release's LOG) under the st-ops lock.
READ_VERBS=" help status release-data request-text result diag nightly-status rollback-check "

# ── Git: provenance is established by the server, from the public repo ──

# A root-owned bare mirror, fetched over anonymous HTTPS. Nothing the caller says about history is believed.
mirror() { git -C "$ST_OPS_STATE/mirror.git" "$@"; }
mirror_fetch() {
	if [[ ! -d $ST_OPS_STATE/mirror.git ]]; then
		git init -q --bare "$ST_OPS_STATE/mirror.git"
	fi
	timeout 120 git -C "$ST_OPS_STATE/mirror.git" fetch -q --no-tags "$REPO_URL" '+refs/heads/main:refs/heads/main' ||
		die fetch "could not fetch main from $REPO_URL"
}

# On main's FIRST-PARENT chain: a commit merged into main, not one that only exists on a merged branch.
# Not `grep -q`: it exits at the first match, rev-list then dies of SIGPIPE (141) and, under pipefail, a RECENT
# SHA — found early, the normal case — reads as "not on main" once the history outgrows the pipe buffer.
on_main() {
	mirror rev-list --first-parent -n 20000 refs/heads/main | grep -x "$1" >/dev/null
}

kit_head() { git -C "$ST_OPS_KIT" rev-parse HEAD 2>/dev/null; }

# ── CI: the required workflow's own push run on main, public API ─────────

# The public API allows 60 requests an hour per IP, shared by everything on the host (it stopped `propose` in R30
# and R31). The owner's read-only token, if installed, lifts that to 5000 for st-ops alone.
# Sets GH_AUTH (token|public), or answers 1 with the reason in GH_WHY and on stderr for a file that is there but not
# usable: an unusable token is never silently replaced by the public quota.
github_token_file() { echo "$ST_OPS_ETC/github-token"; }
gh_auth() {
	local f
	f=$(github_token_file)
	GH_AUTH=public GH_WHY=''
	[[ -e $f || -L $f ]] || return 0
	# Root's, not readable by anyone else: st-ops-root runs as root, so "ours" is $EUID (the tests run unprivileged).
	if [[ -L $f || ! -f $f || $(stat -c %u "$f") != "$EUID" || $((0$(stat -c %a "$f") & 077)) != 0 ]]; then
		GH_WHY="github: $f rechazado: tiene que ser un archivo de root con permisos 0600 (o 0400)"
		echo "$GH_WHY" >&2
		return 1
	fi
	# One line of token characters. Checked with grep, never read into a variable: `set -x` would print it.
	if [[ $(wc -l <"$f") -gt 1 ]] || ! grep -qxE '[A-Za-z0-9_]{20,255}' "$f"; then
		GH_WHY="github: $f rechazado: tiene que ser una sola línea con el token"
		echo "$GH_WHY" >&2
		return 1
	fi
	GH_AUTH=token
}

# GET https://api.github.com/<$1>: prints the body on 200; else the reason on stderr and 1. The token goes to curl
# as a header FILE (a process substitution): never in an argv (`ps`), a variable or a file of ours.
gh_get() {
	local out f code headers remaining reset
	gh_auth || return 1
	f=$(github_token_file)
	# The rate-limit headers are read from the response's header block (`-D -`, before the body), not from
	# `-w %header{…}` (curl >= 7.84 only): any curl tells quota from token.
	local args=(-s --max-time 30 -D - -H 'Accept: application/vnd.github+json' -w '\nst-ops-http %{http_code}')
	if [[ $GH_AUTH == token ]]; then
		out=$(curl "${args[@]}" -H @<(sed -n '1s/^/Authorization: Bearer /p' "$f") "https://api.github.com/$1") || true
	else
		out=$(curl "${args[@]}" "https://api.github.com/$1") || true
	fi
	code=$(tail -n 1 <<<"$out")
	code=${code#st-ops-http }
	[[ $code =~ ^[0-9]{3}$ ]] || code=000
	# The first header block (no -L: one response), up to its empty line; the body is what follows, minus the
	# status line -w added.
	headers=$(sed -n '1,/^\r\{0,1\}$/p' <<<"$out")
	remaining=$(grep -i '^x-ratelimit-remaining:' <<<"$headers" | head -n 1 | cut -d: -f2- | tr -d ' \r' || true)
	reset=$(grep -i '^x-ratelimit-reset:' <<<"$headers" | head -n 1 | cut -d: -f2- | tr -d ' \r' || true)
	if [[ $code == 200 ]]; then
		sed '1,/^\r\{0,1\}$/d' <<<"$out" | sed '$d'
		return 0
	fi
	# 403/429 with no requests left is the quota; any other 401/403 with a token is the token being refused
	# (expired, revoked): said as such, never retried without it.
	if [[ ($code == 403 || $code == 429) && $remaining == 0 ]]; then
		echo "github: cuota agotada ($GH_AUTH, HTTP $code)$([[ $reset =~ ^[0-9]+$ ]] && echo ", se repone $(date -u -d "@$reset" +%FT%TZ)")" >&2
	elif [[ $GH_AUTH == token && ($code == 401 || $code == 403) ]]; then
		echo "github: token rechazado (HTTP $code): vencido, revocado o sin acceso; st-ops no reintenta sin él" >&2
	elif [[ $code == 000 ]]; then
		echo "github: sin respuesta de api.github.com" >&2
	else
		echo "github: HTTP $code ($GH_AUTH)" >&2
	fi
	return 1
}

gh_api() { # $1 = path under /repos/<owner>/<repo>/
	local repo=${REPO_URL#https://github.com/}
	repo=${repo%.git}
	gh_get "repos/$repo/$1"
}
fetch_workflow_runs() { gh_api "actions/runs?head_sha=$1&event=push&branch=main&per_page=100"; }
fetch_check_runs() { gh_api "commits/$1/check-runs?per_page=100"; }

# A check-run's name — even with the github-actions app — is not identity: any workflow job with `checks: write`
# can post a "success" check-run with any name on any SHA, and the operator can push workflows. So a required
# check counts only from the check suite of REQUIRED_WORKFLOW's own run for this exact SHA, triggered by a push to
# main (the latest such run decides). Prints one line per check. Another workflow and its checks as $2 and $3 ('|'
# separated): the same rule, for that workflow's own run.
ci_green() {
	local runs checks
	runs=$(fetch_workflow_runs "$1") || {
		echo "ci: could not read workflow runs"
		return 1
	}
	checks=$(fetch_check_runs "$1") || {
		echo "ci: could not read check-runs"
		return 1
	}
	CI_SHA=$1 CI_WORKFLOW=${2:-$REQUIRED_WORKFLOW} CI_REQUIRED=${3:-$REQUIRED_CHECKS} python3 -I -c '
import json, os, sys
runs_doc, checks_doc = sys.argv[1], sys.argv[2]
sha, wf = os.environ["CI_SHA"], os.environ["CI_WORKFLOW"]
runs = [r for r in json.loads(runs_doc).get("workflow_runs", [])
        if r.get("path") == wf and r.get("event") == "push" and r.get("head_branch") == "main" and r.get("head_sha") == sha]
if not runs:
    print(f"ci: no push run of {wf} on main for {sha[:12]}"); sys.exit(1)
run = max(runs, key=lambda r: (r.get("run_attempt") or 0, r.get("id") or 0, r.get("created_at") or ""))
status, conclusion, suite, rid = run.get("status"), run.get("conclusion"), run.get("check_suite_id"), run.get("id")
print(f"ci: run {rid} of {wf}: {status}/{conclusion}")
ok = status == "completed" and conclusion == "success" and isinstance(suite, int)
checks = json.loads(checks_doc).get("check_runs", [])
for name in os.environ["CI_REQUIRED"].split("|"):
    mine = [c for c in checks if c.get("name") == name and (c.get("check_suite") or {}).get("id") == suite
            and (c.get("app") or {}).get("slug") == "github-actions" and c.get("head_sha") == sha]
    if not mine:
        print(f"ci: MISSING {name} in that run"); ok = False; continue
    last = max(mine, key=lambda c: (c.get("started_at") or "", c.get("id") or 0))
    good = last.get("status") == "completed" and last.get("conclusion") == "success"
    verdict = "ok" if good else "NOT GREEN"
    cst, ccon = last.get("status"), last.get("conclusion")
    print(f"ci: {verdict} {name} ({cst}/{ccon})")
    ok = ok and good
sys.exit(0 if ok else 1)
' "$runs" "$checks"
}

# ── The kit's interface: the ONE place that says how each step is called ──
# Everything here is an assumption about /root/st-deploy-kit that session A must check against the real kit
# before installing (README → "Para contrastar con el kit real"). 07-mint-ui-token.sh is deliberately absent: no
# name resolves to it.

# Release data keys st-ops reads (by regex, never evaluated; the kit validates the whole file in 01).
# P_DIST_FILE: 01 prints the line count and sha256 of that file, so it may only name a kit LOG's dist list.
P_DIST_FILE_RE='^/root/st-deploy-r[0-9]+-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z/new-image-dist-all\.txt$'
STEP_ORDER=(backup offhost rollback-proof deploy acceptance)
STEP_DETACHED=" offhost deploy "   # write <LOG>/<result name>.result; their OK is read from there
STEP_EXCLUDABLE=" preflight deploy rollback "   # accept --exclude-message <id> (rollback: rollback-check)

# Sets STEP_ARGV for step $1 of request dir $2 (whose `log` file names the preflight's LOG). Run as the kit's own
# usage shows (`bash bin/0N-….sh …`, from the kit's directory). The data stays in OUR request dir: st-ops never
# writes into the kit. `--release-file` wants an absolute path to a root-owned, not group/other-writable
# `r<RELEASE>.conf` in a directory of the same kind (the request dir: 0700 under a 0700 state dir).
step_argv() {
	local log=''
	[[ -f $2/log ]] && log=$(<"$2/log")
	case $1 in
	preflight) STEP_ARGV=(bash bin/01-preflight.sh --release-file "$(data_file "$2")") ;;
	backup) STEP_ARGV=(bash bin/02-backup.sh "$log") ;;
	offhost) STEP_ARGV=(bash bin/02b-offhost.sh --detach "$log") ;;
	rollback-proof) STEP_ARGV=(bash bin/03-rollback-proof.sh "$log") ;;
	deploy) STEP_ARGV=(bash bin/04-deploy.sh --detach "$log") ;;
	verify) STEP_ARGV=(bash bin/05-verify.sh "$log") ;;
	acceptance) STEP_ARGV=(bash bin/06-acp-acceptance.sh "$log") ;;
	*) return 1 ;;
	esac
}
# <LOG>/<name>.result of a detached step.
step_result_name() { case $1 in offhost) echo 02b-offhost ;; deploy) echo 04-deploy ;; esac; }

# One `KEY=value` line of the release data matching regex $3, printed; a missing or repeated key fails.
data_value() { # $1 = file, $2 = key, $3 = value regex
	local v
	[[ $(grep -c "^$2=" "$1") == 1 ]] || return 1
	v=$(grep "^$2=" "$1")
	v=${v#*=}
	[[ $v =~ $3 ]] && printf '%s' "$v"
}

# release_data_check <file> — the release data as the kit at kit-head reads it: its own parser and rules
# (ops/kit/lib/conf.sh: RELEASE_SCHEMA, release_rules), so whatever 01 would refuse in the data alone is refused
# before a request exists (#1742: R53 lacked st-test-agent and only 06, after the deploy, said so). In a subshell:
# nothing the kit's file declares stays in st-ops. Prints the problems on one line ("KEY missing; …"), answers 1.
release_data_check() { # $1 = file
	local out
	out=$(
		# shellcheck source=/dev/null # the kit's file at kit-head, not this tree's
		source "$ST_OPS_KIT/lib/conf.sh" 2>/dev/null || { echo "cannot read the kit's lib/conf.sh"; exit 1; }
		# st-ops and the kit move separately (reinstall vs kit-update): an older kit must say so, not fail empty (#1756).
		declare -F release_rules >/dev/null || { echo "the kit at kit-head predates release_rules: kit-update first"; exit 1; }
		conf_load "$1" RELEASE_SCHEMA 2>&1 || exit 1
		release_rules CONF
	) && return 0
	# conf_load names the file (a temporary one here): only the line number and the reason matter.
	out=${out//"conf: $1: "/}
	out=${out//"conf: $1:"/line }
	printf '%s' "${out//$'\n'/; }"
	return 1
}

# The exclusion the caller asked for, as argv (EXCLUDE), only if step $1 takes one and message $2 is provably the
# caller's own agent's running message.
exclude_args() { # $1 = step, $2 = message id or ''
	EXCLUDE=()
	[[ -n $2 ]] || return 0
	[[ $STEP_EXCLUDABLE == *" $1 "* ]] || die usage "$1 takes no message id"
	is_msg_id "$2" || die usage "invalid message id"
	[[ -n $ST_OPS_AGENT ]] || die message "identity $ST_OPS_IDENT has no agent"
	message_is_own_running "$2" "$ST_OPS_AGENT" || die message "message $2 is not proven to be a running message to $ST_OPS_AGENT"
	EXCLUDE=(--exclude-message "$2")
}

# Whether ACP message $1 (a validated integer) is `running`, addressed to agent $2, which exists, and owned by the
# kit's token owner. The dispatcher has no database access by design: it asks the kit's read-only `message-info.sh` and
# believes only an exact answer (contract of kit 17dd041) — anything else (rc ≠ 0, a missing or repeated key, another RESULT) is a refusal.
message_is_own_running() {
	local out rc
	set +e
	out=$(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC bash bin/message-info.sh "$1" </dev/null 2>/dev/null)
	rc=$?
	set -e
	[[ $rc == 0 && $(tail -n 1 <<<"$out") == "RESULT message-info OK rc=0" ]] || return 1
	[[ $(kv_field "$out" MESSAGE_ID) == "$1" && $(kv_field "$out" TO) == "$2" && $(kv_field "$out" STATE) == running &&
		$(kv_field "$out" AGENT_EXISTS) == yes && $(kv_field "$out" OWNER_IS_TOKEN_OWNER) == yes ]]
}
kv_field() { # $1 = text, $2 = key. Exactly one line `KEY=value`; prints value.
	[[ $(grep -c "^$2=" <<<"$1") == 1 ]] || return 1
	grep "^$2=" <<<"$1" | sed "s/^$2=//"
}

# ── Requests ─────────────────────────────────────────────────────────────

request_dir() { echo "$ST_OPS_STATE/requests/$1"; }
# The data as the kit wants it: `r<RELEASE>.conf`, the name 01 checks against the RELEASE inside.
data_file() { echo "$1/$(request_field "$1/request.txt" release).conf"; }

request_field() { # $1 = request file, $2 = key. Exactly one line `key: value`.
	[[ $(grep -cE "^$2: " "$1") == 1 ]] || return 1
	grep -E "^$2: " "$1" | sed "s/^$2: //"
}

# The approval code of a request: what the owner writes in Chat ("OK r16-847526e"). It names the release and the
# exact commit, so an "OK" for one release never approves another.
approval_code() { # $1 = request file
	local rel target
	rel=$(request_field "$1" release) && target=$(request_field "$1" target) || return 1
	printf '%s-%s' "$rel" "${target:0:7}"
}

# Clock slack between the backend (which stamps the message) and this host (which stamps the request).
APPROVAL_CLOCK_SLACK=120

# Whether ACP message $1 is the owner's approval of request dir $2 for agent $3. Like message_is_own_running, the
# dispatcher has no database access: it asks the kit's read-only `owner-approval.sh` and believes only an exact answer.
# What makes it the OWNER's: the backend writes from_id = owner only for a message sent with the owner's login
# (an agent's `st send` is stored under its own name, and `owner` is a reserved agent name). On top of the kit's
# own checks, the message must be newer than the request (an "OK" written before the proposal approves nothing)
# and not already used by another request.
owner_approves() { # $1 = message id, $2 = request dir, $3 = agent
	local code created
	code=$(approval_code "$2/request.txt") || return 1
	created=$(request_field "$2/request.txt" created-epoch) || return 1
	owner_signs "$1" "$3" "$code" "$created"
}
# The same proof for any code the owner signs (an approval, an acceptance of a failed verify, a rollback): message
# $1 is the owner's "OK $3" to agent $2, not older than epoch $4, and never used before to sign anything, of this
# request or another (message_used). The code names what it approves, so an OK for one thing never signs another.
owner_signs() { # $1 = message id, $2 = agent, $3 = code, $4 = epoch
	local out rc d at
	[[ $4 =~ ^[0-9]+$ ]] || return 1
	set +e
	out=$(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC bash bin/owner-approval.sh "$1" "$2" "$3" </dev/null 2>/dev/null)
	rc=$?
	set -e
	[[ $rc == 0 && $(tail -n 1 <<<"$out") == "RESULT owner-approval OK rc=0" ]] || return 1
	[[ $(kv_field "$out" MESSAGE_ID) == "$1" && $(kv_field "$out" FROM) == owner && $(kv_field "$out" TO) == "$2" &&
		$(kv_field "$out" KIND) == request && $(kv_field "$out" AGENT_EXISTS) == yes &&
		$(kv_field "$out" OWNER_IS_TOKEN_OWNER) == yes && $(kv_field "$out" APPROVES_CODE) == yes ]] || return 1
	at=$(kv_field "$out" CREATED_EPOCH) && [[ $at =~ ^[0-9]+$ ]] || return 1
	((at + APPROVAL_CLOCK_SLACK >= $4)) || return 1
	! message_used "$1"
}
# Whether message $1 already signed something: every record of a signature keeps its message in a file named
# `message` — a request's approved/, accepted/, rollback/, release-closed/, settled/ and each rollback attempt
# (requests/<id>/<record>/message, or one level deeper), and the acts of no request (ops/<record>/message) — so one
# search covers them all, and a record added later is covered without touching this.
message_used() { # $1 = message id
	local f
	while IFS= read -r -d '' f; do
		[[ $(<"$f") == "$1" ]] && return 0
	done < <(find "$ST_OPS_STATE/requests" -mindepth 3 -name message -type f -print0 2>/dev/null
		find "$ST_OPS_STATE/ops" -mindepth 2 -name message -type f -print0 2>/dev/null)
	return 1
}

now_epoch() { date -u +%s; }

request_expired() {
	local exp
	exp=$(request_field "$1" expires-epoch) || return 0
	[[ $exp =~ ^[0-9]+$ ]] || return 0
	(($(now_epoch) >= exp))
}

# OK, FAIL, BUSY (the kit changed nothing: the same step may run again), RUNNING (started, outcome not known yet —
# or never, if it was killed: never retried) or NONE. `verify` is repeatable: its last run counts.
step_outcome() { # $1 = request dir, $2 = step
	local d=$1 rec res
	if [[ $2 == verify ]]; then cat "$d/steps/verify" 2>/dev/null || echo NONE; return 0; fi
	[[ -d $d/steps/$2.started ]] || { echo NONE; return 0; }
	rec=$(cat "$d/steps/$2" 2>/dev/null || true)
	case $rec in
	OK) echo OK ;;
	LAUNCHED)
		res="$(<"$d/log")/$(step_result_name "$2").result"
		if [[ ! -f $res ]]; then echo RUNNING
		elif grep -qx 'RESULT=OK' "$res" && grep -qx 'RC=0' "$res"; then echo OK
		elif grep -qx 'RESULT=BUSY' "$res"; then echo BUSY
		else echo FAIL; fi ;;
	'') echo RUNNING ;;
	*) echo FAIL ;;
	esac
}

# A BUSY step is set back to "not run", its output kept aside: BUSY means the kit's gate changed nothing.
forget_busy() { # $1 = request dir, $2 = step
	mv "$1/steps/$2.out" "$1/steps/$2.busy-$(now_epoch).out" 2>/dev/null || true
	rm -f "$1/steps/$2"
	rmdir "$1/steps/$2.started"
}

approval_expired() { # $1 = request dir. The owner's approval holds for the request's `approval-valid-for` only.
	local at ttl
	[[ -e $1/approved ]] || return 1
	[[ -f $1/approved/at ]] || return 0
	at=$(<"$1/approved/at")
	ttl=$(request_field "$1/request.txt" approval-valid-for) || return 0
	[[ $at =~ ^[0-9]+$ && $ttl =~ ^[0-9]+s$ ]] || return 0
	(($(now_epoch) >= at + ${ttl%s}))
}

any_running() { # $1 = request dir
	local s
	for s in preflight "${STEP_ORDER[@]}"; do [[ $(step_outcome "$1" "$s") == RUNNING ]] && return 0; done
	return 1
}

# A request ends on its first failed step or its last OK one. Detached outcomes are only seen when read, so every
# verb settles first.
settle() { # $1 = request dir
	local d=$1 s
	[[ -e $d/closed ]] && return 0
	for s in preflight "${STEP_ORDER[@]}"; do
		[[ $(step_outcome "$d" "$s") == FAIL ]] && { echo "failed $s" >"$d/closed"; return 0; }
	done
	if [[ $(step_outcome "$d" acceptance) == OK ]]; then
		# 7P·2: a request whose failed verify the owner accepted never closes `done` — whatever verify says.
		if [[ -e $d/accepted ]]; then echo "accepted-with-failure verify" >"$d/closed"; else echo "done" >"$d/closed"; fi
	fi
	return 0
}

# Which step's failure the owner accepted (accepted/step; a record without one is 7P·2's, of verify), or nothing.
accepted_step() { # $1 = request dir
	[[ -d $1/accepted ]] || return 1
	cat "$1/accepted/step" 2>/dev/null || echo verify
}
# How a closed request closed. `closed` is written once, by settle; the owner's acceptance of a failed 06 (#1788)
# comes after it and is read on top of it, never written into it: `failed acceptance` stays the record of what 06 did.
closed_as() { # $1 = request dir
	local c
	c=$(<"$1/closed")
	[[ $c == "failed acceptance" && $(accepted_step "$1") == acceptance ]] && c="accepted-with-failure acceptance"
	echo "$c"
}

request_state() { # $1 = request dir
	settle "$1"
	if [[ -e $1/cancelled ]]; then echo cancelled
	elif [[ -e $1/closed ]]; then echo "closed $(closed_as "$1")"
	elif [[ ! -e $1/approved ]] && request_expired "$1/request.txt"; then echo expired
	# An approved request left halfway stops blocking once its approval lapsed — unless a step's outcome is still
	# unknown: that one waits for root.
	elif approval_expired "$1" && ! any_running "$1"; then echo "expired (approval)"
	else echo active; fi
}

# The single active request, if any: one at a time keeps "what did the owner approve" unambiguous.
active_request() {
	local d
	for d in "$ST_OPS_STATE"/requests/*/; do
		[[ -d $d ]] || continue
		[[ $(request_state "${d%/}") == active ]] && { basename "$d"; return 0; }
	done
	return 1
}

open_request() { # $1 = id; sets D, refuses anything but an active request
	is_request_id "$1" || die usage "invalid request id"
	D=$(request_dir "$1")
	[[ -f $D/request.txt ]] || die request "no such request"
	local st
	st=$(request_state "$D")
	[[ $st == active ]] || die request "request is $st"
}

# What runs is what the owner approved: the kit at the request's commit and the data with the request's hash — the
# copy this server keeps and, once preflight froze them, the LOG's copies too.
assert_request_inputs() { # $1 = request dir
	local d=$1 sum head log
	sum=$(request_field "$d/request.txt" release-conf-sha256)
	head=$(request_field "$d/request.txt" kit-head)
	[[ $(kit_head) == "$head" ]] || die kit "the kit is not at the request's commit $head"
	[[ -f $(data_file "$d") && $(sha256sum <"$(data_file "$d")" | cut -d' ' -f1) == "$sum" ]] || die data "the release data differs from the request's"
	[[ -f $d/log ]] || return 0
	log=$(<"$d/log")
	frozen_ok "$log" "$sum" "$head" || die data "$log does not hold the request's data and kit commit"
}
# The copies preflight froze in its LOG (the later steps read those): release.conf = the request's bytes, run.conf
# names the request's kit commit.
frozen_ok() { # $1 = LOG, $2 = the request's data sha256, $3 = its kit-head
	[[ -f $1/release.conf && $(sha256sum <"$1/release.conf" | cut -d' ' -f1) == "$2" ]] &&
		[[ -f $1/run.conf && $(grep -cx "KIT_HEAD=$3" "$1/run.conf") == 1 && $(grep -cx "RELEASE_CONF_SHA256=$2" "$1/run.conf") == 1 ]]
}

KIT_MARK=''   # the run's mark (ST_CHECK_MARK): set only while run_verify runs 05
run_kit() { # $1 = request dir, $2 = step, rest = extra args; sets STEP_RC and KIT_OUTCOME (OK|BUSY|FAIL)
	local d=$1 s=$2 last
	shift 2
	step_argv "$s" "$d" || die usage "unknown step"
	trap '' HUP
	set +e
	(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC ST_CHECK_MARK=$KIT_MARK "${STEP_ARGV[@]}" "$@" </dev/null 2>&1) | tee -p "$d/steps/$s.out"
	STEP_RC=${PIPESTATUS[0]}
	set -e
	last=$(tail -n 1 "$d/steps/$s.out")
	if [[ ! $last =~ ^RESULT\ [^\ ]+\ (OK|FAIL|USAGE|BUSY)\ rc=[0-9]+$ ]]; then
		echo "st-ops: RESULT $s FAIL rc=$STEP_RC (the kit printed no RESULT line)"
		((STEP_RC != 0)) || STEP_RC=1
	fi
	if ((STEP_RC == 0)) && [[ $last =~ \ OK\ rc=0$ ]]; then KIT_OUTCOME=OK
	elif ((STEP_RC == 3)) && [[ $last =~ \ BUSY\ rc=3$ ]]; then KIT_OUTCOME=BUSY
	else KIT_OUTCOME=FAIL; fi
}

# Runs one kit step at most once (a BUSY answer excepted): its output goes to the caller as it comes (and to
# steps/<step>.out), the verb's exit code is the kit's. SIGHUP is ignored so a dropped SSH connection does not kill
# a backup halfway (the kit inherits the ignored signal); tee -p keeps the file.
run_step() { # $1 = request dir, $2 = step, rest = extra args
	local d=$1 s=$2
	shift 2
	mkdir "$d/steps/$s.started" || die order "$s already ran for this request"
	run_kit "$d" "$s" "$@"
	case $KIT_OUTCOME in
	OK) if [[ $STEP_DETACHED == *" $s "* ]]; then echo LAUNCHED >"$d/steps/$s"; else echo OK >"$d/steps/$s"; fi ;;
	BUSY) forget_busy "$d" "$s"; echo "st-ops: $s answered BUSY (nothing changed): run it again later" ;;
	*) echo "FAIL rc=$STEP_RC" >"$d/steps/$s" ;;
	esac
}

with_lock() {
	exec 9>"$ST_OPS_STATE/st-ops.lock"
	flock -n 9 || die busy "another st-ops operation is running"
}

# 05 with a fresh mark: a random value per run, handed to the kit as ST_CHECK_MARK and kept in steps/verify.mark.
# The kit's `chk <label> <got> <want> <id>` prints it inside the id (`ok[<id>@<mark>]`) and nowhere else, so a line
# with that shape that a VALUE printed (a log line, a container name) carries another mark or none, and is refused by
# classify_verify. A new run also voids a pending accept-request: it named the output that is being replaced.
run_verify() { # $1 = request dir; sets STEP_RC and KIT_OUTCOME
	local d=$1
	rm -rf "$d/accept-request"
	KIT_MARK=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
	[[ $KIT_MARK =~ ^[0-9a-f]{32}$ ]] || die mark "could not draw the run's mark"
	# Before the run, so a run cut halfway leaves an output and a mark that belong together (and no RESULT line).
	echo "$KIT_MARK" >"$d/steps/verify.mark"
	run_kit "$d" verify
	KIT_MARK=''
	if [[ $KIT_OUTCOME == OK ]]; then echo OK >"$d/steps/verify"; else echo "FAIL rc=$STEP_RC" >"$d/steps/verify"; fi
}

# ── Accepting a failed verify (7P·2, #1246): accept-request, then the owner's OK, then accept ──
# Everything is "never acceptable" except a closed list the kit versions next to 05: one line per check
# `<id> requires=<id>[,<id>…]` — the check that may fail, and the state checks that must have passed in the same
# run because they verify what it only announces. The CODE decides, from the ids 05 printed; the reason explains
# and never enables anything. Any doubt is a refusal: a failure without id, an id not listed, one unlisted failure
# among several, STOP or no failure line at all, a backup check missing or not ok, an id seen twice, a line with
# another run's mark, a final rc that is not the recorded one, or a list that is missing or malformed.
# From the clone's root: the kit is ops/kit of it, and `<commit>:<path>` (cat-file) is always read from the root.
ACCEPT_LIST=ops/kit/bin/verify-acceptable.txt
ACCEPT_REASON_MIN=30
ACCEPT_REASON_MAX=4096
# stdin: the list (bytes from the kit's commit); argv: verify.out, the run's mark, the recorded rc. Prints one
# `<id> requires=<ids>` line per accepted failure and exits 0, or the reason (one line) and exits 1.
CLASSIFY_PY='
import re, sys
out_path, mark, rc = sys.argv[1], sys.argv[2], sys.argv[3]
ID = rb"[a-z0-9][a-z0-9._-]{0,63}"
def no(why, line=None):
    if line is not None:
        txt = "".join(c if " " <= c <= "~" else "?" for c in line.decode("latin-1")).strip()
        why += ": " + txt[:200]
    print(why)
    sys.exit(1)
raw = sys.stdin.buffer.read(65537)
if len(raw) > 65536:
    no("lista ilegible: más de 64 KiB")
entries, required = {}, set()
for n, line in enumerate(raw.split(b"\n"), 1):
    if line == b"" or re.fullmatch(rb"#[ -~]*", line):
        continue
    m = re.fullmatch(rb"(" + ID + rb") requires=(" + ID + rb"(?:," + ID + rb")*)", line)
    if not m:
        no("lista ilegible: línea %d mal formada" % n)
    k, reqs = m.group(1).decode(), m.group(2).decode().split(",")
    if k in entries:
        no("lista ilegible: %s repetido" % k)
    if len(set(reqs)) != len(reqs):
        no("lista ilegible: %s nombra dos veces el mismo respaldo" % k)
    entries[k] = reqs
    required.update(reqs)
both = sorted(required & entries.keys())
if both:
    no("lista inválida: %s es respaldo y también entrada" % both[0])
# The closing check of 05 (#1442): a failure that left no line, or lines that do not match the marks, is never acceptable.
CLOSE = "verify-fail-count"
if CLOSE in entries:
    no("lista inválida: %s nunca es aceptable" % CLOSE)
if not re.fullmatch(r"[0-9a-f]{32}", mark):
    no("sin marca de la corrida registrada (verify corrió antes de 7P·2): repetir verify")
lines = open(out_path, "rb").read().split(b"\n")
if lines and lines[-1] == b"":
    lines.pop()
if not lines or lines[-1] != b"RESULT 05-verify FAIL rc=" + rc.encode():
    no("la salida no termina en RESULT 05-verify FAIL rc=%s, el código registrado" % rc)
tagged = re.compile(rb"[ \t]*(ok|FAIL)\[")
strict = re.compile(rb"  (ok|FAIL)\[(" + ID + rb")@([0-9a-f]+)\]: ")
seen, fails = {}, []
for line in lines[:-1]:
    if re.match(rb"[ \t]*STOP:", line):
        no("sin identificador: el paso se detuvo", line)
    if tagged.match(line):
        m = strict.match(line)
        if not m or m.group(3) != mark.encode():
            no("identificador sin la marca de esta corrida", line)
        state, i = m.group(1).decode(), m.group(2).decode()
        seen.setdefault(i, []).append(state)
        if state == "FAIL":
            fails.append((i, line))
        elif b"FAIL" in line:
            no(i + ": FAIL dentro de una línea ok", line)
    # FAIL anywhere, not only at the start: 05 also reports failures as "  WS: FAIL" or "12:00 FAIL: …" (#1184).
    elif b"FAIL" in line:
        no("sin identificador", line)
if not fails:
    no("sin líneas FAIL[<id>]: no se sabe qué falló")
for i, states in sorted(seen.items()):
    if len(states) != 1:
        no("%s: aparece %d veces (cada identificador, exactamente una)" % (i, len(states)))
if seen.get(CLOSE) != ["ok"]:
    no("%s: la línea de cierre de 05 no está en ok (falta, o las fallas impresas no son las marcadas)" % CLOSE)
for i, line in fails:
    if i not in entries:
        no(i + ": no está en la lista", line)
for i, line in fails:
    for r in entries[i]:
        if seen.get(r) != ["ok"]:
            no("%s: su respaldo %s no está en ok en esta corrida" % (i, r), line)
for i, _ in fails:
    print(i + " requires=" + ",".join(entries[i]))
'
# Classifies steps/verify.out against the list of the kit AT THE REQUEST'S COMMIT (read from git, never from the
# working tree, never executed). Sets ACCEPT_IDS, or refuses: `ERROR not-acceptable: <id or why>: <line>`.
classify_verify() { # $1 = request dir
	local d=$1 rec rc head mark out
	rec=$(step_outcome "$d" verify)
	[[ $rec =~ ^FAIL\ rc=([0-9]+)$ ]] || die order "verify is $rec: only a verify that failed can be accepted"
	rc=${BASH_REMATCH[1]}
	[[ -f $d/steps/verify.out ]] || die not-acceptable "no output of verify"
	mark=$(cat "$d/steps/verify.mark" 2>/dev/null || true)
	head=$(request_field "$d/request.txt" kit-head)
	# --full-tree: ls-tree resolves a path from the current directory otherwise; both reads name the same file.
	[[ $(git -C "$KIT_CLONE" ls-tree --full-tree "$head" -- "$ACCEPT_LIST" 2>/dev/null | cut -c1-11) =~ ^100(644|755)\ blob$ ]] ||
		die not-acceptable "lista ilegible: no hay $ACCEPT_LIST (un archivo) en el kit en ${head:0:12}"
	set +e
	out=$(git -C "$KIT_CLONE" cat-file blob "$head:$ACCEPT_LIST" 2>/dev/null | python3 -I -c "$CLASSIFY_PY" "$d/steps/verify.out" "$mark" "$rc")
	rc=$?
	set -e
	((rc == 1)) && die not-acceptable "$out"
	((rc == 0)) && [[ -n $out ]] || die not-acceptable "the classification did not run (rc=$rc)"
	ACCEPT_IDS=$out
}

# The code the owner writes: release, exact commit, and 12 hex of (sha256 of the step's output, bug, sha256 of the
# reason). "<step>-fail" and the bug in plain sight: it cannot be mistaken for a deploy approval (`r<NN>-<sha7>`),
# nor an accepted verify for an accepted acceptance.
accept_code() { # $1 = request dir, $2 = bug, $3 = reason file, $4 = step (verify | acceptance)
	local v r h
	v=$(sha256sum <"$1/steps/$4.out" | cut -d' ' -f1)
	r=$(sha256sum <"$3" | cut -d' ' -f1)
	h=$(printf '%s\n%s\n%s\n' "$v" "$2" "$r" | sha256sum | cut -c1-12)
	printf '%s-%s-fail-%s-bug%s' "$(approval_code "$1/request.txt")" "$4" "$h" "$2"
}

# What both verbs need before they look at the output. Sets D, ACCEPT_STEP and (verify) ACCEPT_IDS.
accept_gate() { # $1 = request id
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	[[ -n $ST_OPS_AGENT ]] || die message "identity $ST_OPS_IDENT has no agent: only an agent's owner can sign to it"
	with_lock
	is_request_id "$1" || die usage "invalid request id"
	D=$(request_dir "$1")
	[[ -f $D/request.txt ]] || die request "no such request"
	if [[ $(step_outcome "$D" acceptance) == FAIL ]]; then ACCEPT_STEP=acceptance; acceptance_fail_gate; return 0; fi
	ACCEPT_STEP=verify
	open_request "$1"
	[[ -e $D/approved ]] || die approval "request not approved by the owner"
	approval_expired "$D" && die approval "the owner's approval lapsed"
	[[ -e $D/accepted ]] && die request "already accepted: verify's recorded outcome stands"
	any_running "$D" && die order "a step's outcome is still unknown (RUNNING): root reviews it"
	[[ $(step_outcome "$D" deploy) == OK ]] || die order "deploy has not finished OK"
	[[ $(step_outcome "$D" acceptance) == NONE ]] || die order "acceptance already ran"
	assert_request_inputs "$D"
	classify_verify "$D"
}

# What the record keeps as the accepted outcome: verify's (repeatable, `FAIL rc=<n>`), or 06's record with its rc.
accept_outcome() { # $1 = request dir, $2 = step
	if [[ $2 == verify ]]; then step_outcome "$1" verify; else cat "$1/steps/acceptance"; fi
}

# #1788: a request whose 06 failed, accepted as it stands (the owner decided to stay on that release). The request
# closed `failed acceptance` when 06 answered, so this runs on a closed request: nothing is run again and nothing of
# steps/ changes; the record only makes the request an origin for release-data (deploy OK and verify OK were proven
# before 06, and last_done_request still checks that the checkout and the running dist are that release's). Hence,
# unlike a verify FAIL: no lapse of the approval and no kit at the request's commit (both exist so that a step runs
# under what the owner approved, and none runs; the kit usually moved on before the next release, k244), and no list
# (06 has no ids: the owner signs its whole output, by its sha256, with the bug that explains it).
acceptance_fail_gate() {
	local rec
	[[ -e $D/cancelled ]] && die request "request is cancelled"
	[[ -e $D/rollback ]] && die request "request was rolled back: it no longer says what runs"
	[[ -e $D/accepted ]] && die request "already accepted: $(accepted_step "$D")'s recorded outcome stands"
	[[ -e $D/approved ]] || die approval "request not approved by the owner"
	any_running "$D" && die order "a step's outcome is still unknown (RUNNING): root reviews it"
	[[ $(step_outcome "$D" deploy) == OK ]] || die order "deploy has not finished OK"
	rec=$(step_outcome "$D" verify)
	[[ $rec == OK ]] || die order "verify is $rec: only a failed acceptance after a verify OK can be accepted"
	[[ $(request_state "$D") == "closed failed acceptance" ]] || die order "request is $(request_state "$D")"
	# 06's own FAIL, as the kit printed it: not a step the owner settled as FAIL (settle: its outcome was never known).
	rec=$(cat "$D/steps/acceptance" 2>/dev/null || true)
	[[ $rec == "FAIL rc="* && -f $D/steps/acceptance.out &&
		$(tail -n 1 "$D/steps/acceptance.out") == "RESULT 06-acp-acceptance $rec" ]] ||
		die not-acceptable "acceptance is $rec: not a FAIL that 06 printed (its output must end in RESULT 06-acp-acceptance FAIL rc=<the recorded rc>)"
}

# ── The chain after deploy: verify, then acceptance, without the operator ──
# 04 restarts the backend, which ends the operator's ACP turn: a second owner message ("verificá") was needed only
# to run 05 and 06. Once `step deploy` launched 04, st-ops starts its own unit that waits for 04's .result and runs
# verify and, only if verify is OK, acceptance — the same functions the verbs use, recorded the same way. It stops
# on the first outcome that is not OK and never retries, cancels or rolls back anything: what follows a FAIL or a
# BUSY is the operator's (`verify`, `step acceptance`) or root's, as before.
CHAIN_POLL=15     # seconds between two reads of 04's .result
CHAIN_WAIT=7200   # how long the chain waits for 04 before it stops (04 itself is not touched)
chain_note() { # $1 = request dir, $2 = text. One line, the newest wins; `result` shows it.
	echo "$2" >"$1/steps/chain"
}

# The notice outside Shared Terminal: when the chain ends or stops, the host sends ONE HTTP POST to the URL the
# owner keeps in $ST_OPS_ETC/notify-url (a phone notification service: whoever has the URL can post to it, so it is
# a secret). Like the GitHub token, it reaches curl as a config file on a descriptor (`-K /dev/fd/N`), never in an
# argv, a variable that is printed, the output, the audit line or the request's state; curl runs silent (`-s`
# without `-S`: none of its error messages, which can name the host) and only the HTTP status comes back. The text
# is minimal and fixed — the release and what happened, no host data. No file: nothing is sent, and `result` says so.
NOTIFY_URL_RE='^https?://[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$'
notify() { # $1 = request dir, $2 = text
	local f=$ST_OPS_ETC/notify-url url code rc why=''
	if [[ ! -e $f && ! -L $f ]]; then
		echo "not sent: no notify-url on this host" >"$1/steps/chain-notify"
		return 0
	fi
	if [[ -L $f || ! -f $f || $(stat -c %u "$f") != "$EUID" || ! $(stat -c %a "$f") =~ ^[46]00$ ]]; then
		why="it must be a regular file of root, mode 0600 or 0400"
	elif [[ $(grep -c '' "$f") != 1 ]]; then
		why="it must be one line"
	else
		url=$(<"$f")
		[[ $url =~ $NOTIFY_URL_RE ]] || why="it is not one http(s) URL"
	fi
	if [[ -n $why ]]; then
		echo "not sent: notify-url rejected ($why)" >"$1/steps/chain-notify"
		return 0
	fi
	set +e
	code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 --proto =http,https -K <(printf 'url = "%s"\n' "$url") \
		--data-binary @- <<<"$2" 2>/dev/null)
	rc=$?
	set -e
	if ((rc == 0)) && [[ $code =~ ^2[0-9][0-9]$ ]]; then
		echo "sent (HTTP $code) at $(date -u +%FT%TZ)" >"$1/steps/chain-notify"
	else
		echo "not sent: curl rc=$rc, HTTP ${code:-none} at $(date -u +%FT%TZ)" >"$1/steps/chain-notify"
	fi
	return 0
}

# The evidence that makes the automatic rollback possible for a release: the last line `ROLLBACK_EVIDENCE=yes …` of
# its last restore-test that passed (the kit's bin/restore-test.sh: the previous image answered /health on the
# migrated copy, and the Manager gate does not concern its rollback), for THIS release's FROM_IMAGE and the ledger it
# leaves. Without it the owner is not offered the automatic rollback, and an OK for it is refused: the host says so.
EVIDENCE_RE='^ROLLBACK_EVIDENCE=yes image=(sha256:[0-9a-f]{64}) ledger=([0-9]+) manager-gate=not-needed$'
record_evidence() { # $1 = request dir; after a restore-test (steps/restore-test, steps/restore-test.out)
	local d=$1 line img mig want
	rm -f "$d/steps/rollback-evidence" "$d/steps/rollback-evidence.at"
	[[ $(<"$d/steps/restore-test") == OK ]] || return 1
	[[ $(grep -c '^ROLLBACK_EVIDENCE=' "$d/steps/restore-test.out") == 1 ]] || return 1
	line=$(grep '^ROLLBACK_EVIDENCE=' "$d/steps/restore-test.out")
	[[ $line =~ $EVIDENCE_RE ]] || return 1
	img=$(data_value "$(data_file "$d")" FROM_IMAGE '^sha256:[0-9a-f]{64}$') && [[ ${BASH_REMATCH[1]} == "$img" ]] || return 1
	mig=$(data_value "$(data_file "$d")" MIGRATION '^(none|[0-9]+)$') || return 1
	if [[ $mig == none ]]; then want=$(data_value "$(data_file "$d")" LEDGER_VERSION '^[0-9]+$') || return 1; else want=$mig; fi
	[[ ${BASH_REMATCH[2]} == "$want" ]] || return 1
	echo "$line" >"$d/steps/rollback-evidence"
	now_epoch >"$d/steps/rollback-evidence.at"
}
# A transient root unit, so the chain outlives the SSH connection and the operator's turn. It is st-ops-root again,
# with the caller's own key fingerprint: the identity, the audit line and every check are the verb's.
chain_spawn() { # $1 = request id
	# shellcheck disable=SC2153 # ST_OPS_LIB is the caller's (st-ops-root), not a misspelling
	systemd-run --quiet --collect --unit "st-ops-chain-$1" -- "$ST_OPS_LIB/st-ops-root" "$ST_OPS_FP" chain "$1"
}

# ── release-data: what a release's data file needs, read from the host ──
# Read-only end to end: it writes nothing under ST_OPS_STATE (no settle: a request's `closed` file is read as it
# is), creates no request, changes no container or image and builds nothing; it never reads `.env` nor a
# container's `Env` (it holds secrets). Each value is printed as `KEY=value`; one that could not be read is
# `KEY=unknown` with the reason on stderr, never guessed. Every method below is the kit's own (kit a48f511, #896
# comment 7424272282), with less privilege where that gives the same answer.

ST_OPS_PROC=/proc   # the tests point it at a fixture
APP_WORKSPACES=/var/shared-terminal/workspaces   # where compose mounts WORKSPACE_ROOT in the app container

# The output pastes into rNN.conf as is: first the release data's own keys (as in r30/r31.conf), in this order;
# then everything else as comments (`# KEY=value`), for the operator only — never inside a request the owner
# approves. An unknown in either group still counts for the exit code.
RD_CONF_KEYS=(FROM FROM_IMAGE P_DIST_FILE P_DIST_LINES P_DIST_SHA256 LEDGER_VERSION
	PINS_GATE PINS_PROTECTION PINS_EXCEPTED PINS_STALE PINS_EXCEPTIONS_SHA256)
RD_MISSING=0
declare -A RD_CONF=()
RD_INFO=()
rd_put() { # $1 = key, $2 = value
	if [[ " ${RD_CONF_KEYS[*]} " == *" $1 "* ]]; then RD_CONF[$1]=$2; else RD_INFO+=("# $1=$2"); fi
}
rd_put_lines() { # stdin: KEY=value lines
	local line
	while IFS= read -r line; do rd_put "${line%%=*}" "${line#*=}"; done
}
rd_unknown() { # $1 = key, $2 = reason
	rd_put "$1" unknown
	echo "release-data: $1: $2" >&2
	RD_MISSING=$((RD_MISSING + 1))
}
rd_print() {
	local k
	for k in "${RD_CONF_KEYS[@]}"; do
		if [[ -v RD_CONF[$k] ]]; then printf '%s=%s\n' "$k" "${RD_CONF[$k]}"
		else printf '%s=unknown\n' "$k"; echo "release-data: $k: not read" >&2; RD_MISSING=$((RD_MISSING + 1)); fi
	done
	printf '%s\n' "${RD_INFO[@]}"
}

# The kit's host.conf (in its directory outside the tree, the one the kit's steps get), parsed like st-ops.conf:
# never sourced, only the keys used here, by regex. Sets ST_DIR and APP_CONTAINER (empty when absent or invalid;
# HOST_WHY says why).
load_host_conf() {
	local f=$ST_OPS_KIT_ETC/host.conf k v
	ST_DIR='' APP_CONTAINER='' HOST_WHY=''
	[[ -f $f && ! -L $f ]] || { HOST_WHY="no $f"; return 1; }
	for k in ST_DIR APP_CONTAINER; do
		[[ $(grep -c "^$k=" "$f") == 1 ]] || { HOST_WHY="$f: need exactly one $k="; return 1; }
		v=$(grep "^$k=" "$f")
		v=${v#*=}; v=${v#\"}; v=${v%\"}
		case $k in
		ST_DIR) [[ $v =~ ^(/[A-Za-z0-9._-]+)+$ && ! $v =~ /\.\.?(/|$) ]] || { HOST_WHY="$f: invalid ST_DIR"; return 1; }; ST_DIR=$v ;;
		APP_CONTAINER) [[ $v =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || { HOST_WHY="$f: invalid APP_CONTAINER"; return 1; }; APP_CONTAINER=$v ;;
		esac
	done
}

# The app container the kit uses (host.conf APP_CONTAINER), running. Sets APP_ID APP_IMAGE APP_PID and WR (the
# host's WORKSPACE_ROOT: the source of its workspaces mount), or APP_WHY and answers 1.
app_facts() {
	local facts running
	APP_ID='' APP_IMAGE='' APP_PID='' WR=''
	[[ -n $APP_CONTAINER ]] || { APP_WHY=$HOST_WHY; return 1; }
	command -v docker >/dev/null || { APP_WHY="no docker on this host"; return 1; }
	facts=$(docker inspect --format "{{.Id}} {{.Image}} {{.State.Running}} {{.State.Pid}} {{range .Mounts}}{{if eq .Destination \"$APP_WORKSPACES\"}}{{.Source}}{{end}}{{end}}" \
		"$APP_CONTAINER" 2>/dev/null) || { APP_WHY="docker inspect $APP_CONTAINER failed"; return 1; }
	read -r APP_ID APP_IMAGE running APP_PID WR <<<"$facts"
	[[ $running == true ]] || { APP_WHY="$APP_CONTAINER is not running"; return 1; }
	[[ $APP_ID =~ ^[0-9a-f]{64}$ && $APP_IMAGE =~ ^sha256:[0-9a-f]{64}$ && $APP_PID =~ ^[1-9][0-9]*$ ]] ||
		{ APP_WHY="unexpected docker inspect answer"; return 1; }
}

# The newest request closed `done`, `accepted-with-failure verify` (its deploy and acceptance passed; the owner
# accepted its verify FAIL) or `accepted-with-failure acceptance` (deploy and verify passed; the owner accepted its
# acceptance FAIL, #1788): request ids start with their UTC time, the glob is in order. Read as recorded.
# A request that was rolled back (rollback/: the kit restarted the app on the old image) no longer says what runs.
last_done_request() {
	local d last=''
	for d in "$ST_OPS_STATE"/requests/*/; do
		[[ -f $d/closed && ! -e $d/cancelled && ! -e $d/rollback ]] || continue
		case $(closed_as "$d") in "done" | "accepted-with-failure verify" | "accepted-with-failure acceptance") last=${d%/} ;; esac
	done
	[[ -n $last ]] && echo "$last"
}

# A path st-ops runs git in as root must be root's and not writable by anyone else (a repo's .git/config can make
# `git status` run commands: core.fsmonitor, filter drivers).
root_only() { # $1 = path
	[[ -e $1 && ! -L $1 && $(stat -c %u "$1") == "$EUID" && $((0$(stat -c %a "$1") & 022)) == 0 ]]
}
ST_OPS_SETPRIV=setpriv   # the tests point it elsewhere
# Who runs git on ST_DIR. On the host the deployed checkout is the host user's (775/664) by design: git then runs AS
# THAT OWNER (uid/gid from stat, numeric; no supplementary groups), so whatever its .git/config can execute runs with
# the owner's privileges, never root's. A root-owned checkout keeps root_only and runs as is. Never root on a
# repository someone else can write. Sets GIT_RUNAS, or RUNAS_WHY and answers 1.
st_dir_runas() {
	local uid gid
	GIT_RUNAS=()
	[[ -d $ST_DIR && ! -L $ST_DIR && -d $ST_DIR/.git && ! -L $ST_DIR/.git && -f $ST_DIR/.git/config && ! -L $ST_DIR/.git/config ]] ||
		{ RUNAS_WHY="$ST_DIR and its .git must be a directory, not a symlink, with a .git/config"; return 1; }
	read -r uid gid < <(stat -c '%u %g' "$ST_DIR")
	[[ $uid =~ ^[0-9]+$ && $gid =~ ^[0-9]+$ ]] || { RUNAS_WHY="cannot read the owner of $ST_DIR"; return 1; }
	[[ $(stat -c %u "$ST_DIR/.git") == "$uid" && $(stat -c %u "$ST_DIR/.git/config") == "$uid" ]] ||
		{ RUNAS_WHY="$ST_DIR/.git and .git/config must have the owner of $ST_DIR (uid $uid)"; return 1; }
	if [[ $uid == "$EUID" ]]; then
		root_only "$ST_DIR" && root_only "$ST_DIR/.git" && root_only "$ST_DIR/.git/config" ||
			{ RUNAS_WHY="$ST_DIR (and its .git) is root's but group/other-writable"; return 1; }
		return 0
	fi
	command -v "$ST_OPS_SETPRIV" >/dev/null || { RUNAS_WHY="no setpriv to run git as the owner of $ST_DIR (uid $uid): not run as root"; return 1; }
	GIT_RUNAS=("$ST_OPS_SETPRIV" --reuid="$uid" --regid="$gid" --clear-groups --)
	"${GIT_RUNAS[@]}" true 2>/dev/null || { RUNAS_WHY="setpriv could not drop to uid $uid gid $gid: git not run"; return 1; }
}
# git on the deployed checkout, read-only, as GIT_RUNAS: a clean environment (fixed PATH, no HOME), no optional
# locks, no system/global config, no fsmonitor.
git_st() {
	"${GIT_RUNAS[@]}" env -i PATH="$PATH" HOME=/nonexistent LC_ALL=C \
		GIT_OPTIONAL_LOCKS=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
		git -c safe.directory="$ST_DIR" -c core.fsmonitor=false -C "$ST_DIR" "$@"
}

# The running dist listed as 04 lists the new image's (`cd /app && find dist -type f | LC_ALL=C sort | xargs
# sha256sum`), read through the container's root in /proc instead of an exec: the same bytes.
running_dist_list() { # $1 = pid of the app container
	local root=$ST_OPS_PROC/$1/root/app
	[[ -d $root/dist ]] || return 1
	(cd "$root" && find dist -type f | LC_ALL=C sort | xargs sha256sum)
}

# schema_migrations as the backend sees it (the WAL included): the kit asks the backend's dbQuery, a writing
# connection; this asks the same node:sqlite read-only, `.all()` only, no PRAGMA — same answer, less privilege.
# Fixed script, nothing from the caller; DB_PATH is the container's own.
# shellcheck disable=SC2016 # JavaScript, not shell: its ${…} is a template literal
LEDGER_JS='const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true });
const rows = db.prepare("SELECT max(version) AS v, count(*) AS n FROM schema_migrations").all();
db.close();
process.stdout.write(`${rows[0].v} ${rows[0].n}\n`);'

verb_release_data() {
	(($# == 0)) || die usage "release-data   (no arguments)"
	local v d='' log f out k n target=''
	if v=$(kit_head) && is_sha "$v"; then rd_put KIT_HEAD "$v"; else rd_unknown KIT_HEAD "cannot read the kit's commit"; fi
	load_host_conf || true

	local app=1
	app_facts || app=0
	if ((app)); then rd_put FROM_IMAGE "$APP_IMAGE"; else rd_unknown FROM_IMAGE "$APP_WHY"; fi

	# P_DIST_*: the dist list 04 wrote in the LOG of the last request closed `done`, and 01's check against the
	# running dist.
	local dist=''
	if d=$(last_done_request); then
		[[ -f $d/accepted/bug ]] && rd_put FROM_ACCEPTED "$(basename "$d") $(accepted_step "$d")-fail bug=$(<"$d/accepted/bug")"
		target=$(request_field "$d/request.txt" target) && is_sha "$target" || target=''
		log=$(cat "$d/log" 2>/dev/null || true)
		f=$log/new-image-dist-all.txt
		# The kit's LOG name (P_DIST_FILE_RE with ST_OPS_LOG_BASE, which is /root on the host).
		if [[ ${log%/*} == "$ST_OPS_LOG_BASE" && ${log##*/} =~ ^st-deploy-r[0-9]+-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z$ && -f $f && ! -L $f ]]; then
			rd_put P_DIST_FILE "$f"
			rd_put P_DIST_LINES "$(wc -l <"$f")"
			rd_put P_DIST_SHA256 "$(sha256sum <"$f" | cut -d' ' -f1)"
			if ! ((app)); then
				rd_unknown P_DIST_MATCHES_RUNNING "$APP_WHY"
			elif out=$(running_dist_list "$APP_PID" 2>/dev/null | sha256sum | cut -d' ' -f1); then
				if [[ $out == "$(sha256sum <"$f" | cut -d' ' -f1)" ]]; then dist=yes; else dist=no; fi
				rd_put P_DIST_MATCHES_RUNNING "$dist"
			else
				rd_unknown P_DIST_MATCHES_RUNNING "cannot read the running container's /app/dist"
			fi
		else
			for k in P_DIST_FILE P_DIST_LINES P_DIST_SHA256 P_DIST_MATCHES_RUNNING; do
				rd_unknown "$k" "request $(basename "$d") has no valid LOG with new-image-dist-all.txt"
			done
		fi
	else
		for k in P_DIST_FILE P_DIST_LINES P_DIST_SHA256 P_DIST_MATCHES_RUNNING; do rd_unknown "$k" "no request closed done"; done
	fi

	# FROM: HEAD of the deployed checkout (host.conf ST_DIR), read as its owner (st_dir_runas), only if it is the
	# target of the last request closed done and that request's dist is the one running — which proves what runs.
	# No `git status`: on the host the kit's 04 runs git as root with umask 077, so .git/index is root's 0600 and the
	# owner cannot read it; rev-parse HEAD needs no index.
	local head
	if [[ -z $ST_DIR ]]; then rd_unknown FROM "$HOST_WHY"
	elif ! st_dir_runas; then rd_unknown FROM "$RUNAS_WHY"
	elif ! head=$(git_st rev-parse HEAD 2>/dev/null) || ! is_sha "$head"; then rd_unknown FROM "cannot read HEAD of $ST_DIR"
	elif [[ $head != "$target" ]]; then rd_unknown FROM "HEAD of $ST_DIR (${head:0:12}) is not the target of the last request closed done (${target:0:12})"
	elif [[ $dist != yes ]]; then rd_unknown FROM "the running dist is not proven to be that request's (P_DIST_MATCHES_RUNNING=${dist:-unknown})"
	else rd_put FROM "$head"; fi

	# Ledger: 01 wants max(version) == the number of rows (no gap, no duplicate).
	if ! ((app)); then
		rd_unknown LEDGER_VERSION "$APP_WHY"
	elif out=$(docker exec "$APP_ID" node --disable-warning=ExperimentalWarning -e "$LEDGER_JS" </dev/null 2>/dev/null) &&
		read -r v n <<<"$out" && [[ $v =~ ^[0-9]+$ && $n =~ ^[0-9]+$ ]]; then
		if [[ $v == "$n" ]]; then rd_put LEDGER_VERSION "$v"; else rd_unknown LEDGER_VERSION "schema_migrations: max version $v but $n rows"; fi
	else
		rd_unknown LEDGER_VERSION "the backend could not read schema_migrations read-only"
	fi
	# The database's size: its path is the container's DB_PATH (printenv of that one variable, never the Env),
	# the same path on this host (bind mount with equal source and target).
	local db=''
	((app)) && db=$(docker exec "$APP_ID" printenv DB_PATH </dev/null 2>/dev/null) || db=''
	if [[ $db =~ ^(/[A-Za-z0-9._-]+)+$ && -f $db ]]; then
		rd_put DB_BYTES "$(stat -c %s "$db")"
		rd_put DB_WAL_BYTES "$(stat -c %s "$db-wal" 2>/dev/null || echo 0)"
	else
		for k in DB_BYTES DB_WAL_BYTES; do rd_unknown "$k" "${APP_WHY:-no database file at the app container DB_PATH (${db:-unset})}"; done
	fi

	# Pins: the backend's own gate (`npm run images:pins -- status`: its read-only status, named explicitly so a
	# change of the CLI's default can never make this run `pin` or `prune`), in the app container: it needs the
	# backend's Docker connection and environment. Exit 1 = NO-GO, still a report. Summed as the kit's pins_summary.
	local rc=0
	((app)) && { out=$(docker exec "$APP_ID" node dist/imagePinsCli.js status </dev/null 2>/dev/null) || rc=$?; }
	if ((app)) && ((rc <= 1)) && out=$(python3 -I -c '
import json, sys
r = json.loads(sys.argv[1])
assert r["gate"] in ("GO", "NO-GO") and r["protection"] in ("enabled", "disabled")
print("PINS_GATE=" + r["gate"])
print("PINS_PROTECTION=" + r["protection"])
print("PINS_EXCEPTED=%d" % sum(1 for x in r["rows"] if x["result"] == "excepted"))
print("PINS_STALE=" + (",".join(sorted(e.get("containerId", "")[:12] for e in r["staleExceptions"])) or "none"))
' "$out" 2>/dev/null); then
		rd_put_lines <<<"$out"
	else
		for k in PINS_GATE PINS_PROTECTION PINS_EXCEPTED PINS_STALE; do rd_unknown "$k" "${APP_WHY:-images:pins gave no report (rc=$rc)}"; done
	fi

	# WORKSPACE_ROOT (WR, from the app's mount): the pins' exceptions file, its disk and the local backups.
	if [[ -z $WR ]]; then
		for k in PINS_EXCEPTIONS_SHA256 WORKSPACE_ROOT_FREE_BYTES WORKSPACE_ROOT_SIZE_BYTES LOCAL_BACKUPS; do
			rd_unknown "$k" "${APP_WHY:-the app container mounts nothing at $APP_WORKSPACES}"
		done
	else
		f=$WR/.st-image-pins/exceptions.json
		if [[ -f $f ]]; then rd_put PINS_EXCEPTIONS_SHA256 "$(sha256sum <"$f" | cut -d' ' -f1)"; else rd_unknown PINS_EXCEPTIONS_SHA256 "no $f"; fi
		if out=$(df -B1 --output=avail,size "$WR" 2>/dev/null | tail -n 1) &&
			read -r v k <<<"$out" && [[ $v =~ ^[0-9]+$ && $k =~ ^[0-9]+$ ]]; then
			rd_put WORKSPACE_ROOT_FREE_BYTES "$v"
			rd_put WORKSPACE_ROOT_SIZE_BYTES "$k"
		else
			for k in WORKSPACE_ROOT_FREE_BYTES WORKSPACE_ROOT_SIZE_BYTES; do rd_unknown "$k" "df of $WR failed"; done
		fi
		if [[ -d $WR/.backups ]]; then
			local list=() s
			for d in "$WR"/.backups/*/; do
				[[ -d $d ]] || continue
				# st-control-* are not backups; the manifest is written last: a backup without one is unfinished.
				[[ $(basename "$d") == st-control-* ]] && continue
				s=$(python3 -I -c '
import json, sys
v = json.load(open(sys.argv[1]))["schemaVersion"]
assert isinstance(v, int)
print("v%d" % v)
' "$d/manifest.json" 2>/dev/null) || s=no-manifest
				list+=("$(basename "$d"):$s")
			done
			# Like PINS_STALE: an empty list is the word none, never an empty value.
			if ((${#list[@]})); then rd_put LOCAL_BACKUPS "$(IFS=,; echo "${list[*]}")"; else rd_put LOCAL_BACKUPS none; fi
		else
			rd_unknown LOCAL_BACKUPS "no $WR/.backups"
		fi
	fi

	# GitHub quota of the way st-ops uses (token or public); /rate_limit itself costs nothing. gh_get writes only a
	# failure's reason on stderr, so with 2>&1 the capture is the answer or the reason.
	local why
	if ! gh_auth 2>/dev/null; then
		why=$GH_WHY
		rd_unknown GITHUB_AUTH "$why"
	else
		rd_put GITHUB_AUTH "$GH_AUTH"
		if ! out=$(gh_get rate_limit 2>&1); then
			why=$(tr '\n' ' ' <<<"$out")
		elif ! out=$(python3 -I -c '
import json, sys, time
c = json.loads(sys.argv[1])["resources"]["core"]
print("GITHUB_QUOTA_REMAINING=%d" % c["remaining"])
print("GITHUB_QUOTA_LIMIT=%d" % c["limit"])
print("GITHUB_QUOTA_RESET=" + time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(c["reset"])))
' "$out" 2>/dev/null); then
			why="unreadable /rate_limit answer"
		else
			why=''
			rd_put_lines <<<"$out"
		fi
	fi
	if [[ -n $why ]]; then
		for v in GITHUB_QUOTA_REMAINING GITHUB_QUOTA_LIMIT GITHUB_QUOTA_RESET; do rd_unknown "$v" "$why"; done
	fi
	echo "# st-ops release-data $(date -u +%FT%TZ) host $(hostname): the release data, then (commented) the rest"
	rd_print
	((RD_MISSING == 0)) || { echo "release-data: $RD_MISSING value(s) unknown" >&2; return 1; }
}

# ── Read verbs: diag, nightly-status, rollback-check, the installed version ──
# They change nothing the deploy depends on (READ_VERBS): no request, no step, no container. What they print can
# reach an agent's chat, so every text they did not compose themselves (a log, a container's status, the backup's
# message) goes through FILTER_PY first: a line cap, printable characters only, and secrets redacted by shape.

# The filter. `filter <max lines>`: stdin → stdout, at most that many lines (then one line saying how many more).
# `nightly <status.json> <now epoch> <max age>`: the nightly backup's status as KEY=value lines.
# What it redacts is decided by shape, not by knowing the values (st-ops never reads .env nor a container's Env):
# a value next to a key that names a secret, an Authorization/Cookie header, credentials in a URL, the token
# formats of the services this project uses, a private key block, and any long run that mixes upper case, lower
# case and digits the way a random token does (hex — commits, image ids, sha256 — has no upper case and stays).
FILTER_PY='
import calendar, json, re, sys, time, unicodedata
R = "[redacted]"
KEYWORDS = r"(?:secret|token|passw(?:or)?d|pwd|api[_-]?key|private[_-]?key|access[_-]?key|credential|cookie|authorization|session[_-]?id|jwt|signature|salt)"
SUBS = [
    (re.compile(r"(?i)\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)(\"?\s*[:=]\s*).*"), lambda m: m.group(1) + m.group(2) + R),
    (re.compile(r"(?i)([A-Za-z0-9_.-]*" + KEYWORDS + r"[A-Za-z0-9_.-]*)([\"\x27]?\s*[:=]\s*)(\"[^\"]*\"|\x27[^\x27]*\x27|[^\s,;&]+)"), lambda m: m.group(1) + m.group(2) + R),
    (re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}"), lambda m: m.group(1) + " " + R),
    (re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s:@]+:[^/\s@]+@"), lambda m: m.group(1) + R + "@"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*"), lambda m: R),
    (re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})"), lambda m: R),
]
RUN = re.compile(r"[A-Za-z0-9+_-]{20,}")
def random_like(m):
    w = m.group(0)
    if re.search(r"[A-Z]", w) and re.search(r"[a-z]", w) and re.search(r"[0-9]", w):
        return R
    return w
def printable(line):
    out = "".join(c if c == "\t" or not unicodedata.category(c).startswith("C") else "?" for c in line)
    return out if len(out) <= 400 else out[:400] + " [cut]"
def clean(line):
    for rx, rep in SUBS:
        line = rx.sub(rep, line)
    return printable(RUN.sub(random_like, line))
def lines_of(raw):
    in_key = False
    for line in raw.decode("utf-8", "replace").split("\n"):
        line = line.rstrip("\r")
        if re.search(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY", line):
            in_key = True
        if in_key:
            if re.search(r"-----END [A-Z0-9 ]*PRIVATE KEY", line):
                in_key = False
            yield R
            continue
        yield clean(line)
mode = sys.argv[1]
if mode == "filter":
    cap = int(sys.argv[2])
    raw = sys.stdin.buffer.read()
    if raw.endswith(b"\n"):
        raw = raw[:-1]
    out = list(lines_of(raw)) if raw else []
    for line in out[:cap]:
        print(line)
    if len(out) > cap:
        print("diag: cut at %d lines (%d more)" % (cap, len(out) - cap))
elif mode == "nightly":
    path, now, max_age = sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    ISO = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"
    s = json.load(open(path))
    def field(k, rx):
        v = s.get(k)
        return v if isinstance(v, str) and re.fullmatch(rx, v) else None
    run, res = field("lastRunAt", ISO), field("lastResult", "ok|failed")
    pub, pub_at = field("lastPublished", r"[0-9A-Za-z:._-]{1,64}"), field("lastPublishedAt", ISO)
    msg = s.get("lastMessage")
    print("NIGHTLY_LAST_RUN=" + (run or "unknown"))
    print("NIGHTLY_LAST_RESULT=" + (res or "unknown"))
    print("NIGHTLY_LAST_MESSAGE=" + (" ".join(lines_of(msg.encode()))[:300] if isinstance(msg, str) else "unknown"))
    print("NIGHTLY_LAST_PUBLISHED=" + (pub or "none"))
    print("NIGHTLY_LAST_PUBLISHED_AT=" + (pub_at or "none"))
    age = now - calendar.timegm(time.strptime(pub_at, "%Y-%m-%dT%H:%M:%SZ")) if pub_at else None
    print("NIGHTLY_PUBLISHED_AGE_SECONDS=" + ("unknown" if age is None else str(age)))
    print("NIGHTLY_FRESH=" + ("yes" if age is not None and 0 <= age <= max_age else "no"))
'
filter_out() { python3 -I -c "$FILTER_PY" filter "$1"; }

# Runs a fixed command (argv, never a shell) with its stdout and stderr through the filter, at most $1 lines.
# A failure of the command is said after what it printed; a failure of the filter prints nothing more.
diag_run() { # $1 = max lines, rest = command
	local n=$1 rc
	shift
	set +e
	"$@" </dev/null 2>&1 | filter_out "$n"
	rc=("${PIPESTATUS[@]}")
	set -e
	((rc[1] == 0)) || die diag "the output filter failed"
	((rc[0] == 0)) || die diag "$1 answered rc=${rc[0]}"
}

# The LOG st-ops recorded for request dir $1, only if it is the kit's (P_DIST_FILE_RE's shape under
# ST_OPS_LOG_BASE), a real directory and ours: what diag and rollback-check read is never a path the caller names.
request_log() { # $1 = request dir; prints the LOG
	local log
	log=$(cat "$1/log" 2>/dev/null) || return 1
	[[ ${log%/*} == "$ST_OPS_LOG_BASE" && ${log##*/} =~ ^st-deploy-r[0-9]+-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z$ &&
		-d $log && ! -L $log && $(stat -c %u "$log") == "$EUID" ]] || return 1
	echo "$log"
}

# The files of a LOG `diag log` may show: what the kit's steps print and the app's own logs around a restart. Not
# the run's copies of host.conf or the release data, nor any env-*/compose-env-* file (key names of .env), nor the
# source trees: what is not listed is refused.
DIAG_LOG_FILES=" 02b-offhost.out 02b-offhost.result 04-deploy.out 04-deploy.result backup.txt build.log up.log
 app-before.log app-before-up.log app-after.log app-errors-after.txt migrate-check.txt gate-pre.json gate-after.json
 acceptance.txt deploy-started.txt ROLLBACK.md rollback-started.txt rollback-up.log app-before-rollback.log
 app-after-rollback.log rollback-loops.txt "
DIAG_LOG_FILES=${DIAG_LOG_FILES//$'\n'/ }
# The files of the open lab `diag lab-log` may show (the kit's bin/lab.sh): what `up` writes in the lab's directory,
# and what its newest `run` writes in run-<UTC>/. Not the copy (db/, ws/), nor a run's manifest, snapshots or schemas
# (production's tables and row counts): what is not listed is refused.
DIAG_LAB_UP_FILES=" up-restore.log up-boot.log "
DIAG_LAB_RUN_FILES=" backup.log build.log target-boot.log invariants.txt rollback-boot.log restore.log restored-boot.log "
# The host's systemd units of a deploy: st-ops's chain and the kit's detached steps (lib/common.sh detach).
DIAG_UNITS=('st-ops-chain-*' 'st-kit-*')

# The newest run under $1: a real directory of ours whose name matches $2 and starts with its UTC time, so the glob's
# (sorted) last one is the newest. A link or a foreign name is not a run.
newest_run() { # $1 = dir, $2 = name regex
	local f last=''
	for f in "$1"/*; do
		[[ ${f##*/} =~ $2 && -d $f && ! -L $f && $(stat -c %u "$f") == "$EUID" ]] && last=$f
	done
	[[ -n $last ]] && echo "$last"
}

verb_diag() {
	local topics="containers | units | disk | backend-log [<n>] | log <id> <file> | lab-log <file> | lab-result"
	(($# >= 1)) || die usage "diag <topic>: $topics"
	[[ -n $DIAG_MAX_LINES ]] || die conf "diag needs DIAG_MAX_LINES (its line cap) in st-ops.conf"
	local max=$DIAG_MAX_LINES n d log f p paths=() root
	case $1 in
	containers)
		(($# == 1)) || die usage "diag containers"
		command -v docker >/dev/null || die diag "no docker on this host"
		# Name, image and status only: never inspect (Env, mounts, labels).
		diag_run "$max" docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}'
		;;
	units)
		(($# == 1)) || die usage "diag units"
		diag_run "$max" systemctl list-units --all --plain --no-legend --no-pager "${DIAG_UNITS[@]}"
		;;
	disk)
		(($# == 1)) || die usage "diag disk"
		paths=(/ "$ST_OPS_STATE" "$ST_OPS_LOG_BASE")
		load_host_conf || true
		if app_facts && [[ -n $WR ]]; then paths+=("$WR"); else echo "diag: workspaces: not measured (${APP_WHY:-no workspaces mount})"; fi
		if command -v docker >/dev/null && root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) && is_abs_path "$root" && [[ -d $root ]]; then
			paths+=("$root")
		else echo "diag: docker root: not measured"; fi
		# One line per filesystem (several paths may share one), bytes.
		set +e
		df -B1 --output=target,size,used,avail,pcent -- "${paths[@]}" 2>&1 | awk 'NR == 1 || !seen[$1]++' | filter_out "$max"
		set -e
		;;
	backend-log)
		(($# <= 2)) || die usage "diag backend-log [<n>]"
		n=${2:-$max}
		[[ $n =~ ^[1-9][0-9]{0,3}$ ]] && ((n <= max)) || die usage "diag backend-log [<n>]: n is 1..$max (DIAG_MAX_LINES)"
		load_host_conf || die diag "$HOST_WHY"
		command -v docker >/dev/null || die diag "no docker on this host"
		diag_run "$n" docker logs --tail "$n" --timestamps "$APP_CONTAINER"
		;;
	log)
		(($# == 3)) || die usage "diag log <id> <file>   (files: $(echo "${DIAG_LOG_FILES:1:-1}" | tr -s ' '))"
		is_request_id "$2" || die usage "invalid request id"
		[[ $DIAG_LOG_FILES == *" $3 "* ]] || die usage "diag log: $3 is not one of: $(echo "${DIAG_LOG_FILES:1:-1}" | tr -s ' ')"
		d=$(request_dir "$2")
		[[ -f $d/request.txt ]] || die request "no such request"
		log=$(request_log "$d") || die request "request $2 has no valid LOG"
		f=$log/$3
		[[ -f $f && ! -L $f ]] || die diag "no $3 in the request's LOG"
		echo "diag: $f, last $max lines"
		diag_run "$max" tail -n "$max" -- "$f"
		;;
	lab-log)
		p=${DIAG_LAB_UP_FILES:1}${DIAG_LAB_RUN_FILES:1:-1}
		(($# == 2)) || die usage "diag lab-log <file>   (files: $p)"
		[[ $DIAG_LAB_UP_FILES$DIAG_LAB_RUN_FILES == *" $2 "* ]] || die usage "diag lab-log: $2 is not one of: $p"
		n=$(open_lab) || die lab "no lab is open"
		# The kit's directory of that lab, checked as its lab_dir_ours (kit/lib/lab.sh): never a path the caller names.
		d=$ST_LAB_BASE/stlab-$n
		[[ -d $d && ! -L $d && $(stat -c %u "$d") == "$EUID" && $(stat -c %a "$d") == 700 && -f $d/.stlab &&
			! -L $d/.stlab && $(<"$d/.stlab") == "$n" ]] || die diag "lab $n has no directory of the kit's in $ST_LAB_BASE"
		if [[ $DIAG_LAB_RUN_FILES == *" $2 "* ]]; then
			d=$(newest_run "$d" '^run-[0-9]{8}T[0-9]{6}Z$') || die diag "lab $n has no run yet"
		fi
		f=$d/$2
		[[ -f $f && ! -L $f ]] || die diag "no $2 in $d"
		echo "diag: $f, last $max lines"
		diag_run "$max" tail -n "$max" -- "$f"
		;;
	lab-result)
		(($# == 1)) || die usage "diag lab-result"
		n=$(open_lab) || die lab "no lab is open"
		d=$ST_OPS_STATE/labs/$n
		[[ ! -L $d ]] || die diag "lab $n's register is a link"
		# st-ops's record of the newest `lab run` (kit_into): its outcome, then the end of what the kit printed.
		d=$(newest_run "$d" '^[0-9]{8}T[0-9]{6}Z-run$') || die diag "lab $n has no run yet"
		f=$d/outcome
		if [[ ! -e $f ]]; then echo "diag: $d: no outcome (the run has not ended)"
		else
			[[ -f $f && ! -L $f ]] || die diag "the outcome in $d is not a file"
			echo "diag: $f"
			diag_run "$max" cat -- "$f"
		fi
		f=$d/out
		[[ -f $f && ! -L $f ]] || die diag "no out in $d"
		echo "diag: $f, last $max lines"
		diag_run "$max" tail -n "$max" -- "$f"
		;;
	*) die usage "diag <topic>: $topics" ;;
	esac
}

# The nightly backup (ops/backup/st-backup-nas.sh): its status.json and whether the installed script is the one on
# main. KEY=value lines, then NIGHTLY=OK or NIGHTLY=FAIL with the reasons; exit 0 only for OK. Each path and the
# freshness threshold are this host's (st-ops.conf), never a default here. It fetches main into st-ops's mirror (as
# propose does) and reads nothing else of the backup: not its config (it holds the NAS destination), not the NAS.
verb_nightly_status() {
	(($# == 0)) || die usage "nightly-status   (no arguments)"
	[[ -n $NIGHTLY_SCRIPT && -n $NIGHTLY_STATUS && -n $NIGHTLY_MAX_AGE ]] ||
		die conf "nightly-status needs NIGHTLY_SCRIPT, NIGHTLY_STATUS and NIGHTLY_MAX_AGE in st-ops.conf"
	local why=() out sum main_sum main
	if [[ -f $NIGHTLY_STATUS && ! -L $NIGHTLY_STATUS ]] &&
		out=$(python3 -I -c "$FILTER_PY" nightly "$NIGHTLY_STATUS" "$(now_epoch)" "$NIGHTLY_MAX_AGE" 2>/dev/null); then
		echo "$out"
		[[ $(kv_field "$out" NIGHTLY_LAST_RESULT) == ok ]] || why+=("the last run is not ok")
		[[ $(kv_field "$out" NIGHTLY_FRESH) == yes ]] || why+=("no backup published in the last ${NIGHTLY_MAX_AGE}s")
	else
		echo "NIGHTLY_LAST_RUN=unknown"
		why+=("$NIGHTLY_STATUS is missing, a link or not its JSON")
	fi
	if [[ -f $NIGHTLY_SCRIPT && ! -L $NIGHTLY_SCRIPT ]]; then
		sum=$(sha256sum <"$NIGHTLY_SCRIPT" | cut -d' ' -f1)
		echo "NIGHTLY_SCRIPT_SHA256=$sum"
	else
		echo "NIGHTLY_SCRIPT_SHA256=unknown"
		why+=("no $NIGHTLY_SCRIPT")
	fi
	# A subshell: mirror_fetch dies on a failed fetch, and that is one reason here, not the end of the verb. Under
	# the st-ops lock, as propose fetches: two fetches into the mirror at once fail, and that would read as a FAIL of
	# the backup. Only the fetch: the lock is the subshell's descriptor, released when it ends. Never waited for: a
	# step can hold it for an hour, and that is said as such.
	local fetched=0 fetch_err=''
	fetch_err=$( (with_lock && mirror_fetch) 2>&1 >/dev/null) && fetched=1
	if ((fetched)) && main=$(mirror rev-parse -q --verify refs/heads/main) &&
		main_sum=$(mirror cat-file blob "$main:ops/backup/st-backup-nas.sh" 2>/dev/null | sha256sum | cut -d' ' -f1) &&
		[[ $(mirror cat-file -t "$main:ops/backup/st-backup-nas.sh" 2>/dev/null) == blob ]]; then
		echo "NIGHTLY_MAIN_COMMIT=$main"
		if [[ -n ${sum:-} && $sum == "$main_sum" ]]; then echo "NIGHTLY_SCRIPT_IS_MAIN=yes"; else
			echo "NIGHTLY_SCRIPT_IS_MAIN=no"
			[[ -z ${sum:-} ]] || why+=("the installed script is not main's ops/backup/st-backup-nas.sh")
		fi
	else
		echo "NIGHTLY_SCRIPT_IS_MAIN=unknown"
		if [[ $fetch_err == "ERROR busy:"* ]]; then
			why+=("another st-ops operation holds the lock: main's ops/backup/st-backup-nas.sh not compared, run it again later")
		else
			why+=("could not read main's ops/backup/st-backup-nas.sh from $REPO_URL")
		fi
	fi
	if ((${#why[@]} == 0)); then echo "NIGHTLY=OK"; return 0; fi
	out=$(printf '%s; ' "${why[@]}")
	echo "NIGHTLY=FAIL (${out%; })"
	return 1
}

# The kit's rollback gates (bin/rollback.sh --check) for a request's LOG: "may this run be rolled back now?", with
# nothing moved. Always --check: no word of the caller reaches the kit but the optional message to exclude, proven
# the caller's own (exclude_args). Under the st-ops lock, so it never reads while a step runs. The kit refuses a LOG
# of another kit commit (load_run); st-ops says it first, in its own words.
verb_rollback_check() {
	(($# == 1 || $# == 2)) || die usage "rollback-check <id> [<message id>]"
	is_request_id "$1" || die usage "invalid request id"
	local d log head out rc last
	with_lock
	d=$(request_dir "$1")
	[[ -f $d/request.txt ]] || die request "no such request"
	log=$(request_log "$d") || die request "request $1 has no valid LOG (no preflight recorded one)"
	head=$(request_field "$d/request.txt" kit-head) || die request "request $1 names no kit-head"
	[[ $(kit_head) == "$head" ]] || die kit "the kit is not at the request's commit ${head:0:12}: its rollback is bound to that commit"
	exclude_args rollback "${2:-}"
	set +e
	out=$(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC bash bin/rollback.sh --check "$log" "${EXCLUDE[@]}" </dev/null 2>&1)
	rc=$?
	set -e
	printf '%s\n' "$out"
	last=$(tail -n 1 <<<"$out")
	if [[ ! $last =~ ^RESULT\ rollback\ (OK|FAIL|USAGE|BUSY)\ rc=[0-9]+$ ]]; then
		echo "st-ops: RESULT rollback-check FAIL rc=$rc (the kit printed no RESULT line)"
		((rc != 0)) || rc=1
	fi
	return "$rc"
}

# ── Verbs with the owner's approval: rollback; and restore-test ──

# The rollback the owner approved: the kit's bin/rollback.sh (never --check) on the request's LOG, with the kit at
# the request's commit (the kit itself refuses a LOG of another commit: there is no rollback with a kit other than
# the one its LOG was made with). The owner's code names the release, its commit AND the act:
# `r<N>-<sha7>-rollback`, so the OK that approved the deploy never approves going back. A rollback works with the
# backend down: the kit reads its gates from the database file then, and so do the two reads behind this verb
# (owner-approval.sh, message-info.sh). Once per request: when the kit moved something (its rollback-started.txt),
# the attempt becomes the request's `rollback/` record, which closes an active request (`closed rolled-back`) and
# takes the request out of release-data; an attempt that moved nothing (a gate refused, BUSY) stays an attempt, and
# its message is used: another try needs another OK from the owner.
verb_rollback() {
	(($# == 2)) || die usage "rollback <id> <message id>   (the owner's chat message: OK <release code>-rollback)"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	is_request_id "$1" || die usage "invalid request id"
	is_msg_id "$2" || die usage "invalid message id"
	[[ -n $ST_OPS_AGENT ]] || die message "identity $ST_OPS_IDENT has no agent: only an agent's owner can approve to it"
	local d log head code created other
	with_lock
	d=$(request_dir "$1")
	[[ -f $d/request.txt ]] || die request "no such request"
	[[ -e $d/rollback ]] && die order "a rollback already ran for this request ($(<"$d/rollback/outcome"))"
	[[ -e $d/release-closed ]] && die order "the owner closed this release: there is no rollback of it any more"
	request_state "$d" >/dev/null
	other=$(active_request) && [[ $other != "$1" ]] && die pending "request $other is active: a rollback of another release would go under it"
	any_running "$d" && die order "a step's outcome is still unknown (RUNNING): root reviews it"
	[[ $(step_outcome "$d" deploy) =~ ^(OK|FAIL)$ ]] || die order "deploy did not run for this request: there is nothing to roll back"
	log=$(request_log "$d") || die request "request $1 has no valid LOG"
	head=$(request_field "$d/request.txt" kit-head) || die request "request $1 names no kit-head"
	[[ $(kit_head) == "$head" ]] || die kit "the kit is not at the request's commit ${head:0:12}: its rollback is bound to that commit"
	code=$(approval_code "$d/request.txt") || die request "request $1 names no release or target"
	code+=-rollback
	created=$(request_field "$d/request.txt" created-epoch) || die request "a request proposed before the chat approval"
	owner_signs "$2" "$ST_OPS_AGENT" "$code" "$created" ||
		die approval "message $2 is not the owner's \"OK $code\" to $ST_OPS_AGENT, written after the proposal and never used"
	# The owner's message is the one the operator works on: excluded from the operations gate if it is provably its
	# own running message, as for deploy; otherwise the gate waits for it like for any other.
	EXCLUDE=()
	message_is_own_running "$2" "$ST_OPS_AGENT" && EXCLUDE=(--exclude-message "$2")
	rollback_attempt "$d" "$log" "$2" "$2" "$log" "${EXCLUDE[@]}"
	if ((RB_MOVED)); then
		echo "st-ops: rollback $RB_OUTCOME: the app was restarted on the old image; recorded (result $1 rollback)"
	else
		echo "st-ops: rollback $RB_OUTCOME before anything moved: the app was not touched; another try needs another OK $code"
	fi
	return "$STEP_RC"
}

# One run of the kit's bin/rollback.sh for request dir $1 (LOG $2), signed by message $3: an attempt under
# rollback-attempts/<epoch>-$4 (message, by, out, outcome, at) that becomes the request's `rollback/` record when the
# kit moved something (its rollback-started.txt), which closes an active request `rolled-back`. The verb `rollback`
# and the chain's automatic one (`--auto`, signed by the owner's OK that enabled it) both go through here. Sets
# STEP_RC, RB_OUTCOME (OK | BUSY | FAIL rc=<n>) and RB_MOVED (0|1).
rollback_attempt() { # $1 = request dir, $2 = LOG, $3 = message id, $4 = attempt suffix, rest = rollback.sh's argv
	local d=$1 log=$2 a last
	a=$d/rollback-attempts/$(now_epoch)-$4
	mkdir -p "$d/rollback-attempts"
	mkdir "$a" || die busy "attempt $a exists"
	echo "$3" >"$a/message"
	echo "$ST_OPS_IDENT" >"$a/by"
	# The owner's emergency command (st-ops-emergency volver): no chat message signs it, the owner at the host does.
	[[ $4 == emergency ]] && touch "$a/emergency"
	shift 4
	[[ ${1-} == --auto ]] && touch "$a/auto"
	trap '' HUP
	set +e
	(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC bash bin/rollback.sh "$@" </dev/null 2>&1) | tee -p "$a/out"
	STEP_RC=${PIPESTATUS[0]}
	set -e
	last=$(tail -n 1 "$a/out")
	if [[ ! $last =~ ^RESULT\ rollback\ (OK|FAIL|USAGE|BUSY)\ rc=[0-9]+$ ]]; then
		echo "st-ops: RESULT rollback FAIL rc=$STEP_RC (the kit printed no RESULT line)"
		((STEP_RC != 0)) || STEP_RC=1
	fi
	if ((STEP_RC == 0)) && [[ $last =~ \ OK\ rc=0$ ]]; then RB_OUTCOME=OK; else RB_OUTCOME="FAIL rc=$STEP_RC"; fi
	((STEP_RC == 3)) && [[ $last =~ \ BUSY\ rc=3$ ]] && RB_OUTCOME=BUSY
	echo "$RB_OUTCOME" >"$a/outcome"
	now_epoch >"$a/at"
	RB_MOVED=0
	if [[ -e $log/rollback-started.txt ]]; then
		RB_MOVED=1
		mv -T "$a" "$d/rollback"
		[[ -e $d/closed || -e $d/cancelled ]] || echo "rolled-back" >"$d/closed"
	fi
}

# The release's pre-deploy backup restored for real and migrated, twice, with the ACP invariants (the kit's
# bin/restore-test.sh): what a release with a migration proves on production's rows before its deploy. It writes
# nothing of production, so no approval; it runs as root and fills the disk for a while (the kit measures its floor
# first: RESTORE_TEST_MIN_FREE_GIB in the kit's host.conf), so it is a write verb, under the lock. While the request
# is active, after backup OK and before acceptance (06 removes the backup from the host); repeatable, the last run
# counts (steps/restore-test, its output steps/restore-test.out; `result <id> restore-test`).
verb_restore_test() {
	(($# == 1)) || die usage "restore-test <id>"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	with_lock
	open_request "$1"
	[[ $(step_outcome "$D" backup) == OK ]] || die order "backup has not finished OK: there is no backup to restore"
	[[ $(step_outcome "$D" acceptance) == NONE ]] || die order "acceptance already ran: the backup is no longer on the host"
	assert_request_inputs "$D"
	set +e
	(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC bash bin/restore-test.sh "$(<"$D/log")" </dev/null 2>&1) | tee -p "$D/steps/restore-test.out"
	STEP_RC=${PIPESTATUS[0]}
	set -e
	if ((STEP_RC == 0)) && [[ $(tail -n 1 "$D/steps/restore-test.out") == "RESULT restore-test OK rc=0" ]]; then
		echo OK >"$D/steps/restore-test"
	else
		((STEP_RC != 0)) || STEP_RC=1
		echo "FAIL rc=$STEP_RC" >"$D/steps/restore-test"
	fi
	# The last run counts for the evidence too: one without it takes the earlier one away.
	if record_evidence "$D"; then
		echo "st-ops: rollback evidence recorded: the previous image boots on the migrated copy"
		echo "Owner (optional, before deploy): to let the chain roll back by itself a backend that does not come back:"
		echo "                  a chat message to the operator saying: OK $(approval_code "$D/request.txt")-auto-rollback"
		echo "Operator:         ssh st-ops auto-rollback $1 <id of that message>"
	else
		echo "st-ops: no rollback evidence from this run: the automatic rollback is not offered for this release"
	fi
	return "$STEP_RC"
}

# The owner enables, before the deploy, the chain's automatic rollback of a backend that does not come back — only
# for a release whose restore-test left its evidence (record_evidence), and with its own code
# `r<N>-<sha7>-auto-rollback`, written after that evidence: the OK that approved the deploy never enables it. The
# record auto-rollback/ keeps the evidence it was given; the chain uses it only while the release's evidence is still
# that one (a later restore-test without it, or with another, disables it).
verb_auto_rollback() {
	(($# == 2)) || die usage "auto-rollback <id> <message id>   (the owner's chat message: OK <release code>-auto-rollback)"
	approval_gate "$2"
	local code tmp
	with_lock
	open_request "$1"
	[[ -e $D/approved ]] || die approval "request not approved by the owner"
	[[ -e $D/auto-rollback ]] && die order "the automatic rollback is already enabled for this request"
	[[ $(step_outcome "$D" deploy) == NONE ]] || die order "deploy already ran: the automatic rollback is enabled before it"
	[[ -f $D/steps/rollback-evidence && -f $D/steps/rollback-evidence.at ]] ||
		die evidence "this release has no rollback evidence (restore-test: the previous image on the migrated copy): the automatic rollback is not offered"
	assert_request_inputs "$D"
	code=$(approval_code "$D/request.txt") || die request "request $1 names no release or target"
	code+=-auto-rollback
	owner_signs "$2" "$ST_OPS_AGENT" "$code" "$(<"$D/steps/rollback-evidence.at")" ||
		die approval "message $2 is not the owner's \"OK $code\" to $ST_OPS_AGENT, written after the evidence and never used"
	tmp=$(mktemp -d "$D/auto-rollback.XXXXXX")
	echo "$2" >"$tmp/message"
	echo "$ST_OPS_IDENT" >"$tmp/by"
	now_epoch >"$tmp/at"
	cp "$D/steps/rollback-evidence" "$tmp/evidence"
	mv -T "$tmp" "$D/auto-rollback"
	echo "auto-rollback enabled for $1 by the owner's message $2: if the backend does not come back after the deploy, the chain rolls it back and notifies"
}

# ── Verbs with the owner's approval: close, kit-update, session-image, settle, cleanup ──
# Each one's code names the act (approval_code_ok in the kit): `r<N>-<sha7>-close`, `kit-<sha7>`, `img-<sha7>`,
# `r<N>-<sha7>-settle`, `clean-<12 hex>`. The ones that belong to no request keep their record under ops/
# (`<UTC>-<verb>/`: message, by, out, outcome), where message_used finds their message too. None takes a free
# command, and there is no dry run: the plan of a cleanup is the list itself.

# A record of a verb that belongs to no request. Prints its directory.
ops_record() { # $1 = verb
	local r
	mkdir -p "$ST_OPS_STATE/ops"
	r=$ST_OPS_STATE/ops/$(date -u -d "@$(now_epoch)" +%Y%m%dT%H%M%SZ)-$1
	mkdir "$r" || die busy "record $r exists"
	echo "$r"
}
# Runs the kit's bin/<script> with the args into record dir $1 (out, outcome, at); sets STEP_RC. The output goes to
# the caller as it comes; a run without its RESULT line is FAIL.
kit_into() { # $1 = record dir, $2 = script, $3 = RESULT name, rest = args
	local r=$1 sc=$2 name=$3 last
	shift 3
	trap '' HUP
	set +e
	(cd "$ST_OPS_KIT" && ST_KIT_ETC=$ST_OPS_KIT_ETC bash "bin/$sc" "$@" </dev/null 2>&1) | tee -p "$r/out"
	STEP_RC=${PIPESTATUS[0]}
	set -e
	last=$(tail -n 1 "$r/out")
	if ((STEP_RC == 0)) && [[ $last == "RESULT $name OK rc=0" ]]; then echo OK >"$r/outcome"; else
		[[ $last =~ ^RESULT\ $name\ (OK|FAIL|USAGE|BUSY)\ rc=[0-9]+$ ]] || echo "st-ops: RESULT $name FAIL rc=$STEP_RC (the kit printed no RESULT line)"
		((STEP_RC != 0)) || STEP_RC=1
		echo "FAIL rc=$STEP_RC" >"$r/outcome"
	fi
	now_epoch >"$r/at"
}
# The owner signs an act of no request: an OK not older than REQUEST_TTL (one written long ago approves nothing now).
owner_signs_now() { # $1 = message id, $2 = code
	owner_signs "$1" "$ST_OPS_AGENT" "$2" "$(($(now_epoch) - REQUEST_TTL))" ||
		die approval "message $1 is not the owner's \"OK $2\" to $ST_OPS_AGENT, of the last ${REQUEST_TTL}s and never used"
}
approval_gate() { # $1 = message id: what every verb of this section checks before it looks at anything else
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	is_msg_id "$1" || die usage "invalid message id"
	[[ -n $ST_OPS_AGENT ]] || die message "identity $ST_OPS_IDENT has no agent: only an agent's owner can approve to it"
}
# A commit the host may build or move the kit to: on main's first parent, CI green (the required checks, «Kit checks»
# included), fetched into st-ops's own mirror.
main_commit_ok() { # $1 = sha40
	local ci
	mirror_fetch
	mirror cat-file -e "$1^{commit}" 2>/dev/null || die provenance "$1 is not in $REPO_URL"
	on_main "$1" || die provenance "$1 is not on main's first-parent history"
	ci=$(ci_green "$1") || die ci "CI is not green on $1: $(tr '\n' ' ' <<<"$ci")"
}

# The release whose rollback may still be needed: the newest request whose deploy ran. "Closed" = the owner closed it
# (release-closed/) or it was rolled back (rollback/: there is nothing left to go back to).
last_deployed_request() {
	local d last=''
	for d in "$ST_OPS_STATE"/requests/*/; do
		[[ -f $d/request.txt && $(step_outcome "${d%/}" deploy) != NONE ]] && last=${d%/}
	done
	[[ -n $last ]] && echo "$last"
}
release_state() { # $1 = that request's dir; prints rolled-back | closed | open (kit-update and status read it here)
	if [[ -e $1/rollback ]]; then echo rolled-back
	elif [[ -e $1/release-closed ]]; then echo closed
	else echo open; fi
}

# The owner's "I will not go back": after it, no rollback of this release, and the kit may move (kit-update). A
# request that is not active any more (closed, cancelled, expired) and whose deploy ran; once.
verb_close() {
	(($# == 2)) || die usage "close <id> <message id>   (the owner's chat message: OK <release code>-close)"
	approval_gate "$2"
	is_request_id "$1" || die usage "invalid request id"
	local d code r
	with_lock
	d=$(request_dir "$1")
	[[ -f $d/request.txt ]] || die request "no such request"
	[[ -e $d/release-closed ]] && die order "the owner already closed this release"
	[[ $(request_state "$d") != active ]] || die order "request $1 is active: finish or cancel it first"
	any_running "$d" && die order "a step's outcome is still unknown (RUNNING): settle it first"
	[[ $(step_outcome "$d" deploy) != NONE ]] || die order "deploy did not run for this request: there is no release to close"
	code=$(approval_code "$d/request.txt") || die request "request $1 names no release or target"
	code+=-close
	owner_signs "$2" "$ST_OPS_AGENT" "$code" "$(request_field "$d/request.txt" created-epoch)" ||
		die approval "message $2 is not the owner's \"OK $code\" to $ST_OPS_AGENT, written after the proposal and never used"
	r=$(mktemp -d "$d/release-closed.XXXXXX")
	echo "$2" >"$r/message"
	echo "$ST_OPS_IDENT" >"$r/by"
	now_epoch >"$r/at"
	mv -T "$r" "$d/release-closed"
	echo "closed release $(request_field "$d/request.txt" release) ($1) by the owner's message $2: no rollback of it from now on; the kit may move"
}

# The kit forward to commit <sha> of main (CI green, «Kit checks» included), with the owner's OK kit-<sha7>. Refused
# while the last release is not closed: its LOG is bound to the kit commit it was made with (no rollback with another
# kit), so moving the kit would leave it without its way back. Never backwards, never with a request active. The clone
# is root's and nobody else's (load_conf): git fetches main from st-ops's own mirror and checks the commit out.
verb_kit_update() {
	(($# == 2)) || die usage "kit-update <sha40> <message id>   (the owner's chat message: OK kit-<sha7>)"
	approval_gate "$2"
	is_sha "$1" || die usage "invalid commit (40 hex)"
	local d id from r
	with_lock
	id=$(active_request) && die pending "request $id is active"
	if d=$(last_deployed_request) && [[ $(release_state "$d") == open ]]; then
		die open "the last release ($(basename "$d")) is not closed: its rollback is bound to this kit; the owner closes it first (close $(basename "$d") <message>, OK $(approval_code "$d/request.txt")-close)"
	fi
	from=$(kit_head) && is_sha "$from" || die kit "cannot read the kit's commit"
	[[ $from != "$1" ]] || die order "the kit is already at $1"
	main_commit_ok "$1"
	mirror merge-base --is-ancestor "$from" "$1" || die order "$1 does not descend from the kit's commit ${from:0:12}: the kit only moves forward"
	owner_signs_now "$2" "kit-${1:0:7}"
	r=$(ops_record kit-update)
	echo "$2" >"$r/message"
	echo "$ST_OPS_IDENT" >"$r/by"
	echo "$from" >"$r/from"
	echo "$1" >"$r/to"
	local kg=(env GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.fsmonitor=false -C "$KIT_CLONE")
	if "${kg[@]}" fetch -q --no-tags "$ST_OPS_STATE/mirror.git" '+refs/heads/main:refs/st-ops/main' &&
		"${kg[@]}" checkout -q --detach "$1" && [[ $(kit_head) == "$1" ]] &&
		[[ -z $("${kg[@]}" status --porcelain --untracked-files=all -- ops) ]]; then
		echo OK >"$r/outcome"
		echo "kit: ${from:0:12} -> ${1:0:12} (record $r)"
	else
		echo "FAIL" >"$r/outcome"
		die kit "the kit did not end clean at $1 (now $(kit_head || echo '?')): root reviews it (record $r)"
	fi
	now_epoch >"$r/at"
}

# The session image rebuilt from commit <sha> of main by the repo's gated path (the kit's bin/session-image.sh runs
# that commit's scripts/build-session-image.sh), with the owner's OK img-<sha7>. Not while a request is active: 01
# and 05 compare the session image of a deploy.
# The repo's workflow that builds and smokes the session image, and its job branch protection requires: facts of the
# repo (.github/workflows/session-image.yml), not of the host.
SESSION_IMAGE_WORKFLOW=.github/workflows/session-image.yml
SESSION_IMAGE_CHECK="Session image gate"
verb_session_image() {
	(($# == 2)) || die usage "session-image <sha40> <message id>   (the owner's chat message: OK img-<sha7>)"
	approval_gate "$2"
	is_sha "$1" || die usage "invalid commit (40 hex)"
	local id r
	with_lock
	id=$(active_request) && die pending "request $id is active"
	main_commit_ok "$1"
	# The image's own proof: ci.yml does not build it. Session Image's gate on main is green when that commit's smoke
	# passed or none of its inputs changed since the commit before (whose gate covered them).
	local ci
	ci=$(ci_green "$1" "$SESSION_IMAGE_WORKFLOW" "$SESSION_IMAGE_CHECK") ||
		die ci "the session image is not proven on $1: $(tr '\n' ' ' <<<"$ci")"
	owner_signs_now "$2" "img-${1:0:7}"
	r=$(ops_record session-image)
	echo "$2" >"$r/message"
	echo "$ST_OPS_IDENT" >"$r/by"
	echo "$1" >"$r/commit"
	kit_into "$r" session-image.sh session-image "$1"
	return "$STEP_RC"
}

# A step that died without its outcome (RUNNING: the host rebooted, the unit was killed) closed as FAIL, with the
# owner's OK r<N>-<sha7>-settle, only once the host shows it is not running: under the st-ops lock no other verb runs
# (an attached step runs inside one), no process of a kit step is alive, and the unit of a detached step is not active.
# It never retries and changes nothing but the record: the request closes `failed <step>`.
verb_settle() {
	(($# == 2)) || die usage "settle <id> <message id>   (the owner's chat message: OK <release code>-settle)"
	approval_gate "$2"
	is_request_id "$1" || die usage "invalid request id"
	local d s code rel steps=() r
	with_lock
	d=$(request_dir "$1")
	[[ -f $d/request.txt ]] || die request "no such request"
	for s in preflight "${STEP_ORDER[@]}"; do [[ $(step_outcome "$d" "$s") == RUNNING ]] && steps+=("$s"); done
	((${#steps[@]})) || die order "no step of request $1 is RUNNING: there is nothing to settle"
	pgrep -f "$ST_OPS_KIT_PROC_RE" >/dev/null 2>&1 && die order "a process of a kit step is still alive: not settled"
	rel=$(request_field "$d/request.txt" release)
	for s in "${steps[@]}"; do
		if [[ $STEP_DETACHED == *" $s "* ]] && systemctl is-active --quiet "st-kit-$rel-$(step_result_name "$s")"; then
			die order "unit st-kit-$rel-$(step_result_name "$s") is still active: $s is running, not settled"
		fi
	done
	code=$(approval_code "$d/request.txt") || die request "request $1 names no release or target"
	code+=-settle
	owner_signs "$2" "$ST_OPS_AGENT" "$code" "$(request_field "$d/request.txt" created-epoch)" ||
		die approval "message $2 is not the owner's \"OK $code\" to $ST_OPS_AGENT, written after the proposal and never used"
	r=$(mktemp -d "$d/settled.XXXXXX")
	echo "$2" >"$r/message"
	echo "$ST_OPS_IDENT" >"$r/by"
	now_epoch >"$r/at"
	printf '%s\n' "${steps[@]}" >"$r/steps"
	mv -T "$r" "$d/settled"
	for s in "${steps[@]}"; do echo "FAIL settled by the owner (message $2)" >"$d/steps/$s"; done
	settle "$d"
	echo "settled $1: ${steps[*]} FAIL by the owner's message $2; the request is $(request_state "$d")"
	# A deploy unit that died after its `up` leaves the new image running under a `failed deploy`.
	[[ " ${steps[*]} " == *" deploy "* ]] && echo "st-ops: check with status which image runs; if it is the new one, rollback $1 is still there"
	return 0
}
# What a kit step's process looks like (st-ops runs them as `bash bin/0N-….sh`, and 02b/04 as units of
# `/bin/bash <kit>/bin/0N-….sh --detached-child`).
ST_OPS_KIT_PROC_RE='bash .*bin/0[0-9][a-z0-9-]*\.sh'

# The kit's bin/cleanup.sh plan: the list of leftovers with their size and its id (12 hex of its sha256). Kept under
# ops/cleanup-plans/<id> so that `cleanup` approves exactly the list the owner saw.
verb_cleanup_plan() {
	(($# == 0)) || die usage "cleanup-plan   (no arguments)"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	local id r p
	with_lock
	id=$(active_request) && die pending "request $id is active"
	r=$(ops_record cleanup-plan)
	echo "$ST_OPS_IDENT" >"$r/by"
	kit_into "$r" cleanup.sh cleanup plan
	((STEP_RC == 0)) || return "$STEP_RC"
	p=$(sed -n 's/^PLAN=//p' "$r/out" | tail -n 1)
	[[ $p == none ]] && { echo "st-ops: nothing to clean"; return 0; }
	[[ $p =~ ^[0-9a-f]{12}$ ]] || die cleanup "the kit printed no plan id"
	mkdir -p "$ST_OPS_STATE/ops/cleanup-plans"
	{ now_epoch; cat "$r/out"; } >"$ST_OPS_STATE/ops/cleanup-plans/$p"
	echo "Owner:            a chat message to the operator saying: OK clean-$p"
	echo "Operator:         ssh st-ops cleanup $p <id of that message>"
}

# Exactly that list removed (the kit computes it again and refuses another one), with the owner's OK clean-<plan>.
verb_cleanup() {
	(($# == 2)) || die usage "cleanup <plan> <message id>   (the owner's chat message: OK clean-<plan>)"
	approval_gate "$2"
	[[ $1 =~ ^[0-9a-f]{12}$ ]] || die usage "invalid plan (12 hex)"
	local id f r
	with_lock
	id=$(active_request) && die pending "request $id is active"
	f=$ST_OPS_STATE/ops/cleanup-plans/$1
	[[ -f $f ]] || die cleanup "no plan $1 (run cleanup-plan)"
	owner_signs "$2" "$ST_OPS_AGENT" "clean-$1" "$(head -n 1 "$f")" ||
		die approval "message $2 is not the owner's \"OK clean-$1\" to $ST_OPS_AGENT, written after the plan and never used"
	r=$(ops_record cleanup)
	echo "$2" >"$r/message"
	echo "$ST_OPS_IDENT" >"$r/by"
	echo "$1" >"$r/plan"
	kit_into "$r" cleanup.sh cleanup apply "$1"
	return "$STEP_RC"
}

# Which st-ops runs: the installed programs (ST_OPS_LIB) as git blobs, looked up in st-ops's mirror of main (as of
# its last fetch; status does not fetch): the newest first-parent commit of main whose three files are exactly these.
ST_OPS_FILES=(ops/st-ops/bin/st-ops-dispatch ops/st-ops/bin/st-ops-root ops/st-ops/lib/st-ops-lib.sh)
st_ops_version() {
	local p f want='' c got first='' fetched
	[[ -d $ST_OPS_STATE/mirror.git ]] || { echo "unknown (no mirror of main yet: propose or nightly-status fetch it)"; return 0; }
	for p in "${ST_OPS_FILES[@]}"; do
		f=$ST_OPS_LIB/${p##*/}
		[[ -f $f ]] || { echo "unknown (no $f)"; return 0; }
		want+="$(mirror hash-object --no-filters -- "$f") $p"$'\n'
	done
	fetched=$(date -u -r "$ST_OPS_STATE/mirror.git/FETCH_HEAD" +%FT%TZ 2>/dev/null || echo never)
	for c in $(mirror rev-list --first-parent -n 2000 refs/heads/main -- "${ST_OPS_FILES[@]}" 2>/dev/null); do
		[[ -n $first ]] || first=$c
		got=$(mirror ls-tree --full-tree "$c" -- "${ST_OPS_FILES[@]}" | awk '{ print $3 " " $4 }')
		if [[ $got$'\n' == "$want" ]]; then
			if [[ $c == "$first" ]]; then echo "$c (main's latest st-ops as of $fetched)"
			else echo "$c (main has a newer st-ops, ${first:0:12}, as of $fetched)"; fi
			return 0
		fi
	done
	echo "unknown (the installed files are no commit of main as of $fetched; lib blob $(mirror hash-object --no-filters -- "$ST_OPS_LIB/st-ops-lib.sh" | cut -c1-12))"
}

# ── The lab: lab up|run|down <name> [<sha>] ──
# The kit's bin/lab.sh (ops/kit/README.md): a backup restored into a lab of its own on this host, the release's
# rehearsal there (migration, the previous image on the new schema, the restore) and its removal — every object named
# stlab-<name>… and labelled with it, nothing else touched. No approval: it writes nothing of production. st-ops keeps
# the register, labs/<name>/ (by, at, and one record per run), from `up` until a `down` that ended OK, and with it
# the rules the kit cannot see: one lab at a time, none while a production request is active, and no production
# request (propose, step) while one is open — a lab on this host once made a production check fail.
ST_LAB_BASE=/var/tmp   # where the kit puts a lab (lib/lab.sh LAB_BASE): status reads its size there
LAB_NAME_RE='^[a-z0-9]{1,12}$'
open_lab() {
	local d
	for d in "$ST_OPS_STATE"/labs/*/; do [[ -d $d ]] && { basename "$d"; return 0; }; done
	return 1
}
lab_line() { # $1 = name
	local at size
	at=$(cat "$ST_OPS_STATE/labs/$1/at" 2>/dev/null) && [[ $at =~ ^[0-9]+$ ]] || at=0
	size=$(du -sh "$ST_LAB_BASE/stlab-$1" 2>/dev/null | cut -f1) || size=''
	echo "$1 · open since $(date -u -d "@$at" +%FT%TZ) ($((($(now_epoch) - at) / 3600)) h) · ${size:-?} in $ST_LAB_BASE/stlab-$1"
}
no_open_lab() {
	local n
	n=$(open_lab) || return 0
	die lab "lab $(lab_line "$n") is open: close it first (lab down $n)"
}
verb_lab() {
	local use="lab up <name> | lab run <name> <sha40> | lab down <name>   (name: 1-12 of a-z 0-9)"
	(($# == 2 || $# == 3)) || die usage "$use"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	local mode=$1 n=$2 id tmp r
	[[ $n =~ $LAB_NAME_RE ]] || die usage "$use"
	case $mode in
	up | down) (($# == 2)) || die usage "$use" ;;
	run) (($# == 3)) && is_sha "$3" || die usage "$use" ;;
	*) die usage "$use" ;;
	esac
	with_lock
	case $mode in
	up)
		id=$(active_request) && die pending "request $id is active: no lab while a production request is"
		no_open_lab
		mkdir -p "$ST_OPS_STATE/labs"
		tmp=$(mktemp -d "$ST_OPS_STATE/labs/.new.XXXXXX")
		echo "$ST_OPS_IDENT" >"$tmp/by"
		now_epoch >"$tmp/at"
		mv -T "$tmp" "$ST_OPS_STATE/labs/$n"
		;;
	run)
		[[ -d $ST_OPS_STATE/labs/$n ]] || die lab "no lab $n is open (lab up $n)"
		id=$(active_request) && die pending "request $id is active: no lab while a production request is"
		main_commit_ok "$3"
		;;
	down) mkdir -p "$ST_OPS_STATE/labs/$n" ;; # a lab st-ops lost track of is closed the same way: the kit removes only its own
	esac
	r=$ST_OPS_STATE/labs/$n/$(date -u -d "@$(now_epoch)" +%Y%m%dT%H%M%SZ)-$mode
	mkdir "$r" || die busy "record $r exists"
	echo "$ST_OPS_IDENT" >"$r/by"
	kit_into "$r" lab.sh lab "$mode" "$n" "${@:3}"
	if [[ $mode == down ]]; then
		if ((STEP_RC == 0)); then
			mkdir -p "$ST_OPS_STATE/labs-closed"
			mv -T "$ST_OPS_STATE/labs/$n" "$ST_OPS_STATE/labs-closed/$n-$(date -u -d "@$(now_epoch)" +%Y%m%dT%H%M%SZ)"
			echo "st-ops: lab $n closed; production requests may run again"
		else
			echo "st-ops: lab $n is still open: what the kit kept is above (root reviews it)"
		fi
	fi
	return "$STEP_RC"
}

# ── The owner's emergency command on the host: estado, reiniciar, volver, restaurar ──
# What the owner runs over SSH into the host when Shared Terminal does not answer: no backend, no agent, no chat. Its
# own program (bin/st-ops-emergency), reached by one sudo line of the owner's that the README writes out and nothing in
# this repo installs: it is not a verb of the st-ops account and takes no key — whoever runs it is root by sudo. One
# word of four, nothing else: no free command, no path of the caller. Each one is what already exists: the app
# container's restart, the kit's bin/rollback.sh of the last deployed release (recorded like the verb `rollback`), and
# the backend's `npm run restore` exactly as docs/DEPLOYMENT.md writes it. The two that change production's code or
# data ask for a written confirmation on a terminal, never from a pipe; the three that change something take the
# st-ops lock and refuse while a deploy unit runs: never under a step, a verb or the chain. Its words are Spanish: the
# owner reads them, under pressure, on a phone's SSH client.
EMERGENCY_VERBS=" estado reiniciar volver restaurar "
EM_POLL=2               # seconds between two /health reads after a restart or a restore
EM_TRIES=60             # how many: 120 s, as the kit's rollback.sh waits
EM_ANSWER_TIMEOUT=300   # seconds the confirmation waits for the owner
em_tty() { [[ -t 0 ]]; }   # the tests stand in for a terminal

# One `KEY=value` line of the kit's host.conf, by regex, never sourced (as load_host_conf).
host_key() { # $1 = key, $2 = value regex
	local f=$ST_OPS_KIT_ETC/host.conf v
	[[ -f $f && ! -L $f && $(grep -c "^$1=" "$f") == 1 ]] || return 1
	v=$(grep "^$1=" "$f")
	v=${v#*=}; v=${v#\"}; v=${v%\"}
	[[ $v =~ $2 ]] || return 1
	echo "$v"
}

# The app container as it is, running or not: EM_IMAGE, EM_STATE and WR (the source of its workspaces mount).
em_app() {
	local facts
	EM_IMAGE='' EM_STATE='' WR=''
	facts=$(docker inspect --format "{{.Image}}|{{.State.Status}}|{{range .Mounts}}{{if eq .Destination \"$APP_WORKSPACES\"}}{{.Source}}{{end}}{{end}}" \
		"$APP_CONTAINER" 2>/dev/null) || return 1
	IFS='|' read -r EM_IMAGE EM_STATE WR <<<"$facts"
	[[ $EM_IMAGE =~ ^sha256:[0-9a-f]{64}$ && $EM_STATE =~ ^[a-z]{1,20}$ ]] || { EM_IMAGE='' EM_STATE='' WR=''; return 1; }
	is_abs_path "$WR" || WR=''
}
# The backend's /health on the loopback port it publishes (the kit's own check: 01, 05, rollback.sh).
em_health() {
	local port
	port=$(docker inspect --format '{{with index .NetworkSettings.Ports "3001/tcp"}}{{(index . 0).HostPort}}{{end}}' "$APP_CONTAINER" 2>/dev/null) || return 1
	[[ $port =~ ^[0-9]{1,5}$ ]] || return 1
	[[ $(curl -sf --max-time 5 "http://localhost:$port/health" 2>/dev/null) == '{"ok":true}' ]]
}
em_wait_health() {
	local i
	for ((i = 0; i < EM_TRIES; i++)); do
		em_health && return 0
		sleep "$EM_POLL"
	done
	return 1
}

# Nothing of st-ops runs: its lock is free (a step, a verb, the chain hold it) and no deploy unit is active (02b and 04
# run as st-kit-* units outside the lock). Unreadable is not "nothing": systemctl failing refuses too.
em_quiet() {
	local u
	exec 9>"$ST_OPS_STATE/st-ops.lock"
	flock -n 9 || die busy "otra operación de st-ops está corriendo (un paso, un verbo o la cadena): no se tocó nada; probá de nuevo en unos minutos (estado)"
	u=$(systemctl list-units --plain --no-legend --state=active 'st-kit-*' 'st-ops-chain-*' 2>/dev/null) ||
		die busy "no se pudo leer si hay un paso de deploy corriendo (systemctl): no se tocó nada"
	[[ -z $u ]] || die busy "hay un paso de deploy corriendo ($(awk '{print $1}' <<<"$u" | paste -sd' ')): no se tocó nada"
	local d
	for d in "$ST_OPS_STATE"/requests/*/; do
		[[ -f $d/request.txt ]] && any_running "${d%/}" &&
			die busy "un paso del pedido $(basename "$d") sigue sin resultado (RUNNING): no se tocó nada"
	done
	return 0
}

# The owner types the exact text, on the terminal; anything else changes nothing.
em_confirm() { # $1 = the text
	local a=''
	em_tty || die confirm "esta orden se confirma escribiendo en la terminal, no desde un pipe: no se tocó nada"
	printf 'Para seguir, escribí exactamente: %s\n> ' "$1"
	read -r -t "$EM_ANSWER_TIMEOUT" a || true
	echo
	[[ $a == "$1" ]] || die confirm "no coincide: no se tocó nada"
}

# The newest verified backup still on the host, by its manifest's time: the nightly's last published one (its
# status.json: compared with the NAS's checksums before its marker) and each release's pre-deploy backup that 02
# verified (backup-verified in its LOG). Sets EM_BK (host path), EM_BK_FROM and EM_BK_T.
em_backup() {
	local d log n
	EM_BK='' EM_BK_FROM='' EM_BK_T=0
	[[ -n $WR && -d $WR/.backups && ! -L $WR/.backups ]] || return 1
	if [[ -n $NIGHTLY_STATUS && -f $NIGHTLY_STATUS && ! -L $NIGHTLY_STATUS ]]; then
		n=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("lastPublished") or "")' "$NIGHTLY_STATUS" 2>/dev/null) || n=''
		[[ $n =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z$ ]] && em_candidate "$WR/.backups/$n" "el backup nocturno, publicado en el NAS"
	fi
	for d in "$ST_OPS_STATE"/requests/*/; do
		log=$(request_log "${d%/}") || continue
		[[ -e $log/backup-verified && -f $log/backup-dir.txt ]] || continue
		em_candidate "$(<"$log/backup-dir.txt")" "el backup previo al deploy de $(request_field "${d%/}/request.txt" release), verificado por el paso 02"
	done
	[[ -n $EM_BK ]]
}
em_candidate() { # $1 = host path, $2 = where it comes from
	local p=$1 t
	[[ ${p%/*} == "$WR/.backups" && ${p##*/} =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$ && -d $p && ! -L $p && -f $p/manifest.json && ! -L $p/manifest.json ]] || return 0
	t=$(stat -c %Y "$p/manifest.json")
	((t > EM_BK_T)) || return 0
	EM_BK=$p EM_BK_FROM=$2 EM_BK_T=$t
}

# Is the kit at the commit of em_rollback_target's request? Its rollback is bound to that commit: `volver` refuses
# otherwise, and `estado` must not promise it. Sets EM_RB_HEAD, and EM_RB_WHY when not.
em_rollback_kit() {
	EM_RB_HEAD=$(request_field "$EM_RB_D/request.txt" kit-head) || EM_RB_HEAD=''
	[[ -n $EM_RB_HEAD && $(kit_head) == "$EM_RB_HEAD" ]] && return 0
	EM_RB_WHY="el kit ya no es el de esa release: el pedido $(basename "$EM_RB_D") está atado al commit ${EM_RB_HEAD:0:12}"
	return 1
}

# Where `volver` goes, or why it cannot: the newest release st-ops deployed, not rolled back, not closed. Sets
# EM_RB_D, EM_RB_CODE, EM_RB_LINE, or EM_RB_WHY.
em_rollback_target() {
	local d id
	EM_RB_D='' EM_RB_CODE='' EM_RB_LINE='' EM_RB_WHY=''
	d=$(last_deployed_request) || { EM_RB_WHY="st-ops no desplegó ninguna release en este host"; return 1; }
	id=$(basename "$d")
	[[ -e $d/rollback ]] && { EM_RB_WHY="la release del pedido $id ya volvió atrás ($(<"$d/rollback/outcome"))"; return 1; }
	[[ -e $d/release-closed ]] && { EM_RB_WHY="la persona cerró la release del pedido $id: ya no tiene vuelta atrás"; return 1; }
	EM_RB_CODE=$(approval_code "$d/request.txt") || { EM_RB_WHY="el pedido $id no nombra su release"; return 1; }
	EM_RB_CODE+=-rollback
	EM_RB_D=$d
	EM_RB_LINE="$(request_field "$d/request.txt" release) (pedido $id) a la imagen protegida $(data_value "$(data_file "$d")" FROM_IMAGE '^sha256:[0-9a-f]{64}$' | cut -c8-19 || echo '?') (commit $(request_field "$d/request.txt" from | cut -c1-7))"
}

em_estado() {
	local d last='' rc=0
	if em_app; then echo "contenedor: $APP_CONTAINER $EM_STATE · imagen ${EM_IMAGE:7:12}"
	else echo "contenedor: $APP_CONTAINER no se pudo leer (docker inspect)"; fi
	if em_health; then echo "backend: responde (/health)"; else echo "backend: NO responde (/health)"; rc=1; fi
	for d in "$ST_OPS_STATE"/requests/*/; do [[ -f $d/request.txt ]] && last=${d%/}; done
	if [[ -n $last ]]; then echo "último pedido: $(basename "$last") $(request_state "$last")"; else echo "último pedido: ninguno"; fi
	if em_rollback_target && em_rollback_kit; then echo "volver: posible, $EM_RB_LINE"; else echo "volver: no disponible ($EM_RB_WHY)"; fi
	if em_backup; then echo "último backup verificado en el host: ${EM_BK##*/} · $(date -u -d "@$EM_BK_T" +%FT%TZ) · $EM_BK_FROM"
	else echo "último backup verificado en el host: ninguno"; fi
	if [[ -n $NIGHTLY_STATUS && -n $NIGHTLY_MAX_AGE && -f $NIGHTLY_STATUS && ! -L $NIGHTLY_STATUS ]] &&
		d=$(python3 -I -c "$FILTER_PY" nightly "$NIGHTLY_STATUS" "$(now_epoch)" "$NIGHTLY_MAX_AGE" 2>/dev/null); then
		echo "NAS: último publicado $(kv_field "$d" NIGHTLY_LAST_PUBLISHED || echo '?') ($(kv_field "$d" NIGHTLY_LAST_PUBLISHED_AT || echo '?')) · última corrida $(kv_field "$d" NIGHTLY_LAST_RESULT || echo '?') · fresco: $(kv_field "$d" NIGHTLY_FRESH || echo '?')"
	else echo "NAS: sin dato (NIGHTLY_STATUS de st-ops.conf ausente o ilegible)"; fi
	local paths=(/ "$ST_OPS_STATE")
	[[ -n $WR ]] && paths+=("$WR")
	echo "disco:"
	df -h --output=target,size,avail,pcent -- "${paths[@]}" 2>&1 | awk 'NR == 1 || !seen[$1]++' | sed 's/^/  /' || true
	return "$rc"
}

em_reiniciar() {
	local r rc
	em_quiet
	r=$(ops_record emergency-reiniciar)
	echo "$ST_OPS_IDENT" >"$r/by"
	echo "reiniciar: solo el contenedor $APP_CONTAINER (docker restart), nada más"
	trap '' HUP
	set +e
	docker restart -t 30 "$APP_CONTAINER" >"$r/out" 2>&1
	rc=$?
	set -e
	if ((rc != 0)); then
		echo "FAIL docker rc=$rc" >"$r/outcome"
		now_epoch >"$r/at"
		die restart "docker restart falló (rc $rc): nada más se tocó"
	fi
	if em_wait_health; then echo OK >"$r/outcome"; echo "backend: responde de nuevo"; rc=0
	else
		echo "FAIL no health" >"$r/outcome"
		echo "backend: sigue sin responder a los $((EM_TRIES * EM_POLL)) s; las otras órdenes: volver (la imagen anterior) o restaurar (los datos)"
		rc=1
	fi
	now_epoch >"$r/at"
	return "$rc"
}

# The kit's rollback.sh of the newest deployed release, as the verb `rollback` runs it (same checks before, same
# record), signed by the owner at the host instead of a chat message: with the backend down nobody can write one.
em_volver() {
	local d id log other
	em_quiet
	em_rollback_target || die order "no hay a qué volver: $EM_RB_WHY. Para volver a los datos de un backup: restaurar"
	d=$EM_RB_D id=$(basename "$EM_RB_D")
	request_state "$d" >/dev/null
	other=$(active_request) && [[ $other != "$id" ]] && die pending "el pedido $other está activo: volver atrás otra release quedaría debajo de él"
	log=$(request_log "$d") || die request "el pedido $id no tiene un LOG válido"
	request_field "$d/request.txt" kit-head >/dev/null || die request "el pedido $id no nombra su kit-head"
	em_rollback_kit || die kit "el kit no está en el commit del pedido (${EM_RB_HEAD:0:12}): su vuelta atrás está atada a ese commit. Para volver a los datos de un backup: restaurar"
	echo "volver: $EM_RB_LINE, con el rollback.sh del kit y sus mismas puertas (con el backend caído las lee del archivo de la base)."
	echo "No migra ni restaura datos: el esquema queda como lo dejó la release."
	em_confirm "$EM_RB_CODE"
	rollback_attempt "$d" "$log" host emergency "$log"
	if ((RB_MOVED)); then echo "volver: $RB_OUTCOME; el app arrancó con la imagen anterior (estado para ver si responde)"
	else echo "volver: $RB_OUTCOME antes de mover nada: el app no se tocó"; fi
	return "$STEP_RC"
}

# The newest verified backup on the host into production, by the steps docs/DEPLOYMENT.md → Backup & restore writes
# (stop the app, `npm run restore -- <dir> --force` in a container of its own, up): the backend's restore decides
# everything it checks (manifest, integrity, schema, key) before its first write.
em_dc() { (cd "$ST_DIR" && docker compose -p "$EM_PROJECT" "$@" </dev/null); }
em_into() { # $1 = record dir, rest = command: its output to the owner and to the record's out
	"${@:2}" 2>&1 | tee -p -a "$1/out"
	return "${PIPESTATUS[0]}"
}
em_restaurar() {
	local name inside r rc=0 step
	em_quiet
	em_app || die app "no se pudo leer el contenedor $APP_CONTAINER (docker inspect): no se tocó nada"
	[[ -n $WR ]] || die app "no se pudo leer WORKSPACE_ROOT del montaje de $APP_CONTAINER: no se tocó nada"
	if ! em_backup; then
		echo "restaurar: no hay en este host un backup verificado (ni el nocturno publicado ni el previo a un deploy)."
		echo "Hoja de emergencia, paso «Traer un backup del NAS»: copiar el último publicado (el que estado nombra, con su <nombre>.COMPLETE) a $WR/.backups/<nombre>/, y después restaurar otra vez."
		return 1
	fi
	name=${EM_BK##*/}
	inside=$APP_WORKSPACES/.backups/$name
	echo "último backup verificado: $name · $(date -u -d "@$EM_BK_T" +%FT%TZ) · $EM_BK_FROM"
	echo "Se pierde todo lo escrito después del $(date -u -d "@$EM_BK_T" '+%F a las %H:%M UTC'): mensajes, tareas, sesiones y cambios de"
	echo "configuración. Reemplaza la base entera; la de ahora queda al lado (db.sqlite.replaced-<fecha>) y no se borra sola;"
	echo "los workspaces se extraen encima de lo que hay. Mientras dura, el backend está detenido: las sesiones y los agentes"
	echo "no responden."
	echo "Los pasos, exactamente (docs/DEPLOYMENT.md → Backup & restore):"
	echo "  cd $ST_DIR"
	echo "  docker compose -p $EM_PROJECT stop $EM_SERVICE"
	echo "  docker compose -p $EM_PROJECT run --rm --no-deps $EM_SERVICE npm run restore -- $inside --force"
	echo "  docker compose -p $EM_PROJECT up -d $EM_SERVICE"
	em_confirm "restaurar $name"
	r=$(ops_record emergency-restaurar)
	echo "$ST_OPS_IDENT" >"$r/by"
	echo "$name" >"$r/backup"
	trap '' HUP
	set +e
	for step in stop restore up ''; do
		case $step in
		stop) em_into "$r" em_dc stop "$EM_SERVICE" ;;
		restore) em_into "$r" em_dc run --rm --no-deps "$EM_SERVICE" npm run restore -- "$inside" --force ;;
		up) em_into "$r" em_dc up -d "$EM_SERVICE" ;;
		'') break ;;
		esac || break
	done
	set -e
	if [[ -n $step ]]; then
		echo "FAIL $step" >"$r/outcome"
		now_epoch >"$r/at"
		echo "restaurar: falló en «$step» (la salida, arriba; el restore no escribe nada si algo de lo que comprueba falla). El app puede haber quedado detenido: reiniciar lo levanta (estado para ver)."
		return 1
	fi
	if em_wait_health; then echo OK >"$r/outcome"; echo "restaurar: hecho; el backend responde con los datos de $name"
	else echo "FAIL no health" >"$r/outcome"; echo "restaurar: el restore terminó pero el backend no responde a los $((EM_TRIES * EM_POLL)) s (estado)"; rc=1; fi
	now_epoch >"$r/at"
	return "$rc"
}

st_ops_emergency_main() {
	local who=${SUDO_USER:-root}
	[[ $who =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || who=unknown
	ST_OPS_IDENT=emergency:$who
	ST_OPS_VERB=emergency-invalid
	trap 'st_ops_audit "rc=$? ${ST_OPS_CODE:+code=$ST_OPS_CODE}"' EXIT
	(($# == 1)) && [[ $EMERGENCY_VERBS == *" $1 "* ]] ||
		die usage "st-ops-emergency estado | reiniciar | volver | restaurar   (una palabra, nada más)"
	ST_OPS_VERB=emergency-$1
	mkdir -p "$ST_OPS_STATE"
	chmod 0700 "$ST_OPS_STATE"
	load_conf
	load_host_conf || die conf "$HOST_WHY"
	EM_PROJECT=$(host_key COMPOSE_PROJECT '^[a-z0-9][a-z0-9_-]{0,62}$') || die conf "$ST_OPS_KIT_ETC/host.conf: need exactly one valid COMPOSE_PROJECT="
	EM_SERVICE=$(host_key APP_SERVICE '^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$') || die conf "$ST_OPS_KIT_ETC/host.conf: need exactly one valid APP_SERVICE="
	command -v docker >/dev/null || die docker "no hay docker en este host"
	STEP_RC=0
	case $1 in
	estado) em_estado ;;
	reiniciar) em_reiniciar ;;
	volver) em_volver ;;
	restaurar) em_restaurar ;;
	esac
}

# ── Verbs ────────────────────────────────────────────────────────────────

verb_help() {
	cat <<'TXT'
st-ops verbs:
  help | status                       read-only
  release-data                        read-only: the release data block (KEY=value; unknown = not readable, exit 1)
  propose                             new request; release data on stdin; prints it and its approval code
  request-text <id>                   the request as proposed
  preflight <id> [<message id>]       kit 01 with the request's data; records its LOG
  approve <id> <message id>           the owner's chat message "OK <code>" to this agent; enables the writing steps
  step <id> <step> [<message id>]     next step, in order: backup offhost rollback-proof deploy acceptance
  verify <id>                         kit 05 (read-only), after deploy OK, until the request closes; repeatable, required before acceptance
  accept-request <id> <bug>           a failed verify whose failures are all on the kit's list, or a failed acceptance after
                                      deploy and verify OK (closed included); reason on stdin; prints the code
  accept <id> <message id>            the owner's chat message "OK <that code>" to this agent; enables acceptance (verify)
                                      or makes the request an origin (acceptance); never done
  chain <id>                          after deploy: wait for it, then verify, then acceptance (step deploy starts it);
                                      notifies the owner when it ends or stops (/etc/st-ops/notify-url)
  result <id> [<step>|accept|...]     state of a request; verify/acceptance/restore-test/rollback: their output; a detached step: its .result; accept: the record
  cancel <id>                         close a request (refused while a step's outcome is unknown)
  diag <topic> [...]                  read-only: containers | units | disk | backend-log [<n>] | log <id> <file> |
                                      lab-log <file> (the open lab's: up's files or its newest run's) | lab-result
                                      (the open lab's newest `lab run`: its outcome and the end of its output)
  nightly-status                      read-only: the nightly backup's last run, and whether its script is main's
  rollback-check <id> [<message id>]  read-only: the kit's rollback gates for that request's LOG, nothing moves
  rollback <id> <message id>          the owner's chat message "OK <code>-rollback": the kit's rollback of that LOG, once
  restore-test <id>                   the request's backup restored and migrated (twice) in a throwaway dir, then the
                                      previous image on it (the evidence for an automatic rollback); repeatable;
                                      required OK (this request's last run) before deploy when the release migrates
  auto-rollback <id> <message id>     the owner's "OK <code>-auto-rollback", before deploy, only with that evidence:
                                      the chain rolls back by itself a backend that does not come back
  close <id> <message id>             the owner's "OK <code>-close": no rollback of that release from now on
  kit-update <sha> <message id>       the owner's "OK kit-<sha7>": the kit forward to that commit of main (last release closed)
  session-image <sha> <message id>    the owner's "OK img-<sha7>": the session image from that commit, by its gated script
  settle <id> <message id>            the owner's "OK <code>-settle": a RUNNING step that is provably dead, closed as FAIL
  cleanup-plan                        the host's leftovers with their size, and the plan's code
  cleanup <plan> <message id>         the owner's "OK clean-<plan>": exactly that list removed, then sessions ⊆ folders
  lab up <name>                       a lab: the newest backup restored apart, a backend of the running image on it
  lab run <name> <sha>                the rehearsal on the lab: its backup, <sha>'s boot (migration, invariants), the
                                      previous image on the new schema, the restore; one lab, no production request
  lab down <name>                     exactly what has the lab's name and label removed; production may run again
TXT
}

verb_status() {
	local img=unknown
	echo "kit-head: $(kit_head || echo '?')"
	echo "st-ops-version: $(st_ops_version)"
	if [[ -n $COMPOSE_PROJECT ]] && command -v docker >/dev/null; then
		# oneoff=False is the one label only compose's service container has: compose also writes project/service on
		# the IMAGE it builds, so any `docker run` of that image (a lab's stlab-<n>-app) inherits those two and would
		# otherwise be named here as the deployed app.
		img=$(docker ps --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --filter label=com.docker.compose.service=app \
			--filter label=com.docker.compose.oneoff=False --format '{{.Image}} {{.ID}}' 2>/dev/null | head -1) || img=unknown
	fi
	echo "deployed-app: ${img:-not running}"
	echo "write-verbs: $WRITE_VERBS"
	local n
	if n=$(open_lab); then echo "lab: $(lab_line "$n")"; else echo "lab: none"; fi
	local d last=''
	# Request ids start with their UTC time: the glob's (sorted) last one is the newest.
	for d in "$ST_OPS_STATE"/requests/*/; do [[ -d $d ]] && last=$(basename "$d"); done
	if [[ -n $last ]]; then
		d=$(request_dir "$last")
		echo "last-request: $last $(request_state "$d")$([[ -f $d/accepted/bug ]] && echo " (bug #$(<"$d/accepted/bug"))")"
	else echo "last-request: none"; fi
	if d=$(last_deployed_request); then echo "last-deployed: $(basename "$d") $(release_state "$d")"; else echo "last-deployed: none"; fi
}

verb_propose() {
	(($# == 0)) || die usage "propose   (release data on stdin)"
	local tmp from target rel sum head ci kitci now exp id d n line why
	with_lock
	id=$(active_request) && die pending "request $id is active (cancel it or finish it first)"
	no_open_lab
	mkdir -p "$ST_OPS_STATE/requests"
	local prev accepted=''
	tmp=$(mktemp "$ST_OPS_STATE/propose.XXXXXX")
	head -c 16385 >"$tmp"
	n=$(wc -c <"$tmp")
	((n > 0 && n <= 16384)) || { rm -f "$tmp"; die data "release data must be 1..16384 bytes"; }
	# ASCII only: no control bytes, no bidi or look-alike characters in a text the owner signs.
	n=$(LC_ALL=C grep -anm1 '[^[:print:]]' "$tmp" | cut -d: -f1 || true)
	[[ -z $n ]] || { rm -f "$tmp"; die data "non-ASCII or control byte at line $n (release data is ASCII)"; }
	rel=$(data_value "$tmp" RELEASE '^[1-9][0-9]{0,3}$') || { rm -f "$tmp"; die data "need exactly one RELEASE=<1-9999>"; }
	from=$(data_value "$tmp" FROM '^[0-9a-f]{40}$') || { rm -f "$tmp"; die data "need exactly one FROM=<40 hex>"; }
	# Only when this release starts where that accepted one left the checkout: otherwise it is not this one's origin.
	prev=$(last_done_request) && [[ -f $prev/accepted/bug && $(request_field "$prev/request.txt" target) == "$from" ]] &&
		accepted="$(basename "$prev") $(accepted_step "$prev") FAIL, bug #$(<"$prev/accepted/bug")"
	target=$(data_value "$tmp" TARGET '^[0-9a-f]{40}$') || { rm -f "$tmp"; die data "need exactly one TARGET=<40 hex>"; }
	data_value "$tmp" P_DIST_FILE "$P_DIST_FILE_RE" >/dev/null || { rm -f "$tmp"; die data "P_DIST_FILE must be one line naming <kit LOG>/new-image-dist-all.txt"; }
	why=$(release_data_check "$tmp") || { rm -f "$tmp"; die data "$why"; }
	sum=$(sha256sum <"$tmp" | cut -d' ' -f1)
	head=$(kit_head) && is_sha "$head" || { rm -f "$tmp"; die kit "cannot read the kit's commit"; }
	mirror_fetch
	mirror cat-file -e "$target^{commit}" 2>/dev/null || { rm -f "$tmp"; die provenance "$target is not in $REPO_URL"; }
	on_main "$target" || { rm -f "$tmp"; die provenance "$target is not on main's first-parent history"; }
	[[ $from != "$target" ]] && mirror merge-base --is-ancestor "$from" "$target" 2>/dev/null ||
		{ rm -f "$tmp"; die provenance "$target does not descend from $from (rollbacks are not st-ops verbs)"; }
	ci=$(ci_green "$target") || { rm -f "$tmp"; die ci "CI is not green on $target: $(tr '\n' ' ' <<<"$ci")"; }
	# What runs as root is the kit at kit-head: it has to be as merged and as green as the target (7P·1, #1246).
	on_main "$head" || { rm -f "$tmp"; die kit "the kit's commit $head is not on main's first-parent history"; }
	kitci=$(ci_green "$head") || { rm -f "$tmp"; die kit "CI is not green on the kit's commit $head: $(tr '\n' ' ' <<<"$kitci")"; }
	now=$(now_epoch)
	exp=$((now + REQUEST_TTL))
	id="$(date -u -d "@$now" +%Y%m%dT%H%M%SZ)-${target:0:12}"
	d=$(request_dir "$id")
	mkdir "$d" "$d/steps" || { rm -f "$tmp"; die busy "request id $id exists"; }
	chmod 0700 "$d"
	mv "$tmp" "$d/r$rel.conf"
	chmod 0600 "$d/r$rel.conf"
	{
		echo "st-ops kit request v1"
		echo "id: $id"
		echo "host: $(hostname)"
		echo "requested-by: $ST_OPS_IDENT"
		echo "release: r$rel"
		echo "release-conf-sha256: $sum"
		echo "from: $from"
		# The release this one starts from closed with its verify or acceptance FAIL accepted: said in the text the owner approves.
		[[ -n $accepted ]] && echo "from-accepted: $accepted"
		echo "target: $target"
		echo "kit-head: $head"
		echo "kit-ci:"
		while IFS= read -r line; do echo "  $line"; done <<<"$kitci"
		echo "compare: ${REPO_URL%.git}/compare/$from...$target"
		# Indented (never a `key: ` line) and printable-only: commit subjects are the operator's text.
		echo "commits (first-parent, $(mirror rev-list --first-parent --count "$from..$target")):"
		mirror log --first-parent --format='%h %s' "$from..$target" | head -100 | LC_ALL=C tr -c '[:print:]\n' '?' | sed 's/^/  /'
		echo "ci:"
		while IFS= read -r line; do echo "  $line"; done <<<"$ci"
		echo "runs-as: root (kit $ST_OPS_KIT at kit-head: preflight backup offhost rollback-proof deploy verify acceptance)"
		echo "release-conf:"
		sed 's/^/  /' "$d/r$rel.conf"
		echo "approval-valid-for: ${APPROVAL_TTL}s"
		echo "approval-code: r$rel-${target:0:7}"
		echo "created: $(date -u -d "@$now" +%FT%TZ)"
		echo "created-epoch: $now"
		echo "expires: $(date -u -d "@$exp" +%FT%TZ)"
		echo "expires-epoch: $exp"
	} >"$d/request.txt"
	chmod 0644 "$d/request.txt"
	echo "Request $id created:"
	echo "-----8<-----"
	cat "$d/request.txt"
	echo "-----8<-----"
	echo "Owner:            a chat message to the operator saying: OK r$rel-${target:0:7}"
	echo "Operator:         ssh st-ops approve $id <id of that message>"
}

verb_request_text() {
	(($# == 1)) && is_request_id "$1" || die usage "request-text <id>"
	[[ -f $(request_dir "$1")/request.txt ]] || die request "no such request"
	cat "$(request_dir "$1")/request.txt"
}

verb_preflight() {
	(($# == 1 || $# == 2)) || die usage "preflight <id> [<message id>]"
	local log rel
	with_lock
	open_request "$1"
	assert_request_inputs "$D"
	exclude_args preflight "${2:-}"
	run_step "$D" preflight "${EXCLUDE[@]}"
	[[ $KIT_OUTCOME == OK ]] || return "$STEP_RC"
	local target
	target=$(request_field "$D/request.txt" target)
	rel=$(request_field "$D/request.txt" release)
	log=$(grep -E '^LOG=' "$D/steps/preflight.out" | tail -1 || true)
	log=${log#LOG=}
	# The LOG must be the kit's own new directory for THIS target, owned by us (root), holding the request's data.
	if [[ ${log%/*} == "$ST_OPS_LOG_BASE" && ${log##*/} =~ ^st-deploy-${rel}-${target:0:7}-[0-9]{8}T[0-9]{6}Z$ &&
		-d $log && ! -L $log && $(stat -c %u "$log") == "$EUID" ]] &&
		frozen_ok "$log" "$(request_field "$D/request.txt" release-conf-sha256)" "$(request_field "$D/request.txt" kit-head)"; then
		echo "$log" >"$D/log"
		echo "st-ops: LOG recorded for $1"
	else
		echo "FAIL no valid LOG" >"$D/steps/preflight"
		echo "st-ops: preflight gave no valid LOG for this request (see README): the request is closed"
		settle "$D"
		return 1
	fi
}

verb_approve() {
	(($# == 2)) || die usage "approve <id> <message id>   (the owner's chat message: OK <approval code>)"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	is_request_id "$1" || die usage "invalid request id"
	is_msg_id "$2" || die usage "invalid message id"
	[[ -n $ST_OPS_AGENT ]] || die message "identity $ST_OPS_IDENT has no agent: only an agent's owner can approve to it"
	with_lock
	open_request "$1"
	[[ -e $D/approved ]] && die request "already approved (an approval is used once)"
	[[ -f $D/request.txt && -n $(request_field "$D/request.txt" created-epoch) ]] ||
		die request "a request proposed before the chat approval: propose it again"
	owner_approves "$2" "$D" "$ST_OPS_AGENT" ||
		die approval "message $2 is not the owner's \"OK $(approval_code "$D/request.txt")\" to $ST_OPS_AGENT written after the proposal"
	assert_request_inputs "$D"
	mkdir "$D/approved"
	now_epoch >"$D/approved/at"
	echo "$2" >"$D/approved/message"
	echo "approved $1 by the owner's message $2 for $(request_field "$D/request.txt" approval-valid-for): next step is backup"
}

verb_step() {
	(($# == 2 || $# == 3)) || die usage "step <id> <step> [<message id>]"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	local s=$2 msg=${3:-} i prev=preflight
	with_lock
	open_request "$1"
	no_open_lab
	for ((i = 0; i < ${#STEP_ORDER[@]}; i++)); do [[ ${STEP_ORDER[i]} == "$s" ]] && break; prev=${STEP_ORDER[i]}; done
	((i < ${#STEP_ORDER[@]})) || die usage "unknown step (steps: ${STEP_ORDER[*]})"
	[[ -e $D/approved ]] || die approval "request not approved by the owner"
	approval_expired "$D" && die approval "the owner's approval lapsed: propose a new request"
	# 05 compares against 01's snapshots and 06 creates test data: verify must pass between deploy and acceptance.
	[[ $s == acceptance ]] && prev=verify
	# …or its FAIL was accepted by the owner (accept): verify is frozen from then on, so it is still the one signed.
	[[ $(step_outcome "$D" "$prev") == OK || ($s == acceptance && -e $D/accepted) ]] || die order "$prev has not finished OK"
	# A release that migrates is deployed only after its restore-test passed on THIS request's backup (steps/ is the
	# request's own, and its last run counts): the host imposes it, not the operator's diligence. Anything but exactly
	# one `MIGRATION=none` counts as a migration, so unreadable data never skips the gate.
	if [[ $s == deploy ]] && [[ $(data_value "$(data_file "$D")" MIGRATION '^none$') != none ]] &&
		[[ $(cat "$D/steps/restore-test" 2>/dev/null) != OK ]]; then
		die order "the release migrates and restore-test has not finished OK for this request ($(cat "$D/steps/restore-test" 2>/dev/null || echo 'not run')): run restore-test $1 first"
	fi
	case $(step_outcome "$D" "$s") in
	NONE) ;;
	BUSY) forget_busy "$D" "$s" ;;
	*) die order "$s already ran for this request" ;;
	esac
	assert_request_inputs "$D"
	exclude_args "$s" "$msg"
	run_step "$D" "$s" "${EXCLUDE[@]}"
	settle "$D"
	if [[ $s == deploy && $KIT_OUTCOME == OK ]]; then
		chain_note "$D" "queued: waits for deploy, then verify, then acceptance"
		if chain_spawn "$1"; then
			echo "st-ops: verify and acceptance follow on their own (unit st-ops-chain-$1); see: result $1"
		else
			chain_note "$D" "not started: the unit could not be created (run: chain $1)"
			echo "st-ops: WARNING the chain unit could not be created: run 'chain $1' once deploy can be read"
		fi
	fi
	return "$STEP_RC"
}

# On any exit the chain leaves its last word in `result`, sends the notice (CHAIN_NOTICE, or one of two fixed texts),
# and the verb's audit line is written as for every verb.
CHAIN_NOTICE=''
chain_exit() { # $1 = exit code
	local rel
	[[ -f $D/steps/chain.done ]] || chain_note "$D" "stopped (rc=$1${ST_OPS_CODE:+ $ST_OPS_CODE}) at $(date -u +%FT%TZ)"
	rel=$(request_field "$D/request.txt" release 2>/dev/null) || rel='?'
	if [[ -z $CHAIN_NOTICE ]]; then
		if [[ $(<"$D/steps/chain") == done* ]]; then CHAIN_NOTICE="deploy terminado"; else CHAIN_NOTICE="la cadena del deploy se detuvo"; fi
	fi
	notify "$D" "Shared Terminal $rel: $CHAIN_NOTICE"
	st_ops_audit "rc=$1 ${ST_OPS_CODE:+code=$ST_OPS_CODE}"
}
chain_stop() { # $1 = note, $2 = notice; the caller returns its code
	chain_note "$D" "$1"
	CHAIN_NOTICE=$2
	touch "$D/steps/chain.done"
}

# A deploy that did not end OK. If 04 restarted the app and the backend did not come back (04's backend-down.txt),
# the chain rolls back by itself only when the owner enabled it for this release (auto-rollback/) on the evidence the
# release still has; then it is bin/rollback.sh --auto, which goes back only if the backend still does not answer
# AUTO_ROLLBACK_DOWN_SECONDS after the restart. Anything else is the owner's: the chain only says what happened.
chain_deploy_failed() { # $1 = request id, $2 = deploy's outcome
	local log
	log=$(<"$D/log")
	if [[ $2 != FAIL || ! -e $log/deploy-started.txt ]]; then
		chain_stop "stopped: deploy $2" "el deploy se detuvo sin reiniciar el backend ($2)"
		return 1
	fi
	if [[ ! -e $log/backend-down.txt ]]; then
		chain_stop "stopped: deploy FAIL after the restart" "el deploy falló después del reinicio: decide la persona"
		return 1
	fi
	if [[ ! -d $D/auto-rollback ]]; then
		chain_stop "stopped: the backend did not come back; no automatic rollback (not enabled)" \
			"el backend no volvió; sin vuelta automática (no habilitada): decide la persona"
		return 1
	fi
	if [[ ! -f $D/steps/rollback-evidence ]] || ! cmp -s "$D/auto-rollback/evidence" "$D/steps/rollback-evidence"; then
		chain_stop "stopped: the backend did not come back; no automatic rollback (the evidence it was enabled on is gone)" \
			"el backend no volvió; sin vuelta automática (cambió la evidencia): decide la persona"
		return 1
	fi
	if [[ -e $D/rollback || -d $D/rollback-attempts ]]; then
		chain_stop "stopped: the backend did not come back; a rollback was already tried for this request" \
			"el backend no volvió; ya hubo un intento de vuelta: decide la persona"
		return 1
	fi
	[[ $(kit_head) == "$(request_field "$D/request.txt" kit-head)" ]] || {
		chain_stop "stopped: the backend did not come back; the kit moved: no automatic rollback" \
			"el backend no volvió; sin vuelta automática (el kit cambió): decide la persona"
		return 1
	}
	chain_note "$D" "the backend did not come back: automatic rollback (enabled by the owner's message $(<"$D/auto-rollback/message"))"
	rollback_attempt "$D" "$log" "$(<"$D/auto-rollback/message")" auto --auto "$log"
	if ((RB_MOVED)) && [[ $RB_OUTCOME == OK ]]; then
		chain_stop "stopped: the backend did not come back; automatically rolled back: OK" "el backend no volvió; vuelta automática hecha"
	elif ((RB_MOVED)); then
		chain_stop "stopped: the backend did not come back; automatic rollback $RB_OUTCOME" "el backend no volvió; la vuelta automática falló: decide la persona"
	else
		chain_stop "stopped: the backend did not come back; the automatic rollback moved nothing ($RB_OUTCOME)" \
			"el backend no volvió; la vuelta automática no movió nada: decide la persona"
	fi
	return 1
}

# The chain (see chain_spawn). Holds the st-ops lock from start to end (blocking: `step deploy` still holds it when
# the unit starts), so no other verb interleaves with deploy → verify → acceptance; `status` and `result` take no
# lock. Repeatable by hand: it only does what has not been done, in order, and never a step that already ran.
verb_chain() {
	(($# == 1)) || die usage "chain <id>"
	[[ $WRITE_VERBS == on ]] || die disabled "write verbs are off on this host (install stage 1)"
	local waited=0 out
	is_request_id "$1" || die usage "invalid request id"
	exec 9>"$ST_OPS_STATE/st-ops.lock"
	flock -w 600 9 || die busy "another st-ops operation kept the lock for 10 minutes"
	D=$(request_dir "$1")
	[[ -f $D/request.txt ]] || die request "no such request"
	[[ -e $D/approved ]] || die approval "request not approved by the owner"
	local st
	st=$(request_state "$D")
	# A deploy whose .result already said FAIL closed the request before the unit ran: that is the case the chain is
	# for when the backend does not come back.
	if [[ $st != active && $st != "closed failed deploy" ]]; then
		[[ $st == "closed done" ]] || chain_note "$D" "stopped: request is $st"
		die request "request is $st"
	fi
	trap 'chain_exit $?' EXIT
	rm -f "$D/steps/chain.done"
	while :; do
		out=$(step_outcome "$D" deploy)
		[[ $out == RUNNING ]] || break
		((waited < CHAIN_WAIT)) || { chain_stop "stopped: deploy still RUNNING after ${CHAIN_WAIT}s (run: chain $1)" "el deploy sigue sin resultado"; return 1; }
		chain_note "$D" "waiting for deploy (${waited}s)"
		sleep "$CHAIN_POLL"
		waited=$((waited + CHAIN_POLL))
	done
	settle "$D"
	[[ $out == OK ]] || { chain_deploy_failed "$1" "$out"; return 1; }
	# An accepted verify FAIL is never run again: the owner signed that output.
	if [[ $(step_outcome "$D" verify) != OK && ! -e $D/accepted ]]; then
		chain_note "$D" "running verify"
		assert_request_inputs "$D"
		run_verify "$D"
		[[ $KIT_OUTCOME == OK ]] || { chain_stop "stopped: verify $KIT_OUTCOME rc=$STEP_RC" "verify $KIT_OUTCOME: decide la persona"; return "$STEP_RC"; }
	fi
	case $(step_outcome "$D" acceptance) in
	OK) ;;
	NONE | BUSY)
		approval_expired "$D" && { chain_stop "stopped: the owner's approval lapsed before acceptance" "venció la aprobación antes de acceptance"; return 1; }
		[[ $(step_outcome "$D" acceptance) == BUSY ]] && forget_busy "$D" acceptance
		chain_note "$D" "running acceptance"
		assert_request_inputs "$D"
		run_step "$D" acceptance
		settle "$D"
		[[ $KIT_OUTCOME == OK ]] || { chain_stop "stopped: acceptance $KIT_OUTCOME rc=$STEP_RC" "acceptance $KIT_OUTCOME: decide la persona"; return "$STEP_RC"; }
		;;
	*) chain_stop "stopped: acceptance already $(step_outcome "$D" acceptance)" "acceptance ya había corrido"; return 1 ;;
	esac
	if [[ -e $D/accepted ]]; then
		chain_note "$D" "done: deploy OK, verify $(step_outcome "$D" verify) accepted by the owner (bug #$(<"$D/accepted/bug")), acceptance OK"
	else
		chain_note "$D" "done: deploy OK, verify OK, acceptance OK"
	fi
	touch "$D/steps/chain.done"
}

verb_verify() {
	(($# == 1)) && is_request_id "$1" || die usage "verify <id>"
	with_lock
	D=$(request_dir "$1")
	[[ -f $D/request.txt ]] || die request "no such request"
	[[ $(step_outcome "$D" deploy) == OK ]] || die order "deploy has not finished OK"
	# 05 reads the release's pre-deploy backup on the host, which 06's retention may have removed: after the request
	# closed, its FAIL would say nothing about the deploy and would replace the outcome recorded while it could.
	local st out
	st=$(request_state "$D")
	if [[ $st == closed\ * || $st == cancelled ]]; then
		out=$(step_outcome "$D" verify)
		[[ $out != NONE ]] || die closed "pedido cerrado ($st): verify no corrió antes del cierre; no hay resultado registrado"
		die closed "pedido cerrado ($st): verify ya corrió antes del cierre; resultado registrado: $out"
	fi
	# Accepted: the owner signed that output; a new run would replace what was signed.
	[[ -e $D/accepted ]] && die closed "aceptado por la persona: vale el resultado registrado: $(step_outcome "$D" verify)"
	assert_request_inputs "$D"
	run_verify "$D"
	return "$STEP_RC"
}

# The operator asks to accept a failed verify, or a failed acceptance (#1788). Changes nothing of the deploy: it only
# leaves the request (the last one counts while nobody signed) and prints the code the owner signs, with what the
# owner signs it for.
verb_accept_request() {
	(($# == 2)) || die usage "accept-request <id> <bug>   (the reason on stdin)"
	is_request_id "$1" || die usage "invalid request id"
	[[ $2 =~ ^[1-9][0-9]{0,5}$ ]] || die usage "bug: 1 to 6 digits, the number of the board's bug that explains the failure"
	local tmp n code s
	accept_gate "$1"
	s=$ACCEPT_STEP
	tmp=$(mktemp -d "$D/accept-request.XXXXXX")
	head -c $((ACCEPT_REASON_MAX + 1)) >"$tmp/reason"
	n=$(wc -c <"$tmp/reason")
	((n >= ACCEPT_REASON_MIN && n <= ACCEPT_REASON_MAX)) ||
		{ rm -rf "$tmp"; die reason "the reason (stdin) must be $ACCEPT_REASON_MIN..$ACCEPT_REASON_MAX bytes"; }
	# ASCII only, as the release data: no control bytes, no bidi or look-alike characters in a text the owner signs.
	n=$(LC_ALL=C grep -anm1 '[^[:print:]]' "$tmp/reason" | cut -d: -f1 || true)
	[[ -z $n ]] || { rm -rf "$tmp"; die reason "non-ASCII or control byte at line $n of the reason (it is ASCII)"; }
	echo "$2" >"$tmp/bug"
	echo "$s" >"$tmp/step"
	accept_outcome "$D" "$s" >"$tmp/$s-outcome"
	sha256sum <"$D/steps/$s.out" | cut -d' ' -f1 >"$tmp/$s-sha256"
	if [[ $s == verify ]]; then
		printf '%s\n' "$ACCEPT_IDS" >"$tmp/ids"
		grep -E '^  FAIL\[' "$D/steps/verify.out" >"$tmp/fail-lines"
	else
		# 06 marks no ids: what the owner reads are its lines that say FAIL (the code signs the whole output).
		grep -a 'FAIL' "$D/steps/acceptance.out" | LC_ALL=C tr -c '[:print:]\n' '?' >"$tmp/fail-lines" || true
	fi
	now_epoch >"$tmp/request-at"
	echo "$ST_OPS_IDENT" >"$tmp/request-by"
	echo "$ST_OPS_AGENT" >"$tmp/request-agent"
	code=$(accept_code "$D" "$2" "$tmp/reason" "$s")
	echo "$code" >"$tmp/code"
	rm -rf "$D/accept-request"
	mv -T "$tmp" "$D/accept-request"
	if [[ $s == acceptance ]]; then
		echo "accept-request $1: acceptance $(<"$D/accept-request/acceptance-outcome") after deploy OK and verify OK, bug #$2"
		echo "failed lines (steps/acceptance.out sha256 $(<"$D/accept-request/acceptance-sha256")):"
		cat "$D/accept-request/fail-lines"
		echo "reason (signed as written):"
		sed 's/^/  /' "$D/accept-request/reason"
		echo "nothing runs again: the request stays closed, as 'accepted-with-failure acceptance' (never done), and release-data takes it as the origin"
		echo "Owner:            a chat message to the operator saying: OK $code"
		echo "Operator:         ssh st-ops accept $1 <id of that message>"
		return 0
	fi
	echo "accept-request $1: verify $(<"$D/accept-request/verify-outcome"), bug #$2"
	echo "failed checks, all on the kit's list, with their backup checks ok in the same run:"
	sed 's/^/  /' "$D/accept-request/ids"
	echo "failed lines (steps/verify.out sha256 $(<"$D/accept-request/verify-sha256")):"
	cat "$D/accept-request/fail-lines"
	echo "reason (signed as written):"
	sed 's/^/  /' "$D/accept-request/reason"
	echo "if 06 passes, the pre-deploy backup stays only on the NAS (06's retention); verify will never say OK nor the request done"
	echo "Owner:            a chat message to the operator saying: OK $code"
	echo "Operator:         ssh st-ops accept $1 <id of that message>"
}

# The owner's signature. Everything accept-request checked is checked again (the list at the request's kit commit,
# the same output, reason and bug: the same code), then the record is written once and acceptance is enabled.
verb_accept() {
	(($# == 2)) || die usage "accept <id> <message id>   (the owner's chat message: OK <acceptance code>)"
	is_request_id "$1" || die usage "invalid request id"
	is_msg_id "$2" || die usage "invalid message id"
	local r tmp code s
	accept_gate "$1"
	r=$D/accept-request
	[[ -d $r ]] || die request "no pending accept-request (a later verify voids it): run accept-request"
	s=$ACCEPT_STEP
	[[ $(cat "$r/step" 2>/dev/null || echo verify) == "$s" ]] || die request "the pending accept-request is not for $s"
	[[ $(sha256sum <"$D/steps/$s.out" | cut -d' ' -f1) == "$(<"$r/$s-sha256")" &&
		$(accept_outcome "$D" "$s") == "$(<"$r/$s-outcome")" ]] || die request "$s's output is not the one requested"
	[[ $s == acceptance || $ACCEPT_IDS == "$(<"$r/ids")" ]] || die not-acceptable "the classification changed since accept-request"
	code=$(accept_code "$D" "$(<"$r/bug")" "$r/reason" "$s")
	[[ $code == "$(<"$r/code")" ]] || die request "the request's code no longer matches what it names"
	owner_signs "$2" "$ST_OPS_AGENT" "$code" "$(<"$r/request-at")" ||
		die approval "message $2 is not the owner's \"OK $code\" to $ST_OPS_AGENT written after the accept-request"
	tmp=$(mktemp -d "$D/accepted.XXXXXX")
	cp -p "$r"/* "$tmp/"
	echo "$2" >"$tmp/message"
	now_epoch >"$tmp/at"
	echo "$ST_OPS_IDENT" >"$tmp/by"
	echo "$ST_OPS_AGENT" >"$tmp/agent"
	[[ $s == verify ]] && echo "if 06 passes, the pre-deploy backup stays only on the NAS (06's retention)" >"$tmp/backup-note"
	# -T: never INTO an existing accepted/ (the lock and accept_gate already exclude one; written once).
	mv -T "$tmp" "$D/accepted"
	rm -rf "$r"
	if [[ $s == acceptance ]]; then
		echo "accepted $1 by the owner's message $2: acceptance stays $(<"$D/accepted/acceptance-outcome"), bug #$(<"$D/accepted/bug"); the request is $(request_state "$D")"
		echo "nothing ran: release-data takes it as the origin, with the same proofs; never done"
		return 0
	fi
	echo "accepted $1 by the owner's message $2: verify stays $(<"$D/accepted/verify-outcome"), bug #$(<"$D/accepted/bug"); next: step $1 acceptance"
	echo "with acceptance OK the request closes 'accepted-with-failure verify', never done"
}

# The chain's note is its last word, not the request's: after a stop, the operator runs verify and acceptance by hand
# (and so may root), and those never rewrite steps/chain. Read alone, "stopped: verify FAIL rc=1" would then still
# read as current after a later verify OK. So the line carries when the chain wrote it, and a stop lists the steps
# whose records are newer than it, with their outcome now. Read only: nothing is written into the request (a closed
# one included), and the stop itself stays as the chain said it — the FAIL that stopped it is not hidden.
chain_line() { # $1 = request dir
	local d=$1 note s later=
	note=$(<"$d/steps/chain")
	if [[ $note == stopped* ]]; then
		# -nt compares nanosecond mtimes: a step run by hand in the same second as the stop still counts.
		for s in preflight backup offhost rollback-proof deploy verify acceptance; do
			[[ -f $d/steps/$s && $d/steps/$s -nt $d/steps/chain ]] && later+="${later:+, }$s $(step_outcome "$d" "$s")"
		done
	fi
	echo "$note · at $(date -u -r "$d/steps/chain" +%FT%TZ)${later:+ · later by hand: $later}"
}

verb_result() {
	(($# == 1 || $# == 2)) && is_request_id "$1" || die usage "result <id> [<step>|accept|restore-test|rollback]"
	local d s
	d=$(request_dir "$1")
	[[ -f $d/request.txt ]] || die request "no such request"
	echo "state: $(request_state "$d")"
	echo "approved: $([[ -e $d/approved ]] && echo yes || echo no)"
	[[ -f $d/log ]] && echo "log: $(<"$d/log")"
	for s in preflight backup offhost rollback-proof deploy verify acceptance; do echo "step $s: $(step_outcome "$d" "$s")"; done
	[[ -f $d/steps/chain ]] && echo "chain: $(chain_line "$d")"
	[[ -f $d/steps/chain-notify ]] && echo "notify: $(<"$d/steps/chain-notify")"
	[[ -f $d/steps/restore-test ]] && echo "restore-test: $(<"$d/steps/restore-test")"
	if [[ -f $d/steps/rollback-evidence ]]; then echo "rollback-evidence: yes · $(cut -d' ' -f2- "$d/steps/rollback-evidence")"
	elif [[ -f $d/steps/restore-test ]]; then echo "rollback-evidence: none (the automatic rollback is not offered)"; fi
	[[ -d $d/auto-rollback ]] && echo "auto-rollback: enabled · firmado por la persona (mensaje $(<"$d/auto-rollback/message")) · $(date -u -d "@$(<"$d/auto-rollback/at")" +%FT%TZ)"
	[[ -d $d/settled ]] && echo "settled: $(paste -sd' ' "$d/settled/steps") FAIL · firmado por la persona (mensaje $(<"$d/settled/message"))"
	[[ -d $d/release-closed ]] && echo "release-closed: firmado por la persona (mensaje $(<"$d/release-closed/message")) · $(date -u -d "@$(<"$d/release-closed/at")" +%FT%TZ)"
	if [[ -d $d/rollback ]]; then
		if [[ -e $d/rollback/emergency ]]; then
			echo "rollback: $(<"$d/rollback/outcome") · por la persona en el host (st-ops-emergency volver, $(<"$d/rollback/by")) · $(date -u -d "@$(<"$d/rollback/at")" +%FT%TZ)"
		else
			echo "rollback: $(<"$d/rollback/outcome")$([[ -e $d/rollback/auto ]] && echo " · automática (backend caído)") · firmado por la persona (mensaje $(<"$d/rollback/message")) · $(date -u -d "@$(<"$d/rollback/at")" +%FT%TZ)"
		fi
	elif [[ -d $d/rollback-attempts ]]; then
		echo "rollback: not run; attempts that moved nothing: $(find "$d/rollback-attempts" -mindepth 1 -maxdepth 1 -type d | wc -l)"
	fi
	if [[ -d $d/accepted ]]; then
		s=$(accepted_step "$d")
		echo "accepted: $s $(<"$d/accepted/$s-outcome") · firmado por la persona (mensaje $(<"$d/accepted/message")) · $(date -u -d "@$(<"$d/accepted/at")" +%FT%TZ) · bug #$(<"$d/accepted/bug")"
	elif [[ -d $d/accept-request ]]; then
		echo "accept-request: pendiente de la firma de la persona · bug #$(<"$d/accept-request/bug") · OK $(<"$d/accept-request/code")"
	fi
	if (($# == 2)); then
		if [[ $2 == accept ]]; then
			local r=$d/accepted f
			[[ -d $r ]] || r=$d/accept-request
			[[ -d $r ]] || die result "no accept-request nor acceptance for this request"
			[[ $r == */accepted ]] && echo "record: accepted (written once)" || echo "record: accept-request (pending, not signed)"
			for f in step code bug verify-outcome verify-sha256 acceptance-outcome acceptance-sha256 request-by request-agent message by agent; do
				[[ -f $r/$f ]] && echo "$f: $(<"$r/$f")"
			done
			[[ -f $r/request-at ]] && echo "requested: $(date -u -d "@$(<"$r/request-at")" +%FT%TZ)"
			[[ -f $r/at ]] && echo "signed: $(date -u -d "@$(<"$r/at")" +%FT%TZ)"
			[[ -f $r/ids ]] && { echo "accepted-ids:"; sed 's/^/  /' "$r/ids"; }
			echo "failed-lines:"; sed 's/^/  /' "$r/fail-lines"
			echo "reason:"; sed 's/^/  /' "$r/reason"
			[[ -f $r/backup-note ]] && echo "backup: $(<"$r/backup-note")"
			return 0
		fi
		if [[ $2 == rollback ]]; then
			local a
			a=$d/rollback
			[[ -d $a ]] || a=$(find "$d/rollback-attempts" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | LC_ALL=C sort | tail -n 1)
			[[ -n $a && -f $a/out ]] || die result "no rollback for this request"
			[[ $a == */rollback ]] && echo "record: rollback (the app was restarted on the old image)" || echo "record: the last attempt (nothing moved)"
			cat "$a/out"
			return 0
		fi
		# #510: verify and acceptance run attached; what the kit printed is their steps/<step>.out (run_kit, tee). Read
		# only, as written: the operator reports a red verify with it. restore-test too.
		if [[ $2 == verify || $2 == acceptance || $2 == restore-test ]]; then
			[[ -f $d/steps/$2.out ]] || die result "no output of $2 yet"
			cat "$d/steps/$2.out"
			return 0
		fi
		[[ $STEP_DETACHED == *" $2 "* ]] || die usage "only verify, acceptance or a detached step ($STEP_DETACHED) has an output"
		[[ -f $d/log && -f $(<"$d/log")/$(step_result_name "$2").result ]] || die result "no .result yet"
		cat "$(<"$d/log")/$(step_result_name "$2").result"
	fi
}

verb_cancel() {
	(($# == 1)) || die usage "cancel <id>"
	local s
	with_lock
	open_request "$1"
	# Any time, so a request left halfway (a verify that failed on a kit bug, a deploy judged good by hand) does not
	# block the next one until its approval lapses. Never while a step's outcome is unknown: that one is root's.
	any_running "$D" && die request "a step's outcome is still unknown (RUNNING): root reviews it"
	local ran=''
	for s in preflight "${STEP_ORDER[@]}"; do [[ $(step_outcome "$D" "$s") == NONE ]] || ran+=" $s"; done
	mkdir "$D/cancelled"
	echo "by $ST_OPS_IDENT at $(now_epoch); steps run:${ran:- none}" >"$D/cancelled/note"
	echo "cancelled $1 (steps run:${ran:- none})"
}

st_ops_main() {
	local fp=${1:-} a
	shift || true
	ST_OPS_VERB=${1:-help}
	shift || true
	ST_OPS_ARGS="$*"
	trap 'st_ops_audit "rc=$? ${ST_OPS_CODE:+code=$ST_OPS_CODE}"' EXIT
	[[ $ST_OPS_VERB =~ ^[a-z-]{1,20}$ ]] || { ST_OPS_VERB=invalid; die usage "invalid verb"; }
	for a in "$@"; do [[ $a =~ ^[A-Za-z0-9._:-]{1,80}$ ]] || { ST_OPS_ARGS=invalid; die usage "invalid argument"; }; done
	resolve_ident "$fp"
	# Before anything else runs: a read-only identity is refused any other verb, and leaves only the audit line.
	((ST_OPS_READONLY == 0)) || [[ $READ_VERBS == *" $ST_OPS_VERB "* ]] ||
		die denied "identity $ST_OPS_IDENT is read-only: $ST_OPS_VERB is not one of its verbs (${READ_VERBS:1:-1})"
	mkdir -p "$ST_OPS_STATE"
	chmod 0700 "$ST_OPS_STATE"
	load_conf
	STEP_RC=0
	case $ST_OPS_VERB in
	help) verb_help ;;
	status) verb_status ;;
	release-data) verb_release_data "$@" ;;
	propose) verb_propose "$@" ;;
	request-text) verb_request_text "$@" ;;
	preflight) verb_preflight "$@" ;;
	approve) verb_approve "$@" ;;
	step) verb_step "$@" ;;
	verify) verb_verify "$@" ;;
	accept-request) verb_accept_request "$@" ;;
	accept) verb_accept "$@" ;;
	chain) verb_chain "$@" ;;
	result) verb_result "$@" ;;
	cancel) verb_cancel "$@" ;;
	diag) verb_diag "$@" ;;
	nightly-status) verb_nightly_status "$@" ;;
	rollback-check) verb_rollback_check "$@" ;;
	rollback) verb_rollback "$@" ;;
	restore-test) verb_restore_test "$@" ;;
	auto-rollback) verb_auto_rollback "$@" ;;
	close) verb_close "$@" ;;
	kit-update) verb_kit_update "$@" ;;
	session-image) verb_session_image "$@" ;;
	settle) verb_settle "$@" ;;
	cleanup-plan) verb_cleanup_plan "$@" ;;
	cleanup) verb_cleanup "$@" ;;
	lab) verb_lab "$@" ;;
	*) die usage "unknown verb (try: help)" ;;
	esac
}
