import { describe, expect, it } from "vitest";
import type { AcpGoal, AcpInbox, AcpMessage } from "./api.js";
import {
	badgeName,
	decisionsText,
	goalDecisions,
	inboxWaits,
	interruptionDecides,
	withoutBudgetWarnings,
} from "./waitsModel.js";

const P = "p-1";
const Q = "p-2";

const msg = (id: number, over: Partial<AcpMessage> = {}) =>
	({ id, project_id: P, state: "uncertain", result_text: null, ...over }) as AcpMessage;
const question = (id: number, project_id: string | null = P) =>
	({ id, project_id, conversation_id: null }) as AcpInbox["action"]["questions"][number];

function box(over: Partial<AcpInbox> = {}): AcpInbox {
	const b: AcpInbox = {
		count: 0,
		action: { questions: [], interrupted: [] },
		results: [],
		reports: [],
		budgets: [],
		tasksAwaiting: [],
		...over,
	};
	b.totals ??= {
		questions: b.action.questions.length,
		interrupted: b.action.interrupted.length,
		results: b.results.length,
		tasksAwaiting: (b.tasksAwaiting ?? []).reduce((n, t) => n + t.count, 0),
		budgets: b.budgets.length,
	};
	return b;
}

const budget = (taskId: number, projectId = P, scope: "goal" | "task" = "goal") => ({
	taskId,
	projectId,
	title: `t${taskId}`,
	scope,
	state: "exhausted" as const,
	used: 40,
	limit: 40,
});

describe("waitsModel: one meaning of «te esperan» (I-15)", () => {
	it("each kind, case by case: a decision or only to see, never both", () => {
		const one = (b: AcpInbox) => inboxWaits(b);
		expect(one(box({ action: { questions: [question(1)], interrupted: [] } }))).toEqual({
			decisions: 1,
			toSee: 0,
		});
		expect(one(box({ tasksAwaiting: [{ projectId: P, count: 2 }] }))).toEqual({
			decisions: 2,
			toSee: 0,
		});
		// Interrupted with no report, and with one still being written: decisions.
		expect(
			one(
				box({
					action: { questions: [], interrupted: [msg(10), msg(11)] },
					reports: [msg(90, { recovery_of: 11, state: "running" })],
				}),
			),
		).toEqual({ decisions: 2, toSee: 0 });
		// With its report finished: only to see.
		expect(
			one(
				box({
					action: { questions: [], interrupted: [msg(10)] },
					reports: [msg(90, { recovery_of: 10, state: "done", result_text: "informe" })],
				}),
			),
		).toEqual({ decisions: 0, toSee: 1 });
		// A spent budget, a root's and a task's own: one decision each.
		expect(one(box({ budgets: [budget(1), budget(1, P, "task")] }))).toEqual({
			decisions: 2,
			toSee: 0,
		});
		// Held results and unreadable projects: only to see.
		expect(
			one(
				box({
					automation: {
						held: [{ id: 1, projectId: P }] as NonNullable<AcpInbox["automation"]>["held"],
						unreadable: [{ projectId: Q, reason: null, since: null, openWaits: 2 }],
					},
				}),
			),
		).toEqual({ decisions: 0, toSee: 2 });
		// The agents' new results are in neither.
		expect(one(box({ results: [msg(5, { state: "done" })] }))).toEqual({ decisions: 0, toSee: 0 });
	});

	it("an interruption whose report finishes goes from decision to only to see", () => {
		const writing = box({
			action: { questions: [], interrupted: [msg(10)] },
			reports: [msg(90, { recovery_of: 10, state: "running" })],
		});
		expect(interruptionDecides(writing, 10)).toBe(true);
		expect(inboxWaits(writing)).toEqual({ decisions: 1, toSee: 0 });
		const done = box({
			action: { questions: [], interrupted: [msg(10)] },
			reports: [msg(90, { recovery_of: 10, state: "done", result_text: "listo" })],
		});
		expect(interruptionDecides(done, 10)).toBe(false);
		expect(inboxWaits(done)).toEqual({ decisions: 0, toSee: 1 });
	});

	it("a full page of interruptions counts the ones not listed as decisions", () => {
		const listed = [msg(1), msg(2, { project_id: Q })];
		const b = box({
			action: { questions: [], interrupted: listed },
			reports: [msg(90, { recovery_of: 2, state: "done", result_text: "informe" })],
		});
		b.totals = { ...b.totals!, interrupted: 205 };
		// 205 in all, one listed with its report: 204 decisions, 1 to see.
		expect(inboxWaits(b)).toEqual({ decisions: 204, toSee: 1 });
	});

	it("one project's scope: only its own, and the projects add up to the whole", () => {
		const b = box({
			action: {
				questions: [question(1), question(2, Q)],
				interrupted: [msg(10), msg(11, { project_id: Q })],
			},
			reports: [msg(90, { recovery_of: 11, state: "done", result_text: "informe" })],
			tasksAwaiting: [{ projectId: Q, count: 1 }],
			budgets: [budget(5, P), budget(6, Q, "task")],
		});
		expect(inboxWaits(b, P)).toEqual({ decisions: 3, toSee: 0 });
		expect(inboxWaits(b, Q)).toEqual({ decisions: 3, toSee: 1 });
		const all = inboxWaits(b);
		expect(all.decisions).toBe(inboxWaits(b, P).decisions + inboxWaits(b, Q).decisions);
		expect(all.toSee).toBe(1);
		expect(inboxWaits(null)).toEqual({ decisions: 0, toSee: 0 });
	});

	it("the badge's name holds its number and never calls what is to see a decision", () => {
		expect(badgeName({ decisions: 3, toSee: 5 })).toBe("Pendientes: 3 decisiones y 5 para ver");
		expect(badgeName({ decisions: 1, toSee: 0 })).toBe("Pendientes: 1 decisión");
		expect(badgeName({ decisions: 0, toSee: 5 })).toBe("Pendientes: 5 para ver");
		expect(badgeName({ decisions: 0, toSee: 0 })).toBe("Pendientes: nada pendiente");
		expect(decisionsText(2)).toBe("2 decisiones");
	});

	// #1283: a backend with the 80 % notice (#964 A) before this app has its row (#964 B).
	it("a root at 80 % (state warn) is neither a spent row nor a decision", () => {
		const warn = { ...budget(7), state: "warn" as const, used: 240, limit: 300 };
		const read = withoutBudgetWarnings(box({ budgets: [budget(5), warn] }));
		expect(read.budgets).toEqual([budget(5)]);
		expect(inboxWaits(read)).toEqual({ decisions: 1, toSee: 0 });
		expect(inboxWaits(read, P)).toEqual({ decisions: 1, toSee: 0 });
		// An older backend's inbox, without the list, reads as none.
		expect(
			withoutBudgetWarnings({ ...box(), budgets: undefined } as unknown as AcpInbox).budgets,
		).toEqual([]);
	});

	it("a goal's decisions: each kind of its subtree, an interruption only until its report is finished", () => {
		const g = {
			waits: { questions: 1, approvals: 2, budgets: 1, interrupted: [10, 11] },
		} as AcpGoal;
		const b = box({
			action: { questions: [], interrupted: [msg(10), msg(11)] },
			reports: [msg(90, { recovery_of: 11, state: "done", result_text: "informe" })],
		});
		expect(goalDecisions(g, b)).toBe(5);
		// Its report not read (past the page, or no inbox yet): in doubt, a decision.
		expect(goalDecisions(g, null)).toBe(6);
	});
});
