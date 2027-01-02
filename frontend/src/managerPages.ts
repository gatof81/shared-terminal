// managerPages.ts — the Manager's five pages (8B.1-b §2, ux-8b1b-detalle):
// Perfil, Memoria, Avisos, Acceso and Técnico (`#/manager/<page>`). Pages of
// its space in projectsView.ts, with the shape of «Ajustes del proyecto»
// (pset): its list beside them wide, a screen of their own with ‹ on a phone.
//
// Perfil: managerProfileSection.ts (8B.1-a). Acceso: the projects it may read
// (saved per box, no dialog — undone in one tap, CMP-14) and what it can and
// cannot do, fixed text (managerWords.ts). Técnico: its model and effort (the
// rows of an agent's settings), its session, and the start screen's line.
// Memoria: its native memory by kind, each with its date, «¿sigue valiendo?»
// past 90 days, the conversation it came from and «Borrar» (deferred,
// ux-8b1a-detalle §3.3); its index; what it noted (the space's knowledge,
// live entries only) and the two resets. Avisos: managerNotices.ts.
//
// The resets are destructive: each confirms first with what goes and what
// stays (the memory one asks to type «reiniciar»), one at a time — the flag
// is taken before the first await, so a second tap never sends twice — and a
// failure is said inside the dialog, which stays open.

import { openManagerDraft } from "./acpConversation.js";
import { saveErrorText } from "./acpModel.js";
import { effortRow, modelRow, onAgentSaved } from "./acpSettings.js";
import { acpAgentsList, onAcpAgentsRead, readAcpAgents } from "./acpStatusFeed.js";
import {
	type AcpAgentInfo,
	type AcpConversation,
	type AcpManager,
	type AcpManagerMode,
	type AgentMemory,
	type AgentMemoryFile,
	acpAgentMemory,
	acpConversations,
	acpDeleteManagerMemory,
	acpKnowledgeInvalidate,
	acpKnowledgeList,
	acpKnowledgeShow,
	acpKnowledgeVerify,
	acpLogin,
	acpResetManager,
	acpSetManagerProjects,
	type KnowledgeEntry,
	startSession,
} from "./api.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast, showToastEx } from "./components/toast.js";
import { libraryDate } from "./format.js";
import { HOME_SCREEN_EVENT, homeScreenLabel } from "./homeScreen.js";
import { openKnowledgeForm } from "./knowledgeForm.js";
import { authorText, STATE_TONE, STATE_WORD } from "./knowledgeModel.js";
import { leaveNotices, noticesHead, noticesSections, openNotices } from "./managerNotices.js";
import { openProfile } from "./managerProfileSection.js";
import {
	managerInfo,
	managerInfoFailed,
	onManagerInfo,
	patchManagerInfo,
	readManagerInfo,
} from "./managerTopic.js";
import {
	ACCESS_CAN,
	ACCESS_CANNOT,
	ACCESS_FOOT,
	ACCESS_NOTICES_LINK,
	indexLines,
	isStale,
	MEMORY_GROUP_ORDER,
	MEMORY_LEAD,
	MODE_HELP,
	MODE_WORDS,
	memoryDate,
	memoryDeleted,
	memoryDeleteFailed,
	memoryDeleting,
	memoryGroup,
	memoryIndexToggle,
	memoryLineText,
	NO_INDEX,
	REMOVED_TEXT,
	resetContextText,
	resetDoneText,
	resetMemoryText,
	resetRefusal,
	STALE_HELP,
	STALE_MARK,
	savedOn,
} from "./managerWords.js";
import { managerLabel, managerRef } from "./personalSpace.js";
import { projects } from "./projectDirectory.js";
import { type ManagerPage, navigateProject, projectRouteHash, routeHash } from "./router.js";
import { refreshSessions } from "./sessionCore.js";
import { sessions } from "./sessionState.js";
import { button, el, errorText, retryButton, stateBox } from "./ui.js";

// ── Elements ────────────────────────────────────────────────────────────────

/** The page's head: ‹ back to its conversations, the page's name (a phone: in the app's header). */
export const managerHeader = el("div", "pv-header ps-topic-head pset-head mp-page-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver a las conversaciones");
back.title = "Volver a las conversaciones";
back.href = "#/manager";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title");
titleEl.id = "mp-page-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
titles.append(titleEl, subEl);
managerHeader.append(back, titles);
back.addEventListener("click", (e) => {
	const m = managerRef();
	if (!m || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: m.spaceId }, { replace: true });
});

const root = el("div", "pset mp-page");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);
const scroller = el("div", "pset-scroll");
const column = el("div", "pset-col");
scroller.append(column);

// ── State ───────────────────────────────────────────────────────────────────

/** The page on screen; null: off screen. */
let shown: ManagerPage | null = null;
let headerInPage = true;

/** Acceso: a write of its projects in flight (one at a time), its failure, the last one taken away. */
let savingProjects = false;
let projectsError = "";
let removed: { projectId: string; name: string; couldSend: boolean } | null = null;
/** «Qué le puede encargar»: chosen and not saved yet, the last saved, a field's failure. */
const modeDraft = new Map<string, AcpManagerMode>();
let modeSaid: string | null = null;
let modeError: { projectId: string; text: string; fresh: boolean } | null = null;

/** Memoria: its native memory and what it noted, each read on its own. */
type Load = "loading" | "ready" | "error";
let memLoad: Load = "loading";
let memory: AgentMemory | null = null;
let notesLoad: Load = "loading";
let notes: KnowledgeEntry[] = [];
let readGen = 0;
/** Perfil: one node, built and read by managerProfileSection.ts. */
let profileEl: HTMLElement = document.createElement("div");

