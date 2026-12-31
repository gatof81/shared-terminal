import { describe, expect, it } from "vitest";
import {
	type AgentLoad,
	busyReason,
	planRecreate,
	progressTitle,
	type RecreateStep,
	recreateConfirm,
	runRecreate,
} from "./recreateModel.js";
import type { SessionStatus } from "./sessionActions.js";

const free = (name: string, over: Partial<AgentLoad> = {}): AgentLoad => ({
	name,
	sessionId: `s-${name}`,
	running: [],
	runningIn: [],
	queue: [],
	pending: 0,
	...over,
});
const ref = { id: 1, conversationId: "c1", work: null };

describe("busyReason", () => {
	it("is null for a free agent", () => expect(busyReason(free("a"))).toBeNull());
	it("names a message in course over a queue", () => {
		expect(busyReason(free("a", { running: [1], pending: 2 }))).toBe("tiene un mensaje en curso");
		expect(busyReason(free("a", { runningIn: [ref] }))).toBe("tiene un mensaje en curso");
	});
	it("names a queue", () => {
		expect(busyReason(free("a", { pending: 1 }))).toBe("tiene mensajes en cola");
	});
});

describe("planRecreate", () => {
	it("keeps the order and names who is skipped and why", () => {
		const status: Record<string, SessionStatus> = {
			"s-a": "running",
			"s-b": "running",
			"s-c": "failed",
		};
		const plan = planRecreate(
			[free("a"), free("b", { running: [3] }), free("c"), free("d")],
			(sid) => status[sid],
		);
		expect(plan.go).toEqual(["a"]);
		expect(plan.skip).toEqual([
			{ agent: "b", reason: "tiene un mensaje en curso" },
			{ agent: "c", reason: "su sesión falló al crearse" },
			{ agent: "d", reason: "no se encontró su sesión" },
		]);
	});
});

describe("recreateConfirm", () => {
	it("says who goes, who is skipped, what is lost and what is kept", () => {
		const w = recreateConfirm({
			go: ["a", "b"],
			skip: [{ agent: "c", reason: "tiene mensajes en cola" }],
		});
		expect(w.title).toBe("Recrear 2 agentes");
		expect(w.confirmLabel).toBe("Recrear 2 agentes");
		expect(w.message).toContain("@a, @b");
		expect(w.message).toContain("Se saltean: @c (tiene mensajes en cola).");
		expect(w.message).toContain("paquetes instalados");
		expect(w.message).toContain(
			"Se conserva el workspace, las conversaciones, los MCP y el login.",
		);
	});
	it("speaks of one agent", () => {
		const w = recreateConfirm({ go: ["a"], skip: [] });
		expect(w.title).toBe("Recrear a @a");
		expect(w.confirmLabel).toBe("Recrear");
		expect(w.message).not.toContain("Se saltean");
	});
});

describe("runRecreate", () => {
	it("goes one at a time, skips who became busy and goes on after a failure", async () => {
		const live: Record<string, AgentLoad> = { a: free("a"), b: free("b"), c: free("c") };
		const calls: string[] = [];
		let inFlight = 0;
		const seen: string[] = [];
		const steps = await runRecreate(
			{ go: ["a", "b", "c"], skip: [{ agent: "d", reason: "tiene mensajes en cola" }] },
			{
				current: (n) => live[n] ?? null,
				statusOf: () => "running",
				recreate: async (sid) => {
					inFlight++;
					expect(inFlight).toBe(1);
					calls.push(sid);
					// While @a is recreated, @b takes a message.
					if (sid === "s-a") live.b = free("b", { pending: 1 });
					await Promise.resolve();
					inFlight--;
					return sid === "s-a" ? "No se pudo poner en marcha «a»." : null;
				},
				onChange: (s) => seen.push(progressTitle(s)),
			},
		);
		expect(calls).toEqual(["s-a", "s-c"]);
		expect(steps.map((s: RecreateStep) => [s.agent, s.state])).toEqual([
			["a", "failed"],
			["b", "skipped"],
			["c", "done"],
			["d", "skipped"],
		]);
		expect(steps[0]!.reason).toBe("No se pudo poner en marcha «a».");
		expect(steps[1]!.reason).toBe("tiene mensajes en cola");
		expect(seen).toContain("Recreando 1 de 3: @a…");
		expect(seen.at(-1)).toBe("1 recreado · 1 falló · 2 salteados");
	});
	it("a failure thrown is said in words, not raw", async () => {
		const steps = await runRecreate(
			{ go: ["a"], skip: [] },
			{
				current: () => free("a"),
				statusOf: () => "stopped",
				recreate: () => Promise.reject(new Error("boom")),
				onChange: () => {},
			},
		);
		expect(steps[0]).toEqual({ agent: "a", state: "failed", reason: "no se pudo completar" });
	});
});
