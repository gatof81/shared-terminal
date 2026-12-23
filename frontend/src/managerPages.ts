// managerPages.ts — the Manager's two pages (Etapa 8B, PR 9: task #1087):
// «Ajustes» (`#/manager/settings`, ux-manager §11.4) and «Memoria»
// (`#/manager/memory`, §11.5 with spec-8b-ajustes §6). Pages of its space in
// projectsView.ts, with the shape of «Ajustes del proyecto» (pset): its list
// beside them wide, a screen of their own with ‹ on a phone.
//
// Ajustes: the projects it may read (saved per box, no dialog — undone in
// one tap, CMP-14), its model and effort (the rows of an agent's settings),
// its session, and the start screen's line. Memoria: its native memory (read
// only, «Corregir…» writes the request in a new conversation), what it noted
// (the space's knowledge, live entries only) and the two resets.
//
// The resets are destructive: each confirms first with what goes and what
// stays (the memory one asks to type «reiniciar»), one at a time — the flag
// is taken before the first await, so a second tap never sends twice — and a
// failure is said inside the dialog, which stays open.

import { newTopicDialog } from "./acpConversation.js";
import { effortRow, modelRow, onAgentSaved } from "./acpSettings.js";
import { acpAgentsList, onAcpAgentsRead, readAcpAgents } from "./acpStatusFeed.js";
import {
	type AcpAgentInfo,
	type AgentMemory,
	type AgentMemoryFile,
	acpAgentMemory,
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
import { showToast } from "./components/toast.js";
import { libraryDate } from "./format.js";
import { HOME_SCREEN_EVENT, homeScreenLabel } from "./homeScreen.js";
import { openKnowledgeForm } from "./knowledgeForm.js";
import { authorText, STATE_TONE, STATE_WORD } from "./knowledgeModel.js";
import { sessions } from "./main.js";
import {
	managerInfo,
	managerInfoFailed,
	onManagerInfo,
	patchManagerInfo,
	readManagerInfo,
} from "./managerTopic.js";
import {
	memoryLineText,
	REMOVED_TEXT,
	resetContextText,
	resetDoneText,
	resetMemoryText,
	resetRefusal,
} from "./managerWords.js";
import { managerLabel, managerRef } from "./personalSpace.js";
import { projects } from "./projectDirectory.js";
import { navigateProject, routeHash } from "./router.js";
import { refreshSessions } from "./sessionCore.js";
import { button, el, errorState, stateBox } from "./ui.js";

export type ManagerPage = "memory" | "settings";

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

/** Ajustes: a write of its projects in flight (one at a time), its failure, the last one taken away. */
let savingProjects = false;
let projectsError = "";
let removed: { projectId: string; name: string } | null = null;

/** Memoria: its native memory and what it noted, each read on its own. */
type Load = "loading" | "ready" | "error";
let memLoad: Load = "loading";
let memory: AgentMemory | null = null;
let notesLoad: Load = "loading";
let notes: KnowledgeEntry[] = [];
let readGen = 0;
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
		resetSaid = "";
		// Read on every visit: another device may have changed it.
		void readManagerInfo();
		if (page === "memory") void readMemory();
		else void readAcpAgents();
	}
	render();
	return root;
}

/** Off screen: what was said there goes with it (ux-manager §11.4: «hasta salir de la página»). */
export function suspendManagerPage(): void {
	if (shown === null) return;
	shown = null;
	readGen++;
	removed = null;
	projectsError = "";
	resetSaid = "";
}

/** The header on a phone goes into the app's header (placeSpace). */
export function placeManagerHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && managerHeader.parentElement === root) managerHeader.remove();
	render();
}

/** The page's title for the document (projectsView's setTitlePage). */
export function managerPageTitle(page: ManagerPage): string {
	// «Ajustes de Manager» with the default name: accepted, so that no text
	// carries an article tied to the name (ux-8b1a-detalle §1).
	return `${page === "memory" ? "Memoria" : "Ajustes"} de ${managerLabel()}`;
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
	const wide = headerInPage;
	titleEl.textContent = wide ? managerPageTitle(shown) : shown === "memory" ? "Memoria" : "Ajustes";
	subEl.hidden = wide;
	subEl.textContent = managerLabel();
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
					errorState(`No se pudo leer ${managerLabel()}`, "Probá de nuevo en un momento.", () => {
						void readManagerInfo();
					}),
				]
			: [stateBox("loading", "Cargando…")];
	else if (shown === "settings") parts = settingsSections();
	else parts = memorySections(info.nativeMemory);
	column.replaceChildren(...parts);
	root.replaceChildren(...(headerInPage ? [managerHeader] : []), scroller);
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

// ── Ajustes ─────────────────────────────────────────────────────────────────

