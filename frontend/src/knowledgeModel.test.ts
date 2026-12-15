import { describe, expect, it } from "vitest";
import { authorText, countText, rowParts } from "./knowledgeModel.js";

describe("knowledgeModel (ux-detalle §1.2)", () => {
	it("says who wrote and who verified, «vos» apart from an agent", () => {
		expect(authorText({ author: "owner", verifiedBy: "owner" })).toBe("escrita por vos");
		expect(authorText({ author: "dev", verifiedBy: "owner" })).toBe("de @dev · verificada por vos");
		expect(authorText({ author: "dev", verifiedBy: "qa" })).toBe("de @dev · verificada por @qa");
		expect(authorText({ author: "dev", verifiedBy: null })).toBe("de @dev");
	});

	it("builds line 2: category, global only when global, author, external origin", () => {
		expect(
			rowParts({
				category: "known-issue",
				scope: "project",
				author: "arq",
				verifiedBy: null,
				external: true,
			}),
		).toEqual(["problema conocido", "de @arq", "origen externo"]);
		expect(
			rowParts({
				category: "procedure",
				scope: "global",
				author: "qa",
				verifiedBy: "owner",
				external: false,
			}),
		).toEqual(["procedimiento", "global", "de @qa · verificada por vos"]);
	});

	it("counts the inventory, and «N de M» under a filter", () => {
		expect(countText(1, 1, false)).toBe("1 entrada");
		expect(countText(14, 14, false)).toBe("14 entradas");
		expect(countText(3, 14, true)).toBe("3 de 14 entradas");
		expect(countText(14, 14, true)).toBe("14 entradas");
	});
});
