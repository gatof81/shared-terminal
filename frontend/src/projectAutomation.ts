// projectAutomation.ts — Ajustes del proyecto › «Automatización» (Stage 5B,
// #1019 UX spec A1, 5C B1): the server-wide stop (admin), the repo, the read
// state, the mode (off / observe / active); and its «Esperas» tab (#1746):
// the open waits and the record of what closed without delivery
// (suppressed, stopped, held), ten rows and «Ver 20 más». One read (GET
// /projects/:pid/automation) feeds both sections, then only the `wait` and
// `automation` frames; a reconnect reads again. It loads on its own: a
// failure here leaves Secretos readable.
//
// Nothing is optimistic: the mode's radios wait for the PATCH's answer, a
// repo is the server's once it answered, a wait closes with its frame.

import {
	accessAnnouncement,
	accessCount,
	accessName,
	accessRows,
	accessState,
	accessSummary,
} from "./accessModel.js";
import { type AcpLiveEvent, watchAcpEvents } from "./acpLive.js";
import {
	type AutomationMode,
	type AutomationPage,
	acpAutomation,
	acpProbeAccess,
	acpSetAutomation,
	type ContinuationInfo,
	type DeploySource,
	type ExternalWait,
	isAdmin,
	setAutomationStop,
} from "./api.js";
import { landAutomation } from "./automationStore.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import {
	continuationLimit,
	continuationResult,
	continuationUsage,
	continuationWhat,
	continuationWhy,
	modeWord,
	waitContinuation,
} from "./continuationModel.js";
import { navigateProject } from "./router.js";
import { when } from "./taskModel.js";
import { button, el, retryButton, stateBox, syncChildren } from "./ui.js";
import { openWaitMenu } from "./waitActions.js";
import {
	clock,
	type DetailField,
	dueText,
	readLine,
	repoProblem,
	sinceText,
	upsertWait,
	type WaitProject,
	waitDetail,
	waitOutcome,
	waitState,
	waitWhat,
} from "./waitModel.js";

/** How the section asks Ajustes for what is not its own (the token goes into Secretos). */
export interface AutomationHooks {
	/** Opens «Agregar secreto» with this name written. */
	addSecret: (name: string) => void;
}
let hooks: AutomationHooks | null = null;
export function setAutomationHooks(h: AutomationHooks): void {
	hooks = h;
}

// ── Elements ────────────────────────────────────────────────────────────────

export const automationSection = el("section", "pset-section");
const heading = el("h3", "pset-h", "Automatización");
heading.id = "pset-automation-h";
automationSection.setAttribute("aria-labelledby", heading.id);
const help = el(
	"p",
	"pset-help",
	"Shared Terminal lee GitHub para avisar a un agente cuando se cumple lo que espera (checks o merge de un PR, una corrida, un deploy). Nunca aprueba ni mergea nada.",
);
const body = el("div", "pset-auto");
automationSection.append(heading, help, body);

// Repositorio
const repoBox = el("div", "pset-auto-repo");
const repoLabel = el("span", "pset-label", "Repositorio");
const repoValue = el("span", "pset-name");
const repoNone = el(
	"span",
	"pset-help",
	"Sin repositorio: los agentes no pueden declarar esperas.",
);
const repoBtn = button("Cambiar", "btn sm", () => openRepo());
const repoLine = el("div", "pset-auto-repo-line");
const readEl = el("span", "chip bare");
const tokenLink = button("Agregarlo en Secretos ›", "tb-link", () =>
	hooks?.addSecret("ST_GITHUB_TOKEN"),
);
const readRow = el("div", "pset-auto-read");
repoBox.append(repoLabel, repoLine, readRow);

const repoForm = (() => {
	const form = el("form", "pset-form");
	form.setAttribute("aria-label", "Repositorio");
	const wrap = el("div", "pset-field");
	const label = el("label", "pset-label", "Repositorio (owner/nombre)");
	label.htmlFor = "pset-repo";
	const input = el("input", "pset-input is-mono");
	input.id = "pset-repo";
	input.type = "text";
	input.autocomplete = "off";
	input.spellcheck = false;
	input.autocapitalize = "off";
	input.placeholder = "gatof81/shared-terminal";
	const err = el("p", "pset-err");
	err.id = "pset-repo-err";
	err.hidden = true;
	wrap.append(label, input, err);
	const save = el("button", "btn sm primary", "Guardar");
	save.type = "submit";
	const cancel = button("Cancelar", "btn sm", () => closeRepo());
	const actions = el("div", "pset-form-actions");
	actions.append(save, cancel);
	form.append(wrap, actions);
	input.addEventListener("input", () => {
		if (!err.hidden) setRepoError(null);
	});
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void saveRepo();
	});
	form.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			e.stopPropagation();
			closeRepo();
		}
	});
	return { el: form, input, err, save, cancel };
})();

function setRepoError(text: string | null): void {
	repoForm.err.textContent = text ?? "";
	repoForm.err.hidden = !text;
	if (text) {
		repoForm.input.setAttribute("aria-invalid", "true");
		repoForm.input.setAttribute("aria-describedby", repoForm.err.id);
	} else {
		repoForm.input.removeAttribute("aria-invalid");
		repoForm.input.removeAttribute("aria-describedby");
	}
}

// Acceso a GitHub (#335, @designer #6555): what the token can read, under the
// repo and above «Estado». A summary with «Probar acceso», then one row per
// capability (dot + word in its tone); folded in «Ver detalle» when all is available.
const accessBox = el("div", "pset-auto-access");
// Its title as the other blocks' (#6598): the result's tone never colours the name.
const accessLabel = el("span", "pset-label", "Acceso a GitHub");
const accessHead = el("div", "pset-auto-access-head");
const accessSum = el("span", "chip bare");
const probeBtn = button("Probar acceso", "btn sm", () => void probe());
accessHead.append(accessSum, probeBtn);
const accessLive = el("p", "visually-hidden");
accessLive.setAttribute("aria-live", "polite");
const accessList = el("ul", "pset-auto-access-list");
const accessFold = el("details", "pset-auto-access-fold");
const accessFoldSum = el("summary", "", "Ver detalle");
accessFold.append(accessFoldSum);
const accessNoRepo = el("p", "pset-help", "Definí el repositorio para probar el acceso.");
/** «Probar acceso» on its way (the frame may not come back when the socket is down). */
let probingHere = false;

