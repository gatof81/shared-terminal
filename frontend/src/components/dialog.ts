/**
 * dialog.ts — the one way a modal opens and closes (UI unification, PR 2).
 *
 * Every modal in index.html (and the ones built at runtime) keeps its
 * `.modal > .modal-backdrop + .modal-card` markup and its CSS; what this
 * module centralises is the BEHAVIOUR those thirteen open/close pairs
 * each hand-rolled, and the parts they got wrong:
 *
 *   - a stack, so Escape and backdrop clicks dismiss the topmost dialog
 *     only (WAI-ARIA 1.2 §6.2) and closing a parent cascades to the
 *     dialogs above it (Observe over My groups, Members over Admin);
 *   - focus: moved inside on open, trapped there while open (Tab wraps,
 *     a focus landing outside is pulled back), returned to the opener
 *     on close — or to whatever had focus before when the opener is no
 *     longer visible (the desktop header button while on mobile);
 *   - `inert` on the application roots and on the dialogs underneath,
 *     so the covered UI leaves the accessibility tree and the pointer
 *     can't reach it. `inert` does not touch layout, which is what
 *     keeps the terminal invariant (viewSwitch.ts) intact;
 *   - `[data-close-modal]` (backdrop, ×, Cancel) wired once.
 *
 * Why not the native <dialog> element: showModal() would give the trap
 * and the backdrop for free, but it renders in the top layer — above the
 * toast and outside the z-index scale the mobile key bar and overlays
 * depend on — and jsdom (the test runner) does not implement it, so the
 * behaviour would be untestable where it matters most. The markup is
 * role="dialog" + aria-modal already; the semantics are the same.
 *
 * `confirmDialog` / `promptDialog` replace the native confirm()/prompt()
 * the app used for destructive actions: styled, accessible, and able to
 * ask for the session's name before an irreversible delete (§9.5).
 */

import { DIALOG_LAYER, depth, dialogLayerKey, wasDialogEntryReplaced } from "../router.js";

export interface DialogOptions {
	/**
	 * Runs after the dialog closed by ANY path — ×, backdrop, Escape,
	 * `close()`, or a parent closing underneath it. Module teardown
	 * (clearing a form, closing a WebSocket, dropping a session id)
	 * belongs here so no path can skip it.
	 */
	onClose?: () => void;
	/** Element to focus on open. Default: the first focusable control, else the card. */
	initialFocus?: () => HTMLElement | null | undefined;
	/** Escape closes the dialog. Default true. */
	closeOnEscape?: boolean;
	/**
	 * Consulted before a dismissal by the person (Escape, ×, backdrop,
	 * Cancel); false keeps the dialog open. Programmatic `close()` and a
	 * parent closing underneath are not affected. Default: always allowed.
	 */
	canDismiss?: () => boolean;
	/**
	 * The dialog is a step of the person's history (Pendientes, Buscar, the
	 * shared-file viewer): opening it adds an entry with the SAME address,
	 * so the system's Back — the phone's gesture — closes it instead of
	 * moving the page underneath it. Default false: confirmations, menus
	 * and edit dialogs are not steps. See «History» below.
	 */
	history?: boolean;
}

export interface Dialog {
	readonly el: HTMLElement;
	/** Show the dialog. `opener` is where focus returns on close. No-op while open. */
	open(opener?: Element | null): void;
	/** Hide the dialog (and every dialog opened above it). No-op while closed. */
	close(): void;
	isOpen(): boolean;
}

interface Entry {
	dialog: DialogImpl;
	opener: HTMLElement | null;
	prevFocus: HTMLElement | null;
	/** `history: true`: the key its entry is marked with, and that entry's address. */
	historyKey: string | null;
	href: string;
}

// ── Stack ───────────────────────────────────────────────────────────────────

const stack: Entry[] = [];

