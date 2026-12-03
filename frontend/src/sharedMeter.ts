// sharedMeter.ts — the space a project's files use (#894 Adjuntos II): the
// Biblioteca, under its subtitle, and «Ajustes del proyecto».
//
// What the quota counts is the LIVE files (`usedBytes`): deleting one frees
// its place at once (it can be restored for `retentionDays`). The deleted
// ones still occupy the disk until «Liberar espacio», so they are said apart
// — «además, 180 MB en eliminados» — never as part of the quota.
//
// Without the data (an older backend, a failed read) the meter is not drawn:
// never «0 B».

import { formatBytes } from "./sharedRefs.js";
import { el } from "./ui.js";

export interface SharedSpace {
	usedBytes?: number;
	quotaBytes?: number;
	deletedBytes?: number;
}

/** From 90 % the bar is `--c-warn` (only the person can free space: «te espera», COL-6); at 100 %, `--c-err`. */
export const METER_WARN = 0.9;

/** The meter's sentence (also its `aria-valuetext`). */
export function meterText(
	sp: Required<Pick<SharedSpace, "usedBytes" | "quotaBytes">>,
	deleted = 0,
): string {
	const used = `${formatBytes(sp.usedBytes)} de ${formatBytes(sp.quotaBytes)}`;
	const ratio = sp.usedBytes / sp.quotaBytes;
	const extra = deleted > 0 ? ` · además, ${formatBytes(deleted)} en eliminados` : "";
	if (ratio >= 1)
		return `Sin espacio (usa ${used}${extra}): los adjuntos nuevos no se suben. Eliminá archivos que ya no uses.`;
	if (ratio >= METER_WARN)
		return `Usa ${used}${extra} · queda poco espacio: eliminá archivos que ya no uses.`;
	return `Usa ${used}${extra}`;
}

/** The meter, or null when the answer does not carry the space. */
export function meterEl(sp: SharedSpace): HTMLElement | null {
	const { usedBytes, quotaBytes } = sp;
	if (
		typeof usedBytes !== "number" ||
		typeof quotaBytes !== "number" ||
		!(quotaBytes > 0) ||
		usedBytes < 0
	)
		return null;
	const ratio = usedBytes / quotaBytes;
	const text = meterText({ usedBytes, quotaBytes }, sp.deletedBytes ?? 0);
	const box = el(
		"div",
		`sh-meter${ratio >= 1 ? " is-full" : ratio >= METER_WARN ? " is-warn" : ""}`,
	);
	const bar = el("div", "sh-meter-bar");
	bar.setAttribute("role", "meter");
	bar.setAttribute("aria-label", "Espacio usado");
	bar.setAttribute("aria-valuemin", "0");
	bar.setAttribute("aria-valuemax", String(quotaBytes));
	bar.setAttribute("aria-valuenow", String(Math.min(usedBytes, quotaBytes)));
	bar.setAttribute("aria-valuetext", text);
	const fill = el("div", "sh-meter-fill");
	fill.style.transform = `scaleX(${Math.min(1, ratio)})`;
	bar.append(fill);
	const label = el("p", "sh-meter-text", text);
	// The bar carries the value for assistive tech; the sentence is for the eye.
	label.setAttribute("aria-hidden", "true");
	box.append(label, bar);
	return box;
}
