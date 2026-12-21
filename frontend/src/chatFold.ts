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
const FOR_OWNER = /^\s*Para @owner\s*:/i;

/** Whether Markdown `text` has a «Para @owner:» paragraph (a line that starts it, bold or not). */
export function namesOwner(text: string): boolean {
	return /(^|\n)[ \t]*(\*\*|__)?Para @owner(\*\*|__)?[ \t]*:/i.test(text);
}

/**
 * «Para vos» (#419): what the person should read — an agent's answer to
 * their message, a first-level delegation's answer, a «Para @owner:»
 * paragraph — carries this label (real text: a screen reader says it with
 * the message) beside an accent stripe (acp-chat.css). «· nuevo» when it is
 * past «Nuevos desde tu última visita» (forYouNew).
 */
/**
 * `plain`: only «nuevo», and nothing when not new — in the Manager's topics,
 * where every answer is for the person, «Para vos» would say nothing.
 */
export function forYouTag(plain = false): HTMLElement {
	const tag = el("span", "acp-for-you-tag", plain ? "" : FOR_YOU);
	if (plain) {
		tag.dataset.plain = "1";
		tag.hidden = true;
	}
	return tag;
}

const FOR_YOU = "Para vos";

/** Each «Para vos» in `row` says «· nuevo» when the row is past the news line. */
export function forYouNew(row: HTMLElement, isNew: boolean): void {
	const text = isNew ? `${FOR_YOU} · nuevo` : FOR_YOU;
	for (const tag of row.querySelectorAll<HTMLElement>(".acp-for-you-tag")) {
		const t = tag.dataset.plain ? (isNew ? "nuevo" : "") : text;
		if (tag.textContent !== t) tag.textContent = t;
		if (tag.dataset.plain) tag.hidden = t === "";
	}
}

/**
 * A «Para @owner:» paragraph: the literal prefix gives way to the label, on
 * its own line above the author's words. The prefix may span inline
 * elements (a bold, a mention): its characters are taken from the text
 * nodes in order, and an element left empty goes too.
 */
function markForOwner(p: HTMLElement): void {
	p.classList.add("acp-for-owner", "is-for-you");
	let left = FOR_OWNER.exec(p.textContent ?? "")?.[0].length ?? 0;
	const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
	const texts: Node[] = [];
	for (let n = walk.nextNode(); n; n = walk.nextNode()) texts.push(n);
	const emptied: Node[] = [];
	for (const n of texts) {
		const t = n.textContent ?? "";
		// The prefix's characters, then what follows the colon starts the
		// line: no leading space.
		const rest = t.slice(Math.min(left, t.length));
		left -= Math.min(left, t.length);
		n.textContent = rest.replace(/^\s+/, "");
		if (n.textContent) break;
		emptied.push(n);
	}
	for (const n of emptied) {
		let node: Node | null = n;
		while (node && node !== p && !node.textContent && !(node as Element).querySelector?.("img")) {
			const up: Node | null = node.parentNode;
			node.parentNode?.removeChild(node);
			node = up;
		}
	}
	// The space keeps «Para vos» a word apart in the paragraph's text.
	p.prepend(forYouTag(), " ");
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

/** Hidden (`until-found` where the browser has it) or shown again; also a run of rows (#442). */
export function hide(b: HTMLElement, on: boolean): void {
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
	// «Para vos» on the paragraph (#419): a topic's. In an Archive chat every
	// answer is the person's and the mark would tell nothing apart: there it
	// stays in view with its own words, unmarked.
	mark = true,
): HTMLElement {
	const md = box.querySelector<HTMLElement>(":scope > .chat-md");
	// What the author marked for the person stays in view, with its own
	// words, right under the first paragraph, in order (#418 c).
	for (const b of md ? [...md.children] : [])
		if (
			b.tagName === "P" &&
			!b.classList.contains("acp-for-owner") &&
			FOR_OWNER.test(b.textContent ?? "")
		)
			if (mark) markForOwner(b as HTMLElement);
			else b.classList.add("acp-for-owner");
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
	/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/(\d+)\b|(?<![\p{L}\d])(?:PR|pull request|pull)\s*#(\d+)\b|(?<![\p{L}\d&#/])#(\d+)\b/giu;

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
