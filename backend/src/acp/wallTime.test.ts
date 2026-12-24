import { describe, expect, it } from "vitest";
import { inQuietWindow, localTime, nextWallTime, wallToInstant } from "./wallTime.js";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const ALL = [1, 2, 3, 4, 5, 6, 7];

describe("wall time to instant (spec-8d §4)", () => {
	it("UTC: the wall time is the instant", () => {
		expect(iso(wallToInstant({ year: 2026, month: 12, day: 25 }, "08:00", "UTC"))).toBe(
			"2026-12-25T08:00:00.000Z",
		);
	});

	it("no change (Buenos Aires, no daylight saving): 08:00 is 11:00Z and reads back as 08:00", () => {
		const t = wallToInstant(
			{ year: 2026, month: 12, day: 25 },
			"08:00",
			"America/Argentina/Buenos_Aires",
		);
		expect(iso(t)).toBe("2026-12-25T11:00:00.000Z");
		expect(localTime(t, "America/Argentina/Buenos_Aires")).toMatchObject({
			hour: 8,
			minute: 0,
			weekday: 5,
		});
	});

	it("across a change (Madrid, 27-03 and 28-03): 07:00Z then 06:00Z, both 08:00 local", () => {
		const tz = "Europe/Madrid";
		const a = wallToInstant({ year: 2027, month: 3, day: 27 }, "08:00", tz);
		const b = wallToInstant({ year: 2027, month: 3, day: 28 }, "08:00", tz);
		expect([iso(a), iso(b)]).toEqual(["2027-03-27T07:00:00.000Z", "2027-03-28T06:00:00.000Z"]);
		for (const t of [a, b]) expect(localTime(t, tz)).toMatchObject({ hour: 8, minute: 0 });
	});

	it("the gap (Madrid 28-03 02:30 does not exist): forward by the gap, 03:30 local — never back to 01:30", () => {
		const tz = "Europe/Madrid";
		const t = wallToInstant({ year: 2027, month: 3, day: 28 }, "02:30", tz);
		expect(iso(t)).toBe("2027-03-28T01:30:00.000Z");
		expect(localTime(t, tz)).toMatchObject({ hour: 3, minute: 30 });
		// The edges of the gap: 02:00 is 03:00; 03:00 itself exists.
		expect(iso(wallToInstant({ year: 2027, month: 3, day: 28 }, "02:00", tz))).toBe(
			"2027-03-28T01:00:00.000Z",
		);
		expect(iso(wallToInstant({ year: 2027, month: 3, day: 28 }, "03:00", tz))).toBe(
			"2027-03-28T01:00:00.000Z",
		);
	});

	it("the repeated hour (Madrid 31-10 02:30, New York 07-11 01:30): the first of the two", () => {
		expect(iso(wallToInstant({ year: 2027, month: 10, day: 31 }, "02:30", "Europe/Madrid"))).toBe(
			"2027-10-31T00:30:00.000Z",
		);
		expect(iso(wallToInstant({ year: 2027, month: 11, day: 7 }, "01:30", "America/New_York"))).toBe(
			"2027-11-07T05:30:00.000Z",
		);
	});

	it("a zone with a half-hour offset and a change (Adelaide)", () => {
		expect(
			iso(wallToInstant({ year: 2026, month: 12, day: 25 }, "08:00", "Australia/Adelaide")),
		).toBe("2026-12-24T21:30:00.000Z");
	});
});

describe("next wall time", () => {
	const tz = "America/Argentina/Buenos_Aires";

	it("today when it is still ahead, tomorrow when it passed or is now", () => {
		expect(iso(nextWallTime(at("2026-12-24T10:00:00Z"), "08:00", ALL, tz))).toBe(
			"2026-12-24T11:00:00.000Z",
		);
		expect(iso(nextWallTime(at("2026-12-24T11:00:00Z"), "08:00", ALL, tz))).toBe(
			"2026-12-25T11:00:00.000Z",
		);
	});

	it("the local date counts, not UTC's: 23:30 local is already the next UTC day", () => {
		// 2026-12-25T02:30Z is Thursday 24-12 23:30 in Buenos Aires.
		expect(iso(nextWallTime(at("2026-12-25T02:30:00Z"), "23:45", ALL, tz))).toBe(
			"2026-12-25T02:45:00.000Z",
		);
	});

	it("only on the chosen days: Monday to Friday skips the weekend, one day is weekly", () => {
		// Friday 25-12 after 08:00 → Monday 28-12.
		expect(iso(nextWallTime(at("2026-12-25T12:00:00Z"), "08:00", [1, 2, 3, 4, 5], tz))).toBe(
			"2026-12-28T11:00:00.000Z",
		);
		// Mondays only, asked on a Monday after the hour → a week later.
		expect(iso(nextWallTime(at("2026-12-28T12:00:00Z"), "08:00", [1], tz))).toBe(
			"2027-01-04T11:00:00.000Z",
		);
		expect(nextWallTime(at("2026-12-28T12:00:00Z"), "08:00", [], tz)).toBeNull();
	});

	it("a repeated hour rings once: after the first 01:30 comes the next day's", () => {
		const ny = "America/New_York";
		const first = nextWallTime(at("2027-11-07T00:00:00Z"), "01:30", ALL, ny);
		expect(iso(first)).toBe("2027-11-07T05:30:00.000Z");
		expect(iso(nextWallTime(first as number, "01:30", ALL, ny))).toBe("2027-11-08T06:30:00.000Z");
	});

	it("keeps the wall time across the change: 08:00 in Madrid before and after", () => {
		const m = "Europe/Madrid";
		const a = nextWallTime(at("2027-03-27T12:00:00Z"), "08:00", ALL, m);
		expect(iso(a)).toBe("2027-03-28T06:00:00.000Z");
	});
});

describe("quiet window", () => {
	it("[from, to): crossing midnight by default, and within a day", () => {
		for (const t of ["22:00", "23:59", "00:00", "07:59"])
			expect(inQuietWindow(t, "22:00", "08:00"), t).toBe(true);
		for (const t of ["08:00", "12:00", "21:59"])
			expect(inQuietWindow(t, "22:00", "08:00"), t).toBe(false);
		expect(inQuietWindow("13:30", "13:00", "14:00")).toBe(true);
		expect(inQuietWindow("14:00", "13:00", "14:00")).toBe(false);
		expect(inQuietWindow("12:59", "13:00", "14:00")).toBe(false);
	});
});
