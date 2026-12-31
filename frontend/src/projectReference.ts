// projectReference.ts — Ajustes del proyecto › «Rama de referencia» (#1710):
// the branch on origin the agents' main checkouts follow and a new work starts
// from without --base. Empty: the remote's default branch, as before. A
// checkout on another branch is never switched (ACP_AGENTS §3b): the help says
// so, since right after a change some checkouts will be «en otra rama».
//
// Read with the project list (projectDirectory.ts), like the instructions. The
// value line and «Cambiar» → a small form: the pattern of Automatización's
// repository (projectAutomation.ts), with its classes.

import { setProjectReferenceBranch } from "./api.js";
import { showToast } from "./components/toast.js";
import { projectReferenceBranch, replaceProject } from "./projectDirectory.js";
import { button, el, syncChildren } from "./ui.js";

/** A refused save, in the field's words; null: not the field's (a toast says it). */
export function referenceRefusal(code: string): string | null {
	return code === "invalid-reference-branch"
		? "Escribí el nombre de una rama de origin (letras, dígitos, . _ / -), sin «origin/», o dejalo vacío."
		: null;
}

// ── Elements ────────────────────────────────────────────────────────────────

export const referenceSection = el("section", "pset-section");
const heading = el("h3", "pset-h", "Rama de referencia");
heading.id = "pset-ref-h";
referenceSection.setAttribute("aria-labelledby", heading.id);
const help = el(
	"p",
	"pset-help",
	"La rama de origin que siguen los checkouts principales de los agentes y de la que nace un trabajo sin ",
);
help.append(
	el("code", undefined, "--base"),
	". Vacía: la rama por defecto del remoto. Un checkout que está en otra rama no se cambia solo: Shared Terminal dice cuál pasar a mano.",
);
const box = el("div", "pset-auto-repo");
const line = el("div", "pset-auto-repo-line");
const value = el("span", "pset-name");
const none = el("span", "pset-help", "La rama por defecto del remoto");
const change = button("Cambiar", "btn sm", () => open());
change.setAttribute("aria-label", "Cambiar la rama de referencia");

const form = el("form", "pset-form");
form.setAttribute("aria-label", "Rama de referencia");
const label = el("label", "pset-label", "Rama (vacía: la por defecto del remoto)");
label.htmlFor = "pset-ref";
const input = el("input", "pset-input is-mono");
input.id = "pset-ref";
input.type = "text";
input.maxLength = 200;
input.autocomplete = "off";
input.spellcheck = false;
input.autocapitalize = "off";
input.placeholder = "develop";
const err = el("p", "pset-err");
err.id = "pset-ref-err";
err.hidden = true;
const fieldWrap = el("div", "pset-field");
fieldWrap.append(label, input, err);
const save = el("button", "btn sm primary", "Guardar");
save.type = "submit";
const cancel = button("Cancelar", "btn sm", () => close());
const actions = el("div", "pset-form-actions");
actions.append(save, cancel);
form.append(fieldWrap, actions);
box.append(line);
referenceSection.append(heading, help, box);

input.addEventListener("input", () => {
	if (!err.hidden) setError(null);
});
form.addEventListener("submit", (e) => {
	e.preventDefault();
	void submit();
});
form.addEventListener("keydown", (e) => {
	if (e.key === "Escape") {
		e.stopPropagation();
		close();
	}
});

// ── State ───────────────────────────────────────────────────────────────────

/** The project on screen; null: off screen. */
let pid: string | null = null;
let editing = false;
let busy = false;

/** On screen for `projectId` (settingsPage). */
export function showReference(projectId: string): void {
	if (pid !== projectId) {
		pid = projectId;
		editing = false;
		setError(null);
	}
	renderReference();
}

/** Off screen: an open form is dropped. */
export function suspendReference(): void {
	pid = null;
	editing = false;
	input.value = "";
	setError(null);
}

/** The project list arrived again: the server's value shows; an open form keeps what is typed. */
export function renderReference(): void {
	if (!pid) return;
	const now = projectReferenceBranch(pid);
	value.textContent = now;
	save.disabled = busy;
	input.readOnly = busy;
	change.disabled = busy;
	if (editing) syncChildren(line, [form]);
	else syncChildren(line, [now ? value : none, change]);
}

function open(): void {
	if (!pid || busy) return;
	editing = true;
	input.value = projectReferenceBranch(pid);
	setError(null);
	renderReference();
	input.focus();
}

function close(): void {
	editing = false;
	setError(null);
	renderReference();
	change.focus();
}

function setError(text: string | null): void {
	err.textContent = text ?? "";
	err.hidden = !text;
	if (text) {
		input.setAttribute("aria-invalid", "true");
		input.setAttribute("aria-describedby", err.id);
	} else {
		input.removeAttribute("aria-invalid");
		input.removeAttribute("aria-describedby");
	}
}

async function submit(): Promise<void> {
	const p = pid;
	if (!p || busy) return;
	const next = input.value.trim();
	if (next === projectReferenceBranch(p)) return close();
	busy = true;
	save.setAttribute("aria-busy", "true");
	renderReference();
	const r = await setProjectReferenceBranch(p, next);
	busy = false;
	save.removeAttribute("aria-busy");
	if (pid !== p || (!r.ok && r.code === "stale")) {
		renderReference();
		return;
	}
	if (r.ok) {
		replaceProject(r.body);
		close();
		showToast(
			r.body.referenceBranch
				? `Rama de referencia: ${r.body.referenceBranch} · rige desde el próximo mensaje de cada agente y para los trabajos nuevos.`
				: "Rama de referencia: la por defecto del remoto · rige desde el próximo mensaje de cada agente.",
		);
		return;
	}
	if (r.status === 404) {
		// Archived meanwhile: the page shows its own state.
		window.dispatchEvent(new CustomEvent("st:projects-changed"));
	} else {
		const said = referenceRefusal(r.code);
		if (said) setError(said);
		else
			showToast(
				r.code === "network"
					? "No se pudo conectar. Volvé a intentar."
					: `No se pudo guardar la rama de referencia (${r.code || r.status}).`,
				true,
			);
	}
	renderReference();
}