// Whether the last input was a key (and not a pointer): a dialog that a key
// opened shows at once (open() marks it .from-keyboard).
let lastInputWasKey = false;
if (typeof document !== "undefined") {
	document.addEventListener("keydown", () => (lastInputWasKey = true), true);
	document.addEventListener("pointerdown", () => (lastInputWasKey = false), true);
}

/** True while at least one dialog is open — app-level key handlers defer to it. */
export function isAnyDialogOpen(): boolean {
	return stack.length > 0;
}

/**
 * For other Escape handlers on `document`: true when this keypress is a
 * dialog's to handle — a dialog is open, or one was just closed by it
 * (the event arrives already consumed). Such a handler must then do
 * nothing, so one Escape never closes two layers.
 */
export function escapeHandledByDialog(e: KeyboardEvent): boolean {
	return e.defaultPrevented || stack.length > 0;
}

/** Close the topmost dialog. Returns false when none is open. */
export function closeTopDialog(): boolean {
	const top = stack[stack.length - 1];
	if (!top) return false;
	top.dialog.close();
	return true;
}

function top(): Entry | undefined {
	return stack[stack.length - 1];
}

// The application roots covered by any open dialog. Looked up lazily:
// the module may load before (or in tests, without) those elements.
function appRoots(): HTMLElement[] {
	return ["auth-view", "app-view"]
		.map((id) => document.getElementById(id))
		.filter((el): el is HTMLElement => el !== null);
}

function syncInert(): void {
	const covered = stack.length > 0;
	for (const root of appRoots()) root.toggleAttribute("inert", covered);
	// Dialogs under the topmost are covered too.
	for (let i = 0; i < stack.length; i++) {
		stack[i]!.dialog.el.toggleAttribute("inert", i !== stack.length - 1);
	}
}

// ── Focus helpers ───────────────────────────────────────────────────────────

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Visible enough to receive focus. `checkVisibility` is the browser's
 * answer (display/visibility/content-visibility); jsdom has no layout and
 * no `checkVisibility`, so there the `hidden` attribute is the only
 * signal — which is exactly what the markup uses for hidden controls.
 */
function isVisible(el: HTMLElement): boolean {
	if (el.hidden || el.closest("[hidden]")) return false;
	if (typeof el.checkVisibility === "function") return el.checkVisibility();
	return true;
}

function focusables(scope: HTMLElement): HTMLElement[] {
	return [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isVisible);
}

function focusInto(entry: Entry): void {
	const { dialog } = entry;
	const wanted = dialog.opts.initialFocus?.();
	const target = wanted && isVisible(wanted) ? wanted : (focusables(dialog.el)[0] ?? dialog.card());
	target.focus();
}

function restoreFocus(entry: Entry): void {
	for (const candidate of [entry.opener, entry.prevFocus]) {
		if (candidate?.isConnected && isVisible(candidate) && !candidate.closest("[inert]")) {
			candidate.focus();
			return;
		}
	}
}

// ── Document-level wiring (once) ────────────────────────────────────────────

document.addEventListener("keydown", (e) => {
	const t = top();
	if (!t) return;
	if (e.key === "Escape") {
		if (t.dialog.opts.closeOnEscape === false) return;
		if (t.dialog.opts.canDismiss && !t.dialog.opts.canDismiss()) {
			// Consumed, so no other layer closes with this keypress either.
			e.preventDefault();
			e.stopImmediatePropagation();
			return;
		}
		// One Escape, one layer. The dialog is closed synchronously here,
		// so a later document listener (the mobile sidebar drawer in
		// main.ts) would find no dialog open and close ITS layer with the
		// same keypress. Two guards, so the order listeners were
		// registered in doesn't matter: the event is marked consumed
		// (preventDefault → escapeHandledByDialog()), and no later
		// listener on document runs for it at all.
		e.preventDefault();
		e.stopImmediatePropagation();
		t.dialog.close();
		return;
	}
	if (e.key === "Tab") {
		const items = focusables(t.dialog.el);
		if (items.length === 0) {
			e.preventDefault();
			t.dialog.card().focus();
			return;
		}
		const first = items[0]!;
		const last = items[items.length - 1]!;
		const active = document.activeElement;
		if (e.shiftKey && (active === first || !t.dialog.el.contains(active))) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && (active === last || !t.dialog.el.contains(active))) {
			e.preventDefault();
			first.focus();
		}
	}
});

