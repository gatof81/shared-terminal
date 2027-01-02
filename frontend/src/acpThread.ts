// acpThread.ts — the thread + composer of a project's topic
// (acpConversation.ts), also the read-only thread of the Archive
// (acpArchive.ts): what was written before topics, read where it is — the
// previous Project Chat (`project_id` = the project, no conversation) or an
// agent's previous direct messages (no project, no conversation). Same
// timeline either way; an Archive chat has no composer and adds nothing to
// its thread (an interruption is reviewed with the same dialog as in a
// topic; an open question is answered in Pendientes).
//
// Data: one page over REST, then live rows and activity from /ws/acp
// (acpLive.ts), applied by id; a (re)connect reloads the page; while the
// socket is down, a slow poll. Sending never waits for an agent: each message
// is persisted (201) and shows its own state while the agent works through
// its queue in order. DOM is built with textContent only.

import { AttachTray } from "./acpAttach.js";
import { ComposerTemplates } from "./acpComposerTemplates.js";
import { hasContextSent, openContextSent } from "./acpContextSent.js";
import { type EditDialog, openEdit } from "./acpEdit.js";
import { acpLiveUp, subscribeAcp } from "./acpLive.js";
import {
	activityRows,
	agentHue,
	agentInitial,
	authFromActivity,
	type Chips,
	canCancel,
	cancelledText,
	canEdit,
	chipsOf,
	isCancelled,
	isTeamPost,
	isUnread,
	itemMessages,
	lastOwnPost,
	mentionQuery,
	messagePlace,
	notCancelledText,
	noticeOf,
	recipientState,
	recipientsOf,
	sizeNote,
	type TopicItem,
	teamState,
	topicTimeline,
	typedParts,
	upsert,
	type WaitPart,
} from "./acpModel.js";
import { questionCard } from "./acpQuestionCard.js";
import { ReadMark } from "./acpReadMark.js";
import { RecipientPicker } from "./acpRecipientPicker.js";
import { openReview } from "./acpReview.js";
import { onAcpAgentsRead, requestAcpAgentsRead, watchAcpAgents } from "./acpStatusFeed.js";
import {
	type AcpActivity,
	type AcpAgentInfo,
	type AcpConversation,
	type AcpEncargo,
	type AcpEncargoDraft,
	type AcpEncargoWait,
	type AcpFeed,
	type AcpMessage,
	type AcpNotPending,
	type AcpPendingChange,
	type AcpQuestion,
	type AcpSharedFile,
	acpCancel,
	acpConfirmDraft,
	acpConsolidate,
	acpConversationFeed,
	acpConversationFeedAt,
	acpDiscardDraft,
	acpEncargos,
	acpFeed,
	acpPost,
	acpProjectFeed,
	acpSave,
	acpSend,
	uploadSessionFiles,
} from "./api.js";
import { appLinkParts } from "./appLinks.js";
import { autoGrow } from "./autoGrow.js";
import { automationOf, ensureAutomation } from "./automationStore.js";
import {
	type FoldRef,
	foldBody,
	foldControl,
	foldRefs,
	forYouNew,
	forYouTag,
	hide as hideRow,
	measureFolds,
	namesOwner,
	setFold,
} from "./chatFold.js";
import { markdownBlock } from "./chatMarkdown.js";
import {
	arrowIcon,
	ChatEndButton,
	END_SLACK,
	firstRowInView,
	ownAbove,
	REST,
	RIGHT,
	restAbove,
} from "./chatScroll.js";
import { copyText } from "./clipboard.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast, showToastEx } from "./components/toast.js";
import {
	type Continuation,
	continuationHead,
	continuationLine,
	deliveredContinuation,
} from "./continuationModel.js";
import { openKnowledgeForm } from "./knowledgeForm.js";
import { messageSourceLine, titleFromText } from "./knowledgeModel.js";
import {
	type ActivityFoot,
	type ActivityPlan,
	activityPlan,
	DECISION_SUB,
	DECISION_TITLE,
	decisionFoot,
	decisionNot,
	decisionWhat,
	draftLine,
	type RootActivity,
	refusalText,
	rowWords,
	TYPE_WORD,
	untilText,
} from "./managerActivity.js";
import { isManagerAgent, managerLabel, managerRef } from "./personalSpace.js";
import { projectName } from "./projectDirectory.js";
import { navigateProject, type ProjectRoute, projectRouteHash } from "./router.js";
import { personBody } from "./sharedMedia.js";
import { personParts, refFor, withRefs } from "./sharedRefs.js";
import { icon } from "./taskIcons.js";
import { el, stateBox, syncChildren } from "./ui.js";
import {
	type DeliveredWait,
	deliveredWait,
	outcomeTone,
	waitOutcome,
	waitUrl,
	waitWhat,
} from "./waitModel.js";

/**
 * What a thread shows: a topic, or an Archive chat of project `projectId` —
 * its previous Project Chat (`agent` null) or the previous direct messages
 * of `agent`, one of its agents — or the Manager's draft (8B.1-b §3): a
 * topic of space `projectId` not created yet, with nothing to read; its
 * first send creates it (`createTopic`) and goes on as that topic's.
 */
export type ThreadSource =
	| { kind: "conversation"; conversationId: string; projectId: string }
	| { kind: "archive"; projectId: string; agent: string | null }
	| { kind: "draft"; projectId: string };

const PAGE = 100;
const FALLBACK_POLL_MS = 10_000;

export interface ThreadState {
	agents: AcpAgentInfo[];
	auth: Map<string, boolean>;
	project: { id: string; name: string } | null;
	/** A topic's own row (title, archived, read mark) as its feed and live frames say. */
	conversation: AcpConversation | null;
	error: string;
	/**
	 * This chat's first-page reads: none answered yet, answered, 404, failed
	 * before any good read (`error`) or failed after one (`stale`: what is
	 * shown is still that chat's history, just not refreshed).
	 */
	feed: FeedStatus;
}

export type FeedStatus = "loading" | "ok" | "not-found" | "error" | "stale";

/** What the message box allows: write, shown but locked, or not shown at all. */
export type ComposerMode = "on" | "disabled" | "off";

export class AcpThread {
	readonly root = el("div", "acp-thread");
	private readonly threadEl = el("div", "acp-chat-thread");
	private readonly composer = el("form", "acp-chat-composer");
	/**
	 * The message box: ONE surface (border, radius, the focus ring) laid out
	 * as a grid `[+] [field] [arrow]`, aligned at the bottom — the buttons
	 * stay by the last line, where the caret is, at any height (acp-chat.css).
	 */
	private readonly surface = el("div", "acp-chat-field");
	readonly input = el("textarea", "acp-chat-input");
	/** The arrow, the surface's last cell; a spinner while a send is out and the field is empty. */
	private readonly sendBtn = el("button", "acp-chat-send acp-cbtn");
	/**
	 * «Para:»'s "+": the recipients menu. Built in the constructor where
	 * buildPicker used to run, so its keydown on the field keeps its place
	 * among the field's other keydown listeners.
	 */
	private readonly picker: RecipientPicker;
	/**
	 * One line above the surface, only when it has something to say: the
	 * notices (sending, the size). Never two rows.
	 */
	private readonly toLine = el("div", "acp-chat-hint");
	/** Read by a screen reader: "Enviando…", then "Enviado a @a, @b" (not the queue line). */
	private readonly sendStatus = el("div", "visually-hidden");
	/**
	 * "Ir al final" (chatScroll.ts), with the count of `newIds`: rows that
	 * arrived, or got their answer, below a reader who is further up. Each
	 * row counts once (a Set of ids).
	 */
	private readonly endBtn = new ChatEndButton({
		scroller: () => this.threadEl,
		name: (n) => (n === 0 ? "Ir al final" : `Ir al final, ${newText(n)}`),
		// The fixed words: «↓ 1 nuevo», «↓ N nuevos» (TYP-7).
		count: (n) => (n === "1" ? "1 nuevo" : `${n} nuevos`),
		onJumped: () => {
			this.atBottom = true;
			this.newIds.clear();
			// The end of the page shown is not the topic's: the newest page.
			if (this.hasLater) this.leaveWindow();
		},
		// A question's options and a message's buttons («Revisar interrupción»)
		// are the person's to tap: never under the button.
		avoid: () =>
			this.threadEl.querySelectorAll(".acp-question-open, .acp-rs-list .btn, .acp-post .btn"),
		// «↓ N para vos» (#442): what is the person's, one tap each.
		next: {
			below: () => this.forYouBelow(),
			name: (n) => `Ir al siguiente para vos, quedan ${n}`,
			count: (n) => `${n} para vos`,
			land: (target) => this.landForYou(target),
		},
	});
	/**
	 * «↑ Tu último mensaje» (DEC-34): left of «↓», before it in the Tab order,
	 * shown only while the person's last message on this page is wholly above
	 * the view (`ownAbove`). Its id comes from the rows already loaded — no
	 * request of its own; none of theirs loaded, no button.
	 */
	private readonly ownBtn = ownButton();
	/** The person's last post on the page (its item key and messages), as the last render laid it. */
	private own: { key: string; ms: AcpMessage[] } | null = null;
	/** Says it to a screen reader too (the button itself appears and goes). */
	private readonly newAnnounce = el("div", "visually-hidden");
	private readonly newIds = new Set<number>();
	/** Highest message id the last render showed (new ones are above it). */
	private shownMax = 0;
	/**
	 * Per row shown, its outcome as last rendered: a final state and whether
	 * it has an answer. A change there is news; live activity and the partial
	 * text of a running message are not (they would make the pill blink).
	 */
	private readonly shownOutcome = new Map<number, string>();
	/**
	 * Whether the reader is at the end of the thread, kept by scroll events.
	 * The thread's height also changes WITHOUT a scroll event (the keyboard,
	 * the field growing, a rotation): the last scroll's answer is the truth
	 * then, a geometry read after the shrink would not be.
	 */
	private atBottom = true;
	/** The thread's clientHeight when last seen by a scroll / resize observation. */
	private box = 0;
	/**
	 * Where the thread was last pinned to its end. A render may run between
	 * a scroll and its event (the event comes with the next frame): a thread
	 * well above this, in a box of the same height, was scrolled up by the
	 * reader, whatever `atBottom` still says.
	 */
	private pinnedTop = 0;
	/**
	 * What a reader further up is reading (its row and that row's offset) and
	 * the scrollTop it was seen at. The thread keeps that row in place by
	 * itself when rows change height (`keepHeld`): the browser's scroll
	 * anchoring is off on it (`overflow-anchor: none`) — Safari has none at
	 * all, so one way for every engine.
	 */
	private held: { place: ReadingPlace; top: number } | null = null;

	private source: ThreadSource | null = null;
	/**
	 * A chat was (re)opened: once its feed is read it shows its reading
	 * place (PROPUESTA §3: only a reader who was at the end comes back to
	 * the end), else — a topic — its news, else its end.
	 */
	private placePending = false;
	private gen = 0;
	private messages: AcpMessage[] = [];
	private hasEarlier = false;
	/**
	 * A page around a message (a link to it, the topic's search, #147) is
	 * shown, not the topic's end: newer messages exist past it. Live rows
	 * newer than the page are not laid after it (there would be a gap);
	 * «Cargar posteriores» reads on (`after`), and «Ir al final» or a send
	 * go back to the newest page.
	 */
	private hasLater = false;
	/** The topic's search bar's current match (a 2 px accent bar on its row). */
	private searchHit: number | null = null;
	/** The first read of the topic just opened is the page around this message. */
	private openAround: number | null = null;
	private readonly laterBtn = el("button", "btn sm acp-more acp-later", "Cargar posteriores");
	/** The page's messages the person saved (the feed's `saved`, then live frames). */
	private readonly saved = new Set<number>();
	/** A save / unsave on its way, by message id (the ⋯'s item is busy meanwhile). */
	private readonly saving = new Set<number>();
	/**
	 * The oldest id of any page read: the next "Cargar anteriores" starts
	 * there. Not `messages[0]`: an agent's Archive keeps only its direct
	 * rows of a page, and a page with none of them must not be asked again.
	 */
	private cursor: number | null = null;
	private maxBytes = 256 * 1024;
	private readonly activity = new Map<number, AcpActivity[]>();
	/** Recipient rows opened to their last actions (#404), by message: this page only, never stored. */
	private readonly openActs = new Set<number>();
	private readonly openDetails = new Set<string>();
	/** Agents' bodies opened past «Ver detalle» (#406): this visit only, never stored. */
	private readonly unfolded = new Set<string>();
	/**
	 * Runs of finished messages between agents shown as one row (#442): the
	 * runs the person opened (by the run's key, its first row's), and each
	 * run's row, kept while it is shown (its control keeps the focus).
	 */
	private readonly openGroups = new Set<string>();
	private readonly groups = new Map<
		string,
		{ sig: string; el: HTMLElement; btn: HTMLButtonElement }
	>();
	/** The new «Para vos» that already reached the screen (#442), by row and nested answer. */
	private readonly forYouSeen = new Set<string>();
	private agents = new Map<string, AcpAgentInfo>();
	private readonly auth = new Map<string, boolean>();
	private project: { id: string; name: string } | null = null;
	private conversation: AcpConversation | null = null;
	/**
	 * A topic's read mark as it was when the topic was opened: the divider
	 * «Nuevos desde tu última visita» goes before the first row newer than
	 * it, and stays there while the topic is on screen (what the reader's own
	 * reading posts is `readMark`'s).
	 */
	private dividerAt: string | null | undefined = undefined;
	private readonly readMark = new ReadMark({
		thread: this.threadEl,
		conversationId: () =>
			this.source?.kind === "conversation" ? this.source.conversationId : null,
		placing: () => this.placePending,
		messages: () => this.messages,
		readAt: () => this.conversation?.readAt ?? null,
		gen: () => this.gen,
		onLook: (bottom) => this.markForYouSeen(bottom),
		onMarked: (c) => {
			this.conversation = { ...this.conversation, ...c } as AcpConversation;
			this.onState(this.state);
		},
	});
	private readonly divider = dividerEl();
	private error = "";
	/** A one-off notice in the composer's line (a message looked for and not found). */
	private notice = "";
	private feed: FeedStatus = "loading";
	/** A first page of the current chat was read at least once. */
	private readOnce = false;
	private composerMode: ComposerMode = "on";
	private sending = 0;
	/**
	 * Per chat (sourceKey), the last send that did not reach every recipient:
	 * its text, why, and — for a retry — its client id AND the exact body each
	 * recipient was sent (a long message's attachment path). The server replays
	 * a retry only when sender, body and scope are identical, so retrying the
	 * same text, even after leaving the chat and coming back, never duplicates
	 * a message an ambiguous failure may already have stored. The text goes back
	 * into the field only when the field is empty (`restored`); over another
	 * draft it is offered with a button instead of overwriting it.
	 */
	private readonly unsent = new Map<
		string,
		{
			text: string;
			/** The attachments it carried (a retry is the same send only with the same ones). */
			ids: number[];
			clientId: string;
			bodies: Map<string, string>;
			error: string;
			restored: boolean;
		}
	>();
	private readonly recoverBtn = el("button", "btn sm acp-recover", "Recuperar el texto");
	/** The person's attachments (#894): 📎, the chips, drop and paste. */
	private readonly tray = new AttachTray(() => {
		this.syncSendBtn();
		this.renderHint();
	});
	private unsubscribe: (() => void) | null = null;
	private poll: ReturnType<typeof setInterval> | null = null;
	/** Releases the 15 s agents period and the list listener (acpStatusFeed.ts). */
	private unwatch: (() => void) | null = null;
	/** The first load of this subscription was made (by its first signal, acpLive.ts). */
	private loadedSinceSub = false;
	/** A reload fell due while the tab was hidden: made once it shows. */
	private reloadOnShow = false;
	private renderQueued = false;
	private questions = new Map<number, AcpQuestion>();
	/** Question cards kept across renders (keyed by id + state): typed answers and focus survive. */
	private readonly cards = new Map<number, { state: string; el: HTMLElement }>();
	/**
	 * Thread items kept across renders, keyed by message and rebuilt only when
	 * what they show changed. A live event (activity, a status poll) must not
	 * replace the rest of the thread: that cleared the reader's text selection
	 * and closed nothing but cost a full rebuild on every activity batch.
	 */
	private readonly items = new Map<string, { sig: string; el: HTMLElement }>();
	/** Watches the thread's box and every row in it (see the constructor). */
	private resizeObs: ResizeObserver | null = null;
	private readonly observedRows = new Set<Element>();
	private readonly errorEl = el("div", "acp-chat-error");
	private readonly emptyTopic = stateBox(
		"empty",
		"Sin mensajes en esta conversación todavía. Mencioná a un agente con @ para empezar.",
	);
	private readonly emptyArchive = stateBox("empty", "Sin mensajes en este archivo.");
	/**
	 * A topic the Manager opened for a request (8C §4.9, criterio §3): the
	 * system's voice, first in the thread — no time, no quote, no link, never
	 * news. From `originRootId`, not a message.
	 */
	private readonly originNote = (() => {
		const art = el("article", "acp-msg acp-system acp-topic-note acp-origin-note");
		art.setAttribute("aria-label", "Shared Terminal");
		const line = el("div", "acp-note-line");
		line.append(
			el("span", undefined, "Shared Terminal · El Manager abrió este tema por un pedido tuyo"),
		);
		art.append(line);
		return art;
	})();
	private readonly moreBtn = el("button", "btn sm acp-more", "Cargar anteriores");
	/** Unsent text per topic: a draft never follows the person into another topic. */
	private readonly drafts = new Map<string, string>();
	/** The person just sent: show the bottom of the thread whatever the scroll position. */
	private toBottom = false;
	/**
	 * Rows and questions learned AFTER a page request left (live frames, the
	 * answers to a send / requeue / answer), stamped with a counter. A page is
	 * a snapshot taken when the server read it: whatever arrived after the
	 * request was sent is at least as new, so it is laid back over the page —
	 * a late REST answer never brings an older state back.
	 */
	private liveTick = 0;
	private readonly liveRows = new Map<number, { tick: number; row: AcpMessage }>();
	private readonly liveQuestions = new Map<number, { tick: number; q: AcpQuestion }>();

	/** Called after every change of agents / auth / project / error (headers use it). */
	onState: (s: ThreadState) => void = () => {};

	// ── A topic's recipients (3B F2) ────────────────────────────────────
	/**
	 * A topic's recipients as edited here and not sent yet, by conversation
	 * id. Without an entry the composer shows the topic's own (the server's
	 * `recipients`: what its last post went to — the same on every device);
	 * a new topic has none and starts empty.
	 */
	private readonly chips = new Map<string, Chips>();
	/** «Para:» — the chips and "+" (a topic's composer only). */
	private readonly toRow = el("div", "acp-to-row");
	private readonly chipBox = el("div", "acp-to-chips");
	/**
	 * 📎 and «Insertar plantilla» on «Para:»'s row, at its right end (#1662):
	 * in the field they took two 44-px cells off every line of text, a
	 * quarter of a phone's width. A topic without «Para:» (the Manager's, one
	 * fixed recipient) keeps them in the field (renderComposer).
	 */
	private readonly toTools = el("div", "acp-to-tools");
	/** Under the field, once the person changed the recipients: «Llega a …, a cada uno por separado.» */
	private readonly toNotes = el("div", "acp-to-notes");
	/**
	 * A touch screen: the notes folded into one line (`toSum`) that unfolds
	 * them (`toLines`) on a tap; elsewhere `toSum` is not shown (CSS).
	 */
	private readonly toSum = el("button", "acp-to-sum");
	private readonly toLines = el("div", "acp-to-lines");
	/** Sizes the field to its text where CSS can't (autoGrow); a no-op elsewhere. */
	private readonly fitInput: () => void;
	/** The `@` menu over the field: the team and its agents, filtered by what is typed. */
	private readonly mentionList = el("div", "acp-mention-menu");
	private mention: { start: number; query: string; active: number } | null = null;
	/**
	 * How many suggestions the `@` list has, said by a screen reader (A11Y-13):
	 * its own live region, apart from sendStatus so neither cuts the other,
	 * written 400 ms after the count last changed — not on every key.
	 */
	private readonly mentionStatus = el("span", "visually-hidden");
	private mentionSaid = -1;
	private mentionTimer: ReturnType<typeof setTimeout> | undefined;
	/** Message templates (#938 §3): «Insertar plantilla» and the `/` list. */
	private readonly templates = new ComposerTemplates({
		input: this.input,
		inTopic: () => this.source?.kind === "conversation" && this.composerMode === "on",
		chatKey: () => (this.source ? sourceKey(this.source) : null),
		projectId: () => (this.source?.kind === "conversation" ? this.source.projectId : null),
		closeMention: () => this.closeMention(),
		closePicker: () => this.picker.close(false),
		fitInput: () => this.fitInput(),
	});
	/** A topic's title by id, for «ocupado en «X»» (the rail knows the project's). */
	titleOf: (id: string) => string | null = () => null;
	/** Whether an agent's session is known not to be running. */
	isStopped: (agent: string) => boolean = () => false;
	/** Where a wait's «X» leads: that topic (at `messageId`). Null: it only names it. */
	onOpenTopic: ((conversationId: string, messageId: number | null) => void) | null = null;
	/** Messages whose cancellation was sent and not answered yet. */
	private readonly cancelling = new Set<number>();
	/** A pending message's ⋯ by item key: the same button across the item's rebuilds (its focus, its menu's anchor). */
	private readonly menus = new Map<string, HTMLButtonElement>();
	/** The editing dialog that is open: it follows its messages (render). */
	private editing: EditDialog | null = null;
	/** «Revisar interrupción» on an interrupted message (acpReview.ts). */
	onReview: (m: AcpMessage) => void = (m) =>
		openReview(m, {
			where: this.conversation?.title ?? null,
			activity: this.lastActivity(m.id),
			report: this.messages.find((x) => x.recovery_of === m.id) ?? null,
			liveMark: () => this.liveTick,
			onChanged: (row, mark) => this.applyRow(row, mark),
		});
	/** What a task is called and whether it is a goal, as far as it is known (4B). */
	taskOf: (id: number) => { title: string; goal: boolean; kind: string } | null = () => null;
	/** A message's task chip leads to the task on the board; null: it only names it. */
	onOpenTask: ((id: number) => void) | null = null;
	/**
	 * Where `⎇ <work>` leads (Herramientas, 3B F4). Until something is
	 * plugged in here the chip only says which work a message runs in.
	 */
	onOpenWork: ((agent: string, work: string) => void) | null = null;
	/** Pendientes (acpInbox.ts), from an Archive chat's open question («Responder en Pendientes»). */
	onOpenInbox: (opener: HTMLElement) => void = () => {};

	// ── The Manager's topics (Etapa 8B, ux-manager §2, §11.3) ────────────
	/**
	 * The one agent every message of this topic goes to: no «Para:», no `@`
	 * menu, «Escribile a …» in the field. Null: a topic's recipients as
	 * always. Set by the topic's page before `open`.
	 */
	fixedRecipient: { name: string } | null = null;
	/** What an answer's body is drawn as (null: its Markdown). The Manager's marks its provenance. */
	resultBody: ((m: AcpMessage, foot: ActivityFoot | null) => HTMLElement) | null = null;
	/** What an empty topic shows instead of the line about mentioning an agent. */
	emptyContent: (() => HTMLElement | null) | null = null;
	/**
	 * What the Manager's topics draw from 8D's data (managerThread.ts): its
	 * reminders, digests and «Programado» lines, never from the text. Null:
	 * any other topic.
	 */
	decor: ThreadDecor | null = null;
	/**
	 * The Manager's topics (8C §4.7, 8C.1 ux-8c1): the requests it sent
	 * from this topic to the projects' agents. They live in each project's
	 * topic (X), so they are read apart (`GET …/encargos`, with R's drafts and
	 * joint waits) and never drawn as rows: a person's message R gets one live
	 * line while they go on, then the answer's foot (managerActivity.ts). Set
	 * by the page before `open`.
	 */
	readsEncargos = false;
	private readonly encargos = new Map<number, { e: AcpEncargo; m: AcpMessage }>();
	private readonly encDrafts = new Map<number, AcpEncargoDraft>();
	private encargoWaits: AcpEncargoWait[] = [];
	private encargosGen = 0;
	/** This render's grouping of the requests (activityPlan). */
	private plan: ActivityPlan = { live: new Map(), feet: new Map() };
	/** Open lines and feet (`live:<R>`, `foot:<answer>`) and open project rows and technical details. */
	private readonly actOpen = new Set<string>();
	private readonly encOpen = new Set<number>();
	/** «Consolidar ahora» in flight, by R. */
	private readonly consolidating = new Set<number>();
	/** «Autorizar y enviar» / «Descartar» in flight, and why a draft was not sent. */
	private readonly draftBusy = new Map<number, "confirm" | "discard">();
	private readonly draftRefused = new Map<number, string>();

	/**
	 * A line over the field that says why an answer will wait (the Manager
	 * stopped or without an account, ux-manager §8): the page fills it; the
	 * field stays writable — the message waits in line.
	 */
	readonly composerNote = el("div", "acp-composer-note");

	/** The page says a failed first read itself (a topic's status line): the composer does not repeat it. */
	readErrorShown = false;

	/**
	 * A draft's first send (8B.1-b §3): creates its topic from the text and
	 * moves the page onto it — the thread then shows that topic and sends
	 * the text there as any send. Throws with the words to show under the
	 * field when it is not created. Null: a draft cannot send.
	 */
	createTopic: ((text: string) => Promise<AcpConversation>) | null = null;
	/** The page's part of a draft's creation (its address and header): set with `createTopic`. */
	onTopicCreated: (c: AcpConversation) => void = () => {};
	/** A draft's topic being created: a second Enter or click waits for it. */
	private creating = false;

	/** The unsent text of `src`: the field if it is on screen, else what was left in it. */
	draftOf(src: ThreadSource): string {
		return sameChat(this.source, src) ? this.input.value : (this.drafts.get(sourceKey(src)) ?? "");
	}

	/** `text` as the unsent text of `src` (on screen: into its field, the caret at the end). */
	setDraft(src: ThreadSource, text: string): void {
		if (!sameChat(this.source, src)) {
			this.saveDraft(src, text);
			return;
		}
		this.input.value = text;
		this.input.setSelectionRange(text.length, text.length);
		this.input.dispatchEvent(new Event("input", { bubbles: true }));
	}

