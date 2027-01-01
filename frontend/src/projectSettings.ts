// projectSettings.ts — «Ajustes del proyecto» (#892 R-B,
// `#/projects/<pid>/settings[/automatizacion|/esperas]`): a page of the
// project, the rail beside it (a phone: a screen of its own with ‹). Three
// tabs (#1746, CMP-9), by how often they are touched: General — Instrucciones
// para los agentes (#1709, projectInstructions.ts), Secretos, Rama de
// referencia (#1710, projectReference.ts), Biblioteca, Notificaciones;
// Automatización (5B, projectAutomation.ts); Esperas (its open waits and
// record). Each section loads on its own, so one that fails leaves the others
// readable; Notificaciones is a bridge to the account's dialog (the notices
// are per device).
//
// A secret's value is never shown and never kept: it is typed into a
// password field, sent once, and the field is emptied (and removed) as soon
// as the answer arrives — the page only ever holds names and times.

import {
	acpCreateSecret,
	acpDeleteSecret,
	acpReplaceSecret,
	acpSecrets,
	acpSharedLibrary,
	type ProjectSecret,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { openNotifications } from "./notificationsDialog.js";
import {
	automationSection,
	renderAutomation,
	setAutomationHooks,
	showAutomation,
	suspendAutomation,
	waitsSection,
} from "./projectAutomation.js";
import { projectName, projectState } from "./projectDirectory.js";
import {
	instructionsSection,
	renderInstructions,
	showInstructions,
	suspendInstructions,
} from "./projectInstructions.js";
import { leadSection, renderLead, showLead, suspendLead } from "./projectLead.js";
import {
	referenceSection,
	renderReference,
	showReference,
	suspendReference,
} from "./projectReference.js";
import { navigateProject, projectRouteHash, SETTINGS_TABS, type SettingsTab } from "./router.js";
import { meterEl } from "./sharedMeter.js";
import { button, el, retryButton, stateBox, syncChildren } from "./ui.js";

/** The server's own limits (backend acp/projectSecrets.ts). */
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const SECRETS_MAX = 64;
export const SECRET_VALUE_MAX = 4096;

// ── Words ───────────────────────────────────────────────────────────────────

/** The client's own check of a name: only the format and `ST_` (the server decides the rest). */
export function nameProblem(name: string): string | null {
	if (!SECRET_NAME_RE.test(name))
		return "Usá mayúsculas, números y _; empezá con una letra (hasta 64).";
	// The one ST_ name the person may store: the token Automatización reads with (5B).
	if (name.startsWith("ST_") && name !== GITHUB_TOKEN)
		return "Los nombres que empiezan con ST_ son de Shared Terminal. Elegí otro.";
	return null;
}

/** The reserved secret GitHub is read with; never given to an agent (backend RESERVED_SECRETS). */
export const GITHUB_TOKEN = "ST_GITHUB_TOKEN";

export function valueProblem(value: string): string | null {
	return value.length === 0
		? "Escribí el valor."
		: value.length > SECRET_VALUE_MAX || value.includes("\0")
			? `El valor admite hasta ${SECRET_VALUE_MAX} caracteres de texto.`
			: null;
}

/** A refused write, in the field's words; null: not the field's (a toast says it). */
export function fieldRefusal(code: string | undefined, name: string): string | null {
	switch (code) {
		case "invalid-name":
			return "Usá mayúsculas, números y _; empezá con una letra (hasta 64).";
		case "reserved-name":
			return name.startsWith("ST_")
				? "Los nombres que empiezan con ST_ son de Shared Terminal. Elegí otro."
				: `${name} es una variable del sistema y no se puede usar. Elegí otro nombre.`;
		case "secret-exists":
			return `Ya existe ${name}. Para cambiar su valor, usá «Reemplazar valor» en su fila.`;
		case "too-many-secrets":
			return `Este proyecto ya tiene ${SECRETS_MAX} secretos, el máximo. Eliminá uno que no uses.`;
		case "invalid-value":
			return `El valor admite hasta ${SECRET_VALUE_MAX} caracteres de texto.`;
		default:
			return null;
	}
}

const dayFmt = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "short" });
function updatedText(s: ProjectSecret): string {
	const d = new Date(s.updatedAt);
	return Number.isNaN(d.getTime()) ? "" : `actualizado ${dayFmt.format(d).replace(".", "")}`;
}

// ── Elements ────────────────────────────────────────────────────────────────

