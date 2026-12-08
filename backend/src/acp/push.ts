/**
 * acp/push.ts — Web Push for what waits for the person (#893): a question
 * `open`, a message that became `uncertain` (an interrupted run), a goal
 * (root task) that reached `done`. A subscriber of `acp.onEvent`, the same
 * in-process bus /ws/acp reads, so every write that matters passes here.
 *
 * Deduplicated in memory by (kind, id): a frame repeats for every later
 * change of the same row, the notice must not. Bounded (oldest forgotten
 * first). After a restart a notice may repeat — accepted. Whether a visible
 * app window suppresses it is the service worker's call, not this one's.
 * Muting a topic never silences these: they are not results.
 */

import { logger } from "../logger.js";
import type { PushPayload } from "../webPush.js";
import type { AcpAgents, MessageRow, QuestionRow } from "./agents.js";

const BODY_MAX = 140;
const SEEN_MAX = 10_000;

type Send = (userId: string, payload: PushPayload) => Promise<void>;

function clip(s: string): string {
	const t = s.replace(/\s+/g, " ").trim();
	return [...t].length > BODY_MAX ? `${[...t].slice(0, BODY_MAX - 1).join("")}…` : t;
}

/** The app's address of a message's place: its topic, else its project. */
function placeOf(m: Pick<MessageRow, "project_id" | "conversation_id"> | null): string | undefined {
	if (!m?.project_id) return undefined;
	const p = `#/projects/${encodeURIComponent(m.project_id)}`;
	return m.conversation_id ? `${p}/c/${encodeURIComponent(m.conversation_id)}` : p;
}

function questionText(q: QuestionRow): string {
	try {
		const r = JSON.parse(q.request) as { message?: unknown };
		if (typeof r.message === "string" && r.message.trim()) return clip(r.message);
	} catch {
		// A request that is not JSON: the generic text.
	}
	return "Tiene una pregunta para vos.";
}

/** Starts the notices; returns the unsubscribe. */
export function startAcpPush(acp: AcpAgents, send: Send): () => void {
	const seen = new Set<string>();
	const once = (key: string): boolean => {
		if (seen.has(key)) return false;
		seen.add(key);
		if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
		return true;
	};
	const deliver = (owner: string, payload: PushPayload) =>
		send(owner, payload).catch((err) =>
			logger.warn(`[acp] push notice failed: ${(err as Error).message}`),
		);

	return acp.onEvent((owner, ev) => {
		if (ev.type === "question" && ev.question.state === "open") {
			const q = ev.question;
			if (!once(`question:${q.id}`)) return;
			// Where to open it: its message's topic (one read, off the event's path).
			void (async () => {
				const m = q.message_id ? await acp.message(owner, q.message_id).catch(() => null) : null;
				await deliver(owner, {
					title: `@${q.agent} te pregunta`,
					body: questionText(q),
					url: placeOf(m),
					tag: `acp-question-${q.id}`,
					kind: "question",
				});
			})();
		} else if (ev.type === "message" && ev.message.state === "uncertain") {
			const m = ev.message;
			if (m.reviewed_at || !once(`uncertain:${m.id}`)) return;
			void deliver(owner, {
				title: "Ejecución interrumpida",
				body: `@${m.to_id} no terminó un mensaje: revisalo.`,
				url: placeOf(m),
				tag: `acp-uncertain-${m.id}`,
				kind: "uncertain",
			});
		} else if (ev.type === "wait") {
			// 5C (UX B4): only when a row of Pendientes is born — a held result or
			// a deploy that never arrived; never a delivery, an observation, an
			// expiry of checks or the stop.
			const w = ev.wait as {
				id?: unknown;
				kind?: unknown;
				state?: unknown;
				delivery?: unknown;
				reviewedAt?: unknown;
				taskId?: unknown;
				projectId?: unknown;
			};
			const born = w.delivery === "held" || (w.kind === "deploy" && w.state === "expired");
			if (!born || w.reviewedAt || typeof w.id !== "number") return;
			if (!once(`wait-held:${w.id}`)) return;
			const project =
				typeof w.projectId === "string"
					? `#/projects/${encodeURIComponent(w.projectId)}`
					: undefined;
			void deliver(owner, {
				title: "Un resultado de GitHub necesita tu decisión",
				body: "Revisalo en Pendientes.",
				url: project && typeof w.taskId === "number" ? `${project}/tasks/${w.taskId}` : project,
				tag: `acp-wait-${w.id}`,
				kind: "wait",
			});
		} else if (ev.type === "automation") {
			// A project that became unreadable: once per transition (its `since`).
			const read = ev.read as { state?: unknown; since?: unknown };
			if (read.state !== "unreadable") return;
			if (!once(`unreadable:${ev.projectId}:${String(read.since)}`)) return;
			void deliver(owner, {
				title: "Un resultado de GitHub necesita tu decisión",
				body: "No se puede leer GitHub en un proyecto: revisá sus Ajustes.",
				url: `#/projects/${encodeURIComponent(ev.projectId)}`,
				tag: `acp-unreadable-${ev.projectId}`,
				kind: "wait",
			});
		} else if (ev.type === "task") {
			const t = ev.task as {
				id?: unknown;
				type?: unknown;
				status?: unknown;
				title?: unknown;
				projectId?: unknown;
				conversationId?: unknown;
				doneBy?: unknown;
			};
			if (t.type !== "epic" || t.status !== "done" || typeof t.id !== "number") return;
			// The person closed it: nothing to tell them.
			if (t.doneBy === "owner") return;
			if (!once(`goal-done:${t.id}`)) return;
			void deliver(owner, {
				title: "Épica terminada",
				body: clip(typeof t.title === "string" ? t.title : ""),
				url:
					typeof t.projectId === "string"
						? `#/projects/${encodeURIComponent(t.projectId)}/tasks/${t.id}`
						: undefined,
				tag: `acp-goal-${t.id}`,
				kind: "goal",
			});
		}
	});
}