// A focus that lands outside the topmost dialog (a click on the inert
// page in an engine that still focuses it, a programmatic focus by the
// view behind) is pulled back in.
document.addEventListener("focusin", (e) => {
	const t = top();
	if (!t) return;
	const target = e.target;
	if (target instanceof Node && t.dialog.el.contains(target)) return;
	focusInto(t);
});

// ── History (`history: true`) ───────────────────────────────────────────────
//
// Opening pushes an entry with the address on screen, marked with the
// dialog's key (router.ts DIALOG_LAYER); one entry per level, so Back
// closes only the topmost. Closing it any other way (×, Escape, an action)
// goes back over that entry — only when it is still the one on top: a
// navigation from the dialog replaced it (router.ts pushEntry), and then
// Back from the destination must return to the page, not to the dialog.
//
// The `popstate` of those entries leaves the address as it was, so it must
// reach nobody else: the router would re-apply the route and the views
// re-sync (a topic re-placed, a board re-read). It is stopped in capture,
// on window, by a listener registered when this module loads — before
// router.start() registers its own — so no other listener runs for it.
// That is also why nothing here sends a resize (terminal invariant).

let keySeq = 0;
// A reload keeps the entries and restarts the count: keys from another
// load of the page must never match a dialog of this one.
const loadId = Date.now().toString(36);
// Set while a Back closes dialogs: their entries are already gone.
let closingByHistory = false;
// History dialogs closed some other way in this task, newest first.
let closing: Entry[] = [];
// The address a back() over closed dialogs' entries was sent from.
let backFrom: string | null = null;
// Entries left under a navigation's destination (a dialog under the one
// the navigation replaced): landing on one is a real change of address.
const buried = new Set<string>();

function pushDialogEntry(entry: Entry): void {
	const key = `${DIALOG_LAYER}${loadId}-${++keySeq}`;
	const onTop = dialogLayerKey();
	const state = { st: { n: depth() + 1 }, layer: key };
	// The entry of a dialog that just closed and has not been gone back
	// over yet (Buscar closes, then opens the viewer): this one takes it.
	if (onTop !== null && !stack.some((s) => s.historyKey === onTop)) {
		state.st.n = depth();
		history.replaceState(state, "", window.location.href);
	} else history.pushState(state, "", window.location.href);
	entry.historyKey = key;
	entry.href = window.location.href;
}

function scheduleBack(entry: Entry): void {
	closing.push(entry);
	// After the task: the code that closed it may navigate right after
	// (`close(); navigateProject(…)`), and the navigation must find the
	// entry still there to replace it — a back() sent first would undo it.
	if (closing.length === 1) setTimeout(flushBack, 0);
}

function flushBack(): void {
	const batch = closing;
	closing = [];
	const at = batch.findIndex((e) => e.historyKey === dialogLayerKey());
	if (at === -1) {
		// Replaced (a navigation, the next dialog): whatever of the batch is
		// still in the history lies under the replacement.
		for (const e of batch) if (e.historyKey) buried.add(e.historyKey);
		return;
	}
	// Newest first: the one on top and those under it, one entry each.
	backFrom = window.location.href;
	history.go(-(batch.length - at));
}