/** The space's conversations (active and archived): a memory's origin is named by its title. */
let conversations: AcpConversation[] = [];
/** The index open (§3.2): closed by default, per visit. */
let indexOpen = false;

/**
 * «Borrar» is deferred (ux-8b1a-detalle §3.3, @architect #11651): the row
 * says it will go and offers «Deshacer», and the DELETE leaves after 10 s,
 * on leaving Memoria or when the page hides, whichever comes first. The row
 * says «Borraste» only once the backend confirmed it.
 */
const DELETE_DELAY_MS = 10_000;
interface Pending {
	text: string;
	due: number;
	timer: ReturnType<typeof setTimeout>;
	/** The DELETE left: «Deshacer» is no longer possible. */
	sent: boolean;
}
const pending = new Map<string, Pending>();
/** Deleted while on the page: the note stays in its place until leaving it. */
const deleted = new Map<string, string>();
/** A DELETE that failed: the row is back with why (`fresh`: just now, said once). */
const deleteFailed = new Map<string, { text: string; fresh: boolean }>();
let countdown: ReturnType<typeof setInterval> | null = null;

/** A reset in flight or being confirmed: the two buttons wait. */
let resetting = false;
let resetSaid = "";

// ── The page (projectsView.ts) ──────────────────────────────────────────────

export function managerPage(page: ManagerPage): HTMLElement {
	const changed = shown !== page;
	shown = page;
	if (changed) {
		removed = null;
		projectsError = "";
		modeDraft.clear();
		modeSaid = null;
		modeError = null;
		resetSaid = "";
		// Leaving Memoria for another page sends what was waiting to be deleted.
		if (page !== "memory") leaveMemory();
		if (page !== "notices") leaveNotices();
		// Read on every visit: another device may have changed it.
		void readManagerInfo();
		if (page === "memory") {
			indexOpen = false;
			void readMemory();
		} else if (page === "notices") openNotices(repaint);
		else if (page === "profile") profileEl = openProfile();
		else if (page === "technical") void readAcpAgents();
	}
	render();
	return root;
}

/** Off screen: what was said there goes with it (ux-manager §11.4: «hasta salir de la página»). */
export function suspendManagerPage(): void {
	if (shown === null) return;
	leaveMemory();
	leaveNotices();
	shown = null;
	readGen++;
	removed = null;
	projectsError = "";
	modeDraft.clear();
	modeSaid = null;
	modeError = null;
	resetSaid = "";
}

/** The header on a phone goes into the app's header (placeSpace). */
export function placeManagerHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && managerHeader.parentElement === root) managerHeader.remove();
	render();
}

export const MANAGER_PAGE_WORD: Record<ManagerPage, string> = {
	profile: "Perfil",
	memory: "Memoria",
	notices: "Avisos",
	access: "Acceso",
	technical: "Técnico",
};

/** The page's title for the document (projectsView's setTitlePage): «Técnico · Ada». */
export function managerPageTitle(page: ManagerPage): string {
	return `${MANAGER_PAGE_WORD[page]} · ${managerLabel()}`;
}

const repaint = () => {
	if (shown) render();
};
onManagerInfo(repaint);
onAcpAgentsRead(repaint);
onAgentSaved(() => void readAcpAgents());
if (typeof window !== "undefined") {
	window.addEventListener("st:acp-status", repaint);
	window.addEventListener("st:acp-agents", repaint);
	window.addEventListener(HOME_SCREEN_EVENT, repaint);
	window.addEventListener("st:projects-changed", repaint);
}

// ── Rendering ───────────────────────────────────────────────────────────────

function render(): void {
	if (!shown) return;
	// One form at every width (ux-8b1b-detalle §1.3): the page's word, its name under it.
	const head = shown === "notices" ? noticesHead() : null;
	titleEl.textContent = head?.title ?? MANAGER_PAGE_WORD[shown];
	subEl.textContent = head?.sub ?? managerLabel();
	// The focus survives a re-render: it goes back to the same control.
	const focused = document.activeElement as HTMLElement | null;
	const which = focused && root.contains(focused) ? focused.dataset.ctl : undefined;
	const m = managerRef();
	const info = managerInfo();
	let parts: HTMLElement[];
	if (!m) parts = [stateBox("loading", "Cargando…")];
	else if (!info)
		parts = managerInfoFailed()
			? [
					stateBox(
						"error",
						{ title: `No se pudo leer ${managerLabel()}`, text: "Probá de nuevo en un momento." },
						retryButton(() => {
							void readManagerInfo();
						}),
					),
				]
			: [stateBox("loading", "Cargando…")];
	else if (shown === "profile") parts = [profileEl];
	else if (shown === "access") parts = accessSections(info.projects);
	else if (shown === "technical") parts = technicalSections();
	else if (shown === "notices") parts = noticesSections();
	else parts = memorySections(info.nativeMemory);
	// The Perfil is the same node across repaints (managerProfileSection.ts):
	// kept in place, so what is being typed there keeps its focus and caret.
	const keep = parts[0] && parts[0] === column.firstChild ? parts[0] : null;
	if (keep) {
		while (keep.nextSibling) keep.nextSibling.remove();
		keep.after(...parts.slice(1));
	} else column.replaceChildren(...parts);
	if (scroller.parentElement !== root || (headerInPage && managerHeader.parentElement !== root))
		root.replaceChildren(...(headerInPage ? [managerHeader] : []), scroller);
	else if (!headerInPage && managerHeader.parentElement === root) managerHeader.remove();
	if (which) root.querySelector<HTMLElement>(`[data-ctl="${CSS.escape(which)}"]`)?.focus();
}

