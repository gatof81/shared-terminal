// The main checkout's sync (#1706): the agent's workspace (AGENT_CWD), where
// every conversation outside a work runs, follows the project's reference
// branch (#1710: the one named in Ajustes del proyecto, else the remote's
// default) by fast-forward only, and only when nothing can be lost. No branch
// moves but the reference one when the main checkout is on it (detached:
// none); a checkout on another branch is never switched, and a work's
// worktree and branch are never touched.
// Apart from runner.mjs so a test can run it against real git repos.
//
// Two locks, files under the agent's runner state (shared by its slots):
// - SYNC_LOCK covers the WHOLE sync (the state file read, the fetch, the
//   checks, the advance, the state file written): one slot at a time. A slot
//   that finds it taken waits for it to be free and takes that sync's outcome
//   as its own — two sessions opened at once both start on the synced checkout.
// - TURN_LOCK: every message in the main checkout holds it SHARED from before
//   its session is opened until it ends (the runner's checkoutTurn); the checks
//   and the merge take it EXCLUSIVE without waiting, so the checkout never
//   moves under a turn, nor under a session's resume, of another conversation.
// flock(1) (util-linux, in the session image): a lock held by a process that
// dies is released by the kernel, so a killed runner leaves nothing stuck.
import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

// The reference's one resolution (#1710), shared with the backend's works.ts.
export const REFERENCE = readFileSync(new URL("./reference.sh", import.meta.url), "utf8");

export const SYNC_LOCK = "checkout.sync.lock";
export const TURN_LOCK = "checkout.turn.lock";
export const STATE_FILE = "checkout.json";

// $1 = state dir (the turn lock), $2 = 1 to fetch first (`failed`: no fetch,
// the last one failed — #1734), $3 = the fetch's bound in seconds, $4 = the
// project's reference branch ('' = the remote's default). Run with cwd = the
// main checkout, under SYNC_LOCK. Prints key=value lines; never changes
// anything but HEAD's branch (and its files) by `git merge --ff-only`, and the
// remote-tracking refs by the fetch. Hooks off for the merge: nobody is there
// to watch a post-merge hook. `--no-optional-locks`: a diff here never takes
// index.lock for its opportunistic refresh (another git of the agent may run).
// The lock's descriptor is closed for fetch and merge, and their automatic
// gc/maintenance is off: a git that detaches into the background would
// inherit it and hold the checkout locked long after the sync.
// Every path the target adds is checked against what is on disk BEFORE the
// merge: an ignored file there is overwritten by git without a word, so git's
// own refusal (it covers untracked files, not ignored ones) is not relied
// upon. A path collides when it exists in any form (file, directory, link), or
// when one of its parents is not a directory, and HEAD does not track it. A
// name git quotes (a newline, a quote) is taken as a collision, unchecked.
//
// A fetch cut by its bound (#1735): timeout kills git and its index-pack, which
// leaves its half-received pack as objects/pack/tmp_pack_* — nothing removes it
// with gc off, and every attempt starts over and leaves another. So, after a
// cut, the tmp_pack_* that were not there before it are removed; never gc or
// prune. A git of the agent's own fetching in the same instant would lose its
// temporary pack too and fail (it is retried); one that was there before stays.
const SYNC_BODY = String.raw`dir=$1 fetch=$2 fetch_s=$3 named=$4
top=$(git rev-parse --show-toplevel 2>/dev/null)
[ -n "$top" ] && [ "$top" = "$(pwd -P)" ] || { echo state=not-repo; exit 0; }
if ! git remote get-url origin >/dev/null 2>&1; then echo state=unknown; echo reason=no-origin; exit 0; fi
if [ "$fetch" = 1 ]; then
	packs=$(git rev-parse --git-path objects/pack)
	before=$(ls -A "$packs" 2>/dev/null | grep '^tmp_pack_')
	timeout "$fetch_s" git -c gc.auto=0 -c maintenance.auto=false fetch --quiet origin >/dev/null 2>&1
	rc=$?
	if [ "$rc" = 0 ]; then echo fetch=ok; else
		echo fetch=failed; fetch=failed
		if [ "$rc" = 124 ]; then
			echo reason=fetch-timeout
			for f in "$packs"/tmp_pack_*; do
				[ -f "$f" ] || continue
				printf '%s\n' "$before" | grep -qxF -- "$(basename -- "$f")" || rm -f -- "$f"
			done
		fi
	fi
fi
[ -n "$named" ] && echo "named=$named"
if ! reference "$named"; then
	echo state=unknown
	if [ -n "$named" ]; then echo "default=$named"; echo reason=no-reference; else echo reason=no-origin-head; fi
	exit 0
fi
default=$reference
echo "default=$default"
target=$(git rev-parse --verify --quiet "$ref^{commit}")
echo "target=$target"
head=$(git rev-parse --verify --quiet HEAD) || { echo state=unknown; echo reason=no-head; exit 0; }
echo "head=$head"
behind=$(git rev-list --count "HEAD..$target")
echo "behind=$behind"
# A failed fetch keeps everything as it is, and is never "al día": the target may be stale.
[ "$fetch" = failed ] && { echo state=fetch-error; exit 0; }
# On another branch (#1710's inventory: a checkout on main in a project whose
# reference is develop): never touched nor switched, and said even when it is
# not behind, so the person knows which checkout to move by hand.
branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null)
if [ -n "$branch" ] && [ "$branch" != "$default" ]; then
	echo "reason=other-branch"; echo "branch=$branch"
	if [ "$behind" = 0 ]; then echo state=current; else echo state=behind; fi
	exit 0
fi
[ "$behind" = 0 ] && { echo state=current; exit 0; }
echo state=behind
git merge-base --is-ancestor HEAD "$target" || { echo reason=diverged; exit 0; }
exec 8>"$dir/${TURN_LOCK}"
flock -n 8 || { echo reason=turn; exit 0; }
gd=$(git rev-parse --absolute-git-dir)
for f in index.lock MERGE_HEAD rebase-merge rebase-apply CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
	[ -e "$gd/$f" ] && { echo reason=operation; echo "operation=$f"; exit 0; }
done
git --no-optional-locks diff --cached --quiet || { echo reason=index; exit 0; }
git --no-optional-locks diff --quiet || { echo reason=dirty; exit 0; }
hit=$(git -c core.quotePath=false diff --name-only --no-renames --diff-filter=A HEAD "$target" | while IFS= read -r p; do
	case $p in '"'*) echo "$p"; break ;; esac
	q=$p
	while [ "$q" != . ]; do
		if [ -L "$q" ] || { [ -e "$q" ] && { [ "$q" = "$p" ] || [ ! -d "$q" ]; }; }; then
			git cat-file -e "HEAD:$q" 2>/dev/null || { echo "$q"; break 2; }
		fi
		q=$(dirname -- "$q")
	done
done)
[ -n "$hit" ] && { echo reason=untracked; printf 'path=%s\n' "$hit" | head -1; exit 0; }
if out=$(git -c core.hooksPath=/dev/null -c gc.auto=0 -c maintenance.auto=false merge --ff-only --quiet "$target" 2>&1 8>&-); then
	echo state=updated
	echo "head=$(git rev-parse HEAD)"
	echo behind=0
else
	echo reason=refused
	printf 'detail=%s\n' "$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)"
fi`;
export const SYNC = REFERENCE + SYNC_BODY;

