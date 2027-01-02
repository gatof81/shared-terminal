# Deployment

This guide covers running shared-terminal locally for development and deploying it for production. The architecture is split: the backend runs on a self-hosted Linux box (typically behind Cloudflare Tunnel), the frontend is a static Vite build deployed to Cloudflare Pages, and all session/user metadata lives in one local SQLite file on the backend's host.

For the security posture you should adopt before exposing the backend to the public internet, read [SECURITY.md](./SECURITY.md) — that's load-bearing, not optional.

## Quick Start (Development)

### Prerequisites

- Node.js 22+
- Docker
- Git

### 1. Clone and install

```bash
git clone https://github.com/gatof81/shared-terminal.git
cd shared-terminal

# Backend
cd backend && npm install && cd ..

# Frontend
cd frontend && npm install && cd ..
```

### 2. The database directory

The database is one SQLite file on the backend's host, in its own directory:
local disk (never NFS or another network mount), outside `WORKSPACE_ROOT`.

```bash
sudo install -d -m 0700 /var/lib/shared-terminal/db   # = DB_DIR in .env
```

Neither Docker nor the backend creates it: a missing directory or file stops the
start instead of looking like an empty install. The file itself is created once,
after the image is built (see below), with `npm run db:init`. Outside Docker set
`DB_PATH` to the file's absolute path (`cd backend && npm run build && DB_PATH=… npm run db:init`).

While the backend runs, only processes of its image may open the file (the server
and its command-line tools): never `sqlite3`, `python3` or `cp` on the live file.

### 3. Configure environment

```bash
cp .env.example .env
# Fill in DB_DIR, JWT_SECRET and SECRETS_ENCRYPTION_KEY
```

### 4. Build the session image

```bash
docker build -t shared-terminal-session ./session-image   # first install only: no session exists yet
```

On a host that already has sessions, **never** run that line: use
`scripts/build-session-image.sh` (or `cd backend && npm run docker:build-session`),
which gates on `images:pins` before the build and again right before moving
the tag (see "Session image pins" below).

### Session image pins (incident 2026-11-03, `backend/src/imagePins.ts`)

On Docker 29 with the containerd image store, moving a tag (a rebuild of
`shared-terminal-session`) removes the image it left **at once, even while
containers run on it**. Every image a session container uses therefore carries
`shared-terminal-session-pin:<64-hex image id>`:

- **Creates are protected or do not happen.** `spawn` resolves the tag to an
  immutable id once, pins and verifies that id, and creates the container
  from the id (never the tag); afterwards it checks the container runs exactly
  that id and the pin still names it — else the never-started container is
  removed. A pin that cannot be established (the image vanished between
  resolve and pin, a daemon error, a pin that does not land) fails the spawn:
  **no container is created**.
- **Boot pass** (each backend start): pins the image of every session
  container that still exists — running or stopped — and logs the gate: each exception used, each unused exception, and every
  NEW missing image as an error. Idempotent: the pin name is derived from the
  id.
- **The gate** — `docker compose exec app npm run images:pins` — exits 0 (GO)
  only when protection is on, the exceptions file is valid, and every session
  container's image is pinned or excepted by its exact pair. Anything else is
  NO-GO (exit 1). Run it before any rebuild, prune or deploy.
