/**
 * acp/knowledge.ts — the project's knowledge (Etapa 6 spec v2 §4 with
 * addendum 1, ux-detalle §9; v57): entries the person and a project's
 * agents write so the next session finds what was learned. Shown as `k<N>`.
 *
 * WHO (spec 4.2, 25.01 ★ / 25.02): an agent's project comes from its
 * credential (`acp.current(agent).project_id`), never from a parameter. It
 * reads its project's entries and the global ones, and writes only in its
 * project; global entries are the person's alone (create, edit, supersede,
 * invalidate). Another project's entry is the same 404 as a missing one.
 * Every read filters owner and project IN its statement (the index, or the
 * entry joined by primary key after the FTS match) — never afterwards.
 *
 * VERIFICATION (4.3, 25.04 ★, addendum 1 P2): the person's entries are born
 * current and verified by her; an agent's are born unverified. The person,
 * or an agent other than the author, verifies. ANY edit not made by the
 * person sends the entry back to unverified (it loses every verification,
 * the person's too). `offeredAutomatically` = current and verified by the
 * person — external sources included: an external entry the person did not
 * verify is never offered.
 *
 * CONTENT (4.4, 25.05 / 25.08): an agent's text goes through the project's
 * redaction, and an entry carrying a secret's value is refused (422
 * `contains-secret`, with its name) whoever writes it; a daily cap of
 * writes per agent; the person's purge removes the entry with its history
 * (one `purged` event without text stays, by trigger). Every write names the
 * version it read (409 `stale`). An archived project's knowledge is read,
 * never written (409 `archived`), like its topics.
 *
 * SIMILAR (spec 5): creating answers 409 `similar` with up to five live
 * entries whose title shares most of its words with the new one (FTS on the
 * title, then the overlap below); the writer chooses — supersede one
 * (`supersedes`) or confirm it is different (`distinct: true`).
 */

import { dbQuery } from "../db.js";
import { intFromEnv } from "../envInt.js";
import type { AcpAgents } from "./agents.js";
import { repoHtml, waitConfigFromEnv } from "./externalWaits.js";
import { redactorFor } from "./projectSecrets.js";
import { fold, foldedMatches, ftsQuery, type Snippet, termsOf } from "./search.js";
import type { TaskActor } from "./tasks.js";

export const CATEGORIES = [
	"decision",
	"procedure",
	"fact",
	"constraint",
	"known-issue",
	"preference",
] as const;
export const STATES = ["current", "unverified", "superseded", "invalidated"] as const;
export const SOURCE_KINDS = ["message", "task", "pr", "file", "url", "none"] as const;
export type Category = (typeof CATEGORIES)[number];
export type KnowledgeState = (typeof STATES)[number];
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const TITLE_MAX = 120;
export const TEXT_MAX_BYTES = 4096;
const REASON_MAX = 300;
const SOURCE_REF_MAX = 500;
/** Unverified for longer than this (ux-detalle P5): the `stale30` filter. */
const STALE_DAYS = 30;
export const PAGE = 50;
const SIMILAR_MAX = 5;
/** Titles [st-contexto] offers at most (spec v2 §5). */
export const OFFER_MAX = 5;
/** Significant words an entry's title shares with the task's to be offered by title. */
export const OFFER_MIN_SHARED = 2;
/**
 * Two titles are «similar» when the words they share are at least this share
 * of the longer one's (folded, ≥ 3 letters, without the most common Spanish
 * and English words). Fixed with a positive and a negative case in
 * knowledge.sqlite.test.ts.
 */
export const SIMILAR_MIN = 0.5;

export class KnowledgeError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

export interface KnowledgeRow {
	id: number;
	owner_user_id: string;
	project_id: string | null;
	title: string;
	text: string;
	category: Category;
	state: KnowledgeState;
	superseded_by: number | null;
	supersedes: number | null;
	invalid_reason: string | null;
	source_kind: SourceKind;
	source_ref: string | null;
	external: number;
	author: string;
	created_at: string;
	updated_at: string;
	updated_by: string;
	verified_at: string | null;
	verified_by: string | null;
	version: number;
	/** The replacement's title, when the read joined it (the list, the search, a frame). */
	next_title?: string | null;
}

interface EventRow {
	id: number;
	actor: string;
	kind: string;
	data: string | null;
	created_at: string;
}

/** Whether the entry reaches an agent's context by itself (§5): the backend says it, never the UI. */
export function offeredAutomatically(k: Pick<KnowledgeRow, "state" | "verified_by">): boolean {
	return k.state === "current" && k.verified_by === "owner";
}

/** Why it is (or is not) offered: the detail's sentence, by code (ux-detalle §1.3). */
function offerReason(k: KnowledgeRow): string {
	if (k.state === "superseded") return "superseded";
	if (k.state === "invalidated") return "invalidated";
	if (offeredAutomatically(k)) return "verified-by-owner";
	return k.state === "unverified" ? "unverified" : "verified-by-agent";
}

export const kid = (id: number) => `k${id}`;

/** The replacement of a superseded entry, by primary key and the same owner (its title for the list). */
export const NEXT_JOIN =
	"LEFT JOIN knowledge n ON n.id = k.superseded_by AND n.owner_user_id = k.owner_user_id";

