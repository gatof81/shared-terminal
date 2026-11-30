import { describe, expect, it } from "vitest";
import type { AcpMessage, AcpQuestion, AcpTask, AcpTaskPage, AcpWork } from "./api.js";
import {
	activityLines,
	addPage,
	applyMessage,
	applyQuestion,
	applyTask,
	applyWorks,
	awaitsOwner,
	type Board,
	boardOf,
	boardSub,
	budgetText,
	byStatus,
	countText,
	flags,
	lanes,
	progress,
	reread,
	summaryText,
	when,
} from "./taskModel.js";

const NOW = Date.parse("2026-10-31T10:30:00Z");
const ctx = { titleOf: (id: string) => (id === "c1" ? "Login" : null), now: NOW };

function task(id: number, t: Partial<AcpTask> = {}): AcpTask {
	return {
		id,
		projectId: "p",
		parentId: null,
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
		createdAt: "2026-10-31T09:00:00.000Z",
		updatedAt: "2026-10-31T09:00:00.000Z",
		doneAt: t.status === "done" ? `2026-10-31T09:${String(id).padStart(2, "0")}:00.000Z` : null,
		doneBy: null,
		links: [],
		activity: [],
		contradiction: null,
		dependencies: [],
		previousRunActive: [],
		taskBudget: { used: 0, limit: 40, exhausted: false },
		...t,
	};
}

function page(tasks: AcpTask[], p: Partial<AcpTaskPage> = {}): AcpTaskPage {
	return {
		projectId: "p",
		open: tasks.filter((t) => t.status !== "done"),
		done: tasks.filter((t) => t.status === "done"),
		nextOpen: null,
		nextDone: null,
		...p,
	};
}
const board = (...tasks: AcpTask[]): Board => boardOf(page(tasks));

function message(m: Partial<AcpMessage>): AcpMessage {
	return {
		id: 1,
		from_id: "owner",
		to_id: "dev",
		kind: "request",
		reply_to: null,
		body: "",
		state: "running",
		attempts: 1,
		created_at: "2026-10-31T10:00:00.000Z",
		started_at: "2026-10-31T10:10:00.000Z",
		finished_at: null,
		result_text: null,
		stop_reason: null,
		note: null,
		task_id: 21,
		...m,
	};
}

const question = (q: Partial<AcpQuestion>): AcpQuestion => ({
	id: 7,
	agent: "dev",
	message_id: 1,
	request: "{}",
	state: "open",
	answer: null,
	created_at: "2026-10-31T10:11:00.000Z",
	answered_at: null,
	delivered_at: null,
	note: null,
	...q,
});

/** What a live frame carries: the declared part, nothing derived. */
function frame(t: AcpTask): AcpTask {
	const { links, activity, contradiction, dependencies, previousRunActive, taskBudget, ...f } = t;
	return f;
}

describe("lanes", () => {
	it("goals by id, then the loose tasks, then finished goals newest first", () => {
		const b = board(
			task(10, { originKey: "m:1", status: "done" }),
			task(11, { parentId: 10, status: "done" }),
			task(12, { originKey: "m:2", status: "done" }),
			task(20, { originKey: "m:3" }),
			task(21, { parentId: 20 }),
			task(30),
			task(31, { status: "done" }),
		);
		expect(lanes(b).map((l) => l.goalId)).toEqual([20, null, 12, 10]);
		expect(lanes(b)[1]!.tasks.map((t) => t.id)).toEqual([30, 31]);
	});

	it("a root with tasks under it is a goal without an origin; one alone is a loose task", () => {
		const b = board(task(1), task(2), task(3, { parentId: 2 }));
		expect(lanes(b).map((l) => [l.goalId, l.tasks.map((t) => t.id)])).toEqual([
			[2, [3]],
			[null, [1]],
		]);
	});

	it("a goal that is not on a page read yet still holds its tasks", () => {
		const b = board(task(3, { parentId: 2, status: "done" }));
		expect(lanes(b)).toMatchObject([{ goalId: 2, goal: null, finished: true }]);
	});

	it("a done goal with open tasks under it stays among the ones in course", () => {
		const b = board(task(1, { originKey: "m:1", status: "done" }), task(2, { parentId: 1 }));
		expect(lanes(b)[0]).toMatchObject({ goalId: 1, finished: false });
	});

	it("columns leave the goals out; done newest first", () => {
		const b = board(
			task(1, { originKey: "m:1" }),
			task(2, { parentId: 1, status: "done" }),
			task(3, { parentId: 1, status: "done" }),
			task(4, { parentId: 1, status: "doing" }),
		);
		const s = byStatus(b);
		expect(s.todo).toEqual([]);
		expect(s.doing.map((t) => t.id)).toEqual([4]);
		expect(s.done.map((t) => t.id)).toEqual([3, 2]);
	});
});

