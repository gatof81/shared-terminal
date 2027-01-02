/**
 * acp/encargoWaits.ts — the joint wait of a person's request (Etapa 8C.1 §3,
 * docs/design/etapa-8/spec-8c1.md).
 *
 * The Manager sends with `--joint`: the first such send under the person's
 * message R opens ONE `external_waits` row of kind `encargos` (the Manager's,
 * in T, `ref` = R), and from then on every request of R is in it. While it is
 * open, v69's reply trigger and `noticeUnfinished` write nothing back to T:
 * each result stays on its request, where T's cards read it. This pass — in
 * the reader's round, next to the reminders' — closes it and wakes the
 * Manager ONCE with a block of every result:
 *
 * - `all`: the turn that opened it ended, no request of R is queued or
 *   running and R has no live draft;
 * - `deadline`: its `expires_at` came;
 * - `owner`: the person's «Consolidar ahora» (`consolidate`).
 *
 * With nothing of R that went out and was not cancelled by the person
 * (`all` or `owner`), it closes `cancelled` and wakes nobody.
 *
 * Order (#1774): close first — one statement, only from `open`, `delivery`
 * left NULL as the mark of «wake-up still to write» —, then read R's
 * requests and write the wake-up (key `encargos:<wait>`), then `delivered`.
 * From the close on, the trigger writes what ends one by one again, and the
 * block reads each request together with whether its reply or notice is
 * already written (one statement): that one goes as «te llega aparte» (or
 * «ya te llegó aparte», written before the wait opened), without its text. So each result reaches the Manager exactly once. A round
 * cut between the steps is resumed from the closed rows with `delivery` NULL
 * (the key prevents a second wake-up); while it is NULL, T stays in use
 * (`wait-open`). The generic expiry and delivery skip this kind.
 */

import { dbQuery } from "../db.js";
import { logger } from "../logger.js";
import { type AcpAgents, type AgentRow, DRAFT_TTL_MS, type DraftView } from "./agents.js";
import { publishWait, type WaitRow } from "./waitRow.js";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** `--within`, in minutes (8C.1 §3.2). */
export const JOINT_DEFAULT_MIN = 120;
export const JOINT_MIN = 5;
export const JOINT_MAX = 24 * 60;
/** One result in the block, and the whole block (8C.1 §3.4). */
const RESULT_MAX = 4_000;
const BLOCK_MAX = 32_000;

export type JointReason = "all" | "deadline" | "owner";
const REASON_TEXT: Record<JointReason, string> = {
	all: "todos terminaron",
	deadline: "venció el plazo",
	owner: "lo pidió la persona",
};

interface DraftRowLite {
	id: number;
	note: string | null;
	created_at: string;
	confirmed_at: string | null;
}

/** A request of R as the block reads it: with whether its reply or notice is already written. */
interface BlockRow {
	id: number;
	to_id: string;
	project_id: string | null;
	project_name: string | null;
	state: string;
	note: string | null;
	cancelled_at: string | null;
	result_text: string | null;
	listed: number;
	answered_apart: number;
	/** Its reply was written before the wait opened: the Manager already read it. */
	answered_before: number;
}

export class EncargoWaits {
	constructor(private readonly acp: AcpAgents) {}

	/**
	 * Opens R's joint wait, or finds the open one (the base's unique open index
	 * keeps one per root): a later send joins it and does not move its deadline.
	 * Called after the request (or draft) was written: a refused send leaves no
	 * wait behind.
	 */
	async open(o: {
		manager: AgentRow;
		conversationId: string;
		rootId: number;
		turnId: number;
		withinMin: number;
	}): Promise<{ wait: WaitRow; opened: boolean }> {
		const m = o.manager;
		const r = await dbQuery<WaitRow>(
			`INSERT INTO external_waits (owner_user_id, project_id, agent_id, agent, conversation_id, root_id, message_id, kind, ref, expires_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'encargos', ?8, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+' || ?9 || ' minutes'))
			 ON CONFLICT DO NOTHING RETURNING *`,
			[
				m.owner_user_id,
				m.project_id,
				m.agent_id,
				m.name,
				o.conversationId,
				o.rootId,
				o.turnId,
				String(o.rootId),
				o.withinMin,
			],
		);
		if (r.results[0]) {
			publishWait(this.acp, r.results[0]);
			return { wait: r.results[0], opened: true };
		}
		const w = await this.openOf(m, o.rootId);
		if (!w) throw new Error("joint wait insert returned nothing");
		return { wait: w, opened: false };
	}

