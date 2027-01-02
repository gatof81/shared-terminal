/**
 * acp/agents.ts — ACP agents.
 *
 * An agent is a session whose container runs the ST runner
 * (acp-runtime/runner.mjs): a direct ACP client driving a provider adapter
 * (claude-agent-acp today). Docker stays provider-neutral: the adapter and the
 * runner live in a read-only runtime directory bound into the container at
 * spawn, one directory per pinned adapter version, installed apart from any
 * image (`acp-runtime/install.sh`).
 *
 * `agent_messages` (migration v21) is the single message store: the
 * person's messages, agent → agent messages and their results. The runner
 * claims ONE message at a time; Shared Terminal never resends a message whose
 * run was interrupted (it becomes `uncertain`; only the owner requeues it).
 *
 * Activity (tool calls, background tasks, the text being written) is
 * process-local and in memory: it is the live view, not history. History is
 * the messages and their results.
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isBootstrapPending } from "../bootstrapHold.js";
import { dbQuery } from "../db.js";
import { parseDbUtc } from "../dbTime.js";
import type { AgentLifecycleHooks, DockerManager } from "../dockerManager.js";
import { intFromEnv } from "../envInt.js";
import { logger } from "../logger.js";
import { deriveSubkey } from "../secrets.js";
import type { AcpAgentInfo, AgentProfile } from "../wire.js";
import { WARN_CROSSED_SQL } from "./budgets.js";
import { claimPause } from "./claimPause.js";
import { maxContinuationsFromEnv } from "./continuation.js";
import {
	DEFAULT_MANAGER_PROFILE,
	type ManagerChallenge,
	type ManagerProfile,
	type ProfilePatch,
} from "./managerProfile.js";
import { redactDeep, redactorFor, redactSecrets } from "./projectSecrets.js";
import { RUNNER_FILES } from "./runnerFiles.js";
import { usageJson } from "./usage.js";
import { type Wait, waitReasons } from "./waitReason.js";
import { closingWaits } from "./waitRow.js";

/** Slots an agent runs: 1..max_concurrency (bounded, whatever the row says). */
const slotsOf = (agent: AgentRow) =>
	Array.from(
		{ length: Math.min(Math.max(agent.max_concurrency ?? 1, 1), MAX_SLOTS) },
		(_, i) => i + 1,
	);

// ── Configuration ─────────────────────────────────────────────────────────

export interface AcpConfig {
	/** Host path (== backend path, like WORKSPACE_ROOT) of the runtime dir. */
	runtimeDir: string;
	/** Directory name of the default adapter bundle, e.g. `claude-acp-0.108.0`. */
	defaultRuntime: string;
	defaultModel: string;
	/** Technical cap of one message body, bytes. Bigger content goes as an attachment. */
	maxMessageBytes: number;
	/** URL the runner uses to reach this backend from inside a session container. */
	backendUrl: string;
	/** Where the packaged runner files are (copied into `<runtimeDir>/st` at boot). */
	runnerSrc: string;
	/** Watchdog period: how often each running agent's runner loop is checked. */
	watchdogMs: number;
	/** Loop guard: the deepest agent → agent request a person's message may start. */
	maxDepth: number;
	/** Messages running at once on this backend, all agents together (ACP_MAX_RUNNING). */
	maxRunning: number;
	/** Round budget: agent → agent requests allowed under one person's message (ACP_MAX_CHAIN). */
	maxChain: number;
	/** Free space the agent's workspace must have to create a work (ACP_WORK_MIN_FREE_MB). */
	workMinFreeMb: number;
	/** Agent → agent requests a goal (root task) starts with (ACP_GOAL_BUDGET); only the person raises it. */
	goalBudget: number;
	/** Agent → agent requests one task allows (ACP_TASK_BUDGET), unless the person raised its own. */
	taskBudget: number;
	/** Install the deterministic test adapter as runtime `st-test-agent` (ACP_TEST_RUNTIME=1). */
	testRuntime: boolean;
	/** Continuations per agent and day (ACP_MAX_CONTINUATIONS, 20): past it, held (6B, #520). */
	maxContinuations: number;
}

export function acpConfigFromEnv(
	workspaceRoot: string,
	port: number,
	env: NodeJS.ProcessEnv = process.env,
): AcpConfig {
	return {
		runtimeDir: env.ACP_RUNTIME_DIR ?? path.join(workspaceRoot, ".acp-runtime"),
		defaultRuntime: env.ACP_DEFAULT_RUNTIME ?? "claude-acp-0.108.0",
		defaultModel: env.ACP_DEFAULT_MODEL ?? "claude-sonnet-5-5",
		maxMessageBytes: intFromEnv(env, "ACP_MESSAGE_MAX_BYTES", 256 * 1024),
		watchdogMs: intFromEnv(env, "ACP_WATCHDOG_MS", 30_000),
		maxDepth: intFromEnv(env, "ACP_MAX_DEPTH", DEFAULT_MAX_DEPTH),
		maxRunning: intFromEnv(env, "ACP_MAX_RUNNING", 6),
		maxChain: intFromEnv(env, "ACP_MAX_CHAIN", 40),
		goalBudget: intFromEnv(env, "ACP_GOAL_BUDGET", 150, 0),
		taskBudget: intFromEnv(env, "ACP_TASK_BUDGET", 40, 0),
		maxContinuations: maxContinuationsFromEnv(env),
		// 20 GiB: the workspace shares its filesystem with everything else, and the
		// nightly backup refuses to run under 15 GiB free — a lower floor would let
		// works be created long after the host stopped getting backups.
		workMinFreeMb: intFromEnv(env, "ACP_WORK_MIN_FREE_MB", 20480, 0),
		testRuntime: env.ACP_TEST_RUNTIME === "1",
		backendUrl: env.ACP_BACKEND_URL ?? `http://st-backend:${port}`,
		// src/acp (tsx) and dist/acp (image, which copies it to /acp-runtime)
		// both resolve to <repo or image root>/acp-runtime.
		runnerSrc: env.ACP_RUNNER_SRC ?? path.resolve(__dirname, "../../../acp-runtime"),
	};
}

const RUNTIME_MOUNT = "/opt/st-acp";
const TEST_RUNTIME = "st-test-agent";
// Slot 1 keeps exactly the names it had before there were slots (lock, log,
// process command line), so a one-slot agent is the runner of always. Slot k ≥ 2
// carries k in every name and as the runner's argument.
const sfx = (slot: number) => (slot === 1 ? "" : `-${slot}`);
const runnerLock = (slot: number) => `/tmp/st-acp-runner${sfx(slot)}.lock`;
const runnerLog = (slot: number) => `/tmp/st-acp-runner${sfx(slot)}.log`;
const runnerCmd = (slot: number) =>
	`node --no-warnings ${RUNTIME_MOUNT}/st/runner.mjs${slot === 1 ? "" : ` ${slot}`}`;
/** Upper bound of `max_concurrency` (PATCH /agents/:name). */
export const MAX_SLOTS = 4;
// Liveness of ONE slot from the processes themselves (never from silence, never
// by taking the lock — a probe holding it would make a concurrent launch give up):
// exit 0: the slot's restart loop is there (alive);
// exit 3: no loop, but the slot's runner (or a holder of its launch lock) still
//         lives — unsupervised, NOT dead: launching would make a second runner
//         on the same ACP session, so nothing is launched; when it exits, the
//         next probe sees 1;
// exit 1: nothing (dead — safe to launch, still under `flock -n`).
// Patterns are anchored at both ends of the slot's own command (its log file
// for the loop, its argument for the runner), so slots never match each other
// and never this probe's own `sh -c`.
function runnerProbe(slot: number): string {
	const cmd = runnerCmd(slot).replace(/\./g, "\\.");
	return [
		`pgrep -f '^sh -c while true; do ${cmd} >> ${runnerLog(slot).replace(/\./g, "\\.")} ' >/dev/null && exit 0`,
		`pgrep -f '^${cmd}$' >/dev/null && exit 3`,
		`i=$(stat -c %i ${runnerLock(slot)} 2>/dev/null) && grep -q ":$i " /proc/locks && exit 3`,
		"exit 1",
	].join("\n");
}
// Names an agent can be addressed by (`st send @name`). `owner` and `system`
// are the person and Shared Terminal itself.
export const AGENT_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/;
/** An execution context name; it becomes a directory `.st/ctx/<name>/` in the workspace. */
export const CONTEXT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RESERVED_NAMES = new Set(["owner", "system", "all"]);

export function agentNameError(name: unknown): string | null {
	if (typeof name !== "string" || !AGENT_NAME_RE.test(name))
		return "agent name must match ^[a-z][a-z0-9-]{1,31}$";
	if (RESERVED_NAMES.has(name)) return `agent name '${name}' is reserved`;
	return null;
}

// ── Rows ──────────────────────────────────────────────────────────────────

/** A `manager_profile` row (v61, 8D columns v62). */
interface ManagerProfileRow {
	owner_user_id: string;
	display_name: string;
	hue: number;
	style: ManagerProfile["style"];
	detail: ManagerProfile["detail"];
	initiative: ManagerProfile["initiative"];
	instructions: string;
	timezone: string;
	proactive: number;
	proactive_at: string | null;
	digest_on: number;
	digest_time: string;
	/** ISO weekdays as digits, ascending: «12345» is Monday to Friday. */
	digest_days: string;
	digest_cover: string;
	quiet_from: string;
	quiet_to: string;
	/** «Quién es», in the person's words (v71); '' = none. */
	identity: string;
	/** «Te cuestiona» (v71). */
	challenge: ManagerChallenge;
	updated_at: string;
}

function profileOf(r: ManagerProfileRow): ManagerProfile {
	return {
		displayName: r.display_name,
		hue: Number(r.hue),
		style: r.style,
		detail: r.detail,
		initiative: r.initiative,
		instructions: r.instructions,
		timezone: r.timezone,
		proactive: Number(r.proactive) === 1,
		proactiveAt: r.proactive_at,
		digestOn: Number(r.digest_on) === 1,
		digestTime: r.digest_time,
		digestDays: [...r.digest_days].map(Number),
		digestCover: r.digest_cover,
		quietFrom: r.quiet_from,
		quietTo: r.quiet_to,
		updatedAt: r.updated_at,
	};
}

/**
 * When this agent began, in `agent_messages.created_at`'s format (#209). A
 * name can be taken again after its agent's session was deleted, and messages
 * and attachments name their agent by name: an agent's own reads start here,
 * so a new @x never reads what was said to or by an earlier @x.
 * `acp_agents.created_at` is `datetime('now')` (seconds, no zone).
 */
export function agentSince(agent: Pick<AgentRow, "created_at">): string {
	const t = agent.created_at;
	return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t) ? `${t.replace(" ", "T")}.000Z` : t;
}

/** Whether a message is of this agent's life (see `agentSince`). */
export function ofAgentLife(
	agent: Pick<AgentRow, "created_at">,
	msg: Pick<MessageRow, "created_at">,
): boolean {
	return msg.created_at >= agentSince(agent);
}

export interface AgentRow {
	agent_id: string;
	session_id: string;
	owner_user_id: string;
	name: string;
	runtime: string;
	model: string | null;
	created_at: string;
	/** The project this agent takes part in (v22); NULL = none. */
	project_id: string | null;
	/** Reasoning effort the runner asks its adapter for (v23); NULL = "default" (the CLI decides). */
	effort: string | null;
	/** Slots (messages at once) this agent runs, 1..MAX_SLOTS (v24). */
	max_concurrency: number;
	/** 1 = conversations may run at once in the main checkout (v31); 0 = one at a time there. */
	parallel_conversations: number;
	/** 1 = its sessions load the Claude account's connectors (v64, #1705); 0 = off. Never for a Manager. */
	account_connectors: number;
	/** `developer`, or `manager`: the person's Manager, in their personal space (v60, 8B). */
	profile: AgentProfile;
	/** Raised by «Reiniciar contexto» (v60, ajustes §6): the runner opens new sessions past it. */
	context_epoch: number;
}

export type MessageState = "pending" | "running" | "done" | "failed" | "uncertain";

export interface MessageRow {
	id: number;
	owner_user_id: string;
	from_id: string;
	to_id: string;
	kind: "request" | "reply";
	reply_to: number | null;
	body: string;
	state: MessageState;
	attempts: number;
	created_at: string;
	started_at: string | null;
	finished_at: string | null;
	result_text: string | null;
	stop_reason: string | null;
	note: string | null;
	/** Scope (v22): NULL = direct message, else posted in that project's chat. */
	project_id: string | null;
	/** Hops from the person's message (loop guard); 0 = sent by a person. */
	depth: number;
	client_id: string | null;
	/** Execution context (v24): NULL = the main checkout; a name = that work. */
	context: string | null;
	/** The sender's context of an agent's request: where its reply goes back (v24). */
	from_context: string | null;
	/** Slot that took it while running (v24); kept afterwards as a record. */
	slot: number | null;
	/** The person's message this agent chain started from (v25); NULL = this is a root. */
	root_id: number | null;
	/** The conversation (v27) it belongs to; NULL = the Archive (before conversations). */
	conversation_id: string | null;
	/** A Manager's request (v68): the person's conversation (T) its reply goes back to; NULL = its own. */
	reply_conversation_id: string | null;
	/** A Manager's request (v69, 8C.1): what it asks; NULL = a notice, 8C's, or not a Manager's request. */
	request_type: EncargoType | null;
	/** A Manager's request (v71): how it was written; NULL = drafted by the Manager. */
	provenance: Provenance | null;
	/** The person's message to the Manager (v71): NULL = deduce it, `new`, `none` or a thread's id. */
	thread_choice: string | null;
	/** 1 = the person sent it to "the whole team" (one row per agent, resolved at send). */
	team: number;
	/** The person reviewed this `uncertain` run without requeueing it (v27). */
	reviewed_at: string | null;
	/** On the runner's recovery message: the interrupted message it reports on (v27). */
	recovery_of: number | null;
	/** The task (v29) it is part of; NULL = none. */
	task_id: number | null;
	/** 1 = its session was given a [st-contexto] block (v53; the text: message_context). */
	context_sent?: number;
	/** Cancelled while it waited (v31): `failed` without having run from there. */
	cancelled_at: string | null;
	/** Last time the person changed its text while it waited (v31). */
	edited_at: string | null;
	/** Token usage the adapter reported for the run (v38, `usage.ts`); NULL = none reported. */
	usage_json: string | null;
	/** Times the person requeued it after an interruption (v43). */
	requeues: number;
	/** 1 = a notice (v46): an agent's request whose done result wakes no one (no reply). */
	notice: number;
	/** The external wait whose result this message delivers (v47, 5C); NULL = none. */
	wait_id: number | null;
	/** That wait's structured summary as delivered (JSON, externalWaits.ts `waitSummary`): the UI's variant. */
	wait_json: string | null;
}

/**
 * The SESSION KEY of a message (4.5): the ACP session it runs in, the only
 * thing that says where it runs — `w:<work>` for a work's message (it keeps its
 * conversation but runs in the work's session and worktree), else
 * `c:<conversation>` in the main checkout (`c:` = no conversation). The runner's
 * `keyOf` and `keySql` are this same function.
 */
export const sessionKey = (m: Pick<MessageRow, "context" | "conversation_id">): string =>
	m.context !== null ? `w:${m.context}` : `c:${m.conversation_id ?? ""}`;
const keySql = (m: string) =>
	`COALESCE('w:' || ${m}.context, 'c:' || COALESCE(${m}.conversation_id, ''))`;

export type QuestionState = "open" | "answered" | "delivered" | "withdrawn" | "orphaned";

export interface QuestionRow {
	id: number;
	owner_user_id: string;
	agent: string;
	message_id: number | null;
	/** JSON: the ACP form elicitation as the adapter sent it ({message, requestedSchema, …}). */
	request: string;
	state: QuestionState;
	/** JSON: the ACP elicitation response ({action, content?}). */
	answer: string | null;
	created_at: string;
	answered_at: string | null;
	delivered_at: string | null;
	note: string | null;
}

/** What the live channel (/ws/acp) pushes to an owner's browsers. */
export type AcpEvent =
	| { type: "message"; message: MessageRow }
	| { type: "question"; question: QuestionRow }
	| { type: "activity"; agent: string; events: ActivityEvent[] }
	| { type: "agents" }
	| { type: "conversation"; conversation: Record<string, unknown> }
	| { type: "task"; task: Record<string, unknown> }
	/** A knowledge entry written (its list view), or purged (#523, acp/knowledge.ts). */
	| {
			type: "knowledge";
			knowledge?: Record<string, unknown>;
			purged?: { id: number; projectId: string | null };
	  }
	/** The person saved a message, or unsaved it (acp/search.ts). */
	| { type: "saved"; messageId: number; saved: boolean }
	/** Deleted for good (#13): a topic, or one part of the Archive. The client reloads. */
	| { type: "deleted"; conversationId?: string; projectId?: string; agent?: string }
	/** An external wait changed (externalWaits.ts `waitView`). */
	| { type: "wait"; projectId: string; wait: Record<string, unknown> }
	/** A Manager's reminder changed (8D, acp/reminders.ts): «Avisos» reloads it. */
	| { type: "reminder"; projectId: string; id: number }
	/**
	 * Reminders delivered in one pass for one person (8D·4): the push's
	 * input. Each carries its wait (to claim `notified_at`), the person's
	 * text and its hours; nothing of a model or a project.
	 */
	| {
			type: "reminders-delivered";
			reminders: Array<{
				waitId: number;
				messageId: number;
				text: string;
				dueAt: string;
				late: boolean;
				projectId: string;
				conversationId: string | null;
			}>;
	  }
	/** A project's access diagnosis changed or started (#335, externalWaits.ts `ProjectAccess`). */
	| {
			type: "automation-access";
			projectId: string;
			testedAt: string | null;
			items: Array<{ key: string; state: string; permission?: string; env?: string }>;
			failedAt: string | null;
			testing: boolean;
	  }
	/** The server-wide automation stop changed (externalWaits.ts `setAutomationStop`). */
	| { type: "automation-stop"; stopped: boolean; since: string | null }
	/** A project's automation changed: mode, repo or read state (externalWaits.ts `projectView`). */
	| {
			type: "automation";
			projectId: string;
			automation: string;
			repo: string | null;
			read: Record<string, unknown>;
	  }
	/**
	 * A root crossed 80 % of its budget (#964, acp/budgets.ts): once per root
	 * and limit. The push says it; /inbox lists it until dismissed or raised.
	 */
	| {
			type: "budget-warn";
			projectId: string;
			task: { id: number; title: string; used: number; limit: number };
	  };

/** A message as an agent's state names it: where it is (conversation, work). */
export interface MessageRef {
	id: number;
	conversationId: string | null;
	/** The work it runs in; null = the agent's main checkout. */
	work: string | null;
	/** The task it belongs to (`agent_messages.task_id`). */
	taskId: number | null;
	/** Since when: started (running) or posted (queued, unanswered), ISO. */
	since: string;
}

/** Another message of the agent running now, for the prompt's header (st-msg «también corren»). */
interface OtherRun {
	id: number;
	taskId: number | null;
	work: string | null;
	conversation: { id: string; title: string | null } | null;
	since: string;
}

export interface AgentLoad {
	/** Ids of the messages the agent is working on, oldest first (one per slot it runs). */
	running: number[];
	pending: number;
	/** The same running messages, with their conversation and work. */
	runningIn: MessageRef[];
	/** Its queue in id order (the claim's order within a key), and why each one waits. */
	queue: Array<MessageRef & { wait: Wait }>;
	/** Its requests to other agents not answered yet: what it waits for. */
	waitingFor: Array<MessageRef & { agent: string }>;
	/** Its open questions to the person, oldest first. */
	questions: OpenQuestion[];
}

/** A slot kept in a conversation (or work) by a process left running there: «proceso en curso». */
interface HeldBy {
	conversationId: string | null;
	work: string | null;
	/** When the slot was first seen held there. */
	since: string;
}
const HELD_TTL_MS = 60_000;
/**
 * An adapter's error as the runner reports it (#296): it is shown in
 * `/agents`, so redacted like any agent text — an adapter's message may quote
 * a command line or an environment — and one line without control or format
 * characters, at most `max` characters.
 */
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
async function adapterError(ownerUserId: string, v: unknown, max: number): Promise<string | null> {
	if (typeof v !== "string" || !v) return null;
	const one = (await redactSecrets(ownerUserId, v)).replace(/[\p{C}\s]+/gu, " ").trim();
	const chars = Array.from(one);
	return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : one;
}
/**
 * Without a sign of life for this long (and nothing running: a long turn is
 * silent) a runner counts as down. Over the 60 s a runner without a login waits
 * before it exits, so that one reads as `login-needed`.
 */
const RUNNER_DOWN_MS = 90_000;
/** How long one slot's probe may take; also the least time between two probes asked for by a queued message (#375). */
const PROBE_TIMEOUT_MS = 10_000;
const sameHeld = (a: HeldBy, b: HeldBy) =>
	a.conversationId === b.conversationId && a.work === b.work;

/** An open question to the person: the agent stands still until it is answered. */
export interface OpenQuestion {
	id: number;
	messageId: number | null;
	conversationId: string | null;
}

interface LoginMethod {
	id: string;
	name: string;
	description: string;
	/** argv: the adapter's own login command (terminal-auth). */
	command: string[];
}

export interface ActivityEvent {
	seq: number;
	at: string;
	messageId: number | null;
	kind: string;
	[key: string]: unknown;
}

/** What a runner reported after asking its adapter for a model. */
/** What the runner reported after installing the shared skills into ~/.claude/skills. */
interface SkillsApplied {
	/** Hash of the packaged skills (12 hex), null if the install failed. */
	hash: string | null;
	/** The skills it installed (one with an own skill of the same name is not). */
	names: string[];
	/** Why some or all were not installed, if so. */
	error: string | null;
	at: string;
}

interface ModelApplied {
	/** The model id the runner asked for. */
	requested: string;
	/** The adapter's current model after the switch (its own id), null if it did not say. */
	current: string | null;
	/** Why the switch failed, if it did (the agent keeps its previous model). */
	error: string | null;
	at: string;
}

/**
 * What a runner reported after applying the effort to its adapter. The levels
 * are the adapter's own for `model` (the product hardcodes none); empty when
 * that model offers no effort.
 */
/** The main checkout's last sync check, as its runner reported it (#1706; memory only). */
type CheckoutState = NonNullable<AcpAgentInfo["checkout"]>;

interface EffortApplied {
	/** The model the runner had applied when it reported (its requested id). */
	model: string | null;
	/** The level the runner asked for ("default" = none pinned). */
	requested: string;
	/** The adapter's current level after the request, null if it offers none. */
	current: string | null;
	levels: string[];
	/** Why the level was not applied, if it was not (the agent keeps its previous one). */
	error: string | null;
	at: string;
}

/**
 * Validates a requested effort: a level-shaped string or null. Only the shape:
 * which levels exist is the adapter's answer for the agent's model. "default"
 * is stored as NULL (no level pinned). Returns undefined for a bad value.
 */
/** Same bytes at both paths; a missing or unreadable `b` is not the same. */
async function sameFile(a: string, b: string): Promise<boolean> {
	const [x, y] = await Promise.all([fs.readFile(a), fs.readFile(b).catch(() => null)]);
	return y !== null && x.equals(y);
}

