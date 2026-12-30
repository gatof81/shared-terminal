// overviewView.ts — Resumen (#148, r4-design §2): what waits for the person,
// what each agent is doing, grouped by project, and — for an admin — a line
// and a section about the server. «Now», live: no period, no metrics.
//
// Where it shows (O-1):
//   - wide, `#/` with no session open: in the empty area (`#empty-state`),
//     with no address of its own;
//   - `#/overview`, on a phone (the sidebar's first row, «Resumen») and wide
//     with a session open: a page OVER the session (`#overview-view`), like
//     a project's — the terminal keeps its box (visibility, never display),
//     no resize, no socket.
// One element, moved between the two hosts.
//
// Four blocks, each with its own read and its own states, so one failing
// leaves the others on screen:
//   1. the server line (`/admin/stats`, admin only — DEC-14);
//   2. «Te espera»: Pendientes' count (acpInboxStore.ts, no read of its own);
//   3. the agents by project: `/acp/agents` (the tab's shared list,
//      acpStatusFeed.ts), `/acp/works`, and one `/tasks/summary` per project;
//   4. «Estado del servidor» (the same `/admin/stats` read).
// After the first read, only `/ws/acp` frames (PRF-3): agents, Pendientes
// and tasks follow without a re-read of the page. The agents' list keeps
// the tab's 30-s period (acpStatusFeed.ts): Resumen is the wide screen's idle
// state, so it does not ask for the rail's 15 s. The server's numbers are
// NOT live: read on showing and with ↻ (the admin routes have their own
// rate limit), with their time at the foot.
//
// The projects' order is fixed when Resumen is shown (PRF-5): what waits
// first, then where an agent works or has a queue, then the rest. A frame
// changes a row, never the order; a project new since then goes last.

import { openInbox } from "./acpInbox.js";
import { inboxNow, inboxReadFailed, onInbox, refreshInbox } from "./acpInboxStore.js";
import { subscribeAcp } from "./acpLive.js";
import { agentHue, agentInitial, type TeamState, teamState } from "./acpModel.js";
import {
	acpAgentsList,
	onAcpAgentsRead,
	readAcpAgents,
	requestAcpAgentsRead,
} from "./acpStatusFeed.js";
import { openAdminModal } from "./admin.js";
import {
	type AcpAgentInfo,
	type AcpGoal,
	type AcpTaskSummary,
	type AcpWork,
	type AdminStats,
	acpGoals,
	acpTaskSummary,
	acpWorks,
	fetchAdminStats,
	isAdmin,
} from "./api.js";
import { clockTime, formatBytes, formatCpuCores, libraryDate, relativeDate } from "./format.js";
import { goalBudgetText, goalProgressText } from "./goalBalance.js";
import { isManagerAgent } from "./personalSpace.js";
import { type ExposedPort, onPorts, openLink, portsOf, sessionPorts } from "./previewPorts.js";
import { projectName, projects, projectsLoaded } from "./projectDirectory.js";
import { topicTitle } from "./projectRail.js";
import { pillText, projectSignals } from "./projectSignals.js";
import { resumeCard } from "./recentsView.js";
import {
	claimHomeForOverview,
	isHomeAddress,
	isOverviewAddress,
	metricsHash,
	navigateMetrics,
	navigateProject,
	onAddressWrite,
	overviewPushedFromHome,
	projectRouteHash,
	pushHome,
	pushSessionAddress,
	routeHash,
} from "./router.js";
import { diskLow, memHigh, SERVER_MEM_BYTES } from "./serverHealth.js";
import { sessions } from "./sessionState.js";
import { setTitlePage } from "./tabTitle.js";
import { summaryText } from "./taskModel.js";
import { button, el, retryButton, stateBox, syncChildren } from "./ui.js";
import { decisionsText, goalDecisions, inboxWaits, toSeeText } from "./waitsModel.js";

const LIVE_DEBOUNCE_MS = 600;

const host = document.getElementById("overview-view");
const emptyState = document.getElementById("empty-state");
const terminalArea = document.getElementById("terminal-area");
const phoneMq = typeof window !== "undefined" ? window.matchMedia?.("(max-width: 768px)") : null;

// ── Elements ────────────────────────────────────────────────────────────────

