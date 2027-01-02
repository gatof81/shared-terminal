# API reference

Auth is via the httpOnly cookie `st_token` set by `POST /api/auth/login` and `POST /api/auth/register`. JS cannot read the token. Every POST/PUT/PATCH/DELETE whose `Origin` is not in `CORS_ORIGINS` (or is `null`) is refused with `403 {error: "bad-origin"}` before any route runs; a request with no `Origin` (a non-browser client) passes — see [SECURITY.md → Cookie-authenticated writes and CSRF](./SECURITY.md#cookie-authenticated-writes-and-csrf).

## Auth (public)

| Method | Path               | Description                                              |
| ------ | ------------------ | -------------------------------------------------------- |
| GET    | /api/auth/status   | First-visit setup probe + current auth + admin status    |
| POST   | /api/auth/register | Create account (invite code required after first user)   |
| POST   | /api/auth/login    | Set the auth cookie                                      |
| POST   | /api/auth/logout   | Clear the auth cookie                                    |
| POST   | /api/auth/logout-all | Signed in: end every signed-in session of the account (this one too) — bumps `users.token_version` and closes its open WebSockets; 204 and the cookie cleared |
| PUT    | /api/auth/home-screen | Signed in: `{homeScreen: "overview" \| "manager"}` — the account's start screen (8B), returned as `homeScreen` by `/api/auth/status`. 400 `bad-home-screen`, 409 `no-manager` (`manager` without a Manager) |

## Sessions (cookie-authed)

| Method | Path                          | Description                                                     |
| ------ | ----------------------------- | --------------------------------------------------------------- |
| POST   | /api/sessions                 | Create session + container; accepts `body.config` (see below)   |
| GET    | /api/sessions                 | List sessions (`?all=true` includes terminated; `?externalRef=` exact-match filter) |
| GET    | /api/quotas                   | The caller's own effective quotas + current usage (#202)        |
| GET    | /api/sessions/:id             | Get session details                                             |
| GET    | /api/sessions/:id/bootstrap-log | `{log: string \| null}` — output of the last bootstrap run (owner) |
| GET    | /api/sessions/:id/observe-log | Who watched / drove this session (`mode: observe\|operate`); observe tier (owner, admin, group lead) |
| DELETE | /api/sessions/:id             | Soft delete (container killed, workspace kept, row→terminated)  |
| DELETE | /api/sessions/:id?hard=true   | Hard delete (also purge workspace dir + drop the session's row) |
| POST   | /api/sessions/:id/stop        | Stop container (workspace preserved)                            |
| POST   | /api/sessions/:id/start       | Restart or respawn stopped container                            |
| PATCH  | /api/sessions/:id             | Metadata: `{name?, externalRef?}` — rename / set or clear the external ref |
| PATCH  | /api/sessions/:id/env         | Update environment variables                                    |
| GET    | /api/sessions/:id/ports       | Get the declared exposed-port set + `allowPrivilegedPorts` (observe tier: owner, admin, group lead) |
| PATCH  | /api/sessions/:id/ports       | Live-edit the exposed-port set, applied without a recycle (operate tier: owner or admin) |
| GET    | /api/sessions/:id/tabs        | List tmux tabs for a session                                    |
| POST   | /api/sessions/:id/tabs        | Create a tab                                                    |
| DELETE | /api/sessions/:id/tabs/:tabId | Delete a tab                                                    |
| POST   | /api/sessions/:id/tabs/:tabId/search | `{action: search\|next\|prev\|exit, query?}` — tmux copy-mode search over the tab's whole history (#357) |
| POST   | /api/sessions/:id/files       | Multipart file upload into the per-session uploads dir, with `X-ST-Upload: 1` (CSRF) |
| GET    | /api/sessions/:id/files?path= | Download one workspace file (owner-only; restricted paths 403)  |
| GET    | /api/sessions/:id/fs/list?path= | Workspace Explorer: list one directory level (owner-only)     |
| GET    | /api/sessions/:id/fs/preview?path= | Workspace Explorer: bounded text preview / kind sniff (≤1 MiB; a whole text file adds its `sha256`, the write's `baseHash`, and `bom: true` when it starts with a UTF-8 BOM, which `content` leaves out) |
| GET    | /api/sessions/:id/fs/raw?path= | Workspace Explorer: inline image bytes (allowlisted types, ≤10 MiB) |
| PUT    | /api/sessions/:id/fs/file | Files: replace a text file `{path, content, baseHash}` (≤1 MiB, inside the running container; `409 stale` with the current `sha256`) |
| POST   | /api/sessions/:id/fs/entry | Files: create an empty file or a directory `{path, type: "file"\|"dir"}` (`409 exists`) |
| POST   | /api/sessions/:id/fs/rename | Files: rename or move inside the same root `{from, to}`, never over an entry (`409 exists`, `400 invalid`) |
| DELETE | /api/sessions/:id/fs/entry?path=[&recursive=true] | Files: delete a file, a symlink itself, an empty dir; a tree only with `recursive=true`, never one holding `.git`/`.st` (`409 protected`) |
| POST   | /api/sessions/:id/fs/upload?path=<dir> | Files: multipart `files` (≤ 8 × 25 MB) into that folder, with `X-ST-Upload: 1` (CSRF: forces the preflight); `{done, skipped: [{name, reason, sha256?}]}`. A taken name is `exists` with the `sha256` of the regular file there (≤ 25 MB; else none: not replaceable). «Reemplazar»: the same upload with the field `baseHashes` = JSON `{name: sha256}` — those files are written as the editor's write does, only if still that content (`stale` + current `sha256` otherwise) |
| POST   | /api/sessions/:id/fs/batch | Files: `{op: "move"\|"delete", paths (≤ 200), to?}` in one run → `{done, skipped: [{path, reason}]}` (`exists`, `restricted`, `not-found`, `into-self`, `contains-protected`, `outside-workspace`, `failed`) |
| GET    | /api/sessions/:id/fs/search?q=[&path=] | Files: search by name (host-side, ≤ 200 results, `truncated`), nothing restricted |
| GET    | /api/sessions/:id/fs/archive?path=…[&path=…][&check=1] | Files: folders/selection as tar.gz (≤ 512 MiB; `check=1` = the plan), nothing restricted, no links |
| GET    | /api/sessions/:id/git/status[?dir=] | Git Changes: branch, ahead/behind, changed files by area with line counts (owner-only, session must be running) |
| GET    | /api/sessions/:id/git/diff?path=&area=[&oldPath=][&dir=] | Git Changes: ONE file's unified diff — `path` must resolve to exactly one changed file (≤512 KiB, `truncated` flag; restricted paths 403; a conflicted file yields git's combined `diff --cc`) |
| GET    | /api/sessions/:id/git/log[?dir=] | Git Changes: last 50 commits (`hash`, `shortHash`, `author`, `date`, `subject`) |
| POST   | /api/sessions/:id/exec        | Run a command, stream NDJSON output ([docs/EXEC_API.md](./EXEC_API.md)) |
| GET    | /api/sessions/:id/exec/:execId | Exec status: `running` / `exited` / `unknown`                  |
| POST   | /api/sessions/:id/exec/:execId/kill | Kill the exec's process group (race-free, idempotent)     |

`POST /api/sessions` accepts a typed `body.config` mirroring `SessionConfigSchema` in `backend/src/sessionConfig.ts`: `envVars` (typed entries with `plain` / `secret` discriminator), `repo` + `auth`, `ports[]` + `allowPrivilegedPorts`, `gitIdentity`, `dotfiles`, `agentSeed`, `postCreateCmd`, `postStartCmd`, `cpuLimit`, `memLimit`, `idleTtlSeconds`. Every field is optional; a bare `POST` (no `config`) creates a default session. A top-level `acpAgent: {name, model?, effort?, runtime?, projectId?}` makes the session an ACP agent session — see [ACP_AGENTS.md](./ACP_AGENTS.md); a name another agent of the owner has is 409 `agent-name-taken`, and `config.idleTtlSeconds` is 400 `manager-no-idle-ttl` (#1477: a turn is no activity for the idle sweeper, which never stops an agent's session). With `profile: "manager"` (8B) it creates the person's Manager and its personal space: `projectId` is 400 `manager-no-project`, and if the person already has a Manager (any name) the answer is 200 with that session and `replayed: true` — also when that session is `terminated` (it is not reactivated; read `status`), nothing created, the request's name, model and effort ignored ([ACP_AGENTS.md §4k](./ACP_AGENTS.md#4k-the-manager-8b)).

**What can change on an existing session.** Its id, container name (`st-<sid[:12]>`) and workspace path derive from the id, so none of these edits touches them:

| Edit | Route | Takes effect |
| ---- | ----- | ------------ |
| Name | `PATCH /api/sessions/:id {name}` | At once. Same rules as create (trimmed, 1–64 characters, not unique); operate tier (owner or admin). An ACP agent's `@name` is a separate identity and does not change |
| External ref | `PATCH /api/sessions/:id {externalRef}` | At once (`null` clears) |
| Exposed ports | `PATCH /api/sessions/:id/ports` | At once on a running session (a new port `< 1024` needs `allowPrivilegedPorts` from create) |
| CPU / memory / PIDs caps | `PATCH /api/admin/sessions/:id/resources` (admin) | At once (`docker update`), and persisted for the session's next container |
| ACP agent: project, model, effort, slots, parallel conversations | `PATCH /api/acp/agents/:name` | At once; model and effort are switched by the runner while the agent is idle |
| ACP agent: instructions (`~/.claude/CLAUDE.md`), skills | `GET`/`PUT /api/acp/agents/:name/instructions`, `/api/acp/agents/:name/skills` | Written inside the running container; instructions take effect from the next message of each topic ([ACP_AGENTS.md §2a](./ACP_AGENTS.md#2a-shared-skills-and-the-protocol-4a)) |
| Environment variables | `PATCH /api/sessions/:id/env` | Stored at once; a container gets its environment when it is **created**, so a running or stopped container keeps the old one until it is re-created (soft delete + start) |
| Image, repository, auth, hooks, dotfiles, agent seed | — | Fixed at creation; the image changes when the container is re-created (soft delete + start); the rest needs a new session |

A `PATCH /api/sessions/:id` carrying both fields writes them in one statement; an invalid field fails the whole request with 400 and writes nothing, and an unknown key is a 400 too.

The Git routes are strictly read-only (no stage / commit / checkout / push exists) and run git **inside the session container**, so they answer `409 {code:"session-not-running"}` for a stopped session. `status` returns `{repo:false, candidates:[…]}` (top-level dirs holding a `.git`) when `dir` isn't a repository, otherwise `{repo:true, root, branch, detached, head, upstream, ahead, behind, changes[], truncated}` where each change is `{area: staged|unstaged|untracked|conflict, status, xy, path, oldPath, additions, deletions, binary, restricted}`. `area` on `diff` selects index-vs-HEAD (`staged`), worktree-vs-index (`unstaged`/`conflict`) or worktree-vs-`/dev/null` (`untracked`); `dir` must be the `root` reported by `status`; `oldPath` is only a hint that lets git detect a rename — the names git itself reports are what is checked and diffed. Errors carry `code`: `timeout` (504), `unsafe-repository` (409, git's `safe.directory` refusal), `git-failed` (502), `outside-workspace` (403, `dir` reaches a repository through a symlink or a redirected worktree), `restricted` (403, a path git resolved for this diff is on the credential denylist), `not-a-single-file` (400, the pathspec is a directory or matches several entries). Concurrency: at most 2 git requests in flight per user and 8 per process (429 + `Retry-After`), a slot being held until the git process has ended — not until the client disconnects.

**`?work=<id>`** on the Files and Git routes runs the operation on an ACP work's worktree (`<workspace>/.st/ctx/<id>`) instead of the workspace: the work must belong to this session's agent and not be `cleaned`, else the same 404 as a missing session (`backend/src/routes/workRoot.ts`).

## Templates (cookie-authed)

| Method | Path                | Description                                                  |
| ------ | ------------------- | ------------------------------------------------------------ |
| POST   | /api/templates      | Create a template (config must be secret-stripped — [ARCHITECTURE.md → Templates](./ARCHITECTURE.md#templates-195)) |
| GET    | /api/templates      | List the user's templates (summary shape, no config)         |
| GET    | /api/templates/:id  | Get a template (full config)                                 |
| PUT    | /api/templates/:id  | Update name / description / config (owner-gated)             |
| DELETE | /api/templates/:id  | Delete a template (owner-gated)                              |

## Invites (admin)

| Method | Path                | Description                                                  |
| ------ | ------------------- | ------------------------------------------------------------ |
| POST   | /api/invites        | Mint a single-use invite code                                |
| GET    | /api/invites        | List invite codes (admin sees all rows, not just their own)  |
| DELETE | /api/invites/:hash  | Revoke an unused invite code (`:hash` is the 64-char hex SHA-256 digest returned by `GET /api/invites`, not the plaintext token) |

## Admin (admin)

Cross-user observability + force-actions surfaced to the admin dashboard. All routes are `requireAuth` + `requireAdmin`; see [ARCHITECTURE.md → Admin endpoints](./ARCHITECTURE.md#admin-endpoints-241) for the data shape.

| Method | Path                            | Description                                                                                  |
| ------ | ------------------------------- | -------------------------------------------------------------------------------------------- |
| GET    | /api/admin/stats                | Boot time, uptime, sessions by status, idle-sweeper / reconcile / dispatcher counters, `db` (`callsSinceBoot`, `fileBytes`, `walBytes`), `disk`, `resources`, `automation` |
| GET    | /api/admin/observe-log          | Cross-user observe/operate log (who watched or drove whose session) |
| GET    | /api/admin/automation           | The server-wide automation stop and what it holds (Stage 5C)        |
| POST   | /api/admin/automation/stop\|resume | Stop / resume delivery of external-wait results on the whole server ([ACP_AGENTS.md §4h](./ACP_AGENTS.md)) |
| GET    | /api/admin/claims/pause         | The deploy's claim pause (#513): `{claimPause: {since, until, by} \| null}` (also `claimPause` in `/admin/stats`) |
| POST   | /api/admin/claims/pause\|resume | Order (or renew: 30 min from now, fixed) / lift it; lifting wakes the waiting claims. While it holds, no claim on the server takes anything; what runs ends, what waits stays `pending`. The deploy kit (`04-deploy.sh`) orders and lifts it with `docker exec <app> node dist/claimPauseCli.js pause\|resume\|status` ([ops/st-ops/README.md](../ops/st-ops/README.md#pausa-de-claims-513-la-usa-04)) |
| GET    | /api/admin/sessions             | Cross-user session list (capped at 500 rows, includes `userId` + `ownerUsername`)            |
| POST   | /api/admin/sessions/:id/stop    | Force-stop any session (no ownership gate). Returns 204                                      |
| DELETE | /api/admin/sessions/:id         | Force soft-delete any session                                                                |
| DELETE | /api/admin/sessions/:id?hard=true | Force hard-delete (also purges workspace + drops the session's row)                             |
| GET    | /api/admin/users                | Users list with quota overrides, effective quotas, and current usage (#202)                  |
| PATCH  | /api/admin/users/:id/quotas     | Set per-user quota overrides; `null` clears back to the deployment default (#202)            |
| PATCH  | /api/admin/sessions/:id/resources | `{cpuLimit?, memLimit?, pidsLimit?}` (at least one) — persist, then `docker update` the running container; 409 when memory can't shrink below current usage |

## Groups

Admin-defined user groups with a lead, who gets the observe tier (read-only) on its members' sessions.

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | /api/admin/groups | Groups with `leadUsername` and `memberCount` (admin) |
| POST   | /api/admin/groups | Create a group (admin) |
| GET    | /api/admin/groups/:id | One group with its members (admin) |
| PUT    | /api/admin/groups/:id | Update name / description / lead (admin) |
| DELETE | /api/admin/groups/:id | Delete a group (admin) |
| POST   | /api/admin/groups/:id/members | Add a member (admin) |
| DELETE | /api/admin/groups/:id/members/:userId | Remove a member (admin) |
| GET    | /api/groups/mine | The groups the caller leads |
| GET    | /api/groups/mine/sessions | Sessions of the members of the groups the caller leads |

## Push (cookie-authed)

Web Push needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (see `.env.example`); without them push is disabled. Endpoint checks: [SECURITY.md → Web Push endpoints](./SECURITY.md#web-push-endpoints-566).

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | /api/push/vapid-key | `{key}` — the public key (404 when push is not configured) |
| GET    | /api/push/status | `{enabled, subscribed}` |
| POST   | /api/push/subscribe | Store the browser's subscription `{endpoint, keys: {p256dh, auth}}` (400 `endpoint-not-allowed`) |
| DELETE | /api/push/subscribe | `{endpoint}` — delete the caller's own row (always 204) |
| POST   | /api/push/preferences | `{endpoint}` — read the notice kinds THAT subscription receives; a kind never chosen is its default: all on, except `digest` (8D) |
| PATCH  | /api/push/preferences | `{endpoint, question?, uncertain?, goal?, session?, wait?, reminder?, digest?}` — change them (booleans, partial; 404 `subscription-not-found`) |

## Projects

| Method | Path | Description |
| ------ | ---- | ----------- |
| POST   | /api/projects | `{name, clientRequestId}` — idempotent create (409 `project-limit`, 503 `outcome-unknown`: retry with the same id) |
| GET    | /api/projects | Live projects with `agentCount`, `instructions` and `referenceBranch` (never the person's personal space, 8B) |
| PATCH  | /api/projects/:pid | `{name?, instructions?, referenceBranch?, lead?}` (at least one) — rename a live project (same rules as create), set its shared instructions for its agents (#1709: up to 4 000 characters, `''` removes them; 400 `invalid-instructions`) and/or its reference branch (#1710: a branch name on origin, `''` = the remote's default; 400 `invalid-reference-branch`); archived or foreign ⇒ 404; and/or its lead (8C: an agent of this project now, `null`/`''` none; 400 `invalid-lead`); returns the project with `agentCount`, `instructions`, `referenceBranch` and `lead`. Agents and messages reference the id, so nothing else changes |
| DELETE | /api/projects/:pid | Archive (its agents leave it) |

See [PROJECTS.md](./PROJECTS.md).

## ACP agents

Mounted at `/api/acp`. Two callers share it: the person (cookie) and an agent's runner or `st` CLI (`Authorization: Bearer acp1.…`); the sender of a message is always the credential. Model, states, scope and recovery: [ACP_AGENTS.md](./ACP_AGENTS.md).

| Method | Path | Caller | Description |
| ------ | ---- | ------ | ----------- |
| GET    | /api/acp/agents | both | The owner's agents with their state (`running`, `runningIn`, `queue` with `wait`, `waitingFor`, `heldBy`, `waitingInput`, `skills`, `checkout`, `profile`, …) — [ACP_AGENTS.md → Agents' state](./ACP_AGENTS.md#agents-state). The Manager's credential: itself and the agents of its authorised projects only; any other agent sees the Manager as `{name, projectId: null}` |
| POST   | /api/acp/messages | both | `{to, body, conversationId?, team?, work?, task?, projectId?, clientId?, attachments?}` — stored before the 201 (200 `replayed` for a retried `clientId`). Errors include 400 `empty-body` / `unknown-recipient` / `not-in-project` / `self` / `bad-client-id`, 404 `project-not-found`, 409 `depth-limit` / `chain-budget` / `client-id-reused`, 413 `too-large` ([ACP_AGENTS.md §3](./ACP_AGENTS.md#3-messages)); 403 `manager-owner-only` (an agent to the Manager). The Manager's credential (8C) takes `{to \| project, body, notice?, again?, clientId?, type?, joint?, within?}` and nothing else: 403 `manager-plain-send` / `manager-no-request` / `manager-send-off` / `manager-execution-off` / `manager-not-person-turn`, 400 `unknown-recipient` / `bad-type` / `bad-joint` / `bad-within` / `within-needs-joint`, 409 `no-lead` / `manager-already-sent` / `manager-too-many`; 8C.1: `type` `consulta` (default) \| `propuesta` \| `ejecucion` — an `ejecucion` answers 202 `{draft}` and sends nothing —, `joint` with `within` minutes (5–1440, default 120) adds `joint: {waitId, expiresAt, opened}` — [ACP_AGENTS.md §4k.1](./ACP_AGENTS.md#4k1-the-manager-asks-the-projects-8c), [§4k.2](./ACP_AGENTS.md#4k2-requests-with-a-criterion-type-execution-and-joint-wait-8c1) |
| GET    | /api/acp/messages[?agent=&before=] | both | Messages, newest page first returned oldest-first (an agent sees its own) |
| GET    | /api/acp/messages/:id | both | One message with its result (the Manager: also one of a topic of an authorised project; else 404 `not-found`) |
| GET    | /api/acp/runtimes | person | `{default, available}` — installed adapter runtimes |
| GET    | /api/acp/manager | person | The Manager: `{name, displayName, hue, sessionId, spaceId, projects: [{projectId, name, canSend}], contextEpoch, nativeMemory}` (`displayName` and `hue` from its profile, the defaults without one); 404 `no-manager`. With `spaceId` the topic routes of today serve its conversations — [ACP_AGENTS.md §4k](./ACP_AGENTS.md#4k-the-manager-8b) |
| GET    | /api/acp/manager/profile | person | The person's Manager profile: `{displayName, hue, style, detail, initiative, instructions, timezone, proactive, proactiveAt, digestOn, digestTime, digestDays, digestCover, quietFrom, quietTo, updatedAt}`; without a saved one, the defaults (`Manager`, 341, `directo`, `normal`, `sugiere`, `""`, `UTC`, `false`, `null`, `false`, `08:00`, `[1…7]`, `""`, `22:00`, `08:00`, `updatedAt: null`). The 8D fields (v62, [spec-8d §3](./design/etapa-8/8d/spec-8d.md)): the switch «Puede escribirte por su cuenta» (off by default) and `proactiveAt`, when it last really changed (null = never turned on; not writable), the one digest rule — a wall time in `timezone`, ISO weekdays (1 Monday … 7 Sunday), «qué cubrir» — and the quiet window [`quietFrom`, `quietTo`), crossing midnight when from > to. Answers with or without a Manager. Any agent's `ST_TOKEN`, the Manager's too: 403 `owner-only` — [ACP_AGENTS.md §4k](./ACP_AGENTS.md#its-profile-name-colour-and-how-it-talks) |
| PUT    | /api/acp/manager/profile | person | Any subset of `{displayName, hue, style, detail, initiative, instructions, timezone, proactive, digestOn, digestTime, digestDays, digestCover, quietFrom, quietTo}` → the saved profile. Each field is validated whole and none is written when one is wrong: 400 `bad-profile` (empty body, or a field it does not know), `bad-display-name` (not 1–32 characters after NFC and trim; `@`; a control, format or line-break character), `display-name-reserved`, `display-name-taken` `{agent}` (another agent's name, compared in lower case without separators), `bad-hue` (integer 0–359), `bad-style` (`directo`\|`cercano`\|`formal`), `bad-detail` (`breve`\|`normal`\|`completo`), `bad-initiative` (`pregunta`\|`sugiere`), `bad-instructions` (over 1 500 bytes of UTF-8, or a control other than line break and tab), `bad-timezone` (not an IANA zone; stored in Intl's spelling), `bad-proactive` / `bad-digest-on` (not a boolean), `bad-digest-time` (not `HH:MM` 00:00–23:59), `bad-digest-days` (empty, or not integers 1–7; stored deduplicated and ascending), `bad-digest-cover` (over 500 bytes of UTF-8, or a control other than line break and tab), `bad-quiet-hours` (not `HH:MM`, or a window that starts where it ends), `digest-in-quiet-hours` (the digest time inside the window, judged on the profile as it would be saved — with the digest off too). 403 `owner-only` as GET |
| POST   | /api/acp/manager/reminders | Manager | `{at, text}` — a reminder (8D, [spec-8d §12.9](./design/etapa-8/8d/spec-8d.md)): `at` = `AAAA-MM-DDTHH:MM` in the profile's zone, or with `Z` in UTC; `text` one line, ≤ 200 bytes (redacted). Only while a message the **person** wrote runs on that session credential → 201 `{id, text, at, dueAt, quiet, local, timezone, state, done, conversationId, messageId, …, existing}` (200 `existing: true` for the same one). 403 `manager-only` / `owner-message-required`, 409 `execution-ended` / `proactive-off` / `too-many-reminders {scope, max}` (3 per message, 30 open), 400 `bad-at` / `at-past` / `at-too-far` / `bad-reminder-text` |
| GET    | /api/acp/manager/reminders | person | The person's reminders: open ones and those of the last 30 days, newest first, each as above (`dueAt`: its hour, or the end of the quiet window it falls in) |
| POST   | /api/acp/manager/reminders/:id/done · /snooze · /cancel | person | «Listo» (`{done?: boolean}`; `false` undoes it) on a delivered one, else 409 `reminder-not-delivered`; «Posponer» `{at}` (same shapes; reopens a delivered or cancelled one; 409 `reminder-expired` / `reminder-exists`); «Cancelar» an open one (409 `reminder-not-open`). 404 `reminder-not-found`; an agent's credential 403 `owner-only`. None wakes the model |
| GET    | /api/acp/manager/digest | person | The digest (8D, [spec-8d §12.11](./design/etapa-8/8d/spec-8d.md)): `{next, nextLocal, conversationId, today: {activations, activationsMax, tokensCapReached}}` — its next hour (null while off), «Resúmenes», and today's own activations in the profile's zone |
| POST   | /api/acp/manager/digest/run | person | «Correrlo ahora» `{clientId, messageId?}` → 201 `{messageId, replayed}` (200 for the same `clientId`): the person's request, no cap, queued like a message when the session is stopped; `messageId` = the «No corrió» block pressed (`ranBy`). 400 `bad-client-id` / `bad-message-id`, 404 `no-manager` / `digest-block-not-found`; an agent's credential 403 `owner-only` |
| DELETE | /api/acp/manager/memory/:file | person | «Borrar» one memory: the file (`*.md`, one the backend lists in the Manager's memory) and its line of `MEMORY.md`, inside the container → `{file, deleted, index: "updated"\|"unchanged"\|"none"}`. 400 `bad-memory-file` (not a plain `*.md` name, or `MEMORY.md`), 404 `no-manager` / `memory-not-found`, 409 `busy` (a turn in course) / `session-stopped`, 409 `stale` (the index changed while it was rewritten; repeat), 503 `unavailable`. The context epoch does not move — [ACP_AGENTS.md §4k](./ACP_AGENTS.md#its-memory-origin-date-and-borrar) |
| PUT    | /api/acp/manager/projects | person | `{projectIds, sendProjectIds?, modes?}` — replaces the projects it may read, by difference (one that stays keeps its marker), and (8C) which of them it may also ask for work: a subset, absent = nobody gains or loses it; one that enters starts off. 8C.1: `modes` `{projectId: 0\|2\|3}` (only of `projectIds`, else 400 `bad-projects`) sets each mode; `sendProjectIds` keeps a 2 or 3, turns a 0 it names into 2 and what it leaves out into 0; `{projects}` carries `mode` and `canSend`. What turning a project off or removing it leaves queued fails (ACP_AGENTS §4k.1 Revoking) → `{projects}`; 404 `project-not-found` if any is not a live common project of the person (nothing written), 404 `no-manager`, 400 `bad-projects` (also a `sendProjectIds` id not in `projectIds`) |
| GET    | /api/acp/manager/encargos | both | `?state=open\|done\|failed\|cancelled&project=&root=&before=` — what the Manager asked the projects (8C), newest first, 50 a page: `{encargos: [{id, rootId, to, projectId, projectName, conversationId, conversationTitle, body, notice, state, note, cancelledAt, createdAt, finishedAt, resultText, origin, type, awaitingOwner}], more}` (8C.1: `type`, `awaitingOwner`; the first page adds the live `drafts` and the open joint `waits`); a project no longer on the list without `body`, `conversationTitle`, `note` nor `resultText`, and `awaitingOwner` false. The Manager's credential or the person; any other agent 403 `manager-only`; 400 `bad-state` / `bad-id` |
| GET    | /api/acp/manager/encargos/stats | both | `?since=<date>` (8C.1 §9.2) — counts only: `{since, drafts: {live, confirmed, discarded, replaced, expired, confirmSecondsMedian}, encargos: {<type>: n}, waits: {all, deadline, owner, cancelled, open}, held, apart, woke, avoided}`. The Manager's credential or the person; 400 `bad-since` |
| POST   | /api/acp/encargos/:id/confirm | person | «Enviar» on a draft of an execution request (8C.1): the same send, every condition checked again → 201 the request (200 `replayed` twice); 403 `owner-only` (the Manager too), 403 `manager-execution-off`, 404 `draft-not-found`, 409 `draft-discarded` / `draft-expired` / `manager-revoked` / `conversation-archived` / `chain-budget` / `manager-already-sent` / `manager-too-many` |
| POST   | /api/acp/encargos/:id/discard | person | «Descartar» → `{draft}`; 409 `draft-not-live` once confirmed |
| GET    | /api/acp/conversations/:id/encargos | person | The Manager's requests sent from this conversation of the personal space (8C, the cards of T), oldest first, at most 200: `{encargos: [...], drafts: [...], waits: [...]}` as above (8C.1: its drafts with `state`, `confirmedId`, `expiresAt`; its joint waits `{id, rootId, state, reason, expiresAt, closedAt, deliveredMessageId}`); any other conversation 404 `conversation-not-found` |
| POST   | /api/acp/conversations/:id/encargos/wake | person | `{rootId}` — «Consolidar ahora» (8C.1): closes that request's joint wait in T and wakes the Manager once with what there is → `{wait}` (twice: the same closed wait); 404 `wait-not-found`, 400 `bad-root` |
| POST   | /api/acp/manager/reset | person | `{scope: "context"}` or `{scope: "memory", confirm: "reiniciar"}` → `{scope, contextEpoch, memoryFilesDeleted, knowledgeArchived}`; 400 `bad-scope` / `confirm-required`, 404 `no-manager`, 409 `busy` / `session-stopped`, 502 `memory-delete-failed`, 500 `knowledge-archive-failed` (with the step) — §4k |
| GET    | /api/acp/changes[?project=&since=last\|<ISO>&until=<ISO>] | Manager | «Qué cambió» of an authorised project (`project` = id or exact name), labelled lines, at most 100 per section with what was cut declared; without `project`, the overview of every authorised one (counts and its open blocked tasks with their reason; reads no marker). UTC instants; `since=last` = since the last delivered answer that read it. 403 `manager-only`, 404 `project-not-found`, 400 `bad-since` — §4k |
| PATCH  | /api/acp/agents/:name | person | any of `{projectId \| null}` — join or leave a project (the Manager: 409 `manager-project-fixed`); `{model}`, `{effort \| null}`; `{maxConcurrency}` 1–4; `{parallelConversations: boolean}` — conversations at once in the main checkout; `{accountConnectors: boolean}` — the Claude account's connectors in its sessions, off by default (the Manager: 409 `manager-connectors-off`). The runtime is not changeable |
| GET    | /api/acp/conversations/:id/feed[?before= \| ?around= \| ?after=] | person | A topic: messages, its agents, questions, activity, saved ids |
| GET    | /api/acp/agents/:name/feed[?before=] | person | The Archive's direct chat of an agent (messages with no topic, any scope) |
| GET    | /api/acp/projects/:pid/feed[?before=] | person | The Archive's old Project Chat (messages posted there with no topic) |
| *      | /api/acp/conversations… · /api/acp/projects/:pid/conversations | person | Topics: create, list (a project's: `GET /projects/:pid/conversations`), rename, archive, read marks, mute, pin, delete, and their batches — [ACP_AGENTS.md §4b](./ACP_AGENTS.md#4b-conversations-v27) |
| GET    | /api/acp/inbox | person | Pendientes: open questions, unreviewed interruptions, tasks awaiting review, unseen results |
| POST   | /api/acp/messages/:id/review · /api/acp/messages/review | person | «Dar por revisada» one interruption, or a batch `{ids}` \| `{all: true}` |
| *      | /api/acp/works… | both | `POST /works {agent, id, base?}`, `GET /works`, `POST /works/:id/close\|clean` — [ACP_AGENTS.md §3c](./ACP_AGENTS.md#3c-works-v26) |
| *      | /api/acp/knowledge… | both | `GET`/`POST /knowledge`, `GET`/`PATCH`/`DELETE /knowledge/:id` (`DELETE` = the person's purge), `POST /knowledge/:id/verify\|invalidate` — [ACP_AGENTS.md §4i](./ACP_AGENTS.md#4i-knowledge-523-v57). The Manager: `?project=` of an authorised project too |
| *      | /api/acp/tasks… | both | `POST`/`GET /tasks`, `GET /tasks/summary`, `GET /tasks/goals` (person), `GET`/`PATCH /tasks/:id`, `GET /tasks/:id/tree`, `POST /tasks/:id/parent\|archive\|links\|links/remove\|scope-approved`, `POST /tasks/:id/budget` and `/budget-warning/dismiss` (person), `GET /tasks/next[?agent=]` (#520, read only); the Manager reads list, detail and tree of an authorised project with `?project=` — [ACP_AGENTS.md §4c](./ACP_AGENTS.md#4c-tasks-v29-hierarchy-v45), [§4f-bis](./ACP_AGENTS.md#4f-bis-continuity-protections-and-reading-6b-520-v54) |
| GET | /api/acp/agents/:name/memory | person | The agent's native memory, read only, from the host bind mount (#525): `{dir, files, index, readAt, truncated}`; each file with its `frontmatter` (`name`, `description`, `type`, and the stamps `originSessionId` and `modified`, text cut at 64) and `originConversationId` (null: «sin origen»); `index` is `MEMORY.md` as written, `{path, text, truncated}` past 64 KiB, or null — [ACP_AGENTS.md §2a](./ACP_AGENTS.md#2a-shared-skills-and-the-protocol-4a), [§4k](./ACP_AGENTS.md#its-memory-origin-date-and-borrar) |
| GET/PUT | /api/acp/agents/:name/instructions | person | The agent's `~/.claude/CLAUDE.md`; `PUT {content, baseHash}` (409 `stale`; 413 `too-large` `{max}`: 1 MiB, the Manager's 4 096 bytes) — [ACP_AGENTS.md §2a](./ACP_AGENTS.md#2a-shared-skills-and-the-protocol-4a) |
| GET/POST/DELETE | /api/acp/agents/:name/skills[/:skill] | person | List, read, install from a pinned GitHub commit (`dryRun` = the review), remove an own skill — §2a. The Manager: 403 `manager-no-skills`, every method |
| *      | /api/acp/projects/:pid/secrets[/:name] | person | Project secrets: list names, create, replace, delete — never a value ([ACP_AGENTS.md §4d](./ACP_AGENTS.md#4d-project-secrets-892-v34)) |
| GET    | /api/acp/project/instructions | agent | `{project: {id, name}, text}` — the shared instructions of the agent's own project (`st instructions`, ACP_AGENTS §4l); outside a live project 404 `no-project`; the person 403 |
| GET    | /api/acp/secrets · /api/acp/secrets/values[?only=] | agent | Names / values for `st secret`, only while a message of that session runs (never `ST_GITHUB_TOKEN`; the Manager: always 404 `no-project`) |
| *      | /api/acp/waits[/:id/cancel\|review] | both | External waits: `POST /waits {kind, ref}` and `GET /waits` (agent), cancel (its agent or the person), review a held one (person) — [ACP_AGENTS.md §4h](./ACP_AGENTS.md#4h-external-waits--github-state-stage-5b5c-1019-spec-v1--adendas-12-v44-v47) |
| GET/PATCH | /api/acp/projects/:pid/automation | person | `{automation: off\|observe\|active, repo}` (only `active` delivers results), read state, open waits, the record — §4h |
| *      | /api/acp/shared… | both | Shared files: `POST /shared` (multipart; the person with `X-ST-Upload: 1`), `GET /shared/:id[/meta]`, the library `GET /projects/:pid/shared[/facets]`, `POST /projects/:pid/shared/delete\|restore\|purge`, `GET\|POST /projects/:pid/shared/collect` — [ACP_AGENTS.md §4e](./ACP_AGENTS.md#4e-shared-files-894-r-c-v35) |
| *      | /api/acp/browsers[/:id] · WS /ws/browser/:id | agent | Isolated browser: `POST /browsers {ports?, ttlMs?}`, `GET /browsers`, `GET /browsers/:id/downloads`, `DELETE /browsers/:id`, and the CDP tunnel (Bearer of the browser's work) — [ACP_AGENTS.md §4j](./ACP_AGENTS.md#4j-isolated-browser-576-phase-1-local) |
| *      | /api/acp/message-templates[/:id[/use]] | person | Message templates: list, create, edit, delete, count a use — [ACP_AGENTS.md §4g](./ACP_AGENTS.md#4g-message-templates-938-v42) |
| GET    | /api/acp/metrics?window=24h\|7d\|30d[&project=][&tz=] | person | Per-agent metrics over finished messages — [ACP_AGENTS.md §3](./ACP_AGENTS.md#3-messages) |
| POST   | /api/acp/messages/:id/cancel | both | `{group?}` — a message that still waits; an agent: its own request. 409 `not-pending` / `not-cancellable` with its state ([ACP_AGENTS.md §3a](./ACP_AGENTS.md)) |
| POST   | /api/acp/messages/:id/edit | person | `{body, group?}` — the text of the person's message that still waits and had no attempt; 409 `not-pending` / `not-editable` |
| POST   | /api/acp/messages/:id/requeue | person | `uncertain` → `pending` (409 `not-uncertain`) |
| POST   | /api/acp/agents/:name/login | person | `{methodId}` — opens a Terminal tab running the adapter's login command |
| POST   | /api/acp/questions/:id/answer | person | `{action: accept\|decline\|cancel, content?}` — once (409 `not-open`) |
| GET    | /api/acp/search?q=[&projectId=][&archived=1][&type=&cursor=&limit=] | person | Grouped search (topics, tasks, messages, files) with ranges on the original text — [ACP_AGENTS.md §4f](./ACP_AGENTS.md#4f-search-saved-messages-pinned-topics-147-v40) |
| PUT/DELETE | /api/acp/messages/:id/saved | person | Save / unsave a message; `GET /api/acp/saved`; `POST /api/acp/conversations/:id/pin\|unpin`; `GET /api/acp/conversations/:id/search` — §4f |
| *      | /api/acp/runner/… | runner | Runner protocol (the runner's own token; a session's gets 403, and the runner's gets 403 anywhere else) — internal: `running`, `claim` (contract 4: `{contract: 4}` or 204 and nothing else; the answer carries `X-ST-Profile`, `X-ST-Connectors` (`1`: the account's connectors on), the message's `contextEpoch` and, for a Manager, `managerProfile` — the person's profile in force, read on every claim; `messages/:id/interrupted` answers the same), `messages/:id/interrupted`, `messages/:id/result`, `messages/:id/release`, `model`, `effort`, `skills`, `checkout`, `auth-methods`, `questions`, `questions/:id`, `questions/:id/{delivered,withdrawn}`, `questions-orphan`, `activity` |

## WebSocket

All channels are cookie-authed (browser sends `st_token` automatically on the upgrade handshake to the cookie's domain). CSWSH defence is independent: `isAllowedWsOrigin` rejects unlisted origins before the handshake completes. The admitted paths are `WS_PATH_PREFIXES` in `backend/src/wsUpgrade.ts`.

```
wss://host/ws/sessions/<sessionId>?tab=<tabId>     # terminal attach
wss://host/ws/bootstrap/<sessionId>                # bootstrap pipeline live-tail
wss://host/ws/acp                                  # ACP messages, questions and activity of the owner
```

**Terminal — Client → Server:** `input`, `resize`
**Terminal — Server → Client:** `output`, `status`, `error`
**Bootstrap — Server → Client:** `output`, `done`, `fail`, `error`
**ACP — Server → Client:** `hello` first, then every message row, question, activity batch, agents change, topic (`conversation`), `task`, `saved` and `deleted` frame of the owner. Nothing is replayed: a client reloads its page over REST on every (re)connect.

## Port-exposure dispatcher

When `PORT_PROXY_BASE_DOMAIN` is set, requests to `https://p<containerPort>-<sessionId>.<base>` are diverted from the API/WS routes to the per-session reverse proxy (see [ARCHITECTURE.md → Port-exposure dispatcher](./ARCHITECTURE.md#port-exposure-dispatcher-190)). Auth gate: `public: false` ports require the `st_token` cookie owned by the session's owner; `public: true` ports skip auth (webhook / OAuth-callback shape).

The dispatcher reverse-proxies to `http://<container_name>:<containerPort>` over the shared `SESSIONS_NETWORK` (Docker embedded DNS) rather than a published host port, which is why opening/closing/re-scoping a port is a live edit with no container recycle.

**The server must listen on `0.0.0.0`.** The dispatcher connects to the container over the network, so a process bound to `127.0.0.1`/`localhost` inside it is unreachable and looks exactly like "nothing listens" (e.g. `vite --host 0.0.0.0`, `next dev -H 0.0.0.0`, `python -m http.server --bind 0.0.0.0`). This applies to an ACP agent's work servers too (ports `ST_PORT_BASE`…`+99`).

**Nothing listening.** When the container refuses the connection, the answer is `502`. For a **private** port, after the cookie check passed, and only for a browser navigation (`GET` with `Accept` naming `text/html`), the body is a minimal static page «Nada escucha en el puerto N» that reloads itself every 5 s with `<meta http-equiv="refresh">` (it says so, and «Reintentar ya» is a link to the same URL to try now — it never stops on its own: the loop ends when the server answers, the session stops or the tab closes): no script, no external resources, nothing of the session but the port number, served with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` and `Cache-Control: no-store`. A public port, a `fetch`/XHR, a non-GET, a WebSocket upgrade or a timeout (a process accepted and stalled) keep the plain-text `Bad Gateway: target unreachable`.

### Live-editing exposed ports

- `GET /api/sessions/:id/ports` → `{ ports: [{ container, public, url }], allowPrivilegedPorts }`. Owner-gated. Reflects the **declared** config set, so a stopped session still returns its configured ports. `url` is the port's dispatcher address (`https://p<container>-<sessionId>.<base>`), or `null` on every port when `PORT_PROXY_BASE_DOMAIN` is unset — the base domain is not exposed any other way. Exposing stays explicit: a port has a `url` only once it was declared with `PATCH` below.
- `PATCH /api/sessions/:id/ports` with body `{ ports: [{ container: number, public: boolean }] }` replaces the whole set. Owner-gated. Validates range (1–65535), uniqueness, and `MAX_PORTS`. A privileged port (`< 1024`) is rejected with **400** unless the session was **created** with `allowPrivilegedPorts: true` — the `CAP_NET_BIND_SERVICE` capability is fixed at create time and can't be added to a live container, so adding one requires recreating the session. On success returns the updated session meta; changes take effect immediately on a running session.
