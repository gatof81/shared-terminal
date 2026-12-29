import { afterEach, describe, expect, it } from "vitest";
import { makeProbes, sample, vvDebugDismiss, vvDebugEnabled } from "./vvDebug.js";

function store(init: Record<string, string> = {}) {
	const m = new Map(Object.entries(init));
	return {
		getItem: (k: string) => m.get(k) ?? null,
		setItem: (k: string, v: string) => void m.set(k, v),
		removeItem: (k: string) => void m.delete(k),
	};
}

describe("vvDebugEnabled", () => {
	it("in a tab: off unless asked; ?vvdebug=1 turns it on and is remembered; ?vvdebug=0 turns it off", () => {
		const s = store();
		expect(vvDebugEnabled("", s, false)).toBe(false);
		expect(vvDebugEnabled("?vvdebug=1", s, false)).toBe(true);
		expect(vvDebugEnabled("", s, false)).toBe(true);
		expect(vvDebugEnabled("?vvdebug=0", s, false)).toBe(false);
		expect(vvDebugEnabled("", s, false)).toBe(false);
	});

	it("installed app: on by default (it has no address bar) until Close", () => {
		const s = store();
		expect(vvDebugEnabled("", s, true)).toBe(true);
		vvDebugDismiss(s);
		expect(vvDebugEnabled("", s, true)).toBe(false);
	});

	it("works without storage (private mode): only the address and the display mode decide", () => {
		const broken = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
		};
		expect(vvDebugEnabled("?vvdebug=1", broken, false)).toBe(true);
		expect(vvDebugEnabled("", broken, true)).toBe(true);
		expect(vvDebugEnabled("?vvdebug=0", broken, true)).toBe(false);
		expect(vvDebugEnabled("", null, false)).toBe(false);
		expect(() => vvDebugDismiss(broken)).not.toThrow();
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