const pageEl = el("div", "ov-page");
const head = el("div", "ov-head");
const title = el("h1", "ov-title", "Resumen");
title.tabIndex = -1;
const serverLine = el("p", "ov-server-line");
head.append(title, serverLine);
const resumeSlot = el("div", "ov-resume");
resumeSlot.append(resumeCard);
// The count's line: reserved, so the agents below never jump when it lands.
const waitsEl = el("div", "ov-waits");
waitsEl.setAttribute("role", "status");
// «Objetivos abiertos» (I-16 §5.2): one line per open goal, under the decisions.
const goalsSec = el("section", "ov-section ov-goals");
const goalsHead = el("h2", "ov-section-title", "Objetivos abiertos");
goalsHead.id = "ov-goals-title";
goalsSec.setAttribute("aria-labelledby", goalsHead.id);
const goalsList = el("ul", "ov-rows ov-goal-rows");
const goalsMore = el("button", "ov-link ov-goals-more");
goalsMore.type = "button";
goalsMore.addEventListener("click", () => {
	goalsAll = !goalsAll;
	paint();
});
goalsSec.append(goalsHead, goalsList, goalsMore);
goalsSec.hidden = true;
const agentsSec = el("section", "ov-section ov-agents");
const agentsHead = el("h2", "ov-section-title", "Agentes");
agentsHead.id = "ov-agents-title";
agentsSec.setAttribute("aria-labelledby", agentsHead.id);
const agentsBody = el("div", "ov-agents-body");
agentsSec.append(agentsHead, agentsBody);
const serverSec = el("section", "ov-section ov-server");
const serverHead = el("h2", "ov-section-title", "Estado del servidor");
serverHead.id = "ov-server";
serverHead.tabIndex = -1;
serverSec.setAttribute("aria-labelledby", serverHead.id);
const serverBody = el("div", "ov-server-body");
const serverFoot = el("p", "ov-foot");
serverSec.append(serverHead, serverBody, serverFoot);
pageEl.append(head, resumeSlot, waitsEl, goalsSec, agentsSec, serverSec);

// A phone's header row (in `#header-project`, like a project page's): ‹ back
// to the home (the list) and the page's name.
const phoneHead = el("div", "pv-header ov-phone-head");
const back = el("button", "btn btn-icon ps-back", "‹");
back.type = "button";
back.setAttribute("aria-label", "Volver a la lista");
back.title = "Volver a la lista";
back.addEventListener("click", () => goHome());
phoneHead.append(back, el("span", "pv-title", "Resumen"));

// ── State ───────────────────────────────────────────────────────────────────

let active = false; // signed in + app shown
let where: "page" | "empty" | null = null;
let gen = 0;
let unsubscribe: (() => void) | null = null;
let offAgents: (() => void) | null = null;
let offInbox: (() => void) | null = null;
let offPorts: (() => void) | null = null;
/** The first read of the agents' list failed (the feed retries in the background). */
let agentsFailed = false;
let works: AcpWork[] = [];
const summaries = new Map<string, AcpTaskSummary | "error">();
/** The open goals; null until read — and while the backend has no such read, it stays null: no section. */
let goals: { goals: AcpGoal[]; total: number } | null = null;
/** «Ver los N objetivos» pressed: every goal read, not only the first five. */
let goalsAll = false;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** The projects' order, fixed when Resumen is shown (PRF-5). */
let order: string[] = [];
type ServerRead =
	| { kind: "loading"; prev: AdminStats | null; at: Date | null }
	| { kind: "ok"; stats: AdminStats; at: Date }
	| { kind: "error"; prev: AdminStats | null; at: Date | null; detail: string };
let server: ServerRead = { kind: "loading", prev: null, at: null };

// ── Where it shows ──────────────────────────────────────────────────────────

/** `#empty-state` is on screen: no session is open (sessionCore.updateToolbar). */
function noSessionOpen(): boolean {
	return emptyState !== null && emptyState.style.display !== "none";
}

function sync(): void {
	const next: typeof where = !active
		? null
		: isOverviewAddress()
			? "page"
			: !phoneMq?.matches && isHomeAddress() && noSessionOpen()
				? "empty"
				: null;
	if (next === where) {
		if (next === "page") placeHead();
		return;
	}
	const was = where;
	where = next;
	if (next === null) {
		hidePage();
		stopFollowing();
		return;
	}
	if (next === "page") showPage();
	else {
		hidePage();
		emptyState?.classList.add("ov-in-empty");
		if (emptyState && pageEl.parentElement !== emptyState) emptyState.replaceChildren(pageEl);
	}
	if (was === null) startFollowing();
	paint();
}

function showPage(): void {
	if (!host) return;
	if (pageEl.parentElement !== host) host.replaceChildren(pageEl);
	host.hidden = false;
	document.body.classList.add("overview-on");
	placeHead();
	setTitlePage("Resumen");
	// Keystrokes must not keep going to a terminal the page now covers.
	const focused = document.activeElement;
	if (focused instanceof HTMLElement && terminalArea?.contains(focused) && !host.contains(focused))
		focused.blur();
	requestAnimationFrame(() => {
		if (where === "page" && title.offsetParent) title.focus({ preventScroll: true });
	});
}

function hidePage(): void {
	if (!document.body.classList.contains("overview-on")) return;
	document.body.classList.remove("overview-on");
	if (host) host.hidden = true;
	phoneHead.remove();
	const slot = document.getElementById("header-project");
	if (slot && slot.childElementCount === 0) slot.hidden = true;
	setTitlePage(null);
}