	/** The Manager's open joint waits (`st encargos`), by its index of open waits. */
	async openOfManager(manager: AgentRow): Promise<WaitRow[]> {
		const r = await dbQuery<WaitRow>(
			`SELECT * FROM external_waits INDEXED BY idx_external_waits_open_owner
			 WHERE owner_user_id = ? AND agent_id = ? AND state = 'open' AND kind = 'encargos' ORDER BY id`,
			[manager.owner_user_id, manager.agent_id],
		);
		return r.results;
	}

	/** R's open joint wait, by the unique open index. */
	async openOf(manager: AgentRow, rootId: number): Promise<WaitRow | null> {
		const r = await dbQuery<WaitRow>(
			`SELECT * FROM external_waits INDEXED BY idx_external_waits_one_open
			 WHERE owner_user_id = ? AND agent_id = ? AND kind = 'encargos' AND ref = ? AND IFNULL(task_id, 0) = 0 AND state = 'open'`,
			[manager.owner_user_id, manager.agent_id, String(rootId)],
		);
		return r.results[0] ?? null;
	}

	/**
	 * The pilot's numbers since `since` (8C.1 §9.2), from what is already
	 * stored — counts only, no text: drafts by state (and how long the person
	 * took to confirm), requests by type, and per closed joint wait its reason,
	 * how many results it held and how many came apart later. «Despertares
	 * evitados» = held − waits that woke. An occasional read bounded by `since`.
	 */
	async stats(manager: AgentRow, since: string) {
		const owner = manager.owner_user_id;
		const drafts = await dbQuery<DraftRowLite>(
			`SELECT d.id, d.note, d.created_at,
				(SELECT c.created_at FROM agent_messages c WHERE c.owner_user_id = d.owner_user_id AND c.client_id = 'draft:' || d.id) AS confirmed_at
			 FROM agent_messages d INDEXED BY idx_agent_messages_to
			 WHERE d.owner_user_id = ?1 AND d.to_id = ?2 AND d.from_id = 'system' AND d.created_at >= ?3
			 AND json_extract(d.wait_json, '$.kind') = 'encargo-draft'`,
			[owner, manager.name, since],
		);
		const byState = { live: 0, confirmed: 0, discarded: 0, replaced: 0, expired: 0 };
		const waited: number[] = [];
		for (const d of drafts.results) {
			if (d.confirmed_at) {
				byState.confirmed++;
				waited.push(Math.round((Date.parse(d.confirmed_at) - Date.parse(d.created_at)) / 1000));
			} else if (d.note === "discarded" || d.note === "replaced") byState[d.note]++;
			else if (Date.parse(d.created_at) + DRAFT_TTL_MS <= Date.now()) byState.expired++;
			else byState.live++;
		}
		waited.sort((a, b) => a - b);
		const types = await dbQuery<{ t: string | null; n: number }>(
			`SELECT m.request_type AS t, COUNT(*) AS n FROM agent_messages m INDEXED BY idx_agent_messages_reply_conv
			 WHERE m.owner_user_id = ?1 AND m.reply_conversation_id IS NOT NULL AND m.kind = 'request'
			 AND m.from_id = ?2 AND m.notice = 0 AND m.created_at >= ?3 GROUP BY m.request_type`,
			[owner, manager.name, since],
		);
		const waits = await dbQuery<WaitRow>(
			`SELECT * FROM external_waits INDEXED BY idx_external_waits_agent
			 WHERE owner_user_id = ?1 AND agent_id = ?2 AND kind = 'encargos' AND created_at >= ?3`,
			[owner, manager.agent_id, since],
		);
		const reasons = { all: 0, deadline: 0, owner: 0, cancelled: 0, open: 0 };
		let held = 0;
		let apart = 0;
		let woke = 0;
		for (const w of waits.results) {
			if (w.state === "open") {
				reasons.open++;
				continue;
			}
			if (w.state === "cancelled") reasons.cancelled++;
			else if (w.reason === "all" || w.reason === "deadline" || w.reason === "owner")
				reasons[w.reason]++;
			if (w.delivered_message_id !== null) woke++;
			const r = await dbQuery<{ held: number; apart: number }>(
				`SELECT COALESCE(SUM(NOT a.x), 0) AS held, COALESCE(SUM(a.x), 0) AS apart FROM (
					SELECT EXISTS (SELECT 1 FROM agent_messages x INDEXED BY idx_agent_messages_reply
						WHERE x.owner_user_id = m.owner_user_id AND x.reply_to = m.id AND x.kind = 'reply'
						AND x.created_at >= ?4) AS x
					FROM agent_messages m INDEXED BY idx_agent_messages_root
					WHERE m.owner_user_id = ?1 AND m.root_id = ?2 AND m.from_id = ?3 AND m.kind = 'request'
					AND m.reply_conversation_id IS NOT NULL AND m.notice = 0 AND m.cancelled_at IS NULL) a`,
				[owner, Number(w.ref), manager.name, w.closed_at ?? w.created_at],
			);
			held += Number(r.results[0]?.held ?? 0);
			apart += Number(r.results[0]?.apart ?? 0);
		}
		return {
			since,
			drafts: {
				...byState,
				confirmSecondsMedian: waited.length ? waited[Math.floor(waited.length / 2)] : null,
			},
			encargos: Object.fromEntries(types.results.map((x) => [x.t ?? "sin-tipo", Number(x.n)])),
			waits: reasons,
			held,
			apart,
			woke,
			avoided: held - woke,
		};
	}

