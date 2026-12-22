#!/bin/bash
# 02c-finish.sh — RECOVERY ONLY: re-runs the tail of 02-backup.sh (M manifest, migration step, tool removal,
# .st-control copy) for a run whose backup already passed 02's manifest check but stopped afterwards.
# Refuses anything else (no backup-verified marker, tool image gone, tail already done).
#
# Usage: bash bin/02c-finish.sh <LOG>
# Last line: RESULT 02c-finish <OK|FAIL|USAGE> rc=<n>   (exit 0 / 1 / 2)
set -uo pipefail
KIT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../lib/checks.sh
source "$KIT/../lib/checks.sh"
# shellcheck source=lib/conf.sh
source "$KIT/lib/conf.sh"
# shellcheck source=lib/common.sh
source "$KIT/lib/common.sh"
# shellcheck source=lib/backup.sh
source "$KIT/lib/backup.sh"
kit_begin 02c-finish
[ $# = 1 ] || usage "02c-finish.sh <LOG>"
load_run "$1"
test ! -e "$LOG/st-control-copy-dir.txt" || stop "02's tail already completed for this LOG"
TOOL="st-backup-tool:${TARGET:0:12}"
backup_tail
