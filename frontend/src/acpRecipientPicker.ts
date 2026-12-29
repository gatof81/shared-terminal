/**
 * acpRecipientPicker.ts — «Para:»'s "+" in a topic: a menu of Todo el equipo
 * and each agent, checked as the topic's chips say; picking one edits the
 * chips. Cut from acpThread.ts (#1520): the chips are the thread's, reached
 * through PickerHost.
 *
 * A small menu of its own, not openActionMenu (a modal that takes the
 * focus): opened by a tap while typing, it must leave the focus — and a
 * phone's keyboard — in the field.
 */

import { agentHue, type Chips, teamState } from "./acpModel.js";
import type { AcpAgentInfo } from "./api.js";
import { agentAvatar } from "./searchAvatar.js";
import { el } from "./ui.js";

export interface PickerHost {
	readonly input: HTMLTextAreaElement;
	/** The topic's chips now. */
	chips(): Chips;
	setChips(c: Chips): void;
	addChip(name: string): void;
	/** The project's agents, by name, in their order. */
	teamNames(): string[];
	agent(name: string): AcpAgentInfo;
	/** The topic on screen (an agent busy here reads so). */
	topicId(): string | null;
	/** A topic's title by id, for «ocupado en «X»». */
	titleOf(id: string): string | null;
}

let pickSeq = 0;

export class RecipientPicker {
	/** «Para:»'s "+". */
	readonly btn = el("button", "acp-pick-btn acp-cbtn");
	/** The menu's box (positioned over the thread). */
	readonly menu = el("div", "acp-pick-menu");
	private readonly list = el("div", "acp-pick-list");
	private open = false;
	/** "+" activated from the keyboard (Enter / Space on it): the focus goes into the menu. */
	private byKey = false;

	constructor(private readonly host: PickerHost) {
		this.btn.append(el("span", "acp-cbtn-face", "+"));
		const id = `acp-pick-${++pickSeq}`;
		this.list.id = id;
		this.list.setAttribute("role", "menu");
		this.list.setAttribute("aria-label", "Destinatarios");
		this.menu.append(this.list);
		this.menu.hidden = true;
		// Not from the click's `detail`: a real touch tap arrives with detail 0
		// too, and moving the focus off the field closes a phone's keyboard.
		this.btn.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") this.byKey = true;
		});
		this.btn.addEventListener("pointerdown", () => {
			this.byKey = false;
		});
		this.btn.type = "button";
		this.btn.hidden = true;
		this.btn.setAttribute("aria-label", "Agregar destinatario");
		this.btn.title = "Agregar destinatario";
		this.btn.setAttribute("aria-haspopup", "menu");
		this.btn.setAttribute("aria-expanded", "false");
		this.btn.setAttribute("aria-controls", id);
		this.btn.addEventListener("click", () => {
			const byKey = this.byKey;
			this.byKey = false;
			if (this.open) {
				this.close(false);
				return;
			}
			this.open = true;
			this.menu.hidden = false;
			this.btn.setAttribute("aria-expanded", "true");
			this.render();
			// From the keyboard the focus goes into the menu; a tap or a click
			// leaves it where it was (the field, with its keyboard).
			if (byKey) this.rows()[0]?.focus();
		});
		this.menu.addEventListener("keydown", (e) => {
			const rows = this.rows();
			const i = rows.indexOf(document.activeElement as HTMLElement);
			let next = -1;
			if (e.key === "ArrowDown") next = (i + 1) % rows.length;
			else if (e.key === "ArrowUp") next = (i - 1 + rows.length) % rows.length;
			else if (e.key === "Home") next = 0;
			else if (e.key === "End") next = rows.length - 1;
			else if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				this.close(true);
				return;
			} else if (e.key === "Tab") {
				this.close(false);
				return;
			}
			if (next < 0 || rows.length === 0) return;
			e.preventDefault();
			rows[next]!.focus();
		});
		// Escape while typing with the menu open closes the menu (only).
		this.host.input.addEventListener("keydown", (e) => {
			if (e.key !== "Escape" || !this.open) return;
			e.preventDefault();
			e.stopPropagation();
			this.close(true);
		});
		// A tap or click anywhere else closes it.
		document.addEventListener(
			"pointerdown",
			(e) => {
				if (!this.open) return;
				const t = e.target as Node;
				if (this.menu.contains(t) || this.btn.contains(t)) return;
				this.close(false);
			},
			true,
		);
	}

	private rows(): HTMLElement[] {
		return [...this.list.querySelectorAll<HTMLElement>("[role=menuitemcheckbox]")];
	}

	close(focusField: boolean): void {
		if (!this.open) return;
		this.open = false;
		this.menu.hidden = true;
		this.btn.setAttribute("aria-expanded", "false");
		if (focusField) this.host.input.focus();
	}

	private render(): void {
		const focused = (document.activeElement as HTMLElement | null)?.dataset?.agent;
		const rows = this.pickRows();
		this.list.replaceChildren(...rows);
		if (focused) rows.find((r) => r.dataset.agent === focused)?.focus();
	}

	/** "+" in a topic: Todo el equipo and each agent, checked as the chips say. */
	private pickRows(): HTMLElement[] {
		const c = this.host.chips();
		const names = this.host.teamNames();
		const here = this.host.topicId();
		const row = (
			key: string,
			checked: boolean,
			face: HTMLElement,
			name: string,
			sub: string,
			locked = false,
		) => {
			const b = el("button", `acp-pick-row${checked ? " checked" : ""}`);
			b.type = "button";
			b.tabIndex = -1;
			b.dataset.agent = key;
			b.setAttribute("role", "menuitemcheckbox");
			b.setAttribute("aria-checked", String(checked));
			const mark = el("span", "acp-pick-mark", checked ? "✓" : "");
			mark.setAttribute("aria-hidden", "true");
			const info = el("span", "acp-pick-info");
			info.append(face, el("span", "acp-pick-name", name), el("span", "acp-pick-state", sub));
			if (locked) b.setAttribute("aria-disabled", "true");
			b.append(mark, info);
			b.addEventListener("click", () => {
				if (locked) return;
				if (key === "*") this.host.setChips({ team: !c.team, agents: [] });
				else if (checked)
					this.host.setChips({ team: false, agents: c.agents.filter((x) => x !== key) });
				else this.host.addChip(key);
			});
			return b;
		};
		const out: HTMLElement[] = [];
		if (names.length > 1)
			out.push(
				row(
					"*",
					c.team,
					el("span", "acp-avatar acp-avatar-team", "∗"),
					`Todo el equipo · ${names.length}`,
					"a cada uno por separado",
				),
			);
		for (const n of names) {
			const st = teamState(this.host.agent(n), {
				here,
				titleOf: this.host.titleOf,
				interrupted: false,
			});
			const face = agentAvatar(n);
			face.style.setProperty("--acp-hue", String(agentHue(n)));
			out.push(
				row(
					n,
					c.team || c.agents.includes(n),
					face,
					`@${n}`,
					c.team ? "en Todo el equipo" : st.label,
					c.team,
				),
			);
		}
		return out;
	}

	/** The menu follows the chips and the text while it is open. */
	refresh(): void {
		if (this.open) this.render();
	}
}
