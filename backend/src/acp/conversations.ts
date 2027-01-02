/**
 * acp/conversations.ts — conversations (v27): the topics of a project. The
 * project's agents are a shared team: any of them takes part in any topic by
 * being addressed — there is no membership. A conversation holds the person's
 * messages posted in it and everything they set off (consults, replies,
 * questions, recovery reports: acp/agents.ts copies `conversation_id` along).
 *
 * Owner-only; a foreign or missing conversation is the same 404. A creation is
 * idempotent by the client's `clientRequestId`, like a project's
 * (projects/directory.ts): a retry never creates a second topic, and an answer
 * that does not prove the outcome is resolved by reading the record back.
 *
 * READ STATE is a time, not a message id. The result of a person's message is
 * written on that same row when the agent finishes (`finished_at`), long after
 * its id was shown: an id marker would count it as seen the moment the person
 * sent it. So a row's "event time" is its `finished_at` for a person's message
 * that ended `done` with a result, its `created_at` for anything else, and
 * `read_at` is the newest event time the person's client has shown. It only
 * advances, and only on an explicit POST from the client — never on an event.
 */

import { createHash, randomUUID } from "node:crypto";
import { DbStatementError, dbQuery } from "../db.js";
import { logger } from "../logger.js";
import type { AcpConversation } from "../wire.js";
import type { AcpAgents, MessageRow, QuestionRow } from "./agents.js";
import { budgetWarn, budgetWarnSql } from "./budgets.js";
import { AcpRefusal } from "./refusal.js";

const TITLE_MAX = 120;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The shape every time column has (strftime '%Y-%m-%dT%H:%M:%fZ').
const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching controls is the point
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** Rows of each inbox section at most (the counter is the length of the first). */
const INBOX_MAX = 200;

/**
 * "Unseen" for a message row `m` of conversation `c` (see the header) is two
 * disjoint cases (by `from_id`), each written with its time range first so it
 * reads by the v28 indexes from `read_at` on — a topic already read reads ≈ 0
 * rows, not its whole history (these run on every change).
 */
// Not the notice of a cancelled request (any reply to it since): nothing
// happened that the person has to see. Nor a continuation (6B, ux-detalle
// §4.1): an agent going on by itself is no news — what it then says is.
const UNSEEN_OTHERS = `m.created_at > COALESCE(c.read_at, '') AND m.from_id != 'owner'
	AND (m.kind = 'request' OR NOT EXISTS (SELECT 1 FROM agent_messages o WHERE o.id = m.reply_to
		AND o.owner_user_id = m.owner_user_id AND o.cancelled_at <= m.created_at))
	AND (m.wait_json IS NULL OR json_extract(m.wait_json, '$.kind') IS NOT 'continuation')
	-- 8D: the digest's «sin novedades» line is no news (rule 6: no bold, no push).
	AND (m.wait_json IS NULL OR json_extract(m.wait_json, '$.outcome') IS NOT 'quiet')`;
const UNSEEN_RESULT = `m.finished_at > COALESCE(c.read_at, '') AND m.from_id = 'owner' AND m.state = 'done' AND m.result_text IS NOT NULL`;
// Exported for the Manager's «temas con novedades que no viste» (acp/changes.ts):
// the same count the person's list shows, read and never written (ajustes §5, M1).
export const UNREAD_SQL = `(SELECT COUNT(*) FROM agent_messages m WHERE m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id AND ${UNSEEN_OTHERS})
	+ (SELECT COUNT(*) FROM agent_messages m WHERE m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id AND ${UNSEEN_RESULT})`;
// CROSS JOIN fixes SQLite's join order: from the few open questions (v28
// index) to their message, never from every message of the topic to its questions.
const NEEDS_ACTION = `(EXISTS (SELECT 1 FROM agent_messages m WHERE m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id
		AND m.state = 'uncertain' AND m.reviewed_at IS NULL)
	OR EXISTS (SELECT 1 FROM agent_questions q CROSS JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
		WHERE q.owner_user_id = c.owner_user_id AND q.state = 'open' AND m.conversation_id = c.id))`;
const SUMMARY = `c.*,
	${UNREAD_SQL} AS unread,
	${NEEDS_ACTION} AS needs_action`;

export class ConversationError extends AcpRefusal {}

export interface ConversationRow {
	id: string;
	owner_user_id: string;
	project_id: string;
	title: string;
	client_request_id: string;
	request_hash: string;
	created_at: string;
	last_activity_at: string;
	archived_at: string | null;
	read_at: string | null;
	recipients: string | null;
	muted_at: string | null;
	/** Pinned by the person (v40): first in the rail, in pin order; archiving clears it. */
	pinned_at: string | null;
	/** A Manager's request opened it (8C, v68): the person's message it came from. */
	origin_root_id: number | null;
	/** Private since (v71, spec-continuidad §8); NULL = not private. */
	private_at: string | null;
}

/**
 * Why a topic cannot be deleted yet (409 `in-use`): something of it is still
 * being worked on, or waits for the person, or names it.
 */
type InUseReason =
	| "message-active"
	| "question-open"
	| "work-open"
	| "task-open"
	| "wait-open"
	| "request-out";

/** Why a topic of a batch was left as it was (`{done, skipped}`). */
type SkipReason = InUseReason | "not-found" | "not-archived" | "retry";

/** `taskIds`: with `task-open`, the topic's open tasks (the oldest `TASK_IDS_MAX`). */
type Skipped = { id: string; reasons: SkipReason[]; taskIds?: number[] };
type BatchResult = { done: string[]; skipped: Skipped[] };

