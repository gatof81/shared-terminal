# Projects

Status: always on. Code: `backend/src/projects/directory.ts`,
`backend/src/routes/projects.ts`. Everything that happens inside a project is part of the ACP API
(`/api/acp`): its topics (conversations) and the Archive of its old Project Chat
([ACP_AGENTS.md §4–§4b](./ACP_AGENTS.md#4-individual-chat-and-project-chat)), tasks (§4c), project
secrets (§4d), shared files and the library (§4e), search (§4f) and message templates scoped to it
(§4g).

A project **groups ACP agents** and gives them topics to work in. Each agent keeps its own session,
workspace, context and history, and takes part in at most one project (`acp_agents.project_id`).

## API (owner-only, cookie)

| Method | Path | |
| --- | --- | --- |
| POST | `/api/projects` | `{name, clientRequestId}` → 201 `{projectId, …, replayed}`. Idempotent by `(owner, clientRequestId)`. At most 50 live projects per owner (409 `project-limit`); the same `clientRequestId` with another body is 409 `idempotency-conflict`. |
| GET | `/api/projects` | The owner's live projects with `agentCount`. |
| PATCH | `/api/projects/:pid` | `{name}` (the only editable field) — rename a live project: one `UPDATE … RETURNING`, same name rules as create (trimmed, 1–80 characters, no control or bidi-override characters); archived or foreign ⇒ 404. Returns the project with `agentCount`. Agents and messages reference the id, so nothing else changes. |
| DELETE | `/api/projects/:pid` | Archive: the project's agents leave it, the row stays (`archived_at`). No unarchive. |

Archiving also, in the same statement (triggers): archives the project's topics (v36) and deletes its
secrets (v34). An archived project is out of reach of every `/api/acp` route that takes it; its
messages, tasks and shared files stay in the database (and in backups).

A foreign or missing project is the same 404.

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
- **Data:** the tables and `<WORKSPACE_ROOT>/.projects` are still on disk but are no longer read or
  written. They are removed only by a later, owner-approved migration, after a fresh backup.
- **Old contract:** the previous version of this file is in the git history.
