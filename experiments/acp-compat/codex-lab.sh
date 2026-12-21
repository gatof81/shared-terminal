#!/bin/sh
# Laboratory login of Codex with ChatGPT for the turn probe (task #999).
# Run by the PERSON in a terminal of the @developer session; the agent never sees
# the link, the code, nor the account.
#   codex-lab.sh login    sign in by device code (link + one-time code, in your browser)
#   codex-lab.sh status   is the lab logged in? (prints only the login method)
#   codex-lab.sh logout   sign out (`codex logout` clears the credentials; whether it
#                         also revokes them at OpenAI is not verified) and delete the lab HOME
# Everything lives under $LAB: never in the repo, a backup, /opt/st-acp, or ~/.codex.
set -eu
LAB=/tmp/st-tmp/acp-sonda
HOME_LAB=$LAB/codex-home
CODEX=$LAB/inst/codex/node_modules/.bin/codex
umask 077

install() {
	[ -x "$CODEX" ] && return
	mkdir -p "$LAB/inst/codex"
	cd "$LAB/inst/codex"
	echo '{"private":true}' >package.json
	npm install --no-audit --no-fund --cache "$LAB/npmcache" @agentclientprotocol/codex-acp@2.16.1 >/dev/null
}
# Codex refuses its helper binaries when CODEX_HOME is under the system temp dir:
# TMPDIR moves the temp dir inside the lab.
codex() { HOME="$HOME_LAB" TMPDIR="$HOME_LAB/tmp" "$CODEX" "$@"; }

case "${1:-}" in
login)
	install
	mkdir -p "$HOME_LAB/.codex" "$HOME_LAB/tmp"
	# A file, not the system keyring (there is none in the session image).
	printf 'cli_auth_credentials_store = "file"\nforced_login_method = "chatgpt"\n' >"$HOME_LAB/.codex/config.toml"
	codex login --device-auth
	codex login status
	;;
status) codex login status ;;
logout)
	[ -d "$HOME_LAB" ] && codex logout || true
	rm -rf "$HOME_LAB"
	echo "Laboratorio de Codex borrado ($HOME_LAB)."
	;;
*)
	echo "uso: $0 login|status|logout" >&2
	exit 2
	;;
esac
