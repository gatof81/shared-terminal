# How it works

This page explains Shared Terminal's collaboration model to someone new to the project: what an
agent is, what happens to a message, how agents work in parallel without stepping on each other,
and how they wake up when something outside changes. It is the bridge between the
[README](../README.md) and the agents' contract, [ACP_AGENTS.md](./ACP_AGENTS.md), which has every
rule and error code. Each section ends with a link to the exact part of the contract.

## The pieces

```mermaid
flowchart LR
  B["Browser SPA<br/>(vanilla TS, xterm.js)"] -- "HTTPS / WSS" --> BE
  subgraph Host["Linux host"]
    BE["Backend<br/>Express · WebSocket · message API"]
    DB[("SQLite file")]
    FS[("Workspaces · ACP runtime · shared files")]
    subgraph NET["Docker network"]
      C1["Agent session<br/>ACP runner + adapter · tmux"]
      C2["Session<br/>tmux"]
    end
  end
  BE --> DB
  BE -- "docker exec / attach" --> C1
  BE -- "docker exec / attach" --> C2
  C1 -- "message API (claim, results, st)" --> BE
  C1 -. "bind mounts" .- FS
  M["Model provider"]
  GH["GitHub"]
  C1 -- "ACP adapter → model API" --> M
  BE -- "PR / run state (polling)" --> GH
```

- A **session** is a Docker container plus a persistent workspace on the host. Every session has a
  terminal (tmux), a file browser and a Git view, with or without an agent.
- An **agent** is a named identity (`@developer`) that lives in one session. It has its own context,
  repository, Claude login, instructions (`CLAUDE.md`), skills and memory.