describe("counts never claim what was not read", () => {
	const tasks = [
		task(1, { originKey: "m:1" }),
		task(2, { parentId: 1, status: "done" }),
		task(3, { parentId: 1 }),
	];
	it("«1/2 terminadas» only with every page here", () => {
		const b = board(...tasks);
		expect(progress(b, [tasks[1]!, tasks[2]!])).toEqual({
			text: "1/2 terminadas",
			done: 1,
			total: 2,
		});
		const more = boardOf(page(tasks, { nextDone: "2026-10-31T09:02:00.000Z~2" }));
		expect(progress(more, [tasks[1]!, tasks[2]!])).toMatchObject({
			text: "1 sin terminar",
			total: null,
		});
		expect(countText(more, "done", 1)).toBe("1+");
		expect(countText(more, "todo", 1)).toBe("1");
	});
	it("the line under the title", () => {
		expect(boardSub(board(...tasks))).toBe("1 objetivo · 1 tarea abierta");
		expect(boardSub(board(task(1)))).toBe("1 tarea abierta");
		expect(boardSub(boardOf(page(tasks, { nextOpen: 3 })))).toBe(
			"1+ objetivos · 1+ tareas abiertas",
		);
	});
});

describe("pages", () => {
	const done = (id: number) => task(id, { status: "done" });
	const cur = (t: AcpTask) => `${t.doneAt}~${t.id}`;
	it("a page adds its rows and moves only its own cursor", () => {
		const b = addPage(
			boardOf(page([done(9)], { nextOpen: 4, nextDone: cur(done(9)) })),
			page([done(8)], { nextDone: null, nextOpen: 4 }),
			"done",
		);
		expect([...b.tasks.keys()]).toEqual([9, 8]);
		expect(b).toMatchObject({ nextOpen: 4, nextDone: null });
	});
	it("a re-read keeps the older done tasks already paged in, with their cursor", () => {
		const first = page([done(9), done(8)], { nextDone: cur(done(8)) });
		const all = addPage(boardOf(first), page([done(7)], { nextDone: cur(done(7)) }), "done");
		const again = reread(all, first);
		expect([...again.tasks.keys()]).toEqual([9, 8, 7]);
		expect(again.nextDone).toBe(cur(done(7)));
		// One reopened since is the fresh page's, whatever the old page said.
		const reopened = reread(all, page([done(9), done(8), task(7)], { nextDone: cur(done(8)) }));
		expect(reopened.tasks.get(7)!.status).toBe("todo");
	});
	it("with nothing paged in (or no common end) it is just the fresh page", () => {
		const b = boardOf(page([done(9)], { nextDone: cur(done(9)) }));
		expect(reread(b, page([done(12)], { nextDone: cur(done(12)) })).tasks.size).toBe(1);
	});
});

