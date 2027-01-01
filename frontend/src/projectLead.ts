// projectLead.ts — Ajustes del proyecto › «Responsable» (8C §4.11, criterio
// adenda §2): the agent the Manager writes to first when it asks this project
// for something. A datum, not a role: it grants nothing. Only the person
// writes it, and the server checks it is an agent OF this project at that
// moment (400 `invalid-lead`); an agent that later leaves keeps the name in
// the row — here it reads «ya no está en el proyecto: sin responsable».
//
// The field saves by its own «Guardar», shown only once the value changed —
// never on `change` (CMP-16: type-ahead in a select fires it).

import { acpAgentsList, onAcpAgentsRead, readAcpAgents } from "./acpStatusFeed.js";
import type { AcpAgentInfo } from "./api.js";
import { setProjectLead } from "./api.js";
import { projects, replaceProject } from "./projectDirectory.js";
import { el, syncChildren } from "./ui.js";

// ── Elements ────────────────────────────────────────────────────────────────

export const leadSection = el("section", "pset-section");
const heading = el("h3", "pset-h", "Responsable");
heading.id = "pset-lead-h";
leadSection.setAttribute("aria-labelledby", heading.id);
const help = el(
	"p",
	"pset-help",
	"A quién le escribe primero el Manager cuando encarga algo a este proyecto. No le da permisos.",
);
help.id = "pset-lead-help";
const select = el("select", "pset-input pset-lead-select");
select.id = "pset-lead";
select.setAttribute("aria-label", "Responsable");
const save = el("button", "btn sm", "Guardar");
save.type = "button";
save.hidden = true;
const said = el("span", "pset-help pset-lead-said");
said.setAttribute("role", "status");
const row = el("div", "pset-lead-row");
row.append(select, save, said);
/** «@x ya no está en el proyecto…», «Agregá un agente…». */
const state = el("p", "pset-help");
const err = el("p", "pset-err");
err.id = "pset-lead-err";
err.hidden = true;
leadSection.append(heading, help, row, state, err);

// ── State ───────────────────────────────────────────────────────────────────

/** The project on screen; null: off screen. */
let pid: string | null = null;
let busy = false;

onAcpAgentsRead(() => renderLead());

/** On screen for `projectId` (settingsPage). */
export function showLead(projectId: string): void {
	if (pid !== projectId) {
		pid = projectId;
		said.textContent = "";
		setError(null);
	}
	if (!acpAgentsList()) void readAcpAgents();
	renderLead();
}

export function suspendLead(): void {
	pid = null;
	said.textContent = "";
	setError(null);
}

function leadOf(projectId: string): string | null {
	return projects().find((p) => p.projectId === projectId)?.lead ?? null;
}

/** Its agents, in the Equipo's order (the agents' read). */
function teamOf(projectId: string): AcpAgentInfo[] {
	return (acpAgentsList() ?? []).filter((a) => a.projectId === projectId);
}

/** The server's value (or «Ninguno» when its agent is no longer here); a changed one keeps «Guardar». */
export function renderLead(): void {
	const p = pid;
	if (!p) return;
	const lead = leadOf(p);
	const team = teamOf(p);
	const present = lead !== null && team.some((a) => a.name === lead);
	const chosen = select.value;
	const dirty = !save.hidden;
	syncChildren(select, [
		new Option("Ninguno", ""),
		...team.map((a) => new Option(`@${a.name}`, a.name)),
	]);
	select.value =
		dirty && [...select.options].some((o) => o.value === chosen) ? chosen : present ? lead : "";
	save.hidden = select.value === (present ? lead : "");
	select.disabled = busy || team.length === 0;
	save.disabled = busy;
	const words =
		team.length === 0 && acpAgentsList()
			? "Agregá un agente al Equipo para elegirlo."
			: lead && !present && acpAgentsList()
				? `@${lead} ya no está en el proyecto: sin responsable.`
				: "";
	state.textContent = words;
	state.hidden = words === "";
}

select.addEventListener("change", () => {
	const p = pid;
	if (!p) return;
	const lead = leadOf(p);
	const now = lead !== null && teamOf(p).some((a) => a.name === lead) ? lead : "";
	save.hidden = select.value === now;
	said.textContent = "";
	setError(null);
});

save.addEventListener("click", () => void submit());

function setError(text: string | null): void {
	err.textContent = text ?? "";
	err.hidden = !text;
	if (text) {
		err.setAttribute("role", "alert");
		select.setAttribute("aria-describedby", `${help.id} ${err.id}`);
	} else {
		err.removeAttribute("role");
		select.setAttribute("aria-describedby", help.id);
	}
}
setError(null);

async function submit(): Promise<void> {
	const p = pid;
	if (!p || busy) return;
	const next = select.value || null;
	busy = true;
	said.textContent = "Guardando…";
	renderLead();
	const r = await setProjectLead(p, next);
	busy = false;
	if (pid !== p || (!r.ok && r.code === "stale")) {
		renderLead();
		return;
	}
	if (r.ok) {
		replaceProject(r.body);
		save.hidden = true;
		said.textContent = "Guardado";
		setError(null);
		renderLead();
		return;
	}
	said.textContent = "";
	save.hidden = true;
	if (r.status === 404) {
		// Archived meanwhile: the page shows its own state.
		window.dispatchEvent(new CustomEvent("st:projects-changed"));
	} else if (r.code === "invalid-lead") {
		// The agent left the project while it was being chosen: the list is read again.
		setError(`@${next ?? ""} ya no es de este proyecto. Elegí otro.`);
		void readAcpAgents();
	} else
		setError(
			r.code === "network"
				? "No se pudo guardar el responsable: no hay conexión con el servidor. Volvé a intentar."
				: `No se pudo guardar el responsable (${r.code || r.status}). Volvé a intentar.`,
		);
	renderLead();
}