/** Same entries (names, kinds, file bytes) under both directories, recursively. */
async function sameTree(a: string, b: string): Promise<boolean> {
	const [xs, ys] = await Promise.all([
		fs.readdir(a, { withFileTypes: true }),
		fs.readdir(b, { withFileTypes: true }).catch(() => null),
	]);
	if (ys === null || xs.length !== ys.length) return false;
	const kinds = new Map(ys.map((e) => [e.name, e.isDirectory()]));
	for (const e of xs) {
		const dir = kinds.get(e.name);
		if (dir === undefined || dir !== e.isDirectory()) return false;
		const [pa, pb] = [path.join(a, e.name), path.join(b, e.name)];
		if (!(await (dir ? sameTree(pa, pb) : sameFile(pa, pb)))) return false;
	}
	return true;
}

export function effortOf(v: unknown): string | null | undefined {
	if (v === null || v === "default") return null;
	return typeof v === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(v) ? v : undefined;
}

/** An agent's request refused because its task or its goal used up its budget (§5). */
export class BudgetError extends Error {
	constructor(
		readonly budget: "goal" | "task",
		readonly taskId: number,
		readonly goalId: number,
		readonly limit: number,
		readonly used: number,
	) {
		super(`${budget}-budget`);
	}
}

/**
 * An agent's request in task T to work W refused because the same recipient
 * already has T pending or running in another work (#516, spec v2 §2.2).
 */
export class TaskRunningElsewhereError extends Error {
	constructor(
		readonly taskId: number,
		readonly messageId: number,
		readonly work: string,
		readonly state: "pending" | "running",
		readonly since: string,
	) {
		super("task-running-elsewhere");
	}
}

/** A `clientId` already used for a different message to the same recipient. */
/** A wait's delivery whose INSERT wrote nothing (budget, recipient, mode, stop): the caller says why. */
export class WaitRefusedError extends Error {
	constructor(readonly waitId: number) {
		super("wait delivery refused");
	}
}

/**
 * Every condition of a wait's delivery (spec §7), in the INSERT that writes it
 * (send's parameters: ?1 owner, ?3 recipient, ?5 project, ?8 context, ?13
 * task, ?17 wait): the project live and `active`, the server not stopped, the
 * recipient an agent of that project whose session is not terminated, its work
 * `active`, its task not done, and the wait closed with its delivery still to
 * make. Atomic with the triggers that cancel a wait, whatever the order.
 */
const WAIT_DELIVERY_GUARD = `EXISTS (SELECT 1 FROM projects p WHERE p.project_id = ?5 AND p.owner_user_id = ?1
		AND p.archived_at IS NULL AND p.automation = 'active')
	AND NOT EXISTS (SELECT 1 FROM automation_stop)
	AND EXISTS (SELECT 1 FROM acp_agents a JOIN sessions s ON s.session_id = a.session_id
		WHERE a.owner_user_id = ?1 AND a.name = ?3 AND a.project_id = ?5 AND s.status != 'terminated')
	AND (?8 IS NULL OR EXISTS (SELECT 1 FROM agent_works k JOIN acp_agents a ON a.agent_id = k.agent_id
		WHERE k.owner_user_id = ?1 AND k.id = ?8 AND k.state = 'active' AND a.name = ?3))
	AND (?13 IS NULL OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = ?13 AND t.owner_user_id = ?1 AND t.status != 'done'))
	AND EXISTS (SELECT 1 FROM external_waits w WHERE w.id = ?17 AND w.owner_user_id = ?1
		AND w.state IN ('met', 'expired') AND w.delivery IS NULL)`;

/** A send into a topic archived (or deleted) after the caller read it (#347). */
export class ConversationArchivedError extends Error {
	constructor(readonly conversationId: string) {
		super("conversation-archived");
	}
}

/**
 * A requeue of a run whose work is no longer active (closed, being cleaned or
 * cleaned): pending again, it would carry a session key no slot can open.
 */
export class WorkNotActiveError extends Error {
	constructor(
		readonly work: string,
		readonly state: string | null,
	) {
		super("work-not-active");
	}
}

export class ClientIdConflictError extends Error {
	constructor(readonly existingId: number) {
		super("clientId already used for a different message");
	}
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
// The claim's guard (?1 owner, ?2 agent, ?3 slot, ?5 global cap): the slot is free and exists, the agent is under its
// cap and the backend under ACP_MAX_RUNNING — all in the writing statement.
// The running rows by their own index, pinned: for a slot the planner prefers
// idx_agent_messages_slot, i.e. everything the slot ever ran.
const RUN_GUARD = `NOT EXISTS (SELECT 1 FROM agent_messages y INDEXED BY idx_agent_messages_running WHERE y.owner_user_id = ?1 AND y.to_id = ?2 AND y.state = 'running' AND y.slot = ?3)
	AND ?3 <= (SELECT max_concurrency FROM acp_agents WHERE owner_user_id = ?1 AND name = ?2)
	AND (SELECT COUNT(*) FROM agent_messages y INDEXED BY idx_agent_messages_running WHERE y.owner_user_id = ?1 AND y.to_id = ?2 AND y.state = 'running')
		< (SELECT max_concurrency FROM acp_agents WHERE owner_user_id = ?1 AND name = ?2)
	AND (SELECT COUNT(*) FROM agent_messages y INDEXED BY idx_agent_messages_running WHERE y.state = 'running') < ?5`;
// Exclusion (?1 owner, ?2 agent): nothing running may have the same session
// key as `m` — and, unless the agent runs conversations in parallel, two
// messages in the main checkout (no context) never run at once.
const excluded = (m: string) => `EXISTS (SELECT 1 FROM agent_messages x
		WHERE x.owner_user_id = ?1 AND x.to_id = ?2 AND x.state = 'running'
		AND (${keySql("x")} = ${keySql(m)}
			OR (x.context IS NULL AND ${m}.context IS NULL AND NOT EXISTS (SELECT 1 FROM acp_agents p
				WHERE p.owner_user_id = ?1 AND p.name = ?2 AND p.parallel_conversations = 1))))`;
// Affinity (AcpAgents.claim): the last message each slot under the cap started —
// the session it may still hold open. One index search per slot, worked out
// ONCE per claim: never the agent's history (R25), whatever the candidates.
const LAST_OF_SLOT = `last AS MATERIALIZED (SELECT h.slot, ${keySql("h")} AS key, h.started_at, h.id
	FROM json_each('[${Array.from({ length: MAX_SLOTS }, (_, i) => i + 1)}]') k
	JOIN agent_messages h ON h.id = (SELECT x.id FROM agent_messages x INDEXED BY idx_agent_messages_slot
		WHERE x.owner_user_id = ?1 AND x.to_id = ?2 AND x.slot = k.value
		ORDER BY x.started_at DESC, x.id DESC LIMIT 1)
	WHERE k.value <= (SELECT max_concurrency FROM acp_agents WHERE owner_user_id = ?1 AND name = ?2))`;
const ACTIVITY_MAX = 500;
/**
 * The Manager's requests under one person's message toward one project, its
 * `--again`s included (8C §4.1): cuts an endless back-and-forth between the
 * Manager and a team before the chain's round budget does.
 */
export const MANAGER_REQUESTS_MAX = 5;
/** What a Manager's request asks (8C.1 §2.1); `st send` without `--type` is a `consulta`. */
export const ENCARGO_TYPES = ["consulta", "propuesta", "ejecucion"] as const;
export type EncargoType = (typeof ENCARGO_TYPES)[number];
/**
 * How a Manager's request was written (v71, spec-continuidad §4): `decision`, `literal`
 * or `auto`; NULL in `agent_messages.provenance` = drafted by the Manager.
 */
export const PROVENANCES = ["decision", "literal", "auto"] as const;
export type Provenance = (typeof PROVENANCES)[number];
/**
 * A project's mode on the Manager's list (8C.1 §2.3), in `manager_projects.can_send`:
 * 0 «Solo lee», 2 «Consulta y pide propuestas», 3 «También encarga ejecución, con
 * tu confirmación». 1 is 8C's «puede encargarle trabajo», read as 2 and never
 * written: 8C's code asks only where it is 1, so a rollback reads 2 and 3 as off.
 */
export type ManagerMode = 0 | 2 | 3;
const modeOf = (canSend: number): ManagerMode => (canSend === 3 ? 3 : canSend > 0 ? 2 : 0);
/** SQL over `manager_projects mp`: the Manager may send there at all (8C.1 reads 8C's 1 as 2). */
const MP_SENDS = "mp.can_send IN (1, 2, 3)";
/** 409 `encargo-no-implementation` (8C.1 §2.3): a goal or a new work under a consulta or propuesta. */
export const encargoNoImplementation = (type: "consulta" | "propuesta") => ({
	error: "encargo-no-implementation",
	type,
	message: `esto es una ${type} del Manager: respondé con tu texto; si hace falta implementar, decilo y lo decide la persona. No podés abrir un objetivo ni un trabajo nuevo por este pedido.`,
});
/** A draft of an execution request waits this long for the person (8C.1 §2.3). */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * The Manager's request `m` is under an open joint wait of its root (8C.1
 * §3.3): v69's reply trigger holds the same condition, written out there.
 */
const ENCARGO_HELD = (
	m: string,
) => `${m}.reply_conversation_id IS NOT NULL AND EXISTS (SELECT 1 FROM external_waits w
		WHERE w.owner_user_id = ${m}.owner_user_id AND w.state = 'open' AND w.kind = 'encargos'
		AND w.agent_id = (SELECT a.agent_id FROM acp_agents a WHERE a.owner_user_id = ${m}.owner_user_id AND a.name = ${m}.from_id)
		AND w.ref = CAST(${m}.root_id AS TEXT))`;
/** Agent → agent hops allowed below one person's message (ACP_MAX_DEPTH). */
const DEFAULT_MAX_DEPTH = 6;

/** At most this many cards in one conversation T (8C §4.7). */
const ENCARGOS_MAX = 200;
/** A page of `st encargos`. */
const MANAGER_ENCARGOS_PAGE = 50;
/** A request's result as `st encargos` shows it; the whole of it, with `st get <id>`. */
const ENCARGO_RESULT_MAX = 600;
const ENCARGO_COLUMNS = `m.id, m.root_id, m.to_id, m.project_id, p.name AS project_name, m.conversation_id,
	x.title AS conversation_title, m.body, m.notice, m.state, m.note, m.cancelled_at, m.created_at, m.finished_at,
	m.result_text, m.reply_conversation_id, t.title AS origin_title, o.created_at AS origin_at, m.request_type,
	-- 8C.1 §9.3: an open question to the person in a message of this root in this
	-- project — the team waits for her, not for the Manager. By the root's index,
	-- then each message's questions by theirs.
	EXISTS (SELECT 1 FROM agent_messages q0 INDEXED BY idx_agent_messages_root
		CROSS JOIN agent_questions q ON q.owner_user_id = q0.owner_user_id AND q.message_id = q0.id
		WHERE q0.owner_user_id = m.owner_user_id AND q0.root_id = m.root_id AND q0.project_id = m.project_id
		AND q.state = 'open') AS awaiting_owner`;
// Each by its primary key: the project, X, T and the person's message.
const ENCARGO_JOINS = `LEFT JOIN projects p ON p.project_id = m.project_id AND p.owner_user_id = m.owner_user_id
	LEFT JOIN conversations x ON x.id = m.conversation_id AND x.owner_user_id = m.owner_user_id
	LEFT JOIN conversations t ON t.id = m.reply_conversation_id AND t.owner_user_id = m.owner_user_id
	LEFT JOIN agent_messages o ON o.id = m.root_id AND o.owner_user_id = m.owner_user_id`;
interface EncargoRow {
	id: number;
	root_id: number | null;
	to_id: string;
	project_id: string | null;
	project_name: string | null;
	conversation_id: string | null;
	conversation_title: string | null;
	body: string;
	notice: number;
	state: string;
	note: string | null;
	cancelled_at: string | null;
	created_at: string;
	finished_at: string | null;
	result_text: string | null;
	reply_conversation_id: string;
	origin_title: string | null;
	origin_at: string | null;
	request_type: EncargoType | null;
	awaiting_owner: number;
}
/** A Manager's request as its card and `st encargos` read it (8C §4.7). */
export interface EncargoView {
	id: number;
	rootId: number | null;
	to: string;
	projectId: string | null;
	projectName: string | null;
	conversationId: string | null;
	conversationTitle: string | null;
	/** The exact text that went out; null = its project left the Manager's list (its title too). */
	body: string | null;
	notice: boolean;
	state: string;
	/**
	 * Why it ended as it did, as stored (`manager-revoked`, `manager-send-off`, a
	 * run's failure); null = none, or its project left the list (it may be the team's text).
	 */
	note: string | null;
	cancelledAt: string | null;
	createdAt: string;
	finishedAt: string | null;
	/** Its result, cut to ENCARGO_RESULT_MAX; null = none yet, or its project left the list. */
	resultText: string | null;
	/** Where it came from: the person's conversation T and her message's time. */
	origin: { conversationId: string; title: string | null; at: string | null };
	/** 8C.1: what it asks; null = a notice or a request of 8C. */
	type: EncargoType | null;
	/** 8C.1 §9.3: the team asked the person something and waits for her; false off the list. */
	awaitingOwner: boolean;
}
/** What a draft's confirmation sends (its `wait_json`, with `kind: 'encargo-draft'`). */
export interface DraftSpec {
	to: string;
	projectId: string;
	projectName: string;
	type: "ejecucion";
	body: string;
	/** The Manager's turn it was written in: the request goes out with its depth + 1. */
	turnId: number;
	depth: number;
	again: boolean;
	/** It was sent with `--joint` (the wait is R's, not the draft's). */
	joint: boolean;
}
export type DraftState = "live" | "confirmed" | "discarded" | "replaced" | "expired";
export interface DraftView extends DraftSpec {
	id: number;
	rootId: number;
	conversationId: string | null;
	state: DraftState;
	/** The request its confirmation wrote. */
	confirmedId: number | null;
	createdAt: string;
	expiresAt: string;
}
interface DraftRow {
	id: number;
	root_id: number;
	conversation_id: string | null;
	wait_json: string;
	note: string | null;
	created_at: string;
	confirmed_id: number | null;
}
const DRAFT_COLUMNS = `d.id, d.root_id, d.conversation_id, d.wait_json, d.note, d.created_at,
	(SELECT c.id FROM agent_messages c WHERE c.owner_user_id = d.owner_user_id AND c.client_id = 'draft:' || d.id) AS confirmed_id`;
function draftView(x: DraftRow): DraftView {
	const spec = JSON.parse(x.wait_json) as DraftSpec & { kind?: string };
	const { kind: _kind, ...rest } = spec;
	const expires = parseDbUtc(x.created_at).getTime() + DRAFT_TTL_MS;
	const state: DraftState =
		x.confirmed_id !== null
			? "confirmed"
			: x.note === "discarded" || x.note === "replaced"
				? x.note
				: Date.now() >= expires
					? "expired"
					: "live";
	return {
		...rest,
		id: x.id,
		rootId: x.root_id,
		conversationId: x.conversation_id,
		state,
		confirmedId: x.confirmed_id,
		createdAt: x.created_at,
		expiresAt: new Date(expires).toISOString(),
	};
}
function encargoView(x: EncargoRow, content: boolean): EncargoView {
	const result = content ? x.result_text : null;
	return {
		id: x.id,
		rootId: x.root_id,
		to: x.to_id,
		projectId: x.project_id,
		projectName: x.project_name,
		conversationId: x.conversation_id,
		// X's title is the request's first line: content too.
		conversationTitle: content ? x.conversation_title : null,
		body: content ? x.body : null,
		notice: x.notice === 1,
		state: x.state,
		note: content ? x.note : null,
		cancelledAt: x.cancelled_at,
		createdAt: x.created_at,
		finishedAt: x.finished_at,
		resultText:
			result !== null && [...result].length > ENCARGO_RESULT_MAX
				? `${[...result].slice(0, ENCARGO_RESULT_MAX - 1).join("")}…`
				: result,
		origin: { conversationId: x.reply_conversation_id, title: x.origin_title, at: x.origin_at },
		type: x.request_type,
		awaitingOwner: content && x.awaiting_owner === 1,
	};
}

export class AcpAgents {
	private readonly tokenKey = deriveSubkey("st-acp-agent-token/v1");
	private readonly byId = new Map<string, AgentRow>();
	private readonly activity = new Map<string, { events: ActivityEvent[]; seenAt: number }>();
	/** One sequence for every agent's activity, so a project view keeps one cursor. */
	private activitySeq = 0;
	private readonly listeners = new Set<(ownerUserId: string, ev: AcpEvent) => void>();

	constructor(
		readonly config: AcpConfig,
		private readonly docker: DockerManager,
	) {}

	// ── Live events (in-process: every write goes through this object) ─────

	onEvent(fn: (ownerUserId: string, ev: AcpEvent) => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	/** For the other ACP modules (conversations): the same live channel. */
	emit(ownerUserId: string, ev: AcpEvent): void {
		this.publish(ownerUserId, ev);
	}

	private publish(ownerUserId: string, ev: AcpEvent): void {
		if (ev.type === "message") this.wakeForMessage(ev.message);
		for (const fn of this.listeners) {
			try {
				fn(ownerUserId, ev);
			} catch (err) {
				logger.warn(`[acp] event listener: ${(err as Error).message}`);
			}
		}
	}

	private published(row: MessageRow | null | undefined): MessageRow | null {
		if (row) this.publish(row.owner_user_id, { type: "message", message: row });
		return row ?? null;
	}

	// ── Runtime files ──────────────────────────────────────────────────────

	/** Copies the packaged runner into `<runtimeDir>/st` (the runner is versioned with this backend). */
	async installRunnerFiles(): Promise<void> {
		const dest = path.join(this.config.runtimeDir, "st");
		await fs.mkdir(path.join(dest, "bin"), { recursive: true });
		// Every running runner restarts (and with it its adapter, #374) when
		// runner.mjs's mtime changes, so a boot with the same package writes
		// nothing: the files are compared, not just copied. Skills and bin/st
		// count too — a skill reaches ~/.claude/skills only when the runner
		// starts, so a change there must also move runner.mjs.
		if (await this.runnerPackageInstalled(dest)) {
			logger.info(`[acp] runner already installed in ${dest} (unchanged)`);
		} else await this.copyRunnerPackage(dest);
		await this.installTestRuntime(dest);
		const runtimes = await fs.readdir(this.config.runtimeDir).catch(() => []);
		logger.info(
			`[acp] runtimes present: ${runtimes.filter((r) => r !== "st").join(", ") || "none"}`,
		);
	}

	private async runnerPackageInstalled(dest: string): Promise<boolean> {
		const src = this.config.runnerSrc;
		for (const f of RUNNER_FILES) {
			if (!(await sameFile(path.join(src, f), path.join(dest, f)))) return false;
			// A file with the right bytes but not executable is not installed.
			if (((await fs.stat(path.join(dest, f))).mode & 0o777) !== 0o755) return false;
		}
		return sameTree(path.join(src, "skills"), path.join(dest, "skills"));
	}

	private async copyRunnerPackage(dest: string): Promise<void> {
		// The shared skills (acp-runtime/skills/<name>/) BEFORE the runner: a
		// runner restarts itself when its file changes, and installs into the
		// agent's ~/.claude/skills whatever skills/ holds at that moment. Swapped
		// as a whole directory, so a skill removed from the package goes too.
		const skillsTmp = path.join(dest, "skills.tmp");
		await fs.rm(skillsTmp, { recursive: true, force: true });
		await fs.cp(path.join(this.config.runnerSrc, "skills"), skillsTmp, { recursive: true });
		await fs.rm(path.join(dest, "skills"), { recursive: true, force: true });
		await fs.rename(skillsTmp, path.join(dest, "skills"));
		for (const f of RUNNER_FILES) {
			const tmp = path.join(dest, `${f}.tmp`);
			await fs.copyFile(path.join(this.config.runnerSrc, f), tmp);
			await fs.chmod(tmp, 0o755);
			await fs.rename(tmp, path.join(dest, f));
		}
		logger.info(`[acp] runner installed in ${dest}`);
	}

	private async installTestRuntime(dest: string): Promise<void> {
		// The deterministic test adapter (acp-runtime/test-agent.mjs): a runtime
		// like any other, present only when asked for.
		const testDir = path.join(this.config.runtimeDir, TEST_RUNTIME);
		if (this.config.testRuntime) {
			await fs.copyFile(
				path.join(this.config.runnerSrc, "test-agent.mjs"),
				path.join(dest, "test-agent.mjs.tmp"),
			);
			await fs.rename(path.join(dest, "test-agent.mjs.tmp"), path.join(dest, "test-agent.mjs"));
			await fs.mkdir(testDir, { recursive: true });
			await fs.writeFile(
				path.join(testDir, "agent.tmp"),
				`#!/bin/sh\nexec node ${RUNTIME_MOUNT}/st/test-agent.mjs "$@"\n`,
				{ mode: 0o755 },
			);
			await fs.rename(path.join(testDir, "agent.tmp"), path.join(testDir, "agent"));
		} else await fs.rm(testDir, { recursive: true, force: true });
	}

	// ── Agents ─────────────────────────────────────────────────────────────

	async create(
		sessionId: string,
		ownerUserId: string,
		name: string,
		opts: {
			model?: string;
			effort?: string | null;
			runtime?: string;
			projectId?: string | null;
			/** The Manager (8B): born in its owner's personal space, created here if missing. */
			profile?: "manager";
		} = {},
	): Promise<AgentRow> {
		// Messages are addressed by name and outlive a hard-deleted agent: what
		// that agent left unfinished must not be picked up by a new agent that
		// takes the name. Only rows of a name no agent holds (the INSERT below
		// fails when one does). The hard delete itself closes them (onPurged);
		// this catches a delete whose close failed.
		await this.failInbox(ownerUserId, name, { onlyIfUnheld: true });
		const manager = opts.profile === "manager";
		const projectId = manager ? await this.personalSpace(ownerUserId) : (opts.projectId ?? null);
		const row = (
			await dbQuery<AgentRow>(
				// `profile` named only for the Manager: an ordinary agent takes the column's default.
				`INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, model, project_id, effort${manager ? ", profile" : ""}) VALUES (?, ?, ?, ?, ?, ?, ?, ?${manager ? ", 'manager'" : ""}) RETURNING *`,
				[
					randomUUID(),
					sessionId,
					ownerUserId,
					name,
					opts.runtime ?? this.config.defaultRuntime,
					opts.model ?? this.config.defaultModel,
					projectId,
					opts.effort ?? null,
				],
			)
		).results[0];
		this.byId.set(row.agent_id, row);
		this.publish(ownerUserId, { type: "agents" });
		return row;
	}

	/**
	 * The owner's personal space (8B, AD §2.2), created on first call. Its
	 * `client_request_id` is not a UUID, so no `POST /projects` replay can ever
	 * read it back as a project; one per owner by v60's partial unique index, so
	 * two calls at once leave one row. Named «Manager»: the label that search
	 * and push read from `projects.name` where it would otherwise say a project.
	 */
	private async personalSpace(ownerUserId: string): Promise<string> {
		await dbQuery(
			`INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, kind)
			 VALUES (?, ?, 'Manager', 'personal', 'personal', 'personal') ON CONFLICT DO NOTHING`,
			[randomUUID(), ownerUserId],
		);
		const r = await dbQuery<{ project_id: string }>(
			"SELECT project_id FROM projects WHERE owner_user_id = ? AND kind = 'personal'",
			[ownerUserId],
		);
		return r.results[0].project_id;
	}

	/** The owner's Manager, if they created one (at most one: v60's unique index). */
	async managerOf(ownerUserId: string): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>(
			"SELECT * FROM acp_agents WHERE owner_user_id = ? AND profile = 'manager'",
			[ownerUserId],
		);
		return r.results[0] ?? null;
	}

