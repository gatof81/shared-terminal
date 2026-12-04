/**
 * acp/search.ts — Release 3 (#147): search over the person's messages and
 * what the person saved or pinned. Owner-only (the routes refuse an agent's
 * credential).
 *
 * SEARCH runs on v40's FTS5 index (`agent_messages_fts`, db.ts): the MATCH
 * yields rowids, newest first, and each one is joined to `agent_messages` by
 * its primary key, where the owner — and the project or topic asked for — is
 * checked. The index knows nothing of owners: a filter is never left to it.
 * Each filter is its own statement text (never `? IS NULL OR col = ?`).
 * Pages go by recency with `before=<id>`; there is no total (it would read
 * every match).
 *
 * The person's text never reaches MATCH as syntax: `ftsQuery` turns it into
 * quoted terms (FTS5 strings, `"` doubled), all required, the last one a
 * prefix. No operator, column filter or NEAR can be written from outside.
 *
 * Snippets carry their highlights as U+0002 … U+0003 around each match —
 * never markup: the client builds DOM with textContent, as everywhere else.
 *
 * MARKS (`message_marks`): `saved` (a personal list across projects) and
 * `pinned` (in the message's topic, at most PINS_PER_TOPIC, checked in the
 * INSERT itself). Setting or clearing is idempotent; every change goes out
 * on /ws/acp as `{type: "mark"}`.
 */

import { dbQuery } from "../db.js";
import type { AcpAgents } from "./agents.js";

export const SEARCH_PAGE = 30;
export const SAVED_PAGE = 50;
export const PINS_PER_TOPIC = 20;
export const QUERY_MAX = 200;
/** Terms of one query at most (each one is a lookup in the index). */
const TERMS_MAX = 12;
/** Characters of a message shown in a saved/pinned row. */
const EXCERPT = 280;
export const MARK_KINDS = ["saved", "pinned"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export const HIT_OPEN = "\u0002";
export const HIT_CLOSE = "\u0003";

export class SearchError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
	) {
		super(code);
	}
}

/**
 * The FTS5 query for what the person typed, or null when it has nothing to
 * search. Every whitespace-separated piece becomes one quoted string (an
 * FTS5 phrase of whatever tokens unicode61 finds in it); the last one is a
 * prefix when it is at least two characters — a one-letter prefix would
 * expand to a large part of the vocabulary.
 */
export function ftsQuery(text: string): string | null {
	const terms = text
		.normalize("NFC")
		.split(/\s+/)
		// Only pieces with a letter or digit: `"--"` matches nothing and would
		// silently empty the whole AND.
		.filter((t) => /[\p{L}\p{N}]/u.test(t))
		.slice(0, TERMS_MAX);
	if (terms.length === 0) return null;
	return terms
		.map((t, i) => {
			const q = `"${t.replace(/"/g, '""')}"`;
			return i === terms.length - 1 && [...t].length >= 2 ? `${q}*` : q;
		})
		.join(" ");
}

export interface SearchScope {
	projectId?: string;
	conversationId?: string;
}

interface HitRow {
	id: number;
	project_id: string | null;
	conversation_id: string | null;
	conversation_title: string | null;
	conversation_archived_at: string | null;
	from_id: string;
	to_id: string;
	kind: string;
	state: string;
	created_at: string;
	finished_at: string | null;
	body_snippet: string | null;
	result_snippet: string | null;
}

interface MarkRow {
	message_id: number;
	kind: MarkKind;
	marked_at: string;
	project_id: string | null;
	conversation_id: string | null;
	conversation_title: string | null;
	from_id: string;
	to_id: string;
	created_at: string;
	body: string;
	result: string | null;
}

const markView = (r: MarkRow) => ({
	messageId: r.message_id,
	kind: r.kind,
	markedAt: r.marked_at,
	projectId: r.project_id,
	conversationId: r.conversation_id,
	conversationTitle: r.conversation_title,
	from: r.from_id,
	to: r.to_id,
	createdAt: r.created_at,
	excerpt: r.body,
	resultExcerpt: r.result,
});
export type MarkView = ReturnType<typeof markView>;

