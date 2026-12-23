/**
 * acp/search.ts — Release 3 (#147, design #141 search.md): the global search
 * (topics, tasks, messages, files), the search inside a topic and the
 * person's saved messages. Owner-only (the routes refuse an agent's
 * credential).
 *
 * GROUPS, always in this order: topics · tasks · messages · files. Each one
 * newest first (a topic by its last activity, a task by its last update, a
 * message by its creation, a file by its upload), with its own `total` and
 * its own cursor: the first answer carries every group's first page, and
 * "Ver N más" asks one group (`type`) from its cursor.
 *
 * MESSAGES are the requests (the person's posts, the agents' consults, the
 * notices), each with its answer (`result_text`): a `reply` row only repeats
 * an answer (its body is the request's `result_text`) and is never returned.
 *
 * MATCHING: case and accents never matter, in every group. Messages go by
 * v40's FTS5 index (`unicode61 remove_diacritics 2`): the MATCH yields
 * rowids, newest first, and each one is joined to `agent_messages` by its
 * primary key, where owner / project / archived are checked — the index
 * knows nothing of owners, a filter is never left to it. Topic and task
 * titles and file names are small tables: the owner's rows are read and
 * matched here, folded like the Library (`fold`: NFD without marks,
 * lowercase); every term must appear (a substring).
 *
 * The person's text never reaches MATCH as syntax: `ftsQuery` turns it into
 * quoted terms (FTS5 strings, `"` doubled), all required, each a prefix.
 *
 * SNIPPETS are `{text, matches: [[start, end], …]}`: plain text and the
 * ranges (UTF-16 offsets, end exclusive) of what matched IN THAT TEXT — the
 * original, never the folded one, whose lengths differ. The client builds
 * the bold with nodes; nothing here is markup.
 *
 * SCOPE (`archived`): by default only live content — topics not archived in
 * live projects and their messages, tasks and files of live projects, and,
 * with no project chosen, direct messages and files (they are current). With
 * `archived`, also archived topics and projects and the Archive (a project's
 * messages outside any topic); each such result says `archived: true`.
 */

import { dbQuery } from "../db.js";
import type { AcpAgents } from "./agents.js";
import { type KnowledgeRow, knowledgeListView, NEXT_JOIN } from "./knowledge.js";

export const QUERY_MIN = 2;
export const QUERY_MAX = 200;
export const GROUPS = ["topics", "tasks", "knowledge", "messages", "files"] as const;
export type Group = (typeof GROUPS)[number];
/** The first answer's page per group (search.md §1: 3, or 5 for messages). */
export const FIRST_PAGE: Record<Group, number> = {
	topics: 3,
	tasks: 3,
	knowledge: 3,
	messages: 5,
	files: 3,
};
/** A "Ver N más" page, at most. */
export const MORE_PAGE_MAX = 50;
/** Messages are counted up to this (each one counted is a match read). */
export const MESSAGE_TOTAL_CAP = 1000;
/** Matches in one topic returned to its search bar, newest kept. */
export const TOPIC_HITS_MAX = 500;
export const SAVED_PAGE = 50;
/**
 * Rows of the owner's topics, tasks or files read for one search, newest
 * first: past it the oldest are not searched and the group says
 * `scanCapped`. Far above what one person has (hundreds), it bounds the
 * memory and time of a search if that ever stops being true.
 */
export const GROUP_SCAN_MAX = 5000;
/** Terms of one query at most. */
const TERMS_MAX = 12;
/** Characters of a message shown in a saved row. */
const EXCERPT = 280;

export class SearchError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
	) {
		super(code);
	}
}

// ── Folding and ranges ─────────────────────────────────────────────────────

