/**
 * acp/works.ts — works (v26 `agent_works`): the only way a named execution
 * context exists. A work `<id>` IS the context `<id>`: its messages run in
 * their own ACP session (any slot), in the git worktree
 * `<workspace>/.st/ctx/<id>` on branch `work/<id>`, with 100 ports of its own
 * (`port_base` … +99, ST_PORT_BASE in the session's environment).
 *
 * The backend creates the worktree BEFORE the work's first message, inside the
 * agent's container (like gitReadOnly.ts: fixed scripts under `docker exec`,
 * never git on the host — a repo's config can turn git into command
 * execution, and the backend is root there). The only client operands that
 * reach those scripts are the id (CONTEXT_RE) and the base ref (BASE_RE), as
 * positional arguments ("$1", "$2"), never as shell text.
 *
 * The database and git share no transaction: the row is written `creating` first and
 * becomes `active` once git says the worktree exists. When git's answer is an
 * error or unknown (a cut exec), the REAL state is inspected before anything
 * else: the worktree on its branch ⇒ `active`; nothing created ⇒ the same POST
 * may be repeated; anything else stays `creating` with a note — never repaired
 * by replacing a directory. There is no background reconciler.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { dbQuery } from "../db.js";
import type { DockerManager } from "../dockerManager.js";
import { logger } from "../logger.js";
import { projectReferenceBranch } from "../projects/directory.js";
import { type AcpConfig, type AgentRow, CONTEXT_RE } from "./agents.js";
import { redactorFor } from "./projectSecrets.js";
import { AcpRefusal } from "./refusal.js";

export const WORK_ID_RE = CONTEXT_RE;
// A ref or sha as `git rev-parse` reads it: no leading `-` (never an option),
// no `..` (no ranges), no `//`, `@{` or a trailing `/`/`.lock`.
const BASE_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
export const WORKSPACE = "/home/developer/workspace";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
type Shell = (script: string, ...args: string[]) => ReturnType<DockerManager["execCapture"]>;
export const workDir = (id: string) => `${WORKSPACE}/.st/ctx/${id}`;
const PORT_FIRST = 20000;
const PORT_SPAN = 100;
/** The last block (…+99 = 59999): a work never gets a port past 60000. */
const PORT_LAST_BLOCK = 59900;
const EXEC_TIMEOUT_MS = 90_000;
/** A list waits this long for each agent's container, not a creation's 90 s. */
const HEADS_TIMEOUT_MS = 10_000;
const SESSION_CLOSING =
	"la sesión del agente en este trabajo se está cerrando; repetí st work clean en unos segundos";

export type WorkState = "creating" | "active" | "closed" | "cleanup-pending" | "cleaned";

export interface WorkRow {
	owner_user_id: string;
	id: string;
	agent_id: string;
	project_id: string | null;
	/** The conversation it was created from (v27); NULL = none. */
	conversation_id: string | null;
	branch: string;
	base_sha: string | null;
	/** The ref it started from, as PREFLIGHT resolved it (v67, #1716); NULL = before v67, or unknown. */
	base_ref: string | null;
	port_base: number;
	state: WorkState;
	note: string | null;
	/** `owner` or the creating agent's name. */
	created_by: string;
	created_at: string;
	closed_at: string | null;
	cleaned_at: string | null;
}

/** What a work's worktree is on now (HEADS, #1716). */
export interface WorkGit {
	head: string;
	/** Its branch; null = detached. */
	headBranch: string | null;
	/** The project's reference branch on origin; null = it did not resolve. */
	reference: string | null;
	/** Commits of HEAD not in origin/<reference>, and the reverse; null = no reference. */
	ahead: number | null;
	behind: number | null;
}

/** A refusal with its HTTP status, error code and what the caller needs to act on it. */
export class WorkError extends AcpRefusal {}

// ── Container scripts ($1 = id, $2 = base ref or sha) ──────────────────────

// The project's reference branch, resolved once for everyone (#1710): the
// same shell text the main checkout's sync runs (acp-runtime/checkout.mjs),
// read from the runner package — the repo's in dev, /acp-runtime in the image
// (agents.ts `runnerSrc`), where .dockerignore lets it in (runnerFiles.ts).
export const REFERENCE = readFileSync(
	path.join(
		process.env.ACP_RUNNER_SRC ?? path.resolve(__dirname, "../../../acp-runtime"),
		"reference.sh",
	),
	"utf8",
);

