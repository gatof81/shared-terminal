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
 * `hidden="until-found"`: the browser's find (Ctrl+F) reaches folded text and
 * opens it (`beforematch`). Where it is not supported (Safari) the value
 * would read as plain `hidden` anyway; it is set as that so the CSS that
 * keeps a block's own `display` from showing it (acp-chat.css) applies.
 */
const UNTIL_FOUND = typeof document !== "undefined" && "onbeforematch" in document.body;

function hide(b: HTMLElement, on: boolean): void {
	if (!on) b.hidden = false;
	else if (UNTIL_FOUND) b.setAttribute("hidden", "until-found");
	else b.hidden = true;
}

/**
 * Folds `box` (an agentText: `.acp-msg-body > .chat-md`): its first block
 * shows (4 lines at most); the text blocks after it are hidden where they
 * are. The control goes right after the first block and stays there
 * open: it never moves when pressed. A block that holds a
 * shared file stays in view — a screenshot or a report is what the agent
 * meant the person to see, and it is not «detalle». A single text block
 * gets a control too, shown only when it passes the 4 lines (measureFolds:
 * that takes layout). Folded text stays in the DOM.
 * The control asks `onToggle` to open/close it (the caller calls setFold:
 * it measures the thread around the change, acpThread.foldToggled);
 * `found`: the browser's find already opened a block and scrolls to it.
 */
export function foldBody(
	box: HTMLElement,
	key: string,
	open: boolean,
	onToggle: (box: HTMLElement, open: boolean, found?: boolean) => void,
): HTMLElement {
	const md = box.querySelector<HTMLElement>(":scope > .chat-md");
	const [head, ...after] = md ? [...md.children] : [];
	const rest = after.filter((b) => !b.matches(SHARED) && !b.querySelector(SHARED)) as HTMLElement[];
	const text = head && !head.matches(SHARED) && !head.querySelector(SHARED);
	if (!head || (!rest.length && !text)) return box;
	if (text) head.classList.add("acp-fold-head");
	for (const b of rest) {
		b.classList.add("acp-fold-rest");
		b.id = `acp-fold-${++seq}`;
		b.addEventListener("beforematch", () => onToggle(box, true, true));
	}
	const btn = el("button", "acp-link acp-fold-btn");
	btn.type = "button";
	if (rest.length) btn.setAttribute("aria-controls", rest.map((b) => b.id).join(" "));
	else {
		// One block: the control only if it passes 4 lines (measureFolds).
		box.dataset.single = "";
		btn.hidden = true;
	}
	btn.dataset.label = foldLabel(rest);
	btn.addEventListener("click", () => onToggle(box, box.classList.contains("is-folded")));
	box.classList.add("acp-fold");
	box.dataset.fold = key;
	// Right after the first block, even before a file that does not fold:
	// «1.er párrafo → Ver detalle → imagen»; open, the same place.
	head.after(btn);
	setFold(box, open);
	return box;
}

const controlOf = (box: HTMLElement) =>
	box.querySelector<HTMLElement>(":scope > .chat-md > .acp-fold-btn");

/** Opens or closes a folded body (no-op on one that does not fold). */
export function setFold(box: HTMLElement, open: boolean): void {
	const btn = controlOf(box);
	if (!btn) return;
	for (const b of box.querySelectorAll<HTMLElement>(":scope > .chat-md > .acp-fold-rest"))
		hide(b, !open);
	box.classList.toggle("is-folded", !open);
	btn.setAttribute("aria-expanded", String(open));
	btn.replaceChildren(
		open ? "Ocultar detalle" : (btn.dataset.label ?? "Ver detalle"),
		el("span", "acp-fold-mark", open ? " ▴" : " ▾"),
	);
	btn.lastElementChild?.setAttribute("aria-hidden", "true");
}

/** The control of a folded body (its place is kept by acpThread.foldToggled). */
export function foldControl(box: HTMLElement): HTMLElement | null {
	return controlOf(box);
}

/**
 * A single-block body shows «Ver detalle» only when its text passes its
 * line cap (4 on a phone, 6 wide). Measured with layout: after a render
 * puts the rows in, and when the thread's width or the text size changes
 * (they re-wrap).
 */
export function measureFolds(root: HTMLElement): void {
	for (const box of root.querySelectorAll<HTMLElement>(".acp-fold[data-single]")) {
		const head = box.querySelector<HTMLElement>(":scope > .chat-md > .acp-fold-head");
		const btn = controlOf(box);
		if (!head || !btn || head.clientHeight === 0) continue;
		const css = getComputedStyle(head);
		const lh = Number.parseFloat(css.lineHeight);
		// The cap the CSS clamps at (--fold-lines: 4 on a phone, 6 wide).
		const lines = Number.parseFloat(getComputedStyle(box).getPropertyValue("--fold-lines")) || 4;
		const long = Number.isFinite(lh) ? head.scrollHeight > lines * lh + 2 : false;
		if (btn.hidden === long) btn.hidden = !long;
	}
}

// ── References in a folded message (#418) ───────────────────────────

/** A PR, a task or a commit named in an agent's text: chips under its first paragraph. */
export type FoldRef =
	| { kind: "pr"; n: number; url: string | null }
	| { kind: "task"; n: number }
	| { kind: "commit"; sha: string };

// One pass, leftmost first: at «PR #12» the PR alternative wins before the
// bare «#12». Words, not language: what is named as a PR, a task or a
// commit, a GitHub PR URL, or a bare «#N» only when it is a task the
// project knows (isTask) — a number we cannot tell is not guessed.
const REF =
	/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b|(?<![\p{L}\d])(?:PR|pull request)\s*#(\d+)\b|(?<![\p{L}\d])(?:tarea|task|bug|historia|épica|epica)\s*#(\d+)\b|(?<![\p{L}\d])commit\s+([0-9a-f]{7,40})\b|(?<![\p{L}\d&#/])#(\d+)\b/giu;

/** The references of `text`, each once, in the order they appear. */
export function foldRefs(text: string, isTask: (n: number) => boolean): FoldRef[] {
	const out: FoldRef[] = [];
	const seen = new Set<string>();
	const add = (key: string, ref: FoldRef) => {
		if (seen.has(key)) return;
		seen.add(key);
		out.push(ref);
	};
	for (const m of text.matchAll(REF)) {
		const [whole, url, pr, task, sha, bare] = m;
		if (url) add(`pr:${Number(url)}`, { kind: "pr", n: Number(url), url: whole });
		else if (pr) add(`pr:${Number(pr)}`, { kind: "pr", n: Number(pr), url: null });
		else if (task) add(`task:${Number(task)}`, { kind: "task", n: Number(task) });
		else if (sha)
			add(`commit:${sha.slice(0, 7).toLowerCase()}`, { kind: "commit", sha: sha.toLowerCase() });
		else if (bare && isTask(Number(bare)))
			add(`task:${Number(bare)}`, { kind: "task", n: Number(bare) });
	}
	return out;
}
