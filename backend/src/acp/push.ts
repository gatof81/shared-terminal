/**
 * acp/push.ts — Web Push for what waits for the person (#893): a question
 * `open`, a message that became `uncertain` (an interrupted run), a goal
 * (root task) that reached `done` or crossed 80 % of its budget. A
 * subscriber of `acp.onEvent`, the same in-process bus /ws/acp reads, so
 * every write that matters passes here.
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
import { BUDGET_WARN_PERCENT } from "./budgets.js";
import { redactSecrets } from "./projectSecrets.js";
import { localText } from "./reminders.js";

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

/** A wait's short reason in a push (UX B4). */
const HELD_SHORT = new Map<string, string>([
	["task-budget", "retenido: sin presupuesto"],
	["goal-budget", "retenido: sin presupuesto"],
	["chain-budget", "retenido: tope de la conversación"],
	["no-recipient", "retenido: sin destinatario"],
	["loop", "retenido: bucle"],
]);

/** What a wait is about, from its kind and ref only (the same words as the frontend's waitWhat). */
function waitWhat(kind: unknown, ref: unknown): string {
	const r = String(ref ?? "");
	switch (kind) {
		case "pr-checks":
			return `checks del PR #${r}`;
		case "pr-merged":
			return `merge del PR #${r}`;
		case "run":
			return `corrida ${r}`;
		case "deploy":
			return `deploy de ${r.slice(0, 7)}`;
		case "task-deps":
			return `que terminen las dependencias de #${r}`;
		default:
			return "una espera";
	}
}