const ws = WORKSPACE;
// What is in the way, the free space and the base, without changing anything.
// `exists=` lines: the worktree dir, an old ACP session of that context (it
// would be resumed), the branch — any of them refuses the work. $3 = the
// project's reference branch, used only without a base: '' and no origin/HEAD
// ⇒ the main checkout's HEAD, as before #1710; a named one not on origin ⇒
// `no-reference=`, refused (never another base the person did not choose).
export const PREFLIGHT = `${REFERENCE}id=$1 base=$2 named=$3
cd ${ws} || exit 3
[ "$(git rev-parse --show-toplevel 2>/dev/null)" = ${ws} ] || { echo not-a-repo; exit 0; }
echo "free_kb=$(df -Pk . | awk 'NR==2 {print $4}')"
[ -e ".st/ctx/$id" ] && echo exists=directory
[ -e ".st/acp/ctx/$id.json" ] && echo exists=session
git show-ref --verify --quiet "refs/heads/work/$id" && echo exists=branch
timeout 20 git fetch --quiet origin >/dev/null 2>&1 || echo fetch=failed
if [ -z "$base" ]; then
	if reference "$named"; then base=origin/$reference
	elif [ -n "$named" ]; then echo "no-reference=$named"; exit 0
	else base=HEAD; fi
fi
sha=$(git rev-parse --verify --quiet --end-of-options "$base^{commit}") || { echo "bad-base=$base"; exit 0; }
echo "base=$base"
echo "sha=$sha"`;
// The same checks again right before, then the worktree. Never over anything.
export const CREATE = `id=$1 sha=$2
cd ${ws} || exit 3
if [ -e ".st/ctx/$id" ] || [ -e ".st/acp/ctx/$id.json" ] || git show-ref --verify --quiet "refs/heads/work/$id"; then echo exists; exit 5; fi
git worktree add --quiet ".st/ctx/$id" -b "work/$id" "$sha" || exit 6
echo created`;
// What is really there after an error or an unknown outcome.
export const INSPECT = `id=$1 dir=${ws}/.st/ctx/$1
cd ${ws} || exit 3
if [ ! -e "$dir" ]; then
	if git show-ref --verify --quiet "refs/heads/work/$id"; then echo state=branch-only; else echo state=none; fi
	exit 0
fi
top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)
br=$(git -C "$dir" symbolic-ref --quiet --short HEAD 2>/dev/null)
if [ "$top" = "$dir" ] && [ "$br" = "work/$id" ]; then echo state=ok; echo "sha=$(git -C "$dir" rev-parse HEAD)"; else echo state=other; fi`;
// What each work's worktree is on now (#1716), for `st work list` and
// `st status`: $1 = the project's reference branch (reference.sh, the same
// resolution as PREFLIGHT), then the ids. One `work=<id> <HEAD sha> <branch|->
// <behind|-> <ahead|->` line per worktree that is really there, and `ref=` when
// the reference resolves. No fetch: the distance is to origin as last fetched
// (a list must not hit the network on every call). A directory that is not the
// work's own worktree would answer with the main checkout's HEAD: skipped.
export const HEADS = `${REFERENCE}named=$1
shift
cd ${ws} || exit 3
if reference "$named"; then echo "ref=$reference"; else ref=; fi
for id; do
	dir=${ws}/.st/ctx/$id
	[ "$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" = "$dir" ] || continue
	h=$(git -C "$dir" rev-parse --verify --quiet HEAD) || continue
	b=$(git -C "$dir" symbolic-ref --quiet --short HEAD) || b=-
	d="- -"
	if [ -n "$ref" ]; then d=$(git -C "$dir" rev-list --left-right --count "$ref...$h" 2>/dev/null) || d="- -"; fi
	echo "work=$id $h $b $d"
done`;
// Ignored paths a cleaning may lose: regenerable output only — the build's and
// Playwright's (a run makes them again, #1720). Fixed list (D8): anything else
// ignored — a .env, coverage/, screenshots — holds it.
const REGENERABLE = ["node_modules", "dist", "test-results", "playwright-report"];
// Every check of a cleaning ($3 = "remove": and, with no reason, the removal;
// $4 = the project's reference branch, for reference.sh). One `reason=` line
// per doubt; any doubt ⇒ nothing is removed. Processes: one with its cwd in the
// worktree or ST_WORK=<id> in its environment (the work's ACP session, a
// server it left) — and one that cannot be read is a doubt too.
// Commits (#1720): the tip of work/<id>, and HEAD's commit when HEAD is
// anywhere else, must each be safe — still the base, reachable from a local
// remote-tracking ref, listed by `git ls-remote origin` (refs/pull/N/head
// survives a squash merge whose branch was deleted), or integrated: merging it
// into origin/<reference> changes nothing (`merge-tree --write-tree` exits 0
// AND its tree is the reference's own) — a work/<id> never pushed whose
// content went in by squash. Only that exact result counts: a conflict, an
// error or a reference that does not resolve is «does not apply», never
// «safe». No fetch: a stale reference can only refuse. Ignored paths with --ignored=matching:
// each ignored path itself, never a parent directory that only holds ignored
// content (the default mode would report `web/` for `web/dist/`).
// The agent's own ACP session in the work (#507) is told apart: its Claude
// process and the MCP servers it started stay in the runner's process group
// all the way up to `…/st/runner.mjs`, while Claude Code starts every shell
// detached (a group of its own), so a dev server the agent left never passes.
// Such a process is a `session=` line — still a doubt (nothing is removed), but
// one that ends by itself once the slot closes the session of a closed work.
// `git worktree remove` WITHOUT --force;
// branch, ACP session file and transcript stay.
export const CLEAN = String.raw`${REFERENCE}id=$1 base=$2 mode=$3 named=$4 dir=${ws}/.st/ctx/$1
cd ${ws} || exit 3
[ -e "$dir" ] || { echo absent; exit 0; }
bad=0
r() { echo "reason=$*"; bad=1; }
grp() { sed -n 's/.*) . [0-9]* \([0-9]*\) .*/\1/p' "/proc/$1/stat" 2>/dev/null; }
session() {
	g=$(grp "$1") q=$1 n=0
	while [ -n "$g" ] && [ "$n" -lt 16 ]; do
		q=$(sed -n 's/.*) . \([0-9]*\) .*/\1/p' "/proc/$q/stat" 2>/dev/null)
		[ -n "$q" ] && [ "$q" -gt 1 ] && [ "$(grp "$q")" = "$g" ] || return 1
		case "$(tr '\0' ' ' < "/proc/$q/cmdline" 2>/dev/null)" in */st/runner.mjs*) return 0 ;; esac
		n=$((n + 1))
	done
	return 1
}
held() { if session "$pid"; then echo "session=$pid ($cmd)"; bad=1; else r "$@"; fi; }
# A zombie has no cwd and runs nothing.
zombie() { [ "$(sed -n 's/.*) \(.\).*/\1/p' "$1/stat" 2>/dev/null)" = Z ]; }
# Unreadable: a doubt — unless, a moment later, it has ended (it was exiting).
unreadable() { sleep 0.2; [ -d "$1" ] && ! zombie "$1" && r "proceso $(basename "$1") ilegible"; }
for p in /proc/[0-9]*; do
	pid=$(basename "$p")
	[ "$pid" = "$$" ] && continue
	zombie "$p" && continue
	cwd=$(readlink "$p/cwd" 2>/dev/null)
	if [ -z "$cwd" ]; then unreadable "$p"; continue; fi
	cmd=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null | cut -c1-60)
	case "$cwd" in "$dir" | "$dir"/*) held "proceso $pid ($cmd) con cwd en el trabajo"; continue ;; esac
	if ! e=$(tr '\0' '\n' < "$p/environ" 2>/dev/null); then unreadable "$p"; continue; fi
	printf '%s\n' "$e" | grep -qxF "ST_WORK=$id" && held "proceso $pid ($cmd) del trabajo (ST_WORK)"
done
st=$(git -C "$dir" status --porcelain 2>/dev/null) || r "git status falló"
[ -n "$st" ] && r "cambios sin commitear: $(printf '%s\n' "$st" | head -5 | tr '\n' ' ')"
if reference "$named"; then rtree=$(git rev-parse --verify --quiet "$ref^{tree}") rname=origin/$reference
else rtree= rname="la rama de referencia (no se resolvió)"; fi
lsok=
# safe <sha> <what>: 0, or a reason naming what is neither published nor integrated.
safe() {
	[ "$1" = "$base" ] && return 0
	[ -n "$(git for-each-ref --count=1 --contains "$1" refs/remotes)" ] && return 0
	if [ -n "$rtree" ] && t=$(git merge-tree --write-tree "$ref" "$1" 2>/dev/null) && [ "$t" = "$rtree" ]; then return 0; fi
	if [ -z "$lsok" ]; then if ls=$(timeout 30 git ls-remote origin 2>/dev/null); then lsok=yes; else lsok=no; fi; fi
	if [ "$lsok" = no ]; then r "git ls-remote origin falló: no se puede comprobar que $2 ($1) esté publicada"; return 1; fi
	printf '%s\n' "$ls" | grep -q "^$1[[:space:]]" && return 0
	r "commits sin publicar ni integrar: $2 ($1) no está en ninguna ref remota ni su contenido en $rname"
	return 1
}
if tip=$(git rev-parse --verify --quiet "refs/heads/work/$id"); then safe "$tip" "la punta de work/$id"
else r "no existe la rama work/$id"; fi
# HEAD and the in-progress operations live in the worktree's own git dir, which
# the remove deletes. HEAD elsewhere — the PR's branch the agent moved to, or
# detached — passes only when its commit is safe too (a detached one would
# lose its only ref). A rebase/merge stopped half-way passes every check above
# (the status is clean, the branch tip untouched) and would lose its state.
hd=$(git -C "$dir" symbolic-ref --quiet --short HEAD 2>/dev/null)
if [ "$hd" != "work/$id" ]; then
	if h=$(git -C "$dir" rev-parse --verify --quiet HEAD); then
		if [ -n "$hd" ]; then safe "$h" "la punta de $hd, donde está HEAD"; else safe "$h" "HEAD detached"; fi
	else r "HEAD no está en work/$id y no se puede leer"; fi
fi
if gd=$(git -C "$dir" rev-parse --absolute-git-dir 2>/dev/null); then
	for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
		[ -e "$gd/$f" ] && r "operación de git a medias en el trabajo: $f"
	done
else r "git rev-parse --git-dir falló"; fi
ig=$(git -C "$dir" status --porcelain --ignored=matching 2>/dev/null | sed -n 's/^!! //p' | grep -Ev '(^|/)(${REGENERABLE.join("|")})/$')
[ -n "$ig" ] && r "archivos ignorados que se perderían: $(printf '%s\n' "$ig" | head -5 | tr '\n' ' ')"
[ "$bad" = 0 ] && [ "$mode" = remove ] || exit 0
if out=$(git worktree remove "$dir" 2>&1); then echo removed; else r "git worktree remove falló: $out"; fi`;

