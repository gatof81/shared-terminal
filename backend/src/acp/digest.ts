/**
 * acp/digest.ts — the person's digest (Etapa 8D, spec-8d rules 2, 6, 7 and §4
 * «Reconciliación», «Chequeo previo», «Topes»; §12.3 and §12.8).
 *
 * One rule per person, in their profile (a wall time, the days, «qué cubrir»);
 * `ExternalWaits.reconcileDigest` keeps its one open `digest` wait armed for
 * the next hour. Each reader round, for a digest whose hour came:
 *
 * 1. The switch off, or the server-wide stop: it does not run (no line).
 * 2. **The check before any model** (`ManagerChanges.news`): no news in any
 *    authorised project → no session opened, no push, nothing counted, and
 *    one dim line in «Resúmenes» («08:00 · Resumen · sin novedades…»).
 * 3. The Manager's session stopped or asking for login, the previous digest
 *    still in course, or today's caps reached → it is NOT queued: a «No
 *    corrió» block in «Resúmenes» with its reason as a code, no push; the
 *    next one covers from the last reading. «Correrlo ahora» is the
 *    person's request (`runNow`) and counts for no cap.
 * 4. Otherwise a request of Shared Terminal to the Manager in «Resúmenes»,
 *    its own root, naming the projects with news: the turn reads only those.
 *
 * It never goes through the GitHub waits' delivery (`WAIT_DELIVERY_GUARD`,
 * which wants an `active` project): the personal space keeps v60's lock
 * (`automation = 'off'`), and this pass is the personal space's own branch,
 * with the switch as its condition. A backend before 8D never delivers one:
 * it reads no personal space, and its expiry after the +7 days suppresses.
 *
 * Every wait closes with `delivery` set (never NULL), so the generic
 * delivery pass never sees a digest. `delivery_note` says which outcome.
 */

import { createHash } from "node:crypto";
import { dbQuery } from "../db.js";
import { logger } from "../logger.js";
import type { AcpAgents, AgentRow, MessageRow } from "./agents.js";
import { ManagerChanges } from "./changes.js";
import { AcpConversations } from "./conversations.js";
import { ExternalWaits, type WaitRow, waitView } from "./externalWaits.js";
import type { ManagerProfile } from "./managerProfile.js";
import { localText } from "./reminders.js";
import { inQuietWindow, localTime, wallToInstant } from "./wallTime.js";

/** Rule 7, per calendar day in the person's zone. */
export const DIGEST_ACTIVATIONS_MAX = 6;
export const DIGEST_TOKENS_MAX = 2_000_000;
/** Why a digest did not run (§12.8): the code the interface words. */
export type DigestHeldReason =
	| "session-stopped"
	| "login-needed"
	| "previous-running"
	| "activation-cap"
	| "token-cap";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const HELD_TEXT: Record<DigestHeldReason, string> = {
	"session-stopped": "la sesión estaba detenida",
	"login-needed": "no tenía la cuenta conectada",
	"previous-running": "el resumen anterior todavía estaba en curso",
	"activation-cap": `hoy ya se usaron ${DIGEST_ACTIVATIONS_MAX} de ${DIGEST_ACTIVATIONS_MAX} activaciones propias`,
	"token-cap": "hoy se llegó al tope de consumo por su cuenta",
};

/**
 * «Resúmenes»'s client request id: a UUID v4 derived from the person, so it
 * is found again without a column of its own (and created once, by the
 * conversations' own idempotency).
 */
