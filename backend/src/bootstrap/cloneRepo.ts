/**
 * cloneRepo.ts — repo-clone bootstrap step (#188 PR 188c + 188d).
 *
 * Runs `git clone` inside the freshly-spawned session container BEFORE
 * postCreate fires, so a configured `repo` is in place by the time
 * the user's hook (or first interactive command) runs. Output streams
 * to the same WS broadcaster as postCreate.
 *
 * Three auth modes (188d wires PAT and SSH on top of 188c's "none";
 * #254 unified all three on a shared clone-then-move shape):
 *
 *   - `auth: "none"` — anonymous HTTPS clone. Shell-mode (since
 *     #254): values are env-encoded (`ST_URL`, etc.) and the script
 *     references them double-quoted, so shell-meta in any value
 *     is inert.
 *
 *   - `auth: "pat"` — HTTPS clone authenticated by a personal access
 *     token. The PAT NEVER appears in argv (process listings), in the
 *     resulting `.git/config` / `remote.origin.url`, or in the output
 *     streamed to the modal. The clone itself authenticates through a
 *     `GIT_ASKPASS` shim in `/tmp` that reads the PAT from env
 *     (`ST_PAT`) and is shredded on exit.
 *
 *     The PAT DOES land on disk after the clone, on purpose — parity
 *     with SSH, whose key persists "so the user can git pull / git
 *     push later". Without it the clone works and every later `git
 *     fetch`/`push` (terminal or agent) has no credentials:
 *       • `<workspace>/.st/git-credentials` (0600, git's `store`
 *         format, written by `git credential approve` so the token is
 *         encoded by git itself). `.st/` self-ignores (`*`) and rides
 *         the workspace: kept on soft delete, purged on hard delete —
 *         same lifetime as `.st/ssh`. The clone's `.git/config` gets
 *         `credential.https://<host>.helper = store --file=…`: scoped
 *         to that host, holding a path, never the token.
 *       • github.com only: `gh auth login --with-token` (PAT on
 *         stdin) → `~/.config/gh/hosts.yml`, which the entrypoint
 *         symlinks to `<workspace>/.config/gh` — NOT self-ignored, so
 *         when the clone lands at the workspace root `/.config/gh/` is
 *         added to the clone's `.git/info/exclude` (local, never
 *         committed) to keep the token one `git add -A` further away.
 *         No `gh auth setup-git`: git is already covered above, and
 *         it would write `~/.gitconfig`, which lives in the container
 *         layer.
 *     Both are best-effort: the clone succeeded, so a failure here is
 *     a warning in the bootstrap log, never a failed session (e.g. a
 *     fine-grained token lacking a scope `gh` validates).
 *
 *   - `auth: "ssh"` — SSH clone with `git@host:path` URL. The user's
 *     private key is written to `~/.ssh/id_ed25519` (mode 0600), the
 *     known_hosts content (bundled defaults or a custom paste) is
 *     written to `~/.ssh/known_hosts`. `StrictHostKeyChecking=yes`
 *     is enforced so a hostile DNS / network can't trick the clone
 *     into trusting an attacker's host key. Both files PERSIST so
 *     the user can subsequently `git pull` / `git push` from the
 *     interactive shell without further setup.
 *
 * All three paths are bash-script-mode (multi-step setup + the
 * shared clone-into-temp + mv-into-target tail). User-supplied
 * values (URL, ref, target, depth) reach `git` as positional argv
 * inside the script — populated via env vars and expanded with bash
 * double-quoting — so a value that slipped past the schema's regex
 * still cannot become shell meta.
 *
 * The clone-then-move tail (#254) exists because entrypoint.sh
 * pre-seeds `/home/developer/workspace/.npm-global/` so the
 * workspace is non-empty by the time bootstrap runs; `git clone`
 * refuses non-empty targets directly. We clone into a fresh temp
 * dir, then move each entry into the workspace skip-on-conflict so
 * the entrypoint-seeded `.npm-global` survives.
 */

