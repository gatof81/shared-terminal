// projectSignals.ts — what a project's row says at a glance (the sidebar's
// Proyectos, the project selector), one shape per meaning (#893 R-A §1):
// a dot = an agent of the project is working; the name in bold = news not
// seen yet (results, never a number); a warn pill with a number = what waits
// for the person (open questions + unreviewed interruptions + tasks awaiting
// its approval, the same things #inbox-btn counts). Only what is already in memory: the agents as
// acpRegistry last read them and Pendientes' copy (acpInboxStore). No
// request of its own; callers repaint on `st:acp-*` and onInbox.

import { inboxNow } from "./acpInboxStore.js";
import { acpAgentsIn, acpAgentsLoaded } from "./acpRegistry.js";

export interface ProjectSignals {
	/** Agents of the project running a message or with one queued. */
	working: number;
	waits: number;
	/** A result not seen yet in one of its topics. */
	news: boolean;
}

export function projectSignals(projectId: string): ProjectSignals {
	const team = acpAgentsLoaded() ? acpAgentsIn(projectId) : null;
	const inbox = inboxNow();
	const mine = (m: { project_id?: string | null }) => m.project_id === projectId;
	return {
		working: team?.filter((a) => a.running.length > 0 || a.pending > 0).length ?? 0,
		waits: inbox
			? inbox.action.questions.filter(mine).length +
				inbox.action.interrupted.filter(mine).length +
				(inbox.tasksAwaiting?.find((t) => t.projectId === projectId)?.count ?? 0)
			: 0,
		news: inbox?.results.some(mine) ?? false,
	};
}

/** The warn pill's text: a number, «99+» past 99 (the header's rule). */
export function pillText(n: number): string {
	return n > 99 ? "99+" : String(n);
}

/**
 * The dot (always there, filled only with activity: names stay aligned) and
 * the pill painted into `into`'s `.psig-dot` / `.psig-end` (created the
 * first time); `into` gets `psig-news` (its name in bold). Returns the words
 * a screen reader gets after the name, in a fixed order — the bold is never
 * the only signal: « — 2 te esperan, novedades sin ver, 1 agente trabajando».
 */
export function paintProjectSignals(into: HTMLElement, sig: ProjectSignals): string {
	let dot = into.querySelector<HTMLElement>(":scope > .psig-dot");
	if (!dot) {
		dot = document.createElement("span");
		dot.className = "psig-dot";
		dot.setAttribute("aria-hidden", "true");
		into.prepend(dot);
	}
	dot.classList.toggle("on", sig.working > 0);
	let end = into.querySelector<HTMLElement>(":scope > .psig-end");
	if (!end) {
		end = document.createElement("span");
		end.className = "psig-end psig-pill psig-waits";
		end.setAttribute("aria-hidden", "true");
		into.append(end);
	}
	end.textContent = sig.waits > 0 ? pillText(sig.waits) : "";
	end.hidden = sig.waits === 0;
	into.classList.toggle("psig-news", sig.news);
	const words: string[] = [];
	if (sig.waits > 0) words.push(`${sig.waits} ${sig.waits === 1 ? "te espera" : "te esperan"}`);
	if (sig.news) words.push("novedades sin ver");
	if (sig.working > 0)
		words.push(`${sig.working} ${sig.working === 1 ? "agente trabajando" : "agentes trabajando"}`);
	return words.length ? ` — ${words.join(", ")}` : "";
}
