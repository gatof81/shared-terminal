// agentMemoryModel.ts — what the memory view (agentMemoryView.ts, ux-detalle
// §7.2) computes without the DOM, to test it.

/**
 * The text in blocks to render one by one, so a flagged LINE is marked where
 * it is: each non-empty line on its own, except a fenced code block, which
 * stays whole (split, it would render as text).
 */
export function blocksOf(text: string): Array<{ text: string; lines: number[] }> {
	const out: Array<{ text: string; lines: number[] }> = [];
	const lines = text.split("\n");
	let fence: { text: string[]; lines: number[] } | null = null;
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i]!;
		const mark = /^\s*(```|~~~)/.test(l);
		if (fence) {
			fence.text.push(l);
			fence.lines.push(i);
			if (mark) {
				out.push({ text: fence.text.join("\n"), lines: fence.lines });
				fence = null;
			}
		} else if (mark) fence = { text: [l], lines: [i] };
		else if (l.trim()) out.push({ text: l, lines: [i] });
	}
	if (fence) out.push({ text: fence.text.join("\n"), lines: fence.lines });
	return out;
}
