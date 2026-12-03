/**
 * workspaceWrite.ts — Files writes (#895, Adenda 2): edit a workspace file
 * from the browser.
 *
 * WHERE it runs is the decision: INSIDE the session container, as
 * `developer`, through `DockerManager.execCapture` — never on the host. The
 * backend is root on the host and the workspace is the agent's: a host-side
 * write races every symlink the agent can plant (Node has no
 * openat/renameat2, and `O_NOFOLLOW` only guards the last component), with
 * root as the prize, and leaves files with the wrong owner. Inside the
 * container the worst a crafted path can do is what the agent can already
 * do there. Consequence: writing needs a running session (reads do not).
 *
 * The script is a fixed constant run by `python3 -I -c` (isolated: no cwd
 * or PYTHON* env on its import path, so a `hashlib.py` the agent leaves in
 * the workspace is never imported). Nothing a client sends becomes code or
 * a shell word: the root is the backend's, the path is one positional
 * argument, the content arrives on stdin.
 *
 * Two execs per write:
 *   1. `resolve`: the target's parent through `realpath` — where the
 *      container's kernel will really put the file. Outside the root ⇒
 *      `outside-workspace`; else the resolved root-relative path, which the
 *      backend checks against `isRestrictedPath` (a `docs -> .ssh` symlink
 *      makes `docs/x` resolve to `.ssh/x`).
 *   2. `write`, given that resolved path: the parent is resolved again and
 *      must still be the same (else `moved`, nothing written), then pinned
 *      as a directory fd; every later step is relative to that fd:
 *        - stdin must be exactly the length and sha256 given in argv — a
 *          stream cut short writes nothing;
 *        - the target must be a regular file, not a symlink;
 *        - temp file `O_CREAT|O_EXCL|O_NOFOLLOW` in the same directory,
 *          `fchmod` to the original's mode, `fsync`;
 *        - the target's sha256 against `baseHash` ⇒ `stale` with the
 *          current hash (never a silent overwrite);
 *        - `os.replace`, `fsync` of the directory.
 *      Accepted limit: between that last hash and the rename there is a
 *      window of microseconds in which an agent's write is lost — no
 *      compare-and-swap of content exists without locks the agent's tools
 *      don't take.
 *
 * Answers are one JSON line on stdout. No JSON (the exec was cut, the
 * container stopped, a timeout) is `outcome-unknown`: the file may or may
 * not have been replaced — the client must re-read before deciding. A
 * temp file a cut write leaves (`.st-edit-*.tmp`) is removed by a later
 * write in the same directory once it is ten minutes old.
 */

import { createHash } from "node:crypto";
import nodePath from "node:path";
import type { DockerManager } from "./dockerManager.js";
import { isRestrictedPath } from "./workspaceFiles.js";

export const CONTAINER_WORKSPACE = "/home/developer/workspace";
/** UTF-8 bytes a write accepts (the editor's cap, #895). */
export const WRITE_MAX_BYTES = 1024 * 1024;
const WRITE_TIMEOUT_MS = 30_000;
const SHA256_RE = /^[0-9a-f]{64}$/;

export const FS_WRITE_SCRIPT = String.raw`
import hashlib, json, os, secrets, stat, sys, time

def out(**k):
    sys.stdout.write(json.dumps(k) + "\n")
    sys.stdout.flush()
    sys.exit(0)

def fail(code, **k):
    out(ok=False, error=code, **k)

mode, root, rel = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    real_root = os.path.realpath(root, strict=True)
except OSError:
    fail("outside-workspace")
if real_root != root:
    fail("outside-workspace")
parts = rel.split("/")
name = parts[-1]
try:
    real_parent = os.path.realpath(os.path.join(root, *parts[:-1]), strict=True)
except FileNotFoundError:
    fail("not-found")
except OSError:
    fail("io-error")
if real_parent != real_root and not real_parent.startswith(real_root + "/"):
    fail("outside-workspace")
rel_parent = os.path.relpath(real_parent, real_root)
resolved = name if rel_parent == "." else rel_parent + "/" + name
if mode == "resolve":
    out(ok=True, rel=resolved)
if mode != "write":
    fail("bad-mode")

WRITE_MAX_BYTES = ${WRITE_MAX_BYTES}
expected, base_hash, length, content_hash = sys.argv[4], sys.argv[5], int(sys.argv[6]), sys.argv[7]
if resolved != expected:
    fail("moved")
data = sys.stdin.buffer.read(length + 1)
if len(data) != length or hashlib.sha256(data).hexdigest() != content_hash:
    fail("incomplete-input")

tmp = None
dfd = -1
try:
    dfd = os.open(real_parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    if os.readlink("/proc/self/fd/%d" % dfd) != real_parent:
        fail("moved")
    st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
    if stat.S_ISLNK(st.st_mode):
        fail("symlink")
    if not stat.S_ISREG(st.st_mode):
        fail("not-a-file")
    # Past the editor's cap no client can hold a valid baseHash of it (preview
    # gives none for a cut file): stale at once, without hashing gigabytes.
    if st.st_size > WRITE_MAX_BYTES:
        fail("stale")

    def current():
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=dfd)
        try:
            h = hashlib.sha256()
            while True:
                b = os.read(fd, 1 << 16)
                if not b:
                    break
                h.update(b)
            return h.hexdigest(), os.fstat(fd)
        finally:
            os.close(fd)

    # What a cut write left behind, once it is surely not a write in course.
    for e in os.scandir(dfd):
        if e.name.startswith(".st-edit-") and e.name.endswith(".tmp"):
            try:
                s = e.stat(follow_symlinks=False)
                if stat.S_ISREG(s.st_mode) and time.time() - s.st_mtime > 600:
                    os.unlink(e.name, dir_fd=dfd)
            except OSError:
                pass

    h, fst = current()
    if h != base_hash:
        fail("stale", sha256=h)
    tmp = ".st-edit-%s.tmp" % secrets.token_hex(8)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dfd)
    try:
        os.fchmod(fd, stat.S_IMODE(fst.st_mode))
        view = memoryview(data)
        while view:
            view = view[os.write(fd, view):]
        os.fsync(fd)
    finally:
        os.close(fd)
    h, _ = current()
    if h != base_hash:
        fail("stale", sha256=h)
    os.replace(tmp, name, src_dir_fd=dfd, dst_dir_fd=dfd)
    tmp = None
    os.fsync(dfd)
    st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
    out(ok=True, rel=resolved, sha256=content_hash, size=st.st_size, mtimeNs=str(st.st_mtime_ns))
except FileNotFoundError:
    fail("not-found")
except OSError as e:
    fail("io-error", errno=e.errno)
finally:
    if tmp is not None:
        try:
            os.unlink(tmp, dir_fd=dfd)
        except OSError:
            pass
`;