	/** T's joint waits, oldest first (its cards' line), by the Manager's index of waits. */
	async ofConversation(ownerUserId: string, conversationId: string): Promise<WaitRow[]> {
		const manager = await this.acp.managerOf(ownerUserId);
		if (!manager) return [];
		const r = await dbQuery<WaitRow>(
			`SELECT * FROM (SELECT * FROM external_waits INDEXED BY idx_external_waits_agent
				WHERE owner_user_id = ? AND agent_id = ? AND kind = 'encargos' AND conversation_id = ?
				ORDER BY id DESC LIMIT 200) ORDER BY id`,
			[ownerUserId, manager.agent_id, conversationId],
		);
		return r.results;
	}

	/** The reader's round: what is due closes and wakes; what a cut round left, wakes. */
	async round(): Promise<void> {
		// Under the server-wide stop the pass does not run: the wait stays open.
		const stop = await dbQuery<{ n: number }>("SELECT COUNT(*) AS n FROM automation_stop");
		if (Number(stop.results[0]?.n) > 0) return;
		const open = await dbQuery<WaitRow>(
			`SELECT * FROM external_waits INDEXED BY idx_external_waits_open
			 WHERE state = 'open' AND kind = 'encargos' ORDER BY id`,
		);
		for (const w of open.results) {
			try {
				const why = await this.due(w);
				if (why) await this.close(w, why);
			} catch (err) {
				logger.warn(`[encargos] #${w.id}: ${(err as Error).message} (retried next round)`);
			}
		}
		const cut = await dbQuery<WaitRow>(
			`SELECT * FROM external_waits INDEXED BY idx_external_waits_undelivered
			 WHERE delivery IS NULL AND state IN ('met', 'expired') AND kind = 'encargos' ORDER BY id`,
		);
		for (const w of cut.results) {
			try {
				await this.wake(w);
			} catch (err) {
				logger.warn(`[encargos] #${w.id}: ${(err as Error).message} (retried next round)`);
			}
		}
	}

	/**
	 * «Consolidar ahora» (the person): closes R's open wait in T with what there
	 * is and wakes the Manager now. A second tap finds it closed and returns it
	 * as it is — one wake-up. Null = R never had a joint wait in T.
	 */
	async consolidate(
		ownerUserId: string,
		conversationId: string,
		rootId: number,
	): Promise<WaitRow | null> {
		const manager = await this.acp.managerOf(ownerUserId);
		if (!manager) return null;
		const w = await this.openOf(manager, rootId);
		if (w && w.conversation_id === conversationId) return (await this.close(w, "owner")) ?? w;
		const last = await dbQuery<WaitRow>(
			`SELECT * FROM external_waits INDEXED BY idx_external_waits_agent
			 WHERE owner_user_id = ? AND agent_id = ? AND kind = 'encargos' AND ref = ? AND conversation_id = ?
			 ORDER BY id DESC LIMIT 1`,
			[ownerUserId, manager.agent_id, String(rootId), conversationId],
		);
		return last.results[0] ?? null;
	}

	/** Why an open wait closes now, or null while it holds (§3.3's table). */
	private async due(w: WaitRow): Promise<JointReason | null> {
		if (Date.parse(w.expires_at) <= Date.now()) return "deadline";
		const rootId = Number(w.ref);
		const opener =
			w.message_id === null ? null : await this.acp.message(w.owner_user_id, w.message_id);
		if (opener && (opener.state === "pending" || opener.state === "running")) return null;
		const requests = await this.acp.managerRequestsOf(w.owner_user_id, w.agent ?? "", rootId);
		if (requests.some((m) => !m.notice && (m.state === "pending" || m.state === "running")))
			return null;
		if ((await this.pendingDrafts(w.owner_user_id, w.agent ?? "", rootId)).length) return null;
		return "all";
	}

