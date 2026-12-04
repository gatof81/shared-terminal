/**
 * Agent metrics (#148): per agent, over the messages that FINISHED inside a
 * window (24 h, 7 d or 30 d), what the database already records — final
 * states, retries, the wait in the queue, the run's duration and the tokens
 * the adapter reported (`usage_json`, acp/usage.ts). Read only, owner only.
 *
 * Deliberately nothing the provider does not send: no money, no quota or
 * subscription limit, no estimate. A counter no message reported is absent,
 * never 0; `reported`/`missing` say how many messages carried usage at all.
 * Two token sources are kept apart because they measure different things
 * and must never be added together: `mainLoop` sums each prompt's `usage`
 * (the agent's main loop only), `byModel` sums `_meta.quota.model_usage`
 * (every model the run used, subagents and compaction included, so its
 * totals overlap and exceed `mainLoop`'s). Neither `totalTokens` nor
 * `reasoningOutputTokens` is reported. ("quota" is only the adapter's name for that field:
 * processed tokens, not a limit — the word never reaches this response.)
 *
 * What is instantaneous (queue, busy slots, an open question) is `/agents`'.
 *
 * Retries: `attempts > 1` (a release — login, a lowered slot cap — or the
 * person's requeue of an `uncertain` run). `started_at` is then the LAST
 * attempt's and `created_at` the original's, so their difference mixes the
 * queue with the time it sat interrupted or released: such a message is left
 * out of `waitMs` and counted in `retried`. Its duration and tokens are the
 * last attempt's (requeue clears `usage_json`). A cancelled message
 * (`failed` + `cancelled_at`) is its own state and enters no time or token
 * figure: it may never have run.
 *
 * One indexed range of the owner's finished messages (v41
 * `idx_agent_messages_finished`), newest first, at most ROW_CAP rows (then
 * `truncated`, and `from` is the oldest row kept, not the window's start);
 * rows of agents not asked for (another project, a deleted agent) are
 * dropped in JS; the aggregation is in JS: SQLite has no
 * percentile, and the per-model JSON is clearer to sum here than in SQL.
 */

import { dbQuery } from "../db.js";
import { parseDbUtc } from "../dbTime.js";

export const WINDOWS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;
export type MetricsWindow = keyof typeof WINDOWS;
export const isWindow = (v: unknown): v is MetricsWindow =>
	v === "24h" || v === "7d" || v === "30d";

/** Rows read at most per request (each carries a usage_json of ~1–2 KB). */
export const ROW_CAP = 20_000;

const TOKEN_KEYS = [
	"inputTokens",
	"outputTokens",
	"cachedReadTokens",
	"cachedWriteTokens",
] as const;
// model_usage's own names for the same four counters.
const MODEL_KEYS: Record<(typeof TOKEN_KEYS)[number], string> = {
	inputTokens: "inputTokens",
	outputTokens: "outputTokens",
	cachedReadTokens: "cachedInputTokens",
	cachedWriteTokens: "cachedWriteTokens",
};

type Sum = { sum: number; n: number };
type Tokens = Partial<Record<(typeof TOKEN_KEYS)[number], Sum>>;
export type Spread = { n: number; p50: number | null; p90: number | null };

export interface AgentMetrics {
	agent: string;
	finished: number;
	states: { done: number; uncertain: number; failed: number; cancelled: number };
	retried: number;
	waitMs: Spread;
	durationMs: Spread;
	tokens: {
		reported: number;
		missing: number;
		mainLoop: Tokens;
		byModel: Array<{ model: string; n: number } & Tokens>;
	};
}

export interface MetricsResult {
	window: MetricsWindow;
	from: string;
	to: string;
	truncated: boolean;
	agents: AgentMetrics[];
}

interface Row {
	to_id: string;
	state: "done" | "failed" | "uncertain";
	attempts: number;
	created_at: string;
	started_at: string | null;
	finished_at: string;
	cancelled_at: string | null;
	usage_json: string | null;
}

/** Nearest-rank percentile of an ascending list. */
function rank(sorted: number[], p: number): number | null {
	if (!sorted.length) return null;
	return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}
