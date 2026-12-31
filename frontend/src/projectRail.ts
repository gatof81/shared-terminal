// projectRail.ts — the project's rail (3B F1, PROPUESTA §2): the project
// selector ▾ (Pendientes is the app header's icon, on every screen), the
// topics (Conversaciones: create; a topic with news in bold, #893 R-A §1),
// the task board (Tareas: one row with its counts, taskBoard.ts), the team with each agent's state in the seven fixed words (Equipo), the
// works (Trabajos: active ones; closed ones on demand), the Archive's entry
// and a foot with the settings. Its head: ‹ back to the main level, and the
// selector.
//
// One rail, for the project on screen: projectsView.ts places its two parts
// (`railHead`, `railBody`) in the sidebar on a wide screen, and on a phone
// the head in the app's header and the body as the project's own screen.
// Data: the project's topics, the agents, the works and the inbox over REST,
// kept current by /ws/acp (acpLive.ts: one socket for the tab), re-read
// debounced; while the socket is down, a slow poll.

import { inboxNow, onInbox } from "./acpInboxStore.js";
import { acpLiveUp, subscribeAcp } from "./acpLive.js";
import { agentHue, agentInitial, originRootOf, type TeamState, teamState } from "./acpModel.js";
import {
	acpAgentsList,
	acpAgentsReading,
	onAcpAgentsRead,
	requestAcpAgentsRead,
	watchAcpAgents,
} from "./acpStatusFeed.js";
import {
	type AcpAgentInfo,
	type AcpConversation,
	type AcpTaskSummary,
	type AcpWork,
	acpConversations,
	acpTaskSummary,
	acpWorks,
	type SkipReason,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { fileIcon } from "./fileIcons.js";
import { libraryDate, listTime } from "./format.js";
import {
	managerProjects,
	noProjectsNotice,
	onManagerInfo,
	readManagerInfo,
} from "./managerTopic.js";
import { isManagerAgent, isPersonalSpace, managerLabel, managerRef } from "./personalSpace.js";
import { type ExposedPort, onPorts, openLink, portsOf, sessionPorts } from "./previewPorts.js";
import { projectName, projects } from "./projectDirectory.js";
import { paintProjectSignals, pillText, projectSignals } from "./projectSignals.js";
import { offered, openRecent, recentItem } from "./recentsView.js";
import { pruneRecents } from "./recentTopics.js";
import {
	dismissRecreate,
	onRecreateChange,
	recreateAgents,
	recreateBlocked,
	recreateProgress,
} from "./recreateAgents.js";
import { planRecreate, progressTitle, type RecreateStep, stepWords } from "./recreateModel.js";
import {
	MANAGER_PAGES,
	type ManagerPage,
	navigateMetrics,
	navigateProject,
	projectRouteHash,
} from "./router.js";
import { sessions } from "./sessionState.js";
import { icon } from "./taskIcons.js";
import { el, syncChildren } from "./ui.js";
import { inboxWaits } from "./waitsModel.js";

const POLL_MS = 15_000;
const LIVE_DEBOUNCE_MS = 600;

/** What the rail asks of the page around it (projectsView.ts), to stay a leaf of it. */
export interface RailActions {
	newProject: () => void;
	renameProject: (pid: string) => void;
	/** «Ajustes del proyecto»: its page (`#/projects/<pid>/settings`). */
	projectSettings: (pid: string) => void;
	archiveProject: (pid: string) => void;
	newConversation: (pid: string) => void;
	newAgent: (pid: string, opener: HTMLElement) => void;
	/** ‹: out of the project, to the main level (the sidebar's tree). */
	home: (opener: HTMLElement) => void;
	settings: (opener: HTMLElement) => void;
	/** An Equipo row: its agent's Terminal in Herramientas. */
	openTerminal: (name: string) => void;
	/** An Equipo row's ⋯: Files · Git · its works · its settings (toolsView.ts). */
	agentMenu: (name: string, opener: HTMLElement) => void;
	/** A work's row: Herramientas on that work. */
	openWork: (work: AcpWork) => void;
	/** Conversaciones' ⋯ «Ordenar conversaciones…» (topicSort.ts). */
	sortConversations: (pid: string, opener: HTMLElement) => void;
	/** An archived topic's ⋯ «Eliminar definitivamente» (acpConversation.ts). */
	deleteTopic: (c: AcpConversation) => Promise<boolean>;
	/** A live topic's ⋯: the topic's one list of actions, its header's (acpConversation.ts). */
	topicMenu: (c: AcpConversation, opener: HTMLElement) => void;
}

let actions: RailActions | null = null;

export function configureRail(a: RailActions): void {
	actions = a;
}

// ── State ───────────────────────────────────────────────────────────────────

let pid: string | null = null;
/** The topic on screen («trabajando aquí»; its row is the current one). */
let here: string | null = null;
/** The Archive or the task board is on screen (its row is the current one). */
let page: RailPage | null = null;
/** A page of the rail's strip; the Manager's are its five (8B.1-b §2). */
export type RailPage = "archive" | "tasks" | "shared" | "saved" | "knowledge" | ManagerPage;
/** The rail on screen is the Manager's (its personal space): conversations only. */
let manager = false;
let gen = 0;
let convs: AcpConversation[] = [];
let convsRead: "loading" | "ok" | "error" = "loading";
let archived: AcpConversation[] | null = null;
let showArchived = false;
/** «Hace más de 7 días» unfolded (per showing of a project, not kept). */
let showOlder = false;
let agents: AcpAgentInfo[] = [];
let agentsRead = false;
let works: AcpWork[] = [];
let showClosed = false;
/** The board's counters (Tareas), as last read. */
let summary: AcpTaskSummary | null = null;
let unsubscribe: (() => void) | null = null;
/** Releases the 15 s agents period (acpStatusFeed.ts) while the rail is shown. */
let unwatch: (() => void) | null = null;
/** The first load of this subscription was made (by its first signal, acpLive.ts). */
let loadedSinceSub = false;
let poll: ReturnType<typeof setInterval> | null = null;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Re-reads that fell due while the tab was hidden: made once it shows. */
const dueOnShow = new Set<"convs" | "agents" | "works" | "tasks">();
const listeners: Array<() => void> = [];

/** Told after every change of what the rail knows (the topic's header uses it). */
export function onRailChange(fn: () => void): void {
	listeners.push(fn);
}

export function railAgents(): readonly AcpAgentInfo[] {
	return agents;
}

/** The shown project has no agent (true), has some (false), or its team is not read yet (null). */
export function railTeamEmpty(): boolean | null {
	if (!agentsRead || !pid) return null;
	return !agents.some((a) => a.projectId === pid);
}

/** Every work of the owner's agents, as last read (Herramientas' workspaces). */
export function railWorks(): readonly AcpWork[] {
	return works;
}

/** The shown project's live topics, most recently active first; null until read. */
export function railConversations(): readonly AcpConversation[] | null {
	return convsRead === "ok" ? convs : null;
}

/** The shown project has open tasks, as last read. */
export function railTasksOpen(): boolean {
	return (summary?.open ?? 0) > 0;
}

/** A topic of the shown project as its list says (live or archived), if known. */
export function railConversation(id: string): AcpConversation | null {
	return convs.find((c) => c.id === id) ?? archived?.find((c) => c.id === id) ?? null;
}

/** The project's topic titles, for «ocupado en «X»». */
export function topicTitle(id: string): string | null {
	return railConversation(id)?.title ?? null;
}

/** Whether `agent` has an interrupted run the person has not reviewed (Pendientes). */
function interrupted(agent: string): boolean {
	return inboxNow()?.action.interrupted.some((m) => m.to_id === agent) ?? false;
}
onInbox(() => {
	if (pid) render();
});

/** Whether an agent's session is known not to be running (`runner-down` says why with it). */
export function agentStopped(name: string): boolean {
	const sid = agents.find((a) => a.name === name)?.sessionId;
	const s = sid ? sessions.find((x) => x.sessionId === sid) : undefined;
	return s !== undefined && s.status !== "running";
}

/**
 * The Manager's word (ux-manager §8, §11.6): «esperando login» while its
 * model has no account, «detenido» while its session is stopped — both say
 * the message waits in line, not that writing is closed — else the words
 * every agent has. Null until the agents are read.
 */
export function managerState(): TeamState | null {
	const m = managerRef();
	const a = m ? agents.find((x) => x.name === m.name) : undefined;
	if (!a) return null;
	if (a.authRequired) return { label: "esperando login", tone: "warn" };
	if (agentStopped(a.name)) return { label: "detenido", tone: "idle" };
	return agentState(a);
}

/** An agent's state in the fixed words, as of now, with `here` the topic on screen. */
export function agentState(a: AcpAgentInfo): TeamState {
	return teamState(a, {
		here,
		titleOf: topicTitle,
		interrupted: interrupted(a.name),
		stopped: agentStopped(a.name),
		terminated: sessions.find((x) => x.sessionId === a.sessionId)?.status === "terminated",
	});
}

// ── Elements ────────────────────────────────────────────────────────────────

export const railHead = el("div", "rail-head");
export const railBody = el("nav", "rail-body");
railBody.setAttribute("aria-label", "Proyecto");

// ‹ (the same glyph as a topic's way back, `.ps-back`): the main level.
const back = el("button", "btn btn-icon rail-back", "‹");
back.type = "button";
back.setAttribute("aria-label", "Volver a proyectos");
back.title = "Volver a proyectos";
back.addEventListener("click", () => actions?.home(back));

const selector = el("button", "rail-project");
selector.type = "button";
selector.setAttribute("aria-haspopup", "menu");
selector.setAttribute("aria-expanded", "false");
const selectorName = el("span", "rail-project-name");
selector.append(selectorName, chevronDown());
selector.addEventListener("click", () => openSelector());

// The Manager's head (Etapa 8B): its avatar, its name and its word, no
// selector — its space is no project to switch from (ux-manager §11.1).
const mgrHead = el("div", "rail-manager");
const mgrFace = el("span", "acp-avatar rail-manager-face");
mgrFace.setAttribute("aria-hidden", "true");
const mgrName = el("h2", "rail-manager-name");
const mgrWord = el("span", "rail-manager-word");
const mgrText = el("div", "rail-manager-text");
mgrText.append(mgrName, mgrWord);
mgrHead.append(mgrFace, mgrText);
mgrHead.hidden = true;

railHead.append(back, selector, mgrHead);

/** The sidebar sections' chevron (`.sgroup-toggle`), pointing down. */
function chevronDown(): SVGSVGElement {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("rail-project-caret");
	const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
	path.setAttribute("d", "M4 6l4 4 4-4");
	svg.append(path);
	return svg;
}

/** A foldable heading's chevron (the sidebar's `.sgroup-toggle`). */
const CHEVRON = "M6 4l4 4-4 4";

// The project's pages (Tablero · Biblioteca / Guardados · Conocimiento): a
// 2×2 grid under the head, out of the scroll — they are places, not a list.
// Four in one row cut «Conocimiento» at 360 px and 125 % (ux-detalle §1.1).
// Only the Tablero carries a number: the project's decisions (STA-11, I-15).
const pagesNav = el("nav", "rail-pages");
pagesNav.setAttribute("aria-label", "Páginas del proyecto");
// The number is read as a word of the name («Tablero 1 te espera»): what
// shows stays inside what is said (label-content-name).
const boardPill = el("span", "psig-pill psig-waits rail-page-pill");
const boardWaits = el("span", "visually-hidden");
const boardLink = pageLink("tasks", "Tablero", icon("board"), "rail-board-row");
boardLink.append(" ", boardPill, boardWaits);
const libraryLink = pageLink("shared", "Biblioteca", fileIcon("clip"), "rail-library-row");
const savedLink = pageLink("saved", "Guardados", fileIcon("bookmark"), "rail-saved-row");
const knowledgeLink = pageLink("knowledge", "Conocimiento", fileIcon("book"), "rail-knowledge-row");
// The Manager's five pages (8B.1-b §2, ux-8b1b-detalle §1.1): the only ones
// its strip shows, and none of the project's. Without icons: three over two
// only fit at 288 px with the label alone.
const MANAGER_PAGE_WORD: Record<ManagerPage, string> = {
	profile: "Perfil",
	memory: "Memoria",
	notices: "Avisos",
	access: "Acceso",
	technical: "Técnico",
};
const managerLinks = MANAGER_PAGES.map(
	(to) => [pageLink(to, MANAGER_PAGE_WORD[to], null, `rail-mgr-${to}-row`), to] as const,
);
const PROJECT_PAGES = [boardLink, libraryLink, savedLink, knowledgeLink];
const MANAGER_LINKS = managerLinks.map(([a]) => a);
pagesNav.append(...PROJECT_PAGES);

function pageLink(
	to: "tasks" | "shared" | "saved" | "knowledge" | ManagerPage,
	label: string,
	face: Element | null,
	cls: string,
): HTMLAnchorElement {
	const a = el("a", `rail-page ${cls}`);
	if (face) {
		const f = el("span", "rail-page-icon");
		f.setAttribute("aria-hidden", "true");
		f.append(face);
		a.append(f);
	}
	a.append(el("span", "rail-page-label", label));
	a.addEventListener("click", (e) => {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || !pid) return;
		e.preventDefault();
		navigateProject({ projectId: pid, page: to });
	});
	return a;
}

