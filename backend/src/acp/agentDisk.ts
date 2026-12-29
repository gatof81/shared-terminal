/**
 * acp/agentDisk.ts — what an agent has on its disk that the person manages
 * from the UI (Release 5, #938): its instructions, `~/.claude/CLAUDE.md`.
 *
 * Read and written INSIDE the agent's container, as `developer`, by fixed
 * scripts — never on the host, for the reasons in workspaceWrite.ts's header
 * (the backend is root there; the directory is the agent's). The write is
 * Files' own (`writeWorkspaceFile` / `createWorkspaceEntry`, #895) with the
 * agent's Claude state directory as its root: the same baseHash contract,
 * the same `stale`, the same "no answer = outcome unknown".
 *
 * `~/.claude` is a symlink to `<workspace>/.st/claude-state` (entrypoint.sh,
 * #377); the scripts take the real directory, which they require to be
 * itself (no symlink on the way).
 *
 * When a change takes effect: Claude Code re-reads the file at every
 * session start (a resume included) and adds a changed one to the
 * conversation once; the runner closes and resumes the session it has open
 * when the file changed (runner.mjs, `instructionsHash`). So: from the next
 * message of each topic, with its context kept.
 */

import { createHash } from "node:crypto";
import type { DockerManager } from "../dockerManager.js";
import { isDockerNotRunning } from "../routes/git.js";
import {
	BATCH_MAX_ITEMS,
	batchWorkspace,
	CONTAINER_WORKSPACE,
	createWorkspaceEntry,
	deleteWorkspaceEntry,
	WorkspaceWriteError,
	WRITE_MAX_BYTES,
	type WriteTarget,
	writeWorkspaceFile,
} from "../workspaceWrite.js";
import type { AgentRow } from "./agents.js";

/** `~/.claude` of every agent, as the entrypoint lays it out. */
export const CLAUDE_STATE_DIR = `${CONTAINER_WORKSPACE}/.st/claude-state`;
/** The runner's own state (`RUNNER_STATE`, acp/agents.ts): its logs and session files. */
export const RUNNER_STATE_DIR = `${CONTAINER_WORKSPACE}/.st/acp`;
/** The roots a backend-side delete may take: fixed here, never a client's. */
const STATE_ROOTS = { claude: CLAUDE_STATE_DIR, runner: RUNNER_STATE_DIR } as const;
export type StateRoot = keyof typeof STATE_ROOTS;
const INSTRUCTIONS_FILE = "CLAUDE.md";
const READ_TIMEOUT_MS = 15_000;

export type Docker = Pick<DockerManager, "execCapture" | "runningContainerId">;

export class AgentDiskError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

/**
 * Reads one regular file of `root` (never through a symlink, the root
 * included): its sha256 and size, and its first `max` bytes in base64. One
 * JSON line; isolated Python (`-I`), every operand positional.
 */
const READ_FILE_SCRIPT = String.raw`
import base64, hashlib, json, os, stat, sys

def out(**k):
    sys.stdout.write(json.dumps(k) + "\n")
    sys.exit(0)

root, name, limit = sys.argv[1], sys.argv[2], int(sys.argv[3])
try:
    if os.path.realpath(root, strict=True) != root:
        out(ok=False, error="unavailable")
    dfd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
except OSError:
    out(ok=False, error="unavailable")
try:
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dfd)
except FileNotFoundError:
    out(ok=True, exists=False)
except OSError:
    out(ok=False, error="not-a-file")
st = os.fstat(fd)
if not stat.S_ISREG(st.st_mode):
    out(ok=False, error="not-a-file")
h = hashlib.sha256()
head = bytearray()
size = 0
while True:
    b = os.read(fd, 1 << 16)
    if not b:
        break
    h.update(b)
    size += len(b)
    if len(head) < limit:
        head += b[: limit - len(head)]
out(ok=True, exists=True, size=size, sha256=h.hexdigest(), content=base64.b64encode(bytes(head)).decode())
`;

