// taskParts.ts — the pieces the board's cards and a task's detail draw alike
// (4B): an agent's name, a task's signals, its lines of «Ahora».

import { openInbox } from "./acpInbox.js";
import { inboxNow } from "./acpInboxStore.js";
import { agentHue, boardWait, questionForm, waitOf } from "./acpModel.js";
import { openReview } from "./acpReview.js";
import { acpAgentsList } from "./acpStatusFeed.js";
import type { AcpTask } from "./api.js";
import { agentStopped, topicTitle } from "./projectRail.js";
import { navigateProject, projectRouteHash, readProjectRoute } from "./router.js";
import { type IconName, icon } from "./taskIcons.js";
import {
	type ActivityLine,
	activityLines,
	awaitsOwner,
	type Board,
	type Flag,
	flags,
} from "./taskModel.js";
import { button, el } from "./ui.js";

export interface Signals {
	flags: Flag[];
	lines: ActivityLine[];
	approve: boolean;
}

/** The task's lines of «Ahora», with the agents' queues as last read. */
export function linesOf(t: AcpTask): ActivityLine[] {
	return activityLines(t, {
		titleOf: topicTitle,
		now: Date.now(),
		waitOf: (a) => {
			const agent = acpAgentsList()?.find((x) => x.name === a.agent);
			const queued = agent?.queue?.find((q) => q.id === a.messageId);
			return boardWait(waitOf(agent, a.messageId ?? 0), {
				agent,
				name: a.agent,
				here: a.conversationId,
				work: queued?.work ?? null,
				titleOf: topicTitle,
				stopped: agentStopped(a.agent),
			});
		},
	});
}

export function signalsOf(t: AcpTask, b: Board): Signals {
	return {
		flags: flags(t, b),
		lines: linesOf(t),
		approve: awaitsOwner(t),
	};
}

/** A PR link is a number or an https URL. */
export function prLabel(ref: string): string {
	if (/^\d+$/.test(ref)) return `PR #${ref}`;
	const n = /\/pull\/(\d+)/.exec(ref);
	return n ? `PR #${n[1]}` : "PR";
}

const FLAG_ICON: Record<Flag["kind"], IconName> = {
	block: "block",
	ext: "clock",
	dep: "dep",
	spent: "budget",
	contra: "warn",
};

export function flagEl(f: Flag): HTMLElement {
	const line = el("p", `tb-flag is-${f.kind}`);
	line.append(icon(FLAG_ICON[f.kind]), el("span", undefined, f.text));
	return line;
}

/** «Espera tu aprobación», with the one action on a card's face. */
export function approveEl(run?: () => void): HTMLElement {
	const line = el("div", "tb-flag is-approve");
	line.append(el("span", undefined, "Espera tu aprobación"));
	if (run) {
		const b = button("Aprobar", "btn sm tb-approve", run);
		b.dataset.focus = "approve";
		line.append(b);
	}
	return line;
}

/**
 * A re-render that keeps the focus: where the focused control was rebuilt or
 * moved, its counterpart (`data-focus`, in the same `data-row`) takes it; one
 * that is no longer there («Aprobar», once approved) leaves it to its row's
 * link, or to `home` — never to the page.
 */
export function keepFocus(root: HTMLElement, home: HTMLElement, sync: () => void): void {
	const ae = document.activeElement;
	const inside = ae instanceof HTMLElement && root.contains(ae) ? ae : null;
	const key = inside?.dataset.focus;
	const row = inside?.closest<HTMLElement>("[data-row]")?.dataset.row;
	sync();
	if (!inside || document.activeElement === inside) return;
	const at = row ? `[data-row="${CSS.escape(row)}"] ` : "";
	const find = (k: string) =>
		root.querySelector<HTMLElement>(`${at}[data-focus="${CSS.escape(k)}"]`);
	const to =
		(root.contains(inside) ? inside : null) ??
		(key ? find(key) : null) ??
		(row ? find("open") : null) ??
		home;
	to.focus({ preventScroll: true });
}

/** The ⋯ of a task, over the card's link. */
export function kebab(label: string, run: (opener: HTMLElement) => void): HTMLButtonElement {
	const b = button("⋯", "btn btn-icon tb-kebab", () => run(b));
	b.setAttribute("aria-label", label);
	b.title = label;
	b.setAttribute("aria-haspopup", "menu");
	b.dataset.focus = "kebab";
	return b;
}