// Estado: a fieldset of three full-row radios, each with its effect.
const modeSet = el("fieldset", "pset-auto-modes");
const legend = el("legend", "pset-label", "Estado");
const modeErr = el("p", "pset-err");
modeErr.id = "pset-mode-err";
modeErr.hidden = true;
const MODES: ReadonlyArray<{ id: AutomationMode; title: string; effect: string }> = [
	{
		id: "off",
		title: "Apagada",
		effect: "No lee GitHub. Las esperas que declaren los agentes quedan abiertas, sin leer.",
	},
	{
		id: "observe",
		title: "Observando",
		effect: "Lee las esperas y registra a quién se habría entregado cada una. No entrega nada.",
	},
	{ id: "active", title: "Activa", effect: "Entrega cada resultado al agente que lo espera." },
];
// No dialog for «Activa»: nothing that closed before is delivered (v1 point 10) — said once, fixed.
const ACTIVE_NOTE =
	"Lo que se cumplió mientras estaba apagada u observando no se entrega: queda en el registro.";
const radios = new Map<AutomationMode, { input: HTMLInputElement; why: HTMLElement }>();
modeSet.append(legend);
for (const m of MODES) {
	const row = el("label", "pset-auto-mode");
	const input = el("input");
	input.type = "radio";
	input.name = "pset-automation";
	input.value = m.id;
	const text = el("span", "pset-auto-mode-text");
	const why = el("span", "pset-why");
	text.append(el("span", "pset-auto-mode-title", m.title), el("span", "pset-help", m.effect));
	if (m.id === "active") text.append(el("span", "pset-help", ACTIVE_NOTE));
	text.append(why);
	row.append(input, text);
	input.addEventListener("change", () => {
		if (input.checked) void setMode(m.id);
	});
	radios.set(m.id, { input, why });
	modeSet.append(row);
}
modeSet.append(modeErr);

// Continuidad (#526, ux-detalle §4.4): the same full-row radios as «Estado»,
// right after it; the effective mode's limit on the chosen row, two fixed
// lines with the backend's cap, and what each agent used in the last 24 h.
const contSet = el("fieldset", "pset-auto-modes");
contSet.append(el("legend", "pset-label", "Continuidad"));
const contErr = el("p", "pset-err");
contErr.id = "pset-cont-err";
contErr.hidden = true;
const CONT_MODES: ReadonlyArray<{ id: AutomationMode; title: string; effect: string }> = [
	{
		id: "off",
		title: "Apagada",
		effect: "Ningún agente sigue solo: empieza una tarea cuando alguien se lo pide.",
	},
	{
		id: "observe",
		title: "Observando",
		effect: "Registra qué tarea le habría pedido seguir a cada agente. No pide nada.",
	},
	{
		id: "active",
		title: "Activa",
		effect:
			"Cuando un agente queda libre y tiene una tarea lista, Shared Terminal le pide seguir con ella.",
	},
];
const contRadios = new Map<AutomationMode, { input: HTMLInputElement; why: HTMLElement }>();
for (const m of CONT_MODES) {
	const row = el("label", "pset-auto-mode");
	const input = el("input");
	input.type = "radio";
	input.name = "pset-continuation";
	input.value = m.id;
	const text = el("span", "pset-auto-mode-text");
	const why = el("span", "pset-why");
	text.append(el("span", "pset-auto-mode-title", m.title), el("span", "pset-help", m.effect), why);
	row.append(input, text);
	input.addEventListener("change", () => {
		if (input.checked) void setContinuation(m.id);
	});
	contRadios.set(m.id, { input, why });
	contSet.append(row);
}
const contRule = el(
	"p",
	"pset-help",
	"Solo tareas bajo un alcance que aprobaste, nunca después de una ejecución interrumpida.",
);
const contCap = el("p", "pset-help");
const contUsage = el("p", "pset-help pset-auto-usage");
contSet.append(contRule, contCap, contUsage, contErr);
let contChoosing: AutomationMode | null = null;

