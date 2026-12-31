/**
 * router.ts — the URL as the app's address (UI unification, PR 5; design
 * §5.4). Leaf module: no app imports but another leaf (personalSpace.ts),
 * so main.ts, sessionCore.ts, viewSwitch.ts and the views can all use it
 * without a cycle.
 *
 *   #/sessions/<id>                       the session (short form, #419)
 *   #/sessions/<id>/<view>                view ∈ terminal | files | git
 *   #/sessions/<id>/<view>/<detail>       what the view shows:
 *                                         files → a path, git → <area>:<path>,
 *                                         terminal → a tab id
 *
 * Two kinds of writes, both through history and NEITHER fires
 * `hashchange` (so the app can't loop on its own writes):
 *   - replace: selecting a session, a forced landing, a tab switch — the
 *     address keeps up without turning Back into a carousel;
 *   - push: a view the person chose, a file / diff they
 *     opened — Back and the mobile back gesture undo exactly that.
 *
 * Reads arrive from `popstate` (Back / Forward) and `hashchange` (a URL
 * pasted into the bar); both parse the hash and the app applies the
 * difference. A route equal to the one last written or applied is
 * ignored, which is how the `hashchange` that follows a Back on a
 * pushed hash does not apply the same route twice.
 *
 * `#session=<id>` (the service worker's one-shot notification jump) is a
 * different shape and is not this module's: it parses to null here.
 *
 * The project pages (`#/projects/<pid>`: the rail, `…/c/<cid>`: a topic,
 * `…/archive`: the Archive) are a SECOND route shape, parsed
 * apart so the session route above keeps its exact meaning. A project page
 * is shown OVER the
 * session underneath, which stays open, attached and un-resized — so while
 * one is in the address, `current` keeps naming that session and the
 * session listeners are not told anything (projectsView.ts owns the page).
 */

import { isPersonalSpace, managerRef } from "./personalSpace.js";

export type RouteView = "terminal" | "files" | "git";
const ROUTE_VIEWS: readonly RouteView[] = ["terminal", "files", "git"];

export interface Route {
	sessionId: string;
	view: RouteView | null;
	/** View-specific; null when the view shows nothing in particular. */
	detail: string | null;
}

function isView(s: string): s is RouteView {
	return (ROUTE_VIEWS as readonly string[]).includes(s);
}

function decode(s: string): string | null {
	try {
		return decodeURIComponent(s);
	} catch {
		// Malformed percent-encoding (`%` alone, `%zz`): no route rather
		// than a throw during app init.
		return null;
	}
}

/** Parse a hash. Null for an absent, foreign or malformed one. */
export function parseRoute(hash: string): Route | null {
	const m = /^#\/sessions\/([^/?#]+)(?:\/([^/?#]+)(?:\/(.+))?)?$/.exec(hash);
	if (!m) return null;
	const sessionId = decode(m[1]!);
	if (sessionId === null || sessionId === "") return null;
	if (m[2] === undefined) return { sessionId, view: null, detail: null };
	if (!isView(m[2])) return null;
	if (m[3] === undefined) return { sessionId, view: m[2], detail: null };
	// The detail keeps its own slashes (a file path reads naturally); each
	// segment is decoded on its own so an encoded "/" inside a segment
	// survives as a literal.
	const parts = m[3].split("/").map(decode);
	if (parts.some((p) => p === null)) return null;
	const detail = (parts as string[]).join("/");
	return { sessionId, view: m[2], detail: detail === "" ? null : detail };
}

/** The hash for a route (always with a leading `#`). */
export function routeHash(route: Route): string {
	let h = `#/sessions/${encodeURIComponent(route.sessionId)}`;
	if (route.view === null) return h;
	h += `/${route.view}`;
	if (route.detail === null || route.detail === "") return h;
	h += `/${encodeDetail(route.detail)}`;
	return h;
}

function encodeDetail(detail: string): string {
	return (
		detail
			.split("/")
			// ":" stays readable (git's "<area>:<path>" detail); it is not a
			// delimiter in a fragment and the parser decodes segments anyway.
			.map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ":"))
			.join("/")
	);
}

export function sameRoute(a: Route | null, b: Route | null): boolean {
	if (a === null || b === null) return a === b;
	return (
		a.sessionId === b.sessionId && a.view === b.view && (a.detail ?? null) === (b.detail ?? null)
	);
}

