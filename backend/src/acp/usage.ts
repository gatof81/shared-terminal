/**
 * Token usage of a run (#142, spec #936 §1): what claude-agent-acp answered
 * to each `session/prompt` of the message — the response's `usage` and its
 * `_meta.quota` — kept as the adapter sent it, one entry per prompt (the
 * message's own, plus the `[st-check]` one when the runner asked about open
 * tasks). Each entry is that turn's alone: the adapter resets its tally when
 * a turn starts, so entries never overlap.
 *
 * Deliberately nothing else: no money (`usage_update.cost`), no subscription
 * limits (`_claude/rateLimit`), no context-window occupancy, no estimate. A
 * counter the adapter did not send is absent, never 0; a run with no answer
 * (interrupted, released) stores NULL.
 *
 * Each entry also carries the effort the turn ran with (#984), as the
 * adapter reported its current level: a level string, or null when the
 * model offers none. Kept only beside counters: an entry with nothing
 * counted is still no entry.
 *
 * The runner is trusted with its own message only, so its body is rebuilt
 * here from the known keys: counters must be non-negative safe integers and
 * a model id a short plain string; anything else is dropped, not stored.
 */

const USAGE_KEYS = [
	"inputTokens",
	"outputTokens",
	"cachedReadTokens",
	"cachedWriteTokens",
	"totalTokens",
] as const;
const QUOTA_KEYS = [
	"totalTokens",
	"inputTokens",
	"cachedInputTokens",
	"cachedWriteTokens",
	"outputTokens",
	"reasoningOutputTokens",
] as const;
const MAX_ENTRIES = 8;
const MAX_MODELS = 16;
const MODEL_RE = /^[A-Za-z0-9._:@/[\]-]{1,128}$/;
// The shape of agents.ts `effortOf` (a level the adapter names; "default" included).
const EFFORT_RE = /^[a-z][a-z0-9_-]{0,31}$/;

type Counters = Record<string, number>;
export interface UsageEntry {
	usage?: Counters;
	quota?: { token_count?: Counters; model_usage?: { model: string; token_count: Counters }[] };
	effort?: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

function counters(v: unknown, keys: readonly string[]): Counters | undefined {
	if (!isObj(v)) return undefined;
	const out: Counters = {};
	for (const k of keys) {
		const n = v[k];
		if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) out[k] = n;
	}
	return Object.keys(out).length ? out : undefined;
}

function entry(v: unknown): UsageEntry | null {
	if (!isObj(v)) return null;
	const out: UsageEntry = {};
	const usage = counters(v.usage, USAGE_KEYS);
	if (usage) out.usage = usage;
	if (isObj(v.quota)) {
		const quota: NonNullable<UsageEntry["quota"]> = {};
		const total = counters(v.quota.token_count, QUOTA_KEYS);
		if (total) quota.token_count = total;
		if (Array.isArray(v.quota.model_usage)) {
			const models = v.quota.model_usage
				.slice(0, MAX_MODELS)
				.flatMap((m) =>
					isObj(m) && typeof m.model === "string" && MODEL_RE.test(m.model)
						? [{ model: m.model, token_count: counters(m.token_count, QUOTA_KEYS) }]
						: [],
				)
				.filter((m): m is { model: string; token_count: Counters } => !!m.token_count);
			if (models.length) quota.model_usage = models;
		}
		if (Object.keys(quota).length) out.quota = quota;
	}
	if (!Object.keys(out).length) return null;
	if (v.effort === null || (typeof v.effort === "string" && EFFORT_RE.test(v.effort)))
		out.effort = v.effort;
	return out;
}

/** The runner's `usage` as the JSON stored in `agent_messages.usage_json`, or null. */
export function usageJson(raw: unknown): string | null {
	if (!Array.isArray(raw)) return null;
	const entries = raw
		.slice(0, MAX_ENTRIES)
		.map(entry)
		.filter((e): e is UsageEntry => e !== null);
	return entries.length ? JSON.stringify(entries) : null;
}
