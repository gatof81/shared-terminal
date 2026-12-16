// knowledgeModel.ts — the words «Conocimiento» says about an entry
// (Etapa 6, ux-detalle §1.2–§1.3), pure enough to test: its state (STA-16),
// its category, and who wrote and verified it. «verificada por vos» and
// «verificada por @qa» are different on purpose: only the person's
// verification makes an entry reach the agents by itself (4.3) — and whether
// it does is the backend's `offeredAutomatically`, never deduced here.

import type { KnowledgeCategory, KnowledgeDetail, KnowledgeEntry, KnowledgeState } from "./api.js";
import { libraryDate } from "./format.js";
import { who } from "./searchResults.js";

/** The state's word and its tone (STA-16). */
export const STATE_WORD: Record<KnowledgeState, string> = {
	current: "vigente",
	unverified: "por verificar",
	superseded: "reemplazada",
	invalidated: "invalidada",
};
export const STATE_TONE: Record<KnowledgeState, "ok" | "warn" | "off"> = {
	current: "ok",
	unverified: "warn",
	superseded: "off",
	invalidated: "off",
};

/** The category in lower case (a row's line 2); the filter capitalises it. */
export const CATEGORY_WORD: Record<KnowledgeCategory, string> = {
	decision: "decisión",
	procedure: "procedimiento",
	fact: "hecho",
	constraint: "restricción",
	"known-issue": "problema conocido",
	preference: "preferencia",
};
export const CATEGORIES = Object.keys(CATEGORY_WORD) as KnowledgeCategory[];

/**
 * Who wrote it and who verified it, with the fixed phrases of §1.2:
 * «escrita por vos» · «de @dev · verificada por vos» · «de @dev · verificada
 * por @qa» · «de @dev» (the chip already says «por verificar»).
 */
export function authorText(k: Pick<KnowledgeEntry, "author" | "verifiedBy">): string {
	if (k.author === "owner") return "escrita por vos";
	const by = `de ${who(k.author)}`;
	if (!k.verifiedBy) return by;
	return `${by} · verificada por ${k.verifiedBy === "owner" ? "vos" : who(k.verifiedBy)}`;
}

/** Line 2 of a row after the chip: category · global · author · origen externo. */
export function rowParts(
	k: Pick<KnowledgeEntry, "category" | "scope" | "author" | "verifiedBy" | "external"> &
		Partial<Pick<KnowledgeEntry, "supersededBy">>,
): string[] {
	const parts = [CATEGORY_WORD[k.category] ?? k.category];
	if (k.scope === "global") parts.push("global");
	parts.push(authorText(k));
	// The new title as text: its link is in the detail (ux-detalle §1.2).
	if (k.supersededBy?.title) parts.push(`reemplazada por «${k.supersededBy.title}»`);
	if (k.external) parts.push("origen externo");
	return parts;
}

/** The row's accessible name: «‹título›, vigente, decisión, escrita por vos, 12 de diciembre». */
export function rowName(k: KnowledgeEntry): string {
	const date = new Date(k.updatedAt).toLocaleDateString("es-AR", {
		day: "numeric",
		month: "long",
	});
	return [k.title, STATE_WORD[k.state], ...rowParts(k), date].join(", ");
}

/** «14 entradas» / «1 entrada»; with a filter «3 de 14 entradas». */
export function countText(filtered: number, total: number, filteredView: boolean): string {
	const noun = (n: number) => (n === 1 ? "entrada" : "entradas");
	return filteredView && filtered !== total
		? `${filtered} de ${total} ${noun(total)}`
		: `${total} ${noun(total)}`;
}

/** A row's date: the last change, short (`libraryDate` without the time). */
export const rowDate = (k: Pick<KnowledgeEntry, "updatedAt">) => libraryDate(k.updatedAt, false);

// ── The detail (§1.3) ───────────────────────────────────────────────────────

/** «vos» or «@name». */
const actor = (id: string | null | undefined) => (id === "owner" ? "vos" : who(id));

/**
 * Whether it reaches the agents by itself, in one sentence, by the backend's
 * code (principle 6: the UI never deduces it). The superseded and the
 * invalidated sentences are built by the detail (they carry a link, a reason).
 */
export function offerSentence(reason: KnowledgeDetail["offerReason"]): string | null {
	if (reason === "verified-by-owner")
		return "Se ofrece sola a los agentes cuando empiezan una tarea relacionada.";
	if (reason === "unverified" || reason === "verified-by-agent")
		return "Los agentes la ven solo si la buscan: no se ofrece sola hasta que la verifiques.";
	return null;
}

