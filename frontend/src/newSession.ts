/**
 * newSession.ts — the create-session modal and its tabs (repo #188,
 * advanced #191, env #186, ports #190) plus the save-as-template flow
 * (#195) and the templates page (#195). Extracted from main.ts (#312).
 *
 * Same TDZ-safe pattern as the other splits: DOM re-queried locally; the
 * main.ts imports (openSession / refreshSessions / addCreatedSession /
 * showToast) are used only inside functions. The three modal
 * close functions are exported for main.ts's Escape handler.
 */

import { ACP_MODELS, effortLabel } from "./acpModel.js";
import { acpReadTicket, setAcpAgents } from "./acpRegistry.js";
import {
	type AcpAgentInfo,
	acpListAgents,
	acpManager,
	acpRuntimes,
	acpSetManagerProfile,
	createProject,
	createSession,
	createTemplate,
	deleteTemplate,
	type EnvVarEntryInput,
	fetchBootstrapLog,
	fetchMyQuotas,
	fetchProjects,
	getResourceCaps,
	getTemplate,
	idleSecondsToFormUnit,
	listTemplates,
	memBytesToFormUnit,
	openBootstrapWs,
	type SessionConfigPayload,
	type SessionInfo,
	stripConfigForTemplate,
	type Template,
	type TemplateSummary,
	updateTemplate,
} from "./api.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { parseDotEnv } from "./envParser.js";
import { NEW_MANAGER_NAME_HELP, nameError, nameProblem } from "./managerWords.js";
import { setManageTemplates, showMessagePanel } from "./messageTemplates.js";
import {
	managerProfileSupported,
	managerRef,
	setManagerIdentity,
	setManagerProfileSupported,
} from "./personalSpace.js";
import { MANAGER_PENDING, navigateProject } from "./router.js";
import { addCreatedSession, openSession, refreshSessions } from "./sessionCore.js";

// ── DOM (re-queried locally) — added below after tsc enumerates them ──────
const newSessionBtn = document.getElementById("new-session-btn") as HTMLButtonElement;
const newSessionModal = document.getElementById("new-session-modal")!;
const newSessionForm = document.getElementById("new-session-form") as HTMLFormElement;
const newSessionInput = document.getElementById("new-session-input") as HTMLInputElement;
const newSessionInputLabel = document.getElementById("new-session-input-label")!;
const newSessionSubmitBtn = document.getElementById("new-session-submit") as HTMLButtonElement;
const newSessionModalTitle = document.getElementById("new-session-modal-title")!;
const editTemplateDescriptionField = document.getElementById("edit-template-description-field")!;
const editTemplateDescriptionInput = document.getElementById(
	"edit-template-description-input",
) as HTMLInputElement;

// ── New session ─────────────────────────────────────────────────────────────
//
// The new-session UI is a tabbed modal: Basics / Repo / Env / Ports / Advanced.
// Foundation lands in #185; only the Basics tab (session name) is functional
// today. The other tabs render placeholder copy linking to the child issue
// that wires each one up so users can see what's coming. PR 185b adds the
// bootstrap-output live-tail panel inside the modal once the runner exists.

// All previously-placeholder tabs (env / hooks / ports) are now wired
// up to real form UI, but the registry stays so a future #197 / #199
// child issue can drop in a placeholder without re-adding the
// rendering scaffold below.
const SESSION_TAB_PLACEHOLDERS: Record<string, { title: string; body: string; issueUrl: string }> =
	{};

function renderSessionTabPlaceholders() {
	for (const [key, info] of Object.entries(SESSION_TAB_PLACEHOLDERS)) {
		const panel = document.getElementById(`session-tab-${key}`);
		if (!panel || panel.childElementCount > 0) continue;
		const wrap = document.createElement("p");
		wrap.className = "session-placeholder";
		// textContent path for the title + body so any future copy
		// change with user-supplied parts can't smuggle markup. The
		// trailing link is built with createElement and assembled below.
		const strong = document.createElement("strong");
		strong.textContent = info.title;
		wrap.appendChild(strong);
		wrap.appendChild(document.createElement("br"));
		wrap.appendChild(document.createTextNode(info.body));
		wrap.appendChild(document.createElement("br"));
		const a = document.createElement("a");
		a.href = info.issueUrl;
		a.target = "_blank";
		a.rel = "noopener";
		a.textContent = "Seguir el avance de esta pestaña →";
		wrap.appendChild(a);
		panel.appendChild(wrap);
	}
}

function setActiveSessionTab(key: string) {
	const tabs = newSessionModal.querySelectorAll<HTMLButtonElement>(".session-tab");
	const panels = newSessionModal.querySelectorAll<HTMLDivElement>(".session-tab-panel");
	for (const tab of tabs) {
		const active = tab.dataset.sessionTab === key;
		tab.classList.toggle("is-active", active);
		tab.setAttribute("aria-selected", active ? "true" : "false");
	}
	for (const panel of panels) {
		const active = panel.id === `session-tab-${key}`;
		panel.classList.toggle("is-active", active);
		// `hidden` is the source of truth for accessibility-tree
		// visibility; the .is-active class only handles the CSS
		// transitions. Keep them in sync so a screen reader doesn't
		// announce four placeholder panels every time the modal opens.
		panel.toggleAttribute("hidden", !active);
	}
}

// Edit-template state (#231). When non-null the create-session modal
// is in "edit template" mode: submit calls `PUT /api/templates/:id`
// instead of `POST /api/sessions`, the session-name input is reused
// as the template name, and a description field appears below it.
// `setNewSessionModalMode` flips all the user-visible chrome so a
// stale label or button text from a previous open can't leak into
// the wrong mode.
let editingTemplateId: string | null = null;

function setNewSessionModalMode(template: Template | null): void {
	editingTemplateId = template ? template.id : null;
	if (template) {
		newSessionModalTitle.textContent = "Editar plantilla";
		newSessionInputLabel.textContent = "Nombre de la plantilla";
		newSessionSubmitBtn.textContent = "Guardar cambios";
		// Hide the save-as-template-from-edit path entirely. Nesting
		// "save as template" inside an edit form is a UX trap (does it
		// fork the template? overwrite? open a second modal?) the
		// issue body explicitly says to skip.
		saveTemplateBtn.hidden = true;
		editTemplateDescriptionField.hidden = false;
		editTemplateDescriptionInput.value = template.description ?? "";
	} else {
		newSessionModalTitle.textContent = "Sesión nueva";
		newSessionInputLabel.textContent = "Nombre de la sesión";
		newSessionSubmitBtn.textContent = "Crear sesión";
		saveTemplateBtn.hidden = false;
		editTemplateDescriptionField.hidden = true;
		editTemplateDescriptionInput.value = "";
	}
}

// ACP agent fields (created here, so the markup is unchanged otherwise).
// Agent name, the project it joins (existing or new) and, when more than one
// adapter runtime is installed, which one.
let acpAgentInput: HTMLInputElement | null = null;
let acpProjectSelect: HTMLSelectElement | null = null;
let acpNewProjectInput: HTMLInputElement | null = null;
let acpRuntimeSelect: HTMLSelectElement | null = null;
let acpRuntimeLabel: HTMLLabelElement | null = null;
let acpModelSelect: HTMLSelectElement | null = null;
let acpModelLabel: HTMLLabelElement | null = null;
let acpEffortSelect: HTMLSelectElement | null = null;
let acpEffortLabel: HTMLLabelElement | null = null;
/** The agents last read (for the effort levels their adapters reported). */
let acpKnownAgents: AcpAgentInfo[] = [];
let acpPreselectProject: string | null = null;
const NEW_PROJECT = "__new__";

function acpField(caption: string, control: HTMLElement): HTMLLabelElement {
	const label = document.createElement("label");
	label.className = "session-field";
	const cap = document.createElement("span");
	cap.className = "session-field-label";
	cap.textContent = caption;
	label.append(cap, control);
	return label;
}

function ensureAcpAgentField(): void {
	if (acpAgentInput) return;
	acpAgentInput = document.createElement("input");
	acpAgentInput.id = "new-session-acp-agent";
	acpAgentInput.type = "text";
	acpAgentInput.placeholder = "nombre, p. ej. developer";
	acpAgentInput.pattern = "[a-z][a-z0-9-]{1,31}";
	acpAgentInput.autocomplete = "off";
	acpAgentInput.title = "Minúsculas, números y guiones. Se lo nombra con @nombre.";
	const agentLabel = acpField("Agente (opcional)", acpAgentInput);
	acpAgentLabel = agentLabel;
	acpAgentError = fieldError("new-session-acp-agent-error");
	agentLabel.append(acpAgentError);
	acpProjectSelect = document.createElement("select");
	acpProjectSelect.id = "new-session-acp-project";
	acpNewProjectInput = document.createElement("input");
	acpNewProjectInput.id = "new-session-acp-new-project";
	acpNewProjectInput.type = "text";
	acpNewProjectInput.placeholder = "Nombre del proyecto nuevo";
	acpNewProjectInput.maxLength = 80;
	acpNewProjectInput.hidden = true;
	const projectLabel = acpField("Proyecto del agente", acpProjectSelect);
	projectLabel.append(acpNewProjectInput);
	acpRuntimeSelect = document.createElement("select");
	acpRuntimeSelect.id = "new-session-acp-runtime";
	acpRuntimeLabel = acpField("Runtime ACP", acpRuntimeSelect);
	acpRuntimeLabel.hidden = true;
	acpModelSelect = document.createElement("select");
	acpModelSelect.id = "new-session-acp-model";
	for (const m of ACP_MODELS) acpModelSelect.append(new Option(m.label, m.id));
	acpModelSelect.value = ACP_MODELS[0]!.id;
	acpModelLabel = acpField("Modelo", acpModelSelect);
	acpModelLabel.hidden = true;
	acpEffortSelect = document.createElement("select");
	acpEffortSelect.id = "new-session-acp-effort";
	acpEffortLabel = acpField("Esfuerzo", acpEffortSelect);
	acpEffortLabel.hidden = true;
	fillAcpEffort();
	acpModelSelect.addEventListener("change", fillAcpEffort);
	managerCheck = document.createElement("input");
	managerCheck.type = "checkbox";
	managerCheck.id = "new-session-manager";
	managerCheck.setAttribute("aria-describedby", "new-session-manager-hint");
	const managerText = document.createElement("span");
	managerText.textContent = "Crear mi Manager";
	const managerCheckLabel = document.createElement("label");
	managerCheckLabel.className = "modal-field modal-field-checkbox manager-create-check";
	managerCheckLabel.append(managerCheck, managerText);
	const managerHint = document.createElement("p");
	managerHint.className = "modal-hint";
	managerHint.id = "new-session-manager-hint";
	managerHint.textContent =
		"Tu asistente personal: lee los proyectos que le autorices y no escribe en ellos. Hay uno por cuenta.";
	managerField = document.createElement("div");
	managerField.id = "new-session-manager-field";
	managerField.append(managerCheckLabel, managerHint);
	managerField.hidden = true;
	managerExists = document.createElement("p");
	managerExists.className = "modal-field-error";
	managerExists.id = "new-session-manager-exists";
	managerExists.setAttribute("role", "alert");
	const open = document.createElement("a");
	open.href = "#/manager";
	open.textContent = "Abrir ›";
	open.addEventListener("click", (e) => {
		// Closing the dialog goes Back over its own history entry: the address is written after.
		e.preventDefault();
		closeNewSessionModal();
		navigateProject({ projectId: managerRef()?.spaceId ?? MANAGER_PENDING });
	});
	managerExists.append("Ya tenés un Manager. ", open);
	managerExists.hidden = true;
	managerCheck.addEventListener("change", () => applyManager(managerCheck!.checked));
	const sync = () => {
		// The Manager's project is its personal space, created with it; its runtime the default.
		const manager = managerOn();
		const on = manager || acpAgentInput?.value.trim() !== "";
		projectLabel.hidden = !on || manager;
		if (acpModelLabel) acpModelLabel.hidden = !on;
		if (acpEffortLabel) acpEffortLabel.hidden = !on;
		if (acpRuntimeLabel)
			acpRuntimeLabel.hidden = !on || manager || (acpRuntimeSelect?.options.length ?? 0) < 2;
		if (acpNewProjectInput)
			acpNewProjectInput.hidden = !on || manager || acpProjectSelect?.value !== NEW_PROJECT;
	};
	acpAgentInput.addEventListener("input", () => {
		sync();
		clearFieldError(acpAgentInput!, acpAgentError!);
		// Agent mode: the session takes the agent's name until the person
		// writes one of their own.
		if (agentMode && sessionNameFollows) {
			newSessionInput.value = acpAgentInput!.value.trim();
			clearFieldError(newSessionInput, sessionNameError);
		}
	});
	acpProjectSelect.addEventListener("change", sync);
	acpSyncFields = sync;
	newSessionInput
		.closest("label")
		?.after(
			managerField,
			managerExists,
			agentLabel,
			projectLabel,
			acpModelLabel,
			acpEffortLabel,
			acpRuntimeLabel,
		);
}