/** The script's lines as an object (a key repeated: the last one). */
export function parse(stdout) {
	const r = {};
	for (const l of String(stdout).split("\n")) {
		const i = l.indexOf("=");
		if (i > 0) r[l.slice(0, i)] = l.slice(i + 1);
	}
	return r;
}

// The fetch's bound (#1735): a big delta on a slow link took 51 s in #1707's lab;
// the whole script gets a minute more (its checks), and a slot waiting on
// another's sync waits longer than that (check's waitS).
export const FETCH_S = 120;

/** Runs the script in `cwd` (the caller holds SYNC_LOCK); resolves the parsed lines, never rejects. */
export function runScript(cwd, stateDir, fetch, fetchS = FETCH_S, named = "") {
	return new Promise((resolve) => {
		execFile("sh", ["-c", SYNC, "sh", stateDir, String(fetch), String(fetchS), named], { cwd, timeout: (fetchS + 60) * 1000 }, (err, stdout, stderr) => {
			const r = parse(stdout);
			if (err && !r.state) resolve({ state: "unknown", reason: "check-failed", detail: String(stderr || err.message).trim().slice(0, 300) });
			else resolve(r);
		});
	});
}

const BUSY = 75; // flock's exit code when the lock is taken (-E)

/**
 * A lock of `stateDir`, held until `release()` (which resolves once it is
 * free) or the runner's death: the holder's stdin is the runner's pipe, so
 * the lock is never left to a process of its own. `waitS` 0: never waits.
 * Resolves `{held, busy}` — busy: another holds it; neither: flock did not run.
 */
