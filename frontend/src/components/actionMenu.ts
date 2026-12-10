/**
 * actionMenu.ts — a menu of actions opened from a "⋯" button (UI
 * unification, PR 4). Built on the dialog component, so it inherits the
 * stack, the focus trap, Escape and the focus return to the button that
 * opened it; items are real buttons with `role="menuitem"`, a disabled
 * item keeps its reason visible underneath instead of vanishing.
 *
 * By default it renders as the same card the Insert (+) menu uses (centred
 * on desktop, a sheet on mobile). With `anchor` it opens as a dropdown under
 * that element instead (the project selector): the mention menu's surface,
 * a transparent backdrop that closes it, Tab out closes it too — same
 * dialog behaviour underneath (stack, trap, Escape, focus return).
 */

import { createDialog } from "./dialog.js";

export interface MenuItem {
	id: string;
	label: string;
	hint?: string;
	kind?: "primary" | "normal" | "danger";
	enabled?: boolean;
	reason?: string;
	/** A line above this item (a new group of the menu). */
	sepBefore?: boolean;
	/** Anchored menus: the group's name above this item (after its line), as the caption looks. */
	heading?: string;
	/** A choice among the items marked `radio` (`menuitemradio`, ✓ when checked). */
	radio?: { checked: boolean };
	/** Shown before the label and at the row's end (the project selector's dot and pill). */
	leading?: Node;
	trailing?: Node;
	/** Anchored menus: the items that scroll (consecutive ones), the rest stay put. */
	scroll?: boolean;
	/** The item's accessible name when the row shows more than its label (it starts with it). */
	ariaLabel?: string;
}

