#!/bin/bash
# 05-verify.sh — read-only verification after 04: compares with 01's snapshots and the release data.
# Writes nothing to a session or an agent. The only non-GET call is a probe that cannot write: DELETE of an
# unknown project id (404).
#
# Usage: bash bin/05-verify.sh <LOG> | tee <LOG>/verify.txt
# Last line: RESULT 05-verify <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
kit_begin 05-verify
[ $# = 1 ] || usage "05-verify.sh <LOG>"
load_run "$1"
test -s "$LOG/deploy-started.txt" && test -s "$LOG/new-image.txt" || stop "04 did not restart the app for this LOG"
FAIL=0
CHK_FAILS=0
PUB=${H[PUBLIC_API]}
ORIGIN=${H[PAGES_ORIGIN]}
APP=$(app_id)
OLD=$(cat "$LOG/old-image.txt")
NEW=$(cat "$LOG/new-image.txt")
SINCE() { log_since "$LOG/app-after.log" "$(cat "$LOG/deploy-started.txt")"; }
T=$(mint_token 900)
[ -n "$T" ] || stop "could not mint the owner token (TOKEN_OWNER_USER_ID) — the API checks would be vacuous"

echo "── health, code, images ──"
chk "health (loopback)" "$(curl -sf "$API/health")" '{"ok":true}' health-loopback
chk "health (public)" "$(curl -sf -m 15 "$PUB/health")" '{"ok":true}' health-public
chk "/api/auth/status" "$(curl -s -o /dev/null -w '%{http_code}' "$API/api/auth/status")" 200 auth-status
chk "checkout HEAD = TARGET" "$(g rev-parse HEAD)" "$TARGET" checkout-head
# What `st wait deploy <sha>` compares (5C): the RUNNING backend must answer the target. null or another commit
# FAILs; an image that declares no ST_BUILD_SHA (a target before 5C) has no such route and is only noted.
if [ "$(image_build_sha "$NEW")" = absent ]; then
	echo "  note: the running image declares no ST_BUILD_SHA (a target before 5C): /api/version not checked"
else
	chk "/api/version = TARGET" "$(curl -s -m 15 -H "Cookie: st_token=$T" "$API/api/version")" "{\"sha\":\"$TARGET\"}" api-version
fi
chk "checkout tree = the backed-up target tree" "$(g rev-parse 'HEAD^{tree}')" "$(cat "$LOG/target-tree.txt")" checkout-tree
if [ -n "$EXC" ]; then
	chk "exception intact" "$(sha256sum "$ST/$EXC" | cut -d' ' -f1)" "$(cat "$LOG/exception.sha256")" exception-intact
	chk "worktree = exception only" "$(g status --porcelain --untracked-files=all | tr '\n' ';')" " M $EXC;" worktree-exception-only
else
	chk "worktree clean" "$(g status --porcelain --untracked-files=all | wc -l)" 0 worktree-clean
fi
chk "running image = the one 04 built" "$(docker inspect "$APP" --format '{{.Image}}')" "$NEW" running-image
if [ "$NEW" = "$OLD" ]; then
	chk "image unchanged is allowed by the release (NEW_IMAGE)" "${R[NEW_IMAGE]}" may-equal image-unchanged-allowed
else
	echo "  ok: new image ${NEW:7:12} differs from the old ${OLD:7:12}"
fi
chk "running dist = clean build of the target (M)" "$(docker exec "$APP" sh -c 'cd /app && find dist -type f | LC_ALL=C sort | xargs sha256sum' | diff -q - "$LOG/M-dist-all.txt" >/dev/null && echo same || echo differ)" same running-dist
chk "rollback tag still the old image" "$(docker image inspect "$RB_TAG" --format '{{.Id}}')" "$OLD" rollback-tag
chk "probe tag gone" "$(docker image inspect st-rbprobe-app:latest >/dev/null 2>&1 && echo present || echo gone)" gone probe-tag-gone
chk "session image unchanged" "$(docker image inspect "${H[SESSION_IMAGE]}" --format '{{.Id}}')" "$(cat "$LOG/session-image-before.txt")" session-image

echo "── sessions untouched ──"
sessions_snapshot >"$LOG/sessions-after.txt"
chk "session containers identical (id, image, status, StartedAt)" "$(diff -q "$LOG/sessions-before.txt" "$LOG/sessions-after.txt" >/dev/null && echo same || echo differ)" same sessions-identical
sessions_changed "$LOG/sessions-before.txt" "$LOG/sessions-after.txt"
docker ps -a --format '{{.Names}} {{.ID}} {{.Status}}' | sort >"$LOG/all-containers-after.txt"
changed=$(diff <(awk '{print $1, $2}' "$LOG/all-containers-before.txt") <(awk '{print $1, $2}' "$LOG/all-containers-after.txt") | grep -E '^[<>]' | awk '{print $2}' | sort -u | tr '\n' ' ')
chk "containers changed by the deploy: the app only" "$changed" "${H[APP_CONTAINER]} " containers-changed
main_procs >"$LOG/claude-main-after.txt"
chk "MAIN claude processes (pane CLIs) identical" "$(diff -q "$LOG/claude-main-before.txt" "$LOG/claude-main-after.txt" >/dev/null && echo same || echo differ)" same main-claude-procs
panes_snapshot >"$LOG/panes-after.txt"
chk "tmux panes: every pane of the preflight still there with its pid (new panes allowed)" "$(panes_lost "$LOG/panes-before.txt" "$LOG/panes-after.txt")" "" tmux-panes
echo "  info: panes opened since the preflight: $(panes_added "$LOG/panes-before.txt" "$LOG/panes-after.txt")"
acp_runners_snapshot >"$LOG/acp-runners-after.txt"
chk "ACP runner loops: the same slots as before" "$(tr '\n' ';' <"$LOG/acp-runners-after.txt")" "$(tr '\n' ';' <"$LOG/acp-runners-before.txt")" acp-runner-loops
acp_slots_check "$LOG/acp-runners-after.txt" acp-slots

echo "── configuration (names and hashes only) ──"
chk ".env unchanged" "$(sha256sum "$ST/.env" | cut -d' ' -f1)" "$(cat "$LOG/env-sha-before.txt")" env-file
envsnap "$APP" "$NEW" >"$LOG/env-full-after.txt"
# Identical to the preflight except for the keys the release declares removed/added (COMPOSE_ENV_*): the
# app container's environment is compose's (no env_file), so both move by the same declared keys.
env_delta_check "container env vs the preflight (KEY=sha256)" "$LOG/env-full-before.txt" "$LOG/env-full-after.txt" env-container
compose_env_snapshot >"$LOG/compose-env-after.txt"
env_delta_check "compose app environment vs the preflight" "$LOG/compose-env-before.txt" "$LOG/compose-env-after.txt" env-compose
chk "/auth/status features on = host.conf FEATURE_ON" "$(curl -s "$API/api/auth/status" | python3 -I -c 'import json,sys; print(" ".join(sorted(k for k,v in json.load(sys.stdin).get("features",{}).items() if v)))')" "$(lst H FEATURE_ON | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')" features-on

echo "── schema and data ──"
sleep 3
dc logs --no-color --timestamps "${H[APP_SERVICE]}" >"$LOG/app-after.log" 2>&1
DLOG=$(SINCE) || stop "no timestamped log line since the restart — the boot-log checks would be vacuous"
SINCE | grep -oE '\[db\] (applying migration [0-9]+[^"]*|migrations complete[^"]*)' | sed 's/^/  log: /'
NMIG=0
MIG=${R[MIGRATION]}
LV=${R[LEDGER_VERSION]}
[ "$MIG" = none ] || NMIG=$((MIG - LV))
chk "boot log: migrations applied since the restart" "$(count_fixed "$DLOG" '[db] applying migration')" "$NMIG" migrations-applied
chk "boot log: migrations complete" "$(count_fixed "$DLOG" '[db] migrations complete' | awk '{print ($1>0)?"yes":"no"}')" yes migrations-complete
EL=$(expected_ledger)
chk "ledger (max, rows)" "$(q 'SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations')" "[{\"v\":$EL,\"n\":$EL}]" ledger
# What may be missing is what the RUNNING image's migrations declare, read again here: 02 compared the release
# with a build of the target, this compares it with what actually started. A list that cannot be read fails the
# check with its reason; it never counts as "this release drops nothing".
if DECL=$(image_declared_drops "$NEW" "$LV" "$EL" 2>"$LOG/drops-read.err"); then
	DECL=$(sed '/^$/d' <<<"$DECL" | tr '\n' ' ')
else
	DECL="unreadable: $(tr '\n' ' ' <"$LOG/drops-read.err" | cut -c1-200)"
fi
chk "the running image's migrations above v$LV declare exactly MIGRATION_DROPS" "$DECL" "$(lst R MIGRATION_DROPS | LC_ALL=C sort | tr '\n' ' ')" migration-drops
schema_snapshot >"$LOG/schema-after.txt"
if [ "${R[MIGRATION]}" = none ]; then
	# No migration: nothing may be missing, new or different — and a failure names the objects (a bare "differ"
	# sent the reader to diff two files under /root).
	chk "schema: every object of the preflight still there (the release declares no migration)" "$(schema_missing "$LOG/schema-before.txt" "$LOG/schema-after.txt" "")" "" schema-kept
	chk "schema: no object new or with another sql (the release declares no migration)" "$(schema_changed "$LOG/schema-before.txt" "$LOG/schema-after.txt")" "" schema-unchanged
	chk "schema snapshots identical, byte for byte" "$(diff -q "$LOG/schema-before.txt" "$LOG/schema-after.txt" >/dev/null && echo same || echo differ)" same schema-identical
else
	chk "schema: every object of the preflight still there, but those of the tables the release declares dropped" "$(schema_missing "$LOG/schema-before.txt" "$LOG/schema-after.txt" "$(drops_tables)")" "" schema-kept-but-drops
	chk "declared drops applied (each table and column is gone)" "$(drops_left)" "" drops-applied
fi
chk "ACP agents unchanged; messages not fewer, max id not lower" "$(python3 -I -c 'import json,sys; b=json.loads(sys.argv[1])[0]; a=json.loads(sys.argv[2])[0]; print("ok" if a["a"]==b["a"] and a["m"]>=b["m"] and a["x"]>=b["x"] else "before %s after %s"%(b,a))' "$(cat "$LOG/acp-before.txt")" "$(q 'SELECT (SELECT COUNT(*) FROM acp_agents) AS a, (SELECT COUNT(*) FROM agent_messages) AS m, (SELECT COALESCE(MAX(id),0) FROM agent_messages) AS x')" 2>/dev/null)" ok acp-counts
chk "ACP agents (name, project, session) identical" "$(q 'SELECT name, project_id, session_id FROM acp_agents ORDER BY name')" "$(cat "$LOG/acp-agents-before.txt")" acp-agents-identical
if [ "$(cat "$LOG/fence-column.txt")" = yes ] && ! has_column sessions recreate_fence; then
	# The column went with this release: only a declared drop may take it, and the count still has to match.
	chk "sessions.recreate_fence is gone because the release declares it" "$(drops_columns | grep -cxF sessions.recreate_fence)" 1 fence-column-dropped
	chk "sessions count unchanged" "$(q 'SELECT COUNT(*) AS n FROM sessions' | sed -E 's/^\[\{"n":([0-9]+)\}\]$/\1/')" "$(sed -E 's/^\[\{"n":([0-9]+),"s":[0-9]+\}\]$/\1/' "$LOG/fence-before.txt")" sessions-count
else
	chk "sessions count and recreate_fence sum unchanged (no recreation in a deploy)" "$(fence_snapshot)" "$(cat "$LOG/fence-before.txt")" sessions-fence
fi
lost=$(python3 -I - "$(cat "$LOG/backup-dir.txt")/manifest.json" "$(q "SELECT name FROM sqlite_master WHERE type='table'")" "$(drops_tables)" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))["tables"]; live = {r["name"] for r in json.loads(sys.argv[2])}; dropped = set(sys.argv[3].split())
print(" ".join(sorted(t for t in m if t not in live and t not in dropped)) or "ok")
PY
)
chk "every table of the pre-deploy backup still exists, but those the release declares dropped" "$lost" ok backup-tables

