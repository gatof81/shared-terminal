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
import { headsRestrictedPair, isRestrictedPath, RESTRICTED_DIR_PAIRS } from "./workspaceFiles.js";

export const CONTAINER_WORKSPACE = "/home/developer/workspace";
/** UTF-8 bytes a write accepts (the editor's cap, #895). */
export const WRITE_MAX_BYTES = 1024 * 1024;
/**
 * A file an upload may replace (#147: «Reemplazar»), and the upload's own
 * cap: an existing file up to this size gets its sha256 in the `exists`
 * refusal, which the replacing upload then sends back as its base.
 */
export const REPLACE_MAX_BYTES = 25 * 1024 * 1024;
const WRITE_TIMEOUT_MS = 30_000;
// A recursive delete of a big tree (a node_modules) takes longer than a write.
const DELETE_TREE_TIMEOUT_MS = 120_000;
const SHA256_RE = /^[0-9a-f]{64}$/;

export const FS_WRITE_SCRIPT = String.raw`
import ctypes, hashlib, json, os, secrets, shutil, stat, sys, time

REPLACE_MAX_BYTES = ${REPLACE_MAX_BYTES}
# Names a recursive delete refuses to take with it (the repo, Shared Terminal's state).
PROTECTED = {".git", ".st"}
# isRestrictedPath's two-segment rules ([".config", "gh"], …): a tree holding one is not deleted.
PAIRS = ${JSON.stringify(RESTRICTED_DIR_PAIRS)}

class Refuse(Exception):
    def __init__(self, code, **extra):
        super().__init__(code)
        self.code = code
        self.extra = extra

def fail(code, **k):
    raise Refuse(code, **k)

def out(**k):
    sys.stdout.write(json.dumps(k) + "\n")
    sys.stdout.flush()
    sys.exit(0)

def locate(rel):
    """(real parent, leaf name, root-relative resolved path); the leaf is never followed."""
    parts = rel.split("/")
    try:
        real_parent = os.path.realpath(os.path.join(root, *parts[:-1]), strict=True)
    except FileNotFoundError:
        fail("not-found")
    except OSError:
        fail("io-error")
    if real_parent != real_root and not real_parent.startswith(real_root + "/"):
        fail("outside-workspace")
    rel_parent = os.path.relpath(real_parent, real_root)
    return real_parent, parts[-1], parts[-1] if rel_parent == "." else rel_parent + "/" + parts[-1]

def pinned(rel, expected):
    """The parent as a directory fd, proved to be the one resolve reported."""
    real_parent, name, resolved = locate(rel)
    if resolved != expected:
        fail("moved")
    dfd = os.open(real_parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    if os.readlink("/proc/self/fd/%d" % dfd) != real_parent:
        os.close(dfd)
        fail("moved")
    return dfd, name, resolved

def stdin_exact(length, content_hash):
    data = sys.stdin.buffer.read(length + 1)
    if len(data) != length or hashlib.sha256(data).hexdigest() != content_hash:
        fail("incomplete-input")
    return data

def write_all(fd, data):
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]

def file_hash(dfd, name):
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

def op_write(rel, expected, base_hash, data, content_hash, max_bytes):
    dfd, name, resolved = pinned(rel, expected)
    tmp = None
    try:
        st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        if stat.S_ISLNK(st.st_mode):
            fail("symlink")
        if not stat.S_ISREG(st.st_mode):
            fail("not-a-file")
        # Past the caller's cap (the editor's 1 MiB, an upload's 25 MB) no client
        # can hold a valid baseHash of it (preview and an upload's "exists" give
        # none past it): stale at once, without hashing gigabytes.
        if st.st_size > max_bytes:
            fail("stale")

        def current():
            return file_hash(dfd, name)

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
            write_all(fd, data)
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
        return dict(rel=resolved, sha256=content_hash, size=st.st_size, mtimeNs=str(st.st_mtime_ns))
    finally:
        if tmp is not None:
            try:
                os.unlink(tmp, dir_fd=dfd)
            except OSError:
                pass
        os.close(dfd)

def op_create(rel, expected, kind, data, hash_existing):
    # A new file (content: empty, or an upload) or a new directory; never over anything.
    dfd, name, resolved = pinned(rel, expected)
    created = False
    try:
        if kind == "dir":
            os.mkdir(name, 0o777, dir_fd=dfd)
        else:
            # The umask (022) makes these 0644 / 0755, as the agent's own tools would.
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o666, dir_fd=dfd)
            created = True
            try:
                write_all(fd, data)
                os.fsync(fd)
            finally:
                os.close(fd)
            created = False
        os.fsync(dfd)
        return dict(rel=resolved)
    except FileExistsError:
        # An upload's name taken by a file it may replace: that file's sha256,
        # the base a replacing upload must send (never a link's target).
        if hash_existing and kind == "file":
            try:
                st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
                if stat.S_ISREG(st.st_mode) and st.st_size <= REPLACE_MAX_BYTES:
                    fail("exists", sha256=file_hash(dfd, name)[0])
            except OSError:
                pass
        fail("exists")
    finally:
        # A file this call created and could not fill: removed (never one that existed).
        if created:
            try:
                os.unlink(name, dir_fd=dfd)
            except OSError:
                pass
        os.close(dfd)

libc = ctypes.CDLL(None, use_errno=True)
renameat2 = libc.renameat2
renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]

def op_rename(src_rel, dst_rel, src_expected, dst_expected):
    # renameat2(RENAME_NOREPLACE): atomic, and never over an existing entry.
    sfd, sname, sres = pinned(src_rel, src_expected)
    try:
        dfd, dname, dres = pinned(dst_rel, dst_expected)
        try:
            os.stat(sname, dir_fd=sfd, follow_symlinks=False)
            if renameat2(sfd, os.fsencode(sname), dfd, os.fsencode(dname), 1) != 0:
                err = ctypes.get_errno()
                if err in (17, 39):  # EEXIST, ENOTEMPTY
                    fail("exists")
                if err == 2:  # ENOENT
                    fail("not-found")
                if err == 22:  # EINVAL: a directory into its own subtree
                    fail("invalid")
                fail("io-error", errno=err)
            os.fsync(sfd)
            os.fsync(dfd)
            return dict(rel=sres, to=dres)
        finally:
            os.close(dfd)
    finally:
        os.close(sfd)

def op_delete(rel, expected, recursive):
    dfd, name, resolved = pinned(rel, expected)
    try:
        st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        if not stat.S_ISDIR(st.st_mode):
            # A file, or a symlink itself (never what it points at).
            os.unlink(name, dir_fd=dfd)
        elif not recursive:
            try:
                os.rmdir(name, dir_fd=dfd)
            except OSError as e:
                if e.errno == 39:
                    fail("not-empty")
                raise
        else:
            # Walked by fds without following links (as rmtree does): refused whole
            # when anything protected or restricted is inside, before the first unlink.
            for top, dirs, files, _fd in os.fwalk(name, dir_fd=dfd, follow_symlinks=False):
                names = [n.lower() for n in dirs + files]
                if any(n in PROTECTED for n in names):
                    fail("protected")
                head = os.path.basename(top).lower()
                if any(head == a and b in names for a, b in PAIRS):
                    fail("restricted")
            shutil.rmtree(name, dir_fd=dfd)
        os.fsync(dfd)
        return dict(rel=resolved)
    finally:
        os.close(dfd)

def run_one(f, *args):
    """Refuse and OSError as a refusal code: what a batch records per item."""
    try:
        return f(*args)
    except FileNotFoundError:
        fail("not-found")
    except Refuse:
        raise
    except OSError as e:
        fail("io-error", errno=e.errno)

try:
    mode, root = sys.argv[1], sys.argv[2]
    try:
        real_root = os.path.realpath(root, strict=True)
    except OSError:
        fail("outside-workspace")
    if real_root != root:
        fail("outside-workspace")
    a = sys.argv[3:]
    if mode == "resolve":
        out(ok=True, rels=[locate(r)[2] for r in a])
    if mode == "resolveEach":
        # A batch's paths, each on its own: one that can't resolve is that item's refusal.
        rels = []
        for r in a:
            try:
                rels.append(locate(r)[2])
            except Refuse as x:
                rels.append({"error": x.code})
        out(ok=True, rels=rels)
    if mode == "write":
        data = stdin_exact(int(a[3]), a[4])
        out(ok=True, **run_one(op_write, a[0], a[1], a[2], data, a[4], min(int(a[5]), REPLACE_MAX_BYTES)))
    if mode == "create":
        data = stdin_exact(int(a[3]), a[4])
        out(ok=True, **run_one(op_create, a[0], a[1], a[2], data, a[5:6] == ["hash"]))
    if mode == "rename":
        out(ok=True, **run_one(op_rename, a[0], a[1], a[2], a[3]))
    if mode == "delete":
        out(ok=True, **run_one(op_delete, a[0], a[1], a[2] == "1"))
    if mode == "batch":
        # One run for the whole batch (#895 phase 2): the items on stdin as JSON,
        # each done or refused on its own; a refusal never stops the rest.
        items = json.loads(stdin_exact(int(a[0]), a[1]))
        done, skipped = [], []
        for it in items:
            try:
                if it["op"] == "move":
                    run_one(op_rename, it["rel"], it["to"], it["expected"], it["toExpected"])
                else:
                    run_one(op_delete, it["rel"], it["expected"], True)
                done.append(it["rel"])
            except Refuse as r:
                skipped.append(dict(rel=it["rel"], reason=r.code))
        out(ok=True, done=done, skipped=skipped)
    fail("bad-mode")
except Refuse as r:
    out(ok=False, error=r.code, **r.extra)
`;

