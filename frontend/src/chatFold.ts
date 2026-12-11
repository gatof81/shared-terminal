// chatFold.ts — an agent's message in a topic reads as a chat (#406): its
// first block shows (at most 4 lines, acp-chat.css), the rest is folded
// behind «Ver detalle (N párrafos, código) ▾» and opens in place. Only the
// agents' voice folds (consult, answer); the person's text, the questions,
// Shared Terminal's notes and the states never do (acpThread.ts decides).

import { el } from "./ui.js";

/** «Ver detalle (3 párrafos, código)»: what the fold hides, counted by block. */
export function foldLabel(blocks: readonly Element[]): string {
	let paras = 0;
	let code = false;
	for (const b of blocks) {
		if (b.classList.contains("chat-pre")) {
			code = true;
			continue;
		}
		if (b.tagName === "HR") continue;
		paras++;
		if (b.querySelector(".chat-pre")) code = true;
	}
	const parts = [
		...(paras ? [`${paras} ${paras === 1 ? "párrafo" : "párrafos"}`] : []),
		...(code ? ["código"] : []),
	];
	return parts.length ? `Ver detalle (${parts.join(", ")})` : "Ver detalle";
}

let seq = 0;

/**
 * Folds `box` (an agentText: `.acp-msg-body > .chat-md`) when its Markdown
 * has more than one block; a single block is left whole — even a long one:
 * a fold that hides nothing but the end of a paragraph would be a dead end.
 * The text stays in the DOM (hidden), so the message is still one piece.
 * The button asks `onToggle` to open/close it (the caller calls setFold:
 * it measures the thread around the change, acpThread.foldToggled).
 */
export function foldBody(
	box: HTMLElement,
	key: string,
	open: boolean,
	onToggle: (box: HTMLElement, open: boolean) => void,
): HTMLElement {
	const md = box.querySelector<HTMLElement>(":scope > .chat-md");
	const blocks = md ? [...md.children] : [];
	if (!md || blocks.length < 2) return box;
	const rest = el("div", "acp-fold-rest");
	rest.id = `acp-fold-${++seq}`;
	rest.append(...blocks.slice(1));
	md.append(rest);
	const btn = el("button", "acp-link acp-fold-btn");
	btn.type = "button";
	btn.setAttribute("aria-controls", rest.id);
	btn.dataset.label = foldLabel(blocks.slice(1));
	btn.addEventListener("click", () => onToggle(box, box.classList.contains("is-folded")));
	box.classList.add("acp-fold");
	box.dataset.fold = key;
	box.append(btn);
	setFold(box, open);
	return box;
}

/** Opens or closes a folded body (no-op on one that does not fold). */
export function setFold(box: HTMLElement, open: boolean): void {
	const rest = box.querySelector<HTMLElement>(":scope > .chat-md > .acp-fold-rest");
	const btn = box.querySelector<HTMLElement>(":scope > .acp-fold-btn");
	if (!rest || !btn) return;
	rest.hidden = !open;
	box.classList.toggle("is-folded", !open);
	btn.setAttribute("aria-expanded", String(open));
	btn.replaceChildren(
		open ? "Ocultar detalle" : (btn.dataset.label ?? "Ver detalle"),
		el("span", "acp-fold-mark", open ? " ▴" : " ▾"),
	);
	btn.lastElementChild?.setAttribute("aria-hidden", "true");
}