// ── The Manager's create (Etapa 8B, spec-8b §5, ajustes §9.2) ───────────────
// The ordinary dialog offers «Crear mi Manager» only while `GET /api/acp/manager`
// answers 404 `no-manager`: a backend before 8B has no such route (another
// 404), so the option never shows against it. Checked, the agent's name,
// project and runtime go (the backend's Manager is `manager`, its space
// personal); model and effort stay. The other tabs and templates go too:
// the Manager's session takes no repo, env or ports.
let managerField: HTMLDivElement | null = null;
let managerCheck: HTMLInputElement | null = null;
/** «Ya tenés un Manager. Abrir ›»: the create answered with the one already there. */
let managerExists: HTMLElement | null = null;
/** Each open's number: an answer from an earlier open shows nothing. */
let managerAsk = 0;
/**
 * The agent's name the backend gets for the Manager: never asked (8B.1-a,
 * no «Nombre interno»). A common agent already called that (409
 * `agent-name-taken`, answered before anything is created) moves it to
 * `manager-2`, `manager-3`… — the interface knows it by its profile and
 * shows the name the person wrote, so the id is seen only in Ajustes.
 */
const MANAGER_AGENT_NAME = "manager";
const MANAGER_AGENT_TRIES = 9;
/** «Nombre de la sesión» becomes «Nombre», with its help, while the Manager is checked. */
let sessionNameCap: HTMLElement | null = null;
let managerNameHint: HTMLElement | null = null;

function managerOn(): boolean {
	return managerCheck?.checked === true && managerField?.hidden === false;
}

function applyManager(on: boolean): void {
	if (!managerCheck || !acpAgentInput || !acpAgentLabel || !acpAgentError) return;
	managerCheck.checked = on;
	const tabs = newSessionModal.querySelector<HTMLElement>(".session-tabs");
	if (tabs) tabs.hidden = on;
	const hint = document.getElementById("new-session-tabs-hint");
	if (hint) hint.hidden = on;
	if (on) setActiveSessionTab("basics");
	saveTemplateBtn.hidden = on;
	acpAgentLabel.hidden = on;
	clearFieldError(acpAgentInput, acpAgentError);
	acpAgentInput.value = "";
	// Its name (ux-8b1a-detalle §1.5): «Manager», selected, until the person
	// writes one of their own; it names its session and its profile.
	sessionNameCap ??= document.getElementById("new-session-input-label");
	if (sessionNameCap) sessionNameCap.textContent = on ? "Nombre" : "Nombre de la sesión";
	if (!managerNameHint) {
		managerNameHint = document.createElement("span");
		managerNameHint.className = "modal-hint";
		managerNameHint.id = "new-session-manager-name-hint";
		managerNameHint.textContent = NEW_MANAGER_NAME_HELP;
		newSessionInput.after(managerNameHint);
	}
	managerNameHint.hidden = !on;
	if (on) newSessionInput.dataset.describedBy = managerNameHint.id;
	else delete newSessionInput.dataset.describedBy;
	const name = newSessionInput.value.trim();
	if (on && name === "") newSessionInput.value = "Manager";
	else if (!on && name === "Manager") newSessionInput.value = "";
	if (on && newSessionInput.value === "Manager" && document.activeElement === newSessionInput)
		newSessionInput.select();
	clearFieldError(newSessionInput, sessionNameError, true);
	acpSyncFields();
}

/** Shows the option when the person has no Manager (and this open still wants it). */
function offerManager(): void {
	const ask = ++managerAsk;
	if (managerExists) managerExists.hidden = true;
	if (managerField) managerField.hidden = true;
	applyManager(false);
	if (!managerField || agentMode) return;
	// After applyAgentMode, which puts the agent's field right after the session's name.
	acpAgentLabel?.before(managerField, managerExists!);
	acpManager().then(
		() => {},
		(err: { status?: number; code?: string }) => {
			if (ask !== managerAsk || agentMode || editingTemplateId !== null) return;
			if (err.status === 404 && err.code === "no-manager" && managerField)
				managerField.hidden = false;
		},
	);
}

/**
 * The effort choices for the selected model: Default plus the levels an
 * existing agent's adapter reported for that same model. The product knows
 * no levels of its own, and nothing is started to ask: with no such agent
 * only Default is offered (the level can be changed later from the agent's
 * settings, once its adapter reported them).
 */
function fillAcpEffort(): void {
	const select = acpEffortSelect;
	if (!select) return;
	const keep = select.value;
	const model = acpModelSelect?.value ?? "";
	const levels =
		acpKnownAgents.find((a) => a.effortApplied && a.effortApplied.model === model)?.effortApplied
			?.levels ?? [];
	select.replaceChildren(new Option(effortLabel("default"), "default"));
	for (const v of levels) if (v !== "default") select.append(new Option(effortLabel(v), v));
	select.value = [...select.options].some((o) => o.value === keep) ? keep : "default";
}
let acpSyncFields: () => void = () => {};
let acpAgentLabel: HTMLLabelElement | null = null;
let acpAgentError: HTMLElement | null = null;

// ── Agent mode ("+ Sesión nueva con agente", from a project's Equipo) ───────
// The same dialog, about the agent: titled "Agente nuevo", the agent's name
// first and required, the session named after the agent unless the person
// writes another name. Every other open (the sidebar's "+ New session",
// templates) is the ordinary dialog, where the agent stays optional.
let agentMode = false;
let sessionNameFollows = false;
/** Agent mode's opener ("+ Sesión nueva con agente"), for the focus on close. */
let agentOpener: HTMLElement | null = null;
/** Server-side rule for an agent's name (acp/agents.ts): the input's `pattern`, checked here. */
const AGENT_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/;

function applyAgentMode(on: boolean): void {
	agentMode = on;
	sessionNameFollows = on;
	if (!acpAgentInput || !acpAgentLabel) return;
	acpAgentInput.required = on;
	const cap = acpAgentLabel.querySelector(".session-field-label");
	if (cap) cap.textContent = on ? "Nombre del agente" : "Agente (opcional)";
	// An agent's session never has an idle TTL (#1477): the create refuses one.
	resourcesIdleField.hidden = on;
	const sessionLabel = newSessionInput.closest("label");
	// The agent's field comes first in agent mode, after the session name otherwise.
	if (on) sessionLabel?.before(acpAgentLabel);
	else sessionLabel?.after(acpAgentLabel);
	if (on) {
		newSessionModalTitle.textContent = "Agente nuevo";
		newSessionSubmitBtn.textContent = "Crear agente";
		newSessionInputLabel.textContent = "Nombre de la sesión";
	} else agentOpener = null;
}

/** "Agente nuevo en <proyecto>" once the preselected project's name is known. */
function titleAgentProject(): void {
	if (!agentMode || !acpProjectSelect) return;
	const opt = acpProjectSelect.selectedOptions[0];
	newSessionModalTitle.textContent =
		opt?.value && opt.value !== NEW_PROJECT ? `Agente nuevo en ${opt.text}` : "Agente nuevo";
}

// ── Field errors (the form's `.modal-field-error` pattern, see Advanced) ────
function fieldError(id: string): HTMLElement {
	const e = document.createElement("span");
	e.className = "modal-field-error";
	e.id = id;
	e.setAttribute("aria-live", "polite");
	return e;
}

// A field's own help (`data-described-by`) stays described next to its error.
function setFieldError(input: HTMLInputElement, error: HTMLElement, text: string): void {
	error.textContent = text;
	input.setAttribute("aria-invalid", "true");
	input.setAttribute(
		"aria-describedby",
		[error.id, input.dataset.describedBy].filter(Boolean).join(" "),
	);
}

/** `always`: its help is put back even with no error to clear (the help itself changed). */
function clearFieldError(input: HTMLInputElement, error: HTMLElement, always = false): void {
	if (!always && !input.hasAttribute("aria-invalid")) return;
	error.textContent = "";
	input.removeAttribute("aria-invalid");
	if (input.dataset.describedBy) input.setAttribute("aria-describedby", input.dataset.describedBy);
	else input.removeAttribute("aria-describedby");
}

const sessionNameError = fieldError("new-session-input-error");
newSessionInput.closest("label")?.append(sessionNameError);
newSessionInput.addEventListener("input", () => {
	// Written by the person: it no longer follows the agent's name.
	sessionNameFollows = false;
	clearFieldError(newSessionInput, sessionNameError);
});

/**
 * The Basics fields that must be right before anything is sent: a session
 * name, and an agent name the server will accept (required in agent mode).
 * Each problem is said next to its field; the focus goes to the first one.
 */
function validateBasics(): boolean {
	const bad: HTMLInputElement[] = [];
	const agent = acpAgentInput && editingTemplateId === null ? acpAgentInput.value.trim() : "";
	if (acpAgentInput && acpAgentError && editingTemplateId === null) {
		if (agentMode && agent === "") {
			setFieldError(acpAgentInput, acpAgentError, "Escribí el nombre del agente.");
			bad.push(acpAgentInput);
		} else if (agent !== "" && !AGENT_NAME_RE.test(agent)) {
			setFieldError(
				acpAgentInput,
				acpAgentError,
				"Minúsculas, números y guiones, empezando por una letra (2 a 32 caracteres).",
			);
			bad.push(acpAgentInput);
		} else clearFieldError(acpAgentInput, acpAgentError);
	}
	// The Manager's name is its profile's too: its rules (ux-8b1a-detalle §1.4).
	const managerProblem = managerOn()
		? nameProblem(
				newSessionInput.value,
				acpKnownAgents.filter((a) => a.profile !== "manager").map((a) => a.name),
			)
		: null;
	if (managerProblem) {
		setFieldError(newSessionInput, sessionNameError, managerProblem);
		bad.push(newSessionInput);
	} else if (newSessionInput.value.trim() === "") {
		setFieldError(
			newSessionInput,
			sessionNameError,
			editingTemplateId !== null
				? "Escribí un nombre para la plantilla."
				: "Escribí un nombre para la sesión.",
		);
		bad.push(newSessionInput);
	} else clearFieldError(newSessionInput, sessionNameError);
	if (bad.length === 0) return true;
	setActiveSessionTab("basics");
	// In the order the fields are on screen (the agent's first in agent mode).
	bad.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
	bad[0]!.focus();
	return false;
}

async function loadAcpChoices(): Promise<void> {
	const select = acpProjectSelect;
	if (!select) return;
	const keep = acpPreselectProject ?? select.value;
	select.replaceChildren(new Option("Sin proyecto", ""));
	const r = await fetchProjects().catch(() => null);
	if (r?.ok) for (const p of r.body.projects) select.append(new Option(p.name, p.projectId));
	select.append(new Option("+ Proyecto nuevo…", NEW_PROJECT));
	select.value = [...select.options].some((o) => o.value === keep) ? keep : "";
	const ticket = acpReadTicket();
	acpKnownAgents = await acpListAgents().then(
		(list) => {
			setAcpAgents(list, ticket);
			return list;
		},
		() => acpKnownAgents,
	);
	fillAcpEffort();
	const rt = acpRuntimeSelect;
	if (rt && rt.options.length === 0) {
		const r = await acpRuntimes().catch(() => null);
		for (const name of r?.available ?? [])
			rt.append(
				new Option(
					name === r?.default
						? `${name} (por defecto)`
						: name === "st-test-agent"
							? `${name} (prueba: sin IA, responde fijo)`
							: name,
					name,
				),
			);
		if (r) rt.value = r.default;
	}
	acpSyncFields();
}

/** The ACP part of the create request; creates the new project first when asked. */
async function acpAgentForCreate(): Promise<
	| {
			name: string;
			projectId?: string;
			runtime?: string;
			model?: string;
			effort?: string;
			profile?: "manager";
	  }
	| undefined