	/** A suggestion into the field, not sent (ux-manager §8: «completan el campo»). */
	fillDraft(text: string): void {
		this.input.value = text;
		this.input.setSelectionRange(text.length, text.length);
		this.input.dispatchEvent(new Event("input", { bubbles: true }));
		this.input.focus();
	}

	constructor() {
		this.chipBox.addEventListener("scroll", () => this.paintChipsFade(), { passive: true });
		// Laid out later than rendered (and on every width change): measure then.
		if (typeof ResizeObserver !== "undefined")
			new ResizeObserver(() => this.paintChipsFade()).observe(this.chipBox);
		document.addEventListener("visibilitychange", () => {
			if (document.hidden || !this.reloadOnShow) return;
			this.reloadOnShow = false;
			void this.reload();
		});
		// One line at rest; CSS (field-sizing) grows it with the text up to a
		// cap — or autoGrow where the browser lacks it (WebKit 18, #158).
		this.input.rows = 1;
		this.fitInput = autoGrow(this.input);
		this.input.setAttribute("aria-label", "Mensaje");
		this.sendBtn.type = "submit";
		this.sendBtn.setAttribute("aria-label", "Enviar");
		this.syncEnterMode();
		// Each button is its 44-px cell; what is seen is a 30-px circle inside.
		this.sendBtn.append(el("span", "acp-cbtn-face"));
		this.sendBtn.firstElementChild!.append(sendIcon(), el("span", "acp-send-spin"));
		this.picker = new RecipientPicker({
			input: this.input,
			chips: () => this.currentChips(),
			setChips: (c) => this.setChips(c),
			addChip: (name) => this.addChip(name),
			teamNames: () => this.teamNames(),
			agent: (name) => this.agents.get(name)!,
			topicId: () => this.topicId(),
			titleOf: (id) => this.titleOf(id),
		});
		this.recoverBtn.type = "button";
		this.recoverBtn.hidden = true;
		this.recoverBtn.addEventListener("click", () => {
			const u = this.source && this.unsent.get(sourceKey(this.source));
			if (!u) return;
			// Added after what is in the field, never instead of it.
			this.input.value = this.input.value.trim() ? `${this.input.value}\n\n${u.text}` : u.text;
			this.fitInput();
			u.restored = true;
			this.input.focus();
			this.changed();
		});
		this.toLine.hidden = true;
		// The menu opens upward from the surface (positioned on it, out of the grid).
		// "+" is «Para:»'s (buildToRow): the surface has no "+" column.
		// 📎 and «Insertar plantilla» go where renderComposer puts them.
		this.surface.append(
			this.input,
			this.sendBtn,
			this.picker.menu,
			this.mentionList,
			this.templates.list,
		);
		this.input.addEventListener("paste", (e) => this.tray.onPaste(e));
		// Errors sit by the field, not at the top of the thread: a refused send
		// must be seen where the person is looking, however long the thread.
		// Under the surface, with "Recuperar el texto" next to the words.
		this.errorEl.setAttribute("role", "alert");
		this.errorEl.hidden = true;
		const errorLine = el("div", "acp-chat-actions");
		errorLine.append(this.errorEl, this.recoverBtn);
		this.sendStatus.setAttribute("role", "status");
		this.sendStatus.setAttribute("aria-live", "polite");
		this.mentionStatus.setAttribute("role", "status");
		this.mentionStatus.setAttribute("aria-live", "polite");
		this.buildToRow();
		this.placeTools(false);
		this.composerNote.hidden = true;
		this.composer.append(
			this.composerNote,
			this.toLine,
			this.toRow,
			this.tray.strip,
			this.surface,
			this.toNotes,
			errorLine,
			this.sendStatus,
			...this.tray.hiddenParts,
			this.templates.status,
			this.mentionStatus,
		);
		// A tap on Enviar, a mention or "↓ N nuevos" must not take the focus from the field:
		// on a phone that blur closes the keyboard, the layout grows back (the
		// bottom bar returns) and the button moves away under the finger before
		// the tap lands. Keyboard activation does not go through these events.
		// 📎 and «Insertar plantilla» too: on «Para:»'s row they sit above the
		// field, which grows back past its focused cap on a blur and pushes them up.
		for (const b of [
			this.sendBtn,
			this.picker.btn,
			this.tray.clipBtn,
			this.templates.btn,
			this.picker.menu,
			this.mentionList,
			this.templates.list,
			this.ownBtn,
			this.endBtn.el,
		])
			for (const type of ["pointerdown", "mousedown"] as const)
				b.addEventListener(type, (e) => {
					if (document.activeElement === this.input) e.preventDefault();
				});
		this.input.addEventListener("input", () => {
			// «Para:» shows who this text reaches as it is typed (a leading
			// mention included), from the same rule the send applies — after
			// the menu, which says whether a trailing mention is still being typed.
			this.syncMention();
			this.templates.sync();
			this.syncChips();
			this.renderHint();
			this.syncSendBtn();
			// What is written by hand shows in the menu as it is typed.
			this.picker.refresh();
		});
		this.newAnnounce.setAttribute("role", "status");
		this.newAnnounce.setAttribute("aria-live", "polite");
		const wrap = el("div", "acp-thread-wrap");
		this.ownBtn.addEventListener("click", () => void this.goToOwn());
		wrap.append(this.threadEl, this.ownBtn, this.endBtn.el, this.newAnnounce);
		this.threadEl.addEventListener(
			"scroll",
			() => {
				const t = this.threadEl;
				// Hidden (the chat's overlay closed: a link followed, another
				// view): a scroll of a box with no height says nothing about the reader.
				if (t.clientHeight === 0) return;
				// The box changed since the last look (keyboard, the field growing,
				// a rotation): this scroll is the layout's, not the reader's — a
				// reader at the end is pinned there, not reclassified as "above".
				if (t.clientHeight !== this.box) {
					this.box = t.clientHeight;
					if (this.atBottom && !this.readerLeftEnd()) {
						t.scrollTop = t.scrollHeight;
						this.pinnedTop = t.scrollTop;
						return;
					}
				}
				const away = t.scrollHeight - t.scrollTop - t.clientHeight;
				// "Ir al final" scrolling smoothly: its own steps are not the reader moving up.
				if (this.endBtn.jumping) {
					this.atBottom = true;
					// Arrived: what the end shows is seen. The arrival can be the
					// jump's last scroll event (WebKit sends none after it).
					if (away < END_SLACK) {
						this.renderPill();
						this.readMark.soon();
					}
					return;
				}
				// A reader at the end can only leave it upwards. A scroll event
				// that did not go above where the end was pinned is not theirs:
				// it is the late event of the thread's own pin, dispatched after
				// rows grew below and before the ResizeObserver's report. The end
				// stays pinned.
				if (this.atBottom && away >= END_SLACK && t.scrollTop >= this.pinnedTop) {
					t.scrollTop = t.scrollHeight;
					this.pinnedTop = t.scrollTop;
					return;
				}
				this.atBottom = away < END_SLACK;
				if (this.atBottom) {
					// The reader's own place at the end: what the rules above and
					// `readerLeftEnd` compare with is never older than this scroll.
					this.pinnedTop = t.scrollTop;
					this.clearNew();
				} else this.renderPill();
				// At once, not on the next frame: a link followed right after the
				// scroll hides the thread before that frame, and Back would find no
				// place to return to (a one-row binary search: cheap per event).
				this.noteAnchor();
				this.readMark.soon();
			},
			{ passive: true },
		);
		// The thread's box changes without a scroll event too: a reader at the
		// end stays at the end; one reading further up keeps scrollTop, i.e.
		// the same text in view. Its rows are watched as well: a row can grow
		// after the render that placed it (a font that finishes loading
		// re-wraps its text) with no scroll and no box change, and a reader
		// pinned to the end was left that many pixels short of it, for good.
		// The browser's find reached a row of a closed run: the run opens (#442).
		this.threadEl.addEventListener("beforematch", (e) => {
			const row = (e.target as HTMLElement).closest<HTMLElement>("[data-group]");
			const run = row?.parentElement === this.threadEl ? row.dataset.group : undefined;
			if (run !== undefined && !this.openGroups.has(run)) this.toggleGroup(run, true);
		});
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObs = new ResizeObserver(() => {
				const t = this.threadEl;
				const wasHidden = this.box === 0;
				this.box = t.clientHeight;
				if (t.clientHeight === 0) return;
				// A row re-wrapped (width, text size, a font): a single block may
				// pass its cap now. Next frame: a height changed inside this
				// callback is a «ResizeObserver loop» error; the observer reports
				// that change too, and keepHeld puts the reader back then.
				requestAnimationFrame(() => measureFolds(t));
				// Shown again: the box was rebuilt, its scroll offset is not to be
				// trusted: the reading place goes back (none: the end).
				if (wasHidden && !this.placePending) this.restorePlace();
				else if (this.atBottom && this.readerLeftEnd() && !this.endBtn.jumping) {
					// The reader scrolled up before its event came: theirs, not re-pinned.
					this.atBottom = false;
					this.noteAnchor();
				} else if (this.atBottom) {
					t.scrollTop = t.scrollHeight;
					this.pinnedTop = t.scrollTop;
				} else this.keepHeld();
				this.renderPill();
			});
			this.resizeObs.observe(this.threadEl);
		}
		this.moreBtn.type = "button";
		this.moreBtn.addEventListener("click", () => {
			this.moreBtn.disabled = true;
			void this.loadEarlier();
		});
		this.laterBtn.type = "button";
		this.laterBtn.addEventListener("click", () => void this.loadLater());
		this.root.append(wrap, this.composer);
		this.tray.attachDropArea(this.root);
		this.composer.addEventListener("submit", (e) => {
			e.preventDefault();
			void this.send();
		});
		this.input.addEventListener("focus", () => this.syncEnterMode());
		this.input.addEventListener("keydown", (e) => {
			// The mention menu takes Enter first: it confirms the mention.
			if (this.mentionKey(e)) return;
			// So does the `/` list: Enter or Tab insert the template.
			if (this.templates.key(e)) return;
			// Shift+Enter stays the textarea's own line break.
			if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
			// An IME composing (Japanese, Chinese…) confirms its candidate with
			// Enter: that key is the IME's, never a send. Some browsers report
			// only keyCode 229 for it.
			if (e.isComposing || e.keyCode === 229) return;
			const touch = this.syncEnterMode();
			if (this.composerMode !== "on" || !this.canSend()) {
				e.preventDefault();
				return;
			}
			if (e.ctrlKey || e.metaKey) {
				e.preventDefault();
				this.insertLineBreak();
			} else if (!touch) {
				e.preventDefault();
				void this.send();
			}
			// A virtual keyboard: Enter is a line break (native); the arrow sends.
		});
	}

	get state(): ThreadState {
		return {
			agents: [...this.agents.values()],
			auth: this.auth,
			project: this.project,
			conversation: this.conversation,
			error: this.error,
			feed: this.feed,
		};
	}

	/**
	 * «Para vos» (#419) only in a topic: in an Archive chat (an agent's
	 * individual one included) every answer is the person's, and a mark on
	 * all of them tells nothing apart (@designer, #1157).
	 */
	private get marksForYou(): boolean {
		return this.source?.kind === "conversation";
	}

	/** An Archive chat: read only, nothing on it writes. */
	private get readOnly(): boolean {
		return this.source?.kind === "archive";
	}

	/**
	 * Lock or hide the message box (the project page keeps it locked until the
	 * project is confirmed live). Nothing leaves while it is not "on" — not by
	 * the button, Enter or a restored draft — and the draft stays in the
	 * field. Errors (e.g. "Cargar anteriores") stay visible either way.
	 */
	setComposer(mode: ComposerMode): void {
		if (mode === this.composerMode) return;
		this.composerMode = mode;
		this.renderComposer();
		// What its rows offer («usar el texto», editing) depends on it.
		if (this.source) this.queueRender();
	}

	/** Read the current chat again (a "Reintentar"). */
	/** Says `text` in the composer's notice line until the next send or chat. */
	showNotice(text: string): void {
		this.notice = text;
		this.renderComposer();
	}

	/** Where message `id` stands in this chat: shown, on an earlier page, or not here. */
	placeOf(id: number): "shown" | "earlier" | "elsewhere" {
		return messagePlace(
			id,
			this.messages.map((m) => m.id),
			this.hasEarlier,
		);
	}

	/**
	 * Puts message `id` with its top at a quarter of the thread's height,
	 * flashes it and gives it the focus. On an earlier page not loaded yet,
	 * loads back with "Cargar anteriores" (`aria-busy` on the thread
	 * meanwhile) — at most 3 pages per call, so one tap never loads an
	 * unbounded history. "shown": in view; "earlier": still further back
	 * after those pages; "missing": not in this chat, or the load stopped.
	 * `unfold`: a message opened from elsewhere (a link, a search) is read
	 * whole — its «Ver detalle» opened (#406).
	 */
	/** A message of the loaded pages (the decor's «lo cubrió el de las …»). */
	messageById(id: number): AcpMessage | null {
		return this.messages.find((m) => m.id === id) ?? null;
	}

	async revealMessage(
		id: number,
		opts: { result?: boolean; around?: boolean; top?: number; unfold?: boolean } = {},
	): Promise<"shown" | "earlier" | "missing"> {
		const gen = this.gen;
		try {
			for (let pages = 0; ; pages++) {
				if (gen !== this.gen) return "missing";
				this.render();
				// A result has a row of its own in a topic; else the message's row.
				const row =
					(opts.result
						? this.threadEl.querySelector<HTMLElement>(`:scope > [data-result="${id}"]`)
						: null) ?? this.threadEl.querySelector<HTMLElement>(`[data-ids~="${id}"]`);
				// In a run shown as one row: opened, then gone to.
				const run = row?.dataset.group;
				if (row && run !== undefined && row.hidden) {
					this.openGroups.add(run);
					continue;
				}
				if (row) {
					if (opts.unfold) this.unfold(id);
					this.goToRow(row, undefined, opts.top);
					return "shown";
				}
				// A topic reads the page around the message at once (#147),
				// whatever lies between: one request, not a walk back.
				if (this.source?.kind === "conversation") {
					// Read around it and still no row: not in this topic.
					if (opts.around) return "missing";
					this.threadEl.setAttribute("aria-busy", "true");
					if (!(await this.loadAround(id))) return "missing";
					opts = { ...opts, around: true };
					continue;
				}
				if (this.placeOf(id) !== "earlier") return "missing";
				if (pages >= 3) return "earlier";
				this.threadEl.setAttribute("aria-busy", "true");
				await this.loadEarlier();
			}
		} finally {
			this.threadEl.removeAttribute("aria-busy");
		}
	}

	/** The search bar's current match (null: none): its row carries the mark. */
	markSearchHit(id: number | null): void {
		this.searchHit = id;
		this.paintSearchHit();
	}

	private paintSearchHit(): void {
		const id = this.searchHit;
		for (const e of this.threadEl.querySelectorAll(".is-search-hit"))
			if (id === null || !(e as HTMLElement).dataset.ids?.split(" ").includes(String(id)))
				e.classList.remove("is-search-hit");
		if (id !== null)
			this.threadEl
				.querySelector<HTMLElement>(`:scope > [data-ids~="${id}"]`)
				?.classList.add("is-search-hit");
	}

	/**
	 * `top`: the row's top that many px under the thread's (its states and
	 * answers then read below it), the row itself the destination; else at a
	 * quarter of the height.
	 */
	private goToRow(row: HTMLElement, inner?: HTMLElement, top?: number): void {
		const t = this.threadEl;
		const anchor = row.dataset.anchor;
		if (!anchor) return;
		// "esperando tu respuesta": the destination is the open question's card.
		const card =
			inner || top !== undefined ? null : row.querySelector<HTMLElement>(".acp-question-open");
		// The highlight is the message's own bubble, never the whole row (its
		// width is the thread's): the row is only the fallback.
		const target = inner ?? card ?? row.querySelector<HTMLElement>(":scope > .acp-bubble") ?? row;
		const lead = target.getBoundingClientRect().top - row.getBoundingClientRect().top;
		this.putRow({ anchor, offset: (top ?? Math.round(t.clientHeight * 0.25)) - lead });
		this.box = t.clientHeight;
		this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
		this.held = null;
		this.noteAnchor();
		this.renderPill();
		const ids = row.dataset.ids ?? "";
		this.newAnnounce.textContent = card ? "Pregunta" : `Mensaje #${ids.split(" ")[0]}`;
		if (card)
			card
				.querySelector<HTMLElement>("input, textarea, select, button")
				?.focus({ preventScroll: true });
		else {
			row.tabIndex = -1;
			row.focus({ preventScroll: true });
		}
		flash(target, card !== null);
	}

	retry(): void {
		void this.reload();
	}

	/**
	 * Part of what is shown was deleted for good: read it again from
	 * nothing (a reload keeps older pages, which would keep the deleted rows).
	 */
	forget(): void {
		this.gen++;
		this.messages = [];
		this.questions.clear();
		this.cursor = null;
		this.hasEarlier = false;
		this.hasLater = false;
		this.changed();
		void this.reload();
	}

	/** Back from a page around a message to the topic's newest page (its end). */
	private leaveWindow(): void {
		if (!this.hasLater) return;
		this.gen++;
		this.messages = [];
		this.cursor = null;
		this.hasEarlier = false;
		this.hasLater = false;
		this.toBottom = true;
		this.atBottom = true;
		this.held = null;
		void this.reload();
	}

	/**
	 * Shows `source` (resets everything when it changes) and follows it live.
	 * `around`: a topic opened by a link to that message (#147) reads the
	 * page centred on it first, not its newest.
	 */
	open(source: ThreadSource, opts: { around?: number } = {}): void {
		const same = sameChat(this.source, source);
		if (!same) {
			this.openAround = source.kind === "conversation" ? (opts.around ?? null) : null;
			this.searchHit = null;
			// The topic being left: its place and what was in view count before
			// anything resets.
			this.notePlaceAtLeave();
			this.readMark.flush();
			this.gen++;
			this.picker.close(false);
			this.foldNotes();
			if (this.source) this.saveDraft(this.source, this.input.value);
			this.source = source;
			this.input.value = this.drafts.get(sourceKey(source)) ?? "";
			this.tray.show(
				source.kind === "conversation" ? sourceKey(source) : null,
				source.kind === "conversation" ? source.conversationId : null,
				source.projectId,
			);
			this.fitInput();
			this.items.clear();
			this.menus.clear();
			this.encargos.clear();
			this.encDrafts.clear();
			this.encargoWaits = [];
			this.actOpen.clear();
			this.encOpen.clear();
			this.draftRefused.clear();
			this.encargosGen++;
			this.liveRows.clear();
			this.liveQuestions.clear();
			this.messages = [];
			this.hasEarlier = false;
			this.hasLater = false;
			this.saved.clear();
			this.saving.clear();
			this.activity.clear();
			this.openDetails.clear();
			this.unfolded.clear();
			this.openGroups.clear();
			this.forYouSeen.clear();
			this.questions.clear();
			this.cards.clear();
			this.agents.clear();
			this.auth.clear();
			this.project = null;
			this.conversation = null;
			this.dividerAt = undefined;
			this.readMark.reset();
			this.cursor = null;
			this.error = "";
			this.notice = "";
			this.feed = "loading";
			this.readOnce = false;
			this.atBottom = true;
			this.held = null;
			// Where it was being read (else its news or its end), once its feed is in.
			this.placePending = true;
			this.shownMax = 0;
			this.shownOutcome.clear();
			this.newIds.clear();
			this.endBtn.reset();
			this.offerUnsent();
			this.threadEl.replaceChildren(stateBox("loading", "Cargando…"));
			this.setPlaceholder();
		}
		if (!this.unwatch) {
			// Runner liveness and queue sizes are not pushed: the shared list is
			// re-read every 15 s while a thread is shown (one clock for the tab).
			const release = watchAcpAgents();
			const off = onAcpAgentsRead((all) => this.takeAgents(all));
			this.unwatch = () => {
				release();
				off();
			};
		}
		if (!this.unsubscribe) {
			// The socket's first signal (open, down, or slow after ~1 s without
			// a hello) makes the first load: one read per opening when the
			// socket is quick.
			this.loadedSinceSub = false;
			this.unsubscribe = subscribeAcp((ev) => this.onLive(ev));
			// A first connection that hangs (no hello, no close): `slow` loads, then the fallback poll.
			if (!acpLiveUp()) this.startPoll();
			return;
		}
		if (same) return;
		void this.reload();
	}

	/**
	 * A message row as a write just answered it (a review, a requeue), its
	 * request sent at `mark` (`liveTick` then): shown at once, unless that
	 * row already came live after `mark` — that frame is newer (layAnswer).
	 */
	applyRow(row: AcpMessage, mark: number): void {
		if (!this.relevant(row)) return;
		this.layAnswer(mark, { row });
		this.changed();
	}

	/** The latest activity this page saw for message `id` (tool and detail), if any. */
	lastActivity(id: number): string | null {
		return this.lastActs(id, 1)[0] ?? null;
	}

	/** The last `n` actions this page saw for message `id`, oldest first. */
	private lastActs(id: number, n: number): string[] {
		return activityRows(this.activity.get(id) ?? [], n).map(
			(a) => `${a.label || "herramienta"}${a.detail ? ` ${a.detail}` : ""}`,
		);
	}

	/** An agent's row as a write just answered it (e.g. its project changed here). */
	updateAgent(info: AcpAgentInfo): void {
		const prev = this.agents.get(info.name);
		if (!prev) return;
		this.agents.set(info.name, { ...prev, ...info });
		this.changed();
	}

	/**
	 * What `titleOf` answers changed (the rail read the project's topics):
	 * repainted, since «ocupado en «X»» is said with it.
	 */
	titlesChanged(): void {
		if (this.source && this.unsubscribe) this.changed();
	}

	/** Stops following (the DOM and state stay for a quick return). */
	close(): void {
		this.notePlaceAtLeave();
		this.picker.close(false);
		this.readMark.flush();
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.stopPoll();
		this.unwatch?.();
		this.unwatch = null;
		this.reloadOnShow = false;
	}

	/**
	 * The place being read, from the geometry as it is now (the last scroll
	 * event may not have been dispatched yet), while the thread still shows
	 * it: what Back returns to. Every way out takes it — a close, and a switch
	 * to another topic in the same thread (a link from one topic to another).
	 */
	private notePlaceAtLeave(): void {
		const t = this.threadEl;
		if (t.clientHeight > 0 && !this.placePending && !this.endBtn.jumping) {
			this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
			this.noteAnchor();
		}
	}

	private saveDraft(src: ThreadSource, text: string): void {
		if (text.trim() === "") this.drafts.delete(sourceKey(src));
		else this.drafts.set(sourceKey(src), text);
	}

	// ── Data ─────────────────────────────────────────────────────────────

	private async reload(): Promise<void> {
		const src = this.source;
		const gen = this.gen;
		if (!src) return;
		this.loadedSinceSub = true;
		if (src.kind === "draft") {
			// Nothing on the server to read: the empty thread at once.
			this.feed = "ok";
			this.readOnce = true;
			this.placePending = false;
			this.changed();
			return;
		}
		if (this.readsEncargos && src.kind === "conversation") void this.loadEncargos();
		const mark = this.liveTick;
		// A page around a message is read again where it is (from its first row).
		const from = this.hasLater && src.kind === "conversation" ? this.messages[0]?.id : undefined;
		const around = this.openAround;
		this.openAround = null;
		try {
			// A link to a message: its page, if it is in this topic — else the newest.
			let windowed =
				around !== null && src.kind === "conversation"
					? await acpConversationFeedAt(src.conversationId, { around })
					: null;
			if (gen !== this.gen) return;
			if (windowed && !windowed.messages.some((m) => m.id === around)) windowed = null;
			const feed =
				windowed ??
				(from !== undefined && src.kind === "conversation"
					? await acpConversationFeedAt(src.conversationId, { after: from - 1 })
					: await feedOf(src));
			if (gen !== this.gen) return;
			if (windowed) this.applyWindow(feed, false);
			else if (from !== undefined) this.applyWindow(feed, true);
			else this.applyFeed(feed, false);
			this.replayLive(mark);
			this.error = "";
			this.feed = "ok";
			this.readOnce = true;
			if (this.placePending) {
				this.placePending = false;
				// The rows first: the render `applyFeed` asked for waits for the
				// next frame, and the anchor's row must be on the page now (a
				// return from ANOTHER chat left this one with only "Cargando…").
				// Placed in that same task: no frame shows the thread elsewhere.
				this.render();
				// A link's message: the caller reveals it (revealMessage) — the
				// reading anchor is neither used nor moved by it.
				if (windowed) {
					const row = this.threadEl.querySelector<HTMLElement>(`[data-ids~="${around}"]`);
					if (row) this.goToRow(row);
				} else if (this.hasPlace()) this.restorePlace();
				else if (!this.toDivider()) this.scrollToEnd();
				this.readMark.look();
			}
		} catch (err) {
			if (gen !== this.gen) return;
			this.placePending = false;
			const e = err as Error & { status?: number };
			// A re-read that fails (a reconnect, the fallback poll, a flaky
			// link) must not take away a history already read: `stale`.
			this.feed = e.status === 404 ? "not-found" : this.readOnce ? "stale" : "error";
			this.error =
				e.status === 404
					? src.kind === "conversation"
						? "Conversación no encontrada."
						: src.agent
							? "Este agente ya no existe."
							: "Proyecto no encontrado."
					: // Fixed text: the server's message is a code ("internal"), not words for a person.
						"No se pudo actualizar el chat.";
		}
		this.changed();
	}

	private applyFeed(feed: AcpFeed, earlier: boolean): void {
		this.maxBytes = feed.maxMessageBytes;
		// An agent's feed is everything it got outside topics, in any scope:
		// its Archive is the direct part (the project's is the other chat).
		const rows = feed.messages.filter((m) => this.relevant(m));
		const first = feed.messages[0]?.id;
		if (first !== undefined) this.cursor = Math.min(this.cursor ?? first, first);
		if (earlier) {
			const ids = new Set(this.messages.map((m) => m.id));
			this.messages = [...rows.filter((m) => !ids.has(m.id)), ...this.messages];
		} else {
			// A reload keeps older pages already shown.
			const older = this.messages.filter((m) => m.id < (first ?? Number.POSITIVE_INFINITY));
			this.messages = [...older, ...rows];
			if (!older.length) this.hasEarlier = feed.messages.length >= PAGE;
		}
		if (earlier) this.hasEarlier = feed.messages.length >= PAGE;
		const list = feed.agents ?? (feed.agent ? [feed.agent] : []);
		if (!earlier) {
			// A feed's agent rows carry `externalWaits: []` and no `readyTasks` /
			// `claimPause`: only `GET /agents` reads them. Taken from a feed they
			// would blank what that read said until its next pass (a flicker on
			// every reload), so those three stay as the last agents read left them.
			const prev = this.agents;
			this.agents = new Map(
				list.map((a) => {
					const p = prev.get(a.name);
					const kept = p
						? { externalWaits: p.externalWaits, readyTasks: p.readyTasks, claimPause: p.claimPause }
						: {};
					return [a.name, { ...a, ...kept }];
				}),
			);
			for (const a of list) this.auth.set(a.name, a.authRequired === true);
			this.activity.clear();
			for (const [name, evs] of Object.entries(feed.activity ?? {})) this.addActivity(name, evs);
		}
		if (feed.project) this.project = feed.project;
		if (feed.conversation) {
			this.conversation = feed.conversation;
			// The mark as it was when the topic was opened (once per opening).
			if (this.dividerAt === undefined) this.dividerAt = feed.conversation.readAt;
		}
		for (const q of feed.questions ?? []) this.questions.set(q.id, q);
		this.takeSaved(feed);
	}

	/**
	 * A page that is not the topic's newest replaces what is shown (`keep`:
	 * the same page read again — what came before it stays known as before).
	 */
	private applyWindow(feed: AcpFeed, keep: boolean): void {
		const hadEarlier = this.hasEarlier;
		this.messages = [];
		this.cursor = null;
		this.applyFeed(feed, false);
		this.hasEarlier = keep ? hadEarlier || Boolean(feed.page?.older) : Boolean(feed.page?.older);
		this.hasLater = Boolean(feed.page?.newer);
	}

	/**
	 * The page centred on message `id` (#147), when it is in this topic. The
	 * page shown stays as it was when it is not (the backend centres on any
	 * id, so the row is looked for first). False: not here, or not read.
	 */
	private async loadAround(id: number): Promise<boolean> {
		const src = this.source;
		const gen = this.gen;
		if (src?.kind !== "conversation") return false;
		const mark = this.liveTick;
		try {
			const feed = await acpConversationFeedAt(src.conversationId, { around: id });
			if (gen !== this.gen) return false;
			if (!feed.messages.some((m) => m.id === id && this.relevant(m))) return false;
			this.applyWindow(feed, false);
			this.replayLive(mark);
			this.atBottom = false;
			this.held = null;
			this.feed = "ok";
			this.readOnce = true;
			this.changed();
			return true;
		} catch {
			return false;
		}
	}

	/** «Cargar posteriores»: the page after the last row shown. */
	private async loadLater(): Promise<void> {
		const src = this.source;
		const gen = this.gen;
		const last = this.messages.at(-1)?.id;
		if (src?.kind !== "conversation" || last === undefined || !this.hasLater) return;
		const mark = this.liveTick;
		this.laterBtn.disabled = true;
		try {
			const feed = await acpConversationFeedAt(src.conversationId, { after: last });
			if (gen !== this.gen) return;
			this.error = "";
			const ids = new Set(this.messages.map((m) => m.id));
			this.messages = [
				...this.messages,
				...feed.messages.filter((m) => this.relevant(m) && !ids.has(m.id)),
			];
			for (const q of feed.questions ?? []) this.questions.set(q.id, q);
			this.takeSaved(feed);
			this.hasLater = Boolean(feed.page?.newer);
			this.replayLive(mark);
		} catch {
			if (gen !== this.gen) return;
			this.error = "No se pudieron cargar los posteriores.";
		} finally {
			this.laterBtn.disabled = false;
		}
		this.changed();
	}

	/** A row newer than a page around a message is past a gap: not laid after it. */
	private pastWindow(id: number): boolean {
		return this.hasLater && id > (this.messages.at(-1)?.id ?? 0);
	}

	/** Which of a page's messages are saved (`saved`: the page's ids that are). */
	private takeSaved(feed: AcpFeed): void {
		if (!feed.saved) return;
		const yes = new Set(feed.saved);
		for (const m of feed.messages) {
			if (this.saving.has(m.id)) continue;
			if (yes.has(m.id)) this.saved.add(m.id);
			else this.saved.delete(m.id);
		}
	}

	private async loadEarlier(): Promise<void> {
		const src = this.source;
		const gen = this.gen;
		const first = this.cursor;
		if (!src || src.kind === "draft" || !first) return;
		const mark = this.liveTick;
		try {
			const feed = await feedOf(src, first);
			if (gen !== this.gen) return;
			this.applyFeed(feed, true);
			this.replayLive(mark);
		} catch {
			if (gen !== this.gen) return;
			this.error = "No se pudieron cargar los anteriores.";
		}
		this.changed();
	}

	/** Notes a row or question that is newer than any page requested before now. */
	private noteLive(x: { row?: AcpMessage; q?: AcpQuestion }): void {
		const tick = ++this.liveTick;
		if (x.row) this.liveRows.set(x.row.id, { tick, row: x.row });
		if (x.q) this.liveQuestions.set(x.q.id, { tick, q: x.q });
		// Only the recent past matters (pages in flight): keep the maps small.
		for (const m of [this.liveRows, this.liveQuestions] as Map<number, { tick: number }>[])
			if (m.size > 300) for (const k of [...m.keys()].slice(0, m.size - 300)) m.delete(k);
	}

	/** Lays what arrived after `mark` back over a page that was requested at `mark`. */
	private replayLive(mark: number): void {
		const shownFrom = this.messages[0]?.id ?? Number.POSITIVE_INFINITY;
		for (const { tick, row } of this.liveRows.values())
			if (
				tick > mark &&
				this.relevant(row) &&
				(row.id >= shownFrom || !this.hasEarlier) &&
				!this.pastWindow(row.id)
			)
				this.messages = upsert(this.messages, row);
		for (const { tick, q } of this.liveQuestions.values())
			if (tick > mark) this.questions.set(q.id, q);
	}

	/**
	 * A write's answer (a send, a review, a requeue, an answer to a question)
	 * whose request left at `mark`: the same rule as a page (replayLive), for
	 * one row. The answer is the row as the write left it; a frame of that row
	 * that came after `mark` is at least as new — the runner's claim, woken in
	 * the backend by the write itself, can push `running` before the send's 201
	 * reaches the page — so then the answer is dropped, and not noted as live
	 * either (it would be laid back over the next page).
	 */
	private layAnswer(mark: number, x: { row?: AcpMessage; q?: AcpQuestion }): void {
		const newer = (seen: { tick: number } | undefined) => seen !== undefined && seen.tick > mark;
		if (x.row && !newer(this.liveRows.get(x.row.id))) {
			this.noteLive({ row: x.row });
			if (!this.pastWindow(x.row.id)) this.messages = upsert(this.messages, x.row);
		}
		if (x.q && !newer(this.liveQuestions.get(x.q.id))) {
			this.noteLive({ q: x.q });
			this.questions.set(x.q.id, x.q);
		}
	}

	private relevant(m: AcpMessage): boolean {
		const src = this.source;
		if (!src) return false;
		if (src.kind === "conversation") return m.conversation_id === src.conversationId;
		if (src.kind === "draft") return false;
		// The Archive is what has no topic (docs/ACP_AGENTS.md §4b).
		if (m.conversation_id) return false;
		return src.agent
			? !m.project_id && (m.to_id === src.agent || m.from_id === src.agent)
			: m.project_id === src.projectId;
	}

	private onLive(ev: Parameters<Parameters<typeof subscribeAcp>[0]>[0]): void {
		switch (ev.type) {
			case "open":
				this.stopPoll();
				// Hidden: one read when it shows (nothing on screen to keep current).
				if (document.hidden && this.loadedSinceSub) this.reloadOnShow = true;
				else void this.reload();
				return;
			case "down":
				this.startPoll();
				// Subscribed during an outage (or the first connection failed): its first load.
				if (!this.loadedSinceSub) void this.reload();
				return;
			case "slow":
				// The first connection is slow (its poll already runs): load now, its hello reads again.
				if (!this.loadedSinceSub) void this.reload();
				return;
			case "message":
				if (this.takeEncargo(ev.message)) return;
				if (!this.relevant(ev.message)) {
					// It may be what one of this chat's waits for, or what let it go
					// on (any agent's: the backend-wide cap).
					if (this.waitsOn(ev.message)) this.refreshAgentsSoon();
					return;
				}
				this.noteLive({ row: ev.message });
				if (this.messages.length && ev.message.id < this.messages[0]!.id && this.hasEarlier) return;
				if (this.pastWindow(ev.message.id)) return;
				this.messages = upsert(this.messages, ev.message);
				// A draft written or moved on, or a joint wait that woke the Manager: read R's again.
				if (this.readsEncargos && ev.message.from_id === "system") {
					const k = waitKind(ev.message);
					if (k === "encargo-draft" || k === "encargos") void this.loadEncargos();
				}
				this.refreshAgentsSoon();
				this.changed();
				return;
			case "question": {
				const q = ev.question;
				// A team asking the person in X, while a request of here is open (8C.1 §9.3: «espera tu decisión»).
				if (
					this.readsEncargos &&
					q.message_id !== null &&
					!this.messages.some((m) => m.id === q.message_id) &&
					[...this.encargos.values()].some(
						({ e }) => e.state === "pending" || e.state === "running",
					)
				) {
					void this.loadEncargos();
					return;
				}
				if (q.message_id === null || !this.messages.some((m) => m.id === q.message_id)) return;
				this.noteLive({ q });
				this.questions.set(q.id, q);
				this.refreshAgentsSoon(0);
				this.changed();
				return;
			}
			case "activity":
				if (!this.agents.has(ev.agent)) return;
				this.addActivity(ev.agent, ev.events);
				this.changed();
				return;
			case "agents":
				this.refreshAgentsSoon(0);
				return;
			// An agent's open waits (5B) are its recipients' words («esperando GitHub · …»).
			case "wait":
				if (ev.wait.agent && this.agents.has(ev.wait.agent)) this.refreshAgentsSoon(0);
				return;
			case "deleted": {
				const src = this.source;
				if (!src || src.kind === "draft") return;
				const mine =
					src.kind === "conversation"
						? ev.conversationId === src.conversationId
						: !ev.conversationId &&
							// An agent's direct messages are also in the other agent's chat.
							(src.agent ? ev.agent !== undefined : ev.projectId === src.projectId);
				if (mine) this.forget();
				return;
			}
			case "saved":
				if (!this.messages.some((m) => m.id === ev.messageId)) return;
				if (ev.saved) this.saved.add(ev.messageId);
				else this.saved.delete(ev.messageId);
				this.changed();
				return;
			case "conversation": {
				const c = ev.conversation;
				if (this.source?.kind !== "conversation" || c.id !== this.source.conversationId) return;
				// The same view the feed sends (conversationView): it replaces the one read.
				this.conversation = c;
				this.changed();
				return;
			}
		}
	}

	/** Whether a message of another chat may change why one shown here waits. */
	private waitsOn(m: AcpMessage): boolean {
		return this.messages.some(
			(x) => x.state === "pending" && (m.state !== "pending" || x.to_id === m.to_id),
		);
	}

	private addActivity(agent: string, events: AcpActivity[]): void {
		for (const e of events) {
			const a = this.agents.get(agent);
			if (a) a.runnerSeenAt = e.at;
			if (e.messageId === null) continue;
			// The partial text of an answer is not shown: its result is.
			if (e.kind === "text") continue;
			const list = this.activity.get(e.messageId) ?? [];
			list.push(e);
			this.activity.set(e.messageId, list.slice(-200));
		}
		this.auth.set(agent, authFromActivity(events, this.auth.get(agent) ?? false));
	}

	/**
	 * Agent status (running / queue / project membership): a read of the
	 * shared list that starts after now (acpStatusFeed.ts: one request for
	 * every view that asks meanwhile, the rail's included).
	 */
	private refreshAgentsSoon(delay = 800): void {
		requestAcpAgentsRead(delay);
	}

	/** A read of the agents list landed (whoever asked): this chat's agents from it. */
	private takeAgents(all: AcpAgentInfo[]): void {
		const src = this.source;
		if (!src) return;
		const mine =
			src.kind === "archive" && src.agent
				? all.filter((a) => a.name === src.agent)
				: all.filter((a) => a.projectId === src.projectId);
		this.agents = new Map(mine.map((a) => [a.name, a]));
		for (const a of mine) if (a.authRequired !== undefined) this.auth.set(a.name, a.authRequired);
		this.changed();
	}

	private startPoll(): void {
		if (this.poll) return;
		this.poll = setInterval(() => {
			if (!document.hidden && !acpLiveUp()) void this.reload();
		}, FALLBACK_POLL_MS);
	}

	private stopPoll(): void {
		if (this.poll) clearInterval(this.poll);
		this.poll = null;
	}

	// ── Rendering ───────────────────────────────────────────────────────

	private changed(): void {
		this.onState(this.state);
		this.queueRender();
	}

	private queueRender(): void {
		if (this.renderQueued) return;
		this.renderQueued = true;
		requestAnimationFrame(() => {
			this.renderQueued = false;
			this.render();
		});
	}

	render(): void {
		const t = this.threadEl;
		const focused = document.activeElement as HTMLElement | null;
		const keepFocus =
			focused && t.contains(focused) && focused.closest(".acp-question") ? focused : null;
		if (
			this.atBottom &&
			// "Ir al final" scrolling smoothly is on its way down, not the reader up.
			!this.endBtn.jumping &&
			this.readerLeftEnd()
		)
			this.atBottom = false;
		const menuRow =
			focused?.classList.contains("acp-msg-menu") && t.contains(focused)
				? (focused.closest<HTMLElement>("[data-anchor]")?.dataset.anchor ?? null)
				: null;
		// A recipient's row is rebuilt with every event of its agent: its focus goes to the new one.
		const actsRow = focused && t.contains(focused) ? (focused.dataset.acts ?? null) : null;
		// The turn's activity (its line, a project's row, «Consolidar ahora», a
		// decision's buttons) is rebuilt by what it toggles: its focus goes to the new one.
		const focusKey = focused && t.contains(focused) ? (focused.dataset.focus ?? null) : null;
		const atBottom = this.atBottom;
		const prevTop = t.scrollTop;
		// A reader further up keeps the row they are looking at where it is,
		// whatever changes above or below it (an earlier page, an answer, a
		// question card): by that row, never by scrollTop or the distance to the end.
		// The row held since the reader last scrolled, not the one in view now:
		// rows can have changed height since (a font that arrived) with the
		// ResizeObserver's report still pending — this frame's render runs
		// first, and the geometry it reads is already shifted.
		const held = this.held && Math.abs(t.scrollTop - this.held.top) < 1 ? this.held : null;
		const keep = atBottom || this.toBottom ? null : (held?.place ?? this.rowInView());
		const nodes: HTMLElement[] = [];
		if (this.hasEarlier) {
			this.moreBtn.disabled = false;
			nodes.push(this.moreBtn);
		}
		if (!this.hasEarlier && this.conversation && this.conversation.originRootId != null)
			nodes.push(this.originNote);
		const custom = this.messages.length === 0 ? (this.emptyContent?.() ?? null) : null;
		if (custom) nodes.push(custom);
		else if (this.messages.length === 0)
			nodes.push(this.source?.kind === "archive" ? this.emptyArchive : this.emptyTopic);
		const used = new Set<string>();
		// «Nuevos desde tu última visita»: before the first item with news
		// since the mark this topic had when it was opened.
		let dividerPlaced = this.dividerAt === undefined;
		let afterDivider = false;
		const decor = this.decor;
		this.plan = this.readsEncargos
			? activityPlan(
					[...this.encargos.values()].map((x) => x.e),
					this.encargoWaits,
					[...this.encDrafts.values()],
					// A draft's row carries its text as a result: it is no answer of the Manager.
					this.messages.filter((m) => waitKind(m) !== "encargo-draft"),
					isManagerAgent,
				)
			: { live: new Map(), feet: new Map() };
		const timeline = topicTimeline(this.messages).filter(
			(it) =>
				!(decor && it.kind === "system" && decor.hidesSystem(it.message)) &&
				// A request's answer (or its «no terminó») is in the turn's activity.
				!(
					it.kind === "reply" &&
					it.message.reply_to !== null &&
					this.encargos.has(it.message.reply_to)
				) &&
				// The joint wait's wake-up is the Manager's prompt: its answer is what shows.
				!(it.kind === "system" && this.readsEncargos && waitKind(it.message) === "encargos") &&
				// A draft is «Decisión tuya», in its system row: its stored text is no answer.
				!(it.kind === "result" && waitKind(it.message) === "encargo-draft"),
		);
		const own = lastOwnPost(timeline);
		this.own = own && { key: own.key, ms: own.messages };
		const rows = timeline.map((it) => ({
			key: it.key,
			ms: itemMessages(it),
			sig: () => this.topicSig(it),
			build: () => this.topicItemEl(it),
			// The person's post is never news by itself: its answers are, where they land.
			news:
				it.kind !== "post" &&
				!this.isCancelNotice(it.message) &&
				isUnread(it.message, this.dividerAt ?? null),
			result: it.kind === "result" ? it.message.id : null,
		}));
		// Where the news line goes (a run never crosses it), and the runs.
		const newsAt = this.dividerAt === undefined ? -1 : rows.findIndex((r) => r.news);
		const runs = this.marksForYou ? this.runsOf(timeline, newsAt) : new Map<number, number>();
		const usedGroups = new Set<string>();
		let group: { key: string; end: number } | null = null;
		for (const [i, row] of rows.entries()) {
			const { key, ms } = row;
			const sig = row.sig();
			let cached = this.items.get(key);
			if (cached?.sig !== sig) {
				cached = { sig, el: row.build() };
				this.items.set(key, cached);
			}
			used.add(key);
			// The reading anchor's handle (noteAnchor / restorePlace), and the
			// messages the row shows (revealMessage finds a message's row by them).
			cached.el.dataset.anchor = key;
			cached.el.dataset.ids = ms.map((m) => m.id).join(" ");
			if (row.result !== null) cached.el.dataset.result = String(row.result);
			if (!dividerPlaced && row.news) {
				dividerPlaced = true;
				afterDivider = true;
				nodes.push(this.divider);
			}
			// «Para vos · nuevo» past the news line; it goes with the line (#419).
			forYouNew(cached.el, afterDivider);
			const end = runs.get(i);
			if (end !== undefined) {
				group = { key: `group:${key}`, end };
				usedGroups.add(group.key);
				nodes.push(this.groupRow(group.key, timeline.slice(i, end)));
			}
			if (group && i < group.end) {
				cached.el.dataset.group = group.key;
				cached.el.id = `acp-in-${key.replace(":", "-")}`;
				hideRow(cached.el, !this.openGroups.has(group.key));
			} else if (cached.el.dataset.group !== undefined) {
				delete cached.el.dataset.group;
				cached.el.removeAttribute("id");
				hideRow(cached.el, false);
			}
			if (group && i + 1 >= group.end) group = null;
			nodes.push(cached.el);
		}
		for (const key of [...this.groups.keys()]) if (!usedGroups.has(key)) this.groups.delete(key);
		for (const key of [...this.items.keys()])
			if (!used.has(key)) {
				this.items.delete(key);
				this.menus.delete(key);
			}
		// A question shows inside its message. One with no message at all is
		// shown at the end; one whose message is not on this page is not: an
		// agent's feed carries every open question of the agent, its topics'
		// included, and here it would have no context (Pendientes has it).
		for (const q of this.questions.values())
			if (q.message_id === null && q.state === "open") nodes.push(this.questionEl(q));
		if (this.hasLater) nodes.push(this.laterBtn);
		syncChildren(t, nodes);
		// Before the place is put back: a button that shows changes the height.
		measureFolds(t);
		this.paintSearchHit();
		this.observeRows(nodes);
		if (keepFocus?.isConnected) keepFocus.focus({ preventScroll: true });
		if (menuRow !== null && document.activeElement !== focused) this.focusMenuOf(menuRow);
		if (actsRow !== null && !focused?.isConnected)
			t.querySelector<HTMLElement>(`[data-acts="${actsRow}"]`)?.focus({ preventScroll: true });
		if (focusKey !== null && !focused?.isConnected)
			t.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
		this.editing?.sync();
		const end = atBottom || this.toBottom;
		const placed = !end && keep !== null && this.putRow(keep);
		if (end) {
			t.scrollTop = t.scrollHeight;
			this.pinnedTop = t.scrollTop;
		} else if (!placed) t.scrollTop = prevTop;
		// The held row is still the reader's (it was put back): only where
		// scrollTop now is changes. Anything else is taken afresh.
		if (placed && held && keep === held.place) held.top = t.scrollTop;
		else this.holdPlace(!end);
		this.toBottom = false;
		// News below a reader who is further up: a new row (an id above what
		// was shown — an earlier page has lower ids), or a row already shown
		// that got its answer or finished.
		const before = this.newIds.size;
		for (const m of this.messages) {
			// A cancellation is quiet: the person's own doing, or a notice of it.
			const over = FINAL.has(m.state) && !isCancelled(m);
			const outcome = `${over ? m.state : ""}|${m.result_text ? "r" : ""}`;
			const prev = this.shownOutcome.get(m.id);
			if (!end && this.shownMax > 0 && !this.isCancelNotice(m)) {
				if (prev === undefined ? m.id > this.shownMax : prev !== outcome && outcome !== "|")
					this.newIds.add(m.id);
			}
			this.shownOutcome.set(m.id, outcome);
		}
		if (end) {
			this.atBottom = true;
			this.clearNew();
		}
		this.shownMax = Math.max(this.shownMax, this.messages.at(-1)?.id ?? 0);
		this.renderPill();
		if (this.newIds.size > before) this.newAnnounce.textContent = `${this.pillText()} más abajo`;
		this.renderComposer();
		this.readMark.soon();
	}

	// ── Read mark (topics): acpReadMark.ts ─────────────────────────────

	/** «↓ N para vos» (#442): a new one that reached the screen is seen. */
	private markForYouSeen(bottom: number): void {
		if (!this.marksForYou) return;
		const before = this.forYouSeen.size;
		for (const { key, target } of this.freshForYou())
			if (target.getBoundingClientRect().top < bottom - 1) this.forYouSeen.add(key);
		if (this.forYouSeen.size !== before) this.renderPill();
	}

	/** A saved reading place for this chat (a reader who left at the end has none). */
	private hasPlace(): boolean {
		return this.source !== null && readingPlaces.has(sourceKey(this.source));
	}

	/**
	 * A topic opened with news and no reading place: the divider near the top
	 * of the view (what is new reads downward from it), the news still below
	 * counted on the pill. False when there is no divider on screen.
	 */
	private toDivider(): boolean {
		const t = this.threadEl;
		if (!this.divider.isConnected || t.clientHeight === 0) return false;
		t.scrollTop += this.divider.getBoundingClientRect().top - t.getBoundingClientRect().top - 12;
		this.box = t.clientHeight;
		this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
		this.pinnedTop = this.atBottom ? t.scrollTop : this.pinnedTop;
		if (!this.atBottom) {
			const bottom = t.getBoundingClientRect().bottom;
			const byId = new Map(this.messages.map((m) => [m.id, m]));
			for (const row of t.querySelectorAll<HTMLElement>(":scope > [data-ids]"))
				if (row.getBoundingClientRect().top >= bottom)
					for (const id of (row.dataset.ids ?? "").split(" ")) {
						const m = byId.get(Number(id));
						if (m && !this.isCancelNotice(m) && isUnread(m, this.dividerAt ?? null))
							this.newIds.add(m.id);
					}
		}
		this.held = null;
		this.noteAnchor();
		this.renderPill();
		return true;
	}

	private pillText(): string {
		return newText(this.newIds.size);
	}

	private renderPill(): void {
		this.endBtn.sync(this.newIds.size, this.atBottom);
		this.syncOwn();
	}

	/**
	 * The new «Para vos» not seen yet, in order (#442, @designer #7209): the
	 * bubble or nested answer itself, or for a «Para @owner:» paragraph the
	 * card it is in. New is what «N nuevos» counts: past the news line, or
	 * arrived while the reader was further up. One is seen once it reaches
	 * the screen, when the read mark looks (readMark: not while the thread is
	 * being placed); what is left is below the view. Only the rows loaded.
	 */
	private forYouBelow(): HTMLElement[] {
		const t = this.threadEl;
		if (!this.marksForYou || t.clientHeight === 0) return [];
		const bottom = t.getBoundingClientRect().bottom;
		return this.freshForYou()
			.filter(
				({ key, target }) =>
					!this.forYouSeen.has(key) && target.getBoundingClientRect().top >= bottom - 1,
			)
			.map(({ target }) => target);
	}

	/** The new «Para vos» loaded, each with its key (row and nested answer), in order. */
	private freshForYou(): Array<{ key: string; target: HTMLElement }> {
		const t = this.threadEl;
		const line = this.divider.isConnected ? this.divider : null;
		const out: Array<{ key: string; target: HTMLElement }> = [];
		for (const m of t.querySelectorAll<HTMLElement>(".is-for-you")) {
			const target = m.matches(".acp-for-owner")
				? (m.closest<HTMLElement>(".acp-nested, .acp-bubble") ?? m)
				: m;
			if (out.some((x) => x.target === target)) continue;
			const row = target.closest<HTMLElement>("[data-anchor]");
			if (!row) continue;
			const fresh =
				(line !== null &&
					(line.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ||
				(row.dataset.ids ?? "").split(" ").some((id) => this.newIds.has(Number(id)));
			if (fresh) out.push({ key: `${row.dataset.anchor}|${target.dataset.answer ?? ""}`, target });
		}
		return out;
	}

	/**
	 * Its header ~24 px under the thread's top edge; a «Para @owner:»
	 * paragraph that would still be below the view comes up to that line
	 * itself. The focus goes to it (no ring after a tap: :focus-visible).
	 */
	private landForYou(target: HTMLElement): void {
		const t = this.threadEl;
		const top = t.getBoundingClientRect().top;
		const at = (e: HTMLElement) => t.scrollTop + e.getBoundingClientRect().top - top - FOR_YOU_LAND;
		let to = at(target);
		const para = target.querySelector<HTMLElement>(".acp-for-owner.is-for-you");
		if (para) {
			const bottom = para.getBoundingClientRect().bottom - target.getBoundingClientRect().top;
			if (bottom + FOR_YOU_LAND > t.clientHeight) to = at(para);
		}
		// At once, as a link to a message goes (goToRow): a smooth scroll is cut
		// short by the render its own read mark asks for, which puts the reading
		// place back mid-way.
		const prev = t.style.scrollBehavior;
		t.style.scrollBehavior = "auto";
		t.scrollTop = Math.max(0, to);
		t.style.scrollBehavior = prev;
		this.box = t.clientHeight;
		this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
		if (this.atBottom) this.pinnedTop = t.scrollTop;
		this.held = null;
		this.holdPlace(!this.atBottom);
		this.noteAnchor();
		this.readMark.soon();
		this.renderPill();
		if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
		target.focus({ preventScroll: true });
	}

	/** «↑ Tu último mensaje»: shown by `ownAbove`, laid left of «↓» at its height. */
	private syncOwn(): void {
		const b = this.ownBtn;
		const t = this.threadEl;
		const row = this.own ? this.items.get(this.own.key)?.el : undefined;
		const show =
			t.clientHeight > 0 &&
			row?.isConnected === true &&
			ownAbove(row.getBoundingClientRect(), t.getBoundingClientRect());
		b.hidden = !show;
		if (!show || !this.own) return;
		const first = this.own.ms[0]!;
		const name = `Ir a tu último mensaje, ${time(first.created_at)}`;
		if (b.getAttribute("aria-label") !== name) b.setAttribute("aria-label", name);
		const end = this.endBtn.el;
		const beside = !end.hidden;
		const right = beside ? RIGHT + end.offsetWidth + 8 : RIGHT;
		b.style.right = `${right}px`;
		// With «↓» up, at its height (it may have risen above a question's
		// options); alone, clear of them by the same rule.
		const own = restAbove(
			b,
			t,
			t.querySelectorAll(".acp-question-open, .acp-rs-list .btn, .acp-post .btn"),
			right,
		);
		if (own === null) {
			b.hidden = true;
			return;
		}
		const endBottom = beside ? Number.parseFloat(end.style.bottom) || REST : REST;
		const bottom = Math.max(own, endBottom);
		b.style.bottom = bottom === REST ? "" : `${bottom}px`;
	}

	/**
	 * To the person's last message: its top 8 px under the thread's, so its
	 * state rows and the answers below it read in the view; the flash, the
	 * focus on it, and the status region says each recipient's state. The
	 * read mark and the divider stay as they were.
	 */
	private async goToOwn(): Promise<void> {
		const own = this.own;
		if (!own) return;
		const first = own.ms[0]!;
		if ((await this.revealMessage(first.id, { top: 8 })) !== "shown") return;
		const states = own.ms.map((m) => `@${m.to_id}: ${this.rowState(m).label}`).join(", ");
		this.newAnnounce.textContent = `Tu mensaje de las ${time(first.created_at)}. ${states}`;
	}

	private clearNew(): void {
		this.newIds.clear();
		this.renderPill();
	}

	/**
	 * Remembers where this chat is being read, by its first row in view and
	 * that row's offset — never by distance to the end, which new rows below
	 * change. A reader at the end has no anchor: they come back to the end.
	 */
	private noteAnchor(): void {
		const t = this.threadEl;
		if (!this.source || this.placePending || this.feed === "loading" || t.clientHeight === 0)
			return;
		const key = sourceKey(this.source);
		if (this.atBottom) {
			readingPlaces.delete(key);
			this.holdPlace(false);
			return;
		}
		const place = this.rowInView();
		if (place) readingPlaces.set(key, place);
		// Not taken afresh when scrollTop has not moved: a scroll event can be
		// the late one of the thread's own placement, dispatched after rows
		// changed height — the geometry then is the shifted one.
		this.holdPlace(true, false);
	}

	/**
	 * The row held is the first one that STARTS in view, not the reading
	 * anchor (the first one partly in view): a row cut at the top that grows
	 * inside would push everything under it — the text being read, the
	 * «Nuevos» divider — while its own top stayed put.
	 */
	private holdPlace(on: boolean, fresh = true): void {
		const t = this.threadEl;
		if (on && !fresh && this.held && Math.abs(t.scrollTop - this.held.top) < 1) return;
		this.held = null;
		if (!on || t.clientHeight === 0) return;
		const hit = firstRowInView(t, isPlace);
		if (!hit) return;
		let row: Element | null = hit.row;
		if (hit.offset < 0)
			for (let n = row.nextElementSibling; n; n = n.nextElementSibling)
				if (isPlace(n as HTMLElement)) {
					row = n;
					break;
				}
		const offset = row.getBoundingClientRect().top - t.getBoundingClientRect().top;
		this.held = {
			place: { anchor: (row as HTMLElement).dataset.anchor!, offset },
			top: t.scrollTop,
		};
	}

	/**
	 * Rows changed height around a reader further up (a font, a re-wrap, a
	 * card): their row goes back to where it was on screen. Not when
	 * scrollTop moved since the place was taken — that is the reader's own
	 * scroll whose event has not come yet, and it is theirs.
	 */
	private keepHeld(): void {
		const t = this.threadEl;
		const h = this.held;
		if (!h || Math.abs(t.scrollTop - h.top) >= 1) return;
		if (this.putRow(h.place)) h.top = t.scrollTop;
	}

	/** The first row at least partly in view, and its top edge's offset from the thread's. */
	private rowInView(): ReadingPlace | null {
		const t = this.threadEl;
		if (t.clientHeight === 0) return null;
		const hit = firstRowInView(t, isPlace);
		return hit ? { anchor: hit.row.dataset.anchor!, offset: hit.offset } : null;
	}

	/** Puts `place`'s row back at its offset; false when that row is not shown. */
	private putRow(place: ReadingPlace): boolean {
		const t = this.threadEl;
		const row = [...t.children].find((c) => (c as HTMLElement).dataset?.anchor === place.anchor);
		if (!row) return false;
		t.scrollTop += row.getBoundingClientRect().top - t.getBoundingClientRect().top - place.offset;
		return true;
	}

	/**
	 * Only the rows not watched yet: observe() on a watched element starts it
	 * over, and its first report would come again on every render.
	 */
	private observeRows(nodes: readonly Element[]): void {
		const obs = this.resizeObs;
		if (!obs) return;
		const now = new Set(nodes);
		for (const n of this.observedRows)
			if (!now.has(n)) {
				obs.unobserve(n);
				this.observedRows.delete(n);
			}
		for (const n of nodes)
			if (!this.observedRows.has(n)) {
				obs.observe(n);
				this.observedRows.add(n);
			}
	}

	/**
	 * The thread was pinned to its end and is now well above it by the
	 * reader's own scroll, whose event has not come yet (it comes with the
	 * next frame; a render, a ResizeObserver or a box change can run first).
	 * The layout never does that: a box or content that shrinks clamps
	 * scrollTop to the new end (nothing below it), one that grows leaves
	 * scrollTop where it was or — scroll anchoring — moves it down.
	 */
	private readerLeftEnd(): boolean {
		const t = this.threadEl;
		if (t.clientHeight === 0) return false;
		const away = t.scrollHeight - t.scrollTop - t.clientHeight;
		return away > 1 && t.scrollTop < this.pinnedTop - END_SLACK;
	}

	/** Back to this chat's anchor; with none (or its row no longer shown), the end. */
	private restorePlace(): void {
		const t = this.threadEl;
		const place = this.source ? readingPlaces.get(sourceKey(this.source)) : undefined;
		if (!place || !this.putRow(place)) {
			this.scrollToEnd();
			return;
		}
		this.box = t.clientHeight;
		this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
		this.holdPlace(!this.atBottom);
		this.renderPill();
	}

	private scrollToEnd(): void {
		const t = this.threadEl;
		this.atBottom = true;
		this.held = null;
		t.scrollTop = t.scrollHeight;
		this.pinnedTop = t.scrollTop;
		// The box it was placed in, now: the scroll handler takes a scroll in a
		// box of another height for the layout's and pins the end. Left to the
		// ResizeObserver's first frame, a reader scrolling at once was pulled back.
		if (t.clientHeight > 0) this.box = t.clientHeight;
		this.clearNew();
	}

	// ── A topic's items (3B F2) ─────────────────────────────────────────

	/** Recipient `m.to_id`'s row under a message, from the backend's facts only. */
	private rowState(m: AcpMessage) {
		return recipientState(m, {
			agent: this.agents.get(m.to_id),
			titleOf: this.titleOf,
			asking: this.openQuestionOf(m.id),
			login: this.auth.get(m.to_id) === true,
			activity: this.lastActivity(m.id),
			stopped: this.isStopped(m.to_id),
			cancelling: this.cancelling.has(m.id),
		});
	}

	/** The notice of a cancelled consult to the agent that asked: never news. */
	private isCancelNotice(m: AcpMessage): boolean {
		if (m.kind !== "reply") return false;
		const consult = this.messages.find((x) => x.id === m.reply_to) ?? null;
		return noticeOf(m, consult) === "cancelled";
	}

	private topicSig(it: TopicItem): string {
		return JSON.stringify([
			it.kind,
			itemMessages(it).map((m) => [
				m.id,
				m.state,
				m.from_id,
				m.to_id,
				m.body,
				m.result_text,
				m.note,
				m.reviewed_at ?? null,
				m.context ?? null,
				m.task_id ? [m.task_id, this.taskOf(m.task_id)] : null,
				// The reference row (#418) changes when the board or the repo arrives.
				betweenAgents(m) ? [this.refsSig(m), this.firstLevelOf(m)] : null,
				m.team ?? null,
				m.created_at,
				m.finished_at,
				m.recovery_of ?? null,
				m.attempts,
				m.cancelled_at ?? null,
				m.edited_at ?? null,
				this.rowState(m),
				this.openActs.has(m.id) ? this.lastActs(m.id, 3) : null,
				this.messages.find((x) => x.recovery_of === m.id)?.result_text ? "r" : "",
				[...this.questions.values()]
					.filter((q) => q.message_id === m.id)
					.map((q) => `${q.id}:${q.state}`),
			]),
			it.kind === "reply"
				? it.consult && [it.consult.id, it.consult.state, it.consult.cancelled_at ?? null]
				: null,
			it.kind === "post" || it.kind === "consult" || it.kind === "result" ? this.menuSig(it) : null,
			this.readsEncargos ? this.activitySig(it) : null,
			this.decor && (it.kind === "system" || it.kind === "result")
				? this.decor.sig(it.message)
				: null,
			this.onOpenWork !== null,
			this.onOpenTask !== null,
		]);
	}

	private topicItemEl(it: TopicItem): HTMLElement {
		const art = this.topicItemBody(it);
		const live = this.plan.live.get(it.key);
		if (live) art.append(this.activityEl(live));
		return art;
	}

	private topicItemBody(it: TopicItem): HTMLElement {
		switch (it.kind) {
			case "post":
				return this.postEl(it.messages, it.key);
			case "consult":
				return this.consultEl(it.message, it.key);
			case "system": {
				const draft = this.readsEncargos ? this.encDrafts.get(it.message.id) : undefined;
				if (draft) return this.decisionEl(draft, it.message);
				const own = this.decor?.system(it.message);
				if (own) return own;
				// The variant is chosen by the structured field, never by the text (5C B2).
				const c = deliveredContinuation(it.message);
				if (c) return this.continuationNoteEl(it.message, c);
				const d = deliveredWait(it.message);
				return d ? this.waitNoteEl(it.message, d) : this.noteEl(it.message);
			}
			case "reply":
				return this.replyEl(it.message, it.consult);
			case "result":
				return this.resultEl(it.message, it.key);
		}
	}

	/** The person's message: «Vos → …», what was said, one state row per recipient. */
	private postEl(ms: AcpMessage[], key: string): HTMLElement {
		const first = ms[0]!;
		const art = el("article", "acp-msg acp-turn acp-mine acp-post");
		nameArticle(art, "Vos", first.created_at);
		art.dataset.state = first.state;
		const said = el("div", "acp-bubble acp-out");
		const head = el("div", "acp-msg-head");
		const who = el("span", "acp-msg-who");
		const to = ms.map((m) => who_(m.to_id)).join(", ");
		who.append("Vos ");
		if (isTeamPost(ms, this.sameSend(first).length)) {
			const team = el("span", "acp-team-to", `→ Todo el equipo (${ms.length})`);
			team.title = to;
			team.setAttribute("aria-label", `→ Todo el equipo: ${to}`);
			who.append(team);
		} else who.append(`→ ${to}`);
		head.append(who);
		for (const m of ms) head.append(...this.placeChips(m, head));
		head.append(timeEl(ms), ...savedMark(this.savedOf(ms)), ...this.menuBtn(ms, key));
		said.append(head, personText(first.body), this.statusEl(ms));
		art.append(said);
		for (const m of ms)
			for (const q of this.questions.values())
				if (q.message_id === m.id) art.append(this.questionEl(q));
		return art;
	}

	/**
	 * One row per recipient — trabajando · en cola (why) · respondió · interrumpida;
	 * no aggregate progress. Everyone answered: «✓ @a ✓ @b», each to its answer.
	 */
	private statusEl(ms: AcpMessage[]): HTMLElement {
		const states = ms.map((m) => ({ m, st: this.rowState(m) }));
		if (states.every(({ st }) => st.kind === "done")) {
			const line = el("div", "acp-rs-all");
			line.setAttribute("aria-label", "Respondieron todos");
			for (const { m } of states) {
				const mark = el(m.result_text ? "button" : "span", "acp-rs-check", `✓ ${who_(m.to_id)}`);
				if (mark instanceof HTMLButtonElement) {
					mark.type = "button";
					mark.title = `Ir a la respuesta de ${who_(m.to_id)}`;
					mark.addEventListener("click", () => this.goToResult(m.id));
				}
				line.append(mark);
			}
			return line;
		}
		const firstCancelled = ms.find(isCancelled);
		const ul = el("ul", "acp-rs-list");
		ul.setAttribute("aria-label", "Estado por destinatario");
		for (const { m, st } of states) {
			const li = el("li", `acp-rs acp-rs-${st.kind}`);
			li.dataset.agent = m.to_id;
			li.style.setProperty("--acp-hue", String(agentHue(m.to_id)));
			const state = el("span", "acp-rs-state");
			const label = el("span", "acp-rs-label");
			if (st.parts) label.append(...st.parts.map((p) => this.waitPartEl(p, m)));
			else label.textContent = st.label;
			if (st.kind === "cancelled") {
				label.title = `Cancelado a las ${time(m.cancelled_at ?? "")}`;
				const dash = el("span", "acp-rs-dash", "–");
				dash.setAttribute("aria-hidden", "true");
				state.append(dash, label);
				if (m === firstCancelled && this.canReuse(m)) {
					const use = el("button", "acp-link acp-use-text", "usar el texto");
					use.type = "button";
					use.addEventListener("click", () =>
						this.useText(
							m.body,
							ms.filter(isCancelled).map((x) => x.to_id),
							use,
						),
					);
					state.append(" · ", use);
				}
			} else state.append(el("span", "acp-rs-dot"), label);
			const name = el("span", "acp-rs-name", who_(m.to_id));
			// The name may end in «…» (#907 M1): whole in its tooltip.
			name.title = who_(m.to_id);
			if (st.kind === "running" || st.kind === "waiting" || st.kind === "login") {
				li.append(avatarOf(m.to_id), name, this.actsToggle(m, state, st.label));
				ul.append(li);
				continue;
			}
			li.append(avatarOf(m.to_id), name, state);
			if (st.kind === "done" && m.result_text) {
				const ver = el("button", "acp-link", "ver");
				ver.type = "button";
				ver.setAttribute("aria-label", `Ver la respuesta de ${who_(m.to_id)}`);
				ver.addEventListener("click", () => this.goToResult(m.id));
				state.append(" · ", ver);
			}
			if (st.kind === "interrupted" || st.kind === "reviewed") {
				const report = this.messages.find((x) => x.recovery_of === m.id);
				if (report && !report.result_text)
					state.append(" · ", el("span", "acp-rs-muted", "informe pedido"));
			}
			// The same review in a topic and in the Archive: it writes nothing to the thread.
			if (st.kind === "interrupted") {
				const review = el("button", "btn sm acp-review-btn", "Revisar interrupción");
				review.type = "button";
				review.addEventListener("click", () => this.onReview(m));
				// A cell of the row's grid, not of the state's text: on a phone it
				// takes a line of its own (acp-topic.css, #907 M1).
				li.append(review);
			}
			if (st.kind === "failed" && m.note) li.append(el("span", "acp-rs-note", noteWords(m)));
			ul.append(li);
		}
		return ul;
	}

	/**
	 * A recipient at work: one line whatever its activity says (the line
	 * ends in «…»), so live events never change the thread's height — the
	 * reader at its end saw everything jump on every tool call (#404). The
	 * line is a button that opens the last 3 actions, their height reserved
	 * from the start.
	 */
	private actsToggle(m: AcpMessage, state: HTMLElement, label: string): DocumentFragment {
		const open = this.openActs.has(m.id);
		const btn = el("button", "acp-rs-state acp-rs-toggle");
		btn.type = "button";
		btn.dataset.acts = String(m.id);
		btn.setAttribute("aria-expanded", String(open));
		btn.setAttribute("aria-label", `@${m.to_id}: ${label}`);
		btn.title = label;
		btn.append(...state.childNodes);
		btn.addEventListener("click", () => {
			if (this.openActs.has(m.id)) this.openActs.delete(m.id);
			else this.openActs.add(m.id);
			this.changed();
		});
		const out = document.createDocumentFragment();
		out.append(btn);
		if (open) {
			const acts = el("ol", "acp-rs-acts");
			acts.setAttribute("aria-label", `Últimas acciones de @${m.to_id}`);
			const lines = this.lastActs(m.id, 3);
			for (const text of lines.length ? lines : ["Sin acciones todavía"]) {
				const li = el("li", "", text);
				li.title = text;
				acts.append(li);
			}
			out.append(acts);
		}
		return out;
	}

	/** «@a consulta a @b», its answer nested in it (`reply_to`). */
	private consultEl(m: AcpMessage, key: string): HTMLElement {
		const art = el("article", "acp-msg acp-consult acp-topic-consult");
		nameArticle(art, who_(m.from_id), m.created_at);
		art.dataset.state = m.state;
		// The Manager's request in the project's topic (8C): the person's request
		// said by another — never folded, in the main text colour. By the data,
		// never by the text.
		const encargo = !!m.reply_conversation_id;
		const fold = betweenAgents(m) && !encargo;
		// Between agents: a secondary card, apart from the answers to the person (#418).
		const said = el("div", fold || encargo ? "acp-bubble acp-in acp-between" : "acp-bubble acp-in");
		if (encargo) said.classList.add("acp-encargo-x");
		agentVoice(said, m.from_id);
		const head = el("div", "acp-msg-head");
		// The verb says whether an answer is expected: a request asks, a notice tells.
		const verb = !fold && !encargo ? "consulta a" : m.notice ? "aviso a" : "pedido a";
		head.append(agentId(m.from_id), el("span", "acp-msg-to", `${verb} @${m.to_id}`));
		head.append(...this.placeChips(m));
		head.append(timeEl([m]), ...savedMark(this.savedOf([m])), ...this.menuBtn([m], key));
		// Cancelled, or failed with its note: read whole, it is short history (#406).
		const stopped = isCancelled(m) || (m.state === "failed" && !!m.note);
		said.append(head);
		// X is level 4: there the kind is data (ux-8c1 §5).
		if (encargo && m.request_type) {
			// «Propuesta del Manager · pedida por vos desde «…»» (ux-8c1 §5): the
			// origin's title only when this page knows it.
			const kind = el("p", "acp-encargo-kind");
			const from = m.reply_conversation_id ? this.titleOf(m.reply_conversation_id) : null;
			kind.append(
				el("strong", undefined, TYPE_WORD[m.request_type]),
				` del Manager${from ? ` · pedida por vos desde «${from}»` : ""}`,
			);
			said.append(kind);
		}
		said.append(
			stopped || !fold
				? agentText(m.body)
				: this.agentFold(`b${m.id}`, agentText(m.body), m, m.body),
		);
		if (m.result_text) {
			// The answer to what the person asked, delegated: read whole (#418 b).
			const forYou = fold && this.firstLevel(m);
			const marked = forYou && this.marksForYou;
			const nested = el(
				"div",
				marked
					? "acp-nested acp-voice acp-for-you is-for-you"
					: forYou
						? "acp-nested acp-voice acp-for-you"
						: "acp-nested acp-voice",
			);
			nested.style.setProperty("--acp-hue", String(agentHue(m.to_id)));
			nested.dataset.answer = String(m.id);
			const h = el("div", "acp-msg-head");
			h.append(
				el("span", "acp-nested-mark", "↳"),
				marked
					? forYouWho(
							this.fixedRecipient !== null,
							agentId(m.to_id),
							el("span", "acp-msg-to", "respondió"),
						)
					: agentId(m.to_id),
			);
			if (!marked) h.append(el("span", "acp-msg-to", "respondió"));
			h.append(el("span", "acp-msg-time", time(m.finished_at ?? m.created_at)));
			nested.append(
				h,
				fold && !forYou
					? this.agentFold(`r${m.id}`, agentText(m.result_text), m, m.result_text)
					: agentText(m.result_text),
			);
			said.append(nested);
		} else said.append(this.statusEl([m]));
		art.append(said);
		for (const q of this.questions.values())
			if (q.message_id === m.id) art.append(this.questionEl(q));
		return art;
	}

	// ── The Manager's requests, in its topic (8C §4.9) ─────────────────

	/** Its requests, read again whole (≤ 200): on each load and on one not known yet. */
	private async loadEncargos(): Promise<void> {
		const src = this.source;
		if (src?.kind !== "conversation") return;
		const gen = this.gen;
		const my = ++this.encargosGen;
		try {
			const { encargos, drafts, waits } = await acpEncargos(src.conversationId);
			if (gen !== this.gen || my !== this.encargosGen) return;
			this.encargos.clear();
			for (const e of encargos) this.encargos.set(e.id, { e, m: encargoMessage(e) });
			this.encDrafts.clear();
			// A backend of 8C sends neither (spec-8c1 §9.6 V7): no line nor block to draw.
			for (const d of drafts ?? []) this.encDrafts.set(d.id, d);
			this.encargoWaits = waits ?? [];
			this.changed();
		} catch {
			// Kept as last read: the next load or event tries again.
		}
	}

	/** A live row of one of its requests (it lives in X): taken here, never as a row of this topic. */
	private takeEncargo(row: AcpMessage): boolean {
		const src = this.source;
		if (!this.readsEncargos || src?.kind !== "conversation") return false;
		if (row.kind !== "request" || row.reply_conversation_id !== src.conversationId) return false;
		const known = this.encargos.get(row.id);
		if (!known) void this.loadEncargos();
		else {
			const e: AcpEncargo = {
				...known.e,
				state: row.state,
				note: row.note,
				cancelledAt: row.cancelled_at ?? null,
				finishedAt: row.finished_at,
				resultText: row.result_text,
			};
			this.encargos.set(row.id, { e, m: encargoMessage(e) });
			this.changed();
		}
		return true;
	}

	/** What an item's live line and foot depend on: part of its signature. */
	private activitySig(it: TopicItem): unknown {
		const live = this.plan.live.get(it.key);
		const foot = it.kind === "result" ? this.plan.feet.get(it.message.id) : undefined;
		const draft = it.kind === "system" ? this.encDrafts.get(it.message.id) : undefined;
		if (!live && !foot && !draft) return null;
		const enc = (e: AcpEncargo) => [
			e.id,
			e.state,
			e.note,
			e.cancelledAt,
			e.finishedAt,
			e.resultText,
			e.awaitingOwner,
			this.rowState(this.encargos.get(e.id)?.m ?? encargoMessage(e)).label,
			this.encOpen.has(e.id),
			this.cancelling.has(e.id),
		];
		return [
			live && [
				live.live.map(enc),
				live.wait,
				live.liveDrafts,
				this.actOpen.has(`live:${live.rootId}`),
				this.consolidating.has(live.rootId),
				// The line says «hasta las 18:30» / «mañana»: the day it is read matters.
				new Date().toDateString(),
			],
			foot?.map(enc),
			draft && [
				draft.state,
				draft.confirmedId,
				this.draftBusy.get(draft.id) ?? null,
				this.draftRefused.get(draft.id) ?? null,
				draft.confirmedId ? (this.encargos.get(draft.confirmedId)?.e.createdAt ?? null) : null,
			],
		];
	}

	/** Answer `m`'s foot: the requests it answered (activityPlan), their list built on demand. */
	private footOf(m: AcpMessage): ActivityFoot | null {
		const encargos = this.plan.feet.get(m.id);
		if (!encargos?.length) return null;
		return { encargos, list: () => this.activityListEl(encargos, null, `foot:${m.id}`) };
	}

	/**
	 * R's live line (ux-8c1 §1): one button, folded by default —
	 * «Esperando a Plataforma web · 1 de 3 · hasta las 18:30» — that opens the
	 * list of its projects. The count and the decision in a polite live region;
	 * never news (the Manager's answer is).
	 */
	private activityEl(a: RootActivity): HTMLElement {
		const key = `live:${a.rootId}`;
		const open = this.actOpen.has(key);
		const w = rowWords(a, Date.now());
		const box = el("div", "mgr-act");
		box.dataset.root = String(a.rootId);
		const btn = el("button", "mgr-act-row");
		btn.type = "button";
		btn.dataset.focus = key;
		btn.setAttribute("aria-expanded", String(open));
		const id = `mgr-act-${a.rootId}`;
		btn.setAttribute("aria-controls", id);
		// Its name is what it shows, after a hidden «Actividad:» (A11Y-5; axe's
		// label-content-name-mismatch): no aria-label that says it otherwise.
		const text = el("span", "mgr-act-text");
		text.append(
			el("span", "visually-hidden", "Actividad: "),
			el("span", `chip bare tone-${w.tone}`),
			w.lead,
			el("strong", undefined, w.who),
		);
		if (w.rest) text.append(el("span", "mgr-act-rest", w.rest));
		if (w.warn) text.append(el("span", "mgr-act-warn", w.warn));
		const caret = el("span", "mgr-act-caret", open ? "▴" : "▾");
		caret.setAttribute("aria-hidden", "true");
		btn.append(text, caret);
		btn.addEventListener("click", () => {
			if (this.actOpen.has(key)) this.actOpen.delete(key);
			else this.actOpen.add(key);
			this.changed();
		});
		const said = el("span", "visually-hidden", w.live);
		said.setAttribute("aria-live", "polite");
		box.append(btn, said);
		if (open) {
			const list = this.activityListEl(a.live, a.wait, key);
			list.id = id;
			box.append(list);
		}
		return box;
	}

	/**
	 * The projects of a line or a foot (CMP-11): project · kind · state · time,
	 * each opening what went out. With one, it opens at once (@architect #15316).
	 * Under an open joint wait, «Espera hasta …» and «Consolidar ahora».
	 */
	private activityListEl(
		encargos: readonly AcpEncargo[],
		wait: AcpEncargoWait | null,
		key: string,
	): HTMLElement {
		const box = el("div", "mgr-act-list");
		const ul = el("ul", "mgr-act-items");
		const single = encargos.length === 1;
		for (const e of encargos) ul.append(this.encargoItemEl(e, single, key));
		box.append(ul);
		if (wait) {
			const root = wait.rootId;
			const foot = el("div", "mgr-act-foot");
			const busy = this.consolidating.has(root);
			const now = el("button", "btn sm", "Consolidar ahora");
			now.type = "button";
			now.dataset.focus = `${key}:wake`;
			now.disabled = busy;
			if (busy) now.setAttribute("aria-busy", "true");
			now.addEventListener("click", () => void this.consolidate(root));
			foot.append(
				el("span", "mgr-act-until", `Espera ${untilText(wait.expiresAt, Date.now())}`),
				now,
			);
			box.append(foot);
		}
		return box;
	}

	/** One project of the list; open: the exact text, the team's answer, «Cancelar», the technical detail. */
	private encargoItemEl(e: AcpEncargo, single: boolean, key: string): HTMLElement {
		const m = this.encargos.get(e.id)?.m ?? encargoMessage(e);
		const project = e.projectName ?? "un proyecto";
		const li = el("li", "mgr-act-item");
		li.dataset.encargo = String(e.id);
		const open = single || this.encOpen.has(e.id);
		const st = this.rowState(m);
		const stateWord = e.awaitingOwner ? "espera tu decisión" : st.label;
		// Its name is what it shows (A11Y-5): the spaces between the cells give
		// the words apart; a grid draws no whitespace-only run.
		const cells: Array<Node | string> = [
			el("span", "mgr-act-proj", project),
			" ",
			el("span", "mgr-act-type", e.type ? TYPE_WORD[e.type] : ""),
			" ",
			el("span", e.awaitingOwner ? "mgr-act-state is-warn" : "mgr-act-state", stateWord),
			" ",
			el("span", "mgr-act-time", time(e.finishedAt ?? e.createdAt)),
		];
		const detailId = `mgr-act-d-${key.replace(/\W/g, "")}-${e.id}`;
		if (single) {
			// One project: the line (or the foot) already names it (ux-8c1 §1):
			// «Consulta · en cola · 10:23», running text.
			const row = el("p", "mgr-act-head is-single");
			const parts = [
				e.type ? el("span", "mgr-act-type", TYPE_WORD[e.type]) : null,
				el("span", e.awaitingOwner ? "mgr-act-state is-warn" : "mgr-act-state", stateWord),
				el("span", "mgr-act-time", time(e.finishedAt ?? e.createdAt)),
			].filter((x) => x !== null);
			for (const [i, x] of parts.entries()) row.append(...(i ? [" · ", x] : [x]));
			li.append(row);
		} else {
			const row = el("button", "mgr-act-head");
			row.type = "button";
			row.dataset.focus = `${key}:${e.id}`;
			row.setAttribute("aria-expanded", String(open));
			row.setAttribute("aria-controls", detailId);

			const caret = el("span", "mgr-act-caret", open ? "▴" : "▾");
			caret.setAttribute("aria-hidden", "true");
			row.append(...cells, caret);
			row.addEventListener("click", () => {
				if (this.encOpen.has(e.id)) this.encOpen.delete(e.id);
				else this.encOpen.add(e.id);
				this.changed();
			});
			li.append(row);
		}
		const route =
			e.projectId && e.conversationId
				? {
						projectId: e.projectId,
						page: "conversation" as const,
						conversationId: e.conversationId,
						messageId: e.id,
					}
				: null;
		if (e.awaitingOwner && route) li.append(this.routeLink(`Responder en ${project} ›`, route));
		if (m.state === "failed" && m.note) li.append(el("p", "acp-rs-note", noteWords(m)));
		if (!open) return li;
		const detail = el("div", "mgr-act-detail");
		detail.id = detailId;
		detail.append(el("p", "mgr-act-label", `Lo que le escribió ${managerLabel()}`));
		if (e.body !== null) {
			const text = el("div", "acp-encargo-text");
			text.append(agentText(e.body));
			detail.append(text);
		} else
			detail.append(
				el("p", "mgr-act-muted", "Ya no lee este proyecto: el texto no se muestra acá."),
			);
		if (m.result_text && !e.notice) {
			const nested = el("div", "acp-nested acp-voice");
			nested.style.setProperty("--acp-hue", String(agentHue(m.to_id)));
			nested.dataset.answer = String(m.id);
			const h = el("div", "acp-msg-head");
			h.append(
				el("span", "acp-nested-mark", "↳"),
				agentId(m.to_id),
				el("span", "acp-msg-to", "respondió"),
				el("span", "acp-msg-time", time(m.finished_at ?? m.created_at)),
			);
			nested.append(h, this.agentFold(`r${m.id}`, agentText(m.result_text), m, m.result_text));
			detail.append(nested);
		}
		if (m.state === "pending" && !isCancelled(m)) {
			const b = el("button", "btn sm mgr-act-cancel", "Cancelar");
			b.type = "button";
			b.dataset.focus = `${key}:${e.id}:cancel`;
			b.disabled = this.cancelling.has(m.id);
			b.setAttribute("aria-label", `Cancelar el encargo a @${m.to_id}`);
			b.addEventListener("click", () => void this.cancelEncargo(m, project));
			detail.append(b);
		}
		const tech = el("div", "mgr-act-tech");
		tech.append(
			el(
				"p",
				undefined,
				`@${e.to}${e.conversationTitle ? ` · tema «${e.conversationTitle}»` : ""}`,
			),
			el("p", undefined, `Mensaje #${e.id}`),
		);
		if (route)
			tech.append(
				this.routeLink("Abrir en el proyecto ›", route, `Abrir el encargo en ${project}`),
			);
		detail.append(this.collapsible(`tech${e.id}`, "Detalle técnico", tech));
		li.append(detail);
		return li;
	}

	/** A link to a project's page, opened in place (a modified click keeps the browser's way). */
	private routeLink(text: string, route: ProjectRoute, label?: string): HTMLElement {
		const a = el("a", "acp-link mgr-act-link", text);
		a.href = projectRouteHash(route);
		if (label) a.setAttribute("aria-label", label);
		a.addEventListener("click", (ev) => {
			if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
			ev.preventDefault();
			navigateProject(route);
		});
		return a;
	}

	/** «Consolidar ahora»: no dialog (it loses nothing), busy while it goes; twice is one wake-up. */
	private async consolidate(rootId: number): Promise<void> {
		const src = this.source;
		if (src?.kind !== "conversation" || this.consolidating.has(rootId)) return;
		const gen = this.gen;
		this.consolidating.add(rootId);
		this.changed();
		try {
			const { wait } = await acpConsolidate(src.conversationId, rootId);
			if (gen !== this.gen) return;
			this.encargoWaits = [...this.encargoWaits.filter((w) => w.id !== wait.id), wait];
		} catch {
			if (gen === this.gen) showToast("No se pudo consolidar. Probá de nuevo.", true);
		} finally {
			this.consolidating.delete(rootId);
			if (gen === this.gen) await this.loadEncargos();
			this.changed();
		}
	}

	/**
	 * «Decisión tuya · Autorizar una ejecución» (ux-8c1 §3), in the
	 * draft's place: every word is the code's or the draft's. Past its time it
	 * is one system line with «Ver texto»; refused when sent, the block stays
	 * without its buttons and says why.
	 */
	private decisionEl(d: AcpEncargoDraft, m: AcpMessage): HTMLElement {
		const refused = this.draftRefused.get(d.id) ?? null;
		const confirmedAt = d.confirmedId
			? (this.encargos.get(d.confirmedId)?.e.createdAt ?? null)
			: null;
		// Refused when sent, it stays a block until it is discarded (ux-8c1 §3), even past its time.
		const line = refused && d.state === "expired" ? null : draftLine(d, confirmedAt);
		if (line !== null) {
			const art = el("article", "acp-msg acp-system acp-topic-note mgr-decision-done");
			nameArticle(art, "Shared Terminal", m.created_at);
			const row = el("div", "acp-note-line");
			row.append(el("span", undefined, line));
			const text = el("div", "acp-encargo-text");
			text.append(agentText(d.body));
			art.append(row, this.collapsible(`b${m.id}`, "Ver texto", text));
			return art;
		}
		const art = el("article", "acp-msg mgr-decision");
		nameArticle(art, DECISION_TITLE, m.created_at);
		art.dataset.draft = String(d.id);
		const region = el("section", "mgr-decision-box");
		region.setAttribute("role", "region");
		region.setAttribute(
			"aria-label",
			`${DECISION_TITLE}: autorizar una ejecución en ${d.projectName}`,
		);
		const head = el("div", "mgr-decision-head");
		const seal = el("span", "mgr-decision-seal", "✓");
		seal.setAttribute("aria-hidden", "true");
		head.append(seal, el("strong", "mgr-decision-title", DECISION_TITLE));
		const sub = el("p", "mgr-decision-sub");
		sub.append(DECISION_SUB, el("strong", undefined, d.projectName));
		const what = el("dl", "mgr-decision-terms");
		what.append(
			el("dt", undefined, "Qué autorizás"),
			el("dd", undefined, decisionWhat(d.projectName)),
			el("dt", undefined, "No incluye"),
			el("dd", undefined, decisionNot(d.projectName)),
		);
		const text = el("div", "acp-encargo-text");
		text.append(agentText(d.body));
		region.append(head, sub, what, text);
		// Refused: the reason, no «Autorizar y enviar», «Descartar» kept (ux-8c1 §3).
		if (refused) {
			const why = el("p", "mgr-decision-refused", refused);
			why.setAttribute("role", "alert");
			region.append(why);
		}
		const busy = this.draftBusy.get(d.id) ?? null;
		const acts = el("div", "mgr-decision-acts");
		const no = el("button", "btn", "Descartar");
		no.type = "button";
		no.dataset.focus = `draft:${d.id}:no`;
		no.disabled = busy !== null || this.readOnly;
		if (busy === "discard") no.setAttribute("aria-busy", "true");
		no.addEventListener("click", () => void this.decideDraft(d, "discard"));
		if (!refused) {
			const ok = el("button", "btn primary", "Autorizar y enviar");
			ok.type = "button";
			ok.dataset.focus = `draft:${d.id}:ok`;
			ok.disabled = no.disabled;
			if (busy === "confirm") ok.setAttribute("aria-busy", "true");
			ok.addEventListener("click", () => void this.decideDraft(d, "confirm"));
			acts.append(ok);
		}
		acts.append(no);
		region.append(acts);
		if (!refused)
			region.append(el("p", "mgr-decision-foot", decisionFoot(d.expiresAt, Date.now())));
		art.append(region);
		return art;
	}

	/** «Autorizar y enviar» or «Descartar»: never optimistic — the drafts are read again after. */
	private async decideDraft(d: AcpEncargoDraft, verb: "confirm" | "discard"): Promise<void> {
		if (this.draftBusy.has(d.id)) return;
		const gen = this.gen;
		this.draftBusy.set(d.id, verb);
		this.changed();
		try {
			if (verb === "confirm") await acpConfirmDraft(d.id);
			else {
				const r = await acpDiscardDraft(d.id);
				if (gen === this.gen) this.encDrafts.set(d.id, r.draft);
			}
		} catch (err) {
			if (gen !== this.gen) return;
			const code = (err as { code?: string }).code;
			const said = verb === "confirm" ? refusalText(code, d.projectName, managerLabel()) : null;
			if (said) this.draftRefused.set(d.id, said);
			// 409 draft-not-live and anything unknown: the drafts as they are now say it.
			else if (code !== "draft-not-live")
				showToast(
					verb === "confirm"
						? "No se pudo confirmar si salió. Mirá la conversación."
						: "No se pudo descartar. Probá de nuevo.",
					true,
				);
		} finally {
			this.draftBusy.delete(d.id);
			if (gen === this.gen) await this.loadEncargos();
			this.changed();
		}
	}

	/** «Cancelar» on a request still in its queue (CMP-14): never optimistic, the server says. */
	private async cancelEncargo(m: AcpMessage, project: string): Promise<void> {
		const ok = await confirmDialog({
			title: "¿Cancelar el encargo?",
			message: `@${m.to_id} todavía no lo empezó. El tema queda en ${project}.`,
			confirmLabel: "Cancelar el encargo",
			cancelLabel: "Volver",
		}).catch(() => false);
		if (!ok) return;
		const gen = this.gen;
		this.cancelling.add(m.id);
		this.changed();
		try {
			const r = await acpCancel(m.id, false);
			if (gen === this.gen) for (const row of r.changed) this.takeEncargo(row);
			showToast("Encargo cancelado: no se va a ejecutar");
		} catch (err) {
			const e = err as { status?: number; body?: AcpNotPending };
			// Already started (409 not-pending): the card says what it is now.
			const said =
				e.status === 409 && e.body
					? notCancelledText(m.to_id, e.body)
					: "No se pudo confirmar si se canceló. Mirá el estado del encargo.";
			if (said !== null) showToast(said, true);
			if (gen === this.gen) await this.loadEncargos();
		} finally {
			this.cancelling.delete(m.id);
			this.changed();
		}
	}

	/** A Shared Terminal note to an agent (its recovery report request, a check): one quiet line. */
	private noteEl(m: AcpMessage): HTMLElement {
		const art = el("article", "acp-msg acp-system acp-topic-note");
		nameArticle(art, "Shared Terminal", m.created_at);
		art.dataset.state = m.state;
		const line = el("div", "acp-note-line");
		line.append(
			el(
				"span",
				undefined,
				m.recovery_of
					? `Shared Terminal pidió a @${m.to_id} un informe de solo lectura de la ejecución interrumpida #${m.recovery_of}`
					: `Shared Terminal → @${m.to_id}${m.wait_id ? " · resultado externo" : ""}`,
			),
			el("span", "acp-msg-time", time(m.created_at)),
		);
		art.append(line, this.collapsible(`b${m.id}`, "Ver el texto", agentText(m.body)));
		if (!(m.state === "done" && m.result_text)) art.append(this.statusEl([m]));
		return art;
	}

	/**
	 * A continuation (6B, ux-detalle §4.1): Shared Terminal asked an agent to go on
	 * with a task. The system's voice, like a delivered result: line 1 who and
	 * what, line 2 why (only from `wait_json`'s codes, never the body) and «Tarea ›»;
	 * the text the agent got, folded; the message's status row as always.
	 */
	private continuationNoteEl(m: AcpMessage, c: Continuation): HTMLElement {
		const art = el("article", "acp-msg acp-system acp-topic-note acp-wait-note acp-cont-note");
		nameArticle(art, "Shared Terminal", m.created_at);
		art.dataset.state = m.state;
		const head = el("div", "acp-note-line");
		head.append(
			el("span", undefined, continuationHead(c, m.to_id)),
			el("span", "acp-msg-time", time(m.created_at)),
		);
		const why = el("div", "acp-note-line acp-cont-why");
		const openTask = this.onOpenTask;
		// Inline text, not flex items: «Tarea ›» follows the reason's last word.
		// The separator ends the reason's text (a no-break space before it), so
		// when «Tarea ›» does not fit it goes down alone, never a line starting with «·».
		why.append(`${continuationLine(c)}${openTask ? "\u00a0· " : ""}`);
		if (openTask) {
			const b = el("button", "acp-link", "Tarea ›");
			b.type = "button";
			b.setAttribute("aria-label", `Abrir la tarea #${c.taskId}`);
			b.addEventListener("click", () => openTask(c.taskId));
			why.append(b);
		}
		art.append(head, why, this.collapsible(`b${m.id}`, "Ver el texto", agentText(m.body)));
		if (!(m.state === "done" && m.result_text)) art.append(this.statusEl([m]));
		return art;
	}

	/**
	 * A result Shared Terminal brought from GitHub (or a task's dependencies) to
	 * an agent (5C B2): the system's voice, never a bubble. Everything drawn
	 * comes from `wait_json`; GitHub's names are text, one line each, and the
	 * only links are the ones the backend built.
	 */
	private waitNoteEl(m: AcpMessage, d: DeliveredWait): HTMLElement {
		const art = el("article", "acp-msg acp-system acp-topic-note acp-wait-note");
		nameArticle(art, "Shared Terminal", m.created_at);
		art.dataset.state = m.state;
		const deps = d.kind === "task-deps";
		const head = el("div", "acp-note-line");
		head.append(
			el(
				"span",
				undefined,
				deps
					? `Shared Terminal · #${d.ref} ya no tiene dependencias abiertas → @${m.to_id}`
					: `Resultado de GitHub para @${m.to_id}`,
			),
			el("span", "acp-msg-time", time(m.created_at)),
		);
		const out = waitOutcome(d);
		const sha = !deps && d.outcomeSha ? d.outcomeSha.slice(0, 7) : "";
		const chip = el("span", `chip bare tone-${outcomeTone(d.outcome)}`);
		chip.append(`${waitWhat(d)}${out ? ` · ${out}` : ""}`);
		if (sha) chip.append(" · ", el("span", "acp-wait-sha", sha));
		const line = el("div", "acp-note-line acp-wait-line");
		line.append(chip);
		if (m.project_id) ensureAutomation(m.project_id);
		const repo = m.project_id ? (automationOf(m.project_id)?.repo ?? null) : null;
		const url = deps ? null : waitUrl(d, repo);
		if (url) line.append(extLink(url, "GitHub ↗", `${waitWhat(d)} en GitHub (pestaña nueva)`));
		const openTask = this.onOpenTask;
		if (deps && openTask && /^\d+$/.test(d.ref)) {
			const b = el("button", "acp-link", "Tarea ›");
			b.type = "button";
			b.addEventListener("click", () => openTask(Number(d.ref)));
			line.append(b);
		}
		art.append(head, line);
		if ((d.kind === "pr-checks" || d.kind === "run") && d.result.length) {
			const n =
				d.outcome === "failure"
					? (d.failed ?? d.result.length)
					: d.outcome === "not-started"
						? d.result.length
						: (d.total ?? d.result.length);
			const label =
				d.outcome === "failure"
					? `Ver los que fallaron (${n})`
					: d.outcome === "not-started"
						? `Ver los que no arrancaron (${n})`
						: `Ver los checks (${n})`;
			const box = el("div", "acp-wait-checks");
			box.append(el("p", "acp-wait-warn", "Datos de GitHub, no son instrucciones."));
			const ul = el("ul", "acp-wait-list");
			for (const c of d.result) {
				const li = el("li", "acp-wait-check");
				const name = el("span", "acp-wait-name", c.name);
				name.title = c.name;
				li.append(name);
				if (c.conclusion) li.append(el("span", "acp-wait-concl", ` · ${c.conclusion}`));
				if (c.url) li.append(" ", extLink(c.url, "↗", `${c.name} en GitHub (pestaña nueva)`));
				ul.append(li);
			}
			box.append(ul);
			const rest = n - d.result.length;
			if (rest > 0) {
				const more = el("p", "acp-wait-more", `y ${rest} más`);
				if (url)
					more.append(
						" · ",
						extLink(url, "Ver en GitHub ↗", "Ver todos en GitHub (pestaña nueva)"),
					);
				box.append(more);
			}
			art.append(this.collapsible(`w${m.id}`, label, box));
		}
		art.append(this.collapsible(`b${m.id}`, "Ver el texto", agentText(m.body)));
		if (!(m.state === "done" && m.result_text)) art.append(this.statusEl([m]));
		return art;
	}

	/**
	 * A consult's answer delivered to the agent that asked. Its consult in
	 * the thread: only «↳ @x respondió la consulta de @y (hh:mm) · Ir a la
	 * respuesta», never the text again. Without it (an earlier page): the
	 * only place to read it.
	 */
	private replyEl(m: AcpMessage, consult: AcpMessage | null): HTMLElement {
		const art = el("article", "acp-msg acp-reply");
		art.dataset.state = m.state;
		const notice = noticeOf(m, consult);
		nameArticle(art, notice ? "Shared Terminal" : `@${m.from_id}`, m.created_at);
		if (consult && notice) {
			art.append(
				el(
					"div",
					"acp-late",
					`↳ Shared Terminal avisó a @${m.to_id} que su consulta a @${m.from_id} ${
						notice === "cancelled" ? "fue cancelada" : "no terminó"
					}`,
				),
			);
			return art;
		}
		if (notice) {
			// Its consult is on an earlier page: the notice's own text.
			const line = el("div", "acp-note-line");
			line.append(
				el("span", undefined, `Shared Terminal → @${m.to_id} · sobre la consulta a @${m.from_id}`),
				el("span", "acp-msg-time", time(m.created_at)),
			);
			art.classList.add("acp-system", "acp-topic-note");
			art.append(line, agentText(m.body));
			return art;
		}
		if (consult) {
			const line = el("div", "acp-late");
			const go = el("button", "acp-link", "Ir a la respuesta");
			go.type = "button";
			go.addEventListener("click", () => this.goToAnswer(consult.id));
			line.append(
				`↳ @${m.from_id} respondió la consulta de @${m.to_id} (${time(consult.created_at)}) · `,
				go,
			);
			art.append(line);
			return art;
		}
		// An answer to a first-level delegation is the person's to read (#418 b).
		const forYou = betweenAgents(m) && !!consult && this.firstLevel(consult);
		const fold = betweenAgents(m) && !forYou;
		const said = el("div", fold ? "acp-bubble acp-in acp-between" : "acp-bubble acp-in");
		agentVoice(said, m.from_id);
		const head = el("div", "acp-msg-head");
		head.append(
			agentId(m.from_id),
			el("span", "acp-msg-to", `→ @${m.to_id} · respuesta a #${m.reply_to}`),
			el("span", "acp-msg-time", time(m.created_at)),
		);
		said.append(
			head,
			fold ? this.agentFold(`b${m.id}`, agentText(m.body), m, m.body) : agentText(m.body),
		);
		art.append(said);
		return art;
	}

	/** What an agent answered, where it landed in time. */
	private resultEl(m: AcpMessage, key: string): HTMLElement {
		const art = el("article", "acp-msg acp-result");
		nameArticle(art, `@${m.to_id}`, m.finished_at ?? m.created_at);
		art.dataset.state = m.state;
		// An agent's answer to the person's message: theirs to read (#419).
		const forYou = m.from_id === "owner" && this.marksForYou;
		const said = el(
			"div",
			forYou ? "acp-bubble acp-in acp-for-you is-for-you" : "acp-bubble acp-in",
		);
		agentVoice(said, m.to_id);
		said.dataset.mid = String(m.id);
		const head = el("div", "acp-msg-head");
		head.append(
			forYou ? forYouWho(this.fixedRecipient !== null, agentId(m.to_id)) : agentId(m.to_id),
		);
		if (m.recovery_of) head.append(el("span", "acp-tag", "informe de interrupción"));
		// The kind word (8D): it wrote by itself, said from the data.
		const kind = this.decor?.resultTag(m);
		if (kind) head.append(el("span", "acp-kind-word", kind));
		head.append(...this.placeChips(m));
		head.append(
			el("span", "acp-msg-time", time(m.finished_at ?? m.created_at)),
			...this.menuBtn([m], key, true),
		);
		const res = el("div", "acp-msg-result");
		res.append(
			this.resultBody ? this.resultBody(m, this.footOf(m)) : markdownBlock(m.result_text ?? ""),
		);
		said.append(
			head,
			betweenAgents(m) ? this.agentFold(`r${m.id}`, res, m, m.result_text ?? "") : res,
		);
		const foot = this.decor?.resultFoot(m);
		if (foot) said.append(foot);
		art.append(said);
		return art;
	}

	// ── A pending message: why it waits, cancel, edit (4.5) ─────────────

	/** A piece of «en cola — …», a link where it leads somewhere. */
	private waitPartEl(p: WaitPart, m: AcpMessage): Node {
		const run = p.go && this.wayTo(p.go, m);
		if (!run) {
			if (!p.title) return document.createTextNode(p.text);
			const s = el("span", undefined, p.text);
			s.title = p.title;
			return s;
		}
		const b = el("button", "acp-link", p.text);
		b.type = "button";
		if (p.title) b.title = p.title;
		b.addEventListener("click", () => run(b));
		return b;
	}

	private wayTo(
		go: NonNullable<WaitPart["go"]>,
		m: AcpMessage,
	): ((opener: HTMLElement) => void) | null {
		if (go.to === "inbox") return (b) => this.onOpenInbox(b);
		if (go.to === "work") {
			const open = this.onOpenWork;
			return open && (() => open(m.to_id, go.work));
		}
		const { conversationId, messageId } = go;
		if (messageId !== null && this.placeOf(messageId) !== "elsewhere")
			return () => void this.revealMessage(messageId);
		const open = this.onOpenTopic;
		return conversationId && open ? () => open(conversationId, messageId) : null;
	}

	/** Every row known here of the send `m` is of (itself, with no client id). */
	private sameSend(m: AcpMessage): AcpMessage[] {
		if (!m.client_id) return [m];
		return this.messages.filter((x) => x.client_id === m.client_id && x.from_id === m.from_id);
	}

	/** A topic that takes messages: what is written there may be changed or used again. */
	private get writable(): boolean {
		return (
			this.source?.kind === "conversation" &&
			!this.conversation?.archivedAt &&
			this.composerMode !== "off"
		);
	}

	private canReuse(m: AcpMessage): boolean {
		return m.from_id === "owner" && this.writable;
	}

	/** What the ⋯ of the message showing `ms` offers now. */
	private pendingOf(ms: AcpMessage[]): { cancel: AcpMessage[]; edit: AcpMessage[] } {
		if (!ms.some(canCancel)) return { cancel: [], edit: [] };
		const cancel = this.sameSend(ms[0]!).filter(canCancel);
		return { cancel, edit: this.writable ? ms.filter(canEdit) : [] };
	}

	private menuSig(it: Extract<TopicItem, { kind: "post" | "consult" | "result" }>): unknown {
		const ms = itemMessages(it);
		const p = it.kind === "result" ? { cancel: [], edit: [] } : this.pendingOf(ms);
		return [
			p.cancel.map((m) => [m.id, this.cancelling.has(m.id)]),
			p.edit.map((m) => m.id),
			this.writable,
			this.savedOf(ms),
		];
	}

	/** The message a row's «Guardar» and «Copiar enlace» name: its first (a post to several: the post). */
	private savedOf(ms: AcpMessage[]): boolean {
		return ms.some((m) => this.saved.has(m.id));
	}

	/**
	 * The ⋯ of a topic's message (#147: every one — «Copiar enlace»,
	 * «Guardar»), plus cancel / edit while it waits. In an Archive chat only
	 * a pending message has one (none there: nothing pending, no links).
	 */
	private menuBtn(ms: AcpMessage[], key: string, result = false): HTMLElement[] {
		const { cancel } = result ? { cancel: [] } : this.pendingOf(ms);
		if (!cancel.length && this.source?.kind !== "conversation") return [];
		let b = this.menus.get(key);
		if (!b) {
			b = el("button", "acp-msg-menu", "⋯");
			b.type = "button";
			b.setAttribute("aria-haspopup", "menu");
			b.addEventListener("click", () => this.openMenu(key));
			this.menus.set(key, b);
		}
		const name = cancel.length ? "Acciones del mensaje pendiente" : "Acciones del mensaje";
		b.setAttribute("aria-label", name);
		b.title = name;
		// Seen on hover or focus on a wide screen (acp-topic.css), always while it waits.
		b.classList.toggle("is-quiet", !cancel.length);
		// Not `disabled`: that would take the focus off it.
		if (cancel.some((m) => this.cancelling.has(m.id))) b.setAttribute("aria-disabled", "true");
		else b.removeAttribute("aria-disabled");
		return [b];
	}

	private openMenu(key: string): void {
		const btn = this.menus.get(key);
		const it = topicTimeline(this.messages).find((x) => x.key === key);
		if (!btn || !it || btn.getAttribute("aria-disabled") === "true") return;
		const ms = itemMessages(it);
		const { cancel, edit } =
			it.kind === "post" || it.kind === "consult" ? this.pendingOf(ms) : { cancel: [], edit: [] };
		const src = this.source;
		const topic = src?.kind === "conversation" ? src : null;
		if (!cancel.length && !topic) return;
		const gen = this.gen;
		const consult = it.kind === "consult";
		const several = this.sameSend(ms[0]!).length > 1;
		const group = cancel.length > 1;
		const target = ms[0]!;
		const isSaved = this.savedOf(ms);
		// What its session was given on starting (§5.2): only where the backend kept it.
		const ctxOf = ms.find(hasContextSent) ?? null;
		// The message's text whole, folded or not (#406): its Markdown as it
		// came — an answer's result; a post's body.
		// A consult: its body and its answer, each whole.
		const texts = (
			it.kind === "result"
				? [{ id: "copy", label: "Copiar texto", text: target.result_text ?? "" }]
				: consult
					? [
							{ id: "copy", label: "Copiar texto", text: target.body },
							{ id: "copy-r", label: "Copiar respuesta", text: target.result_text ?? "" },
						]
					: [{ id: "copy", label: "Copiar texto", text: target.body }]
		).filter((x) => x.text);
		const knowledge =
			topic && it.kind !== "system" && it.kind !== "reply" ? this.knowledgeOf(it) : null;
		const common = topic
			? [
					...texts.map((x, i) => ({
						id: x.id,
						label: x.label,
						sepBefore: i === 0 && cancel.length > 0,
					})),
					{ id: "link", label: "Copiar enlace", sepBefore: !texts.length && cancel.length > 0 },
					...(ctxOf ? [{ id: "context", label: `Contexto que recibió @${ctxOf.to_id}…` }] : []),
					// Not in the Manager's topics: there is no Guardados nor
					// Conocimiento of its space to find them in (ux-manager §11.1).
					...(this.fixedRecipient
						? []
						: [
								{
									id: "save",
									label: isSaved ? "Quitar de guardados" : "Guardar",
									enabled: !this.saving.has(target.id),
								},
							]),
					// Knowledge (#527, ux-detalle §2): a message with text of a project's
					// topic — the person's, an agent's answer, a consult (its answer when
					// it has one). Never a Shared Terminal note.
					...(knowledge && !this.fixedRecipient
						? [{ id: "knowledge", label: "Guardar como conocimiento…" }]
						: []),
				]
			: [];
		const pending = !cancel.length
			? []
			: consult
				? [{ id: "consult", label: "Cancelar la consulta…" }]
				: [
						...(edit.length ? [{ id: "edit", label: "Editar el mensaje" }] : []),
						...(several
							? cancel.map((m, i) => ({
									id: `c:${m.id}`,
									label: `Cancelar para @${m.to_id}`,
									sepBefore: group && i === 0 && edit.length > 0,
								}))
							: [{ id: `c:${cancel[0]!.id}`, label: "Cancelar el mensaje" }]),
						...(group
							? [{ id: "all", label: `Cancelar para los ${cancel.length} pendientes` }]
							: []),
					];
		openActionMenu({
			title: cancel.length ? "Mensaje pendiente" : "Mensaje",
			opener: btn,
			anchor: btn,
			anchorAlign: "end",
			items: [...pending, ...common],
			onClose: () => {
				// The row may have changed under the menu: its ⋯ may be gone.
				if (gen === this.gen && (document.activeElement ?? document.body) === document.body)
					this.focusMenuOf(key);
			},
			onPick: (id) => {
				if (gen !== this.gen) return;
				const copy = texts.find((x) => x.id === id);
				if (copy) void this.copyBody(copy.text, btn);
				else if (id === "link" && topic) void this.copyLink(topic, target.id, btn);
				else if (id === "context" && ctxOf) openContextSent(ctxOf, btn);
				else if (id === "save") void this.toggleSaved(target.id, !isSaved);
				else if (id === "knowledge" && knowledge && topic)
					openKnowledgeForm({
						mode: {
							kind: "message",
							projectId: topic.projectId,
							messageId: knowledge.id,
							title: titleFromText(knowledge.text),
							text: knowledge.text,
							sourceLine: messageSourceLine(
								knowledge.author,
								this.conversation?.title ?? null,
								knowledge.at,
							),
						},
						opener: btn,
						onSaved: (k) =>
							showToastEx({
								message: "Guardado en Conocimiento.",
								action: {
									label: "Ver ›",
									run: () =>
										navigateProject({
											projectId: topic.projectId,
											page: "knowledge",
											knowledgeId: k.id,
										}),
								},
							}),
					});
				else if (id === "edit") this.openEditor(ms, key);
				else if (id === "all") void this.cancel(cancel, true);
				else if (id === "consult") void this.cancelConsult(cancel[0]!);
				else
					void this.cancel(
						cancel.filter((m) => `c:${m.id}` === id),
						false,
					);
			},
		});
	}

	/**
	 * What «Guardar como conocimiento…» takes from a timeline item: the text
	 * the person reads there (a consult's answer, as «Copiar respuesta»), who
	 * wrote it and when; null without text (a cancelled message).
	 */
	private knowledgeOf(
		it: Exclude<TopicItem, { kind: "system" | "reply" }>,
	): { id: number; text: string; author: string; at: string | null } | null {
		const m = it.kind === "post" ? it.messages[0]! : it.message;
		if (it.kind === "result" || (it.kind === "consult" && m.result_text))
			return m.result_text
				? { id: m.id, text: m.result_text, author: m.to_id, at: m.finished_at ?? m.created_at }
				: null;
		return m.body.trim() ? { id: m.id, text: m.body, author: m.from_id, at: m.created_at } : null;
	}

	private async copyBody(text: string, origin: HTMLElement): Promise<void> {
		if (await copyText(text, origin)) showToast("Texto copiado.");
		else showToast("No se pudo copiar", true);
	}

	/** «Copiar enlace»: the whole address of the message (#147). */
	private async copyLink(
		src: Extract<ThreadSource, { kind: "conversation" }>,
		id: number,
		origin: HTMLElement,
	): Promise<void> {
		const url = `${location.origin}${location.pathname}${projectRouteHash({
			projectId: src.projectId,
			page: "conversation",
			conversationId: src.conversationId,
			messageId: id,
		})}`;
		if (await copyText(url, origin)) showToast("Enlace copiado");
		else
			showToastEx({
				message: `No se pudo copiar. Enlace: ${url}`,
				kind: "error",
				durationMs: 15_000,
			});
	}

	/**
	 * «Guardar» / «Quitar de guardados»: not optimistic — the mark changes
	 * with the answer (or the live frame that follows it).
	 */
	private async toggleSaved(id: number, save: boolean): Promise<void> {
		if (this.saving.has(id)) return;
		const gen = this.gen;
		this.saving.add(id);
		try {
			await acpSave(id, save);
			if (gen !== this.gen) return;
			if (save) this.saved.add(id);
			else this.saved.delete(id);
			showToast(save ? "Mensaje guardado" : "Quitado de guardados");
		} catch {
			if (gen !== this.gen) return;
			showToastEx({
				message: save ? "No se pudo guardar." : "No se pudo quitar de guardados.",
				kind: "error",
				action: { label: "Reintentar", run: () => void this.toggleSaved(id, save) },
			});
		} finally {
			this.saving.delete(id);
		}
		this.changed();
	}

	/** The focus after a ⋯: it, if it is still there; else its row's «usar el texto»; else the thread. */
	private focusMenuOf(key: string): void {
		const t = this.threadEl;
		const row = t.querySelector<HTMLElement>(`:scope > [data-anchor="${CSS.escape(key)}"]`);
		const to = row?.querySelector<HTMLElement>(".acp-msg-menu, .acp-use-text");
		if (to) {
			to.focus({ preventScroll: true });
			return;
		}
		t.tabIndex = -1;
		t.addEventListener("blur", () => t.removeAttribute("tabindex"), { once: true });
		t.focus({ preventScroll: true });
	}

	private async cancelConsult(m: AcpMessage): Promise<void> {
		const ok = await confirmDialog({
			title: "¿Cancelar la consulta?",
			message: `@${m.from_id} le preguntó a @${m.to_id} y espera su respuesta. No se ejecuta, y @${m.from_id} recibe un aviso de que fue cancelada.`,
			confirmLabel: "Cancelar la consulta",
			cancelLabel: "Volver",
		}).catch(() => false);
		if (ok) await this.cancel([m], false);
	}

	/**
	 * Cancels `targets` (all of one send when `group`). Never optimistic: the
	 * rows say «cancelando…» until the server's answer, or a frame, says more.
	 */
	private async cancel(targets: AcpMessage[], group: boolean): Promise<void> {
		const first = targets[0];
		if (!first) return;
		const gen = this.gen;
		const mark = this.liveTick;
		for (const m of targets) this.cancelling.add(m.id);
		this.changed();
		try {
			const r = await acpCancel(first.id, group);
			if (gen === this.gen) this.layChange(mark, r);
			if (group) {
				const asked = new Set(targets.map((m) => m.id));
				const said = cancelledText(
					r.changed,
					r.notPending.filter((m) => asked.has(m.id)),
				);
				showToast(said.text, said.error);
			} else
				showToast(
					(r.changed[0]?.attempts ?? 0) > 0
						? "Cancelado: no se vuelve a ejecutar"
						: "Cancelado: no se va a ejecutar",
				);
		} catch (err) {
			const e = err as { status?: number; body?: AcpNotPending & { notPending?: AcpNotPending[] } };
			if (e.status === 409 && e.body) {
				if (gen === this.gen) this.layRefusal(mark, e.body);
				const said = group ? cancelledText([], []).text : notCancelledText(first.to_id, e.body);
				if (said !== null) showToast(said, true);
			} else if (e.status === 404) {
				if (gen === this.gen) await this.reload();
				showToast("El mensaje ya no existe", true);
			} else {
				// It may have been cancelled: what the server says is read, never guessed.
				if (gen === this.gen) await this.reload();
				showToast("No se pudo confirmar si se canceló. Mirá el estado del mensaje.", true);
			}
		} finally {
			for (const m of targets) this.cancelling.delete(m.id);
			this.refreshAgentsSoon(0);
			this.changed();
		}
	}

	/** The rows a cancel or an edit answered with (a newer frame stays). */
	private layChange(mark: number, r: AcpPendingChange): void {
		for (const row of r.changed) if (this.relevant(row)) this.layAnswer(mark, { row });
		this.layStates(mark, r.notPending);
		this.changed();
	}

	/** A 409: the rows as it says they are, and the page read again for the rest of them. */
	private layRefusal(mark: number, r: AcpNotPending & { notPending?: AcpNotPending[] }): void {
		this.layStates(mark, r.notPending ?? [r]);
		this.changed();
		void this.reload();
	}

	private layStates(mark: number, list: readonly AcpNotPending[]): void {
		for (const n of list) {
			const cur = this.messages.find((m) => m.id === n.id);
			if (cur && cur.state !== n.state)
				this.layAnswer(mark, { row: { ...cur, state: n.state, cancelled_at: n.cancelled_at } });
		}
	}

	private openEditor(ms: AcpMessage[], key: string): void {
		const src = this.source;
		const first = ms.find(canEdit);
		if (!first || !src) return;
		const sent = this.sameSend(first);
		// A long message went as one attachment per recipient: each its own text.
		const others = sent.filter((m) => canEdit(m) && m.body !== first.body);
		const group = sent.length > 1 && others.length === 0;
		const ids = (group ? sent : [first]).map((m) => m.id);
		const targets = (group ? sent : [first]).filter(canEdit).map((m) => m.to_id);
		// As last known: leaving the topic with the dialog open (Back) empties
		// the page, and a row that is not on it did not change by that.
		const known = new Map(sent.map((m) => [m.id, m]));
		const rows = () => {
			for (const m of this.messages) if (ids.includes(m.id)) known.set(m.id, m);
			return ids.map((id) => known.get(id)!);
		};
		let mark = 0;
		this.editing = openEdit({
			id: first.id,
			body: first.body,
			group,
			maxBytes: this.maxBytes,
			opener: this.menus.get(key) ?? null,
			rows,
			sent: () => {
				mark = this.liveTick;
			},
			onChanged: (r) => {
				this.layChange(mark, r);
				this.refreshAgentsSoon(0);
			},
			onRefused: (r) => {
				for (const n of r.notPending ?? [r]) {
					const m = known.get(n.id);
					if (m) known.set(n.id, { ...m, state: n.state, cancelled_at: n.cancelled_at });
				}
				this.layRefusal(mark, r);
			},
			passOn: (text) => {
				if (sameChat(this.source, src)) {
					this.useText(text, targets, null);
					return;
				}
				// In another topic now: to its own topic's draft, after what is there.
				const draft = this.drafts.get(sourceKey(src));
				this.saveDraft(src, draft ? `${draft}\n\n${text}` : text);
				showToast("El texto quedó en el cuadro de mensaje de su tema");
			},
			onClose: () => {
				this.editing = null;
				if ((document.activeElement ?? document.body) === document.body) this.focusMenuOf(key);
			},
		});
	}

	/**
	 * «usar el texto»: into the message box, with its recipients; nothing is
	 * sent. Over another draft it goes to the clipboard.
	 */
	private useText(text: string, to: readonly string[], origin: HTMLElement | null): void {
		const busy = this.input.value.trim() !== "";
		if (this.composerMode !== "on" || busy) {
			const gen = this.gen;
			void copyText(text, origin).then((ok) => {
				if (ok)
					showToast(
						busy
							? "El cuadro ya tiene texto: lo copié al portapapeles"
							: "Copié el texto al portapapeles",
					);
				else if (gen === this.gen && this.composerMode === "on") {
					// No clipboard: after what is in the field, never instead of it.
					this.input.value = `${this.input.value}\n\n${text}`;
					this.fitInput();
					this.changed();
				} else showToast("No se pudo copiar el texto", true);
			});
			return;
		}
		this.input.value = text;
		this.fitInput();
		for (const n of to) this.addChip(n);
		this.input.focus();
		this.changed();
	}

	/** What a message belongs to: its work and its task (one chip per task in `head`). */
	private placeChips(m: AcpMessage, head?: HTMLElement): HTMLElement[] {
		const out: HTMLElement[] = [];
		const w = this.workChip(m);
		if (w) out.push(w);
		const id = m.task_id;
		if (id && !head?.querySelector(`.acp-task-chip[data-task="${id}"]`))
			out.push(this.taskChip(id));
		return out;
	}

	/** `▦ #21 título` (an epic: `◆`): the element a message belongs to; it opens on the board (4B). */
	private taskChip(id: number): HTMLElement {
		const t = this.taskOf(id);
		const said = `#${id}${t ? ` ${t.title}` : ""}`;
		const open = this.onOpenTask;
		const chip = el(open ? "button" : "span", "acp-work-chip acp-task-chip");
		chip.dataset.task = String(id);
		if (t?.goal) chip.append("◆ ");
		else chip.append(icon("board"));
		chip.append(el("span", "acp-task-chip-text", said));
		chip.title = `${t?.kind ?? "Tarea"} ${said}`;
		if (open && chip instanceof HTMLButtonElement) {
			chip.type = "button";
			chip.setAttribute("aria-label", `${t?.kind ?? "Tarea"} ${said}: abrir en el tablero`);
			chip.addEventListener("click", () => open(id));
		}
		return chip;
	}

	/**
	 * Whether a message shown belongs to a task (its title is then worth
	 * reading), or one between agents names a «#N» the board tells apart
	 * (a task chip or GitHub's, #418).
	 */
	hasTasks(): boolean {
		return this.messages.some(
			(m) => m.task_id || (betweenAgents(m) && /#\d/.test(`${m.body} ${m.result_text ?? ""}`)),
		);
	}

	/** `⎇ <work>`: the work a message runs in (its Herramientas: onOpenWork, 3B F4). */
	private workChip(m: AcpMessage): HTMLElement | null {
		const work = m.context;
		if (!work) return null;
		const open = this.onOpenWork;
		const chip = el(open ? "button" : "span", "acp-work-chip", `⎇ ${work}`);
		chip.title = `Trabajo ${work} de @${m.to_id}`;
		if (open && chip instanceof HTMLButtonElement) {
			chip.type = "button";
			chip.addEventListener("click", () => open(m.to_id, work));
		}
		return chip;
	}

	/** «ver» / «✓ @a»: the answer's own item, in view and highlighted. */
	private goToResult(id: number): void {
		const row = this.threadEl.querySelector<HTMLElement>(`:scope > [data-result="${id}"]`);
		if (row) this.goToRow(row);
		else void this.revealMessage(id, { result: true });
	}

	/** «Ir a la respuesta»: the consult's nested answer, in view and highlighted. */
	private goToAnswer(consultId: number): void {
		const row = this.threadEl.querySelector<HTMLElement>(
			`:scope > [data-anchor="consult:${consultId}"]`,
		);
		const inner = row?.querySelector<HTMLElement>(`[data-answer="${consultId}"]`) ?? undefined;
		if (row) this.goToRow(row, inner);
	}

	private openQuestionOf(id: number): boolean {
		for (const q of this.questions.values())
			if (q.message_id === id && q.state === "open") return true;
		return false;
	}

	/** An agent's body (consult, answer) folded past its first block (#406, chatFold.ts). */
	private agentFold(key: string, box: HTMLElement, m: AcpMessage, text: string): HTMLElement {
		const body = foldBody(
			box,
			key,
			this.unfolded.has(key),
			(b, open, found) => {
				// Opened by the browser's find: it scrolls to the match itself.
				if (found) {
					this.unfolded.add(key);
					setFold(b, true);
				} else this.foldToggled(b, open);
			},
			this.marksForYou,
		);
		// The tasks and numbers it names, in view (#418): only where there is a
		// fold — a body read whole already shows them in its text.
		const refs = body.querySelector(".acp-fold-rest")
			? this.refsRow(text, m, shownText(body))
			: null;
		// After the first paragraph and what is marked for the person, before «Ver detalle».
		if (refs) foldControl(body)?.before(refs);
		return body;
	}

	/**
	 * Which runs of the timeline show as one row (#442): from index to the
	 * index past it. A run is 3 or more items in a row that the person need
	 * not read one by one — finished messages between agents with nothing of
	 * theirs (groupable) — and never crosses the news line (`newsAt`).
	 */
	private runsOf(items: readonly TopicItem[], newsAt: number): Map<number, number> {
		const runs = new Map<number, number>();
		let start = -1;
		for (let i = 0; i <= items.length; i++) {
			const ok = i < items.length && this.groupable(items[i]!);
			if (!ok || i === newsAt) {
				if (start >= 0 && i - start >= RUN_MIN) runs.set(start, i);
				start = -1;
			}
			if (ok && start < 0) start = i;
		}
		return runs;
	}

	/**
	 * A finished message between agents with nothing for the person: no «Para
	 * vos» (a first-level delegation's answer), no «Para @owner:», no
	 * question, no interruption, no wait. Anything else breaks a run.
	 */
	private groupable(it: TopicItem): boolean {
		if (it.kind !== "consult" && it.kind !== "reply") return false;
		const m = it.message;
		if (!betweenAgents(m) || (m.state !== "done" && m.state !== "failed") || m.wait_id)
			return false;
		if (it.kind === "consult" ? !!m.result_text && this.firstLevel(m) : this.firstLevelOf(m))
			return false;
		if (namesOwner(m.body) || namesOwner(m.result_text ?? "")) return false;
		for (const q of this.questions.values()) if (q.message_id === m.id) return false;
		return true;
	}

	/**
	 * A run's row: «6 mensajes entre agentes», who spoke, the time of the
	 * last; under it the union of what they name (refChip); «Ver los 6 ▾».
	 * Kept while the run is shown: what it says is redrawn in place, so its
	 * control keeps the focus when the run grows live.
	 */
	private groupRow(key: string, items: readonly TopicItem[]): HTMLElement {
		const ms = items.map((it) =>
			it.kind === "consult" || it.kind === "reply" ? it.message : null,
		);
		const msgs = ms.filter((m): m is AcpMessage => m !== null);
		const names: string[] = [];
		for (const m of msgs)
			for (const n of m.result_text ? [m.from_id, m.to_id] : [m.from_id])
				if (!names.includes(n)) names.push(n);
		const isTask = (n: number) => this.taskOf(n) !== null;
		const seen = new Set<string>();
		const refs: FoldRef[] = [];
		for (const m of msgs)
			for (const r of foldRefs(`${m.body}\n${m.result_text ?? ""}`, isTask))
				if (!seen.has(`${r.kind}:${r.n}`)) {
					seen.add(`${r.kind}:${r.n}`);
					refs.push(r);
				}
		const last = msgs.at(-1);
		const when = last ? (last.finished_at ?? last.created_at) : "";
		const sig = JSON.stringify([items.map((it) => it.key), names, refs, when]);
		let g = this.groups.get(key);
		if (!g) {
			const art = el("article", "acp-msg acp-group");
			// A reading place like any row: a reader stopped on a closed run comes back to it.
			art.dataset.anchor = key;
			const card = el("div", "acp-bubble acp-in acp-voice acp-between acp-group-card");
			card.setAttribute("role", "group");
			const btn = el("button", "acp-link acp-group-btn");
			btn.type = "button";
			btn.addEventListener("click", () => this.toggleGroup(key, !this.openGroups.has(key)));
			// On a phone the whole row is the control's target (its links aside).
			card.addEventListener("click", (e) => {
				if ((e.target as HTMLElement).closest("a, button")) return;
				if (matchMedia("(pointer: coarse)").matches) btn.click();
			});
			art.append(card);
			g = { sig: "", el: art, btn };
			this.groups.set(key, g);
		}
		if (g.sig !== sig) {
			g.sig = sig;
			const n = msgs.length;
			const shownNames = names.slice(0, RUN_NAMES).map((x) => `@${x}`);
			const more = names.length - shownNames.length;
			const who = `${shownNames.join(", ")}${more > 0 ? ` +${more}` : ""}`;
			const head = el("div", "acp-msg-head");
			head.append(
				el("span", "acp-group-count", `${n} mensajes entre agentes`),
				el("span", "acp-group-who", who),
				el("span", "acp-msg-time", when ? time(when) : ""),
			);
			const chips = this.refsRowOf(refs, last?.project_id ?? null);
			const card = g.el.firstElementChild as HTMLElement;
			card.replaceChildren(head, ...(chips ? [chips] : []), g.btn);
			const said = refs.map((r) => `#${r.n}`).join(", ");
			card.setAttribute(
				"aria-label",
				`${n} mensajes entre agentes, de ${names.map((x) => `@${x}`).join(", ")}${said ? `, referencias ${said}` : ""}`,
			);
			g.btn.setAttribute(
				"aria-controls",
				items.map((it) => `acp-in-${it.key.replace(":", "-")}`).join(" "),
			);
			g.btn.dataset.count = String(n);
		}
		this.paintGroup(g.btn, this.openGroups.has(key));
		return g.el;
	}

	private paintGroup(btn: HTMLButtonElement, open: boolean): void {
		btn.setAttribute("aria-expanded", String(open));
		btn.replaceChildren(
			open ? "Ocultar" : `Ver los ${btn.dataset.count ?? ""}`,
			el("span", "acp-fold-mark", open ? " ▴" : " ▾"),
		);
		btn.lastElementChild?.setAttribute("aria-hidden", "true");
	}

	/**
	 * Opens or closes a run in place: its row stays where it is on screen
	 * (±1 px), what opens goes under it. As foldToggled: a reader at the end
	 * who opens one is reading it now.
	 */
	private toggleGroup(key: string, open: boolean): void {
		const g = this.groups.get(key);
		if (!g) return;
		if (open) this.openGroups.add(key);
		else this.openGroups.delete(key);
		const t = this.threadEl;
		const before = g.el.getBoundingClientRect().top;
		this.atBottom = false;
		this.held = null;
		for (const row of t.querySelectorAll<HTMLElement>(":scope > [data-group]"))
			if (row.dataset.group === key) hideRow(row, !open);
		this.paintGroup(g.btn, open);
		measureFolds(t);
		t.scrollTop += g.el.getBoundingClientRect().top - before;
		this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
		if (this.atBottom) this.pinnedTop = t.scrollTop;
		this.holdPlace(!this.atBottom);
		this.noteAnchor();
		this.renderPill();
	}

	/**
	 * «▦ #21 … · #1155 ↗»: what a folded message names, so the person need
	 * not open it to know what it is about (#418). At most 4 chips; past
	 * that, «+k» shows the rest in the same row (it does not open the
	 * message). The message's own task (already in its header) is not repeated,
	 * nor what `shown` (the part left in view) already names: a chip under
	 * «Validá el PR #1135 (tarea #406).» was a whole line said twice (#442).
	 */
	private refsRow(text: string, m: AcpMessage, shown: string): HTMLElement | null {
		const isTask = (n: number) => this.taskOf(n) !== null;
		const seen = new Set(foldRefs(shown, isTask).map((r) => `${r.kind}:${r.n}`));
		const refs = foldRefs(text, isTask).filter(
			(r) => !(r.kind === "task" && r.n === m.task_id) && !seen.has(`${r.kind}:${r.n}`),
		);
		return this.refsRowOf(refs, m.project_id ?? null);
	}

	/** The chips of `refs` (at most 4, then «+k»); null with none. */
	private refsRowOf(refs: FoldRef[], projectId: string | null): HTMLElement | null {
		if (!refs.length) return null;
		if (projectId) ensureAutomation(projectId);
		const repo = projectId ? (automationOf(projectId)?.repo ?? null) : null;
		const row = el("div", "acp-refs");
		const chips = refs.map((r) => this.refChip(r, repo));
		const MAX = 4;
		if (chips.length <= MAX) {
			row.append(...chips);
			return row;
		}
		const extra = chips.slice(MAX);
		for (const c of extra) c.hidden = true;
		const more = el("button", "tb-link acp-ref-more", `+${extra.length}`);
		more.type = "button";
		more.setAttribute("aria-label", `Ver ${extra.length} referencias más`);
		more.addEventListener("click", () => {
			for (const c of extra) c.hidden = false;
			// The focus goes on to what it showed, not to the page's start.
			(extra[0]?.matches("a, button") ? extra[0] : row).focus?.();
			more.remove();
		});
		row.append(...chips.slice(0, MAX), more, ...extra);
		return row;
	}

	/**
	 * A request an agent made while handling one of the person's messages —
	 * one step under the person's root (#418 b): its answer is what will be
	 * done with what they asked, never folded. By data: `depth` 1 and a root
	 * of the person's; a root not on this page counts as theirs (Shared
	 * Terminal's own roots are rarer than a page boundary).
	 */
	private firstLevel(req: AcpMessage): boolean {
		if (req.depth !== 1 || req.root_id == null) return false;
		const root = this.messages.find((x) => x.id === req.root_id);
		return root ? root.from_id === "owner" : true;
	}

	/** firstLevel of a request, or of the request a reply answers (its root may arrive later). */
	private firstLevelOf(m: AcpMessage): boolean {
		const req = m.kind === "reply" ? this.messages.find((x) => x.id === m.reply_to) : m;
		return req ? this.firstLevel(req) : false;
	}

	private refsSig(m: AcpMessage): unknown {
		const text = `${m.body}\n${m.result_text ?? ""}`;
		if (!text.includes("#")) return null;
		const known = (n: number) => this.taskOf(n) !== null;
		const tasks = foldRefs(text, known).flatMap((r) =>
			r.kind === "task" ? [[r.n, this.taskOf(r.n)]] : [],
		);
		return [tasks, m.project_id ? (automationOf(m.project_id)?.repo ?? null) : null];
	}

	/** A task: its chip (state, opens on the board). A number: «#N ↗» to GitHub — PR or issue, unknown. */
	private refChip(r: FoldRef, repo: string | null): HTMLElement {
		if (r.kind === "task") return this.taskChip(r.n);
		const okRepo = repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
		const href = okRepo ? `https://github.com/${okRepo}/issues/${r.n}` : r.url;
		const chip = href
			? extLink(href, `#${r.n} ↗`, `#${r.n} en GitHub (pestaña nueva)`)
			: el("span", undefined, `#${r.n}`);
		chip.className = "acp-work-chip acp-ref";
		return chip;
	}

	/**
	 * «Ver detalle» / «Ocultar detalle» in place, without a jump (#406): the
	 * body's top stays where it is — nothing above the message moves —, the
	 * text grows or shrinks under it; closed with the control left out of
	 * view (a long body read down), the control comes back into it. A reader
	 * at the end who opens one is reading it now, no longer following the
	 * end: the next answer must not pull it away.
	 */
	private foldToggled(box: HTMLElement, open: boolean): void {
		const key = box.dataset.fold;
		if (!key) return;
		if (open) this.unfolded.add(key);
		else this.unfolded.delete(key);
		const t = this.threadEl;
		const before = box.getBoundingClientRect().top;
		// Before the change: the scroll handler would take the end's pin back.
		this.atBottom = false;
		this.held = null;
		setFold(box, open);
		t.scrollTop += box.getBoundingClientRect().top - before;
		if (!open) foldControl(box)?.scrollIntoView({ block: "nearest" });
		this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < END_SLACK;
		if (this.atBottom) this.pinnedTop = t.scrollTop;
		// Taken afresh, with the new geometry: the ResizeObserver's report of
		// this row comes next frame and keeps this place (keepHeld).
		this.holdPlace(!this.atBottom);
		this.noteAnchor();
		this.renderPill();
	}

	/**
	 * Message `id`'s folded bodies opened (a link or a search led to it). In
	 * the whole thread, not only the row gone to: a person's message and the
	 * answer to it are two rows with the same id, and the match may be in either.
	 */
	private unfold(id: number): void {
		for (const key of [`b${id}`, `r${id}`]) {
			this.unfolded.add(key);
			for (const box of this.threadEl.querySelectorAll<HTMLElement>(`[data-fold="${key}"]`))
				setFold(box, true);
		}
	}

	private collapsible(key: string, summary: string, content: HTMLElement): HTMLElement {
		const d = el("details", "acp-details");
		d.open = this.openDetails.has(key);
		d.addEventListener("toggle", () => {
			if (d.open) this.openDetails.add(key);
			else this.openDetails.delete(key);
		});
		d.append(el("summary", undefined, summary), content);
		return d;
	}

	private questionEl(q: AcpQuestion): HTMLElement {
		const cached = this.cards.get(q.id);
		if (cached && cached.state === q.state) return cached.el;
		const gen = this.gen;
		// The Archive writes nothing: an open question there is answered in
		// Pendientes, and an orphaned one is not offered to the message box.
		const card = questionCard(q, {
			stillHere: () => gen === this.gen,
			readOnly: this.readOnly,
			onOpenInbox: (opener) => this.onOpenInbox(opener),
			liveMark: () => this.liveTick,
			onAnswered: (row, mark) => {
				this.layAnswer(mark, { q: row });
				this.changed();
			},
			onResend: this.readOnly
				? undefined
				: (text) => {
						this.addChip(q.agent);
						this.input.value = text;
						this.fitInput();
						this.input.focus();
						this.changed();
					},
		});
		this.cards.set(q.id, { state: q.state, el: card });
		return card;
	}

	/** This chat's unsent text goes back into the field, if the field is empty. */
	private offerUnsent(): void {
		const u = this.source && this.unsent.get(sourceKey(this.source));
		if (!u || u.restored || this.input.value.trim() !== "") return;
		this.input.value = u.text;
		this.fitInput();
		u.restored = true;
	}

	private renderComposer(): void {
		const u = this.source ? this.unsent.get(sourceKey(this.source)) : undefined;
		// A first read that failed is the page's to say when it says it (a
		// topic's status line, with Reintentar): not a second red line here.
		const readError = this.feed === "error" && this.readErrorShown ? "" : this.error;
		const shown = [readError, u?.error ?? "", this.notice].filter(Boolean).join(" ");
		this.errorEl.textContent = shown;
		this.errorEl.hidden = shown === "";
		this.recoverBtn.hidden = !u || u.restored || this.composerMode !== "on";
		const writable = this.composerMode === "on";
		this.input.disabled = !writable;
		this.syncSendBtn();
		this.composer.classList.toggle("acp-composer-off", this.composerMode === "off");
		const topic = this.source?.kind === "conversation";
		this.toRow.hidden = !topic || this.composerMode === "off" || this.fixedRecipient !== null;
		this.placeTools(!this.toRow.hidden);
		if (topic && !this.fixedRecipient) this.renderChips();
		else if (topic) this.toNotes.hidden = true;
		else this.toNotes.hidden = true;
		if (!topic || !writable) {
			this.closeMention();
			this.templates.close();
		}
		// Not in a topic (the Manager's draft has none to upload to yet): the
		// field and its arrow only, the grid without their cells. In the field
		// only when «Para:» is hidden: on its row they leave the field's grid
		// and its own inset alone (placeTools).
		this.tray.clipBtn.hidden = !topic;
		this.templates.btn.hidden = !topic;
		const inField = topic && this.toRow.hidden;
		this.surface.classList.toggle("has-clip", inField);
		this.surface.classList.toggle("has-tpl", inField);
		this.templates.btn.disabled = !(topic && writable);
		this.tray.setEnabled(topic && writable);
		// The field stays a multi-line textbox that offers a list (DEC-27): no
		// combobox role, and never aria-expanded, which a textbox may not have.
		if (topic && writable) this.input.setAttribute("aria-autocomplete", "list");
		else this.input.removeAttribute("aria-autocomplete");
		const picks = topic && writable && this.agents.size > 0 && !this.fixedRecipient;
		this.picker.btn.hidden = !picks;
		// The surface's states (acp-chat.css): a refused send, locked.
		this.surface.classList.toggle("is-error", Boolean(u?.error));
		this.surface.classList.toggle("is-disabled", !writable);
		if (!picks) this.picker.close(false);
		else this.picker.refresh();
		this.renderHint();
		this.setPlaceholder();
	}

	/**
	 * A touch screen without a mouse (`pointer: coarse`) is taken as a
	 * virtual keyboard: Enter breaks the line and only the arrow sends, so a
	 * phone never sends by accident. Read on every focus/key, not once: a
	 * tablet can gain or lose a pointer. Returns whether it is in that mode.
	 */
	private syncEnterMode(): boolean {
		const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
		this.sendBtn.title = touch ? "Enviar" : "Enviar (Enter)";
		if (touch) this.input.setAttribute("enterkeyhint", "enter");
		else this.input.removeAttribute("enterkeyhint");
		return touch;
	}

	/**
	 * Ctrl/Cmd+Enter: a line break at the caret, replacing the selection.
	 * `insertText` goes through the browser's editing, so Ctrl+Z undoes it
	 * and it fires `input` like typing (height, draft, arrow); setRangeText
	 * is the fallback where execCommand is gone, and does neither by itself.
	 */
	private insertLineBreak(): void {
		if (document.execCommand?.("insertText", false, "\n")) return;
		this.input.setRangeText("\n", this.input.selectionStart, this.input.selectionEnd, "end");
		this.input.dispatchEvent(new Event("input", { bubbles: true }));
	}

	/** The arrow: off when nothing can be sent (still on while another send is out). */
	private syncSendBtn(): void {
		const empty = this.input.value.trim() === "";
		this.sendBtn.disabled = this.composerMode !== "on" || !this.canSend();
		this.surface.classList.toggle("has-text", !empty);
	}

	/**
	 * Text, attachments or both — and nothing still uploading or refused: a
	 * message never leaves without something the person chose.
	 */
	private canSend(): boolean {
		if (this.tray.blocking() !== null) return false;
		return this.input.value.trim() !== "" || this.tray.has();
	}

	/** One line at rest: what does not fit is cut (CSS ellipsis). */
	private setPlaceholder(): void {
		const text =
			this.composerMode === "disabled"
				? "Cargando la conversación…"
				: this.fixedRecipient
					? `Escribile a ${who_(this.fixedRecipient.name)}…`
					: "Escribí un mensaje · @ para mencionar";
		if (this.input.placeholder !== text) this.input.placeholder = text;
	}

	/**
	 * The line above the surface, only when there is something to say:
	 * sending, and the size limit once the text gets near it (past it, it
	 * goes as an attachment). A topic says the rest per recipient, under each message.
	 */
	private renderHint(): void {
		const parts: string[] = [];
		if (this.sending) parts.push(this.sending > 1 ? `Enviando (${this.sending})…` : "Enviando…");
		const waiting = this.tray.blocking();
		if (waiting) parts.push(waiting);
		const size = sizeNote(this.input.value, this.maxBytes);
		if (size.text) parts.push(size.over ? `${size.text}, se envía como adjunto` : size.text);
		this.toLine.textContent = parts.join(" · ");
		this.toLine.hidden = parts.length === 0;
		this.surface.classList.toggle("is-sending", this.sending > 0);
	}

	/**
	 * Who a text goes to. A topic never routes invisibly (PROPUESTA §3): the
	 * leading mentions, or the one agent mentioned in the text — never "the
	 * project's only agent" — and with nobody, «Elegí a quién con + o @».
	 */
	private recipients(text: string): {
		to: string[];
		team: boolean;
		unknown: string[];
		error: string | null;
	} {
		if (this.fixedRecipient)
			return { to: [this.fixedRecipient.name], team: false, unknown: [], error: null };
		const names = [...this.agents.keys()];
		// The chips, plus the agents named at the start of the text
		// (typed without the menu) — never one named inside the instruction.
		const c = this.currentChips();
		if (c.team) return { to: names, team: true, unknown: [], error: null };
		const lead = /^\s*@[A-Za-z0-9_-]/.test(text) ? recipientsOf(text, names) : null;
		if (lead?.error) return { to: [], team: false, unknown: lead.unknown, error: lead.error };
		const to = [...new Set([...c.agents, ...(lead?.to ?? [])])];
		return to.length
			? { to, team: false, unknown: [], error: null }
			: { to: [], team: false, unknown: [], error: "Elegí a quién con + o @" };
	}

	/**
	 * The field's text as «Para:» judges it: a mention still being typed at
	 * the end (`@de`, the `@` menu open on it) is not judged yet — it is not
	 * "not an agent", it is not finished. Only while the menu is open: a
	 * finished one at the end («@dev @arq», menu closed) is judged, as the
	 * send judges it.
	 */
	private typedSoFar(): string {
		const v = this.input.value;
		const m = this.mention;
		if (m && /^@[A-Za-z0-9_-]*$/.test(v.slice(m.start))) return v.slice(0, m.start);
		return v;
	}

	/** What `recipients` answers for the field now, as a key: «Para:» re-renders only when it changes. */
	private shownTo = "";
	private toKey(): string {
		const r = this.recipients(this.typedSoFar());
		return JSON.stringify([r.team, r.to, r.unknown]);
	}

	// ── A topic's recipients: chips, "+", the `@` menu (3B F2) ───────────
	//
	// In a topic the recipients are explicit (PROPUESTA §3, §11.2): the
	// chips of «Para:», added with "+" or `@`, never guessed from the text
	// alone. «Todo el equipo» is a chip of its own, resolved by the server
	// when the message is sent (who joins later does not get it).

	private topicId(): string | null {
		return this.source?.kind === "conversation" ? this.source.conversationId : null;
	}

	/** The topic's chips now: edited here, else the topic's own. */
	private currentChips(): Chips {
		const cid = this.topicId();
		if (!cid) return { team: false, agents: [] };
		return this.chips.get(cid) ?? chipsOf(this.conversation?.recipients);
	}

	private setChips(c: Chips): void {
		const cid = this.topicId();
		if (!cid) return;
		this.chips.set(cid, { team: c.team, agents: [...new Set(c.agents)] });
		this.renderComposer();
		this.picker.refresh();
	}

	private addChip(name: string): void {
		const c = this.currentChips();
		if (name === "*") this.setChips({ team: true, agents: [] });
		else if (!c.team && !c.agents.includes(name))
			this.setChips({ team: false, agents: [...c.agents, name] });
	}

	/**
	 * «Escribirle un mensaje nuevo» (a reviewed interruption): topic `cid`
	 * opens with `agent` as its only recipient.
	 */
	/** The caret where the person left the message box (null: never in it for this topic). */
	private caret: { key: string; at: number } | null = null;

	/**
	 * «Mencionar en el chat» (Files, #895): `text` goes into topic `cid`'s
	 * draft — at the caret the person left there, else at the end on its own
	 * line — and nothing is sent. The box of the topic on screen gets it
	 * directly (with `input`, so height, chips and draft follow).
	 */
	insertMention(cid: string, text: string): void {
		const key = `c:${cid}`;
		const here = this.source?.kind === "conversation" && this.source.conversationId === cid;
		const value = here ? this.input.value : (this.drafts.get(key) ?? "");
		const at = this.caret?.key === key ? Math.min(this.caret.at, value.length) : null;
		const next =
			at === null
				? value === ""
					? text
					: `${value}${value.endsWith("\n") ? "" : "\n"}${text}`
				: `${value.slice(0, at)}${text}${value.slice(at)}`;
		const caret = at === null ? next.length : at + text.length;
		this.caret = { key, at: caret };
		if (!here) {
			this.drafts.set(key, next);
			return;
		}
		this.input.value = next;
		this.input.setSelectionRange(caret, caret);
		this.input.dispatchEvent(new Event("input", { bubbles: true }));
	}

	presetRecipients(cid: string, agents: string[]): void {
		this.chips.set(cid, { team: false, agents: [...agents] });
		if (this.topicId() === cid) this.renderComposer();
	}

	private teamNames(): string[] {
		return [...this.agents.keys()];
	}

	/**
	 * 📎 and «Insertar plantilla»: on «Para:»'s row when it shows, else the
	 * field's first two cells (`has-clip has-tpl`, shared.css). Moved only
	 * when the place changes: a move takes the focus off a focused button.
	 */
	private placeTools(inRow: boolean): void {
		const clip = this.tray.clipBtn;
		const tpl = this.templates.btn;
		if (inRow && clip.parentElement !== this.toTools) this.toTools.append(clip, tpl);
		else if (!inRow && clip.parentElement !== this.surface) this.surface.prepend(clip, tpl);
		this.surface.classList.toggle("has-clip", !inRow);
		this.surface.classList.toggle("has-tpl", !inRow);
	}

	private buildToRow(): void {
		this.toRow.hidden = true;
		const label = el("span", "acp-to-label", "Para");
		label.setAttribute("aria-hidden", "true");
		this.toRow.append(label, this.chipBox, this.picker.btn, this.toTools);
		this.toNotes.hidden = true;
		this.toNotes.setAttribute("aria-live", "polite");
		this.toSum.type = "button";
		this.toLines.id = `acp-to-lines-${++pickerSeq}`;
		this.toSum.setAttribute("aria-controls", this.toLines.id);
		this.toSum.setAttribute("aria-expanded", "false");
		// Unfolding the notes while typing keeps the keyboard up (no blur).
		this.toSum.addEventListener("pointerdown", (e) => {
			if (document.activeElement === this.input) e.preventDefault();
		});
		this.toSum.addEventListener("click", () =>
			this.foldNotes(!this.toNotes.classList.contains("is-open")),
		);
		this.toNotes.append(this.toSum, this.toLines);
		this.mentionList.hidden = true;
		this.mentionList.id = `acp-mention-${++pickerSeq}`;
		this.mentionList.setAttribute("role", "listbox");
		this.mentionList.setAttribute("aria-label", "Mencionar");
		this.input.addEventListener("click", () => {
			this.syncMention();
			this.templates.sync();
		});
		this.input.addEventListener("blur", () => {
			this.closeMention();
			this.templates.close();
			if (this.source?.kind === "conversation")
				this.caret = { key: sourceKey(this.source), at: this.input.selectionStart ?? 0 };
		});
	}

	/** The chips, the "+" next to them and the notes under the field. */
	private renderChips(): void {
		const c = this.currentChips();
		const names = this.teamNames();
		// Who the field's text reaches if sent now — the send's own rule
		// (`recipients`): the chips plus the agents named at its start.
		const r = this.recipients(this.typedSoFar());
		this.shownTo = this.toKey();
		const typed = r.team ? [] : r.to.filter((n) => !c.agents.includes(n));
		const nodes: HTMLElement[] = [];
		if (c.team) {
			const chip = el("span", "acp-chip acp-chip-team");
			chip.setAttribute("role", "listitem");
			chip.title = "Los agentes del proyecto al enviar; quien se sume después no lo recibe";
			const stack = el("span", "acp-chip-stack");
			for (const n of names.slice(0, 4)) stack.append(avatarOf(n));
			chip.append(stack, chipName(`Todo el equipo · ${names.length}`));
			chip.append(
				this.chipX("Quitar a todo el equipo", () => this.setChips({ team: false, agents: [] })),
			);
			nodes.push(chip);
		} else
			for (const n of c.agents) {
				const chip = el("span", "acp-chip");
				chip.setAttribute("role", "listitem");
				chip.style.setProperty("--acp-hue", String(agentHue(n)));
				chip.append(avatarOf(n), chipName(`@${n}`));
				chip.append(
					this.chipX(`Quitar a @${n}`, () =>
						this.setChips({ team: false, agents: c.agents.filter((x) => x !== n) }),
					),
				);
				nodes.push(chip);
			}
		// Named at the start of the text: the same chip, without × — it goes
		// away by editing the text, which is where it comes from.
		for (const n of typed) {
			const chip = el("span", "acp-chip acp-chip-typed");
			chip.setAttribute("role", "listitem");
			chip.title = "Mencionado al principio del mensaje";
			chip.style.setProperty("--acp-hue", String(agentHue(n)));
			chip.append(avatarOf(n), chipName(`@${n}`));
			nodes.push(chip);
		}
		// A leading mention that is not an agent of the project: the send
		// refuses the whole text, and the row says so before it is sent.
		const chips = nodes.length;
		if (r.unknown.length) {
			const who = r.unknown.map((n) => `@${n}`).join(", ");
			nodes.push(
				el(
					"span",
					"acp-to-error",
					`${who} no ${r.unknown.length === 1 ? "es un agente" : "son agentes"} del proyecto`,
				),
			);
		}
		// A list only when there are chips: the empty line is not an item.
		if (chips && !r.unknown.length) {
			this.chipBox.setAttribute("role", "list");
			this.chipBox.setAttribute("aria-label", "Destinatarios");
		} else {
			this.chipBox.removeAttribute("role");
			this.chipBox.removeAttribute("aria-label");
			if (!r.unknown.length) nodes.push(el("span", "acp-to-empty", "Elegí a quién con + o @"));
		}
		this.chipBox.replaceChildren(...nodes);
		this.paintChipsFade();
		// Under the field: who it reaches. Not whether it will wait: that is the
		// backend's to say, once the message exists (its row). Only once the
		// person changed the recipients: with the topic's own, the chip already
		// says it, and the line would take a row of reading for nothing.
		const cid = this.topicId();
		const changed = cid !== null && this.chips.has(cid);
		const reach = changed && c.team && names.length > 0;
		const said = reach
			? `Llega a ${names.map((n) => `@${n}`).join(", ")}, a cada uno por separado.`
			: "";
		if (this.toLines.textContent !== said)
			this.toLines.replaceChildren(...(said ? [el("div", "acp-to-note acp-to-reach", said)] : []));
		const sum = reach ? "A cada uno por separado" : "";
		if (this.toSum.textContent !== sum) this.toSum.textContent = sum;
		this.toNotes.hidden = !reach;
		// Notes that come back (another recipient, another topic) start folded.
		if (!reach) this.foldNotes();
	}

	/** Folds (or unfolds) the notes' one line on a touch screen. */
	private foldNotes(open = false): void {
		this.toNotes.classList.toggle("is-open", open);
		this.toSum.setAttribute("aria-expanded", String(open));
	}

	/** The fade on the chips' right edge while more of them is past it. */
	private paintChipsFade(): void {
		const b = this.chipBox;
		b.classList.toggle("is-overflowing", b.scrollLeft + b.clientWidth < b.scrollWidth - 1);
	}

	private chipX(label: string, onClick: () => void): HTMLElement {
		const x = el("button", "acp-chip-x", "×");
		x.type = "button";
		x.setAttribute("aria-label", label);
		x.title = label;
		// Removing a chip while typing keeps the keyboard up (no blur).
		x.addEventListener("pointerdown", (e) => {
			if (document.activeElement === this.input) e.preventDefault();
		});
		x.addEventListener("click", onClick);
		return x;
	}

	/** The `@` menu follows the caret: open while an `@query` is being typed. */
	private syncMention(): void {
		if (
			this.source?.kind !== "conversation" ||
			this.composerMode !== "on" ||
			this.fixedRecipient !== null
		) {
			this.closeMention();
			return;
		}
		const q = mentionQuery(this.input.value, this.input.selectionStart ?? 0);
		if (!q) {
			this.closeMention();
			return;
		}
		const sameQuery = this.mention?.query === q.query;
		this.mention = { start: q.start, query: q.query, active: sameQuery ? this.mention!.active : 0 };
		this.renderMention();
	}

	private mentionOptions(): Array<{ key: string; label: string; sub: string }> {
		const q = this.mention?.query.toLowerCase() ?? "";
		const names = this.teamNames();
		const here = this.topicId();
		const out: Array<{ key: string; label: string; sub: string }> = [];
		if (
			names.length > 1 &&
			("todo el equipo".includes(q) || "equipo".startsWith(q) || "todos".startsWith(q))
		)
			out.push({ key: "*", label: "Todo el equipo", sub: `${names.length} agentes` });
		for (const n of names)
			if (n.toLowerCase().includes(q)) {
				const a = this.agents.get(n)!;
				const st = teamState(a, { here, titleOf: this.titleOf, interrupted: false });
				out.push({ key: n, label: `@${n}`, sub: st.label });
			}
		return out;
	}

	private renderMention(): void {
		const opts = this.mentionOptions();
		if (!this.mention || opts.length === 0) {
			const none = this.mention !== null;
			this.closeMention();
			if (none) this.sayMentions(0, false);
			return;
		}
		const active = Math.min(this.mention.active, opts.length - 1);
		this.mention.active = active;
		const rows = opts.map((o, i) => {
			const r = el("div", "acp-mention-row");
			r.id = `${this.mentionList.id}-${i}`;
			r.setAttribute("role", "option");
			r.setAttribute("aria-selected", String(i === active));
			r.dataset.pick = o.key;
			const face = o.key === "*" ? el("span", "acp-avatar acp-avatar-team", "∗") : avatarOf(o.key);
			if (o.key !== "*") r.style.setProperty("--acp-hue", String(agentHue(o.key)));
			const text = el("span", "acp-mention-text");
			text.append(el("span", "acp-mention-name", o.label), el("span", "acp-mention-sub", o.sub));
			r.append(face, text);
			r.addEventListener("pointerdown", (e) => e.preventDefault());
			r.addEventListener("click", () => this.pickMention(o.key));
			return r;
		});
		this.mentionList.replaceChildren(...rows);
		this.mentionList.hidden = false;
		this.picker.close(false);
		this.input.setAttribute("aria-controls", this.mentionList.id);
		this.input.setAttribute("aria-activedescendant", rows[active]!.id);
		this.sayMentions(
			opts.length,
			opts.some((o) => o.key === "*"),
		);
	}

	/** The count of suggestions, for the live region; `n` 0 = the `@` matches nobody. */
	private sayMentions(n: number, team: boolean): void {
		if (n === this.mentionSaid) return;
		this.mentionSaid = n;
		clearTimeout(this.mentionTimer);
		const text =
			n === 0
				? "Ningún agente coincide."
				: team
					? `${n} ${n === 1 ? "opción" : "opciones"}. ${n === 1 ? "Enter para elegir." : "Flechas para elegir, Enter para insertar."}`
					: n === 1
						? "1 agente coincide. Enter para elegir."
						: `${n} agentes coinciden. Flechas para elegir, Enter para insertar.`;
		this.mentionTimer = setTimeout(() => {
			this.mentionStatus.textContent = text;
		}, 400);
	}

	private closeMention(): void {
		// Said even with the list already gone («Ningún agente coincide» has none).
		clearTimeout(this.mentionTimer);
		this.mentionSaid = -1;
		this.mentionStatus.textContent = "";
		if (!this.mention && this.mentionList.hidden) return;
		this.mention = null;
		this.mentionList.hidden = true;
		this.mentionList.replaceChildren();
		this.input.removeAttribute("aria-activedescendant");
		// A trailing mention left unfinished (Escape, blur) is judged now.
		this.syncChips();
	}

	private syncChips(): void {
		if (this.source?.kind === "conversation" && this.toKey() !== this.shownTo) this.renderChips();
	}

	/** The `@query` typed leaves the text and becomes a chip. */
	private pickMention(key: string): void {
		const m = this.mention;
		if (!m) return;
		const i = this.input;
		const end = m.start + 1 + m.query.length;
		const rest = i.value.slice(end).replace(/^ /, "");
		i.value = i.value.slice(0, m.start) + rest;
		this.fitInput();
		i.setSelectionRange(m.start, m.start);
		this.closeMention();
		this.addChip(key);
		this.renderHint();
		this.syncSendBtn();
	}

	/** The `@` menu's keys while it is open; true when the key was its. */
	private mentionKey(e: KeyboardEvent): boolean {
		if (!this.mention || this.mentionList.hidden) return false;
		const n = this.mentionList.childElementCount;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			this.mention.active = (this.mention.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
			this.renderMention();
			return true;
		}
		if (e.key === "Enter" || e.key === "Tab") {
			e.preventDefault();
			const row = this.mentionList.children[this.mention.active] as HTMLElement | undefined;
			if (row?.dataset.pick) this.pickMention(row.dataset.pick);
			return true;
		}
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			this.closeMention();
			return true;
		}
		return false;
	}

	// ── Sending ─────────────────────────────────────────────────────────

	/**
	 * A draft's send: its topic first, then the text is sent there as any
	 * topic's (its reservation and client id, its retry). Until the topic
	 * exists the text stays in the field, read-only: a failure leaves it as
	 * it was, with why under it; a retry is the page's same creation
	 * (`createTopic` keeps its client request id), never a second topic.
	 */
	private async sendDraft(src: Extract<ThreadSource, { kind: "draft" }>): Promise<void> {
		const text = this.input.value;
		if (this.creating || !this.createTopic || this.composerMode !== "on" || !this.canSend()) return;
		this.creating = true;
		this.notice = "";
		this.input.readOnly = true;
		this.sending++;
		this.renderHint();
		this.sendStatus.textContent = "Enviando…";
		let created: AcpConversation | null = null;
		try {
			created = await this.createTopic(text);
		} catch (err) {
			this.notice = (err as Error).message;
			this.sendStatus.textContent = "";
		} finally {
			this.creating = false;
			this.input.readOnly = false;
			this.sending--;
			this.renderHint();
			this.changed();
		}
		if (!created) return;
		const topic: ThreadSource = {
			kind: "conversation",
			conversationId: created.id,
			projectId: src.projectId,
		};
		// Left the draft meanwhile: the text waits in its topic, not sent.
		if (!sameChat(this.source, src)) {
			this.saveDraft(topic, text);
			this.drafts.delete(sourceKey(src));
			return;
		}
		// The page moves onto the topic (its address, its header); opening it
		// here too covers a page that did not. The draft is spent either way.
		this.onTopicCreated(created);
		this.open(topic);
		this.drafts.delete(sourceKey(src));
		this.input.value = text;
		this.fitInput();
		await this.send();
	}

	private async send(): Promise<void> {
		if (this.source?.kind === "draft") {
			await this.sendDraft(this.source);
			return;
		}
		const src = this.source;
		const text = this.input.value;
		// Checked before the reservation below: a locked box keeps its draft.
		// Only a topic is written to (an Archive chat has no message box).
		if (this.composerMode !== "on" || src?.kind !== "conversation" || !this.canSend()) return;
		this.notice = "";
		// A topic without recipients sends nothing — and keeps the text where it is.
		if (this.agents.size > 0) {
			const r = this.recipients(text);
			if (r.error) {
				this.notice = r.error;
				this.renderComposer();
				if (!this.picker.btn.hidden) flash(this.toRow, false);
				return;
			}
		}
		// Reserve this send BEFORE any await: the text leaves the field and gets
		// its client id now, so a second click (or Enter) on the same draft
		// finds an empty field and sends nothing. A new message typed meanwhile is
		// a new send, as always. Same text again after a failure ⇒ same id:
		// recipients that already got it are not sent twice.
		const key = sourceKey(src);
		// The attachments leave with the text (#894): their references go at
		// the end of the body, their ids as `attachments`.
		const files = this.tray.take();
		const ids = files.map((a) => (a.record as AcpSharedFile).id);
		const body = withRefs(
			text,
			files.map((a) => refFor(a.record as AcpSharedFile)),
		);
		const prev = this.unsent.get(key);
		const retry = prev?.text === text && prev.ids.join() === ids.join() ? prev : null;
		const clientId = retry?.clientId ?? crypto.randomUUID();
		const bodies = retry?.bodies ?? new Map<string, string>();
		this.input.value = "";
		this.fitInput();
		this.syncSendBtn();
		this.renderChips();
		this.picker.close(false);
		this.drafts.delete(sourceKey(src));
		// A send that did not go out gives its text back to ITS chat: into the
		// field if that chat is on screen and the field is empty; otherwise it
		// waits (with its error) for the person to come back, and over another
		// draft it is offered, never written over it.
		const giveBack = (error: string, gone: ReadonlySet<number> = new Set()) => {
			this.unsent.set(key, { text, ids, clientId, bodies, error, restored: false });
			this.tray.giveBack(key, files, gone);
			if (sameChat(this.source, src)) this.offerUnsent();
		};
		/** Attachments a refusal names as gone (`404 attachment-not-found {ids}`). */
		const gone = new Set<number>();
		// Sent before the page arrived (slow link, a phone): who is in the project
		// is not known yet — load it instead of refusing the message.
		if (this.agents.size === 0) await this.reload();
		if (!sameChat(this.source, src)) {
			giveBack("No se envió: cambiaste de conversación antes de que cargara.");
			return;
		}
		if (this.composerMode !== "on") {
			giveBack("No se envió: este chat no admite mensajes ahora.");
			this.changed();
			return;
		}
		const to = this.recipients(text);
		if (to.error) {
			giveBack(to.error);
			this.changed();
			return;
		}
		// A page around a message: the send lands at the topic's end, shown.
		this.leaveWindow();
		this.toBottom = true;
		this.sending++;
		this.renderHint();
		this.sendStatus.textContent = this.sending > 1 ? `Enviando (${this.sending})…` : "Enviando…";
		const failed: string[] = [];
		try {
			const tooBig = new TextEncoder().encode(body).length > this.maxBytes;
			// A topic: one post, one row per recipient under one client id (the
			// topic keeps who it went to). An attachment is per recipient (each
			// agent reads it from its own session): those go one by one.
			const asPost = !tooBig;
			if (asPost) {
				try {
					const mark = this.liveTick;
					const r = await acpPost(
						src.conversationId,
						to.team ? "team" : to.to,
						body,
						clientId,
						ids,
					);
					// What the topic keeps now (the server stored the same): the
					// chips go back to being the topic's own.
					if (this.topicId() === src.conversationId && this.conversation) {
						this.conversation = {
							...this.conversation,
							recipients: to.team ? { team: true } : { agents: to.to },
						};
						this.chips.delete(src.conversationId);
					}
					if (sameChat(this.source, src))
						for (const row of r.messages) if (this.relevant(row)) this.layAnswer(mark, { row });
				} catch (err) {
					noteGone(err, gone);
					const why = SEND_REFUSED.get((err as { code?: string }).code ?? "");
					failed.push(...to.to.map((n) => (why ? `@${n} (${why})` : `@${n}`)));
				}
			}
			for (const name of asPost ? [] : to.to) {
				try {
					let one = bodies.get(name) ?? body;
					if (tooBig && !bodies.has(name)) {
						const agent = this.agents.get(name);
						if (!agent) throw new Error(`@${name} desconocido`);
						const file = new File([body], `mensaje-${Date.now()}.md`, { type: "text/markdown" });
						const { paths } = await uploadSessionFiles(agent.sessionId, [file]);
						one = `Te envío un mensaje largo como adjunto (${file.size} bytes): ${paths[0]}\nLeelo completo y tratalo como el contenido de este mensaje.`;
						bodies.set(name, one);
					}
					const mark = this.liveTick;
					const row = await acpSend(name, one, {
						conversationId: src.conversationId,
						clientId,
						attachments: ids,
					});
					if (sameChat(this.source, src) && this.relevant(row)) this.layAnswer(mark, { row });
				} catch (err) {
					noteGone(err, gone);
					const why = SEND_REFUSED.get((err as { code?: string }).code ?? "");
					failed.push(why ? `@${name} (${why})` : `@${name}`);
				}
			}
			// The person may have moved to another chat meanwhile: nothing of this
			// send is shown there; it is kept for THIS chat (giveBack).
			if (failed.length) {
				// The error (role=alert, next to the field) says it.
				this.sendStatus.textContent = "";
				// Fixed words, never the server's code; sending the same text again
				// keeps its client id, so whoever already got it does not get it twice.
				giveBack(
					this.fixedRecipient
						? `No se envió a ${who_(this.fixedRecipient.name)}.`
						: `No se envió a ${failed.join(", ")}.`,
					gone,
				);
			} else {
				// Sent: its failure record (if this was its retry, or it was taken
				// back into the field) is done; an unsent text not yet taken back stays offered.
				const u = this.unsent.get(key);
				if (u && (u.clientId === clientId || u.restored)) this.unsent.delete(key);
				this.tray.release(files);
				this.sendStatus.textContent = this.fixedRecipient
					? `Enviado a ${who_(this.fixedRecipient.name)}`
					: `Enviado a ${to.to.map((n) => `@${n}`).join(", ")}`;
			}
		} finally {
			this.sending--;
			this.renderHint();
			this.refreshAgentsSoon(0);
			this.changed();
		}
	}
}

/**
 * The refusals a person can act on, in fixed words (never the server's own
 * text): retrying the same send would fail the same way, so they say why.
 * Any other failure is just "No se envió a @x." — a retry may well work.
 */
const SEND_REFUSED = new Map([
	["not-in-project", "ya no está en este proyecto"],
	["unknown-recipient", "ese agente ya no existe"],
	["project-not-found", "el proyecto ya no existe"],
	["conversation-archived", "la conversación está archivada"],
	["conversation-not-found", "la conversación ya no existe"],
	["attachment-not-found", "un adjunto ya no está disponible"],
	["attachment-other-scope", "un adjunto es de otro proyecto"],
]);

/** The attachments a refusal names (`404 attachment-not-found {ids}`), into `gone`. */
function noteGone(err: unknown, gone: Set<number>): void {
	const e = err as { code?: string; body?: { ids?: unknown } };
	if (e.code !== "attachment-not-found" || !Array.isArray(e.body?.ids)) return;
	for (const id of e.body.ids) if (typeof id === "number") gone.add(id);
}

/**
 * A brief highlight on what was gone to: a 2-px ring and a tint, held
 * 1200 ms then faded in 600 ms (acp-chat.css); with reduced motion, no
 * transition: held 1500 ms and removed at once. Never moves the layout.
 */
function flash(target: HTMLElement, question: boolean): void {
	const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
	target.classList.remove("acp-msg-flash", "acp-msg-flash-out", "acp-msg-flash-warn");
	target.classList.add("acp-msg-flash");
	if (question) target.classList.add("acp-msg-flash-warn");
	const clear = () =>
		target.classList.remove("acp-msg-flash", "acp-msg-flash-out", "acp-msg-flash-warn");
	if (still) {
		setTimeout(clear, 1500);
		return;
	}
	setTimeout(() => {
		target.classList.add("acp-msg-flash-out");
		setTimeout(clear, 600);
	}, 1200);
}

/** «↑ Tu último mensaje» (chat.css `.chat-own`): the short words where the thread is 288 px or less. */
function ownButton(): HTMLButtonElement {
	const b = el("button", "chat-float chat-own");
	b.type = "button";
	b.hidden = true;
	b.append(
		arrowIcon(true),
		el("span", "chat-own-long", "Tu último mensaje"),
		el("span", "chat-own-short", "Tu mensaje"),
	);
	return b;
}

/** States in which a message is over: reaching one is news for the pill. */
const FINAL = new Set(["done", "failed", "uncertain"]);

let pickerSeq = 0;

/** The send arrow (decorative: the button carries aria-label "Enviar"). */
function sendIcon(): SVGElement {
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("focusable", "false");
	const path = document.createElementNS(ns, "path");
	path.setAttribute("d", "M5 12h12M12 6l6 6-6 6");
	svg.append(path);
	return svg;
}

function time(iso: string): string {
	const d = new Date(iso);
	return Number.isNaN(d.getTime())
		? ""
		: d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** A message's time, «· editado» for good once its text was changed. */
/** A saved message's marker by its time (#147): a datum, not a signal — muted, no colour. */
function savedMark(saved: boolean): HTMLElement[] {
	if (!saved) return [];
	const s = el("span", "acp-saved-mark");
	s.setAttribute("role", "img");
	s.setAttribute("aria-label", "Guardado");
	s.title = "Guardado";
	s.append(bookmarkIcon());
	return [s];
}

/** A bookmark (SVG, currentColor). */
export function bookmarkIcon(): SVGSVGElement {
	const NS = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("aria-hidden", "true");
	const p = document.createElementNS(NS, "path");
	p.setAttribute("d", "M4.5 2.5h7v11L8 10.8l-3.5 2.7z");
	svg.append(p);
	return svg;
}

function timeEl(ms: readonly AcpMessage[]): HTMLElement {
	const t = el("span", "acp-msg-time", time(ms[0]!.created_at));
	const at = ms.find((m) => m.edited_at)?.edited_at;
	if (at) {
		const e = el("span", "acp-msg-edited", "editado");
		e.title = `Editado a las ${time(at)}, antes de que empezara`;
		t.append(" · ", e);
	}
	return t;
}

/**
 * A message's own accessible name, «@autor, hh:mm» (#907 C2): an `article`
 * named by its author and time, not by the whole of its text.
 */
function nameArticle(art: HTMLElement, who: string, at: string | null | undefined): void {
	art.setAttribute("aria-label", at ? `${who}, ${time(at)}` : who);
}

/** The text a folded body leaves in view: its first block and what is marked for the person. */
function shownText(body: HTMLElement): string {
	const md = body.querySelector(":scope > .chat-md");
	return [...(md?.children ?? [])]
		.filter((b) => !b.classList.contains("acp-fold-rest") && !b.classList.contains("acp-fold-btn"))
		.map((b) => b.textContent ?? "")
		.join("\n");
}

/** Where «↓ N para vos» lands what it goes to: px under the thread's top edge (#442). */
const FOR_YOU_LAND = 24;

/**
 * The name (and what follows it) with «Para vos» (#419) in one box that
 * wraps inside itself: on a narrow header the label goes under the name and
 * the time and the ⋯ keep their place (acp-chat.css).
 */
function forYouWho(plain: boolean, ...parts: HTMLElement[]): HTMLElement {
	const who = el("span", "acp-for-you-who");
	who.append(...parts, forYouTag(plain));
	return who;
}

/** How an agent is named in a thread: «@name», and the Manager by the name the person gave it (ux-manager §7). */
function who_(name: string): string {
	return isManagerAgent(name) ? managerLabel() : `@${name}`;
}

function agentId(name: string): HTMLElement {
	const id = el("span", "acp-msg-who acp-agent-id");
	// The hook of an agent's menu in a topic (acpConversation.ts).
	id.dataset.agent = name;
	// The initial is decorative: the @name beside it is what a reader says (#907 C2).
	const face = el("span", "acp-avatar", agentInitial(name));
	face.setAttribute("aria-hidden", "true");
	const label = el("span", "acp-agent-label", who_(name));
	id.append(face, label);
	id.style.setProperty("--acp-hue", String(agentHue(name)));
	return id;
}

// A name or colour the person saves for the Manager (8B.1-a) reaches the
// messages already drawn: their head says its name in its colour in place,
// without redrawing a thread (its scroll, its folds and a draft stay).
if (typeof window !== "undefined")
	window.addEventListener("st:acp-agents", () => {
		for (const id of document.querySelectorAll<HTMLElement>(".acp-agent-id[data-agent]")) {
			const name = id.dataset.agent!;
			if (!isManagerAgent(name)) continue;
			const label = id.querySelector(".acp-agent-label");
			if (label && label.textContent !== who_(name)) label.textContent = who_(name);
			const face = id.querySelector(".acp-avatar");
			if (face) face.textContent = agentInitial(name);
			id.style.setProperty("--acp-hue", String(agentHue(name)));
		}
	});

/** A chip's name: cut at 14ch with «…», whole in its title (#907 A7). */
function chipName(text: string): HTMLElement {
	const n = el("span", "acp-chip-name", text);
	n.title = text;
	return n;
}

/** An agent's round initial in its colour (decorative: its @name is next to it). */
function avatarOf(name: string): HTMLElement {
	const a = el("span", "acp-avatar", agentInitial(name));
	a.style.setProperty("--acp-hue", String(agentHue(name)));
	a.setAttribute("aria-hidden", "true");
	return a;
}

/** Marks a bubble as said by that agent (its colour accent, see .acp-voice). */
function agentVoice(bubble: HTMLElement, name: string): void {
	bubble.classList.add("acp-voice");
	bubble.style.setProperty("--acp-hue", String(agentHue(name)));
}

/**
 * Where each chat was being read (by sourceKey), kept while the page lives:
 * the first row in view and its offset from the thread's top.
 */
const readingPlaces = new Map<string, ReadingPlace>();

interface ReadingPlace {
	anchor: string;
	offset: number;
}

/** "3 mensajes nuevos": the count of the end button and its announcement. */
function newText(n: number): string {
	return `${n} ${n === 1 ? "mensaje nuevo" : "mensajes nuevos"}`;
}

function sourceKey(src: ThreadSource): string {
	return src.kind === "conversation"
		? `c:${src.conversationId}`
		: src.kind === "draft"
			? `d:${src.projectId}`
			: src.agent
				? `a:${src.projectId}:${src.agent}`
				: `p:${src.projectId}`;
}

function feedOf(src: Exclude<ThreadSource, { kind: "draft" }>, before?: number) {
	// (A page around a message: acpConversationFeedAt, read by the thread itself.)
	return src.kind === "conversation"
		? acpConversationFeed(src.conversationId, before)
		: src.agent
			? acpFeed(src.agent, before)
			: acpProjectFeed(src.projectId, before);
}

/** «Nuevos desde tu última visita»: a line across the thread, not a row (no anchor). */
function dividerEl(): HTMLElement {
	const d = el("div", "acp-divider");
	d.setAttribute("role", "separator");
	d.append(el("span", "acp-divider-text", "Nuevos desde tu última visita"));
	return d;
}

/** The person's text as typed; a line that is only a `shared:` reference is the file. */
function personText(body: string): HTMLElement {
	const parts = personParts(body);
	if (!parts) return typedBody(body);
	// Its text stretches read as the rest of the person's messages (H24).
	return personBody(parts, (t) => {
		const b = typedBody(t);
		b.classList.replace("acp-msg-body", "acp-msg-text");
		return b;
	});
}

/**
 * Only what agents say to each other folds (#406, #418): by who wrote the
 * message and to whom, never by its text. An answer to the person's message
 * (its request is the person's) or anything addressed to the person is read
 * whole; so is what Shared Terminal asked or brought.
 */
/** A run of messages between agents shows as one row from this many (#442). */
const RUN_MIN = 3;
/** The names a run's row lists before «+N». */
const RUN_NAMES = 4;

/** A row that can hold the reading place: an anchored one on screen (not inside a closed run). */
function isPlace(row: HTMLElement): boolean {
	return row.dataset.anchor !== undefined && !row.hidden;
}

function betweenAgents(m: AcpMessage): boolean {
	const agent = (id: string) => id !== "owner" && id !== "system";
	return agent(m.from_id) && agent(m.to_id);
}

/** An agent's text (its answer, a consult, a system note): Markdown. */
/**
 * A failed message's note: a Manager's request that never reached its
 * project says why in words (criterio 8C adenda §3); any other, as written.
 */
function noteWords(m: AcpMessage): string {
	const project = m.project_id ? (projectName(m.project_id) ?? "el proyecto") : "el proyecto";
	if (m.note === "manager-revoked") return `No se entregó: quitaste ${project} del Manager.`;
	if (m.note === "manager-send-off") return `No se entregó: pusiste ${project} en "Solo lee".`;
	if (m.note === "manager-execution-off")
		return `No se entregó: sacaste la ejecución de ${project}.`;
	return m.note ?? "";
}

/** A request of the Manager as the thread's message, for its place in the timeline and its state row. */
function encargoMessage(e: AcpEncargo): AcpMessage {
	return {
		id: e.id,
		from_id: managerRef()?.name ?? "manager",
		to_id: e.to,
		kind: "request",
		reply_to: null,
		body: e.body ?? "",
		state: e.state,
		attempts: 0,
		created_at: e.createdAt,
		started_at: null,
		finished_at: e.finishedAt,
		result_text: e.resultText,
		stop_reason: null,
		note: e.note ?? null,
		project_id: e.projectId,
		conversation_id: e.conversationId,
		cancelled_at: e.cancelledAt,
		notice: e.notice ? 1 : 0,
	};
}

function agentText(text: string): HTMLElement {
	const box = el("div", "acp-msg-body acp-md");
	box.append(markdownBlock(text));
	return box;
}

/**
 * A link to the app's own address (`[src/app.ts](#/…/files/src/app.ts)`,
 * Files' «Mencionar en el chat») is «📄 src/app.ts» opening it; the rest
 * stays text (appLinks.ts: only `#/` targets).
 */
function textWithAppLinks(text: string): Node[] {
	const parts = appLinkParts(text);
	if (!parts) return [document.createTextNode(text)];
	return parts.map((p) => {
		if (p.kind === "text") return document.createTextNode(p.text);
		const a = el("a", "acp-app-link", `📄 ${p.label}`);
		a.href = p.href;
		return a;
	});
}

/** Same chat, whatever object `open()` was given (a return to it creates a new one). */
function sameChat(a: ThreadSource | null, b: ThreadSource): boolean {
	return a !== null && sourceKey(a) === sourceKey(b);
}

/** What the person typed, in the UI font; only what they marked as code is mono (typedParts). */
function typedBody(text: string): HTMLElement {
	const box = el("div", "acp-msg-body acp-typed");
	for (const p of typedParts(text))
		box.append(
			...(p.kind === "text"
				? textWithAppLinks(p.text)
				: [el("code", p.kind === "code" ? "acp-code-inline" : "acp-code-block", p.text)]),
		);
	return box;
}

/**
 * A link out (a new tab, no opener). `href` is built here — the backend's
 * URL, or `https://github.com/<repo>/…` from the project's repo — or, for a
 * folded message's reference (refChip, #418), a URL the REF pattern of
 * chatFold matched: only `https://github.com/<owner>/<repo>/(pull|issues)/<n>`.
 * Never another string read from GitHub's or an agent's text.
 */
function extLink(href: string, text: string, label: string): HTMLAnchorElement {
	const a = el("a", "acp-link", text);
	a.href = href;
	a.target = "_blank";
	a.rel = "noopener noreferrer";
	a.setAttribute("aria-label", label);
	return a;
}

/** `wait_json.kind` of a row, if any: how the backend marks a draft and a wake-up (8C.1). */
function waitKind(m: AcpMessage): string | null {
	if (!m.wait_json) return null;
	try {
		return (JSON.parse(m.wait_json) as { kind?: string }).kind ?? null;
	} catch {
		return null;
	}
}

/** What a topic's owner page adds to its messages from data of its own (the Manager's, 8D). */
export interface ThreadDecor {
	/** A `system` message drawn by the decor; null: the thread's own note. */
	system(m: AcpMessage): HTMLElement | null;
	/** A `system` message not shown (a request whose answer carries it). */
	hidesSystem(m: AcpMessage): boolean;
	/** The kind word beside the answerer's name. */
	resultTag(m: AcpMessage): string | null;
	/** Under an answer: «Programado», «Listo · Posponer», «Te escribo…». */
	resultFoot(m: AcpMessage): HTMLElement | null;
	/** What those depend on besides the message: part of its item's signature. */
	sig(m: AcpMessage): unknown;
}