export type WriteErrorCode =
	| "outside-workspace"
	| "restricted"
	| "not-found"
	| "symlink"
	| "not-a-file"
	| "stale"
	| "moved"
	| "write-failed"
	| "outcome-unknown";

export class WorkspaceWriteError extends Error {
	constructor(
		readonly code: WriteErrorCode,
		readonly currentSha256?: string,
	) {
		super(code);
	}
}

export type WriteResult = { rel: string; sha256: string; size: number; mtime: string };

/**
 * A request's path as the write takes it: workspace-relative, normalised,
 * not the root, nothing climbing out. null = refused (400).
 */
export function normaliseWritePath(raw: string): string | null {
	const n = nodePath.posix.normalize(raw).replace(/\/+$/, "");
	if (n === "" || n === "." || n === ".." || n.startsWith("../") || n.startsWith("/")) return null;
	return n;
}

/** The container-side root of a write: the workspace or a work's worktree. */
export function containerRoot(work: string | undefined): string {
	return work ? `${CONTAINER_WORKSPACE}/.st/ctx/${work}` : CONTAINER_WORKSPACE;
}

type Exec = Pick<DockerManager, "execCapture">;

async function runScript(
	docker: Exec,
	sessionId: string,
	containerId: string,
	args: string[],
	stdin?: Buffer,
): Promise<Record<string, unknown> | null> {
	const r = await docker.execCapture(sessionId, ["python3", "-I", "-c", FS_WRITE_SCRIPT, ...args], {
		containerId,
		cwd: CONTAINER_WORKSPACE,
		maxBytes: 64 * 1024,
		timeoutMs: WRITE_TIMEOUT_MS,
		...(stdin ? { stdin } : {}),
	});
	if (r.exitCode !== 0 || r.timedOut || r.truncated) return null;
	const line = r.stdout.toString("utf8").trim().split("\n").pop() ?? "";
	try {
		const v = JSON.parse(line) as unknown;
		return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function refusal(v: Record<string, unknown>): WorkspaceWriteError {
	const code = String(v.error);
	if (code === "stale")
		return new WorkspaceWriteError(
			"stale",
			typeof v.sha256 === "string" && SHA256_RE.test(v.sha256) ? v.sha256 : undefined,
		);
	if (
		code === "outside-workspace" ||
		code === "not-found" ||
		code === "symlink" ||
		code === "not-a-file" ||
		code === "moved"
	)
		return new WorkspaceWriteError(code);
	// incomplete-input, io-error, bad-mode: refused before the rename.
	return new WorkspaceWriteError("write-failed");
}

/**
 * Replace a file's content if it still is `baseHash`. `rel` is already
 * normalised (`normaliseWritePath`) and not restricted as requested; the
 * resolved path is checked here. Throws WorkspaceWriteError, or the exec's
 * own error when the container could not be reached (nothing ran).
 */
export async function writeWorkspaceFile(
	docker: Exec,
	sessionId: string,
	containerId: string,
	opts: { rel: string; work?: string; content: Buffer; baseHash: string },
): Promise<WriteResult> {
	const root = containerRoot(opts.work);
	const resolved = await runScript(docker, sessionId, containerId, ["resolve", root, opts.rel]);
	// Resolving writes nothing: an unreadable answer here is a plain failure.
	if (!resolved) throw new WorkspaceWriteError("write-failed");
	if (resolved.ok !== true) throw refusal(resolved);
	const rel = String(resolved.rel);
	if (isRestrictedPath(rel)) throw new WorkspaceWriteError("restricted");

	const sha = createHash("sha256").update(opts.content).digest("hex");
	let v: Record<string, unknown> | null;
	try {
		v = await runScript(
			docker,
			sessionId,
			containerId,
			["write", root, opts.rel, rel, opts.baseHash, String(opts.content.length), sha],
			opts.content,
		);
	} catch {
		// The exec started (the resolve just ran) and then failed: the
		// write may or may not have happened.
		throw new WorkspaceWriteError("outcome-unknown");
	}
	if (!v) throw new WorkspaceWriteError("outcome-unknown");
	if (v.ok !== true) throw refusal(v);
	const ns = typeof v.mtimeNs === "string" && /^\d+$/.test(v.mtimeNs) ? BigInt(v.mtimeNs) : null;
	return {
		rel,
		sha256: sha,
		size: Number(v.size),
		mtime: ns === null ? new Date().toISOString() : new Date(Number(ns / 1_000_000n)).toISOString(),
	};
}
