/**
 * projects/directory.ts — projects: a name that groups ACP agents and gives
 * them Project Chat (acp/agents.ts keeps `acp_agents.project_id`; the
 * messages carry their own scope). Owner-only; a foreign or missing project
 * is the same 404.
 *
 * A creation is ONE statement (an INSERT…SELECT with the per-owner limit
 * inline) keyed by the client's `clientRequestId`, so a retry never creates
 * a second project. An answer can be lost (db.ts): anything that does not
 * prove the outcome is resolved by reading the record back — found ⇒ the
 * creation happened; not found ⇒ 503 `outcome-unknown` (a late write can
 * still land; the client retries with the same id). Nothing is retried here.
 */

import { createHash, randomUUID } from "node:crypto";
import { DbStatementError, dbQuery } from "../db.js";
import { parseDbUtc } from "../dbTime.js";
import { logger } from "../logger.js";

const MAX_PROJECTS_PER_OWNER = 50;
const PROJECT_NAME_MAX = 80;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// C0/C1 controls and the bidi overrides: a name is shown verbatim.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching controls is the point
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
/**
 * The project's shared instructions (#1709): Markdown as plain text, in
 * characters (code points) — what the editor counts. They go verbatim into
 * every agent's protocol, so the same controls as a name are refused, except
 * a line break and a tab.
 */
export const PROJECT_INSTRUCTIONS_MAX = 4000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching controls is the point
const UNSAFE_INSTRUCTIONS_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029‪-‮⁦-⁩]/;
/**
 * The project's reference branch (#1710): a branch name on origin, as
 * `git check-ref-format --branch` would take it, narrowed to what a shell
 * argument and a header carry plainly — ASCII letters, digits, `._/-`; no
 * leading `-` or `.`, no `..`, `//`, `/.`, `@{`, no trailing `/` or `.`, no
 * `.lock` component, and never `HEAD` (origin/HEAD is what '' already means).
 * It reaches acp-runtime/reference.sh as a positional argument, never as text.
 */
const REFERENCE_BRANCH_RE =
	/^(?!-)(?!\.)(?!.*\.\.)(?!.*\/\/)(?!.*\/\.)(?!.*@\{)(?!.*[/.]$)(?!.*\.lock(?:\/|$))(?!HEAD$)[A-Za-z0-9._/-]{1,200}$/;

/** Every refusal: an HTTP status and a stable code. */
export class ProjectError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message?: string,
	) {
		super(message ?? code);
		this.name = "ProjectError";
	}
}

interface ProjectSummary {
	projectId: string;
	name: string;
	createdAt: string;
	/** ACP agents taking part in it. */
	agentCount: number;
	/** Its shared instructions for its agents (#1709); '' = none. */
	instructions: string;
	/** The branch its agents follow (#1710); '' = the remote's default. */
	referenceBranch: string;
	/**
	 * Its lead (8C §4.11): the agent written to first, by name; null = none.
	 * Checked only when set and when used: an agent that left keeps the value.
	 */
	lead: string | null;
}

type Allowed = { allowed: true } | { allowed: false; reason: string };

interface Created<T> {
	/** True when this answer is a replay of an earlier request with the same id. */
	replayed: boolean;
	body: T;
}

function requireObject(body: unknown): Record<string, unknown> {
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		throw new ProjectError(400, "invalid-body", "body must be a JSON object");
	}
	return body as Record<string, unknown>;
}

function requireClientRequestId(b: Record<string, unknown>): string {
	const v = b.clientRequestId;
	if (typeof v !== "string" || !UUID_V4_RE.test(v)) {
		throw new ProjectError(
			400,
			"invalid-client-request-id",
			"clientRequestId must be a lowercase UUID v4",
		);
	}
	return v;
}

function cleanName(v: unknown): string {
	if (typeof v !== "string") throw new ProjectError(400, "invalid-name", "name must be a string");
	const t = v.normalize("NFC").trim();
	if (t.length === 0 || [...t].length > PROJECT_NAME_MAX || UNSAFE_TEXT_RE.test(t)) {
		throw new ProjectError(
			400,
			"invalid-name",
			`name must be 1–${PROJECT_NAME_MAX} characters without control characters`,
		);
	}
	return t;
}

