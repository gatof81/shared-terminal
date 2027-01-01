/**
 * backend/src/wire.ts — the ACP area's response shapes, the one copy (#1519).
 *
 * Pure types and NO imports, on purpose: the frontend (`api.ts`) and the e2e
 * mock (`e2e/mockBackend.ts`) read this file with `import type` by relative
 * path, so anything it imported would be pulled into their type-check, and a
 * value here would end up in the bundle. The backend's mappers hold to it with
 * `satisfies` (`agentView`, `waitView`, `projectView`, the automation page,
 * `conversationView`): a field renamed, dropped or added on either side is a
 * `tsc` error, not a UI that silently loses it.
 *
 * Unions the backend derives from a runtime list (`STORED_WAIT_KINDS`,
 * `WAIT_OUTCOMES`, `HELD_REASONS`) are written out here: `satisfies` on the
 * mapper fails when the backend grows one this file does not know.
 *
 * A response's top-level fields are all here (`acp.sqlite.test.ts` also
 * compares the keys a route answers); a nested object declares what the UI
 * reads, and the backend may carry more in it (a `since`, an `at`).
 *
 * Only the ACP area's agents, waits, automation and topics, the ones that
 * drifted (shared:1915 §A). Extend it when a shape drifts, not before.
 */

// ── Agents (GET /agents, the feeds, the `agent` frame) ────────────────────

/** A message an agent runs or has queued, with its topic and work (v27). */
export interface AcpMessageRef {
	id: number;
	conversationId: string | null;
	/** The work it runs in; null = the agent's main checkout. */
	work: string | null;
}

/** Why a queued message waits (docs/ACP_AGENTS.md §4b), derived by the backend (`acp/waitReason.ts`). */
export type AcpWaitReason =
	| "claims-paused"
	| "runner-down"
	| "login-needed"
	| "waiting-owner"
	| "session-busy"
	| "checkout-busy"
	| "agent-full"
	| "global-full"
	| "slot-held"
	| "starting";

/** What it waits for, as far as it is known. */
export interface AcpWaitBy {
	messageId?: number;
	questionId?: number;
	conversationId?: string | null;
	work?: string | null;
}

export interface AcpWait {
	reason: AcpWaitReason;
	by?: AcpWaitBy;
}

export type AgentProfile = "developer" | "manager";

/** An agent as every read of it answers (`agentView`, routes/acp.ts). */
export interface AcpAgentInfo {
	/** Its tasks actionable now, WITHOUT the project's continuity mode (#520); only on `GET /agents`. */
	readyTasks?: number;
	/** A deploy's claim pause, server-wide: when it ends by itself (#526 §6.1); only on `GET /agents`. */
	claimPause?: { until: string } | null;
	name: string;
	sessionId: string;
	runtime: string;
	model: string | null;
	/** What the agent's adapter reported after its runner last switched model (null: not reported yet). */
	modelApplied: {
		requested: string;
		current: string | null;
		error: string | null;
	} | null;
	/** Stored reasoning effort (null: "default", the CLI decides). */
	effort: string | null;
	/**
	 * What the adapter reported after the runner last applied the effort:
	 * `levels` are the ones it offers for `model` (the only source of levels).
	 */
	effortApplied: {
		model: string | null;
		requested: string;
		current: string | null;
		levels: string[];
		error: string | null;
	} | null;
	projectId: string | null;
	/** Etapa 8B: `manager` for the person's Manager, whose projectId is the personal space. */
	profile: AgentProfile;
	runnerSeenAt: string | null;
	/** Messages being worked on, oldest first (an agent with slots runs several at once). */
	running: number[];
	pending: number;
	authRequired: boolean;
	/** An open question of this agent waits for the person. */
	waitingInput: boolean;
	/** What it runs, in which topic (one per slot). */
	runningIn: AcpMessageRef[];
	/** Its queue, in the order it takes it. */
	queue: Array<AcpMessageRef & { wait: AcpWait }>;
	/** v27: its requests to other agents not answered yet. */
	waitingFor: Array<AcpMessageRef & { agent: string }>;
	/**
	 * A slot kept in a topic (or a work) by a process the agent left running
	 * there (#761): it cannot take another topic until that process ends.
	 */
	heldBy: Array<{ conversationId: string | null; work: string | null; since: string }>;
	/** Messages it takes at once (1–4). */
	maxConcurrency: number;
	/** v31: its conversations run at once, sharing the main checkout. */
	parallelConversations: boolean;
	/**
	 * v64 (#1705): its sessions load the connectors of the Claude account. Off by
	 * default; always off for a Manager.
	 */
	accountConnectors: boolean;
	/** Its open questions to the person, oldest first. */
	questions: { id: number; messageId: number | null; conversationId: string | null }[];
	/**
	 * Stage 5B: what it waits for on GitHub (open waits; an agent sees only its
	 * project's). Only `GET /agents` fills it: a feed answers it empty.
	 */
	externalWaits: ExternalWait[];
	/** Login methods its adapter advertises (terminal-auth), for "Conectar cuenta". */
	loginMethods: Array<{ id: string; name: string; description: string }>;
	/** The main checkout's last sync check, as its runner reported it (#1706; memory only). */
	checkout: {
		state: "current" | "updated" | "behind" | "fetch-error" | "unknown" | "not-repo";
		reason: string | null;
		head: string | null;
		target: string | null;
		default: string | null;
		behind: number | null;
		/** One line: what git said, then what is inferred. */
		summary: string;
		checkedAt: string;
		fetchedAt: string | null;
	} | null;
	/** The shared skills its runner installed at its last start (memory only). */
	skills: { hash: string | null; names: string[]; error: string | null } | null;
}

