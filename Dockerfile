# ──────────────────────────────────────────────────────────────────────────────
# Backend-only container. Frontend is deployed to Cloudflare Pages.
# ──────────────────────────────────────────────────────────────────────────────
# Pinned: the backend's database engine is this Node's own SQLite (node:sqlite).
# This digest is Node v22.23.5 with SQLite 3.54.1, verified in #865; db.ts
# refuses to start on a SQLite older than 3.53.0. Both stages move together.
FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /build
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
# Named paths, never `COPY backend/ .`: with the root .dockerignore this is
# belt and braces, so a stale backend/dist or node_modules on the build host
# cannot reach the image even if that file is ever loosened.
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build

FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS runtime
# No Docker CLI in the runtime stage on purpose: the backend talks to
# /var/run/docker.sock through dockerode (HTTP over the unix socket), not
# through the `docker` CLI. The previous `apt-get install docker.io` line
# pulled in ~100 MB of containerd/runc/etc. for nothing — every daemon verb
# the backend needs is a method on dockerode (see backend/src/dockerManager.ts:
# spawn / inspect / start / stop / kill / remove / exec). The bind-mounted
# socket is the only ingress to the daemon and stays mounted from compose.
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=build /build/dist ./dist
# ACP runner files: copied at boot into the
# runtime dir that agent sessions mount read-only. Not the adapter itself —
# that is installed per version with acp-runtime/install.sh.
COPY acp-runtime /acp-runtime

# The commit this image is built from (5C: `st wait deploy <sha>`, GET
# /api/version). The deploy kit passes `git rev-parse HEAD` of the checkout it
# builds; empty = unknown, and a deploy wait then stays open until it expires.
# Last, so a new commit only rebuilds this layer.
ARG ST_BUILD_SHA=
ENV ST_BUILD_SHA=${ST_BUILD_SHA}

EXPOSE 3001
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