const convHead = sectionHead("Conversaciones", null, "Conversación nueva", () => {
	if (pid) actions?.newConversation(pid);
});
// ⋯ before the +: «Ordenar conversaciones…» (archive, silence, read, delete in batch).
const convMore = el("button", "rail-add rail-head-more", "⋯");
convMore.type = "button";
convMore.title = "Más acciones de Conversaciones";
convMore.setAttribute("aria-label", "Más acciones de Conversaciones");
convMore.setAttribute("aria-haspopup", "menu");
convMore.addEventListener("click", () =>
	openActionMenu({
		title: "Conversaciones",
		opener: convMore,
		anchor: convMore,
		anchorAlign: "end",
		items: [{ id: "sort", label: "Ordenar conversaciones…" }],
		onPick: () => {
			if (pid) actions?.sortConversations(pid, convMore);
		},
	}),
);
convHead.head.querySelector(".rail-add")?.before(convMore);
const convList = el("ul", "rail-list rail-convs");
const convNote = el("p", "rail-note");
// The Manager with no project to read (ux-manager §8): said under its list,
// which is the whole screen on a phone; wide, its empty page says it
// (manager.css shows this one only on a phone).
const mgrNoProjects = el("div", "rail-mgr-noprojects");
let mgrNoProjectsFor = "";
onManagerInfo(() => {
	if (pid && manager) render();
});
// «Hace más de 7 días (N)»: what has been quiet a week folds at the end.
const olderToggle = el("button", "rail-more rail-older", "");
olderToggle.type = "button";
olderToggle.addEventListener("click", () => {
	showOlder = !showOlder;
	render();
});