export const settingsHeader = el("div", "pv-header ps-topic-head pset-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Ajustes del proyecto");
titleEl.id = "ps-settings-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
titles.append(titleEl, subEl);
settingsHeader.append(back, titles);
back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid }, { replace: true });
});

// pset-project: this page only (Manager's pages reuse .pset and its classes).
const root = el("div", "pset pset-project");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);
const scroller = el("div", "pset-scroll");
const column = el("div", "pset-col");
scroller.append(column);

// The tabs (CMP-9 / A11Y-12: tablist, ←→ Inicio Fin, Tab enters the chosen
// one), sticky over the column so a tab is never a scroll to the top away.
// A switch replaces the address (NAV-1): Back leaves the page, it does not
// walk the tabs.
const TAB_LABELS: Record<SettingsTab, string> = {
	general: "General",
	automatizacion: "Automatización",
	esperas: "Esperas",
};
const tabBar = el("div", "pset-tabbar");
const tabStrip = el("div", "acp-inbox-tabs pset-tabs");
tabBar.append(tabStrip);
tabStrip.setAttribute("role", "tablist");
tabStrip.setAttribute("aria-label", "Ajustes del proyecto");
const tabEls = {} as Record<SettingsTab, HTMLButtonElement>;
const panels = {} as Record<SettingsTab, HTMLElement>;
for (const t of SETTINGS_TABS) {
	const b = el("button", "acp-inbox-tab", TAB_LABELS[t]);
	b.type = "button";
	b.id = `pset-tab-${t}`;
	b.setAttribute("role", "tab");
	b.setAttribute("aria-controls", `pset-panel-${t}`);
	b.addEventListener("click", () => pickTab(t));
	tabEls[t] = b;
	tabStrip.append(b);
	const panel = el("div", "pset-panel");
	panel.id = `pset-panel-${t}`;
	panel.setAttribute("role", "tabpanel");
	panel.setAttribute("aria-labelledby", b.id);
	panels[t] = panel;
}
tabStrip.addEventListener("keydown", (e) => {
	if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
	e.preventDefault();
	const i = SETTINGS_TABS.indexOf(tab);
	const n = SETTINGS_TABS.length;
	const next =
		e.key === "Home"
			? 0
			: e.key === "End"
				? n - 1
				: e.key === "ArrowRight"
					? (i + 1) % n
					: (i - 1 + n) % n;
	const t = SETTINGS_TABS[next]!;
	pickTab(t);
	tabEls[t].focus();
});

/** A tab chosen here: the address says it, and the route draws it (settingsPage). */
function pickTab(t: SettingsTab): void {
	if (!pid || t === tab) return;
	showTab(t);
	navigateProject({ projectId: pid, page: "settings", settings: t }, { replace: true });
}

function showTab(t: SettingsTab): void {
	// Another tab starts at its top, not at the scroll the last one left.
	if (t !== tab) scroller.scrollTop = 0;
	tab = t;
	for (const x of SETTINGS_TABS) {
		const on = x === t;
		tabEls[x].setAttribute("aria-selected", String(on));
		tabEls[x].tabIndex = on ? 0 : -1;
		panels[x].hidden = !on;
	}
}

// Secretos
const secSection = el("section", "pset-section");
const secHeading = el("h3", "pset-h", "Secretos");
secHeading.id = "pset-secrets-h";
secSection.setAttribute("aria-labelledby", secHeading.id);
// One line above the list; what they do in the messages and what they do
// not protect, at its foot (#174).
const secHelp = el("p", "pset-help");
secHelp.append(
	"Los agentes los usan con ",
	el("code", undefined, "st secret run -- <comando>"),
	". Acá solo se ven los nombres: un valor guardado no se vuelve a leer.",
);
const secBody = el("div", "pset-secrets");
const secList = el("ul", "pset-list");
secList.setAttribute("aria-labelledby", secHeading.id);
const addRow = el("div", "pset-add-row");
const addBtn = button("+ Agregar secreto", "btn sm", () => openAdd());
const addWhy = el("span", "pset-why");
addRow.append(addBtn, addWhy);
const limitNote = el("p", "pset-note");
limitNote.append(
	"En los mensajes de los agentes, un valor guardado (de 8 caracteres o más) se ve como ",
	el("code", undefined, "[secreto:NOMBRE]"),
	". Eso no lo protege del agente: lo puede leer y escribir en un archivo, un commit o de otra forma. Guardá solo credenciales de prueba, de alcance bajo y que se puedan rotar.",
);
const archiveNote = el("p", "pset-note", "Si archivás el proyecto, sus secretos se borran.");
secSection.append(secHeading, secHelp, secBody, limitNote, archiveNote);

