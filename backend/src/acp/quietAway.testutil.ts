/**
 * A quiet window out of every 8D suite's way (#1435), whatever hour the
 * suite runs at. It has to miss two things: the clock — a delivery runs
 * now — and the wall times the suites aim at: the digest at 08:00, the
 * reminders at 09:00, 10:30, 12:00 and 23:00. A window placed only
 * relative to the clock (now+3h…now+4h) fell on the 08:00 digest when the
 * suite ran between 07:00 and 08:00 UTC (04:00–05:00 in Buenos Aires).
 * So it is one of two fixed hours that cover none of those: 02:00–03:00,
 * or 16:00–17:00 while the local clock is between 00:00 and 05:00 (at
 * least two hours away from the window either way).
 */
export function quietAwayWindow(timeZone: string, now = Date.now()): [string, string] {
	const hour = Number(
		new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now),
	);
	return hour < 5 ? ["16:00", "17:00"] : ["02:00", "03:00"];
}