echo "── retired capture (R15: removed with #733/#734) ──"
# The capture's files and data stay on disk until the owner's data step; a deploy must not touch them, and the
# retired surfaces must stay gone (a 404, never a half-working route).
(cd "$WR" && find .claude-managed .st-control -type f \( -name conversation.json -o -name relay.enabled -o -name 'capture-attestation.*' \) -printf '%p %s %T@\n' 2>/dev/null | sort) >"$LOG/capture-files-after.txt"
chk "capture files unchanged" "$(diff -q "$LOG/capture-files-before.txt" "$LOG/capture-files-after.txt" >/dev/null && echo same || echo differ)" same capture-files
chk "conversations route retired (404)" "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: st_token=$T" "$API/api/sessions/${H[WS_TEST_SESSION]}/conversations?capture=0")" 404 conversations-retired

echo "── image pins (#521) ──"
chk "boot log: the excepted images named" "$(count_fixed "$DLOG" 'excepted (2026-11-03 containerd tag rebuild')" "${R[PINS_EXCEPTED]}" pins-excepted
chk "boot log: no NO-GO, no NEW missing image" "$(grep -cE 'image pins gate NO-GO|is MISSING and no exception' <<<"$DLOG")" 0 pins-no-nogo
chk "boot log: image pins gate GO" "$(count_fixed "$DLOG" '[docker] image pins gate: GO' | awk '{print ($1>0)?"yes":"no"}')" yes pins-gate-go
GA=$(docker exec "$APP" npm run -s images:pins 2>/dev/null)
RCA=$?
echo "$GA" >"$LOG/gate-after.json"
chk "images:pins (running backend)" "$RCA $(pins_summary "$GA")" "0 $(pins_expected)" images-pins
chk "pin tags: none created" "$(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -c '^shared-terminal-session-pin:')" "$(cat "$LOG/pin-tags-before.txt")" pin-tags
chk "prune --write refused by the CLI (exit 2, nothing removed)" "$(docker exec "$APP" node dist/imagePinsCli.js prune --write >/dev/null 2>&1; echo $?)" 2 prune-refused