/** What the address bar says right now. */
export function readRoute(): Route | null {
	return parseRoute(window.location.hash);
}

// ── Project routes (P3a) ────────────────────────────────────────────────────

/**
 * A project's pages (3B):
 *   #/projects/<pid>               the project: its rail (on a phone, the
 *                                  whole screen; wider, the rail and no topic)
 *   #/projects/<pid>/c/<cid>       a topic (conversation) of the project
 *   #/projects/<pid>/c/<cid>/m/<id> a link to one of its messages (#147): the
 *                                  topic opens centred on it, then the address
 *                                  goes back to the topic's (replaceState)
 *   #/projects/<pid>/saved         the project's saved messages (#147)
 *   #/projects/<pid>/archive[/<k>] the Archive (3B F5): its list, or one of its
 *                                  read-only chats — <k> = `project` (the
 *                                  previous Project Chat) or `@<agent>` (an
 *                                  agent's previous direct messages)
 *   #/projects/<pid>/tasks[/<id>]  the task board (4B), a task's detail over it
 *   #/projects/<pid>/settings[/automatizacion|/esperas]
 *                                  «Ajustes del proyecto» (R-B, #1746): General,
 *                                  or its Automatización / Esperas tab
 *   #/projects/<pid>/shared        the Biblioteca: the project's shared files (#894)
 *   #/projects/<pid>/knowledge[/<id>][?q&scope&author&category&state]
 *                                  «Conocimiento» (Etapa 6, #527): the list (its
 *                                  filters in the query, as the Biblioteca's), or
 *                                  one entry's detail (<id> = the number of k<N>)
 *   #/projects/<pid>[/c/<cid>]/tools/<agent>/<ws>/<tool>[/<detail>]
 *                                  Herramientas (3B F4): an agent's Files, Git
 *                                  or Terminal, over the topic it was opened
 *                                  from (if any). <ws>: `~` = the principal
 *                                  workspace, else a work id (a work id never
 *                                  is `~`). <detail> as a session route's.
 */
export type ProjectPage =
	| "home"
	| "conversation"
	| "tools"
	| "archive"
	| "tasks"
	| "settings"
	| "shared"
	| "saved"
	| "knowledge"
	/** The Manager's only: its five pages (`#/manager/<page>`, 8B.1-b §2). */
	| ManagerPage
	/** The Manager's only (`#/manager/new`, 8B.1-b §3): a conversation not created yet. */
	| "new";

/** The Manager's pages, in the order of its rail's grid (ux-8b1b-detalle §1.1). */
export const MANAGER_PAGES = ["profile", "memory", "notices", "access", "technical"] as const;
export type ManagerPage = (typeof MANAGER_PAGES)[number];
export const isManagerPage = (page: string | null | undefined): page is ManagerPage =>
	(MANAGER_PAGES as readonly unknown[]).includes(page);

export type ToolName = "terminal" | "files" | "git";
const TOOLS: readonly ToolName[] = ["terminal", "files", "git"];
/** The principal workspace in a tools address. */
export const PRINCIPAL = "~";

export interface ToolsTarget {
	agent: string;
	/** null: the principal workspace. */
	work: string | null;
	tool: ToolName;
	/** As a session route's detail (a path, `<area>:<path>`, a tab id). */
	detail: string | null;
}

export interface ProjectRoute {
	projectId: string;
	/** Absent: "home". */
	page?: ProjectPage;
	/** The topic, for `page: "conversation"` (and the one tools were opened from). */
	conversationId?: string;
	/** For `page: "tools"`. */
	tools?: ToolsTarget;
	/** For `page: "conversation"`: a link to this message (#147) — opened once. */
	messageId?: number;
	/** For `page: "tasks"`: the task whose detail is open over the board. */
	taskId?: number;
	/** For `page: "knowledge"`: the entry whose detail is open (the N of k<N>). */
	knowledgeId?: number;
	/** For `page: "knowledge"`: the list's filters (in the address's query; each absent = not filtered). */
	knowledge?: KnowledgeRoute;
	/** For `page: "archive"`: which of its chats (`project` or `@<agent>`); absent = the list. */
	archive?: string;
	/** For `page: "shared"`: the «Eliminados» tab and the filters (in the address's query). */
	library?: LibraryRoute;
	/** For `page: "settings"`: its tab (absent: General). */
	settings?: SettingsTab;
}

