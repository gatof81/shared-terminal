// autoGrow.ts — a textarea that grows with its text where CSS can't (#158).
//
// The composer and the edit dialog grow with `field-sizing: content`, which
// WebKit 18 (the owner's iPhone) lacks there: the field stayed one row tall
// whatever the text. Where the property exists this does NOTHING — no
// listener, no layout per key (INV-4). Elsewhere it sets the height to the
// content's on every `input` and when the width changes (a wrap moves);
// a value set by code (a draft, a mention, a template) calls the returned
// `grow` itself, since no event says so. The cap and the scroll past it stay
// the CSS's own `max-height` / `overflow-y`: a height above the cap is
// clamped by it.

export function supportsFieldSizing(): boolean {
	return typeof CSS !== "undefined" && typeof CSS.supports === "function"
		? CSS.supports("field-sizing", "content")
		: false;
}

/** The `height` (px) that shows `scrollHeight` of content, for the element's box-sizing. */
export function contentHeight(
	scrollHeight: number,
	box: {
		boxSizing: string;
		borderTop: number;
		borderBottom: number;
		paddingTop: number;
		paddingBottom: number;
	},
): number {
	// scrollHeight counts the padding, never the border.
	return box.boxSizing === "border-box"
		? scrollHeight + box.borderTop + box.borderBottom
		: scrollHeight - box.paddingTop - box.paddingBottom;
}

const px = (v: string) => Number.parseFloat(v) || 0;

/** Makes `ta` grow with its text where `field-sizing` is missing; returns `grow` (a no-op where it isn't). */
export function autoGrow(ta: HTMLTextAreaElement): () => void {
	if (supportsFieldSizing()) return () => {};
	const grow = (): void => {
		if (!ta.isConnected) return;
		const cs = getComputedStyle(ta);
		// Measured from its smallest: scrollHeight never reads below the box.
		ta.style.height = "auto";
		ta.style.height = `${contentHeight(ta.scrollHeight, {
			boxSizing: cs.boxSizing,
			borderTop: px(cs.borderTopWidth),
			borderBottom: px(cs.borderBottomWidth),
			paddingTop: px(cs.paddingTop),
			paddingBottom: px(cs.paddingBottom),
		})}px`;
	};
	ta.addEventListener("input", grow);
	// A new width wraps the text anew (a rotation, the sidebar, a dialog
	// shown): only then, not on the height this sets itself.
	if (typeof ResizeObserver !== "undefined") {
		let width = -1;
		new ResizeObserver(() => {
			if (ta.clientWidth === width) return;
			width = ta.clientWidth;
			grow();
		}).observe(ta);
	}
	return grow;
}