echo "── WebSockets ──"
# The script prints one line per upgrade and, last, the cases that did not answer as expected ("ok" if none): the
# verdict goes through chk, so it has an id and is counted (#1442).
WS=$(python3 -I - "${H[WS_TEST_SESSION]}" "$PUB" "$ORIGIN" "$T" "${RUN[API_PORT]}" <<'PY'
import socket, ssl, base64, os, sys
sid, pub, origin, tok, port = sys.argv[1:6]
def ws(path, tok=None, origin=origin, local=False):
    host = "localhost" if local else pub.split("://", 1)[1]
    s = socket.create_connection((host, int(port) if local else 443), timeout=10)
    if not local: s = ssl.create_default_context().wrap_socket(s, server_hostname=host)
    key = base64.b64encode(os.urandom(16)).decode()
    h = f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
    if origin: h += f"Origin: {origin}\r\n"
    if tok: h += f"Cookie: st_token={tok}\r\n"
    s.sendall((h + "\r\n").encode()); data = s.recv(4096)
    status = data.split(b" ", 2)[1].decode() if data.startswith(b"HTTP/") else "?"
    tail = data.split(b"\r\n\r\n", 1)[1] if b"\r\n\r\n" in data else b""
    if status == "101":
        try:
            s.settimeout(3)
            while len(tail) < 4096 and b'"hello"' not in tail and b"Unauthorized" not in tail:
                b = s.recv(4096)
                if not b: break
                tail += b
        except Exception: pass
    s.close(); return status, tail[:200]
r = {}
r["terminal no cookie (public)"] = ws(f"/ws/sessions/{sid}?tab=verify&cols=80&rows=24")
r["terminal bad origin + cookie (loopback)"] = ws(f"/ws/sessions/{sid}?tab=verify&cols=80&rows=24", tok, "https://evil.example.com", local=True)
r["retired conversation + cookie (public)"] = ws(f"/ws/conversation/{sid}", tok)
r["acp + cookie (loopback)"] = ws("/ws/acp", tok, local=True)
r["unknown path (loopback)"] = ws("/ws/nope", None, None, local=True)
for k, v in r.items(): print(f"  {k}: {v[0]} {v[1][:80]!r}")
want = {"terminal no cookie (public)": ("101", b"Unauthorized"),
        "terminal bad origin + cookie (loopback)": ("403", None),
        "retired conversation + cookie (public)": ("404", None),
        "acp + cookie (loopback)": ("101", b'"hello"'),
        "unknown path (loopback)": ("404", None)}
bad = [k for k, (st, body) in want.items() if r[k][0] != st or (body is not None and body not in r[k][1])]
print("; ".join(bad) or "ok")
PY
)
sed '$d' <<<"$WS"
chk "WebSockets: the five upgrades answer as expected" "$(tail -n 1 <<<"$WS")" ok websockets