	/**
	 * R's drafts that may still go: live, and their project still on the list
	 * in mode 3 — one the person took away or lowered can no longer be
	 * confirmed (V5), so it holds nothing.
	 */
	private async pendingDrafts(ownerUserId: string, manager: string, rootId: number) {
		const drafts = (await this.acp.draftsOfRoot(ownerUserId, manager, rootId)).filter(
			(d) => d.state === "live",
		);
		if (!drafts.length) return drafts;
		const modes = new Map(
			(await this.acp.managerProjects(ownerUserId)).map((p) => [p.projectId, p.mode]),
		);
		return drafts.filter((d) => modes.get(d.projectId) === 3);
	}

	/**
	 * Step 1: closes `w` only from `open`; `cancelled` (no wake-up) when nothing
	 * of R went out but what the person cancelled. Null = another closed it.
	 */
	private async close(w: WaitRow, why: JointReason): Promise<WaitRow | null> {
		const rootId = Number(w.ref);
		if (why !== "deadline") {
			const requests = (
				await this.acp.managerRequestsOf(w.owner_user_id, w.agent ?? "", rootId)
			).filter((m) => !m.notice);
			if (requests.every((m) => m.cancelled_at !== null)) {
				const c = await dbQuery<WaitRow>(
					`UPDATE external_waits SET state = 'cancelled', reason = 'nothing-sent', closed_at = ${NOW}
					 WHERE id = ? AND state = 'open' RETURNING *`,
					[w.id],
				);
				if (c.results[0]) {
					publishWait(this.acp, c.results[0]);
					logger.info(`[encargos] #${w.id} cancelled: nothing of #${rootId} went out`);
				}
				return c.results[0] ?? null;
			}
		}
		const r = await dbQuery<WaitRow>(
			`UPDATE external_waits SET state = ?2, outcome = ?3, reason = ?4, outcome_at = ${NOW}, closed_at = ${NOW}
			 WHERE id = ?1 AND state = 'open' RETURNING *`,
			[
				w.id,
				why === "deadline" ? "expired" : "met",
				why === "deadline" ? "timeout" : "success",
				why,
			],
		);
		const closed = r.results[0];
		if (!closed) return null;
		publishWait(this.acp, closed);
		await this.wake(closed);
		return closed;
	}

	/** Steps 2 and 3: the block, once (its key), then `delivered`. */
	private async wake(w: WaitRow): Promise<void> {
		const manager = await this.acp.managerOf(w.owner_user_id);
		if (!manager || manager.agent_id !== w.agent_id || !w.conversation_id) {
			const r = await dbQuery<WaitRow>(
				"UPDATE external_waits SET delivery = 'suppressed', delivery_note = 'no-manager' WHERE id = ? AND delivery IS NULL RETURNING *",
				[w.id],
			);
			if (r.results[0]) publishWait(this.acp, r.results[0]);
			return;
		}
		const rootId = Number(w.ref);
		// One statement: each request's state and whether its reply or notice is
		// already written are read together (J12). While the wait is open no reply
		// is written (the reply trigger), so one that exists came either before it
		// opened — the Manager read it then — or after the close. Both stamps are
		// strftime('%Y-%m-%dT%H:%M:%fZ'): they compare as text.
		const rows = await dbQuery<BlockRow>(
			`SELECT m.id, m.to_id, m.project_id, p.name AS project_name, m.state, m.note, m.cancelled_at, m.result_text,
				EXISTS (SELECT 1 FROM manager_projects mp WHERE mp.owner_user_id = m.owner_user_id AND mp.project_id = m.project_id) AS listed,
				EXISTS (SELECT 1 FROM agent_messages x INDEXED BY idx_agent_messages_reply
					WHERE x.owner_user_id = m.owner_user_id AND x.reply_to = m.id AND x.kind = 'reply') AS answered_apart,
				EXISTS (SELECT 1 FROM agent_messages x INDEXED BY idx_agent_messages_reply
					WHERE x.owner_user_id = m.owner_user_id AND x.reply_to = m.id AND x.kind = 'reply'
					AND x.created_at <= ?4) AS answered_before
			 FROM agent_messages m INDEXED BY idx_agent_messages_root
			 LEFT JOIN projects p ON p.project_id = m.project_id AND p.owner_user_id = m.owner_user_id
			 WHERE m.owner_user_id = ?1 AND m.root_id = ?2 AND m.from_id = ?3 AND m.kind = 'request'
				AND m.reply_conversation_id IS NOT NULL AND m.notice = 0
			 ORDER BY m.id`,
			[w.owner_user_id, rootId, manager.name, w.created_at],
		);
		const drafts = await this.pendingDrafts(w.owner_user_id, manager.name, rootId);
		const why = (w.reason as JointReason) in REASON_TEXT ? (w.reason as JointReason) : "all";
		const body = blockText(rootId, why, rows.results, drafts);
		const message = await this.acp.writeEncargosWake({
			ownerUserId: w.owner_user_id,
			manager: manager.name,
			spaceId: manager.project_id as string,
			conversationId: w.conversation_id,
			rootId,
			waitId: w.id,
			body,
			waitJson: JSON.stringify({
				kind: "encargos",
				waitId: w.id,
				rootId,
				reason: why,
				requests: rows.results.length,
				drafts: drafts.length,
			}),
		});
		const r = await dbQuery<WaitRow>(
			`UPDATE external_waits SET delivery = 'delivered', delivered_message_id = ?2
			 WHERE id = ?1 AND delivery IS NULL RETURNING *`,
			[w.id, message.id],
		);
		if (r.results[0]) {
			publishWait(this.acp, r.results[0]);
			logger.info(`[encargos] #${w.id} (${why}) woke @${manager.name} as message #${message.id}`);
		}
	}
}