describe("live: declared and derived never mix", () => {
	const running = task(21, {
		status: "doing",
		assignee: "dev",
		activity: [
			{ kind: "running", agent: "dev", conversationId: "c1", since: null, messageId: 1 },
			{ kind: "work", agent: "dev", conversationId: null, since: null, workId: "w" },
		],
		links: [{ kind: "work", ref: "w", createdBy: "dev", createdAt: "" }],
		taskBudget: { used: 2, limit: 3, exhausted: false },
	});

	it("a frame changes what was declared and keeps what is derived", () => {
		const b = applyTask(board(running), frame({ ...running, version: 2, status: "done" }));
		const t = b.tasks.get(21)!;
		expect(t.status).toBe("done");
		expect(t.activity).toHaveLength(2);
		expect(t.links).toHaveLength(1);
		expect(t.contradiction).toBe("done-with-running");
		expect(flags(t, b)).toEqual([{ kind: "contra", text: "Terminado, pero con trabajo activo" }]);
	});

	it("an older frame changes nothing; one of the same version (a budget) applies", () => {
		const b = board(task(1, { version: 5, budget: { used: 3, limit: 3, exhausted: true } }));
		expect(applyTask(b, frame(task(1, { version: 4, status: "done" })))).toBe(b);
		const raised = applyTask(
			b,
			frame(task(1, { version: 5, budget: { used: 3, limit: 23 } })),
		).tasks.get(1)!;
		expect(raised.budget).toEqual({ used: 3, limit: 23, exhausted: false });
	});

	it("a frame's counter spends the task's known cap", () => {
		const t = applyTask(
			board(running),
			frame({ ...running, version: 2, requestsUsed: 3 }),
		).tasks.get(21)!;
		expect(t.taskBudget).toEqual({ used: 3, limit: 3, exhausted: true });
	});

	it("a new task appears; a message row moves its activity and never its column", () => {
		let b = applyTask(board(), frame(task(21, { assignee: "dev" })));
		expect(b.tasks.get(21)!.activity).toEqual([]);
		b = applyMessage(b, message({ state: "pending", started_at: null }));
		expect(b.tasks.get(21)!.activity).toMatchObject([{ kind: "queued", messageId: 1 }]);
		b = applyMessage(b, message({ state: "running" }));
		expect(b.tasks.get(21)!.activity).toMatchObject([{ kind: "running", agent: "dev" }]);
		b = applyMessage(b, message({ state: "uncertain", finished_at: "2026-10-31T10:20:00.000Z" }));
		expect(b.tasks.get(21)!.activity).toMatchObject([{ kind: "uncertain" }]);
		b = applyMessage(b, message({ state: "uncertain", reviewed_at: "2026-10-31T10:21:00.000Z" }));
		expect(b.tasks.get(21)!.activity).toEqual([]);
		expect(b.tasks.get(21)!.status).toBe("todo");
	});

	it("another task's message, or none's, leaves the board as it is", () => {
		const b = board(task(21));
		expect(applyMessage(b, message({ task_id: null }))).toBe(b);
		expect(applyMessage(b, message({ task_id: 99 }))).toBe(b);
	});

	it("a run of someone else is the previous run still active", () => {
		const b = applyMessage(board(task(21, { assignee: "qa" })), message({}));
		expect(b.tasks.get(21)!.previousRunActive).toEqual([{ messageId: 1, agent: "dev" }]);
	});

	it("a question waits on the task of its message, until it closes", () => {
		let b = applyQuestion(board(running), question({}));
		expect(activityLines(b.tasks.get(21)!, b, ctx).map((l) => l.text)).toEqual([
			// The run that asks says only that it waits.
			"@dev espera tu respuesta",
			"trabajo ⎇ w activo",
		]);
		expect(applyQuestion(b, question({}))).toBe(b);
		b = applyQuestion(b, question({ state: "answered" }));
		expect(b.tasks.get(21)!.activity!.map((a) => a.kind)).toEqual(["running", "work"]);
		expect(applyQuestion(b, question({ id: 8, message_id: 50 }))).toBe(b);
	});

	it("the works' list says which linked ones are active", () => {
		const work = (state: string): AcpWork => ({
			id: "w",
			agent: "dev",
			projectId: "p",
			conversationId: null,
			branch: "work/w",
			state,
			createdAt: "",
			closedAt: null,
		});
		const b = board(running);
		expect(applyWorks(b, [work("active")])).toBe(b);
		// A list that does not name it says nothing of it.
		expect(applyWorks(b, [])).toBe(b);
		const closed = applyWorks(b, [work("closed")]);
		expect(closed.tasks.get(21)!.activity!.map((a) => a.kind)).toEqual(["running"]);
		expect(applyWorks(closed, [work("active")]).tasks.get(21)!.activity).toHaveLength(2);
	});
});