// What a saved/pinned row shows, read by the message's primary key.
const MARK_COLUMNS = `k.message_id, k.kind, k.created_at AS marked_at, m.project_id, m.conversation_id,
	c.title AS conversation_title, m.from_id, m.to_id, m.created_at,
	substr(m.body, 1, ${EXCERPT}) AS body, substr(m.result_text, 1, ${EXCERPT}) AS result`;
const MARK_JOIN = `JOIN agent_messages m ON m.id = k.message_id
	LEFT JOIN conversations c ON c.id = m.conversation_id AND c.owner_user_id = m.owner_user_id`;

export class AcpSearch {
	constructor(private readonly acp: AcpAgents) {}

	/**
	 * One page of the owner's messages matching `text`, newest first, older
	 * than `before`. `next` is the cursor of the following page (null: none).
	 * A project or topic that is not the owner's is a 404 (as everywhere).
	 */
	async search(
		owner: string,
		text: string,
		scope: SearchScope,
		before: number | null,
		limit = SEARCH_PAGE,
	) {
		const match = ftsQuery(text);
		if (match === null) throw new SearchError(400, "invalid-query");
		let filter = "";
		const params: unknown[] = [match, before ?? Number.MAX_SAFE_INTEGER, owner];
		if (scope.conversationId !== undefined) {
			const c = await dbQuery("SELECT 1 FROM conversations WHERE owner_user_id = ? AND id = ?", [
				owner,
				scope.conversationId,
			]);
			if (c.results.length === 0) throw new SearchError(404, "conversation-not-found");
			filter = "AND m.conversation_id = ?";
			params.push(scope.conversationId);
		} else if (scope.projectId !== undefined) {
			if (!(await this.acp.ownsProject(owner, scope.projectId)))
				throw new SearchError(404, "project-not-found");
			filter = "AND m.project_id = ?";
			params.push(scope.projectId);
		}
		params.push(limit);
		// One snippet per column: which one holds the match says whose words
		// matched (the message, or the agent's answer to it).
		const r = await dbQuery<HitRow>(
			`SELECT m.id, m.project_id, m.conversation_id, c.title AS conversation_title,
				c.archived_at AS conversation_archived_at, m.from_id, m.to_id, m.kind, m.state,
				m.created_at, m.finished_at,
				snippet(agent_messages_fts, 0, char(2), char(3), '…', 16) AS body_snippet,
				snippet(agent_messages_fts, 1, char(2), char(3), '…', 16) AS result_snippet
			 FROM agent_messages_fts f
			 JOIN agent_messages m ON m.id = f.rowid
			 LEFT JOIN conversations c ON c.id = m.conversation_id AND c.owner_user_id = m.owner_user_id
			 WHERE agent_messages_fts MATCH ? AND f.rowid < ? AND m.owner_user_id = ? ${filter}
			 ORDER BY f.rowid DESC LIMIT ?`,
			params,
		);
		const results = r.results.map((h) => {
			const inResult = h.result_snippet?.includes(HIT_OPEN) === true;
			return {
				id: h.id,
				projectId: h.project_id,
				conversationId: h.conversation_id,
				conversationTitle: h.conversation_title,
				archived: h.conversation_archived_at !== null,
				from: h.from_id,
				to: h.to_id,
				kind: h.kind,
				state: h.state,
				createdAt: h.created_at,
				finishedAt: h.finished_at,
				// `result`: the words matched are the agent's answer (from `to`).
				in: inResult ? ("result" as const) : ("body" as const),
				snippet: (inResult ? h.result_snippet : h.body_snippet) ?? "",
			};
		});
		const last = results.at(-1);
		return { results, next: results.length === limit && last ? last.id : null };
	}

