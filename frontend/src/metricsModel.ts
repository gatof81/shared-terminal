// metricsModel.ts — the metrics page's words and numbers (#148, r4-design
// §3.2), pure: no DOM, no state. A count of 0 is a fact («0»); a time with
// no samples is «sin dato» (null), never 0; units always; tokens never get a
// total, a cost or a limit.

import type { AcpMetrics, MetricSpread, MetricSum, MetricTokens } from "./api.js";

export type MetricsRow = AcpMetrics["agents"][number];

/** Under this many messages a median and a max say «pocos datos». */
export const FEW = 5;

const nf1 = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

/** A number never parts from its unit at a line break (U+00A0). */
const NB = "\u00a0";

/** What a token count is and is not: Métricas' note, and a goal's Balance's (I-16). */
export const TOKENS_NOTE =
	"Tokens procesados: lo que informó el adaptador de cada agente por turno. No es el límite de tu suscripción, ni un costo, ni la ocupación del contexto. «Sin dato» = el adaptador no lo informó; nunca se cuenta como 0.";

/** «0,4 s», «12 s», «4 min», «1 h 52 min», «3 d 2 h» (each number bound to its unit). */
export function duration(ms: number): string {
	const s = ms / 1000;
	if (s < 10) return `${nf1.format(s)}${NB}s`;
	if (s < 60) return `${Math.round(s)}${NB}s`;
	const min = Math.round(s / 60);
	if (min < 60) return `${min}${NB}min`;
	const h = Math.floor(min / 60);
	const rest = min % 60;
	if (h < 24) return rest ? `${h}${NB}h ${rest}${NB}min` : `${h}${NB}h`;
	const d = Math.floor(h / 24);
	return h % 24 ? `${d}${NB}d ${h % 24}${NB}h` : `${d}${NB}d`;
}

/** «950», «8,2 k», «410 k», «8,2 M», «120 M» (es-AR). */
export function tokens(n: number): string {
	if (n < 1000) return nf0.format(n);
	if (n < 10_000) return `${nf1.format(n / 1000)}${NB}k`;
	if (n < 1_000_000) return `${nf0.format(n / 1000)}${NB}k`;
	if (n < 100_000_000) return `${nf1.format(n / 1_000_000)}${NB}M`;
	return `${nf0.format(n / 1_000_000)}${NB}M`;
}

/** A spread's median, or null (sin dato). */
export function median(s: MetricSpread): number | null {
	return s.n > 0 ? s.p50 : null;
}

/** «pocos datos» applies (some samples, fewer than FEW). */
export function few(s: MetricSpread): boolean {
	return s.n > 0 && s.n < FEW;
}

export interface TokenLine {
	/** «8,2 M · 410 k» (entrada · salida), null = sin dato. */
	main: string | null;
	/** «caché 50 M leída · 2 M escrita», null when neither was reported. */
	cache: string | null;
	/** «en 180 de 186 mensajes» when not every message reported. */
	partial: string | null;
}

function part(s: MetricSum | undefined): string {
	return s ? tokens(s.sum) : "sin dato";
}

/** What the tokens cell says (each counter with its own `n`, never completed). */
export function tokenLine(t: MetricTokens & { reported: number; missing: number }): TokenLine {
	const main = t.input || t.output ? `${part(t.input)} · ${part(t.output)}` : null;
	const cacheParts: string[] = [];
	if (t.cacheRead) cacheParts.push(`${tokens(t.cacheRead.sum)} leída`);
	if (t.cacheWrite) cacheParts.push(`${tokens(t.cacheWrite.sum)} escrita`);
	const cache = cacheParts.length ? `caché ${cacheParts.join(" · ")}` : null;
	const all = t.reported + t.missing;
	const partial =
		main !== null && t.missing > 0
			? `en ${t.reported} de ${all} ${all === 1 ? "mensaje" : "mensajes"}`
			: null;
	return { main, cache, partial };
}

/** A model's line: «entrada 6,1 M · salida 300 k · caché 50 M leída · 2 M escrita». */
export function modelLine(m: MetricTokens): string {
	// Every counter is said; a missing one as «sin dato» after its label
	// (never read as 0); the whole cache missing is said once.
	const t = (v: MetricSum | undefined) => (v ? tokens(v.sum) : "sin dato");
	const cache =
		!m.cacheRead && !m.cacheWrite
			? "caché sin dato"
			: `caché ${m.cacheRead ? `${tokens(m.cacheRead.sum)} leída` : "leída sin dato"} · ${m.cacheWrite ? `${tokens(m.cacheWrite.sum)} escrita` : "escrita sin dato"}`;
	return `entrada ${t(m.input)} · salida ${t(m.output)} · ${cache}`;
}

/** The models by input, largest first; the button only with two or more. */
export function models(r: MetricsRow): Array<{ model: string } & MetricTokens> {
	return [...(r.tokens.byModel ?? [])].sort(
		(a, b) => (b.input?.sum ?? -1) - (a.input?.sum ?? -1) || a.model.localeCompare(b.model),
	);
}

export type SortKey = "agent" | "finished" | "errors" | "wait" | "duration" | "busy" | "tokens";

function value(r: MetricsRow, k: SortKey): number | string | null {
	switch (k) {
		case "agent":
			return r.agent;
		case "finished":
			return r.finished;
		case "errors":
			return r.failed + r.uncertain;
		case "wait":
			return median(r.waitMs);
		case "duration":
			return median(r.durationMs);
		case "busy":
			return r.busyMs;
		case "tokens": {
			const t = r.tokens;
			return t.input || t.output ? (t.input?.sum ?? 0) + (t.output?.sum ?? 0) : null;
		}
	}
}

/**
 * The rows by `key`; «sin dato» always last whatever the direction (its
 * absence is a fact, not the smallest value); ties by name.
 */
export function sortRows(
	rows: readonly MetricsRow[],
	key: SortKey,
	dir: "asc" | "desc",
): MetricsRow[] {
	const sign = dir === "asc" ? 1 : -1;
	return [...rows].sort((a, b) => {
		const va = value(a, key);
		const vb = value(b, key);
		if (va === null && vb !== null) return 1;
		if (vb === null && va !== null) return -1;
		if (va !== null && vb !== null && va !== vb)
			return (typeof va === "string" ? va.localeCompare(vb as string) : va - (vb as number)) * sign;
		return a.agent.localeCompare(b.agent);
	});
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** «27 nov» from `YYYY-MM-DD` (already the browser's day: no zone math). */
export function dayLabel(date: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!m) return date;
	return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ""}`;
}

export const PERIOD_WORDS: Record<AcpMetrics["window"], { label: string; last: string }> = {
	"24h": { label: "24 h", last: "las últimas 24 h" },
	"7d": { label: "7 días", last: "los últimos 7 días" },
	"30d": { label: "30 días", last: "los últimos 30 días" },
};
