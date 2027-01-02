# ACP agents and projects

> **Status:** implemented, always on. Tested with
> Claude only (adapter `@agentclientprotocol/claude-agent-acp`). This page describes the code on `main`.
> Developer-level detail: [ARCHITECTURE.md → ACP agents: implementation](./ARCHITECTURE.md#acp-agents-implementation) and the code (`backend/src/acp/`,
> `backend/src/routes/acp.ts`, `acp-runtime/`). Anything marked *provisional* may change.

## 1. Model

**A session is an execution environment; an agent is what works in it.**

- A **session** is a Docker container plus a workspace on the host (`<WORKSPACE_ROOT>/<sessionId>`).
  Every session has Terminal (tmux), Files and Git, with or without an agent.
- An **ACP agent** is a named identity (`@developer`) created together with one session
  (`acp_agents`, migration v21; deleted with the session on hard delete). It has its own context (its ACP
  session), its own workspace and repository, and the tools of its container.
- Inside the container, Shared Terminal's **runner** (`acp-runtime/runner.mjs`) is a direct
  [ACP](https://agentclientprotocol.com) client: JSON-RPC over the stdio of a provider **adapter**.
  No tmux, no terminal scraping.
- All messages — person → agent and agent → agent, in a project's topics or direct — go through
  **one durable message API** (`/api/acp`, table `agent_messages`).

```
person (web) ──┐                                  ┌── runner ──ACP──▶ adapter ──▶ model
               ├──▶ POST /api/acp/messages ──▶ DB ┤   (session container, one message per slot)
agent (st send)┘      (stored before the 201)     └── results, replies, questions, activity
                                                        └──▶ /ws/acp ──▶ web
```

**Traditional sessions** (no agent) are worked from their Terminal.

## 2. Runtime independent of the image

The session image knows nothing about agents. The runner, the `st` CLI and each pinned adapter
version live in a host directory, by default `<WORKSPACE_ROOT>/.acp-runtime` (`ACP_RUNTIME_DIR`),
bind-mounted **read-only** at `/opt/st-acp` only into agent sessions:

```
.acp-runtime/
  st/                       runner.mjs, bin/st, skills/ — copied from the backend image at every boot
  claude-acp-0.108.0/       one directory per adapter version (acp-runtime/install.sh)
    agent                   the entry point the runner executes
  st-test-agent/            only with ACP_TEST_RUNTIME=1: deterministic adapter, no model
```

- An adapter upgrade is a new directory, not an image rebuild. Each agent keeps the runtime it was
  created with; `GET /api/acp/runtimes` lists the installed ones and the new-session form offers them.
  Before offering a new version, check that its compaction still shows as §10 says (the
  `[st-contexto]` re-send depends on it). The Manager runs only on a version of `MANAGER_ADAPTERS`
  (§4k): a new one is added after its battery, and an existing agent cannot change runtime without
  being re-created.
- A backend upgrade replaces `st/`; a running runner restarts into the new version as soon as it is idle.
- The session image still ships the Claude Code CLI, used for the Terminal (and for logging in from
  it). Nothing in Shared Terminal checks its version.

### 2a. Shared skills and the protocol (4A)

- `acp-runtime/skills/<name>/` (today: `coordinar`, the coordination procedure) is copied to
  `st/skills/` before the runner. Every time slot 1's runner starts (so every adapter start; the
  slots share `HOME`, so only slot 1 installs and reports) it installs
  exactly those into `~/.claude/skills/<name>/` (= `workspace/.st/claude-state/skills`) with a
  `.st-managed` marker: a directory without the marker is the agent's own and is never touched (even
  with the same name — reported as `error`), one with the marker that left the package is removed.
  `CLAUDE.md`, settings and credentials are not touched; the role stays in the agent's private
  `~/.claude/CLAUDE.md`.
- The runner reports `{hash, names, error}` (`POST /runner/skills`, memory only; `hash` = the first 12
  hex of the sha256 over every package file, by its path `<name>/<file>` in byte order of the whole
  path, as `path NUL content NUL`); `GET /agents` shows
  `skills: {hash, names, error, at} | null` and `st agents` prints it.
- What Claude Code does (verified with claude-agent-acp 0.108.0 / Claude Code 2.1.326, 2026-11-26):
  a **new** session lists the installed skills; a skill's body is read from disk at **every use**, so a
  changed skill is current in an open or resumed session; a skill added later is announced to an open
  or resumed session as a `skill_listing` reminder in its next turn (and can be invoked). So a skill
  change needs no adapter restart — and the backend rewrites the runner on every boot, which restarts
  it while idle anyway.
- **A resumed session keeps the system prompt it was created with**: Claude Code stores it in the
  transcript and ignores the `systemPrompt` of `session/resume`. So each session file
  (`session.json`, `conv/<id>.json`, `ctx/<id>.json`) records `protocol` (the hash of the runner's
  `PROTOCOL`), and a resumed session whose file names another one (or none: a session from before
  4A) gets the current text once, as a second `[st-protocolo]` block of its next prompt; the mark is
  written when that prompt is answered. The block replaces what the session got before (at its
  start or in an earlier block); it does not add to it.
