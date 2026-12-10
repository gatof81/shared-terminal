// accessModel.ts — «Acceso a GitHub» (#335, @designer #6555): what a project's
// token can read, as Ajustes › Automatización says it. Pure: the words, tones
// and help lines of each state, the summary and the time of the last test.

import type { AccessItem, AccessKey, ProjectAccess } from "./api.js";
import type { WaitTone } from "./waitModel.js";

const NAMES: ReadonlyMap<AccessKey, string> = new Map([
	["repo", "Repositorio visible"],
	["pulls", "Pull requests"],
	["actions", "Runs de Actions"],
	["checks", "Checks"],
	["statuses", "Commit statuses"],
	["protection", "Protección de rama"],
	["deployments", "Deployments"],
]);

/** The rows to show: deployments only when the project verifies deploys on GitHub (it carries the environment). */
export function accessRows(a: ProjectAccess, deployOnGithub: boolean): AccessItem[] {
	return a.items.filter((i) => i.key !== "deployments" || deployOnGithub);
}

export function accessName(i: AccessItem): string {
	const name = NAMES.get(i.key) ?? i.key;
	return i.key === "deployments" && i.env ? `${name} · ${i.env}` : name;
}

/** The state as a dot and a word in its tone, and what to do when it is not available. */
export function accessState(i: AccessItem): { word: string; tone: WaitTone; help: string | null } {
	switch (i.state) {
		case "available":
			return { word: "disponible", tone: "ok", help: null };
		case "via-actions":
			return {
				word: "vía Actions",
				tone: "ok",
				help: "El token no ve los checks directamente; se leen de los jobs de Actions. Lo que no sea de Actions no se ve.",
			};
		case "missing-permission":
			return {
				word: `falta permiso: ${i.permission ?? "?"}`,
				tone: "warn",
				help: `Agregá el permiso de lectura “${i.permission ?? "?"}” al token en GitHub › Settings › Fine-grained tokens.`,
			};
		case "token-incompatible":
			return {
				word: "token no compatible",
				tone: "warn",
				help: "Usá un fine-grained token con acceso a este repositorio.",
			};
		case "not-configured":
			return {
				word: "no configurado",
				tone: "off",
				help:
					i.key === "deployments"
						? "Elegí GitHub Deployments en “Cómo se verifica un deploy”."
						: null,
			};
		case "temporary-error":
			return {
				word: "no se pudo consultar",
				tone: "off",
				help: "Error temporal de GitHub; se vuelve a probar solo.",
			};
		case "unavailable":
			return {
				word: "no disponible",
				tone: "warn",
				help: i.permission ? `falta permiso: ${i.permission}` : null,
			};
		default:
			return { word: "sin probar", tone: "off", help: null };
	}
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** «14:02» the same day, «9 dic 14:02» another. */
export function testedTime(iso: string, now: number): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	return new Date(now).toDateString() === d.toDateString()
		? hm
		: `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

const isUp = (i: AccessItem) => i.state === "available" || i.state === "via-actions";

/** How many of the shown rows are available, and whether all are (then the list folds). */
export function accessCount(rows: AccessItem[]): { up: number; total: number; all: boolean } {
	const up = rows.filter(isUp).length;
	return { up, total: rows.length, all: rows.length > 0 && up === rows.length };
}

/** The summary line and its tone (@designer #6555 §2, §4); the block's title is a label of its own (#6598). */
export function accessSummary(
	a: ProjectAccess,
	rows: AccessItem[],
	now: number,
): { text: string; tone: WaitTone } {
	if (a.testing) return { text: "Probando acceso…", tone: "off" };
	if (a.failedAt && (!a.testedAt || a.failedAt > a.testedAt))
		return {
			text: `No se pudo probar el acceso: GitHub no respondió.${a.testedAt ? ` Último resultado: ${testedTime(a.testedAt, now)}.` : ""}`,
			tone: "warn",
		};
	if (!a.testedAt) return { text: "Sin probar", tone: "off" };
	const c = accessCount(rows);
	return {
		text: `${c.up} de ${c.total} disponibles · Probado ${testedTime(a.testedAt, now)}`,
		tone: c.all ? "ok" : "warn",
	};
}

/** What the live region says when a test ends (by hand or by itself). */
export function accessAnnouncement(rows: AccessItem[]): string {
	const c = accessCount(rows);
	return `Acceso probado: ${c.up} de ${c.total} disponibles.`;
}
