// acpSettings.ts — «Ajustes del agente»: an ACP agent's settings, as a
// dialog (3B F5: they lived in the individual chat, now gone). Opened from
// the ⋯ of the agent's session (sessionCore's menu extras) and from the
// agent's menu in a project (toolsView.openAgentMenu). What needs the
// person — a model or effort pending or refused, a login missing, no
// project — is flagged on the session's ⋯ itself.
//
//   - runtime; model and effort — «Esfuerzo» — (stored at once, applied by its runner while
//     idle); its project — the only way in for an agent without one: a
//     conversation always belongs to a project;
//   - how many messages it takes at once, and whether its conversations run
//     in parallel;
//   - «Conectar cuenta»: the adapter's own login methods, each in a new
//     terminal tab of the agent's session.
//
// Three tabs (CMP-9, a tablist): General (the above), Instrucciones
// (agentInstructions.ts) and Skills (agentSkills.ts), both read from the
// agent's disk (#938).
//
// It is a dialog (components/dialog.ts): over everything, `inert`
// underneath, so the terminal keeps its box — opening it sends no resize.

import {
	ACP_MODELS,
	effortLabel,
	effortState,
	modelLabel,
	modelState,
	saveErrorText,
} from "./acpModel.js";
import { acpReadTicket, setAcpAgents } from "./acpRegistry.js";
import {
	agentUpdated,
	hideInstructions,
	sessionSynced,
	showInstructions,
} from "./agentInstructions.js";
import {
	hideSkills,
	resetSkillsView,
	showSkills,
	skillsAgentUpdated,
	skillsSessionSynced,
} from "./agentSkills.js";
import {
	type AcpAgentInfo,
	acpListAgents,
	acpLogin,
	acpSetAccountConnectors,
	acpSetConcurrency,
	acpSetEffort,
	acpSetModel,
	acpSetParallel,
	acpSetProject,
	isLoggedIn,
} from "./api.js";
import { createDialog, type Dialog, dialogShell } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { projects } from "./projectDirectory.js";
import { setSessionMenuExtras } from "./sessionCore.js";
import { activeSessionId } from "./sessionState.js";
import { el } from "./ui.js";
import { onSessionSync } from "./viewSwitch.js";

let agentsBySession = new Map<string, AcpAgentInfo>();

async function loadAgents(): Promise<void> {
	if (!isLoggedIn()) return;
	try {
		const ticket = acpReadTicket();
		const list = await acpListAgents();
		agentsBySession = new Map(list.map((a) => [a.sessionId, a]));
		setAcpAgents(list, ticket);
	} catch {
		/* keep what we had */
	}
}

function byName(name: string): AcpAgentInfo | null {
	for (const a of agentsBySession.values()) if (a.name === name) return a;
	return null;
}

/** Other places showing these rows (the Manager's Técnico): told of every save that landed. */
const savedListeners = new Set<(info: AcpAgentInfo) => void>();
export function onAgentSaved(fn: (info: AcpAgentInfo) => void): void {
	savedListeners.add(fn);
}

/** A write answered: the copy here (and the registry, by the next read) follows it. */
function patched(info: AcpAgentInfo): void {
	const prev = agentsBySession.get(info.sessionId);
	agentsBySession.set(info.sessionId, { ...prev, ...info } as AcpAgentInfo);
	paintMenuFlag();
	if (shown === info.name) render();
	for (const fn of savedListeners) fn(info);
}

// ── The session's ⋯ ────────────────────────────────────────────────────────

onSessionSync(() => {
	if (!isLoggedIn()) return;
	// A session that started (its «Poner en marcha») reads its disk now.
	if (shown && tab === "instructions") sessionSynced();
	if (shown && tab === "skills") skillsSessionSynced();
	void loadAgents().then(() => {
		registerMenuExtras();
		paintMenuFlag();
	});
});
window.addEventListener("st:projects-changed", () => {
	if (shown) render();
});