if (typeof window !== "undefined") {
	window.addEventListener(
		"popstate",
		(e) => {
			const landed = dialogLayerKey(e.state);
			const sentFrom = backFrom;
			backFrom = null;
			// The history dialogs above the entry landed on lost theirs.
			const keep = landed === null ? -1 : stack.findIndex((s) => s.historyKey === landed);
			const first = stack.findIndex((s, i) => i > keep && s.historyKey !== null);
			let consumed = false;
			if (first !== -1) {
				const gone = stack.slice(first);
				if (gone.some((s) => s.dialog.opts.canDismiss && !s.dialog.opts.canDismiss())) {
					// Busy (its action runs): the entries go back and it stays.
					for (const s of gone)
						if (s.historyKey !== null)
							history.pushState({ st: { n: depth() + 1 }, layer: s.historyKey }, "", s.href);
					e.stopImmediatePropagation();
					return;
				}
				const entry = stack[first]!;
				consumed =
					entry.href === window.location.href && !wasDialogEntryReplaced(entry.historyKey!);
				closingByHistory = true;
				try {
					entry.dialog.close();
				} finally {
					closingByHistory = false;
				}
			}
			// Forward onto a closed dialog's entry: the same page, nothing reopens.
			const stale = landed !== null && keep === -1 && !buried.has(landed);
			if (consumed || sentFrom === window.location.href || stale) e.stopImmediatePropagation();
		},
		{ capture: true },
	);
}

// ── Dialog ──────────────────────────────────────────────────────────────────

class DialogImpl implements Dialog {
	readonly el: HTMLElement;
	readonly opts: DialogOptions;

	constructor(el: HTMLElement, opts: DialogOptions) {
		this.el = el;
		this.opts = opts;
		el.addEventListener("click", (e) => {
			const target = e.target;
			if (!(target instanceof Element)) return;
			if (!target.closest("[data-close-modal]")) return;
			if (this.opts.canDismiss && !this.opts.canDismiss()) return;
			this.close();
		});
	}

	card(): HTMLElement {
		const card = this.el.querySelector<HTMLElement>(".modal-card") ?? this.el;
		if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
		return card;
	}

	isOpen(): boolean {
		return stack.some((s) => s.dialog === this);
	}

	open(opener?: Element | null): void {
		if (this.isOpen()) return;
		// Opened by a key (Enter on a control): shown at once, no entrance
		// movement or fade (motion.css, DESIGN.md §12 — a keyboard action never waits).
		this.el.classList.toggle("from-keyboard", lastInputWasKey);
		const active = document.activeElement;
		const entry: Entry = {
			dialog: this,
			opener: opener instanceof HTMLElement ? opener : null,
			prevFocus: active instanceof HTMLElement && active !== document.body ? active : null,
			historyKey: null,
			href: "",
		};
		if (this.opts.history) pushDialogEntry(entry);
		stack.push(entry);
		this.el.classList.add("open");
		this.el.setAttribute("aria-hidden", "false");
		syncInert();
		focusInto(entry);
	}

	close(): void {
		const idx = stack.findIndex((s) => s.dialog === this);
		if (idx === -1) return;
		// Cascade: everything opened above this dialog goes first, each
		// through its own close so its onClose runs.
		while (stack.length - 1 > idx) stack[stack.length - 1]!.dialog.close();
		const entry = stack.pop()!;
		if (entry.historyKey !== null && !closingByHistory) scheduleBack(entry);
		this.el.classList.remove("open");
		this.el.setAttribute("aria-hidden", "true");
		this.el.removeAttribute("inert");
		syncInert();
		const next = top();
		if (next) {
			// Back to the control inside the parent dialog that opened this
			// one (the row's Observe button, "+ New group"), not the parent's
			// first control.
			const opener = entry.opener;
			if (opener && next.dialog.el.contains(opener) && isVisible(opener)) opener.focus();
			else focusInto(next);
		} else {
			restoreFocus(entry);
		}
		this.opts.onClose?.();
	}
}

/** Wrap an existing `.modal` element. Call once per element, at module load. */
export function createDialog(el: HTMLElement, opts: DialogOptions = {}): Dialog {
	return new DialogImpl(el, opts);
}

