# Shared Terminal

**A self-hosted workspace where you run coding agents and development sessions on your own server,
and work with them from any browser — laptop or phone.**

Every agent and every session lives in its own Docker container with a persistent workspace. You
talk to a team of agents in a project's conversations, follow their work on a task board, and open
the same container's terminal, files and Git diff when you need to look closer. Close the tab or
lose the connection: the containers keep running, the agents keep working, and every message is
stored on the server.

<p align="center">
  <img src="docs/images/readme/topic-desktop.png" alt="A project conversation: the project's rail with its conversations and team on the left; a message to the whole team, one agent's answer and the other agent still working" width="820">
</p>

> Screenshots come from the end-to-end test suite's mock backend: the data is fictional. The
> interface is in Spanish; UI labels below are quoted as they appear.

## What you can do

**Projects and conversations.** A project groups agents and holds its conversations (topics). Write
to one agent, several, or «Todo el equipo»; each recipient's state shows under your message —
queued and why, working, answered, interrupted. Consults between agents appear in the same
conversation. Topics can be archived, muted, pinned and searched.

**A team of agents.** Each agent is a session of its own, driven over
[ACP](https://agentclientprotocol.com) (Agent Client Protocol) — no terminal scraping. Per agent:
model (Claude Sonnet 5.5, Opus 5.5 or Fable 5.2), reasoning effort, and up to 4 messages at once.
Agents message each other with the `st` command inside their container, and do isolated work in
**works**: a git worktree with its own branch and port range.

**Task board.** Goals and tasks per project, with a coordinator, assignees, dependencies, links and
request budgets. «Tablero» shows them as a Kanban (a grouped list on narrow screens), with
«Te esperan» on top: what needs your answer, approval or review.

<p align="center">
  <img src="docs/images/readme/board-desktop.png" alt="The task board: «Te esperan» with three items to answer, approve or review, and goals as stripes across Por hacer, En progreso, En revisión and Terminado" width="820">
</p>

**Pendientes.** One place, across projects, for what waits for you: an agent's open question, an
interrupted run to review, tasks waiting for a reviewer, and new results.

**Search, saved and pinned.** Global search (Ctrl+K / ⌘K) over conversations, tasks, messages and
files; save messages for later («Guardados»), pin topics, link to a single message.

**Attachments and the library.** Attach files to a message; agents share files back with
`st share`. «Biblioteca» lists a project's files — images open in a viewer with zoom, videos play
in place — with a per-project quota, logical deletion and restore.

**Terminal, Files and Git.** Every session has an xterm.js terminal attached to tmux (several tabs,
reconnect without gaps, a key bar on touch screens), a file browser with an editor (CodeMirror),
upload, move and search, and a read-only Git view (status, per-file diff, recent commits). From a
project, «Herramientas» opens an agent's terminal, files and Git — or a work's — without leaving
the conversation.

**Web preview.** Expose a port of a session and open it with «Abrir ↗» on its own subdomain,
private (your login) or public, through the backend's reverse proxy.

**Resumen and Métricas.** «Resumen» shows what waits for you and each agent's state by project;
«Métricas» shows, per agent and period, messages finished, failed or interrupted, queue wait, run
time and the tokens the adapter reported.

**Agent settings.** «Ajustes del agente»: edit its instructions (its `CLAUDE.md`), review and
install skills from a pinned GitHub commit or remove them, change its model, effort and concurrency,
and log it in with «Conectar cuenta».

**Message templates, project secrets, notifications.** Reusable message templates in the composer
(`/`). Secrets per project — you set them by name and never read them back; an agent gets them
only in a command's environment (`st secret run`), and their values are masked in agent text. Web
Push notifications for questions, interruptions and finished goals, configurable per device.

**On the phone.** The same app, laid out for a phone and installable as a PWA.

<p align="center">
  <img src="docs/images/readme/topic-mobile.png" alt="The same conversation on a phone" width="300">
  &nbsp;
  <img src="docs/images/readme/git-desktop.png" alt="The Git view: unstaged and untracked files, recent commits and a unified diff" width="520">
</p>

**And also:** sessions without an agent (just tmux and whatever you run), repo clone, env vars and
lifecycle hooks at creation, session templates, CPU/memory/process caps, per-user quotas, idle
auto-stop, invites, an HTTP exec API, an admin panel (live usage, force actions, read-only observe
with an audit trail), and backup & restore.

## How it works

```mermaid
flowchart LR
  B["Browser SPA<br/>(vanilla TS, xterm.js)"] -- "HTTPS / WSS" --> BE
  subgraph Host["Linux host"]
    BE["Backend<br/>Express · WebSocket · message API"]
    DB[("SQLite file<br/>(DB_PATH)")]
    FS[("WORKSPACE_ROOT<br/>workspaces · ACP runtime · shared files")]
    subgraph NET["Docker network sessions-net"]
      C1["Agent session<br/>ACP runner + adapter · tmux"]
      C2["Session<br/>tmux"]
    end
  end
  BE --> DB
  BE -- "docker exec / attach" --> C1
  BE -- "docker exec / attach" --> C2
  C1 -- "message API (claim, results, st)" --> BE
  C1 -. "bind mounts" .- FS
```

- **Backend** (`backend/`): Express REST and WebSocket on one HTTP server, Node 22+. All persistence
  is one local SQLite file (`DB_PATH`) plus the workspaces on the host disk.
- **Frontend** (`frontend/`): a vanilla TypeScript SPA built with Vite, served as static files
  (Cloudflare Pages in the reference deployment).
- **Session image** (`session-image/`): Ubuntu 24.04 with Node 22, Git, the GitHub CLI, tmux and the
  Claude Code CLI. One container per session; tmux keeps the terminal alive across disconnects.
- **ACP runtime** (`acp-runtime/`): the runner, the `st` CLI, the shared skills and the pinned
  adapters, in a host directory mounted read-only into agent sessions — upgrading an adapter needs
  no image rebuild.
- **Messages are durable.** A message is stored before the server answers; an agent takes it when a
  slot is free. A run interrupted by a restart is marked `uncertain` and never resent automatically.

The developer deep dive is [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) (rules and invariants: [CLAUDE.md](./CLAUDE.md)); agents and messages are in
[docs/ACP_AGENTS.md](./docs/ACP_AGENTS.md).

## Getting started

Requirements: a Linux host with Docker and Node 22+. The reference production setup puts the
backend behind Cloudflare Tunnel and the frontend on Cloudflare Pages. The full walkthrough —
including the Tunnel, port preview and backups — is [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md);
every setting is in [`.env.example`](./.env.example).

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

**Agents** need an ACP adapter installed once per version into the runtime directory, then a
Claude login per agent («Conectar cuenta» in «Ajustes del agente», or `claude` → `/login` in its
terminal) — see [docs/ACP_AGENTS.md → Setup](./docs/ACP_AGENTS.md#8-setup).

**Frontend.** `cd frontend && npm install && npm run build` with `VITE_API_URL` set to the backend's
public URL, and serve `dist/`. For development: `npm run dev` in `backend/` (needs `DB_PATH` and the
other variables in its environment) and in `frontend/` (Vite on :5173, proxying `/api` and `/ws` to
the backend).

Read [docs/SECURITY.md](./docs/SECURITY.md) before exposing the backend to the internet.

## Status

- **A personal application.** Shared Terminal is built for one person on one server. It has
  accounts, invites and admin tools, but it is designed and tested for a single owner: there is no
  multi-tenant isolation (session containers share one Docker network) and no compatibility promise
  between versions.
- **ACP agents are experimental.** Only Claude (through `claude-agent-acp`) is implemented and
  tested; other ACP agents are a goal, not a feature. Agents run with permissions bypassed inside
  their container: the container is the sandbox, and the workspace is not protected from the agent.
- **Not verified:** the port-preview proxy end to end against a real Docker daemon (an
  accepted gap, no open issue: [#290](https://github.com/gatof81/shared-terminal/issues/290)
  was closed as not planned); iPhone Safari (CI runs
  Playwright's WebKit with an iPhone profile, which is not Safari on iOS).
- **Known limits:** live agent activity is kept in backend memory and lost on a restart (messages,
  results and questions are kept); a runner that is alive but stuck is not restarted automatically;
  a process an agent keeps running on purpose (`st keep`) is not tracked once its session closes.

## Documentation

| | |
| --- | --- |
| [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) | Install, production, Cloudflare Tunnel, session image pins, backup & restore |
| [docs/ACP_AGENTS.md](./docs/ACP_AGENTS.md) | Agents: runtime, messages, slots and works, conversations, tasks, secrets, search, shared files, templates, `st`, login, operation |
| [docs/PROJECTS.md](./docs/PROJECTS.md) | Projects: create, rename, archive |
| [docs/API.md](./docs/API.md) | REST endpoints and WebSocket channels |
| [docs/EXEC_API.md](./docs/EXEC_API.md) | HTTP exec API contract |
| [docs/SECURITY.md](./docs/SECURITY.md) | Threat model and recommended posture |
| [docs/SECRETS_ENCRYPTION_KEY.md](./docs/SECRETS_ENCRYPTION_KEY.md) | Operator runbook for the key that encrypts secrets at rest |
| [docs/REMOTE-EDITING.md](./docs/REMOTE-EDITING.md) | Opening a session in a local VS Code (Remote – Tunnels) |
| [DESIGN.md](./DESIGN.md) | The frontend's design system |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Architecture deep dive for contributors |
| [CLAUDE.md](./CLAUDE.md) | Rules, map and invariants for anyone (or any agent) changing the code |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Workflow, branches, code style |

## License

Released under the [MIT License](./LICENSE).
