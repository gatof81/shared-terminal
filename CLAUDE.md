# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Personal application

Shared Terminal is a personal application with exactly one user (the owner). That shapes every change:

- No backward compatibility, no coexisting versions, no transition flags, no legacy routes, no grace periods.
- No giant test matrices: one interface, tested on one desktop and one phone project.
- KISS and YAGNI: delete before adding. A thing nobody uses is removed, not kept "just in case".
- What IS preserved: data, sessions, repos, the configuration actually needed, backups, security and message integrity.
- A change that would lose any of those needs the owner's explicit sign-off; a backend deploy always does.

## Commands

All commands are run from within `backend/` or `frontend/`.

```bash
# Backend (Node 22+, TypeScript, CommonJS output)
cd backend
npm install
npm run dev        # tsx watch — auto-restarts on source changes
npm run build      # tsc → dist/
npm start          # node dist/index.js
npm run db:init    # creates the database file at DB_PATH (requires dist/; refuses an existing one)
npm run db:migrate # runs migrateDb() on it (requires dist/)

# Frontend (Vite + vanilla TS — no framework)
cd frontend
npm install
npm run dev        # vite on :5173, proxies /api and /ws to VITE_API_URL (default http://localhost:3001)
npm run build      # tsc && vite build

# Session container image (required before creating a session)
docker build -t shared-terminal-session ./session-image   # FIRST install only (no sessions yet)
# With sessions on the host, ALWAYS the gated path (images:pins before the build and before the tag moves):
scripts/build-session-image.sh   # or: cd backend && npm run docker:build-session

# Backend deploy (frontend is deployed separately to Cloudflare Pages)
docker compose up -d --build
```

Both workspaces have vitest suites and a Biome linter — `npm test` and `npm run lint` in each. CI (`.github/workflows/ci.yml`) runs Biome + `tsc` + vitest on every PR, in both workspaces, so a lint or test failure in either side blocks merge. Don't rely on `npm run build` alone — that's tsc, not Biome. The frontend also has a Playwright suite (`frontend/e2e/`, `npm run test:e2e`, desktop + mobile projects) that drives the real app on the Vite dev server (in CI: the production build via `vite preview`, inside the digest-pinned `mcr.microsoft.com/playwright` image) against the deterministic mock backend in `e2e/mockBackend.ts` — no backend, no Docker — and it is a required CI job too (the whole suite on the `desktop` and `mobile` projects, plus a `webkit` project: Playwright's WebKit with an iPhone profile over a subset of what a phone's touch and keyboard decide — terminal invariant, soft keyboard, the phone's chrome and touch targets, Pendientes, the topic's thread and composer, dialogs, notifications, attachments, selection by tap, the accessibility contract per pattern — with no screenshots; it is not Safari on iOS, so a green run validates no iPhone): navigation, dialogs, permissions, the terminal invariant (a view switch sends no resize and opens no socket) and screenshot baselines (`e2e/__screenshots__/`, regenerate with `npm run test:e2e:update` after an intended visual change — inside that same image, whose fonts draw the glyphs the vendored fonts lack). Anything that needs tmux or Docker stays in the Session Image workflow's smokes. Beyond that, verify by exercising the feature in a browser.

## Required environment

