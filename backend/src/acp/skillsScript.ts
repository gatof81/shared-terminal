/**
 * acp/skillsScript.ts — the fixed script that reads, installs and removes an
 * agent's skills INSIDE its container, as `developer` (acp/agentSkills.ts).
 * Run by `python3 -I -c` (no cwd or PYTHON* on its import path); every
 * operand positional; nothing becomes a shell word.
 *
 * Installing (#938, the person's own skills only):
 *   - git only from `https://github.com/<owner>/<repo>` (validated by the
 *     backend), one full commit id, no other configuration than its own:
 *     GIT_CONFIG_GLOBAL=/dev/null + GIT_CONFIG_NOSYSTEM (no `insteadOf`, no
 *     helper, no filter of the agent's), `--template=` (no hooks copied),
 *     core.hooksPath=/dev/null, https only, no redirects, no submodules,
 *     no prompt;
 *   - nothing is checked out and nothing of the repo runs: the tree is read
 *     with `ls-tree` and the files with `cat-file`, after a partial fetch of
 *     only the commit's trees and then only the folder's blobs (no lazy
 *     fetch is ever triggered: no command reads a blob before that fetch);
 *   - a symlink or a submodule in the folder refuses the whole skill; a file
 *     named like Shared Terminal's own marks refuses it too; caps on file
 *     count, each file and the total, checked before anything is written;
 *     every file the script creates is capped (RLIMIT_FSIZE), the pack too;
 *   - `include: text` copies only `.md` files and images; `all`, everything.
 *     A SKILL.md that runs commands itself (a `hooks` header, or `!` and a
 *     command in backticks: Claude Code runs those when the skill loads) is
 *     a script: named in the review, and `text` refuses it (`runs-commands`);
 *   - built in a staging directory beside the destination and renamed into
 *     place with renameat2(RENAME_NOREPLACE): an existing skill is never
 *     replaced, and a half-built one never shows under its name;
 *   - `.st-source.json` (repo, commit, path, include) is written inside it;
 *   - only `~/.claude/skills/<name>` is ever written: never settings.json,
 *     hooks or `~/.claude/agents`.
 *
 * Answers are one JSON line on stdout.
 */

/** Files a skill may have. */
export const SKILL_MAX_FILES = 300;
/** Bytes of one file. */
export const SKILL_MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Bytes of a whole skill. */
export const SKILL_MAX_TOTAL_BYTES = 10 * 1024 * 1024;
/** SKILL.md as shown (review, «Ver»). */
export const SKILL_MD_MAX_BYTES = 256 * 1024;
/** Shared Terminal's marks inside a skill directory: never taken from a repo. */
export const SKILL_MARK = ".st-managed";
export const SKILL_SOURCE = ".st-source.json";

