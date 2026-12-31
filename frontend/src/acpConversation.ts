// acpConversation.ts — a topic of a project (`#/projects/<pid>/c/<cid>`,
// 3B F1): its header and its thread. The thread is the shared one
// (acpThread.ts, source "conversation"): the topic's feed, posts with
// `conversationId`, live rows over /ws/acp, the divider «Nuevos desde tu
// última visita», «↓ N nuevos», the reading anchor kept across visits and
// the read mark of what the reader saw.
//
// One element for every topic (the thread resets itself when the topic
// changes): leaving a topic only stops following it, so coming back finds
// the same DOM and the reader's place.

import { openInbox } from "./acpInbox.js";
import { refreshInbox } from "./acpInboxStore.js";
import { titleFromFirstLine } from "./acpModel.js";
import { AcpThread, type ThreadSource, type ThreadState } from "./acpThread.js";
import {
	type AcpConversation,
	acpArchiveConversation,
	acpCreateConversation,
	acpDeleteConversation,
	acpReadMany,
	acpRenameConversation,
} from "./api.js";
import {
	ASK_MANAGER,
	askableProject,
	askManagerItem,
	askTopicText,
	setDraftOpener,
} from "./askManager.js";
import { type MenuItem, openActionMenu } from "./components/actionMenu.js";
import { alertDialog, confirmDialog, promptDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { provenanceBlock } from "./managerProvenance.js";
import { managerDecor } from "./managerThread.js";
import {
	composerNote,
	firstUse,
	managerProjects,
	onManagerInfo,
	readManagerInfo,
} from "./managerTopic.js";
import { readNotices } from "./noticesStore.js";
import { isManagerAgent, isPersonalSpace, managerLabel, managerRef } from "./personalSpace.js";
import { projectName, projectState } from "./projectDirectory.js";
import {
	agentState,
	agentStopped,
	dropConversation,
	managerState,
	mutedIcon,
	onRailChange,
	patchConversation,
	railAgents,
	railConversation,
	railTasksOpen,
	reloadConversations,
	topicInUse,
	topicTitle,
} from "./projectRail.js";
import { depth, navigateProject, projectRouteHash } from "./router.js";
import { skipLink } from "./skipLink.js";
import { setTitlePage } from "./tabTitle.js";
import { epicIds, progress, TYPE, topicGoal } from "./taskModel.js";
import { boardNow, needTasks, onTasks } from "./taskStore.js";
import { openAgentMenu, openTools } from "./toolsView.js";
import {
	archiveTopic as archiveOne,
	inUseDialog,
	inUseLines,
	muteTopic,
	pinTopic,
} from "./topicActions.js";
import { reasonText } from "./topicReasons.js";
import { TopicSearch } from "./topicSearch.js";
import { button, el, syncChildren } from "./ui.js";

const TITLE_MAX = 120;

const root = el("div", "ps-topic");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", "ps-topic-title");
const thread = new AcpThread();
const noteEl = el("p", "pv-status");
noteEl.hidden = true;
// A link to a message that is not in this topic (#147): said above the
// thread until closed; the topic opens where it is read.
const linkNote = el("div", "ps-link-note");
linkNote.setAttribute("role", "status");
linkNote.hidden = true;
const linkNoteText = el("span", undefined, "Ese mensaje ya no está en este tema.");
linkNote.append(
	linkNoteText,
	" ",
	button("Cerrar", "pv-btn", () => {
		linkNote.hidden = true;
		paint();
	}),
);

// ps-conv-head: this header's own phone layout (#329); ps-topic-head is shared.
export const topicHeader = el("div", "pv-header ps-topic-head ps-conv-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titleBox = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title");
titleEl.id = "ps-topic-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub");
// «🔕 Silenciado · Dejar de silenciar», under the title of a silenced topic.
const mutedEl = el("p", "ps-topic-muted");
mutedEl.hidden = true;
const unmuteBtn = button("Dejar de silenciar", "ps-topic-unmute", () => {
	const c = topic();
	if (c) void muteTopic(c, false);
});
mutedEl.append(mutedIcon(), el("span", undefined, " Silenciado · "), unmuteBtn);
titleBox.append(titleEl, skipLink("message"), subEl, mutedEl);
const menuBtn = button(
	"⋯",
	"btn btn-icon pv-menu-btn",
	() => openMenu(),
	"Acciones de la conversación",
);
menuBtn.setAttribute("aria-haspopup", "menu");
// «◆ épica · 1/5»: the epic this topic originated, on the task board (4B).
const goalPill = el("a", "ps-goal-pill");
goalPill.hidden = true;
goalPill.addEventListener("click", (e) => {
	const id = Number(goalPill.dataset.task);
	if (!pid || !id || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid, page: "tasks", taskId: id });
});
// «Buscar en este tema» (#147): a lupa beside the ⋯ on a wide screen; on a
// phone, an item of the ⋯ (the header's row has no room).
const searchBtn = button(
	"",
	"btn btn-icon ps-search-btn",
	() => openSearch(searchBtn),
	"Buscar en este tema",
);
searchBtn.append(fileIcon("search"));
const search = new TopicSearch({
	conversationId: () => cid,
	reveal: (id) => thread.revealMessage(id, { unfold: true }),
	mark: (id) => thread.markSearchHit(id),
	changed: () => paint(),
});
const phoneMq = typeof window !== "undefined" ? window.matchMedia?.("(max-width: 768px)") : null;
function openSearch(opener: HTMLElement | null): void {
	search.open(opener);
}
topicHeader.append(back, titleBox, goalPill, searchBtn, menuBtn);
root.append(noteEl, thread.root);

