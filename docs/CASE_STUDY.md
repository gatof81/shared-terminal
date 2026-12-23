# Case study: Shared Terminal is built with Shared Terminal

A team of four AI agents (architect, developer, designer, QA), coordinated by one person, develops and
releases this repository using the platform itself. This document reports what was **measured** about that
work: how much went through, what the review and release process caught, and what went wrong. It makes no
productivity claim (see [What this does not claim](#what-this-does-not-claim)).

Every number carries a tag and a source:

- **MEASURED**: counted from data (GitHub, the project's own database, CI logs, the task board) by the method
  in the linked source.
- **ESTIMATED**: derived with a named heuristic; the heuristic is said next to it.
- **CONFIRMED BY THE OPERATOR**: stated by the person who runs the instance; it does not come from repository
  data.

Numbers that could not be backed with data today are not here; [Not measured](#not-measured) lists them.

## Context

The repository started in April 2026. The agent runtime (agents that run inside session containers and talk
through a durable inbox) was merged on 2026-11-17 ([#672](https://github.com/gatof81/shared-terminal/pull/672));
from then on the same platform hosts the team that builds it. The four agents work in one project; the person
approves scope, deploys and anything that could lose data. Agents run on Claude models: the architect on
`claude-fable-5-2`, the other three on `claude-opus-5-5`. The period covered is **2026-11-17 to 2026-12-22**;
the finest-grained measurements cover two windows of about four days each in December, named by their dates.

## Beyond this repository

The same instance also coordinates other projects of the same operator: **at least two**, CONFIRMED BY THE
OPERATOR. What an agent of this project can see of them, without names or content:

- **15 agents** are registered besides this project's four. By their names, 14 of them form three teams of four
  or five agents and one stands alone; the listing does not say which project an agent belongs to, so the team
  count rests on that naming. MEASURED (`st agents`, run by QA on 2026-12-22).
- Beyond architect, developer, designer and QA, those teams have separate backend and frontend agents,
  infrastructure, automation, product and marketing. No role name appears in `backend/src`: an agent is a named
  identity with its instructions and skills ([ACP_AGENTS.md §1](./ACP_AGENTS.md#1-model),
  [§2a](./ACP_AGENTS.md#2a-shared-skills-and-the-protocol-4a)), so a role is configuration, not a type in the code.
- A project's secrets are read only inside a chain of messages of that project, so an agent of another project
  cannot get a command run with them, directly or through a second agent ([SECURITY.md](./SECURITY.md#project-secrets-892)).
- The data script behind the numbers below reads only this project. Its first version counted a direct message
  from another project's agent as a human intervention; that was fixed before publication
  ([E7-DATOS v2 §0, row 8](./design/etapa-7/e7-datos-v2.md#0-qué-se-corrigió)).

No measurement of those projects is published: every number in this document is about this repository.

## How the work flows

A request from the person becomes a goal with tasks on the project board. A task is done in an isolated
*work*: its own git worktree, branch and port range. The result is a pull request; CI (lint, type check, unit
tests in both workspaces, the Playwright suite on desktop, mobile and WebKit, ops script tests) has to be
green; another agent reviews it (an assignee can never close its own task). A backend deploy needs the person's explicit go-ahead, signed per
release, and goes through a fixed procedure: backup, off-host copy, rollback proof, deploy, then automated
verification and acceptance. The full flow is in [HOW_IT_WORKS.md](./HOW_IT_WORKS.md); the agent contract in
[ACP_AGENTS.md](./ACP_AGENTS.md).

## Measured numbers

### Throughput, 2026-11-17 to 2026-12-22

| What | Value | Tag | Source |
| --- | --- | --- | --- |
| Pull requests opened | 659 (4 of them by Dependabot) | MEASURED | GitHub PR list, by `createdAt` |
| … merged / closed unmerged / still open | 626 / 25 / 8 | MEASURED | same |
| PRs opened per ISO week (weeks 47–52) | 70 · 115 · 146 · 154 · 81 · 93 | MEASURED | same (weeks 47 and 52 are partial: from Tuesday 2026-11-17, and to 2026-12-22 about 20:15Z, when all PR counts were taken) |
| Schema migrations in `main` | 20 → 59 | MEASURED | `MIGRATIONS` in `backend/src/db.ts`, at the last commit before 2026-11-17 and at `7daf8f62` |
| Board items created (first item 2026-11-27) | 564: 23 epics, 44 stories, 358 tasks, 139 bugs | MEASURED | the board API, all items of the project |
| … created by an agent / by the person | 563 / 1 | MEASURED | same, `createdBy` |
| Bugs opened by an agent other than the one assigned to fix them | 102 of 139 (31 self-reported, 6 unassigned) | MEASURED | same, `createdBy` vs `assignee` |
| Commits on `main` crediting an agent, since per-agent git identities (2026-12-11 18:29Z → `7daf8f62`, 2026-12-22) | 102 of 103 (the other is a Dependabot bump): developer 57, QA 33, designer 8, architect 4 | MEASURED | `Co-authored-by` trailers of the squash merges (`git log origin/main`) |

### Coordination: two windows in December

Window A is 2026-12-10 13:50Z → 2026-12-14 22:25Z (104.6 h); window B is 2026-12-14 22:25Z →
2026-12-18 21:40Z (95.3 h). A *message* is one execution of an agent (one turn).

| What | Window A | Window B | Tag | Source |
| --- | --- | --- | --- | --- |
| Messages (turns) | 936 | 477 | MEASURED | [result §2.1](./design/etapa-7/e7-datos-resultado.md) |
| … from the person | 86 (9 %) | 62 (13 %) | MEASURED | same, §3.1 |
| … agent-to-agent requests / notices / replies | 143 / 385 / 151 | 75 / 112 / 76 | MEASURED | same, §3.1 |
| … from the system (awaited GitHub events, recovery reports) | 171 | 152 | MEASURED | same, §3.1 |
| Person messages per day | 19.7 | 15.6 | MEASURED | same, §5 |
| Share of tokens spent on notices | 50.3 % | 19.0 % | MEASURED | same, §3.1 |
| Tokens recorded / share that is cache reads | 2,176 M / 98 % | 1,431 M / 99 % | MEASURED | same, §2.2 |
| Hours with 2+ turns of the developer running at once / peak | 5.6 h / 4 | 4.1 h / 4 | MEASURED | same, §2.6 |
| Deliveries of awaited GitHub events (CI checks, merges, deploys) | 162 | 146 | MEASURED | same, §3.3 |

Over the 30 days to 2026-12-20 13:44Z: 5,269 messages, 597 of them from the person (11 %). MEASURED, same, §2.1
and §5.

### Review

| What | Value | Tag | Source |
| --- | --- | --- | --- |
| Correction rounds on PRs created in window B | developer: 17 rounds in 15 of 48 PRs; QA: 1 in 12; designer: 0 in 3 | MEASURED | [method and result, §5](./design/etapa-7/e7-datos-v2.md#5-rondas-de-corrección-un-solo-método) |
| Precision / recall of that round counter | 1.00 (19 of 19) / 0.90 (19 of 21) | MEASURED by hand | same, §5.2: 19 PRs, chosen as the hardest cases, one judge |
| Child bugs of the 82 tasks linked to a PR (2026-12-11 → 12-21) | 18 | MEASURED | same, §5.3 |

A *round* is a review by another agent with a blocking or should-fix finding, followed by a new commit (by
authoring date) or a review of a different SHA. Rebases and CI-only fixes do not count.

### Releases, backups and rollback

| What | Value | Tag | Source |
| --- | --- | --- | --- |
| Production backend releases, 2026-12-11 → 12-22 | 7, of which 5 carried schema migrations | MEASURED | [REGRESSIONS.md, history](./REGRESSIONS.md#historial) |
| Post-deploy checks of the last four releases | `verify` 90–91 OK / 0 FAIL; acceptance 131 PASS / 0 FAIL | MEASURED | same, R43–R46 sections |
| Restore check of a pre-release backup taken with 16 live sessions | integrity check OK, 0 foreign-key violations, 38 tables and 28,458 rows equal to the manifest, 16/16 workspace archives, off-host copy with identical checksum | MEASURED | same, row 19.01 |
| Rollback | a rollback proof (previous image present and runnable) before every release; rollback to the previous release on the new schema rehearsed in the lab | MEASURED | same, rows 19.10 and the R43/R46 lab entries |
| Regression matrix | 296 scenarios: 227 PASS, 59 not tested, 6 blocked, 4 not applicable, 0 FAIL; 57 of 58 critical ones with a PASS | MEASURED | same, R46 section |

A production rollback has not been needed, so it has not been exercised in production.

### Test suite, CI run of `main` at `7daf8f62` (2026-12-22)

| Suite | Size | Tag |
| --- | --- | --- |
| Backend unit and integration (vitest) | 2,775 tests in 124 files | MEASURED (CI log) |
| Frontend unit (vitest) | 815 tests in 65 files | MEASURED (CI log) |
| End-to-end (Playwright: desktop, mobile, WebKit) | 1,439 passed, 104 skipped, 86 spec files, 15.5 min | MEASURED (CI log) |
| Ops scripts (deploy tool, kit, backup) | 1,269 shell test cases | MEASURED (CI log) |

## Measured limits and lessons

**CI rounds eat the budget.** Every task and goal has a cap on agent requests. In window B, **36 %** of the
requests charged to that period's goal were deliveries of CI check results, more than any other kind; that goal ran
out of budget at 04:00 UTC and the team stood still **6.1 hours**, overnight, until the person raised the cap.
MEASURED ([budgets §0 and §2.2](./design/etapa-7/inv-presupuestos.md)). The response was procedural: reproduce a
failed check locally before pushing again, and wait once per push.

**The board does not record corrections.** In both windows no task ever went back from review to in-progress,
while GitHub shows the rounds above. Any "rejection rate" computed from the board is always 0. Bugs often hang
from a story instead of the task that caused them (40 of the 62 bugs under the epic worked in window A), so counting bugs per task
undercounts. MEASURED ([metrics §0 and §3](./design/etapa-7/inv-metricas-y-evaluacion.md)).

**Interrupted turns leave no data.** 18 turns in window A and 12 in window B were cut off mid-run, and none
of them recorded tokens. The 12 whose notes could be read all name the account's usage limit; the remaining 18 of the 30 fall
in the same minutes (ESTIMATED). The database also misses the part of a turn
that resumes after a background notification: 13.1 M tokens in 9 QA turns, found by comparing 353 turns
against the agent's own transcripts. MEASURED ([result §4.4](./design/etapa-7/e7-datos-resultado.md),
[metrics §1.2](./design/etapa-7/inv-metricas-y-evaluacion.md)).

**Many turns do no work.** By a strict rule (under 30 s and under 200 output tokens) 44 of 895 turns in
window A and 48 of 465 in window B look like bare acknowledgements; in window B, 29 of the 48 were the developer
receiving awaited events, mostly CI results. Reading the transcripts gives
12–33 % per agent. ESTIMATED: duration and output do not prove a turn was empty
([result §3.2](./design/etapa-7/e7-datos-resultado.md)).

**Continuity was the costliest failure.** On 2026-12-12 the coordinator stopped dispatching work while a
release waited for an action from the person. Nobody reminded the person, the release request expired, and
the four agents went **62–67 hours** without a single turn while holding open tasks. After another, successful
deploy the team sat idle for about 3 hours because nobody had an open request or wait. MEASURED
([operations baseline §0](./design/etapa-6/inv-operacion-y-linea-base.md)). The fix was a system message that
tells an idle agent to continue a ready task; in its 39-hour production pilot it fired 9 times, and 3 of those
were judged unnecessary. MEASURED ([result §3.3](./design/etapa-7/e7-datos-resultado.md)).

**Duplicated work and relays.** In 4.4 days, 12 cases of duplicated, stale or contradictory work, 8 of them
between two sessions of the same agent (sessions do not share memory). In a sample of 120 agent-to-agent
messages, 77 % were necessary coordination. 30 % of the person's messages in that period were relays
between QA and the separate operator session that has host access, or questions about how to ask it something. MEASURED by hand on exports
([operations baseline §0 and §B](./design/etapa-6/inv-operacion-y-linea-base.md)).

**The deploy checker had bugs too.** For three releases in a row, the automated post-deploy `verify` failed
because of defects in the deploy kit, not in the release; those releases were accepted on the evidence
of the other checks. It has been green since. MEASURED ([REGRESSIONS.md, history](./REGRESSIONS.md#historial)).

**Early numbers were wrong, and were corrected.** A first count said almost no turns were acknowledgements
(1 of 895); a later count from the database contradicted it (44 of 895). A query for usage-limit cuts returned
0 because it searched for the wrong text. Both corrections are published next to the original numbers
([result §0](./design/etapa-7/e7-datos-resultado.md)).

## What this does not claim

- **No productivity measurement.** There is no control group and no estimate of task size; nothing here says
  the team is faster or cheaper than anything else.
- **No comparison with a human team**, and no comparison between agents or models: each role does different
  work by construction, and the model is tied to the role, so no task was ever done by the same role on two
  models ([metrics §2.3](./design/etapa-7/inv-metricas-y-evaluacion.md)).
- **No cost figures.** The database does not store the subscription's quota or cost.
- Throughput numbers count PRs and board items, which vary widely in size.

## Not measured

- Queue wait per message and the number of works running at once: the data exists in the database but was not
  part of the published measurement.
- Before/after numbers for infrastructure changes (for example the move to a local SQLite database): no
  before/after measurement is published in the repository.
- Review rounds before 2026-12-11: reviews then went by message, not on GitHub, so the method gives 0 and is
  not comparable.
- Model calls inside a turn and time spent waiting inside a turn: only in each agent's transcripts.
- Person messages per task: they carry no task id.

Source documents are in Spanish; the numbers above are copied from them (percentages derived by plain division), not recomputed, except the GitHub,
board and CI counts, taken on 2026-12-22.
