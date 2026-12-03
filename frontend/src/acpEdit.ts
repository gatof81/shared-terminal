// acpEdit.ts — «Editar mensaje pendiente» (4.5): the text of a message of the
// person's that nobody started. The dialog follows its messages while it is
// open (`sync`): who starts meanwhile is said, and once the change reaches
// nobody the text written is offered to the message box — never lost, never
// sent by itself.

import { canEdit, editedText, editNotice, names, sizeNote } from "./acpModel.js";
import { type AcpMessage, type AcpNotPending, type AcpPendingChange, acpEdit } from "./api.js";
import { autoGrow } from "./autoGrow.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { el } from "./ui.js";

export interface EditOptions {
	id: number;
	body: string;
	/** Every pending message of the same send, not this one alone. */
	group: boolean;
	maxBytes: number;
	opener: Element | null;
	/** The messages edited (the whole send's), as known now. */
	rows: () => AcpMessage[];
	/** The request is about to leave. */
	sent: () => void;
	onChanged: (r: AcpPendingChange) => void;
	/** 409: nothing was changed; the states as they are. */
	onRefused: (r: AcpNotPending & { notPending?: AcpNotPending[] }) => void;
	/** «Pasar al cuadro de mensaje». */
	passOn: (text: string) => void;
	onClose: () => void;
}

export interface EditDialog {
	/** The messages may have changed. */
	sync: () => void;
}

let seq = 0;

export function openEdit(o: EditOptions): EditDialog {
	const id = `acp-edit-${++seq}`;
	const root = el("div", "modal acp-edit");
	root.setAttribute("aria-hidden", "true");
	const backdrop = el("div", "modal-backdrop");
	backdrop.setAttribute("data-close-modal", "");
	const card = el("div", "modal-card dialog-card acp-edit-card");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	card.setAttribute("aria-labelledby", `${id}-title`);
	card.setAttribute("aria-describedby", `${id}-to`);
	const header = el("div", "modal-header");
	const h2 = el("h2", undefined, "Editar mensaje pendiente");
	h2.id = `${id}-title`;
	const x = el("button", "modal-close", "×");
	x.type = "button";
	x.setAttribute("aria-label", "Cerrar");
	x.setAttribute("data-close-modal", "");
	header.append(h2, x);

	const form = el("form", "dialog-form acp-edit-form");
	form.noValidate = true;
	const body = el("div", "acp-edit-body");
	const to = el("p", "modal-hint acp-edit-to");
	to.id = `${id}-to`;
	const input = el("textarea", "acp-edit-text");
	input.rows = 5;
	input.value = o.body;
	input.setAttribute("aria-label", "Texto del mensaje");
	const fitText = autoGrow(input);
	const size = el("p", "acp-edit-size");
	// There from the start: a live region announces what changes in it.
	const status = el("p", "acp-edit-status");
	status.setAttribute("role", "status");
	body.append(to, input, size, status);
	const foot = el("div", "modal-actions");
	const closeBtn = el("button", "dialog-cancel", "Cerrar");
	closeBtn.type = "button";
	closeBtn.setAttribute("data-close-modal", "");
	const save = el("button", "modal-primary-action", "Guardar");
	save.type = "submit";
	const pass = el("button", "modal-primary-action", "Pasar al cuadro de mensaje");
	pass.type = "button";
	foot.append(closeBtn, save, pass);
	form.append(body, foot);
	card.append(header, form);
	root.append(backdrop, card);
	document.body.append(root);

	let saving = false;
	/** Refused for good, whatever the messages say (a 409 `not-editable`, a 404). */
	let refused = "";
	/** The answer to a save was lost. */
	let unsure = "";

	const sync = (): void => {
		const rows = o.rows();
		const notice = refused ? { text: refused, block: true } : editNotice(rows);
		const reached = rows.filter(canEdit).map((m) => m.to_id);
		// Nobody left: it keeps naming who it was for.
		if (reached.length) to.textContent = `Para ${names(reached)}. Conserva su lugar en la cola.`;
		const said = [notice.text, notice.block ? "" : unsure].filter(Boolean).join(" ");
		if (status.textContent !== said) status.textContent = said;
		const s = sizeNote(input.value, o.maxBytes);
		size.textContent = s.text;
		size.hidden = s.text === "";
		const was = document.activeElement;
		input.disabled = saving;
		closeBtn.disabled = x.disabled = saving;
		save.textContent = saving ? "Guardando…" : "Guardar";
		save.hidden = notice.block && !saving;
		pass.hidden = !save.hidden;
		save.disabled = saving || input.value.trim() === "" || input.value === o.body || s.over;
		pass.disabled = input.value.trim() === "";
		// A control that went away does not take the focus out of the dialog.
		if (!saving && was === save && save.hidden) pass.focus();
	};

	const submit = async (): Promise<void> => {
		if (saving || save.hidden || save.disabled) return;
		saving = true;
		unsure = "";
		sync();
		card.focus({ preventScroll: true });
		o.sent();
		try {
			const r = await acpEdit(o.id, input.value, o.group);
			saving = false;
			dialog.close();
			showToast(editedText(r.changed, r.notPending));
			o.onChanged(r);
			return;
		} catch (err) {
			saving = false;
			const e = err as {
				status?: number;
				body?: AcpNotPending & { notPending?: AcpNotPending[] };
			};
			if (e.status === 409 && e.body) {
				const list = e.body.notPending ?? [e.body];
				o.onRefused(e.body);
				if (list.every((n) => n.error === "not-editable") || !editNotice(o.rows()).block)
					refused = "Este mensaje ya no se puede editar.";
			} else if (e.status === 404) refused = "El mensaje ya no existe.";
			// Saving again is safe: it sets the same text.
			else unsure = "No se pudo confirmar el cambio. Volvé a intentar.";
		}
		sync();
		if (!save.hidden) input.focus();
		else pass.focus();
	};

	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void submit();
	});
	input.addEventListener("input", sync);
	input.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
		e.preventDefault();
		void submit();
	});
	let passing: string | null = null;
	pass.addEventListener("click", () => {
		passing = input.value;
		dialog.close();
	});

	let asking = false;
	const dialog = createDialog(root, {
		initialFocus: () => input,
		canDismiss: () => {
			if (saving) return false;
			if (input.value === o.body) return true;
			if (!asking) {
				asking = true;
				void confirmDialog({
					title: "¿Descartar los cambios?",
					message: "El mensaje queda como estaba.",
					confirmLabel: "Descartar",
					cancelLabel: "Seguir editando",
				})
					.catch(() => false)
					.then((ok) => {
						asking = false;
						if (ok) dialog.close();
					});
			}
			return false;
		},
		onClose: () => {
			root.remove();
			o.onClose();
			if (passing !== null) o.passOn(passing);
		},
	});
	sync();
	dialog.open(o.opener ?? document.activeElement);
	// Its text is set before it shows: sized now that it has a width (#158).
	fitText();
	input.setSelectionRange(input.value.length, input.value.length);
	return { sync };
}