/** `s` clipped so that `suffix` still fits after it (a reminder's «· era para …»). */
function clipBefore(s: string, suffix: string): string {
	const room = BODY_MAX - [...suffix].length;
	const t = s.replace(/\s+/g, " ").trim();
	return [...t].length > room ? `${[...t].slice(0, Math.max(room - 1, 1)).join("")}…` : t;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The digest's body (8D·4, rule 8, adenda §3): numbers the backend counted
 * before the turn — «3 novedades en 2 proyectos · 1 te espera» — never a
 * word of the report, a project's name or anything the model wrote.
 */
export function digestBody(c: { news: number; projects: number; waiting: number }): string {
	const head = `${plural(c.news, "novedad", "novedades")} en ${plural(c.projects, "proyecto", "proyectos")}`;
	return c.waiting > 0
		? `${head} · ${c.waiting} ${c.waiting === 1 ? "te espera" : "te esperan"}`
		: head;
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
		// 8D·4: a reminder's text is the person's (redacted again now: a secret
		// added after it was declared); one push for several delivered together.
		if (ev.type === "reminders-delivered") {
			void (async () => {
				const claimed: typeof ev.reminders = [];
				for (const r of ev.reminders)
					if (await acp.claimNotice(owner, r.waitId).catch(() => false)) claimed.push(r);
				const first = claimed[0];
				if (!first) return;
				const [p, text] = await Promise.all([
					acp.managerProfile(owner),
					redactSecrets(owner, first.text),
				]);
				const tz = p.timezone;
				const when = first.dueAt ? localText(Date.parse(first.dueAt), tz) : "";
				const more = claimed.length > 1 ? ` · y ${claimed.length - 1} más` : "";
				const late = claimed.length === 1 && first.late && when ? ` · era para el ${when}` : "";
				await deliver(owner, {
					title:
						claimed.length > 1
							? `${p.displayName} · ${claimed.length} recordatorios`
							: `${p.displayName} · ${first.late ? "Recordatorio atrasado" : "Recordatorio"}`,
					body: `${clipBefore(text, more || late)}${more || late}`,
					url: placeOf({ project_id: first.projectId, conversation_id: first.conversationId }),
					tag: `acp-reminder-${first.waitId}`,
					kind: "reminder",
				});
			})();
			return;
		}
		// 8D·4: the digest, when its turn is done — the report is there to read.
		// Its counts were made by the backend before the turn (acp/digest.ts).
		if (ev.type === "message" && ev.message.state === "done" && ev.message.from_id === "system") {
			const m = ev.message;
			let j: { kind?: unknown; trigger?: unknown; waitId?: unknown; counts?: unknown } = {};
			try {
				j = JSON.parse(m.wait_json ?? "{}");
			} catch {}
			if (j.kind !== "digest" || j.trigger !== "scheduled" || typeof j.waitId !== "number") return;
			const c = j.counts as { news?: unknown; projects?: unknown; waiting?: unknown } | undefined;
			const n = (v: unknown) =>
				typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
			// Without the backend's counts (a digest sent by a backend of before
			// this push, or anything malformed) there is no true body: no notice,
			// never «0 novedades en 0 proyectos» (review bot on #1411).
			if (n(c?.news) === 0) return;
			const waitId = j.waitId;
			void (async () => {
				if (!(await acp.claimNotice(owner, waitId).catch(() => false))) return;
				const p = await acp.managerProfile(owner);
				await deliver(owner, {
					title: `${p.displayName} · Resumen`,
					body: digestBody({ news: n(c?.news), projects: n(c?.projects), waiting: n(c?.waiting) }),
					url: placeOf(m),
					tag: `acp-digest-${waitId}`,
					kind: "digest",
				});
			})();
			return;
		}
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
			void (async () => {
				// The Manager by the name the person gave it (8B.1-a, spec §2), never @manager.
				const agent = await acp.byName(owner, m.to_id).catch(() => null);
				const who =
					agent?.profile === "manager"
						? (await acp.managerProfile(owner)).displayName
						: `@${m.to_id}`;
				await deliver(owner, {
					title: "Ejecución interrumpida",
					body: `${who} no terminó un mensaje: revisalo.`,
					url: placeOf(m),
					tag: `acp-uncertain-${m.id}`,
					kind: "uncertain",
				});
			})();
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
				ref?: unknown;
				heldReason?: unknown;
			};
			const born = w.delivery === "held" || (w.kind === "deploy" && w.state === "expired");
			if (!born || w.reviewedAt || typeof w.id !== "number") return;
			if (!once(`wait-held:${w.id}`)) return;
			const project =
				typeof w.projectId === "string"
					? `#/projects/${encodeURIComponent(w.projectId)}`
					: undefined;
			const id = w.id;
			// «<Proyecto> · <qué> · <motivo corto>» (UX B4): never GitHub's text.
			void (async () => {
				const name =
					typeof w.projectId === "string"
						? ((await acp.projectContext(owner, w.projectId).catch(() => null))?.name ?? null)
						: null;
				const why =
					w.delivery === "held"
						? (HELD_SHORT.get(String(w.heldReason)) ?? "retenido")
						: "deploy vencido";
				await deliver(owner, {
					title: "Un resultado de GitHub necesita tu decisión",
					body: clip([name, waitWhat(w.kind, w.ref), why].filter(Boolean).join(" · ")),
					url: project && typeof w.taskId === "number" ? `${project}/tasks/${w.taskId}` : project,
					tag: `acp-wait-${id}`,
					kind: "wait",
				});
			})();
		} else if (ev.type === "automation") {
			// A project that became unreadable: once per transition (its `since`).
			const read = ev.read as { state?: unknown; since?: unknown };
			if (read.state !== "unreadable") return;
			if (!once(`unreadable:${ev.projectId}:${String(read.since)}`)) return;
			const pid = ev.projectId;
			void (async () => {
				const name =
					(await acp.projectContext(owner, pid).catch(() => null))?.name ?? "Un proyecto";
				await deliver(owner, {
					title: "Un resultado de GitHub necesita tu decisión",
					body: clip(`${name} · no se puede leer GitHub`),
					url: `#/projects/${encodeURIComponent(pid)}`,
					tag: `acp-unreadable-${pid}`,
					kind: "wait",
				});
			})();
		} else if (ev.type === "budget-warn") {
			// The 80 % of a root (#964): the backend already sends it once per
			// root and limit (acp/budgets.ts); `once` only spares a repeated frame.
			const t = ev.task;
			if (!once(`budget-warn:${t.id}:${t.limit}`)) return;
			void deliver(owner, {
				title: "Presupuesto al 80 %",
				body: clip(`${t.title} · ${t.used} de ${t.limit} pedidos (${BUDGET_WARN_PERCENT} %)`),
				url: `#/projects/${encodeURIComponent(ev.projectId)}/tasks/${t.id}`,
				tag: `acp-budget-warn-${t.id}`,
				// The goal's kind: a device that turned the goal's notices off gets none of its budget either.
				kind: "goal",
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
