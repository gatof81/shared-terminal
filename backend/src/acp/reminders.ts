/**
 * acp/reminders.ts — the Manager's reminders (Etapa 8D, spec-8d §2 rules 3–5,
 * 8, 9 and §4 «Recordatorio»; §12 amendments 4, 5 and 7).
 *
 * A reminder is an external wait of kind `at` (v62): the Manager declares it,
 * only in a turn whose message in course the person wrote; at its hour the
 * backend writes the message with the person's text — no turn, no model, the
 * Manager's session may be stopped — and the person completes, postpones or
 * cancels it by their own routes. `at` is a stored kind, never one an agent
 * declares by POST /waits (WAIT_KINDS).
 *
 * The row: `ref` = `<requested instant>/<8 hex of the text>` (the instant to
 * the minute, UTC; the hash lets two reminders share an hour while a retried
 * declaration finds its own), `expires_at` = that hour + 7 days, so a backend
 * of before 8D (a rollback) does not close it in silence the hour it rings;
 * `label` = the text, redacted. The hour it is delivered is computed, never
 * stored: the requested one, or the end of the quiet window it falls in.
 */

import { createHash } from "node:crypto";
import { dbQuery } from "../db.js";
import { logger } from "../logger.js";
import type { AcpAgents, AgentRow, MessageRow } from "./agents.js";
import type { ManagerProfile } from "./managerProfile.js";
import { redactSecrets } from "./projectSecrets.js";
import { inQuietWindow, localTime, nextWallTime, wallToInstant } from "./wallTime.js";

/** Per message in course and open per person (spec-8d rule 3). */
export const REMINDERS_PER_MESSAGE = 3;
export const REMINDERS_OPEN_MAX = 30;
/** The text, in UTF-8 bytes: it is a push body (rule 8) and the line «Programado». */
export const REMINDER_TEXT_MAX_BYTES = 200;
/** How far ahead a reminder may be set. */
const HORIZON_MS = 366 * 24 * 60 * 60 * 1000;
const EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
/** Delivered later than this after its hour: «atrasado» (a stop, an outage, the switch off). */
export const LATE_AFTER_MS = 15 * 60 * 1000;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export class ReminderError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}

/** The columns of `external_waits` a reminder uses. */
export interface ReminderRow {
	id: number;
	owner_user_id: string;
	project_id: string;
	agent_id: string | null;
	agent: string | null;
	conversation_id: string | null;
	message_id: number | null;
	ref: string;
	label: string | null;
	state: "open" | "met" | "expired" | "cancelled";
	reason: string | null;
	delivery: string | null;
	delivered_message_id: number | null;
	reviewed_at: string | null;
	created_at: string;
	closed_at: string | null;
}

// ── Time ─────────────────────────────────────────────────────────────────

const AT_RE = /^(\d{4})-(\d\d)-(\d\d)T([01]\d|2[0-3]):([0-5]\d)(Z)?$/;

/**
 * «2026-12-26T09:00» in the profile's zone, or with `Z` in UTC (spec-8d §5),
 * as an instant; null when it is not one of those two shapes or not a date.
 * A local hour the clock skips moves forward by the jump, a repeated one is
 * the first (wallTime.ts).
 */
export function instantOf(v: unknown, tz: string): number | null {
	if (typeof v !== "string") return null;
	const m = AT_RE.exec(v);
	if (!m) return null;
	const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const check = new Date(Date.UTC(year, month - 1, day));
	if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
	const hhmm = `${m[4]}:${m[5]}`;
	return m[6]
		? Date.UTC(year, month - 1, day, Number(m[4]), Number(m[5]))
		: wallToInstant({ year, month, day }, hhmm, tz);
}

const hhmmOf = (ms: number, tz: string) => {
	const l = localTime(ms, tz);
	return `${String(l.hour).padStart(2, "0")}:${String(l.minute).padStart(2, "0")}`;
};

/**
 * When a reminder for `at` is delivered under this profile: its hour, or —
 * inside the quiet window — the window's end (amendment 4). Computed on each
 * read, so a window changed after the declaration is the one that holds.
 */