/** «Ajustes del proyecto»'s tabs (#1746), as the address writes them; "general" has none. */
export const SETTINGS_TABS = ["general", "automatizacion", "esperas"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/** The Biblioteca's place: its tab and its filters (each absent = not filtered). */
export interface LibraryRoute {
	deleted: boolean;
	q?: string;
	type?: string;
	author?: string;
	topic?: string;
}
const LIBRARY_KEYS = ["q", "type", "author", "topic"] as const;

/** «Conocimiento»'s filters, as the API names them (absent: all; `state` absent: live). */
export interface KnowledgeRoute {
	q?: string;
	scope?: string;
	author?: string;
	category?: string;
	state?: string;
}
export const KNOWLEDGE_KEYS = ["q", "scope", "author", "category", "state"] as const;

/**
 * The Manager's pages (Etapa 8B, spec-8b §4.7) are the project pages of its
 * personal space under an address of their own — the space is no project
 * (ux-manager §11.1):
 *   #/manager                  its conversations (wide: the last one opens)
 *   #/manager/c/<cid>[/m/<id>] one of them, or a link to one of its messages
 *   #/manager/<page>           one of its five pages (MANAGER_PAGES, 8B.1-b §2):
 *                              profile · memory · notices · access · technical
 *   #/manager/new              a draft: created on its first message (page "new", 8B.1-b §3)
 * The space's id is known once the agents are read (personalSpace.ts); until
 * then the route names MANAGER_PENDING and projectsView.ts waits for it.
 * `#/projects/<space>` parses as a project route whose canonical form is
 * `#/manager` (projectRouteHash), so the page puts that in its place.
 */
export const MANAGER_PENDING = "~manager";

/** A route of the Manager's pages: its space, or the space not known yet. */
export function isManagerRoute(r: Pick<ProjectRoute, "projectId"> | null): boolean {
	return r !== null && (r.projectId === MANAGER_PENDING || isPersonalSpace(r.projectId));
}

function parseManagerRoute(hash: string): ProjectRoute | null | undefined {
	const projectId = managerRef()?.spaceId ?? MANAGER_PENDING;
	const page = hash.startsWith("#/manager/") ? hash.slice("#/manager/".length) : null;
	if (isManagerPage(page)) return { projectId, page };
	if (page === "new") return { projectId, page };
	const m = /^#\/manager(?:\/c\/([^/?#]+)(?:\/m\/(\d{1,15}))?)?$/.exec(hash);
	if (!m) return undefined;
	if (m[1] === undefined) return { projectId, page: "home" };
	const conversationId = decode(m[1]);
	if (!conversationId) return null;
	const messageId = m[2] ? Number(m[2]) : 0;
	return {
		projectId,
		page: "conversation",
		conversationId,
		...(messageId > 0 ? { messageId } : {}),
	};
}

export function parseProjectRoute(hash: string): ProjectRoute | null {
	const mgr = parseManagerRoute(hash);
	if (mgr !== undefined) return mgr;
	const t =
		/^#\/projects\/([^/?#]+)(?:\/c\/([^/?#]+))?\/tools\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)(?:\/(.+))?$/.exec(
			hash,
		);
	if (t) {
		const projectId = decode(t[1]!);
		const conversationId = t[2] === undefined ? undefined : decode(t[2]);
		const agent = decode(t[3]!);
		const ws = decode(t[4]!);
		const tool = t[5]!;
		if (!projectId || conversationId === null || conversationId === "" || !agent || !ws)
			return null;
		if (!(TOOLS as readonly string[]).includes(tool)) return null;
		let detail: string | null = null;
		if (t[6] !== undefined) {
			const parts = t[6].split("/").map(decode);
			if (parts.some((p) => p === null)) return null;
			detail = (parts as string[]).join("/") || null;
		}
		return {
			projectId,
			page: "tools",
			...(conversationId ? { conversationId } : {}),
			tools: { agent, work: ws === PRINCIPAL ? null : ws, tool: tool as ToolName, detail },
		};
	}
	const lib = /^#\/projects\/([^/?#]+)\/shared(\/deleted)?(?:\?([^#]*))?$/.exec(hash);
	if (lib) {
		const projectId = decode(lib[1]!);
		if (projectId === null || projectId === "") return null;
		const library: LibraryRoute = { deleted: lib[2] !== undefined };
		const q = new URLSearchParams(lib[3] ?? "");
		for (const k of LIBRARY_KEYS) {
			const v = q.get(k);
			if (v) library[k] = v;
		}
		const plain = !library.deleted && LIBRARY_KEYS.every((k) => library[k] === undefined);
		return { projectId, page: "shared", ...(plain ? {} : { library }) };
	}
	const kn = /^#\/projects\/([^/?#]+)\/knowledge(?:\/(\d{1,15}))?(?:\?([^#]*))?$/.exec(hash);
	if (kn) {
		const projectId = decode(kn[1]!);
		if (projectId === null || projectId === "") return null;
		const knowledge: KnowledgeRoute = {};
		const q = new URLSearchParams(kn[3] ?? "");
		for (const k of KNOWLEDGE_KEYS) {
			const v = q.get(k);
			if (v) knowledge[k] = v;
		}
		return {
			projectId,
			page: "knowledge",
			...(kn[2] ? { knowledgeId: Number(kn[2]) } : {}),
			...(Object.keys(knowledge).length ? { knowledge } : {}),
		};
	}
	const m =
		/^#\/projects\/([^/?#]+)(?:\/(tasks(?:\/(\d{1,15}))?|archive(?:\/([^/?#]+))?|c\/([^/?#]+)(?:\/m\/(\d{1,15}))?|settings(?:\/(automatizacion|esperas))?|saved))?$/.exec(
			hash,
		);
	if (!m) return null;
	const projectId = decode(m[1]!);
	if (projectId === null || projectId === "") return null;
	if (m[2] === undefined) return { projectId, page: "home" };
	if (m[2].startsWith("settings"))
		return {
			projectId,
			page: "settings",
			...(m[7] ? { settings: m[7] as SettingsTab } : {}),
		};
	if (m[2] === "saved") return { projectId, page: "saved" };
	if (m[2].startsWith("tasks"))
		return { projectId, page: "tasks", ...(m[3] ? { taskId: Number(m[3]) } : {}) };
	if (m[2].startsWith("archive")) {
		if (m[4] === undefined) return { projectId, page: "archive" };
		const archive = decode(m[4]);
		return archive && isArchiveKey(archive) ? { projectId, page: "archive", archive } : null;
	}
	const conversationId = decode(m[5]!);
	if (conversationId === null || conversationId === "") return null;
	const messageId = m[6] ? Number(m[6]) : 0;
	return {
		projectId,
		page: "conversation",
		conversationId,
		...(messageId > 0 ? { messageId } : {}),
	};
}