import type { DockerManager } from "../dockerManager.js";
import { logger } from "../logger.js";
import type { AuthInput, SessionConfigRecord } from "../sessionConfig.js";
import { decryptStoredAuth, KNOWN_HOSTS_DEFAULT } from "../sessionConfig.js";
import { KNOWN_HOSTS_DEFAULT_BUNDLE } from "./knownHosts.js";

/**
 * Path of the workspace bind mount inside the container. Mirrors the
 * value DockerManager uses on the spawn side. Hard-coded here rather
 * than imported because cloneRepo lives behind the streamExec
 * primitive — the path needs to land in the runner's argv, not in
 * the spawn config.
 */
const CONTAINER_WORKSPACE = "/home/developer/workspace";

/** Where the PAT is kept for later `git fetch`/`push` (see the header):
 *  under the workspace's self-ignored `.st/` state root (#377). */
export const PAT_CREDENTIAL_FILE = `${CONTAINER_WORKSPACE}/.st/git-credentials`;

/** Thrown when the auth blob is missing required fields at runtime
 *  (e.g. `repo.auth='pat'` but `auth.pat` not in the decrypted blob).
 *  The route's cross-field validation already blocks this on the
 *  wire, so seeing it here means a row landed via a path that
 *  bypassed `validateSessionConfig` (direct database write, partial-edit
 *  endpoint). */
export class CloneCredentialMissingError extends Error {
	constructor(authMode: string, missing: string) {
		super(`cloneRepo: auth='${authMode}' configured but ${missing} is missing from the auth blob`);
		this.name = "CloneCredentialMissingError";
	}
}

interface RunCloneRepoArgs {
	sessionId: string;
	config: SessionConfigRecord;
	docker: DockerManager;
	onOutput?: (chunk: string) => void;
	/** Abort signal threaded from the bootstrap runner's 10-min cap
	 *  (#191 PR 191b). Forwarded to streamExec; an in-flight clone
	 *  unblocks promptly when the timeout fires. */
	signal?: AbortSignal;
}

/**
 * Run the configured clone for `sessionId` and return its exit code.
 * Returns `{ exitCode: 0 }` and a no-op when no `repo` is configured.
 */
export async function runCloneRepo(args: RunCloneRepoArgs): Promise<{ exitCode: number }> {
	const { config, sessionId, docker, onOutput, signal } = args;
	const repo = config.repo;
	if (!repo) return { exitCode: 0 };

	const targetAbs = resolveTargetAbsPath(repo.target);
	const decrypted: AuthInput = config.auth ? decryptStoredAuth(config.auth) : {};

	logger.info(
		`[cloneRepo] session ${sessionId}: cloning ${repo.url} ` +
			`(auth=${repo.auth}, ref=${repo.ref ?? "<HEAD>"}, depth=${repo.depth ?? "full"}, target=${targetAbs})`,
	);

	if (repo.auth === "none") {
		// Switched from argv-mode to shell-mode (#254) so the clone path
		// can do "clone to temp, then move into target" — required when
		// the target is the workspace root, because entrypoint.sh
		// pre-seeds `/home/developer/workspace/.npm-global/` and
		// `git clone <url> /home/developer/workspace` refuses non-empty
		// targets. User values are env-encoded (`ST_URL`, `ST_REF`,
		// etc.) and the script references them quoted, so shell-meta
		// in any of them is inert — same security model as PAT/SSH.
		const env = noAuthEnv(repo);
		return docker.streamExec(
			sessionId,
			{
				cmd: ["bash", "-c", NOAUTH_CLONE_SCRIPT],
				env,
				workingDir: CONTAINER_WORKSPACE,
				signal,
			},
			onOutput,
		);
	}

	if (repo.auth === "pat") {
		if (decrypted.pat === undefined) {
			throw new CloneCredentialMissingError("pat", "auth.pat");
		}
		// User-supplied values land in env vars; the bash script
		// references them with double-quotes so shell-meta would be
		// inert even if it slipped past the schema's regex. The PAT
		// itself is in the env block too — visible to operators with
		// `docker inspect` but NOT in argv (host-side `ps`) or
		// in `.git/config` (workspace bind mount).
		const env = patEnv(decrypted.pat, repo);
		return docker.streamExec(
			sessionId,
			{
				cmd: ["bash", "-c", PAT_CLONE_SCRIPT],
				env,
				workingDir: CONTAINER_WORKSPACE,
				signal,
			},
			onOutput,
		);
	}

	// repo.auth === "ssh"
	if (decrypted.ssh === undefined) {
		throw new CloneCredentialMissingError("ssh", "auth.ssh");
	}
	const knownHostsContent =
		decrypted.ssh.knownHosts === KNOWN_HOSTS_DEFAULT
			? KNOWN_HOSTS_DEFAULT_BUNDLE
			: decrypted.ssh.knownHosts;
	const env = sshEnv(decrypted.ssh.privateKey, knownHostsContent, repo);
	return docker.streamExec(
		sessionId,
		{
			cmd: ["bash", "-c", SSH_CLONE_SCRIPT],
			env,
			workingDir: CONTAINER_WORKSPACE,
			signal,
		},
		onOutput,
	);
}

