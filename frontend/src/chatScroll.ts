// chatScroll.ts — what the threads share about scrolling: a topic and an
// Archive chat (acpThread.ts).
// Each thread keeps its own "is the reader at the end", its own count of what
// is new below and its own reading anchor (a row key); this
// module has the rule for "at the end", the search for the row being read,
// and the "go to the end" button.
//
// The button:
// - Shown when the reader is not at the end AND (there is news OR they are
//   more than max(240 px, one screen of thread) away). Hysteresis: once up it
//   stays until the reader is at the end again (< END_SLACK), so a reader
//   moving around the threshold does not make it blink.
// - Only the arrow without news; the arrow and the count with news.
// - With something for the person further down (`next`, #442): «↓ N para
//   vos», and a tap goes to the next one of those instead of the end.
// - A tap scrolls to the end (smoothly; at once with reduced motion) and
//   hides it at once. While that scroll runs (`jumping`) the thread must keep
//   treating the reader as at the end: the animation's own scroll events are
//   not the reader moving up.

/** Closer to the end than this is "at the end" (the threads' own rule). */
export const END_SLACK = 60;

const MIN_DISTANCE = 240;
/** A smooth scroll that never arrives (the content moved under it) stops counting as one. */
const JUMP_MAX_MS = 1500;

export interface ChatEndButtonOptions {
	/** The thread's scrolling box (null while it is not built). */
	scroller: () => HTMLElement | null;
	/** The accessible name, in the view's language: `count` 0 is plain "go to the end". */
	name: (count: number) => string;
	/** What the pill shows next to its arrow for `count` > 0 (default: the number). */
	count?: (count: string) => string;
	/** Called once the jump starts: the thread clears its count and marks the reader at the end. */
	onJumped: () => void;
	/**
	 * What the button must never cover (an open question's options): it rises
	 * above them, or — with no room left above — does not show.
	 */
	avoid?: () => Iterable<Element>;
	/**
	 * What is the person's to read further down (#442): while there is any,
	 * the button names it and a tap goes to the next one (`land`), not to
	 * the end. `below` is in order, the next first; it is asked on every sync.
	 */
	next?: {
		below: () => HTMLElement[];
		name: (count: number) => string;
		count: (count: string) => string;
		land: (target: HTMLElement) => void;
	};
}

export class ChatEndButton {
	readonly el: HTMLButtonElement;
	private readonly countEl: HTMLSpanElement;
	private shown = false;
	private count = 0;
	private ahead: HTMLElement[] = [];
	private jumpUntil = 0;
	private jumpEl: HTMLElement | null = null;

	constructor(private readonly opts: ChatEndButtonOptions) {
		const b = document.createElement("button");
		b.type = "button";
		b.className = "chat-float chat-end";
		b.hidden = true;
		this.countEl = document.createElement("span");
		this.countEl.className = "chat-end-count";
		b.append(arrowIcon(), this.countEl);
		b.addEventListener("click", () => this.jump());
		this.el = b;
		this.paint();
	}

	/** A smooth jump to the end is under way: its scroll events are not the reader's. */
	get jumping(): boolean {
		if (this.jumpUntil === 0) return false;
		if (Date.now() > this.jumpUntil) this.endJump();
		return this.jumpUntil !== 0;
	}

	/**
	 * After every scroll, render or resize of the thread: `count` is what is
	 * new below the reader (0 when none), `atEnd` the thread's own judgement.
	 */
	sync(count: number, atEnd: boolean): void {
		const sc = this.opts.scroller();
		if (atEnd) this.endJump();
		this.ahead = atEnd || this.jumping ? [] : (this.opts.next?.below() ?? []);
		if (atEnd || this.jumping || !sc || sc.clientHeight === 0) this.shown = false;
		else if (!this.shown) {
			const away = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
			this.shown =
				count > 0 || this.ahead.length > 0 || away > Math.max(MIN_DISTANCE, sc.clientHeight);
		}
		this.count = count;
		this.paint();
	}

	/** A new chat is shown: nothing of the previous one's state. */
	reset(): void {
		this.endJump();
		this.shown = false;
		this.count = 0;
		this.ahead = [];
		this.paint();
	}

