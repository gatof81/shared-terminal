import { describe, expect, it } from "vitest";
import { parseDbUtc } from "./dbTime.js";

describe("parseDbUtc", () => {
	it("treats a suffix-less timestamp as UTC, not local time", () => {
		// 2024-01-01 10:00:00 — SQLite's exact shape. Read as local time it
		// would only differ outside UTC: the suite runs with a non-UTC TZ
		// (vitest.config.ts), or this test could not see that mistake.
		const d = parseDbUtc("2024-01-01 10:00:00");
		expect(d.toISOString()).toBe("2024-01-01T10:00:00.000Z");
	});

	it("preserves an explicit Z suffix without doubling", () => {
		const d = parseDbUtc("2024-01-01T10:00:00Z");
		expect(d.toISOString()).toBe("2024-01-01T10:00:00.000Z");
	});

	it("preserves an explicit offset suffix", () => {
		const d = parseDbUtc("2024-01-01T10:00:00+00:00");
		expect(d.toISOString()).toBe("2024-01-01T10:00:00.000Z");
	});

	it("throws on garbage input", () => {
		expect(() => parseDbUtc("not-a-date")).toThrow(/database: unparseable timestamp/);
	});

	it("includes the caller-supplied context in the error", () => {
		expect(() => parseDbUtc("not-a-date", "templates")).toThrow(/templates: unparseable timestamp/);
	});
});
