/**
 * pushKinds.ts — the kinds of Web Push notice and a subscription's choice of
 * them (#893). Pure: shared by pushSubscriptions.ts (storage) and webPush.ts
 * (the send filter).
 */

/**
 * What a notice is about (#893). Each subscription (each device) can turn a
 * kind off; the backend then never sends it there — a push that arrives and
 * is not shown is a silent push, which Safari may punish by revoking the
 * subscription and Chrome answers with its own generic notice.
 */
export const PUSH_KINDS = ["question", "uncertain", "goal", "session", "wait"] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export type PushPrefs = Record<PushKind, boolean>;

/** The stored JSON read as every kind on/off; NULL or unreadable = all on. */
export function prefsOf(raw: string | null | undefined): PushPrefs {
	let stored: Record<string, unknown> = {};
	try {
		stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
	} catch {
		stored = {};
	}
	return Object.fromEntries(PUSH_KINDS.map((k) => [k, stored[k] !== false])) as PushPrefs;
}
