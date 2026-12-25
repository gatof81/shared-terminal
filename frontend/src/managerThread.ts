// managerThread.ts — what a topic of the Manager draws from 8D's data
// (ux-8d §7, adenda §1, §6): never from the model's text.
//
//   - Under its answer to the person, a line «Programado · Recordatorio ·
//     vie 27-12, 09:00 · «…» · Deshacer» per reminder declared while that
//     message ran (the reminder's `messageId`). No line: nothing was set.
//   - A reminder that arrived: the Manager's voice with the kind word
//     «Recordatorio», the person's text, «Listo» and «Posponer ▾», and the
//     foot «Te escribo porque me lo pediste el lunes 23-12 · Ir a ese mensaje ↑».
//   - A digest: «Resumen» on its answer and the foot «Te escribo por tu
//     resumen de las 08:00 · Cambiar ›» (or «…porque pediste «Correrlo
//     ahora» a las 09:11 · Ir ↑»); the quiet line; the «No corrió» block,
//     which turns dim once a later digest covered it.
//
// Every one of these reads `wait_json` (the backend's structured field) and
// the person's reminders (noticesStore.ts). On a backend before 8D none of
// those exist, and nothing here draws.

import type { ThreadDecor } from "./acpThread.js";
import { type AcpMessage, type AcpReminder, acpRunDigest } from "./api.js";
import { showToast } from "./components/toast.js";
import {
	askedOn,
	clockOf,
	heldReasonText,
	type ManagerOrigin,
	managerOrigin,
	whenText,
} from "./noticesModel.js";
import {
	digestStatus,
	noticesZone,
	onNotices,
	reminderById,
	reminders,
	remindersOf,
} from "./noticesStore.js";
import { managerLabel, managerRef } from "./personalSpace.js";
import { cancelReminder, markDone, openSnooze, reopenReminder } from "./reminderActions.js";
import { navigateProject } from "./router.js";
import { button, el } from "./ui.js";