export function hold(stateDir, file, { shared = false, waitS = 0 } = {}) {
	return new Promise((resolve) => {
		const args = [shared ? "-s" : "-x", ...(waitS > 0 ? ["-w", String(waitS)] : ["-n"]), "-E", String(BUSY), `${stateDir}/${file}`];
		let p;
		try {
			p = spawn("flock", [...args, "sh", "-c", "echo held; exec cat >/dev/null"], { stdio: ["pipe", "pipe", "ignore"] });
		} catch {
			return resolve({ held: false, busy: false, release: async () => {} });
		}
		let closed = false;
		const gone = new Promise((ok) =>
			p.once("close", () => {
				closed = true;
				ok();
			}),
		);
		const release = async () => {
			try {
				p.stdin.end();
			} catch {}
			if (!closed) await gone;
		};
		let done = false;
		const finish = (held, busy) => {
			if (done) return;
			done = true;
			resolve({ held, busy, release });
		};
		p.stdout.on("data", (b) => {
			if (String(b).includes("held")) finish(true, false);
		});
		p.on("error", () => finish(false, false));
		p.on("exit", (code) => finish(false, code === BUSY));
	});
}

export function readState(stateDir) {
	try {
		return JSON.parse(readFileSync(`${stateDir}/${STATE_FILE}`, "utf8"));
	} catch {
		return null;
	}
}
function writeState(stateDir, c) {
	const f = `${stateDir}/${STATE_FILE}`;
	writeFileSync(`${f}.tmp`, JSON.stringify(c));
	renameSync(`${f}.tmp`, f);
}

/**
 * One check of the main checkout, whole under SYNC_LOCK: when `opening` (a
 * session is about to be opened or resumed), or when the last one is older
 * than `everyMs`; the fetch only when its last attempt is older than that (a
 * network that is down is not waited on at every open). Resolves `{c, ran}`:
 * the state now, and whether THIS call checked — one that found another sync
 * running waited for it and takes its outcome. `named`: the project's
 * reference branch (#1710, '' = the remote's default); a change of it checks
 * again at once.
 */
export async function check(cwd, stateDir, { opening, everyMs, waitS = 240, fetchS = FETCH_S, named = "" }) {
	const lock = await hold(stateDir, SYNC_LOCK);
	if (!lock.held) {
		if (!lock.busy)
			return { c: { ...(readState(stateDir) ?? {}), state: "unknown", reason: "check-failed", detail: "flock no se pudo ejecutar", checkedAt: new Date().toISOString() }, ran: false };
		const w = await hold(stateDir, SYNC_LOCK, { shared: true, waitS });
		await w.release();
		return { c: readState(stateDir), ran: false };
	}
	try {
		const prev = readState(stateDir);
		const since = (iso) => (iso ? Date.now() - Date.parse(iso) : Number.POSITIVE_INFINITY);
		if (!opening && since(prev?.checkedAt) < everyMs && (prev?.named ?? "") === named) return { c: prev, ran: false };
		const fetch = since(prev?.fetchTriedAt) >= everyMs;
		// Within the bound after a failed fetch (#1734): no fetch, and still
		// «error de fetch» (with its reason), never «al día» on refs that may be
		// stale, until a fetch succeeds. A fetch that went well sets both times equal.
		const failed = !fetch && prev?.fetchTriedAt != null && prev.fetchTriedAt !== prev.fetchedAt;
		const at = new Date().toISOString();
		const r = await runScript(cwd, stateDir, fetch ? 1 : failed ? "failed" : 0, fetchS, named);
		const kept = failed && r.state === "fetch-error";
		const c = {
			state: r.state,
			reason: r.reason ?? (kept ? (prev.reason ?? null) : null),
			head: r.head ?? null,
			target: r.target ?? null,
			default: r.default ?? null,
			// The branch the project names (#1710); null: none, the remote's default.
			named: r.named ?? null,
			behind: r.behind === undefined ? null : Number(r.behind),
			branch: r.branch ?? null,
			operation: r.operation ?? null,
			path: r.path ?? null,
			detail: r.detail ?? null,
			checkedAt: at,
			fetchedAt: r.fetch === "ok" ? at : (prev?.fetchedAt ?? null),
			// Only when the script got to fetch: before it (no origin, not a repo) nothing was tried.
			fetchTriedAt: r.fetch ? at : (prev?.fetchTriedAt ?? null),
		};
		writeState(stateDir, c);
		return { c, ran: true };
	} finally {
		await lock.release();
	}
}

// ── What it means, in words ───────────────────────────────────────────────
export const STATE_TEXT = {
	current: "al día",
	updated: "actualizado",
	behind: "atrasado",
	"fetch-error": "error de fetch",
	unknown: "desconocido",
	"not-repo": "no es repo",
};