// ── confirm / prompt ────────────────────────────────────────────────────────

export interface ConfirmOptions {
	title: string;
	/** Body text; blank lines separate paragraphs. */
	message?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	/** Red confirm button; focus starts on Cancel so Enter can't confirm by accident. */
	danger?: boolean;
	/**
	 * Irreversible actions: the confirm button stays disabled until the
	 * person types `expected` exactly (trimmed). The label explains what
	 * to type.
	 */
	requireText?: { expected: string; label?: string | Array<string | Node> };
	/** Paths or names the person must read exactly, one per line in mono, under the message. */
	codeList?: string[];
	/**
	 * A warning, not a destruction: the confirm button keeps its colour but
	 * the focus starts on Cancel, so Enter can't confirm without reading.
	 */
	cautious?: boolean;
	/**
	 * A checkbox under the message («No volver a preguntar…»); its state is
	 * written back to `checked` when the dialog closes, by any path.
	 */
	checkbox?: { label: string; checked: boolean };
	/**
	 * One choice among a few (radios) under the message; the chosen value
	 * is written back to `value` when the dialog closes.
	 */
	choice?: { legend: string; options: Array<{ value: string; label: string }>; value: string };
	/**
	 * Runs on confirm with the dialog still open (its buttons busy): null
	 * closes it as confirmed, a string is shown inside it as the failure and
	 * the dialog stays (the person can cancel or try again).
	 */
	onConfirm?: () => Promise<string | null>;
}

export interface PromptOptions {
	title: string;
	message?: string;
	label?: string;
	placeholder?: string;
	initialValue?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	/** Returns an error message to show inline, or null when the value is acceptable. */
	validate?: (value: string) => string | null;
	/**
	 * A file name: select only its base (up to the last dot), so typing
	 * replaces the name and keeps the extension — as file managers do.
	 */
	selectBase?: boolean;
	/**
	 * Optional async step run on confirm, while the dialog stays open (the
	 * buttons are disabled meanwhile): resolve null to close with the value,
	 * or a message to show inline and keep the dialog open — so a server's
	 * refusal is explained where the person typed, and nothing is lost.
	 * While it runs the dialog cannot be dismissed (Escape, ×, backdrop,
	 * Cancel), so its outcome is never shown into a removed dialog.
	 */
	onConfirm?: (value: string) => Promise<string | null>;
	/**
	 * A secondary button that submits a fixed value without validation
	 * (e.g. "Use automatic title" = ""), through the same onConfirm path.
	 */
	alternate?: { label: string; value: string };
	/** The field's type: a day and an hour (8D «Elegir día y hora…») opens the platform's picker. */
	inputType?: "text" | "datetime-local";
}

let dialogSeq = 0;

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

function paragraphs(message: string | undefined): HTMLElement[] {
	if (!message) return [];
	return message
		.split(/\n\s*\n/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => el("p", "modal-hint", p));
}

interface Built {
	root: HTMLElement;
	form: HTMLFormElement;
	body: HTMLElement;
	actions: HTMLElement;
	confirmBtn: HTMLButtonElement;
	cancelBtn: HTMLButtonElement;
}

export interface DialogShellOptions {
	/** The title (`<h2>`, the dialog's name through `aria-labelledby`). */
	title: string;
	/** Classes added to `.modal` (the root). */
	className?: string;
	/** Classes added to `.modal-card`. */
	cardClass?: string;
	/** Classes added to `.modal-header`. */
	headerClass?: string;
	/** A fixed id for the title (a dialog built once); else one is generated. */
	titleId?: string;
	role?: "dialog" | "alertdialog";
	/** The × button's accessible name. */
	closeLabel?: string;
}

export interface DialogShell {
	root: HTMLElement;
	card: HTMLElement;
	header: HTMLElement;
	titleEl: HTMLHeadingElement;
	close: HTMLButtonElement;
}

