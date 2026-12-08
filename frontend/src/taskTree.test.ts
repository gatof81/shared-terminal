import { describe, expect, it } from "vitest";
import type { AcpTask } from "./api.js";
import { boardOf } from "./taskModel.js";
import {
	buildTree,
	CHILDREN_SHOWN,
	epicOrder,
	expandable,
	filterCount,
	fold,
	matches,
	matchRanges,
	NO_FILTER,
	pathIds,
	rememberedIds,
	type TreeFilter,
	type TreeNode,
	type TreeOpts,
} from "./taskTree.js";

function task(id: number, t: Partial<AcpTask> = {}): AcpTask {
	return {
		id,
		projectId: "p",
		parentId: null,
		rootId: t.rootId ?? t.parentId ?? id,
		type: "task",
		title: `T${id}`,
		description: "",
		assignee: null,
		reviewer: null,
		coordinator: null,
		priority: "normal",
		status: "todo",
		blockedReason: null,
		version: 1,
		originKey: null,
		originMessageId: null,
		conversationId: null,
		budget: null,
		requestsUsed: 0,
		createdBy: "arq",
		updatedBy: "arq",
		createdAt: "2026-12-01T09:00:00.000Z",
		updatedAt: "2026-12-01T09:00:00.000Z",
		doneAt:
			t.status === "done" ? `2026-12-01T09:${String(id % 60).padStart(2, "0")}:00.000Z` : null,
		doneBy: null,
		resolution: t.status === "done" ? "done" : null,
		duplicateOf: null,
		archivedAt: null,
		links: [],
		activity: [],
		dependencies: [],
		...t,
	};
}
const board = (...ts: AcpTask[]) =>
	boardOf({ projectId: "p", open: ts, done: [], nextOpen: null, nextDone: null });
const opts = (o: Partial<TreeOpts> = {}): TreeOpts => ({
	filter: NO_FILTER,
	expanded: new Set(),
	doneOpen: new Set(),
	moreOpen: new Set(),
	noMatchOpen: new Set(),
	...o,
});
const filter = (f: Partial<TreeFilter>): TreeFilter => ({ ...NO_FILTER, ...f });
/** A tree as `id` (context: `(id)`), children nested. */
const shape = (ns: TreeNode[]): unknown[] =>
	ns.map((n) => {
		const me = n.context ? `(${n.task.id})` : n.task.id;
		return n.children.length ? [me, shape(n.children)] : me;
	});

// E1 > S2 > T3 > B4 ; E1 > T5 ; loose story S6 > T7 ; done epic E8 > T9
const fixture = () =>
	board(
		task(1, { type: "epic", title: "Login con OAuth" }),
		task(2, { type: "story", parentId: 1, title: "Pantallas de login" }),
		task(3, {
			parentId: 2,
			rootId: 1,
			title: "Pantalla de error",
			status: "review",
			assignee: "ux",
		}),
		task(4, {
			type: "bug",
			parentId: 3,
			rootId: 1,
			title: "El botón no responde",
			assignee: "dev",
		}),
		task(5, { parentId: 1, title: "Callback", status: "doing", assignee: "dev" }),
		task(6, { type: "story", title: "Suelta" }),
		task(7, { parentId: 6, title: "Hija suelta" }),
		task(8, { type: "epic", title: "Vieja", status: "done" }),
		task(9, { parentId: 8, title: "Hecha", status: "done" }),
	);

