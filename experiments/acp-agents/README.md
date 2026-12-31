# ACP agents: lab and acceptance scripts

Scripts that drive a **lab** Shared Terminal (never production unless a script says so and is
given an owner token) through the same HTTP API and web UI the person uses. Agents run the
deterministic test adapter (runtime `st-test-agent`, backend with `ACP_TEST_RUNTIME=1`): no model,
no credentials; everything else is real — session containers, runner, `st`, database, recovery.

| Script | What it checks |
| --- | --- |
| `block-b.sh` | Block B of the pre-release essential set in one command (docs/REGRESSIONS.md): both labs up, the three acceptance scripts (and the terminal check), a summary and one log file to attach. `DRY=1` prints the steps. |
| `lab-st.sh` | The lab itself: `SRC=<repo snapshot> ./lab-st.sh up \| web <dist-dir> \| down` — own network, `WORKSPACE_ROOT` and database file, published on 127.0.0.1 only. |
| `tasks-acceptance.mjs` | Tasks (Etapa 4A): versions, scope by project, approval rules, budgets, restore. Refuses a non-loopback `ST`. |
| `slots-pilot.mjs` | Slots (`max_concurrency`, `ACP_MAX_RUNNING`), works, depth and chain limits. |
| `acp-r8-docker-check.mjs` | Real-Docker release check for #679 (hard delete of an active agent session, interrupted requests). |

The end-to-end acceptance over the API (`acp-acceptance.mjs`, which `block-b.sh` runs) and its
browser counterpart (`acp-ui-check.mjs`, desktop and phone, needs `@playwright/test` from
`frontend/`) live in `../../ops/kit/tools/`: step 06 of the deploy kit runs the first one in
production, so they are not lab-only.

Each script's header has its exact invocation and environment. Isolation between projects with
the agents' real credentials is `../5a-isolation/`.

The first proof of concept (an inbox server, an acpx-based runner, a direct runner and its lab,
2026-11-17) was removed once `acp-runtime/runner.mjs` and the backend replaced it; it is in the
git history.
