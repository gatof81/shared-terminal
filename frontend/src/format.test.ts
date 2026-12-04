import { describe, expect, it } from "vitest";
import { clockTime, libraryDate } from "./format.js";

describe("the app's one date (#168)", () => {
	it("is 24 h and day + month, whatever the locale", () => {
		const d = new Date(2026, 11, 2, 9, 5);
		expect(clockTime(d)).toBe("09:05");
		expect(libraryDate(d)).toBe("2 dic 09:05");
		expect(libraryDate(d.toISOString(), false)).toBe("2 dic");
		expect(libraryDate("nope")).toBe("");
	});
});