// ── External waits (Stage 5B, docs/ACP_AGENTS.md §4h) ─────────────────────

/**
 * `task-deps` (5C), `continuation` (6B), `digest` and `at` (8D) are written by
 * the backend, never declared by an agent.
 */
export type ExternalWaitKind =
	| "pr-checks"
	| "pr-merged"
	| "run"
	| "deploy"
	| "task-deps"
	| "continuation"
	/** #522: an operator's `OPS-RESULT <marca>` line in a comment of an issue. */
	| "comment"
	| "digest"
	| "at"
	/** 8C.1: the joint wait of a person's request, the Manager's (acp/encargoWaits.ts). */
	| "encargos";

/** `partial`: an operator's `OPS-RESULT … PARTIAL` (comment waits, #522). */
export type WaitOutcome =
	| "success"
	| "failure"
	| "closed"
	| "timeout"
	| "not-found"
	| "not-started"
	| "partial";

/** Why a result was held (5C): final, it goes to Pendientes. */
export type WaitHeldReason =
	| "no-recipient"
	| "task-budget"
	| "goal-budget"
	| "chain-budget"
	| "loop"
	/** A continuation past the agent's cap of the last 24 h (#521). */
	| "agent-daily-cap";

export type WaitHeldDetail =
	| "work-inactive"
	| "agent-left"
	| "task-done"
	| "session-ended"
	| "no-assignee"
	| "topic-archived";

/** A wait as every read and the `{type: "wait"}` frame carry it (`waitView`). */
export interface ExternalWait {
	id: number;
	projectId: string;
	/** null only on a held task-deps wait whose task has no agent assignee. */
	agent: string | null;
	context: string | null;
	conversationId: string | null;
	taskId: number | null;
	messageId: number | null;
	kind: ExternalWaitKind;
	ref: string;
	state: "open" | "met" | "expired" | "cancelled";
	reason: string | null;
	declaredSha: string | null;
	headSha: string | null;
	observed: unknown;
	checkedAt: string | null;
	readError: string | null;
	outcome: WaitOutcome | null;
	outcomeSha: string | null;
	outcomeAt: string | null;
	failed: number | null;
	total: number | null;
	/** «checks» (#399): passed apart from skipped and neutral; null on a result without the counts. */
	passed: number | null;
	skipped: number | null;
	neutral: number | null;
	result: unknown;
	/** null on a closed one: still to deliver (5C); `stopped`: closed while the server was stopped. */
	delivery: "suppressed" | "stopped" | "held" | "delivered" | null;
	deliveryNote: string | null;
	heldReason: WaitHeldReason | null;
	heldDetail: WaitHeldDetail | null;
	/** The message that delivered it (5C), for «Ver en el tema ›». */
	deliveredMessageId: number | null;
	reviewedAt: string | null;
	/** Only on an `at` wait (8D): the person's text. */
	label?: string | null;
	createdAt: string;
	expiresAt: string;
	closedAt: string | null;
}