/** A phone's head goes in the app's header, in the session bar's place. */
function placeHead(): void {
	const slot = document.getElementById("header-project");
	if (!slot) return;
	if (phoneMq?.matches) {
		if (slot.firstChild !== phoneHead || slot.childNodes.length !== 1)
			slot.replaceChildren(phoneHead);
		slot.hidden = false;
	} else if (phoneHead.parentElement === slot) {
		phoneHead.remove();
		slot.hidden = true;
	}
}

/**
 * ‹ on a phone: the home (the list). Back to the entry Resumen was opened
 * from when that was the home, so the browser's Back does not land on it
 * again; else a new entry for the home.
 */
function goHome(): void {
	if (overviewPushedFromHome() && history.length > 1) history.back();
	else pushHome();
}

// ── Following ───────────────────────────────────────────────────────────────

function startFollowing(): void {
	gen++;
	order = [];
	summaries.clear();
	goalsAll = false;
	agentsFailed = false;
	offAgents = onAcpAgentsRead(() => {
		agentsFailed = false;
		paint();
	});
	offInbox = onInbox(() => paint());
	offPorts = onPorts(() => paint());
	// The socket's first signal makes the first load; a reconnect, a new one.
	let first = true;
	unsubscribe = subscribeAcp((ev) => {
		switch (ev.type) {
			case "open":
				if (first) first = false;
				else {
					requestAcpAgentsRead(0);
					soon("works", 0);
					soon("goals", 0);
					for (const p of projects()) soon(`t:${p.projectId}`, 0);
				}
				return;
			case "message": {
				const m = ev.message;
				// A run that starts, ends or queues changes an agent's word.
				requestAcpAgentsRead(LIVE_DEBOUNCE_MS);
				if (m.context) soon("works");
				return;
			}
			case "question":
			case "agents":
				requestAcpAgentsRead(LIVE_DEBOUNCE_MS);
				return;
			case "task":
				if (ev.task.projectId) soon(`t:${ev.task.projectId}`);
				soon("goals");
				return;
			default:
				return;
		}
	});
	if (!acpAgentsList()) void firstAgentsRead(gen);
	void loadWorks(gen);
	void loadGoals(gen);
	for (const p of projects()) void loadSummary(p.projectId, gen);
	readServer();
}

function stopFollowing(): void {
	gen++;
	unsubscribe?.();
	unsubscribe = null;
	offAgents?.();
	offAgents = null;
	offInbox?.();
	offInbox = null;
	offPorts?.();
	offPorts = null;
	for (const t of timers.values()) clearTimeout(t);
	timers.clear();
}

async function firstAgentsRead(g: number): Promise<void> {
	await readAcpAgents();
	if (g !== gen) return;
	agentsFailed = acpAgentsList() === null;
	paint();
}

function soon(what: string, delay = LIVE_DEBOUNCE_MS): void {
	const pending = timers.get(what);
	if (pending) {
		if (delay > 0) return;
		clearTimeout(pending);
	}
	const g = gen;
	timers.set(
		what,
		setTimeout(() => {
			timers.delete(what);
			if (g !== gen) return;
			if (what === "works") void loadWorks(g);
			else if (what === "goals") void loadGoals(g);
			else if (what.startsWith("t:")) void loadSummary(what.slice(2), g);
		}, delay),
	);
}

async function loadWorks(g: number): Promise<void> {
	try {
		const all = await acpWorks();
		if (g !== gen) return;
		works = all;
		paint();
	} catch {
		/* keep: a row without its work says less, nothing wrong */
	}
}

async function loadGoals(g: number): Promise<void> {
	try {
		const r = await acpGoals();
		if (g !== gen) return;
		goals = r;
		paint();
	} catch {
		/* keep what was read; never read, no section (a backend without the read says nothing) */
	}
}

async function loadSummary(pid: string, g: number): Promise<void> {
	try {
		const s = await acpTaskSummary(pid);
		if (g !== gen) return;
		summaries.set(pid, s);
	} catch {
		// A re-read that fails keeps the counts already shown.
		if (g !== gen) return;
		if (!summaries.has(pid) || summaries.get(pid) === "error") summaries.set(pid, "error");
	}
	paint();
}

function readServer(): void {
	if (!isAdmin()) return;
	const g = gen;
	const prev = server.kind === "ok" ? server.stats : server.prev;
	const at = server.at;
	server = { kind: "loading", prev, at };
	paint();
	fetchAdminStats().then(
		(stats) => {
			if (g !== gen) return;
			server = { kind: "ok", stats, at: new Date() };
			paint();
		},
		(err: unknown) => {
			if (g !== gen) return;
			server = { kind: "error", prev, at, detail: err instanceof Error ? err.message : "" };
			paint();
		},
	);
}

// ── Painting ────────────────────────────────────────────────────────────────