// Biblioteca (#894): only a bridge to the project's shared files.
const libSection = el("section", "pset-section");
/** The space the project's files use (sharedMeter.ts); empty without the data. */
const libMeter = el("div", "pset-meter");
let meterGen = 0;

/** One read of the library's first row, for its space (Adjuntos II). */
async function loadMeter(projectId: string): Promise<void> {
	const g = ++meterGen;
	libMeter.replaceChildren();
	try {
		const page = await acpSharedLibrary(projectId, { limit: 1 });
		if (g !== meterGen || pid !== projectId) return;
		const m = meterEl(page);
		libMeter.replaceChildren(...(m ? [m] : []));
	} catch {
		// Without the data the meter is not drawn (never «0 B»).
	}
}
const libHeading = el("h3", "pset-h", "Biblioteca");
libHeading.id = "pset-library-h";
libSection.setAttribute("aria-labelledby", libHeading.id);
const libLink = el("a", "btn sm", "Abrir ›");
libLink.setAttribute("aria-label", "Abrir la Biblioteca");
libLink.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid, page: "shared" });
});
{
	const row = el("div", "pset-bridge");
	const help = el("p", "pset-help");
	help.append(
		"Lo que adjuntás en un tema y lo que comparten los agentes con ",
		el("code", undefined, "st share"),
		".",
	);
	row.append(help, libLink);
	libSection.append(libHeading, row, libMeter);
}

// Notificaciones: only a bridge — the notices are set per device, in the account.
const notifSection = el("section", "pset-section");
const notifHeading = el("h3", "pset-h", "Notificaciones");
notifHeading.id = "pset-notif-h";
notifSection.setAttribute("aria-labelledby", notifHeading.id);
{
	const row = el("div", "pset-bridge");
	row.append(
		el(
			"p",
			"pset-help",
			"Los avisos se configuran en cada dispositivo, desde Cuenta › Notificaciones.",
		),
	);
	const open = button("Abrir ›", "btn sm", () => openNotifications(open));
	open.setAttribute("aria-label", "Abrir Notificaciones");
	row.append(open);
	notifSection.append(notifHeading, row);
}

// The project's own state (archived / not found): no section shows.
const goneBox = stateBox("info", {
	title: "Proyecto no encontrado",
	text: "No existe o fue archivado.",
});

// ── State ───────────────────────────────────────────────────────────────────

/** The project on screen; null: the page is off screen. */
let pid: string | null = null;
let tab: SettingsTab = "general";
let gen = 0;
type Load = "loading" | "error" | "ready";
let secLoad: Load = "loading";
let secrets: ProjectSecret[] = [];
/** The secrets' project, as read (a return keeps them while re-reading). */
let readFor: string | null = null;
/** The add form is open. */
let adding = false;
/** The row whose «Reemplazar valor» form is open. */
let replacing: string | null = null;
/** A write in flight (one at a time: the buttons wait). */
let busy = false;

// ── The page (projectsView.ts) ──────────────────────────────────────────────

export function settingsPage(projectId: string, t: SettingsTab): HTMLElement {
	const changed = pid !== projectId;
	pid = projectId;
	showTab(t);
	back.href = projectRouteHash({ projectId });
	libLink.href = projectRouteHash({ projectId, page: "shared" });
	if (changed) {
		adding = false;
		replacing = null;
		void loadMeter(projectId);
		showReference(projectId);
		showLead(projectId);
		showInstructions(projectId);
		showAutomation(projectId);
		if (readFor !== projectId) {
			secrets = [];
			secLoad = "loading";
		}
		void loadSecrets();
	}
	render();
	return root;
}

/** Off screen: forms close, so no typed value stays in a field. */
export function suspendSettings(): void {
	if (pid === null) return;
	pid = null;
	gen++;
	adding = false;
	replacing = null;
	clearForms();
	suspendReference();
	suspendLead();
	suspendInstructions();
	suspendAutomation();
}

export function resetSettings(): void {
	suspendSettings();
	readFor = null;
	secrets = [];
	secLoad = "loading";
}

/** The header on a phone goes into the app's header (placeSpace). */
let headerInPage = true;
export function placeSettingsHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && settingsHeader.parentElement === root) settingsHeader.remove();
	if (pid) render();
}