/**
 * Resolve the in-container clone target. `target === ""` (or undefined)
 * means clone into the workspace root.
 */
export function resolveTargetAbsPath(target: string | undefined): string {
	if (target === undefined || target === "") return CONTAINER_WORKSPACE;
	return `${CONTAINER_WORKSPACE}/${target}`;
}

/**
 * Build the argv array for an `auth: "none"` clone.
 *
 * No longer used by the runtime clone path (#254 switched no-auth to
 * shell-mode for the temp+move flow); kept for the unit-test that
 * pins the argv shape in case a future change adds an argv-mode
 * entry point or rolls back the shell move.
 */
export function buildCloneArgv(
	url: string,
	ref: string | undefined,
	depth: number | null | undefined,
	targetAbs: string,
): string[] {
	const argv: string[] = ["git", "clone"];
	if (ref !== undefined && ref.length > 0) {
		argv.push("--branch", ref);
	}
	if (depth !== null && depth !== undefined) {
		argv.push("--depth", String(depth));
	}
	argv.push("--", url, targetAbs);
	return argv;
}

/**
 * Env block for the no-auth clone (#254). Mirrors `patEnv` / `sshEnv`
 * minus the credential field — same env-encoded shape so a future
 * edit to the shared `CLONE_AND_MOVE_TAIL` script template doesn't
 * have to branch per auth mode.
 */
export function noAuthEnv(repo: {
	url: string;
	ref?: string;
	depth?: number | null;
	target?: string;
}): Record<string, string> {
	return {
		ST_URL: repo.url,
		ST_REF: repo.ref ?? "",
		ST_DEPTH: repo.depth != null ? String(repo.depth) : "",
		ST_TARGET_ABS: resolveTargetAbsPath(repo.target),
	};
}

/**
 * Env block for the PAT clone. The script reads each of these from
 * `$ST_*` so user-supplied values can never become shell tokens.
 *
 * Exported for the unit-test that pins the env shape — verifying the
 * PAT lands in the env (not argv) and that user values are
 * env-encoded rather than shell-interpolated.
 */
export function patEnv(
	pat: string,
	repo: { url: string; ref?: string; depth?: number | null; target?: string },
): Record<string, string> {
	return {
		ST_PAT: pat,
		ST_URL: repo.url,
		ST_REF: repo.ref ?? "",
		ST_DEPTH: repo.depth != null ? String(repo.depth) : "",
		ST_TARGET_ABS: resolveTargetAbsPath(repo.target),
		ST_WORKSPACE_ROOT: CONTAINER_WORKSPACE,
		ST_CRED_FILE: PAT_CREDENTIAL_FILE,
	};
}

