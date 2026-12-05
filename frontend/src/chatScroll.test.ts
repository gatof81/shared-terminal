import { describe, expect, it } from "vitest";
import { ownAbove } from "./chatScroll.js";

describe("«↑ Tu último mensaje»: ownAbove", () => {
	const view = { top: 100 };
	it("shows only while the message is wholly above the view", () => {
		expect(ownAbove({ bottom: 40 }, view)).toBe(true);
		// Its bottom edge exactly at the thread's top: nothing of it in view.
		expect(ownAbove({ bottom: 100 }, view)).toBe(true);
		expect(ownAbove({ bottom: 100.4 }, view)).toBe(true);
	});
	it("never while any of it is in view, or it is below", () => {
		expect(ownAbove({ bottom: 101 }, view)).toBe(false);
		expect(ownAbove({ bottom: 400 }, view)).toBe(false);
	});
	it("never without a message of the person loaded", () => {
		expect(ownAbove(null, view)).toBe(false);
	});
});