/** The project list changed (a rename, an archive elsewhere). */
export function repaintSettings(): void {
	if (pid) render();
}

async function loadSecrets(): Promise<void> {
	const p = pid;
	if (!p) return;
	const my = ++gen;
	try {
		const list = await acpSecrets(p);
		if (my !== gen || pid !== p) return;
		secrets = list;
		readFor = p;
		secLoad = "ready";
	} catch (err) {
		if (my !== gen || pid !== p) return;
		if (gone(err)) return;
		secLoad = "error";
	}
	render();
}

/** A 404 on any route: the project was archived meanwhile — the page's own state, not an error per secret. */
function gone(err: unknown): boolean {
	const e = err as { status?: number; code?: string };
	if (e.status !== 404 || e.code === "secret-not-found") return false;
	window.dispatchEvent(new CustomEvent("st:projects-changed"));
	return true;
}

// ── Rendering ───────────────────────────────────────────────────────────────

function render(): void {
	const p = pid;
	if (!p) return;
	const isGone = projectState(p) === "gone";
	const name = projectName(p) ?? "";
	if (subEl.textContent !== name) subEl.textContent = name;
	if (isGone) {
		clearForms();
		syncChildren(column, [goneBox]);
	} else {
		renderSecrets();
		renderReference();
		renderLead();
		renderInstructions();
		renderAutomation();
		syncChildren(panels.general, [
			instructionsSection,
			secSection,
			referenceSection,
			leadSection,
			libSection,
			notifSection,
		]);
		syncChildren(panels.automatizacion, [automationSection]);
		syncChildren(panels.esperas, [waitsSection]);
		syncChildren(column, [tabBar, ...SETTINGS_TABS.map((x) => panels[x])]);
	}
	syncChildren(root, [...(headerInPage ? [settingsHeader] : []), scroller]);
}

function renderSecrets(): void {
	if (secLoad === "loading" && !secrets.length) {
		syncChildren(secBody, [stateBox("loading", "Cargando…")]);
		return;
	}
	if (secLoad === "error") {
		syncChildren(secBody, [
			stateBox(
				"error",
				{ title: "No se pudieron cargar los secretos", text: "Probá de nuevo en un momento." },
				retryButton(() => {
					secLoad = "loading";
					render();
					void loadSecrets();
				}),
			),
		]);
		return;
	}
	const full = secrets.length >= SECRETS_MAX;
	addBtn.disabled = full || busy;
	addWhy.textContent = full ? `Llegaste al máximo de ${SECRETS_MAX} secretos.` : "";
	addRow.hidden = adding;
	const parts: HTMLElement[] = [];
	if (!secrets.length && !adding) parts.push(el("p", "pset-empty", "Sin secretos todavía."));
	if (secrets.length) {
		syncChildren(
			secList,
			secrets.map((s) => rowOf(s)),
		);
		parts.push(secList);
	}
	parts.push(adding ? addForm.el : addRow);
	syncChildren(secBody, parts);
}

// ── A row ───────────────────────────────────────────────────────────────────

const rowEls = new Map<string, { sig: string; li: HTMLLIElement }>();
function rowOf(s: ProjectSecret): HTMLLIElement {
	const open = replacing === s.name;
	const sig = `${s.updatedAt}|${open}`;
	const kept = rowEls.get(s.name);
	if (kept?.sig === sig) return kept.li;
	const li = el("li", "pset-row");
	li.dataset.name = s.name;
	const main = el("div", "pset-row-main");
	main.append(el("span", "pset-name", s.name), el("span", "pset-when", updatedText(s)));
	const more = button(
		"⋯",
		"btn btn-icon pset-more",
		() => rowMenu(s.name, more),
		`Acciones de ${s.name}`,
	);
	more.setAttribute("aria-haspopup", "menu");
	li.append(main, more);
	if (open) li.append(replaceForm.el);
	rowEls.set(s.name, { sig, li });
	return li;
}

function rowMenu(name: string, opener: HTMLElement): void {
	openActionMenu({
		title: name,
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			{ id: "replace", label: "Reemplazar valor…", enabled: !busy },
			{ id: "delete", label: "Eliminar…", kind: "danger", sepBefore: true, enabled: !busy },
		],
		onPick: (id) => {
			if (id === "replace") openReplace(name);
			else if (id === "delete") void removeFlow(name);
		},
	});
}

// ── Forms ───────────────────────────────────────────────────────────────────