function spread(values: number[]): Spread {
	const s = values.sort((a, b) => a - b);
	return { n: s.length, p50: rank(s, 50), p90: rank(s, 90) };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const counter = (v: unknown): number | null =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

type Counts = Partial<Record<(typeof TOKEN_KEYS)[number], number>>;

/** Adds one message's counters: each counter it carries counts it once in `n`. */
function addMessage(into: Tokens, counts: Counts): void {
	for (const k of TOKEN_KEYS) {
		const v = counts[k];
		if (v === undefined) continue;
		const s = into[k] ?? { sum: 0, n: 0 };
		s.sum += v;
		s.n++;
		into[k] = s;
	}
}
/** Sums an entry's counters into the message's (several prompts, one message). */
function addEntry(into: Counts, src: Record<string, unknown>, names: Record<string, string>): void {
	for (const k of TOKEN_KEYS) {
		const v = counter(src[names[k]]);
		if (v !== null) into[k] = (into[k] ?? 0) + v;
	}
}
const SAME = Object.fromEntries(TOKEN_KEYS.map((k) => [k, k]));

/**
 * One message's usage folded into its agent's totals. A counter counts the
 * message once in its `n` (a message with two prompts — its own and an
 * `[st-check]` — is one message), whatever the number of entries.
 */
function addUsage(raw: string, main: Tokens, models: Map<string, { n: number } & Tokens>): boolean {
	let entries: unknown;
	try {
		entries = JSON.parse(raw);
	} catch {
		return false;
	}
	if (!Array.isArray(entries)) return false;
	const mine: Counts = {};
	const perModel = new Map<string, Counts>();
	for (const e of entries) {
		if (!isObj(e)) continue;
		if (isObj(e.usage)) addEntry(mine, e.usage, SAME);
		const mu = isObj(e.quota) ? e.quota.model_usage : undefined;
		if (Array.isArray(mu))
			for (const m of mu) {
				if (!isObj(m) || typeof m.model !== "string" || !isObj(m.token_count)) continue;
				const t = perModel.get(m.model) ?? {};
				addEntry(t, m.token_count, MODEL_KEYS);
				perModel.set(m.model, t);
			}
	}
	if (!Object.keys(mine).length && !perModel.size) return false;
	addMessage(main, mine);
	for (const [model, t] of perModel) {
		const into = models.get(model) ?? { n: 0 };
		into.n++;
		addMessage(into, t);
		models.set(model, into);
	}
	return true;
}

export class AcpMetrics {
	constructor(private readonly rowCap = ROW_CAP) {}

	async forOwner(
		ownerUserId: string,
		window: MetricsWindow,
		projectId?: string,
		now = Date.now(),
	): Promise<MetricsResult> {
		const from = new Date(now - WINDOWS[window]).toISOString();
		const to = new Date(now).toISOString();
		const agents = (
			await dbQuery<{ name: string }>(
				projectId
					? "SELECT name FROM acp_agents WHERE owner_user_id = ? AND project_id = ? ORDER BY name"
					: "SELECT name FROM acp_agents WHERE owner_user_id = ? ORDER BY name",
				projectId ? [ownerUserId, projectId] : [ownerUserId],
			)
		).results.map((a) => a.name);
		if (!agents.length) return { window, from, to, truncated: false, agents: [] };
		// One range of the owner's finished messages (v41), newest first so
		// that past the cap it is the oldest that are cut; the agent (and so
		// the project) is filtered here, over a window already bounded.
		// `finished_at IS NOT NULL` names the partial index's condition.
		const rows = (
			await dbQuery<Row>(
				`SELECT to_id, state, attempts, created_at, started_at, finished_at, cancelled_at, usage_json
				 FROM agent_messages INDEXED BY idx_agent_messages_finished
				 WHERE owner_user_id = ? AND finished_at IS NOT NULL AND finished_at >= ? AND finished_at <= ?
					AND state IN ('done', 'failed', 'uncertain')
				 ORDER BY finished_at DESC LIMIT ?`,
				[ownerUserId, from, to, this.rowCap + 1],
			)
		).results;
		const truncated = rows.length > this.rowCap;
		if (truncated) rows.length = this.rowCap;
		// Cut: what the figures cover starts at the oldest row kept, not at
		// the window asked for.
		const covered = truncated ? rows[rows.length - 1].finished_at : from;

		type Acc = {
			m: AgentMetrics;
			wait: number[];
			duration: number[];
			models: Map<string, { n: number } & Tokens>;
		};
		const acc = new Map<string, Acc>();
		for (const name of agents)
			acc.set(name, {
				m: {
					agent: name,
					finished: 0,
					states: { done: 0, uncertain: 0, failed: 0, cancelled: 0 },
					retried: 0,
					waitMs: { n: 0, p50: null, p90: null },
					durationMs: { n: 0, p50: null, p90: null },
					tokens: { reported: 0, missing: 0, mainLoop: {}, byModel: [] },
				},
				wait: [],
				duration: [],
				models: new Map(),
			});
		for (const r of rows) {
			const a = acc.get(r.to_id);
			if (!a) continue;
			a.m.finished++;
			if (r.cancelled_at) {
				a.m.states.cancelled++;
				continue;
			}
			a.m.states[r.state]++;
			if (r.attempts > 1) a.m.retried++;
			if (r.started_at) {
				const started = parseDbUtc(r.started_at, "agent_messages.started_at").getTime();
				if (r.attempts === 1)
					a.wait.push(started - parseDbUtc(r.created_at, "agent_messages.created_at").getTime());
				a.duration.push(
					parseDbUtc(r.finished_at, "agent_messages.finished_at").getTime() - started,
				);
			}
			if (r.usage_json && addUsage(r.usage_json, a.m.tokens.mainLoop, a.models))
				a.m.tokens.reported++;
			else a.m.tokens.missing++;
		}
		return {
			window,
			from: covered,
			to,
			truncated,
			agents: [...acc.values()].map((a) => ({
				...a.m,
				waitMs: spread(a.wait),
				durationMs: spread(a.duration),
				tokens: {
					...a.m.tokens,
					byModel: [...a.models]
						.map(([model, t]) => ({ model, ...t }))
						.sort((x, y) => x.model.localeCompare(y.model)),
				},
			})),
		};
	}
}
