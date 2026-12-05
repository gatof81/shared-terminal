/**
 * acp/agentSkills.ts — an agent's skills as they are on its disk (#938):
 * the list (shared ones that come with the runtime, the project's in the
 * repo, the agent's own), one skill's SKILL.md and files, installing one of
 * the agent's own from a pinned GitHub commit (with a review first), and
 * removing one of its own. Everything runs INSIDE the agent's container by
 * the fixed script in skillsScript.ts (its header has the install's rules);
 * this module validates every operand before it gets there.
 */

import { logger } from "../logger.js";
import { isDockerNotRunning } from "../routes/git.js";
import { CONTAINER_WORKSPACE } from "../workspaceWrite.js";
import {
	AgentDiskError,
	CLAUDE_STATE_DIR,
	type Docker,
	parseLine,
	runningContainer,
} from "./agentDisk.js";
import type { AgentRow } from "./agents.js";
import { SKILLS_SCRIPT } from "./skillsScript.js";

/** `~/.claude/skills`: the shared ones (marked) and the agent's own. */
export const OWN_SKILLS_DIR = `${CLAUDE_STATE_DIR}/skills`;
/** The project's, in the repo of the agent's main checkout. */
export const PROJECT_SKILLS_DIR = `${CONTAINER_WORKSPACE}/.claude/skills`;

const READ_TIMEOUT_MS = 20_000;
// Two fetches (≤ 120 s each in the script) and the copy.
const INSTALL_TIMEOUT_MS = 300_000;

// https://github.com/<owner>/<repo>, nothing else: GitHub's own name rules
// (an owner of ≤ 39 letters, digits and inner hyphens), no `.git`, no slash
// after, no query.
const REPO_RE =
	/^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
/** A skill's directory name (as the script checks it again). */
export const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface SkillSource {
	repo: string;
	commit: string;
	path: string;
	include: "text" | "all";
	name: string;
	dryRun: boolean;
}

const bad = (code: string) => new AgentDiskError(400, code);

/** The install request, or the 400 that names the operand. */
export function cleanSkillSource(body: unknown): SkillSource {
	const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
	const repo = b.repo;
	const m = typeof repo === "string" ? REPO_RE.exec(repo) : null;
	if (!m || m[2] === "." || m[2] === ".." || m[2]?.toLowerCase().endsWith(".git"))
		throw bad("invalid-repo");
	if (typeof b.commit !== "string" || !COMMIT_RE.test(b.commit)) throw bad("invalid-commit");
	const raw = b.path ?? "";
	if (typeof raw !== "string" || raw.length > 300) throw bad("invalid-path");
	const segments = raw === "" ? [] : raw.split("/");
	if (segments.length > 12 || segments.some((s) => !SEGMENT_RE.test(s) || s === "." || s === ".."))
		throw bad("invalid-path");
	if (b.include !== "text" && b.include !== "all") throw bad("invalid-include");
	if (b.dryRun !== undefined && typeof b.dryRun !== "boolean") throw bad("invalid-dry-run");
	const name = segments.at(-1) ?? (m[2] as string);
	if (!SKILL_NAME_RE.test(name) || name.startsWith(".st")) throw bad("invalid-name");
	return {
		repo: repo as string,
		commit: b.commit,
		path: segments.join("/"),
		include: b.include,
		name,
		dryRun: b.dryRun === true,
	};
}

// What the script answers, as the API says it.
const REFUSALS: Record<string, number> = {
	"not-found": 404,
	"not-in-repo": 422,
	"download-failed": 502,
	"no-skill-md": 422,
	"too-many-files": 422,
	"too-large": 422,
	symlink: 422,
	submodule: 422,
	"bad-name": 422,
	"runs-commands": 422,
	exists: 409,
	shared: 409,
	unavailable: 409,
	"invalid-name": 400,
};

export class AgentSkills {
	/** Agents with an install running: one at a time each (they are slow). */
	private readonly installing = new Set<string>();

	constructor(private readonly docker: Docker) {}