const TASK_IDS_MAX = 5;
// The open tasks that hold topic `c` (`task-open`), as a JSON array, in the reasons' own SELECT.
const OPEN_TASK_IDS = `(SELECT json_group_array(id) FROM (SELECT t.id FROM tasks t
	WHERE t.owner_user_id = c.owner_user_id AND t.project_id = c.project_id
	AND t.status != 'done' AND t.conversation_id = c.id ORDER BY t.id LIMIT ${TASK_IDS_MAX}))`;

/** Most ids one batch call takes (a page of topics, with room). */
export const BATCH_MAX = 500;

/**
 * What keeps topic `c` in use, one EXISTS per reason, correlated by the
 * topic (`c.owner_user_id`, `c.id`, `c.project_id`): the same expressions
 * guard the statements of a batch and give the reasons of what it skipped.
 * CROSS JOIN fixes the order from the few open questions to their message.
 */
const BUSY: Record<InUseReason, string> = {
	"message-active": `EXISTS (SELECT 1 FROM agent_messages a WHERE a.owner_user_id = c.owner_user_id AND a.conversation_id = c.id
		AND a.state IN ('pending', 'running'))`,
	"question-open": `EXISTS (SELECT 1 FROM agent_questions q CROSS JOIN agent_messages a ON a.id = q.message_id AND a.owner_user_id = q.owner_user_id
		WHERE q.owner_user_id = c.owner_user_id AND q.state IN ('open', 'answered') AND a.conversation_id = c.id)`,
	"work-open": `EXISTS (SELECT 1 FROM agent_works w WHERE w.owner_user_id = c.owner_user_id AND w.conversation_id = c.id
		AND w.state != 'cleaned')`,
	"task-open": `EXISTS (SELECT 1 FROM tasks t WHERE t.owner_user_id = c.owner_user_id AND t.project_id = c.project_id
		AND t.status != 'done' AND t.conversation_id = c.id)`,
	// An external wait declared in the topic: open, or closed with its result
	// still to deliver (`deliverPending`) — the delivery is written into the
	// wait's conversation, so an archived or deleted topic would get it where
	// nobody sees it (#345). Open waits have delivery NULL as well (v48's index).
	"wait-open": `EXISTS (SELECT 1 FROM external_waits w INDEXED BY idx_external_waits_conv_undelivered
		WHERE w.owner_user_id = c.owner_user_id AND w.conversation_id = c.id AND w.delivery IS NULL
		AND w.state IN ('open', 'met', 'expired'))`,
	// A Manager's request sent from this topic (T) to a project's topic, not
	// finished: its reply or notice is written back here (v68), so the topic
	// must still exist when it lands.
	"request-out": `EXISTS (SELECT 1 FROM agent_messages a WHERE a.owner_user_id = c.owner_user_id AND a.reply_conversation_id = c.id
		AND a.state IN ('pending', 'running'))`,
};
const REASONS = Object.keys(BUSY) as InUseReason[];
const FREE = `NOT (${REASONS.map((k) => BUSY[k]).join(" OR ")})`;
// A topic of an archived project is the same 404 as a missing one (`get`).
const LIVE_PROJECT = `EXISTS (SELECT 1 FROM projects p WHERE p.project_id = c.project_id
	AND p.owner_user_id = c.owner_user_id AND p.archived_at IS NULL)`;
// The owner's topics named by the batch (`?` owner, `?` the ids as JSON).
const IN_BATCH = "c.owner_user_id = ? AND c.id IN (SELECT value FROM json_each(?))";

/**
 * DEFINITIVE DELETION (#13) of archived topics, and archiving, in BATCH —
 * the single-topic routes are a batch of one. A topic is all or nothing:
 * nothing still in course is touched (`BUSY`).
 *
 * There is no transaction across statements (`dbQuery`), so every statement
 * carries its own guard, correlated by topic — a previous read would only
 * give reasons, not protect: a requeue or a runner's write may land between
 * two calls. Deletion goes questions → messages → the topic's row, LAST: the
 * row is what a retry needs to find the topic again, and it goes only once
 * no message names it; a failure half way leaves a state the same verb
 * finishes. What was skipped gets its reasons from one SELECT afterwards.
 *
 * What stays and may name what is gone (every read tolerates it): tasks
 * (`conversation_id`, `origin_message_id`) and their events and links, the
 * works (`conversation_id`), counters and budgets; in the Archive, a reply
 * or recovery report of another scope whose request was deleted.
 */
const DELETABLE = `${IN_BATCH} AND c.archived_at IS NOT NULL AND ${LIVE_PROJECT} AND ${FREE}`;

/**
 * What the person has been shown of topic `c` when its unseen part is listed:
 * the newest event time among its unseen rows (both cases of "unseen", see
 * the header), '' when there is none.
 */
const LISTED = `MAX(
	COALESCE((SELECT MAX(m.finished_at) FROM agent_messages m WHERE m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id
		AND ${UNSEEN_RESULT}), ''),
	COALESCE((SELECT MAX(m.created_at) FROM agent_messages m WHERE m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id
		AND ${UNSEEN_OTHERS}), ''))`;

/**
 * The Archive keeps a whole CHAIN (a person's message and every consult,
 * reply and report under it: `COALESCE(root_id, id)`) while any of it is in
 * course: deleting its finished requests would lower the round budget
 * (`chainRequests`) of a chain still running, and leave its pending reply
 * without its request. Both sets are read once (uncorrelated), by the
 * running and open-question indexes.
 */
