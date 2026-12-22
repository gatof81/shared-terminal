import { describe, expect, it } from "vitest";
import { usageJson } from "./usage.js";

describe("usageJson (#142)", () => {
	it("keeps the adapter's counters and models as sent, one entry per prompt", () => {
		const turn = {
			usage: {
				inputTokens: 2,
				outputTokens: 8,
				cachedReadTokens: 14501,
				cachedWriteTokens: 14769,
				totalTokens: 29280,
			},
			quota: {
				token_count: {
					totalTokens: 29280,
					inputTokens: 2,
					cachedInputTokens: 14501,
					cachedWriteTokens: 14769,
					outputTokens: 8,
					reasoningOutputTokens: 0,
				},
				model_usage: [
					{
						model: "claude-haiku-5-5",
						token_count: { totalTokens: 1195, inputTokens: 1174, outputTokens: 21 },
					},
				],
			},
		};
		expect(JSON.parse(usageJson([turn, turn]) ?? "")).toEqual([turn, turn]);
	});

	it("drops what is not a counter or a model, never stores a guess", () => {
		const out = usageJson([
			{
				usage: {
					inputTokens: 1.5,
					outputTokens: -1,
					totalTokens: "9",
					cachedReadTokens: 3,
					extra: 1,
				},
				quota: {
					model_usage: [
						{ model: "bad model id", token_count: { inputTokens: 1 } },
						{ model: "m", token_count: {} },
					],
				},
				cost: { amount: 1, currency: "USD" },
			},
		]);
		expect(JSON.parse(out ?? "")).toEqual([{ usage: { cachedReadTokens: 3 } }]);
	});

	it("keeps the effort the turn ran with beside its counters (#984)", () => {
		const counted = { quota: { model_usage: [{ model: "m", token_count: { outputTokens: 3 } }] } };
		expect(JSON.parse(usageJson([{ ...counted, effort: "xhigh" }]) ?? "")).toEqual([
			{ ...counted, effort: "xhigh" },
		]);
		// null = the model offers no effort; absent = a runner that did not say.
		expect(JSON.parse(usageJson([{ ...counted, effort: null }]) ?? "")).toEqual([
			{ ...counted, effort: null },
		]);
		expect(JSON.parse(usageJson([{ ...counted, effort: "Not A Level" }]) ?? "")).toEqual([counted]);
		expect(JSON.parse(usageJson([{ ...counted, effort: 3 }]) ?? "")).toEqual([counted]);
		// An effort alone is no usage.
		expect(usageJson([{ usage: null, quota: null, effort: "high" }])).toBeNull();
	});

	it("nothing reported is NULL", () => {
		expect(usageJson(undefined)).toBeNull();
		expect(usageJson(null)).toBeNull();
		expect(usageJson({ usage: { inputTokens: 1 } })).toBeNull();
		expect(usageJson([{ usage: null, quota: null }])).toBeNull();
		expect(usageJson([])).toBeNull();
	});
});
