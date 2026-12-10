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

import { dbQuery } from "../db.js";
import type { DockerManager } from "../dockerManager.js";
import { logger } from "../logger.js";
import { type AcpConfig, type AgentRow, CONTEXT_RE, type HeldBy, RUNNER_FILE } from "./agents.js";
import { redactorFor } from "./projectSecrets.js";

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
	port_base: number;
	state: WorkState;
	note: string | null;
	/** `owner` or the creating agent's name. */
	created_by: string;
	created_at: string;
	closed_at: string | null;
	cleaned_at: string | null;
}

/** A refusal with its HTTP status, error code and what the caller needs to act on it. */
export class WorkError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

// ── Container scripts ($1 = id, $2 = base ref or sha) ──────────────────────

const ws = WORKSPACE;
// What is in the way, the free space and the base, without changing anything.
// `exists=` lines: the worktree dir, an old ACP session of that context (it
// would be resumed), the branch — any of them refuses the work.
export const PREFLIGHT = `id=$1 base=$2
cd ${ws} || exit 3
[ "$(git rev-parse --show-toplevel 2>/dev/null)" = ${ws} ] || { echo not-a-repo; exit 0; }
echo "free_kb=$(df -Pk . | awk 'NR==2 {print $4}')"
[ -e ".st/ctx/$id" ] && echo exists=directory
[ -e ".st/acp/ctx/$id.json" ] && echo exists=session
git show-ref --verify --quiet "refs/heads/work/$id" && echo exists=branch
timeout 20 git fetch --quiet origin >/dev/null 2>&1 || echo fetch=failed
if [ -z "$base" ]; then base=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null) || base=HEAD; fi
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
// Ignored paths a cleaning may lose: regenerable build output only. Fixed list
// (D8): anything else ignored — a .env, test results, screenshots — holds it.
const REGENERABLE = ["node_modules", "dist"];
// Whether /proc/<pid> ($1) is a process of work $id: `why` = cwd (its cwd in
// the worktree $dir), env (ST_WORK=<id> in its environment), unreadable (a
// doubt — unless, a moment later, it has ended: it was exiting) or empty; `cmd`
// its command line, cut. A zombie has no cwd and runs nothing.
const OF_WORK = String.raw`zombie() { [ "$(sed -n 's/.*) \(.\).*/\1/p' "$1/stat" 2>/dev/null)" = Z ]; }
gone() { sleep 0.2; ! [ -d "$1" ] || zombie "$1"; }
ofWork() {
	why= cmd=
	zombie "$1" && return
	cwd=$(readlink "$1/cwd" 2>/dev/null)
	if [ -z "$cwd" ]; then gone "$1" || why=unreadable; return; fi
	cmd=$(tr '\0' ' ' < "$1/cmdline" 2>/dev/null | cut -c1-60)
	case "$cwd" in "$dir" | "$dir"/*) why=cwd; return ;; esac
	if ! e=$(tr '\0' '\n' < "$1/environ" 2>/dev/null); then gone "$1" || why=unreadable; return; fi
	printf '%s\n' "$e" | grep -qxF "ST_WORK=$id" && why=env
}`;
// What of work $1 is still running that closing it would leave behind ($2 =
// "kill": and first, ends it). Not the processes of an ACP session still open
// in a slot — the agent's CLI, its MCP servers, a task it started: they
// descend from that slot's runner, and the slot closes that session for a work
// no longer active (the claim's X-ST-Release), which ends them. What does not
// descend from a runner (started with setsid/nohup, from the Terminal, left by
// a session already closed) nothing would ever end. One `proc=<pid> <why>
// <cmd>` line each. The kill: TERM, up to 5 s, then KILL, up to 1 s; a process
// group only when every member of it is one of these (a background job of a
// non-interactive shell shares that shell's group), else the process alone —
// never a runner, its adapter or anything else that is not of the work.
export const PROCS = String.raw`id=$1 mode=$2 dir=${ws}/.st/ctx/$1
${OF_WORK}
field() { sed -n "s/.*) . \([0-9]*\) \([0-9]*\) .*/\\$1/p" "/proc/$2/stat" 2>/dev/null; }
session() {
	q=$1 n=0
	while [ -n "$q" ] && [ "$q" -gt 1 ] && [ "$n" -lt 100 ]; do
		tr '\0' ' ' < "/proc/$q/cmdline" 2>/dev/null | grep -qF "${RUNNER_FILE}" && return 0
		q=$(field 1 "$q") n=$((n + 1))
	done
	return 1
}
sweep() {
	found= lines=
	for p in /proc/[0-9]*; do
		pid=$(basename "$p")
		[ "$pid" = "$$" ] && continue
		ofWork "$p"
		[ -n "$why" ] || continue
		session "$pid" && continue
		found="$found $pid"
		lines="$lines
proc=$pid $why $cmd"
	done
}
signal() {
	for pid in $found; do
		pg=$(field 2 "$pid")
		[ -n "$pg" ] || continue
		whole=1
		for q in /proc/[0-9]*; do
			[ "$(field 2 "$(basename "$q")")" = "$pg" ] || continue
			case " $found " in *" $(basename "$q") "*) ;; *) whole=0; break ;; esac
		done
		if [ "$whole" = 1 ]; then kill -s "$1" -- "-$pg" 2>/dev/null; else kill -s "$1" "$pid" 2>/dev/null; fi
	done
}
sweep
if [ "$mode" = kill ] && [ -n "$found" ]; then
	signal TERM
	i=0
	while [ "$i" -lt 25 ]; do
		sleep 0.2
		left=
		for pid in $found; do [ -d "/proc/$pid" ] && ! zombie "/proc/$pid" && left="$left $pid"; done
		found=$left
		[ -z "$found" ] && break
		i=$((i + 1))
	done
	if [ -n "$found" ]; then signal KILL; sleep 1; fi
	echo killed
	sweep
