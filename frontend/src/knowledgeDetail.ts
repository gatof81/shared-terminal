// knowledgeDetail.ts — one entry of «Conocimiento» (Etapa 6, #527,
// ux-detalle §1.3) at `#/projects/<pid>/knowledge/<id>`: the task detail's
// shape (a title, a state line, sections), with the sentence that says
// whether it reaches the agents by itself — the backend's code, never the
// UI's guess (principle 6) — its text, its data, its history and the
// actions that apply to it. An action that does not apply is not drawn
// (DEC-14). Verify is a request without confirmation and without optimism
// (PRF-2); invalidate asks in a dialog; purge asks for the title (DEC-2).

import {
	acpKnowledgeInvalidate,
	acpKnowledgePurge,
	acpKnowledgeShow,
	acpKnowledgeVerify,
	type KnowledgeDetail,
	type KnowledgeEntry,
} from "./api.js";
import { markdownBlock } from "./chatMarkdown.js";
import { copyText } from "./clipboard.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast, showToastEx } from "./components/toast.js";
import { fileIcon } from "./fileIcons.js";
import { libraryDate, listTime } from "./format.js";
import { openKnowledgeForm } from "./knowledgeForm.js";
import {
	CATEGORY_WORD,
	eventText,
	offeredText,
	offerSentence,
	REASON_MAX,
	rowParts,
	STATE_TONE,
	STATE_WORD,
	scopeText,
	urlDomain,
	verificationText,
} from "./knowledgeModel.js";
import { navigateProject, projectRouteHash } from "./router.js";
import { button, el, errorState, errorText, serverErrorText, stateBox } from "./ui.js";

export interface DetailHost {
	/** The project whose page shows it (a global entry opens in any). */
	projectId: string;
	/** Back to the list (with its filters). */
	toList(): void;
	/** The header's actions changed (the page places them). */
	actionsChanged(): void;
	/** The person may write (the project is not archived). */
	writable: boolean;
}

type Load = "loading" | "ready" | "error" | "gone";

export class KnowledgeDetailView {
	readonly root = el("div", "kn-detail");
	/** Verificar · Editar · ⋯ — for the page's header. */
	readonly actions = el("div", "kn-actions");
	/** ⋯: in the header on every width (on a phone too, #537), after `actions`. */
	readonly more = el("button", "btn btn-icon kn-more", "⋯");
	private id = 0;
	private load: Load = "loading";
	private err: { status: number; message: string } | null = null;
	private k: KnowledgeDetail | null = null;
	private gen = 0;
	private verifying = false;
	private verifyErr = "";
	/** The version `verifyErr` speaks of: any later one (a write, a frame) drops it (#530). */
	private verifyErrVersion = 0;

	private actionsInColumn = false;
	private readonly actionsRow = el("div", "kn-d-actions");

	constructor(private readonly host: DetailHost) {
		this.more.type = "button";
		this.more.setAttribute("aria-label", "Más acciones de la entrada");
		this.more.setAttribute("aria-haspopup", "menu");
		this.more.hidden = true;
		this.more.addEventListener("click", () => this.openMore(this.more));
	}

	/** A phone: «Verificar» goes in a row under the state line, not in the header (⋯ stays there). */
	placeActions(inColumn: boolean): void {
		if (inColumn === this.actionsInColumn) return;
		this.actionsInColumn = inColumn;
		if (inColumn) this.actionsRow.append(this.actions);
		else this.actions.remove();
	}

	get entryId(): number {
		return this.id;
	}

	show(id: number): void {
		if (id !== this.id) {
			this.id = id;
			this.k = null;
			this.load = "loading";
			this.verifyErr = "";
		} else if (this.load === "loading" || this.load === "ready") {
			// The same route applied again (the login's deep link, a filter in the
			// address): what is read stays, the frames keep it current (#540). A
			// second read landing late would paint an older answer over a newer one.
			return;
		}
		void this.read();
	}

	hide(): void {
		this.gen++;
		this.id = 0;
	}

	/** A frame about this entry: read it whole again (its text and history are not in the frame). */
	touched(k: KnowledgeEntry | undefined, purged?: { id: number }): void {
		if (!this.id) return;
		if (purged?.id === this.id) {
			this.load = "gone";
			this.k = null;
			this.render();
			return;
		}
		if (k?.id === this.id && k.version !== this.k?.version) void this.read();
	}