interface Instructions {
	exists: boolean;
	/** UTF-8 text (the first 1 MiB when `truncated`); "" when it does not exist. */
	content: string;
	/** sha256 of the whole file: the `baseHash` of a write; null = no file (create). */
	sha256: string | null;
	size: number;
	truncated: boolean;
	/** False past 1 MiB or when it is not valid UTF-8: shown, not editable. */
	editable: boolean;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The running container of the agent's session, or 409 `session-not-running`. */
export async function runningContainer(docker: Docker, agent: AgentRow): Promise<string> {
	const containerId = await docker.runningContainerId(`st-${agent.session_id.slice(0, 12)}`);
	if (!containerId) throw new AgentDiskError(409, "session-not-running");
	return containerId;
}

export class AgentDisk {
	constructor(private readonly docker: Docker) {}

	private async target(agent: AgentRow, root: string = CLAUDE_STATE_DIR): Promise<WriteTarget> {
		const containerId = await runningContainer(this.docker, agent);
		return {
			docker: this.docker,
			sessionId: agent.session_id,
			containerId,
			root,
		};
	}

	/** Whether the agent's session container is running (a write needs it). */
	async isRunning(agent: AgentRow): Promise<boolean> {
		return (await this.docker.runningContainerId(`st-${agent.session_id.slice(0, 12)}`)) !== null;
	}

	async readInstructions(agent: AgentRow): Promise<Instructions> {
		const t = await this.target(agent);
		let r: Awaited<ReturnType<Docker["execCapture"]>>;
		try {
			r = await this.docker.execCapture(
				agent.session_id,
				[
					"python3",
					"-I",
					"-c",
					READ_FILE_SCRIPT,
					CLAUDE_STATE_DIR,
					INSTRUCTIONS_FILE,
					String(WRITE_MAX_BYTES),
				],
				{
					containerId: t.containerId,
					cwd: CONTAINER_WORKSPACE,
					// base64 of 1 MiB plus the JSON around it.
					maxBytes: Math.ceil((WRITE_MAX_BYTES * 4) / 3) + 4096,
					timeoutMs: READ_TIMEOUT_MS,
				},
			);
		} catch (err) {
			if (isDockerNotRunning(err)) throw new AgentDiskError(409, "session-not-running");
			throw err;
		}
		const v = parseLine(r);
		if (!v) throw new AgentDiskError(502, "read-failed");
		if (v.ok !== true) throw new AgentDiskError(409, String(v.error));
		if (v.exists !== true)
			return {
				exists: false,
				content: "",
				sha256: null,
				size: 0,
				truncated: false,
				editable: true,
			};
		const bytes = Buffer.from(String(v.content), "base64");
		const size = Number(v.size);
		const truncated = size > bytes.length;
		let content: string;
		let valid = true;
		try {
			content = utf8.decode(bytes);
		} catch {
			// A cut in the middle of a character, or a file that is not text.
			valid = false;
			content = bytes.toString("utf8");
		}
		return {
			exists: true,
			content,
			sha256: String(v.sha256),
			size,
			truncated,
			editable: valid && !truncated,
		};
	}

	/**
	 * Replaces the file if it still is `baseHash` (null: creates it, if there
	 * is still none). 409 `stale` with the current sha256 otherwise.
	 */
	async writeInstructions(
		agent: AgentRow,
		content: Buffer,
		baseHash: string | null,
	): Promise<{ sha256: string; size: number }> {
		const t = await this.target(agent);
		try {
			if (baseHash === null) {
				await createWorkspaceEntry(t, {
					rel: INSTRUCTIONS_FILE,
					kind: "file",
					content,
					hashExisting: true,
				});
				return { sha256: createHash("sha256").update(content).digest("hex"), size: content.length };
			}
			const w = await writeWorkspaceFile(t, { rel: INSTRUCTIONS_FILE, content, baseHash });
			return { sha256: w.sha256, size: w.size };
		} catch (err) {
			if (err instanceof WorkspaceWriteError) throw writeRefusal(err);
			if (isDockerNotRunning(err)) throw new AgentDiskError(409, "session-not-running");
			throw err;
		}
	}