/**
 * The box every dialog repeats: `.modal` (hidden) > `.modal-backdrop` +
 * `.modal-card[role=dialog][aria-modal]` > `.modal-header` (the `<h2>` and
 * ×, both closing through `data-close-modal`). The caller appends its body
 * to `card` after the header, puts `root` in the page and hands it to
 * `createDialog` — this builds the structure, `createDialog` the behaviour.
 */
export function dialogShell(o: DialogShellOptions): DialogShell {
	const titleId = o.titleId ?? `dialog-${++dialogSeq}-title`;
	const root = el("div", o.className ? `modal ${o.className}` : "modal");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", o.cardClass ? `modal-card ${o.cardClass}` : "modal-card");
	card.setAttribute("role", o.role ?? "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", titleId);
	const header = el("div", o.headerClass ? `modal-header ${o.headerClass}` : "modal-header");
	const titleEl = el("h2", undefined, o.title);
	titleEl.id = titleId;
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", o.closeLabel ?? "Cerrar");
	close.setAttribute("data-close-modal", "");
	header.append(titleEl, close);
	card.append(header);
	root.append(backdrop, card);
	return { root, card, header, titleEl, close };
}

function buildCard(
	title: string,
	message: string | undefined,
	confirmLabel: string,
	cancelLabel: string | null,
	danger: boolean,
): Built {
	const { root, card } = dialogShell({
		title,
		cardClass: "dialog-card",
		role: danger ? "alertdialog" : "dialog",
	});
	const form = el("form", "dialog-form");
	form.noValidate = true;
	const body = el("div", "dialog-body");
	for (const p of paragraphs(message)) body.appendChild(p);
	form.appendChild(body);
	const actions = el("div", "modal-actions");
	const cancelBtn = el("button", "dialog-cancel", cancelLabel ?? "Cancel");
	cancelBtn.type = "button";
	cancelBtn.setAttribute("data-close-modal", "");
	const confirmBtn = el(
		"button",
		danger ? "modal-danger-action" : "modal-primary-action",
		confirmLabel,
	);
	confirmBtn.type = "submit";
	if (cancelLabel !== null) actions.appendChild(cancelBtn);
	actions.appendChild(confirmBtn);
	form.appendChild(actions);
	card.appendChild(form);
	return { root, form, body, actions, confirmBtn, cancelBtn };
}