/** Why it is in that state (null when there is nothing to say). */
export function reasonText(c) {
	switch (c.reason) {
		case "no-origin":
			return "el repo no tiene el remoto origin";
		case "no-origin-head":
			return "origin/HEAD no está definido (la rama por defecto del remoto es desconocida)";
		case "no-head":
			return "el repo no tiene commits";
		case "fetch-timeout":
			return `el fetch superó el tope (${FETCH_S} s)`;
		case "check-failed":
			return `la comprobación falló: ${c.detail ?? "?"}`;
		case "no-reference":
			return `la rama de referencia del proyecto, ${c.named ?? c.default ?? "?"}, no está en origin (se configura en Ajustes del proyecto)`;
		case "other-branch":
			// Names the reference in force (#1710), so the person knows which checkout to move by hand.
			return `en otra rama: está en ${c.branch ?? "?"}, ${
				c.named ? `la referencia del proyecto es ${c.named}` : `la referencia es ${c.default ?? "?"} (la rama por defecto del remoto)`
			}; no se toca ni se cambia de rama`;
		case "diverged":
			return "divergencia: HEAD tiene commits que la rama de referencia no tiene";
		case "turn":
			return "otra conversación tuya tenía un turno en curso en el checkout principal";
		case "operation":
			return `hay una operación de git en curso (${c.operation ?? "?"})`;
		case "index":
			return "hay cambios en el índice";
		case "dirty":
			return "hay cambios sin commitear en archivos versionados";
		case "untracked":
			return `un archivo sin versionar o ignorado que el avance pisaría: ${c.path ?? "?"}`;
		case "refused":
			return `git no hizo el fast-forward: ${c.detail ?? ""}`.trim();
		default:
			return c.detail ?? null;
	}
}

const sha = (s) => (s ? s.slice(0, 8) : "?");
const hhmm = (iso) => (iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : "nunca");

/**
 * One line for the settings and `st status`: what git said, then — marked —
 * what is only inferred (that a session reads the new instructions when it is
 * next resumed at rest). Never checked is «desconocido», never «al día».
 */
export function summary(c) {
	if (!c?.state) return "desconocido · todavía no se comprobó";
	const target = c.default ? `origin/${c.default}` : "la rama de referencia";
	const parts = [STATE_TEXT[c.state] ?? c.state];
	if (c.state === "behind") parts.push(`${c.behind ?? "?"} commit${c.behind === 1 ? "" : "s"} detrás de ${target} (${sha(c.target)})`);
	if (c.state === "updated") parts.push(`avanzó por fast-forward a ${target} (${sha(c.head)})`, "las conversaciones leen las instrucciones nuevas al reanudarse en reposo (inferido)");
	if (c.state === "current") parts.push(`en ${sha(c.head)}, al nivel de ${target} o adelante`);
	if (c.state === "fetch-error")
		parts.push(`el fetch falló y no se tocó nada${c.behind ? ` (contra lo último traído: ${c.behind} commits detrás de ${target})` : ""}`);
	if (c.state === "not-repo") parts.push("el workspace no es la raíz de un repo git");
	const why = c.state === "not-repo" ? null : reasonText(c);
	if (why) parts.push(c.state === "behind" ? `no avanzó: ${why}` : why);
	parts.push(`comprobado con git ${hhmm(c.checkedAt)}`, `último fetch correcto ${hhmm(c.fetchedAt)}`);
	return parts.join(" · ");
}

/** The header's words when the checkout was left behind or its fetch failed; null otherwise. */
export function headerNote(c) {
	if (c?.state === "fetch-error" && !(c.behind > 0))
		// Up to date with what was fetched last, but that may be old (#1734).
		return (
			`el fetch del checkout principal falló (comprobado con git ${hhmm(c.checkedAt)}, último fetch correcto ${hhmm(c.fetchedAt)}${c.reason ? `: ${reasonText(c)}` : ""}): ` +
			`no se sabe si está al nivel de origin/${c.default ?? "?"}. Lo que leas ahí (código, CLAUDE.md del repo) puede ser viejo; para trabajar sobre lo último, un trabajo nace de la rama de referencia`
		);
	if (c?.state !== "behind" && c?.state !== "fetch-error") return null;
	const why = c.state === "behind" ? reasonText(c) : c.reason ? reasonText(c) : "el fetch falló";
	return (
		`el checkout principal quedó atrasado (comprobado con git ${hhmm(c.checkedAt)}): ${c.behind ?? "?"} commits detrás de origin/${c.default ?? "?"}; ` +
		`no avanzó solo porque ${why ?? "?"}. Lo que leas ahí (código, CLAUDE.md del repo) puede ser viejo; para trabajar sobre lo último, un trabajo nace de la rama de referencia`
	);
}

