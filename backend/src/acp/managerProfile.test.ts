import { describe, expect, it } from "vitest";
import {
	DEFAULT_MANAGER_HUE,
	DEFAULT_MANAGER_PROFILE,
	displayNameOf,
	nameKey,
	profileConflict,
	profilePatchOf,
	timezoneOf,
} from "./managerProfile.js";

const ok = (v: unknown, others: string[] = []) => displayNameOf(v, others);

describe("display name (spec-8b1a §1)", () => {
	it("takes 1–32 characters, NFC and trimmed; counts characters, not UTF-16 units", () => {
		expect(ok("Ada")).toEqual({ value: "Ada" });
		expect(ok("  Ada Lovelace  ")).toEqual({ value: "Ada Lovelace" });
		// «é» as e + combining acute is stored precomposed.
		expect(ok("José")).toEqual({ value: "José" });
		expect(ok("a".repeat(32))).toEqual({ value: "a".repeat(32) });
		expect(ok("𝒜".repeat(32))).toEqual({ value: "𝒜".repeat(32) });
		for (const bad of ["", "   ", "a".repeat(33), "𝒜".repeat(33)])
			expect(ok(bad), JSON.stringify(bad)).toEqual({ error: "bad-display-name" });
	});

	it("refuses @, controls, format characters, line breaks, lone surrogates and non-strings", () => {
		for (const bad of [
			"@ada",
			"a@b",
			"Ada\nOtro",
			"Ada\r",
			"Ada\tB",
			"A\u0000da",
			"A​da",
			"A‮da",
			"A da",
			"A da",
			"A\ud800da",
			"---",
			42,
			null,
			undefined,
			["Ada"],
		])
			expect(ok(bad), JSON.stringify(bad)).toEqual({ error: "bad-display-name" });
	});

	it("refuses the reserved names in any case and with any separators", () => {
		for (const bad of [
			"owner",
			"OWNER",
			"O w n e r",
			"system",
			"All",
			"Persona",
			"vos",
			"Sistema",
			"Shared Terminal",
			"shared-terminal",
			"SharedTerminal",
			"shared_terminal.",
		])
			expect(ok(bad), bad).toEqual({ error: "display-name-reserved" });
		expect(ok("Sistemas")).toEqual({ value: "Sistemas" });
	});

	it("refuses another agent's name the same way, and takes the Manager's own default", () => {
		const others = ["dev-b", "architect"];
		expect(ok("Dev B", others)).toEqual({ error: "display-name-taken", agent: "dev-b" });
		expect(ok("devb", others)).toEqual({ error: "display-name-taken", agent: "dev-b" });
		expect(ok("Architect", others)).toEqual({ error: "display-name-taken", agent: "architect" });
		expect(ok("Manager", others)).toEqual({ value: "Manager" });
		expect(nameKey("Shared-Terminal")).toBe(nameKey("shared terminal"));
	});
});

describe("time zone", () => {
	it("takes IANA names in Intl's spelling; refuses offsets and unknown names", () => {
		expect(timezoneOf("UTC")).toBe("UTC");
		expect(timezoneOf("America/Montevideo")).toBe("America/Montevideo");
		expect(timezoneOf("europe/madrid")).toBe("Europe/Madrid");
		for (const bad of ["+03:00", "-0300", "Mars/Olympus", "", "UTC ", 3, null])
			expect(timezoneOf(bad), String(bad)).toBeNull();
	});
});

describe("PUT body", () => {
	const patch = (b: unknown) => profilePatchOf(b, ["dev-b"]);

	it("takes any subset of the fields, each validated", () => {
		expect(
			patch({
				displayName: " Ada ",
				hue: 0,
				style: "cercano",
				detail: "completo",
				initiative: "pregunta",
				instructions: "Hablame corto.\r\nSin emojis.",
				timezone: "America/Montevideo",
			}),
		).toEqual({
			patch: {
				displayName: "Ada",
				hue: 0,
				style: "cercano",
				detail: "completo",
				initiative: "pregunta",
				instructions: "Hablame corto.\nSin emojis.",
				timezone: "America/Montevideo",
			},
		});
		expect(patch({ hue: 359 })).toEqual({ patch: { hue: 359 } });
		expect(patch({ instructions: "" })).toEqual({ patch: { instructions: "" } });
	});

	it("refuses an empty or unknown body, and each wrong field by its own error", () => {
		for (const b of [null, [], "x", {}, { updatedAt: "x" }, { hue: 1, extra: 1 }])
			expect(patch(b), JSON.stringify(b)).toEqual({ error: "bad-profile" });
		const cases: Array<[unknown, string]> = [
			[{ displayName: "dev-b" }, "display-name-taken"],
			[{ hue: 360 }, "bad-hue"],
			[{ hue: -1 }, "bad-hue"],
			[{ hue: 1.5 }, "bad-hue"],
			[{ hue: "10" }, "bad-hue"],
			[{ style: "Directo" }, "bad-style"],
			[{ detail: "largo" }, "bad-detail"],
			[{ initiative: null }, "bad-initiative"],
			[{ instructions: "a".repeat(1501) }, "bad-instructions"],
			// 751 characters, 1 502 bytes.
			[{ instructions: "ñ".repeat(751) }, "bad-instructions"],
			// An emoji is 4 bytes: 376 of them, 1 504 bytes.
			[{ instructions: "🙂".repeat(376) }, "bad-instructions"],
			[{ instructions: "a\u0007b" }, "bad-instructions"],
			[{ instructions: 3 }, "bad-instructions"],
			[{ timezone: "+01:00" }, "bad-timezone"],
			// One wrong field and nothing else is taken.
			[{ hue: 10, style: "x" }, "bad-style"],
		];
		for (const [b, error] of cases)
			expect(patch(b), JSON.stringify(b)).toEqual(
				error === "display-name-taken" ? { error, agent: "dev-b" } : { error },
			);
		expect(patch({ instructions: "a".repeat(1500) })).toMatchObject({ patch: {} });
		expect(patch({ instructions: "ñ".repeat(750) })).toMatchObject({ patch: {} });
		expect(patch({ instructions: "🙂".repeat(375) })).toMatchObject({ patch: {} });
	});

	it("the default hue is the frontend's agentHue('manager')", () => {
		let h = 0;
		for (const c of "manager") h = (h * 31 + c.charCodeAt(0)) % 360;
		expect(DEFAULT_MANAGER_HUE).toBe(h);
	});
});