/** As the Library compares (acp/shared.ts): no accents, lowercase. */
export const fold = (s: string): string =>
	s
		.normalize("NFD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase();

/** The person's terms: pieces with a letter or digit, at most TERMS_MAX. */
export function termsOf(text: string): string[] {
	return (
		text
			.normalize("NFC")
			.split(/\s+/)
			// `"--"` matches nothing and would silently empty the whole AND.
			.filter((t) => /[\p{L}\p{N}]/u.test(t))
			.slice(0, TERMS_MAX)
	);
}

export type Snippet = { text: string; matches: Array<[number, number]> };

/**
 * Where every folded term occurs in `text`, as ranges of the ORIGINAL text,
 * or null when a term is missing (every term must appear). Each code point
 * is folded on its own and remembered with its span, so a range starts and
 * ends on whole characters; a mark that folds to nothing (a combining
 * accent) stays inside the range of the letter it follows.
 */
export function foldedMatches(text: string, terms: string[]): Snippet["matches"] | null {
	let folded = "";
	const from: number[] = []; // folded unit → original start
	const to: number[] = []; // folded unit → original end
	let i = 0;
	for (const cp of text) {
		const f = fold(cp);
		const end = i + cp.length;
		folded += f;
		for (let k = 0; k < f.length; k++) {
			from.push(i);
			to.push(end);
		}
		if (f.length === 0 && to.length > 0) to[to.length - 1] = end;
		i = end;
	}
	const ranges: Array<[number, number]> = [];
	for (const t of terms) {
		const ft = fold(t);
		if (!ft) continue;
		let at = folded.indexOf(ft);
		if (at < 0) return null;
		while (at >= 0) {
			ranges.push([from[at] as number, to[at + ft.length - 1] as number]);
			at = folded.indexOf(ft, at + ft.length);
		}
	}
	return merge(ranges);
}

function merge(ranges: Array<[number, number]>): Array<[number, number]> {
	ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const out: Array<[number, number]> = [];
	for (const r of ranges) {
		const last = out.at(-1);
		if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
		else out.push([r[0], r[1]]);
	}
	return out;
}

// FTS5's snippet() marks: private-use characters (U+E000 / U+E001).
const OPEN = "";
const CLOSE = "";
const MARKS_RE = /[]/g;

/**
 * snippet()'s output (marks around each match) as `{text, matches}`. A
 * stored text that held a mark itself leaves them unbalanced: then the
 * text without marks and no ranges, never a range in the wrong place.
 */
export function snippetOf(marked: string): Snippet {
	let text = "";
	const matches: Array<[number, number]> = [];
	let open = -1;
	for (const ch of marked) {
		if (ch === OPEN) {
			if (open >= 0) return { text: marked.replace(MARKS_RE, ""), matches: [] };
			open = text.length;
		} else if (ch === CLOSE) {
			if (open < 0) return { text: marked.replace(MARKS_RE, ""), matches: [] };
			matches.push([open, text.length]);
			open = -1;
		} else text += ch;
	}
	return open >= 0 ? { text, matches: [] } : { text, matches: merge(matches) };
}

/**
 * The FTS5 query for what the person typed, or null when it has nothing to
 * search: every term a quoted string (an FTS5 phrase of whatever tokens
 * unicode61 finds in it) and a prefix — "grabac" finds "grabación".
 */
export function ftsQuery(text: string): string | null {
	const terms = termsOf(text);
	if (terms.length === 0) return null;
	return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" ");
}

// ── Rows ────────────────────────────────────────────────────────────────────

interface TopicRow {
	id: string;
	project_id: string;
	project_name: string;
	title: string;
	last_activity_at: string;
	archived_at: string | null;
	project_archived_at: string | null;
}
interface TaskRow {
	id: number;
	project_id: string;
	project_name: string;
	title: string;
	status: string;
	blocked: number;
	updated_at: string;
	project_archived_at: string | null;
}
interface FileRow {
	id: number;
	project_id: string | null;
	project_name: string | null;
	name: string;
	mime: string;
	size: number;
	author_name: string | null;
	conversation_id: string | null;
	conversation_title: string | null;
	created_at: string;
	project_archived_at: string | null;
}
interface HitRow {
	id: number;
	project_id: string | null;
	project_name: string | null;
	conversation_id: string | null;
	conversation_title: string | null;
	archived: number;
	from_id: string;
	to_id: string;
	kind: string;
	created_at: string;
	body_snippet: string | null;
	result_snippet: string | null;
}
interface SavedRow {
	message_id: number;
	saved_at: string;
	project_id: string | null;
	conversation_id: string | null;
	conversation_title: string | null;
	exists_: number;
	from_id: string | null;
	to_id: string | null;
	created_at: string | null;
	body: string | null;
	result: string | null;
}