export type WriteErrorCode =
	| "outside-workspace"
	| "restricted"
	| "not-found"
	| "symlink"
	| "not-a-file"
	| "stale"
	| "moved"
	| "exists"
	| "not-empty"
	| "protected"
	| "invalid"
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
/**
 * Where a write goes: the session, its container and, for a work, the work's
 * id. `root`: another container-side directory (an agent's Claude state,
 * acp/agentDisk.ts) — a fixed path of the backend's, never a client's.
 */
export type WriteTarget = {
	docker: Exec;
	sessionId: string;
	containerId: string;
	work?: string;
	root?: string;
};

async function runScript(
	t: WriteTarget,
	args: string[],
	stdin?: Buffer,
	timeoutMs = WRITE_TIMEOUT_MS,
): Promise<Record<string, unknown> | null> {
	const r = await t.docker.execCapture(
		t.sessionId,
		[
			"python3",
			"-I",
			"-c",
			FS_WRITE_SCRIPT,
			args[0] as string,
			t.root ?? containerRoot(t.work),
			...args.slice(1),
		],
		{
			containerId: t.containerId,
			cwd: CONTAINER_WORKSPACE,
			maxBytes: 64 * 1024,
			timeoutMs,
			...(stdin ? { stdin } : {}),
		},
	);
	if (r.exitCode !== 0 || r.timedOut || r.truncated) return null;
	const line = r.stdout.toString("utf8").trim().split("\n").pop() ?? "";
	try {
		const v = JSON.parse(line) as unknown;
		return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

const PASSED_THROUGH = new Set<WriteErrorCode>([
	"outside-workspace",
	// A recursive delete whose tree holds a restricted pair (`proj/.config/gh`).
	"restricted",
	"not-found",
	"symlink",
	"not-a-file",
	"moved",
	"exists",
	"not-empty",
	"protected",
	"invalid",
]);

function refusal(v: Record<string, unknown>): WorkspaceWriteError {
	const code = String(v.error) as WriteErrorCode;
	// The file there now: what a stale write or a taken upload name carries.
	if (code === "stale" || code === "exists")
		return new WorkspaceWriteError(
			code,
			typeof v.sha256 === "string" && SHA256_RE.test(v.sha256) ? v.sha256 : undefined,
		);
	if (PASSED_THROUGH.has(code)) return new WorkspaceWriteError(code);
	// incomplete-input, io-error, bad-mode: refused before anything changed —
	// except an io-error half way through a recursive delete, which the
	// client sees by listing again.
	return new WorkspaceWriteError("write-failed");
}

/**
 * Step 1 of every write: where the container's kernel really puts each
 * path (the parent through realpath, the leaf as named), each checked
 * against the denylist. Resolving changes nothing, so an unreadable answer
 * here is a plain failure.
 */
async function resolveAll(t: WriteTarget, rels: string[]): Promise<string[]> {
	const v = await runScript(t, ["resolve", ...rels]);
	if (!v) throw new WorkspaceWriteError("write-failed");
	if (v.ok !== true) throw refusal(v);
	const out = Array.isArray(v.rels) ? v.rels.map(String) : [];
	if (out.length !== rels.length) throw new WorkspaceWriteError("write-failed");
	if (out.some((r) => isRestrictedPath(r))) throw new WorkspaceWriteError("restricted");
	return out;
}

/** Step 2: the change itself. No readable answer = it may or may not have happened. */
async function change(
	t: WriteTarget,
	args: string[],
	stdin?: Buffer,
	timeoutMs?: number,
): Promise<Record<string, unknown>> {
	let v: Record<string, unknown> | null;
	try {
		v = await runScript(t, args, stdin, timeoutMs);
	} catch {
		throw new WorkspaceWriteError("outcome-unknown");
	}
	if (!v) throw new WorkspaceWriteError("outcome-unknown");
	if (v.ok !== true) throw refusal(v);
	return v;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * Replace a file's content if it still is `baseHash`. `rel` is already
 * normalised (`normaliseWritePath`) and not restricted as requested; the
 * resolved path is checked here. `maxBytes`: the largest file the caller
 * could have hashed (the editor's WRITE_MAX_BYTES by default, an upload's
 * REPLACE_MAX_BYTES); a bigger one is `stale` at once. Throws
 * WorkspaceWriteError, or the exec's own error when the container could not
 * be reached (nothing ran).
 */
export async function writeWorkspaceFile(
	t: WriteTarget,
	opts: { rel: string; content: Buffer; baseHash: string; maxBytes?: number },
): Promise<WriteResult> {
	const [rel] = (await resolveAll(t, [opts.rel])) as [string];
	const sha = sha256(opts.content);
	const max = Math.min(opts.maxBytes ?? WRITE_MAX_BYTES, REPLACE_MAX_BYTES);
	const v = await change(
		t,
		["write", opts.rel, rel, opts.baseHash, String(opts.content.length), sha, String(max)],
		opts.content,
	);
	const ns = typeof v.mtimeNs === "string" && /^\d+$/.test(v.mtimeNs) ? BigInt(v.mtimeNs) : null;
	return {
		rel,
		sha256: sha,
		size: Number(v.size),
		mtime: ns === null ? new Date().toISOString() : new Date(Number(ns / 1_000_000n)).toISOString(),
	};
}

/**
 * A new file (empty, or `content` — an upload) or directory; `exists` if
 * anything is there — with, for an upload (`hashExisting`), the sha256 of
 * the regular file there when it is at most REPLACE_MAX_BYTES (`currentSha256`).
 */
export async function createWorkspaceEntry(
	t: WriteTarget,
	opts: { rel: string; kind: "file" | "dir"; content?: Buffer; hashExisting?: boolean },
): Promise<{ rel: string }> {
	const [rel] = (await resolveAll(t, [opts.rel])) as [string];
	const content = opts.kind === "file" ? (opts.content ?? Buffer.alloc(0)) : Buffer.alloc(0);
	await change(
		t,
		[
			"create",
			opts.rel,
			rel,
			opts.kind,
			String(content.length),
			sha256(content),
			...(opts.hashExisting ? ["hash"] : []),
		],
		content,
	);
	return { rel };
}

/** Rename or move inside the same root, never over an existing entry (renameat2 NOREPLACE). */
export async function renameWorkspaceEntry(
	t: WriteTarget,
	opts: { from: string; to: string },
): Promise<{ from: string; to: string }> {
	const [from, to] = (await resolveAll(t, [opts.from, opts.to])) as [string, string];
	if (headsRestrictedPair(from)) throw new WorkspaceWriteError("restricted");
	await change(t, ["rename", opts.from, opts.to, from, to]);
	return { from, to };
}

/**
 * Delete a file, a symlink (itself), an empty directory, or — with
 * `recursive` — a tree, refused whole (`protected`) when it holds a `.git`
 * or `.st` anywhere.
 */
export async function deleteWorkspaceEntry(
	t: WriteTarget,
	opts: { rel: string; recursive: boolean },
): Promise<{ rel: string }> {
	const [rel] = (await resolveAll(t, [opts.rel])) as [string];
	if (opts.recursive && headsRestrictedPair(rel)) throw new WorkspaceWriteError("restricted");
	await change(
		t,
		["delete", opts.rel, rel, opts.recursive ? "1" : "0"],
		undefined,
		opts.recursive ? DELETE_TREE_TIMEOUT_MS : WRITE_TIMEOUT_MS,
	);
	return { rel };
}

// ── Batches (#895 phase 2) ──────────────────────────────────────────────────

/** Items per batch request (`400 too-many` above). */
export const BATCH_MAX_ITEMS = 200;

export type BatchReason =
	| "exists"
	| "restricted"
	| "not-found"
	| "into-self"
	| "contains-protected"
	| "outside-workspace"
	/** Any other refusal (the parent moved, an I/O error): the client says «No se pudo». */
	| "failed";

export type BatchResult = { done: string[]; skipped: { path: string; reason: BatchReason }[] };

function batchReason(code: string): BatchReason {
	if (code === "invalid") return "into-self";
	if (code === "protected") return "contains-protected";
	if (
		code === "exists" ||
		code === "restricted" ||
		code === "not-found" ||
		code === "outside-workspace"
	)
		return code;
	return "failed";
}

/**
 * Move (into the folder `to`, "" = the root) or delete — recursively, as the
 * UI confirms — several entries in ONE run of the script: each item is
 * resolved and checked on its own and a refusal never stops the rest. The
 * same rules as the single routes: the denylist on what was asked and what
 * resolved (both sides of a move), the head of a restricted pair never
 * moved or deleted, a tree holding `.git`/`.st`/a pair never deleted, a move
 * never over an entry nor across roots. `paths` are normalised and unique.
 * The batch as a whole is `outcome-unknown` when its answer can't be read.
 */
export async function batchWorkspace(
	t: WriteTarget,
	opts: { op: "move" | "delete"; paths: string[]; to?: string },
): Promise<BatchResult> {
	const skipped: BatchResult["skipped"] = [];
	const dest = (rel: string) => {
		const base = rel.split("/").pop() as string;
		return opts.to ? `${opts.to}/${base}` : base;
	};
	// The cheap refusals first: what is asked restricted never reaches the container.
	const asked = opts.paths.filter((p) => {
		const bad =
			isRestrictedPath(p) ||
			headsRestrictedPair(p) ||
			(opts.op === "move" && isRestrictedPath(dest(p)));
		if (bad) skipped.push({ path: p, reason: "restricted" });
		return !bad;
	});
	if (asked.length === 0) return { done: [], skipped };
	const toResolve = opts.op === "move" ? [...asked, ...asked.map(dest)] : asked;
	const v = await runScript(t, ["resolveEach", ...toResolve]);
	if (!v || v.ok !== true || !Array.isArray(v.rels) || v.rels.length !== toResolve.length) {
		if (v && v.ok !== true) throw refusal(v);
		throw new WorkspaceWriteError("write-failed");
	}
	const rels = v.rels as Array<string | { error: string }>;
	const items: Record<string, string>[] = [];
	asked.forEach((p, i) => {
		const src = rels[i];
		const dst = opts.op === "move" ? rels[asked.length + i] : undefined;
		for (const r of [src, dst]) {
			if (r !== undefined && typeof r !== "string") {
				skipped.push({ path: p, reason: batchReason(String(r.error)) });
				return;
			}
		}
		const s = src as string;
		const d = dst as string | undefined;
		if (isRestrictedPath(s) || headsRestrictedPair(s) || (d !== undefined && isRestrictedPath(d))) {
			skipped.push({ path: p, reason: "restricted" });
			return;
		}
		items.push(
			d === undefined
				? { op: "delete", rel: p, expected: s }
				: { op: "move", rel: p, expected: s, to: dest(p), toExpected: d },
		);
	});
	if (items.length === 0) return { done: [], skipped };
	const body = Buffer.from(JSON.stringify(items), "utf8");
	const r = await change(
		t,
		["batch", String(body.length), sha256(body)],
		body,
		DELETE_TREE_TIMEOUT_MS,
	);
	const done = Array.isArray(r.done) ? r.done.map(String) : [];
	for (const x of Array.isArray(r.skipped)
		? (r.skipped as { rel: unknown; reason: unknown }[])
		: [])
		skipped.push({ path: String(x.rel), reason: batchReason(String(x.reason)) });
	return { done, skipped };
}
