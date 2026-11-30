# 4C benchmark (issue #865, T1)

The same scenarios against a lab backend **before** (Cloudflare D1) and **after** (local SQLite). Lab
only: every address is loopback and `lab.sh` refuses production's account or database. Agents run
`st-test-agent` (no model). The backend is not modified.

| File | What it is |
|---|---|
| `lab.sh` | the lab and the steps, one word each |
| `d1-proxy.mjs` | between the backend and D1 (`D1_API_BASE`, the seam the labs already use): counts rows and stops at the budget |
| `d1-proxy.check.mjs` | checks of that budget, against a fake D1 (no network) |
| `probe.cjs` | preloaded in the backend: event-loop delay, CPU, RSS, cgroup |
| `seed.mjs` | guard / wipe / the 1,000 messages of history |
| `bench.mjs` | the scenarios and the report |

## Budget

200,000 rows read and 10,000 written per UTC day, enforced by the proxy — the only way from the lab to
D1, so it covers the backend, the runners, the seed and the backup:

- The backend reports rows read (`/api/admin/stats`) but not written. The proxy sums `meta.rows_read` and
  `meta.rows_written` of **every** answer; the report prints its rows read next to the backend's own.
- A statement is forwarded only if the day's total plus a reserve for each one in flight stays under the
  cap. The ledger is a file per UTC day, so it adds up across steps, restarts and runs. The cap can be
  lowered, never raised.
- Error 7500 or HTTP 429 latches: nothing else is sent that day, nothing is retried. One exception: the
  "duplicate column name" that migrations 2–9 cause on purpose on an empty database, on `ALTER TABLE` only.
- What other scripts spent on that D1 the same day (T0) is added with `lab.sh spent <read> <written>`
  before anything else.
- The credentials stay in `D1_ENV_FILE`, mounted read-only and read by `node --env-file` inside the
  containers; the proxy passes the Authorization header through and keeps nothing.

A message of history costs 13 rows written (its row, 10 indexes, the topic's activity and its index), so
1,000 do not fit in one day: **two days**. Measured locally with miniflare's D1, which answers the same
`meta`; the real one may differ, and the cap is what protects the budget, not these figures:

| Step | Rows read | Rows written |
|---|---|---|
| `wipe` of a lab with ~1,300 messages | ~2,600 | 30 |
| first `up` (30 migrations) + `setup` | ~4,100 | ~570 |
| `seed`, 1,000 messages | ~6,000 | ~13,000 |
| `run` | ~140,000 | ~4,600 |
| `up` on a later day | < 100 | 0 |

`run` refuses to start (exit 4) with less than 150,000 / 5,000 left; `seed` stops by itself (exit 5) and
continues another day.

## Running it (D1)

Node 22 and Docker on the host; nothing to install. From a checkout of the SHA:

```bash
export D1_ENV_FILE=/home/diego/lab-d1.env        # the three variables
node experiments/4c/d1-proxy.check.mjs           # 10 PASS
# Each day, first, if T0 ran that day: experiments/4c/lab.sh spent <read> <written>
# Day 1
experiments/4c/lab.sh wipe && experiments/4c/lab.sh up && experiments/4c/lab.sh setup
experiments/4c/lab.sh seed                       # exit 5 at ~700 messages: expected
experiments/4c/lab.sh pause
# Day 2 (after 00:00 UTC)
experiments/4c/lab.sh up && experiments/4c/lab.sh seed
experiments/4c/lab.sh run                        # ~15–25 min; refuses if the day has too little left
experiments/4c/lab.sh pause                      # `down` removes the containers, the network and the image
```

Nothing else should use that D1 during `run`. A rehearsal without Cloudflare: `ENGINE=shim` (same steps).
After PR1: `ENGINE=sqlite BACKEND_ARGS='-v …:… -e … -e SQLITE_FILE=…'`, same steps, then
`node bench.mjs compare before.json after.json`.

## What the numbers are

- Times are the client's, on the same host, to the last byte of the body, nearest-rank percentiles. With
  fewer than 100 samples the p99 is the maximum; `n` is printed. Connections are warm: a warm-up phase
  (a message to every context, board and topic reads) and each scenario's first calls are discarded.
- **D1 p50/p95/p99** is one statement from the proxy to D1 over kept-alive connections; "conexiones
  nuevas" counts the ones that had to be opened.
- **The proxy costs something SQLite will not pay:** measured locally (miniflare, a D1 with no network, so nothing hides it): 1–2 ms on most
  requests and ~4 ms on the topic page of 100 messages (p50, two alternated runs). It is in the D1 side of every
  comparison; subtract it where it matters.
- *enviar → tomado* ends when the `running` frame reaches `/ws/acp`. *tomado → terminado* and the consult
  chain include the test agent's and the runner's own fixed waits (~2.2 s a turn): compare *enviar →
  tomado*, not those, for the database.
- *event loop* is the delay of the backend's main thread above the sampler's 5 ms resolution. With the
  engine in a Worker Thread it stays the main thread's; CPU and RSS are the whole process's, the worker's
  included. The container's numbers (cgroup) are the backend's alone (the proxy is another container).
- *arranque*: `docker start` → `/api/auth/status` answers, and the same from the process's start.
- The terminal echo is one character typed, sent back by the tty of a tmux tab over the real WebSocket.
- The topic's read mark is set between scenarios, not inside *abrir conversación*: it is a write.
