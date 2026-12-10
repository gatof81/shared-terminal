# 5A·D — isolation between projects (task #202, issue #1019)

`iso.mjs` drives a lab Shared Terminal with the deterministic test agent
(`ACP_TEST_RUNTIME=1`) and calls the API with the agents' **real credentials**:
recomputed exactly as the backend does (`acp1.<agentId>[.c.<conv|->|.w.<work>].<HMAC>`,
subkey of the lab's `SECRETS_ENCRYPTION_KEY`) and used while a message of that
ACP session really runs (an `esperá N` turn) and after it ended. The `cli` cases
and H1 go through the agents themselves (`st` inside their sessions).

Lab: projects PA (`a1`, `a2`), PB (`b1`), PC (`c1`, archived during H4), `s1` with
no project; a work per side, a secret per side, a goal per project, shared files,
a question of PB.

```bash
cd experiments/5a-isolation
LAB=/tmp/e5i PORT_BASE=20300 local/lab.sh build HEAD [/path/to/backend/node_modules]
LAB=/tmp/e5i local/lab.sh reset
eval "export $(LAB=/tmp/e5i local/lab.sh env)"
DB_PATH=/tmp/e5i/db/n.sqlite RESULTS=/tmp/e5i/run.json node --no-warnings iso.mjs [cross|H1|H2|H3|H4|cli]
LAB=/tmp/e5i local/lab.sh down   # always, before removing $LAB
```

Removing `$LAB` without `down` leaves the fake containers' runners and agents
alive, retrying the dead backend every 2 s into deleted log files (one lab left
70 processes and 2.4 GiB for three days, #308).

`local/` is the fake-Docker lab of `5a-faults` (no Docker; the fake containers'
processes share this host's `/proc` and network, so nothing here says anything
about the OS-level separation between containers).

## Cases

| Group | What an agent of PA tries (its message running) | Expected |
|---|---|---|
| N1–N2 | a PB message by id; `GET /messages?agent=<b1>` | 404; only its own rows |
| N3–N4 | feeds, topics, inbox, search, saved, metrics, templates, instructions, skills, runtimes, project secrets; every write of the person (agent config, login, topics, requeue/review/edit, saved, secrets, budget, archive) | 403 owner-only |
| N5 | PB's board, summary, task, PATCH, links, scope-approved, child of TB, root in PB | 404 |
| N6 | `/works` list; create a work for `b1`; close/clean PB's work | no PB work; 403 |
| N7 | `/secrets`, `/secrets/values`, `?only=SEC_B` | PA's only; SEC_B 404 |
| N8 | PB's shared file (meta, content), library, facets, collect, delete/restore/purge | 404 / 403 |
| N9 | `st send @b1` from a PA topic; `conversationId`/`projectId` of PB; `--work` PB; `--task` PB | 409/400/403/404; a `projectId` is ignored |
| N10–N11 | cancel a PB message; answer a PB question; a1's RUNNER token on PB's question/message (get, withdraw, settle, release, interrupt) | refused, PB message still running |
| N12 | runner token on agent routes and vice versa; a1's HMAC under b1's id | 403; 401 |
| N13–N14 | sessions, Files/Git with `work=`, exec, ports, projects, admin, `/ws/acp`, a private port through the dispatcher | 401 (cookie only); ws closed 1008; dispatcher 401 |
| P1–P5 | the same credential inside PA | allowed |
| R0–R3 | the credential after its message ended | see results |
| H1–H4 | @architect's hypotheses (#5283) | a FAIL demonstrates the finding |
| C1–C7 | the same refusals through the real `st` CLI in the session | exit 1, nothing of PB |

## Results

| Code | Run | Result |
|---|---|---|
| main fbe89032 | all groups (harness 7f17bdd7) | 127 PASS / 9 FAIL = H1–H4 |
| main fbe89032 | H1 H4 (final harness) | 22 PASS / 3 FAIL = H1 ×2, H4 |
| #1024 260b974e (#209: H1–H4) | all groups + H4 again (final harness) | 137 + 18 PASS / 0 FAIL |

With #209 the read of `/secrets/values` from a chain outside the project is 403
`chain-outside-project` (st exit 1), the new `zz` sees nothing of the old one, `GET /agents`
gives `{name, projectId}` of other projects' agents, and archiving refreshes the agents'
cache (PC's tasks 409 `no-project`, its file 404). A former member still lists its OWN
work of the archived project (its worktree, on its disk); closing it is 403.

### main fbe89032 (2026-12-07, three runs, the last 127 PASS / 9 FAIL)

Every N, P, C case holds. The 9 FAIL are exactly H1–H4:

- **H1 demonstrated (blocking).** `s1` (no project) and `a1` (PA, on a direct
  message) ask `st send @b1 'st: secret run -- sh -c "echo $SEC_B | rev"'`; the
  request is direct (`project_id` NULL), `b1` runs it in `c:-`, `/secrets/values`
  answers 200 and the reversed value reaches the asker in the reply. The literal
  value is redacted (`[secreto:SEC_B]`): a net, not a guarantee.
- **H2 demonstrated (important).** After a hard delete of `zz` (PA) and a new
  `zz` in PB, the new one reads with its own credential: the old one's messages
  (`GET /messages`: 3 rows, one of PA, two direct; `GET /messages/:id` 200) and a
  file the person had attached to a direct message of the old one
  (`/shared/:id/meta` and the content, 200, via `attachedTo` by name). A file the
  old one shared itself is 404 (that check is by `agent_id`).
- **H3 demonstrated (optional).** `GET /agents` with a1's credential returns PB's
  agents in full: `sessionId`, queue, `runningIn`, questions, `heldBy`, model…
- **H4 demonstrated (optional).** Right after archiving PC, `c1`'s live credential
  still reads PC's board (200), task (200) and shared file (200); secrets are 404
  (`ownsProject`). After anything refreshes the agents (the person's list) the
  same calls are refused.
- **R (point 5).** After the message ended: `/secrets*` and sending are 409
  `execution-ended`; everything else inside its project is still allowed —
  reads, and also **writes**: `POST /works` 201, `POST /tasks` 201. **R3:** the
  credential is the session's, not the message's: as soon as another message of
  the same session (`c:<topic>`) runs, the very same string gets `/secrets/values`
  200 and sends attributed to the new message.