function parse(out: Buffer): Map<string, string[]> {
	const m = new Map<string, string[]>();
	for (const line of out.toString("utf8").split("\n")) {
		if (!line) continue;
		const i = line.indexOf("=");
		const [k, v] = i < 0 ? [line, ""] : [line.slice(0, i), line.slice(i + 1)];
		m.set(k, [...(m.get(k) ?? []), v]);
	}
	return m;
}

// ── Works ──────────────────────────────────────────────────────────────────

export class AcpWorks {
	constructor(
		private readonly config: AcpConfig,
		private readonly docker: Pick<DockerManager, "execCapture" | "runningContainerId">,
	) {}

	async get(ownerUserId: string, id: string): Promise<WorkRow | null> {
		const r = await dbQuery<WorkRow>(
			"SELECT * FROM agent_works WHERE owner_user_id = ? AND id = ?",
			[ownerUserId, id],
		);
		return r.results[0] ?? null;
	}

	/** The owner's works (with the agent's name), or only those `agent` may see: its own and its project's. */
	async list(
		ownerUserId: string,
		agent: AgentRow | null,
	): Promise<Array<WorkRow & { agent: string }>> {
		const r = await dbQuery<WorkRow & { agent: string }>(
			`SELECT w.*, a.name AS agent FROM agent_works w JOIN acp_agents a ON a.agent_id = w.agent_id
			 WHERE w.owner_user_id = ?1
				AND (?2 IS NULL OR w.agent_id = ?2 OR (w.project_id IS NOT NULL AND w.project_id = ?3))
			 ORDER BY w.created_at, w.id`,
			[ownerUserId, agent?.agent_id ?? null, agent?.project_id ?? null],
		);
		return r.results;
	}