const teamHead = sectionHead("Equipo", "team", "Sesión nueva con agente", () => {
	if (pid) actions?.newAgent(pid, teamHead.head.querySelector(".rail-add")!);
});
const teamList = el("ul", "rail-list rail-team");
const teamNote = el("p", "rail-note");
// «Recrear los agentes…» (#1654, the project's menu): its progress shows under
// the team while the chain runs and stays, with how it ended, until dismissed.
const recreateBox = el("div", "rail-recreate");
recreateBox.setAttribute("role", "status");
const recreateTitle = el("p", "rail-recreate-title");
const recreateList = el("ul", "rail-recreate-list");
const recreateDismiss = el("button", "rail-more rail-recreate-dismiss", "Ocultar");
recreateDismiss.type = "button";
recreateDismiss.addEventListener("click", () => dismissRecreate());
recreateBox.append(recreateTitle, recreateList, recreateDismiss);
onRecreateChange(() => {
	if (pid) render();
});

/** The shown project's team, in the Equipo's order (the Manager is no one's). */
function projectTeam(p: string): AcpAgentInfo[] {
	return agents.filter((a) => a.projectId === p);
}

/** Why «Recrear los agentes…» is off for project `p`, in words, or null. */
function recreateAllBlocked(p: string): string | null {
	const busy = recreateBlocked();
	if (busy) return `No se puede ahora: ${busy}.`;
	const team = projectTeam(p);
	if (team.length === 0) return "No hay agentes en este proyecto.";
	const plan = planRecreate(team, (sid) => sessions.find((s) => s.sessionId === sid)?.status);
	if (plan.go.length > 0) return null;
	return `Ningún agente se puede recrear ahora: ${plan.skip.map((s) => `@${s.agent} ${s.reason}`).join("; ")}.`;
}

/** Recreate the agent `name` of the shown project (its ⋯, toolsView.ts). */
export function recreateAgent(name: string): void {
	const p = pid;
	if (!p) return;
	const one = () => projectTeam(p).find((a) => a.name === name) ?? null;
	const a = one();
	if (a) void recreateAgents(p, [a], one);
}

function recreateStepRow(s: RecreateStep): HTMLElement {
	const tone =
		s.state === "failed"
			? "err"
			: s.state === "done"
				? "ok"
				: s.state === "running"
					? "busy"
					: "idle";
	const li = el("li", `rail-recreate-step tone-${tone}`);
	li.dataset.agent = s.agent;
	li.dataset.state = s.state;
	li.append(
		el("span", "rail-recreate-name", `@${s.agent}`),
		" ",
		el("span", "rail-recreate-words", stepWords(s)),
	);
	return li;
}

function paintRecreate(p: string): void {
	const pr = recreateProgress();
	const mine = pr && pr.projectId === p ? pr : null;
	recreateBox.hidden = mine === null;
	if (!mine) return;
	recreateTitle.textContent = progressTitle(mine.steps);
	recreateList.replaceChildren(...mine.steps.map(recreateStepRow));
	recreateDismiss.hidden = mine.running;
}

const worksHead = sectionHead("Trabajos", "works");
const worksList = el("ul", "rail-list rail-works");
const worksNote = el("p", "rail-note");
const closedToggle = el("button", "rail-more", "Ver cerrados");
closedToggle.type = "button";
closedToggle.addEventListener("click", () => {
	showClosed = !showClosed;
	render();
});

// Archivo: the archived topics (on demand) and what was written before topics.
const archiveHead = sectionHead("Archivo", "archive");
const archivedToggle = el("button", "rail-more rail-archived-toggle", "Conversaciones archivadas");
archivedToggle.type = "button";
archivedToggle.addEventListener("click", () => {
	showArchived = !showArchived;
	if (showArchived && pid) void loadArchived(pid, gen);
	render();
});
const archivedList = el("ul", "rail-list rail-archived");
const archiveList = el("ul", "rail-list rail-archive");

// The account's way in: wide, the sidebar's own account foot is hidden
// while the rail is up.
const foot = el("div", "rail-foot");
// «Cuenta»: the account's menu (the project's own settings are a page, from the selector).
const settingsBtn = el("button", "rail-foot-btn", "Cuenta");
settingsBtn.type = "button";
settingsBtn.addEventListener("click", () => actions?.settings(settingsBtn));
// The Manager's screen on a phone: «+ Conversación nueva» in the thumb's
// zone (ux-manager §1, MOB-3); its section's + says the same wide.
// In the foot only on the Manager's rail (a project's foot is «Cuenta» alone).
const footNew = el("button", "btn primary rail-foot-new", "+ Conversación nueva");
footNew.type = "button";
footNew.addEventListener("click", () => {
	if (pid) actions?.newConversation(pid);
});
foot.append(settingsBtn);

// Placed first on a phone while the project has no agent (rail.css): adding
// one is then the only next step.
const teamSection = section(teamHead, teamList, teamNote, recreateBox);
teamSection.classList.add("rail-section-team");

const worksSection = section(worksHead, worksList, worksNote, closedToggle);

const convSection = section(convHead, convList, convNote, mgrNoProjects, olderToggle);
const archiveSection = section(archiveHead, archivedToggle, archivedList, archiveList);
const scroll = el("div", "rail-scroll");
scroll.append(convSection, teamSection, worksSection, archiveSection);
railBody.append(pagesNav, scroll, foot);

// ── Folding (the sidebar's sections' shape, TYP-6) ─────────────────────────

type FoldKey = "team" | "works" | "archive";
/** Per browser, for every project (like the sidebar's `st.sidebarCollapsed`). */
const FOLD_KEY = "st.railFolded";
/** Folded until opened: Trabajos and Archivo (Equipo is open). */
const FOLD_DEFAULT: Record<FoldKey, boolean> = { team: false, works: true, archive: true };
let folds: Partial<Record<FoldKey, boolean>> | null = null;

function folded(k: FoldKey): boolean {
	if (!folds) {
		folds = {};
		try {
			const raw: unknown = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}");
			if (raw && typeof raw === "object")
				for (const key of Object.keys(FOLD_DEFAULT) as FoldKey[]) {
					const v = (raw as Record<string, unknown>)[`~rail-${key}`];
					if (typeof v === "boolean") folds[key] = v;
				}
		} catch {
			// Unreadable storage: the defaults.
		}
	}
	return folds[k] ?? FOLD_DEFAULT[k];
}

function setFolded(k: FoldKey, on: boolean): void {
	folded(k);
	folds![k] = on;
	try {
		const out: Record<string, boolean> = {};
		for (const [key, v] of Object.entries(folds!)) out[`~rail-${key}`] = v;
		localStorage.setItem(FOLD_KEY, JSON.stringify(out));
	} catch {
		// Not kept: the choice holds until the page is reloaded.
	}
}

/** Logout: the next person on this browser starts with the defaults. */
function forgetFolds(): void {
	folds = null;
	try {
		localStorage.removeItem(FOLD_KEY);
	} catch {
		// Nothing was stored then.
	}
}

interface SectionHead {
	head: HTMLElement;
	title: string;
	fold: FoldKey | null;
	/** What a folded heading says after its name (in --c-muted, or its tone). */
	sum: HTMLElement;
	toggle: HTMLButtonElement | null;
}

function section(h: SectionHead, ...parts: HTMLElement[]): HTMLElement {
	const s = el("section", "rail-section sgroup");
	const id = `rail-${h.fold ?? h.title.toLowerCase()}`;
	const h2 = h.head.querySelector("h2")!;
	h2.id = id;
	s.setAttribute("aria-labelledby", id);
	const body = el("div", "rail-section-body");
	body.id = `${id}-body`;
	body.append(...parts);
	h.toggle?.setAttribute("aria-controls", body.id);
	s.append(h.head, body);
	return s;
}

