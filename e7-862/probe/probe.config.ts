import { devices } from "@playwright/test";
import base from "./playwright.config";
export default {
	...base,
	testMatch: /zz-e7b\.spec\.ts/,
	workers: 2,
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
		{ name: "p360", use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 760 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
	],
};