	/**
	 * Creates work `id` for `target` (or returns it: repeating the same POST is
	 * idempotent). `createdBy`: "owner" or the creating agent's name — whose
	 * permission the route has already checked. `base`: ref or sha; absent = the
	 * project's reference branch (#1710; none named: the remote's default)
	 * after a best-effort fetch.
	 */
	async create(m: {
		ownerUserId: string;
		createdBy: string;
		target: AgentRow;
		id: string;
		base?: string | null;
		/** Its conversation of origin; only recorded when the work is created. */
		conversationId?: string | null;
	}): Promise<{ work: WorkRow; created: boolean; base?: string }> {
		const { ownerUserId, target, id } = m;
		if (!WORK_ID_RE.test(id)) throw new WorkError(400, "bad-work-id");
		const base = m.base ?? "";
		if (base !== "" && !BASE_RE.test(base)) throw new WorkError(400, "bad-base");
		let row = await this.get(ownerUserId, id);
		if (row) {
			if (row.agent_id !== target.agent_id)
				throw new WorkError(409, "work-exists", { state: row.state, reason: "es de otro agente" });
			if (row.state === "active") return { work: row, created: false };
			if (row.state !== "creating")
				throw new WorkError(409, "work-exists", {
					state: row.state,
					reason: "un id de trabajo no se reutiliza",
				});
		}
		const sh = await this.shell(target);
		if (!sh) throw new WorkError(409, "session-not-running", { agent: target.name });

		// A row left `creating` by an earlier attempt: what is really there decides.
		if (row) {
			const seen = await this.inspect(sh, id);
			if (seen.state === "ok") return { work: await this.activate(row, seen.sha), created: false };
			if (seen.state !== "none") throw this.incomplete(row, seen.state);
		}

		const named = base === "" ? await projectReferenceBranch(ownerUserId, target.project_id) : "";
		const pre = parse((await sh(PREFLIGHT, id, base, named)).stdout);
		if (pre.has("not-a-repo"))
			throw new WorkError(409, "not-a-repo", { reason: `${WORKSPACE} no es un repositorio git` });
		const found = pre.get("exists") ?? [];
		if (found.length)
			throw new WorkError(409, "work-path-exists", {
				found,
				reason:
					"ya hay algo de ese id en el workspace (directorio, sesión ACP vieja o rama): no se reemplaza",
			});
		if (pre.has("no-reference"))
			throw new WorkError(409, "no-reference", {
				reference: pre.get("no-reference")?.[0],
				reason:
					"la rama de referencia del proyecto no está en origin: corregila en Ajustes del proyecto o pasá --base",
			});
		if (pre.has("bad-base"))
			throw new WorkError(400, "bad-base", { base: pre.get("bad-base")?.[0] });
		const freeMb = Math.floor(Number(pre.get("free_kb")?.[0]) / 1024);
		if (!(freeMb >= this.config.workMinFreeMb))
			throw new WorkError(409, "low-disk", {
				freeMb: Number.isFinite(freeMb) ? freeMb : null,
				minFreeMb: this.config.workMinFreeMb,
			});
		const sha = pre.get("sha")?.[0];
		// The ref the worktree started from, as resolved (with no base: the
		// project's reference, origin/<it>; with none and no origin/HEAD, the
		// main checkout's HEAD): said in the answer.
		const resolved = pre.get("base")?.[0] ?? null;
		if (!sha) throw new WorkError(500, "preflight-failed");

		if (!row) {
			row = await this.insert(ownerUserId, id, target, m.createdBy, m.conversationId ?? null);
			if (row.agent_id !== target.agent_id || row.state !== "creating")
				// A concurrent POST of the same id won the INSERT: its outcome is the answer.
				return this.create(m);
		}
		let ok = false;
		try {
			const r = await sh(CREATE, id, sha);
			ok = r.exitCode === 0;
			if (!ok)
				logger.warn(
					`[acp] work ${id} of @${target.name}: worktree add exit ${r.exitCode}: ${r.stderr.toString("utf8").slice(0, 300)}`,
				);
		} catch (err) {
			logger.warn(`[acp] work ${id} of @${target.name}: worktree add: ${(err as Error).message}`);
		}
		if (ok)
			return {
				work: await this.activate(row, sha, resolved),
				created: true,
				base: resolved ?? undefined,
			};
		const seen = await this.inspect(sh, id).catch(() => ({ state: "unknown", sha: null }));
		if (seen.state === "ok")
			return {
				work: await this.activate(row, seen.sha, resolved),
				created: true,
				base: resolved ?? undefined,
			};
		throw this.incomplete(row, seen.state);
	}

