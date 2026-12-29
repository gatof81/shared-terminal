import { afterEach, describe, expect, it } from "vitest";
import { makeProbes, sample, vvDebugEnabled } from "./vvDebug.js";

function store(init: Record<string, string> = {}) {
	const m = new Map(Object.entries(init));
	return {
		getItem: (k: string) => m.get(k) ?? null,
		setItem: (k: string, v: string) => void m.set(k, v),
		removeItem: (k: string) => void m.delete(k),
	};
}

describe("vvDebugEnabled", () => {
	it("is off unless asked; ?vvdebug=1 turns it on and is remembered; ?vvdebug=0 turns it off", () => {
		const s = store();
		expect(vvDebugEnabled("", s)).toBe(false);
		expect(vvDebugEnabled("?vvdebug=1", s)).toBe(true);
		expect(vvDebugEnabled("", s)).toBe(true);
		expect(vvDebugEnabled("?vvdebug=0", s)).toBe(false);
		expect(vvDebugEnabled("", s)).toBe(false);
	});

	it("works without storage (private mode): only the address decides", () => {
		const broken = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
			removeItem: () => {},
		};
		expect(vvDebugEnabled("?vvdebug=1", broken)).toBe(true);
		expect(vvDebugEnabled("", null)).toBe(false);
	});
});

describe("sample", () => {
	afterEach(() => {
		document.body.replaceChildren();
		document.documentElement.removeAttribute("style");
		delete document.documentElement.dataset.kb;
	});

	it("records the viewports, the probes, what the app applied and the composer, changing nothing", () => {
		document.documentElement.style.setProperty("--app-vh", "760px");
		document.documentElement.dataset.kb = "open";
		const form = document.createElement("form");
		form.className = "acp-chat-composer";
		const probes = makeProbes();
		document.body.append(form, probes);
		const before = document.documentElement.getAttribute("style");
		const s = sample("start", performance.now(), probes);
		expect(s.ev).toBe("start");
		expect(s.appVh).toBe("760px");
		expect(s.kb).toBe("open");
		expect(Object.keys(s.units as object)).toEqual(["dvh", "lvh", "svh", "vh"]);
		expect(s.safe).toHaveLength(4);
		expect(s.composer).toHaveLength(3);
		for (const k of ["standalone", "ih", "rootH", "body", "bodyPad", "sy"])
			expect(s).toHaveProperty(k);
		expect(document.documentElement.getAttribute("style")).toBe(before);
	});

	it("leaves the composer null when there is none (login screen)", () => {
		expect(sample("start", performance.now(), null).composer).toBeNull();
	});
});
