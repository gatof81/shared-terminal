// messageTemplates.ts — message templates (#938 §3): the tab's copy of the
// list, the editor dialog, «Plantillas › Mensaje» and the composer's menu.
// The composer's `/` list lives in acpThread.ts (it is the `@` list's
// pattern, A11Y-13); what it offers and in what order is
// messageTemplateModel.ts.

import {
	createMessageTemplate,
	deleteMessageTemplate,
	listMessageTemplates,
	type MessageTemplate,
	type MessageTemplateInput,
	updateMessageTemplate,
} from "./api.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import {
	BODY_MAX,
	bodyCounter,
	copyName,
	firstLine,
	NAME_MAX,
	TEMPLATES_MAX,
	templateProblems,
	topicTemplates,
} from "./messageTemplateModel.js";
import { projectName, projects } from "./projectDirectory.js";
import { el } from "./ui.js";

// ── The tab's copy ──────────────────────────────────────────────────────────
//
// Read on first need and again on every opening of a list (the menu, the
// page): another tab or device may have changed it. Writes from this tab
// update it in place. An answer for a previous account (`gen`) is dropped.

let cache: MessageTemplate[] | null = null;
let inflight: Promise<MessageTemplate[]> | null = null;
let gen = 0;
const listeners = new Set<() => void>();

/** What is known now (empty until the first read lands). */
export function templatesNow(): readonly MessageTemplate[] {
	return cache ?? [];
}

export function templatesLoaded(): boolean {
	return cache !== null;
}