let pid: string | null = null;
let cid: string | null = null;
/** The Manager's draft is on screen (`#/manager/new`): `cid` is null then. */
let drafting = false;
let state: ThreadState | null = null;
/** Whether the person reached this topic from the project's rail (‹ is then Back). */
let fromRail = false;

// An agent's avatar or name in the thread opens its menu (Files · Git ·
// Terminal · its works). A work's chip `⎇ <id>`: onTopicWork (projectsView).
thread.root.addEventListener("click", (e) => {
	const t = e.target;
	if (!(t instanceof Element)) return;
	const who = t.closest<HTMLElement>(".acp-agent-id[data-agent]");
	// The Manager has no Herramientas here: its session opens from its Técnico.
	if (who?.dataset.agent && !isManagerAgent(who.dataset.agent))
		openAgentMenu(who.dataset.agent, who);
});

thread.titleOf = topicTitle;
// paint() says a failed first read in the status line, with «Reintentar».
thread.readErrorShown = true;
thread.isStopped = agentStopped;
thread.onOpenInbox = (opener) => openInbox(opener);
thread.onOpenTopic = (conversationId, messageId) => {
	if (pid) openTopicAt(pid, conversationId, messageId);
};
thread.taskOf = (id) => {
	const b = boardNow(pid);
	const t = b?.tasks.get(id);
	return t && b
		? { title: t.title, goal: epicIds(b).has(id), kind: TYPE[t.type] ?? "Tarea" }
		: null;
};
thread.onOpenTask = (id) => {
	if (pid) navigateProject({ projectId: pid, page: "tasks", taskId: id });
};
onTasks(() => {
	if (!root.isConnected) return;
	paint();
	thread.titlesChanged();
});
thread.onState = (s) => {
	state = s;
	paint();
	revealPending();
};
onRailChange(() => {
	paint();
	thread.titlesChanged();
});

back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	upToProject(pid);
});

/**
 * Up the stack project → topic: Back when the topic was opened from the
 * rail (what the browser's Back and the gesture do too), otherwise the
 * project in the topic's place — never a second entry of the project.
 */
function upToProject(projectId: string): void {
	if (fromRail && depth() > 0) history.back();
	else navigateProject({ projectId }, { replace: true });
}

const decor = managerDecor({
	repaint: () => {
		if (thread.decor) thread.render();
	},
	message: (id) => thread.messageById(id),
	reveal: (id, conversationId) => {
		if (thread.messageById(id) || !conversationId || conversationId === cid)
			void thread.revealMessage(id, { unfold: true });
		else if (pid) revealInTopic(pid, conversationId, id, false);
	},
});

/** The topic's page element, following topic `conversationId` of project `projectId`. */
export function topicPage(
	projectId: string,
	conversationId: string,
	opener: "rail" | "other",
	messageId?: number,
): HTMLElement {
	if (cid !== conversationId) {
		fromRail = opener === "rail";
		linkNote.hidden = true;
		search.close(false);
	}
	// A reveal is for the visit it was asked in: one left behind by another
	// topic would fire on a later plain visit (#979 review).
	if (pendingReveal && pendingReveal.cid !== conversationId) pendingReveal = null;
	pid = projectId;
	cid = conversationId;
	drafting = false;
	back.href = projectRouteHash({ projectId });
	// The Manager's topics (Etapa 8B): one recipient and no «Para:», its
	// answers with their provenance, a first use when empty.
	const mgr = isPersonalSpace(projectId) ? managerRef() : null;
	thread.fixedRecipient = mgr ? { name: mgr.name } : null;
	thread.resultBody = mgr ? (m, encargos) => provenanceBlock(m.result_text ?? "", encargos) : null;
	// 8C: the requests it sent from this conversation, as cards.
	thread.readsEncargos = mgr !== null;
	thread.emptyContent = mgr ? firstUseEl : null;
	// 8D: its reminders, digests and «Programado» lines, from the data.
	thread.decor = mgr ? decor : null;
	if (mgr) void readNotices();
	const backLabel = mgr ? "Volver a las conversaciones" : "Volver al proyecto";
	back.setAttribute("aria-label", backLabel);
	back.title = backLabel;
	if (mgr) void readManagerInfo();
	if (messageId) {
		// A link to a message (#147): opened once, then the address is the
		// topic's (a reload does not jump again).
		pendingReveal = { cid: conversationId, id: messageId, result: false, link: true };
		linkNote.hidden = true;
		queueMicrotask(() =>
			navigateProject({ projectId, page: "conversation", conversationId }, { replace: true }),
		);
	}
	thread.open({ kind: "conversation", conversationId, projectId }, { around: messageId });
	state = thread.state;
	paint();
	queueMicrotask(revealPending);
	return root;
}

