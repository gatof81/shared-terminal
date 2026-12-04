// topicSearch.ts — «Buscar en este tema» (#147, design #141 §2): a bar under
// the topic's header, not a dialog — the thread stays in sight and is walked
// through. The backend answers the ids that match, oldest first (the newest
// 500 at most); going to one reads its page when it is not loaded
// (`around`, AcpThread.revealMessage), centres it with the usual flash and
// keeps a 2 px accent bar on it while it is the current one. The words are
// not marked inside the text: it is rendered Markdown (fragile to mark).
// The topic's reading anchor and read mark follow their usual rules.

import { acpSearchTopic } from "./api.js";
import { fileIcon } from "./fileIcons.js";
import { button, el } from "./ui.js";

/** As the global search: from 2 characters, 250 ms after the last key. */
export const SEARCH_MIN = 2;
export const SEARCH_WAIT_MS = 250;

export interface TopicSearchHost {
	/** The topic searched (null: none shown). */
	conversationId(): string | null;
	reveal(id: number): Promise<"shown" | "earlier" | "missing">;
	mark(id: number | null): void;
	/** The bar opened or closed (the page lays itself out again). */
	changed(): void;
}

type State =
	| { kind: "idle" }
	| { kind: "loading" }
	| { kind: "error"; message: string }
	| { kind: "ready"; ids: number[]; total: number; at: number };

export class TopicSearch {
	readonly root = el("div", "ps-search-bar");
	readonly input = el("input", "input ps-search-input");
	private readonly count = el("span", "ps-search-count");
	private readonly prev: HTMLButtonElement;
	private readonly next: HTMLButtonElement;
	private state: State = { kind: "idle" };
	private timer: ReturnType<typeof setTimeout> | null = null;
	private gen = 0;
	private opener: HTMLElement | null = null;
	/** The query the shown answer is for. */
	private asked = "";

	constructor(private readonly host: TopicSearchHost) {
		this.root.setAttribute("role", "search");
		this.root.hidden = true;
		this.input.type = "search";
		this.input.setAttribute("aria-label", "Buscar en este tema");
		this.input.placeholder = "Buscar en este tema";
		this.input.autocomplete = "off";
		this.input.spellcheck = false;
		this.count.setAttribute("role", "status");
		this.prev = button("", "btn btn-icon ps-search-nav", () => this.step(-1), "Anterior");
		this.prev.append(fileIcon("up"));
		this.next = button("", "btn btn-icon ps-search-nav", () => this.step(1), "Siguiente");
		this.next.append(fileIcon("down"));
		const close = button(
			"×",
			"btn btn-icon ps-search-close",
			() => this.close(),
			"Cerrar la búsqueda",
		);
		const lens = el("span", "ps-search-lens");
		lens.append(fileIcon("search"));
		this.root.append(lens, this.input, this.count, this.prev, this.next, close);
		this.input.addEventListener("input", () => this.schedule());
		this.input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				if (this.timer !== null) this.run();
				else this.step(e.shiftKey ? -1 : 1);
			} else if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				this.close();
			}
		});
		this.paint();
	}

	get isOpen(): boolean {
		return !this.root.hidden;
	}

	open(opener: HTMLElement | null): void {
		this.opener = opener;
		if (this.root.hidden) {
			this.root.hidden = false;
			this.host.changed();
		}
		this.input.focus();
		this.input.select();
	}

	/** Closes the bar; the thread stays where it was, the focus goes back to its opener. */
	close(focus = true): void {
		if (this.root.hidden) return;
		this.reset();
		this.input.value = "";
		this.root.hidden = true;
		this.host.changed();
		if (focus && this.opener?.isConnected) this.opener.focus();
	}

	/** Another topic (or none): nothing of this one's answer. */
	reset(): void {
		this.gen++;
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
		this.state = { kind: "idle" };
		this.asked = "";
		this.host.mark(null);
		this.paint();
	}

	private schedule(): void {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
		if (this.input.value.trim().length < SEARCH_MIN) {
			this.gen++;
			this.state = { kind: "idle" };
			this.asked = "";
			this.host.mark(null);
			this.paint();
			return;
		}
		this.timer = setTimeout(() => this.run(), SEARCH_WAIT_MS);
	}

	private async run(): Promise<void> {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
		const q = this.input.value.trim();
		const cid = this.host.conversationId();
		if (!cid || q.length < SEARCH_MIN) return;
		const gen = ++this.gen;
		this.state = { kind: "loading" };
		this.asked = q;
		this.paint();
		try {
			const r = await acpSearchTopic(cid, q);
			if (gen !== this.gen) return;
			// The newest match first: it is nearest to where the topic is read.
			this.state = { kind: "ready", ids: r.ids, total: r.total, at: r.ids.length - 1 };
			this.paint();
			if (r.ids.length) void this.go();
			else this.host.mark(null);
		} catch (err) {
			if (gen !== this.gen) return;
			this.state = { kind: "error", message: (err as Error).message };
			this.paint();
		}
	}

	/** Enter / ↓: the next (newer) match; Shift+Enter / ↑: the previous. Both wrap. */
	private step(by: 1 | -1): void {
		const s = this.state;
		if (s.kind !== "ready" || s.ids.length === 0) return;
		s.at = (s.at + by + s.ids.length) % s.ids.length;
		this.paint();
		void this.go();
	}

	private async go(): Promise<void> {
		const s = this.state;
		if (s.kind !== "ready") return;
		const id = s.ids[s.at];
		if (id === undefined) return;
		const gen = this.gen;
		this.host.mark(id);
		await this.host.reveal(id);
		// The reveal focuses the row: the person keeps typing / pressing Enter here.
		if (gen === this.gen && this.isOpen) {
			this.host.mark(id);
			this.input.focus({ preventScroll: true });
		}
	}

	private paint(): void {
		const s = this.state;
		const none = s.kind !== "ready" || s.ids.length === 0;
		this.prev.disabled = none;
		this.next.disabled = none;
		this.count.classList.toggle("is-error", s.kind === "error");
		if (s.kind === "idle") this.count.replaceChildren();
		else if (s.kind === "loading") this.count.replaceChildren("Buscando…");
		else if (s.kind === "error") {
			this.count.title = s.message;
			this.count.replaceChildren(
				"No se pudo buscar · ",
				button("Reintentar", "acp-link", () => void this.run()),
			);
		} else if (s.ids.length === 0)
			// On a phone the tail goes (≤ 768 px): the field keeps its room.
			this.count.replaceChildren(
				"Sin coincidencias",
				el("span", "ps-search-count-tail", " en este tema"),
			);
		else {
			// The ids are the newest 500 at most: their place among all of them.
			const n = s.at + 1 + (s.total - s.ids.length);
			this.count.replaceChildren(`${n} de ${s.total}`);
			this.count.title = this.asked;
		}
	}
}