> {
	if (managerOn()) {
		const model = acpModelSelect?.value || undefined;
		const effort = acpEffortSelect?.value;
		return {
			name: MANAGER_AGENT_NAME,
			profile: "manager",
			...(model ? { model } : {}),
			...(effort && effort !== "default" ? { effort } : {}),
		};
	}
	const name = acpAgentInput?.value.trim() ?? "";
	if (!name) return undefined;
	let projectId = acpProjectSelect?.value || undefined;
	if (projectId === NEW_PROJECT) {
		const pname = acpNewProjectInput?.value.trim() ?? "";
		if (!pname) throw new Error("Poné un nombre para el proyecto nuevo");
		const r = await createProject(pname, crypto.randomUUID());
		if (!r.ok) throw new Error(`No se pudo crear el proyecto (${r.code})`);
		projectId = r.body.projectId;
		window.dispatchEvent(new CustomEvent("st:projects-changed"));
	}
	const runtime = acpRuntimeSelect && !acpRuntimeLabel?.hidden ? acpRuntimeSelect.value : undefined;
	const model = acpModelSelect?.value || undefined;
	const effort = acpEffortSelect?.value;
	return {
		name,
		...(projectId ? { projectId } : {}),
		...(runtime ? { runtime } : {}),
		...(model ? { model } : {}),
		...(effort && effort !== "default" ? { effort } : {}),
	};
}

/** Opens the new-session dialog for an ACP agent, optionally already in a project (from its rail). */
window.addEventListener("st:new-acp-session", (e) => {
	const detail = (e as CustomEvent<{ projectId?: string; opener?: HTMLElement }>).detail;
	acpPreselectProject = detail?.projectId ?? null;
	// The focus goes back to the button that asked (not to the sidebar's
	// "+ New session", inside a closed drawer on a phone).
	agentOpener = detail?.opener ?? null;
	openNewSessionModal(agentOpener ?? newSessionBtn, { agent: true });
});

function openNewSessionModal(opener: HTMLElement, opts: { agent?: boolean } = {}) {
	ensureAcpAgentField();
	clearFieldError(newSessionInput, sessionNameError);
	if (acpAgentInput && acpAgentError) clearFieldError(acpAgentInput, acpAgentError);
	if (acpAgentInput) acpAgentInput.value = "";
	if (acpNewProjectInput) acpNewProjectInput.value = "";
	// Every new agent starts on the default (Sonnet) unless chosen otherwise.
	if (acpModelSelect) acpModelSelect.value = ACP_MODELS[0]!.id;
	if (acpEffortSelect) acpEffortSelect.value = "default";
	fillAcpEffort();
	if (acpAgentInput)
		void loadAcpChoices().finally(() => {
			acpPreselectProject = null;
			titleAgentProject();
		});
	renderSessionTabPlaceholders();
	setActiveSessionTab("basics");
	newSessionInput.value = "";
	newSessionSubmitBtn.disabled = false;
	clearBootstrapError();
	// Default every open to create-mode. Edit-mode is opted into by
	// `editTemplate(id)` after the modal is open and the form has been
	// populated via `applyTemplateToForm`.
	setNewSessionModalMode(null);
	// After the ordinary mode's texts: agent mode only for this open (a
	// later open from the sidebar is the ordinary dialog again).
	applyAgentMode(opts.agent === true && acpAgentInput !== null);
	offerManager();
	// `resetEnvTab` no longer fires here — `closeNewSessionModal`
	// already wiped state on the previous close, and the initial
	// declaration of `envRows = []` covers the very first open.
	// #200: re-apply caps in case checkAuthStatus refreshed them since
	// initAuth ran (idempotent — same numbers if nothing changed).
	applyResourceCapsToForm();
	// #202: headroom hint is fetched async so modal-open never blocks on
	// it; the hint fills in when the response lands.
	void refreshQuotaHeadroom();
	newSessionDialog.open(opener);
	// Defer focus to the next paint too: some browsers ignore .focus() on
	// an element that just transitioned from display:none in the same frame.
	const first = agentMode && acpAgentInput ? acpAgentInput : newSessionInput;
	requestAnimationFrame(() => first.focus());
}

/**
 * PR 185b2b live-tail state. While a bootstrap WS is open we hold onto
 * the close thunk + the rendered `<pre>` so:
 *   - cancelling the modal (Esc, X, backdrop) closes the WS and the
 *     hook keeps running server-side; the user can re-open the
 *     session later from the sidebar to attach to its terminal.
 *   - submitting again while a previous WS is still draining
 *     (shouldn't happen, modal disables the button, but defensive)
 *     tears the old one down first.
 */
let activeBootstrap: { close: () => void } | null = null;

function startBootstrapLiveTail(session: SessionInfo, createdToast: string) {
	clearBootstrapError();
	const panel = document.createElement("div");
	panel.className = "bootstrap-tail";
	panel.id = "bootstrap-error-panel"; // reused id so clearBootstrapError() removes either kind
	const heading = document.createElement("strong");
	heading.textContent = "Bootstrap de la sesión en curso…";
	panel.appendChild(heading);
	const hint = document.createElement("p");
	hint.className = "bootstrap-error-hint";
	hint.textContent =
		"Salida en vivo del bootstrap de la sesión (clon, dotfiles, configuración del agente, postCreate). El diálogo se cierra cuando termina bien.";
	panel.appendChild(hint);
	const pre = document.createElement("pre");
	pre.className = "bootstrap-error-output";
	pre.textContent = "";
	panel.appendChild(pre);
	document.getElementById("session-tab-basics")?.appendChild(panel);

	activeBootstrap = openBootstrapWs(session.sessionId, {
		onOutput: (chunk) => {
			// Append a text node rather than `pre.textContent += chunk`
			// (#308): the `+=` form re-reads and re-serialises the entire
			// accumulated log on every frame, so a verbose hook (npm install
			// can emit hundreds of KB over the 10-min bootstrap cap) makes
			// the modal quadratic and janky. Appending a node is O(chunk).
			pre.appendChild(document.createTextNode(chunk));
			// Auto-scroll to the bottom so the latest line is visible
			// — `npm install`-style hooks emit hundreds of lines and
			// the user expects the tail, not the head.
			pre.scrollTop = pre.scrollHeight;
		},
		onDone: (success, exitCode, error, stage) => {
			activeBootstrap = null;
			if (success) {
				closeNewSessionModal();
				void openSession(session.sessionId);
				showToast(createdToast);
				return;
			}
			// Hard fail: server already flipped row to `failed` and
			// killed the container. Switch panel into the error
			// styling, refresh sidebar so the failed row appears,
			// re-enable the submit button so the user can fix the
			// hook + try again.
			//
			// `stage` (#252) names the pipeline step that failed
			// (gitIdentity / clone / dotfiles / agentSeed /
			// postCreate). Without it, this UI used to hardcode
			// "postCreate hook failed" — confusing for a user whose
			// failure was actually in clone or dotfiles AND who
			// hadn't configured a postCreate at all.
			panel.classList.add("bootstrap-error");
			// Fall back to "bootstrap" (the generic), NOT "postCreate" —
			// the no-stage case (config-fetch failure before any stage
			// runs) would otherwise recreate the exact misleading
			// "postCreate hook failed" label this PR is fixing.
			const stageLabel = stage ?? "bootstrap";
			heading.textContent = error
				? `Falló la etapa «${stageLabel}» del bootstrap (${error})`
				: `Falló la etapa «${stageLabel}» del bootstrap (código de salida ${exitCode ?? "?"})`;
			hint.textContent =
				stage === "postCreate"
					? "El comando postCreate terminó con un código distinto de cero, así que el contenedor se eliminó y la sesión quedó marcada como fallida. La salida capturada está arriba: corregí el comando y creá una sesión nueva."
					: `Falló la etapa «${stageLabel}» del bootstrap, así que el contenedor se eliminó y la sesión quedó marcada como fallida. La salida capturada está arriba: corregí la configuración de ${stageLabel} y creá una sesión nueva.`;
			void refreshSessions();
			newSessionSubmitBtn.disabled = false;
		},
	});
}

function teardownBootstrapTail() {
	if (activeBootstrap) {
		activeBootstrap.close();
		activeBootstrap = null;
	}
	// Clear any rendered tail / error panel too. Without this, a
	// cancelled-mid-bootstrap close left the error-styled panel in
	// the DOM; the next time the modal opened it briefly flashed a
	// "postCreate hook failed" message that didn't apply to the new
	// session (PR #208 round 3).
	clearBootstrapError();
}

function clearBootstrapError() {
	document.getElementById("bootstrap-error-panel")?.remove();
}

/**
 * #274 — Open a modal showing the persisted bootstrap output for a
 * failed (or successful) session. Built programmatically rather than
 * declared in index.html because it's a leaf utility used only when
 * the user clicks a failed row; pulling the markup into HTML would
 * add weight everyone else pays for. Reuses the global `.modal` /
 * `.modal-backdrop` / `.modal-card` styles so the visual matches
 * other modals.
 */
// #274 — single-modal invariant. A rapid double-click on a failed
// row would otherwise register two `escHandler` closures on document
// (the second open removes the stale DOM element but the prior
// listener is still attached). Calling the prior `close()` first
// unregisters its handler cleanly. Module-level so an in-flight
// log fetch from the first open can still resolve into the closed
// modal harmlessly — `pre.textContent =` on an orphaned node is a
// no-op.
let activeBootstrapLogClose: (() => void) | null = null;

async function openBootstrapLogModal(session: SessionInfo): Promise<void> {
	// Close any previous viewer cleanly (removes its escHandler) before
	// stacking a new one. Falls through to a defensive DOM-remove for
	// the case where activeBootstrapLogClose is null but a stale
	// element somehow survived (shouldn't happen post-fix, but cheap).
	activeBootstrapLogClose?.();
	document.getElementById("bootstrap-log-modal")?.remove();

	const modal = document.createElement("div");
	modal.id = "bootstrap-log-modal";
	modal.className = "modal";
	modal.setAttribute("aria-hidden", "true");

	const backdrop = document.createElement("div");
	backdrop.className = "modal-backdrop";
	backdrop.setAttribute("data-close-modal", "");
	modal.appendChild(backdrop);

	const card = document.createElement("div");
	card.className = "modal-card bootstrap-log-card";
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");

	const header = document.createElement("div");
	header.className = "modal-header";
	const h2 = document.createElement("h2");
	h2.textContent = `Registro del bootstrap — ${session.name}`;
	header.appendChild(h2);
	const closeBtn = document.createElement("button");
	closeBtn.className = "modal-close";
	closeBtn.type = "button";
	closeBtn.setAttribute("aria-label", "Cerrar");
	closeBtn.setAttribute("data-close-modal", "");
	closeBtn.textContent = "×";
	header.appendChild(closeBtn);
	card.appendChild(header);

	const hint = document.createElement("p");
	hint.className = "modal-hint";
	hint.textContent =
		session.status === "failed"
			? "Salida capturada del bootstrap que falló (gitIdentity / clone / dotfiles / agentSeed / writeEnvFile / postCreate). Corregí la causa y creá una sesión nueva."
			: "Salida capturada del último bootstrap.";
	card.appendChild(hint);

	const pre = document.createElement("pre");
	pre.className = "bootstrap-error-output";
	pre.textContent = "Cargando…";
	card.appendChild(pre);

	modal.appendChild(card);
	document.body.appendChild(modal);

	// Escape / backdrop / × and focus handling come from the shared
	// dialog; onClose removes the node and clears the module-level
	// reference only if it still points at this close — a second open
	// before this one closed would have already swapped it.
	const dialog = createDialog(modal, {
		onClose: () => {
			modal.remove();
			if (activeBootstrapLogClose === close) activeBootstrapLogClose = null;
		},
	});
	const close = () => dialog.close();
	activeBootstrapLogClose = close;
	dialog.open(document.activeElement);

	try {
		const log = await fetchBootstrapLog(session.sessionId);
		if (log === null || log === "") {
			pre.textContent =
				"(sin salida capturada: la sesión puede ser anterior al registro del bootstrap, o nunca corrió un bootstrap)";
		} else {
			pre.textContent = log;
			// Auto-scroll to the bottom so the user sees the tail —
			// failure messages are at the END of the log, not the
			// start.
			pre.scrollTop = pre.scrollHeight;
		}
	} catch (err) {
		pre.textContent = `No se pudo cargar el registro: ${(err as Error).message}`;
	}
}

