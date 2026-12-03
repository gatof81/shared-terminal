// sharedLibrary.ts — a project's Biblioteca (#894 R-C, `#/projects/<pid>/shared`):
// what the person attached and what the agents shared with `st share`, newest
// first, 50 at a time with «Cargar más» (a button, not an endless scroll: it
// is reachable and never spends reads by itself). Wide, beside the rail like
// the board; on a phone, a screen of its own. No filters, search or space
// meter in v1: the API does not filter, and the usage only comes with a
// quota error.

import { openTopicAt } from "./acpConversation.js";
import {
	type AcpSharedFile,
	type AcpSharedPage,
	acpDeleteShared,
	acpSharedLibrary,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { projectName, projectState } from "./projectDirectory.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { iconOf, lazyThumb } from "./sharedMedia.js";
import { formatBytes, type SharedRef, typeLabel } from "./sharedRefs.js";
import { forgetShared } from "./sharedStore.js";
import { downloadShared, openShared } from "./sharedViewer.js";
import { button, el, syncChildren } from "./ui.js";

// ── Elements ────────────────────────────────────────────────────────────────

export const libraryHeader = el("div", "pv-header ps-topic-head sl-head");
const back = el("a", "btn btn-icon ps-back", "‹");
back.setAttribute("aria-label", "Volver al proyecto");
back.title = "Volver al proyecto";
const titles = el("div", "ps-topic-titles");
const titleEl = el("h2", "pv-title ps-topic-title", "Biblioteca");
titleEl.id = "ps-library-title";
titleEl.tabIndex = -1;
const subEl = el("p", "ps-topic-sub sl-sub");
subEl.append("Lo que adjuntás y lo que comparten los agentes con ");
subEl.append(el("code", undefined, "st share"));
subEl.append(".");
titles.append(titleEl, subEl);
libraryHeader.append(back, titles);

const root = el("div", "sl");
root.setAttribute("role", "region");
root.setAttribute("aria-labelledby", titleEl.id);
/** The only scroller (and the thumbnails' observer root: sharedMedia.scrollRootOf). */
const body = el("div", "sl-body");
const list = el("ul", "sl-list");
list.setAttribute("aria-label", "Archivos");
const stateEl = el("div", "sl-state");
const moreBtn = button("Cargar más", "btn sl-more", () => void load(true));
body.append(list, stateEl, moreBtn);

back.addEventListener("click", (e) => {
	if (!pid || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
	e.preventDefault();
	navigateProject({ projectId: pid }, { replace: true });
});

// ── State ───────────────────────────────────────────────────────────────────

let pid: string | null = null;
/** Whose list `items` is (kept for a quick return). */
let readFor: string | null = null;
type Item = AcpSharedPage["items"][number];
let items: Item[] = [];
let nextBefore: number | null = null;
let status: "loading" | "ok" | "error" = "loading";
let loadingMore = false;
let moreFailed = false;
let gen = 0;
const rows = new Map<number, HTMLElement>();

/** The page of `projectId` (read again on every entry: a share since is listed). */
export function libraryPage(projectId: string): HTMLElement {
	if (pid !== projectId) {
		pid = projectId;
		back.href = projectRouteHash({ projectId });
		if (readFor !== projectId) {
			rows.clear();
			items = [];
		}
		void load(false);
	}
	render();
	return root;
}

/** Off screen. */
export function suspendLibrary(): void {
	pid = null;
}

/** Logout: nothing of the account stays. */
export function resetLibrary(): void {
	pid = null;
	readFor = null;
	items = [];
	rows.clear();
	gen++;
}

let headerInPage = true;
/** Where the header row goes: on top of the page (wide) or in the app's header (a phone). */
export function placeLibraryHeader(inPage: boolean): void {
	headerInPage = inPage;
	if (!inPage && libraryHeader.parentElement === root) libraryHeader.remove();
	render();
}

/** The project list changed (an archive elsewhere): its state words. */
export function repaintLibrary(): void {
	render();
}

async function load(more: boolean): Promise<void> {
	const p = pid;
	if (!p) return;
	const g = ++gen;
	if (more) {
		loadingMore = true;
		moreFailed = false;
	} else if (readFor !== p || items.length === 0) status = "loading";
	render();
	try {
		const page = await acpSharedLibrary(p, more ? nextBefore : null);
		if (g !== gen) return;
		// A page appended below: nothing above moves. A first read replaces.
		items = more
			? [...items, ...page.items.filter((x) => !items.some((y) => y.id === x.id))]
			: page.items;
		nextBefore = page.nextBefore;
		readFor = p;
		status = "ok";
	} catch {
		if (g !== gen) return;
		if (more) moreFailed = true;
		// A re-read that fails keeps what was listed.
		else if (readFor !== p || items.length === 0) status = "error";
	} finally {
		if (g === gen) loadingMore = false;
	}
	render();
}

// ── Rendering ───────────────────────────────────────────────────────────────

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** «2 dic 14:32». */
export function libraryDate(iso: string, time = true): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const two = (n: number) => String(n).padStart(2, "0");
	const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	return time ? `${day} ${two(d.getHours())}:${two(d.getMinutes())}` : day;
}

function refOf(f: AcpSharedFile): SharedRef {
	return { id: f.id, name: f.name, image: f.mime.startsWith("image/") };
}

function whoOf(f: AcpSharedFile): string {
	return f.author ? `@${f.author}` : "Vos";
}

function topicOf(f: Item): string {
	return f.conversationTitle ?? "Sin tema";
}

function rowEl(f: Item): HTMLElement {
	const li = el("li", "sl-row");
	li.dataset.id = String(f.id);
	const ref = refOf(f);
	const open = el("button", "sl-open");
	open.type = "button";
	open.setAttribute("aria-label", ref.image ? `Ver imagen: ${f.name}` : `Abrir ${f.name}`);
	const face = el("span", "sl-face");
	if (ref.image) {
		const img = el("img", "sl-thumb");
		img.alt = "";
		img.hidden = true;
		const ph = el("span", "sl-icon");
		ph.append(fileIcon("image"));
		face.append(img, ph);
		lazyThumb(face, img, ref, (ok) => {
			img.hidden = !ok;
			ph.hidden = ok;
		});
	} else {
		const icon = el("span", "sl-icon");
		icon.append(fileIcon(iconOf(f.name)));
		face.append(icon);
	}
	face.setAttribute("aria-hidden", "true");
	const name = el("span", "sl-name", f.name);
	const kind = el("span", "sl-kind", `${typeLabel(f.name)} · ${formatBytes(f.size)}`);
	const who = el("span", "sl-who", `${whoOf(f)} · ${topicOf(f)}`);
	const date = el("span", "sl-date", libraryDate(f.createdAt));
	const phone = el(
		"span",
		"sl-line2",
		// The date before the topic: only the topic's title is cut by the ellipsis.
		`${typeLabel(f.name)} · ${formatBytes(f.size)} · ${libraryDate(f.createdAt, false)} · ${whoOf(f)} · ${topicOf(f)}`,
	);
	open.append(face, name, kind, who, date, phone);
	open.addEventListener("click", () => openShared(ref, open));
	const menu = el("button", "btn btn-icon sl-menu", "⋯");
	menu.type = "button";
	menu.setAttribute("aria-label", `Acciones de ${f.name}`);
	menu.setAttribute("aria-haspopup", "menu");
	menu.addEventListener("click", () => openMenu(f, menu));
	li.append(open, menu);
	return li;
}

function openMenu(f: AcpSharedFile, opener: HTMLElement): void {
	const ref = refOf(f);
	const goTo =
		f.conversationId && f.messageId !== null
			? "Ir al mensaje"
			: f.conversationId
				? "Abrir tema"
				: null;
	openActionMenu({
		title: f.name,
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			{ id: "open", label: "Abrir" },
			{ id: "download", label: "Descargar" },
			...(goTo ? [{ id: "goto", label: goTo }] : []),
			{ id: "delete", label: "Eliminar…", kind: "danger" as const, sepBefore: true },
		],
		onPick: (id) => {
			if (id === "open") openShared(ref, opener);
			else if (id === "download") void downloadShared(ref);
			else if (id === "goto" && f.projectId && f.conversationId)
				openTopicAt(f.projectId, f.conversationId, f.messageId);
			else if (id === "delete") void remove(f);
		},
	});
}