/**
 * Env block for the SSH clone. Same env-only model as `patEnv`.
 *
 * `ST_SSH_KEY` is the plaintext private key (newline-terminated); the
 * script writes it to `~/.ssh/id_ed25519` with mode 0600. `ST_KNOWN_HOSTS`
 * is the resolved known_hosts content (bundle or paste); written to
 * `~/.ssh/known_hosts`.
 */
export function sshEnv(
	privateKey: string,
	knownHosts: string,
	repo: { url: string; ref?: string; depth?: number | null; target?: string },
): Record<string, string> {
	return {
		ST_SSH_KEY: privateKey,
		ST_KNOWN_HOSTS: knownHosts,
		ST_URL: repo.url,
		ST_REF: repo.ref ?? "",
		ST_DEPTH: repo.depth != null ? String(repo.depth) : "",
		ST_TARGET_ABS: resolveTargetAbsPath(repo.target),
	};
}

/**
 * Shared bash fragment that performs the clone-into-temp + move-into-target
 * step (#254). All three modes (no-auth / PAT / SSH) append this AFTER
 * their auth-setup bytes. `mv`-into-target (not `git clone <target>`)
 * because the entrypoint.sh pre-seeds .npm-global into the workspace,
 * which makes the workspace non-empty, which makes git refuse to clone
 * into it. Skip-on-conflict so any pre-existing entry (e.g. .npm-global)
 * survives untouched — a future workspace-side file collision yields a
 * warning + skipped move, not a hard fail.
 *
 * Caller MUST have already exported / set:
 *   ST_URL, ST_REF, ST_DEPTH, ST_TARGET_ABS, TMP_CLONE
 * and any auth-related env vars (GIT_ASKPASS, GIT_SSH_COMMAND, ...).
 * Caller is also responsible for installing the EXIT trap that cleans
 * up TMP_CLONE (and any auth temp files).
 */
const CLONE_AND_MOVE_TAIL = `ARGS=("git" "clone")
[ -n "$ST_REF" ] && ARGS+=("--branch" "$ST_REF")
[ -n "$ST_DEPTH" ] && ARGS+=("--depth" "$ST_DEPTH")
ARGS+=("--" "$ST_URL" "$TMP_CLONE/repo")
"\${ARGS[@]}"
mkdir -p "$ST_TARGET_ABS"
# dotglob picks up dotfiles (e.g. .git, .gitignore) so the cloned
# repo is complete inside the target. nullglob makes an empty
# repo (no entries at all) a no-op instead of expanding to the
# literal pattern.
shopt -s dotglob nullglob
for f in "$TMP_CLONE/repo"/*; do
  name="$(basename "$f")"
  if [ -e "$ST_TARGET_ABS/$name" ]; then
    # Skip rather than overwrite. The workspace already has the
    # entry (entrypoint-seeded .npm-global, or a future case where
    # a user pre-populated something) and silently clobbering would
    # destroy that data. Warn so the user sees it in the bootstrap
    # log.
    printf 'warning: skipping cloned entry %s — already exists in target\\n' "$name" >&2
  else
    mv "$f" "$ST_TARGET_ABS/"
  fi
done
`;

/**
 * Appended to the PAT clone after the move: keeps the PAT for later
 * `git fetch`/`push` and, on github.com, `gh` (see the file header for
 * where it lands and why). Every step is best-effort — the clone already
 * succeeded — and nothing here may print the token: `git credential
 * approve` prints nothing, and `gh`'s output is shown with the token
 * replaced. `set -e` does not apply inside an `if` condition, hence the
 * explicit `&&` chain.
 *
 * Reads `ST_PAT`, `ST_URL`, `ST_TARGET_ABS`, `ST_CRED_FILE` and
 * `ST_WORKSPACE_ROOT` from env (`patEnv`). Exported for the test that
 * runs it against a real git repository with a stub `gh`.
 */
