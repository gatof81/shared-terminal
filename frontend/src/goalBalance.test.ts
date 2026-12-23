import { describe, expect, it } from "vitest";
import type { AcpTask } from "./api.js";
import {
	bugCount,
	bugsText,
	goalBudgetText,
	goalProgressText,
	openedText,
	tokensText,
} from "./goalBalance.js";

function task(id: number, t: Partial<AcpTask>): AcpTask {
	return {
		id,
		parentId: null,
		rootId: 1,
		type: "task",
		assignee: null,
		reviewer: null,
		coordinator: null,
		createdBy: "owner",
		...t,
	} as AcpTask;
}

// Epic #1 (coordinated by @coord) > story #2 (assigned to @lead) > task #3
// (assigned to @dev, reviewed by @qa); task #4 straight under the epic,
// assigned to @dev and reviewed by the person.
const tree = (bugs: Array<[id: number, parent: number, by: string]>) => [
	task(1, { type: "epic", coordinator: "coord" }),
	task(2, { type: "story", parentId: 1, assignee: "lead" }),
	task(3, { parentId: 2, assignee: "dev", reviewer: "qa" }),
	task(4, { parentId: 1, assignee: "dev" }),
	...bugs.map(([id, parent, by]) => task(id, { type: "bug", parentId: parent, createdBy: by })),
];

describe("goalBalance: corrections and findings (O6)", () => {
	it("the reviewer's bug is a correction; so is one of whoever controls the task", () => {
		expect(bugCount(tree([[10, 3, "qa"]]), false)).toEqual({
			fixes: 1,
			findings: 0,
			truncated: false,
		});
		// The root's coordinator and the assignee of the story that contains it.
		expect(
			bugCount(
				tree([
					[10, 3, "coord"],
					[11, 3, "lead"],
				]),
				false,
			).fixes,
		).toBe(2);
		// No reviewer: the person reviews, so the person's bug is a correction.
		expect(bugCount(tree([[10, 4, "owner"]]), false).fixes).toBe(1);
	});

	it("the assignee who does not control it, or a third party: a finding", () => {
		expect(
			bugCount(
				tree([
					[10, 3, "dev"],
					[11, 3, "otro"],
					[12, 4, "qa"],
				]),
				false,
			),
		).toEqual({
			fixes: 0,
			findings: 3,
			truncated: false,
		});
	});

	it("the words: plural, «Sin bugs», and «Al menos» for a cut tree", () => {
		expect(bugsText({ fixes: 8, findings: 16, truncated: false })).toBe(
			"24\u00a0bugs: 8\u00a0correcciones · 16\u00a0hallazgos",
		);
		expect(bugsText({ fixes: 1, findings: 0, truncated: false })).toBe(
			"1\u00a0bug: 1\u00a0corrección · 0\u00a0hallazgos",
		);
		expect(bugsText({ fixes: 0, findings: 0, truncated: false })).toBe("Sin bugs");
		expect(bugsText({ fixes: 3, findings: 21, truncated: true })).toBe(
			"Al menos 24\u00a0bugs: 3\u00a0correcciones · 21\u00a0hallazgos",
		);
	});

	it("time open or to close, and the tokens with what has no data said apart", () => {
		const created = "2026-12-17T10:00:00.000Z";
		const now = Date.parse("2026-12-21T11:00:00.000Z");
		expect(openedText({ createdAt: created, doneAt: null }, now)).toBe("Abierta hace 4 d 1 h");
		expect(openedText({ createdAt: created, doneAt: "2026-12-23T13:00:00.000Z" }, now)).toBe(
			"Se cerró en 6 d 3 h",
		);
		expect(tokensText({ output: 2_800_000, reported: 358, missing: 12, truncated: false })).toEqual(
			{ main: "2,8\u00a0M tokens de salida en 358\u00a0mensajes", missing: "sin dato en\u00a012" },
		);
		expect(tokensText({ reported: 0, missing: 0, truncated: false })).toEqual({
			main: "Tokens de salida: sin dato",
			missing: null,
		});
	});
});

describe("a goal's line in Resumen (I-16 §5.2)", () => {
	const b = (used: number, limit: number, warn = false) => ({
		used,
		limit,
		exhausted: used >= limit,
		warn,
	});
	it("progress counts the leaves done; nothing for a goal with no tasks", () => {
		expect(goalProgressText({ total: 30, done: 12 })).toBe("12 de 30 hechas");
		expect(goalProgressText({ total: 0, done: 0 })).toBeNull();
	});
	it("the budget says its state in words, not only in tone", () => {
		expect(goalBudgetText(b(100, 300))).toEqual({ text: "100 de 300 pedidos", warn: false });
		expect(goalBudgetText(b(240, 300, true))).toEqual({
			text: "240 de 300 pedidos (80 %)",
			warn: true,
		});
		expect(goalBudgetText(b(299, 300, true)).text).toBe("299 de 300 pedidos (99 %)");
		expect(goalBudgetText(b(300, 300))).toEqual({
			text: "300 de 300 pedidos (agotado)",
			warn: true,
		});
	});
});