// ── The Manager's draft (8B.1-b §3) ────────────────────────────────────────
//
// «+» in the Manager's space opens an empty topic that does not exist yet: the
// thread with source "draft" (nothing read, nothing created). Its first send
// creates the conversation, titled from the text, then sends to it; leaving
// creates nothing. Its text is kept per tab like any topic's draft.

const draftOf = (projectId: string): ThreadSource => ({ kind: "draft", projectId });

/**
 * The creation the draft's send started: its client request id AND its title,
 * kept until the server confirms one. A retry after a failure sends both
 * unchanged — the same id with another title would be refused as an
 * idempotency conflict, and a new id could create a second topic when the
 * first answer was only lost.
 */
let creation: { crid: string; title: string } | null = null;
/** A text that arrived for a draft already written (Corregir…): offered, not written over it. */
let offer: string | null = null;
/** The draft came with its text written (Corregir…): the first use without suggestions. */
let withText = false;

thread.createTopic = async (text) => {
	const p = pid;
	if (!p) throw new Error("No se pudo crear la conversación. Probá de nuevo.");
	creation ??= { crid: crypto.randomUUID(), title: titleFromFirstLine(text, new Date()) };
	try {
		const c = await acpCreateConversation(p, creation.title, creation.crid);
		creation = null;
		offer = null;
		withText = false;
		patchConversation(c);
		return c;
	} catch (err) {
		const e = err as { code?: string; status?: number };
		// A refusal (4xx) created nothing: the next send is a new creation, titled
		// from what it sends. Only an outcome not known keeps both for its retry.
		if (e.status !== undefined && e.status < 500 && e.code !== "outcome-unknown") creation = null;
		throw new Error(
			e.code === "outcome-unknown" || e.status === undefined
				? "No se pudo confirmar. Volvé a intentar: no se duplica."
				: "No se pudo crear la conversación. Probá de nuevo.",
		);
	}
};
// The address becomes the topic's in the draft's place: Back does not return to an empty draft.
thread.onTopicCreated = (c) =>
	navigateProject(
		{ projectId: c.projectId, page: "conversation", conversationId: c.id },
		{ replace: true },
	);

/**
 * The draft's page of space `projectId`. `opener` "rail": reached by a tap
 * within the space (‹ is then Back).
 */
export function draftPage(projectId: string, opener: "rail" | "other"): HTMLElement {
	if (!drafting || pid !== projectId) {
		fromRail = opener === "rail";
		linkNote.hidden = true;
		search.close(false);
	}
	pendingReveal = null;
	pid = projectId;
	cid = null;
	drafting = true;
	back.href = projectRouteHash({ projectId });
	const mgr = managerRef();
	thread.fixedRecipient = mgr ? { name: mgr.name } : null;
	thread.resultBody = null;
	thread.readsEncargos = false;
	thread.decor = null;
	thread.emptyContent = firstUseEl;
	back.setAttribute("aria-label", "Volver a las conversaciones");
	back.title = "Volver a las conversaciones";
	void readManagerInfo();
	thread.open(draftOf(projectId));
	state = thread.state;
	paint();
	return root;
}

/**
 * Opens the Manager's draft of space `projectId` («+», Corregir…). With
 * `text`: written in it, unsent — unless the draft already holds another
 * text, which is kept and the new one offered over the field.
 */
export function openManagerDraft(projectId: string, text?: string): void {
	const src = draftOf(projectId);
	offer = null;
	withText = text !== undefined;
	if (text !== undefined) {
		const had = thread.draftOf(src);
		if (had.trim() === "") thread.setDraft(src, text);
		else if (had !== text) offer = text;
	}
	navigateProject({ projectId, page: "new" });
	// Already on it (the address did not change): what changed is painted here.
	if (drafting && pid === projectId) paint();
	requestAnimationFrame(() => {
		if (drafting) focusField();
	});
}

setDraftOpener(openManagerDraft);

/** The message box with the caret at the end of what is written (a phone opens its keyboard). */
function focusField(): void {
	const i = thread.input;
	i.focus();
	i.setSelectionRange(i.value.length, i.value.length);
}

/** Where the focus goes when the draft, or the topic it became, comes on screen. */
export function topicField(): HTMLElement {
	return thread.input;
}

