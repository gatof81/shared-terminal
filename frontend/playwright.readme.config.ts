import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config.js";

// The README's screenshots (docs/images/readme/), from the same mock backend
// the e2e suite drives: `npm run docs:shots`. Not a test — nothing asserts a
// baseline — so it stays out of CI: the main config ignores e2e/readme/.
// Same web server, fonts and launch flags as the suite; only the viewports
// differ (a 1440-px desktop and the suite's 390-px phone, both at 2× so the
// images stay sharp on a high-density screen).
export default defineConfig({
	...base,
	testDir: "./e2e/readme",
	testIgnore: [],
	testMatch: /shots\.spec\.ts/,
	fullyParallel: false,
	workers: 1,
	retries: 0,
	reporter: [["list"]],
	projects: [
		{
			name: "desktop",
			use: {
				...devices["Desktop Chrome"],
				viewport: { width: 1440, height: 900 },
				deviceScaleFactor: 2,
			},
		},
		{
			name: "mobile",
			use: {
				...devices["Desktop Chrome"],
				viewport: { width: 390, height: 844 },
				deviceScaleFactor: 2,
				isMobile: true,
				hasTouch: true,
			},
		},
	],
});
