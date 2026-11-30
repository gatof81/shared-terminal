import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts"],
		poolOptions: {
			forks: {
				// dbWorker.ts, loaded by Node itself, warns twice per database opened.
				execArgv: [
					"--disable-warning=ExperimentalWarning",
					"--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
				],
			},
		},
	},
});