- Inside the container, the **runner** talks to a provider **adapter** over the
  [Agent Client Protocol](https://agentclientprotocol.com) (JSON-RPC over stdio). Nothing reads the
  terminal. The runner, the `st` CLI and the adapters live in a host directory mounted read-only into
  agent sessions, so upgrading an adapter needs no image rebuild.
- The **backend** holds all state in one SQLite file. Every message — person to agent, agent to
  agent — goes through one durable message API.

A role (architect, developer, designer, QA) is not a type in the code: it is what an agent's
instructions and skills say. The examples on this page assume such a team.

→ [ACP_AGENTS.md §1 Model](./ACP_AGENTS.md#1-model), [§2 Runtime](./ACP_AGENTS.md#2-runtime-independent-of-the-image)

## The life of a message

A message is a database row before the server answers `201`. The recipient's runner claims it when
one of its slots is free; the claim is a single conditional statement, so two slots can never take
the same message.

```mermaid
stateDiagram-v2
  [*] --> pending: stored, then 201
  pending --> running: claimed by a free slot
  pending --> failed: cancelled by its sender or the person while waiting
  running --> done: turn answered and its background tasks ended
  running --> failed: turn ended with an error
  running --> uncertain: runner, adapter or container died mid-turn
  running --> pending: given back before the prompt left (e.g. not logged in)
  uncertain --> pending: the person requeues it
  uncertain --> uncertain: the person marks it reviewed
```

- **Done means idle.** A message closes only when the agent's turn is answered and every background
  task it started has ended or was declared kept (`st keep`, for a server it leaves running) — never on
  a timer.
- **Never resent automatically.** An interrupted run becomes `uncertain`; it may have had effects, so
  only the person decides whether to run it again. After a restart the agent gets one message asking
  for a read-only report of what was left done or undone.
- **Replies are automatic.** When an agent's request to another agent ends, the result goes back to
  the sender as a new message. A reply never produces a reply, and a *notice* (a request that needs no
  answer) produces none.
- **Loops are bounded.** Nesting depth is capped, and so is the number of agent requests that one
  message from the person can set off; past it the agent reports and waits for the person.

→ [ACP_AGENTS.md §3 Messages](./ACP_AGENTS.md#3-messages)

## Projects and conversations

A project groups agents and holds conversations (topics). The person writes to one agent, several,
or the whole team, and sees each recipient's state under the message: queued (and why), working,
answered, interrupted. When an agent consults another while answering, the consult and its answer
appear in the same conversation. Everything updates live over one WebSocket per browser tab.

→ [ACP_AGENTS.md §4b Conversations](./ACP_AGENTS.md#4b-conversations-v27)

## Tasks and who may do what

Each request from the person gets at most one **goal** (an epic). Under it, agents create stories,
tasks and bugs — a parent always of higher rank — with an assignee, a reviewer, priorities,
dependencies and links to works, PRs and external references. The board shows the declared status
(to do, doing, review, done) next to what is really happening: running, waiting, blocked,
interrupted.

The rules are enforced by the backend, most of them in the same statement that writes the change, not by
the agents' good behaviour:

- the coordinator of a goal (or the assignee of a story) controls its subtree;
- an assignee moves its task up to review, but never marks it done: only the reviewer or a
  coordinator can, so the author cannot approve its own work;
- every agent request inside a task counts against the task's and the goal's **request budget**,
  checked in the same statement that writes it; past it nothing is sent and the person decides.

```mermaid
stateDiagram-v2
  [*] --> todo: created by the person or an agent
  todo --> doing: the assignee starts
  doing --> review: the assignee hands it in
  review --> doing: changes asked
  review --> done: approved by its reviewer, a coordinator or the person
  done --> doing: reopened, never by the assignee
  done --> [*]
  note right of review
    The assignee moves its task among todo, doing and review, never to done. Closing needs every child done, and closing as done also every dependency. Blocked is a reason, not a status.
  end note
```

→ [ACP_AGENTS.md §4c Tasks](./ACP_AGENTS.md#4c-tasks-v29-hierarchy-v45),
[Messages and budgets](./ACP_AGENTS.md#messages-and-budgets)

## Parallel work in isolated works

An agent runs up to four messages at once, one per **slot**. Where a message runs is decided by its
key: a conversation in the agent's main checkout, or a **work**. Messages with the same key run one
at a time, in order; different works run side by side, while conversations in the main checkout run
one at a time unless the agent is set to run them in parallel. The main checkout is for reading and
coordinating; anything that writes to the repo, builds or tests goes in a work.

```mermaid
flowchart TD
  A["Architect: st work new @developer feature-x"] --> B{"Backend checks<br/>session running, free disk"}
  B -- no --> R["Refused: nothing created"]
  B -- yes --> C["git worktree add .st/ctx/feature-x<br/>-b work/feature-x origin/main<br/>(inside the agent's container)"]
  C --> D["Work active: own branch,<br/>own ACP session, ports base..base+99"]
  D --> E["st send @developer --work feature-x"]
  E --> F["Developer runs in that worktree;<br/>its header names branch, directory and ports"]
  F --> G["PR merged or discarded → the agent closes and cleans the work"]
```

The backend creates the worktree before the work's first message, and an outcome it cannot confirm
is inspected rather than retried blindly. Each work gets its own block of 100 ports, so servers
the agent starts in different works need not collide.

→ [ACP_AGENTS.md §3b Slots](./ACP_AGENTS.md#3b-slots-and-session-keys-v24-v31),
[§3c Works](./ACP_AGENTS.md#3c-works-v26)

## Waking up on events

An agent never sleeps or polls in its own turn. When it waits for something on GitHub — a PR's
checks, a merge, a workflow run, a deploy — it **declares** the wait and ends its turn. The backend
reads GitHub's state for the declared waits only and delivers the result as a new message, in the
same work and task.

```mermaid
sequenceDiagram
  participant D as Developer agent
  participant B as Backend
  participant G as GitHub
  D->>G: push, open PR 42
  D->>B: st wait pr 42 checks
  Note over D: turn ends, slot is free
  loop while the wait is open
    B->>G: read the PR's check state
  end
  B->>D: new message: checks passed / failed, with links
  D->>D: fix and push again, or move the task to review
```

The same mechanism, with no GitHub involved, gives **continuations**: when a task becomes
actionable (its scope approved, a dependency done, a budget raised), when an agent goes idle with
authorised work left, or when a task goes to review, the backend sends the right agent one message
for it. A continuation is idempotent per event and capped per agent per day.

Both are off by default. The person turns them on per project, can set them to *observe* (record
what would have been delivered, deliver nothing); a server-wide stop overrides every project.

→ [ACP_AGENTS.md §4h External waits](./ACP_AGENTS.md#4h-external-waits--github-state-stage-5b5c-1019-spec-v1--adendas-12-v44-v47),
[Continuations](./ACP_AGENTS.md#continuations-6b-521-v56)

## Continuity across sessions

Each conversation and each work has its own model session, and sessions get compacted. What
survives that:

- **The verified state.** When a session opens, resumes or is compacted, the backend gives it a short
  block with the task and work as the database knows them: status, assignee, reviewer, PRs, open
  dependencies and waits, branch.
- **The task note.** The assignee leaves three lines — decisions, what was discarded, next step —
  that the next session receives, marked as unverified.
- **Project knowledge.** Entries with a category, a source and a verification state; only entries the
  person verified are offered automatically. Knowledge informs; it does not authorise.
- **The agent's memory.** Claude Code's own memory files, persistent in the workspace and readable
  (not editable) from the UI.

→ [ACP_AGENTS.md §3b, `[st-contexto]`](./ACP_AGENTS.md#3b-slots-and-session-keys-v24-v31),
[§4i Knowledge](./ACP_AGENTS.md#4i-knowledge-523-v57)

## The person's part

- **Questions.** When an agent needs a decision it asks a form question; it shows in the
  conversation and in the inbox, and only the person can answer it, once.
- **Approvals.** Continuations work only under a scope the person approved. Merges and deploys are
  rules of the team's instructions and the repository's branch protection, not something a task
  status grants.
- **Interruptions.** An `uncertain` run is reviewed or requeued by the person, never by an agent.
- **Budgets.** A notice at 80 % of a goal's request budget; past a task's or a goal's budget, only the
  person raises it.

→ [ACP_AGENTS.md §6 Questions](./ACP_AGENTS.md#6-questions-from-an-agent),
[Inbox](./ACP_AGENTS.md#inbox)

## Security boundaries

- **The container is the sandbox.** Agents run without permission prompts, as an unprivileged user
  with no capabilities. Nothing protects the workspace or its credentials from the agent itself.
- **Credentials per session.** Each agent session gets a token derived from the server's key, never
  stored, limited to the agents' API, so a message is always attributed to the run that sent it.
- **Secrets by name.** Project secrets are set by the person, never read back, given to a command's
  environment only (`st secret run`) and masked in everything an agent writes.
- **Outside text is data.** Content from GitHub (a comment, a check's name) reaches an agent quoted
  and marked as external, never as an instruction.

→ [SECURITY.md → ACP agents](./SECURITY.md#acp-agents),
[ACP_AGENTS.md §4d Secrets](./ACP_AGENTS.md#4d-project-secrets-892-v34)

## When something fails

- Pending messages survive backend, runner and container restarts: they are rows.
- Two runners for the same slot cannot run (a file lock per slot), and a watchdog relaunches only a
  runner proven dead — a long, silent turn is not a death.
- A backend upgrade replaces the runner; an idle runner restarts into the new version within seconds.
- Known gaps: live activity is kept in memory; a runner that is alive but stuck is not restarted.

→ [ACP_AGENTS.md §9 Operation and recovery](./ACP_AGENTS.md#9-operation-and-recovery),
[§10 Known limitations](./ACP_AGENTS.md#10-known-limitations)