interface Field {
	wrap: HTMLElement;
	input: HTMLInputElement;
	err: HTMLElement;
}
let fieldSeq = 0;
function field(label: string, kind: "name" | "value"): Field {
	const id = `pset-f${++fieldSeq}`;
	const wrap = el("div", "pset-field");
	const l = el("label", "pset-label", label);
	l.htmlFor = id;
	const input = el("input", kind === "name" ? "pset-input is-mono" : "pset-input");
	input.id = id;
	input.autocomplete = kind === "name" ? "off" : "new-password";
	input.spellcheck = false;
	if (kind === "name") {
		input.type = "text";
		input.autocapitalize = "characters";
	} else input.type = "password";
	const err = el("p", "pset-err");
	err.id = `${id}-err`;
	err.hidden = true;
	wrap.append(l, input, err);
	return { wrap, input, err };
}

function setError(f: Field, text: string | null): void {
	f.err.textContent = text ?? "";
	f.err.hidden = !text;
	if (text) {
		f.input.setAttribute("aria-invalid", "true");
		f.input.setAttribute("aria-describedby", f.err.id);
	} else {
		f.input.removeAttribute("aria-invalid");
		f.input.removeAttribute("aria-describedby");
	}
}

const addForm = (() => {
	const form = el("form", "pset-form");
	form.setAttribute("aria-label", "Agregar secreto");
	const name = field("Nombre", "name");
	const value = field("Valor", "value");
	const save = el("button", "btn sm primary", "Guardar");
	save.type = "submit";
	const cancel = button("Cancelar", "btn sm", () => closeAdd());
	const actions = el("div", "pset-form-actions");
	actions.append(save, cancel);
	form.append(name.wrap, value.wrap, actions);
	name.input.addEventListener("input", () => {
		// Upper case as typed: the only form a name takes.
		const v = name.input.value.toUpperCase();
		if (v !== name.input.value) name.input.value = v;
		if (!name.err.hidden) setError(name, null);
	});
	value.input.addEventListener("input", () => {
		if (!value.err.hidden) setError(value, null);
	});
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void submitAdd();
	});
	form.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			e.stopPropagation();
			closeAdd();
		}
	});
	return { el: form, name, value, save, cancel };
})();

const replaceForm = (() => {
	const form = el("form", "pset-form pset-replace");
	const value = field("Valor nuevo", "value");
	const save = el("button", "btn sm primary", "Reemplazar");
	save.type = "submit";
	const cancel = button("Cancelar", "btn sm", () => closeReplace());
	const actions = el("div", "pset-form-actions");
	actions.append(save, cancel);
	form.append(value.wrap, actions);
	value.input.addEventListener("input", () => {
		if (!value.err.hidden) setError(value, null);
	});
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void submitReplace();
	});
	form.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			e.stopPropagation();
			closeReplace();
		}
	});
	return { el: form, value, save, cancel };
})();

/** No typed value outlives its form: emptied on every close. */
function clearForms(): void {
	addForm.name.input.value = "";
	addForm.value.input.value = "";
	replaceForm.value.input.value = "";
	setError(addForm.name, null);
	setError(addForm.value, null);
	setError(replaceForm.value, null);
}

function setBusy(b: boolean): void {
	busy = b;
	for (const x of [addForm.save, addForm.cancel, replaceForm.save, replaceForm.cancel])
		x.disabled = b;
	addForm.name.input.readOnly = b;
	addForm.value.input.readOnly = b;
	replaceForm.value.input.readOnly = b;
}

function openAdd(name = ""): void {
	if (busy || secrets.length >= SECRETS_MAX) return;
	closeReplace();
	adding = true;
	clearForms();
	addForm.name.input.value = name;
	render();
	(name ? addForm.value.input : addForm.name.input).focus();
}

// «Agregarlo en Secretos ›» (Automatización): General first, then the form
// with the name written (a field in a hidden panel takes no focus).
setAutomationHooks({
	addSecret: (name) => {
		pickTab("general");
		openAdd(name);
		addForm.el.scrollIntoView({ block: "nearest" });
	},
});

function closeAdd(focus = true): void {
	adding = false;
	addForm.name.input.value = "";
	addForm.value.input.value = "";
	setError(addForm.name, null);
	setError(addForm.value, null);
	render();
	if (focus && !addBtn.disabled) addBtn.focus();
}

function openReplace(name: string): void {
	if (busy) return;
	if (adding) closeAdd(false);
	replacing = name;
	replaceForm.value.input.value = "";
	setError(replaceForm.value, null);
	replaceForm.el.setAttribute("aria-label", `Reemplazar el valor de ${name}`);
	render();
	replaceForm.value.input.focus();
}