let extrasRegistered = false;
function registerMenuExtras(): void {
	if (extrasRegistered) return;
	extrasRegistered = true;
	setSessionMenuExtras((s) => {
		const a = agentsBySession.get(s.sessionId);
		if (!a) return { items: [], onPick: () => false };
		return {
			items: [{ id: "acp-settings", label: "Ajustes del agente", hint: flagWhy(a) ?? undefined }],
			onPick: (id) => {
				if (id !== "acp-settings") return false;
				openAgentSettings(a.name, document.getElementById("session-menu-btn"));
				return true;
			},
		};
	});
}

/** What the agent's settings need from the person, in words (null: nothing). */
function flagWhy(a: AcpAgentInfo): string | null {
	const ms = modelState(a);
	const es = effortState(a);
	if (ms === "failed") return "el modelo no se aplicó";
	if (es === "failed") return "el esfuerzo no se aplicó";
	if (a.authRequired) return "falta conectar una cuenta";
	if (!a.projectId) return "Sin proyecto · Asignale uno para conversar";
	if (ms === "pending") return "cambio de modelo pendiente";
	if (es === "pending") return "cambio de esfuerzo pendiente";
	return null;
}

function paintMenuFlag(): void {
	const btn = document.getElementById("session-menu-btn");
	if (!btn) return;
	const a = activeSessionId ? agentsBySession.get(activeSessionId) : undefined;
	const why = a ? flagWhy(a) : null;
	let mark = btn.querySelector<HTMLElement>(".bar-menu-flag");
	if (!why) {
		mark?.remove();
		btn.setAttribute("aria-label", "Acciones de la sesión");
		return;
	}
	if (!mark) {
		mark = el("span", "bar-menu-flag");
		mark.setAttribute("aria-hidden", "true");
		btn.append(mark);
	}
	mark.textContent = why.startsWith("cambio") ? "…" : "!";
	btn.setAttribute("aria-label", `Acciones de la sesión (${why})`);
}

// ── The dialog ──────────────────────────────────────────────────────────────

type Tab = "general" | "instructions" | "skills";
const TABS: Array<{ id: Tab; label: string }> = [
	{ id: "general", label: "General" },
	{ id: "instructions", label: "Instrucciones" },
	{ id: "skills", label: "Skills" },
];

let dialog: Dialog | null = null;
let titleEl: HTMLElement | null = null;
/** General's panel (the rows below render into it). */
let body: HTMLElement | null = null;
let panels: Record<Tab, HTMLElement> | null = null;
let tabEls: Record<Tab, HTMLButtonElement> | null = null;
let tab: Tab = "general";
/** The agent whose settings are open. */
let shown: string | null = null;
let openGen = 0;

/** «Ajustes del agente» of agent `name`; focus returns to `opener` on close. */
export function openAgentSettings(name: string, opener?: Element | null): void {
	build();
	shown = name;
	resetSkillsView(name);
	// A field's last word is of the agent it was said for, and of this opening.
	fieldSaid.clear();
	saveErrors.clear();
	const g = ++openGen;
	render();
	// Every opening starts on General and reads the disk tabs again when shown.
	pickTab("general", true);
	dialog!.open(opener ?? document.activeElement);
	// Its state as of now (a model applied meanwhile, a login done).
	void loadAgents().then(() => {
		if (g === openGen && dialog?.isOpen()) {
			render();
			paintMenuFlag();
		}
	});
}

