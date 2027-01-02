/**
 * routes/acp.ts — ACP agents API, mounted at
 * /api/acp. Two callers, one API:
 *
 * - the person (cookie, `requireAuth`): lists their agents, reads a feed,
 *   sends messages, requeues an `uncertain` one;
 * - an agent's runner and the `st` CLI inside its container
 *   (`Authorization: Bearer acp1.…`): claims, results, activity, and the same
 *   `POST /messages` the person uses — the sender is always the credential,
 *   never the body.
 *
 * The body parser is this router's own: a message is limited by
 * ACP_MESSAGE_MAX_BYTES (provider-neutral, larger content goes as an
 * attachment), not by the global 100 KB JSON default.
 */

import { randomBytes } from "node:crypto";
import { promises as fs, constants as fsConstants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import express, { type NextFunction, type Request, type Response, Router } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import type { AgentDisk } from "../acp/agentDisk.js";
import { memoryEntries, readAgentMemory, readStateFile } from "../acp/agentMemory.js";
import { type AgentSkills, cleanSkillSource } from "../acp/agentSkills.js";
import {
	type AcpAgents,
	AGENT_NAME_RE,
	type AgentLoad,
	type AgentRow,
	agentSince,
	BudgetError,
	ClientIdConflictError,
	CONTEXT_RE,
	ConversationArchivedError,
	ENCARGO_TYPES,
	type EncargoType,
	effortOf,
	encargoNoImplementation,
	MAX_SLOTS,
	type ManagerMode,
	type MessageRow,
	ofAgentLife,
	sessionKey,
	TaskRunningElsewhereError,
	WorkNotActiveError,
} from "../acp/agents.js";
import { ManagerChanges } from "../acp/changes.js";
import { claimPause } from "../acp/claimPause.js";
import { CONTEXT_REASONS, type ContextReason, renderContextBlock } from "../acp/contextBlock.js";
import { readyCounts, scopedTask } from "../acp/continuation.js";
import {
	AcpConversations,
	BATCH_MAX,
	type ConversationRow,
	conversationView,
	type Recipients,
} from "../acp/conversations.js";
import { Digests } from "../acp/digest.js";
import {
	EncargoWaits,
	encargoWaitView,
	JOINT_DEFAULT_MIN,
	JOINT_MAX,
	JOINT_MIN,
} from "../acp/encargoWaits.js";
import { ExternalWaits, WaitError } from "../acp/externalWaits.js";
import { AcpKnowledge, knowledgeListView } from "../acp/knowledge.js";
import { deleteManagerMemory, type MemoryDisk } from "../acp/managerMemory.js";
import { profileConflict, profilePatchOf } from "../acp/managerProfile.js";
import { purgeEntries } from "../acp/managerPurge.js";
import { type ManagerMemoryFiles, resetManager } from "../acp/managerReset.js";
import { confirmDraft, managerSend, managerShapeRefusal } from "../acp/managerSend.js";
import { MAX_MESSAGE_TEMPLATES, MessageTemplates } from "../acp/messageTemplates.js";
import { AcpMetrics, isWindow, TZ_MAX, TZ_MIN } from "../acp/metrics.js";
import {
	cleanSecretName,
	ProjectSecrets,
	RESERVED_SECRETS,
	redactDeep,
	redactorFor,
} from "../acp/projectSecrets.js";
import { AcpRefusal } from "../acp/refusal.js";
import { type ReminderRow, Reminders, reminderView } from "../acp/reminders.js";
import {
	AcpSearch,
	GROUPS,
	type Group,
	MORE_PAGE_MAX,
	QUERY_MAX,
	QUERY_MIN,
} from "../acp/search.js";
import {
	LIBRARY_PAGE,
	type LibraryFilter,
	normaliseQuery,
	SHARED_BATCH_MAX,
	SHARED_KINDS,
	SHARED_UPLOAD_MAX_BYTES,
	type SharedKind,
	type SharedRow,
	type SharedStore,
	type SharePut,
	sharedTypeOf,
	sharedView,
} from "../acp/shared.js";
import { AcpTasks, type TaskActor, taskView } from "../acp/tasks.js";
import { closingWaits, waitView } from "../acp/waitRow.js";
import { type AcpWorks, workDir, workView } from "../acp/works.js";
import { type AuthedRequest, requireAuth } from "../auth.js";
import type { BrowserManager } from "../browser/manager.js";
import { registerBrowserRoutes } from "../browser/routes.js";
import { intFromEnv } from "../envInt.js";
import { logger } from "../logger.js";
import { projectReferenceBranch } from "../projects/directory.js";
import type { AcpAgentInfo, ExternalWait } from "../wire.js";
import { WRITE_MAX_BYTES } from "../workspaceWrite.js";

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** The claim a runner's result or release names: the `attempts` that claim returned (#344). */
const isAttempt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
/** How long an idle runner's claim waits for work (below the runner's 30 s API timeout). */
const CLAIM_WAIT_MS = 20_000;
/**
 * What a claim and its answer mean, as acp-runtime/runner.mjs sends it
 * (`CONTRACT`): raise both when a runner of before would misread an answer.
 * 3 (8B): the answer carries the profile to apply (X-ST-Profile) and the
 * context epoch; a runner of before would run a Manager's message with the
 * developer's tools, so it gets nothing (ajustes §2).
 * 4 (8B.1-a): a Manager's message carries the person's profile
 * (`managerProfile`), read on every claim. A runner of 3 would run the
 * Manager without the person's name, time zone and preferences, so it gets
 * nothing either; and a backend rolled back to 3 leaves a runner of 4 idle the
 * same way — the 8B deploy and rollback procedure, unchanged.
 */
const RUNNER_CONTRACT = 4;
/**
 * X-ST-Connectors (#1705): "1" lets the session load the Claude account's
 * connectors; anything else (and a runner that reads no header) keeps them off.
 * A Manager's is "0" whatever its row says: the runner forces it off too.
 */
const connectorsOf = (a: AgentRow): string =>
	a.account_connectors === 1 && a.profile !== "manager" ? "1" : "0";
/** `st share` per agent (or person) and minute (ACP_SHARE_PER_MINUTE). */
const SHARE_PER_MINUTE = 30;
/** Shared-file reads per caller and minute: a topic with many images, three at a time. */
const SHARED_READS_PER_MINUTE = 300;
/** Searches per person and minute (#147). */
const SEARCHES_PER_MINUTE = 120;
// A metrics read may aggregate up to ROW_CAP rows; a screen loads it once per window change.
const METRICS_PER_MINUTE = 30;
/** «Liberar espacio» (preview and write) per person and minute: each walks files on disk. */
const COLLECTS_PER_MINUTE = 20;

/**
 * The library's filters from the query string, or null when one is not
 * valid. Absent and empty mean "not filtered".
 */
function libraryFilterOf(q: Record<string, unknown>): LibraryFilter | null {
	const f: LibraryFilter = {};
	const str = (k: string): string | undefined | null => {
		const v = q[k];
		if (v === undefined || v === "") return undefined;
		return typeof v === "string" ? v : null;
	};
	const text = str("q");
	if (text === null || (text && text.length > 200)) return null;
	if (text) {
		const n = normaliseQuery(text);
		if (n.replace(/_/g, "")) f.q = n;
	}
	const type = str("type");
	if (type === null) return null;
	if (type !== undefined) {
		if (!(SHARED_KINDS as readonly string[]).includes(type)) return null;
		f.kind = type as SharedKind;
	}
	const author = str("author");
	if (author === null) return null;
	if (author !== undefined) {
		if (author !== "_me" && !AGENT_NAME_RE.test(author)) return null;
		f.author = author === "_me" ? null : author;
	}
	const topic = str("topic");
	if (topic === null || (topic && topic.length > 64)) return null;
	if (topic !== undefined) f.topic = topic === "_none" ? null : topic;
	const deleted = str("deleted");
	if (deleted === null || (deleted !== undefined && deleted !== "1")) return null;
	if (deleted === "1") f.deleted = true;
	return f;
}
// The instructions editor's JSON body: 1 MiB of UTF-8 may grow up to 6× as
// JSON escapes (\u0001), as Files' write (routes/files.ts).
const INSTRUCTIONS_BODY_LIMIT = 7 * WRITE_MAX_BYTES;
const INSTRUCTIONS_PATH_RE = /^\/agents\/[^/]+\/instructions\/?$/;
/** Reads and writes of an agent's instructions per minute and caller: each is a docker exec. */
const INSTRUCTIONS_PER_MINUTE = 30;
// A JSON string may carry a lone surrogate, which no UTF-8 encodes: refused
// rather than silently written as U+FFFD (as routes/files.ts).
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The Manager's ~/.claude/CLAUDE.md, in UTF-8 bytes (spec-8b1a §2). */
const MANAGER_INSTRUCTIONS_MAX = 4096;

/** Recipients of one post (`to` as a list). */
const MAX_RECIPIENTS = 16;

// An agent's credential names the ACP session it speaks from by its key
// (agents.ts `sessionKey`). The runner's own token is no caller: it reaches the
// runner routes and no other, and those read `acpRunner`.
type Caller = { kind: "owner"; userId: string } | { kind: "agent"; agent: AgentRow; key: string };

declare module "express-serve-static-core" {
	interface Locals {
		acpCaller?: Caller;
		acpRunner?: AgentRow;
	}
}

/** What the router serves from: production's index.ts builds every one (the tests, stubs). */
export interface AcpRouterDeps {
	acp: AcpAgents;
	works: AcpWorks;
	shared: SharedStore;
	disk: AgentDisk;
	skills: AgentSkills;
	browsers: BrowserManager;
}

export function buildAcpRouter({
	acp,
	works,
	shared,
	disk,
	skills,
	browsers,
}: AcpRouterDeps): Router {
	const router = Router();
	const conversations = new AcpConversations(acp);
	const tasks = new AcpTasks(acp, works);
	const knowledge = new AcpKnowledge(acp);
	const changes = new ManagerChanges(acp);
	const waits = new ExternalWaits(acp);
	const reminders = new Reminders(acp);
	const digests = new Digests(acp);
	const secrets = new ProjectSecrets();
	const templates = new MessageTemplates();
	const search = new AcpSearch(acp);
	const metrics = new AcpMetrics();
	// The instructions editor's body (≤ 1 MiB of UTF-8) is larger than a
	// message's: that PUT has its own parser, mounted on the route AFTER the
	// caller is identified, owner-checked and rate-limited (as Files' write,
	// routes/files.ts) — never before authentication, where anyone could make
	// the backend buffer and parse 7 MiB per request. The general one skips it.
	const generalJson = express.json({ limit: acp.config.maxMessageBytes + 64 * 1024 });
	router.use((req, res, next) =>
		req.method === "PUT" && INSTRUCTIONS_PATH_RE.test(req.path)
			? next()
			: generalJson(req, res, next),
	);

	// Bearer acp1.* ⇒ agent; anything else ⇒ the cookie session.
	const identify = async (req: Request, res: Response, next: NextFunction) => {
		const auth = req.headers.authorization ?? "";
		if (auth.startsWith("Bearer acp1.")) {
			// A failed read is not a refused credential: a 401 here is final for
			// its caller (`st`'s browser proxy stops for good), a 500 is retried.
			let v: Awaited<ReturnType<typeof acp.verifyToken>>;
			try {
				v = await acp.verifyToken(auth.slice(7));
			} catch (err) {
				logger.error(`[acp] agent credential check failed: ${(err as Error).message}`);
				return void res.status(500).json({ error: "Internal server error" });
			}
			if (!v) return void res.status(401).json({ error: "bad-agent-token" });
			const runner = req.path.startsWith("/runner/");
			if (runner !== (v.key === null))
				return void res
					.status(403)
					.json({ error: runner ? "runner-only" : "session-credential-required" });
			if (v.key === null) res.locals.acpRunner = v.agent;
			else res.locals.acpCaller = { kind: "agent", agent: v.agent, key: v.key };
			return next();
		}
		requireAuth(req, res, () => {
			res.locals.acpCaller = { kind: "owner", userId: (req as AuthedRequest).userId };
			next();
		});
	};
	router.use(identify);
	// The isolated browsers (#576 phase 1): its own module, after identify.
	registerBrowserRoutes(router, acp, works, browsers);

	const caller = (res: Response) => res.locals.acpCaller as Caller;
	const ownerOf = (c: Caller) => (c.kind === "owner" ? c.userId : c.agent.owner_user_id);
	const actorOf = (c: Caller): TaskActor =>
		c.kind === "owner" ? { kind: "owner" } : { kind: "agent", agent: c.agent, key: c.key };
	const runnerOnly = (res: Response): AgentRow | null => {
		const agent = res.locals.acpRunner ?? null;
		if (!agent) res.status(403).json({ error: "runner-only" });
		return agent;
	};
	// The runner's slot, from `?slot=` or the body's `slot` (1 when absent: a
	// one-slot agent's runner never sends it).
	const slotOf = (req: Request): number | null => {
		const raw = req.query.slot ?? (req.body as { slot?: unknown } | undefined)?.slot ?? 1;
		const n = Number(raw);
		return Number.isInteger(n) && n >= 1 && n <= MAX_SLOTS ? n : null;
	};
	// What the runner puts in the prompt's header: where the message was
	// posted and who else is there (names only).
	// It also carries the credential its ACP session gets (recomputed, never
	// stored): the runner cannot mint one — and, in a work, the work it is
	// (branch, directory, ports) for the prompt's header and the session's
	// environment. Its conversation (id and title). Its task (id and title).
	// `alsoRunning`: the agent's other messages running now, so a session knows
	// what its siblings run (inv-sesiones-slots §1.7); `sharedCheckout`: those in
	// the main checkout, for the header's warning.
	const withContext = async (agent: AgentRow, msg: MessageRow) => {
		const work = msg.context === null ? null : await works.get(agent.owner_user_id, msg.context);
		const conv = msg.conversation_id
			? await conversations.get(agent.owner_user_id, msg.conversation_id).catch(() => null)
			: null;
		const running = await acp.othersRunning(agent, msg);
		return {
			...msg,
			conversation: msg.conversation_id
				? { id: msg.conversation_id, title: conv?.title ?? null }
				: null,
			project: msg.project_id
				? await acp.projectContext(agent.owner_user_id, msg.project_id).catch(() => null)
				: null,
			// 8C §4.2: a Manager's request, for the header's mark. Not a notice:
			// nobody waits for its text.
			// 8C.1: its type (a runner of 8C reads any truthy value as 8C's line); `true` = a request of 8C.
			encargo:
				msg.kind === "request" && msg.reply_conversation_id !== null && !msg.notice
					? (msg.request_type ?? true)
					: false,
			sessionToken: acp.tokenFor(agent.agent_id, sessionKey(msg)),
			task: msg.task_id === null ? null : await acp.taskHeader(agent.owner_user_id, msg.task_id),
			alsoRunning: running.others,
			sharedCheckout: running.sharedCheckout,
			// The person's attachments (only the person's posts carry them: an agent
			// picks its own client ids): the runner downloads them before the prompt.
			attachments: (
				await shared.attachmentsOf(
					agent.owner_user_id,
					msg.from_id === "owner" ? msg.client_id : null,
				)
			).map((f) => ({
				id: f.id,
				name: f.name,
				mime: f.mime,
				size: f.size,
			})),
			work: work
				? { id: work.id, branch: work.branch, dir: workDir(work.id), portBase: work.port_base }
				: null,
		};
	};
	// A message as the runner gets it (claim and interruption report): its
	// context, the epoch and — contract 4, the Manager's only — the person's
	// profile in force, read now and never cached, so a change in Ajustes
	// reaches the very next message.
	//
	// The shared instructions of the agent's OWN project (#1709) — its row now,
	// never the message's scope: a message of another project, or one written
	// before the agent moved, does not bring that project's text. The runner
	// adds them to the protocol, whose hash covers them (ACP_AGENTS §4l).
	const runnerMessage = async (agent: AgentRow, now: AgentRow, msg: MessageRow) => ({
		...(await withContext(agent, msg)),
		contextEpoch: now.context_epoch,
		projectInstructions: await acp
			.projectInstructions(agent.owner_user_id, now.project_id)
			.then((p) => (p?.text ? { name: p.name, text: p.text } : null)),
		// The branch the main checkout follows (#1710, checkout.mjs): of the
		// agent's own project now, like the instructions; '' = the remote's default.
		referenceBranch: await projectReferenceBranch(agent.owner_user_id, now.project_id),
		...(now.profile === "manager"
			? {
					managerProfile: await acp.managerProfile(agent.owner_user_id),
					// 8D: reminders delivered in this topic since its previous turn there.
					managerReminders: await reminders.unseenIn(now, msg),
					// 8C §4.12: every request of this person's message to the projects, as it
					// stands now, so each reply says whether it is the last or one of several.
					managerEncargos: (
						await acp.managerRequestsOf(agent.owner_user_id, now.name, msg.root_id ?? msg.id)
					).map((m) => ({
						id: m.id,
						project: m.project_name,
						state: m.cancelled_at ? "cancelled" : m.state,
					})),
				}
			: {}),
	});
	const wrap =
		(fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) =>
			fn(req, res).catch((err) => {
				// The one mapper of a service's refusal to HTTP (acp/refusal.ts).
				if (err instanceof AcpRefusal && !res.headersSent)
					return void res.status(err.status).json({ error: err.code, ...err.detail });
				logger.error(`[acp] ${req.method} ${req.path}: ${(err as Error).message}`);
				if (!res.headersSent) res.status(500).json({ error: "internal" });
			});
	const ownerOnly = (res: Response): string | null => {
		const c = caller(res);
		if (c.kind !== "owner") {
			res.status(403).json({ error: "owner-only" });
			return null;
		}
		return c.userId;
	};

	/** The person's only, never cached. */
	const ownerRoute = (fn: (owner: string, req: Request, res: Response) => Promise<void>) =>
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			res.setHeader("Cache-Control", "no-store");
			await fn(owner, req, res);
		});
	/**
	 * The message an agent's session credential acts for; none ⇒ 409
	 * `execution-ended` (answered). The credential IS that execution, and a
	 * process that outlived its message (a server it left) acts for nobody (#295).
	 */
	const acting = async (res: Response, c: { agent: AgentRow; key: string }) => {
		const running = await acp.runningIn(c.agent, c.key);
		if (!running) res.status(409).json({ error: "execution-ended" });
		return running;
	};
	/**
	 * Both callers, never cached: an agent writes only while a message of its
	 * session runs — as `st send`, waits and secrets — and `fn` gets that
	 * message (null for the person, and for a read: reading is not acting).
	 */
	const actingRoute = (
		fn: (
			owner: string,
			actor: TaskActor,
			req: Request,
			res: Response,
			running: MessageRow | null,
		) => Promise<void>,
	) =>
		wrap(async (req, res) => {
			const c = caller(res);
			res.setHeader("Cache-Control", "no-store");
			let running: MessageRow | null = null;
			if (c.kind === "agent" && req.method !== "GET") {
				running = await acting(res, c);
				if (!running) return;
			}
			await fn(ownerOf(c), actorOf(c), req, res, running);
		});
	// Per caller, not per IP: agents all reach the backend from the sessions network.
	const perCaller = (limit: number, scope: string) =>
		rateLimit({
			windowMs: 60_000,
			limit,
			standardHeaders: "draft-7",
			legacyHeaders: false,
			keyGenerator: (_req, res) => {
				const c = res.locals.acpCaller as Caller | undefined;
				return !c ? "runner" : c.kind === "owner" ? `o:${c.userId}` : `a:${c.agent.agent_id}`;
			},
			message: { error: "rate-limited", scope },
		});

	// The agent's state in the words of the UI (PROPUESTA §4), never slots:
	// what it runs and where, its queue, what it waits for, its open question.
	/**
	 * The Manager's other door to a message (8B, L5): one of a TOPIC of a
	 * project on its list — archived topics too (archiving is not revoking).
	 * Never a direct message between other agents: those belong to no topic.
	 */
	const topicReadable = async (agent: AgentRow, msg: MessageRow) =>
		agent.profile === "manager" &&
		msg.conversation_id !== null &&
		msg.project_id !== null &&
		msg.project_id !== agent.project_id &&
		(await acp.readableProject(agent, msg.project_id)) !== null;
	/** A message an agent may read: to it or from it, during its life (#209). */
	const agentsMessage = (agent: AgentRow, msg: MessageRow) =>
		(msg.to_id === agent.name || msg.from_id === agent.name) && ofAgentLife(agent, msg);
	const agentView = (
		a: AgentRow,
		loads: Map<string, AgentLoad>,
		open: Map<string, ExternalWait[]> = new Map(),
		ready?: Map<string, number>,
		pause?: { until: string } | null,
	): AcpAgentInfo => ({
		// #520: its tasks that are actionable now, WITHOUT the project's continuity
		// mode (adenda 1) — «disponible · N tareas listas». Only `GET /agents` says it.
		...(ready ? { readyTasks: ready.get(a.name) ?? 0 } : {}),
		// #526 §6.1: the deploy's claim pause (server-wide), so Equipo can say
		// «hasta HH:MM». Only `until`: who ordered it is the admin's business.
		...(pause !== undefined ? { claimPause: pause } : {}),
		externalWaits: open.get(a.name) ?? [],
		waitingInput: Boolean(loads.get(a.name)?.questions.length),
		questions: loads.get(a.name)?.questions ?? [],
		runningIn: loads.get(a.name)?.runningIn ?? [],
		queue: loads.get(a.name)?.queue ?? [],
		waitingFor: loads.get(a.name)?.waitingFor ?? [],
		heldBy: acp.heldOf(a.agent_id),
		name: a.name,
		sessionId: a.session_id,
		runtime: a.runtime,
		model: a.model,
		modelApplied: acp.modelAppliedOf(a.agent_id),
		skills: acp.skillsAppliedOf(a.agent_id),
		effort: a.effort ?? null,
		effortApplied: acp.effortAppliedOf(a.agent_id),
		checkout: acp.checkoutOf(a.agent_id),
		maxConcurrency: a.max_concurrency,
		parallelConversations: a.parallel_conversations === 1,
		accountConnectors: a.account_connectors === 1,
		projectId: a.project_id ?? null,
		profile: a.profile,
		runnerSeenAt: acp.runnerSeenAt(a.agent_id),
		running: loads.get(a.name)?.running ?? [],
		pending: loads.get(a.name)?.pending ?? 0,
		authRequired: acp.authRequired(a.agent_id),
		loginMethods: acp
			.loginMethodsOf(a.agent_id)
			.map((m) => ({ id: m.id, name: m.name, description: m.description })),
	});
	/** The message's text; null = refused (answered). */
	const bodyOf = (req: Request, res: Response, allowEmpty = false): string | null => {
		const body =
			(req.body as { body?: unknown } | undefined)?.body ?? (allowEmpty ? "" : undefined);
		if (typeof body !== "string" || (body.trim() === "" && !allowEmpty)) {
			res.status(400).json({ error: "empty-body" });
			return null;
		}
		const bytes = Buffer.byteLength(body, "utf8");
		if (bytes > acp.config.maxMessageBytes) {
			res.status(413).json({ error: "too-large", maxBytes: acp.config.maxMessageBytes, bytes });
			return null;
		}
		return body;
	};
	const beforeOf = (req: Request) => {
		const n = Number(req.query.before);
		return Number.isInteger(n) && n > 0 ? n : null;
	};

	// ── Both callers ──────────────────────────────────────────────────────

	router.get(
		"/agents",
		wrap(async (_req, res) => {
			const c = caller(res);
			const owner = ownerOf(c);
			const [rows, loads, open] = await Promise.all([
				acp.list(owner),
				acp.loads(owner),
				// An agent sees only its own project's waits: PR numbers and check
				// names of another project's repo are not its business.
				waits.openByAgent(owner, c.kind === "agent" ? acp.current(c.agent).project_id : undefined),
			]);
			const ready = await readyCounts(
				owner,
				rows.map((a) => a.name),
				acp.config,
			);
			const p = claimPause();
			const pause = p && { until: p.until };
			if (c.kind === "owner")
				return void res.json(rows.map((a) => agentView(a, loads, open, ready, pause)));
			// An agent sees itself and its project's agents whole; of the rest only
			// who they are and where (what `st agents` prints), never their queue,
			// sessions or questions (#209). The Manager is nowhere (8B, E7c): its
			// space is no project an agent may name.
			const me = acp.current(c.agent);
			const project = me.project_id;
			// The Manager sees itself and the agents of its authorised projects, whole,
			// and nobody else — not even by name (ajustes §4.1, cambia SPEC L6). The
			// list is read now, as every authorised read (no cache: a removed project
			// is gone from the next call).
			if (me.profile === "manager") {
				const allowed = new Set((await acp.managerProjects(owner)).map((p) => p.projectId));
				return void res.json(
					rows
						.filter(
							(a) =>
								a.agent_id === me.agent_id || (a.project_id !== null && allowed.has(a.project_id)),
						)
						.map((a) => agentView(a, loads, open, ready, pause)),
				);
			}
			res.json(
				rows.map((a) =>
					a.agent_id === c.agent.agent_id || (project !== null && a.project_id === project)
						? agentView(a, loads, open, ready, pause)
						: { name: a.name, projectId: a.profile === "manager" ? null : (a.project_id ?? null) },
				),
			);
		}),
	);

	// GET /changes?project=&since=last|<ISO>&until=<ISO> — «qué cambió» (8B,
	// ajustes §9.5); without `project`, the overview. Only the Manager's
	// credential: it reads projects on its list, nobody else's.
	router.get(
		"/changes",
		wrap(async (req, res) => {
			const c = caller(res);
			if (c.kind !== "agent" || acp.current(c.agent).profile !== "manager")
				return void res.status(403).json({ error: "manager-only" });
			res.setHeader("Cache-Control", "no-store");
			res.json(await changes.read(acp.current(c.agent), c.key, req.query));
		}),
	);

	// POST /messages {to, body, conversationId?, team?, projectId?, clientId?, work?}
	// — persisted (database INSERT) before the 201. The sender is the credential.
	//
	// The person posts in a CONVERSATION (`conversationId`, v27): the project is
	// the conversation's, every recipient must take part in it, `to` may name
	// several agents and `team: true` sends to all of the project's agents
	// (resolved now: one row per agent under one `clientId`, each marked `team`).
	// Without a conversation: `projectId` posts in the old Project Chat and
	// nothing a direct message — the paths the current UI uses until it moves
	// to conversations; they leave `conversation_id` NULL (the Archive).
	//
	// An agent chooses nothing: its message takes the scope AND conversation of
	// the message it is working on. From a topic the recipient must be of that
	// project (409 recipient-other-project otherwise); from a run with no
	// conversation it is scoped when the recipient takes part in that project
	// and direct otherwise — so an exchange started in a topic stays there and
	// a private one stays private.
	router.post(
		"/messages",
		wrap(async (req, res) => {
			const c = caller(res);
			const {
				to,
				projectId,
				clientId,
				work,
				conversationId,
				team,
				task,
				attachments,
				notice,
				context: freeContext,
			} = (req.body ?? {}) as Record<string, unknown>;
			// The free `context` is gone (v26): a caller still sending it meant an
			// isolated directory, and ignoring it would run the message in the
			// agent's main checkout.
			if (freeContext !== undefined && freeContext !== null)
				return void res.status(400).json({
					error: "context-removed",
					message:
						"el campo context ya no existe: usá work (un trabajo creado con POST /api/acp/works)",
				});
			const owner = ownerOf(c);
			// 8C: the Manager asks a project for work by its own path (acp/managerSend.ts);
			// its answer to the person is still the turn's result. `again` is read
			// only there: for any other sender `--again` is just a new key.
			if (c.kind === "agent" && acp.current(c.agent).profile === "manager") {
				const raw = (req.body ?? {}) as Record<string, unknown>;
				const shape = managerShapeRefusal(raw);
				if (shape) return void res.status(shape.status).json(shape.body);
				const text = bodyOf(req, res, false);
				if (text === null) return;
				if (
					clientId !== undefined &&
					(typeof clientId !== "string" || !CLIENT_ID_RE.test(clientId))
				)
					return void res.status(400).json({ error: "bad-client-id" });
				if (notice !== undefined && notice !== null && typeof notice !== "boolean")
					return void res.status(400).json({ error: "bad-notice" });
				// 8C.1: what it asks (a consulta by default), and R's joint wait. A
				// notice has no answer: neither a type nor a wait.
				const type = raw.type ?? null;
				if (
					(type !== null && !(ENCARGO_TYPES as readonly unknown[]).includes(type)) ||
					(notice === true && type !== null)
				)
					return void res
						.status(400)
						.json({ error: "bad-type", allowed: ENCARGO_TYPES, notice: notice === true });
				if (
					(raw.joint !== undefined && typeof raw.joint !== "boolean") ||
					(notice === true && raw.joint === true)
				)
					return void res.status(400).json({ error: "bad-joint" });
				const within = raw.within ?? null;
				// Its own error: bad-within with the range read as a range problem to
				// the Manager, which then retried a value that was already valid.
				if (within !== null && raw.joint !== true)
					return void res.status(400).json({ error: "within-needs-joint" });
				if (
					within !== null &&
					(typeof within !== "number" ||
						!Number.isInteger(within) ||
						within < JOINT_MIN ||
						within > JOINT_MAX)
				)
					return void res
						.status(400)
						.json({ error: "bad-within", min: JOINT_MIN, max: JOINT_MAX, unit: "minutes" });
				const r = await managerSend({ acp, conversations }, acp.current(c.agent), c.key, {
					to,
					project: raw.project,
					body: text,
					notice: notice === true,
					again: raw.again === true,
					clientId: typeof clientId === "string" ? clientId : null,
					type: notice === true ? null : ((type as EncargoType | null) ?? "consulta"),
					jointMinutes:
						raw.joint === true ? ((within as number | null) ?? JOINT_DEFAULT_MIN) : null,
				});
				return void res.status(r.status).json(r.body);
			}
			// Attachments (#894): the person's own uploads; a message that carries
			// some may have no text. An agent shares with `st share` and a reference.
			const hasAttachments = attachments !== undefined && attachments !== null;
			if (hasAttachments && c.kind !== "owner")
				return void res.status(400).json({ error: "attachments-owner-only" });
			// Attachments hang on the post's id, written before its messages.
			if (hasAttachments && typeof clientId !== "string")
				return void res.status(400).json({ error: "client-id-required" });
			const body = bodyOf(req, res, Array.isArray(attachments) && attachments.length > 0);
			if (body === null) return;
			if (clientId !== undefined && (typeof clientId !== "string" || !CLIENT_ID_RE.test(clientId)))
				return void res.status(400).json({ error: "bad-client-id" });
			const isTeam = team === true;
			if (team !== undefined && team !== null && typeof team !== "boolean")
				return void res.status(400).json({ error: "bad-team" });
			// A notice (v44, `st send --notice`): an agent's request that needs no
			// answer. The person's messages have no reply to drop.
			if (notice !== undefined && notice !== null && typeof notice !== "boolean")
				return void res.status(400).json({ error: "bad-notice" });
			if (notice === true && c.kind !== "agent")
				return void res.status(400).json({ error: "notice-agent-only" });
			const hasConv = conversationId !== undefined && conversationId !== null;
			const many = Array.isArray(to) || isTeam;
			if (c.kind === "agent" && (hasConv || many))
				return void res.status(400).json({
					error: "conversation-inherited",
					message:
						"un agente escribe a un destinatario; la conversación es la del mensaje que está ejecutando",
				});
			if (many && !hasConv) return void res.status(400).json({ error: "conversation-required" });
			if (isTeam && to !== undefined && to !== null)
				return void res.status(400).json({ error: "team-and-to" });
			// Several rows under one id: a retry must find them, never add copies.
			if (many && typeof clientId !== "string")
				return void res.status(400).json({ error: "client-id-required" });

			let conv: ConversationRow | null = null;
			if (hasConv) {
				conv =
					typeof conversationId === "string"
						? await conversations.get(owner, conversationId)
						: null;
				if (!conv) return void res.status(404).json({ error: "conversation-not-found" });
				if (conv.archived_at) return void res.status(409).json({ error: "conversation-archived" });
				if (projectId !== undefined && projectId !== null && projectId !== conv.project_id)
					return void res.status(400).json({ error: "project-mismatch" });
			}

			// The recipients, all resolved before anything is written.
			const all = await acp.list(owner);
			let targets: AgentRow[];
			if (isTeam) {
				targets = all.filter((a) => a.project_id === conv?.project_id);
				if (!targets.length) return void res.status(400).json({ error: "no-recipients" });
			} else {
				const names = (Array.isArray(to) ? to : [to]).map((n) => String(n ?? "").replace(/^@/, ""));
				if (!names.length || names.length > MAX_RECIPIENTS)
					return void res.status(400).json({ error: "bad-recipients", max: MAX_RECIPIENTS });
				targets = [];
				for (const n of [...new Set(names)]) {
					const a = all.find((x) => x.name === n);
					if (!a)
						return void res
							.status(400)
							.json({ error: "unknown-recipient", name: n, agents: all.map((x) => x.name) });
					if (conv && a.project_id !== conv.project_id)
						return void res.status(400).json({ error: "not-in-project", agent: a.name });
					targets.push(a);
				}
			}
			// …and only the person writes to the Manager (N5): an agent of a project
			// could otherwise ask it about another project and read the answer, with
			// or without a conversation (`recipient-other-project` needs one).
			if (c.kind === "agent" && targets.some((a) => a.profile === "manager"))
				return void res.status(403).json({ error: "manager-owner-only" });
			const hasWork = work !== undefined && work !== null;
			if (hasWork && targets.length > 1)
				return void res.status(400).json({ error: "work-needs-one-recipient" });
			const target = targets[0];

			// `task` (v29, `st send --task`): a task the sender sees, of the
			// recipients' project. Without it, an agent's request inherits the task of
			// the message it runs (below).
			let taskId: number | null = null;
			let taskAssignee: string | null = null;
			if (task !== undefined && task !== null) {
				const t = await tasks.visible(owner, actorOf(c), task);
				if (!t) return void res.status(404).json({ error: "task-not-found", task });
				const away = targets.find((a) => a.project_id !== t.project_id);
				if (away)
					return void res
						.status(400)
						.json({ error: "task-other-project", agent: away.name, task: t.id });
				taskId = t.id;
				taskAssignee = t.assignee;
			}
			// An agent dispatching ITSELF into a work (#521, adenda 2 §1.5): only with
			// a work of its own (checked above as the recipient's, active) AND a task
			// it is the assignee of, under an approved scope. Always as a notice: the
			// reply of a request to itself would wake the session that sent it for
			// nothing — the work's own run already reports.
			let selfDispatch = false;

			let key: string | null = typeof clientId === "string" ? clientId : null;
			let scope: string | null = conv?.project_id ?? null;
			let convId: string | null = conv?.id ?? null;
			let depth = 0;
			let fromContext: string | null = null;
			let rootId: number | null = null;
			// `work`: the message runs in that work (its context, worktree and ports).
			// The work must be the recipient's and active; an agent delegates only
			// a work of its own project. Without it: the recipient's default context.
			let context: string | null = null;
			if (hasWork) {
				if (typeof work !== "string" || !CONTEXT_RE.test(work))
					return void res.status(400).json({ error: "bad-work-id" });
				const w = await works.get(owner, work);
				// To an agent, a work outside its project is the same 404 as a missing
				// one, before anything about it is told (#295) — as a task is.
				if (
					!w ||
					(c.kind === "agent" && (w.project_id === null || w.project_id !== c.agent.project_id))
				)
					return void res.status(404).json({ error: "work-not-found", work });
				if (w.agent_id !== target.agent_id)
					return void res.status(409).json({ error: "work-not-yours", work, agent: target.name });
				if (w.state !== "active")
					return void res.status(409).json({ error: "work-not-active", work, state: w.state });
				// The recipient still in the work's project: an agent that moved to
				// another project no longer takes work delegated from the old one.
				if (c.kind === "agent" && w.project_id !== target.project_id)
					return void res.status(403).json({ error: "work-other-project", work });
				context = work;
			}
			if (c.kind === "owner") {
				if (!conv && projectId !== undefined && projectId !== null) {
					// The space opens here only towards the Manager: the next line wants the
					// recipient IN the project, and only the Manager can be in a space (v60 trigger).
					if (typeof projectId !== "string" || !(await acp.ownsProjectOrSpace(owner, projectId)))
						return void res.status(404).json({ error: "project-not-found" });
					if (target.project_id !== projectId)
						return void res.status(400).json({ error: "not-in-project", agent: target.name });
					scope = projectId;
				}
			} else {
				if (target.name === c.agent.name) {
					selfDispatch =
						hasWork &&
						taskId !== null &&
						taskAssignee === c.agent.name &&
						(await scopedTask(owner, taskId, acp.config));
					if (!selfDispatch)
						return void res.status(400).json({
							error: "self",
							message:
								"a vos mismo solo con --work <un trabajo tuyo activo> y --task <una tarea tuya bajo un alcance aprobado>",
						});
				}
				// The sender is the execution the credential names: the message
				// running in its session. None ⇒ that execution ended (a process
				// that outlived its message): refused, never re-attributed.
				const cur = await acp.runningIn(c.agent, c.key);
				if (!cur)
					return void res.status(409).json({
						error: "execution-ended",
						message:
							"the message this process was started for is no longer running: nothing was sent",
					});
				// An agent's `clientId` (`st send`, #509: a hash of what it sends) is
				// scoped to this execution: a retry of the same command within it gets
				// its first row back (`replayed`), and the same text sent in another
				// execution (a later «LGTM») is a new message, never a replay.
				if (typeof clientId === "string") key = `x${cur.id}-${clientId}`;
				fromContext = cur.context;
				depth = cur.depth + 1;
				// The chain's root: the person's message it started from (a root
				// itself has none and is its own; a recovery report carries the
				// root of the run it replaces).
				rootId = cur.root_id ?? cur.id;
				// No `--task`: the request is in the task of the message being run,
				// when the recipient is of that task's project (else it is in none).
				if (taskId === null && cur.task_id !== null) {
					const t = await tasks.visible(owner, actorOf(c), cur.task_id);
					if (t && t.project_id === target.project_id) taskId = t.id;
				}
				// A request in a task spends the task's and the goal's budgets
				// (checked in the INSERT); the per-message round budget is for the rest.
				if (taskId === null && (await acp.chainRequests(owner, rootId)) >= acp.config.maxChain)
					return void res.status(409).json({
						error: "chain-budget",
						message: `ya hay ${acp.config.maxChain} pedidos entre agentes para un mismo mensaje de la persona: no se envió nada. Informá el estado y esperá a la persona.`,
					});
				if (depth > acp.config.maxDepth)
					return void res.status(409).json({
						error: "depth-limit",
						message: `chain of agent requests longer than ${acp.config.maxDepth}: answer with what you have instead of asking further`,
					});
				// A request from a topic never leaves its project: sent as a direct
				// message it would carry the topic's content to another project and
				// live only in the read-only Archive, its reply landing back in the
				// topic with no visible request. Runs without a conversation (the old
				// Project Chat, agents without a project) keep the direct fallback.
				if (cur.conversation_id && target.project_id !== cur.project_id)
					return void res.status(409).json({
						error: "recipient-other-project",
						agent: target.name,
						message: `@${target.name} no es de este proyecto: no se envió nada`,
					});
				// Scope and conversation go together: both, or neither.
				const inScope = Boolean(cur.project_id && target.project_id === cur.project_id);
				scope = inScope ? cur.project_id : null;
				convId = inScope ? cur.conversation_id : null;
			}
			// Checked against the message's final scope, before anything is written.
			let files: SharedRow[] = [];
			if (hasAttachments) {
				files = await shared.attachable(owner, attachments, scope);
				await shared.attach(owner, clientId as string, files);
			}
			const from = c.kind === "owner" ? "owner" : c.agent.name;
			const sent: Array<{ message: MessageRow; replayed: boolean }> = [];
			for (const t of targets) {
				const r = await acp
					.send({
						ownerUserId: owner,
						from,
						to: t.name,
						body,
						projectId: scope,
						depth,
						clientId: key,
						context,
						fromContext,
						rootId,
						conversationId: convId,
						team: isTeam,
						taskId,
						notice: notice === true || selfDispatch,
					})
					.catch((err: unknown) => {
						if (
							err instanceof ClientIdConflictError ||
							err instanceof BudgetError ||
							err instanceof ConversationArchivedError ||
							err instanceof TaskRunningElsewhereError
						)
							return err;
						throw err;
					});
				// Archived after the read above (#347): the first INSERT is refused, and
				// a later one cannot be — the first row holds the topic (`message-active`).
				if (r instanceof ConversationArchivedError)
					return void res.status(409).json({ error: "conversation-archived" });
				if (r instanceof ClientIdConflictError)
					return void res.status(409).json({ error: "client-id-reused", id: r.existingId });
				if (r instanceof TaskRunningElsewhereError) {
					const since = `${r.since.slice(0, 16).replace("T", " ")} UTC`;
					return void res.status(409).json({
						error: "task-running-elsewhere",
						task: r.taskId,
						messageId: r.messageId,
						work: r.work,
						state: r.state,
						since: r.since,
						message: `no se envió: la tarea #${r.taskId} ya ${r.state === "running" ? "corre" : "está en cola"} en el trabajo ${r.work} (mensaje #${r.messageId}, desde ${since}); mandalo ahí (--work ${r.work}) o usá una tarea hija`,
					});
				}
				if (r instanceof BudgetError) {
					await tasks.budgetExhausted(owner, from, r);
					return void res.status(409).json({
						error: `${r.budget}-budget`,
						task: r.taskId,
						goal: r.goalId,
						limit: r.limit,
						used: r.used,
						message:
							r.budget === "goal"
								? `el objetivo #${r.goalId} usó sus ${r.limit} pedidos entre agentes: no se envió nada. Informá el estado y esperá a la persona (solo ella amplía el presupuesto).`
								: `la tarea #${r.taskId} usó sus ${r.limit} pedidos entre agentes: no se envió nada. Informá el estado y esperá a la persona (solo ella amplía el presupuesto).`,
					});
				}
				sent.push(r);
			}
			if (files.length)
				await shared.sentWith(owner, Math.min(...sent.map((r) => r.message.id)), convId, files);
			if (conv) {
				const recipients: Recipients = isTeam
					? { team: true }
					: { agents: targets.map((t) => t.name) };
				await conversations.setRecipients(owner, conv.id, recipients);
			}
			const replayed = sent.every((r) => r.replayed);
			if (!many) {
				const r = sent[0];
				return void res.status(r.replayed ? 200 : 201).json({ ...r.message, replayed: r.replayed });
			}
			res.status(replayed ? 200 : 201).json({ messages: sent.map((r) => r.message), replayed });
		}),
	);

	// POST /works {agent, id, base?, conversationId?} — creates work `id` for
	// `agent` (its worktree on branch work/<id>, made in the agent's container)
	// before its first message. The person, or an agent of the recipient's
	// project (a project there must be). Repeating the same POST returns the
	// work. Its conversation of origin (v27): the person names it; an agent's is
	// the conversation of the message it is running.
	router.post(
		"/works",
		wrap(async (req, res) => {
			const c = caller(res);
			const owner = ownerOf(c);
			const { agent, id, base, conversationId } = (req.body ?? {}) as Record<string, unknown>;
			const target = await acp.byName(owner, String(agent ?? "").replace(/^@/, ""));
			if (!target)
				return void res
					.status(400)
					.json({ error: "unknown-recipient", agents: (await acp.list(owner)).map((a) => a.name) });
			if (typeof id !== "string") return void res.status(400).json({ error: "bad-work-id" });
			if (base !== undefined && base !== null && typeof base !== "string")
				return void res.status(400).json({ error: "bad-base" });
			if (
				c.kind === "agent" &&
				(target.project_id === null || target.project_id !== c.agent.project_id)
			)
				return void res.status(403).json({ error: "work-other-project", agent: target.name });
			let origin: string | null = null;
			if (c.kind === "agent") {
				const running = await acting(res, c);
				if (!running) return;
				// 8C.1 §2.3: a consulta or a propuesta of the Manager opens no work.
				// In code only (v69's trigger covers the goal): lost under a rollback.
				const restricted = await acp.encargoRestriction(
					owner,
					running.root_id ?? running.id,
					c.agent.project_id as string,
				);
				if (restricted) return void res.status(409).json(encargoNoImplementation(restricted));
				origin = running.conversation_id;
			} else if (conversationId !== undefined && conversationId !== null) {
				const conv =
					typeof conversationId === "string"
						? await conversations.get(owner, conversationId)
						: null;
				if (!conv) return void res.status(404).json({ error: "conversation-not-found" });
				if (conv.project_id !== target.project_id)
					return void res.status(400).json({ error: "not-in-project", agent: target.name });
				origin = conv.id;
			}
			const r = await works.create({
				conversationId: origin,
				ownerUserId: owner,
				createdBy: c.kind === "owner" ? "owner" : c.agent.name,
				target,
				id,
				base: typeof base === "string" ? base : null,
			});
			res
				.status(r.created ? 201 : 200)
				.json({ ...workView({ ...r.work, agent: target.name }), base: r.base ?? null });
		}),
	);

	// POST /works/:id/close | /works/:id/clean — the person, or an agent of the
	// work's project (a project there must be).
	// An agent acts only from within a run of its session (#295), and a work
	// outside its project is the same 404 as a missing one.
	const ownWork = async (req: Request, res: Response) => {
		const c = caller(res);
		if (c.kind === "agent" && !(await acting(res, c))) return null;
		const w = await works.get(ownerOf(c), String(req.params.id));
		const agent = w && (await acp.list(w.owner_user_id)).find((a) => a.agent_id === w.agent_id);
		if (
			!w ||
			!agent ||
			(c.kind === "agent" && (w.project_id === null || w.project_id !== c.agent.project_id))
		) {
			res.status(404).json({ error: "work-not-found" });
			return null;
		}
		// Its agent moved to another project: the old one no longer acts on it.
		if (c.kind === "agent" && w.project_id !== agent.project_id) {
			res.status(403).json({ error: "work-other-project" });
			return null;
		}
		return { w, agent };
	};
	router.post(
		"/works/:id/close",
		wrap(async (req, res) => {
			const found = await ownWork(req, res);
			if (!found) return;
			// Closing cancels the work's open waits (v44 trigger): say so.
			const closed = await closingWaits(
				acp,
				{ ownerUserId: found.w.owner_user_id, agentId: found.w.agent_id, context: found.w.id },
				() => works.close(found.w),
			);
			acp.workClosed(found.w.agent_id);
			res.json(workView({ ...closed, agent: found.agent.name }));
		}),
	);
	router.post(
		"/works/:id/clean",
		wrap(async (req, res) => {
			const found = await ownWork(req, res);
			if (!found) return;
			res.json(workView({ ...(await works.clean(found.w, found.agent)), agent: found.agent.name }));
		}),
	);

	// GET /works[?git=1] — the person: all of theirs; an agent: its own and its
	// project's. `git=1` (st work list, st status, #1716): what each worktree is
	// on now, read in its agent's container (one exec per agent, no fetch).
	router.get(
		"/works",
		wrap(async (req, res) => {
			const c = caller(res);
			const owner = ownerOf(c);
			const rows = await works.list(owner, c.kind === "agent" ? c.agent : null);
			if (req.query.git !== "1") return void res.json(rows.map((w) => workView(w)));
			const heads = await works.heads(owner, rows, await acp.list(owner));
			res.json(rows.map((w) => workView(w, heads.get(w.id) ?? null)));
		}),
	);

	router.get(
		"/messages",
		wrap(async (req, res) => {
			const c = caller(res);
			const source =
				c.kind === "agent"
					? { agent: c.agent.name, since: agentSince(c.agent) }
					: { agent: typeof req.query.agent === "string" ? req.query.agent : null };
			res.json(await acp.messages(ownerOf(c), source, beforeOf(req)));
		}),
	);

	router.get(
		"/messages/:id",
		wrap(async (req, res) => {
			const c = caller(res);
			const msg = await acp.message(ownerOf(c), Number(req.params.id));
			if (
				!msg ||
				(c.kind === "agent" && !agentsMessage(c.agent, msg) && !(await topicReadable(c.agent, msg)))
			)
				return void res.status(404).json({ error: "not-found" });
			res.json(msg);
		}),
	);

	// GET /messages/:id/context — the [st-contexto] block the message's session
	// was given (v53; the row says only `context_sent`): {text}. The person, or
	// the agent the message was for; 404 when there is none.
	router.get(
		"/messages/:id/context",
		wrap(async (req, res) => {
			const c = caller(res);
			const owner = ownerOf(c);
			const msg = await acp.message(owner, Number(req.params.id));
			if (
				!msg ||
				(c.kind === "agent" && (msg.to_id !== c.agent.name || !agentsMessage(c.agent, msg)))
			)
				return void res.status(404).json({ error: "not-found" });
			const text = msg.context_sent ? await acp.contextBlockOf(owner, msg.id) : null;
			text === null ? res.status(404).json({ error: "no-context" }) : res.json({ text });
		}),
	);

	// ── Knowledge (v57, both callers; acp/knowledge.ts has who may do what) ──

	// GET /knowledge?projectId=&q=&scope=project|global&author=&category=&state=live|current|unverified|stale30|superseded|invalidated|all&before=
	// — a page, newest change first (an agent: its project's and the global ones).
	router.get(
		"/knowledge",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await knowledge.list(owner, actor, req.query));
		}),
	);
	router.get(
		"/knowledge/:id",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await knowledge.show(owner, actor, req.params.id));
		}),
	);
	// POST /knowledge {title, text, category, source?: {kind, ref}, external?, distinct?,
	// supersedes? + version; the person: projectId | scope: "global"} — 201; 409 `similar`.
	router.post(
		"/knowledge",
		actingRoute(async (owner, actor, req, res) => {
			res.status(201).json(knowledgeListView(await knowledge.create(owner, actor, req.body)));
		}),
	);
	router.patch(
		"/knowledge/:id",
		actingRoute(async (owner, actor, req, res) => {
			res.json(knowledgeListView(await knowledge.update(owner, actor, req.params.id, req.body)));
		}),
	);
	router.post(
		"/knowledge/:id/verify",
		actingRoute(async (owner, actor, req, res) => {
			res.json(knowledgeListView(await knowledge.verify(owner, actor, req.params.id, req.body)));
		}),
	);
	router.post(
		"/knowledge/:id/invalidate",
		actingRoute(async (owner, actor, req, res) => {
			res.json(
				knowledgeListView(await knowledge.invalidate(owner, actor, req.params.id, req.body)),
			);
		}),
	);
	// DELETE /knowledge/:id — the person's purge (25.08): the entry and its history.
	router.delete(
		"/knowledge/:id",
		actingRoute(async (owner, actor, req, res) => {
			await knowledge.purge(owner, actor, req.params.id);
			res.status(204).end();
		}),
	);

	// ── Tasks (v29, both callers; acp/tasks.ts has who may do what) ───────

	// POST /tasks {title, description?, type?, parentId?, goal?, assignee?, reviewer?,
	// priority?; the person: projectId, originMessageId?, coordinator?} — a goal
	// already created for the same request of the person answers 200 with it
	// (`existing: true`) and its coordinator.
	router.post(
		"/tasks",
		actingRoute(async (owner, actor, req, res) => {
			const r = await tasks.create(owner, actor, req.body);
			res.status(r.created ? 201 : 200).json({ ...taskView(r.task), existing: !r.created });
		}),
	);

	// GET /tasks?project=&openAfter=&doneBefore= (or projectId=) — the board (an agent: its project);
	// &archived=1[&archivedBefore=] — the archived epics.
	router.get(
		"/tasks",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.board(owner, actor, req.query));
		}),
	);

	// GET /tasks/summary?project= — the rail: {open, blocked, awaitingOwner, archived}.
	router.get(
		"/tasks/summary",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.summary(owner, actor, req.query));
		}),
	);

	// GET /tasks/goals — the person only: every live project's open goals, for Resumen (acp/tasks.ts goals).
	router.get(
		"/tasks/goals",
		actingRoute(async (owner, actor, _req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			res.json(await tasks.goals(owner));
		}),
	);

	// GET /tasks/next[?agent=] — `st task next` (#520): read only.
	router.get(
		"/tasks/next",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.next(owner, actor, req.query));
		}),
	);

	router.get(
		"/tasks/:id",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.show(owner, actor, req.params.id));
		}),
	);

	// GET /tasks/:id/tree — the element's subtree (acp/tasks.ts tree).
	router.get(
		"/tasks/:id/tree",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.tree(owner, actor, req.params.id));
		}),
	);

	// POST /tasks/:id/note {note} — the agent's note (v53): replaces the one
	// before, ≤ 2 KB, with its three sections (acp/tasks.ts note).
	router.post(
		"/tasks/:id/note",
		actingRoute(async (owner, actor, req, res) => {
			res.json(taskView(await tasks.note(owner, actor, req.params.id, req.body)));
		}),
	);

	// PATCH /tasks/:id {version, title?, description?, assignee?, reviewer?,
	// priority?, status?, resolution?, duplicateOf?, type?, blockedReason?,
	// coordinator? (an agent's hand-over carries `note`)} — 409 stale with the
	// row; hierarchy / open-children / parent-done.
	router.patch(
		"/tasks/:id",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.view(owner, await tasks.update(owner, actor, req.params.id, req.body)));
		}),
	);

	// POST /tasks/:id/parent {version, parentId | null} — move it (acp/tasks.ts reparent).
	router.post(
		"/tasks/:id/parent",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.reparent(owner, actor, req.params.id, req.body));
		}),
	);

	// POST /tasks/:id/archive {version, archived} — an epic done in or out of the default view.
	router.post(
		"/tasks/:id/archive",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.archive(owner, actor, req.params.id, req.body));
		}),
	);

	// POST /tasks/:id/links {version, kind: work|pr|dep|external|relates|duplicates, ref, wait?: checks|merged}
	// — `wait` (an agent, on a `pr` link with a number): also declares that
	// external wait for this task (st task link … --wait). The wait's
	// preconditions are checked before the link is written; a wait refused after
	// it answers the refusal with `linked: true`.
	router.post(
		"/tasks/:id/links",
		actingRoute(async (owner, actor, req, res, running) => {
			const b = (req.body ?? {}) as { kind?: unknown; ref?: unknown; wait?: unknown };
			if (b.wait === undefined) {
				res.json(await tasks.view(owner, await tasks.link(owner, actor, req.params.id, req.body)));
				return;
			}
			if (actor.kind !== "agent") return void res.status(403).json({ error: "agent-only" });
			if (b.kind !== "pr" || (b.wait !== "checks" && b.wait !== "merged"))
				return void res.status(400).json({ error: "bad-wait", allowed: ["checks", "merged"] });
			if (!running) return void res.status(409).json({ error: "execution-ended" });
			const t = await tasks.link(owner, actor, req.params.id, req.body);
			try {
				const w = await waits.declare(
					actor.agent,
					running,
					{ kind: `pr-${b.wait}`, ref: b.ref },
					t.id,
				);
				res.json({
					...(await tasks.view(owner, t)),
					wait: waitView(w.wait),
					waitExisting: w.existing,
					waitDelivers: w.delivers,
					waitMode: w.mode,
				});
			} catch (err) {
				if (!(err instanceof WaitError)) throw err;
				res.status(err.status).json({ error: err.code, ...err.detail, linked: true });
			}
		}),
	);

	// ── External waits (#1019 spec v1, acp/externalWaits.ts) ─────────────
	// POST /waits {kind: pr-checks|pr-merged|run|deploy, ref} — an agent, while a
	// message of this session runs; the wait takes that message's key, task and root.
	router.post(
		"/waits",
		actingRoute(async (_owner, actor, req, res, running) => {
			if (actor.kind !== "agent") return void res.status(403).json({ error: "agent-only" });
			if (!running) return void res.status(409).json({ error: "execution-ended" });
			const r = await waits.declare(actor.agent, running, req.body ?? {});
			res.status(r.existing ? 200 : 201).json({
				...waitView(r.wait),
				existing: r.existing,
				delivers: r.delivers,
				projectMode: r.mode,
			});
		}),
	);
	// GET /waits — the agent's own waits, newest first.
	router.get(
		"/waits",
		actingRoute(async (_owner, actor, _req, res) => {
			if (actor.kind !== "agent") return void res.status(403).json({ error: "agent-only" });
			res.json(
				(await waits.ofAgent(actor.agent)).map((w) => ({
					...waitView(w),
					...(w.state === "open"
						? { projectMode: w.project_mode, projectUnreadable: w.project_unreadable }
						: {}),
				})),
			);
		}),
	);
	// POST /waits/:id/cancel — its agent, or the person (the only thing the person does to a wait).
	router.post(
		"/waits/:id/cancel",
		actingRoute(async (owner, actor, req, res, running) => {
			const id = Number(req.params.id);
			if (!Number.isSafeInteger(id) || id < 1)
				return void res.status(404).json({ error: "wait-not-found" });
			// 8D (architect's review of #1400): a reminder is the person's. Its
			// agent cancels one only in a turn of the person's message — the
			// declaration's own rule 3 — so a text planted in what a delivery
			// brought cannot make the Manager drop what she asked for. A digest
			// is her rule in her profile: never an agent's to cancel.
			if (actor.kind === "agent") {
				const k = await reminders.kindOf(owner, actor.agent.agent_id, id);
				if (k === "digest") return void res.status(403).json({ error: "owner-only" });
				if (k === "at") {
					if (!running || running.from_id !== "owner" || running.wait_id !== null)
						return void res.status(403).json({ error: "owner-message-required" });
				}
			}
			const w = await waits.cancel(
				owner,
				actor.kind === "owner" ? "owner" : { agentId: actor.agent.agent_id },
				id,
			);
			res.json(waitView(w));
		}),
	);

	// POST /waits/:id/review — «Dar por vista» on a held result (the person only).
	router.post(
		"/waits/:id/review",
		actingRoute(async (owner, actor, req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			const id = Number(req.params.id);
			if (!Number.isSafeInteger(id) || id < 1)
				return void res.status(404).json({ error: "wait-not-found" });
			res.json(waitView(await waits.review(owner, id)));
		}),
	);

	// POST /tasks/:id/links/remove {version, kind, ref} — «Quitar relación» (acp/tasks.ts unlink).
	router.post(
		"/tasks/:id/links/remove",
		actingRoute(async (owner, actor, req, res) => {
			res.json(await tasks.view(owner, await tasks.unlink(owner, actor, req.params.id, req.body)));
		}),
	);

	// POST /tasks/:id/budget {add, scope?: "goal"|"task", also?: [{id, add, scope?}]} — the
	// person only: raises the goal's budget (a root, by default) or one task's own cap,
	// and with `also` other caps of the same root, all or none.
	router.post(
		"/tasks/:id/budget",
		actingRoute(async (owner, actor, req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			res.json(await tasks.raiseBudget(owner, req.params.id, req.body));
		}),
	);

	// POST /tasks/:id/budget-warning/dismiss — the person only: «Está bien así»
	// on a root's 80 % notice, for the limit in force (idempotent).
	router.post(
		"/tasks/:id/budget-warning/dismiss",
		actingRoute(async (owner, actor, req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			res.json(await tasks.dismissBudgetWarning(owner, req.params.id));
		}),
	);

	// POST /tasks/:id/scope-approved {version, questionId? | messageId?} — the goal's
	// scope approved by the person, answering a question or in a message (acp/tasks.ts scopeApproved).
	router.post(
		"/tasks/:id/scope-approved",
		actingRoute(async (owner, actor, req, res) => {
			const r = await tasks.scopeApproved(owner, actor, req.params.id, req.body);
			res.status(r.recorded ? 201 : 200).json(r);
		}),
	);

	// ── Owner ─────────────────────────────────────────────────────────────

	router.get(
		"/runtimes",
		wrap(async (_req, res) => {
			if (!ownerOnly(res)) return;
			res.json({ default: acp.config.defaultRuntime, available: await acp.runtimes() });
		}),
	);

	// ── Manager (8B; the person only, ajustes §9.3) ─────────────────────────

	// GET /manager — the person's Manager: its session, its space (for the topic
	// routes of today), the projects it may read, its context epoch.
	router.get(
		"/manager",
		ownerRoute(async (owner, _req, res) => {
			const m = await acp.managerOf(owner);
			if (!m) return void res.status(404).json({ error: "no-manager" });
			const profile = await acp.managerProfile(owner);
			res.json({
				name: m.name,
				displayName: profile.displayName,
				hue: profile.hue,
				sessionId: m.session_id,
				spaceId: m.project_id,
				projects: await acp.managerProjects(owner),
				contextEpoch: m.context_epoch,
				// Memory in files (P16): what the UI's reset and preferences offer.
				nativeMemory: true,
			});
		}),
	);

	// GET / PUT /manager/profile — how the Manager is called and talks
	// (spec-8b1a §1–§2). The person's only, with their browser session: an
	// agent's ST_TOKEN — the Manager's too, which must not rewrite the
	// preferences that frame its own protocol — gets 403 owner-only. Without a
	// Manager it still answers: the profile is the person's and outlives one.
	// PUT takes any subset of the fields, validates each whole and writes none
	// when one is wrong; it answers the saved profile. The digest and the quiet
	// window (8D) are also judged together, on the profile as it would be
	// saved: the route against what it read, the write again against its row.
	router.get(
		"/manager/profile",
		ownerRoute(async (owner, _req, res) => {
			res.json(await acp.managerProfile(owner));
		}),
	);
	router.put(
		"/manager/profile",
		ownerRoute(async (owner, req, res) => {
			const r = profilePatchOf(req.body, await acp.otherAgentNames(owner));
			if ("error" in r) return void res.status(400).json(r);
			const conflict = profileConflict(await acp.managerProfile(owner), r.patch);
			if (conflict) return void res.status(400).json(conflict);
			const saved = await acp.setManagerProfile(owner, r.patch);
			if (saved) {
				// 8D: the digest re-armed now, not at the next round (spec-8d §4).
				await digests
					.reconcile(owner)
					.catch((err) => logger.warn(`[digest] reconcile on save: ${(err as Error).message}`));
				return void res.json(saved);
			}
			// Another save moved the window or the time in between.
			res.status(400).json(
				profileConflict(await acp.managerProfile(owner), r.patch) ?? {
					error: "digest-in-quiet-hours",
				},
			);
		}),
	);

	// ── Reminders (8D, spec-8d rules 3–5, acp/reminders.ts) ──────────────
	// POST /manager/reminders {at, text} — the Manager's session credential,
	// while a message the PERSON wrote runs (rule 3: checked on the message in
	// course, not its root). 201 with the reminder, 200 `existing` when the
	// same one is already open; `dueAt`/`quiet` say when it really arrives.
	router.post(
		"/manager/reminders",
		wrap(async (req, res) => {
			const c = caller(res);
			res.setHeader("Cache-Control", "no-store");
			if (c.kind !== "agent" || acp.current(c.agent).profile !== "manager")
				return void res.status(403).json({ error: "manager-only" });
			const running = await acting(res, c);
			if (!running) return;
			const r = await reminders.declare(acp.current(c.agent), running, req.body);
			res
				.status(r.existing ? 200 : 201)
				.json({ ...reminderView(r.row, r.profile), existing: r.existing });
		}),
	);
	// GET /manager/reminders — the person's: open ones and the last 30 days'.
	// POST /manager/reminders/:id/done {done?: boolean} («Listo» / its undo),
	// /snooze {at} («Posponer», also the undo of a cancel), /cancel — the
	// person's only, by their browser session: none wakes the model.
	router.get(
		"/manager/reminders",
		ownerRoute(async (owner, _req, res) => {
			const p = await acp.managerProfile(owner);
			res.json((await reminders.list(owner)).map((w) => reminderView(w, p)));
		}),
	);
	const reminderAction = (fn: (owner: string, id: number, body: unknown) => Promise<ReminderRow>) =>
		ownerRoute(async (owner, req, res) => {
			const id = Number(req.params.id);
			if (!Number.isSafeInteger(id) || id < 1)
				return void res.status(404).json({ error: "reminder-not-found" });
			const w = await fn(owner, id, req.body);
			res.json(reminderView(w, await acp.managerProfile(owner)));
		});
	router.post(
		"/manager/reminders/:id/done",
		reminderAction((owner, id, body) =>
			reminders.done(owner, id, (body as { done?: unknown } | undefined)?.done !== false),
		),
	);
	router.post(
		"/manager/reminders/:id/snooze",
		reminderAction((owner, id, body) => reminders.snooze(owner, id, body)),
	);
	router.post(
		"/manager/reminders/:id/cancel",
		reminderAction((owner, id) => reminders.cancel(owner, id)),
	);

	// ── Digest (8D, acp/digest.ts) ──────────────────────────────────────
	// GET /manager/digest — its next hour, «Resúmenes» and today's counts.
	// POST /manager/digest/run {clientId, messageId?} — «Correrlo ahora»: the
	// person's request, no cap; `messageId` = the «No corrió» block it was
	// pressed on. The person's only, as every route of their profile.
	router.get(
		"/manager/digest",
		ownerRoute(async (owner, _req, res) => {
			res.json(await digests.status(owner));
		}),
	);
	router.post(
		"/manager/digest/run",
		ownerRoute(async (owner, req, res) => {
			const r = await digests.runNow(owner, req.body);
			if ("error" in r) return void res.status(r.status).json({ error: r.error });
			res.status(r.replayed ? 200 : 201).json({ messageId: r.message.id, replayed: r.replayed });
		}),
	);

	// POST /manager/reset {scope: "context"} | {scope: "memory", confirm: "reiniciar"}
	// — the two resets (acp/managerReset.ts, ajustes §6.2). Each answer names
	// what it did; a failure half-way says the step, and repeating completes it.
	const managerFiles: ManagerMemoryFiles = {
		running: (a) => disk.isRunning(a),
		entries: (a) => memoryEntries(a.session_id),
		remove: (a, e) => disk.deleteStateEntry(a, e.rel, e.dir),
		purgeEntries: (a) => purgeEntries(a.session_id),
		purge: (a, root, rels) => disk.deleteStateEntries(a, root, rels),
	};
	router.post(
		"/manager/reset",
		ownerRoute(async (owner, req, res) => {
			res.json(await resetManager({ acp, knowledge, files: managerFiles }, owner, req.body));
		}),
	);

	// DELETE /manager/memory/:file — «Borrar» one memory (acp/managerMemory.ts):
	// the person only; the file and its line of the index, inside the container;
	// busy with a turn in course, as the reset. The context epoch stays.
	const memoryDisk: MemoryDisk = {
		running: (a) => disk.isRunning(a),
		entries: (a) => memoryEntries(a.session_id),
		read: (a, rel) => readStateFile(a.session_id, rel),
		remove: (a, rel) => disk.deleteStateEntry(a, rel),
		write: (a, rel, content, base) => disk.writeStateFile(a, rel, content, base),
	};
	router.delete(
		"/manager/memory/:file",
		ownerRoute(async (owner, req, res) => {
			res.json(await deleteManagerMemory({ acp, disk: memoryDisk }, owner, req.params.file));
		}),
	);

	// GET /manager/encargos?state=open|done|failed|cancelled&project=&root=&before=
	// — what the Manager asked the projects and how it ended (8C §4.7, `st
	// encargos`), newest first, a page at a time (`before` = the last id read).
	// The Manager's credential or the person; any other agent 403.
	router.get(
		"/manager/encargos",
		wrap(async (req, res) => {
			const c = caller(res);
			if (c.kind === "agent" && acp.current(c.agent).profile !== "manager")
				return void res.status(403).json({ error: "manager-only" });
			const owner = ownerOf(c);
			const manager = c.kind === "agent" ? acp.current(c.agent) : await acp.managerOf(owner);
			if (!manager) return void res.status(404).json({ error: "no-manager" });
			const q = req.query;
			const state = q.state ?? null;
			if (state !== null && !["open", "done", "failed", "cancelled"].includes(String(state)))
				return void res.status(400).json({ error: "bad-state" });
			const id = (v: unknown) =>
				v === undefined ? null : /^\d{1,15}$/.test(String(v)) ? Number(v) : Number.NaN;
			const root = id(q.root);
			const before = id(q.before);
			if (Number.isNaN(root) || Number.isNaN(before))
				return void res.status(400).json({ error: "bad-id" });
			const project = typeof q.project === "string" && q.project ? q.project : null;
			res.setHeader("Cache-Control", "no-store");
			const page = await acp.managerEncargos(owner, manager.name, {
				state: state as "open" | "done" | "failed" | "cancelled" | null,
				project,
				root,
				before,
			});
			// 8C.1: with the first page, its live drafts and its open joint waits.
			if (before !== null) return void res.json(page);
			res.json({
				...page,
				drafts: await acp.liveDrafts(owner, manager.name),
				waits: (await new EncargoWaits(acp).openOfManager(manager)).map(encargoWaitView),
			});
		}),
	);

	// GET /manager/encargos/stats?since=<ISO date> — the 8C.1 pilot's numbers
	// (§9.2): counts only, never a text. The person, or the Manager to tell her.
	router.get(
		"/manager/encargos/stats",
		wrap(async (req, res) => {
			const c = caller(res);
			if (c.kind === "agent" && acp.current(c.agent).profile !== "manager")
				return void res.status(403).json({ error: "manager-only" });
			const owner = ownerOf(c);
			const manager = c.kind === "agent" ? acp.current(c.agent) : await acp.managerOf(owner);
			if (!manager) return void res.status(404).json({ error: "no-manager" });
			const since = typeof req.query.since === "string" ? Date.parse(req.query.since) : Number.NaN;
			if (Number.isNaN(since)) return void res.status(400).json({ error: "bad-since" });
			res.setHeader("Cache-Control", "no-store");
			res.json(await new EncargoWaits(acp).stats(manager, new Date(since).toISOString()));
		}),
	);

	// PUT /manager/projects {projectIds, sendProjectIds?} — replaces the list, by
	// difference (ajustes §5: a project that stays keeps its marker). Every id
	// must be a live common project of the person, or nothing is written: the
	// same 404 as one that does not exist for an archived, personal or foreign
	// one. `sendProjectIds` (8C §4.10): of those, the ones the Manager may also
	// ask for work — a subset, absent = nobody gains or loses it; what turning
	// it off leaves queued fails (AcpAgents.revokeManagerRequests). `modes`
	// (8C.1 §2.3): {projectId: 0|2|3}, only of `projectIds`.
	router.put(
		"/manager/projects",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const b = (req.body ?? {}) as {
				projectIds?: unknown;
				sendProjectIds?: unknown;
				modes?: unknown;
			};
			const idList = (v: unknown): v is string[] =>
				Array.isArray(v) &&
				v.length <= 200 &&
				v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 64);
			const ids = b.projectIds;
			const send = b.sendProjectIds ?? null;
			const modes = b.modes ?? null;
			if (!idList(ids) || (send !== null && (!idList(send) || send.some((x) => !ids.includes(x)))))
				return void res.status(400).json({ error: "bad-projects" });
			if (
				modes !== null &&
				(typeof modes !== "object" ||
					Array.isArray(modes) ||
					Object.entries(modes).some(([k, v]) => !ids.includes(k) || ![0, 2, 3].includes(v)))
			)
				return void res.status(400).json({ error: "bad-projects", modes: [0, 2, 3] });
			if (!(await acp.managerOf(owner))) return void res.status(404).json({ error: "no-manager" });
			if (
				!(await acp.setManagerProjects(
					owner,
					ids,
					send,
					modes as Record<string, ManagerMode> | null,
				))
			)
				return void res.status(404).json({ error: "project-not-found" });
			res.json({ projects: await acp.managerProjects(owner) });
		}),
	);

	// PATCH /agents/:name {projectId?: string | null, model?: string,
	// effort?: string | null, maxConcurrency?: 1..MAX_SLOTS,
	// parallelConversations?: boolean, accountConnectors?: boolean} — join /
	// leave a project; change the model or the reasoning effort (both applied by
	// the runner when idle); change how many messages it runs at once (slots),
	// whether its conversations may run at once in its main checkout, and whether
	// its sessions load the Claude account's connectors (#1705; never a Manager's).
	router.patch(
		"/agents/:name",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const body = (req.body ?? {}) as {
				projectId?: unknown;
				model?: unknown;
				effort?: unknown;
				maxConcurrency?: unknown;
				parallelConversations?: unknown;
				accountConnectors?: unknown;
			};
			const hasProject = "projectId" in body;
			const hasModel = "model" in body;
			const hasEffort = "effort" in body;
			const hasSlots = "maxConcurrency" in body;
			const hasParallel = "parallelConversations" in body;
			const hasConnectors = "accountConnectors" in body;
			if (!hasProject && !hasModel && !hasEffort && !hasSlots && !hasParallel && !hasConnectors)
				return void res.status(400).json({
					error:
						"projectId, model, effort, maxConcurrency, parallelConversations or accountConnectors is required",
				});
			const connectors = body.accountConnectors;
			if (hasConnectors && typeof connectors !== "boolean")
				return void res.status(400).json({ error: "accountConnectors must be a boolean" });
			const parallel = body.parallelConversations;
			if (hasParallel && typeof parallel !== "boolean")
				return void res.status(400).json({ error: "parallelConversations must be a boolean" });
			const slots = body.maxConcurrency;
			if (
				hasSlots &&
				!(typeof slots === "number" && Number.isInteger(slots) && slots >= 1 && slots <= MAX_SLOTS)
			)
				return void res
					.status(400)
					.json({ error: `maxConcurrency must be an integer 1..${MAX_SLOTS}` });
			const { projectId, model } = body;
			const effort = effortOf(body.effort);
			if (hasEffort && effort === undefined)
				return void res.status(400).json({ error: "effort must be an effort level" });
			if (hasProject && projectId !== null && typeof projectId !== "string")
				return void res.status(400).json({ error: "projectId must be a project id or null" });
			// Same rule as acpAgent.model at create (routes/sessions.ts).
			if (hasModel && (typeof model !== "string" || !/^[a-z0-9.\-[\]]{1,64}$/.test(model)))
				return void res.status(400).json({ error: "model must be a model id" });
			if (hasProject && projectId !== null && !(await acp.ownsProject(owner, projectId as string)))
				return void res.status(404).json({ error: "project-not-found" });
			// The Manager lives in its space for good (v60 trigger): say it, not a 500.
			if (hasProject && (await acp.byName(owner, req.params.name))?.profile === "manager")
				return void res.status(409).json({ error: "manager-project-fixed" });
			// Nor its connectors: a Manager runs without them, always (#1705).
			if (hasConnectors && (await acp.byName(owner, req.params.name))?.profile === "manager")
				return void res.status(409).json({ error: "manager-connectors-off" });
			let row = hasProject
				? await acp.setProject(owner, req.params.name, projectId as string | null)
				: null;
			if (hasModel || hasEffort)
				row = await acp.setModelEffort(owner, req.params.name, {
					...(hasModel ? { model: model as string } : {}),
					...(hasEffort ? { effort: effort ?? null } : {}),
				});
			if (hasSlots) row = await acp.setMaxConcurrency(owner, req.params.name, slots as number);
			if (hasParallel)
				row = await acp.setParallelConversations(owner, req.params.name, parallel as boolean);
			if (hasConnectors)
				row = await acp.setAccountConnectors(owner, req.params.name, connectors as boolean);
			if (!row) return void res.status(404).json({ error: "not-found" });
			res.json(agentView(row, await acp.loads(owner)));
		}),
	);

	// The individual chat, now the Archive's: everything to or from the agent
	// outside any conversation (any scope), the agent's retained live activity.
	// Later changes arrive over /ws/acp.
	router.get(
		"/agents/:name/feed",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const agent = await acp.byName(owner, req.params.name);
			if (!agent) return void res.status(404).json({ error: "not-found" });
			const [messages, loads] = await Promise.all([
				acp.messages(owner, { agentArchive: agent.name }, beforeOf(req)),
				acp.loads(owner),
			]);
			res.json({
				agent: agentView(agent, loads),
				questions: await acp.questionsFor(
					owner,
					messages.map((m) => m.id),
					[agent.name],
				),
				maxMessageBytes: acp.config.maxMessageBytes,
				messages,
				activity: { [agent.name]: acp.activitySince(agent.agent_id) },
				activitySeq: acp.currentActivitySeq,
			});
		}),
	);

	// The old Project Chat, now the Archive's: what was posted in the project
	// outside any conversation, its agents' state and activity. A direct
	// message never appears here.
	router.get(
		"/projects/:pid/feed",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const pid = req.params.pid;
			const project = await acp.projectContext(owner, pid);
			if (!project) return void res.status(404).json({ error: "project-not-found" });
			const [all, loads, messages] = await Promise.all([
				acp.list(owner),
				acp.loads(owner),
				acp.messages(owner, { projectArchive: pid }, beforeOf(req)),
			]);
			const agents = all.filter((a) => a.project_id === pid);
			res.json({
				project: { id: pid, name: project.name },
				agents: agents.map((a) => agentView(a, loads)),
				// Only questions asked while working on a message of this project.
				questions: await acp.questionsFor(
					owner,
					messages.map((m) => m.id),
					[],
				),
				maxMessageBytes: acp.config.maxMessageBytes,
				messages,
				activity: Object.fromEntries(agents.map((a) => [a.name, acp.activitySince(a.agent_id)])),
				activitySeq: acp.currentActivitySeq,
			});
		}),
	);

	router.post(
		"/messages/:id/requeue",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			try {
				const msg = await acp.requeue(owner, Number(req.params.id));
				msg ? res.json(msg) : res.status(409).json({ error: "not-uncertain" });
			} catch (e) {
				if (!(e instanceof WorkNotActiveError)) throw e;
				res.status(409).json({ error: "work-not-active", work: e.work, workState: e.state });
			}
		}),
	);

	// POST /messages/review {ids: number[]} | {all: true} — `review` in batch,
	// one statement (only `uncertain`). {done, skipped: [{id, reasons}]}.
	router.post(
		"/messages/review",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const { ids, all } = (req.body ?? {}) as { ids?: unknown; all?: unknown };
			const valid =
				all === true
					? ids === undefined
					: Array.isArray(ids) &&
						ids.length <= BATCH_MAX &&
						ids.every((x) => Number.isSafeInteger(x) && (x as number) > 0);
			if (!valid) return void res.status(400).json({ error: "invalid-ids" });
			res.json(await acp.reviewMany(owner, all === true ? "all" : [...new Set(ids as number[])]));
		}),
	);

	// POST /messages/:id/review — "Dar por revisada": the person reviewed an
	// interrupted (`uncertain`) run and does not requeue it. It leaves the
	// inbox; its state stays and nothing is sent.
	router.post(
		"/messages/:id/review",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const msg = await acp.review(owner, Number(req.params.id));
			if (msg) return void res.json(msg);
			const cur = await acp.message(owner, Number(req.params.id));
			cur
				? res.status(409).json({ error: "not-uncertain", state: cur.state })
				: res.status(404).json({ error: "not-found" });
		}),
	);

	// POST /messages/:id/cancel {group?} — a message that still waits, never run
	// (the person: any; an agent: a request it sent). POST /messages/:id/edit
	// {body, group?} — its text, the person only. `group`: every message of the
	// same send (`clientId`). 409 when there was nothing to change, with the state
	// as it is now: not-pending (the claim won, or it is over), not-cancellable
	// (a reply, a system message), not-editable (not the person's, or it had an
	// attempt).
	const pendingMessage = async (req: Request, res: Response): Promise<MessageRow | null> => {
		const c = caller(res);
		const id = Number(req.params.id);
		const { group } = (req.body ?? {}) as { group?: unknown };
		if (group !== undefined && typeof group !== "boolean") {
			res.status(400).json({ error: "bad-group" });
			return null;
		}
		const msg = Number.isSafeInteger(id) ? await acp.message(ownerOf(c), id) : null;
		if (!msg || (c.kind === "agent" && !agentsMessage(c.agent, msg))) {
			res.status(404).json({ error: "not-found" });
			return null;
		}
		if (c.kind === "agent" && (msg.from_id !== c.agent.name || msg.kind !== "request")) {
			res.status(403).json({ error: "not-sender" });
			return null;
		}
		return msg;
	};
	const pendingAnswer = (
		res: Response,
		group: boolean,
		id: number,
		r: { changed: MessageRow[]; notPending: MessageRow[] },
		refusal: (m: MessageRow) => string,
	) => {
		const notPending = r.notPending.map((m) => ({
			error: refusal(m),
			id: m.id,
			to_id: m.to_id,
			state: m.state,
			cancelled_at: m.cancelled_at,
		}));
		if (group && r.changed.length) return void res.json({ changed: r.changed, notPending });
		if (r.changed.length) return void res.json(r.changed[0]);
		const own = notPending.find((m) => m.id === id);
		// Deleted in between (an archived topic's).
		if (!own) return void res.status(404).json({ error: "not-found" });
		res.status(409).json({ ...own, ...(group ? { notPending } : {}) });
	};
	router.post(
		"/messages/:id/cancel",
		wrap(async (req, res) => {
			const msg = await pendingMessage(req, res);
			if (!msg) return;
			const c = caller(res);
			const group = req.body?.group === true;
			// The session that sent it cancels it: it knows, a notice would only
			// start another run. Any other session of that agent is told.
			const cur = c.kind === "agent" ? await acp.runningIn(c.agent, c.key) : null;
			const senderKnows = (m: MessageRow) =>
				c.kind === "agent" &&
				cur !== null &&
				sessionKey({ context: m.from_context, conversation_id: m.conversation_id }) === c.key;
			pendingAnswer(res, group, msg.id, await acp.cancel(msg, { group, senderKnows }), (m) =>
				m.kind !== "request" || m.from_id === "system" ? "not-cancellable" : "not-pending",
			);
		}),
	);
	router.post(
		"/messages/:id/edit",
		wrap(async (req, res) => {
			if (!ownerOnly(res)) return;
			const body = bodyOf(req, res);
			if (body === null) return;
			const msg = await pendingMessage(req, res);
			if (!msg) return;
			const group = req.body?.group === true;
			pendingAnswer(res, group, msg.id, await acp.edit(msg, body, group), (m) =>
				m.from_id !== "owner" || (m.state === "pending" && m.attempts > 0)
					? "not-editable"
					: "not-pending",
			);
		}),
	);

	// ── The agent's instructions (Release 5, #938) ──────────────────────────
	// ~/.claude/CLAUDE.md read and written inside the agent's container
	// (acp/agentDisk.ts). Owner only; a stopped session is 409
	// `session-not-running`; a write carries the sha256 it was read with
	// (`baseHash`, null = there was no file) and gets 409 `stale` with the
	// current one when the file changed meanwhile.

	const diskRoute = (
		fn: (agent: AgentRow, d: AgentDisk, req: Request, res: Response) => Promise<void>,
	) =>
		ownerRoute(async (owner, req, res) => {
			const agent = await acp.byName(owner, req.params.name);
			if (!agent) return void res.status(404).json({ error: "agent-not-found" });
			await fn(agent, disk, req, res);
		});
	const instructionsLimit = perCaller(
		intFromEnv(process.env, "ACP_INSTRUCTIONS_PER_MINUTE", INSTRUCTIONS_PER_MINUTE),
		"instructions",
	);
	const ownerGate = (_req: Request, res: Response, next: NextFunction) => {
		if (ownerOnly(res)) next();
	};
	router.get(
		"/agents/:name/instructions",
		ownerGate,
		instructionsLimit,
		diskRoute(async (agent, d, _req, res) => {
			res.json(await d.readInstructions(agent));
		}),
	);
	router.put(
		"/agents/:name/instructions",
		ownerGate,
		instructionsLimit,
		express.json({ limit: INSTRUCTIONS_BODY_LIMIT }),
		diskRoute(async (agent, d, req, res) => {
			const body = (req.body ?? {}) as { content?: unknown; baseHash?: unknown };
			if (typeof body.content !== "string" || LONE_SURROGATE_RE.test(body.content))
				return void res.status(400).json({ error: "content must be a UTF-8 string" });
			const baseHash = body.baseHash;
			if (baseHash !== null && (typeof baseHash !== "string" || !/^[0-9a-f]{64}$/.test(baseHash)))
				return void res.status(400).json({ error: "baseHash must be a sha256 or null" });
			const content = Buffer.from(body.content, "utf8");
			// The Manager's file is a preference, not a manual (spec-8b1a §2): 4 KiB.
			const max = agent.profile === "manager" ? MANAGER_INSTRUCTIONS_MAX : WRITE_MAX_BYTES;
			if (content.length > max) return void res.status(413).json({ error: "too-large", max });
			res.json(await d.writeInstructions(agent, content, baseHash));
		}),
	);

	// GET /agents/:name/memory — the agent's native memory, read only (#525):
	// its `~/.claude/projects/*/memory/*.md` from the host bind mount (no exec:
	// a stopped session reads too). The person only (acp/agentMemory.ts).
	router.get(
		"/agents/:name/memory",
		ownerGate,
		instructionsLimit,
		ownerRoute(async (owner, req, res) => {
			const agent = await acp.byName(owner, req.params.name);
			if (!agent) return void res.status(404).json({ error: "agent-not-found" });
			res.json(await readAgentMemory(owner, agent.session_id));
		}),
	);

	// ── The agent's skills (Release 5, #938) ────────────────────────────────
	// Read from the agent's disk; install (review first: `dryRun`) and remove
	// only its own. Everything inside its container (acp/agentSkills.ts).

	const skillsRoute = (
		fn: (agent: AgentRow, s: AgentSkills, req: Request, res: Response) => Promise<void>,
	) =>
		ownerRoute(async (owner, req, res) => {
			const agent = await acp.byName(owner, req.params.name);
			if (!agent) return void res.status(404).json({ error: "agent-not-found" });
			// The Manager runs with no skills (the runner removes the packaged ones):
			// none installed, listed or removed through here, by any method (spec-8b1a §2).
			if (agent.profile === "manager")
				return void res.status(403).json({ error: "manager-no-skills" });
			await fn(agent, skills, req, res);
		});
	// Each call is a docker exec; an install, two fetches from GitHub.
	const skillsLimit = perCaller(
		intFromEnv(process.env, "ACP_SKILLS_PER_MINUTE", INSTRUCTIONS_PER_MINUTE),
		"skills",
	);
	router.use("/agents/:name/skills", ownerGate, skillsLimit);
	router.get(
		"/agents/:name/skills",
		skillsRoute(async (agent, s, _req, res) => {
			res.json({ skills: await s.list(agent) });
		}),
	);
	router.get(
		"/agents/:name/skills/:skill",
		skillsRoute(async (agent, s, req, res) => {
			const origin = req.query.origin ?? "own";
			if (origin !== "own" && origin !== "shared" && origin !== "project")
				return void res.status(400).json({ error: "invalid-origin" });
			res.json(await s.show(agent, req.params.skill, origin));
		}),
	);
	router.post(
		"/agents/:name/skills",
		skillsRoute(async (agent, s, req, res) => {
			const source = cleanSkillSource(req.body);
			// The names the runtime ships (acp-runtime/skills), whether installed yet or not.
			const shipped = await fs
				.readdir(path.join(acp.config.runnerSrc, "skills"))
				.catch(() => [] as string[]);
			const r = await s.install(agent, source, shipped);
			res.status(source.dryRun ? 200 : 201).json(r);
		}),
	);
	router.delete(
		"/agents/:name/skills/:skill",
		skillsRoute(async (agent, s, req, res) => {
			await s.remove(agent, req.params.skill);
			res.status(204).end();
		}),
	);

	// ── Project secrets (#892) ─────────────────────────────────────────────
	// The person: names and times, never a value; the body (a value) is never
	// logged. An agent: the values, with the credential of a session that is
	// running a message, for the project it is in now.

	const secretRoute = (fn: (owner: string, req: Request, res: Response) => Promise<void>) =>
		ownerRoute(async (owner, req, res) => {
			if (!(await acp.ownsProject(owner, req.params.pid)))
				return void res.status(404).json({ error: "project-not-found" });
			await fn(owner, req, res);
		});
	// GET /projects/:pid/automation[?before=] — mode, repo, read state, open waits, record page.
	router.get(
		"/projects/:pid/automation",
		actingRoute(async (owner, actor, req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			res.json(await waits.automation(owner, req.params.pid, beforeOf(req)));
		}),
	);
	// PATCH /projects/:pid/automation {automation?: off|observe, repo?: "owner/name"|null}
	router.patch(
		"/projects/:pid/automation",
		actingRoute(async (owner, actor, req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			res.json(await waits.setAutomation(owner, req.params.pid, req.body));
		}),
	);
	// POST /projects/:pid/automation/probe — «Probar acceso» (#335): the diagnosis, now.
	router.post(
		"/projects/:pid/automation/probe",
		actingRoute(async (owner, actor, req, res) => {
			if (actor.kind !== "owner") return void res.status(403).json({ error: "owner-only" });
			res.json(await waits.probeAccess(owner, req.params.pid));
		}),
	);

	// The project's GitHub token changed: what it can read is tested again (#335).
	const tokenChanged = (owner: string, pid: string | undefined, name: unknown) => {
		if (name === "ST_GITHUB_TOKEN" && pid) waits.refreshAccess(owner, pid);
	};
	router.get(
		"/projects/:pid/secrets",
		secretRoute(async (owner, req, res) => {
			res.json(await secrets.list(owner, req.params.pid));
		}),
	);
	router.post(
		"/projects/:pid/secrets",
		secretRoute(async (owner, req, res) => {
			res.status(201).json(await secrets.create(owner, req.params.pid, req.body));
			tokenChanged(owner, req.params.pid, (req.body as { name?: unknown } | null)?.name);
		}),
	);
	router.put(
		"/projects/:pid/secrets/:name",
		secretRoute(async (owner, req, res) => {
			res.json(await secrets.replace(owner, req.params.pid, req.params.name, req.body));
			tokenChanged(owner, req.params.pid, req.params.name);
		}),
	);
	router.delete(
		"/projects/:pid/secrets/:name",
		secretRoute(async (owner, req, res) => {
			await secrets.remove(owner, req.params.pid, req.params.name);
			res.status(204).end();
			tokenChanged(owner, req.params.pid, req.params.name);
		}),
	);

	// ── Message templates (Release 5, #938) ─────────────────────────────────
	// The person's texts for the composer; an agent gets 403 `owner-only`.

	const templateRoute = (
		fn: (owner: string, id: number, req: Request, res: Response) => Promise<void>,
	) =>
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			let id = 0;
			if (req.params.id !== undefined) {
				id = Number(req.params.id);
				if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== req.params.id)
					return void res.status(404).json({ error: "template-not-found" });
			}
			await fn(owner, id, req, res);
		});
	router.get(
		"/message-templates",
		templateRoute(async (owner, _id, _req, res) => {
			res.json({ templates: await templates.list(owner), limit: MAX_MESSAGE_TEMPLATES });
		}),
	);
	router.post(
		"/message-templates",
		templateRoute(async (owner, _id, req, res) => {
			res.status(201).json(await templates.create(owner, req.body));
		}),
	);
	router.patch(
		"/message-templates/:id",
		templateRoute(async (owner, id, req, res) => {
			res.json(await templates.update(owner, id, req.body));
		}),
	);
	router.post(
		"/message-templates/:id/use",
		templateRoute(async (owner, id, _req, res) => {
			res.json({ uses: await templates.use(owner, id) });
		}),
	);
	router.delete(
		"/message-templates/:id",
		templateRoute(async (owner, id, _req, res) => {
			await templates.remove(owner, id);
			res.status(204).end();
		}),
	);

	// The agent's side: its project's secrets, only while a message of this
	// session runs (409 `execution-ended`: a process that outlived its message
	// gets nothing), by the project it is in NOW (none, or archived: 404), and
	// only for that project's chains (403 `chain-outside-project`, #209): being
	// in the project is not enough — an agent of another project could otherwise
	// send it a direct request and have it run a command with the values.
	//
	// The Manager never reads secrets (8B, N1): refused by its profile before
	// anything else, so this holds even if its space someday passed the
	// project check below (that check, and a space that admits no secrets, are
	// the other two locks). `managerSecrets` runs first in both routes.
	const managerSecrets = (res: Response): boolean => {
		const c = caller(res);
		if (c.kind !== "agent" || c.agent.profile !== "manager") return false;
		res.setHeader("Cache-Control", "no-store");
		res.status(404).json({ error: "no-project" });
		return true;
	};
	const agentSecrets = async (res: Response) => {
		const c = caller(res);
		if (c.kind !== "agent") {
			res.status(403).json({ error: "agent-only" });
			return null;
		}
		res.setHeader("Cache-Control", "no-store");
		const running = await acting(res, c);
		if (!running) return null;
		const owner = c.agent.owner_user_id;
		const projectId = c.agent.project_id;
		if (!projectId || !(await acp.ownsProject(owner, projectId))) {
			res.status(404).json({ error: "no-project" });
			return null;
		}
		if (!(await acp.chainOfProject(running, projectId))) {
			logger.warn(
				`[acp] secrets refused to @${c.agent.name} for message #${running.id} (from @${running.from_id}, root #${running.root_id ?? running.id}): chain outside project ${projectId}`,
			);
			res.status(403).json({ error: "chain-outside-project" });
			return null;
		}
		return { agent: c.agent, running, owner, projectId };
	};
	// GET /secrets — the names (st secret list).
	router.get(
		"/secrets",
		wrap(async (_req, res) => {
			if (managerSecrets(res)) return;
			const a = await agentSecrets(res);
			if (!a) return;
			res.json(
				(await secrets.list(a.owner, a.projectId))
					.map((s) => s.name)
					.filter((n) => !RESERVED_SECRETS.has(n)),
			);
		}),
	);
	// GET /project/instructions — the shared instructions of the calling agent's
	// own project (`st instructions`, #1709): what its protocol carries, read
	// now. An agent outside a project — the Manager included — gets `no-project`.
	router.get(
		"/project/instructions",
		wrap(async (_req, res) => {
			const c = caller(res);
			if (c.kind !== "agent") return void res.status(403).json({ error: "agent-only" });
			res.setHeader("Cache-Control", "no-store");
			const now = acp.current(c.agent);
			const p = await acp.projectInstructions(now.owner_user_id, now.project_id);
			if (!p) return void res.status(404).json({ error: "no-project" });
			res.json({ project: { id: p.projectId, name: p.name }, text: p.text });
		}),
	);
	// GET /secrets/values[?only=A,B] — the values (st secret run). One log line
	// per read: who, for which message, which names.
	router.get(
		"/secrets/values",
		wrap(async (req, res) => {
			if (managerSecrets(res)) return;
			let only: string[] | null = null;
			if (req.query.only !== undefined) {
				try {
					only = [...new Set(String(req.query.only).split(",").map(cleanSecretName))];
				} catch {
					return void res.status(400).json({ error: "invalid-name" });
				}
			}
			const a = await agentSecrets(res);
			if (!a) return;
			const values = await secrets.values(a.owner, a.projectId, only);
			logger.info(
				`[acp] secrets read by @${a.agent.name} for message #${a.running.id}: ${Object.keys(values).join(", ") || "(none)"}`,
			);
			res.json(values);
		}),
	);

	// ── Conversations (v27, owner) ────────────────────────────────────────

	// POST /conversations {projectId, title, clientRequestId} — idempotent by
	// clientRequestId (a retry answers 200 with `replayed`).
	router.post(
		"/conversations",
		ownerRoute(async (owner, req, res) => {
			const r = await conversations.create(owner, req.body);
			res.status(r.replayed ? 200 : 201).json({ ...conversationView(r.row), replayed: r.replayed });
		}),
	);

	// GET /projects/:pid/conversations[?archived=1] — most recently active first,
	// each with `unread` and `needsAction`.
	router.get(
		"/projects/:pid/conversations",
		ownerRoute(async (owner, req, res) => {
			if (!(await acp.ownsProjectOrSpace(owner, req.params.pid)))
				return void res.status(404).json({ error: "project-not-found" });
			const rows = await conversations.list(owner, req.params.pid, req.query.archived === "1");
			res.json(rows.map(conversationView));
		}),
	);

	// PATCH /conversations/:id {title}
	router.patch(
		"/conversations/:id",
		ownerRoute(async (owner, req, res) => {
			res.json(conversationView(await conversations.rename(owner, req.params.id, req.body)));
		}),
	);

	// Batches of topics {ids} (conversations.ts): archive skips what is in use,
	// delete takes only archived topics nothing holds. Each answers
	// {done: [ids], skipped: [{id, reasons}]}; `retry`: nothing holds it now.
	router.post(
		"/conversations/archive",
		ownerRoute(async (owner, req, res) => {
			res.json(await conversations.archiveMany(owner, req.body?.ids));
		}),
	);
	router.post(
		"/conversations/delete",
		ownerRoute(async (owner, req, res) => {
			res.json(await conversations.removeMany(owner, req.body?.ids));
		}),
	);

	// POST /conversations/read {projectId?} — «Marcar todo como visto»: every
	// live topic of the project (or of every project) read up to what it lists
	// now. {done: [ids], skipped: []}
	router.post(
		"/conversations/read",
		ownerRoute(async (owner, req, res) => {
			const body = (req.body ?? {}) as { projectId?: unknown; ids?: unknown };
			// {ids}: the topics named («Ordenar conversaciones»), each up to what it lists.
			if (body.ids !== undefined) {
				if (body.projectId !== undefined && body.projectId !== null)
					return void res.status(400).json({ error: "invalid-ids" });
				return void res.json(await conversations.readMany(owner, body.ids));
			}
			const projectId = body.projectId;
			if (projectId !== undefined && projectId !== null) {
				if (typeof projectId !== "string" || !(await acp.ownsProjectOrSpace(owner, projectId)))
					return void res.status(404).json({ error: "project-not-found" });
				return void res.json(await conversations.readAll(owner, projectId));
			}
			res.json(await conversations.readAll(owner, null));
		}),
	);

	// POST /conversations/mute {ids, muted} — silence (or not) the topics named,
	// one statement. {done, skipped: [{id, reasons: ["not-found"]}]}
	router.post(
		"/conversations/mute",
		ownerRoute(async (owner, req, res) => {
			const body = (req.body ?? {}) as { ids?: unknown; muted?: unknown };
			res.json(await conversations.muteMany(owner, body.ids, body.muted));
		}),
	);

	// GET /conversations/:id/encargos — the Manager's requests sent from this
	// conversation of the personal space (8C §4.7): the cards of T, oldest
	// first. The person's only; any other conversation is the same 404.
	router.get(
		"/conversations/:id/encargos",
		ownerRoute(async (owner, req, res) => {
			const rows = await acp.encargosOf(owner, req.params.id);
			if (!rows) return void res.status(404).json({ error: "conversation-not-found" });
			// 8C.1: its drafts and its joint waits (the line over a request's cards).
			res.json({
				encargos: rows,
				drafts: await acp.draftsOf(owner, req.params.id),
				waits: (await new EncargoWaits(acp).ofConversation(owner, req.params.id)).map(
					encargoWaitView,
				),
			});
		}),
	);

	// POST /conversations/:id/encargos/wake {rootId} — «Consolidar ahora» (8C.1
	// §3.3): closes that request's joint wait with what there is and wakes the
	// Manager now. The person's only. Twice: the same closed wait, one wake-up.
	router.post(
		"/conversations/:id/encargos/wake",
		ownerRoute(async (owner, req, res) => {
			const rootId = Number(req.body?.rootId);
			if (!Number.isSafeInteger(rootId) || rootId < 1)
				return void res.status(400).json({ error: "bad-root" });
			const w = await new EncargoWaits(acp).consolidate(owner, req.params.id, rootId);
			if (!w) return void res.status(404).json({ error: "wait-not-found" });
			res.json({ wait: encargoWaitView(w) });
		}),
	);

	// POST /encargos/:id/confirm | /encargos/:id/discard — the person's «Enviar»
	// and «Descartar» on a draft of an execution request (8C.1 §2.3). Nobody
	// else: the Manager wrote it and may not send it.
	router.post(
		"/encargos/:id/confirm",
		ownerRoute(async (owner, req, res) => {
			const id = Number(req.params.id);
			if (!Number.isSafeInteger(id) || id < 1)
				return void res.status(404).json({ error: "draft-not-found" });
			const r = await confirmDraft({ acp, conversations }, owner, id);
			res.status(r.status).json(r.body);
		}),
	);
	router.post(
		"/encargos/:id/discard",
		ownerRoute(async (owner, req, res) => {
			const id = Number(req.params.id);
			const d = Number.isSafeInteger(id) ? await acp.draft(owner, id) : null;
			if (!d) return void res.status(404).json({ error: "draft-not-found" });
			if (await acp.discardDraft(owner, id))
				return void res.json({ draft: await acp.draft(owner, id) });
			const now = await acp.draft(owner, id);
			if (now?.state === "discarded" || now?.state === "replaced")
				return void res.json({ draft: now });
			res.status(409).json({ error: "draft-not-live", state: now?.state ?? d.state });
		}),
	);

	// POST /conversations/:id/archive — idempotent; no new post from the person
	// after it. 409 `in-use` {reasons} while something of it is in course.
	router.post(
		"/conversations/:id/archive",
		ownerRoute(async (owner, req, res) => {
			res.json(conversationView(await conversations.archive(owner, req.params.id)));
		}),
	);

	// DELETE /conversations/:id — deletes an ARCHIVED topic for good, with its
	// messages and their questions (conversations.ts `remove`): 409
	// `not-archived`, 409 `in-use` {reasons}. The person only.
	router.delete(
		"/conversations/:id",
		ownerRoute(async (owner, req, res) => {
			await conversations.remove(owner, req.params.id);
			res.status(204).end();
		}),
	);

	// DELETE /projects/:pid/archive — empties the project's previous Project
	// Chat (its messages without a topic); what is in course stays. {deleted, kept}
	router.delete(
		"/projects/:pid/archive",
		ownerRoute(async (owner, req, res) => {
			if (!(await acp.ownsProjectOrSpace(owner, req.params.pid)))
				return void res.status(404).json({ error: "project-not-found" });
			res.json(await conversations.emptyArchive(owner, { projectId: req.params.pid }));
		}),
	);

	// DELETE /agents/:name/archive — empties the agent's individual chat
	// history: its direct messages (no project, no topic), with the person and
	// with other agents; what is in course stays. {deleted, kept}
	router.delete(
		"/agents/:name/archive",
		ownerRoute(async (owner, req, res) => {
			const agent = await acp.byName(owner, req.params.name);
			if (!agent) return void res.status(404).json({ error: "not-found" });
			res.json(await conversations.emptyArchive(owner, { agent: agent.name }));
		}),
	);

	// POST /conversations/:id/mute · /unmute — its results leave the inbox's
	// unseen results; questions and interruptions are never muted.
	for (const [verb, muted] of [
		["mute", true],
		["unmute", false],
	] as const)
		router.post(
			`/conversations/:id/${verb}`,
			ownerRoute(async (owner, req, res) => {
				res.json(conversationView(await conversations.mute(owner, req.params.id, muted)));
			}),
		);

	// POST /conversations/:id/read {at} — the newest event time the client has
	// shown (conversations.ts); only advances.
	router.post(
		"/conversations/:id/read",
		ownerRoute(async (owner, req, res) => {
			const at = (req.body as { at?: unknown } | undefined)?.at;
			res.json(conversationView(await conversations.read(owner, req.params.id, at)));
		}),
	);

	// GET /conversations/:id/feed[?before=|?around=|?after=] — one topic: a
	// page of its messages (the newest, older than `before`, centred on a
	// message — a link to it, #147 — or the one after an id), the questions
	// asked while working on them, which of them the person saved (`saved`:
	// ids), the project's agents with their state and activity. `around`/`after` add `page:
	// {older, newer}`: whether the topic goes on past it (before / after).
	router.get(
		"/conversations/:id/feed",
		ownerRoute(async (owner, req, res) => {
			const at = (k: "around" | "after") => {
				if (req.query[k] === undefined) return undefined;
				const n = Number(req.query[k]);
				return Number.isInteger(n) && n > 0 ? n : null;
			};
			const around = at("around");
			const after = at("after");
			const given = [req.query.before, around, after].filter((v) => v !== undefined);
			if (around === null || after === null || given.length > 1)
				return void res.status(400).json({ error: "invalid-page" });
			const conv = await conversations.get(owner, req.params.id);
			if (!conv) return void res.status(404).json({ error: "conversation-not-found" });
			const [all, loads, page, summary] = await Promise.all([
				acp.list(owner),
				acp.loads(owner),
				around !== undefined
					? acp.messagesAt(owner, conv.id, { around })
					: after !== undefined
						? acp.messagesAt(owner, conv.id, { after })
						: acp.messages(owner, { conversation: conv.id }, beforeOf(req)),
				conversations.summary(owner, conv.id),
			]);
			const messages = Array.isArray(page) ? page : page.messages;
			const agents = all.filter((a) => a.project_id === conv.project_id);
			const ids = messages.map((m) => m.id);
			res.json({
				conversation: conversationView(summary ?? conv),
				agents: agents.map((a) => agentView(a, loads)),
				questions: await acp.questionsOfPage(owner, ids),
				saved: await search.savedOf(owner, ids),
				...(Array.isArray(page) ? {} : { page: { older: page.older, newer: page.newer } }),
				maxMessageBytes: acp.config.maxMessageBytes,
				messages,
				activity: Object.fromEntries(agents.map((a) => [a.name, acp.activitySince(a.agent_id)])),
				activitySeq: acp.currentActivitySeq,
			});
		}),
	);

	// ── Metrics (#148, owner) ───────────────────────────────────────────────

	// GET /metrics?window=24h|7d|30d[&project=<pid>][&tz=<min east of UTC>]
	// — per agent, over the messages finished in the window: finished /
	// failed / uncertain, wait and duration (p50/max), busy time, reported
	// tokens; per local day on 7d/30d. acp/metrics.ts has the contract.
	const metricsLimit = perCaller(METRICS_PER_MINUTE, "metrics");
	router.get(
		"/metrics",
		metricsLimit,
		ownerRoute(async (owner, req, res) => {
			const window = req.query.window ?? "7d";
			if (!isWindow(window)) return void res.status(400).json({ error: "invalid-window" });
			const project = req.query.project;
			if (project !== undefined && (typeof project !== "string" || project.length > 64))
				return void res.status(400).json({ error: "invalid-project" });
			if (project && !(await acp.ownsProjectOrSpace(owner, project)))
				return void res.status(404).json({ error: "project-not-found" });
			const tzRaw = req.query.tz;
			const tz = tzRaw === undefined ? 0 : Number(tzRaw);
			if (
				(tzRaw !== undefined && (typeof tzRaw !== "string" || !/^-?\d{1,3}$/.test(tzRaw))) ||
				!Number.isInteger(tz) ||
				tz < TZ_MIN ||
				tz > TZ_MAX
			)
				return void res.status(400).json({ error: "invalid-tz" });
			res.json(await metrics.forOwner(owner, window, { projectId: project || undefined, tz }));
		}),
	);

	// ── Search, saved messages, pinned topics (#147, owner) ─────────────────

	// Typing searches: the client waits 250 ms, this bounds a runaway one.
	const searchLimit = perCaller(SEARCHES_PER_MINUTE, "search");
	/** `q` (2–200 chars), or null when refused (answered). */
	const queryOf = (req: Request, res: Response): string | null => {
		const q = req.query.q;
		if (typeof q !== "string" || q.trim().length < QUERY_MIN || q.length > QUERY_MAX) {
			res.status(400).json({ error: "invalid-query" });
			return null;
		}
		return q;
	};

	// GET /search?q=[&projectId=][&archived=1][&knowledgeAll=1] — every group's first page:
	// {topics, tasks, knowledge, messages, files}, each {items, total, next} (messages
	// also `totalCapped`). GET /search?…&type=<group>&cursor=<next>[&limit=]
	// — that group's next page ("Ver N más"). acp/search.ts has the contract.
	router.get(
		"/search",
		searchLimit,
		ownerRoute(async (owner, req, res) => {
			const q = queryOf(req, res);
			if (q === null) return;
			const projectId = req.query.projectId;
			if (
				projectId !== undefined &&
				projectId !== "" &&
				(typeof projectId !== "string" || projectId.length > 64)
			)
				return void res.status(400).json({ error: "invalid-scope" });
			const archived = req.query.archived;
			if (archived !== undefined && archived !== "1" && archived !== "0")
				return void res.status(400).json({ error: "invalid-scope" });
			const scope = {
				...(projectId ? { projectId: projectId as string } : {}),
				archived: archived === "1",
				knowledgeAll: req.query.knowledgeAll === "1",
			};
			const type = req.query.type;
			if (type === undefined) return void res.json(await search.searchAll(owner, q, scope));
			const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
			if (
				!GROUPS.includes(type as Group) ||
				typeof req.query.cursor !== "string" ||
				!Number.isInteger(limit) ||
				limit < 1 ||
				limit > MORE_PAGE_MAX
			)
				return void res.status(400).json({ error: "invalid-page" });
			res.json(await search.searchGroup(owner, q, scope, type as Group, req.query.cursor, limit));
		}),
	);

	// GET /conversations/:id/search?q= — the topic's search bar: the ids that
	// match, oldest first {ids, total, truncated} (at most the newest 500).
	router.get(
		"/conversations/:id/search",
		searchLimit,
		ownerRoute(async (owner, req, res) => {
			const q = queryOf(req, res);
			if (q === null) return;
			const conv = await conversations.get(owner, req.params.id);
			if (!conv) return void res.status(404).json({ error: "conversation-not-found" });
			res.json(await search.inTopic(owner, conv.id, q));
		}),
	);

	// PUT|DELETE /messages/:id/saved — idempotent. PUT: 201 saved, 200 already
	// was, 404 a message that is not the owner's. DELETE: 204, also for a
	// message deleted since (removing it from the list).
	const messageIdOf = (req: Request, res: Response): number | null => {
		const id = Number(req.params.id);
		if (!Number.isInteger(id) || id <= 0) {
			res.status(400).json({ error: "invalid-id" });
			return null;
		}
		return id;
	};
	router.put(
		"/messages/:id/saved",
		ownerRoute(async (owner, req, res) => {
			const id = messageIdOf(req, res);
			if (id === null) return;
			const r = await search.save(owner, id);
			res.status(r.created ? 201 : 200).json({ messageId: id, saved: true });
		}),
	);
	router.delete(
		"/messages/:id/saved",
		ownerRoute(async (owner, req, res) => {
			const id = messageIdOf(req, res);
			if (id === null) return;
			await search.unsave(owner, id);
			res.status(204).end();
		}),
	);

	// GET /saved[?projectId=][&before=<next>] — most recently saved first:
	// {items: [{messageId, savedAt, …, exists}], next}.
	router.get(
		"/saved",
		ownerRoute(async (owner, req, res) => {
			const b = req.query.before;
			const p = req.query.projectId;
			if (
				(b !== undefined && typeof b !== "string") ||
				(p !== undefined && (typeof p !== "string" || p.length > 64))
			)
				return void res.status(400).json({ error: "invalid-page" });
			res.json(
				await search.saved(
					owner,
					(p as string | undefined) || null,
					(b as string | undefined) ?? null,
				),
			);
		}),
	);

	// POST /conversations/:id/pin · /unpin — first in the rail, in pin order
	// (`pinnedAt`); idempotent; an archived topic is 409 conversation-archived.
	for (const [verb, pinned] of [
		["pin", true],
		["unpin", false],
	] as const)
		router.post(
			`/conversations/:id/${verb}`,
			ownerRoute(async (owner, req, res) => {
				res.json(conversationView(await conversations.pin(owner, req.params.id, pinned)));
			}),
		);

	// GET /inbox — every project's pending attention (conversations.ts `inbox`).
	router.get(
		"/inbox",
		ownerRoute(async (owner, _req, res) => {
			const [inbox, automation] = await Promise.all([
				conversations.inbox(owner),
				waits.inbox(owner),
			]);
			// From 5C they count in the badge, like interruptions (UX B3): held
			// results, expired deploys and unreadable projects.
			const pending = automation.unreadable.length + automation.held.length;
			res.json({
				...inbox,
				count: inbox.count + pending,
				automation,
				totals: { ...inbox.totals, automation: pending },
			});
		}),
	);

	// POST /agents/:name/login {methodId} — "Conectar cuenta": opens a terminal
	// tab in the agent's session running the adapter's own login command. The
	// person completes the official flow there; the runner notices the new
	// credentials and restarts its adapter by itself.
	router.post(
		"/agents/:name/login",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const agent = await acp.byName(owner, req.params.name);
			if (!agent) return void res.status(404).json({ error: "not-found" });
			const methodId = String((req.body as { methodId?: unknown })?.methodId ?? "");
			const r = await acp.startLogin(agent, methodId).catch((err: Error) => {
				logger.warn(`[acp] login tab for @${agent.name}: ${err.message}`);
				return "failed" as const;
			});
			if (r === "failed") return void res.status(409).json({ error: "session-not-running" });
			r
				? res.status(201).json({ sessionId: agent.session_id, ...r })
				: res.status(404).json({ error: "unknown-method" });
		}),
	);

	// POST /questions/:id/answer {action: accept|decline|cancel, content?} — the
	// person only (an agent's token is refused: a question to the person is never
	// answered by another agent). A second answer finds nothing open: 409.
	router.post(
		"/questions/:id/answer",
		wrap(async (req, res) => {
			const owner = ownerOnly(res);
			if (!owner) return;
			const { action, content } = (req.body ?? {}) as { action?: unknown; content?: unknown };
			if (action !== "accept" && action !== "decline" && action !== "cancel")
				return void res.status(400).json({ error: "bad-action" });
			if (
				action === "accept" &&
				(typeof content !== "object" || content === null || Array.isArray(content))
			)
				return void res.status(400).json({ error: "content must be an object" });
			const q = await acp.answerQuestion(
				owner,
				Number(req.params.id),
				action === "accept" ? { action, content } : { action },
			);
			if (q) return void res.json(q);
			const cur = await acp.question(owner, Number(req.params.id));
			cur
				? res.status(409).json({ error: "not-open", state: cur.state })
				: res.status(404).json({ error: "not-found" });
		}),
	);

	// ── Shared files (#894 R-C) ───────────────────────────────────────────
	// An agent shares with `st share` while a message of its session runs: the
	// file lands in the store of that message's scope (its project, or the
	// owner's direct bucket) with the message and topic it came from. Read by
	// the owner, or by an agent of the file's project (a direct one: only the
	// agent that shared it); anything else is the same 404 as a missing id.

	const shareLimit = perCaller(
		intFromEnv(process.env, "ACP_SHARE_PER_MINUTE", SHARE_PER_MINUTE),
		"share",
	);
	const sharedReadLimit = perCaller(SHARED_READS_PER_MINUTE, "shared-read");
	const upload = multer({
		storage: multer.diskStorage({
			destination: (_req, _file, cb) => {
				fs.mkdir(shared.tmpDir, { recursive: true })
					.then(() => cb(null, shared.tmpDir))
					.catch((err: Error) => cb(err, ""));
			},
			filename: (_req, _file, cb) => cb(null, `shared-${randomBytes(12).toString("hex")}`),
		}),
		// Browsers send the file name in UTF-8; busboy's default (latin1) turned
		// «grabación.webm» into mojibake before the name was folded.
		defParamCharset: "utf8",
		// One file part named "file", nothing else (busboy trips `parts` on reaching it: 2).
		limits: {
			fileSize: SHARED_UPLOAD_MAX_BYTES,
			files: 1,
			fields: 0,
			parts: 2,
			fieldNameSize: 16,
		},
	}).single("file");
	const sharedId = (req: Request): number | null => {
		const n = Number(req.params.id);
		return Number.isSafeInteger(n) && n > 0 && String(n) === req.params.id ? n : null;
	};

	// POST /shared (multipart, one part `file`) — 201 with the record; the
	// reference for a message is its `ref` (`shared:<id>`).
	router.post(
		"/shared",
		shareLimit,
		wrap(async (req, res) => {
			const c = caller(res);
			// Everything decided before the body is read: a caller that may not
			// share streams nothing to disk.
			let where: Omit<SharePut, "tmpPath" | "originalName">;
			if (c.kind === "agent") {
				const running = await acting(res, c);
				if (!running) return;
				where = {
					ownerUserId: c.agent.owner_user_id,
					projectId: running.project_id,
					messageId: running.id,
					conversationId: running.conversation_id,
					author: { agentId: c.agent.agent_id, name: c.agent.name },
				};
			} else {
				// A multipart POST is a "simple" cross-site request (no preflight)
				// that carries the cookie: this header makes it a preflighted one,
				// which CORS allows only from the app's origins.
				if (req.headers["x-st-upload"] !== "1")
					return void res.status(403).json({ error: "upload-header-required" });
				const q = req.query as Record<string, unknown>;
				let projectId: string | null = null;
				let conversationId: string | null = null;
				if (q.conversationId !== undefined) {
					const conv =
						typeof q.conversationId === "string"
							? await conversations.get(c.userId, q.conversationId)
							: null;
					if (!conv) return void res.status(404).json({ error: "conversation-not-found" });
					if (conv.archived_at)
						return void res.status(409).json({ error: "conversation-archived" });
					if (q.projectId !== undefined && q.projectId !== conv.project_id)
						return void res.status(400).json({ error: "project-mismatch" });
					projectId = conv.project_id;
					conversationId = conv.id;
				} else if (q.projectId !== undefined) {
					if (
						typeof q.projectId !== "string" ||
						!(await acp.ownsProjectOrSpace(c.userId, q.projectId))
					)
						return void res.status(404).json({ error: "project-not-found" });
					projectId = q.projectId;
				}
				where = {
					ownerUserId: c.userId,
					projectId,
					messageId: null,
					conversationId,
					author: null,
				};
			}
			const err = await new Promise<unknown>((resolve) => upload(req, res, resolve));
			const file = req.file;
			if (err || !file) {
				if (file) await fs.unlink(file.path).catch(() => undefined);
				if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE")
					return void res
						.status(413)
						.json({ error: "too-large", maxBytes: SHARED_UPLOAD_MAX_BYTES });
				return void res.status(400).json({ error: "bad-upload" });
			}
			const row = await shared.put({
				...where,
				tmpPath: file.path,
				originalName: file.originalname,
			});
			res.status(201).json(sharedView(row));
		}),
	);

	const readable = async (c: Caller, id: number): Promise<SharedRow | null> => {
		const row = await shared.get(ownerOf(c), id);
		if (!row || c.kind === "owner") return row;
		const projectId = acp.current(c.agent).project_id;
		if (
			row.project_id !== null
				? row.project_id === projectId
				: row.author_agent_id === c.agent.agent_id
		)
			return row;
		// The person's attachment to a message addressed to it (a direct one too).
		return (await shared.attachedTo(row.owner_user_id, c.agent.name, agentSince(c.agent), row.id))
			? row
			: null;
	};

	// GET /shared/:id/meta — the record (`st shared get` names the file by it).
	router.get(
		"/shared/:id/meta",
		sharedReadLimit,
		wrap(async (req, res) => {
			const id = sharedId(req);
			const row = id === null ? null : await readable(caller(res), id);
			if (!row) return void res.status(404).json({ error: "not-found" });
			res.setHeader("Cache-Control", "no-store");
			res.json(sharedView(row));
		}),
	);

	// GET /shared/:id — the content, always as a download: never rendered by
	// the browser on this origin (attachment + nosniff + a sandbox CSP); the
	// frontend fetches it into a blob.
	router.get(
		"/shared/:id",
		sharedReadLimit,
		wrap(async (req, res) => {
			const id = sharedId(req);
			const row = id === null ? null : await readable(caller(res), id);
			if (!row) return void res.status(404).json({ error: "not-found" });
			let fh: FileHandle;
			try {
				fh = await fs.open(
					shared.fileOf(row.sha256),
					fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
				);
			} catch (e) {
				logger.error(
					`[acp] shared #${row.id}: content missing (${(e as NodeJS.ErrnoException).code})`,
				);
				return void res.status(404).json({ error: "content-missing" });
			}
			try {
				const st = await fh.stat();
				if (!st.isFile() || st.size !== row.size) {
					logger.error(`[acp] shared #${row.id}: stored content does not match its record`);
					return void res.status(500).json({ error: "content-mismatch" });
				}
				const text = sharedTypeOf(row.name)?.text === true;
				res.setHeader("Content-Type", text ? `${row.mime}; charset=utf-8` : row.mime);
				res.setHeader("Content-Length", String(row.size));
				res.setHeader("Content-Disposition", `attachment; filename="${row.name}"`);
				res.setHeader("X-Content-Type-Options", "nosniff");
				res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
				res.setHeader("Cache-Control", "private, no-store");
				await pipeline(fh.createReadStream({ autoClose: false }), res);
			} finally {
				await fh.close();
			}
		}),
	);

	// The library's routes: the person only, a project of theirs (archived = the same 404).
	const libraryOwner = async (req: Request, res: Response): Promise<string | null> => {
		const owner = ownerOnly(res);
		if (!owner) return null;
		if (!(await acp.ownsProjectOrSpace(owner, req.params.pid as string))) {
			res.status(404).json({ error: "project-not-found" });
			return null;
		}
		return owner;
	};
	const collectLimit = perCaller(COLLECTS_PER_MINUTE, "shared-collect");

	// GET /projects/:pid/shared[?q&type&author&topic&deleted=1&before&limit] —
	// the project's library, newest first, with the space it uses. `author`
	// is an agent's name or `_me` (the person), `topic` a topic's id or
	// `_none`; neither can be an agent name nor an id.
	router.get(
		"/projects/:pid/shared",
		sharedReadLimit,
		wrap(async (req, res) => {
			const owner = await libraryOwner(req, res);
			if (!owner) return;
			const filter = libraryFilterOf(req.query as Record<string, unknown>);
			if (!filter) return void res.status(400).json({ error: "bad-filter" });
			const n = Number(req.query.limit ?? LIBRARY_PAGE);
			const limit = Number.isInteger(n) && n > 0 ? Math.min(n, LIBRARY_PAGE) : LIBRARY_PAGE;
			res.setHeader("Cache-Control", "no-store");
			res.json(await shared.library(owner, req.params.pid, filter, beforeOf(req), limit));
		}),
	);

	// GET /projects/:pid/shared/facets — what the filters can offer.
	router.get(
		"/projects/:pid/shared/facets",
		sharedReadLimit,
		wrap(async (req, res) => {
			const owner = await libraryOwner(req, res);
			if (!owner) return;
			res.setHeader("Cache-Control", "no-store");
			res.json(await shared.facets(owner, req.params.pid));
		}),
	);

	// POST /projects/:pid/shared/delete|restore|purge {ids} — a batch:
	// {done, skipped: [{id, reason}]}. Deletion is logical (restorable for
	// `retentionDays`); the collection frees the content. `purge` («Eliminar
	// definitivamente», #147): only rows already deleted, dropped now with
	// their content freed as the collection does (`purgeMany`), plus
	// {freedBytes, pendingBytes}; a content less than an hour old keeps its
	// row (`too-recent`, `retryAfter`).
	for (const verb of ["delete", "restore", "purge"] as const)
		router.post(
			`/projects/:pid/shared/${verb}`,
			// A purge walks and unlinks files, as «Liberar espacio».
			verb === "purge"
				? collectLimit
				: (_req: Request, _res: Response, next: NextFunction) => next(),
			wrap(async (req, res) => {
				const owner = await libraryOwner(req, res);
				if (!owner) return;
				const raw = (req.body as { ids?: unknown } | undefined)?.ids;
				if (
					!Array.isArray(raw) ||
					raw.length === 0 ||
					raw.length > SHARED_BATCH_MAX ||
					!raw.every((x) => Number.isSafeInteger(x) && (x as number) > 0)
				)
					return void res.status(400).json({ error: "bad-ids", max: SHARED_BATCH_MAX });
				const ids = [...new Set(raw as number[])];
				res.json(
					verb === "delete"
						? await shared.deleteMany(owner, req.params.pid, ids)
						: verb === "restore"
							? await shared.restoreMany(owner, req.params.pid, ids)
							: await shared.purgeMany(owner, req.params.pid, ids),
				);
			}),
		);

	// GET /projects/:pid/shared/collect?dryRun=1 — what «Liberar espacio» would
	// free; POST — frees it and answers what it really freed. `files` = the
	// expired deleted rows dropped, `bytes` = the content freed (none that
	// another row, of any project, still names). Never automatic.
	router.get(
		"/projects/:pid/shared/collect",
		collectLimit,
		wrap(async (req, res) => {
			const owner = await libraryOwner(req, res);
			if (!owner) return;
			if (req.query.dryRun !== "1") return void res.status(400).json({ error: "dry-run-only" });
			const r = await shared.collect({
				retainDays: shared.retainDays,
				write: false,
				scope: { ownerUserId: owner, projectId: req.params.pid },
			});
			res.setHeader("Cache-Control", "no-store");
			res.json({ files: r.rowsDropped, bytes: r.bytesRemoved });
		}),
	);
	router.post(
		"/projects/:pid/shared/collect",
		collectLimit,
		wrap(async (req, res) => {
			const owner = await libraryOwner(req, res);
			if (!owner) return;
			const r = await shared.collect({
				retainDays: shared.retainDays,
				write: true,
				scope: { ownerUserId: owner, projectId: req.params.pid },
			});
			logger.info(
				`[acp] shared collected in project ${req.params.pid}: ${r.rowsDropped} row(s), ${r.filesRemoved} file(s), ${r.bytesRemoved} bytes`,
			);
			res.json({ files: r.rowsDropped, bytes: r.bytesRemoved });
		}),
	);

	// ── Runner (agent token) ──────────────────────────────────────────────

	router.get(
		"/runner/running",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const slot = slotOf(req);
			if (slot === null) return void res.status(400).json({ error: "bad-slot" });
			const msg = await acp.runningInSlot(agent, slot);
			msg ? res.json(await withContext(agent, msg)) : res.status(204).end();
		}),
	);

	router.post(
		"/runner/claim",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const slot = slotOf(req);
			if (slot === null) return void res.status(400).json({ error: "bad-slot" });
			// The slot's runner is alive and asking: no probe on its behalf (#375).
			res.once("close", acp.claimInFlight(agent, slot));
			// `context`: the slot holds that work's session open (processes the
			// agent left running there) and can take only its messages.
			const only = (req.body as { context?: unknown } | undefined)?.context;
			if (
				only !== undefined &&
				only !== null &&
				(typeof only !== "string" || !CONTEXT_RE.test(only))
			)
				return void res.status(400).json({ error: "bad-context" });
			// `open`: the work whose ACP session this slot holds (sent now and then).
			// No longer active ⇒ told to close it — the runner does, idle and with no
			// open task (a process it left wins: the session stays).
			const open = (req.body as { open?: unknown } | undefined)?.open;
			// `conversation`: the same for the conversation whose session it holds
			// with processes in it; null = the session of no conversation.
			const body = (req.body ?? {}) as { conversation?: unknown };
			const keepConv = "conversation" in body ? body.conversation : undefined;
			if (
				keepConv !== undefined &&
				keepConv !== null &&
				(typeof keepConv !== "string" || !/^[0-9a-f-]{36}$/.test(keepConv))
			)
				return void res.status(400).json({ error: "bad-conversation" });
			// The restriction IS the report of a slot held by a live process.
			const held =
				typeof only === "string"
					? { conversationId: null, work: only, since: "" }
					: keepConv !== undefined
						? { conversationId: keepConv as string | null, work: null, since: "" }
						: null;
			acp.setHeld(agent, slot, held);
			// A runner that outlived a backend upgrade asks before it looks at its own
			// file: before 4.5 it would open the session without its credential (slot
			// 2) or with the runner's (slot 1), and whatever the agent's `st` did would
			// be refused. It gets nothing: told "no work" without `X-ST-Waited`, it
			// looks again in 2 s, finds the new file and hands over.
			if ((req.body as { contract?: unknown } | undefined)?.contract !== RUNNER_CONTRACT) {
				acp.touch(agent.agent_id);
				return void res.status(204).end();
			}
			const onlyKey =
				held && sessionKey({ context: held.work, conversation_id: held.conversationId });
			const claim = () => acp.claim(agent, slot, onlyKey);
			// What this answer tells the runner besides a message: a change ends the
			// wait. Read with the mark, before the first claim: a change in between
			// (a work closed while this request came in) must not be taken as the start.
			const told = () => {
				const a = acp.current(agent);
				return JSON.stringify([a.model, a.effort, a.max_concurrency, acp.closedWorks(a.agent_id)]);
			};
			const before = told();
			let mark = acp.wakeMark();
			let msg = await claim();
			const running = msg ? null : await acp.runningInSlot(agent, slot);
			// `wait: true` (an idle runner): hold the answer until it claims something,
			// claiming again whenever something may be claimable by it
			// (AcpAgents.waitForWork) — not when the time just ran out: the runner's next claim is that check. A runner
			// that went away meanwhile gets nothing claimed for it.
			// The work whose session it holds is no longer active (closed before this
			// claim came in, #507): told at once, not after the wait.
			const closedOpen = async () =>
				typeof open === "string" &&
				CONTEXT_RE.test(open) &&
				(await works.get(agent.owner_user_id, open))?.state !== "active";
			if (
				!msg &&
				!running &&
				(req.body as { wait?: unknown } | undefined)?.wait === true &&
				!(await closedOpen())
			) {
				const gone = new AbortController();
				res.on("close", () => gone.abort());
				const end = Date.now() + CLAIM_WAIT_MS;
				// A claim that lost (another slot took the place) waits on in this same
				// request: the round trip would leave it behind the slots that just ended.
				while (!msg && told() === before) {
					const left = end - Date.now();
					if (left <= 0 || !(await acp.waitForWork(agent, slot, mark, left, gone.signal))) break;
					if (gone.signal.aborted) return;
					mark = acp.wakeMark();
					msg = await claim();
				}
				if (gone.signal.aborted && !msg) return;
				// Not at shutdown: a runner claims again at once after a wait that ran,
				// and this one did not (it would loop as fast as the backend answers).
				if (!acp.waitingStopped) res.setHeader("X-ST-Waited", "1");
			}
			// Nothing read before the wait is used after it: what the answer says about
			// the agent and its work is read here, once, for all three answers. The
			// model and effort come from the agent's current row (setModelEffort
			// updates it and publishes {type:"agents"}, which ends the wait), so a change
			// made while the claim waited reaches the runner with this very answer and
			// it switches while idle, before the next message.
			const now = acp.current(agent);
			res.setHeader("X-ST-Model", now.model ?? acp.config.defaultModel);
			res.setHeader("X-ST-Effort", now.effort ?? "default");
			// 8B (ajustes §2, §9.6): the profile the runner must apply, from the row on
			// every claim (nothing of it in the runner's memory), and the context epoch
			// past which it opens new sessions («Reiniciar contexto»).
			res.setHeader("X-ST-Profile", now.profile);
			res.setHeader("X-ST-Connectors", connectorsOf(now));
			// A slot past a lowered cap claims nothing more, and any slot may take its
			// key: it closes whatever session it keeps (idle, with no open task).
			if (slot > now.max_concurrency) res.setHeader("X-ST-Release", "*");
			else if (typeof open === "string" && (await closedOpen()))
				res.setHeader("X-ST-Release", open);
			if (msg) return void res.json(await runnerMessage(agent, now, msg));
			if (running) return void res.status(409).json({ error: "running", id: running.id });
			res.status(204).end();
		}),
	);

	// An interrupted run: `uncertain`, with its report's message already running in its place.
	router.post(
		"/runner/messages/:id/interrupted",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const slot = slotOf(req);
			const { note, body } = (req.body ?? {}) as { note?: unknown; body?: unknown };
			if (slot === null) return void res.status(400).json({ error: "bad-slot" });
			if (typeof note !== "string" || typeof body !== "string" || !body)
				return void res.status(400).json({ error: "bad-report" });
			const msg = await acp.interrupt(agent, Number(req.params.id), slot, note, body);
			if (!msg) return void res.status(409).json({ error: "not-running" });
			// The report opens its session here, not through a claim: it needs the
			// same profile and epoch a claim gives (ajustes §2, §9.6).
			const now = acp.current(agent);
			res.setHeader("X-ST-Profile", now.profile);
			res.setHeader("X-ST-Connectors", connectorsOf(now));
			res.json(await runnerMessage(agent, now, msg));
		}),
	);

	router.post(
		"/runner/messages/:id/result",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const s = (req.body ?? {}) as {
				state?: string;
				text?: string | null;
				stopReason?: string | null;
				note?: string | null;
				usage?: unknown;
				attempt?: unknown;
			};
			if (s.state !== "done" && s.state !== "failed" && s.state !== "uncertain")
				return void res.status(400).json({ error: "bad-state" });
			if (!isAttempt(s.attempt)) return void res.status(400).json({ error: "bad-attempt" });
			const msg = await acp.settle(agent, Number(req.params.id), s.attempt, {
				...s,
				state: s.state,
			});
			msg ? res.json(msg) : res.status(409).json({ error: "not-running" });
		}),
	);

	router.post(
		"/runner/messages/:id/release",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const { note, open, attempt } = (req.body ?? {}) as {
				note?: unknown;
				open?: unknown;
				attempt?: unknown;
			};
			if (!isAttempt(attempt)) return void res.status(400).json({ error: "bad-attempt" });
			const msg = await acp.release(
				agent,
				Number(req.params.id),
				attempt,
				// The runner's note may carry the adapter's error text (#892).
				(await redactorFor(agent.owner_user_id))(String(note ?? "released")),
				open === true,
			);
			msg ? res.json(msg) : res.status(409).json({ error: "not-running" });
		}),
	);

	// POST /runner/messages/:id/context {reason: new|resume|compaction} — the
	// [st-contexto] block for the prompt of a message of this agent that is
	// running (acp/contextBlock.ts): built now from what the backend knows,
	// recorded on the message (what that session was given) and answered
	// {text}; null when there is nothing to say (no task and no work).
	router.post(
		"/runner/messages/:id/context",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const reason = (req.body as { reason?: unknown } | undefined)?.reason;
			if (!CONTEXT_REASONS.includes(reason as ContextReason))
				return void res.status(400).json({ error: "bad-reason" });
			const owner = agent.owner_user_id;
			const msg = await acp.message(owner, Number(req.params.id));
			if (!msg || msg.to_id !== agent.name || msg.state !== "running")
				return void res.status(409).json({ error: "not-running" });
			// Knowledge from the agent's own project (its credential's) and the global one.
			const project = acp.current(agent).project_id ?? null;
			const [task, work, offered] = await Promise.all([
				msg.task_id === null ? null : tasks.contextFacts(owner, msg.task_id),
				msg.context === null ? null : works.get(owner, msg.context),
				project === null ? [] : knowledge.offerFor(owner, project, msg.task_id),
			]);
			const text = renderContextBlock(
				{
					messageId: msg.id,
					task,
					work: work
						? { id: work.id, branch: work.branch, baseSha: work.base_sha, state: work.state }
						: null,
					knowledge: offered,
				},
				reason as ContextReason,
			);
			if (text) {
				await acp.recordContextBlock(agent, msg.id, text);
				await knowledge.recordOffers(
					owner,
					msg.id,
					agent.name,
					msg.task_id,
					offered.map((k) => k.id),
				);
			}
			res.json({ text });
		}),
	);

	// Questions from the runner's side: register one, wait for its answer, close it.
	// What the adapter reported after the runner asked it for a model.
	router.post(
		"/runner/model",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			await acp.setModelApplied(agent, req.body);
			res.status(204).end();
		}),
	);

	// The shared skills the runner installed when it (and its adapter) started.
	router.post(
		"/runner/skills",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			await acp.setSkillsApplied(agent, req.body);
			res.status(204).end();
		}),
	);

	// The main checkout's last sync check (#1706): what its runner reported.
	router.post(
		"/runner/checkout",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			await acp.setCheckout(agent, req.body);
			res.status(204).end();
		}),
	);

	// What the adapter reported after the runner applied the effort.
	router.post(
		"/runner/effort",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			await acp.setEffortApplied(agent, req.body);
			res.status(204).end();
		}),
	);

	router.post(
		"/runner/auth-methods",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			acp.setLoginMethods(agent, (req.body as { methods?: unknown })?.methods);
			res.status(204).end();
		}),
	);

	router.post(
		"/runner/questions",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const { messageId, request } = (req.body ?? {}) as { messageId?: unknown; request?: unknown };
			if (typeof request !== "object" || request === null)
				return void res.status(400).json({ error: "request must be an object" });
			res
				.status(201)
				.json(
					await acp.openQuestion(agent, typeof messageId === "number" ? messageId : null, request),
				);
		}),
	);

	router.get(
		"/runner/questions/:id",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const q = await acp.runnerQuestion(agent, Number(req.params.id));
			q ? res.json(q) : res.status(404).json({ error: "not-found" });
		}),
	);

	router.post(
		"/runner/questions/:id/:to(delivered|withdrawn)",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const q = await acp.closeQuestion(
				agent,
				Number(req.params.id),
				req.params.to as "delivered" | "withdrawn",
			);
			q ? res.json(q) : res.status(409).json({ error: "not-closable" });
		}),
	);

	router.post(
		"/runner/questions-orphan",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const note = (await redactorFor(agent.owner_user_id))(
				String((req.body as { note?: unknown })?.note ?? "the agent restarted"),
			);
			const slot = slotOf(req);
			if (slot === null) return void res.status(400).json({ error: "bad-slot" });
			res.json(await acp.orphanQuestions(agent, note, slot));
		}),
	);

	router.post(
		"/runner/activity",
		wrap(async (req, res) => {
			const agent = runnerOnly(res);
			if (!agent) return;
			const events = (req.body as { events?: unknown })?.events;
			if (!Array.isArray(events))
				return void res.status(400).json({ error: "events must be an array" });
			// Redacted before it is kept or reaches /ws/acp (#892).
			const redact = await redactorFor(agent.owner_user_id);
			acp.pushActivity(
				agent,
				events
					.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
					.map((e) => redactDeep(redact, e)),
			);
			res.status(204).end();
		}),
	);

	return router;
}
