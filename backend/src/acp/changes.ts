/**
 * acp/changes.ts — «qué cambió» for the Manager (8B): `GET /changes`, the one
 * aggregated read behind `st changes` and `st overview` (SPEC §4.2, SP §2.1–2.2,
 * ajustes §5, §9.5, §11.3). Read only, except the Manager's own marker row.
 *
 * How it reads:
 *
 * - **One upper bound, taken first**: the database's clock and the MAX(id) of
 *   each append-only history. Every section reads `> from AND <= bound`. The
 *   one connection serialises everything (db.ts), so a row under the bound is
 *   committed; what lands while this runs comes out in the next read, never in
 *   two nor in none.
 * - **By the indexed doors** (SP §1): the board's events by rowid range (a
 *   marker) or by the owner's history (a period, AJ §11.1: no index by time on
 *   purpose until it is measured slow); the GitHub record by project and id;
 *   topics moved since, then their messages; knowledge and shared files by
 *   their project indexes.
 * - **Labelled by where the row came from**, never interpreted: `hecho` (the
 *   backend observed it), `persona` (the owner did it), `declarado` (an agent
 *   says so), `viejo` (state shown as context, with no event in the window).
 *   `[inferencia]` and the rest are the Manager's to write (SP §2.2).
 * - **At most 100 lines per section**, the newest; what is cut is declared with
 *   its total, its breakdown by kind and the exact period to ask for it
 *   (AJ §11.3). The GitHub record is one line per wait, with its event count.
 *
 * The marker (ajustes §5) lives in the project's `manager_projects` row, never
 * in a file: `since=last` leaves the new bound in `pending_cursor` with the id
 * and attempt of the Manager's running message, and v60's trigger turns it
 * into `cursor` in the statement that marks that message `done` (M2, M3). A
 * read with no running message writes nothing. A period or the overview never
 * reads nor writes it (M5). The person's read marks are never touched (M1).
 */

import { dbQuery } from "../db.js";
import type { AcpAgents, AgentRow } from "./agents.js";
import { UNREAD_SQL } from "./conversations.js";
import { externalText } from "./externalText.js";
import { redactorFor } from "./projectSecrets.js";
import { AcpRefusal } from "./refusal.js";

export class ChangesError extends AcpRefusal {}

/** Lines per section (AJ §11.3): a median day of the busiest project fits whole. */
const SECTION_MAX = 100;
/** Without a usable marker (M6, M7): the last 24 h. */
const NO_MARKER_MS = 24 * 3600_000;
/** «Sin movimiento» (8D): open work and no event in the project for this long. */
const STILL_MS = 24 * 3600_000;
/** How much of a message's text a line carries: what it is about, not the text. */
const EXCERPT = 240;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

type Label = "hecho" | "persona" | "declarado" | "viejo";
type RefKind = "task" | "message" | "pr" | "knowledge" | "shared" | "wait";
type Section = "tasks" | "waits" | "topics" | "knowledge" | "shared" | "stale";

interface ChangeLine {
	section: Section;
	label: Label;
	at: string;
	by?: string;
	text: string;
	ref: { kind: RefKind; id: string };
	/** `viejo`: when its last event was. */
	since?: string;
	/** A GitHub wait's line: how many events it had in the window. */
	events?: number;
	/** Breakdown key for a cut section (not sent). */
	kind: string;
}

/** The marker: the ids of the append-only histories and the time of the rest. */
interface Cursor {
	te: number;
	we: number;
	sf: number;
	t: string;
}
const cursorText = (c: Cursor) => `te=${c.te};we=${c.we};sf=${c.sf};t=${c.t}`;
function parseCursor(s: string | null): Cursor | null {
	if (!s) return null;
	const m = /^te=(\d{1,15});we=(\d{1,15});sf=(\d{1,15});t=([^;]+)$/.exec(s);
	if (!m || !ISO_RE.test(m[4])) return null;
	return { te: Number(m[1]), we: Number(m[2]), sf: Number(m[3]), t: m[4] };
}

