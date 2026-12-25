// managerNotices.ts — the Manager's «Avisos» (`#/manager/notices`, Etapa 8D:
// ux-8d.md §5 with ux-8d-adenda.md §1–§3, §6). A page of managerPages.ts,
// the receta of Ajustes (CMP-16), no chart, no board:
//
//   1. «Puede escribirte por su cuenta»: saved at once. Never turned on
//      (`proactiveAt` null): the first state with what it would do. Turned
//      off after: «En pausa desde …».
//   2. «Hoy»: today's own activations (only while it is on).
//   3. «Programado»: the digest (Editar · Quitar) and the open reminders
//      (Posponer · Cancelar), by their next time; «Quitar» and «Cancelar»
//      leave «Deshacer» in the row until leaving the page (CMP-14);
//      «Anteriores · N ▸» folded.
//   4. Horario de silencio.
//   5. What this device is told, with the way to Notificaciones.
//
// Everything is the backend's data: the profile, `/manager/digest` and the
// reminders (noticesStore.ts). The digest's form is one node per editing,
// kept across repaints, so what is being typed keeps its caret.

import { saveErrorText } from "./acpModel.js";
import {
	type AcpConversation,
	type AcpManagerProfile,
	type AcpReminder,
	acpConversationFeed,
	acpConversations,
	acpSetManagerProfile,
} from "./api.js";
import { isoOf } from "./managerThread.js";
import { zoneName } from "./managerWords.js";
import {
	byteLength,
	COVER_MAX_BYTES,
	dayMonth,
	daysChoice,
	daysText,
	heldReasonText,
	inQuiet,
	localParts,
	longWhen,
	managerOrigin,
	ruleSentence,
	todayText,
	whenText,
} from "./noticesModel.js";
import {
	digestStatus,
	landProfile,
	noticesFailed,
	noticesProfile,
	noticesSupported,
	noticesZone,
	onNotices,
	readNotices,
	reminders,
} from "./noticesStore.js";
import { managerPushChoice, openNotifications } from "./notificationsDialog.js";
import { managerLabel, managerRef } from "./personalSpace.js";
import { cancelReminder, openSnooze, reopenReminder } from "./reminderActions.js";
import { navigateProject } from "./router.js";
import { button, el, errorState, segmentedKeys, setPressed, stateBox } from "./ui.js";

let repaint: () => void = () => {};
let shown = false;

/** Said in a row until leaving the page (CMP-14). */
let removedDigest = false;
const cancelled = new Set<number>();
let pastOpen = false;
let switchError = "";
let saving = false;
/** The digest's form while open, and whether it is a phone's whole page. */
let form: DigestForm | null = null;
/** «Resúmenes»' last line (the digest row's «Último:»), and the topics' titles. */
let last: { text: string; messageId: number | null } | null = null;
let titles = new Map<string, string>();
let push: { reminder: boolean; digest: boolean } | null | undefined;
let quiet: QuietBox | null = null;

/** A visit: everything read again (another device may have changed it). */
export function openNotices(onChange: () => void): void {
	repaint = onChange;
	shown = true;
	removedDigest = false;
	cancelled.clear();
	pastOpen = false;
	switchError = "";
	pageError = "";
	form = null;
	quiet = null;
	void readNotices().then(() => void readExtras());
	void managerPushChoice().then((c) => {
		push = c;
		if (shown) repaint();
	});
}

export function leaveNotices(): void {
	shown = false;
	form = null;
	quiet = null;
	removedDigest = false;
	cancelled.clear();
}

// The store changed (a read, a reminder delivered or done elsewhere): the page follows.
onNotices(() => {
	if (shown) repaint();
});

if (typeof window !== "undefined")
	window.addEventListener("st:push-changed", () => {
		if (!shown) return;
		void managerPushChoice().then((c) => {
			push = c;
			repaint();
		});
	});

