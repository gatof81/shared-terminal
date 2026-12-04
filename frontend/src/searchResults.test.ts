import { describe, expect, it } from "vitest";
import { cleanRanges, countText, messageMeta, snippetNodes } from "./searchResults.js";

describe("search snippets (#147)", () => {
	it("bolds the ranges on the original text, accents and case included", () => {
		const nodes = snippetNodes({ text: "La Grabación quedó", matches: [[3, 12]] });
		const div = document.createElement("div");
		div.append(...nodes);
		expect(div.innerHTML).toBe('La <b class="sr-hit">Grabación</b> quedó');
	});

	it("never builds markup from the text", () => {
		const div = document.createElement("div");
		div.append(...snippetNodes({ text: "<img src=x onerror=alert(1)>", matches: [[1, 4]] }));
		expect(div.querySelector("img")).toBeNull();
		expect(div.textContent).toBe("<img src=x onerror=alert(1)>");
	});

	it("drops ranges out of the text, merges overlaps and sorts them", () => {
		expect(
			cleanRanges({
				text: "abcdefghij",
				matches: [
					[6, 8],
					[-3, 2],
					[1, 3],
					[9, 40],
					[5, 5],
				],
			}),
		).toEqual([
			[0, 3],
			[6, 8],
			[9, 10],
		]);
	});
});

describe("result meta", () => {
	it("a topic's message: author, topic, project, date", () => {
		expect(
			messageMeta({
				author: "@qa",
				other: "@qa",
				conversationTitle: "Login QA",
				conversationId: "c1",
				projectName: "Shared-Terminal",
				createdAt: "2026-12-02T14:32:00",
			}),
		).toBe("@qa · «Login QA» · Shared-Terminal · 2 dic 14:32");
	});

	it("a direct message says the chat; the Archive says so and «archivado»", () => {
		expect(
			messageMeta({
				author: "Vos",
				other: "@dev",
				conversationTitle: null,
				conversationId: null,
				projectName: null,
				createdAt: null,
			}),
		).toBe("Vos · chat con @dev");
		expect(
			messageMeta({
				author: "@dev",
				other: "@dev",
				conversationTitle: null,
				conversationId: null,
				projectName: "Infra",
				createdAt: null,
				archived: true,
			}),
		).toBe("@dev · Archivo · Infra · archivado");
	});

	it("counts for the status region", () => {
		expect(countText(1, 1)).toBe("1 resultado");
		expect(countText(12, 3)).toBe("12 resultados en 3 grupos");
	});
});