/** An Archive chat's key: the previous Project Chat, or an agent's direct messages. */
export function isArchiveKey(s: string): boolean {
	return s === "project" || /^@[a-z][a-z0-9-]{1,31}$/.test(s);
}

export function projectRouteHash(route: ProjectRoute): string {
	const page = route.page ?? "home";
	// The space has no other page in 8B: any other names its conversations.
	if (isManagerRoute(route))
		return page === "conversation" && route.conversationId
			? `#/manager/c/${encodeURIComponent(route.conversationId)}${
					route.messageId ? `/m/${route.messageId}` : ""
				}`
			: isManagerPage(page) || page === "new"
				? `#/manager/${page}`
				: "#/manager";
	const base = `#/projects/${encodeURIComponent(route.projectId)}`;
	// A key is `project` or `@<agent name>` (isArchiveKey): written as it reads.
	if (page === "archive")
		return route.archive && isArchiveKey(route.archive)
			? `${base}/archive/${route.archive}`
			: `${base}/archive`;
	if (page === "tasks") return `${base}/tasks${route.taskId ? `/${route.taskId}` : ""}`;
	if (page === "settings")
		return `${base}/settings${route.settings && route.settings !== "general" ? `/${route.settings}` : ""}`;
	if (page === "saved") return `${base}/saved`;
	if (page === "knowledge") {
		const q = new URLSearchParams();
		for (const k of KNOWLEDGE_KEYS)
			if (route.knowledge?.[k]) q.set(k, route.knowledge[k] as string);
		const qs = q.toString();
		return `${base}/knowledge${route.knowledgeId ? `/${route.knowledgeId}` : ""}${qs ? `?${qs}` : ""}`;
	}
	if (page === "shared") {
		const l = route.library;
		const q = new URLSearchParams();
		for (const k of LIBRARY_KEYS) if (l?.[k]) q.set(k, l[k] as string);
		const qs = q.toString();
		return `${base}/shared${l?.deleted ? "/deleted" : ""}${qs ? `?${qs}` : ""}`;
	}
	if (page === "tools" && route.tools) {
		const t = route.tools;
		const from = route.conversationId ? `/c/${encodeURIComponent(route.conversationId)}` : "";
		const h = `${base}${from}/tools/${encodeURIComponent(t.agent)}/${
			t.work === null ? PRINCIPAL : encodeURIComponent(t.work)
		}/${t.tool}`;
		return t.detail ? `${h}/${encodeDetail(t.detail)}` : h;
	}
	if (page === "conversation" && route.conversationId)
		return `${base}/c/${encodeURIComponent(route.conversationId)}${
			route.messageId ? `/m/${route.messageId}` : ""
		}`;
	return base;
}

