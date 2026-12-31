# shellcheck shell=bash
# lib/conf.sh — the kit's data files (host.conf, releases/rNN.conf, <LOG>/run.conf) are DATA, never code.
#
# Nothing here sources, evals or expands a value. A file is read line by line with `read -r`; every key
# must be declared in the caller's schema with a type, and every value must match that type's regex
# BEFORE any script uses it. A value is then only ever used as a literal: compared, passed as one argv
# element, or handed to `grep -F` through an environment variable.
#
# Format (one per line):
#   # comment            (a line whose first character is '#')
#   <empty line>
#   KEY=value            KEY ~ ^[A-Z][A-Z0-9_]*$; the value is everything after the first '=', verbatim:
#                        no quotes, no escapes, no expansion, no leading/trailing blanks, no control chars.
# A key appears once, unless its schema entry is a list (`*`): then each line adds one element.
#
# Schema: an array of "KEY:type:card", card = 1 (required, once), ? (optional, once), * (list, 0..n),
# + (list, 1..n). Types are the `conf_type_*` regexes below plus a few checked by function.
#
# Usage:
#   declare -A CONF=(); conf_load <file> SCHEMA_ARRAY_NAME || exit 2
#   "${CONF[KEY]}"                 a scalar
#   "${CONF[KEY]}"                 a list too: its elements joined by newlines (lib/common.sh's `lst` reads it)

# ── Types ────────────────────────────────────────────────────────────────────
# Every regex is anchored; none admits whitespace, quotes, '$', backticks or control characters except
# where stated (text markers admit spaces and most printable characters: they are only ever grep -F'd).
declare -gA CONF_TYPE_RE=(
	[sha40]='^[0-9a-f]{40}$'
	[sha256]='^[0-9a-f]{64}$'
	[imageid]='^sha256:[0-9a-f]{64}$'
	[uint]='^(0|[1-9][0-9]{0,5})$'
	[release]='^[1-9][0-9]{0,3}$'
	[uuid]='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
	[name]='^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'
	[envkey]='^[A-Za-z_][A-Za-z0-9_]{0,127}$'
	[abspath]='^(/[A-Za-z0-9_.@+-]+)+/?$'
	[relpath]='^[A-Za-z0-9_.@+-]+(/[A-Za-z0-9_.@+-]+)*$'
	[https]='^https://[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{1,5})?$'
	[gitrepo]='^https://[a-z0-9.-]+(/[A-Za-z0-9_.-]+)+\.git$'
	[window]='^([01][0-9]|2[0-3])[0-5][0-9]-([01][0-9]|2[0-3])[0-5][0-9]$'
	[groupline]='^[a-z_][a-z0-9_-]{0,31}:x:[0-9]{1,7}:[a-z_][a-z0-9_-]{0,31}(,[a-z_][a-z0-9_-]{0,31})*$'
	[user]='^[a-z_][a-z0-9_-]{0,31}$'
	[hex12list]='^(none|[0-9a-f]{12}(,[0-9a-f]{12})*)$'
	[migration]='^(none|[1-9][0-9]{0,3})$'
	# What a migration deletes: a table, or table.column. SQL identifiers only (they reach queries as parameters).
	[dropped]='^[a-z_][a-z0-9_]{0,63}(\.[a-z_][a-z0-9_]{0,63})?$'
	[imagechange]='^(must-differ|may-equal)$'
	[gate]='^(GO|NO-GO)$'
	[protection]='^(enabled|disabled)$'
	[confversion]='^1$'
	# One of the build/config files 04 guards (BUILD_FILES in common.sh): a release declares each one it changes.
	[buildfile]='^(docker-compose\.yml|\.env\.example|Dockerfile|\.dockerignore|backend/Dockerfile)$'
	# A path INSIDE the app image: only under /app/dist, /acp-runtime or /usr/bin (the places the image
	# carries what a release changes). '..' segments are refused separately (conf_check_value).
	[imagepath]='^/(app/dist|acp-runtime|usr/bin)(/[A-Za-z0-9_.@+-]+)+$'
	# "<imagepath>|<literal>": split at the FIRST '|'; the literal is 1..200 characters without control
	# characters (it may itself contain '|').
	[imagetext]='^/(app/dist|acp-runtime|usr/bin)(/[A-Za-z0-9_.@+-]+)+\|[^[:cntrl:]]{1,200}$'
	# A text expected in (or absent from) the Pages bundle: 1..200 characters, no control characters.
	[text]='^[^[:cntrl:]]{1,200}$'
)