// Teardown runs on EVERY close path (×, backdrop, Escape, programmatic)
// via the dialog's onClose — a partially typed PAT must never survive to
// the next open whichever way the modal was dismissed.
const newSessionDialog = createDialog(newSessionModal, {
	initialFocus: () => newSessionInput,
	onClose: () => {
		resetNewSessionModal();
		// Agent mode: the dialog returned the focus to its opener when it
		// could; if that button is gone (its panel closed meanwhile), the
		// project page's title takes it rather than nothing.
		const o = agentOpener;
		agentOpener = null;
		if (o && !o.isConnected) document.getElementById("pv-title")?.focus();
	},
});

function closeNewSessionModal() {
	newSessionDialog.close();
}

function resetNewSessionModal() {
	// PR 185b2b: closing the modal mid-bootstrap MUST cancel the WS
	// subscription. The hook itself keeps running server-side (the
	// async runner is fire-and-forget); we just stop tailing it. The
	// user can re-attach to the session from the sidebar once it
	// reaches `running` (or see the failure in the row's status if it
	// flipped to `failed`).
	teardownBootstrapTail();
	// Reset Env-tab state on close (#211 round 2) so the in-memory
	// `envRows` doesn't drift from the now-hidden DOM between close
	// and re-open. The redundant reset on `openNewSessionModal` is
	// gone — closing always leaves the array empty.
	resetEnvTab();
	// Reset Repo-tab state on close (#188 PR 188e). Critical for the
	// credential fields (PAT, SSH key) — leaving them mounted would
	// risk leaking a stale credential into the next session create.
	resetRepoTab();
	// Reset Advanced-tab state on close (#191 PR 191c). Same
	// rationale plus the agent-seed bodies can be substantial.
	resetAdvancedTab();
	// Reset Ports-tab state on close (#190 PR 190d). Drops any
	// configured ports + the allowPrivilegedPorts toggle so a stale
	// 80/443 row from an earlier modal session doesn't carry over.
	resetPortsTab();
	// Reset edit-template mode (#231). Mirrors the resetXTab pattern
	// above — every modal-close path must leave the module in a clean
	// default state, otherwise a future caller that shows the modal
	// without going through `openNewSessionModal` would silently
	// enter edit mode with a stale `editingTemplateId`.
	setNewSessionModalMode(null);
}

newSessionBtn.addEventListener("click", () => openNewSessionModal(newSessionBtn));

newSessionModal.addEventListener("click", (e) => {
	const target = e.target as HTMLElement;
	const tab = target.closest<HTMLButtonElement>("[data-session-tab]");
	if (tab?.dataset.sessionTab) setActiveSessionTab(tab.dataset.sessionTab);
});

// ── Repo tab (#188 / PR 188e) ───────────────────────────────────────────────
//
// State + render + wiring for the repo-clone Repo tab. The tab is the
// frontend half of #188; backend pieces shipped in 188a-188d.
//
// Three auth modes selected by the `Auth` dropdown:
//   - `none` — anonymous HTTPS clone, no credentials.
//   - `pat`  — HTTPS + personal access token. Token panel reveals.
//   - `ssh`  — SSH clone (git@host:path). Key + known_hosts panel reveals.
//
// State here is read directly from the DOM at submit time
// (`collectRepoForSubmit`) — no in-memory mirror. The form is small
// enough that the env-tab's array-source-of-truth pattern would be
// overkill, and a single-shot collect avoids needing to sync after
// every keystroke.
//
// `resetRepoTab()` runs on modal close so a partially-typed PAT or
// SSH key doesn't leak into the next session create.

const repoUrl = document.getElementById("repo-url") as HTMLInputElement;
const repoRef = document.getElementById("repo-ref") as HTMLInputElement;
const repoTarget = document.getElementById("repo-target") as HTMLInputElement;
const repoDepth = document.getElementById("repo-depth") as HTMLInputElement;
const repoAuth = document.getElementById("repo-auth") as HTMLSelectElement;
const repoAuthPatPanel = document.getElementById("repo-auth-pat-panel") as HTMLDivElement;
const repoAuthPatToken = document.getElementById("repo-auth-pat-token") as HTMLInputElement;
const repoAuthSshPanel = document.getElementById("repo-auth-ssh-panel") as HTMLDivElement;
const repoAuthSshKey = document.getElementById("repo-auth-ssh-key") as HTMLTextAreaElement;
const repoAuthSshKnownHostsMode = document.getElementById(
	"repo-auth-ssh-known-hosts-mode",
) as HTMLSelectElement;
const repoAuthSshKnownHostsCustomWrap = document.getElementById(
	"repo-auth-ssh-known-hosts-custom-wrap",
) as HTMLLabelElement;
const repoAuthSshKnownHostsCustom = document.getElementById(
	"repo-auth-ssh-known-hosts-custom",
) as HTMLTextAreaElement;

/** Show/hide the auth subpanel based on the dropdown selection. */
function syncRepoAuthPanels(): void {
	const mode = repoAuth.value;
	repoAuthPatPanel.toggleAttribute("hidden", mode !== "pat");
	repoAuthSshPanel.toggleAttribute("hidden", mode !== "ssh");
}

/** Show/hide the custom-paste textarea based on the known_hosts mode. */
function syncRepoSshKnownHostsCustom(): void {
	const mode = repoAuthSshKnownHostsMode.value;
	repoAuthSshKnownHostsCustomWrap.toggleAttribute("hidden", mode !== "custom");
}

repoAuth.addEventListener("change", syncRepoAuthPanels);
repoAuthSshKnownHostsMode.addEventListener("change", syncRepoSshKnownHostsCustom);

/**
 * Wipe Repo-tab state on modal close. Critical for the credential
 * fields (PAT, SSH private key) — leaving them in the DOM after a
 * close would let the next session-create operator (or even the
 * same user reopening for a different repo) accidentally submit a
 * stale credential. Reset to the default "none" auth mode so the
 * subpanels collapse too.
 */
function resetRepoTab(): void {
	repoUrl.value = "";
	repoRef.value = "";
	repoTarget.value = "";
	repoDepth.value = "";
	repoAuth.value = "none";
	repoAuthPatToken.value = "";
	repoAuthSshKey.value = "";
	repoAuthSshKnownHostsMode.value = "default";
	repoAuthSshKnownHostsCustom.value = "";
	syncRepoAuthPanels();
	syncRepoSshKnownHostsCustom();
}

/**
 * Read the Repo tab into the wire shape the backend accepts. Returns
 * `undefined` when no URL is set — that's the "no repo configured"
 * signal the bootstrap runner reads as a no-op.
 *
 * Trims input strings; empty `ref` / `target` are omitted entirely
 * from the payload (the backend's `.optional()` fields treat omission
 * identically to `""` — "remote HEAD" and "workspace root"
 * respectively). `depth` is parsed as int if non-empty.
 *
 * The collected shape is the `{ repo, auth }` pair the backend's
 * `validateSessionConfig` cross-field check expects. We do NOT
 * pre-validate URL scheme / refname rules here — the backend's Zod
 * schema is the single source of truth; client-side mirroring would
 * just be one more place to keep in sync. The user gets a 400 with
 * a precise field path on submit.
 *
 * Exported so a future test file (jsdom + DOM seed) can pin the
 * wire shape per (auth-mode) variant without going through the
 * full main.ts side-effect chain. None ship in this PR — the
 * Env tab's equivalent (`collectEnvVarsForSubmit`) is also
 * untested and the precedent is to add tests when the form is
 * extracted into its own module.
 */
export function collectRepoForSubmit(): {
	repo: SessionConfigPayload["repo"];
	auth: SessionConfigPayload["auth"];
} {
	const url = repoUrl.value.trim();
	if (url === "") return { repo: undefined, auth: undefined };
	const ref = repoRef.value.trim();
	const target = repoTarget.value.trim();
	const depthRaw = repoDepth.value.trim();
	const depth = depthRaw === "" ? undefined : Number.parseInt(depthRaw, 10);
	const auth = repoAuth.value as "none" | "pat" | "ssh";

	const repo: NonNullable<SessionConfigPayload["repo"]> = {
		url,
		auth,
	};
	if (ref !== "") repo.ref = ref;
	if (target !== "") repo.target = target;
	if (depth !== undefined && Number.isFinite(depth)) repo.depth = depth;

	if (auth === "none") {
		return { repo, auth: undefined };
	}
	if (auth === "pat") {
		// Trim the PAT — clipboard sources (1Password, GitHub copy
		// button) often append a trailing newline. A `\n`-suffixed
		// token would pass Zod's `.min(1)` check, encrypt fine, and
		// then fail with a cryptic git-auth error at clone time
		// rather than a clean message here (PR #216 round 1 NIT).
		// SSH keys below are deliberately NOT trimmed — they have
		// load-bearing newlines.
		const token = repoAuthPatToken.value.trim();
		// Plaintext token flows into the payload — sent over HTTPS,
		// encrypted server-side at the route boundary before the database write.
		// Empty token is allowed through here; the backend rejects it
		// in Zod's `.min(1)` check on `auth.pat` (the cross-field guard
		// only fires when `auth.pat` is `undefined`, not `""` — PR #216
		// round 2 NIT corrected the misstatement here).
		return { repo, auth: { pat: token } };
	}
	// auth === "ssh"
	const privateKey = repoAuthSshKey.value;
	const knownHostsMode = repoAuthSshKnownHostsMode.value;
	// "default" is the wire-shape sentinel the backend resolves to the
	// bundled github/gitlab/bitbucket fingerprints (see 188d's
	// knownHosts.ts). Custom mode passes the textarea content verbatim.
	const knownHosts = knownHostsMode === "custom" ? repoAuthSshKnownHostsCustom.value : "default";
	return { repo, auth: { ssh: { privateKey, knownHosts } } };
}

// ── Advanced tab (#191 / PR 191c) ───────────────────────────────────────────
//
// Four sections: Git identity, Dotfiles, Agent config seed, and the
// existing postCreate / postStart lifecycle commands. State is read
// directly from the DOM at submit time (`collectAdvancedForSubmit`)
// — same pattern as the Repo tab, no in-memory mirror needed.
//
// `resetAdvancedTab()` runs on modal close. Critical for the agent-
// seed textareas in particular: those bodies can be substantial
// (settings.json, CLAUDE.md), and leaving them mounted between
// closes risks the next session-create operator submitting stale
// content from a previous attempt.
//
// `validateAgentSeedSettings()` runs on blur of the settings.json
// textarea: client-side JSON parse → red error message inline. The
// backend's Zod refine is the source of truth (catches the same
// case with a 400), but immediate feedback is much friendlier than
// waiting for submit.

const gitIdentityName = document.getElementById("git-identity-name") as HTMLInputElement;
const gitIdentityEmail = document.getElementById("git-identity-email") as HTMLInputElement;
const dotfilesUrl = document.getElementById("dotfiles-url") as HTMLInputElement;
const dotfilesRef = document.getElementById("dotfiles-ref") as HTMLInputElement;
const dotfilesInstallScript = document.getElementById(
	"dotfiles-install-script",
) as HTMLInputElement;
const agentSeedSettings = document.getElementById("agent-seed-settings") as HTMLTextAreaElement;
const agentSeedSettingsError = document.getElementById(
	"agent-seed-settings-error",
) as HTMLSpanElement;
const agentSeedClaudeMd = document.getElementById("agent-seed-claude-md") as HTMLTextAreaElement;
const postCreateCmd = document.getElementById("post-create-cmd") as HTMLTextAreaElement;
const postStartCmd = document.getElementById("post-start-cmd") as HTMLTextAreaElement;
// Resources sub-section. CPU is in cores → translated to nano-CPUs on
// submit (Docker's HostConfig unit; matches the backend's wire shape).
// Memory is amount + GiB/MiB → translated to bytes. Idle is amount +
// minutes/hours → translated to seconds, OR omitted (undefined) for
// "Never" — the schema is `.optional()` not `.nullable()`, so sending
// `null` returns 400.
const resourcesCpuCores = document.getElementById("resources-cpu-cores") as HTMLInputElement;
const resourcesMemAmount = document.getElementById("resources-mem-amount") as HTMLInputElement;
const resourcesMemUnit = document.getElementById("resources-mem-unit") as HTMLSelectElement;
const resourcesIdleAmount = document.getElementById("resources-idle-amount") as HTMLInputElement;
const resourcesIdleUnit = document.getElementById("resources-idle-unit") as HTMLSelectElement;
const resourcesIdleField = document.getElementById("resources-idle-field") as HTMLElement;

/**
 * Validate `~/.claude/settings.json` content client-side. Backend's
 * Zod refine catches the same case with a precise 400, but inline
 * feedback on blur is much friendlier than a server round-trip.
 *
 * Returns true when valid (or empty — empty is "don't write the
 * file" per the schema). Sets the inline error message as a side
 * effect.
 */