echo "── projects and ACP agents ──"
chk "projects: list answers" "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: st_token=$T" "$API/api/projects")" 200 projects-list
code=$(curl -s -o "$LOG/proj-del.txt" -w '%{http_code}' -X DELETE -H "Cookie: st_token=$T" "$API/api/projects/00000000-0000-4000-8000-000000000000")
chk "projects: archive route mounted (unknown id ⇒ 404 project-not-found)" "$code $(grep -c 'project-not-found' "$LOG/proj-del.txt")" "404 1" projects-archive-route
chk "/api/acp/agents = the agents in the database" "$(curl -s -H "Cookie: st_token=$T" "$API/api/acp/agents" | python3 -I -c 'import json,sys; print(sorted(a["name"] for a in json.load(sys.stdin)))')" "$(python3 -I -c 'import json,sys; print(sorted(r["name"] for r in json.loads(sys.argv[1])))' "$(cat "$LOG/acp-agents-before.txt")")" acp-agents-api
if [ -n "${R[ACP_DEFAULT_RUNTIME]-}" ]; then
	chk "/api/acp/runtimes: default and available" "$(curl -s -H "Cookie: st_token=$T" "$API/api/acp/runtimes" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print(d["default"], ",".join(sorted(d["available"])))')" "${R[ACP_DEFAULT_RUNTIME]} $(lst R ACP_RUNTIME | LC_ALL=C sort | tr '\n' ',' | sed 's/,$//')" acp-runtimes