	/** Runs one of the fixed scripts in the agent's container; null if it is not running. */
	private async shell(target: AgentRow, timeoutMs = EXEC_TIMEOUT_MS): Promise<Shell | null> {
		const containerId = await this.docker.runningContainerId(
			`st-${target.session_id.slice(0, 12)}`,
		);
		if (!containerId) return null;
		return (script, ...args) =>
			this.docker.execCapture(target.session_id, ["sh", "-c", script, "sh", ...args], {
				containerId,
				maxBytes: 16 * 1024,
				timeoutMs,
				env: { GIT_TERMINAL_PROMPT: "0" },
			});
	}

	/**
	 * Messages of the work that are still to run or running (ids), and the
	 * work's requests to other agents not finished yet: their answer (the
	 * reply trigger's, or the unfinished notice) comes back INTO the work
	 * (`from_context`), so closing before it lands would leave that answer
	 * pending in a closed work — run in a worktree that may be gone, or
	 * failed, i.e. lost (E5 #201). Not a notice (`st send --notice`, #518): it
	 * has no answer, and the only thing it can send back — its unfinished
	 * notice — goes to the sender's topic once the work is no longer active
	 * (AcpAgents.noticeUnfinished).
	 */
	private async busy(w: WorkRow): Promise<number[]> {
		const r = await dbQuery<{ id: number }>(
			`SELECT m.id FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.to_id
			 WHERE m.owner_user_id = ?1 AND a.agent_id = ?2 AND m.context = ?3 AND m.state IN ('pending', 'running')
			 UNION
			 SELECT m.id FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.from_id
			 WHERE m.owner_user_id = ?1 AND a.agent_id = ?2 AND m.from_context = ?3 AND m.kind = 'request' AND m.notice = 0 AND m.state IN ('pending', 'running')
			 ORDER BY 1`,
			[w.owner_user_id, w.agent_id, w.id],
		);
		return r.results.map((x) => x.id);
	}

