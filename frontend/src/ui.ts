/**
 * ui.ts — tiny DOM builders shared by the overlay views (Files, Git).
 * Everything goes through textContent — no innerHTML anywhere downstream.
 */

import { ApiError } from "./http.js";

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
 * box's tooltip (stateBox's `detail`).
 */
export function serverErrorText(httpStatus: number): string {
	return httpStatus > 0
		? `El servidor respondió con un error (${httpStatus}). Reintentá en unos segundos.`
		: "No hubo respuesta del servidor. Reintentá en unos segundos.";
}

/** What a screen says for a refused request: only its own words; `errorText` adds the rest. */
export interface ErrorWords {
	/** What failed, as a sentence without its period: «No se pudo detener la sesión». */
	failed: string;
	/** The screen's own backend codes, each in words. */
	codes?: Record<string, string>;
	/**
	 * A 404 for the thing itself (`not-found`, or an old route with no code).
	 * Never any 404: `message-not-found` or `project-not-found` is something
	 * else that is gone, and only the screen's `codes` can say which.
	 */
	gone?: string;
}

/**
 * A failed request in the person's words, never the server's code or
 * sentence (ApiError's `message`): the screen's own codes first, then what
 * every request shares — no answer, `busy`, a 5xx — and last the code in
 * parentheses, for a refusal nobody has put into words yet.
 */
export function errorText(err: unknown, words: ErrorWords): string {
	const { failed } = words;
	if (!(err instanceof ApiError) || err.status === 0)
		return `${failed}: no hay conexión con el servidor. Volvé a intentar.`;
	const own = err.code === null ? undefined : words.codes?.[err.code];
	if (own !== undefined) return own;
	if (err.status === 404 && words.gone !== undefined && (err.code ?? "not-found") === "not-found")
		return words.gone;
	if (err.code === "busy")
		return `${failed}: hay otra operación en curso. Probá de nuevo en unos segundos.`;
	if (err.status >= 500)
		return `${failed}: el servidor respondió con un error (${err.status}). Volvé a intentar en unos segundos.`;
	return `${failed} (${err.code ?? err.status}).`;
}

export type StateKind = "loading" | "empty" | "error" | "info";

/** A state's words: a title (what is missing or what failed), one sentence, and the raw cause for the tooltip. */
export interface StateWords {
	title: string;
	text: string;
	/** The raw message of the server or of `fetch` («Request failed (502)»): only in `title`. */
	detail?: string;
}

/**
 * The state of a view (DESIGN.md CMP-7): loading, empty, info or error, in
 * one shape — an optional title, one sentence and at most one action. An
 * error always carries a title (the Board's, #907 mejora 4) and, when it can
 * be retried, «Reintentar» (`retryButton`).
 */
export function stateBox(
	kind: StateKind,
	words: StateWords,
	...actions: HTMLElement[]
): HTMLElement;
export function stateBox(
	kind: "loading" | "empty" | "info",
	words: string | StateWords,
	...actions: HTMLElement[]
): HTMLElement;
export function stateBox(
	kind: StateKind,
	words: string | StateWords,
	...actions: HTMLElement[]
): HTMLElement {
	const box = el("div", `state-card state-card-${kind}`);
	// status, not alert, for an error too: the views rebuild this box on every
	// repaint, and an alert is announced again each time it is inserted.
	box.setAttribute("role", "status");
	if (typeof words === "string") box.append(el("p", undefined, words));
	else {
		if (words.detail) box.title = words.detail;
		box.append(el("h3", undefined, words.title), el("p", undefined, words.text));
	}
	box.append(...actions);
	return box;
}

/** A state's «Reintentar» (CMP-7). */
export function retryButton(retry: () => void): HTMLButtonElement {
	return button("Reintentar", "btn sm primary", retry);
}