/** Called on every change of the copy. */
export function onTemplatesChange(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

function changed(): void {
	for (const fn of listeners) fn();
}

/** Reads the list (one request at a time); rejects when it could not. */
export function loadTemplates(): Promise<MessageTemplate[]> {
	if (inflight) return inflight;
	const g = gen;
	inflight = listMessageTemplates().then(
		(list) => {
			if (g === gen) {
				inflight = null;
				cache = list;
				changed();
			}
			return list;
		},
		(err) => {
			if (g === gen) inflight = null;
			throw err;
		},
	);
	return inflight;
}

function put(t: MessageTemplate): void {
	const list = (cache ?? []).filter((x) => x.id !== t.id);
	list.push(t);
	cache = list;
	changed();
}

/** An insertion from the composer: its count goes up here too (the order follows). */
export function countUse(id: number): void {
	const t = cache?.find((x) => x.id === id);
	if (!t) return;
	t.uses++;
	changed();
}

/** Logout / expiry. */
export function resetMessageTemplates(): void {
	gen++;
	cache = null;
	inflight = null;
}

// ── Errors in words ─────────────────────────────────────────────────────────

function saveError(err: unknown): { field?: "name" | "body"; text: string } {
	const code = (err as { code?: string }).code;
	if (code === "name-taken") return { field: "name", text: "Ya hay una plantilla con ese nombre." };
	if (code === "invalid-name")
		return { field: "name", text: `Un nombre de 1 a ${NAME_MAX} caracteres.` };
	if (code === "invalid-body")
		return { field: "body", text: `Un texto de 1 a ${BODY_MAX} caracteres.` };
	if (code === "limit-reached")
		return {
			text: `Ya hay ${TEMPLATES_MAX} plantillas de mensaje: eliminá alguna para guardar otra.`,
		};
	if (code === "project-not-found" || code === "invalid-project")
		return { text: "Ese proyecto ya no existe. Elegí otro alcance." };
	if (code === "template-not-found") return { text: "La plantilla ya no existe." };
	return { text: "No se pudo guardar la plantilla. Volvé a intentar." };
}

/** «Todos los proyectos», or the project's name — «(archivado)» when it is. */
function scopeLabel(
	t: Pick<MessageTemplate, "projectId" | "projectName" | "projectArchived">,
): string {
	if (t.projectId === null) return "Todos los proyectos";
	const name = projectName(t.projectId) ?? t.projectName ?? "Un proyecto que ya no está";
	return t.projectArchived ? `${name} (archivado)` : name;
}

// ── The editor ──────────────────────────────────────────────────────────────

export interface EditorOptions {
	/** Editing this one; absent: a new template. */
	template?: MessageTemplate;
	/** A new one's text («Guardar este borrador como plantilla…»). */
	body?: string;
	/** A new one's scope (the topic's project); default: every project. */
	projectId?: string | null;
	opener: Element | null;
	/** After a save, with what the server kept. */
	onSaved?: (t: MessageTemplate) => void;
}

let seq = 0;

export function openTemplateEditor(o: EditorOptions): void {
	const id = `mt-edit-${++seq}`;
	const editing = o.template ?? null;
	const root = el("div", "modal mt-editor");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card dialog-card mt-editor-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", `${id}-title`);
	const header = el("div", "modal-header");
	const h2 = el(
		"h2",
		undefined,
		editing ? "Editar plantilla de mensaje" : "Plantilla de mensaje nueva",
	);
	h2.id = `${id}-title`;
	const x = el("button", "modal-close", "×");
	x.type = "button";
	x.setAttribute("aria-label", "Cerrar");
	x.setAttribute("data-close-modal", "");
	header.append(h2, x);

	const form = el("form", "dialog-form mt-editor-form");
	form.noValidate = true;
	const body = el("div", "mt-editor-body");

	const field = (label: string, control: HTMLElement, err: HTMLElement, extra?: HTMLElement) => {
		const f = el("label", "modal-field mt-field");
		f.append(el("span", undefined, label), control, ...(extra ? [extra] : []), err);
		return f;
	};
	const errEl = (suffix: string) => {
		const e = el("span", "mt-field-error");
		e.id = `${id}-${suffix}-err`;
		return e;
	};

	const name = el("input");
	name.type = "text";
	name.autocomplete = "off";
	name.maxLength = NAME_MAX;
	name.value = editing?.name ?? "";
	const nameErr = errEl("name");
	name.setAttribute("aria-describedby", nameErr.id);

	const scope = el("select");
	const scopes: Array<[string, string]> = [["", "Todos los proyectos"]];
	for (const p of projects()) scopes.push([p.projectId, p.name]);
	const chosen = editing ? editing.projectId : (o.projectId ?? null);
	// A scope the directory no longer lists (archived): kept, named as such.
	if (chosen && !scopes.some(([v]) => v === chosen))
		scopes.push([chosen, editing ? scopeLabel(editing) : "Un proyecto que ya no está"]);
	for (const [v, label] of scopes) {
		const opt = el("option", undefined, label);
		opt.value = v;
		scope.append(opt);
	}
	scope.value = chosen ?? "";
	const scopeErr = errEl("scope");

	const text = el("textarea", "mt-editor-text");
	text.rows = 8;
	text.maxLength = BODY_MAX;
	text.value = editing?.body ?? o.body ?? "";
	const counter = el("span", "mt-editor-count");
	counter.setAttribute("aria-live", "polite");
	const textErr = errEl("body");
	text.setAttribute("aria-describedby", `${textErr.id} ${id}-tip`);
	const tip = el(
		"span",
		"mt-editor-tip",
		"Para un dato que cambia cada vez, escribí ‹así› (o «Insertar campo ‹…›»): al insertarla queda seleccionado para escribir encima.",
	);
	tip.id = `${id}-tip`;

	const status = el("p", "mt-editor-status");
	status.setAttribute("role", "status");
	// ‹ › are not on a keyboard (less on a phone's): a button writes them.
	// Around a selection it makes it the field; else ‹campo›, «campo» selected
	// to type over.
	const insertField = el("button", "btn sm mt-insert-field", "Insertar campo ‹…›");
	insertField.type = "button";
	insertField.addEventListener("click", () => {
		const a = text.selectionStart;
		const b = text.selectionEnd;
		const inner = text.value.slice(a, b) || "campo";
		text.focus();
		// setRangeText ignores maxLength: past BODY_MAX it would only fail at Guardar.
		if (text.value.length - (b - a) + inner.length + 2 > BODY_MAX) {
			textErr.textContent = `No entra el campo: el texto llega al máximo de ${BODY_MAX} caracteres.`;
			text.setAttribute("aria-invalid", "true");
			return;
		}
		text.setRangeText(`‹${inner}›`, a, b, "end");
		text.setSelectionRange(a + 1, a + 1 + inner.length);
		text.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const tools = el("div", "mt-editor-tools");
	tools.append(insertField, counter);
	body.append(
		field("Nombre", name, nameErr),
		field("Alcance", scope, scopeErr),
		field("Texto", text, textErr, tip),
		tools,
		status,
	);

	const foot = el("div", "modal-actions");
	const cancel = el("button", "dialog-cancel", "Cancelar");
	cancel.type = "button";
	cancel.setAttribute("data-close-modal", "");
	const save = el("button", "modal-primary-action", "Guardar");
	save.type = "submit";
	foot.append(cancel, save);
	form.append(body, foot);
	card.append(header, form);
	root.append(backdrop, card);
	document.body.append(root);

	const initial = `${name.value}\n${scope.value}\n${text.value}`;
	let saving = false;
	/** Field errors are shown once the person tried to save (not while typing a first name). */
	let tried = false;

	const input = (): MessageTemplateInput => ({
		name: name.value.trim(),
		body: text.value,
		projectId: scope.value === "" ? null : scope.value,
	});
	const paint = (server?: { field?: "name" | "body"; text: string }) => {
		const p = tried ? templateProblems(input(), templatesNow(), editing?.id ?? null) : {};
		const nameMsg = server?.field === "name" ? server.text : (p.name ?? "");
		const bodyMsg = server?.field === "body" ? server.text : (p.body ?? "");
		nameErr.textContent = nameMsg;
		textErr.textContent = bodyMsg;
		name.setAttribute("aria-invalid", String(nameMsg !== ""));
		text.setAttribute("aria-invalid", String(bodyMsg !== ""));
		counter.textContent = bodyCounter(text.value);
		status.textContent = server && !server.field ? server.text : "";
		save.textContent = saving ? "Guardando…" : "Guardar";
		save.disabled = saving;
		for (const c of [name, scope, text, cancel, x, insertField])
			(c as HTMLButtonElement).disabled = saving;
	};

	const submit = async () => {
		// Gone (deleted elsewhere): Enter or Ctrl+Enter must not send the PATCH again.
		if (saving || save.hidden) return;
		tried = true;
		const p = templateProblems(input(), templatesNow(), editing?.id ?? null);
		if (p.name || p.body) {
			paint();
			(p.name ? name : text).focus();
			return;
		}
		saving = true;
		paint();
		try {
			const t = editing
				? await updateMessageTemplate(editing.id, input())
				: await createMessageTemplate(input());
			saving = false;
			// Closed before the list repaints (put): the opener is still there for the
			// focus to go back to, and onSaved can name the row the repaint focuses.
			dialog.close();
			o.onSaved?.(t);
			put(t);
			showToast(`Plantilla «${t.name}» guardada`);
		} catch (err) {
			saving = false;
			const e = saveError(err);
			// Deleted elsewhere (another tab, another device): it leaves the list;
			// saving again could never work. The text written stays in the editor.
			if (editing && (err as { code?: string }).code === "template-not-found") {
				cache = (cache ?? []).filter((x) => x.id !== editing.id);
				changed();
				save.hidden = true;
			}
			paint(e);
			if (e.field === "name") name.focus();
			else if (e.field === "body") text.focus();
		}
	};

	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void submit();
	});
	for (const c of [name, scope, text]) c.addEventListener("input", () => paint());
	text.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
		e.preventDefault();
		void submit();
	});

	let asking = false;
	const dialog = createDialog(root, {
		initialFocus: () => (name.value === "" ? name : text),
		canDismiss: () => {
			if (saving) return false;
			if (`${name.value}\n${scope.value}\n${text.value}` === initial) return true;
			if (!asking) {
				asking = true;
				void confirmDialog({
					title: "¿Descartar los cambios?",
					message: editing ? "La plantilla queda como estaba." : "La plantilla no se guarda.",
					confirmLabel: "Descartar",
					cancelLabel: "Seguir editando",
				})
					.catch(() => false)
					.then((ok) => {
						asking = false;
						if (ok) dialog.close();
					});
			}
			return false;
		},
		onClose: () => root.remove(),
	});
	paint();
	dialog.open(o.opener ?? document.activeElement);
	// The list is needed for «Ya hay una plantilla con ese nombre» before the server says it.
	if (!templatesLoaded()) void loadTemplates().catch(() => {});
}

