import { describe, expect, it } from "vitest";
import type { MessageTemplate } from "./api.js";
import {
	bodyCounter,
	copyName,
	firstLine,
	matchTemplates,
	placeholderRange,
	slashQuery,
	templateProblems,
	topicTemplates,
} from "./messageTemplateModel.js";

const t = (
	id: number,
	name: string,
	projectId: string | null,
	uses = 0,
	body = `texto ${id}`,
): MessageTemplate => ({
	id,
	name,
	projectId,
	uses,
	body,
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-01T00:00:00Z",
});

describe("slashQuery", () => {
	it("opens for / at the start of the text or of a line", () => {
		expect(slashQuery("/rev", 4)).toEqual({ start: 0, query: "rev" });
		expect(slashQuery("/", 1)).toEqual({ start: 0, query: "" });
		expect(slashQuery("hola\n/rev de", 12)).toEqual({ start: 5, query: "rev de" });
	});
	it("opens nothing in the middle of a sentence", () => {
		expect(slashQuery("y/o", 3)).toBeNull();
		expect(slashQuery("mirá /rev", 9)).toBeNull();
		expect(slashQuery(" /rev", 5)).toBeNull();
	});
	it("a space or a second / right after it is not a query", () => {
		expect(slashQuery("/ hola", 6)).toBeNull();
		expect(slashQuery("//x", 3)).toBeNull();
		expect(slashQuery("/usr/bin", 8)).toEqual({ start: 0, query: "usr/bin" });
	});
	it("judges what is before the caret", () => {
		expect(slashQuery("/rev\notra", 4)).toEqual({ start: 0, query: "rev" });
		expect(slashQuery("/rev\notra", 9)).toBeNull();
	});
	it("a line longer than any name is not a query", () => {
		expect(slashQuery(`/${"a".repeat(61)}`, 62)).toBeNull();
	});
});

describe("order", () => {
	const list = [
		t(1, "Zeta", null, 5),
		t(2, "Alfa", null, 5),
		t(3, "Beta", null, 9),
		t(4, "Del proyecto", "p1", 0),
		t(5, "Otro proyecto", "p2", 50),
		t(6, "Muy usada", "p1", 3),
	];
	it("the topic's project first, then the global ones; most used first, then by name", () => {
		const g = topicTemplates(list, "p1");
		expect(g.project.map((x) => x.id)).toEqual([6, 4]);
		expect(g.global.map((x) => x.id)).toEqual([3, 2, 1]);
	});
	it("another project's templates are not offered", () => {
		expect(matchTemplates(list, "p1", "").map((x) => x.id)).toEqual([6, 4, 3, 2, 1]);
		expect(matchTemplates(list, null, "").map((x) => x.id)).toEqual([3, 2, 1]);
	});
	it("filters by name, without case or accents", () => {
		const l = [t(1, "Revisión de PR", null), t(2, "Resumen", null)];
		expect(matchTemplates(l, null, "revision").map((x) => x.id)).toEqual([1]);
		expect(matchTemplates(l, null, "RE").map((x) => x.id)).toEqual([2, 1]);
		expect(matchTemplates(l, null, "de pr").map((x) => x.id)).toEqual([1]);
	});
});

describe("text", () => {
	it("the first ‹…› is the selection", () => {
		expect(placeholderRange("Revisá ‹PR› y ‹rama›")).toEqual([7, 11]);
		expect(placeholderRange("sin marcas")).toBeNull();
		expect(placeholderRange("abre ‹ sin cerrar")).toBeNull();
	});
	it("first line with text", () => {
		expect(firstLine("\n\n  Hola  \nchau")).toBe("Hola");
		expect(firstLine("")).toBe("");
	});
	it("counter only past 7000", () => {
		expect(bodyCounter("a".repeat(7000))).toBe("");
		expect(bodyCounter("a".repeat(7001))).toMatch(/7.?001 \/ 8.?000/);
	});
});

describe("templateProblems", () => {
	const list = [t(1, "Revisión", null), t(2, "Revisión", "p1")];
	it("a name is required, ≤ 60, unique in its scope", () => {
		expect(templateProblems({ name: " ", body: "x", projectId: null }, list, null).name).toBe(
			"Escribí un nombre.",
		);
		expect(
			templateProblems({ name: "a".repeat(61), body: "x", projectId: null }, list, null).name,
		).toBe("Hasta 60 caracteres.");
		expect(
			templateProblems({ name: "Revisión ", body: "x", projectId: null }, list, null).name,
		).toBe("Ya hay una plantilla con ese nombre.");
		// Another scope, or the one being edited: free.
		expect(templateProblems({ name: "Revisión", body: "x", projectId: "p2" }, list, null)).toEqual(
			{},
		);
		expect(templateProblems({ name: "Revisión", body: "x", projectId: null }, list, 1)).toEqual({});
	});
	it("a text is required, ≤ 8000", () => {
		expect(
			templateProblems({ name: "n", body: "  ", projectId: null }, [], null).body,
		).toBeTruthy();
		expect(
			templateProblems({ name: "n", body: "a".repeat(8001), projectId: null }, [], null).body,
		).toBeTruthy();
	});
});

describe("copyName", () => {
	it("a name its scope does not have", () => {
		const list = [t(1, "Plan", null), t(2, "Plan (copia)", null), t(3, "Plan (copia)", "p1")];
		expect(copyName("Plan", null, list)).toBe("Plan (copia 2)");
		expect(copyName("Plan", "p2", list)).toBe("Plan (copia)");
		expect(copyName("a".repeat(60), null, []).length).toBe(60);
	});
});
