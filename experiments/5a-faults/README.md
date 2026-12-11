# 5A·A — real faults in the lab (task #200, issue #1019)

What the scenarios prove, per cut: no accepted message is lost, none is sent to the
agent twice, what was interrupted is `uncertain` and visible (Pendientes + its
read-only report), the slots come back, and the persisted state matches the real one
after the restart. The agents run the deterministic test adapter
(`ACP_TEST_RUNTIME=1`, `acp-runtime/test-agent.mjs`): no model, everything else real.

| Scenario | Cut | Expected |
|---|---|---|
| `backend-sigterm` / `backend-sigkill` | backend process, 3 turns running (2 slots + work) and 3 pending | nothing interrupted (runners and adapters live in the containers), all done once |
| `claim-lost` | a claim applied in the DB, its 200 lost on the way, backend SIGKILL | runner's next claim 409 → judged "never sent" → released → runs once |
| `claim-held` | the claim never reaches the backend, backend SIGKILL | the message runs once |
| `settle-held` | an agent→agent request's result never reaches the backend, SIGKILL | runner retries; done once, one reply |
| `settle-lost` | the result applied (reply written by trigger), its answer lost, SIGKILL | retried POST is harmless: done once, ONE reply |
| `kill-runner` / `kill-adapter` | SIGKILL of the runner (slot 1) / the adapter mid-turn | the turn `uncertain` + report, not rerun; pending ones run |
| `kill-loop` | SIGKILL of the restart loop and the runner | only the watchdog brings the slot back |
| `container-bounce` | container stopped and started behind the backend's back, both slots mid-turn | watchdog relaunches; both `uncertain`, pending run, both slots back |
| `host-reboot` | backend SIGKILL + container stopped; backend back first, then `/start` | reconcile says stopped; both `uncertain`, pending run |
| `question-backend` | backend SIGKILL with a question open | the question survives; answered after, delivered once |
| `question-runner` | runner SIGKILL with a question open | `orphaned`, message `uncertain`, a late answer 409 |
| `work-creating-a` | backend SIGKILL while a work's `git worktree add` runs (slowed by a hook) | row stays `creating` with the worktree there; asking again → `active` |
| `work-creating-b` | (local only) backend SIGKILL before the git step ran, the step killed | row `creating`, nothing on disk; asking again creates it |

"Sent twice" is read from the runner's own message logs (`.st/acp/log/m-<id>.ndjson`
and any copy set aside): at most one `prompt` line per message. The test agent's
`violations.ndjson` (two adapters on one ACP session) must stay empty.

## Local (no Docker)

```bash
cd experiments/5a-faults
LAB=/tmp/e5f PORT_BASE=20000 local/lab.sh build HEAD [/path/to/backend/node_modules]
LAB=/tmp/e5f local/lab.sh reset
eval "export $(LAB=/tmp/e5f local/lab.sh env)"
RESULTS=/tmp/e5f/run.json node faults.mjs [scenario…]
```

`local/fakedock.mjs` is a minimal Docker API: "containers" are directories, execs are
local processes with rewritten paths; `stop`/`kill` SIGKILL every process of the
container, `start` marks it running (the backend relaunches the runner). Its limits:
processes share this host's `/proc` (no PID namespace), no cgroups, no entrypoint.
`faultproxy.mjs` sits between the runners and the backend (`ACP_BACKEND_URL`), so a
claim or a settle can be held or its answer lost at an exact point.

## Real Docker (lab-st.sh)

```bash
MODE=docker ST=http://127.0.0.1:3101 LAB_BACKEND=acplab-backend BE=./be-docker.sh node faults.mjs
```

Everything in a container goes through `docker exec`, the database is read inside the
backend container. The proxy scenarios and `work-creating-b` are skipped (they are
covered locally); what real Docker adds is PID namespaces, a real container stop and
the backend's own container lifecycle.