function section(title: string, id: string, ...body: Array<HTMLElement | null>): HTMLElement {
	const s = el("section", "pset-section");
	const h = el("h3", "pset-h", title);
	h.id = id;
	s.setAttribute("aria-labelledby", id);
	s.append(h, ...body.filter((b): b is HTMLElement => b !== null));
	return s;
}

// ── Acceso ──────────────────────────────────────────────────────────────────

/**
 * What it may read (the only thing changed here), then what it can and cannot
 * do — fixed, never the state of Avisos (ux-8b1b-detalle §5.2) — and whose
 * rule that is.
 */
function accessSections(authorised: AcpManager["projects"]): HTMLElement[] {
	return [
		projectsSection(authorised),
		section("Qué puede hacer", "mp-acc-can-h", accessList(ACCESS_CAN)),
		section("Qué no puede hacer", "mp-acc-cannot-h", accessList(ACCESS_CANNOT)),
		el("p", "pset-help mp-access-foot", ACCESS_FOOT),
	];
}

function accessList(lines: readonly string[]): HTMLElement {
	const ul = el("ul", "mp-access-list");
	for (const line of lines) {
		const li = el("li");
		if (line.endsWith(ACCESS_NOTICES_LINK)) {
			const a = el("a", "acp-link mp-inline-link", ACCESS_NOTICES_LINK);
			a.dataset.ctl = "to-notices";
			const m = managerRef();
			if (m) a.href = projectRouteHash({ projectId: m.spaceId, page: "notices" });
			a.addEventListener("click", (e) => {
				if (!m || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
				e.preventDefault();
				navigateProject({ projectId: m.spaceId, page: "notices" });
			});
			li.append(line.slice(0, -ACCESS_NOTICES_LINK.length), a);
		} else li.textContent = line;
		ul.append(li);
	}
	return ul;
}

// ── Técnico ─────────────────────────────────────────────────────────────────

function technicalSections(): HTMLElement[] {
	const a = managerAgent();
	return [
		section(
			"Modelo y esfuerzo",
			"mp-set-model-h",
			...(a
				? [
						modelRow(a, managerVoice()),
						effortRow(a, managerVoice()),
						el("p", "pset-help", "Se aplica desde su próximo mensaje."),
					]
				: [stateBox("loading", "Cargando…")]),
		),
		sessionSection(a),
		homeLine(),
	];
}

const managerVoice = () => ({ who: managerLabel(), plain: true }) as const;

function managerAgent(): AcpAgentInfo | null {
	const m = managerRef();
	return (m && acpAgentsList()?.find((x) => x.name === m.name)) ?? null;
}

/**
 * One box per live project of the person (never the space, never another
 * person's: `projects()` is the backend's list) — and nothing else. An
 * archived project is not shown, authorised or not: archiving takes the
 * authorisation away and unarchiving gives nothing back (@architect,
 * #10419), so an authorised id the read still names that is not live is
 * left out here and never sent back (§9.3 accepts live projects only).
 */
function projectsSection(authorised: AcpManager["projects"]): HTMLElement {
	const live = projects();
	const allowed = new Map(authorised.map((p) => [p.projectId, p]));
	const list = el("div", "mp-projects");
	list.setAttribute("role", "group");
	list.setAttribute("aria-labelledby", "mp-set-projects-h");
	for (const p of live) {
		const row = el("label", "mp-project");
		const box = el("input");
		box.type = "checkbox";
		box.checked = allowed.has(p.projectId);
		box.disabled = savingProjects;
		box.dataset.ctl = `project:${p.projectId}`;
		box.addEventListener("change", () => void toggleProject(p.projectId, p.name, box.checked));
		row.append(box, el("span", "mp-project-name", p.name));
		list.append(row);
		// What it may ask is a permission of its own (8C.1 §2.3), only on a project it reads.
		const read = allowed.get(p.projectId);
		if (read) list.append(modeField(p.projectId, p.name, read.mode));
		if (removed?.projectId === p.projectId) list.append(removedNote(removed));
	}
	if (live.length === 0)
		list.append(el("p", "pset-note", "Todavía no tenés proyectos para que lea."));
	const error = el("p", "acp-set-error", projectsError);
	error.hidden = projectsError === "";
	if (projectsError) error.setAttribute("role", "alert");
	const modeHelp = el("div", "mp-mode-help");
	modeHelp.id = "mp-set-mode-help";
	for (const line of MODE_HELP) modeHelp.append(el("p", "pset-help", line));
	return section(
		"Proyectos",
		"mp-set-projects-h",
		el("p", "pset-help", "Lee sus tareas, temas, conocimiento e historial."),
		modeHelp,
		list,
		error,
	);
}

/** Under the project just taken away, until leaving the page (role=status: said once). */
function removedNote(r: { projectId: string; name: string; couldSend: boolean }): HTMLElement {
	const box = el("div", "mp-removed");
	box.setAttribute("role", "status");
	const acts = el("span", "mp-removed-acts");
	const undo = button("Deshacer", "acp-link", () => void toggleProject(r.projectId, r.name, true));
	undo.dataset.ctl = "undo-remove";
	undo.disabled = savingProjects;
	const toMemory = el("a", "acp-link", "Ir a Memoria ›");
	toMemory.href = "#/manager/memory";
	toMemory.addEventListener("click", (e) => {
		const m = managerRef();
		if (!m || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		navigateProject({ projectId: m.spaceId, page: "memory" });
	});
	acts.append(undo, toMemory);
	box.append(el("span", undefined, REMOVED_TEXT(r.name, r.couldSend)), acts);
	return box;
}

/**
 * A box changed (or «Deshacer»): the whole list goes, by difference on the
 * server. Taken before the request — the boxes wait meanwhile — so two
 * quick taps are two writes in order, never two at once.
 */
async function toggleProject(projectId: string, name: string, on: boolean): Promise<void> {
	const info = managerInfo();
	if (!info) return;
	const couldSend = info.projects.some((p) => p.projectId === projectId && p.mode > 0);
	await saveProjects(
		(p) => p.projectId !== projectId,
		on ? projectId : null,
		{},
		() => {
			if (on && removed?.projectId === projectId) removed = null;
			if (!on) removed = { projectId, name, couldSend };
		},
		on
			? `No se pudo autorizar ${name}. Probá de nuevo.`
			: `No se pudo quitar ${name}. Probá de nuevo.`,
	);
}

/**
 * «Qué le puede encargar» under a project it reads (CMP-16): a `select` with
 * its own «Guardar», shown only when the value changed; no confirmation —
 * lowering it is the safe way (what was queued fails, T says so). A value
 * chosen and not saved survives a repaint; a failure is said under the field.
 */
function modeField(projectId: string, name: string, mode: AcpManagerMode): HTMLElement {
	const box = el("div", "mp-mode");
	const id = `mp-mode-${projectId}`;
	const label = el("label", "mp-mode-label", "Qué le puede encargar");
	label.htmlFor = id;
	const select = el("select", "mp-mode-select");
	select.id = id;
	select.dataset.ctl = `mode:${projectId}`;
	for (const [v, text] of MODE_WORDS) select.append(new Option(text, String(v)));
	select.value = String(modeDraft.get(projectId) ?? mode);
	select.disabled = savingProjects;
	const save = button("Guardar", "btn sm", () => {
		void saveMode(projectId, name, Number(select.value) as AcpManagerMode);
	});
	save.dataset.ctl = `mode-save:${projectId}`;
	save.hidden = select.value === String(mode);
	save.disabled = savingProjects;
	const row = el("div", "mp-mode-row");
	row.append(select, save);
	const said = el("p", "mp-mode-said", modeSaid === projectId ? "Guardado" : "");
	said.setAttribute("role", "status");
	const err = modeError?.projectId === projectId ? modeError : null;
	const error = el("p", "acp-set-error", err?.text ?? "");
	error.id = `${id}-error`;
	error.hidden = !err;
	// An alert only for the failure that just happened (CMP-16): a repaint keeps the words.
	if (err?.fresh) {
		error.setAttribute("role", "alert");
		err.fresh = false;
	}
	select.setAttribute(
		"aria-describedby",
		err ? `${error.id} mp-set-mode-help` : "mp-set-mode-help",
	);
	select.addEventListener("change", () => {
		const v = Number(select.value) as AcpManagerMode;
		if (v === mode) modeDraft.delete(projectId);
		else modeDraft.set(projectId, v);
		save.hidden = v === mode;
		if (modeError?.projectId === projectId) modeError = null;
		error.hidden = true;
		said.textContent = "";
	});
	box.append(label, row, said, error);
	return box;
}

/** «Guardar» of a project's mode: the same whole-list write, with `modes` naming it. */
async function saveMode(projectId: string, name: string, mode: AcpManagerMode): Promise<void> {
	modeSaid = null;
	if (modeError?.projectId === projectId) modeError = null;
	await saveProjects(
		() => true,
		null,
		{ [projectId]: mode },
		() => {
			modeDraft.delete(projectId);
			modeSaid = projectId;
		},
		"",
		(err) => {
			modeDraft.delete(projectId);
			modeError = {
				projectId,
				text: saveErrorText(`lo que le puede encargar a ${name}`, err),
				fresh: true,
			};
		},
	);
}

/**
 * The list as it is minus what `keep` leaves out, plus `add` (read, asking
 * off), with `send` applied to the asking ones. Turning asking off asks no
 * confirmation: it is the safe way (what was queued fails, its card says so).
 */
async function saveProjects(
	keep: (p: AcpManager["projects"][number]) => boolean,
	add: string | null,
	modes: Record<string, AcpManagerMode>,
	done: () => void,
	failed: string,
	fieldFailed?: (err: unknown) => void,
): Promise<void> {
	if (savingProjects) return;
	const info = managerInfo();
	if (!info) return;
	savingProjects = true;
	projectsError = "";
	const live = new Set(projects().map((p) => p.projectId));
	const kept = info.projects.filter((p) => live.has(p.projectId) && keep(p));
	const next = kept.map((p) => p.projectId);
	if (add) next.push(add);
	render();
	try {
		const r = await acpSetManagerProjects(next, modes);
		done();
		patchManagerInfo({ projects: r.projects });
	} catch (err) {
		const e = err as { code?: string };
		if (fieldFailed && e.code !== "project-not-found") fieldFailed(err);
		else
			projectsError =
				e.code === "project-not-found"
					? "Un proyecto de la lista ya no está: se volvió a leer. No se guardó nada."
					: failed;
		if (e.code === "project-not-found")
			window.dispatchEvent(new CustomEvent("st:projects-changed"));
		void readManagerInfo();
	} finally {
		savingProjects = false;
		render();
	}
}

function sessionSection(a: AcpAgentInfo | null): HTMLElement {
	const m = managerRef()!;
	const running = sessions.find((s) => s.sessionId === m.sessionId)?.status === "running";
	const account = el("p", "mp-line");
	account.append("Cuenta del modelo: ");
	if (!a) account.append("…");
	else if (a.authRequired) {
		account.append(el("span", "mp-word tone-warn", "sin conectar"));
		for (const lm of a.loginMethods ?? []) {
			const b = button(`Conectar cuenta · ${lm.name}`, "btn sm primary", () => {
				b.disabled = true;
				void acpLogin(a.name, lm.id)
					.then(({ sessionId, tabId }) =>
						window.dispatchEvent(
							new CustomEvent("st:open-terminal-tab", { detail: { sessionId, tabId } }),
						),
					)
					.catch(() => showToast("No se pudo abrir la conexión de la cuenta.", true))
					.finally(() => (b.disabled = false));
			});
			b.dataset.ctl = `login:${lm.id}`;
			b.title = lm.description || lm.name;
			account.append(" ", b);
		}
	} else account.append(el("span", "mp-word tone-ok", "conectada"));
	const sess = el("p", "mp-line");
	sess.append(
		"Sesión: ",
		el("span", `mp-word ${running ? "tone-ok" : "tone-idle"}`, running ? "en marcha" : "detenida"),
	);
	if (!running) {
		const go = button("Ponelo en marcha", "btn sm", () => {
			go.disabled = true;
			go.setAttribute("aria-busy", "true");
			void startSession(m.sessionId)
				.then(() => refreshSessions())
				.catch(() => showToast(`No se pudo poner en marcha ${managerLabel()}.`, true))
				.finally(() => render());
		});
		go.dataset.ctl = "start";
		sess.append(" ", go);
	}
	const open = el("a", "acp-link", "Abrir su sesión ›");
	open.href = routeHash({ sessionId: m.sessionId, view: "terminal", detail: null });
	open.dataset.ctl = "open-session";
	sess.append(" · ", open);
	// The one place its id shows (ux-8b1a-detalle §1).
	const id = el("p", "mp-line");
	id.append("Nombre interno: ", el("code", "mp-id", `@${m.name}`));
	return section("Su sesión", "mp-set-session-h", account, sess, id);
}

/** «Pantalla inicial: Resumen · Cambiar en Cuenta ›» (ux-manager §11.2): the value lives in Cuenta. */
function homeLine(): HTMLElement {
	const p = el("p", "pset-help mp-home-line");
	const go = button("Cambiar en Cuenta ›", "acp-link", () =>
		window.dispatchEvent(new CustomEvent("st:open-account", { detail: { opener: go } })),
	);
	go.dataset.ctl = "home-screen";
	p.append(`Pantalla inicial: ${homeScreenLabel()} · `, go);
	return p;
}

// ── Memoria ─────────────────────────────────────────────────────────────────

async function readMemory(): Promise<void> {
	const m = managerRef();
	if (!m) return;
	const g = ++readGen;
	if (!memory) memLoad = "loading";
	if (!notes.length) notesLoad = "loading";
	render();
	const [mem, kn, active, archived] = await Promise.allSettled([
		acpAgentMemory(m.name),
		acpKnowledgeList(m.spaceId, { scope: "project", state: "live" }),
		acpConversations(m.spaceId),
		acpConversations(m.spaceId, true),
	]);
	if (g !== readGen) return;
	// Without them a memory reads «sin origen»: an origin is never guessed.
	conversations = [
		...(active.status === "fulfilled" ? active.value : []),
		...(archived.status === "fulfilled" ? archived.value : []),
	];
	if (mem.status === "fulfilled") {
		memory = mem.value;
		memLoad = "ready";
	} else memLoad = memory ? "ready" : "error";
	if (kn.status === "fulfilled") {
		notes = kn.value.entries;
		notesLoad = "ready";
	} else notesLoad = notes.length ? "ready" : "error";
	render();
}

function memorySections(nativeMemory: boolean): HTMLElement[] {
	const lead = el("p", "pset-help mp-lead", MEMORY_LEAD);
	// Without native memory (spec-8b-ajustes §7) its block is not drawn.
	return [
		lead,
		...(nativeMemory ? [prefsSection()] : []),
		notesSection(),
		resetSection(nativeMemory),
	];
}

/** Its memories, without the index (which has its own place). */
function memoryFiles(): AgentMemoryFile[] {
	return memory?.files.filter((f) => f.file !== "MEMORY.md") ?? [];
}

/**
 * «Lo que recuerda de vos» (ux-8b1a-detalle §3.1): by the kind in each
 * file's header, a subtitle per kind with memories; each memory in two lines
 * — its text, then its date, where it came from and whether the index names
 * it — with «Corregir…» and «Borrar». The index at the end, closed.
 */
function prefsSection(): HTMLElement {
	const retry = () => void readMemory();
	let body: HTMLElement[];
	if (memLoad === "loading" && !memory) body = [stateBox("loading", "Leyendo…")];
	else if (memLoad === "error" || !memory)
		body = [
			stateBox(
				"error",
				{ title: "No se pudo leer su memoria", text: "Probá de nuevo en un momento." },
				retryButton(retry),
			),
		];
	else {
		const files = memoryFiles();
		// A deleted memory is no longer listed: its note stays at the end of its group.
		const goneNotes = [...deleted].filter(([file]) => !files.some((f) => f.file === file));
		if (!files.length && !goneNotes.length)
			body = [el("p", "pset-note", "Todavía no guardó nada en su memoria.")];
		else {
			body = [];
			for (const group of MEMORY_GROUP_ORDER) {
				const mine = files.filter((f) => memoryGroup(f.frontmatter.type) === group);
				if (!mine.length) continue;
				body.push(el("h4", "mp-subtitle", group), ...mine.map(memLine));
			}
			body.push(...goneNotes.map(([file, text]) => deletedNote(file, text)));
			body.push(indexBlock());
			// Only a line that shows its date carries the mark (ux-8b1b-detalle §3).
			const marked = files.some(
				(f) => !pending.has(f.file) && !deleted.has(f.file) && isStale(memoryDate(f)),
			);
			if (marked) body.push(el("p", "pset-help mp-stale-help", STALE_HELP));
		}
	}
	return section("Lo que recuerda de vos", "mp-mem-prefs-h", ...body);
}

/** «guardado el 18-12 · en «Cómo prefiero los resúmenes» › · no está en el índice». */
function memorySub(f: AgentMemoryFile): HTMLElement {
	const sub = el("div", "mp-note-sub mp-memline-sub");
	const parts: Array<string | HTMLElement> = [];
	const date = memoryDate(f);
	if (date) parts.push(savedOn(date)!);
	if (isStale(date)) parts.push(STALE_MARK);
	const m = managerRef();
	const conv = f.originConversationId
		? conversations.find((c) => c.id === f.originConversationId)
		: undefined;
	if (conv && m) {
		const a = el("a", "acp-link mp-origin", `en «${conv.title}» ›`);
		a.href = `#/manager/c/${encodeURIComponent(conv.id)}`;
		a.addEventListener("click", (e) => {
			if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
			e.preventDefault();
			navigateProject({ projectId: m.spaceId, page: "conversation", conversationId: conv.id });
		});
		parts.push(a);
	} else parts.push("sin origen");
	// Not in the index: it is not read when a conversation starts (§3.2).
	if (!memory?.index?.text.includes(f.file)) parts.push("no está en el índice");
	parts.forEach((p, i) => {
		if (i) sub.append(" · ");
		sub.append(p);
	});
	return sub;
}

function memLine(f: AgentMemoryFile): HTMLElement {
	const text = memoryLineText(f);
	const wait = pending.get(f.file);
	if (wait) return pendingRow(f.file, wait);
	const gone = deleted.get(f.file);
	if (gone !== undefined) return deletedNote(f.file, gone);
	const row = el("div", `mp-memline${f.flaggedLines.length ? " is-flagged" : ""}`);
	const body = el("div", "mp-memline-body");
	const t = el("span", "mp-memline-text");
	// Said, not only coloured (COL-3).
	if (f.flaggedLines.length)
		t.append(el("span", "visually-hidden", "Habla de autorizaciones o permisos: "));
	t.append(text);
	body.append(t);
	body.append(memorySub(f));
	const acts = el("div", "mp-memline-acts");
	const fix = button("Corregir…", "acp-link", () => correct(text));
	fix.dataset.ctl = `fix:${f.file}`;
	fix.setAttribute("aria-label", `Corregir «${text}»`);
	acts.append(fix);
	const del = button("Borrar", "acp-link", () => askDelete(f.file, text));
	del.dataset.ctl = `delete:${f.file}`;
	del.setAttribute("aria-label", `Borrar «${text}»`);
	acts.append(del);
	row.append(body, acts);
	const failed = deleteFailed.get(f.file);
	if (failed) {
		const err = el("p", "acp-set-error mp-memline-error", failed.text);
		if (failed.fresh) {
			err.setAttribute("role", "alert");
			failed.fresh = false;
		}
		row.append(err);
	}
	return row;
}

/** «Se borra en 7 s: «…».» with «Deshacer»: the number changes, the accessible name does not. */
function pendingRow(file: string, p: Pending): HTMLElement {
	const words = memoryDeleting(p.text);
	const row = el("div", "mp-memline is-pending");
	row.setAttribute("role", "group");
	row.setAttribute("aria-label", words.label);
	const body = el("div", "mp-memline-body");
	const t = el("span", "mp-memline-text");
	const n = el("span", "mp-countdown", String(secondsLeft(p)));
	n.dataset.file = file;
	const lead = el("strong");
	lead.append(words.lead, n);
	// The second-by-second number is for the eyes only: a reader hears the group's name once.
	t.setAttribute("aria-hidden", "true");
	t.append(lead, words.rest);
	body.append(t);
	const acts = el("div", "mp-memline-acts");
	const undo = button("Deshacer", "acp-link", () => cancelDelete(file));
	undo.dataset.ctl = `undo:${file}`;
	undo.disabled = p.sent;
	acts.append(undo);
	row.append(body, acts);
	return row;
}

/** «Borraste «…».» with «Reiniciar contexto…» (amendment 4): kept while on the page. */
function deletedNote(file: string, text: string): HTMLElement {
	const words = memoryDeleted(text);
	const row = el("div", "mp-memline is-deleted");
	row.setAttribute("role", "status");
	const body = el("div", "mp-memline-body");
	body.append(
		el("div", "mp-memline-text", words.title),
		el("div", "mp-note-sub mp-memline-sub", words.note),
	);
	const acts = el("div", "mp-memline-acts");
	const ctl = `reset-after:${file}`;
	const go = button(words.reset, "acp-link", () => {
		const info = managerInfo();
		void reset("context", info?.nativeMemory ?? true, ctl);
	});
	go.dataset.ctl = ctl;
	go.disabled = resetting;
	acts.append(go);
	row.append(body, acts);
	return row;
}

/** The index it reads when a conversation starts (§3.2): closed by default, text only. */
function indexBlock(): HTMLElement {
	const index = memory?.index;
	if (!index?.text.trim()) return el("p", "pset-note mp-index-none", NO_INDEX);
	const lines = indexLines(index.text);
	const wrap = el("div", "mp-index");
	const id = "mp-index-body";
	const toggle = button(
		`${memoryIndexToggle(lines.length)} ${indexOpen ? "▴" : "▾"}`,
		"acp-link mp-index-toggle",
		() => {
			indexOpen = !indexOpen;
			render();
		},
	);
	toggle.dataset.ctl = "index-toggle";
	toggle.setAttribute("aria-expanded", String(indexOpen));
	toggle.setAttribute("aria-controls", id);
	const block = el("div", "mp-index-body", lines.join("\n"));
	block.id = id;
	block.hidden = !indexOpen;
	wrap.append(toggle, block);
	return wrap;
}

// ── «Borrar» (§3.3) ─────────────────────────────────────────────────────────

function secondsLeft(p: Pending): number {
	return Math.max(0, Math.ceil((p.due - Date.now()) / 1000));
}

function askDelete(file: string, text: string): void {
	if (pending.has(file)) return;
	deleteFailed.delete(file);
	const timer = setTimeout(() => void sendDelete(file), DELETE_DELAY_MS);
	pending.set(file, { text, due: Date.now() + DELETE_DELAY_MS, timer, sent: false });
	tick();
	render();
	root.querySelector<HTMLElement>(`[data-ctl="${CSS.escape(`undo:${file}`)}"]`)?.focus();
}

/** «Deshacer»: nothing was sent; the row is back as it was, the focus on its «Borrar». */
function cancelDelete(file: string): void {
	const p = pending.get(file);
	if (!p || p.sent) return;
	clearTimeout(p.timer);
	pending.delete(file);
	tick();
	render();
	root.querySelector<HTMLElement>(`[data-ctl="${CSS.escape(`delete:${file}`)}"]`)?.focus();
}

/** The countdown's numbers, changed in place once a second while something waits. */
function tick(): void {
	if (pending.size === 0) {
		if (countdown) clearInterval(countdown);
		countdown = null;
		return;
	}
	countdown ??= setInterval(() => {
		for (const n of root.querySelectorAll<HTMLElement>(".mp-countdown")) {
			const p = pending.get(n.dataset.file ?? "");
			if (p) n.textContent = String(secondsLeft(p));
		}
	}, 1000);
}

/**
 * The DELETE of one memory. `keepalive`: the page is going away and the
 * request must outlive it; nobody is left to tell a failure to — the read
 * on coming back shows the memory still there.
 */
async function sendDelete(file: string, keepalive = false): Promise<void> {
	const p = pending.get(file);
	if (!p || p.sent) return;
	clearTimeout(p.timer);
	p.sent = true;
	if (shown === "memory") render();
	const gone = () => {
		pending.delete(file);
		if (memory) memory = { ...memory, files: memory.files.filter((f) => f.file !== file) };
		if (shown === "memory") deleted.set(file, p.text);
	};
	try {
		await acpDeleteManagerMemory(file, keepalive);
		gone();
	} catch (err) {
		// Already deleted (another tab, the agent itself): what was asked is true.
		if ((err as { code?: unknown }).code === "memory-not-found") return gone();
		pending.delete(file);
		const text = memoryDeleteFailed(err, managerLabel());
		if (shown === "memory") deleteFailed.set(file, { text, fresh: true });
		else if (!keepalive) {
			const m = managerRef();
			showToastEx({
				message: text,
				kind: "error",
				...(m
					? {
							action: {
								label: "Ir a Memoria",
								run: () => navigateProject({ projectId: m.spaceId, page: "memory" }),
							},
						}
					: {}),
			});
		}
	} finally {
		tick();
		if (shown === "memory") render();
	}
}

/** Leaving Memoria: what waits is sent now; its notes go with the page. */
function leaveMemory(): void {
	for (const file of [...pending.keys()]) void sendDelete(file);
	deleted.clear();
	deleteFailed.clear();
}

if (typeof document !== "undefined") {
	// Closing the tab, another app, a locked phone: `visibilitychange` is
	// what Safari on iOS fires reliably (`pagehide` the backup; never
	// `unload`). Sent with keepalive, all at once.
	const away = () => {
		for (const file of [...pending.keys()]) void sendDelete(file, true);
	};
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") away();
		// Back: what a request sent on the way out did is read, not assumed.
		else if (shown === "memory") void readMemory();
	});
	window.addEventListener("pagehide", away);
}

