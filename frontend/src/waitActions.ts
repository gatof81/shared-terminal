// waitActions.ts — what the person does to an external wait (Stage 5B, spec
// A3): only «Dejar de esperar», from a row's ⋯ in the task's «Esperas» and in
// Ajustes › Automatización. Never optimistic: the answer (and its `wait`
// frame) is what closes the row.

import { acpCancelWait, type ExternalWait } from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { waitWhat } from "./waitModel.js";

/** A cancel on its way, per wait: the item waits (one tap = one request). */
const busy = new Set<number>();

/** The ⋯ of an open wait's row. `landed`: the wait as the answer left it. */
export function openWaitMenu(
	w: ExternalWait,
	opener: HTMLElement,
	landed: (w: ExternalWait) => void,
): void {
	openActionMenu({
		title: waitWhat(w),
		opener,
		anchor: opener,
		anchorAlign: "end",
		items: [
			{
				id: "stop",
				label: "Dejar de esperar…",
				kind: "danger",
				enabled: !busy.has(w.id),
			},
		],
		onPick: (id) => {
			if (id === "stop") void stopWaiting(w, opener, landed);
		},
	});
}

async function stopWaiting(
	w: ExternalWait,
	opener: HTMLElement,
	landed: (w: ExternalWait) => void,
): Promise<void> {
	const ok = await confirmDialog({
		title: `¿Dejar de esperar ${waitWhat(w)}?`,
		message: `@${w.agent} no va a recibir el resultado. Puede volver a declararla.`,
		confirmLabel: "Dejar de esperar",
		cancelLabel: "Cancelar",
		danger: true,
	}).catch(() => false);
	if (!ok || busy.has(w.id)) return;
	busy.add(w.id);
	try {
		landed(await acpCancelWait(w.id));
		showToast(`Ya no se espera ${waitWhat(w)}.`);
	} catch (err) {
		const e = err as { status?: number; code?: string };
		if (e.code === "wait-not-open") showToast("Esa espera ya se había cerrado.");
		else if (e.status === 404) showToast("Esa espera ya no existe.", true);
		else if (e.status === undefined) showToast("No se pudo conectar. Volvé a intentar.", true);
		else showToast(`No se pudo dejar de esperar (${e.code ?? e.status}).`, true);
	} finally {
		busy.delete(w.id);
		if (opener.isConnected) opener.focus({ preventScroll: true });
	}
}