/** The digest's last line and the conversations' titles («Lo pediste … en «…» ›»). */
async function readExtras(): Promise<void> {
	const m = managerRef();
	const s = digestStatus();
	if (!m || !shown) return;
	const [topics, feed] = await Promise.allSettled([
		acpConversations(m.spaceId),
		s?.conversationId ? acpConversationFeed(s.conversationId) : Promise.reject(),
	]);
	if (topics.status === "fulfilled")
		titles = new Map(topics.value.map((c: AcpConversation) => [c.id, c.title]));
	last = feed.status === "fulfilled" ? lastDigest(feed.value.messages) : null;
	if (shown) repaint();
}

/** «Último: hoy 08:00 · con novedades · Ir ›» (adenda §1), from the newest digest line. */
function lastDigest(
	ms: readonly { id: number; from_id: string; wait_json?: string | null; created_at: string }[],
) {
	const tz = noticesZone();
	for (const m of [...ms].sort((a, b) => b.id - a.id)) {
		const o = managerOrigin(m);
		if (!o || o.kind === "reminder") continue;
		const when = whenText(isoOf(m.created_at), tz);
		if (o.kind === "digest-quiet")
			return { text: `Último: ${when} · sin novedades`, messageId: null };
		if (o.kind === "digest-held")
			return {
				text: `Último: ${when} · no corrió: ${heldReasonText(o.reason, managerLabel())}`,
				messageId: m.id,
			};
		return { text: `Último: ${when} · con novedades`, messageId: m.id };
	}
	return { text: "Todavía no corrió", messageId: null };
}

// ── The page ────────────────────────────────────────────────────────────────

export function noticesSections(): HTMLElement[] {
	if (noticesSupported() === false) {
		// A backend before 8D: the page does not exist there — its address leads
		// to the conversations, nothing said (the 404 is no error of the person's).
		const m = managerRef();
		if (m) queueMicrotask(() => navigateProject({ projectId: m.spaceId }, { replace: true }));
		return [];
	}
	const p = noticesProfile();
	if (!p || p.proactive === undefined)
		return [
			noticesFailed()
				? errorState("No se pudo leer Avisos", "Probá de nuevo en un momento.", () => {
						void readNotices().then(() => void readExtras());
					})
				: stateBox("loading", "Cargando…"),
		];
	if (form?.phone && phoneNow()) return [form.root];
	return [
		switchSection(p),
		...(p.proactive ? [todaySection()] : []),
		programmedSection(p),
		quietSection(p),
		deviceSection(),
	];
}

/** The page's head while the form is the whole page on a phone (adenda §1); null: «Avisos». */
export function noticesHead(): { title: string; sub: string } | null {
	return form?.phone && phoneNow()
		? { title: "Resumen", sub: `Avisos de ${managerLabel()}` }
		: null;
}

const phoneNow = () =>
	typeof window !== "undefined" && window.matchMedia?.("(max-width: 768px)").matches === true;

function section(title: string, id: string, ...body: Array<HTMLElement | null>): HTMLElement {
	const s = el("section", "pset-section");
	const h = el("h3", "pset-h", title);
	h.id = id;
	s.setAttribute("aria-labelledby", id);
	s.append(h, ...body.filter((b): b is HTMLElement => b !== null));
	return s;
}

/** A profile write: the whole profile comes back; the store and the page follow it. */
async function save(patch: Partial<AcpManagerProfile>): Promise<AcpManagerProfile> {
	const p = await acpSetManagerProfile(patch);
	landProfile(p);
	void readNotices();
	return p;
}

// ── 1. The switch ───────────────────────────────────────────────────────────

