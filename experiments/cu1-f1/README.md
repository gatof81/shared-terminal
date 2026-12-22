# CU1-F1 — local lab for the isolated browser, phase 1 (#983)

QA's validation of PR #1333 (`integration/browser-f1` @ 94030562) without Docker: the real backend
of a repo snapshot, a fake Docker and the REAL local Chromium 1169 (Chrome 136, the build in
`BROWSER_IMAGE`). Nothing here is part of the product.

- `local/fakedock.mjs`: the 5A fake Docker plus browser containers (label
  `io.shared-terminal.browser=1`). Their `Cmd` runs the local Chromium with CDP's 9222 rewritten to
  one port per container (21250+). `$LAB/fk-simulate-sandbox-ok` appends `--no-sandbox`. **LAB
  ONLY**: it stands for a host where the sandbox starts, so there is a CDP to tunnel to (this
  container has no user namespaces). Without it, Chromium aborts with «No usable sandbox!», and
  that is the fail-closed test. `$LAB/fk-noimage` hides the Playwright image.
- `local/lab.sh`: `LAB=… PORT_BASE=… ./lab.sh build <ref> [node_modules] | reset | be start|stop|crash | env`
  (fake Docker started with `--max-http-header-size`: dockerode sends the create options, with the
  seccomp profile, in the query string, and real dockerd accepts 1 MiB).
- `cu1f1.mjs`: the scenarios, with credentials recomputed as the backend does. `MODE` unset: E, the
  routes, the tunnel (C), `st browser` end to end and a page against CDP, caps (F), TTL, work close,
  session stop, SIGTERM/SIGKILL (D). `MODE=probe`: close from another work, plus shutdown timing.
  `MODE=pw`: a Playwright 1.52 client (`PW_CORE=<path to playwright-core>`) through `st browser open`.

```
export LAB=/tmp/cu1f1 PORT_BASE=21200
local/lab.sh build HEAD backend/node_modules && local/lab.sh reset
eval "export $(local/lab.sh env)"; export ENVFILE=$LAB/env DIST=$LAB/src/backend/dist
node cu1f1.mjs            # needs Chromium's libs (LD_LIBRARY_PATH) for the fake Docker
```

Not covered here, by construction: network isolation and the port forwarding (everything shares
this host's loopback), the real sandbox, memory and pid caps. Those go to the real-Docker lab
(OPS-REQUEST CU1-F1).

— `@qa` (Shared Terminal)
