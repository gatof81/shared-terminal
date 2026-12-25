// reminderActions.ts — what the person does on a reminder (8D, ux-8d §4.2 and
// §4.4): «Listo», «Posponer» and «Cancelar», from its message and from
// «Avisos». Each goes to the person's routes, none wakes the model; the
// answer is the reminder as it is now, which the store keeps.

import { type AcpReminder, acpReminderCancel, acpReminderDone, acpReminderSnooze } from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { promptDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { pickedAt, snoozeOptions } from "./noticesModel.js";
import { landReminder, noticesZone, readNotices } from "./noticesStore.js";

/** What a refused action says, by the backend's code. */
export function reminderRefusal(code: string | undefined, what: string): string {
	switch (code) {
		case "at-past":
			return "Esa hora ya pasó: elegí otra.";
		case "at-too-far":
			return "Es demasiado lejos: hasta un año desde hoy.";
		case "bad-at":
			return "Esa fecha no es válida.";
		case "reminder-exists":
			return "Ya hay un recordatorio con ese texto a esa hora.";
		case "reminder-expired":
			return "Este recordatorio ya venció: no se puede cambiar.";
		case "reminder-not-open":
		case "reminder-not-delivered":
		case "reminder-not-found":
			return "Cambió mientras lo mirabas: ya se muestra cómo quedó.";
		default:
			return `No se pudo ${what}. Volvé a intentar.`;
	}
}

async function act(what: string, call: () => Promise<AcpReminder>): Promise<AcpReminder | null> {
	try {
		const r = await call();
		landReminder(r);
		return r;
	} catch (err) {
		const code = (err as { code?: string }).code;
		showToast(reminderRefusal(code, what), true);
		if (code?.startsWith("reminder-")) void readNotices();
		return null;
	}
}

export const markDone = (r: AcpReminder, done: boolean) =>
	act(done ? "marcarlo hecho" : "deshacerlo", () => acpReminderDone(r.id, done));

export const cancelReminder = (r: AcpReminder) => act("cancelarlo", () => acpReminderCancel(r.id));

/** «Deshacer» of a cancel, «Rehacer»: open again at its hour (the snooze route does it). */
export const reopenReminder = (r: AcpReminder) =>
	act("deshacerlo", () => acpReminderSnooze(r.id, wallOf(r.at)));

export const snoozeTo = (r: AcpReminder, at: string) =>
	act("posponerlo", () => acpReminderSnooze(r.id, at));

/** An instant as «YYYY-MM-DDTHH:MM» with `Z`: the backend takes UTC that way. */
const wallOf = (iso: string) => `${new Date(Date.parse(iso)).toISOString().slice(0, 16)}Z`;

const phone = () =>
	typeof window !== "undefined" && window.matchMedia?.("(max-width: 768px)").matches === true;

/**
 * «Posponer ▾»: each option says the hour it moves to (no arithmetic). Under
 * the button on a wide screen; a sheet from below on a phone (MOB-9).
 */
export function openSnooze(r: AcpReminder, opener: HTMLElement, done?: () => void): void {
	const tz = noticesZone();
	const options = snoozeOptions(tz);
	openActionMenu({
		title: `Posponer «${r.text}»`,
		caption: "Posponer",
		opener,
		...(phone() ? {} : { anchor: opener, anchorAlign: "start" as const }),
		items: [
			...options.map((o) => ({
				id: o.id,
				label: o.label,
				hint: o.hint,
				ariaLabel: `${o.label}, ${o.hint}`,
			})),
			{ id: "pick", label: "Elegir día y hora…", sepBefore: true },
		],
		onPick: (id) => {
			const o = options.find((x) => x.id === id);
			if (o) {
				void snoozeTo(r, o.at).then(() => done?.());
				return;
			}
			void promptDialog({
				title: `Posponer «${r.text}»`,
				label: "Día y hora",
				inputType: "datetime-local",
				initialValue: options[1]!.at,
				confirmLabel: "Posponer",
				cancelLabel: "Cancelar",
				validate: (v) => (pickedAt(v) ? null : "Elegí un día y una hora."),
				onConfirm: async (v) => {
					try {
						landReminder(await acpReminderSnooze(r.id, pickedAt(v)!));
						return null;
					} catch (err) {
						return reminderRefusal((err as { code?: string }).code, "posponerlo");
					}
				},
			}).then((v) => {
				if (v !== null) done?.();
				else opener.focus();
			});
		},
	});
}
