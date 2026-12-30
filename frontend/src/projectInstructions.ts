// projectInstructions.ts — Ajustes del proyecto › «Instrucciones para los
// agentes» (#1709): one text the person writes for every agent of the
// project. Markdown as plain text, up to PROJECT_INSTRUCTIONS_MAX characters.
// The runner adds it to each agent's protocol from its next message
// (ACP_AGENTS §4l), so nothing here depends on the repo or a checkout.
//
// It is read with the project list (projectDirectory.ts): no request of its
// own. A list that arrives while the person is editing never overwrites what
// they typed; once saved, the server's text is the one shown.

import { setProjectInstructions } from "./api.js";
import { showToast } from "./components/toast.js";
import { projectInstructions, replaceProject } from "./projectDirectory.js";
import { button, el } from "./ui.js";

/** The server's limit, in characters (backend projects/directory.ts). */
export const PROJECT_INSTRUCTIONS_MAX = 4000;

const countFmt = new Intl.NumberFormat("es-AR");

/** What the server keeps of a text: LF line ends, no trailing blanks. */
export function normalized(text: string): string {
	return text.replace(/\r\n?/g, "\n").trimEnd();
}

/** The count under the field, and whether the text fits. */
export function instructionsCount(text: string): { text: string; over: boolean } {
	const n = [...normalized(text)].length;
	if (n > PROJECT_INSTRUCTIONS_MAX) {
		const extra = n - PROJECT_INSTRUCTIONS_MAX;
		return {
			text: `${extra === 1 ? "Sobra 1 carácter" : `Sobran ${countFmt.format(extra)} caracteres`}: acortalo para guardar.`,
			over: true,
		};
	}
	return {
		text: `${countFmt.format(n)} de ${countFmt.format(PROJECT_INSTRUCTIONS_MAX)} caracteres`,
		over: false,
	};
}

/** A refused save, in the field's words; null: not the field's (a toast says it). */
export function instructionsRefusal(code: string): string | null {
	return code === "invalid-instructions"
		? `Admite hasta ${countFmt.format(PROJECT_INSTRUCTIONS_MAX)} caracteres de texto, sin caracteres de control.`
		: null;
}

// ── Elements ────────────────────────────────────────────────────────────────

export const instructionsSection = el("section", "pset-section");
const heading = el("h3", "pset-h", "Instrucciones para los agentes");
heading.id = "pset-instr-h";
instructionsSection.setAttribute("aria-labelledby", heading.id);
const help = el(
	"p",
	"pset-help",
	"Las reciben todos los agentes del proyecto desde su próximo mensaje, sin depender del repositorio. Markdown en texto plano. Los agentes las leen con ",
);
help.append(el("code", undefined, "st instructions"), ".");
const label = el("label", "pset-label", "Texto");
label.htmlFor = "pset-instr";
const field = el("textarea", "pset-input pset-instr");
field.id = "pset-instr";
field.rows = 6;
field.spellcheck = true;
field.placeholder = "Por ejemplo: usá pnpm; los commits en español; antes de un PR, npm test.";
const count = el("span", "pset-count");
count.id = "pset-instr-count";
const err = el("p", "pset-err");
err.id = "pset-instr-err";
err.hidden = true;
// Tied to the field, no live region: it would be announced at every key.
field.setAttribute("aria-describedby", count.id);
const save = button("Guardar", "btn sm primary", () => void submit());
save.setAttribute("aria-label", "Guardar instrucciones");
const foot = el("div", "pset-instr-foot");
foot.append(count, save);
const wrap = el("div", "pset-field");
wrap.append(label, field, err, foot);
instructionsSection.append(heading, help, wrap);

// ── State ───────────────────────────────────────────────────────────────────

/** The project on screen; null: off screen. */
let pid: string | null = null;
/** The server's text for `pid`, as last known. */
let saved = "";
let busy = false;

const dirty = () => normalized(field.value) !== saved;

field.addEventListener("input", () => {
	if (!err.hidden) setError(null);
	paint();
});
field.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		e.preventDefault();
		void submit();
	}
});

/** On screen for `projectId` (settingsPage): the server's text, unless it is the same project being edited. */
export function showInstructions(projectId: string): void {
	if (pid === projectId) {
		renderInstructions();
		return;
	}
	pid = projectId;
	saved = projectInstructions(projectId);
	field.value = saved;
	setError(null);
	paint();
}

/** Off screen: what was typed and not saved is dropped. */
export function suspendInstructions(): void {
	pid = null;
	saved = "";
	field.value = "";
	setError(null);
}

/** The project list arrived again: a text saved elsewhere shows, unless the person is editing. */
export function renderInstructions(): void {
	if (!pid) return;
	const now = projectInstructions(pid);
	if (now !== saved && !dirty()) {
		saved = now;
		field.value = now;
	} else saved = now;
	paint();
}

function paint(): void {
	const c = instructionsCount(field.value);
	count.textContent = c.text;
	count.classList.toggle("is-over", c.over);
	if (c.over) field.setAttribute("aria-invalid", "true");
	else if (err.hidden) field.removeAttribute("aria-invalid");
	save.hidden = !dirty();
	save.disabled = busy || c.over;
	field.readOnly = busy;
}

function setError(text: string | null): void {
	err.textContent = text ?? "";
	err.hidden = !text;
	if (text) {
		field.setAttribute("aria-invalid", "true");
		field.setAttribute("aria-describedby", `${err.id} ${count.id}`);
	} else {
		field.removeAttribute("aria-invalid");
		field.setAttribute("aria-describedby", count.id);
	}
}

async function submit(): Promise<void> {
	const p = pid;
	if (!p || busy || !dirty() || instructionsCount(field.value).over) return;
	busy = true;
	save.setAttribute("aria-busy", "true");
	paint();
	const r = await setProjectInstructions(p, normalized(field.value));
	busy = false;
	save.removeAttribute("aria-busy");
	if (pid !== p || (!r.ok && r.code === "stale")) {
		paint();
		return;
	}
	if (r.ok) {
		replaceProject(r.body);
		saved = r.body.instructions;
		field.value = saved;
		showToast(
			saved
				? "Se guardaron las instrucciones · rigen desde el próximo mensaje de cada agente."
				: "Se quitaron las instrucciones · los agentes dejan de recibirlas desde su próximo mensaje.",
		);
	} else if (r.status === 404) {
		// Archived meanwhile: the page shows its own state.
		window.dispatchEvent(new CustomEvent("st:projects-changed"));
	} else {
		const said = instructionsRefusal(r.code);
		if (said) setError(said);
		else
			showToast(
				r.code === "network"
					? "No se pudo conectar. Volvé a intentar."
					: `No se pudieron guardar las instrucciones (${r.code || r.status}).`,
				true,
			);
	}
	paint();
}