function switchSection(p: AcpManagerProfile): HTMLElement {
	const name = managerLabel();
	const never = !p.proactive && !p.proactiveAt;
	const row = el("label", "mn-switch");
	const box = el("input");
	box.type = "checkbox";
	box.checked = p.proactive === true;
	box.disabled = saving;
	box.dataset.ctl = "proactive";
	const help = el(
		"span",
		"pset-help",
		never
			? `Apagado: ${name} solo te contesta cuando le escribís.`
			: "Resumen y recordatorios. Apagado, no corre nada de lo programado; tus mensajes le llegan igual.",
	);
	help.id = "mn-switch-help";
	box.setAttribute("aria-describedby", help.id);
	const text = el("span", "mn-switch-text");
	text.append(el("span", "mn-switch-label", "Puede escribirte por su cuenta"), help);
	row.append(box, text);
	box.addEventListener("change", () => {
		const on = box.checked;
		saving = true;
		switchError = "";
		repaint();
		void save({ proactive: on })
			.catch((err) => {
				switchError = saveErrorText("si puede escribirte", err);
			})
			.finally(() => {
				saving = false;
				repaint();
			});
	});
	const err = el("p", "acp-set-error", switchError);
	err.hidden = !switchError;
	if (switchError) err.setAttribute("role", "alert");
	const s = section("Puede escribirte por su cuenta", "mn-switch-h", row, err);
	s.querySelector(".pset-h")?.classList.add("visually-hidden");
	if (never) {
		const note = el("div", "mn-explain");
		note.setAttribute("role", "note");
		const ul = el("ul");
		const li1 = el("li");
		li1.append(
			"un ",
			el("strong", undefined, "resumen"),
			", a la hora y los días que elijas, con lo que te espera y lo que cambió en tus proyectos;",
		);
		const li2 = el("li");
		li2.append(
			"los ",
			el("strong", undefined, "recordatorios"),
			" que le pidas conversando: «recordame el viernes decidir lo del proveedor».",
		);
		ul.append(li1, li2);
		note.append(
			el("p", "mn-explain-lead", `Si lo encendés, ${name} también puede escribirte primero:`),
			ul,
			el(
				"p",
				undefined,
				"Como mucho 6 veces por día, nunca en tu horario de silencio y sin escribirles a tus agentes. Si no hubo novedades, el resumen deja una línea y no te avisa. Se apaga desde acá, en un toque.",
			),
		);
		s.append(note);
	} else if (!p.proactive && p.proactiveAt) {
		const paused = el("p", "mn-paused");
		paused.setAttribute("role", "status");
		paused.append(
			el("strong", undefined, "En pausa"),
			` desde el ${longWhen(isoOf(p.proactiveAt), p.timezone)}. Los recordatorios que venzan te llegan juntos al volver a encenderlo. Los resúmenes que no corran no se recuperan: el siguiente cubre todo el período.`,
		);
		s.append(paused);
	}
	return s;
}

// ── 2. Hoy ──────────────────────────────────────────────────────────────────

function todaySection(): HTMLElement {
	const t = digestStatus()?.today;
	return section(
		"Hoy",
		"mn-today-h",
		t ? el("p", "mp-line", todayText(t)) : stateBox("loading", "Leyendo…"),
		el(
			"p",
			"pset-help",
			"Cuenta 1 cada resumen con novedades. No cuentan los recordatorios, un resumen sin novedades, «Correrlo ahora» ni lo que le preguntás vos.",
		),
	);
}

// ── 3. Programado ───────────────────────────────────────────────────────────

interface Row {
	at: number;
	el: HTMLElement;
}

function programmedSection(p: AcpManagerProfile): HTMLElement {
	const paused = !p.proactive && !!p.proactiveAt;
	const list = el("div", `mn-list${paused ? " is-paused" : ""}`);
	const rows: Row[] = [];
	const status = digestStatus();
	if (form && !form.phone) rows.push({ at: -Infinity, el: form.root });
	else if (p.digestOn) rows.push({ at: Date.parse(status?.next ?? "") || 0, el: digestRow(p) });
	else if (removedDigest) rows.push({ at: 0, el: removedDigestRow() });
	const all = reminders() ?? [];
	for (const r of all)
		if (r.state === "open" || cancelled.has(r.id))
			rows.push({
				at: Date.parse(r.dueAt),
				el: cancelled.has(r.id) && r.state === "cancelled" ? cancelledRow(r) : reminderRow(r),
			});
	rows.sort((a, b) => a.at - b.at);
	list.append(...rows.map((r) => r.el));
	if (!rows.length) list.append(el("p", "pset-note", "Nada programado."));
	const foot = el("div", "mn-prog-foot");
	if (!p.digestOn && !form) {
		const b = button("Configurar el resumen", "btn sm", () => startForm(p));
		b.dataset.ctl = "digest-new";
		foot.append(b);
	}
	foot.append(el("p", "pset-help", "Los recordatorios se piden conversando: «recordame…»."));
	const past = all.filter((r) => r.state !== "open" && !cancelled.has(r.id));
	const err = el("p", "acp-set-error", pageError);
	err.hidden = !pageError;
	if (pageError) err.setAttribute("role", "alert");
	return section(
		paused ? "Programado · en pausa" : "Programado",
		"mn-prog-h",
		list,
		err,
		foot,
		past.length ? pastBlock(past) : null,
	);
}

