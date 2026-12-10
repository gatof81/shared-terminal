import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts"],
		// No automatic GitHub access diagnosis in tests (#335); a test that wants one asks for it.
		env: { ACP_ACCESS_PROBE: "off" },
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