export const PAT_PERSIST_FRAGMENT = `ST_HOST="\${ST_URL#https://}"
ST_HOST="\${ST_HOST%%/*}"
persist_git_credential() {
  local dir
  # git's credential protocol is line-based: a CR/LF inside the token
  # would inject fields (another host, another username).
  case "$ST_PAT" in *$'\\n'*|*$'\\r'*) return 1 ;; esac
  dir="$(dirname "$ST_CRED_FILE")" &&
  mkdir -p "$dir" &&
  # The entrypoint gives .st/ its \`*\` .gitignore; never rely on it here.
  { [ -e "$dir/.gitignore" ] || printf '*\\n' > "$dir/.gitignore"; } &&
  ( umask 077 && : >> "$ST_CRED_FILE" ) &&
  chmod 600 "$ST_CRED_FILE" &&
  printf 'protocol=https\\nhost=%s\\nusername=oauth2\\npassword=%s\\n\\n' "$ST_HOST" "$ST_PAT" |
    git -c credential.helper= -c "credential.helper=store --file=$ST_CRED_FILE" credential approve &&
  git -C "$ST_TARGET_ABS" config "credential.https://$ST_HOST.helper" "store --file=$ST_CRED_FILE"
}
if persist_git_credential; then
  printf 'saved the access token for git fetch/push to %s\\n' "$ST_HOST"
else
  printf 'warning: could not save the access token for later git fetch/push; the clone itself succeeded\\n' >&2
fi
if [ "$ST_HOST" = "github.com" ]; then
  if [ "$ST_TARGET_ABS" = "$ST_WORKSPACE_ROOT" ]; then
    # ~/.config/gh is <workspace>/.config/gh: inside this repo's tree.
    mkdir -p "$ST_TARGET_ABS/.git/info" &&
      printf '/.config/gh/\\n' >> "$ST_TARGET_ABS/.git/info/exclude" ||
      printf 'warning: could not exclude .config/gh/ from the repository\\n' >&2
  fi
  if ! command -v gh >/dev/null 2>&1; then
    printf 'warning: gh is not installed; gh stays logged out\\n' >&2
  elif GH_OUT="$(printf '%s' "$ST_PAT" | gh auth login --hostname github.com --with-token --insecure-storage 2>&1)"; then
    printf 'gh logged in to github.com with the access token\\n'
  else
    printf 'warning: gh auth login failed (gh stays logged out; git is unaffected): %s\\n' "\${GH_OUT//"$ST_PAT"/***}" >&2
  fi
fi
`;

/**
 * Bash script for PAT clone. All user-controlled values are read from
 * env vars and double-quoted at use, so shell-meta in any of them is
 * inert. The askpass file is shredded on exit (success OR fail) via
 * `trap … EXIT` so a process snooping `/tmp` doesn't find the PAT.
 *
 * Note the conditional `--branch` / `--depth` handling inside the
 * shared `CLONE_AND_MOVE_TAIL`: the variables are empty strings when
 * the user didn't configure them; the bash `[ -n ]` guards skip the
 * corresponding flag. Empty positional values would NOT be safe —
 * `git clone --branch ""` crashes — and the empty-string convention
 * is what `patEnv` produces.
 *
 * Also exported for the unit-test that pins the script shape so a
 * future edit doesn't accidentally drop the `set -e`, the cleanup
 * trap, or the temp+move tail.
 */