export interface SearchScope {
	projectId?: string;
	archived: boolean;
	/** Knowledge: also superseded and invalidated entries (ux-detalle §3's checkbox). */
	knowledgeAll?: boolean;
}
export type GroupPage<T> = {
	items: T[];
	total: number;
	next: string | null;
	/** Topics, tasks, files: only the newest GROUP_SCAN_MAX rows were searched. */
	scanCapped?: boolean;
};

// ── Views ───────────────────────────────────────────────────────────────────

function topicView(t: TopicRow, s: Snippet) {
	return {
		id: t.id,
		projectId: t.project_id,
		projectName: t.project_name,
		title: s,
		lastActivityAt: t.last_activity_at,
		archived: t.archived_at !== null || t.project_archived_at !== null,
	};
}

function taskView(t: TaskRow, s: Snippet) {
	return {
		id: t.id,
		projectId: t.project_id,
		projectName: t.project_name,
		/** "#id title" with its matches. */
		title: s,
		status: t.status,
		blocked: Boolean(t.blocked),
		updatedAt: t.updated_at,
		archived: t.project_archived_at !== null,
	};
}

type KnowledgeHitRow = KnowledgeRow & {
	project_name: string | null;
	project_archived_at: string | null;
	text_snippet: string | null;
};

function knowledgeHitView(k: KnowledgeHitRow, terms: string[]) {
	const title = { text: k.title, matches: foldedMatches(k.title, terms) ?? [] };
	return {
		...knowledgeListView(k),
		projectName: k.project_name,
		/** The title with its matches; `snippet`: the text's, when the words are not in the title. */
		title,
		snippet: title.matches.length ? null : snippetOf(k.text_snippet ?? ""),
		archived: k.project_archived_at !== null,
	};
}

function fileView(f: FileRow, s: Snippet) {
	return {
		id: f.id,
		projectId: f.project_id,
		projectName: f.project_name,
		name: s,
		mime: f.mime,
		size: f.size,
		/** The agent that shared it; null = the person. */
		author: f.author_name,
		conversationId: f.conversation_id,
		conversationTitle: f.conversation_title,
		createdAt: f.created_at,
		archived: f.project_archived_at !== null,
	};
}

function messageView(h: HitRow) {
	const result = h.result_snippet === null ? null : snippetOf(h.result_snippet);
	const inResult = result !== null && result.matches.length > 0;
	return {
		id: h.id,
		projectId: h.project_id,
		projectName: h.project_name,
		conversationId: h.conversation_id,
		conversationTitle: h.conversation_title,
		archived: Boolean(h.archived),
		from: h.from_id,
		to: h.to_id,
		kind: h.kind,
		createdAt: h.created_at,
		/** `result`: the words matched are the agent's answer (its author is `to`). */
		in: inResult ? ("result" as const) : ("body" as const),
		snippet: inResult && result ? result : snippetOf(h.body_snippet ?? ""),
	};
}

function savedView(r: SavedRow) {
	return {
		messageId: r.message_id,
		savedAt: r.saved_at,
		projectId: r.project_id,
		conversationId: r.conversation_id,
		conversationTitle: r.conversation_title,
		/** false: deleted since («Este mensaje ya no existe»). */
		exists: Boolean(r.exists_),
		from: r.from_id,
		to: r.to_id,
		createdAt: r.created_at,
		excerpt: r.body,
		resultExcerpt: r.result,
	};
}

/** Matches of a list read whole (titles, names), paged by offset. */
function pageOf<R, T>(
	read: R[],
	textOf: (r: R) => string,
	terms: string[],
	offset: number,
	limit: number,
	view: (r: R, s: Snippet) => T,
): GroupPage<T> {
	const capped = read.length > GROUP_SCAN_MAX;
	const rows = capped ? read.slice(0, GROUP_SCAN_MAX) : read;
	const hits: T[] = [];
	for (const r of rows) {
		const text = textOf(r);
		const matches = foldedMatches(text, terms);
		if (matches) hits.push(view(r, { text, matches }));
	}
	const items = hits.slice(offset, offset + limit);
	const end = offset + items.length;
	return {
		items,
		total: hits.length,
		next: end < hits.length ? String(end) : null,
		scanCapped: capped,
	};
}

