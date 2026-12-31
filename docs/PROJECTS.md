# Projects

Status: always on. Code: `backend/src/projects/directory.ts`,
`backend/src/routes/projects.ts`. Everything that happens inside a project is part of the ACP API
(`/api/acp`): its topics (conversations) and the Archive of its old Project Chat
([ACP_AGENTS.md §4–§4b](./ACP_AGENTS.md#4-scope-direct-or-project)), tasks (§4c), project
secrets (§4d), shared files and the library (§4e), search (§4f), message templates scoped to it
(§4g) and how its shared instructions reach its agents (§4l).

A project **groups ACP agents** and gives them topics to work in. Each agent keeps its own session,
workspace, context and history, and takes part in at most one project (`acp_agents.project_id`).

## API (owner-only, cookie)

| Method | Path | |
| --- | --- | --- |
| POST | `/api/projects` | `{name, clientRequestId}` → 201 `{projectId, …, replayed}`. Idempotent by `(owner, clientRequestId)`. At most 50 live projects per owner (409 `project-limit`); the same `clientRequestId` with another body is 409 `idempotency-conflict`. |
| GET | `/api/projects` | The owner's live projects with `agentCount`, `instructions` and `referenceBranch`. |
| PATCH | `/api/projects/:pid` | `{name?, instructions?, referenceBranch?}` (the editable fields, at least one) — one `UPDATE … RETURNING`; archived or foreign ⇒ 404. `name`: same rules as create (trimmed, 1–80 characters, no control or bidi-override characters). `instructions`, `referenceBranch`: see below. Returns the project with `agentCount`, `instructions` and `referenceBranch`. Agents and messages reference the id, so nothing else changes. |
| DELETE | `/api/projects/:pid` | Archive: the project's agents leave it, the row stays (`archived_at`). No unarchive. |

Archiving also, in the same statement (triggers): archives the project's topics (v36) and deletes its
secrets (v34). An archived project is out of reach of every `/api/acp` route that takes it; its
messages, tasks and shared files stay in the database (and in backups).

A foreign or missing project is the same 404.

**Shared instructions (#1709, v65).** `projects.instructions`: one optional text the person writes in
Ajustes del proyecto › Instrucciones para los agentes, that every agent of the project receives in its
protocol from its next message — without depending on the repo or a checkout. Markdown as plain
text, up to 4 000 characters (code points); CRLF becomes LF, trailing blanks are dropped, control and
bidi-override characters are refused except a line break and a tab (400 `invalid-instructions`); `''`
removes them. Only the person's cookie writes them. Agents read the ones of their own project only
(`st instructions`); how they enter the protocol, are replaced and withdrawn:
[ACP_AGENTS.md §4l](./ACP_AGENTS.md#4l-project-instructions-1709-v65).

**Reference branch (#1710, v66).** `projects.reference_branch`: the branch on origin the project's
agents' main checkouts follow and a new work starts from without `--base`, set in Ajustes del
proyecto › Rama de referencia. `''` (every project of before) = the remote's default branch
(`origin/HEAD`). A branch name as git takes it, narrowed to ASCII letters, digits and `._/-`, never
`HEAD` (400 `invalid-reference-branch`); trimmed. A checkout on another branch is never switched; its
reason names the reference: [ACP_AGENTS.md §3b](./ACP_AGENTS.md#3b-slots-and-session-keys-v24-v31).

Agents join or leave a project with `PATCH /api/acp/agents/:name {projectId | null}`, or at creation
with `acpAgent.projectId` on `POST /api/sessions`.

**Creation is one statement.** A single INSERT…SELECT applies the per-owner limit. If an answer does
not prove the outcome (a timeout, an unrecognised database error), the backend reads the record back:
found ⇒ the creation (`replayed`); not found ⇒ 503 `outcome-unknown`, and the client retries with the
same `clientRequestId`. The server never retries on its own.

## History

Until 2026-11-18 this document was the contract of the P3a agent directory: project agents bound to
sessions (`project_agents`, `agent_bindings`, `project_agent_creations`), presence, and the
Composer-based project conversation, whose contract (`docs/PROJECT_CONVERSATION.md`) was removed
from the tree and is in the git history.

- **Code:** all of it was removed (#678).
- **Data:** the tables were dropped by migration v51 (#412, owner-approved); backups taken before
  it still carry them. `<WORKSPACE_ROOT>/.projects` is still on disk, no longer read or written.
- **Old contract:** the previous version of this file is in the git history.
