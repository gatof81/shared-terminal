import { describe, expect, it } from "vitest";
import { clockTime, libraryDate, listTime } from "./format.js";

describe("the app's one date (#168)", () => {
	it("is 24 h and day + month, whatever the locale", () => {
		const d = new Date(2026, 11, 2, 9, 5);
		expect(clockTime(d)).toBe("09:05");
		expect(libraryDate(d)).toBe("2 dic 09:05");
		expect(libraryDate(d.toISOString(), false)).toBe("2 dic");
		expect(libraryDate("nope")).toBe("");
	});
});

describe("a list's time (CMP-11)", () => {
	// Sunday 6 Dec 2026, 10:30 local.
	const now = new Date(2026, 11, 6, 10, 30);
	it("today: the clock; yesterday: «ayer», by calendar day", () => {
		expect(listTime(new Date(2026, 11, 6, 0, 5), now)).toBe("00:05");
		expect(listTime(new Date(2026, 11, 5, 23, 59), now)).toBe("ayer");
		expect(listTime(new Date(2026, 11, 5, 0, 0), now)).toBe("ayer");
	});
	it("within the week: the weekday; past it: day and month", () => {
		expect(listTime(new Date(2026, 11, 4, 9, 0), now)).toBe("vie");
		expect(listTime(new Date(2026, 10, 30, 9, 0), now)).toBe("lun");
		expect(listTime(new Date(2026, 10, 29, 9, 0), now)).toBe("29 nov");
	});
	it("another year says it; a time ahead of the clock is today's", () => {
		expect(listTime(new Date(2025, 11, 2), now)).toBe("2 dic 2025");
		expect(listTime(new Date(2026, 11, 6, 11, 0), now)).toBe("11:00");
		expect(listTime("not a date", now)).toBe("");
	});
});
