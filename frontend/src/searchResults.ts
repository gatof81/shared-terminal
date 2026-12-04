// searchResults.ts — what the search and the saved list show of a result
// (#147, design #141 §1/§4), pure enough to test: a snippet's matches as
// bold nodes (built with textContent, never markup: INV-6) and each kind's
// two lines. The backend's ranges are on the ORIGINAL text, so they are cut
// as they come; anything out of range or overlapping is dropped, not trusted.

import type { SearchSnippet } from "./api.js";
import { libraryDate } from "./format.js";

/** The ranges as safe, sorted, non-overlapping [start, end) pairs inside `text`. */
export function cleanRanges(s: SearchSnippet): Array<[number, number]> {
	const n = s.text.length;
	const out: Array<[number, number]> = [];
	const sorted = [...(s.matches ?? [])]
		.filter(
			(r): r is [number, number] =>
				Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]),
		)
		.map(([a, b]) => [Math.max(0, a), Math.min(n, b)] as [number, number])
		.filter(([a, b]) => b > a)
		.sort((x, y) => x[0] - y[0]);
	for (const r of sorted) {
		const last = out.at(-1);
		if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
		else out.push([r[0], r[1]]);
	}
	return out;
}

/** The snippet as text and bold nodes («lo que coincide va en negrita», COL-3). */
export function snippetNodes(s: SearchSnippet): Node[] {
	const nodes: Node[] = [];
	let at = 0;
	for (const [a, b] of cleanRanges(s)) {
		if (a > at) nodes.push(document.createTextNode(s.text.slice(at, a)));
		const mark = document.createElement("b");
		mark.className = "sr-hit";
		mark.textContent = s.text.slice(a, b);
		nodes.push(mark);
		at = b;
	}
	if (at < s.text.length) nodes.push(document.createTextNode(s.text.slice(at)));
	return nodes;
}

/** «Vos» for the person, else «@name». */
export const who = (id: string | null | undefined): string =>
	!id ? "" : id === "owner" ? "Vos" : `@${id}`;

/**
 * A message's meta line: «@autor · «tema» · proyecto · fecha»; a direct one
 * «@autor · chat con @agente · fecha»; from the Archive «… · Archivo · …».
 */
export function messageMeta(m: {
	author: string;
	other: string;
	conversationTitle: string | null;
	conversationId: string | null;
	projectName: string | null;
	createdAt: string | null;
	archived?: boolean;
}): string {
	const parts = [m.author];
	if (!m.projectName && !m.conversationId) parts.push(`chat con ${m.other}`);
	else {
		parts.push(m.conversationTitle ? `«${m.conversationTitle}»` : "Archivo");
		if (m.projectName) parts.push(m.projectName);
	}
	if (m.createdAt) parts.push(libraryDate(m.createdAt));
	if (m.archived) parts.push("archivado");
	return parts.join(" · ");
}

/** «12 resultados en 3 grupos» (the status region, A11Y-14). */
export function countText(total: number, groups: number): string {
	const r = total === 1 ? "1 resultado" : `${total} resultados`;
	return groups <= 1 ? r : `${r} en ${groups} grupos`;
}
