import { expect } from "@playwright/test";

// boundingBox() and getBoundingClientRect() return subpixel floats: a control
// the CSS makes 44 px tall can measure 43.999996 (rem × a fractional layout
// offset), and a bare `toBeGreaterThanOrEqual(44)` then fails at random (#5271:
// search.spec's «Filtros»). Hundredths absorb that float noise and nothing
// else: a control 43 px — or 43.98 px — tall still fails.
export const SUBPIXEL = 0.01;

/** At least `min` CSS px, give or take float noise. */
export function expectMinPx(actual: number | null | undefined, min: number, what?: string): void {
	expect(actual ?? 0, what).toBeGreaterThanOrEqual(min - SUBPIXEL);
}

/** Exactly `px` CSS px, give or take float noise. */
export function expectPx(actual: number | null | undefined, px: number, what?: string): void {
	expect(actual ?? Number.NaN, what).toBeGreaterThanOrEqual(px - SUBPIXEL);
	expect(actual ?? Number.NaN, what).toBeLessThanOrEqual(px + SUBPIXEL);
}

/** A touch target: width and height both at least `min` CSS px. */
export function expectTarget(
	box: { width: number; height: number } | null | undefined,
	min: number,
	what?: string,
): void {
	expectMinPx(box?.width, min, what ? `${what} width` : "width");
	expectMinPx(box?.height, min, what ? `${what} height` : "height");
}
