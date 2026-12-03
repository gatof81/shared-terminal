/**
 * appLinks.ts — links to the app itself in a person's message (#895,
 * «Mencionar en el chat»), pure. Files inserts `[src/app.ts](#/…/files/
 * src/app.ts)` into a topic's draft; the person's text is never Markdown
 * (H24), so only this shape is recognised — a link whose target is one of
 * the app's own addresses (`#/…`), never a URL elsewhere — and drawn as
 * «📄 src/app.ts» that opens it.
 */

export type AppLinkPart =
	| { kind: "text"; text: string }
	| { kind: "link"; label: string; href: string };

/** `[label](#/route)`: the route has no spaces, parentheses or brackets (encoded by the router). */
const LINK_RE = /\[([^\]\n]{1,300})\]\((#\/[^\s()[\]<>"']{1,2000})\)/g;

/** Split `text` into plain stretches and app links; null when it has none. */
export function appLinkParts(text: string): AppLinkPart[] | null {
	const out: AppLinkPart[] = [];
	let last = 0;
	for (const m of text.matchAll(LINK_RE)) {
		const at = m.index ?? 0;
		if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
		out.push({ kind: "link", label: m[1] as string, href: m[2] as string });
		last = at + m[0].length;
	}
	if (out.length === 0) return null;
	if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
	return out;
}

/** The link text for a path: brackets and line breaks would end the link. */
export function linkLabel(path: string): string {
	return path.replace(/[[\]\n\r]/g, (c) => (c === "[" ? "(" : c === "]" ? ")" : " "));
}
