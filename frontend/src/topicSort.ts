// topicSort.ts — «Ordenar conversaciones…» (#893 R-B §4): a project's topics
// in three tabs — Activas, Silenciadas, Archivadas — with a selection and the
// actions of the tab in its foot:
//
//   Activas:      Marcar como leídas · Silenciar · Archivar N
//   Silenciadas:  Dejar de silenciar · Archivar N
//   Archivadas:   Eliminar definitivamente N…  (typing the count to confirm)
//
// Archive and delete are ONE request (the batch routes): the server says
// what it did and why it left the rest (`skipped[].reasons`), shown in the
// foot; what was not done stays selected. A row with something in course is
// listed with its state line and can be selected: the server refuses it with
// its reason, which is more honest than guessing it here. Read and silence
// have no batch route: one request per topic, in series.
//
// A dialog (components/dialog.ts): over everything, the terminal keeps its box.

import { refreshInbox } from "./acpInboxStore.js";
import {
	type AcpConversation,
	acpArchiveMany,
	acpConversations,
	acpDeleteMany,
	acpMute,
	acpReadConversation,
	type BatchResult,
} from "./api.js";
import { type AlertLine, confirmDialog, createDialog, type Dialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { relativeDate } from "./format.js";
import { projectName } from "./projectDirectory.js";
import { convStatus, mutedIcon, reloadConversations } from "./projectRail.js";
import { skipLine } from "./topicActions.js";
import { el, syncChildren } from "./ui.js";

type Tab = "active" | "muted" | "archived";
const TAB_NAMES: Record<Tab, string> = {
	active: "Activas",
	muted: "Silenciadas",
	archived: "Archivadas",
};
/** Topics named in a result before «y N más». */
const SHOW_SKIPPED = 5;

let dialog: Dialog | null = null;
let root: HTMLElement | null = null;
let titleEl: HTMLElement;
let listEl: HTMLElement;
let footEl: HTMLElement;
let resultEl: HTMLElement;
let actsEl: HTMLElement;
let allBox: HTMLInputElement;
let tabEls: Record<Tab, HTMLButtonElement>;

let pid: string | null = null;
let tab: Tab = "active";
let live: AcpConversation[] | null = null;
let archived: AcpConversation[] | null = null;
let failed = false;
const selected = new Set<string>();
let busy: string | null = null;
/** The last action's result, kept in the foot until the person closes it. */
let result: { head: string; lines: AlertLine[]; more: boolean; retry: (() => void) | null } | null =
	null;
let gen = 0;

export function openTopicSort(projectId: string, opener?: Element | null): void {
	if (dialog?.isOpen()) return;
	build();
	pid = projectId;
	tab = "active";
	live = null;
	archived = null;
	failed = false;
	selected.clear();
	result = null;
	busy = null;
	gen++;
	titleEl.textContent = "Ordenar conversaciones";
	render();
	void load();
	dialog!.open(opener ?? document.activeElement);
}

async function load(): Promise<void> {
	const p = pid;
	const g = gen;
	if (!p) return;
	try {
		const [a, b] = await Promise.all([acpConversations(p), acpConversations(p, true)]);
		if (g !== gen) return;
		live = a;
		archived = b;
		failed = false;
		// What left the lists leaves the selection.
		const ids = new Set([...a, ...b].map((c) => c.id));
		for (const id of [...selected]) if (!ids.has(id)) selected.delete(id);
	} catch {
		if (g !== gen) return;
		failed = true;
	}
	render();
}

function build(): void {
	if (root) return;
	root = el("div", "modal topic-sort");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card topic-sort-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", "topic-sort-title");
	const head = el("div", "modal-header");
	titleEl = el("h2");
	titleEl.id = "topic-sort-title";
	const sub = el("p", "topic-sort-sub");
	sub.id = "topic-sort-sub";
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar");
	close.setAttribute("data-close-modal", "");
	const titles = el("div", "topic-sort-titles");
	titles.append(titleEl, sub);
	head.append(titles, close);

	const strip = el("div", "acp-inbox-tabs topic-sort-tabs");
	strip.setAttribute("role", "tablist");
	strip.setAttribute("aria-label", "Conversaciones");
	const make = (t: Tab) => {
		const b = el("button", "acp-inbox-tab");
		b.type = "button";
		b.id = `topic-sort-tab-${t}`;
		b.setAttribute("role", "tab");
		b.setAttribute("aria-controls", "topic-sort-panel");
		b.addEventListener("click", () => pick(t));
		return b;
	};
	tabEls = { active: make("active"), muted: make("muted"), archived: make("archived") };
	const order: Tab[] = ["active", "muted", "archived"];
	strip.addEventListener("keydown", (e) => {
		const i = order.indexOf(tab);
		const next =
			e.key === "ArrowRight"
				? order[(i + 1) % 3]
				: e.key === "ArrowLeft"
					? order[(i + 2) % 3]
					: e.key === "Home"
						? "active"
						: e.key === "End"
							? "archived"
							: null;
		if (!next) return;
		e.preventDefault();
		pick(next);
		tabEls[next].focus();
	});
	strip.append(tabEls.active, tabEls.muted, tabEls.archived);

	const allRow = el("label", "topic-sort-all");
	allBox = el("input");
	allBox.type = "checkbox";
	allBox.addEventListener("change", () => {
		for (const c of shown()) {
			if (allBox.checked) selected.add(c.id);
			else selected.delete(c.id);
		}
		render();
	});
	allRow.append(allBox, el("span", undefined, "Seleccionar todas"));

	listEl = el("ul", "topic-sort-list");
	listEl.id = "topic-sort-panel";
	listEl.setAttribute("role", "tabpanel");

	footEl = el("div", "topic-sort-foot");
	resultEl = el("div", "topic-sort-result");
	resultEl.setAttribute("role", "status");
	resultEl.tabIndex = -1;
	actsEl = el("div", "topic-sort-acts");
	footEl.append(resultEl, actsEl);

	card.append(head, strip, allRow, listEl, footEl);
	root.append(backdrop, card);
	document.body.append(root);
	dialog = createDialog(root, {
		initialFocus: () => tabEls[tab],
		// Never while a request is out: its answer is shown here.
		canDismiss: () => busy === null,
		onClose: () => {
			gen++;
			pid = null;
		},
	});
}

function pick(t: Tab): void {
	if (tab === t) return;
	tab = t;
	selected.clear();
	result = null;
	render();
}

function lists(): Record<Tab, AcpConversation[]> {
	const l = live ?? [];
	return {
		active: l.filter((c) => !c.mutedAt),
		muted: l.filter((c) => c.mutedAt),
		archived: archived ?? [],
	};
}

function shown(): AcpConversation[] {
	return lists()[tab];
}

// ── Render ──────────────────────────────────────────────────────────────────

function render(): void {
	if (!root || !pid) return;
	const sub = document.getElementById("topic-sort-sub");
	if (sub) sub.textContent = projectName(pid) ?? "";
	const all = lists();
	for (const t of ["active", "muted", "archived"] as const) {
		const n = live === null ? null : all[t].length;
		tabEls[t].textContent = n ? `${TAB_NAMES[t]} · ${n}` : TAB_NAMES[t];
		tabEls[t].setAttribute("aria-selected", String(tab === t));
		tabEls[t].tabIndex = tab === t ? 0 : -1;
	}
	listEl.setAttribute("aria-labelledby", `topic-sort-tab-${tab}`);
	const rows = shown();
	const nodes: HTMLElement[] = [];
	if (live === null)
		nodes.push(
			el(
				"li",
				"topic-sort-note",
				failed ? "No se pudieron cargar las conversaciones." : "Cargando…",
			),
		);
	else if (!rows.length)
		nodes.push(
			el(
				"li",
				"topic-sort-note",
				tab === "active"
					? "No hay conversaciones activas."
					: tab === "muted"
						? "No hay conversaciones silenciadas."
						: "No hay conversaciones archivadas.",
			),
		);
	else nodes.push(...rows.map(rowOf));
	syncChildren(listEl, nodes);
	if (failed && live === null) {
		const retry = el("button", "btn sm", "Reintentar");
		retry.type = "button";
		retry.addEventListener("click", () => {
			failed = false;
			render();
			void load();
		});
		nodes[0]?.append(" ", retry);
	}
	const picked = rows.filter((c) => selected.has(c.id)).length;
	allBox.checked = rows.length > 0 && picked === rows.length;
	allBox.indeterminate = picked > 0 && picked < rows.length;
	allBox.disabled = rows.length === 0 || busy !== null;
	paintResult();
	paintActs(picked);
}

const rowEls = new Map<string, { sig: string; li: HTMLLIElement; box: HTMLInputElement }>();
function rowOf(c: AcpConversation): HTMLLIElement {
	const status = tab === "archived" ? null : convStatus(c);
	const meta = status?.label ?? `actividad ${relativeDate(c.lastActivityAt)}`;
	const sig = JSON.stringify([
		tab,
		c.title,
		meta,
		status?.tone,
		Boolean(c.mutedAt),
		(c.unread ?? 0) > 0,
	]);
	let r = rowEls.get(c.id);
	if (r?.sig !== sig) {
		const li = el("li", "topic-sort-row");
		li.dataset.conversation = c.id;
		const label = el("label", "topic-sort-label");
		const box = el("input");
		box.type = "checkbox";
		box.addEventListener("change", () => {
			if (box.checked) selected.add(c.id);
			else selected.delete(c.id);
			render();
		});
		const text = el("span", "topic-sort-text");
		const line = el("span", "topic-sort-titleline");
		const title = el(
			"span",
			`topic-sort-title${(c.unread ?? 0) > 0 ? " has-unread" : ""}`,
			c.title,
		);
		line.append(title);
		if (c.mutedAt && tab !== "archived") line.append(mutedIcon());
		text.append(line, el("span", `topic-sort-meta${status ? ` tone-${status.tone}` : ""}`, meta));
		label.append(box, text);
		li.append(label);
		r = { sig, li, box };
		rowEls.set(c.id, r);
	}
	r.box.checked = selected.has(c.id);
	r.box.disabled = busy !== null;
	return r.li;
}

function paintResult(): void {
	if (!result) {
		resultEl.replaceChildren();
		resultEl.hidden = true;
		return;
	}
	resultEl.hidden = false;
	const r = result;
	const head = el("p", "topic-sort-result-head");
	head.append(el("strong", undefined, r.head));
	const parts: HTMLElement[] = [head];
	if (r.lines.length) {
		const ul = el("ul", "dialog-lines");
		const visible = r.more ? r.lines : r.lines.slice(0, SHOW_SKIPPED);
		for (const l of visible) {
			const li = el("li", "dialog-line");
			li.append(el("span", "dialog-line-text", `· ${l.text}`));
			if (l.link) {
				const run = l.link.run;
				const a = el("button", "dialog-line-link", l.link.label);
				a.type = "button";
				if (l.link.ariaLabel) a.setAttribute("aria-label", l.link.ariaLabel);
				a.addEventListener("click", () => {
					dialog?.close();
					queueMicrotask(run);
				});
				li.append(a);
			}
			ul.append(li);
		}
		parts.push(ul);
		if (!r.more && r.lines.length > SHOW_SKIPPED) {
			const more = el("button", "dialog-line-link", `y ${r.lines.length - SHOW_SKIPPED} más`);
			more.type = "button";
			more.addEventListener("click", () => {
				r.more = true;
				paintResult();
			});
			parts.push(more);
		}
	}
	const close = el("button", "btn sm", "Cerrar");
	close.type = "button";
	close.addEventListener("click", () => {
		result = null;
		render();
		tabEls[tab].focus();
	});
	parts.push(close);
	resultEl.replaceChildren(...parts);
}

function actButton(
	label: string,
	cls: string,
	run: () => void,
	disabled: boolean,
): HTMLButtonElement {
	const b = el("button", `btn sm ${cls}`, label);
	b.type = "button";
	b.disabled = disabled || busy !== null;
	b.addEventListener("click", run);
	return b;
}

function paintActs(n: number): void {
	const none = n === 0;
	const ids = () =>
		shown()
			.filter((c) => selected.has(c.id))
			.map((c) => c.id);
	const retrying = result?.retry ?? null;
	const btns: HTMLElement[] = [];
	if (busy) btns.push(el("span", "topic-sort-busy", busy));
	else if (retrying) btns.push(actButton("Volver a intentar", "primary", retrying, false));
	else if (tab === "active")
		btns.push(
			actButton("Marcar como leídas", "", () => void readMany(ids()), none),
			actButton("Silenciar", "", () => void muteMany(ids(), true), none),
			actButton(n ? `Archivar ${n}` : "Archivar", "primary", () => void archiveMany(ids()), none),
		);
	else if (tab === "muted")
		btns.push(
			actButton("Dejar de silenciar", "", () => void muteMany(ids(), false), none),
			actButton(n ? `Archivar ${n}` : "Archivar", "primary", () => void archiveMany(ids()), none),
		);
	else
		btns.push(
			actButton(
				n ? `Eliminar definitivamente ${n}…` : "Eliminar definitivamente…",
				"danger",
				() => void deleteMany(ids()),
				none,
			),
		);
	syncChildren(actsEl, btns);
}

// ── Actions ─────────────────────────────────────────────────────────────────

function titleOf(id: string): string {
	return [...(live ?? []), ...(archived ?? [])].find((c) => c.id === id)?.title ?? "Conversación";
}

/** A batch's answer in the foot: what was done, then each topic left and why. */
function showBatch(
	r: BatchResult,
	done: (n: number) => string,
	none: string,
	again: () => void,
): void {
	const p = pid!;
	for (const id of r.done) selected.delete(id);
	// Not done: stays selected, except what no longer exists.
	for (const s of r.skipped) if (s.reasons.includes("not-found")) selected.delete(s.id);
	const lines = r.skipped.map((s) => skipLine({ id: s.id, title: titleOf(s.id), projectId: p }, s));
	const left = r.skipped.length;
	const head = r.done.length
		? `${done(r.done.length)}${left ? ` ${left === 1 ? "1 no se tocó:" : `${left} no se tocaron:`}` : ""}`
		: none;
	const canRetry = r.skipped.some((s) => s.reasons.includes("retry"));
	result = { head, lines, more: false, retry: canRetry ? again : null };
}

async function run(label: string, work: () => Promise<void>): Promise<void> {
	if (busy) return;
	busy = label;
	result = null;
	render();
	const g = gen;
	try {
		await work();
	} finally {
		if (g === gen) {
			busy = null;
			await load();
			void reloadConversations();
			refreshInbox(0);
			// The answer is read where the person is: the foot's status.
			(resultEl.hidden ? tabEls[tab] : resultEl).focus?.();
		}
	}
}

function failedToast(err: unknown, what: string): void {
	const e = err as { status?: number; code?: string };
	showToast(
		e.status === undefined
			? "No se pudo conectar. Volvé a intentar."
			: `${what} (${e.code ?? e.status}).`,
		true,
	);
}

async function archiveMany(ids: string[]): Promise<void> {
	if (!ids.length) return;
	await run("Archivando…", async () => {
		try {
			const r = await acpArchiveMany(ids);
			showBatch(
				r,
				(n) => (n === 1 ? "1 archivada." : `${n} archivadas.`),
				"No se archivó ninguna.",
				() => void archiveMany(ids.filter((id) => selected.has(id))),
			);
		} catch (err) {
			failedToast(err, "No se pudo archivar");
		}
	});
}

async function deleteMany(ids: string[]): Promise<void> {
	if (!ids.length) return;
	const n = String(ids.length);
	const ok = await confirmDialog({
		title:
			ids.length === 1 ? "Eliminar 1 tema definitivamente" : `Eliminar ${n} temas definitivamente`,
		message:
			"Se borran todos sus mensajes: los tuyos, las respuestas de los agentes y las consultas entre agentes, con sus preguntas. Las interrupciones sin revisar también se borran y salen de Pendientes.\n\nSe conservan las tareas y su historial, los trabajos (worktrees y ramas) y los transcripts de los agentes.\n\nNo se puede deshacer desde la app.",
		confirmLabel: "Eliminar definitivamente",
		cancelLabel: "Cancelar",
		requireText: { expected: n, label: `Escribí ${n} para confirmar` },
	}).catch(() => false);
	if (!ok) return;
	await run("Eliminando…", async () => {
		try {
			const r = await acpDeleteMany(ids);
			showBatch(
				r,
				(k) => (k === 1 ? "1 eliminada." : `${k} eliminadas.`),
				"No se eliminó ninguna.",
				() => void deleteMany(ids.filter((id) => selected.has(id))),
			);
		} catch (err) {
			failedToast(err, "No se pudo eliminar");
		}
	});
}

/** No batch route: one request per topic, in series; the foot says how many. */
async function perTopic(
	ids: string[],
	label: string,
	one: (c: AcpConversation) => Promise<unknown>,
	said: (n: number) => string,
	none: string,
): Promise<void> {
	if (!ids.length) return;
	await run(label, async () => {
		let ok = 0;
		const lines: AlertLine[] = [];
		for (const id of ids) {
			const c = (live ?? []).find((x) => x.id === id);
			if (!c) continue;
			try {
				await one(c);
				ok++;
				selected.delete(id);
			} catch (err) {
				const e = err as { status?: number };
				if (e.status === 404) {
					selected.delete(id);
					lines.push({
						text: `${c.title}: ya no existe (lo borraste en otro lado o se archivó su proyecto)`,
					});
				} else
					lines.push({
						text: `${c.title}: no se pudo (${e.status === undefined ? "sin conexión" : e.status}); se puede volver a intentar`,
					});
			}
		}
		const left = lines.length;
		result = {
			head: ok
				? `${said(ok)}${left ? ` ${left === 1 ? "1 no se tocó:" : `${left} no se tocaron:`}` : ""}`
				: none,
			lines,
			more: false,
			retry: null,
		};
	});
}

function readMany(ids: string[]): Promise<void> {
	return perTopic(
		ids,
		"Marcando…",
		// Up to what the topic lists now: its last activity.
		(c) => acpReadConversation(c.id, c.lastActivityAt),
		(n) => (n === 1 ? "1 marcada como leída." : `${n} marcadas como leídas.`),
		"No se marcó ninguna.",
	);
}

function muteMany(ids: string[], muted: boolean): Promise<void> {
	return perTopic(
		ids,
		muted ? "Silenciando…" : "Quitando el silencio…",
		(c) => acpMute(c.id, muted),
		(n) =>
			muted
				? n === 1
					? "1 silenciada."
					: `${n} silenciadas.`
				: n === 1
					? "1 dejó de estar silenciada."
					: `${n} dejaron de estar silenciadas.`,
		muted ? "No se silenció ninguna." : "No se tocó ninguna.",
	);
}

/** Logout: nothing of this account stays. */
export function resetTopicSort(): void {
	dialog?.close();
	rowEls.clear();
	selected.clear();
	live = null;
	archived = null;
}