// ── «Plantillas › Mensaje» ──────────────────────────────────────────────────

let panel: HTMLElement | null = null;
let watching = false;
/** Says what an action did that only moved the focus (a copy), A11Y-14; kept across paints. */
const panelStatus = el("p", "visually-hidden");
panelStatus.setAttribute("role", "status");
let panelState: "loading" | "error" | "ready" = "loading";
/** A row to focus after the next paint (a new or duplicated template). */
let focusId: number | null = null;

/** Shows the list in `host` and reads it again (CMP-15: loading, empty, error, list). */
export function showMessagePanel(host: HTMLElement): void {
	panel = host;
	if (!watching) {
		watching = true;
		onTemplatesChange(() => {
			panelState = "ready";
			paintPanel();
		});
	}
	panelState = templatesLoaded() ? "ready" : "loading";
	paintPanel();
	loadTemplates().catch(() => {
		if (!templatesLoaded()) {
			panelState = "error";
			paintPanel();
		}
	});
}

function newButton(): HTMLButtonElement {
	const b = el("button", "btn sm primary", "Nueva plantilla");
	b.type = "button";
	b.addEventListener("click", () =>
		openTemplateEditor({ opener: b, onSaved: (t) => (focusId = t.id) }),
	);
	return b;
}

function paintPanel(): void {
	const host = panel;
	if (!host) return;
	const head = el("div", "mt-head");
	const hint = el("p", "modal-hint");
	hint.append(
		"Escribí ",
		el("code", undefined, "/"),
		" al principio de una línea del mensaje, o usá el botón de plantillas junto al clip.",
	);
	head.append(hint);
	if (panelState === "loading") {
		host.replaceChildren(
			head,
			el("p", "modal-hint mt-state", "Cargando las plantillas…"),
			panelStatus,
		);
		return;
	}
	if (panelState === "error") {
		const retry = el("button", "btn sm", "Reintentar");
		retry.type = "button";
		retry.addEventListener("click", () => {
			if (panel) showMessagePanel(panel);
		});
		const st = el("div", "mt-state");
		st.append(el("p", "modal-hint", "No se pudieron leer las plantillas."), retry);
		host.replaceChildren(head, st, panelStatus);
		retry.focus();
		return;
	}
	const list = [...templatesNow()].sort(
		(a, b) =>
			Number(a.projectId !== null) - Number(b.projectId !== null) ||
			scopeLabel(a).localeCompare(scopeLabel(b), "es") ||
			a.name.localeCompare(b.name, "es"),
	);
	const add = newButton();
	head.append(add);
	if (list.length === 0) {
		const st = el("div", "mt-state");
		st.append(
			el(
				"p",
				"modal-hint",
				"Todavía no hay plantillas de mensaje. Se crean desde el compositor con «Guardar este borrador como plantilla…» o acá.",
			),
		);
		host.replaceChildren(head, st, panelStatus);
		return;
	}
	const ul = el("ul", "mt-list");
	ul.setAttribute("aria-label", "Plantillas de mensaje");
	for (const t of list) ul.append(row(t));
	host.replaceChildren(head, ul, panelStatus);
	if (focusId !== null) {
		host.querySelector<HTMLElement>(`[data-mt="${focusId}"] .mt-open`)?.focus();
		focusId = null;
	}
}