async function remove(f: AcpSharedFile): Promise<void> {
	const ok = await confirmDialog({
		title: `Eliminar ${f.name}`,
		message:
			"Deja de verse en la Biblioteca y en los mensajes que lo muestran (dirán «ya no está disponible»). Los agentes que ya lo descargaron conservan su copia.",
		confirmLabel: "Eliminar",
		cancelLabel: "Cancelar",
		danger: true,
	});
	if (!ok) return;
	try {
		await acpDeleteShared(f);
	} catch (err) {
		// Already gone (deleted elsewhere): the same outcome.
		if ((err as { status?: number }).status !== 404) {
			showToast(`No se pudo eliminar ${f.name}`, true);
			return;
		}
	}
	forgetShared(f.id);
	const at = items.findIndex((x) => x.id === f.id);
	items = items.filter((x) => x.id !== f.id);
	rows.delete(f.id);
	showToast(`${f.name} eliminado`);
	render();
	// The focus to the next row (else the previous, else the page's title).
	const next = items[at] ?? items[at - 1];
	(next
		? list.querySelector<HTMLElement>(`.sl-row[data-id="${next.id}"] .sl-open`)
		: titleEl
	)?.focus();
}

function render(): void {
	const p = pid;
	if (!p) return;
	const gone = projectState(p) === "gone";
	const name = projectName(p);
	subEl.title = name ?? "";
	const shown = gone || readFor !== p ? [] : items;
	syncChildren(
		list,
		shown.map((f) => {
			let r = rows.get(f.id);
			if (!r) {
				r = rowEl(f);
				rows.set(f.id, r);
			}
			return r;
		}),
	);
	list.hidden = shown.length === 0;
	const say = (text: string, ...acts: HTMLElement[]) => {
		stateEl.replaceChildren(el("p", "sl-note", text), ...acts);
		stateEl.hidden = false;
	};
	stateEl.setAttribute("role", status === "error" ? "alert" : "status");
	if (gone) say("Proyecto no encontrado. No existe o fue archivado.");
	else if (status === "loading" && shown.length === 0) say("Cargando…");
	else if (status === "error" && shown.length === 0)
		say(
			"No se pudo cargar la biblioteca.",
			button("Reintentar", "btn sm", () => void load(false)),
		);
	else if (shown.length === 0)
		say(
			"Todavía no hay archivos. Aparecen acá los que adjuntás en un tema y los que comparten los agentes.",
		);
	else if (moreFailed) say("No se pudieron cargar más.");
	else {
		stateEl.hidden = true;
		stateEl.replaceChildren();
	}
	moreBtn.hidden = gone || readFor !== p || nextBefore === null;
	moreBtn.disabled = loadingMore;
	moreBtn.textContent = loadingMore ? "Cargando…" : "Cargar más";
	syncChildren(root, [...(headerInPage ? [libraryHeader] : []), body]);
}