/**
 * «Corregir…»: the Manager's draft with the request written in its field —
 * never sent (ux-manager §6, the template of DEC-32; ux-8b1b-detalle §7.6).
 * The Manager edits its memory and its answer shows the new line.
 */
function correct(text: string): void {
	const m = managerRef();
	if (m) openManagerDraft(m.spaceId, `Corregí en tu memoria: «${text}» → `);
}

/** What it noted: the space's live entries (never the archived: spec-8b-ajustes §6.3). */
function notesSection(): HTMLElement {
	let body: HTMLElement[];
	if (notesLoad === "loading" && !notes.length) body = [stateBox("loading", "Leyendo…")];
	else if (notesLoad === "error")
		body = [
			stateBox(
				"error",
				{ title: "No se pudo leer lo que anotó", text: "Probá de nuevo en un momento." },
				retryButton(() => {
					void readMemory();
				}),
			),
		];
	else body = notes.length ? notes.map(noteRow) : [el("p", "pset-note", "Todavía no anotó nada.")];
	return section("Lo que anotó", "mp-mem-notes-h", ...body);
}

/** «vigente · escrita por Ada · verificada por vos · 15-12» (CMP-24). */
export function noteLine(k: KnowledgeEntry, managerName: string): string {
	const by =
		k.author === managerName
			? `escrita por ${managerLabel()}${k.verifiedBy ? ` · verificada por ${k.verifiedBy === "owner" ? "vos" : `@${k.verifiedBy}`}` : ""}`
			: authorText(k);
	return [STATE_WORD[k.state], by, libraryDate(k.updatedAt, false)].join(" · ");
}