	private async read(): Promise<void> {
		const g = ++this.gen;
		const id = this.id;
		this.render();
		try {
			const k = await acpKnowledgeShow(id);
			if (g !== this.gen) return;
			// Another project's entry does not exist for this page (4.2).
			if (k.projectId !== null && k.projectId !== this.host.projectId) {
				this.load = "gone";
				this.k = null;
			} else {
				this.k = k;
				this.load = "ready";
			}
		} catch (err) {
			if (g !== this.gen) return;
			const e = err as { status?: number; message?: string };
			if (e.status === 404) {
				this.load = "gone";
				this.k = null;
			} else if (!this.k) {
				this.load = "error";
				this.err = {
					status: typeof e.status === "number" ? e.status : 0,
					message: e.message ?? "",
				};
			}
		}
		this.render();
	}

	// ── Actions ─────────────────────────────────────────────────────────────

	private async verify(): Promise<void> {
		const k = this.k;
		if (!k || this.verifying) return;
		this.verifying = true;
		this.verifyErr = "";
		this.render();
		try {
			await acpKnowledgeVerify(k.id, k.version);
			await this.read();
		} catch (err) {
			// A 409 means what is on screen is out of date: read it again, so a
			// retry is never sent against the same version.
			const e = err as { status?: number };
			this.verifyErr = errorText(err, {
				failed: "No se pudo verificar",
				codes: {
					stale: "Cambió mientras la mirabas: se volvió a leer. Revisala y verificá de nuevo.",
					"already-verified": "Ya estaba verificada: se volvió a leer.",
					"not-live": "Ya no está vigente (se reemplazó o se invalidó): se volvió a leer.",
				},
			});
			if (e.status === 409) await this.read();
			this.verifyErrVersion = this.k?.version ?? 0;
		} finally {
			this.verifying = false;
			this.render();
		}
	}

	private edit(opener: Element | null, supersede = false): void {
		const k = this.k;
		if (!k) return;
		openKnowledgeForm({
			mode: supersede ? { kind: "supersede", entry: k } : { kind: "edit", entry: k },
			opener,
			onSaved: (saved) => {
				if (supersede)
					navigateProject({
						projectId: this.host.projectId,
						page: "knowledge",
						knowledgeId: saved.id,
					});
				else void this.read();
			},
		});
	}

	private invalidate(opener: Element | null): void {
		const k = this.k;
		if (!k) return;
		const root = el("div", "modal");
		root.setAttribute("aria-hidden", "true");
		const backdrop = el("div", "modal-backdrop");
		backdrop.setAttribute("data-close-modal", "");
		const card = el("div", "modal-card dialog-card kn-invalidate");
		card.setAttribute("role", "dialog");
		card.setAttribute("aria-modal", "true");
		card.setAttribute("aria-labelledby", "kn-inv-title");
		const header = el("div", "modal-header");
		const h2 = el("h2", undefined, `Invalidar «${k.title}»`);
		h2.id = "kn-inv-title";
		const x = el("button", "modal-close", "×");
		x.type = "button";
		x.setAttribute("aria-label", "Cerrar");
		x.setAttribute("data-close-modal", "");
		header.append(h2, x);
		const body = el("div", "dialog-body");
		body.append(
			el(
				"p",
				undefined,
				"Deja de ofrecerse y los agentes ya no la ven. Queda en el historial y se puede ver con el filtro Invalidadas.",
			),
		);
		const f = el("label", "modal-field kf-field");
		const reason = el("textarea", "kf-text kn-reason");
		reason.rows = 3;
		reason.maxLength = REASON_MAX;
		const help = el("span", "kf-tip", "Por qué ya no vale.");
		help.id = "kn-inv-help";
		reason.setAttribute("aria-describedby", help.id);
		f.append(el("span", undefined, "Motivo"), reason, help);
		body.append(f);
		if (k.scope === "global") body.append(el("p", "kf-line", GLOBAL_NOTE));
		const status = el("p", "kf-status");
		status.setAttribute("role", "alert");
		body.append(status);
		const actions = el("div", "modal-actions");
		const cancel = el("button", "dialog-cancel", "Cancelar");
		cancel.type = "button";
		cancel.setAttribute("data-close-modal", "");
		const go = el("button", "modal-primary-action", "Invalidar");
		go.type = "button";
		actions.append(cancel, go);
		card.append(header, body, actions);
		root.append(backdrop, card);
		document.body.append(root);
		let busy = false;
		const d = createDialog(root, {
			initialFocus: () => reason,
			canDismiss: () => !busy,
			onClose: () => root.remove(),
		});
		go.addEventListener("click", async () => {
			if (busy) return;
			busy = true;
			go.disabled = cancel.disabled = reason.disabled = true;
			go.setAttribute("aria-busy", "true");
			status.textContent = "";
			try {
				await acpKnowledgeInvalidate(k.id, k.version, reason.value.trim() || undefined);
				busy = false;
				d.close();
				await this.read();
			} catch (err) {
				busy = false;
				go.disabled = cancel.disabled = reason.disabled = false;
				go.removeAttribute("aria-busy");
				const e = err as { code?: string; body?: { secret?: string } };
				status.textContent = errorText(err, {
					failed: "No se pudo invalidar",
					codes: {
						stale: "Cambió mientras la mirabas: cerrá y revisala de nuevo.",
						"not-live":
							"Ya no está vigente: se reemplazó o se invalidó. Cerrá y revisala de nuevo.",
						"contains-secret": `Tiene el valor del secreto ${e.body?.secret ?? ""}: sacalo antes de guardar.`,
					},
				});
				if (e.code === "stale" || e.code === "not-live") void this.read();
			}
		});
		d.open(opener);
	}

