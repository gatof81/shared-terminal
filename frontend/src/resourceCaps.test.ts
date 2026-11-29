import { describe, expect, it } from "vitest";
import { capsPatch } from "./resourceCaps.js";

const LIMITS = {
	minCpuNanos: 250_000_000,
	maxCpuNanos: 8e9,
	minMemBytes: 268_435_456,
	maxMemBytes: 17_179_869_184,
	defaultCpuNanos: 2e9,
	defaultMemBytes: 2_147_483_648,
	minPidsLimit: 256,
	maxPidsLimit: 8192,
	defaultPidsLimit: 1024,
};
const INITIAL = { cpuCores: "2", memMib: "2048", pids: "1024" };
const edit = (change: Partial<typeof INITIAL>) =>
	capsPatch(INITIAL, { ...INITIAL, ...change }, LIMITS);

describe("capsPatch", () => {
	it("sends nothing when nothing was edited", () => {
		expect(edit({})).toEqual({});
	});

	it("sends only the edited cap, in the backend's units", () => {
		expect(edit({ pids: "4096" })).toEqual({ pidsLimit: 4096 });
		expect(edit({ cpuCores: "1.5" })).toEqual({ cpuLimit: 1_500_000_000 });
		expect(edit({ memMib: "1024" })).toEqual({ memLimit: 1_073_741_824 });
		expect(edit({ cpuCores: "4", memMib: "512", pids: "512" })).toEqual({
			cpuLimit: 4_000_000_000,
			memLimit: 536_870_912,
			pidsLimit: 512,
		});
	});

	it("accepts both ends of the process range", () => {
		expect(edit({ pids: "256" })).toEqual({ pidsLimit: 256 });
		expect(edit({ pids: "8192" })).toEqual({ pidsLimit: 8192 });
	});

	it.each(["255", "8193", "1024.5", "", " ", "abc", "-1", "0"])("refuses %j processes", (pids) => {
		expect(edit({ pids })).toEqual({
			error: "Procesos: escribí un número entero entre 256 y 8192",
		});
	});

	it("refuses an emptied CPU or memory field", () => {
		const error = { error: "Escribí valores válidos de CPU y memoria" };
		expect(edit({ cpuCores: "" })).toEqual(error);
		expect(edit({ memMib: "" })).toEqual(error);
	});
});