# conf_check_value <type> <value> — 0 iff the value is well formed for the type.
conf_check_value() {
	local re=${CONF_TYPE_RE[$1]-}
	[ -n "$re" ] || return 1
	[[ $2 =~ $re ]] || return 1
	# No '.' or '..' path segment anywhere a path is accepted (the regexes admit dots inside names).
	case $1 in
	abspath | relpath | imagepath | imagetext)
		local p=${2%%|*}
		[[ /$p/ == */../* || /$p/ == */./* ]] && return 1
		;;
	esac
	return 0
}

# conf_load <file> <schema-array-name> — fills the global associative array CONF. Prints every problem
# (file:line: reason) to stderr and returns 1 if there is any; CONF is then incomplete and must not be used.
conf_load() {
	local file=$1 schema_name=$2 line key val n=0 bad=0 spec k t c
	local -n _schema=$schema_name
	declare -gA CONF=()
	local -A type=() card=() seen=()
	for spec in "${_schema[@]}"; do
		IFS=: read -r k t c <<<"$spec"
		type[$k]=$t
		card[$k]=$c
	done
	if [ ! -f "$file" ] || [ ! -r "$file" ]; then
		echo "conf: cannot read $file" >&2
		return 1
	fi
	while IFS= read -r line || [ -n "$line" ]; do
		n=$((n + 1))
		[[ -z $line || $line == \#* ]] && continue
		if [[ $line =~ [[:cntrl:]] ]]; then
			echo "conf: $file:$n: control character" >&2
			bad=1
			continue
		fi
		if [[ ! $line =~ ^[A-Z][A-Z0-9_]*= ]]; then
			echo "conf: $file:$n: not KEY=value" >&2
			bad=1
			continue
		fi
		key=${line%%=*}
		val=${line#*=}
		if [ -z "${type[$key]-}" ]; then
			echo "conf: $file:$n: unknown key $key" >&2
			bad=1
			continue
		fi
		if [[ $val =~ ^[[:space:]] || $val =~ [[:space:]]$ ]]; then
			echo "conf: $file:$n: $key: leading or trailing blank" >&2
			bad=1
			continue
		fi
		if ! conf_check_value "${type[$key]}" "$val"; then
			echo "conf: $file:$n: $key: not a valid ${type[$key]}" >&2
			bad=1
			continue
		fi
		case ${card[$key]} in
		1 | \?)
			if [ -n "${seen[$key]-}" ]; then
				echo "conf: $file:$n: $key given twice" >&2
				bad=1
				continue
			fi
			CONF[$key]=$val
			;;
		\* | +)
			if [ -n "${seen[$key]-}" ]; then CONF[$key]+=$'\n'$val; else CONF[$key]=$val; fi
			;;
		esac
		seen[$key]=1
	done <"$file"
	for k in "${!card[@]}"; do
		case ${card[$k]} in
		1 | +) [ -n "${seen[$k]-}" ] || {
			echo "conf: $file: $k missing" >&2
			bad=1
		} ;;
		esac
	done
	return $bad
}

# conf_read_one <file> <key> <type> — the value of ONE key in a foreign KEY=value file that may hold
# other keys and comments (the nightly backup's own config, host.conf NAS_CONF). Exactly one line `KEY=…` must exist; the value
# is taken verbatim (one pair of surrounding double quotes is stripped: that file is also read by bash)
# and validated. Prints the value; returns 1 on any doubt.
conf_read_one() {
	local file=$1 key=$2 typ=$3 m val
	[ -r "$file" ] || return 1
	m=$(grep -c "^$key=" "$file") || true
	[ "$m" = 1 ] || return 1
	val=$(grep "^$key=" "$file")
	val=${val#*=}
	[[ $val == \"*\" ]] && val=${val:1:${#val}-2}
	conf_check_value "$typ" "$val" || return 1
	printf '%s\n' "$val"
}

# conf_mode_safe <owner> <octal mode> — root's, and no write bit for group or others: the group and other
# digits may only be 0, 1, 4 or 5 (2, 3, 6 and 7 carry the write bit).
conf_mode_safe() {
	[ "$1" = root ] && [[ $2 =~ ^[0-7]?[0-7][0145][0145]$ ]]
}
# conf_dir_safe <dir> — the directory holding such a file: root's, a directory, no write bit for group/others
# (otherwise someone else could replace the file between the check and the copy).
conf_dir_safe() {
	local o m
	if [ ! -d "$1" ] || [ -L "$1" ]; then return 1; fi
	read -r o m < <(stat -c '%U %a' "$1" 2>/dev/null) || return 1
	conf_mode_safe "$o" "$m"
}
# conf_file_safe <file> — a data file a root deploy obeys must be root's and not writable by anyone else.
conf_file_safe() {
	local o m
	if [ ! -f "$1" ] || [ -L "$1" ]; then return 1; fi
	read -r o m < <(stat -c '%U %a' "$1" 2>/dev/null) || return 1
	conf_mode_safe "$o" "$m"
}

# ── Schemas ──────────────────────────────────────────────────────────────────

# shellcheck disable=SC2034 # used by name (conf_load)
HOST_SCHEMA=(
	"HOST_CONF_VERSION:confversion:1"
	"ST_DIR:abspath:1"
	"COMPOSE_PROJECT:name:1"
	"APP_SERVICE:name:1"
	"APP_CONTAINER:name:1"
	"APP_IMAGE_REPO:name:1"
	"SESSION_IMAGE:name:1"
	"REPO_URL:gitrepo:1"
	"PUBLIC_API:https:1"
	"PAGES_ORIGIN:https:1"
	"TOKEN_OWNER_USER_ID:uuid:1"
	"RESTORE_TEST_SESSION:uuid:1"
	"WS_TEST_SESSION:uuid:1"
	"WORKTREE_EXCEPTION_PATH:relpath:?"
	"WORKTREE_EXCEPTION_SHA256:sha256:?"
	"WORKTREE_EXCEPTION_DIFF_SHA256:sha256:?"
	"ENV_KEY:envkey:+"
	"FEATURE_ON:name:*"
	"BACKUP_GROUP_LINE:groupline:1"
	"BACKUP_GROUP_MEMBER:user:1"
	"NIGHTLY_WINDOW_UTC:window:1"
	"BACKUP_SCRIPT:name:*"
	"NAS_CONF:abspath:1"
	"NAS_SSH_KEY:abspath:1"
	"NAS_KNOWN_HOSTS:abspath:1"
	"NAS_MANUAL_DIR:name:1"
	"RECENT_SESSION_MINUTES:uint:1"
	"MIN_FREE_GIB:uint:1"
	"RESTORE_TEST_MIN_FREE_GIB:uint:?"
	"SESSION_IMAGE_MIN_FREE_GIB:uint:?"
	"CLAIM_DRAIN_SECONDS:uint:?"
	"AUTO_ROLLBACK_DOWN_SECONDS:uint:?"
	"LAB_MIN_FREE_GIB:uint:?"
)

# shellcheck disable=SC2034
RELEASE_SCHEMA=(
	"KIT_CONF_VERSION:confversion:1"
	"RELEASE:release:1"
	"FROM:sha40:1"
	"TARGET:sha40:1"
	"FROM_IMAGE:imageid:1"
	"NEW_IMAGE:imagechange:1"
	"P_DIST_FILE:abspath:1"
	"P_DIST_LINES:uint:1"
	"P_DIST_SHA256:sha256:1"
	"LEDGER_VERSION:uint:1"
	"MIGRATION:migration:1"
	"MIGRATION_DROPS:dropped:*"
	"BACKEND_FILE:imagepath:*"
	"BACKEND_ABSENT:imagepath:*"
	"BACKEND_TEXT:imagetext:*"
	"PAGES_TEXT:text:*"
	"PAGES_ABSENT_TEXT:text:*"
	"ACP_RUNTIME:name:*"
	"ACP_DEFAULT_RUNTIME:name:?"
	"PINS_EXCEPTIONS_SHA256:sha256:1"
	"PINS_GATE:gate:1"
	"PINS_PROTECTION:protection:1"
	"PINS_EXCEPTED:uint:1"
	"PINS_STALE:hex12list:1"
	"BUILD_FILE_CHANGED:buildfile:*"
	"COMPOSE_ENV_REMOVED:envkey:*"
	"COMPOSE_ENV_ADDED:envkey:*"
)

# release_rules <assoc-array-name> — what a release's data must say beyond each key's type and cardinality, read
# from the data alone (no host.conf). One place for both readers: 01 (release_coherent, before it writes anything)
# and st-ops propose (this file at kit-head, before a request exists). R53 (#1740) passed both without
# st-test-agent and found out at 06, after the deploy. Prints the first problem and returns 1.
release_rules() {
	local -n _rr=$1
	local k
	[ "${_rr[FROM]}" != "${_rr[TARGET]}" ] || { echo "FROM and TARGET are the same commit"; return 1; }
	if [ "${_rr[MIGRATION]}" != none ] && [ "${_rr[MIGRATION]}" -le "${_rr[LEDGER_VERSION]}" ]; then
		echo "MIGRATION (${_rr[MIGRATION]}) must be above LEDGER_VERSION (${_rr[LEDGER_VERSION]})"
		return 1
	fi
	if [ -n "${_rr[MIGRATION_DROPS]-}" ] && [ "${_rr[MIGRATION]}" = none ]; then
		echo "MIGRATION_DROPS needs a MIGRATION"
		return 1
	fi
	# 06 runs the acceptance with the deterministic runtime: a release that does not declare it cannot pass.
	printf '%s\n' "${_rr[ACP_RUNTIME]-}" | grep -qx st-test-agent ||
		{ echo "ACP_RUNTIME=st-test-agent missing: the release does not declare the st-test-agent runtime"; return 1; }
	if [ -n "${_rr[ACP_DEFAULT_RUNTIME]-}" ]; then
		printf '%s\n' "${_rr[ACP_RUNTIME]}" | grep -qxF -- "${_rr[ACP_DEFAULT_RUNTIME]}" ||
			{ echo "ACP_DEFAULT_RUNTIME is not in ACP_RUNTIME"; return 1; }
	fi
	for k in BUILD_FILE_CHANGED COMPOSE_ENV_REMOVED COMPOSE_ENV_ADDED; do
		[ -z "$(printf '%s\n' "${_rr[$k]-}" | sort | uniq -d)" ] || { echo "$k lists the same value twice"; return 1; }
	done
	[ -z "$(comm -12 <(printf '%s\n' "${_rr[COMPOSE_ENV_REMOVED]-}" | sort) <(printf '%s\n' "${_rr[COMPOSE_ENV_ADDED]-}" | sort))" ] ||
		{ echo "a key cannot be both COMPOSE_ENV_REMOVED and COMPOSE_ENV_ADDED"; return 1; }
	# The app's compose environment can only change through docker-compose.yml.
	if [ -n "${_rr[COMPOSE_ENV_REMOVED]-}${_rr[COMPOSE_ENV_ADDED]-}" ]; then
		printf '%s\n' "${_rr[BUILD_FILE_CHANGED]-}" | grep -qx docker-compose.yml ||
			{ echo "COMPOSE_ENV_REMOVED/ADDED need BUILD_FILE_CHANGED=docker-compose.yml"; return 1; }
	fi
	return 0
}

# <LOG>/run.conf, written by 01 (same format, same parser): what later steps need from the preflight.
# shellcheck disable=SC2034
RUN_SCHEMA=(
	"RUN_CONF_VERSION:confversion:1"
	"LOG:abspath:1"
	"WR:abspath:1"
	"API_PORT:uint:1"
	"KIT_HEAD:sha40:1"
	"RELEASE_CONF_SHA256:sha256:1"
	"HOST_CONF_SHA256:sha256:1"
)
