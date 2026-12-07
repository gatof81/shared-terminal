/**
 * acp/projectSecrets.ts — per-project secrets for agents (#892). The person
 * stores a name and a value from the project's settings; every agent of the
 * project uses it by name with `st secret run`, which asks for the values
 * with its SESSION credential while a message of it is running and puts
 * them in the environment of the command it runs — the value never passes
 * through the chat, the model or the database in clear.
 *
 * At rest: AES-256-GCM by `secrets.ts` (SECRETS_ENCRYPTION_KEY), so the
 * database and its backups carry only ciphertext. The person's API lists
 * names and times, never a value. A value never reaches a log: this module
 * logs names only.
 *
 * It does not protect against the agent: it runs with bypassPermissions and
 * can print its environment. For demo/test credentials, low scope, rotatable
 * (docs/SECURITY.md → Project secrets).
 */

import { dbQuery } from "../db.js";
import { checkEnvVarSafety, MAX_ENV_VAR_VALUE_LENGTH } from "../envVarValidation.js";
import { logger } from "../logger.js";
import { decryptSecret, encryptSecret } from "../secrets.js";

const NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** Secrets per project at most. */
export const MAX_PROJECT_SECRETS = 64;
/**
 * Names the BACKEND uses and no agent ever receives (#1019 spec v1 §3): not
 * in `st secret list`, not in `st secret run` — `--only` naming one is the same
 * 404 as a name that does not exist. Still redacted like any other value.
 */
export const RESERVED_SECRETS: ReadonlySet<string> = new Set(["ST_GITHUB_TOKEN"]);

export class SecretError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

interface SecretRow {
	project_id: string;
	owner_user_id: string;
	name: string;
	ciphertext: string;
	iv: string;
	tag: string;
	created_at: string;
	updated_at: string;
}

export function cleanSecretName(v: unknown): string {
	if (typeof v !== "string" || !NAME_RE.test(v)) throw new SecretError(400, "invalid-name");
	// `ST_*` is `st`'s own environment (ST_URL, ST_TOKEN, ST_WORK…): a secret
	// named so would redirect or misattribute an `st` run inside `st secret run`.
	// The reserved ones are the exception: the backend's, never in that environment.
	if (v.startsWith("ST_") && !RESERVED_SECRETS.has(v)) throw new SecretError(400, "reserved-name");
	try {
		checkEnvVarSafety(v, "");
	} catch {
		throw new SecretError(400, "reserved-name");
	}
	return v;
}

function cleanValue(v: unknown): string {
	if (
		typeof v !== "string" ||
		v.length === 0 ||
		v.length > MAX_ENV_VAR_VALUE_LENGTH ||
		v.includes("\0")
	)
		throw new SecretError(400, "invalid-value");
	return v;
}

// ── Redaction (#892 PR2) ───────────────────────────────────────────────────
// A net against ACCIDENTAL exposure, not a boundary: every place an agent's
// text enters (a send, a result, a recovery report, a question, a task's
// title/description/reason, the live activity) passes through it before it is
// stored or published, so a value the agent echoed lands as `[secreto:NAME]`.
// Only values of 8+ characters (a shorter one would mangle ordinary text),
// longest first (a value that contains another is replaced whole). It cannot
// see a transformed value (base64, a slice) — docs/SECURITY.md.

/** Shortest value redacted. */
export const REDACT_MIN = 8;

type Redactor = (text: string) => string;
const identity: Redactor = (t) => t;
/** Decrypted values per owner, in memory only, dropped on every change to that owner's secrets. */
const redactors = new Map<string, Promise<Redactor>>();

/** Drops the owner's cached values (a change to their secrets, or a project archived). */
export function forgetRedactor(ownerUserId: string): void {
	redactors.delete(ownerUserId);
}