/** A database time («2026-12-23 15:00:00», UTC) or an ISO one, as ISO. */
export function isoOf(t: string | null | undefined): string {
	if (!t) return "";
	return /[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(" ", "T")}Z`;
}

export interface DecorHost {
	/** Re-renders the thread (a reminder or a press changed what it shows). */
	repaint(): void;
	/** A message of the loaded pages. */
	message(id: number): AcpMessage | null;
	/** Goes to a message: in this topic when it is here, else its own. */
	reveal(id: number, conversationId: string | null): void;
}

/** Local state of a press, so the line says it while the request runs. */
const busy = new Set<string>();
/** «Correrlo ahora» asked on this block (by id), until the block itself says `ranBy`. */
const ranHere = new Map<number, string>();
let version = 0;

export function managerDecor(host: DecorHost): ThreadDecor {
	onNotices(() => {
		version++;
		host.repaint();
	});
	const press = async (key: string, fn: () => Promise<unknown>) => {
		if (busy.has(key)) return;
		busy.add(key);
		version++;
		host.repaint();
		try {
			await fn();
		} finally {
			busy.delete(key);
			version++;
			host.repaint();
		}
	};
	const toNotices = (e: MouseEvent) => {
		const m = managerRef();
		if (!m || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		navigateProject({ projectId: m.spaceId, page: "notices" });
	};
	const noticesLink = (label: string) => {
		const a = el("a", "acp-link", label);
		a.href = "#/manager/notices";
		a.addEventListener("click", toNotices);
		return a;
	};

	// ── «Programado» under its answer ──────────────────────────────────────

	const programmedLine = (r: AcpReminder): HTMLElement => {
		const line = el("div", "mgr-sysline");
		const text = el("span", "mgr-sysline-text");
		const acts = el("span", "mgr-sysline-acts");
		const key = `line:${r.id}`;
		if (r.state === "cancelled") {
			text.append(el("b", undefined, "Cancelado"), ` · Recordatorio · «${r.text}»`);
			if (Date.parse(r.at) > Date.now()) {
				const redo = button("Rehacer", "acp-link", () => void press(key, () => reopenReminder(r)));
				redo.disabled = busy.has(key);
				redo.setAttribute("aria-label", `Rehacer el recordatorio «${r.text}»`);
				acts.append(redo);
			}
		} else {
			text.append(
				el("b", undefined, "Programado"),
				` · Recordatorio · ${r.local} · «${r.text}»`,
				...(r.state === "met" ? [" · ya llegó"] : []),
			);
			acts.append(noticesLink("Ver en Avisos ›"));
			if (r.state === "open") {
				const undo = button("Deshacer", "acp-link", () => void press(key, () => cancelReminder(r)));
				undo.disabled = busy.has(key);
				undo.setAttribute("aria-label", `Deshacer el recordatorio «${r.text}»`);
				acts.append(undo);
			}
		}
		line.append(text, acts);
		return line;
	};

	// ── A reminder that arrived ────────────────────────────────────────────

	const reminderFoot = (m: AcpMessage, o: Extract<ManagerOrigin, { kind: "reminder" }>) => {
		const box = el("div", "mgr-foot-box");
		const r = reminderById(m.wait_id);
		const key = `rem:${m.id}`;
		const acts = el("div", "mgr-rem-acts");
		if (r?.state === "met" && r.deliveredMessageId === m.id) {
			if (r.done) {
				const undo = button(
					"Deshacer",
					"acp-link",
					() => void press(key, () => markDone(r, false)),
				);
				undo.disabled = busy.has(key);
				acts.append(el("span", "mgr-rem-said", "Hecho"), " · ", undo);
			} else {
				const done = button("Listo", "btn sm", () => void press(key, () => markDone(r, true)));
				const later = button("Posponer ▾", "btn sm", () => openSnooze(r, later));
				later.setAttribute("aria-haspopup", "menu");
				done.disabled = later.disabled = busy.has(key);
				acts.append(done, later);
			}
		} else if (r?.state === "open") {
			const later = button("Cambiar ▾", "acp-link", () => openSnooze(r, later));
			later.setAttribute("aria-haspopup", "menu");
			later.setAttribute("aria-label", `Cambiar cuándo llega «${r.text}»`);
			acts.append(el("span", "mgr-rem-said", `Pospuesto al ${r.local}`), " · ", later);
		} else if (r?.state === "cancelled") acts.append(el("span", "mgr-rem-said", "Cancelado"));
		if (acts.childNodes.length) box.append(acts);
		const foot = el("p", "mgr-foot");
		const asked = r ? askedOn(isoOf(r.createdAt), noticesZone()) : "";
		foot.append(`Te escribo porque me lo pediste${asked ? ` ${asked}` : ""}`);
		if (o.askedIn !== null) {
			const id = o.askedIn;
			const go = button("Ir a ese mensaje ↑", "acp-link", () =>
				host.reveal(id, r?.conversationId ?? m.conversation_id ?? null),
			);
			foot.append(" · ", go);
		}
		box.append(foot);
		return box;
	};

	// ── A digest ───────────────────────────────────────────────────────────

	const digestFoot = (o: Extract<ManagerOrigin, { kind: "digest-run" }>, m: AcpMessage) => {
		const foot = el("p", "mgr-foot");
		if (o.trigger === "scheduled") {
			foot.append(`Te escribo por tu resumen de las ${o.time} · `, noticesLink("Cambiar ›"));
			return foot;
		}
		foot.append(`Te escribo porque pediste «Correrlo ahora» a las ${clockOf(o.at, noticesZone())}`);
		const block = blockOf(m);
		if (block !== null) {
			const go = button("Ir ↑", "acp-link", () => host.reveal(block, m.conversation_id ?? null));
			go.setAttribute("aria-label", "Ir al resumen que no corrió");
			foot.append(" · ", go);
		}
		return foot;
	};

	const quietLine = (m: AcpMessage, o: Extract<ManagerOrigin, { kind: "digest-quiet" }>) => {
		const since = sinceOf(m);
		const art = el("article", "acp-msg acp-system mgr-quiet");
		art.setAttribute("aria-label", `Shared Terminal, ${o.time}`);
		art.append(
			el(
				"p",
				"mgr-quiet-line",
				`${o.time} · Resumen · sin novedades${since ? ` desde ${whenText(since, noticesZone())}` : ""}.`,
			),
		);
		return art;
	};

	const heldBlock = (m: AcpMessage, o: Extract<ManagerOrigin, { kind: "digest-held" }>) => {
		const name = managerLabel();
		const max = digestStatus()?.today.activationsMax ?? 6;
		const reason = heldReasonText(o.reason, name, max);
		if (o.coveredBy !== null) {
			const by = o.coveredBy;
			const later = host.message(by);
			const art = el("article", "acp-msg acp-system mgr-quiet");
			art.setAttribute("aria-label", `Shared Terminal, ${o.time}`);
			const p = el("p", "mgr-quiet-line");
			const go = button(
				later
					? `lo cubrió el de las ${clockOf(isoOf(later.created_at), noticesZone())} ↓`
					: "lo cubrió uno posterior ↓",
				"acp-link",
				() => host.reveal(by, m.conversation_id ?? null),
			);
			p.append(`${o.time} · Resumen · no corrió: ${reason} · `, go);
			art.append(p);
			return art;
		}
		const art = el("article", "acp-msg acp-system mgr-held");
		art.setAttribute("aria-label", `Shared Terminal, ${o.time}`);
		const box = el("div", "mgr-held-box");
		box.setAttribute("role", "status");
		const p = el("p", "mgr-held-text");
		p.append(
			el("strong", "mgr-held-word", "No corrió"),
			` — El resumen de las ${o.time} no corrió: ${reason}.`,
		);
		const asked = o.ranBy !== null ? host.message(o.ranBy) : null;
		const askedAt = asked
			? clockOf(isoOf(asked.created_at), noticesZone())
			: o.ranBy !== null
				? ""
				: (ranHere.get(m.id) ?? null);
		let run: HTMLButtonElement;
		if (askedAt !== null) {
			run = button(askedAt ? `Pedido · ${askedAt}` : "Pedido", "btn sm", () => {});
			run.disabled = true;
		} else {
			const key = `run:${m.id}`;
			run = button(
				"Correrlo ahora",
				"btn sm",
				() =>
					void press(key, async () => {
						try {
							await acpRunDigest(crypto.randomUUID(), m.id);
							ranHere.set(m.id, clockOf(new Date().toISOString(), noticesZone()));
						} catch {
							showToast("No se pudo pedir el resumen. Volvé a intentar.", true);
						}
					}),
			);
			run.disabled = busy.has(key);
		}
		box.append(p, run);
		art.append(
			box,
			el(
				"p",
				"mgr-held-help",
				"«Correrlo ahora» es un pedido tuyo: no cuenta para el tope. Si no hacés nada, el próximo resumen cubre desde la última lectura.",
			),
		);
		return art;
	};

	return {
		system(m) {
			const o = managerOrigin(m);
			if (o?.kind === "digest-quiet") return quietLine(m, o);
			if (o?.kind === "digest-held") return heldBlock(m, o);
			return null;
		},
		hidesSystem(m) {
			const o = managerOrigin(m);
			// A reminder is its answer item (its text, in the Manager's voice);
			// a digest's request is the prompt it got, gone once its report is in.
			if (o?.kind === "reminder") return true;
			return o?.kind === "digest-run" && m.state === "done" && !!m.result_text;
		},
		resultTag(m) {
			const o = managerOrigin(m);
			if (o?.kind === "reminder") return o.late ? "Recordatorio atrasado" : "Recordatorio";
			if (o?.kind === "digest-run") return "Resumen";
			return null;
		},
		resultFoot(m) {
			const o = managerOrigin(m);
			if (o?.kind === "reminder") return reminderFoot(m, o);
			if (o?.kind === "digest-run") return digestFoot(o, m);
			if (m.from_id !== "owner" || !reminders()) return null;
			const mine = remindersOf(m.id);
			if (!mine.length) return null;
			const box = el("div", "mgr-syslines");
			box.append(...mine.map(programmedLine));
			return box;
		},
		sig(m) {
			if (m.from_id !== "owner" && m.from_id !== "system") return null;
			// `ranBy`/`coveredBy` change the block's `wait_json` in place, and its
			// words name the later message's hour once that message is loaded.
			const o = managerOrigin(m);
			const later =
				o?.kind === "digest-held"
					? [o.ranBy, o.coveredBy].map((id) =>
							id === null ? null : (host.message(id)?.created_at ?? ""),
						)
					: null;
			return [version, m.wait_json ?? null, later];
		},
	};
}

function parsed(m: AcpMessage): Record<string, unknown> {
	try {
		return JSON.parse(m.wait_json ?? "{}") as Record<string, unknown>;
	} catch {
		return {};
	}
}

/** The «No corrió» block a manual run was asked from. */
function blockOf(m: AcpMessage): number | null {
	const b = parsed(m).block;
	return typeof b === "number" ? b : null;
}

/** When the reading before a quiet line started (the previous digest). */
function sinceOf(m: AcpMessage): string | null {
	const s = parsed(m).since;
	return typeof s === "string" && s ? isoOf(s) : null;
}
