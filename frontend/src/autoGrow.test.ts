import { afterEach, describe, expect, it, vi } from "vitest";
import { autoGrow, contentHeight } from "./autoGrow.js";

describe("contentHeight (#158)", () => {
	const box = { borderTop: 1, borderBottom: 1, paddingTop: 10, paddingBottom: 10 };
	it("border-box: the content plus its borders (scrollHeight already has the padding)", () => {
		expect(contentHeight(42, { ...box, boxSizing: "border-box" })).toBe(44);
	});
	it("content-box: the content without its padding", () => {
		expect(contentHeight(42, { ...box, boxSizing: "content-box" })).toBe(22);
	});
	it("the composer: 8 lines of 22 px + 20 px of padding, no border", () => {
		expect(
			contentHeight(8 * 22 + 20, {
				boxSizing: "border-box",
				borderTop: 0,
				borderBottom: 0,
				paddingTop: 10,
				paddingBottom: 10,
			}),
		).toBe(196);
	});
});

describe("autoGrow", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("does nothing where field-sizing exists: no height, no listener's work", () => {
		vi.stubGlobal("CSS", { supports: () => true });
		const ta = document.createElement("textarea");
		document.body.append(ta);
		const grow = autoGrow(ta);
		ta.dispatchEvent(new Event("input"));
		grow();
		expect(ta.style.height).toBe("");
	});

	it("without it: the height follows the content on input and on grow()", () => {
		vi.stubGlobal("CSS", { supports: () => false });
		const ta = document.createElement("textarea");
		document.body.append(ta);
		let content = 42;
		Object.defineProperty(ta, "scrollHeight", { get: () => content });
		const grow = autoGrow(ta);
		ta.dispatchEvent(new Event("input"));
		// jsdom: content-box, no padding or border.
		expect(ta.style.height).toBe("42px");
		content = 108;
		grow();
		expect(ta.style.height).toBe("108px");
	});
});