let paintQueued = false;
function paint(): void {
	if (paintQueued || where === null) return;
	paintQueued = true;
	requestAnimationFrame(() => {
		paintQueued = false;
		if (where === null) return;
		paintServerLine();
		resumeSlot.hidden = where === "page" && phoneMq?.matches === true;
		paintWaits();
		paintGoals();
		paintAgents();
		paintServer();
	});
}

/** «el 3 dic 18:04 (hace 22 h)» */
function since(iso: string): string {
	const date = libraryDate(iso);
	return date ? `el ${date} (${relativeDate(iso)})` : relativeDate(iso);
}

function paintServerLine(): void {
	if (!isAdmin()) {
		serverLine.hidden = true;
		return;
	}
	const stats = server.kind === "ok" ? server.stats : server.prev;
	// Loading with nothing read: not drawn (no false zeros, STA-6).
	if (!stats) {
		if (server.kind === "error") {
			serverLine.hidden = false;
			serverLine.replaceChildren(
				"No se pudo leer el estado del servidor. ",
				button("Reintentar", "btn sm", () => readServer()),
			);
		} else serverLine.hidden = true;
		return;
	}
	// Read: the facts are said once, in «Estado del servidor» below (Estudio
	// II); the line above is only for what needs saying — a failed read, or a
	// deploy's claim pause (#526 §6.3: a line, no band — it does not hold the view).
	const until = stats.claimPause ? new Date(stats.claimPause.until) : null;
	if (until && !Number.isNaN(until.getTime())) {
		serverLine.hidden = false;
		serverLine.replaceChildren(
			`Pausa por deploy hasta ${clockTime(until)}: no empieza nada nuevo; lo que corre termina.`,
		);
		return;
	}
	serverLine.hidden = true;
}

function paintWaits(): void {
	const box = inboxNow();
	if (!box) {
		waitsEl.className = "ov-waits";
		if (inboxReadFailed()) {
			waitsEl.replaceChildren(
				el("span", "ov-waits-text", "No se pudo leer Pendientes. "),
				button("Reintentar", "btn sm", () => refreshInbox(0)),
			);
		} else waitsEl.replaceChildren();
		return;
	}
	// The badge's rule (waitsModel, I-15): decisions, and apart what is only to see.
	const { decisions: n, toSee } = inboxWaits(box);
	if (n === 0 && toSee === 0) {
		waitsEl.className = "ov-waits is-none";
		waitsEl.replaceChildren(el("span", "ov-waits-text", "Nada te espera."));
		return;
	}
	const where = new Set<string>();
	for (const q of box.action.questions) if (q.project_id) where.add(q.project_id);
	for (const m of box.action.interrupted) if (m.project_id) where.add(m.project_id);
	for (const t of box.tasksAwaiting ?? []) if (t.count > 0) where.add(t.projectId);
	for (const b of box.budgets ?? []) where.add(b.projectId);
	const inProjects = n > 0 && where.size > 1 ? ` en ${where.size} proyectos` : "";
	const see = toSee ? ` · ${toSeeText(toSee)}` : "";
	waitsEl.className = n > 0 ? "ov-waits is-some" : "ov-waits";
	const open = el("a", "ov-link ov-waits-open", "Abrir Pendientes ›");
	open.href = "#/overview";
	open.addEventListener("click", (e) => {
		e.preventDefault();
		openInbox(open);
	});
	const text = el("span", "ov-waits-text");
	if (n > 0)
		text.append(
			el("strong", undefined, decisionsText(n)),
			`${n === 1 ? " te espera" : " te esperan"}${inProjects}${see}`,
		);
	else text.append(`Nada que decidir${see}`);
	const pill = el("span", "psig-pill psig-waits", pillText(n));
	pill.setAttribute("aria-hidden", "true");
	waitsEl.replaceChildren(...(n > 0 ? [pill] : []), text, open);
}

const GOALS_SHOWN = 5;

function paintGoals(): void {
	const list = goals?.goals ?? [];
	goalsSec.hidden = list.length === 0;
	if (!list.length) return;
	const box = inboxNow();
	const shown = goalsAll ? list : list.slice(0, GOALS_SHOWN);
	syncChildren(
		goalsList,
		shown.map((g) => {
			const n = goalDecisions(g, box);
			const name = projectName(g.projectId) ?? "";
			return row(`goal:${g.id}`, [g, n, name], () => goalRow(g, n, name));
		}),
	);
	const total = Math.max(goals?.total ?? 0, list.length);
	goalsMore.hidden = total <= GOALS_SHOWN;
	goalsMore.textContent = goalsAll ? "Ver menos" : `Ver los ${total} objetivos`; // No «›»: it opens in place, it leads nowhere.
	goalsMore.setAttribute("aria-expanded", String(goalsAll));
}