function noteRow(k: KnowledgeEntry): HTMLElement {
	const m = managerRef()!;
	const row = el("div", "mp-note-row");
	const text = el("div", "mp-note-text");
	text.append(
		el("div", "mp-note-title", k.title),
		el("div", `mp-note-sub tone-${STATE_TONE[k.state]}`, noteLine(k, m.name)),
	);
	const acts = el("div", "mp-note-acts");
	if (k.verifiedBy !== "owner") {
		const v = button("Verificar", "acp-link", () => {
			v.disabled = true;
			void acpKnowledgeVerify(k.id, k.version)
				.catch(() => showToast("No se pudo verificar. Volvé a intentar.", true))
				.finally(() => void readMemory());
		});
		v.dataset.ctl = `verify:${k.id}`;
		v.setAttribute("aria-label", `Verificar «${k.title}»`);
		acts.append(v);
	}
	const edit = button("Editar", "acp-link", () => {
		edit.disabled = true;
		void acpKnowledgeShow(k.id)
			.then((entry) =>
				openKnowledgeForm({
					mode: { kind: "edit", entry },
					opener: edit,
					onSaved: () => void readMemory(),
				}),
			)
			.catch(() => showToast("No se pudo abrir la entrada.", true))
			.finally(() => (edit.disabled = false));
	});
	edit.dataset.ctl = `edit:${k.id}`;
	edit.setAttribute("aria-label", `Editar «${k.title}»`);
	const archive = button("Archivar", "acp-link", () => void archiveNote(k));
	archive.dataset.ctl = `archive:${k.id}`;
	archive.setAttribute("aria-label", `Archivar «${k.title}»`);
	acts.append(edit, archive);
	row.append(text, acts);
	return row;
}