function cleanInstructions(v: unknown): string {
	const bad = () =>
		new ProjectError(
			400,
			"invalid-instructions",
			`instructions must be text of up to ${PROJECT_INSTRUCTIONS_MAX} characters without control characters`,
		);
	if (typeof v !== "string" || !(v as string & { isWellFormed(): boolean }).isWellFormed())
		throw bad();
	// Trailing blanks only: the person's indentation and blank lines are Markdown.
	const t = v.replace(/\r\n?/g, "\n").normalize("NFC").trimEnd();
	if ([...t].length > PROJECT_INSTRUCTIONS_MAX || UNSAFE_INSTRUCTIONS_RE.test(t)) throw bad();
	return t;
}

function cleanReferenceBranch(v: unknown): string {
	const t = typeof v === "string" ? v.trim() : null;
	if (t === null || (t !== "" && !REFERENCE_BRANCH_RE.test(t)))
		throw new ProjectError(
			400,
			"invalid-reference-branch",
			"referenceBranch must be empty or a branch name (letters, digits, . _ / -)",
		);
	return t;
}

/** A lead's name (8C §4.11): an agent's name, or null / '' for none. */
function cleanLead(v: unknown): string | null {
	if (v === null || v === "") return null;
	if (typeof v !== "string" || v.length > 64 || UNSAFE_TEXT_RE.test(v))
		throw new ProjectError(400, "invalid-lead", "lead must be an agent of this project");
	return v.replace(/^@/, "");
}

/**
 * The reference branch (#1710) of an agent's project, as the main checkout's
 * sync (routes/acp.ts, with every message) and a new work's base (works.ts)
 * take it: '' when the project names none, or there is no live common project
 * (the personal space has none) — the remote's default branch, then.
 */
export async function projectReferenceBranch(
	ownerId: string,
	projectId: string | null,
): Promise<string> {
	if (projectId === null) return "";
	const r = await dbQuery<{ reference_branch: string }>(
		`SELECT reference_branch FROM projects
		 WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL AND kind = 'project'`,
		[projectId, ownerId],
	);
	return r.results[0]?.reference_branch ?? "";
}

/** A path id that cannot be one answers like a missing one (404), never 400. */
function isDirectoryId(id: string): boolean {
	return UUID_V4_RE.test(id);
}

