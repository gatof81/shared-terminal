// acpInbox.ts — Pendientes (PROPUESTA §4, #893 R-A §2): one inbox for every
// project, opened from the header's icon (its count = what requires the
// person's action) on every screen. Two tabs, both grouped by project (the
// one with the newest item first; «Sin proyecto» last) and then by topic
// (what has no topic: «Archivo · @agente» in its project):
//
//   - «Requiere tu decisión»: open questions (answered right here, the same
//     card as in the thread); interrupted runs not reviewed (revisión UI §14:
//     each row says what happened, whether the agent left a report, that
//     nothing runs any more and what the agent does now; with a report
//     «Dar por revisada» is one tap) — those of agents that no longer exist
//     (not in the registry — never guessed from a name) are one grouped row
//     at the end, and «Dar por revisadas…» reviews them all after a summary,
//     in ONE request (#893 R-B); nothing here ever requeues —; per
//     project the tasks waiting for the person's approval and the spent
//     budgets («Ampliar…»); and at the end «Para ver»: what only needs a
//     look (interruptions with a finished report, held and unreadable
//     results). The tab and the header's badge count only decisions
//     (waitsModel, I-15).
//   - «Actividad»: ONE row per topic with results not seen yet (not one per
//     result), its ⋯ «Marcar como leído» (the topic's read mark), «Silenciar
//     tema» and «Archivar tema…»; each project's «Marcar como leído» and the
//     foot's «Marcar todo como leído» are one request each.
//
// The first tab shown is «Requiere tu decisión» when it has something, else
// «Actividad»; the one the person picks is kept while the page lives. The
// tabs count with /inbox's real `totals`; a list cut at INBOX_MAX says so in
// its foot. «Abrir tema ›» opens the topic at its first item highlighted (the
// Archive's chat for what was written before topics). It is a dialog
// (components/dialog.ts): over everything, `inert` underneath, so the
// terminal under it keeps its box — opening or closing it sends no resize.