/** «Etapa 7 · Shared-Terminal — 12 de 30 hechas · 240 de 300 pedidos · 2 decisiones ›» */
function goalRow(g: AcpGoal, decisions: number, project: string): HTMLElement {
	// Not `.ov-row`: on a wide screen that is the agents' grid (tools.css).
	const li = el("li", "ov-goal-row");
	const a = el("a", "ov-goal");
	a.href = `#/projects/${encodeURIComponent(g.projectId)}/tasks/${g.id}`;
	const line1 = el("span", "ov-goal-head");
	line1.append(el("strong", "ov-goal-name", g.title));
	if (project) line1.append(el("span", "ov-goal-project", ` · ${project}`));
	const budget = goalBudgetText(g.budget);
	// Each figure on one line: a narrow screen breaks only between them.
	const part = (text: string, warn = false) =>
		el("span", warn ? "ov-goal-part tone-warn" : "ov-goal-part", text);
	const parts: HTMLElement[] = [];
	const progress = goalProgressText(g);
	if (progress) parts.push(part(progress));
	parts.push(part(budget.text, budget.warn));
	if (decisions > 0) parts.push(part(decisionsText(decisions)));
	const line2 = el("span", "ov-goal-facts");
	for (const [i, p] of parts.entries()) line2.append(...(i ? [" · ", p] : [p]));
	// A no-break space: «›» never starts a line of its own.
	line2.append("\u00a0›");
	a.append(line1, line2);
	// The whole line, the full name included (the head may end in an ellipsis).
	const said = parts.map((p) => p.textContent);
	a.setAttribute("aria-label", `${g.title}${project ? ` · ${project}` : ""} — ${said.join(" · ")}`);
	li.append(a);
	return li;
}

/** Rows kept across paints, rebuilt only when what they show changed (CMP-12). */
const rows = new Map<string, { sig: string; el: HTMLElement }>();
function row(key: string, sig: unknown, build: () => HTMLElement): HTMLElement {
	const s = JSON.stringify(sig);
	let r = rows.get(key);
	if (r?.sig !== s) {
		r = { sig: s, el: build() };
		rows.set(key, r);
	}
	return r.el;
}

/** The projects in the order fixed on entry; ones new since then go last. */
function orderedProjects(list: readonly AcpAgentInfo[]): string[] {
	const live = projects().map((p) => p.projectId);
	if (order.length === 0 && live.length > 0) {
		const rank = (pid: string) => {
			const sig = projectSignals(pid);
			if (sig.waits > 0) return 0;
			const busy = list.some(
				(a) =>
					a.projectId === pid &&
					((a.running?.length ?? 0) > 0 || (a.queue?.length ?? a.pending ?? 0) > 0),
			);
			return busy ? 1 : 2;
		};
		// Stable: the directory's own order inside each rank.
		order = live
			.map((pid, i) => ({ pid, i, r: rank(pid) }))
			.sort((a, b) => a.r - b.r || a.i - b.i)
			.map((x) => x.pid);
	}
	const known = new Set(live);
	const kept = order.filter((pid) => known.has(pid));
	for (const pid of live) if (!kept.includes(pid)) kept.push(pid);
	order = kept;
	return kept;
}

function paintAgents(): void {
	// The Manager is no project's agent nor a loose one: it has its own row (ux-manager §11.1).
	const list = acpAgentsList()?.filter((a) => !isManagerAgent(a.name)) ?? null;
	if (!list || !projectsLoaded()) {
		syncChildren(agentsBody, [
			agentsFailed
				? row("err", 0, () => {
						const box = stateBox(
							"error",
							{ title: "No se pudieron leer los agentes", text: "Probá de nuevo en un momento." },
							retryButton(() => {
								agentsFailed = false;
								paint();
								void firstAgentsRead(gen);
							}),
						);
						return box;
					})
				: row("loading", 0, () => stateBox("loading", "Cargando agentes…")),
		]);
		return;
	}
	if (list.length === 0) {
		syncChildren(agentsBody, [
			row("empty", 0, () =>
				stateBox(
					"empty",
					"Todavía no hay agentes.",
					button("Sesión nueva", "btn sm primary", () =>
						document.getElementById("new-session-btn")?.click(),
					),
				),
			),
		]);
		return;
	}
	const live = new Set(projects().map((p) => p.projectId));
	const groups: HTMLElement[] = [];
	for (const pid of orderedProjects(list)) {
		const team = list.filter((a) => a.projectId === pid);
		groups.push(projectGroup(pid, team));
	}
	const loose = list.filter((a) => !a.projectId || !live.has(a.projectId));
	if (loose.length > 0) groups.push(looseGroup(loose));
	syncChildren(agentsBody, groups);
}