async function buildRedactor(ownerUserId: string): Promise<Redactor> {
	const r = await dbQuery<SecretRow>("SELECT * FROM project_secrets WHERE owner_user_id = ?", [
		ownerUserId,
	]);
	const pairs: Array<[string, string]> = [];
	for (const s of r.results) {
		// One row that does not decrypt (a damaged blob) must not stop every
		// agent's writes: it is left out, loudly. A failed query still fails.
		let v: string;
		try {
			v = decryptSecret(s);
		} catch (err) {
			logger.error(
				`[acp] project secret ${s.name} of project ${s.project_id} does not decrypt; not redacted: ${(err as Error).message}`,
			);
			continue;
		}
		if (v.length >= REDACT_MIN) pairs.push([v, s.name]);
	}
	if (!pairs.length) return identity;
	pairs.sort((a, b) => b[0].length - a[0].length);
	return (text) => {
		let out = text;
		for (const [value, name] of pairs)
			if (out.includes(value)) out = out.split(value).join(`[secreto:${name}]`);
		return out;
	};
}

/**
 * The owner's redactor (every project's values: an agent may echo another
 * project's value it saw). Loaded once and kept until a secret changes. A
 * load that fails is not kept, and fails the write that asked for it: text is
 * never stored unredacted because the redactor could not be built.
 */
export async function redactorFor(ownerUserId: string): Promise<Redactor> {
	let p = redactors.get(ownerUserId);
	if (!p) {
		p = buildRedactor(ownerUserId);
		redactors.set(ownerUserId, p);
		p.catch(() => {
			if (redactors.get(ownerUserId) === p) forgetRedactor(ownerUserId);
		});
	}
	return p;
}

/** `redactorFor` applied to one text. */
export async function redactSecrets(ownerUserId: string, text: string): Promise<string> {
	return (await redactorFor(ownerUserId))(text);
}

/** Every string inside a JSON-like value, redacted (a question's request, an activity event). */
export function redactDeep<T>(r: Redactor, v: T): T {
	if (typeof v === "string") return r(v) as T;
	if (Array.isArray(v)) return v.map((x) => redactDeep(r, x)) as T;
	if (v && typeof v === "object")
		return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(r, x)])) as T;
	return v;
}

/** Test-only: drop every cached redactor. */
export function _clearRedactorsForTesting(): void {
	redactors.clear();
}

export class ProjectSecrets {
	/** The person's view: names and times, never a value. */
	async list(ownerUserId: string, projectId: string) {
		const r = await dbQuery<Pick<SecretRow, "name" | "created_at" | "updated_at">>(
			`SELECT name, created_at, updated_at FROM project_secrets
			 WHERE owner_user_id = ? AND project_id = ? ORDER BY name`,
			[ownerUserId, projectId],
		);
		return r.results.map((s) => ({
			name: s.name,
			createdAt: s.created_at,
			updatedAt: s.updated_at,
		}));
	}

	// Each change drops the owner's redactor AFTER its statement (whatever its
	// outcome): a redactor being built meanwhile is dropped with it, and the
	// next one reads what the statement left.

	/** New name only: 409 `secret-exists` (replacing is `replace`, explicitly). */
	async create(ownerUserId: string, projectId: string, body: unknown) {
		try {
			return await this.#create(ownerUserId, projectId, body);
		} finally {
			forgetRedactor(ownerUserId);
		}
	}