/**
 * A fragment that is one of the app's own addresses — a session (with its
 * view and detail) or a project page — in its canonical form, else null.
 * For links in untrusted text (an agent's answer): what the link carries is
 * re-written by these parsers, never the text as written.
 */
export function appRouteHash(hash: string): string | null {
	try {
		const r = parseRoute(hash);
		// A "." or ".." step in a detail (written or encoded) is no address:
		// a link from untrusted text must not name paths outside the
		// workspace, even though the server would refuse them.
		// (Git's detail is "<area>:<path>": the path starts after the area.)
		const path = r?.view === "git" ? r.detail?.replace(/^[^:/]*:/, "") : r?.detail;
		if (path?.split("/").some((seg) => seg === "." || seg === "..")) return null;
		if (r) return routeHash(r);
		const p = parseProjectRoute(hash);
		const toolPath =
			p?.tools?.tool === "git" ? p.tools.detail?.replace(/^[^:/]*:/, "") : p?.tools?.detail;
		if (toolPath?.split("/").some((seg) => seg === "." || seg === "..")) return null;
		return p ? projectRouteHash(p) : null;
	} catch {
		// encodeURIComponent throws on a lone surrogate (possible in text that
		// was never UTF-8): such a destination is no address.
		return null;
	}
}

export function readProjectRoute(): ProjectRoute | null {
	return parseProjectRoute(window.location.hash);
}

// ── Resumen (#148) ──────────────────────────────────────────────────────────

/**
 * `#/overview`: Resumen as a page of its own — a phone's (its home stays the
 * list, O-1) and a wide screen's with a session open. Wide with nothing
 * open, `#/` shows it in the empty area without an address of its own. Like
 * a project page, it is shown OVER the session underneath: `current` keeps
 * naming that session and the session listeners are told nothing.
 */
export const OVERVIEW_HASH = "#/overview";

export function isOverviewAddress(): boolean {
	return window.location.hash === OVERVIEW_HASH;
}

// ── Métricas (#148) ─────────────────────────────────────────────────────────

/**
 * `#/metrics?period=24h|7d|30d[&project=<pid>]`: the agents' metrics, a page
 * over the session like Resumen. The period and the project live in the
 * address (written in place when they change).
 */
export type MetricsPeriod = "24h" | "7d" | "30d";
export const METRICS_PERIODS: readonly MetricsPeriod[] = ["24h", "7d", "30d"];
export interface MetricsRoute {
	period: MetricsPeriod;
	project: string | null;
}

export function parseMetricsRoute(hash: string): MetricsRoute | null {
	const m = /^#\/metrics(?:\?(.*))?$/.exec(hash);
	if (!m) return null;
	const q = new URLSearchParams(m[1] ?? "");
	const p = q.get("period");
	const period = (METRICS_PERIODS as readonly string[]).includes(p ?? "")
		? (p as MetricsPeriod)
		: "7d";
	const project = q.get("project");
	return { period, project: project ? project : null };
}

export function metricsHash(r: MetricsRoute): string {
	const q = new URLSearchParams({ period: r.period });
	if (r.project) q.set("project", r.project);
	return `#/metrics?${q.toString()}`;
}

export function isMetricsAddress(): boolean {
	return parseMetricsRoute(window.location.hash) !== null;
}