/** The signals, or null with nothing to say. */
export function signalsEl(s: Signals, approve?: () => void): HTMLElement | null {
	if (!s.flags.length && !s.lines.length && !s.approve) return null;
	const box = el("div", "tb-signals");
	for (const f of s.flags) box.append(flagEl(f));
	for (const l of s.lines) box.append(activityEl(l));
	if (s.approve) box.append(approveEl(approve));
	return box;
}

/**
 * A line of «Ahora»: a dot and words, never a pill or a column. An
 * interruption leads to its review, a question to Pendientes. `detail`: the
 * question's own words, and `go` — where a run or a work leads from there.
 */
export function activityEl(
	l: ActivityLine,
	detail?: { go: (l: ActivityLine) => { label: string; run: () => void } | null },
): HTMLElement {
	const line = el("div", `tb-act is-${l.kind}`);
	const dot = el("span", "tb-dot");
	dot.setAttribute("aria-hidden", "true");
	line.append(dot, el("span", "tb-act-text", detail ? `${l.text}${asked(l)}` : l.text));
	const { messageId } = l.activity;
	if (l.kind === "uncertain") {
		const b = button("Revisar", "tb-cta", () => review(messageId ?? 0, b));
		b.setAttribute("aria-label", `Revisar: ${l.text}`);
		line.append(b);
	} else if (l.kind === "waitOwner") {
		const b = button("Responder", "tb-cta", () => openInbox(b));
		b.setAttribute("aria-label", `Responder: ${l.text}`);
		line.append(b);
	} else {
		const go = detail?.go(l);
		if (go) {
			const b = button(go.label, "tb-cta", go.run);
			b.setAttribute("aria-label", `${go.label}: ${l.text}`);
			line.append(b);
		}
	}
	return line;
}

/** What an open question asks, as Pendientes has it. */
function asked(l: ActivityLine): string {
	const q = inboxNow()?.action.questions.find((x) => x.id === l.activity.questionId);
	if (l.kind !== "waitOwner" || !q) return "";
	const form = questionForm(q.request);
	const text = form.message || form.fields[0]?.label;
	return text ? `: «${text}»` : "";
}

/** The interruption's review, with the row Pendientes holds (else Pendientes itself). */
function review(messageId: number, opener: HTMLElement): void {
	const m = inboxNow()?.action.interrupted.find((x) => x.id === messageId);
	if (m)
		openReview(m, {
			where: m.conversation_id ? topicTitle(m.conversation_id) : null,
			report: inboxNow()?.reports.find((r) => r.recovery_of === m.id) ?? null,
		});
	else openInbox(opener);
}

export function who(name: string): HTMLElement {
	const w = el("span", "tb-who");
	w.style.setProperty("--acp-hue", String(agentHue(name)));
	const a = el("span", "acp-avatar tb-face", name.slice(0, 1).toUpperCase());
	a.setAttribute("aria-hidden", "true");
	w.append(a, el("span", undefined, `@${name}`));
	return w;
}

/** A task's title, leading to its detail (its card's or row's whole face, board.css). */
export function taskLink(projectId: string, id: number, title: string): HTMLAnchorElement {
	const a = el("a", "tb-open", title);
	const route = { projectId, page: "tasks" as const, taskId: id };
	a.href = projectRouteHash(route);
	a.dataset.task = String(id);
	a.dataset.focus = "open";
	a.addEventListener("click", (e) => {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		// From one detail to another: the same step of the stack.
		navigateProject(route, { replace: readProjectRoute()?.taskId !== undefined });
	});
	return a;
}

export function idEl(id: number): HTMLElement {
	return el("span", "tb-id", `#${id}`);
}

/** One more fact of a meta line; its separator wraps with it. */
export function metaPart(line: HTMLElement, ...nodes: Array<Node | string>): void {
	const part = el("span", "tb-meta-part");
	if (line.childNodes.length) part.append(sep());
	part.append(...nodes);
	line.append(part);
}

function sep(): HTMLElement {
	const s = el("span", "tb-sep", " · ");
	s.setAttribute("aria-hidden", "true");
	return s;
}
