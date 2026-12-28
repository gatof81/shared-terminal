import { promises as fs } from "node:fs";
import { logger } from "./logger.js";

// Owner applied to freshly-created workspace directories. Must match the
// `developer` user inside session-image/Dockerfile (uid/gid 1000 by default).
// Overridable via env for deployments that customise the session image.
// Docker auto-creates missing bind sources as root, which locks the container
// user out of its own workspace — we pre-create the dir with the right owner
// instead.
const WORKSPACE_UID = Number.parseInt(process.env.WORKSPACE_UID ?? "1000", 10);
const WORKSPACE_GID = Number.parseInt(process.env.WORKSPACE_GID ?? "1000", 10);

/**
 * chown a single path to WORKSPACE_UID:WORKSPACE_GID. Downgrades
 * EPERM/ENOSYS to a warning (unprivileged dev mode), re-throws
 * everything else so a real broken-workspace error doesn't get
 * swallowed. Shared by the spawn-time ownership pass (dockerManager.ts) and the
 * upload writer (uploads.ts).
 */
export async function chownToWorkspaceUser(target: string): Promise<void> {
	try {
		await fs.chown(target, WORKSPACE_UID, WORKSPACE_GID);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "EPERM" || code === "ENOSYS") {
			logger.warn(
				`[docker] couldn't chown ${target} to ${WORKSPACE_UID}:${WORKSPACE_GID} (${code}); ` +
					`run the backend as root or pre-create paths with matching ownership.`,
			);
		} else {
			throw err;
		}
	}
}
