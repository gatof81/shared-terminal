// savedList.ts — «Guardados» (#147, design #141 §4): the messages the person
// saved, most recently saved first, 50 per page. One list for both places it
// shows: the search dialog's (every project, with its filter) and a
// project's page (`#/projects/<pid>/saved`, the rail's «Guardados» row).
// A row is a message result (avatar, meta, two lines) with «Quitar»; one
// whose message was deleted since says so, and can still be removed.
// Saving is not optimistic, removing neither: a row goes when the server
// said so (or a live frame did).

import { watchAcpEvents } from "./acpLive.js";
import { acpSave, acpSaved, type SavedMessage } from "./api.js";
import { showToastEx } from "./components/toast.js";
import { projectName } from "./projectDirectory.js";
import { agentAvatar } from "./searchAvatar.js";
import { messageMeta, who } from "./searchResults.js";
import { button, el, swallowFollowUpPress } from "./ui.js";

type Load = "loading" | "ready" | "error";

export class SavedList {
	readonly root = el("div", "saved-list");
	private readonly list = el("ul", "saved-rows");
	private readonly status = el("div", "saved-status");
	private items: SavedMessage[] = [];
	private next: string | null = null;
	private load: Load = "loading";
	private moreLoad: "idle" | "loading" | "error" = "idle";
	private projectId: string | null = null;
	private gen = 0;
	private readonly removing = new Set<number>();
	private unwatch: (() => void) | null = null;

	constructor(private readonly onOpen: (m: SavedMessage) => void) {
		this.status.setAttribute("role", "status");
		this.root.append(this.status, this.list);
	}

	/** Shows the saved messages of `projectId` (null: every project), read now. */
	show(projectId: string | null): void {
		this.projectId = projectId;
		this.items = [];
		this.next = null;
		this.load = "loading";
		this.moreLoad = "idle";
		this.render();
		void this.read(false);
		// Saved or unsaved elsewhere (a topic's ⋯, another tab): read again.
		this.unwatch ??= watchAcpEvents((ev) => {
			if (ev.type === "saved" || ev.type === "open") void this.read(false);
		});
	}

	hide(): void {
		this.gen++;
		this.unwatch?.();
		this.unwatch = null;
	}

	private async read(more: boolean): Promise<void> {
		const gen = ++this.gen;
		if (more) this.moreLoad = "loading";
		this.render();
		try {
			const r = await acpSaved({ projectId: this.projectId, before: more ? this.next : null });
			if (gen !== this.gen) return;
			this.items = more ? [...this.items, ...r.items] : r.items;
			this.next = r.next;
			this.load = "ready";
			this.moreLoad = "idle";
		} catch {
			if (gen !== this.gen) return;
			if (more) this.moreLoad = "error";
			else if (this.load !== "ready") this.load = "error";
		}
		this.render();
	}

	private async remove(m: SavedMessage): Promise<void> {
		if (this.removing.has(m.messageId)) return;
		this.removing.add(m.messageId);
		// The row's «Quitar» is drawn busy from `removing` (render rebuilds rows).
		this.render();
		try {
			await acpSave(m.messageId, false);
			this.items = this.items.filter((x) => x.messageId !== m.messageId);
		} catch {
			showToastEx({
				message: "No se pudo quitar de guardados.",
				kind: "error",
				action: { label: "Reintentar", run: () => void this.remove(m) },
			});
		} finally {
			this.removing.delete(m.messageId);
		}
		this.render();
	}

	private render(): void {
		if (this.load === "loading" && this.items.length === 0) {
			this.status.textContent = "Cargando…";
			this.list.replaceChildren();
			return;
		}
		if (this.load === "error" && this.items.length === 0) {
			this.status.replaceChildren(
				"No se pudieron cargar los guardados. ",
				button("Reintentar", "btn sm", () => this.show(this.projectId)),
			);
			this.list.replaceChildren();
			return;
		}
		this.status.textContent =
			this.items.length === 0
				? "Todavía no guardaste mensajes. Usá «Guardar» en el menú ⋯ de un mensaje."
				: "";
		const rows = this.items.map((m) => this.row(m));
		if (this.next) {
			const li = el("li", "saved-more");
			if (this.moreLoad === "error")
				li.append(
					el("span", undefined, "No se pudieron cargar más. "),
					button("Reintentar", "btn sm", () => void this.read(true)),
				);
			else {
				const b = button(
					this.moreLoad === "loading" ? "Cargando…" : "Ver más",
					"btn sm",
					() => void this.read(true),
				);
				b.disabled = this.moreLoad === "loading";
				li.append(b);
			}
			rows.push(li);
		}
		this.list.replaceChildren(...rows);
	}

	private row(m: SavedMessage): HTMLElement {
		const li = el("li", "saved-row");
		const quit = button("Quitar", "btn sm saved-quit", () => void this.remove(m));
		quit.setAttribute("aria-label", "Quitar de guardados");
		if (this.removing.has(m.messageId)) {
			quit.setAttribute("aria-busy", "true");
			quit.disabled = true;
		}
		if (!m.exists) {
			li.classList.add("is-gone");
			const body = el("div", "saved-body");
			body.append(el("span", "saved-gone", "Este mensaje ya no existe"));
			li.append(body, quit);
			return li;
		}
		// The person's message: its author is «Vos»; its answer reads below it.
		const author = m.from === "owner" ? "Vos" : who(m.from);
		const open = el("button", "saved-open");
		open.type = "button";
		const face = agentAvatar(m.from === "owner" ? (m.to ?? "") : (m.from ?? ""));
		const text = el("span", "saved-text");
		text.append(
			el(
				"span",
				"sr-meta",
				messageMeta({
					author,
					other: who(m.from === "owner" ? m.to : m.from),
					conversationTitle: m.conversationTitle,
					conversationId: m.conversationId,
					projectName: m.projectId ? projectName(m.projectId) : null,
					createdAt: m.createdAt,
				}),
			),
			el("span", "sr-snippet", (m.excerpt || m.resultExcerpt || "").replace(/\s+/g, " ").trim()),
		);
		open.append(face, text);
		open.addEventListener("click", (e) => {
			swallowFollowUpPress(e);
			this.onOpen(m);
		});
		li.append(open, quit);
		return li;
	}
}