	/**
	 * active → closed: no message of it pending or running, and no request
	 * sent from it still unanswered (`busy`; checked in the UPDATE itself).
	 * From then on nothing more is sent into it; nothing is removed. No
	 * reopening.
	 */
	async close(w: WorkRow): Promise<WorkRow> {
		const r = await dbQuery<WorkRow>(
			`UPDATE agent_works SET state = 'closed', closed_at = ${NOW}
			 WHERE owner_user_id = ?1 AND id = ?2 AND state = 'active'
				AND NOT EXISTS (SELECT 1 FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.to_id
					WHERE m.owner_user_id = ?1 AND a.agent_id = ?3 AND m.context = ?2 AND m.state IN ('pending', 'running'))
				AND NOT EXISTS (SELECT 1 FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.from_id
					WHERE m.owner_user_id = ?1 AND a.agent_id = ?3 AND m.from_context = ?2 AND m.kind = 'request' AND m.notice = 0 AND m.state IN ('pending', 'running'))
			 RETURNING *`,
			[w.owner_user_id, w.id, w.agent_id],
		);
		if (r.results[0]) {
			logger.info(`[acp] work ${w.id} closed`);
			return r.results[0];
		}
		const now = await this.get(w.owner_user_id, w.id);
		if (now?.state !== "active")
			throw new WorkError(409, "work-not-active", { state: now?.state ?? null });
		throw new WorkError(409, "work-busy", { messages: await this.busy(w) });
	}