function requestHash(parts: ReadonlyArray<string | null>): string {
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** SQLite's `datetime('now')` (suffix-less UTC) → ISO. */
function iso(raw: string, context: string): string {
	return parseDbUtc(raw, context).toISOString();
}

/** An instant in SQLite's own `datetime('now')` shape. */
function dbNow(ms: number): string {
	return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function outcomeUnknown(): ProjectError {
	return new ProjectError(
		503,
		"outcome-unknown",
		"The result could not be confirmed. Retry with the same clientRequestId.",
	);
}

const AGENT_COUNT =
	"(SELECT COUNT(*) FROM acp_agents a WHERE a.project_id = p.project_id) AS agent_count";

interface ProjectDirectoryOptions {
	now?: () => number;
}

export class ProjectDirectory {
	private readonly now: () => number;

	constructor(opts: ProjectDirectoryOptions = {}) {
		this.now = opts.now ?? Date.now;
	}

	async createProject(ownerId: string, rawBody: unknown): Promise<Created<ProjectSummary>> {
		const b = requireObject(rawBody);
		const clientRequestId = requireClientRequestId(b);
		const name = cleanName(b.name);
		const hash = requestHash([name]);
		const projectId = randomUUID();
		const createdAtDb = dbNow(this.now());
		const readBack = () => this.readProjectCreation(ownerId, clientRequestId, hash);
		let changes: number;
		try {
			const r = await dbQuery(
				`INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, created_at)
				 SELECT ?, ?, ?, ?, ?, ?
				 WHERE (SELECT COUNT(*) FROM projects WHERE owner_user_id = ? AND archived_at IS NULL AND kind = 'project') < ?`,
				[
					projectId,
					ownerId,
					name,
					clientRequestId,
					hash,
					createdAtDb,
					ownerId,
					MAX_PROJECTS_PER_OWNER,
				],
			);
			changes = r.meta.changes;
		} catch (err) {
			// Only a statement not applied is definite; anything else is resolved by the record.
			let earlier: Created<ProjectSummary> | null;
			try {
				earlier = await readBack();
			} catch (readErr) {
				if (readErr instanceof ProjectError) throw readErr;
				logger.warn(
					`[projects] read-back after a failed create failed: ${(readErr as Error).message}`,
				);
				throw outcomeUnknown();
			}
			if (earlier) return earlier;
			if (err instanceof DbStatementError) throw new ProjectError(500, "internal");
			logger.warn(`[projects] create outcome unknown: ${(err as Error).message}`);
			throw outcomeUnknown();
		}
		if (changes === 1) {
			return {
				replayed: false,
				body: {
					projectId,
					name,
					createdAt: iso(createdAtDb, "projects.created_at"),
					agentCount: 0,
					instructions: "",
					referenceBranch: "",
					lead: null,
				},
			};
		}
		// Nothing inserted: an earlier request with this id created it, or the limit.
		const earlier = await readBack();
		if (earlier) return earlier;
		throw new ProjectError(409, "project-limit");
	}

	private async readProjectCreation(
		ownerId: string,
		clientRequestId: string,
		hash: string,
	): Promise<Created<ProjectSummary> | null> {
		const r = await dbQuery<{
			project_id: string;
			name: string;
			created_at: string;
			request_hash: string;
			agent_count: number;
			instructions: string;
			reference_branch: string;
			lead: string | null;
		}>(
			`SELECT p.project_id, p.name, p.created_at, p.request_hash, p.instructions, p.reference_branch, p.lead, ${AGENT_COUNT}
			 FROM projects p WHERE p.owner_user_id = ? AND p.client_request_id = ? AND p.kind = 'project'`,
			[ownerId, clientRequestId],
		);
		const row = r.results[0];
		if (!row) return null;
		if (row.request_hash !== hash) throw new ProjectError(409, "idempotency-conflict");
		return {
			replayed: true,
			body: {
				projectId: row.project_id,
				name: row.name,
				createdAt: iso(row.created_at, "projects.created_at"),
				agentCount: row.agent_count,
				instructions: row.instructions,
				referenceBranch: row.reference_branch,
				lead: row.lead,
			},
		};
	}

	async listProjects(
		ownerId: string,
	): Promise<{ projects: ProjectSummary[]; can: { createProject: Allowed } }> {
		const r = await dbQuery<{
			project_id: string;
			name: string;
			created_at: string;
			agent_count: number;
			instructions: string;
			reference_branch: string;
			lead: string | null;
		}>(
			`SELECT p.project_id, p.name, p.created_at, p.instructions, p.reference_branch, p.lead, ${AGENT_COUNT}
			 FROM projects p
			 WHERE p.owner_user_id = ? AND p.archived_at IS NULL AND p.kind = 'project'
			 ORDER BY p.created_at, p.project_id`,
			[ownerId],
		);
		const projects = r.results.map((row) => ({
			projectId: row.project_id,
			name: row.name,
			createdAt: iso(row.created_at, "projects.created_at"),
			agentCount: row.agent_count,
			instructions: row.instructions,
			referenceBranch: row.reference_branch,
			lead: row.lead,
		}));
		return {
			projects,
			can: {
				createProject:
					projects.length < MAX_PROJECTS_PER_OWNER
						? { allowed: true }
						: { allowed: false, reason: "project-limit" },
			},
		};
	}

	/**
	 * Change a live project's name, its shared instructions (#1709), its
	 * reference branch (#1710) and/or its lead (8C §4.11): ONE statement,
	 * owner-only, archived or foreign ⇒ the same 404. The id is what agents
	 * (`acp_agents.project_id`) and messages (their scope) reference, so nothing
	 * else moves. Setting a value is idempotent: after a lost answer the client
	 * simply repeats it. Nothing is published: the runner reads the
	 * instructions and the reference branch on every claim (routes/acp.ts
	 * `runnerMessage`), a new work at its creation, the Manager's send the lead.
	 *
	 * A lead must be an agent OF THIS project now — checked in the same UPDATE,
	 * so an agent that moves out in between is not set; null (or '') clears it.
	 * No foreign key and no clean-up after: if the agent leaves, the value
	 * stays and the send checks it (`no-lead`).
	 */
	async updateProject(
		ownerId: string,
		projectId: string,
		rawBody: unknown,
	): Promise<ProjectSummary> {
		const b = requireObject(rawBody);
		const FIELDS = ["name", "instructions", "referenceBranch", "lead"];
		const extra = Object.keys(b).find((k) => !FIELDS.includes(k));
		if (extra !== undefined)
			throw new ProjectError(400, "invalid-body", `${extra} is not an editable field`);
		if (!FIELDS.some((k) => k in b))
			throw new ProjectError(
				400,
				"invalid-body",
				"name, instructions, referenceBranch or lead is required",
			);
		const name = "name" in b ? cleanName(b.name) : null;
		const instructions = "instructions" in b ? cleanInstructions(b.instructions) : null;
		const reference = "referenceBranch" in b ? cleanReferenceBranch(b.referenceBranch) : null;
		const setLead = "lead" in b;
		const lead = setLead ? cleanLead(b.lead) : null;
		if (!isDirectoryId(projectId)) throw new ProjectError(404, "project-not-found");
		const r = await dbQuery<{
			project_id: string;
			name: string;
			created_at: string;
			agent_count: number;
			instructions: string;
			reference_branch: string;
			lead: string | null;
		}>(
			`UPDATE projects SET name = COALESCE(?1, name), instructions = COALESCE(?2, instructions),
			   reference_branch = COALESCE(?3, reference_branch), lead = CASE WHEN ?6 = 1 THEN ?7 ELSE lead END
			 WHERE project_id = ?4 AND owner_user_id = ?5 AND archived_at IS NULL AND kind = 'project'
			   AND (?7 IS NULL OR EXISTS (SELECT 1 FROM acp_agents a
				WHERE a.owner_user_id = ?5 AND a.name = ?7 AND a.project_id = ?4))
			 RETURNING project_id, name, created_at, instructions, reference_branch, lead,
			   (SELECT COUNT(*) FROM acp_agents a WHERE a.project_id = projects.project_id) AS agent_count`,
			[name, instructions, reference, projectId, ownerId, setLead ? 1 : 0, lead],
		);
		const row = r.results[0];
		if (!row) {
			if (lead !== null && (await this.ownsProject(ownerId, projectId)))
				throw new ProjectError(400, "invalid-lead", "lead must be an agent of this project");
			throw new ProjectError(404, "project-not-found");
		}
		return {
			projectId: row.project_id,
			name: row.name,
			createdAt: iso(row.created_at, "projects.created_at"),
			agentCount: row.agent_count,
			instructions: row.instructions,
			referenceBranch: row.reference_branch,
			lead: row.lead,
		};
	}

	/**
	 * Archive: the project leaves every list; its row stays (its id is still in
	 * old messages' scope). Its agents leave it first, so nothing keeps posting
	 * to a project nobody sees. Idempotent.
	 *
	 * `agentsLeft` runs as soon as that first statement moved any agent, before
	 * the project's own update: the caller publishes the change of the agents
	 * (this module has no AcpAgents), and it must do so even if the second
	 * statement then fails — a retry finds no agent left to move and would
	 * never publish it.
	 */
	async archiveProject(ownerId: string, projectId: string, agentsLeft: () => void): Promise<void> {
		if (!(await this.ownsProject(ownerId, projectId)))
			throw new ProjectError(404, "project-not-found");
		const moved = await dbQuery(
			"UPDATE acp_agents SET project_id = NULL WHERE owner_user_id = ? AND project_id = ?",
			[ownerId, projectId],
		);
		if (moved.meta.changes > 0) agentsLeft();
		await dbQuery(
			"UPDATE projects SET archived_at = COALESCE(archived_at, ?) WHERE project_id = ? AND owner_user_id = ?",
			[dbNow(this.now()), projectId, ownerId],
		);
	}

	/** A live common project: the personal space is neither renamed nor archived (8B, E8). */
	async ownsProject(ownerId: string, projectId: string): Promise<boolean> {
		if (!isDirectoryId(projectId)) return false;
		const r = await dbQuery<{ one: number }>(
			"SELECT 1 AS one FROM projects WHERE project_id = ? AND owner_user_id = ? AND archived_at IS NULL AND kind = 'project'",
			[projectId, ownerId],
		);
		return r.results.length > 0;
	}
}