/**
 * Ask for confirmation. Resolves true only when the person activates the
 * confirm button; every other path (Cancel, ×, backdrop, Escape) is false.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		const danger = opts.danger === true || opts.requireText !== undefined;
		const b = buildCard(
			opts.title,
			opts.message,
			opts.confirmLabel ?? "Confirm",
			opts.cancelLabel ?? "Cancel",
			danger,
		);
		if (opts.codeList?.length) {
			const ul = el("ul", "dialog-code-list");
			for (const item of opts.codeList) {
				const li = el("li");
				li.appendChild(el("code", undefined, item));
				ul.appendChild(li);
			}
			b.body.appendChild(ul);
		}
		let input: HTMLInputElement | null = null;
		if (opts.requireText) {
			const { expected, label } = opts.requireText;
			const field = el("label", "modal-field dialog-require");
			const caption = el("span");
			if (Array.isArray(label)) caption.append(...label);
			else caption.textContent = label ?? `Type "${expected}" to confirm`;
			field.appendChild(caption);
			input = el("input");
			input.type = "text";
			input.autocomplete = "off";
			input.spellcheck = false;
			// A phone's keyboard must not change what is typed (iOS capitalises
			// «dev», "corrects" a title): the button would never enable.
			input.setAttribute("autocapitalize", "off");
			input.setAttribute("autocorrect", "off");
			field.appendChild(input);
			b.body.appendChild(field);
			b.confirmBtn.disabled = true;
			input.addEventListener("input", () => {
				b.confirmBtn.disabled = input!.value.trim() !== expected;
			});
		}
		let check: HTMLInputElement | null = null;
		if (opts.checkbox) {
			const field = el("label", "dialog-check");
			check = el("input");
			check.type = "checkbox";
			check.checked = opts.checkbox.checked;
			field.append(check, el("span", undefined, opts.checkbox.label));
			b.body.appendChild(field);
		}
		const radios: HTMLInputElement[] = [];
		if (opts.choice) {
			const group = el("fieldset", "dialog-choice");
			group.appendChild(el("legend", undefined, opts.choice.legend));
			const name = `choice-${++dialogSeq}`;
			for (const o of opts.choice.options) {
				const row = el("label", "dialog-check");
				const r = el("input");
				r.type = "radio";
				r.name = name;
				r.value = o.value;
				r.checked = o.value === opts.choice.value;
				radios.push(r);
				row.append(r, el("span", undefined, o.label));
				group.appendChild(row);
			}
			b.body.appendChild(group);
		}
		let confirmed = false;
		let pending = false;
		const error = el("p", "modal-field-error");
		error.setAttribute("role", "alert");
		error.hidden = true;
		b.body.appendChild(error);
		const closeX = b.root.querySelector<HTMLButtonElement>(".modal-close");
		b.form.addEventListener("submit", (e) => {
			e.preventDefault();
			if (b.confirmBtn.disabled || pending) return;
			if (!opts.onConfirm) {
				confirmed = true;
				dialog.close();
				return;
			}
			pending = true;
			error.hidden = true;
			for (const btn of [b.confirmBtn, b.cancelBtn, closeX]) if (btn) btn.disabled = true;
			b.confirmBtn.setAttribute("aria-busy", "true");
			void opts
				.onConfirm()
				.catch(() => "Algo salió mal.")
				.then((failure) => {
					pending = false;
					b.confirmBtn.removeAttribute("aria-busy");
					for (const btn of [b.confirmBtn, b.cancelBtn, closeX]) if (btn) btn.disabled = false;
					if (failure === null) {
						confirmed = true;
						dialog.close();
						return;
					}
					error.textContent = failure;
					error.hidden = false;
				});
		});
		document.body.appendChild(b.root);
		const dialog = createDialog(b.root, {
			initialFocus: () => input ?? (danger || opts.cautious ? b.cancelBtn : b.confirmBtn),
			// Nothing closes it while its action runs: the answer decides.
			canDismiss: () => !pending,
			onClose: () => {
				if (opts.checkbox && check) opts.checkbox.checked = check.checked;
				const picked = radios.find((r) => r.checked);
				if (opts.choice && picked) opts.choice.value = picked.value;
				b.root.remove();
				resolve(confirmed);
			},
		});
		dialog.open(document.activeElement);
	});
}

/**
 * Ask for a line of text. Resolves the (trimmed) value on confirm, null on
 * any dismissal.
 */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
	return new Promise((resolve) => {
		const b = buildCard(
			opts.title,
			opts.message,
			opts.confirmLabel ?? "OK",
			opts.cancelLabel ?? "Cancel",
			false,
		);
		const field = el("label", "modal-field");
		if (opts.label) field.appendChild(el("span", undefined, opts.label));
		const input = el("input");
		input.type = opts.inputType ?? "text";
		input.autocomplete = "off";
		input.spellcheck = false;
		if (opts.placeholder) input.placeholder = opts.placeholder;
		input.value = opts.initialValue ?? "";
		field.appendChild(input);
		const error = el("p", "modal-field-error");
		error.setAttribute("role", "alert");
		error.hidden = true;
		b.body.append(field, error);
		let result: string | null = null;
		let pending = false;
		const closeX = b.root.querySelector<HTMLButtonElement>(".modal-close");
		const showError = (problem: string) => {
			error.textContent = problem;
			error.hidden = false;
			input.focus();
		};
		const setPending = (on: boolean) => {
			pending = on;
			for (const btn of [b.confirmBtn, b.cancelBtn, closeX, altBtn]) if (btn) btn.disabled = on;
			if (on) b.form.setAttribute("aria-busy", "true");
			else b.form.removeAttribute("aria-busy");
		};
		const confirm = (value: string) => {
			if (!opts.onConfirm) {
				result = value;
				dialog.close();
				return;
			}
			setPending(true);
			void opts
				.onConfirm(value)
				.catch((err: unknown) =>
					err instanceof Error && err.message ? err.message : "Something went wrong",
				)
				.then((failure) => {
					setPending(false);
					if (failure !== null) {
						showError(failure);
						return;
					}
					result = value;
					dialog.close();
				});
		};
		let altBtn: HTMLButtonElement | null = null;
		if (opts.alternate) {
			const alt = opts.alternate;
			altBtn = el("button", "dialog-alternate", alt.label);
			altBtn.type = "button";
			altBtn.addEventListener("click", () => {
				if (!pending) confirm(alt.value);
			});
			b.actions.insertBefore(altBtn, b.actions.firstChild);
		}
		b.form.addEventListener("submit", (e) => {
			e.preventDefault();
			if (pending) return;
			const value = input.value.trim();
			const problem = opts.validate?.(value) ?? null;
			if (problem !== null) {
				showError(problem);
				return;
			}
			confirm(value);
		});
		input.addEventListener("input", () => {
			error.hidden = true;
		});
		document.body.appendChild(b.root);
		const dialog = createDialog(b.root, {
			initialFocus: () => input,
			canDismiss: () => !pending,
			onClose: () => {
				b.root.remove();
				resolve(result);
			},
		});
		dialog.open(document.activeElement);
		const dot = input.value.lastIndexOf(".");
		if (opts.selectBase && dot > 0) input.setSelectionRange(0, dot);
		else input.select();
	});
}