function row(t: MessageTemplate): HTMLElement {
	const li = el("li", "mt-row");
	li.dataset.mt = String(t.id);
	const open = el("button", "mt-open");
	open.type = "button";
	const scope = scopeLabel(t);
	open.setAttribute("aria-label", `${t.name}, ${scope}. Editar`);
	const nameEl = el("span", "mt-name", t.name);
	nameEl.title = t.name;
	const line = firstLine(t.body);
	const preview = el("span", "mt-preview", line);
	preview.title = line;
	open.append(nameEl, preview, el("span", "mt-scope", scope));
	open.addEventListener("click", () =>
		openTemplateEditor({ template: t, opener: open, onSaved: (s) => (focusId = s.id) }),
	);
	const menu = el("button", "btn btn-icon mt-menu", "⋯");
	menu.type = "button";
	menu.setAttribute("aria-label", `Acciones de «${t.name}»`);
	menu.addEventListener("click", () =>
		openActionMenu({
			title: t.name,
			opener: menu,
			anchor: menu,
			anchorAlign: "end",
			items: [
				{ id: "edit", label: "Editar" },
				{ id: "copy", label: "Duplicar" },
				{ id: "delete", label: "Eliminar…", kind: "danger" },
			],
			onPick: (id) => {
				if (id === "edit")
					openTemplateEditor({ template: t, opener: menu, onSaved: (s) => (focusId = s.id) });
				else if (id === "copy") void duplicate(t);
				else void remove(t);
			},
		}),
	);
	li.append(open, menu);
	return li;
}

async function duplicate(t: MessageTemplate): Promise<void> {
	try {
		const copy = await createMessageTemplate({
			name: copyName(t.name, t.projectId, templatesNow()),
			body: t.body,
			projectId: t.projectId,
		});
		focusId = copy.id;
		put(copy);
		panelStatus.textContent = `Copia creada: ${copy.name}`;
		showToast(`Plantilla «${copy.name}» creada`);
	} catch (err) {
		showToast(saveError(err).text, true);
	}
}