/**
 * Where a window starts: past an id per history (a marker), or at a time (a
 * period, or the last 24 h). A marker is exclusive — its bound was in the read
 * it confirmed —; a period includes its first instant, so every read compares
 * `>` against `at`, one millisecond before `start` (stored times have ms).
 */
type From = { kind: "ids"; c: Cursor } | { kind: "time"; at: string; start: string };
const timeFrom = (start: string): From => ({
	kind: "time",
	at: new Date(Date.parse(start) - 1).toISOString(),
	start,
});

interface Bound {
	now: string;
	te: number;
	we: number;
	sf: number;
}

const excerpt = (s: string | null | undefined) => {
	const one = String(s ?? "")
		.replace(/\s+/g, " ")
		.trim();
	const chars = Array.from(one);
	return chars.length > EXCERPT ? `${chars.slice(0, EXCERPT - 1).join("")}…` : one;
};
const labelOf = (actor: string | null | undefined): Label =>
	actor === "system" ? "hecho" : actor === "owner" || !actor ? "persona" : "declarado";

export class ManagerChanges {
	constructor(private readonly acp: AcpAgents) {}

	/** GET /changes — `q.project` absent: the overview of every authorised project. */
	async read(manager: AgentRow, key: string, q: Record<string, unknown>) {
		const project = typeof q.project === "string" && q.project ? q.project : null;
		if (project === null) {
			if (q.since !== undefined || q.until !== undefined) throw new ChangesError(400, "bad-since");
			return this.overview(manager);
		}
		const since = q.since === undefined ? "last" : q.since;
		const until = q.until;
		if (typeof since !== "string" || (since !== "last" && !ISO_RE.test(since)))
			throw new ChangesError(400, "bad-since");
		if (
			until !== undefined &&
			(since === "last" || typeof until !== "string" || !ISO_RE.test(until))
		)
			throw new ChangesError(400, "bad-since");
		// Its own space is no project it reads changes of: the same 404.
		const pid = await this.acp.readableProject(manager, project);
		if (pid === null || pid === manager.project_id)
			throw new ChangesError(404, "project-not-found");
		const owner = manager.owner_user_id;
		const bound = await this.bound();
		const p = (
			await dbQuery<{
				name: string;
				cursor: string | null;
				cursor_at: string | null;
				cursor_conversation_id: string | null;
				title: string | null;
			}>(
				`SELECT p.name, mp.cursor, mp.cursor_at, mp.cursor_conversation_id, c.title
				 FROM manager_projects mp CROSS JOIN projects p ON p.project_id = mp.project_id
				 LEFT JOIN conversations c ON c.id = mp.cursor_conversation_id AND c.owner_user_id = mp.owner_user_id
				 WHERE mp.owner_user_id = ? AND mp.project_id = ?`,
				[owner, pid],
			)
		).results[0];
		// Revoked between the check and here: the same 404.
		if (!p) throw new ChangesError(404, "project-not-found");
		const dayAgo = new Date(Date.parse(bound.now) - NO_MARKER_MS).toISOString();
		let from: From;
		let to = bound.now;
		let sinceOut: Record<string, unknown>;
		let marker: "ok" | "none" | "invalid" | null = null;
		if (since === "last") {
			const c = parseCursor(p.cursor);
			// M7: a number past its table's current max (a restored backup reuses
			// ids) or a time past now cannot be trusted — repeat, never skip.
			const valid =
				c !== null && c.te <= bound.te && c.we <= bound.we && c.sf <= bound.sf && c.t <= bound.now;
			if (c && valid) {
				from = { kind: "ids", c };
				marker = "ok";
				sinceOut = {
					kind: "marker",
					at: p.cursor_at ?? c.t,
					conversationId: p.cursor_conversation_id,
					conversationTitle: p.title,
				};
			} else {
				from = timeFrom(dayAgo);
				marker = p.cursor === null ? "none" : "invalid";
				sinceOut = { kind: "none", at: dayAgo };
			}
		} else {
			const at = new Date(since).toISOString();
			to = until === undefined ? bound.now : new Date(until as string).toISOString();
			if (to > bound.now) to = bound.now;
			if (at >= to) throw new ChangesError(400, "bad-since");
			from = timeFrom(at);
			sinceOut = { kind: "period", at };
		}
		const lines = await this.lines(owner, pid, from, to, bound);
		const [pending, unseenTopics] = await Promise.all([
			this.pending(owner, pid),
			this.unseenTopics(owner, pid),
		]);
		if (since === "last") {
			// M2: pending until the message that asked is delivered; M10: the last
			// writer wins. No running message (a process that outlived its turn):
			// nothing is written, so nothing can be confirmed by mistake.
			const running = await this.acp.runningIn(manager, key);
			if (running)
				await dbQuery(
					`UPDATE manager_projects SET pending_cursor = ?, pending_message_id = ?, pending_attempt = ?
					 WHERE owner_user_id = ? AND project_id = ?`,
					// The time bound one millisecond back (#1268): the topic and knowledge
					// sections read `> t`, so a row stamped in the bound's own millisecond but
					// written after its section's query would be in neither read. Repeated, never lost.
					[
						cursorText({ ...bound, t: new Date(Date.parse(bound.now) - 1).toISOString() }),
						running.id,
						running.attempts,
						owner,
						pid,
					],
				);
		}
		const { shown, truncated } = this.cut(lines, from, to);
		return {
			project: { id: pid, name: p.name },
			since: sinceOut,
			until: to,
			marker,
			lines: shown.map(({ kind: _k, ...l }) => l),
			pending,
			unseenTopics,
			truncated,
		};
	}