export function digestTopicKey(ownerUserId: string): string {
	const h = createHash("sha256").update(`st-digest:${ownerUserId}`).digest("hex");
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A turn's tokens processed (usage.ts): each prompt's total, or the sum of its counters. */
export function tokensOf(usageJson: string | null): number {
	let entries: unknown;
	try {
		entries = JSON.parse(usageJson ?? "[]");
	} catch {
		return 0;
	}
	if (!Array.isArray(entries)) return 0;
	let n = 0;
	for (const e of entries) {
		const u = (e as { usage?: Record<string, number> })?.usage;
		if (!u) continue;
		n +=
			u.totalTokens ??
			(u.inputTokens ?? 0) +
				(u.outputTokens ?? 0) +
				(u.cachedReadTokens ?? 0) +
				(u.cachedWriteTokens ?? 0);
	}
	return n;
}

/** The instant the person's calendar day of `ms` began. */
function dayStart(ms: number, tz: string): number {
	const l = localTime(ms, tz);
	return wallToInstant({ year: l.year, month: l.month, day: l.day }, "00:00", tz);
}

const instantOfDigestRef = (ref: string) => Date.parse(`${ref.slice(0, 16)}:00Z`);

export class Digests {
	private readonly waits: ExternalWaits;
	private readonly changes: ManagerChanges;
	private readonly conversations: AcpConversations;

	constructor(
		private readonly acp: AcpAgents,
		private readonly now: () => number = Date.now,
	) {
		this.waits = new ExternalWaits(acp);
		this.changes = new ManagerChanges(acp);
		this.conversations = new AcpConversations(acp);
	}

	/** «Resúmenes», created and pinned the first time; null while the person keeps it archived. */
	async topic(ownerUserId: string, spaceId: string): Promise<string | null> {
		const key = digestTopicKey(ownerUserId);
		const r = await dbQuery<{ id: string; archived_at: string | null }>(
			"SELECT id, archived_at FROM conversations WHERE owner_user_id = ? AND client_request_id = ?",
			[ownerUserId, key],
		);
		const found = r.results[0];
		if (found) return found.archived_at ? null : found.id;
		const made = await this.conversations.create(ownerUserId, {
			clientRequestId: key,
			projectId: spaceId,
			title: "Resúmenes",
		});
		if (!made.replayed) await this.conversations.pin(ownerUserId, made.row.id, true);
		return made.row.archived_at ? null : made.row.id;
	}

	/** Today's own activations and tokens (rule 7), from the database: a restart forgets nothing. */
	async today(
		manager: AgentRow,
		p: ManagerProfile,
	): Promise<{ activations: number; tokens: number }> {
		const since = new Date(dayStart(this.now(), p.timezone)).toISOString();
		const r = await dbQuery<{ wait_json: string | null; usage_json: string | null }>(
			`SELECT wait_json, usage_json FROM agent_messages INDEXED BY idx_agent_messages_from
			 WHERE owner_user_id = ?1 AND from_id = 'system' AND to_id = ?2 AND created_at >= ?3
				AND (wait_json IS NULL OR json_extract(wait_json, '$.trigger') IS NOT 'manual')`,
			[manager.owner_user_id, manager.name, since],
		);
		let activations = 0;
		let tokens = 0;
		for (const m of r.results) {
			if (m.wait_json && /"trigger":"scheduled"/.test(m.wait_json)) activations++;
			tokens += tokensOf(m.usage_json);
		}
		return { activations, tokens };
	}

	/** Every person's digest armed as their profile says, then every one due run. */
	async round(): Promise<void> {
		const owners = await dbQuery<{ owner_user_id: string }>(
			`SELECT owner_user_id FROM manager_profile WHERE digest_on = 1
			 UNION SELECT owner_user_id FROM external_waits INDEXED BY idx_external_waits_open WHERE kind = 'digest' AND state = 'open'`,
		);
		for (const o of owners.results) {
			try {
				await this.waits.reconcileDigest(o.owner_user_id, this.now());
			} catch (err) {
				logger.warn(`[digest] reconcile for ${o.owner_user_id}: ${(err as Error).message}`);
			}
		}
		const open = await dbQuery<WaitRow>(
			"SELECT * FROM external_waits INDEXED BY idx_external_waits_open WHERE kind = 'digest' AND state = 'open' ORDER BY id",
		);
		for (const w of open.results) {
			if (instantOfDigestRef(w.ref) > this.now()) continue;
			try {
				await this.run(w);
				await this.waits.reconcileDigest(w.owner_user_id, this.now());
			} catch (err) {
				logger.warn(`[digest] #${w.id}: ${(err as Error).message} (retried next round)`);
			}
		}
	}

	/** Closes the wait with its outcome; only from `open` at the same hour. */
	private async settle(w: WaitRow, delivery: string, note: string, messageId: number | null) {
		const r = await dbQuery<WaitRow>(
			`UPDATE external_waits SET state = 'met', outcome = 'success', outcome_at = ${NOW}, closed_at = ${NOW},
				delivery = ?3, delivery_note = ?4, delivered_message_id = ?5
			 WHERE id = ?1 AND state = 'open' AND ref = ?2 RETURNING *`,
			[w.id, w.ref, delivery, note, messageId],
		);
		const done = r.results[0];
		if (done)
			this.acp.emit(done.owner_user_id, {
				type: "wait",
				projectId: done.project_id,
				wait: waitView(done),
			});
	}

	private async run(w: WaitRow): Promise<void> {
		const owner = w.owner_user_id;
		const manager = await this.acp.managerOf(owner);
		if (!manager) return;
		const p = await this.acp.managerProfile(owner);
		const at = instantOfDigestRef(w.ref);
		const hhmm = w.ref.slice(w.ref.indexOf("@") + 1, w.ref.indexOf("@") + 6);
		// A round cut after its message: settle, never a second one.
		const sent = await this.byClient(owner, manager.name, `digest:${w.id}`);
		if (sent) return this.settle(w, "delivered", "delivered", sent.id);
		// Rule 9 (architect's review of #1409): its hour is never in the window
		// (the profile refuses it), but a late one — the backend down at its hour,
		// or the switch turned on at night with one pending — would run inside it.
		// It waits, open, for the first round after the window, as a reminder does.
		const l = localTime(this.now(), p.timezone);
		const nowHhmm = `${String(l.hour).padStart(2, "0")}:${String(l.minute).padStart(2, "0")}`;
		if (inQuietWindow(nowHhmm, p.quietFrom, p.quietTo)) return;
		if (!p.proactive) return this.settle(w, "suppressed", "proactive-off", null);
		const stop = await dbQuery<{ n: number }>("SELECT COUNT(*) AS n FROM automation_stop");
		if (Number(stop.results[0]?.n) > 0) return this.settle(w, "stopped", "automation-stop", null);
		const topic = await this.topic(owner, manager.project_id as string);
		const previous = await this.previousAt(owner, w.id);
		const news = await this.changes.news(owner, previous);
		const withNews = news.filter((n) => n.lines > 0 || n.still);
		const base = { kind: "digest", at: new Date(at).toISOString(), time: hhmm, since: previous };
		if (!withNews.length) {
			const since = previous ? localText(Date.parse(previous), p.timezone) : null;
			const line = await this.acp.writeDone({
				ownerUserId: owner,
				manager: manager.name,
				projectId: manager.project_id as string,
				conversationId: topic,
				waitId: w.id,
				clientId: `digest:${w.id}:quiet`,
				body: `${hhmm} · Resumen · sin novedades${since ? ` desde ${since}` : ""}`,
				text: null,
				waitJson: JSON.stringify({ ...base, outcome: "quiet" }),
			});
			if (topic) await this.acp.coverDigestBlocks(owner, topic, line.id);
			return this.settle(w, "suppressed", "quiet", line.id);
		}
		const held = await this.heldReason(manager, p);
		if (held) {
			const block = await this.acp.writeDone({
				ownerUserId: owner,
				manager: manager.name,
				projectId: manager.project_id as string,
				conversationId: topic,
				waitId: w.id,
				clientId: `digest:${w.id}:held`,
				body: `El resumen de las ${hhmm} no corrió: ${HELD_TEXT[held]}.`,
				text: null,
				waitJson: JSON.stringify({
					...base,
					outcome: "held",
					reason: held,
					coveredBy: null,
					ranBy: null,
				}),
			});
			return this.settle(w, "suppressed", held, block.id);
		}
		const { message } = await this.acp.send({
			ownerUserId: owner,
			from: "system",
			to: manager.name,
			body: deliveryText(p, hhmm, at, news, "scheduled"),
			projectId: manager.project_id,
			clientId: `digest:${w.id}`,
			conversationId: topic,
			rootId: null,
			waitJson: JSON.stringify({
				...base,
				trigger: "scheduled",
				waitId: w.id,
				projects: withNews.map((n) => n.name),
				// The push's counts (8D·4, rule 8): numbers the backend made, never text.
				counts: digestCounts(news),
			}),
		});
		if (topic) await this.acp.coverDigestBlocks(owner, topic, message.id);
		await this.settle(w, "delivered", "delivered", message.id);
		logger.info(`[digest] #${w.id} delivered to @${manager.name} as message #${message.id}`);
	}

	/** Why it may not run now (§4, §12.3), or null. */
	private async heldReason(manager: AgentRow, p: ManagerProfile): Promise<DigestHeldReason | null> {
		const s = await dbQuery<{ status: string }>(
			"SELECT status FROM sessions WHERE session_id = ?",
			[manager.session_id],
		);
		if (s.results[0]?.status !== "running") return "session-stopped";
		if (this.acp.authRequired(manager.agent_id)) return "login-needed";
		const busy = await dbQuery<{ n: number }>(
			`SELECT COUNT(*) AS n FROM agent_messages INDEXED BY idx_agent_messages_inbox
			 WHERE owner_user_id = ? AND to_id = ? AND state IN ('pending', 'running')
				AND json_extract(wait_json, '$.kind') = 'digest'`,
			[manager.owner_user_id, manager.name],
		);
		if (Number(busy.results[0]?.n) > 0) return "previous-running";
		const t = await this.today(manager, p);
		if (t.activations >= DIGEST_ACTIVATIONS_MAX) return "activation-cap";
		if (t.tokens >= DIGEST_TOKENS_MAX) return "token-cap";
		return null;
	}

	/** When the previous digest of the person closed: what «desde» and «sin movimiento» count from. */
	private async previousAt(ownerUserId: string, exceptId: number): Promise<string | null> {
		const r = await dbQuery<{ closed_at: string | null }>(
			`SELECT closed_at FROM external_waits INDEXED BY idx_external_waits_agent
			 WHERE owner_user_id = ? AND kind = 'digest' AND state = 'met' AND id <> ?
			 ORDER BY id DESC LIMIT 1`,
			[ownerUserId, exceptId],
		);
		return r.results[0]?.closed_at ?? null;
	}

	private async byClient(owner: string, to: string, clientId: string): Promise<MessageRow | null> {
		const r = await dbQuery<MessageRow>(
			"SELECT * FROM agent_messages WHERE owner_user_id = ? AND client_id = ? AND to_id = ?",
			[owner, clientId, to],
		);
		return r.results[0] ?? null;
	}

	/**
	 * «Correrlo ahora» (POST /manager/digest/run): the person's request — it
	 * counts for no cap and runs whatever the check says (she asked). Queued
	 * like a message when the session is stopped. `blockId`: the «No corrió»
	 * block it was pressed on, marked with the run. `clientId` makes a repeated
	 * press the same run.
	 */
	async runNow(
		ownerUserId: string,
		body: unknown,
	): Promise<{ message: MessageRow; replayed: boolean } | { error: string; status: number }> {
		const manager = await this.acp.managerOf(ownerUserId);
		if (!manager) return { status: 404, error: "no-manager" };
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const blockId = b.messageId === undefined ? null : Number(b.messageId);
		if (blockId !== null && (!Number.isSafeInteger(blockId) || blockId < 1))
			return { status: 400, error: "bad-message-id" };
		const clientId = typeof b.clientId === "string" ? b.clientId : null;
		if (clientId === null || !/^[A-Za-z0-9-]{8,64}$/.test(clientId))
			return { status: 400, error: "bad-client-id" };
		if (blockId !== null) {
			const blk = await dbQuery<{ n: number }>(
				`SELECT COUNT(*) AS n FROM agent_messages WHERE id = ? AND owner_user_id = ? AND from_id = 'system'
					AND json_extract(wait_json, '$.kind') = 'digest' AND json_extract(wait_json, '$.outcome') = 'held'`,
				[blockId, ownerUserId],
			);
			if (!Number(blk.results[0]?.n)) return { status: 404, error: "digest-block-not-found" };
		}
		const p = await this.acp.managerProfile(ownerUserId);
		const topic = await this.topic(ownerUserId, manager.project_id as string);
		const news = await this.changes.news(ownerUserId, await this.previousAt(ownerUserId, 0));
		const now = this.now();
		const r = await this.acp.send({
			ownerUserId,
			from: "system",
			to: manager.name,
			body: deliveryText(p, p.digestTime, now, news, "manual"),
			projectId: manager.project_id,
			clientId: `digest-run:${clientId}`,
			conversationId: topic,
			rootId: null,
			waitJson: JSON.stringify({
				kind: "digest",
				trigger: "manual",
				at: new Date(now).toISOString(),
				...(blockId !== null ? { block: blockId } : {}),
				projects: news.filter((n) => n.lines > 0 || n.still).map((n) => n.name),
			}),
		});
		if (!r.replayed) {
			if (blockId !== null) await this.acp.markDigestRun(ownerUserId, blockId, r.message.id);
			if (topic) await this.acp.coverDigestBlocks(ownerUserId, topic, r.message.id);
		}
		return r;
	}

	/** GET /manager/digest: the next hour, «Resúmenes» and today's counts (Avisos › Hoy). */
	async status(ownerUserId: string) {
		const p = await this.acp.managerProfile(ownerUserId);
		const manager = await this.acp.managerOf(ownerUserId);
		const open = await dbQuery<{ ref: string }>(
			"SELECT ref FROM external_waits INDEXED BY idx_external_waits_open_owner WHERE owner_user_id = ? AND kind = 'digest' AND state = 'open'",
			[ownerUserId],
		);
		const next = open.results[0] ? instantOfDigestRef(open.results[0].ref) : null;
		const key = digestTopicKey(ownerUserId);
		const topic = await dbQuery<{ id: string }>(
			"SELECT id FROM conversations WHERE owner_user_id = ? AND client_request_id = ?",
			[ownerUserId, key],
		);
		const t = manager ? await this.today(manager, p) : { activations: 0, tokens: 0 };
		return {
			next: next === null ? null : new Date(next).toISOString(),
			nextLocal: next === null ? null : localText(next, p.timezone),
			conversationId: topic.results[0]?.id ?? null,
			today: {
				activations: t.activations,
				activationsMax: DIGEST_ACTIVATIONS_MAX,
				tokensCapReached: t.tokens >= DIGEST_TOKENS_MAX,
			},
		};
	}
}

/** «N novedades en M proyectos · K te esperan» as numbers (a «sin movimiento» crossing is one). */
export function digestCounts(news: Array<{ lines: number; still: boolean; waiting: number }>) {
	const withNews = news.filter((n) => n.lines > 0 || n.still);
	return {
		news: withNews.reduce((a, n) => a + n.lines + (n.still ? 1 : 0), 0),
		projects: withNews.length,
		waiting: news.reduce((a, n) => a + n.waiting, 0),
	};
}

/**
 * What the Manager reads when its digest runs: the hour and who asked, the
 * projects with news (the only ones to read), the ones without, those that
 * crossed «sin movimiento», and «qué cubrir» in the person's words. Names
 * only: the projects' content comes from `st changes`, as data.
 */
export function deliveryText(
	p: ManagerProfile,
	hhmm: string,
	at: number,
	news: Array<{ name: string; lines: number; still: boolean }>,
	trigger: "scheduled" | "manual",
): string {
	const q = (names: string[]) => names.map((n) => `«${n}»`).join(", ");
	const withNews = news.filter((n) => n.lines > 0).map((n) => n.name);
	const still = news.filter((n) => n.still).map((n) => n.name);
	const without = news.filter((n) => n.lines === 0 && !n.still).map((n) => n.name);
	const lines = [
		trigger === "manual"
			? `[Resumen · «Correrlo ahora»] La persona pidió el resumen ahora (${localText(at, p.timezone)}, ${p.timezone}).`
			: `[Resumen programado] Es el resumen de las ${hhmm} que la persona configuró en Avisos (${localText(at, p.timezone)}, ${p.timezone}).`,
		withNews.length
			? `Novedades desde tu última lectura en: ${q(withNews)}.`
			: "Ningún proyecto tiene novedades desde tu última lectura.",
		...(still.length
			? [
					`Sin movimiento desde hace más de 24 h, con trabajo abierto (cuenta como novedad): ${q(still)}.`,
				]
			: []),
		...(without.length ? [`Sin novedades: ${q(without)}.`] : []),
		...(p.digestCover ? [`Qué cubrir, en palabras de la persona: «${p.digestCover}».`] : []),
		withNews.length || still.length
			? "Leé solo esos proyectos con st changes y armá el informe del resumen. En este turno no programes nada."
			: "Contestá en una línea que no hubo novedades. En este turno no programes nada.",
	];
	return lines.join("\n");
}
