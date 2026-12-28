/**
 * acp/externalText.ts — the one sanitiser for text from outside (ACP_AGENTS
 * §4h). A leaf: the Manager's changes (changes.ts) and the waits both use it.
 */

/**
 * Text GitHub hands us that someone else wrote (a check's name is the PR's
 * workflow author's): it reaches an agent (`st wait list`, 5C's message), so
 * it is one line, without control or format characters (bidi overrides,
 * zero-width), at most 80 characters (Adenda 2 of #1019).
 */
export function externalText(s: unknown): string {
	const one = String(s ?? "")
		.replace(/[\p{C}\s]+/gu, " ")
		.trim();
	const chars = Array.from(one);
	return chars.length > 80 ? `${chars.slice(0, 79).join("")}…` : one;
}