	/** The upper bound, once: the database's clock and each history's last id. */
	private async bound(): Promise<Bound> {
		const r = await dbQuery<{
			now: string;
			te: number | null;
			we: number | null;
			sf: number | null;
		}>(
			`SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now,
				(SELECT MAX(id) FROM task_events) AS te,
				(SELECT MAX(id) FROM external_wait_events) AS we,
				(SELECT MAX(id) FROM shared_files) AS sf`,
		);
		const x = r.results[0];
		return { now: x.now, te: Number(x.te ?? 0), we: Number(x.we ?? 0), sf: Number(x.sf ?? 0) };
	}

	/** Every section's lines in the window, redacted; newest first within each. */
	private async lines(
		owner: string,
		pid: string,
		from: From,
		to: string,
		bound: Bound,
	): Promise<ChangeLine[]> {
		const fromAt = from.kind === "ids" ? from.c.t : from.at;
		const [tasks, waits, topics, knowledge, shared, stale] = await Promise.all([
			this.taskLines(owner, pid, from, to, bound),
			this.waitLines(owner, pid, from, to, bound),
			this.topicLines(owner, pid, fromAt, to),
			this.knowledgeLines(owner, pid, fromAt, to),
			this.sharedLines(owner, pid, from, to, bound),
			this.staleLines(owner, pid, fromAt),
		]);
		const redact = await redactorFor(owner);
		return [...tasks, ...waits, ...topics, ...knowledge, ...shared, ...stale].map((l) => ({
			...l,
			text: redact(l.text),
			...(l.by === undefined ? {} : { by: redact(l.by) }),
		}));
	}

	private async taskLines(
		owner: string,
		pid: string,
		from: From,
		to: string,
		bound: Bound,
	): Promise<ChangeLine[]> {
		// A marker reads the rowid range (every owner's rows in it: few); a period
		// reads the owner's history by time (AJ §11.1). Both joined to the task by
		// primary key, where the project is filtered.
		const [range, args] =
			from.kind === "ids"
				? ["e.id > ? AND e.id <= ?", [from.c.te, bound.te]]
				: ["e.created_at > ? AND e.created_at <= ? AND e.id <= ?", [from.at, to, bound.te]];
		const r = await dbQuery<{
			id: number;
			task_id: number;
			actor: string;
			kind: string;
			data: string | null;
			created_at: string;
			title: string;
		}>(
			`SELECT e.id, e.task_id, e.actor, e.kind, e.data, e.created_at, t.title
			 FROM task_events e ${from.kind === "ids" ? "NOT INDEXED" : ""} CROSS JOIN tasks t ON t.id = e.task_id
			 WHERE ${range} AND e.owner_user_id = ? AND t.owner_user_id = e.owner_user_id AND t.project_id = ?
			 ORDER BY e.id DESC`,
			[...args, owner, pid],
		);
		return r.results.map((e) => ({
			section: "tasks",
			kind: e.kind,
			label: labelOf(e.actor),
			at: e.created_at,
			...(labelOf(e.actor) === "declarado" ? { by: e.actor } : {}),
			text: `#${e.task_id} «${e.title}»: ${taskEventText(e.kind, e.data)}`,
			ref: { kind: "task", id: String(e.task_id) },
		}));
	}