// ── Going to a message from elsewhere (Pendientes, a review) ────────────────

/** A message to show once its topic's feed is read («Ver en el tema»). */
let pendingReveal: { cid: string; id: number; result: boolean; link?: boolean } | null = null;

/**
 * Opens topic `conversationId` of project `projectId` at message `id`
 * (its answer's own item when `result`), highlighted.
 */
export function revealInTopic(
	projectId: string,
	conversationId: string,
	id: number,
	result: boolean,
): void {
	pendingReveal = { cid: conversationId, id, result };
	if (cid === conversationId && root.isConnected) revealPending();
	else navigateProject({ projectId, page: "conversation", conversationId });
}

/** A wait's «X»: that topic, at the message that is in course there when it is known. */
export function openTopicAt(
	projectId: string,
	conversationId: string,
	messageId: number | null,
): void {
	if (messageId !== null) revealInTopic(projectId, conversationId, messageId, false);
	else navigateProject({ projectId, page: "conversation", conversationId });
}

function revealPending(): void {
	const p = pendingReveal;
	if (!p || p.cid !== cid || !root.isConnected) return;
	if (state?.feed === "loading") return;
	pendingReveal = null;
	if (state?.feed === "not-found") return;
	// After the frame that lays the feed out (the thread renders on the next one).
	requestAnimationFrame(() => {
		void thread.revealMessage(p.id, { result: p.result, unfold: true }).then((found) => {
			if (found === "missing" && p.link) {
				linkNote.hidden = false;
				paint();
			} else if (found === "earlier")
				thread.showNotice(
					`El mensaje #${p.id} está más atrás en el historial: «Cargar anteriores» sigue buscando.`,
				);
			else if (found === "missing")
				thread.showNotice(`No se encontró el mensaje #${p.id} en este tema.`);
		});
	});
}

/**
 * Where a message's `⎇ <work>` chip leads: Herramientas on that work (3B
 * F4 plugs it in; until then the chip only names the work).
 */
export function onTopicWork(open: ((agent: string, work: string) => void) | null): void {
	thread.onOpenWork = open;
}

/**
 * Files' «Mencionar en el chat» (#895): a link to a file goes into this
 * topic's draft (filesActions.ts sends it as an event: Files does not load
 * the topic's modules). Herramientas then goes back to the topic, whose
 * box gets the focus.
 */
window.addEventListener("st:mention", (e) => {
	const d = (e as CustomEvent<{ conversationId: string; text: string }>).detail;
	if (!d) return;
	thread.insertMention(d.conversationId, d.text);
	// The way back may be synchronous (a replace) or a `history.go` whose
	// popstate comes in a later task — and the topic stays mounted (inert)
	// under Herramientas meanwhile, so being connected proves nothing: the
	// focus counts only if it landed; else try again once the route moved.
	const focusWhenShown = (): boolean => {
		if (cid !== d.conversationId || !root.isConnected) return false;
		thread.input.focus();
		return document.activeElement === thread.input;
	};
	requestAnimationFrame(() => {
		if (focusWhenShown()) return;
		const later = () => requestAnimationFrame(() => void focusWhenShown());
		window.addEventListener("popstate", later, { once: true });
		window.addEventListener("hashchange", later, { once: true });
	});
});

/** «Escribirle un mensaje nuevo»: topic `conversationId`, with `agent` as its recipient. */
export function writeInTopic(projectId: string, conversationId: string, agent: string): void {
	thread.presetRecipients(conversationId, [agent]);
	if (cid !== conversationId || !root.isConnected)
		navigateProject({ projectId, page: "conversation", conversationId });
	requestAnimationFrame(() => thread.input.focus());
}

/** The project list changed (projectsView): what the topic allows may have too. */
export function repaintTopic(): void {
	paint();
}

/** Off screen: stop following (DOM and state kept for a quick return). */
export function suspendTopic(): void {
	// Left before its feed was read: a later plain visit must not jump to it
	// (or say «Ese mensaje ya no está…»). Not in topicPage: the link's own
	// address replacement re-enters it without a messageId.
	pendingReveal = null;
	thread.close();
}

export function resetTopic(): void {
	thread.close();
	pid = null;
	cid = null;
	drafting = false;
	creation = null;
	offer = null;
	state = null;
}

/** The topic as last known: the thread's feed, else the rail's list. */
function topic(): AcpConversation | null {
	if (!cid) return null;
	const fromFeed = state?.conversation?.id === cid ? state.conversation : null;
	return fromFeed ?? railConversation(cid);
}