	/** The person's Manager profile (v61); its defaults while they never saved one. */
	async managerProfile(ownerUserId: string): Promise<ManagerProfile> {
		const r = await dbQuery<ManagerProfileRow>(
			"SELECT * FROM manager_profile WHERE owner_user_id = ?",
			[ownerUserId],
		);
		const row = r.results[0];
		return row ? profileOf(row) : { ...DEFAULT_MANAGER_PROFILE };
	}

	/** The person's agents a display name must not pass for: all but the Manager. */
	async otherAgentNames(ownerUserId: string): Promise<string[]> {
		const r = await dbQuery<{ name: string }>(
			"SELECT name FROM acp_agents WHERE owner_user_id = ? AND profile <> 'manager'",
			[ownerUserId],
		);
		return r.results.map((x) => x.name);
	}

	/**
	 * Saves the given fields of an already-validated patch (managerProfile.ts)
	 * and gives the whole profile back. One statement, each column taken from
	 * the patch or kept: two saves of different fields at once (the interface
	 * saves per field; the time zone saves itself) never undo each other, as a
	 * read-merge-write would. The first save inserts the row with the defaults
	 * for what it does not name.
	 *
	 * The route checks the digest against the quiet window on the profile it
	 * read (`profileConflict`); the `WHERE` checks it again on the row being
	 * updated, so two saves at once — the digest time and the window, each
	 * fine alone — cannot leave a digest inside the window. Refused there, it
	 * writes nothing and answers null. The insert needs no such guard: the
	 * route judged it against the defaults, which is what a missing row is.
	 *
	 * `proactive_at` moves in the same statement, and only when the switch
	 * really changes: saving «on» over «on» keeps the date «En pausa desde»
	 * and Avisos' first state read. A first save of «off» leaves it NULL.
	 */
	async setManagerProfile(
		ownerUserId: string,
		patch: ProfilePatch,
	): Promise<ManagerProfile | null> {
		const d = DEFAULT_MANAGER_PROFILE;
		const v = (k: keyof ProfilePatch) => {
			const x = patch[k];
			if (x === undefined) return null;
			if (typeof x === "boolean") return x ? 1 : 0;
			return Array.isArray(x) ? x.join("") : x;
		};
		const t = "COALESCE(?18, digest_time)";
		const f = "COALESCE(?21, quiet_from)";
		const e = "COALESCE(?22, quiet_to)";
		const r = await dbQuery<ManagerProfileRow>(
			`INSERT INTO manager_profile (owner_user_id, display_name, hue, style, detail, initiative, instructions, timezone,
				proactive, proactive_at, digest_on, digest_time, digest_days, digest_cover, quiet_from, quiet_to)
			 VALUES (?1, COALESCE(?2, ?9), COALESCE(?3, ?10), COALESCE(?4, ?11), COALESCE(?5, ?12),
				COALESCE(?6, ?13), COALESCE(?7, ?14), COALESCE(?8, ?15),
				COALESCE(?16, ?23), CASE WHEN COALESCE(?16, ?23) <> ?23 THEN ${NOW} END, COALESCE(?17, ?24), COALESCE(?18, ?25), COALESCE(?19, ?26),
				COALESCE(?20, ?27), COALESCE(?21, ?28), COALESCE(?22, ?29))
			 ON CONFLICT (owner_user_id) DO UPDATE SET
				display_name = COALESCE(?2, display_name), hue = COALESCE(?3, hue),
				style = COALESCE(?4, style), detail = COALESCE(?5, detail),
				initiative = COALESCE(?6, initiative), instructions = COALESCE(?7, instructions),
				timezone = COALESCE(?8, timezone),
				proactive_at = CASE WHEN ?16 IS NOT NULL AND ?16 <> proactive THEN ${NOW} ELSE proactive_at END,
				proactive = COALESCE(?16, proactive), digest_on = COALESCE(?17, digest_on),
				digest_time = ${t}, digest_days = COALESCE(?19, digest_days),
				digest_cover = COALESCE(?20, digest_cover),
				quiet_from = ${f}, quiet_to = ${e},
				updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
			 WHERE ${f} <> ${e} AND NOT (CASE WHEN ${f} < ${e}
				THEN ${t} >= ${f} AND ${t} < ${e} ELSE ${t} >= ${f} OR ${t} < ${e} END)
			 RETURNING *`,
			[
				ownerUserId,
				v("displayName"),
				v("hue"),
				v("style"),
				v("detail"),
				v("initiative"),
				v("instructions"),
				v("timezone"),
				d.displayName,
				d.hue,
				d.style,
				d.detail,
				d.initiative,
				d.instructions,
				d.timezone,
				v("proactive"),
				v("digestOn"),
				v("digestTime"),
				v("digestDays"),
				v("digestCover"),
				v("quietFrom"),
				v("quietTo"),
				d.proactive ? 1 : 0,
				d.digestOn ? 1 : 0,
				d.digestTime,
				d.digestDays.join(""),
				d.digestCover,
				d.quietFrom,
				d.quietTo,
			],
		);
		if (!r.results[0]) return null;
		// The name and the colour show wherever the Manager does: every open
		// screen reloads them with the agents.
		this.publish(ownerUserId, { type: "agents" });
		return profileOf(r.results[0]);
	}

	/** Adapter bundles installed in the runtime dir (one dir each, with an `agent` entry). */
	async runtimes(): Promise<string[]> {
		const out: string[] = [];
		for (const d of await fs.readdir(this.config.runtimeDir).catch(() => [] as string[])) {
			if (d === "st" || d.startsWith(".")) continue;
			if (
				await fs
					.access(path.join(this.config.runtimeDir, d, "agent"))
					.then(() => true)
					.catch(() => false)
			)
				out.push(d);
		}
		return out.sort();
	}

	/** Joins (or, with null, leaves) a project. The agent keeps its session, context and history. */
	async setProject(
		ownerUserId: string,
		name: string,
		projectId: string | null,
	): Promise<AgentRow | null> {
		const write = () =>
			dbQuery<AgentRow>(
				"UPDATE acp_agents SET project_id = ? WHERE owner_user_id = ? AND name = ? RETURNING *",
				[projectId, ownerUserId, name],
			);
		// Moving cancels its open waits (v44 trigger): say so.
		const r = await closingWaits(this, { ownerUserId, agentName: name }, write);
		const row = r.results[0] ?? null;
		if (row) {
			this.byId.set(row.agent_id, row);
			this.publish(ownerUserId, { type: "agents" });
			logger.info(
				`[acp] @${name} ${projectId ? `joined project ${projectId}` : "left its project"}`,
			);
		}
		return row;
	}

	/** The agent's row as this process last wrote or read it (the
	 *  setters keep it), without a database read: a long-held request (the
	 *  claim's wait) answers with what is true now, not when it arrived. */
	current(agent: AgentRow): AgentRow {
		return this.byId.get(agent.agent_id) ?? agent;
	}

	/**
	 * Changes the model and/or the reasoning effort (NULL = "default") the
	 * agent's runner asks its adapter for. Nothing is restarted here: the runner
	 * reads both with every claim and switches the live ACP session
	 * (`session/set_config_option`) while it is idle — a message being worked on
	 * finishes on what it started with — and re-applies them after every adapter
	 * (re)start, so a resume never goes back to the launch-time ANTHROPIC_MODEL.
	 * What the adapter confirmed (a level may not exist for the model) comes back
	 * through `setModelApplied` / `setEffortApplied`.
	 */
	async setModelEffort(
		ownerUserId: string,
		name: string,
		change: { model?: string; effort?: string | null },
	): Promise<AgentRow | null> {
		// One statement for both: the write wakes the agent's waiting claim, which
		// answers at once and must carry the two.
		const sets: string[] = [];
		const params: Array<string | null> = [];
		if (change.model !== undefined) {
			sets.push("model = ?");
			params.push(change.model);
		}
		if (change.effort !== undefined) {
			sets.push("effort = ?");
			params.push(change.effort);
		}
		const r = await dbQuery<AgentRow>(
			`UPDATE acp_agents SET ${sets.join(", ")} WHERE owner_user_id = ? AND name = ? RETURNING *`,
			[...params, ownerUserId, name],
		);
		const row = r.results[0] ?? null;
		if (row) {
			this.byId.set(row.agent_id, row);
			this.wakeAgent(row);
			this.publish(ownerUserId, { type: "agents" });
			logger.info(
				`[acp] @${name} model → ${row.model ?? "default"}, effort → ${row.effort ?? "default"} (applied by its runner when idle)`,
			);
		}
		return row;
	}

	/** The model the runner's adapter reports after its last switch (memory only, like activity). */
	private readonly modelApplied = new Map<string, ModelApplied>();

	async setModelApplied(agent: AgentRow, body: unknown): Promise<void> {
		const b = (body ?? {}) as { requested?: unknown; current?: unknown; error?: unknown };
		const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
		const requested = str(b.requested, 80);
		if (requested === null) return;
		this.modelApplied.set(agent.agent_id, {
			requested,
			current: str(b.current, 120),
			error: await adapterError(agent.owner_user_id, b.error, 300),
			at: new Date().toISOString(),
		});
		this.publish(agent.owner_user_id, { type: "agents" });
	}

	/**
	 * Where a slot is held by a process the agent left running (memory only):
	 * a slot whose session has an open task cannot switch sessions, and says so
	 * with every claim (`conversation` / `context`, the claim's own
	 * restriction). A claim without it clears it. While the slot runs a message
	 * it does not claim, so an entry older than HELD_TTL_MS is not shown.
	 */
	private readonly held = new Map<string, Map<number, HeldBy & { atMs: number }>>();
	/** Until RUNNER_DOWN_MS after it, a runner this process has not heard yet is not called down. */
	private readonly bootedAtMs = Date.now();

	setHeld(agent: AgentRow, slot: number, h: HeldBy | null): void {
		const bySlot = this.held.get(agent.agent_id) ?? new Map();
		const prev = bySlot.get(slot);
		if (h)
			bySlot.set(slot, {
				...h,
				since: prev && sameHeld(prev, h) ? prev.since : new Date().toISOString(),
				atMs: Date.now(),
			});
		else bySlot.delete(slot);
		this.held.set(agent.agent_id, bySlot);
		if (!prev !== !h || (prev && h && !sameHeld(prev, h)))
			this.publish(agent.owner_user_id, { type: "agents" });
	}

	/** By slot, what is held now. */
	private heldSlots(agentId: string): Map<number, HeldBy> {
		const now = Date.now();
		return new Map(
			[...(this.held.get(agentId) ?? [])].filter(([, h]) => now - h.atMs <= HELD_TTL_MS),
		);
	}

	heldOf(agentId: string): HeldBy[] {
		return [...this.heldSlots(agentId).values()].map(({ conversationId, work, since }) => ({
			conversationId,
			work,
			since,
		}));
	}

	/** The shared skills the runner installed at its last start (memory only, like modelApplied). */
	private readonly skillsApplied = new Map<string, SkillsApplied>();

	async setSkillsApplied(agent: AgentRow, body: unknown): Promise<void> {
		const b = (body ?? {}) as { hash?: unknown; names?: unknown; error?: unknown };
		const names = Array.isArray(b.names)
			? b.names
					.filter((n): n is string => typeof n === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(n))
					.slice(0, 32)
			: [];
		this.skillsApplied.set(agent.agent_id, {
			hash: typeof b.hash === "string" && /^[0-9a-f]{12}$/.test(b.hash) ? b.hash : null,
			names,
			error: await adapterError(agent.owner_user_id, b.error, 300),
			at: new Date().toISOString(),
		});
		this.publish(agent.owner_user_id, { type: "agents" });
	}

	skillsAppliedOf(agentId: string): SkillsApplied | null {
		return this.skillsApplied.get(agentId) ?? null;
	}

	modelAppliedOf(agentId: string): ModelApplied | null {
		return this.modelApplied.get(agentId) ?? null;
	}

	/** The effort the runner's adapter reports after its last request (memory only). */
	private readonly effortApplied = new Map<string, EffortApplied>();

	async setEffortApplied(agent: AgentRow, body: unknown): Promise<void> {
		const b = (body ?? {}) as {
			model?: unknown;
			requested?: unknown;
			current?: unknown;
			levels?: unknown;
			error?: unknown;
		};
		const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
		const requested = str(b.requested, 32);
		if (requested === null) return;
		const levels =
			Array.isArray(b.levels) &&
			b.levels.length <= 16 &&
			b.levels.every((l) => typeof l === "string" && l.length <= 32)
				? (b.levels as string[])
				: [];
		this.effortApplied.set(agent.agent_id, {
			model: str(b.model, 80),
			requested,
			current: str(b.current, 32),
			levels,
			error: await adapterError(agent.owner_user_id, b.error, 300),
			at: new Date().toISOString(),
		});
		this.publish(agent.owner_user_id, { type: "agents" });
	}

	effortAppliedOf(agentId: string): EffortApplied | null {
		return this.effortApplied.get(agentId) ?? null;
	}

	/** The main checkout's last sync check (#1706, acp-runtime/checkout.mjs; memory only). */
	private readonly checkout = new Map<string, CheckoutState>();