	/** One line per wait with events in the window: its current state and how many (AJ §11.3). */
	private async waitLines(
		owner: string,
		pid: string,
		from: From,
		to: string,
		bound: Bound,
	): Promise<ChangeLine[]> {
		const range =
			from.kind === "ids"
				? { sql: "ev.id > ?3 AND ev.id <= ?4", args: [from.c.we, bound.we] }
				: {
						sql: "ev.id <= ?4 AND ev.created_at > ?3 AND ev.created_at <= ?5",
						args: [from.at, bound.we, to],
					};
		const r = await dbQuery<{
			wait_id: number;
			n: number;
			at: string;
			kind: string;
			ref: string;
			state: string;
			outcome: string | null;
			outcome_sha: string | null;
			agent: string | null;
		}>(
			`SELECT ev.wait_id, COUNT(*) AS n, MAX(ev.created_at) AS at, w.kind, w.ref, w.state, w.outcome, w.outcome_sha, w.agent
			 FROM external_wait_events ev CROSS JOIN external_waits w ON w.id = ev.wait_id
			 WHERE ev.owner_user_id = ?1 AND ev.project_id = ?2 AND ${range.sql} AND w.owner_user_id = ?1
			 GROUP BY ev.wait_id ORDER BY at DESC, ev.wait_id DESC`,
			[owner, pid, ...range.args],
		);
		return r.results.map((w) => ({
			section: "waits",
			kind: w.kind,
			label: "hecho",
			at: w.at,
			// From GitHub: one line, bounded (repository invariant, ACP_AGENTS §4h).
			text: externalText(
				`${w.kind} ${w.ref}: ${w.state}${w.outcome ? ` (${w.outcome}${w.outcome_sha ? ` ${w.outcome_sha.slice(0, 7)}` : ""})` : ""}${w.agent ? ` · de @${w.agent}` : ""}`,
			),
			ref: { kind: "wait", id: String(w.wait_id) },
			events: Number(w.n),
		}));
	}

	/**
	 * The topics that moved (`idx_conversations_project`), then their messages
	 * that were written or finished in the window (by the topic indexes). A
	 * message carries what it is about, not its whole text.
	 */
	private async topicLines(
		owner: string,
		pid: string,
		fromAt: string,
		to: string,
	): Promise<ChangeLine[]> {
		const r = await dbQuery<{
			id: number;
			from_id: string;
			to_id: string;
			kind: string;
			body: string;
			state: string;
			result_text: string | null;
			created_at: string;
			finished_at: string | null;
			title: string;
		}>(
			`SELECT m.id, m.from_id, m.to_id, m.kind, m.body, m.state, m.result_text, m.created_at, m.finished_at, c.title
			 FROM conversations c CROSS JOIN agent_messages m ON m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id
			 WHERE c.owner_user_id = ?1 AND c.project_id = ?2 AND c.last_activity_at > ?3
				AND ((m.created_at > ?3 AND m.created_at <= ?4) OR (m.finished_at > ?3 AND m.finished_at <= ?4))
				AND m.from_id != 'system'`,
			[owner, pid, fromAt, to],
		);
		const out: ChangeLine[] = [];
		for (const m of r.results) {
			const where = `en «${m.title}»`;
			const ref = { kind: "message" as const, id: String(m.id) };
			if (m.created_at > fromAt && m.created_at <= to)
				out.push(
					m.from_id === "owner"
						? {
								section: "topics",
								kind: "message",
								label: "persona",
								at: m.created_at,
								text: `la persona a @${m.to_id} ${where}: ${excerpt(m.body)}`,
								ref,
							}
						: {
								section: "topics",
								kind: "message",
								label: "declarado",
								by: m.from_id,
								at: m.created_at,
								text: `@${m.from_id} a @${m.to_id} ${where}: ${excerpt(m.body)}`,
								ref,
							},
				);
			if (m.finished_at !== null && m.finished_at > fromAt && m.finished_at <= to)
				out.push(
					m.state === "done"
						? {
								section: "topics",
								kind: "result",
								label: "declarado",
								by: m.to_id,
								at: m.finished_at,
								text: `@${m.to_id} respondió ${where}: ${excerpt(m.result_text)}`,
								ref,
							}
						: {
								section: "topics",
								kind: m.state,
								label: "hecho",
								at: m.finished_at,
								text: `@${m.to_id}: ejecución ${m.state === "uncertain" ? "interrumpida" : "fallida"} ${where}`,
								ref,
							},
				);
		}
		return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
	}