	private jump(): void {
		const target = this.ahead[0];
		if (target && this.opts.next) {
			// The next one for the person, not the end: the button stays (its
			// count follows the scroll it starts).
			this.opts.next.land(target);
			return;
		}
		this.shown = false;
		this.count = 0;
		this.paint();
		const sc = this.opts.scroller();
		this.opts.onJumped();
		if (!sc) return;
		const top = sc.scrollHeight;
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
			// Instant even where a scroller is `scroll-behavior: smooth` in CSS.
			const prev = sc.style.scrollBehavior;
			sc.style.scrollBehavior = "auto";
			sc.scrollTop = top;
			sc.style.scrollBehavior = prev;
			return;
		}
		this.jumpUntil = Date.now() + JUMP_MAX_MS;
		// The reader taking over (a wheel, a touch, a key) ends the jump's claim.
		this.jumpEl = sc;
		for (const t of STOP_EVENTS) sc.addEventListener(t, this.stop, { passive: true });
		sc.scrollTo({ top, behavior: "smooth" });
	}

	private readonly stop = (): void => this.endJump();

	private endJump(): void {
		this.jumpUntil = 0;
		if (this.jumpEl) for (const t of STOP_EVENTS) this.jumpEl.removeEventListener(t, this.stop);
		this.jumpEl = null;
	}

	private paint(): void {
		this.el.hidden = !this.shown;
		this.el.style.bottom = "";
		if (this.shown) this.clear();
		const next = this.ahead.length > 0 ? this.opts.next : undefined;
		const shown = next ? this.ahead.length : this.count;
		const n = shown > 99 ? "99+" : shown > 0 ? String(shown) : "";
		const words = next ? next.count(n) : n && this.opts.count ? this.opts.count(n) : n;
		// The arrow alone: a 36-px circle (chat.css).
		this.el.classList.toggle("solo", words === "");
		if (this.countEl.textContent !== words) this.countEl.textContent = words;
		this.countEl.hidden = words === "";
		const name = next ? next.name(this.ahead.length) : this.opts.name(this.count);
		if (this.el.getAttribute("aria-label") !== name) this.el.setAttribute("aria-label", name);
	}

	/** Keeps the button clear of what it must not cover (`avoid`, `restAbove`). */
	private clear(): void {
		const sc = this.opts.scroller();
		if (!this.opts.avoid || !sc) return;
		const bottom = restAbove(this.el, sc, this.opts.avoid(), RIGHT);
		if (bottom === null) this.el.hidden = true;
		else if (bottom !== REST) this.el.style.bottom = `${bottom}px`;
	}
}

/**
 * Where a floating button `b` at `right` px from its box's right edge rests
 * clear of `avoid` (an open question's options): measured against where it
 * rests (not its box, which moves while it fades in), it rises above the
 * first card it would overlap. Its `bottom` in px (REST when nothing is in
 * the way); null with no room left under the thread's top — the card is then
 * most of the view, and the reader is next to it anyway.
 */
export function restAbove(
	b: HTMLElement,
	sc: HTMLElement,
	avoid: Iterable<Element>,
	right: number,
): number | null {
	const parent = b.offsetParent as HTMLElement | null;
	if (!parent) return REST;
	const box = sc.getBoundingClientRect();
	const pr = parent.getBoundingClientRect();
	const w = b.offsetWidth;
	const h = b.offsetHeight;
	const r = pr.right - right + REACH;
	const left = r - w - 2 * REACH;
	const cards = [...avoid]
		.map((a) => a.getBoundingClientRect())
		.filter((c) => c.bottom > box.top && c.top < box.bottom && c.right > left && c.left < r);
	let bottom = REST;
	for (let moved = true; moved; ) {
		moved = false;
		const top = pr.bottom - bottom - h - REACH;
		const low = pr.bottom - bottom + REACH;
		for (const c of cards)
			if (c.bottom > top && c.top < low) {
				bottom = pr.bottom - c.top + REST;
				moved = true;
			}
	}
	if (bottom !== REST && pr.bottom - bottom - h - REACH < box.top) return null;
	return bottom;
}

/**
 * «↑ Tu último mensaje» (DEC-34): only while the person's last message of
 * the thread is FAR above the view — its bottom edge at least `OWN_FAR`
 * view heights over the thread's top. Closer, partly in view, in view or
 * below: the reader is a short scroll from it and the pill is noise. No
 * message of theirs loaded (`row` null): never.
 */
export function ownAbove(
	row: { bottom: number } | null,
	view: { top: number; height: number },
): boolean {
	return row !== null && row.bottom <= view.top - OWN_FAR * view.height + 0.5;
}

/** Where it rests: 12 px above what is under the thread, 12 px from its right (chat.css). */
export const REST = 12;
export const RIGHT = 12;
/**
 * How far above the view, in view heights, the person's message must be
 * for «↑» to show (owner, #6014): a distance, not a count of messages,
 * because one long answer leaves it as far as many short ones, and five
 * one-line answers leave it a flick away. Measured in view heights, so a
 * view shortened by the phone's keyboard asks for less scroll in px — the
 * same number of screens.
 */
export const OWN_FAR = 1.5;
/** Its 44-px touch target reaches this far past the visible pill. */
const REACH = 3;

const STOP_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * The first row of `sc` at least partly in view, and its top edge's offset
 * from the scroller's; `isRow` says which children are rows (not a button or
 * a marker). Children are laid out top to bottom, so a binary search: a
 * reader deep in a long thread costs a handful of measurements per scroll,
 * not one per row above them.
 */
export function firstRowInView(
	sc: HTMLElement,
	isRow: (el: HTMLElement) => boolean,
): { row: HTMLElement; offset: number } | null {
	const kids = sc.children;
	const top = sc.getBoundingClientRect().top;
	let lo = 0;
	let hi = kids.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (kids[mid]!.getBoundingClientRect().bottom > top) hi = mid;
		else lo = mid + 1;
	}
	for (let i = lo; i < kids.length; i++) {
		const row = kids[i] as HTMLElement;
		if (isRow(row)) return { row, offset: row.getBoundingClientRect().top - top };
	}
	return null;
}

/** An arrow, down or up (decorative: the button carries its name). */
export function arrowIcon(up = false): SVGElement {
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("focusable", "false");
	const path = document.createElementNS(ns, "path");
	path.setAttribute("d", up ? "M12 19V6M6 12l6-6 6 6" : "M12 5v13M6 12l6 6 6-6");
	svg.append(path);
	return svg;
}
