// taskParts.ts — the pieces the board's cards and a task's detail draw alike
// (4B): an agent's name, a task's link and id, its signals and lines of «Ahora».

import { inboxNow } from "./acpInboxStore.js";
import { agentHue, boardWait, questionForm, waitOf } from "./acpModel.js";
import { openReview } from "./acpReview.js";
import { acpAgentsList } from "./acpStatusFeed.js";
import type { AcpTask, TaskProgress, TaskType } from "./api.js";
import { createDialog, dialogShell } from "./components/dialog.js";
import { openInbox } from "./inboxOpen.js";
import { agentStopped, topicTitle } from "./projectRail.js";
import { navigateProject, projectRouteHash, readProjectRoute } from "./router.js";
import { type IconName, icon } from "./taskIcons.js";
import {
	type ActivityLine,
	activityLines,
	awaitsOwner,
	type Board,
	bugsLabel,
	type Flag,
	flags,
	progressText,
	TYPE,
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

/** «Espera tu aprobación» (a detail's flags; its action is «Aprobar · Terminado»). */
export function approveEl(): HTMLElement {
	const line = el("div", "tb-flag is-approve");
	line.append(el("span", undefined, "Espera tu aprobación"));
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
		const b = button("Responder", "tb-cta", () =>
			openInbox(b, { question: l.activity.questionId }),
		);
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
export function review(messageId: number, opener: HTMLElement): void {
	const m = inboxNow()?.action.interrupted.find((x) => x.id === messageId);
	if (m)
		openReview(m, {
			where: m.conversation_id ? topicTitle(m.conversation_id) : null,
			report: inboxNow()?.reports.find((r) => r.recovery_of === m.id) ?? null,
		});
	else openInbox(opener);
}

export function who(name: string): HTMLElement {
	// The @name alone, in the agent's colour: no avatar on the board or a task's
	// detail (owner, #236) — the threads, the rail's team and Pendientes keep theirs.
	const w = el("span", "tb-who", `@${name}`);
	w.style.setProperty("--acp-hue", String(agentHue(name)));
	// Cut with «…» where it has no room (a card, the Árbol's column): whole here.
	w.title = `@${name}`;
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

// ── Hierarchy (#1022 §1) ────────────────────────────────────────────────────

/** The type's mark: its shape, coloured by type; its name is what a reader hears. */
export function typeMark(type: TaskType): HTMLElement {
	const m = el("span", `tb-type is-${type}`);
	m.setAttribute("role", "img");
	m.setAttribute("aria-label", TYPE[type]);
	m.append(icon(type));
	return m;
}

/**
 * «3 de 8» with its bar (decorative: the text says it). `full`: with what
 * is in course and blocked; the accessible name always has it all.
 */
export function progressEl(
	p: TaskProgress | undefined,
	full = false,
	bar = true,
): HTMLElement | null {
	const said = progressText(p);
	if (!said || !p) return null;
	const box = el("span", "tb-progress");
	// A name needs a role: a bare span may not carry one (axe aria-prohibited-attr).
	box.setAttribute("role", "img");
	box.setAttribute("aria-label", said.label);
	if (bar) {
		const track = el("span", "tb-bar");
		track.setAttribute("aria-hidden", "true");
		const done = el("span", "tb-bar-done");
		done.style.width = `${(100 * p.done) / p.total}%`;
		const doing = el("span", "tb-bar-doing");
		doing.style.width = `${(100 * Math.min(p.doing, p.total - p.done)) / p.total}%`;
		track.append(done, doing);
		box.append(track);
	}
	const text = el("span", "tb-progress-text", full ? said.text : said.short);
	text.setAttribute("aria-hidden", "true");
	box.append(text);
	return box;
}

/** Open bugs under it: the bug's mark and the count, in err. Null when none. */
export function bugsEl(n: number | undefined): HTMLElement | null {
	if (!n) return null;
	const b = el("span", "tb-bugs");
	b.setAttribute("role", "img");
	b.setAttribute("aria-label", bugsLabel(n));
	const i = icon("bug");
	b.append(i);
	const c = el("span", undefined, String(n));
	c.setAttribute("aria-hidden", "true");
	b.append(c);
	return b;
}

/** «1 te espera»: something under it waits for the person, even folded (#1022 §1.5). */
export function waitsEl(n: number | undefined): HTMLElement | null {
	if (!n) return null;
	return el("span", "chip bare tone-warn tb-word", `${n} te ${n === 1 ? "espera" : "esperan"}`);
}

/** The path of ancestors, root first: each link opens that element (§1.6). Wraps, never cut. */
export function pathEl(
	projectId: string,
	path: ReadonlyArray<{ id: number; type: TaskType; title: string }>,
): HTMLElement {
	const nav = el("nav", "tb-path");
	nav.setAttribute("aria-label", "Ruta");
	path.forEach((a, i) => {
		if (i) {
			const sep = el("span", "tb-path-sep", "›");
			sep.setAttribute("aria-hidden", "true");
			nav.append(sep);
		}
		const link = taskLink(projectId, a.id, a.title);
		link.classList.add("tb-path-link");
		link.dataset.focus = `path:${a.id}`;
		const item = el("span", "tb-path-item");
		item.append(typeMark(a.type), link);
		nav.append(item);
	});
	return nav;
}

// ── Dialogs ─────────────────────────────────────────────────────────────────

let seq = 0;

/**
 * A card with a title, its content, and Cancelar + the action (disabled until
 * it can be made). `key`: unique per card, for the ids and radio names inside.
 */
export function card(title: string, okLabel: string) {
	const key = ++seq;
	const id = `tb-dialog-${key}`;
	const { root, card: box, close } = dialogShell({ title, titleId: id, cardClass: "tb-dialog" });
	const body = el("div", "tb-dialog-body");
	const ok = button(okLabel, "btn primary", () => {});
	ok.disabled = true;
	const cancel = button("Cancelar", "btn", () => dialog.close());
	const foot = el("div", "tb-dialog-foot");
	foot.append(cancel, ok);
	box.append(body, foot);
	document.body.append(root);
	let sending = false;
	const dialog = createDialog(root, {
		initialFocus: () => body.querySelector<HTMLElement>("input:not(:disabled)") ?? cancel,
		canDismiss: () => !sending,
		onClose: () => root.remove(),
	});
	return {
		key,
		body,
		ok,
		open: () => dialog.open(document.activeElement),
		close: () => dialog.close(),
		isOpen: () => dialog.isOpen(),
		setSending: (on: boolean) => {
			sending = on;
			cancel.disabled = on;
			close.disabled = on;
			if (on) ok.setAttribute("aria-busy", "true");
			else ok.removeAttribute("aria-busy");
		},
	};
}

export function warnBox(...nodes: Array<Node | string>): HTMLElement {
	const w = el("p", "tb-warnbox");
	w.append(...nodes);
	return w;
}
