import { describe, expect, it, vi } from "vitest";
import type { AcpAgents, AcpEvent } from "./agents.js";
import { startAcpPush } from "./push.js";

function setup() {
	let listener: ((owner: string, ev: AcpEvent) => void) | null = null;
	const acp = {
		onEvent: (fn: typeof listener) => {
			listener = fn;
			return () => {
				listener = null;
			};
		},
		message: vi.fn(async () => ({ project_id: "p1", conversation_id: "c1" })),
	} as unknown as AcpAgents;
	const send = vi.fn(async () => {});
	const stop = startAcpPush(acp, send);
	const emit = (ev: unknown) => listener?.("u1", ev as AcpEvent);
	const flush = () => new Promise((r) => setTimeout(r, 0));
	return { send, emit, flush, stop };
}

const question = (id: number, state: string) => ({
	type: "question",
	question: {
		id,
		agent: "qa",
		message_id: 7,
		state,
		request: JSON.stringify({ message: "¿Sigo?" }),
	},
});
const message = (id: number, state: string, reviewed_at: string | null = null) => ({
	type: "message",
	message: { id, to_id: "dev", state, reviewed_at, project_id: "p1", conversation_id: null },
});
const task = (id: number, parentId: number | null, status: string) => ({
	type: "task",
	// v43: only an epic's close is a notice (a root task, a story or a bug is not).
	task: {
		id,
		parentId,
		type: parentId === null ? "epic" : "task",
		status,
		title: "Lanzar R-B",
		projectId: "p1",
	},
});

describe("ACP push notices (#893)", () => {
	it("an open question, once, to its topic", async () => {
		const { send, emit, flush } = setup();
		emit(question(1, "open"));
		emit(question(1, "open"));
		emit(question(1, "answered"));
		emit(question(2, "delivered"));
		await flush();
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith("u1", {
			title: "@qa te pregunta",
			body: "¿Sigo?",
			url: "#/projects/p1/c/c1",
			tag: "acp-question-1",
			kind: "question",
		});
	});

	it("a message that became uncertain, once; reviewed or other states never", async () => {
		const { send, emit, flush } = setup();
		emit(message(5, "running"));
		emit(message(5, "uncertain"));
		emit(message(5, "uncertain"));
		emit(message(6, "uncertain", "2026-01-01T00:00:00.000Z"));
		await flush();
		expect(send).toHaveBeenCalledTimes(1);
		expect(send.mock.calls[0][1]).toMatchObject({ url: "#/projects/p1", tag: "acp-uncertain-5" });
	});

	it("an epic done, once; a loose root task, a child, another status or one the person closed never", async () => {
		const { send, emit, flush } = setup();
		emit(task(3, null, "review"));
		emit({ type: "task", task: { ...task(6, null, "done").task, type: "task" } });
		emit(task(4, 3, "done"));
		emit({ type: "task", task: { ...task(5, null, "done").task, doneBy: "owner" } });
		emit(task(3, null, "done"));
		emit(task(3, null, "done"));
		await flush();
		expect(send).toHaveBeenCalledTimes(1);
		expect(send.mock.calls[0][1]).toEqual({
			title: "Objetivo terminado",
			body: "Lanzar R-B",
			url: "#/projects/p1/tasks/3",
			tag: "acp-goal-3",
			kind: "goal",
		});
	});

	it("a failed send is logged, never thrown into the bus; stop unsubscribes", async () => {
		const { send, emit, flush, stop } = setup();
		send.mockRejectedValueOnce(new Error("push down"));
		expect(() => emit(message(9, "uncertain"))).not.toThrow();
		await flush();
		stop();
		emit(message(10, "uncertain"));
		await flush();
		expect(send).toHaveBeenCalledTimes(1);
	});
});