function validateAgentSeedSettings(): boolean {
	const value = agentSeedSettings.value;
	if (value.trim() === "") {
		agentSeedSettingsError.textContent = "";
		return true;
	}
	try {
		JSON.parse(value);
		agentSeedSettingsError.textContent = "";
		return true;
	} catch (err) {
		agentSeedSettingsError.textContent = `JSON inválido: ${(err as Error).message}`;
		return false;
	}
}

agentSeedSettings.addEventListener("blur", validateAgentSeedSettings);

// #200 — DOM mirror of the operator-tunable per-session caps. The
// HTML ships with the v1 defaults baked in (cpu max="8", hint says
// "0.25–8 cores, 256 MiB–16 GiB") so that a pre-#200 backend / a
// pre-checkAuthStatus paint shows the same numbers the form would
// have shown before this PR. This function rewrites those two
// surfaces (input `max`, bounds-hint text) once the API client has
// the effective caps. Called from `initAuth` after checkAuthStatus
// succeeds and from `openNewSessionModal` so an operator change
// between auth-check and modal-open still surfaces correctly on the
// next modal open. The `min` attribute is NOT changed — the floor is
// fixed at 0.25c / 256 MiB regardless of operator policy.
const resourcesBoundsHint = document.getElementById(
	"resources-bounds-hint",
) as HTMLParagraphElement;

function applyResourceCapsToForm(): void {
	const caps = getResourceCaps();
	resourcesCpuCores.max = String(caps.cpuMaxCores);
	// Memory hint: surface MiB exactly when the cap is below 1 GiB,
	// otherwise express in GiB for readability. Same dual-unit shape
	// the form's mem-unit dropdown uses.
	const memMaxStr =
		caps.memMaxMiB >= 1024 && caps.memMaxMiB % 1024 === 0
			? `${caps.memMaxMiB / 1024} GiB`
			: `${caps.memMaxMiB} MiB`;
	resourcesBoundsHint.textContent =
		`Límites por sesión. Los campos vacíos usan los valores por defecto de la instalación ` +
		`(2 núcleos / 2 GiB / sin detención automática). Rangos: CPU 0.25–${caps.cpuMaxCores} núcleos, ` +
		`memoria 256 MiB–${memMaxStr}, inactividad 1 minuto–24 horas.`;
}

// #202 — the caller's own quota headroom, shown under the bounds hint.
// A create that would bust the account budget 429s server-side; this
// hint lets the user see it coming instead of discovering it on submit.
// Best-effort: a failed fetch just leaves the line empty (the server
// still enforces).
const quotaHeadroomHint = document.getElementById("quota-headroom-hint") as HTMLParagraphElement;

async function refreshQuotaHeadroom(): Promise<void> {
	quotaHeadroomHint.textContent = "";
	try {
		const q = await fetchMyQuotas();
		const parts = [`Tu cuenta: ${q.usage.activeSessions}/${q.effective.maxSessions} sesiones`];
		if (q.effective.maxTotalCpu !== null) {
			parts.push(
				`${q.usage.cpuNanos / 1e9}/${q.effective.maxTotalCpu / 1e9} núcleos del presupuesto de CPU en uso`,
			);
		}
		if (q.effective.maxTotalMem !== null) {
			parts.push(
				`${Math.round(q.usage.memBytes / 2 ** 20)}/${Math.round(q.effective.maxTotalMem / 2 ** 20)} MiB del presupuesto de memoria en uso`,
			);
		}
		quotaHeadroomHint.textContent = `${parts.join(" · ")}.`;
	} catch {
		// Non-fatal: the hint is advisory; the backend still enforces.
	}
}

/** Wipe Advanced-tab state on modal close. Important for the agent-
 *  seed textareas — leaving 256 KiB of pasted content mounted between
 *  modal closes is bad UX (and a potential leak if the next operator
 *  is a different user, though that's not the typical case here). */
function resetAdvancedTab(): void {
	gitIdentityName.value = "";
	gitIdentityEmail.value = "";
	dotfilesUrl.value = "";
	dotfilesRef.value = "";
	dotfilesInstallScript.value = "";
	agentSeedSettings.value = "";
	agentSeedClaudeMd.value = "";
	postCreateCmd.value = "";
	postStartCmd.value = "";
	agentSeedSettingsError.textContent = "";
	resourcesCpuCores.value = "";
	resourcesMemAmount.value = "";
	resourcesMemUnit.value = "GiB";
	resourcesIdleAmount.value = "";
	resourcesIdleUnit.value = "minutes";
}

/**
 * Read the Advanced tab into the wire shape the backend accepts under
 * `body.config`. Returns the four optional fields plus the two cmd
 * strings; `undefined` for any field whose inputs are empty.
 *
 * Trims trimmable values; keeps newlines in agent-seed bodies and the
 * cmd textareas (those are content, not formatting). The backend's
 * Zod schema is the single source of truth for shape validation —
 * client-side mirroring would just be one more place to keep in
 * sync. The user gets a 400 with a precise field path on submit.
 *
 * Exported so a future test file can pin the wire shape; matches the
 * `collectRepoForSubmit` precedent.
 */
export function collectAdvancedForSubmit(): {
	gitIdentity?: SessionConfigPayload["gitIdentity"];
	dotfiles?: SessionConfigPayload["dotfiles"];
	agentSeed?: SessionConfigPayload["agentSeed"];
	postCreateCmd?: string;
	postStartCmd?: string;
	cpuLimit?: number;
	memLimit?: number;
	idleTtlSeconds?: number;
} {
	const out: ReturnType<typeof collectAdvancedForSubmit> = {};

	const name = gitIdentityName.value.trim();
	const email = gitIdentityEmail.value.trim();
	if (name !== "" || email !== "") {
		// Both required when either is set; backend cross-validates.
		// We send what we have and let the 400 surface the missing
		// half — same precedent as the Repo tab's PAT/SSH cases.
		out.gitIdentity = { name, email };
	}

	const dotUrl = dotfilesUrl.value.trim();
	if (dotUrl !== "") {
		const dot: NonNullable<SessionConfigPayload["dotfiles"]> = { url: dotUrl };
		const ref = dotfilesRef.value.trim();
		const install = dotfilesInstallScript.value.trim();
		if (ref !== "") dot.ref = ref;
		if (install !== "") dot.installScript = install;
		out.dotfiles = dot;
	}

	// Trim BOTH fields before the empty check (PR #219 round 1
	// SHOULD-FIX). A whitespace-only `settings` would otherwise pass
	// the empty-check and reach the backend, where `JSON.parse("  ")`
	// throws and Zod returns a 400 with no inline-error indication.
	// Trimming JSON is safe — leading/trailing whitespace is
	// insignificant per the spec. Trimming `claudeMd` is also fine
	// here because the backend's bootstrap stage skips writing the
	// file when the value is empty after the runner's own check.
	const settings = agentSeedSettings.value.trim();
	const claudeMd = agentSeedClaudeMd.value.trim();
	if (settings !== "" || claudeMd !== "") {
		const seed: NonNullable<SessionConfigPayload["agentSeed"]> = {};
		if (settings !== "") seed.settings = settings;
		if (claudeMd !== "") seed.claudeMd = claudeMd;
		out.agentSeed = seed;
	}

	const pc = postCreateCmd.value.trim();
	const ps = postStartCmd.value.trim();
	if (pc !== "") out.postCreateCmd = pc;
	if (ps !== "") out.postStartCmd = ps;

	// Resources sub-section. Each field is optional and only emitted
	// when it parses to a finite positive number — the backend's
	// schema enforces the actual bounds (CPU 0.25–16 cores, memory
	// 256 MiB–16 GiB, idle TTL 60 s–24 h), so a value at-or-near the
	// edge gets a precise 400 with the field path. Empty / "Never" /
	// non-numeric inputs drop through and the field is omitted —
	// `.optional()` in the schema means an absent field falls back
	// to the spawn-time default.
	const cpuRaw = resourcesCpuCores.value.trim();
	if (cpuRaw !== "") {
		const cores = Number(cpuRaw);
		// `Number.isFinite` (not `isInteger`) — the spec accepts
		// fractional cores like 0.25 and 0.5; nano-CPU integer math
		// happens at the multiplication step. Backend re-validates
		// the integer result.
		if (Number.isFinite(cores) && cores > 0) {
			out.cpuLimit = Math.round(cores * 1_000_000_000);
		}
	}

	const memRaw = resourcesMemAmount.value.trim();
	if (memRaw !== "") {
		const amount = Number(memRaw);
		if (Number.isFinite(amount) && amount > 0) {
			const unitFactor = resourcesMemUnit.value === "GiB" ? 1024 ** 3 : 1024 ** 2;
			out.memLimit = Math.round(amount * unitFactor);
		}
	}

	const idleRaw = resourcesIdleAmount.value.trim();
	if (idleRaw !== "") {
		const amount = Number(idleRaw);
		if (Number.isFinite(amount) && amount > 0) {
			const unitSeconds = resourcesIdleUnit.value === "hours" ? 3600 : 60;
			out.idleTtlSeconds = Math.round(amount * unitSeconds);
		}
	}

	return out;
}

// ── Env tab (#186 / PR 186c) ────────────────────────────────────────────────
//
// State + render + wiring for the typed env-var Env tab. Each row
// holds `{ name, value, type }`; the type cell is a toggle that flips
// between plain and secret. Secret rows mask the value input
// (`type="password"`) so the value isn't shoulder-surfable; the
// underlying string still flows out via the form's submit handler.
//
// Invariant: the in-memory `envRows` is the source of truth. We
// re-render rows from the array on every mutation rather than mutating
// the DOM in place — keeps the table mirror of state simple and
// avoids drift between input values and the array.

interface EnvRow {
	id: string; // stable per-row key for the DOM (not sent to the server)
	name: string;
	value: string;
	type: "plain" | "secret";
}

let envRows: EnvRow[] = [];

const envTableBody = document.getElementById("env-table-body") as HTMLTableSectionElement;
const envAddRowBtn = document.getElementById("env-add-row") as HTMLButtonElement;
const envPasteToggle = document.getElementById("env-paste-toggle") as HTMLButtonElement;
const envPastePanel = document.getElementById("env-paste-panel") as HTMLDivElement;
const envPasteTextarea = document.getElementById("env-paste-textarea") as HTMLTextAreaElement;
const envPasteCancel = document.getElementById("env-paste-cancel") as HTMLButtonElement;
const envPasteImport = document.getElementById("env-paste-import") as HTMLButtonElement;
const envPasteStatus = document.getElementById("env-paste-status") as HTMLSpanElement;
// #277 — `.env` materialisation toggle. Lives in the Env tab so it
// reads as "what happens to these entries on bootstrap" right under
// the table. Off by default; flipped to true on `Use template` when
// the source template had it on, cleared in `resetEnvTab`.
const envWriteFileCheckbox = document.getElementById("env-write-file") as HTMLInputElement;

function newEnvRowId(): string {
	// Random per-row id stays stable across re-renders so input focus
	// can be preserved (we read DOM input values BEFORE re-rendering;
	// the id is the table row's `data-row-id`).
	return `env-row-${Math.random().toString(36).slice(2, 10)}`;
}

function renderEnvRows() {
	envTableBody.textContent = "";
	for (const row of envRows) {
		const tr = document.createElement("tr");
		tr.className = "env-row";
		tr.dataset.rowId = row.id;

		const nameCell = document.createElement("td");
		const nameInput = document.createElement("input");
		nameInput.type = "text";
		nameInput.value = row.name;
		nameInput.placeholder = "FOO";
		nameInput.spellcheck = false;
		nameInput.autocapitalize = "characters";
		nameInput.className = "env-input env-input-name";
		nameInput.dataset.field = "name";
		nameCell.appendChild(nameInput);
		tr.appendChild(nameCell);

		const valueCell = document.createElement("td");
		const valueInput = document.createElement("input");
		// Secret rows mask the value visually — the user-typed string
		// still flows through `.value` on submit; password masking is
		// purely UX (shoulder-surfing defence).
		valueInput.type = row.type === "secret" ? "password" : "text";
		valueInput.value = row.value;
		valueInput.placeholder = row.type === "secret" ? "••••••••" : "valor";
		valueInput.spellcheck = false;
		valueInput.autocomplete = "off";
		valueInput.className = "env-input env-input-value";
		valueInput.dataset.field = "value";
		valueCell.appendChild(valueInput);
		tr.appendChild(valueCell);

		const typeCell = document.createElement("td");
		const typeToggle = document.createElement("button");
		typeToggle.type = "button";
		typeToggle.className = `env-type-toggle env-type-${row.type}`;
		typeToggle.textContent = row.type === "secret" ? "secreta" : "plana";
		typeToggle.title =
			row.type === "secret"
				? "Marcarla plana (valor visible)"
				: "Marcarla secreta (valor oculto y cifrado en el servidor)";
		typeToggle.dataset.action = "toggle-type";
		typeCell.appendChild(typeToggle);
		tr.appendChild(typeCell);

		const removeCell = document.createElement("td");
		const removeBtn = document.createElement("button");
		removeBtn.type = "button";
		removeBtn.className = "env-row-remove";
		removeBtn.textContent = "✕";
		removeBtn.title = "Quitar esta variable";
		removeBtn.setAttribute("aria-label", `Quitar ${row.name || "la variable"}`);
		removeBtn.dataset.action = "remove";
		removeCell.appendChild(removeBtn);
		tr.appendChild(removeCell);

		envTableBody.appendChild(tr);
	}
}

