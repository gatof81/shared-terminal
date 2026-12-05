import { describe, expect, it } from "vitest";
import {
	clampZoom,
	FIT,
	fitted,
	isZoomed,
	maxScale,
	pan,
	pinch,
	realScale,
	toggleScale,
	zoomAt,
} from "./viewerZoom.js";

// A 390×800 phone stage; a 1170×2400 screenshot fits at 390×800 (real = 3×).
const stage = { w: 390, h: 800 };
const shot = { w: 1170, h: 2400 };
const content = fitted(shot, stage);

describe("viewerZoom", () => {
	it("fits like object-fit: contain, up or down", () => {
		expect(content).toEqual({ w: 390, h: 800 });
		expect(fitted({ w: 100, h: 50 }, stage)).toEqual({ w: 390, h: 195 });
		expect(fitted({ w: 0, h: 0 }, stage)).toEqual({ w: 0, h: 0 });
	});

	it("caps at 4×, or the real size when it is larger", () => {
		expect(realScale(shot, stage)).toBe(3);
		expect(maxScale(shot, stage)).toBe(4);
		expect(maxScale({ w: 3900, h: 8000 }, stage)).toBe(10);
		expect(maxScale({ w: 100, h: 50 }, stage)).toBe(4);
	});

	it("toggles to the real size, at least 2×", () => {
		expect(toggleScale(shot, stage)).toBe(3);
		expect(toggleScale({ w: 100, h: 50 }, stage)).toBe(2);
		expect(toggleScale({ w: 3900, h: 8000 }, stage)).toBe(10);
	});

	it("never goes below fitted, nor past the cap", () => {
		expect(clampZoom({ s: 0.5, x: 40, y: 40 }, content, stage, 4)).toEqual(FIT);
		expect(clampZoom({ s: 9, x: 0, y: 0 }, content, stage, 4).s).toBe(4);
	});

	it("keeps the content covering the stage: no gap at an edge", () => {
		// At 2× the content is 780×1600: it can move 195 px sideways, 400 up/down.
		expect(clampZoom({ s: 2, x: 1000, y: -1000 }, content, stage, 4)).toEqual({
			s: 2,
			x: 195,
			y: -400,
		});
		// A wide image at 2× is 780×390, shorter than the stage: centred vertically.
		const wide = fitted({ w: 100, h: 50 }, stage);
		expect(clampZoom({ s: 2, x: 0, y: 300 }, wide, stage, 4).y).toBe(0);
	});

	it("zooms at a point: the content under it stays under it", () => {
		const focus = { x: 100, y: -200 };
		const z = zoomAt(FIT, 2, focus, content, stage, 4);
		expect(z.s).toBe(2);
		// The content point at `focus` when fitted is drawn at s·p + t.
		expect(2 * focus.x + z.x).toBeCloseTo(focus.x);
		expect(2 * focus.y + z.y).toBeCloseTo(focus.y);
		// Back to 1 is fitted again, wherever it was.
		expect(zoomAt(z, 1, { x: -50, y: 30 }, content, stage, 4)).toEqual(FIT);
	});

	it("pinches where the fingers are and follows them", () => {
		const from = { x: 50, y: 100 };
		// Fingers twice as far apart, the midpoint still: a zoom at the midpoint.
		const z = pinch(FIT, from, from, 2, content, stage, 4);
		expect(z).toEqual(zoomAt(FIT, 2, from, content, stage, 4));
		// The same with the midpoint moved 30 px right: also a pan.
		const moved = pinch(FIT, from, { x: 80, y: 100 }, 2, content, stage, 4);
		expect(moved.x).toBeCloseTo(z.x + 30);
		expect(moved.y).toBeCloseTo(z.y);
		// Pinching in past fitted is fitted.
		expect(pinch(z, from, from, 0.2, content, stage, 4)).toEqual(FIT);
	});

	it("pans only while zoomed, inside the bounds", () => {
		expect(pan(FIT, 100, 100, content, stage, 4)).toEqual(FIT);
		const z = { s: 2, x: 0, y: 0 };
		expect(pan(z, 50, -20, content, stage, 4)).toEqual({ s: 2, x: 50, y: -20 });
		expect(pan(z, 500, 0, content, stage, 4).x).toBe(195);
	});

	it("a zoom of 1 is not zoomed", () => {
		expect(isZoomed(FIT)).toBe(false);
		expect(isZoomed({ s: 1.5, x: 0, y: 0 })).toBe(true);
	});
});