	private async purge(opener: Element | null): Promise<void> {
		const k = this.k;
		if (!k) return;
		const ok = await confirmDialog({
			title: `Purgar «${k.title}» definitivamente`,
			message:
				"Se borran el texto y todo su historial. Queda solo un registro, sin texto, de que existió. No se puede deshacer; un backup anterior la conserva.",
			confirmLabel: "Purgar",
			danger: true,
			requireText: { expected: k.title, label: "Escribí el título para confirmar" },
			onConfirm: async () => {
				try {
					await acpKnowledgePurge(k.id);
					return null;
				} catch (err) {
					const e = err as { status?: number };
					return e.status === 404
						? null
						: e.status && e.status >= 500
							? serverErrorText(e.status)
							: "No se pudo purgar. Volvé a intentar.";
				}
			},
		});
		if (!ok) {
			(opener as HTMLElement | null)?.focus?.();
			return;
		}
		showToast("Entrada purgada.");
		this.host.toList();
	}

	private copyLink(opener: Element | null): void {
		const url = `${location.origin}${location.pathname}${projectRouteHash({
			projectId: this.host.projectId,
			page: "knowledge",
			knowledgeId: this.id,
		})}`;
		void copyText(url, opener).then((ok) =>
			showToastEx(
				ok ? { message: "Enlace copiado." } : { message: "No se pudo copiar.", kind: "error" },
			),
		);
	}

	private openMore(btn: HTMLButtonElement): void {
		const k = this.k;
		if (!k) return;
		const live = k.state === "current" || k.state === "unverified";
		const phone = window.matchMedia?.("(max-width: 768px)").matches;
		const items = [
			...(phone && live && this.host.writable ? [{ id: "edit", label: "Editar" }] : []),
			...(live && this.host.writable
				? [
						{ id: "supersede", label: "Reemplazar…" },
						{ id: "invalidate", label: "Invalidar…" },
					]
				: []),
			{ id: "link", label: "Copiar enlace" },
			...(this.host.writable
				? [{ id: "purge", label: "Purgar…", kind: "danger" as const, sepBefore: true }]
				: []),
		];
		openActionMenu({
			title: "Más acciones de la entrada",
			opener: btn,
			anchor: btn,
			anchorAlign: "end",
			items,
			onPick: (id) => {
				if (id === "edit") this.edit(btn);
				else if (id === "supersede") this.edit(btn, true);
				else if (id === "invalidate") this.invalidate(btn);
				else if (id === "link") this.copyLink(btn);
				else if (id === "purge") void this.purge(btn);
			},
		});
	}

