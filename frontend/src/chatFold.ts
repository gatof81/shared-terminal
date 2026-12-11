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

/** What hydrateShared draws (an image, a strip, a video, a file card): never folded. */
const SHARED = ".md-figure, .md-strip, .md-media-group, .shared-card";

/**
 * Folds `box` (an agentText: `.acp-msg-body > .chat-md`): its first block
 * shows (4 lines at most), the text blocks after it are hidden where they
 * are. A block that holds a shared file stays in view — a screenshot or a
 * report is what the agent meant the person to see, and it is not
 * «detalle». A single text block gets a button too, shown only when it
 * passes the 4 lines (measureFolds: that takes layout).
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
	const [head, ...after] = md ? [...md.children] : [];
	const rest = after.filter((b) => !b.matches(SHARED) && !b.querySelector(SHARED));
	const text = head && !head.matches(SHARED) && !head.querySelector(SHARED);
	if (!head || (!rest.length && !text)) return box;
	if (text) head.classList.add("acp-fold-head");
	for (const b of rest) {
		b.classList.add("acp-fold-rest");
		b.id = `acp-fold-${++seq}`;
	}
	const btn = el("button", "acp-link acp-fold-btn");
	btn.type = "button";
	if (rest.length) btn.setAttribute("aria-controls", rest.map((b) => b.id).join(" "));
	else {
		// One block: the button only if it passes 4 lines (measureFolds).
		box.dataset.single = "";
		btn.hidden = true;
	}
	btn.dataset.label = foldLabel(rest);
	btn.addEventListener("click", () => onToggle(box, box.classList.contains("is-folded")));
	box.classList.add("acp-fold");
	box.dataset.fold = key;
	box.append(btn);
	setFold(box, open);
	return box;
}

/** Opens or closes a folded body (no-op on one that does not fold). */
export function setFold(box: HTMLElement, open: boolean): void {
	const btn = box.querySelector<HTMLElement>(":scope > .acp-fold-btn");
	if (!btn) return;
	for (const b of box.querySelectorAll<HTMLElement>(":scope > .chat-md > .acp-fold-rest"))
		b.hidden = !open;
	box.classList.toggle("is-folded", !open);
	btn.setAttribute("aria-expanded", String(open));
	btn.replaceChildren(
		open ? "Ocultar detalle" : (btn.dataset.label ?? "Ver detalle"),
		el("span", "acp-fold-mark", open ? " ▴" : " ▾"),
	);
	btn.lastElementChild?.setAttribute("aria-hidden", "true");
}

/**
 * A single-block body shows «Ver detalle» only when its text passes the 4
 * lines. Measured with layout: after a render puts the rows in, and when
 * the thread's width or the text size changes (they re-wrap).
 */
export function measureFolds(root: HTMLElement): void {
	for (const box of root.querySelectorAll<HTMLElement>(".acp-fold[data-single]")) {
		const head = box.querySelector<HTMLElement>(":scope > .chat-md > .acp-fold-head");
		const btn = box.querySelector<HTMLElement>(":scope > .acp-fold-btn");
		if (!head || !btn || head.clientHeight === 0) continue;
		const lh = Number.parseFloat(getComputedStyle(head).lineHeight);
		const long = Number.isFinite(lh) ? head.scrollHeight > 4 * lh + 2 : false;
		if (btn.hidden === long) btn.hidden = !long;
	}
}

/**
 * A selection that crosses a folded body copies its whole text, not the
 * summary on screen: hidden blocks and the clamp are left out of what the
 * browser copies, so they are undone for the instant of the read
 * (synchronous: no frame paints it) and the text goes in by hand.
 */
export function copyWhole(e: ClipboardEvent, root: HTMLElement): void {
	const sel = getSelection();
	if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !e.clipboardData) return;
	const range = sel.getRangeAt(0);
	const folded = [...root.querySelectorAll<HTMLElement>(".acp-fold.is-folded")].filter((b) =>
		range.intersectsNode(b),
	);
	if (!folded.length) return;
	const hidden = folded.flatMap((b) => [
		...b.querySelectorAll<HTMLElement>(":scope > .chat-md > .acp-fold-rest[hidden]"),
	]);
	for (const b of folded) b.classList.remove("is-folded");
	for (const h of hidden) h.hidden = false;
	const text = sel.toString();
	for (const h of hidden) h.hidden = true;
	for (const b of folded) b.classList.add("is-folded");
	e.clipboardData.setData("text/plain", text);
	e.preventDefault();
}
