// knowledgeModel.ts — the words «Conocimiento» says about an entry
// (Etapa 6, ux-detalle §1.2–§1.3), pure enough to test: its state (STA-16),
// its category, and who wrote and verified it. «verificada por vos» and
// «verificada por @qa» are different on purpose: only the person's
// verification makes an entry reach the agents by itself (4.3) — and whether
// it does is the backend's `offeredAutomatically`, never deduced here.

import type { KnowledgeCategory, KnowledgeEntry, KnowledgeState } from "./api.js";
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
	k: Pick<KnowledgeEntry, "category" | "scope" | "author" | "verifiedBy" | "external">,
): string[] {
	const parts = [CATEGORY_WORD[k.category] ?? k.category];
	if (k.scope === "global") parts.push("global");
	parts.push(authorText(k));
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