/** Show the metrics: a new entry (Back returns), or in place (`replace`: a filter changed). */
export function navigateMetrics(r: MetricsRoute, opts: { replace?: boolean } = {}): void {
	const hash = metricsHash(r);
	if (window.location.hash === hash) return;
	const url = bare() + hash;
	if (opts.replace) history.replaceState(history.state, "", url);
	else {
		historyNav = false;
		pushEntry(url);
	}
	for (const l of writeListeners) l();
}

/** Resumen or the metrics: an app page over the session (not a session's, not a project's). */
export function isAppPageAddress(): boolean {
	return isOverviewAddress() || isMetricsAddress();
}

let overviewFromHome = false;
/** Whether the last `#/overview` pushed was pushed from the home's address. */
export function overviewPushedFromHome(): boolean {
	return overviewFromHome;
}

/**
 * Wide, Resumen in the empty area of `#/`: before one of its links leaves
 * it, that entry becomes Resumen's own address, so Back from where the link
 * led returns to Resumen — not to `#/`, which then shows the session the
 * link opened (Herramientas opens the agent's). In place: no listener is told.
 */
export function claimHomeForOverview(): void {
	if (!isHomeAddress()) return;
	history.replaceState(history.state, "", bare() + OVERVIEW_HASH);
}

/** Show Resumen: a new history entry (Back returns). */
export function navigateOverview(): void {
	if (isOverviewAddress()) return;
	overviewFromHome = isHomeAddress();
	historyNav = false;
	pushEntry(bare() + OVERVIEW_HASH);
	for (const l of writeListeners) l();
}

// ── History ─────────────────────────────────────────────────────────────────

interface OurState {
	st: { n: number };
}

function isOurs(state: unknown): state is OurState {
	return (
		typeof state === "object" &&
		state !== null &&
		"st" in state &&
		typeof (state as OurState).st?.n === "number"
	);
}

// ── Dialog entries (components/dialog.ts, `history: true`) ──────────────────
//
// A dialog that is a step of the person's history (Pendientes, Buscar, the
// file viewer) sits on an entry of its own with the SAME address, marked
// `layer: "dialog:<key>"`. Navigating from it («Tema ›», a search result)
// must not stack the destination over that entry — Back from the
// destination would land on the dialog's entry, i.e. the page it was opened
// over with nothing open — so every push of this module takes its place
// instead (a replace at the same depth: exactly what a push from the page
// under it would have written).

export const DIALOG_LAYER = "dialog:";

/** The dialog key of the entry on screen, or null. */
export function dialogLayerKey(state: unknown = history.state): string | null {
	const l = (state as { layer?: unknown } | null)?.layer;
	return typeof l === "string" && l.startsWith(DIALOG_LAYER) ? l : null;
}

// Dialog entries a navigation replaced: gone from the history, whatever
// dialog.ts still holds for them (it must not swallow a Back that leaves
// the destination thinking it consumed one).
const replacedLayers = new Set<string>();

export function wasDialogEntryReplaced(key: string): boolean {
	return replacedLayers.has(key);
}

function pushEntry(url: string): void {
	const key = dialogLayerKey();
	if (key !== null) {
		replacedLayers.add(key);
		history.replaceState({ st: { n: depth() } }, "", url);
	} else history.pushState({ st: { n: depth() + 1 } }, "", url);
}

/** Entries THIS page pushed since it loaded, as stored on the current entry. */
export function depth(): number {
	return isOurs(history.state) ? history.state.st.n : 0;
}

/** The route last written or applied — what the app currently shows. */
let current: Route | null = null;

export function currentRoute(): Route | null {
	return current;
}

function bare(): string {
	return window.location.pathname + window.location.search;
}

/**
 * Write `route` to the address bar. `replace` keeps the current history
 * entry; otherwise a new one is pushed (Back returns to the previous
 * route). A write of the route already shown is a no-op.
 */