/** The row as a list shows it (ux-detalle §9, «Lista»). */
export function knowledgeListView(k: KnowledgeRow, matches?: Snippet["matches"]) {
	return {
		id: k.id,
		ref: kid(k.id),
		projectId: k.project_id,
		scope: k.project_id === null ? "global" : "project",
		title: k.title,
		category: k.category,
		state: k.state,
		author: k.author,
		verifiedBy: k.verified_by,
		verifiedAt: k.verified_at,
		external: k.external === 1,
		// The replacement's title for a row of the list (ux-detalle §1.2); null
		// when it was purged or the read did not join it.
		supersededBy:
			k.superseded_by === null
				? null
				: { id: k.superseded_by, ref: kid(k.superseded_by), title: k.next_title ?? null },
		offeredAutomatically: offeredAutomatically(k),
		updatedAt: k.updated_at,
		createdAt: k.created_at,
		version: k.version,
		...(matches ? { matches } : {}),
	};
}

const actorName = (a: TaskActor) => (a.kind === "owner" ? "owner" : a.agent.name);

function str(v: unknown, field: string, max: number, required = true): string | null {
	if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
		if (required) throw new KnowledgeError(400, `${field}-required`);
		return null;
	}
	if (typeof v !== "string") throw new KnowledgeError(400, `bad-${field}`);
	const t = v.trim();
	if ([...t].length > max) throw new KnowledgeError(400, "too-large", { field, max });
	return t;
}

const oneOf = <T extends string>(v: unknown, list: readonly T[], code: string): T => {
	if (typeof v !== "string" || !(list as readonly string[]).includes(v))
		throw new KnowledgeError(400, code, { allowed: list });
	return v as T;
};

const version = (b: Record<string, unknown>): number => {
	if (typeof b.version !== "number" || !Number.isSafeInteger(b.version))
		throw new KnowledgeError(400, "version-required");
	return b.version;
};

/** What a body writes into an entry, validated (the source checked against the project). */
interface Content {
	title: string;
	text: string;
	category: Category;
	sourceKind: SourceKind;
	sourceRef: string | null;
	external: boolean;
}

/** The project's FTS words of a title, for the similarity check. */
const STOP = new Set(
	"que con los las del una por para como sus mas pero sin sobre este esta esto entre cuando hay ser son the and for with from that this not are was".split(
		" ",
	),
);
const words = (t: string) =>
	new Set(
		fold(t)
			.split(/[^\p{L}\p{N}]+/u)
			.filter((w) => w.length >= 3 && !STOP.has(w)),
	);
/** How many of `ws` (already folded words) the title `t` has, whole words. */
export function sharedWords(ws: Set<string>, t: string): number {
	let n = 0;
	for (const w of words(t)) if (ws.has(w)) n++;
	return n;
}
export function titleOverlap(a: string, b: string): number {
	const wa = words(a);
	const wb = words(b);
	if (!wa.size || !wb.size) return 0;
	let shared = 0;
	for (const w of wa) if (wb.has(w)) shared++;
	return shared / Math.max(wa.size, wb.size);
}

/** An entry's source as the detail shows it (`show`). */
export interface KnowledgeSource {
	kind: SourceKind;
	ref: string | null;
	/** The backend's sentence: «#22 título», «Mensaje de @arq en «tema»», «PR #12», a path; null for a URL or none. */
	label: string | null;
	/** Where it opens outside the app (GitHub, the URL); null when there is none. */
	url: string | null;
	/** The message or task is not there (deleted, or not the caller's to see). */
	gone: boolean;
	/** A message's time, for the reader's clock. */
	at: string | null;
	/** A message's topic, for its link in the app. */
	conversationId: string | null;
}

/** A title in a label: one line, cut at 60 like the prompt's header (acp-runtime/header.mjs). */
const TITLE_CUT = 60;
export function shortTitle(t: string): string {
	const one = t.replace(/\s+/g, " ").trim();
	return one.length > TITLE_CUT ? `${one.slice(0, TITLE_CUT - 1)}…` : one;
}

export class AcpKnowledge {
	constructor(
		private readonly acp: AcpAgents,
		/** Writes an agent may do per UTC day (ACP_KNOWLEDGE_DAILY). */
		private readonly dailyCap = intFromEnv(process.env, "ACP_KNOWLEDGE_DAILY", 30, 0),
		/** GitHub's API base (ACP_GITHUB_API_URL): a PR's or a file's address is its web host. */
		private readonly githubApiUrl = waitConfigFromEnv().githubApiUrl,
	) {}

	private async publish(
		ownerUserId: string,
		k: KnowledgeRow | null,
		purged?: { id: number; projectId: string | null },
	) {
		// A frame carries the list view whole: a superseded entry its replacement's title.
		if (k && k.superseded_by !== null && k.next_title === undefined)
			k = { ...k, next_title: (await this.row(ownerUserId, k.superseded_by))?.title ?? null };
		this.acp.emit(ownerUserId, {
			type: "knowledge",
			...(k ? { knowledge: knowledgeListView(k) } : { purged }),
		});
	}

	/**
	 * The project an agent reads and writes in: its credential's, alive; a
	 * person names one (or none = global). An agent in no live project: 409.
	 */
	private agentProject(actor: TaskActor): string {
		if (actor.kind !== "agent") throw new Error("agent only");
		const p = this.acp.current(actor.agent).project_id;
		if (!p) throw new KnowledgeError(409, "no-project");
		return p;
	}

	private async projectLive(ownerUserId: string, projectId: string): Promise<boolean | null> {
		const r = await dbQuery<{ archived_at: string | null }>(
			"SELECT archived_at FROM projects WHERE project_id = ? AND owner_user_id = ?",
			[projectId, ownerUserId],
		);
		const p = r.results[0];
		return p ? p.archived_at === null : null;
	}