fi
# Slots: the claim is what keeps these true; after a restart nothing may have slipped through it.
chk "ACP: no two running messages of one agent in the same context" "$(q "SELECT to_id, context, COUNT(*) AS n FROM agent_messages WHERE state = 'running' GROUP BY owner_user_id, to_id, context HAVING COUNT(*) > 1")" "[]" acp-running-context
chk "ACP: no agent runs more messages than its max_concurrency" "$(q "SELECT a.name, a.max_concurrency, COUNT(*) AS n FROM acp_agents a JOIN agent_messages m ON m.to_id = a.name AND m.owner_user_id = a.owner_user_id WHERE m.state = 'running' GROUP BY a.agent_id HAVING COUNT(*) > a.max_concurrency")" "[]" acp-max-concurrency
# ACP is always on since #720 (no flag, no "ACP agents ENABLED" line): the runner line is the evidence.
# The backend writes one of two lines (#454): "runner installed in …" when it copied the package, "runner already
# installed in … (unchanged)" when the host's copy was already the image's — a release that does not touch
# acp-runtime (R41). The line alone says the step ran; the files say what it left.
chk "boot log: ACP runner installed, or already the image's" "$(($(count_fixed "$DLOG" '[acp] runner installed in ') + $(count_fixed "$DLOG" '[acp] runner already installed in ') > 0))" 1 runner-log
chk "ACP runner on the host = the running image's package (bin/st, package.json, its *.mjs, skills/)" "$(runner_package_sums host "$WR/.acp-runtime/st" "$NEW")" "$(runner_package_sums image "$NEW")" runner-hash
# Old project logs (retired D1–D3), if still on disk: untouched, byte for byte (append-only proof).
if [ -s "$LOG/projects-sha-before.txt" ]; then
	rewritten=""
	while read -r f sz h; do
		[ "$(head -c "$sz" "$f" 2>/dev/null | sha256sum | cut -d' ' -f1)" = "$h" ] || rewritten="$rewritten${f#"$WR"/} "
	done <"$LOG/projects-sha-before.txt"
	chk ".projects: every pre-deploy file's bytes unchanged ($(wc -l <"$LOG/projects-sha-before.txt") files)" "$rewritten" "" projects-bytes
	chk ".projects writer lock not held" "$(flock_held "$WR/.projects/.writer.lock")" "$(test -e "$WR/.projects/.writer.lock" && echo not-held || echo no-file)" projects-lock
