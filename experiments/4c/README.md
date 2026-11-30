# 4C on the real engine: T2 (issue #865)

Lab only: loopback, own network, own `WORKSPACE_ROOT`, own database directory, agents run `st-test-agent`
(no model). The backend is not modified; what is preloaded only measures (`probe.cjs`, `trace.cjs`) or
holds a step so that a window can be hit (`stall.cjs` on SIGUSR2, `pause.cjs` in a restore).

| File | What it is |
|---|---|
| `lab.sh` | the lab: `up`, `setup`, `seed`, `run` (benchmark), `t2 <section>…`, `down`, `wipe` |
| `bench.mjs`, `probe.cjs` | the benchmark of T1, **byte for byte** (branch `work/4c-bench`, the D1 side) |
| `seed.mjs` | the same 1,000 messages, written into the SQLite file |
| `t2.mjs` | the sections: `guards`, `restart`, `logs`, `backup`, `dr`, `import` (what each proves: its header) |
| `trace.cjs` | every statement that changed the database, and when the server started listening |
| `dbdiff.cjs` | two closed database files, table by table |

What changed in `lab.sh` from T1: one engine, so no D1 proxy, no budget, no shim and no `spent`;
`up` creates the database with `db:init` and mounts its directory; `seed` writes the file with the backend
stopped; the two D1 scripts (`d1-proxy*.mjs`) are gone from here.

```bash
cd experiments/4c
./lab.sh up && ./lab.sh setup && ./lab.sh seed && ./lab.sh run     # benchmark, ~8 min
./lab.sh t2 guards                                                 # ~3 min
./lab.sh t2 restart                                                # ~4 min
./lab.sh t2 logs                                                   # ~2 min
./lab.sh t2 backup                                                 # ~3 min
./lab.sh t2 dr                                                     # ~1 min; removes lab A's session containers
# with the D1 lab of work/4c-bench paused, its own database and containers untouched by the sections above:
D1_ENV_FILE=/home/diego/lab-d1.env ./lab.sh t2 import              # ~6 min
./lab.sh down && ./lab.sh wipe
```

`t2 import` once per D1 lab: a second one reuses message ids the runners already logged, and its
"exactly once" check fails for that reason. Then `node bench.mjs compare <d1>.json <sqlite>.json`.

## The T3 step

`t3-boot.sh <DB_DIR> <empty out dir>` (header: what it does and what it touches): after the import's GO
and before the real start, a boot of the new build on a COPY of the imported database that nobody can
reach. `t3-verdict.cjs` compares the two files. GO: nothing changed, or only what a boot rebuilds from
Docker (a session whose container is in fact not running; the port mappings).

## What the benchmark's numbers are

- Times are the client's, on the same host, to the last byte of the body, nearest-rank percentiles; with
  fewer than 100 samples the p99 is the maximum. Connections are warm; first calls are discarded.
- *enviar → tomado* ends when the `running` frame reaches `/ws/acp`; *tomado → terminado* and the consult
  chain include fixed waits of the test agent and the runner (~2.2 s a turn).
- *event loop* is the main thread's delay over the sampler's 5 ms; CPU and RSS are the whole process's,
  the database worker included.
- The D1 side pays 1–4 ms for its counting proxy (T1, measured).
