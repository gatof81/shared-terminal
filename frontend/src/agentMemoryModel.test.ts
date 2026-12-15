import { describe, expect, it } from "vitest";
import { blocksOf } from "./agentMemoryModel.js";

describe("agentMemoryModel.blocksOf (ux-detalle §7.2)", () => {
	it("one block per non-empty line, so a flagged line is marked where it is", () => {
		expect(blocksOf("Uno\n\n**Why:** dos\n- tres")).toEqual([
			{ text: "Uno", lines: [0] },
			{ text: "**Why:** dos", lines: [2] },
			{ text: "- tres", lines: [3] },
		]);
	});

	it("a fenced code block stays whole, with all its lines", () => {
		expect(blocksOf("antes\n```sh\nst send\n```\ndespués")).toEqual([
			{ text: "antes", lines: [0] },
			{ text: "```sh\nst send\n```", lines: [1, 2, 3] },
			{ text: "después", lines: [4] },
		]);
		expect(blocksOf("```\nsin cierre")).toEqual([{ text: "```\nsin cierre", lines: [0, 1] }]);
	});
});
