// managerWords.ts — the words of the Manager's pages (8B·9, 8B.1-b §2,
// managerPages.ts): what the resets say they take and keep, a refusal, a
// line of its memory and its «¿sigue valiendo?», what Acceso says it can and
// cannot do; and of its name and colour (8B.1-a, ux-8b1a-detalle §1.4, §1.5,
// §2). A leaf, so its tests load no page.

import type { AgentMemoryFile } from "./api.js";
import { managerLabel } from "./personalSpace.js";
import { errorText } from "./ui.js";

/** `couldSend`: it was past «Solo lee» — back on the list, it starts there (8C.1 §2.3). */
export const REMOVED_TEXT = (name: string, couldSend = false) =>
	`Quitaste ${name}. Desde ahora ${managerLabel()} no puede leerlo. No olvida lo que ya leyó: puede seguir en sus conversaciones y en su memoria, y aparecer en una respuesta.${
		couldSend ? ' Si lo volvés a agregar, empieza en "Solo lee".' : ""
	}`;

/**
 * «Qué le puede encargar» (8C.1 §9.1, ux-8c1 §4): the three modes as
 * the backend codes them. Their help promises no more than what the backend
 * refuses (a goal and a new work under a consulta); the rest is the header's.
 */
export const MODE_WORDS: ReadonlyArray<[0 | 2 | 3, string]> = [
	[0, "Solo lee"],
	[2, "Consulta y pide propuestas"],
	[3, "También encarga ejecución, con tu confirmación"],
];
/** A mode that did not save (ux-8c1 §4): the field goes back to the saved value. */
export function modeSaveError(err: unknown): string {
	const status = (err as { status?: unknown } | null)?.status;
	const why =
		typeof status !== "number" || status === 0
			? "no hay conexión con el servidor"
			: status === 400
				? "el servidor no aceptó ese valor"
				: status >= 500
					? `el servidor respondió con un error (${status})`
					: "el servidor no lo confirmó";
	return `No se guardó: ${why}. Volvé a elegir.`;
}
export const MODE_HELP = [
	"«Consulta y pide propuestas»: el equipo recibe el pedido como consulta: no puede abrir un objetivo ni un trabajo nuevo por él. Que no implemente por otra vía se lo pide el encabezado.",
	"«También encarga ejecución»: además puede pedirle que haga algo, pero el pedido no sale hasta que lo autorices en la conversación.",
] as const;

export const resetContextText = () =>
	`${managerLabel()} empieza cada conversación sin recordar lo conversado.\n\nSe conserva: tus conversaciones, su memoria y lo que anotó.`;

/**
 * «Reiniciar memoria completa» (ux-8b1a-detalle §3.4, spec-8b1b §6): what
 * goes — `n`, the memories on screen, and the transcripts and logs of its
 * session — and what stays, where it may still be. Without native memory
 * (spec-8b-ajustes §7) nothing in its container is reached: the first
 * sentence is left out. It names no temporary copy (medicion-purga-8b1b D3):
 * those are not deleted, and SECURITY.md says so.
 */
export function resetMemoryText(nativeMemory: boolean, n = 0): string {
	const memories = n === 1 ? "1 recuerdo" : n > 1 ? `los ${n} recuerdos` : "";
	const goes = nativeMemory
		? `Se borra su memoria: ${memories ? `${memories} y su índice` : "su índice"}, y las transcripciones y registros de su sesión. `
		: "";
	// Without native memory nothing in its container is purged either
	// (managerReset.ts runs the purge only with its files): the transcripts
	// and logs of its session stay, and the dialog says so.
	const kept = nativeMemory
		? "lo archivado"
		: "las transcripciones y registros de su sesión, lo archivado";
	const where = nativeMemory
		? "esas conversaciones y copias"
		: "esas conversaciones, transcripciones y copias";
	return `${goes}Lo que anotó se archiva, con tus ideas y decisiones. Cada conversación empieza de nuevo desde su próximo mensaje.\n\nQuedan tus conversaciones y lo escrito en ellas, ${kept}, los proyectos que puede leer, su perfil y las copias de seguridad. Lo que se borra acá puede seguir en ${where}, y en lo que ya recibió el proveedor del modelo.`;
}