function projectGroup(pid: string, team: readonly AcpAgentInfo[]): HTMLElement {
	const name = projectName(pid) ?? "Proyecto";
	const waits = projectSignals(pid).waits;
	const summary = summaries.get(pid);
	const g = row(`g:${pid}`, 0, () => {
		const sec = el("section", "ov-group");
		sec.dataset.projectId = pid;
		const h = el("div", "ov-group-head");
		const titleId = `ov-p-${pid}`;
		const t = el("h3", "ov-group-title");
		t.id = titleId;
		sec.setAttribute("aria-labelledby", titleId);
		const pill = el("span", "psig-pill psig-waits ov-group-pill");
		const tasks = el("span", "ov-group-tasks");
		const open = el("a", "ov-link ov-group-open", "Abrir ›");
		open.href = projectRouteHash({ projectId: pid });
		open.addEventListener("click", (e) => {
			if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
			e.preventDefault();
			navigateProject({ projectId: pid });
		});
		const metrics = el("a", "ov-link", "Métricas ›");
		const mr = { period: "7d" as const, project: pid };
		metrics.href = metricsHash(mr);
		metrics.setAttribute("aria-label", `Métricas de ${projectName(pid) ?? "el proyecto"}`);
		metrics.addEventListener("click", (e) => {
			if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
			e.preventDefault();
			navigateMetrics(mr);
		});
		const links = el("span", "ov-group-links");
		links.append(metrics, open);
		h.append(t, pill, tasks, links);
		const ul = el("ul", "ov-rows");
		sec.append(h, ul);
		return sec;
	});
	const t = g.querySelector<HTMLElement>(".ov-group-title")!;
	t.textContent = name;
	t.title = name;
	const pill = g.querySelector<HTMLElement>(".ov-group-pill")!;
	pill.hidden = waits === 0;
	pill.textContent = waits > 0 ? pillText(waits) : "";
	pill.title = waits > 0 ? `${waits} ${waits === 1 ? "te espera" : "te esperan"}` : "";
	const open = g.querySelector<HTMLElement>(".ov-group-open")!;
	open.setAttribute("aria-label", `Abrir ${name}`);
	paintTasks(g.querySelector<HTMLElement>(".ov-group-tasks")!, pid, summary);
	const ul = g.querySelector<HTMLElement>(".ov-rows")!;
	syncChildren(
		ul,
		team.length > 0
			? team.map((a) => agentRow(a, pid))
			: [row(`none:${pid}`, 0, () => el("li", "ov-note", "Sin agentes en este proyecto."))],
	);
	return g;
}

function paintTasks(into: HTMLElement, pid: string, s: AcpTaskSummary | "error" | undefined): void {
	const key = s === undefined ? "" : s === "error" ? "error" : JSON.stringify(s);
	if (into.dataset.sig === key) return;
	into.dataset.sig = key;
	into.className = "ov-group-tasks";
	if (s === undefined) {
		// Loading: not drawn (its place kept, PRF-5).
		into.replaceChildren();
		return;
	}
	if (s === "error") {
		into.replaceChildren(
			"Tareas: no se pudieron leer · ",
			button("Reintentar", "btn sm", () => {
				summaries.delete(pid);
				paint();
				void loadSummary(pid, gen);
			}),
		);
		return;
	}
	// What waits is the header's pill (DEC-7): the line stays muted.
	const text = summaryText(s);
	into.replaceChildren(s.open === 0 ? text : `Tareas: ${text}`);
}

function looseGroup(loose: readonly AcpAgentInfo[]): HTMLElement {
	const g = row("g:~loose", 0, () => {
		const sec = el("section", "ov-group");
		const h = el("div", "ov-group-head");
		const t = el("h3", "ov-group-title", "Agentes sin proyecto");
		t.id = "ov-p-loose";
		sec.setAttribute("aria-labelledby", t.id);
		h.append(t);
		sec.append(h, el("ul", "ov-rows"));
		return sec;
	});
	syncChildren(
		g.querySelector<HTMLElement>(".ov-rows")!,
		loose.map((a) => agentRow(a, null)),
	);
	return g;
}

/** Whether `name` has an interrupted run the person has not reviewed (Pendientes). */
function interrupted(name: string): boolean {
	return inboxNow()?.action.interrupted.some((m) => m.to_id === name) ?? false;
}

function agentState(a: AcpAgentInfo): TeamState {
	const s = sessions.find((x) => x.sessionId === a.sessionId);
	return teamState(a, {
		here: null,
		// The rail's topics, when its project is the agent's; else «ocupado».
		titleOf: topicTitle,
		interrupted: interrupted(a.name),
		stopped: s !== undefined && s.status !== "running",
	});
}

/** The work it is in now: the one a run of it is in, else its newest active one. */
function workOf(a: AcpAgentInfo): AcpWork | null {
	const mine = works.filter((w) => w.agent === a.name && w.state === "active");
	const running = new Set((a.runningIn ?? []).map((r) => r.work).filter(Boolean));
	return mine.find((w) => running.has(w.id)) ?? mine[mine.length - 1] ?? null;
}

/** The work's first port that opens (#149): «↗» beside the work. */
function workPort(a: AcpAgentInfo, work: string | null): ExposedPort | null {
	if (!work) return null;
	const all = sessionPorts(a.sessionId);
	if (!all) return null;
	const mine = works.filter((w) => w.agent === a.name);
	return portsOf(all, mine, work).find((p) => p.url !== null) ?? null;
}

