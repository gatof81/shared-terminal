// textSize.ts — «Tamaño del texto» (#896): the size of everything the app
// writes in rem, a preference of this device (localStorage `st:text-size`),
// set on <html>. public/text-size.js applies the stored one before the first
// paint; this module changes it, live. The terminal keeps its own «Aa» (it
// measures in px for tmux's columns): a change here only moves the bars above
// it, so the terminal gains or loses rows and sends ONE resize — an explicit
// action of the person, like resizing the window, not a view switch.

export type TextSize = "normal" | "large" | "xlarge";

const KEY = "st:text-size";
export const TEXT_SIZE_EVENT = "st:text-size";
// Keep in step with public/text-size.js.
const ROOT: Record<TextSize, string> = { normal: "", large: "112.5%", xlarge: "125%" };
export const TEXT_SIZES: ReadonlyArray<{ id: TextSize; label: string }> = [
	{ id: "normal", label: "Normal" },
	{ id: "large", label: "Grande" },
	{ id: "xlarge", label: "Muy grande" },
];

function isTextSize(v: unknown): v is TextSize {
	return v === "normal" || v === "large" || v === "xlarge";
}

export function textSize(): TextSize {
	try {
		const v = localStorage.getItem(KEY);
		return isTextSize(v) ? v : "normal";
	} catch {
		return "normal";
	}
}

export function setTextSize(size: TextSize): void {
	try {
		if (size === "normal") localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, size);
	} catch {
		/* no storage: applied for this page only */
	}
	document.documentElement.style.fontSize = ROOT[size];
	// Layouts cut in rem (Métricas, Tablero) measure a width that did not
	// change: this tells them the rem did.
	window.dispatchEvent(new Event(TEXT_SIZE_EVENT));
}

/**
 * The control (the account menu's first row): three `menuitemradio` in a
 * labelled group — valid inside the menu, reached with its arrows — that
 * apply on click and leave the menu open, so sizes can be compared. Wide, a
 * segmented row; on a phone (≤ 400 px, styles) a list of 44 px rows.
 */
export function textSizeControl(): HTMLElement {
	const box = document.createElement("div");
	box.className = "text-size";
	box.setAttribute("role", "group");
	const label = document.createElement("div");
	label.className = "text-size-label";
	label.id = "text-size-label";
	label.textContent = "Tamaño del texto";
	label.setAttribute("role", "none");
	const note = document.createElement("div");
	note.className = "text-size-note";
	note.id = "text-size-note";
	note.textContent = "Se guarda en este dispositivo. El terminal usa su propio «Aa».";
	note.setAttribute("role", "none");
	box.setAttribute("aria-labelledby", label.id);
	box.setAttribute("aria-describedby", note.id);
	const seg = document.createElement("div");
	seg.className = "text-size-options";
	seg.setAttribute("role", "none");
	const buttons: HTMLButtonElement[] = [];
	const paint = () => {
		const now = textSize();
		for (const b of buttons) b.setAttribute("aria-checked", String(b.dataset.size === now));
	};
	for (const s of TEXT_SIZES) {
		const b = document.createElement("button");
		b.type = "button";
		b.className = `text-size-opt size-${s.id}`;
		b.setAttribute("role", "menuitemradio");
		b.dataset.size = s.id;
		b.textContent = s.label;
		b.addEventListener("click", () => {
			setTextSize(s.id);
			paint();
		});
		buttons.push(b);
		seg.append(b);
	}
	paint();
	box.append(label, seg, note);
	return box;
}
