// noticesStore.ts — what the Manager's «Avisos» (Etapa 8D) reads, shared by
// its page (managerNotices.ts), its rail link and its topics
// (managerThread.ts): the digest's state and the person's reminders.
//
// Pages publishes this frontend before the backend's deploy: a backend
// before 8D has no `/manager/digest`. Its 404 is the answer «not here» —
// said nowhere, never retried: the page, its link and the lines simply do
// not appear (@architect's rule of 8B.1-a). Any other failure leaves it
// unknown and the next visit reads again; nothing loops.

import { watchAcpEvents } from "./acpLive.js";
import {
	type AcpDigestStatus,
	type AcpManagerProfile,
	type AcpReminder,
	acpManagerDigest,
	acpManagerProfile,
	acpManagerReminders,
} from "./api.js";

let supported: boolean | null = null;
let status: AcpDigestStatus | null = null;
let profile: AcpManagerProfile | null = null;
let list: AcpReminder[] | null = null;
let reading: Promise<void> | null = null;
let failed = false;
let gen = 0;
const listeners = new Set<() => void>();

/** True: the backend has 8D; false: it answered 404 (before 8D); null: not known yet. */
export function noticesSupported(): boolean | null {
	return supported;
}

export function digestStatus(): AcpDigestStatus | null {
	return status;
}

/** The profile as last read here (its switch, digest rule, quiet window and zone). */
export function noticesProfile(): AcpManagerProfile | null {
	return profile;
}

/** The zone every hour of 8D is said in: the profile's. */
export function noticesZone(): string {
	return profile?.timezone ?? "UTC";
}

/** A save answered with the whole profile. */
export function landProfile(p: AcpManagerProfile): void {
	profile = p;
	tell();
}

/** The person's reminders as last read (open and the last 30 days'); null: not read. */
export function reminders(): AcpReminder[] | null {
	return list;
}

/** The last read failed for another reason than a 404. */
export function noticesFailed(): boolean {
	return failed;
}

export function onNotices(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

function tell(): void {
	for (const l of listeners) l();
}

/**
 * Reads the digest's state, then the reminders (once at a time). After a
 * 404 it does nothing: the backend will not grow the route until a deploy,
 * which reloads the app.
 */
export function readNotices(): Promise<void> {
	if (supported === false) return Promise.resolve();
	const g = gen;
	reading ??= (async () => {
		try {
			const s = await acpManagerDigest();
			if (g !== gen) return;
			supported = true;
			status = s;
			const [r, p] = await Promise.all([acpManagerReminders(), acpManagerProfile()]);
			if (g !== gen) return;
			list = r;
			profile = p;
			failed = false;
		} catch (err) {
			if (g !== gen) return;
			if ((err as { status?: number }).status === 404 && supported !== true) supported = false;
			else failed = true;
		} finally {
			reading = null;
			if (g === gen) tell();
		}
	})();
	return reading;
}

/** A write answered with the reminder as it is now: the copy follows it. */
export function landReminder(r: AcpReminder): void {
	if (!list) list = [r];
	else {
		const i = list.findIndex((x) => x.id === r.id);
		list = i < 0 ? [r, ...list] : list.map((x) => (x.id === r.id ? r : x));
	}
	tell();
}

export function reminderById(id: number | null | undefined): AcpReminder | null {
	if (id == null || !list) return null;
	return list.find((r) => r.id === id) ?? null;
}

/** The reminders declared while answering the person's message `messageId` (the «Programado» lines). */
export function remindersOf(messageId: number): AcpReminder[] {
	return (list ?? []).filter((r) => r.messageId === messageId).sort((a, b) => a.id - b.id);
}

// A reminder changed elsewhere (delivered, done on another device): read
// again, once for a burst. Only while the socket is open for someone else
// (a topic, a page): this never holds it.
let soon: ReturnType<typeof setTimeout> | null = null;
if (typeof window !== "undefined")
	watchAcpEvents((ev) => {
		if (supported !== true) return;
		if (ev.type !== "reminder" && !(ev.type === "open" && !ev.initial)) return;
		if (soon) return;
		soon = setTimeout(() => {
			soon = null;
			void readNotices();
		}, 300);
	});

/** Logout: nothing of this account stays. */
export function resetNotices(): void {
	gen++;
	supported = null;
	status = null;
	profile = null;
	list = null;
	failed = false;
	reading = null;
}