function build(): void {
	if (dialog) return;
	const shell = dialogShell({
		title: "Ajustes del agente",
		titleId: "acp-settings-title",
		className: "acp-settings-dialog",
		cardClass: "acp-settings-card",
		closeLabel: "Cerrar ajustes",
	});
	const { root, card, close } = shell;
	titleEl = shell.titleEl;
	body = el("div", "acp-settings");
	panels = {
		general: body,
		instructions: el("div", "acp-settings-panel agent-disk"),
		skills: el("div", "acp-settings-panel agent-disk"),
	};
	card.append(tabStrip());
	for (const t of TABS) {
		const p = panels[t.id];
		p.id = `acp-settings-panel-${t.id}`;
		p.setAttribute("role", "tabpanel");
		p.setAttribute("aria-labelledby", `acp-settings-tab-${t.id}`);
		card.append(p);
	}
	document.body.append(root);
	dialog = createDialog(root, {
		initialFocus: () => tabEls?.[tab] ?? close,
		onClose: () => {
			hideInstructions();
			hideSkills();
			shown = null;
			openGen++;
		},
	});
}

/** The three tabs (CMP-9 / A11Y-12: tablist, ←→ Inicio Fin, Tab enters the chosen one). */
function tabStrip(): HTMLElement {
	const strip = el("div", "acp-inbox-tabs acp-settings-tabs");
	strip.setAttribute("role", "tablist");
	strip.setAttribute("aria-label", "Ajustes del agente");
	const els = {} as Record<Tab, HTMLButtonElement>;
	for (const t of TABS) {
		const b = el("button", "acp-inbox-tab", t.label);
		b.type = "button";
		b.id = `acp-settings-tab-${t.id}`;
		b.setAttribute("role", "tab");
		b.setAttribute("aria-controls", `acp-settings-panel-${t.id}`);
		b.addEventListener("click", () => pickTab(t.id));
		els[t.id] = b;
		strip.append(b);
	}
	tabEls = els;
	strip.addEventListener("keydown", (e) => {
		if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
		e.preventDefault();
		const i = TABS.findIndex((t) => t.id === tab);
		const n = TABS.length;
		const next =
			e.key === "Home"
				? 0
				: e.key === "End"
					? n - 1
					: e.key === "ArrowRight"
						? (i + 1) % n
						: (i - 1 + n) % n;
		const id = TABS[next]!.id;
		pickTab(id);
		tabEls?.[id].focus();
	});
	return strip;
}

/** Show tab `t`; `force`: re-show it even if it is the current one (an opening). */
function pickTab(t: Tab, force = false): void {
	if (!panels || !tabEls) return;
	if (tab === t && !force) return;
	if (tab === "instructions" && t !== "instructions") hideInstructions();
	if (tab === "skills" && t !== "skills") hideSkills();
	tab = t;
	for (const x of TABS) {
		const on = x.id === t;
		tabEls[x.id].setAttribute("aria-selected", String(on));
		tabEls[x.id].tabIndex = on ? 0 : -1;
		panels[x.id].hidden = !on;
	}
	const a = shown ? byName(shown) : null;
	if (!a) return;
	if (t === "instructions") showInstructions(panels.instructions, a);
	else if (t === "skills") showSkills(panels.skills, a);
}

function render(): void {
	if (!body || !titleEl || !shown) return;
	const a = byName(shown);
	titleEl.textContent = `Ajustes de @${shown}`;
	if (!a) {
		body.replaceChildren(el("p", "acp-chat-meta", "Cargando…"));
		return;
	}
	agentUpdated(a);
	skillsAgentUpdated(a);
	// A tab opened before the agent was known shows it now.
	if (panels && tab !== "general" && panels[tab].childElementCount === 0) pickTab(tab, true);
	// The focus survives a re-render: it goes back to the same control.
	const focused = document.activeElement as HTMLElement | null;
	const which = focused && body.contains(focused) ? focused.dataset.ctl : undefined;
	const parts: HTMLElement[] = [
		settingRow("acp-chat-runtime", "Runtime", el("span", "acp-chat-meta", a.runtime)),
	];
	// The main checkout's last sync check (#1706), as its runner wrote it: a
	// fact to read here, never a notice. Not reported yet is «desconocido»,
	// never «al día».
	parts.push(
		settingRow(
			"acp-chat-checkout",
			"Checkout principal",
			el("span", "acp-chat-meta", a.checkout?.summary ?? "desconocido · todavía no se comprobó"),
		),
	);
	parts.push(
		modelRow(a),
		effortRow(a),
		concurrencyHead(),
		messagesRow(a),
		parallelRow(a),
		projectRow(a),
	);
	// A Manager never gets them (#1705): no setting to show.
	if (a.profile !== "manager") parts.push(connectorsRow(a));
	if (a.authRequired) parts.push(loginBox(a));
	body.replaceChildren(...parts);
	if (which) body.querySelector<HTMLElement>(`[data-ctl="${which}"]`)?.focus();
}