export const PAT_CLONE_SCRIPT = `set -e
# Cleanup runs on EXIT (success or fail) so the askpass file never
# survives the clone — the PAT it would print is gone with it. Same
# cleanup also drops the temp-clone dir (#254).
ASKPASS_PATH=$(mktemp /tmp/git-askpass-XXXXXXXX)
TMP_CLONE=$(mktemp -d /tmp/clone-XXXXXXXX)
cleanup() { rm -f "$ASKPASS_PATH"; rm -rf "$TMP_CLONE"; }
trap cleanup EXIT
cat > "$ASKPASS_PATH" <<'ASKPASS_EOF'
#!/bin/sh
case "$1" in
  Username*) printf 'oauth2\\n' ;;
  *) printf '%s\\n' "$ST_PAT" ;;
esac
ASKPASS_EOF
chmod 700 "$ASKPASS_PATH"
export GIT_ASKPASS="$ASKPASS_PATH"
# Refuse to ever drop into an interactive prompt — without this, a
# remote that doesn't accept the PAT would block the bootstrap on
# stdin. We want a clean non-zero exit code instead.
export GIT_TERMINAL_PROMPT=0
${CLONE_AND_MOVE_TAIL}${PAT_PERSIST_FRAGMENT}# Defensive unset AFTER the clone (NOT before — git invokes the
# askpass shim as a child process which reads $ST_PAT from its
# inherited env; unsetting before would break auth). PR #218 round
# 2 NIT — symmetry with SSH script's pre-clone unset (which is safe
# there because the key is already on disk by that point).
unset ST_PAT
`;

/**
 * Bash script for SSH clone. Persists the key + known_hosts to
 * `~/.ssh/` so the user can `git pull` / `git push` later without
 * re-supplying credentials. `StrictHostKeyChecking=yes` (the default
 * when known_hosts has matching entries) defends against a hostile
 * network swapping in an attacker's host key during the clone.
 *
 * Also exported for the unit-test that pins the script shape.
 */
export const SSH_CLONE_SCRIPT = `set -e
TMP_CLONE=$(mktemp -d /tmp/clone-XXXXXXXX)
trap 'rm -rf "$TMP_CLONE"' EXIT
mkdir -p ~/.ssh
chmod 700 ~/.ssh
# printf '%s' (no trailing \\n) so a key that already ends in \\n
# isn't double-newlined; ssh-keygen tolerates either, but the
# canonical form is exactly the bytes the user pasted.
printf '%s' "$ST_SSH_KEY" > ~/.ssh/id_ed25519
chmod 600 ~/.ssh/id_ed25519
printf '%s\\n' "$ST_KNOWN_HOSTS" > ~/.ssh/known_hosts
chmod 644 ~/.ssh/known_hosts
# Drop the secret env vars from the bash environment as soon as they
# land on disk so a child process started by git doesn't inherit
# them. (The docker exec env is what initially carried them; we
# can't unset that, but we can keep them out of the post-write
# scope.)
unset ST_SSH_KEY ST_KNOWN_HOSTS
# Enforce strict host-key checking explicitly. Without this, OpenSSH
# falls back to its 'ask' default — which behaves like rejection in a
# non-TTY context (\`Tty: false\` on the docker exec) but prompts in a
# TTY. The bot review of PR #215 round 1 caught this: the SSH JSDoc
# block claimed the protection without code-enforcing it. With the
# known_hosts file populated above, \`StrictHostKeyChecking=yes\` means
# "verify the server's host key against known_hosts; refuse on
# mismatch or absence". That's exactly the protection we want — a
# hostile DNS / network can't substitute its own host key during
# the clone.
export GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=yes"
${CLONE_AND_MOVE_TAIL}`;

/**
 * Bash script for the no-auth (public-repo) clone (#254). Same
 * temp+move shape as PAT/SSH — uses the shared CLONE_AND_MOVE_TAIL
 * so a future edit to the move logic propagates everywhere.
 *
 * Exported for the unit-test that pins the script shape.
 */
export const NOAUTH_CLONE_SCRIPT = `set -e
TMP_CLONE=$(mktemp -d /tmp/clone-XXXXXXXX)
trap 'rm -rf "$TMP_CLONE"' EXIT
# Same rationale as the PAT path: some "public" remotes still
# present a credential challenge (corporate git hosts, HTTP
# redirectors that wrap a private repo behind a public URL).
# Without GIT_TERMINAL_PROMPT=0, git would block on stdin
# indefinitely; the 10-minute bootstrap cap would be the only
# backstop. Refuse the prompt so we get a clean non-zero exit.
export GIT_TERMINAL_PROMPT=0
${CLONE_AND_MOVE_TAIL}`;
