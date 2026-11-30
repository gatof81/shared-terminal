# 4C / T0 — spike (throwaway)

Evidence for the report in issue #865. Nothing here is production code; delete with 4C.

| Point | Script | Output (node v22.23.5 / SQLite 3.54.1) |
|---|---|---|
| 1 | `d1-compare-all.sh` (needs the three D1 variables; `--local` = node:sqlite only) | `out/d1-local.txt`, `out/nul.txt` |
| 3 | `errors.sh` (gcc; fills `/dev/shm`) | `out/errors.txt` |
| 4 | `worker/run.sh` (needs `npm ci` in `backend/`) | `out/worker.txt` |
| 5 | `backup.mjs`, `copy-verify.mjs` | `out/backup.txt`, `out/copy-verify.txt` |
| 6 | `restore-guard.mjs` | `out/restore-guard.txt` |

`d1-compare-all.sh` against a mock: 250 requests, DDL plus one-row tables. The budget file (numbers only) is
`$SPIKE_BUDGET_FILE`, default `<tmpdir>/spike-4c-d1-budget.json`.