	async setCheckout(agent: AgentRow, body: unknown): Promise<void> {
		const b = (body ?? {}) as Record<string, unknown>;
		const str = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : null);
		const STATES = ["current", "updated", "behind", "fetch-error", "unknown", "not-repo"] as const;
		const state = STATES.find((x) => x === b.state);
		const checkedAt = str(b.checkedAt, ISO);
		const summary = await adapterError(agent.owner_user_id, b.summary, 600);
		if (!state || !checkedAt || !summary) return;
		this.checkout.set(agent.agent_id, {
			state,
			reason: str(b.reason, /^[a-z-]{1,32}$/),
			head: str(b.head, SHA),
			target: str(b.target, SHA),
			default: str(b.default, /^[\w./-]{1,200}$/),
			behind:
				typeof b.behind === "number" && Number.isInteger(b.behind) && b.behind >= 0
					? b.behind
					: null,
			summary,
			checkedAt,
			fetchedAt: str(b.fetchedAt, ISO),
		});
		this.publish(agent.owner_user_id, { type: "agents" });
	}

	checkoutOf(agentId: string): CheckoutState | null {
		return this.checkout.get(agentId) ?? null;
	}

	/**
	 * Every agent's running messages, queue and unanswered requests, with their
	 * conversation and work (the open rows are few), its open questions, and why
	 * each message of its queue waits (waitReason.ts).
	 */
	async loads(ownerUserId: string): Promise<Map<string, AgentLoad>> {
		const [r, agents, questions] = await Promise.all([
			dbQuery<
				Pick<
					MessageRow,
					| "id"
					| "from_id"
					| "to_id"
					| "kind"
					| "state"
					| "conversation_id"
					| "context"
					| "slot"
					| "task_id"
					| "created_at"
					| "started_at"
				>
			>(
				`SELECT id, from_id, to_id, kind, state, conversation_id, context, slot, task_id, created_at, started_at FROM agent_messages
				 WHERE owner_user_id = ? AND state IN ('pending', 'running') ORDER BY id`,
				[ownerUserId],
			),
			dbQuery<AgentRow & { session_status: string }>(
				`SELECT a.*, s.status AS session_status FROM acp_agents a
				 CROSS JOIN sessions s ON s.session_id = a.session_id WHERE a.owner_user_id = ? ORDER BY a.name`,
				[ownerUserId],
			),
			this.openQuestions(ownerUserId),
		]);
		const out = new Map<string, AgentLoad>();
		const of = (name: string) => {
			let l = out.get(name);
			if (!l) {
				l = {
					running: [],
					pending: 0,
					runningIn: [],
					queue: [],
					waitingFor: [],
					questions: questions.get(name) ?? [],
				};
				out.set(name, l);
			}
			return l;
		};
		for (const name of questions.keys()) of(name);
		const busy = r.results.filter((m) => m.state === "running");
		const refOf = (m: (typeof r.results)[number]): MessageRef => ({
			id: m.id,
			conversationId: m.conversation_id ?? null,
			work: m.context ?? null,
			taskId: m.task_id ?? null,
			since: (m.state === "running" && m.started_at) || m.created_at,
		});
		const placed = (m: (typeof r.results)[number]) => ({ ...refOf(m), key: sessionKey(m) });
		// The cap is the backend's: other owners' runs only this process knows of.
		const globalFree = this.config.maxRunning - Math.max(busy.length, this.runningIds.size);
		const waits = new Map<number, Wait>();
		const paused = claimPause() !== null;
		for (const a of agents.results) {
			const queue = r.results.filter((m) => m.to_id === a.name && m.state === "pending");
			if (!queue.length) continue;
			const running = busy.filter((m) => m.to_id === a.name);
			const asks = questions.get(a.name) ?? [];
			const seen = Math.max(Date.parse(this.runnerSeenAt(a.agent_id) ?? "") || 0, this.bootedAtMs);
			const why = waitReasons(queue.map(placed), {
				claimsPaused: paused,
				runnerDown:
					a.session_status !== "running" || (!running.length && Date.now() - seen > RUNNER_DOWN_MS),
				loginNeeded: this.authRequired(a.agent_id),
				parallelConversations: a.parallel_conversations === 1,
				maxConcurrency: a.max_concurrency,
				globalFree,
				running: running.map((m) => ({
					...placed(m),
					slot: m.slot,
					questionId: asks.find((q) => q.messageId === m.id)?.id ?? null,
				})),
				held: new Map(
					[...this.heldSlots(a.agent_id)].map(([slot, h]) => [
						slot,
						{
							conversationId: h.conversationId,
							work: h.work,
							key: sessionKey({ context: h.work, conversation_id: h.conversationId }),
						},
					]),
				),
			});
			for (const [i, m] of queue.entries()) waits.set(m.id, why[i]);
		}
		for (const m of r.results) {
			const ref = refOf(m);
			const to = of(m.to_id);
			if (m.state === "running") {
				to.running.push(m.id);
				to.runningIn.push(ref);
			} else {
				to.pending++;
				// No agent row: it was deleted while this was read.
				to.queue.push({ ...ref, wait: waits.get(m.id) ?? { reason: "runner-down" } });
			}
			// An agent's request not finished yet: its sender waits for the answer.
			if (m.kind === "request" && m.from_id !== "owner" && m.from_id !== "system")
				of(m.from_id).waitingFor.push({ ...ref, agent: m.to_id });
		}
		return out;
	}

	async nameTaken(ownerUserId: string, name: string): Promise<boolean> {
		const r = await dbQuery("SELECT 1 FROM acp_agents WHERE owner_user_id = ? AND name = ?", [
			ownerUserId,
			name,
		]);
		return r.results.length > 0;
	}

	// By session / by name always read the database: an agent row goes away with a hard
	// delete of its session (cascade) and its name may be taken again by a new
	// agent, so a cached row could name the wrong session. The cache (byId)
	// serves only what is keyed by the immutable agent id (tokens, watchdog).
	async bySession(sessionId: string): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>("SELECT * FROM acp_agents WHERE session_id = ?", [sessionId]);
		const row = r.results[0] ?? null;
		if (row) this.byId.set(row.agent_id, row);
		return row;
	}

	async byName(ownerUserId: string, name: string): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>(
			"SELECT * FROM acp_agents WHERE owner_user_id = ? AND name = ?",
			[ownerUserId, name],
		);
		const row = r.results[0] ?? null;
		if (row) this.byId.set(row.agent_id, row);
		return row;
	}

	async list(ownerUserId: string): Promise<AgentRow[]> {
		const r = await dbQuery<AgentRow>(
			"SELECT * FROM acp_agents WHERE owner_user_id = ? ORDER BY name",
			[ownerUserId],
		);
		// The owner's agents as the database has them now: rows of deleted sessions leave the cache.
		for (const [id, a] of this.byId) if (a.owner_user_id === ownerUserId) this.byId.delete(id);
		for (const row of r.results) this.byId.set(row.agent_id, row);
		return r.results;
	}

	runnerSeenAt(agentId: string): string | null {
		// A runner waiting in a claim is there right now.
		for (const w of this.waiters) if (w.agent.agent_id === agentId) return new Date().toISOString();
		const a = this.activity.get(agentId);
		return a?.seenAt ? new Date(a.seenAt).toISOString() : null;
	}

	// ── Agent tokens ───────────────────────────────────────────────────────
	// Recomputable, nothing stored, so re-launching a runner never invalidates a
	// live one:
	// - `acp1.<agentId>.<hmac>`: the runner's (every slot's). Only the runner
	//   routes, and nothing else, take it; no adapter inherits it;
	// - `acp1.<agentId>.w.<work>.<hmac>` / `acp1.<agentId>.c.<conversation|->.<hmac>`:
	//   an ACP session's, i.e. a session key's. The kind is a segment of its own,
	//   inside the HMAC: a work named like a conversation's UUID (CONTEXT_RE
	//   allows it) is another credential. The runner hands it to the session
	//   (`_meta.claudeCode.options.env`, on new AND resume: verified against
	//   claude-agent-acp 0.108.0, a resume without it falls back to the
	//   adapter's own environment, which has none), so everything that session
	//   runs — Bash in background, subagents, a resumed session — says which
	//   session it comes from, whatever slot runs it. It is not per message:
	//   renewing a session's environment means restarting its Claude process,
	//   which kills the processes the agent left running (verified). It never
	//   reaches the runner routes.

	/** `key`: a session key (`sessionKey`); null = the runner's own. */
	tokenFor(agentId: string, key: string | null = null): string {
		const subject = key === null ? agentId : `${agentId}.${key[0]}.${key.slice(2) || "-"}`;
		return `acp1.${subject}.${createHmac("sha256", this.tokenKey).update(subject).digest("base64url")}`;
	}

	/** The agent and session key a token names (key null = the runner's). */
	async verifyToken(token: string): Promise<{ agent: AgentRow; key: string | null } | null> {
		const m =
			/^acp1\.([0-9a-f-]{36})(?:\.(?:w\.([a-z0-9][a-z0-9-]{0,39})|c\.([0-9a-f-]{36}|-)))?\.([A-Za-z0-9_-]{43})$/.exec(
				token,
			);
		if (!m) return null;
		const key = m[2] ? `w:${m[2]}` : m[3] ? `c:${m[3] === "-" ? "" : m[3]}` : null;
		const want = Buffer.from(this.tokenFor(m[1], key).split(".").at(-1) as string);
		const got = Buffer.from(m[4]);
		if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
		let row = this.byId.get(m[1]) ?? null;
		if (!row) {
			const r = await dbQuery<AgentRow>("SELECT * FROM acp_agents WHERE agent_id = ?", [m[1]]);
			row = r.results[0] ?? null;
			if (row) this.byId.set(row.agent_id, row);
		}
		return row ? { agent: row, key } : null;
	}

	// ── Messages ───────────────────────────────────────────────────────────

	/**
	 * Persists one message (the INSERT is the acknowledgement). With a
	 * `clientId` the send is idempotent per recipient: a retry returns the row
	 * the first attempt wrote (`replayed`).
	 */
	async send(m: {
		ownerUserId: string;
		from: string;
		to: string;
		body: string;
		projectId?: string | null;
		depth?: number;
		clientId?: string | null;
		/** Where the recipient runs it (only the person sets it); NULL = its default context. */
		context?: string | null;
		/** An agent sender's context (from its credential): where the reply goes back. */
		fromContext?: string | null;
		/** The chain's root (an agent's request); NULL = a person's message, a root itself. */
		rootId?: number | null;
		/** The conversation it is posted in (v27); NULL = the Archive's direct/Project Chat. */
		conversationId?: string | null;
		/** Sent by the person to the whole team (one row per agent). */
		team?: boolean;
		/** The task it is part of (v29). */
		taskId?: number | null;
		/**
		 * An agent's request that needs no answer (v46, `st send --notice`): run
		 * as usual, its result stays on the row, but no reply wakes the sender.
		 */
		notice?: boolean;
		/**
		 * The external wait whose result this delivers (5C, from `system` only):
		 * it spends the task's and goal's budget like an agent's request, and is
		 * written only while every condition of a delivery holds (WAIT_DELIVERY_GUARD).
		 */
		waitId?: number | null;
		/** With `waitId`: the wait's summary (JSON) stored on the message for the UI; from `system`, also without one (8D digest). */
		waitJson?: string | null;
	}): Promise<{ message: MessageRow; replayed: boolean }> {
		// An agent's (or Shared Terminal's) text, never the person's own post.
		const body = m.from === "owner" ? m.body : await redactSecrets(m.ownerUserId, m.body);
		const params = [
			m.ownerUserId,
			m.from,
			m.to,
			body,
			m.projectId ?? null,
			m.depth ?? 0,
			m.clientId ?? null,
			m.context ?? null,
			m.fromContext ?? null,
			m.rootId ?? null,
			m.conversationId ?? null,
			m.team ? 1 : 0,
			m.taskId ?? null,
		];
		// An agent's request in a task is written only while the task and its
		// goal are under their budgets — checked in the INSERT, so concurrent
		// sends cannot overshoot; v29's trigger counts it in the same statement.
		const waitId = m.waitId ?? null;
		if (waitId !== null && m.from !== "system") throw new Error("only system delivers a wait");
		const r = await dbQuery<MessageRow>(
			`INSERT OR IGNORE INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, depth, client_id, context, from_context, root_id, conversation_id, team, task_id, notice, wait_id, wait_json)
			 SELECT ?1, ?2, ?3, 'request', ?4, 'pending', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?16, ?17, ?18
			 WHERE (?13 IS NULL OR (?2 IN ('owner', 'system') AND ?17 IS NULL) OR (
				(SELECT t.requests_used < COALESCE(t.requests_limit, ?14) FROM tasks t WHERE t.id = ?13 AND t.owner_user_id = ?1)
				AND (SELECT g.budget_used < COALESCE(g.budget_limit, ?15) FROM tasks t JOIN tasks g ON g.id = COALESCE(t.root_id, t.id)
					WHERE t.id = ?13 AND t.owner_user_id = ?1 AND g.owner_user_id = ?1)))
			 AND (?17 IS NULL OR (${WAIT_DELIVERY_GUARD}))
			 -- One task, one work at a time per agent (#516, spec v2 §2.2): an
			 -- agent's request of task T to work W is refused while the same
			 -- recipient has T pending or running in ANOTHER work. In the INSERT,
			 -- so two concurrent sends to two works cannot both land. Outside it:
			 -- the person and Shared Terminal, the main checkout (a conversation),
			 -- other recipients (the reviewer). Intended parallel work goes in
			 -- child tasks. By idx_agent_messages_task_active.
			 AND (?13 IS NULL OR ?8 IS NULL OR ?2 IN ('owner', 'system') OR NOT EXISTS (
				SELECT 1 FROM agent_messages o WHERE o.owner_user_id = ?1 AND o.task_id = ?13
					AND o.state IN ('pending', 'running') AND o.to_id = ?3 AND o.context IS NOT NULL AND o.context <> ?8))
			 -- Only into a live topic, checked in the INSERT: a route's earlier read
			 -- would let an archive land in between (#347), and a delivery names the
			 -- topic its wait was declared in (#345).
			 AND (?11 IS NULL OR EXISTS (SELECT 1 FROM conversations cv
				WHERE cv.id = ?11 AND cv.owner_user_id = ?1 AND cv.archived_at IS NULL))
			 -- A delivery outside any task spends its chain's round budget (ACP_MAX_CHAIN), as an agent's request does.
			 AND (?17 IS NULL OR ?13 IS NOT NULL OR ?10 IS NULL OR (SELECT COUNT(*) FROM agent_messages c
				WHERE c.owner_user_id = ?1 AND c.root_id = ?10 AND c.kind = 'request' AND (c.from_id <> 'system' OR c.wait_id IS NOT NULL)) < ?19)
			 RETURNING *`,
			[
				...params,
				this.config.taskBudget,
				this.config.goalBudget,
				m.notice ? 1 : 0,
				waitId,
				// A wait's summary, or (8D) Shared Terminal's own tag of a digest it
				// sends with no GitHub wait (acp/digest.ts): never an agent's or the person's.
				waitId === null && m.from !== "system" ? null : (m.waitJson ?? null),
				this.config.maxChain,
			],
		);
		if (r.results[0]) {
			const sent = this.published(r.results[0]) as MessageRow;
			// What trg_task_request_counted counted against the root (the INSERT's own condition).
			if (m.taskId != null && ((m.from !== "owner" && m.from !== "system") || waitId !== null))
				await this.budgetWarnCrossed(m.ownerUserId, m.taskId);
			return { message: sent, replayed: false };
		}
		const prior = m.clientId
			? await dbQuery<MessageRow>(
					"SELECT * FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ?",
					[m.ownerUserId, m.clientId, m.to],
				)
			: null;
		const p = prior?.results[0];
		// A delivery refused: which condition is the caller's diagnosis (externalWaits.ts).
		if (!p && waitId !== null) throw new WaitRefusedError(waitId);
		if (!p && m.conversationId != null && !(await this.topicLive(m.ownerUserId, m.conversationId)))
			throw new ConversationArchivedError(m.conversationId);
		if (!p && m.taskId != null && m.context != null && m.from !== "owner" && m.from !== "system") {
			const other = await this.taskRunningElsewhere(m.ownerUserId, m.to, m.taskId, m.context);
			if (other) throw other;
		}
		if (!p && m.taskId != null) throw await this.budgetRefusal(m.ownerUserId, m.taskId);
		if (!p) throw new Error("message insert returned nothing");
		// A replay is the SAME send retried: same sender, text and scope. The key
		// space is per owner, shared by the person and that owner's agents, so a
		// reused id with anything else is refused rather than answered with
		// someone else's row — which would report a new message as sent while
		// dropping it. Exact comparison only: no similarity-based deduplication.
		if (
			p.from_id !== m.from ||
			// What was stored: an agent's text redacted (the same send, redacted the same way).
			p.body !== body ||
			p.project_id !== (m.projectId ?? null) ||
			p.context !== (m.context ?? null) ||
			p.conversation_id !== (m.conversationId ?? null) ||
			Boolean(p.team) !== Boolean(m.team) ||
			p.task_id !== (m.taskId ?? null) ||
			Boolean(p.notice) !== Boolean(m.notice) ||
			(p.wait_id ?? null) !== waitId
		)
			throw new ClientIdConflictError(p.id);
		return { message: p, replayed: true };
	}

	/**
	 * What the backend writes for the Manager without a turn (8D): a reminder
	 * at its hour (spec-8d rule 5, acp/reminders.ts) — its result the
	 * person's text, so the topic shows it as the Manager's, unread until
	 * seen — and the digest's lines in «Resúmenes» (acp/digest.ts: «sin
	 * novedades», «No corrió»), a body and no result. A request of Shared
	 * Terminal to the Manager born `done`: nothing claims it, no slot, no
	 * model, no session needed. Its own root (no chain to spend), in its
	 * topic while that topic is live, else the Manager's direct chat.
	 * `clientId` makes a round cut after it find this same row again.
	 */
	async writeDone(m: {
		ownerUserId: string;
		manager: string;
		projectId: string;
		conversationId: string | null;
		waitId: number | null;
		clientId: string;
		body?: string;
		text: string | null;
		waitJson: string;
	}): Promise<MessageRow> {
		const r = await dbQuery<MessageRow>(
			`INSERT OR IGNORE INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, client_id,
				conversation_id, wait_id, wait_json, result_text, started_at, finished_at)
			 SELECT ?1, 'system', ?2, 'request', ?9, 'done', ?3, ?4,
				(SELECT cv.id FROM conversations cv WHERE cv.id = ?5 AND cv.owner_user_id = ?1 AND cv.archived_at IS NULL),
				?6, ?7, ?8, ${NOW}, ${NOW}
			 RETURNING *`,
			[
				m.ownerUserId,
				m.manager,
				m.projectId,
				m.clientId,
				m.conversationId,
				m.waitId,
				m.waitJson,
				m.text,
				m.body ?? "Recordatorio",
			],
		);
		if (r.results[0]) return this.published(r.results[0]) as MessageRow;
		const prior = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ?",
			[m.ownerUserId, m.clientId, m.manager],
		);
		if (!prior.results[0]) throw new Error("message insert returned nothing");
		return prior.results[0];
	}

	/**
	 * Claims a reminder's or a digest's push (8D·4): true for exactly one
	 * caller per delivery — the UPDATE is the deduplication, in the base, so
	 * neither a restart nor two rounds at once notify twice. A snooze clears
	 * the mark (acp/reminders.ts): its next delivery is a new notice.
	 */
	async claimNotice(ownerUserId: string, waitId: number): Promise<boolean> {
		const r = await dbQuery<{ id: number }>(
			`UPDATE external_waits SET notified_at = ${NOW}
			 WHERE id = ? AND owner_user_id = ? AND kind IN ('at', 'digest') AND notified_at IS NULL
				AND delivery = 'delivered' RETURNING id`,
			[waitId, ownerUserId],
		);
		return r.results.length > 0;
	}

	/**
	 * A later digest covers the «No corrió» blocks before it (8D, §12.8):
	 * each gets `coveredBy`, the later message's id, so «Resúmenes» turns it
	 * into the dim line «… · lo cubrió el de las 09:12 ↓». Once per block.
	 */
	async coverDigestBlocks(ownerUserId: string, conversationId: string, by: number): Promise<void> {
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET wait_json = json_set(wait_json, '$.coveredBy', ?3)
			 WHERE owner_user_id = ?1 AND conversation_id = ?2 AND id < ?3 AND from_id = 'system'
				AND json_extract(wait_json, '$.kind') = 'digest' AND json_extract(wait_json, '$.outcome') = 'held'
				AND json_extract(wait_json, '$.coveredBy') IS NULL
			 RETURNING *`,
			[ownerUserId, conversationId, by],
		);
		for (const m of r.results) this.published(m);
	}

	/**
	 * «Correrlo ahora» on a «No corrió» block: the message of the run it asked
	 * for (`ranBy`), so the button reads «Pedido · 09:11». False: no such block.
	 */
	async markDigestRun(ownerUserId: string, blockId: number, by: number): Promise<boolean> {
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET wait_json = json_set(wait_json, '$.ranBy', ?3)
			 WHERE owner_user_id = ?1 AND id = ?2 AND from_id = 'system'
				AND json_extract(wait_json, '$.kind') = 'digest' AND json_extract(wait_json, '$.outcome') = 'held'
			 RETURNING *`,
			[ownerUserId, blockId, by],
		);
		for (const m of r.results) this.published(m);
		return r.results.length > 0;
	}

	/**
	 * After a counted request: did its root just cross 80 %? The statement
	 * marks it (acp/budgets.ts WARN_CROSSED_SQL), so exactly one request per
	 * root and limit sees the row. A failure here never fails the send, which
	 * is already written: the next counted request of the root checks again.
	 */
	private async budgetWarnCrossed(ownerUserId: string, taskId: number): Promise<void> {
		try {
			const r = await dbQuery<{
				id: number;
				project_id: string;
				title: string;
				budget_used: number;
				budget_warned_limit: number;
			}>(WARN_CROSSED_SQL, [ownerUserId, taskId, this.config.goalBudget]);
			const g = r.results[0];
			if (g)
				this.publish(ownerUserId, {
					type: "budget-warn",
					projectId: g.project_id,
					task: { id: g.id, title: g.title, used: g.budget_used, limit: g.budget_warned_limit },
				});
		} catch (err) {
			logger.warn(`[acp] budget notice check: ${(err as Error).message}`);
		}
	}

	async topicLive(ownerUserId: string, conversationId: string): Promise<boolean> {
		const r = await dbQuery<{ n: number }>(
			"SELECT COUNT(*) AS n FROM conversations WHERE id = ? AND owner_user_id = ? AND archived_at IS NULL",
			[conversationId, ownerUserId],
		);
		return Number(r.results[0]?.n) > 0;
	}

	/** Where task `taskId` already runs for `to`, in a work other than `work` (#516's refusal). */
	private async taskRunningElsewhere(
		ownerUserId: string,
		to: string,
		taskId: number,
		work: string,
	): Promise<TaskRunningElsewhereError | null> {
		const r = await dbQuery<
			Pick<MessageRow, "id" | "context" | "state" | "created_at" | "started_at">
		>(
			`SELECT id, context, state, created_at, started_at FROM agent_messages
			 WHERE owner_user_id = ? AND task_id = ? AND state IN ('pending', 'running') AND to_id = ?
				AND context IS NOT NULL AND context <> ? ORDER BY id LIMIT 1`,
			[ownerUserId, taskId, to, work],
		);
		const o = r.results[0];
		return o
			? new TaskRunningElsewhereError(
					taskId,
					o.id,
					o.context as string,
					o.state as "pending" | "running",
					o.started_at ?? o.created_at,
				)
			: null;
	}

	/** Which budget refused a send in task `taskId` (the goal's first). */
	private async budgetRefusal(ownerUserId: string, taskId: number): Promise<BudgetError | Error> {
		const r = await dbQuery<{
			goal: number;
			g_used: number;
			g_limit: number | null;
			t_used: number;
			t_limit: number | null;
		}>(
			`SELECT g.id AS goal, g.budget_used AS g_used, g.budget_limit AS g_limit, t.requests_used AS t_used, t.requests_limit AS t_limit
			 FROM tasks t JOIN tasks g ON g.id = COALESCE(t.root_id, t.id) WHERE t.id = ? AND t.owner_user_id = ?`,
			[taskId, ownerUserId],
		);
		const x = r.results[0];
		if (!x) return new Error("message insert returned nothing (task gone)");
		const gLimit = x.g_limit ?? this.config.goalBudget;
		if (x.g_used >= gLimit) return new BudgetError("goal", taskId, x.goal, gLimit, x.g_used);
		return new BudgetError("task", taskId, x.goal, x.t_limit ?? this.config.taskBudget, x.t_used);
	}

	/**
	 * A page of messages, newest `limit` before `before` (exclusive), oldest
	 * first, of one of four sources:
	 * - `conversation`: that conversation;
	 * - `projectArchive`: what was posted in the project in no conversation
	 *   (the old Project Chat, now the Archive);
	 * - `agentArchive`: everything to or from the agent in no conversation, any
	 *   scope (the old individual chat, now the Archive);
	 * - `agent`: everything to or from the agent, any scope or conversation
	 *   (`GET /messages`, what `st` reads); `null` = all of the owner's.
	 *
	 * One statement per source, every column compared directly and `id < ?`
	 * always (no `before` = no bound): an optional
	 * filter (`?2 IS NULL OR col = ?2`) cannot use an index, so the old single
	 * statement read every message of the owner. The first three go by
	 * `idx_agent_messages_conversation` (owner, conversation_id — NULL for the
	 * Archive —, id), pinned: a page reads about `limit` rows of its own source.
	 */
	async messages(
		ownerUserId: string,
		source:
			| { conversation: string }
			| { projectArchive: string }
			| { agentArchive: string }
			| { agent: string | null; since?: string },
		before: number | null,
		limit = 100,
	): Promise<MessageRow[]> {
		let where: string;
		let params: unknown[];
		// The conversation and Archive pages pin their index in the text, not in
		// the statistics: without `sqlite_stat1` (as deployed) the planner
		// took idx_agent_messages_project for the project Archive and walked
		// every topic message of the project, newest first, to reach the
		// Archive (the oldest). v27 always creates the index; were it missing,
		// the read fails instead of degrading silently.
		let from = "agent_messages INDEXED BY idx_agent_messages_conversation";
		if ("conversation" in source) {
			where = "conversation_id = ?";
			params = [source.conversation];
		} else if ("projectArchive" in source) {
			where = "conversation_id IS NULL AND project_id = ?";
			params = [source.projectArchive];
		} else if ("agentArchive" in source) {
			where = "conversation_id IS NULL AND (to_id = ? OR from_id = ?)";
			params = [source.agentArchive, source.agentArchive];
		} else if (source.agent !== null) {
			// To it and from it: two ranges, each newest first by its own index and
			// cut at `limit`, merged — never every message the agent ever had.
			// `since`: an agent's own read starts at its life (`agentSince`); the
			// person's (no `since`) sees every message under the name.
			const page = (col: "to_id" | "from_id", idx: string) =>
				`SELECT * FROM (SELECT * FROM agent_messages INDEXED BY ${idx}
					WHERE owner_user_id = ? AND ${col} = ? AND id < ? AND created_at >= ? ORDER BY id DESC LIMIT ?)`;
			const b = before ?? Number.MAX_SAFE_INTEGER;
			const since = source.since ?? "";
			const r = await dbQuery<MessageRow>(
				`SELECT * FROM (${page("to_id", "idx_agent_messages_to")} UNION ${page("from_id", "idx_agent_messages_from")}
				 ORDER BY id DESC LIMIT ?) ORDER BY id`,
				[
					ownerUserId,
					source.agent,
					b,
					since,
					limit,
					ownerUserId,
					source.agent,
					b,
					since,
					limit,
					limit,
				],
			);
			return r.results;
		} else {
			from = "agent_messages";
			where = "1";
			params = [];
		}
		// Newest first and reversed here: an outer `SELECT * FROM (…) ORDER BY id`
		// reads every row of the page a second time.
		const r = await dbQuery<MessageRow>(
			`SELECT * FROM ${from} WHERE owner_user_id = ? AND ${where} AND id < ? ORDER BY id DESC LIMIT ?`,
			[ownerUserId, ...params, before ?? Number.MAX_SAFE_INTEGER, limit],
		);
		return r.results.reverse();
	}

	/**
	 * A topic's page that is not its newest (a link to a message, #147):
	 * `around` = the message and up to `limit/2` on each side; `after` = the
	 * `limit` messages that follow an id (reading forward from such a page).
	 * Ascending, like `messages`, by the same pinned index — two ranges cut
	 * at their limit (+1, to tell whether more lie beyond), never the topic's
	 * whole history. `older`/`newer`: whether the topic goes on past the page
	 * (`after` reports no `older`: the client holds what came before).
	 */
	async messagesAt(
		ownerUserId: string,
		conversation: string,
		at: { around: number } | { after: number },
		limit = 100,
	): Promise<{ messages: MessageRow[]; older: boolean; newer: boolean }> {
		const from = "agent_messages INDEXED BY idx_agent_messages_conversation";
		const where = "owner_user_id = ? AND conversation_id = ?";
		const newer = (n: number) =>
			`SELECT * FROM (SELECT * FROM ${from} WHERE ${where} AND id > ? ORDER BY id LIMIT ${n})`;
		if ("after" in at) {
			const r = await dbQuery<MessageRow>(newer(limit + 1), [ownerUserId, conversation, at.after]);
			return {
				messages: r.results.slice(0, limit),
				older: false,
				newer: r.results.length > limit,
			};
		}
		const half = Math.max(1, Math.floor(limit / 2));
		const back = limit - half;
		const r = await dbQuery<MessageRow>(
			`SELECT * FROM (SELECT * FROM ${from} WHERE ${where} AND id <= ? ORDER BY id DESC LIMIT ${back + 1})
			 UNION ALL ${newer(half + 1)} ORDER BY id`,
			[ownerUserId, conversation, at.around, ownerUserId, conversation, at.around],
		);
		const rows = r.results;
		const olderRows = rows.filter((m) => m.id <= at.around);
		const newerRows = rows.filter((m) => m.id > at.around);
		return {
			messages: [...olderRows.slice(-back), ...newerRows.slice(0, half)],
			older: olderRows.length > back,
			newer: newerRows.length > half,
		};
	}

	async message(ownerUserId: string, id: number): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages WHERE owner_user_id = ? AND id = ?",
			[ownerUserId, id],
		);
		return r.results[0] ?? null;
	}

	/** The project as an agent's prompt names it: its name and who takes part. */
	async projectContext(
		ownerUserId: string,
		projectId: string,
	): Promise<{ id: string; name: string; agents: string[] } | null> {
		const r = await dbQuery<{ name: string; agents: string | null }>(
			`SELECT p.name AS name, (SELECT group_concat(a.name, ' ') FROM acp_agents a
				WHERE a.owner_user_id = p.owner_user_id AND a.project_id = p.project_id) AS agents
			 FROM projects p WHERE p.project_id = ? AND p.owner_user_id = ?`,
			[projectId, ownerUserId],
		);
		const row = r.results[0];
		if (!row) return null;
		return {
			id: projectId,
			name: row.name,
			agents: (row.agents ?? "").split(" ").filter(Boolean).sort(),
		};
	}

	/**
	 * The shared instructions (#1709) of a project as they enter an agent's
	 * context: only a live common project's — never the personal space's, so a
	 * Manager has none — and through `redactSecrets` like any text an agent
	 * reads (a value the person pasted reaches no model). `text` '' = the
	 * project has none; null = no such project for this agent.
	 */
	async projectInstructions(
		ownerUserId: string,
		projectId: string | null,
	): Promise<{ projectId: string; name: string; text: string } | null> {
		if (projectId === null) return null;
		const r = await dbQuery<{ name: string; instructions: string }>(
			`SELECT name, instructions FROM projects
			 WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL AND kind = 'project'`,
			[projectId, ownerUserId],
		);
		const row = r.results[0];
		if (!row) return null;
		const text = row.instructions ? await redactSecrets(ownerUserId, row.instructions) : "";
		return { projectId, name: row.name, text };
	}

	/**
	 * Live (not archived) COMMON project of this owner. Deny by default (8B,
	 * AD §2.3): the personal space is not a project here, so every route that
	 * checks with this answers it the same 404 as a project that does not exist.
	 * A route that has to accept the space says so with `ownsProjectOrSpace`.
	 */
	async ownsProject(ownerUserId: string, projectId: string): Promise<boolean> {
		const r = await dbQuery(
			"SELECT 1 FROM projects WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL AND kind = 'project'",
			[projectId, ownerUserId],
		);
		return r.results.length > 0;
	}

	/**
	 * A live common project of this owner, or their personal space: the explicit
	 * second control of the routes AD §2.3 opens to the space (the Manager's
	 * conversations, their attachments, Metrics' filter, search). Every caller is
	 * a person-only route; the route-decision test in manager8b.sqlite.test.ts
	 * lists them.
	 */
	async ownsProjectOrSpace(ownerUserId: string, projectId: string): Promise<boolean> {
		const r = await dbQuery(
			"SELECT 1 FROM projects WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL",
			[projectId, ownerUserId],
		);
		return r.results.length > 0;
	}

	/**
	 * The project `want` (its id, or a live project's exact name) when `agent`
	 * may READ it: its own, or — for the Manager only — a live common project
	 * on its owner's list (8B, SPEC §4.2 «Lecturas autorizadas»). Null is the
	 * same 404 as a project that does not exist. Writes never come here: they
	 * stay tied to the agent's own project.
	 *
	 * The list is read here, on every call, in the statement that resolves the
	 * project — never kept in `byId` or any cache: removing a project must cut
	 * the very next read, even mid-turn (ajustes §4.2). `manager_projects` is
	 * per owner, not per agent, so the profile gate is what keeps an ordinary
	 * agent of the same owner from reading through the Manager's list.
	 */
	async readableProject(agent: AgentRow, want: string): Promise<string | null> {
		const a = this.current(agent);
		if (a.project_id !== null && want === a.project_id) return a.project_id;
		if (a.profile !== "manager" || !want) return null;
		const r = await dbQuery<{ project_id: string }>(
			`SELECT p.project_id FROM manager_projects mp CROSS JOIN projects p ON p.project_id = mp.project_id
			 WHERE mp.owner_user_id = ?1 AND p.owner_user_id = ?1 AND p.archived_at IS NULL AND p.kind = 'project'
				AND mp.project_id = COALESCE((SELECT x.project_id FROM projects x WHERE x.project_id = ?2),
					(SELECT x.project_id FROM projects x WHERE x.owner_user_id = ?1 AND x.name = ?2 AND x.archived_at IS NULL AND x.kind = 'project' LIMIT 1))`,
			[a.owner_user_id, want],
		);
		return r.results[0]?.project_id ?? null;
	}

	/**
	 * The projects on the owner's Manager list that are still live and common, by
	 * name; `mode` (8C.1 §2.3, «Solo lee» by default) and `canSend`, true in
	 * modes 2 and 3 — what 8C's interface still reads.
	 */
	async managerProjects(
		ownerUserId: string,
	): Promise<Array<{ projectId: string; name: string; mode: ManagerMode; canSend: boolean }>> {
		const r = await dbQuery<{ project_id: string; name: string; can_send: number }>(
			`SELECT p.project_id, p.name, mp.can_send FROM manager_projects mp CROSS JOIN projects p ON p.project_id = mp.project_id
			 WHERE mp.owner_user_id = ?1 AND p.owner_user_id = ?1 AND p.archived_at IS NULL AND p.kind = 'project'
			 ORDER BY p.name COLLATE NOCASE, p.project_id`,
			[ownerUserId],
		);
		return r.results.map((x) => ({
			projectId: x.project_id,
			name: x.name,
			mode: modeOf(x.can_send),
			canSend: x.can_send > 0,
		}));
	}

	/**
	 * PUT /manager/projects: the list becomes `ids`, by difference (ajustes §5):
	 * a project that stays keeps its row and its marker, one that leaves loses
	 * both, one that enters starts with no marker. False = some id is not a live
	 * common project of the owner, and nothing was written.
	 *
	 * `dbQuery` has no transaction across calls, so the order is what makes a
	 * cut safe: check, then remove, then add. A death after the DELETE leaves
	 * LESS authorised than asked, never more; and the INSERT re-checks each
	 * project itself, so one archived after the check never enters (its
	 * archive's trigger would remove it anyway).
	 */
	async setManagerProjects(
		ownerUserId: string,
		ids: string[],
		/**
		 * 8C's interface (§4.10): who of `ids` may be asked; absent = nobody
		 * gains or loses it. What it names keeps a 2 or a 3 and goes from 0 to
		 * 2 — never to 3 —, what it leaves out goes to 0: a tab of 8C sends the
		 * whole list it read, so it does not lower a 3 it shows on (8C.1 V7).
		 */
		sendIds: string[] | null = null,
		/** 8C.1: each project's mode, by id (only of `ids`); absent = unchanged. */
		modes: Record<string, ManagerMode> | null = null,
	): Promise<boolean> {
		const want = JSON.stringify([...new Set(ids)]);
		const live = `p.owner_user_id = ?1 AND p.archived_at IS NULL AND p.kind = 'project'`;
		const ok = await dbQuery<{ n: number }>(
			`SELECT COUNT(*) AS n FROM json_each(?2) j CROSS JOIN projects p ON p.project_id = j.value WHERE ${live}`,
			[ownerUserId, want],
		);
		if (Number(ok.results[0]?.n ?? 0) !== new Set(ids).size) return false;
		await dbQuery(
			`DELETE FROM manager_projects WHERE owner_user_id = ?1
			 AND project_id NOT IN (SELECT value FROM json_each(?2))`,
			[ownerUserId, want],
		);
		await dbQuery(
			`INSERT INTO manager_projects (owner_user_id, project_id)
			 SELECT ?1, p.project_id FROM json_each(?2) j CROSS JOIN projects p ON p.project_id = j.value
			 WHERE ${live} ON CONFLICT DO NOTHING`,
			[ownerUserId, want],
		);
		// A project that enters starts off (the column's default); one that left
		// and came back is a new row, so it starts off too.
		if (sendIds !== null)
			await dbQuery(
				`UPDATE manager_projects SET can_send = CASE WHEN project_id IN (SELECT value FROM json_each(?2))
					THEN CASE WHEN can_send = 3 THEN 3 ELSE 2 END ELSE 0 END
				 WHERE owner_user_id = ?1`,
				[ownerUserId, JSON.stringify([...new Set(sendIds)])],
			);
		if (modes !== null)
			await dbQuery(
				`UPDATE manager_projects SET can_send = (SELECT j.value FROM json_each(?2) j WHERE j.key = manager_projects.project_id)
				 WHERE owner_user_id = ?1 AND project_id IN (SELECT key FROM json_each(?2))`,
				[ownerUserId, JSON.stringify(modes)],
			);
		// After the rows changed (CX §3.3): a send that lands from now on is refused
		// by its own INSERT, and what landed before is failed here.
		await this.revokeManagerRequests(ownerUserId);
		this.publish(ownerUserId, { type: "agents" });
		return true;
	}

	// ── The Manager's requests (8C) ────────────────────────────────────────

	/**
	 * What a project that left the Manager's list, or whose asking was turned
	 * off, still had on its way (8C §4.6). Called after the row changed — by
	 * PUT /manager/projects and by a project's archive, whose trigger deletes
	 * the row — and idempotent: it only moves rows still `pending`.
	 *
	 * - A reply already written for the Manager from a project that LEFT the
	 *   list fails (`manager-revoked`): the Manager must not read what the
	 *   project said after the person took it away. The row stays in T, which
	 *   is the person's. Only a reply proper (`note` NULL): an unfinished notice
	 *   carries nothing of the project.
	 * - A request still in the queue fails — `manager-revoked` off the list,
	 *   `manager-send-off` with asking turned off, `manager-execution-off` an
	 *   execution whose project left mode 3 (8C.1 §2.3) — and tells the Manager
	 *   in T (noticeUnfinished: ids and names, nothing of the project).
	 * - A running one is left to end: revoking does not cancel a team's work.
	 *   Off the list, its reply is not written (the reply trigger, v68); with
	 *   asking merely off, it is.
	 */
	async revokeManagerRequests(ownerUserId: string): Promise<void> {
		const listed = (col: string, extra = "") =>
			`EXISTS (SELECT 1 FROM manager_projects mp WHERE mp.owner_user_id = ?1 AND mp.project_id = ${col}${extra})`;
		const replies = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'failed', note = 'manager-revoked', finished_at = ${NOW}
			 WHERE owner_user_id = ?1 AND kind = 'reply' AND state = 'pending' AND note IS NULL
			 AND reply_to IN (SELECT r.id FROM agent_messages r INDEXED BY idx_agent_messages_reply_conv
				WHERE r.owner_user_id = ?1 AND r.reply_conversation_id IS NOT NULL AND r.kind = 'request'
				AND NOT ${listed("r.project_id")})
			 RETURNING *`,
			[ownerUserId],
		);
		for (const m of replies.results) this.published(m);
		const queued = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'failed',
				note = CASE WHEN NOT ${listed("agent_messages.project_id")} THEN 'manager-revoked'
					WHEN NOT ${listed("agent_messages.project_id", ` AND ${MP_SENDS}`)} THEN 'manager-send-off'
					ELSE 'manager-execution-off' END,
				finished_at = ${NOW}
			 WHERE id IN (SELECT r.id FROM agent_messages r INDEXED BY idx_agent_messages_reply_conv
				WHERE r.owner_user_id = ?1 AND r.reply_conversation_id IS NOT NULL AND r.kind = 'request'
				AND r.state = 'pending' AND NOT ${listed("r.project_id", ` AND ${MP_SENDS} AND (r.request_type IS NOT 'ejecucion' OR mp.can_send = 3)`)})
			 RETURNING *`,
			[ownerUserId],
		);
		for (const m of queued.results) {
			this.published(m);
			await this.noticeUnfinished(ownerUserId, m.id);
		}
	}

	/**
	 * The Manager's requests under one root, oldest first (8C §4.1, §4.12): the
	 * rule of one per root and project, and the header's line of sibling
	 * requests. By idx_agent_messages_root; with each project's name.
	 */
	async managerRequestsOf(
		ownerUserId: string,
		manager: string,
		rootId: number,
	): Promise<Array<MessageRow & { project_name: string | null }>> {
		const r = await dbQuery<MessageRow & { project_name: string | null }>(
			`SELECT m.*, p.name AS project_name FROM agent_messages m INDEXED BY idx_agent_messages_root
			 LEFT JOIN projects p ON p.project_id = m.project_id AND p.owner_user_id = m.owner_user_id
			 WHERE m.owner_user_id = ? AND m.root_id = ? AND m.from_id = ? AND m.kind = 'request'
				AND m.reply_conversation_id IS NOT NULL
			 ORDER BY m.id`,
			[ownerUserId, rootId, manager],
		);
		return r.results;
	}

	/**
	 * A live common project's lead (8C §4.11): an agent's name, or null. Never
	 * trusted as it is: the caller checks it is still an agent of the project.
	 */
	async projectLead(ownerUserId: string, projectId: string): Promise<string | null> {
		const r = await dbQuery<{ lead: string | null }>(
			"SELECT lead FROM projects WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL AND kind = 'project'",
			[projectId, ownerUserId],
		);
		return r.results[0]?.lead ?? null;
	}

	/**
	 * The Manager's requests sent from the person's conversation T (8C §4.7):
	 * the cards of T. Only a conversation of the personal space (null = the
	 * same 404 as a missing one). Oldest first, at most ENCARGOS_MAX, by
	 * idx_agent_messages_reply_conv; `body` is the exact text that went out.
	 */
	async encargosOf(ownerUserId: string, conversationId: string): Promise<EncargoView[] | null> {
		const t = await dbQuery<{ id: string }>(
			`SELECT c.id FROM conversations c CROSS JOIN projects p ON p.project_id = c.project_id
			 WHERE c.id = ?1 AND c.owner_user_id = ?2 AND p.owner_user_id = ?2 AND p.kind = 'personal' AND p.archived_at IS NULL`,
			[conversationId, ownerUserId],
		);
		if (!t.results.length) return null;
		const r = await dbQuery<EncargoRow>(
			`SELECT ${ENCARGO_COLUMNS} FROM agent_messages m ${ENCARGO_JOINS}
			 WHERE m.owner_user_id = ?1 AND m.reply_conversation_id = ?2 AND m.kind = 'request'
			 ORDER BY m.id LIMIT ${ENCARGOS_MAX}`,
			[ownerUserId, conversationId],
		);
		return r.results.map((x) => encargoView(x, true));
	}

	/**
	 * The Manager's requests from all of its conversations, newest first, a page
	 * of MANAGER_ENCARGOS_PAGE (8C §4.7, `st encargos`): what it asked, of whom,
	 * how it ended — read from the base, never from what the conversation
	 * remembers. Each with its origin (the person's message and T) and its
	 * result, cut. Of a project no longer on the list, the row without its text
	 * nor its result: it knows it existed and how it ended, nothing new of it.
	 * By idx_agent_messages_reply_conv (every row of it is a Manager's request).
	 */
	async managerEncargos(
		ownerUserId: string,
		manager: string,
		f: {
			state: "open" | "done" | "failed" | "cancelled" | null;
			project: string | null;
			root: number | null;
			before: number | null;
		},
	): Promise<{ encargos: EncargoView[]; more: boolean }> {
		const state = {
			open: "m.state IN ('pending', 'running')",
			done: "m.state = 'done'",
			failed: "m.state IN ('failed', 'uncertain') AND m.cancelled_at IS NULL",
			cancelled: "m.cancelled_at IS NOT NULL",
		};
		const r = await dbQuery<EncargoRow & { listed: number }>(
			`SELECT ${ENCARGO_COLUMNS}, EXISTS (SELECT 1 FROM manager_projects mp
				WHERE mp.owner_user_id = m.owner_user_id AND mp.project_id = m.project_id) AS listed
			 FROM agent_messages m INDEXED BY idx_agent_messages_reply_conv ${ENCARGO_JOINS}
			 WHERE m.owner_user_id = ?1 AND m.reply_conversation_id IS NOT NULL AND m.kind = 'request' AND m.from_id = ?2
				AND (?3 IS NULL OR m.project_id = ?3 OR p.name = ?3)
				AND (?4 IS NULL OR m.root_id = ?4)
				AND (?5 IS NULL OR m.id < ?5)
				${f.state ? `AND ${state[f.state]}` : ""}
			 ORDER BY m.id DESC LIMIT ${MANAGER_ENCARGOS_PAGE + 1}`,
			[ownerUserId, manager, f.project, f.root, f.before],
		);
		return {
			encargos: r.results
				.slice(0, MANAGER_ENCARGOS_PAGE)
				.map((x) => encargoView(x, x.listed === 1)),
			more: r.results.length > MANAGER_ENCARGOS_PAGE,
		};
	}

	/** A message by its send key and recipient: what a retried send finds (`replayed`). */
	async byClientId(ownerUserId: string, clientId: string, to: string): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ?",
			[ownerUserId, clientId, to],
		);
		return r.results[0] ?? null;
	}

	/**
	 * Writes the Manager's request (8C §4.1) into topic X of the project it goes
	 * to, its reply bound for the person's conversation T. Everything a
	 * concurrent change could invalidate is checked IN the INSERT, not before:
	 * the project still on the list with asking on, live and common; the
	 * recipient still in it; X still live; and under this root, toward this
	 * project, no request of the Manager yet — or, with `again`, fewer than
	 * MANAGER_REQUESTS_MAX. So two sends at once do not both land and a
	 * revocation lets no later send through. Null = refused (the caller reads
	 * why: managerSendRefusal).
	 */
	async managerSend(m: {
		ownerUserId: string;
		from: string;
		to: string;
		projectId: string;
		body: string;
		depth: number;
		clientId: string | null;
		rootId: number;
		conversationId: string;
		replyConversationId: string;
		notice: boolean;
		again: boolean;
		/** NULL only for a notice (8C.1 §2.1). */
		type: EncargoType | null;
		/** The person confirming this draft (8C.1 §2.3): written only while it is live. */
		draftId?: number | null;
	}): Promise<MessageRow | null> {
		const body = await redactSecrets(m.ownerUserId, m.body);
		const r = await dbQuery<MessageRow>(
			`INSERT OR IGNORE INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, depth,
				client_id, root_id, conversation_id, notice, reply_conversation_id, request_type)
			 SELECT ?1, ?2, ?3, 'request', ?4, 'pending', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?14
			 WHERE EXISTS (SELECT 1 FROM manager_projects mp CROSS JOIN projects p ON p.project_id = mp.project_id
				WHERE mp.owner_user_id = ?1 AND mp.project_id = ?5 AND ${MP_SENDS}
				AND (?14 IS NOT 'ejecucion' OR mp.can_send = 3)
				AND p.owner_user_id = ?1 AND p.archived_at IS NULL AND p.kind = 'project')
			 -- A draft's confirmation: never after «Descartar», a newer draft or its 24 h (V6).
			 AND (?15 IS NULL OR EXISTS (SELECT 1 FROM agent_messages d WHERE d.id = ?15 AND d.owner_user_id = ?1
				AND d.note IS NULL AND d.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${DRAFT_TTL_MS / 1000} seconds')))
			 AND EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = ?1 AND a.name = ?3 AND a.project_id = ?5)
			 AND EXISTS (SELECT 1 FROM conversations cv WHERE cv.id = ?9 AND cv.owner_user_id = ?1
				AND cv.project_id = ?5 AND cv.archived_at IS NULL)
			 -- Every request of the Manager carries reply_conversation_id; by the root, not
			 -- by that partial index (which would read all of the owner's requests).
			 AND (SELECT COUNT(*) FROM agent_messages o INDEXED BY idx_agent_messages_root WHERE o.owner_user_id = ?1 AND o.root_id = ?8
				AND o.from_id = ?2 AND o.kind = 'request' AND o.project_id = ?5)
				< CASE WHEN ?12 = 1 THEN ?13 ELSE 1 END
			 RETURNING *`,
			[
				m.ownerUserId,
				m.from,
				m.to,
				body,
				m.projectId,
				m.depth,
				m.clientId,
				m.rootId,
				m.conversationId,
				m.notice ? 1 : 0,
				m.replyConversationId,
				m.again ? 1 : 0,
				MANAGER_REQUESTS_MAX,
				m.type,
				m.draftId ?? null,
			],
		);
		return this.published(r.results[0]);
	}

	/**
	 * Why `managerSend` wrote nothing, in the order of 8C §4.1: `gone` (the
	 * project left the list, or the recipient left the project — the caller
	 * answers it like an unknown name), `send-off`, `already` (with the latest
	 * request), `too-many`, `archived` (X was archived in between).
	 */
	async managerSendRefusal(m: {
		ownerUserId: string;
		from: string;
		to: string;
		projectId: string;
		rootId: number;
		conversationId: string;
		again: boolean;
		type: EncargoType | null;
	}): Promise<
		| { reason: "gone" | "send-off" | "execution-off" | "too-many" | "archived" }
		| { reason: "already"; last: MessageRow }
	> {
		const r = await dbQuery<{ can_send: number | null; member: number; live: number }>(
			`SELECT (SELECT mp.can_send FROM manager_projects mp CROSS JOIN projects p ON p.project_id = mp.project_id
				WHERE mp.owner_user_id = ?1 AND mp.project_id = ?2 AND p.owner_user_id = ?1
				AND p.archived_at IS NULL AND p.kind = 'project') AS can_send,
				EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = ?1 AND a.name = ?3 AND a.project_id = ?2) AS member,
				EXISTS (SELECT 1 FROM conversations cv WHERE cv.id = ?4 AND cv.owner_user_id = ?1 AND cv.archived_at IS NULL) AS live`,
			[m.ownerUserId, m.projectId, m.to, m.conversationId],
		);
		const s = r.results[0];
		if (!s || s.can_send === null || !s.member) return { reason: "gone" };
		if (modeOf(s.can_send) === 0) return { reason: "send-off" };
		if (m.type === "ejecucion" && s.can_send !== 3) return { reason: "execution-off" };
		const prior = (await this.managerRequestsOf(m.ownerUserId, m.from, m.rootId)).filter(
			(x) => x.project_id === m.projectId,
		);
		const last = prior.at(-1);
		if (last && !m.again) return { reason: "already", last };
		if (prior.length >= MANAGER_REQUESTS_MAX) return { reason: "too-many" };
		return { reason: "archived" };
	}

	// ── Drafts of an execution request (8C.1 §2.3) ───────────────────────────

	/**
	 * Writes the draft of an execution request into T: a row of Shared Terminal
	 * to the Manager born `done` (like writeDone's), its root R, with what the
	 * confirmation sends in `wait_json`. Nothing reaches the project. One live
	 * draft per root and project: a new one marks the one before `replaced`
	 * (a confirmed one stays confirmed). `clientId` makes the same command in
	 * the same turn find this row again.
	 */
	async writeDraft(d: {
		ownerUserId: string;
		manager: string;
		spaceId: string;
		conversationId: string;
		rootId: number;
		clientId: string;
		draft: DraftSpec;
	}): Promise<MessageRow> {
		const body = await redactSecrets(d.ownerUserId, d.draft.body);
		const spec: DraftSpec = { ...d.draft, body };
		const text = `Encargo de ejecución para «${spec.projectName}» (@${spec.to}), espera tu confirmación:\n\n${body}`;
		const r = await dbQuery<MessageRow>(
			`INSERT OR IGNORE INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, client_id,
				conversation_id, root_id, wait_json, result_text, started_at, finished_at)
			 SELECT ?1, 'system', ?2, 'request', 'Borrador de encargo', 'done', ?3, ?4, cv.id, ?6, ?7, ?8, ${NOW}, ${NOW}
			 FROM conversations cv WHERE cv.id = ?5 AND cv.owner_user_id = ?1 AND cv.archived_at IS NULL
			 RETURNING *`,
			[
				d.ownerUserId,
				d.manager,
				d.spaceId,
				d.clientId,
				d.conversationId,
				d.rootId,
				JSON.stringify({ kind: "encargo-draft", ...spec }),
				text,
			],
		);
		const row =
			r.results[0] ??
			(
				await dbQuery<MessageRow>(
					"SELECT * FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ?",
					[d.ownerUserId, d.clientId, d.manager],
				)
			).results[0];
		if (!row) throw new ConversationArchivedError(d.conversationId);
		if (!r.results[0]) return row;
		this.published(row);
		const older = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET note = 'replaced'
			 WHERE id IN (SELECT x.id FROM agent_messages x INDEXED BY idx_agent_messages_root
				WHERE x.owner_user_id = ?1 AND x.root_id = ?2 AND x.from_id = 'system' AND x.to_id = ?3 AND x.id <> ?4
				AND x.note IS NULL AND json_extract(x.wait_json, '$.kind') = 'encargo-draft'
				AND json_extract(x.wait_json, '$.projectId') = ?5
				AND NOT EXISTS (SELECT 1 FROM agent_messages c WHERE c.owner_user_id = ?1 AND c.client_id = 'draft:' || x.id))
			 RETURNING *`,
			[d.ownerUserId, d.rootId, d.manager, row.id, spec.projectId],
		);
		for (const m of older.results) this.published(m);
		return row;
	}

	/** A draft by its id, with its state now; null = not a draft of this owner. */
	async draft(ownerUserId: string, id: number): Promise<DraftView | null> {
		const r = await dbQuery<DraftRow>(
			`SELECT ${DRAFT_COLUMNS} FROM agent_messages d
			 WHERE d.id = ?1 AND d.owner_user_id = ?2 AND d.from_id = 'system' AND d.kind = 'request'
			 AND json_extract(d.wait_json, '$.kind') = 'encargo-draft'`,
			[id, ownerUserId],
		);
		return r.results[0] ? draftView(r.results[0]) : null;
	}

	/** The drafts under one root (the joint wait's pass and its block), by idx_agent_messages_root. */
	async draftsOfRoot(ownerUserId: string, manager: string, rootId: number): Promise<DraftView[]> {
		const r = await dbQuery<DraftRow>(
			`SELECT ${DRAFT_COLUMNS} FROM agent_messages d INDEXED BY idx_agent_messages_root
			 WHERE d.owner_user_id = ?1 AND d.root_id = ?2 AND d.from_id = 'system' AND d.to_id = ?3 AND d.kind = 'request'
			 AND json_extract(d.wait_json, '$.kind') = 'encargo-draft' ORDER BY d.id`,
			[ownerUserId, rootId, manager],
		);
		return r.results.map(draftView);
	}

	/** The Manager's live drafts, newest first (`st encargos`), by idx_agent_messages_to. */
	async liveDrafts(ownerUserId: string, manager: string): Promise<DraftView[]> {
		const r = await dbQuery<DraftRow>(
			`SELECT ${DRAFT_COLUMNS} FROM agent_messages d INDEXED BY idx_agent_messages_to
			 WHERE d.owner_user_id = ?1 AND d.to_id = ?2 AND d.from_id = 'system' AND d.kind = 'request' AND d.note IS NULL
			 AND d.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${DRAFT_TTL_MS / 1000} seconds')
			 AND json_extract(d.wait_json, '$.kind') = 'encargo-draft' ORDER BY d.id DESC LIMIT 20`,
			[ownerUserId, manager],
		);
		return r.results.map(draftView).filter((d) => d.state === "live");
	}

	/** The drafts of conversation T (its cards), oldest first, by idx_agent_messages_conversation. */
	async draftsOf(ownerUserId: string, conversationId: string): Promise<DraftView[]> {
		const r = await dbQuery<DraftRow>(
			`SELECT ${DRAFT_COLUMNS} FROM agent_messages d INDEXED BY idx_agent_messages_conversation
			 WHERE d.owner_user_id = ?1 AND d.conversation_id = ?2 AND d.from_id = 'system' AND d.kind = 'request'
			 AND json_extract(d.wait_json, '$.kind') = 'encargo-draft' ORDER BY d.id LIMIT ${ENCARGOS_MAX}`,
			[ownerUserId, conversationId],
		);
		return r.results.map(draftView);
	}

	/**
	 * «Descartar» (the person): only a live draft that was not confirmed — in
	 * one statement, so a confirmation and a discard at once leave one or the
	 * other (V6). Null = it was not live; the caller reads why.
	 */
	async discardDraft(ownerUserId: string, id: number): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET note = 'discarded'
			 WHERE id = ?1 AND owner_user_id = ?2 AND from_id = 'system' AND note IS NULL
			 AND json_extract(wait_json, '$.kind') = 'encargo-draft'
			 AND NOT EXISTS (SELECT 1 FROM agent_messages c WHERE c.owner_user_id = ?2 AND c.client_id = 'draft:' || ?1)
			 RETURNING *`,
			[id, ownerUserId],
		);
		return this.published(r.results[0]);
	}

	/**
	 * The joint wait's wake-up (8C.1 §3.3 step 2): a request of Shared Terminal
	 * to the Manager in T, under R, with the wait's id — so `chainRequests`
	 * counts it and `--again` can follow. Not through `send`: its delivery guard
	 * wants an `active` project (the personal space is `off`) and its budget
	 * would refuse it, and this one is written always, spent budget included.
	 * Its key `encargos:<wait>` makes a round cut after it find the same row.
	 */
	async writeEncargosWake(w: {
		ownerUserId: string;
		manager: string;
		spaceId: string;
		conversationId: string;
		rootId: number;
		waitId: number;
		body: string;
		waitJson: string;
	}): Promise<MessageRow> {
		const clientId = `encargos:${w.waitId}`;
		const r = await dbQuery<MessageRow>(
			`INSERT OR IGNORE INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, client_id,
				root_id, conversation_id, wait_id, wait_json)
			 VALUES (?1, 'system', ?2, 'request', ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9) RETURNING *`,
			[
				w.ownerUserId,
				w.manager,
				w.body,
				w.spaceId,
				clientId,
				w.rootId,
				w.conversationId,
				w.waitId,
				w.waitJson,
			],
		);
		if (r.results[0]) return this.published(r.results[0]) as MessageRow;
		const prior = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ?",
			[w.ownerUserId, clientId, w.manager],
		);
		if (!prior.results[0]) throw new Error("message insert returned nothing");
		return prior.results[0];
	}

	/**
	 * 8C.1 §2.3: the type that keeps an execution under root R from opening a
	 * goal or a work in `projectId` — the Manager's requests there are all
	 * consultas or propuestas (a notice enables nothing) —, or null when it may.
	 * An execution counts only while it stands: not cancelled and not failed
	 * before it started (v70). v70's goal trigger holds the same rule. By
	 * idx_agent_messages_root.
	 */
	async encargoRestriction(
		ownerUserId: string,
		rootId: number,
		projectId: string,
	): Promise<"consulta" | "propuesta" | null> {
		const r = await dbQuery<
			Pick<MessageRow, "notice" | "state" | "started_at" | "cancelled_at"> & {
				request_type: EncargoType | null;
			}
		>(
			`SELECT m.request_type, m.notice, m.state, m.started_at, m.cancelled_at FROM agent_messages m INDEXED BY idx_agent_messages_root
			 WHERE m.owner_user_id = ? AND m.root_id = ? AND m.kind = 'request' AND m.reply_conversation_id IS NOT NULL
			 AND m.project_id = ? ORDER BY m.id`,
			[ownerUserId, rootId, projectId],
		);
		if (!r.results.length) return null;
		const stands = (m: (typeof r.results)[number]) =>
			m.cancelled_at === null && !(m.state === "failed" && m.started_at === null);
		if (
			r.results.some(
				(m) => m.notice === 0 && (m.request_type ?? "ejecucion") === "ejecucion" && stands(m),
			)
		)
			return null;
		return r.results.some((m) => m.request_type === "propuesta") ? "propuesta" : "consulta";
	}

	/** Whether the agent has a turn in course (any slot). */
	async hasRunning(agent: AgentRow): Promise<boolean> {
		const r = await dbQuery<{ x: number }>(
			"SELECT 1 AS x FROM agent_messages INDEXED BY idx_agent_messages_running WHERE state = 'running' AND owner_user_id = ? AND to_id = ? LIMIT 1",
			[agent.owner_user_id, agent.name],
		);
		return r.results.length > 0;
	}

	/**
	 * «Reiniciar contexto» (ajustes §6.2): +1 on the agent's context epoch, so
	 * the runner opens a new ACP session for every conversation at its next
	 * message instead of resuming one saved with the old number. The "no turn
	 * in course" guard is in the same statement: a check apart from the write
	 * would let a claim slip in between and run on with the context the person
	 * just asked to drop. Null = busy (or the agent is gone).
	 */
	async raiseContextEpoch(agent: AgentRow): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>(
			`UPDATE acp_agents SET context_epoch = context_epoch + 1
			 WHERE owner_user_id = ?1 AND agent_id = ?2
				AND NOT EXISTS (SELECT 1 FROM agent_messages y INDEXED BY idx_agent_messages_running
					WHERE y.state = 'running' AND y.owner_user_id = ?1 AND y.to_id = ?3)
			 RETURNING *`,
			[agent.owner_user_id, agent.agent_id, agent.name],
		);
		const row = r.results[0] ?? null;
		if (row) {
			this.byId.set(row.agent_id, row);
			this.publish(row.owner_user_id, { type: "agents" });
			logger.info(`[acp] @${row.name} context_epoch → ${row.context_epoch}`);
		}
		return row;
	}

	/** The message running with one session key of this agent (at most one: the claim's guard). */
	async runningIn(agent: AgentRow, key: string): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			`SELECT m.* FROM agent_messages m WHERE m.owner_user_id = ? AND m.to_id = ? AND m.state = 'running' AND ${keySql("m")} = ?`,
			[agent.owner_user_id, agent.name, key],
		);
		return r.results[0] ?? null;
	}

	/**
	 * The agent's other messages running now (≤ max_concurrency − 1), for the
	 * prompt's header: «también corren» names each one, and `sharedCheckout`
	 * the ones in the main checkout when conversations run in parallel. One
	 * read by `idx_agent_messages_running`, with their topics' titles.
	 */
	async othersRunning(
		agent: AgentRow,
		msg: MessageRow,
	): Promise<{ others: OtherRun[]; sharedCheckout: number[] }> {
		const r = await dbQuery<
			Pick<
				MessageRow,
				"id" | "task_id" | "context" | "conversation_id" | "started_at" | "created_at"
			> & {
				title: string | null;
			}
		>(
			// The topic's title by its primary key, per running row (≤ 3).
			`SELECT m.id, m.task_id, m.context, m.conversation_id, m.started_at, m.created_at, c.title
			 FROM agent_messages m LEFT JOIN conversations c ON c.id = m.conversation_id AND c.owner_user_id = m.owner_user_id
			 WHERE m.state = 'running' AND m.owner_user_id = ? AND m.to_id = ? AND m.id <> ? ORDER BY m.id`,
			[agent.owner_user_id, agent.name, msg.id],
		);
		const sharedCheckout =
			msg.context === null && this.current(agent).parallel_conversations === 1
				? r.results.filter((m) => m.context === null).map((m) => m.id)
				: [];
		return {
			others: r.results.map((m) => ({
				id: m.id,
				taskId: m.task_id ?? null,
				work: m.context ?? null,
				// A work's message runs in the work, whatever topic it came from.
				conversation:
					m.context === null && m.conversation_id
						? { id: m.conversation_id, title: m.title ?? null }
						: null,
				since: m.started_at ?? m.created_at,
			})),
			sharedCheckout,
		};
	}

	/**
	 * What [st-contexto] block a running message's session was given (v53):
	 * the UI's «qué se recuperó al empezar». The text apart (message_context),
	 * the row only flagged (`context_sent`); the last one sent, if several.
	 */
	async recordContextBlock(agent: AgentRow, messageId: number, text: string): Promise<void> {
		const kept = await dbQuery<{ message_id: number }>(
			`INSERT OR REPLACE INTO message_context (owner_user_id, message_id, text)
			 SELECT owner_user_id, id, ? FROM agent_messages
			 WHERE id = ? AND owner_user_id = ? AND to_id = ? AND state = 'running' RETURNING message_id`,
			[text, messageId, agent.owner_user_id, agent.name],
		);
		if (!kept.results.length) return;
		const r = await dbQuery<MessageRow>(
			"UPDATE agent_messages SET context_sent = 1 WHERE id = ? AND owner_user_id = ? AND context_sent = 0 RETURNING *",
			[messageId, agent.owner_user_id],
		);
		this.published(r.results[0]);
	}

	/** The [st-contexto] block a message's session was given; null = none. */
	async contextBlockOf(ownerUserId: string, messageId: number): Promise<string | null> {
		const r = await dbQuery<{ text: string }>(
			"SELECT text FROM message_context WHERE owner_user_id = ? AND message_id = ?",
			[ownerUserId, messageId],
		);
		return r.results[0]?.text ?? null;
	}

	/**
	 * What the prompt's header says of the message's task: id and title, and,
	 * when it is already in review or done, since when — the header warns
	 * without refusing (#516: a dispatch made stale by the task's progress).
	 * By primary key, and the task's last status event by idx_task_events_task.
	 */
	async taskHeader(
		ownerUserId: string,
		taskId: number,
	): Promise<{ id: number; title: string; status: string; since: string | null } | null> {
		const r = await dbQuery<{ id: number; title: string; status: string; done_at: string | null }>(
			"SELECT id, title, status, done_at FROM tasks WHERE id = ? AND owner_user_id = ?",
			[taskId, ownerUserId],
		);
		const t = r.results[0];
		if (!t) return null;
		let since: string | null = null;
		if (t.status === "done") since = t.done_at;
		else if (t.status === "review") {
			const e = await dbQuery<{ created_at: string }>(
				`SELECT created_at FROM task_events WHERE owner_user_id = ? AND task_id = ? AND kind IN ('status', 'reopened')
				 ORDER BY id DESC LIMIT 1`,
				[ownerUserId, taskId],
			);
			since = e.results[0]?.created_at ?? null;
		}
		return { id: t.id, title: t.title, status: t.status, since };
	}

	/**
	 * Whether the chain `msg` runs in may read `projectId`'s secrets (#209): the
	 * message comes from the person, Shared Terminal or an agent of the project,
	 * AND its root (the person's message the chain started from) was posted in
	 * that project or sent directly to an agent of it. An agent of the project
	 * working on a direct request of an agent of another project — or on any
	 * link of a chain started elsewhere, however many agents it went through —
	 * gets nothing: that chain is not the project's. Membership is read now.
	 */
	async chainOfProject(msg: MessageRow, projectId: string): Promise<boolean> {
		const r = await dbQuery(
			`SELECT 1 FROM agent_messages r WHERE r.owner_user_id = ?1 AND r.id = ?2 AND r.from_id = 'owner'
			 AND (r.project_id = ?3 OR (r.project_id IS NULL
				AND EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = ?1 AND a.name = r.to_id AND a.project_id = ?3)))
			 AND (?4 IN ('owner', 'system')
				OR EXISTS (SELECT 1 FROM acp_agents s WHERE s.owner_user_id = ?1 AND s.name = ?4 AND s.project_id = ?3))`,
			[msg.owner_user_id, msg.root_id ?? msg.id, projectId, msg.from_id],
		);
		return r.results.length > 0;
	}

	/**
	 * Agent → agent requests already sent under one root (the round budget).
	 * Shared Terminal's own requests (a recovery report inherits its root) are
	 * not rounds.
	 */
	async chainRequests(ownerUserId: string, rootId: number): Promise<number> {
		const r = await dbQuery<{ n: number }>(
			"SELECT COUNT(*) AS n FROM agent_messages WHERE owner_user_id = ? AND root_id = ? AND kind = 'request' AND (from_id <> 'system' OR wait_id IS NOT NULL)",
			[ownerUserId, rootId],
		);
		return Number(r.results[0]?.n ?? 0);
	}

	/**
	 * The message one slot of this agent took and has not settled. At most one —
	 * two only if the backend died inside `interrupt`: the interrupted one first.
	 */
	async runningInSlot(agent: AgentRow, slot: number): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages INDEXED BY idx_agent_messages_running WHERE owner_user_id = ? AND to_id = ? AND state = 'running' AND slot = ? ORDER BY id",
			[agent.owner_user_id, agent.name, slot],
		);
		return r.results[0] ?? null;
	}

	/**
	 * One statement (the whole distribution: there is no scheduler). Slots are
	 * interchangeable: what decides is the message's session key (`sessionKey`).
	 * Slot `slot` takes the oldest pending message it may run, recording itself,
	 * only if:
	 * - the slot runs nothing now and exists (slot ≤ the agent's max_concurrency);
	 * - EXCLUSION: nothing of the agent runs with the same key (one ACP session, one
	 *   run), nor — unless `parallel_conversations` — anything else in the main
	 *   checkout when the message runs there;
	 * - `onlyKey`: a slot holding a session it cannot close (processes the agent
	 *   left running there) takes only that key's messages;
	 * - AFFINITY: a key whose session a slot L may still hold open — L's latest
	 *   started message is of it and L ≤ max_concurrency — goes to L and no other
	 *   slot. A slot keeps its session open after the message (it closes it only
	 *   on taking another key), so a second slot would open the same session
	 *   again: two adapters on one transcript, and L's copy, stale, used for the
	 *   next message L takes. It blocks nothing: L, if busy, runs that very key,
	 *   which excludes it anyway; a restarted L holds nothing and still takes it.
	 *   Any slot takes a key that never ran, whose slot moved on to another key
	 *   or is past the cap. Two slots with the key as their latest (a cap lowered
	 *   and raised again): the one that started it last;
	 * - the agent's running count < max_concurrency and the backend's < maxRunning.
	 * Eligibility depends on the key and the agent alone, so the order by id is
	 * FIFO within each key and starves none.
	 *
	 * The SELECT first decides nothing: nearly every claim is an idle slot's
	 * (R25), and this one takes no write lock. It is the UPDATE's first conditions, so what
	 * it lets through the UPDATE still judges whole.
	 */
	async claim(
		agent: AgentRow,
		slot = 1,
		onlyKey: string | null = null,
	): Promise<MessageRow | null> {
		this.touch(agent.agent_id);
		// The deploy's claim pause (#513): nothing starts, what waits stays pending.
		if (this.waitingClosed || claimPause()) return null;
		const queued = await dbQuery(
			`SELECT 1 FROM agent_messages m WHERE m.owner_user_id = ? AND m.to_id = ? AND m.state = 'pending'
			 ${onlyKey === null ? "" : `AND ${keySql("m")} = ?`} LIMIT 1`,
			[agent.owner_user_id, agent.name, ...(onlyKey === null ? [] : [onlyKey])],
		);
		// Again: the shutdown (or a pause) may have started during the SELECT.
		if (!queued.results.length || this.waitingClosed || claimPause()) return null;
		// `profile_attempt` is what lets the Manager's message pass the v60 profile
		// guard (db.ts MANAGER_8B_DDL); the interruption report below writes it too.
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'running', attempts = attempts + 1, profile_attempt = attempts + 1, started_at = ${NOW}, slot = ?3
			 WHERE id = (WITH ${LAST_OF_SLOT}
				SELECT m.id FROM agent_messages m WHERE m.owner_user_id = ?1 AND m.to_id = ?2 AND m.state = 'pending'
				AND (?4 IS NULL OR ${keySql("m")} = ?4)
				AND NOT ${excluded("m")}
				AND COALESCE((SELECT l.slot FROM last l WHERE l.key = ${keySql("m")}
					ORDER BY l.started_at DESC, l.id DESC LIMIT 1), ?3) = ?3
				ORDER BY m.id LIMIT 1)
			 AND ${RUN_GUARD}
			 RETURNING *`,
			[agent.owner_user_id, agent.name, slot, onlyKey, this.config.maxRunning],
		);
		if (r.results[0]) this.turns.delete(`${agent.agent_id}:${slot}`);
		return this.published(r.results[0]);
	}

	/**
	 * The runner found `id` running in its slot with nobody working on it: it
	 * ends `uncertain`, and a message from Shared Terminal itself — the controlled
	 * continuation, which asks for a report — takes its place, already `running`
	 * (the runner sends it right away): in the ACP session of its key, linked to
	 * it (`recovery_of`, what "Revisar interrupción" shows), in its conversation
	 * and scope. Null when there is nothing to report on.
	 *
	 * The report is written BEFORE the interrupted run ends, so the place is
	 * never free in between: another conversation would take the main checkout,
	 * or another agent the cap, for as long as its run lasts. No cap and no
	 * exclusion is judged: what ran is replaced, nothing is added. Until the
	 * second statement the slot has two running rows, which lets nothing in; a
	 * backend that dies there is asked again (the runner retries, or restarts and
	 * finds the interrupted one first) and writes no second report.
	 */
	async interrupt(
		agent: AgentRow,
		id: number,
		slot: number,
		note: string,
		rawBody: string,
	): Promise<MessageRow | null> {
		const body = await redactSecrets(agent.owner_user_id, rawBody);
		await dbQuery(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, profile_attempt, started_at, slot, context, recovery_of, conversation_id, project_id, task_id, root_id, depth)
			 SELECT ?1, 'system', ?2, 'request', ?4, 'running', 1, 1, ${NOW}, ?3, o.context, o.id, o.conversation_id, o.project_id, o.task_id, COALESCE(o.root_id, o.id), o.depth
			 FROM agent_messages o WHERE o.owner_user_id = ?1 AND o.to_id = ?2 AND o.id = ?5
			 AND o.state = 'running' AND o.slot = ?3
			 AND NOT EXISTS (SELECT 1 FROM agent_messages r WHERE r.owner_user_id = ?1 AND r.recovery_of = o.id AND r.state = 'running')`,
			[agent.owner_user_id, agent.name, slot, body, id],
		);
		// Another slot's message is not this slot's to end.
		const report = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages WHERE owner_user_id = ? AND to_id = ? AND recovery_of = ? AND state = 'running' AND slot = ?",
			[agent.owner_user_id, agent.name, id, slot],
		);
		if (!report.results[0]) return null;
		await this.settle(agent, id, null, { state: "uncertain", note });
		return this.published(report.results[0]);
	}

	/** Changes how many slots (messages at once) the agent runs; a new slot is launched at once. */
	async setMaxConcurrency(ownerUserId: string, name: string, n: number): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>(
			"UPDATE acp_agents SET max_concurrency = ? WHERE owner_user_id = ? AND name = ? RETURNING *",
			[n, ownerUserId, name],
		);
		const row = r.results[0] ?? null;
		if (row) {
			this.byId.set(row.agent_id, row);
			this.wakeAgent(row);
			this.publish(ownerUserId, { type: "agents" });
			logger.info(`[acp] @${name} max_concurrency → ${n}`);
			// Raising it launches the new slots now (the probe never doubles one);
			// lowering it lets the extra slots finish what they run and claim nothing.
			void this.checkRunner(row);
		}
		return row;
	}

	/** Whether the agent's conversations may run at once in its main checkout (no isolation between them). */
	async setParallelConversations(
		ownerUserId: string,
		name: string,
		on: boolean,
	): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>(
			"UPDATE acp_agents SET parallel_conversations = ? WHERE owner_user_id = ? AND name = ? RETURNING *",
			[on ? 1 : 0, ownerUserId, name],
		);
		const row = r.results[0] ?? null;
		if (row) {
			this.byId.set(row.agent_id, row);
			this.wakeAgent(row);
			this.publish(ownerUserId, { type: "agents" });
			logger.info(`[acp] @${name} parallel_conversations → ${on}`);
		}
		return row;
	}

	/**
	 * Whether the agent's sessions load the Claude account's connectors (#1705).
	 * The runner reads it with every claim (X-ST-Connectors) and reopens the
	 * session on its next message, like a protocol change. Never for a Manager:
	 * the statement itself refuses it (null, and the route says why).
	 */
	async setAccountConnectors(
		ownerUserId: string,
		name: string,
		on: boolean,
	): Promise<AgentRow | null> {
		const r = await dbQuery<AgentRow>(
			"UPDATE acp_agents SET account_connectors = ? WHERE owner_user_id = ? AND name = ? AND profile != 'manager' RETURNING *",
			[on ? 1 : 0, ownerUserId, name],
		);
		const row = r.results[0] ?? null;
		if (row) {
			this.byId.set(row.agent_id, row);
			this.wakeAgent(row);
			this.publish(ownerUserId, { type: "agents" });
			logger.info(`[acp] @${name} account_connectors → ${on} (applied when its session reopens)`);
		}
		return row;
	}

	/**
	 * Records the run's result; the reply to an agent's request is the v21 trigger's, same statement.
	 * `attempt`: the claim whose run this is, as for `release` — a result
	 * re-posted after its answer was lost must not close a later run of the same
	 * message (requeued and claimed by another slot meanwhile, #344). Null only
	 * for `interrupt`, which judges the run by its slot.
	 */
	async settle(
		agent: AgentRow,
		id: number,
		attempt: number | null,
		s: {
			state: MessageState;
			text?: string | null;
			stopReason?: string | null;
			note?: string | null;
			usage?: unknown;
		},
	): Promise<MessageRow | null> {
		// A sign of life: the turn it ends may have been silent for long.
		this.touch(agent.agent_id);
		// Before the UPDATE: the reply v22's trigger copies from it is redacted too.
		const redact = await redactorFor(agent.owner_user_id);
		s = {
			...s,
			text: typeof s.text === "string" ? redact(s.text) : s.text,
			note: typeof s.note === "string" ? redact(s.note) : s.note,
		};
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = ?, result_text = ?, stop_reason = ?, note = ?, usage_json = ?, finished_at = ${NOW}
			 WHERE id = ? AND owner_user_id = ? AND to_id = ? AND state = 'running' AND (? IS NULL OR attempts = ?) RETURNING *`,
			[
				s.state,
				s.text ?? null,
				s.stopReason ?? null,
				s.note ?? null,
				usageJson(s.usage),
				id,
				agent.owner_user_id,
				agent.name,
				attempt,
				attempt,
			],
		);
		const row = this.published(r.results[0]);
		// The trigger's reply (same statement) is a new message: push it too.
		if (row?.state === "done" && row.kind === "request" && row.from_id !== "owner") {
			try {
				const reply = await dbQuery<MessageRow>(
					"SELECT * FROM agent_messages WHERE owner_user_id = ? AND reply_to = ? AND kind = 'reply'",
					[row.owner_user_id, row.id],
				);
				this.published(reply.results[0]);
			} catch (err) {
				// The reply is written (same statement); only its event is lost.
				// Failing the settle would gain nothing — a re-posted result finds
				// the row settled and never reads again. What the event did for
				// the asker's waiting claims is done by hand: woken, they claim it
				// now rather than when their wait runs out. The live view catches
				// up on its next read.
				logger.warn(
					`[acp] #${row.id}: the reply its trigger wrote was not published: ${(err as Error).message}`,
				);
				this.wakeWhere((a) => a.owner_user_id === row.owner_user_id && a.name === row.from_id);
			}
		}
		// Run whether or not the UPDATE matched: a runner that lost the answer
		// re-posts the same result, finds the row already settled (409), and this
		// still writes the notice a crash between the two statements left out.
		if (s.state === "failed" || s.state === "uncertain")
			await this.noticeUnfinished(agent.owner_user_id, id);
		return row;
	}

	/**
	 * The v22 trigger answers an agent's request only when it ends `done`. One
	 * that ends `failed` or `uncertain` would leave its sender — told by the
	 * protocol that the answer arrives by itself and not to wait for it — with
	 * nothing, ever. This writes that answer: a `reply` correlated by
	 * `reply_to`, in the request's scope and depth, at most once per request
	 * and terminal state (an `uncertain` request the person requeues may still
	 * end `done`, and then the trigger's real reply follows). A person's
	 * message gets none: the person sees the state in Chat. A cancelled request
	 * (`failed` + `cancelled_at`) gets the same answer with its own text, once:
	 * any reply to it since is that notice (its `note` is gone once it has run).
	 *
	 * The notice must not become a resend by other means: the requester is a
	 * model that could simply ask again, repeating effects the interrupted run
	 * may already have had. Shared Terminal itself never re-sends; the text
	 * tells the agent not to either, and leaves the retry to the person
	 * (requeue). A repeat the agent sends anyway is still bounded by depth.
	 */
	private async noticeUnfinished(
		ownerUserId: string,
		id: number,
		/** A `running` request told now as `uncertain` (onTerminated): its run ends only at the restart's recovery. */
		runningAs: "uncertain" | null = null,
	): Promise<void> {
		const r = await dbQuery<MessageRow>(
			`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, project_id, depth, note, context, root_id, conversation_id, task_id)
			 SELECT m.owner_user_id, m.to_id, m.from_id, 'reply', m.id,
				CASE WHEN m.cancelled_at IS NOT NULL THEN
				'Tu mensaje #' || m.id || ' a @' || m.to_id || ' fue cancelado ' ||
				CASE WHEN m.attempts = 0 THEN 'antes de empezar: no se ejecutó' ELSE 'en la cola; pudo haberse ejecutado antes' END ||
				'. No hay respuesta. No lo reenvíes por tu cuenta: decí en tu respuesta que fue cancelado y seguí solo con lo que no dependa de él.'
				ELSE
				'Tu mensaje #' || m.id || ' a @' || m.to_id || ' no terminó: ' ||
				CASE COALESCE(?3, m.state) WHEN 'failed' THEN 'falló' ELSE 'se interrumpió y su estado es incierto: pudo haber hecho parte del trabajo' END ||
				COALESCE(' — ' || m.note, '') || '. No hay respuesta de @' || m.to_id || ' para ese pedido. ' ||
				'No lo repitas ni lo reenvíes por tu cuenta: puede haber tenido efectos, y si se reintenta lo decide la persona. ' ||
				'Decí en tu respuesta que ese pedido no terminó y seguí solo con lo que no dependa de él.'
				END,
				-- A Manager's request (v68) tells it in the person's conversation T, as its reply would.
				'pending', CASE WHEN m.reply_conversation_id IS NULL THEN m.project_id
					ELSE (SELECT t.project_id FROM conversations t WHERE t.id = m.reply_conversation_id AND t.owner_user_id = m.owner_user_id) END,
				MAX(m.depth - 1, 0), CASE WHEN m.cancelled_at IS NOT NULL THEN 'unfinished:cancelled' ELSE 'unfinished:' || COALESCE(?3, m.state) END,
				-- A notice does not keep its work open (#518, works.ts busy): sent from a
				-- work closed since, what it says back goes to the sender's topic instead.
				CASE WHEN m.notice = 1 AND NOT EXISTS (SELECT 1 FROM agent_works w
					WHERE w.owner_user_id = m.owner_user_id AND w.id = m.from_context AND w.state = 'active') THEN NULL
					ELSE m.from_context END,
				m.root_id, COALESCE(m.reply_conversation_id, m.conversation_id),
				CASE WHEN m.reply_conversation_id IS NULL THEN m.task_id END
			 FROM agent_messages m
			 WHERE m.owner_user_id = ?1 AND m.id = ?2 AND m.kind = 'request' AND (m.state IN ('failed', 'uncertain') OR (?3 IS NOT NULL AND m.state = 'running'))
			 AND EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = m.owner_user_id AND a.name = m.from_id)
			 -- 8C.1 §3.3: under an open joint wait the wait's block tells it, once.
			 AND NOT (${ENCARGO_HELD("m")})
			 AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.owner_user_id = m.owner_user_id
				AND x.reply_to = m.id AND x.kind = 'reply'
				-- By the notice's fixed text, never its note: the note is the reply's
				-- run's (its settle, a release, an interrupt write it), so a notice the
				-- sender already processed would no longer be found, and a later
				-- settle of the same request (the /start's recovery after
				-- onTerminated, a re-posted result) would write a second one (#1021).
				AND CASE WHEN m.cancelled_at IS NOT NULL THEN x.created_at >= m.cancelled_at
					ELSE x.body LIKE 'Tu mensaje #' || m.id || ' a @' || m.to_id || ' no terminó: ' ||
						CASE COALESCE(?3, m.state) WHEN 'failed' THEN 'falló' ELSE 'se interrumpió' END || '%' END)
			 RETURNING *`,
			[ownerUserId, id, runningAs],
		);
		this.published(r.results[0]);
	}

	/**
	 * Cancels message `base` — with `group`, every message of its send (same
	 * sender and `client_id`) — while `pending`: the claim's own writer and the
	 * claim's own condition, so a message is either claimed or cancelled, never
	 * both. Terminal as `failed` + `cancelled_at`: it is not requeued (that
	 * takes `uncertain`) and needs no review. One never attempted gives its
	 * budget back in the same UPDATE (v58 trigger, db.ts). Only a request,
	 * and not Shared Terminal's own: a cancelled reply would leave its asker
	 * waiting. The rest of the group is in `notPending`, as it is now.
	 *
	 * An agent whose request is cancelled is told (noticeUnfinished), unless
	 * `senderKnows`: it is the session that asked for it. Also for a row already
	 * cancelled: the same call again writes a notice a crash left out.
	 */
	async cancel(
		base: MessageRow,
		opts: { group: boolean; senderKnows?: (m: MessageRow) => boolean },
	): Promise<{ changed: MessageRow[]; notPending: MessageRow[] }> {
		const r = await this.changePending(
			base,
			opts.group,
			`state = 'failed', cancelled_at = ${NOW}, finished_at = ${NOW}`,
			[],
			"kind = 'request' AND from_id <> 'system'",
		);
		for (const m of [...r.changed, ...r.notPending])
			if (m.cancelled_at !== null && !opts.senderKnows?.(m))
				await this.noticeUnfinished(m.owner_user_id, m.id);
		return r;
	}

	/**
	 * Changes the text of a person's message (or its group) while `pending`: same
	 * row, same place in the queue. Never one that had an attempt: the agent may
	 * have worked on the old text.
	 */
	async edit(
		base: MessageRow,
		body: string,
		group: boolean,
	): Promise<{ changed: MessageRow[]; notPending: MessageRow[] }> {
		return this.changePending(
			base,
			group,
			`body = ?, edited_at = ${NOW}`,
			[await redactSecrets(base.owner_user_id, body)],
			"from_id = 'owner' AND attempts = 0",
		);
	}

	private async changePending(
		base: MessageRow,
		group: boolean,
		set: string,
		params: unknown[],
		only: string,
	): Promise<{ changed: MessageRow[]; notPending: MessageRow[] }> {
		const whole = group && base.client_id !== null;
		const where = whole
			? "owner_user_id = ? AND client_id = ? AND from_id = ?"
			: "owner_user_id = ? AND id = ?";
		const key = whole
			? [base.owner_user_id, base.client_id, base.from_id]
			: [base.owner_user_id, base.id];
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET ${set} WHERE ${where} AND state = 'pending' AND ${only} RETURNING *`,
			[...params, ...key],
		);
		for (const m of r.results) this.published(m);
		const done = new Set(r.results.map((m) => m.id));
		const all = await dbQuery<MessageRow>(
			`SELECT * FROM agent_messages WHERE ${where} ORDER BY id`,
			key,
		);
		return {
			changed: r.results.sort((a, b) => a.id - b.id),
			notPending: all.results.filter((m) => !done.has(m.id)),
		};
	}

	/** Fails what is still pending or running for `name`, and tells agent senders. */
	private async failInbox(
		ownerUserId: string,
		name: string,
		opts: { onlyIfUnheld: boolean },
	): Promise<void> {
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'failed', note = 'the agent it was addressed to was deleted', finished_at = ${NOW}
			 WHERE owner_user_id = ?1 AND to_id = ?2 AND state IN ('pending', 'running')
			 ${opts.onlyIfUnheld ? "AND NOT EXISTS (SELECT 1 FROM acp_agents WHERE owner_user_id = ?1 AND name = ?2)" : ""}
			 RETURNING *`,
			[ownerUserId, name],
		);
		for (const m of r.results) {
			this.published(m);
			if (m.kind === "request") await this.noticeUnfinished(ownerUserId, m.id);
		}
	}

	/**
	 * Soft delete of an agent's session (`terminated`; E5 #201). Nothing runs
	 * there until the person starts it again — maybe never — and an agent that
	 * asked it something was told the answer arrives by itself: it would wait
	 * for ever. So OTHER AGENTS' requests to it are answered now with the usual
	 * unfinished notice:
	 * - a pending one ends `failed` (it never ran);
	 * - a running one (its container was just killed mid-turn) STAYS `running`
	 *   and its sender is told now that it is uncertain. It is not settled
	 *   here: a `/start` gives it to its slot's runner, whose recovery marks it
	 *   `uncertain` and sends the report in its ACP session — the prompt that
	 *   closes the orphan turn the resumed session opens. Settled here, that
	 *   turn would be closed by the next message of the conversation, which
	 *   could redo the cut work (#1021 review). The recovery's own notice finds
	 *   this one (`unfinished:uncertain`) and writes no second one. Its open
	 *   questions are orphaned now (nobody will deliver their answer).
	 * The person's messages and every reply stay as they are: a `/start` takes
	 * them up. Best-effort, like `onPurged`: a failure logs and the soft delete
	 * stands; both DELETE routes call it every time (idempotent), so a retry
	 * finishes it.
	 */
	async onTerminated(sessionId: string): Promise<void> {
		const agent = await this.bySession(sessionId);
		if (!agent) return;
		const note = "the agent it was addressed to was deleted (session terminated)";
		const failed = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'failed', note = ?, finished_at = ${NOW}
			 WHERE owner_user_id = ? AND to_id = ? AND state = 'pending' AND kind = 'request'
			 AND from_id NOT IN ('owner', 'system')
			 RETURNING *`,
			[note, agent.owner_user_id, agent.name],
		);
		for (const m of failed.results) {
			this.published(m);
			await this.noticeUnfinished(agent.owner_user_id, m.id);
		}
		const running = await dbQuery<MessageRow>(
			`SELECT * FROM agent_messages WHERE owner_user_id = ? AND to_id = ? AND state = 'running' AND kind = 'request'
			 AND from_id NOT IN ('owner', 'system')`,
			[agent.owner_user_id, agent.name],
		);
		if (running.results.length) {
			const q = await dbQuery<QuestionRow>(
				`UPDATE agent_questions SET state = 'orphaned', note = ?
				 WHERE owner_user_id = ? AND agent = ? AND state IN ('open', 'answered')
				 AND message_id IN (SELECT value FROM json_each(?)) RETURNING *`,
				[note, agent.owner_user_id, agent.name, JSON.stringify(running.results.map((m) => m.id))],
			);
			for (const row of q.results) this.publishedQuestion(row);
		}
		for (const m of running.results)
			await this.noticeUnfinished(agent.owner_user_id, m.id, "uncertain");
		const n = failed.results.length + running.results.length;
		if (n)
			logger.info(`[acp] @${agent.name} terminated: ${n} request(s) from other agents answered`);
	}

	/**
	 * Hard delete of an agent's session (before its row goes, by cascade):
	 * nothing will ever take what is queued for it, so it is closed now — not
	 * left `pending`/`running` in Project Chat until the name is reused — its
	 * open questions can no longer be delivered, and its cached row (which a
	 * token verification would otherwise keep honouring) is dropped.
	 */
	async onPurged(sessionId: string): Promise<void> {
		const agent = await this.bySession(sessionId);
		if (!agent) return;
		await this.failInbox(agent.owner_user_id, agent.name, { onlyIfUnheld: false });
		await this.orphanQuestions(agent, "the agent was deleted");
		this.byId.delete(agent.agent_id);
		this.activity.delete(agent.agent_id);
		this.loginMethods.delete(agent.agent_id);
		this.modelApplied.delete(agent.agent_id);
		this.effortApplied.delete(agent.agent_id);
		this.skillsApplied.delete(agent.agent_id);
		this.checkout.delete(agent.agent_id);
		this.held.delete(agent.agent_id);
		for (let k = 1; k <= MAX_SLOTS; k++) this.turns.delete(`${agent.agent_id}:${k}`);
		this.publish(agent.owner_user_id, { type: "agents" });
	}

	/**
	 * The runner proved the prompt never left: back to pending. `open`: the slot
	 * has the message's ACP session open. When it does not (it still holds the
	 * session before, or none), the claim's mark is undone: affinity reads a
	 * slot's latest started message as the session it holds, and this one would
	 * hand the session really open there to another slot.
	 *
	 * `attempt`: the claim being undone (the row's `attempts` as that claim
	 * returned it). `running` alone does not say whose run it is: the runner
	 * retries a release whose answer it lost (`api()`), and by then the first
	 * one may have put the message back and another slot claimed it — a retry
	 * judged by state would take it from under that run, and a third claim would
	 * execute it again while it still runs (#344). Every claim adds one to
	 * `attempts`, so a later claim never matches.
	 */
	async release(
		agent: AgentRow,
		id: number,
		attempt: number,
		note: string,
		open: boolean,
	): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'pending', note = ?${open ? "" : ", slot = NULL, started_at = NULL"}
			 WHERE id = ? AND owner_user_id = ? AND to_id = ? AND state = 'running' AND attempts = ? RETURNING *`,
			[note, id, agent.owner_user_id, agent.name, attempt],
		);
		return this.published(r.results[0]);
	}

	/**
	 * A person's decision, never automatic. A requeued message is no longer a
	 * reviewed interruption: if it is interrupted again, it needs a new review.
	 */
	async requeue(ownerUserId: string, id: number): Promise<MessageRow | null> {
		// A run of a work goes back only while that work is active: checked in the
		// statement, so a work closed in between is not raced (R4 of #1019). A
		// context with no work row (named before v26 made contexts works) is not a
		// work: it goes back as before.
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET state = 'pending', note = 'requeued by owner', reviewed_at = NULL, usage_json = NULL, requeues = requeues + 1
			 WHERE id = ?1 AND owner_user_id = ?2 AND state = 'uncertain'
				AND NOT EXISTS (SELECT 1 FROM agent_works w
					WHERE w.owner_user_id = ?2 AND w.id = agent_messages.context AND w.state != 'active')
			 RETURNING *`,
			[id, ownerUserId],
		);
		if (r.results[0]) return this.published(r.results[0]);
		// Nothing written: say why when it is the work.
		const why = await dbQuery<{ context: string | null; work_state: string | null }>(
			`SELECT m.context, w.state AS work_state FROM agent_messages m
			 JOIN agent_works w ON w.owner_user_id = m.owner_user_id AND w.id = m.context
			 WHERE m.id = ? AND m.owner_user_id = ? AND m.state = 'uncertain' AND m.context IS NOT NULL`,
			[id, ownerUserId],
		);
		const w = why.results[0];
		if (w && w.work_state !== "active")
			throw new WorkNotActiveError(w.context as string, w.work_state);
		return null;
	}

	/**
	 * The person reviewed an interrupted run and does NOT requeue it: it leaves
	 * the inbox. Only `uncertain`; the state stays, nothing is created or sent.
	 * Repeating it keeps the first review's time.
	 */
	async review(ownerUserId: string, id: number): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			`UPDATE agent_messages SET reviewed_at = COALESCE(reviewed_at, ${NOW})
			 WHERE id = ? AND owner_user_id = ? AND state = 'uncertain' RETURNING *`,
			[id, ownerUserId],
		);
		return this.published(r.results[0]);
	}

	/**
	 * `review` in batch, one statement: the ids named, or `all` the
	 * interruptions not reviewed yet (by the partial unreviewed index). Only
	 * `uncertain`; one already reviewed is done again. What was skipped gets
	 * its reason from one SELECT: `not-found` or `not-uncertain`.
	 */
	async reviewMany(
		ownerUserId: string,
		ids: number[] | "all",
	): Promise<{ done: number[]; skipped: Array<{ id: number; reasons: string[] }> }> {
		const r =
			ids === "all"
				? await dbQuery<MessageRow>(
						// By the partial index of the runs nobody reviewed: the reviewed
						// ones stay `uncertain` for ever and would otherwise be walked.
						`UPDATE agent_messages INDEXED BY idx_agent_messages_unreviewed SET reviewed_at = ${NOW}
						 WHERE owner_user_id = ? AND state = 'uncertain' AND reviewed_at IS NULL RETURNING *`,
						[ownerUserId],
					)
				: await dbQuery<MessageRow>(
						`UPDATE agent_messages SET reviewed_at = COALESCE(reviewed_at, ${NOW})
						 WHERE owner_user_id = ? AND id IN (SELECT value FROM json_each(?)) AND state = 'uncertain' RETURNING *`,
						[ownerUserId, JSON.stringify(ids)],
					);
		for (const row of r.results) this.published(row);
		const done = r.results.map((m) => m.id);
		const rest = ids === "all" ? [] : ids.filter((id) => !done.includes(id));
		if (!rest.length) return { done, skipped: [] };
		const found = await dbQuery<{ id: number }>(
			"SELECT id FROM agent_messages WHERE owner_user_id = ? AND id IN (SELECT value FROM json_each(?))",
			[ownerUserId, JSON.stringify(rest)],
		);
		const exists = new Set(found.results.map((m) => Number(m.id)));
		return {
			done,
			skipped: rest.map((id) => ({
				id,
				reasons: [exists.has(id) ? "not-uncertain" : "not-found"],
			})),
		};
	}

	// ── Questions (ACP elicitation, e.g. AskUserQuestion) ─────────────────
	// Durable: a question survives the browser, the backend and the runner. The
	// ACP request that waits for the answer lives only in the runner, so a
	// runner restart orphans what it had not delivered — never answers it.

	private publishedQuestion(row: QuestionRow | null | undefined): QuestionRow | null {
		if (row) this.publish(row.owner_user_id, { type: "question", question: row });
		return row ?? null;
	}

	async openQuestion(
		agent: AgentRow,
		messageId: number | null,
		request: unknown,
	): Promise<QuestionRow> {
		// The message id decides where the question is shown (a project's chat
		// shows the questions of its messages), so it is kept only when it names
		// the message this agent is running — an id from the token holder alone
		// could post a question into a project the agent is not in.
		const r = await dbQuery<QuestionRow>(
			`INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state)
			 VALUES (?1, ?2, (SELECT id FROM agent_messages WHERE owner_user_id = ?1 AND to_id = ?2 AND id = ?3 AND state = 'running'), ?4, 'open')
			 RETURNING *`,
			[
				agent.owner_user_id,
				agent.name,
				messageId,
				JSON.stringify(redactDeep(await redactorFor(agent.owner_user_id), request)),
			],
		);
		return this.publishedQuestion(r.results[0]) as QuestionRow;
	}

	async question(ownerUserId: string, id: number): Promise<QuestionRow | null> {
		const r = await dbQuery<QuestionRow>(
			"SELECT * FROM agent_questions WHERE owner_user_id = ? AND id = ?",
			[ownerUserId, id],
		);
		return r.results[0] ?? null;
	}

	/** Questions of these messages, plus every still-open one of these agents. */
	async questionsFor(
		ownerUserId: string,
		messageIds: number[],
		agents: string[],
	): Promise<QuestionRow[]> {
		if (!messageIds.length && !agents.length) return [];
		// UNION, not OR: each half goes by its own index (message / agent+state);
		// with OR the planner read every question of the owner.
		const r = await dbQuery<QuestionRow>(
			`SELECT * FROM agent_questions WHERE owner_user_id = ?1 AND message_id IN (SELECT value FROM json_each(?2))
			 UNION
			 SELECT * FROM agent_questions WHERE owner_user_id = ?1 AND state = 'open' AND agent IN (SELECT value FROM json_each(?3))
			 ORDER BY id`,
			[ownerUserId, JSON.stringify(messageIds), JSON.stringify(agents)],
		);
		return r.results;
	}

	/**
	 * The questions asked while working on a page of messages (ascending ids),
	 * by the page's id range on idx_agent_questions_message, kept to the page
	 * here: `message_id IN json_each(ids)` reads each id twice (the json_each
	 * row and its probe), the range only the questions in it — those of other
	 * conversations whose messages fall in the range included.
	 */
	async questionsOfPage(ownerUserId: string, messageIds: number[]): Promise<QuestionRow[]> {
		if (!messageIds.length) return [];
		const r = await dbQuery<QuestionRow>(
			"SELECT * FROM agent_questions WHERE owner_user_id = ? AND message_id BETWEEN ? AND ? ORDER BY id",
			[ownerUserId, messageIds[0], messageIds[messageIds.length - 1]],
		);
		const page = new Set<number | null>(messageIds);
		return r.results.filter((q) => page.has(q.message_id));
	}

	/** The person's answer. One conditional UPDATE: only an open question takes one, once. */
	async answerQuestion(
		ownerUserId: string,
		id: number,
		response: unknown,
	): Promise<QuestionRow | null> {
		const r = await dbQuery<QuestionRow>(
			`UPDATE agent_questions SET state = 'answered', answer = ?, answered_at = ${NOW}
			 WHERE owner_user_id = ? AND id = ? AND state = 'open' RETURNING *`,
			[JSON.stringify(response), ownerUserId, id],
		);
		return this.publishedQuestion(r.results[0]);
	}

	async runnerQuestion(agent: AgentRow, id: number): Promise<QuestionRow | null> {
		const r = await dbQuery<QuestionRow>(
			"SELECT * FROM agent_questions WHERE owner_user_id = ? AND agent = ? AND id = ?",
			[agent.owner_user_id, agent.name, id],
		);
		return r.results[0] ?? null;
	}

	/** The runner handed the answer to the waiting ACP request (or the adapter withdrew it). */
	async closeQuestion(
		agent: AgentRow,
		id: number,
		to: "delivered" | "withdrawn",
	): Promise<QuestionRow | null> {
		const from = to === "delivered" ? "('answered')" : "('open', 'answered')";
		const r = await dbQuery<QuestionRow>(
			`UPDATE agent_questions SET state = ?, delivered_at = ${NOW}
			 WHERE owner_user_id = ? AND agent = ? AND id = ? AND state IN ${from} RETURNING *`,
			[to, agent.owner_user_id, agent.name, id],
		);
		return this.publishedQuestion(r.results[0]);
	}

	/**
	 * Runner start: the ACP requests of its previous run are gone. Nothing
	 * becomes answered. With a slot, only that slot's: the questions of messages
	 * it took (those tied to no message go with slot 1's: no row says whose) — another slot's runner,
	 * alive, still waits on its own. Without one (agent deleted): all of them.
	 */
	async orphanQuestions(agent: AgentRow, note: string, slot?: number): Promise<QuestionRow[]> {
		const r = await dbQuery<QuestionRow>(
			`UPDATE agent_questions SET state = 'orphaned', note = ?1
			 WHERE owner_user_id = ?2 AND agent = ?3 AND state IN ('open', 'answered')
			 AND (?4 IS NULL OR (?4 = 1 AND message_id IS NULL)
				OR message_id IN (SELECT id FROM agent_messages WHERE owner_user_id = ?2 AND to_id = ?3 AND slot = ?4))
			 RETURNING *`,
			[note, agent.owner_user_id, agent.name, slot ?? null],
		);
		for (const q of r.results) this.publishedQuestion(q);
		return r.results;
	}

	/** Agents (of this owner) waiting for the person right now: their open questions, oldest first. */
	private async openQuestions(ownerUserId: string): Promise<Map<string, OpenQuestion[]>> {
		const r = await dbQuery<{
			id: number;
			agent: string;
			message_id: number | null;
			conversation_id: string | null;
		}>(
			`SELECT q.id, q.agent, q.message_id, m.conversation_id FROM agent_questions q
			 LEFT JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
			 WHERE q.owner_user_id = ? AND q.state = 'open' ORDER BY q.id`,
			[ownerUserId],
		);
		const out = new Map<string, OpenQuestion[]>();
		for (const q of r.results) {
			const list = out.get(q.agent) ?? [];
			list.push({ id: q.id, messageId: q.message_id, conversationId: q.conversation_id ?? null });
			out.set(q.agent, list);
		}
		return out;
	}

	// ── Login (the adapter's terminal-auth methods) ─────────────────────────
	// The runner reports what its adapter advertises at `initialize`; the
	// person starts one from Chat ("Conectar cuenta"): the exact command runs in
	// a new terminal tab of the agent's session, as the session's user, so the
	// credentials land in the agent's own persistent ~/.claude. Memory only:
	// a runner reports again on every start.

	private readonly loginMethods = new Map<string, LoginMethod[]>();

	setLoginMethods(agent: AgentRow, methods: unknown): void {
		const ok: LoginMethod[] = [];
		for (const m of Array.isArray(methods) ? methods.slice(0, 8) : []) {
			const t = (m as { terminal?: { command?: unknown; args?: unknown; label?: unknown } })
				?.terminal;
			const id = (m as { id?: unknown })?.id;
			if (typeof id !== "string" || !/^[a-z0-9-]{1,40}$/.test(id) || !t) continue;
			// Only a program under the runtime mount or a system path, args from a
			// safe alphabet: this becomes a shell line in the tab, each arg inside
			// single quotes. "@" is in it because the adapter's own script lives
			// under its scoped package (node_modules/@agentclientprotocol/…).
			if (
				typeof t.command !== "string" ||
				!/^\/(opt\/st-acp|usr\/(local\/)?bin)\/[A-Za-z0-9._/-]+$/.test(t.command)
			)
				continue;
			const args = Array.isArray(t.args) ? t.args : [];
			if (!args.every((a) => typeof a === "string" && /^[A-Za-z0-9._/=@-]{1,200}$/.test(a)))
				continue;
			ok.push({
				id,
				name: String((m as { name?: unknown }).name ?? id).slice(0, 80),
				description: String((m as { description?: unknown }).description ?? "").slice(0, 200),
				command: [t.command, ...(args as string[])],
			});
		}
		this.loginMethods.set(agent.agent_id, ok);
		this.publish(agent.owner_user_id, { type: "agents" });
	}

	loginMethodsOf(agentId: string): LoginMethod[] {
		return this.loginMethods.get(agentId) ?? [];
	}

	/** Opens a terminal tab in the agent's session running the method's login command. */
	async startLogin(agent: AgentRow, methodId: string): Promise<{ tabId: string } | null> {
		const m = this.loginMethodsOf(agent.agent_id).find((x) => x.id === methodId);
		if (!m) return null;
		const line = `${m.command.map((a) => `'${a}'`).join(" ")}; echo; echo 'Listo. Si el login terminó bien, el agente se reactiva solo en unos segundos. Podés cerrar esta pestaña.'; exec bash -l`;
		const tab = await this.docker.createTab(agent.session_id, "Conectar cuenta", line);
		return { tabId: tab.tabId };
	}

	// ── Idle runners: the claim waits for work ─────────────────────────────
	// A claim that finds nothing waits here (≤ CLAIM_WAIT_MS) and claims once
	// more only if something that can make a message claimable BY IT happened
	// meanwhile; a wait that just ran out answers empty and the runner's next
	// claim is the check. Every write goes through this object, so its events are
	// complete (what each one can free: wakeForMessage). A missed wake costs at
	// most CLAIM_WAIT_MS, never a message.

	private readonly waiters = new Set<{
		agent: AgentRow;
		slot: number;
		since: number;
		wake: (woken: boolean) => void;
	}>();
	private waitingClosed = false;
	private wakes = 0;
	/** Messages running on this backend as its events tell (a cost hint, never the cap itself). */
	private readonly runningIds = new Set<number>();

	/**
	 * The turn of each slot that waits (`agentId:slot`): taken when it first waits,
	 * kept through lost claims and through the runner's next request, given up
	 * when it claims. Waiting claims are woken in this order, so a place freed
	 * under the backend's cap goes to the slot that has waited longest and may
	 * use it: no slot is served twice before one that waits with work is.
	 */
	private readonly turns = new Map<string, number>();
	private turnSeq = 0;

	/** Taken before a claim and given to waitForWork: what happens in between ends the wait at once. */
	wakeMark(): number {
		return this.wakes;
	}

	/** True: something happened since `mark`, claim again. False: the time ran out (or the runner left, or shutdown). */
	waitForWork(
		agent: AgentRow,
		slot: number,
		mark: number,
		ms: number,
		signal?: AbortSignal,
	): Promise<boolean> {
		if (this.waitingClosed || signal?.aborted) return Promise.resolve(false);
		if (mark !== this.wakes) return Promise.resolve(true);
		return new Promise((resolve) => {
			const onAbort = () => w.wake(false);
			const turn = `${agent.agent_id}:${slot}`;
			const since = this.turns.get(turn) ?? ++this.turnSeq;
			this.turns.set(turn, since);
			const w = {
				agent,
				slot,
				since,
				wake: (woken: boolean) => {
					clearTimeout(timer);
					this.waiters.delete(w);
					signal?.removeEventListener("abort", onAbort);
					resolve(woken);
				},
			};
			const timer = setTimeout(() => w.wake(false), ms);
			signal?.addEventListener("abort", onAbort, { once: true });
			this.waiters.add(w);
		});
	}

	private wakeWhere(match: (agent: AgentRow, slot: number) => boolean): void {
		this.wakes++;
		for (const w of [...this.waiters].sort((x, y) => x.since - y.since))
			if (match(w.agent, w.slot)) w.wake(true);
	}

	private readonly worksClosed = new Map<string, number>();

	/**
	 * A work of the agent was closed (#507): its waiting claims answer now — the
	 * slot that holds the work's session reads `open` after the wait and is told
	 * to release it — instead of when the wait runs out (≤ CLAIM_WAIT_MS).
	 */
	workClosed(agentId: string): void {
		this.worksClosed.set(agentId, (this.worksClosed.get(agentId) ?? 0) + 1);
		this.wakeWhere((a) => a.agent_id === agentId);
	}

	/** How many of the agent's works this backend saw closed: a change ends a waiting claim. */
	closedWorks(agentId: string): number {
		return this.worksClosed.get(agentId) ?? 0;
	}

	/** Every waiting claim claims again (a claim pause lifted, #513). */
	wakeAll(): void {
		this.wakeWhere(() => true);
	}

	/** The agent's own row changed (model, effort, slots): its waiting claims answer with it. */
	private wakeAgent(row: AgentRow): void {
		this.wakeWhere((a) => a.agent_id === row.agent_id);
	}

	/**
	 * Who a message row just written can let claim something: the recipient's
	 * waiting slots (queued: any may take it; started: its slot left the session
	 * it held; stopped: the slot, the key and the agent's cap are free) — and
	 * every agent's, when a run that stopped freed the backend's cap. Over-waking
	 * costs one SELECT; not waking, a message that waits.
	 */
	private wakeForMessage(m: MessageRow): void {
		const full = this.runningIds.size >= this.config.maxRunning;
		if (m.state === "running") this.runningIds.add(m.id);
		const freed = m.state !== "running" && this.runningIds.delete(m.id) && full;
		this.wakeWhere((a) => freed || (a.owner_user_id === m.owner_user_id && a.name === m.to_id));
		if (m.state === "pending") this.probeAffine(m.owner_user_id, m.to_id);
	}

	/** By `agentId:slot`, the claims being answered now (from the request to its response's end). */
	private readonly claiming = new Map<string, number>();

	/** A claim of that slot came in; the returned function says its response ended (call it once). */
	claimInFlight(agent: AgentRow, slot: number): () => void {
		const k = `${agent.agent_id}:${slot}`;
		this.claiming.set(k, (this.claiming.get(k) ?? 0) + 1);
		let done = false;
		return () => {
			if (done) return;
			done = true;
			const n = (this.claiming.get(k) ?? 1) - 1;
			if (n > 0) this.claiming.set(k, n);
			else this.claiming.delete(k);
		};
	}

	private readonly affineProbedAt = new Map<string, number>();

	/**
	 * #375: a key goes to the slot that last ran it (affinity), whether or not
	 * that slot's runner is alive. Dead, the key waited for the watchdog's tick
	 * (~30 s) with another slot free. So a message queued for a key pinned to a
	 * slot k that runs nothing and has no claim in flight asks for the
	 * watchdog's own probe now, which relaunches k's loop only if it is proven
	 * dead — the affinity is untouched (never two adapters on one session). A
	 * live k that does not claim (a turn its adapter opened, the wait after "not
	 * authenticated") is alive to the probe and nothing is launched. At most one
	 * probe at a time per agent (checkRunner's single-flight) and one every
	 * PROBE_TIMEOUT_MS, so a long queue does not probe on every event.
	 */
	private probeAffine(ownerUserId: string, name: string): void {
		const agent = [...this.byId.values()].find(
			(a) => a.owner_user_id === ownerUserId && a.name === name,
		);
		if (!agent || this.checking.has(agent.agent_id)) return;
		if (Date.now() - (this.affineProbedAt.get(agent.agent_id) ?? 0) < PROBE_TIMEOUT_MS) return;
		void this.affineIdleSlots(agent)
			.then((slots) => {
				const silent = slots.filter((k) => !this.claiming.has(`${agent.agent_id}:${k}`));
				if (!silent.length || this.checking.has(agent.agent_id)) return;
				if (Date.now() - (this.affineProbedAt.get(agent.agent_id) ?? 0) < PROBE_TIMEOUT_MS) return;
				this.affineProbedAt.set(agent.agent_id, Date.now());
				logger.info(
					`[acp] @${agent.name}: a queued key waits for slot ${silent.join(", ")}, which runs nothing and does not claim; probing it now`,
				);
				return this.checkRunner(agent);
			})
			.catch((err) => logger.warn(`[acp] probe for @${agent.name}: ${(err as Error).message}`));
	}

	/**
	 * The slots a pending message's key is pinned to (the claim's affinity: the
	 * slot under the cap that started it last) that run nothing.
	 */
	async affineIdleSlots(agent: AgentRow): Promise<number[]> {
		const r = await dbQuery<{ slot: number }>(
			`WITH ${LAST_OF_SLOT},
			 aff AS (SELECT DISTINCT (SELECT l.slot FROM last l WHERE l.key = ${keySql("m")}
				ORDER BY l.started_at DESC, l.id DESC LIMIT 1) AS slot
				FROM agent_messages m WHERE m.owner_user_id = ?1 AND m.to_id = ?2 AND m.state = 'pending')
			 SELECT a.slot FROM aff a WHERE a.slot IS NOT NULL
				AND NOT EXISTS (SELECT 1 FROM agent_messages y INDEXED BY idx_agent_messages_running
					WHERE y.owner_user_id = ?1 AND y.to_id = ?2 AND y.state = 'running' AND y.slot = a.slot)
			 ORDER BY a.slot`,
			[agent.owner_user_id, agent.name],
		);
		return r.results.map((x) => Number(x.slot));
	}

	/**
	 * Shutdown, for good: every waiting claim answers now, nothing new waits and
	 * no claim takes a message (it would be left `running` with nobody on it).
	 */
	stopWaiting(): void {
		this.waitingClosed = true;
		for (const w of [...this.waiters]) w.wake(false);
	}

	get waitingStopped(): boolean {
		return this.waitingClosed;
	}

	get waitingClaims(): number {
		return this.waiters.size;
	}

	// ── Activity (memory only) ─────────────────────────────────────────────

	touch(agentId: string) {
		const a = this.activity.get(agentId) ?? { events: [], seenAt: 0 };
		a.seenAt = Date.now();
		this.activity.set(agentId, a);
		return a;
	}

	pushActivity(agent: AgentRow, events: Array<Record<string, unknown>>): void {
		const a = this.touch(agent.agent_id);
		const added: ActivityEvent[] = [];
		for (const e of events.slice(0, 100)) {
			const ev: ActivityEvent = {
				...e,
				seq: ++this.activitySeq,
				at: new Date().toISOString(),
				messageId: typeof e.messageId === "number" ? e.messageId : null,
				kind: String(e.kind ?? "event"),
			};
			a.events.push(ev);
			added.push(ev);
		}
		if (a.events.length > ACTIVITY_MAX) a.events.splice(0, a.events.length - ACTIVITY_MAX);
		if (added.length)
			this.publish(agent.owner_user_id, { type: "activity", agent: agent.name, events: added });
	}

	/** The retained activity of one agent after `after` (0 = all it keeps). */
	activitySince(agentId: string, after = 0): ActivityEvent[] {
		return (this.activity.get(agentId)?.events ?? []).filter((e) => e.seq > after);
	}

	/** Last reported login state of an agent's adapter (from its `auth` / turn events). */
	authRequired(agentId: string): boolean {
		const evs = this.activity.get(agentId)?.events ?? [];
		for (let i = evs.length - 1; i >= 0; i--) {
			const e = evs[i];
			if (e.kind === "auth") return e.state === "required";
			if (e.kind === "turn" && e.phase === "answered") return false;
		}
		return false;
	}

	get currentActivitySeq(): number {
		return this.activitySeq;
	}

	// ── Runner lifecycle ───────────────────────────────────────────────────

	hooks(): AgentLifecycleHooks {
		return {
			prepareSpawn: async (sessionId) => {
				const agent = await this.bySession(sessionId);
				return { binds: agent ? [`${this.config.runtimeDir}:${RUNTIME_MOUNT}:ro`] : [] };
			},
			onPurged: (sessionId) => this.onPurged(sessionId),
			onStarted: (sessionId, containerId) => {
				void this.ensureRunner(sessionId, containerId).catch((err) =>
					logger.warn(`[acp] runner launch for ${sessionId} failed: ${(err as Error).message}`),
				);
			},
		};
	}

	/**
	 * Launches the runner's slots in the container (all of 1..max_concurrency,
	 * or just `slots`). Idempotent per slot: `flock -n` on the slot's lock in the
	 * container's /tmp makes a second launch exit at once while one runs, and
	 * the lock dies with the container. Each slot's shell loop restarts a runner
	 * that exits (by design on an adapter crash) — the only supervision there is.
	 */
	async ensureRunner(sessionId: string, containerId: string, slots?: number[]): Promise<boolean> {
		// The creation bootstrap is still shaping the workspace and ~/.claude;
		// the session the runner creates would never see it (bootstrapHold.ts).
		// `onBootstrapped` launches it once the bootstrap is done.
		if (isBootstrapPending(sessionId)) {
			logger.info(`[acp] runner for ${sessionId} waits for the session's bootstrap`);
			return false;
		}
		const agent = await this.bySession(sessionId);
		if (!agent) return false;
		slots ??= await this.launchSlots(agent);
		const runtimeRoot = `${RUNTIME_MOUNT}/${agent.runtime}`;
		for (const slot of slots)
			await this.docker.execDetached(
				containerId,
				[
					"flock",
					"-n",
					runnerLock(slot),
					"sh",
					"-c",
					`while true; do ${runnerCmd(slot)} >> ${runnerLog(slot)} 2>&1; sleep 3; done`,
					`st-acp-runner-loop${sfx(slot)}`,
				],
				{
					ST_URL: this.config.backendUrl,
					ST_TOKEN: this.tokenFor(agent.agent_id),
					ST_AGENT: agent.name,
					ACP_AGENT_CMD: `${runtimeRoot}/agent`,
					AGENT_CWD: "/home/developer/workspace",
					RUNNER_STATE: "/home/developer/workspace/.st/acp",
					ANTHROPIC_MODEL: agent.model ?? this.config.defaultModel,
					DISABLE_AUTOUPDATER: "1",
					PATH: `${RUNTIME_MOUNT}/st/bin:/home/developer/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
				},
			);
		logger.info(
			`[acp] runner ensured for @${agent.name} (${sessionId}) on ${agent.runtime}, slots ${slots.join(",")}`,
		);
		return true;
	}

	/**
	 * The slots whose runner must be up: 1..max_concurrency, plus any slot past
	 * it that still has a message `running` (E5 #201). A cap lowered while a
	 * slot ran leaves that message to that slot alone — only its runner judges
	 * it (`/runner/running?slot=`), and the claim never gives it to another.
	 * Without its runner (a container restart, a host reboot) it stayed
	 * `running` for ever: its conversation or work blocked by the exclusion and
	 * one place of the cap taken. Launched, the runner recovers it as after any
	 * restart (`uncertain` + report), then claims nothing more (`X-ST-Release: *`)
	 * — and is not launched again once nothing of its slot runs.
	 */
	private async launchSlots(agent: AgentRow): Promise<number[]> {
		const slots = slotsOf(agent);
		const r = await dbQuery<{ slot: number | null }>(
			`SELECT DISTINCT slot FROM agent_messages INDEXED BY idx_agent_messages_running
			 WHERE state = 'running' AND owner_user_id = ? AND to_id = ? AND slot > ?`,
			[agent.owner_user_id, agent.name, slots.length],
		);
		for (const { slot } of r.results)
			if (
				Number.isInteger(slot) &&
				(slot as number) > slots.length &&
				(slot as number) <= MAX_SLOTS
			)
				slots.push(slot as number);
		return slots.sort((a, b) => a - b);
	}

	// ── Watchdog ────────────────────────────────────────────────────────────
	// Autonomous: every ACP_WATCHDOG_MS, for each known agent whose container is
	// RUNNING (one Docker inspect by name, and one indexed read of its running slots), the runner's restart loop is
	// checked for real — the process holding its launch lock exists or not
	// (pgrep, not the lock itself) — and only a loop proven dead is launched again. Silence is never a
	// death: a runner busy in a long turn says nothing for minutes. The probe
	// never takes the launch lock (it would make a concurrent launch's `flock
	// -n` give up); duplicates are impossible anyway because every launch runs
	// under that lock. A probe that cannot answer (exec error, timeout) does
	// nothing. A runner that is alive but stuck is not this watchdog's case.

	private watchdog: NodeJS.Timeout | null = null;
	private readonly checking = new Set<string>();
	private readonly orphanReported = new Set<string>();

	startWatchdog(intervalMs = this.config.watchdogMs): void {
		this.stopWatchdog();
		this.watchdog = setInterval(() => void this.watchdogTick(), intervalMs);
		this.watchdog.unref();
	}

	stopWatchdog(): void {
		if (this.watchdog) clearInterval(this.watchdog);
		this.watchdog = null;
	}

	async watchdogTick(): Promise<void> {
		await Promise.all([...this.byId.values()].map((a) => this.checkRunner(a)));
	}

	/** One slot's runner loop state in this container, from runnerProbe's exit code. */
	async probeRunner(
		sessionId: string,
		containerId: string,
		slot = 1,
	): Promise<"alive" | "dead" | "orphaned" | "unknown"> {
		try {
			const r = await this.docker.execCapture(sessionId, ["sh", "-c", runnerProbe(slot)], {
				containerId,
				maxBytes: 256,
				timeoutMs: PROBE_TIMEOUT_MS,
			});
			return r.exitCode === 0
				? "alive"
				: r.exitCode === 1
					? "dead"
					: r.exitCode === 3
						? "orphaned"
						: "unknown";
		} catch {
			return "unknown";
		}
	}

	async checkRunner(agent: AgentRow): Promise<void> {
		if (this.checking.has(agent.agent_id)) return; // single-flight per agent
		if (isBootstrapPending(agent.session_id)) return; // not dead: not started yet
		this.checking.add(agent.agent_id);
		try {
			const containerId = await this.docker.runningContainerId(
				`st-${agent.session_id.slice(0, 12)}`,
			);
			if (!containerId) return;
			// Each slot on its own: a busy slot is alive, only a dead one is launched.
			for (const slot of await this.launchSlots(agent)) {
				const key = `${agent.agent_id}:${slot}`;
				const state = await this.probeRunner(agent.session_id, containerId, slot);
				if (state === "orphaned" && !this.orphanReported.has(key)) {
					// warn once per episode: the slot still works, it just has no restart loop
					this.orphanReported.add(key);
					logger.warn(
						`[acp] @${agent.name} slot ${slot}: runner alive without its restart loop; not launching a second one (it is relaunched once it exits)`,
					);
				}
				if (state !== "orphaned") this.orphanReported.delete(key);
				if (state !== "dead") continue;
				logger.warn(
					`[acp] runner loop of @${agent.name} slot ${slot} is not running; launching it`,
				);
				await this.ensureRunner(agent.session_id, containerId, [slot]);
			}
		} catch (err) {
			logger.warn(`[acp] watchdog for @${agent.name}: ${(err as Error).message}`);
		} finally {
			this.checking.delete(agent.agent_id);
		}
	}

	/** The session's creation bootstrap succeeded: launch its runner if it is an agent's (through the watchdog's probe, so never a twin). */
	async onBootstrapped(sessionId: string): Promise<void> {
		const agent = await this.bySession(sessionId);
		if (agent) await this.checkRunner(agent);
	}

	/** Boot: running agent sessions get their runner back (a backend restart does not touch containers, but a host reboot does). */
	async ensureAllRunning(): Promise<void> {
		const r = await dbQuery<AgentRow>(
			"SELECT a.* FROM acp_agents a JOIN sessions s ON s.session_id = a.session_id WHERE s.status = 'running'",
		);
		for (const row of r.results) this.byId.set(row.agent_id, row);
		// What already runs counts towards the cap (wakeForMessage).
		const running = await dbQuery<{ id: number }>(
			"SELECT id FROM agent_messages WHERE state = 'running'",
		);
		for (const m of running.results) this.runningIds.add(m.id);
		// Through the same probe as the watchdog: a backend restart does not kill
		// runners, and one alive without its loop must not get a twin.
		await this.watchdogTick();
	}
}