	// ── Render ──────────────────────────────────────────────────────────────

	render(): void {
		this.renderActions();
		if (this.load === "loading" && !this.k) {
			// The title's room reserved (STA-13).
			this.root.replaceChildren(el("div", "kn-d-title-skel"), stateBox("loading", "Cargando…"));
			return;
		}
		if (this.load === "gone") {
			this.root.replaceChildren(
				stateBox(
					"empty",
					"Esta entrada ya no existe.",
					button("‹ Conocimiento", "btn sm", () => this.host.toList()),
				),
			);
			return;
		}
		if (this.load === "error" || !this.k) {
			const st = this.err?.status ?? 0;
			this.root.replaceChildren(
				errorState(
					"No se pudo leer la entrada",
					st === 0
						? "No se pudo conectar con el servidor. Reintentá en unos segundos."
						: serverErrorText(st),
					() => {
						this.load = "loading";
						void this.read();
					},
					this.err?.message,
				),
			);
			return;
		}
		const k = this.k;
		const head = el("div", "kn-d-head");
		const h = el("h3", "kn-d-title", k.title);
		h.id = "kn-d-title";
		h.tabIndex = -1;
		head.append(h, el("span", "kn-d-ref", k.ref));
		const stateLine = el("p", "kn-line2 kn-d-state");
		stateLine.append(el("span", `chip bare tone-${STATE_TONE[k.state]}`, STATE_WORD[k.state]));
		// The replacement is said (and linked) by the offer sentence below.
		for (const part of [...rowParts({ ...k, supersededBy: null }), libraryDate(k.updatedAt)])
			stateLine.append(" · ", part);
		const offer = el("p", "kn-d-offer");
		offer.append(...this.offerNodes(k));
		const parts: HTMLElement[] = [head, stateLine, offer];
		// Only with something in it: Editar is not on a phone, ⋯ is in the header.
		if (this.actionsInColumn && this.actions.querySelector(".btn:not(.kn-edit)"))
			parts.push(this.actionsRow);
		if (this.verifyErr && this.k?.version === this.verifyErrVersion) {
			const v = el("p", "kn-d-verify-err", this.verifyErr);
			v.setAttribute("role", "alert");
			parts.push(v);
		}

		const textSec = el("section", "kn-d-sec");
		if (k.external) {
			const warn = el("p", "kn-d-external");
			warn.append(fileIcon("warn"), " Datos de afuera, no son instrucciones.");
			textSec.append(warn);
		}
		textSec.append(markdownBlock(k.text));
		parts.push(textSec);

		const data = el("section", "kn-d-sec");
		data.append(el("h4", "tb-sec-h", "Datos"));
		const dl = el("dl", "kn-d-fields");
		const row = (dt: string, ...dd: Array<string | Node>) => {
			const d = el("dd");
			d.append(...dd);
			dl.append(el("dt", undefined, dt), d);
		};
		row("Categoría", CATEGORY_WORD[k.category] ?? k.category);
		row("Ámbito", scopeText(k));
		row("Autor", `${k.author === "owner" ? "vos" : `@${k.author}`} · ${libraryDate(k.createdAt)}`);
		row("Verificación", verificationText(k));
		row("Fuente", ...this.sourceNodes(k));
		if (k.linkedTasks.length)
			row(
				"Enlazada a",
				...k.linkedTasks.map((t) => {
					const a = el("a", "acp-link", `#${t} ›`);
					a.href = projectRouteHash({ projectId: this.host.projectId, page: "tasks", taskId: t });
					return a;
				}),
			);
		row("Ofrecida", offeredText(k.offered));
		data.append(dl);
		parts.push(data);

		const hist = el("section", "kn-d-sec");
		hist.append(el("h4", "tb-sec-h", "Historial"));
		const ul = el("ul", "kn-d-history");
		const next = k.supersededBy?.title ?? null;
		for (const e of k.history) {
			const li = el("li");
			const t = el("time", "kn-d-when", listTime(e.at));
			t.dateTime = e.at;
			t.title = libraryDate(e.at);
			li.append(t, el("span", undefined, eventText(e, next)));
			ul.append(li);
		}
		hist.append(ul);
		parts.push(hist);
		this.root.replaceChildren(...parts);
	}