/**
 * «Conectar cuenta»: the adapter's own login methods; each opens a terminal
 * tab of the agent's session running the official `claude auth login`.
 */
function loginBox(a: AcpAgentInfo): HTMLElement {
	const box = el("div", "acp-chat-notice");
	box.append(
		el(
			"div",
			undefined,
			"El agente necesita conectar una cuenta de Claude (una sola vez por sesión; queda guardada en la sesión). Sus mensajes quedan pendientes y se procesan solos al conectar.",
		),
	);
	const actions = el("div", "acp-login-actions");
	for (const m of a.loginMethods ?? []) {
		const b = el("button", "btn sm primary", `Conectar cuenta · ${m.name}`);
		b.type = "button";
		b.dataset.ctl = `login:${m.id}`;
		b.title = m.description || m.name;
		b.addEventListener("click", () => {
			b.disabled = true;
			void acpLogin(a.name, m.id)
				.then(({ sessionId, tabId }) => {
					dialog?.close();
					window.dispatchEvent(
						new CustomEvent("st:open-terminal-tab", { detail: { sessionId, tabId } }),
					);
				})
				.catch((err: Error) => showToast(`No se pudo abrir el login: ${err.message}`, true))
				.finally(() => (b.disabled = false));
		});
		actions.append(b);
	}
	const hint = el("div", "acp-chat-meta");
	hint.append(
		"También podés ejecutar ",
		el("code", undefined, "claude auth login"),
		" (o ",
		el("code", undefined, "claude"),
		" y ",
		el("code", undefined, "/login"),
		") en la Terminal de su sesión.",
	);
	box.append(actions, hint);
	return box;
}

/**
 * A failed save's words, by control, until the next change of that control or
 * a save that lands (CMP-16). Kept here, not on the element: a live update
 * re-renders the rows, and a 409/404 re-reads the agent on purpose.
 */
const saveErrors = new Map<string, { text: string; title: string }>();
let errorSeq = 0;

/**
 * A select saved by an explicit button, never on `change` alone (keyboard
 * type-ahead fires it). A failed save says why under the field, not in a toast.
 */