fi

echo "── Pages (main) ──"
B=$(curl -s -m 15 "$ORIGIN/" | grep -oE '/assets/index-[A-Za-z0-9_-]+\.js' | head -1)
curl -s -m 30 "$ORIGIN$B" >"$LOG/pages-bundle.js"
chk "Pages bundle fetched ($B)" "$(test -s "$LOG/pages-bundle.js" && echo yes)" yes pages-bundle
# The n-th declared text, in the release file's order: one id per entry, each printed once.
n=0
while IFS= read -r x; do
	[ -n "$x" ] || continue
	n=$((n + 1))
	chk "Pages bundle carries: $x" "$(grep -cF -- "$x" "$LOG/pages-bundle.js" | awk '{print ($1>0)?"yes":"no"}')" yes "pages-text.$n"
done < <(lst R PAGES_TEXT)
n=0
while IFS= read -r x; do
	[ -n "$x" ] || continue
	n=$((n + 1))
	chk "Pages bundle does not carry: $x" "$(grep -cF -- "$x" "$LOG/pages-bundle.js")" 0 "pages-absent.$n"
done < <(lst R PAGES_ABSENT_TEXT)
rm -f "$LOG/pages-bundle.js"

echo "── errors since the restart (information) ──"
grep -E '"level":(50|60)' <<<"$DLOG" | grep -v verifyWsToken | cut -c1-220 >"$LOG/app-errors-after.txt" || true
echo "  error-level lines: $(wc -l <"$LOG/app-errors-after.txt")"
cat "$LOG/app-errors-after.txt"

# What the NEXT release's data needs from this host (the operator cannot read /root): printed, not secret.
echo "── for the next release's data (information) ──"
echo "  FROM=${R[TARGET]}"
echo "  FROM_IMAGE=$NEW"
echo "  P_DIST_FILE=$LOG/new-image-dist-all.txt"
echo "  P_DIST_LINES=$(wc -l <"$LOG/new-image-dist-all.txt")"
echo "  P_DIST_SHA256=$(sha256sum "$LOG/new-image-dist-all.txt" | cut -d' ' -f1)"
echo "  LEDGER_VERSION=$(expected_ledger)"

# Last: every failure above went through chk with its id, and this says it did (#1442). verify-fail-count is never
# on the list of acceptable failures, and st-ops refuses an output without it in ok.
echo "── failures reported ──"
chk_tally verify-fail-count
[ "$FAIL" = 0 ]
