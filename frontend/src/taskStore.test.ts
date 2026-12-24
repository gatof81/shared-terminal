/**
 * taskStore.test.ts — the order of answers and live frames (network and
 * socket mocked): an answer that lands late never undoes what arrived while
 * it was on its way, whether the board's, one task's or a write's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpTask } from "./api.js";

const live = vi.hoisted(() => ({ on: null as null | ((ev: unknown) => void) }));
vi.mock("./acpLive.js", () => ({
	subscribeAcp: (fn: (ev: unknown) => void) => {
		live.on = fn;
		return () => {
			live.on = null;
		};
	},
}));
vi.mock("./projectRail.js", () => ({ onRailChange: () => {}, railWorks: () => [] }));
vi.mock("./automationStore.js", () => ({ automationOf: () => null }));
vi.mock("./components/toast.js", () => ({ showToast: vi.fn() }));
const api = vi.hoisted(() => ({ acpTasks: vi.fn(), acpTask: vi.fn() }));
vi.mock("./api.js", () => api);

const store = await import("./taskStore.js");

const goal = (t: Partial<AcpTask> = {}): AcpTask =>
	({
		id: 30,
		projectId: "p",
		parentId: null,
		title: "G",
		status: "doing",
		assignee: null,
		priority: "normal",
		blockedReason: null,
		version: 1,
		originKey: "m:1",
		requestsUsed: 0,
		budget: { used: 150, limit: 150, exhausted: true },
		taskBudget: { used: 0, limit: 40, exhausted: false },
		links: [],
		activity: [],
		dependencies: [],
		doneAt: null,
		...t,
	}) as AcpTask;
const running = {
	kind: "running" as const,
	agent: "dev",
	conversationId: null,
	since: null,
	messageId: 7,
};
const done = { type: "message", message: { id: 7, to_id: "dev", state: "done", task_id: 30 } };
const row = () => store.boardNow("p")!.tasks.get(30)!;
function later<T>() {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

async function shown(t: AcpTask): Promise<void> {
	api.acpTasks.mockResolvedValueOnce({ open: [t], done: [], nextOpen: null, nextDone: null });
	store.needTasks("p");
	live.on!({ type: "open", initial: true });
	await vi.waitFor(() => expect(store.boardNow("p")).not.toBeNull());
}

beforeEach(() => {
	store.resetTasks();
	vi.clearAllMocks();
});

describe("late answers", () => {
	it("a read that left before a raise keeps the raised limit, whichever lands first", async () => {
		await shown(goal());
		const read = later<{ task: AcpTask }>();
		api.acpTask.mockReturnValueOnce(read.promise);
		const reread = store.rereadTask(30);
		store.awaitTask().take(goal({ budget: { used: 150, limit: 200 } }));
		expect(row().budget).toEqual({ used: 150, limit: 200, exhausted: false, warn: false });
		read.resolve({ task: goal() });
		expect((await reread)!.budget!.limit).toBe(200);
		expect(row().budget!.limit).toBe(200);
	});

	it("a run that ended while a task was read is not shown running again", async () => {
		await shown(goal({ activity: [running] }));
		const read = later<{ task: AcpTask }>();
		api.acpTask.mockReturnValueOnce(read.promise);
		const reread = store.rereadTask(30);
		live.on!(done);
		expect(row().activity).toEqual([]);
		read.resolve({ task: goal({ activity: [running] }) });
		expect((await reread)!.activity).toEqual([]);
		expect(row().activity).toEqual([]);
	});

	it("nor by a write's own answer", async () => {
		await shown(goal({ activity: [running] }));
		const answer = store.awaitTask();
		live.on!(done);
		answer.take(goal({ version: 2, status: "review", activity: [running] }));
		expect(row()).toMatchObject({ status: "review", version: 2, activity: [] });
	});

	it("a page read before a write lands under it", async () => {
		await shown(goal());
		const page = later<unknown>();
		api.acpTasks.mockReturnValueOnce(page.promise);
		const load = store.reloadTasks();
		store.awaitTask().take(goal({ budget: { used: 150, limit: 200 } }));
		page.resolve({ open: [goal()], done: [], nextOpen: null, nextDone: null });
		await load;
		expect(row().budget!.limit).toBe(200);
	});

	it("an answer for another account changes nothing", async () => {
		await shown(goal());
		const answer = store.awaitTask();
		store.resetTasks();
		answer.take(goal({ version: 9, title: "other" }));
		expect(store.boardNow("p")).toBeNull();
	});
});