function savedSelect(
	ctl: string,
	label: string,
	options: Array<[string, string]>,
	value: string,
	saveLabel: string,
	save: (v: string) => Promise<AcpAgentInfo>,
	what: string,
	status?: HTMLElement,
): { select: HTMLSelectElement; button: HTMLButtonElement; error: HTMLElement } {
	const select = el("select", `acp-${ctl}-select`);
	select.dataset.ctl = ctl;
	select.setAttribute("aria-label", label);
	for (const [v, text] of options) select.append(new Option(text, v));
	select.value = value;
	const button = el("button", "btn sm", saveLabel);
	button.type = "button";
	button.dataset.ctl = `${ctl}-save`;
	button.hidden = true;
	const error = el("p", "acp-set-error");
	error.id = `acp-set-error-${++errorSeq}`;
	// An alert only for the failure that just happened: the rows are rebuilt
	// on every live update (and on purpose after a 409/404), and an element
	// born with role="alert" and its text is announced again each time. A
	// rebuilt one keeps the words on screen and tied to its field
	// (aria-describedby), without saying them again.
	const paint = (): void => {
		const e = saveErrors.get(ctl);
		error.hidden = !e;
		error.textContent = e?.text ?? "";
		if (e) error.title = e.title;
		else error.removeAttribute("title");
		if (e) select.setAttribute("aria-describedby", error.id);
		else select.removeAttribute("aria-describedby");
	};
	paint();
	select.addEventListener("change", () => {
		button.hidden = select.value === value;
		saveErrors.delete(ctl);
		paint();
	});
	button.addEventListener("click", () => {
		select.disabled = button.disabled = true;
		if (status) say(status, ctl, "Guardando…");
		void save(select.value)
			.then((info) => {
				// Said again after the re-render the answer brings (fieldSaid).
				if (status) fieldSaid.set(ctl, "Guardado");
				saveErrors.delete(ctl);
				paint();
				patched(info);
				// The registry too: the sidebar files the agent under its project.
				void loadAgents();
			})
			.catch((err: Error) => {
				select.value = value;
				button.hidden = true;
				// The failure is the field's error line (role=alert), not its status.
				if (status) say(status, ctl, "");
				saveErrors.set(ctl, { text: saveErrorText(what, err), title: err.message ?? "" });
				error.setAttribute("role", "alert");
				paint();
				// The agent changed or left meanwhile: the row shows what the server has now.
				const code = (err as { status?: number }).status;
				if (code === 409 || code === 404)
					void loadAgents().then(() => {
						if (dialog?.isOpen()) render();
					});
			})
			.finally(() => {
				select.disabled = button.disabled = false;
			});
	});
	return { select, button, error };
}

/**
 * How a model/effort row speaks of its agent. The Manager's Técnico names it
 * «el Manager» (never its id, ux-manager §7) without the adapter's jargon,
 * and carry one help line of their own for both selectors — so the rows
 * drop their «Se aplica cuando… esté libre» notes there.
 */
export interface RowVoice {
	who?: string;
	plain?: boolean;
}

/**
 * The agent's model. A change is stored at once and its runner switches the
 * live ACP session while idle (a message in progress finishes on the model
 * it started with): context, history and queue stay.
 */
export function modelRow(a: AcpAgentInfo, voice: RowVoice = {}): HTMLElement {
	const options: Array<[string, string]> = ACP_MODELS.map((m) => [m.id, m.label]);
	if (a.model && !ACP_MODELS.some((m) => m.id === a.model)) options.push([a.model, a.model]);
	if (!a.model) options.push(["", "Por defecto"]);
	const { select, button, error } = savedSelect(
		"model",
		"Modelo del agente",
		options,
		a.model ?? "",
		"Cambiar modelo",
		(v) => acpSetModel(a.name, v),
		"el modelo",
	);
	const ms = modelState(a);
	const note =
		ms === "pending"
			? voice.plain
				? ""
				: `Se aplica cuando @${a.name} esté libre (el mensaje en curso termina con el modelo anterior).`
			: ms === "failed"
				? voice.plain
					? `No se pudo usar ${modelLabel(a.model)}. Probá con otro.`
					: `El adaptador rechazó ${modelLabel(a.model)}. Probá con otro modelo.`
				: ms === "applied"
					? `Aplicado${!voice.plain && a.modelApplied?.current ? ` (el adaptador usa ${a.modelApplied.current})` : ""}.`
					: "";
	const status = el("span", `acp-model-state acp-model-${ms}`, note);
	status.setAttribute("role", "status");
	// The adapter's own words, for whoever wants them, never as the text (CMP-16).
	if (ms === "failed" && a.modelApplied?.error) status.title = a.modelApplied.error;
	return settingRow("acp-chat-model", "Modelo", select, button, status, error);
}

/**
 * The agent's reasoning effort, applied like the model (by its runner, while
 * idle). The levels are only the ones its adapter reported for the model in
 * use: nothing here knows which levels exist.
 */
