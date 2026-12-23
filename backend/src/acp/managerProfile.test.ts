import { describe, expect, it } from "vitest";
import {
	DEFAULT_MANAGER_HUE,
	displayNameOf,
	nameKey,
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
			[{ instructions: "a".repeat(2049) }, "bad-instructions"],
			// 1 025 characters, 2 050 bytes.
			[{ instructions: "ñ".repeat(1025) }, "bad-instructions"],
			// An emoji is 4 bytes: 513 of them, 2 052 bytes.
			[{ instructions: "🙂".repeat(513) }, "bad-instructions"],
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
		expect(patch({ instructions: "a".repeat(2048) })).toMatchObject({ patch: {} });
		expect(patch({ instructions: "ñ".repeat(1024) })).toMatchObject({ patch: {} });
		expect(patch({ instructions: "🙂".repeat(512) })).toMatchObject({ patch: {} });
	});

	it("the default hue is the frontend's agentHue('manager')", () => {
		let h = 0;
		for (const c of "manager") h = (h * 31 + c.charCodeAt(0)) % 360;
		expect(DEFAULT_MANAGER_HUE).toBe(h);
	});
});
