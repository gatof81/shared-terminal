/**
 * format.ts — pure presentational formatters shared by the session list
 * (main.ts), the admin dashboard (admin.ts) and the Git and Chat views. No DOM, no state — a leaf
 * module with no circular-import risk. Extracted in #312.
 */

export function formatCpuPercent(pct: number): string {
	// 1 decimal — same precision the backend rounds to (see r1() in
	// routes.ts). Locks the two outputs to match.
	return `${pct.toFixed(1)}%`;
}

export function formatCpuCores(cores: number): string {
	// `Number.parseFloat(toFixed(2))` drops trailing zeros: 2.00 → 2,
	// 1.25 → 1.25. The UI is friendlier without "2.00 cores".
	return String(Number.parseFloat(cores.toFixed(2)));
}

export function formatBytes(b: number): string {
	if (b < 1024) return `${b} B`;
	if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KiB`;
	if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(0)} MiB`;
	return `${(b / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

/** "recién" / "hace 5 min" / "hace 3 h" / "hace 2 d" / a date past a month (the number bound to its unit, U+00A0). */
export function relativeDate(iso: string, now = Date.now()): string {
	const t = new Date(iso).getTime();
	if (Number.isNaN(t)) return iso;
	const s = Math.max(0, Math.round((now - t) / 1000));
	if (s < 60) return "recién";
	const m = Math.round(s / 60);
	if (m < 60) return `hace ${m}\u00a0min`;
	const h = Math.round(m / 60);
	if (h < 24) return `hace ${h}\u00a0h`;
	const d = Math.round(h / 24);
	if (d < 31) return `hace ${d}\u00a0d`;
	return new Date(t).toLocaleDateString();
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const two = (n: number) => String(n).padStart(2, "0");

/** «14:32» — 24 h whatever the browser's locale (a time of the app's own copy). */
export function clockTime(d: Date): string {
	return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * «2 dic 14:32» (or «2 dic» without the time): the app's one date for a
 * file — the Library, Files' preview line. Not the locale's long form.
 */
export function libraryDate(iso: string | number | Date, time = true): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	return time ? `${day} ${clockTime(d)}` : day;
}

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/**
 * A list's time (DESIGN.md CMP-11): «10:27» today, «ayer», the weekday
 * («vie») within the last week, else «2 dic» (and the year when it is not
 * this one: «2 dic 2025»). Calendar days in the browser's zone, not 24 h
 * spans — «ayer» at 00:10 is what happened before midnight.
 */
export function listTime(iso: string | number | Date, now: number | Date = Date.now()): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const n = new Date(now);
	const day0 = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	// Rounded: a day across a DST change is 23 or 25 h long.
	const days = Math.round((day0(n) - day0(d)) / 86_400_000);
	if (days <= 0) return clockTime(d);
	if (days === 1) return "ayer";
	if (days < 7) return WEEKDAYS[d.getDay()]!;
	const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	return d.getFullYear() === n.getFullYear() ? day : `${day} ${d.getFullYear()}`;
}
