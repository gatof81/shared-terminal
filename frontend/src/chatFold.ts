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
 * «Para @owner: …»: a paragraph an agent addresses to the person inside a
 * message to another agent (what was decided, what will be done with what
 * they asked, what is needed from them). The author knows it matters: it is
 * never folded.
 */
const FOR_OWNER = /^\s*Para @owner\s*:\s*/i;

/**
 * The marked paragraph as a block of its own: the label «Para vos» on a
 * line above, the paragraph without its literal prefix (which may run
 * across a <strong>). The Markdown itself («Copiar texto») keeps it.
 */
function forOwnerBlock(b: Element): HTMLElement {
	let left = FOR_OWNER.exec(b.textContent ?? "")?.[0].length ?? 0;
	const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
	for (let n = walk.nextNode(); n && left > 0; n = walk.nextNode()) {
		const t = n.textContent ?? "";
		const k = Math.min(left, t.length);
		n.textContent = t.slice(k);
		left -= k;
	}
	for (const e of [...b.querySelectorAll("strong, em, b, i")]) if (!e.textContent) e.remove();
	const box = el("div", "acp-for-owner");
	b.replaceWith(box);
	box.append(el("span", "acp-for-owner-label", "Para vos"), b);
	return box;
}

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
	// What the author marked for the person stays in view, set apart, right
	// under the first paragraph, in order (#418 c).
	for (const b of md ? [...md.children] : [])
		if (b.tagName === "P" && FOR_OWNER.test(b.textContent ?? "")) forOwnerBlock(b);
	const [head, ...after] = md ? [...md.children] : [];
	const marked = after.filter((b) => b.classList.contains("acp-for-owner"));
	if (head && marked.length) head.after(...marked);
	const rest = after.filter(
		(b) => !b.matches(SHARED) && !b.querySelector(SHARED) && !b.classList.contains("acp-for-owner"),
	) as HTMLElement[];
	const text =
		head &&
		!head.matches(SHARED) &&
		!head.querySelector(SHARED) &&
		!head.classList.contains("acp-for-owner");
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
	// Right after the first block (and what is marked for the person), even
	// before a file that does not fold: «1.er párrafo → Ver detalle →
	// imagen»; open, the same place.
	(marked.at(-1) ?? head).after(btn);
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

/**
 * A task or a GitHub number named in an agent's text: chips under the first
 * paragraph of a folded message. `num`: a PR or an issue — which one is
 * not known, so it is never called «PR» (GitHub's /issues/N redirects to
 * the PR when it is one).
 */
export type FoldRef = { kind: "task"; n: number } | { kind: "num"; n: number; url: string | null };

// One pass, leftmost first. A number named as a PR («PR #N», «pull #N»,
// «pull request #N», a …/pull/N URL) is GitHub's, whatever the board has —
// task and PR numbers overlap. A bare «#N» is a task only when the
// project's board has it; any other is GitHub's. No paths, no commands, no
// commits (unlinked, they would only take room).
const REF =
	/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/(\d+)\b|(?<![\p{L}\d])(?:PR|pull request|pull)\s*#(\d+)\b|(?<![\p{L}\d&#/])#(\d+)\b/giu;

/** The references of `text`, each once, in the order they appear. */
export function foldRefs(text: string, isTask: (n: number) => boolean): FoldRef[] {
	const out: FoldRef[] = [];
	const seen = new Set<string>();
	const add = (ref: FoldRef) => {
		const key = `${ref.kind}:${ref.n}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push(ref);
	};
	for (const m of text.matchAll(REF)) {
		const [whole, url, pr, bare] = m;
		if (url) add({ kind: "num", n: Number(url), url: whole });
		else if (pr) add({ kind: "num", n: Number(pr), url: null });
		else if (bare)
			add(
				isTask(Number(bare))
					? { kind: "task", n: Number(bare) }
					: { kind: "num", n: Number(bare), url: null },
			);
	}
	return out;
}