- **Historical exceptions**: images already lost before this protection
  existed cannot be pinned. List each as an exact pair in
  `<WORKSPACE_ROOT>/.st-image-pins/exceptions.json` (override:
  `SESSION_IMAGE_PIN_EXCEPTIONS`). The directory and file must be root-owned
  and not group/world-writable (`install -d -m 755 -o root -g root`, file
  `0644 root:root`); they sit outside every session's mounts. Format (strict:
  exactly these keys, full ids, no wildcards, no duplicates):

  ```json
  {"version": 1, "exceptions": [
    {"containerId": "<64 hex>", "imageId": "sha256:<64 hex>", "name": "st-…",
     "reason": "…", "incident": "2026-11-03 containerd rebuild",
     "approvedBy": "…", "approvedAt": "2026-11-04T…Z"}
  ]}
  ```

  A missing image of a container NOT listed by its exact pair — a new loss,
  or a new container on an old lost image — keeps the gate NO-GO. An
  unreadable, malformed or unprotected file makes the gate NO-GO (never "no
  exceptions"). Nothing ever removes an exception, a tag or an image
  automatically; unused exceptions are reported for the operator to review.
- **`SESSION_IMAGE_PINS=off`** (kill switch): creates still use the resolved
  immutable id, without a pin; every create and every boot logs that images
  are UNPROTECTED, and the gate is **NO-GO** for as long as it is off.
- **Cleanup**: `images:pins -- prune` (dry run) lists pins no container
  uses. **Removal is disabled in this version** (`prune --write` exits 2
  whatever the flags): a spawn pins before it creates, so a fresh pin has no
  container yet, and a separate process cannot prove the backend is not
  creating. Orphan pins only cost disk; cleanup is postponed until removal
  can exclude creates (the library already re-reads the tag's target and
  the containers right before each untag).
- **Not protectable from here**: a hand-typed `docker build -t
  shared-terminal-session`, `docker tag` onto that name, `docker rmi -f` of a
  pin, `docker image prune -a` of an image no container uses, another tool's
  build, and an image lost before its first pin. The project's own build paths
  go through the gate: `scripts/build-session-image.sh`, `npm run
  docker:build-session` (calls it), and `docker compose build session-image`
  (produces only `shared-terminal-session:candidate`, never used by the
  backend; build with the script instead).
- **Docker API needs**: spawns call the images API
  (inspect + tag) before every create; with the docker-socket-proxy shape
  (SECURITY.md) the proxy must grant `IMAGES: 1`, or every create fails.
  The `images:pins` CLI honours `DOCKER_HOST` like the backend.

### 5. Create workspace directory

```bash
sudo mkdir -p /var/shared-terminal/workspaces
sudo chown $USER /var/shared-terminal/workspaces
```

### 6. Start dev servers

`npm run dev` does not read `.env` (tsx has no dotenv loader): export what
the backend needs in the shell that runs it, and create the database once
(as a non-root dev user, own the directory first: `sudo chown $USER /var/lib/shared-terminal/db`).

```bash
# Terminal 1: Backend — runs migrateDb() on the database at DB_PATH at every start
cd backend
export DB_PATH=/var/lib/shared-terminal/db/db.sqlite      # inside DB_DIR
export SECRETS_ENCRYPTION_KEY=<the value from .env>      # openssl rand -base64 32
export JWT_SECRET=<the value from .env>
export WORKSPACE_ROOT=/var/shared-terminal/workspaces
npm run build && npm run db:init                         # first time only; refuses an existing file
npm run dev

# Terminal 2: Frontend
cd frontend && npx vite
```

Open http://localhost:5173 — on first visit you'll be prompted to create an account.

## Production Deployment

### Backend (Docker Compose)

```bash
# Copy and edit environment variables
cp .env.example .env
# IMPORTANT: change JWT_SECRET and set DB_DIR. Leave WORKSPACE_ROOT at
# /var/shared-terminal/workspaces: the backend gives Docker that path as the
# HOST source of every session's bind mount, so under compose the host path and
# the path inside the backend container must be the same.
nano .env

# Build the session image.
#  - FIRST install (no session exists yet):
docker build -t shared-terminal-session ./session-image
#  - Any later rebuild (sessions exist): NEVER the line above — it is the
#    2026-11-03 incident's mechanism. Use the gated script, with the backend
#    running (it asks it for the images:pins gate):
#      scripts/build-session-image.sh
#  (`docker compose build session-image` only produces
#   shared-terminal-session:candidate, which the backend never uses.)

# Create the shared session network (first time only). The backend and every
# session container join this network so the port dispatcher can reach a
# session's exposed ports directly by container name. Its name must match
# SESSIONS_NETWORK in .env (default `sessions-net`); the compose `networks:`
# entry declares it `external`, so compose will NOT create it for you.
docker network create sessions-net

# Create the database (first install only; refuses an existing file)
docker compose build app
docker compose run --rm app npm run -s db:init

# Build and start the backend (first install only: every later release goes
# through the deploy kit, below)
docker compose up -d --build
```

The backend will be available at `http://localhost:3001`.

> **Port exposure & the shared network.** Sessions expose ports (`config.ports[]`,
> editable live from the terminal toolbar's **Ports** button) by being reachable
> from the backend over the `sessions-net` network — the dispatcher proxies to
> `http://<container_name>:<port>` rather than publishing a host port, so
> `docker network create sessions-net` must exist before `docker compose up`.
>
> The live proxy path is not verified end to end against a real Docker daemon (only
> with a simulated proxy and a fake Docker). This is an accepted gap with no open issue
> ([#290](https://github.com/gatof81/shared-terminal/issues/290) was closed as not
> planned); the Docker-real lab run of the Etapa 5.5 (E55-T1, #1067) will cover part of it.

> **Tenancy / isolation assumption.** All session containers share `sessions-net`,
> a user-defined bridge with embedded DNS, so any container can resolve and
> connect to another by its Docker name (`st-<sessionId[:12]>`) — including ports
> the owner never declared public (those bypass the dispatcher's auth gate, which
> only guards ingress from the Tunnel, not container-to-container traffic). This
> is **not a new reachability vector**: Docker's default bridge (used before this
> version) has inter-container communication enabled by default, so containers
> could already reach each other by IP; the shared network adds name-based
> *discoverability* (session IDs are UUIDs, so names are enumerable but not
> trivially guessable). **shared-terminal assumes a single-tenant host** — every
> session belongs to operators who trust each other (the design target: a
> self-hosted box for one person or a small trusted team). Do **not** run mutually
> untrusted users' sessions on the same host without adding isolation first
> (per-session Docker networks with backend-only peering, or daemon-level
> `icc=false` plus a network policy). Hardening for a multi-tenant story is out
> of scope: an accepted risk with no open issue
> ([#291](https://github.com/gatof81/shared-terminal/issues/291) was closed as not planned).

> **Note:** the `session-image` service lives behind a `build` compose profile so
> it is only built on demand and never runs as a long-lived container. `app` does
> not depend on it at runtime — it just needs the `shared-terminal-session` image
> to exist in Docker's image store before creating sessions.

> **Claude CLI state.** The session image symlinks `~/.claude` and
> `~/.claude.json` into `<workspace>/.st/` (a self-gitignored dir), so Claude
> login, `--resume`/`--continue` transcripts and agent-seeded settings survive
> a soft delete + start. Security implications of transcripts living on the
> host: [docs/SECURITY.md → Claude CLI state at
> rest](./SECURITY.md#claude-cli-state-at-rest).

### Deploying a release (the kit, through st-ops)

Once production runs, a backend release is never a `docker compose up -d --build` by hand. It is the deploy
kit ([`ops/kit`](../ops/kit/README.md)), run as root on the host by the steps of
[`ops/st-ops`](../ops/st-ops/README.md), which an operator agent calls over SSH without root; every step that
writes needs the owner's approval in Chat. The frontend is not part of it: Pages publishes `main` on every
merge.

1. **Prepare** (operator). `ssh st-ops release-data` gives what comes from the host (`FROM`, `FROM_IMAGE`, the
   running dist, the ledger version, the image pins); the operator adds `TARGET`, the migration and the markers
   ([`ops/kit/README.md`](../ops/kit/README.md) → «Cómo se prepara una release»), then `propose` and `preflight`
   (01). `propose` refuses a `TARGET` or a kit commit (`kit-head`) that is not on `main`'s first-parent chain
   with the push run of `ci.yml` green in every check of `REQUIRED_CHECKS`; it prints the approval code
   `r<NN>-<sha7>`.
2. **Approve** (owner). A Chat message to the operator that is only `OK r<NN>-<sha7>`, from the owner's login,
   within 24 h of the `propose`. No file is signed.
3. **Deploy** (operator, in the turn of that message). `approve`, then `step` `backup` (02: backup by the running
   backend, manifest, the migration step), `offhost` (02b: copy to the NAS, re-download, a workspace restored
   from it), `rollback-proof` (03: the rollback tag and `<LOG>/ROLLBACK.md`) and, only if the three are OK,
   `deploy` (04). `deploy` restarts the backend and leaves a chain running that does `verify` (05) and then
   `acceptance` (06) by itself; it stops at the first result that is not OK and never retries or rolls back.
   `result <id>` tells where it is.
4. **A release with a migration.** 02 checks the versions and that what the migration drops is exactly
   `MIGRATION_DROPS`; it does not run the migration on the real rows: that is the
   [release gate below](#release-gate-a-migration-against-the-real-data-on-the-host), done before by operation
   in a lab. The owner's rule: after `rollback-proof` the operator stops and `deploy` waits until the owner
   confirms the backup was reviewed.

BUSY (exit 3) changed nothing and the step is asked again later (at most three times); FAIL or an unknown result
closes the request, and nothing is retried. A `verify` in FAIL can be repeated, rolled back, or accepted by the
owner when every failure is in `ops/kit/bin/verify-acceptable.txt`. The detail of each verb and each refusal:
[`ops/st-ops/README.md`](../ops/st-ops/README.md).

Without a verb of st-ops, done by operation as root on the host: rolling back (below), building the session
image (`scripts/build-session-image.sh`), `.env` and `host.conf`, the browser check against production (07), and
moving the kit's clone or reinstalling st-ops.

### Rolling back a release

Never automatic: the owner decides it. Operation runs it through st-ops, `rollback <id> <message>` with the owner's
`OK r<N>-<sha7>-rollback` ([ops/st-ops/README.md](../ops/st-ops/README.md)), or as root. 03 proved the way back
for each run and wrote it in `<LOG>/ROLLBACK.md`; `bin/rollback.sh` is that order with its gates in front
(`<kit>` is `ops/kit` of root's clone on the host):

```bash
bash <kit>/bin/rollback.sh --check <LOG>   # every gate and nothing else: may this run be rolled back now?
bash <kit>/bin/rollback.sh <LOG>           # checkout FROM, :latest back to the rollback tag, up of the app only
```

- **Gates:** 04 restarted the app for this LOG, the rollback tag is still the old image, `HEAD` is the target,
  the operations gate is clear and, going back to a backend without the Manager, the Manager gate
  ([Rolling back a release with the Manager](#rolling-back-a-release-with-the-manager-etapa-8b)). A refused gate
  moves nothing.
- **Checks after the `up`:** the app runs exactly the old image, its dist is the release's `P_DIST`, health, and
  the runner files on the host are the old image's (contract included). It never retries and puts nothing back.
- **The data stays.** Migrations are additive and are not undone: the rollback brings back the old **code** over
  the database as the new build left it, and `ROLLBACK.md` says *do NOT restore the backup* for a release without
  migration or with an additive one — restoring would lose everything written since the deploy. Only a migration
  that drops (`MIGRATION_DROPS`) makes the pre-deploy backup the way back to the old data, by the owner's decision
  ([Backup & restore](#backup--restore-240)). Once 06 passed, that backup is only on the NAS (the kit's retention
  removes the host copy): download it first and check it against its `.INVENTORY.sha256`.
- **Additive is not always compatible.** A migration that drops nothing can still break the old code: a new
  trigger or constraint can refuse what the old image writes. In R34 the v45 trigger `trg_task_rank_insert`
  rejected the child inserts of the R33 image, so that rollback needed the pre-deploy backup restored. It is
  judged per release, and today it is written in no fixed place: `ROLLBACK.md` says *do NOT restore* for any
  additive migration, and only the release's operations request (its lab run of the old image on the new
  schema) or the release notes say otherwise. Read them before rolling back over a migration. A per-release
  declaration that the kit would carry is proposed in E9·O3 (#1472).
- **The backend does not answer:** `rollback.sh` reads the same gates (the operations gate's messages and
  bootstrap, the Manager gate) from the database file itself, read-only, in a throwaway container of the app's
  image, and goes on. While the backend is down no agent can be woken (the runners claim their messages from it)
  and the owner's interface is down too: then it takes root on the host, or an approval the owner wrote before.
- **The frontend** is not rolled back by this: Pages serves `main`, and a frontend change goes back with a revert
  PR.

### Frontend (Cloudflare Pages)

The frontend is a static Vite build. Deploy `frontend/dist` to Cloudflare Pages and set the `VITE_API_URL` env var in the Pages dashboard to your backend's public URL (e.g. `https://api.terminal.yourdomain.com`). `vite.config.ts` rewrites the CSP meta tag from that value so the browser allows connections back to your backend.

### With Cloudflare Tunnel

To expose the backend from your home server without opening ports. The example below uses `terminal.example.com` as the **shared parent domain**, with the API at `api.terminal.example.com`, the Pages-hosted frontend at `app.terminal.example.com`, and the per-session port dispatcher (#190) on `*.terminal.example.com`. Substitute your own domain throughout.

#### 1. Install cloudflared and create the tunnel

Follow Cloudflare's installer for your distro: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/. Install the package version (the systemd-managed daemon) for production — the ad-hoc `cloudflared tunnel --url http://localhost:3001 run` form is fine for a first try but doesn't survive a reboot.

```bash
cloudflared tunnel login                       # opens a browser, authorizes your zone
cloudflared tunnel create shared-terminal      # prints the tunnel UUID — note it
```

`sudo cloudflared service install` comes in Step 3 below, AFTER the config file exists. Installing the systemd unit before the config is in place gives you a service that has nothing to serve, exits immediately on first start, and looks like a crash loop in `journalctl` while you wonder why.

#### 2. DNS records

Add three records under your zone in the Cloudflare dashboard:

| Type    | Name             | Target                              | Proxy  | Notes                              |
| ------- | ---------------- | ----------------------------------- | ------ | ---------------------------------- |
| `CNAME` | `api.terminal`   | `<tunnel-uuid>.cfargotunnel.com`    | Proxied | Backend API + WebSocket            |
| `CNAME` | `app.terminal`   | `<your-project>.pages.dev`          | Proxied | Pages-hosted frontend (separate from the tunnel — must resolve directly to Pages, otherwise the wildcard below catches it) |
| `CNAME` | `*.terminal`     | `<tunnel-uuid>.cfargotunnel.com`    | Proxied | Wildcard for the port dispatcher   |

Cloudflare DNS resolves exact records before the wildcard, so the explicit `api.terminal` and `app.terminal` rows always win — the wildcard catches only the per-session `p<port>-<sessionId>.terminal.example.com` hosts. Skip the `app.terminal` row and the wildcard silently swallows your frontend hostname, routing it through the tunnel into the backend's 404 / auth surface instead of serving the SPA.

If the wildcard slot is already taken by your registrar's parking record (a registrar's placeholder), edit that record rather than trying to add a second — Cloudflare disallows two records with the same name+type. Parking records are virtually always safe to replace.

> **Universal SSL footnote.** Cloudflare's free cert covers exactly one level of subdomain (`*.terminal.example.com` works). It does NOT cover two levels (`*.foo.terminal.example.com`). The port dispatcher only uses one level, so this is fine — but nesting deeper requires Advanced Certificate Manager.

#### 3. cloudflared ingress (`/etc/cloudflared/config.yml`)

Order matters: top-to-bottom matching, exact matches above the wildcard, catch-all at the end.

```yaml
tunnel: <tunnel-uuid>
credentials-file: /etc/cloudflared/<tunnel-uuid>.json

ingress:
  - hostname: api.terminal.example.com
    service: http://localhost:3001

  # Per-session port dispatcher (#190) — hostnames of the form
  # p<port>-<sessionId>.terminal.example.com are intercepted by
  # portDispatcher.ts and reverse-proxied to the session container by
  # name over sessions-net (no host port is published).
  - hostname: "*.terminal.example.com"
    service: http://localhost:3001

  - service: http_status:404
```

Validate the config before installing the service. The `ingress rule` form is a dry-run router — useful for sanity-checking that a representative dispatcher host actually matches the wildcard:

```bash
cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate
cloudflared tunnel --config /etc/cloudflared/config.yml ingress rule https://api.terminal.example.com
cloudflared tunnel --config /etc/cloudflared/config.yml ingress rule https://p3000-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.terminal.example.com
```

Once the config validates, install the systemd unit and start it:

```bash
sudo cloudflared service install               # registers the systemd unit (config is already at /etc/cloudflared/config.yml)
sudo systemctl status cloudflared              # should be active (running)
```

After any later config edit, reload with `sudo systemctl restart cloudflared`. The package-installed unit has no `ExecReload`, so `systemctl reload` / `SIGHUP` just terminates the process — relying on systemd's `Restart=` to bring it back is messier than a clean `restart`.

#### 4. Backend `.env`

```env
TRUST_PROXY=1
PORT_PROXY_BASE_DOMAIN=terminal.example.com
COOKIE_DOMAIN=terminal.example.com
CORS_ORIGINS=https://app.terminal.example.com,https://<your-project>.pages.dev
```

- `TRUST_PROXY=1` is mandatory behind any Cloudflare Tunnel — without it, `req.ip` collapses to the tunnel's shared egress IP and per-IP rate limiting becomes useless.
- `PORT_PROXY_BASE_DOMAIN` and `COOKIE_DOMAIN` are a pair: set both or neither. With `PORT_PROXY_BASE_DOMAIN` set but `COOKIE_DOMAIN` unset, the backend warns at boot and private-port auth structurally fails because the JWT cookie stays host-only.
- `COOKIE_DOMAIN` must be a parent shared by the API hostname AND the dispatcher subdomains. In this example `terminal.example.com` covers both `api.terminal.example.com` and `p<port>-<sid>.terminal.example.com`.

#### 5. Verify

```bash
# Confirms the dispatcher env reached the container:
docker compose logs app --tail 50 | grep -i 'port dispatcher'
# → "[server] port dispatcher enabled at *.terminal.example.com"

# External smoke tests:
curl -fsS -o /dev/null -w "%{http_code}\n" https://api.terminal.example.com/api/auth/status
# → 200
curl -fsS -o /dev/null -w "%{http_code}\n" https://random-unmapped.terminal.example.com/
# → 404 (catch-all; didn't leak elsewhere)
```

End-to-end test of port exposure: create a session with `config.ports: [{ container: 3000, public: false }]`, run something on `:3000` inside it (binding to `0.0.0.0`), then open `https://p3000-<full-session-uuid>.terminal.example.com` in a browser where you're logged in.

#### Operational footguns

- **Cookie scope shift on cutover.** Switching `COOKIE_DOMAIN` from unset (host-only `api.terminal.example.com`) to set (`terminal.example.com`) means already-issued cookies coexist with new ones; some browsers prefer the stale host-only cookie until it expires (default `JWT_EXPIRES_IN=7d`). Existing users may need to clear cookies once after the cutover.
- **Wildcard catches everything else.** With `*.terminal.example.com` pointing at the tunnel, every previously-unrouted subdomain under `terminal.example.com` now hits this backend and returns 404. If anything outside this stack was relying on a wildcard parking page or a LAN-side resolver, it stops working.
- **WS upgrade rate limiter is per original-client IP.** Behind the tunnel that only holds because `TRUST_PROXY=1` lets the limiter peel the Cloudflare hop. With `TRUST_PROXY=0` every WS connection in the world would share one bucket.
- **Public-port auth is bypass-by-design.** Sessions declaring `public: true` ports route through the dispatcher with no cookie check — anyone on the internet can hit them. Use only for webhooks / OAuth callbacks; warn users in the UI when they tick the box.

See [API.md → Port-exposure dispatcher](./API.md#port-exposure-dispatcher) for the wire shape.

## What's inside each session

Each session runs in a Docker container based on `session-image/Dockerfile`:

- **OS:** Ubuntu 24.04
- **Dev tools:** git, curl, build-essential, python3, Node.js 22, vim, nano, htop, jq
- **Claude CLI:** `@anthropic-ai/claude-code` (globally installed; aliased to `claude --dangerously-skip-permissions` in interactive shells. The container sandbox prevents host compromise / privilege escalation, but **does not protect workspace files from in-session destructive actions** — Claude can run `rm -rf ~/workspace/…` or overwrite a tracked file without asking. Bypass the alias with `\claude` or `command claude` for one call, `unalias claude` for the rest of the shell.)
  - Login, transcripts (`--resume`/`--continue`), and settings persist in the workspace across a soft delete + start — see [SECURITY.md → Claude CLI state at rest](./SECURITY.md#claude-cli-state-at-rest)
- **VS Code CLI:** `code` (standalone) — see [REMOTE-EDITING.md](./REMOTE-EDITING.md)
- **GitHub CLI:** `gh` (standalone) — auth once with `gh auth login`, then drive PRs / issues / `gh api …` from the session
- **Terminal:** tmux, 50k scrollback, mouse support. No tmux session exists at container boot (PID 1 is a plain `tail -f /dev/null`) — each browser tab provisions its own tmux session on demand via `tmux new-session -A -s <tabId>` at WS attach
- **User:** `developer` (UID 1000, unprivileged — no sudo, all Linux capabilities dropped, `no-new-privileges` set)
- **Workspace:** `/home/developer/workspace` (bind-mounted from `<WORKSPACE_ROOT>/<sessionId>` on the host)
- **ACP agent sessions** (experimental): the same image; the agent runtime (runner + pinned adapter) is not in it but mounted read-only at `/opt/st-acp` from `<WORKSPACE_ROOT>/.acp-runtime` — see [ACP_AGENTS.md](./ACP_AGENTS.md#2-runtime-independent-of-the-image)
- **Resources:** Per-session caps come from `session_configs` (`cpu_limit` 0.25–16 cores, `mem_limit` 256 MiB–16 GiB, `idle_ttl_seconds` 60s–24h). Sessions created without explicit caps fall back to the `DEFAULT_NANO_CPUS` (2 cores) / `DEFAULT_MEMORY_BYTES` (2 GiB) constants in `dockerManager.ts`. Idle auto-stop is opt-in (omit `idleTtlSeconds` to disable).

## Applying a new image to a session

A session container keeps the image it was created from: a plain stop + start
reuses it. To put an existing session on a newly built image (after
`scripts/build-session-image.sh`), re-create its container with a **soft
delete** followed by a start:

1. `DELETE /api/sessions/<sessionId>` (no `?hard=true`): the container is
   killed and the row becomes `terminated`; the workspace, uploads and
   `session_configs` are untouched.
2. `POST /api/sessions/<sessionId>/start`: the backend spawns a new container
   from the current image, with the session's stored config, env and ports.
   `postStart` runs; `postCreate` and the rest of the bootstrap don't.
3. **Verify:** `docker inspect st-… --format '{{.Image}}'` shows the new image
   id.

A project agent's session goes through the same two calls from its project's
Equipo: «Recrear…» in the agent's ⋯, or «Recrear los agentes…» in the
project's menu — one agent at a time, only agents with nothing running or
queued (#1654). The chain runs in the page: closing it stops the chain, and an
agent it left terminated is restored from its Terminal. Afterwards git over
https to GitHub may fail until `gh auth setup-git` runs again in the session
(see the global git configuration below).

**Kept:** everything under the workspace, including the HOME state symlinked
into it (Claude CLI state, `~/.ssh`, `~/.npm-global`); the uploads; the session's row
and config.

**Lost — everything that lived only in the container layer:**
- the **global git configuration** (`~/.gitconfig`): the identity the
  bootstrap writes at create (a start doesn't re-run it) and the gh credential
  helper `gh auth setup-git` left for github.com — `git push`/`fetch` over
  https can fail until it runs again. A repo's own `.git/config` (an agent's
  identity) and the gh login (`~/.config/gh`) are in the workspace and stay;
- whatever **dotfiles** installed outside the workspace. The dotfiles stage
  also runs only at create;
- packages installed with `apt` or anywhere else outside the workspace;
- `~/.bash_history` and every other file in HOME that isn't symlinked into
  the workspace;
- `/tmp`, running processes and the tmux tabs.

## Retired: conversation capture and container recreation

Conversation capture (Claude Code hook events relayed from session containers
to the backend, the read-only capture Chat) and the administrative container
recreation were removed, with their routes, CLIs (`conversation:*`,
`recreate:*`) and variables (`CONVERSATION_*`, `INGEST_*`, `RECREATE_*`; remove
them from `.env`). `<WORKSPACE_ROOT>/.conversations/` and `<WORKSPACE_ROOT>/.st-control/` stay as inert data that
nothing reads. Their database tables and `sessions` columns (`claude_conversations`,
`conversation_user_meta`, `sessions.ingest_token_hash*`, `conversation_requested`,
`revocation_seq`, `recreate_fence`) were dropped by migration v51 (#412, owner-approved, its own
release); backups taken before it still carry them.
A hard delete removes the session's `.conversations/<sid>`, `.st-control/<sid>`
and `.claude-managed/<sid>` along with its workspace. On boot the backend logs
a read-only warning for any `.st-control/*/recreate-attempt.json` that is not
resolved; it acts on none of them.

Containers created from an older image still run the in-container relay. It
is harmless: it answers the CLI with 204 at once, its queue and logs are
bounded, and what it forwards gets a 404 and is never retried. A container
created from a rebuilt image has no relay.

## Release gate: a migration against the real data, on the host

Before deploying a release that adds a migration, prove it on a copy of
production's rows without them leaving the host and without touching the live database. The kit's 02
does not do this (it checks versions and declared drops only): operation runs it, as root, before the
release:

1. `docker compose exec app npm run backup` (the running backend, still at
   the previous schema) — a directory `<WORKSPACE_ROOT>/.backups/<timestamp>/`.
2. Build the release image under its own tag, from the release checkout, so
   the running `app` is not touched:
   `docker build -t st-backend:migrate-check .`
3. Run the check in a throwaway container with no network, the backup
   mounted read-only and no environment file — only `NODE_ENV=production`,
   which the logger needs: without it it asks for the dev transport
   (`pino-pretty`), which the production image does not carry, and the
   check refuses with `unexpected Error` (seen on the 2026-11-13 release):

   ```bash
   docker run --rm --network none -e NODE_ENV=production \
     -v <WORKSPACE_ROOT>/.backups/<timestamp>:/backup:ro \
     st-backend:migrate-check npm run -s db:migrate-check -- /backup
   ```

It verifies the backup's `db.sqlite` against its manifest, copies it to a temporary file (inside the
container), runs the real `migrateDb()` on the copy and prints, per table, the row count and a SHA-256 of
the pre-existing columns before → after, the ledger (every pending migration
recorded), `foreign_key_check` and `integrity_check`. A pending migration that
rewrites existing data on purpose declares the columns (`changes` in `MIGRATIONS`,
e.g. v36: `conversations.archived_at`): those columns are left out of the hash, the
row count and every other column must still match, and the line adds
`declared <cols>: N row(s) changed` — the number only. The last line is
`PASS` (exit 0) or `FAIL` (exit 1, with the reasons); a refusal (no
manifest, a database that is not the manifest's, a backup already at the current schema) exits 2. It
prints counts, hashes and verdicts only — never a row or a value — needs no
credential, never opens `DB_PATH`, and makes no network call. Delete the image
afterwards if you like (`docker rmi st-backend:migrate-check`).

## Message search index (v40)

Message search (`docs/ACP_AGENTS.md` §4f) reads an FTS5 index, `agent_messages_fts`. That index is
derived data: v40 builds it from every message, and triggers in the database keep it in step with
`agent_messages`. Rebuilding it loses nothing.

**Symptoms.**

- **Out of step** (a write that went around the triggers, a database edited by hand): searches answer
  with wrong or missing results and snippets on the wrong words. Writes work normally.
- **Damaged** (the index's own pages): searches fail with 500 and the log names `fts5: corruption`.
  Writes may fail too. The backend does NOT stop for this: `SQLITE_CORRUPT_VTAB` is "not applied" in
  `dbWorker.ts`. Damage anywhere else in the database still stops it, as always.

**Check and repair, with the backend stopped.**

```bash
docker compose stop app
docker compose run --rm --no-deps app npm run -s db:search-index -- check     # ok = exit 0
docker compose run --rm --no-deps app npm run -s db:search-index -- rebuild   # rebuilds, then checks
docker compose start app
```

- **What `check` runs:** FTS5's `'integrity-check'` with **rank 1**, which compares the index with the
  messages row by row. Without rank 1, and in `PRAGMA integrity_check`, an out-of-step index passes.
- **Exit codes:** 0 ok, 1 out of step, 2 no index (a database before v40).
- **Why stopped:** `rebuild` is one write transaction over every message. A running backend would wait
  on it, and its requests would time out.
- **How long it takes:** the same as v40 at deploy time (`db:migrate-check` prints `v39 → v40 in N ms`).
- **Output:** a verdict only, never a row.

## Projects (`docs/PROJECTS.md`)

Always on. A project only groups ACP agents and gives them topics (conversations). The legacy tables of the retired P3a directory and project
conversation (`project_agents`, `agent_bindings`, `project_agent_creations`) were dropped by
migration v51 (#412). The `<WORKSPACE_ROOT>/.projects` directory is no longer read or written;
leave it in place: removing files is a separate decision. New backups do not carry `.projects`.

## ACP agents (`docs/ACP_AGENTS.md`)

Always on. `docker-compose.yml` forwards the `ACP_*` variables with their defaults. Its migrations
(v21 onwards: agents, messages, questions, slots, works, conversations, tasks, project secrets, shared
files, token usage, search, message templates) run at boot; v36 rewrites existing rows on purpose
(archiving a project archives its topics) — run the release gate above before deploying one.

The backend:

- mounts `/api/acp` and `/ws/acp`;
- copies the runner files into `<WORKSPACE_ROOT>/.acp-runtime/st` at boot;
- mounts that directory read-only into agent sessions;
- supervises one runner loop per slot of each running agent.

Adapters are installed per version into the same directory with `acp-runtime/install.sh`, with no
session-image rebuild. Runners reach the backend over `SESSIONS_NETWORK` at `ACP_BACKEND_URL` (default
`http://st-backend:<PORT>`).

- **Setup** (variables, adapter install, login): [ACP_AGENTS.md → Setup](./ACP_AGENTS.md#8-setup).
- **Recovery behaviour:** [→ Operation](./ACP_AGENTS.md#9-operation-and-recovery).
- **Backups:** `npm run backup` copies the whole database, and the workspaces include each runner's
  state.
- **Stopping an agent:** stop its session; nothing of it runs while the container is down.

### Isolated browser image (#576)

`st browser` creates its containers from the Playwright image pinned by digest in
`backend/src/browser/spec.ts` (`BROWSER_IMAGE`, today the one CI's e2e job runs). The backend never
pulls it: it must already be on the host (`docker image inspect <BROWSER_IMAGE>`), or `open` answers
`browser-image-missing`. It is not covered by the session image pins: a manual `docker image prune -a`
with no browser alive can remove it, and the feature then fails closed until it is pulled again.

**Updating it** (a reviewed version only; a PR, then a normal backend release with the owner's GO):

1. Pick the version (the same one as CI's e2e image when possible) and note its digest.
2. Vendor that version's `utils/docker/seccomp_profile.json` from microsoft/playwright as
   `backend/src/browser/playwright-seccomp-v<version>.json`, update the import, `UPSTREAM_SECCOMP_SHA256`
   and `CHROME_PATH` (the `chromium-<build>` directory of that image); `spec.test.ts` must still find
   exactly the one `CAP_SYS_CHROOT`-gated `chroot` rule to derive.
3. The Session Image workflow's smoke must pass: «adequately sandboxed», network none, the tunnel and
   the ports.
4. Before the release, pull the new digest on the host (operation, with the owner's OK); after the
   deploy, @qa repeats the production check (open one, `chrome://sandbox` over CDP, the app, the network
   negatives, 0 leftovers). If the sandbox does not start, `open` fails: set `BROWSER_MAX_TOTAL=0` and
   go back to the previous digest.

## Rolling back a release with the Manager (Etapa 8B)

Migrations are additive and are not undone: a rollback is of **code**, over the database already
migrated to v60. The source is spec-8b §7 and spec-8b-ajustes §3; what the Manager is:
[ACP_AGENTS.md §4k](./ACP_AGENTS.md#4k-the-manager-8b). Rollback is run like every rollback
([Rolling back a release](#rolling-back-a-release)). What the
repository gives is this procedure, the tested gate `manager_rollback_gate` (`ops/lib/checks.sh`, its
cases in `ops/test/checks.test.sh`) and the kit's `bin/rollback.sh <LOG>` (`ops/kit`), which runs the
two reads below and that gate before it moves anything (steps 1 and 3), refuses when the gate does,
then does the usual rollback (step 4) and checks the runner files (the first two checks of step 5).
Stopping the Manager (step 2) is always a person's. With a backend that does not answer that script
runs the two reads on the database file itself.

| What goes back | How | Data |
|---|---|---|
| The frontend | Publish the previous frontend | Nothing changes: the Manager and its conversations stay in the database. The previous frontend does not know the personal space, so the Manager shows under «Agentes sin proyecto» with its session's menu (Detener, Terminar, Eliminar definitivamente, terminal), and its conversation opens as «Proyecto archivado o inexistente · solo lectura», with a harmless 404 of `tasks/summary` in the console; nothing breaks and the backend still refuses to move it. While the rollback lasts, **do not use «Eliminar definitivamente» on it**: it is a hard delete of its session, and its workspace — its native memory — goes with it ([ACP_AGENTS.md §4k](./ACP_AGENTS.md#4k-the-manager-8b)). Without a Manager, the 8B frontend over a backend without 8B shows nothing of it (no «Crear mi Manager», no «Pantalla inicial»): that is how it goes out, with the merge to `main`, before the backend deploy (R-8B·1). Once a Manager exists, a rollback of the backend takes the frontend back too: never leave the 8B frontend over a backend without 8B then |
| The backend (R-8B·1) | The steps below, then the usual rollback of the image | The v60 columns, table and triggers stay, unused by the old code except the triggers |

**What a backend that predates 8B does with v60's data.** It knows none of the new columns, so:

- the personal space shows as one more project in its list and counts in its cap of 50 projects;
- the Manager is an ordinary agent to it: the development protocol, every tool, sends open. What keeps
  it from running is in the data: a message to an agent whose `profile` is not `developer` passes to
  `running` only with `profile_attempt` = `attempts`, which only the 8B claim writes. The old claim
  aborts with `manager-profile-required`: a 500 to the runner, which polls again about every 2 s,
  **one error line per poll** while that runner lives and something waits in its queue. That line is
  the alarm, not noise — and the reason the Manager is stopped *before* (step 2): with its session
  down there is no runner and no line. Other agents' claims never touch the trigger (it looks only at
  messages to a non-developer agent);
- moving the Manager to another project, archiving the space, creating or moving an agent into the
  space, or changing the space's repo, automation, continuation or deploy source aborts in a trigger:
  the person sees a generic error, and nothing changes.

### Before going back to a backend without 8B

The two reads run inside the `app` container with Node's own read-only connection — never `sqlite3`
on the host against the live file (see "The database directory" above). Each prints its whole answer
or nothing usable: a failed read is a refusal at step 3, never a zero.

```bash
G=/tmp/st-tmp/manager-gate; mkdir -p "$G"
# 1. Detect: one `<name>\t<status>` per Manager, then `end\t<count>`.
docker compose exec -T app node --disable-warning=ExperimentalWarning -e '
const d = new (require("node:sqlite").DatabaseSync)(process.env.DB_PATH, { readOnly: true });
const r = d.prepare("SELECT a.name, s.status FROM acp_agents a JOIN sessions s ON s.session_id = a.session_id WHERE a.profile = ? ORDER BY a.name").all("manager");
for (const x of r) console.log(`${x.name}\t${x.status}`);
console.log(`end\t${r.length}`);' >"$G/managers.tsv"
# The Managers' messages in `running`: one number.
docker compose exec -T app node --disable-warning=ExperimentalWarning -e '
const d = new (require("node:sqlite").DatabaseSync)(process.env.DB_PATH, { readOnly: true });
console.log(d.prepare("SELECT COUNT(*) AS n FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.to_id WHERE a.profile = ? AND m.state = ?").all("manager", "running")[0].n);' >"$G/running.txt"
```

1. **Detect.** `managers.tsv` with only `end	0`: no Manager — the usual rollback, and steps 2–3 are
   just the gate saying yes.
2. **Stop.** Let its turn in course finish, or cancel what waits (`POST /api/acp/messages/:id/cancel`);
   then stop the Manager's session (`POST /api/sessions/:id/stop`, the Stop of today). Stopped, it
   answers nothing; its messages stay queued; nothing is deleted.
3. **Check.** Read both again and run the gate; it must print nothing and return 0:

   ```bash
   source ops/lib/checks.sh && manager_rollback_gate "$G/managers.tsv" "$G/running.txt"
   ```

   It refuses while a Manager's session is in any status other than `stopped` or `terminated`, while a
   message of it is `running`, and whenever a read is missing, empty, cut short (no `end` line, or a
   count that disagrees) or not one number.
4. **The usual rollback** of the backend image.
5. **Wait for the runner files of that backend — no agent works until they are back.** The runner's
   contract with the claim went from 2 to 3 in 8B and to 4 with the Manager's profile
   (`RUNNER_CONTRACT` in `routes/acp.ts`, `CONTRACT` in `acp-runtime/runner.mjs`). A backend answers a runner that names another number with 204 and
   nothing else, for **every** agent: until the old backend has put its own runner in
   `<WORKSPACE_ROOT>/.acp-runtime/st` and each running runner has restarted into it, no agent of any
   project claims a message. The backend copies them at boot, and an idle runner restarts on its own
   when it sees the file change; a runner in a turn restarts when it ends. To check:
   - the backend's boot log has `[acp] runner installed in …/.acp-runtime/st` (not `… (unchanged)`);
   - `grep -n 'const CONTRACT' <WORKSPACE_ROOT>/.acp-runtime/st/runner.mjs` says the old backend's
     number (`2` for a backend without 8B);
   - in each running agent's container, `/tmp/st-acp-runner.log` (slot k: `st-acp-runner-<k>.log`)
     has `runner updated on disk: restarting into the new version` after the deploy;
   - a message to a common agent is answered. Until then, messages wait in their queues; nothing is
     lost.

**While it lasts.** Do not start the Manager's session. If someone does, it does not run (the trigger
above) and its log fills one line per poll: stop it again. The space shows in the project list and
counts in the cap; do not archive it, rename it or put agents in it (the trigger refuses most of it,
and recovery has to undo what it lets through).

### Recovery (back to a backend with 8B)

1. The usual deploy. Its boot copies the current runner back (contract 4), and the runners restart
   into it as in step 5 above (the same four checks, with `4`).
2. **Before starting the Manager's session**, three reads; each must be empty or is resolved first:
   - messages queued for it that are not the person's (the old code let an agent write to it):
     `… WHERE m.to_id = <manager> AND m.state = 'pending' AND m.from_id <> 'owner'` → cancel them;
   - tasks, secrets or agents created in the personal space under the old code → tell the person: the
     8B code neither shows nor uses them, and they are not deleted by themselves;
   - messages of the Manager in `running` → there should be none (step 3 above); if there are, it is
     the usual interrupted case.
3. Start its session. First turn as a test: its `system/init` lists only the profile's tools (B7 of
   spec-8b §6.2) — `Bash`, `Read`, `Write`, `Edit`.

**In a lab, start from a v58 database.** The rollback rehearsal (QA, RB1–RB8 of the 8B test plan)
runs both backends over one database migrated by the candidate. Migrate it from a **v58** database
every time: v60's DDL grew while 8B was being built (the trigger that revokes an archived project,
`trg_manager_project_archived`, came with #1336), and a migration that is already recorded never runs
again — a lab database migrated to v60 before that is missing it and rehearses something production
will not be.

**Turning the Manager off without touching any project**, from least to most:

1. **Stop its session.** It answers nothing; messages wait; nothing is deleted.
2. **Empty its list of projects** (Ajustes del Manager). It keeps conversing and stops reading, at once.
3. **Delete it** (hard delete of its session). Its workspace goes — its native memory with it, except
   in backups. The space, its conversations, its knowledge and the list of projects stay in the
   database, and are its again if the Manager is created anew. A data deletion: the usual confirmation.

None of the three changes a row of a common project: 8B writes in none.

### Going back to a backend without the Manager's profile

The Manager's profile (name, colour, manner; [ACP_AGENTS.md §4k](./ACP_AGENTS.md#its-profile-name-colour-and-how-it-talks))
adds one table, `manager_profile`, and contract 4 of the runner. Going back to the backend of 8B
(contract 3) is a rollback of **code** only, simpler than the one above:

- **The data stays and nothing reads it.** The 8B backend does not know the table: it keeps the rows,
  touches none, and has no trigger on it. The Manager runs as in 8B — the 8B protocol, under its agent
  name, without the person's preferences or zone. Coming back, the saved profile is in force again
  from the first claim.
- **No gate.** The 8B backend knows the Manager, so its session needs no stop and
  `manager_rollback_gate` does not apply; it is for going back to a backend **without** 8B (above).
  Only a Manager turn in course is let finish: its runner restarts after the turn.
- **The runner files, as in step 5 above, with `3`.** Until the 8B backend's runner is in
  `.acp-runtime/st` and each running runner has restarted into it, no agent of any project claims (a
  runner of 4 gets 204 from a backend of 3, and the other way round); nothing is lost. Recovery is the
  usual deploy and the same four checks with `4`.
- **The frontend over a backend without the profile's routes** happens on every deploy (Pages
  publishes on the merge to `main`, before the backend), and in a rollback of the backend alone. The
  interface then shows «Manager» with its colour of today, hides Perfil and «Borrar», and shows Memoria
  as in 8B (without the index or the conversation of origin).
- **«Borrar» a memory** is the profile's backend too: during the rollback only «Reiniciar memoria
  completa» deletes memory.

### Going back to a backend without 8D

8D (the Manager writes first: digest and reminders; [spec-8d](./design/etapa-8/8d/spec-8d.md),
[ACP_AGENTS.md §4k](./ACP_AGENTS.md#4k-the-manager-8b)) adds only columns in v62 (`manager_profile`'s
switch, digest rule and quiet hours; `external_waits.label` and `notified_at`) and one index. The
runner contract stays 4. Going back to R49 (v61) is a rollback of **code** only:

- **No gate.** R49 knows the Manager. Nothing needs stopping: let a digest turn in course finish. A
  digest request still `pending` when R49 starts runs under R49's protocol, which has no «Resumen»
  paragraph: harmless (it reads, it cannot schedule anything on R49), but if the person prefers it not
  to run, cancel it in «Resúmenes» first.
- **The data stays and nothing reads it.** R49 ignores the new columns. Its reader skips the personal
  space (`p.kind = 'project'`), so it neither delivers a reminder nor runs a digest: **while the
  rollback lasts, nothing of 8D sounds**, and no push of either kind goes out.
- **The 7-day limit of the reminders.** Each `at` wait expires at its hour + 7 days, a margin for R49,
  which closes every open wait past its `expires_at`. In the personal space its delivery guard
  (`automation = 'active'`) refuses, so the wait ends `expired`/`suppressed`: **a reminder due more
  than 7 days before the way back is lost in silence**, with no message and no push. One due within
  those 7 days is still open when 8D returns, and is delivered then, marked «atrasado». A `digest`
  wait goes the same way: closed at its +7 days, and 8D arms the next one. Read the reminders that
  would cross the limit beforehand (the same read-only connection as above):
  `SELECT id, ref, label FROM external_waits WHERE kind = 'at' AND state = 'open' ORDER BY ref`.
- **The runner files.** Each backend installs its own at boot, and both speak contract 4: there is no
  period of 204s. The Manager's hook of R49 refuses `st wait at|list|cancel`, which R49 does not have
  anyway.
- **The 8D frontend over R49** happens on every deploy (Pages publishes on the merge to `main`, before
  the backend), and in a rollback of the backend alone. It must show no «Avisos» page and no 8D line
  where the backend does not answer `GET /api/acp/manager/digest` (spec-8d §6; checked in the
  interface PR, #1411). The «Resúmenes» conversation and the messages already written stay: R49 shows
  them as Shared Terminal notes and results.
- **Recovery** is the usual deploy. On its first round the reader re-arms each digest from the
  profile, and delivers the reminders still open, marked late when they are.

## Rolling back a release with the Manager's requests (Etapa 8C)

v68 stays (migrations are not undone): the image before 8C runs over a database with
`reply_conversation_id`, `origin_root_id`, `manager_projects.can_send` and `projects.lead`. The old code
writes none of them, so the reply trigger behaves as v46's and the Manager is back to `manager-no-send`.
What is in flight ([ACP_AGENTS.md §4k.1](./ACP_AGENTS.md#4k1-the-manager-asks-the-projects-8c); the
source is spec-8c §5):

- **A request's normal reply still goes back to T**: the trigger lives in the database.
- **Its unfinished notice does not.** «No terminó» and «cancelado» are written by the code, and the old
  one copies the request's topic: a request in flight that fails or is cancelled tells the Manager in
  X, a session scoped to that project. Nothing is lost or leaks — the reply itself comes back right —
  it is a notice in the wrong place, for one release. The kit has **no gate** for it (an emergency
  rollback must not be held by this). So:
  - **A planned rollback** to the image before 8C: first the person puts «Qué le puede encargar»
    in «Solo lee» in every project (what is queued fails and tells T, §4k.1 Revoking); `@ops` reminds it in the
    rollback request.
  - **An emergency or automatic rollback**: the effect is accepted.
- **Two goals of different projects under one root** (one per project since v68): the old code's
  re-read of a goal after a conflict may answer `origin-other-project` on a retry. Accepted.

Proved before the deploy: the previous image over the migrated database (`@qa`).

## Rolling back a release with typed requests and joint waits (Etapa 8C.1)

v69 and v70 stay: the image of 8C runs over `agent_messages.request_type`, the modes in
`manager_projects.can_send` (0, 2, 3; v69 turned every 1 into 2), `trg_task_goal_encargo` and the
reply trigger that holds a reply while R has an open joint wait. The source is spec-8c1 §5 and §9.5;
the contract, [ACP_AGENTS.md §4k.2](./ACP_AGENTS.md#4k2-requests-with-a-criterion-type-execution-and-joint-wait-8c1).

**The delegation is off by the data, with no manual step**: 8C's code asks only where `can_send` is 1,
so every send of the Manager is `manager-send-off` until 8C.1 is back. What is in flight:

- **A consulta or propuesta queued or running** is delivered with 8C's header (no «no implementes»).
  It still cannot open a goal (the trigger; 8C shows it as an error, not the 409); it could open a work.
- **A confirmed execution, queued or running**, goes on.
- **A draft not confirmed** is an inert line in T: the confirm route does not exist. It never goes.
- **An open joint wait**: the results stay on the cards and wake nobody; at its deadline 8C's expiry
  closes it `suppressed` (the personal space's mode is `off`) and what ends later comes back one by one.
- **Under 8C, every save of the Manager's list** (from any interface, even only its reading list) **and
  every project archive** runs 8C's revocation, which fails the queued requests of every project whose
  `can_send` is not 1 — all of them in modes 2 or 3, confirmed executions included — with a notice in T.
  It never widens; accepted (#1789).

**Procedure for `@ops`:**

1. *Planned, before going back:* ask the person to «Consolidar ahora» the open joint waits and to send
   or discard the drafts; so that no queued consulta is delivered without its header, put the projects
   in «Solo lee» (what is queued fails and tells T).
2. *While on 8C:* do not touch Ajustes del Manager nor archive projects (the revocation above).
3. *Emergency:* no step before. The delegation is off by the data; the table above is accepted.
4. *Back on 8C.1:* the modes are as they were **only if the person did not save Ajustes del Manager
   under 8C** — 8C reads 2 and 3 as off and, on a save, writes them 0 (the safe side). A project she
   turned on under 8C (a 1) reads as «Consulta y pide propuestas». After coming back, `@ops` asks the
   person to review the modes.

Proved before the deploy (R1, `@qa`): the image of 8C over the database in v69 with projects in 2 and 3 —
every send `manager-send-off`; a queued consulta delivered and unable to open its goal; a draft that
produces no message; an open wait that expires without error while the round goes on; a PUT of the
Manager's list with a consulta and a confirmed execution queued fails both with a notice in T and
changes no mode.

## Web Push (optional)

Notifications (a question waiting, an interrupted run, a finished goal, a session's bell) need a VAPID
keypair in `.env`; `docker-compose.yml` forwards the variables. Generate one once:

```bash
docker compose run --rm --no-deps app node -e "console.log(require('web-push').generateVAPIDKeys())"
```

Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (`mailto:` or `https:`, e.g.
`mailto:you@example.com`); with any of them missing push is disabled (one warning at boot). The frontend
reads the public key from `GET /api/push/vapid-key`, so it needs no build-time variable. Changing the
keypair invalidates every browser subscription. `PUSH_ENDPOINT_HOSTS` narrows or replaces the push
services an endpoint may name ([SECURITY.md → Web Push endpoints](./SECURITY.md#web-push-endpoints-566)).
Each device chooses which kinds it receives (`/api/push/preferences`, [API.md → Push](./API.md#push-cookie-authed)).

## Backup & restore (#240)

Operator-level, host-shell only (deliberately not API surface — a dump
carries every credential hash and secret ciphertext).

> **The workspace tarballs carry the tools' credentials in the clear.** Each one
> is the session's state as it is on disk — the agent's Claude login, `gh` and
> repo tokens, SSH keys, transcripts. Keep the backup destination (the
> `.backups/` dir and the NAS) with the same care as the host. Accepted risk,
> owner's decision of 2026-12-11; see
> [SECURITY.md → Backups carry the tools' credentials](./SECURITY.md#backups-carry-the-tools-credentials).

The backup runs inside the running backend container; the restore replaces the database file, so it
runs in a container of its own **with the backend stopped** (same env:
`DB_PATH`, `WORKSPACE_ROOT`, `SECRETS_ENCRYPTION_KEY`):

```bash
# Backup → <WORKSPACE_ROOT>/.backups/<timestamp>/ (default), or name a dir:
docker compose exec app npm run backup
docker compose exec app npm run backup -- /var/shared-terminal/workspaces/.backups/pre-migration

# Restore into the CURRENT env's DB_PATH + WORKSPACE_ROOT (no db:init needed on a new host):
docker compose stop app
# <backupDir> is a path INSIDE the container: the backup must be under WORKSPACE_ROOT
# (e.g. /var/shared-terminal/workspaces/.backups/<timestamp>), the only host directory it sees.
docker compose run --rm --no-deps app npm run restore -- <backupDir>
docker compose run --rm --no-deps app npm run restore -- <backupDir> --force   # REPLACES an existing database
docker compose up -d app
```

`--force` replaces the database: no row of the previous one stays (it is not a
merge). The replaced file is kept next to it as `db.sqlite.replaced-<timestamp>`
(a complete database, named in the log) and never removed automatically: delete it by hand. Workspaces
are extracted over what is there, as always.

**Shared files.** A backup carries exactly the `.shared/<sha256>` files its database snapshot names
(`shared.tar.gz`, `manifest.shared`). A named file already missing from `.shared` does not stop the
backup: it is logged (`[backup] shared file <sha> … missing`) and listed in `manifest.shared.missing`,
restore accepts exactly those absences, and reading that shared file answers `404 content-missing`. Deleting a
shared file from the library only marks its row; `npm run shared:collect` (dry run, `-- --write` to
apply) drops rows deleted more than `ACP_SHARED_RETAIN_DAYS` (30) days ago and the files nothing names
any more. Keep that window at least as long as the backups you would restore from: a restore of a
backup older than a collection still needs the files its rows name, and those come from its own tarball.
A shared file the person deleted for good («Eliminar definitivamente») is only in the backups taken
before: restoring one of them brings its row and its file back.

```bash
docker compose exec app npm run shared:collect                # what it would remove
docker compose exec app npm run shared:collect -- --write
```

**`.shared` on a rollback to a build without shared files.** Do not touch
`<WORKSPACE_ROOT>/.shared`: the older backend neither reads nor removes it, and once the newer build is
up again the shared files read as before, with nothing restored. **While the rollback lasts, the only
restore point is the newest backup taken by the newer build** (it carries `shared.tar.gz`):

- take it out of retention, on the host and on the NAS, until the newer build is back. With at least
  one shared file in the database, the older build's `npm run backup` writes no `shared.tar.gz`, and
  neither build restores that backup (the older one: schema newer than its code; the newer one: the
  database names shared files the backup lacks — no `--force` for it);
- for that reason `ops/backup/st-backup-nas.sh` refuses to publish such a backup: **during the rollback
  every nightly fails on purpose**, with its alert, and since the run fails before retention, nothing is
  removed from the NAS. Copy the restore point aside by hand if you want it out of the nightly's
  directory altogether;
- do not delete `.shared`, nor any file in it, by hand. Its names are sha256, not owners: nothing tells
  which file a restore will need;
- if the rollback also restored the pre-deploy database, its rows name none of those files. Going
  forward again with that database, `shared:collect -- --write` would remove every file only the newer
  database named (they are "named by nothing"). Before running it with `--write`, either restore the
  newer backup (its tarball brings the files back) or accept that loss; the dry run lists them.

### Full recovery on a new host

A backup is everything needed **except `SECRETS_ENCRYPTION_KEY`**, which never travels in it (nor
`JWT_SECRET`, the VAPID keys or the rest of `.env`). The key comes from where it was stored at
provisioning (docs/SECRETS_ENCRYPTION_KEY.md → "Backup obligations": the password manager or secrets
manager, not this host). On the new host: install the source's `.env` values (at least the same
`SECRETS_ENCRYPTION_KEY`; a new `JWT_SECRET` only logs everyone out), create `DB_DIR` and
`WORKSPACE_ROOT`, copy the backup directory from the NAS (a published one: its `.COMPLETE` marker is
there) to `<WORKSPACE_ROOT>/.backups/`, build the images and run the restore as above — no `db:init`.

**If the key is lost**, the encrypted values cannot be read again by anyone: session `secret` env
entries, repo PATs and SSH keys (`session_configs`), and project secrets (`project_secrets`). The
restore samples both and **refuses with any other key, with no override** (`--force` does not apply to
it): with a lost key, `npm run restore` cannot restore that backup at all. The rest of the backup — the
database's other rows, workspaces, shared files — is plain files in the backup directory and is not
lost, but there is no supported command that installs it under a new key. Do not improvise one under
pressure; the manual path (install the database with a new key, then clear the stranded values as in
docs/SECRETS_ENCRYPTION_KEY.md → "Loss-impact recovery") is a
decision to take with the owner. Every stranded credential must then be rotated at its source.

**Backups from before the local database** (`<table>.jsonl` files, manifest
`version: 1`) are not restored by this code. The last commit that can read
them is tagged `pre-4c` (it restores into the remote database used then). Those backups are kept.

Restore brings back what the backup holds, including what was **deleted for good** after it was taken
(an archived topic, an emptied Archive: docs/ACP_AGENTS.md §4b): restoring an older backup undoes those
deletions.

Everything that the backup's own files and the environment can tell is decided before the first
write, and each of these stops the restore with nothing changed:

- a `db.sqlite` that is not the one the manifest describes (size, sha256, schema, rows per table), that
  fails `integrity_check` or `foreign_key_check`, or whose schema is newer than this code's;
- a workspace tarball that is missing, truncated, not named after a session of the manifest, holding
  paths outside that session, holding a hard link to anything but an earlier file of that session's own
  content in the same tarball, or not the size and entry count the manifest recorded for it;
- a `shared.tar.gz` (the shared files, docs/ACP_AGENTS.md §4e) holding anything but regular
  `.shared/<sha256>` files, not the size and entry count the manifest recorded, or lacking a file a row of
  the backup's database names that `manifest.shared.missing` does not list — and, once extracted to a staging dir, a file whose sha256 is not its name
  (checked before any workspace is extracted);
- a `SECRETS_ENCRYPTION_KEY` that does not decrypt the backup's secrets (no override);
- an existing database without `--force`;
- **another connection to that database, `--force` included** (see below).

Then the workspaces are extracted and the database is installed **last**, by a rename: a restore cut short
on a new host leaves no database, and the backend does not start without one; run the same command again.

**Who can read a backup (#562).** A dump holds password and token hashes,
secret ciphertext, conversation titles and every workspace, including a
`.env` written by `writeEnvFile`. `npm run backup` therefore never creates
anything readable by "others". The backup directory is closed before
anything is written into it, and every directory and file is then given:

| `BACKUP_GROUP_GID` | Directories | Files | Who reads them |
| --- | --- | --- | --- |
| unset (default) | 0700 | 0600 | root only. The off-host copy must run as root |
| a numeric GID | 0750 | 0640, group = that GID | root and that group, e.g. a dedicated `st-backup` group that the mirror's user belongs to |

The group mode applies to **daily** backups only: a directory whose name
starts with `20` (`npm run backup`'s default name is an ISO time, so it
matches; the nightly off-host copy, `ops/backup/st-backup-nas.sh`, copies
only those). A backup written
anywhere else (`npm run backup -- /path/pre-<sha>`, `st-control-*`, …) is made
for one operation, is not mirrored, and is always 0700/0600, whatever
`BACKUP_GROUP_GID` says.

A malformed value refuses the backup before anything is written.
`<WORKSPACE_ROOT>/.backups` itself is set only when the backup creates it, and
then to the daily mode (0750 in the group when `BACKUP_GROUP_GID` is set),
whatever the first backup's name: it is the dailies' container, and the
mirror has to go through it.

- **When the off-host copy runs as a non-root user** (`ops/backup/st-backup-nas.sh`,
  see `ops/README.md`), in this order:
  1. On the host, create a dedicated group and add the copy's user to it
     (`groupadd st-backup`; `usermod -aG st-backup <user>`). Note the
     numeric GID (`getent group st-backup`). This comes **before** the first
     backup with the GID: a 0640 file the copy can't read fails the copy.
  2. Set `BACKUP_GROUP_GID=<gid>` in `.env` and **recreate** the app container
     (`docker compose up -d --no-deps --force-recreate app`). The variable is
     a compose `environment:` entry, so `docker compose exec app npm run
     backup` only sees it after the recreate. Check it with
     `docker compose exec app printenv BACKUP_GROUP_GID`.
  3. Run one backup by hand, then the copy **as its user** (its `adopt
     <name>` publishes that one backup and nothing else), and check `status`.

  A backup that finds `.backups` readable by others while
  `BACKUP_GROUP_GID` is unset logs a `WARN`: that combination means a copy
  probably relied on the old world-readable modes.
- **Existing backups** keep their old modes until
  `docker compose exec app npm run backup:harden` brings them in line.
  - Without `-- --write` it is a **dry run** that only lists what would change,
    in two groups:
    - **daily**: `.backups` itself and every `20*` tree. They get the mode
      above, and the group when `BACKUP_GROUP_GID` is set;
    - **private**: everything else at the top of `.backups` (`pre-*`,
      `st-control-*`, `quarantine-*`, loose files). They get 0700/0600, and
      their group is left alone.
  - It **only narrows**: each entry ends at its current mode intersected with
    its group's mode, so it never adds a bit. A 0700/0600 backup stays
    0700/0600, and a 0644 file inside a private backup becomes 0600, not 0640.
  - A daily entry that the group still can't read after the pass (because
    someone made it stricter by hand) is listed as `group can't read …` and
    the command exits 2. Opening it is the operator's decision, by hand.
  - With `-- --write` it applies what the dry run listed.
  - It only runs on a directory named `.backups` that is not itself a backup
    (no `manifest.json` in it): the classes come from the names directly under
    `.backups`, so pointed at one backup it would classify that backup's own
    files.
  - It never follows a symlink, and it refuses a root that is one, that is not
    owned by the user running it, or that others can write to.
  - It does not enter a directory that someone else owns, that others can
    write to, or that is on another filesystem: such a directory could be
    swapped for a link while the walk is inside it. Those directories are
    listed and left untouched, contents included.
- **The off-host copy** keeps its own permissions:
  - `rsync -a` (or `-p`) carries the modes;
  - to set the destination's modes yourself, use `--perms --chmod=D0700,F0600`.
    `--chmod` **without** `--perms` only applies to files rsync creates: it
    leaves the files already on the destination as they are;
  - on a CIFS mount, the mount's `file_mode`/`dir_mode`/`uid`/`gid` options
    decide instead;
  - check the NAS side separately: its share's ACLs decide who can read it there.
- **Restore** runs as root, so it reads both modes.

A backup dir holds `db.sqlite`, `workspaces/<sid>.tar.gz`
(workspace + uploads dir, gzip because the image already ships it — level 1,
faster than tar's default 6 for a somewhat larger file, #1730), and
`manifest.json` written last — restore refuses a dir without it, so an
interrupted backup can't be replayed by accident.

`db.sqlite` is the whole database at one instant (SQLite's backup API, from a
read-only connection, while the server works), in rollback-journal mode: a
single file. It is checked when it is written — `integrity_check`,
`foreign_key_check` — and the manifest keeps its sha256, size, schema version
and rows per table. If any of it fails there is no manifest. To read one by
hand, open the copy read-only and immutable
(`sqlite3 'file:db.sqlite?mode=ro&immutable=1'`); **never open the live file
with the host's tools**. `ops/backup/st-backup-nas.sh` checks it that way
before publishing it.

**Web Push subscriptions (#560).** What a row is worth to someone who reads the backup:
- **Outside the deployment, nothing that pushes.** The frontend always
  subscribes with this deployment's `applicationServerKey`, and push
  services only accept a message signed with `VAPID_PRIVATE_KEY`. That key
  lives in `.env` and never in a backup; the manifest records only the
  public key (`vapidPublicKey`).
- **Inside the deployment, the endpoint is the subscription's identity.**
  `POST /api/push/subscribe` re-assigns an existing endpoint to the caller.
  The DELETE is owner-scoped since #566. So someone who can read a backup **and**
  has an account can point another user's browser at their own notifications,
  which also takes the row away from that user. They never receive the other
  user's notifications. See
  [SECURITY.md → Web Push endpoints](./SECURITY.md#web-push-endpoints-566).
- This is the reason to protect backups (#562), on top of what they already
  carry: password hashes, ciphertext, workspaces and `.env` files written by
  `writeEnvFile`.

**The subscriptions only work on a target with the same VAPID keypair.**
Restore still restores the rows, but warns when the target's key differs
(push services answer 403, which is not a "gone" status, so nothing prunes
the rows) or is unset (nothing is sent). Two ways out:
- install the source's `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`; or
- clear the rows (`DELETE FROM push_subscriptions`) and have each user turn notifications
  **off and then on**. Turning them on while the browser still holds a
  subscription for the old key fails, and `GET /api/push/status` keeps
  answering `subscribed: true` while a row exists.

A backup taken while push was not configured records no key; its rows are
restored without the warning.

Restore guards:

- **Existing database** (or a leftover `-wal`/`-shm`/`-journal` of one)
  refuses without `--force`.
- **Nothing else may have the database open**, `--force` included. The restore
  takes it out of WAL mode, which fails while any other connection exists, and
  holds an exclusive lock until the rename. A refusal changes nothing: stop the
  backend and repeat. If the installed file is not a database, or is damaged,
  the restore cannot tell and says so (`errcode 26`): make sure the backend is
  stopped, move `db.sqlite` and any `db.sqlite-wal`/`-shm`/`-journal` somewhere
  else by hand, and run it again.
- **`SECRETS_ENCRYPTION_KEY` mismatch aborts before any write** and has
  NO `--force` override — a wrong key silently corrupts every secret with
  no rotation path (see docs/SECRETS_ENCRYPTION_KEY.md). The check is one
  decrypt round-trip on a sample blob of the snapshot; the key must travel
  to the destination separately from the backup itself.
- An older schema is restored as it is; the backend migrates it when it starts.
- Workspace tarballs are entry-checked before extraction (paths must stay
  under `<sid>/`, `.uploads/<sid>/`, `.conversations/<sid>/` or
  `.st-control/<sid>/` — no traversal).
- **Control data is never extracted live.** The tarball may carry the
  session's `.st-control/<sid>/` and `.conversations/<sid>/REVOKED` /
  `LIFTED` — inert data of the retired conversation capture and recreation.
  Restore keeps them out of the live extraction, stages them under
  `<WORKSPACE_ROOT>/.restore-evidence/<backup>-<random>/` (0700, never read
  by the backend; remove it by hand when no longer needed) and installs
  nothing of them.
- **Tampered backups.** Every `workspaces/<name>.tar.gz` must be named
  after a session listed in that backup's manifest (refused before any
  write otherwise); a session's root dirs must be directories, and nothing
  under `.conversations/<sid>/` or `.st-control/<sid>/` may be a link.
- **`REVOKED_ALL`.** `.conversations/REVOKED_ALL`, when present, is copied
  to `<backup>/REVOKED_ALL` (`globalRevocation: true` in the manifest) as
  inert data; restore leaves it in the backup dir.
- Member names must be canonical (`<sid>//`, `<sid>/./`, `./<sid>` are
  refused): tar treats them as the same path, the type rules would not.

Previously-`running` sessions land as `stopped` with a NULL container id
— the destination host has none of the source's containers, matching what
`reconcile()` would conclude. Start them from the UI after restore.
Running sessions are not quiesced during backup; for a coherent snapshot
of an active deployment, stop sessions first (workspaces of stopped
sessions are always consistent).

**Backing up with live sessions.** A running session (Claude Code rewriting
`~/.claude/…`, a build writing files) makes tar report `file changed as we
read it`, `File removed before we read it` or `File shrank by N bytes;
padding with zeros` and exit 1. The backup tolerates exactly that, and
nothing else:

- tar exit 1 is accepted only when **every** stderr line is one of those
  three diagnostics; any other line (e.g. `Cannot open: Permission
  denied`), exit 2, a signal, or exit 1 with no recognised line fails the
  run with no `manifest.json`;
- every tarball is then read back end to end (`tar -tzf`: gzip CRC + all
  headers) before the manifest is written — a damaged archive fails the
  run;
- the affected workspace gets `concurrentChanges: {count, paths, truncated}`
  in `manifest.json` (first 100 paths, each `changed`/`removed`/`shrank`)
  and the run logs a `[backup] workspace <sid>: N file(s) changed while
  being archived` warning.

What that backup is: a complete, restorable archive of every workspace, in
which the listed files may hold a mix of old and new content, a
zero-padded tail (`shrank`), or be missing (`removed`); files not listed
are as of the moment tar read them, and different workspaces and the
database are not from the same instant. It is a recovery point, not a
consistent snapshot. Check the manifest:

```bash
python3 -c 'import json,sys; m=json.load(open(sys.argv[1]));
[print(s, w["concurrentChanges"]["count"]) for s,w in m["workspaces"].items() if "concurrentChanges" in w]' \
  <backupDir>/manifest.json
```

If a listed path matters (a database file, a repo's `.git/index`), stop
that session and take another backup.