	private async knowledgeLines(
		owner: string,
		pid: string,
		fromAt: string,
		to: string,
	): Promise<ChangeLine[]> {
		const r = await dbQuery<{
			id: number;
			title: string;
			state: string;
			updated_by: string;
			updated_at: string;
			created_at: string;
		}>(
			`SELECT id, title, state, updated_by, updated_at, created_at FROM knowledge INDEXED BY idx_knowledge_project
			 WHERE owner_user_id = ? AND project_id = ? AND updated_at > ? AND updated_at <= ?
			 ORDER BY updated_at DESC, id DESC`,
			[owner, pid, fromAt, to],
		);
		return r.results.map((k) => ({
			section: "knowledge",
			kind: k.created_at > fromAt ? "created" : "updated",
			label: labelOf(k.updated_by),
			at: k.updated_at,
			...(labelOf(k.updated_by) === "declarado" ? { by: k.updated_by } : {}),
			text: `k${k.id} «${k.title}» (${k.state}${k.created_at > fromAt ? ", nueva" : ""})`,
			ref: { kind: "knowledge", id: `k${k.id}` },
		}));
	}

	/** A new shared file: its name and author, never its content (ajustes §4.1). */
	private async sharedLines(
		owner: string,
		pid: string,
		from: From,
		to: string,
		bound: Bound,
	): Promise<ChangeLine[]> {
		const range =
			from.kind === "ids"
				? { sql: "id > ?3 AND id <= ?4", args: [from.c.sf, bound.sf] }
				: {
						sql: "id <= ?4 AND created_at > ?3 AND created_at <= ?5",
						args: [from.at, bound.sf, to],
					};
		const r = await dbQuery<{
			id: number;
			name: string;
			mime: string;
			author_name: string | null;
			created_at: string;
		}>(
			`SELECT id, name, mime, author_name, created_at FROM shared_files
			 WHERE owner_user_id = ?1 AND project_id = ?2 AND deleted_at IS NULL AND ${range.sql}
			 ORDER BY id DESC`,
			[owner, pid, ...range.args],
		);
		return r.results.map((f) => ({
			section: "shared",
			kind: "shared",
			label: f.author_name ? "declarado" : "persona",
			...(f.author_name ? { by: f.author_name } : {}),
			at: f.created_at,
			text: `compartió «${f.name}» (${f.mime})`,
			ref: { kind: "shared", id: String(f.id) },
		}));
	}

	/**
	 * Context, not change: the open tasks in progress or review whose last
	 * change is before the window — «#43 en doing, sin cambios desde …». By the
	 * open-tasks index.
	 */
	private async staleLines(owner: string, pid: string, fromAt: string): Promise<ChangeLine[]> {
		const r = await dbQuery<{
			id: number;
			title: string;
			status: string;
			assignee: string | null;
			updated_at: string;
		}>(
			`SELECT id, title, status, assignee, updated_at FROM tasks
			 WHERE owner_user_id = ? AND project_id = ? AND status != 'done' AND status IN ('doing', 'review')
				AND updated_at <= ? ORDER BY updated_at DESC, id DESC`,
			[owner, pid, fromAt],
		);
		return r.results.map((t) => ({
			section: "stale",
			kind: t.status,
			label: "viejo",
			at: t.updated_at,
			since: t.updated_at,
			text: `#${t.id} «${t.title}» en ${t.status}${t.assignee ? ` (@${t.assignee})` : ""}`,
			ref: { kind: "task", id: String(t.id) },
		}));
	}

