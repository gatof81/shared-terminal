/**
 * browser/routes.ts — `/api/acp/browsers` (#576 phase 1): what `st browser
 * open|list|close` calls. Mounted by buildAcpRouter after its `identify`, so
 * `res.locals.acpCaller` is set.
 *
 * Only an agent, and only from a work: the ports it authorises are checked
 * against that work's range, and the browser is that work's (one per work).
 */

import type { NextFunction, Request, Response, Router } from "express";
import type { AcpAgents, AgentRow } from "../acp/agents.js";
import type { AcpWorks, WorkRow } from "../acp/works.js";
import { BrowserError, type BrowserManager } from "./manager.js";
import { validatePorts, validateTtl } from "./spec.js";

type Caller = { kind: "owner"; userId: string } | { kind: "agent"; agent: AgentRow; key: string };

export function registerBrowserRoutes(
	router: Router,
	acp: AcpAgents,
	works: AcpWorks,
	browsers: BrowserManager,
): void {
	const agentOf = (res: Response): { agent: AgentRow; key: string } | null => {
		const c = res.locals.acpCaller as Caller;
		if (c.kind !== "agent") {
			res.status(403).json({ error: "agent-only" });
			return null;
		}
		return c;
	};
	// The credential acts only while its run does (#295), and only a work's.
	const activeWork = async (
		res: Response,
		c: { agent: AgentRow; key: string },
	): Promise<WorkRow | null> => {
		if (!(await acp.runningIn(c.agent, c.key))) {
			res.status(409).json({ error: "execution-ended" });
			return null;
		}
		if (!c.key.startsWith("w:")) {
			res.status(409).json({ error: "browser-needs-work" });
			return null;
		}
		const w = await works.get(c.agent.owner_user_id, c.key.slice(2));
		if (!w || w.agent_id !== c.agent.agent_id || w.state !== "active") {
			res.status(409).json({ error: "work-not-active" });
			return null;
		}
		return w;
	};
	const wrap =
		(fn: (req: Request, res: Response) => Promise<void>) =>
		(req: Request, res: Response, next: NextFunction) =>
			fn(req, res).catch((err) => {
				if (err instanceof BrowserError)
					return void res.status(err.status).json({ error: err.code, ...err.detail });
				next(err);
			});

	// POST /browsers {ports?: number[], ttlMs?: number}
	router.post(
		"/browsers",
		wrap(async (req, res) => {
			const c = agentOf(res);
			if (!c) return;
			const w = await activeWork(res, c);
			if (!w) return;
			const body = (req.body ?? {}) as Record<string, unknown>;
			const ports = validatePorts(body.ports, w.port_base);
			if ("error" in ports)
				return void res
					.status(400)
					.json({ error: ports.error, range: [w.port_base, w.port_base + 99] });
			const ttl = validateTtl(body.ttlMs);
			if ("error" in ttl) return void res.status(400).json({ error: ttl.error });
			const b = await browsers.open(
				{
					ownerUserId: c.agent.owner_user_id,
					agentId: c.agent.agent_id,
					sessionId: c.agent.session_id,
					work: w.id,
					projectId: c.agent.project_id,
				},
				ports.ports,
				ttl.ttlMs,
			);
			res.status(201).json(b);
		}),
	);

	// The work a browser route acts in: the credential's (`w:<work>`). Every
	// route asks it, not only open: a browser is «that agent's and that work's»
	// (design §4.1), and another work of the same agent, or its main checkout,
	// is somebody else as far as the browser goes (#983, A).
	const workOf = (res: Response, c: { key: string }): string | null => {
		if (c.key.startsWith("w:")) return c.key.slice(2);
		res.status(409).json({ error: "browser-needs-work" });
		return null;
	};

	// GET /browsers — the agent's own in this work. No live run asked: the
	// local tunnel of `st browser open` asks it to know when to end.
	router.get(
		"/browsers",
		wrap(async (_req, res) => {
			const c = agentOf(res);
			if (!c) return;
			const work = workOf(res, c);
			if (work === null) return;
			res.json(await browsers.list(c.agent.agent_id, work));
		}),
	);

	// GET /browsers/:id/downloads — its downloads, capped (`st browser pull`).
	router.get(
		"/browsers/:id/downloads",
		wrap(async (req, res) => {
			const c = agentOf(res);
			if (!c) return;
			const work = workOf(res, c);
			if (work === null) return;
			if (!(await acp.runningIn(c.agent, c.key)))
				return void res.status(409).json({ error: "execution-ended" });
			res.json(await browsers.pull(c.agent.agent_id, work, String(req.params.id)));
		}),
	);

	// DELETE /browsers/:id — the agent's own in this work; any other is the same 404 as a missing one.
	router.delete(
		"/browsers/:id",
		wrap(async (req, res) => {
			const c = agentOf(res);
			if (!c) return;
			const work = workOf(res, c);
			if (work === null) return;
			if (!(await acp.runningIn(c.agent, c.key)))
				return void res.status(409).json({ error: "execution-ended" });
			await browsers.close(c.agent.agent_id, work, String(req.params.id));
			res.status(204).end();
		}),
	);
}