describe("the tree (§3)", () => {
	it("epics contracted on entry; «Sin épica» holds the other roots; done epics apart", () => {
		const t = buildTree(fixture(), opts());
		expect(shape(t.epics)).toEqual([1]);
		expect(t.epics[0]).toMatchObject({ hasChildren: true, expanded: false });
		expect(shape(t.loose)).toEqual([6]);
		expect(shape(t.doneEpics)).toEqual([8]);
	});

	it("unfolded: children in progress, review, to do, done (folded); an archived epic is gone", () => {
		const b = fixture();
		const t = buildTree(b, opts({ expanded: new Set([1, 2, 3]) }));
		expect(shape(t.epics)).toEqual([[1, [5, [2, [[3, [4]]]]]]]);
		const arch = board(
			task(1, { type: "epic", status: "done", archivedAt: "2026-12-02T00:00:00.000Z" }),
		);
		expect(buildTree(arch, opts()).doneEpics).toEqual([]);
	});

	it("done children folded in place, «Ver N más» past 20", () => {
		const many = [task(1, { type: "epic" })];
		for (let i = 0; i < 25; i++) many.push(task(100 + i, { parentId: 1 }));
		many.push(task(200, { parentId: 1, status: "done" }));
		const b = board(...many);
		const n = buildTree(b, opts({ expanded: new Set([1]) })).epics[0]!;
		expect(n.children).toHaveLength(CHILDREN_SHOWN);
		expect([n.more, n.doneFolded]).toEqual([5, 1]);
		const all = buildTree(
			b,
			opts({ expanded: new Set([1]), moreOpen: new Set([1]), doneOpen: new Set([1]) }),
		).epics[0]!;
		expect([all.children.length, all.more, all.doneFolded]).toEqual([26, 0, 0]);
	});

	it("a search keeps the context: the path to a match opens by itself, muted; a match's other children behind «+N»", () => {
		const b = fixture();
		const t = buildTree(b, opts({ filter: filter({ query: "boton" }) }));
		expect(shape(t.epics)).toEqual([["(1)", [["(2)", [["(3)", [4]]]]]]]);
		expect(shape(t.loose)).toEqual([]);
		expect([t.shown, t.total]).toEqual([1, 9]);
		const s = buildTree(b, opts({ filter: filter({ query: "pantalla" }) }));
		// «Pantallas de login» and «Pantalla de error» match; the bug under the second does not.
		expect(shape(s.epics)).toEqual([["(1)", [[2, [3]]]]]);
		expect(s.epics[0]!.children[0]!.children[0]!.noMatch).toBe(1);
		const open = buildTree(
			b,
			opts({ filter: filter({ query: "pantalla" }), noMatchOpen: new Set([3]) }),
		);
		expect(shape(open.epics)).toEqual([["(1)", [[2, [[3, ["(4)"]]]]]]]);
	});

	it("filters: type, assignee (and «Sin responsable»), status, blocked, «Dentro de»", () => {
		const b = fixture();
		expect(
			shape(buildTree(b, opts({ filter: filter({ types: new Set(["bug"]) }) })).epics),
		).toEqual([["(1)", [["(2)", [["(3)", [4]]]]]]]);
		expect(
			shape(buildTree(b, opts({ filter: filter({ assignees: new Set(["dev"]) }) })).epics),
		).toEqual([["(1)", [5, ["(2)", [["(3)", [4]]]]]]]);
		const none = buildTree(b, opts({ filter: filter({ assignees: new Set([""]) }) }));
		expect(shape(none.loose)).toEqual([[6, [7]]]);
		expect(
			shape(buildTree(b, opts({ filter: filter({ statuses: new Set(["doing"]) }) })).epics),
		).toEqual([["(1)", [5]]]);
		const blocked = board(
			task(1, { type: "epic" }),
			task(2, { parentId: 1, dependencies: [{ taskId: 3, title: "x", status: "todo" }] }),
			task(3, { parentId: 1, status: "doing" }),
		);
		expect(
			shape(buildTree(blocked, opts({ filter: filter({ blockedOnly: true }) })).epics),
		).toEqual([["(1)", [2]]]);
		// «Dentro de» the story: its path as context, its subtree whole.
		const within = buildTree(b, opts({ filter: filter({ within: 2 }) }));
		expect(shape(within.epics)).toEqual([["(1)", [[2, [[3, [4]]]]]]]);
		expect(shape(within.loose)).toEqual([]);
		expect(filterCount(filter({ within: 2, blockedOnly: true }))).toBe(2);
	});

	it("search by #id, folded text, and the ranges to mark on the original title", () => {
		const b = fixture();
		expect(matches(b.tasks.get(4)!, b, filter({ query: "#4" }))).toBe(true);
		expect(matches(b.tasks.get(4)!, b, filter({ query: "4" }))).toBe(true);
		expect(matches(b.tasks.get(4)!, b, filter({ query: "BOTÓN" }))).toBe(true);
		expect(fold("Épica Ñandú")).toBe("epica nandu");
		expect(matchRanges("El botón no responde", "boton")).toEqual([[3, 8]]);
		expect(matchRanges("Botón y botón", "BOTON")).toEqual([
			[0, 5],
			[8, 13],
		]);
		expect(matchRanges("#4", "#4")).toEqual([]);
	});

	it("epics' order: what waits for the person, blocked, priority, latest activity; fixed once given", () => {
		const b = board(
			task(1, { type: "epic", priority: "high" }),
			task(2, { type: "epic", updatedAt: "2026-12-05T00:00:00.000Z" }),
			task(3, {
				type: "epic",
				progress: {
					total: 1,
					done: 0,
					doing: 0,
					blocked: 0,
					openBugs: 0,
					awaitingOwner: 1,
					requestsUsed: 0,
				},
			}),
			task(4, { type: "epic", blockedReason: "x" }),
		);
		const order = epicOrder([...b.tasks.values()], b).map((t) => t.id);
		expect(order).toEqual([3, 4, 1, 2]);
		// A frame changes a row, never the order: the order given wins.
		expect(shape(buildTree(b, opts(), [2, 1, 4, 3]).epics)).toEqual([2, 1, 4, 3]);
	});

	it("expandable ids, a path to open, the remembered ids (known ones, at most 200)", () => {
		const b = fixture();
		expect(expandable(b).sort()).toEqual([1, 2, 3, 6, 8]);
		expect(pathIds(b, 4)).toEqual([1, 2, 3]);
		expect([...rememberedIds("[1, 99, 2]", b)]).toEqual([1, 2]);
		expect(rememberedIds("no json", b).size).toBe(0);
		expect(rememberedIds(JSON.stringify([...Array(300).keys()]), null).size).toBe(200);
	});
});

describe("the Columns view's filter (§4)", () => {
	it("a card shows when it matches; «Dentro de» keeps its subtree", async () => {
		const { cardFilter } = await import("./taskTree.js");
		const b = fixture();
		const ids = (f: Partial<TreeFilter>) =>
			[...b.tasks.values()].filter(cardFilter(b, filter(f))).map((t) => t.id);
		expect(ids({})).toHaveLength(9);
		expect(ids({ within: 2 })).toEqual([2, 3, 4]);
		expect(ids({ within: 2, types: new Set(["bug"]) })).toEqual([4]);
		expect(ids({ query: "#5" })).toEqual([5]);
	});
});