	/**
	 * At most SECTION_MAX lines per section, the newest; the rest declared: how
	 * many, by kind, and the period that holds them (`from` → the oldest line
	 * shown, which `--since <from>..<to>` asks for whole).
	 */
	private cut(lines: ChangeLine[], from: From, to: string) {
		const fromAt = from.kind === "ids" ? from.c.t : from.start;
		const shown: ChangeLine[] = [];
		const truncated: Record<string, unknown> = {};
		const sections = [...new Set(lines.map((l) => l.section))];
		for (const s of sections) {
			const all = lines.filter((l) => l.section === s);
			shown.push(...all.slice(0, SECTION_MAX));
			if (all.length <= SECTION_MAX) continue;
			const rest = all.slice(SECTION_MAX);
			const byKind: Record<string, number> = {};
			for (const l of rest) byKind[l.kind] = (byKind[l.kind] ?? 0) + 1;
			truncated[s] = {
				omitted: rest.length,
				from: fromAt,
				to: all[SECTION_MAX - 1]?.at ?? to,
				byKind,
			};
		}
		return { shown, truncated: Object.keys(truncated).length ? truncated : null };
	}

	/** Pendientes of the project, as of now (not a history): its questions, interrupted runs, held results. */
	private async pending(owner: string, pid: string) {
		const r = await dbQuery<{ questions: number; interrupted: number; held: number }>(
			`SELECT
				(SELECT COUNT(*) FROM agent_questions q WHERE q.owner_user_id = ?1 AND q.state = 'open'
					AND q.agent IN (SELECT a.name FROM acp_agents a WHERE a.owner_user_id = ?1 AND a.project_id = ?2)) AS questions,
				(SELECT COUNT(*) FROM agent_messages m INDEXED BY idx_agent_messages_unreviewed
					WHERE m.owner_user_id = ?1 AND m.state = 'uncertain' AND m.reviewed_at IS NULL AND m.project_id = ?2) AS interrupted,
				(SELECT COUNT(*) FROM external_waits w INDEXED BY idx_external_waits_held
					WHERE w.owner_user_id = ?1 AND w.delivery = 'held' AND w.reviewed_at IS NULL AND w.project_id = ?2) AS held`,
			[owner, pid],
		);
		const x = r.results[0];
		return {
			questions: Number(x?.questions ?? 0),
			interrupted: Number(x?.interrupted ?? 0),
			held: Number(x?.held ?? 0),
		};
	}

	/** Topics of the project with something the PERSON has not seen (read, never written: M1). */
	private async unseenTopics(owner: string, pid: string): Promise<number> {
		const r = await dbQuery<{ n: number }>(
			`SELECT COUNT(*) AS n FROM conversations c
			 WHERE c.owner_user_id = ? AND c.project_id = ? AND c.archived_at IS NULL AND (${UNREAD_SQL}) > 0`,
			[owner, pid],
		);
		return Number(r.results[0]?.n ?? 0);
	}

