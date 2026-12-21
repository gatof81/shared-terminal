// managerWords.ts — the words of the Manager's Ajustes and Memoria (8B·9,
// managerPages.ts): what the resets say they take and keep, a refusal, a
// line of its memory. A leaf, so its tests load no page.

import type { AgentMemoryFile } from "./api.js";

export const REMOVED_TEXT = (name: string) =>
	`Quitaste ${name}. Desde ahora el Manager no puede leerlo. No olvida lo que ya leyó: puede seguir en sus conversaciones y en su memoria, y aparecer en una respuesta.`;

export const RESET_CONTEXT_TEXT =
	"El Manager empieza cada conversación sin recordar lo conversado.\n\nSe conserva: tus conversaciones, su memoria y lo que anotó.";

/** Without native memory (spec-8b-ajustes §7) there are no files to delete: the text does not say so. */
export function resetMemoryText(nativeMemory: boolean): string {
	return `Deja de usarse: lo conversado, ${
		nativeMemory ? "su memoria (se borra) y " : ""
	}lo que anotó (se archiva, con tus ideas y decisiones).\n\nSe conserva: tus conversaciones, los proyectos que puede leer, sus ajustes y las copias de seguridad.`;
}

/** A refused reset, in the dialog's words: what to do, and that nothing broke. */
export function resetRefusal(code: string | undefined): string {
	switch (code) {
		case "busy":
			return "El Manager está respondiendo. Probá de nuevo cuando termine: no se cambió nada.";
		case "session-stopped":
			return "Su sesión está detenida: ponela en marcha en Ajustes y probá de nuevo. No se borró nada.";
		case "no-manager":
			return "Ya no tenés un Manager.";
		default:
			return "No se pudo reiniciar. Repetirlo es seguro: lo que ya se hizo no se repite.";
	}
}

/** What a file says, in one line: its description, else its first line of text. */
export function memoryLineText(f: Pick<AgentMemoryFile, "file" | "frontmatter" | "text">): string {
	const first = f.text
		?.split("\n")
		.map((l) => l.trim())
		.find((l) => l !== "" && !l.startsWith("#"));
	return f.frontmatter.description?.trim() || first || f.file;
}

/** What a reset that landed says under its buttons. */
export function resetDoneText(r: {
	scope: "context" | "memory";
	memoryFilesDeleted: number;
	knowledgeArchived: number;
}): string {
	if (r.scope === "context")
		return "Listo: cada conversación empieza de nuevo desde su próximo mensaje.";
	const files = r.memoryFilesDeleted === 1 ? "1 archivo" : `${r.memoryFilesDeleted} archivos`;
	const kn = r.knowledgeArchived === 1 ? "1 entrada" : `${r.knowledgeArchived} entradas`;
	return `Listo: se borraron ${files} de su memoria y se archivaron ${kn} de lo que anotó.`;
}