/**
 * Pull the latest input values out of the DOM into `envRows` before
 * any operation that re-renders. Without this, a user typing into a
 * row and then clicking Add / toggle / Delete on a different row
 * would lose their pending edit when render wipes the table.
 */
function syncEnvRowsFromDom() {
	const trs = envTableBody.querySelectorAll<HTMLTableRowElement>(".env-row");
	for (const tr of trs) {
		const id = tr.dataset.rowId ?? "";
		const row = envRows.find((r) => r.id === id);
		if (!row) continue;
		const nameInput = tr.querySelector<HTMLInputElement>('[data-field="name"]');
		const valueInput = tr.querySelector<HTMLInputElement>('[data-field="value"]');
		// Uppercase at the read site (#211 round 1). The Env-table CSS
		// applies `text-transform: uppercase` for visual consistency,
		// but DOM `.value` returns raw keystrokes — a desktop user
		// typing `foo` sees `FOO` rendered and then hits the backend's
		// `^[A-Z_][A-Z0-9_]*$` regex with the lowercase value on
		// submit. `.toUpperCase()` here keeps state aligned with the
		// rendering. `autocapitalize` already handled mobile.
		if (nameInput) row.name = nameInput.value.toUpperCase();
		if (valueInput) row.value = valueInput.value;
	}
}

function resetEnvTab() {
	envRows = [];
	renderEnvRows();
	envPastePanel.hidden = true;
	envPasteToggle.setAttribute("aria-expanded", "false");
	envPasteTextarea.value = "";
	envPasteStatus.textContent = "";
	envWriteFileCheckbox.checked = false;
}

envAddRowBtn.addEventListener("click", () => {
	syncEnvRowsFromDom();
	envRows.push({ id: newEnvRowId(), name: "", value: "", type: "plain" });
	renderEnvRows();
	// Focus the new row's name input so the user can type immediately.
	const last =
		envTableBody.lastElementChild?.querySelector<HTMLInputElement>('[data-field="name"]');
	last?.focus();
});

envTableBody.addEventListener("click", (e) => {
	const target = e.target as HTMLElement;
	const action = target.dataset.action;
	if (!action) return;
	const tr = target.closest<HTMLTableRowElement>(".env-row");
	const id = tr?.dataset.rowId ?? "";
	syncEnvRowsFromDom();
	if (action === "toggle-type") {
		const row = envRows.find((r) => r.id === id);
		if (row) row.type = row.type === "secret" ? "plain" : "secret";
		renderEnvRows();
	} else if (action === "remove") {
		envRows = envRows.filter((r) => r.id !== id);
		renderEnvRows();
	}
});

envPasteToggle.addEventListener("click", () => {
	const isOpen = !envPastePanel.hidden;
	envPastePanel.hidden = isOpen;
	envPasteToggle.setAttribute("aria-expanded", String(!isOpen));
	if (!isOpen) requestAnimationFrame(() => envPasteTextarea.focus());
});

envPasteCancel.addEventListener("click", () => {
	envPastePanel.hidden = true;
	envPasteToggle.setAttribute("aria-expanded", "false");
	envPasteTextarea.value = "";
	envPasteStatus.textContent = "";
});

envPasteImport.addEventListener("click", () => {
	syncEnvRowsFromDom();
	const result = parseDotEnv(envPasteTextarea.value);
	for (const entry of result.parsed) {
		// Spec: imported entries default to `plain`. User flips to
		// `secret` afterwards by clicking the type toggle on the row.
		envRows.push({
			id: newEnvRowId(),
			name: entry.name,
			value: entry.value,
			type: "plain",
		});
	}
	const skippedSummary = result.skipped
		.slice(0, 3) // first 3 reasons; "+N more" if longer
		.map((s) => `línea ${s.line}: ${s.reason}`)
		.join("; ");
	const moreCount = result.skipped.length - 3;
	const more = moreCount > 0 ? ` (+${moreCount} más)` : "";
	envPasteStatus.textContent =
		result.skipped.length === 0
			? result.parsed.length === 1
				? "Se importó 1 variable."
				: `Se importaron ${result.parsed.length} variables.`
			: `Importadas: ${result.parsed.length}; salteadas: ${result.skipped.length} — ${skippedSummary}${more}`;
	envPasteTextarea.value = "";
	envPastePanel.hidden = true;
	envPasteToggle.setAttribute("aria-expanded", "false");
	renderEnvRows();
});

/**
 * Collect the in-memory `envRows` into the wire shape the backend
 * accepts under `body.config.envVars`. Drops fully-empty rows
 * (user added an entry then deleted both fields) but DOES surface
 * partially-filled rows so the backend's clear 400 covers the typo
 * cases the user is most likely to hit.
 */
function collectEnvVarsForSubmit(): EnvVarEntryInput[] | undefined {
	syncEnvRowsFromDom();
	const out: EnvVarEntryInput[] = [];
	for (const row of envRows) {
		if (row.name === "" && row.value === "") continue;
		out.push(
			row.type === "secret"
				? { name: row.name, type: "secret", value: row.value }
				: { name: row.name, type: "plain", value: row.value },
		);
	}
	return out.length > 0 ? out : undefined;
}

newSessionForm.addEventListener("submit", async (e) => {
	e.preventDefault();
	if (!validateBasics()) return;
	const name = newSessionInput.value.trim();
	// Disable the submit button for the duration of the request so a
	// double-click doesn't fire two POSTs (which would create two
	// sessions and burn quota silently — or two PUTs in edit mode).
	newSessionSubmitBtn.disabled = true;
	clearBootstrapError();
	teardownBootstrapTail();

	// Edit-template branch (#231). Build the same SessionConfigPayload
	// the create flow would, then strip secret values and PUT to the
	// templates endpoint. The strip is the same one save-as-template
	// uses — so a template that's been edited can be `Use template`d
	// without any "stale credential leaked" surprise.
	if (editingTemplateId !== null) {
		try {
			const config = stripConfigForTemplate(buildSessionConfigPayload() ?? {});
			const description = editTemplateDescriptionInput.value.trim();
			await updateTemplate(editingTemplateId, {
				name,
				description: description.length > 0 ? description : null,
				config,
			});
			showToast(`Plantilla «${name}» guardada`);
			closeNewSessionModal();
			// Re-open the templates modal so the user lands back on the
			// list (with the freshly-saved row at the top via the list's
			// `ORDER BY updated_at DESC`). `openTemplatesModal` already
			// kicks off `refreshTemplatesList` so no separate fetch
			// is needed here.
			openTemplatesModal(resolveTemplatesOpener());
		} catch (err) {
			showToast((err as Error).message, true);
			newSessionSubmitBtn.disabled = false;
		}
		return;
	}

	try {
		const manager = managerOn();
		if (!manager) showToast(agentMode ? "Creando agente…" : "Creando la sesión…");
		// The Manager takes nothing of the other tabs (they are hidden while it is checked).
		let acpAgent = await acpAgentForCreate();
		const config = manager ? undefined : buildSessionConfigPayload(acpAgent !== undefined);
		let session: Awaited<ReturnType<typeof createSession>> | null = null;
		for (let n = 2; !session; n++) {
			try {
				session = await createSession(name, undefined, config, acpAgent);
			} catch (err) {
				// Taken by a common agent (refused before anything is created): the next id.
				if (!manager || !acpAgent || (err as Error).message !== "agent-name-taken") throw err;
				if (n > MANAGER_AGENT_TRIES) throw new Error("No se pudo crear: probá de nuevo.");
				acpAgent = { ...acpAgent, name: `${MANAGER_AGENT_NAME}-${n}` };
			}
		}
		if (manager) {
			// Its name is its profile's (spec-8b1a §4), saved with the device's
			// time zone — the first save carries it (amendment R3). A failure
			// leaves «Manager»; Ajustes offers the name again («¿Lo llamamos …?»).
			// A backend of 8B (before its deploy) has no profile: its session keeps
			// the name, and nothing is said — there was nothing to save it in.
			if (!session.replayed && managerProfileSupported() !== false)
				await acpSetManagerProfile({ displayName: name, timezone: deviceTimeZone() }).then(
					(p) => {
						setManagerProfileSupported(true);
						setManagerIdentity(p);
					},
					(err: { status?: number; code?: string; body?: { agent?: string } }) => {
						if (err.status === 404) setManagerProfileSupported(false);
						else
							showToast(
								`No se guardó su nombre: ${nameError(err.code, err.body?.agent, name)}`,
								true,
							);
					},
				);
			// The agents' read names the Manager and its space, which `#/manager` opens.
			await acpListAgents().then(setAcpAgents, () => {});
			if (session.replayed) {
				// One was already there (another tab, another device): said here,
				// with the way to it; the option goes, the dialog stays.
				void refreshSessions();
				if (managerField) managerField.hidden = true;
				applyManager(false);
				if (managerExists) managerExists.hidden = false;
				newSessionSubmitBtn.disabled = false;
				return;
			}
			addCreatedSession(session);
			closeNewSessionModal();
			navigateProject({ projectId: managerRef()?.spaceId ?? MANAGER_PENDING });
			return;
		}
		// The sidebar files an agent session under its project from this list.
		if (acpAgent) await acpListAgents().then(setAcpAgents, () => {});
		addCreatedSession(session);
		const created = acpAgent ? `Agente @${acpAgent.name} creado` : `Sesión «${name}» creada`;
		if (session.bootstrapping) {
			// PR 185b2b: postCreate is running asynchronously on the
			// server. Switch the modal into live-tail mode and wait
			// for the WS terminal message before either closing
			// (success) or rendering an error panel (failure).
			startBootstrapLiveTail(session, created);
			return;
		}
		closeNewSessionModal();
		void openSession(session.sessionId);
		showToast(created);
	} catch (err) {
		newSessionSubmitBtn.disabled = false;
		// The backend's 409: that name is taken. Said where the name is,
		// like the checks above; what was written stays.
		if ((err as Error).message === "agent-name-taken" && acpAgentInput && acpAgentError) {
			setFieldError(
				acpAgentInput,
				acpAgentError,
				`Ya hay un agente @${acpAgentInput.value.trim()}; elegí otro nombre.`,
			);
			setActiveSessionTab("basics");
			acpAgentInput.focus();
			return;
		}
		showToast((err as Error).message, true);
	}
});

/**
 * Collects the current modal state into a `SessionConfigPayload`.
 * Returns `undefined` when nothing has been configured (the bare
 * `POST /sessions` shape) so callers can omit `body.config`.
 *
 * Extracted from the submit handler so the edit-template path can
 * reuse it (#231) — without this, the edit branch would have to
 * duplicate the whole "is anything configured" check.
 */
