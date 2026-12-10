# 5D — simulated GitHub and the 21-row matrix (task #223, issue #1019)

`sim.mjs` runs the 21-row matrix of #1019 (comment 7488591137, §8 of the owner's
request) against a lab Shared Terminal. That lab runs the deterministic test agent
(`ACP_TEST_RUNTIME=1`), and its GitHub is `ghsim.mjs`, reached through
`ACP_GITHUB_API_URL` (addendum 1). Every delivery leaves a countable effect: an
`agent_messages` row with `wait_id`, which the agent then runs. The evidence comes
from the API and from read-only reads of the lab's database file.

```bash
cd experiments/5d-sim
LAB=/tmp/e5d PORT_BASE=20400 local/lab.sh build <git ref> [/path/to/backend/node_modules]
LAB=/tmp/e5d local/lab.sh reset
eval "export $(LAB=/tmp/e5d local/lab.sh env)"
RESULTS=/tmp/e5d/run.json node --no-warnings sim.mjs [S1 S2 …]   # no args = all, ~25 min
```

Everything listens on 127.0.0.1, and nothing reaches GitHub or the Internet:

| Port | Service |
|---|---|
| PORT_BASE+1 | ghsim |
| PORT_BASE+3 | fake Docker |
| PORT_BASE+10 | backend |

`ACP_WAIT_POLL_MS=1000`. `$LAB/env.extra` is read on every backend start; the
matrix writes it there for:
- `ST_BUILD_SHA`;
- a short `ACP_WAIT_TTL_MS`;
- `ACP_MAX_RUNNING=1`;
- `ACP_MAX_CHAIN=2`.

## ghsim.mjs

ghsim serves the part of the API that `acp/externalWaits.ts` reads:
- GraphQL PR query: rollup with `CheckRun`/`StatusContext`, `isRequired`, `hasNextPage`, rollup oid;
- REST `branches/:b` (protection) and `rules/branches/:b`;
- `actions/runs/:id`, `compare/a...b`, the repo.

It also models:
- ETag/304;
- `x-ratelimit-*` and the GraphQL `rateLimit`;
- one token per repo: a token on someone else's repo gets 404 or GraphQL `NOT_FOUND`, and an unknown token gets 401.

**Control API under `/_sim`:**
- `repo`, `pr`, `checks`, `run`, `compare`;
- `fault {match, mode, times, repo?}`, where mode is `timeout | 500 | reset | 401 | 403 | quota | retry-after | graphql-forbidden`;
- `quota`;
- `log`: every read, with its token's repo and its GraphQL operation;
- `reset`.

## The lab

`local/` is the fake-Docker lab of `5a-faults`/`5a-isolation`. The containers are
directories, and their processes share this host's `/proc`. `lab.sh build` adds
two **lab-only** directives to the copy of the test agent. They are driven by
marker files in `<state>/test-agent`:
- `rewait` (row 17): when the agent gets a «fallaron» result for PR N, it runs `st wait pr N checks` again inside that delivery;
- `hold-system` (row 10): a delivered result runs a 25 s tool call.

## Matrix

| Row | Scenario | What `sim.mjs` does |
|---|---|---|
| S1 | fail → push → pass | failure on head 1 delivered once; re-declared on head 2; success once |
| S2 | the agent continues alone | `system` delivery in the declaring key: the topic, and a work (`ST_WORK`); the agent runs it |
| S3 | a merge unblocks a task | `st task link … --wait merged`; merged → delivered; the person closes it; `task-deps` once to the blocked task's assignee |
| S4 | deploy | `ST_BUILD_SHA` restart: `ahead` / `identical` → met; `behind` → open, then expired → Pendientes + «Dar por vista» |
| S5 | duplicates | the same state read N rounds; re-declare while open; re-declare after the result; force-push back to an evaluated sha |
| S6 | obsolete | head 1 observed half-done, push, head 2 → only head 2's result |
| S7 | out of order | states go back and checks vanish; the rollup lags the head; only the met state counts |
| S8 | connectivity | 502×3, reset×2, a 20 s timeout; 401 and GraphQL FORBIDDEN → one unreadable row; retry-after; the quota floor |
| S9 | backend restart | SIGKILL and SIGTERM with an open wait; the R3 unit test (a cut between send and record) |
| S10 | ACP restart | adapter killed mid-delivery → `uncertain` + one report; runner killed with the delivery pending |
| S11 | busy agent | queued with `queue[].wait`, runs after |
| S12 | no slots | `max_concurrency` full in another key; `ACP_MAX_RUNNING=1` full |
| S13 | cancelled tasks | done / wontdo / work closed → `cancelled` in the statement; a later green delivers nothing |
| S14 | budgets | the delivery spends the goal's budget; then `held: goal-budget` → Pendientes; raising it later does not deliver |
| S15 | projects | no other repo; A's waits invisible to B's agent; each repo read with its own token; `ST_GITHUB_TOKEN` never listed or given |
| S16 | no recipient | session terminated; `task-deps` with no assignee (held); agent leaves the project (cancelled) |
| S17 | loops | the agent re-declares on every failure: the 4th is `held: loop`; with no task, `ACP_MAX_CHAIN` holds it first |
| S18 | hostile content | instructions, fake `[st-msg]` lines, markup, bidi/zero-width, 300 chars, outside URLs, 13 checks |
| S19 | off / observe / active / stop | off reads nothing; observe = `suppressed`; active delivers only open waits; the stop = `stopped`, still read |
| S20 | human approvals | the backend only READ GitHub (GET + GraphQL `query`); no verb merges or deploys; text says so |
| S21 | backup / restore | backup with the backend down and GitHub moved on; restore; first round delivers once; held still held; no duplicate in the whole run |

Pilot-only (P), not in this harness:
- real GitHub semantics: `isRequired`, Cloudflare Pages as a check;
- the quota shared with the agents' `gh`;
- the deploy kit's `ST_BUILD_SHA` (E5-C1);
- how a model reacts to hostile check names.

## Results

See `RESULTS.md`.