// ── The search ─────────────────────────────────────────────────────────────

export class AcpSearch {
	constructor(private readonly acp: AcpAgents) {}

	/** Every group's first page (search.md §1). */
	async searchAll(owner: string, text: string, scope: SearchScope) {
		await this.checkScope(owner, scope);
		const terms = termsOrThrow(text);
		const [topics, tasks, knowledge, messages, files] = await Promise.all([
			this.topics(owner, terms, scope, 0, FIRST_PAGE.topics),
			this.tasks(owner, terms, scope, 0, FIRST_PAGE.tasks),
			this.knowledge(owner, text, terms, scope, 0, FIRST_PAGE.knowledge),
			this.messages(owner, text, scope, null, FIRST_PAGE.messages),
			this.files(owner, terms, scope, 0, FIRST_PAGE.files),
		]);
		return { topics, tasks, knowledge, messages, files };
	}

	/**
	 * One group's next page ("Ver N más"); `cursor` is that group's `next`.
	 * A later messages page carries no total (`total: -1`): the client keeps
	 * the first one's.
	 */
	async searchGroup(
		owner: string,
		text: string,
		scope: SearchScope,
		group: Group,
		cursor: string,
		limit: number,
	) {
		await this.checkScope(owner, scope);
		const terms = termsOrThrow(text);
		const n = /^\d{1,15}$/.test(cursor) ? Number(cursor) : -1;
		if (n < 0 || (group === "messages" && n === 0)) throw new SearchError(400, "invalid-cursor");
		switch (group) {
			case "topics":
				return this.topics(owner, terms, scope, n, limit);
			case "tasks":
				return this.tasks(owner, terms, scope, n, limit);
			case "knowledge":
				return this.knowledge(owner, text, terms, scope, n, limit);
			case "files":
				return this.files(owner, terms, scope, n, limit);
			case "messages":
				return this.messages(owner, text, scope, n, limit);
		}
	}

