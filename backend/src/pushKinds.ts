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
export const PUSH_KINDS = [
	"question",
	"uncertain",
	"goal",
	"session",
	"wait",
	// 8D (spec-8d §4 «Push», adenda §3): the Manager's reminders and digest.
	"reminder",
	"digest",
] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export type PushPrefs = Record<PushKind, boolean>;

/**
 * What a kind is on a device that never chose (8D): on, except the digest —
 * «por defecto avisan los recordatorios, no los resúmenes» (UX P12). Per
 * kind, so a new kind does not inherit «on» and the five of before keep it.
 */
const DEFAULT_ON: Readonly<Record<PushKind, boolean>> = {
	question: true,
	uncertain: true,
	goal: true,
	session: true,
	wait: true,
	reminder: true,
	digest: false,
};

/** The stored JSON read as every kind on/off; a kind not stored (NULL, unreadable) = its default. */
export function prefsOf(raw: string | null | undefined): PushPrefs {
	let stored: Record<string, unknown> = {};
	try {
		stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
	} catch {
		stored = {};
	}
	return Object.fromEntries(
		PUSH_KINDS.map((k) => [k, typeof stored[k] === "boolean" ? stored[k] : DEFAULT_ON[k]]),
	) as PushPrefs;
}