export function effortRow(a: AcpAgentInfo, voice: RowVoice = {}): HTMLElement {
	const stored = a.effort ?? "default";
	const levels = a.effortApplied?.levels ?? [];
	const values = levels.length > 0 ? [...levels] : ["default"];
	// A stored level the adapter does not offer stays visible, so its error reads against it.
	if (!values.includes(stored)) values.push(stored);
	const { select, button, error } = savedSelect(
		"effort",
		"Esfuerzo del agente",
		values.map((v) => [v, v === "default" ? "Por defecto" : effortLabel(v)]),
		stored,
		"Cambiar esfuerzo",
		(v) => acpSetEffort(a.name, v === "default" ? null : v),
		"el esfuerzo",
	);
	const es = effortState(a);
	const note =
		es === "pending"
			? voice.plain
				? ""
				: `Se aplica cuando @${a.name} esté libre (el mensaje en curso termina con el esfuerzo anterior).`
			: es === "failed"
				? voice.plain
					? `No se pudo usar ${effortLabel(a.effort)}. Probá con otro.`
					: `El adaptador rechazó ${effortLabel(a.effort)}: ${a.effortApplied?.error ?? ""}`
				: es === "applied"
					? "Aplicado."
					: "";
	const status = el("span", `acp-effort-state acp-effort-${es}`, note);
	status.setAttribute("role", "status");
	const parts: HTMLElement[] = [select, button, status];
	if (levels.length === 0)
		parts.push(
			el(
				"span",
				"acp-effort-note",
				a.effortApplied
					? "El modelo actual no ofrece niveles de esfuerzo."
					: `Los niveles se conocen cuando ${voice.who ?? "el agente"} atienda su próximo mensaje.`,
			),
		);
	return settingRow("acp-chat-effort", "Esfuerzo", ...parts, error);
}

/**
 * What a field's last save said («Guardando…», «Guardado»; a failure is the
 * field's error line), by control: a save's answer re-renders the rows, and
 * the word must survive it. Cleared on every opening.
 */
const fieldSaid = new Map<string, string>();

function fieldStatus(ctl: string): HTMLElement {
	const s = el("span", "acp-field-state", fieldSaid.get(ctl) ?? "");
	s.setAttribute("role", "status");
	return s;
}

function say(status: HTMLElement, ctl: string, text: string): void {
	fieldSaid.set(ctl, text);
	status.textContent = text;
}

/** «Trabajo simultáneo»: the two settings together, each saying what it changes (H23). */
function concurrencyHead(): HTMLElement {
	return el("h3", "acp-set-sub", "Trabajo simultáneo");
}

/** How many messages it takes at once. */
function messagesRow(a: AcpAgentInfo): HTMLElement {
	const max = a.maxConcurrency ?? 1;
	const status = fieldStatus("concurrency");
	const { select, button, error } = savedSelect(
		"concurrency",
		"Mensajes a la vez",
		[1, 2, 3, 4].map((n) => [String(n), `${n} a la vez`]),
		String(max),
		"Guardar",
		(v) => acpSetConcurrency(a.name, Number(v)),
		"cuántos mensajes atiende",
		status,
	);
	const parts: HTMLElement[] = [
		select,
		button,
		status,
		el(
			"span",
			"acp-effort-note",
			"Cuántos mensajes atiende al mismo tiempo. Con más de 1, los demás van a sus trabajos (cada uno con su propia copia del código) o, si activás la opción de abajo, a otros temas.",
		),
	];
	if ((a.runningIn?.length ?? 0) > max)
		parts.push(
			el("span", "acp-effort-note", "Los que ya están en curso terminan; después respeta el tope."),
		);
	return settingRow("acp-chat-concurrency", "Mensajes a la vez", ...parts, error);
}

/**
 * Whether its conversations run at once. They share the main checkout with
 * no isolation (the explanation says so). With 1 message at once it has no
 * effect: disabled, with the reason in sight, rather than accepting a «Sí»
 * that changes nothing.
 */