/**
 * A refused reset, in the dialog's words: what to do, and that nothing broke.
 * `step` "purge": it was refused half-way through, after its memory went —
 * what was deleted stays so, and repeating completes it.
 */
export function resetRefusal(code: string | undefined, step?: unknown): string {
	if (step === "purge")
		return code === "busy"
			? `${managerLabel()} empezó a responder mientras se borraba su sesión. Probá de nuevo cuando termine: se completa lo que falta.`
			: "No se pudo borrar todo lo de su sesión. Repetirlo es seguro: se completa lo que falta.";
	switch (code) {
		case "busy":
			return `${managerLabel()} está respondiendo. Probá de nuevo cuando termine: no se cambió nada.`;
		case "session-stopped":
			return "Su sesión está detenida: ponela en marcha en Técnico y probá de nuevo. No se borró nada.";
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
	sessionFilesDeleted: number;
}): string {
	if (r.scope === "context")
		return "Listo: cada conversación empieza de nuevo desde su próximo mensaje.";
	const files = r.memoryFilesDeleted === 1 ? "1 archivo" : `${r.memoryFilesDeleted} archivos`;
	const kn = r.knowledgeArchived === 1 ? "1 entrada" : `${r.knowledgeArchived} entradas`;
	return `Listo: se borraron ${files} de su memoria y ${r.sessionFilesDeleted} de las transcripciones y registros de su sesión, y se archivaron ${kn} de lo que anotó.`;
}

// ── Its name and colour (8B.1-a) ────────────────────────────────────────────

/** Under «Nombre» when «Crear mi Manager» is checked (ux-8b1a-detalle §1.5). */
export const NEW_MANAGER_NAME_HELP = "Cómo se va a llamar. Lo cambiás cuando quieras en Perfil.";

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

// ── Perfil (8B.1-a, ux-8b1a-detalle §1, §4bis) ──────────────────────────────

export const NAME_HELP =
	"Cómo lo ves en Shared Terminal y cómo se presenta. Cambiarlo no borra su memoria ni sus conversaciones.";

/** The same situation in the three, so the tone is compared and not the data (§1.2). */
export const STYLE_OPTIONS = [
	{
		id: "directo",
		label: "Directo",
		example: "«Te esperan dos cosas. La urgente es #43: está parada hasta que respondas.»",
	},
	{
		id: "cercano",
		label: "Cercano",
		example:
			"«Buen día. Hoy te esperan dos cosas; la más urgente es #43, que está esperando tu respuesta.»",
	},
	{
		id: "formal",
		label: "Formal",
		example: "«Hay dos asuntos pendientes. El prioritario es #43, que aguarda una respuesta.»",
	},
] as const;

export const CRITICAL_PROMISE =
	"Con cualquier estilo, sus reglas le piden separar lo que sabe de lo que deduce y decirte cuando algo no cierra. La primera línea de una respuesta puede ser una deducción sin marcar: el detalle y la procedencia están debajo.";

export const DETAIL_OPTIONS = [
	{ id: "breve", label: "Breve", help: "Lo esencial, en pocas líneas." },
	{ id: "normal", label: "Normal", help: "Lo importante y por qué." },
	{ id: "completo", label: "Completo", help: "Todo lo que encontró, con sus fuentes." },
] as const;

export const INITIATIVE_OPTIONS = [
	{
		id: "pregunta",
		label: "Solo lo que pregunto",
		help: "No suma opiniones salvo que se las pidas.",
	},
	{
		id: "sugiere",
		label: "Sugiere qué mirar",
		help: "Al final de un informe puede sumar «Mi lectura»: una sola idea, marcada como opinión.",
	},
] as const;

/** The backend's cap (managerProfile.ts, spec-8b1a amendment 6): UTF-8 bytes, never said as bytes. */
export const INSTRUCTIONS_MAX_BYTES = 1500;
export const INSTRUCTIONS_HELP = "Orientan cómo te habla; no le dan permisos.";
export const INSTRUCTIONS_PLACEHOLDER = "Por ejemplo: primero lo trabado; sin emojis.";

/** UTF-8 bytes, as the backend counts them (a «ñ» or an accent weigh two). */
export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/**
 * The room left, as a percentage rounded down (§1.1): no colour while it is
 * only little; past the cap, how much is over (rounded up) and `over`.
 */