function sectionHead(
	title: string,
	fold: FoldKey | null,
	add?: string,
	onAdd?: () => void,
): SectionHead {
	const head = el("div", "sgroup-head rail-section-head");
	let toggle: HTMLButtonElement | null = null;
	if (fold) {
		toggle = el("button", "sgroup-toggle");
		toggle.type = "button";
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("viewBox", "0 0 16 16");
		svg.setAttribute("aria-hidden", "true");
		const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
		path.setAttribute("d", CHEVRON);
		svg.append(path);
		toggle.append(svg);
		toggle.addEventListener("click", () => {
			setFolded(fold, !folded(fold));
			render();
		});
		head.append(toggle);
		// The whole heading folds it, as the sidebar's: the chevron is the Tab
		// stop, the heading the bigger target.
		head.addEventListener("click", (e) => {
			if ((e.target as Element).closest("button")) return;
			toggle!.click();
		});
		head.classList.add("is-foldable");
	}
	const h2 = el("h2", "rail-section-title");
	const sum = el("span", "rail-section-sum");
	h2.append(el("span", "rail-section-name", title), sum);
	head.append(h2);
	if (add && onAdd) {
		const b = el("button", "rail-add", "+");
		b.type = "button";
		b.title = add;
		b.setAttribute("aria-label", add);
		b.addEventListener("click", onAdd);
		head.append(b);
	}
	return { head, title, fold, sum, toggle };
}

