/**
 * acp/searchText.ts — the text side of the search (#147), shared by
 * acp/search.ts and acp/knowledge.ts: folding, the person's terms, match
 * ranges, FTS5 snippets and the MATCH query. A leaf: it imports nothing, so
 * neither of those two depends on the other through it (#1536).
 */

/** Terms of one query at most. */
const TERMS_MAX = 12;

// ── Folding and ranges ─────────────────────────────────────────────────────

/** As the Library compares (acp/shared.ts): no accents, lowercase. */
export const fold = (s: string): string =>
	s
		.normalize("NFD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase();

/** The person's terms: pieces with a letter or digit, at most TERMS_MAX. */
export function termsOf(text: string): string[] {
	return (
		text
			.normalize("NFC")
			.split(/\s+/)
			// `"--"` matches nothing and would silently empty the whole AND.
			.filter((t) => /[\p{L}\p{N}]/u.test(t))
			.slice(0, TERMS_MAX)
	);
}

export type Snippet = { text: string; matches: Array<[number, number]> };

/**
 * Where every folded term occurs in `text`, as ranges of the ORIGINAL text,
 * or null when a term is missing (every term must appear). Each code point
 * is folded on its own and remembered with its span, so a range starts and
 * ends on whole characters; a mark that folds to nothing (a combining
 * accent) stays inside the range of the letter it follows.
 */
export function foldedMatches(text: string, terms: string[]): Snippet["matches"] | null {
	let folded = "";
	const from: number[] = []; // folded unit → original start
	const to: number[] = []; // folded unit → original end
	let i = 0;
	for (const cp of text) {
		const f = fold(cp);
		const end = i + cp.length;
		folded += f;
		for (let k = 0; k < f.length; k++) {
			from.push(i);
			to.push(end);
		}
		if (f.length === 0 && to.length > 0) to[to.length - 1] = end;
		i = end;
	}
	const ranges: Array<[number, number]> = [];
	for (const t of terms) {
		const ft = fold(t);
		if (!ft) continue;
		let at = folded.indexOf(ft);
		if (at < 0) return null;
		while (at >= 0) {
			ranges.push([from[at] as number, to[at + ft.length - 1] as number]);
			at = folded.indexOf(ft, at + ft.length);
		}
	}
	return merge(ranges);
}

function merge(ranges: Array<[number, number]>): Array<[number, number]> {
	ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const out: Array<[number, number]> = [];
	for (const r of ranges) {
		const last = out.at(-1);
		if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
		else out.push([r[0], r[1]]);
	}
	return out;
}

// FTS5's snippet() marks: private-use characters (U+E000 / U+E001).
const OPEN = "";
const CLOSE = "";
const MARKS_RE = /[]/g;

/**
 * snippet()'s output (marks around each match) as `{text, matches}`. A
 * stored text that held a mark itself leaves them unbalanced: then the
 * text without marks and no ranges, never a range in the wrong place.
 */
export function snippetOf(marked: string): Snippet {
	let text = "";
	const matches: Array<[number, number]> = [];
	let open = -1;
	for (const ch of marked) {
		if (ch === OPEN) {
			if (open >= 0) return { text: marked.replace(MARKS_RE, ""), matches: [] };
			open = text.length;
		} else if (ch === CLOSE) {
			if (open < 0) return { text: marked.replace(MARKS_RE, ""), matches: [] };
			matches.push([open, text.length]);
			open = -1;
		} else text += ch;
	}
	return open >= 0 ? { text, matches: [] } : { text, matches: merge(matches) };
}

/**
 * The FTS5 query for what the person typed, or null when it has nothing to
 * search: every term a quoted string (an FTS5 phrase of whatever tokens
 * unicode61 finds in it) and a prefix — "grabac" finds "grabación".
 */
export function ftsQuery(text: string): string | null {
	const terms = termsOf(text);
	if (terms.length === 0) return null;
	return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" ");
}