function buildSessionConfigPayload(forAgent = false): SessionConfigPayload | undefined {
	const envVars = collectEnvVarsForSubmit();
	const writeEnvFile = envWriteFileCheckbox.checked;
	const { repo, auth } = collectRepoForSubmit();
	const advanced = collectAdvancedForSubmit();
	// An agent's session never has an idle TTL (#1477: the create answers 400). The field is
	// hidden in agent mode, but a template or the ordinary dialog's optional agent can carry one.
	if (forAgent) delete advanced.idleTtlSeconds;
	const { ports, allowPrivilegedPorts } = collectPortsForSubmit();
	const advancedHasContent =
		advanced.gitIdentity !== undefined ||
		advanced.dotfiles !== undefined ||
		advanced.agentSeed !== undefined ||
		advanced.postCreateCmd !== undefined ||
		advanced.postStartCmd !== undefined ||
		advanced.cpuLimit !== undefined ||
		advanced.memLimit !== undefined ||
		advanced.idleTtlSeconds !== undefined;
	const portsHasContent = ports !== undefined || allowPrivilegedPorts === true;
	// #277 — `writeEnvFile` alone (without any envVars) still counts
	// as "something configured" so the bare-POST short-circuit
	// doesn't drop the toggle. The backend's stage no-ops when
	// envVars is empty, so a toggle-on-but-no-vars submission costs
	// only one extra config row and one no-op bootstrap step.
	if (!envVars && !writeEnvFile && !repo && !advancedHasContent && !portsHasContent)
		return undefined;
	return {
		...(envVars ? { envVars } : {}),
		...(writeEnvFile ? { writeEnvFile: true } : {}),
		...(repo ? { repo } : {}),
		...(auth ? { auth } : {}),
		...advanced,
		...(ports ? { ports } : {}),
		...(allowPrivilegedPorts ? { allowPrivilegedPorts } : {}),
	};
}

// ── Save-as-template flow (#195 / PR 195b) ──────────────────────────────────
//
// "Save as template…" button on the create-session modal opens a tiny
// dialog (name + optional description), strips secrets from the
// current form state via `stripConfigForTemplate`, and POSTs to
// `/api/templates`. The create-session modal stays open underneath so
// the user can still create the session after saving the template, or
// dismiss both. The Templates *page* (list / use / delete) lands in
// the next sub-PR; this PR is "save only".

const saveTemplateBtn = document.getElementById("save-as-template-btn") as HTMLButtonElement;
const saveTemplateModal = document.getElementById("save-template-modal")!;
const saveTemplateForm = document.getElementById("save-template-form") as HTMLFormElement;
const saveTemplateNameInput = document.getElementById("save-template-name") as HTMLInputElement;
const saveTemplateDescriptionInput = document.getElementById(
	"save-template-description",
) as HTMLInputElement;
const saveTemplateSubmit = document.getElementById("save-template-submit") as HTMLButtonElement;

// Opens ON TOP of the new-session dialog: Escape and the backdrop reach
// this one first, and the parent's form survives underneath.
const saveTemplateDialog = createDialog(saveTemplateModal, {
	initialFocus: () => saveTemplateNameInput,
});

function openSaveTemplateModal() {
	saveTemplateNameInput.value = "";
	saveTemplateDescriptionInput.value = "";
	saveTemplateSubmit.disabled = false;
	saveTemplateDialog.open(saveTemplateBtn);
	requestAnimationFrame(() => saveTemplateNameInput.focus());
}

function closeSaveTemplateModal() {
	saveTemplateDialog.close();
}

saveTemplateBtn.addEventListener("click", () => {
	openSaveTemplateModal();
});

/**
 * Build the same `body.config` payload `createSession` would send,
 * then strip secrets before handing it to `createTemplate`. Reuses
 * the four collectors so the template captures EXACTLY what the
 * user sees in the form — no drift between "what would I create"
 * and "what would I save".
 */
function buildTemplateConfigFromForm(): SessionConfigPayload {
	const envVars = collectEnvVarsForSubmit();
	const writeEnvFile = envWriteFileCheckbox.checked;
	const { repo, auth } = collectRepoForSubmit();
	const advanced = collectAdvancedForSubmit();
	const { ports, allowPrivilegedPorts } = collectPortsForSubmit();
	const config: SessionConfigPayload = {
		...(envVars ? { envVars } : {}),
		...(writeEnvFile ? { writeEnvFile: true } : {}),
		...(repo ? { repo } : {}),
		...(auth ? { auth } : {}),
		...advanced,
		...(ports ? { ports } : {}),
		...(allowPrivilegedPorts ? { allowPrivilegedPorts } : {}),
	};
	return stripConfigForTemplate(config);
}

saveTemplateForm.addEventListener("submit", async (e) => {
	e.preventDefault();
	const name = saveTemplateNameInput.value.trim();
	if (!name) {
		saveTemplateNameInput.focus();
		return;
	}
	const description = saveTemplateDescriptionInput.value.trim();
	saveTemplateSubmit.disabled = true;
	try {
		const config = buildTemplateConfigFromForm();
		await createTemplate({
			name,
			...(description !== "" ? { description } : {}),
			config,
		});
		closeSaveTemplateModal();
		showToast(`Plantilla «${name}» guardada`);
	} catch (err) {
		showToast((err as Error).message, true);
		saveTemplateSubmit.disabled = false;
	}
});

// ── Templates page (#195 / PR 195c) ─────────────────────────────────────────
//
// Sidebar entry → modal listing the user's own templates with Use /
// Delete actions. Use opens the create-session modal pre-filled with
// the template's config; secret-slot env entries collapse back to
// type:"secret" with empty values so the user has to fill them in
// before submit. Edit is deferred to a follow-up.

const templatesModal = document.getElementById("templates-modal")!;
const templatesList = document.getElementById("templates-list") as HTMLDivElement;
const templatesEmptyHint = document.getElementById("templates-empty-hint") as HTMLParagraphElement;

/**
 * Where the focus goes back when the templates modal is reopened from a
 * third place (the save-template flow): the user menu's button, or — under
 * 400 px, where it is hidden and the menu opens from the drawer — the ☰.
 */
function resolveTemplatesOpener(): HTMLButtonElement {
	const menu = document.getElementById("user-menu-btn") as HTMLButtonElement;
	return menu.offsetParent !== null
		? menu
		: (document.getElementById("sidebar-toggle") as HTMLButtonElement);
}

const templatesDialog = createDialog(templatesModal);

// Sesión · Mensaje (#938 §0.3): a tablist (CMP-9 / A11Y-12), ←→ change it.
type TemplatesTab = "session" | "message";
const tplTabs: Record<TemplatesTab, HTMLButtonElement> = {
	session: document.getElementById("tpl-tab-session") as HTMLButtonElement,
	message: document.getElementById("tpl-tab-message") as HTMLButtonElement,
};
const tplPanels: Record<TemplatesTab, HTMLElement> = {
	session: document.getElementById("tpl-panel-session")!,
	message: document.getElementById("tpl-panel-message")!,
};
let tplTab: TemplatesTab = "session";

function showTemplatesTab(t: TemplatesTab): void {
	tplTab = t;
	for (const k of ["session", "message"] as const) {
		const on = k === t;
		tplTabs[k].setAttribute("aria-selected", String(on));
		tplTabs[k].tabIndex = on ? 0 : -1;
		tplPanels[k].hidden = !on;
	}
	if (t === "message") showMessagePanel(tplPanels.message);
	else void refreshTemplatesList();
}

for (const k of ["session", "message"] as const)
	tplTabs[k].addEventListener("click", () => showTemplatesTab(k));
tplTabs.session.parentElement!.addEventListener("keydown", (e) => {
	if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
	e.preventDefault();
	const next: TemplatesTab =
		e.key === "Home"
			? "session"
			: e.key === "End"
				? "message"
				: tplTab === "session"
					? "message"
					: "session";
	showTemplatesTab(next);
	tplTabs[next].focus();
});

/** «Plantillas», on the tab asked for (the composer's «Administrar plantillas ›» opens «Mensaje»). */
export function openTemplatesModal(opener: HTMLElement, tab: TemplatesTab = "session") {
	templatesDialog.open(opener);
	showTemplatesTab(tab);
}
setManageTemplates((opener) => openTemplatesModal(opener, "message"));

function closeTemplatesModal() {
	templatesDialog.close();
}

async function refreshTemplatesList() {
	templatesList.textContent = "";
	templatesEmptyHint.textContent = "Cargando las plantillas…";
	templatesList.appendChild(templatesEmptyHint);
	try {
		const list = await listTemplates();
		templatesList.textContent = "";
		if (list.length === 0) {
			templatesEmptyHint.textContent =
				"Todavía no hay plantillas. Creá una con «Guardar como plantilla…» en el diálogo «Sesión nueva».";
			templatesList.appendChild(templatesEmptyHint);
			return;
		}
		for (const t of list) {
			templatesList.appendChild(renderTemplateCard(t));
		}
	} catch (err) {
		templatesEmptyHint.textContent = `No se pudieron cargar: ${(err as Error).message}`;
		templatesList.appendChild(templatesEmptyHint);
	}
}

function renderTemplateCard(t: TemplateSummary): HTMLElement {
	const card = document.createElement("div");
	card.className = "template-card";
	card.dataset.templateId = t.id;

	const header = document.createElement("div");
	header.className = "template-card-header";
	const nameEl = document.createElement("strong");
	nameEl.textContent = t.name;
	header.appendChild(nameEl);
	card.appendChild(header);

	if (t.description) {
		const desc = document.createElement("p");
		desc.className = "template-card-description";
		desc.textContent = t.description;
		card.appendChild(desc);
	}

	const actions = document.createElement("div");
	actions.className = "template-card-actions";
	const useBtn = document.createElement("button");
	useBtn.type = "button";
	useBtn.textContent = "Usar";
	useBtn.dataset.action = "use";
	const editBtn = document.createElement("button");
	editBtn.type = "button";
	editBtn.textContent = "Editar";
	editBtn.dataset.action = "edit";
	const delBtn = document.createElement("button");
	delBtn.type = "button";
	delBtn.textContent = "Eliminar";
	delBtn.dataset.action = "delete";
	delBtn.className = "template-card-delete";
	actions.appendChild(useBtn);
	actions.appendChild(editBtn);
	actions.appendChild(delBtn);
	card.appendChild(actions);

	return card;
}

templatesList.addEventListener("click", (e) => {
	const target = e.target as HTMLElement;
	const action = target.dataset.action;
	if (action !== "use" && action !== "edit" && action !== "delete") return;
	const card = target.closest<HTMLDivElement>(".template-card");
	const id = card?.dataset.templateId;
	if (!id) return;
	if (action === "use" || action === "edit") {
		// Disable the button before the in-flight `getTemplate` so a
		// double-click can't fire two concurrent fetches that both
		// race to apply config + close-and-open modals. Mirrors the
		// `saveTemplateSubmit.disabled = true` shape on the save
		// flow. PR #230 round 2 NIT.
		const btn = target as HTMLButtonElement;
		btn.disabled = true;
		const op = action === "use" ? useTemplate(id) : editTemplate(id);
		void op.finally(() => {
			btn.disabled = false;
		});
	} else {
		void deleteTemplateConfirmed(id, card!);
	}
});

templatesModal.addEventListener("click", (e) => {
	const target = e.target as HTMLElement;
	if (target.hasAttribute("data-close-modal")) closeTemplatesModal();
});

async function deleteTemplateConfirmed(id: string, card: HTMLDivElement) {
	const name = card.querySelector("strong")?.textContent ?? "esta plantilla";
	const ok = await confirmDialog({
		title: "Eliminar la plantilla",
		message: `¿Eliminar la plantilla «${name}»? No se puede deshacer.`,
		confirmLabel: "Eliminar",
		danger: true,
	});
	if (!ok) return;
	try {
		await deleteTemplate(id);
		showToast(`Plantilla «${name}» eliminada`);
		void refreshTemplatesList();
	} catch (err) {
		showToast((err as Error).message, true);
	}
}

/**
 * Use template: closes the templates modal, opens the create-session
 * modal, and pre-fills the form from the template's config. Secret
 * values are placeholders the user fills in before submit.
 */
async function useTemplate(id: string) {
	try {
		const t = await getTemplate(id);
		closeTemplatesModal();
		openNewSessionModal(resolveTemplatesOpener());
		applyTemplateToForm(t);
		showToast(
			`Plantilla «${t.name}» cargada. Completá los secretos que falten y después «Crear sesión».`,
		);
	} catch (err) {
		showToast((err as Error).message, true);
	}
}

/**
 * Edit template (#231): reuses the create-session modal as the editor.
 * The flow is `useTemplate`'s shape — load, close templates modal,
 * open session modal, apply config — plus a `setNewSessionModalMode`
 * call after the form is populated so the chrome reflects edit mode.
 *
 * The mode flip happens AFTER `applyTemplateToForm` because the
 * latter resets `newSessionInput.value` to the template name (which
 * is what we want as the editable name field), and the mode setter's
 * extra work (description population, button labels) needs to run
 * after the input value is in place.
 */
async function editTemplate(id: string) {
	try {
		const t = await getTemplate(id);
		closeTemplatesModal();
		openNewSessionModal(resolveTemplatesOpener());
		applyTemplateToForm(t);
		setNewSessionModalMode(t);
	} catch (err) {
		showToast((err as Error).message, true);
	}
}