async function archiveNote(k: KnowledgeEntry): Promise<void> {
	const archived = await confirmDialog({
		title: `Archivar «${k.title}»`,
		message: `Deja de usarse: ${managerLabel()} ya no la encuentra al buscar. Queda en el historial; la fila no se borra.`,
		confirmLabel: "Archivar",
		cancelLabel: "Cancelar",
		onConfirm: async () => {
			try {
				await acpKnowledgeInvalidate(k.id, k.version, "archivada desde Memoria");
				return null;
			} catch (err) {
				return errorText(err, {
					failed: "No se pudo archivar",
					codes: {
						stale: "Cambió mientras la mirabas: cerrá y revisala de nuevo.",
						"not-live":
							"Ya no está vigente: se reemplazó o se invalidó. Cerrá y revisala de nuevo.",
					},
				});
			}
		},
	});
	// A cancel changed nothing: no re-read (and no loading flash) for it.
	if (archived) void readMemory();
}

/** «Reiniciar la memoria»: the two resets (spec-8b-ajustes §6.2), each with its confirmation. */
function resetSection(nativeMemory: boolean): HTMLElement {
	const help = el(
		"p",
		"pset-help",
		"Las conversaciones quedan. «Reiniciar contexto» se puede repetir sin daño; «Reiniciar memoria completa» no se deshace.",
	);
	const acts = el("div", "mp-reset-acts");
	const ctx = button("Reiniciar contexto…", "btn sm", () => void reset("context", nativeMemory));
	ctx.dataset.ctl = "reset-context";
	const all = button(
		"Reiniciar memoria completa…",
		"btn sm danger",
		() => void reset("memory", nativeMemory),
	);
	all.dataset.ctl = "reset-memory";
	ctx.disabled = all.disabled = resetting;
	acts.append(ctx, all);
	const said = el("p", "pset-note mp-reset-said", resetSaid);
	said.setAttribute("role", "status");
	return section("Reiniciar la memoria", "mp-mem-reset-h", help, acts, said);
}