	private async run(
		agent: AgentRow,
		args: string[],
		timeoutMs: number,
		maxBytes: number,
	): Promise<Record<string, unknown>> {
		const containerId = await runningContainer(this.docker, agent);
		let r: Awaited<ReturnType<Docker["execCapture"]>>;
		try {
			r = await this.docker.execCapture(
				agent.session_id,
				["python3", "-I", "-c", SKILLS_SCRIPT, ...args],
				{ containerId, cwd: CONTAINER_WORKSPACE, maxBytes, timeoutMs },
			);
		} catch (err) {
			if (isDockerNotRunning(err)) throw new AgentDiskError(409, "session-not-running");
			throw err;
		}
		const v = parseLine(r);
		if (!v) {
			logger.warn(
				`[acp] skills ${args[0]} for @${agent.name}: no answer (exit ${r.exitCode}${r.timedOut ? ", timed out" : ""}): ${r.stderr.toString("utf8").slice(-300)}`,
			);
			throw new AgentDiskError(
				r.timedOut ? 504 : 502,
				args[0] === "fetch" ? "download-failed" : "read-failed",
			);
		}
		if (v.ok !== true) {
			const code = String(v.error);
			const { ok: _, error: __, detail, ...extra } = v;
			if (detail)
				logger.warn(`[acp] skills ${args[0]} for @${agent.name}: ${code}: ${String(detail)}`);
			throw new AgentDiskError(REFUSALS[code] ?? 500, REFUSALS[code] ? code : "failed", extra);
		}
		const { ok: _, ...rest } = v;
		return rest;
	}

	/** Every skill the agent has, read from its disk. */
	async list(agent: AgentRow): Promise<unknown[]> {
		const v = await this.run(
			agent,
			["list", OWN_SKILLS_DIR, PROJECT_SKILLS_DIR],
			READ_TIMEOUT_MS,
			2 << 20,
		);
		return Array.isArray(v.skills) ? v.skills : [];
	}

	/** One skill's SKILL.md and files («Ver»). */
	async show(agent: AgentRow, name: string, origin: string): Promise<Record<string, unknown>> {
		if (!SKILL_NAME_RE.test(name)) throw new AgentDiskError(404, "skill-not-found");
		const root = origin === "project" ? PROJECT_SKILLS_DIR : OWN_SKILLS_DIR;
		try {
			return await this.run(agent, ["show", root, name], READ_TIMEOUT_MS, 1 << 20);
		} catch (err) {
			if (err instanceof AgentDiskError && err.code === "not-found")
				throw new AgentDiskError(404, "skill-not-found");
			throw err;
		}
	}

	/** The review (`dryRun`) or the install of one of the agent's own skills. */
	async install(
		agent: AgentRow,
		s: SkillSource,
		/** The shared skills' names: an own one never takes one (the runner would leave it, hiding the shared). */
		reserved: readonly string[] = [],
	): Promise<Record<string, unknown>> {
		if (reserved.includes(s.name)) throw new AgentDiskError(400, "reserved-name");
		if (this.installing.has(agent.agent_id)) throw new AgentDiskError(409, "busy");
		this.installing.add(agent.agent_id);
		try {
			return await this.run(
				agent,
				[
					"fetch",
					s.repo,
					s.commit,
					s.path,
					s.name,
					s.include,
					s.dryRun ? "1" : "0",
					OWN_SKILLS_DIR,
				],
				INSTALL_TIMEOUT_MS,
				1 << 20,
			);
		} finally {
			this.installing.delete(agent.agent_id);
		}
	}

	/** Removes one of the agent's own skills; a shared one (`.st-managed`) is 409 `shared`. */
	async remove(agent: AgentRow, name: string): Promise<void> {
		if (!SKILL_NAME_RE.test(name)) throw new AgentDiskError(404, "skill-not-found");
		try {
			await this.run(agent, ["remove", OWN_SKILLS_DIR, name], READ_TIMEOUT_MS, 64 * 1024);
		} catch (err) {
			if (err instanceof AgentDiskError && err.code === "not-found")
				throw new AgentDiskError(404, "skill-not-found");
			throw err;
		}
	}
}
