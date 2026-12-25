// fileIcons.ts — the attachments' icons (#894 Adjuntos II, DESIGN.md §2):
// inline SVG in `currentColor`, like taskIcons.ts. Emoji are not icons here
// (🖼 📄 ▶ ⚠ turn into colour emoji on iOS). Files uses the same set for its
// tree and its header's buttons. Decorative: what they mark is
// always said in words (a label, an aria-label, or the word of a compact view).

const PATHS = {
	image: ["M2.5 3h11v10h-11z", "M2.5 11l3.5-3.5 2.5 2.5 2-2 3 3", "M10.5 5.5h.01"],
	document: ["M4 1.5h5.5L12 4v10.5H4z", "M9.5 1.5V4H12", "M6 7.5h4", "M6 10h4"],
	video: ["M2 3.5h12v9H2z", "M6.5 6v4l3.5-2z"],
	archive: ["M2.5 2.5h11v11h-11z", "M8 2.5v2", "M8 5.5v1", "M8 7.5v1", "M7 9.5h2v2H7z"],
	clip: [
		"M10.5 4.5 5.4 9.6a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2L13 10.4",
	],
	warn: ["M8 2.5 14 13H2z", "M8 6.5v3", "M8 11.2v.3"],
	// Files' header (#168): «Nuevo…», «Más acciones», «Actualizar».
	plus: ["M8 3v10", "M3 8h10"],
	more: [
		"M2.5 8a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
		"M7 8a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
		"M11.5 8a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
	],
	refresh: ["M13 8a5 5 0 1 1-1.5-3.6", "M13 2.5v2.9h-2.9"],
	// Search (#147): the header's, a topic's bar, the dialog's field.
	search: ["M3 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0", "M10 10l3.5 3.5"],
	up: ["M4 10l4-4 4 4"],
	down: ["M4 6l4 4 4-4"],
	bookmark: ["M4.5 2.5h7v11L8 10.8l-3.5 2.7z"],
	// The project's «Conocimiento» (Etapa 6, ux-detalle §1.1): an open book.
	book: [
		"M8 4.5C6.5 3.3 4.5 3 2 3v9.5c2.5 0 4.5.3 6 1.5",
		"M8 4.5c1.5-1.2 3.5-1.5 6-1.5v9.5c-2.5 0-4.5.3-6 1.5",
		"M8 4.5V14",
	],
	// The Manager's «Ajustes» (Etapa 8B, ux-manager §1): a gear of rays.
	gear: [
		"M6 8a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
		"M8 2v2M8 12v2M2 8h2M12 8h2",
		"M3.7 3.7l1.4 1.4M10.9 10.9l1.4 1.4M3.7 12.3l1.4-1.4M10.9 5.1l1.4-1.4",
	],
	// The Manager's «Avisos» (Etapa 8D): a bell.
	bell: ["M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3z", "M6.5 14h3"],
	// The composer's «Insertar plantilla» (#938 §3): a card of text over another.
	template: ["M5.5 1.5h8v9.5h-8z", "M2.5 4.5V14.5h8", "M7.5 4.5h4", "M7.5 7h4", "M7.5 9h2"],
} as const;

export type FileIconName = keyof typeof PATHS;

const SVG = "http://www.w3.org/2000/svg";

export function fileIcon(name: FileIconName, cls = "file-icon"): SVGSVGElement {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("class", cls);
	for (const d of PATHS[name]) {
		const path = document.createElementNS(SVG, "path");
		path.setAttribute("d", d);
		svg.append(path);
	}
	return svg;
}