function rowEl(
	when: string,
	kind: string,
	text: string,
	sub: HTMLElement | string | null,
	acts: HTMLElement[],
): HTMLElement {
	const row = el("div", "mn-row");
	const left = el("div", "mn-when");
	left.append(el("span", "mn-when-time", when), el("span", "mn-when-kind", kind));
	const body = el("div", "mn-row-body");
	body.append(el("p", "mn-row-text", text));
	if (sub) body.append(typeof sub === "string" ? el("p", "mn-row-sub", sub) : sub);
	const a = el("div", "mn-row-acts");
	a.append(...acts);
	row.append(left, body, a);
	return row;
}

function digestRow(p: AcpManagerProfile): HTMLElement {
	const sub = el("p", "mn-row-sub");
	const l = last;
	sub.append(l?.text ?? "…");
	const conv = digestStatus()?.conversationId;
	if (l?.messageId && conv) {
		const m = managerRef();
		const go = button("Ir ›", "acp-link mp-origin", () => {
			if (m)
				navigateProject({
					projectId: m.spaceId,
					page: "conversation",
					conversationId: conv,
					messageId: l.messageId!,
				});
		});
		go.setAttribute("aria-label", "Ir al último resumen");
		sub.append(" · ", go);
	}
	const edit = button("Editar", "acp-link", () => startForm(p));
	edit.dataset.ctl = "digest-edit";
	edit.setAttribute("aria-label", "Editar el resumen");
	const remove = button("Quitar", "acp-link", () => {
		pageError = "";
		void save({ digestOn: false })
			.then(() => {
				removedDigest = true;
				repaint();
				focusCtl("digest-undo");
			})
			.catch((err) => showError(saveErrorText("el resumen", err)));
	});
	remove.dataset.ctl = "digest-remove";
	remove.setAttribute("aria-label", "Quitar el resumen");
	const cover = p.digestCover?.trim();
	return rowEl(
		p.digestTime ?? "",
		daysText(p.digestDays ?? []),
		cover ? `Resumen · «${cover}»` : "Resumen",
		sub,
		[edit, remove],
	);
}

function removedDigestRow(): HTMLElement {
	const row = el("div", "mn-row mn-said");
	row.setAttribute("role", "status");
	const undo = button("Deshacer", "acp-link", () => {
		void save({ digestOn: true })
			.then(() => {
				removedDigest = false;
				repaint();
				focusCtl("digest-edit");
			})
			.catch((err) => showError(saveErrorText("el resumen", err)));
	});
	undo.dataset.ctl = "digest-undo";
	row.append(el("p", "mn-row-text", "Quitaste el resumen"), undo);
	return row;
}

function reminderRow(r: AcpReminder): HTMLElement {
	const asked = el("p", "mn-row-sub");
	const created = Date.parse(isoOf(r.createdAt));
	const day = Number.isNaN(created) ? "" : ` el ${dayMonth(localParts(created, noticesZone()))}`;
	const title = r.conversationId ? titles.get(r.conversationId) : undefined;
	asked.append(`Lo pediste${day}`);
	if (title && r.conversationId && r.messageId) {
		const m = managerRef();
		const cid = r.conversationId;
		const mid = r.messageId;
		const go = button(`en «${title}» ›`, "acp-link mp-origin", () => {
			if (m)
				navigateProject({
					projectId: m.spaceId,
					page: "conversation",
					conversationId: cid,
					messageId: mid,
				});
		});
		asked.append(" ", go);
	}
	const later = button("Posponer", "acp-link", () => openSnooze(r, later));
	later.dataset.ctl = `snooze:${r.id}`;
	later.setAttribute("aria-haspopup", "menu");
	later.setAttribute("aria-label", `Posponer «${r.text}»`);
	const cancel = button("Cancelar", "acp-link", () => {
		void cancelReminder(r).then((x) => {
			if (!x) return;
			cancelled.add(r.id);
			repaint();
			focusCtl(`reopen:${r.id}`);
		});
	});
	cancel.dataset.ctl = `cancel:${r.id}`;
	cancel.setAttribute("aria-label", `Cancelar «${r.text}»`);
	return rowEl(
		r.local + (r.quiet ? " · tras el silencio" : ""),
		"una vez",
		`Recordatorio · «${r.text}»`,
		asked,
		[later, cancel],
	);
}

