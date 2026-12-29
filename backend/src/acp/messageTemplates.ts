/**
 * acp/messageTemplates.ts — the person's message templates (Release 5, #938):
 * reusable texts the composer inserts, global (`projectId` null) or of one
 * project. Only text: no variables, no recipients. Owner-only; an agent
 * never reads or writes them.
 *
 * Every write decides in ONE statement (the cap, the name's uniqueness in
 * its scope, the owner): two concurrent requests never pass both, and a
 * constraint is never left to raise — when the statement writes nothing, a
 * read says why.
 */

import { dbQuery } from "../db.js";

/** Templates per owner (as session templates). */
export const MAX_MESSAGE_TEMPLATES = 100;
const MAX_TEMPLATE_NAME = 60;
const MAX_TEMPLATE_BODY = 8000;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
// Control characters in a name (it is one line in a list); a body keeps
// newlines and tabs but no NUL or other C0 control.
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const NAME_BAD = /[\u0000-\u001f\u007f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const BODY_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class TemplateError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

interface Row {
	id: number;
	project_id: string | null;
	project_name: string | null;
	project_archived: string | null;
	name: string;
	body: string;
	uses: number;
	created_at: string;
	updated_at: string;
}

interface MessageTemplate {
	id: number;
	name: string;
	body: string;
	projectId: string | null;
	/** The project's name; null for a global one. */
	projectName: string | null;
	/** Its project was archived (the template stays; only the list shows it). */
	projectArchived: boolean;
	uses: number;
	createdAt: string;
	updatedAt: string;
}

const view = (r: Row): MessageTemplate => ({
	id: r.id,
	name: r.name,
	body: r.body,
	projectId: r.project_id,
	projectName: r.project_name,
	projectArchived: r.project_archived !== null,
	uses: r.uses,
	createdAt: r.created_at,
	updatedAt: r.updated_at,
});

// The project by its primary key, after the owner's rows were found by index.
const SELECT = `SELECT t.id, t.project_id, p.name AS project_name, p.archived_at AS project_archived,
	t.name, t.body, t.uses, t.created_at, t.updated_at
	FROM message_templates t LEFT JOIN projects p ON p.project_id = t.project_id`;

function cleanName(v: unknown): string {
	if (typeof v !== "string") throw new TemplateError(400, "invalid-name");
	const name = v.trim();
	if (!name || name.length > MAX_TEMPLATE_NAME || NAME_BAD.test(name))
		throw new TemplateError(400, "invalid-name");
	return name;
}

function cleanBody(v: unknown): string {
	if (typeof v !== "string" || !v.trim() || v.length > MAX_TEMPLATE_BODY || BODY_BAD.test(v))
		throw new TemplateError(400, "invalid-body");
	return v;
}

/**
 * `null`/absent = global; a string must be one of the owner's live COMMON
 * projects: the personal space is not a template scope (8B, AD §2.3).
 */
async function cleanProject(owner: string, v: unknown): Promise<string | null> {
	if (v === null || v === undefined) return null;
	if (typeof v !== "string" || !v || v.length > 64) throw new TemplateError(400, "invalid-project");
	const r = await dbQuery(
		"SELECT 1 FROM projects WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL AND kind = 'project'",
		[v, owner],
	);
	if (!r.results.length) throw new TemplateError(404, "project-not-found");
	return v;
}

const bodyOf = (b: unknown) =>
	(typeof b === "object" && b !== null && !Array.isArray(b) ? b : {}) as Record<string, unknown>;

export class MessageTemplates {
	/** Every template of the owner, most used first (≤ 100: no page). */
	async list(owner: string): Promise<MessageTemplate[]> {
		const r = await dbQuery<Row>(
			`${SELECT} WHERE t.owner_user_id = ? ORDER BY t.uses DESC, t.name, t.id`,
			[owner],
		);
		return r.results.map(view);
	}

	async #get(owner: string, id: number): Promise<MessageTemplate | null> {
		const r = await dbQuery<Row>(`${SELECT} WHERE t.id = ? AND t.owner_user_id = ?`, [id, owner]);
		return r.results[0] ? view(r.results[0]) : null;
	}

	async #nameTaken(owner: string, projectId: string | null, name: string, except = 0) {
		const r = await dbQuery(
			`SELECT 1 FROM message_templates
			 WHERE owner_user_id = ? AND IFNULL(project_id, '') = IFNULL(?, '') AND name = ? AND id <> ?`,
			[owner, projectId, name, except],
		);
		return r.results.length > 0;
	}

	async create(owner: string, body: unknown): Promise<MessageTemplate> {
		const b = bodyOf(body);
		const name = cleanName(b.name);
		const text = cleanBody(b.body);
		const projectId = await cleanProject(owner, b.projectId);
		const r = await dbQuery<{ id: number }>(
			`INSERT INTO message_templates (owner_user_id, project_id, name, body)
			 SELECT ?, ?, ?, ?
			 WHERE (SELECT COUNT(*) FROM message_templates WHERE owner_user_id = ?) < ?
			 ON CONFLICT DO NOTHING RETURNING id`,
			[owner, projectId, name, text, owner, MAX_MESSAGE_TEMPLATES],
		);
		if (!r.results[0]) {
			if (await this.#nameTaken(owner, projectId, name)) throw new TemplateError(409, "name-taken");
			throw new TemplateError(409, "limit-reached");
		}
		return (await this.#get(owner, r.results[0].id)) as MessageTemplate;
	}

	/** `{name?, body?, projectId?}`: what is absent stays. */
	async update(owner: string, id: number, body: unknown): Promise<MessageTemplate> {
		const b = bodyOf(body);
		const cur = await this.#get(owner, id);
		if (!cur) throw new TemplateError(404, "template-not-found");
		const name = "name" in b ? cleanName(b.name) : cur.name;
		const text = "body" in b ? cleanBody(b.body) : cur.body;
		// Unchanged scope is kept even when its project was archived since.
		const projectId =
			"projectId" in b && b.projectId !== cur.projectId
				? await cleanProject(owner, b.projectId)
				: cur.projectId;
		const r = await dbQuery<{ id: number }>(
			`UPDATE message_templates SET name = ?, body = ?, project_id = ?, updated_at = ${NOW}
			 WHERE id = ? AND owner_user_id = ?
			 AND NOT EXISTS (SELECT 1 FROM message_templates o
				WHERE o.owner_user_id = ? AND IFNULL(o.project_id, '') = IFNULL(?, '') AND o.name = ? AND o.id <> ?)
			 RETURNING id`,
			[name, text, projectId, id, owner, owner, projectId, name, id],
		);
		if (!r.results[0]) {
			if (await this.#nameTaken(owner, projectId, name, id))
				throw new TemplateError(409, "name-taken");
			throw new TemplateError(404, "template-not-found");
		}
		return (await this.#get(owner, id)) as MessageTemplate;
	}

	/** One insertion from the composer: `uses` + 1 (orders the list). */
	async use(owner: string, id: number): Promise<number> {
		const r = await dbQuery<{ uses: number }>(
			"UPDATE message_templates SET uses = uses + 1 WHERE id = ? AND owner_user_id = ? RETURNING uses",
			[id, owner],
		);
		if (!r.results[0]) throw new TemplateError(404, "template-not-found");
		return r.results[0].uses;
	}

	async remove(owner: string, id: number): Promise<void> {
		const r = await dbQuery<{ id: number }>(
			"DELETE FROM message_templates WHERE id = ? AND owner_user_id = ? RETURNING id",
			[id, owner],
		);
		if (!r.results[0]) throw new TemplateError(404, "template-not-found");
	}
}
