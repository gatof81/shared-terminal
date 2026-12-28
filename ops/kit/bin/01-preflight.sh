#!/bin/bash
# 01-preflight.sh — read-only. Proves that what runs is exactly P (= the release's FROM), that the host is as
# host.conf says, that nothing incompatible is in flight, and records the snapshots 04 and 05 compare with.
# Creates the run's LOG (the only thing it writes) with frozen copies of host.conf and the release file.
#
# Usage: bash bin/01-preflight.sh releases/rNN.conf [--exclude-message <id>]...
#        bash bin/01-preflight.sh --release-file /abs/dir/rNN.conf [--exclude-message <id>]...
# --release-file: the data file lives outside the kit (the dispatcher's own root directory). The file and its
# directory must be root's and not writable by group/others; its name is rNN.conf with NN = its RELEASE.
# Last line: RESULT 01-preflight <OK|FAIL|USAGE|BUSY> rc=<n>   (exit 0 / 1 / 2 / 3)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin 01-preflight

[ $# -ge 1 ] || usage "01-preflight.sh (releases/rNN.conf | --release-file /abs/dir/rNN.conf) [--exclude-message <id>]..."
if [ "$1" = --release-file ]; then
	[ $# -ge 2 ] || usage "--release-file /abs/dir/rNN.conf"
	RELF=$2
	shift 2
	if ! conf_check_value abspath "$RELF" || [[ ! ${RELF##*/} =~ ^r([1-9][0-9]{0,3})\.conf$ ]]; then
		usage "--release-file takes an absolute path to rNN.conf (got [$RELF])"
	fi
	FILE_REL=${BASH_REMATCH[1]}
	conf_dir_safe "${RELF%/*}" || usage "${RELF%/*} must be root's and not writable by group/others"
	SRCF=$RELF
else
	RELF=$1
	shift
	[[ $RELF =~ ^releases/r([1-9][0-9]{0,3})\.conf$ ]] || usage "the release file is releases/rNN.conf, relative to $KIT_ETC (got [$RELF])"
	FILE_REL=${BASH_REMATCH[1]}
	SRCF=$KIT_ETC/$RELF
fi
parse_exclude "$@"
# Copy first, then validate and freeze THE COPY: what 01 checks is byte for byte what the later steps read,
# whatever happens to the source afterwards.
conf_file_safe "$SRCF" || usage "$SRCF must be root's and not writable by group/others"
RELCOPY=$(mktemp) || stop "mktemp"
# shellcheck disable=SC2154 # _rc is assigned inside the trap string itself
trap '_rc=$?; rm -f "$RELCOPY"; (exit $_rc); _kit_exit' EXIT
cp -- "$SRCF" "$RELCOPY" || usage "cannot read $SRCF"
load_host_release "$KIT_ETC/host.conf" "$RELCOPY"
[ "${R[RELEASE]}" = "$FILE_REL" ] || usage "$RELF says RELEASE=${R[RELEASE]}"
common_names
FAIL=0
# The installed kit carries no value of this host's configuration (exact values of host.conf). Release files
# are not given: leak-check reads shell assignments and a release file's values are whole lines (spaces, quotes).
LK=$(bash "$KIT/tools/leak-check.sh" --conf "$KIT_ETC/host.conf" tree "$KIT" 2>&1)
LKRC=$?
[ "$LKRC" = 0 ] || grep -E '^LEAK ' <<<"$LK" | head -n 20 | sed 's/^/  /'
chk "leak-check: no value of the host's configuration in the installed kit" "$LKRC $(tail -n 1 <<<"$LK" | cut -d' ' -f1,2)" "0 LEAK-CHECK OK"

docker inspect "${H[APP_CONTAINER]}" >/dev/null 2>&1 || stop "app container ${H[APP_CONTAINER]} not found"
WR=$(docker inspect "${H[APP_CONTAINER]}" --format '{{range .Mounts}}{{if eq .Destination "/var/shared-terminal/workspaces"}}{{.Source}}{{end}}{{end}}')
APP_PORT=$(docker inspect "${H[APP_CONTAINER]}" --format '{{with index .NetworkSettings.Ports "3001/tcp"}}{{(index . 0).HostPort}}{{end}}')
conf_check_value abspath "$WR" || stop "workspace root of the app container not found [$WR]"
conf_check_value uint "$APP_PORT" || stop "loopback port of the app container not found [$APP_PORT]"
API=http://localhost:$APP_PORT

# shellcheck disable=SC2153 # REL is set by common_names
LOG=$LOG_ROOT/st-deploy-r$REL-${TARGET:0:7}-$(date -u +%Y%m%dT%H%M%SZ)
mkdir "$LOG" || stop "cannot create $LOG"
install -m 0600 "$KIT_ETC/host.conf" "$LOG/host.conf"
install -m 0600 "$RELCOPY" "$LOG/release.conf"
printf '%s\n' "RUN_CONF_VERSION=1" "LOG=$LOG" "WR=$WR" "API_PORT=$APP_PORT" "KIT_HEAD=$KIT_HEAD" \
	"RELEASE_CONF_SHA256=$(sha256sum "$LOG/release.conf" | cut -d' ' -f1)" \
	"HOST_CONF_SHA256=$(sha256sum "$LOG/host.conf" | cut -d' ' -f1)" >"$LOG/run.conf"
echo "LOG=$LOG"
echo "  release file: $SRCF (sha256 $(sha256sum "$LOG/release.conf" | cut -c1-16))"
echo "  kit ${KIT_HEAD:0:12}; release R$REL FROM ${FROM:0:7} TARGET ${TARGET:0:7}; WR=$WR; API=$API"
[ ${#EXCLUDE[@]} = 0 ] || echo "  operator's own ACP message(s), not waited for: ${EXCLUDE[*]}"

echo "── P: what runs is exactly FROM ──"
chk "deployed checkout HEAD = FROM" "$(g rev-parse HEAD)" "$FROM"
APP=$(app_id)
echo "$APP" >"$LOG/app-container-before.txt"
OLD_IMG=$(docker inspect "$APP" --format '{{.Image}}')
echo "$OLD_IMG" >"$LOG/old-image.txt"
chk "running image = FROM_IMAGE" "$OLD_IMG" "${R[FROM_IMAGE]}"
chk "${H[APP_IMAGE_REPO]}:latest is the running image" "$(docker image inspect "${H[APP_IMAGE_REPO]}:latest" --format '{{.Id}}' 2>/dev/null)" "$OLD_IMG"
chk "P_DIST_FILE lines and sha256" "$(wc -l <"${R[P_DIST_FILE]}" 2>/dev/null) $(sha256sum "${R[P_DIST_FILE]}" 2>/dev/null | cut -d' ' -f1)" "${R[P_DIST_LINES]} ${R[P_DIST_SHA256]}"
chk "running dist = P_DIST_FILE" "$(docker exec "$APP" sh -c 'cd /app && find dist -type f | LC_ALL=C sort | xargs sha256sum' | diff -q - "${R[P_DIST_FILE]}" >/dev/null 2>&1 && echo same || echo differ)" same
chk "running code: highest migration = LEDGER_VERSION" "$(ledger_versions_in_image "$OLD_IMG" | tail -1)" "${R[LEDGER_VERSION]}"
chk "live ledger (max, rows) = LEDGER_VERSION" "$(q 'SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations')" "[{\"v\":${R[LEDGER_VERSION]},\"n\":${R[LEDGER_VERSION]}}]"

echo "── checkout: only the approved local change ──"
if [ -n "$EXC" ]; then
	chk "worktree changes (incl. untracked) = exactly the exception" "$(g status --porcelain --untracked-files=all | tr '\n' ';')" " M $EXC;"
	chk "exception file sha256" "$(sha256sum "$ST/$EXC" | cut -d' ' -f1)" "${H[WORKTREE_EXCEPTION_SHA256]}"
	chk "exception diff sha256" "$(g diff -U0 -- "$EXC" | grep -E '^[-+][^-+]' | sha256sum | cut -d' ' -f1)" "${H[WORKTREE_EXCEPTION_DIFF_SHA256]}"
	sha256sum "$ST/$EXC" | cut -d' ' -f1 >"$LOG/exception.sha256"
else
	chk "worktree clean (no exception declared)" "$(g status --porcelain --untracked-files=all | wc -l)" 0
fi

echo "── .env and flags (names and hashes only) ──"
chk ".env key names = host.conf ENV_KEY" "$(env_key_names "$ST/.env" | tr '\n' ' ')" "$(lst H ENV_KEY | LC_ALL=C sort | tr '\n' ' ')"
chk ".env has no duplicated key" "$(env_key_names "$ST/.env" | uniq -d | wc -l)" 0
compose_env_snapshot >"$LOG/compose-env-before.txt"
chk "compose app environment resolved" "$(test -s "$LOG/compose-env-before.txt" && echo yes)" yes
# A key in the operator's ENVIRONMENT overrides .env in compose's interpolation: none may be set. printenv
# sees only what this process inherited (what compose sees), never this script's own shell variables.
set_keys=""
for k in $( (env_key_names "$ST/.env"; sed 's/=.*//' "$LOG/compose-env-before.txt") | sort -u); do
	printenv "$k" >/dev/null && set_keys="$set_keys$k "
done
chk "no .env / compose key set in the operator shell" "[$set_keys]" "[]"

echo "── build/config changes FROM → TARGET (declared in the release) ──"
# Only FROM's and TARGET's trees, fetched into the LOG: the deployed checkout is not touched (04 fetches it).
PF="$LOG/build-check.git"
if git init -q --bare "$PF" && git -C "$PF" fetch -q --depth=1 "${H[REPO_URL]}" "$FROM" "$TARGET" &&
	git -C "$PF" cat-file -e "$FROM^{commit}" && git -C "$PF" cat-file -e "$TARGET^{commit}"; then
	build_files_check git -C "$PF" || FAIL=1
	# 04 checks out TARGET over the approved local change: git refuses when that file also changes between
	# FROM and TARGET, so such a release cannot run until the exception is dealt with (host.conf).
	if [ -n "$EXC" ]; then
		if git -C "$PF" diff --quiet "$FROM" "$TARGET" -- "$EXC"; then
			echo "  ok: the worktree exception ($EXC) is the same file in FROM and TARGET"
		else
			echo "  FAIL: $EXC (the worktree exception) changes between FROM and TARGET: 04's checkout would refuse"
			FAIL=1
		fi
	fi
	# 01 resolves the TARGET's file with an explicit -f, which ignores an override file and COMPOSE_FILE; 04's
	# `dc config` would honour them. Neither may exist, so both steps resolve the same compose.
	ovr=""
	for f in docker-compose.override.yml docker-compose.override.yaml compose.override.yml compose.override.yaml compose.yml compose.yaml; do
		[ ! -e "$ST/$f" ] || ovr="$ovr$f "
	done
	env_key_names "$ST/.env" | grep -qxE 'COMPOSE_FILE|COMPOSE_PATH_SEPARATOR' && ovr="${ovr}COMPOSE_FILE-in-.env "
	printenv COMPOSE_FILE >/dev/null && ovr="${ovr}COMPOSE_FILE-in-env "
	chk "no compose override file or COMPOSE_FILE (01 and 04 resolve the same compose)" "[$ovr]" "[]"
	# The environment the TARGET's compose will give the app, resolved now against this checkout's .env.
	git -C "$PF" show "$TARGET:docker-compose.yml" >"$LOG/target-docker-compose.yml" || FAIL=1
	compose_env_snapshot_of "$LOG/target-docker-compose.yml" >"$LOG/compose-env-target.txt"
	env_delta_check "TARGET compose app environment vs now" "$LOG/compose-env-before.txt" "$LOG/compose-env-target.txt" || FAIL=1
	set_keys=""
	while IFS= read -r k; do printenv "$k" >/dev/null && set_keys="$set_keys$k "; done < <(sed 's/=.*//' "$LOG/compose-env-target.txt")
	chk "no TARGET compose key set in the operator shell" "[$set_keys]" "[]"
else
	echo "  FAIL: could not fetch FROM and TARGET from ${H[REPO_URL]}"
	FAIL=1
fi
sha256sum "$ST/.env" | cut -d' ' -f1 >"$LOG/env-sha-before.txt"
envsnap "$APP" "$OLD_IMG" >"$LOG/env-full-before.txt"
chk "container env snapshot written (KEY=sha256)" "$(test -s "$LOG/env-full-before.txt" && echo yes)" yes
chk "/auth/status features on = host.conf FEATURE_ON" "$(curl -s "$API/api/auth/status" | python3 -I -c 'import json,sys; print(" ".join(sorted(k for k,v in json.load(sys.stdin).get("features",{}).items() if v)))')" "$(lst H FEATURE_ON | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')"

echo "── identities in host.conf ──"
chk "TOKEN_OWNER_USER_ID exists and is admin" "$(q 'SELECT is_admin FROM users WHERE id = ?' "${H[TOKEN_OWNER_USER_ID]}")" '[{"is_admin":1}]'
chk "WS_TEST_SESSION running, owned by the token owner" "$(q 'SELECT status FROM sessions WHERE session_id = ? AND user_id = ?' "${H[WS_TEST_SESSION]}" "${H[TOKEN_OWNER_USER_ID]}")" '[{"status":"running"}]'
chk "RESTORE_TEST_SESSION exists" "$(q 'SELECT COUNT(*) AS n FROM sessions WHERE session_id = ?' "${H[RESTORE_TEST_SESSION]}")" '[{"n":1}]'

echo "── backups, pins, runtimes, disk ──"
GL=${H[BACKUP_GROUP_LINE]}
chk "backup group line" "$(getent group "${GL%%:*}")" "$GL"
GID=$(cut -d: -f3 <<<"$GL")
chk "${H[BACKUP_GROUP_MEMBER]} gets $GID through initgroups" "$(sudo -u "${H[BACKUP_GROUP_MEMBER]}" id -G | tr ' ' '\n' | grep -cx "$GID")" 1
chk "BACKUP_GROUP_GID in the container = the group's gid" "$(docker exec "$APP" printenv BACKUP_GROUP_GID 2>/dev/null)" "$GID"
chk "NAS_DEST readable from ${H[NAS_CONF]}" "$(nas_host >/dev/null && echo yes)" yes
chk "NAS key and known_hosts present" "$(test -r "${H[NAS_SSH_KEY]}" && test -r "${H[NAS_KNOWN_HOSTS]}" && echo yes)" yes
EXF=$WR/.st-image-pins/exceptions.json
chk "pins exceptions file sha256" "$(sha256sum "$EXF" 2>/dev/null | cut -d' ' -f1)" "${R[PINS_EXCEPTIONS_SHA256]}"
chk "pins exceptions dir/file owner and mode" "$(stat -c '%U:%G %a' "$WR/.st-image-pins" "$EXF" 2>/dev/null | tr '\n' ';')" "root:root 755;root:root 644;"
docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -c '^shared-terminal-session-pin:' >"$LOG/pin-tags-before.txt"
docker image inspect "${H[SESSION_IMAGE]}" --format '{{.Id}}' >"$LOG/session-image-before.txt"
while IFS= read -r rt; do
	[ -n "$rt" ] || continue
	chk "ACP runtime $rt installed" "$(test -x "$WR/.acp-runtime/$rt/agent" && echo yes)" yes
done < <(lst R ACP_RUNTIME)
avail=$(df --output=avail -k /var/lib/docker | tail -1 | tr -d ' ')
MINF=${H[MIN_FREE_GIB]}
chk "disk free >= ${H[MIN_FREE_GIB]} GiB ($((avail / 1048576)) GiB)" "$([ "$avail" -ge $((MINF * 1048576)) ] && echo yes)" yes
chk "health (loopback)" "$(curl -sf "$API/health")" '{"ok":true}'

echo "── snapshots for 04 and 05 ──"
sessions_snapshot >"$LOG/sessions-before.txt"
sed 's/^/  container: /' "$LOG/sessions-before.txt" | cut -c1-150
docker ps -a --format '{{.Names}} {{.ID}} {{.Status}}' | sort >"$LOG/all-containers-before.txt"
main_procs >"$LOG/claude-main-before.txt"
sed 's/^/  main claude: /' "$LOG/claude-main-before.txt"
panes_snapshot >"$LOG/panes-before.txt"
acp_runners_snapshot >"$LOG/acp-runners-before.txt"
sed 's/^/  ACP runner: /' "$LOG/acp-runners-before.txt"
# The same two comparisons 05 makes after the deploy, here before anything is written: a container with a
# session's name that the database does not know (a lab backend on this daemon, #546) stops the request now,
# with its name in the line — not after the migration, where 05 could then never pass.
acp_slots_check "$LOG/acp-runners-before.txt"
q 'SELECT (SELECT COUNT(*) FROM acp_agents) AS a, (SELECT COUNT(*) FROM agent_messages) AS m, (SELECT COALESCE(MAX(id),0) FROM agent_messages) AS x' >"$LOG/acp-before.txt"
chk "ACP rows snapshot ($(cat "$LOG/acp-before.txt"))" "$(grep -c '^\[{"a":[0-9]*,"m":[0-9]*,"x":[0-9]*}\]$' "$LOG/acp-before.txt")" 1
q 'SELECT name, project_id, session_id FROM acp_agents ORDER BY name' >"$LOG/acp-agents-before.txt"
chk "ACP agents snapshot" "$(grep -c '^\[' "$LOG/acp-agents-before.txt")" 1
if has_column sessions recreate_fence; then echo yes; else echo no; fi >"$LOG/fence-column.txt"
fence_snapshot >"$LOG/fence-before.txt"
chk "sessions/recreate_fence snapshot ($(cat "$LOG/fence-before.txt"))" "$(grep -c '^\[{"n":[0-9]*,"s":[0-9]*}\]$' "$LOG/fence-before.txt")" 1
schema_snapshot >"$LOG/schema-before.txt"
chk "schema snapshot ($(wc -l <"$LOG/schema-before.txt") objects)" "$(test -s "$LOG/schema-before.txt" && echo yes)" yes
(cd "$WR" && find .claude-managed .st-control -type f \( -name conversation.json -o -name relay.enabled -o -name 'capture-attestation.*' \) -printf '%p %s %T@\n' 2>/dev/null | sort) >"$LOG/capture-files-before.txt"
# Old project logs (retired D1–D3) stay on disk until the owner's data step: 05 proves them untouched.
if [ -d "$WR/.projects" ]; then
	find "$WR/.projects" -type f ! -name .writer.lock ! -name '.*.tmp' -print0 | sort -z | while IFS= read -r -d '' f; do
		sz=$(stat -c %s "$f")
		printf '%s %s %s\n' "$f" "$sz" "$(head -c "$sz" "$f" | sha256sum | cut -d' ' -f1)"
	done >"$LOG/projects-sha-before.txt"
	echo "  .projects: $(wc -l <"$LOG/projects-sha-before.txt") files hashed (append-only check in 05)"
fi
find "$WR/.conversations" -maxdepth 2 \( -name REVOKED -o -name LIFTED -o -name REVOKED_ALL \) -printf '  revocation marker: %P\n' 2>/dev/null
dc logs --no-color --timestamps "${H[APP_SERVICE]}" >"$LOG/app-before.log" 2>&1

echo "── operations gate ──"
GATE=0
# 01 changes nothing and orders no pause: 04 does, right before its gates. So a pending message is only listed
# here; what runs is what has to end before the restart.
KIT_PENDING_HELD=1
ops_gate "${EXCLUDE[@]}" || GATE=$?
[ "$FAIL" = 0 ] || exit 1
case $GATE in
0) exit 0 ;;
3) busy "an incompatible operation is in flight; the snapshots above are still recorded, re-run 01 when it ends" ;;
*) stop "the operations gate could not decide (a probe failed)" ;;
esac