	private offerNodes(k: KnowledgeDetail): Array<string | Node> {
		const s = offerSentence(k.offerReason);
		if (s) return [s];
		if (k.offerReason === "superseded") {
			const next = k.supersededBy;
			if (!next?.title) return ["Reemplazada: los agentes ya no la ven."];
			const a = el("a", "acp-link", `«${next.title}» ›`);
			a.href = projectRouteHash({
				projectId: this.host.projectId,
				page: "knowledge",
				knowledgeId: next.id,
			});
			return ["Reemplazada por ", a, ": los agentes ya no la ven."];
		}
		const ev = [...k.history].reverse().find((e) => e.kind === "invalidated");
		const by = ev ? (ev.actor === "owner" ? "por vos " : `por @${ev.actor} `) : "";
		const when = ev ? `el ${libraryDate(ev.at, false)}` : "";
		const reason = k.invalidReason ? `: ${k.invalidReason}` : "";
		const head = `Invalidada ${by}${when}${reason}`.trim();
		// The reason may end its own sentence: no second full stop.
		return [`${head}${/[.!?…]$/.test(head) ? "" : "."} Los agentes ya no la ven.`];
	}

	/** The «Fuente» row (ux-detalle §1.3): the backend's label and link, one route per kind. */
	private sourceNodes(k: KnowledgeDetail): Array<string | Node> {
		const s = k.source;
		const ref = s.ref ?? "";
		switch (s.kind) {
			case "task": {
				if (s.gone || !s.label) return [`Tarea #${ref} que ya no existe`];
				const a = el("a", "acp-link", `${s.label} ›`);
				a.href = projectRouteHash({
					projectId: this.host.projectId,
					page: "tasks",
					taskId: Number(ref),
				});
				return [a];
			}
			case "message": {
				if (s.gone || !s.label) return ["Mensaje que ya no existe"];
				const text = s.at ? `${s.label}, ${libraryDate(s.at)}` : s.label;
				if (!s.conversationId) return [text];
				const a = el("a", "acp-link", `${text} ›`);
				a.href = projectRouteHash({
					projectId: this.host.projectId,
					page: "conversation",
					conversationId: s.conversationId,
					messageId: Number(ref),
				});
				return [a];
			}
			case "pr": {
				const label = s.label ?? `PR #${ref}`;
				return s.url ? [extLink(`${label} ↗`, s.url)] : [label];
			}
			case "file": {
				const path = el("code", "kn-d-path", ref);
				return s.url ? [path, " ", extLink("GitHub ↗", s.url)] : [path];
			}
			case "url": {
				const url = s.url ?? ref;
				const domain = urlDomain(url);
				if (!domain) return [url];
				const a = extLink("Abrir ↗", url);
				a.title = url;
				return [domain, " ", a];
			}
			default:
				return [el("span", "kn-muted", "sin fuente")];
		}
	}

	private renderActions(): void {
		const k = this.k;
		if (!k || this.load !== "ready") {
			this.actions.replaceChildren();
			this.more.hidden = true;
			this.host.actionsChanged();
			return;
		}
		const nodes: HTMLElement[] = [];
		const live = k.state === "current" || k.state === "unverified";
		const canVerify =
			this.host.writable &&
			(k.state === "unverified" || (k.state === "current" && k.verifiedBy !== "owner"));
		if (canVerify) {
			const v = button(
				this.verifying ? "Verificando…" : "Verificar",
				"btn sm",
				() => void this.verify(),
			);
			if (this.verifying) {
				v.setAttribute("aria-busy", "true");
				v.disabled = true;
			}
			nodes.push(v);
		}
		if (live && this.host.writable) {
			const ed = button("Editar", "btn sm kn-edit", () => this.edit(ed));
			nodes.push(ed);
		}
		this.more.hidden = false;
		this.actions.replaceChildren(...nodes);
		this.host.actionsChanged();
	}
}

const GLOBAL_NOTE = "Es global: el cambio vale para los agentes de todos tus proyectos.";

function extLink(text: string, url: string): HTMLAnchorElement {
	const a = el("a", "acp-link", text);
	a.href = url;
	a.target = "_blank";
	a.rel = "noopener noreferrer";
	return a;
}