`.env.example` is the source of truth (every variable, its default and why). The backend does not start
without `DB_PATH` (an existing, initialised SQLite file — it never creates one) and a valid
`SECRETS_ENCRYPTION_KEY`; `JWT_SECRET` is required past local experimentation; under compose
`WORKSPACE_ROOT` stays `/var/shared-terminal/workspaces`. Detail:
[docs/ARCHITECTURE.md → Configuration](./docs/ARCHITECTURE.md#configuration) and
[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).

Before building or changing UI, read [DESIGN.md](./DESIGN.md) (the design system: tokens, components, states, responsive, motion, invariants) and use the project skill `shared-terminal-design` (`.claude/skills/shared-terminal-design/SKILL.md`: what to read per task and the checklist before calling a UI change done).

## Architecture

Three pieces cooperate:

1. **Backend** (`backend/src/`) — Express REST + `ws` WebSocket on the same HTTP server (`index.ts`). Stateless; all persistence is in one local SQLite file. Deployed on a self-hosted Linux box, typically behind Cloudflare Tunnel.
2. **Frontend** (`frontend/src/`) — vanilla TS SPA with xterm.js. Deployed to Cloudflare Pages in production; `vite.config.ts` rewrites the CSP meta tag based on `VITE_API_URL` so dev and prod agree.
3. **Session containers** — one Docker container per session, built from `session-image/Dockerfile` (Ubuntu 24.04 + Node 22 + Claude CLI + tmux). Each container runs `entrypoint.sh`, which prepares the workspace-backed state and then keeps PID 1 alive (`tail -f /dev/null`); tmux starts lazily on the first tab attach.

Each subsystem's detail is in [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

## Before touching X, read…

| Area | Read first |
| --- | --- |
| Terminal, tmux attach, replay | [ARCHITECTURE → The terminal data path](./docs/ARCHITECTURE.md#the-terminal-data-path) |
| Session lifecycle: create, bootstrap, start/stop, delete | ARCHITECTURE → [Persistence model](./docs/ARCHITECTURE.md#persistence-model), [Bootstrap](./docs/ARCHITECTURE.md#bootstrap-lifecycle-hooks), [Delete semantics](./docs/ARCHITECTURE.md#delete-semantics) |
| Session image, image pins | [ARCHITECTURE → Session image pins](./docs/ARCHITECTURE.md#session-image-pins) and [DEPLOYMENT → Session image pins](./docs/DEPLOYMENT.md#session-image-pins-incident-2026-11-03-backendsrcimagepinsts) |
| Backup, restore | [ARCHITECTURE → Backup & restore](./docs/ARCHITECTURE.md#backup--restore-240) and [DEPLOYMENT → Backup & restore](./docs/DEPLOYMENT.md#backup--restore-240) |
| Files view | [ARCHITECTURE → Workspace Explorer](./docs/ARCHITECTURE.md#workspace-explorer-files-view), [SECURITY → Browsing workspace files](./docs/SECURITY.md#browsing-workspace-files-from-the-browser) |
| Git view | [ARCHITECTURE → Git Changes view](./docs/ARCHITECTURE.md#git-changes-view-read-only), [SECURITY → Git Changes view](./docs/SECURITY.md#git-changes-view) |
| Exposed ports | [ARCHITECTURE → Port-exposure dispatcher](./docs/ARCHITECTURE.md#port-exposure-dispatcher-190) |
| Exec API | [EXEC_API.md](./docs/EXEC_API.md), [ARCHITECTURE → HTTP exec API](./docs/ARCHITECTURE.md#http-exec-api-381) |
| Auth, cookies, WebSocket upgrade, observe/operate | [ARCHITECTURE → Auth](./docs/ARCHITECTURE.md#auth), [SECURITY.md](./docs/SECURITY.md) |
| Admin, quotas, idle sweeper, templates | ARCHITECTURE → [Admin endpoints](./docs/ARCHITECTURE.md#admin-endpoints-241), [Per-user quotas](./docs/ARCHITECTURE.md#per-user-quotas-202), [Idle sweeper](./docs/ARCHITECTURE.md#idle-auto-stop-sweeper-194), [Templates](./docs/ARCHITECTURE.md#templates-195) |
| Database: queries, migrations, caches | [ARCHITECTURE → Notes on the database](./docs/ARCHITECTURE.md#notes-on-the-database) |
| Projects | [ARCHITECTURE → Projects](./docs/ARCHITECTURE.md#projects), [PROJECTS.md](./docs/PROJECTS.md) |
| ACP agents: messages, slots, works, topics, tasks, waits, shared files, secrets, search, questions | [ACP_AGENTS.md](./docs/ACP_AGENTS.md) (the contract, by section) and [ARCHITECTURE → ACP agents: implementation](./docs/ARCHITECTURE.md#acp-agents-implementation) |
| Frontend: shell, router, views, ACP screens | [ARCHITECTURE → Frontend shell](./docs/ARCHITECTURE.md#frontend-shell), [ACP agents: implementation](./docs/ARCHITECTURE.md#acp-agents-implementation), [DESIGN.md](./DESIGN.md) |
| REST routes | [API.md](./docs/API.md) |
| Deploy, operations | [DEPLOYMENT.md](./docs/DEPLOYMENT.md), [ops/README.md](./ops/README.md) |

## Invariants

Each one breaks silently; the pointer has the why.

- Never hide the terminal with `display:none` (Files, Git, Herramientas are overlays; `inert`, not hidden): it refits xterm and sends a tmux resize to every viewer; a view switch sends zero `resize` (e2e invariant spec) — ARCHITECTURE → Workspace Explorer.
- The SQLite worker uses only `.all()`/`.run()` (`.get()`/`.iterate()` report a failed commit as success) — ARCHITECTURE → Notes on the database.
- Never open the database, `-wal` or `-shm` through `fs` (`stat` only): closing any descriptor drops SQLite's locks — same.
- Migrations are append-only: never renumber or edit a shipped one — same.
- SQLite `datetime('now')` is UTC without suffix: parse it with `parseDbUtc` (`dbTime.ts`) — same.
- Reads that run on every change go by an index past the owner (no optional filter, no `OR` across indexed columns); `acp.sqlite.test.ts` checks the plans — same.
- git runs only INSIDE the session container (`execCapture`), never on the host: a repo's config can turn `git status` into command execution as root — ARCHITECTURE → Git Changes view. Files writes too (`workspaceWrite.ts`).
- The session image is rebuilt only through `scripts/build-session-image.sh` once sessions exist: a direct `docker build -t shared-terminal-session` can delete the image running sessions use — DEPLOYMENT → Session image pins.
- A new WebSocket route goes on `WS_PATH_PREFIXES` (`wsUpgrade.ts`) with a case in `wsUpgrade.test.ts`, or it is a 404 in production — ARCHITECTURE → Auth.
- `assertCanObserve` (read) and `assertCanOperate` (write) stay separate primitives — ARCHITECTURE → Auth.
- Teardown is fail-closed: only Docker's own 404 (304 on stop) means "already done"; a hard delete never drops the row after a failed purge — ARCHITECTURE → Delete semantics.
- Every ACP write goes through `AcpAgents` (`acp/agents.ts`): its in-process events are what makes `/ws/acp`, push and the claim's wake-up complete; a write around it is invisible to all three — ARCHITECTURE → ACP agents: implementation.
- Why a message waits (`acp/waitReason.ts`) mirrors the claim's conditions: a change to one is a change to both (`queue.sqlite.test.ts` compares them) — same.
- Agent text passes through `redactSecrets` before it is stored or shown (ACP_AGENTS §4d); content from outside (GitHub) through `externalText` (ACP_AGENTS §4h).
- DOM is built with `textContent` (`ui.ts` builders, `el()`), never `innerHTML` — ARCHITECTURE → Workspace Explorer.
- A backend deploy, and any change that could lose data, sessions, repos, backups or secrets, needs the owner's explicit GO.

## Code style

- **TypeScript strict mode** everywhere (both workspaces).
- **Tabs** for indentation.
- Section dividers in the form `// ── Section ───` are used throughout the backend — preserve them when editing.
- Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, …).
- Frontend deliberately has no framework — do not add React/Vue/etc. without discussion.

### Comments

The repo's convention — codified here so PR reviews stop disputing it
(see #69) — is **WHY-driven, not length-capped**.

- **Default to no comment.** If the code is self-explanatory, leave it
  alone. A comment that paraphrases the next line is noise.
- **Add a comment when the WHY is non-obvious.** Subtle correctness
  invariants (TOCTOU, ordering, atomicity, timing side-channels),
  config foot-guns, third-party API quirks, intentional deviations
  from the obvious-looking implementation, security-relevant choices
  — these belong inline with the code, not in a PR description that
  vanishes from the file's context the moment the PR is merged.
- **Length follows the WHY.** A one-liner is fine when the WHY fits
  in a one-liner. A multi-paragraph block is fine when the WHY needs
  one — the existing `DUMMY_PASSWORD_HASH_PROMISE` block in
  `backend/src/auth.ts` and the `TRUST_PROXY` validation block in
  `backend/src/index.ts` are the canonical examples. Don't pad short
  WHYs into long blocks; don't compress real reasoning into one line
  to satisfy a length rule.
- **Anchor to the load-bearing line, not the file top.** A comment
  about why a particular `await` order matters goes immediately above
  that `await`, not in the function's docstring.
- **PR descriptions are not durable documentation.** If a reviewer
  asks "why is this written this way?" and the answer wouldn't be
  obvious to the next reader six months from now, the answer is a
  comment.

PR review bots and human reviewers should not flag a multi-paragraph
comment as "too long" by itself — only "the WHY here is obvious /
already covered elsewhere / wrong" is a valid objection.

## Git workflow

- **Never commit or push directly to `main`.** Every change — feature, fix, docs, CI, config — goes on a branch and through a PR. Main is branch-protected, but this is the policy regardless.
- **Rebase the branch on `origin/main` before pushing** so the PR diff is clean and CI runs against current main. If conflicts surface, resolve them locally, re-run `npm run build` / `npm test` where relevant, then push.
- Branch names use the commit-type prefix: `feat/…`, `fix/…`, `docs/…`, `ci/…`, `refactor/…`.
- One PR = one coherent change. Don't bundle unrelated fixes; open separate PRs so the review bot and humans can read each cleanly.

### Agent identification

Every agent works through the owner's GitHub account, so who did what is recorded only by these rules:

1. Commit with git, under the identity configured in `.git/config`. Never override it: no `--author`, no `-c user.name`/`-c user.email`, no `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.
2. Never commit through the GitHub API or the web without `author`/`committer`: such a commit carries the owner's name.
3. Every PR description, issue, review and comment ends with the line ``— `@<role>` (Shared Terminal)`` — the id in backticks, since a bare `@name` on GitHub mentions the real user of that name.
4. A squash merge passes its body (`gh pr merge <n> --squash --body-file <file>`, or `--body`) ending — after a blank line, with nothing after them — in these trailers:
   - one `Co-authored-by: <Name> <email>` per agent that authored commits in the PR, exactly as `git log --format='%an <%ae>' origin/<base>..origin/<branch> | sort -u` prints them (never from memory);
   - `Merged-by: <Name>`, the merger's own `git config user.name`.

   An attribution line the PR already carries (`Co-Authored-By: Claude …`) stays with the others. A commit on the branch under the owner's name (older, or made through the API) is not guessed: it is credited to the agent that opened the PR, per the signature of its description.

## Reporting findings

When reviewing code or reporting issues, format each finding as a structured block — not freeform prose. This mirrors the PR review bot's output (`.github/workflows/claude-review.yml`) so both channels look the same to the reader.

### Template

```markdown
### [SEVERITY] <one-line headline>

**Where:** `<relative/file/path.ts:start-end>`
**What:** <what's wrong; quote the relevant code inline>
**Why it matters:** <concrete consequence — not "might be bad">
**Fix:** <smallest change that resolves it; a few lines of pseudo-diff are fine>
```

### Severity labels

- **[BLOCKER]** — data loss, RCE, auth bypass, irreversible bad state.
- **[SHOULD-FIX]** — correctness bug users will hit, a likely security issue, or a meaningful defense-in-depth gap.
- **[NIT]** — readability/subjective (not linter territory).

Match actual impact, not a default.

### Full-review envelope

For a top-to-bottom review ("review this PR", "audit this file"), wrap the blocks:

```markdown
## Summary

2-4 sentences: what the change actually does and any mismatch with its stated intent.

## Findings

_No issues found._ — or one finding block per issue —

## Verdict

**BLOCKER** / **SHOULD-FIX** / **NIT** / **LGTM**
```

For an incidental finding surfaced while doing other work, a bare block is fine — skip the envelope.

### Rules

- Zero findings is a valid outcome. Don't invent issues to look thorough.
- Quote code directly — single-backtick for ≤1 line, four-space-indented for multi-line. Don't paraphrase.
- `file:line` anchors are mandatory.
- "Why it matters" names a concrete consequence (data loss, auth bypass, wrong answer for user X, slow render, …). If you can only write "might be bad", drop it.
- Inconclusive cross-file check? Prefix the headline with `needs verification:` — at most once per review.
- Don't nitpick what a linter would catch.

### Example

```markdown
### [SHOULD-FIX] reconcile() leaves stale container_id on externally removed container

**Where:** `backend/src/dockerManager.ts:847-855`
**What:** The catch branch flips status but never nulls `container_id`:

    } catch (err) {
        await this.sessions.updateStatus(row.session_id, "stopped");
    }

**Why it matters:** Any WS attach between reconcile and the next `/start` hands the dead id to Docker and the user sees "No such container".
**Fix:** Null the id atomically:

    - await this.sessions.updateStatus(row.session_id, "stopped");
    + await this.sessions.recordContainerGone(row.session_id);
```
