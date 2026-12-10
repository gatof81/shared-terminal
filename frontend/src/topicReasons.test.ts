import { describe, expect, it } from "vitest";
import { linkSpec, primaryReason, reasonsText } from "./topicReasons.js";

describe("topicReasons: the words of a batch's reasons (#893 R-B)", () => {
	it("one reason, several in one sentence (each «tiene» said once), the others after", () => {
		expect(reasonsText(["work-open"])).toBe("tiene un trabajo sin limpiar");
		expect(reasonsText(["work-open", "task-open"], [4])).toBe(
			"tiene un trabajo sin limpiar y una tarea sin terminar",
		);
		expect(reasonsText(["message-active", "question-open", "task-open"], [4, 5])).toBe(
			"tiene mensajes en cola o en curso, una pregunta sin responder y 2 tareas sin terminar",
		);
		expect(reasonsText(["task-open"], [1, 2, 3, 4, 5])).toBe("tiene 5 o más tareas sin terminar");
		expect(reasonsText(["not-archived"])).toBe("no está archivado: archivalo antes de eliminarlo");
	});

	it("task-open: one id is its task, several or none the board", () => {
		expect(linkSpec("task-open", [9])).toEqual({ label: "Ver tarea ›", to: { task: 9 } });
		expect(linkSpec("task-open", [9, 10])?.to).toBe("board");
		expect(linkSpec("task-open")?.label).toBe("Ver en el tablero ›");
		expect(linkSpec("question-open")).toEqual({ label: "Responder ›", to: "inbox" });
		expect(linkSpec("not-found")).toBeNull();
	});

	it("the line's one way to act is the most pressing reason", () => {
		expect(primaryReason(["work-open", "task-open"])).toBe("task-open");
		expect(primaryReason(["message-active", "question-open"])).toBe("question-open");
		expect(primaryReason(["retry"])).toBeUndefined();
	});

	it("wait-open (#345): its words, its topic, and last of the reasons", () => {
		expect(reasonsText(["wait-open", "work-open"])).toBe(
			"tiene una espera de GitHub sin cumplir y un trabajo sin limpiar",
		);
		expect(linkSpec("wait-open")).toEqual({ label: "Abrir tema ›", to: "topic" });
		expect(primaryReason(["wait-open", "work-open"])).toBe("work-open");
		expect(primaryReason(["wait-open"])).toBe("wait-open");
	});
});
