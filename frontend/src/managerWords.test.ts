// The words of the Manager's Ajustes and Memoria (8B·9): what the resets
// say they take and keep (spec-8b-ajustes §6.2, §7) and what a line of its
// memory shows.

import { describe, expect, it } from "vitest";
import {
	memoryLineText,
	REMOVED_TEXT,
	resetDoneText,
	resetMemoryText,
	resetRefusal,
} from "./managerWords.js";

describe("managerPages words", () => {
	it("the memory reset says the files go only when there is native memory (§7)", () => {
		expect(resetMemoryText(true)).toContain("su memoria (se borra)");
		expect(resetMemoryText(false)).not.toContain("se borra");
		for (const t of [resetMemoryText(true), resetMemoryText(false)])
			expect(t).toContain("las copias de seguridad");
	});

	it("taking a project away never says it forgets (RV10)", () => {
		expect(REMOVED_TEXT("Proyecto B")).toContain("No olvida lo que ya leyó");
		expect(REMOVED_TEXT("Proyecto B")).toMatch(/^Quitaste Proyecto B\. Desde ahora/);
	});

	it("each refusal says nothing changed or that repeating is safe", () => {
		expect(resetRefusal("busy")).toContain("no se cambió nada");
		expect(resetRefusal("session-stopped")).toContain("No se borró nada");
		expect(resetRefusal(undefined)).toContain("Repetirlo es seguro");
	});

	it("a reset that landed says what it did", () => {
		expect(resetDoneText({ scope: "memory", memoryFilesDeleted: 1, knowledgeArchived: 0 })).toBe(
			"Listo: se borraron 1 archivo de su memoria y se archivaron 0 entradas de lo que anotó.",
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
