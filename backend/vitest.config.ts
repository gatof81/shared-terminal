import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts"],
		// No automatic GitHub access diagnosis in tests (#335); a test that wants one asks for it.
		// A non-UTC zone: CI and the containers run in UTC, where reading a database
		// timestamp as local time looks right; here it is three hours off (dbTime.test.ts).
		env: { ACP_ACCESS_PROBE: "off", TZ: "America/Argentina/Buenos_Aires" },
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
