import { describe, expect, it } from "vitest";
import {
	askedOn,
	byteLength,
	daysChoice,
	daysText,
	heldReasonText,
	inQuiet,
	localParts,
	longWhen,
	managerOrigin,
	ruleSentence,
	snoozeOptions,
	todayText,
	whenText,
} from "./noticesModel.js";

const AR = "America/Argentina/Buenos_Aires";
// Friday 25-12-2026, 09:00 in Buenos Aires (UTC−3).
const NOW = Date.parse("2026-12-25T12:00:00Z");

describe("dates in the profile's zone", () => {
	it("reads the wall clock of the zone, not the device's", () => {
		expect(localParts(NOW, AR)).toMatchObject({ day: 25, month: 12, hour: 9, minute: 0 });
		expect(localParts(NOW, "Asia/Tokyo")).toMatchObject({ day: 25, hour: 21 });
	});
	it("says today, yesterday or the date", () => {
		expect(whenText("2026-12-25T11:00:00Z", AR, NOW)).toBe("hoy 08:00");
		expect(whenText("2026-12-24T11:00:00Z", AR, NOW)).toBe("ayer 08:00");
		expect(whenText("2026-12-23T11:00:00Z", AR, NOW)).toBe("mié 23-12, 08:00");
	});
	it("words the pause and the day it was asked", () => {
		expect(longWhen("2026-12-27T00:05:00Z", AR)).toBe("sábado 26-12, 21:05");
		expect(askedOn("2026-12-21T15:00:00Z", AR)).toBe("el lunes 21-12");
	});
});

describe("Posponer", () => {
	it("offers the hour later, tomorrow and the next Monday, each with its result", () => {
		const o = snoozeOptions(AR, NOW);
		expect(o.map((x) => `${x.label} · ${x.hint}`)).toEqual([
			"En 1 hora · 10:00",
			"Mañana · sáb 09:00",
			"El lunes · 28-12, 09:00",
		]);
		expect(o.map((x) => x.at)).toEqual([
			"2026-12-25T10:00",
			"2026-12-26T09:00",
			"2026-12-28T09:00",
		]);
	});
	it("on a Sunday «El lunes» is not tomorrow", () => {
		const sunday = Date.parse("2026-12-27T12:00:00Z");
		const o = snoozeOptions(AR, sunday);
		expect(o[1]!.at).toBe("2026-12-28T09:00");
		expect(o[2]!.at).toBe("2027-01-04T09:00");
	});
});

describe("the digest's rule", () => {
	it("names the days as the adenda says", () => {
		expect(daysText([1, 2, 3, 4, 5, 6, 7])).toBe("todos los días");
		expect(daysText([1, 2, 3, 4, 5])).toBe("lun a vie");
		expect(daysText([6, 7])).toBe("sáb y dom");
		expect(daysText([5])).toBe("los viernes");
		expect(daysText([6])).toBe("los sábados");
		expect(daysText([1, 3, 5])).toBe("lun, mié y vie");
	});
	it("summarises the rule in a sentence", () => {
		expect(ruleSentence([1, 3, 5], "08:00")).toBe("Lunes, miércoles y viernes a las 08:00.");
		expect(ruleSentence([1, 2, 3, 4, 5, 6, 7], "07:30")).toBe("Todos los días a las 07:30.");
		expect(ruleSentence([1, 2, 3, 4, 5], "08:00")).toBe("De lunes a viernes a las 08:00.");
		expect(ruleSentence([5], "17:00")).toBe("Los viernes a las 17:00.");
	});
	it("picks the segment", () => {
		expect(daysChoice([7, 1, 2, 3, 4, 5, 6])).toBe("all");
		expect(daysChoice([1, 2, 3, 4, 5])).toBe("week");
		expect(daysChoice([2])).toBe("pick");
	});
	it("mirrors the backend's quiet window", () => {
		expect(inQuiet("07:30", "22:00", "08:00")).toBe(true);
		expect(inQuiet("08:00", "22:00", "08:00")).toBe(false);
		expect(inQuiet("22:00", "22:00", "08:00")).toBe(true);
		expect(inQuiet("13:00", "12:00", "14:00")).toBe(true);
		expect(inQuiet("14:00", "12:00", "14:00")).toBe(false);
	});
	it("counts «qué cubrir» in bytes, as the backend", () => {
		expect(byteLength("ñ")).toBe(2);
	});
});

describe("No corrió and Hoy", () => {
	it("words each reason from its code", () => {
		expect(heldReasonText("session-stopped", "Ada")).toBe("la sesión de Ada estaba detenida");
		expect(heldReasonText("login-needed", "Ada")).toBe("Ada no tenía la cuenta conectada");
		expect(heldReasonText("activation-cap", "Ada")).toBe(
			"hoy Ada ya usó 6 de 6 activaciones propias",
		);
	});
	it("says the token cap only once reached", () => {
		const t = { activations: 2, activationsMax: 6, tokensCapReached: false };
		expect(todayText(t)).toBe("Usó 2 de 6 activaciones propias. Se renuevan a las 00:00.");
		expect(todayText({ ...t, tokensCapReached: true })).toBe(
			"Usó 2 de 6 activaciones propias y llegó al tope de consumo de hoy. Se renuevan a las 00:00.",
		);
	});
});

describe("managerOrigin", () => {
	const sys = (o: unknown) => ({ from_id: "system", wait_json: JSON.stringify(o) });
	it("reads a reminder, a quiet line, a held block and a run from the structured field", () => {
		expect(
			managerOrigin(
				sys({ kind: "at", text: "Decidir", at: "a", dueAt: "b", late: true, askedIn: 7 }),
			),
		).toEqual({ kind: "reminder", text: "Decidir", at: "a", dueAt: "b", late: true, askedIn: 7 });
		expect(managerOrigin(sys({ kind: "digest", outcome: "quiet", time: "08:00" }))).toEqual({
			kind: "digest-quiet",
			time: "08:00",
		});
		expect(
			managerOrigin(
				sys({ kind: "digest", outcome: "held", time: "08:00", reason: "token-cap", coveredBy: 9 }),
			),
		).toEqual({
			kind: "digest-held",
			time: "08:00",
			reason: "token-cap",
			coveredBy: 9,
			ranBy: null,
		});
		expect(managerOrigin(sys({ kind: "digest", trigger: "manual", at: "x" }))).toMatchObject({
			kind: "digest-run",
			trigger: "manual",
		});
	});
	it("ignores what is not the system's or not 8D's", () => {
		expect(managerOrigin({ from_id: "owner", wait_json: '{"kind":"at"}' })).toBeNull();
		expect(managerOrigin(sys({ kind: "pr" }))).toBeNull();
		expect(managerOrigin({ from_id: "system", wait_json: "{" })).toBeNull();
	});
});