// Deploy (#338): how `st wait deploy` is verified — the same full-row radios
// as «Estado»; GitHub needs an environment, typed in a one-line form like the repo's.
type DeployChoice = "none" | DeploySource;
const deploySet = el("fieldset", "pset-auto-modes");
const deployErr = el("p", "pset-err");
deployErr.id = "pset-deploy-err";
deployErr.hidden = true;
const DEPLOYS: ReadonlyArray<{ id: DeployChoice; title: string; effect: string }> = [
	{
		id: "none",
		title: "No configurado",
		effect: "Los agentes no pueden esperar un deploy: st wait deploy se rechaza.",
	},
	{
		id: "server",
		title: "Este servidor",
		effect: "Se cumple cuando este Shared Terminal corre ese commit o uno posterior.",
	},
	{
		id: "github",
		title: "GitHub Deployments",
		effect: "Se cumple con el último deployment exitoso de un environment de GitHub.",
	},
];
const deployRadios = new Map<DeployChoice, { input: HTMLInputElement; why: HTMLElement }>();
deploySet.append(el("legend", "pset-label", "Cómo se verifica un deploy"));
for (const d of DEPLOYS) {
	const row = el("label", "pset-auto-mode");
	const input = el("input");
	input.type = "radio";
	input.name = "pset-deploy";
	input.value = d.id;
	const text = el("span", "pset-auto-mode-text");
	const why = el("span", "pset-why");
	const effect = el("span", "pset-help");
	// The command in <code>, the rest as text (textContent only).
	const [before, after] = d.effect.split("st wait deploy");
	if (after === undefined) effect.textContent = d.effect;
	else effect.append(before ?? "", el("code", "", "st wait deploy"), after);
	text.append(el("span", "pset-auto-mode-title", d.title), effect, why);
	row.append(input, text);
	input.addEventListener("change", () => {
		if (input.checked) void chooseDeploy(d.id);
	});
	deployRadios.set(d.id, { input, why });
	deploySet.append(row);
}
// Below the GitHub row (never inside its label: a form in a label is invalid HTML).
const deployEnvLine = el("div", "pset-auto-repo-line pset-auto-mode-extra");
const deployEnvValue = el("span", "pset-name");
const deployEnvBtn = button("Cambiar", "btn sm", () => openDeployEnv());
deployEnvBtn.setAttribute("aria-label", "Cambiar el environment");
const deployEnvSaved = el("span", "pset-help");
const deployForm = (() => {
	const form = el("form", "pset-form");
	form.setAttribute("aria-label", "Environment de GitHub");
	const wrap = el("div", "pset-field");
	const label = el("label", "pset-label", "Environment");
	label.htmlFor = "pset-deploy-env";
	const input = el("input", "pset-input is-mono");
	input.id = "pset-deploy-env";
	input.type = "text";
	input.maxLength = 64;
	input.autocomplete = "off";
	input.spellcheck = false;
	input.autocapitalize = "off";
	input.placeholder = "production";
	const err = el("p", "pset-err");
	err.id = "pset-deploy-env-err";
	err.hidden = true;
	wrap.append(label, input, err);
	const save = el("button", "btn sm primary", "Guardar");
	save.type = "submit";
	const cancel = button("Cancelar", "btn sm", () => closeDeployEnv());
	const actions = el("div", "pset-form-actions");
	actions.append(save, cancel);
	form.append(wrap, actions);
	input.addEventListener("input", () => {
		if (!err.hidden) setDeployEnvError(null);
	});
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void saveDeployEnv();
	});
	form.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			e.stopPropagation();
			closeDeployEnv();
		}
	});
	return { el: form, input, err, save, cancel };
})();
deploySet.append(deployEnvLine, deployErr);

function setDeployEnvError(text: string | null): void {
	deployForm.err.textContent = text ?? "";
	deployForm.err.hidden = !text;
	if (text) {
		deployForm.input.setAttribute("aria-invalid", "true");
		deployForm.input.setAttribute("aria-describedby", deployForm.err.id);
	} else {
		deployForm.input.removeAttribute("aria-invalid");
		deployForm.input.removeAttribute("aria-describedby");
	}
}

// Todo el servidor: the stop, above «Estado». The button only for an admin.
const stopRow = el("div", "pset-row pset-stop");
const stopMain = el("div", "pset-row-main");
const stopChip = el("span", "chip");
stopMain.append(el("span", "pset-label", "Todo el servidor"), stopChip);
const stopBtn = button("Detener todo", "btn sm", () => void toggleStop());
const stopActs = el("span", "pset-acts");
stopActs.append(stopBtn);
let stopping = false;

// Esperas (#1746): its own tab, from the same read.
export const waitsSection = el("section", "pset-section");
const openHead = el("h3", "pset-sub");
openHead.id = "pset-waits-h";
waitsSection.setAttribute("aria-labelledby", openHead.id);
const waitsBody = el("div", "pset-auto");
waitsSection.append(waitsBody);
const openList = el("ul", "pset-list");
const logHead = el("h3", "pset-sub", "Registro · últimos 30 días");
logHead.tabIndex = -1;
const logList = el("ul", "pset-list");
const moreBtn = button("Ver 20 más", "btn sm", () => void showMore());
/** The record's first rows; «Ver 20 más» adds from what was read, then reads the next page. */
const LOG_FIRST = 10;
const LOG_STEP = 20;

// ── State ───────────────────────────────────────────────────────────────────

let pid: string | null = null;
let gen = 0;
let state: "loading" | "error" | "ready" = "loading";
let page: AutomationPage | null = null;
let editing = false;
let saving = false;
/** The mode the person chose while its PATCH is on its way (the radios wait, disabled). */
let choosing: AutomationMode | null = null;
/** The deploy option chosen and not yet saved (the GitHub form open, or a PATCH on its way). */
let deployChoosing: DeployChoice | null = null;
let deployEditing = false;
let loadingMore = false;
/** How many of the record's rows are drawn. */
let logShown = LOG_FIRST;
let tick: ReturnType<typeof setInterval> | null = null;

/** Ajustes shows this project (or another: everything is read again). */
export function showAutomation(projectId: string): void {
	if (pid === projectId) return;
	pid = projectId;
	gen++;
	editing = false;
	deployEditing = false;
	deployChoosing = null;
	logShown = LOG_FIRST;
	if (page?.projectId !== projectId) {
		page = null;
		state = "loading";
	}
	void load();
	// «leído hace 40 s» moves on its own.
	tick ??= setInterval(() => {
		if (pid && !document.hidden) render();
	}, 15_000);
}

export function suspendAutomation(): void {
	pid = null;
	gen++;
	editing = false;
	if (tick) clearInterval(tick);
	tick = null;
}

async function load(): Promise<void> {
	const p = pid;
	if (!p) return;
	const g = ++gen;
	try {
		const r = await acpAutomation(p);
		if (g !== gen || pid !== p) return;
		page = r;
		state = "ready";
		landAutomation(r);
	} catch {
		if (g !== gen || pid !== p) return;
		// What was read stays; only a first read shows the error.
		if (!page) state = "error";
	}
	render();
}

/** «Ver 20 más»: twenty more of what was read; past it, the next page first. */
async function showMore(): Promise<void> {
	if (!page || loadingMore) return;
	if (page.log.length < logShown + LOG_STEP && page.nextBefore) await loadMore();
	logShown += LOG_STEP;
	render();
	// The last rows took the button away: the focus stays in the record, not on <body>.
	if (!moreBtn.isConnected && document.activeElement === document.body)
		logHead.focus({ preventScroll: true });
}