const CHAIN_FREE = `COALESCE(m.root_id, m.id) NOT IN (SELECT COALESCE(a.root_id, a.id) FROM agent_messages a
		WHERE a.state IN ('pending', 'running') AND a.owner_user_id = ?)
	AND COALESCE(m.root_id, m.id) NOT IN (SELECT COALESCE(a.root_id, a.id)
		FROM agent_questions q CROSS JOIN agent_messages a ON a.id = q.message_id AND a.owner_user_id = q.owner_user_id
		WHERE q.owner_user_id = ? AND q.state IN ('open', 'answered'))`;

/** Which part of the Archive: a project's previous Project Chat, or an agent's direct messages. */
type ArchiveScope = { projectId: string } | { agent: string };

// `+col IS NULL` keeps the planner off the `(owner, conversation_id …)`
// indexes, where NULL is the WHOLE Archive of the owner: each scope is read
// by its own index (the project's, an agent's to/from).
const archiveScope = (owner: string, s: ArchiveScope) =>
	"projectId" in s
		? {
				sql: "m.owner_user_id = ? AND m.project_id = ? AND +m.conversation_id IS NULL",
				params: [owner, s.projectId],
			}
		: {
				// Its individual chat's history: direct messages to it and from it
				// (with the person and with other agents), each side by its index.
				sql: `m.id IN (
					SELECT id FROM agent_messages WHERE owner_user_id = ? AND to_id = ? AND +project_id IS NULL AND +conversation_id IS NULL
					UNION SELECT id FROM agent_messages WHERE owner_user_id = ? AND from_id = ? AND +project_id IS NULL AND +conversation_id IS NULL)`,
				params: [owner, s.agent, owner, s.agent],
			};

type SummaryRow = ConversationRow & { unread?: number; needs_action?: number };

/** `{"agents":[…]}` or `{"team":true}`: who the person's last post in the topic went to. */
export type Recipients = { agents: string[] } | { team: true };

/** What the API and /ws/acp show of a conversation. */
export function conversationView(c: SummaryRow) {
	let recipients: Recipients | null = null;
	try {
		recipients = c.recipients ? (JSON.parse(c.recipients) as Recipients) : null;
	} catch {
		recipients = null;
	}
	return {
		id: c.id,
		projectId: c.project_id,
		title: c.title,
		createdAt: c.created_at,
		lastActivityAt: c.last_activity_at,
		archivedAt: c.archived_at,
		readAt: c.read_at,
		mutedAt: c.muted_at ?? null,
		pinnedAt: c.pinned_at ?? null,
		originRootId: c.origin_root_id ?? null,
		recipients,
		...(c.unread === undefined ? {} : { unread: Number(c.unread) }),
		...(c.needs_action === undefined ? {} : { needsAction: Boolean(c.needs_action) }),
	} satisfies AcpConversation;
}

function cleanTitle(v: unknown): string {
	if (typeof v !== "string") throw new ConversationError(400, "invalid-title");
	const t = v.normalize("NFC").trim();
	if (t.length === 0 || [...t].length > TITLE_MAX || UNSAFE_TEXT_RE.test(t))
		throw new ConversationError(400, "invalid-title");
	return t;
}

/**
 * A request's first line as a topic's title: what `cleanTitle` accepts, made
 * so instead of refused (controls and bidi marks become spaces, cut to the
 * cap). A request with no visible text cannot be sent, but the fallback keeps
 * the column's rule even so.
 */
