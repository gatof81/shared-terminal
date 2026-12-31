// acpModel.ts — pure helpers of a project's topics and its Archive:
// mentions, a topic's timeline, per-recipient states, activity rows, agent
// status words. No DOM, no network: unit-tested in acpModel.test.ts.

import type { AcpActivity, AcpAgentInfo, AcpConversation, AcpMessage, AcpWait } from "./api.js";
import { deliveredContinuation, readyText } from "./continuationModel.js";
import { clockTime } from "./format.js";
import { isManagerAgent, managerHue, managerLabel, nameInitial } from "./personalSpace.js";
import { agentWaitShort, agentWaitText } from "./waitModel.js";

/** The models offered for an ACP agent; the first is the default. */
export const ACP_MODELS: ReadonlyArray<{ id: string; label: string }> = [
	{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
	{ id: "claude-opus-5-5", label: "Claude Opus 5.5" },
	{ id: "claude-fable-5-2", label: "Claude Fable 5.2" },
];

/** A model id as people read it (an id the list does not know is shown as is). */
export function modelLabel(id: string | null | undefined): string {
	if (!id) return "modelo por defecto";
	return ACP_MODELS.find((m) => m.id === id)?.label ?? id;
}

/**
 * Where an agent's model change stands. `pending`: the runner has not applied
 * the stored model yet (it switches while idle, before its next message).
 */
export function modelState(a: {
	model: string | null;
	modelApplied?: { requested: string; current: string | null; error: string | null } | null;
}): "applied" | "pending" | "failed" | "unknown" {
	const ap = a.modelApplied;
	if (!a.model) return "unknown";
	// Nothing reported since the runner started (or since the change): it
	// reports right after its next idle claim.
	if (!ap) return "pending";
	if (ap.requested !== a.model) return "pending";
	return ap.error ? "failed" : "applied";
}

/**
 * Where an agent's effort stands. `unknown`: nothing chosen and nothing
 * reported (the report lives in the backend's memory, so a backend restart
 * loses it while the runner, which already reported, says nothing more) —
 * not flagged, like a model never chosen. A report made for another model
 * than the stored one is stale: pending until the runner re-reports.
 */
export function effortState(a: {
	model?: string | null;
	effort?: string | null;
	effortApplied?: { model?: string | null; requested: string; error: string | null } | null;
}): "applied" | "pending" | "failed" | "unknown" {
	const ap = a.effortApplied;
	if (!ap) return a.effort ? "pending" : "unknown";
	if (ap.requested !== (a.effort ?? "default")) return "pending";
	if (a.model && ap.model !== a.model) return "pending";
	return ap.error ? "failed" : "applied";
}

/** An effort level as people read it: `default` → "Default", `extra_high` → "Extra High". */
export function effortLabel(level: string | null | undefined): string {
	if (!level || level === "default") return "Por defecto";
	return level
		.split(/[_-]+/)
		.filter(Boolean)
		.map((w) => w[0]!.toUpperCase() + w.slice(1))
		.join(" ");
}

/**
 * The agents named at the START of a topic's text (`@a @b, haced X`), added
 * to its chips; a mention inside the text is part of the instruction
 * ("@arq consultá a @dev: …" adds @arq only). Every leading mention must be
 * an agent of the project: one that is not (a typo, an agent of another
 * project) refuses the whole post — never a partial send, and never a
 * fallback to a name found later in the text ("@devv revisá con @qa" must
 * not reach @qa). No leading mention: nobody.
 */
export function recipientsOf(
	text: string,
	names: readonly string[],
): { to: string[]; unknown: string[]; error: string | null } {
	const lead = /^\s*((?:@[A-Za-z0-9_-]+[\s,;:.!?]*)+)/.exec(text);
	if (!lead) return { to: [], unknown: [], error: null };
	const known = new Set(names);
	const valid = names.map((n) => `@${n}`).join(", ");
	const to = [...new Set([...lead[1]!.matchAll(/@([A-Za-z0-9_-]+)/g)].map((m) => m[1]!))];
	const unknown = to.filter((n) => !known.has(n));
	if (unknown.length === 0) return { to, unknown, error: null };
	return {
		to: [],
		unknown,
		error: `${unknown.map((n) => `@${n}`).join(", ")} no ${unknown.length === 1 ? "es un agente" : "son agentes"} de este proyecto${names.length ? ` (agentes: ${valid})` : ""}. No se envió nada.`,
	};
}

/** Insert or replace by id, keeping id order. */
export function upsert(list: AcpMessage[], m: AcpMessage): AcpMessage[] {
	const i = list.findIndex((x) => x.id === m.id);
	if (i >= 0) {
		const next = list.slice();
		next[i] = m;
		return next;
	}
	if (list.length === 0 || list[list.length - 1]!.id < m.id) return [...list, m];
	return [...list, m].sort((a, b) => a.id - b.id);
}

export type ThreadItem =
	| { kind: "single"; message: AcpMessage }
	/** One post of the person to several agents (same client id): one bubble, one row per recipient. */
	| { kind: "post"; body: string; messages: AcpMessage[] };

export function groupThread(messages: readonly AcpMessage[]): ThreadItem[] {
	const out: ThreadItem[] = [];
	const posts = new Map<string, Extract<ThreadItem, { kind: "post" }>>();
	for (const m of messages) {
		if (m.from_id === "owner" && m.client_id) {
			// By text too: an edit reaches only who had not started, so one send
			// can be two messages (in any order: old, new, old is still two).
			const key = JSON.stringify([m.client_id, m.body]);
			const p = posts.get(key);
			if (p) {
				p.messages.push(m);
				continue;
			}
			const item = { kind: "post" as const, body: m.body, messages: [m] };
			posts.set(key, item);
			out.push(item);
			continue;
		}
		out.push({ kind: "single", message: m });
	}
	// A post that reached one agent reads like any message.
	return out.map((it) =>
		it.kind === "post" && it.messages.length === 1
			? { kind: "single", message: it.messages[0]! }
			: it,
	);
}

export interface ActivityRow {
	key: string;
	label: string;
	state: string;
	detail: string;
}

/** One row per tool call / background task with its latest state (events are deltas). */
export function activityRows(events: readonly AcpActivity[], max = 12): ActivityRow[] {
	const rows = new Map<string, ActivityRow>();
	for (const a of events) {
		if (a.kind !== "tool" && a.kind !== "task") continue;
		const key = `${a.kind}:${String(a.kind === "task" ? a.taskId : a.toolCallId)}`;
		const row = rows.get(key) ?? { key, label: "", state: "", detail: "" };
		if (a.kind === "task")
			row.label ||= `segundo plano · ${String(a.name ?? a.taskType ?? a.taskId)}`;
		else if (a.title) row.label = String(a.title);
		if (a.kind === "tool" && typeof a.detail === "string") row.detail = a.detail;
		const st = a.kind === "task" ? a.state : a.status;
		if (st) row.state = String(st);
		rows.set(key, row);
	}
	return [...rows.values()].slice(-max);
}

export interface AgentStatus {
	label: string;
	tone: "ok" | "busy" | "warn" | "off";
}

/** A runner polls for work every ~2 s while idle and reports activity while busy. */
const RUNNER_FRESH_MS = 20_000;

/** The fields agentStatus reads (a full /api/acp/agents row, or the registry's entry). */
export type AgentStatusInput = Pick<AcpAgentInfo, "runnerSeenAt"> & Partial<AcpAgentInfo>;

export function agentStatus(a: AgentStatusInput, now: number, authRequired = false): AgentStatus {
	if (authRequired || a.authRequired) return { label: "esperando login", tone: "warn" };
	if (a.waitingInput) return { label: "esperando tu respuesta", tone: "warn" };
	const seen = a.runnerSeenAt ? now - Date.parse(a.runnerSeenAt) : Number.POSITIVE_INFINITY;
	const queued = a.pending ? ` · ${a.pending} en cola` : "";
	if (a.running?.length) {
		const ids = a.running.map((id) => `#${id}`);
		const list =
			ids.length > 1 ? `${ids.slice(0, -1).join(", ")} y ${ids[ids.length - 1]}` : ids[0];
		return { label: `trabajando en ${list}${queued}`, tone: "busy" };
	}
	if (seen > RUNNER_FRESH_MS)
		return {
			label: a.runnerSeenAt ? `runner sin señal${queued}` : `runner sin conectar${queued}`,
			tone: "off",
		};
	if (a.pending) return { label: `${a.pending} en cola`, tone: "ok" };
	// §4.2: a suffix of the word, never a new one — counted with continuity off too.
	const ready = readyText(a.readyTasks);
	return { label: ready ? `disponible · ${ready}` : "disponible", tone: "ok" };
}

/**
 * The sidebar's short form of agentStatus: one word next to a coloured mark,
 * the full label for the tooltip and the accessible name, and whether it
 * asks something of the person (a question, a login) — those two stand out,
 * up to the project's heading.
 */
export interface SidebarAgentStatus extends AgentStatus {
	word: string;
	asks: boolean;
}

/**
 * How long a started session's runner may take to show up before "iniciando"
 * turns into "sin señal". The runner is launched only after the session's
 * creation bootstrap (clone, dotfiles, postCreate: typically a minute or two)
 * and then starts the adapter; three minutes covers that without hiding a
 * runner that really failed to come up for long.
 */
export const RUNNER_START_GRACE_MS = 180_000;

/**
 * `startedAt`: when (client clock) the session was seen to (re)start, if this
 * page saw it — its creation, or a status turning `running`. A runner that has
 * not reported SINCE that start is starting, not lost, for the grace period:
 * never reported (runnerSeenAt null), or last seen before the start — the
 * backend keeps the previous run's `runnerSeenAt` across a restart. A restart
 * this page did not see has no start, so it gets no grace ("sin señal" until
 * the runner reports).
 */
export function sidebarAgentStatus(
	a: AgentStatusInput,
	now: number,
	startedAt?: number,
): SidebarAgentStatus {
	const st = agentStatus(a, now);
	const seen = a.runnerSeenAt ? Date.parse(a.runnerSeenAt) : Number.NaN;
	if (
		st.tone === "off" &&
		startedAt !== undefined &&
		now - startedAt < RUNNER_START_GRACE_MS &&
		(Number.isNaN(seen) || seen < startedAt)
	)
		return {
			label: "iniciando (el runner todavía no se conectó)",
			tone: "off",
			word: "iniciando",
			asks: false,
		};
	const word =
		st.label === "esperando login"
			? "login"
			: st.label === "esperando tu respuesta"
				? "te espera"
				: st.tone === "busy"
					? "trabajando"
					: st.tone === "off"
						? "sin señal"
						: // The rail is narrow: «2 tareas listas» is the short form (§4.2).
							(readyText(st.label.startsWith("disponible") ? a.readyTasks : 0) ?? "disponible");
	return { ...st, word, asks: st.tone === "warn" };
}

/** Login state of an agent from its activity: the last `auth` or answered turn wins. */
export function authFromActivity(events: readonly AcpActivity[], initial: boolean): boolean {
	let v = initial;
	for (const e of events) {
		if (e.kind === "auth") v = e.state === "required";
		if (e.kind === "turn" && e.phase === "answered") v = false;
	}
	return v;
}

// ── Questions (ACP form elicitation) ─────────────────────────────────────

export interface QuestionField {
	key: string;
	label: string;
	kind: "single" | "multi" | "text" | "boolean" | "number";
	options: Array<{ value: string; label: string; description?: string }>;
	/** `<key>_custom` companion of a choice: the free-text "other" answer. */
	custom?: string;
}

export interface QuestionForm {
	message: string;
	fields: QuestionField[];
}

type Schema = { type?: string; title?: string; description?: string; [k: string]: unknown };
type EnumOpt = { const?: unknown; title?: string; description?: string };

/**
 * The form of an elicitation request, as far as Shared Terminal renders it:
 * single choice (`oneOf` / `enum`), multiple choice (array of `anyOf`/`enum`),
 * text, boolean, number. Claude's AskUserQuestion pairs each choice
 * `question_<n>` with a free-text `question_<n>_custom` ("Other"): that pair
 * becomes one field. Anything unreadable degrades to a text field.
 */
export function questionForm(requestJson: string): QuestionForm {
	let req: { message?: unknown; requestedSchema?: { properties?: Record<string, Schema> } } = {};
	try {
		req = JSON.parse(requestJson) as typeof req;
	} catch {
		/* empty form */
	}
	const props = req.requestedSchema?.properties ?? {};
	const fields: QuestionField[] = [];
	const keys = Object.keys(props);
	for (const key of keys) {
		const p = props[key] ?? {};
		if (key.endsWith("_custom") && keys.includes(key.slice(0, -7))) continue;
		const label = String(p.description ?? p.title ?? "");
		const opts = (list: unknown): QuestionField["options"] =>
			Array.isArray(list)
				? list.map((o: EnumOpt | string) =>
						typeof o === "string"
							? { value: o, label: o }
							: {
									value: String(o.const ?? o.title ?? ""),
									label: String(o.title ?? o.const ?? ""),
									...(o.description ? { description: String(o.description) } : {}),
								},
					)
				: [];
		const items = (p.items ?? {}) as Schema;
		let field: QuestionField;
		if (p.type === "array")
			field = {
				key,
				label,
				kind: "multi",
				options: opts(items.anyOf ?? items.oneOf ?? items.enum),
			};
		else if (Array.isArray(p.oneOf) || Array.isArray(p.enum))
			field = { key, label, kind: "single", options: opts(p.oneOf ?? p.enum) };
		else if (p.type === "boolean") field = { key, label, kind: "boolean", options: [] };
		else if (p.type === "number" || p.type === "integer")
			field = { key, label, kind: "number", options: [] };
		else field = { key, label, kind: "text", options: [] };
		if (keys.includes(`${key}_custom`)) field.custom = `${key}_custom`;
		fields.push(field);
	}
	return { message: String(req.message ?? ""), fields };
}

/** The answer in words, for the thread and for "send as a message". */
export function answerText(form: QuestionForm, answerJson: string | null): string {
	if (!answerJson) return "";
	let a: { action?: string; content?: Record<string, unknown> } = {};
	try {
		a = JSON.parse(answerJson) as typeof a;
	} catch {
		return "";
	}
	if (a.action !== "accept") return a.action === "decline" ? "(omitida)" : "(cancelada)";
	const c = a.content ?? {};
	const parts: string[] = [];
	for (const f of form.fields) {
		const v = c[f.key];
		const custom = f.custom ? String(c[f.custom] ?? "").trim() : "";
		const shown = [
			Array.isArray(v) ? v.join(", ") : v === undefined || v === "" ? "" : String(v),
			custom,
		]
			.filter(Boolean)
			.join(" — ");
		if (shown) parts.push(f.label && form.fields.length > 1 ? `${f.label}: ${shown}` : shown);
	}
	return parts.join("\n") || "(sin respuesta)";
}

/**
 * A stable hue per agent name, so each agent keeps its colour wherever it
 * shows (its topics, the rail, the sidebar): `--acp-hue`.
 */
export function agentHue(name: string): number {
	// The Manager's is the one the person chose (8B.1-a), wherever it shows.
	if (isManagerAgent(name)) return managerHue();
	let h = 0;
	for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
	return h;
}

/** An agent's avatar letter: its name's first; the Manager's, of the name the person gave it. */
export function agentInitial(name: string): string {
	return isManagerAgent(name) ? nameInitial(managerLabel()) : name.slice(0, 1).toUpperCase();
}

/**
 * Where message `id` stands for a thread showing `shownIds` (its loaded
 * page or pages): on screen; on an earlier page not loaded yet (older than
 * the oldest shown, with earlier pages left — ids grow with time); or not
 * in this chat at all (another scope, or gone).
 */
export function messagePlace(
	id: number,
	shownIds: readonly number[],
	hasEarlier: boolean,
): "shown" | "earlier" | "elsewhere" {
	if (shownIds.includes(id)) return "shown";
	const oldest = shownIds.length > 0 ? Math.min(...shownIds) : null;
	if (hasEarlier && oldest !== null && id < oldest) return "earlier";
	return "elsewhere";
}

// ── Project rail (3B F1) ────────────────────────────────────────────────────

/**
 * An agent's state in the seven words fixed for 3B (PROPUESTA §4, #757):
 * «disponible» · «trabajando aquí» · «ocupado en «X»» · «N en cola» ·
 * «esperando a @x» · «espera tu decisión» · «ejecución interrumpida»
 * (busy and a queue combine: «ocupado en «X» · N en cola»). Never slots.
 *
 * What the person must act on comes first (a question, an interruption not
 * reviewed); then what the agent is doing; then what it waits for.
 * `here`: the topic on screen («trabajando aquí»); `titleOf`: a topic's
 * title in this project (another project's, or the Archive's, is unknown:
 * plain «ocupado»).
 */
export interface TeamState {
	label: string;
	tone: "ok" | "busy" | "warn" | "err" | "idle";
	/** The rail's words when they differ from `label` (#757 b: a held slot reads «ocupado»). */
	short?: string;
}

export function teamState(
	a: Pick<
		AcpAgentInfo,
		| "runningIn"
		| "running"
		| "queue"
		| "pending"
		| "waitingFor"
		| "questions"
		| "waitingInput"
		| "heldBy"
		| "externalWaits"
		| "readyTasks"
		| "claimPause"
	>,
	ctx: {
		here: string | null;
		titleOf: (id: string) => string | null;
		interrupted: boolean;
		/** The agent's session is known not to be running. */
		stopped?: boolean;
		/** Its session is terminated: nothing runs until it is restored (#1638). */
		terminated?: boolean;
	},
): TeamState {
	if (a.questions?.length || a.waitingInput) return { label: "espera tu decisión", tone: "warn" };
	if (ctx.interrupted) return { label: "ejecución interrumpida", tone: "err" };
	if (ctx.terminated) return { label: "sesión terminada", tone: "idle" };
	const queued = a.queue?.length ?? 0;
	const inQueue = queued ? ` · ${queued} en cola` : "";
	const running: Place[] = a.runningIn ?? [];
	// A slot held by a process it left running (#757 b): busy in that topic
	// even with no message running — «ocupado en «X» · proceso en curso».
	const held = a.heldBy ?? [];
	const process = held.length ? " · proceso en curso" : "";
	if (running.length || held.length) {
		const isHere = (r: Place) => ctx.here !== null && r.conversationId === ctx.here;
		const more = (said: Place) => {
			const places = new Set(running.filter((r) => !isHere(r)).map(placeKey));
			places.delete(placeKey(said));
			return places.size;
		};
		const at = running.find(isHere);
		if (at) {
			const n = more(at);
			return { label: `trabajando aquí${n ? ` y en ${n} más` : ""}${inQueue}`, tone: "busy" };
		}
		const titled = [...running, ...held].find(
			(r) => r.conversationId && ctx.titleOf(r.conversationId) !== null,
		);
		const title = titled ? ctx.titleOf(titled.conversationId as string) : null;
		const n = titled ? more(titled) : 0;
		return {
			label: `${title !== null ? `ocupado en «${title}»${n ? ` y ${n} más` : ""}` : "ocupado"}${process}${inQueue}`,
			tone: "busy",
			...(process ? { short: `ocupado${inQueue}` } : {}),
		};
	}
	// A deploy's pause wins over what it waits for (@qa, #526 §6.3): nothing of
	// its queue starts until it ends, whatever else it waits for.
	if (queued && a.queue?.[0]?.wait?.reason === "claims-paused") {
		// The rail cuts the long form at 360 px and 125 %, and the hour is what
		// matters (@designer, #1224): the short one keeps it.
		const until = pauseUntil(a);
		return {
			label: `${queued} en cola · pausa por deploy${until}`,
			tone: "busy",
			...(until ? { short: `${queued} en cola · pausa${until}` } : {}),
		};
	}
	const waiting = a.waitingFor?.[0];
	if (waiting) return { label: `esperando a @${waiting.agent}`, tone: "idle" };
	// What it waits for on GitHub (5B), the one of the topic on screen first;
	// said whatever the project's mode: the agent does wait.
	const ext = a.externalWaits ?? [];
	const gh = ext.find((w) => ctx.here !== null && w.conversationId === ctx.here) ?? ext[0];
	if (gh) return { label: agentWaitShort(gh), tone: "idle" };
	if (queued) {
		const first = a.queue?.[0]?.wait?.reason;
		const why =
			first === "runner-down"
				? ctx.stopped
					? " · sesión detenida"
					: " · sin señal"
				: first === "global-full"
					? " · espera lugar"
					: first === "claims-paused"
						? " · pausa por deploy"
						: "";
		return { label: `${queued} en cola${why}`, tone: "busy" };
	}
	const ready = readyText(a.readyTasks);
	return ready
		? { label: `disponible · ${ready}`, tone: "ok", short: ready }
		: { label: "disponible", tone: "ok" };
}

/** Where a run is: a work, or a topic's (the Archive's) main checkout. */
interface Place {
	conversationId: string | null;
	work: string | null;
}
const placeKey = (p: Place) => (p.work !== null ? `w:${p.work}` : `c:${p.conversationId ?? ""}`);

/**
 * A row's event time for the read mark (§4b Read state): when a person's
 * message got its result, the time it finished; anything else, when it was
 * written.
 */
export function eventTime(m: AcpMessage): string {
	return m.from_id === "owner" && m.state === "done" && m.result_text && m.finished_at
		? m.finished_at
		: m.created_at;
}

/** A row is news for a reader whose mark is `readAt` (null: never read). */
export function isUnread(m: AcpMessage, readAt: string | null): boolean {
	if (m.from_id === "owner" && !(m.state === "done" && m.result_text)) return false;
	// The backend's UNSEEN_OTHERS (conversations.ts) leaves a continuation out
	// (ux-detalle §4.1): an agent going on by itself is no news, what it says is.
	if (deliveredContinuation(m)) return false;
	return readAt === null || Date.parse(eventTime(m)) > Date.parse(readAt);
}

// ── A topic's thread (3B F2) ────────────────────────────────────────────────
//
// A topic reads as a timeline: the person's post (one logical message, one
// state row per recipient), an agent's consult with its answer nested, the
// Shared Terminal notes, and each RESULT as its own item when it arrived —
// an answer is news at the time it lands, not at the time it was asked.

export type TopicItem =
	/** The person's message: one row per recipient (one client id). */
	| { kind: "post"; key: string; at: number; messages: AcpMessage[] }
	/** An agent asks another: the answer goes nested in it. */
	| { kind: "consult"; key: string; at: number; message: AcpMessage }
	| { kind: "system"; key: string; at: number; message: AcpMessage }
	/**
	 * The answer to a consult, delivered to the agent that asked. Its text is
	 * already nested in the consult: shown only as a reference when it came
	 * late (something else between them), or in full when the consult is not
	 * in the thread (an earlier page).
	 */
	| { kind: "reply"; key: string; at: number; message: AcpMessage; consult: AcpMessage | null }
	/** What an agent answered (a post's, a delivered reply's, a note's), when it answered. */
	| { kind: "result"; key: string; at: number; message: AcpMessage };

function timeOf(iso: string | null | undefined): number {
	const t = iso ? Date.parse(iso) : Number.NaN;
	return Number.isNaN(t) ? 0 : t;
}

export function topicTimeline(messages: readonly AcpMessage[]): TopicItem[] {
	const byId = new Map(messages.map((m) => [m.id, m]));
	const out: TopicItem[] = [];
	for (const it of groupThread(messages)) {
		const ms = it.kind === "post" ? it.messages : [it.message];
		const m = ms[0]!;
		const at = timeOf(m.created_at);
		if (m.from_id === "owner") out.push({ kind: "post", key: `post:${m.id}`, at, messages: ms });
		else if (m.kind === "reply")
			out.push({
				kind: "reply",
				key: `reply:${m.id}`,
				at,
				message: m,
				consult: m.reply_to !== null ? (byId.get(m.reply_to) ?? null) : null,
			});
		// The runner's request for a recovery report is not the person's to
		// read (an internal prompt): only the report itself — its result —
		// shows; the interrupted message's row says «informe pedido» meanwhile.
		else if (m.from_id === "system") {
			if (!m.recovery_of) out.push({ kind: "system", key: `system:${m.id}`, at, message: m });
		} else out.push({ kind: "consult", key: `consult:${m.id}`, at, message: m });
		// A consult's answer is nested in it; every other answer is its own item.
		for (const r of ms)
			if (
				r.result_text &&
				!(r.kind === "request" && r.from_id !== "owner" && r.from_id !== "system")
			)
				out.push({
					kind: "result",
					key: `result:${r.id}`,
					at: timeOf(r.finished_at ?? r.created_at),
					message: r,
				});
	}
	// Stable: items written at the same instant keep the order they were made in.
	const sorted = out
		.map((item, i) => ({ item, i }))
		.sort((a, b) => a.item.at - b.item.at || a.i - b.i)
		.map((x) => x.item);
	// A reply right after its consult says nothing the consult does not.
	return sorted.filter((item, i) => {
		if (item.kind !== "reply" || !item.consult) return true;
		const prev = sorted[i - 1];
		return !(prev && prev.kind === "consult" && prev.message.id === item.consult.id);
	});
}

/**
 * The person's last message of a timeline («↑ Tu último mensaje», DEC-34):
 * its last post, whatever came after it; null when they wrote nothing there.
 */
export function lastOwnPost(
	items: readonly TopicItem[],
): Extract<TopicItem, { kind: "post" }> | null {
	for (let i = items.length - 1; i >= 0; i--) {
		const it = items[i]!;
		if (it.kind === "post") return it;
	}
	return null;
}

/** The messages an item shows (the anchor's ids). */
export function itemMessages(item: TopicItem): AcpMessage[] {
	return item.kind === "post" ? item.messages : [item.message];
}

// ── Why a message waits (4.5) ───────────────────────────────────────────────
//
// Only what the backend says (`queue[].wait`, GET /agents), by message id:
// nothing is deduced here, and the precedence is the backend's. No wait known
// yet: «en cola» and nothing else.

/** A piece of the words: plain, or a link (to a message or its topic, a work, Pendientes). */
export interface WaitPart {
	text: string;
	title?: string;
	go?:
		| { to: "message"; conversationId: string | null; messageId: number | null }
		| { to: "work"; work: string }
		| { to: "inbox" };
}

export interface WaitContext {
	/** The agent the message waits for, as last read. */
	agent?: Pick<AcpAgentInfo, "runningIn" | "claimPause">;
	name: string;
	/** The message's own topic and work. */
	here: string | null;
	work: string | null;
	titleOf: (id: string) => string | null;
	/** The agent's session is known not to be running. */
	stopped: boolean;
}

const TITLE_CUT = 28;

/** «X», cut; the whole title is the link's `title`. */
function quoted(title: string): string {
	const c = [...title];
	return `«${c.length > TITLE_CUT ? `${c.slice(0, TITLE_CUT).join("").trimEnd()}…` : title}»`;
}

/** What comes after «en cola — » (empty: nothing to say); null: not «en cola» (a login). */
/** « hasta 10:42» while a deploy's claim pause holds (#526 §6.1); "" when /agents did not say it. */
export function pauseUntil(a: Pick<AcpAgentInfo, "claimPause"> | undefined, sep = ""): string {
	const until = a?.claimPause?.until;
	const d = until ? new Date(until) : null;
	return d && !Number.isNaN(d.getTime()) ? `${sep} hasta ${clockTime(d)}` : "";
}

export function waitParts(wait: AcpWait | undefined, ctx: WaitContext): WaitPart[] | null {
	if (!wait) return [];
	const by = wait.by ?? {};
	const text = (t: string, title?: string): WaitPart => ({ text: t, ...(title ? { title } : {}) });
	const workLink = (w: string): WaitPart => ({ text: `⎇ ${w}`, go: { to: "work", work: w } });
	const nth = by.messageId ? `Mensaje #${by.messageId}` : undefined;
	const topicLink = (id: string | null | undefined, messageId?: number): WaitPart | null => {
		const title = id ? ctx.titleOf(id) : null;
		if (!id || title === null) return null;
		return {
			text: quoted(title),
			title,
			go: { to: "message", conversationId: id, messageId: messageId ?? null },
		};
	};
	const busy = (place: WaitPart | null, fallback: WaitPart): WaitPart[] =>
		place ? [text("ocupado en "), place] : [fallback];
	const other = text("ocupado con otro mensaje", nth);
	switch (wait.reason) {
		case "session-busy": {
			const w = by.work ?? ctx.work;
			if (w) return [text("detrás del mensaje anterior en ", nth), workLink(w)];
			return [
				text("detrás del "),
				{
					text: "mensaje anterior",
					...(nth ? { title: nth } : {}),
					...(by.messageId
						? {
								go: {
									to: "message" as const,
									conversationId: by.conversationId ?? null,
									messageId: by.messageId,
								},
							}
						: {}),
				},
			];
		}
		case "checkout-busy":
			return busy(topicLink(by.conversationId, by.messageId), other);
		case "agent-full": {
			const runs = ctx.agent?.runningIn ?? [];
			// None running yet: older messages are about to take its places.
			if (runs.length === 0) return [];
			if (runs.length > 1) return [text(`atiende otros ${runs.length} mensajes`)];
			const r = runs[0]!;
			const place = r.work !== null ? workLink(r.work) : topicLink(r.conversationId, r.id);
			return busy(place, text("ocupado con otro mensaje", `Mensaje #${r.id}`));
		}
		case "claims-paused":
			return [
				text(
					`en pausa por un deploy${pauseUntil(ctx.agent, ",")}`,
					"Mientras se actualiza el servidor no empieza nada nuevo. Lo que corre termina; lo que espera sigue en la cola.",
				),
			];
		case "global-full":
			return [
				text(
					"espera lugar en el servidor",
					"Se llegó al máximo de ejecuciones simultáneas entre todos los agentes",
				),
			];
		case "slot-held": {
			const place = by.work ? workLink(by.work) : topicLink(by.conversationId);
			return place
				? [text("ocupado en "), place, text(" · proceso en curso")]
				: [text("ocupado · proceso en curso")];
		}
		case "waiting-owner": {
			const answer: WaitPart = { text: "Responder", go: { to: "inbox" } };
			if ((by.conversationId ?? null) === ctx.here)
				return [text("espera tu decisión"), text(" · "), answer];
			return [
				...busy(topicLink(by.conversationId, by.messageId), other),
				text(", espera tu decisión"),
				text(" · "),
				answer,
			];
		}
		case "runner-down":
			// The Manager by the name the person gave it, never its id (ux-manager §7);
			// «su sesión … detenida», not «detenido»: no gender tied to the name.
			return [
				text(
					isManagerAgent(ctx.name)
						? ctx.stopped
							? `la sesión de ${managerLabel()} está detenida`
							: `${managerLabel()} no da señal`
						: ctx.stopped
							? `la sesión de @${ctx.name} está detenida`
							: `@${ctx.name} no da señal`,
				),
			];
		case "login-needed":
			return null;
		case "starting":
			return [text("por empezar")];
		default:
			return [];
	}
}

/** The board's line for a queued message (no links there): «en cola para @x — <why>». */
export function boardWait(wait: AcpWait | undefined, ctx: WaitContext): string {
	const why =
		wait?.reason === "session-busy"
			? "detrás de otro mensaje"
			: wait?.reason === "waiting-owner"
				? "espera tu decisión"
				: (waitParts(wait, ctx)
						?.map((p) => p.text)
						.join("") ?? "esperando login");
	return `en cola para @${ctx.name}${why ? ` — ${why}` : ""}`;
}

/** The `wait` of message `id`, as the agent's queue was last read. */
export function waitOf(
	agent: Pick<AcpAgentInfo, "queue"> | undefined,
	id: number,
): AcpWait | undefined {
	return agent?.queue?.find((q) => q.id === id)?.wait;
}

export type RecipientKind =
	| "running"
	| "pending"
	| "waiting"
	| "login"
	| "done"
	| "failed"
	| "cancelled"
	| "interrupted"
	| "reviewed";

/**
 * One recipient's row under the person's message (PROPUESTA §3): each
 * advances on its own, from the backend's states — never a timer, never an
 * aggregate progress of the message.
 */
export function recipientState(
	m: AcpMessage,
	ctx: {
		agent?: Pick<AcpAgentInfo, "runningIn" | "queue" | "externalWaits">;
		titleOf: (id: string) => string | null;
		/** An open question of this message. */
		asking: boolean;
		/** The agent waits for a login. */
		login: boolean;
		/** Its latest activity, if any (a tool, a task). */
		activity: string | null;
		/** The agent's session is known not to be running. */
		stopped?: boolean;
		/** Its cancellation was sent and not answered yet. */
		cancelling?: boolean;
	},
): { kind: RecipientKind; label: string; parts?: WaitPart[] } {
	if (isCancelled(m))
		return {
			kind: "cancelled",
			// An attempt behind it (requeued, or given back): it may have run.
			label: m.attempts > 0 ? "cancelado en la cola" : "cancelado antes de empezar",
		};
	if (m.state === "running" && ctx.asking) return { kind: "waiting", label: "espera tu decisión" };
	if (m.state === "running" && ctx.login) return { kind: "login", label: "esperando login" };
	if (m.state === "running")
		return {
			kind: "running",
			label: ctx.activity ? `trabajando · ${ctx.activity}` : "trabajando",
		};
	if (m.state === "pending") {
		if (ctx.cancelling) return { kind: "pending", label: "cancelando…" };
		const why = waitParts(waitOf(ctx.agent, m.id), {
			agent: ctx.agent,
			name: m.to_id,
			here: m.conversation_id ?? null,
			work: m.context ?? null,
			titleOf: ctx.titleOf,
			stopped: ctx.stopped === true,
		});
		if (why === null) return { kind: "login", label: "esperando login" };
		const parts: WaitPart[] = [{ text: why.length ? "en cola — " : "en cola" }, ...why];
		return { kind: "pending", label: parts.map((p) => p.text).join(""), parts };
	}
	if (m.state === "done") {
		// It declared, while working on this message, a wait still open (5B).
		const gh = ctx.agent?.externalWaits?.find((w) => w.messageId === m.id);
		if (gh) return { kind: "done", label: agentWaitText(gh) };
		return { kind: "done", label: m.result_text ? "respondió" : "terminó" };
	}
	if (m.state === "failed") return { kind: "failed", label: "falló" };
	return m.reviewed_at
		? { kind: "reviewed", label: "interrumpida · revisada, no reencolada" }
		: { kind: "interrupted", label: "interrumpida" };
}

// ── Cancelled, edited (4.5) ─────────────────────────────────────────────────

/** Cancelled while it waited: told by `cancelled_at`, never by the state alone. */
export function isCancelled(m: Pick<AcpMessage, "cancelled_at">): boolean {
	return m.cancelled_at != null;
}

/** May be cancelled: it waits, and it is a request of the person's or an agent's. */
export function canCancel(m: AcpMessage): boolean {
	return m.state === "pending" && m.kind === "request" && m.from_id !== "system";
}

/** May be edited: the person's, and no attempt of it ever took its text. */
export function canEdit(m: AcpMessage): boolean {
	return canCancel(m) && m.from_id === "owner" && m.attempts === 0;
}

/** An unfinished consult's notice to the agent that asked (a `reply`): what it tells; null: an answer. */
export function noticeOf(
	m: AcpMessage,
	consult: AcpMessage | null,
): "cancelled" | "unfinished" | null {
	if (m.kind !== "reply") return null;
	if (consult) {
		// Written after the cancellation: an older notice is of an earlier attempt.
		if (consult.cancelled_at)
			return Date.parse(m.created_at) >= Date.parse(consult.cancelled_at)
				? "cancelled"
				: "unfinished";
		if (consult.state === "failed" || consult.state === "uncertain") return "unfinished";
	}
	// Only until the notice runs: for a consult on an earlier page.
	if (m.note === "unfinished:cancelled") return "cancelled";
	return m.note?.startsWith("unfinished:") ? "unfinished" : null;
}

/** «@a», «@a y @b», «@a, @b y @c». */
export function names(list: readonly string[]): string {
	const at = list.map((n) => `@${n}`);
	return at.length > 1 ? `${at.slice(0, -1).join(", ")} y ${at.at(-1)}` : (at[0] ?? "");
}

/** What a cancellation sent for several recipients did, in words. */
export function cancelledText(
	changed: readonly { to_id: string }[],
	left: readonly { to_id: string; state: string }[],
): { text: string; error: boolean } {
	if (!changed.length)
		return { text: "No se canceló: ya no quedaba ninguno pendiente", error: true };
	const done = `Cancelado para ${names(changed.map((m) => m.to_id))}`;
	if (!left.length) return { text: done, error: false };
	const started = left.filter((m) => m.state === "running").map((m) => m.to_id);
	const gone = left.filter((m) => m.state !== "running").map((m) => m.to_id);
	const parts = [`${done}.`];
	if (started.length)
		parts.push(
			`${names(started)} ya ${started.length > 1 ? "habían empezado y siguen" : "había empezado y sigue"}.`,
		);
	if (gone.length)
		parts.push(
			`Para ${names(gone)} ya no ${gone.length > 1 ? "estaban pendientes" : "estaba pendiente"}.`,
		);
	return { text: parts.join(" "), error: false };
}

/** Why one message was not cancelled, as its 409 says (null: nothing to say, it is cancelled). */
export function notCancelledText(
	to: string,
	r: { error?: string; state?: string; cancelled_at?: string | null },
): string | null {
	if (r.cancelled_at) return null;
	if (r.error === "not-cancellable") return "Este mensaje no se puede cancelar";
	switch (r.state) {
		case "running":
			return `@${to} ya empezó: no se canceló`;
		case "done":
			return `@${to} ya terminó: no se canceló`;
		case "uncertain":
			return `La ejecución de @${to} se interrumpió: revisala en Pendientes`;
		case "failed":
			return "El mensaje ya había fallado";
		default:
			return "Este mensaje no se puede cancelar";
	}
}

/** A recipient of a message being edited, as the edit may still reach it. */
export type EditReach = "editable" | "started" | "cancelled" | "retried";

export function editReach(m: AcpMessage): EditReach {
	if (isCancelled(m)) return "cancelled";
	if (m.state !== "pending") return "started";
	return m.attempts > 0 ? "retried" : "editable";
}

/**
 * The editing dialog's notice from where its recipients stand: `block` when
 * the text reaches nobody any more (nothing to save).
 */
export function editNotice(rows: readonly AcpMessage[]): { text: string; block: boolean } {
	const of = (r: EditReach) => rows.filter((m) => editReach(m) === r).map((m) => m.to_id);
	const [editable, started, retried] = [of("editable"), of("started"), of("retried")];
	// Nothing known of them: nothing is said (a row that is not here is not cancelled).
	if (rows.length > 0 && editable.length === 0) {
		if (started.length === 0)
			return {
				text: retried.length ? "Este mensaje ya no se puede editar." : "El mensaje fue cancelado.",
				block: true,
			};
		return {
			text:
				started.length > 1
					? "Ya empezaron todos: el mensaje no se puede editar."
					: `@${started[0]} ya empezó: el mensaje no se puede editar.`,
			block: true,
		};
	}
	const parts: string[] = [];
	if (started.length)
		parts.push(
			`${names(started)} ya ${started.length > 1 ? "empezaron" : "empezó"} con el texto anterior: el cambio no ${started.length > 1 ? "les" : "le"} llega.`,
		);
	if (retried.length)
		parts.push(
			`${names(retried)} ya ${retried.length > 1 ? "recibieron" : "recibió"} el texto anterior: el cambio no ${retried.length > 1 ? "les" : "le"} llega.`,
		);
	return { text: parts.join(" "), block: false };
}

/** What an edit did, in words. */
export function editedText(
	changed: readonly { to_id: string }[],
	left: readonly { to_id: string; cancelled_at?: string | null }[],
): string {
	const old = left.filter((m) => !m.cancelled_at).map((m) => m.to_id);
	if (!old.length) return "Mensaje editado";
	return `Editado para ${names(changed.map((m) => m.to_id))}. ${names(old)} ya ${
		old.length > 1 ? "habían empezado: recibieron" : "había empezado: recibió"
	} el texto anterior.`;
}

/** The size of a text against the limit: said from 80 %. */
export function sizeNote(text: string, max: number): { text: string; over: boolean } {
	// UTF-8 takes at most 3 bytes per UTF-16 unit: below that bound nothing
	// can be near the limit, and typing does not encode the text each key.
	if (text.length * 3 < max * 0.8) return { text: "", over: false };
	const bytes = new TextEncoder().encode(text).length;
	const kib = (n: number) => `${Math.ceil(n / 1024)} KiB`;
	if (bytes > max) return { text: `${kib(bytes)}: supera ${kib(max)}`, over: true };
	return { text: bytes >= max * 0.8 ? `${kib(bytes)} de ${kib(max)}` : "", over: false };
}

/**
 * «→ Todo el equipo (N)»: every row of the post went to the whole team, and
 * these are all of its rows (`sent`: how many its send has) — split by an
 * edit, each part names its own recipients.
 */
export function isTeamPost(ms: readonly AcpMessage[], sent = ms.length): boolean {
	return ms.length > 0 && ms.length === sent && ms.every((m) => m.team === 1);
}

/** The recipients a topic's composer starts with: the topic's own, as the server keeps them. */
export interface Chips {
	team: boolean;
	agents: string[];
}

export function chipsOf(
	recipients: { agents: string[] } | { team: true } | null | undefined,
): Chips {
	if (!recipients) return { team: false, agents: [] };
	if ("team" in recipients) return { team: true, agents: [] };
	return { team: false, agents: [...recipients.agents] };
}

/** The `@query` being typed right before the caret, if any (the mention menu's filter). */
export function mentionQuery(text: string, caret: number): { query: string; start: number } | null {
	const m = /(^|[\s(,;:])@([A-Za-z0-9_-]*)$/.exec(text.slice(0, caret));
	if (!m) return null;
	return { query: m[2]!, start: caret - m[2]!.length - 1 };
}

// ── Interruptions in plain words (revisión UI §14) ──────────────────────────
//
// The runner writes an interrupted run's `note` as free text. The person
// reads what happened in plain words; the note itself stays in the review's
// «Detalle técnico». Matched by prefix on what runner.mjs writes today
// (`adapter exited (…)`, `runner restarted: …`, `prompt error: …`, `la
// sesión ACP tampoco estaba …`): a stable cause code from the runner is a
// backend follow-up — until then a text this table does not know reads as
// the generic phrase, never as an empty title and never as the raw note.

export interface InterruptCause {
	kind: "restart" | "error" | "session" | "unknown";
	/** After the agent's name, in a title: «@dev se reinició mientras trabajaba». */
	phrase: string;
	/** The same, without «mientras trabajaba», for «… a las 10:25, en medio de este trabajo». */
	what: string;
}

const CAUSES: ReadonlyArray<{ test: RegExp; cause: InterruptCause }> = [
	{
		test: /^(adapter exited|runner restarted)\b/i,
		cause: { kind: "restart", phrase: "se reinició mientras trabajaba", what: "se reinició" },
	},
	{
		test: /^prompt error\b/i,
		cause: { kind: "error", phrase: "tuvo un error mientras trabajaba", what: "tuvo un error" },
	},
	{
		test: /sesión ACP/i,
		cause: {
			kind: "session",
			phrase: "no pudo retomar su sesión",
			what: "no pudo retomar su sesión",
		},
	},
];

const UNKNOWN_CAUSE: InterruptCause = {
	kind: "unknown",
	phrase: "se reinició mientras trabajaba",
	what: "se reinició",
};

export function interruptCause(note: string | null | undefined): InterruptCause {
	const t = (note ?? "").trim();
	return CAUSES.find((c) => c.test.test(t))?.cause ?? UNKNOWN_CAUSE;
}

/** The title of an interruption: what happened, by the agent it happened to. */
export function interruptTitle(m: Pick<AcpMessage, "to_id" | "note">): string {
	return `@${m.to_id} ${interruptCause(m.note).phrase}`;
}

/** The agent's read-only report on an interruption (`recovery_of`): there, being written, none. */
export function reportState(
	report: Pick<AcpMessage, "state" | "result_text"> | null | undefined,
): "done" | "writing" | "none" {
	if (!report) return "none";
	if (report.result_text) return "done";
	return report.state === "pending" || report.state === "running" ? "writing" : "none";
}

/** What an existing agent does now, from the registry's facts (no request of its own). */
export function agentNow(a: {
	running: readonly unknown[];
	pending: number;
	heldBy?: readonly unknown[];
}): { fact: string; sentence: string; tone: "ok" | "busy" | "warn" } {
	if (a.heldBy?.length)
		return {
			fact: "ahora con un proceso abierto",
			sentence: "dejó un proceso abierto: no toma otro tema hasta que termine.",
			tone: "warn",
		};
	if (a.running.length)
		return {
			fact: "ahora trabajando en otro",
			sentence: "está trabajando en otro mensaje.",
			tone: "busy",
		};
	if (a.pending)
		return {
			fact: `ahora ${a.pending} en cola`,
			sentence: `tiene ${a.pending} en cola.`,
			tone: "busy",
		};
	return { fact: "ahora disponible", sentence: "está disponible.", tone: "ok" };
}

/**
 * Pendientes' interruptions split by whether their agent still exists.
 * `exists(name)`: true / false from the agents registry, null while it has
 * not been read — then nothing is «gone» (a name's shape never decides it).
 */
export function splitByAgent<T extends Pick<AcpMessage, "to_id">>(
	list: readonly T[],
	exists: (name: string) => boolean | null,
): { live: T[]; gone: T[] } {
	const live: T[] = [];
	const gone: T[] = [];
	for (const m of list) (exists(m.to_id) === false ? gone : live).push(m);
	return { live, gone };
}

/** «4 interrupciones: 1 con informe, 3 de agentes que ya no existen.» — what a batch review covers. */
export function interruptSummary(
	items: ReadonlyArray<{ report: "done" | "writing" | "none"; gone: boolean }>,
): string {
	const n = items.length;
	const count = (f: (i: (typeof items)[number]) => boolean) => items.filter(f).length;
	const parts = [
		[count((i) => !i.gone && i.report === "done"), "con informe"],
		[count((i) => !i.gone && i.report === "writing"), "escribiendo su informe"],
		[count((i) => !i.gone && i.report === "none"), "sin informe"],
		[count((i) => i.gone), "de agentes que ya no existen"],
	] as const;
	const said = parts.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`);
	return `${n} ${n === 1 ? "interrupción" : "interrupciones"}: ${said.join(", ")}.`;
}

/**
 * A live row that is news for «@x respondió en …» (revisión 2 §8): the
 * person's message to an agent in a topic, just finished — this tab saw it
 * live as `pending` or `running` before (`prev`) — and its topic is not the
 * one on screen. Reloads are never news: only live rows reach this. A `done`
 * row never seen live before (`prev` undefined) is not news either: a later
 * write to an already finished row must not announce an old answer (the
 * cost: a message already running when the page loaded, with no live frame
 * before its end, goes unannounced — the rail and Pendientes still count it).
 */
export function isReplyNews(
	m: Pick<AcpMessage, "from_id" | "state" | "conversation_id">,
	prev: AcpMessage["state"] | undefined,
	onScreen: string | null,
): boolean {
	return (
		m.from_id === "owner" &&
		m.state === "done" &&
		(prev === "pending" || prev === "running") &&
		!!m.conversation_id &&
		m.conversation_id !== onScreen
	);
}

/** What «Vaciar» did, in words (`{deleted, kept}`). */
export function emptiedText(deleted: number, kept: number): string {
	const gone = deleted === 1 ? "Se borró 1 mensaje." : `Se borraron ${deleted} mensajes.`;
	if (deleted > 0 && kept === 0) return gone;
	if (deleted > 0)
		return `${gone} ${kept === 1 ? "Quedó 1" : `Quedaron ${kept}`} en curso: podés vaciar de nuevo cuando terminen.`;
	if (kept > 0)
		return kept === 1
			? "No se borró nada: el mensaje está en curso."
			: `No se borró nada: los ${kept} mensajes están en curso.`;
	return "No había mensajes para borrar.";
}

/** A piece of what the person typed: plain text, `inline code` or a ``` block. */
export interface TypedPart {
	kind: "text" | "code" | "block";
	text: string;
}

/**
 * What the person typed, split for showing it in the UI font with only what
 * they marked as code in mono (#896 H24): lines between ``` fences are a
 * block (the fence lines themselves are dropped; an unclosed fence runs to the
 * end, as in Markdown), and `…` on one line is inline code. Nothing else is
 * interpreted — the text keeps its line breaks. One pass, linear.
 */
export function typedParts(text: string): TypedPart[] {
	const out: TypedPart[] = [];
	const push = (kind: TypedPart["kind"], t: string) => {
		const last = out[out.length - 1];
		if (last && last.kind === kind && kind === "text") last.text += t;
		else if (t !== "" || kind === "block") out.push({ kind, text: t });
	};
	const inline = (chunk: string) => {
		const re = /`([^`\n]+)`/g;
		let at = 0;
		for (let m = re.exec(chunk); m; m = re.exec(chunk)) {
			push("text", chunk.slice(at, m.index));
			push("code", m[1]);
			at = m.index + m[0].length;
		}
		push("text", chunk.slice(at));
	};
	let plain: string[] = [];
	let block: string[] | null = null;
	const flushPlain = (trailingBreak: boolean) => {
		if (plain.length) inline(plain.join("\n") + (trailingBreak ? "\n" : ""));
		plain = [];
	};
	for (const line of text.split("\n")) {
		if (/^\s*```/.test(line)) {
			if (block) {
				push("block", block.join("\n"));
				block = null;
			} else {
				flushPlain(false);
				block = [];
			}
		} else if (block) block.push(line);
		else plain.push(line);
	}
	if (block) push("block", block.join("\n"));
	flushPlain(false);
	return out;
}
/** What a failed save says, by its status (CMP-16); the server's own words go to the title. */
export function saveErrorText(what: string, err: unknown): string {
	const status = (err as { status?: unknown } | null)?.status;
	if (typeof status !== "number" || status === 0)
		return `No se pudo cambiar ${what}: no hay conexión con el servidor. Volvé a intentar.`;
	if (status === 400) return `No se pudo cambiar ${what}: el servidor no aceptó ese valor.`;
	if (status === 404) return `No se pudo cambiar ${what}: el agente ya no existe.`;
	if (status === 409)
		return `No se pudo cambiar ${what}: otro cambio llegó antes. Ya se muestra el valor actual.`;
	if (status >= 500)
		return `No se pudo cambiar ${what}: el servidor respondió con un error (${status}). Volvé a intentar en unos segundos.`;
	return `No se pudo cambiar ${what}.`;
}