import { inboxNow, onInbox, refreshInbox } from "./acpInboxStore.js";
import { liveBanner } from "./acpLiveBanner.js";
import {
	agentHue,
	agentInitial,
	agentNow,
	answerText,
	interruptSummary,
	interruptTitle,
	questionForm,
	reportState,
	splitByAgent,
} from "./acpModel.js";
import { questionCard } from "./acpQuestionCard.js";
import { acpAgentsLoaded, acpEntryByName } from "./acpRegistry.js";
import { clockTime, openReview } from "./acpReview.js";
import {
	type AcpInbox,
	type AcpInboxBudget,
	type AcpMessage,
	type AcpQuestion,
	acpConversations,
	acpDismissBudgetWarning,
	acpReadAll,
	acpReadConversation,
	acpReview,
	acpReviewMany,
	acpReviewWait,
	acpTask,
	type BatchResult,
	type ExternalWait,
} from "./api.js";
import { continuationCapOf, ensureAutomation, onAutomation } from "./automationStore.js";
import { percentText } from "./budgetModel.js";
import { openActionMenu } from "./components/actionMenu.js";
import { createDialog, type Dialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { continuationWhat, waitContinuation } from "./continuationModel.js";
import { relativeDate } from "./format.js";
import { projectName } from "./projectDirectory.js";
import { navigateProject } from "./router.js";
import { refsAsText } from "./sharedRefs.js";
import { openBudget } from "./taskActions.js";
import { icon } from "./taskIcons.js";
import { archiveTopic, muteTopic } from "./topicActions.js";
import { el, syncChildren } from "./ui.js";
import {
	pendingAction,
	pendingText,
	unreadableReason,
	waitOutcome,
	waitWhat,
} from "./waitModel.js";
import { badgeName, inboxWaits, interruptionDecides } from "./waitsModel.js";

/** What GET /inbox lists at most of each kind (conversations.ts INBOX_MAX). */
const INBOX_MAX = 200;

type GoTarget = {
	id: number;
	conversationId: string | null;
	projectId: string | null;
	agent: string;
};

export interface InboxHooks {
	/** «Ver en el tema»: the topic (or the Archive's chat) at message `id`. */
	goTo: (target: GoTarget, opts: { result: boolean }) => void;
	/** Whether `goTo` has somewhere to go (an agent's Archive needs its project). */
	canGo?: (target: GoTarget) => boolean;
	/** A topic's title the page already knows (the shown project's). */
	titleOf: (conversationId: string) => string | null;
}

let hooks: InboxHooks = { goTo: () => {}, titleOf: () => null };

export function configureInbox(h: InboxHooks): void {
	hooks = h;
}

// ── The header's icon ───────────────────────────────────────────────────────

/** Wires `#inbox-btn` (index.html): opens the panel, shows the count. */
export function mountInboxButton(): void {
	const btn = document.getElementById("inbox-btn");
	if (!btn || btn.dataset.wired) return;
	btn.dataset.wired = "1";
	btn.addEventListener("click", () => openInbox(btn));
	const paint = () => {
		// Only decisions get a badge; what is only to see is in its name (I-15).
		const w = inboxWaits(inboxNow());
		const n = w.decisions;
		const badge = btn.querySelector<HTMLElement>(".inbox-count");
		if (badge) {
			badge.textContent = n > 99 ? "99+" : n > 0 ? String(n) : "";
			badge.hidden = n === 0;
		}
		btn.setAttribute("aria-label", badgeName(w));
		btn.title = n ? `Pendientes (${n})` : "Pendientes";
	};
	onInbox(paint);
	paint();
}

// ── The panel ───────────────────────────────────────────────────────────────

let dialog: Dialog | null = null;
let root: HTMLElement | null = null;
let listEl: HTMLElement | null = null;
let closeEl: HTMLElement | null = null;
let tabEls: Record<Tab, HTMLButtonElement> | null = null;
/** ≤ 400 px: «Decidir» / «Actividad · N» (the counts stay whole). */
const NARROW = typeof window !== "undefined" ? window.matchMedia?.("(max-width: 400px)") : null;
let lastTabs: Parameters<typeof paintTabs> | null = null;
NARROW?.addEventListener?.("change", () => {
	if (lastTabs) paintTabs(...lastTabs);
});

type Tab = "decide" | "activity";
/** The tab the person picked (kept while the page lives); null: judged at each opening. */
let chosenTab: Tab | null = null;
/** The tab on screen in this opening; null until the inbox was read. */
let tab: Tab | null = null;
/** Tasks waiting for the person's approval, by project (/inbox's `tasksAwaiting`). */
function tasksAwaiting(): Map<string, number> {
	return new Map((inboxNow()?.tasksAwaiting ?? []).map((t) => [t.projectId, t.count]));
}
let unsub: (() => void) | null = null;
/** Bumped per opening: an answer that lands after the panel closed changes nothing. */
let openGen = 0;

/**
 * Pendientes that scales (#907 A5): a question is one folded row (≤ 96 px)
 * until the person opens it, and a topic shows its first PER_TOPIC items
 * then «Ver N más». Both kept while the panel is open.
 */
const PER_TOPIC = 20;
const unfolded = new Set<number>();
const topicsOpen = new Set<string>();

/** Question cards and rows kept across renders (typed answers and focus survive a refresh). */
const cards = new Map<number, { state: string; el: HTMLElement }>();

type InboxQuestion = AcpQuestion & { conversation_id: string | null; project_id: string | null };
/**
 * Questions answered from this panel, kept on screen for a moment as
 * «✓ Respondida: …» where the person was looking — the inbox read that
 * follows no longer lists them, and a row that just vanished says nothing.
 */
const answered = new Map<number, { q: InboxQuestion; said: string }>();
const ANSWERED_MS = 1500;
const rows = new Map<string, { sig: string; el: HTMLElement }>();

/** Topic titles of other projects, read once per project while the panel needs them. */
const titles = new Map<string, string>();
const titlesRead = new Set<string>();

/**
 * `question`: the one question to answer (the Tablero's «Responder»): the
 * panel opens on «Decidir» with that question's card open, in view and
 * focused as soon as it is listed — not Pendientes in general.
 */
export function openInbox(opener?: Element | null, opts: { question?: number } = {}): void {
	if (dialog?.isOpen()) return;
	build();
	openGen++;
	cards.clear();
	rows.clear();
	answered.clear();
	unfolded.clear();
	topicsOpen.clear();
	focusQuestion = opts.question ?? null;
	if (focusQuestion !== null) unfolded.add(focusQuestion);
	tab = focusQuestion !== null ? "decide" : chosenTab;
	readAll = null;
	render();
	refreshInbox(0);
	const onInboxChange = onInbox(() => render());
	// A held continuation's sentence says the project's cap once its page is read.
	const onCaps = onAutomation(() => render());
	// The registry (who exists, what each agent does now) repaints the rows too.
	const onAgents = () => render();
	window.addEventListener("st:acp-agents", onAgents);
	window.addEventListener("st:acp-status", onAgents);
	unsub = () => {
		onInboxChange();
		onCaps();
		window.removeEventListener("st:acp-agents", onAgents);
		window.removeEventListener("st:acp-status", onAgents);
	};
	// Wide: the panel opens by what opened it — under the header's icon on
	// the right, else on the left.
	const fromHeader = opener instanceof Element && opener.id === "inbox-btn";
	root!.classList.toggle("from-header", fromHeader);
	dialog!.open(opener ?? document.activeElement);
	// After the dialog's own first focus (its close button).
	if (focusQuestion !== null) requestAnimationFrame(focusAskedQuestion);
}

/** The question `openInbox` was asked for, until its card took the focus once. */
let focusQuestion: number | null = null;

function focusAskedQuestion(): void {
	if (focusQuestion === null || !dialog?.isOpen()) return;
	const card = listEl?.querySelector<HTMLElement>(`[data-question="${focusQuestion}"]`);
	const field = card?.querySelector<HTMLElement>(
		":is(input, textarea, select, button):not(:disabled)",
	);
	if (!card || !field) return;
	focusQuestion = null;
	card.scrollIntoView?.({ block: "nearest" });
	field.focus({ preventScroll: true });
}

export function closeInbox(): void {
	dialog?.close();
}

function build(): void {
	if (root) return;
	root = el("div", "modal acp-inbox");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card acp-inbox-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", "acp-inbox-title");
	const header = el("div", "modal-header acp-inbox-head");
	const title = el("h2", undefined, "Pendientes");
	title.id = "acp-inbox-title";
	const scope = el("span", "acp-inbox-scope", "todos los proyectos");
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar Pendientes");
	close.setAttribute("data-close-modal", "");
	closeEl = close;
	const titles = el("div", "acp-inbox-titles");
	titles.append(title, scope);
	header.append(titles, close);
	listEl = el("div", "acp-inbox-body");
	listEl.setAttribute("role", "tabpanel");
	listEl.id = "acp-inbox-panel";
	card.append(header, liveBanner(), tabStrip(), listEl);
	root.append(backdrop, card);
	document.body.append(root);
	dialog = createDialog(root, {
		history: true,
		initialFocus: () => close,
		onClose: () => {
			unsub?.();
			unsub = null;
			openGen++;
			focusQuestion = null;
		},
	});
}

/**
 * «Proyecto › Tema», or for what has no topic «Proyecto › Archivo › <chat>»:
 * the previous Project Chat, or `agent`'s direct messages — in the Archive
 * of the project the agent is in now (none: «Archivo › @x · chat individual»).
 */
function whereOf(projectId: string | null, conversationId: string | null, agent: string): string {
	if (!conversationId) {
		const chat = projectId ? "Project Chat anterior" : `@${agent} · chat individual`;
		const pid = projectId ?? acpEntryByName(agent)?.projectId ?? null;
		const name = pid ? projectName(pid) : null;
		return name ? `${name} › Archivo › ${chat}` : `Archivo › ${chat}`;
	}
	const p = projectId ? projectName(projectId) : null;
	let t: string | null = null;
	if (conversationId) {
		t = hooks.titleOf(conversationId) ?? titles.get(conversationId) ?? null;
		if (t === null && projectId && !titlesRead.has(projectId)) void readTitles(projectId);
	}
	const topic = t ?? "Conversación";
	return p ? `${p} › ${topic}` : topic;
}

async function readTitles(projectId: string): Promise<void> {
	titlesRead.add(projectId);
	try {
		const [live, old] = await Promise.all([
			acpConversations(projectId),
			acpConversations(projectId, true),
		]);
		for (const c of [...live, ...old]) titles.set(c.id, c.title);
		if (dialog?.isOpen()) render();
	} catch {
		titlesRead.delete(projectId);
	}
}

const byTime =
	(at: (x: { created_at: string; finished_at?: string | null }) => string) =>
	(a: { created_at: string; finished_at?: string | null }, b: typeof a) =>
		Date.parse(at(a)) - Date.parse(at(b));

/** Does agent `name` exist? null while the registry has not been read (nothing is «gone» then). */
function agentExists(name: string): boolean | null {
	return acpAgentsLoaded() ? acpEntryByName(name) !== null : null;
}

// ── Tabs ────────────────────────────────────────────────────────────────────

function tabStrip(): HTMLElement {
	const strip = el("div", "acp-inbox-tabs");
	strip.setAttribute("role", "tablist");
	strip.setAttribute("aria-label", "Pendientes");
	const make = (t: Tab): HTMLButtonElement => {
		const b = el("button", "acp-inbox-tab");
		b.type = "button";
		b.id = `acp-inbox-tab-${t}`;
		b.setAttribute("role", "tab");
		b.setAttribute("aria-controls", "acp-inbox-panel");
		b.addEventListener("click", () => pickTab(t));
		return b;
	};
	tabEls = { decide: make("decide"), activity: make("activity") };
	// Arrow keys move between the two tabs (WAI-ARIA tabs, automatic activation).
	strip.addEventListener("keydown", (e) => {
		if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
		e.preventDefault();
		const next: Tab =
			e.key === "Home"
				? "decide"
				: e.key === "End"
					? "activity"
					: tab === "decide"
						? "activity"
						: "decide";
		pickTab(next);
		tabEls?.[next].focus();
	});
	strip.append(tabEls.decide, tabEls.activity);
	return strip;
}

function pickTab(t: Tab): void {
	chosenTab = t;
	if (tab === t) return;
	tab = t;
	render();
	listEl?.scrollTo?.({ top: 0 });
}

/**
 * The tabs: «Requiere tu decisión» with the real total (/inbox's `totals`;
 * «200+» only when the server did not say it), «Actividad» with the topics
 * listed — «N+ temas» when unseen results remain past the page (its foot says
 * how many), «200+» when a full page left no topic to list (#108).
 */
function paintTabs(
	decide: number,
	toSee: boolean,
	decideCapped: boolean,
	topics: number,
	activityMore: boolean,
): void {
	lastTabs = [decide, toSee, decideCapped, topics, activityMore];
	if (!tabEls) return;
	// The name gives way (ellipsis), never the count: two spans (#907 M3).
	// A narrow phone gets the short names.
	const narrow = NARROW?.matches ?? false;
	const label = (tabBtn: HTMLElement, name: string, count: string) => {
		const nameEl = document.createElement("span");
		nameEl.className = "acp-inbox-tab-name";
		nameEl.textContent = name;
		const countEl = document.createElement("span");
		countEl.className = "acp-inbox-tab-n";
		countEl.textContent = count;
		tabBtn.replaceChildren(nameEl, ...(count ? [countEl] : []));
	};
	label(
		tabEls.decide,
		narrow ? "Decidir" : "Requiere tu decisión",
		// Only decisions count; with only things to see it says «· 0» (I-15).
		decideCapped ? ` · ${INBOX_MAX}+` : decide > 0 || toSee ? ` · ${decide}` : "",
	);
	label(
		tabEls.activity,
		"Actividad",
		topics > 0
			? ` · ${topics}${activityMore ? "+" : ""} ${topics === 1 && !activityMore ? "tema" : "temas"}`
			: activityMore
				? ` · ${INBOX_MAX}+`
				: "",
	);
	for (const t of ["decide", "activity"] as const) {
		const on = tab === t;
		tabEls[t].setAttribute("aria-selected", String(on));
		tabEls[t].tabIndex = on ? 0 : -1;
	}
	listEl?.setAttribute("aria-labelledby", `acp-inbox-tab-${tab ?? "decide"}`);
}

// ── Grouping ────────────────────────────────────────────────────────────────

interface TopicGroup {
	key: string;
	title: string;
	/** Where «Abrir tema ›» goes: the topic's first item. */
	go: GoTarget;
	latest: number;
	nodes: HTMLElement[];
}
interface ProjectGroup {
	/** The project's id; "" = «Sin proyecto». */
	pid: string;
	latest: number;
	topics: Map<string, TopicGroup>;
}

/** The project something belongs to: its topic's, else (the Archive) its agent's now. */
function projectOf(projectId: string | null, conversationId: string | null, agent: string): string {
	if (conversationId || projectId) return projectId ?? "";
	return acpEntryByName(agent)?.projectId ?? "";
}

function topicTitleOf(projectId: string, conversationId: string | null, agent: string): string {
	if (!conversationId) return `Archivo · @${agent}`;
	const t = hooks.titleOf(conversationId) ?? titles.get(conversationId) ?? null;
	if (t === null && projectId && !titlesRead.has(projectId)) void readTitles(projectId);
	return t ?? "Conversación";
}

class Groups {
	readonly byProject = new Map<string, ProjectGroup>();

	/** `prefix`: a topic can be in two lists (decisions, «Para ver»); its keys stay apart. */
	constructor(private readonly prefix = "") {}

	add(target: GoTarget, at: string, node: HTMLElement): void {
		const pid = projectOf(target.projectId, target.conversationId, target.agent);
		const t = Date.parse(at) || 0;
		let p = this.byProject.get(pid);
		if (!p) {
			p = { pid, latest: 0, topics: new Map() };
			this.byProject.set(pid, p);
		}
		p.latest = Math.max(p.latest, t);
		const key = `${this.prefix}${target.conversationId ?? `archive:${pid}:${target.agent}`}`;
		let topic = p.topics.get(key);
		if (!topic) {
			topic = {
				key,
				title: topicTitleOf(pid, target.conversationId, target.agent),
				go: { ...target, projectId: target.projectId ?? (pid || null) },
				latest: 0,
				nodes: [],
			};
			p.topics.set(key, topic);
		}
		topic.latest = Math.max(topic.latest, t);
		topic.nodes.push(node);
	}

	/** Newest project first, «Sin proyecto» last; inside, the newest topic first. */
	sorted(): ProjectGroup[] {
		return [...this.byProject.values()].sort((a, b) =>
			a.pid === "" ? 1 : b.pid === "" ? -1 : b.latest - a.latest,
		);
	}
}

function projectHead(tabKey: Tab, pid: string): HTMLElement {
	const name = projectLabel(pid);
	return keep(`ph:${tabKey}:${pid}`, name, () => el("h3", "acp-inbox-proj", name));
}

function projectLabel(pid: string): string {
	return pid ? (projectName(pid) ?? "Proyecto") : "Sin proyecto";
}

/** «Proyecto › what»: the project dimmed, cut before the topic is. */
function headLine(pid: string, what: string): HTMLElement {
	const h = el("h3", "acp-inbox-topic-line");
	h.append(
		el("span", "acp-inbox-proj", projectLabel(pid)),
		el("span", "acp-inbox-topic-sep", " › "),
		el("span", "acp-inbox-topic-title", what),
	);
	h.title = h.textContent ?? "";
	return h;
}

/** «Proyecto › Tablero», over its «N tareas esperan tu aprobación». */
function tasksHead(pid: string): HTMLElement {
	const name = projectLabel(pid);
	return keep(`tbh:${pid}`, name, () => {
		const h = el("div", "acp-inbox-topic");
		h.append(headLine(pid, "Tablero"));
		return h;
	});
}

function topicHead(tabKey: Tab | "see", topic: TopicGroup, pid: string): HTMLElement {
	const canGo = !hooks.canGo || hooks.canGo(topic.go);
	const name = projectLabel(pid);
	return keep(`th:${tabKey}:${topic.key}`, [name, topic.title, topic.go, canGo], () => {
		const h = el("div", "acp-inbox-topic");
		h.append(headLine(pid, topic.title));
		if (canGo) {
			const b = el("button", "acp-inbox-link", "Abrir tema ›");
			b.type = "button";
			b.setAttribute("aria-label", `Abrir tema «${topic.title}»`);
			b.addEventListener("click", () => {
				dialog?.close();
				hooks.goTo(topic.go, { result: false });
			});
			h.append(b);
		}
		return h;
	});
}

// ── Render ──────────────────────────────────────────────────────────────────

function render(): void {
	const list = listEl;
	if (!list) return;
	const box = inboxNow();
	const open = (box?.action.questions ?? []).filter((q) => !answered.has(q.id));
	const questions = [...open, ...[...answered.values()].map((a) => a.q)].sort(
		byTime((q) => q.created_at),
	);
	const interrupted = [...(box?.action.interrupted ?? [])].sort(
		byTime((m) => m.finished_at ?? m.created_at),
	);
	const results = box?.results ?? [];
	const byTopic = new Map<string, AcpMessage[]>();
	// /inbox lists only results of live topics; one without a topic (never
	// sent) would have no read mark to set, so it is not a row.
	for (const m of results) {
		const k = m.conversation_id;
		if (k) byTopic.set(k, [...(byTopic.get(k) ?? []), m]);
	}
	const awaiting = tasksAwaiting();
	const t = box?.totals;
	// The real sizes when the server says them (lists are pages of INBOX_MAX).
	const auto = box?.automation;
	const held = (auto?.held ?? []).filter((w) => !reviewedWaits.has(w.id));
	const unreadable = auto?.unreadable ?? [];
	// One definition with the badge, Resumen and the pills (waitsModel, I-15);
	// what was answered or seen here and the next read still lists is taken out.
	const waits = inboxWaits(box);
	const decideCount = Math.max(waits.decisions - answered.size, 0);
	const seeCount = Math.max(waits.toSee - reviewedGone(auto), 0);
	// The first tab: what waits, if anything does; with nothing at all, «Nada pendiente».
	if (tab === null && box !== null)
		tab = decideCount + seeCount > 0 || byTopic.size === 0 ? "decide" : "activity";
	// Unseen results past the page: the server's total when it says it, else
	// the page came back full.
	const resultsMore = t ? results.length < t.results : results.length >= INBOX_MAX;
	paintTabs(
		decideCount,
		seeCount > 0,
		!t && (open.length >= INBOX_MAX || interrupted.length >= INBOX_MAX),
		byTopic.size,
		resultsMore,
	);
	// A batch whose confirmation outlived its list (all reviewed elsewhere) has nothing to do.
	if (batch && !batch.running && interrupted.length === 0) batch = null;

	const nodes: HTMLElement[] = [];
	if (box === null || tab === null)
		nodes.push(keep("loading", 0, () => el("p", "acp-inbox-none", "Cargando…")));
	else if ((tab ?? "decide") === "decide")
		nodes.push(
			...decideNodes(
				questions,
				interrupted,
				decideCount + seeCount > 0 || answered.size > 0,
				awaiting,
				box.budgets ?? [],
				t,
				{ held, unreadable, count: seeCount },
			),
		);
	else nodes.push(...activityNodes(byTopic, resultsMore ? { total: t?.results } : null));
	const focusWasIn = list.contains(document.activeElement);
	syncChildren(list, nodes);
	// A row that left (reviewed, marked read) took the focus with it: keep it in the panel.
	if (focusWasIn && !list.contains(document.activeElement))
		(tabEls?.[tab ?? "decide"] ?? closeEl)?.focus();
	// A question asked for by `openInbox` that the read just listed.
	if (focusQuestion !== null && dialog?.isOpen()) focusAskedQuestion();
}

function decideNodes(
	questions: InboxQuestion[],
	interrupted: AcpMessage[],
	anything: boolean,
	awaiting: Map<string, number>,
	budgets: AcpInboxBudget[],
	totals: AcpInbox["totals"],
	auto: { held: ExternalWait[]; unreadable: Unreadable[]; count: number },
): HTMLElement[] {
	if (!anything) return [keep("none:decide", 0, () => el("p", "acp-inbox-none", "Nada pendiente"))];
	const nodes: HTMLElement[] = [];
	// Decisions first; what is only to see — an interruption whose report is
	// finished, a held or unreadable result — in «Para ver», at the end (I-15).
	const box = inboxNow();
	const groups = new Groups();
	const seeGroups = new Groups("see:");
	for (const q of questions)
		groups.add(
			{
				id: q.message_id ?? 0,
				conversationId: q.conversation_id,
				projectId: q.project_id,
				agent: q.agent,
			},
			q.created_at,
			answered.has(q.id) ? answeredItem(q) : questionItem(q),
		);
	const { live, gone } = splitByAgent(interrupted, agentExists);
	for (const m of live)
		(interruptionDecides(box, m.id) ? groups : seeGroups).add(
			{
				id: m.id,
				conversationId: m.conversation_id ?? null,
				projectId: m.project_id ?? null,
				agent: m.to_id,
			},
			m.finished_at ?? m.created_at,
			interruptedItem(m, false),
		);
	// «Dar por revisadas…» stays on the interruptions' heading, above the groups.
	if (interrupted.length) {
		nodes.push(interruptsHead(interrupted, totals?.interrupted ?? interrupted.length));
		if (batch) nodes.push(batch.el);
	}
	const budgetsBy = new Map<string, HTMLElement[]>();
	for (const b of budgets)
		budgetsBy.set(b.projectId, [...(budgetsBy.get(b.projectId) ?? []), budgetItem(b)]);
	for (const pid of [...awaiting.keys(), ...budgetsBy.keys()])
		if (!groups.byProject.has(pid))
			groups.byProject.set(pid, { pid, latest: 0, topics: new Map() });
	// One heading per topic, «Proyecto › Tema» (#186): not a project's and
	// then a topic's for what is often a single item.
	for (const p of groups.sorted()) {
		for (const t of [...p.topics.values()].sort((a, b) => b.latest - a.latest)) {
			nodes.push(topicHead("decide", t, p.pid), ...capped(t));
		}
		// The board's: its tasks awaiting approval, then its spent budgets.
		const n = awaiting.get(p.pid);
		const spent = budgetsBy.get(p.pid);
		if (n || spent) nodes.push(tasksHead(p.pid));
		if (n) nodes.push(tasksRow(p.pid, n));
		if (spent) nodes.push(...spent);
	}
	if (gone.length) nodes.push(goneGroup(gone));
	const listed = questions.length + interrupted.length;
	if (totals && listed < totals.questions + totals.interrupted)
		nodes.push(
			keep("capped:decide", listed, () =>
				el(
					"p",
					"acp-inbox-note",
					`Se muestran ${listed} de ${totals.questions + totals.interrupted}: las más antiguas. Al resolverlas aparecen las siguientes.`,
				),
			),
		);

	const heldBy = new Map<string, HTMLElement[]>();
	for (const u of auto.unreadable)
		heldBy.set(u.projectId, [...(heldBy.get(u.projectId) ?? []), unreadableItem(u)]);
	for (const w of auto.held)
		heldBy.set(w.projectId, [...(heldBy.get(w.projectId) ?? []), heldItem(w)]);
	for (const pid of heldBy.keys())
		if (!seeGroups.byProject.has(pid))
			seeGroups.byProject.set(pid, { pid, latest: 0, topics: new Map() });
	if (auto.count > 0)
		nodes.push(
			keep("h:see", auto.count, () => {
				const h = el("div", "acp-inbox-sechead is-held");
				h.append(el("h3", "acp-inbox-sec", `Para ver · ${auto.count}`));
				return h;
			}),
		);
	for (const p of seeGroups.sorted()) {
		for (const t of [...p.topics.values()].sort((a, b) => b.latest - a.latest))
			nodes.push(topicHead("see", t, p.pid), ...capped(t));
		const h = heldBy.get(p.pid);
		if (h) nodes.push(heldHead(p.pid), ...h);
	}
	return nodes;
}

/**
 * A budget that needs the person (I-15, I-14): a spent one — «Etapa 6 sin
 * presupuesto: 150 de 150 pedidos.» and «Ampliar…», no «Dar por vista»: it
 * goes by raising it or finishing the task — or a root at 80 % (`warn`):
 * «Etapa 6 usó 240 de 300 pedidos (80 %).», «Ampliar…» and «Está bien así»,
 * which dismisses it for this limit. Raised, the row goes by itself.
 */
function budgetItem(b: AcpInboxBudget): HTMLElement {
	return keep(`bg:${b.taskId}:${b.scope}`, [b.title, b.used, b.limit, b.state], () => {
		const warn = b.state === "warn";
		const item = el("div", `acp-ib-item is-budget${warn ? " is-warn" : ""}`);
		const face = el("span", "acp-ib-tasks-icon");
		face.append(icon("budget"));
		const main = el("div", "acp-ib-main");
		const what = el("p", "acp-ib-what");
		const nums = el("strong", undefined, `${b.used} de ${b.limit}`);
		if (warn)
			what.append(
				el("strong", undefined, b.title),
				" usó ",
				nums,
				` pedidos (${percentText(b.used, b.limit)}).`,
			);
		else if (b.scope === "goal")
			what.append(el("strong", undefined, b.title), " sin presupuesto: ", nums, " pedidos.");
		else
			what.append(
				el("strong", undefined, `#${b.taskId} ${b.title}`),
				" usó sus ",
				nums,
				" pedidos.",
			);
		main.append(
			what,
			el(
				"p",
				"acp-ib-consequence",
				warn
					? "Cuando se agote, los agentes no pueden pedir trabajo ni recibir resultados de CI."
					: "Los agentes no pueden pedir trabajo ni recibir resultados de CI hasta que amplíes.",
			),
		);
		const status = el("p", "acp-ib-status");
		status.setAttribute("role", "status");
		const acts = el("div", "acp-ib-acts");
		const raise = el("button", "btn sm", "Ampliar…");
		raise.type = "button";
		raise.setAttribute("aria-label", `Ampliar el presupuesto de #${b.taskId}`);
		raise.addEventListener("click", () => {
			raise.disabled = true;
			status.textContent = "";
			void acpTask(b.taskId)
				.then((show) => {
					dialog?.close();
					openBudget(show.task, b.scope, show);
				})
				.catch(() => {
					status.textContent = "No se pudo leer la tarea. Volvé a intentar.";
				})
				.finally(() => {
					raise.disabled = false;
				});
		});
		acts.append(raise);
		if (warn) {
			const ok = el("button", "btn sm", "Está bien así");
			ok.type = "button";
			ok.setAttribute(
				"aria-label",
				`Está bien así: dejar el presupuesto de #${b.taskId} como está`,
			);
			ok.addEventListener("click", () => {
				ok.disabled = true;
				ok.textContent = "Guardando…";
				status.textContent = "";
				void acpDismissBudgetWarning(b.taskId)
					// The row goes with the next read of the inbox.
					.then(() => refreshInbox(0))
					.catch(() => {
						status.textContent = "No se pudo guardar. Volvé a intentar.";
						ok.disabled = false;
						ok.textContent = "Está bien así";
					});
			});
			acts.append(ok);
		}
		main.append(acts, status);
		item.append(face, main);
		return item;
	});
}

/** A topic's first PER_TOPIC items, then «Ver N más» (all of them, in place). */
function capped(t: TopicGroup): HTMLElement[] {
	if (t.nodes.length <= PER_TOPIC || topicsOpen.has(t.key)) return t.nodes;
	const rest = t.nodes.length - PER_TOPIC;
	const more = keep(`more:${t.key}`, rest, () => {
		const b = el("button", "acp-inbox-link acp-ib-more-items", `Ver ${rest} más`);
		b.type = "button";
		b.setAttribute("aria-label", `Ver ${rest} más de «${t.title}»`);
		b.addEventListener("click", () => {
			topicsOpen.add(t.key);
			render();
			// The focus goes to the first of the ones that appeared.
			t.nodes[PER_TOPIC]?.querySelector<HTMLElement>("button")?.focus();
		});
		return b;
	});
	return [...t.nodes.slice(0, PER_TOPIC), more];
}

/** «▦ N tareas esperan tu aprobación · Abrir tablero ›». */
function tasksRow(pid: string, n: number): HTMLElement {
	return keep(`tasks:${pid}`, n, () => {
		const row = el("div", "acp-ib-tasks");
		const face = el("span", "acp-ib-tasks-icon");
		face.append(icon("board"));
		const text = el(
			"span",
			"acp-ib-tasks-text",
			n === 1 ? "1 tarea espera tu aprobación" : `${n} tareas esperan tu aprobación`,
		);
		const b = el("button", "acp-inbox-link", "Abrir tablero ›");
		b.type = "button";
		b.setAttribute("aria-label", `Abrir tablero de ${projectName(pid) ?? "el proyecto"}`);
		b.addEventListener("click", () => {
			dialog?.close();
			navigateProject({ projectId: pid, page: "tasks" });
		});
		row.append(face, text, b);
		return row;
	});
}

function activityNodes(
	byTopic: Map<string, AcpMessage[]>,
	capped: { total: number | undefined } | null,
): HTMLElement[] {
	if (byTopic.size === 0 && !capped)
		return [keep("none:activity", 0, () => el("p", "acp-inbox-none", "Nada nuevo"))];
	const groups = new Groups();
	for (const [cid, ms] of byTopic) {
		const first = ms[0]!;
		const last = ms[ms.length - 1]!;
		const target: GoTarget & { conversationId: string } = {
			id: first.id,
			conversationId: cid,
			projectId: first.project_id ?? null,
			agent: first.to_id,
		};
		const pid = projectOf(target.projectId, target.conversationId, target.agent);
		groups.add(
			target,
			last.finished_at ?? last.created_at,
			topicRow(target, topicTitleOf(pid, target.conversationId, target.agent), ms),
		);
	}
	const nodes: HTMLElement[] = [];
	for (const p of groups.sorted()) {
		nodes.push(p.pid ? projectReadHead(p.pid) : projectHead("activity", p.pid));
		for (const t of [...p.topics.values()].sort((a, b) => b.latest - a.latest))
			nodes.push(...t.nodes);
	}
	// /inbox lists the OLDEST unseen results first (finished_at ascending):
	// marking those read brings in the next ones.
	if (capped) {
		const of = capped.total !== undefined ? `, de ${capped.total}` : "";
		const text = `Se muestran los temas de los ${INBOX_MAX} resultados sin ver más antiguos${of}. Al marcarlos como leídos aparecen los siguientes.`;
		nodes.push(keep("capped", capped.total ?? -1, () => el("p", "acp-inbox-note", text)));
	}
	if (byTopic.size > 0) nodes.push(readAllFoot(byTopic.size));
	return nodes;
}

// ── Marking read: a project, or everything (one request each) ─────────────

/** A project's heading in Actividad, with its «Marcar como leído». */
function projectReadHead(pid: string): HTMLElement {
	const name = projectName(pid) ?? "Proyecto";
	const h = keep(`ph:activity:${pid}`, name, () => {
		const box = el("div", "acp-inbox-projrow");
		const b = el("button", "acp-inbox-link acp-ib-readproj", "Marcar como leído");
		b.type = "button";
		b.setAttribute("aria-label", `Marcar como leído ${name}`);
		b.addEventListener("click", () => void markAllRead(pid, b));
		box.append(el("h3", "acp-inbox-proj", name), b);
		return box;
	});
	const b = h.querySelector<HTMLButtonElement>(".acp-ib-readproj");
	if (b && !b.dataset.busy) b.disabled = readAll?.running === true;
	return h;
}

/** «Marcar todo como leído» and its confirmation in line. */
let readAll: { confirming: boolean; running: boolean } | null = null;

function readAllFoot(topics: number): HTMLElement {
	const foot = keep("readall", [readAll?.confirming ?? false, topics], () => {
		const box = el("div", "acp-ib-readall");
		if (readAll?.confirming) {
			box.setAttribute("role", "group");
			box.setAttribute("aria-label", "Marcar todo como leído");
			const text = el(
				"p",
				"acp-ib-batch-text",
				`Se marcan como leídos ${topics === 1 ? "el tema" : `los ${topics} temas`} con novedades de todos tus proyectos. Las decisiones no cambian.`,
			);
			const go = el("button", "btn sm primary acp-ib-readall-go", "Marcar como leído");
			go.type = "button";
			go.addEventListener("click", () => void markAllRead(null, go));
			const cancel = el("button", "btn sm", "Cancelar");
			cancel.type = "button";
			cancel.addEventListener("click", () => {
				readAll = null;
				render();
				listEl?.querySelector<HTMLElement>(".acp-ib-readall-btn")?.focus();
			});
			const acts = el("div", "acp-ib-acts");
			acts.append(go, cancel);
			box.append(text, acts);
			queueMicrotask(() => go.focus());
		} else {
			const b = el("button", "btn sm acp-ib-readall-btn", "Marcar todo como leído");
			b.type = "button";
			b.addEventListener("click", () => {
				// Not over a read in flight (a project's): it would start a second one.
				if (readAll?.running) return;
				readAll = { confirming: true, running: false };
				render();
			});
			box.append(b);
		}
		return box;
	});
	return foot;
}

/** One request: a project's topics (or every one) read up to what each lists; then a toast with the real count. */
async function markAllRead(pid: string | null, btn: HTMLButtonElement): Promise<void> {
	if (readAll?.running) return;
	const g = openGen;
	readAll = { confirming: readAll?.confirming ?? false, running: true };
	const label = btn.textContent;
	btn.disabled = true;
	btn.dataset.busy = "1";
	btn.textContent = "Marcando…";
	let r: BatchResult | null = null;
	try {
		r = await acpReadAll(pid ?? undefined);
	} catch (err) {
		const e = err as { status?: number };
		showToast(
			e.status === undefined
				? "No se pudo conectar. Volvé a intentar."
				: `No se pudo marcar como leído (${e.status}).`,
			true,
		);
	}
	delete btn.dataset.busy;
	btn.textContent = label;
	btn.disabled = false;
	readAll = null;
	if (r) {
		const n = r.done.length;
		showToast(
			n === 0
				? "No había nada sin leer"
				: n === 1
					? "1 tema marcado como leído"
					: `${n} temas marcados como leídos`,
		);
		refreshInbox(0);
	}
	if (g === openGen) render();
}

/**
 * One topic with news: its title, who answered, «N resultados · hace X», the
 * newest result's first line, its ⋯ (Marcar como leído) and «Abrir ›».
 */
function topicRow(
	target: GoTarget & { conversationId: string },
	title: string,
	ms: AcpMessage[],
): HTMLElement {
	const last = ms[ms.length - 1]!;
	const at = last.finished_at ?? last.created_at;
	const who = [...new Set(ms.map((m) => `@${m.to_id}`))];
	const canGo = !hooks.canGo || hooks.canGo(target);
	return keep(`t:${target.conversationId}`, [title, ms.map((m) => m.id), at, canGo], () => {
		const item = el("div", "acp-ib-item acp-ib-topicrow");
		const main = el("div", "acp-ib-main");
		const line = el("div", "acp-ib-topicline");
		const name = el("span", "acp-ib-topictitle", title);
		const n = ms.length;
		const meta = el(
			"span",
			"acp-ib-topicmeta",
			`${who.join(" ")} · ${n === 1 ? "1 resultado" : `${n} resultados`} · ${relativeDate(at)}`,
		);
		line.append(name, meta);
		const quote = el("p", "acp-ib-quote", `«${clip(last.result_text ?? "", 160)}»`);
		const status = el("p", "acp-ib-status");
		status.setAttribute("role", "status");
		const acts = el("div", "acp-ib-topicacts");
		const more = el("button", "btn sm ghost acp-ib-more", "⋯");
		more.type = "button";
		more.setAttribute("aria-haspopup", "menu");
		more.setAttribute("aria-label", `Más acciones de «${title}»`);
		more.title = `Más acciones de «${title}»`;
		more.addEventListener("click", () =>
			openActionMenu({
				title,
				opener: more,
				items: [
					{ id: "read", label: "Marcar como leído" },
					{ id: "mute", label: "Silenciar tema" },
					{ id: "archive", label: "Archivar tema…", kind: "danger", sepBefore: true },
				],
				onPick: (id) => {
					const ref = {
						id: target.conversationId,
						title,
						projectId: target.projectId ?? "",
					};
					if (id === "read") markRead(target.conversationId, title, ms, more, status);
					else if (id === "mute") void muteTopic(ref, true);
					else if (id === "archive") void archiveTopic(ref);
				},
			}),
		);
		acts.append(more);
		if (canGo) {
			const go = el("button", "btn sm acp-ib-go", "Abrir ›");
			go.type = "button";
			go.setAttribute("aria-label", `Abrir «${title}»`);
			go.addEventListener("click", () => {
				dialog?.close();
				hooks.goTo(target, { result: true });
			});
			acts.append(go);
		}
		main.append(line, quote, status);
		item.append(main, acts);
		return item;
	});
}

/** The topic's read mark up to the newest result listed (only what was shown). */
function markRead(
	cid: string,
	title: string,
	ms: AcpMessage[],
	more: HTMLButtonElement,
	status: HTMLElement,
): void {
	const at = ms.reduce((a, m) => {
		const t = m.finished_at ?? m.created_at;
		return t > a ? t : a;
	}, "");
	more.disabled = true;
	status.textContent = "Guardando…";
	void acpReadConversation(cid, at)
		.then(() => {
			showToast(`«${title}» marcado como leído`);
			refreshInbox(0);
		})
		.catch(() => {
			more.disabled = false;
			status.textContent = "No se pudo marcar como leído. Volvé a intentar.";
		});
}

// ── Interruptions ───────────────────────────────────────────────────────────

function reportOf(m: AcpMessage): AcpMessage | null {
	return inboxNow()?.reports.find((r) => r.recovery_of === m.id) ?? null;
}

/** «Interrupciones · N» and «Dar por revisadas…» (a summary, then a confirmation). */
function interruptsHead(all: AcpMessage[], total: number): HTMLElement {
	const ids = all.map((m) => m.id);
	const head = keep("h:interrupts", [ids, total], () => {
		const h = el("div", "acp-inbox-sechead");
		const more = el("button", "acp-inbox-more", "Dar por revisadas…");
		more.type = "button";
		// The header is kept while the ids stay the same, but who exists and
		// which reports landed can change meanwhile: judged at the click.
		more.addEventListener("click", () => {
			const summary = interruptSummary(
				all.map((m) => ({
					report: reportState(reportOf(m)),
					gone: agentExists(m.to_id) === false,
				})),
			);
			// Every one not reviewed, in one request — those past the page too.
			confirmBatch("all", total, summary);
		});
		h.append(el("h3", "acp-inbox-sec", `Interrupciones · ${total}`), more);
		return h;
	});
	const more = head.querySelector<HTMLButtonElement>(".acp-inbox-more");
	if (more) more.disabled = batch !== null;
	return head;
}

function fact(text: string, tone: "ok" | "busy" | "warn"): HTMLElement {
	return el("span", `acp-ib-fact is-${tone}`, text);
}

/** One interruption: what happened, then «Dejó informe · ya no corre · ahora disponible». */
function interruptedItem(m: AcpMessage, gone: boolean): HTMLElement {
	// Under its project and topic, the row names its agent; one of a gone agent
	// is not grouped and says where it was.
	const where = gone
		? whereOf(m.project_id ?? null, m.conversation_id ?? null, m.to_id)
		: `@${m.to_id}`;
	const report = reportState(reportOf(m));
	const now = gone ? null : acpEntryByName(m.to_id);
	const held = Boolean(now?.heldBy.length);
	const item = keep(
		`u:${m.id}`,
		[m.reviewed_at ?? null, m.note, m.finished_at, where, report, gone, held],
		() => {
			const { item, main } = itemShell("is-interrupted", m.to_id, where, gone);
			const at = m.finished_at ?? m.created_at;
			main.querySelector(".acp-ib-where")?.append(el("span", "acp-ib-time", ` · ${clockTime(at)}`));
			main.append(el("p", "acp-ib-what", interruptTitle(m)));
			main.append(
				el(
					"p",
					"acp-ib-quote",
					m.from_id === "owner"
						? `«${clip(m.body)}»`
						: `Consulta de @${m.from_id}: «${clip(m.body)}»`,
				),
			);
			// The three facts in one sentence (#186): the report's word keeps its
			// tone (the words say it, the colour only repeats it, COL-3).
			const facts = el("p", "acp-ib-facts");
			facts.append(
				report === "done"
					? fact("✓ Dejó informe", "ok")
					: report === "writing"
						? fact("Escribiendo informe…", "busy")
						: fact("Sin informe", "warn"),
				" · ya no corre",
				gone ? " · agente eliminado" : el("span", "acp-ib-now"),
			);
			main.append(facts);

			const acts = el("div", "acp-ib-acts");
			const status = el("p", "acp-ib-status");
			status.setAttribute("role", "status");
			const review = el("button", "btn sm", report === "done" ? "Ver informe" : "Revisar");
			review.type = "button";
			review.addEventListener("click", () =>
				openReview(m, {
					where: m.conversation_id ? whereOf(null, m.conversation_id, m.to_id) : null,
				}),
			);
			const done = el("button", "btn sm", "Dar por revisada");
			done.type = "button";
			done.addEventListener("click", () => reviewFromRow(m, done, status));
			// With a report (or no agent to go back to), reviewing is what almost
			// always fits: one tap. Without one, or with a process it left open,
			// the review card comes first.
			if (gone || (report === "done" && !held)) {
				done.classList.add("primary");
				acts.append(done, review);
			} else {
				review.classList.add("primary");
				done.classList.add("acp-ib-textbtn");
				acts.append(review, done);
			}
			const go = gone ? null : goButton(m, m.to_id, false);
			if (go) acts.append(go);
			main.append(acts, status);
			return item;
		},
	);
	// What the agent does now changes often: repainted in place, the row (and its focus) kept.
	const nowEl = item.querySelector<HTMLElement>(".acp-ib-now");
	if (nowEl) {
		const n = now ? agentNow(now) : null;
		nowEl.textContent = n ? ` · ${n.fact}` : "";
	}
	return item;
}

function reviewFromRow(m: AcpMessage, btn: HTMLButtonElement, status: HTMLElement): void {
	btn.disabled = true;
	btn.setAttribute("aria-busy", "true");
	status.textContent = "Guardando…";
	void acpReview(m.id)
		.then(() => {
			status.textContent = "Dada por revisada";
			showToast("Dada por revisada · no se reencoló");
			refreshInbox(0);
		})
		.catch((err: { status?: number }) => {
			btn.removeAttribute("aria-busy");
			if (err.status === 409) {
				status.textContent = "Ya no está interrumpida (se reencoló o terminó).";
				refreshInbox(0);
				return;
			}
			btn.disabled = false;
			status.textContent = "No se pudo guardar. Volvé a intentar.";
		});
}

/** Whether «Ver una por una» is open (kept across renders and openings). */
let goneOpen = false;

/** The interruptions of agents that no longer exist: one row, one tap. */
function goneGroup(gone: AcpMessage[]): HTMLElement {
	const n = gone.length;
	const names = [...new Set(gone.map((m) => `@${m.to_id}`))];
	const ids = gone.map((m) => m.id);
	const group = keep("g:gone", [ids, names], () => {
		const item = el("div", "acp-ib-item is-gone-group");
		const face = el("span", "acp-avatar is-gone", "?");
		face.setAttribute("aria-hidden", "true");
		const main = el("div", "acp-ib-main");
		main.append(
			el("div", "acp-ib-where", "Agentes que ya no existen"),
			el(
				"p",
				"acp-ib-what",
				n === 1
					? "1 interrupción de un agente eliminado"
					: `${n} interrupciones de agentes eliminados`,
			),
			el("p", "acp-ib-quote", `No se pueden retomar · ${names.join(", ")}`),
		);
		const acts = el("div", "acp-ib-acts");
		const all = el(
			"button",
			"btn sm primary acp-ib-gone-all",
			n === 1 ? "Dar por revisada" : `Dar por revisadas las ${n}`,
		);
		all.type = "button";
		// No confirmation: the button names how many, and a review sends nothing.
		all.addEventListener("click", () => runBatch(ids));
		acts.append(all);
		const fold = el("details", "acp-ib-onebyone");
		fold.open = goneOpen;
		fold.addEventListener("toggle", () => {
			goneOpen = fold.open;
		});
		fold.append(el("summary", undefined, "Ver una por una"), el("div", "acp-ib-onebyone-list"));
		main.append(acts, fold);
		item.append(face, main);
		return item;
	});
	const all = group.querySelector<HTMLButtonElement>(".acp-ib-gone-all");
	if (all) all.disabled = batch !== null;
	const inner = group.querySelector(".acp-ib-onebyone-list");
	if (inner)
		syncChildren(
			inner,
			gone.map((m) => interruptedItem(m, true)),
		);
	return group;
}

// ── Reviewing several at once ───────────────────────────────────────────────
//
// ONE request (POST /messages/review {ids} | {all: true}, #893 R-B): the
// server reviews what is still interrupted and says what it skipped —
// `not-uncertain` (requeued or reviewed elsewhere, which is what the person
// wanted) is counted apart. Only `review`: a batch never requeues.

interface Batch {
	el: HTMLElement;
	running: boolean;
}
let batch: Batch | null = null;
/** Bumped on logout: a batch of the previous account says nothing. */
let batchGen = 0;

function batchShell(): { box: HTMLElement; text: HTMLElement; acts: HTMLElement } {
	const box = el("div", "acp-ib-batch");
	box.setAttribute("role", "group");
	box.setAttribute("aria-label", "Dar por revisadas");
	const text = el("p", "acp-ib-batch-text");
	text.setAttribute("role", "status");
	text.tabIndex = -1;
	const acts = el("div", "acp-ib-acts");
	box.append(text, acts);
	return { box, text, acts };
}

function confirmBatch(which: number[] | "all", n: number, summary: string): void {
	if (batch) return;
	const { box, text, acts } = batchShell();
	text.textContent = `${summary} No se reenvía nada.`;
	const go = el(
		"button",
		"btn sm primary",
		n === 1 ? "Dar por revisada" : `Dar por revisadas las ${n}`,
	);
	go.type = "button";
	go.addEventListener("click", () => {
		batch = null;
		runBatch(which);
	});
	const cancel = el("button", "btn sm", "Cancelar");
	cancel.type = "button";
	cancel.addEventListener("click", () => {
		batch = null;
		render();
		listEl?.querySelector<HTMLElement>(".acp-inbox-more")?.focus();
	});
	acts.append(go, cancel);
	batch = { el: box, running: false };
	render();
	go.focus();
}

/** «8 revisadas; 1 ya estaba revisada». */
export function reviewedText(r: BatchResult<number>): string {
	const ok = r.done.length;
	const already = r.skipped.filter((s) => s.reasons.includes("not-uncertain")).length;
	const head = ok === 1 ? "1 revisada" : `${ok} revisadas`;
	return already
		? `${head}; ${already === 1 ? "1 ya estaba revisada" : `${already} ya estaban revisadas`}`
		: head;
}

function runBatch(which: number[] | "all"): void {
	if (batch) return;
	const { box, text, acts } = batchShell();
	const me: Batch = { el: box, running: true };
	batch = me;
	const g = batchGen;
	text.textContent = "Revisando…";
	render();
	text.focus();
	void (async () => {
		let r: BatchResult<number> | null = null;
		let failed = false;
		try {
			r = await acpReviewMany(which);
		} catch {
			failed = true;
		}
		if (g !== batchGen) return;
		me.running = false;
		refreshInbox(0);
		if (r && !failed) {
			batch = null;
			showToast(`${reviewedText(r)} · no se reencoló nada`);
			render();
			return;
		}
		text.textContent = "No se pudo guardar. Siguen en la lista.";
		const retry = el("button", "btn sm primary", "Volver a intentar");
		retry.type = "button";
		retry.addEventListener("click", () => {
			batch = null;
			runBatch(which);
		});
		const close = el("button", "btn sm", "Cerrar");
		close.type = "button";
		close.addEventListener("click", () => {
			batch = null;
			render();
		});
		acts.append(retry, close);
		render();
	})();
}

// ── Retenidos (5C B3; continuaciones, #526) ─────────────────────────────

type Unreadable = NonNullable<AcpInbox["automation"]>["unreadable"][number];
/** Reviewed here, until the read that no longer lists them (the row goes at once). */
const reviewedWaits = new Set<number>();
/** How many reviewed here the last read still counted. */
function reviewedGone(auto: AcpInbox["automation"]): number {
	const listed = new Set((auto?.held ?? []).map((w) => w.id));
	for (const id of reviewedWaits) if (!listed.has(id)) reviewedWaits.delete(id);
	return reviewedWaits.size;
}

function heldHead(pid: string): HTMLElement {
	const name = projectLabel(pid);
	return keep(`hh:${pid}`, name, () => {
		const h = el("div", "acp-inbox-topic");
		h.append(headLine(pid, "Retenidos"));
		return h;
	});
}

/** A held result or an expired deploy: what, why it did not reach the agent, and the way out. */
function heldItem(w: ExternalWait): HTMLElement {
	const agent = w.agent ?? "";
	const act = pendingAction(w);
	const cont = waitContinuation(w);
	if (cont) ensureAutomation(w.projectId);
	const said = pendingText(w, cont ? continuationCapOf(w.projectId) : null);
	return keep(`w:${w.id}`, [said, act, w.closedAt, w.taskId, w.conversationId], () => {
		const { item, main } = itemShell(
			"is-held",
			agent || "?",
			agent ? `@${agent}` : "sin agente",
			!agent,
		);
		if (w.closedAt)
			main
				.querySelector(".acp-ib-where")
				?.append(el("span", "acp-ib-time", ` · ${clockTime(w.closedAt)}`));
		const out = cont ? null : waitOutcome(w);
		main.append(
			el(
				"p",
				"acp-ib-what",
				cont
					? continuationWhat(cont)
					: `${waitWhat(w)}${w.state === "expired" ? " · vencido" : out ? ` · ${out}` : ""}`,
			),
		);
		main.append(el("p", "acp-ib-quote", said));
		const acts = el("div", "acp-ib-acts");
		const status = el("p", "acp-ib-status");
		status.setAttribute("role", "status");
		const go = (label: string, run: () => void, cls = "btn sm") => {
			const b = el("button", cls, label);
			b.type = "button";
			b.addEventListener("click", run);
			return b;
		};
		const link = (label: string, run: () => void) => go(label, run, "acp-inbox-link");
		const pid = w.projectId;
		if (act === "budget-task" || act === "budget-goal") {
			const taskId = w.taskId as number;
			const b = go("Ampliar presupuesto…", () => {
				b.disabled = true;
				void acpTask(taskId)
					.then((show) => {
						dialog?.close();
						openBudget(show.task, act === "budget-goal" ? "goal" : "task");
					})
					.catch(() => {
						status.textContent = "No se pudo leer la tarea. Volvé a intentar.";
					})
					.finally(() => {
						b.disabled = false;
					});
			});
			acts.append(b);
		} else if (act === "task" && w.taskId !== null) {
			// Going somewhere is a link (CMP-2), the same one as «Abrir tablero ›».
			const taskId = w.taskId;
			const b = link("Tarea ›", () => {
				dialog?.close();
				navigateProject({ projectId: pid, page: "tasks", taskId });
			});
			b.setAttribute("aria-label", `Abrir la tarea #${taskId}`);
			acts.append(b);
		} else if (act === "topic" && w.conversationId) {
			const conversationId = w.conversationId;
			const b = link("Tema ›", () => {
				dialog?.close();
				navigateProject({ projectId: pid, page: "conversation", conversationId });
			});
			b.setAttribute("aria-label", "Abrir el tema donde se declaró");
			acts.append(b);
		}
		const seen = go("Dar por vista", () => {
			// Not optimistic: the row leaves with the answer (or the next read).
			seen.disabled = true;
			status.textContent = "";
			void acpReviewWait(w.id)
				.then(() => {
					reviewedWaits.add(w.id);
					refreshInbox(0);
					render();
				})
				.catch((err: { status?: number; code?: string }) => {
					if (err.code === "wait-not-held") {
						reviewedWaits.add(w.id);
						refreshInbox(0);
						render();
						return;
					}
					seen.disabled = false;
					status.textContent =
						err.status === undefined
							? "No se pudo conectar. Volvé a intentar."
							: "No se pudo dar por vista.";
				});
		});
		acts.append(seen);
		main.append(acts);
		// No «pedírselo igual» for a continuation (adenda 1 §1.4): the person looks at the task.
		const help =
			act === "budget-task" || act === "budget-goal"
				? `Ampliarlo no reenvía este ${cont ? "pedido" : "resultado"}; lo que se cumpla después sí llega.`
				: cont && w.heldReason === "loop"
					? "Mirá la tarea antes de pedirle que siga: tres veces no avanzó."
					: cont && w.heldReason === "agent-daily-cap"
						? `Se vuelven a pedir solas cuando @${agent} quede debajo del tope. Si es urgente, escribile en la tarea.`
						: w.kind === "deploy" && w.state === "expired" && agent
							? `Si el deploy se hizo después, @${agent} no se enteró: avisale en el tema.`
							: null;
		if (help) main.append(el("p", "acp-ib-help", help));
		main.append(status);
		return item;
	});
}

/** A project GitHub cannot be read for: it goes by itself once it reads again. */
function unreadableItem(u: Unreadable): HTMLElement {
	const name = projectLabel(u.projectId);
	return keep(`ur:${u.projectId}`, [name, u.reason, u.since, u.openWaits], () => {
		const item = el("div", "acp-ib-item is-held");
		const face = el("span", "acp-ib-tasks-icon");
		face.append(icon("clock"));
		const main = el("div", "acp-ib-main");
		main.append(el("p", "acp-ib-what", `No se puede leer GitHub en ${name}`));
		const n = u.openWaits;
		main.append(
			el(
				"p",
				"acp-ib-quote",
				`${unreadableReason(u.reason)} · ${n === 1 ? "1 espera sin leer" : `${n} esperas sin leer`}${u.since ? ` desde ${clockTime(u.since)}` : ""}`,
			),
		);
		const acts = el("div", "acp-ib-acts");
		// Going somewhere is a link (CMP-2), the same one as «Abrir tablero ›».
		const b = el("button", "acp-inbox-link", "Ir a Ajustes ›");
		b.type = "button";
		b.setAttribute("aria-label", `Ir a Ajustes de ${name}`);
		b.addEventListener("click", () => {
			dialog?.close();
			navigateProject({ projectId: u.projectId, page: "settings" });
		});
		acts.append(b);
		main.append(acts);
		item.append(face, main);
		return item;
	});
}

function keep(key: string, sig: unknown, build: () => HTMLElement): HTMLElement {
	const s = JSON.stringify(sig);
	let r = rows.get(key);
	if (r?.sig !== s) {
		r = { sig: s, el: build() };
		rows.set(key, r);
	}
	return r.el;
}

function itemShell(
	cls: string,
	agent: string,
	where: string,
	gone = false,
): { item: HTMLElement; main: HTMLElement } {
	const item = el("div", `acp-ib-item ${cls}`);
	const face = el(
		"span",
		gone ? "acp-avatar is-gone" : "acp-avatar",
		gone ? "?" : agentInitial(agent),
	);
	face.setAttribute("aria-hidden", "true");
	item.style.setProperty("--acp-hue", String(agentHue(agent)));
	const main = el("div", "acp-ib-main");
	main.append(el("div", "acp-ib-where", where));
	item.append(face, main);
	return { item, main };
}

function goButton(
	m: { id: number; conversation_id?: string | null; project_id?: string | null },
	agent: string,
	result: boolean,
): HTMLElement | null {
	const target: GoTarget = {
		id: m.id,
		conversationId: m.conversation_id ?? null,
		projectId: m.project_id ?? null,
		agent,
	};
	if (hooks.canGo && !hooks.canGo(target)) return null;
	const b = el(
		"button",
		"btn sm ghost acp-ib-go",
		target.conversationId ? "Ver en el tema" : "Ver en el Archivo",
	);
	b.type = "button";
	b.addEventListener("click", () => {
		dialog?.close();
		hooks.goTo(target, { result });
	});
	return b;
}

function questionItem(q: InboxQuestion): HTMLElement {
	const where = `@${q.agent}`;
	const open = unfolded.has(q.id);
	return keep(`q:${q.id}`, [q.state, where, open], () => {
		if (!open) return foldedQuestion(q);
		const { item, main } = itemShell("is-question", q.agent, where);
		item.dataset.question = String(q.id);
		const g = openGen;
		let card = cards.get(q.id);
		if (!card || card.state !== q.state) {
			card = {
				state: q.state,
				el: questionCard(q, {
					stillHere: () => g === openGen,
					// Answered: confirmed in place for a moment, then it leaves.
					onAnswered: (row) => onQuestionAnswered(q, row),
				}),
			};
			cards.set(q.id, card);
		}
		const acts = el("div", "acp-ib-acts");
		const go =
			q.message_id === null
				? null
				: goButton(
						{ id: q.message_id, conversation_id: q.conversation_id, project_id: q.project_id },
						q.agent,
						false,
					);
		if (go) acts.append(go);
		main.append(card.el, acts);
		return item;
	});
}

/**
 * A question folded: who asks and the question in two lines at most, and
 * «Responder», which opens the card in place (its form takes the focus).
 * The row's text opens it too. Its topic is the group's heading above.
 */
function foldedQuestion(q: InboxQuestion): HTMLElement {
	const item = el("div", "acp-ib-item is-question is-folded");
	item.style.setProperty("--acp-hue", String(agentHue(q.agent)));
	const face = el("span", "acp-avatar", agentInitial(q.agent));
	face.setAttribute("aria-hidden", "true");
	const text = questionForm(q.request).message || "Tiene una pregunta para vos.";
	const line = el("button", "acp-ib-qline");
	line.type = "button";
	line.append(el("span", "acp-ib-qwho", `@${q.agent}`), ` ${text}`);
	line.setAttribute("aria-label", `Pregunta de @${q.agent}: ${text}. Abrir para responder`);
	const answer = el("button", "btn sm acp-ib-qanswer", "Responder");
	answer.type = "button";
	answer.setAttribute("aria-label", `Responder a @${q.agent}`);
	const unfold = () => {
		unfolded.add(q.id);
		render();
		requestAnimationFrame(() =>
			listEl
				?.querySelector<HTMLElement>(
					`[data-question="${q.id}"] :is(input, textarea, select, button):not(:disabled)`,
				)
				?.focus(),
		);
	};
	line.addEventListener("click", unfold);
	answer.addEventListener("click", unfold);
	item.dataset.question = String(q.id);
	item.append(face, line, answer);
	return item;
}

function onQuestionAnswered(q: InboxQuestion, row: AcpQuestion): void {
	const g = openGen;
	answered.set(q.id, { q, said: answerText(questionForm(q.request), row.answer) });
	const list = listEl;
	const focusWasIn = Boolean(list?.contains(document.activeElement));
	render();
	// The focus goes on to the next question still waiting; with none, to the
	// confirmation itself (so it is not lost while the row is replaced).
	if (focusWasIn && list) {
		const next = list.querySelector<HTMLElement>(
			".acp-ib-item.is-question :is(input, textarea, select, button):not(:disabled)",
		);
		(next ?? list.querySelector<HTMLElement>(`[data-answered="${q.id}"]`))?.focus();
	}
	refreshInbox(0);
	setTimeout(() => {
		if (g !== openGen) return;
		answered.delete(q.id);
		render();
	}, ANSWERED_MS);
}

/** «✓ Respondida: GitHub · @arq sigue» — what was sent, where it was answered. */
function answeredItem(q: InboxQuestion): HTMLElement {
	const said = answered.get(q.id)?.said ?? "";
	return keep(`a:${q.id}`, said, () => {
		const { item, main } = itemShell("is-answered", q.agent, `@${q.agent}`);
		item.dataset.answered = String(q.id);
		item.tabIndex = -1;
		const line = el(
			"p",
			"acp-ib-answered",
			`✓ Respondida${said ? `: ${said}` : ""} · @${q.agent} sigue`,
		);
		line.setAttribute("role", "status");
		main.append(line);
		return item;
	});
}

/** A quote: one line, a shared file as «🖼 name» / «📄 name» (no thumbnails here). */
function clip(text: string, max = 160): string {
	const t = refsAsText(text).replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Logout: nothing of this account stays. */
export function resetInboxPanel(): void {
	dialog?.close();
	batchGen++;
	batch = null;
	goneOpen = false;
	chosenTab = null;
	readAll = null;
	unfolded.clear();
	topicsOpen.clear();
	titles.clear();
	titlesRead.clear();
	cards.clear();
	rows.clear();
}