async function loadMore(): Promise<void> {
	const p = pid;
	const before = page?.nextBefore;
	if (!p || !before || loadingMore) return;
	loadingMore = true;
	render();
	try {
		const r = await acpAutomation(p, before);
		if (pid !== p || !page) return;
		const known = new Set(page.log.map((w) => w.id));
		page = {
			...page,
			log: [...page.log, ...r.log.filter((w) => !known.has(w.id))],
			nextBefore: r.nextBefore,
		};
	} catch {
		showToast("No se pudo cargar más del registro.", true);
	} finally {
		loadingMore = false;
		render();
	}
}

watchAcpEvents((ev: AcpLiveEvent) => {
	if (!pid) return;
	if (ev.type === "open" && !ev.initial) void load();
	else if (ev.type === "automation" && ev.projectId === pid && page) {
		page = { ...page, automation: ev.automation, repo: ev.repo, deploy: ev.deploy, read: ev.read };
		render();
	} else if (ev.type === "automation-access" && ev.projectId === pid && page) {
		landAccess({
			projectId: ev.projectId,
			testedAt: ev.testedAt,
			items: ev.items,
			failedAt: ev.failedAt,
			testing: ev.testing,
		});
	} else if (ev.type === "wait" && ev.projectId === pid && page) {
		landWait(ev.wait);
	} else if (ev.type === "automation-stop" && page) {
		// Every open page changes without reading again (B1).
		const by = ev.stopped ? page.stop.by : null;
		page = { ...page, stop: { stopped: ev.stopped, since: ev.since, by } };
		render();
	}
});

/** A wait as its frame or an answer left it: open, or in the record when it closed undelivered. */
function landWait(w: ExternalWait): void {
	if (!page || w.projectId !== page.projectId) return;
	const open = page.open.filter((x) => x.id !== w.id);
	const log = page.log.filter((x) => x.id !== w.id);
	page = {
		...page,
		open: w.state === "open" ? upsertWait(open, w) : open,
		log: w.state !== "open" && w.delivery !== "delivered" ? upsertWait(log, w) : log,
	};
	render();
}

// ── Rendering ───────────────────────────────────────────────────────────────

export function renderAutomation(): void {
	render();
}

function render(): void {
	if (!pid) return;
	if (state === "loading" && !page) {
		syncChildren(body, [stateBox("loading", "Cargando…")]);
		syncChildren(waitsBody, [stateBox("loading", "Cargando…")]);
		return;
	}
	if (!page) {
		const failed = (what: string) =>
			stateBox(
				"error",
				{ title: `No se pudo cargar ${what}`, text: "Probá de nuevo en un momento." },
				retryButton(() => {
					state = "loading";
					render();
					void load();
				}),
			);
		syncChildren(body, [failed("la automatización")]);
		syncChildren(waitsBody, [failed("las esperas")]);
		return;
	}
	const p = page;
	const nowMs = Date.now();
	renderRepo(p, nowMs);
	renderModes(p);
	const words: WaitProject = {
		automation: p.automation,
		readState: p.read.state,
		readReason: p.read.reason,
	};
	openHead.textContent = `Esperas abiertas (${p.open.length})`;
	const parts: HTMLElement[] = [];
	parts.push(renderStop(p));
	renderDeploy(p);
	parts.push(repoBox, renderAccess(p, nowMs), modeSet);
	parts.push(renderContinuation(p.continuation));
	parts.push(deploySet);
	syncChildren(body, parts);
	const waits: HTMLElement[] = [openHead];
	if (p.open.length) {
		syncChildren(
			openList,
			p.open.map((w) => waitRow(w, words, nowMs, false)),
		);
		waits.push(openList);
	} else waits.push(el("p", "pset-empty", "Ninguna espera abierta."));
	waits.push(logHead);
	if (p.log.length) {
		syncChildren(
			logList,
			p.log.slice(0, logShown).map((w) => waitRow(w, words, nowMs, true)),
		);
		waits.push(logList);
		const left = p.log.length - logShown;
		if (left > 0 || p.nextBefore) {
			moreBtn.disabled = loadingMore;
			// The last read rows say how many there are; a page still to read says 20.
			moreBtn.textContent = loadingMore
				? "Cargando…"
				: `Ver ${p.nextBefore ? LOG_STEP : Math.min(left, LOG_STEP)} más`;
			waits.push(moreBtn);
		}
	} else waits.push(el("p", "pset-empty", "Nada registrado en los últimos 30 días."));
	syncChildren(waitsBody, waits);
}

function renderRepo(p: AutomationPage, nowMs: number): void {
	repoBtn.textContent = p.repo ? "Cambiar" : "+ Definir repositorio";
	repoBtn.setAttribute(
		"aria-label",
		p.repo ? `Cambiar el repositorio ${p.repo}` : "Definir el repositorio",
	);
	repoBtn.disabled = saving;
	repoValue.textContent = p.repo ?? "";
	if (editing) syncChildren(repoLine, [repoForm.el]);
	else syncChildren(repoLine, [p.repo ? repoValue : repoNone, repoBtn]);
	if (!p.repo) {
		syncChildren(readRow, []);
		return;
	}
	const r = readLine(p, p.open.length, nowMs);
	readEl.className = `chip bare tone-${r.tone}`;
	if (readEl.textContent !== r.text) readEl.textContent = r.text;
	const noToken =
		p.automation !== "off" &&
		p.open.length > 0 &&
		p.read.state === "unreadable" &&
		p.read.reason === "no-token";
	syncChildren(readRow, noToken ? [readEl, tokenLink] : [readEl]);
}

