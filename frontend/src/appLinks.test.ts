import { describe, expect, it } from "vitest";
import { appLinkParts, linkLabel } from "./appLinks.js";

describe("appLinkParts", () => {
	it("finds links to the app's own addresses and leaves the rest as text", () => {
		expect(
			appLinkParts("mirá [src/app.ts](#/projects/p1/tools/qa/~/files/src/app.ts) y decime"),
		).toEqual([
			{ kind: "text", text: "mirá " },
			{ kind: "link", label: "src/app.ts", href: "#/projects/p1/tools/qa/~/files/src/app.ts" },
			{ kind: "text", text: " y decime" },
		]);
	});

	it("never takes a link elsewhere, nor one with a space or a quote in its target", () => {
		expect(appLinkParts("[x](https://evil.example/)")).toBeNull();
		expect(appLinkParts("[x](javascript:alert(1))")).toBeNull();
		expect(appLinkParts('[x](#/a" onclick="y)')).toBeNull();
		expect(appLinkParts("sin enlaces")).toBeNull();
	});

	it("labels a path so it can't end the link", () => {
		expect(linkLabel("a[1]/b\nc")).toBe("a(1)/b c");
	});
});
