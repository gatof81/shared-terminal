/**
 * Agent metrics (#148): per agent, over the messages that FINISHED inside a
 * window (24 h, 7 d or 30 d), what the database already records — how many
 * finished and how many failed or were interrupted, the wait in the queue,
 * the run's duration and the tokens the adapter reported (`usage_json`,
 * acp/usage.ts). Read only, owner only. The contract is the one in
 * docs/ACP_AGENTS.md (§ Metrics); the frontend's Métricas page reads it.
 *
 * Deliberately nothing the provider does not send: no money, no quota or
 * subscription limit, no grand total, no estimate. A counter no message
 * reported is absent, never 0; `reported`/`missing` say how many messages
 * carried usage at all.
 *
 * Tokens come from ONE source: each prompt's `_meta.quota.model_usage` (the
 * adapter's name; these are processed tokens, not a limit — the word never
 * reaches this response). It is the full count of the turn: every model the
 * run used, subagents and compaction included, where `usage` shows only the
 * main loop. It is per turn, not cumulative over the ACP session: checked in
 * production on consecutive messages of one session (#982), the figures go
 * down as well as up and never carry the previous turn's. The four totals
 * are the sum of the models. A message whose usage has no `model_usage`
 * counts as missing.
 *
 * Cancelled messages (`failed` + `cancelled_at`) enter no figure: they may
 * never have run. Retries: `attempts > 1` (a release — login, a lowered slot
 * cap — or the person's requeue of an `uncertain` run). `started_at` is then
 * the LAST attempt's and `created_at` the original's, so their difference
 * mixes the queue with the time it sat interrupted or released: such a
 * message is left out of `waitMs`. Its duration and tokens are the last
 * attempt's (requeue clears `usage_json`).
 *
 * `uncertain` counts INTERRUPTIONS: the run still `uncertain` plus every one
 * the person requeued (`requeues`, v43), on the day the message finished. An
 * `uncertain` run is out of `durationMs`/`busyMs`: its end is when the
 * interruption was detected, not when it stopped.
 *
 * `days` (7 d / 30 d): finished and failed (+ interruptions) per local day, for
 * every day of the range, cut with the browser's offset (`tz`, minutes east
 * of UTC), over the same agents as the rest.
 *
 * One indexed range of the owner's finished messages (v41
 * `idx_agent_messages_finished`), newest first, at most ROW_CAP rows (then
 * `truncated`, and `from` is the oldest row kept, not the window's start);
 * rows of agents not asked for (another project, a deleted agent) are
 * dropped in JS. The aggregation is in JS: SQLite has no median, and the
 * per-model JSON is clearer to sum here than in SQL.
 */

import { dbQuery } from "../db.js";
import { parseDbUtc } from "../dbTime.js";