/**
 * The title of a conversation the Manager's draft creates (spec-8b1b §3,
 * ux-8b1b-detalle §7.4): the message's first line, its spaces folded; over
 * 60 letters, cut at the last space within them with «…» (no space: at 60).
 * Nothing written: «Conversación del dd-mm» (it is always this year's).
 */
export function titleFromFirstLine(text: string, now: Date): string {
	const line = (text.split("\n").find((l) => l.trim() !== "") ?? "").trim().replace(/\s+/g, " ");
	if (line === "") {
		const dd = String(now.getDate()).padStart(2, "0");
		const mm = String(now.getMonth() + 1).padStart(2, "0");
		return `Conversación del ${dd}-${mm}`;
	}
	const chars = [...line];
	if (chars.length <= 60) return line;
	const head = chars.slice(0, 60).join("");
	const space = head.lastIndexOf(" ");
	return `${space > 0 ? head.slice(0, space) : head}…`;
}

/**
 * The person's message a Manager's request opened topic `c` for (8C §4.3,
 * `originRootId`); null: any other topic. Read here because the field joins
 * the backend's `AcpConversation` with the PR that writes it (#1752).
 */
export function originRootOf(c: AcpConversation): number | null {
	return (c as { originRootId?: number | null }).originRootId ?? null;
}
