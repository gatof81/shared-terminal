// managerWords.ts — the words of the Manager's Ajustes and Memoria (8B·9,
// managerPages.ts): what the resets say they take and keep, a refusal, a
// line of its memory; and of its name and colour (8B.1-a,
// ux-8b1a-detalle §1.4, §1.5, §2). A leaf, so its tests load no page.

import type { AgentMemoryFile } from "./api.js";
import { managerLabel } from "./personalSpace.js";

export const REMOVED_TEXT = (name: string) =>
	`Quitaste ${name}. Desde ahora ${managerLabel()} no puede leerlo. No olvida lo que ya leyó: puede seguir en sus conversaciones y en su memoria, y aparecer en una respuesta.`;

export const resetContextText = () =>
	`${managerLabel()} empieza cada conversación sin recordar lo conversado.\n\nSe conserva: tus conversaciones, su memoria y lo que anotó.`;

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
			return `${managerLabel()} está respondiendo. Probá de nuevo cuando termine: no se cambió nada.`;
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

// ── Its name and colour (8B.1-a) ────────────────────────────────────────────

/** Under «Nombre» when «Crear mi Manager» is checked (ux-8b1a-detalle §1.5). */
export const NEW_MANAGER_NAME_HELP = "Cómo se va a llamar. Lo cambiás cuando quieras en Ajustes.";

/**
 * The six hues it can take, in the order they show (ux-8b1a-detalle §2):
 * each passes the name's contrast test (agentNameContrast.test.ts) and keeps
 * a white initial ≥ 5.3:1 on its avatar. Rosa is the one it always had.
 */
export const MANAGER_PALETTE: ReadonlyArray<{ hue: number; name: string }> = [
	{ hue: 341, name: "Rosa" },
	{ hue: 35, name: "Ocre" },
	{ hue: 95, name: "Oliva" },
	{ hue: 160, name: "Verde" },
	{ hue: 210, name: "Azul" },
	{ hue: 265, name: "Violeta" },
];

export const DISPLAY_NAME_MAX = 32;

/** The backend's comparison (managerProfile.ts `nameKey`): NFC, lower case, no separators. */
export function nameKey(s: string): string {
	return s
		.normalize("NFC")
		.toLowerCase()
		.replace(/[\p{Z}\p{P}\p{S}\s]/gu, "");
}

/** What the backend refuses as `display-name-reserved` (managerProfile.ts), by `nameKey`. */
const RESERVED_KEYS = new Set(
	["owner", "system", "all", "persona", "vos", "sistema", "shared terminal"].map(nameKey),
);

/**
 * Why a name cannot be its name, in the words of ux-8b1a-detalle §1.4, or
 * null. The browser's check before sending: the same rules as the backend
 * (managerProfile.ts `displayNameOf`), so a refusal there is rare — and
 * `nameError` words it. `otherAgents`: the person's other agents' names.
 */
export function nameProblem(raw: string, otherAgents: readonly string[]): string | null {
	if (/[@]/u.test(raw)) return "Sin «@»: se confundiría con una mención.";
	// Controls (line breaks included), invisible format characters, the two Unicode line breaks.
	if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(raw))
		return "Solo letras, números, espacios y signos, en una línea.";
	const name = raw.normalize("NFC").trim();
	const length = [...name].length;
	if (length === 0) return "Escribí un nombre.";
	if (length > DISPLAY_NAME_MAX) return `Hasta ${DISPLAY_NAME_MAX} caracteres (tiene ${length}).`;
	const key = nameKey(name);
	if (!key) return "Solo letras, números, espacios y signos, en una línea.";
	if (RESERVED_KEYS.has(key)) return nameError("display-name-reserved", undefined, name);
	const taken = otherAgents.find((a) => nameKey(a) === key);
	if (taken) return nameError("display-name-taken", taken);
	return null;
}

/** A refused save of the name (400), by its code (spec-8b1a §2). */
export function nameError(code: string | undefined, agent?: string, name = ""): string {
	switch (code) {
		case "display-name-reserved":
			return `${name || "Ese nombre"} lo usa Shared Terminal. Elegí otro nombre.`;
		case "display-name-taken":
			return `Ya tenés un agente que se llama así${agent ? ` (@${agent})` : ""}. Elegí otro nombre.`;
		default:
			// The browser did not see it (another tab, a rule of its own): the rules in one line.
			return "Ese nombre no se puede usar: una línea, hasta 32 caracteres y sin «@».";
	}
}
