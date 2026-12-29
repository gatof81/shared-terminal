// The words of the Manager's Ajustes and Memoria (8B·9): what the resets
// say they take and keep (spec-8b-ajustes §6.2, §7) and what a line of its
// memory shows.

import { describe, expect, it } from "vitest";
import { ApiError } from "./http.js";
import {
	CRITICAL_PROMISE,
	indexLines,
	instructionsRoom,
	memoryDeleteFailed,
	memoryGroup,
	memoryLineText,
	REMOVED_TEXT,
	resetDoneText,
	resetMemoryText,
	resetRefusal,
	savedOn,
	timezoneLine,
	utf8Bytes,
} from "./managerWords.js";

describe("managerPages words", () => {
	it("the memory reset says the files go only when there is native memory (§7)", () => {
		expect(resetMemoryText(true, 4)).toMatch(
			/^Se borra su memoria: los 4 recuerdos y su índice, y las transcripciones y registros de su sesión\. Lo que anotó se archiva/,
		);
		expect(resetMemoryText(true, 1)).toMatch(/^Se borra su memoria: 1 recuerdo y su índice, y las/);
		expect(resetMemoryText(false, 4)).toMatch(/^Lo que anotó se archiva/);
		// What stays, and where what goes may still be (spec-8b1b §6).
		expect(resetMemoryText(true, 2)).toContain(
			"\n\nQuedan tus conversaciones y lo escrito en ellas, lo archivado, los proyectos que puede leer, su perfil y las copias de seguridad. Lo que se borra acá puede seguir en esas conversaciones y copias, y en lo que ya recibió el proveedor del modelo.",
		);
		// Without native memory nothing is purged: the transcripts stay, and it says so (#1637).
		expect(resetMemoryText(false, 2)).toContain(
			"\n\nQuedan tus conversaciones y lo escrito en ellas, las transcripciones y registros de su sesión, lo archivado, los proyectos que puede leer, su perfil y las copias de seguridad. Lo que se borra acá puede seguir en esas conversaciones, transcripciones y copias, y en lo que ya recibió el proveedor del modelo.",
		);
		expect(resetMemoryText(false)).not.toContain("Se borra");
	});

	it("B11 the memory reset never says it forgets, nor promises anything of a temporary copy (D3)", () => {
		for (const t of [resetMemoryText(true, 3), resetMemoryText(false)])
			expect(t).not.toMatch(/olvid|\/tmp|temporal|adjunto|lectura/i);
	});

	it("taking a project away never says it forgets (RV10)", () => {
		expect(REMOVED_TEXT("Proyecto B")).toContain("No olvida lo que ya leyó");
		expect(REMOVED_TEXT("Proyecto B")).toMatch(/^Quitaste Proyecto B\. Desde ahora/);
	});

	it("each refusal says nothing changed or that repeating is safe", () => {
		expect(resetRefusal("busy")).toContain("no se cambió nada");
		expect(resetRefusal("session-stopped")).toContain("No se borró nada");
		expect(resetRefusal(undefined)).toContain("Repetirlo es seguro");
		// Half-way through the purge: something went, so never «nothing changed».
		expect(resetRefusal("busy", "purge")).toContain("se completa lo que falta");
		expect(resetRefusal("busy", "purge")).not.toContain("no se cambió nada");
		expect(resetRefusal("purge-failed", "purge")).toContain("Repetirlo es seguro");
	});

	it("a reset that landed says what it did", () => {
		expect(
			resetDoneText({
				scope: "memory",
				memoryFilesDeleted: 1,
				knowledgeArchived: 0,
				sessionFilesDeleted: 7,
			}),
		).toBe(
			"Listo: se borraron 1 archivo de su memoria y 7 de las transcripciones y registros de su sesión, y se archivaron 0 entradas de lo que anotó.",
		);
	});

	it("a memory line: its description, else its first line of text, else its name", () => {
		const f = (description: string | null, text: string | null) => ({
			file: "x.md",
			frontmatter: { name: null, description, type: null },
			text,
		});
		expect(memoryLineText(f("Listas cortas", "otra cosa"))).toBe("Listas cortas");
		expect(memoryLineText(f(null, "# Título\n\nPrimera línea\n"))).toBe("Primera línea");
		expect(memoryLineText(f("", null))).toBe("x.md");
	});
});

describe("Perfil and Memoria words (8B.1-a)", () => {
	it("the critical-thinking line says what the rules ask, and that the first line may be an unmarked deduction (#1423)", () => {
		// With Opus, the first line kept a deduction unmarked in 7 of 10 even after the
		// protocol asked for it there: the line no longer promises what only the model's
		// rules ask (spec-8b1a amendment 11).
		expect(CRITICAL_PROMISE).toBe(
			"Con cualquier estilo, sus reglas le piden separar lo que sabe de lo que deduce y decirte cuando algo no cierra. La primera línea de una respuesta puede ser una deducción sin marcar: el detalle y la procedencia están debajo.",
		);
		expect(CRITICAL_PROMISE).not.toContain("no se apaga");
	});
	it("the room of the instructions: by UTF-8 bytes, never said as bytes", () => {
		expect(utf8Bytes("ñ")).toBe(2);
		expect(instructionsRoom(0)).toEqual({ text: "Queda el 100 % del espacio", over: false });
		expect(instructionsRoom(120).text).toBe("Queda el 92 % del espacio");
		expect(instructionsRoom(1400).text).toBe("Queda poco espacio (6 %)");
		expect(instructionsRoom(1495).text).toBe("Queda menos del 1 % del espacio");
		expect(instructionsRoom(1501)).toEqual({
			text: "No entra: sobra un 1 %. Acortalo para guardar.",
			over: true,
		});
	});

	it("the time zone: one line when they agree, both and a button when not", () => {
		expect(timezoneLine("UTC", "UTC").use).toBeNull();
		const other = timezoneLine("America/Argentina/Buenos_Aires", "Europe/Madrid");
		expect(other.text).toMatch(/^Tu zona guardada es .+; este dispositivo está en .+\.$/);
		expect(other.use).toMatch(/^Usar /);
	});

	it("a memory's kind, date and index", () => {
		expect(memoryGroup("user")).toBe("Quién sos");
		expect(memoryGroup("feedback")).toBe("Cómo trabajás");
		expect(memoryGroup(null)).toBe("Otros recuerdos");
		const now = new Date(2026, 11, 23);
		expect(savedOn("2026-12-18T10:00:00", now)).toBe("guardado el 18-12");
		expect(savedOn("2025-12-18T10:00:00", now)).toBe("guardado el 18-12-2025");
		expect(savedOn("ayer", now)).toBeNull();
		expect(
			indexLines(
				"- [Listas cortas](listas-cortas.md) — lo trabado arriba\n\n- [Semana](semana.md)\notra cosa",
			),
		).toEqual(["Listas cortas — lo trabado arriba", "Semana", "otra cosa"]);
	});

	it("a failed delete says why", () => {
		expect(memoryDeleteFailed(new ApiError(409, "busy", "busy"), "Ada")).toBe(
			"No se borró: Ada está respondiendo. Probá cuando termine.",
		);
		expect(memoryDeleteFailed(new ApiError(409, "session-stopped", "x"), "Ada")).toMatch(
			/sesión está detenida/,
		);
		expect(memoryDeleteFailed(new Error("x"), "Ada")).toMatch(/no hay conexión/);
		expect(memoryDeleteFailed(new ApiError(500, null, "x"), "Ada")).toMatch(
			/el servidor respondió/,
		);
	});
});