	/**
	 * One entry the caller may see, or the same 404 for missing and foreign.
	 * `read`: also an entry of a project the Manager may read (8B, L4) — only
	 * `show` passes it; a write keeps the agent's own project.
	 */
	private async visible(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		read = false,
	): Promise<KnowledgeRow> {
		const n = typeof id === "string" ? Number(id.replace(/^k/, "")) : id;
		if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0)
			throw new KnowledgeError(404, "not-found");
		const project = actor.kind === "agent" ? this.agentProject(actor) : null;
		const r = await dbQuery<KnowledgeRow>(
			`SELECT * FROM knowledge WHERE id = ?1 AND owner_user_id = ?2
			 AND (?3 IS NULL OR project_id IS NULL OR project_id = ?3)`,
			[n, ownerUserId, project],
		);
		let k = r.results[0];
		if (!k && read && actor.kind === "agent" && actor.agent.profile === "manager") {
			const other = await this.row(ownerUserId, n);
			if (
				other?.project_id &&
				(await this.acp.readableProject(actor.agent, other.project_id)) !== null
			)
				k = other;
		}
		if (!k) throw new KnowledgeError(404, "not-found");
		return k;
	}

	/** May `actor` change `k` at all: a global entry is the person's; an archived project's, nobody's. */
	private async writable(ownerUserId: string, actor: TaskActor, k: KnowledgeRow): Promise<void> {
		if (k.project_id === null && actor.kind !== "owner")
			throw new KnowledgeError(403, "global-owner-only", {
				message: "lo global lo escribe solo la persona",
			});
		if (k.project_id !== null && !(await this.projectLive(ownerUserId, k.project_id)))
			throw new KnowledgeError(409, "archived");
	}

	/** An agent's writes today (UTC) against the cap; the person has none. */
	private async underCap(ownerUserId: string, actor: TaskActor): Promise<void> {
		if (actor.kind !== "agent") return;
		const r = await dbQuery<{ n: number }>(
			`SELECT COUNT(*) AS n FROM knowledge_events WHERE owner_user_id = ? AND actor = ?
			 AND created_at >= strftime('%Y-%m-%dT00:00:00.000Z', 'now')`,
			[ownerUserId, actor.agent.name],
		);
		const used = Number(r.results[0]?.n ?? 0);
		if (used >= this.dailyCap)
			throw new KnowledgeError(429, "daily-cap", {
				limit: this.dailyCap,
				used,
				message: `llegaste al tope de ${this.dailyCap} escrituras de conocimiento por día`,
			});
	}

	/**
	 * A secret's value in what is written is refused (4.4), whoever writes;
	 * the answer names the secret, never its value. The text is the agent's
	 * own otherwise: nothing else to redact once nothing matched.
	 */
	private async noSecret(ownerUserId: string, parts: Array<string | null>) {
		const redact = await redactorFor(ownerUserId);
		for (const p of parts) {
			if (!p) continue;
			const out = redact(p);
			if (out !== p) {
				const name = /\[secreto:([A-Z][A-Z0-9_]*)\]/.exec(out)?.[1] ?? null;
				throw new KnowledgeError(422, "contains-secret", { secret: name });
			}
		}
	}

	/** Title, text, category and source of a body, checked against the project. */
	private async content(
		ownerUserId: string,
		actor: TaskActor,
		projectId: string | null,
		b: Record<string, unknown>,
		prior?: KnowledgeRow,
	): Promise<Content> {
		const title = str(b.title ?? prior?.title, "title", TITLE_MAX) as string;
		const text = (b.text ?? prior?.text) as unknown;
		if (typeof text !== "string" || !text.trim()) throw new KnowledgeError(400, "text-required");
		const bytes = Buffer.byteLength(text, "utf8");
		if (bytes > TEXT_MAX_BYTES)
			throw new KnowledgeError(413, "too-large", {
				field: "text",
				maxBytes: TEXT_MAX_BYTES,
				bytes,
			});
		const category = oneOf(b.category ?? prior?.category, CATEGORIES, "bad-category");
		const src = (b.source ??
			(prior ? { kind: prior.source_kind, ref: prior.source_ref } : { kind: "none" })) as
			| { kind?: unknown; ref?: unknown }
			| undefined;
		const sourceKind = oneOf(src?.kind ?? "none", SOURCE_KINDS, "bad-source");
		let sourceRef: string | null = null;
		// External sticks for an agent: only the person clears it (an agent
		// turning it off would make outside text look like the project's own).
		let external =
			actor.kind === "owner" && b.external !== undefined
				? b.external === true
				: b.external === true || prior?.external === 1;
		if (sourceKind !== "none") {
			sourceRef = str(String(src?.ref ?? ""), "source-ref", SOURCE_REF_MAX) as string;
			if (sourceKind === "task") {
				const n = Number(sourceRef);
				const t = await dbQuery(
					"SELECT 1 FROM tasks WHERE id = ? AND owner_user_id = ? AND project_id IS ?",
					[Number.isSafeInteger(n) ? n : -1, ownerUserId, projectId],
				);
				if (!t.results.length) throw new KnowledgeError(404, "task-not-found", { task: sourceRef });
				sourceRef = String(n);
			} else if (sourceKind === "message") {
				const n = Number(sourceRef);
				const m = await dbQuery<{ from_id: string; to_id: string; wait_id: number | null }>(
					"SELECT from_id, to_id, wait_id FROM agent_messages WHERE id = ? AND owner_user_id = ? AND project_id IS ?",
					[Number.isSafeInteger(n) ? n : -1, ownerUserId, projectId],
				);
				const msg = m.results[0];
				// An agent names only a message of its own (to or from it): another's text is not its to file.
				if (
					!msg ||
					(actor.kind === "agent" &&
						msg.from_id !== actor.agent.name &&
						msg.to_id !== actor.agent.name)
				)
					throw new KnowledgeError(404, "message-not-found", { message: sourceRef });
				// A GitHub result (a wait's delivery) is data from outside (§4h).
				if (msg.from_id === "system" && msg.wait_id !== null) external = true;
				sourceRef = String(n);
			} else if (sourceKind === "pr") {
				if (!/^(\d+|https:\/\/\S+)$/.test(sourceRef))
					throw new KnowledgeError(400, "bad-source-ref", { kind: "pr" });
			} else if (sourceKind === "url") {
				if (!/^https:\/\/\S+$/.test(sourceRef))
					throw new KnowledgeError(400, "bad-source-ref", { kind: "url" });
				external = true;
			} else if (sourceKind === "file") {
				if (sourceRef.startsWith("/") || sourceRef.split("/").includes(".."))
					throw new KnowledgeError(400, "bad-source-ref", { kind: "file" });
			}
		}
		await this.noSecret(ownerUserId, [title, text, sourceRef]);
		return { title, text: text.trim(), category, sourceKind, sourceRef, external };
	}

	/** Live entries of the caller's reach whose title looks like `title` (spec 5's consolidation). */
	async similar(ownerUserId: string, projectId: string | null, title: string, except?: number) {
		// Any of its words (each a prefix); the overlap below decides.
		const ws = [...words(title)];
		if (!ws.length) return [];
		const q = ws.map((w) => `"${w.replace(/"/g, '""')}"*`).join(" OR ");
		const r = await dbQuery<KnowledgeRow>(
			`SELECT k.* FROM knowledge_fts f CROSS JOIN knowledge k ON k.id = f.rowid
			 WHERE knowledge_fts MATCH ?1 AND k.owner_user_id = ?2 AND (k.project_id IS NULL OR k.project_id IS ?3)
				AND k.state IN ('current', 'unverified') AND k.id IS NOT ?4
			 ORDER BY rank LIMIT 50`,
			[`title : (${q})`, ownerUserId, projectId, except ?? null],
		);
		return r.results
			.map((k) => ({ k, score: titleOverlap(title, k.title) }))
			.filter((x) => x.score >= SIMILAR_MIN)
			.sort((a, b) => b.score - a.score)
			.slice(0, SIMILAR_MAX)
			.map(({ k }) => ({
				id: k.id,
				ref: kid(k.id),
				title: k.title,
				state: k.state,
				author: k.author,
				verifiedBy: k.verified_by,
				updatedAt: k.updated_at,
				// What «Guardar y reemplazar» names as the version it read (`supersedes` + `version`).
				version: k.version,
				excerpt: k.text.split("\n").slice(0, 4).join("\n").slice(0, 300),
			}));
	}

	/**
	 * A new entry (or the replacement of one: `supersedes` + its `version`).
	 * Without `distinct` or `supersedes`, similar live entries answer 409
	 * `similar` and nothing is written.
	 */
	async create(ownerUserId: string, actor: TaskActor, body: unknown): Promise<KnowledgeRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		let projectId: string | null;
		if (actor.kind === "agent") {
			if (b.scope === "global") throw new KnowledgeError(403, "global-owner-only");
			projectId = this.agentProject(actor);
		} else if (b.scope === "global") projectId = null;
		else {
			projectId = typeof b.projectId === "string" ? b.projectId : null;
			if (!projectId) throw new KnowledgeError(400, "project-required");
		}
		if (projectId !== null) {
			const live = await this.projectLive(ownerUserId, projectId);
			if (live === null) throw new KnowledgeError(404, "project-not-found");
			if (!live) throw new KnowledgeError(409, "archived");
		}
		let old: KnowledgeRow | null = null;
		if (b.supersedes !== undefined && b.supersedes !== null) {
			old = await this.visible(ownerUserId, actor, b.supersedes);
			await this.writable(ownerUserId, actor, old);
			if (old.state === "superseded" || old.state === "invalidated")
				throw new KnowledgeError(409, "not-live", { state: old.state });
			// A replacement stays where the entry was: a project's in its project, a global one global.
			if (old.project_id !== projectId)
				throw new KnowledgeError(409, "other-scope", { projectId: old.project_id });
		}
		await this.underCap(ownerUserId, actor);
		const c = await this.content(ownerUserId, actor, projectId, b);
		if (!old && b.distinct !== true) {
			const similar = await this.similar(ownerUserId, projectId, c.title);
			if (similar.length) throw new KnowledgeError(409, "similar", { similar });
		}
		const who = actorName(actor);
		const byOwner = actor.kind === "owner";
		const r = await dbQuery<KnowledgeRow>(
			`INSERT INTO knowledge (owner_user_id, project_id, title, text, category, state, supersedes,
				source_kind, source_ref, external, author, updated_by, verified_at, verified_by)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11,
				CASE WHEN ?12 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END, CASE WHEN ?12 THEN 'owner' END
			 WHERE ?7 IS NULL OR EXISTS (SELECT 1 FROM knowledge o WHERE o.id = ?7 AND o.owner_user_id = ?1
				AND o.version = ?13 AND o.state IN ('current', 'unverified'))
			 RETURNING *`,
			[
				ownerUserId,
				projectId,
				c.title,
				c.text,
				c.category,
				byOwner ? "current" : "unverified",
				old?.id ?? null,
				c.sourceKind,
				c.sourceRef,
				c.external ? 1 : 0,
				who,
				byOwner ? 1 : 0,
				old ? version(b) : null,
			],
		);
		const k = r.results[0];
		if (!k) throw await this.staleOf(ownerUserId, old as KnowledgeRow);
		await this.publish(ownerUserId, k);
		if (old) {
			const now = await this.row(ownerUserId, old.id);
			if (now) await this.publish(ownerUserId, now);
		}
		return k;
	}

	/** An edit: title, text, category or source. Not by the person ⇒ back to unverified (P2). */
	async update(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		body: unknown,
	): Promise<KnowledgeRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const v = version(b);
		const k = await this.visible(ownerUserId, actor, id);
		await this.writable(ownerUserId, actor, k);
		if (k.state === "superseded" || k.state === "invalidated")
			throw new KnowledgeError(409, "not-live", { state: k.state });
		await this.underCap(ownerUserId, actor);
		const c = await this.content(ownerUserId, actor, k.project_id, b, k);
		const byOwner = actor.kind === "owner";
		const r = await dbQuery<KnowledgeRow>(
			`UPDATE knowledge SET title = ?1, text = ?2, category = ?3, source_kind = ?4, source_ref = ?5, external = ?6,
				state = CASE WHEN ?7 THEN state ELSE 'unverified' END,
				verified_at = CASE WHEN ?7 THEN verified_at END, verified_by = CASE WHEN ?7 THEN verified_by END,
				updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = ?8, version = version + 1
			 WHERE id = ?9 AND owner_user_id = ?10 AND version = ?11 AND state IN ('current', 'unverified')
			 RETURNING *`,
			[
				c.title,
				c.text,
				c.category,
				c.sourceKind,
				c.sourceRef,
				c.external ? 1 : 0,
				byOwner ? 1 : 0,
				actorName(actor),
				k.id,
				ownerUserId,
				v,
			],
		);
		return this.written(ownerUserId, k, r.results[0]);
	}

	/**
	 * Verified: by the person (any live entry not yet hers), or by an agent other
	 * than its author (an unverified one). An agent's verification never makes it
	 * offered by itself (4.3).
	 */
	async verify(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		body: unknown,
	): Promise<KnowledgeRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const v = version(b);
		const k = await this.visible(ownerUserId, actor, id);
		await this.writable(ownerUserId, actor, k);
		const who = actorName(actor);
		if (actor.kind === "agent") {
			// Its author, or the agent whose edit made it unverified: an agent
			// never verifies its own text (the version guard below keeps it so
			// if it edits in between).
			if (k.author === who || k.updated_by === who)
				throw new KnowledgeError(403, "self-verify", {
					message: "la verifica otro: la persona o un agente que no la escribió ni la editó",
				});
			if (k.state !== "unverified")
				throw new KnowledgeError(409, "not-unverified", { state: k.state });
		} else if (!(k.state === "unverified" || (k.state === "current" && k.verified_by !== "owner")))
			throw new KnowledgeError(409, k.state === "current" ? "already-verified" : "not-live", {
				state: k.state,
			});
		await this.underCap(ownerUserId, actor);
		const r = await dbQuery<KnowledgeRow>(
			`UPDATE knowledge SET state = 'current', verified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), verified_by = ?1,
				updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = ?1, version = version + 1
			 WHERE id = ?2 AND owner_user_id = ?3 AND version = ?4 AND state IN ('current', 'unverified')
			 RETURNING *`,
			[who, k.id, ownerUserId, v],
		);
		return this.written(ownerUserId, k, r.results[0]);
	}

	async invalidate(
		ownerUserId: string,
		actor: TaskActor,
		id: unknown,
		body: unknown,
	): Promise<KnowledgeRow> {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const v = version(b);
		const k = await this.visible(ownerUserId, actor, id);
		await this.writable(ownerUserId, actor, k);
		if (k.state === "superseded" || k.state === "invalidated")
			throw new KnowledgeError(409, "not-live", { state: k.state });
		const reason = str(b.reason, "reason", REASON_MAX, false);
		await this.noSecret(ownerUserId, [reason]);
		await this.underCap(ownerUserId, actor);
		const r = await dbQuery<KnowledgeRow>(
			`UPDATE knowledge SET state = 'invalidated', invalid_reason = ?1,
				updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = ?2, version = version + 1
			 WHERE id = ?3 AND owner_user_id = ?4 AND version = ?5 AND state IN ('current', 'unverified')
			 RETURNING *`,
			[reason, actorName(actor), k.id, ownerUserId, v],
		);
		return this.written(ownerUserId, k, r.results[0]);
	}

	/**
	 * «Reiniciar memoria completa» (ajustes §6.2): every live entry of the
	 * Manager's space becomes `invalidated`, the row and its history kept. An
	 * invalidated entry is never injected, searched (without `--all`) nor
	 * offered as similar (§6.3). Repeating it is a no-op. Returns how many.
	 */
	async archiveSpace(ownerUserId: string, spaceId: string, reason: string): Promise<number> {
		const r = await dbQuery<KnowledgeRow>(
			`UPDATE knowledge SET state = 'invalidated', invalid_reason = ?1,
				updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'owner', version = version + 1
			 WHERE owner_user_id = ?2 AND project_id = ?3 AND state IN ('current', 'unverified')
			 RETURNING *`,
			[reason, ownerUserId, spaceId],
		);
		for (const k of r.results) await this.publish(ownerUserId, k);
		return r.results.length;
	}

	/** The person removes an entry WITH its history (25.08); one event without text stays (trigger). */
	async purge(ownerUserId: string, actor: TaskActor, id: unknown): Promise<void> {
		if (actor.kind !== "owner") throw new KnowledgeError(403, "owner-only");
		const k = await this.visible(ownerUserId, actor, id);
		await dbQuery("DELETE FROM knowledge WHERE id = ? AND owner_user_id = ?", [k.id, ownerUserId]);
		await this.publish(ownerUserId, null, { id: k.id, projectId: k.project_id });
	}

	private async written(ownerUserId: string, before: KnowledgeRow, k: KnowledgeRow | undefined) {
		if (!k) throw await this.staleOf(ownerUserId, before);
		await this.publish(ownerUserId, k);
		return k;
	}

	/** Nothing written: it changed (409 `stale`, with how it is now) or it is gone (404). */
	private async staleOf(ownerUserId: string, before: KnowledgeRow): Promise<KnowledgeError> {
		const now = await this.row(ownerUserId, before.id);
		if (!now) return new KnowledgeError(404, "not-found");
		return new KnowledgeError(409, "stale", { knowledge: knowledgeListView(now) });
	}

	private async row(ownerUserId: string, id: number): Promise<KnowledgeRow | null> {
		const r = await dbQuery<KnowledgeRow>(
			"SELECT * FROM knowledge WHERE id = ? AND owner_user_id = ?",
			[id, ownerUserId],
		);
		return r.results[0] ?? null;
	}

	/**
	 * A page of entries, newest change first (ux-detalle §9 «Lista»). The
	 * person names the project (its entries and the global ones; `scope`
	 * narrows to one of the two) or none (global only); an agent reads its own
	 * project's and the global ones. `q`: FTS over title and text, joined to
	 * the entry by primary key where owner and project are filtered.
	 */
	async list(ownerUserId: string, actor: TaskActor, query: Record<string, unknown>) {
		let projectId: string | null;
		const named = query.project ?? query.projectId;
		if (
			actor.kind === "agent" &&
			actor.agent.profile === "manager" &&
			typeof named === "string" &&
			named
		) {
			// 8B (L4, ajustes §9.4): a project on its list, by id or exact name; any
			// other the same 404, so the list says nothing of what exists.
			const pid = await this.acp.readableProject(actor.agent, named);
			if (pid === null) throw new KnowledgeError(404, "project-not-found");
			projectId = pid;
		} else if (actor.kind === "agent") projectId = this.agentProject(actor);
		else {
			projectId = typeof query.projectId === "string" && query.projectId ? query.projectId : null;
			if (projectId !== null && (await this.projectLive(ownerUserId, projectId)) === null)
				throw new KnowledgeError(404, "project-not-found");
		}
		const scope = query.scope === "project" || query.scope === "global" ? query.scope : "all";
		const wantProject = projectId !== null && scope !== "global";
		const wantGlobal = scope !== "project";
		const state = typeof query.state === "string" ? query.state : "live";
		const states: readonly string[] =
			state === "all"
				? STATES
				: state === "live" || state === "stale30"
					? ["current", "unverified"]
					: (STATES as readonly string[]).includes(state)
						? [state]
						: (() => {
								throw new KnowledgeError(400, "bad-state");
							})();
		const category =
			query.category === undefined || query.category === ""
				? null
				: oneOf(query.category, CATEGORIES, "bad-category");
		const author =
			typeof query.author === "string" && query.author ? query.author.replace(/^@/, "") : null;
		const before = typeof query.before === "string" && query.before ? query.before : null;
		const q = typeof query.q === "string" && query.q.trim() ? ftsQuery(query.q) : null;
		const terms = q ? termsOf(query.q as string) : [];
		// Two ranges by idx_knowledge_project (the project's, the global ones),
		// each filtered here; or the FTS match, joined by primary key.
		const scopeSql = `((?2 AND k.project_id = ?3) OR (?4 AND k.project_id IS NULL))`;
		const filters = `k.owner_user_id = ?1 AND ${scopeSql}
			AND k.state IN (SELECT value FROM json_each(?5))
			AND (?6 IS NULL OR k.category = ?6) AND (?7 IS NULL OR k.author = ?7)
			AND (?8 = 0 OR COALESCE(k.verified_at, k.created_at) < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${STALE_DAYS} days'))`;
		const params = [
			ownerUserId,
			wantProject ? 1 : 0,
			projectId,
			wantGlobal ? 1 : 0,
			JSON.stringify(states),
			category,
			author,
			state === "stale30" ? 1 : 0,
		];
		const rows = q
			? (
					await dbQuery<KnowledgeRow>(
						`SELECT k.*, n.title AS next_title FROM knowledge_fts f CROSS JOIN knowledge k ON k.id = f.rowid
						 ${NEXT_JOIN}
						 WHERE knowledge_fts MATCH ?9 AND ${filters} AND (?10 IS NULL OR k.updated_at < ?10)
						 ORDER BY k.updated_at DESC, k.id DESC LIMIT ${PAGE + 1}`,
						[...params, q, before],
					)
				).results
			: (
					await dbQuery<KnowledgeRow>(
						`SELECT k.*, n.title AS next_title FROM knowledge k INDEXED BY idx_knowledge_project
						 ${NEXT_JOIN}
						 WHERE ${filters} AND (?9 IS NULL OR k.updated_at < ?9)
						 ORDER BY k.updated_at DESC, k.id DESC LIMIT ${PAGE + 1}`,
						[...params, before],
					)
				).results;
		const page = rows.slice(0, PAGE);
		const filtered = await dbQuery<{ n: number }>(
			q
				? `SELECT COUNT(*) AS n FROM knowledge_fts f CROSS JOIN knowledge k ON k.id = f.rowid WHERE knowledge_fts MATCH ?9 AND ${filters}`
				: `SELECT COUNT(*) AS n FROM knowledge k INDEXED BY idx_knowledge_project WHERE ${filters}`,
			q ? [...params, q] : params,
		);
		const counts = await dbQuery<{ total: number; authors: string | null }>(
			`SELECT COUNT(*) AS total, json_group_array(DISTINCT k.author) AS authors FROM knowledge k INDEXED BY idx_knowledge_project
			 WHERE k.owner_user_id = ?1 AND ${scopeSql}`,
			params.slice(0, 4),
		);
		return {
			entries: page.map((k) =>
				knowledgeListView(k, terms.length ? (foldedMatches(k.title, terms) ?? []) : undefined),
			),
			total: Number(counts.results[0]?.total ?? 0),
			filtered: Number(filtered.results[0]?.n ?? 0),
			authors: JSON.parse(counts.results[0]?.authors ?? "[]") as string[],
			next: rows.length > PAGE ? (page.at(-1)?.updated_at ?? null) : null,
		};
	}

	/**
	 * The titles [st-contexto] offers with a task (spec v2 §5, #524): up to
	 * five entries offered automatically (current, verified by the person) of
	 * the agent's project or global — first those whose source is the task or
	 * one of its ancestors (by idx_knowledge_task), then the best FTS matches
	 * of the task's title. Never a text, never an invalidated one.
	 */
	async offerFor(
		ownerUserId: string,
		projectId: string | null,
		taskId: number | null,
	): Promise<Array<{ id: number; title: string; state: KnowledgeState }>> {
		if (taskId === null) return [];
		const scoped =
			"k.owner_user_id = ?1 AND (k.project_id IS NULL OR k.project_id IS ?2) AND k.state = 'current' AND k.verified_by = 'owner'";
		const linked = await dbQuery<{ id: number; title: string; state: KnowledgeState }>(
			`WITH RECURSIVE up(id, depth) AS (
				SELECT CAST(?3 AS INTEGER), 0
				UNION ALL SELECT t.parent_id, up.depth + 1 FROM up CROSS JOIN tasks t ON t.id = up.id
				WHERE t.owner_user_id = ?1 AND t.parent_id IS NOT NULL AND up.depth < 8)
			 SELECT k.id, k.title, k.state FROM up CROSS JOIN knowledge k
			 WHERE k.source_kind = 'task' AND k.source_ref = CAST(up.id AS TEXT) AND ${scoped}
			 ORDER BY up.depth, k.updated_at DESC LIMIT ${OFFER_MAX}`,
			[ownerUserId, projectId, taskId],
		);
		const out = linked.results;
		if (out.length >= OFFER_MAX) return out;
		const title = await dbQuery<{ title: string }>(
			"SELECT title FROM tasks WHERE id = ? AND owner_user_id = ?",
			[taskId, ownerUserId],
		);
		// By the task's title: entry TITLES sharing at least OFFER_MIN_SHARED of its
		// significant words, whole words (no prefixes). One shared word is noise:
		// with dozens of entries nearly every task would get five unrelated titles.
		const taskWords = words(title.results[0]?.title ?? "");
		if (taskWords.size < OFFER_MIN_SHARED) return out;
		const q = [...taskWords].map((w) => `"${w.replace(/"/g, '""')}"`).join(" OR ");
		const matched = await dbQuery<{ id: number; title: string; state: KnowledgeState }>(
			`SELECT k.id, k.title, k.state FROM knowledge_fts f CROSS JOIN knowledge k ON k.id = f.rowid
			 WHERE knowledge_fts MATCH ?3 AND ${scoped} AND k.id NOT IN (SELECT value FROM json_each(?4))
			 ORDER BY rank LIMIT 50`,
			[ownerUserId, projectId, `title : (${q})`, JSON.stringify(out.map((k) => k.id))],
		);
		const close = matched.results.filter(
			(k) => sharedWords(taskWords, k.title) >= OFFER_MIN_SHARED,
		);
		return [...out, ...close.slice(0, OFFER_MAX - out.length)];
	}

	/** What was offered with a message (25.07): kept by id, whatever happens to the entries. */
	async recordOffers(
		ownerUserId: string,
		messageId: number,
		agent: string,
		taskId: number | null,
		ids: number[],
	): Promise<void> {
		if (!ids.length) return;
		await dbQuery(
			`INSERT OR IGNORE INTO knowledge_offers (owner_user_id, message_id, knowledge_id, agent, task_id)
			 SELECT ?1, ?2, value, ?3, ?4 FROM json_each(?5)`,
			[ownerUserId, messageId, agent, taskId, JSON.stringify(ids)],
		);
	}

	/** One entry whole (ux-detalle §9 «Detalle»): its text, source, history and why it is offered. */
	async show(ownerUserId: string, actor: TaskActor, id: unknown) {
		const k = await this.visible(ownerUserId, actor, id, true);
		const [events, next, offered, source] = await Promise.all([
			dbQuery<EventRow>(
				"SELECT id, actor, kind, data, created_at FROM knowledge_events WHERE owner_user_id = ? AND knowledge_id = ? ORDER BY id",
				[ownerUserId, k.id],
			),
			k.superseded_by === null ? null : this.row(ownerUserId, k.superseded_by),
			dbQuery<{ n: number; agent: string | null; task_id: number | null; at: string | null }>(
				`SELECT COUNT(*) AS n, agent, task_id, MAX(created_at) AS at FROM knowledge_offers
				 WHERE owner_user_id = ? AND knowledge_id = ?`,
				[ownerUserId, k.id],
			),
			this.source(ownerUserId, actor, k),
		]);
		const o = offered.results[0];
		return {
			...knowledgeListView(k),
			text: k.text,
			source,
			linkedTasks: k.source_kind === "task" && k.source_ref ? [Number(k.source_ref)] : [],
			invalidReason: k.invalid_reason,
			supersededBy:
				k.superseded_by === null
					? null
					: { id: k.superseded_by, ref: kid(k.superseded_by), title: next?.title ?? null },
			offerReason: offerReason(k),
			offered: {
				count: Number(o?.n ?? 0),
				last: o?.at ? { agent: o.agent, taskId: o.task_id, at: o.at } : null,
			},
			history: events.results.map((e) => ({
				at: e.created_at,
				actor: e.actor,
				kind: e.kind,
				detail: e.data ? (JSON.parse(e.data) as Record<string, unknown>) : null,
			})),
		};
	}

	/**
	 * The source as the detail says it (ux-detalle §1.3, §9; @architect #7689):
	 * one read by primary key per kind, filtered by owner and by the entry's
	 * project — only here, never in the list. A message's label is who wrote
	 * it, its topic's title and when (`at`, for the reader's clock), never its
	 * text; a message deleted, or one the caller may not see (an agent: only
	 * its own), is `gone` with no label — the same answer, so it tells nothing
	 * of another's. A PR or a file gets its GitHub address from the project's
	 * repo; without one (or for a global entry) `url` is null and the
	 * reference is shown as text. A URL goes back as it was stored (it is
	 * https by the write's check); its domain is the UI's.
	 */
	private async source(
		ownerUserId: string,
		actor: TaskActor,
		k: KnowledgeRow,
	): Promise<KnowledgeSource> {
		const kind = k.source_kind;
		const ref = k.source_ref;
		const base = { kind, ref, label: null, url: null, gone: false, at: null, conversationId: null };
		if (kind === "none" || ref === null) return { ...base, ref: null };
		if (kind === "url") return { ...base, url: ref };
		if (kind === "task") {
			// `tasks.project_id` is NOT NULL: for a global entry (`project_id IS NULL`)
			// this finds nothing and the source is `gone`, so no task title of one
			// project reaches an agent of another through a global entry.
			const t = await dbQuery<{ title: string }>(
				"SELECT title FROM tasks WHERE id = ? AND owner_user_id = ? AND project_id IS ?",
				[Number(ref), ownerUserId, k.project_id],
			);
			const row = t.results[0];
			return row ? { ...base, label: `#${ref} ${shortTitle(row.title)}` } : { ...base, gone: true };
		}
		if (kind === "message") {
			const m = await dbQuery<{
				from_id: string;
				to_id: string;
				created_at: string;
				conversation_id: string | null;
				title: string | null;
			}>(
				`SELECT m.from_id, m.to_id, m.created_at, m.conversation_id, c.title
				 FROM agent_messages m
				 LEFT JOIN conversations c ON c.id = m.conversation_id AND c.owner_user_id = m.owner_user_id
				 WHERE m.id = ? AND m.owner_user_id = ? AND m.project_id IS ?`,
				[Number(ref), ownerUserId, k.project_id],
			);
			const msg = m.results[0];
			const mine =
				actor.kind !== "agent" ||
				(msg && (msg.from_id === actor.agent.name || msg.to_id === actor.agent.name));
			if (!msg || !mine) return { ...base, gone: true };
			// A GitHub result delivered by the system is not an agent's message.
			const who =
				msg.from_id === "owner"
					? "Mensaje tuyo"
					: msg.from_id === "system"
						? "Aviso de Shared Terminal"
						: `Mensaje de @${msg.from_id}`;
			const where = msg.title ? ` en «${shortTitle(msg.title)}»` : "";
			return {
				...base,
				label: `${who}${where}`,
				at: msg.created_at,
				conversationId: msg.conversation_id,
			};
		}
		// pr · file: the project's repo.
		const repo =
			k.project_id === null
				? null
				: ((
						await dbQuery<{ repo: string | null }>(
							"SELECT repo FROM projects WHERE project_id = ? AND owner_user_id = ?",
							[k.project_id, ownerUserId],
						)
					).results[0]?.repo ?? null);
		const web = repo ? repoHtml(this.githubApiUrl, repo) : null;
		if (kind === "pr") {
			if (/^https:\/\//.test(ref)) return { ...base, label: "PR", url: ref };
			return { ...base, label: `PR #${ref}`, url: web ? `${web}/pull/${ref}` : null };
		}
		// A file: its path was checked at the write (relative, no «..»); each segment escaped.
		const path = ref.split("/").map(encodeURIComponent).join("/");
		return { ...base, label: ref, url: web ? `${web}/blob/HEAD/${path}` : null };
	}
}