function renderModes(p: AutomationPage): void {
	for (const m of MODES) {
		const r = radios.get(m.id);
		if (!r) continue;
		r.input.checked = (choosing ?? p.automation) === m.id;
		const noRepo = m.id !== "off" && !p.repo;
		// With the stop on, the radios keep the chosen mode; «Activa» says it delivers nothing.
		const stopped = m.id === "active" && !noRepo && p.stop.stopped;
		const why = noRepo
			? "Definí el repositorio primero."
			: stopped
				? "Detenida para todo el servidor: no entrega hasta que se reanude."
				: "";
		r.input.disabled = saving || noRepo;
		r.why.textContent = why;
		r.why.hidden = !why;
		r.why.classList.toggle("tone-warn", stopped);
	}
}

function renderContinuation(c: ContinuationInfo): HTMLElement {
	const limit = continuationLimit(c);
	for (const m of CONT_MODES) {
		const r = contRadios.get(m.id);
		if (!r) continue;
		const chosen = (contChoosing ?? c.mode) === m.id;
		r.input.checked = chosen;
		r.input.disabled = saving;
		// The limit only under the chosen row, in its tone: the person chose it, it holds less.
		const why = chosen && m.id !== "off" ? limit : null;
		r.why.textContent = why ?? "";
		r.why.hidden = !why;
		r.why.classList.toggle("tone-warn", Boolean(why));
	}
	// «24 h» never broken between the number and its unit (a no-break space).
	contCap.textContent = `Hasta ${c.dailyCap} por agente en las últimas ${c.windowHours}\u00a0h; las que pasan el tope quedan en Pendientes.`;
	const usage = continuationUsage(c);
	contUsage.textContent = usage ?? "";
	contUsage.hidden = !usage;
	return contSet;
}

function renderAccess(p: AutomationPage, nowMs: number): HTMLElement {
	if (!p.repo) {
		syncChildren(accessBox, [accessLabel, accessNoRepo]);
		return accessBox;
	}
	const a = p.access;
	const testing = a.testing || probingHere;
	const rows = accessRows(a, p.deploy?.source === "github");
	const sum = accessSummary({ ...a, testing }, rows, nowMs);
	accessSum.className = `chip bare tone-${sum.tone}`;
	if (accessSum.textContent !== sum.text) accessSum.textContent = sum.text;
	probeBtn.disabled = testing;
	probeBtn.setAttribute("aria-busy", String(testing));
	syncChildren(
		accessList,
		rows.map((i) => {
			const st = accessState(i);
			const li = el("li", "pset-auto-access-row");
			const line = el("div", "pset-auto-access-line");
			line.append(
				el("span", "pset-auto-access-name", accessName(i)),
				el("span", `chip bare tone-${st.tone}`, st.word),
			);
			li.append(line);
			if (st.help) li.append(el("p", "pset-help", st.help));
			return li;
		}),
	);
	// All available: folded (less to read); anything missing or never tested: open.
	const fold = a.testedAt !== null && accessCount(rows).all;
	if (fold) {
		syncChildren(accessFold, [accessFoldSum, accessList]);
		syncChildren(accessBox, [accessLabel, accessHead, accessFold, accessLive]);
	} else syncChildren(accessBox, [accessLabel, accessHead, accessList, accessLive]);
	return accessBox;
}

/** A diagnosis arrived (frame or answer): a finished test is announced, by hand or by itself. */
function landAccess(a: NonNullable<AutomationPage["access"]>): void {
	if (!page) return;
	const was = page.access;
	page = { ...page, access: a };
	if (!a.testing && (a.testedAt !== was?.testedAt || a.failedAt !== was?.failedAt)) {
		accessLive.textContent =
			a.failedAt && (!a.testedAt || a.failedAt > a.testedAt)
				? "No se pudo probar el acceso: GitHub no respondió."
				: accessAnnouncement(accessRows(a, page.deploy?.source === "github"));
	}
	render();
}

async function probe(): Promise<void> {
	const p = pid;
	if (!p || !page || probingHere) return;
	probingHere = true;
	render();
	try {
		const r = await acpProbeAccess(p);
		if (pid === p) landAccess(r);
	} catch (err) {
		if (pid !== p || !page) return;
		const e = err as { status?: number };
		// No answer from us at all: the same line as GitHub not answering (the block says it).
		landAccess({
			...page.access,
			failedAt: new Date().toISOString(),
			testing: false,
		});
		if (e.status !== undefined && e.status !== 502 && e.status !== 503)
			showToast(`No se pudo probar el acceso (${e.status}).`, true);
	} finally {
		probingHere = false;
		render();
	}
}

function deployOf(p: AutomationPage): DeployChoice {
	return p.deploy?.source ?? "none";
}

function renderDeploy(p: AutomationPage): void {
	for (const d of DEPLOYS) {
		const r = deployRadios.get(d.id);
		if (!r) continue;
		r.input.checked = (deployChoosing ?? deployOf(p)) === d.id;
		const noRepo = d.id !== "none" && !p.repo;
		r.input.disabled = saving || noRepo;
		r.why.textContent = noRepo ? "Definí el repositorio primero." : "";
		r.why.hidden = !noRepo;
	}
	deployEnvBtn.disabled = saving;
	if (deployEditing) syncChildren(deployEnvLine, [deployForm.el]);
	else if (p.deploy?.source === "github" && p.deploy.env) {
		deployEnvValue.textContent = p.deploy.env;
		deployEnvSaved.textContent = "Environment:";
		syncChildren(deployEnvLine, [deployEnvSaved, deployEnvValue, deployEnvBtn]);
	} else syncChildren(deployEnvLine, []);
}

/** Rows kept while what they show does not change (focus on their buttons survives). */
const rowEls = new Map<string, { sig: string; li: HTMLLIElement }>();
/**
 * The rows whose «Detalle» is open (#337), by row key: kept apart from the
 * row's signature, so a row redrawn with new data keeps it open; in memory
 * only (a reload closes it).
 */
const detailOpen = new Set<string>();
/**
 * A continuation in the record (ux-detalle §4.4): «@dev · seguir con #22 «…» ·
 * se cerró #21» and what became of it — delivered, observed, held or not sent
 * with the backend's why. Built only from the structured fields.
 */
