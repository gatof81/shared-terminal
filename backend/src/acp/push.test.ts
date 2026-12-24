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
		byName: vi.fn(async (_o: string, name: string) =>
			name === "ada" ? { profile: "manager" } : { profile: "developer" },
		),
		managerProfile: vi.fn(async () => ({ displayName: "Ada" })),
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
	// v45: only an epic's close is a notice (a root task, a story or a bug is not).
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
		expect(send.mock.calls[0][1]).toMatchObject({
			url: "#/projects/p1",
			tag: "acp-uncertain-5",
			body: "@dev no terminó un mensaje: revisalo.",
		});
	});

	it("an uncertain turn of the Manager names it by the person's chosen name (8B.1-a)", async () => {
		const { send, emit, flush } = setup();
		emit({ type: "message", message: { ...message(8, "uncertain").message, to_id: "ada" } });
		await flush();
		await flush();
		expect(send.mock.calls[0][1]).toMatchObject({
			body: "Ada no terminó un mensaje: revisalo.",
		});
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
			title: "Épica terminada",
			body: "Lanzar R-B",
			url: "#/projects/p1/tasks/3",
			tag: "acp-goal-3",
			kind: "goal",
		});
	});

	it("a root at 80 % (#964): «Etapa 6 · 240 de 300 pedidos (80 %)» to its task, once per limit", async () => {
		const { send, emit, flush } = setup();
		const warn = (limit: number, used: number) => ({
			type: "budget-warn",
			projectId: "p1",
			task: { id: 489, title: "Etapa 6", used, limit },
		});
		emit(warn(300, 240));
		emit(warn(300, 240));
		emit(warn(400, 320));
		await flush();
		expect(send).toHaveBeenCalledTimes(2);
		expect(send).toHaveBeenNthCalledWith(1, "u1", {
			title: "Presupuesto al 80 %",
			body: "Etapa 6 · 240 de 300 pedidos (80 %)",
			url: "#/projects/p1/tasks/489",
			tag: "acp-budget-warn-489",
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