export function dueAt(
	at: number,
	p: Pick<ManagerProfile, "quietFrom" | "quietTo" | "timezone">,
): number {
	if (!inQuietWindow(hhmmOf(at, p.timezone), p.quietFrom, p.quietTo)) return at;
	return nextWallTime(at, p.quietTo, [1, 2, 3, 4, 5, 6, 7], p.timezone) ?? at;
}

const DAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
/** «vie 26-12, 09:00» in the zone: how the Manager repeats it to the person. */
export function localText(ms: number, tz: string): string {
	const l = localTime(ms, tz);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${DAYS[l.weekday - 1]} ${two(l.day)}-${two(l.month)}, ${two(l.hour)}:${two(l.minute)}`;
}

const minuteIso = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
/** The requested instant of a reminder's ref. */
export const instantOfRef = (ref: string) => Date.parse(`${ref.slice(0, 16)}:00Z`);

// ── Text ─────────────────────────────────────────────────────────────────

const isWellFormed = (s: string) => (s as string & { isWellFormed(): boolean }).isWellFormed();
/** One line: no control, format-free line breaks (Zl/Zp) or tab — it is a push body. */
const TEXT_FORBIDDEN_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;

function textOf(v: unknown): string | null {
	if (typeof v !== "string" || !isWellFormed(v)) return null;
	const t = v.normalize("NFC").trim();
	if (!t || TEXT_FORBIDDEN_RE.test(t) || Buffer.byteLength(t, "utf8") > REMINDER_TEXT_MAX_BYTES)
		return null;
	return t;
}

// ── Views ────────────────────────────────────────────────────────────────

/** What the person's routes and the declaration answer. */
export function reminderView(w: ReminderRow, p: ManagerProfile) {
	const at = instantOfRef(w.ref);
	const due = dueAt(at, p);
	return {
		id: w.id,
		text: w.label ?? "",
		at: new Date(at).toISOString(),
		dueAt: new Date(due).toISOString(),
		/** The hour falls in the quiet window: it arrives at its end (`dueAt`). */
		quiet: due !== at,
		local: localText(due, p.timezone),
		timezone: p.timezone,
		state: w.state,
		/** Completed by the person («Listo»). */
		done: w.reviewed_at !== null,
		reason: w.reason,
		conversationId: w.conversation_id,
		/** The person's message it was asked in («Ir a ese mensaje ↑»). */
		messageId: w.message_id,
		deliveredMessageId: w.delivered_message_id,
		createdAt: w.created_at,
		closedAt: w.closed_at,
	};
}

// ── The module ───────────────────────────────────────────────────────────

const COLS =
	"id, owner_user_id, project_id, agent_id, agent, conversation_id, message_id, ref, label, state, reason, delivery, delivered_message_id, reviewed_at, created_at, closed_at";

export class Reminders {
	constructor(
		private readonly acp: AcpAgents,
		private readonly now: () => number = Date.now,
	) {}

	private publish(w: ReminderRow): void {
		this.acp.emit(w.owner_user_id, { type: "reminder", projectId: w.project_id, id: w.id });
	}

	/**
	 * The Manager's declaration (POST /manager/reminders), with the session
	 * credential of `running`. Rule 3 is checked here, on the message in
	 * course and not on its root: a turn opened by a delivery of Shared
	 * Terminal (`from_id = 'system'`, or any wait's) declares nothing — that
	 * turn's root is still the person's message (k169).
	 */
	async declare(
		agent: AgentRow,
		running: MessageRow,
		body: unknown,
	): Promise<{ row: ReminderRow; existing: boolean; profile: ManagerProfile }> {
		if (agent.profile !== "manager") throw new ReminderError(403, "manager-only");
		if (running.from_id !== "owner" || running.wait_id !== null)
			throw new ReminderError(403, "owner-message-required");
		const p = await this.acp.managerProfile(agent.owner_user_id);
		// Amendment 7: off, nothing is declared that would not ring.
		if (!p.proactive) throw new ReminderError(409, "proactive-off");
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const at = instantOf(b.at, p.timezone);
		if (at === null) throw new ReminderError(400, "bad-at");
		const now = this.now();
		if (at <= now) throw new ReminderError(400, "at-past");
		if (at > now + HORIZON_MS) throw new ReminderError(400, "at-too-far");
		const text = textOf(b.text);
		if (text === null)
			throw new ReminderError(400, "bad-reminder-text", { maxBytes: REMINDER_TEXT_MAX_BYTES });
		const label = await redactSecrets(agent.owner_user_id, text);
		const ref = `${minuteIso(at)}/${createHash("sha256").update(label).digest("hex").slice(0, 8)}`;
		// Both caps in the INSERT (concurrent declarations cannot overshoot);
		// the same reminder again is the per-agent index's conflict while it is
		// open — and, once delivered, the NOT EXISTS: a command retried in the
		// same turn after its reminder already rang must not ring it twice.
		// Scoped to the message in course, so the person asking again later for
		// the same hour and text is a new reminder.
		const r = await dbQuery<ReminderRow>(
			`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, context, conversation_id, root_id, message_id, kind, ref, expires_at, label)
			 SELECT a.owner_user_id, a.project_id, a.agent_id, a.name, ?2, ?3, ?4, ?5, 'at', ?6, ?7, ?8
			 FROM acp_agents a WHERE a.agent_id = ?1 AND a.profile = 'manager'
				AND (SELECT COUNT(*) FROM external_waits w INDEXED BY idx_external_waits_open_owner
					WHERE w.owner_user_id = a.owner_user_id AND w.agent_id = a.agent_id AND w.state = 'open' AND w.kind = 'at') < ?9
				AND (SELECT COUNT(*) FROM external_waits w INDEXED BY idx_external_waits_agent
					WHERE w.owner_user_id = a.owner_user_id AND w.agent_id = a.agent_id AND w.kind = 'at' AND w.message_id = ?5) < ?10
				AND NOT EXISTS (SELECT 1 FROM external_waits w INDEXED BY idx_external_waits_agent
					WHERE w.owner_user_id = a.owner_user_id AND w.agent_id = a.agent_id AND w.kind = 'at'
						AND w.message_id = ?5 AND w.ref = ?6 AND w.state IN ('open', 'met'))
			 ON CONFLICT DO NOTHING RETURNING ${COLS}`,
			[
				agent.agent_id,
				running.context,
				running.conversation_id,
				running.root_id ?? running.id,
				running.id,
				ref,
				new Date(at + EXPIRY_MS).toISOString(),
				label,
				REMINDERS_OPEN_MAX,
				REMINDERS_PER_MESSAGE,
			],
		);
		if (r.results[0]) {
			this.publish(r.results[0]);
			logger.info(
				`[reminders] @${agent.name} declared #${r.results[0].id} for ${ref.slice(0, 17)}`,
			);
			return { row: r.results[0], existing: false, profile: p };
		}
		// Open (any message), or delivered from this very message.
		const same = await dbQuery<ReminderRow>(
			`SELECT ${COLS} FROM external_waits INDEXED BY idx_external_waits_agent
			 WHERE owner_user_id = ?1 AND agent_id = ?2 AND kind = 'at' AND ref = ?3
				AND (state = 'open' OR (state = 'met' AND message_id = ?4))
			 ORDER BY state = 'open' DESC, id DESC LIMIT 1`,
			[agent.owner_user_id, agent.agent_id, ref, running.id],
		);
		if (same.results[0]) return { row: same.results[0], existing: true, profile: p };
		const n = await dbQuery<{ open: number; here: number }>(
			`SELECT
				(SELECT COUNT(*) FROM external_waits w INDEXED BY idx_external_waits_open_owner
					WHERE w.owner_user_id = ?1 AND w.agent_id = ?2 AND w.state = 'open' AND w.kind = 'at') AS open,
				(SELECT COUNT(*) FROM external_waits w INDEXED BY idx_external_waits_agent
					WHERE w.owner_user_id = ?1 AND w.agent_id = ?2 AND w.kind = 'at' AND w.message_id = ?3) AS here`,
			[agent.owner_user_id, agent.agent_id, running.id],
		);
		const c = n.results[0];
		if (c && c.here >= REMINDERS_PER_MESSAGE)
			throw new ReminderError(409, "too-many-reminders", {
				scope: "message",
				max: REMINDERS_PER_MESSAGE,
			});
		if (c && c.open >= REMINDERS_OPEN_MAX)
			throw new ReminderError(409, "too-many-reminders", {
				scope: "open",
				max: REMINDERS_OPEN_MAX,
			});
		throw new Error("reminder insert returned nothing");
	}

	/**
	 * The reminders delivered in `msg`'s topic since the Manager's previous
	 * turn there (architect's review of #1400): they never went through its
	 * session, so the next turn's header names them once — the person may
	 * answer one («mañana», «ya lo hice») and the model must know which. The
	 * previous turn is the last message to it in that topic a runner took
	 * (`attempts > 0`); a reminder's row is born done with `attempts = 0`.
	 * At most 5, the newest; said in the profile's zone.
	 */
	async unseenIn(
		agent: AgentRow,
		msg: MessageRow,
	): Promise<Array<{ text: string; local: string }>> {
		if (agent.profile !== "manager") return [];
		const r = await dbQuery<{ result_text: string | null; wait_json: string | null }>(
			`SELECT m.result_text, m.wait_json FROM agent_messages m INDEXED BY idx_agent_messages_inbox
			 WHERE m.owner_user_id = ?1 AND m.to_id = ?2 AND m.state = 'done' AND m.id < ?4
				AND m.from_id = 'system' AND m.wait_id IS NOT NULL AND m.attempts = 0
				AND m.conversation_id IS ?3 AND json_extract(m.wait_json, '$.kind') = 'at'
				AND m.id > COALESCE((SELECT MAX(p.id) FROM agent_messages p INDEXED BY idx_agent_messages_inbox
					WHERE p.owner_user_id = ?1 AND p.to_id = ?2 AND p.id < ?4 AND p.attempts > 0
						AND p.conversation_id IS ?3), 0)
			 ORDER BY m.id DESC LIMIT 5`,
			[agent.owner_user_id, agent.name, msg.conversation_id, msg.id],
		);
		if (!r.results.length) return [];
		const p = await this.acp.managerProfile(agent.owner_user_id);
		return r.results.reverse().map((x) => {
			let due = Number.NaN;
			try {
				due = Date.parse(String((JSON.parse(x.wait_json ?? "{}") as { dueAt?: unknown }).dueAt));
			} catch {}
			return {
				text: x.result_text ?? "",
				local: Number.isNaN(due) ? "" : localText(due, p.timezone),
			};
		});
	}

	/** The kind of one of the agent's waits, or null (the cancel route's check). */
	async kindOf(ownerUserId: string, agentId: string, id: number): Promise<string | null> {
		const r = await dbQuery<{ kind: string }>(
			"SELECT kind FROM external_waits WHERE id = ? AND owner_user_id = ? AND agent_id = ?",
			[id, ownerUserId, agentId],
		);
		return r.results[0]?.kind ?? null;
	}

	/** The person's reminders: open ones, and the closed of the last 30 days («Anteriores»). */
	async list(ownerUserId: string): Promise<ReminderRow[]> {
		const r = await dbQuery<ReminderRow>(
			`SELECT ${COLS} FROM external_waits INDEXED BY idx_external_waits_project
			 WHERE owner_user_id = ?1 AND project_id = (SELECT project_id FROM acp_agents WHERE owner_user_id = ?1 AND profile = 'manager')
				AND kind = 'at' AND (state = 'open' OR created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days'))
			 ORDER BY id DESC LIMIT 200`,
			[ownerUserId],
		);
		return r.results;
	}

	private async one(ownerUserId: string, id: number): Promise<ReminderRow> {
		const r = await dbQuery<ReminderRow>(
			`SELECT ${COLS} FROM external_waits WHERE id = ? AND owner_user_id = ? AND kind = 'at'`,
			[id, ownerUserId],
		);
		if (!r.results[0]) throw new ReminderError(404, "reminder-not-found");
		return r.results[0];
	}

	/** «Listo» on a delivered reminder, or its «Deshacer» (`done: false`). */
	async done(ownerUserId: string, id: number, done: boolean): Promise<ReminderRow> {
		const r = await dbQuery<ReminderRow>(
			`UPDATE external_waits SET reviewed_at = CASE WHEN ?3 THEN COALESCE(reviewed_at, ${NOW}) END
			 WHERE id = ?1 AND owner_user_id = ?2 AND kind = 'at' AND state = 'met' RETURNING ${COLS}`,
			[id, ownerUserId, done ? 1 : 0],
		);
		if (r.results[0]) {
			this.publish(r.results[0]);
			return r.results[0];
		}
		const w = await this.one(ownerUserId, id);
		throw new ReminderError(409, "reminder-not-delivered", { state: w.state });
	}

	/**
	 * «Posponer» to `at` (the declaration's shapes, in the profile's zone):
	 * an open reminder moves; a delivered or cancelled one opens again at that
	 * hour — the latter is «Deshacer» of a cancel. Its text and its message
	 * stay; the next delivery is a new message (the ref, and so the client
	 * id, changes with the hour).
	 */
	async snooze(ownerUserId: string, id: number, body: unknown): Promise<ReminderRow> {
		const p = await this.acp.managerProfile(ownerUserId);
		const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
		const at = instantOf(b.at, p.timezone);
		if (at === null) throw new ReminderError(400, "bad-at");
		const now = this.now();
		if (at <= now) throw new ReminderError(400, "at-past");
		if (at > now + HORIZON_MS) throw new ReminderError(400, "at-too-far");
		const w = await this.one(ownerUserId, id);
		if (w.state === "expired") throw new ReminderError(409, "reminder-expired");
		const ref = `${minuteIso(at)}${w.ref.slice(17)}`;
		try {
			const r = await dbQuery<ReminderRow>(
				`UPDATE external_waits SET state = 'open', ref = ?3, expires_at = ?4, reason = NULL,
					outcome = NULL, outcome_at = NULL, closed_at = NULL, delivery = NULL, delivery_note = NULL,
					delivered_message_id = NULL, reviewed_at = NULL, notified_at = NULL
				 WHERE id = ?1 AND owner_user_id = ?2 AND kind = 'at' AND state IN ('open', 'met', 'cancelled')
				 RETURNING ${COLS}`,
				[id, ownerUserId, ref, new Date(at + EXPIRY_MS).toISOString()],
			);
			if (!r.results[0]) throw new ReminderError(409, "reminder-expired");
			this.publish(r.results[0]);
			return r.results[0];
		} catch (err) {
			// Another open reminder of the same text already at that hour (the per-agent index).
			if (/UNIQUE/i.test((err as Error).message)) throw new ReminderError(409, "reminder-exists");
			throw err;
		}
	}

	/** «Cancelar» an open reminder (undone by `snooze` to its hour). */
	async cancel(ownerUserId: string, id: number): Promise<ReminderRow> {
		const r = await dbQuery<ReminderRow>(
			`UPDATE external_waits SET state = 'cancelled', reason = 'cancelled-by-owner', closed_at = ${NOW}
			 WHERE id = ? AND owner_user_id = ? AND kind = 'at' AND state = 'open' RETURNING ${COLS}`,
			[id, ownerUserId],
		);
		if (r.results[0]) {
			this.publish(r.results[0]);
			return r.results[0];
		}
		const w = await this.one(ownerUserId, id);
		throw new ReminderError(409, "reminder-not-open", { state: w.state });
	}

	/**
	 * Every reminder whose hour came, delivered (the reader's round, every
	 * 60 s). Not while the switch is off (rule 1: they wait and ring together
	 * when it is turned on), nor inside the quiet window (rule 9), nor under
	 * the server-wide stop. The Manager's session plays no part (rule 5).
	 * Returns what it delivered, for the push (PR 4).
	 */
	async deliverDue(): Promise<Array<{ row: ReminderRow; message: MessageRow; late: boolean }>> {
		const stop = await dbQuery<{ n: number }>("SELECT COUNT(*) AS n FROM automation_stop");
		if (Number(stop.results[0]?.n) > 0) return [];
		const open = await dbQuery<ReminderRow>(
			`SELECT ${COLS.split(", ")
				.map((c) => `w.${c}`)
				.join(", ")} FROM external_waits w INDEXED BY idx_external_waits_open
			 WHERE w.state = 'open' AND w.kind = 'at' ORDER BY w.id`,
		);
		const now = this.now();
		const profiles = new Map<string, ManagerProfile>();
		const out: Array<{ row: ReminderRow; message: MessageRow; late: boolean }> = [];
		for (const w of open.results) {
			try {
				let p = profiles.get(w.owner_user_id);
				if (!p) {
					p = await this.acp.managerProfile(w.owner_user_id);
					profiles.set(w.owner_user_id, p);
				}
				if (!p.proactive || !w.agent) continue;
				const at = instantOfRef(w.ref);
				const due = dueAt(at, p);
				if (due > now || inQuietWindow(hhmmOf(now, p.timezone), p.quietFrom, p.quietTo)) continue;
				const late = now - due > LATE_AFTER_MS;
				const message = await this.acp.writeDone({
					ownerUserId: w.owner_user_id,
					manager: w.agent,
					projectId: w.project_id,
					conversationId: w.conversation_id,
					waitId: w.id,
					clientId: `reminder:${w.id}:${w.ref}`,
					text: w.label ?? "",
					waitJson: JSON.stringify({
						kind: "at",
						text: w.label ?? "",
						at: new Date(at).toISOString(),
						dueAt: new Date(due).toISOString(),
						late,
						askedIn: w.message_id,
					}),
				});
				// Met and delivered in one statement, only from `open` at the same
				// hour: a snooze or a cancel in between wins, and a round cut after
				// the message finds it again by its client id (no second message).
				const r = await dbQuery<ReminderRow>(
					`UPDATE external_waits SET state = 'met', outcome = 'success', outcome_at = ${NOW}, closed_at = ${NOW},
						delivery = 'delivered', delivered_message_id = ?3
					 WHERE id = ?1 AND state = 'open' AND ref = ?2 RETURNING ${COLS}`,
					[w.id, w.ref, message.id],
				);
				if (r.results[0]) {
					this.publish(r.results[0]);
					out.push({ row: r.results[0], message, late });
					logger.info(
						`[reminders] #${w.id} delivered as message #${message.id}${late ? " (late)" : ""}`,
					);
				}
			} catch (err) {
				logger.warn(`[reminders] #${w.id}: ${(err as Error).message} (retried next round)`);
			}
		}
		// One event per person: several delivered together (the switch turned on
		// after a pause) are one grouped push (adenda §3).
		const byOwner = new Map<string, typeof out>();
		for (const d of out)
			byOwner.set(d.row.owner_user_id, [...(byOwner.get(d.row.owner_user_id) ?? []), d]);
		for (const [owner, ds] of byOwner)
			this.acp.emit(owner, {
				type: "reminders-delivered",
				reminders: ds.map((d) => {
					const j = JSON.parse(d.message.wait_json ?? "{}") as { dueAt?: string };
					return {
						waitId: d.row.id,
						messageId: d.message.id,
						text: d.row.label ?? "",
						dueAt: j.dueAt ?? "",
						late: d.late,
						projectId: d.message.project_id ?? d.row.project_id,
						conversationId: d.message.conversation_id,
					};
				}),
			});
		return out;
	}
}
