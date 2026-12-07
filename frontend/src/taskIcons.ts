// taskIcons.ts — the task board's icons, drawn (the glyphs ⛔ ⧗ ▦ are not in
// every system font). Decorative: what they mark is always said in words.

const PATHS = {
	block: ["M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2z", "M3.8 12.2 12.2 3.8"],
	clock: ["M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2z", "M8 4.5V8l2.5 1.5"],
	dep: ["M4 3v5a3 3 0 0 0 3 3h5", "M9.5 8.5 12 11l-2.5 2.5"],
	budget: ["M2.5 4h11v8h-11z", "M2.5 7h11"],
	warn: ["M8 2.5 14 13H2z", "M8 6.5v3", "M8 11.2v.3"],
	chat: ["M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"],
	pr: [
		"M4.5 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z",
		"M4.5 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z",
		"M11.5 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z",
		"M4.5 5.5v5",
		"M11.5 10.5V7a2 2 0 0 0-2-2H7.5",
		"M9 3.5 7.5 5 9 6.5",
	],
	board: ["M2 2.5h3.5v11H2z", "M6.25 2.5h3.5v7h-3.5z", "M10.5 2.5H14v9h-3.5z"],
	// The types (#1022 §1.1): the shape tells them apart, the colour only goes with it.
	epic: ["M8 1.5 14.5 8 8 14.5 1.5 8z"],
	story: ["M4 2h8v12l-4-3-4 3z"],
	task: ["M2.5 2.5h11v11h-11z", "M5 8.2l2 2 4-4.4"],
	bug: [
		"M8 5.5a3 3.5 0 0 1 3 3.5v1.5a3 3 0 0 1-6 0V9a3 3.5 0 0 1 3-3.5z",
		"M6 5.5 5 3.5",
		"M10 5.5 11 3.5",
		"M8 6v7.5",
		"M5 8.5H2.5",
		"M11 8.5h2.5",
		"M5 11.5 3 13",
		"M11 11.5 13 13",
	],
} as const;

export type IconName = keyof typeof PATHS;

const SVG = "http://www.w3.org/2000/svg";

export function icon(name: IconName): SVGSVGElement {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("tb-icon");
	for (const d of PATHS[name]) {
		const path = document.createElementNS(SVG, "path");
		path.setAttribute("d", d);
		svg.append(path);
	}
	return svg;
}
