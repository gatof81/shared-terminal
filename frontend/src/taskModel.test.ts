import { describe, expect, it } from "vitest";
import type {
	AcpMessage,
	AcpQuestion,
	AcpTask,
	AcpTaskPage,
	AcpWork,
	TaskActivity,
	TaskEvent,
} from "./api.js";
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
	byStatus,
	childrenOf,
	countText,
	declaredBy,
	earlierNotes,
	epicIds,
	eventText,
	flags,
	joined,
	lanes,
	newest,
	noteTitle,
	noteWhen,
	pathOf,
	progress,
	progressText,
	prUrl,
	reread,
	summaryText,
	TYPE,
	taskWord,
	topicGoal,
	typeNoun,
	waitCount,
	waitingItems,
	when,
} from "./taskModel.js";

const NOW = Date.parse("2026-10-31T10:30:00Z");
const ctx = {
	titleOf: (id: string) => (id === "c1" ? "Login" : null),
	now: NOW,
	waitOf: (a: { agent: string; messageId?: number }) =>
		`en cola para @${a.agent}${a.messageId === 2 ? " — por empezar" : ""}`,
};

function task(id: number, t: Partial<AcpTask> = {}): AcpTask {
	return {
		id,
		projectId: "p",
		parentId: null,
		// A root is its own root; a child of a root, under it (deeper ones say theirs).
		rootId: t.rootId ?? t.parentId ?? id,
		// What the v45 migration made of the old shapes: a goal is an epic.
		type: t.type ?? (t.parentId == null && t.originKey ? "epic" : "task"),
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
		resolution: t.status === "done" ? "done" : null,
		duplicateOf: null,
		archivedAt: null,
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

	it("an epic holds every descendant, flattened; any other root goes, with what is under it, to «Sin épica»", () => {
		const b = board(
			task(1),
			task(2, { type: "epic" }),
			task(3, { parentId: 2, type: "story" }),
			task(4, { parentId: 3, rootId: 2 }),
			task(5, { type: "story" }),
			task(6, { parentId: 5 }),
		);
		expect(lanes(b).map((l) => [l.goalId, l.tasks.map((t) => t.id)])).toEqual([
			[2, [3, 4]],
			[null, [1, 5, 6]],
		]);
	});

	it("an element whose root is not an epic read is in «Sin épica» (a page carries its ancestors)", () => {
		const b = board(task(3, { parentId: 2, status: "done" }));
		expect(lanes(b)).toMatchObject([{ goalId: null, goal: null }]);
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
	it("progress is the backend's (over every leaf, done ones of other pages too), never a count of the pages", () => {
		const p = {
			total: 8,
			done: 3,
			doing: 2,
			blocked: 1,
			openBugs: 2,
			awaitingOwner: 1,
			requestsUsed: 12,
		};
		expect(progress(task(1, { type: "epic", progress: p }))).toEqual({
			text: "3 de 8 terminadas",
			done: 3,
			total: 8,
		});
		// A frame before the first read carries none: nothing is said.
		expect(progress(tasks[0]!)).toEqual({ text: "", done: 0, total: null });
		expect(progressText(p)).toEqual({
			short: "3 de 8",
			text: "3 de 8 · 2 en curso · 1 bloqueada",
			label: "3 de 8 terminadas, 2 en curso, 1 bloqueada",
		});
		expect(progressText({ ...p, total: 0 })).toBeNull();
		const more = boardOf(page(tasks, { nextDone: "2026-10-31T09:02:00.000Z~2" }));
		expect(countText(more, "done", 1)).toBe("1+");
		expect(countText(more, "todo", 1)).toBe("1");
	});
	it("the line under the title", () => {
		expect(boardSub(board(...tasks))).toBe("1 épica · 1 abierta");
		expect(boardSub(board(task(1)))).toBe("1 abierta");
		expect(boardSub(boardOf(page(tasks, { nextOpen: 3 })))).toBe("1+ épicas · 1+ abiertas");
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
		expect(raised.budget).toEqual({ used: 3, limit: 23, exhausted: false, warn: false });
	});

	it("a frame's counter spends the task's known cap", () => {
		const t = applyTask(
			board(running),
			frame({ ...running, version: 2, requestsUsed: 3 }),
		).tasks.get(21)!;
		expect(t.taskBudget).toEqual({ used: 3, limit: 3, exhausted: true, warn: false });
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
		expect(activityLines(b.tasks.get(21)!, ctx).map((l) => l.text)).toEqual([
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
		expect(activityLines(b.tasks.get(21)!, ctx).map((l) => l.text)).toEqual([
			`@dev trabajando en «Login» desde ${when("2026-10-31T10:10:00Z", NOW)}`,
		]);
		expect(activityLines(b.tasks.get(31)!, ctx).map((l) => l.text)).toEqual([
			"en cola para @dev — por empezar",
			"en cola para @qa",
			"ejecución de @qa interrumpida",
		]);
	});

	it("a cancelled message leaves no line, and no contradiction", () => {
		let b = board(task(21, { status: "done" }));
		b = applyMessage(b, message({ state: "pending", started_at: null }));
		expect(b.tasks.get(21)!.contradiction).toBe("done-with-queued");
		b = applyMessage(b, message({ state: "failed", cancelled_at: "2026-10-31T10:20:00.000Z" }));
		expect(b.tasks.get(21)!.activity).toEqual([]);
		expect(b.tasks.get(21)!.contradiction).toBeNull();
		expect(b.tasks.get(21)!.status).toBe("done");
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

	it("a frame keeps the 80 % a read said while its numbers stand (I-14)", () => {
		const read = task(5, {
			budget: { used: 240, limit: 300, exhausted: false, warn: true },
		});
		let b = applyTask(board(), read);
		expect(b.tasks.get(5)?.budget).toMatchObject({ warn: true, exhausted: false });
		// A frame carries the declared part only: no `warn`.
		b = applyTask(b, { ...read, budget: { used: 240, limit: 300 } });
		expect(b.tasks.get(5)?.budget?.warn).toBe(true);
		// Raised: its numbers moved — the 80 % is the next read's to say.
		b = applyTask(b, { ...read, budget: { used: 240, limit: 450 } });
		expect(b.tasks.get(5)?.budget?.warn).toBe(false);
		expect(
			taskWord(
				task(6, { status: "todo", taskBudget: { used: 32, limit: 40, warn: true } }),
				board(),
			),
		).toEqual({
			text: "presupuesto al 80 %",
			tone: "warn",
		});
	});

	it("the rail's line", () => {
		expect(summaryText({ open: 9, blocked: 1, awaitingOwner: 2, archived: 0 })).toBe(
			"9 abiertas · 1 bloqueada",
		);
		expect(summaryText({ open: 1, blocked: 0, awaitingOwner: 0, archived: 0 })).toBe("1 abierta");
		expect(summaryText({ open: 0, blocked: 0, awaitingOwner: 0, archived: 0 })).toBe(
			"Sin tareas abiertas",
		);
	});

	it("a time of another day says the day", () => {
		expect(when("2026-10-31T10:10:00Z", NOW)).toMatch(/^\d\d:\d\d$/);
		expect(when("2026-10-29T10:10:00Z", NOW)).toMatch(/^\d\d\/10 \d\d:\d\d$/);
		expect(when(null, NOW)).toBe("");
	});
});

describe("a task's detail", () => {
	const ev = (actor: string, kind: string, data: Record<string, unknown> | null): TaskEvent => ({
		id: 1,
		actor,
		kind,
		data,
		at: "2026-10-31T10:00:00.000Z",
	});
	const said = (e: TaskEvent, goal = false) => {
		const { who, text } = eventText(e, goal ? "epic" : "task", (id) =>
			id === 3 ? "Pantallas" : null,
		);
		return who ? `${who} ${text}` : text;
	};

	// 6B (ux-detalle §4.1): a continuation in the task's history, third person, from its codes.
	it("a continuation's event: who was asked, why, and whether it was only observed", () => {
		expect(
			said(
				ev("system", "continuation", {
					agent: "dev",
					event: "E1",
					reasonCode: "unblocked",
					delivery: null,
				}),
			),
		).toBe("Shared Terminal le pidió a @dev seguir: se desbloqueó");
		expect(
			said(
				ev("system", "continuation", {
					agent: "qa",
					event: "E3",
					reasonCode: "review",
					version: 3,
				}),
			),
		).toBe("Shared Terminal le pidió a @qa revisar la versión 3");
		expect(
			said(
				ev("system", "continuation", {
					agent: "dev",
					event: "E2",
					reasonCode: "next",
					delivery: "suppressed",
				}),
			),
		).toBe(
			"Shared Terminal le habría pedido a @dev seguir: terminó lo anterior y es su próxima tarea lista (observando)",
		);
	});

	it("the history in words, in the second person for the person", () => {
		expect(said(ev("arq", "created", { assignee: "dev" }))).toBe(
			"@arq creó la tarea y la asignó a @dev",
		);
		expect(said(ev("arq", "created", { assignee: null }), true)).toBe("@arq creó la épica");
		expect(said(ev("dev", "status", { status: ["todo", "review"] }))).toBe(
			"@dev movió a En revisión",
		);
		expect(said(ev("owner", "approved", { status: ["review", "done"] }))).toBe(
			"Vos aprobaste: Terminado",
		);
		expect(said(ev("owner", "reopened", { status: ["done", "doing"] }))).toBe(
			"Vos reabriste: En progreso",
		);
		expect(said(ev("owner", "assigned", { assignee: ["dev", "qa"] }))).toBe(
			"Vos reasignaste de @dev a @qa",
		);
		expect(said(ev("arq", "assigned", { assignee: [null, "qa"] }))).toBe("@arq asignó a @qa");
		expect(said(ev("arq", "coordinator", { coordinator: ["arq", "dev"] }))).toBe(
			"@arq cambió el coordinador de @arq a @dev",
		);
		expect(said(ev("dev", "blocked", { blockedReason: [null, "falta X"] }))).toBe(
			"@dev bloqueó: «falta X»",
		);
		expect(said(ev("dev", "unblocked", { blockedReason: ["falta X", null] }))).toBe(
			"@dev desbloqueó la tarea",
		);
		expect(said(ev("owner", "budget", { budgetLimit: [150, 170] }))).toBe(
			"Vos ampliaste el presupuesto de 150 a 170",
		);
		expect(said(ev("owner", "budget", { requestsLimit: [null, 60] }))).toBe(
			"Vos ampliaste el presupuesto de la tarea a 60",
		);
		expect(
			said(ev("dev", "budget-exhausted", { budget: "goal", limit: 40, used: 40, task: 21 })),
		).toBe("Presupuesto agotado (40/40): se rechazó un pedido de @dev");
		expect(said(ev("dev", "link", { kind: "work", ref: "w" }))).toBe("@dev enlazó el trabajo ⎇ w");
		expect(said(ev("dev", "link", { kind: "pr", ref: "812" }))).toBe("@dev enlazó el PR #812");
		expect(said(ev("arq", "scope-approved", { message: 3 }))).toBe(
			"@arq registró la aprobación del alcance",
		);
		expect(said(ev("dev", "closed-by-message", { message: 12, answer: "Sí, cerrala." }))).toBe(
			"@dev la cerró con tu mensaje #12",
		);
		// One write, several fields: one phrase each. An unknown kind still says something.
		expect(said(ev("owner", "updated", { priority: ["normal", "high"], title: ["a", "b"] }))).toBe(
			"Vos cambiaste la prioridad a Alta; cambiaste el título",
		);
		expect(said(ev("dev", "whatever", null))).toBe("@dev hizo un cambio");
	});

	it("who declared the state: the last event that set it", () => {
		expect(
			declaredBy([
				ev("arq", "created", {}),
				ev("dev", "status", { status: ["todo", "doing"] }),
				ev("arq", "updated", { priority: ["low", "high"] }),
			]),
		).toMatchObject({ actor: "dev" });
		expect(declaredBy([ev("arq", "updated", {})])).toBeNull();
	});

	it("the board's row unless the detail's read is newer; what only the read knows is added", () => {
		const old = task(1, { version: 2 });
		const read = task(1, { version: 3, title: "new" });
		expect(newest(old, read)).toBe(read);
		expect(newest(read, old)).toBe(read);
		expect(newest(null, old)).toBe(old);
		const b = joined(board(old), [read, task(9, { status: "done", parentId: 1 })]);
		expect(b.tasks.get(1)!.title).toBe("new");
		expect(childrenOf(b, 1).map((t) => t.id)).toEqual([9]);
	});

	it("a PR link is an address only when it parses as one", () => {
		expect(prUrl("https://github.com/a/b/pull/8")!.host).toBe("github.com");
		for (const bad of ["812", "https://%", "https://", "http://x.y", "javascript:1"])
			expect(prUrl(bad)).toBeNull();
	});

	it("a topic's goal: the latest in course, else the latest", () => {
		const g = (id: number, t: Partial<AcpTask> = {}) =>
			task(id, { originKey: `m:${id}`, conversationId: "c1", ...t });
		expect(topicGoal(board(g(1), g(2, { status: "done" })), "c1")!.id).toBe(1);
		expect(topicGoal(board(g(1, { status: "done" }), g(2, { status: "done" })), "c1")!.id).toBe(2);
		expect(topicGoal(board(g(1)), "c2")).toBeNull();
		expect(topicGoal(board(task(1, { conversationId: "c1" })), "c1")).toBeNull();
	});
});

describe("Tablero B: one word per card (STA-15)", () => {
	const act = (kind: TaskActivity["kind"], extra: Partial<TaskActivity> = {}): TaskActivity => ({
		kind,
		agent: "dev",
		conversationId: null,
		since: "2026-10-31T10:00:00.000Z",
		messageId: 1,
		...extra,
	});
	const spent = { used: 40, limit: 40, exhausted: true };
	const word = (t: AcpTask, ...others: AcpTask[]) => taskWord(t, board(t, ...others))?.text ?? null;

	it("each word wins over the next one in the order", () => {
		const ask = act("waitOwner", { questionId: 7 });
		// 1 over 2: a question in a task that waits for approval.
		expect(word(task(1, { status: "review", activity: [ask] }))).toBe("espera tu respuesta");
		// 2 over 3.
		expect(word(task(1, { status: "review", activity: [act("uncertain")] }))).toBe(
			"espera tu aprobación",
		);
		// 3 over 4.
		expect(
			word(task(1, { status: "doing", activity: [act("uncertain")], taskBudget: spent })),
		).toBe("ejecución interrumpida");
		// 4 over 5: a done task's budget is nothing to raise, so 4 is checked on an open one over 6.
		expect(word(task(1, { status: "doing", taskBudget: spent, blockedReason: "x" }))).toBe(
			"sin presupuesto",
		);
		// 5 over 6 (a done task is never «bloqueada»), and 5 over 7.
		expect(
			word(
				task(1, { status: "done", contradiction: "done-with-running", activity: [act("running")] }),
			),
		).toBe("terminada con actividad");
		// 6 over 7.
		expect(word(task(1, { status: "doing", blockedReason: "x", activity: [act("queued")] }))).toBe(
			"bloqueada",
		);
		// 7 over 8.
		expect(
			word(
				task(1, { status: "doing", activity: [act("running"), act("queued", { messageId: 2 })] }),
			),
		).toBe("trabajando");
		// 8 over 9.
		expect(
			word(
				task(1, {
					activity: [act("queued")],
					dependencies: [{ taskId: 2, title: "T2", status: "doing" }],
				}),
			),
		).toBe("en cola");
		// 9 over 10.
		const ext = { kind: "external" as const, ref: "DNS", createdBy: "arq", createdAt: "" };
		expect(
			word(
				task(1, {
					dependencies: [{ taskId: 2, title: "T2", status: "todo" }],
					links: [ext],
				}),
			),
		).toBe("espera a #2");
		// 10 over 11.
		expect(word(task(1, { status: "doing", links: [ext] }))).toBe("espera algo externo");
		expect(word(task(1, { status: "doing" }))).toBe("sin actividad");
		// An epic (or any parent) in course with nothing of its own running: what it contains says it.
		expect(word(task(1, { status: "doing", type: "epic" }), task(2, { parentId: 1 }))).toBeNull();
		const p = {
			total: 2,
			done: 0,
			doing: 1,
			blocked: 0,
			openBugs: 0,
			awaitingOwner: 0,
			requestsUsed: 0,
		};
		expect(word(task(1, { status: "doing", type: "story", progress: p }))).toBeNull();
		// Closed another way than done: said, muted.
		expect(word(task(1, { status: "done", resolution: "wontdo" }))).toBe("no se hace");
		expect(word(task(1, { status: "done", resolution: "duplicate", duplicateOf: 12 }))).toBe(
			"duplicada de #12",
		);
	});

	it("the two collisions of §1.2", () => {
		// Blocked with a run in course: what was declared leads.
		expect(word(task(1, { status: "doing", blockedReason: "x", activity: [act("running")] }))).toBe(
			"bloqueada",
		);
		// A question whose run is also running: it waits for the person.
		expect(
			word(
				task(1, {
					status: "doing",
					activity: [act("running"), act("waitOwner", { questionId: 7 })],
				}),
			),
		).toBe("espera tu respuesta");
	});

	it("tone, the board's newer status of a dependency, a loose root's budget, and no word", () => {
		expect(taskWord(task(1, { status: "doing" }), board(task(1)))).toEqual({
			text: "sin actividad",
			tone: "off",
		});
		// The read said «doing», the board has it done: nothing to wait for.
		const dep = task(1, { dependencies: [{ taskId: 2, title: "T2", status: "doing" }] });
		expect(word(dep, task(2, { status: "done" }))).toBeNull();
		expect(word(task(1, { budget: spent }))).toBe("sin presupuesto");
		expect(word(task(2, { parentId: 1, budget: spent }))).toBeNull();
		expect(word(task(1))).toBeNull();
		expect(word(task(1, { status: "review", reviewer: "qa" }))).toBeNull();
		expect(word(task(1, { status: "done" }))).toBeNull();
	});
});

describe("Tablero B: «Te esperan»", () => {
	const act = (kind: TaskActivity["kind"], since: string, extra: Partial<TaskActivity> = {}) => ({
		kind,
		agent: "dev",
		conversationId: null,
		since,
		messageId: 1,
		...extra,
	});
	const spent = { used: 40, limit: 40, exhausted: true };
	const rows = (b: Board) =>
		waitingItems(b).map((w) => `${w.kind}:${w.task.id}${w.budget ? `:${w.budget}` : ""}`);

	it("one row per thing, by kind, oldest first, then by id", () => {
		const b = board(
			task(1, { status: "review", updatedAt: "2026-10-31T09:30:00.000Z" }),
			task(2, {
				status: "review",
				updatedAt: "2026-10-31T09:10:00.000Z",
				activity: [act("waitOwner", "2026-10-31T10:05:00.000Z", { questionId: 8 })],
			}),
			task(3, {
				status: "doing",
				activity: [
					act("waitOwner", "2026-10-31T10:01:00.000Z", { questionId: 9 }),
					act("uncertain", "2026-10-31T10:00:00.000Z", { messageId: 4 }),
				],
				taskBudget: spent,
			}),
			task(4, { budget: spent, taskBudget: spent, updatedAt: "2026-10-31T08:00:00.000Z" }),
			task(5, { status: "review", updatedAt: "2026-10-31T09:30:00.000Z" }),
			// Done: its budget is nothing to raise.
			task(6, { status: "done", taskBudget: spent }),
		);
		expect(rows(b)).toEqual([
			"question:3",
			"question:2",
			"approval:2",
			"approval:1",
			"approval:5",
			"interrupted:3",
			"budget:4:goal",
			"budget:4:task",
			"budget:3:task",
		]);
	});

	it("a question or an interruption on two tasks is one row", () => {
		const ask = act("waitOwner", "2026-10-31T10:00:00.000Z", { questionId: 7 });
		const cut = act("uncertain", "2026-10-31T10:00:00.000Z", { messageId: 3 });
		const b = board(task(1, { activity: [ask, cut] }), task(2, { activity: [ask, cut] }));
		expect(rows(b)).toEqual(["question:1", "interrupted:1"]);
	});

	it("the count says «N+» while open tasks are not read", () => {
		const t = task(1, { status: "review" });
		expect(waitCount(board(t), 1)).toBe("1");
		expect(waitCount(boardOf(page([t], { nextOpen: 50 })), 1)).toBe("1+");
		expect(waitCount(boardOf(page([t], { nextDone: "x~1" })), 1)).toBe("1");
	});
});

describe("hierarchy (Etapa 5E, #1022)", () => {
	const ev = (actor: string, kind: string, data: Record<string, unknown> | null): TaskEvent => ({
		id: 1,
		actor,
		kind,
		data,
		at: "2026-10-31T10:00:00.000Z",
	});
	const titles = (id: number) => ({ 3: "Pantallas", 20: "Login con OAuth" })[id] ?? null;
	const said = (e: TaskEvent, type: "epic" | "story" | "task" | "bug" = "task") => {
		const { who, text } = eventText(e, type, titles);
		return who ? `${who} ${text}` : text;
	};

	it("a page's ancestors are on the board; the path of an element, root first", () => {
		const b = boardOf(
			page([task(30, { parentId: 21, rootId: 20 })], {
				ancestors: [task(20, { type: "epic" }), task(21, { parentId: 20, type: "story" })],
			}),
		);
		expect([...b.tasks.keys()].sort()).toEqual([20, 21, 30]);
		expect(pathOf(b, b.tasks.get(30)!).map((t) => t.id)).toEqual([20, 21]);
		expect(pathOf(b, b.tasks.get(20)!)).toEqual([]);
		expect([...epicIds(b)]).toEqual([20]);
	});

	it("a frame keeps the progress the last read brought (frames carry none)", () => {
		const p = {
			total: 2,
			done: 1,
			doing: 0,
			blocked: 0,
			openBugs: 0,
			awaitingOwner: 0,
			requestsUsed: 3,
		};
		const b = board(task(1, { type: "epic", progress: p }));
		const { progress: _drop, ...frame } = task(1, { type: "epic", version: 2, title: "Otro" });
		const next = applyTask(b, frame as AcpTask);
		expect(next.tasks.get(1)).toMatchObject({ title: "Otro", progress: p });
	});

	it("the new history in words: moved, retyped, closed another way, relations, archived", () => {
		expect(said(ev("arq", "reparented", { parentId: [3, 20] }))).toBe(
			"@arq la movió de «Pantallas» a «Login con OAuth»",
		);
		expect(said(ev("owner", "reparented", { parentId: [3, null] }), "bug")).toBe(
			"Vos lo moviste de «Pantallas» a sin padre",
		);
		expect(said(ev("arq", "type-changed", { type: ["task", "story"] }))).toBe(
			"@arq cambió el tipo de Tarea a Historia",
		);
		expect(said(ev("qa", "resolution", { resolution: [null, "wontdo"] }))).toBe(
			"@qa la cerró: no se hace",
		);
		expect(
			said(ev("qa", "resolution", { resolution: [null, "duplicate"], duplicateOf: [null, 12] })),
		).toBe("@qa la cerró: duplicada de #12");
		expect(said(ev("dev", "link", { kind: "dep", ref: "23" }))).toBe(
			"@dev la marcó bloqueada por #23",
		);
		expect(said(ev("dev", "link", { kind: "relates", ref: "30" }))).toBe(
			"@dev la marcó relacionada con #30",
		);
		expect(said(ev("owner", "unlink", { kind: "relates", ref: "30" }))).toBe(
			"Vos quitaste la relación «relacionada con #30»",
		);
		expect(said(ev("owner", "archived", {}), "epic")).toBe("Vos archivaste la épica");
		expect(typeNoun("bug")).toBe("el bug");
		expect(TYPE.story).toBe("Historia");
	});
});

describe("the agent's note (#526, ux-detalle §5.1)", () => {
	const ev = (actor: string, at: string, note: unknown, kind = "note") => ({
		id: 1,
		actor,
		kind,
		data: { note, messageId: null },
		at,
	});
	it("who wrote it, and whether it is still theirs", () => {
		expect(noteTitle({ by: "dev" }, "dev")).toBe("Nota de @dev");
		expect(noteTitle({ by: "arq" }, "dev")).toBe("Nota de @arq (responsable anterior)");
		expect(noteTitle({ by: "dev" }, null)).toBe("Nota de @dev");
		expect(noteTitle({ by: null }, "dev")).toBe("Nota del agente");
	});
	it("always «sin verificar», with its date when there is one", () => {
		expect(noteWhen(null)).toBe("sin verificar");
		expect(noteWhen("2026-12-14T10:12:00")).toBe("sin verificar · 14 dic 10:12");
	});
	it("the ones before: from the history, newest first, without the one in force", () => {
		const events = [
			ev("arq", "2026-12-12T09:00:00Z", "uno"),
			ev("dev", "2026-12-14T10:12:00Z", "vigente"),
			ev("dev", "2026-12-13T08:00:00Z", "dos"),
			ev("dev", "2026-12-13T09:00:00Z", null),
			ev("dev", "2026-12-13T09:30:00Z", "x", "updated"),
		];
		expect(earlierNotes(events, { at: "2026-12-14T10:12:00Z" }).map((n) => n.text)).toEqual([
			"dos",
			"uno",
		]);
	});
});