/** A section's fold and its heading's words, as of now. */
function paintFold(h: SectionHead, sum: string, tone = ""): void {
	const on = h.fold ? folded(h.fold) : false;
	h.head.parentElement?.classList.toggle("collapsed", on);
	const body = h.head.nextElementSibling as HTMLElement | null;
	if (body) body.hidden = on;
	if (h.toggle) {
		h.toggle.setAttribute("aria-expanded", String(!on));
		h.toggle.setAttribute(
			"aria-label",
			`${on ? "Desplegar" : "Plegar"} ${h.title}${sum ? `, ${sum}` : ""}`,
		);
	}
	h.sum.textContent = sum;
	h.sum.className = `rail-section-sum${tone ? ` tone-${tone}` : ""}`;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/** Shows the rail of project `projectId`, with topic `topic` (or another page) on screen. */
export function showRail(
	projectId: string,
	topic: string | null,
	on: RailPage | null = null,
): void {
	const changed = projectId !== pid;
	here = topic;
	page = on;
	manager = isPersonalSpace(projectId);
	if (manager && changed) void readManagerInfo();
	if (changed) {
		gen++;
		pid = projectId;
		convs = [];
		convsRead = "loading";
		archived = null;
		showArchived = false;
		showOlder = false;
		showClosed = false;
		summary = null;
		for (const t of timers.values()) clearTimeout(t);
		timers.clear();
		dueOnShow.clear();
	}
	// Agents' state is not all pushed (runner liveness, queues): the shared
	// list is read every 15 s while a rail is shown (acpStatusFeed.ts).
	if (!unwatch) unwatch = watchAcpAgents();
	if (!agentsRead) takeAgents(acpAgentsList());
	if (!unsubscribe) {
		// The socket's first signal (open, down, or slow after ~1 s without a
		// hello) makes the first load: one per showing when the socket is quick.
		loadedSinceSub = false;
		unsubscribe = subscribeAcp((ev) => onLive(ev));
		// Everything else is polled only while the socket is down (a first
		// connection that hangs included).
		poll = setInterval(() => {
			if (!document.hidden && !acpLiveUp()) reloadAll(true);
		}, POLL_MS);
	} else if (changed) reloadAll(false);
	render();
}

/** Off screen: stop following (what it knows stays for a quick return). */
export function hideRail(): void {
	unsubscribe?.();
	unsubscribe = null;
	unwatch?.();
	unwatch = null;
	dueOnShow.clear();
	if (poll) clearInterval(poll);
	poll = null;
}

/** Logout: nothing of this account stays. */
export function resetRail(): void {
	hideRail();
	gen++;
	pid = null;
	here = null;
	page = null;
	summary = null;
	convs = [];
	convsRead = "loading";
	archived = null;
	agents = [];
	agentsRead = false;
	works = [];
	forgetFolds();
	for (const t of timers.values()) clearTimeout(t);
	timers.clear();
	railHead.remove();
	railBody.remove();
}

/** The project list changed (a rename): the selector says the new name. */
export function repaintRail(): void {
	if (pid) render();
}

/** Read the project's topics again now (after a create / rename / archive here). */
export function reloadConversations(): Promise<void> {
	if (!pid) return Promise.resolve();
	const p = loadConvs(pid, gen);
	if (showArchived) void loadArchived(pid, gen);
	return p;
}

/** A topic as a write just answered it: shown at once, the list re-read after. */
export function patchConversation(c: AcpConversation): void {
	if (c.projectId !== pid) return;
	if (c.archivedAt) {
		convs = convs.filter((x) => x.id !== c.id);
		if (archived) archived = [c, ...archived.filter((x) => x.id !== c.id)];
	} else convs = [c, ...convs.filter((x) => x.id !== c.id)].sort(byActivity);
	recentsFollow(c.projectId);
	render();
}

/** The ⋯'s deletion: then the focus goes to the next archived row, or the toggle. */
async function deleteFromRail(c: AcpConversation): Promise<void> {
	const list = archived ?? [];
	const i = list.findIndex((x) => x.id === c.id);
	const next = list[i + 1] ?? list[i - 1] ?? null;
	if (!(await actions?.deleteTopic(c))) return;
	const row = next
		? document.querySelector<HTMLElement>(`.rail-conv[data-conversation="${next.id}"]`)
		: null;
	(row ?? archivedToggle).focus();
}

/** A topic deleted for good: off both lists at once. */
export function dropConversation(id: string): void {
	convs = convs.filter((x) => x.id !== id);
	if (archived) archived = archived.filter((x) => x.id !== id);
	render();
}

/**
 * «Seguir…» / «Recientes» (recentTopics.ts) follow the project's live topics
 * as soon as they are known — not on the next paint, which a switch of
 * project could overtake: an archived or deleted one leaves them, a renamed
 * one is named anew. The topic on screen stays (a new one may not be listed yet).
 */
function recentsFollow(p: string): void {
	if (convsRead === "ok") pruneRecents({ pid: p, live: convs, keep: here });
}

/**
 * `agents`: the agents' list too. It is the tab's, kept by its period
 * (acpStatusFeed.ts): a first load or another project takes the list
 * already read (or the read on its way); after an outage it is read again.
 */
function reloadAll(agents: boolean): void {
	if (!pid) return;
	loadedSinceSub = true;
	soon("convs", 0);
	if (agents || !(acpAgentsList() || acpAgentsReading())) soon("agents", 0);
	soon("works", 0);
	soon("tasks", 0);
}

function soon(what: "convs" | "agents" | "works" | "tasks", delay = LIVE_DEBOUNCE_MS): void {
	if (!pid) return;
	// One read of the tab's shared list, for every view that asks meanwhile.
	if (what === "agents") {
		requestAcpAgentsRead(delay);
		return;
	}
	const pending = timers.get(what);
	if (pending) {
		if (delay > 0) return;
		clearTimeout(pending);
	}
	const p = pid;
	const g = gen;
	timers.set(
		what,
		setTimeout(() => {
			timers.delete(what);
			if (g !== gen) return;
			// Hidden: nothing on screen to keep current; read once when it shows.
			if (document.hidden) {
				dueOnShow.add(what);
				return;
			}
			if (what === "convs") {
				void loadConvs(p, g);
				if (showArchived) void loadArchived(p, g);
			} else if (what === "tasks") void loadSummary(p, g);
			else void loadWorks(g);
		}, delay),
	);
}

if (typeof document !== "undefined")
	document.addEventListener("visibilitychange", () => {
		if (document.hidden || !unsubscribe) return;
		for (const what of dueOnShow) soon(what, 0);
		dueOnShow.clear();
	});

async function loadConvs(p: string, g: number): Promise<void> {
	try {
		const list = await acpConversations(p);
		if (g !== gen) return;
		convs = list;
		convsRead = "ok";
		recentsFollow(p);
	} catch {
		if (g !== gen) return;
		// A re-read that fails keeps the list already shown.
		if (convsRead !== "ok") convsRead = "error";
	}
	render();
}

async function loadArchived(p: string, g: number): Promise<void> {
	try {
		const list = await acpConversations(p, true);
		if (g === gen) archived = list;
	} catch {
		if (g === gen && archived === null) archived = [];
	}
	if (g === gen) render();
}

/** `name` is an agent of the project on screen, as last read. */
function isTeam(name: string): boolean {
	return agents.some((a) => a.name === name && a.projectId === pid);
}

/** A read of the tab's agents list landed (whoever asked for it). */
function takeAgents(all: AcpAgentInfo[] | null): void {
	if (!all) return;
	agents = all;
	agentsRead = true;
	if (pid) render();
}
onAcpAgentsRead(takeAgents);

async function loadWorks(g: number): Promise<void> {
	try {
		const all = await acpWorks();
		if (g === gen) works = all;
	} catch {
		/* keep */
	}
	if (g === gen) render();
}

async function loadSummary(p: string, g: number): Promise<void> {
	try {
		const s = await acpTaskSummary(p);
		if (g !== gen) return;
		summary = s;
	} catch {
		// A re-read that fails keeps the count already shown.
	}
	if (g === gen) render();
}

function onLive(ev: Parameters<Parameters<typeof subscribeAcp>[0]>[0]): void {
	switch (ev.type) {
		case "open":
			// After its first load, an open is a reconnect: everything again.
			reloadAll(loadedSinceSub);
			return;
		case "down":
		case "slow":
			// Subscribed during an outage, the first connection failed or is slow: its first load.
			if (!loadedSinceSub) reloadAll(false);
			return;
		case "message": {
			const m = ev.message;
			// Its topic's counts and activity, and the state of an agent of this
			// project; another project's row changes nothing here (the inbox,
			// which is global, reads for itself: acpInboxStore.ts).
			const mineAgent = isTeam(m.to_id) || isTeam(m.from_id);
			const mineTopic = m.project_id === pid || convs.some((c) => c.id === m.conversation_id);
			if (mineTopic) soon("convs");
			// Any agent's run that starts or ends may be what a queue here waits
			// for (the backend-wide cap).
			const frees = m.state !== "pending" && agents.some((a) => isTeam(a.name) && a.queue?.length);
			if (mineTopic || mineAgent || frees) soon("agents");
			if (m.context && mineAgent) soon("works");
			return;
		}
		case "question":
			if (!isTeam(ev.question.agent)) return;
			soon("agents", 0);
			soon("convs");
			return;
		case "agents":
			soon("agents", 0);
			return;
		// An agent's open waits (5B) are its state's words («esperando GitHub · …»).
		case "wait":
			if (ev.projectId === pid) soon("agents", 0);
			return;
		case "conversation": {
			const c = ev.conversation;
			if (c.projectId !== pid) return;
			patchConversation(c);
			soon("convs");
			return;
		}
		case "task":
			// The counters are one indexed read: a burst of writes makes one.
			if (ev.task.projectId === pid) soon("tasks");
			return;
		case "deleted":
			if (ev.conversationId) dropConversation(ev.conversationId);
			if (ev.projectId === pid) soon("convs", 0);
			return;
		case "activity":
			return;
	}
}

/** Most recently active first (the server's order). */
function byActivity(a: AcpConversation, b: AcpConversation): number {
	return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
}

// ── Rendering ───────────────────────────────────────────────────────────────

/** Rows kept across renders, rebuilt only when what they show changed (focus survives). */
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

let renderQueued = false;
function render(): void {
	if (renderQueued) return;
	renderQueued = true;
	requestAnimationFrame(() => {
		renderQueued = false;
		paint();
		fitStateTopics();
		for (const l of listeners) l();
	});
}

function paint(): void {
	const p = pid;
	if (!p) return;
	paintManagerMode();
	const name = projectName(p) ?? "Proyecto";
	selectorName.textContent = name;
	selector.title = `${name} · cambiar de proyecto`;
	selector.setAttribute("aria-label", `Proyecto: ${name}. Cambiar de proyecto`);

	// The strip: the page on screen is the current one; the Tablero's pill
	// only with decisions of the project.
	for (const [a, to] of [
		[boardLink, "tasks"],
		[libraryLink, "shared"],
		[savedLink, "saved"],
		[knowledgeLink, "knowledge"],
		...managerLinks,
	] as const) {
		a.href = projectRouteHash({ projectId: p, page: to });
		if (page === to) a.setAttribute("aria-current", "page");
		else a.removeAttribute("aria-current");
	}
	// The project's decisions, the same number as its pill (waitsModel, I-15).
	const awaiting = inboxWaits(inboxNow(), p).decisions;
	boardPill.hidden = awaiting === 0;
	boardPill.textContent = awaiting ? pillText(awaiting) : "";
	boardWaits.textContent = awaiting ? ` ${awaiting === 1 ? "te espera" : "te esperan"}` : "";

	// Conversaciones: the pinned first, in the order pinned (#147), a line
	// under them; then the rest as the server orders them, and what has been
	// quiet for a week folded at the end — never the one on screen, nor one
	// with a state or news.
	const pinned = convs
		.filter((c) => c.pinnedAt)
		.sort((a, b) => Date.parse(a.pinnedAt!) - Date.parse(b.pinnedAt!));
	const rest = convs.filter((c) => !c.pinnedAt);
	const now = Date.now();
	const isOlder = (c: AcpConversation) =>
		now - Date.parse(c.lastActivityAt) > OLDER_MS &&
		c.id !== here &&
		(c.unread ?? 0) === 0 &&
		convStatus(c) === null;
	const recent = rest.filter((c) => !isOlder(c));
	const older = rest.filter(isOlder);
	syncChildren(convList, [
		...pinned.map((c) => convRow(p, c, false, false, now)),
		...recent.map((c, i) => convRow(p, c, false, pinned.length > 0 && i === 0, now)),
		...(showOlder ? older.map((c) => convRow(p, c, false, false, now)) : []),
	]);
	convNote.hidden = convs.length > 0;
	convNote.textContent =
		convsRead === "loading"
			? "Cargando…"
			: convsRead === "error"
				? "No se pudieron cargar las conversaciones; reintentando."
				: "Sin conversaciones todavía. Creá una con +.";
	const noProjects = manager && managerProjects()?.length === 0;
	mgrNoProjects.hidden = !noProjects;
	if (noProjects && mgrNoProjectsFor !== p) {
		mgrNoProjectsFor = p;
		mgrNoProjects.replaceChildren(noProjectsNotice("rail-note"));
	}
	olderToggle.hidden = older.length === 0;
	olderToggle.textContent = showOlder
		? "Ocultar los de hace más de 7 días"
		: `Hace más de 7 días (${older.length})`;
	olderToggle.setAttribute("aria-expanded", String(showOlder));

	// Equipo; folded, its heading says only what waits for the person or failed (STA-11).
	const team = projectTeam(p);
	const states = team.map((a) => ({ a, st: agentState(a) }));
	syncChildren(
		teamList,
		states.map(({ a, st }) => row(`a:${a.name}`, [a.name, a.sessionId, st], () => agentRow(a, st))),
	);
	teamNote.hidden = team.length > 0;
	paintRecreate(p);
	scroll.classList.toggle("is-team-empty", agentsRead && team.length === 0);
	teamNote.textContent = agentsRead ? "Sin agentes en este proyecto." : "Cargando…";
	const asking = states.filter(({ st }) => st.tone === "warn").length;
	const failed = states.filter(({ st }) => st.tone === "err").length;
	const teamSum = [
		asking ? `${asking} ${asking === 1 ? "espera" : "esperan"} tu decisión` : "",
		failed ? `${failed} ${failed === 1 ? "interrumpida" : "interrumpidas"}` : "",
	]
		.filter(Boolean)
		.join(" · ");
	paintFold(teamHead, folded("team") ? teamSum : "", asking ? "warn" : failed ? "err" : "");

	// Trabajos
	// A cleaned work is gone for good (its worktree removed): the rail stops
	// listing it, and with nothing left the section is not drawn. Its
	// Herramientas address still says it is no longer there (toolsView.ts).
	const mine = works.filter((w) => w.projectId === p && w.state !== "cleaned");
	worksSection.hidden = manager || mine.length === 0;
	const open = mine.filter((w) => OPEN_WORK.has(w.state));
	const closed = mine.filter((w) => !OPEN_WORK.has(w.state));
	const shownWorks = showClosed ? [...open, ...closed] : open;
	syncChildren(
		worksList,
		shownWorks.map((w) => {
			const words = workWords(w);
			const preview = workPreview(w);
			const topic = w.conversationId ? topicTitle(w.conversationId) : null;
			return row(`w:${w.id}`, [w.id, w.agent, words, preview, topic], () =>
				workRow(w, words, preview, topic),
			);
		}),
	);
	worksNote.hidden = open.length > 0;
	worksNote.textContent = "Sin trabajos activos.";
	closedToggle.hidden = closed.length === 0;
	closedToggle.textContent = showClosed ? "Ocultar cerrados" : `Ver cerrados (${closed.length})`;
	closedToggle.setAttribute("aria-expanded", String(showClosed));
	// An inventory count in --c-muted, not a signal (STA-11).
	paintFold(
		worksHead,
		open.length ? `${open.length} ${open.length === 1 ? "activo" : "activos"}` : "",
	);

	// Archivo: the archived topics (read when first unfolded) and the read-only
	// Archive of what was written before topics (acpArchive.ts).
	const nArchived = archived?.length;
	archivedToggle.textContent = showArchived
		? manager
			? "Ocultar archivadas"
			: "Ocultar conversaciones archivadas"
		: `${manager ? "Ver archivadas" : "Conversaciones archivadas"}${nArchived !== undefined ? ` (${nArchived})` : ""}`;
	archivedToggle.setAttribute("aria-expanded", String(showArchived));
	const archRows: HTMLElement[] = [];
	if (showArchived) {
		if (archived === null)
			archRows.push(row("arch-loading", 0, () => el("li", "rail-note", "Cargando…")));
		else if (archived.length === 0)
			archRows.push(
				row("arch-empty", 0, () => el("li", "rail-note", "Sin conversaciones archivadas.")),
			);
		else archRows.push(...archived.map((c) => convRow(p, c, true, false, now)));
	}
	syncChildren(archivedList, archRows);
	paintFold(
		archiveHead,
		folded("archive") && nArchived
			? `${nArchived} ${nArchived === 1 ? "archivada" : "archivadas"}`
			: "",
	);
	syncChildren(archiveList, [
		row(`arch:${p}`, [p, page === "archive"], () => {
			const li = el("li");
			const a = el("a", "rail-row rail-archive-row");
			a.href = projectRouteHash({ projectId: p, page: "archive" });
			if (page === "archive") a.setAttribute("aria-current", "page");
			const text = el("span", "rail-row-text");
			text.append(
				el("span", "rail-row-title", "Project Chat y chats individuales"),
				" ",
				el("span", "rail-row-sub", "anterior a las conversaciones · solo lectura"),
			);
			a.append(text);
			a.addEventListener("click", (e) => {
				if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
				e.preventDefault();
				navigateProject({ projectId: p, page: "archive" });
			});
			li.append(a);
			return li;
		}),
	]);
}

/**
 * The Manager's rail (ux-manager §2, §11.3): its conversations and «Ver
 * archivadas», nothing else — no selector, pages, Equipo, Trabajos nor the
 * Archive of agents. The archived toggle moves under Conversaciones then.
 */
function paintManagerMode(): void {
	railBody.classList.toggle("is-manager", manager);
	const name = managerLabel();
	railBody.setAttribute("aria-label", manager ? name : "Proyecto");
	selector.hidden = manager;
	mgrHead.hidden = !manager;
	pagesNav.setAttribute("aria-label", manager ? `Páginas de ${name}` : "Páginas del proyecto");
	// The strip holds one set or the other, never both (a hidden link still counts as one).
	const strip = manager ? MANAGER_LINKS : PROJECT_PAGES;
	if (pagesNav.firstChild !== strip[0] || pagesNav.childElementCount !== strip.length)
		pagesNav.replaceChildren(...strip);
	pagesNav.classList.toggle("is-five", manager);
	teamSection.hidden = manager;
	archiveSection.hidden = manager;
	if (manager && footNew.parentElement !== foot) foot.prepend(footNew);
	else if (!manager) footNew.remove();
	back.setAttribute("aria-label", manager ? "Volver a la lista" : "Volver a proyectos");
	back.title = back.getAttribute("aria-label")!;
	const convBody = convSection.querySelector<HTMLElement>(".rail-section-body")!;
	const archBody = archiveSection.querySelector<HTMLElement>(".rail-section-body")!;
	if (manager) {
		if (archivedToggle.parentElement !== convBody) convBody.append(archivedToggle, archivedList);
	} else if (archivedToggle.parentElement !== archBody)
		archBody.prepend(archivedToggle, archivedList);
	if (!manager) return;
	// A name of 32 fits one line with an ellipsis; whole in its title (ux-8b1a-detalle §4.1).
	if (mgrName.textContent !== name) {
		mgrName.textContent = name;
		mgrName.title = name;
	}
	const m = managerRef();
	if (m) {
		// Drawn by CSS (attr()): as text it would be a word of the head's label.
		mgrFace.dataset.initial = agentInitial(m.name);
		mgrFace.style.setProperty("--acp-hue", String(agentHue(m.name)));
	}
	const st = managerState();
	mgrWord.textContent = st ? (st.short ?? st.label) : "";
	mgrWord.className = `rail-manager-word${st ? ` tone-${st.tone}` : ""}`;
}

/** «Hace más de 7 días»: a topic with no activity in that long. */
const OLDER_MS = 7 * 86_400_000;

const OPEN_WORK = new Set(["creating", "active", "closing"]);

function workWords(w: AcpWork): string {
	if (w.state === "creating") return "creándose";
	if (w.state !== "active") return "cerrado";
	const runs = agents.find((a) => a.name === w.agent)?.runningIn?.some((r) => r.work === w.id);
	return runs ? "en curso" : "activo";
}

/**
 * A topic's row (CMP-11): always two lines. Above, the title (--fs-m) and
 * its last activity's time; below, its state in its tone, else who it goes
 * to. A dot on the left while an agent works or waits in line there
 * (STA-11). Its ⋯ — the topic's one list of actions — takes the time's
 * place under the pointer or the focus (wide); on touch it always shows and
 * the time moves to the second line.
 */
function convRow(
	p: string,
	c: AcpConversation,
	isArchived: boolean,
	afterPinned: boolean,
	now: number,
): HTMLElement {
	const status = isArchived ? null : convStatus(c);
	const isPinned = !isArchived && Boolean(c.pinnedAt);
	const current = c.id === here;
	// News: the title in --c-text and 600, never a number (#893 R-A §1); the words say it too.
	const news = (c.unread ?? 0) > 0;
	// Silenced: its own news still marked (the backend keeps its unread), plus the icon.
	const muted = !isArchived && Boolean(c.mutedAt);
	const busy = !isArchived && agentsIn(c.id);
	const when = listTime(c.lastActivityAt, now);
	// The Manager's topics all go to it: its row says no recipient.
	// A topic the Manager opened for a request (8C): said instead of who takes part.
	const who = manager ? "" : originRootOf(c) !== null ? "abierto por el Manager" : participants(c);
	const unread = c.unread;
	return row(
		`c:${c.id}`,
		[
			c.title,
			news,
			unread,
			status,
			current,
			isArchived,
			muted,
			isPinned,
			afterPinned,
			busy,
			when,
			who,
		],
		() => {
			const li = el("li", "rail-agent-item rail-conv-item");
			// The line between the pinned and the rest (1 px, --c-border-soft).
			if (afterPinned) li.classList.add("is-after-pinned");
			const a = el("a", `rail-row rail-conv${isArchived ? " is-archived" : ""}`);
			a.href = projectRouteHash({ projectId: p, page: "conversation", conversationId: c.id });
			a.dataset.conversation = c.id;
			if (current) a.setAttribute("aria-current", "page");
			if (news) a.classList.add("has-unread");
			const dot = el("span", `rail-conv-dot${busy ? " is-busy" : ""}`);
			dot.setAttribute("aria-hidden", "true");
			const line = el("span", "rail-row-titleline");
			const title = el("span", "rail-row-title", c.title);
			title.title = c.title;
			line.append(title);
			if (isPinned) line.append(pinIcon());
			if (muted) line.append(mutedIcon());
			const time = el("time", "rail-conv-time", when);
			time.dateTime = c.lastActivityAt;
			time.title = libraryDate(c.lastActivityAt);
			const sub = status
				? el("span", `rail-row-sub tone-${status.tone}`, status.label)
				: el("span", "rail-row-sub", who || "\u00a0");
			// Read in the signals' fixed order: what waits, news, who works.
			const newsWords = news ? el("span", "visually-hidden", ", novedades sin ver") : null;
			a.append(dot, line, time);
			if (newsWords && status?.tone === "busy") a.append(newsWords);
			a.append(" ", sub);
			if (newsWords && status?.tone !== "busy") a.append(newsWords);
			a.addEventListener("click", (e) => {
				if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
				e.preventDefault();
				navigateProject({ projectId: p, page: "conversation", conversationId: c.id });
			});
			li.append(a);
			// Its ⋯, a sibling of the link (as an Equipo row's): the topic's
			// actions (acpConversation.ts), or the definitive deletion (archived).
			const more = el("button", "rail-agent-more rail-conv-more", "⋯");
			more.type = "button";
			more.setAttribute("aria-label", `Más acciones de «${c.title}»`);
			more.setAttribute("aria-haspopup", "menu");
			more.title = `Más acciones de «${c.title}»`;
			more.addEventListener("click", () => {
				if (!isArchived) {
					actions?.topicMenu(c, more);
					return;
				}
				openActionMenu({
					title: c.title,
					opener: more,
					items: [
						{
							id: "delete",
							label: "Eliminar definitivamente…",
							kind: "danger",
							sepBefore: true,
						},
					],
					onPick: () => void deleteFromRail(c),
				});
			});
			li.append(more);
			return li;
		},
	);
}

/** Who a topic goes to, as its row's second line: «@arq, @dev» or «todo el equipo». */
function participants(c: AcpConversation): string {
	const r = c.recipients;
	if (!r) return "";
	if ("team" in r) return "todo el equipo";
	return r.agents.map((n) => `@${n}`).join(", ");
}

/** An agent of the project runs or has queued a message in topic `id` (STA-11's dot). */
function agentsIn(id: string): boolean {
	return agents.some(
		(a) =>
			a.projectId === pid &&
			(a.runningIn?.some((r) => r.conversationId === id) ||
				a.queue?.some((q) => q.conversationId === id)),
	);
}

/**
 * Why topic `c` cannot be archived or deleted now, as far as the rail knows
 * (an open question, a message running or queued, a work not cleaned);
 * null when it knows of nothing — then the server's 409 decides (an open
 * task, which the rail does not read).
 */
export function topicInUse(c: Pick<AcpConversation, "id">): SkipReason | null {
	if (agents.some((a) => a.questions?.some((q) => q.conversationId === c.id)))
		return "question-open";
	if (
		agents.some(
			(a) =>
				a.runningIn?.some((r) => r.conversationId === c.id) ||
				a.queue?.some((q) => q.conversationId === c.id),
		)
	)
		return "message-active";
	if (works.some((w) => w.conversationId === c.id && w.state !== "cleaned")) return "work-open";
	return null;
}

/** A pinned topic's pushpin (#147), in --c-muted; «, fijado» in its name. */
export function pinIcon(): SVGSVGElement {
	const NS = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("role", "img");
	svg.setAttribute("aria-label", "fijado");
	svg.classList.add("muted-icon", "pin-icon");
	const title = document.createElementNS(NS, "title");
	title.textContent = "fijado";
	const pin = document.createElementNS(NS, "path");
	pin.setAttribute("d", "M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5");
	svg.append(title, pin);
	return svg;
}

/** 🔕 drawn as a bell with a slash, in --c-muted at the line's height. */
export function mutedIcon(): SVGSVGElement {
	const NS = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("role", "img");
	svg.setAttribute("aria-label", "silenciado");
	svg.classList.add("muted-icon");
	const title = document.createElementNS(NS, "title");
	title.textContent = "silenciado";
	const bell = document.createElementNS(NS, "path");
	bell.setAttribute(
		"d",
		"M8 2.5a3.5 3.5 0 0 0-3.5 3.5v2.6L3.2 11h9.6l-1.3-2.4V6A3.5 3.5 0 0 0 8 2.5zM6.6 12.5a1.5 1.5 0 0 0 2.8 0",
	);
	const slash = document.createElementNS(NS, "path");
	slash.setAttribute("d", "M2.5 2.5l11 11");
	svg.append(title, bell, slash);
	return svg;
}

/**
 * What a topic's row says under its title: who is waiting on the person
 * there, an interruption to review, who works there now (and in which
 * work); else nothing.
 */
export function convStatus(c: AcpConversation): { label: string; tone: string } | null {
	const asker = agents.find((a) => a.questions?.some((q) => q.conversationId === c.id));
	if (asker) return { label: `espera tu decisión · @${asker.name}`, tone: "warn" };
	const cut = inboxNow()?.action.interrupted.find((m) => m.conversation_id === c.id);
	if (cut) return { label: `ejecución interrumpida · @${cut.to_id}`, tone: "err" };
	const working = agents.filter((a) => a.runningIn?.some((r) => r.conversationId === c.id));
	if (working.length) {
		const inWork = working
			.flatMap((a) => a.runningIn ?? [])
			.find((r) => r.conversationId === c.id && r.work)?.work;
		return {
			label: `${working.map((a) => (isManagerAgent(a.name) ? managerLabel() : `@${a.name}`)).join(", ")} trabajando…${inWork ? ` · trabajo ${inWork}` : ""}`,
			tone: "busy",
		};
	}
	return null;
}

function agentRow(a: AcpAgentInfo, st: TeamState): HTMLElement {
	const li = el("li", "rail-agent-item");
	li.style.setProperty("--acp-hue", String(agentHue(a.name)));
	// Two targets, siblings: the row opens the agent's Terminal (the same
	// Herramientas route as before: the page stays mounted under it), its ⋯
	// the rest of its menu.
	const link = el("button", "rail-row rail-agent");
	link.type = "button";
	link.dataset.agent = a.name;
	link.addEventListener("click", () => actions?.openTerminal(a.name));
	link.title = "Abrir Terminal";
	// The initial is drawn by CSS (like a sidebar row's face): as text it
	// would be a word of the row its accessible name does not start with.
	const face = el("span", "acp-avatar rail-face");
	face.dataset.initial = agentInitial(a.name);
	face.setAttribute("aria-hidden", "true");
	face.append(el("span", `rail-dot tone-${st.tone}`));
	const text = el("span", "rail-row-text");
	const line = stateLine(st);
	// The space is a word break for whoever reads the text (axe joins the two
	// lines without it); a flex column does not render it.
	text.append(el("span", "rail-row-title", `@${a.name}`), " ", line);
	link.append(face, text);
	// The words on the row first (a voice user says what they see), then what it does.
	link.setAttribute("aria-label", `@${a.name} ${line.textContent ?? ""} — abrir Terminal`);
	const more = el("button", "rail-agent-more", "⋯");
	more.type = "button";
	more.setAttribute("aria-label", `Más acciones de @${a.name}`);
	more.setAttribute("aria-haspopup", "menu");
	more.title = `Más acciones de @${a.name}`;
	more.addEventListener("click", () => actions?.agentMenu(a.name, more));
	li.append(link, more);
	return li;
}

/**
 * The state's line: when it names a topic, only the topic's title gives way
 * (an ellipsis inside «…»); what follows it — «· 1 en cola» — always shows.
 */
function stateLine(st: { label: string; tone: string; short?: string }): HTMLElement {
	const sub = el("span", `rail-row-sub rail-state tone-${st.tone}`);
	// The whole state where the rail says less (a held slot: «ocupado»).
	sub.title = st.label;
	const words = st.short ?? st.label;
	const m = /^(.*?«)(.+)(»)(.*)$/.exec(words);
	if (!m) {
		sub.textContent = words;
		return sub;
	}
	sub.append(
		el("span", "rail-state-fixed", m[1]!),
		el("span", "rail-state-topic", m[2]!),
		el("span", "rail-state-fixed", `${m[3]}${m[4]}`),
	);
	return sub;
}

/**
 * A title cut inside «…»: CSS's ellipsis drops whole glyphs, so the box the
 * flex row shrank it to kept up to a glyph of empty space before «»»
 * («Opti…   »»). The box is narrowed to the longest prefix whose «…» fits
 * — measured, not rewritten: the DOM keeps the whole title (what a reader
 * and the row's name say), and CSS draws exactly that prefix in it.
 */
function fitStateTopics(): void {
	for (const t of teamList.querySelectorAll<HTMLElement>(".rail-state-topic")) {
		t.style.maxWidth = "";
		if (t.scrollWidth <= t.clientWidth) continue;
		const room = t.getBoundingClientRect().width;
		const full = [...(t.textContent ?? "")];
		const probe = el("span", "rail-state-probe");
		t.append(probe);
		const width = (n: number) => {
			probe.textContent = `${full.slice(0, n).join("")}…`;
			return probe.getBoundingClientRect().width;
		};
		let lo = 1;
		let hi = full.length - 1;
		let best = 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (width(mid) <= room) {
				best = mid;
				lo = mid + 1;
			} else hi = mid - 1;
		}
		// Half a pixel of slack for rounding: never room for another glyph.
		t.style.maxWidth = `${width(best) + 0.5}px`;
		probe.remove();
	}
}
// The rail's width changes with the window (and a phone's rotation).
if (typeof ResizeObserver !== "undefined")
	new ResizeObserver(() => fitStateTopics()).observe(teamList);