	/**
	 * The digest's check before any model (8D, spec-8d rule 6 and §4): per
	 * authorised project, how many lines «qué cambió» would give since the
	 * Manager's marker (the last 24 h without one) — the same indexed reads,
	 * the `stale` context left out — and whether it CROSSED the «sin
	 * movimiento» threshold since the previous digest: open work in doing or
	 * review whose project's last event is now older than `STILL_MS`, and was
	 * not yet at the previous digest (once per crossing, every day of the week,
	 * §11.3). Read only: no marker is written.
	 */
	async news(
		ownerUserId: string,
		previousDigestAt: string | null,
	): Promise<
		Array<{ projectId: string; name: string; lines: number; still: boolean; waiting: number }>
	> {
		const projects = await this.acp.managerProjects(ownerUserId);
		if (!projects.length) return [];
		const bound = await this.bound();
		const now = Date.parse(bound.now);
		const dayAgo = new Date(now - NO_MARKER_MS).toISOString();
		const stillUntil = new Date(now - STILL_MS).toISOString();
		const stillFrom = new Date(
			(previousDigestAt ? Date.parse(previousDigestAt) : now - NO_MARKER_MS) - STILL_MS,
		).toISOString();
		return Promise.all(
			projects.map(async (p) => {
				const m = (
					await dbQuery<{ cursor: string | null }>(
						"SELECT cursor FROM manager_projects WHERE owner_user_id = ? AND project_id = ?",
						[ownerUserId, p.projectId],
					)
				).results[0];
				const c = parseCursor(m?.cursor ?? null);
				const valid =
					c !== null &&
					c.te <= bound.te &&
					c.we <= bound.we &&
					c.sf <= bound.sf &&
					c.t <= bound.now;
				const from: From = c && valid ? { kind: "ids", c } : timeFrom(dayAgo);
				const lines = (await this.lines(ownerUserId, p.projectId, from, bound.now, bound)).filter(
					(l) => l.section !== "stale",
				).length;
				const last = await this.lastEventAt(ownerUserId, p.projectId);
				const open = await dbQuery<{ n: number }>(
					`SELECT COUNT(*) AS n FROM tasks WHERE owner_user_id = ? AND project_id = ? AND status != 'done'
						AND status IN ('doing', 'review')`,
					[ownerUserId, p.projectId],
				);
				const still =
					Number(open.results[0]?.n ?? 0) > 0 &&
					last !== null &&
					last > stillFrom &&
					last <= stillUntil;
				// What waits for the person there now (Pendientes): the push's «te espera» (8D·4).
				const pend = await this.pending(ownerUserId, p.projectId);
				const waiting = pend.questions + pend.interrupted + pend.held;
				return { projectId: p.projectId, name: p.name, lines, still, waiting };
			}),
		);
	}

	/** A project's last event: its topics, open and done tasks, GitHub record and knowledge. */
	private async lastEventAt(owner: string, pid: string): Promise<string | null> {
		const r = await dbQuery<{ at: string | null }>(
			`SELECT MAX(
				COALESCE((SELECT MAX(last_activity_at) FROM conversations WHERE owner_user_id = ?1 AND project_id = ?2), ''),
				COALESCE((SELECT MAX(updated_at) FROM tasks WHERE owner_user_id = ?1 AND project_id = ?2 AND status != 'done'), ''),
				COALESCE((SELECT MAX(done_at) FROM tasks WHERE owner_user_id = ?1 AND project_id = ?2 AND status = 'done'), ''),
				COALESCE((SELECT created_at FROM external_wait_events WHERE owner_user_id = ?1 AND project_id = ?2 ORDER BY id DESC LIMIT 1), ''),
				COALESCE((SELECT MAX(updated_at) FROM knowledge WHERE owner_user_id = ?1 AND project_id = ?2), '')) AS at`,
			[owner, pid],
		);
		return r.results[0]?.at || null;
	}

	/**
	 * The project's open tasks that are blocked, as of now (not a history): by
	 * name, with their reason, because the reason is what says whether it waits
	 * for the person (#1432). With no event since its last read, the Manager
	 * answered «¿Qué me espera?» from these counts alone and said «nada te
	 * espera» while a task waited for a decision — the board was one more read
	 * it did not always open. At most SECTION_MAX, the oldest ids first, and the
	 * total. By the open-tasks index.
	 */
	private async blocked(owner: string, pid: string) {
		const r = await dbQuery<{
			id: number;
			title: string;
			assignee: string | null;
			blocked_reason: string;
			total: number;
		}>(
			`SELECT id, title, assignee, blocked_reason, COUNT(*) OVER () AS total
			 FROM tasks INDEXED BY idx_tasks_open
			 WHERE owner_user_id = ? AND project_id = ? AND status != 'done' AND blocked_reason IS NOT NULL
			 ORDER BY id LIMIT ?`,
			[owner, pid, SECTION_MAX],
		);
		const redact = await redactorFor(owner);
		return {
			total: Number(r.results[0]?.total ?? 0),
			tasks: r.results.map((t) => ({
				id: t.id,
				title: redact(t.title),
				assignee: t.assignee,
				reason: redact(excerpt(t.blocked_reason)),
			})),
		};
	}

