# Shared Terminal

**A self-hosted, open-source platform where one person directs a team of specialised coding agents
that coordinate with each other, work in parallel in isolated containers, and keep working after
you close the browser.**

You give the team a goal in a project conversation. In a typical setup an architect agent splits it
into tasks, a developer implements in its own git worktree, a designer and a QA agent review, and
you approve the scope and anything sensitive. Each agent is a real, persistent Claude Code session with its own
Docker container, repository, login and memory; every message between you and them, and between
them, is stored on your server and visible in the conversation. Underneath is a web terminal: the
same container's terminal, files and Git diff are one click away, from a laptop or a phone.

<p align="center">
  <img src="docs/images/readme/topic-desktop.png" alt="A project conversation: the rail with the project's conversations and its team of four agents on the left; a message to the whole team with each recipient's state (working, queued, answered), a consult between two agents answered inline, and the replies" width="820">
</p>

> Screenshots come from the end-to-end test suite's mock backend: the data is fictional. The
> interface is in Spanish; UI labels are quoted as they appear, with a translation the first time.

## Why it exists

A single coding-assistant session works well for one task at a time. It does not scale to long
work that needs several roles. The person ends up as the message bus, copying context between
chats. Context is lost when a session ends or compacts. Nobody reviews the work independently,
because the author is also the reviewer. And two agents on the same checkout overwrite each
other's branches and ports. Shared Terminal is the infrastructure for that team: durable
messages, a shared task board, isolated workspaces and a person who decides what needs deciding.

## How it differs

| | Single-session coding assistant | Agent orchestration framework | Shared Terminal |
| --- | --- | --- | --- |
| What an agent is | One chat, one checkout | A function or graph node in your code | A long-lived session: its own container, repo, login, instructions and memory |
| How agents coordinate | Through you | A graph defined in code | Explicit messages and tasks, stored and auditable |
| Parallel work | One at a time | As the code schedules it | Up to 4 messages at once per agent; isolated git worktrees with their own branch and ports |
| Human control | Every step | Whatever the code allows | You approve scope, answer questions, set request budgets, requeue interrupted work |
| What you run | A CLI or IDE plugin | A library | A product you operate: backend, UI for desktop and phone, backups |

## How a request flows

```mermaid
sequenceDiagram
  actor P as Person
  participant B as Backend
  participant A as Architect agent
  participant D as Developer agent
  participant G as GitHub
  P->>B: message to the team
  B-->>P: stored before the server answers
  A->>B: claim when a slot is free
  A->>B: create tasks, st send @developer --work … --task …
  D->>B: claim (runs in its own worktree, branch and port range)
  D->>G: push branch, open PR
  D->>B: st wait pr N checks, then ends its turn
  B->>G: poll the PR's state
  B->>D: CI result arrives as a new message
  D->>B: task to review → its reviewer is woken (continuations on)
  A->>B: review result
  B-->>P: what waits for you: approval, a question, a merge
```

Every message is a database row before the server answers, so a closed tab or a backend restart
loses nothing. An agent takes the oldest message it may run when one of its slots is free. It
delegates with the `st` command inside its container: messages to other agents, tasks, isolated
works. It does not poll or sleep while it waits for GitHub: it declares the wait and ends its turn,
and the backend wakes it with the result. With continuations on, a task in review wakes its reviewer. The person sees all
of it in the conversation and on the task board, and is asked only for what is theirs to decide.
The step-by-step version, with the system's pieces, is [docs/HOW_IT_WORKS.md](./docs/HOW_IT_WORKS.md).

## Key capabilities

**Collaboration**
- **[Multi-agent projects and roles](./docs/ACP_AGENTS.md#5-agent--agent-the-st-cli).** A project groups agents; a role (architect, developer,
  designer, QA) is just the agent's instructions and skills. Agents message each other, consults show
  in the same conversation, and a reply comes back automatically.