function parallelRow(a: AcpAgentInfo): HTMLElement {
	const on = a.parallelConversations === true;
	const status = fieldStatus("parallel");
	const { select, button, error } = savedSelect(
		"parallel",
		"Conversaciones a la vez",
		[
			["no", "No"],
			["yes", "Sí"],
		],
		on ? "yes" : "no",
		"Guardar",
		(v) => acpSetParallel(a.name, v === "yes"),
		"las conversaciones a la vez",
		status,
	);
	const single = (a.maxConcurrency ?? 1) === 1;
	select.disabled = single;
	const help = el(
		"span",
		"acp-effort-note",
		"No: atiende tus temas de a uno. Sí: puede atender varios temas a la vez sobre los mismos archivos. Usalo para investigar; el código, en trabajos aparte.",
	);
	// The reason it is disabled ends the same paragraph, not a line of its own.
	if (single) {
		const why = el("span", "acp-parallel-why", "Con 1 mensaje a la vez no tiene efecto.");
		why.id = "acp-parallel-why";
		select.setAttribute("aria-describedby", why.id);
		help.append(" ", why);
	}
	const parts: HTMLElement[] = [select, button, status, help];
	return settingRow("acp-chat-parallel", "Conversaciones a la vez", ...parts, error);
}

/**
 * Whether its sessions load the connectors of the Claude account (#1705). Off
 * by default; the note says what turning them on means, since nothing asks
 * again per call.
 */
function connectorsRow(a: AcpAgentInfo): HTMLElement {
	const status = fieldStatus("connectors");
	const { select, button, error } = savedSelect(
		"connectors",
		"Conectores de la cuenta",
		[
			["off", "Apagados"],
			["on", "Encendidos"],
		],
		a.accountConnectors ? "on" : "off",
		"Guardar",
		(v) => acpSetAccountConnectors(a.name, v === "on"),
		"los conectores",
		status,
	);
	const help = el(
		"span",
		"acp-effort-note",
		"Los conectores de tu cuenta de Claude (claude.ai). Encendidos, el agente actúa en cada servicio con los permisos que la cuenta le dio a ese conector, sin pedirte confirmación en cada uso. Se aplica desde su próximo mensaje.",
	);
	return settingRow(
		"acp-chat-connectors",
		"Conectores de la cuenta",
		select,
		button,
		status,
		help,
		error,
	);
}

/** Its project: where its conversations happen (without one it has none). */
function projectRow(a: AcpAgentInfo): HTMLElement {
	const options: Array<[string, string]> = [["", "Sin proyecto"]];
	for (const p of projects()) options.push([p.projectId, p.name]);
	if (a.projectId && !projects().some((p) => p.projectId === a.projectId))
		options.push([a.projectId, "(proyecto)"]);
	const { select, button, error } = savedSelect(
		"project",
		"Proyecto del agente",
		options,
		a.projectId ?? "",
		"Guardar",
		(v) => acpSetProject(a.name, v || null),
		"el proyecto",
	);
	const parts: HTMLElement[] = [select, button];
	if (!a.projectId)
		parts.push(
			el(
				"span",
				"acp-effort-note acp-project-note",
				"Sin proyecto no tiene conversaciones ni Archivo. Asignale un proyecto para hablarle en sus temas; sus mensajes anteriores pasan al Archivo de ese proyecto.",
			),
		);
	return settingRow("acp-chat-project", "Proyecto", ...parts, error);
}

/** One setting: its label above, then its controls and notes. */
function settingRow(cls: string, label: string, ...controls: HTMLElement[]): HTMLElement {
	const row = el("div", `acp-set-row ${cls}`);
	const ctl = el("div", "acp-set-ctl");
	ctl.append(...controls);
	row.append(el("span", "acp-set-label", label), ctl);
	return row;
}