function cancelledRow(r: AcpReminder): HTMLElement {
	const row = el("div", "mn-row mn-said");
	row.setAttribute("role", "status");
	const acts: HTMLElement[] = [];
	if (Date.parse(r.at) > Date.now()) {
		const undo = button("Deshacer", "acp-link", () => {
			void reopenReminder(r).then((x) => {
				if (!x) return;
				cancelled.delete(r.id);
				repaint();
				focusCtl(`cancel:${r.id}`);
			});
		});
		undo.dataset.ctl = `reopen:${r.id}`;
		acts.push(undo);
	}
	row.append(el("p", "mn-row-text", `Cancelaste el recordatorio «${r.text}»`), ...acts);
	return row;
}

const STATE_WORD: Record<AcpReminder["state"], string> = {
	open: "programado",
	met: "llegó",
	cancelled: "cancelado",
	expired: "venció",
};

function pastBlock(past: AcpReminder[]): HTMLElement {
	const wrap = el("div", "mn-past");
	const id = "mn-past-body";
	const toggle = button(
		`Anteriores · ${past.length} ${pastOpen ? "▾" : "▸"}`,
		"acp-link mn-past-toggle",
		() => {
			pastOpen = !pastOpen;
			repaint();
		},
	);
	toggle.dataset.ctl = "past-toggle";
	toggle.setAttribute("aria-expanded", String(pastOpen));
	toggle.setAttribute("aria-controls", id);
	const body = el("div", "mn-list mn-past-body");
	body.id = id;
	body.hidden = !pastOpen;
	if (pastOpen)
		body.append(
			...past.map((r) =>
				rowEl(
					r.local,
					r.done ? "hecho" : STATE_WORD[r.state],
					`Recordatorio · «${r.text}»`,
					null,
					[],
				),
			),
		);
	wrap.append(toggle, body);
	return wrap;
}

let pageError = "";
function showError(text: string): void {
	pageError = text;
	repaint();
}

function focusCtl(ctl: string): void {
	queueMicrotask(() =>
		document.querySelector<HTMLElement>(`.mp-page [data-ctl="${CSS.escape(ctl)}"]`)?.focus(),
	);
}

// ── The digest's form (adenda §1) ───────────────────────────────────────────

interface DigestForm {
	root: HTMLElement;
	phone: boolean;
}

const DAY_LETTERS = ["L", "M", "X", "J", "V", "S", "D"];
const DAY_NAMES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

function startForm(p: AcpManagerProfile): void {
	form = buildForm(p);
	repaint();
	queueMicrotask(() => form?.root.querySelector<HTMLElement>("input")?.focus());
}

function closeForm(focus: string): void {
	form = null;
	repaint();
	focusCtl(focus);
}