/**
 * The work's first exposed port that opens (#149): a rail row gets its
 * second line only then — no «ninguno expuesto» here, the rail is to scan.
 */
function workPreview(w: AcpWork): ExposedPort | null {
	if (w.state !== "active") return null;
	const sid = agents.find((a) => a.name === w.agent)?.sessionId;
	// A stopped session's port only reaches the dispatcher's error: offered
	// only while the session is known to run (the strip says «sesión detenida»).
	if (!sid || sessions.find((x) => x.sessionId === sid)?.status !== "running") return null;
	const all = sessionPorts(sid);
	if (!all) return null;
	const mine = portsOf(
		all,
		works.filter((x) => x.agent === w.agent),
		w.id,
	).filter((p) => p.url !== null);
	return mine[0] ?? null;
}
onPorts(() => {
	if (pid) render();
});

function workRow(
	w: AcpWork,
	words: string,
	preview: ExposedPort | null,
	topic: string | null,
): HTMLElement {
	const li = el("li", preview ? "rail-work-item has-preview" : "rail-work-item");
	// Its workspace in Herramientas (its Git first: what the work changed).
	const b = el("button", "rail-row rail-work");
	b.type = "button";
	b.dataset.work = w.id;
	b.title = `Abrir el trabajo ${w.id} en Herramientas`;
	b.addEventListener("click", () => actions?.openWork(w));
	const text = el("span", "rail-row-text");
	text.append(
		el("span", "rail-row-title rail-mono", w.id),
		el(
			"span",
			`rail-row-sub${words === "en curso" ? " tone-busy" : ""}`,
			`@${w.agent} · ${words}${topic !== null ? ` · «${topic}»` : ""}`,
		),
	);
	b.append(text);
	li.append(b);
	if (preview) {
		// A sibling of the row (a link is never inside a button).
		const line = el("div", "rail-work-preview");
		line.append(`preview :${preview.container} · `, openLink(preview, w.id));
		li.append(line);
	}
	return li;
}