	/**
	 * Marks the owner's message; idempotent (`created: false` when it already
	 * was). A pin needs a topic (409 `not-in-topic`: the Archive has none)
	 * and room in it (409 `pin-limit`), both judged in the INSERT itself.
	 */
	async mark(owner: string, messageId: number, kind: MarkKind): Promise<{ created: boolean }> {
		const room =
			kind === "pinned"
				? `AND m.conversation_id IS NOT NULL
					AND (SELECT COUNT(*) FROM message_marks p WHERE p.owner_user_id = m.owner_user_id
						AND p.conversation_id = m.conversation_id AND p.kind = 'pinned') < ${PINS_PER_TOPIC}`
				: "";
		const r = await dbQuery<{ conversation_id: string | null }>(
			`INSERT INTO message_marks (owner_user_id, kind, message_id, conversation_id)
			 SELECT m.owner_user_id, ?, m.id, m.conversation_id FROM agent_messages m
			 WHERE m.owner_user_id = ? AND m.id = ? ${room}
			 ON CONFLICT DO NOTHING
			 RETURNING conversation_id`,
			[kind, owner, messageId],
		);
		const made = r.results[0];
		if (made) {
			this.published(owner, messageId, kind, true, made.conversation_id);
			return { created: true };
		}
		// Nothing written: say why, from what is there now.
		const [had] = (
			await dbQuery(
				"SELECT 1 FROM message_marks WHERE owner_user_id = ? AND kind = ? AND message_id = ?",
				[owner, kind, messageId],
			)
		).results;
		if (had) return { created: false };
		const [m] = (
			await dbQuery<{ conversation_id: string | null }>(
				"SELECT conversation_id FROM agent_messages WHERE owner_user_id = ? AND id = ?",
				[owner, messageId],
			)
		).results;
		if (!m) throw new SearchError(404, "message-not-found");
		if (m.conversation_id === null) throw new SearchError(409, "not-in-topic");
		throw new SearchError(409, "pin-limit");
	}

	/** Clears a mark; idempotent. */
	async unmark(owner: string, messageId: number, kind: MarkKind): Promise<void> {
		const r = await dbQuery<{ conversation_id: string | null }>(
			"DELETE FROM message_marks WHERE owner_user_id = ? AND kind = ? AND message_id = ? RETURNING conversation_id",
			[owner, kind, messageId],
		);
		const gone = r.results[0];
		if (gone) this.published(owner, messageId, kind, false, gone.conversation_id);
	}

	/** The saved list, most recently saved first; `before` = the `markedAt` of the last row shown. */
	async saved(owner: string, before: string | null, limit = SAVED_PAGE) {
		const r = await dbQuery<MarkRow>(
			`SELECT ${MARK_COLUMNS} FROM message_marks k INDEXED BY idx_message_marks_saved ${MARK_JOIN}
			 WHERE k.owner_user_id = ? AND k.kind = 'saved' AND k.created_at < ?
			 ORDER BY k.created_at DESC LIMIT ?`,
			[owner, before ?? "9999", limit],
		);
		const items = r.results.map(markView);
		const last = items.at(-1);
		return { items, next: items.length === limit && last ? last.markedAt : null };
	}

	/** A topic's pins, oldest pin first (at most PINS_PER_TOPIC). */
	async pins(owner: string, conversationId: string): Promise<MarkView[]> {
		const r = await dbQuery<MarkRow>(
			`SELECT ${MARK_COLUMNS} FROM message_marks k INDEXED BY idx_message_marks_topic ${MARK_JOIN}
			 WHERE k.owner_user_id = ? AND k.conversation_id = ? AND k.kind = 'pinned'
			 ORDER BY k.created_at, k.message_id`,
			[owner, conversationId],
		);
		return r.results.map(markView);
	}

	/** Which of these messages the owner saved or pinned (a page of a feed). */
	async marksOf(owner: string, messageIds: number[]): Promise<Record<number, MarkKind[]>> {
		const out: Record<number, MarkKind[]> = {};
		if (messageIds.length === 0) return out;
		const r = await dbQuery<{ message_id: number; kind: MarkKind }>(
			`SELECT message_id, kind FROM message_marks INDEXED BY idx_message_marks_message
			 WHERE message_id IN (SELECT value FROM json_each(?)) AND owner_user_id = ?`,
			[JSON.stringify(messageIds), owner],
		);
		for (const m of r.results) {
			const kinds = out[m.message_id] ?? [];
			kinds.push(m.kind);
			out[m.message_id] = kinds;
		}
		return out;
	}

	private published(
		owner: string,
		messageId: number,
		kind: MarkKind,
		marked: boolean,
		conversationId: string | null,
	): void {
		this.acp.emit(owner, { type: "mark", messageId, kind, marked, conversationId });
	}
}