function settingsSections(): HTMLElement[] {
	const info = managerInfo()!;
	const a = managerAgent();
	return [
		projectsSection(info.projects),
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
function projectsSection(
	authorised: ReadonlyArray<{ projectId: string; name: string }>,
): HTMLElement {
	const live = projects();
	const allowed = new Set(authorised.map((p) => p.projectId));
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
		if (removed?.projectId === p.projectId) list.append(removedNote(removed));
	}
	if (live.length === 0)
		list.append(el("p", "pset-note", "Todavía no tenés proyectos para que lea."));
	const error = el("p", "acp-set-error", projectsError);
	error.hidden = projectsError === "";
	if (projectsError) error.setAttribute("role", "alert");
	return section(
		"Proyectos que puede leer",
		"mp-set-projects-h",
		el("p", "pset-help", "Lee sus tareas, temas, conocimiento e historial. No escribe en ellos."),
		list,
		error,
	);
}

/** Under the project just taken away, until leaving the page (role=status: said once). */
function removedNote(r: { projectId: string; name: string }): HTMLElement {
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
	box.append(el("span", undefined, REMOVED_TEXT(r.name)), acts);
	return box;
}

/**
 * A box changed (or «Deshacer»): the whole list goes, by difference on the
 * server. Taken before the request — the boxes wait meanwhile — so two
 * quick taps are two writes in order, never two at once.
 */
async function toggleProject(projectId: string, name: string, on: boolean): Promise<void> {
	if (savingProjects) return;
	const info = managerInfo();
	if (!info) return;
	savingProjects = true;
	projectsError = "";
	const live = new Set(projects().map((p) => p.projectId));
	const next = info.projects
		.map((p) => p.projectId)
		.filter((id) => live.has(id) && id !== projectId);
	if (on) next.push(projectId);
	render();
	try {
		const r = await acpSetManagerProjects(next);
		if (on && removed?.projectId === projectId) removed = null;
		if (!on) removed = { projectId, name };
		patchManagerInfo({ projects: r.projects });
	} catch (err) {
		const e = err as { code?: string };
		projectsError =
			e.code === "project-not-found"
				? "Un proyecto de la lista ya no está: se volvió a leer. No se guardó nada."
				: on
					? `No se pudo autorizar ${name}. Probá de nuevo.`
					: `No se pudo quitar ${name}. Probá de nuevo.`;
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
	return section("Su sesión", "mp-set-session-h", account, sess);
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
	const [mem, kn] = await Promise.allSettled([
		acpAgentMemory(m.name),
		acpKnowledgeList(m.spaceId, { scope: "project", state: "live" }),
	]);
	if (g !== readGen) return;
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
	const lead = el(
		"p",
		"pset-help mp-lead",
		"Lo que recuerda entre conversaciones. Para corregirlo, pedíselo: «Corregir…» te lleva a una conversación con el pedido escrito.",
	);
	// Without native memory (spec-8b-ajustes §7) its block is not drawn.
	return [
		lead,
		...(nativeMemory ? [prefsSection()] : []),
		notesSection(),
		resetSection(nativeMemory),
	];
}

/** Its native memory, one line per file (the index left out), each with «Corregir…». */
function prefsSection(): HTMLElement {
	const retry = () => void readMemory();
	let body: HTMLElement[];
	if (memLoad === "loading" && !memory) body = [stateBox("loading", "Leyendo…")];
	else if (memLoad === "error" || !memory)
		body = [errorState("No se pudo leer su memoria", "Probá de nuevo en un momento.", retry)];
	else {
		const files = memory.files.filter((f) => f.file !== "MEMORY.md");
		body = files.length
			? files.map(memLine)
			: [el("p", "pset-note", "Todavía no guardó nada en su memoria.")];
	}
	return section("Preferencias y datos tuyos", "mp-mem-prefs-h", ...body);
}

function memLine(f: AgentMemoryFile): HTMLElement {
	const text = memoryLineText(f);
	const row = el("div", `mp-memline${f.flaggedLines.length ? " is-flagged" : ""}`);
	const t = el("span", "mp-memline-text");
	// Said, not only coloured (COL-3).
	if (f.flaggedLines.length)
		t.append(el("span", "visually-hidden", "Habla de autorizaciones o permisos: "));
	t.append(text);
	const fix = button("Corregir…", "acp-link", () => void correct(text, fix));
	fix.dataset.ctl = `fix:${f.file}`;
	fix.setAttribute("aria-label", `Corregir «${text}»`);
	row.append(t, fix);
	return row;
}

/**
 * «Corregir…»: a new conversation with the request written in its field —
 * never sent (ux-manager §6, the template of DEC-32). The Manager edits its
 * memory and its answer shows the new line.
 */
async function correct(text: string, opener: HTMLElement): Promise<void> {
	const m = managerRef();
	if (!m) return;
	const c = await newTopicDialog(m.spaceId, { initial: "Corregir mi memoria" });
	if (!c) {
		opener.focus();
		return;
	}
	window.dispatchEvent(
		new CustomEvent("st:mention", {
			detail: { conversationId: c.id, text: `Corregí en tu memoria: «${text}» → ` },
		}),
	);
	navigateProject({ projectId: m.spaceId, page: "conversation", conversationId: c.id });
}

/** What it noted: the space's live entries (never the archived: spec-8b-ajustes §6.3). */
function notesSection(): HTMLElement {
	let body: HTMLElement[];
	if (notesLoad === "loading" && !notes.length) body = [stateBox("loading", "Leyendo…")];
	else if (notesLoad === "error")
		body = [
			errorState("No se pudo leer lo que anotó", "Probá de nuevo en un momento.", () => {
				void readMemory();
			}),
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
				return (err as { code?: string }).code === "stale"
					? "Cambió mientras la mirabas: cerrá y revisala de nuevo."
					: "No se pudo archivar. Volvé a intentar.";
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

async function reset(scope: "context" | "memory", nativeMemory: boolean): Promise<void> {
	// Taken before the first await: a second tap (or the other button) waits.
	if (resetting) return;
	resetting = true;
	resetSaid = "";
	render();
	let done: Awaited<ReturnType<typeof acpResetManager>> | null = null;
	try {
		await confirmDialog({
			title: scope === "context" ? "Reiniciar contexto" : "Reiniciar memoria completa",
			message: scope === "context" ? resetContextText() : resetMemoryText(nativeMemory),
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
					return resetRefusal((err as { code?: string }).code);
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
	root.querySelector<HTMLElement>(`[data-ctl="reset-${scope}"]`)?.focus();
}
