/**
 * ui.ts — tiny DOM builders shared by the overlay views (Files, Git).
 * Everything goes through textContent — no innerHTML anywhere downstream.
 */

export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

/**
 * Makes `parent`'s children exactly `nodes`, moving only what is out of place:
 * a child already at its position is not touched, so its focus, an open
 * <select>, a text selection or a <details> state survive a re-render.
 */
export function syncChildren(parent: Element, nodes: readonly Element[]): void {
	// Drop what goes first, so a kept node is never moved past a stale one
	// (moving a focused element blurs it).
	const keep = new Set(nodes);
	for (const c of [...parent.children]) if (!keep.has(c)) c.remove();
	nodes.forEach((n, i) => {
		if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] ?? null);
	});
}

export function button(
	label: string,
	className: string,
	onClick: () => void,
	title?: string,
): HTMLButtonElement {
	const b = el("button", className, label);
	b.type = "button";
	if (title) {
		b.title = title;
		b.setAttribute("aria-label", title);
	}
	b.addEventListener("click", onClick);
	return b;
}

// ── Segmented control (CMP-9) ───────────────────────────────────────────────

/** One option of a segmented control: pressed, and the group's only tab stop (roving tabindex). */
export function setPressed(b: HTMLButtonElement, on: boolean): void {
	b.setAttribute("aria-pressed", String(on));
	b.tabIndex = on ? 0 : -1;
}

/**
 * ←/→ (wrapping), Home and End on a segmented control of `aria-pressed`
 * buttons (`setPressed`) press that option with its own click, so the action
 * is the click's, and leave the focus on it.
 */
export function segmentedKeys(group: HTMLElement): void {
	group.addEventListener("keydown", (e) => {
		if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
		const opts = [...group.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
		const i = opts.indexOf(document.activeElement as HTMLButtonElement);
		if (i < 0) return;
		e.preventDefault();
		const n = opts.length;
		const to =
			opts[
				e.key === "Home"
					? 0
					: e.key === "End"
						? n - 1
						: (i + (e.key === "ArrowRight" ? 1 : n - 1)) % n
			];
		if (!to || to === opts[i] || to.disabled) return;
		// Focus before the click: a click that rebuilds the group (the task's
		// detail) carries the focus over from the option that has it.
		to.focus();
		to.click();
	});
}

/**
 * A pointer click that opens something in place of what was under it (a
 * search result, a saved message): a double click's second press would land
 * on what opened and select a word of it. For a moment after, a press that
 * is the second of a double click selects nothing (only the default action
 * of that press is cancelled; a fresh single click still works).
 */
export function swallowFollowUpPress(e: MouseEvent): void {
	if (e.detail === 0) return; // keyboard: no second press coming
	const stop = (ev: MouseEvent) => {
		if (ev.detail > 1) ev.preventDefault();
	};
	document.addEventListener("mousedown", stop, true);
	setTimeout(() => document.removeEventListener("mousedown", stop, true), 600);
}

/**
 * What a failed read says, in Spanish, whatever the transport said (#907
 * mejora 4): never «Request failed (502)» on screen — that goes to the
 * box's tooltip (errorState's `detail`).
 */
export function serverErrorText(httpStatus: number): string {
	return httpStatus > 0
		? `El servidor respondió con un error (${httpStatus}). Reintentá en unos segundos.`
		: "No hubo respuesta del servidor. Reintentá en unos segundos.";
}

/**
 * The one error state (the Board's, #907 mejora 4): a title, one sentence
 * and «Reintentar». `detail` (the raw message) only in the tooltip.
 */
export function errorState(
	title: string,
	text: string,
	retry: () => void,
	detail?: string,
): HTMLElement {
	const box = el("div", "state-card");
	// status, not alert: the views rebuild this box on every repaint, and an
	// alert is announced again each time it is inserted.
	box.setAttribute("role", "status");
	if (detail) box.title = detail;
	box.append(el("h3", undefined, title), el("p", undefined, text));
	box.append(button("Reintentar", "btn sm primary", retry));
	return box;
}

/** A centred status panel: loading spinner, empty hint, error or info. */
export function stateBox(
	kind: "loading" | "empty" | "error" | "info",
	message: string,
	...actions: HTMLElement[]
): HTMLElement {
	const box = el("div", `files-state files-state-${kind}`);
	box.setAttribute("role", kind === "error" ? "alert" : "status");
	box.appendChild(el("p", undefined, message));
	for (const a of actions) box.appendChild(a);
	return box;
}