function paint(): void {
	if (pid && drafting) {
		paintDraft(pid);
		return;
	}
	if (!pid || !cid) return;
	const c = topic();
	const missing = state?.feed === "not-found";
	const title = c?.title ?? (missing ? "Conversación no encontrada" : "Conversación");
	if (titleEl.textContent !== title) titleEl.textContent = title;
	if (root.isConnected) setTitlePage(title);
	titleEl.title = title;
	const mgr = isPersonalSpace(pid);
	paintManagerNote(mgr);
	// "Proyecto · @a trabajando": who works here now, in the fixed words.
	// The Manager's: «Manager · <its word>» (ux-manager §8, §11.6).
	const word = mgr ? managerState() : null;
	const here = railAgents()
		.filter((a) => a.projectId === pid)
		.filter((a) => agentState(a).label.startsWith("trabajando aquí"))
		.map((a) => `@${a.name} trabajando`);
	const sub = mgr
		? [managerLabel(), word?.label ?? ""].filter(Boolean).join(" · ")
		: [projectName(pid) ?? "", ...here].filter(Boolean).join(" · ");
	if (subEl.textContent !== sub) subEl.textContent = sub;
	paintGoal(pid, cid);
	const isArchived = Boolean(c?.archivedAt);
	mutedEl.hidden = !c?.mutedAt || isArchived;
	// The topic says nothing of its project: only a project the list confirms
	// takes messages (#695). Gone (archived, or not there) reads like an
	// archived topic; not confirmed yet (list unread or its read failed) only
	// locks the box — a lock, never a hide, so a draft stays in sight.
	const project = projectState(pid);
	const projectGone = project === "gone";
	menuBtn.hidden = !c || isArchived || missing || projectGone;
	// Searching reads, so an archived topic is searched too.
	searchBtn.hidden = !c || missing;
	// An archived topic is read here, without a message box; a missing one says so.
	thread.setComposer(
		missing || isArchived || projectGone ? "off" : c && project === "active" ? "on" : "disabled",
	);
	const note = missing
		? "Esta conversación no existe o ya no está en este proyecto."
		: projectGone
			? "Proyecto archivado o inexistente · solo lectura"
			: isArchived
				? "Conversación archivada · solo lectura"
				: state?.feed === "error"
					? mgr
						? "No se pudo leer la conversación. Lo que escribiste no se perdió."
						: "No se pudo cargar la conversación."
					: project === "error"
						? "No se pudo leer la lista de proyectos; se vuelve a intentar sola."
						: "";
	noteEl.hidden = note === "";
	noteEl.classList.toggle("pv-status-error", missing || state?.feed === "error");
	if (noteEl.textContent !== note) {
		const parts: Array<string | HTMLElement> = [note];
		if (state?.feed === "error")
			parts.push(
				" ",
				button("Reintentar", "pv-btn", () => thread.retry()),
			);
		noteEl.replaceChildren(...parts);
	}
	thread.root.hidden = missing;
	syncChildren(
		root,
		headerInPage
			? [topicHeader, ...(search.isOpen ? [search.root] : []), noteEl, linkNote, thread.root]
			: [...(search.isOpen ? [search.root] : []), noteEl, linkNote, thread.root],
	);
}

/** The draft: a topic's page with nothing to name, rename or search yet (ux-8b1b-detalle §7.2). */
function paintDraft(p: string): void {
	const title = "Conversación nueva";
	if (titleEl.textContent !== title) titleEl.textContent = title;
	titleEl.title = title;
	if (root.isConnected) setTitlePage(title);
	const sub = "Se crea al enviar el primer mensaje.";
	if (subEl.textContent !== sub) subEl.textContent = sub;
	paintManagerNote(true);
	goalPill.hidden = true;
	mutedEl.hidden = true;
	menuBtn.hidden = true;
	searchBtn.hidden = true;
	thread.setComposer(projectState(p) === "active" ? "on" : "disabled");
	noteEl.hidden = true;
	linkNote.hidden = true;
	thread.root.hidden = false;
	syncChildren(root, headerInPage ? [topicHeader, noteEl, thread.root] : [noteEl, thread.root]);
}

/**
 * The tasks are read only for a project that has some to name: open ones
 * (the rail's counts) or a message here that belongs to one.
 */
function paintGoal(p: string, c: string): void {
	if (root.isConnected && (railTasksOpen() || thread.hasTasks())) needTasks(p);
	const b = boardNow(p);
	const g = b && topicGoal(b, c);
	goalPill.hidden = !g;
	if (!b || !g) return;
	const far = progress(g);
	const count = far.total ? `${far.done}/${far.total}` : "";
	const said = JSON.stringify([g.id, g.title, count]);
	if (goalPill.dataset.said === said) return;
	goalPill.dataset.said = said;
	goalPill.dataset.task = String(g.id);
	goalPill.href = projectRouteHash({ projectId: p, page: "tasks", taskId: g.id });
	goalPill.title = `Épica #${g.id} ${g.title}`;
	goalPill.setAttribute(
		"aria-label",
		`Épica ${g.title}${count ? `, ${count} terminadas` : ""}: abrir en el tablero`,
	);
	goalPill.replaceChildren("◆ ", el("span", "ps-goal-name", g.title));
	if (count) goalPill.append(el("span", "ps-goal-sep", " · "), el("span", "ps-goal-count", count));
}

