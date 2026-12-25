// notificationsDialog.ts — «Notificaciones…» of the account's menu (#893
// R-B §1): Web Push on THIS device. The permission and the subscription are
// the browser's, so each device decides: its state (on / off / blocked /
// iOS needs the installed app) and which kinds of notice it takes.
//
// The kinds are stored per subscription ON THE SERVER (`push_subscriptions.
// prefs`), which does not send a kind turned off: a push that arrives and is
// not shown is a «silent push» (Safari may revoke the subscription; Chrome
// shows its own generic notice). A change is saved at once, no Save button.
//
// A dialog (components/dialog.ts; a sheet on a phone): the terminal keeps its box.

import { getPushPrefs, type PushKind, type PushPrefs, patchPushPrefs } from "./api.js";
import { createDialog, type Dialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { managerLabel } from "./personalSpace.js";
import {
	currentSubscription,
	disablePush,
	enablePush,
	getPushToggleState,
	isApplePush,
	type PushToggleState,
} from "./push.js";
import { el } from "./ui.js";

const KINDS: Array<[PushKind, () => string]> = [
	["question", () => "Un agente te hace una pregunta"],
	["uncertain", () => "Se interrumpe una ejecución y hay que revisarla"],
	["goal", () => "Termina una épica"],
	["session", () => "Una sesión de terminal pide atención"],
	["wait", () => "Un resultado de GitHub necesita tu decisión"],
	// 8D (adenda §3): the Manager's, by the name the person gave it.
	["reminder", () => `${managerLabel()} te recuerda algo que le pediste`],
	["digest", () => `Llega un resumen de ${managerLabel()}`],
];
/** What a device that never chose gets (the backend's pushKinds.ts: the digest starts off). */
const DEFAULTS: PushPrefs = {
	question: true,
	uncertain: true,
	goal: true,
	session: true,
	wait: true,
	reminder: true,
	digest: false,
};
/** Rows the server's answer names: a backend before 8D knows no `reminder`/`digest`. */
let known = new Set<PushKind>(KINDS.slice(0, 5).map(([k]) => k));

let dialog: Dialog | null = null;
let stateEl: HTMLElement;
let stateText: HTMLElement;
let actionBtn: HTMLButtonElement;
let kindsBox: HTMLFieldSetElement;
let boxes: Record<PushKind, HTMLInputElement>;
let statusEl: HTMLElement;
let noteEl: HTMLElement;
let gen = 0;

let state: PushToggleState = "unsupported";
let endpoint: string | null = null;
let prefs: PushPrefs = { ...DEFAULTS };
let busy = false;
const rows = new Map<PushKind, { row: HTMLElement; label: HTMLElement }>();

export function openNotifications(opener?: Element | null): void {
	if (dialog?.isOpen()) return;
	build();
	statusEl.textContent = "";
	paint();
	void read();
	dialog!.open(opener ?? document.activeElement);
}

/** This device's state, its subscription and the kinds the server keeps for it. */
async function read(): Promise<void> {
	const g = ++gen;
	const s = await getPushToggleState().catch(() => "unsupported" as const);
	const sub = s === "on" ? await currentSubscription().catch(() => null) : null;
	let p: PushPrefs | null = null;
	if (sub) {
		try {
			p = await getPushPrefs(sub.endpoint);
		} catch {
			p = null;
		}
	}
	if (g !== gen) return;
	// On only when THIS browser holds a subscription the server knows: the
	// server's «subscribed» is about the account, any device.
	state = s === "on" && !(sub && p) ? "off" : s;
	endpoint = sub && p ? sub.endpoint : null;
	if (p) known = new Set(KINDS.map(([k]) => k).filter((k) => typeof p[k] === "boolean"));
	prefs = { ...DEFAULTS, ...(p ?? {}) };
	paint();
}

function build(): void {
	if (dialog) return;
	const root = el("div", "modal notif");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card notif-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", "notif-title");
	const head = el("div", "modal-header");
	const h2 = el("h2", undefined, "Notificaciones en este dispositivo");
	h2.id = "notif-title";
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar");
	close.setAttribute("data-close-modal", "");
	head.append(h2, close);

	stateEl = el("div", "notif-state");
	stateText = el("p", "notif-state-text");
	stateText.setAttribute("role", "status");
	actionBtn = el("button", "btn sm");
	actionBtn.type = "button";
	actionBtn.addEventListener("click", () => void toggle());
	stateEl.append(stateText, actionBtn);

	kindsBox = el("fieldset", "notif-kinds");
	kindsBox.append(el("legend", undefined, "Avisarme cuando:"));
	boxes = {} as Record<PushKind, HTMLInputElement>;
	for (const [k, label] of KINDS) {
		const row = el("label", "notif-kind");
		const box = el("input");
		box.type = "checkbox";
		box.name = k;
		box.addEventListener("change", () => void saveKind(k, box.checked));
		const text = el("span", undefined, label());
		row.append(box, text);
		kindsBox.append(row);
		boxes[k] = box;
		rows.set(k, { row, label: text });
	}
	statusEl = el("p", "notif-status");
	statusEl.setAttribute("role", "status");
	noteEl = el("div", "notif-note");

	card.append(head, stateEl, kindsBox, statusEl, noteEl);
	root.append(backdrop, card);
	document.body.append(root);
	dialog = createDialog(root, {
		initialFocus: () => actionBtn,
		onClose: () => {
			gen++;
		},
	});
}

function paint(): void {
	const on = state === "on";
	const none = on && KINDS.every(([k]) => !known.has(k) || !prefs[k]);
	const words =
		state === "on"
			? none
				? "Estado: Activadas, pero sin ningún tipo de aviso"
				: "Estado: Activadas"
			: state === "off"
				? "Estado: Desactivadas"
				: state === "blocked"
					? "El navegador bloqueó las notificaciones de este sitio. Habilitalas en la configuración del sitio y volvé a abrir este diálogo."
					: state === "ios-needs-install"
						? "En iPhone y iPad los avisos funcionan con la app instalada: Compartir › Agregar a pantalla de inicio."
						: "Este navegador no puede recibir notificaciones.";
	if (stateText.textContent !== words) stateText.textContent = words;
	actionBtn.hidden = !(state === "on" || state === "off");
	actionBtn.textContent = on ? "Desactivar" : "Activar en este dispositivo";
	actionBtn.classList.toggle("primary", !on);
	actionBtn.disabled = busy;
	// Blocked / iOS: no boxes. Off: shown disabled, with their values.
	kindsBox.hidden = !(state === "on" || state === "off");
	for (const [k, label] of KINDS) {
		boxes[k].checked = prefs[k];
		boxes[k].disabled = !on || busy;
		rows.get(k)!.label.textContent = label();
	}
	// Only the kinds the server names are rows at all (not hidden ones): a
	// backend before 8D has five.
	const shownRows = KINDS.filter(([k]) => known.has(k)).map(([k]) => rows.get(k)!.row);
	if (
		shownRows.some((r, i) => kindsBox.children[i + 1] !== r) ||
		kindsBox.childElementCount !== shownRows.length + 1
	)
		kindsBox.replaceChildren(kindsBox.querySelector("legend")!, ...shownRows);
	const apple = endpoint !== null && isApplePush(endpoint);
	noteEl.replaceChildren(
		el(
			"p",
			undefined,
			// Safari requires showing every push (a silent one gets the
			// subscription revoked): on Apple's push service a notice shows even
			// with the app on screen, collapsed by its tag (sw.js).
			apple
				? "En este dispositivo el aviso se muestra aunque la app esté visible: Safari lo exige."
				: "No se avisa mientras la app está visible en este dispositivo.",
		),
		el("p", undefined, "Al tocar un aviso se abre el tema, el proyecto o la tarea."),
	);
}

async function toggle(): Promise<void> {
	if (busy) return;
	busy = true;
	statusEl.textContent = state === "on" ? "Desactivando…" : "Activando…";
	paint();
	try {
		if (state === "on") {
			await disablePush();
			statusEl.textContent = "";
			showToast("Notificaciones desactivadas");
		} else {
			// The browser asks for permission only here, on the person's press.
			await enablePush();
			statusEl.textContent = "";
			showToast("Notificaciones activadas");
		}
	} catch (err) {
		statusEl.textContent = `No se pudo: ${(err as Error).message}`;
	} finally {
		busy = false;
		await read();
		window.dispatchEvent(new CustomEvent("st:push-changed"));
	}
}

/** Saved at once: the server keeps it for this subscription; a failure puts the box back. */
async function saveKind(k: PushKind, on: boolean): Promise<void> {
	if (!endpoint) return;
	const g = gen;
	const was = prefs[k];
	prefs = { ...prefs, [k]: on };
	statusEl.textContent = "Guardando…";
	paint();
	try {
		const p = await patchPushPrefs(endpoint, { [k]: on });
		if (g !== gen) return;
		prefs = { ...DEFAULTS, ...p };
		statusEl.textContent = "Guardado";
	} catch (err) {
		if (g !== gen) return;
		prefs = { ...prefs, [k]: was };
		const e = err as { status?: number };
		statusEl.textContent =
			e.status === undefined
				? "No se pudo guardar: sin conexión."
				: e.status === 404
					? "No se pudo guardar: este dispositivo ya no está suscripto."
					: `No se pudo guardar (${e.status}).`;
		if (e.status === 404) void read();
	}
	paint();
}

/** Logout: nothing of this account stays. */
export function resetNotifications(): void {
	dialog?.close();
	gen++;
	endpoint = null;
	prefs = { ...DEFAULTS };
}

/**
 * This device's choice for the Manager's two kinds («Avisos › Avisos en este
 * dispositivo», adenda §3): null when it receives no notice at all (no
 * permission, no subscription), or the backend knows neither kind.
 */
export async function managerPushChoice(): Promise<{ reminder: boolean; digest: boolean } | null> {
	const s = await getPushToggleState().catch(() => "unsupported" as const);
	if (s !== "on") return null;
	const sub = await currentSubscription().catch(() => null);
	if (!sub) return null;
	const p = await getPushPrefs(sub.endpoint).catch(() => null);
	if (!p || typeof p.reminder !== "boolean" || typeof p.digest !== "boolean") return null;
	return { reminder: p.reminder, digest: p.digest };
}