describe("what a card says", () => {
	it("the activity, in 3B's words", () => {
		const b = board(
			task(21, {
				title: "Callback",
				activity: [
					{
						kind: "running",
						agent: "dev",
						conversationId: "c1",
						since: "2026-10-31T10:10:00Z",
						messageId: 1,
					},
				],
			}),
			task(31, {
				activity: [
					{ kind: "queued", agent: "dev", conversationId: null, since: null, messageId: 2 },
					{ kind: "queued", agent: "qa", conversationId: null, since: null, messageId: 3 },
					{ kind: "uncertain", agent: "qa", conversationId: null, since: null, messageId: 4 },
				],
			}),
		);
		expect(activityLines(b.tasks.get(21)!, b, ctx).map((l) => l.text)).toEqual([
			`@dev trabajando en «Login» desde ${when("2026-10-31T10:10:00Z", NOW)}`,
		]);
		expect(activityLines(b.tasks.get(31)!, b, ctx).map((l) => l.text)).toEqual([
			"en cola para @dev: detrás de #21 Callback",
			"en cola para @qa",
			"ejecución de @qa interrumpida",
		]);
	});

	it("a queue in the same task is not behind itself", () => {
		const b = board(
			task(21, {
				activity: [
					{ kind: "running", agent: "dev", conversationId: null, since: null, messageId: 1 },
					{ kind: "queued", agent: "dev", conversationId: null, since: null, messageId: 2 },
				],
			}),
		);
		expect(activityLines(b.tasks.get(21)!, b, ctx)[1]!.text).toBe("en cola para @dev");
	});

	it("flags: blocked, external, open dependencies, the task's budget", () => {
		const link = (kind: "dep" | "external", ref: string) => ({
			kind,
			ref,
			createdBy: "dev",
			createdAt: "",
		});
		const t = task(23, {
			blockedReason: "falta el secreto",
			links: [link("external", "alta"), link("dep", "21"), link("dep", "22")],
			dependencies: [
				{ taskId: 21, title: "A", status: "todo" },
				{ taskId: 22, title: "B", status: "done" },
				{ taskId: 24, title: null, status: null },
			],
			taskBudget: { used: 12, limit: 12, exhausted: true },
		});
		// #21 moved since the read: its row on the board says so.
		const b = board(t, task(21, { status: "doing" }));
		expect(flags(t, b).map((f) => f.text)).toEqual([
			"Bloqueada: falta el secreto",
			"Espera algo externo: alta",
			"Depende de #21 (en progreso)",
			"Presupuesto de la tarea agotado (12/12)",
		]);
		// Done: nothing of that holds it any more.
		expect(flags({ ...t, status: "done" }, b)).toEqual([]);
	});

	it("awaits the person: in review with no reviewer", () => {
		expect(awaitsOwner(task(1, { status: "review" }))).toBe(true);
		expect(awaitsOwner(task(1, { status: "review", reviewer: "qa" }))).toBe(false);
		expect(awaitsOwner(task(1))).toBe(false);
	});

	it("the goal's budget and the rail's line", () => {
		expect(budgetText({ used: 31, limit: 150, exhausted: false })!.text).toBe("31/150 pedidos");
		expect(budgetText({ used: 40, limit: 40, exhausted: true })).toEqual({
			text: "Presupuesto agotado 40/40",
			spent: true,
		});
		expect(budgetText({ used: 1, limit: null })).toBeNull();
		expect(summaryText({ open: 9, blocked: 1, awaitingOwner: 1 })).toEqual({
			text: "9 abiertas · 1 bloqueada · 1 por aprobar",
			warn: true,
		});
		expect(summaryText({ open: 1, blocked: 0, awaitingOwner: 0 })).toEqual({
			text: "1 abierta",
			warn: false,
		});
		expect(summaryText({ open: 0, blocked: 0, awaitingOwner: 0 }).text).toBe("Sin tareas abiertas");
	});

	it("a time of another day says the day", () => {
		expect(when("2026-10-31T10:10:00Z", NOW)).toMatch(/^\d\d:\d\d$/);
		expect(when("2026-10-29T10:10:00Z", NOW)).toMatch(/^\d\d\/10 \d\d:\d\d$/);
		expect(when(null, NOW)).toBe("");
	});
});