	/**
	 * Every message of a topic matching `text`, oldest first, for the topic's
	 * search bar: the newest TOPIC_HITS_MAX (`truncated` past them) and the
	 * total. Archived or not: it is that topic. The caller proved the topic
	 * is the owner's.
	 */
	async inTopic(owner: string, conversationId: string, text: string) {
		const match = ftsQuery(text);
		if (match === null) throw new SearchError(400, "invalid-query");
		const from = `agent_messages_fts f JOIN agent_messages m ON m.id = f.rowid
			WHERE agent_messages_fts MATCH ? AND m.owner_user_id = ? AND m.conversation_id = ?
				AND m.kind = 'request'`;
		const r = await dbQuery<{ id: number }>(
			`SELECT m.id FROM ${from} ORDER BY f.rowid DESC LIMIT ?`,
			[match, owner, conversationId, TOPIC_HITS_MAX + 1],
		);
		const truncated = r.results.length > TOPIC_HITS_MAX;
		const ids = r.results.slice(0, TOPIC_HITS_MAX).map((x) => x.id);
		let total = ids.length;
		if (truncated) {
			const c = await dbQuery<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`, [
				match,
				owner,
				conversationId,
			]);
			total = Number(c.results[0]?.n ?? ids.length);
		}
		return { ids: ids.reverse(), total, truncated };
	}

	private async checkScope(owner: string, scope: SearchScope): Promise<void> {
		if (
			scope.projectId !== undefined &&
			!(await this.acp.ownsProjectOrSpace(owner, scope.projectId))
		)
			throw new SearchError(404, "project-not-found");
	}

	private async topics(
		owner: string,
		terms: string[],
		scope: SearchScope,
		offset: number,
		limit: number,
	): Promise<GroupPage<ReturnType<typeof topicView>>> {
		const where = [
			"c.owner_user_id = ?",
			...(scope.projectId !== undefined ? ["c.project_id = ?"] : []),
			...(scope.archived ? [] : ["c.archived_at IS NULL", "p.archived_at IS NULL"]),
		];
		const r = await dbQuery<TopicRow>(
			`SELECT c.id, c.project_id, p.name AS project_name, c.title, c.last_activity_at, c.archived_at,
				p.archived_at AS project_archived_at
			 FROM conversations c JOIN projects p ON p.project_id = c.project_id
			 WHERE ${where.join(" AND ")} ORDER BY c.last_activity_at DESC, c.id LIMIT ${GROUP_SCAN_MAX + 1}`,
			[owner, ...(scope.projectId !== undefined ? [scope.projectId] : [])],
		);
		return pageOf(r.results, (t) => t.title, terms, offset, limit, topicView);
	}

	private async tasks(
		owner: string,
		terms: string[],
		scope: SearchScope,
		offset: number,
		limit: number,
	): Promise<GroupPage<ReturnType<typeof taskView>>> {
		const where = [
			"t.owner_user_id = ?",
			...(scope.projectId !== undefined ? ["t.project_id = ?"] : []),
			...(scope.archived ? [] : ["p.archived_at IS NULL"]),
		];
		const r = await dbQuery<TaskRow>(
			`SELECT t.id, t.project_id, p.name AS project_name, t.title, t.status,
				t.blocked_reason IS NOT NULL AS blocked, t.updated_at, p.archived_at AS project_archived_at
			 FROM tasks t JOIN projects p ON p.project_id = t.project_id
			 WHERE ${where.join(" AND ")} ORDER BY t.updated_at DESC, t.id DESC LIMIT ${GROUP_SCAN_MAX + 1}`,
			[owner, ...(scope.projectId !== undefined ? [scope.projectId] : [])],
		);
		// "#131 Desplegar…": the id is part of what matches and of what is shown.
		return pageOf(r.results, (t) => `#${t.id} ${t.title}`, terms, offset, limit, taskView);
	}

	/**
	 * Knowledge (#524, ux-detalle §3): by v57's FTS index over title and text,
	 * each match joined to its entry by primary key where owner, project and
	 * state are checked. A project chosen: its entries and the global ones.
	 * Live entries of live projects (and global ones); `archived` adds an
	 * archived project's, `knowledgeAll` the superseded and invalidated.
	 */
	private async knowledge(
		owner: string,
		text: string,
		terms: string[],
		scope: SearchScope,
		offset: number,
		limit: number,
	): Promise<GroupPage<ReturnType<typeof knowledgeHitView>>> {
		const match = ftsQuery(text);
		if (match === null) throw new SearchError(400, "invalid-query");
		const where = ["k.owner_user_id = ?"];
		const params: unknown[] = [owner];
		if (scope.projectId !== undefined) {
			where.push("(k.project_id = ? OR k.project_id IS NULL)");
			params.push(scope.projectId);
		}
		if (!scope.archived) where.push("(k.project_id IS NULL OR p.archived_at IS NULL)");
		if (!scope.knowledgeAll) where.push("k.state IN ('current', 'unverified')");
		const from = `knowledge_fts f CROSS JOIN knowledge k ON k.id = f.rowid
			LEFT JOIN projects p ON p.project_id = k.project_id
			${NEXT_JOIN}
			WHERE knowledge_fts MATCH ? AND ${where.join(" AND ")}`;
		const [page, count] = await Promise.all([
			dbQuery<KnowledgeHitRow>(
				`SELECT k.*, n.title AS next_title, p.name AS project_name, p.archived_at AS project_archived_at,
					snippet(knowledge_fts, 1, char(57344), char(57345), '…', 24) AS text_snippet
				 FROM ${from} ORDER BY k.updated_at DESC, k.id DESC LIMIT ? OFFSET ?`,
				[match, ...params, limit, offset],
			),
			dbQuery<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`, [match, ...params]),
		]);
		const total = Number(count.results[0]?.n ?? 0);
		const items = page.results.map((k) => knowledgeHitView(k, terms));
		const end = offset + items.length;
		return { items, total, next: end < total ? String(end) : null };
	}

	private async files(
		owner: string,
		terms: string[],
		scope: SearchScope,
		offset: number,
		limit: number,
	): Promise<GroupPage<ReturnType<typeof fileView>>> {
		// Direct files (no project) only with no project chosen, like direct messages.
		const where = [
			"s.owner_user_id = ?",
			"s.deleted_at IS NULL",
			...(scope.projectId !== undefined ? ["s.project_id = ?"] : []),
			...(scope.archived ? [] : ["(s.project_id IS NULL OR p.archived_at IS NULL)"]),
		];
		const r = await dbQuery<FileRow>(
			`SELECT s.id, s.project_id, p.name AS project_name, s.name, s.mime, s.size, s.author_name,
				s.conversation_id, c.title AS conversation_title, s.created_at, p.archived_at AS project_archived_at
			 FROM shared_files s
			 LEFT JOIN projects p ON p.project_id = s.project_id
			 LEFT JOIN conversations c ON c.id = s.conversation_id AND c.owner_user_id = s.owner_user_id
			 WHERE ${where.join(" AND ")} ORDER BY s.id DESC LIMIT ${GROUP_SCAN_MAX + 1}`,
			[owner, ...(scope.projectId !== undefined ? [scope.projectId] : [])],
		);
		return pageOf(r.results, (f) => f.name, terms, offset, limit, fileView);
	}

	private async messages(
		owner: string,
		text: string,
		scope: SearchScope,
		before: number | null,
		limit: number,
	): Promise<GroupPage<ReturnType<typeof messageView>> & { totalCapped: boolean }> {
		const match = ftsQuery(text);
		if (match === null) throw new SearchError(400, "invalid-query");
		// All checked on the row reached by primary key, never in the index.
		// No `reply` rows: a reply's body repeats its request's `result_text`
		// (the trigger that writes it), so each answer would show twice.
		const where = ["m.owner_user_id = ?", "m.kind = 'request'"];
		const params: unknown[] = [owner];
		if (scope.projectId !== undefined) {
			where.push("m.project_id = ?");
			params.push(scope.projectId);
			if (!scope.archived)
				where.push(
					"m.conversation_id IS NOT NULL AND c.archived_at IS NULL AND p.archived_at IS NULL",
				);
		} else if (!scope.archived) {
			// Direct messages (no project) are current; a project's are live only
			// in a live topic of a live project.
			where.push(
				"(m.project_id IS NULL OR (m.conversation_id IS NOT NULL AND c.archived_at IS NULL AND p.archived_at IS NULL))",
			);
		}
		const from = `agent_messages_fts f
			JOIN agent_messages m ON m.id = f.rowid
			LEFT JOIN conversations c ON c.id = m.conversation_id AND c.owner_user_id = m.owner_user_id
			LEFT JOIN projects p ON p.project_id = m.project_id`;
		const cond = `agent_messages_fts MATCH ? AND ${where.join(" AND ")}`;
		const [page, count] = await Promise.all([
			dbQuery<HitRow>(
				// One snippet per column: which one holds the match says whose words
				// matched (the message, or the agent's answer to it).
				`SELECT m.id, m.project_id, p.name AS project_name, m.conversation_id, c.title AS conversation_title,
					(c.archived_at IS NOT NULL OR p.archived_at IS NOT NULL
						OR (m.project_id IS NOT NULL AND m.conversation_id IS NULL)) AS archived,
					m.from_id, m.to_id, m.kind, m.created_at,
					snippet(agent_messages_fts, 0, char(57344), char(57345), '…', 24) AS body_snippet,
					snippet(agent_messages_fts, 1, char(57344), char(57345), '…', 24) AS result_snippet
				 FROM ${from} WHERE ${cond} AND f.rowid < ? ORDER BY f.rowid DESC LIMIT ?`,
				[match, ...params, before ?? Number.MAX_SAFE_INTEGER, limit],
			),
			// Only the first page counts (bounded at the cap).
			before === null
				? dbQuery<{ n: number }>(
						`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${from} WHERE ${cond} LIMIT ${MESSAGE_TOTAL_CAP + 1})`,
						[match, ...params],
					)
				: Promise.resolve(null),
		]);
		const items = page.results.map(messageView);
		const n = count ? Number(count.results[0]?.n ?? 0) : -1;
		const last = items.at(-1);
		return {
			items,
			total: n < 0 ? -1 : Math.min(n, MESSAGE_TOTAL_CAP),
			totalCapped: n > MESSAGE_TOTAL_CAP,
			next: items.length === limit && last ? String(last.id) : null,
		};
	}

	// ── Saved messages ─────────────────────────────────────────────────────

	/** Saves the owner's message; idempotent (`created: false` when it already was). */
	async save(owner: string, messageId: number): Promise<{ created: boolean }> {
		const r = await dbQuery(
			`INSERT INTO saved_messages (owner_user_id, message_id, project_id, conversation_id)
			 SELECT m.owner_user_id, m.id, m.project_id, m.conversation_id FROM agent_messages m
			 WHERE m.owner_user_id = ? AND m.id = ?
			 ON CONFLICT DO NOTHING RETURNING message_id`,
			[owner, messageId],
		);
		if (r.results.length > 0) {
			this.acp.emit(owner, { type: "saved", messageId, saved: true });
			return { created: true };
		}
		const had = await dbQuery(
			"SELECT 1 FROM saved_messages WHERE owner_user_id = ? AND message_id = ?",
			[owner, messageId],
		);
		if (had.results.length > 0) return { created: false };
		throw new SearchError(404, "message-not-found");
	}

	/** Unsaves; idempotent — also for a message that no longer exists. */
	async unsave(owner: string, messageId: number): Promise<void> {
		const r = await dbQuery(
			"DELETE FROM saved_messages WHERE owner_user_id = ? AND message_id = ? RETURNING message_id",
			[owner, messageId],
		);
		if (r.results.length > 0) this.acp.emit(owner, { type: "saved", messageId, saved: false });
	}

	/**
	 * The saved list, most recently saved first, of every project or one; a
	 * message deleted since stays with `exists: false`. `before` is the
	 * `next` of the previous page (`<savedAt>~<messageId>`).
	 */
	async saved(owner: string, projectId: string | null, before: string | null, limit = SAVED_PAGE) {
		let after: [string, number] = ["9999", Number.MAX_SAFE_INTEGER];
		if (before !== null) {
			const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~(\d{1,15})$/.exec(before);
			if (!m) throw new SearchError(400, "invalid-cursor");
			after = [m[1] as string, Number(m[2])];
		}
		if (projectId !== null && !(await this.acp.ownsProjectOrSpace(owner, projectId)))
			throw new SearchError(404, "project-not-found");
		const idx = projectId === null ? "idx_saved_messages_owner" : "idx_saved_messages_project";
		const r = await dbQuery<SavedRow>(
			`SELECT k.message_id, k.created_at AS saved_at, k.project_id, k.conversation_id,
				c.title AS conversation_title, m.id IS NOT NULL AS exists_, m.from_id, m.to_id, m.created_at,
				substr(m.body, 1, ${EXCERPT}) AS body, substr(m.result_text, 1, ${EXCERPT}) AS result
			 FROM saved_messages k INDEXED BY ${idx}
			 LEFT JOIN agent_messages m ON m.id = k.message_id AND m.owner_user_id = k.owner_user_id
			 LEFT JOIN conversations c ON c.id = k.conversation_id AND c.owner_user_id = k.owner_user_id
			 WHERE k.owner_user_id = ? ${projectId === null ? "" : "AND k.project_id = ?"}
				AND (k.created_at, k.message_id) < (?, ?)
			 ORDER BY k.created_at DESC, k.message_id DESC LIMIT ?`,
			[owner, ...(projectId === null ? [] : [projectId]), after[0], after[1], limit],
		);
		const items = r.results.map(savedView);
		const last = items.at(-1);
		return {
			items,
			next: items.length === limit && last ? `${last.savedAt}~${last.messageId}` : null,
		};
	}

	/** Which of these messages the owner saved (a page of a feed), ascending. */
	async savedOf(owner: string, messageIds: number[]): Promise<number[]> {
		if (messageIds.length === 0) return [];
		const r = await dbQuery<{ message_id: number }>(
			`SELECT message_id FROM saved_messages
			 WHERE owner_user_id = ? AND message_id IN (SELECT value FROM json_each(?))`,
			[owner, JSON.stringify(messageIds)],
		);
		return r.results.map((x) => x.message_id).sort((a, b) => a - b);
	}
}

function termsOrThrow(text: string): string[] {
	const terms = termsOf(text);
	if (terms.length === 0) throw new SearchError(400, "invalid-query");
	return terms;
}