/**
 * The Manager's line over the field: rebuilt only when what it says changes
 * (a rebuild would drop the focus from its button on every agents' read).
 */
let noteSaid = "";

/** The first use, kept while what it says holds (a render must not drop its buttons' focus). */
let firstUseKept: { key: string; el: HTMLElement } | null = null;
function firstUseEl(): HTMLElement {
	const bare = drafting && withText;
	const key = JSON.stringify([cid, managerProjects(), bare]);
	if (firstUseKept?.key !== key)
		firstUseKept = { key, el: firstUse(bare ? null : (text) => thread.fillDraft(text)) };
	return firstUseKept.el;
}
function paintManagerNote(on: boolean): void {
	const a = on ? (railAgents().find((x) => isManagerAgent(x.name)) ?? null) : null;
	const stopped = a ? agentStopped(a.name) : false;
	const offered = drafting ? offer : null;
	const said = JSON.stringify([
		a?.name,
		a?.authRequired,
		a?.loginMethods?.map((m) => m.id),
		stopped,
		offered,
	]);
	if (said === noteSaid) return;
	noteSaid = said;
	const note = composerNote(a, stopped, () => {
		noteSaid = "";
		paint();
	});
	const lines = [note, offered === null ? null : offerLine(offered)].filter(
		(x): x is HTMLElement => x !== null,
	);
	thread.composerNote.replaceChildren(...lines);
	thread.composerNote.hidden = lines.length === 0;
}

/** «Tenías un borrador sin enviar.»: the new text replaces it only if the person says so. */
function offerLine(text: string): HTMLElement {
	const line = el("p", "pset-note", "Tenías un borrador sin enviar. ");
	line.append(
		button("Reemplazar por el texto nuevo", "btn sm", () => {
			if (pid) thread.setDraft(draftOf(pid), text);
			offer = null;
			paint();
			focusField();
		}),
	);
	return line;
}
onManagerInfo(() => {
	if (root.isConnected && isPersonalSpace(pid)) thread.titlesChanged();
});

/**
 * Where the header row goes: on top of the topic (wide), or out of it — on
 * a phone projectsView puts it in the app's header, in the session bar's place.
 */
let headerInPage = true;
export function placeTopicHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && topicHeader.parentElement === root) topicHeader.remove();
	paint();
}

function openMenu(): void {
	const c = topic();
	if (!c) return;
	openTopicMenu(c, menuBtn, [
		// Herramientas: the agents of the project, the ones working here first.
		...teamForTools().map((name) => ({
			id: `t:${name}`,
			label: `Herramientas de @${name}`,
			hint: "Files · Git · Terminal",
		})),
		...(phoneMq?.matches ? [{ id: "search", label: "Buscar en el tema" }] : []),
	]);
}

/**
 * A live topic's ONE list of actions (DESIGN.md CMP-11): its header's ⋯ and
 * its rail row's ⋯ draw the same items. `lead`: what only the header adds
 * before them (Herramientas, search), handled here too.
 */
export function openTopicMenu(
	c: AcpConversation,
	opener: HTMLElement,
	lead: MenuItem[] = [],
): void {
	// What the rail already knows keeps the two destructive actions off,
	// with the reason in sight; the rest (an open task) the server's 409 says.
	const busy = topicInUse(c);
	const reason = busy ? `${capitalised(reasonText(busy))}.` : undefined;
	// The Manager has no Actividad (silencing would mean nothing) and no Archivo:
	// its archived topics are under «Ver archivadas» (ux-manager §11.1).
	const manager = isPersonalSpace(c.projectId);
	const ask = askableProject(c.projectId);
	openActionMenu({
		title: c.title,
		opener,
		anchor: opener,
		anchorAlign: "end",
		className: "menu-hint-below",
		items: [
			...lead,
			...((c.unread ?? 0) > 0 ? [{ id: "read", label: "Marcar como leída" }] : []),
			c.pinnedAt ? { id: "unpin", label: "Desfijar" } : { id: "pin", label: "Fijar arriba" },
			{ id: "rename", label: "Renombrar…" },
			...(manager
				? []
				: [
						c.mutedAt
							? { id: "unmute", label: "Dejar de silenciar" }
							: {
									id: "mute",
									label: "Silenciar",
									hint: "Sus resultados no aparecen en Actividad; preguntas e interrupciones sí.",
								},
					]),
			...(ask ? [askManagerItem()] : []),
			{
				id: "archive",
				label: "Archivar…",
				kind: "danger",
				sepBefore: true,
				hint: `Sale de la lista; su historial sigue legible en ${manager ? "«Ver archivadas»" : "Archivo"}.`,
				enabled: !busy,
				reason,
			},
			{ id: "delete", label: "Eliminar…", kind: "danger", enabled: !busy, reason },
		],
		onPick: (id) => {
			if (id.startsWith("t:")) openTools({ agent: id.slice(2), work: null, tool: "files" });
			else if (id === "search") openSearch(opener);
			else if (id === "read") void readTopic(c);
			else if (id === "pin" || id === "unpin") void pinTopic(c, id === "pin");
			else if (id === "rename") void renameTopic(c);
			else if (id === "mute" || id === "unmute") void muteTopic(c, id === "mute");
			else if (id === "archive") void archiveTopic(c);
			else if (id === "delete") void deleteLiveTopic(c);
			else if (id === ASK_MANAGER && ask)
				openManagerDraft(ask.space, askTopicText(c.title, ask.project));
		},
	});
}