function closeReplace(focus = true): void {
	const was = replacing;
	replacing = null;
	replaceForm.value.input.value = "";
	setError(replaceForm.value, null);
	render();
	if (focus && was)
		secList.querySelector<HTMLElement>(`li[data-name="${CSS.escape(was)}"] .pset-more`)?.focus();
}

async function submitAdd(): Promise<void> {
	const p = pid;
	if (!p || busy) return;
	const name = addForm.name.input.value.trim();
	const value = addForm.value.input.value;
	const np = nameProblem(name);
	const vp = valueProblem(value);
	setError(addForm.name, np);
	setError(addForm.value, vp);
	if (np) return addForm.name.input.focus();
	if (vp) return addForm.value.input.focus();
	setBusy(true);
	try {
		const s = await acpCreateSecret(p, name, value);
		if (pid !== p) return;
		secrets = [...secrets.filter((x) => x.name !== s.name), s].sort((a, b) =>
			a.name.localeCompare(b.name),
		);
		closeAdd(false);
		showToast(`Se guardó ${s.name}.`);
		addBtn.focus();
	} catch (err) {
		if (pid !== p) return;
		if (gone(err)) return;
		const e = err as { status?: number; code?: string };
		const said = fieldRefusal(e.code, name);
		if (e.code === "invalid-value") setError(addForm.value, said);
		else if (said) {
			setError(addForm.name, said);
			addForm.name.input.focus();
		} else showToast(writeFailed(err, "No se pudo guardar"), true);
		if (e.code === "too-many-secrets") void loadSecrets();
	} finally {
		setBusy(false);
		render();
	}
}

async function submitReplace(): Promise<void> {
	const p = pid;
	const name = replacing;
	if (!p || !name || busy) return;
	const value = replaceForm.value.input.value;
	const vp = valueProblem(value);
	setError(replaceForm.value, vp);
	if (vp) return replaceForm.value.input.focus();
	setBusy(true);
	try {
		const s = await acpReplaceSecret(p, name, value);
		if (pid !== p) return;
		secrets = secrets.map((x) => (x.name === s.name ? s : x));
		closeReplace();
		showToast(`Se reemplazó el valor de ${name}.`);
	} catch (err) {
		if (pid !== p) return;
		if (gone(err)) return;
		const e = err as { code?: string };
		if (e.code === "secret-not-found") {
			// Another device deleted it.
			closeReplace(false);
			showToast(`${name} ya no existe`, true);
			void loadSecrets();
		} else if (e.code === "invalid-value") setError(replaceForm.value, fieldRefusal(e.code, name));
		else showToast(writeFailed(err, "No se pudo reemplazar"), true);
	} finally {
		setBusy(false);
		render();
	}
}

async function removeFlow(name: string): Promise<void> {
	const p = pid;
	if (!p || busy) return;
	const ok = await confirmDialog({
		title: `Eliminar ${name}`,
		message:
			"Los agentes del proyecto dejan de recibirlo desde su próxima ejecución. El valor no se puede recuperar.",
		confirmLabel: "Eliminar",
		cancelLabel: "Cancelar",
	}).catch(() => false);
	if (!ok || pid !== p) return;
	setBusy(true);
	try {
		await acpDeleteSecret(p, name);
		if (pid !== p) return;
		secrets = secrets.filter((x) => x.name !== name);
		rowEls.delete(name);
		showToast(`Se eliminó ${name}.`);
	} catch (err) {
		if (pid !== p) return;
		if (gone(err)) return;
		if ((err as { code?: string }).code === "secret-not-found") {
			secrets = secrets.filter((x) => x.name !== name);
			showToast(`${name} ya no existe`, true);
		} else showToast(writeFailed(err, "No se pudo eliminar"), true);
	} finally {
		setBusy(false);
		render();
		(addBtn.disabled ? titleEl : addBtn).focus({ preventScroll: true });
	}
}

function writeFailed(err: unknown, what: string): string {
	const e = err as { status?: number; code?: string };
	if (e.status === undefined) return "No se pudo conectar. Volvé a intentar.";
	return `${what} (${e.code ?? e.status}).`;
}

/** For «Archivar proyecto…»: how many secrets it has; null when the read failed. */
export async function secretCount(projectId: string): Promise<number | null> {
	try {
		return (await acpSecrets(projectId)).length;
	} catch {
		return null;
	}
}
