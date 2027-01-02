# Security model

Read this before exposing the backend to the public internet.

## Threat model

The backend's job is to spawn, attach to, and kill Docker containers
on demand. To do that, `docker-compose.yml` bind-mounts the host's
`/var/run/docker.sock` into the backend container:

```yaml
volumes:
  - /var/run/docker.sock:/var/run/docker.sock
```

This is the standard tradeoff for a session-orchestrator design, but
the consequences need to be explicit:

- **The backend has full Docker daemon access.** The Docker API the
  socket exposes is unauthenticated to anything that can `connect(2)`
  to it. There is no per-endpoint ACL on a vanilla socket.
- **An RCE in the backend is host root.** An attacker who reaches
  arbitrary code execution inside the backend container can ask the
  daemon to start a privileged container that bind-mounts the host
  rootfs and chroots into it. There is no container-level mitigation
  for this once the socket is reachable.
- **The session containers themselves run unprivileged** (no
  `--privileged`, no extra capabilities — except `NET_BIND_SERVICE` for a
  session created with `allowPrivilegedPorts` —, no host PID/net namespaces).
  The socket exposure is a backend-trust property, not a session-
  trust property.

### Admin privilege boundary

An `is_admin=1` account is a **fully trusted operator**, not a
scoped-up user. Beyond the cross-user dashboard (list, force-stop,
force-delete, edit resource caps), an admin can **operate any user's
session** — attach to the live terminal with full write, edit its env
vars and exposed ports, create/delete/search its tabs, run exec, and
**start** a stopped session (#429) — via the same `is_admin` flag, read
from the database on each check (`assertCanOperate`, owner-OR-admin). Stop and delete stay owner-driven
(the owner and the idle sweeper own teardown). This is
distinct from the read-only **tech-lead** role (`assertCanObserve`,
group-scoped, no write). Every cross-user attach is recorded in
`session_observe_log` with `mode='observe'|'operate'`, giving the
owner and other admins an audit trail of who watched vs. who drove
their session — a detective control, not a preventive one. Treat
admin credential compromise as equivalent to compromise of every
user's session data; scope admin accounts accordingly.

### Cookie-authenticated writes and CSRF

The session cookie is `SameSite=None` in production (Pages → Tunnel is
cross-site), so it rides along with requests from any site. CORS does not
stop such a request: it only decides whether the foreign page may READ the
answer, and a "simple" request — an HTML form POST, a `fetch` with no body
or a `text/plain`/multipart one — is sent without a preflight.

**Rule: every non-safe method (POST/PUT/PATCH/DELETE) passes
`requireAllowedOrigin`** (`auth.ts`, mounted in `index.ts` before every
route, after the port dispatcher): a request whose `Origin` is not in
`CORS_ORIGINS` gets `403 bad-origin` before any route runs. `Origin: null`
(a sandboxed iframe, a `data:` page, some redirects) is always refused. A
request with no `Origin` passes — that is not a browser (`st`, the runner,
curl, the ops kit). `CORS_ORIGINS=*` blocks nothing outside production and
admits no browser origin in production. GET/HEAD/OPTIONS are not gated,
so a GET route must never change state. WebSocket upgrades have their own
gate with the same allowlist (`isAllowedWsOrigin`), and so do the apps
behind the port dispatcher (`portDispatcher.ts`).

On top of that, every cookie-authenticated multipart route requires
`X-ST-Upload: 1` (which forces the preflight) and answers `403
upload-header-required` before the parser reads a byte: `/api/acp/shared`,
`POST /sessions/:id/files` and `POST /sessions/:id/fs/upload`.

### Exposed ports and the shared parent domain

With `COOKIE_DOMAIN` on the parent domain, the browser sends the session
cookie to every `p<port>-<sid>.<base>` host. The port dispatcher reads it to
authorise and removes it before proxying, and drops any `Set-Cookie` named
`st_token` in the upstream's answer (HTTP and WebSocket handshake). Accepted
residual risk of the shared parent domain: a page served from an exposed port
can still write a cookie for the parent with its own JS (`document.cookie`,
same name and another Path) — it cannot mint a valid JWT, but it can log the
owner out or fix them into another valid session.

## Recommended deployment posture

- **Do not expose port 3001 directly to the internet.** Treat the
  backend as a private service.
- **Run behind Cloudflare Tunnel** (see [DEPLOYMENT.md → With Cloudflare Tunnel](./DEPLOYMENT.md#with-cloudflare-tunnel))
  so the origin needs no inbound ports. The tunnel terminates at
  Cloudflare; the home server only makes outbound connections. The
  project's `docker-compose.yml` publishes `${PORT:-3001}:3001` on every
  interface, and Docker's published ports bypass host firewalls such as
  ufw: behind a tunnel, change it to `127.0.0.1:${PORT:-3001}:3001`.
- **Gate the tunnel hostname with Cloudflare Access.** A short Access
  policy ("emails matching me@example.com") in front of the tunnel
  hostname turns "anyone on the internet" into "people who can prove
  they're me" before any HTTP request reaches the backend. The
  in-app JWT auth is still the primary control; Access is a hard
  belt around it.
- **Keep the host patched and the backend image rebuilt.** Both the
  Node runtime and the dependencies in `backend/package.json` are
  CVE-bearing surfaces, and an unpatched RCE there inherits the
  socket-access blast radius above.

## Secrets at rest

`secret`-typed env entries are AES-256-GCM encrypted before they are
written to the database (key: `SECRETS_ENCRYPTION_KEY`). The threat model is "a
compromised database export hands an attacker only ciphertext."

**Enabling per-session `.env` materialisation breaks that guarantee for
the materialised values.** When a session sets `config.writeEnvFile`
(#277), the bootstrap stage writes ALL env var entries — `plain` values
verbatim and `secret` values decrypted — as plaintext `KEY=VALUE` lines
into `/home/developer/workspace/.env`, which is the bind-mounted
workspace, host path `<WORKSPACE_ROOT>/<sessionId>/.env`. `chmod 600`
limits reads inside the container, but the cleartext now lives on the
host filesystem, not just encrypted in the database.

Three consequences operators should weigh before enabling it:

- **At-rest encryption no longer covers those values.** Anyone with
  read access to `WORKSPACE_ROOT` on the host sees the secrets in the
  clear, independent of `SECRETS_ENCRYPTION_KEY`.
- **The cleartext `.env` survives a soft delete.** `DELETE
  /api/sessions/:id` (without `?hard=true`) preserves the workspace dir
  so the session can be restored — so the `.env`, and the secrets in it,
  persist after the session is "deleted." Use `?hard=true` (which runs
  `purgeWorkspace`) to actually remove a session whose `.env` held
  secrets; a plain soft delete leaves them on disk.
- **No API rewrites the on-disk `.env` after create-time bootstrap.** The
  file is written once, during the create-time bootstrap pipeline.
  Editing env vars via `PATCH /sessions/:id/env` updates only the legacy
  `sessions.env_vars` column — it touches neither the typed
  `session_configs` store that `writeEnvFile` reads nor the file on disk.
  So there is no rotate-in-place path: a leaked secret's old cleartext
  stays in the host `.env` until the session is hard-deleted (and
  recreated).

This is an explicit, opt-in feature (off by default). Leave
`writeEnvFile` unset for sessions whose secrets must stay
encrypted-at-rest, and prefer hard delete for any session that used it.

## Claude CLI state at rest

The session image persists Claude CLI state in the bind-mounted
workspace so it survives container recreation (`POST
/sessions/:id/start`, reconcile after a host reboot): the entrypoint
symlinks `~/.claude` and `~/.claude.json` to
`<WORKSPACE_ROOT>/<sessionId>/.st/claude-state` and `.st/claude.json`
on the host. Without this, every recreate forced a re-login and
orphaned the session transcripts `claude --resume` / `--continue`
replay. The `.st/` root carries a `*` self-.gitignore so that when the
workspace is a repo checkout (the normal cloned-session case), a
`git add -A` cannot commit the state into the user's repo — that
protects the git surface only; everything below about host-side
readers still applies. (#371 briefly targeted
`<workspace>/.claude{,.json}` directly, which collided with a repo's
project-level `.claude/` config dir — #377.)

That state includes material operators should be aware of:

- **Conversation transcripts** (`.st/claude-state/projects/`) — the
  full content of every Claude conversation run in the session, in
  cleartext JSONL. Anything the user pasted into a conversation
  (including secrets) is in there.
- **OAuth credentials** (`.st/claude-state/.credentials.json`) — a live
  Anthropic token, `chmod 600` but cleartext on the host filesystem.
- **SSH private keys** (`.st/ssh/`) — the session's `~/.ssh` is
  persisted here too, so any private keys the user generates or copies
  in live cleartext on the host under `<WORKSPACE_ROOT>/<sessionId>`
  (`chmod 600`, but not covered by `SECRETS_ENCRYPTION_KEY`). Backing up
  or sharing a workspace dir now also copies whatever keys the session
  can push with.
- **Repo access token** (`.st/git-credentials`, and for github.com
  `.config/gh/hosts.yml`) — a session created with a repo on `auth:
  "pat"` keeps the PAT after the clone, like SSH keeps its key, so
  `git fetch`/`push` and `gh` work without a manual login
  (`bootstrap/cloneRepo.ts` header). `chmod 600` / gh's own file, both
  cleartext on the host; `.config/gh/` is excluded from the clone's git
  index only via its local `.git/info/exclude` when the clone is the
  workspace root. Concretely: the token sits **in the clear in the
  workspace** (anyone who can read `<WORKSPACE_ROOT>/<sessionId>` or
  open a terminal in the session can use it), it **survives a soft
  delete** (only `?hard=true` removes it, or revocation at the git
  host), and it **goes into the session's tarball in `npm run backup`**.
  Use a **fine-grained PAT scoped to the one repository, with an
  expiry date** and only the permissions the session needs, never a
  classic token with account-wide scopes.

Same consequences as the `writeEnvFile` section above, for the same
reason (the workspace bind mount is the persistence boundary):

- **Anyone with read access to `WORKSPACE_ROOT` on the host sees
  transcripts and the token in the clear.** Neither is covered by
  `SECRETS_ENCRYPTION_KEY` — that only protects `secret`-typed env
  entries in the database.
- **The state survives a soft delete.** `DELETE /api/sessions/:id`
  preserves the workspace dir so the session can be restored — the
  transcripts and token persist after the session is "deleted." Use
  `?hard=true` (which runs `purgeWorkspace`) for sessions whose
  conversations or credentials must actually be destroyed.
- **There is no rotate-in-place path.** Revoking the Anthropic token
  requires `claude /logout` inside a running session (or revocation on
  the Anthropic side); deleting transcripts requires removing
  `.st/claude-state/projects/` in the workspace or a hard delete.

Unlike `writeEnvFile` this is not opt-in — persistence is the point of
the feature, and the alternative (state evaporating on every recreate)
was a standing bug, not a privacy control anyone relied on.

## Backups carry the tools' credentials

`npm run backup` writes one tarball per session with the workspace **as it is on
disk**, and the uploads with it. That includes everything listed in the section
above: the agent's tool credentials (the Claude login in
`.st/claude-state/.credentials.json`, `gh` and the repo token, SSH keys), the
conversation transcripts and any `.env` that `writeEnvFile` wrote, all in the
clear. Only the database's `secret`-typed values and project secrets are
ciphertext (`SECRETS_ENCRYPTION_KEY`).

So **the backup destination needs the same care as the host**: who can read
`<WORKSPACE_ROOT>/.backups/` or the NAS copy can use those credentials. This is
an accepted risk — the owner's decision of 2026-12-11 (Etapa 5.5, #1067) — rather
than stripping or encrypting them in the backup, which would make a restored
session lose its logins. Revoking a credential at its provider is the only way to
make an old backup's copy useless.

## Retired conversation capture data at rest

Conversation capture was removed, but its data was not deleted:
`<WORKSPACE_ROOT>/.conversations/<sessionId>/` still holds, in cleartext,
the event logs captured while it ran (the user's prompts, the assistant's
displayed text, tool names and structural summaries of tool inputs), with
the same sensitivity as the CLI's own transcript under `.st/claude-state`.
Nothing reads it any more and no API serves it. It sits outside every
container mount, soft delete keeps it, `?hard=true` purges it with the
session, and `npm run backup` still carries it in the per-session tarball
(treat backups accordingly).

## Browsing workspace files from the browser

The Workspace Explorer (`GET /api/sessions/:id/fs/*`) and the file
download route (`GET /api/sessions/:id/files`) read the session
workspace straight from the host bind mount with the backend's
privileges (typically root), so both go through one hardened opener
(`backend/src/workspaceFiles.ts`):

- **Owner-only.** Ownership is checked before any filesystem access, not
  via the observe tier: group leads and admins can't read workspace files
  through these routes (they'd be an unaudited widening of what
  observe/operate grants). A foreign session answers the same 404 as a
  missing one.
- **Containment.** Lexical resolve + prefix check, realpath of the
  parent, `O_NOFOLLOW | O_NONBLOCK` open, then a re-check of what the
  fd *actually* points at via `/proc/self/fd/<n>` — so a symlink or
  directory swapped in by code inside the container between check and
  open is still caught (on Linux this check is mandatory; a failure to
  read the link fails the request). Symlink leaves are never followed.
- **Restricted paths.** Credential-bearing paths are refused with 403
  even to the owner: `.st/` (Claude OAuth state, transcripts, SSH keys —
  see above), `.ssh/`, `.git/`, `.config/gh/`, `.vscode-cli/`,
  `.aws/`/`.kube/`/`.docker/`/`.gnupg/`, `.env` / `.env.*` (templates
  like `.env.example` allowed), `.envrc` / `.direnv/`, private-key and keystore extensions,
  `.netrc` / `.npmrc` / `.git-credentials` and similar. It's a denylist,
  so best-effort: it keeps secrets out of one-click browser
  copy/download/screenshots, it is **not** a sandbox — the owner can
  still `cat` anything from their terminal.
- **Bounded reads.** Previews read at most 1 MiB (never the whole file);
  inline images are capped at 10 MiB, streamed with backpressure, and
  served from an extension allowlist with `nosniff`,
  `Content-Disposition: attachment`, and a `sandbox` CSP so an SVG can't
  run script on the API origin. Concurrent previews are capped per user
  and per process (429 when full), on top of the per-IP rate limits.

**Writing (`PUT /api/sessions/:id/fs/file`, #895).** Never from the host:
the backend is root there and the workspace is the agent's, so a host-side
write would race every symlink the agent can plant with root as the prize.
The write runs **inside the session container as `developer`**
(`backend/src/workspaceWrite.ts`), a fixed `python3 -I -c` script with the
root and the path as positional arguments and the content on stdin — so it
needs a running session. The parent is resolved with `realpath` first and
the resolved path is checked against the same denylist (a `docs -> .ssh`
symlink is refused as `.ssh/…`); the write then pins that directory as an
fd, refuses a symlink or non-regular leaf, checks the stdin's length and
sha256 (a cut stream writes nothing), and replaces the file atomically
(temp `O_EXCL|O_NOFOLLOW`, original mode, `fsync`, `os.replace`) only if
its sha256 is still the `baseHash` the client read (`409 stale` otherwise).
Accepted limit: an agent's write landing in the microseconds between that
last hash and the rename is lost. JSON bodies only (a `text/plain` PUT,
which skips the CORS preflight, is not parsed); a closed work's worktree is
not written. An answer the backend could not read is `outcome-unknown`:
the client re-reads before deciding.

Creating, renaming, deleting and uploading into a folder go through the
same script and the same two steps (resolve → denylist on what resolved →
the change on a pinned directory fd): create is `O_EXCL`/`mkdir`, never
over an entry; rename is `renameat2(RENAME_NOREPLACE)` with both sides
resolved and checked, inside one root (the workspace or one work, never
across); delete removes a symlink itself, never its target, a directory
only when empty unless `recursive=true`, and refuses a whole tree that
holds a `.git` or `.st` anywhere (`shutil.rmtree` walks by fds without
following links). The head of a two-segment rule (`.config` of
`.config/gh`) is neither renamed nor deleted recursively, and a tree
holding such a pair anywhere is not deleted (`restricted`): moving
`.config` to `cfg` would otherwise make `cfg/gh/hosts.yml` readable.
Batches (`fs/batch`, move or delete up to 200) are one run of the same
script with each item resolved and checked on its own. An upload is a
multipart POST, which a browser sends cross-site without a preflight (and
with the `SameSite=None` cookie): it must carry `X-ST-Upload: 1`, which
makes it preflighted — only the app's origins pass CORS — and is refused
with 403 before multer reads a byte otherwise (as `/api/acp/shared`).

**Search and folder download** read on the host like the rest of Files:
`walkWorkspace` opens every directory `O_DIRECTORY|O_NOFOLLOW`, proves it
by `/proc/self/fd` and lists it through that fd, never follows a link and
never enters or returns a restricted entry. The tar.gz is written by the
backend (no system `tar`, no argv from workspace names) from fds opened by
`openWorkspaceFile`; links and special files are left out (a link in an
archive points anywhere on the machine that extracts it), and an archive
over 512 MiB or past the walk's caps is refused rather than cut. The root itself can't be named. An upload lands in the
host's upload temp dir (never the workspace), ownership checked before
multer reads a byte, and goes into the container on stdin with its length
and sha256.

## Git Changes view

`GET /api/sessions/:id/git/{status,diff,log}` show a repository's branch,
changed files, one-file diffs and recent commits. Same owner-only gate
and the same restricted-path denylist as the Explorer (a committed
`.env`'s diff is refused with 403), plus:

- **git runs inside the session container, never on the host.** A
  repository is attacker-controlled input: `.git/config` can point
  `core.fsmonitor`, `diff.external`, a textconv driver or
  `core.sshCommand` at any command, and `core.worktree` / symlinks can
  point the "worktree" anywhere. Running `git status` over such a tree as
  root on the host would execute those; inside the container they run as
  the same unprivileged `developer` user that already runs the session's
  arbitrary code, so there is nothing to escalate to. The trade-off is
  that the view needs the session running (409 otherwise) — the Files
  view, which reads the host bind mount, does not.
- **No client-built commands.** Every invocation is a fixed argv (no
  shell): the only request-derived operands are a validated
  workspace-relative directory (`git -C <dir>`) and validated
  repo-relative paths passed after `--` as `:(top,literal)` pathspecs, so
  a file called `-rf` or `*.ts` is an operand, never an option or a
  glob. Diff output flags (`--no-ext-diff --no-textconv`) and
  per-invocation config (`core.fsmonitor=false`, `core.pager=cat`,
  `color.ui=never`) override anything the repo or user config sets.
- **The denylist is enforced on what git resolves, not on what was
  typed.** A clean-looking operand can still reach restricted content —
  a pathspec naming a directory matches every file beneath it (`src` →
  `src/.env`), `git diff --no-index` opens worktree paths through the OS
  and so follows a symlinked parent (`alias → .st`), and `git -C <dir>`
  follows symlinks too. So, before any content is produced: (1) every
  request runs `git rev-parse --show-toplevel --show-prefix` and refuses
  (403 `outside-workspace`) unless the repository's *real* top level is
  exactly where `dir` lexically says inside the workspace — this also
  catches a `core.worktree` pointing elsewhere; (2) a diff first asks git
  which entries the pathspec matches (`git diff --raw -z`, or `git
  ls-files --others` for untracked files — git's untracked walk never
  descends into a symlink) and proceeds only when that is exactly the
  one requested file; the names git reports — the old side of a rename
  included, which the client can only hint at — must pass the
  denylist (403 `restricted`), a directory or several matches is 400
  `not-a-single-file`, and no match is an empty diff; (3) the patch git
  then produces is refused if it spans more than one file. The window
  between (2) and the patch is a race the session owner could only run
  against themself inside their own container (these routes are
  owner-only), and (3) closes the "file became a directory" variant of
  it. The denylist stays name-based: a rename *away* from `.env` is
  listed as restricted (so the UI never asks), but requested without the
  old-name hint git reports an addition under the new, non-restricted
  name — the same bytes the Files view would preview under that name.
- **Read-only in deed.** Nothing here stages, commits or moves refs.
  `GIT_OPTIONAL_LOCKS=0` keeps `git status` from taking the index lock at
  all; `git diff` may still refresh the index's *stat cache* in place
  (identical tracked content, through the normal `index.lock` protocol,
  and it backs off silently if the user's own git holds the lock — both
  pinned by `gitReadOnly.integration.test.ts` against real git).
  `GIT_TERMINAL_PROMPT=0` prevents credential prompts from hanging a
  request; `GIT_CEILING_DIRECTORIES=/home/developer` stops repository
  discovery from walking above the workspace.
- **Bounded.** Each command runs under coreutils `timeout` (20 s) with a
  host-side backstop; stdout is capped (2 MiB status, 512 KiB diff, 256
  KiB log — `truncated` is reported, never silently cut); the change list
  is capped at 2000 entries and the log at 50 commits. Concurrent git
  requests are capped per user (2) and per process (8) with 429, on top
  of a per-IP rate limit — and a slot is held until the git process has
  actually *ended* and the response has been sent, not until the client
  hangs up: a docker exec cannot be cancelled, so a disconnecting client
  (or one that aborts a fetch) would otherwise turn the cap into no cap.
  For the same reason output past the byte cap is drained rather than
  the stream destroyed, so "finished" means the process exited (the
  in-container `timeout` bounds the drain). Within one request, parallel
  execs are awaited to completion even when one of them fails early
  (`allSettledOrThrow`), so a 403 decided by the location check is not
  sent — and the slot not returned — while the sibling git process is
  still running. The frontend runs its own requests through one FIFO
  (a status+log batch or a diff at a time, the turn reserved before any
  await; nothing is aborted) to stay within its two slots. The UI stops rendering a
  diff past 5000 lines on every rendering path.
- **Diagnostics.** On failure only the first line of git's stderr (capped,
  URL credentials scrubbed) reaches the client.

Known limitation: a stopped session can't be inspected. Running git on
the host in a throwaway, network-less sandbox container over a read-only
mount of the workspace would close that gap and is the documented
follow-up; it was left out of v1 to keep the trusted computing base of
the first version small.

## Web Push endpoints (#566)

A browser's push subscription carries an `endpoint` URL, and the backend
POSTs every notification to it from inside its own network (the bell
sweeper, `webPush.sendToUser`). The endpoint comes from the client, so it is
checked (`backend/src/pushEndpoint.ts`):
- **On subscribe**, `POST /api/push/subscribe` refuses with 400
  `endpoint-not-allowed` anything that is not https on port 443, that carries
  `user:password`, whose host is an IP literal (any form the URL parser
  normalises: `2130706433`, `0x7f.1`, `[::ffff:…]`), whose host is not a
  plain DNS name, or whose host is not on the push-service list
  (`PUSH_ENDPOINT_HOSTS`, default: FCM, Mozilla autopush, Apple, WNS).
  web-push connects using the legacy `url.parse`, which cuts a host at
  characters WHATWG keeps (`https://127.0.0.1'.push.services.mozilla.com/`
  reached 127.0.0.1), so the endpoint must also parse to the same host, port
  and scheme under `url.parse`. A test sends every case through the real
  web-push and checks where it would connect.
- **On every send**, a stored endpoint is checked again. One that fails (stored
  before #566, or the list was narrowed) is never sent to; the row is kept
  and the reason logged, never the endpoint.
- **Every send** has a 10 s timeout, so an endpoint that accepts a connection
  and never answers no longer holds a socket.

Without this, any account could register `https://<internal host>:<port>/…`
and make the backend send blind requests there, learning from whether the row
survived (a 404/410 deletes it) what answered.

**What an endpoint is worth.** Inside the app the endpoint is a subscription's
identity. `DELETE /api/push/subscribe` deletes only the caller's own row and
always answers 204, so it neither silences another user's browser nor says
whether someone else holds the endpoint. `POST /api/push/subscribe` still
re-assigns an existing endpoint to the caller: that is how a shared browser
follows whoever is logged in (#355). Someone who has an account and read a database
export or a backup can therefore point another user's browser at their own
notifications; backups are protected for that reason (#562). Changing the
re-assignment rule is a separate decision (#566).

## ACP agents

Always available; a session is an agent only when created with `acpAgent`
([ACP_AGENTS.md](./ACP_AGENTS.md)). What changes for such a session:

- **The agent acts without asking.** The runner sets `bypassPermissions` on its ACP session. The
  container's hardening (unprivileged user, no capabilities, `no-new-privileges`) still bounds it,
  but nothing protects the session's workspace, its credentials (Git, `gh`, the Claude login) or
  anything those reach from what the agent decides to do — the same posture as the `claude` alias in
  a traditional session.
- **The Claude account's connectors are off by default** (#1705). Connectors connected to the
  Claude account act on outside services with the permissions the account gave each one, and with
  `bypassPermissions` nothing asks before a call. So the runner starts every agent session with them
  off, set in what it sends when it opens the session; the person turns them on per agent in «Ajustes
  del agente», all or nothing, and only for that agent. A Manager never gets them. Like the Manager's
  profile, this is surface reduction, not a boundary: everything in the container runs as one user.
- **Agent credentials.** Each runner gets `ST_TOKEN = acp1.<agentId>.<HMAC>` (the runner routes only)
  and gives each ACP session one of its own, `acp1.<agentId>.<w|c>.<work|conversation>.<HMAC>` (every
  other agent route; what it sends is attributed to the message running in that session), keyed by a
  subkey of `SECRETS_ENCRYPTION_KEY`; they are never stored and are recomputed on launch. They tell an
  agent's own executions apart so that a send is not attributed to the wrong one; they are not a boundary between
  them: everything in the container runs as one user. Together they authorize only the
  `/api/acp` surface for that owner's agents: sending and reading the owner's agent messages, the
  works and tasks of the agent's project, shared files (§4e of ACP_AGENTS.md), its project's secret
  values while a message of it runs (below) and the runner protocol — no session, file, exec or admin route, no project feed, and it cannot answer a
  question addressed to the person or start a login. Anything running in the container (the
  agent, a dependency it installs) can read them from the processes' environment, so treat an agent
  session as able to message every agent of the same owner. Rotating `SECRETS_ENCRYPTION_KEY`
  invalidates all agent tokens (and, as documented above, every stored secret).
- **Runtime mount.** The runner and adapters are bound read-only at `/opt/st-acp`; an agent cannot
  modify the code that drives it or other agents' runtime. Adapter versions are pinned by directory;
  installing one runs `npm install` of that exact version on the host's workspace volume.
- **Message content** is stored in the database (`agent_messages` and its search index
  `agent_messages_fts`, and the questions and answers in `agent_questions`) in clear text, like session metadata, and is included in backups. Do not send
  secrets in messages or answers.
- **Scope is decided by the server.** A person chooses where a message goes (the web UI posts in a
  project's topic); an agent never chooses scope or topic (its requests inherit them from the message
  it is working on), so
  an agent cannot move a private exchange into a project's chat. Live events (`/ws/acp`) go only to
  the owner's own sockets.
- **Login from «Ajustes del agente»** (*Conectar cuenta*) runs, in a Terminal tab of that agent's session, a command
  the adapter advertised. The backend accepts only a program under `/opt/st-acp` or `/usr/(local/)bin`
  with arguments from a plain alphabet (no shell syntax), and only the owner can start it. The
  credentials land in that session's own `~/.claude`.
- **Instructions and skills from the UI** (#938, owner only; ACP_AGENTS.md §2a). Both are read and
  written inside the agent's running container as `developer` by fixed scripts, never on the host.
  A skill is installed only from `https://github.com/<owner>/<repo>` at a 40-hex commit, by a partial
  fetch with hooks and submodules off and nothing of the repository run; a symlink or submodule in the
  folder refuses it whole, and an existing skill is never replaced. `include: "text"` copies only
  `.md` and images and refuses a `SKILL.md` that runs commands when it loads; `include: "all"` copies
  scripts too, and an installed script then runs with the agent's `bypassPermissions` — installing one
  is trusting that commit's code. An agent's credential gets 403 on these routes.
- **Network.** Runners reach the backend over `SESSIONS_NETWORK`; the backend authenticates them by
  token, not by source address.

## Agents' isolated browsers (#576, phase 1)

`st browser open` ([ACP_AGENTS.md §4j](./ACP_AGENTS.md#4j-isolated-browser-576-phase-1-local)) makes the
backend create a container through the Docker socket. The boundary is the code, so:

- **The create spec is fixed** (`backend/src/browser/spec.ts`): the Playwright image by digest, user
  `pwuser`, `CapDrop: ALL`, `no-new-privileges`, init, read-only root with tmpfs `/tmp` and home, network
  `none`, 0 binds, no variable of ours, 1.5 GiB / 512 pids / 2 CPU. From the agent come only the ports
  (validated against its work's range) and a lifetime (1 min–2 h, a label). The host's AppArmor
  (`docker-default`) applies: never `apparmor=unconfined`, which besides dropping the confinement breaks
  Chromium's sandbox on this host.
- **Seccomp:** Playwright's profile (vendored, hash-pinned) with ONE rule changed — `chroot` without the
  `CAP_SYS_CHROOT` condition — so Chromium's zygote can chroot inside its own user namespace while the
  container holds no capability. A test fails if the derivation changes anything else. The profile does
  allow creating user namespaces in that container (residual risk: hostile content served by the
  agent's own app + a Chromium sandbox escape + a kernel bug).
- **Sandbox always on, fail-closed.** There is no `--no-sandbox` path: a Chromium that cannot start its
  sandbox aborts, the browser is removed and `open` fails. The final check is in production after the
  deploy (the CI runner's AppArmor is not the host's).
- **Two paths in, both ours, both through the backend.** Control: `/ws/browser/<id>` ⇄ `docker exec` ⇄
  CDP on the container's loopback; the target port is fixed, and every connection checks the work's
  credential, its run, and that the browser is that agent's and that work's. Ports: a mux exec in the
  browser listens only on the authorised ports; the backend checks the port again per connection and
  relays to the agent's OWN container loopback by exec — the browser gains no route. Chrome refuses a CDP
  WebSocket whose Origin is a page (no `--remote-allow-origins`), so a page cannot drive its browser.
- **Work boundary:** every route and the tunnel act only on the browser of the credential's agent in
  the credential's work, and not past its expiry. What it does not cover: the local CDP port of `st
  browser open` listens unauthenticated on the agent's container loopback, and every work of an agent
  shares that container — any of its processes can use it. Agents do not share containers.
- **What it does not protect:** what the agent's app reaches (a dev proxy), and the agent's judgement
  over what it reads.
- **Off without a deploy:** `BROWSER_MAX_TOTAL=0`. Leftovers of a backend that died without its
  shutdown are removed at its next start; by hand: `docker rm -f $(docker ps -aq --filter
  label=io.shared-terminal.browser=1)`.

## The Manager (8B)

The Manager ([ACP_AGENTS.md §4k](./ACP_AGENTS.md#4k-the-manager-8b)) reads across the projects the
person authorised. Every limit on it belongs to one of three classes, and only the last is a boundary:

| Class | What | For the Manager |
|---|---|---|
| **(a) What the model does not need** | Tools, skills, MCP, connectors, the development protocol | Removed: less context and noise. Not security |
| **(b) Runtime configuration** | What the runner puts in the ACP session: the tool allowlist (`Bash`, `Read`, `Write`, `Edit`), `strictMcpConfig`, environment flags, the pinned memory folder and the `PreToolUse` hook (`acp-runtime/manager-hook.mjs`) | Applied, and failing closed (no hook file or an adapter off `MANAGER_ADAPTERS`: the message fails, never a fallback). **Surface reduction, not a boundary**: it holds while Claude Code honours hooks and session options the way the version on the list did; a new version can change that, which is why one is added only after the battery runs on it. In the lab, a model that could write its own `settings.json` turned its hooks off and ran what was refused — that is why its file tools reach only its memory folder |
| **(c) Guarantees of the backend and the environment** | What the backend allows the session's `ST_TOKEN`, and the container's hardening (`CapDrop: ALL`) | The only boundary. Every "the Manager cannot" is here, tested with its credential and **without** the hook |

**What the backend guarantees**, on the Manager's credential, whatever runs in its container:

- **Its profile** comes from its row on every claim and never changes (trigger); a database the backend
  of before 8B reads still refuses to run its messages (`manager-profile-required`).
- **Reads are authorised per request**: its space, or a live common project on the person's list, checked
  in the statement that resolves the project and never cached. Outside the list — archived, removed,
  another person's, nonexistent — the same 404. Search, feeds, Pendientes, Metrics, attachments of other
  projects, other agents' waits and every decision route stay closed to it as to any agent.
- **No agent writes to it** (`manager-owner-only`), so an agent of one project cannot ask it about
  another and read the answer.
- **Its sends are narrow (8C)**: one plain message to one agent of a project on the list **whose
  asking the person turned on** (`can_send`, off by default: being on the list still authorises only
  reading), only from a turn whose root is a message of the person in a conversation — never from a
  digest or a reminder. No task, work, attachment, team or second recipient (`manager-plain-send`); an
  unknown, foreign or unlisted recipient is one 400 that does not say which. One request per message of
  the person and project (`--again` up to 5), checked with the list and the recipient in the INSERT, so a
  revocation lets no later send through. **No authority travels with it**: the chain is born in the
  space, so the recipient gets no secret of its project (`chain-outside-project`), cannot read the
  person's message, approves no scope with it, and from the request's topic cannot leave its project
  (`recipient-other-project`) nor write to the Manager. The reply comes back to the person's
  conversation only while the project is on the list; removing it fails what was queued and the reply
  not yet delivered. The text is the model's: the person sees it exactly, on its card — that is the
  control, not a prevention ([ACP_AGENTS §4k.1](./ACP_AGENTS.md#4k1-the-manager-asks-the-projects-8c)).
- **What a request asks is bounded, and said as exactly what is enforced (8C.1)**: a project's mode
  is «Solo lee», «Consulta y pide propuestas» or «También encarga ejecución, con tu confirmación» — no
  execution without it. Under a consulta or a propuesta the recipient **cannot open a goal nor a new
  work** for that request (the goal's refusal is a trigger in the data, so it also holds under a
  rollback; the work's is in the route); that it does not implement by another way — a work that
  existed, a task under an existing epic, its main checkout — is asked by its header, not enforced.
  Nothing says «solo lectura» or «no puede implementar». An execution request is a draft the person
  confirms with its exact text, a route only her browser session reaches (the Manager and any agent:
  403), every condition checked again at that moment. Modes are stored so the image of 8C reads 2
  and 3 as off: a rollback never widens what the Manager may send ([ACP_AGENTS
  §4k.2](./ACP_AGENTS.md#4k2-requests-with-a-criterion-type-execution-and-joint-wait-8c1)).
- **Secrets are closed**: refused by profile before any other check, in a space that admits none.
- **Writes stay in its space**: reading a project gives no write in it.
- **Its profile is the person's**: `GET`/`PUT /manager/profile` take only the person's browser session;
  any agent's `ST_TOKEN`, the Manager's included, is 403 — the Manager cannot rewrite the preferences
  that frame its own protocol. Those preferences are manner, never permission: the protocol says so in
  its last line, and every limit above holds whatever they say.
- **Deleting a memory reaches only its memory**: `DELETE /manager/memory/<file>` is the person's, takes
  a plain `*.md` name that must also be one of the entries the backend lists in the Manager's memory
  folders, and deletes inside the container — a symlink itself, never its target; the index is
  rewritten by the hash it was read with. Nothing outside those folders is named by the request.
- **No skills, a short instructions file**: the skills routes refuse the Manager for every method, and
  its `~/.claude/CLAUDE.md` takes at most 4 KiB (a common agent's, 1 MiB).

**Residual risk accepted for the personal pilot: the model's credential.** The Manager's Claude login is
in its container's `~/.claude`, like every agent's. The hook keeps `Read` and `-f` away from it, but that
is (b): if the hook stopped holding, what could leak is the person's own model credential, inside their
own installation. And while (b) holds the Manager has no free shell, no web and no MCP to send it with;
the container's network egress is otherwise unfiltered (#814). Moving the credential out of an agent's
reach, and filtering egress, are decisions before collaborators or more than one person — not part of 8B.

**Revoking is not forgetting.** Removing a project from the list cuts the reads **from that moment**. It
undoes nothing earlier:

| What | Why it stays | How it stops being used |
|---|---|---|
| What was already sent to the model | It left the installation with each call | It cannot be withdrawn |
| The context of open and resumable sessions | It is the conversation's history with the model | «Reiniciar contexto» |
| The messages of the Manager's conversations | They are the person's history; the Manager can reread them | Delete the conversation |
| Its native memory | Files in its workspace | «Borrar» one (it deletes that file and its index line, but an open conversation may keep what it read until «Reiniciar contexto»), or «Reiniciar memoria completa» (deletes them all) |
| The transcripts of its sessions, the runner's logs and session files | Files in its workspace | «Reiniciar memoria completa» (deletes them, after raising the epoch) |
| The knowledge of its space | Rows in the database | «Reiniciar memoria completa» **archives** it: archived is not deleted — the rows stay, and in backups |
| Temporary copies in its container's `/tmp`: attachments it downloaded, parts of a long read | Copies of what stays in the conversation or the project | Not by a reset: they expire (below) |
| Backups | Earlier copies | They do not change |

**The two resets.** «Reiniciar contexto» deletes nothing: every conversation starts a new session from
its next message. «Reiniciar memoria completa» deletes, inside the Manager's container, its memory files
and a fixed list of its session files — the transcripts under `~/.claude/projects/<p>/` and the runner's
per-message logs and session files under `.st/acp` — and archives its knowledge; the list, the order and
the errors are in [ACP_AGENTS.md → The two resets](./ACP_AGENTS.md#the-two-resets-post-apiacpmanagerreset).
The request names no path: the backend lists by fixed patterns on its bind mount and deletes inside the
container with each root fixed by it, never following a link. **What it does not delete**: the
messages, the archived knowledge rows and the backups; what the model provider already received; and
the temporary copies in the container's `/tmp` — an attachment the runner downloaded
(`/tmp/st-attach`, kept up to 7 days) and the parts of a long read kept by `st` (`/tmp/st-pages-<uid>`,
until the next long read or until the container is re-created). The confirmation promises nothing about
those copies.

The interface says the same when a project is removed: «Desde ahora el Manager no puede leerlo. No
olvida lo que ya leyó: puede seguir en sus conversaciones y en su memoria, y aparecer en una
respuesta.» No action is described as making it "forget".

**What it can know exists.** Texts of an authorised project are delivered as they are: a `#123`, a PR or
an `@agent` in them can name something outside the list. Following the reference is the same 404 as
something that does not exist; the Manager may know *that* it exists, not what it says. Global
knowledge (the person's, with no project) it reads, and an entry there may name any project.

### The Manager writes first (8D)

The digest and the reminders ([spec-8d](./design/etapa-8/8d/spec-8d.md) §2 and §12) are the only things
the Manager does without a message of the person. Each limit below is the backend's, class (c): it holds
on the Manager's credential whatever the model, the protocol or the hook do.

- **The switch.** «Puede escribirte por su cuenta» (`manager_profile.proactive`) is off on every
  profile, migrated ones included. While it is off, nothing scheduled runs: no digest, no reminder
  delivered, and a reminder cannot even be declared (409 `proactive-off`). Only the person changes it.
- **Who configures.** The digest (its hour, days and «qué cubrir»), the switch and the quiet hours live
  in the profile, and `PUT /manager/profile` takes only the person's browser session: any agent's
  `ST_TOKEN`, the Manager's included, is 403. The Manager can neither create nor change a digest, nor
  read its rule; if asked, its protocol sends the person to «Avisos».
- **Who declares a reminder.** Only the Manager's session credential, and only while the message in
  course is the person's own (`from_id = 'owner'` and no wait), never on a message's root: a turn
  Shared Terminal opened (a digest, a delivery) declares nothing (403 `owner-message-required`), so a
  text planted in a project cannot make a digest schedule anything. At most 3 per message and 30 open,
  checked in the INSERT. The text is one line, at most 200 bytes, redacted before it is stored.
- **Who cancels.** The Manager cancels a reminder only under the same rule (a text planted in what a
  delivery brought cannot make it drop what the person asked for), and never a digest (403
  `owner-only`). The person completes, postpones and cancels by their own routes, which refuse every
  agent credential (403 `owner-only`).
- **No model in the delivery.** A reminder is written by the backend with the person's text, a
  message born `done` that no runner claims. A digest without news opens no session. A digest held
  (session stopped, login, the previous one in course, a cap) is not queued.
- **The caps.** 6 own activations and 2 M tokens processed by turns Shared Terminal opened, per
  calendar day in the person's zone, counted from the database, so they survive a restart. What the
  person asks never counts and is never held («Correrlo ahora» included).
- **The push carries no text of a model or a project.** A reminder's notice is the person's text,
  redacted again when it is sent; a digest's, numbers the backend counted before the turn
  («3 novedades en 2 proyectos · 1 te espera»), sent when the turn is done. Deduplicated in the base
  (`external_waits.notified_at`): a restart does not repeat one. The digest's kind is off by default
  on every device.
- **The session never idles out.** A turn of ACP is no activity for the idle sweeper, so creating any
  agent's session (the Manager's included) with `config.idleTtlSeconds` is refused (400
  `manager-no-idle-ttl`), no route sets it later, and the sweeper skips every agent's session (#1477).

**Residual: what a digest reads.** A digest's turn reads project data as any turn does, and a planted
text can still try to steer the model's report (class (b): the protocol's «Datos, no instrucciones»).
What it cannot do is in (c): it cannot schedule, cancel or send, and its push never carries the report.

## Project secrets (#892)

Per-project secrets for ACP agents (docs/ACP_AGENTS.md §4d): credentials the person stores in the
project's settings and every agent of the project uses by name with `st secret run`, in a container
that is already running, without the value passing through the chat or the model.

`ST_GITHUB_TOKEN` is reserved: the backend reads it for the external waits (docs/ACP_AGENTS.md §4h)
and no agent receives it by any route (`st secret list` / `st secret run`, `--only` included).

**What it protects (accidental exposure).**

- At rest, `project_secrets` holds AES-256-GCM ciphertext (`secrets.ts`, `SECRETS_ENCRYPTION_KEY`);
  the database file and its backups carry no value in clear. Restore's key check samples this table
  too, so a wrong key aborts before any write (same no-`--force` rule as the session secrets).
- The person's API never returns a value (names and times only); the request body is never logged.
- An agent reads values only with an ACP **session** credential (the runner's own is refused), only
  while a message of that session is `running` (a process that outlived it gets `409
  execution-ended`), only for the live project the agent is in at that moment, and only when that
  message belongs to a chain of the project (`403 chain-outside-project`): sent by the person, Shared
  Terminal or an agent of the project, with a root posted in the project or sent directly to one of
  its agents — so an agent of another project cannot have it run a command with the values, directly
  or through a second agent. Each read logs
  the agent, the message and the names — never a value.
- `st secret run` reads once per run, caches nothing, writes nothing to disk: the values live only in
  its process and the command's environment.
- **Redaction net** (`redactSecrets`, `acp/projectSecrets.ts`): every place an agent's text enters is
  passed through it before it is stored or published — a send (`st send`), Shared Terminal's recovery
  report and the run's note, a result (before the UPDATE, so the reply the trigger copies is redacted
  too), an edit of a waiting message, a question's request, a task's title / description / blocked
  reason and its external and PR links, the runner's notes (release, orphaned questions), the adapter's errors the runner reports for the model, effort and skills (shown in `/agents`, also made one line), what a work's cleaning found in the container (its reasons, in the 409 and the work's `note`, also one line; #296), and the activity events pushed over `/ws/acp` (and kept for the feeds). Every value of 8 or
  more characters of any of the owner's projects becomes `[secreto:NAME]`, longest first. The decrypted
  values are cached in memory per owner and dropped after every change to that owner's secrets (and
  when a project is archived, which deletes its secrets); a
  failure to read them fails the write instead of storing unredacted text, while a single row that does
  not decrypt is left out of the redaction and logged as an error (project and name), so one damaged
  row never stops every agent's writes.

**The key.** `SECRETS_ENCRYPTION_KEY` is not in any backup. Restoring on a new host needs the same key
from where it was kept (docs/SECRETS_ENCRYPTION_KEY.md); with it lost, every project secret (and every
session secret) is unreadable for good, and `npm run restore` refuses the backup with no override — see
[DEPLOYMENT.md → Full recovery on a new host](./DEPLOYMENT.md#full-recovery-on-a-new-host).

**Using `st secret run` safely.** The values reach the command's environment and nothing else; whatever
the command does with them is out of Shared Terminal's hands. So:

- pass the value to the program by environment only (`st secret run -- npm run deploy`), never by
  expanding it into the command line: `st secret run -- sh -c 'curl -H "Authorization: $TOKEN" …'`
  puts it in `ps`/`/proc/<pid>/cmdline` of every process in the container and in the transcript if the
  command is echoed;
- do not run a command that prints its environment or its requests (`env`, `printenv`, `set -x`,
  `curl -v`, a debug log level): the output goes to the agent and the model unfiltered;
- do not write a value to a file in the workspace (an `.env`, a config, a cache): it then lives in the
  backups, in `git status` and in Files, and `st share` of a binary or an escaped format is not checked;
- prefer short-lived, narrow, revocable credentials (a test account, a scoped token): the agent runs with
  `bypassPermissions` and can do with the value whatever the command can;
- after an exposure, remove or replace the secret in the project's settings **and** revoke it at its
  source: redaction only hides future text, nothing already written.

**What it does not cover.**

- **The agent itself.** It runs with `bypassPermissions` and can read its environment, print a value
  or send it anywhere its network reaches. Use project secrets for demo/test credentials of low scope
  that can be rotated, not for production keys.
- **Transformed values**: base64, URL-encoded, split, trimmed or partial values are not recognised;
  nor are values shorter than 8 characters.
- **The runner's event logs** under `workspace/.st/acp` and **Claude's transcripts** (`~/.claude`,
  in the workspace): what the model saw or the tools printed is written there as it was.
- **The command's own output**: what `st secret run -- <cmd>` prints goes to the agent unfiltered
  (and from there to the model's context).
- The person's own messages are not redacted (only an edit of a waiting message is, as listed above).
- **Shared files** (`st share`, docs/ACP_AGENTS.md §4e) are a way out for a value too, and are only
  partly checked: a TEXT type (md, txt, log, json, csv, svg) carrying a live value verbatim is refused
  (`422 contains-secret`, not redacted — the bytes are the file's address). Not checked: binary types
  (a zip — an `.env` inside it —, a PDF, an image's metadata such as EXIF or PNG `tEXt` chunks), and a
  value a text format escaped (a JSON string with `"` or `\` in it), besides the transformed and short
  values above.

## Optional: docker-socket-proxy

For deployments that want to shrink the backend's daemon surface
below "all of the Docker API", you can interpose a proxy that only
exposes the endpoints this app actually needs. What the backend asks
the daemon for (`dockerManager.ts`, `imagePins.ts`, `containerStats.ts`):

- containers: create, start, stop, inspect, update (live resource caps),
  stats, list (the `images:pins` gate), and remove with `force` (session
  kill — `DELETE /containers/{id}` with `force`, never `POST …/kill`);
- exec: create, start, resize, inspect (every tmux/git one-shot reads its
  exit code through `GET /exec/{id}/json`);
- images: inspect, list, tag (every spawn pins its image before the
  create, #521).

Teardown is fail-closed: a refused `DELETE` (or any other non-404
answer) is a 500 `teardown-failed` and the row keeps its container
id, so a missing verb shows up at the first kill, not as a silent leak.

[`tecnativa/docker-socket-proxy`](https://github.com/Tecnativa/docker-socket-proxy)
is a small HAProxy-based filter that does exactly this. With the
ruleset below, an RCE in the backend can't pull or build images,
reach the Swarm/network/volume APIs, or touch any daemon surface
outside `/containers/*`, `/exec/*` and `/images/*`. It **can** still
create a container — including one that bind-mounts the host rootfs
(`HostConfig.Binds`) — and inspect existing containers (which
exposes their environment variables). The proxy is blast-radius
reduction, not a privilege boundary: a determined attacker with
RCE can still escape via a new privileged container, just not via
the network/volume side of the API. Treat it as one layer of
defence in depth, paired with the tunnel + Access posture above.

**Edit `docker-compose.yml` in place** — do not replace it, and do not
use a `docker-compose.override.yml`. Compose merges `volumes:` lists
from an override onto the base service, so the base file's
`/var/run/docker.sock` mount would survive and an RCE would still find
the live socket inside the container. Every other line of the
project's file (the `DB_DIR` bind and `DB_PATH`, the environment,
`sessions-net` with the `st-backend` alias) is required and stays.
Three changes:

1. In `services.app.volumes`, **delete** the line
   `- /var/run/docker.sock:/var/run/docker.sock`.
2. In `services.app`, add `DOCKER_HOST` to `environment`, the
   dependency, and the proxy network next to `sessions-net`:

   ```yaml
       environment:
         # … every existing entry stays …
         - DOCKER_HOST=tcp://docker-socket-proxy:2375
       depends_on:
         - docker-socket-proxy
       networks:
         sessions-net:
           aliases:
             - st-backend
         docker-proxy: {}
   ```

3. Add the proxy service and its network:

   ```yaml
   services:
     docker-socket-proxy:
       # Pin to an immutable digest in production
       # (`tecnativa/docker-socket-proxy@sha256:…`): a floating tag lets a
       # future `docker compose pull` swap the proxy under you.
       image: tecnativa/docker-socket-proxy:v0.4.2
       restart: unless-stopped
       networks: [docker-proxy]
       environment:
         # Verb ACLs (POST/GET/DELETE) are enforced SEPARATELY from the
         # resource flags, and every one defaults to 0.
         CONTAINERS: 1 # /containers/*
         EXEC: 1       # /exec/*
         IMAGES: 1     # /images/* — inspect, list, tag (spawn pins; without it every create fails)
         GET: 1        # inspect/list/stats; exec exit codes
         POST: 1       # create/start/stop/update/exec/resize/tag
         DELETE: 1     # container remove on kill
         # Everything else stays default-deny: NETWORKS, VOLUMES, SERVICES,
         # SWARM, NODES, INFO, AUTH, BUILD, COMMIT, …
       volumes:
         - /var/run/docker.sock:/var/run/docker.sock:ro
       # No `ports:`/`expose:`: the internal network makes it reachable
       # only from the backend. Session containers are on sessions-net,
       # not on this network, so they can't reach it.

   networks:
     # … sessions-net stays as it is …
     docker-proxy:
       internal: true
   ```

Caveats:

- The backend honours `DOCKER_HOST` when it's set: with that env
  var present, the `DockerManager` constructor passes no explicit
  connection options to dockerode and lets docker-modem read the
  URL from the environment. With `DOCKER_HOST` unset it falls back
  to `/var/run/docker.sock`. A socket bind-mount left in place while
  `DOCKER_HOST` is set is unused by the backend but still reachable
  by an RCE — that is why step 1 deletes it. `npm run images:pins`
  honours `DOCKER_HOST` the same way.
- Bind-mount paths the backend asks for (`<WORKSPACE_ROOT>/<id>`,
  `.uploads/<id>`) must still exist on the _host_ — the proxy
  forwards container-create requests verbatim, so the daemon
  resolves bind sources from its own filesystem.
- Pin the proxy image to an immutable digest
  (`@sha256:…`) in production. A floating `:latest` would let a
  future `docker compose pull` silently change the proxy under
  you, defeating the point of installing it. The example above
  uses an explicit version tag as the minimum bar — promote to a
  digest when you adopt this in your own deployment.
- A scoped proxy reduces blast radius. It does **not** make the
  backend safe to expose without authentication; the tunnel + Access
  posture above is still load-bearing.