/** «verificada por vos · 14 dic», «verificada por @qa · 14 dic» o «sin verificar». */
export function verificationText(k: Pick<KnowledgeEntry, "verifiedBy" | "verifiedAt">): string {
	if (!k.verifiedBy) return "sin verificar";
	const when = k.verifiedAt ? ` · ${libraryDate(k.verifiedAt, false)}` : "";
	return `verificada por ${actor(k.verifiedBy)}${when}`;
}

/** «Este proyecto» or the global sentence (Datos › Ámbito). */
export const scopeText = (k: Pick<KnowledgeEntry, "scope">) =>
	k.scope === "global" ? "Global: lo leen los agentes de todos tus proyectos" : "Este proyecto";

/** «4 veces · la última a @dev al empezar #22, 14 dic» or «nunca» (25.07). */
export function offeredText(o: KnowledgeDetail["offered"]): string {
	if (!o.count || !o.last) return "nunca";
	const times = o.count === 1 ? "1 vez" : `${o.count} veces`;
	const to = o.last.agent ? ` a ${who(o.last.agent)}` : "";
	const task = o.last.taskId ? ` al empezar #${o.last.taskId}` : "";
	return `${times} · la última${to}${task}, ${libraryDate(o.last.at, false)}`;
}

/**
 * A history line (§1.3): «@arq la creó» · «vos la editaste» · «@dev la editó:
 * vuelve a por verificar» (P2) · «@qa la verificó» · «vos la reemplazaste por
 * «título»» · «vos la invalidaste: ‹motivo›». The person speaks in «vos».
 */
export function eventText(
	e: KnowledgeDetail["history"][number],
	/** The replacement's title, when the detail knows it (the event keeps its id). */
	replacement?: string | null,
): string {
	const me = e.actor === "owner";
	const by = me ? "vos" : who(e.actor);
	const d = e.detail ?? {};
	const verb = (mine: string, theirs: string) => `${by} ${me ? mine : theirs}`;
	switch (e.kind) {
		case "created":
			return verb("la creaste", "la creó");
		case "edited": {
			// The trigger writes `state: [before, after]` (backend db.ts v57).
			const st = Array.isArray(d.state) ? d.state : [];
			const back = !me && st[0] !== "unverified" && st[1] === "unverified";
			return `${verb("la editaste", "la editó")}${back ? ": vuelve a por verificar" : ""}`;
		}
		case "verified":
			return verb("la verificaste", "la verificó");
		case "superseded": {
			const title = replacement ? ` por «${replacement}»` : "";
			return `${verb("la reemplazaste", "la reemplazó")}${title}`;
		}
		case "invalidated": {
			const reason = typeof d.reason === "string" && d.reason ? `: ${d.reason}` : "";
			return `${verb("la invalidaste", "la invalidó")}${reason}`;
		}
		default:
			return `${by}: ${e.kind}`;
	}
}

/** A URL's domain, shown as text: it says where a text taken as true comes from (§1.3). */
export function urlDomain(url: string): string | null {
	try {
		const u = new URL(url);
		return u.protocol === "https:" ? u.hostname : null;
	} catch {
		return null;
	}
}

/** Text over 4 KB in UTF-8 (the backend's TEXT_MAX_BYTES). */
export const TEXT_MAX_BYTES = 4096;
export const TITLE_MAX = 120;
export const REASON_MAX = 300;
export const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

/** «3,1 de 4 KB» from 75 %; empty below it. */
export function bytesCounter(bytes: number): string {
	if (bytes < TEXT_MAX_BYTES * 0.75) return "";
	return `${(bytes / 1024).toLocaleString("es-AR", { maximumFractionDigits: 1, minimumFractionDigits: 1 })} de 4 KB`;
}

// ── «Guardar como conocimiento…» (§2) ──────────────────────────────────────

/** The entry's title from a message: its first line without Markdown, cut at 120 with «…». */
export function titleFromText(text: string): string {
	const line =
		text
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l && !/^```/.test(l)) ?? "";
	const plain = line
		.replace(/^#{1,6}\s+/, "")
		.replace(/^>\s*/, "")
		.replace(/^([-*+]|\d+[.)])\s+/, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/(\*\*|__|\*|_|~~|`)/g, "")
		.replace(/\s+/g, " ")
		.trim();
	const chars = [...plain];
	return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("")}…` : plain;
}

/** «Fuente: mensaje de @arq en «tema», 14 dic 10:15» (the person: «tuyo»). */
export function messageSourceLine(author: string, topic: string | null, at: string | null): string {
	const who_ = author === "owner" ? "mensaje tuyo" : `mensaje de ${who(author)}`;
	const where = topic ? ` en «${topic}»` : "";
	const when = at ? `, ${libraryDate(at)}` : "";
	return `Fuente: ${who_}${where}${when}`;
}
