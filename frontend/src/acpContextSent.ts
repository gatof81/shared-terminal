// acpContextSent.ts — «Contexto que recibió @dev» (#526, ux-detalle §5.2): the
// [st-contexto] block Shared Terminal added to a message when the agent's
// session started (opened, resumed or compacted), read on demand. Read-only;
// the backend keeps the block as text: drawn as Markdown, like a task's note.

import { type AcpMessage, acpMessageContext } from "./api.js";
import { markdownBlock } from "./chatMarkdown.js";
import { copyText } from "./clipboard.js";
import { createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { libraryDate } from "./format.js";
import { el } from "./ui.js";

let seq = 0;

/** Whether the backend kept what this message's session was given (the row says only that). */
export function hasContextSent(m: Pick<AcpMessage, "context_sent">): boolean {
	return m.context_sent === 1;
}

export function openContextSent(m: AcpMessage, opener: Element | null): void {
	const id = `acp-ctx-${++seq}`;
	const root = el("div", "modal acp-review acp-ctx");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	// dialog-card: the shared action row (right-aligned, the dialog gap, 44 px on a phone).
	const card = el("div", "modal-card dialog-card acp-review-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", `${id}-title`);
	root.append(backdrop, card);

	const header = el("div", "modal-header");
	const h2 = el("h2", undefined, `Contexto que recibió @${m.to_id}`);
	h2.id = `${id}-title`;
	const close = el("button", "modal-close", "×");
	close.type = "button";
	close.setAttribute("aria-label", "Cerrar");
	close.setAttribute("data-close-modal", "");
	header.append(h2, close);

	const when = libraryDate(m.started_at ?? m.created_at);
	const body = el("div", "acp-review-body");
	body.append(el("p", "acp-review-sub", `al empezar el mensaje${when ? ` · ${when}` : ""}`));
	const text = el("div", "acp-ctx-text");
	const status = el("p", "acp-ib-status");
	status.setAttribute("role", "status");
	const retry = el("button", "btn sm", "Reintentar");
	retry.type = "button";
	retry.hidden = true;
	body.append(text, status, retry);
	body.append(
		el(
			"p",
			"acp-ib-help",
			"Esto es lo que Shared Terminal le agregó al mensaje; el resto de su contexto es la conversación.",
		),
	);

	const foot = el("div", "modal-actions");
	const copy = el("button", "btn sm", "Copiar");
	copy.type = "button";
	copy.disabled = true;
	const closeBtn = el("button", "dialog-cancel", "Cerrar");
	closeBtn.type = "button";
	closeBtn.setAttribute("data-close-modal", "");
	foot.append(copy, closeBtn);

	let block = "";
	copy.addEventListener("click", () => {
		void copyText(block, copy).then((ok) =>
			ok ? showToast("Contexto copiado.") : showToast("No se pudo copiar", true),
		);
	});
	const load = () => {
		retry.hidden = true;
		status.textContent = "Cargando…";
		void acpMessageContext(m.id)
			.then((r) => {
				block = r.text;
				text.replaceChildren(markdownBlock(r.text));
				status.textContent = "";
				copy.disabled = false;
			})
			.catch((err: { status?: number; code?: string }) => {
				// A 404 is final (nothing was kept); anything else can be tried again.
				const gone = err.code === "no-context" || err.code === "not-found";
				status.textContent = gone
					? "Este mensaje no guardó qué contexto recibió."
					: err.status === undefined
						? "No se pudo conectar. Volvé a intentar."
						: "No se pudo cargar el contexto.";
				retry.hidden = gone;
			});
	};
	retry.addEventListener("click", load);

	const scroll = el("div", "acp-review-scroll");
	scroll.append(body);
	card.append(header, scroll, foot);
	document.body.append(root);
	const dialog = createDialog(root, {
		initialFocus: () => closeBtn,
		onClose: () => root.remove(),
	});
	dialog.open(opener);
	load();
}