describe("8D fields (spec-8d §2–§3)", () => {
	const patch = (b: unknown) => profilePatchOf(b, []);

	it("the switch is off by default and the default digest sits outside the default quiet window", () => {
		expect(DEFAULT_MANAGER_PROFILE).toMatchObject({
			proactive: false,
			digestOn: false,
			digestTime: "08:00",
			digestDays: [1, 2, 3, 4, 5, 6, 7],
			digestCover: "",
			quietFrom: "22:00",
			quietTo: "08:00",
		});
		expect(
			profileConflict(DEFAULT_MANAGER_PROFILE, { digestOn: true, digestTime: "08:00" }),
		).toBeNull();
	});

	it("takes the switch, the digest rule and the quiet hours; days deduplicated and ascending", () => {
		expect(
			patch({
				proactive: true,
				digestOn: true,
				digestTime: "07:45",
				digestDays: [5, 1, 3, 1],
				digestCover: "Lo que me espera\r\ny lo de la noche",
				quietFrom: "23:00",
				quietTo: "07:00",
			}),
		).toEqual({
			patch: {
				proactive: true,
				digestOn: true,
				digestTime: "07:45",
				digestDays: [1, 3, 5],
				digestCover: "Lo que me espera\ny lo de la noche",
				quietFrom: "23:00",
				quietTo: "07:00",
			},
		});
		expect(patch({ digestTime: "00:00" })).toEqual({ patch: { digestTime: "00:00" } });
		expect(patch({ quietTo: "23:59" })).toEqual({ patch: { quietTo: "23:59" } });
		expect(patch({ digestCover: "a".repeat(500) })).toMatchObject({ patch: {} });
		// 250 «ñ» are 500 bytes.
		expect(patch({ digestCover: "ñ".repeat(250) })).toMatchObject({ patch: {} });
	});

	it("refuses each wrong field by its own error", () => {
		const cases: Array<[unknown, string]> = [
			[{ proactive: 1 }, "bad-proactive"],
			[{ proactive: "true" }, "bad-proactive"],
			[{ digestOn: null }, "bad-digest-on"],
			[{ digestTime: "8:00" }, "bad-digest-time"],
			[{ digestTime: "24:00" }, "bad-digest-time"],
			[{ digestTime: "08:60" }, "bad-digest-time"],
			[{ digestTime: "08:00:00" }, "bad-digest-time"],
			[{ digestTime: 800 }, "bad-digest-time"],
			[{ digestDays: [] }, "bad-digest-days"],
			[{ digestDays: [0] }, "bad-digest-days"],
			[{ digestDays: [8] }, "bad-digest-days"],
			[{ digestDays: [1.5] }, "bad-digest-days"],
			[{ digestDays: ["1"] }, "bad-digest-days"],
			[{ digestDays: "12345" }, "bad-digest-days"],
			[{ digestCover: "a".repeat(501) }, "bad-digest-cover"],
			[{ digestCover: "ñ".repeat(251) }, "bad-digest-cover"],
			[{ digestCover: "a\u0000b" }, "bad-digest-cover"],
			[{ digestCover: null }, "bad-digest-cover"],
			[{ quietFrom: "22" }, "bad-quiet-hours"],
			[{ quietTo: "25:00" }, "bad-quiet-hours"],
		];
		for (const [b, error] of cases) expect(patch(b), JSON.stringify(b)).toEqual({ error });
	});

	it("judges the digest against the quiet window on the profile as it would be saved", () => {
		const cur = DEFAULT_MANAGER_PROFILE;
		// The time alone, the window alone, or both: each against the other's value.
		expect(profileConflict(cur, { digestTime: "07:30" })).toEqual({
			error: "digest-in-quiet-hours",
		});
		expect(profileConflict(cur, { digestTime: "22:00" })).toEqual({
			error: "digest-in-quiet-hours",
		});
		expect(profileConflict(cur, { digestTime: "21:59" })).toBeNull();
		expect(profileConflict(cur, { quietTo: "09:00" })).toEqual({ error: "digest-in-quiet-hours" });
		expect(profileConflict(cur, { quietTo: "09:00", digestTime: "09:00" })).toBeNull();
		// A window within the day.
		expect(
			profileConflict(cur, { quietFrom: "12:00", quietTo: "14:00", digestTime: "13:00" }),
		).toEqual({
			error: "digest-in-quiet-hours",
		});
		// A window that starts where it ends.
		expect(profileConflict(cur, { quietFrom: "08:00" })).toEqual({ error: "bad-quiet-hours" });
		// Even with the digest off: turning it on later meets no rule it cannot keep.
		expect(profileConflict({ ...cur }, { digestOn: false, digestTime: "03:00" })).toEqual({
			error: "digest-in-quiet-hours",
		});
		// A save that touches none of the three times is not judged.
		expect(profileConflict(cur, { digestOn: true, digestDays: [1] })).toBeNull();
	});
});
