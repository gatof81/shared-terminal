// managerTopic.ts — what a topic of the Manager adds to a project's topic
// (Etapa 8B, ux-manager §8, §11.6): the line over the field when its answer
// will wait for the person (no account connected, session stopped), and the
// first use of an empty conversation with suggestions that fill the field
// without sending it. The topic itself is acpConversation.ts's.

import { type AcpAgentInfo, type AcpManager, acpLogin, acpManager, startSession } from "./api.js";
import { showToast } from "./components/toast.js";
import { managerLabel, managerRef } from "./personalSpace.js";
import { projectRouteHash } from "./router.js";
import { refreshSessions } from "./sessionCore.js";
import { button, el } from "./ui.js";

// ── Its projects (GET /api/acp/manager) ─────────────────────────────────────

let info: AcpManager | null = null;
let failed = false;
let reading: Promise<void> | null = null;
const listeners: Array<() => void> = [];

/** The projects it may read, as last read (null: not read yet, or the read failed). */
export function managerProjects(): AcpManager["projects"] | null {
	return info && info.name === managerRef()?.name ? info.projects : null;
}

/** All of it, as last read (null: not read yet, or the read failed). */
export function managerInfo(): AcpManager | null {
	return info && info.name === managerRef()?.name ? info : null;
}

/** The last read failed (its pages say so, with «Reintentar»). */
export function managerInfoFailed(): boolean {
	return failed;
}

/**
 * It may read no project (none authorized yet): the line that says so, with
 * the way to its Acceso — on its first use, its empty page wide and its list
 * on a phone (ux-manager §8, «Sin proyectos autorizados»).
 */
export function noProjectsNotice(cls: string): HTMLElement {
	const p = el("p", `mgr-noprojects ${cls}`, "Todavía no puede leer ningún proyecto. ");
	const a = el("a", "mgr-noprojects-link", "Elegí cuáles ›");
	const space = managerRef()?.spaceId;
	if (space) a.href = projectRouteHash({ projectId: space, page: "access" });
	p.append(a);
	return p;
}

/** A write answered (its projects, a reset): the copy follows it, and the listeners hear it. */
export function patchManagerInfo(p: Partial<AcpManager>): void {
	if (!info) return;
	info = { ...info, ...p };
	for (const l of listeners) l();
}

/** Read it again (once at a time); `onManagerInfo` listeners hear the answer. */
export function readManagerInfo(): Promise<void> {
	reading ??= acpManager()
		.then((m) => {
			info = m;
			failed = false;
		})
		.catch(() => {
			// The first use then says nothing of its projects; the next visit reads again.
			failed = true;
		})
		.finally(() => {
			reading = null;
			for (const l of listeners) l();
		});
	return reading;
}

export function onManagerInfo(fn: () => void): void {
	listeners.push(fn);
}

export function resetManagerInfo(): void {
	info = null;
	failed = false;
}

// ── The line over the field ─────────────────────────────────────────────────

/**
 * Why an answer will wait, over the field (STA-12 step 1). Writing stays
 * open: the message waits in line and is answered by itself once the
 * reason is gone. Null: nothing to say.
 *   - no account (`authRequired`): «Conectar cuenta · Claude» opens the
 *     Terminal of its session with the official login (acpSettings' loginBox);
 *   - session stopped: «Ponelo en marcha» starts its session; the line goes
 *     once the session list says it runs.
 */
export function composerNote(
	a: AcpAgentInfo | null,
	stopped: boolean,
	repaint: () => void,
): HTMLElement | null {
	if (!a) return null;
	if (a.authRequired) {
		const box = el("div", "mgr-note mgr-note-login");
		box.setAttribute("role", "status");
		box.append(
			el(
				"p",
				undefined,
				`${managerLabel()} no puede responder hasta que conectes su cuenta. Tu mensaje queda en cola y se responde solo al conectarla.`,
			),
		);
		const acts = el("div", "mgr-note-acts");
		for (const m of a.loginMethods ?? []) {
			const b = button(`Conectar cuenta · ${m.name}`, "btn sm primary", () => {
				b.disabled = true;
				void acpLogin(a.name, m.id)
					.then(({ sessionId, tabId }) =>
						window.dispatchEvent(
							new CustomEvent("st:open-terminal-tab", { detail: { sessionId, tabId } }),
						),
					)
					.catch(() => showToast("No se pudo abrir la conexión de la cuenta.", true))
					.finally(() => (b.disabled = false));
			});
			b.title = m.description || m.name;
			acts.append(b);
		}
		acts.append(el("span", "mgr-note-hint", "Se abre la Terminal de su sesión."));
		box.append(acts);
		return box;
	}
	if (stopped) {
		const box = el("div", "mgr-note mgr-note-stopped");
		box.setAttribute("role", "status");
		const go = button("Ponelo en marcha", "btn sm", () => {
			go.disabled = true;
			go.setAttribute("aria-busy", "true");
			void startSession(a.sessionId)
				.then(() => refreshSessions())
				.catch(() => showToast(`No se pudo poner en marcha ${managerLabel()}.`, true))
				.finally(() => {
					go.disabled = false;
					go.removeAttribute("aria-busy");
					repaint();
				});
		});
		const acts = el("div", "mgr-note-acts");
		acts.append(go);
		box.append(
			// «Su sesión … detenida», not «detenido»: no gender tied to the name.
			el("p", undefined, `La sesión de ${managerLabel()} está detenida: tu mensaje queda en cola.`),
			acts,
		);
		return box;
	}
	return null;
}

// ── First use ───────────────────────────────────────────────────────────────

/**
 * An empty conversation: what it does and what not, which projects it reads,
 * and three suggestions that FILL the field — never send it (ux-manager §8).
 * With no project to read, the suggestions ask nothing of a project
 * (§11.6). `fill` null: a field already written (a draft that came with its
 * text, ux-8b1b-detalle §7.2) — no suggestions to write over it.
 */
export function firstUse(fill: ((text: string) => void) | null): HTMLElement {
	const box = el("div", "mgr-first");
	box.setAttribute("role", "status");
	box.append(
		el("h2", "mgr-first-title", `Hablá con ${managerLabel()}`),
		el(
			"p",
			undefined,
			"Te cuenta qué pasa en los proyectos que le autorices y recuerda cómo preferís las cosas. Solo lee: no escribe en los proyectos ni decide por vos.",
		),
	);
	const projects = managerProjects();
	if (projects?.length)
		box.append(
			el("p", "mgr-first-projects", `Puede leer: ${projects.map((p) => p.name).join(", ")}.`),
		);
	else if (projects) box.append(noProjectsNotice("mgr-first-projects"));
	const first = projects?.[0]?.name;
	const suggestions = first
		? [
				"¿Qué cambió en mis proyectos desde ayer?",
				`¿Qué quedó trabado en ${first}?`,
				"Prefiero los resúmenes en listas cortas",
			]
		: [
				"¿Qué podés hacer por mí?",
				"Prefiero los resúmenes en listas cortas",
				"Trabajo de lunes a viernes",
			];
	if (!fill) return box;
	const list = el("div", "mgr-first-sugg");
	for (const s of suggestions) list.append(button(s, "btn sm", () => fill(s)));
	box.append(
		list,
		el("p", "mgr-first-note", "Las sugerencias completan el campo; no se envían solas."),
	);
	return box;
}