function continuationRow(w: ExternalWait, nowMs: number): HTMLLIElement | null {
	const c = waitContinuation(w);
	if (!c) return null;
	const res = continuationResult(w);
	const key = `c${w.id}`;
	const sig = JSON.stringify([w.delivery, w.heldReason, w.deliveryNote, w.closedAt, c, w.agent]);
	const kept = rowEls.get(key);
	if (kept?.sig === sig) return kept.li;
	const li = el("li", "pset-row pset-wait");
	li.dataset.wait = String(w.id);
	const main = el("div", "pset-row-main");
	const what = [
		when(w.closedAt ?? w.createdAt, nowMs),
		...(w.agent ? [`@${w.agent}`] : []),
		continuationWhat(c),
		continuationWhy(c),
	];
	main.append(el("span", "pset-wait-what", what.join(" · ")), el("span", "pset-wait-sub", ""));
	(main.lastChild as HTMLElement).append(el("span", `chip bare tone-${res.tone}`, res.text));
	li.append(main);
	const go = goOf(w);
	if (go) {
		const acts = el("span", "pset-acts");
		acts.append(go);
		li.append(acts);
	}
	rowEls.set(key, { sig, li });
	return li;
}

function waitRow(w: ExternalWait, words: WaitProject, nowMs: number, past: boolean): HTMLLIElement {
	const cont = past ? continuationRow(w, nowMs) : null;
	if (cont) return cont;
	const s = waitState(w, words, nowMs);
	const repo = page?.repo ?? null;
	const out = past ? waitOutcome(w, repo) : null;
	// An open one says how long it waits and when it expires, last (a phone cuts there).
	const since = past ? "" : sinceText(w, nowMs);
	const due = past ? null : dueText(w, nowMs);
	const detail = waitDetail(w, repo);
	const sig = JSON.stringify([
		w.state,
		s,
		out,
		w.taskId,
		w.conversationId,
		w.context,
		w.closedAt,
		since,
		due,
		detail,
	]);
	const key = `${past ? "l" : "o"}${w.id}`;
	const kept = rowEls.get(key);
	if (kept?.sig === sig) return kept.li;
	const li = el("li", "pset-row pset-wait");
	li.dataset.wait = String(w.id);
	const main = el("div", "pset-row-main");
	const where = w.agent ? [`@${w.agent}`] : [];
	if (w.taskId !== null) where.push(`tarea #${w.taskId}`);
	if (w.context) where.push(`⎇ ${w.context}`);
	const chip = el("span", `chip bare tone-${s.tone}`, s.text);
	if (past) {
		// An expired one: the state line already says «venció» (no second time here).
		const top = [
			when(w.closedAt ?? w.createdAt, nowMs),
			waitWhat(w),
			...(out && w.state !== "expired" ? [out] : []),
		];
		main.append(el("span", "pset-wait-what", top.join(" · ")), el("span", "pset-wait-sub", ""));
		(main.lastChild as HTMLElement).append(chip, w.taskId !== null ? ` · tarea #${w.taskId}` : "");
	} else {
		// Each datum whole (nowrap): the line breaks only between them, and
		// the «·» goes with what follows it (a no-break space after it).
		const sub = el("span", "pset-wait-sub pset-wait-line pset-when");
		const parts = [...where, ...(since ? [since] : [])].map((text) =>
			el("span", "pset-wait-part", text),
		);
		if (due)
			parts.push(
				el(
					"span",
					due.soon ? "pset-wait-part pset-wait-due tone-warn" : "pset-wait-part pset-wait-due",
					due.text,
				),
			);
		for (const [i, part] of parts.entries()) sub.append(...(i ? [" ·\u00a0"] : []), part);
		main.append(el("span", "pset-wait-what", waitWhat(w)), chip, sub);
	}
	if (detail.length) main.append(...detailOf(key, detail));
	li.append(main);
	// [Tarea ›][⋯] move as one block (never the ⋯ alone on a row of its own).
	const acts = el("span", "pset-acts");
	const go = goOf(w);
	if (go) acts.append(go);
	if (!past) {
		const more = button(
			"⋯",
			"btn btn-icon pset-more",
			() => openWaitMenu(w, more, landWait),
			`Acciones de la espera: ${waitWhat(w)}`,
		);
		more.setAttribute("aria-haspopup", "menu");
		acts.append(more);
	}
	if (acts.childElementCount) li.append(acts);
	rowEls.set(key, { sig, li });
	return li;
}

/**
 * «Detalle ▾» and what it opens in place (#337): a `dl`, label and value.
 * A link-style control, as the chat's «Ver detalle».
 */
function detailOf(key: string, fields: DetailField[]): [HTMLButtonElement, HTMLElement] {
	const id = `pset-wait-detail-${key}`;
	const dl = el("dl", "pset-wait-detail");
	dl.id = id;
	for (const f of fields) {
		const dd = el("dd");
		for (const p of f.parts) {
			const tag = p.href ? "a" : p.mono ? "code" : "span";
			const part = el(tag, p.mono ? "pset-mono" : "", p.text);
			if (part instanceof HTMLAnchorElement && p.href) {
				part.href = p.href;
				part.target = "_blank";
				part.rel = "noopener noreferrer";
			}
			dd.append(part);
		}
		dl.append(el("dt", "", f.label), dd);
	}
	const btn = el("button", "acp-link pset-wait-btn");
	btn.type = "button";
	btn.setAttribute("aria-controls", id);
	const paint = (open: boolean) => {
		dl.hidden = !open;
		btn.setAttribute("aria-expanded", String(open));
		btn.replaceChildren(
			open ? "Ocultar detalle" : "Detalle",
			el("span", "acp-fold-mark", open ? " ▴" : " ▾"),
		);
		btn.lastElementChild?.setAttribute("aria-hidden", "true");
	};
	btn.addEventListener("click", () => {
		const open = !detailOpen.has(key);
		if (open) detailOpen.add(key);
		else detailOpen.delete(key);
		paint(open);
	});
	paint(detailOpen.has(key));
	return [btn, dl];
}