function buildForm(p: AcpManagerProfile): DigestForm {
	const phone = phoneNow();
	const root = el("div", `mn-form${phone ? " is-page" : ""}`);
	root.setAttribute("role", "group");
	root.setAttribute("aria-labelledby", "mn-form-title");
	const title = el("h4", "mn-form-title", "Resumen");
	title.id = "mn-form-title";

	let days = [...(p.digestDays ?? [1, 2, 3, 4, 5, 6, 7])];
	let choice = daysChoice(days);

	// zoneName says «hora de Europa central», or the zone's id when Intl has no name.
	const zone = zoneName(p.timezone);
	const timeLabel = el(
		"label",
		"mp-label",
		`Hora · ${zone.startsWith("hora") ? zone : `hora de ${zone}`}`,
	);
	const time = el("input", "pset-input mn-time");
	time.type = "time";
	time.id = "mn-digest-time";
	time.dataset.ctl = "digest-time";
	time.value = p.digestTime ?? "08:00";
	timeLabel.htmlFor = time.id;
	const timeAlert = el("p", "mp-said is-error");
	timeAlert.id = "mn-time-alert";

	const daysLabel = el("span", "mp-label", "Días");
	daysLabel.id = "mn-days-label";
	const seg = el("div", "acp-inbox-tabs mp-seg mn-days-seg");
	seg.setAttribute("role", "group");
	seg.setAttribute("aria-labelledby", daysLabel.id);
	const segs = (
		[
			["all", "Todos"],
			["week", "Lunes a viernes"],
			["pick", "Elegir"],
		] as const
	).map(([id, label]) => {
		const b = el("button", "acp-inbox-tab mp-seg-btn", label);
		b.type = "button";
		b.addEventListener("click", () => {
			choice = id;
			if (id === "all") days = [1, 2, 3, 4, 5, 6, 7];
			else if (id === "week") days = [1, 2, 3, 4, 5];
			paint();
		});
		return { id, b };
	});
	seg.append(...segs.map((s) => s.b));
	segmentedKeys(seg);
	const pick = el("div", "mn-days-pick");
	pick.setAttribute("role", "group");
	pick.setAttribute("aria-label", "Días de la semana");
	const dayBtns = DAY_LETTERS.map((letter, i) => {
		const b = el("button", "btn sm mn-day", letter);
		b.type = "button";
		b.setAttribute("aria-label", DAY_NAMES[i]!);
		b.addEventListener("click", () => {
			const d = i + 1;
			days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort();
			paint();
		});
		return b;
	});
	pick.append(...dayBtns);
	const daysAlert = el("p", "mp-said is-error");
	daysAlert.id = "mn-days-alert";

	const coverLabel = el("label", "mp-label", "Qué cubrir");
	const cover = el("textarea", "pset-input mp-input mp-textarea mn-cover");
	cover.id = "mn-digest-cover";
	cover.dataset.ctl = "digest-cover";
	cover.value = p.digestCover ?? "";
	coverLabel.htmlFor = cover.id;
	const coverHelp = el(
		"p",
		"pset-help",
		"En tus palabras, hasta 500 caracteres. «Te esperan» va siempre primero.",
	);
	coverHelp.id = "mn-cover-help";
	const coverAlert = el("p", "mp-said is-error");
	coverAlert.id = "mn-cover-alert";

	const summary = el("p", "pset-help mn-summary");
	const said = el("p", "mp-said");
	const acts = el("div", "mn-form-acts");
	const cancel = button("Cancelar", "btn sm", () =>
		closeForm(p.digestOn ? "digest-edit" : "digest-new"),
	);
	const saveBtn = button("Guardar", "btn sm primary", () => void submit());
	acts.append(cancel, saveBtn);

	const say = (node: HTMLElement, text: string, control: HTMLElement) => {
		const was = node.textContent;
		node.textContent = text;
		node.hidden = !text;
		if (text && text !== was) node.setAttribute("role", "alert");
		if (!text) node.removeAttribute("role");
		const ids = (control.getAttribute("aria-describedby") ?? "")
			.split(" ")
			.filter((x) => x && x !== node.id);
		if (text) ids.unshift(node.id);
		if (ids.length) control.setAttribute("aria-describedby", ids.join(" "));
		else control.removeAttribute("aria-describedby");
		if (text) control.setAttribute("aria-invalid", "true");
		else control.removeAttribute("aria-invalid");
	};

	const reasons = () => {
		const prof = noticesProfile() ?? p;
		const from = prof.quietFrom ?? "22:00";
		const to = prof.quietTo ?? "08:00";
		const t = time.value;
		const q =
			t && inQuiet(t, from, to)
				? `Las ${t} caen en tu horario de silencio (${from}–${to}): elegí otra hora o cambiá el horario.`
				: t
					? ""
					: "Elegí una hora.";
		const d = days.length ? "" : "Elegí al menos un día.";
		const c =
			byteLength(cover.value.trim()) > COVER_MAX_BYTES
				? "Es demasiado largo: acortalo un poco."
				: "";
		return { q, d, c, any: !!(q || d || c) };
	};

	function paint(): void {
		for (const s of segs) setPressed(s.b, s.id === choice);
		pick.hidden = choice !== "pick";
		dayBtns.forEach((b, i) => {
			setPressed(b, days.includes(i + 1));
		});
		const r = reasons();
		say(timeAlert, r.q, time);
		say(daysAlert, choice === "pick" ? r.d : "", pick);
		say(coverAlert, r.c, cover);
		cover.setAttribute(
			"aria-describedby",
			[coverAlert.textContent ? coverAlert.id : "", coverHelp.id].filter(Boolean).join(" "),
		);
		// Disabled with its reason in view (STA-4): the alerts above say which.
		saveBtn.disabled = r.any || saving;
		const prof = noticesProfile() ?? p;
		summary.textContent = `${days.length && time.value ? `${ruleSentence(days, time.value)} ` : ""}Si no hay novedades deja una línea, no te avisa y no cuenta para el tope.${prof.proactive ? "" : " Corre solo con «Puede escribirte por su cuenta» encendido."}`;
	}

	async function submit(): Promise<void> {
		if (reasons().any || saving) return;
		saving = true;
		paint();
		said.textContent = "";
		try {
			await save({
				digestOn: true,
				digestTime: time.value,
				digestDays: [...days].sort((a, b) => a - b),
				digestCover: cover.value.trim(),
			});
			removedDigest = false;
			saving = false;
			closeForm("digest-edit");
		} catch (err) {
			saving = false;
			const code = (err as { code?: string }).code;
			const prof = noticesProfile() ?? p;
			said.textContent =
				code === "digest-in-quiet-hours"
					? `Las ${time.value} caen en tu horario de silencio (${prof.quietFrom}–${prof.quietTo}): elegí otra hora o cambiá el horario.`
					: saveErrorText("el resumen", err);
			said.className = "mp-said is-error";
			said.setAttribute("role", "alert");
			paint();
		}
	}

	time.addEventListener("input", paint);
	cover.addEventListener("input", paint);
	const field = (...c: HTMLElement[]) => {
		const f = el("div", "mp-field");
		f.append(...c);
		return f;
	};
	// On a phone the page's head says «Resumen · Avisos de …» (noticesHead).
	if (phone) title.classList.add("visually-hidden");
	root.append(
		title,
		field(timeLabel, time, timeAlert),
		field(daysLabel, seg, pick, daysAlert),
		field(coverLabel, cover, coverHelp, coverAlert),
		summary,
		said,
		acts,
	);
	paint();
	return { root, phone };
}

