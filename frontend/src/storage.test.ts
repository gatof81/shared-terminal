import { afterEach, describe, expect, it } from "vitest";
import { readStored, writeStored } from "./storage.js";

describe("storage blocked by the browser", () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	afterEach(() => {
		if (original) Object.defineProperty(globalThis, "localStorage", original);
		localStorage.clear();
	});

	it("reads and writes normally when storage works", () => {
		writeStored("k", "v");
		expect(readStored("k")).toBe("v");
		expect(readStored("missing")).toBeNull();
	});

	it("a SecurityError on access reads as nothing stored and drops the write", () => {
		// Blocked storage throws on touching `localStorage` itself, not only on its methods.
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			get() {
				throw new DOMException("The operation is insecure.", "SecurityError");
			},
		});
		expect(() => localStorage).toThrow();
		expect(readStored("k")).toBeNull();
		expect(() => writeStored("k", "v")).not.toThrow();
	});
});