	/**
	 * closed | cleanup-pending → cleaned, only when nothing can be lost (CLEAN's
	 * checks, plus no message of it pending or running); any doubt ⇒
	 * `cleanup-pending` with every reason, and nothing is removed. Explicit only:
	 * nothing cleans by itself.
	 */
	async clean(w: WorkRow, target: AgentRow): Promise<WorkRow> {
		if (w.state !== "closed" && w.state !== "cleanup-pending")
			throw new WorkError(409, "work-not-closed", { state: w.state });
		const reasons: string[] = [];
		const busy = await this.busy(w);
		if (busy.length)
			reasons.push(`mensajes pendientes o en curso: ${busy.map((id) => `#${id}`).join(", ")}`);
		const sh = await this.shell(target);
		let done = false;
		let session: string[] = [];
		if (!sh) reasons.push("la sesión del agente no está corriendo: no se puede comprobar");
		else {
			try {
				const named = await projectReferenceBranch(w.owner_user_id, target.project_id);
				const mode = reasons.length ? "check" : "remove";
				const res = await sh(CLEAN, w.id, w.base_sha ?? "", mode, named);
				const out = parse(res.stdout);
				reasons.push(...(out.get("reason") ?? []));
				session = out.get("session") ?? [];
				done = out.has("removed") || out.has("absent");
				if (!done && !reasons.length && !session.length)
					reasons.push(`no se pudo comprobar (exit ${res.exitCode ?? "desconocido"})`);
			} catch (err) {
				reasons.push(`no se pudo comprobar: ${(err as Error).message}`);
			}
		}
		if (done && !reasons.length) {
			const r = await dbQuery<WorkRow>(
				`UPDATE agent_works SET state = 'cleaned', cleaned_at = ${NOW}, note = NULL
				 WHERE owner_user_id = ? AND id = ? AND state IN ('closed', 'cleanup-pending') RETURNING *`,
				[w.owner_user_id, w.id],
			);
			if (r.results[0]) {
				logger.info(`[acp] work ${w.id} cleaned (worktree removed, branch ${w.branch} kept)`);
				return r.results[0];
			}
		}
		// Only the agent's own session holds it (#507): the slot closes it within
		// seconds of the close, so the answer says to repeat — the one reason
		// `st work clean` repeats by itself. With any other doubt it is one more.
		const closing = !reasons.length && session.length > 0;
		if (closing) reasons.push(SESSION_CLOSING);
		else
			for (const s of session) reasons.push(`proceso ${s} de la sesión del agente en el trabajo`);
		// What the scripts found in the container — command lines, file names,
		// git's own errors — is kept in `note` and said to an agent: redacted like
		// agent text, each one line without control or format characters (#296).
		const redact = await redactorFor(w.owner_user_id);
		const said = reasons.map((r) =>
			redact(r)
				.replace(/[\p{C}\s]+/gu, " ")
				.trim(),
		);
		const note = said.join("; ").slice(0, 2000);
		await dbQuery(
			"UPDATE agent_works SET state = 'cleanup-pending', note = ? WHERE owner_user_id = ? AND id = ? AND state IN ('closed', 'cleanup-pending')",
			[note, w.owner_user_id, w.id],
		);
		throw new WorkError(409, closing ? "session-closing" : "cleanup-pending", { reasons: said });
	}

	/**
	 * What each listed work's worktree is on now (HEADS), by agent, one exec per
	 * agent's container — or nothing for a work whose agent is not running or
	 * whose answer did not come (a list never fails for it). Only the states
	 * that may still have a worktree are asked about.
	 */
	async heads(
		ownerUserId: string,
		rows: readonly WorkRow[],
		agents: readonly AgentRow[],
	): Promise<Map<string, WorkGit>> {
		const found = new Map<string, WorkGit>();
		const byAgent = new Map<string, string[]>();
		for (const w of rows)
			if (w.state === "active" || w.state === "closed" || w.state === "cleanup-pending")
				byAgent.set(w.agent_id, [...(byAgent.get(w.agent_id) ?? []), w.id]);
		const redact = await redactorFor(ownerUserId);
		await Promise.all(
			[...byAgent].map(async ([agentId, ids]) => {
				const agent = agents.find((a) => a.agent_id === agentId);
				if (!agent) return;
				try {
					const sh = await this.shell(agent, HEADS_TIMEOUT_MS);
					if (!sh) return;
					const named = await projectReferenceBranch(ownerUserId, agent.project_id);
					const out = parse((await sh(HEADS, named, ...ids)).stdout);
					// What the agent's container says is shown to agents: a HEAD that is
					// not a full sha is not one (the line is skipped), and names pass
					// through the redactor like any text from there.
					const ref = out.get("ref")?.[0];
					const reference = ref ? redact(ref) : null;
					for (const line of out.get("work") ?? []) {
						const [id, head, branch, behind, ahead] = line.split(/\s+/);
						if (!id || !head || !ids.includes(id) || !/^[0-9a-f]{40}$/.test(head)) continue;
						const n = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : null);
						found.set(id, {
							head,
							headBranch: branch && branch !== "-" ? redact(branch) : null,
							reference,
							ahead: n(ahead),
							behind: n(behind),
						});
					}
				} catch (err) {
					logger.warn(`[acp] works of @${agent.name}: heads: ${(err as Error).message}`);
				}
			}),
		);
		return found;
	}

	private async inspect(sh: Shell, id: string): Promise<{ state: string; sha: string | null }> {
		const r = await sh(INSPECT, id);
		const out = parse(r.stdout);
		return { state: out.get("state")?.[0] ?? "unknown", sha: out.get("sha")?.[0] ?? null };
	}

	/** The row stays `creating`, with what was found, and the answer says so. */
	private incomplete(row: WorkRow, found: string): WorkError {
		const note =
			found === "none"
				? "no se creó nada: repetí el pedido"
				: found === "branch-only"
					? "existe la rama work/<id> sin su worktree: revisalo a mano, no se reemplaza"
					: found === "other"
						? "hay un directorio en .st/ctx/<id> que no es el worktree de work/<id>: revisalo a mano"
						: "no se pudo comprobar el estado del worktree: repetí el pedido";
		// Best effort: the note only explains the row; the answer already says it,
		// and a failed write must not turn this refusal into a 500.
		void dbQuery(
			"UPDATE agent_works SET note = ? WHERE owner_user_id = ? AND id = ? AND state = 'creating'",
			[note, row.owner_user_id, row.id],
		).catch(() => {});
		return new WorkError(409, "work-incomplete", { state: "creating", found, note });
	}

