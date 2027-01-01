# ops/

What operation runs on the production host, versioned and tested here:

| Folder | What it is |
|---|---|
| `kit/` | The backend's deploy kit: steps `01-preflight` … `07-mint-ui-token`, `rollback.sh`, their libraries and tests. |
| `st-ops/` | The restricted SSH account an operator agent uses to run the kit without root. |
| `backup/` | The nightly backup, with its history on the NAS. |
| `lib/checks.sh` | The checks the kit and the backup scripts source. |

`lib/checks.sh` contains the checks those scripts depend on. Each one is a function with tests
(`test/checks.test.sh`), and CI runs the tests and `shellcheck` on every PR.
Every function exists because an inline version of it was wrong during the project-conversation rollout (2026-11-12):

- an ID query failed, so the route checks after it passed against an empty ID;
- a `diff` hunk header made a one-key `.env` change look unexpected;
- an informational log line matched a refusal pattern;
- a `docker run --rm` was still being removed when the image removal ran;
- a compose key forwarded empty was treated as absent.

Un laboratorio armado en el host para un ensayo se cierra con el pedido que lo creó, y su resultado lista lo que quedó con su tamaño (skill `coordinar` → Operación). En diciembre de 2026 quedaron ≈ 270 GiB de laboratorios sin cerrar. El laboratorio por verbos (`ssh st-ops lab up|run|down`, [`st-ops/README.md`](st-ops/README.md)) es uno a la vez, no deja arrancar un pedido de producción mientras está abierto y `status` muestra su antigüedad y lo que ocupa.

## What is on the host and not here

The scripts are here; the host's values are not. On the host:

- **The kit** is `ops/kit` of a clone of this repository owned by root (`KIT_CLONE` in st-ops's
  configuration), checked out at a commit of `main` with CI green (st-ops calls it `kit-head`). The steps
  source `ops/lib/checks.sh` from that same clone: there is no copy of the library and no `SHA256SUMS`.
  Every step starts with `kit_tree_clean` (below): `ops/kit` and `ops/lib` exactly as the commit, and no
  host data inside the tree.
- **The host's data for the kit** — `host.conf` (paths, the public hostname, image and session ids, groups,
  backup window) and the release files — live in the kit's configuration directory, root's, outside the
  clone (`/etc/st-deploy-kit`, `KIT_ETC` in `kit/lib/common.sh`). Their keys are in `kit/host.conf.example`
  and `kit/README.md`.
- **st-ops** is installed from a reviewed checkout of `main` with `ops/st-ops/install.sh`; its
  configuration is `/etc/st-ops/st-ops.conf` (`st-ops/etc/st-ops/st-ops.conf.example`), which `install.sh`
  creates once and never overwrites.
- **The nightly backup** runs the host's copy of `backup/st-backup-nas.sh` with `/etc/st-backup-nas.conf`.

A change to the kit or to a check lands here first, by PR, with its test. The host takes it when root
moves the clone to that commit of `main` (`ssh st-ops status` then shows the new `kit-head`), or reinstalls
st-ops; neither has a verb of st-ops. Changing a host value is a change of `host.conf` or `st-ops.conf`
on the host, never of this tree.

## `backup/` — the nightly backup, with its history on the NAS

`backup/st-backup-nas.sh` replaces the mirror (`rsync --delete` of the host's last seven backups):

1. `run` makes a backup and checks it against its own manifest. The database snapshot is opened
   read-only and immutable: the host's SQLite never opens the live file and creates nothing.
2. It copies it to the NAS and compares the NAS's checksums with the local files.
3. Only then it uploads `<name>.COMPLETE`. That marker is the publication: a directory without it
   is reported by `status`, never counted and never removed.
4. The host keeps its newest backup and drops an older one only once it is published.
5. NAS retention removes backups by name (`backup/retention.py`: 3 daily + the newest of the
   previous ISO week by default), and only in a run that has just published one.

A failure deletes nothing on either side, ends non-zero, writes `status.json` and calls `ALERT_CMD`
if one is configured. `adopt <name>` publishes a backup that already exists locally (the way to
bring the mirror's old directories under the marker). The config file (`/etc/st-backup-nas.conf`)
holds every host-specific value; the script's header lists the keys.

## `st-ops/` — the restricted account that runs the deploy kit

`st-ops/` lets an operator session run the host's deploy kit (`<kit>`) over SSH without root, the
docker group or another session's key. Every writing step needs the owner's approval: a Chat message
`OK <code>` written from the owner's login to the operator agent (no signature since 2026-11-23). Rollback,
the session image, `.env`, flags and kit changes have no verb. See `st-ops/README.md`.

## Release window

Before `propose`, the operator agrees a start time with the owner and sends every agent of the project a
notice: no new work is dispatched from that time until the chain ends. The preflight runs at the start of
the window. A BUSY preflight is retried after 5 minutes, at most 3 times; if it is still BUSY, the operator
reports which message is running instead of retrying for hours (R52: 1 h 58 min in BUSY).

After `backup` OK, the operator starts `offhost` and then, without waiting for it, `restore-test` (when the
release migrates). `rollback-proof` runs once both are OK. If either fails, the request closes, as before.
`restore-test` reserves on its disk floor what a running `offhost` has yet to write (`kit/README.md`).

## `kit/` — the deploy kit and its leak controls

The host's deploy kit lives here since #1246 (7P·1), sanitised and with a new history. The host's values
stay in its configuration directory, outside the repository. Three controls keep them out:

1. **By name** — `kit_tree_clean` (`lib/checks.sh`): the kit is exactly a commit (nothing modified,
   untracked or *ignored* under `ops/kit`) and has no `*.conf`, `.env` or `KEEP_ROLLBACK_TAGS` in it.
2. **Exact values** — `kit/tools/leak-check.sh`, on the host only, against the real configuration:
   the operator's pre-commit hook, every diff before it is published, and `01-preflight`. Every key
   is private unless `kit/public-keys.txt` names it. It prints key, file and line, never the value.
3. **Shapes** — `kit/tools/shape-check.sh` (`kit/tests/no-host-values.test.sh` in CI): addresses,
   root-home paths, domains, e-mails, ids, private keys and tokens that look like host data.

CI's `kit` job runs 1, `shellcheck` on every shell file of the kit and its tests (which include 3).
CI runs after a push, and in a public repository a push is a publication: 2 is the guard, 3 the net.

## Run the tests

The same tests CI's `ops` and `kit` jobs run (`.github/workflows/ci.yml`):

```bash
bash ops/test/checks.test.sh   # no network, no Docker (a stub stands in for `docker`)
bash ops/test/retention.test.sh
bash ops/test/backup-nas.test.sh   # needs rsync; a local directory stands in for the NAS
bash ops/st-ops/test/run.sh        # needs ssh-keygen, git, python3
bash ops/kit/tests/run.sh          # every kit test, bash -n and shellcheck on the kit
shellcheck -x ops/lib/checks.sh ops/test/*.test.sh ops/backup/st-backup-nas.sh \
  ops/st-ops/bin/st-ops-dispatch ops/st-ops/bin/st-ops-root ops/st-ops/lib/st-ops-lib.sh \
  ops/st-ops/install.sh ops/st-ops/uninstall.sh ops/st-ops/test/run.sh
```