export function instructionsRoom(bytes: number): { text: string; over: boolean } {
	const max = INSTRUCTIONS_MAX_BYTES;
	if (bytes > max)
		return {
			text: `No entra: sobra un ${Math.ceil(((bytes - max) / max) * 100)} %. Acortalo para guardar.`,
			over: true,
		};
	const left = Math.floor(((max - bytes) / max) * 100);
	if (left < 1) return { text: "Queda menos del 1 % del espacio", over: false };
	if (bytes / max > 0.9) return { text: `Queda poco espacio (${left} %)`, over: false };
	return { text: `Queda el ${left} % del espacio`, over: false };
}

export const PROFILE_SAVED = "Guardado · rige desde su próximo mensaje";

/** «hora de Argentina» for an IANA zone; the id itself when Intl has no long name. */
export function zoneName(zone: string, at = new Date()): string {
	try {
		const part = new Intl.DateTimeFormat("es", { timeZone: zone, timeZoneName: "longGeneric" })
			.formatToParts(at)
			.find((p) => p.type === "timeZoneName");
		return part?.value || zone;
	} catch {
		return zone;
	}
}

/**
 * The time zone's line (§1.1, amendment R3): the saved one, or both when
 * the device is in another — by their ids when their long names are the
 * same — with the button's label.
 */
export function timezoneLine(saved: string, device: string): { text: string; use: string | null } {
	if (saved === device)
		return { text: `Zona horaria: ${zoneName(saved)}. Te dice las horas en esa zona.`, use: null };
	let a = zoneName(saved);
	let b = zoneName(device);
	if (a === b) {
		a = saved;
		b = device;
	}
	return { text: `Tu zona guardada es ${a}; este dispositivo está en ${b}.`, use: `Usar ${b}` };
}

/** «¿Lo llamamos …?» (§1.3): the name its session already has. */
export const offerName = (name: string) => ({
	title: `¿Lo llamamos «${name}»?`,
	why: "Es el nombre que le pusiste a su sesión al crearlo.",
	use: "Usar este nombre",
	keep: "Dejar «Manager»",
});

// ── Memoria (8B.1-a, ux-8b1a-detalle §3) ────────────────────────────────────

export const MEMORY_LEAD =
	"Lo que recuerda entre conversaciones. Para corregirlo, pedíselo; para que lo olvide, borralo.";

/** The subtitle of a memory by the `type` of its header (§3.1). */
export function memoryGroup(type: string | null | undefined): string {
	if (type === "user") return "Quién sos";
	if (type === "feedback") return "Cómo trabajás";
	return "Otros recuerdos";
}
export const MEMORY_GROUP_ORDER = ["Quién sos", "Cómo trabajás", "Otros recuerdos"];

/** «guardado el 18-12», with the year when it is not this one; null when the date is unreadable. */
export function savedOn(when: string | null | undefined, now = new Date()): string | null {
	if (!when) return null;
	const d = new Date(when);
	if (Number.isNaN(d.getTime())) return null;
	const dd = String(d.getDate()).padStart(2, "0");
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	return `guardado el ${dd}-${mm}${d.getFullYear() === now.getFullYear() ? "" : `-${d.getFullYear()}`}`;
}

// ── «¿sigue valiendo?» (ux-8b1b-detalle §3) ─────────────────────────────────

export const STALE_DAYS = 90;
export const STALE_MARK = "¿sigue valiendo?";
export const STALE_HELP =
	"«¿sigue valiendo?»: lleva más de 90 días sin cambios. Si ya no vale, corregilo o borralo.";

/**
 * The date a memory's line shows (`savedOn`'s): its header's `modified`, else
 * the file's mtime — the first of the two that reads as a date.
 */
export function memoryDate(f: Pick<AgentMemoryFile, "frontmatter" | "mtime">): string | null {
	return savedOn(f.frontmatter.modified)
		? (f.frontmatter.modified ?? null)
		: savedOn(f.mtime)
			? f.mtime
			: null;
}

/**
 * More than STALE_DAYS whole local days between `when` and today. Counted
 * between local midnights, rounded: a day of 23 or 25 hours (a DST change)
 * is still one day. A future, unreadable or missing date is never stale.
 */