function openSelector(): void {
	const current = pid;
	if (!current || !actions) return;
	const a = actions;
	// «Recientes» (revisión 2 §7): up to 3 other topics / Herramientas.
	const recent = offered().slice(0, 3);
	const recreateWhy = recreateAllBlocked(current);
	openActionMenu({
		title: "Proyectos",
		caption: recent.length ? "Recientes" : "Cambiar de proyecto",
		opener: selector,
		className: "project-menu",
		// Wide: under the rail's head. A phone places it under the app's header.
		anchor: railHead,
		items: [
			...recent.map((e, i) => ({ id: `r:${i}`, ...recentItem(e) })),
			...projects().map((p, i) => {
				// The sidebar row's dot and pill, painted on a holder the menu adopts.
				const holder = document.createElement("span");
				const said = paintProjectSignals(holder, projectSignals(p.projectId));
				const leading = holder.querySelector(".psig-dot") ?? undefined;
				const trailing = holder.querySelector(".psig-end") ?? undefined;
				return {
					id: `p:${p.projectId}`,
					label: p.name,
					...(i === 0 && recent.length ? { sepBefore: true, heading: "Cambiar de proyecto" } : {}),
					radio: { checked: p.projectId === current },
					leading,
					trailing,
					scroll: true,
					ariaLabel: `${p.name}${said}`,
				};
			}),
			{ id: "new", label: "+ Proyecto nuevo", sepBefore: true },
			{ id: "rename", label: "Renombrar…" },
			{ id: "settings", label: "Ajustes del proyecto" },
			{ id: "metrics", label: "Métricas de los agentes" },
			{
				id: "recreate",
				label: "Recrear los agentes…",
				enabled: recreateWhy === null,
				...(recreateWhy ? { reason: recreateWhy } : {}),
			},
			{ id: "archive", label: "Archivar proyecto…", kind: "danger", sepBefore: true },
		],
		onPick: (id) => {
			if (id === "new") a.newProject();
			else if (id === "rename") a.renameProject(current);
			else if (id === "settings") a.projectSettings(current);
			else if (id === "metrics") navigateMetrics({ period: "7d", project: current });
			else if (id === "recreate")
				void recreateAgents(
					current,
					projectTeam(current),
					(name) => projectTeam(current).find((x) => x.name === name) ?? null,
				);
			else if (id === "archive") a.archiveProject(current);
			else if (id.startsWith("r:")) {
				const e = recent[Number(id.slice(2))];
				if (e) openRecent(e);
			} else if (id.startsWith("p:") && id.slice(2) !== current)
				navigateProject({ projectId: id.slice(2) });
		},
	});
}
