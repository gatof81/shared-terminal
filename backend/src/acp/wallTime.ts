/**
 * acp/wallTime.ts — a wall-clock time in the person's zone as an instant
 * (spec-8d §4). The digest is stored as a wall time («08:00», some days) and
 * not as an instant, so 08:00 stays 08:00 across a daylight-saving change;
 * the backend turns it into the next instant with `Intl` only, every time.
 *
 * The two days a year where a wall time is not one instant follow Temporal's
 * `"compatible"` disambiguation: a time that does not exist (the spring
 * gap) moves forward by the gap's length — Madrid's 02:30 on the change day
 * is 03:30 —, and a time that happens twice (autumn) is the first of the two,
 * so a digest at 01:30 in New York rings once, not twice.
 */

/** «HH:MM», 00:00–23:59. */
export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
	let f = formatters.get(tz);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		formatters.set(tz, f);
	}
	return f;
}

/** The local date and time of an instant in `tz`. */
export interface LocalTime {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	/** ISO: 1 Monday … 7 Sunday. */
	weekday: number;
}

export function localTime(ms: number, tz: string): LocalTime {
	const p: Record<string, number> = {};
	for (const x of formatter(tz).formatToParts(new Date(ms)))
		if (x.type !== "literal") p[x.type] = Number(x.value);
	const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() || 7;
	return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, weekday };
}

/** Local minus UTC at an instant, in ms (whole minutes: no zone in use has seconds). */
function offsetAt(ms: number, tz: string): number {
	const t = Math.floor(ms / MINUTE) * MINUTE;
	const l = localTime(t, tz);
	return Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute) - t;
}

/**
 * The instant of a wall time on a local date (month 1–12). Two candidates,
 * one per offset in force a day before and a day after (no zone changes twice
 * within two days): a candidate is real when its own offset is the one it was
 * built with. Both real and different → the hour repeats, the first wins.
 * None → the gap: the offset of before carries the time past the jump.
 */
export function wallToInstant(
	date: { year: number; month: number; day: number },
	hhmm: string,
	tz: string,
): number {
	const [h, m] = hhmm.split(":").map(Number);
	const wall = Date.UTC(date.year, date.month - 1, date.day, h, m);
	const before = offsetAt(wall - DAY, tz);
	const after = offsetAt(wall + DAY, tz);
	const real = [wall - before, wall - after].filter(
		(t, i) => offsetAt(t, tz) === (i === 0 ? before : after),
	);
	return real.length ? Math.min(...real) : wall - before;
}

/**
 * The first instant strictly after `afterMs` at `hhmm` on one of `days`
 * (ISO weekdays) in `tz`. Day by day from the local date of `afterMs`: a
 * week and a day covers any non-empty set; null only for an empty one.
 */
export function nextWallTime(
	afterMs: number,
	hhmm: string,
	days: readonly number[],
	tz: string,
): number | null {
	const today = localTime(afterMs, tz);
	const start = Date.UTC(today.year, today.month - 1, today.day);
	for (let i = 0; i <= 7; i++) {
		const d = new Date(start + i * DAY);
		const date = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
		if (!days.includes(d.getUTCDay() || 7)) continue;
		const t = wallToInstant(date, hhmm, tz);
		if (t > afterMs) return t;
	}
	return null;
}

/** Minutes since local midnight of «HH:MM». */
const minutesOf = (hhmm: string) => {
	const [h, m] = hhmm.split(":").map(Number);
	return h * 60 + m;
};

/**
 * Whether a wall time falls in the quiet window [from, to): `to` is the first
 * minute of not-quiet, and a window with `from` after `to` crosses midnight
 * (22:00–08:00, the default). `from` = `to` is refused by the validation.
 */
export function inQuietWindow(hhmm: string, from: string, to: string): boolean {
	const t = minutesOf(hhmm);
	const f = minutesOf(from);
	const e = minutesOf(to);
	return f < e ? t >= f && t < e : t >= f || t < e;
}