fi
[ -n "$lines" ] && printf '%s\n' "$lines" | sed '/^$/d'
exit 0`;
// Every check of a cleaning ($3 = "remove": and, with no reason, the removal).
// One `reason=` line per doubt; any doubt ⇒ nothing is removed. Processes: one
// with its cwd in the worktree or ST_WORK=<id> in its environment (the work's
// ACP session, a server it left) — and one that cannot be read is a doubt too.
// Commits: the branch tip reachable from a local remote-tracking ref, or listed
// by `git ls-remote origin` (refs/pull/N/head survives a squash merge whose
// branch was deleted), or still the base. Ignored paths with --ignored=matching:
// each ignored path itself, never a parent directory that only holds ignored
// content (the default mode would report `web/` for `web/dist/`).
// `git worktree remove` WITHOUT --force;
// branch, ACP session file and transcript stay.
export const CLEAN = String.raw`id=$1 base=$2 mode=$3 dir=${ws}/.st/ctx/$1
cd ${ws} || exit 3
[ -e "$dir" ] || { echo absent; exit 0; }
bad=0
r() { echo "reason=$*"; bad=1; }
${OF_WORK}
for p in /proc/[0-9]*; do
	pid=$(basename "$p")
	[ "$pid" = "$$" ] && continue
	ofWork "$p"
	case "$why" in
	cwd) r "proceso $pid ($cmd) con cwd en el trabajo" ;;
	env) r "proceso $pid ($cmd) del trabajo (ST_WORK)" ;;
	unreadable) r "proceso $pid ilegible" ;;
	esac
done
st=$(git -C "$dir" status --porcelain 2>/dev/null) || r "git status falló"
[ -n "$st" ] && r "cambios sin commitear: $(printf '%s\n' "$st" | head -5 | tr '\n' ' ')"
if tip=$(git rev-parse --verify --quiet "refs/heads/work/$id"); then
	if [ "$tip" != "$base" ] && [ -z "$(git for-each-ref --count=1 --contains "$tip" refs/remotes)" ]; then
		if ls=$(timeout 30 git ls-remote origin 2>/dev/null); then
			printf '%s\n' "$ls" | grep -q "^$tip[[:space:]]" || r "commits sin publicar: la punta de work/$id ($tip) no está en ninguna ref remota"
		else r "git ls-remote origin falló: no se puede comprobar que los commits estén publicados"; fi
	fi