	async #create(ownerUserId: string, projectId: string, body: unknown) {
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const name = cleanSecretName(b.name);
		const enc = encryptSecret(cleanValue(b.value));
		// The cap and the uniqueness in the statement: two creates never pass both.
		const r = await dbQuery<{ name: string }>(
			`INSERT INTO project_secrets (project_id, owner_user_id, name, ciphertext, iv, tag)
			 SELECT ?, ?, ?, ?, ?, ?
			 WHERE (SELECT COUNT(*) FROM project_secrets WHERE owner_user_id = ? AND project_id = ?) < ?
			 ON CONFLICT DO NOTHING RETURNING name`,
			[
				projectId,
				ownerUserId,
				name,
				enc.ciphertext,
				enc.iv,
				enc.tag,
				ownerUserId,
				projectId,
				MAX_PROJECT_SECRETS,
			],
		);
		if (!r.results[0]) {
			const exists = await dbQuery(
				"SELECT 1 FROM project_secrets WHERE owner_user_id = ? AND project_id = ? AND name = ?",
				[ownerUserId, projectId, name],
			);
			throw exists.results.length
				? new SecretError(409, "secret-exists")
				: new SecretError(409, "too-many-secrets", { max: MAX_PROJECT_SECRETS });
		}
		return (await this.list(ownerUserId, projectId)).find((s) => s.name === name);
	}

	async replace(ownerUserId: string, projectId: string, rawName: string, body: unknown) {
		try {
			return await this.#replace(ownerUserId, projectId, rawName, body);
		} finally {
			forgetRedactor(ownerUserId);
		}
	}

	async #replace(ownerUserId: string, projectId: string, rawName: string, body: unknown) {
		const name = cleanSecretName(rawName);
		const enc = encryptSecret(cleanValue((body as { value?: unknown } | null)?.value));
		const r = await dbQuery<{ name: string }>(
			`UPDATE project_secrets SET ciphertext = ?, iv = ?, tag = ?, updated_at = ${NOW}
			 WHERE owner_user_id = ? AND project_id = ? AND name = ? RETURNING name`,
			[enc.ciphertext, enc.iv, enc.tag, ownerUserId, projectId, name],
		);
		if (!r.results[0]) throw new SecretError(404, "secret-not-found");
		return (await this.list(ownerUserId, projectId)).find((s) => s.name === name);
	}

	async remove(ownerUserId: string, projectId: string, rawName: string): Promise<void> {
		try {
			return await this.#remove(ownerUserId, projectId, rawName);
		} finally {
			forgetRedactor(ownerUserId);
		}
	}

	async #remove(ownerUserId: string, projectId: string, rawName: string): Promise<void> {
		const name = cleanSecretName(rawName);
		const r = await dbQuery<{ name: string }>(
			"DELETE FROM project_secrets WHERE owner_user_id = ? AND project_id = ? AND name = ? RETURNING name",
			[ownerUserId, projectId, name],
		);
		if (!r.results[0]) throw new SecretError(404, "secret-not-found");
	}

	/**
	 * The values, for a running agent session only (the route checks that).
	 * `only`: those names, every one must exist (404 `secret-not-found`
	 * {names}: a command must not run with a variable silently missing).
	 */
	async values(
		ownerUserId: string,
		projectId: string,
		only: string[] | null,
	): Promise<Record<string, string>> {
		const r = await dbQuery<SecretRow>(
			"SELECT * FROM project_secrets WHERE owner_user_id = ? AND project_id = ? ORDER BY name",
			[ownerUserId, projectId],
		);
		const given = r.results.filter((s) => !RESERVED_SECRETS.has(s.name));
		const rows = only ? given.filter((s) => only.includes(s.name)) : given;
		if (only) {
			const missing = only.filter((n) => !rows.some((s) => s.name === n));
			if (missing.length) throw new SecretError(404, "secret-not-found", { names: missing });
		}
		const out: Record<string, string> = {};
		for (const s of rows) out[s.name] = decryptSecret(s);
		return out;
	}

	/** A reserved secret's value, for the backend itself (never an agent); null = not set. */
	async reserved(ownerUserId: string, projectId: string, name: string): Promise<string | null> {
		if (!RESERVED_SECRETS.has(name)) throw new Error(`${name} is not a reserved secret`);
		const r = await dbQuery<SecretRow>(
			"SELECT * FROM project_secrets WHERE owner_user_id = ? AND project_id = ? AND name = ?",
			[ownerUserId, projectId, name],
		);
		return r.results[0] ? decryptSecret(r.results[0]) : null;
	}
}
