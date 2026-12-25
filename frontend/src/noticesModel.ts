// noticesModel.ts — the words and the dates of the Manager's «Avisos» (Etapa
// 8D, ux-8d.md with ux-8d-adenda.md): pure, so each text is tested here and
// the page (managerNotices.ts) and the thread only place them. Every hour is
// read in the profile's zone, never the device's: that is the zone the
// backend arms the digest and the reminders in.

import type { AcpMessage } from "./api.js";

// ── Dates in a zone ─────────────────────────────────────────────────────────

export interface LocalParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	/** ISO: 1 = Monday … 7 = Sunday. */
	weekday: number;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The wall clock of `ms` in `tz` (UTC when the zone is not one Intl knows). */
export function localParts(ms: number, tz: string): LocalParts {
	let parts: Intl.DateTimeFormatPart[];
	try {
		parts = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			weekday: "short",
			hourCycle: "h23",
		}).formatToParts(new Date(ms));
	} catch {
		return localParts(ms, "UTC");
	}
	const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
	return {
		year: Number(get("year")),
		month: Number(get("month")),
		day: Number(get("day")),
		hour: Number(get("hour")) % 24,
		minute: Number(get("minute")),
		weekday: WEEKDAYS.indexOf(get("weekday")) + 1,
	};
}

const two = (n: number) => String(n).padStart(2, "0");
export const DAY_SHORT = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
export const DAY_LONG = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

export const hhmm = (l: Pick<LocalParts, "hour" | "minute">) => `${two(l.hour)}:${two(l.minute)}`;
/** «23-12». */
export const dayMonth = (l: Pick<LocalParts, "day" | "month">) => `${two(l.day)}-${two(l.month)}`;

/** The calendar day `n` days after `l`'s (no clock involved). */
function addDays(l: Pick<LocalParts, "year" | "month" | "day">, n: number) {
	const d = new Date(Date.UTC(l.year, l.month - 1, l.day + n));
	return {
		year: d.getUTCFullYear(),
		month: d.getUTCMonth() + 1,
		day: d.getUTCDate(),
		weekday: ((d.getUTCDay() + 6) % 7) + 1,
	};
}

const sameDay = (a: Pick<LocalParts, "year" | "month" | "day">, b: typeof a) =>
	a.year === b.year && a.month === b.month && a.day === b.day;

/** «hoy 08:00», «ayer 08:00», else «lun 23-12, 08:00». */
export function whenText(iso: string, tz: string, now = Date.now()): string {
	const ms = Date.parse(iso);
	if (Number.isNaN(ms)) return "";
	const l = localParts(ms, tz);
	const today = localParts(now, tz);
	if (sameDay(l, today)) return `hoy ${hhmm(l)}`;
	if (sameDay(l, addDays(today, -1))) return `ayer ${hhmm(l)}`;
	return `${DAY_SHORT[l.weekday - 1]} ${dayMonth(l)}, ${hhmm(l)}`;
}

/** «jueves 26-12, 21:05» (En pausa desde el …). */
export function longWhen(iso: string, tz: string): string {
	const ms = Date.parse(iso);
	if (Number.isNaN(ms)) return "";
	const l = localParts(ms, tz);
	return `${DAY_LONG[l.weekday - 1]} ${dayMonth(l)}, ${hhmm(l)}`;
}

/** «el lunes 23-12» (Te escribo porque me lo pediste …). */
export function askedOn(iso: string, tz: string): string {
	const ms = Date.parse(iso);
	if (Number.isNaN(ms)) return "";
	const l = localParts(ms, tz);
	return `el ${DAY_LONG[l.weekday - 1]} ${dayMonth(l)}`;
}

/** «HH:MM» of an instant in the zone. */
export function clockOf(iso: string, tz: string): string {
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? "" : hhmm(localParts(ms, tz));
}

/** «YYYY-MM-DDTHH:MM»: a wall time in the profile's zone, as the backend takes `at`. */
export const wallAt = (d: Pick<LocalParts, "year" | "month" | "day">, time: string) =>
	`${d.year}-${two(d.month)}-${two(d.day)}T${time}`;

// ── «Posponer» (ux-8d §4.2) ─────────────────────────────────────────────────

export interface SnoozeOption {
	id: string;
	label: string;
	/** What it says it moves to: no arithmetic for the person. */
	hint: string;
	at: string;
}

/** «En 1 hora · 10:00», «Mañana · sáb 09:00», «El lunes · 30-12, 09:00». */
export function snoozeOptions(tz: string, now = Date.now()): SnoozeOption[] {
	const inHour = localParts(now + 60 * 60 * 1000, tz);
	const today = localParts(now, tz);
	const tomorrow = addDays(today, 1);
	// The next Monday after tomorrow: never the same day as «Mañana».
	let monday = addDays(today, (8 - today.weekday) % 7 || 7);
	if (sameDay(monday, tomorrow)) monday = addDays(monday, 7);
	return [
		{ id: "hour", label: "En 1 hora", hint: hhmm(inHour), at: wallAt(inHour, hhmm(inHour)) },
		{
			id: "tomorrow",
			label: "Mañana",
			hint: `${DAY_SHORT[tomorrow.weekday - 1]} 09:00`,
			at: wallAt(tomorrow, "09:00"),
		},
		{
			id: "monday",
			label: "El lunes",
			hint: `${dayMonth(monday)}, 09:00`,
			at: wallAt(monday, "09:00"),
		},
	];
}

/** «YYYY-MM-DDTHH:MM» of a `datetime-local` value (already a wall time: the zone is the profile's). */
export function pickedAt(value: string): string | null {
	return /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) ? value : null;
}

// ── The digest's rule ───────────────────────────────────────────────────────

