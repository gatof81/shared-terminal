import { expect, test } from "@playwright/test";
import { expectMinPx, expectPx, expectTarget } from "./px.js";

// The helper's own contract: float noise passes, a real pixel short fails.
// No page: pure assertions, one run is enough.
test.describe("px helpers @any-viewport", () => {
	test("a 44-px control measured 43.999996 passes; 43 and 43.98 fail", () => {
		expectMinPx(43.999996, 44);
		expectMinPx(44, 44);
		expectTarget({ width: 43.999996, height: 44.000004 }, 44);
		expectPx(43.999996, 44);
		expectPx(44.000004, 44);
		expect(() => expectMinPx(43, 44)).toThrow();
		expect(() => expectMinPx(43.98, 44)).toThrow();
		expect(() => expectMinPx(null, 44)).toThrow();
		expect(() => expectTarget({ width: 44, height: 43 }, 44)).toThrow();
		expect(() => expectTarget({ width: 43, height: 44 }, 44)).toThrow();
		expect(() => expectPx(43, 44)).toThrow();
		expect(() => expectPx(45, 44)).toThrow();
	});
});