function originTitle(text: string): string {
	const line =
		text
			.normalize("NFC")
			.split(/\r?\n/)
			.map((l) =>
				l.replace(new RegExp(UNSAFE_TEXT_RE.source, "g"), " ").replace(/\s+/g, " ").trim(),
			)
			.find((l) => l.length > 0) ?? "";
	const chars = [...line];
	if (!chars.length) return "Encargo del Manager";
	return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("")}…` : line;
}

/** A batch's ids: an array of topic ids, at most `BATCH_MAX`, duplicates dropped. */
function batchIds(v: unknown): string[] {
	if (!Array.isArray(v) || v.length > BATCH_MAX || v.some((x) => typeof x !== "string"))
		throw new ConversationError(400, "invalid-ids");
	return [...new Set(v as string[])];
}

/**
 * A batch of one whose only reason is `retry` (what held it ended between the
 * statement and the read of reasons) runs once more: the single-topic routes
 * answer a result, not a 409 with no reason to show.
 */
async function retriedOnce(run: () => Promise<BatchResult>): Promise<BatchResult> {
	const r = await run();
	const reasons = r.skipped[0]?.reasons;
	return reasons?.length === 1 && reasons[0] === "retry" ? run() : r;
}

/** The single-topic routes' refusal for what a batch of one skipped. */
function refusalOf(s: Skipped | undefined): ConversationError {
	const reasons = s?.reasons ?? ["not-found"];
	if (reasons[0] === "not-found") return new ConversationError(404, "conversation-not-found");
	if (reasons[0] === "not-archived") return new ConversationError(409, "not-archived");
	return new ConversationError(409, "in-use", {
		reasons: reasons.filter((r) => r !== "retry"),
		...(s?.taskIds ? { taskIds: s.taskIds } : {}),
	});
}

/** A spent budget in the inbox (`warn` arrives with #964). */
interface InboxBudget {
	taskId: number;
	projectId: string;
	title: string;
	scope: "goal" | "task";
	state: "exhausted" | "warn";
	used: number;
	limit: number;
}

export class AcpConversations {
	constructor(private readonly acp: AcpAgents) {}

	private publish(row: SummaryRow | null | undefined): void {
		if (row)
			this.acp.emit(row.owner_user_id, {
				type: "conversation",
				conversation: conversationView(row),
			});
	}

	/** One of the owner's conversations, with its project still live; archived ones included. */
	async get(ownerUserId: string, id: string): Promise<ConversationRow | null> {
		if (!UUID_V4_RE.test(id)) return null;
		const r = await dbQuery<ConversationRow>(
			`SELECT c.* FROM conversations c JOIN projects p ON p.project_id = c.project_id
			 WHERE c.id = ? AND c.owner_user_id = ? AND p.owner_user_id = c.owner_user_id AND p.archived_at IS NULL`,
			[id, ownerUserId],
		);
		return r.results[0] ?? null;
	}

	/** The conversation with its `unread` and `needsAction`. */
	async summary(ownerUserId: string, id: string): Promise<SummaryRow | null> {
		const r = await dbQuery<SummaryRow>(
			`SELECT ${SUMMARY} FROM conversations c WHERE c.id = ? AND c.owner_user_id = ?`,
			[id, ownerUserId],
		);
		return r.results[0] ?? null;
	}

	async create(
		ownerUserId: string,
		body: unknown,
	): Promise<{ row: SummaryRow; replayed: boolean }> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const crid = b.clientRequestId;
		if (typeof crid !== "string" || !UUID_V4_RE.test(crid))
			throw new ConversationError(400, "invalid-client-request-id");
		const title = cleanTitle(b.title);
		const projectId = b.projectId;
		if (
			typeof projectId !== "string" ||
			!(await this.acp.ownsProjectOrSpace(ownerUserId, projectId))
		)
			throw new ConversationError(404, "project-not-found");
		const hash = createHash("sha256")
			.update(JSON.stringify([projectId, title]))
			.digest("hex");
		const readBack = async () => {
			const r = await dbQuery<ConversationRow>(
				"SELECT * FROM conversations WHERE owner_user_id = ? AND client_request_id = ?",
				[ownerUserId, crid],
			);
			const row = r.results[0];
			if (!row) return null;
			if (row.request_hash !== hash) throw new ConversationError(409, "idempotency-conflict");
			return { row: (await this.summary(ownerUserId, row.id)) ?? row, replayed: true };
		};
		let inserted: ConversationRow | undefined;
		try {
			const r = await dbQuery<ConversationRow>(
				`INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash)
				 VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
				[randomUUID(), ownerUserId, projectId, title, crid, hash],
			);
			inserted = r.results[0];
		} catch (err) {
			// Only a statement not applied is definite; anything else is resolved by the record.
			const earlier = await readBack().catch((e) => {
				if (e instanceof ConversationError) throw e;
				return null;
			});
			if (earlier) return earlier;
			if (err instanceof DbStatementError) throw err;
			logger.warn(`[acp] conversation create outcome unknown: ${(err as Error).message}`);
			throw new ConversationError(503, "outcome-unknown");
		}
		if (inserted) {
			const row = { ...inserted, unread: 0, needs_action: 0 };
			this.publish(row);
			return { row, replayed: false };
		}
		const earlier = await readBack();
		if (!earlier) throw new ConversationError(503, "outcome-unknown");
		return earlier;
	}

	/**
	 * Topic X of a Manager's request (8C §4.3): the one live topic of `rootId`
	 * in `projectId`, or a new one titled by the request's first line. Only the
	 * backend writes `origin_root_id`. The INSERT runs against the unique
	 * partial index and the row is read back by it, so two sends at once share
	 * one topic; its `client_request_id` is random (the person's route ties the
	 * key to the title). Created apart from the message: if the message is then
	 * refused the topic stays empty, which is accepted (RV §2.2).
	 */
	async originTopic(
		ownerUserId: string,
		rootId: number,
		projectId: string,
		firstLine: string,
	): Promise<ConversationRow> {
		const find = async () =>
			(
				await dbQuery<ConversationRow>(
					`SELECT * FROM conversations WHERE owner_user_id = ? AND origin_root_id = ? AND project_id = ?
					 AND archived_at IS NULL`,
					[ownerUserId, rootId, projectId],
				)
			).results[0];
		const found = await find();
		if (found) return found;
		const title = originTitle(firstLine);
		const r = await dbQuery<ConversationRow>(
			`INSERT INTO conversations (id, owner_user_id, project_id, title, client_request_id, request_hash, origin_root_id)
			 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
			[
				randomUUID(),
				ownerUserId,
				projectId,
				title,
				randomUUID(),
				createHash("sha256")
					.update(JSON.stringify([projectId, title]))
					.digest("hex"),
				rootId,
			],
		);
		const inserted = r.results[0];
		if (inserted) {
			this.publish({ ...inserted, unread: 0, needs_action: 0 });
			return inserted;
		}
		const raced = await find();
		if (!raced) throw new Error("origin topic insert returned nothing");
		return raced;
	}

	/** A project's conversations, most recently active first; archived ones only when asked. */
	async list(ownerUserId: string, projectId: string, archived: boolean): Promise<SummaryRow[]> {
		const r = await dbQuery<SummaryRow>(
			`SELECT ${SUMMARY} FROM conversations c
			 WHERE c.owner_user_id = ? AND c.project_id = ? AND (c.archived_at IS NULL) != ?
			 ORDER BY c.last_activity_at DESC, c.id`,
			[ownerUserId, projectId, archived ? 1 : 0],
		);
		return r.results;
	}

	async rename(ownerUserId: string, id: string, body: unknown): Promise<SummaryRow> {
		const title = cleanTitle((body as { title?: unknown } | null)?.title);
		if (!UUID_V4_RE.test(id)) throw new ConversationError(404, "conversation-not-found");
		const r = await dbQuery<ConversationRow>(
			"UPDATE conversations SET title = ? WHERE id = ? AND owner_user_id = ? RETURNING *",
			[title, id, ownerUserId],
		);
		if (!r.results[0]) throw new ConversationError(404, "conversation-not-found");
		return this.changed(ownerUserId, id);
	}

	/**
	 * Archive: leaves the list, takes no new post from the person; its history
	 * stays. Idempotent. 404 foreign or missing, 409 `in-use` {reasons}.
	 */
	async archive(ownerUserId: string, id: string): Promise<SummaryRow> {
		const r = await retriedOnce(() => this.archiveMany(ownerUserId, [id]));
		if (!r.done.length) throw refusalOf(r.skipped[0]);
		const row = await this.summary(ownerUserId, id);
		if (!row) throw new ConversationError(404, "conversation-not-found");
		return row;
	}

	/**
	 * Archives the topics named, except those in use (`BUSY`), in one
	 * statement; an archived one is done again (idempotent).
	 */
	async archiveMany(ownerUserId: string, ids: unknown): Promise<BatchResult> {
		const list = batchIds(ids);
		const r = await dbQuery<{ id: string }>(
			`UPDATE conversations AS c SET archived_at = COALESCE(c.archived_at, ${NOW})
			 WHERE ${IN_BATCH} AND ${LIVE_PROJECT} AND (c.archived_at IS NOT NULL OR ${FREE})
			 RETURNING id`,
			[ownerUserId, JSON.stringify(list)],
		);
		const done = r.results.map((x) => x.id);
		await this.publishMany(ownerUserId, done);
		return { done, skipped: await this.skipped(ownerUserId, list, done, false) };
	}

	/**
	 * Deletes an archived topic for good (see `DELETABLE`): 404 foreign or
	 * missing, 409 `not-archived`, 409 `in-use` with its reasons.
	 */
	async remove(ownerUserId: string, id: string): Promise<void> {
		const r = await retriedOnce(() => this.removeMany(ownerUserId, [id]));
		if (!r.done.length) throw refusalOf(r.skipped[0]);
	}

	/** Deletes the archived topics named that nothing holds (`DELETABLE`), with their messages and questions. */
	async removeMany(ownerUserId: string, ids: unknown): Promise<BatchResult> {
		const list = batchIds(ids);
		const params = [ownerUserId, JSON.stringify(list)];
		const topics = `SELECT c.id FROM conversations c WHERE ${DELETABLE}`;
		await dbQuery(
			`DELETE FROM agent_questions WHERE owner_user_id = ? AND message_id IN (SELECT id FROM agent_messages
				WHERE owner_user_id = ? AND conversation_id IN (${topics}))`,
			[ownerUserId, ownerUserId, ...params],
		);
		await dbQuery(
			`DELETE FROM agent_messages WHERE owner_user_id = ? AND conversation_id IN (${topics})`,
			[ownerUserId, ...params],
		);
		const r = await dbQuery<{ id: string; project_id: string }>(
			`DELETE FROM conversations AS c WHERE ${DELETABLE}
			 AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.owner_user_id = c.owner_user_id AND x.conversation_id = c.id)
			 RETURNING id, project_id`,
			params,
		);
		for (const c of r.results)
			this.acp.emit(ownerUserId, {
				type: "deleted",
				conversationId: c.id,
				projectId: c.project_id,
			});
		const done = r.results.map((x) => x.id);
		return { done, skipped: await this.skipped(ownerUserId, list, done, true) };
	}

	/**
	 * Why each id of a batch not done was left: one SELECT over the rest.
	 * Nothing holding it now (it ended between the statement and this read)
	 * is `retry`: the same verb takes it.
	 */
	private async skipped(
		ownerUserId: string,
		ids: string[],
		done: string[],
		mustBeArchived: boolean,
	): Promise<Skipped[]> {
		const rest = ids.filter((id) => !done.includes(id));
		if (!rest.length) return [];
		const r = await dbQuery<
			{ id: string; archived_at: string | null; task_ids: string } & Record<InUseReason, number>
		>(
			`SELECT c.id, c.archived_at, ${REASONS.map((k) => `${BUSY[k]} AS "${k}"`).join(", ")},
				${OPEN_TASK_IDS} AS task_ids
			 FROM conversations c WHERE ${IN_BATCH} AND ${LIVE_PROJECT}`,
			[ownerUserId, JSON.stringify(rest)],
		);
		const found = new Map(r.results.map((x) => [x.id, x]));
		return rest.map((id) => {
			const c = found.get(id);
			if (!c) return { id, reasons: ["not-found"] };
			if (mustBeArchived && !c.archived_at) return { id, reasons: ["not-archived"] };
			const busy = REASONS.filter((k) => Number(c[k]) === 1);
			if (!busy.length) return { id, reasons: ["retry"] };
			const taskIds = busy.includes("task-open") ? (JSON.parse(c.task_ids) as number[]) : [];
			return { id, reasons: busy, ...(taskIds.length ? { taskIds } : {}) };
		});
	}

	/** Publishes the topics named with their `unread` and `needsAction`, in one read. */
	private async publishMany(ownerUserId: string, ids: string[]): Promise<void> {
		if (!ids.length) return;
		const r = await dbQuery<SummaryRow>(
			`SELECT ${SUMMARY} FROM conversations c WHERE ${IN_BATCH}`,
			[ownerUserId, JSON.stringify(ids)],
		);
		for (const row of r.results) this.publish(row);
	}

	/**
	 * Empties one part of the Archive (`ArchiveScope`), keeping every chain
	 * still in course (`CHAIN_FREE`). Questions first, then messages: a retry
	 * after a failure between them finishes it.
	 */
	async emptyArchive(
		ownerUserId: string,
		scope: ArchiveScope,
	): Promise<{ deleted: number; kept: number }> {
		const s = archiveScope(ownerUserId, scope);
		await dbQuery(
			`DELETE FROM agent_questions WHERE owner_user_id = ?
			 AND message_id IN (SELECT m.id FROM agent_messages m WHERE ${s.sql} AND ${CHAIN_FREE})`,
			[ownerUserId, ...s.params, ownerUserId, ownerUserId],
		);
		const d = await dbQuery(`DELETE FROM agent_messages AS m WHERE ${s.sql} AND ${CHAIN_FREE}`, [
			...s.params,
			ownerUserId,
			ownerUserId,
		]);
		const k = await dbQuery<{ n: number }>(
			`SELECT COUNT(*) AS n FROM agent_messages m WHERE ${s.sql}`,
			s.params,
		);
		this.acp.emit(ownerUserId, { type: "deleted", ...scope });
		return { deleted: Number(d.meta?.changes ?? 0), kept: Number(k.results[0]?.n ?? 0) };
	}

	/**
	 * The client showed everything up to `at` (the newest event time on screen).
	 * Only advances; a time past now is taken as now.
	 */
	async read(ownerUserId: string, id: string, at: unknown): Promise<SummaryRow> {
		if (typeof at !== "string" || !ISO_MS_RE.test(at) || Number.isNaN(Date.parse(at)))
			throw new ConversationError(400, "invalid-at");
		if (!UUID_V4_RE.test(id)) throw new ConversationError(404, "conversation-not-found");
		const r = await dbQuery<ConversationRow>(
			`UPDATE conversations SET read_at = MAX(COALESCE(read_at, ''), MIN(?, ${NOW}))
			 WHERE id = ? AND owner_user_id = ? RETURNING *`,
			[at, id, ownerUserId],
		);
		if (!r.results[0]) throw new ConversationError(404, "conversation-not-found");
		return this.changed(ownerUserId, id);
	}

	/**
	 * «Marcar todo como visto»: every live topic (of one project, or of all)
	 * read up to what it lists now (`LISTED`), in one statement — never up to
	 * NOW, which would mark what lands while it runs. Answers the topics it
	 * advanced.
	 */
	async readAll(ownerUserId: string, projectId: string | null): Promise<BatchResult> {
		const r = projectId
			? await dbQuery<{ id: string }>(
					`UPDATE conversations AS c SET read_at = MIN(${LISTED}, ${NOW})
					 WHERE c.owner_user_id = ? AND c.project_id = ? AND c.archived_at IS NULL
					 AND MIN(${LISTED}, ${NOW}) > COALESCE(c.read_at, '') RETURNING id`,
					[ownerUserId, projectId],
				)
			: await dbQuery<{ id: string }>(
					`UPDATE conversations AS c SET read_at = MIN(${LISTED}, ${NOW})
					 WHERE c.owner_user_id = ? AND c.archived_at IS NULL AND ${LIVE_PROJECT}
					 AND MIN(${LISTED}, ${NOW}) > COALESCE(c.read_at, '') RETURNING id`,
					[ownerUserId],
				);
		const done = r.results.map((x) => x.id);
		await this.publishMany(ownerUserId, done);
		return { done, skipped: [] };
	}

	/**
	 * «Marcar como leídas» of the topics named («Ordenar conversaciones»): each
	 * live one read up to what it lists now (`LISTED`), never NOW, in one
	 * statement. `done` = the topics that advanced; `not-found` = foreign,
	 * missing, archived or of an archived project. One already read is neither.
	 */
	async readMany(ownerUserId: string, ids: unknown): Promise<BatchResult> {
		const list = batchIds(ids);
		const r = await dbQuery<{ id: string }>(
			`UPDATE conversations AS c SET read_at = MIN(${LISTED}, ${NOW})
			 WHERE ${IN_BATCH} AND c.archived_at IS NULL AND ${LIVE_PROJECT}
			 AND MIN(${LISTED}, ${NOW}) > COALESCE(c.read_at, '') RETURNING id`,
			[ownerUserId, JSON.stringify(list)],
		);
		const done = r.results.map((x) => x.id);
		await this.publishMany(ownerUserId, done);
		return { done, skipped: await this.notLive(ownerUserId, list) };
	}

	/**
	 * Mute / unmute the topics named, in one statement (idempotent: a muted one
	 * keeps its first time, and counts as done). `not-found` = foreign, missing
	 * or of an archived project.
	 */
	async muteMany(ownerUserId: string, ids: unknown, muted: unknown): Promise<BatchResult> {
		if (typeof muted !== "boolean") throw new ConversationError(400, "invalid-muted");
		const list = batchIds(ids);
		const r = await dbQuery<{ id: string }>(
			`UPDATE conversations AS c SET muted_at = ${muted ? `COALESCE(c.muted_at, ${NOW})` : "NULL"}
			 WHERE ${IN_BATCH} AND ${LIVE_PROJECT} RETURNING id`,
			[ownerUserId, JSON.stringify(list)],
		);
		const done = r.results.map((x) => x.id);
		await this.publishMany(ownerUserId, done);
		const got = new Set(done);
		return {
			done,
			skipped: list.filter((id) => !got.has(id)).map((id) => ({ id, reasons: ["not-found"] })),
		};
	}

	/** The ids of a batch that are not live topics of the owner (`not-found`): one SELECT. */
	private async notLive(ownerUserId: string, ids: string[]): Promise<BatchResult["skipped"]> {
		if (!ids.length) return [];
		const r = await dbQuery<{ id: string }>(
			`SELECT c.id FROM conversations c WHERE ${IN_BATCH} AND ${LIVE_PROJECT} AND c.archived_at IS NULL`,
			[ownerUserId, JSON.stringify(ids)],
		);
		const found = new Set(r.results.map((x) => x.id));
		return ids.filter((id) => !found.has(id)).map((id) => ({ id, reasons: ["not-found"] }));
	}

	/**
	 * Mute / unmute: a muted topic's results leave the inbox's unseen results
	 * (and their total); its own `unread`, its questions and interruptions
	 * stay. Idempotent; a muted topic keeps its first time.
	 */
	async mute(ownerUserId: string, id: string, muted: boolean): Promise<SummaryRow> {
		if (!UUID_V4_RE.test(id)) throw new ConversationError(404, "conversation-not-found");
		const r = await dbQuery<ConversationRow>(
			`UPDATE conversations SET muted_at = ${muted ? `COALESCE(muted_at, ${NOW})` : "NULL"}
			 WHERE id = ? AND owner_user_id = ? RETURNING *`,
			[id, ownerUserId],
		);
		if (!r.results[0]) throw new ConversationError(404, "conversation-not-found");
		return this.changed(ownerUserId, id);
	}

	/**
	 * Pins or unpins a topic (#147); idempotent — a pin keeps its first time,
	 * which is the rail's order. An archived topic cannot be pinned (409
	 * `conversation-archived`); archiving unpins (v40's trigger).
	 */
	async pin(ownerUserId: string, id: string, pinned: boolean): Promise<SummaryRow> {
		if (!UUID_V4_RE.test(id)) throw new ConversationError(404, "conversation-not-found");
		const r = await dbQuery<ConversationRow>(
			`UPDATE conversations SET pinned_at = ${pinned ? `COALESCE(pinned_at, ${NOW})` : "NULL"}
			 WHERE id = ? AND owner_user_id = ? ${pinned ? "AND archived_at IS NULL" : ""} RETURNING *`,
			[id, ownerUserId],
		);
		if (!r.results[0]) {
			const row = await this.get(ownerUserId, id);
			if (!row) throw new ConversationError(404, "conversation-not-found");
			throw new ConversationError(409, "conversation-archived");
		}
		return this.changed(ownerUserId, id);
	}

	/** Who the person's last post in the topic went to (shown again as the next post's). */
	async setRecipients(ownerUserId: string, id: string, recipients: Recipients): Promise<void> {
		await dbQuery("UPDATE conversations SET recipients = ? WHERE id = ? AND owner_user_id = ?", [
			JSON.stringify(recipients),
			id,
			ownerUserId,
		]);
		this.publish(await this.summary(ownerUserId, id));
	}

	private async changed(ownerUserId: string, id: string): Promise<SummaryRow> {
		const row = await this.summary(ownerUserId, id);
		if (!row) throw new ConversationError(404, "conversation-not-found");
		this.publish(row);
		return row;
	}

	/**
	 * The global inbox. `action` (the counter): every open question and every
	 * `uncertain` run not reviewed, of every project — and of the Archive, a
	 * run interrupted there is no less interrupted. `results`: the agents'
	 * results to the person's messages, in a live conversation of a live project, not muted, not
	 * seen yet (muting never hides a question or an interruption).
	 * `reports`: the runner's recovery report of each interrupted run listed.
	 * Each row carries its conversation and project for navigation. Each list
	 * is a page of `INBOX_MAX`; `totals` are the real sizes. `tasksAwaiting`:
	 * per live project, the tasks in review with no reviewer — only the person
	 * can approve them. `count` (the badge) = questions + interruptions + those.
	 * `budgets`: every spent budget of an open task of a live project, one row
	 * per spent cap — a root's (`goal`) and a task's own (`task`), so a root can
	 * have two — and each root at 80 % (`state: "warn"`, #964) not dismissed for
	 * its limit in force. Read a page of `INBOX_MAX` tasks, like the other lists;
	 * past it `totals.budgets` counts that page only (hundreds of spent caps
	 * at once is not a state this app reaches). Only the person raises one; not in `count`, which stays the
	 * server's (push) — the app counts decisions itself (ux-e7-especificacion §3.3).
	 */
	async inbox(ownerUserId: string) {
		const cfg = this.acp.config;
		const [questions, interrupted, results, totals, awaiting, spent] = await Promise.all([
			dbQuery<QuestionRow & { conversation_id: string | null; project_id: string | null }>(
				`SELECT q.*, m.conversation_id AS conversation_id, m.project_id AS project_id
				 FROM agent_questions q LEFT JOIN agent_messages m ON m.id = q.message_id AND m.owner_user_id = q.owner_user_id
				 WHERE q.owner_user_id = ? AND q.state = 'open' ORDER BY q.id LIMIT ?`,
				[ownerUserId, INBOX_MAX],
			),
			dbQuery<MessageRow>(
				`SELECT * FROM agent_messages WHERE owner_user_id = ? AND state = 'uncertain' AND reviewed_at IS NULL
				 ORDER BY id LIMIT ?`,
				[ownerUserId, INBOX_MAX],
			),
			dbQuery<MessageRow>(
				// From the live conversations, each by its result-time range (the
				// other case of "unseen" cannot be a message of the person's).
				// CROSS JOIN is SQLite's way to fix that order: never all the
				// owner's messages first.
				`SELECT m.* FROM conversations c CROSS JOIN agent_messages m
				 WHERE c.owner_user_id = ? AND c.archived_at IS NULL AND c.muted_at IS NULL AND ${LIVE_PROJECT}
				 AND m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id AND ${UNSEEN_RESULT}
				 ORDER BY m.finished_at, m.id LIMIT ?`,
				[ownerUserId, INBOX_MAX],
			),
			dbQuery<{ questions: number; interrupted: number; results: number }>(
				`SELECT
					(SELECT COUNT(*) FROM agent_questions WHERE owner_user_id = ? AND state = 'open') AS questions,
					(SELECT COUNT(*) FROM agent_messages INDEXED BY idx_agent_messages_unreviewed WHERE owner_user_id = ? AND state = 'uncertain' AND reviewed_at IS NULL) AS interrupted,
					(SELECT COUNT(*) FROM conversations c CROSS JOIN agent_messages m
					 WHERE c.owner_user_id = ? AND c.archived_at IS NULL AND c.muted_at IS NULL AND ${LIVE_PROJECT}
					 AND m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id AND ${UNSEEN_RESULT}) AS results`,
				[ownerUserId, ownerUserId, ownerUserId],
			),
			// `status != 'done'` lets the open-tasks index serve it.
			dbQuery<{ project_id: string; n: number }>(
				`SELECT t.project_id, COUNT(*) AS n FROM tasks t
				 WHERE t.owner_user_id = ? AND t.status != 'done' AND t.status = 'review' AND t.reviewer IS NULL
				 AND EXISTS (SELECT 1 FROM projects p WHERE p.project_id = t.project_id
					AND p.owner_user_id = t.owner_user_id AND p.archived_at IS NULL)
				 GROUP BY t.project_id ORDER BY t.project_id`,
				[ownerUserId],
			),
			// The same open-tasks index; a NULL limit is the configured default.
			dbQuery<{
				id: number;
				project_id: string;
				title: string;
				parent_id: number | null;
				requests_used: number;
				requests_limit: number | null;
				budget_used: number;
				budget_limit: number | null;
				budget_warn_dismissed_limit: number | null;
			}>(
				`SELECT t.id, t.project_id, t.title, t.parent_id, t.requests_used, t.requests_limit,
					t.budget_used, t.budget_limit, t.budget_warn_dismissed_limit FROM tasks t
				 WHERE t.owner_user_id = ?1 AND t.status != 'done'
				 AND ((t.parent_id IS NULL AND (t.budget_used >= COALESCE(t.budget_limit, ?2)
						OR (${budgetWarnSql("t.budget_used", "COALESCE(t.budget_limit, ?2)")}
							AND t.budget_warn_dismissed_limit IS NOT COALESCE(t.budget_limit, ?2))))
					OR t.requests_used >= COALESCE(t.requests_limit, ?3))
				 AND EXISTS (SELECT 1 FROM projects p WHERE p.project_id = t.project_id
					AND p.owner_user_id = t.owner_user_id AND p.archived_at IS NULL)
				 ORDER BY t.project_id, t.id LIMIT ?4`,
				// A page like every list here: INBOX_MAX tasks (each one or two rows).
				[ownerUserId, cfg.goalBudget, cfg.taskBudget, INBOX_MAX],
			),
		]);
		const ids = interrupted.results.map((m) => m.id);
		const reports = ids.length
			? (
					await dbQuery<MessageRow>(
						`SELECT * FROM agent_messages WHERE owner_user_id = ? AND recovery_of IN (SELECT value FROM json_each(?))
						 ORDER BY id`,
						[ownerUserId, JSON.stringify(ids)],
					)
				).results
			: [];
		const t = totals.results[0];
		const tasksAwaiting = awaiting.results.map((x) => ({
			projectId: x.project_id,
			count: Number(x.n),
		}));
		const budgets: InboxBudget[] = [];
		for (const x of spent.results) {
			const base = { taskId: x.id, projectId: x.project_id, title: x.title };
			const goalLimit = x.budget_limit ?? cfg.goalBudget;
			const taskLimit = x.requests_limit ?? cfg.taskBudget;
			if (x.parent_id === null && x.budget_used >= goalLimit)
				budgets.push({
					...base,
					scope: "goal",
					state: "exhausted",
					used: x.budget_used,
					limit: goalLimit,
				});
			// Only a root's 80 % has a row (§4.1); a task's own cap has its tone only.
			else if (
				x.parent_id === null &&
				budgetWarn(x.budget_used, goalLimit) &&
				x.budget_warn_dismissed_limit !== goalLimit
			)
				budgets.push({
					...base,
					scope: "goal",
					state: "warn",
					used: x.budget_used,
					limit: goalLimit,
				});
			if (x.requests_used >= taskLimit)
				budgets.push({
					...base,
					scope: "task",
					state: "exhausted",
					used: x.requests_used,
					limit: taskLimit,
				});
		}
		const total = {
			questions: Number(t?.questions ?? 0),
			interrupted: Number(t?.interrupted ?? 0),
			results: Number(t?.results ?? 0),
			tasksAwaiting: tasksAwaiting.reduce((n, x) => n + x.count, 0),
			budgets: budgets.length,
		};
		return {
			count: total.questions + total.interrupted + total.tasksAwaiting,
			totals: total,
			tasksAwaiting,
			budgets,
			action: { questions: questions.results, interrupted: interrupted.results },
			results: results.results,
			reports,
		};
	}
}