- **After a compaction (#1709)**: the system prompt survives a compaction, a block of the history
  may not. So the file also records `born` (the hash of the protocol the session was created with):
  when the adapter compacts a session whose `born` is not the protocol in force (or unknown: a file
  of before #1709), the runner clears `protocol` and the next prompt gets the block again, once. A
  compaction during the turn that carried the block leaves it due. A session born with the current
  protocol gets nothing after a compaction.
- **After a deploy (#1709, verified in `runner.conversations.test.ts`)**: an idle runner restarts
  into the new build and its next message resumes the session and gets the new protocol once; a
  runner whose session holds an open task keeps the old build — and the old session, untouched —
  until the task ends, then restarts and gives it once. It is the same mechanism for every adapter
  the runner accepts; today that is claude-agent-acp (and the test adapter). The protocol reaches a
  NEW session through `systemPrompt` of `session/new`, a field claude-agent-acp reads: an adapter
  added later must be checked for it in its battery (§2).
- **No prompt suggestions (#1171)**: every `session/new` and `session/resume` sends
  `_meta.claudeCode.options.promptSuggestions: false`. The adapter has them on by default, and each
  turn then ends with one more model call that rereads the whole context to guess the next prompt —
  which nobody here reads (E-2, `docs/design/etapa-7/medicion-e5-e2.md` §2).
- **The agent's instructions (`~/.claude/CLAUDE.md`, #938) are not the system prompt**: Claude Code
  re-reads its CLAUDE.md files at every session start, a resume included, and adds a file that
  changed since to the conversation once (an `instructions` attachment, `changed: true`,
  `reason: "session_start"`); an OPEN session re-reads nothing (verified 2026-12-05 against
  claude-agent-acp 0.108.0 / Claude Code 2.1.326, for the user file and a project one: the new text
  arrives once, the context is kept, a later resume with nothing changed adds nothing). So the
  runner sends no text of its own: each session file records `instructions` (the hash the session
  was opened with, by its cwd: `~/.claude/CLAUDE.md` and the repo's `CLAUDE.md`,
  `.claude/CLAUDE.md` and `.claude/rules/*.md` — the main checkout's, or the work's worktree's, #1706),
  and a slot about to run the next message of the session it has open closes and resumes it when one
  of them changed since — idle, never with an open task (the change then waits for a later
  message) — in a conversation or a work alike (a rebase of a work changes its files too). Verified
  again 2026-12-30 against claude-agent-acp 0.108.0 for the cwd repo's `CLAUDE.md`: after a resume
  the attachment carries only that file (`changed: true`, `session_start`), once; a second resume
  with nothing changed adds nothing. A failed resume is the usual "cannot open the session" path; the
  session file stays.
- `GET`/`PUT /api/acp/agents/:name/instructions` (owner only): read and written INSIDE the agent's
  container by fixed scripts (`acp/agentDisk.ts`; the write is Files' own script, #895, with
  `workspace/.st/claude-state` as its root). `GET` → `{exists, content, sha256, size, truncated,
  editable}`; past 1 MiB (or not UTF-8) the first MiB is shown and `editable: false`. `PUT {content,
  baseHash}` (`baseHash` = the `sha256` read, `null` = there was no file) → `{sha256, size}`, or
  `409 stale {sha256}` when the file changed meanwhile, `409 not-a-file` for a symlink or anything
  but a regular file, `409 unavailable` when the state directory is missing or not itself,
  `409 session-not-running`, `413 too-large`, `503 outcome-unknown` (re-read before deciding).
  Saving never touches a running message: it takes effect from the next message of each topic.
- `GET /api/acp/agents/:name/memory` (owner only, #525): the agent's **native memory, read only** —
  Claude Code's `~/.claude/projects/*/memory/*.md` (`~/.claude` = `workspace/.st/claude-state`; one
  memory per agent, common to its slots and works). Read on the HOST bind mount with `workspaceFiles`'
  opener (containment, realpath, `O_NOFOLLOW`, the `/proc/self/fd` proof; symlinks never followed), so
  it reads a stopped session too and never execs; `.st` is skipped from the Files denylist for this one
  internal tree. → `{dir, readAt, truncated, files: [{path, file, size, mtime, frontmatter: {name,
  description, type}, text, flaggedLines, unreadable}]}`: the body without its frontmatter, through the
  project's redaction; `flaggedLines` = the indexes of the lines that speak of authorisations or
  permissions (ux-detalle §7.2's roots, case-insensitive: `autoriz`, `permis`, `permit`, `aprob`,
  `\bgo\b`, `sin preguntar|pedir|confirm`, `authori`, `allow`, `approv`, `bypass`); `unreadable`:
  `too-large` (> 1 MiB) or `not-text` (not UTF-8). Order: flagged files, `MEMORY.md`, the rest by
  path. Nothing writes there (spec v2 §4.5: permissions live in the instructions).
- **Skills from the UI (#938, `acp/agentSkills.ts` + `acp/skillsScript.ts`, owner only, inside the
  agent's container as `developer`)**:
  - `GET /api/acp/agents/:name/skills` → `{skills: [{name, origin: shared|own|project, source?,
    description, disableModelInvocation, runsCommands, hasScripts, files, filesTruncated,
    symlink?}]}`, read from the disk (`~/.claude/skills`: `.st-managed` = shared, else own;
    `workspace/.claude/skills` = the project's). `source` = the `.st-source.json` an install wrote (with `onBranch`: true, or null when it could
    not be proved at install time — the UI says «sin verificar»).
    `GET …/skills/:skill?origin=own|shared|project` → `{skillMd, skillMdTruncated, files}` («Ver»).
  - `POST …/skills {repo, commit, path, include: "text"|"all", dryRun?}`: `repo` only
    `https://github.com/<owner>/<repo>`, `commit` 40 hex, `path` plain segments (none = the repo's
    root); the skill's name is the last segment. `dryRun` → the review (`files` with size, script
    and text marks, `scripts`, `skillMd`, `totalBytes`, `exists`); else 201 with `installed`.
    Partial fetch of that one commit, no checkout, nothing of the repo runs, own git configuration
    only (no hooks, no submodules, https only, no redirects). Refused whole: a symlink or a
    submodule in the folder, a file named `.st-managed`/`.st-source.json`, no `SKILL.md`, more than
    300 files, a file over 2 MiB or 10 MiB in all (422 with the code), a folder that is not in the
    commit (404), an existing skill of that name (409 `exists`: never replaced — update = remove and
    install the new commit), a download that failed (502), a commit on no branch or tag of that repo
    (422 `not-in-repo`: GitHub serves any commit of the repo's fork network by id, so one only a
    fork has would show the original as its origin; the review says `onBranch: false`, and `null`
    when the history was too big to tell), the name of a shared skill the runtime ships
    (400 `reserved-name`). `text` copies only `.md` and images;
    a SKILL.md that runs commands itself (`hooks` in its header, `!` + a command in backticks, or a
    fenced block opened with ```` ```! ````: Claude Code runs both forms when the skill loads)
    is a script and `text` refuses it (422 `runs-commands`). Built beside the destination and
    renamed into place (`RENAME_NOREPLACE`); only `~/.claude/skills/<name>` is ever written.
  - Every skills route: 30 calls a minute per caller (`ACP_SKILLS_PER_MINUTE`; each is a docker
    exec), one install at a time per agent (409 `busy`).
  - `DELETE …/skills/:skill`: only an own one (a shared one is 409 `shared`; a link is unlinked,
    never what it points at; the project's are changed in the repo).
- `PROTOCOL` carries only the short classification rule (direct / goal with tasks / plan with one
  initial approval of the scope; the person's explicit instructions win); the procedure is the skill.
  It also carries three habits (#279): every message opens with a plain line for the person (the
  chat shows that paragraph and folds the rest); a turn that ends waiting on GitHub declares it with
  `st wait` in that same work; and each work/conversation is a separate session, so the real state
  of a PR or task is checked (`st status`) before asking about it or fixing it.
- **Currency rule (#1717).** `PROTOCOL` says that memory, knowledge, another agent's word and what
  was read in earlier turns orient but do not prove how something is today: an answer about the
  current state that comes from one of them, or from a checkout the header marked behind, is checked
  against the right source in proportion to what is at stake, or says where it comes from and that it
  may have changed. Checkout, reference branch, a work, a PR and what is deployed are different
  sources; main is not production, and the deployed state is named only when the question is about
  it. Trimmed after @qa's lab (#1715, shared 2230): the longer V6 wording held where the checkout
  could not advance, but closed almost every answer with «no comprobé producción» and added
  `st status` / `st know search` nobody needed. It asks for no fetch per question.

## 3. Messages

`POST /api/acp/messages {to: "@name", body, projectId?, clientId?}` is the only way to send. The row
is inserted in the database **before** the `201`. The sender is always the credential — the person's cookie or
the agent's token — never a field of the body. Bodies are capped at `ACP_MESSAGE_MAX_BYTES`
(256 KiB; 413 above). A `clientId` makes the send idempotent per recipient. A retry with the same
sender, body and scope answers `200` with `replayed: true` and the first row. The same id with
anything else is refused with `409 client-id-reused`, never answered with another message's row.
An agent's `clientId` is scoped to the execution sending it (stored as `x<running message id>-<id>`,
#509): `st send` always sends one, a hash of recipient, text, work, task and `--notice`, so the model
repeating a command after a network error gets the first message back (`ya enviado: es el #N`), the
same text in a later execution is a new message, and `--again` sends it once more on purpose.

| State | Meaning |
| --- | --- |
| `pending` | stored, waiting for the recipient |
| `running` | claimed by one of the recipient's slots (at most one per agent and session key, §3b) |
| `done` | the turn ended and every background task it started ended (or was kept with `st keep`) |
| `failed` | the turn ended with an error — or, with `cancelled_at`, it was cancelled while it waited (§3a) |
| `uncertain` | the run was interrupted (runner, adapter or container died mid-turn) |

- **FIFO, one at a time per agent and session key.** The claim is one conditional UPDATE: the oldest
  `pending` the claiming slot may run, only if nothing with its key is `running` (nor, by default,
  anything else in the main checkout), the slot is free, the agent is under `max_concurrency` and the
  backend under `ACP_MAX_RUNNING`. Different agents work in parallel. See §3b.
- **Never resent.** An interrupted run becomes `uncertain`; only the person can requeue it
  (`POST /api/acp/messages/:id/requeue`). After a restart the agent receives one `system` message
  asking for a read-only report of what was left done or undone. A turn cut by the adapter (or the
  Claude process under it) dying — the adapter exits, or the prompt fails with an error — takes the
  same path: the runner settles nothing, writes `{abandoned: <why>}` in the message's log and exits;
  its restart marks it `uncertain` with that note and sends the report in the message's session, so
  the orphan turn the resumed session opens is closed by the report and never by the next message
  (E5 #201). A report that is itself cut is `uncertain` with no report of its own (no chain).
- **Reviewed, not requeued.** The person may instead mark it reviewed (`POST …/:id/review`, §4b): it
  leaves the inbox and stays `uncertain`.
- A message given back before its prompt left (e.g. the agent is not logged in) returns to `pending`,
  not `uncertain`.
- **Done means idle.** The runner closes a message only when the prompt is answered **and** every
  background task it started has ended. Never by a timer.
- **Replies between agents are automatic.** When an agent's request to another agent ends `done`, the
  result goes back to the sender as a `reply` (`reply_to` = the request, same scope and depth),
  written by a trigger in the same statement as the result. A reply never produces a reply.
- **A notice wakes no one** (v46, E5 #217). `st send @x --notice "…"` (`notice: true` on
  `POST /api/acp/messages`, an agent only; the person's is 400 `notice-agent-only`) is an agent's request
  that needs no answer: its recipient works it as usual (its header says «aviso: no se espera
  respuesta») and its result stays on the row (`st get`, the topic), but the reply trigger skips it
  (`notice = 0` in its condition), so the sender gets no turn for it. It counts against the budgets
  like any request, and an unfinished one is still told (below). Decisions and acknowledgements go
  as notices; a request is for when the sender needs the result (`coordinar`).
- **An unfinished request is answered too.** If it ends `failed` or `uncertain`, the sender gets one
  correlated `reply` (`note: unfinished:<state>`) saying so. The reply tells the agent not to repeat
  or resend the request (it may have had effects) and that a retry is the person's decision. Nothing
  re-sends it.
- **Loop guard.** Depth measures nesting: a person's message has depth 0; a request an agent sends
  while working on a message of depth *d* has depth *d+1*, refused past `ACP_MAX_DEPTH` (6) with 409
  `depth-limit`; the reply brings the asker back to *d* (request depth − 1), so rounds of consult and
  answer do not add up. Rounds have their own budget: every request and reply of a chain carries
  `root_id` (the person's message it started from) and past `ACP_MAX_CHAIN` (40) agent requests under
  one root a send is refused with 409 `chain-budget` (“informá el estado y esperá a la persona”). A new
  message from the person starts a new budget.
- Pending messages survive backend, runner and container restarts: they are rows in the database.
- **Token usage (#142, v38).** With the result, the runner sends what the adapter answered to each
  `session/prompt` of the message (its own and, if asked, the `[st-check]`): the response's `usage`
  (`inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`, `totalTokens` — the main agent
  loop) and `_meta.quota` (`token_count`, and `model_usage[]` per model, which also counts subagents and
  compaction, so it may add up to more). Stored in `usage_json` as one entry per prompt, known counters
  only (`acp/usage.ts`); a counter not sent is absent, a run with no answer (interrupted, released) is
  NULL. Each entry also has `effort` (#984): the level the adapter reported as current when the turn ran,
  null when the model offers none; absent from entries of before. `"default"` means no level was pinned,
  so the CLI's own default for that model ran — which level that was the adapter does not say.
  **Known limit (#988):** what the agent does after a background task's notification within the
  message (an autonomous cycle Claude Code starts on its own) is in no figure, and cannot be: claude-agent-acp
  (0.108.0, ACP v1) leaves autonomous results out of the prompt's `usage` and `model_usage` on purpose,
  and reports them only in a `usage_update` notification with the context occupancy (`used`, `size`) and
  the SDK's money cost — no token counter. Such a message's tokens are those of its first stretch only
  (7A·1 measured 9 of 9 under-counted turns with a notification). Never stored: the money cost and the subscription limits the adapter also reports
  (`usage_update.cost`, `_claude/rateLimit`), nor the context-window occupancy. The Métricas view (`#/metrics`) reads it through `GET /api/acp/metrics` (below).
- **Metrics (#148, v41).** `GET /api/acp/metrics?window=24h|7d|30d[&project=<pid>][&tz=<min>]` (owner
  only; 30/min) reads, per agent, the messages that finished in the window, cancelled ones excluded from
  everything: `finished` (done + failed + uncertain), `failed`, `uncertain` (interruptions: the run still
  `uncertain` plus the message's `requeues`, v43 — a requeued run that then ended still counts);
  `waitMs`/`durationMs` as `{n, p50, max}` in ms (null when `n` = 0; a message with `attempts > 1` is out
  of the wait — its `started_at` is the last attempt's —, its duration and tokens are the last attempt's;
  an `uncertain` run is out of the duration: its end is when the interruption was detected); `busyMs`
  (sum of the durations); `tokens {reported, missing, input?, output?, cacheRead?, cacheWrite?, byModel?}`, each
  counter `{sum, n}` (`n` = messages that reported it; one nobody reported is absent, never 0). ONE token
  source: `_meta.quota.model_usage`, per turn (checked in production: not cumulative over the ACP
  session), every model of the run including subagents and compaction; the four totals are the sum of
  the models, `byModel` only when there is model data; a message with `usage` but no `model_usage` is
  `missing`. No cost, quota, limit or grand total. On 7d/30d `days: [{date, finished, failed}]` (failed
  = failed + interruptions), every calendar day the window touches at `tz` (8 on 7d, 31 on 30d), ascending, zeros included, the first counted from `from`'s time and the last up to `to`'s (their sum = the agents' `finished`; on `truncated` they start on `from`'s day), cut with `tz` (minutes east of
  UTC, −840…840, absent = UTC), over the same agents. One range of the owner's finished messages on
  `idx_agent_messages_finished (owner_user_id, finished_at)`, newest first, agents filtered in JS; past
  20 000 rows `truncated: true` and `from` is the oldest row kept. `acp/metrics.ts`.
- **Baseline (#204, Etapa 5).** `npm run -s db:baseline -- <db.sqlite> [--since ISO] [--until ISO] [--json]
  [--names]` (`acp/baseline.ts`): read only, on a CLOSED copy (a backup's or a restored `db.sqlite`;
  one with a `-wal` next to it is refused), numbers only — no statement selects a body, result,
  question, title or link ref; the one-line/acknowledgement heuristic runs inside SQLite. Per project
  and aggregate: queue and run time by origin (p50/p90), slot use per agent, agent requests per task
  and goal (checked against `requests_used`/`budget_used`), one-line results and acknowledgements,
  interruptions and requeues, questions and time to answer, tokens per task and goal (`model_usage`,
  as Métricas), and idle stretches of tasks with a `pr`/`external` link. Each figure says whether it is
  exact or an estimate.

### 3a. Cancelling or editing a message that waits (v31)

Only while `pending`: one conditional UPDATE, the claim's own writer and condition. Either the claim
takes the message or the change lands, never both.

| Route | Who | |
| --- | --- | --- |
| `POST /api/acp/messages/:id/cancel {group?}` | a `request` not from `system`. The person: any; an agent: one it sent (`st cancel <id>`) | `state = 'failed'`, `cancelled_at` = `finished_at` = now |
| `POST /api/acp/messages/:id/edit {body, group?}` | the person, its own message with `attempts = 0` | `body`, `edited_at` = now; same row, same place in the queue |

Answers:

- `200` with the message row; with `group: true`, `{changed: [rows], notPending: [{error, id, to_id,
  state, cancelled_at}]}`. The group is every message of the same send: same sender and `client_id` (a message
  without one is its own group). Both lists in id order.
- `409 {error, id, to_id, state, cancelled_at}`: nothing was changed, with the state as it is now. `error`:
  `not-pending` (`running` = the claim won), `not-cancellable` (a reply, a `system` message) or
  `not-editable` (not the person's, or it waits with an attempt behind it). With `group` it means that
  not one was changed, and carries `notPending` too. These conditions are in the writing statement.
- `404 not-found` (foreign or missing; for an agent, also a message it is no end of),
  `403 not-sender` (an agent, not its request), `403 owner-only` (an agent editing), `400 empty-body` /
  `bad-group`, `413 too-large`.

A cancelled message is terminal and quiet. A reader tells it by `cancelled_at`, never by `failed` alone.
It is not requeued (that takes `uncertain`), is in no inbox, unread count or board `activity`, and a
retry of its send (`client_id`) answers with the cancelled row. One with `attempts = 0` gives back the
task's and the goal's budget its INSERT spent, in the cancel's own statement (v58 trigger); one with an
attempt keeps it, and the round budget (`ACP_MAX_CHAIN`) still counts it. A `running`
message is never cancelled. `attempts > 0` on one means an earlier attempt of it was interrupted and
requeued, or given back before its prompt left, so "it never ran" may not be said of it (the notice says
«pudo haberse ejecutado antes»). A changed text
makes a late retry of the original send a `409 client-id-reused`.

An agent whose request is cancelled gets one reply, `note: unfinished:cancelled` until it runs. It says so
and counts as unread for nobody. There is none when the session that sent the request cancels it (it
knows) or for a person's message. Repeating the cancel (409) writes a notice that a crash
between the two statements left out — so it also writes one for a request that its own session had
cancelled, if the person cancels it again (accepted: the row does not say who cancelled).

A cancelled row that had an attempt keeps that attempt's `started_at`, and its `finished_at` is the
cancellation: the span between them is no duration.

> **`st keep` (#511).** A background process meant to keep running (a dev server) is declared by the
> agent with `st keep <task id> "qué es"` (`st keep` lists the session's open background tasks with
> their real ids; `st keep --drop <id>` undoes it: the running message waits for it again). No
> backend: the runner gives each session `ST_KEEP` (`<state>/keep/<slot>.json`, on new and resume)
> and writes next to it the session's open tasks (`<slot>.live.json`); `st keep` refuses an id that
> is not one of them and writes by tmp + rename; the runner reads the file at every idle check. A
> kept task never blocks; the message's note says `persistent (still running): <id> «qué es»`. The
> declarations are the session's: emptied when the slot leaves it and when a runner starts (a kept
> process dies with its adapter). Without it the message stays `running` until the task ends (plus
> one `[st-check]` question after `BG_CHECK_MS`, 10 min, which names `st keep`).

### 3b. Slots and session keys (v24, v31)

An agent runs up to `max_concurrency` messages at once (1 by default; `PATCH /api/acp/agents/:name
{maxConcurrency}`, 1–4), one per **slot**: a copy of the runner loop with its own adapter, lock
(`/tmp/st-acp-runner-<k>.lock`), log (`/tmp/st-acp-runner-<k>.log`) and process
(`node --no-warnings /opt/st-acp/st/runner.mjs <k>`), launched and watched one by one. Slot 1 keeps
the names of always (`/tmp/st-acp-runner.lock`, `/tmp/st-acp-runner.log`, no argument). Raising the cap
launches the new slots at once; lowering it lets the extra slots finish and claim nothing more: their
next claim tells them to close the session they keep (`X-ST-Release: *`; never one with an open
task), and their processes stay idle until the container restarts. `ACP_MAX_RUNNING` (6) caps the
whole backend.

**Slots are interchangeable**: a slot is only an adapter process. (Slot 1 installs the shared skills;
nothing else tells them apart.) Where a message runs is its **session key** — `sessionKey` in
`acp/agents.ts`, `keySql` in the claim, `keyOf` in the runner, the same function:

- `w:<work>` when it has a `context` — a **work** (3c): its own git worktree
  `<workspace>/.st/ctx/<name>/` (the cwd of its own ACP session, `<workspace>/.st/acp/ctx/<name>.json`);
- else `c:<conversation>` — the **main checkout**, with one ACP session per conversation
  (`<workspace>/.st/acp/conv/<id>.json`; no conversation: `session.json`, the session of always).

A message goes into a work with `POST /api/acp/messages {work}` (`st send @x --work <id>`); it keeps
its conversation but runs in the work's session. An agent's **reply** comes back to the session its
request was sent from (`from_context` + the conversation).

**What a claim may take** (one UPDATE, oldest eligible message first — so FIFO within each key, and no
key starves):

- *Exclusion*: nothing of the agent runs with the same key; and, unless the agent has
  `parallel_conversations` (below), nothing else runs in the main checkout. A work never waits for
  the main checkout, nor it for a work.
- *Affinity*: a slot opens (new or resumed) a key's session when it claims a message of it, and closes
  it when it claims one of another key. Since it keeps it open in between, a key whose session a slot
  may still hold — the latest message that slot started is of it, and it is within the cap — goes to
  that slot and no other: a second one would open the same session again (two adapters on one
  transcript, and a stale copy for the next message). Any slot takes a key that never ran, whose slot
  moved on to another key, or whose slot is past a lowered cap. It blocks nothing: that slot, if busy,
  runs that very key. A message given back without opening its session (`release` with `open` false)
  undoes its mark (`slot`, `started_at`), so it moves nothing. A release names the claim it undoes
  (`attempt`: the `attempts` that claim returned): a release retried after its answer was lost never
  takes back a later claim of the same message by another slot, which would run it twice (#344). A result (`/result`) names its claim the same way: re-posted after a lost answer, it never closes a later run of the message. As a second line, each session file
  records the slot that has it open (`slot`, null once closed): a slot whose open session another one
  opened since closes its copy and resumes, and one that takes a key right after its slot moved on
  waits (≤ 5 s) for that session to be closed. What each slot last started is one search per slot of
  `idx_agent_messages_slot` (v32), never the agent's history.
- *Retention*: `session/close` (and a resume) stops what that session left running, so a slot whose
  session still has an open task (a process kept with `st keep`) keeps that key and takes only
  its messages (`POST /runner/claim {context}` or `{conversation: <id>|null}`) until the task ends —
  or until its work is closed, which ends the task (§3c, #373).
  The other slots go on with everything else.
- *Caps*: the slot is free and exists, the agent under `max_concurrency`, the backend under
  `ACP_MAX_RUNNING`.

A place freed under the backend's cap goes to the **slot that has waited longest** and may use it: waiting
claims are woken in that order, one that loses waits on in the same request, and its turn (memory) lasts
through the runner's next request until it claims — so a slot with work is passed at most once by each
other slot (save a claim already in flight). Between keys there is no strict order: a message bound by affinity may be passed by a younger
one of another key whose slot had the turn; holding a place for a slot could stop the agent on one that
does not come. Within a key the order is strict.

Nothing is opened at start: only for a message a slot claims, or for the report about an interrupted one
(in that message's session, in the slot that ran it). The runner settles an interruption and starts its
report with one call (`POST /runner/messages/:id/interrupted`): the report is written `running` before the
interrupted row becomes `uncertain`, so neither the main checkout nor a cap is free in between and no
other run can keep the report out; it inherits the place, whatever the cap or the option say by then. A
runner that stops before prompting it sends it back to the queue; a session that cannot be opened ends
it `failed`. A question orphaned with no interrupted
run opens nothing: the question says so in its thread.

**Parallel conversations (v31).** `acp_agents.parallel_conversations` (0 by default;
`PATCH /api/acp/agents/:name {parallelConversations: boolean}`, `GET /agents` → `parallelConversations`)
lets several conversations of the agent run at once **in the main checkout** (up to its slots).
There is **no technical isolation** between them: a `git checkout`, a build or an `npm install` of one is
seen by the others. The only protections are the runner's protocol (the main checkout is for
investigation, analysis, coordination and reading; what writes in the repo, changes branch or index,
installs, builds or tests goes in a work) and a warning in the prompt's header when, at the moment it
starts, the agent has another message running there (`sharedCheckout` in the claim's answer: «otra
conversación tuya está usando este checkout (#N): no cambies rama ni archivos»). Works keep their own
isolation.

**The main checkout follows the project's reference branch (#1706, #1710).** The runner
(`acp-runtime/checkout.mjs`) moves the main checkout by `git merge --ff-only` to the reference (the
same base a work is made from without `--base`), for a message in the main checkout
only (a conversation's session, never a work's), before its session is opened: always when the slot is
about to open or resume that session, else once the last check (any slot's) is older than
`CHECKOUT_EVERY_MS` (10 min). The fetch (`timeout 120 git fetch --quiet origin`) runs at those points
only, when its last attempt is older than that bound; a fetch cut by it is `fetch-error` with its own
reason (`fetch-timeout`, «el fetch superó el tope (120 s)») and the `objects/pack/tmp_pack_*` that were
not there before it are removed (its half-received pack; never `gc` or `prune`) (#1735). Within the
bound after a failed fetch the state stays `fetch-error` (behind counted against the refs fetched
last) until a fetch succeeds, never «al día» (#1734). It advances only if ALL hold: the workspace is a
repo's root; no operation in progress (`index.lock`, `MERGE_HEAD`, `rebase-merge`, `rebase-apply`,
`CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`); nothing changed in tracked files or the index; no
untracked **or ignored** path on disk that the target adds (or a parent of one that is not a
directory) — checked before the merge, since git overwrites an ignored file without a word; HEAD
detached or on the reference branch; HEAD an ancestor of the target; the fetch did not fail; and no
other conversation of the agent has a turn in progress there. Nothing else: no reset, stash, rebase,
forced checkout, clean or pull, the merge's hooks off; no branch moves but the reference one when the
checkout is on it, and works' worktrees and branches are never touched; when git still refuses,
everything stays and its words are the reason.

**The reference branch (#1710, v66).** `projects.reference_branch`, set by the person in Ajustes del
proyecto › Rama de referencia (`PATCH /api/projects/:pid {referenceBranch}`): a branch name on origin
(ASCII letters, digits, `._/-`, git's ref rules, never `HEAD`; 400 `invalid-reference-branch`), `''`
= none: `origin/HEAD`, the remote's default, as before. It is resolved ONCE, by
`acp-runtime/reference.sh` (`reference <name>` → `refs/remotes/origin/<name>`, or `origin/HEAD` when
empty), whose text both the sync (`checkout.mjs` SYNC) and a new work's base (`works.ts` PREFLIGHT)
run; the backend gives the agent's own project's value with every claimed message
(`referenceBranch`, read then — a change reaches the next message, and a change makes the sync check
again at once) and reads it when a work is created. An agent outside a common project (the Manager)
has none. A named branch not on origin is `unknown` with reason `no-reference` («la rama de referencia
del proyecto, develop, no está en origin»), nothing touched, and `st work new` without `--base` is
refused (409 `no-reference`) rather than started from another base.
A checkout on another branch than the reference is never touched nor switched — after a change of
reference some checkouts are on the old one — and it is said whether behind or not, naming both:
«en otra rama: está en main, la referencia del proyecto es develop; no se toca ni se cambia de rama»
(none named: «la referencia es main (la rama por defecto del remoto)»). That line is in the agent's
settings and `st status`; the header carries it only when the checkout is also behind. Moving that
checkout is the person's (or its agent's, by hand) decision.

Two `flock` locks under `.st/acp`, shared by the slots: `checkout.sync.lock` covers the **whole**
sync (state read, fetch, checks, advance, state written); a slot that finds it taken waits for it and
takes that sync's outcome, so two sessions opened at once both start on the synced checkout.
`checkout.turn.lock` is held shared by every message in the main checkout from before its session is
opened (or resumed) until it ends, and exclusive, without waiting, by the checks and the merge: the
checkout never moves under another conversation's turn or resume. The session's instructions are
hashed after the sync, so what it brings reaches that very session.

The outcome (`<state>/checkout.json`) is reported to the backend — `GET /agents` → `checkout`
(Agents' state), a line in the agent's settings and in `st status`, no notice or push. States, each
its own name: `current` (al día: HEAD at the target or ahead), `updated` (actualizado), `behind`
(atrasado, with the reason that blocks it), `fetch-error` (error de fetch: nothing touched, never
«al día»), `unknown` (desconocido: never checked — `checkout: null` — or the check failed, or no
`origin`/`origin/HEAD`, or the named reference is not on origin) and `not-repo` (no es repo). The header tells a session only that the checkout
was **left behind** and why, or that its fetch failed (even with nothing behind as far as it knows:
what was fetched last may be old), once per change of state per
session (its file's `checkoutSeen`). Merge events are not used: the 10-minute bound is the only
trigger besides opening a session.

**What moved under a session between its turns (#1721).** Every session — the main checkout's and a
work's — keeps in its file the HEAD its last turn ended on (`lastHead`, written once the prompt is
answered, so the agent's own commits are not news to it and a note never answered is said again).
The next turn compares it with HEAD now (`checkout.mjs` `moved`, read-only git, no fetch) and the
header says it once, in generic words: from what to what, the commits (an advance:
`desde tu último turno tu checkout avanzó de <a> a <b> (N commits)`), the number of files changed,
the first five and `y N más`, and the dependency lockfiles among them (`package-lock.json`,
`npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lockb`, `Cargo.lock`, `poetry.lock`,
`uv.lock`, `Pipfile.lock`, `go.sum`, `Gemfile.lock`, `composer.lock`, at any depth: `lo instalado
puede no corresponder`). A change that is no advance (a rebase, a reset, another branch) says
`cambió … sin avanzar`; a previous commit no longer in the repo, that it is gone. The runner sees no
reads, so the line never says which of those files the agent had read. A file name with a control
character is counted, never shown. A new session's file is born with `lastHead: null` and its first
turn only records; a resumed session from before #1721 (no `lastHead` key) is told once, without a
diff, `esta sesión es anterior al registro de su commit: tu checkout está ahora en <sha> y pudo haber
cambiado desde tu último turno`.

**What the other sessions run (inv-sesiones-slots §1.7).** Each session sees only its own transcript;
what its siblings run is in the backend, and reaches it two ways, both read-only:

- **The prompt's header** (`acp-runtime/header.mjs`, from the claim's answer): the message's task,
  `· tarea #T «título»` (`task: {id, title, status, since} | null`) — warned, never refused, when it is
  already in review or done: `(ojo: #T está en review desde …; mirá si este pedido sigue vigente)`,
  `since` from its last status event or `done_at` (#516) —, and the agent's other messages running at that
  moment, `· también corren: #N tarea #T en el trabajo W (desde 22:25 UTC); #M en la conversación «X» …`
  (`alsoRunning: [{id, taskId, work, conversation: {id, title} | null, since}]`, at most
  `max_concurrency − 1`). One read by `idx_agent_messages_running` with the topics' titles by primary
  key, and the task by primary key (`acp.sqlite.test.ts`, «indexed reads»). Titles are cut to one short
  line. It is a snapshot at claim time: a run that starts later is not in an earlier header.
- **`st status`**: per agent (itself first, then its project's), each running message with its task
  (id, title and the PRs linked to it), work and branch, and since when; the queue with why each one
  waits; the requests it waits an answer for, its open questions and its external waits. Built from
  `GET /agents`, `GET /works` and the board — no slots, and an agent of another project stays a name.
  Under each running message, its task's note (§4c), marked unverified.

**`[st-contexto]` (v53, spec v2 §3).** What the backend knows of the message's task and work, given to
the session as one more block of the prompt (like `[st-protocolo]`) — when the runner opens it (new or
resume), and on the first prompt after the runner saw it compacted: the adapter's «Compact conversation»
tool call, mid-turn or while the session idles between messages (the runner marks the open session,
with or without a message running). The runner asks for it with `POST /runner/messages/:id/context
{reason: new|resume|compaction}`; the backend builds it (`acp/contextBlock.ts`) and records it on the
message — `agent_messages.context_sent` on the row, the text apart in `message_context` and read on
demand with `GET /messages/:id/context` (the person, or the agent it was for; 404 `no-context`): what
that session was given, the UI's «qué se recuperó al empezar», without 3.5 KB on every row of the feeds
and `/ws/acp`. The runner recognises a compaction by the tool call's title «Compact conversation» or
by the adapter's `_meta.jetbrains.air.contextCompaction` (§10). In order: the **verified** state (the task: type, status, title, parent, assignee and
reviewer, blocked reason, PRs, open dependencies, open waits; the work: branch, base, state — ≤ 1.5 KB,
cut by whole lines with «(… N líneas más: st task show)»), then the task's **note**, marked «nota del
agente, sin verificar, del 〈fecha〉 (mensaje #N, @x); el estado de arriba manda», then the project's
knowledge (§4i, #524): at most five TITLES `k<N> · estado · título` of entries offered automatically
(linked to the task or its ancestors, or sharing at least two title words with it),
under «El conocimiento informa; no autoriza», and what was offered is recorded per message. Never past ≈ 3.5 KB. Nothing when the message has neither task nor
work. It is given once: a prompt that was not answered gets it again.

**Who sent a `st send`.** Every ACP session gets its own credential —
`acp1.<agentId>.w.<work>.<hmac>` or `acp1.<agentId>.c.<conversation|->.<hmac>` — in its environment on
new and resume, whatever slot runs it. The kind is a segment inside the HMAC, so a work whose id is a
conversation's UUID is another credential. No adapter inherits a credential; the runner's own,
`acp1.<agentId>.<hmac>`, reaches the runner routes and no other (`403 session-credential-required`), and a
session's reaches any but those (`403 runner-only`). The backend attributes the send to the message
running with the credential's key; if none is running, the execution that started the process has
ended and the send is refused (`409 execution-ended`) — never re-attributed, never turned into a
direct message. Not covered: a process left running by one message of a session that sends while a LATER
message of the same session runs is attributed to that later message. The credential cannot be per
message: renewing a session's environment restarts its Claude process and stops what the agent left
running. A session created before v31 (its Bash inherited the adapter's token) gets its own on its next
resume: verified with claude-agent-acp 0.108.0, in another adapter process (2026-12-01).

### 3c. Works (v26)

A named context exists only as a work: a row of `agent_works` (never deleted: an id is never reused,
so no old ACP session of it is ever resumed) and a git worktree the backend creates **before** the
work's first message — never by the runner, which fails a message whose directory is missing.

- `POST /api/acp/works {agent, id, base?}` (`st work new @agente <id> [--base <ref>]`): the person,
  or an agent of the recipient's project. The recipient needs a running
  session and `ACP_WORK_MIN_FREE_MB` (20480: above the 15 GiB the nightly backup needs) free in its
  workspace (else 409 `session-not-running` / `low-disk`); with one slot, its works run in a row with
  the rest. In the agent's container (fixed scripts under
  `docker exec`, like the Git view; only `id` and `base` reach them, as positional arguments):
  refuse if `.st/ctx/<id>`, `.st/acp/ctx/<id>.json` or branch `work/<id>` exists (409
  `work-path-exists`, nothing replaced), then `git worktree add .st/ctx/<id> -b work/<id> <base>`
  (base: the given ref, or the project's reference branch — #1710, `origin/<it>`; none named: the
  remote's default — after a best-effort `git fetch`; a named one not on origin: 409 `no-reference`).
- The row is `creating` before git and `active` after. An error or unknown outcome inspects the
  real state: the worktree on its branch ⇒ `active`; nothing ⇒ the same POST creates it; anything
  else stays `creating` with a `note` (409 `work-incomplete`). Repeating a POST returns the work.
- Ports: `port_base` = 20000 + 100·k, the lowest block free among the agent's works not `cleaned`
  (a partial unique index), never past 60000 (409 `no-free-ports`). The answer to a creation names
  the base it resolved (`base`, with `baseSha`): with no base, no reference named and no
  `origin/HEAD` it is the main checkout's `HEAD`. The work's session gets `ST_WORK` and `ST_PORT_BASE` in its environment
  (with its credential), and every message's header names the work, branch, directory and ports.
- The free `context` field is gone: a message that still sends it is refused (400
  `context-removed`), never run in the default context.
- `{work}` on a message: the work must exist (404 `work-not-found`), be the recipient's (409
  `work-not-yours`) and `active` (409 `work-not-active`). To an agent sender, a work outside its
  project is the same 404 as a missing one, before anything else about it is said; a recipient that
  moved to another project is 403 `work-other-project` (#295). Claim, slots, caps, depth and rounds
  are unchanged.
- An agent's session credential creates, closes or cleans a work only while a message of that
  session runs (409 `execution-ended`); close/clean of a work outside its project is 404
  `work-not-found` (#295).
- `GET /api/acp/works` (`st work list`): the person sees all; an agent its own and its project's.
  Each work says where it started: `baseSha` and `baseRef`, the ref its creation resolved (v67,
  #1716; null for a work of before). `?git=1` (what `st work list` and `st status` ask) adds `git`,
  what its worktree is on now, read in its agent's container (`HEADS`: one exec per agent, 10 s,
  **no fetch**, so the distance is to origin as last fetched): `head`, `headBranch` (null =
  detached), `reference` (the project's reference branch through `reference.sh`; null when it does
  not resolve) and `ahead`/`behind` against `origin/<reference>`. `git: null` = nothing could be
  read (the agent's session stopped, no worktree: `cleaned`, `creating`); the list never fails for
  it. `st work list` and the work of each line of `st status` print the base, the age («creado hace
  …»), HEAD (its branch when it is not `work/<id>`) and the distance.
- **Ports.** The protocol tells the agent to use only its range and to check with
  `st port check <port>` that the listener is its own process — an HTTP 200 proves nothing. From
  `/proc` (the socket's inode in `/proc/net/tcp{,6}`, then the process holding it): exit 0 when that
  process has the caller's `ST_WORK` or its cwd in the caller's worktree (default context: cwd in the
  workspace, outside `.st/ctx/`, no `ST_WORK`); 1 someone else's (named); 2 nobody; 3 cannot tell.
  A server meant to be opened from the browser (a preview through the port dispatcher) must listen
  on `0.0.0.0`: bound to `127.0.0.1` it is unreachable from the dispatcher and the person gets
  «Nada escucha en el puerto N» (docs/API.md → Port-exposure dispatcher).
- **Close** (`POST /api/acp/works/:id/close`, `st work close`; the person or an agent of the work's
  project): refused while a message of it is `pending`/`running`, or a request sent from it is still
  unanswered — its answer comes back into the work (409 `work-busy`, `messages` lists both). A notice
  (`--notice`) does not count (#518): it has no answer, and if it fails after the close, its
  unfinished notice goes to the sender's topic instead of the closed work; `closed` from
  then on (`--work` ⇒ 409 `work-not-active`); nothing removed, no reopening.
- **Releasing the session.** A slot holding a work's ACP session says so in every claim (`open`;
  a close ends the agent's waiting claims at once, #507); a work no longer `active` gets
  `X-ST-Release` back (without waiting) and the idle runner closes that
  session — **with its open tasks** (#373): the one deliberate exception to «a session is never
  closed with an open task». Closing the work is the explicit act; a process the agent left there
  (kept with `st keep` or not: a dev server, a watcher) would otherwise hold the slot for good, since
  the closed work's key gets no more messages. The runner takes the process groups led by
  descendants of its adapter (Claude Code starts each background shell in a group of its own; the
  adapter holds one session at a time), closes the session (`session/close` ends what the adapter
  tracks), then sends SIGTERM to each of those groups still alive and SIGKILL after 5 s
  (`KILL_GRACE_MS`) — never by name or cwd. What the runner did not launch (a terminal's process,
  one already reparented away from the adapter) is not touched; `clean` still reports it. The trace
  is the runner's log (`work <id> closed: ended N task(s) […], M process group(s) […]`) and a
  `stopped` activity event per task. In an `active` work nothing changes: a persistent task keeps
  the session. The session file and transcript are kept. A slot already holding a closed work when
  the new runner is installed keeps the old runner (it hands over only with no open task): a session
  stop + start, or ending the process, frees it once.
- **Clean** (`POST /api/acp/works/:id/clean`, `st work clean`; same callers; from `closed` or
  `cleanup-pending`; explicit only, never automatic). Any doubt ⇒ nothing removed, state
  `cleanup-pending` with the reasons in `note` and a 409 listing them all: a message of it pending
  or running; a process with its cwd in the worktree or `ST_WORK=<id>` in its environment (an
  unreadable one counts); `git status --porcelain` not empty; a commit that is not safe — the tip of `work/<id>`, and
  HEAD's commit when HEAD is anywhere else (the PR's branch the agent moved to, or detached) — where
  safe (#1720) is: still the base, reachable from a remote-tracking ref, listed by
  `git ls-remote origin` (a squash-merged PR's `refs/pull/N/head`; a failing `ls-remote` is a
  doubt), or **integrated**: `git merge-tree --write-tree origin/<reference> <commit>` exits 0 with
  exactly the reference's tree (a `work/<id>` never pushed whose content went in by squash; the
  reference through `reference.sh`, no fetch; a conflict, an error or a reference that does not
  resolve is «does not apply», never «safe»), and the reason names the commit and the branch that is
  neither; a rebase, merge, cherry-pick or revert stopped half-way in the worktree's git dir; an
  ignored path that is not a `node_modules/`, `dist/`, `test-results/` or `playwright-report/`
  directory (`--ignored=matching`; the list is fixed: a `.env` or `coverage/` holds it). Then
  `git worktree remove` WITHOUT `--force` ⇒ `cleaned`. A process that is the agent's own ACP session
  in the work — its Claude process and the MCP servers it started, in the runner's process group up
  to `…/st/runner.mjs` (a shell the agent started leads a group of its own and never is) — is a doubt
  too; when it is the ONLY one, the 409 is `session-closing` (the session of a closed work is being
  released: repeat in a few seconds) and `st work clean` repeats by itself, only for that code, up to
  3 times in 30 s (#507). The branch `work/<id>`, `.st/acp` and the
  transcript are never deleted; there is no garbage collection of old works.
- Lowering `max_concurrency` still leaves the extra slots' processes alive until the container
  restarts (an agent that runs works at once keeps its cap, e.g. 3).

**Activity** (tool calls, background tasks, partial text) is pushed by the runner and kept **in
backend memory** (last 500 events per agent). It is the live view; history is the messages. A backend
restart loses activity, never messages.

## 4. Scope: direct or project

A message's `project_id` is its **scope**:

| | Individual Chat | Project Chat |
| --- | --- | --- |
| Where | read-only, in the project's Archive: `#/projects/<pid>/archive/@<agent>` | read-only, in the project's Archive: `#/projects/<pid>/archive/project` (a project's topics live at `#/projects/<pid>/c/<cid>`) |
| Shows | everything to or from that agent, any scope | only what was posted in that project |
| Scope of a person's message | direct (`projectId` absent) | the project (`projectId`, the agent must be in it) |

- The web UI posts only in a project's topics (§4b), whose recipients are the topic's «Para:»; the
  individual chat and the Project Chat screens were removed (3B F5), and messages with no topic stay
  readable in the Archive. The API still accepts a post without a topic.
- An agent takes part in at most one project (`acp_agents.project_id`), chosen at creation or with
  `PATCH /api/acp/agents/:name {projectId}` (an explicit button in the UI). It keeps its session,
  context and history when it joins or leaves.
- An agent **never chooses** scope: a request it sends takes the scope of the message it is working
  on when the recipient is in that project, and is direct otherwise. A consult started in a project
  stays in it; a private one stays private.
- Projects themselves (`/api/projects`) only group agents and give them topics, tasks and shared
  files. Archiving a project makes its agents leave it.
- **Live:** `/ws/acp` pushes every message row, question and activity batch to the owner's browsers.
  The client loads a page over REST (`…/feed?before=` for older pages), applies pushed rows by id,
  reloads after a reconnect, and polls slowly only while the socket is down.

## 4b. Conversations (v27)

A **conversation** is a topic of a project. The project's agents are one shared team: any of them takes
part in any topic by being addressed; there is no membership. Everything a post sets off stays in its
conversation. Messages with `conversation_id` NULL (everything before v27, direct messages, posts with
`projectId` and no conversation) are the **Archive**: the individual chat and the old Project Chat feeds
show only those.

### Endpoints (owner cookie only; an agent token gets 403; foreign or missing = 404)

| Endpoint | Does |
| --- | --- |
| `POST /api/acp/conversations {projectId, title, clientRequestId}` | Creates a topic in a live project of the owner. Idempotent by `clientRequestId` (UUID v4): a retry answers `200 {…, replayed: true}`; the same id with another project/title is `409 idempotency-conflict`; an answer that was lost and the read-back cannot resolve is `503 outcome-unknown` (retry with the same id). `title`: 1–120 chars, no control chars. |
| `GET /api/acp/projects/:pid/conversations[?archived=1]` | The project's topics (live, or only archived), most recently active first. |
| `PATCH /api/acp/conversations/:id {title}` | Renames. |
| `POST /api/acp/conversations/:id/archive` | Archives (idempotent): leaves the list, takes no new post (`409 conversation-archived`, checked again in the message's own INSERT: a post racing the archive is refused, nothing written — #347); its history and feed stay. A topic in use is `409 in-use {reasons}` (the reasons of deletion, below). |
| `POST /api/acp/conversations/:id/read {at}` | Read mark: see below. Only advances. |
| `GET /api/acp/conversations/:id/feed[?before=<id> \| ?around=<id> \| ?after=<id>]` | `{conversation, agents, questions, saved, page?, messages, activity, activitySeq, maxMessageBytes}` — like the project feed: 100 messages per page, oldest first, full rows; `questions` = those asked while working on the page's messages; `agents` = the project's agents with their state. `around` = the page centred on a message (a link to it, #147), `after` = the 100 after an id (reading forward from such a page); one of the three at most (`400 invalid-page`); those two add `page: {older, newer}`. `saved` = the page's saved message ids (§4f). |
| `GET /api/acp/inbox` | The global inbox (below). |
| `POST /api/acp/messages/:id/review` | "Dar por revisada" (below). |
| `DELETE /api/acp/conversations/:id` | Deletes an **archived** topic for good (below). `204`; `409 not-archived`; `409 in-use {reasons}`. |
| `DELETE /api/acp/projects/:pid/archive` | Empties the project's part of the Archive (its old Project Chat). `{deleted, kept}`. |
| `DELETE /api/acp/agents/:name/archive` | Empties an agent's individual chat history: its direct messages. `{deleted, kept}`. |
| `POST /api/acp/conversations/archive {ids}` · `/conversations/delete {ids}` | The two verbs above in batch (Batches, below). |
| `POST /api/acp/conversations/read {projectId?} \| {ids}` | «Marcar todo como visto», or the topics named (Batches, below). |
| `POST /api/acp/conversations/mute {ids, muted}` | Silences or unsilences the topics named (Batches, below). |
| `POST /api/acp/conversations/:id/mute` · `/unmute` | Silences a topic (`mutedAt`, v33): its results leave the inbox's `results` and `totals.results`. Its own `unread`, its questions and its interruptions do not change. Idempotent. |
| `POST /api/acp/messages/review {ids} \| {all: true}` | Reviewing interruptions in batch (Batches, below). |

A conversation as the API shows it:

```json
{ "id": "…uuid…", "projectId": "…", "title": "Optimización de CI",
  "createdAt": "…", "lastActivityAt": "…", "archivedAt": null, "readAt": "…" | null, "mutedAt": null,
  "recipients": {"agents": ["architect", "qa"]} | {"team": true} | null,
  "unread": 3, "needsAction": false }
```

- `lastActivityAt` moves (triggers) with every row written in the topic and every result
  (`done`/`failed`/`uncertain`) — the person's posts, the agents' consults and replies, the notices.
- `recipients`: who the person's last post in this topic went to — the chips the composer shows by
  default. A new topic has `null`: it starts empty.
- `needsAction`: an open question of one of its messages, or an `uncertain` run not reviewed.

### Posting

`POST /api/acp/messages` from the person:

| Body | Result |
| --- | --- |
| `{conversationId, to: "@a", body, clientId?}` | one row in the conversation (`project_id` = the conversation's project). Answer: the row (as before). |
| `{conversationId, to: ["a", "b"], body, clientId}` | one row per recipient under one `clientId` (required). Answer: `{messages: [rows], replayed}`. |
| `{conversationId, team: true, body, clientId}` | the project's agents **now** (who joins later does not get it), one row each, every row `team: 1` — for "→ Todo el equipo (N)". `to` must be absent. |
| `{to, body, projectId?}` without `conversationId` | API only (the web UI always sends a topic): direct, or in the project's scope; `conversation_id` NULL, shown in the Archive. |

Every recipient must be in the conversation's project (`400 not-in-project`); `projectId`, if sent too,
must be the conversation's (`400 project-mismatch`); lists and `team` need a conversation
(`400 conversation-required`); `work` takes one recipient (`400 work-needs-one-recipient`). A retry with
the same `clientId` finds every row it wrote (and writes the ones a cut attempt did not). Every
post stores the conversation's `recipients`.

### Inheritance (nothing to choose for an agent)

- An agent's `st send` takes the **conversation and scope** of the message it is running; a request
  from a topic never leaves its project: a recipient outside the conversation's project (or in none) is
  `409 recipient-other-project` («@x no es de este proyecto: no se envió nada») and no row is written.
  Only a run with no conversation (the Archive's paths, agents without a project) keeps the old rule:
  scope when the recipient is in that project, direct otherwise. A `work` outside the sender's project
  is still `403 work-other-project`. An agent sending `conversationId`, a list or `team` gets
  `400 conversation-inherited`.
- The reply to a request (trigger) and the notice of an unfinished request (`unfinished:failed|uncertain|cancelled`)
  copy the request's conversation.
- A question to the person belongs to the conversation of the message it was asked from
  (`agent_questions.message_id` → the message).
- The runner's recovery message after a restart carries `recovery_of` = the interrupted message and
  lives in its conversation and scope.
- A message with `work` keeps its conversation too (`conversation_id` and `context` both set).
- `agent_works.conversation_id` (`conversationId` in the work's view): the topic it was created from —
  the running message's for an agent, `POST /works {…, conversationId}` for the person (an agent of
  that project).

### Read state

`read_at` is a **time**, not a message id: a person's message gets its result on the same row when the
agent finishes, long after its id was shown, so an id mark would count every result as seen. A row's
*event time* is `finished_at` for a person's message that ended `done` with a result, and `created_at`
for anything else. The client posts `{at}` = the newest event time it has on screen (ISO with ms, as the
rows carry them); the server keeps the max (a time in the future counts as now). Nothing marks a topic
read but that POST.

`unread` = rows of the topic not written by the person with `created_at > read_at`, plus the person's
messages ended `done` with a result and `finished_at > read_at`.

### Inbox

`GET /api/acp/inbox` →

```json
{ "count": 3,
  "totals": {"questions": 1, "interrupted": 1, "results": 0, "tasksAwaiting": 1, "budgets": 1, "automation": 0},
  "tasksAwaiting": [{"projectId": "…", "count": 1}],
  "budgets": [{"taskId": 30, "projectId": "…", "title": "…", "scope": "goal", "state": "exhausted",
               "used": 150, "limit": 150}],
  "action": { "questions": [question rows + conversation_id, project_id],
              "interrupted": [uncertain message rows without reviewed_at] },
  "results": [the person's messages done with a result, unseen, in live conversations of live projects],
  "reports": [system recovery messages whose recovery_of is one of the interrupted],
  "automation": {held results, expired deploys, unreadable projects (§4h)} }
```

`count` = questions + interrupted + tasks awaiting the person + `totals.automation` (held results and
unreadable projects of §4h), the server's (push). The app's badge does not use it: it counts
decisions itself (`frontend/src/waitsModel.ts`, ux-e7-especificacion §3) — an interruption whose
report is finished and a held result are only to see, a spent budget is a decision.
`tasksAwaiting`: per live project, its tasks in review with no reviewer (only the person can approve
them). `budgets`: every spent cap of an open task of a live project, one row per cap — a root's
(`goal`, `budget_limit`) and a task's own (`task`, `requests_limit`), a NULL limit being the configured
default; not in `count`. `state` is `exhausted`, or `warn` (#964): a root at 80 % of its limit
(*Messages and budgets*) the person has not dismissed for that limit — only roots, a task's own cap has
no row. `results` is informative. Every project, and the Archive too (an interruption there is no less
one: `conversation_id` null). Each list is a page of up to 200; `totals` are the real sizes.

### Batches (#893)

No transaction: each is one statement over the set (`id IN json_each(?)`), every topic guarded by its
own correlated `EXISTS`; what was skipped gets its reasons from one `SELECT` afterwards. `ids`: an
array of at most 500 (else `400 invalid-ids`). Answer: `{done: [ids], skipped: [{id, reasons}]}`.

- `POST /conversations/archive {ids}`: archives each topic nothing holds (`reasons` ⊆ the five of
  deletion below); one already archived is done again. `not-found`: foreign, missing, or of an archived project.
- `POST /conversations/delete {ids}`: deletes each **archived** topic nothing holds, as below (questions →
  messages → rows); `not-archived` for a live one. A failure half way is finished by the same call.
- `retry` in `reasons`: it was held when the statement ran and nothing holds it now — the same call takes it.
- With `task-open`, the entry also carries `taskIds`: the topic's open tasks, the oldest 5 (from the same
  reasons SELECT). The single-topic `409 in-use` carries them too.
- `POST /conversations/read {projectId?}`: every live topic (of the project, or of all) gets `read_at` =
  the newest event time among its unseen rows (both cases of `unread`), at most now — never now itself,
  which would mark what lands meanwhile. `done` = the topics that advanced; `skipped` is always empty.
- `POST /conversations/read {ids}` («Ordenar conversaciones»): each named live topic read up to what it lists, as above
  (never now); `done` = those that advanced, `not-found` = foreign, missing, archived or of an archived project;
  `ids` with `projectId` is `400 invalid-ids`.
- `POST /conversations/mute {ids, muted}`: silences (or not) the topics named, idempotent (a muted one keeps its
  first time and counts as done); `not-found` as above, an archived topic included.
- `POST /messages/review {ids} | {all: true}`: one statement, only `uncertain` (`not-uncertain`,
  `not-found`); `all` = every interruption not reviewed yet.

Each changed topic goes out as a `conversation` frame, each reviewed message as a `message` frame, each
deleted topic as a `deleted` frame.

**What is atomic and what converges.** There is no transaction across statements (the database worker
runs one statement at a time); each verb is one of two kinds:

- **One statement — all or nothing:** read (`/read`, both forms), mute (`/mute`), archive (`/archive`) and
  review (`/messages/review`). Each topic (or message) of the batch is either changed or skipped, judged
  at that statement; no topic is left half changed. The reasons `SELECT` after it is a read only: what it
  reports may already be out of date (`retry`), never the change itself.
- **Several statements — converges:** delete (`/conversations/delete`, `DELETE /conversations/:id`, and
  emptying the Archive). Three statements, in this order: the questions of the deletable topics' messages
  → those messages → the topic rows (only a row no message names any more). Each re-checks `DELETABLE`
  (archived, nothing in course) itself, so a topic is judged again at every step. What can be left
  between steps, and stays until the same verb runs again:
  - **after the questions, before the messages:** an archived topic whose messages are there but whose
    finished questions (`delivered`/`orphaned`/`withdrawn`; an `open`/`answered` one makes the topic
    in use, so it is never deleted) are gone. If the topic became busy in between (the person requeued
    an interruption of it), it is skipped from then on and keeps its messages without those questions:
    the thread shows the message without its question card;
  - **after the messages, before the row:** an archived topic with no messages. Nothing can post into it
    (archived), so the next call removes the row;
  - emptying the Archive has the first case only (questions, then messages, by whole chain).

  None of these loses something the person did not ask to delete, breaks a read (every read tolerates a
  missing question, request or topic) or blocks the verb's retry, so it is not worth a transaction in the
  worker. `done` names only topics whose row is gone; a statement that fails half way answers an error,
  and the same call finishes it.

### Push notices (#893)

With Web Push configured, `acp/push.ts` subscribes to the same in-process bus as `/ws/acp` and sends
the person a notice for: a question that is `open`, a message that becomes `uncertain` (not reviewed),
a goal (root task) that reaches `done`, and an external wait that needs the person (§4h). Payload
`{title, body, url, tag, kind}` — `url` is the app's hash route (the topic, the project, or the task);
`kind` is `question`, `uncertain`, `goal` or `wait` (the bell sweeper's is `session`). **Per device**: `POST /api/push/preferences {endpoint}` reads and `PATCH /api/push/preferences
{endpoint, question?, uncertain?, goal?, session?, wait?}` changes (booleans, partial) the kinds THAT subscription
receives (`push_subscriptions.prefs`, v37; NULL = all on; 404 for an endpoint that is not the caller's;
the endpoint goes in the body, never the URL). `sendToUser` skips a subscription that turned the kind off —
the service worker does not filter, since a push that arrives and is not shown is a silent push. A device
that changes accounts starts with all on. Deduplicated in memory by (kind, id); after a restart a
notice may repeat (accepted). Muting a topic does not silence them. Whether a visible app window
suppresses the notice is the service worker's decision.

### Reviewing an interruption

`POST /api/acp/messages/:id/review` marks an `uncertain` message `reviewed_at` (state unchanged, nothing
written or sent; a repeat keeps the first time); not `uncertain` → `409 not-uncertain`. The facts the
review shows are already on the rows: `finished_at` and `note` (why it was cut), and the recovery report
(`reports`, or the row with `recovery_of` = the id in the feed). `requeue` is unchanged except that it
clears `reviewed_at` (interrupted again, it needs a new review).

### Definitive deletion (#13)

The person only (an agent token is 403, foreign or missing is 404). Nothing in course is ever touched,
and every statement carries that guard itself (a previous read only produces the reasons): nothing is a
transaction across calls, and a requeue or a runner's write can land between two of them.

- **An archived topic** (`DELETE /conversations/:id`) goes whole or not at all. A live topic is
  `409 not-archived` (archive it first). `409 in-use` with `reasons` ⊆ `message-active` (a message of it
  `pending`/`running`), `question-open` (a question of its messages `open`/`answered`), `work-open` (a work
  with that `conversation_id` not `cleaned`), `task-open` (a task with that `conversation_id` not `done`), `wait-open` (an external wait declared in it
  still `open`, or `met`/`expired` with its result not yet delivered — the delivery is written into the
  wait's topic, #345), `request-out` (a Manager's request sent from it, `reply_conversation_id`, still
  `pending`/`running`: its reply is written back into it).
  Deleted, in this order: the questions of its messages → its messages (every message, including
  unreviewed interruptions and recovery reports) → the topic's row, last, only once no message names it.
  The row is what a retry needs, so a failure half way is finished by the same verb; once the row is gone
  the verb answers 404.
- **The Archive** (`DELETE /projects/:pid/archive`: messages with `project_id = pid` and no conversation;
  `DELETE /agents/:name/archive`: messages to or from that agent with neither project nor conversation —
  the history of its individual chat, which includes its direct exchanges with **other agents**, gone
  from theirs too). Questions first, then messages. What is in course stays, by whole **chain**
  (`COALESCE(root_id, id)`): a chain with a message `pending`/`running` or a question `open`/`answered` is
  kept entire (its finished requests count for the round budget, its pending reply needs its request).
  `kept` = what is left in that scope; repeat once it finished.
- **Not deleted:** projects, tasks and their events and links, works, transcripts, counters and budgets
  (`requests_used`, `budget_used`). What stays may name what is gone and every read tolerates it: a
  task's `conversationId`/`originMessageId`, a work's `conversationId`, a reply or report in another
  scope whose request was deleted (shown without it); a topic link answers «La conversación ya no existe».
- `/ws/acp` sends `{type: "deleted", conversationId, projectId}` or `{type: "deleted", projectId}` /
  `{type: "deleted", agent}`; open tabs reload.
- **A backup taken before the deletion brings it back on restore**.
- **Archiving a project archives its topics** in the same statement (trigger `trg_conversations_project_archive`,
  v36, which also archived the topics earlier archives had left live); messages in course go on as before.
- **An archived project** is out of reach: the three verbs answer 404 for it (`ownsProject` and the topic
  read require `archived_at IS NULL`), so neither its topics nor its Archive can be deleted — archived projects
  are not touched (#13's approved scope).

### Agents' state

An agent's credential gets this view only for itself and the agents of its current project; every
other agent comes as `{name, projectId}` (what `st agents` prints, #209). And an agent reads only the
messages of its own life — `GET /messages`, `/messages/:id`, cancel/edit, and the person's attachments
(`/shared/:id`) — from `acp_agents.created_at` on: a name taken again after a hard delete inherits
nothing; the person still sees every message under the name. Archiving a project refreshes the agents'
cached rows, so a former member's live credential loses the project's tasks and files at once.

`GET /api/acp/agents` (and every feed's `agents`) adds, per agent, the facts for the vocabulary of
PROPUESTA §4 (never slots):

```json
{ "runningIn":  [{"id": 12, "conversationId": "…", "work": null, "taskId": 508, "since": "…"}],
  "queue":      [{"id": 15, "conversationId": "…", "work": null, "taskId": null, "since": "…",
                  "wait": {"reason": "session-busy", "by": {"messageId": 12, "conversationId": "…", "work": null}}}],
  "waitingFor": [{"id": 13, "agent": "qa", "conversationId": "…", "work": null}],
  "questions":  [{"id": 4, "messageId": 12, "conversationId": "…"}],
  "heldBy":     [{"conversationId": "…", "work": null, "since": "…"}],
  "waitingInput": true, "running": [12], "pending": 1 }
```

`skills`: `{hash, names, error, at} | null` — the shared skills the runner installed at its last start
(§2a); null until a runner of this backend reported.

`checkout`: `{state, reason, head, target, default, behind, summary, checkedAt, fetchedAt} | null` — the
main checkout's last sync check (§3b, #1706), as the runner reported it (memory only; slot 1 reports
its last one again when it starts). `state`: `current`, `updated`, `behind` (with `reason`:
`other-branch`, `diverged`, `turn`, `operation`, `index`, `dirty`, `untracked`, `refused`),
`fetch-error`, `unknown` (`reason`: `no-origin`, `no-origin-head`, `no-head`, `check-failed`) or
`not-repo`; null = never reported, shown as «desconocido», never as «al día». `summary` is the runner's
line (what git said, then what is inferred, marked), redacted.

`heldBy`: `[{conversationId, work, since}]` — a slot kept in a conversation (or work) by a process the
agent left running there, so it cannot switch to another topic («ocupado en «X» · proceso en curso»).
The runner reports it with every claim (the claim's own `conversation`/`context` restriction), a claim
without it clears it; memory only, not shown past 60 s without a claim. Empty otherwise.

Every message reference carries `taskId` (its task, or null) and `since` (ISO): when it started for a
running one, when it was posted otherwise.

`parallelConversations`: §3b. `queue` is in id order (position = index; the claim takes the oldest its slot may run). `waitingFor` =
its requests to other agents not finished yet (pending or running), from a run that is open or closed.

`questions` = all its open questions to the person, oldest first.

**Why a message waits** — `queue[].wait {reason, by?}`, always present, derived on read (`acp/waitReason.ts`,
nothing stored) from the facts the claim judges; if they ever differ, the claim is right. The first that
applies:

| `reason` | Meaning | `by` |
| --- | --- | --- |
| `runner-down` | the agent's session is not running, or nothing runs and no runner has been heard for 90 s | — |
| `login-needed` | the agent waits for its login | — |
| `claims-paused` | a deploy's claim pause holds (#513): no claim takes anything until it is lifted or expires (30 min); nothing is cancelled | — |
| `waiting-owner` | the run that holds it back (its session's, else the checkout's) has an open question | `questionId`, and that run |
| `session-busy` | its session runs, or an older message of it waits: the nearest one ahead | that message |
| `checkout-busy` | conversations do not run in parallel, and another has the main checkout (or an older message is about to take it) | that message |
| `agent-full` | every place of the agent is taken (or about to be, by older messages) | — |
| `global-full` | `ACP_MAX_RUNNING` reached | — |
| `slot-held` | the only capacity left is held by a process left running somewhere else | `conversationId`, `work` of the holder |
| `starting` | a slot's next claim may take it | — |

`by` = `{messageId?, questionId?, conversationId?, work?}`: a message comes with its `conversationId` and
`work` (null = none). It changes with the message, question, activity and `agents` frames of `/ws/acp`, except
`runner-down`: neither a runner's silence nor its session being stopped sends a frame there, so it shows
at the next read (the session list's own poll tells that a session stopped; its start sends `agents`). After a backend restart a runner not
heard yet is given 90 s.

### Live

`/ws/acp` pushes rows with every v27 column (`conversation_id`, `team`, `reviewed_at`, `recovery_of`)
and a `{type: "conversation", conversation}` frame (the view above) on create, rename, archive, read
and every post's recipients. `lastActivityAt` changes ride the message frames.

## 4c. Tasks (v29, hierarchy v45)

What a project's agents are working on (`acp/tasks.ts`, issues #794 and #1022). Every element has a
**type** — `epic` > `story` > `task` > `bug` — and a parent of strictly greater rank (or none), so
there is no cycle, the depth is at most 4 and no level is required; parent and child are of the same
project (the writing statement checks it, and BEFORE triggers have the last word). A **root**
(`parent_id` NULL, any type) carries the coordinator, the budget and, for a goal, `origin_key`; every
row keeps `root_id` (its own id on a root). A goal is an epic. A conversation
creates no task and a task creates no worktree: a work is only linked. `status` (todo / doing /
review / done) is what was declared; derived state (what really runs, waits or was interrupted)
is read with it (`state`, below) and never written over it.

### Endpoints (owner cookie or agent token; a task of another project, or of another owner, is the same 404 as a missing one)

| Route | |
| --- | --- |
| `POST /api/acp/tasks {title, description?, type?, parentId?, goal?, assignee?, reviewer?, priority?}` (an agent in no project: 409 `no-project` here and on every task route) | a child of `parentId` (whoever controls it, the person, or its reviewer a `bug` — below; `type` default `task`, `bug` under a task; 409 `hierarchy` / `parent-done`) or a root in the caller's project (default `task`; a goal is an `epic`). The person adds `projectId`, `originMessageId?`, `coordinator?` |
| `GET /api/acp/tasks?projectId=&openAfter=&doneBefore=` | the board: open tasks by id (150 a page, `nextOpen`), done ones newest first (50 a page, `nextDone`; the trees of archived epics left out) — ≤ 200 tasks a page, no cap per project —, with links, and `ancestors`: the elements above the page's that the page does not carry, so a tree has no false orphan; an agent: its project. `&archived=1[&archivedBefore=]`: the archived epics instead (`archived`, `nextArchived`) |
| `GET /api/acp/tasks/:id` | the task with links, its `parent`, `ancestors` (root first: `{id, type, title, status}`), direct `children` (with `progress`), `relations` both ways (`blockedBy`, `blocks`, `relates`, `duplicates`, `duplicatedBy`), the subtree's `tokens` (as Métricas sums them; an interrupted run — still `uncertain`, or each requeued attempt, also of one cancelled afterwards — counts in `missing`; a cancelled message is out only if it never reached the agent, `attempts` = 0), the last 200 events, and `spend` (#964): what its budget went on — `{work, coordination, waits, other}` of a root's subtree against `budget_used` (with `top`: its three tasks that spent the most, `{id, title, used}`), of a task's own against `requests_used`. Each counted row in one category: `waits` (a delivery or a continuation, `wait_id`), `coordination` (a notice), `work` (any other agent request); a request cancelled before any attempt is out (v58 gives it back); `other` = used − the three, ≥ 0 (deleted rows, drift, the cancelled ones counted before v58) |
| `GET /api/acp/tasks/:id/tree` | the element and its descendants, shallowest first (≤ 500, `truncated`), each with its derived state; `ancestors`; the subtree's `tokens` |
| `PATCH /api/acp/tasks/:id {version, title?, description?, assignee?, reviewer?, priority?, status?, resolution?, duplicateOf?, messageId?, type?, blockedReason?, coordinator?, note?}` | a versioned change: 409 `stale` with the current row; see *Hierarchy* for `type`, `resolution` and the 409s; `messageId` only with `status: "done"` (400 `message-needs-done`; on a task already done, 409 `already-done`), see *Who may do what*. An agent's hand-over (`coordinator`) carries its `note` (400 `note-required`), written as by `/note` in the same statement |
| `POST /api/acp/tasks/:id/note {note}` | **the agent's note** (v53, `st task note <id> "…" \| -f file`): what only the agent knows — decisions, what it discarded, the next step. ≤ 2 KB (413 `note-too-large`), three sections each a line starting with `Decisiones`, `Descartado` and `Próximo paso` (400 `note-sections`, `missing`), an agent's text through `redactSecrets`. Its assignee or whoever controls it, or the person. It replaces the one before and bumps no version (a note is no state change); its history is `task_events` kind `note` with the whole text (trigger `trg_task_note`). The task's view carries it as `note: {text, at, by, messageId} \| null`; `st task show` and `st status` print it marked unverified |
| `POST /api/acp/tasks/:id/parent {version, parentId \| null}` | move it (*Hierarchy*); answers `{task, moved: {requests, from, to}}` |
| `POST /api/acp/tasks/:id/archive {version, archived}` | an epic root `done` out of (or back into) the default view; the person or its coordinator (409 `not-archivable`) |
| `POST /api/acp/tasks/:id/links {version, kind, ref}` | `work` (a work of the project), `pr` (number or https URL — a link, not an approval), `dep` (an element of the project this one is blocked by; never itself, never a cycle, never one of its own ancestors — 409 `dep-cycle`, `reason: "ancestor"` for the last; on a descendant it is allowed), `relates` (symmetric: one row, read from both ends), `duplicates`, `external` (a wait the system cannot see); the same link again changes nothing |
| `POST /api/acp/tasks/:id/links/remove {version, kind, ref}` | «Quitar relación» (any link): the same roles as adding it; a `relates` from either end; 404 `link-not-found`; the `unlink` event on the element that held it |
| `POST /api/acp/tasks/:id/scope-approved {version, questionId? \| messageId?}` | the goal's scope approved by the person (#794 precisions §4): no state of its own — the coordinator asks with a question (`AskUserQuestion` → `agent_questions`, in Pendientes) and, once the person answered it, records a `scope-approved` event on the goal naming it and keeping the answer (`data.answer`, ≤ 1000 chars). The backend verifies that the person ANSWERED (ACP `accept` = the form was submitted, whatever the option — «ajustar» too), not that they approved: the coordinator declares it, and the history shows what was answered (`st task scope-approved <id> [--question <id>]`, alias `approve`; without it, its own answered question on the message it runs). The question must be the coordinator's, on a message of the goal's request (`question-other-request` otherwise); declined or open: 409 `question-not-accepted`. Once per question; the person may name any of theirs. **By message** (`messageId`, `st task scope-approved <id> --message <id>`; not both): the person approved in a message of theirs. The backend verifies that it is the person's (an agent's or `system`'s: 409 `message-not-person`), of the goal's project (another's, a direct one or a missing one: 404 `message-not-found`) and, when the goal has a conversation, of that one (409 `message-other-conversation`); the event keeps `{message, answer}` with its text (≤ 1000 chars). An agent names only a post that
reached it (its row, or another row of the same post): one addressed only to other agents is the
same 404 — its text would reach the coordinator through the history (#295). Once per message — the rows of one post to several agents are one message. The same coordinator declares it |
| `POST /api/acp/tasks/:id/budget {add, scope?, also?: [{id, add, scope?}]}` | the person only: `goal` (a root's default) raises the goal's budget, `task` (a child's default) that task's own cap; additive, no version. `also` (#964) raises other caps of the **same root** in the same decision, all or none (one statement): any `add` outside 1–10000 (400 `bad-add`, with `id`), another root's task (400 `other-root`), the same cap twice (400 `duplicate`) and nothing is raised; a task moved to another root in between, 409 `other-root`. Answers the task's view, and the others' in `also`. A root raised to a limit it is already at 80 % of counts as told and dismissed for it |
| `POST /api/acp/tasks/:id/budget-warning/dismiss` | the person only (#964): «Está bien así» on a root's 80 % notice — records the limit in force (`budget_warn_dismissed_limit`), so `/inbox` lists no `warn` row for it; idempotent; a child: 400 `not-a-root` |

The person may also start a root with `budgetLimit` (0–10000) instead of `ACP_GOAL_BUDGET`.

### One goal per request

`goal: true` from an agent creates THE goal of the person's request it is running. Its identity is
computed by the backend from the running message — never an argument: the chain's root (through the
interrupted message, for a recovery report), `c:<client_id>` when it has one (a post to several agents
or to «Todo el equipo» shares it) or `m:<id>`. `UNIQUE (owner, project, origin_key)`: the second agent
of the project (or a concurrent one) gets the existing goal — 200, `existing: true`, with its
`coordinator` — and nothing is created. A request that reaches two projects (the Manager's, Etapa 8C)
opens one goal in each. The person reaches the same goal with `originMessageId` (any row of the request). The
coordinator of an agent's root is that agent; the person may name one, or none.

### Who may do what

An agent writes (any route but `GET`) only with the credential of a session whose message is running
(409 `execution-ended`, #295): a process that outlived its message acts for nobody. Reads answer.

- the person: everything;
- whoever **controls** the element — the coordinator of its root, or the **assignee of an epic or
  story above it** (a delegated story is run by its assignee inside its subtree; reassigned, it loses
  that): create children, title/description, `assignee`/`reviewer`, priority, `type`, move it,
  `dep`/`duplicates` links (`relates` too, like its assignee);
- the root's own coordinator only: hand the root over (`coordinator`; to nobody only the person);
- the **assignee**: `status` among todo/doing/review, `blockedReason` (set / `null`), `work`/`pr`/`external`/`relates` links;
- the element's **reviewer** (#1097): create a `bug` under it, and nothing else of its subtree (`type`
  defaults to `bug` there; another type is 403 `not-coordinator`). The bug goes by default to the
  element's assignee, with the reviewer as its reviewer; `assignee`/`reviewer` in the body override
  that. Checked in the INSERT like control;
- `done`, and reopening a done task: an agent that is **not the assignee** (neither the current one,
  the one the same write sets, nor any it had before — its history says) and is the task's `reviewer` or controls it; the assignee
  never (403 `self-approval`). A status grants nothing else (no deploy, no merge). Three ways out
  for what is finished (#1416), each only to close, never to reopen:
  - **on the person's word** (`messageId`, `st task done <id> --message <n>`): the current assignee
    closes it citing a message of the person. The backend checks what `scope-approved --message`
    checks — the person's own request (`system`'s or an agent's: 409 `message-not-person`), of the
    task's project (another's, a direct one, another owner's or a missing one: 404
    `message-not-found`), and one that reached the caller (its row or another row of the same post;
    else the same 404, #295) — and that it is newer than the task (409 `message-before-task`).
    Another agent naming it: 403 `not-allowed`, `need: "assignee"`. Any resolution; no open
    descendant (and, as done, no open `dep`) as any close. After the close's own event, a
    `closed-by-message` event keeps `{message, answer}` (its text through `redactSecrets`, ≤ 1000
    chars) — a second statement: a failure in between leaves the close without it, never the
    reverse;
  - **a complete container**: the assignee of a `story` or `epic` closes it as `done` when every
    descendant is closed (409 `open-children` otherwise) and at least one child was closed as
    `done` — discards alone do not count: the assignee controls its children, and could otherwise
    create one, discard it and close the container with nothing approved (403 `self-approval`). The
    closing statement requires that child to still be there. Never a task or a bug, never automatic;
  - **discarding** (`resolution` `wontdo` | `duplicate`): whoever controls it, even when it is or
    was its assignee (#408) — a discard claims no work. `done` as done keeps the rule above.

  Closing (any resolution, by anyone) clears `blockedReason` in the same write: the close's event
  carries `blockedReason: [old, null]`; a `blockedReason` sent in the closing write itself is not
  kept.

Every write is `UPDATE … WHERE version = ?`; a write on a child allowed by controlling it also
requires that control to still hold, in the same statement (the same SQL as the check: the root's
coordinator, or an epic/story ancestor still assigned to the caller). The rules are checked against
the token's identity.

### Hierarchy (v45, #1022 + Addendum 1)

- **Close**: `status: "done"` with `resolution` `done` (default) | `wontdo` | `duplicate` (with
  `duplicateOf`: the `duplicates` link is written by trigger in the same statement). Never with a
  descendant open — 409 `open-children` with the list (≤ 50, shallowest first) —, a bug under a task
  included. Closed as `done` (not `wontdo`/`duplicate`: discarding claims no work was done), never with
  a `dep` still open — 409 `open-dependencies` with the list (#396); the ways out are removing the
  link or discarding it. Both are checked in the closing statement itself, not read before it
  (`relates`/`duplicates` never hold a close). Reopening clears the resolution; nothing open is created, reopened or moved under a
  `done` parent (409 `parent-done`); an archived epic is unarchived before reopening (409 `archived`).
- **Type**: allowed if the parent's rank stays greater and every child's smaller (409 `hierarchy`
  with `reason` `parent` | `children` and what prevents it); an epic only without a parent.
- **Move** (`/parent`): the same rank rule against the new parent, of the same project, not done.
  ONE statement writes the parent, the subtree's `root_id` and — when the root changes (A → B, or to
  «sin padre») — moves the subtree's consumption (the sum of its `requests_used`) from the old
  root's `budget_used` to the new one's. A root that gets a parent hands its coordinator and limit
  over (the `reparented` event keeps them, with `budgetUsed`); an element left without a parent
  becomes a root with the mover as coordinator (the person: the old root's), `ACP_GOAL_BUDGET` and
  its subtree's consumption. Ending over a limit does not refuse the move: the next request is.
  An agent controls the element AND the new parent.
- **A goal** (a root with `origin_key`) neither gets a parent nor changes type (409 `hierarchy`,
  `reason: "goal"`): `st task goal` stays idempotent and keeps its budget.
- **Children do not block**: a block is `blockedReason` or a `dep` not done; a `dep` on an element
  closed as `wontdo`/`duplicate` is done, so resolved.
- **Progress** (`progress`, only on an element with children, computed on read — never written):
  over its LEAF descendants `total`, `done` (any resolution), `doing` (doing or review), `blocked`
  (a reason or an open `dep`); over all of them `openBugs`, `awaitingOwner` (an open question, an
  unreviewed interruption, a review with no reviewer) and `requestsUsed` (the subtree's, its own
  included). Tokens only on `show`/`tree` (≤ 2000 messages, `truncated`) and in Métricas — never on
  the board.
- Nothing structural sends a message: history (`type-changed`, `reparented`, `resolution`,
  `archived`/`unarchived`) and `task` frames. A move pushes ONE frame, the moved element's, with
  `reparented: true`: the client reads its page again, as after a reconnect (Addendum 2, G6).
- Reopening clears `resolution`; a `duplicates` link stays as a relation (history) — removed by
  hand if it no longer applies (G4).
- **Existing data** (G3): the migration corrects nothing that already breaks these rules (a done
  parent with an open child, a `dep` cycle, a `dep` on an ancestor); it logs their ids and counts
  (`[db] v45: …`) and does not fail for them. The rules hold for new writes.

### History and live

`task_events` is append-only, written by the v29 triggers in the statement that made the change:
`created`, `status`, `assigned`, `coordinator`, `blocked`/`unblocked`, `approved`/`reopened`, `link`,
`budget`, `updated`, `scope-approved`, `closed-by-message` (#1416), and since v45 `resolution` (closed as wontdo/duplicate),
`reparented`, `type-changed`, `archived`/`unarchived`, `unlink` — with the actor and every changed field as `[old, new]`. Every write pushes
`{type: "task", task}` over `/ws/acp` to the owner.

### Messages and budgets

A message is in a task (`agent_messages.task_id`): `st send --task <id>` (`task` on `POST /messages`:
a task the sender sees, of the recipients' project — 400 `task-other-project`), or, for an agent's
request without it, the task of the message it is running, when the recipient is of that task's
project (else none). The reply (trigger), the unfinished notice and the runner's recovery report copy
it, so rounds of consult and answer stay in the task.

An agent's request in a task is written only while the task is under its cap (`requests_limit`, NULL
= `ACP_TASK_BUDGET`) and its goal under `budget_limit` — checked in the INSERT, counted by trigger in
the same statement, so concurrent sends cannot overshoot. The goal is the element's root
(`root_id`), however deep the element. Past it: 409 `goal-budget` / `task-budget`
(`task`, `goal`, `limit`, `used`), nothing written, one `budget-exhausted` event per limit. A request in
a task is not checked against the per-message round budget (`ACP_MAX_CHAIN`), which checks only
requests in no task — but counts every request under the root, task requests included, so a chain
that spent its rounds inside tasks has none left outside them. That check is a read before the
INSERT, not in it. Depth (`ACP_MAX_DEPTH`) applies to both. Creating tasks spends nothing; replies
and the person's messages count nothing.

**The 80 % notice (#964, v59).** A view's `budget` and `taskBudget` carry `warn`: `used ≥ ceil(0.8 ×
limit)` and `used < limit` (`acp/budgets.ts`, the only place with the threshold). After each counted
request, one UPDATE marks its root with the limit it crossed at (`budget_warned_limit`) and only the
request that changed it emits `budget-warn` (`/ws/acp`) and the push «‹título› · 240 de 300 pedidos
(80 %)» (kind `goal`): one per root and limit, however many cross at once, not again after a restart
or a refunded cancel crossing back with the same limit; a raised limit is a new crossing. A task's own
cap has its `warn` and nothing more.

**One task, one work at a time per agent (#516, spec v2 §2.2).** An agent's request of task T to work W
is refused — 409 `task-running-elsewhere` (`task`, `messageId`, `work`, `state`, `since`, and a
`message`: «la tarea #T ya corre / está en cola en el trabajo X (mensaje #M, desde …); mandalo ahí o
usá una tarea hija») — while the same recipient has T `pending` or `running` in **another** work.
Checked in the INSERT (by `idx_agent_messages_task_active`), so two concurrent sends to two works
cannot both land; nothing is written or spent. Outside the rule: the person and Shared Terminal
(deliveries, recovery reports), replies, sends to the main checkout (conversations), other recipients
(the reviewer), and the same work (a correction). There is no override: intended parallel work goes in
child tasks, one per work. A work is not linked to the task by sending (§4c links stay manual).
Simulated on @developer's 2918 messages (2026-11-19 → 12-14): 21 refusals, one in 5.5 (#6531, the #373
duplicate); the other 20 were the deliberate parallel of the UX releases (12-02 → 12-06), today child
tasks. PROTOCOL and the `coordinar` skill ask for one task per request (a request covering several is
tagged with their story, or split).

### Derived state (the board's reading contract, #794 third comment)

Every task the API shows (board, task page, the answer to a write) carries, computed on read in six
fixed statements per page (the sixth, v45: the descendants for `progress`, down `idx_tasks_parent`) (each by the task's partial index; questions from the open ones; no N+1):

- `activity[]`: `{kind, agent, conversationId, since, messageId?, questionId?, workId?}` with `kind`
  `running` | `queued` | `uncertain` (interrupted, not reviewed) | `waitOwner` (an open question asked
  while working on a message of the task) | `work` (a linked work that is active). «En cola detrás de
  #N» is the client's to deduce from the same answer (the running task of the same agent);
- `contradiction`: `done-with-running`, `done-with-active-work`, `done-with-queued`,
  `done-with-open-question` (the most serious one) or null — the declared `done` stays;
- `dependencies`: `{taskId, title, status, resolution}` of each `dep` link;
- `progress` on an element with children (*Hierarchy*);
- `previousRunActive`: a run of someone other than the assignee still going — after a reassignment
  there is no cancellation, the answer to the PATCH and every read say whose run goes on;
- `taskBudget` `{used, limit, exhausted}`; on a root, `budget` `{used, limit, exhausted}` (the goal's).

`GET /api/acp/tasks/summary?project=` — the rail: `{open, blocked, awaitingOwner, archived}` (awaiting the
person = in review with no reviewer; `archived` = archived epics), one statement by the open-tasks index; the `task` frame of
`/ws/acp` carries the changed task, so a client keeps it without rereading. «Espera tu aprobación» is
also counted per project in `GET /inbox` (`tasksAwaiting`) and in its counter (#893). The board also takes `project=` for `projectId=`.

`GET /api/acp/tasks/goals` — the person only (403 `owner-only`), for Resumen (I-16): the open goals (an open epic root)
of every live project, newest change of the subtree first, with `total` the real number. A page of the 100 newest
goals by id, sorted after: past 100 open goals, an old one with recent activity is left out. Each:
`{id, projectId, title, total, done, budget: {used, limit, exhausted, warn}, lastActivityAt, waits}` — `total`/`done`
the leaves, as the board's progress; `lastActivityAt` the newest `updated_at` of the subtree; `waits` what of the
subtree waits for the person, per kind: `{questions, approvals, budgets, interrupted: [messageId]}` (open questions,
in review with no reviewer, spent caps as `/inbox` lists them, unreviewed interruptions by id — the app counts its
decisions with the rule of «te esperan», where an interruption with its report finished is only to see). The roots
by the open-tasks index, then two walks down `idx_tasks_parent` over the subtrees (the board's progress and the waits).

A 409 `stale` answers the whole current task (as a read shows it) and `lastEvent` — who changed what.

### Backup

The tables travel in the database file (`backup()`), as everything else. v45 adds columns to `tasks`
(no rebuild: ids, versions, history and the id sequence stay) and rebuilds `task_links` with its new
CHECK in steps that a cut-short migration finishes on the next boot (`rebuildTaskLinks`).

## 4d. Project secrets (#892, v34)

A secret belongs to a project: every agent of it uses it by name, in a container that is already
running, without the value passing through the chat, the model or the database in clear.

| Endpoint | Who | Does |
| --- | --- | --- |
| `GET /api/acp/projects/:pid/secrets` | person | `[{name, createdAt, updatedAt}]` — never a value. |
| `POST /api/acp/projects/:pid/secrets {name, value}` | person | Creates; `409 secret-exists` (replacing is `PUT`), `409 too-many-secrets` past 64. |
| `PUT /api/acp/projects/:pid/secrets/:name {value}` | person | Replaces the value. `404 secret-not-found`. |
| `DELETE /api/acp/projects/:pid/secrets/:name` | person | `204`; the next read no longer has it. |
| `GET /api/acp/secrets` | agent session | The names (`st secret list`). |
| `GET /api/acp/secrets/values[?only=A,B]` | agent session | `{NAME: value}` (`st secret run`); with `only`, every name must exist (`404 secret-not-found {names}`). |

- Names: `^[A-Z][A-Z0-9_]{0,63}$`, and not one `envVarValidation.ts` refuses (`PATH`, `LD_*`,
  `NODE_OPTIONS`…) nor `ST_*` (`st`'s own environment): `400 invalid-name` / `reserved-name`. Values: 1–4096 chars, no NUL.
- **Reserved names** (`RESERVED_SECRETS`): `ST_GITHUB_TOKEN` — the backend's own (§4h). The person
  creates it like any other; no agent ever gets it: not in `GET /secrets`, not in `/secrets/values`,
  and `?only=ST_GITHUB_TOKEN` is the same `404 secret-not-found` as a missing name. Still redacted.
- Archiving the project deletes its secrets in the same statement (trigger `trg_project_secrets_archive`): an
  archived project is out of reach of every route, and no agent can read them afterwards.
- At rest: AES-256-GCM by `secrets.ts` (`SECRETS_ENCRYPTION_KEY`); the database and its backups carry
  ciphertext only, and restore's key check samples this table too.
- The person's routes: owner cookie, a live project of theirs (else 404); the body is never logged.
- The agent's: the credential of an ACP **session** (the runner's gets 403), only while a message of
  that session runs (`409 execution-ended`), for the project the agent is in **now** (none or archived:
  `404 no-project`), and only for a chain of that project (`403 chain-outside-project`, #209): the
  running message comes from the person, Shared Terminal or an agent of the project, and its root (the
  person's message the chain started from, `root_id ?? id`) was posted in the project or sent directly
  to an agent of it. A direct request from another project's agent, or a chain started elsewhere and
  relayed by an agent of the project, gets nothing. A recovery report inherits the root (and depth) of
  the run it replaces, and is not counted as a round of the chain. One log line per values read:
  agent, message, names — never a value; one warning per refusal.
- `st secret run [--only A,B] -- <command> [args…]`: one read per run, no cache, nothing on disk; the
  command gets the values in its environment, its exit code and signals go through. A variable used
  inside the command is written `st secret run -- sh -c '… "$NAME" …'` (unquoted, the agent's shell
  expands it empty before `st` starts). The protocol text says so.
- Redaction (`redactSecrets`): an agent's text is stored and published with every value of 8+ chars
  of the owner's secrets as `[secreto:NAME]` — sends, results, recovery reports, edits, questions, task
  texts, the adapter's errors in `/agents`, a work cleaning's reasons and `/ws/acp` activity
  (docs/SECURITY.md → Project secrets).
- It does not protect against the agent (it can print its environment); see docs/SECURITY.md.

## 4f. Search, saved messages, pinned topics (#147, v40)

Owner only (an agent's credential gets 403). Design: #141 `search.md`; contract in `backend/src/acp/search.ts`.

| Endpoint | Does |
| --- | --- |
| `GET /api/acp/search?q=[&projectId=][&archived=1]` | Every group's first page, in this order: `{topics, tasks, messages, files}`, each `{items, total, next}` (3 topics, 3 tasks, 5 messages, 3 files). `q`: 2–200 chars. `120/min` per person. |
| `GET /api/acp/search?q=…&type=<group>&cursor=<next>[&limit=1–50]` | That group's next page («Ver N más»), same scope. |
| `GET /api/acp/conversations/:id/search?q=` | The topic's search bar: `{ids, total, truncated}` — the matching message ids, oldest first (the newest 500 at most). |
| `PUT /api/acp/messages/:id/saved` · `DELETE` | Saves (`201`, `200` if it already was; `404` not the owner's) / unsaves (`204`, idempotent, also for a message deleted since). |
| `GET /api/acp/saved[?projectId=][&before=<next>]` | Most recently saved first, 50 per page: `{items: [{messageId, savedAt, projectId, conversationId, conversationTitle, exists, from, to, createdAt, excerpt, resultExcerpt}], next}`. |
| `POST /api/acp/conversations/:id/pin` · `/unpin` | Pins a topic (`pinnedAt`, kept from the first pin: the rail's order) / unpins. Idempotent. An archived topic is `409 conversation-archived`. |

- **Groups**, each newest first: topics by their last activity, tasks by their last update, messages by
  creation, files by upload. Messages are counted up to 1,000 (`totalCapped` past it); a later page of
  messages carries `total: -1` (keep the first answer's).
- **Matching**: case and accents never matter. Messages (`body` and `result_text`) go by the FTS5 index,
  every term required and a prefix ("grabac" finds "grabación"); the person's text is never FTS5 syntax.
  Topic and task titles (a task as `#<id> <title>`) and file names are matched folded like the Library
  (`foldAccents` + lowercase), every term a substring. Those three groups read the owner's rows, newest
  first, at most 5,000 per search: past that the oldest are not searched and the group says
  `scanCapped: true`.
- **Snippets / titles / names** are `{text, matches: [[start, end], …]}`: plain text and the ranges
  (UTF-16, end exclusive) on the ORIGINAL text — "grabacion" marks "Grabación" whole. Never markup.
  A message says `in: "result"` when the words matched are the agent's answer.
- **Scope**: by default live content only — topics not archived in live projects and their messages,
  tasks and files of live projects, and, with no `projectId`, direct messages and files. `archived=1`
  adds archived topics and projects and the Archive (a project's messages outside any topic); each such
  result says `archived: true`.
- **Messages** are the requests (the person's posts, the agents' consults, the notices), each with its
  answer. A `reply` row only repeats an answer (its body is the request's `result_text`), so it is never
  returned.
- **The index** (`agent_messages_fts`, external content over `agent_messages`) is kept by triggers in the
  statement that writes a message, built by the migration. Owner / project / archived are checked on
  `agent_messages` joined by its primary key, never left to the index. A damaged index fails the search
  without stopping the backend. Check and repair: docs/DEPLOYMENT.md → Message search index.
- **Saved** (`saved_messages`) has no foreign key: a message deleted for good stays listed with
  `exists: false` until removed. Changes go out on `/ws/acp` as `{type: "saved", messageId, saved}`; a
  topic feed says which of its page's messages are saved (`saved: [ids]`).
- **Pinned topics** (`conversations.pinnedAt`): archiving unpins (a trigger: the batch archive and a
  project's archive too), and nothing re-pins. Changes go out as `{type: "conversation"}`.
- **A link to a message** opens the topic with `feed?around=<id>`: the message and up to 50 on each side,
  plus `page: {older, newer}`; `feed?after=<id>` reads forward from there.

## 4f-bis. Continuity: protections and reading (6B, #520, v54)

Nothing is delivered yet (that is #521): this is the rule and its reading.

- **Mode per project** (`projects.continuation`, v54): `off` (the default) | `observe` | `active`,
  changed only by the person with `PATCH /projects/:pid/automation {continuation}` (400
  `bad-continuation`). `GET /projects/:pid/automation` answers `continuation: {mode, effective,
  limitedBy, dailyCap, today: [{agent, used}]}`: the effective mode is the lowest of `continuation`,
  `automation` and the server-wide stop (`limitedBy`: `automation-off` | `automation-observe` |
  `stopped` | null); `dailyCap` = `ACP_MAX_CONTINUATIONS` (20); `today` counts each agent's
  continuations DELIVERED in the last 24 h (`windowHours: 24`, a moving window, not the calendar day;
  one recorded while observing is not one used).
- **«Actionable for @x»** — ONE query (`acp/continuation.ts`, `ACTIONABLE_SQL`), read by everything
  that needs it, so the interface never says something the backend does not do. A task or bug is
  actionable when, in this order (the first that fails is the reason): it is `todo`/`doing`
  (`not-open`); an ancestor — the root, or a story above it — has a `scope-approved` event
  (`no-scope`, `detail` = the root; a root itself never is); its assignee is an agent of its project
  (`no-assignee`); not blocked (`blocked`); no open `dep` (`dependency`, `detail` = the dep); budget
  left in it and in its root (`budget`); no open question on a message of it (`question`), no open
  external wait of it (`external-wait`), no `uncertain` run of it unreviewed (`interrupted`), no
  message of it pending or running (`in-progress`). An epic or a story is never actionable
  (`container`): it is coordinated, not carried out. Every test goes by key or by an index of the task
  (its at most three ancestors by key, `idx_task_events_task`, the links' primary key,
  `idx_agent_messages_task_active` / `_unreviewed`, `idx_external_waits_open_task`); its candidates
  by `idx_tasks_assignee_open` (v54).
- **`scope-approved` on a story** (`POST /tasks/:id/scope-approved`, the same body): a root or a
  story (anything else: 400 `not-approvable`); an agent declares it as the root's coordinator or, on a
  story, as its assignee or whoever controls it. A story's approval authorises its subtree only.
- **`readyTasks`** per agent on `GET /agents`: how many actionable tasks it has (a number, not the
  tasks), WITHOUT the project's mode
  (adenda 1: it informs most when continuity is off). The `agents` frame is the signal to read again.
- **`claimPause`** per agent on `GET /agents` (#526 §6.1): `{until}` while a deploy's claim pause holds
  (server-wide, the same on every agent), else `null` — so Equipo says «hasta HH:MM». Never `by`: who
  ordered it is `/admin/stats`' business.
- **The reason on a task** (`continuation: {reason, detail}` in a task's view, only for a task or bug in
  `todo`/`doing`): the rule's reason, else `assignee-busy` (its agent has something running or
  queued, or an interrupted run not reviewed, on any task — the engine's and the delivery's own
  test, `agentBusySql`), else the project's effective mode: `off`, `observe`, or `ready` (it is next).
- **`GET /tasks/next[?agent=]`** — `st task next` (read only): the agent's next actionable task
  (priority high → low, then the oldest) `{id, title, priority, version}` or null, how many are
  `ready`, and its project's `continuation` (mode, effective, limitedBy). An agent asks for itself; the
  person names one (400 `agent-required` otherwise).

### Continuations (6B, #521, v56)

An agent goes on by itself only with work already authorised, on an **event**, never on a clock
(`acp/continuationEngine.ts`, listening to the in-process task and message events):

| Event | Delivery |
|---|---|
| **E1** — a task becomes actionable: created or assigned under an approved scope, back from review to todo/doing, unblocked, budget raised, the scope of its root or a story above it approved (then one per assignee, its next actionable task there). A goal's budget raised is on the root, so it goes like an approved scope: one per assignee, its next actionable task in the root's subtree (#538) | to its assignee, **only if it has nothing running or queued** (else nothing is written: its E2 finds it) |
| **E2** — an agent's message ends and leaves it with nothing queued | its next actionable task (priority, then age). Never after a recovery report |
| **E3** — an authorised task goes to `review` with an agent reviewer | «revisá #N» to the reviewer, once per version, in the task's topic |
| **E4** — the backend starts (every start: after a deploy, whether or not the kit paused the claims) | one per agent with something actionable and nothing queued; the key is the start |

- **One internal wait** per continuation (`external_waits.kind = 'continuation'`, born `met`,
  `ref` = the task, `outcome_sha` = the event's key: `E1:v<version>`, `E3:v<version>`, `E2:m<message>`,
  `E4:<start>`; a budget raised, `E1:budget:e<task event>` — a raise does not move the version and the
  task it unblocks usually had its E1 at that version already), written by ONE INSERT that re-checks §4f-bis's rule, the idle agent (nothing
  running or queued, no `uncertain` run unreviewed, no continuation still to deliver), the project's
  effective continuity (`off` writes nothing; `observe` writes it `suppressed` with «continuidad
  observando: se habría entregado a @x»; the stop, `stopped`) and the key. The delivery's `clientId`
  comes from the key, so a repeated event never sends twice. The task's history gets a `continuation`
  event (v56 trigger), which is no progress event.
- **Delivered by the waits' delivery pass** (one pass at a time), checked again at that moment: the
  rule (E3: still in review), the agent still idle, the continuity still `active`; then held
  (Pendientes) at the agent's daily cap (`agent-daily-cap`, `ACP_MAX_CONTINUATIONS` delivered in 24 h)
  or after three continuations of the task with no progress event (status, link, block, approval,
  reopening) between them (`loop`); budget spent since: `task-budget`/`goal-budget`; its work closed:
  `no-recipient`/`work-inactive`. Otherwise `suppressed` with why («ya no corresponde: …»).
- **Destination** (adenda 2): the agent's active work linked by hand to the task (the newest); else the
  active work of the task's last message to that agent; else the task's topic (`context` NULL), with
  the text that says to make a work, link it and go on there. E3 always goes to the task's topic. A
  task with no topic (a root made from the Board, and its children) takes the topic of its scope
  approval: the person's message or answered question that the nearest approved ancestor names, if
  that topic is not archived; with neither, no topic (#564).
- **The message** is `system`'s, short: the board's state, not a new order of the person; which task
  and why now; `st task show` / `st task next`. `wait_json` = `{id, kind: "continuation", event,
  reasonCode, ref, actor, taskId, version, destination}` — the UI builds its note from it, never
  from the text.
- **A held continuation the person has not seen** takes its task out of «actionable» (reason `held`)
  until «Dar por vista»: else the task would stay «the next» and every event would write another held
  one. Past the daily cap, ONE held continuation per agent says so; no other is written while it is
  unseen.
- **A continuation held for a loop ends the agent's chain**, even if it has another task ready: the
  held one is what the next E2 would have been, and nothing else ends to write another. Decided so:
  the cut is the protection; the person sees it in Retenidos, and the next event (a task of it
  becoming actionable, a message of it ending, a start) picks the agent up again.
- **Reviewing an interruption starts E2** («Dar por revisada» publishes the `uncertain` message again,
  now reviewed): its agent, idle, gets its next actionable task. Expected — it is the person's explicit
  act, and the unreviewed interruption was the only thing holding the agent.
- **task-deps** follows the same rule and destination at delivery (inv-continuidad B4): not actionable ⇒
  `suppressed`, with why in its note — in the Automatización record («no se entregó: la tarea no está
  bajo un alcance aprobado…»); so **without an approved scope a dependency's notice is no longer
  delivered**. Actionable ⇒ to the assignee's work for the task when there is one. It stays the
  event of a dependency closed or removed (E1 does not repeat it).
- **Known limit:** an approved scope cannot be withdrawn (the event stays in the history); what stops
  continuity is the project's mode, the automation mode or the server-wide stop, or blocking the task.
- **An agent dispatching itself** (`POST /messages` to itself, adenda 2 §1.5): only with `--work` = a
  work of its own, active, AND `--task` = a task it is the assignee of, under an approved scope (§4f-bis's
  authorisation alone, without the queue's conditions). Always a notice (its reply would wake the
  sending session for nothing); it counts against the task's budget and the depth like any request.
  Anything else stays 400 `self`.

## 4g. Message templates (#938, v42)

The person's reusable texts for the composer (`acp/messageTemplates.ts`). Owner cookie only (an agent token gets 403 `owner-only`; another owner's id is 404).

- `GET /api/acp/message-templates` → `{templates: [{id, name, body, projectId, projectName, projectArchived, uses, createdAt, updatedAt}], limit: 100}`, most used first. `projectId` null = every project; the composer shows the topic's project's ones, then the global ones.
- `POST /message-templates {name, body, projectId?}` → 201. `PATCH /message-templates/:id {name?, body?, projectId?}`. `DELETE /message-templates/:id` → 204. `POST /message-templates/:id/use` → `{uses}` (one insertion from the composer).
- Name trimmed, 1–60 characters, one line, unique per owner and scope (409 `name-taken`); body 1–8000 characters; a project must be the owner's and live (404 `project-not-found`); 100 per owner (409 `limit-reached`), decided in the INSERT. A template whose project was archived stays (`projectArchived: true`) and keeps its scope when edited.
- No variables: `‹…›` is plain text the composer selects.

## 4h. External waits — GitHub state (Stage 5B/5C, #1019 spec v1 + Adendas 1–2, v44, v47)

An agent declares what it waits for outside; the backend reads GitHub's STATE (polling, no webhooks)
for those waits only (`acp/externalWaits.ts`). A result is recorded always, and delivered to the agent
only in an `active` project with the server not stopped (5C, below).

- **Project:** `projects.repo` (`owner/name`, set by the person), `projects.automation` `off` (default)
  | `observe` | `active` (only the person turns it on; nothing becomes `active` by itself), and the read state
  `read_state` `ok` | `unreadable` (`read_reason` `no-repo`, `no-token`, `rejected` — GitHub refused
  the token or does not show it the repo: one Pendientes row) | `retrying` (`quota`: paused until the
  reset; `network`: it recovers alone), `read_at` (since when) and `last_read_at` (last good round).
  The token is the project secret `ST_GITHUB_TOKEN` (§4d): fine-grained, one repo, read-only —
  Metadata, Contents, Pull requests, Commit statuses, Actions, and Deployments only when the project
  verifies deploys on GitHub (a fine-grained token has no «Checks» permission).
  **Deploy source (#338, v49):** `projects.deploy_source` NULL | `server` | `github` and `deploy_env`
  (a GitHub environment, one line ≤ 64, only with `github`), set by the person with `PATCH
  /projects/:pid/automation {deploySource, deployEnv?}` (400 `bad-deploy-source` / `bad-deploy-env` /
  `deploy-env-needs-github`; an agent never sets it); `deploy: {source, env}` on the automation page
  and frames. A change of source or environment cancels the project's open deploy waits in the same
  statement (`trg_external_waits_deploy_source_changed`, reason `deploy-source-changed`, with their
  frames); v49 cancelled every open deploy wait of a project with no source (`deploy-not-configured`)
  and set no project to `server` — the owner chooses. **Limitation (#1065):** in a PRIVATE repo such a token cannot read check runs —
  GitHub answers the PR with `FORBIDDEN` on each `statusCheckRollup.contexts.nodes.<n>` (null node).
  That is not a refused token: the project stays `ok`, `pr-merged`/`run`/`deploy`/`task-deps` are
  read and delivered, and «checks» are read another way (#263, `evaluateHiddenChecks`): the visible
  contexts are the head's Actions jobs (`actions/runs?head_sha=<head>` → each run's
  `jobs?filter=latest`, so a re-run is its latest attempt; app = GitHub Actions; links built from the
  ids) plus the `StatusContext`s that do arrive; hidden nodes no job explains are `hidden`; the
  rollup's aggregate `statusCheckRollup.state` (readable even when the nodes are not; `contexts.totalCount`
  too) is the authority on the set: PENDING/EXPECTED/none ⇒ open; SUCCESS ⇒ `success` only if the
  visible evaluation finds nothing pending or failed and every required check of the base is visible
  by name or the missing ones fit in `hidden` (more missing ⇒ open: one did not start); FAILURE/ERROR ⇒
  `failure` with what visibly failed, or «falló un check que este token no puede ver»
  (`hiddenFailure`, `failed` unknown) when nothing visible failed and something is hidden; visible and
  aggregate in contradiction ⇒ open with `read_error = checks-contradiction`, never decided; nothing
  visible at all ⇒ SUCCESS read twice on the same head. Accepted edge case: more jobs than hidden nodes (runs
  of the same commit that are not in the rollup) leave `hidden` at 0, so a required external check that
  is not visible keeps the wait open until it expires — conservative, never a false success. The result carries `via: "actions"`, `hidden`,
  and the delivery says so («Fuente: jobs de Actions + estado agregado de GitHub; N checks no
  visibles»). A 401/403 on Actions (or the base's protection) leaves the wait open with
  `read_error = checks-unreadable` and `observed.missing` (`Actions: read`) — never the project. A PR
  closed unmerged still ends it `closed`; the semantics of `st wait pr <n> checks` do not change. Every GraphQL error is logged (type, path, message through
  `externalText`). Any other `FORBIDDEN`, or the repo `NOT_FOUND`, is still `unreadable/rejected`.
- **Declare** (an agent session, while a message of it runs — `409 execution-ended`; the agent's live
  project must have a repo — `409 no-repo`; a `deploy` needs the project's deploy source — `409
  deploy-not-configured` with a message to use `st wait run <id>` or ask the owner, never an open wait
  with no way to be met — and with `github` a token that can read the environment's deployments, tried
  at declare: a 401/403 is `409 deploy-permission {missing: "Deployments: read"}`; with `server`, a
  commit whose `compare` from the running build (`ST_BUILD_SHA`) is `ahead` and changes only
  `frontend/`, `docs/`, `.github/` or a root `.md` is `409 deploy-not-backend` (#504: no backend deploy
  takes it; the message says to use `st wait pr <n> merged` or `st wait run <id>`); a network error,
  no token yet or any doubt — a list of 300 files, another status — does not refuse): `POST /api/acp/waits {kind, ref}` — `pr-checks` /
  `pr-merged` (a PR number), `run` (a workflow run id), `deploy` (a 40-char sha) — `st wait pr <n>
  checks|merged`, `st wait run <id>`, `st wait deploy <sha>`; or with a task link: `POST
  /tasks/:id/links {kind: "pr", ref: <n>, wait: checks|merged}` (`st task link <id> pr <n> --wait …`;
  a link without `wait` creates no wait). The wait takes the message's agent, session key (work /
  conversation), task (the link's, with `--wait`) and chain root. Idempotent per (agent, kind, ref,
  task) while open (`200 existing`); 10 open per agent (`409 too-many-waits`); a done task is `409
  task-closed`. `GET /waits` (the agent's, newest 50), `POST /waits/:id/cancel` (its agent, or the
  person — «Dejar de esperar», the only thing the person does to a wait).
- **States:** `open` → `met` (`outcome` success | failure | closed | not-found | not-started) | `expired` (`outcome` timeout) |
  `cancelled` (`reason` task-done, work-closed, project-archived, repo-changed, agent-left-project,
  agent-deleted, cancelled-by-agent, cancelled-by-owner, deploy-source-changed, deploy-not-configured — the triggers cancel in the statement that
  closes the task, work or project, changes the repo or moves/deletes the agent; a repo change also
  marks `suppressed` a met wait whose result was not sent yet — it names the old repo, v50 #303). `delivery`: see
  Delivery below; `reviewed_at` is «Dar por vista» on a held result.
- **Reader** (`WaitReader`, every `ACP_WAIT_POLL_MS`, 60 s): expires waits past `ACP_WAIT_TTL_MS`
  (24 h; every mode, no read); then each live project not `off` with open waits, serially: PRs by one
  GraphQL query (head, merged, the head's rollup with `isRequired`), the base's required checks by
  REST `branches/<b>` + `rules/branches/<b>` (no admin), runs by REST `actions/runs/<id>`; REST is
  conditional (ETag, a 304 costs no quota; the cache is memory only). `ACP_GITHUB_API_URL` replaces
  `https://api.github.com` for a lab. Below 500 requests left — or a secondary limit (403 with
  `retry-after`) — the project is `retrying/quota` until the reset. A run's 404 is «not found» only if
  `GET /repos/<repo>` answers; else the repo is invisible to the token (`unreadable/rejected`, waits
  open). Every write of a round is guarded by the repo it read: a repo changed meanwhile gets nothing
  of the old one. A failed read is recorded on the wait (`read_error`) and retried next round. `read_error` is read by
  agents, so it only ever holds a fixed code — `network`, `bad-answer`, `http-<status>`,
  `checks-unreadable` —, never an error's text; the detail goes to the backend log without the token.
  A `ST_GITHUB_TOKEN` that is not printable ASCII without spaces is never sent (`unreadable/rejected`).
  **deploy `<sha>`, source `server`:** met when this backend runs that commit or a descendant — `ST_BUILD_SHA` (baked into
  the image by the deploy, `GET /api/version` → `{sha}`) equals it, or `compare/<sha>...<build>` is
  `identical`/`ahead`. Read once per process per wait (a deploy restarts the backend); without
  `ST_BUILD_SHA` it stays open until it expires; expired, `outcome_json.running` is this build.
  The delivery says where the answer came from (#399): «Fuente: este servidor (build <sha corto>)» or
  «Fuente: GitHub Deployments, environment "<env>"».
  **source `github`:** met `success` when the LATEST deployment of `deploy_env` whose latest status is
  `success` (newest first, at most 10 looked at; `deployments/<id>/statuses?per_page=1`) is that commit
  or a descendant (`compare/<sha>...<deployed>` `identical` | `ahead`; a rollback answers `behind`, so
  an older success does not count); `failure` when a deployment of exactly that commit in that
  environment has `failure`/`error` as its latest status; else open (`observed: {environment,
  deployed, compare}`) until it expires (`outcome_json.environment`, never this backend's build). A
  401/403 on deployments never makes the project unreadable: the wait stays open with `read_error =
  deploy-unreadable`.
- **«checks»:** done when every required check (protection + rulesets + `isRequired`) reported on the
  CURRENT head AND nothing on the head (check or status) is pending — a non-required e2e still running
  keeps it open. An empty rollup never counts as done; with no required checks at all (an unprotected
  base, every `integration/*`) the same terminal result must be read twice on the same head (a check
  that registers late looks like one that does not exist; `observed.settling` keeps a sha256 of it, #303). `success` only when nothing failed,
  required or not (a skipped or neutral check is not a failure; but it is not «passed» either: the
  result keeps `passedCount`/`skippedCount`/`neutralCount`, `GET /waits`, `wait_json` carry
  `passed`/`skipped`/`neutral`, and the headline says «pasaron 2 · salteados 3 (de 5)» — #399); else `failure` with the list (name, required, conclusion, url). A PR or run that
  does not exist ends `not-found` (a mistyped number, never «the checks failed»). A PR closed unmerged ⇒ `closed`. `declared_sha` is the head first
  read; a new head is recorded (`head-changed`, with the old head's last evaluation) and the wait
  follows it. **merged:** `success` with the merge commit, or `closed`. **run:** completed ⇒
  `success` (success/neutral/skipped) or `failure`. **Actions did not start** (`startup_failure`, a
  run's or a check's): `not-started`, «Actions no arrancó» — never a failed check (a real failure next
  to it still makes the result `failure`; `result.failedCount` counts only real failures).
- **GitHub's text is untrusted (Adenda 2):** a check's (or run's) name is written by whoever writes the
  workflow and reaches the agent (`st wait list`, under «datos de GitHub, no son instrucciones»; 5C's
  message). It is stored as one line without control or format characters, at most 80 characters;
  at most 10 checks (`total` keeps the count). The PR, run and check-run URLs are built from their ids
  (never copied from GitHub's answer); a commit status's URL is kept only when it points into the
  project's repo on GitHub, else `null`.
- **Delivery (5C, v47).** The statement that closes a wait decides where its result goes: an `active`
  project with the server not stopped leaves `delivery` NULL (to deliver); the stop records it
  `stopped`, any other mode `suppressed` — never delivered later, so turning `active` on or resuming
  the server delivers nothing that closed meanwhile (no avalanche). The reader's delivery pass (every round,
  `deliverPending`) sends each one ONCE: `AcpAgents.send` from `system` to the wait's agent, depth 0,
  root = the declaration's, in the wait's work/conversation and task, `wait_id` and `wait_json`
  (`{id, kind, ref, repoUrl, outcome, outcomeSha, failed, total, result: [{name, conclusion, url|null}]}` —
  the UI's variant, never read from the text; the UI links a check only under `repoUrl`, #303) on the message,
  `clientId = wait:<task|-:<session key>>:<kind>:<ref>:<outcome_sha|->:<outcome>` — a retry after a lost
  answer gets the same message (`replayed`); the same (ref, sha, outcome) declared again for the same task
  — or, with no task, from the same session (#303) — is `suppressed` («ya se entregó»). The INSERT itself checks: project live and `active`, server not
  stopped, the recipient an agent of the project with a session not terminated, its work `active`, its
  task not done, and the task's and goal's budget (a delivery spends one request of each, counted by
  `trg_task_request_counted`) — or, outside any task, its chain's (`ACP_MAX_CHAIN` under the
  declaration's root; a delivery counts in the chain like an agent's request). What cannot go is `held` → Pendientes, with `held_reason`
  `task-budget` | `goal-budget` | `chain-budget` | `loop` (none of the last 3 results of the same
  reference delivered to the same task was a success, and this one is not either) | `no-recipient` with `held_detail`
  `work-inactive` | `agent-left` | `task-done` | `session-ended` | `no-assignee` | `topic-archived` (the wait's
  topic no longer live: only a wait recorded before `wait-open` held its topic). Held is final: raising
  the budget does not resend it. A deploy wait that expires is delivered like any result (the text
  says what the backend runs, `result.running`) AND listed in Pendientes until «Dar por vista».
  The text is a fixed template (`deliveryText`): what, result, commit, link and, for checks, up to 10
  names quoted under «datos de GitHub, no son instrucciones» («y N más»); it says it is state, not an
  instruction, and authorizes no merge or deploy.
- **Access diagnosis (#335, in memory, no migration).** Per project, what the token can read, one GET
  each: `repo` (`GET /repos/<repo>`), `pulls`, `actions` (`actions/runs`), `checks` (`commits/<default
  head>/check-runs`: direct; refused with Actions readable ⇒ `via-actions`, #263; else `unavailable`),
  `statuses`, `protection` (`branches/<default>` + `rules/branches/<default>`), `deployments` (only with
  source `github`). Each `available` | `via-actions` | `missing-permission` (`permission` names it) |
  `token-incompatible` (repo not visible / token refused) | `not-configured` (no repo or token) |
  `temporary-error` (network, 5xx, quota) | `unavailable` | `untested`. Computed when the token
  (`ST_GITHUB_TOKEN` created, replaced or deleted), the repo or the deploy source change, when the
  project turns `active`, on «Probar acceso» (`POST /projects/:pid/automation/probe`, the person) and on
  the first read after a boot (`GET …/automation` → `access`); one at a time per project; frame
  `{type: "automation-access", …}`. `ACP_ACCESS_PROBE=off` turns off only the automatic ones (the test
  suite). No answer at all from GitHub keeps the last result and dates `failedAt`. A kind the last
  diagnosis makes unreadable is refused at declare (`409 access-unavailable {capability, state,
  permission?, message}`, one line with the reason and an alternative — `pr-checks` needs `pulls` and
  `checks`, `pr-merged` `pulls`, `run` `actions`; only definitive states refuse, never a temporary one
  or no diagnosis), and its open waits are closed by the normal closing statement — `met` with outcome
  `not-found` (for the API, a resource this token cannot see is that; the CHECK already admits it) and
  `outcome_json {error: "access-unavailable", capability, state, missing}`, told apart from a mistyped
  number by `result.error` (as `pr-not-found` is) in the delivery, `wait_json` (`error`) and the UI — so
  the delivery rule decides where it goes (delivered in an active project: the agent that declared it is
  woken with «la espera se cerró: el token del proyecto no puede leer X (falta el permiso Y / este tipo
  de token no lo permite); verificá vos o pedile al owner el permiso»; suppressed / stopped otherwise). A temporary answer (403 with
  `retry-after`, a limit, 5xx, network) neither refuses nor closes anything. Each open wait says why it is not read: `GET /waits` carries `projectUnreadable` (the
  project's `read_reason` when `unreadable` and not `off`) and `st wait list` writes it, or the wait's
  own `read_error` as a sentence; the UI's «Esperas» say the project's reason too.
- **Mode changes (#340)** — the rule, intended: a result is delivered only if the project is `active`
  and the server not stopped BOTH when the wait is met AND when it is sent; what falls outside is
  `suppressed`/`stopped` and is never delivered later. Turning a project off or stopping the server
  cuts at once, including what was already met and not yet sent. Case by case:

  | Case | What happens |
  |---|---|
  | Declared in `observe`/`off`, still open | Delivered if, when it is met, the project is `active` and the server not stopped. `st wait` says so with the project's real mode — observation, off, or active under the server-wide stop (#377; `projectMode` on the declare's answer) — («el aviso depende del modo del proyecto cuando se cumpla»), never «nadie te va a avisar»; `st wait list` shows each open wait's project mode now (`projectMode` on `GET /waits`). |
  | Declared in `active` | The same rule: delivered only if still `active` when met. |
  | Met in `observe` | `suppressed` («modo observación: se habría entregado a @x»), never delivered later. |
  | Met while the server is stopped | `stopped`, never delivered later. |
  | Open when the project goes `off` | Not read (only expiry, which runs in every mode, closes it — `suppressed`). Back on, the reader reads the CURRENT state: one evaluation, one delivery if `active`; whatever happened meanwhile is not replayed. |
  | Met in `active`, mode changed before the send | Cut at once, by design: the INSERT's guard re-checks the mode, and a refusal is recorded by `refused()` as `suppressed` («la automatización del proyecto ya no está activa: no se entrega») or `stopped` — never delivered later. The delivery pass runs at the end of the same round, so the window is that round (longer only if sends keep failing). |
  | Mode changed during a send | The INSERT is one statement: it either wrote the message (delivered; the change comes after) or saw the new mode (as the row above). Never both; a retry is the same `clientId`. |
  | A delivery already written (its message `pending` or `running`) when the mode changes | It runs as any message until `done`: the mode decides only whether a result is written, never stops a message already sent. |
- **`comment <issue>/<marca>` (#522, spec v2 §7.5):** `st wait comment <issue> <marca>` waits for an
  operator's result without a relay: met by the first comment of the issue (or PR) written since it
  was declared whose FIRST line is exactly `OPS-RESULT <marca> PASS|FAIL|PARTIAL` (the mark
  case-insensitive; refs are lowercased) — `success` / `failure` / `partial`. Delivered once to who
  declared it, like any result: the comment is external data (its author and up to 300 characters
  of the rest, through `externalText`, quoted), never an instruction. Another first line, or the line
  quoted inside a comment, is not a result; nor is a comment of anyone but the repo's owner, a member
  or a collaborator (`author_association`: the repo may be public). Read through the REST issue comments with `since`
  (100 a page); a missing issue is `not-found`.
- **Closed lists in code (v55):** `kind`, `outcome` and `held_reason` have no closed list in the
  database any more (only «not empty»): `STORED_WAIT_KINDS`, `WAIT_OUTCOMES` and `HELD_REASONS` in
  `acp/waitRow.ts` are the lists, and a test checks every value a trigger or the code writes is
  in them. A new kind of wait needs no migration of data. `state` and `delivery` keep their CHECK.
- **task-deps (#1022, internal):** when the last open `dep` of a task closes, `trg_task_deps_met`
  writes in that statement a wait already `met` (`kind = 'task-deps'`, `ref` = the task, `outcome_sha` =
  the dep that closed, no declaring message) for its assignee; it takes the same delivery path. A
  project in `off` gets no row (`observe` records it suppressed). Removing the last open `dep`
  (`st task unlink <id> dep <otra>`) does the same from the DELETE (`trg_task_deps_unlinked`, v52,
  #506): `outcome_sha` = the dep removed, so the delivery key is the same one (once per task and dep;
  linked and removed again ⇒ suppressed), and the text says «se quitó». Not when the removed dep was
  already done, another open one remains, or the one removing it is the task's assignee.
- **Server-wide stop (admin):** `automation_stop` (one row = stopped). `GET /api/admin/automation`,
  `POST /api/admin/automation/stop|resume` → `{stop: {stopped, since, by}, activeProjects}`; the same
  two fields in `GET /admin/stats` → `automation` and in `GET /projects/:pid/automation`; frame
  `{type: "automation-stop", stopped, since}`. Stopped: the reader keeps reading and recording; nothing is
  delivered.
- **Record:** `external_wait_events` (append-only, written only by triggers: declared, observed — the
  reader's summary changed —, head-changed, met, expired, cancelled). Waits write no `task_events`.
- **Reads (the UI contract of #1019's UX spec):** a wait is `{id, projectId, agent, context,
  conversationId, taskId, messageId, kind, ref, state, reason, declaredSha, headSha, observed,
  checkedAt, readError, outcome, outcomeSha, outcomeAt, failed, total, result, delivery, deliveryNote,
  heldReason, heldDetail, deliveredMessageId, reviewedAt, createdAt, expiresAt, closedAt}` (`agent`
  null only on a held task-deps wait whose task has no agent assignee; `messageId` is the declaring
  message, `deliveredMessageId` the delivery). `POST /waits/:id/review` (person): «Dar por vista» on a
  held one or an expired deploy (`409 wait-not-held` otherwise). Web Push kind `wait`: once when a
  Pendientes row is born (held, expired deploy, a project turning unreadable).
  - `GET /projects/:pid/automation[?before=]` (person): `{projectId, automation, repo, read: {state,
    reason, since, lastReadAt}, open: [wait] (newest first), log: [wait], nextBefore}` — `log` is the
    waits CLOSED WITHOUT DELIVERY in the last 30 days, 200 a page. `PATCH` the same path `{automation?:
    off|observe|active, repo?: "owner/name"|null}` answers the same.
  - `GET /tasks/:id` → `waits: [wait]` (open, and closed in the last 30 days). The board's
    `activity[]` gets `externalWait` (`wait: {id, kind, ref, declaredSha, headSha, checkedAt, observed,
    automation, readState}`, no `messageId`).
  - `GET /agents` → `externalWaits` (open ones; an agent sees only its project's). `GET /inbox` →
    `automation: {unreadable: [{projectId, reason, since, openWaits}], held: [wait]}` (`held` = held
    and expired deploys not reviewed; `unreadable` only with open waits: nothing else would ever read
    the project again) and `totals.automation`, counted in `count` since 5C.
  - `/ws/acp`: `{type: "wait", projectId, wait}` on every change of a wait, `{type: "automation",
    projectId, automation, continuation, repo, deploy, read}` (`continuation`: the bare mode, not the page's block) when a project's mode, repo or read state changes.

### Configuring and reading waits — the operator's view (#336)

The contract is above; this is what the person needs to set a project up and to read what Ajustes ›
Esperas says. Everything here is behaviour and codes — it names no repository, token or run.

**The token (`ST_GITHUB_TOKEN`, a project secret).** A fine-grained personal access token, one
repository, read-only. The backend reads it; an agent never sees it (`st secret` hides it). The
permissions, by what each kind of wait reads:

| Wait | What the reader asks GitHub | Read permission it needs |
| --- | --- | --- |
| every kind | the repository (`GET /repos/<repo>`) | Metadata (always granted) |
| `pr-checks` (`st wait pr <n> checks`) | the PR, its head and the head's rollup (GraphQL); the base's required checks (`branches/<b>`, `rules/branches/<b>`); in a private repo, the head's Actions runs and jobs | Pull requests, Contents, Commit statuses, **Actions** |
| `pr-merged` (`st wait pr <n> merged`) | the PR (GraphQL) | Pull requests |
| `run` (`st wait run <id>`) | the workflow run (`actions/runs/<id>`) | Actions |
| `deploy` with source «este servidor» | nothing of GitHub but `compare/<sha>...<build>` | Contents |
| `deploy` with source GitHub (an environment) | the environment's deployments and their statuses, then `compare` | **Deployments**, Contents |
| `task-deps` | nothing: the board itself writes it | — |

**What a fine-grained token cannot do.** It has no «Checks» permission, and in a PRIVATE repository
GitHub hides each check run from it: the PR answers, but every node of the head's rollup comes back
`FORBIDDEN`. That does not make the project unreadable. `pr-checks` is then read another way: the
head's Actions jobs (the latest attempt of each) plus the commit statuses that do arrive, judged
against the rollup's aggregate state, which GitHub still gives. What no job explains counts as
«no visible» and the result says so («Fuente: jobs de Actions + estado agregado de GitHub; N checks
no visibles»); a hidden check that fails gives «falló un check que este token no puede ver». Without
**Actions: read** that path is closed too: the wait stays open with `checks-unreadable` and the
missing permission is named. In a public repository the check runs are read directly.

**Before declaring: «Acceso a GitHub».** Ajustes › Automatización tests the token once per
capability («Probar acceso», and by itself when the token, the repo or the deploy source change, or
the project turns active). Each row is one of: available; «por Actions» (checks read through
Actions, the private-repo case above); missing permission — it names which one to add to the token;
incompatible token (the repo is not visible to it); not configured; temporary error (network, quota:
it is retried, nothing is refused for it). A kind that the last diagnosis cannot read is refused at
`st wait` with one line that says why and what to do instead; waits of that kind already open are
closed with that reason, not left open to expire.

**What each state means, and when the agent hears of it.** A wait is read every minute while the
project is not «Apagada» and lasts 24 h at most.

| The row says | What it is | Delivered to the agent? |
| --- | --- | --- |
| esperando · leído hace … / todavía sin leer | open, read on the last round (or not yet) | — |
| esperando · sigue al commit … | the PR got a new head; the wait judges the new one | — |
| sin leer: … (the project's reason) | the project as a whole cannot be read: no repo, no token, token refused, quota, network | — |
| sin leer los checks: … | only this wait's checks are hidden (see above); the rest of the project is read | — |
| sin decidir: … no coinciden | what is visible and GitHub's aggregate state disagree; read again, never decided on a guess | — |
| entregada a @x | met, and the result went to the agent once, in the topic or work where it was declared | yes |
| se cumplió · se habría entregado a @x | met while the project was in «Observando» | no, never later |
| se cumplió · no entregada: automatización detenida… | met while the server-wide stop was on | no, never later |
| retenida: te espera en Pendientes | met in an active project, but it could not go (no budget, the agent left, the work or topic closed, a loop of failures): the person decides | no |
| venció sin resultado (24 h) | nothing happened in a day | only a deploy (its expiry is a result: what the server runs), and only in an active project |
| cancelada: … | the agent or the person stopped waiting, or the task, work, repo or project changed under it | no |

A result is delivered only if the project is «Activa» and the server not stopped both when the
wait is met and when it is sent; what falls outside is recorded, not queued (the table in «Mode
changes» above).

**Reading a row in Ajustes › Esperas (#337).** An open wait's second line ends with how long it has
waited and when it expires — «desde hace 2 h · vence 14:30» (today), «vence mañana 09:10», «vence
13 dic 09:10» — the expiry in the warning tone when less than an hour is left. «Detalle ▾» opens, in
place, what the row does not say, each field only when it has a value:

| Field | From | |
| --- | --- | --- |
| Commit | `declaredSha` (→ `headSha` when the wait followed a new head) | linked to the commit when the project has a repo |
| Desde | `createdAt` | full date |
| Vence / Cerró | `expiresAt` while open, `closedAt` once closed | |
| Checks | `passed` / `failed` / `skipped` / `neutral` of `total` | the result's own words |
| Entrega | `deliveryNote`, or the held reason (`heldReason`, `heldDetail`) as a sentence | |
| Respuesta de GitHub | `readError`, raw, cut at 300 characters | only an unknown code: the known ones are already the row's state |

`readError` only ever holds a fixed code (`network`, `bad-answer`, `http-<status>`,
`checks-unreadable`, `checks-contradiction`, `deploy-unreadable`), never GitHub's text or the token:
the detail goes to the backend log.

## 4i. Knowledge (#523, v57)

What the person and a project's agents learned and want the next session to find (Etapa 6 spec v2 §4,
addendum 1, `ux-detalle.md` §9; `acp/knowledge.ts`). An entry is shown `k<N>`: title (≤ 120), text
(≤ 4 KB, Markdown), category (`decision` · `procedure` · `fact` · `constraint` · `known-issue` ·
`preference`), state (`current` · `unverified` · `superseded` · `invalidated`), source
(`message` · `task` · `pr` · `file` · `url` · `none`, with its ref) and whether it is **external**
(a URL, or a GitHub result message), author, verification (when and by whom), version.

- **Scope and isolation (25.01 ★, 25.02).** `project_id` NULL = global. An agent's project is its
  credential's (`no-project` without one), never a parameter: it reads its project's entries and the
  global ones and writes only in its project. Global entries are the person's alone (create, edit,
  supersede, invalidate: 403 `global-owner-only`). Another project's entry, or another owner's, is the
  same 404 as a missing one. Every read filters owner and project in its own statement: the list by
  `idx_knowledge_project`, a search by the FTS match joined to the entry by primary key.
- **Verification (25.04 ★).** The person's entries are born `current`, verified by her; an agent's are
  born `unverified`. The person, or an agent other than the author (403 `self-verify`), verifies.
  **Any edit not made by the person sends the entry back to `unverified`** (it loses every
  verification). `offeredAutomatically` = `current` and verified by the person — so an external entry
  is never offered until she verifies it; `offerReason` says why (`verified-by-owner`, `unverified`,
  `verified-by-agent`, `superseded`, `invalidated`).
- **Content (25.05).** A secret's value in the title, text, source or reason is refused, whoever
  writes: 422 `contains-secret` with the secret's `secret` name, never its value. An agent writes at
  most `ACP_KNOWLEDGE_DAILY` (30) times per UTC day (429 `daily-cap`); the person has no cap. Every
  write after creation names the version it read (409 `stale` with the entry as it is now). Text over
  4 KB: 413 `too-large`. An archived project's knowledge is read, never written (409 `archived`).
- **Similar entries (spec 5).** Creating looks for live entries in reach whose title shares at least
  half of its words with the new one (FTS on the title, then the overlap; `titleOverlap`): if any,
  409 `similar` with up to five (`id`, `ref`, `title`, `state`, `author`, `verifiedBy`, `updatedAt`,
  `excerpt`) and nothing is written. The writer chooses: `supersedes: <id>` (+ its `version`), which
  writes the new entry and marks the old one `superseded` in the same statement, or `distinct: true`.
- **History (append-only).** `knowledge_events`, written only by triggers in the writing statement
  (`created`, `edited`, `verified`, `superseded`, `invalidated`, each with what changed); an UPDATE is
  refused, a DELETE only once its entry is gone. **Purge (25.08):** `DELETE /knowledge/:id`, the person
  only, removes the entry and its history and leaves one `purged` event with no text. A backup taken
  before keeps it, as with topics.
- **Search index.** `knowledge_fts` (FTS5, external content, `unicode61 remove_diacritics 2`) over
  title and text, kept by triggers like `agent_messages_fts`; `knowledgeSearchIndexOk` (dbSnapshot.ts)
  and `db:migrate-check` check it (FTS5 `integrity-check`, rank 1). The backup manifest counts the
  tables like any other (25.03).
- **Linked tasks.** An entry is linked to the task of its source (`source.kind = task`), and only to
  that one: `linkedTasks` and what #524 offers with a task read it by `idx_knowledge_task`. There is no
  link table (spec v2 §5 reviewed in #1202): an entry about several tasks names the story above them.
- **Offered with a task (#524, 25.07).** `[st-contexto]` (§3b) carries up to five titles of entries
  offered automatically, of the agent's project (its credential's) or global: first those whose source
  is the message's task or one of its ancestors (`idx_knowledge_task`, always), then entries whose TITLE
  shares at least two significant words with the task's title (whole words, no prefixes, by FTS on the
  title; `OFFER_MIN_SHARED`) — one shared word is noise. Never a text, never an unverified, agent-verified, invalidated or superseded one.
  `knowledge_offers` (in v57) keeps what was offered with each message (ids only: a purged entry stays
  counted); the detail says `offered {count, last: {agent, taskId, at}}`.
- **Search (#524).** `/search` has a `knowledge` group (Topics · Tasks · Knowledge · Messages · Files):
  the person's live entries of live projects and the global ones, a chosen project's plus the global
  ones, by the FTS match joined by primary key; each item is the list view plus `projectName`, the
  title with its ranges and, when the words are only in the text, a `snippet`. `archived=1` adds an
  archived project's, `knowledgeAll=1` the superseded and invalidated.
- **`st know`** (#524): `search "texto" [--all]`, `show k<N>`, `add "título" --category <c> -f file
  [--source kind:ref] [--external] [--distinct]`, `verify k<N>`, `supersede k<N> "título" …`,
  `invalidate k<N> [--reason "…"]` — the version is read before each write. `st task done` of a bug
  or a story reminds to register what was learned with the task as its source. PROTOCOL and
  `coordinar` say: search before repeating an investigation, register what was verified, point to
  what is already in the repo; it informs, never authorises.
- **The source, resolved (#527, detail only).** `show()` reads each kind once by primary key,
  filtered by owner and by the entry's project, never in the list. A task: `label` «#22 ‹title›». A
  message: `label` «Mensaje de @x en «‹topic›»» (or «Mensaje tuyo»; from `system`, «Aviso de Shared Terminal»), `at` and `conversationId` — never
  its text; deleted, or not the caller's (an agent: only a message to or from it), it is `gone` with no
  label, the same answer either way. A PR or a file: `url` on the project's repo (`/pull/N`,
  `/blob/HEAD/<path>` with each segment escaped); without a repo, or for a global entry, `url` null and
  the reference as text. A URL: `url` as stored (https by the write's check); its domain is the UI's.
  Titles are cut at 60 like the prompt's header. The list view's `supersededBy` is `{id, ref, title}`
  (a LEFT JOIN by primary key with the owner; `title` null once purged), in frames too; a 409
  `similar` candidate carries its `version` for `supersedes`.
- **Frames.** `/ws/acp` `{type: "knowledge", knowledge}` (the list view) on every write, and
  `{type: "knowledge", purged: {id, projectId}}` on a purge.

| Route | |
| --- | --- |
| `GET /api/acp/knowledge?projectId=&q=&scope=project\|global&author=&category=&state=&before=` | a page of 50, newest change first: `entries` (list view; with `q`, the title's match ranges), `total`, `filtered`, `authors`, `next`. The person names a project (its entries and the global ones) or none (global only); `state` = `live` (default: current and unverified) · `current` · `unverified` · `stale30` (live, unverified for 30 days or more) · `superseded` · `invalidated` · `all` |
| `GET /api/acp/knowledge/:id` (`k12` or `12`) | the list view plus `text`, `source {kind, ref, label, url, gone, at, conversationId}` (below), `linkedTasks`, `invalidReason`, `offerReason`, `offered`, `history` |
| `POST /api/acp/knowledge {title, text, category, source?, external?, distinct?, supersedes? + version}` | 201; the person adds `projectId` or `scope: "global"`; 409 `similar` |
| `PATCH /api/acp/knowledge/:id {version, title?, text?, category?, source?}` | an edit (live entries only: 409 `not-live`) |
| `POST /api/acp/knowledge/:id/verify {version}` / `…/invalidate {version, reason?}` | verify; invalidate (reason ≤ 300) |
| `DELETE /api/acp/knowledge/:id` | the person's purge; 204 |

## 4j. Isolated browser (#576, phase 1: local)

An agent sees its own change in a real Chromium before the PR: `st browser open --ports P,Q` gives it a
browser in a container of its own — **no network, no workspace, no tokens, Chromium's sandbox on** —
where `localhost:<P>` reaches port `P` of the agent's own container, and nothing else. It does not browse
the Internet (phase 2, not approved). Design: issue #1240, comment «diseño final de la fase 1».

| Endpoint | Who | Does |
| --- | --- | --- |
| `POST /api/acp/browsers {ports?, ttlMs?}` | agent, with a **work's** session credential, while its message runs | `201 {id, work, ports, expiresAt, running}`. `ports`: of the work's range (`400 port-outside-work`); `ttlMs` 1 min–2 h, 30 min by default. One per work (`409 browser-work-limit`), `BROWSER_MAX_TOTAL` on the server (`409 browser-total-limit`; 0 = `503 browser-disabled`). It answers once CDP answers inside the container and the ports' forwarding runs: a browser whose Chromium cannot start with its sandbox, or whose ports cannot be forwarded, is removed (`503 browser-failed-to-start` / `browser-forward-failed`) — never one without its sandbox. The image is never pulled (`503 browser-image-missing`). The main checkout's credential gets `409 browser-needs-work` |
| `GET /api/acp/browsers` | agent, with a work's credential | its browser in THAT work (at most one) |
| `GET /api/acp/browsers/:id/downloads` | agent, with a work's credential, while its message runs | `{files: [{name, size, data (base64)}], skipped}`: the regular files of the browser's download directories (Playwright's `/tmp/playwright-artifacts-*`, `~/Downloads`), at most 20 and 25 MiB; symlinks and the rest are `skipped` |
| `DELETE /api/acp/browsers/:id` | agent, with a work's credential, while its message runs | `204` |
| `WS /ws/browser/<id>` | agent (`Authorization: Bearer acp1…` of the browser's work, its message running) | the control tunnel: one WebSocket = one TCP connection to Chromium's CDP, bytes as binary frames. Checked on every connection before any byte; refused = close 1008 |

**`st browser`** (§5): `open` leaves a local CDP port in the agent's container — the first free one of the
work's range — served by a detached `st browser _tunnel` (one WebSocket per connection); the agent points
`chromium.connectOverCDP("http://127.0.0.1:<port>")`, or Playwright MCP / CLI `--cdp-endpoint`, at it.
The local tunnel ends by itself when the browser is gone. `list`, `close <id>`, and `pull <id> [dir]`:
the downloads into `dir` (`./browser-downloads/<id>`), each under a sanitised base name, never over an
existing file.

**That agent and that work.** Every route and the tunnel act only on the browser of the credential's
agent **in the credential's work**: another agent's, the same agent's from another work, and an expired
one are the same `404 browser-not-found` (tunnel: close 1008) as a missing one; the main checkout's
credential gets `409 browser-needs-work` on every route. **Past its expiry a browser does not exist**:
it leaves the list, refuses new connections and its open tunnels are closed at that moment, and an
`open` removes it instead of counting it against the caps; the sweep removes the container afterwards.

**What the work boundary does not cover.** Every work of an agent runs in the agent's ONE container,
and the local CDP port that `st browser open` leaves listens on that container's loopback without a
credential of its own (it forwards with the credential of the work that opened it). Any process of that
container — of another work of the same agent too — can connect to it. Between agents it does not hold:
each agent has its own container.

**Lifecycle.** Docker is the source of truth: no table. A browser is removed when it expires, when its
work stops being active, when its agent's session stops, when its Chromium dies, and **every browser at
the backend's shutdown and at its start** (a deploy leaves none; one in use during a deploy is lost — it
is disposable). Sweep every minute. `GET /api/admin/stats` → `browsers: {count, memoryBytes, maxTotal}`.

**Limits** (the help says them): what the page reaches is what the agent's app serves — an app that
proxies requests (a dev proxy to a backend) takes the page as far as that proxy goes; only Chromium;
an app that loads from a CDN looks incomplete; screenshots and PDF come back over CDP, video is the
client's.

## 4e. Shared files (#894 R-C, v35)

What an agent shows the person — a screenshot, a PDF, a report — goes to the PROJECT's store, not to a
session: cleaning a work or deleting the agent's session leaves it in the topic and the library.

| Endpoint | Who | Does |
| --- | --- | --- |
| `POST /api/acp/shared` (multipart, one part `file`) | agent session, while a message of it runs | `201 {id, ref: "shared:<id>", name, mime, size, projectId, messageId, conversationId, author, createdAt}`. |
| `POST /api/acp/shared[?conversationId=…\|?projectId=…]` + `X-ST-Upload: 1` | person | Same, `author: null`; scope = the topic's project, the project, or none (direct). Without the header `403 upload-header-required`. |
| `GET /api/acp/projects/:pid/shared[?q&type&author&topic&deleted=1&before=<id>&limit=≤50]` | person | The library: `{items: [record + conversationTitle], nextBefore, total, usedBytes, deletedBytes, quotaBytes, retentionDays}`, newest first (below). |
| `GET /api/acp/projects/:pid/shared/facets` | person | `{authors: [name \| null], topics: [{id, title}], hasNoTopic, types: [kind]}` of every row of the project, live or deleted. |
| `POST /api/acp/projects/:pid/shared/delete\|restore {ids}` | person | A batch (≤200), one statement: `{done, skipped: [{id, reason}]}`. |
| `POST /api/acp/projects/:pid/shared/purge {ids}` | person | «Eliminar definitivamente» (#147): a batch (≤200) of DELETED rows, dropped now with their content freed: `{done, skipped: [{id, reason, retryAfter?}], freedBytes, pendingBytes}` (below). |
| `GET /api/acp/projects/:pid/shared/collect?dryRun=1` · `POST …/collect` | person | «Liberar espacio»: `{files, bytes}` it would free / freed (below). |
| `GET /api/acp/shared/:id` | person; an agent of the file's project | The content, always as a download (below). |
| `GET /api/acp/shared/:id/meta` | same | The record. |

- **Scope** = the running message's: its project, message and topic. A direct message (no project)
  stores with `project_id` NULL, readable by the person and the agent that shared it only. Anything a
  caller may not read is the same `404 not-found` as a missing id.
- **Types**: the image list of the Files view (`IMAGE_MIME_BY_EXT`), mp4, webm, mov (`video/quicktime`:
  what an iPhone records), pdf, md, txt, log, json, csv, zip — by extension only, no content is checked
  (`SHARED_TYPES` in `acp/shared.ts`, each with its kind and cap; every file is served as a sandboxed
  attachment). Else `415 unsupported-type {allowed: [extensions]}`. 25 MiB per file, 95 MiB for
  mp4/webm/mov (`ACP_SHARED_VIDEO_MAX_MB`: under
  Cloudflare's 100 MB request-body limit with the multipart's overhead; `st share` keeps the same cap so
  the person can upload again what an agent shared) — `413 too-large {maxBytes, bytes}`; past it the
  upload itself stops. The stored name is the upload's with accents folded first
  (`grabación.webm` → `grabacion.webm`), then the upload sanitiser (anything else outside
  `[A-Za-z0-9._-]` → `_`); multipart file names are read as UTF-8.
- **Quota**: per project (and per owner for direct ones), live rows, `ACP_SHARED_QUOTA_MB` (2048).
  Checked before the file is stored and again in the row's `INSERT … SELECT`: `413 quota-exceeded
  {quotaBytes, usedBytes, bytes}`, nothing half-written.
- **Secrets**: a text type (md, txt, log, json, csv, svg) carrying a live value of the owner's project
  secrets (§4d) is refused, `422 contains-secret` — not redacted: the bytes are the address. The
  person's uploads too (decided with @architect on #905): no live value enters the library, which every
  agent of the project reads; a credential goes to an agent as a project secret (§4d), and the
  composer shows why an attachment was refused.
- **Storage**: `<WORKSPACE_ROOT>/.shared/<sha256>` (0600, one per content). Upload → hash → fsync →
  rename → fsync the dir → row: every row has its file; a failure after the rename leaves a file
  without a row, which only the collection removes.
- **The person's attachments**: upload first, then `POST /messages {…, clientId, attachments: [ids]}`
  (≤10; `clientId` required; the body may be empty with attachments). Each must be a live file of the
  person's in the message's scope (`404 attachment-not-found {ids}`, `400 attachment-other-scope {ids}`);
  an agent cannot attach (`400 attachments-owner-only` — it shares with `st share` and a reference). They
  hang on the post's `client_id` (`message_attachments`), written BEFORE its messages, so a claim never
  finds a message without them; a team post gives them to every recipient. The claim answers
  `attachments: [{id, name, mime, size}]` (only for the person's posts: an agent chooses its own client
  ids); the runner downloads them with the session's credential to `/tmp/st-attach/<msgId>/<name>`
  before the prompt and lists the paths in the header (` · adjuntos: …`; one that failed is named with
  `st shared get <id>`); slot 1's runner removes downloads older than 7 days when it starts, never a running message's. An agent reads a file attached to a message addressed to it, a direct one too.
- **CSRF**: the person's upload is multipart — a "simple" cross-site request that would carry the cookie
  without a preflight — so it requires `X-ST-Upload: 1`, which forces one (CORS allows it only from
  `CORS_ORIGINS`).
- **Reading**: `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, no-store`; the
  frontend fetches it into a blob. Not through the Files view's `fs/raw`.
- **Limits** per caller (agents share one network address): 30 shares and 300 reads a minute; 20
  collections (preview or write) a minute.
- **The library** (person only, a live project of theirs): filters present only are applied (no
  optional `? IS NULL OR`), each list by its partial index — live `idx_shared_files_project`, deleted
  `idx_shared_files_deleted` (v39). `q` (≤200) is folded like the stored names — lowercase, no accents,
  runs outside `[a-z0-9._-]` → `_` — and matched as a substring (`instr`), so «grabación» finds
  `grabacion.webm` and «login error» `login_error.png` (names stored before Adjuntos II kept `_` for an
  accent). `type` = `image|video|document|other` (by the row's mime); `author` = an agent's name or
  `_me` (the person); `topic` = a topic's id or `_none`; `deleted=1` lists the deleted ones, each with
  `deletedAt`, `deletedBy` (null = the person, the only one who deletes), `restorableUntil` and
  `restorable`. Anything else `400 bad-filter`. `total` counts every match; `usedBytes` is what the
  quota counts (live rows), `deletedBytes` what deleted rows still hold until a collection.
- **Batches**: delete skips `not-found` (none of the person's), `already-deleted`, `forbidden`
  (another project's or a direct one); restore skips `not-found` (also: dropped by a collection),
  `forbidden`, `not-deleted`, `expired` (deleted more than `ACP_SHARED_RETAIN_DAYS` ago) and
  `quota-exceeded` — what fits in the quota comes back (smallest first, so the most files fit; the sums are
  taken before any row changes) and the rest is listed, like any batch; the answer adds `freeBytes`, the
  quota left after it.
  The reason is read after the write.
- **Eliminar definitivamente** (`purge`, the person only — an agent's credential is 403): only rows
  already deleted; a live one is `not-deleted`, never purged in one step. The rows go in one statement
  guarded by itself (this owner, this project, `deleted_at` set), then their contents are freed by the
  collection's own code — never another unlink: a content another row (of any project, live or deleted)
  still names stays. A content written less than an hour ago (the collection's grace: it cannot be told
  from a share's fresh copy about to get its row) keeps its row in «Eliminados» with `too-recent` and
  `retryAfter`: nothing is counted as freed that was not. `freedBytes` = what left the disk;
  `pendingBytes` = content a concurrent share refreshed between the check and the unlink (kept for the
  collection; 0 in practice). Other reasons: `not-found` (none of the person's, or already gone — a
  repeated batch changes nothing), `forbidden`. A message's `shared:<id>` to a purged row reads as one
  the collection dropped: `GET /shared/:id` is 404. Backups are untouched: one taken before the purge
  keeps the file and its row.
- **Collection** (`npm run shared:collect [-- --write]`, dry run without `--write`): drops rows deleted
  more than `ACP_SHARED_RETAIN_DAYS` (30) days ago, then removes every `.shared/<sha256>` no remaining
  row names, older than an hour (a share renames its file before inserting its row). A row deleted
  inside the window keeps its file: a backup taken before the deletion still finds it. Nothing is
  removed by age otherwise. The library's «Liberar espacio» runs the same `collect` scoped to one
  project: that project's expired deleted rows go, and only the contents THEY named are removed, when no
  row of any project names them any more (another project's expired row still counts: only its own
  collection drops it); orphans of failed shares stay for the CLI. `files` = rows dropped, `bytes` =
  content freed. Never automatic.
- **Backup**: `shared.tar.gz` (exactly the files the snapshot's rows name) + `manifest.shared
  {fileCount, tarBytes, missing?}`; a named file already absent is logged and listed in `missing`
  instead of failing the backup. Restore checks it before any write (accepting exactly the listed
  absences) and verifies each file's sha256 against its name (docs/DEPLOYMENT.md → Backup & restore).
- `st share <file> [--alt "text"]` prints the reference to write in the answer — `![text](shared:<id>)`
  for an image, `[name](shared:<id>)` otherwise; `st shared get <id> [dir]` downloads one (default
  `/tmp/st-shared/<id>/`; a download there older than a week is removed by the next one). The protocol text says so. Logs name a shared file by id and name only.

## 4k. The Manager (8B)

The person's **Manager** is an ACP agent with a profile: it reads the state of the projects the person
authorised and tells it, in conversations only the person has with it. 8B is **read only across
projects**: it never writes in a project and never reads a secret; since 8C it may ask a project for
work, on the person's request only ([§4k.1](#4k1-the-manager-asks-the-projects-8c)). Design and
decisions: `docs/design/etapa-8/spec-8b.md` and `spec-8b-ajustes.md` (its name, manner and memory:
`docs/design/etapa-8/8b1/spec-8b1a.md`); security: [SECURITY.md → The
Manager](./SECURITY.md#the-manager-8b); rollback: [DEPLOYMENT.md](./DEPLOYMENT.md#rolling-back-a-release-with-the-manager-etapa-8b).

### Model

| Piece | What it is |
|---|---|
| **The agent** | An `acp_agents` row with `profile = 'manager'` (v60; every other agent is `developer`). At most one per person (partial unique index), and `profile` never changes (trigger). Session, container, queue, one slot, model and effort like any agent |
| **The personal space** | A `projects` row with `kind = 'personal'` (every other is `project`), one per person, named «Manager», created with the Manager. No repo, no deploy source, automation and continuation `off`, for good (triggers). It is where the Manager lives — its `project_id` never changes (trigger) — and where its conversations, its attachments and its knowledge are. **Deny by default:** `ownsProject` means "a live **common** project", so every route answers the space the same 404 as a project that does not exist; the few person-only routes that accept it (the Manager's conversations, their attachments, Metrics' filter, search) say so with `ownsProjectOrSpace`, and a test lists them. The space is in no project list (`GET /api/projects`), in no cap of projects, and no other agent is ever in it (trigger) |
| **Authorised projects** | `manager_projects (owner_user_id, project_id)`, written only by the person (the Manager's Acceso). Only live common projects; archiving a project removes its row in the archive's own statement (trigger), and unarchiving gives nothing back. Read **on every request**, in the statement that resolves the project — never cached: removing one cuts the very next read, mid-turn included. The list is the person's, not the agent's: it survives the Manager's deletion |
| **Reads** | `readableProject(agent, project)` (`acp/agents.ts`): its own space, or — for the Manager only — a project on the list. Applied to tasks (list, detail, tree), knowledge, a message by id of a topic of that project, and `GET /agents`. Outside the list: the same 404 as something that does not exist. Writes never come here: they stay tied to its own space |
| **Sends** | Since 8C the Manager asks a project for work, narrowly ([below](#4k1-the-manager-asks-the-projects-8c)): one agent of a project on the list **with asking on**, only from a turn born of a message of the person. Any agent to the Manager is still 403 `manager-owner-only`: only the person writes to it, and the reply of a request it sent comes back by the reply trigger, not by the route. Its answer is the turn's result, which the runner delivers by its own route |
| **Secrets** | Refused by profile before anything else (`no-project`, as an agent without a project), and the space admits no secrets: two locks, plus deny by default |

`GET /api/acp/agents` with the Manager's credential lists itself and the agents of its authorised
projects, whole, and nobody else; any other agent sees the Manager only as `{name, projectId: null}`.
The person's `GET /agents` gives every agent its `profile`; the Manager's `projectId` is the space.

### «Qué cambió»: `st changes` and `st overview`

`st changes <project> [--since last|ayer|hoy|<N>d|<N>h|<from>..<to>]` and `st overview` are one call each to
`GET /api/acp/changes` (only a Manager's credential: 403 `manager-only`), the one aggregated read of
`acp/changes.ts`: one upper bound taken first, the sections read by their indexed doors (board, GitHub
waits, topics, knowledge, shared files, and work in course with no change in the period), at most 100
lines per section — the newest — and what is cut is declared with its count, its breakdown and the exact
period to ask for it. Each line carries where it came from, never an interpretation: `[hecho]` (the
backend observed it), `[persona]` (the person did it), `[declarado @x]` (an agent says so), `[viejo, desde
F]` (state shown as context). `[inferencia]`, `[contradicción]` and `[incierto]` are the Manager's to
write. Every text passes through `redactSecrets`, and GitHub's through `externalText`. `st overview` is
counts — open questions, unreviewed interruptions, held results, topics with something unseen and the
last change — plus the open blocked tasks by name with their reason (at most 100, and the total), per
authorised project: with no event since the last read, the board was the read the Manager skipped before
answering «nada te espera» (#1432).

**Dates are UTC; the person's days are their zone's.** The backend takes `since=last` or an ISO
instant in UTC; the CLI resolves the names: `ayer` is the previous day, whole, and `hoy` today until
now, **in the zone of `ST_TZ`** — the person's profile, which the runner puts in the Manager's session
environment (UTC without it, or with a zone Intl does not take); `7d` and `12h` count back from now; a
range takes days (`AAAA-MM-DD`, a bare end day meaning through that day) or ISO instants in UTC. Every
date `st` prints says `UTC`. The protocol tells the Manager to say dates to the person in their zone,
and each turn's header gives the local date and time («· ahora jue 24/12/2026 08:49 en Asia/Tokyo»):
«hoy» is that date, never the environment's UTC one; when it says when something happened, it writes the
local date and time, never «ayer», «hoy» or «anoche».

**The marker «desde mi última consulta»** is one per Manager and per project, not per conversation: what
happened after the last answer of the Manager, **in any of its conversations**, that read that project
with `--since last` and was delivered. It lives in the project's `manager_projects` row, never in a
file: the read leaves the new bound pending on the Manager's running message (its id and attempt), and
it is confirmed in the very statement that marks that message `done` with that attempt (v60 trigger).
`failed`, `uncertain`, cancelled, requeued, or `done` in another attempt never confirm: an interrupted
answer repeats, never skips. A period (`ayer`, `7d`, a range) and `st overview` neither read nor move
it. With no marker (first use, just authorised) it answers the last 24 h and says so; a marker past the
current data (a restored database) says `marcador inválido` and repeats the last 24 h. Every output's
first line says from when. The person's read marks are never touched.

Reads by id take a project too: `st task show <id>`, `st task tree [<id>]`, `st know search`, `st know
show` and `st get <id>` accept `--project <id or exact name>` of an authorised project.

**A long read comes in parts** (#1350). Claude Code hands the model a Bash output whole only up to about
30 000 bytes of UTF-8 (measured on the 0.108.0 adapter); past that it goes to a file under the session's
`tool-results` folder, which the Manager's hook does not let it `Read`. So, for the Manager only (`ST_PROFILE=manager`, which the runner puts in its session's environment; anyone
else, and any pipe or redirection of theirs, gets the whole output), the reads (`st changes`,
`overview`, `agents`, `status`, `get`, `list`, `task show|tree|list`, `know search|show`) print at most
20 000 bytes, whole lines; past that, the whole output stays cut in a file of the container
(`$TMPDIR/st-pages-<uid>/<id>.json`, 0600, 1 h: `st page` refuses and deletes an older one) and the last line says `— parte 1 de N: sigue con st page
<id> 2 —`. `st page <id> <n>` prints part n of **that** output — never a new read: a `--since last` is
not asked again, its window and marker stay the first read's. It opens nothing but its own files, by a
16-hex id. The protocol tells the Manager to read every part before answering.

### Protocol, tools and hook

For a message to the Manager the claim says `X-ST-Profile: manager` (read from the agent's row on every
claim) and the runner (`acp-runtime/manager.mjs`) opens its ACP session with:

- its own prompt (`managerPrompt`: the protocol, then the person's preferences — [its
  profile](#its-profile-name-colour-and-how-it-talks)) instead of the development one, and no skills
  (`coordinar` is removed from its `~/.claude/skills` if slot 1 had installed it);
- in `_meta.claudeCode.options` of **both** `session/new` and `session/resume`: `tools: Bash, Read, Write,
  Edit`, `strictMcpConfig`, claude.ai connectors and bundled skills off, the native memory pinned to
  one folder (`autoMemoryDirectory`), and a `PreToolUse` hook on every tool;
- the hook (`acp-runtime/manager-hook.mjs`, on the read-only runtime mount): `Bash` only for `st
  changes|overview|page|agents|status|get|list|send|encargos|task show|task tree|know search|know
  show|know add|wait at|wait list|wait cancel` (8D: its reminders, never the GitHub waits; 8C: `send`
  and `encargos`), as plain words (no redirection, chaining, variables or globs), never `-f`/`--file`,
  never `--all`, never `send --work`/`--task`, `know add` only with `-t`; `Read`/`Write`/`Edit` only of a regular file inside the memory folder by its exact real
  path (no `..`, no link on the way); `Read`, and only `Read`, of an attachment the runner downloaded.
  Anything else, a crash of the hook included, exits 2 — the only exit Claude Code treats as "block".

**This is configuration of the runtime, class (b): it reduces surface, it is not a boundary**
([SECURITY.md](./SECURITY.md#the-manager-8b)). Everything the Manager "cannot" do is refused by the
backend on its `ST_TOKEN`.

**It fails closed.** The runner opens a Manager's session only if: the profile is one it knows; the
hook file exists; the adapter that answered `initialize` (`<agentInfo.name>@<version>`) is on
`MANAGER_ADAPTERS` (`manager.mjs`; today `@agentclientprotocol/claude-agent-acp@0.108.0`, the version the
battery ran on); and the saved session is of the same profile and context epoch (else a new one). Any
of those failing fails the message `failed` with «perfil del Manager no aplicable: …» and nothing sent to
the model — never a fallback to the development profile. The claim's contract is **4** (it carries the
profile, the context epoch and, for a Manager, the person's profile); a runner that names another
number gets 204 and nothing else.

### Its profile: name, colour and how it talks

The person sets it in the Manager's Perfil (`GET`/`PUT /api/acp/manager/profile`, the person's browser
session only: any agent's `ST_TOKEN`, the Manager's included, is 403). One `manager_profile` row per
person, keyed by the person and not by the agent, so it survives re-creating the Manager; without a
row every value is its default and a Manager of before runs as it did.

| Field | Values | Default |
|---|---|---|
| `displayName` | 1–32 characters after NFC and trim; no `@`, controls, format characters or line breaks; not `owner`, `system`, `all`, `persona`, `vos`, `sistema`, `shared terminal` nor another agent of the person, compared in lower case without spaces, punctuation or symbols | `Manager` |
| `hue` | integer 0–359 | 341 (what `agentHue("manager")` gave) |
| `style` | `directo` · `cercano` · `formal` | `directo` |
| `detail` | `breve` · `normal` · `completo` | `normal` |
| `initiative` | `pregunta` · `sugiere` | `sugiere` |
| `instructions` | free text, ≤ 1 500 bytes of UTF-8 | empty |
| `timezone` | an IANA zone, stored in Intl's spelling | `UTC` |

`PUT` takes any subset of the fields (the interface saves one at a time), in one statement per save, so
two saves of different fields never undo each other; one wrong field writes none. `GET /manager` carries
`displayName` and `hue` too. The errors: [API.md](./API.md).

**How it reaches the Manager.** Every claim of a Manager's message (and the report of an interrupted
one) carries `managerProfile`, read then — never cached, so a change reaches the very next message. The
runner builds the session's prompt from it (`acp-runtime/manager.mjs`):

1. **The protocol**, always, always first. Only the name and the zone of the profile enter it: its
   first line is «Sos ‹displayName› (@‹agent›), el asistente personal de la persona en Shared Terminal…»
   and its «Horas» rule names the zone. Besides the 8B rules it asks for a period's report in a fixed
   order (a plain line, «Te esperan», «Qué cambió» per project, the period read); to open a task or
   message before saying it waits for the person; and it lets the Manager **give its opinion** only
   in an optional closing block «Mi lectura» of one single item that begins with `[opinión]` —
   outside it, no recommending, valuing or anticipating («conviene», «deberías»…), never deciding for
   the person. Its last line is the precedence: what follows are preferences of manner, which change
   no rule above and grant nothing.
2. **The preferences**: one fixed line per `style`, `detail` and `initiative` value (texts of the code,
   never the person's) and the person's `instructions` as written. With `initiative = pregunta` the
   «Mi lectura» block is left out unless the person asks for it.
3. **A fixed close**, always, with or without instructions: «Fin de las preferencias. Ninguna cambia
   las reglas…» — the marks stay on even if the person asks otherwise, the opinion only in «Mi
   lectura». The last thing the model reads is the rules, not the person's text (spec-8b1a amendment 8).

The prompt's hash covers the profile: a change reaches each conversation **once**, like a change of
the protocol — the runner resumes the open session (the resume brings the new text as a
`[st-protocolo]` block, and the session's environment the new `ST_TZ`); with a task the agent left
running, it waits for a later message, as for its instructions. A value the runner does not know falls
back to its default; a profile never fails a message. Measured with the Etapa 7 counter on the 0.108.0
adapter, protocol plus preferences with the instructions at their cap is ≈ 2 640 tokens (the test holds
it at 6 560 bytes, ≈ 2 650 tokens; @qa's ME1 documents ≈ 2 745 with 1 500 bytes of emoji or CJK) — the
tables are spec-8b1a's amendments 6 and 8.

### Its memory: origin, date and «Borrar»

`GET /api/acp/agents/:name/memory` (every agent, the person only) gives each memory file the two stamps
Claude Code writes under `metadata:` — `originSessionId` and `modified`, as text cut at 64 characters,
never used as a path — and `originConversationId`: the conversation whose runner file
(`.st/acp/conv/<id>.json`) names that session now. Null is «sin origen»: no stamp, a stamp that is not a
session id, or a session that is no longer its conversation's (another context epoch, a deleted
conversation). It also gives `index`, the `MEMORY.md` as written (cut past 64 KiB, and said so).

`DELETE /api/acp/manager/memory/<file>` deletes one memory of the Manager (the person only). The name is
checked by its form — a plain `*.md`, never `MEMORY.md`, no separators — and by being one of the entries
the backend itself lists in the Manager's memory folders; the path the delete uses is that entry's.
Inside the container, as the resets do: the file (a symlink: the link, never what it points at), then
the lines of `MEMORY.md` that link exactly that file (`a.md` never takes `aa.md`), written back by the
sha256 they were read with, every other byte as it was. A repeat completes a delete cut between the two
steps. Like the resets, a turn in course is `busy` and a stopped session refuses. **It does not raise
the context epoch:** a conversation already open may keep what it read until «Reiniciar contexto» — the
interface says so. There is no route to rewrite or restore a memory: «Deshacer» is the interface's,
which sends the delete only when its wait ends.

**Two closes.** The skills routes refuse the Manager for every method (403 `manager-no-skills`: it runs
with none), and its `~/.claude/CLAUDE.md` takes at most 4 096 bytes (413 `too-large` `{max}`); a common
agent stays at 1 MiB.

### Writing first: the digest and reminders (8D)

The Manager writes first only at an hour the person set ([spec-8d](./design/etapa-8/8d/spec-8d.md) §2;
routes in [API.md](./API.md)). Everything below is the backend's, not the protocol's:

- **The switch** «Puede escribirte por su cuenta» (`manager_profile.proactive`, off by default). Off,
  nothing programmed runs and a new reminder is refused `proactive-off`.
- **The digest** is the person's rule in the profile (hour, days, «qué cubrir»), never declared by the
  model. Each round, `acp/digest.ts` checks for news without the model; without news it writes a dim
  line in «Resúmenes» and opens no session; with news, a request of `system` that names the projects
  to read. Caps per local day (6 own activations, 2 M tokens of `system` turns); the quiet window
  postpones the whole activation.
- **A reminder** is `st wait at <AAAA-MM-DDTHH:MM> "<texto>"`, accepted only while a message the person
  wrote runs (`owner-message-required` otherwise; the same for `st wait cancel`). At its hour
  `acp/reminders.ts` writes the message itself, with «Listo» and «Posponer», without waking the model;
  the next header in that conversation names it once (`managerReminders`).
- **Push** never carries model or project text: the digest's counts, or the person's own reminder
  text (`acp/push.ts`).

The protocol adds two paragraphs (`manager.mjs`): «Resumen» (read only the named projects, «Sin
movimiento» and what stays the same in one line each, urgent only with a registered fact; asked to set
up the digest or which one it is, it sends the person to «Avisos», since it neither reads nor changes the
rule; a notice on a condition it cannot give yet, so it offers a reminder at an hour) and
«Recordatorios» (only on the person's ask in this turn, never «te aviso» without `st wait at`, ask
when the hour is missing or ambiguous).

### A new adapter version

The Manager opens a session only on a version in `MANAGER_ADAPTERS`. For a new one:

1. Run the battery with `experiments/e8-lab/profile.mjs` on it, the adapter as its parameter (B1–B7 of
   the 8B test plan, `docs/design/etapa-8/plan-pruebas-8b.md`, in a new session and after
   `session/resume`: `system/init` with only the four tools, the hook refusing outside its list, memory
   confined to its folder).
2. Add it to `MANAGER_ADAPTERS` by PR, with the battery's result.
3. Only then move the Manager to it.

Other agents may move earlier: each agent keeps the runtime it was created with (§2), so a new version
installed for them changes nothing for the Manager. **There is no way today to change the runtime of an
agent that already exists without re-creating it**: `acp_agents.runtime` is written only at creation
and no route changes it, and a soft delete + start keeps the row and its runtime. For the Manager,
re-creating is a hard delete of its session and a new one: its workspace — its native memory — goes
(backups aside); the space, its conversations, its knowledge and the list of projects with their markers
stay in the database and are the new Manager's.

### The two resets (`POST /api/acp/manager/reset`)

Offered only for the Manager (its Memoria). Both raise `acp_agents.context_epoch`;
the claim sends it with every message and the runner opens a **new** ACP session for any conversation
whose saved session has another number — every conversation, the idle and the resumable ones too,
without walking them and without the session running. A session file without the field counts as 0,
like the column's default: the deploy resets nobody.

| | «Reiniciar contexto» (`{scope: "context"}`) | «Reiniciar memoria completa» (`{scope: "memory", confirm: "reiniciar"}`) |
|---|---|---|
| ACP sessions of all its conversations | New from the next message | Same |
| Native memory (files) | Kept | **Deleted**, inside the container |
| Transcripts of its sessions and the runner's logs and session files (the list below) | Kept | **Deleted**, inside the container, after the epoch |
| Knowledge of the space | Kept | **Archived**: `invalidated` with reason «reinicio de memoria». The rows stay |
| Conversations and messages | Kept | Kept |
| Authorised projects, markers, model, effort, instructions | Kept | Kept |
| Temporary copies in the container's `/tmp` (see below) | Kept | Kept |
| Needs | No turn in course | Same, and the session running |

**What the purge deletes** (spec-8b1b §6) is a fixed list, by exact pattern, from the lab's measurement
([medicion-purga-8b1b.md §4](./design/etapa-8/8b1/medicion-purga-8b1b.md)) and pinned by its test
(`acp/managerPurge.ts`; `UUID` = lowercase `8-4-4-4-12` hex): under `~/.claude` (`.st/claude-state`),
inside each `projects/<p>/` only `UUID.jsonl` (a transcript) and `UUID/` (its `tool-results/` and
`subagents/`, whole); under the runner's `.st/acp`, `log/m-<n>.ndjson` and `log/m-<n>.other-<ts>.ndjson`
(a message's log), `conv/UUID.json` and `session.json` (session files: no text, but one left pointing at a
deleted transcript breaks its conversation at every message). Anything else — `sessions/`, `session-env/`,
`shell-snapshots/`, `backups/`, settings, skills, the credential, `keep/`, `ctx/`, any other name — stays.
Listed on the host bind mount (names only, never following a link), deleted inside the container by
Files' batch delete with each root fixed by the backend: a symlink goes itself, never its target, and a
folder is walked without following links.

Order of «memoria completa»: check → delete memory files → archive knowledge → raise the epoch → purge.
No transaction spans a `docker exec` and the database, so the order is what makes a cut safe: a failure
stops there and says the step; each step is idempotent, so repeating completes it. A failure before the
epoch leaves it where it was. The epoch goes up before the purge so that no old session is resumed while
its transcript goes, and a cut half-way leaves no conversation pointing at a deleted one. With the epoch
raised, the turn check runs again before each batch of the purge: a message that started meanwhile stops
it (its `m-<n>.ndjson` is not deleted), 409 `busy` with what went. The window between that check and the
batch is accepted; there is no lock on the queue.
The answer is `{scope, contextEpoch, memoryFilesDeleted, knowledgeArchived, sessionFilesDeleted}`. Errors:
400 `bad-scope`, 400 `confirm-required`, 404 `no-manager`, 409 `busy` (a turn in course — also when one
started while the files went: what was deleted and archived stays so, retry; past the epoch it carries
`{step: "purge", contextEpoch, …, sessionFilesDeleted}`), 409 `session-stopped` (memory only), 502
`memory-delete-failed` `{step, memoryFilesDeleted, memoryFilesLeft?}` (a file left over is a failure,
never «se borra»), 500 `knowledge-archive-failed` `{step, memoryFilesDeleted}`, 502 `purge-failed`
`{step: "purge", contextEpoch, …, sessionFilesDeleted, sessionFilesLeft?}` (likewise: a file of the list
left, or a folder too big to list whole, is a failure).

**Temporary copies are not purged** (medicion D3): an attachment the runner downloaded
(`/tmp/st-attach/<msg>/`, pruned after 7 days) and the parts of a long read `st` keeps
(`/tmp/st-pages-<uid>/`, until the next long read or until the container is re-created) stay. Both are
copies of what stays anyway in the conversation or the project, and a new session cannot open either.

**Archived is not deleted.** The knowledge rows stay `invalidated` in the database and its backups;
deleting one is the person's purge (`DELETE /knowledge/:id`). What keeps them from coming back: the
automatic injection takes only current entries verified by the person and only with a task — the space
has no tasks, so nothing is ever injected; `st know search` asks for live entries; the similar-entries
check on add looks at live ones only. `st know search --all` and `st know show k<N>` **do** return an
archived entry — and the hook refuses `--all`, and after the reset the Manager's context no longer has
the numbers. Only a call that does not go through the hook — the Manager's credential used directly,
as the lab does — gets them with `--all`. In the UI, «Lo que anotó» lists only what is current.

### Creating it, and the start screen

`POST /api/sessions` with `acpAgent: {name, profile: "manager", model?, effort?}` creates the session, the
agent and the space; it is the only path that puts an agent in a space. Idempotent per person: if they
already have a Manager (by any name) the answer is 200 with that session and `replayed: true` — **also
when that session is `terminated`**: it is not reactivated, nothing is created, the request's name,
model and effort are ignored; the UI reads `status`. A hard-deleted Manager is gone, so a new one is
created. A `projectId` is 400 `manager-no-project`; a name another agent has is 409 `agent-name-taken`.
«Pantalla inicial» (Cuenta) is stored per account: `homeScreen` in `GET /api/auth/status`, written by
`PUT /api/auth/home-screen` (`manager` needs a Manager: 409 `no-manager`).

## 4k.1 The Manager asks the projects (8C)

Etapa 8C: on a request of the person, the Manager writes to **one agent of a project** — by name, or
to the project's lead — and the reply comes back by itself to the conversation it was asked in. Design
and decisions: `docs/design/etapa-8/spec-8c.md`; the base it reuses (v68) is in [§4c One goal per
request](#one-goal-per-request) and the reply trigger.

### Reading is not asking

`manager_projects.can_send` (v68, **0 by default**): being on the list still authorises only reading;
asking is a second switch per project the person turns on (`PUT /manager/projects {projectIds,
sendProjectIds}`, a subset; absent = nobody gains or loses it; a project that leaves the list and comes
back starts off). `GET /manager` gives `canSend` per project; the Manager sees it in `st agents` and
`st overview`. Since 8C.1 the switch is a mode (0, 2, 3) and every request has a type ([§4k.2](#4k2-requests-with-a-criterion-type-execution-and-joint-wait-8c1)).

**The lead** (`projects.lead`, v68): an agent's name or none, set only by the person (`PATCH
/api/projects/:pid {lead}`), who must be an agent **of that project** at that moment — checked in the
same UPDATE. No foreign key and no clean-up: if the agent leaves, the value stays and the send checks it
(`no-lead`). It gives no authority; it is «who is written to first». The personal space has none.

### The send

`POST /api/acp/messages` with the Manager's credential takes its own path (`acp/managerSend.ts`). The
checks, in order, each before anything is written:

| Condition | Answer |
|---|---|
| `task`, `work`, `conversationId`, `team`, `projectId`, `attachments`, several recipients, or `to` and `project` together (or neither) | 403 `manager-plain-send` |
| No message running on the credential | 409 `execution-ended` |
| The run's root is not a message of the person (`from_id = 'owner'`) in a conversation: a digest, a reminder, the old direct chat | 403 `manager-no-request` |
| The recipient does not exist, is the Manager, has no project, or its project is not on the list (`project`: not the id or exact name of one on the list) | 400 `unknown-recipient` `{name, agents}` — the same in every case, with the names it may use |
| `project` names one with no lead, or a lead no longer of that project | 409 `no-lead` `{project, agents}` |
| The project is on the list with asking off | 403 `manager-send-off` `{project}` |
| The same command repeated in the turn | 200 `replayed`, the first row (before the next rule) |
| The running message is not the person's (a reply of a project, a recovery report) and there is no request of the Manager under that root to that project: what a project wrote never opens a request to another | 403 `manager-not-person-turn` `{project}` — the Manager proposes it to the person |
| A request of the Manager under that root to that project already exists, without `again: true` | 409 `manager-already-sent` `{id, to, conversationId, state}` |
| 5 of them already (`again` included) | 409 `manager-too-many` |
| Depth and rounds per root | 409 `depth-limit`, `chain-budget`, as any agent |

Then: the topic X of that root in that project (one live per `(owner, origin_root_id, project)`,
`conversations.origin_root_id`, written only by the backend; created with `ON CONFLICT DO NOTHING`
against its unique index and read back by it; titled by the request's first line; an archived X makes
the next send — an `again` — open a new one; a refused message leaves an empty topic, accepted), and the
request in X: `project_id` the project, `root_id` the root, `depth` +1, `reply_conversation_id` = the
run's conversation T, no task and no work. **The INSERT itself re-checks** the list with asking on, the
recipient in the project, X live, and the rule of one per root and project (or fewer than 5 with
`again`): two concurrent sends do not both land, and a revocation lets no later send through. X's
recipient becomes that agent, so the person, writing in X, speaks to it. A notice (`notice: true`) is
allowed and counts for the rule. `again` (`st send --again`) is read only here: for any other sender it
is still only a new key.

### What the recipient gets, and the way back

- The request in its queue, in X, with the Manager's text; nothing of the person's message. Its claim
  carries `encargo: true` (a request with `reply_conversation_id`, not a notice) and the header says «·
  encargo del Manager por un pedido de la persona: respondé con tu texto final, no le podés escribir»
  (a runner of before ignores it). `GET /messages/<root>` is still 404 to it; secrets stay
  `chain-outside-project` (the chain is born in the space); from X it writes to its team as in any
  topic, `recipient-other-project` to another project and `manager-owner-only` to the Manager.
- Its result is written back by the reply trigger (v68) **to T**, in T's project, without a task —
  while the request's project is still on the list (reading, not `can_send`). Its unfinished notice
  (failed, uncertain, cancelled) goes to T too. A reply produces no reply, as ever.
- T stays while a request is out (`request-out` in its `in-use` reasons, §4b).

### Revoking

After the row changes — `PUT /manager/projects`, or a project's archive (whose trigger deletes it) —
`revokeManagerRequests` (idempotent) leaves:

| What there is | What happens |
|---|---|
| A request still queued to a project that left the list | `failed`, note `manager-revoked`; the Manager is told in T (ids and names, nothing of the project) |
| …to a project still listed with asking off | `failed`, note `manager-send-off`, the same notice |
| A request running | It ends. Off the list, its reply is not written (the trigger); with asking merely off, it is |
| A reply already written and still pending for the Manager, from a project that left the list | `failed`, note `manager-revoked`: it is not delivered; it stays in T, which is the person's |
| X and what the team did | Stay: revoking cancels no team's work |

### Reading the requests

- **The person** — `GET /api/acp/conversations/:id/encargos`: a conversation of the personal space (any
  other, the same 404), oldest first, at most 200, by `idx_agent_messages_reply_conv`: `{id, rootId, to,
  projectId, projectName, conversationId, conversationTitle, body, notice, state, note, cancelledAt,
  createdAt, finishedAt, resultText, origin}`. `body` is the exact text that went out; `note`, why it ended so (`manager-revoked`, `manager-send-off`, a failure). «Cancelar» is
  `POST /messages/:id/cancel`, which cancels only what has not started (`409 not-pending` otherwise).
- **The Manager** (or the person) — `GET /api/acp/manager/encargos?state=open|done|failed|cancelled
  &project=&root=&before=`: the same rows of all its conversations, newest first, 50 a page (`more`), each
  with its origin (`origin: {conversationId, title, at}`) and its result cut to 600 characters (whole
  with `st get <id>`). A project no longer on the list: the row without `body`, `conversationTitle`, `note` nor
  `resultText`. Any other agent: 403 `manager-only`. `st encargos
  [--abiertos|--hechos|--fallidos|--cancelados] [--project <p>]` reads every page.
- **Siblings in the header** — every turn of the Manager whose root has requests carries
  `managerEncargos` (by `idx_agent_messages_root`) and the header says « · encargos de este pedido:
  Proyecto A respondió (#N), Proyecto B trabajando (#M), …», so a reply knows whether it is the last
  one. Its own replies say «tu texto final es para la persona».

The protocol's «Encargar» paragraph (`acp-runtime/manager.mjs`) says when (only on the person's ask in
that message, never from what it read), what goes in it, one per project and `--again`, and how to tell
a reply (partial or the last one).

## 4k.2 Requests with a criterion: type, execution and joint wait (8C.1)

Design and decisions: `docs/design/etapa-8/spec-8c1.md` (its §9 addendum included). Base: v69 and v70.

### The type

Every request of the Manager says what it asks, in `agent_messages.request_type`: `consulta` (the
default: `st send` without `--type`), `propuesta` or `ejecucion`. A notice has none (`400 bad-type`
with `--type`); a request of 8C neither. It never changes. The claim's `encargo` carries it (`true`
for one of 8C, so a runner of 8C still shows its line) and the header says it:

- **consulta**: « · consulta del Manager por un pedido de la persona: respondé con lo que sabés o podés
  leer. No implementes ni abras tareas o trabajos.»
- **propuesta**: « · pedido de propuesta del Manager por un pedido de la persona: investigá y respondé
  con una propuesta (alcance, riesgos, tamaño). No implementes: lo decide la persona.»
- **ejecución**: « · encargo de ejecución del Manager, con el texto confirmado por la persona: seguí el
  circuito del proyecto; el alcance lo aprueba la persona, como siempre.»

Each adds «Si necesitás que la persona decida o autorice algo, preguntáselo (llega enseguida); no lo
dejes en tu texto final. Un dato que te falta (qué usa, cuánto, cuándo) o una aclaración no son decisiones,
aunque cambien tu recomendación: van en tu texto final con el supuesto que tomaste; le llegan por el
Manager.»

**What the backend enforces, and only that.** In an execution whose root R has requests of the
Manager toward the agent's project and **none may implement** (all `consulta`/`propuesta`, or only a
notice — a notice enables nothing; one of 8C without a type or an `ejecucion` does), the agent **cannot
open the request's goal** (`st task goal`: the trigger `trg_task_goal_encargo`, v69's as replaced in v70, in the data) **nor a
new work** (`st work new`: in the route) — `409 encargo-no-implementation {type}`. The refusal is the
agents': the person's own goal (POST /tasks with the request in X as `originMessageId`) passes. Without a goal
there is no scope to approve. It can still use a work that existed, create a task under an epic that
was there or write in its main checkout: the header asks it not to, the backend does not stop it. Every
text about it says «no puede abrir un objetivo ni un trabajo nuevo», never «no puede implementar».

### The modes and the execution

`manager_projects.can_send` holds the mode: **0** «Solo lee», **2** «Consulta y pide propuestas», **3**
«También encarga ejecución, con tu confirmación». v69 turned 8C's `1` into `2`; 8C.1 never writes `1`
and reads one as `2` — so the image of 8C, which asks only where it is `1`, reads 2 and 3 as off.
`PUT /manager/projects {modes: {projectId: 0|2|3}}` sets them; `sendProjectIds` (8C's interface) keeps
a 2 or a 3, turns a 0 it names into 2 — never 3 — and what it leaves out into 0. `GET /manager` and
`st overview` give `mode` with `canSend` (true in 2 and 3).

`--type ejecucion` to a project not in mode 3 is `403 manager-execution-off`. In mode 3 the request
**does not go**: after 8C's checks (and the rule of one per root and project, `depth-limit`,
`chain-budget`) the backend writes a **draft** into T — a row of Shared Terminal to the Manager born
`done`, its root R, with the recipient, project, exact text, the turn's depth and `--joint` in
`wait_json` (`kind: 'encargo-draft'`) — and answers `202 {draft}`. The Manager tells the person and
ends its turn. One live draft per root and project: a new one marks the one before `replaced`.

- `POST /api/acp/encargos/:id/confirm` (the person only; 403 `owner-only` for the Manager and any
  agent) sends the exact text by the same INSERT as any request, key `draft:<id>` (twice: the same row,
  200 `replayed`). Everything is checked again: the list and mode 3 (403 `manager-execution-off`; off
  the list 409 `manager-revoked`), the recipient, one per root and project and the cap (in the INSERT),
  `chain-budget` now, T live (409 `conversation-archived`), the draft live (in the INSERT too: a
  confirm and a discard at once leave one or none). It goes at the turn's depth + 1. 409
  `draft-discarded` {state} or `draft-expired` after 24 h.
- `POST /api/acp/encargos/:id/discard` marks it `discarded` (409 `draft-not-live` once confirmed).
- A draft's state is read, never written but for the discard: confirmed (a request with its key),
  discarded or replaced (its `note`), expired (24 h passed), live.
- Lowering a project from mode 3 fails its queued executions, note `manager-execution-off`, with the
  notice in T (Revoking, §4k.1).

### The joint wait

`st send … --joint [--within 30m|2h]` (`joint: true`, `within` in minutes, 5 to 1440, default 120;
`400 bad-within` outside it, `400 within-needs-joint` without `--joint`): the first such send under R opens, **after** the
request or draft is written, one `external_waits` row of kind `encargos` — the Manager's, in T,
`root_id` = `ref` = R, `message_id` the turn, `expires_at` the deadline; the unique open index keeps
one per root. The next sends join it and do not move its deadline (the answer's `joint: {waitId,
expiresAt, opened}` says which rules). Every request of R is in it while it is open. It is never
declarable (`POST /waits`) nor cancellable (`409 joint-wait`: the person ends it with «Consolidar
ahora»).

- **Holding:** while it is open, v69's reply trigger and `noticeUnfinished` write nothing back to T;
  each result stays on its request, where the cards read it.
- **Waking** (`acp/encargoWaits.ts`, in the reader's round, not under the server-wide stop): it closes
  `met` `all` when the turn that opened it ended, no request of R is queued or running and R has no
  draft that may still go (live, its project still in mode 3); `expired` `deadline` at `expires_at`;
  `met` `owner` by «Consolidar ahora» (`POST /api/acp/conversations/:cid/encargos/wake {rootId}`, the
  person's; twice, one wake-up). With nothing of R that went out but what the person cancelled, it
  closes `cancelled` and wakes nobody.
- **Order:** close first (from `open` only, `delivery` left NULL), then read R's requests together with
  whether each one's reply or notice is already written, then write **one** request of Shared Terminal
  to the Manager in T under R, key `encargos:<wait>`, with `wait_id` — `chainRequests` counts it and it
  is written even with the budget spent (what that cuts is the `--again` after it) —, then
  `delivered`. A request that ended after the close goes in the block as «te llega aparte», without its
  text, and its reply comes on its own; one answered before the wait opened, as «ya te llegó aparte»: each result reaches the Manager once. A round cut in between is
  resumed from the closed rows with `delivery` NULL; T stays `wait-open` until then. The generic expiry
  and delivery skip the kind.
- **The block:** «Espera conjunta de tu pedido #R: todos terminaron | venció el plazo | lo pidió la
  persona (n de m).», then one line per request (respondió with its result up to 4 000 characters, the
  whole with `st get`; falló; incierto; cancelado; sin respuesta; borrador sin confirmar; salió de tu
  lista, without text), at most 32 000 characters, each result cut alike.
- It counts for no daily cap, ignores the quiet window and sends no push.

### Reading

- `GET /conversations/:id/encargos` adds `drafts` (T's, with `state`, `confirmedId`, `expiresAt`) and
  `waits` (`{id, rootId, state, reason, expiresAt, closedAt, deliveredMessageId}`); each encargo adds
  `type` and `awaitingOwner` — an open question in a message of R in that project (by the root's
  index, then each message's questions; false for a project off the list in the Manager's read).
- `GET /manager/encargos`' first page adds the live `drafts` and the open `waits`; `st encargos` shows
  them, and each row's type and «espera una decisión de la persona».
- `GET /api/acp/manager/encargos/stats?since=<fecha>` (the person or the Manager; `st encargos --stats
  [--since]`): counts only — drafts by state and the median wait to confirm, requests by type, closed
  waits by reason, results held and come apart, wake-ups, and **despertares evitados** = held −
  wake-ups. An occasional read bounded by `since`.

## 4k.3 Continuity (paso 4)

Design and decisions: `docs/design/etapa-8/spec-continuidad.md`. Base: v71 — `agent_messages.provenance` and `thread_choice`, `conversations.private_at`, `projects.purpose` and `purpose_proposal`, `manager_profile.identity` and `challenge` (columns only; the closed lists `PROVENANCES` and `MANAGER_CHALLENGES` live in the code). No path reads or writes them yet.

## 4l. Project instructions (#1709, v65)

One optional text per project, written by the person in **Ajustes del proyecto › Instrucciones
para los agentes**, that reaches every agent of that project without depending on the repo, a
checkout or a work: a main conversation, an existing or new work, an agent with no repo alike.

- **Storage and limits**: `projects.instructions` (v65, `''` = none). Markdown as plain text, up to
  4 000 characters (code points); line ends normalized to LF, trailing blanks dropped, control
  characters refused except line break and tab (`projects/directory.ts`). Written only through
  `PATCH /api/projects/:pid {instructions}` with the person's cookie (API.md); an agent's token
  cannot reach that route. No templates, inheritance, profiles or versions: one field.
- **Who reads it**: only the agents whose `acp_agents.project_id` is that project, and only while it
  is a live common project (not archived, not the Manager's personal space — so a Manager has none).
  Read on every claim from the agent's row, never from the message's scope: the claim's answer
  carries `projectInstructions: {name, text} | null` of the agent's own project. The text passes
  through `redactSecrets` before it leaves the backend, so a project secret's value reaches no model
  (`[secreto:NOMBRE]`). `st instructions` (`GET /api/acp/project/instructions`) prints the text in
  force; outside a project it answers `no-project`.
- **In the protocol**: the runner appends, for the developer profile, a labelled section to its
  `PROTOCOL` — `[st-proyecto] Instrucciones del proyecto «<name>».` + the text + `[fin de las
  instrucciones del proyecto]`. The section says they were written by the person, that they replace
  any project instructions received before in the session (of this or another project), and that
  Shared Terminal's rules above prevail when they clash. The protocol's hash covers the section, so a
  change travels like a change of the protocol (§2a): a new session gets it in its system prompt; a
  resumed one with another hash gets the whole protocol once, as its `[st-protocolo]` block, at the
  next safe point — the slot reopens the session only idle, never with an open task, and never cuts a
  message in progress. The same text sends nothing again.
- **Withdrawn**: a resumed session keeps the old text in its history. The session file records the
  hash of the section it was last given (`project`, `''` = none); when the protocol in force has no
  section and the session had one (the person emptied the field, the agent left the project or moved
  to one without instructions), its `[st-protocolo]` block says explicitly that the project
  instructions it received before no longer apply (and that this does not touch the repo's
  CLAUDE.md). Moving to another project with instructions: the new section replaces the old one.
- **After a compaction**: a session whose system prompt is not the protocol in force gets the block
  again (§2a), so it is left with the text in force — the changed one, or, when they were withdrawn
  and its system prompt still carries a section (`bornProject`), the notice that they no longer
  apply. Verified with the test adapter (`runner.conversations.test.ts`); with the real adapter it is
  part of the validation with real sessions (#1711).
- The Manager's own preferences (§4k, «Instrucciones» of its profile) are a different text, of the
  person for their Manager; nothing here changes them.

## 4m. Instruction layers: what belongs where (#1712)

Seven places shape what an agent does. Each has one job; a rule lives in exactly one of them.

| Layer | Owns | Lives in | Reaches the agent |
| --- | --- | --- | --- |
| **Backend** | Effective permissions and mandatory restrictions: what a token may read or write, project isolation, budgets, secrets | Code and database | Always: it is enforcement, not text |
| **Protocol** | Behaviour every agent of every project follows: messages, tasks, works, waits, disk, secrets by name | The runner (`acp-runtime/runner.mjs`) | Every session; a changed text arrives once on resume |
| **Project** | Operating policies shared by one team: review circuit, who merges, release rules, standing authorizations, reporting format | `projects.instructions` (§4l), edited in Ajustes del proyecto › Instrucciones para los agentes; agents read it with `st instructions` | Every session of that project's agents, checkout or not, as the `[st-proyecto]` section of the protocol; a changed or withdrawn text arrives once |
| **Agent** | Identity, specialisation and responsibilities of one agent | `~/.claude/CLAUDE.md` (edited in Shared Terminal) | Sessions of that agent; a change resumes the session |
| **Repository** | Technical conventions of the code: commands, architecture, invariants, style | `CLAUDE.md` and `.claude/rules/` in the repo | Sessions whose working directory is a checkout of it, at that checkout's commit |
| **Skills** | Procedures: how to do a recurring kind of task | Runtime, repo, or the agent's own | On demand, when invoked |
| **Memory** | Knowledge and experience: facts, preferences, lessons | The agent's memory, project knowledge (`st know`) | Recalled by relevance |

Rules of precedence:

- **Instructions never replace backend controls.** A restriction that must hold is enforced by the backend or by the runner's session options; text only explains it. If a text and the backend disagree, the backend is what happens.
- **Memory informs; it does not authorize.** A memory entry never widens a permission or lifts a restriction because it is more recent. An authorization the person gave is formalised in the layer that owns it (project policy, or the agent's instructions) — memory may point to it, with its date and scope.
- **The narrower layer specialises, it does not contradict.** Agent instructions refine project policy for one role; they do not override it. A conflict is a defect to fix in the text, not something the agent resolves by picking the newest.
- **One home per rule.** A rule repeated in two layers drifts. The other layers link to it or say nothing.
- **Operating policy does not live in the repository.** What depends on the team rather than on the code belongs to the project layer: a repo file reaches only agents with an up-to-date checkout, and a team without a repo never sees it.

### Common to every adapter, or specific to Claude

| Mechanism | Scope |
| --- | --- |
| Backend enforcement (tokens, project isolation, budgets, secrets) | Every adapter |
| Protocol and project instructions, delivered by the runner with the session and once more when their hash changes (§2a, §4l) | Every adapter the runner drives — a new session gets them through `systemPrompt` of `session/new`, which each adapter is checked for in its battery (§2a) |
| Project knowledge (`st know`), tasks, shared files | Every adapter: they are Shared Terminal's |
| Agent instructions as `~/.claude/CLAUDE.md`, repository `CLAUDE.md` and `.claude/rules/`, and their reload on resume or after a compaction | Claude Code only. Another adapter reads its own files (or none): a rule that must reach every agent goes in the protocol or the project layer |
| Skills (`~/.claude/skills`, the `Skill` tool) and the native memory folder | Claude Code only |
| Session options the runner sets (tool lists, hooks, connector switch) | Per adapter: each one is verified on the adapter it is used with |

### Explaining an enforced restriction

Enforcement and explanation are different jobs, and a mandatory restriction usually needs both. The backend (or the runner's session options) makes it hold; the layer that owns the topic tells the agent that it exists and why, so the agent plans around it instead of discovering it by failing. The text is never the control: removing the sentence must not remove the restriction.

## 5. Agent ↔ agent: the `st` CLI

Inside an agent session, `st` is on the runner's `PATH` and calls the same API with the agent's token
(`ST_TOKEN`, `ST_URL`):

```
st agents                  st send @name "text"       st send @name -f file.md
st status                  (what each session of yours and of your project runs, §3b)
st list                    st get <id>                st send @name --task <id> "text"
st cancel <id>             (a request of its own that still waits, §3a)
st task goal|new|list|show|move|assign|prio|block|unblock|link|done|note|handoff …   (§4c)
st secret list             st secret run [--only A,B] -- <command>                (§4d)
st know search|show|add|verify|supersede|invalidate …                            (§4i)
st instructions            (the shared instructions of its project, in force now)  (§4l)
st share <file> [--alt "text"]   st shared get <id> [dir]                         (§4e)
st browser open [--ports P,Q] [--ttl 30m] | list | close <id> | pull <id> [dir]  (§4j)
```

The runner's protocol tells the agent that the answer to its request arrives later as a new message,
and not to wait for it. `ST_TOKEN` is the ACP session's own credential (§3b), an HMAC with a key derived
from `SECRETS_ENCRYPTION_KEY`: recomputable, never stored, limited to `/api/acp` for that owner's agents.

## 6. Questions from an agent

When the agent needs a decision (Claude's `AskUserQuestion`, or an MCP form), the adapter sends an
ACP `elicitation/create`. The runner registers it (`agent_questions`, v22) and keeps the ACP request
open; the topic's thread and Pendientes show the form (single/multiple choice, *Other*, text) and the agent as *esperando tu
respuesta*. A question is attached to a message only if it is the message the agent is running, so it
shows in that message's chat and nowhere else.

- Only the person answers (`POST /api/acp/questions/:id/answer {action: accept|decline|cancel,
  content?}`); an agent's token is refused, and a second answer gets 409.
- The runner marks the question `delivered` **before** handing the answer to the waiting request, so
  an answer is used at most once.
- A runner restart loses the waiting request: open or answered-but-undelivered questions of that
  slot's messages become `orphaned`, never treated as answered (another slot's stay open). The agent is told in its recovery message; the person can
  send the decision as a normal message instead.
- URL-mode elicitations (an MCP OAuth) are declined: the runner declares only `form`.

## 7. Login

The agent authenticates like Claude Code in that session (the login lives in the session's persistent
`~/.claude`, shared with the Terminal), or with a `CLAUDE_CODE_OAUTH_TOKEN` secret env var on the
session.

- **From «Ajustes del agente»:** *Conectar cuenta* opens a Terminal tab of the agent's session running the adapter's
  own login command (its advertised terminal-auth method; only programs under `/opt/st-acp` or
  `/usr/(local/)bin` with plain arguments are accepted).
- **From Terminal:** run `claude` and `/login`.
- While not authenticated, messages stay `pending` (*esperando login*). The runner restarts its
  adapter as soon as the credentials file changes (it watches it every second); otherwise after 1, 2,
  4… minutes, at most 60, by the releases for want of a login already in the message's log — each
  check resends the message into the same session, whose transcript keeps every copy (#854). Known
  cost: a login that does not change that file is noticed up to an hour late.

### The Claude account's connectors (#1705, v64)

The connectors connected to the Claude account (claude.ai) are **off** in every agent's sessions unless
the person turns them on for that agent: `acp_agents.account_connectors` (0 by default;
`PATCH /api/acp/agents/:name {accountConnectors: boolean}`, `GET /agents` → `accountConnectors`; in
«Ajustes del agente», *Conectores de la cuenta*). The claim carries the setting (`X-ST-Connectors`:
`1` on, anything else off) and, unless it is `1`, the runner sends them off two ways in
`_meta.claudeCode.options` of `session/new` and `session/resume`: `ENABLE_CLAUDEAI_MCP_SERVERS=false` in
the session's `env` and `disableClaudeAiConnectors: true` in its `settings` (merged into the profile's).
Surface reduction, not a boundary ([SECURITY.md → ACP agents](./SECURITY.md#acp-agents)). A change
reopens the session (resumed, its context kept) on the agent's next message, like a protocol change,
never with an open task. All or nothing: choosing connectors one by one is not offered. A Manager
never gets them: the route answers 409 `manager-connectors-off`, the claim says `0`, and the runner
keeps them off for that profile whatever it is told.

## 7a. Model

Chosen at create (`acpAgent.model`, the form offers Sonnet 5.5 — default —, Opus 5.5 and Fable 5.2; ACP agents run the Claude Code bundled with the adapter's SDK — 2.1.326 in claude-acp-0.108.0 — not the image's CLI) and changed with `PATCH /api/acp/agents/:name {model}` (stored in `acp_agents.model`, nothing restarted). The backend sends the requested model with every claim (`X-ST-Model`); the runner switches the live ACP session with the adapter's own `session/set_config_option {configId: "model"}` while idle (a running message finishes on its model) and again after every adapter (re)start — on a resume claude-agent-acp would otherwise go back to the launch-time `ANTHROPIC_MODEL` — and reports the adapter's answer (`POST /runner/model`, memory only; `/agents` → `modelApplied`); the adapter matches ids loosely, so a row that does not name the requested family and version is reported as an error, never as applied.

## 8. Setup

1. **Backend env.** Every `ACP_*` knob, with its default, is in `.env.example` → «ACP agents»
   (the source of truth; `docker-compose.yml` forwards each of them). Three more are read by the
   code but not forwarded by compose, so under compose they keep their defaults: `ACP_RUNTIME_DIR`
   (`<WORKSPACE_ROOT>/.acp-runtime`, the same path on host and backend), `ACP_BACKEND_URL`
   (`http://st-backend:<PORT>`, how runners reach the backend over the sessions network) and
   `ACP_WATCHDOG_MS` (30000, the runner liveness check period). `ACP_ACCESS_PROBE` and
   `ACP_RUNNER_SRC` are read too, and not forwarded either: they are test and lab seams, not knobs.

2. **Install an adapter** once per version:

   ```bash
   docker run --rm -u 0 -v $WORKSPACE_ROOT:$WORKSPACE_ROOT -v $PWD/acp-runtime:/src:ro \
     --entrypoint bash shared-terminal-session /src/install.sh $WORKSPACE_ROOT/.acp-runtime 0.108.0
   ```

3. **Restart the backend.** Migrations run at boot (`migrateDb()`); before deploying a release that
   adds one, run the release gate ([DEPLOYMENT.md → Release gate](./DEPLOYMENT.md#release-gate-a-migration-against-the-real-data-on-the-host)).

4. **Create an agent session:** the New session form's agent fields (name, project, runtime), or `POST /api/sessions` with
   `acpAgent: {name, model?, runtime?, projectId?}`. The name is `[a-z][a-z0-9-]{1,31}`, unique per
   owner; `owner`, `system` and `all` are reserved.

5. **Log the agent in** (§7).

## 9. Operation and recovery

- **Idle runners wait in the claim.** A slot with nothing to claim sends `wait: true`; the backend holds
  the answer (≤ 20 s) until something may make a message claimable — any change of a message
  of its agent (queued, started by another slot, ended, back to pending), its agent's row (model, effort,
  slots, parallel conversations), or, with the backend at `ACP_MAX_RUNNING`, any run that ended — then claims again, and waits on if it got nothing (a change of what the answer says — model, effort, slots — answers at once; `X-ST-Waited: 1`). A wait that runs out
  claims nothing: the runner's next claim, sent at once, is the check. So an idle slot costs one claim
  every 20 s, a claim with nothing queued is one `SELECT` that reads 0 rows, and a missed wake costs at most 20 s, never a message. A slot
  whose session a task holds does not wait (what frees it is local). While waiting the runner counts
  as seen; a runner that left gets nothing claimed for it; shutdown answers every waiting claim and, from then on, no claim takes a message.
- **Launch.** On every container start and at backend boot, the backend `docker exec`s the runner
  under `flock -n` inside a restart loop: two runners for one agent cannot run.
- **Backend upgrade.** The new runner file is in place before the backend listens, but a runner that was
  waiting asks first and looks at its file after. So a claim names its `contract` (`CONTRACT` in
  `runner.mjs`, `RUNNER_CONTRACT` in `routes/acp.ts`; raise both when an answer changes meaning) and any
  other gets an empty 204: an idle runner finds the new file within 2 s, its loop relaunches it 3 s
  later, and the messages wait for it as `pending`. What this does not cover: a message `running` across the
  upgrade keeps the credential its session was opened with (its `st` may be refused until it ends), and
  a slot **held** by a process (`heldBy`) is not replaced while it lives — the messages of that key wait
  until it ends or the session is restarted. Before an upgrade that raises the contract: nothing
  `running` and `heldBy` empty in `GET /agents`.
- **Watchdog.** Every `ACP_WATCHDOG_MS`, each running agent's loop is checked through its processes
  (one Docker inspect by container name and one indexed read of the agent's running slots). Only a loop **proven dead** is relaunched; silence is never taken as death, a probe
  that cannot answer does nothing, and a runner alive without its loop is left alone (logged once). A
  runner that is alive but stuck is not detected. The same probe also runs between ticks (#375) when a
  message is queued for a key pinned (affinity) to a slot that runs nothing and has no claim in flight —
  at most one probe at a time per agent and one every 10 s: a dead loop there is relaunched at once
  instead of the key waiting for the tick with another slot free; a live one is left alone.
- **Adapter gone.** If the adapter exits mid-message, the message becomes `uncertain` and the runner
  exits; the loop restarts it and the adapter with it.
- **Session gone from the adapter.** If the Claude process behind an idle session dies, claude-agent-acp
  evicts the session and answers the next `session/prompt` with `-32002` (`sessionNotFound`, before the
  turn is queued): nothing ran, so the message goes back to `pending` and the next claim reopens the
  session (`session/resume`). Once per message: refused the same way right after the reopen, it is
  `uncertain` with the note. Any error after the turn started stays `uncertain`.
- **Tasks belong to their session.** Leaving a session (close, switch, loss) drops its open tasks. A
  `turn` task the adapter opens with no message running (e.g. after the message settled) blocks no
  message and does not hold the session. A task that spawns while a claim is in flight and holds the
  session sends the claimed message of another session back to `pending`.
- **Continuity.** The runner's state is in the workspace (`~/workspace/.st/acp`: ACP session id, one
  event log per message), so it survives runner, container and backend restarts and a container
  re-creation; the runner resumes the same ACP session (same context) and settles an interrupted
  message from its log — re-posting a result whose answer was lost, releasing one that never reached
  the prompt, `uncertain` otherwise. A restored database gives again ids whose logs the workspace still
  has, so the log's `prompt` line carries the message's `created_at`: a log whose last one names another
  is another message's — nothing of it is applied, and it is kept as `m-<id>.other-<time>.ndjson`. A log
  with a line that does not parse is `uncertain`: the line is never skipped.
- **Logs:** `/tmp/st-acp-runner.log` (slot 1) and `/tmp/st-acp-runner-<k>.log` (slot k) in the container (a runner that starts with its log past 16 MiB keeps one previous copy, `.1`); backend lines prefixed `[acp]`. Per-message event logs (`workspace/.st/acp/log/m-<id>.ndjson`) untouched for 30 days are removed by slot 1 at start, except a message still `running` in any slot (its log decides how an interruption is judged). At the same start it removes the first-level entries of `/tmp/st-tmp` (where the protocol puts an agent's temporary files) with nothing modified for 7 days anywhere inside, except an open work's (its worktree is still in the checkout) and a running message's; nothing is followed (a symlink is removed as a link), a failure is only logged, and the log line says how many entries and bytes went (`acp-runtime/prune.mjs`, #539).
- **Backup & restore** include the whole database and the
  workspace (with the runner state). Restored sessions come back stopped; on their next start the
  runner settles whatever was `running`.
- **Deleting.** A soft delete keeps the agent (restartable) and what the person sent it (a `/start`
  takes it up), but answers OTHER AGENTS' requests to it with the unfinished reply above instead of
  leaving their senders waiting for ever (`onTerminated`, on every DELETE, idempotent): a pending one
  ends `failed`; a running one (its container was killed mid-turn) is told `uncertain` now but stays
  `running`, so a `/start` recovers it like any cut — `uncertain` plus the report in its session,
  which closes the orphan turn (never the next message) — with no second notice; its open questions
  are orphaned.
  A hard delete of an agent's session:
  - closes what was queued or running for it as `failed`, and agents that had asked it something get
    the unfinished reply above;
  - orphans its open questions;
  - makes its token stop working;
  - frees its name for a new agent.
- **Re-creating** an agent's container (soft delete + start) keeps the read-only runtime mount; the
  watchdog launches the runner in the new container, which resumes the same ACP session.
- **Evidence.** The two items above are covered by the backend's unit tests (real SQLite, faked
  Docker). Their real-Docker check, `experiments/acp-agents/acp-r8-docker-check.mjs` (lab only,
  `LAB=1`, disposable sessions), has not been run yet and covers the hard delete only: treat the
  container side of a re-creation (mount in the new container, one runner, resumed ACP session) as
  unverified.
- **Stopping an agent.** Stop its session: no runner lives while the container is down.

## 10. Known limitations

- Claude is the only adapter tested. Codex, Pi, OpenCode and others are planned, not implemented.
- The runner sets `bypassPermissions`: the container is the sandbox, the workspace is not protected
  from the agent ([SECURITY.md](./SECURITY.md#acp-agents)).
- A process kept with `st keep` is not tracked once its session closes (it dies with the adapter).
- The re-send of `[st-contexto]` after a compaction (§3b) depends on the adapter saying so: the tool
  call titled «Compact conversation» or `_meta.jetbrains.air.contextCompaction` (claude-agent-acp
  0.108.0). An adapter upgrade checks that one of the two still arrives.
- Activity and the "needs login" state are in backend memory; after a backend restart a runner
  waiting for login reports it again within about a minute.
- A runner that is alive but stuck is not restarted automatically.
- One backend host; session containers share one Docker network (single-tenant).
- The Manager's tool limits are runtime configuration (class (b), §4k): they hold while Claude Code
  honours the hook the way the version on `MANAGER_ADAPTERS` did. What it cannot do is refused by the
  backend; its model credential is in its container like every agent's
  ([SECURITY.md → The Manager](./SECURITY.md#the-manager-8b)).
- An agent's runtime (adapter version) is fixed at creation: moving one, the Manager included, to a new
  version is re-creating it (§4k).
