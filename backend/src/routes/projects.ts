/**
 * routes/projects.ts — projects (projects/directory.ts): create, list,
 * rename or set its instructions, archive. Owner-only; a foreign or missing project is the same 404.
 */

import type { Request, Response, Router } from "express";
import { forgetRedactor } from "../acp/projectSecrets.js";
import { closingWaits } from "../acp/waitRow.js";
import type { AuthedRequest } from "../auth.js";
import { requireAuth } from "../auth.js";
import { logger } from "../logger.js";
import { ProjectError } from "../projects/directory.js";
import type { RouteContext } from "./shared.js";

function sendError(res: Response, err: unknown, what: string): void {
	if (err instanceof ProjectError) {
		res.status(err.status).json({ error: err.code, message: err.message });
		return;
	}
	logger.error(`[projects] ${what} failed: ${(err as Error).message}`);
	res.status(500).json({ error: "internal" });
}

export function registerProjectRoutes(router: Router, ctx: RouteContext): void {
	const { projects } = ctx;
	if (!projects) return;
	const { projectIp } = ctx.limiters;

	router.post("/projects", requireAuth, projectIp, async (req: Request, res: Response) => {
		const { userId } = req as AuthedRequest;
		res.setHeader("Cache-Control", "no-store");
		try {
			const r = await projects.createProject(userId, req.body);
			res.status(201).json({ ...r.body, replayed: r.replayed });
		} catch (err) {
			sendError(res, err, "create project");
		}
	});

	router.get("/projects", requireAuth, projectIp, async (req: Request, res: Response) => {
		const { userId } = req as AuthedRequest;
		res.setHeader("Cache-Control", "no-store");
		try {
			res.json(await projects.listProjects(userId));
		} catch (err) {
			sendError(res, err, "list projects");
		}
	});

	router.patch("/projects/:pid", requireAuth, projectIp, async (req: Request, res: Response) => {
		const { userId } = req as AuthedRequest;
		res.setHeader("Cache-Control", "no-store");
		try {
			res.json(await projects.updateProject(userId, req.params.pid, req.body));
		} catch (err) {
			sendError(res, err, "update project");
		}
	});

	router.delete("/projects/:pid", requireAuth, projectIp, async (req: Request, res: Response) => {
		const { userId } = req as AuthedRequest;
		let agentsLeft = false;
		try {
			try {
				// Its agents leave it and it is archived: both cancel its open waits (v44 triggers).
				await closingWaits(ctx.acp, { projectId: req.params.pid }, () =>
					projects.archiveProject(userId, req.params.pid, () => {
						agentsLeft = true;
					}),
				);
			} finally {
				// Its secrets went with the archive (v34 trigger): their values must not stay cached.
				forgetRedactor(userId);
				// Its agents left it in the database; the cached rows an agent's
				// credential resolves to (verifyToken) must say so too, or a
				// former member keeps reading the project's tasks and files (#209).
				await ctx.acp?.list(userId).catch((err: Error) => {
					logger.warn(`[projects] agent cache refresh after archive failed: ${err.message}`);
				});
				// After the refresh, so an open browser that reloads the agents on
				// this event reads them already out of the project.
				if (agentsLeft) ctx.acp?.emit(userId, { type: "agents" });
				// Its row left the Manager's list with the archive (trigger): what the
				// Manager still had queued toward it fails (8C §4.6). Idempotent, so a
				// retried DELETE finishes it.
				await ctx.acp?.revokeManagerRequests(userId).catch((err: Error) => {
					logger.warn(`[projects] manager requests after archive failed: ${err.message}`);
				});
			}
			res.status(204).send();
		} catch (err) {
			sendError(res, err, "archive project");
		}
	});
}