const DAY_MS = 86_400_000;
export const WINDOWS = { "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS } as const;
export type MetricsWindow = keyof typeof WINDOWS;
export const isWindow = (v: unknown): v is MetricsWindow =>
	v === "24h" || v === "7d" || v === "30d";

/** `tz`: minutes east of UTC, as `-new Date().getTimezoneOffset()`. */
export const TZ_MIN = -840;
export const TZ_MAX = 840;

/** Rows read at most per request (each carries a usage_json of ~1–2 KB). */
export const ROW_CAP = 20_000;

export const COUNTERS = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type Counter = (typeof COUNTERS)[number];
// model_usage's own names for them.
const SOURCE: Record<Counter, string> = {
	input: "inputTokens",
	output: "outputTokens",
	cacheRead: "cachedInputTokens",
	cacheWrite: "cachedWriteTokens",
};

type Sum = { sum: number; n: number };
type TokenCounters = Partial<Record<Counter, Sum>>;
export type Spread = { n: number; p50: number | null; max: number | null };

export interface AgentMetrics {
	agent: string;
	finished: number;
	failed: number;
	uncertain: number;
	waitMs: Spread;
	durationMs: Spread;
	busyMs: number;
	tokens: TokenCounters & {
		reported: number;
		missing: number;
		byModel?: Array<{ model: string } & TokenCounters>;
	};
}

export interface MetricsResult {
	window: MetricsWindow;
	from: string;
	to: string;
	truncated: boolean;
	agents: AgentMetrics[];
	days?: Array<{ date: string; finished: number; failed: number }>;
}

interface Row {
	to_id: string;
	state: "done" | "failed" | "uncertain";
	attempts: number;
	created_at: string;
	started_at: string | null;
	finished_at: string;
	usage_json: string | null;
	requeues: number;
}

/** Lower median of an ascending list, and its max. */
function spread(values: number[]): Spread {
	if (!values.length) return { n: 0, p50: null, max: null };
	const s = values.sort((a, b) => a - b);
	return { n: s.length, p50: s[Math.ceil(s.length / 2) - 1], max: s[s.length - 1] };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const counter = (v: unknown): number | null =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

export type Counts = Partial<Record<Counter, number>>;

/** Adds one message's counters: each counter it carries counts it once in `n`. */
function addMessage(into: TokenCounters, counts: Counts): void {
	for (const k of COUNTERS) {
		const v = counts[k];
		if (v === undefined) continue;
		const s = into[k] ?? { sum: 0, n: 0 };
		s.sum += v;
		s.n++;
		into[k] = s;
	}
}

/**
 * One message's `model_usage`, summed over its prompts (its own and an
 * `[st-check]`), per model; null when it carries none.
 */
export function modelUsageOf(raw: string): Map<string, Counts> | null {
	let entries: unknown;
	try {
		entries = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!Array.isArray(entries)) return null;
	const perModel = new Map<string, Counts>();
	for (const e of entries) {
		const mu = isObj(e) && isObj(e.quota) ? e.quota.model_usage : undefined;
		if (!Array.isArray(mu)) continue;
		for (const m of mu) {
			if (!isObj(m) || typeof m.model !== "string" || !isObj(m.token_count)) continue;
			const t = perModel.get(m.model) ?? {};
			for (const k of COUNTERS) {
				const v = counter(m.token_count[SOURCE[k]]);
				if (v !== null) t[k] = (t[k] ?? 0) + v;
			}
			if (Object.keys(t).length) perModel.set(m.model, t);
		}
	}
	return perModel.size ? perModel : null;
}

/**
 * The tokens of a set of messages' `usage_json` (an element's subtree,
 * acp/tasks.ts): each counter summed over every model, only the counters
 * some message reported (absent, never 0); `reported`/`missing` as above.
 */
export function sumTokens(usages: string[]): Partial<Record<Counter, number>> & {
	reported: number;
	missing: number;
} {
	const out: Partial<Record<Counter, number>> & { reported: number; missing: number } = {
		reported: 0,
		missing: 0,
	};
	for (const raw of usages) {
		const per = modelUsageOf(raw);
		if (!per) {
			out.missing++;
			continue;
		}
		out.reported++;
		for (const counts of per.values())
			for (const k of COUNTERS)
				if (counts[k] !== undefined) out[k] = (out[k] ?? 0) + (counts[k] as number);
	}
	return out;
}

/** `YYYY-MM-DD` of an instant at `tz` minutes east of UTC. */
const localDate = (ms: number, tz: number) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);

export class AcpMetrics {
	constructor(private readonly rowCap = ROW_CAP) {}

	async forOwner(
		ownerUserId: string,
		window: MetricsWindow,
		opts: { projectId?: string; tz?: number } = {},
		now = Date.now(),
	): Promise<MetricsResult> {
		const tz = opts.tz ?? 0;
		const from = new Date(now - WINDOWS[window]).toISOString();
		const to = new Date(now).toISOString();
		const agents = (
			await dbQuery<{ name: string }>(
				opts.projectId
					? "SELECT name FROM acp_agents WHERE owner_user_id = ? AND project_id = ? ORDER BY name"
					: "SELECT name FROM acp_agents WHERE owner_user_id = ? ORDER BY name",
				opts.projectId ? [ownerUserId, opts.projectId] : [ownerUserId],
			)
		).results.map((a) => a.name);
		// One range of the owner's finished messages (v41), newest first so
		// that past the cap it is the oldest that are cut. `finished_at IS NOT
		// NULL` names the partial index's condition. Cancelled rows are out
		// here, so they never take room under the cap.
		const rows = agents.length
			? (
					await dbQuery<Row>(
						`SELECT to_id, state, attempts, created_at, started_at, finished_at, usage_json, requeues
						 FROM agent_messages INDEXED BY idx_agent_messages_finished
						 WHERE owner_user_id = ? AND finished_at IS NOT NULL AND finished_at >= ? AND finished_at <= ?
							AND state IN ('done', 'failed', 'uncertain') AND cancelled_at IS NULL
						 ORDER BY finished_at DESC LIMIT ?`,
						[ownerUserId, from, to, this.rowCap + 1],
					)
				).results
			: [];
		const truncated = rows.length > this.rowCap;
		if (truncated) rows.length = this.rowCap;
		// Cut: what the figures cover starts at the oldest row kept.
		const covered = truncated ? rows[rows.length - 1].finished_at : from;

		type Acc = {
			m: AgentMetrics;
			wait: number[];
			duration: number[];
			models: Map<string, TokenCounters>;
		};
		const acc = new Map<string, Acc>();
		for (const name of agents)
			acc.set(name, {
				m: {
					agent: name,
					finished: 0,
					failed: 0,
					uncertain: 0,
					waitMs: spread([]),
					durationMs: spread([]),
					busyMs: 0,
					tokens: { reported: 0, missing: 0 },
				},
				wait: [],
				duration: [],
				models: new Map(),
			});
		// Every local day from the range's first to today's, zeros included.
		const days = new Map<string, { finished: number; failed: number }>();
		if (window !== "24h") {
			const last = localDate(now, tz);
			for (let t = parseDbUtc(covered).getTime(); ; t += DAY_MS) {
				const d = localDate(t, tz);
				days.set(d, { finished: 0, failed: 0 });
				if (d >= last) break;
			}
		}
		for (const r of rows) {
			const a = acc.get(r.to_id);
			if (!a) continue;
			const finishedAt = parseDbUtc(r.finished_at, "agent_messages.finished_at").getTime();
			a.m.finished++;
			// Interruptions: the one it may still be in plus every one the person
			// requeued (v43) — a requeued run that then finished is no longer
			// `uncertain`, and would otherwise vanish from the count.
			const interrupted = (r.state === "uncertain" ? 1 : 0) + r.requeues;
			if (r.state === "failed") a.m.failed++;
			a.m.uncertain += interrupted;
			const day = days.get(localDate(finishedAt, tz));
			if (day) {
				day.finished++;
				day.failed += (r.state === "failed" ? 1 : 0) + interrupted;
			}
			if (r.started_at) {
				const started = parseDbUtc(r.started_at, "agent_messages.started_at").getTime();
				if (r.attempts === 1)
					a.wait.push(started - parseDbUtc(r.created_at, "agent_messages.created_at").getTime());
				// An interrupted run's end is when the interruption was DETECTED (a
				// runner or backend restart), not when it stopped: with the container
				// or the backend down, hours that nobody worked. Out of the duration
				// and the busy time; it is counted as interrupted.
				if (r.state !== "uncertain") a.duration.push(finishedAt - started);
			}
			const models = r.usage_json ? modelUsageOf(r.usage_json) : null;
			if (!models) {
				a.m.tokens.missing++;
				continue;
			}
			a.m.tokens.reported++;
			const total: Counts = {};
			for (const [model, counts] of models) {
				const into = a.models.get(model) ?? {};
				addMessage(into, counts);
				a.models.set(model, into);
				for (const k of COUNTERS) {
					const v = counts[k];
					if (v !== undefined) total[k] = (total[k] ?? 0) + v;
				}
			}
			addMessage(a.m.tokens, total);
		}
		const perDay = [...days].map(([date, d]) => ({ date, ...d }));
		return {
			window,
			from: covered,
			to,
			truncated,
			agents: [...acc.values()].map((a) => ({
				...a.m,
				waitMs: spread(a.wait),
				durationMs: spread(a.duration),
				busyMs: a.duration.reduce((s, d) => s + d, 0),
				tokens: {
					...a.m.tokens,
					...(a.models.size
						? {
								byModel: [...a.models]
									.map(([model, t]) => ({ model, ...t }))
									.sort((x, y) => x.model.localeCompare(y.model)),
							}
						: {}),
				},
			})),
			...(window === "24h" ? {} : { days: perDay }),
		};
	}
}
