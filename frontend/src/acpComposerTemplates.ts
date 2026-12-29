/**
 * acpComposerTemplates.ts — message templates in a topic's composer (#938
 * §3): the «Insertar plantilla» button and its menu, and the `/` list that
 * is its keyboard way (the `@` list's pattern, A11Y-13). Cut from
 * acpThread.ts (#1520): the composer is reached through TemplatesHost.
 */

import { type MessageTemplate, useMessageTemplate } from "./api.js";
import { fileIcon } from "./fileIcons.js";
import {
	firstLine,
	matchTemplateGroups,
	placeholderRange,
	slashQuery,
} from "./messageTemplateModel.js";
import {
	countUse,
	loadTemplates,
	openComposerMenu,
	templatesLoaded,
	templatesNow,
} from "./messageTemplates.js";
import { projectName } from "./projectDirectory.js";
import { el } from "./ui.js";

export interface TemplatesHost {
	readonly input: HTMLTextAreaElement;
	/** A topic whose composer is on: only there are templates offered. */
	inTopic(): boolean;
	/** The chat on screen, as a key: a template picked after it changed goes nowhere. */
	chatKey(): string | null;
	/** The topic's project (its templates come first); null outside a topic. */
	projectId(): string | null;
	/** The composer's other lists, closed when this one opens. */
	closeMention(): void;
	closePicker(): void;
	fitInput(): void;
}

let listSeq = 0;

export class ComposerTemplates {
	/** «Insertar plantilla»: the topic's templates as a menu; `/` is its keyboard way. */
	readonly btn = el("button", "acp-tpl-btn acp-cbtn");
	/** The `/` list: `/` at the start of a line, the `@` list's pattern (A11Y-13). */
	readonly list = el("div", "acp-slash-menu");
	readonly status = el("span", "visually-hidden");
	private slash: { start: number; query: string; active: number } | null = null;
	/** The `/` Escape closed: it stays text until it goes away (or another `/` starts). */
	private dismissed: number | null = null;
	private said = "";
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** A template going in: the `input` it fires must not reopen a list. */
	private inserting = false;

	constructor(private readonly host: TemplatesHost) {
		this.btn.type = "button";
		this.btn.hidden = true;
		this.btn.setAttribute("aria-label", "Insertar plantilla");
		this.btn.title = "Insertar plantilla";
		const face = el("span", "acp-cbtn-face");
		face.append(fileIcon("template"));
		this.btn.append(face);
		this.btn.addEventListener("click", () => this.openMenu());
		this.list.hidden = true;
		this.list.id = `acp-slash-${++listSeq}`;
		this.list.setAttribute("role", "listbox");
		this.list.setAttribute("aria-label", "Plantillas");
		this.status.setAttribute("role", "status");
		this.status.setAttribute("aria-live", "polite");
	}

	/** The button: a menu anchored to it; what is picked goes in at the caret the field had. */
	private openMenu(): void {
		if (!this.host.inTopic()) return;
		const key = this.host.chatKey();
		const at: [number, number] = [
			this.host.input.selectionStart ?? 0,
			this.host.input.selectionEnd ?? 0,
		];
		this.close();
		this.host.closeMention();
		this.host.closePicker();
		openComposerMenu({
			opener: this.btn,
			projectId: this.host.projectId(),
			draft: this.host.input.value,
			onInsert: (t) => {
				// Another topic by now (a link followed meanwhile): nothing goes in.
				if (this.host.chatKey() !== key) return;
				this.insert(t, at);
			},
		});
	}

	/**
	 * `t`'s text replaces `range` of the field, through the browser's editing
	 * (Ctrl+Z undoes it; `input` follows: height, chips, the arrow). The first
	 * `‹…›` it brings is left selected, to be typed over; else the caret goes
	 * after it. Only text: «Para:» is not touched.
	 */
	private insert(t: MessageTemplate, range: [number, number]): void {
		const i = this.host.input;
		const len = i.value.length;
		const [a, b] = [Math.min(range[0], len), Math.min(range[1], len)];
		i.focus();
		i.setSelectionRange(a, b);
		this.inserting = true;
		try {
			if (!document.execCommand?.("insertText", false, t.body)) {
				i.setRangeText(t.body, a, b, "end");
				i.dispatchEvent(new Event("input", { bubbles: true }));
			}
		} finally {
			this.inserting = false;
		}
		const ph = placeholderRange(t.body);
		if (ph) i.setSelectionRange(a + ph[0], a + ph[1]);
		else i.setSelectionRange(a + t.body.length, a + t.body.length);
		this.host.closeMention();
		this.host.fitInput();
		countUse(t.id);
		void useMessageTemplate(t.id);
	}

