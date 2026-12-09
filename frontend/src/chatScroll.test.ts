import { describe, expect, it } from "vitest";
import { OWN_FAR, ownAbove } from "./chatScroll.js";

describe("«↑ Tu último mensaje»: ownAbove", () => {
	// The thread's top at 100, 400 px high: the threshold is 100 - 1.5·400 = -500.
	const view = { top: 100, height: 400 };
	it("is 1.5 view heights", () => {
		expect(OWN_FAR).toBe(1.5);
	});
	it("shows once its bottom is at least 1.5 view heights over the thread's top", () => {
		expect(ownAbove({ bottom: -2000 }, view)).toBe(true);
		// At the threshold (and within rounding of it).
		expect(ownAbove({ bottom: -500 }, view)).toBe(true);
		expect(ownAbove({ bottom: -499.6 }, view)).toBe(true);
	});
	it("never just short of it, wholly above but close, in view or below", () => {
		expect(ownAbove({ bottom: -499 }, view)).toBe(false);
		// Wholly above the view, a short scroll away: no pill.
		expect(ownAbove({ bottom: 100 }, view)).toBe(false);
		expect(ownAbove({ bottom: 40 }, view)).toBe(false);
		expect(ownAbove({ bottom: 101 }, view)).toBe(false);
		expect(ownAbove({ bottom: 400 }, view)).toBe(false);
	});
	it("a view shortened by the phone's keyboard asks for less in px, the same in screens", () => {
		const low = { top: 60, height: 180 }; // threshold 60 - 270 = -210
		expect(ownAbove({ bottom: -210 }, low)).toBe(true);
		expect(ownAbove({ bottom: -209 }, low)).toBe(false);
		// What is far for the short view is not for a tall one.
		expect(ownAbove({ bottom: -210 }, view)).toBe(false);
	});
	it("never without a message of the person loaded", () => {
		expect(ownAbove(null, view)).toBe(false);
	});
});
