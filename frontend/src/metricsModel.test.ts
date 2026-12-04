import { describe, expect, it } from "vitest";
import {
	dayLabel,
	duration,
	type MetricsRow,
	median,
	modelLine,
	models,
	sortRows,
	tokenLine,
	tokens,
} from "./metricsModel.js";

const row = (agent: string, over: Partial<MetricsRow> = {}): MetricsRow => ({
	agent,
	finished: 0,
	failed: 0,
	uncertain: 0,
	waitMs: { n: 0, p50: null, max: null },
	durationMs: { n: 0, p50: null, max: null },
	busyMs: 0,
	tokens: { reported: 0, missing: 0 },
	...over,
});

describe("metricsModel", () => {
	it("says times with their unit", () => {
		expect(duration(400)).toBe("0,4\u00a0s");
		expect(duration(12_300)).toBe("12\u00a0s");
		expect(duration(4 * 60_000)).toBe("4\u00a0min");
		expect(duration(112 * 60_000)).toBe("1\u00a0h 52\u00a0min");
		expect(duration(26 * 3_600_000)).toBe("1\u00a0d 2\u00a0h");
	});

	it("says tokens with k and M, es-AR", () => {
		expect(tokens(950)).toBe("950");
		expect(tokens(8_200)).toBe("8,2\u00a0k");
		expect(tokens(410_000)).toBe("410\u00a0k");
		expect(tokens(8_200_000)).toBe("8,2\u00a0M");
		expect(tokens(120_000_000)).toBe("120\u00a0M");
	});

	it("a time with no samples is no data, never 0", () => {
		expect(median({ n: 0, p50: null, max: null })).toBeNull();
		expect(median({ n: 3, p50: 0, max: 10 })).toBe(0);
	});

	it("tokens: no usage ⇒ no data; partial ⇒ «en X de Y»; each counter on its own", () => {
		expect(tokenLine({ reported: 0, missing: 4 }).main).toBeNull();
		const t = tokenLine({
			reported: 180,
			missing: 6,
			input: { sum: 8_200_000, n: 180 },
			output: { sum: 410_000, n: 180 },
			cacheRead: { sum: 50_000_000, n: 180 },
		});
		expect(t).toEqual({
			main: "8,2\u00a0M · 410\u00a0k",
			cache: "caché 50\u00a0M leída",
			partial: "en 180 de 186 mensajes",
		});
		expect(tokenLine({ reported: 2, missing: 0, input: { sum: 10, n: 2 } }).main).toBe(
			"10 · sin dato",
		);
	});

	it("models by input, largest first", () => {
		const r = row("a", {
			tokens: {
				reported: 1,
				missing: 0,
				byModel: [
					{ model: "haiku", input: { sum: 5, n: 1 } },
					{ model: "opus", input: { sum: 50, n: 1 } },
				],
			},
		});
		expect(models(r).map((m) => m.model)).toEqual(["opus", "haiku"]);
	});

	it("sorts with «sin dato» last in both directions", () => {
		const rows = [
			row("b", { durationMs: { n: 2, p50: 100, max: 100 } }),
			row("a"),
			row("c", { durationMs: { n: 2, p50: 50, max: 60 } }),
		];
		expect(sortRows(rows, "duration", "desc").map((r) => r.agent)).toEqual(["b", "c", "a"]);
		expect(sortRows(rows, "duration", "asc").map((r) => r.agent)).toEqual(["c", "b", "a"]);
		expect(sortRows(rows, "agent", "asc").map((r) => r.agent)).toEqual(["a", "b", "c"]);
	});

	it("a model's line says each missing counter after its label", () => {
		expect(modelLine({ input: { sum: 2_100_000, n: 1 } })).toBe(
			"entrada 2,1\u00a0M · salida sin dato · caché sin dato",
		);
		expect(modelLine({ cacheRead: { sum: 50_000_000, n: 1 } })).toBe(
			"entrada sin dato · salida sin dato · caché 50\u00a0M leída · escrita sin dato",
		);
	});

	it("a day's label", () => {
		expect(dayLabel("2026-11-27")).toBe("27 nov");
	});
});