	private async activate(
		row: WorkRow,
		sha: string | null,
		baseRef: string | null = null,
	): Promise<WorkRow> {
		const r = await dbQuery<WorkRow>(
			`UPDATE agent_works SET state = 'active', base_sha = COALESCE(base_sha, ?), base_ref = COALESCE(base_ref, ?), note = NULL
			 WHERE owner_user_id = ? AND id = ? AND state IN ('creating', 'active') RETURNING *`,
			[sha, baseRef, row.owner_user_id, row.id],
		);
		const w = r.results[0];
		if (!w)
			throw new WorkError(409, "work-exists", { reason: "cambió de estado mientras se creaba" });
		logger.info(`[acp] work ${w.id} active (${w.branch} @ ${w.base_sha}, ports ${w.port_base})`);
		return w;
	}

	/**
	 * The `creating` row, with the lowest free port block among the agent's works
	 * that are not `cleaned` — chosen in the INSERT itself; the partial unique
	 * index refuses a block a concurrent INSERT took (then one more try).
	 */
	private async insert(
		ownerUserId: string,
		id: string,
		target: AgentRow,
		createdBy: string,
		conversationId: string | null,
	): Promise<WorkRow> {
		for (let attempt = 0; attempt < 3; attempt++) {
			const r = await dbQuery<WorkRow>(
				`INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by, conversation_id)
				 SELECT ?1, ?2, ?3, ?4, ?5, p, 'creating', ?6, ?10 FROM (SELECT
					CASE WHEN NOT EXISTS (SELECT 1 FROM agent_works WHERE agent_id = ?3 AND state != 'cleaned' AND port_base = ?7) THEN ?7
					ELSE (SELECT MIN(w.port_base) + ?8 FROM agent_works w WHERE w.agent_id = ?3 AND w.state != 'cleaned'
						AND NOT EXISTS (SELECT 1 FROM agent_works v WHERE v.agent_id = ?3 AND v.state != 'cleaned' AND v.port_base = w.port_base + ?8))
					END AS p) WHERE p <= ?9
				 ON CONFLICT DO NOTHING RETURNING *`,
				[
					ownerUserId,
					id,
					target.agent_id,
					target.project_id,
					`work/${id}`,
					createdBy,
					PORT_FIRST,
					PORT_SPAN,
					PORT_LAST_BLOCK,
					conversationId,
				],
			);
			if (r.results[0]) return r.results[0];
			const prior = await this.get(ownerUserId, id);
			if (prior) return prior;
			// Nothing written and no row of that id: a concurrent INSERT took the
			// block (try again) — or there is no block left under the ceiling.
			const used = await dbQuery<{ n: number }>(
				"SELECT COUNT(*) AS n FROM agent_works WHERE agent_id = ? AND state != 'cleaned'",
				[target.agent_id],
			);
			if (Number(used.results[0]?.n ?? 0) >= (PORT_LAST_BLOCK - PORT_FIRST) / PORT_SPAN + 1)
				throw new WorkError(409, "no-free-ports", {
					reason: `el agente ya tiene ${used.results[0]?.n} trabajos sin limpiar: no quedan bloques de puertos por debajo de ${PORT_LAST_BLOCK + PORT_SPAN}`,
				});
		}
		throw new WorkError(503, "port-allocation-failed");
	}
}

/**
 * What the API shows of a work. `git` (only when asked: GET /works?git=1):
 * what HEADS found, or null when nothing could be read (its agent stopped, no
 * worktree any more).
 */
export function workView(w: WorkRow & { agent?: string }, git?: WorkGit | null) {
	return {
		id: w.id,
		agent: w.agent,
		projectId: w.project_id,
		conversationId: w.conversation_id ?? null,
		branch: w.branch,
		dir: workDir(w.id),
		baseSha: w.base_sha,
		baseRef: w.base_ref ?? null,
		portBase: w.port_base,
		state: w.state,
		note: w.note,
		createdBy: w.created_by,
		createdAt: w.created_at,
		closedAt: w.closed_at,
		cleanedAt: w.cleaned_at,
		...(git !== undefined ? { git } : {}),
	};
}