export function isStale(when: string | null | undefined, now = new Date()): boolean {
	if (!when) return false;
	const d = new Date(when);
	if (Number.isNaN(d.getTime())) return false;
	const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	return Math.round((day(now) - day(d)) / 86_400_000) > STALE_DAYS;
}

// ── Acceso (ux-8b1b-detalle §5.2) ───────────────────────────────────────────
//
// Fixed text, not the state of anything: what the backend imposes on the
// `manager` profile. managerAccess.test.ts holds each line against that
// profile as the runner applies it (acp-runtime/manager.mjs, manager-hook.mjs):
// a command or a tool added there and not said here fails it.

/** The link that closes the last «puede» line (to Avisos). */
export const ACCESS_NOTICES_LINK = "Avisos ›";
export const ACCESS_CAN = [
	"Leer los proyectos que marcaste arriba: sus tareas, temas, conocimiento e historial.",
	"Anotar en su propio espacio lo que te sirve recordar.",
	"Recordar lo que le decís sobre cómo preferís las cosas.",
	"Encargarle consultas y pedidos de propuesta a un proyecto que habilitaste, solo cuando vos se lo pedís: ves el texto exacto que manda.",
	"Pedirle que haga algo, solo en un proyecto con «También encarga ejecución» y después de que lo autorices.",
	`Avisarte por su cuenta, solo si lo encendiste en ${ACCESS_NOTICES_LINK}`,
] as const;
export const ACCESS_CANNOT = [
	"Escribir en un proyecto, salvo el encargo que le pediste.",
	"Encargar algo por su cuenta, ni darle a un agente una tarea, un trabajo o un archivo.",
	"Mandar un pedido de ejecución sin tu autorización.",
	"Leer secretos.",
	"Leer un proyecto que no marcaste.",
	"Cambiar sus propios permisos, su nombre o su personalidad.",
] as const;
export const ACCESS_FOOT =
	"Lo impone Shared Terminal en el servidor, no su personalidad: ni sus instrucciones ni lo que recuerda lo cambian.";

const INDEX_LINE = /^\s*[-*]\s+\[([^\]\n]+)\]\([^)\n]*\)\s*(?:[—–-]\s*(.*))?$/;

/**
 * The index as the person reads it (§3.2): a line of Claude Code's shape
 * `- [Título](archivo.md) — gancho` is «Título — gancho» (no file name nor
 * syntax, TYP-7); any other line as it is. Empty lines go.
 */
export function indexLines(text: string): string[] {
	return text
		.split("\n")
		.filter((l) => l.trim() !== "")
		.map((l) => {
			const m = INDEX_LINE.exec(l);
			if (!m) return l;
			const hook = m[2]?.trim();
			return hook ? `${m[1]!.trim()} — ${hook}` : m[1]!.trim();
		});
}

export const memoryIndexToggle = (n: number) =>
	`Índice que lee al empezar · ${n} ${n === 1 ? "línea" : "líneas"}`;
export const NO_INDEX = "Todavía no tiene índice.";

/** A memory's text inside «…» followed by a period: its own final period goes. */
const quoted = (text: string) => text.trim().replace(/[.。]+$/u, "");

/** A memory on its way out (§3.3, 1): the number is shown, never announced. */
export const memoryDeleting = (text: string) => ({
	lead: "Se borra en ",
	rest: ` s: «${quoted(text)}».`,
	label: `Se va a borrar en unos segundos: «${quoted(text)}»`,
});

/** Deleted (§3.3, 2): said only once the backend confirmed it. */
export const memoryDeleted = (text: string) => ({
	title: `Borraste «${quoted(text)}».`,
	note: "Una conversación abierta puede seguir recordándolo hasta que reinicies el contexto.",
	reset: "Reiniciar contexto…",
});

/** Not deleted (§3.3, 3), by what came back: busy, no connection, the server. */
export function memoryDeleteFailed(err: unknown, name: string): string {
	return errorText(err, {
		failed: "No se borró",
		codes: {
			busy: `No se borró: ${name} está respondiendo. Probá cuando termine.`,
			"session-stopped":
				"No se borró: su sesión está detenida. Ponela en marcha en Técnico y probá de nuevo.",
		},
	});
}