/**
 * Apply a template's stored config to the create-session form's
 * in-memory state. Mirrors the collectors' field shapes in reverse —
 * so a save-then-use round-trip ends up at the same form state the
 * user originally typed (modulo stripped secrets).
 *
 * Secret-slot env entries collapse to `secret`-typed rows with empty
 * values; the user has to type each one before submit. PAT / SSH
 * "intent without credential" cases (config.repo.auth = pat/ssh with
 * no auth.pat / auth.ssh) leave the credential fields empty for the
 * user to fill in.
 */
function applyTemplateToForm(t: Template): void {
	const cfg = t.config;
	// Pre-fill the session name from the template name. The user
	// can rename before submit; sessions and templates have
	// independent name spaces (no uniqueness collision).
	newSessionInput.value = t.name;

	// Env vars — secret-slot becomes a `secret` row with empty
	// value the user must fill in. Plain rows pass through.
	envRows = (cfg.envVars ?? []).map((entry) => {
		if (entry.type === "secret-slot") {
			return { id: newEnvRowId(), name: entry.name, value: "", type: "secret" };
		}
		return {
			id: newEnvRowId(),
			name: entry.name,
			value: entry.value,
			type: entry.type,
		};
	});
	renderEnvRows();
	envWriteFileCheckbox.checked = cfg.writeEnvFile === true;

	// Repo + auth. The credential fields stay empty if the
	// template only carried the auth declaration (the strip
	// helper drops auth.pat / auth.ssh.privateKey but keeps
	// auth.ssh.knownHosts and the repo.auth flag).
	if (cfg.repo) {
		repoUrl.value = cfg.repo.url;
		repoRef.value = cfg.repo.ref ?? "";
		repoTarget.value = cfg.repo.target ?? "";
		repoAuth.value = cfg.repo.auth;
		repoDepth.value = cfg.repo.depth ? String(cfg.repo.depth) : "";
		// Trigger the auth panel's render so PAT/SSH fields show
		// or hide per the auth selector.
		repoAuth.dispatchEvent(new Event("change"));
		repoAuthPatToken.value = cfg.auth?.pat ?? "";
		repoAuthSshKey.value = cfg.auth?.ssh?.privateKey ?? "";
		// Leave the known-hosts mode/custom selector in its default
		// state — known_hosts is a niche secondary field with its
		// own mode-selector UX, and the strip helper preserves the
		// public fingerprints anyway. Users who need a custom
		// known_hosts after applying a template re-enter via the
		// existing Repo-tab UI.
	}

	// Advanced — all the optional sub-sections.
	gitIdentityName.value = cfg.gitIdentity?.name ?? "";
	gitIdentityEmail.value = cfg.gitIdentity?.email ?? "";
	dotfilesUrl.value = cfg.dotfiles?.url ?? "";
	dotfilesRef.value = cfg.dotfiles?.ref ?? "";
	dotfilesInstallScript.value = cfg.dotfiles?.installScript ?? "";
	agentSeedSettings.value = cfg.agentSeed?.settings ?? "";
	agentSeedClaudeMd.value = cfg.agentSeed?.claudeMd ?? "";
	postCreateCmd.value = cfg.postCreateCmd ?? "";
	postStartCmd.value = cfg.postStartCmd ?? "";

	// Resources (cpu nano-CPUs → cores, mem bytes → GiB/MiB,
	// idleTtl seconds → minutes/hours). Pick the most natural
	// unit per field so the user sees the same values they would
	// have typed.
	resourcesCpuCores.value = cfg.cpuLimit ? String(cfg.cpuLimit / 1_000_000_000) : "";
	const mem = memBytesToFormUnit(cfg.memLimit);
	if (mem) {
		resourcesMemAmount.value = String(mem.amount);
		resourcesMemUnit.value = mem.unit;
	} else {
		resourcesMemAmount.value = "";
		resourcesMemUnit.value = "GiB";
	}
	const idle = idleSecondsToFormUnit(cfg.idleTtlSeconds);
	if (idle) {
		resourcesIdleAmount.value = String(idle.amount);
		resourcesIdleUnit.value = idle.unit;
	} else {
		resourcesIdleAmount.value = "";
		resourcesIdleUnit.value = "minutes";
	}

	// Ports — round-trip from the wire shape's `{container,public}`
	// back to `PortRow` shape (string container for the input).
	portRows = (cfg.ports ?? []).map((p) => ({
		id: newPortRowId(),
		container: String(p.container),
		public: p.public,
	}));
	renderPortRows();
	allowPrivilegedPortsCheckbox.checked = cfg.allowPrivilegedPorts === true;
}

// ── Ports tab (#190 / PR 190d) ──────────────────────────────────────────────
//
// Mirror of the env-tab pattern. Rows hold `{ container, public }` plus a
// stable per-row id for DOM identity across re-renders. The
// `allowPrivilegedPorts` toggle lives on the Advanced tab (granting
// CAP_NET_BIND_SERVICE is a different mental model than picking ports;
// keeps the Ports tab itself cognitively narrow). Backend rejects
// privileged ports without the toggle, so a user who tries to enter
// `80` while the toggle is off gets a 400 with a precise path
// (`config.ports.0.container`) — surfaced via the existing
// createSession error handler.

interface PortRow {
	id: string; // stable per-row key for the DOM (not sent to the server)
	container: string; // raw input value; parsed to int on submit
	public: boolean;
}

let portRows: PortRow[] = [];

const portsTableBody = document.getElementById("ports-table-body") as HTMLTableSectionElement;
const portsAddRowBtn = document.getElementById("ports-add-row") as HTMLButtonElement;
const allowPrivilegedPortsCheckbox = document.getElementById(
	"allow-privileged-ports",
) as HTMLInputElement;

function newPortRowId(): string {
	return `port-row-${Math.random().toString(36).slice(2, 10)}`;
}

function renderPortRows() {
	portsTableBody.textContent = "";
	for (const row of portRows) {
		const tr = document.createElement("tr");
		tr.className = "ports-row";
		tr.dataset.rowId = row.id;

		const containerCell = document.createElement("td");
		const containerInput = document.createElement("input");
		containerInput.type = "number";
		// Don't pin `min`/`max` on the input itself — privileged-port
		// rejection is a cross-field rule (depends on the Advanced
		// toggle), and the backend's superRefine produces the
		// authoritative error with the right path. Letting the input
		// accept the full TCP range here keeps the form usable when
		// the user enables the toggle and edits an existing row.
		containerInput.inputMode = "numeric";
		containerInput.value = row.container;
		containerInput.placeholder = "3000";
		containerInput.spellcheck = false;
		containerInput.autocomplete = "off";
		containerInput.className = "env-input";
		containerInput.dataset.field = "container";
		containerCell.appendChild(containerInput);
		tr.appendChild(containerCell);

		const publicCell = document.createElement("td");
		const publicWrap = document.createElement("label");
		publicWrap.className = "ports-public-toggle";
		const publicInput = document.createElement("input");
		publicInput.type = "checkbox";
		publicInput.checked = row.public;
		publicInput.dataset.field = "public";
		publicWrap.appendChild(publicInput);
		// Warning chip only when the row is currently `public: true` —
		// the issue spec calls this out as a deliberate UX cue so a
		// user can't tick public by accident without seeing the
		// "anyone with the URL" implication.
		if (row.public) {
			const chip = document.createElement("span");
			chip.className = "ports-public-warning";
			chip.textContent = "abierto a cualquiera con la URL";
			publicWrap.appendChild(chip);
		}
		publicCell.appendChild(publicWrap);
		tr.appendChild(publicCell);

		const removeCell = document.createElement("td");
		const removeBtn = document.createElement("button");
		removeBtn.type = "button";
		removeBtn.className = "env-row-remove";
		removeBtn.textContent = "✕";
		removeBtn.title = "Quitar este puerto";
		removeBtn.setAttribute("aria-label", `Quitar el puerto ${row.container || "(vacío)"}`);
		removeBtn.dataset.action = "remove";
		removeCell.appendChild(removeBtn);
		tr.appendChild(removeCell);

		portsTableBody.appendChild(tr);
	}
}

/**
 * Pull current input values out of the DOM into `portRows` before any
 * operation that re-renders. Same shape as `syncEnvRowsFromDom`: the
 * in-memory array is the source of truth, and a partially-typed input
 * would otherwise be lost on add / remove / public-toggle.
 */
function syncPortRowsFromDom() {
	const trs = portsTableBody.querySelectorAll<HTMLTableRowElement>(".ports-row");
	for (const tr of trs) {
		const id = tr.dataset.rowId ?? "";
		const row = portRows.find((r) => r.id === id);
		if (!row) continue;
		const containerInput = tr.querySelector<HTMLInputElement>('[data-field="container"]');
		const publicInput = tr.querySelector<HTMLInputElement>('[data-field="public"]');
		if (containerInput) row.container = containerInput.value.trim();
		if (publicInput) row.public = publicInput.checked;
	}
}

function resetPortsTab() {
	portRows = [];
	renderPortRows();
	allowPrivilegedPortsCheckbox.checked = false;
}

portsAddRowBtn.addEventListener("click", () => {
	syncPortRowsFromDom();
	portRows.push({ id: newPortRowId(), container: "", public: false });
	renderPortRows();
	const last = portsTableBody.lastElementChild?.querySelector<HTMLInputElement>(
		'[data-field="container"]',
	);
	last?.focus();
});

portsTableBody.addEventListener("click", (e) => {
	const target = e.target as HTMLElement;
	const action = target.dataset.action;
	if (action !== "remove") return;
	const tr = target.closest<HTMLTableRowElement>(".ports-row");
	const id = tr?.dataset.rowId ?? "";
	syncPortRowsFromDom();
	portRows = portRows.filter((r) => r.id !== id);
	renderPortRows();
});

// `change` (not `click`) so keyboard interaction with the checkbox
// (Space) also re-renders. The render swap toggles the warning chip;
// without re-render the chip wouldn't appear/disappear when public
// flips.
portsTableBody.addEventListener("change", (e) => {
	const target = e.target as HTMLElement;
	if (target.dataset.field !== "public") return;
	syncPortRowsFromDom();
	renderPortRows();
});

/**
 * Collect the in-memory `portRows` + `allowPrivilegedPorts` toggle
 * into the wire shape `SessionConfigPayload` accepts. Returns
 * `undefined` for both when the user touched neither — a bare
 * POST keeps the field absent so the backend's `.strict()` stays
 * happy and the row in `session_configs.ports_json` collapses to
 * NULL.
 *
 * Container values that don't parse to a positive integer are
 * skipped silently; the backend would reject them at validation
 * with a precise error path, but it's better UX to drop a stray
 * empty row than to surface "ports.3.container: expected number"
 * for a row the user clearly didn't fill in. Out-of-range
 * integers (negative, > 65535) are still sent — those are real
 * misconfigurations the backend's error path should surface.
 */
export function collectPortsForSubmit(): {
	ports?: SessionConfigPayload["ports"];
	allowPrivilegedPorts?: boolean;
} {
	syncPortRowsFromDom();
	const out: NonNullable<SessionConfigPayload["ports"]> = [];
	for (const row of portRows) {
		if (row.container === "") continue;
		// `Number()` + `Number.isInteger` REJECTS decimal-like input
		// instead of silently truncating it. `Number("3000.9")` is
		// `3000.9` → not an integer → row dropped, the user retypes a
		// real port. `parseInt("3000.9", 10)` would return `3000`,
		// which is exactly the truncation we want to avoid (a user
		// who typed `3000.9` clearly didn't mean port 3000).
		// `type="number"` step=1 mostly prevents this at the browser
		// layer, but pasted text or a non-strict browser can still
		// surface it. PR #224 round 2 NIT (corrects round 1, which
		// inadvertently used `parseInt` and silently truncated).
		const parsed = Number(row.container);
		if (!Number.isInteger(parsed)) continue;
		out.push({ container: parsed, public: row.public });
	}
	const result: ReturnType<typeof collectPortsForSubmit> = {};
	if (out.length > 0) result.ports = out;
	if (allowPrivilegedPortsCheckbox.checked) result.allowPrivilegedPorts = true;
	return result;
}

export {
	applyResourceCapsToForm,
	closeNewSessionModal,
	closeSaveTemplateModal,
	closeTemplatesModal,
	openBootstrapLogModal,
};

/** The device's IANA zone (amendment R3: the profile's first save carries it). */
function deviceTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
}
