import { describe, expect, it } from "vitest";
import type { AcpTask } from "./api.js";
import { budgetSteps, budgetTone, linkedCaps, parseAdd, percentText } from "./budgetModel.js";
import type { Board } from "./taskModel.js";

const task = (id: number, t: Partial<AcpTask> = {}): AcpTask =>
	({
		id,
		projectId: "p",
		parentId: null,
		rootId: t.rootId ?? t.parentId ?? id,
		type: "task",
		title: `T${id}`,
		status: "todo",
		budget: null,
		taskBudget: { used: 0, limit: 40, exhausted: false },
		...t,
	}) as AcpTask;
const board = (...tasks: AcpTask[]): Board => ({
	tasks: new Map(tasks.map((t) => [t.id, t])),
	nextOpen: null,
	nextDone: null,
});

describe("budgetModel (I-14)", () => {
	it("the steps: +50 % (ceil of half) and ×2, none without a limit", () => {
		expect(budgetSteps(150)).toEqual([
			{ key: "half", add: 75, label: "+75 (+50 %)" },
			{ key: "double", add: 150, label: "+150 (×2)" },
		]);
		expect(budgetSteps(41).map((s) => s.add)).toEqual([21, 41]);
		// One request: half and double are the same — only ×2.
		expect(budgetSteps(1)).toEqual([{ key: "double", add: 1, label: "+1 (×2)" }]);
		expect(budgetSteps(null)).toEqual([]);
		expect(budgetSteps(0)).toEqual([]);
		// Never past what the backend accepts in one raise.
		expect(budgetSteps(30_000).map((s) => s.add)).toEqual([10_000]);
	});

	it("«Otro…»: a whole number from 1 to 10.000", () => {
		expect(parseAdd("37")).toBe(37);
		expect(parseAdd(" 10000 ")).toBe(10_000);
		for (const bad of ["", "0", "10001", "-3", "2.5", "1e3", "abc"])
			expect(parseAdd(bad)).toBeNull();
	});

	it("the tone is the backend's: spent, at 80 % or nothing; the percentage only labels it", () => {
		expect(budgetTone({ used: 150, limit: 150, exhausted: true })).toBe("spent");
		expect(budgetTone({ used: 240, limit: 300, exhausted: false, warn: true })).toBe("warn");
		// The numbers alone say nothing: no warn from the backend, no tone.
		expect(budgetTone({ used: 290, limit: 300, exhausted: false })).toBeNull();
		expect(budgetTone({ used: 3, limit: null })).toBeNull();
		expect(percentText(240, 300)).toBe("80 %");
		expect(percentText(299, 300)).toBe("99 %");
	});

	it("what else is spent in the same decision: from a root its tasks' own caps, from a task its root", () => {
		const spentCap = { used: 40, limit: 40, exhausted: true };
		const root = task(489, {
			type: "epic",
			title: "Etapa 6",
			budget: { used: 150, limit: 150, exhausted: true },
		});
		const a = task(526, { parentId: 489, taskBudget: spentCap });
		const deep = task(530, {
			parentId: 526,
			rootId: 489,
			taskBudget: { ...spentCap, limit: 80, used: 80 },
		});
		const fine = task(527, { parentId: 489 });
		const done = task(528, { parentId: 489, status: "done", taskBudget: spentCap });
		const other = task(600, { taskBudget: spentCap });
		const b = board(root, a, deep, fine, done, other);
		expect(linkedCaps(root, "goal", b).map((x) => [x.task.id, x.scope, x.add])).toEqual([
			[526, "task", 40],
			[530, "task", 80],
		]);
		expect(linkedCaps(a, "task", b).map((x) => [x.task.id, x.scope, x.add])).toEqual([
			[489, "goal", 150],
		]);
		// A root with budget to spare ties nothing to a task's raise.
		const rich = task(700, { type: "epic", budget: { used: 3, limit: 150, exhausted: false } });
		expect(linkedCaps(task(701, { parentId: 700 }), "task", board(rich))).toEqual([]);
	});
});