export interface ActionMenuOptions {
	title: string;
	items: MenuItem[];
	opener?: Element | null;
	/**
	 * Open as a dropdown under this element (a header the opener sits in),
	 * as wide as it minus 16 px (240–320 px); on a phone, under the app's
	 * header across the screen.
	 */
	anchor?: HTMLElement;
	/**
	 * `"end"`: a menu of the anchor itself (a row's ⋯), not of a header —
	 * wide, 15rem (at most the viewport minus 16 px) under its row aligned
	 * to the anchor's right edge; on a phone across the screen (8 px from
	 * each side). Above the row when it does not fit below; moved to show
	 * whole when it fits on neither side (see placeAtEnd). `"start"`: the
	 * same for a button at the left of its row (the composer's «Insertar
	 * plantilla»): 20rem from its left edge.
	 */
	anchorAlign?: "end" | "start";
	/** A class of the card, for a menu whose rows look different (the composer's templates). */
	className?: string;
	/** Anchored menus: a small caption above the items (the menu's name for a screen reader). */
	caption?: string;
	/**
	 * A block above the items that acts in place without closing the menu
	 * (the account's «Tamaño del texto»). Its controls must be menu children
	 * (`role="group"` of `menuitemradio`, …): the arrows reach them too.
	 */
	prelude?: HTMLElement;
	/** Runs after the menu closed, by any path (before `onPick`). */
	onClose?: () => void;
	/** Runs after the menu closed with the chosen item (never for a dismissal). */
	onPick: (id: string) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

let seq = 0;

export function openActionMenu(opts: ActionMenuOptions): void {
	const id = `action-menu-${++seq}`;
	const anchored = opts.anchor !== undefined;
	const root = el("div", `modal${anchored ? " modal-anchored" : ""}`);
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	root.appendChild(backdrop);
	const card = el(
		"div",
		anchored
			? // One class per side it is aligned to: the same layout, and it grows
				// from that side's corner (motion.css).
				`modal-card action-menu action-menu-anchored${opts.anchorAlign ? ` action-menu-${opts.anchorAlign}` : ""}`
			: "modal-card actions-menu-card action-menu",
	);
	if (opts.className) card.classList.add(opts.className);
	card.setAttribute("role", "menu");
	card.setAttribute("aria-labelledby", `${id}-title`);
	if (anchored) {
		// No × and no heading bar: a dropdown. Its caption names it.
		const cap = el("div", "action-menu-caption", opts.caption ?? opts.title);
		cap.id = `${id}-title`;
		card.appendChild(cap);
	} else {
		const header = el("div", "modal-header");
		const h2 = el("h2", undefined, opts.title);
		h2.id = `${id}-title`;
		header.appendChild(h2);
		const close = el("button", "modal-close", "×");
		close.type = "button";
		close.setAttribute("aria-label", "Close");
		close.setAttribute("data-close-modal", "");
		header.appendChild(close);
		card.appendChild(header);
	}

	if (opts.prelude) card.appendChild(opts.prelude);
	let picked: string | null = null;
	let overOpener = false;
	const openedAt = performance.now();
	let scroller: HTMLElement | null = null;
	for (const item of opts.items) {
		if (item.sepBefore) {
			const sep = el("div", "action-menu-sep");
			sep.setAttribute("role", "separator");
			card.appendChild(sep);
		}
		if (item.heading) {
			scroller = null;
			const h = el("div", "action-menu-caption", item.heading);
			h.setAttribute("role", "presentation");
			card.appendChild(h);
		}
		const b = el("button", `actions-menu-item kind-${item.kind ?? "normal"}`);
		b.type = "button";
		b.setAttribute("role", item.radio ? "menuitemradio" : "menuitem");
		if (item.radio) b.setAttribute("aria-checked", String(item.radio.checked));
		b.dataset.action = item.id;
		if (item.ariaLabel) b.setAttribute("aria-label", item.ariaLabel);
		if (item.radio) {
			const mark = el("span", "action-menu-check", item.radio.checked ? "✓" : "");
			mark.setAttribute("aria-hidden", "true");
			b.appendChild(mark);
		}
		if (item.leading) b.appendChild(item.leading);
		b.appendChild(el("span", "actions-menu-item-title", item.label));
		const enabled = item.enabled !== false;
		if (!enabled) {
			b.disabled = true;
			b.setAttribute("aria-disabled", "true");
		}
		const hint = !enabled && item.reason ? item.reason : item.hint;
		if (hint) b.appendChild(el("span", "actions-menu-item-hint", hint));
		if (item.trailing) b.appendChild(item.trailing);
		b.addEventListener("click", (e) => {
			if (!enabled) return;
			// A menu that had to open over its ⋯: the second tap of a double
			// tap lands on an item there, never a choice. Only a pointer click
			// on the ⋯'s own box right after opening (a keyboard one has detail 0).
			if (overOpener && e.detail > 0 && performance.now() - openedAt < 600) {
				const a = opts.anchor?.getBoundingClientRect();
				if (
					a &&
					e.clientX >= a.left &&
					e.clientX <= a.right &&
					e.clientY >= a.top &&
					e.clientY <= a.bottom
				)
					return;
			}
			picked = item.id;
			dialog.close();
		});
		if (anchored && item.scroll) {
			if (!scroller) {
				scroller = el("div", "action-menu-scroll");
				// A group of the menu, for the separators' and arrows' sake.
				scroller.setAttribute("role", "none");
				card.appendChild(scroller);
			}
			scroller.appendChild(b);
		} else {
			scroller = null;
			card.appendChild(b);
		}
	}
	root.appendChild(card);
	document.body.appendChild(root);

	const ITEMS = "[role=menuitem]:not(:disabled), [role=menuitemradio]:not(:disabled)";
	// ↑ / ↓ between items (round), Home / End to the first and last, as a
	// menu does (A11Y-11); Tab out of a dropdown closes it.
	card.addEventListener("keydown", (e) => {
		if (anchored && e.key === "Tab") {
			e.preventDefault();
			dialog.close();
			return;
		}
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
		const items = [...card.querySelectorAll<HTMLButtonElement>(ITEMS)];
		if (items.length === 0) return;
		const i = items.indexOf(document.activeElement as HTMLButtonElement);
		const next =
			e.key === "Home"
				? 0
				: e.key === "End"
					? items.length - 1
					: e.key === "ArrowDown"
						? (i + 1) % items.length
						: (i - 1 + items.length) % items.length;
		items[next]?.focus();
		e.preventDefault();
	});

	const anchor = opts.anchor;
	const expands = opts.opener instanceof HTMLElement ? opts.opener : null;
	const place = (): void => {
		if (!anchor) return;
		if (opts.anchorAlign) overOpener = placeAtEnd(card, anchor, opts.anchorAlign);
		else placeAnchored(card, anchor);
	};
	const vv = typeof window !== "undefined" ? window.visualViewport : null;
	const dialog = createDialog(root, {
		initialFocus: () =>
			card.querySelector<HTMLElement>('[role=menuitemradio][aria-checked="true"]:not(:disabled)') ??
			card.querySelector<HTMLElement>(ITEMS),
		onClose: () => {
			window.removeEventListener("resize", place);
			vv?.removeEventListener("resize", place);
			expands?.setAttribute("aria-expanded", "false");
			root.remove();
			opts.onClose?.();
			if (picked !== null) opts.onPick(picked);
		},
	});
	if (anchor) {
		place();
		window.addEventListener("resize", place);
		vv?.addEventListener("resize", place);
	}
	// Every opening — anchored, a sheet or centred — says so on its button
	// (A11Y-11). A popup type the caller set is kept.
	if (expands && !expands.hasAttribute("aria-haspopup"))
		expands.setAttribute("aria-haspopup", "menu");
	expands?.setAttribute("aria-expanded", "true");
	dialog.open(opts.opener ?? document.activeElement);
	// Laid out now: a menu that may go above its anchor needs its own height.
	if (opts.anchorAlign) place();
}

const PHONE = "(max-width: 768px)";

/**
 * Wide: 4 px under the anchor's box, from its left edge, its width minus
 * 16 px within 240–320 px, as tall as the viewport leaves under it minus
 * 16 px (a menu that fits shows whole; only one that does not scrolls). Phone: right
 * under the app's header, 8 px from each side, as tall as the visual
 * viewport leaves (the soft keyboard included) minus 16 px.
 */
function placeAnchored(card: HTMLElement, anchor: HTMLElement): void {
	const s = card.style;
	if (window.matchMedia?.(PHONE).matches) {
		const header = document.querySelector("header")?.getBoundingClientRect();
		const top = header ? header.bottom : anchor.getBoundingClientRect().bottom;
		const vh = window.visualViewport?.height ?? window.innerHeight;
		s.top = `${Math.round(top)}px`;
		s.left = "8px";
		s.right = "8px";
		s.width = "auto";
		s.maxHeight = `${Math.max(120, Math.round(vh - top - 16))}px`;
		return;
	}
	const box = anchor.getBoundingClientRect();
	const vh = window.visualViewport?.height ?? window.innerHeight;
	const top = box.bottom + 4;
	s.top = `${Math.round(top)}px`;
	s.left = `${Math.round(box.left + 8)}px`;
	s.width = `${Math.round(Math.min(320, Math.max(240, box.width - 16)))}px`;
	s.maxHeight = `${Math.max(120, Math.round(vh - top - 16))}px`;
}

/** One rem in px now: the menu's width follows «Tamaño del texto» (TYP-8). */
function rem(): number {
	return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/**
 * `anchorAlign` (see ActionMenuOptions). Under the row the anchor sits in,
 * else above it; a menu that fits on neither side but in the viewport is
 * moved to show whole — on a phone over the row but clear of its ⋯ when it
 * can, on a wide screen beside its ⋯ when there is room; only one taller
 * than the viewport scrolls inside, as tall as the viewport allows.
 * Answers whether the menu ended up over the anchor.
 */
function placeAtEnd(card: HTMLElement, anchor: HTMLElement, align: "end" | "start"): boolean {
	const s = card.style;
	const box = anchor.getBoundingClientRect();
	const row = (anchor.closest("li") ?? anchor).getBoundingClientRect();
	const vh = window.visualViewport?.height ?? window.innerHeight;
	const vw = window.innerWidth;
	const phone = window.matchMedia?.(PHONE).matches ?? false;
	let w = 0;
	if (phone) {
		s.left = "8px";
		s.right = "8px";
		s.width = "auto";
	} else {
		w = Math.round(Math.min((align === "start" ? 20 : 15) * rem(), vw - 16));
		const left = align === "start" ? box.left : box.right - w;
		s.left = `${Math.round(Math.max(8, Math.min(left, vw - w - 8)))}px`;
		s.width = `${w}px`;
	}
	// Its whole height: not the one a previous placement's max-height cut
	// (re-placed with that, it grew back over the row once the cap moved).
	s.maxHeight = "none";
	const h = card.offsetHeight;
	const covers = (): boolean => {
		const r = card.getBoundingClientRect();
		return r.left < box.right && box.left < r.right && r.top < box.bottom && box.top < r.bottom;
	};
	// Under or above a box (the row, else the ⋯ alone), 4 px from it.
	const beside = (b: DOMRect): boolean => {
		if (h <= vh - b.bottom - 12) s.top = `${Math.round(b.bottom + 4)}px`;
		else if (h <= b.top - 12) s.top = `${Math.round(b.top - 4 - h)}px`;
		else return false;
		return true;
	};
	if (beside(row)) return false;
	if (h > vh - 16) {
		// Taller than the viewport: the most it can show, the rest scrolls.
		s.top = "8px";
		s.maxHeight = `${Math.round(vh - 16)}px`;
		return covers();
	}
	// Fits the viewport, not a side of the row: whole, over the row (MOB-9
	// on a phone) but clear of the ⋯ that opened it when it can be.
	if (phone) {
		if (beside(box)) return false;
		s.top = `${Math.round(Math.max(8, Math.min(row.bottom + 4, vh - 8 - h)))}px`;
		return covers();
	}
	const before = box.left - 4 - w;
	const after = box.right + 4;
	if (align === "end" && before >= 8) s.left = `${Math.round(before)}px`;
	else if (after + w <= vw - 8) s.left = `${Math.round(after)}px`;
	else if (before >= 8) s.left = `${Math.round(before)}px`;
	s.top = `${Math.round(Math.max(8, Math.min(box.top, vh - 8 - h)))}px`;
	return covers();
}