- **[Tasks, hierarchy and dependencies](./docs/ACP_AGENTS.md#4c-tasks-v29-hierarchy-v45).** Epics, stories, tasks and bugs with an assignee, a
  reviewer, dependencies and links to PRs; one goal per request.
- **[Independent review](./docs/ACP_AGENTS.md#who-may-do-what).** A task's assignee can move it to review but never mark it done: only its
  reviewer, a coordinator or the person can. With continuations on, the reviewer is woken when the task goes to review.

**Execution and continuity**
- **[Sessions and containers](./docs/ARCHITECTURE.md#persistence-model).** One Docker container per session, with a persistent workspace,
  repo clone, lifecycle hooks, CPU/memory/process caps and idle auto-stop.
- **[Parallelism](./docs/ACP_AGENTS.md#3c-works-v26).** Up to 4 messages at once per agent, each in its own work (or conversation, when
  enabled); a work is a git worktree with its own branch and port range, created by the backend.
- **[Event-driven wake-ups](./docs/ACP_AGENTS.md#4h-external-waits--github-state-stage-5b5c-1019-spec-v1--adendas-12-v44-v47)** (opt-in per project). Waits on a PR's checks or merge, a workflow run or
  a deploy, read from GitHub by the backend; continuations hand an idle agent its next authorised
  task. The agent never polls: the backend wakes it when the state changes or the wait expires.
- **[Skills](./docs/ACP_AGENTS.md#2a-shared-skills-and-the-protocol-4a) and MCP.** Shared skills installed by the
  runtime and per-agent skills from a pinned GitHub commit; agents use Claude Code's own MCP support,
  registrations persist with the workspace, and an MCP form question reaches the person like any
  other question ([questions](./docs/ACP_AGENTS.md#6-questions-from-an-agent)).
- **[Memory across sessions](./docs/ACP_AGENTS.md#4i-knowledge-523-v57).** A note per task (decisions, what was discarded, next step), a project
  knowledge base with verification, and the agent's own Claude memory, readable from the UI.

**Control and safety**
- **[Human in the loop](./docs/ACP_AGENTS.md#6-questions-from-an-agent).** An agent's question becomes a form in the conversation; scope approval,
  request budgets per task and goal, and interrupted runs that only you can requeue.
- **[Security](./docs/SECURITY.md#acp-agents).** The container is the sandbox; project secrets are used by name, injected only into a
  command's environment and masked in agent text; read (observe) and write (operate) are separate
  permissions.
- **[Recovery](./docs/ACP_AGENTS.md#9-operation-and-recovery).** A run cut by a restart is marked `uncertain` and never resent automatically;
  container [teardown is fail-closed](./docs/ARCHITECTURE.md#delete-semantics); backup and restore of the database and workspaces.
- **[Metrics](./docs/ACP_AGENTS.md#3-messages).** Per agent and period: messages finished, failed or interrupted, queue wait, run time
  and the tokens the adapter reported.

## Engineering decisions

- **[One SQLite file, a stateless backend](./docs/ARCHITECTURE.md#notes-on-the-database).** One process, one database file, nothing else to run;
  every claim and budget check is a single conditional statement; migrations are append-only.
- **[ACP, not terminal scraping](./docs/ACP_AGENTS.md#1-model).** Agents are driven over the [Agent Client Protocol](https://agentclientprotocol.com):
  structured messages, questions and usage instead of parsing a TTY.
- **[The container is the sandbox](./docs/SECURITY.md#acp-agents).** Agents run without permission prompts inside an unprivileged
  container; the boundary is the container, stated as such.
- **[Git runs only inside the container](./docs/SECURITY.md#git-changes-view).** A repository's config can turn `git status` into code
  execution, so the host never runs git on a workspace.
- **[No frontend framework](./DESIGN.md).** Vanilla TypeScript, Vite and xterm.js; the DOM is built with
  `textContent`, never `innerHTML`.

## The interface

- **Conversations** per project: write to one agent, several, or «Todo el equipo» (the whole
  team); each recipient's state shows under your message (queued and why, working, answered,
  interrupted).
- **«Tablero»** (board): goals and tasks as a Kanban, with «Te esperan» (waiting for you) on top.
- **«Pendientes»** (inbox): across projects, questions, interruptions and reviews that wait for you.
- **«Herramientas»** (tools): an agent's or a work's terminal, files and Git without leaving the
  conversation. Terminal on tmux with reconnect, a file editor, a read-only Git view.
- **«Biblioteca»** (files shared by agents), **«Conocimiento»** (knowledge), global search, saved
  messages, message templates, web preview of a session's ports, Web Push, and a phone layout
  installable as a PWA.

<p align="center">
  <img src="docs/images/readme/board-desktop.png" alt="The task board: «Te esperan» (waiting for you) with a question to answer and a task to approve, and goals as stripes across the columns" width="560">
  &nbsp;
  <img src="docs/images/readme/topic-mobile.png" alt="The same conversation on a phone: each recipient's state under the message to the team" width="220">
</p>
<p align="center">
  <img src="docs/images/readme/inbox-desktop.png" alt="«Pendientes» (inbox) over a conversation: a task awaiting approval, two request budgets used up, and an interrupted run with its report" width="400">
  &nbsp;
  <img src="docs/images/readme/tools-desktop.png" alt="«Herramientas» (tools): an agent's terminal opened from the project, with a test run, next to its Files and Git tabs" width="400">
</p>

## Getting started

Requirements: a Linux host with Docker and Node 22+. The reference setup puts the backend behind
Cloudflare Tunnel and the frontend on Cloudflare Pages. The full walkthrough is
[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md); every setting is in [`.env.example`](./.env.example).

```bash
git clone https://github.com/gatof81/shared-terminal.git && cd shared-terminal
# 1. Configuration: DB_DIR, JWT_SECRET, SECRETS_ENCRYPTION_KEY (openssl rand -base64 32)
cp .env.example .env
# 2. Directories (local disk; the backend never creates the database directory)
sudo install -d -m 0700 /var/lib/shared-terminal/db          # = DB_DIR
sudo mkdir -p /var/shared-terminal/workspaces                 # = WORKSPACE_ROOT
# 3. Session image — first install only, while no session exists.
#    Every later rebuild goes through the gated script: scripts/build-session-image.sh
docker build -t shared-terminal-session ./session-image
# 4. The shared network for session containers (compose does not create it)
docker network create sessions-net
# 5. The database (first install only; refuses an existing file), then the backend
docker compose build app
docker compose run --rm app npm run -s db:init
docker compose up -d --build                                  # http://localhost:3001
```

**Agents** need an ACP adapter installed once per version into the runtime directory, then a Claude
login per agent («Conectar cuenta», connect account, in «Ajustes del agente», agent settings) — see
[docs/ACP_AGENTS.md → Setup](./docs/ACP_AGENTS.md#8-setup). **Frontend:** `cd frontend && npm install
&& npm run build` with `VITE_API_URL` set to the backend's public URL, and serve `dist/`.

Read [docs/SECURITY.md](./docs/SECURITY.md) before exposing the backend to the internet.

## Status and limitations

- **A personal application.** Built for one person on one server: there is no multi-tenant
  isolation (session containers share one Docker network) and no compatibility promise between
  versions.
- **Agents are Claude only.** The runtime speaks ACP, but only Claude (through `claude-agent-acp`)
  is implemented and tested. Agents run with permissions bypassed inside their container: the
  workspace is not protected from the agent. GitHub waits and continuations are off by default and
  turned on per project.
- **Not verified:** the port-preview proxy end to end against a real Docker daemon; iPhone Safari
  (CI runs Playwright's WebKit with an iPhone profile, which is not Safari on iOS).
- **Known limits:** live agent activity is kept in memory and lost on a backend restart (messages,
  results and questions are kept); a runner that is alive but stuck is not restarted automatically;
  token counts miss what an agent does after a background task's notification
  ([ACP_AGENTS.md §3](./docs/ACP_AGENTS.md#3-messages)). The rest:
  [ACP_AGENTS.md → Known limitations](./docs/ACP_AGENTS.md#10-known-limitations).

## Case study

[docs/CASE_STUDY.md](./docs/CASE_STUDY.md) measures how this repository was built by its own agent
team. Counted on 2026-12-22: 626 of the 659 pull requests opened since 2026-11-17 merged, and 102 of
the 103 commits on `main` since 2026-12-11 credited to an agent.
The same instance is also used for other projects of the same operator, which the case study does not
measure.

## Roadmap (unreleased)

Not features yet: other ACP agents (Codex, OpenCode and others); an isolated browser for agents to
check their own UI changes (phase 1 merged, not released); a personal manager agent: a read-only
assistant across the person's projects that reports what changed and what waits for them; context and request-budget tuning from measured runs.

## Documentation

| For users and operators | |
| --- | --- |
| [docs/HOW_IT_WORKS.md](./docs/HOW_IT_WORKS.md) | The collaboration model, for someone new to the project |
| [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) | Install, production, Cloudflare Tunnel, session image pins, backup & restore |
| [docs/ACP_AGENTS.md](./docs/ACP_AGENTS.md) | The agents' contract: messages, slots, works, tasks, waits, secrets, knowledge, `st` |
| [docs/SECURITY.md](./docs/SECURITY.md) | Threat model and recommended posture |
| [docs/PROJECTS.md](./docs/PROJECTS.md) · [docs/API.md](./docs/API.md) · [docs/EXEC_API.md](./docs/EXEC_API.md) | Projects, REST and WebSocket API, HTTP exec API |
| [docs/SECRETS_ENCRYPTION_KEY.md](./docs/SECRETS_ENCRYPTION_KEY.md) · [docs/REMOTE-EDITING.md](./docs/REMOTE-EDITING.md) | The secrets key runbook; a session in a local VS Code |

| For contributors | |
| --- | --- |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Architecture deep dive |
| [CLAUDE.md](./CLAUDE.md) | Rules, map and invariants for anyone (or any agent) changing the code |
| [DESIGN.md](./DESIGN.md) | The frontend's design system |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Workflow, branches, code style |

`docs/design/` holds internal design notes in Spanish: the working history of each stage, not
reference documentation.

## License

Released under the [MIT License](./LICENSE).
