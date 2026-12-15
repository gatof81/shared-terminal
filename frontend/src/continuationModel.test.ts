import { describe, expect, it } from "vitest";
import {
	type Continuation,
	continuationHead,
	continuationLimit,
	continuationLine,
	continuationOf,
	continuationResult,
	continuationUsage,
	continuationWhat,
	continuationWhy,
	deliveredContinuation,
} from "./continuationModel.js";

const c = (over: Partial<Continuation> = {}): Continuation => ({
	event: "E1",
	reasonCode: "unblocked",
	ref: null,
	actor: null,
	taskId: 22,
	version: 3,
	destination: "work",
	title: "Optimizar CI",
	...over,
});

describe("continuationModel (#526, ux-detalle §4)", () => {
	it("reads only the structured fields; anything malformed is not a continuation", () => {
		expect(
			continuationOf({ event: "E2", taskId: 7, reasonCode: "next", destination: "task-topic" }),
		).toMatchObject({
			event: "E2",
			taskId: 7,
			destination: "task-topic",
			version: null,
		});
		expect(continuationOf({ event: "E9", taskId: 7 })).toBeNull();
		expect(continuationOf({ event: "E1", taskId: "x" })).toBeNull();
		expect(continuationOf(null)).toBeNull();
	});

	it.each([
		["scope-approved", { ref: "18" }, "aprobaste el alcance de #18"],
		["assigned", { actor: "owner" }, "se la asignaste"],
		["assigned", { actor: "arq" }, "@arq se la asignó"],
		["unblocked", {}, "se desbloqueó"],
		["next", {}, "terminó lo anterior y es su próxima tarea lista"],
		["review", { event: "E3" as const }, "pasó a revisión (versión 3)"],
		["restart", { event: "E4" as const }, "el servidor volvió a arrancar"],
		["otra-cosa", {}, "cambió su estado"],
	])("why %s", (reasonCode, over, said) => {
		expect(continuationWhy(c({ reasonCode, ...over }))).toBe(said);
	});

	it("the note's two lines: what, who and why; «sin trabajo enlazado» only when it went to the topic", () => {
		expect(continuationHead(c(), "dev")).toBe("Shared Terminal · @dev sigue con #22");
		expect(continuationHead(c({ event: "E3" }), "qa")).toBe("Shared Terminal · @qa revisa #22");
		expect(continuationLine(c())).toBe("porque se desbloqueó");
		expect(continuationLine(c({ destination: "task-topic" }))).toBe(
			"porque se desbloqueó · sin trabajo enlazado: lo crea y sigue ahí",
		);
		// A review never needs a work.
		expect(
			continuationLine(c({ event: "E3", reasonCode: "review", destination: "task-topic" })),
		).toBe("porque pasó a revisión (versión 3)");
		expect(continuationWhat(c())).toBe("seguir con #22 «Optimizar CI»");
		expect(continuationWhat(c({ event: "E3", title: null }))).toBe("revisar #22");
	});

	it("what became of it, for the record", () => {
		expect(
			continuationResult({ delivery: "delivered", heldReason: null, deliveryNote: null }),
		).toEqual({
			text: "entregada",
			tone: "ok",
		});
		expect(
			continuationResult({
				delivery: "suppressed",
				heldReason: null,
				deliveryNote: "continuidad observando: se habría entregado a @dev",
			}),
		).toEqual({ text: "se habría entregado (observando)", tone: "off" });
		expect(
			continuationResult({ delivery: "held", heldReason: "loop", deliveryNote: null }).text,
		).toBe("retenida: sin avances");
		expect(
			continuationResult({ delivery: "held", heldReason: "agent-daily-cap", deliveryNote: null })
				.text,
		).toBe("retenida: tope de 24\u00a0h");
		expect(
			continuationResult({ delivery: "held", heldReason: "task-budget", deliveryNote: null }).text,
		).toBe("retenida: sin presupuesto");
		expect(
			continuationResult({
				delivery: "suppressed",
				heldReason: null,
				deliveryNote: "no se entregó: la tarea está bloqueada",
			}),
		).toEqual({ text: "no se entregó: la tarea está bloqueada", tone: "muted" });
	});

	it("the limit and the use of the last 24 h (never «hoy»)", () => {
		expect(continuationLimit({ limitedBy: null })).toBeNull();
		expect(continuationLimit({ limitedBy: "automation-observe" })).toBe(
			"Ahora solo observa: la Automatización está en Observando.",
		);
		expect(continuationLimit({ limitedBy: "stopped" })).toBe(
			"Ahora no pide nada: se detuvo todo en el servidor.",
		);
		expect(continuationUsage({ today: [], dailyCap: 20, windowHours: 24 })).toBeNull();
		expect(
			continuationUsage({
				today: [
					{ agent: "dev", used: 12 },
					{ agent: "qa", used: 20 },
				],
				dailyCap: 20,
				windowHours: 24,
			}),
		).toBe("Últimas 24\u00a0h: @dev 12 de 20 · @qa 20 de 20 (tope)");
	});

	it("a message is a continuation only by its structured field, and only from Shared Terminal", () => {
		const wait_json = JSON.stringify({
			id: 9,
			kind: "continuation",
			event: "E1",
			reasonCode: "assigned",
			taskId: 4,
		});
		expect(deliveredContinuation({ from_id: "system", wait_json })?.taskId).toBe(4);
		expect(deliveredContinuation({ from_id: "dev", wait_json })).toBeNull();
		expect(
			deliveredContinuation({ from_id: "system", wait_json: '{"kind":"pr-checks"}' }),
		).toBeNull();
		expect(deliveredContinuation({ from_id: "system", wait_json: "{roto" })).toBeNull();
		expect(deliveredContinuation({ from_id: "system", wait_json: null })).toBeNull();
	});
});