const ALL = [1, 2, 3, 4, 5, 6, 7];
const WEEK = [1, 2, 3, 4, 5];
const same = (a: readonly number[], b: readonly number[]) =>
	a.length === b.length && a.every((x, i) => x === b[i]);
const sorted = (days: readonly number[]) =>
	[...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);

function listOf(words: string[]): string {
	if (words.length < 2) return words.join("");
	return `${words.slice(0, -1).join(", ")} y ${words[words.length - 1]}`;
}

/** The left column's second line (adenda §1): «todos los días» · «lun a vie» · «sáb y dom» · «los viernes» · «lun, mié y vie». */
export function daysText(days: readonly number[]): string {
	const d = sorted(days);
	if (same(d, ALL)) return "todos los días";
	if (same(d, WEEK)) return "lun a vie";
	if (same(d, [6, 7])) return "sáb y dom";
	if (d.length === 1) {
		const w = DAY_LONG[d[0]! - 1]!;
		// «los sábados», «los domingos»; «los lunes» … «los viernes» are already plural.
		return `los ${w.endsWith("s") ? w : `${w}s`}`;
	}
	return listOf(d.map((x) => DAY_SHORT[x - 1]!));
}

/** The form's summary (adenda §1): «Lunes, miércoles y viernes a las 08:00.» */
export function ruleSentence(days: readonly number[], time: string): string {
	const d = sorted(days);
	let when: string;
	if (same(d, ALL)) when = "Todos los días";
	else if (same(d, WEEK)) when = "De lunes a viernes";
	else if (d.length === 1) {
		const t = daysText(d);
		when = t[0]!.toUpperCase() + t.slice(1);
	} else {
		const t = listOf(d.map((x) => DAY_LONG[x - 1]!));
		when = t[0]!.toUpperCase() + t.slice(1);
	}
	return `${when} a las ${time}.`;
}

/** The segmented control's choice for some days. */
export function daysChoice(days: readonly number[]): "all" | "week" | "pick" {
	const d = sorted(days);
	return same(d, ALL) ? "all" : same(d, WEEK) ? "week" : "pick";
}

/** The backend's quiet window: [from, to), crossing midnight when from > to. */
export function inQuiet(time: string, from: string, to: string): boolean {
	if (from === to) return false;
	return from < to ? time >= from && time < to : time >= from || time < to;
}

export const COVER_MAX_BYTES = 500;
export const byteLength = (s: string) => new TextEncoder().encode(s).length;

// ── «No corrió» (adenda §6) ─────────────────────────────────────────────────

export type HeldReason =
	| "session-stopped"
	| "login-needed"
	| "previous-running"
	| "activation-cap"
	| "token-cap";

/** The reason's words, from its code — never from the line's text. */
export function heldReasonText(reason: string, name: string, max = 6): string {
	switch (reason) {
		case "session-stopped":
			return `la sesión de ${name} estaba detenida`;
		case "login-needed":
			return `${name} no tenía la cuenta conectada`;
		case "previous-running":
			return "el resumen anterior todavía estaba en curso";
		case "activation-cap":
			return `hoy ${name} ya usó ${max} de ${max} activaciones propias`;
		case "token-cap":
			return `hoy ${name} llegó a su tope de consumo por su cuenta`;
		default:
			return "no se pudo correr";
	}
}

/** «Hoy» (adenda §6): the line, and the token cap only once it is reached. */
export function todayText(t: {
	activations: number;
	activationsMax: number;
	tokensCapReached: boolean;
}): string {
	return t.tokensCapReached
		? `Usó ${t.activations} de ${t.activationsMax} activaciones propias y llegó al tope de consumo de hoy. Se renuevan a las 00:00.`
		: `Usó ${t.activations} de ${t.activationsMax} activaciones propias. Se renuevan a las 00:00.`;
}

// ── What a message of the Manager came from (`wait_json`, spec-8d §12.9/§12.11) ──

export type ManagerOrigin =
	| {
			kind: "reminder";
			text: string;
			at: string;
			dueAt: string;
			late: boolean;
			/** The person's message it was asked in. */
			askedIn: number | null;
	  }
	| { kind: "digest-quiet"; time: string }
	| {
			kind: "digest-held";
			time: string;
			reason: string;
			coveredBy: number | null;
			ranBy: number | null;
	  }
	| { kind: "digest-run"; trigger: "scheduled" | "manual"; time: string; at: string };

/**
 * A `system` message's origin, read from its structured field only — never
 * from its text, which for a digest request is the prompt the Manager got.
 * Null: not one of 8D's (or not a `system` message).
 */
export function managerOrigin(m: Pick<AcpMessage, "from_id" | "wait_json">): ManagerOrigin | null {
	if (m.from_id !== "system" || !m.wait_json) return null;
	let o: Record<string, unknown>;
	try {
		o = JSON.parse(m.wait_json) as Record<string, unknown>;
	} catch {
		return null;
	}
	if (typeof o !== "object" || o === null) return null;
	const str = (v: unknown) => (typeof v === "string" ? v : "");
	const id = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
	if (o.kind === "at")
		return {
			kind: "reminder",
			text: str(o.text),
			at: str(o.at),
			dueAt: str(o.dueAt) || str(o.at),
			late: o.late === true,
			askedIn: id(o.askedIn),
		};
	if (o.kind !== "digest") return null;
	if (o.outcome === "quiet") return { kind: "digest-quiet", time: str(o.time) };
	if (o.outcome === "held")
		return {
			kind: "digest-held",
			time: str(o.time),
			reason: str(o.reason),
			coveredBy: id(o.coveredBy),
			ranBy: id(o.ranBy),
		};
	if (o.trigger === "scheduled" || o.trigger === "manual")
		return { kind: "digest-run", trigger: o.trigger, time: str(o.time), at: str(o.at) };
	return null;
}