function agentRow(a: AcpAgentInfo, pid: string | null): HTMLElement {
	const st = agentState(a);
	const max = a.maxConcurrency ?? 1;
	const now = a.running?.length ?? 0;
	const work = workOf(a)?.id ?? null;
	const port = workPort(a, work);
	return row(`a:${a.name}`, [a.name, a.sessionId, pid, st, now, max, work, port], () => {
		const li = el("li", "ov-row");
		li.style.setProperty("--acp-hue", String(agentHue(a.name)));
		// The agent's Terminal: in Herramientas when it has a project (as its
		// Equipo row), else its session.
		const link = el("a", "ov-agent");
		link.dataset.agent = a.name;
		if (pid) {
			const route = {
				projectId: pid,
				page: "tools" as const,
				tools: { agent: a.name, work: null, tool: "terminal" as const, detail: null },
			};
			link.href = projectRouteHash(route);
			link.addEventListener("click", (e) => {
				if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
				e.preventDefault();
				navigateProject(route);
			});
		} else link.href = routeHash({ sessionId: a.sessionId, view: "terminal", detail: null });
		const face = el("span", "acp-avatar ov-face");
		face.dataset.initial = agentInitial(a.name);
		face.setAttribute("aria-hidden", "true");
		const name = el("span", "ov-name", `@${a.name}`);
		name.title = `@${a.name}`;
		// «a la vez», not «slots» (TYP-7); a phone says it too, beside the name.
		const slots = el("span", "ov-slots", `${now} de ${max}`);
		slots.append(el("span", "ov-slots-tail", " a la vez"));
		const state = el("span", `ov-state tone-${st.tone}`, st.short ?? st.label);
		state.title = st.label;
		// «mono» in the class too: the e2e captures keep monospace only for those (fixtures.ts).
		const ws = el("span", "ov-work ov-work-mono");
		if (work) {
			ws.textContent = work;
			ws.title = `Trabajo ${work}`;
		}
		// The name is the row's own words, in their order (A11Y-5): spaces
		// between the parts (a grid renders none), then what a tap does.
		// Two lines on a phone (who · capacity / state · work), each a box of
		// its own so a long state never widens the name's column; wide they
		// are `display: contents` and the subgrid places every part.
		const line1 = el("span", "ov-line ov-line1");
		line1.append(name, " ", slots);
		const line2 = el("span", "ov-line ov-line2");
		line2.append(state, " ", ws);
		link.append(
			face,
			line1,
			" ",
			line2,
			el("span", "visually-hidden", `${st.short ? ` (${st.label})` : ""} — abrir Terminal`),
		);
		li.append(link);
		// A sibling of the row's link (never a link inside a link).
		if (port && work) li.append(openLink(port, work, "↗"));
		return li;
	});
}

function paintServer(): void {
	if (!isAdmin()) {
		serverSec.hidden = true;
		return;
	}
	serverSec.hidden = false;
	const stats = server.kind === "ok" ? server.stats : server.prev;
	if (!stats) {
		if (server.kind === "error")
			serverBody.replaceChildren(
				stateBox(
					"error",
					{
						title: "No se pudo leer el estado del servidor",
						text: "Probá de nuevo en un momento.",
					},
					retryButton(() => readServer()),
				),
			);
		else serverBody.replaceChildren(el("p", "ov-note", "Leyendo…"));
	} else serverBody.replaceChildren(serverList(stats));
	serverBody.classList.toggle("is-stale", server.kind === "error" && stats !== null);
	const parts: Array<string | Node> = [];
	if (server.kind === "loading") parts.push("Leyendo…");
	else if (server.kind === "error" && stats) parts.push("Sin actualizar: no se pudo leer");
	else if (server.at) parts.push(`Leído a las ${clockTime(server.at)}`);
	const reread = el("button", "ov-link ov-reread", "↻ Volver a leer");
	reread.type = "button";
	reread.disabled = server.kind === "loading";
	reread.addEventListener("click", () => readServer());
	const admin = el("a", "ov-link", "Panel de administración ›");
	admin.href = "#/overview";
	admin.addEventListener("click", (e) => {
		e.preventDefault();
		openAdminModal(admin);
	});
	// Items, not running text: wide the «·» between them is CSS; on a phone
	// the time takes its line and the two actions the next (overview.css).
	const read = el("span", "ov-foot-read");
	read.append(...parts);
	const actions = el("span", "ov-foot-actions");
	actions.append(reread, admin);
	serverFoot.replaceChildren(...(parts.length ? [read] : []), actions);
}

/** «512 MiB», «4 GiB», «1,5 GiB»: the admin's unit, without trailing zeros, decimal comma. */
function bytes(b: number): string {
	return formatBytes(b)
		.replace(/\.0+ /, " ")
		.replace(/(\.\d*?)0+ /, "$1 ")
		.replace(".", ",")
		.replace(" ", "\u00a0");
}