export const SKILLS_SCRIPT = String.raw`
import base64, ctypes, hashlib, json, os, re, resource, secrets, shutil, stat, subprocess, sys, tempfile, time

MAX_FILES = ${SKILL_MAX_FILES}
MAX_FILE = ${SKILL_MAX_FILE_BYTES}
MAX_TOTAL = ${SKILL_MAX_TOTAL_BYTES}
MD_MAX = ${SKILL_MD_MAX_BYTES}
MARK = "${SKILL_MARK}"
SOURCE = "${SKILL_SOURCE}"
LIST_FILES_MAX = 500
# The whole list's files (its answer must fit the backend's read cap): past
# it, every further skill is listed with no files and \`filesTruncated\`.
LIST_TOTAL_FILES = 3000
SCRIPT_EXT = {".mjs", ".cjs", ".js", ".ts", ".mts", ".cts", ".sh", ".bash", ".zsh", ".fish", ".py",
              ".rb", ".pl", ".php", ".ps1", ".bat", ".cmd", ".exe", ".bin", ".so", ".jar", ".lua", ".go"}
TEXT_EXT = {".md", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
BAD_CHAR = re.compile(r"[\x00-\x1f\x7f]")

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

def is_script(path, mode):
    return bool(mode & 0o111) or os.path.splitext(path)[1].lower() in SCRIPT_EXT

def is_text(path):
    return os.path.splitext(path)[1].lower() in TEXT_EXT

def frontmatter(text):
    """description and disable-model-invocation of a SKILL.md's YAML header (simple key: value lines)."""
    meta = {}
    lines = text.split("\n")
    if not lines or lines[0].strip() != "---":
        return meta
    for line in lines[1:200]:
        if line.strip() == "---":
            break
        m = re.match(r"^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$", line)
        if m:
            v = m.group(2).strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                v = v[1:-1]
            meta[m.group(1).lower()] = v
    return meta

# What makes Claude Code run something from SKILL.md itself, text or not: a
# hooks key in its header, and dynamic context — run before the skill reaches
# the model, whether inline (an exclamation mark then a command in backticks)
# or as a fenced block whose opening fence is followed by an exclamation mark
# (both verified to run with Claude Code 2.1.326, 2026-12-05; a tilde fence
# is counted too, unverified, at worst a false "script"). Such a SKILL.md
# counts as a script.
INJECT_RE = re.compile(r"!\`[^\`\n]+\`|^[ \t]*(?:\`{3,}|~{3,})!", re.MULTILINE)

def skill_meta(md_bytes):
    text = md_bytes.decode("utf-8", "replace")
    meta = frontmatter(text)
    return dict(
        description=meta.get("description", "")[:1000],
        disableModelInvocation=meta.get("disable-model-invocation", "").lower() == "true",
        runsCommands="hooks" in meta or bool(INJECT_RE.search(text)),
    )

def open_root(root, create=False):
    """root as a directory fd, proved to be itself (no symlink on the way); None if missing."""
    try:
        real = os.path.realpath(root, strict=True)
    except FileNotFoundError:
        if not create:
            return None
        parent = os.path.dirname(root)
        if os.path.realpath(parent, strict=True) != parent:
            fail("unavailable")
        try:
            os.mkdir(root, 0o755)
        except FileExistsError:
            pass
        real = os.path.realpath(root, strict=True)
    except OSError:
        fail("unavailable")
    if real != root:
        fail("unavailable")
    return os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)

def read_small(dfd, name, limit):
    """(bytes ≤ limit, whole size) of a regular file under dfd, never through a link; None if absent."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dfd)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return None
        data = os.read(fd, limit)
        return data, st.st_size
    finally:
        os.close(fd)

def walk_skill(dfd, name, limit=LIST_FILES_MAX):
    """Files of a skill directory (never following a link): [(path, size, mode)], truncated."""
    files = []
    truncated = False
    for top, dirs, names, tfd in os.fwalk(name, dir_fd=dfd, follow_symlinks=False):
        dirs.sort()
        rel_top = os.path.relpath(top, name)
        for n in sorted(names):
            try:
                st = os.stat(n, dir_fd=tfd, follow_symlinks=False)
            except OSError:
                continue
            p = n if rel_top == "." else rel_top + "/" + n
            if len(files) >= limit:
                truncated = True
                continue
            files.append((p, st.st_size if stat.S_ISREG(st.st_mode) else 0, st.st_mode))
    return files, truncated

def describe(dfd, name, origin, limit=LIST_FILES_MAX):
    st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
    entry = dict(name=name, origin=origin)
    if stat.S_ISLNK(st.st_mode):
        entry.update(symlink=True, description="", disableModelInvocation=False, hasScripts=False, files=[])
        return entry
    if not stat.S_ISDIR(st.st_mode):
        return None
    sfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dfd)
    try:
        managed = read_small(sfd, MARK, 0) is not None
        md = read_small(sfd, "SKILL.md", 64 * 1024)
        src = read_small(sfd, SOURCE, 4096)
    finally:
        os.close(sfd)
    if origin == "own" and managed:
        entry["origin"] = "shared"
    entry.update(skill_meta(md[0]) if md else dict(description="", disableModelInvocation=False, runsCommands=False))
    entry["hasSkillMd"] = md is not None
    files, truncated = walk_skill(dfd, name, limit)
    shown = [(p, s, m) for p, s, m in files if p not in (MARK, SOURCE)]
    entry["files"] = [dict(path=p, size=s) for p, s, m in shown]
    entry["filesTruncated"] = truncated
    entry["hasScripts"] = entry.get("runsCommands", False) or any(is_script(p, m) and stat.S_ISREG(m) for p, s, m in shown)
    if src and entry["origin"] == "own":
        try:
            v = json.loads(src[0])
            if isinstance(v, dict):
                entry["source"] = {k: str(v[k]) for k in ("repo", "commit", "path", "include") if k in v}
                # Whether the commit was proved to be on a branch or tag of the repo at install
                # time (null: could not tell; absent from older files: null too).
                ob = v.get("onBranch")
                entry["source"]["onBranch"] = ob if isinstance(ob, bool) else None
        except ValueError:
            pass
    return entry

def op_list(own_root, project_root):
    skills = []
    budget = LIST_TOTAL_FILES
    for root, origin in ((own_root, "own"), (project_root, "project")):
        try:
            dfd = open_root(root)
        except Refuse:
            continue
        if dfd is None:
            continue
        try:
            for n in sorted(os.listdir(dfd)):
                if n.startswith("."):
                    continue
                try:
                    e = describe(dfd, n, origin, min(LIST_FILES_MAX, budget))
                    if e:
                        budget -= len(e.get("files", []))
                except OSError:
                    e = None
                if e:
                    skills.append(e)
        finally:
            os.close(dfd)
    out(ok=True, skills=skills)

def op_show(root, name):
    if not NAME_RE.match(name):
        fail("not-found")
    dfd = open_root(root)
    if dfd is None:
        fail("not-found")
    try:
        try:
            st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        except FileNotFoundError:
            fail("not-found")
        if not stat.S_ISDIR(st.st_mode):
            fail("not-found")
        sfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dfd)
        try:
            md = read_small(sfd, "SKILL.md", MD_MAX)
        finally:
            os.close(sfd)
        files, truncated = walk_skill(dfd, name)
    finally:
        os.close(dfd)
    out(ok=True, skillMd=(md[0].decode("utf-8", "replace") if md else None),
        skillMdTruncated=bool(md and md[1] > MD_MAX),
        files=[dict(path=p, size=s, script=is_script(p, m)) for p, s, m in files if p not in (MARK, SOURCE)],
        filesTruncated=truncated)

# ── install ─────────────────────────────────────────────────────────────────

def git_env(home):
    return {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": home,
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_ASKPASS": "/bin/false",
        "SSH_ASKPASS": "/bin/false",
        "GIT_PROTOCOL_FROM_USER": "0",
        "LC_ALL": "C",
    }

GIT_C = ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always",
         "-c", "http.followRedirects=false", "-c", "submodule.recurse=false", "-c", "core.fsmonitor=false",
         "-c", "credential.helper=", "-c", "fetch.negotiationAlgorithm=noop"]

def git(repo_dir, env, *args, input=None, timeout=90):
    r = subprocess.run(["git", "-C", repo_dir, *GIT_C, *args], env=env, input=input,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    return r

def reachable(rd, env, commit):
    """Is the commit on a branch or tag of THIS repo? GitHub serves by id any
    commit of the repo's whole fork network (and deleted ones): one that only a
    fork has would show this repo as its origin. True / False / None (could
    not tell: the history was too big or slow to fetch)."""
    r = git(rd, env, "ls-remote", "--heads", "--tags", "origin", timeout=60)
    if r.returncode != 0:
        return None
    if commit in {line.split("\t")[0] for line in r.stdout.decode().splitlines()}:
        return True
    # The branches' and tags' commits only (no trees, no blobs), then ancestry.
    try:
        r = git(rd, env, "fetch", "-q", "--filter=tree:0", "--no-tags", "--recurse-submodules=no",
                "origin", "+refs/heads/*:refs/st/heads/*", "+refs/tags/*:refs/st/tags/*", timeout=120)
    except subprocess.TimeoutExpired:
        return None
    if r.returncode != 0:
        return None
    r = git(rd, env, "for-each-ref", "--count=1", "--contains", commit, "refs/st/")
    if r.returncode != 0:
        return None
    return bool(r.stdout.strip())

def limit_files():
    # Every file this process and its children create: the pack, each blob.
    cap = MAX_TOTAL * 4 + (1 << 20)
    resource.setrlimit(resource.RLIMIT_FSIZE, (cap, cap))

libc = ctypes.CDLL(None, use_errno=True)
renameat2 = libc.renameat2
renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]

def write_tree(dfd, staging, items):
    """items: [(path, data, executable)] under staging (a new dir in dfd), every step relative to an fd."""
    os.mkdir(staging, 0o755, dir_fd=dfd)
    root = os.open(staging, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dfd)
    try:
        for path, data, executable in items:
            parts = path.split("/")
            cur = root
            opened = []
            try:
                for d in parts[:-1]:
                    try:
                        os.mkdir(d, 0o755, dir_fd=cur)
                    except FileExistsError:
                        pass
                    nxt = os.open(d, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=cur)
                    opened.append(nxt)
                    cur = nxt
                fd = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o755 if executable else 0o644, dir_fd=cur)
                try:
                    view = memoryview(data)
                    while view:
                        view = view[os.write(fd, view):]
                    os.fsync(fd)
                finally:
                    os.close(fd)
            finally:
                for f in opened:
                    os.close(f)
        os.fsync(root)
    finally:
        os.close(root)

def op_fetch(repo, commit, path, name, include, dry, dest):
    if not NAME_RE.match(name) or name.startswith(".st"):
        fail("invalid-name")
    limit_files()
    tmp = tempfile.mkdtemp(prefix="st-skill-", dir="/tmp")
    try:
        env = git_env(tmp)
        rd = os.path.join(tmp, "r")
        r = subprocess.run(["git", "init", "-q", "--template=", rd], env=env,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        if r.returncode != 0:
            fail("download-failed")
        if git(rd, env, "remote", "add", "origin", repo).returncode != 0:
            fail("download-failed")
        # Only the commit and its trees: no blob yet (nothing below reads one before the second fetch).
        r = git(rd, env, "fetch", "-q", "--depth", "1", "--filter=blob:none", "--no-tags",
                "--no-write-fetch-head", "--recurse-submodules=no", "origin", commit, timeout=120)
        if r.returncode != 0:
            fail("download-failed", detail=r.stderr.decode("utf-8", "replace")[-300:])
        r = git(rd, env, "rev-parse", "--verify", "--end-of-options", commit + "^{commit}")
        if r.returncode != 0 or r.stdout.decode().strip() != commit:
            fail("download-failed")
        on_branch = reachable(rd, env, commit)
        if on_branch is False and not dry:
            fail("not-in-repo")
        treeish = commit + (":" + path if path else "^{tree}")
        r = git(rd, env, "cat-file", "-t", "--end-of-options", treeish)
        if r.returncode != 0 or r.stdout.decode().strip() != "tree":
            fail("not-found")
        r = git(rd, env, "ls-tree", "-r", "-z", "--end-of-options", treeish)
        if r.returncode != 0:
            fail("download-failed")
        entries = []
        for rec in r.stdout.split(b"\0"):
            if not rec:
                continue
            meta, _, p = rec.partition(b"\t")
            mode, typ, oid = meta.decode().split(" ")
            try:
                p = p.decode("utf-8")
            except UnicodeDecodeError:
                fail("bad-name")
            entries.append((mode, typ, oid, p))
            if len(entries) > MAX_FILES:
                fail("too-many-files", limit=MAX_FILES)
        links = [p for m, t, o, p in entries if m == "120000"]
        if links:
            fail("symlink", paths=links[:20])
        subs = [p for m, t, o, p in entries if t != "blob"]
        if subs:
            fail("submodule", paths=subs[:20])
        for m, t, o, p in entries:
            base = p.rsplit("/", 1)[-1]
            if BAD_CHAR.search(p) or base in (MARK, SOURCE) or any(s in ("", ".", "..") for s in p.split("/")):
                fail("bad-name", paths=[p])
        if "SKILL.md" not in [p for m, t, o, p in entries]:
            fail("no-skill-md")
        oids = sorted({o for m, t, o, p in entries})
        if oids:
            r = git(rd, env, "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no",
                    "--filter=blob:none", "origin", *oids, timeout=120)
            if r.returncode != 0:
                fail("download-failed", detail=r.stderr.decode("utf-8", "replace")[-300:])
        # Sizes first (objects now local); then the bytes, only if within the caps.
        r = git(rd, env, "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)",
                input=("\n".join(oids) + "\n").encode())
        sizes = {}
        for line in r.stdout.decode().splitlines():
            o, typ, size = line.split(" ")
            if typ != "blob":
                fail("download-failed")
            sizes[o] = int(size)
        if r.returncode != 0 or set(sizes) != set(oids):
            fail("download-failed")
        files = []
        total = 0
        for m, t, o, p in sorted(entries, key=lambda e: e[3]):
            size = sizes[o]
            if size > MAX_FILE:
                fail("too-large", path=p, limit=MAX_FILE)
            total += size
            script = is_script(p, 0o755 if m == "100755" else 0o644)
            files.append(dict(path=p, size=size, script=script, text=is_text(p), oid=o, executable=m == "100755"))
        if total > MAX_TOTAL:
            fail("too-large", limit=MAX_TOTAL)
        def blob(o):
            b = git(rd, env, "cat-file", "blob", o)
            if b.returncode != 0 or len(b.stdout) != sizes[o]:
                fail("download-failed")
            return b.stdout
        md = blob(next(f["oid"] for f in files if f["path"] == "SKILL.md"))
        meta = skill_meta(md)
        if meta["runsCommands"]:
            next(f for f in files if f["path"] == "SKILL.md")["script"] = True
        dfd = open_root(dest, create=True)
        try:
            exists = True
            try:
                os.stat(name, dir_fd=dfd, follow_symlinks=False)
            except FileNotFoundError:
                exists = False
            review = dict(name=name, files=[{k: f[k] for k in ("path", "size", "script", "text")} for f in files],
                          totalBytes=total, scripts=[f["path"] for f in files if f["script"]],
                          skillMd=md[:MD_MAX].decode("utf-8", "replace"), skillMdTruncated=len(md) > MD_MAX,
                          exists=exists, onBranch=on_branch, **meta)
            if dry:
                out(ok=True, **review)
            if exists:
                fail("exists")
            # Only the text would still run what SKILL.md itself runs.
            if include == "text" and meta["runsCommands"]:
                fail("runs-commands")
            chosen = files if include == "all" else [f for f in files if f["text"]]
            items = [(f["path"], md if f["path"] == "SKILL.md" else blob(f["oid"]),
                      include == "all" and f["executable"]) for f in chosen]
            source = dict(repo=repo, commit=commit, path=path, include=include, onBranch=on_branch,
                          installedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
            items.append((SOURCE, (json.dumps(source) + "\n").encode(), False))
            staging = ".st-install-%s" % secrets.token_hex(8)
            try:
                write_tree(dfd, staging, items)
                if renameat2(dfd, os.fsencode(staging), dfd, os.fsencode(name), 1) != 0:
                    err = ctypes.get_errno()
                    fail("exists" if err in (17, 39) else "write-failed")
                staging = None
                os.fsync(dfd)
            finally:
                if staging is not None:
                    try:
                        shutil.rmtree(staging, dir_fd=dfd)
                    except OSError:
                        pass
            review["installed"] = [p for p, d, x in items if p != SOURCE]
            out(ok=True, **review)
        finally:
            os.close(dfd)
    except subprocess.TimeoutExpired:
        fail("download-failed", detail="timeout")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

def op_remove(root, name):
    if not NAME_RE.match(name):
        fail("not-found")
    dfd = open_root(root)
    if dfd is None:
        fail("not-found")
    try:
        try:
            st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        except FileNotFoundError:
            fail("not-found")
        if stat.S_ISLNK(st.st_mode):
            # A link the agent made: only the link goes, never what it points at.
            os.unlink(name, dir_fd=dfd)
            os.fsync(dfd)
            out(ok=True)
        if not stat.S_ISDIR(st.st_mode):
            fail("not-found")
        sfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dfd)
        try:
            managed = read_small(sfd, MARK, 0) is not None
        finally:
            os.close(sfd)
        if managed:
            fail("shared")
        shutil.rmtree(name, dir_fd=dfd)
        os.fsync(dfd)
        out(ok=True)
    finally:
        os.close(dfd)

try:
    mode, a = sys.argv[1], sys.argv[2:]
    if mode == "list":
        op_list(a[0], a[1])
    if mode == "show":
        op_show(a[0], a[1])
    if mode == "fetch":
        op_fetch(a[0], a[1], a[2], a[3], a[4], a[5] == "1", a[6])
    if mode == "remove":
        op_remove(a[0], a[1])
    fail("bad-mode")
except Refuse as r:
    out(ok=False, error=r.code, **r.extra)
`;