async function reset(
	scope: "context" | "memory",
	nativeMemory: boolean,
	returnTo = `reset-${scope}`,
): Promise<void> {
	// Taken before the first await: a second tap (or the other button) waits.
	if (resetting) return;
	resetting = true;
	resetSaid = "";
	render();
	let done: Awaited<ReturnType<typeof acpResetManager>> | null = null;
	try {
		await confirmDialog({
			title: scope === "context" ? "Reiniciar contexto" : "Reiniciar memoria completa",
			message:
				scope === "context"
					? resetContextText()
					: resetMemoryText(nativeMemory, memoryFiles().length),
			confirmLabel: scope === "context" ? "Reiniciar contexto" : "Reiniciar memoria",
			cancelLabel: "Cancelar",
			...(scope === "memory"
				? { requireText: { expected: "reiniciar", label: "Escribí «reiniciar» para confirmar" } }
				: {}),
			onConfirm: async () => {
				try {
					done = await acpResetManager(scope);
					return null;
				} catch (err) {
					const e = err as { code?: string; body?: Record<string, unknown> };
					return resetRefusal(e.code, e.body?.step);
				}
			},
		});
	} finally {
		resetting = false;
	}
	const r = done as Awaited<ReturnType<typeof acpResetManager>> | null;
	if (r) {
		resetSaid = resetDoneText(r);
		patchManagerInfo({ contextEpoch: r.contextEpoch });
		if (r.scope === "memory") {
			memory = null;
			notes = [];
			void readMemory();
		}
	}
	render();
	// Back to the button it was opened from (the dialog returned it before the re-render).
	root.querySelector<HTMLElement>(`[data-ctl="${CSS.escape(returnTo)}"]`)?.focus();
}
