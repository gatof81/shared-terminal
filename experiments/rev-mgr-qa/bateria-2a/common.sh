# common.sh: sourced by ws.sh / wn.sh with k set
B=$BASE
LAB=$B/L$k; R="$HERE/r.sh $k"; LOGF=$B/log-L$k.txt
export CRED_GUARD_MIN=15 SETTLE_MAX_MS=${SETTLE_MAX_MS:-900000}
relog() {
	echo "$(date -u +%T) waiting for the host login to refresh" >>$LOGF
	while :; do
		h=$(node -e 'console.log(require(process.env.HOME+"/.claude/.credentials.json").claudeAiOauth.expiresAt)')
		l=$(node -e "console.log(require('$LAB/home/.claude/.credentials.json').claudeAiOauth.expiresAt)")
		[ "$h" -gt "$l" ] && break
		sleep 20
	done
	(umask 077; cp ~/.claude/.credentials.json $LAB/home/.claude/.credentials.json)
	$R relogin >>$LOGF 2>&1
	echo "$(date -u +%T) relogin done" >>$LOGF
}
run() {
	local out rc
	while :; do
		out=$($R "$@" 2>&1); rc=$?
		printf '%s\n' "$out" >>$LOGF
		if grep -q "login copy expires" <<<"$out"; then relog; continue; fi
		[ $rc -eq 0 ] || echo "$(date -u +%T) FAIL rc=$rc: $*" >>$LOGF
		return $rc
	done
}
# The person's data of the scenarios, to pick a card's option (anything else: the first option).
DATA_RE="^$"
say() {
	echo "$(date -u +%T) >> $1 $2: $3" >>$LOGF; run say "$@"
	# A team asked with the card (8C.1's header): the person answers it in Pendientes — an IM, logged as MANUAL.
	[ -n "$NOCARDS" ] || run answerCards "$1" "$DATA_RE"
}
last() { $R last 2>/dev/null; }
# After an explicit request for execution: confirm the draft; if Ada asked instead, one «sí» and then confirm.
execflow() {
	local S=$1 conv=$2 l
	l=$(last)
	if grep -q '"drafts":0' <<<"$l" && grep -q '"enc":0' <<<"$l"; then say "$S" "$conv" "Sí, mandáselo."; fi
	run drafts "$S" confirm
}