// ── 4. Horario de silencio ──────────────────────────────────────────────────

interface QuietBox {
	root: HTMLElement;
	land(p: AcpManagerProfile): void;
}

function quietSection(p: AcpManagerProfile): HTMLElement {
	quiet ??= buildQuiet(p);
	quiet.land(p);
	return quiet.root;
}

function buildQuiet(p0: AcpManagerProfile): QuietBox {
	let saved = { from: p0.quietFrom ?? "22:00", to: p0.quietTo ?? "08:00" };
	let digestTime = p0.digestTime ?? "08:00";
	const row = el("div", "mp-row mn-quiet-row");
	const fromL = el("label", "mn-quiet-label", "De");
	const from = el("input", "pset-input mn-time");
	from.type = "time";
	from.id = "mn-quiet-from";
	from.dataset.ctl = "quiet-from";
	fromL.htmlFor = from.id;
	const toL = el("label", "mn-quiet-label", "a");
	const to = el("input", "pset-input mn-time");
	to.type = "time";
	to.id = "mn-quiet-to";
	to.dataset.ctl = "quiet-to";
	toL.htmlFor = to.id;
	const saveBtn = button("Guardar", "btn sm primary mp-save", () => void submit());
	saveBtn.setAttribute("aria-label", "Guardar el horario de silencio");
	row.append(fromL, from, toL, to, saveBtn);
	const alert = el("p", "mp-said is-error");
	alert.id = "mn-quiet-alert";
	const said = el("p", "mp-said");
	const help = el(
		"p",
		"pset-help",
		`En esa franja ${managerLabel()} no te escribe por su cuenta: lo que vence llega al terminar. Las preguntas de los agentes no pasan por ${managerLabel()} y siguen su propio aviso.`,
	);
	const root = section("Horario de silencio", "mn-quiet-h", row, alert, said, help);
	let busy = false;
	const reason = () => {
		if (!from.value || !to.value) return "Elegí las dos horas.";
		if (from.value === to.value) return "El horario no puede empezar y terminar a la misma hora.";
		if (inQuiet(digestTime, from.value, to.value))
			return `Tu resumen corre a las ${digestTime}: el horario de silencio no puede incluirlo. Cambiá primero la hora del resumen.`;
		return "";
	};
	const paint = () => {
		const r = reason();
		const was = alert.textContent;
		alert.textContent = r;
		alert.hidden = !r;
		if (r && r !== was) alert.setAttribute("role", "alert");
		for (const c of [from, to]) {
			if (r) {
				c.setAttribute("aria-invalid", "true");
				c.setAttribute("aria-describedby", alert.id);
			} else {
				c.removeAttribute("aria-invalid");
				c.removeAttribute("aria-describedby");
			}
		}
		const dirty = from.value !== saved.from || to.value !== saved.to;
		saveBtn.hidden = !dirty;
		saveBtn.disabled = !!r || busy;
	};
	const onInput = () => {
		said.textContent = "";
		paint();
	};
	from.addEventListener("input", onInput);
	to.addEventListener("input", onInput);
	async function submit(): Promise<void> {
		if (reason() || busy) return;
		busy = true;
		paint();
		try {
			await save({ quietFrom: from.value, quietTo: to.value });
			said.textContent = "Guardado";
			said.className = "mp-said is-ok";
			said.removeAttribute("role");
		} catch (err) {
			const code = (err as { code?: string }).code;
			said.textContent =
				code === "digest-in-quiet-hours"
					? `Tu resumen corre a las ${digestTime}: el horario de silencio no puede incluirlo. Cambiá primero la hora del resumen.`
					: saveErrorText("el horario de silencio", err);
			said.className = "mp-said is-error";
			said.setAttribute("role", "alert");
		} finally {
			busy = false;
			paint();
		}
	}
	return {
		root,
		land(p) {
			const next = { from: p.quietFrom ?? "22:00", to: p.quietTo ?? "08:00" };
			// What is being typed stays; a value saved elsewhere lands when the field was not touched.
			if (from.value === "" || from.value === saved.from) from.value = next.from;
			if (to.value === "" || to.value === saved.to) to.value = next.to;
			saved = next;
			digestTime = p.digestTime ?? digestTime;
			paint();
		},
	};
}

// ── 5. Avisos en este dispositivo ───────────────────────────────────────────

function deviceSection(): HTMLElement {
	const line = el("p", "mp-line");
	const open = button("", "acp-link mp-origin", () => openNotifications(open));
	open.dataset.ctl = "notifications";
	if (push === undefined) line.append("…");
	else if (push === null) {
		open.textContent = "Activar en Notificaciones ›";
		line.append("Este dispositivo no recibe avisos · ", open);
	} else {
		open.textContent = "Cambiar en Notificaciones ›";
		line.append(
			`Recordatorios: ${push.reminder ? "sí" : "no"} · Resúmenes: ${push.digest ? "sí" : "no"} · `,
			open,
		);
	}
	return section(
		"Avisos en este dispositivo",
		"mn-device-h",
		line,
		el(
			"p",
			"pset-help",
			"El aviso del resumen dice solo cuántas novedades hay; el del recordatorio, tu texto.",
		),
	);
}