/** «Tarea ›», else «Tema ›», else nothing: a link (CMP-2), the inbox's «Abrir tablero ›». */
function goOf(w: ExternalWait): HTMLButtonElement | null {
	const p = w.projectId;
	if (w.taskId !== null) {
		const taskId = w.taskId;
		const b = button("Tarea ›", "acp-inbox-link pset-go", () =>
			navigateProject({ projectId: p, page: "tasks", taskId }),
		);
		b.setAttribute("aria-label", `Abrir la tarea #${taskId}`);
		return b;
	}
	if (w.conversationId) {
		const conversationId = w.conversationId;
		const b = button("Tema ›", "acp-inbox-link pset-go", () =>
			navigateProject({ projectId: p, page: "conversation", conversationId }),
		);
		b.setAttribute("aria-label", "Abrir el tema donde se declaró");
		return b;
	}
	return null;
}

function renderStop(p: AutomationPage): HTMLElement {
	const { stop } = p;
	const n = p.activeProjects;
	const line = stop.stopped
		? {
				text: `detenida${stop.since ? ` desde ${clock(stop.since)}` : ""}: no se entrega nada; se sigue leyendo y registrando`,
				tone: "warn",
			}
		: n > 0
			? { text: `activa en ${n === 1 ? "1 proyecto" : `${n} proyectos`}`, tone: "ok" }
			: { text: "ningún proyecto activo", tone: "off" };
	stopChip.className = `chip bare tone-${line.tone}`;
	if (stopChip.textContent !== line.text) stopChip.textContent = line.text;
	stopBtn.textContent = stop.stopped ? "Reanudar" : "Detener todo";
	stopBtn.disabled = stopping;
	syncChildren(stopRow, isAdmin() ? [stopMain, stopActs] : [stopMain]);
	return stopRow;
}

/** No dialog either way: stopping is the safe direction, and resuming delivers nothing that waited. */
async function toggleStop(): Promise<void> {
	if (!page || stopping) return;
	const stop = !page.stop.stopped;
	stopping = true;
	render();
	try {
		const r = await setAutomationStop(stop);
		if (page) page = { ...page, stop: r.stop, activeProjects: r.activeProjects };
		showToast(stop ? "Automatización detenida en todo el servidor" : "Automatización reanudada");
	} catch (err) {
		const e = err as { status?: number };
		showToast(
			e.status === undefined
				? "No se pudo conectar. Volvé a intentar."
				: `No se pudo ${stop ? "detener" : "reanudar"} la automatización (${e.status}).`,
			true,
		);
	} finally {
		stopping = false;
		render();
		stopBtn.focus({ preventScroll: true });
	}
}

// ── Repo ────────────────────────────────────────────────────────────────────

function openRepo(): void {
	if (saving || !page) return;
	editing = true;
	repoForm.input.value = page.repo ?? "";
	setRepoError(null);
	render();
	repoForm.input.focus();
}

function closeRepo(focus = true): void {
	editing = false;
	setRepoError(null);
	render();
	if (focus) repoBtn.focus();
}

async function saveRepo(): Promise<void> {
	const p = pid;
	const before = page;
	if (!p || !before || saving) return;
	const repo = repoForm.input.value.trim();
	const problem = repoProblem(repo);
	setRepoError(problem);
	if (problem) return repoForm.input.focus();
	if (repo === before.repo) return closeRepo();
	const n = before.open.length;
	if (before.repo && n) {
		const ok = await confirmDialog({
			title: "¿Cambiar el repositorio?",
			message: `${n === 1 ? "La espera abierta es" : `Las ${n} esperas abiertas son`} del repositorio anterior y se ${n === 1 ? "cancela" : "cancelan"}.`,
			confirmLabel: "Cambiar",
			cancelLabel: "Cancelar",
		}).catch(() => false);
		if (!ok || pid !== p) return;
	}
	saving = true;
	repoForm.save.disabled = true;
	repoForm.cancel.disabled = true;
	repoForm.input.readOnly = true;
	try {
		const r = await acpSetAutomation(p, { repo });
		if (pid !== p) return;
		page = r;
		landAutomation(r);
		editing = false;
		showToast(`Repositorio: ${r.repo}.`);
	} catch (err) {
		if (pid !== p) return;
		const e = err as { status?: number; code?: string };
		if (e.code === "invalid-repo") setRepoError(repoProblem(""));
		else
			showToast(
				e.status === undefined
					? "No se pudo conectar. Volvé a intentar."
					: `No se pudo guardar el repositorio (${e.code ?? e.status}).`,
				true,
			);
	} finally {
		saving = false;
		repoForm.save.disabled = false;
		repoForm.cancel.disabled = false;
		repoForm.input.readOnly = false;
		render();
		if (!editing && pid === p) repoBtn.focus();
	}
}

// ── Deploy ──────────────────────────────────────────────────────────────────

function setDeployError(text: string | null): void {
	deployErr.textContent = text ?? "";
	deployErr.hidden = !text;
	if (text) deploySet.setAttribute("aria-describedby", deployErr.id);
	else deploySet.removeAttribute("aria-describedby");
}

function focusDeployRadio(): void {
	const id = page ? deployOf(page) : "none";
	deployRadios.get(id)?.input.focus({ preventScroll: true });
}

async function chooseDeploy(id: DeployChoice): Promise<void> {
	if (!page || saving) return;
	setDeployError(null);
	if (id === "github") return openDeployEnv();
	deployEditing = false;
	if (id === deployOf(page)) {
		deployChoosing = null;
		return render();
	}
	await saveDeploy(
		{ deploySource: id === "none" ? null : id },
		id === "none" ? "No configurado" : "Este servidor",
	);
}