export interface AlertOptions {
	title: string;
	message: string;
	okLabel?: string;
	/**
	 * Lines after the message, each with an optional link: a link closes the
	 * dialog, then runs (a 409's reasons, each with where to act on it).
	 */
	lines?: AlertLine[];
	/** A paragraph after the lines. */
	after?: string;
}

export interface AlertLine {
	text: string;
	link?: { label: string; ariaLabel?: string; run: () => void };
}

/**
 * Show something the person must acknowledge (the one-time invite code
 * when the clipboard is unavailable). Resolves when dismissed by any path.
 */
export function alertDialog(opts: AlertOptions): Promise<void> {
	return new Promise((resolve) => {
		const b = buildCard(opts.title, opts.message, opts.okLabel ?? "OK", null, false);
		b.form.addEventListener("submit", (e) => {
			e.preventDefault();
			dialog.close();
		});
		let then: (() => void) | null = null;
		if (opts.lines?.length) {
			const list = el("ul", "dialog-lines");
			for (const l of opts.lines) {
				const li = el("li", "dialog-line");
				li.append(el("span", "dialog-line-text", `· ${l.text}`));
				if (l.link) {
					const run = l.link.run;
					const a = el("button", "dialog-line-link", l.link.label);
					a.type = "button";
					if (l.link.ariaLabel) a.setAttribute("aria-label", l.link.ariaLabel);
					a.addEventListener("click", () => {
						then = run;
						dialog.close();
					});
					li.append(a);
				}
				list.append(li);
			}
			b.body.append(list);
		}
		for (const p of paragraphs(opts.after)) b.body.appendChild(p);
		document.body.appendChild(b.root);
		const dialog = createDialog(b.root, {
			initialFocus: () => b.confirmBtn,
			onClose: () => {
				b.root.remove();
				resolve();
				// A line's link: after the dialog is gone (its focus restore included).
				const go = then as (() => void) | null;
				if (go) queueMicrotask(go);
			},
		});
		dialog.open(document.activeElement);
	});
}