const STATUS_WORDS: Array<[keyof AdminStats["sessions"]["byStatus"], string, string]> = [
	["running", "en marcha", "en marcha"],
	["stopped", "detenida", "detenidas"],
	["terminated", "terminada", "terminadas"],
	["failed", "fallida", "fallidas"],
];

function serverList(s: AdminStats): HTMLElement {
	const dl = el("dl", "ov-facts");
	const fact = (term: string, value: Node | string) => {
		const dt = el("dt", undefined, term);
		const dd = el("dd");
		dd.append(value);
		dl.append(dt, dd);
	};
	fact("Servidor", `responde · en marcha desde ${since(s.bootedAt)}`);
	const by = s.sessions.byStatus;
	const said = STATUS_WORDS.filter(([k]) => by[k] > 0).map(
		([k, one, many]) => `${by[k]} ${by[k] === 1 ? one : many}`,
	);
	if (said.length) fact("Sesiones", said.join(" · "));
	const r = s.resources;
	if (r && r.runningCount > 0 && r.totalCpuLimitNanos > 0 && r.totalMemLimitBytes > 0) {
		const cores = r.totalCpuLimitNanos / 1_000_000_000;
		const cpu = Math.round(r.totalCpuPercent / cores);
		const dd = el("span");
		dd.append(
			`CPU ${cpu}\u00a0% de ${formatCpuCores(cores)}\u00a0${cores === 1 ? "núcleo" : "núcleos"} · memoria ${bytes(r.totalMemBytes)} (límites: ${bytes(r.totalMemLimitBytes)}) `,
			el(
				"span",
				"ov-muted",
				r.statsAvailable < r.runningCount
					? `(de ${r.statsAvailable} de ${r.runningCount} sesiones en marcha)`
					: "(sesiones en marcha)",
			),
		);
		fact("Recursos", dd);
	}
	if (r && memHigh(r))
		fact(
			"Memoria",
			el(
				"span",
				"tone-warn",
				`Las sesiones usan ${bytes(r.totalMemBytes)}; el servidor tiene ${bytes(SERVER_MEM_BYTES)}.`,
			),
		);
	if (s.disk && diskLow(s.disk))
		fact(
			"Disco",
			el(
				"span",
				"tone-warn",
				`Quedan ${bytes(s.disk.freeBytes)} libres de ${bytes(s.disk.totalBytes)}.`,
			),
		);
	const wal = s.db.walBytes;
	if (wal !== undefined && wal > 64 * 1024 * 1024)
		fact(
			"Base de datos",
			el(
				"span",
				"tone-warn",
				`El registro de la base pesa ${bytes(wal)}: un checkpoint no se completó.`,
			),
		);
	return dl;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

let wired = false;
function wire(): void {
	if (wired) return;
	wired = true;
	onAddressWrite(sync);
	window.addEventListener("popstate", sync);
	window.addEventListener("hashchange", sync);
	phoneMq?.addEventListener?.("change", () => {
		sync();
		paint();
	});
	// A session opened or closed (sessionCore toggles the empty area inline).
	if (emptyState)
		new MutationObserver(() => sync()).observe(emptyState, {
			attributes: true,
			attributeFilter: ["style"],
		});
	// A link of Resumen in `#/`'s empty area: Back must find Resumen again.
	pageEl.addEventListener(
		"click",
		(e) => {
			if (where !== "empty") return;
			const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
			const href = a?.getAttribute("href") ?? "";
			if (href.startsWith("#/") && href !== "#/overview") claimHomeForOverview();
		},
		true,
	);
	// A state patched by a live event (acpRegistry.ts) or a session's status.
	window.addEventListener("st:acp-status", () => paint());
	window.addEventListener("st:acp-agents", () => paint());
	// A session row used while the page is up: the page gives way to the
	// session (Back returns to Resumen) — the active one's too, which would
	// not change the address on its own.
	document.getElementById("session-list")?.addEventListener(
		"click",
		(e) => {
			if (where !== "page") return;
			const t = e.target;
			if (!(t instanceof Element)) return;
			if (t.closest(".session-actions, a.project-row, .sgroup-head")) return;
			if (!t.closest(".session-item")) return;
			pushSessionAddress();
		},
		true,
	);
}

/** The app is shown for a signed-in account. */
export function startOverview(): void {
	wire();
	active = true;
	sync();
}

/** Logout: nothing of this account stays. */
export function resetOverview(): void {
	active = false;
	sync();
	works = [];
	summaries.clear();
	order = [];
	rows.clear();
	server = { kind: "loading", prev: null, at: null };
	agentsBody.replaceChildren();
	emptyState?.classList.remove("ov-in-empty");
}

/** Repaint after the projects' list changed (a rename, a new one). */
export function repaintOverview(): void {
	if (where === null) return;
	for (const p of projects()) if (!summaries.has(p.projectId)) void loadSummary(p.projectId, gen);
	paint();
}
