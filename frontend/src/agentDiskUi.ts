/**
 * agentDiskUi.ts — what «Instrucciones» and «Skills» of «Ajustes del agente»
 * share (#938): both read the agent's disk INSIDE its container, so both need
 * the session running (the same «Poner en marcha» strip as Files), both say
 * when they read («leído 14:32 ↻») and both word a failure the same way.
 */

import { startSession } from "./api.js";
import { clockTime } from "./format.js";
import { refreshSessions } from "./sessionCore.js";
import { sessions } from "./sessionState.js";
import { button, el, serverErrorText } from "./ui.js";

/** A failed request as acpJson throws it. */
export interface DiskError {
	status: number;
	code: string | null;
	body: Record<string, unknown>;
	message: string;
}

export function diskError(err: unknown): DiskError {
	const e = (err ?? {}) as { status?: unknown; code?: unknown; body?: unknown; message?: unknown };
	return {
		// No status: fetch itself failed (no answer).
		status: typeof e.status === "number" ? e.status : 0,
		code: typeof e.code === "string" ? e.code : null,
		body: typeof e.body === "object" && e.body !== null ? (e.body as Record<string, unknown>) : {},
		message: typeof e.message === "string" ? e.message : String(err),
	};
}

export function sessionRunning(sessionId: string): boolean {
	return sessions.find((s) => s.sessionId === sessionId)?.status === "running";
}

/** A session id whose «Poner en marcha» is in flight (or failed), by id. */
const starting = new Map<string, "starting" | "failed">();

/**
 * The stopped-session strip (Files' own words and shape, `files-strip`):
 * reading and writing run inside the container. «Poner en marcha» starts the
 * session; the view re-reads by itself once the session list says it runs
 * (the settings dialog listens to `onSessionSync`).
 */
export function stoppedStrip(sessionId: string, what: string, repaint: () => void): HTMLElement {
	const strip = el("div", "agent-disk-strip");
	const state = starting.get(sessionId);
	strip.setAttribute("role", state === "failed" ? "alert" : "status");
	strip.append(
		el(
			"p",
			undefined,
			state === "failed"
				? "No se pudo poner en marcha la sesión."
				: `ℹ ${what} corre dentro del contenedor de la sesión, que está detenida.`,
		),
	);
	// Also when the list still says running: the 409 that brought this strip
	// is newer than the last poll.
	const s = sessions.find((x) => x.sessionId === sessionId);
	if (s?.status !== "terminated") {
		const go = button(
			state === "failed" ? "Reintentar" : "Poner en marcha",
			"btn sm primary",
			() => {
				starting.set(sessionId, "starting");
				repaint();
				void startSession(sessionId)
					.then(() => refreshSessions())
					.then(() => starting.delete(sessionId))
					.catch(() => starting.set(sessionId, "failed"))
					.finally(repaint);
			},
		);
		go.disabled = state === "starting";
		go.setAttribute("aria-busy", String(state === "starting"));
		strip.append(go);
	}
	return strip;
}

/**
 * A tab's head: the title, then «<meta> · leído 14:32» and ↻ (and `extra`,
 * the tab's own action on a wide screen). A phone puts ↻ on the title's
 * line and the meta on its own line under it (agent-settings.css).
 */
export function fillHead(
	head: HTMLElement,
	title: string,
	meta: Array<string | Node>,
	read: { at: Date | null; reload: () => void; busy: boolean; disabled?: boolean },
	extra?: HTMLElement,
): void {
	const line = el("span", "agent-disk-meta");
	const stamp = read.busy ? "Leyendo…" : read.at ? `leído ${clockTime(read.at)}` : "";
	const items: Array<string | Node> = [...meta];
	if (stamp) items.push(stamp);
	items.forEach((x, i) => {
		if (i > 0) line.append(" · ");
		line.append(x);
	});
	const again = button("↻", "btn sm btn-icon agent-disk-reload", read.reload, "Volver a leer");
	again.disabled = read.disabled ?? read.busy;
	head.replaceChildren(el("h3", "agent-disk-title", title), line, again);
	if (extra) head.append(extra);
}

/** The sentence of a read that failed (the title says what). */
export function readFailText(e: DiskError): string {
	if (e.code === "read-failed" || e.status === 504)
		return "El contenedor no respondió a tiempo. Reintentá en unos segundos.";
	return serverErrorText(e.status);
}
