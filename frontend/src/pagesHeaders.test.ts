// pagesHeaders.test.ts — public/_headers, which Cloudflare Pages applies to
// every response: the app must not be framed by another site.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(path.resolve(__dirname, "../public/_headers"), "utf8");

/** Headers declared under one path rule (Pages' indented `Name: value` lines). */
function headersFor(rule: string): Record<string, string> {
	const out: Record<string, string> = {};
	let inRule = false;
	for (const line of SOURCE.split("\n")) {
		if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
		if (!/^\s/.test(line)) {
			inRule = line.trim() === rule;
			continue;
		}
		if (!inRule) continue;
		const i = line.indexOf(":");
		out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
	}
	return out;
}

describe("public/_headers", () => {
	it("forbids framing on every path", () => {
		const h = headersFor("/*");
		expect(h["content-security-policy"]).toBe("frame-ancestors 'none'");
		expect(h["x-frame-options"]).toBe("DENY");
	});
});