	/** `st overview`: per authorised project, its counts, its blocked tasks and its last event; no lines, no marker. */
	private async overview(manager: AgentRow) {
		const owner = manager.owner_user_id;
		const projects = await this.acp.managerProjects(owner);
		return {
			projects: await Promise.all(
				projects.map(async (p) => {
					// Each by its project index: open tasks by `idx_tasks_open`, done ones by
					// `idx_tasks_done` (a done task's last change is its close).
					const [pending, unseenTopics, blocked, lastEventAt, lead] = await Promise.all([
						this.pending(owner, p.projectId),
						this.unseenTopics(owner, p.projectId),
						this.blocked(owner, p.projectId),
						this.lastEventAt(owner, p.projectId),
						this.acp.projectLead(owner, p.projectId),
					]);
					// 8C: whether it may be asked for work, and its lead — so the Manager
					// does not try in vain (§4.10) and can ask «the project» (§4.11).
					return {
						id: p.projectId,
						name: p.name,
						canSend: p.canSend,
						// 8C.1: 0 «Solo lee», 2 consulta y propuesta, 3 también ejecución (con confirmación).
						mode: p.mode,
						lead,
						pending,
						unseenTopics,
						blocked,
						lastEventAt,
					};
				}),
			),
		};
	}
}

/**
 * A board event in a few words: its kind and what each field became. A field
 * that gains or loses its value says the resulting state in words — «bloqueada:
 * ‹motivo›», «desbloqueada», «responsable pasa a @x», «sin revisor» — never
 * «— → x»: the Manager read «blockedReason — → …» as a block being lifted
 * (#1380). Only a change between two real values keeps its arrow.
 */
const FIELD_WORDS: Record<string, { label: string; ref?: (v: string) => string }> = {
	assignee: { label: "responsable", ref: (v) => `@${v}` },
	reviewer: { label: "revisor", ref: (v) => `@${v}` },
	priority: { label: "prioridad" },
	parentId: { label: "padre", ref: (v) => `#${v}` },
	resolution: { label: "resolución" },
};
function fieldText(f: string, o: unknown, n: unknown): string | null {
	const has = (x: unknown) => x !== null && x !== undefined && x !== "";
	const s = (x: unknown) => excerpt(String(x));
	if (f === "blockedReason") return has(n) ? `bloqueada: ${s(n)}` : has(o) ? "desbloqueada" : null;
	const w = FIELD_WORDS[f];
	if (!w) return has(o) && has(n) ? `${f} ${s(o)} → ${s(n)}` : null;
	const v = (x: unknown) => (w.ref ? w.ref(s(x)) : s(x));
	if (has(o) && has(n)) return `${w.label} ${v(o)} → ${v(n)}`;
	if (has(n)) return `${w.label} pasa a ${v(n)}`;
	if (has(o)) return `sin ${w.label}`;
	return null;
}
function taskEventText(kind: string, data: string | null): string {
	let d: Record<string, unknown> = {};
	try {
		d = data ? (JSON.parse(data) as Record<string, unknown>) : {};
	} catch {}
	if (kind === "created") return "creada";
	if (kind === "note") return `nota: ${excerpt(typeof d.note === "string" ? d.note : "")}`;
	const fields = [
		"status",
		"assignee",
		"reviewer",
		"blockedReason",
		"resolution",
		"priority",
		"type",
		"parentId",
	];
	const changed = fields.flatMap((f) => {
		const v = d[f];
		if (!Array.isArray(v)) return [];
		const [o, n] = v as unknown[];
		const t = fieldText(f, o, n);
		return t === null ? [] : [t];
	});
	return changed.length ? `${kind} · ${changed.join(" · ")}` : kind;
}