// ── What moved under a session between its turns (#1721) ─────────────────
// Every session (the main checkout's and a work's) records in its file the
// HEAD its last turn ended on; the next turn compares it with HEAD now and the
// header says once what changed: from what to what, how many commits, a few of
// the files and how many more, and the dependency lockfiles among them (what is
// installed may no longer match). Generic on purpose: the runner sees no reads,
// so it never claims to know which of those files the agent had read. The first
// turn of a session only records. Read-only git, no fetch.
export const LOCKFILES = new Set([
	"package-lock.json",
	"npm-shrinkwrap.json",
	"yarn.lock",
	"pnpm-lock.yaml",
	"bun.lockb",
	"Cargo.lock",
	"poetry.lock",
	"uv.lock",
	"Pipfile.lock",
	"go.sum",
	"Gemfile.lock",
	"composer.lock",
]);
const FILES_SHOWN = 5;
// A path in the header: a long one is cut.
const PATH_MAX = 80;

function gitOut(cwd, args) {
	return new Promise((resolve) => {
		execFile("git", ["--no-optional-locks", ...args], { cwd, timeout: 20_000, maxBuffer: 8 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
	});
}

/** HEAD's commit in `cwd`, or null (not a repo, no commits, git failed). Synchronous: see the runner's headSeen. */
export function headOf(cwd) {
	try {
		return execFileSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd, timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
	} catch {
		return null;
	}
}

/**
 * What changed from `from` (the HEAD a session's last turn ended on) to `to`
 * (HEAD now), or null when nothing did. `{advanced, commits, files, lockfiles, gone}`:
 * advanced — `from` is an ancestor of `to` (a fast-forward, a pull, commits);
 * otherwise a rebase, a reset or another branch, or (`gone`) `from` no longer exists.
 */
export async function moved(cwd, from, to) {
	if (!from || !to || from === to) return null;
	if ((await gitOut(cwd, ["cat-file", "-e", `${from}^{commit}`])) === null) return { advanced: false, gone: true, from, to, commits: null, files: [], lockfiles: [] };
	const advanced = (await gitOut(cwd, ["merge-base", "--is-ancestor", from, to])) !== null;
	const commits = advanced ? Number((await gitOut(cwd, ["rev-list", "--count", `${from}..${to}`]))?.trim()) || null : null;
	// -z and quotePath off: names as they are (a non-ASCII one readable); one with
	// a control character is counted but never shown, so none can break the line.
	const all = ((await gitOut(cwd, ["-c", "core.quotePath=false", "diff", "--name-only", "-z", "--no-renames", from, to])) ?? "").split("\0").filter(Boolean);
	const files = all.map((f) => (/[\u0000-\u001f\u007f]/.test(f) ? "(un nombre con caracteres de control)" : f));
	const lockfiles = files.filter((f) => LOCKFILES.has(f.slice(f.lastIndexOf("/") + 1)));
	return { advanced, gone: false, from, to, commits, files, lockfiles };
}

const cut = (p) => (p.length > PATH_MAX ? `${p.slice(0, PATH_MAX - 1)}…` : p);
const list = (fs, max) => `${fs.slice(0, max).map(cut).join(", ")}${fs.length > max ? ` y ${fs.length - max} más` : ""}`;

/** For a resumed session of before #1721 (no HEAD recorded): where the checkout is now; null outside a repo. */
export function legacyNote(head) {
	return head ? `esta sesión es anterior al registro de su commit: tu checkout está ahora en ${sha(head)} y pudo haber cambiado desde tu último turno` : null;
}

/** The header's words for `moved`'s outcome; null when nothing moved. */
export function movedNote(mv) {
	if (!mv) return null;
	const span = `de ${sha(mv.from)} a ${sha(mv.to)}`;
	const what = mv.advanced
		? `desde tu último turno tu checkout avanzó ${span} (${mv.commits ?? "?"} commit${mv.commits === 1 ? "" : "s"})`
		: mv.gone
			? `desde tu último turno tu checkout cambió ${span}, y el commit anterior ya no está en el repo`
			: `desde tu último turno tu checkout cambió ${span} sin avanzar (un rebase, un reset u otra rama)`;
	const files = mv.files.length ? `; cambiaron ${mv.files.length === 1 ? "1 archivo" : `${mv.files.length} archivos`}: ${list(mv.files, FILES_SHOWN)}` : "";
	const deps = mv.lockfiles.length
		? `; entre ellos archivos de dependencias (${list(mv.lockfiles, FILES_SHOWN)}): lo instalado puede no corresponder`
		: "";
	return `${what}${files}${deps}`;
}