export function navigate(route: Route | null, opts: { replace?: boolean } = {}): void {
	// Herramientas up: the session's views ARE that page — a view, file, diff
	// or tab of its session is written as the tools address, never as a
	// session one (which would take the page down).
	const mapped = route !== null && sessionAddress ? sessionAddress(route) : null;
	if (mapped !== null) {
		current = route;
		if (window.location.hash === mapped) return;
		write(mapped, opts.replace === true);
		return;
	}
	const hash = route === null ? "" : routeHash(route);
	const already = window.location.hash === hash || (route === null && !readRoute());
	current = route;
	if (already) return;
	// A project page is shown over the session: a REPLACE only keeps the
	// address up with the session underneath (a poll re-opening it, a
	// landing, a tab switch), and must not swap the page the person is
	// reading for that session. `current` still follows, so leaving the
	// page lands on the session as it is now. A push is a choice the
	// person made (a view) and leaves the page.
	if (opts.replace && (projectPageShown() || isAppPageAddress())) return;
	// The phone's home (the list) the same way: only the person's choice
	// leaves it (a push, `leaveHome` in viewSwitch.ts) — a poll re-opening
	// the session underneath must not take the list away.
	if (opts.replace && homeShown()) return;
	write(hash, opts.replace === true);
}

// ── The phone's home ────────────────────────────────────────────────────────

// Mirrors the mobile breakpoint (main.ts MOBILE_BREAKPOINT_PX, mobile.css).
const phoneMq =
	typeof window !== "undefined" && typeof window.matchMedia === "function"
		? window.matchMedia("(max-width: 768px)")
		: null;

/**
 * An address that names nothing: no session, no project page, not the
 * service worker's one-shot `#session=` jump. Derived from the address
 * alone — no "last view" is kept anywhere.
 */
export function isHomeAddress(): boolean {
	return (
		readRoute() === null &&
		readProjectRoute() === null &&
		!isAppPageAddress() &&
		!window.location.hash.startsWith("#session=")
	);
}

/**
 * An address in the app's own shape (`#/…`) that names nothing it knows
 * (`#/garbage/x`, a session with an unknown view): the app treats it as
 * «not found» instead of leaving it in the bar. Other fragments are not ours.
 */
export function isUnknownAddress(): boolean {
	return (
		window.location.hash.startsWith("#/") &&
		readRoute() === null &&
		readProjectRoute() === null &&
		!isAppPageAddress()
	);
}

/** On a phone, such an address shows the main list as the screen (main.ts). */
export function homeShown(): boolean {
	return phoneMq?.matches === true && isHomeAddress();
}

function write(hash: string, replace: boolean): void {
	const url = bare() + hash;
	if (replace) {
		history.replaceState({ st: { n: depth() } }, "", url);
	} else {
		historyNav = false;
		pushEntry(url);
	}
	for (const l of writeListeners) l();
}

// ── Herramientas over the session ────────────────────────────────────────────

let sessionAddress: ((route: Route) => string | null) | null = null;

/**
 * toolsView.ts, while Herramientas is up: the address to write for a session
 * route (null: not the tools' session — written as before). Null to stop.
 */
export function mapSessionAddress(fn: ((route: Route) => string | null) | null): void {
	sessionAddress = fn;
}

// ── Project pages over the session ──────────────────────────────────────────

// Set only while signed in (projectsView.ts): signed out, nothing here
// changes how a session route is written or read.
let projectPageShown: () => boolean = () => false;
let projectRoutesOn = false;
const writeListeners: Array<() => void> = [];

/** projectsView.ts: project routes are live; `shown` says whether a page is up. */
export function enableProjectRoutes(shown: () => boolean): void {
	projectRoutesOn = true;
	projectPageShown = shown;
}

/** Back to the plain session router (logout). */
export function disableProjectRoutes(): void {
	projectRoutesOn = false;
	projectPageShown = () => false;
}

/** Called after every address write by this module (a project page may open or close). */
export function onAddressWrite(listener: () => void): void {
	writeListeners.push(listener);
}

/** Show a project page: a new history entry (Back returns), unless `replace`. */
export function navigateProject(route: ProjectRoute, opts: { replace?: boolean } = {}): void {
	const hash = projectRouteHash(route);
	if (window.location.hash === hash) return;
	const url = bare() + hash;
	if (opts.replace) history.replaceState({ st: { n: depth() } }, "", url);
	else {
		pushedFromHome = isHomeAddress();
		historyNav = false;
		pushEntry(url);
	}
	for (const l of writeListeners) l();
}

/**
 * Leave a project page for the session shown underneath (a click on a
 * session row or on the session bar): a new entry with that session's
 * route — or none when no session is open — so Back returns to the page.
 */
/**
 * The address names nothing that exists (`#/manager` without a Manager): the
 * main level in its place — no entry, so Back does not return to it.
 */