function openDeployEnv(): void {
	if (saving || !page) return;
	deployChoosing = "github";
	deployEditing = true;
	deployForm.input.value = page.deploy?.env ?? "";
	setDeployEnvError(null);
	render();
	deployForm.input.focus();
}

function closeDeployEnv(): void {
	deployEditing = false;
	deployChoosing = null;
	setDeployEnvError(null);
	render();
	// Back to what the server holds: its radio, or «Cambiar» when that is GitHub.
	if (page?.deploy?.source === "github") deployEnvBtn.focus();
	else focusDeployRadio();
}

async function saveDeployEnv(): Promise<void> {
	if (!page) return;
	const env = deployForm.input.value.trim();
	if (!env || env.length > 64) {
		setDeployEnvError("Escribí el nombre del environment (hasta 64 caracteres).");
		return deployForm.input.focus();
	}
	if (page.deploy?.source === "github" && page.deploy.env === env) return closeDeployEnv();
	await saveDeploy({ deploySource: "github", deployEnv: env }, `GitHub · ${env}`);
}

/** One PATCH; with open deploy waits it asks first, since the change cancels them (v49 trigger). */
async function saveDeploy(
	body: { deploySource: DeploySource | null; deployEnv?: string },
	label: string,
): Promise<void> {
	const p = pid;
	const before = page;
	if (!p || !before || saving) return;
	const n = before.open.filter((w) => w.kind === "deploy").length;
	if (n) {
		const ok = await confirmDialog({
			title: "¿Cambiar cómo se verifica un deploy?",
			message: `Se ${n === 1 ? "cancela 1 espera de deploy abierta" : `cancelan ${n} esperas de deploy abiertas`}.`,
			confirmLabel: `Cambiar y cancelar ${n === 1 ? "1 espera" : `${n} esperas`}`,
			cancelLabel: "Cancelar",
		}).catch(() => false);
		if (pid !== p) return;
		if (!ok) {
			if (body.deploySource !== "github") {
				deployChoosing = null;
				render();
				focusDeployRadio();
			} else deployForm.input.focus();
			return;
		}
	}
	saving = true;
	deployChoosing = body.deploySource ?? "none";
	deployForm.save.disabled = true;
	deployForm.cancel.disabled = true;
	deployForm.input.readOnly = true;
	render();
	let done = false;
	try {
		const r = await acpSetAutomation(p, body);
		if (pid !== p) return;
		page = r;
		landAutomation(r);
		done = true;
		deployEditing = false;
		showToast(`Deploy: ${label}.`);
	} catch (err) {
		if (pid !== p) return;
		const e = err as { status?: number; code?: string };
		const text =
			e.status === undefined
				? "No se pudo conectar. Volvé a intentar."
				: e.code === "bad-deploy-env"
					? "Escribí el nombre del environment (hasta 64 caracteres)."
					: `No se pudo guardar (${e.code ?? e.status}).`;
		if (deployEditing) setDeployEnvError(text);
		else setDeployError(text);
	} finally {
		saving = false;
		if (!deployEditing) deployChoosing = null;
		deployForm.save.disabled = false;
		deployForm.cancel.disabled = false;
		deployForm.input.readOnly = false;
		render();
		if (pid === p) {
			if (deployEditing) deployForm.input.focus();
			else if (done && page?.deploy?.source === "github") deployEnvBtn.focus();
			else focusDeployRadio();
		}
	}
}

// ── Continuity ──────────────────────────────────────────────────────────────

function setContError(text: string | null): void {
	contErr.textContent = text ?? "";
	contErr.hidden = !text;
	if (text) contSet.setAttribute("aria-describedby", contErr.id);
	else contSet.removeAttribute("aria-describedby");
}

/** No optimism (CMP-16): the radios show what the server holds once it answered. */
async function setContinuation(mode: AutomationMode): Promise<void> {
	const p = pid;
	if (!p || !page || saving || page.continuation.mode === mode) return;
	saving = true;
	contChoosing = mode;
	setContError(null);
	render();
	try {
		const r = await acpSetAutomation(p, { continuation: mode });
		if (pid !== p) return;
		page = r;
		landAutomation(r);
		showToast(`Continuidad: ${modeWord(r.continuation?.mode ?? mode)}`);
	} catch (err) {
		if (pid !== p) return;
		const e = err as { status?: number; code?: string };
		setContError(
			e.status === undefined
				? "No se pudo conectar. Volvé a intentar."
				: `No se pudo cambiar la continuidad (${e.code ?? e.status}).`,
		);
	} finally {
		saving = false;
		contChoosing = null;
		render();
		contRadios.get(page?.continuation?.mode ?? "off")?.input.focus({ preventScroll: true });
	}
}

// ── Mode ────────────────────────────────────────────────────────────────────

function setModeError(text: string | null): void {
	modeErr.textContent = text ?? "";
	modeErr.hidden = !text;
	if (text) modeSet.setAttribute("aria-describedby", modeErr.id);
	else modeSet.removeAttribute("aria-describedby");
}

async function setMode(mode: AutomationMode): Promise<void> {
	const p = pid;
	if (!p || !page || saving || page.automation === mode) return;
	saving = true;
	choosing = mode;
	setModeError(null);
	render();
	try {
		const r = await acpSetAutomation(p, { automation: mode });
		if (pid !== p) return;
		page = r;
		landAutomation(r);
		showToast(
			`Automatización: ${r.automation === "off" ? "apagada" : r.automation === "observe" ? "observando" : "activa"}`,
		);
	} catch (err) {
		if (pid !== p) return;
		const e = err as { status?: number; code?: string };
		setModeError(
			e.status === undefined
				? "No se pudo conectar. Volvé a intentar."
				: `No se pudo cambiar el estado (${e.code ?? e.status}).`,
		);
	} finally {
		saving = false;
		choosing = null;
		// The radios show what the server holds (the previous one after a failure).
		render();
		radios.get(page?.automation ?? "off")?.input.focus({ preventScroll: true });
	}
}
