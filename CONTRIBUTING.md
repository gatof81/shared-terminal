# Contributing to Shared Terminal

Thanks for your interest in contributing! Here's how to get started.

## Development Setup

Follow [docs/DEPLOYMENT.md → Quick Start (Development)](./docs/DEPLOYMENT.md#quick-start-development):
Node.js 22+, Docker, the database directory, `.env`, the session image, and
the dev servers (the backend needs its variables exported: `npm run dev` does
not read `.env`). Open [http://localhost:5173](http://localhost:5173).

## Project Structure

| Directory        | Description                                                                 |
| ---------------- | --------------------------------------------------------------------------- |
| `backend/src/`   | Node.js + Express + WebSocket server; `acp/` is the agents' message API     |
| `frontend/src/`  | TypeScript SPA (Vite + xterm.js), no framework                              |
| `frontend/e2e/`  | Playwright suite against a deterministic mock backend                       |
| `acp-runtime/`   | Agent runner, the `st` CLI, shared skills and the adapter installer         |
| `session-image/` | Docker image for session containers                                         |
| `docs/`          | User, operator and contributor docs; `docs/design/` is internal notes (Spanish) |
| `ops/`           | Tested shell checks for the host's deploy scripts                           |
| `scripts/`       | Session image build gate and release helpers                                |
| `experiments/`   | Labs and acceptance scripts used during development                         |
| `.github/`       | GitHub config (CODEOWNERS, CI, review bot)                                  |

## Making Changes

1. **Create a feature branch** from `main`:

   ```bash
   git checkout -b feat/my-feature
   ```

2. **Make your changes** — follow the existing code style:
   - TypeScript strict mode everywhere
   - Tabs for indentation
   - Explicit types on function signatures
   - Descriptive commit messages

3. **Build and verify** before pushing:

   ```bash
   cd backend && npm run lint && npm run build && npm test && cd ..
   cd frontend && npm run lint && npm run build && npm test && cd ..
   ```

   CI runs the same (Biome, `tsc`, vitest) in both workspaces plus the
   frontend's Playwright suite (`npm run test:e2e`); any failure blocks the merge.

4. **Open a Pull Request** against `main` with a clear description of the change.

## Code Style

- **Backend**: TypeScript, CommonJS output, Express handlers, async/await
- **Frontend**: TypeScript, ES modules (Vite), vanilla DOM (no framework)
- **Formatting**: Biome formats both workspaces; `npm run lint` (`biome check`) fails on unformatted code
- **Comments**: Use `// ── Section ───` dividers for readability

## Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add session sharing between users
fix: handle container restart on reconnect
docs: update deployment instructions
refactor: extract auth middleware
```

## Reporting Issues

- Use GitHub Issues
- Include reproduction steps, expected vs. actual behavior
- For security issues, contact the repository owner privately instead of opening a public issue

## Architecture Decisions

- **Local SQLite**: one file on the backend's host (`backend/src/db.ts`)
- **Docker containers over node-pty**: Isolation, reproducibility, resource limits
- **tmux inside containers**: Persistent sessions that survive disconnects
- **No frontend framework**: vanilla TypeScript, few dependencies
- **Cloudflare Pages for frontend**: CDN-backed, automatic HTTPS, zero server config

## License

By contributing, you agree that your contributions will be licensed under the project's [MIT License](./LICENSE).