async function remove(t: MessageTemplate): Promise<void> {
	const ok = await confirmDialog({
		title: `Eliminar «${t.name}»`,
		message: "La plantilla de mensaje se elimina. No se puede deshacer.",
		confirmLabel: "Eliminar",
		cancelLabel: "Cancelar",
		danger: true,
	});
	if (!ok) return;
	try {
		await deleteMessageTemplate(t.id);
		cache = (cache ?? []).filter((x) => x.id !== t.id);
		changed();
		showToast(`Plantilla «${t.name}» eliminada`);
		// The row went away with its focus: the page's own button takes it.
		panel?.querySelector<HTMLElement>(".mt-head .btn")?.focus();
	} catch {
		showToast("No se pudo eliminar la plantilla. Volvé a intentar.", true);
	}
}

// ── The composer's button ───────────────────────────────────────────────────

/** «Administrar plantillas ›»: the page, on «Mensaje» (newSession.ts plugs it in). */
let manage: (opener: HTMLElement) => void = () => {};
export function setManageTemplates(fn: (opener: HTMLElement) => void): void {
	manage = fn;
}

export interface ComposerMenuOptions {
	opener: HTMLElement;
	/** The topic's project: its templates first, then the global ones. */
	projectId: string | null;
	/** The field's text now: «Guardar este borrador como plantilla…» only with some. */
	draft: string;
	onInsert: (t: MessageTemplate) => void;
	/** After the menu closed by any path. */
	onClose?: () => void;
}

/**
 * «Insertar plantilla»: the topic's templates as a menu anchored to the
 * button (CMP-5; a sheet across the screen on a phone, MOB-9), then «Guardar
 * este borrador como plantilla…» and «Administrar plantillas ›». Opens with
 * what is known and is not redrawn when a fresher read lands: an open menu
 * that changes under the finger takes the wrong item.
 */
let menuWaiting = false;

export function openComposerMenu(o: ComposerMenuOptions): void {
	if (!templatesLoaded()) {
		// Nothing to show yet: wait for the first read (short), then open —
		// once, however many taps landed meanwhile.
		if (menuWaiting) return;
		menuWaiting = true;
		const g = gen;
		loadTemplates().then(
			() => {
				menuWaiting = false;
				if (g === gen && o.opener.isConnected) openComposerMenu(o);
			},
			() => {
				menuWaiting = false;
				showToast("No se pudieron leer las plantillas. Volvé a intentar.", true);
			},
		);
		return;
	}
	void loadTemplates().catch(() => {});
	const g = topicTemplates(templatesNow(), o.projectId);
	const items: MenuItem[] = [];
	const byKey = new Map<string, MessageTemplate>();
	const addGroup = (list: MessageTemplate[], heading: string) =>
		list.forEach((t, i) => {
			byKey.set(`t${t.id}`, t);
			items.push({
				id: `t${t.id}`,
				label: t.name,
				hint: firstLine(t.body),
				scroll: true,
				...(i === 0 ? { heading } : {}),
			});
		});
	if (o.projectId && g.project.length)
		addGroup(g.project, projectName(o.projectId) ?? "Este proyecto");
	if (g.global.length) addGroup(g.global, "Todos los proyectos");
	const empty = items.length === 0;
	if (o.draft.trim())
		items.push({ id: "save", label: "Guardar este borrador como plantilla…", sepBefore: !empty });
	items.push({
		id: "manage",
		label: "Administrar plantillas ›",
		sepBefore: !empty && !o.draft.trim(),
	});
	// A phone: the action sheet (MOB-9) — anchored to a 44-px button at the
	// bottom, eight rows would cover the field they insert into.
	const phone = window.matchMedia?.("(max-width: 768px)").matches ?? false;
	openActionMenu({
		title: "Plantillas de mensaje",
		// Anchored: the button names it; the caption is only for a screen reader (CSS).
		caption: "Plantillas de mensaje",
		...(phone ? {} : { anchor: o.opener, anchorAlign: "start" as const }),
		...(empty
			? { prelude: el("p", "mt-compose-empty", "Todavía no hay plantillas de mensaje.") }
			: {}),
		opener: o.opener,
		className: "mt-compose-menu",
		items,
		onClose: o.onClose,
		onPick: (pick) => {
			const t = byKey.get(pick);
			if (t) o.onInsert(t);
			else if (pick === "save")
				openTemplateEditor({ body: o.draft.trim(), projectId: o.projectId, opener: o.opener });
			else if (pick === "manage") manage(o.opener);
		},
	});
}
