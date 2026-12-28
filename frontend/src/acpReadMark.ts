/**
 * acpReadMark.ts — a topic's read mark, as the thread's reader moves it.
 * Cut from acpThread.ts (#1520): the thread says what it shows through
 * ReadMarkHost; this decides what was seen and posts it.
 *
 * What the reader really saw: a row counts once its top edge is above the
 * thread's bottom edge (in view, or scrolled past) while the thread is
 * shown and the page visible — a person's message counts by its answer's
 * edge, since what is news there is the result. The mark is the newest
 * event time among those (a time: older rows are covered by it), posted
 * debounced and only forward. Nothing else marks a topic read.
 */

import { eventTime, isUnread } from "./acpModel.js";
import { type AcpConversation, type AcpMessage, acpReadConversation } from "./api.js";

export interface ReadMarkHost {
	/** The thread: its rows are the children carrying `data-ids`. */
	readonly thread: HTMLElement;
	/** The topic on screen; null for a chat with an agent (it has no read mark). */
	conversationId(): string | null;
	/** True while the thread is being placed: its geometry is not the reader's yet. */
	placing(): boolean;
	messages(): readonly AcpMessage[];
	/** The topic's read mark as the server last said it. */
	readAt(): string | null;
	/** Bumped when the thread opens another chat: an answer for an older one is dropped. */
	gen(): number;
	/** Each look, with the thread's bottom edge, before the rows are measured. */
	onLook(bottom: number): void;
	/** The server took the mark: the topic as it now is. */
	onMarked(conversation: AcpConversation): void;
}

export class ReadMark {
	/** The newest event time already posted as read (or being posted). */
	private sent = "";
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(private readonly host: ReadMarkHost) {}

	soon(): void {
		if (this.host.conversationId() === null || this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			this.look();
		}, 400);
	}

	look(): void {
		const h = this.host;
		const id = h.conversationId();
		const t = h.thread;
		if (id === null || h.placing() || t.clientHeight === 0) return;
		if (document.visibilityState === "hidden") return;
		const bottom = t.getBoundingClientRect().bottom;
		h.onLook(bottom);
		const byId = new Map(h.messages().map((m) => [m.id, m]));
		let newest = "";
		for (const row of t.querySelectorAll<HTMLElement>(":scope > [data-ids]")) {
			if (row.getBoundingClientRect().top >= bottom) break;
			for (const mid of (row.dataset.ids ?? "").split(" ")) {
				const m = byId.get(Number(mid));
				if (!m || !isUnread(m, null)) continue;
				// A person's message is news by its answer: that bubble must be in
				// view (in a topic, the answer is an item of its own).
				if (m.from_id === "owner") {
					if (row.dataset.result === undefined && row.dataset.anchor?.startsWith("post:")) continue;
					const sub = row.querySelector<HTMLElement>(`[data-mid="${m.id}"]`);
					if (sub && sub.getBoundingClientRect().top >= bottom) continue;
				}
				const at = eventTime(m);
				if (at > newest) newest = at;
			}
		}
		const mark = h.readAt();
		if (!newest || newest <= this.sent) return;
		if (mark !== null && Date.parse(newest) <= Date.parse(mark)) return;
		this.sent = newest;
		const gen = h.gen();
		void acpReadConversation(id, newest)
			.then((c) => {
				if (gen === h.gen()) h.onMarked(c);
			})
			.catch(() => {
				// Not marked: the next look tries again.
				if (gen === h.gen() && this.sent === newest) this.sent = "";
			});
	}

	/** Leaving the topic: what was in view when it was left counts. */
	flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.look();
	}

	/** Another chat: nothing posted for it yet, no look pending. */
	reset(): void {
		this.sent = "";
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}
}
