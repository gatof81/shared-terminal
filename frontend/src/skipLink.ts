// skipLink.ts — «Ir al mensaje» / «Ir al tablero» (#907 C1, DESIGN.md §11):
// the stop right after the page's heading, which is where the focus lands
// when a topic or the board opens — one Tab from there, past the header's
// buttons and the rail, to the composer or the board. Visually hidden until
// it has the focus.

function target(to: "message" | "board"): HTMLElement | null {
	if (to === "message")
		return document.querySelector<HTMLElement>("#project-view .ps-topic textarea.acp-chat-input");
	return document.querySelector<HTMLElement>("#project-view .tb-scroll");
}

export function skipLink(to: "message" | "board"): HTMLAnchorElement {
	const a = document.createElement("a");
	a.className = "skip-link";
	a.href = "#";
	a.textContent = to === "board" ? "Ir al tablero" : "Ir al mensaje";
	a.addEventListener("click", (e) => {
		e.preventDefault();
		const t = target(to);
		if (!t) return;
		// The board's scroller is not a control: focusable for this jump only.
		if (!t.hasAttribute("tabindex") && !(t instanceof HTMLTextAreaElement)) t.tabIndex = -1;
		t.focus();
	});
	return a;
}