// ── Automation (GET/PATCH /projects/:pid/automation, its frames) ──────────

export type AutomationMode = "off" | "observe" | "active";
export type DeploySource = "server" | "github";

/** A project's automation: what the `automation` frame and the page both carry. */
export interface ProjectAutomation {
	projectId: string;
	automation: AutomationMode;
	repo: string | null;
	/** How `st wait deploy` is verified (#338): not configured, this backend, or a GitHub environment. */
	deploy: { source: DeploySource | null; env: string | null };
	read: {
		state: "ok" | "unreadable" | "retrying" | null;
		reason: "no-repo" | "no-token" | "rejected" | "quota" | "network" | null;
		since: string | null;
		lastReadAt: string | null;
	};
}

/**
 * As `projectView` answers it and the `{type: "automation"}` frame carries it:
 * `continuation` is the bare mode; only the page's (`AutomationPage`) is the
 * block with the cap.
 */
export interface ProjectAutomationView extends ProjectAutomation {
	continuation: AutomationMode;
}

/** The server-wide stop (5C, admin): nothing is delivered while it is on. */
export interface AutomationStop {
	stop: { stopped: boolean; since: string | null; by: string | null };
	activeProjects: number;
}

/** What a project's token can read (#335): one row per capability, in Ajustes' order. */
export type AccessKey =
	| "repo"
	| "pulls"
	| "actions"
	| "checks"
	| "statuses"
	| "protection"
	| "deployments";

export interface AccessItem {
	key: AccessKey;
	state:
		| "available"
		| "via-actions"
		| "missing-permission"
		| "token-incompatible"
		| "not-configured"
		| "temporary-error"
		| "unavailable"
		| "untested";
	permission?: string;
	env?: string;
}

export interface ProjectAccess {
	projectId: string;
	testedAt: string | null;
	items: AccessItem[];
	failedAt: string | null;
	testing: boolean;
}

/**
 * Continuity in a project (#520, ux-detalle §4.4): the chosen mode, the one
 * that holds (the lowest of it, the automation and the stop) and why, the cap
 * and what each agent used — in the last `windowHours` (24, moving: never the
 * calendar day).
 */
export interface ContinuationInfo {
	mode: AutomationMode;
	effective: AutomationMode;
	limitedBy: "automation-off" | "automation-observe" | "stopped" | null;
	dailyCap: number;
	windowHours: number;
	today: Array<{ agent: string; used: number }>;
}

/** The automation page (GET, and what a PATCH answers). */
export interface AutomationPage extends ProjectAutomation, AutomationStop {
	continuation: ContinuationInfo;
	/** The access diagnosis (#335). */
	access: ProjectAccess;
	/** Open waits, newest first. */
	open: ExternalWait[];
	/** Closed without delivery in the last 30 days, newest first. */
	log: ExternalWait[];
	nextBefore: number | null;
}

// ── Topics (docs/ACP_AGENTS.md §4b) ───────────────────────────────────────

/** Who the person's last post in the topic went to. */
export type AcpRecipients = { agents: string[] } | { team: true };

/** A topic of a project, as the API and /ws/acp show it (`conversationView`). */
export interface AcpConversation {
	id: string;
	projectId: string;
	title: string;
	createdAt: string;
	lastActivityAt: string;
	archivedAt: string | null;
	readAt: string | null;
	/** Silenced (v33): its results leave Pendientes' Actividad; questions and interruptions do not. */
	mutedAt: string | null;
	/** Pinned (#147, v40): first in the rail, in this order; archiving clears it. */
	pinnedAt: string | null;
	/** A Manager's request opened it (8C): the person's message it came from; null = any other topic. */
	originRootId: number | null;
	recipients: AcpRecipients | null;
	/** Only on the reads that count them (the rail's list). */
	unread?: number;
	needsAction?: boolean;
}