const capitalised = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** «Marcar como leída»: up to what the topic lists (the server's), never «now». */
async function readTopic(c: AcpConversation): Promise<void> {
	try {
		const r = await acpReadMany([c.id]);
		if (r.done.includes(c.id)) patchConversation({ ...c, unread: 0 });
		void reloadConversations();
	} catch (err) {
		showToast(refusal(err, "No se pudo marcar como leída"), true);
	}
}

/** The project's agents, the ones working in this topic first (none in the Manager's). */
function teamForTools(): string[] {
	if (isPersonalSpace(pid)) return [];
	const team = railAgents().filter((a) => a.projectId === pid);
	const here = (a: (typeof team)[number]) =>
		a.runningIn?.some((r) => r.conversationId === cid) === true;
	return [...team.filter(here), ...team.filter((a) => !here(a))].map((a) => a.name);
}

function titleProblem(v: string): string | null {
	const t = v.trim();
	return t === ""
		? "Poné un título"
		: [...t].length > TITLE_MAX
			? `Hasta ${TITLE_MAX} caracteres`
			: null;
}

/**
 * «Conversación nueva» (and «Continuar en una conversación nueva», the
 * Archive's): the title, then the topic — shown in the rail at once. Null
 * when cancelled. One id per dialog: a retry after an unknown outcome is
 * the same topic.
 */
export async function newTopicDialog(
	projectId: string,
	opts: { title?: string; initial?: string } = {},
): Promise<AcpConversation | null> {
	const clientRequestId = crypto.randomUUID();
	let created: AcpConversation | null = null;
	await promptDialog({
		title: opts.title ?? "Conversación nueva",
		label: "Título",
		initialValue: opts.initial ? [...opts.initial].slice(0, TITLE_MAX).join("") : undefined,
		confirmLabel: "Crear",
		cancelLabel: "Cancelar",
		validate: titleProblem,
		onConfirm: async (v) => {
			try {
				const c = await acpCreateConversation(projectId, v.trim(), clientRequestId);
				patchConversation(c);
				created = c;
				return null;
			} catch (err) {
				const e = err as { code?: string };
				return e.code === "outcome-unknown"
					? "No se pudo confirmar. Volvé a intentar: no se duplica."
					: refusal(err, "No se pudo crear");
			}
		},
	});
	return created;
}

async function renameTopic(c: AcpConversation): Promise<void> {
	let done: AcpConversation | null = null;
	await promptDialog({
		title: "Renombrar conversación",
		label: "Título",
		initialValue: c.title,
		confirmLabel: "Renombrar",
		cancelLabel: "Cancelar",
		validate: titleProblem,
		onConfirm: async (v) => {
			try {
				done = await acpRenameConversation(c.id, v.trim());
				return null;
			} catch (err) {
				return refusal(err, "No se pudo renombrar");
			}
		},
	});
	if (done) {
		patchConversation(done);
		showToast("Conversación renombrada");
	}
}

async function archiveTopic(c: AcpConversation): Promise<void> {
	const ok = await confirmDialog({
		cancelLabel: "Cancelar",
		title: `Archivar «${c.title}»`,
		message: `Sale de la lista de conversaciones y no admite mensajes nuevos. Su historial sigue legible en ${
			isPersonalSpace(c.projectId)
				? `«Ver archivadas», en la lista de ${managerLabel()}`
				: "Archivo, en el panel del proyecto"
		}.`,
		confirmLabel: "Archivar",
		danger: true,
	}).catch(() => false);
	if (!ok) return;
	// In use: a dialog with each reason and where to act (topicActions.ts).
	// The project, in the topic's place: an archived topic is not where one writes.
	if ((await archiveOne(c)) && cid === c.id && pid) upToProject(pid);
}

/**
 * «Eliminar definitivamente» an ARCHIVED topic (#13): never one tap — the
 * person types its title. Nothing in course is touched: the server refuses
 * with the reasons, which stay on screen in a dialog. True when deleted.
 */
export async function deleteTopic(c: AcpConversation): Promise<boolean> {
	const ok = await confirmDelete(c, false);
	if (!ok) return false;
	try {
		await acpDeleteConversation(c.id);
		dropConversation(c.id);
		showToast(`Se eliminó «${c.title}».`);
		if (cid === c.id && pid) upToProject(pid);
		return true;
	} catch (err) {
		const e = err as { code?: string; body?: { reasons?: string[]; taskIds?: number[] } };
		if (e.code === "in-use") await inUseDialog("eliminar", c, e.body ?? {});
		else if (e.code === "not-archived") showToast("Archivá el tema primero.", true);
		else showToast(refusal(err, "No se pudo eliminar"), true);
		return false;
	}
}

/**
 * «Eliminar…» a LIVE topic (DESIGN.md DEC-35): archive, then delete, with
 * ONE confirmation that asks for its title — the archived topic's dialog,
 * saying it is archived first. Never left half-way unexplained: archiving
 * refused (`in-use`) changes nothing and shows the reasons; archived but
 * not deleted says so, and where it is now (the API cannot unarchive).
 */
async function deleteLiveTopic(c: AcpConversation): Promise<void> {
	if (!(await confirmDelete(c, true))) return;
	let archivedRow: AcpConversation;
	try {
		archivedRow = await acpArchiveConversation(c.id);
	} catch (err) {
		const e = err as {
			status?: number;
			code?: string;
			body?: { reasons?: string[]; taskIds?: number[] };
		};
		if (e.code === "in-use") await inUseDialog("eliminar", c, e.body ?? {});
		else if (e.status === 404) {
			dropConversation(c.id);
			showToast("Ese tema ya no existe", true);
		} else showToast(refusal(err, "No se pudo eliminar"), true);
		return;
	}
	patchConversation(archivedRow);
	try {
		await acpDeleteConversation(c.id);
	} catch (err) {
		const e = err as {
			status?: number;
			code?: string;
			body?: { reasons?: string[]; taskIds?: number[] };
		};
		// No answer (network, timeout): the deletion may or may not have
		// happened — say so, never «quedó archivada», and show what the server has.
		if (e.status === undefined) {
			await alertDialog({
				title: "No sabemos si se eliminó",
				message: `«${c.title}» se archivó; la respuesta al borrado no llegó.`,
				after: "Revisá Archivo: si sigue ahí, podés eliminarla desde su ⋯.",
				okLabel: "Entendido",
			});
			void reloadConversations();
			if (cid === c.id && pid) upToProject(pid);
			return;
		}
		// 404: it is gone already — deleted, as asked.
		if (e.status !== 404) {
			await alertDialog({
				title: "Quedó archivada, no eliminada",
				message:
					e.code === "in-use"
						? `«${c.title}» se archivó, pero no se pudo eliminar:`
						: `«${c.title}» se archivó, pero no se pudo eliminar: ${refusal(err, "No se pudo eliminar")}`,
				lines: e.code === "in-use" ? inUseLines(c, e.body ?? {}) : undefined,
				after: "La encontrás en Archivo, en el panel del proyecto.",
				okLabel: "Entendido",
			});
			if (cid === c.id && pid) upToProject(pid);
			return;
		}
	}
	dropConversation(c.id);
	refreshInbox();
	showToast(`Se eliminó «${c.title}».`);
	if (cid === c.id && pid) upToProject(pid);
}

/** The one confirmation of a deletion (DEC-2): it asks for the title. */
function confirmDelete(c: AcpConversation, live: boolean): Promise<boolean> {
	return confirmDialog({
		cancelLabel: "Cancelar",
		title: live ? "Eliminar la conversación" : "Eliminar el tema definitivamente",
		message: `Se borran todos los mensajes de «${c.title}»: los tuyos, las respuestas de los agentes y las consultas entre agentes, con sus preguntas. Las interrupciones sin revisar también se borran y salen de Pendientes.\n\nSe conservan las tareas y su historial, los trabajos (worktrees y ramas) y los transcripts de los agentes.\n\n${
			live
				? "Primero se archiva y después se elimina. Si algo sigue en curso no se toca nada y te decimos qué. No se puede deshacer desde la app."
				: "No se puede deshacer desde la app."
		}`,
		confirmLabel: live ? "Eliminar" : "Eliminar definitivamente",
		requireText: { expected: c.title, label: `Escribí «${c.title}» para confirmar` },
	}).catch(() => false);
}

/** Fixed words for a refused write (never the server's code alone). */
export function refusal(err: unknown, what: string): string {
	const e = err as { status?: number; code?: string };
	if (e.status === undefined) return "No se pudo conectar. Volvé a intentar.";
	if (e.code === "invalid-title")
		return `Título inválido: 1–${TITLE_MAX} caracteres, sin caracteres de control.`;
	if (e.status === 404) return "La conversación ya no existe.";
	return `${what} (${e.code ?? e.status}).`;
}
