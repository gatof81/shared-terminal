/**
 * wsHandler.imports.test.ts — wsHandler.ts is not on a runtime import cycle
 * (#1530). It once took TERMINAL_DIM_MAX through routes.ts's re-export, which
 * pulled the whole route assembly: routes → routes/admin → portDispatcher →
 * wsHandler. A CJS cycle only works while every access is deferred; a
 * module-level const reading an import of the cycle is `undefined` at boot.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Static runtime imports and re-exports of a module (`import type` and
// `export type` erase at compile time; dynamic `import()` is deferred).
function runtimeImports(file: string): string[] {
	const src = readFileSync(file, "utf8");
	const out: string[] = [];
	const re = /^(?:import|export)\s+(type\s+)?(?:[^;]*?\sfrom\s+)?"(\.[^"]+)";/gms;
	for (const m of src.matchAll(re)) {
		if (m[1]) continue;
		out.push(path.resolve(path.dirname(file), m[2]!.replace(/\.js$/, ".ts")));
	}
	return out;
}

/** The import chain from `from` back to `target`, or null. */
function pathBack(target: string): string[] | null {
	const seen = new Set<string>();
	const walk = (file: string, chain: string[]): string[] | null => {
		for (const dep of runtimeImports(file)) {
			if (dep === target) return [...chain, dep];
			if (seen.has(dep)) continue;
			seen.add(dep);
			const found = walk(dep, [...chain, dep]);
			if (found) return found;
		}
		return null;
	};
	return walk(target, [target]);
}

describe("wsHandler.ts imports (#1530)", () => {
	it("no runtime import chain leads back to it", () => {
		const target = path.resolve(__dirname, "wsHandler.ts");
		const chain = pathBack(target);
		expect(chain?.map((f) => path.relative(__dirname, f)) ?? null).toBeNull();
	});
});
