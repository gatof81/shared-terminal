import { describe, expect, it } from "vitest";
import { intFromEnv } from "./envInt.js";

describe("intFromEnv", () => {
	it("absent or empty ⇒ the default", () => {
		expect(intFromEnv({}, "ACP_X", 6)).toBe(6);
		expect(intFromEnv({ ACP_X: "" }, "ACP_X", 6)).toBe(6);
		expect(intFromEnv({ ACP_X: "  " }, "ACP_X", 6)).toBe(6);
	});

	it("a defined valid integer wins over the default", () => {
		expect(intFromEnv({ ACP_X: "12" }, "ACP_X", 6)).toBe(12);
		expect(intFromEnv({ ACP_X: " 3 " }, "ACP_X", 6)).toBe(3);
		expect(intFromEnv({ ACP_X: "0" }, "ACP_X", 6, 0)).toBe(0);
	});

	it.each([
		"6x",
		"-1",
		"1.5",
		"1e3",
		"0x10",
		"abc",
		"99999999999999999999",
	])("%s ⇒ throws naming the variable and what it expects", (raw) => {
		expect(() => intFromEnv({ ACP_X: raw }, "ACP_X", 6)).toThrow("ACP_X must be an integer ≥ 1");
	});

	it("below the minimum ⇒ throws", () => {
		expect(() => intFromEnv({ ACP_X: "0" }, "ACP_X", 6)).toThrow("ACP_X must be an integer ≥ 1");
		expect(() => intFromEnv({ ACP_X: "-1" }, "ACP_X", 6, 0)).toThrow(
			"ACP_X must be an integer ≥ 0",
		);
	});
});