/** A joint wait as T's cards read it (8C.1 §3.2): the line «2 de 3 respondieron · espera hasta…». */
export function encargoWaitView(w: WaitRow) {
	return {
		id: w.id,
		rootId: Number(w.ref),
		state: w.state,
		/** `all`, `deadline`, `owner`; `nothing-sent` when cancelled. */
		reason: w.reason,
		expiresAt: w.expires_at,
		closedAt: w.closed_at,
		/** The Manager was woken (the message of its block). */
		deliveredMessageId: w.delivered_message_id,
	};
}

const cut = (s: string, max: number) =>
	[...s].length > max ? `${[...s].slice(0, Math.max(0, max - 1)).join("")}…` : s;

/** The Manager's one message (8C.1 §3.4). */
export function blockText(
	rootId: number,
	why: JointReason,
	rows: BlockRow[],
	drafts: DraftView[],
): string {
	const finished = rows.filter((m) => !["pending", "running"].includes(m.state)).length;
	const head = `Espera conjunta de tu pedido #${rootId}: ${REASON_TEXT[why]} (${finished} de ${rows.length + drafts.length}).`;
	// What is shown with its text: answered while the wait held it, still listed.
	const full = rows.filter((m) => m.listed && m.state === "done" && !m.answered_apart);
	const line = (m: BlockRow, text: string) =>
		`— ${m.project_name ?? "un proyecto"} · @${m.to_id} · #${m.id} · ${text}`;
	const fixed: string[] = [];
	const parts: Array<{ at: number; m: BlockRow }> = [];
	for (const m of rows) {
		if (!m.listed) fixed.push(line(m, "salió de tu lista: no se muestra su resultado."));
		else if (m.answered_before)
			fixed.push(line(m, "respondió antes de la espera: ya te llegó aparte."));
		else if (m.answered_apart) fixed.push(line(m, "terminó después del cierre: te llega aparte."));
		else if (m.state === "done") parts.push({ at: fixed.push("") - 1, m });
		else if (m.cancelled_at) fixed.push(line(m, "cancelado."));
		else if (m.state === "failed") fixed.push(line(m, `falló${m.note ? ` (${m.note})` : ""}.`));
		else if (m.state === "uncertain")
			fixed.push(line(m, "incierto: se interrumpió y pudo haber hecho parte del trabajo."));
		else
			fixed.push(
				line(
					m,
					`sin respuesta: ${m.state === "pending" ? "en cola" : "sigue trabajando"}. Si termina, te llega aparte.`,
				),
			);
	}
	for (const d of drafts)
		fixed.push(
			`— ${d.projectName} · @${d.to} · borrador #${d.id} · sin confirmar: si la persona lo confirma, te llega aparte.`,
		);
	// Each result cut alike so the whole block fits BLOCK_MAX.
	const overhead = [head, ...fixed].join("\n\n").length + full.length * 120;
	const each = Math.min(
		RESULT_MAX,
		Math.max(200, Math.floor((BLOCK_MAX - overhead) / Math.max(full.length, 1))),
	);
	for (const { at, m } of parts) {
		const text = m.result_text ?? "(sin texto)";
		const shown = cut(text, each);
		fixed[at] =
			`${line(m, "respondió:")}\n${shown}${shown === text ? "" : `\n(recortado; entero con st get ${m.id})`}`;
	}
	return [head, ...fixed].join("\n\n");
}