	/**
	 * Replaces a file of `~/.claude` if it still is `baseHash`, inside the
	 * container — 409 `stale` with the current sha256 otherwise. `rel` is the
	 * backend's own (the Manager's memory index, acp/managerMemory.ts).
	 */
	async writeStateFile(
		agent: AgentRow,
		rel: string,
		content: Buffer,
		baseHash: string,
	): Promise<void> {
		const t = await this.target(agent);
		try {
			await writeWorkspaceFile(t, { rel, content, baseHash });
		} catch (err) {
			if (err instanceof WorkspaceWriteError) throw writeRefusal(err);
			if (isDockerNotRunning(err)) throw new AgentDiskError(409, "session-not-running");
			throw err;
		}
	}

	/**
	 * Deletes one entry of `~/.claude` — a file, a symlink itself (never what
	 * it points at) or, with `recursive`, a directory tree walked without
	 * following links — inside the container. `rel` is the backend's own
	 * (acp/agentMemory.ts `memoryEntries`), never a client's. False: it was
	 * already gone, which a repeated reset takes as done.
	 */
	async deleteStateEntry(agent: AgentRow, rel: string, recursive = false): Promise<boolean> {
		const t = await this.target(agent);
		try {
			await deleteWorkspaceEntry(t, { rel, recursive });
			return true;
		} catch (err) {
			if (err instanceof WorkspaceWriteError && err.code === "not-found") return false;
			if (err instanceof WorkspaceWriteError) throw writeRefusal(err);
			if (isDockerNotRunning(err)) throw new AgentDiskError(409, "session-not-running");
			throw err;
		}
	}

	/**
	 * Deletes entries of one state root — files, symlinks themselves, whole
	 * directories walked without following links — inside the container, in
	 * Files' batch (one run of the script per 200). `rels` are the backend's
	 * own (acp/managerPurge.ts), never a client's. Answers how many went; one
	 * already gone or refused is not counted, and the caller's next listing
	 * is what says whether anything is left.
	 */
	async deleteStateEntries(agent: AgentRow, root: StateRoot, rels: string[]): Promise<number> {
		const t = await this.target(agent, STATE_ROOTS[root]);
		let deleted = 0;
		try {
			for (let i = 0; i < rels.length; i += BATCH_MAX_ITEMS) {
				const r = await batchWorkspace(t, {
					op: "delete",
					paths: rels.slice(i, i + BATCH_MAX_ITEMS),
				});
				deleted += r.done.length;
			}
		} catch (err) {
			if (err instanceof WorkspaceWriteError) throw writeRefusal(err);
			if (isDockerNotRunning(err)) throw new AgentDiskError(409, "session-not-running");
			throw err;
		}
		return deleted;
	}
}

function writeRefusal(err: WorkspaceWriteError): AgentDiskError {
	switch (err.code) {
		// A file there now that is not the base (or one where none was expected).
		case "stale":
		case "exists":
			return new AgentDiskError(
				409,
				"stale",
				err.currentSha256 ? { sha256: err.currentSha256 } : {},
			);
		case "symlink":
		case "not-a-file":
			return new AgentDiskError(409, "not-a-file");
		// The state directory is missing or not itself (a symlink on the way).
		case "outside-workspace":
		case "not-found":
			return new AgentDiskError(409, "unavailable");
		case "outcome-unknown":
			return new AgentDiskError(503, "outcome-unknown");
		default:
			return new AgentDiskError(500, "write-failed");
	}
}

/** The one JSON line a fixed script answers; null = no answer (outcome unknown for a change). */
export function parseLine(r: {
	stdout: Buffer;
	exitCode: number | null;
	timedOut: boolean;
	truncated: boolean;
}): Record<string, unknown> | null {
	if (r.exitCode !== 0 || r.timedOut || r.truncated) return null;
	const line = r.stdout.toString("utf8").trim().split("\n").pop() ?? "";
	try {
		const v = JSON.parse(line) as unknown;
		return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
