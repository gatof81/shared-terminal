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
import { decryptSecret, encryptSecret } from "../secrets.js";

const NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** Secrets per project at most. */
export const MAX_PROJECT_SECRETS = 64;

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
	if (v.startsWith("ST_")) throw new SecretError(400, "reserved-name");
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

	/** New name only: 409 `secret-exists` (replacing is `replace`, explicitly). */
	async create(ownerUserId: string, projectId: string, body: unknown) {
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
		const rows = only ? r.results.filter((s) => only.includes(s.name)) : r.results;
		if (only) {
			const missing = only.filter((n) => !rows.some((s) => s.name === n));
			if (missing.length) throw new SecretError(404, "secret-not-found", { names: missing });
		}
		const out: Record<string, string> = {};
		for (const s of rows) out[s.name] = decryptSecret(s);
		return out;
	}
}