	/** The `/` list follows the caret: open while a `/query` starts the caret's line. */
	sync(): void {
		if (this.inserting) return;
		if (!this.host.inTopic()) {
			this.close();
			return;
		}
		const i = this.host.input;
		const q =
			i.selectionStart === i.selectionEnd ? slashQuery(i.value, i.selectionStart ?? 0) : null;
		if (!q || q.start !== this.dismissed) this.dismissed = null;
		if (!q || this.dismissed !== null) {
			this.close();
			return;
		}
		if (!templatesLoaded()) {
			// The first `/` of the tab: the list once it is read (if the `/` is still there).
			loadTemplates().then(
				() => this.sync(),
				() => {},
			);
			return;
		}
		const same = this.slash?.start === q.start && this.slash.query === q.query;
		this.slash = { start: q.start, query: q.query, active: same ? this.slash!.active : 0 };
		this.render();
	}

	private render(): void {
		const s = this.slash;
		if (!s) return;
		const pid = this.host.projectId();
		const groups = matchTemplateGroups(templatesNow(), pid, s.query);
		const opts = [...groups.project, ...groups.global];
		if (opts.length === 0) {
			this.hideList();
			this.say(
				templatesNow().length === 0
					? "Todavía no hay plantillas de mensaje."
					: "Ninguna plantilla coincide.",
			);
			return;
		}
		const active = Math.min(s.active, opts.length - 1);
		s.active = active;
		const rows = opts.map((t, n) => {
			const r = el("div", "acp-mention-row acp-slash-row");
			r.id = `${this.list.id}-${n}`;
			r.setAttribute("role", "option");
			r.setAttribute("aria-selected", String(n === active));
			r.dataset.pick = String(t.id);
			const text = el("span", "acp-mention-text");
			const line = firstLine(t.body);
			text.append(el("span", "acp-mention-name", t.name), el("span", "acp-mention-sub", line));
			r.title = line;
			r.append(text);
			r.addEventListener("pointerdown", (e) => e.preventDefault());
			r.addEventListener("click", () => this.pick(t));
			return r;
		});
		// The button menu's groups and headings (Estudio II): this project's,
		// then «Todos los proyectos» — a heading only when it has rows.
		const parts: HTMLElement[] = [];
		const group = (label: string, from: number, count: number) => {
			if (count === 0) return;
			const g = el("div", "acp-slash-group");
			g.setAttribute("role", "group");
			g.setAttribute("aria-label", label);
			const h = el("div", "acp-slash-head", label);
			h.setAttribute("aria-hidden", "true");
			g.append(h, ...rows.slice(from, from + count));
			parts.push(g);
		};
		const np = groups.project.length;
		group(pid ? (projectName(pid) ?? "Este proyecto") : "", 0, np);
		group("Todos los proyectos", np, groups.global.length);
		this.list.replaceChildren(...parts);
		this.list.hidden = false;
		rows[active]!.scrollIntoView?.({ block: "nearest" });
		this.host.closePicker();
		this.host.input.setAttribute("aria-controls", this.list.id);
		this.host.input.setAttribute("aria-activedescendant", rows[active]!.id);
		this.say(
			opts.length === 1
				? "1 plantilla coincide. Enter para insertarla."
				: `${opts.length} plantillas coinciden. Flechas para elegir, Enter para insertar.`,
		);
	}

	/** Said 400 ms after the count last changed, on its own live region (A11Y-13). */
	private say(text: string): void {
		if (text === this.said) return;
		this.said = text;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.status.textContent = text;
		}, 400);
	}

	private hideList(): void {
		if (this.list.hidden) return;
		this.list.hidden = true;
		this.list.replaceChildren();
		if (this.host.input.getAttribute("aria-controls") === this.list.id) {
			this.host.input.removeAttribute("aria-controls");
			this.host.input.removeAttribute("aria-activedescendant");
		}
	}

	close(): void {
		clearTimeout(this.timer);
		this.said = "";
		this.status.textContent = "";
		this.slash = null;
		this.hideList();
	}

	/** The `/query` typed is replaced by the template's text. */
	private pick(t: MessageTemplate): void {
		const s = this.slash;
		if (!s) return;
		const end = s.start + 1 + s.query.length;
		this.close();
		this.insert(t, [s.start, end]);
	}

	/** The `/` list's keys while it is open; true when the key was its. */
	key(e: KeyboardEvent): boolean {
		if (!this.slash || this.list.hidden) return false;
		const options = this.list.querySelectorAll<HTMLElement>('[role="option"]');
		const n = options.length;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			this.slash.active = (this.slash.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
			this.render();
			return true;
		}
		if (e.key === "Enter" || e.key === "Tab") {
			if (e.isComposing || e.keyCode === 229) return false;
			e.preventDefault();
			const row = options[this.slash.active];
			const t = templatesNow().find((x) => String(x.id) === row?.dataset.pick);
			if (t) this.pick(t);
			return true;
		}
		if (e.key === "Escape") {
			// The `/rev` stays as text, and the list stays closed while it is there.
			e.preventDefault();
			e.stopPropagation();
			this.dismissed = this.slash.start;
			this.close();
			return true;
		}
		return false;
	}
}