else r "no existe la rama work/$id"; fi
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
	 * remote's default branch after a best-effort fetch.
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

		const pre = parse((await sh(PREFLIGHT, id, base)).stdout);
		if (pre.has("not-a-repo"))
			throw new WorkError(409, "not-a-repo", { reason: `${WORKSPACE} no es un repositorio git` });
		const found = pre.get("exists") ?? [];
		if (found.length)
			throw new WorkError(409, "work-path-exists", {
				found,
				reason:
					"ya hay algo de ese id en el workspace (directorio, sesión ACP vieja o rama): no se reemplaza",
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
		// The ref the worktree started from, as resolved (with no base and no
		// origin/HEAD it is the main checkout's HEAD): said in the answer.
		const resolved = pre.get("base")?.[0];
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
		if (ok) return { work: await this.activate(row, sha), created: true, base: resolved };
		const seen = await this.inspect(sh, id).catch(() => ({ state: "unknown", sha: null }));
		if (seen.state === "ok")
			return { work: await this.activate(row, seen.sha), created: true, base: resolved };
		throw this.incomplete(row, seen.state);
	}

	/** Runs one of the fixed scripts in the agent's container; null if it is not running. */
	private async shell(target: AgentRow): Promise<Shell | null> {
		const containerId = await this.docker.runningContainerId(
			`st-${target.session_id.slice(0, 12)}`,
		);
		if (!containerId) return null;
		return (script, ...args) =>
			this.docker.execCapture(target.session_id, ["sh", "-c", script, "sh", ...args], {
				containerId,
				maxBytes: 16 * 1024,
				timeoutMs: EXEC_TIMEOUT_MS,
				env: { GIT_TERMINAL_PROMPT: "0" },
			});
	}

	/**
	 * Messages of the work that are still to run or running (ids), and the
	 * work's requests to other agents not finished yet: their answer (the
	 * reply trigger's, or the unfinished notice) comes back INTO the work
	 * (`from_context`), so closing before it lands would leave that answer
	 * pending in a closed work — run in a worktree that may be gone, or
	 * failed, i.e. lost (E5 #201).
	 */
	private async busy(w: WorkRow): Promise<number[]> {
		const r = await dbQuery<{ id: number }>(
			`SELECT m.id FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.to_id
			 WHERE m.owner_user_id = ?1 AND a.agent_id = ?2 AND m.context = ?3 AND m.state IN ('pending', 'running')
			 UNION
			 SELECT m.id FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.from_id
			 WHERE m.owner_user_id = ?1 AND a.agent_id = ?2 AND m.from_context = ?3 AND m.kind = 'request' AND m.state IN ('pending', 'running')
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
	 *
	 * Closing declares the work finished, so nothing of it may be left running
	 * (#373): a slot holding its session with an open task (`held`: the slot
	 * would keep only that key, which can no longer receive anything), or a
	 * process of it that no slot would end (PROCS). `kill` — explicit, never
	 * automatic — ends those processes first; a held session's tasks end when
	 * its slot closes the session, which it does for a work no longer active.
	 * A message of it pending or running is never killed: still `work-busy`.
	 */
	async close(
		w: WorkRow,
		target: AgentRow,
		o: { kill: boolean; held: HeldBy[] },
	): Promise<WorkRow> {
		if (w.state !== "active") throw new WorkError(409, "work-not-active", { state: w.state });
		const messages = await this.busy(w);
		if (messages.length) throw new WorkError(409, "work-busy", { messages });
		const held = o.held.filter((h) => h.work === w.id).map(({ since }) => ({ since }));
		if (held.length && !o.kill)
			throw new WorkError(409, "work-busy", { messages: [], held, processes: [] });
		const processes = await this.leftRunning(w, target, o.kill);
		if (processes.length) throw new WorkError(409, "work-busy", { messages: [], held, processes });
		const r = await dbQuery<WorkRow>(
			`UPDATE agent_works SET state = 'closed', closed_at = ${NOW}
			 WHERE owner_user_id = ?1 AND id = ?2 AND state = 'active'
				AND NOT EXISTS (SELECT 1 FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.to_id
					WHERE m.owner_user_id = ?1 AND a.agent_id = ?3 AND m.context = ?2 AND m.state IN ('pending', 'running'))
				AND NOT EXISTS (SELECT 1 FROM agent_messages m JOIN acp_agents a ON a.owner_user_id = m.owner_user_id AND a.name = m.from_id
					WHERE m.owner_user_id = ?1 AND a.agent_id = ?3 AND m.from_context = ?2 AND m.kind = 'request' AND m.state IN ('pending', 'running'))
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

	/** PROCS in the agent's container (none if it is not running: nothing runs there), its findings redacted. */
	private async leftRunning(
		w: WorkRow,
		target: AgentRow,
		kill: boolean,
	): Promise<Array<{ pid: number; why: string; command: string }>> {
		const sh = await this.shell(target);
		if (!sh) return [];
		let out: Map<string, string[]>;
		try {
			const r = await sh(PROCS, w.id, kill ? "kill" : "check");
			out = parse(r.stdout);
			if (r.exitCode !== 0) throw new Error(`exit ${r.exitCode ?? "desconocido"}`);
		} catch (err) {
			throw new WorkError(503, "work-unchecked", {
				reason: `no se pudo comprobar qué procesos del trabajo siguen vivos: ${(err as Error).message}`,
			});
		}
		if (kill) logger.info(`[acp] work ${w.id}: its processes killed on close`);
		const redact = await redactorFor(w.owner_user_id);
		return (out.get("proc") ?? []).map((line) => {
			const [pid, why, ...cmd] = line.split(" ");
			return { pid: Number(pid), why, command: redact(cmd.join(" ").trim()) };
		});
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
		if (!sh) reasons.push("la sesión del agente no está corriendo: no se puede comprobar");
		else {
			try {
				const res = await sh(CLEAN, w.id, w.base_sha ?? "", reasons.length ? "check" : "remove");
				const out = parse(res.stdout);
				reasons.push(...(out.get("reason") ?? []));
				done = out.has("removed") || out.has("absent");
				if (!done && !reasons.length)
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
		const note = reasons.join("; ").slice(0, 2000);
		await dbQuery(
			"UPDATE agent_works SET state = 'cleanup-pending', note = ? WHERE owner_user_id = ? AND id = ? AND state IN ('closed', 'cleanup-pending')",
			[note, w.owner_user_id, w.id],
		);
		throw new WorkError(409, "cleanup-pending", { reasons });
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

	private async activate(row: WorkRow, sha: string | null): Promise<WorkRow> {
		const r = await dbQuery<WorkRow>(
			`UPDATE agent_works SET state = 'active', base_sha = COALESCE(base_sha, ?), note = NULL
			 WHERE owner_user_id = ? AND id = ? AND state IN ('creating', 'active') RETURNING *`,
			[sha, row.owner_user_id, row.id],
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

/** What the API shows of a work. */
export function workView(w: WorkRow & { agent?: string }) {
	return {
		id: w.id,
		agent: w.agent,
		projectId: w.project_id,
		conversationId: w.conversation_id ?? null,
		branch: w.branch,
		dir: workDir(w.id),
		baseSha: w.base_sha,
		portBase: w.port_base,
		state: w.state,
		note: w.note,
		createdBy: w.created_by,
		createdAt: w.created_at,
		closedAt: w.closed_at,
		cleanedAt: w.cleaned_at,
	};
}