export function replaceWithHome(): void {
	history.replaceState({ st: { n: depth() } }, "", bare());
	for (const l of writeListeners) l();
}

/**
 * A new entry for the main level with no address — the phone's home (the
 * list) — over whatever is open underneath, which stays as it is.
 */
export function pushHome(): void {
	historyNav = false;
	pushEntry(bare());
	for (const l of writeListeners) l();
}

/**
 * A layer over the address on screen (Files' selection mode on a phone):
 * an entry with the SAME address, so the phone's Back closes the layer
 * instead of leaving the page. Its listeners see no route change.
 */
export function pushLayer(kind: string): void {
	historyNav = false;
	history.pushState({ st: { n: depth() + 1 }, layer: kind }, "", window.location.href);
}

/** The entry on screen is a layer of `kind`. */
export function isLayer(kind: string): boolean {
	return (history.state as { layer?: unknown } | null)?.layer === kind;
}

let pushedFromHome = false;
/** Whether the last project page pushed was pushed from the home's address. */
export function lastPushFromHome(): boolean {
	return pushedFromHome;
}

export function pushSessionAddress(): void {
	historyNav = false;
	const url = bare() + (current === null ? "" : routeHash(current));
	pushEntry(url);
	for (const l of writeListeners) l();
}

/**
 * Clear a session route (the selection dropped). A hash of another shape
 * (`#session=` from the service worker) is not ours to clobber.
 */
export function clear(): void {
	current = null;
	if (readRoute() === null && !isUnknownAddress()) return;
	history.replaceState({ st: { n: depth() } }, "", bare());
	for (const l of writeListeners) l();
}

// ── Reads ───────────────────────────────────────────────────────────────────

export type RouteSource = "load" | "popstate" | "hashchange";
type Listener = (route: Route | null, source: RouteSource) => void;
const listeners: Listener[] = [];

export function onRoute(listener: Listener): void {
	listeners.push(listener);
}

function emit(source: RouteSource): void {
	// A project page went up over the session: nothing for the session's
	// listeners, and `current` keeps naming the session underneath.
	if (projectRoutesOn && (readProjectRoute() !== null || isAppPageAddress())) return;
	const route = readRoute();
	// Our own writes (navigate) set `current` first; a Back/Forward lands
	// on an entry we wrote earlier and must be applied even though its
	// shape is known. Only an unchanged route is skipped.
	// An unknown address is no route, but it must reach the listeners even
	// with nothing on screen (`current` null too): they answer «not found».
	if (sameRoute(route, current) && !isUnknownAddress()) return;
	current = route;
	for (const l of listeners) l(route, source);
}

/**
 * Whether the page now shown was reached by Back / Forward, not opened: a
 * chat put back there returns to where it was being read; any other opening
 * shows its end. Dropped by the person's next input — a click, a tap or a
 * key is a new choice — and by a push this module writes.
 *
 * `popstate` alone does not say it: browsers also fire it for a fragment
 * navigation (a link to `#/…` followed, a URL pasted, `location.hash =`).
 * Those create a NEW entry, whose state is null; a traversal lands on an
 * entry that already has one — every entry gets one: ours (`navigate`), or
 * SEEN, written on the first entry and on each entry a fragment navigation
 * creates, as it is created.
 */
let historyNav = false;
const SEEN = { stSeen: true };

export function fromHistory(): boolean {
	return historyNav;
}

let wired = false;
/** Start listening to Back/Forward and address-bar edits (once). */
export function start(): void {
	if (wired) return;
	wired = true;
	if (history.state === null) history.replaceState(SEEN, "", window.location.href);
	// Capture: at the target, capturing listeners run before the others
	// (projectsView has its own), whoever registered first.
	window.addEventListener(
		"popstate",
		(e) => {
			historyNav = e.state !== null;
			if (e.state === null) history.replaceState(SEEN, "", window.location.href);
		},
		{ capture: true },
	);
	for (const type of ["pointerdown", "keydown"] as const)
		window.addEventListener(type, () => (historyNav = false), { capture: true, passive: true });
	window.addEventListener("popstate", () => emit("popstate"));
	window.addEventListener("hashchange", () => emit("hashchange"));
}

/** Test seam. */
export function resetForTests(): void {
	current = null;
	historyNav = false;
	listeners.length = 0;
	writeListeners.length = 0;
	sessionAddress = null;
	disableProjectRoutes();
}
